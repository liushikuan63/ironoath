import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash,randomBytes } from 'node:crypto'
import { cpSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve,join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const { startPreviewServer } = await import(pathToFileURL(resolve('tools/lib/preview-server.mjs')))

const [root,out]=process.argv.slice(2)
const file = x=>join(out,x)
const input = x=>readFileSync(x,'utf8')
const hash = b=>createHash('sha256').update(b).digest('hex')
const put=(name,obj)=>writeFileSync(file(name),JSON.stringify(obj,null,2)+'\n')
const host='127.0.0.1',config=file('config')
const port=async()=>{const s=createServer();s.listen(0,host);await once(s,'listening');const p=s.address().port;await new Promise(ok=>s.close(ok));return p}
// Local loopback acceptance, no application code or timers replaced.
import http from 'node:http'
import net from 'node:net'
const login='/player/init', track='/ops/track/batch', version='/ops/app/version', stage='/stage/list'
const stamp=()=>new Date().toISOString()
const now=()=>Date.now()
const profile={latency:400,downloadThroughput:50000,uploadThroughput:50000,connectionType:'cellular3g'}
const holdMs=7800
const r={start:stamp(),viewport:{width:1920,height:1080},profile,holdMs,node:process.version,
 phases:[],wire:[],outside:[],errors:[],warnings:{},shots:[]}
const dump=()=>put('run.json',r)
const backend='http://'+host+':'+await port()
r.backend=backend
let phase,stall=false,preview,browser,page,logs='',ending=false
// Count each actual HTTP arrival, defer only POST /player/init upstream.
// A cancelled request is never replayed. Allow OPTIONS to negotiate CORS normally.
const relay=http.createServer(async(req,res)=>{
 const path=new URL(req.url,backend).pathname
 const at=now(),slow=stall&&req.method==='POST'&&path===login
 const row={phase:phase?.id,path,method:req.method,at,slow}
 r.wire.push(row)
 res.on('close',()=>{row.closed=now();row.cancelled=!res.writableFinished})
 const chunks=[]
 for await(const chunk of req)chunks.push(chunk)
 const data=Buffer.concat(chunks)
 row.size=data.length
 if(path==='/scale'){
  const b=Buffer.alloc(Number(req.url.split('?')[1])||0,66)
  res.writeHead(200,{'content-length':b.length,'cache-control':'no-store','content-type':req.url.includes('?')?'application/octet-stream':'text/html'})
  return res.end(b)
 }
 if(req.method==='POST'&&path===login)row.bodySha=hash(data)
 if(slow){
  await wait(holdMs)
  if(res.destroyed)return
 }
 row.forward=now()
 const up=http.request(backend+req.url,{method:req.method,headers:{...req.headers,host:new URL(backend).host}},resp=>{
  row.status=resp.statusCode
  res.writeHead(resp.statusCode,resp.headers)
  resp.pipe(res)
 })
 up.on('error',e=>{if(!ending)r.errors.push(e.code);res.destroy()})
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
cpSync(resolve('contract/config'),config,{recursive:true})
const child=spawn('D:/Java/jdk/microsoft-jdk-17/bin/java.exe',['-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+out,'@'+file('args'),'--server.address='+host,'--server.port='+new URL(backend).port,'--spring.profiles.active=dev','--ironoath.storage=memory','--ironoath.config-dir='+config,'--logging.level.com.ironoath=INFO','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/b16_unused'],{cwd:out,env:process.env,stdio:['ignore','pipe','pipe'],windowsHide:true})
r.pid=child.pid
for(const s of [child.stdout,child.stderr]){s.setEncoding('utf8');s.on('data',txt=>{logs+=txt})}
const stopped=once(child,'exit').then(([code,signal])=>{r.stop={code,signal,planned:ending,time:stamp()}})
function checkAlive(){
 assert(child.pid && !child.killed && child.exitCode===null && !r.stop)
 process.kill(child.pid,0);return child.pid
}
// Listen to the page's real AbortSignal and completion, without altering fetch arguments,
// return values, timeouts or request contents. Never retain headers, ids or credentials.
function observer({api,device}){
 if(location.origin===api)return
 localStorage.setItem('ironoath.deviceId',device)
 const w=window.watch={samples:0,origin:performance.timeOrigin,changes:[],calls:[],stage:0}
 const seen=()=>({at:Date.now(),sample:w.samples,text:w.text})
 const orig=window.fetch
 window.fetch=function(...args){
  const u=new URL(args[0].url??args[0],location.href)
  if(u.origin!==api)return Reflect.apply(orig,this,args)
  const row={path:u.pathname,...seen()}
  w.calls.push(row)
  const signal=args[1]?.signal
  signal?.addEventListener('abort',()=>{row.abort=Date.now()},{once:true})
  if(row.path==='/ops/track/batch'){
   const b=JSON.parse(args[1].body)
   const events=b.events??b.data?.events??b.body?.events??[]
   row.events=events.map(e=>({name:e.name,...(e.name==='boot_check'?{started:e.params.started}:{})}))
  }
  const promise=Reflect.apply(orig,this,args)
  promise.then(res=>{
   row.http=res.status;row.headers=Date.now()
   if(!['/ops/app/version','/player/init','/stage/list','/ops/track/batch'].includes(row.path))return
   res.clone().json().then(j=>{
    row.complete=seen();row.code=j.code
    if(row.path==='/ops/track/batch')row.reply={accepted:j.data?.accepted,failed:j.data?.failed}
    if(row.path==='/player/init')row.player=Boolean(j.data?.playerId)
    if(row.path==='/ops/app/version')row.config={latest:j.data?.latest,force:j.data?.forceUpdate,tuning:j.data?.networkTuning,policy:j.data?.trackPolicy}
   }).catch(e=>row.parse=e.name)
  },e=>{row.end=Date.now();row.error=e.name})
  return promise
 }
 window.WebSocket=new Proxy(window.WebSocket,{construct(t,args){
  if(new URL(args[0]).origin!==api.replace('http:','ws:'))throw Error('Non-local WebSocket blocked')
  return Reflect.construct(t,args)
 }})
 function active(n,pred){
  if(!n?.activeInHierarchy)return
  if(pred(n))return n
  for(const child of n.children){const x=active(child,pred);if(x)return x}
 }
 function sample(){
  const root=window.cc?.director?.getScene?.()
  const node=active(root,o=>o.name==='NetworkNotice')
  const text=node?.getChildByName('Text')?.getComponent('cc.Label')?.string??null
  w.samples++
  if(text!==w.text){w.text=text;w.changes.push(seen())}
  if(!w.stage&&!text&&root){
   const stage=active(root,o=>o.getComponent('StagePanelView')?.drawnRows?.length>0)
   if(stage){w.stage=stage.getComponent('StagePanelView').drawnRows.length;w.drawn=Date.now()}
  }
  requestAnimationFrame(sample)
 }
 requestAnimationFrame(sample)
}
const shot=async name=>{
 const fileName=name+'.png'
 const b=await page.screenshot({path:file(fileName),timeout:8000})
 const state=await page.evaluate(()=>({at:Date.now(),text:watch.text,sample:watch.samples,rows:watch.stage}))
 r.shots.push({name,fileName,sha:hash(b),...state})
 console.log(name,JSON.stringify(state));dump()
}
async function session(slow){
 const ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,serviceWorkers:'block'})
 await ctx.route('**/*',route=>{
  const u=new URL(route.request().url())
  if(![preview.origin,api].includes(u.origin)){r.outside.push('blocked');return route.abort()}
  return route.continue()
 })
 const device='b16-synthetic-'+randomBytes(12).toString('hex')
 await ctx.addInitScript(observer,{api,device})
 page=await ctx.newPage()
 const cdp=await ctx.newCDPSession(page)
 await cdp.send('Network.enable')
 const ids=new Map(),extra=new Map()
 cdp.on('Network.requestWillBeSent',e=>{
  const u=new URL(e.request.url)
  if(u.origin!==api)return
  const x={path:u.pathname,method:e.request.method,rule:extra.get(e.requestId),t:e.timestamp}
  ids.set(e.requestId,x);phase.cdp.push(x)
 })
 cdp.on('Network.requestWillBeSentExtraInfo',e=>{
  extra.set(e.requestId,e.appliedNetworkConditionsId)
  if(ids.has(e.requestId))ids.get(e.requestId).rule=e.appliedNetworkConditionsId
 })
 cdp.on('Network.loadingFailed',e=>{const x=ids.get(e.requestId);if(x){x.fail=e.errorText;x.elapsed=Math.round(1000*(e.timestamp-x.t))}})
 cdp.on('Network.loadingFinished',e=>{const x=ids.get(e.requestId);if(x)x.elapsed=Math.round(1000*(e.timestamp-x.t))})
 const begin=id=>{
  phase={id,at:now(),cdp:[],sockets:0,opens:0,bound:0,docs:0,mains:[]}
  r.phases.push(phase)
 }
 page.on('crash',()=>r.errors.push('crash'))
 page.on('pageerror',e=>r.errors.push(e.name+':'+e.message.split('?')[0].slice(0,90)))
 page.on('console',m=>{
  if(['warning','error'].includes(m.type())){
   const key=m.text().split('?')[0].replace(/0x[0-9a-fA-F]+/g,'0x').slice(0,90)
   if(m.type()==='error')r.errors.push(key);else r.warnings[key]=(r.warnings[key]||0)+1
  }
 })
 page.on('websocket',s=>{
  const here=phase;here.sockets++
  s.on('framereceived',({payload})=>{try{if(JSON.parse(payload).type==='bound'){here.bound++;here.boundAt=now()}}catch{}})
 })
 cdp.on('Network.webSocketHandshakeResponseReceived',e=>{if(e.response.status===101)phase.opens++})
 page.on('framenavigated',f=>{if(f===page.mainFrame())phase.docs++})
 page.on('response',async res=>{
  const here=phase
  if(res.url()===preview.origin+'/assets/main/index.js')here.mains.push(hash(await res.body()))
 })
 const until=fn=>page.waitForFunction(fn,undefined,{timeout:22000})
 const save=async()=>{
  phase.state=await page.evaluate(seed=>({...watch,at:Date.now(),sameDevice:localStorage.getItem('ironoath.deviceId')===seed}),device)
  dump()
 }
 if(slow){
  begin('scale')
  const rule={urlPattern:api+'/*',...profile}
  r.rule=rule
  r.ruleIds=(await cdp.send('Network.emulateNetworkConditionsByRule',{offline:false,matchedNetworkConditions:[rule]})).ruleIds
  await page.goto(api+'/scale')
  r.scale=await page.evaluate(async()=>{
   const runs=[]
   for(const [up,down] of [[0,0],[80000,0],[0,80000]]){
    const start=performance.now()
    const buf=await (await fetch('/scale?'+down,{method:'POST',body:new Uint8Array(up)})).arrayBuffer()
    runs.push({up,down,received:buf.byteLength,ms:Math.round(performance.now()-start)})
   }
   return runs
  })
  console.log('scale',r.scale);dump()
  stall=true
 }
 begin(slow?'exhaust':'normal')
 await page.goto(preview.origin+'/?panel=stage',{waitUntil:'domcontentloaded',timeout:35000})
 if(slow){
  await until(()=>watch.text?.includes('第 2 次'))
  await shot('retry2')
  await until(()=>watch.text?.includes('仍未接通'))
  await shot('failed')
  await until(()=>watch.calls.some(x=>x.path==='/ops/track/batch'&&x.complete?.text?.includes('仍未接通')))
  await shot('reported')
  stall=false;r.stallRemoved=now()
  await wait(3500)
  await shot('before-refresh');await save()
  r.reload=now()
  begin('refresh')
  await page.reload({waitUntil:'domcontentloaded',timeout:35000})
 }
 await until(()=>watch.stage>0&&watch.text===null)
 await wait(2100)
 await shot(phase.id);await save()
 await ctx.close()
}
try{
 for(let i=0;i<180;i++){
  checkAlive()
  if(logs.includes('Started Application in'))break
  await wait(500)
 }
 assert(logs.includes('Started Application in'),'spring boot timeout')
 preview=await startPreviewServer({root,backend:api,port:await port(),host})
 preview.assertRewritten()
 r.preview=preview.origin
 browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
 r.chromium=browser.version()
 await session(true)
 await session(false)
 checkAlive()
 r.finished=true
}catch(e){
 r.failure=e.stack.slice(0,680)
 console.error(r.failure)
 if(page){
  await page.screenshot({path:file('error.png'),timeout:4000}).catch(()=>{})
  r.last=await page.evaluate(()=>window.watch).catch(()=>null)
 }
 process.exitCode=1
}finally{
 dump()
 if(browser)await browser.close().catch(()=>{})
 if(preview)await preview.close().catch(()=>{})
 relay.close();relay.closeAllConnections()
 ending=true
 if(!r.stop)child.kill()
 await stopped
 r.end=stamp()
 put('server-events.json',logs.split(/\r?\n/).filter(l=>/Started Application in|Tomcat started|APPLICATION FAILED TO START|^Error:/.test(l)).map(l=>l.slice(0,230)))
 dump()
}
