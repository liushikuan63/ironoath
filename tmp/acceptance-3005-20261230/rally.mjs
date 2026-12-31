// #3005. Synthetic, loopback only. No direct dispatch, clock override or injected telemetry.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const helper = name => import(pathToFileURL(resolve('tools/lib/'+name+'.mjs')))
const {startPreviewServer} = await helper('preview-server')
const {clickNodeViaCocos} = await helper('cocos-click')
const {hideGuideOverlay} = await helper('guide-overlay')
const [out,java]=process.argv.slice(2)
const fp = name=>join(out,name)
const hash = x=>createHash('sha256').update(x).digest('hex')
const put = (name,obj)=>writeFileSync(fp(name),JSON.stringify(obj,null,2)+'\n')
const inputs = JSON.parse(readFileSync(fp('inputs.json')))
const host='127.0.0.1', nonce=()=>randomBytes(16).toString('hex'), ops=nonce()
const r={start:new Date().toISOString(),node:process.version,viewport:{width:1920,height:1080},setup:[],runs:[],blocked:[]}
const dump=()=>put('run.json',r)
const child=spawn(java,['-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+out,'@'+fp('cp'),'CityHost',
  '--server.address='+host,'--server.port=0','--spring.profiles.active=dev','--ironoath.storage=memory',
  '--ironoath.config-dir='+fp('config'),'--server.compression.enabled=false','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/unused'],
  {
    env:{...process.env, IRONOATH_OPS_TOKEN:ops, IRONOATH_DEV_CITY_LEVEL:'16', IRONOATH_DEV_START_AMOUNT:'100000'},
    cwd:out,windowsHide:true,stdio:['pipe','pipe','pipe']})
r.pid=child.pid
const snapshots=[]
let api, browser, stopped=false, startupErrors=[]
for(const input of [child.stdout,child.stderr]){
  createInterface({input}).on('line',l=>{
    if(l.startsWith('WEB_READY='))api='http://'+host+':'+Number(l.slice(10))
    if(l.startsWith('READBACK='))snapshots.push(JSON.parse(l.slice(9)))
    if(l==='WEB_STOPPED')stopped=true
    if(!api && /Exception|ERROR|^Error:/.test(l))startupErrors.push(l.slice(0,180))
  })
}
const exit=once(child,'exit').then(([code,signal])=>{r.shutdown={code,signal}})
async function until(ready,label,ms=20000){
  const end=Date.now()+ms
  while(!ready()){
    if(Date.now()>end||r.shutdown)throw Error(label+' '+startupErrors.slice(-3).join(' '))
    await delay(40)
  }
}
async function free(){
  const s=createServer()
  s.listen(0,host)
  await once(s,'listening')
  const port=s.address().port
  await new Promise(ok=>s.close(ok))
  return port
}
const build=inputs.build, root=resolve(build.root)
const track='/ops/track/batch',version='/ops/app/version',login='/player/init',gift='/gift/popup'

