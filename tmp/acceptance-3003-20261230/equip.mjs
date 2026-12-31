// #3003. Real preview assets, real browser input, real local HTTP. Store no credentials or login body.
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
const child=spawn(java,['-XX:-UsePerfData','-Dfile.encoding=UTF-8','-Djava.io.tmpdir='+out,'@'+fp('cp'),'EquipHost',
  '--server.address='+host,'--server.port=0','--spring.profiles.active=dev','--ironoath.storage=memory',
  '--ironoath.config-dir='+fp('config'),'--server.compression.enabled=false','--spring.data.mongodb.uri=mongodb://127.0.0.1:1/unused'],
  {cwd:out,windowsHide:true,stdio:['pipe','pipe','pipe']})
r.pid=child.pid
const inventory=[]
let api, browser, player, stopped=false, startupErrors=[]
for(const input of [child.stdout,child.stderr]){
  createInterface({input}).on('line',l=>{
    if(l.startsWith('WEB_READY='))api='http://'+host+':'+Number(l.slice(10))
    if(l.startsWith('INVENTORY='))inventory.push(JSON.parse(l.slice(10)))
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
async function inspectStore(input){
  const index=inventory.length
  child.stdin.write(input+'\n')
  await until(()=>inventory.length>index,'inventory #'+index)
  put('store.json',inventory)
  assert.deepEqual(inventory[index],inventory[0])
}
function observe(){
  const game=window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
  const equip=game?.getChildByName('equipPanel')
  const data=equip?.getComponent('EquipPanelView')?.viewData
  const cache=game?.getComponent('GameBootstrap')?.root?.equipResp?.instances
  const result={active:equip?.activeInHierarchy??false,rows:data?.rows??[],cache,summary:data?.summaryText,
    labels:[],rowKeys:[],forgeKeys:[],scroll:null}
  function visit(n){
    if(!n?.activeInHierarchy)return
    for(const [p,a] of [['equip-',result.rowKeys],['forge-',result.forgeKeys]])if(n.name.startsWith(p))a.push(n.name.slice(p.length))
    const text=n.getComponent('cc.Label')?.string
    if(text)result.labels.push(text)
    const s=n.getComponent('cc.ScrollView')
    if(s)result.scroll={offset:s.getScrollOffset().y,max:s.getMaxScrollOffset().y}
    for(const c of n.children)visit(c)
  }
  visit(equip)
  return result
}
async function run(id){
  const build=inputs.builds[id],root=resolve(build.root)
  const preview=await startPreviewServer({root,backend:api,port:await free(),host})
  const ctx=await browser.newContext({viewport:r.viewport,deviceScaleFactor:1,serviceWorkers:'block'})
  const x={id,origin:preview.origin,requests:[],boot:[],errors:[],warnings:0,ws:0,bound:0,mains:[],clicks:[],shots:{}}
  r.runs.push(x)
  await ctx.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(![preview.origin,api].includes(url.origin)){r.blocked.push('http');return route.abort()}
    return route.continue()
  })
  await ctx.addInitScript(({api,device})=>{
    localStorage.setItem('ironoath.deviceId',device)
    window.WebSocket=new Proxy(window.WebSocket,{construct(t,args){
      if(new URL(args[0]).origin!==api.replace('http:','ws:'))throw Error('Blocked non-local WebSocket')
      return Reflect.construct(t,args)
    }})
  },{api,device})
  const page=await ctx.newPage(), todo=[], watch=new Map(), eq='/equip/instances'
  const version='/ops/app/version',login='/player/init',gift='/gift/popup'
  const main=readFileSync(join(root,'assets/main/index.js'),'utf8')
  const served=main.replaceAll('http://localhost:8080',api).replaceAll('ws://localhost:8080/ws',api.replace('http:','ws:')+'/ws')
  x.preview={disk:hash(main),http:main.split('http://localhost:8080').length-1,ws:main.split('ws://localhost:8080/ws').length-1,expected:hash(served)}
  assert.equal(x.preview.disk,build.main)
  page.on('pageerror',e=>x.errors.push('page '+e.name))
  page.on('crash',()=>x.errors.push('crash'))
  page.on('console',m=>{
    if(m.type()==='error')x.errors.push('console '+m.text().split('?')[0].slice(0,65))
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
    if(path.startsWith('/equip/')&&path!==eq)x.errors.push('unexpected equipment action')
    if(![version,login,gift,eq].includes(path))return
    const row={path,method:req.method(),at:Date.now(),networkStart:req.timing().startTime}
    if(path===version){
      const body=req.postDataJSON()
      row.clientVersion=body.clientVersion
      row.nullPlayer=body.playerId===null
    }
    if(path===login)row.sameDevice=req.postDataJSON().deviceId===device
    if(path===eq){
      row.query=u.search
      row.accountHeaderMatches=req.headers()['x-player-id']===player
      row.file=id+'-'+x.requests.filter(z=>z.path===eq).length+'.json'
    }
    watch.set(req,row);x.requests.push(row)
  })
  async function response(res){
    if(res.url()===preview.origin+'/assets/main/index.js')x.mains.push(hash(await res.body()))
    const row=watch.get(res.request())
    if(!row)return
    row.status=res.status()
    row.responseStart=res.request().timing().startTime+res.request().timing().responseStart
    const buf=await res.body(),text=new TextDecoder('utf-8',{fatal:true}).decode(buf)
    assert(Buffer.from(text,'utf8').equals(buf))
    const j=JSON.parse(text)
    row.code=j.code
    if(row.path===version)Object.assign(row,{latest:j.data.latest,forceUpdate:j.data.forceUpdate})
    if(row.path===login){
      const pid=j.data.playerId
      assert(typeof pid==='string'&&pid.length>0)
      player??=pid
      row.player=hash(pid)
      assert.equal(pid,player,'different player')
    }
    if(row.path===gift)row.popup=j.data.popup
    if(row.path===eq){
      const headers=res.headers()
      Object.assign(row,{bytes:buf.length,sha:hash(buf),encoding:headers['content-encoding']??'identity',
        type:headers['content-type'],matchedTrace:headers['x-trace-id']===j.traceId,items:j.data.instances.length,
        total:j.data.totalCount,offset:j.data.offset,snapshot:j.data.snapshot})
      writeFileSync(fp(row.file),buf)
    }
    row.done=Date.now()
    row.networkStart=res.request().timing().startTime
    row.networkEnd=row.networkStart+res.request().timing().responseEnd
    dump()
  }
  page.on('response',res=>todo.push(response(res).catch(e=>x.errors.push('capture '+e.message.slice(0,100)))))
  const click=async(name,within)=>{
    const p=await clickNodeViaCocos(page,{name,within})
    x.clicks.push(p)
    assert(p.clicked&&p.verified,'failed click '+name+' '+p.reason)
  }
  const shot=async name=>{
    const file=id+'-'+name+'.png'
    x.shots[file]=hash(await page.screenshot({path:fp(file)}))
    dump()
  }
  const active=name=>page.evaluate(key=>{
    const find=n=>n?.activeInHierarchy&&(n.name===key||n.children.some(find))
    return !!find(window.cc?.director?.getScene())
  },name)
  try{
    await page.goto(preview.origin+'/?panel=hero',{waitUntil:'domcontentloaded',timeout:35000})
    await until(()=>x.requests.some(y=>y.path===gift&&y.done)&&x.bound&&player,'boot/gift',35000)
    preview.assertRewritten()
    await hideGuideOverlay(page)
    const popup=x.requests.find(y=>y.path===gift).popup
    if(popup)await page.waitForFunction(()=>window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('giftPopup')?.activeInHierarchy,null,{timeout:6000})
    if(await active('OfflineReport')){
      await click('离线汇总知道了','OfflineReport')
      await hideGuideOverlay(page)
    }
    if(await active('giftPopup'))await click('close','giftPopup')
    await hideGuideOverlay(page)
    assert(!await active('OfflineReport')&&!await active('giftPopup'))
    await page.waitForFunction(()=>{
      const game=window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      const find=n=>n?.activeInHierarchy&&(n.name==='ArmoryButton'||n.children.some(find))
      return !!find(game?.getChildByName('hero'))
    },null,{timeout:12000})
    x.deviceMatches=await page.evaluate(d=>localStorage.getItem('ironoath.deviceId')===d,device)
    await inspectStore('read')
    x.before=await page.evaluate(observe)
    assert(!x.before.active&&!x.requests.some(z=>z.path===eq))
    await page.evaluate(()=>{
      const w=window.equipFrames={frames:0,changes:[]}
      function tick(){
        const panel=window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('equipPanel')
        const count=panel?.activeInHierarchy?(panel.getComponent('EquipPanelView')?.viewData?.rows?.length??0):-1
        if(w.changes.at(-1)?.count!==count)w.changes.push({count,frame:w.frames,at:Date.now()})
        w.frames++
        requestAnimationFrame(tick)
      }
      tick()
    })
    x.clickAt=Date.now()
    await click('ArmoryButton','hero')
    await page.waitForFunction(()=>window.equipFrames.changes.at(-1)?.count===100,null,{timeout:18000})
    await until(()=>x.requests.filter(z=>z.path===eq&&z.done).reduce((a,b)=>a+b.items,0)===100,'equipment bodies')
    const view=await page.evaluate(observe)
    put(id+'-ui.json',view)
    await shot('top')
    x.frames=await page.evaluate(()=>window.equipFrames)
    x.scroll=[view.scroll]
    if(view.scroll?.max>0){
      // Scroll the real viewport with Chromium input, never invoke armory handlers or replace the result.
      await page.mouse.move(r.viewport.width/2,r.viewport.height/2)
      for(let i=0;i<15;i++){
        await page.mouse.wheel(0,2200)
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
        const pos=await page.evaluate(()=>{
          const scroll=window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('equipPanel').getChildByName('DialogContent').getComponent('cc.ScrollView')
          return {offset:scroll.getScrollOffset().y,max:scroll.getMaxScrollOffset().y}
        })
        x.scroll.push(pos)
        if(pos.offset>=pos.max-1)break
      }
      await shot('tail')
    }
    x.frames=await page.evaluate(()=>window.equipFrames)
    await inspectStore('read')
    await Promise.all(todo)
    console.log(id,JSON.stringify({boot:x.boot.length,ws:x.ws,bound:x.bound,pages:x.requests.filter(z=>z.path===eq).map(z=>[z.items,z.bytes]),rows:view.rows.length,end:x.scroll.at(-1),errors:x.errors}))
  }catch(err){
    await shot('failure').catch(()=>{})
    throw err
  }finally{
    await ctx.close()
    await preview.close()
    dump()
  }
}
try{
  await until(()=>api,'Spring startup',60000)
  r.api=api
  // Prepare the device in the new memory store before either build starts.
  const seed=await fetch(api+'/player/init',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({requestId:'req-'+randomBytes(16).toString('hex'),deviceId:device,nickName:'容量对照',clientTime:Date.now(),wxCode:''})})
  const init=await seed.json()
  assert(seed.ok&&init.code===0&&init.data.playerId)
  player=init.data.playerId
  r.seed={status:seed.status,code:init.code,player:hash(player),hero:'hero_sr_01'}
  await inspectStore(player)
  browser=await chromium.launch({headless:true,args:['--disable-background-networking','--disable-component-update','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  r.browser=browser.version()
  await run('old')
  await run('new')
  assert(!r.blocked.length&&r.runs.every(x=>!x.errors.length))
}finally{
  if(browser)await browser.close()
  child.stdin.end()
  const timer=setTimeout(()=>{if(!r.shutdown)child.kill()},14000)
  await exit
  clearTimeout(timer)
  r.closed=stopped
  r.end=new Date().toISOString()
  dump()
}
