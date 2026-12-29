// Local single-session notice acceptance. Run via run.py in the release checkout.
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
const { hideGuideOverlay } = await import(pathToFileURL(resolve('tools/lib/guide-overlay.mjs')))
const [root,out]=process.argv.slice(2)
const file = x=>join(out,x)
const input = x=>readFileSync(x,'utf8')
const hash = b=>createHash('sha256').update(b).digest('hex')
const put=(name,obj)=>writeFileSync(file(name),JSON.stringify(obj,null,2)+'\n')
const host='127.0.0.1',config=file('config')
const port=async()=>{const s=createServer();s.listen(0,host);await once(s,'listening');const p=s.address().port;await new Promise(ok=>s.close(ok));return p}
const ident=randomBytes(5).toString('hex'), ops=randomBytes(24).toString('hex')
const device='b16-notice-'+ident
const bodies=['雪山营地今日开放','河谷集市明日开放','错误公告禁止展示']
const title='旅途简报',expired='过期消息'
const stamp=()=>new Date().toISOString()
const r={start:stamp(),node:process.version,synthetic:ident,stages:[],taps:[],errors:[],external:[],docs:0,sockets:0,bound:0,noticeGets:0,mains:[],warnings:0}
cpSync(resolve('contract/config'),config,{recursive:true})
const unchanged=()=>readdirSync(config).filter(n=>n!=='notice.json').every(n=>hash(readFileSync(join(config,n)))===hash(readFileSync(resolve('contract/config',n))))
assert.deepEqual(JSON.parse(input(join(config,'global.json'))).rows.filter(row=>row.id==='HOT_UPDATE_TABLES').map(x=>x.value),['notice'])
const template=JSON.parse(input(join(config,'notice.json')))
const make=i=>{
 const table={...template,rows:[
  {id:'notice_live',title,body:bodies[i],startAt:i===2?2:0,endAt:i===2?1:0,priority:10,why:'本机合成'},
  {id:'notice_past',title:expired,body:'昨日存档',startAt:0,endAt:1,priority:5,why:'过期对照'}
 ]}
 put('config/notice.json',table);put('notice-'+i+'.json',table)
 assert(unchanged())
 return hash(readFileSync(file('config/notice.json')))
}
const initial=make(0)
const backend='http://'+host+':'+await port()
r.backend=backend
let preview,browser,page,logs='',ending=false
const child=spawn('D:/Java/jdk/microsoft-jdk-17/bin/java.exe',['-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+out,'@'+file('args'),'--server.address='+host,'--server.port='+new URL(backend).port,'--spring.profiles.active=dev','--ironoath.storage=memory','--ironoath.config-dir='+config,'--logging.level.com.ironoath=INFO','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/b16_unused'],{cwd:out,env:{...process.env,IRONOATH_OPS_TOKEN:ops},stdio:['ignore','pipe','pipe'],windowsHide:true})
r.pid=child.pid
for(const s of [child.stdout,child.stderr]){s.setEncoding('utf8');s.on('data',txt=>{logs+=txt})}
const stopped=once(child,'exit').then(([code,signal])=>{r.stop={code,signal,planned:ending,time:stamp()}})
function checkAlive(){
 assert(child.pid && !child.killed && child.exitCode===null && !r.stop)
 process.kill(child.pid,0);return child.pid
}
async function get(path,body){
 const reload=path.startsWith('/ops/config/reload')
 const res=await fetch(backend+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(10000),
  headers:{'X-Player-Id':device,...(reload?{'X-Ops-Token':ops}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined})
 const json=await res.json()
 return {path,status:res.status,code:json.code,trace:res.headers.get('x-trace-id'),data:json.data,...(json.code?{error:JSON.stringify(json).replaceAll(ops,'[filtered]').slice(0,490)}:{})}
}
const inspect=()=> {
 const cc=window.cc,scene=cc?.director?.getScene(),canvas=scene?.getChildByName('Canvas'),game=canvas?.getChildByName('Game')
 if(!game)return null
 const cam=canvas.getChildByName('Camera').getComponent(cc.Camera)
 const el=document.querySelector('canvas'),box=el.getBoundingClientRect(),points={},labels=[]
 function walk(n,settings=false){
  if(!n.activeInHierarchy)return
  settings ||= n.name==='settings'
  const label=settings?n.getComponent('cc.Label'):null
  if (['Nav-settings','Nav-city','row-notice','row-notice-back','settings','city'].includes(n.name)||label){
   const t=n.getComponent('cc.UITransform'),v=t?.getBoundingBoxToWorld()
   if(v){
    const project=(x,y)=>{const p=cam.worldToScreen(new cc.Vec3(x,y,0));return [box.left+box.width*p.x/el.width,box.bottom-box.height*p.y/el.height]}
    const [l,b]=project(v.x,v.y),[rt,top]=project(v.x+v.width,v.y+v.height)
    const point={x:Math.round((l+rt)/2),y:Math.round((top+b)/2),rect:[l,top,rt,b].map(Math.round)}
    if(label)labels.push({...point,text:label.string});else points[n.name]=point
   }
  }
  n.children.forEach(c=>walk(c,settings))
 }
 walk(game)
 return {api:{ui:typeof cc.UITransform,label:typeof cc.Label},clock:performance.timeOrigin,points,labels,camera:cam.enabledInHierarchy,device:localStorage.getItem('ironoath.deviceId')}
}
async function until(key,absent=null,ms=7500){
 let snap
 const deadline=Date.now()+ms
 do{
  snap=await page.evaluate(inspect)
  if(snap?.points[key] && !snap.points[absent])return snap
  await wait(160)
 }while(Date.now()<deadline)
 put('missing.json',{key,absent,snap});throw Error('Missing '+key+' or still showing '+absent)
}
async function tap(key){
 const s=await until(key),p=s.points[key]
 assert(p.x>0&&p.x<width&&p.y>0&&p.y<height,JSON.stringify({key,p}))
 r.taps.push({key,...p,at:stamp()})
 await page.touchscreen.tap(p.x,p.y)
 await wait(400)
}
const width=1920,height=1080
r.viewport={width,height}
try{
 for(let i=0;i<180;i++){
  checkAlive()
  if(logs.includes('Started Application in'))break
  await wait(500)
 }
 assert(logs.includes('Started Application in'),'spring boot timeout')
 preview=await startPreviewServer({root,backend,port:await port(),host})
 preview.assertRewritten()
 r.preview=preview.origin
 browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
 r.chromium=browser.version()
 const ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,hasTouch:true,serviceWorkers:'block'})
 await ctx.route('**/*',route=>{
  const u=new URL(route.request().url())
  if(![backend,preview.origin].includes(u.origin)){r.external.push('http');return route.abort()}
  if(u.pathname==='/notice/list'&&route.request().method()==='GET')r.noticeGets++
  return route.continue()
 })
 await ctx.addInitScript(({device,origin})=>{
  localStorage.setItem('ironoath.deviceId',device)
  window.WebSocket=new Proxy(window.WebSocket,{construct(t,args){
   if(new URL(args[0]).origin!==origin)throw Error('Non-local WebSocket blocked')
   return Reflect.construct(t,args)
  }})
 },{device,origin:backend.replace('http:','ws:')})
 page=await ctx.newPage()
 page.on('framenavigated',f=>{if(f===page.mainFrame())r.docs++})
 page.on('pageerror',e=>r.errors.push(e.message.split('?')[0].slice(0,160)))
 page.on('console',m=>{if(m.type()==='error')r.errors.push(m.text().split('?')[0].slice(0,160));if(m.type()==='warning')r.warnings++})
 page.on('websocket',s=>{r.sockets++;s.on('framereceived',({payload})=>{try{if(JSON.parse(payload).type==='bound')r.bound++}catch{}})})
 page.on('response',async res=>{
  if(res.url()===preview.origin+'/assets/main/index.js')r.mains.push(hash(await res.body()))
 })
 await page.goto(preview.origin+'/',{waitUntil:'load',timeout:45000})
 await until('Nav-settings',null,25000);await wait(2800)
 await wait(400)
 for(let i=0;i<3;i++){
  const s={index:i,time:stamp(),pid:checkAlive(),disk:i?make(i):initial}
  r.stages.push(s)
  if(i)s.reload=await get('/ops/config/reload?actor=local-b16-'+ident,{})
  s.list=await get('/notice/list')
  s.table=await get('/config/table?name=notice')
  s.manifest=await get('/ops/config/manifest',{tableHashes:i?{notice:r.stages[i-1].table.data.hash}:{}})
  put('run.json',r)
  for(const reply of [s.list,s.table,s.manifest])assert(reply.status===200&&reply.code===0,JSON.stringify(reply).slice(0,390))
  const expected=bodies[Math.min(i,1)],table=s.table.data,manifest=s.manifest.data
  if(i===1){assert.equal(s.reload.status,200);assert.equal(s.reload.code,0);assert.deepEqual(s.reload.data.changed,['notice'])}
  if(i===2){assert.equal(s.reload.status,500);assert.equal(s.reload.code,1005)}
  assert.equal(table.name,'notice');assert.equal(table.version,template.version)
  assert.deepEqual(manifest.tables.map(({name,hash})=>[name,hash]),[['notice',table.hash]])
  assert.deepEqual(manifest.outdated,i===2?[]:['notice'])
  assert.equal(JSON.parse(table.json).rows.find(n=>n.id==='notice_live').body,expected)
  assert(!table.json.includes('"why"'))
  assert.deepEqual(s.list.data.notices,[{id:'notice_live',title,body:expected,priority:10}])
  if(i)for(const name of ['table','list','manifest']){
   const old=r.stages[i-1][name].data
   if(i===1){const k=name==='table'?'hash':'version';assert.notEqual(s[name].data[k],old[k])}
   else if(name==='manifest'){assert.equal(manifest.version,old.version);assert.deepEqual(manifest.tables,old.tables)}
   else assert.deepEqual(s[name].data,old)
  }
  await until('city','settings')
  s.guideHidden=await hideGuideOverlay(page)
  await tap('Nav-settings')
  const opened=await until('row-notice','city')
  s.settings=opened.points
  await page.screenshot({path:file('settings-'+i+'.png')})
  const response=page.waitForResponse(res=>res.url()===backend+'/notice/list'&&res.request().method()==='GET',{timeout:10000})
  await tap('row-notice')
  const res=await response,json=await res.json()
  s.client={url:res.url(),method:res.request().method(),status:res.status(),code:json.code,trace:(await res.allHeaders())['x-trace-id'],data:json.data}
  assert.equal(s.client.status,200);assert.equal(json.code,0);assert.deepEqual(json.data,s.list.data)
  await until('row-notice-back','row-notice');await wait(650)
  const state=await page.evaluate(inspect)
  s.scene=state
  const texts=state.labels.map(l=>l.text)
  await page.screenshot({path:file('notice-'+i+'.png')})
  assert(state.camera&&state.device===device&&state.clock===r.stages[0].scene.clock)
  assert(texts.includes(expected)&&texts.includes(title)&&texts.includes('返回设置')&&!texts.includes(expired)&&!bodies.some(b=>b!==expected&&texts.includes(b)))
  s.endPid=checkAlive()
  put('run.json',r)
  console.log(i,s.client.data.version,table.hash,manifest.version,texts)
  if(i<2){
   await tap('row-notice-back')
   await until('row-notice','row-notice-back')
   await tap('Nav-city')
   await until('city','settings')
  }
 }
 assert.equal(r.docs,1);assert.equal(r.noticeGets,3);assert.equal(r.sockets,1);assert.equal(r.bound,1)
 assert.equal(new Set(r.stages.map(s=>s.client.trace).filter(Boolean)).size,3)
 const main=input(join(root,'assets/main/index.js'))
 r.mainSource=hash(main)
 r.mainExpected=hash(main.replaceAll('http://localhost:8080',backend).replaceAll('ws://localhost:8080/ws',backend.replace('http:','ws:')+'/ws'))
 assert.deepEqual(r.mains,[r.mainExpected]);r.rewrites=preview.rewrites()
 assert(unchanged()&&r.rewrites>0)
 assert.match(logs,/配置热更失败，已保留旧版本/u)
 assert.match(logs,/公告生效窗口无效/u)
 assert.deepEqual(r.errors,[]);assert.deepEqual(r.external,[])
 r.passed=true
}catch(e){
 r.failure=e.stack?.split('\n').slice(0,9).join('\n').replaceAll(ops,'[filtered]')
 console.error(r.failure)
 if(page){await page.screenshot({path:file('error.png'),timeout:4000}).catch(()=>{});r.last=await page.evaluate(inspect).catch(()=>null)}
 process.exitCode=1
}finally{
 put('run.json',r)
 if(browser)await browser.close().catch(()=>{})
 if(preview)await preview.close().catch(()=>{})
 ending=true
 if(!r.stop)child.kill()
 await stopped
 r.end=stamp()
 const filtered=logs.split(/\r?\n/).filter(l=>/Started Application in|Tomcat started|配置热更完成|配置热更失败|公告生效窗口无效|APPLICATION FAILED TO START|Caused by:|^Error:|^错误:/.test(l)).map(l=>l.replaceAll(ops,'[filtered]').replace(/清单版本=.* 内容变更表=/,'内容变更表=').slice(0,380))
 put('server-events.json',filtered)
 if(!r.passed)console.error(filtered.slice(-5),r.errors.slice(0,3))
 put('run.json',r)
}