const unitId='unit_infantry_t1',hero='hero_ssr_01',itemId='item_speedup_train_1h'
const troops=[{unitId,count:1}]
const list='/rally/list', quit='/rally/quit', cancel='/rally/cancel'
let preview, rallyId
async function call(path,pid,body){
  const headers={'Content-Type':'application/json'}
  if(pid)headers['X-Player-Id']=pid
  if(path==='/ops/mail/send')headers['X-Ops-Token']=ops
  const res=await fetch(api+path,{method:body?'POST':'GET',headers,redirect:'error',
    signal:AbortSignal.timeout(15000),body:body&&JSON.stringify({...body,requestId:nonce()})})
  const j=await res.json()
  r.setup.push({path,player:pid&&hash(pid),status:res.status,code:j.code,traceId:j.traceId,at:Date.now()})
  dump()
  assert(res.ok&&j.code===0,path+' '+j.code+' '+(j.msg||''))
  return j.data
}
async function prepare(nickName){
  const device='b16-rally-'+nonce()
  const {playerId:pid}=await call(login,null,{deviceId:device,nickName,clientTime:Date.now(),wxCode:''})
  return {device,pid}
}
async function army(pid){
  const u=(await call('/army/list',pid)).units.find(u=>u.unitId===unitId)
  assert(u)
  return u.count
}
async function train(pid){
  await call('/ops/mail/send',null,{playerId:pid,title:'本地集结联验',text:'合成前置',actor:'local-rally',
    rewards:[{type:'HERO',id:hero,count:1,name:hero},{type:'ITEM',id:itemId,count:1,name:itemId}]})
  await call('/mail/claimAll',pid,{})
  assert((await call('/hero/lineup',pid,{presetIndex:0,main:hero,sub1:null,sub2:null})).troopCap>0)
  const city=await call('/city/list',pid)
  const free=Array.from({length:city.gridSize**2},(_,i)=>({gridX:i%city.gridSize,gridY:Math.floor(i/city.gridSize)}))
    .find(c=>!city.buildings.some(b=>c.gridX===b.gridX&&c.gridY===b.gridY))
  assert(free)
  await call('/city/upgrade',pid,{configId:'barracks',...free})
  const b=(await call('/city/list',pid)).buildings.find(b=>b.configId==='barracks')
  if(b.status!=='IDLE')await call('/city/speedUp',pid,{buildingId:b.id,source:'GOLD',itemId:null})
  const before=await army(pid)
  await call('/army/train',pid,{unitId,count:1})
  await call('/army/speedUp',pid,{unitId,seconds:null,itemId})
  const after=await army(pid)
  assert.equal(after,before+1)
  return after
}
async function setup(){
  const leader=await prepare('集结甲'),member=await prepare('集结乙')
  const {squad}=await call('/squad/create',leader.pid,{name:'RS'+nonce().slice(0,5)})
  await call('/squad/join',member.pid,{squadId:squad.id})
  r.trained=[await train(leader.pid),await train(member.pid)]
  const {rally}=await call('/rally/squad',leader.pid,{targetCoord:{x:400,y:400},targetType:'PLAYER_CITY',troops,heroes:[]})
  r.rallyId=rallyId=rally.rallyId
  assert(rallyId&&rally.initiatorId===leader.pid)
  await joinMember(member.pid)
  return {leader,member}
}
async function joinMember(pid){
  const {rally}=await call('/rally/join',pid,{rallyId,troops,heroes:[]})
  assert(rally.joinedCount===2&&rally.totalTroops===2)
}
async function state(actors,stage){
  const {leader,member}=actors
  const data=await call(list,leader.pid)
  r[stage]={army:[await army(leader.pid),await army(member.pid)],rallies:data.rallies}
  dump()
}
async function play({device,pid:player},action){
  const phaseName=action.slice(7), label=action===quit?'退出':'取消集结'
const x={requests:[],boot:[],errors:[],warnings:0,ws:0,bound:0,mains:[],clicks:[],shots:{},checks:[],controls:[],action,player:hash(player)}
r.runs.push(x)
let phase='idle', ctx, page
  ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,serviceWorkers:'block'})
  x.origin=preview.origin
  let release
  const held=new Promise(ok=>{release=ok})
  await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(![preview.origin,api].includes(url.origin)){r.blocked.push('http');return route.abort()}
    if(url.origin===api&&url.pathname===action&&route.request().method()==='POST'){
      x.held=Date.now()
      await held
      x.released=Date.now()
    }
    return route.continue()
  })
  await ctx.addInitScript(({api,device})=>{
    if(!localStorage.getItem('ironoath.deviceId'))localStorage.setItem('ironoath.deviceId',device)
    window.pointerProof=[]
    for(const t of ['mousedown','mouseup'])addEventListener(t,e=>window.pointerProof.push({type:e.type,x:e.clientX,y:e.clientY,trusted:e.isTrusted,at:Date.now()}),true)
    window.WebSocket=new Proxy(window.WebSocket,{construct(t,args){
      if(new URL(args[0]).origin!==api.replace('http:','ws:'))throw Error('Blocked non-local WebSocket')
      return Reflect.construct(t,args)
    }})
  },{api,device})
  page=await ctx.newPage()
  const todo=[],watch=new Map()
  const main=readFileSync(join(root,'assets/main/index.js'),'utf8')
  const served=main.replaceAll('http://localhost:8080',api).replaceAll('ws://localhost:8080/ws',api.replace('http:','ws:')+'/ws')
  x.preview={disk:hash(main),http:main.split('http://localhost:8080').length-1,ws:main.split('ws://localhost:8080/ws').length-1,expected:hash(served)}
  assert.equal(x.preview.disk,build.main)
  page.on('pageerror',e=>x.errors.push('page '+e.name))
  page.on('crash',()=>x.errors.push('crash'))
  page.on('console',m=>{
    if(m.type()==='error')x.errors.push('console '+m.text().split('?')[0].slice(0,50))
    if(m.type()==='warning')(x.warningTypes??=[]).push(m.text().split('?')[0].slice(0,70))
    if(m.text().startsWith('[boot] {')){
      const {started,clientVersion,platform,playerId,blocked}=JSON.parse(m.text().slice(7))
      x.boot.push({started,clientVersion,platform,player:playerId&&hash(playerId),blocked})
    }
  })
  page.on('websocket',s=>{
    x.ws++
    s.on('framereceived',({payload})=>{try{if(JSON.parse(payload).type==='bound')x.bound++}catch{}})
  })
  page.on('request',req=>{
    const u=new URL(req.url()),path=u.pathname
    if(u.origin!==api||req.method()==='OPTIONS')return
    if(![version,login,gift,list,quit,cancel,track].includes(path))return
    const row={phase,path,method:req.method(),at:Date.now(),index:x.requests.length}
    if(path===login)row.sameDevice=req.postDataJSON().deviceId===device
    if(path===version)row.version=req.postDataJSON().clientVersion
    if([list,quit,cancel,track].includes(path)){
      const pid=req.headers()['x-player-id']
      row.player=pid?hash(pid):null
      const buf=req.postDataBuffer()
      if(buf){
        row.requestSha=hash(buf)
        const {events,droppedBatches,rallyId,troops,heroes,requestId}=req.postDataJSON()
        row.body={events,droppedBatches,rallyId,troops,heroes,requestId}
      }
    }
    watch.set(req,row);x.requests.push(row)
  })
  async function response(res){
    if(res.url()===preview.origin+'/assets/main/index.js')x.mains.push(hash(await res.body()))
    const row=watch.get(res.request())
    if(!row)return
    const buf=await res.body(), j=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf))
    const {data,code,serverNow,traceId}=j
    Object.assign(row,{status:res.status(),code,serverNow,traceId,traceHeader:res.headers()['x-trace-id'],bytes:buf.length})
    if(row.path===login){
      assert(data.playerId)
      row.player=hash(data.playerId)
      assert(player===data.playerId,'account changed')
    }else if(row.path===version)Object.assign(row,{policy:data.trackPolicy,latest:data.latest,forceUpdate:data.forceUpdate})
    else if(row.path===gift)row.popup=data.popup
    else{
      row.sha=hash(buf)
      row.file=phaseName+'-http-'+row.index+'.json'
      writeFileSync(fp(row.file),buf)
      row.data=data
    }
    row.done=Date.now()
    dump()
  }
  page.on('response',res=>todo.push(response(res).catch(e=>x.errors.push('capture '+e.message.slice(0,100)))))
  const rows=(path,i=0)=>x.requests.slice(i).filter(y=>y.path===path&&y.done)
  async function get(path,i=0){
    await until(()=>rows(path,i).length,'missing '+path+' phase '+phase,30000)
    const y=rows(path,i)[0]
    assert(y.status===200&&y.code===0,path+' response '+y.code)
    return y
  }
  async function shot(name){
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
    const file=phaseName+'-'+name+'.png'
    x.shots[file]=hash(await page.screenshot({path:fp(file)}))
    dump()
  }
  function visible(key){
    const find=n=>n?.activeInHierarchy&&(n.name===key||n.children.some(find))
    return !!find(window.cc?.director?.getScene())
  }
  const waitVisible=(key,timeout=8000)=>page.waitForFunction(visible,key,{timeout})
  const active=key=>page.evaluate(visible,key)
  async function click(target,within,path){
    const opts=typeof target==='string'?{name:target,within}:target
    const start=Date.now(), index=x.requests.length
    const p=await clickNodeViaCocos(page,opts)
    const pointer=await page.evaluate(()=>window.pointerProof.splice(0))
    x.clicks.push({phase,opts,start,index,path,...p,pointer,end:Date.now()})
    dump()
    assert(p.clicked&&p.verified&&pointer.length===2&&pointer.every(e=>e.trusted),'failed click '+JSON.stringify(opts)+' '+p.reason)
    if(path)return get(path,index)
  }
  async function overlays(){
    for(let n=0;n<3;n++){
      if(await hideGuideOverlay(page))x.controls.push({phase,hidden:'guide',at:Date.now()})
      if(await active('OfflineReport'))await click('离线汇总知道了','OfflineReport')
      else if(await active('giftPopup'))await click('close','giftPopup')
      else break
    }
  }
  async function snapshot(label){
    const index=snapshots.length
    child.stdin.write(player+'\n')
    await until(()=>snapshots.length>index,'readback')
    const s=snapshots[index]
    s.phase=phaseName+"-"+label
    s.at=Date.now()
    for(const e of s.rows)e.playerId=hash(e.playerId)
    put('store.json',snapshots)
    return s
  }

  const info=()=>page.evaluate(()=>{
    const app=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getComponent('GameBootstrap')
    return {pending:app.trackClient.pendingCount(),inFlight:app.trackClient.inFlight,
      events:app.trackClient.queue.queue,at:Date.now()}
  })
  const interval=inputs.policy.TRACK_BATCH_FLUSH_SECONDS*1000
  async function checkpoint(){
    const start=Date.now()
    await delay(interval+850)
    await Promise.all(todo)
    const client=await info(), first=await snapshot(phase)
    assert(client.pending===0&&client.inFlight===0,'pending')
    if(first.health.pendingEvents)await delay(interval+500)
    const last=await snapshot(phase)
    x.checks.push({phase,start,client,requests:x.requests.length,store:snapshots.length-1,end:Date.now()})
    dump()
    assert.equal(last.health.pendingEvents,0)
  }
  function social(){
    const panel=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('social')
    const rows=[],tabs=[]
    function walk(n){
      if(!n?.activeInHierarchy)return
      if(n.name==='ActionButton')rows.push({uuid:n.uuid,text:n.getChildByName('Caption')?.getComponent(window.cc.Label)?.string})
      if(n.name.startsWith('Tab_'))tabs.push(n.name)
      n.children.forEach(walk)
    }
    walk(panel)
    return {rows,tabs}
  }
  try{
    await page.goto(preview.origin+'/?panel=social',{waitUntil:'domcontentloaded',timeout:35000})
    const v=await get(version), init=await get(login),offer=await get(gift)
    await until(()=>x.bound,'WS bind')
    preview.assertRewritten()
    assert(init.sameDevice&&init.player===hash(player))
    assert.equal(v.policy.flushSeconds,inputs.policy.TRACK_BATCH_FLUSH_SECONDS)
    assert.equal(v.policy.maxBatchSize,inputs.policy.TRACK_BATCH_MAX_SIZE)
    await waitVisible('Tab_rally')
    if(offer.popup)await waitVisible('giftPopup')
    await overlays()
    await shot('idle')
    phase='switch'
    for(let turn=0;turn<2;turn++){
      const res=await click('Tab_rally','social',list)
      assert(res.data.rallies.some(z=>z.rallyId===rallyId&&z.joinedCount===2))
      await delay(350)
      const ui=await page.evaluate(social)
      x.controls.push({phase,ui})
      dump()
      if(turn===0)await click(ui.tabs.find(n=>n!=='Tab_rally'),'social')
    }
    await checkpoint()
    phase=phaseName
    const ui=await page.evaluate(social)
    const matches=ui.rows.filter(z=>z.text===label)
    assert.equal(matches.length,1,JSON.stringify(ui))
    await shot('before')
    const i=x.requests.length
    await click({uuid:matches[0].uuid,within:'social'})
    await until(()=>x.held,'action POST')
    x.inQueue=await info()
    dump()
    release()
    const reply=await get(action,i)
    assert.equal(reply.body.rallyId,rallyId)
    await delay(550)
    x.after=await page.evaluate(social)
    await shot('after')
    await checkpoint()
    phase='idle-after'
    await checkpoint()
    await Promise.all(todo)
    assert(!x.errors.length,JSON.stringify(x.errors))
  }catch(e){
    await shot('failure').catch(()=>{})
    throw e
  }finally{
    release()
    await ctx.close()
  }
}
try{
  await until(()=>api,'Spring startup',60000)
  r.api=api
  browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  r.browser=browser.version()
  const actors=await setup()
  preview=await startPreviewServer({root,backend:api,port:await free(),host})
  await state(actors,'joined')
  await play(actors.member,quit)
  await state(actors,'exited')
  await joinMember(actors.member.pid)
  await state(actors,'rejoined')
  await play(actors.leader,cancel)
  await state(actors,'cancelled')
}catch(e){
  r.failure=e.message.slice(0,250)
  throw e
}finally{
  if(preview)await preview.close()
  if(browser)await browser.close()
  child.stdin.end()
  const timer=setTimeout(()=>{if(!r.shutdown)child.kill()},14000)
  await exit
  clearTimeout(timer)
  r.closed=stopped
  r.end=new Date().toISOString()
  dump()
}
