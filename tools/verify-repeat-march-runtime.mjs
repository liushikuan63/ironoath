#!/usr/bin/env node
/** B25 real first/repeat GATHER and no-history boundary; explicit owned accelerated input fixture. */
import fs from 'node:fs';
import { retainResponseWait } from './lib/runtime-response-wait.mjs';
import { isDeepStrictEqual } from 'node:util';
import { armyCounts, subtractUnits, hasExactMarchUnits, isSameRepeat } from './lib/march-evidence.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { startPreviewServer } from './lib/preview-server.mjs';
import { hideGuideBoard } from './lib/guide-overlay.mjs';
import { clickNodeViaCocos, resolveCocosClickPoint } from './lib/cocos-click.mjs';
import { redactEvidence } from './lib/runtime-evidence-redaction.mjs';
const backend=process.env.REPEAT_BACKEND,token=process.env.REPEAT_OPS_TOKEN,out=process.env.REPEAT_OUT;
if(!backend||!token||!out||!process.env.REPEAT_OWNER||!process.env.CODEX_THREAD_ID)process.exit(2);
try {
 const owner=JSON.parse(fs.readFileSync(process.env.REPEAT_OWNER,'utf8')),origin=new URL(backend);
 if(origin.origin!==backend||origin.hostname!=='127.0.0.1'||Number(origin.port)!==owner.port||owner.storage!=='memory'||owner.newUidOnly!==true||owner.threadId!==process.env.CODEX_THREAD_ID||owner.cityLevel!==16||owner.timeSpeed!==100||!Number.isSafeInteger(owner.pid)||owner.pid<=0)throw Error('Owned fixture mismatch');
 process.kill(owner.pid,0);
}catch{console.error('Missing current owned memory fixture receipt; no network action');process.exit(2);} 
const checks=[],requests=[];let uid,browser,preview,page,exit=1,failure,trainedUnitId,baseline,expectedUnits;let browserClosed=false,previewClosed=false;
function responseWait(predicate){return retainResponseWait(page.waitForResponse(predicate));}
function check(label,passed){checks.push({label,passed:!!passed});console.log((passed?'PASS ':'FAIL ')+label);if(!passed)throw Error(label);}
async function api(method,route,body,ops=false){const response=await fetch(backend+route,{method,headers:{'Content-Type':'application/json',...(uid&&!ops?{'X-Player-Id':uid}:{}),...(ops?{'X-Ops-Token':token}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});const reply=await response.json();requests.push(redactEvidence({method,route,body,reply}));check(method+' '+route,reply.code===0);return reply.data;}
async function wait(label,read,accept,limit=60000){const end=Date.now()+limit;while(Date.now()<end){const value=await read();if(accept(value)){check(label,true);return value;}await new Promise(resolve=>setTimeout(resolve,400));}check(label,false);}
async function tap(options){let target=options;if(options.name?.startsWith('Nav-')){const diag=await page.evaluate(name=>{const game=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game'),nav=game.getComponent('PanelNav'),current=nav.buttonNodes.get(name.slice(4));const matches=[];const walk=node=>{if(node.name===name)matches.push({uuid:node.uuid,active:node.activeInHierarchy,valid:window.cc.isValid(node,true),listener:node.hasEventListener('touch-start')});node.children.forEach(walk);};walk(game);return {currentUuid:current?.uuid,currentValid:current?window.cc.isValid(current,true):false,currentListener:current?.hasEventListener('touch-start'),matches};},options.name);requests.push({kind:'nav-target',name:options.name,diag});check('选择导航当前按钮映射且严格有效',diag.currentValid&&diag.currentListener);target={uuid:diag.currentUuid};}const point=await clickNodeViaCocos(page,target);requests.push({kind:'click',options,point});check('真实引擎点击'+(options.name??options.uuid),point.clicked);}
function scene(){const game=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game');const world=game.getChildByName('world').getComponent('WorldMap');const nodes=[];const walk=n=>{if(!n.activeInHierarchy)return;nodes.push({name:n.name,parent:n.parent?.name,text:n.getComponent('cc.Label')?.string??'',uuid:n.uuid});n.children.forEach(walk);};walk(game.parent);const center=world.node.worldPosition;const resources=[...world.drawnEntities].filter(([key,n])=>key.startsWith('RESOURCE:')&&n.activeInHierarchy).map(([key,n])=>{const refs=world.refs.get(n);const target=refs?.spriteNode.activeInHierarchy?refs.spriteNode:n;return {key,uuid:target.uuid,distance:Math.hypot(target.worldPosition.x-center.x,target.worldPosition.y-center.y)};}).sort((a,b)=>a.distance-b.distance);return {nodes,resources,selectedKey:world.selectedKey,home:[...world.drawnEntities].filter(([key,n])=>key.startsWith('CITY:')&&n.activeInHierarchy).map(([key,n])=>({key,uuid:n.uuid})),lastMarch:game.getComponent('GameBootstrap').root.lastMarch};}
try{
 const device='repeat-browser-'+randomUUID();const init=await api('POST','/player/init',{requestId:randomUUID(),deviceId:device,nickName:'重复出征验收',clientTime:Date.now()});uid=init.playerId;check('自有提速新号主城16',init.cityLevel===16);
 if(process.env.REPEAT_DIAG_ONLY!=='1') {
 const heroRows=JSON.parse(fs.readFileSync(process.env.REPEAT_CONFIG+'/hero.json','utf8')).rows;
 const hero=heroRows.find(row=>row.id==='hero_ssr_01');check('显式武将夹具有既有配置中文名',!!hero&&!!hero.name);
 await api('POST','/ops/mail/send',{requestId:randomUUID(),playerId:uid,title:'出征参数验收武将夹具',text:'仅本次自有新号的标准武将输入，不代表普通武将获得链',actor:'repeat-acceptance',rewards:[{type:'HERO',id:hero.id,count:1,name:hero.name}]},true);
 await api('POST','/mail/claimAll',{requestId:randomUUID()});const lineup=await api('POST','/hero/lineup',{requestId:randomUUID(),presetIndex:0,main:hero.id,sub1:null,sub2:null});check('真实领取上阵带兵上限至少20',lineup.troopCap>=20);
 await api('POST','/city/upgrade',{requestId:randomUUID(),configId:'barracks',gridX:4,gridY:4});
 const army=await wait('真实兵营完成解锁',()=>api('GET','/army/list'),value=>value.units.some(unit=>unit.unlocked));const unit=army.units.find(unit=>unit.unlocked);trainedUnitId=unit.unitId;expectedUnits=[{unitId:trainedUnitId,count:10}];
 await api('POST','/army/train',{requestId:randomUUID(),unitId:unit.unitId,count:20});await wait('真实训练20兵完成',()=>api('GET','/army/list'),value=>(value.units.find(row=>row.unitId===unit.unitId)?.count??0)>=20);
 }
 if(process.env.REPEAT_OFFLINE_DELAY==='1')await new Promise(resolve=>setTimeout(resolve,5000));
 baseline=armyCounts(await api('GET','/army/list'));
 preview=await startPreviewServer({root:process.env.REPEAT_ROOT??'client/build/web-mobile',backend,port:Number(process.env.REPEAT_PORT)});browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:900}});await context.addInitScript(device=>localStorage.setItem('ironoath.deviceId',device),device);page=await context.newPage();page.setDefaultTimeout(30000);
 page.on('pageerror',error=>requests.push(redactEvidence({kind:'pageerror',message:error.message})));page.on('console',message=>{if(['error','warning'].includes(message.type()))requests.push(redactEvidence({kind:'console',level:message.type(),message:message.text()}));});
 const initialized=responseWait(r=>r.url()===backend+'/player/init'&&r.request().method()==='POST');await page.goto(preview.origin,{waitUntil:'domcontentloaded'});const actual=await(await initialized).json();check('浏览器登录同一备兵UID',actual.data.playerId===uid);
 await page.waitForFunction(()=>!!window.cc?.director?.getScene());await page.waitForTimeout(1000);await page.evaluate(hideGuideBoard);
 const initialScene=await page.evaluate(scene);
 if(initialScene.nodes.some(node=>node.name==='离线汇总知道了')){await tap({name:'离线汇总知道了'});await wait('离线汇总确实关闭',()=>page.evaluate(scene),value=>!value.nodes.some(node=>node.name==='离线汇总知道了'));}
 const suppressed=await page.evaluate(()=>{const guide=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('Guide')?.getComponent('GuideView');if(!guide||typeof guide.setOverlaySuppressed!=='function')return false;guide.setOverlaySuppressed('repeat-acceptance-fixture',true);return !guide.node.activeInHierarchy;});
 check('离线弹层关闭后仅抑制重新恢复的引导验收遮罩',suppressed);
 const gift=await page.evaluate(()=>{const g=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('giftPopup');return {active:g?.activeInHierarchy,layer:g?.layer,children:g?.children.map(n=>({name:n.name,active:n.activeInHierarchy,layer:n.layer,graphicsEnabled:n.getComponent('cc.Graphics')?.enabled,uiRenderer:n._uiProps.uiComp?.constructor.name}))};});requests.push({kind:'gift-before-navigation',gift});
 if(gift.active){await page.screenshot({path:path.join(out,'gift-before-close.png')});await tap({name:'close',within:'giftPopup'});await wait('真实关闭备兵触发的礼包输入遮罩',()=>page.evaluate(()=>window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('giftPopup').activeInHierarchy),value=>value===false);}
 const navPoint=await page.evaluate(resolveCocosClickPoint,{name:'Nav-world'});
 const passive=await page.evaluate(point=>{
  const cc=window.cc,game=cc.director.getScene().getChildByName('Canvas').getChildByName('Game'),nav=game.getComponent('PanelNav');
  window.__repeatNavEvents=[];const record=(kind,event)=>window.__repeatNavEvents.push({kind,target:event.target?.name??event.target?.id,type:event.type,current:nav.current(),time:performance.now()});
  for(const kind of ['mousedown','mouseup','pointerdown','pointerup'])document.addEventListener(kind,event=>record('dom',event),true);
  const hits=[];const walk=node=>{if(!node.activeInHierarchy)return;const box=node.getComponent('cc.UITransform'),touch=node.hasEventListener('touch-start');if(box&&box.hitTest(new cc.Vec2(point.engine.x,point.engine.y),0)){hits.push({name:node.name,uuid:node.uuid,touch,processor:{enabled:node._eventProcessor?.enabled,isEnabled:node._eventProcessor?.isEnabled,shouldHandleEventTouch:node._eventProcessor?.shouldHandleEventTouch},components:node.components.map(c=>c.constructor.name)});if(touch)node.on('touch-start',event=>record(node.name,event));}node.children.forEach(walk);};walk(game);
  return {hits,dom:document.elementsFromPoint(point.x,point.y).map(el=>({tag:el.tagName,id:el.id})),before:nav.current()};
 },navPoint);requests.push({kind:'passive-before',point:navPoint,passive});
 await tap({name:'Nav-world'});await page.waitForTimeout(500);requests.push({kind:'passive-after',events:await page.evaluate(()=>window.__repeatNavEvents)});await wait('地图页面确实激活',()=>page.evaluate(scene),value=>value.nodes.some(node=>node.name==='world'),10000);
 await wait('真实地图资源点绘出',()=>page.evaluate(scene),value=>value.resources.length>0);
 const snapshot=await page.evaluate(scene);fs.writeFileSync(path.join(out,'scene.actual.json'),JSON.stringify(snapshot,null,2));await page.screenshot({path:path.join(out,'map-prepared.png')});check('现有再次入口及真实资源备齐可进入下一步',snapshot.resources.length>0);
 if(process.env.REPEAT_DIAG_ONLY!=='1'){
  const resource=snapshot.resources[0];await tap({uuid:resource.uuid});await wait('真实选中所点NPC资源',()=>page.evaluate(scene),value=>value.selectedKey===resource.key);
  await tap({name:'MarchButton'});await wait('资源采集编成层确实出现',()=>page.evaluate(scene),value=>value.nodes.some(n=>n.name==='MarchCompose'));
  await tap({name:'row-＋',within:'composeRow0'});await page.screenshot({path:path.join(out,'first-compose.png')});
  const firstReplyPromise=responseWait(r=>r.url()===backend+'/world/march'&&r.request().method()==='POST');await tap({name:'编成出征',within:'MarchCompose'});const firstResponse=await firstReplyPromise,firstBody=firstResponse.request().postDataJSON(),firstReply=await firstResponse.json();requests.push({kind:'first-march',body:firstBody,reply:firstReply});check('首次真实UI出征成功且独立预期采集10兵',firstBody.action==='GATHER'&&hasExactMarchUnits(firstBody,firstReply,expectedUnits));
  await wait('首次成功参数在客户端真实缓存',()=>page.evaluate(scene),value=>value.lastMarch!==null);
  check('首次派遣实际按兵种扣兵',isDeepStrictEqual(armyCounts(await api('GET','/army/list')),subtractUnits(baseline,expectedUnits)));
  const gathering=await wait('首次真实行军到达采集状态',()=>api('GET','/world/marches'),value=>value.marches.some(m=>m.marchId===firstReply.data.march.marchId&&m.status==='GATHERING'&&isDeepStrictEqual(m.units,expectedUnits)));
  const march=gathering.marches.find(m=>m.marchId===firstReply.data.march.marchId);await api('POST','/world/collectGather',{requestId:randomUUID(),marchId:march.marchId});await wait('首次采集真实返城队伍清空',()=>api('GET','/world/marches'),value=>value.marches.length===0);
  const returned=await api('GET','/army/list');check('真实首派返程20兵全部归还',isDeepStrictEqual(armyCounts(returned),baseline));
  const current=await page.evaluate(scene),home=current.home.find(h=>h.key==='CITY:'+uid);check('真实自身城标存在可清资源选中',!!home);await tap({uuid:home.uuid});await wait('实际选中自身城',()=>page.evaluate(scene),value=>value.selectedKey===home.key);await tap({name:'MarchButton'});await wait('真无在外队伍显示再次出征空态',()=>page.evaluate(scene),value=>value.nodes.some(n=>n.name==='RepeatLast'));await page.screenshot({path:path.join(out,'repeat-empty.png')});
  const repeatRequests=[];
  const captureRepeat=request=>{
   if(request.url()===backend+'/world/march'&&request.method()==='POST')repeatRequests.push(request.postDataJSON());
  };
  page.on('request',captureRepeat);
  await tap({name:'RepeatLast'});
  await wait('真实重复确认层打开',()=>page.evaluate(scene),value=>value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  const confirmation=page.getByRole('dialog',{name:'确认再次出征'});
  const summary=await confirmation.textContent();
  const unitName=returned.units.find(unit=>unit.unitId===trainedUnitId)?.name;
  check('确认摘要显示原目标坐标、中文兵种和原10兵',summary.includes(`（${firstBody.toX}, ${firstBody.toY}）`)&&!!unitName&&summary.includes(unitName+' × 10')&&!summary.includes(trainedUnitId));
  check('弹窗打开后焦点在确认按钮',await page.evaluate(()=>document.activeElement?.textContent==='确认出征'));
  await page.keyboard.press('Tab');
  check('Tab焦点限制在取消按钮',await page.evaluate(()=>document.activeElement?.textContent==='取消'));
  await page.keyboard.press('Shift+Tab');
  check('ShiftTab回到确认按钮',await page.evaluate(()=>document.activeElement?.textContent==='确认出征'));
  await page.screenshot({path:path.join(out,'repeat-confirm.png')});
  await page.waitForTimeout(400);
  check('打开确认和键盘切换均零派遣',repeatRequests.length===0);
  await page.keyboard.press('Escape');
  await wait('Escape真实关闭重复确认',()=>page.evaluate(scene),value=>!value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  check('关闭后焦点返回游戏画布',await page.evaluate(()=>document.activeElement instanceof HTMLCanvasElement));
  await tap({name:'RepeatLast'});
  await wait('取消负控重新打开真实确认',()=>page.evaluate(scene),value=>value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  await tap({name:'cancel',within:'RepeatMarchOverlay'});
  await wait('点击取消真实关闭重复确认',()=>page.evaluate(scene),value=>!value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  await page.waitForTimeout(400);
  check('两次取消均零派遣',repeatRequests.length===0);
  check('打开和取消后逐兵种库存不变',isDeepStrictEqual(armyCounts(await api('GET','/army/list')),baseline));
  await page.screenshot({path:path.join(out,'repeat-cancelled.png')});
  await tap({name:'RepeatLast'});
  await wait('明确提交前真实确认再次打开',()=>page.evaluate(scene),value=>value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  check('第三次打开仍零派遣',repeatRequests.length===0);
  const secondReplyPromise=responseWait(response=>response.url()===backend+'/world/march'&&response.request().method()==='POST');
  await tap({name:'confirm',within:'RepeatMarchOverlay'});
  const secondResponse=await secondReplyPromise,secondBody=secondResponse.request().postDataJSON(),secondReply=await secondResponse.json();
  page.off('request',captureRepeat);
  requests.push({kind:'repeat-march',body:secondBody,reply:secondReply});
  check('一次明确确认仅派遣一次',repeatRequests.length===1);
  check('再次出征真实成功且新幂等键，完整业务参数同首次',isSameRepeat(firstBody,secondBody,firstReply,secondReply,expectedUnits));
  await wait('成功关闭重复确认',()=>page.evaluate(scene),value=>!value.nodes.some(node=>node.name==='RepeatMarchOverlay'));
  await wait('再次成功提示确实对玩家可见',()=>page.evaluate(scene),value=>value.nodes.some(node=>node.text.startsWith('已再次出征：')));
  await page.screenshot({path:path.join(out,'repeat-sent.png')});
  const secondArmy=await api('GET','/army/list');check('再次出征实际扣除相同10兵',isDeepStrictEqual(armyCounts(secondArmy),subtractUnits(baseline,expectedUnits)));
  const secondGather=await wait('第二支真实到达资源采集',()=>api('GET','/world/marches'),value=>value.marches.some(m=>m.marchId===secondReply.data.march.marchId&&m.status==='GATHERING'));
  await api('POST','/world/collectGather',{requestId:randomUUID(),marchId:secondReply.data.march.marchId});await wait('第二支实际返城无在外队伍',()=>api('GET','/world/marches'),value=>value.marches.length===0);
  check('重复采集后实际20兵仍完整归还',isDeepStrictEqual(armyCounts(await api('GET','/army/list')),baseline));
  const reinit=responseWait(r=>r.url()===backend+'/player/init'&&r.request().method()==='POST');await page.reload({waitUntil:'domcontentloaded'});check('原同号新浏览器轮次重新登录',(await(await reinit).json()).data.playerId===uid);await page.waitForTimeout(1000);await page.evaluate(hideGuideBoard);
  if((await page.evaluate(scene)).nodes.some(n=>n.name==='离线汇总知道了')){await tap({name:'离线汇总知道了'});await wait('新轮次真实关闭离线汇总',()=>page.evaluate(scene),value=>!value.nodes.some(n=>n.name==='离线汇总知道了'));}
  await page.evaluate(()=>window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('Guide').getComponent('GuideView').setOverlaySuppressed('repeat-acceptance-fixture',true));
  if((await page.evaluate(scene)).nodes.some(n=>n.name==='giftPopup')){await tap({name:'close',within:'giftPopup'});await wait('新轮次真实关闭礼包',()=>page.evaluate(scene),value=>!value.nodes.some(n=>n.name==='giftPopup'));}
  await tap({name:'Nav-world'});await wait('新轮次真实地图及无历史参数',()=>page.evaluate(scene),value=>value.resources.length>0&&value.nodes.some(n=>n.name==='world')&&value.lastMarch===null);
  const afterReload=await page.evaluate(scene),reloadHome=afterReload.home.find(h=>h.key==='CITY:'+uid);check('新轮次自身城真实绘出',!!reloadHome);await tap({uuid:reloadHome.uuid});await tap({name:'MarchButton'});await wait('无历史轮次显示真实空态再次入口',()=>page.evaluate(scene),value=>value.nodes.some(n=>n.name==='RepeatLast'));
  const emitted=[];const capture=r=>{if(r.url()===backend+'/world/march'&&r.method()==='POST')emitted.push(r.postDataJSON());};page.on('request',capture);await tap({name:'RepeatLast'});await wait('无成功历史给出明确原因',()=>page.evaluate(scene),value=>value.nodes.some(n=>n.text==='还没有成功出征过，没有可以重复的队伍'));await page.waitForTimeout(600);page.off('request',capture);check('无成功历史点击确实没有派遣网络请求',emitted.length===0);check('无历史负控按兵种库存完全不变',isDeepStrictEqual(armyCounts(await api('GET','/army/list')),baseline));await page.screenshot({path:path.join(out,'repeat-no-history.png')});check('所有浏览器轮次无脚本和控制台错误',!requests.some(r=>r.kind==='pageerror'||r.kind==='console'&&r.level==='error'));
 }
 exit=0;
}catch(error){failure=redactEvidence({name:error.name,message:error.message,stack:error.stack});console.error(failure);if(page){await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});const diagnosis=await page.evaluate(()=>{const game=window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game');return {currentNav:game?.getComponent('PanelNav')?.current(),children:game?.children.map(node=>({name:node.name,active:node.activeInHierarchy,sibling:node.getSiblingIndex()}))};}).catch(()=>null);fs.writeFileSync(path.join(out,'nav-diagnosis.actual.json'),JSON.stringify(diagnosis,null,2));}}finally{if(browser){try{await browser.close();browserClosed=true;}catch(error){exit=1;failure={stage:'browser-close',message:error.message};}}if(preview){try{await preview.close();previewClosed=true;}catch(error){exit=1;failure={stage:'preview-close',message:error.message};}}fs.writeFileSync(path.join(out,'result.actual.json'),JSON.stringify(redactEvidence({exit,checks,requests,uid,failure,boundary:'New owned memory city16/time100 UID, actual HERO mail input fixture; real UI first/repeat GATHER, explicit confirmation, pointer/Escape cancellation with zero sends, modal keyboard focus, per-unit returns and fresh browser no-history negative; real insufficient-troop loss flow/native/ordinary1x not exercised',cleanup:{browserClosed,previewClosed},baseline,expectedUnits,diagnosticOnly:process.env.REPEAT_DIAG_ONLY==='1'}),null,2));console.log(JSON.stringify({exit,passed:checks.filter(x=>x.passed).length,failed:checks.filter(x=>!x.passed).length,failure}));}process.exit(exit);
