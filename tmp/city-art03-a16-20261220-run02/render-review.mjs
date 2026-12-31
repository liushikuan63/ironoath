import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root = path.dirname(fileURLToPath(import.meta.url))
const roads = [[[880,342],[916,391],[969,438],[978,462],[949,495],[870,537],[813,575],[796,607],[799,644],[778,667],[696,702],[542,770],[439,817],[304,852],[171,900],[95,948]],[[225,331],[348,337],[429,354],[484,382],[531,429],[587,451],[773,494],[900,510]],[[103,535],[254,511],[354,473],[530,430]],[[254,511],[311,545],[401,585],[525,623],[639,632],[747,667]],[[801,625],[880,640],[1038,679],[1131,685],[1233,715],[1390,759]],[[947,413],[1031,389],[1143,370],[1199,325]],[[984,454],[1130,469],[1323,501],[1392,515]],[[430,354],[482,334],[547,301]]]
const wanted = ['main_city','barracks','warehouse','academy','farm']
const captures = {}
for (const height of [600,540,360]) {
  const dir = path.join(root, height + '-north-register')
  const geometry = JSON.parse(readFileSync(path.join(dir,'geometry.json'),'utf8'))
  const report = JSON.parse(readFileSync(path.join(dir,'report.actual.json'),'utf8'))
  const png = readFileSync(path.join(dir,'city.png'))
  const digest = createHash('sha256').update(png).digest('hex')
  assert.equal(report.exit,0)
  assert.equal(digest,report.screenshot.sha256)
  assert.equal(geometry.viewAdjusted,false)
  assert.deepEqual(geometry.canvas,[960,height])
  const five = wanted.map(type => geometry.buildings.find(b=>b.type===type))
  assert.ok(five.every(b=>b && b.active && b.texture && b.name && b.level))
  captures[height] = {five,zoom:geometry.zoom,terrain:geometry.terrain,walls:geometry.walls,digest}
}
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>铁誓 · 内城实拍复核</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101b21;color:#f3f1e7;font:15px/1.55 system-ui,'Microsoft YaHei',sans-serif}main{max-width:1008px;margin:auto;padding:16px 24px}h1{font-size:21px;margin:0 0 12px}header,nav,footer{display:flex;gap:14px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}select{background:#243a45;color:inherit;padding:6px;border:1px solid #59707c;border-radius:4px}nav{padding:8px 0 14px}input{accent-color:#72d7c7}label{cursor:pointer;white-space:nowrap}figure{position:relative;margin:0}img,canvas{display:block;width:100%;height:auto}canvas{position:absolute;inset:0;pointer-events:none}footer{margin-top:14px}#details{color:#c6d7db}small{color:#96abb4;overflow-wrap:anywhere}a{color:#8cdece}#roadKey{color:#55dfeb}#wallKey{color:#ffaf88}
</style><main><header><h1>列王纪·铁誓　内城布局复核</h1><label>北向存档　<select id="size"><option value="600">960 × 600</option><option value="540">960 × 540</option><option value="360">960 × 360</option></select></label></header>
<nav><label><input id="types" type="checkbox" checked>五类建筑</label><label><input id="plates" type="checkbox">铭牌</label><label id="roadKey"><input id="roads" type="checkbox" checked>主路与支路</label><label id="wallKey"><input id="walls" type="checkbox" checked>城墙</label><a id="raw">查看原图</a></nav>
<figure><img id="frame" alt="北向存档的 Cocos 默认镜头实拍"><canvas id="overlay" width="960" height="600"></canvas></figure>
<footer id="details"></footer><p>青色标出原图主路中心线两侧各 32 像素、支路各 7 像素。金框标出贴图范围，包含透明边缘。橙框按城墙的实测四角绘制。</p><small id="sha"></small></main>
<script>
const frames = ${JSON.stringify(captures)}
const paths = ${JSON.stringify(roads)}
const el = id => document.getElementById(id)
function render(){
  const height = Number(el('size').value)
  const frame = frames[height]
  const file = height + '-north-register/city.png'
  el('frame').src=file
  el('frame').width=960
  el('frame').height=height
  el('raw').href=file
  el('details').textContent='默认缩放 ' + frame.zoom + '　' + frame.five.map(b=>b.name+' '+b.level).join('　')
  el('sha').textContent='PNG SHA-256　'+frame.digest
  const canvas=el('overlay')
  canvas.height=height
  const ctx=canvas.getContext('2d')
  const [[x,y],[r],[,bottom]]=frame.terrain
  const sx=(r-x)/1536, sy=(bottom-y)/1024
  function stroke(points,color,width,closed=false){
    ctx.beginPath()
    for(const [px,py] of points)ctx.lineTo(px,py)
    if(closed)ctx.closePath()
    ctx.strokeStyle=color
    ctx.lineWidth=width
    ctx.stroke()
  }
  ctx.lineCap=ctx.lineJoin='round'
  if(el('roads').checked)paths.forEach((line,i)=>{
    const screen=line.map(([u,v])=>[x+u*sx,y+v*sy])
    stroke(screen,'rgba(0,211,239,0.29)',(i===0?64:14)*sx)
    stroke(screen,'#83f5ff',1.2)
  })
  if(el('walls').checked)for(const wall of frame.walls)stroke(wall.corners,'#ff9455',2,true)
  for(const b of frame.five){
    const [left,top,width,h]=b.icon
    if(el('types').checked){
      ctx.strokeStyle='#ffdd76';ctx.lineWidth=1.6;ctx.strokeRect(left,top,width,h)
      const tx=Math.round(left+width/2),ty=Math.max(0,Math.round(top)-21)
      ctx.fillStyle='#ffdd76';ctx.fillRect(tx-22,ty,44,21)
      ctx.fillStyle='#132325';ctx.font='bold 13px system-ui';ctx.textAlign='center';ctx.fillText(b.name,tx,ty+15)
    }
    if(el('plates').checked){ctx.strokeStyle='#a9ffbd';ctx.lineWidth=1.4;ctx.strokeRect(...b.plate)}
  }
}
document.querySelectorAll('input,select').forEach(control=>control.addEventListener('change',render))
render()
</script></html>`
writeFileSync(path.join(root,'review.html'), html)
