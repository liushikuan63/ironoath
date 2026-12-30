// #3008. Derived from #3007. Synthetic, loopback only. No direct dispatch, clock override or injected telemetry.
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
    env:{...process.env, IRONOATH_OPS_TOKEN:ops},
    cwd:out,windowsHide:true,stdio:['pipe','pipe','pipe']})
r.pid=child.pid

let backend, browser, stopped=false, startupErrors=[]
for(const input of [child.stdout,child.stderr]){
  createInterface({input}).on('line',l=>{
    if(l.startsWith('WEB_READY='))backend='http://'+host+':'+Number(l.slice(10))
    if(l==='WEB_STOPPED')stopped=true
    if(!backend && /Exception|ERROR|^Error:/.test(l))startupErrors.push(l.slice(0,180))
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


import http from 'node:http'
import net from 'node:net'
const list='/stage/list', receiptPaths=[list]
let phase='boot', victim
r.profile={latency:400,downloadThroughput:50000,uploadThroughput:50000,connectionType:'cellular3g'}
let preview,activeRun,block,releaseOld
function capture(x,body,path,seq) {
  const j=JSON.parse(body)
  const file=x.mode+'-http-'+seq+'.json'
  writeFileSync(fp(file),body)
  return {file,sha:hash(body),bytes:body.length,code:j.code,trace:j.traceId,
    result:j.code===0?{count:j.data.stages.length,reason:j.data.stages[0].lockedReason}:j.msg}
}
// Preserve every successful payload byte for byte. Rejections come from the dev backend.
const relay=http.createServer(async(req,res)=>{
  const x=activeRun
  const path=new URL(req.url,backend).pathname
  const chunks=[]
  for await(const b of req)chunks.push(b)
  const data=Buffer.concat(chunks)
  const hit=req.method!=='OPTIONS'&&receiptPaths.includes(path)
  let row
  if(hit){
    row={phase,seq:x.wire.length,path,at:Date.now(),method:req.method,player:hash(req.headers['x-player-id']||'')}
    x.wire.push(row)
    if(phase==='old'){row.held=true}
    if(phase==='mixed'&&x.wire.every(y=>y.cut!=='503')){
      row.cut='503'
      row.cutAt=Date.now()
      dump()
      res.writeHead(503,{'Access-Control-Allow-Origin':req.headers.origin,'Content-Length':'0'})
      return res.end()
    }
    if(phase==='business'){
      row.unknownSyntheticPlayer=hash(victim)
      req.headers['x-player-id']=victim
    }
    row.forward=Date.now()
  }
  const up=http.request(backend+req.url,{method:req.method,headers:{...req.headers,host:new URL(backend).host}},async resp=>{
    if(!hit){res.writeHead(resp.statusCode,resp.headers);return resp.pipe(res)}
    try{
      const buf=[]
      for await(const b of resp)buf.push(b)
      const body=Buffer.concat(buf)
      Object.assign(row,{replyAt:Date.now(),status:resp.statusCode},capture(x,body,path,row.seq))
      if(row.held)await new Promise(ok=>{releaseOld=ok;dump()})
      row.sent=Date.now()
      res.writeHead(resp.statusCode,resp.headers)
      res.end(body)
    }catch(e){x.errors.push('relay '+e.message);res.destroy()}
  })
  up.on('error',e=>{if(hit)x.errors.push(e.code);res.destroy()})
  up.end(data)
})
relay.on('upgrade',(req,socket,head)=>{
 const dest=net.connect(Number(new URL(backend).port),host,()=>{
  const lines=Object.entries(req.headers).map(([k,v])=>k+': '+(k==='host'?new URL(backend).host:v))
  dest.write(['GET '+req.url+' HTTP/1.1',...lines,'',''].join('\r\n'))
  dest.write(head);socket.pipe(dest);dest.pipe(socket)
 })
 for(const s of [socket,dest])s.on('error',()=>{socket.destroy();dest.destroy()})
 socket.on('close',()=>dest.destroy())
 dest.on('close',()=>socket.destroy())
})
relay.listen(0,host);await once(relay,'listening')
const api=r.api='http://'+host+':'+relay.address().port
async function call(path,pid,body){
  const headers={'Content-Type':'application/json'}
  if(pid)headers['X-Player-Id']=pid
  if(path==='/ops/mail/send')headers['X-Ops-Token']=ops
  const res=await fetch(backend+path,{method:body?'POST':'GET',headers,redirect:'error',
    signal:AbortSignal.timeout(15000),body:body&&JSON.stringify({...body,requestId:nonce()})})
  const j=await res.json()
  r.setup.push({path,player:pid&&hash(pid),status:res.status,code:j.code,traceId:j.traceId,at:Date.now()})
  dump()
  assert(res.ok&&j.code===0,path+' '+j.code+' '+(j.msg||''))
  return j.data
}
async function prepare(nickName){
  const device='b16-local-stage-'+nonce()
  const {playerId:pid}=await call(login,null,{deviceId:device,nickName,clientTime:Date.now(),wxCode:''})
  return {device,pid}
}

async function play(mode) {
  const {device,pid:player}=await prepare('关卡验收')
  victim='missing-'+nonce()
  const x=activeRun={mode,player:hash(player),requests:[],wire:[],errors:[],boot:[],clicks:[],controls:[],ws:0,bound:0,
    cdp:[],mains:[],shots:{},states:{},backend:{},failures:[]}
  r.runs.push(x)
  phase='boot'
  let page
  const dropped=new Set()
  const ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,serviceWorkers:'block'})
  await ctx.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin===api && u.pathname===list && route.request().method()==='GET'
      && ((phase==='boot'&&mode==='cold')||phase==='exhaust'||(phase==='mixed'&&!dropped.has(phase)))){
      dropped.add(phase)
      return route.abort('connectionreset')
    }
    if([preview.origin,api].includes(new URL(route.request().url()).origin))return route.continue()
    r.blocked.push('nonlocal');return route.abort()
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
  const cdp=await ctx.newCDPSession(page)
 await cdp.send('Network.enable')
 const ids=new Map(),extra=new Map()
 cdp.on('Network.requestWillBeSent',e=>{
  const u=new URL(e.request.url)
  if(u.origin!==api)return
  const rec={path:u.pathname,method:e.request.method,rule:extra.get(e.requestId),t:e.timestamp}
  ids.set(e.requestId,rec);x.cdp.push(rec)
 })
 cdp.on('Network.requestWillBeSentExtraInfo',e=>{
  extra.set(e.requestId,e.appliedNetworkConditionsId)
  if(ids.has(e.requestId))ids.get(e.requestId).rule=e.appliedNetworkConditionsId
 })
 cdp.on('Network.loadingFailed',e=>{const x=ids.get(e.requestId);if(x){x.fail=e.errorText;x.elapsed=Math.round(1000*(e.timestamp-x.t))}})
 cdp.on('Network.loadingFinished',e=>{const x=ids.get(e.requestId);if(x)x.elapsed=Math.round(1000*(e.timestamp-x.t))})

  {
    x.ruleIds=(await cdp.send('Network.emulateNetworkConditionsByRule',{offline:false,matchedNetworkConditions:[{urlPattern:api+'/*',...r.profile}]})).ruleIds
  }
  const todo=[],watch=new Map()
  const main=readFileSync(join(root,'assets/main/index.js'),'utf8')
  const served=main.replaceAll('http://localhost:8080',api).replaceAll('ws://localhost:8080/ws',api.replace('http:','ws:')+'/ws')
  x.preview={disk:hash(main),http:main.split('http://localhost:8080').length-1,ws:main.split('ws://localhost:8080/ws').length-1,expected:hash(served)}
  assert.equal(x.preview.disk,build.main)
  page.on('pageerror',e=>x.errors.push('page '+e.name))
  page.on('crash',()=>x.errors.push('crash'))
  page.on('console',m=>{
    if(m.type()==='error'&&/503|ERR_CONNECTION_RESET/.test(m.text())&&m.location().url===api+list)(x.injectedErrors??=[]).push({phase,text:m.text().slice(0,105)})
    else if(m.type()==='error')x.errors.push('console '+m.text().split('?')[0].slice(0,50))
    if(m.type()==='warning')(x.warnings??=[]).push({phase,at:Date.now(),text:m.text().split('?')[0].slice(0,155)})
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
    if(u.origin!==api||req.method()==='OPTIONS'||![...receiptPaths,login,version,gift].includes(path))return
    const row={index:x.requests.length,phase,path,at:Date.now(),method:req.method()}
    if(path===login)row.sameDevice=req.postDataJSON().deviceId===device
    if(receiptPaths.includes(path)){
      row.player=hash(req.headers()['x-player-id']||'')
      if(req.postDataBuffer()){
        row.requestSha=hash(req.postDataBuffer())
        row.key=req.postDataJSON().requestId
      }
    }
    x.requests.push(row);watch.set(req,row)
  })
  page.on('requestfailed',req=>{
    const y=watch.get(req)
    if(y)Object.assign(y,{failed:req.failure()?.errorText,atFailure:Date.now()})
  })
  page.on('response',res=>todo.push((async()=>{
    if(res.url()===preview.origin+'/assets/main/index.js')x.mains.push(hash(await res.body()))
    const y=watch.get(res.request())
    if(!y)return
    if(res.status()===503&&y.path===list){Object.assign(y,{status:503,done:Date.now()});return}
    const buf=await res.body(), j=JSON.parse(buf)
    if(y.path===login)y.player=hash(j.data.playerId)
    if(y.path===gift)y.popup=!!j.data.popup
    if(y.path===version)y.tuning=j.data.networkTuning
    if(receiptPaths.includes(y.path)){y.sha=hash(buf);y.trace=j.traceId}
    Object.assign(y,{status:res.status(),code:j.code,done:Date.now()})
  })().catch(e=>x.errors.push('capture '+e.message.slice(0,100)))))
  const rows=(p,i=0)=>x.requests.slice(i).filter(y=>y.done&&y.path===p)
  async function get(p,i=0){
    const completed=()=>rows(p,i).find(y=>y.status===200)
    await until(completed,'missing '+p+' during '+phase)
    return completed()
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
    return index
  }
  async function overlays(){
    for(let n=0;n<3;n++){
      if(await hideGuideOverlay(page))x.controls.push({phase,hidden:'guide',at:Date.now()})
      if(await active('OfflineReport'))await click('离线汇总知道了','OfflineReport')
      else if(await active('giftPopup'))await click('close','giftPopup')
      else break
    }
  }

  function observe(){
    const cc=window.cc,scene=cc.director.getScene()
    function find(n,key){
      if(!n?.activeInHierarchy)return
      if(n.name===key)return n
      for(const c of n.children){const v=find(c,key);if(v)return v}
    }
    const panel=find(scene,'stage')
    const label=(n,key)=>find(n,key)?.getComponent(cc.Label)?.string??null
    const row=find(panel,'StageRow')
    return {visible:!!panel,header:label(panel,'Header'),title:label(row,'Title'),extra:label(row,'Extra'),
      summary:label(panel,'SummaryTitle'),message:label(panel,'SummaryText'),notice:label(find(scene,'NetworkNotice'),'Text')}
  }
  async function shot(label){
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))
    const name=mode+'-'+label+'.png'
    const state=await page.evaluate(observe).catch(()=>null)
    x.states[label]={...state,at:Date.now(),requests:x.requests.length}
    x.shots[name]=hash(await page.screenshot({path:fp(name)}))
    x.states[label].after=await page.evaluate(observe)
    console.log(mode,label,JSON.stringify(state))
    dump()
  }
  const stageRows=()=>x.requests.filter(y=>y.path===list)
  const signals=()=>x.warnings?.filter(w=>w.text.startsWith('[net]')&&w.text.includes(list))??[]
  const givenUp=()=>signals().some(w=>w.text.includes('givenUp')&&w.phase===phase)
  async function nav(){
    await overlays()
    if(!await active('Nav-stage'))await click('Nav-more')
    return click('Nav-stage')
  }
  async function refresh(label){
    phase=label
    const i=await nav()
    await waitVisible('stage')
    // A navigation GET is dispatched synchronously. Allow the entire API timeout for a missing GET.
    const ms=rows(version)[0].tuning.requestTimeoutMs
    const start=Date.now()
    while(!stageRows().some(y=>y.index>=i)&&Date.now()-start<ms)await delay(40)
    if(!stageRows().some(y=>y.index>=i)){
      x.failures.push(label+'-no-list-after-click')
      await shot(label+'-missing')
      return false
    }
    return i
  }
  async function closeSummary(){
    if(await active('SummaryCloseButton'))await click('SummaryCloseButton','stage')
  }
  async function upgrade(){
    const before=await call('/city/list',player)
    const main=c=>c.buildings.find(v=>v.configId==='main_city')
    x.backend.before=main(before).level
    const rewards=Object.entries(before.resources).flatMap(([id,v])=>{
      const count=v.cap-v.current
      return Number.isSafeInteger(count)&&count>0?[{type:'RESOURCE',id,count,name:id}]:[]
    })
    if(rewards.length){
      await call('/ops/mail/send',null,{playerId:player,title:'合成资源',text:'本机验收',actor:'stage-web',rewards})
      await call('/mail/claimAll',player,{})
    }
    const started=await call('/city/upgrade',player,{configId:'main_city'})
    const {buildingId}=started
    for(let i=0;i<4;i++){
      const next=main(await call('/city/list',player))
      if(next.level===x.backend.before+1){x.backend.after=next.level;return}
      await call('/city/speedUp',player,{buildingId,source:'GOLD',itemId:null})
    }
    throw Error('upgrade did not settle')
  }
  try{
    await page.goto(preview.origin+'/?panel=stage',{waitUntil:'domcontentloaded',timeout:35000})
    const init=await get(login)
    await until(()=>x.bound,'WS bind')
    preview.assertRewritten()
    assert(init.sameDevice&&init.player===x.player)
    if(mode==='cold'){
      await until(givenUp,'cold: no givenUp')
      await waitVisible('SummaryTitle')
      await shot('given-up')
    }else{
      await get(list)
      await waitVisible('StageRow')
    }
    const offer=await get(gift)
    await until(()=>x.boot.some(y=>y.started),'boot')
    if(offer.popup)await waitVisible('giftPopup')
    await overlays()
    await shot('initial')
    if(mode==='cold'){
      await closeSummary()
      const i=await refresh('reopen')
      if(i!==false){
        await get(list,i)
        await waitVisible('StageRow')
        await shot('recovered')
      }
      phase='leave'
      await click('Nav-city')
      await waitVisible('city')
      const re=await refresh('reenter')
      if(re!==false){
        await get(list,re)
        await waitVisible('StageRow')
        await shot('reentered')
      }
    }else{
      const i=await refresh('mixed')
      if(i!==false){
        await until(()=>signals().some(w=>w.text.endsWith(' 2')),'second retry')
        await shot('retry')
        await get(list,i)
        await shot('mixed-ok')
        const j=await refresh('exhaust')
        assert.notEqual(j,false)
        await until(givenUp,'live: no givenUp')
        await waitVisible('SummaryTitle')
        await shot('exhausted')
        await closeSummary()
        const k=await refresh('manual')
        assert.notEqual(k,false)
        await get(list,k)
        await shot('manual')
        const z=await refresh('business')
        assert.notEqual(z,false)
        await get(list,z)
        await waitVisible('SummaryTitle')
        await shot('rejected')
        if(x.states.rejected.message!=='玩家不存在') x.failures.push('private-detail-visible')
        await closeSummary()
        const old=await refresh('old')
        assert.notEqual(old,false)
        await until(()=>releaseOld,'old list not held',3500)
        await upgrade()
        const fresh=await refresh('new')
        assert.notEqual(fresh,false)
        await get(list,fresh)
        await shot('new')
        phase='release'
        releaseOld();releaseOld=null
        await until(()=>x.requests[old].done,'old reply not delivered',5000)
        await shot('late')
      }
    }
    await Promise.all(todo)
    assert.deepEqual(x.mains,[x.preview.expected])
    console.log(mode,x.failures,x.errors)
  }catch(e){
    await shot('failure').catch(()=>{})
    throw e
  }finally{
    releaseOld?.();releaseOld=null
    await ctx.close()
    dump()
  }
}
try{
  await until(()=>backend,'Spring startup',60000)
  r.backend=backend
  browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  r.browser=browser.version()

  preview=await startPreviewServer({root,backend:api,port:await free(),host})
  for(const mode of ['cold','live'])await play(mode)
  if(r.runs.some(x=>x.failures.length||x.errors.length))process.exitCode=1
}catch(e){
  r.failure=e.message.slice(0,250)
  throw e
}finally{
  if(browser)await browser.close()
  if(preview)await preview.close()
  relay.close();relay.closeAllConnections()
  child.stdin.end()
  const timer=setTimeout(()=>{if(!r.shutdown)child.kill()},14000)
  await exit
  clearTimeout(timer)
  r.closed=stopped
  r.end=new Date().toISOString()
  dump()
}
