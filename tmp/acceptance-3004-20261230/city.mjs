// #3004. Synthetic, loopback only. No direct dispatch, clock override or injected telemetry.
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
const host='127.0.0.1', device='b16-web-'+randomBytes(16).toString('hex')
const r={start:new Date().toISOString(),node:process.version,viewport:{width:1920,height:1080},device:hash(device),runs:[],blocked:[]}
const dump=()=>put('run.json',r)
const child=spawn(java,['-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+out,'@'+fp('cp'),'CityHost',
  '--server.address='+host,'--server.port=0','--spring.profiles.active=dev','--ironoath.storage=memory',
  '--ironoath.config-dir='+fp('config'),'--server.compression.enabled=false','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/unused'],
  {cwd:out,windowsHide:true,stdio:['pipe','pipe','pipe']})
r.pid=child.pid
const snapshots=[]
let api, browser, player, stopped=false, startupErrors=[]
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
const city='/city/list',up='/city/upgrade',speed='/city/speedUp',collect='/city/collect'
const x={requests:[],boot:[],errors:[],warnings:0,ws:0,bound:0,mains:[],clicks:[],shots:{},checks:[],controls:[]}
r.runs.push(x)
let phase='idle', preview, ctx, page
async function run(){
  preview=await startPreviewServer({root,backend:api,port:await free(),host})
  ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,serviceWorkers:'block'})
  x.origin=preview.origin
  await ctx.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(![preview.origin,api].includes(url.origin)){r.blocked.push('http');return route.abort()}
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
    if(m.type()==='warning')x.warnings++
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
    if(![version,login,gift,city,up,speed,collect,track].includes(path))return
    const row={phase,path,method:req.method(),at:Date.now(),index:x.requests.length}
    if(path===login)row.sameDevice=req.postDataJSON().deviceId===device
    if(path===version)row.version=req.postDataJSON().clientVersion
    if([city,up,speed,collect,track].includes(path)){
      const pid=req.headers()['x-player-id']
      row.player=pid?hash(pid):null
      const buf=req.postDataBuffer()
      if(buf){
        row.requestSha=hash(buf)
        const {events,droppedBatches,configId,gridX,gridY,buildingId,source,itemId}=req.postDataJSON()
        row.body={events,droppedBatches,configId,gridX,gridY,buildingId,source,itemId}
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
      player??=data.playerId
      row.player=hash(data.playerId)
      assert(player===data.playerId,'account changed')
    }else if(row.path===version)Object.assign(row,{policy:data.trackPolicy,latest:data.latest,forceUpdate:data.forceUpdate})
    else if(row.path===gift)row.popup=data.popup
    else{
      row.sha=hash(buf)
      row.file='http-'+row.index+'.json'
      writeFileSync(fp(row.file),buf)
      if(row.path===city){
        row.main=data.buildings.find(b=>b.configId==='main_city')
        row.gold=data.resources.GOLD
        row.now=data.serverNow
      }else row.data=data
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
    const file=name+'.png'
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
  async function boot(){
    const i=x.requests.length, n=x.bound
    if(!i)await page.goto(preview.origin+'/?panel=city',{waitUntil:'domcontentloaded',timeout:35000})
    else await page.reload({waitUntil:'domcontentloaded',timeout:35000})
    const v=await get(version,i), init=await get(login,i),list=await get(city,i),offer=await get(gift,i)
    await until(()=>x.bound>n,'WS bind')
    preview.assertRewritten()
    assert.equal(init.sameDevice,true)
    assert.equal(v.policy.flushSeconds,inputs.policy.TRACK_BATCH_FLUSH_SECONDS)
    assert.equal(v.policy.maxBatchSize,inputs.policy.TRACK_BATCH_MAX_SIZE)
    await waitVisible('CityNameplates')
    if(offer.popup)await waitVisible('giftPopup')
    return list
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
    s.phase=label
    s.at=Date.now()
    for(const e of s.rows)e.playerId=hash(e.playerId)
    put('store.json',snapshots)
    return s
  }
  const info=()=>page.evaluate(pid=>{
    const app=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getComponent('GameBootstrap')
    return {pending:app.trackClient.pendingCount(),inFlight:app.trackClient.inFlight,
      history:JSON.parse(localStorage.getItem('ironoath.track.buildings.v1.'+pid))}
  },player)
  const interval=inputs.policy.TRACK_BATCH_FLUSH_SECONDS*1000
  async function checkpoint(){
    const start=Date.now()
    await delay(interval+850)
    await Promise.all(todo)
    const client=await info(), first=await snapshot(phase)
    const record={phase,start,at:Date.now(),client,requests:x.requests.length,clicks:x.clicks.length,initial:first.health}
    x.checks.push(record)
    dump()
    assert(client.history&&client.pending===0&&client.inFlight===0,'history or pending')
    if(first.health.pendingEvents)await delay(interval+500)
    const last=await snapshot(phase)
    record.store=snapshots.length-1
    record.end=Date.now()
    dump()
    assert.equal(last.health.pendingEvents,0)
  }
  const original=await boot()
  assert.equal(original.main.level,1)
  await shot('01-idle')
  await checkpoint()
  phase='accelerate'
  await overlays()
  const select=async()=>{
    await click({labelPrefix:original.main.name,within:'CityNameplates'})
    await waitVisible('DetailUpgradeButton')
  }
  await select()
  await shot('02-selected')
  const a=await click('DetailUpgradeButton','city',up)
  const first=await get(city,a.index+1)
  assert.equal(first.main.status,'UPGRADING')
  await overlays()
  await waitVisible('DetailSpeedGoldButton')
  await shot('03-running')
  const fast=await click('DetailSpeedGoldButton','city',speed)
  const next=await get(city,fast.index+1)
  assert(fast.data.finished&&next.main.level===2)
  await shot('04-accelerated')
  phase='manual'
  await overlays()
  if(!await active('DetailUpgradeButton'))await select()
  const b=await click('DetailUpgradeButton','city',up)
  const second=await get(city,b.index+1)
  assert.equal(second.main.status,'UPGRADING')
  await overlays()
  await shot('05-second')
  const left=b.data.finishAt-second.now
  assert(left>0&&left<120000)
  await waitVisible('DetailCollectButton',left+8000)
  await shot('06-ready')
  const take=await click('DetailCollectButton','city',collect)
  const final=await get(city,take.index+1)
  assert(take.data.collected.length===1&&final.main.level===3,'no completed upgrade collected')
  await shot('07-received')
  await checkpoint()
  for(const phaseId of ['relogin-1','relogin-2']){
    phase=phaseId
    const reread=await boot()
    assert.deepEqual(reread.main,final.main)
    await shot(phase)
    await checkpoint()
  }
  await Promise.all(todo)
  assert(!x.errors.length&&!r.blocked.length)
}
try{
  await until(()=>api,'Spring startup',60000)
  r.api=api
  browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  r.browser=browser.version()
  await run()
}catch(e){
  r.failure=e.message.slice(0,250)
  if(page)await page.screenshot({path:fp('failure.png')}).catch(()=>{})
  throw e
}finally{
  if(ctx)await ctx.close()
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
