import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const root = path.dirname(fileURLToPath(import.meta.url))
const roads = [[[880,342],[916,391],[969,438],[978,462],[949,495],[870,537],[813,575],[796,607],[799,644],[778,667],[696,702],[542,770],[439,817],[304,852],[171,900],[95,948]],[[225,331],[348,337],[429,354],[484,382],[531,429],[587,451],[773,494],[900,510]],[[103,535],[254,511],[354,473],[530,430]],[[254,511],[311,545],[401,585],[525,623],[639,632],[747,667]],[[801,625],[880,640],[1038,679],[1131,685],[1233,715],[1390,759]],[[947,413],[1031,389],[1143,370],[1199,325]],[[984,454],[1130,469],[1323,501],[1392,515]],[[430,354],[482,334],[547,301]]]
const captures = {}
const queueRuns = JSON.parse(readFileSync(path.join(root, 'queue-audit.json'), 'utf8'))
const baselines = new Set(["360-mixed","360-north","360-partial","360-south","540-north","600-mixed","600-north","600-partial","600-south"])
const sizes = {"north":[600,540,483,480,361,360],"south":[641,600,540,463,462,444,361,360],"mixed":[600,540,484,483,390,360],"partial":[600,540,360],"swap":[600,360]}
for (const [layout, heights] of Object.entries(sizes)) {
  for (const height of heights) {
    const id = height + '-' + layout
    const dir = path.join(root, layout === 'swap' ? height + '-north-swap' : id + '-register')
    const geometry = JSON.parse(readFileSync(path.join(dir, 'geometry.json'), 'utf8'))
    const report = JSON.parse(readFileSync(path.join(dir, 'report.actual.json'), 'utf8'))
    const digest = createHash('sha256').update(readFileSync(path.join(dir, 'city.png'))).digest('hex')
    assert.equal(report.exit, 0)
    assert.equal(digest, report.screenshot.sha256)
    assert.equal(geometry.viewAdjusted, false)
    assert.deepEqual(geometry.canvas, [960, height])
    const { zoom, terrain, buildings, paving } = geometry
    const walls = geometry.walls.flatMap(w => w.jamb ? [w,w.jamb,w.roof] : [w])
    assert.equal(buildings.length, layout === 'partial' ? 8 : 15)
    assert.ok(buildings.every(b => b.active && b.texture && b.name && b.level))
    assert.ok(paving.active && paving.enabled && walls.length === 8)
    const navigation = geometry.hud.find(([name]) => name === 'NavBar')[1]
    const gateGap = navigation[1] - Math.max(...walls.flatMap(w => w.corners.map(p => p[1])))
    const minName = Math.min(...geometry.captions.map(c => c.name.pixels))
    const minLevel = Math.min(...geometry.captions.map(c => c.level.pixels))
    assert.ok(gateGap >= 3 && minName >= 9 && minLevel >= 8, id)
    let before = null
    if (baselines.has(id)) {
      const folder = path.join(root, '../city-art03-a16-20261221-run07/before-' + id)
      const receipt = JSON.parse(readFileSync(path.join(folder, 'report.actual.json'), 'utf8'))
      assert.equal(receipt.exit, 0)
      assert.equal(receipt.fixture.realBackendReached, false)
      assert.deepEqual(receipt.viewport, report.viewport)
      assert.deepEqual(receipt.fixture.buildings, report.fixture.buildings)
      assert.equal(receipt.sourceAudit.fixtureSha256, report.sourceAudit.fixtureSha256)
      const hash = createHash('sha256').update(readFileSync(path.join(folder, 'city.png'))).digest('hex')
      assert.equal(hash, receipt.screenshot.sha256)
      before = { hash, zoom: receipt.state.zoom }
    }
    captures[id] = { zoom, terrain, walls, digest, gateGap, minName, minLevel, before,
      buildings: buildings.map(({name, level, icon, plate}) => ({name, level, icon, plate})) }
  }
}
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>铁誓 · 内城实拍复核</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101b21;color:#f3f1e7;font:15px/1.55 system-ui,'Microsoft YaHei',sans-serif}main{max-width:1008px;margin:auto;padding:16px 24px}h1{font-size:21px;margin:0 0 12px}header,nav,footer{display:flex;gap:14px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}select{background:#243a45;color:inherit;padding:6px;border:1px solid #59707c;border-radius:4px}nav{padding:8px 0 14px}input{accent-color:#72d7c7}label{cursor:pointer;white-space:nowrap}figure{position:relative;margin:0}img,canvas{display:block;width:100%;height:auto}canvas{position:absolute;inset:0;pointer-events:none}footer{margin-top:14px}#details{color:#c6d7db}small{color:#96abb4;overflow-wrap:anywhere}a{color:#8cdece}#roadKey{color:#55dfeb}#wallKey{color:#ffaf88}
button{padding:6px 14px;background:#293943;color:inherit;border:1px solid #607887;cursor:pointer;font:inherit;border-radius:4px}
button[aria-pressed=true]{background:#51432a;border-color:#e1bd79;color:#ffdf9d}
#comparison{display:flex;gap:8px;align-items:center}#comparison[hidden]{display:none}input:disabled{cursor:default}
</style><main><header><h1>列王纪·铁誓　内城布局复核</h1><label>存档　<select id="layout"><option value="north">北区</option><option value="south">南区</option><option value="mixed">混合区</option><option value="partial">半建成</option><option value="swap">使馆与铁矿场对调</option></select></label><label>画面　<select id="size"></select></label></header>
<nav><div id="comparison"><button id="after" type="button" aria-pressed="true">重排后</button><button id="before" type="button" aria-pressed="false">重排前</button></div><label><input id="types" type="checkbox">建筑</label><label><input id="plates" type="checkbox">铭牌</label><label id="roadKey"><input id="roads" type="checkbox">主路与支路</label><label id="wallKey"><input id="walls" type="checkbox">城墙</label><label><input id="paving" type="checkbox">前庭、台阶和广场</label><a id="raw">查看原图</a></nav>
<figure><img id="frame" alt="内城默认镜头实拍"><canvas id="overlay" width="960" height="600"></canvas></figure>
<footer id="details"></footer><p>青色标出原图主路中心线两侧各 32 像素、支路各 7 像素。金框标出贴图范围，包含透明边缘。橙框标出两侧墙身、外翼、低墙垛和斜顶的实测边界。浅紫色标记前庭、台阶和路口两侧的铺石和摊篷。</p><small id="sha"></small>
<section aria-label="收割流程"><header><h2>伐木场升级与收割</h2><label>画面　<select id="flowSize"><option>360</option><option>540</option><option>600</option></select></label><label>进度　<select id="flowStep"></select></label></header>
<nav><button type="button" id="prev">上一步</button><button type="button" id="next">下一步</button><span id="progress" aria-live="polite"></span><a id="flowRaw">查看原图</a></nav>
<img id="flow" alt="伐木场收割实拍"><p id="flowNotes"></p><small id="flowHash"></small></section>
</main>
<script>
const frames = ${JSON.stringify(captures)}
const paths = ${JSON.stringify(roads)}
const choices = ${JSON.stringify(sizes)}
const runs = ${JSON.stringify(queueRuns)}
const el = id => document.getElementById(id)
let original = false
function render(){
  const height = Number(el('size').value)
  const id = height + '-' + el('layout').value
  const frame = frames[id]
  if (!frame.before) original = false
  el('comparison').hidden = !frame.before
  el('before').setAttribute('aria-pressed',String(original))
  el('after').setAttribute('aria-pressed',String(!original))
  document.querySelectorAll('nav input').forEach(input=>input.disabled=original)
  const current = el('layout').value === 'swap' ? height + '-north-swap' : id + '-register'
  const file = (original ? '../city-art03-a16-20261221-run07/before-' + id : current) + '/city.png'
  el('frame').src=file
  el('frame').width=960
  el('frame').height=height
  el('raw').href=file
  el('details').textContent = original
    ? frame.buildings.length + ' 栋建筑　重排前默认倍率 ' + frame.before.zoom + '　标注仅适用于重排后的画面'
    : [
    frame.buildings.length + ' 栋建筑',
    '默认倍率 ' + Number(frame.zoom.toFixed(4)),
    '楼名 ' + frame.minName.toFixed(2) + ' px',
    '等级 ' + frame.minLevel.toFixed(2) + ' px',
    '城门到底栏 ' + frame.gateGap.toFixed(2) + ' px'
  ].join('　')
  el('sha').textContent='PNG SHA-256　'+(original ? frame.before.hash : frame.digest)
  const canvas=el('overlay')
  canvas.height=height
  if (original) return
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
  if(el('paving').checked){
    const color = '#ddbcff'
    const courtyard = [[643,318],[890,317],[889,334],[907,335],[956,394],[891,405],[853,346],[675,352],[645,342]]
    stroke(courtyard.map(([u,v])=>[x+u*sx,y+v*sy]), color, 2, true)
    const point = (radius,degrees) => {
      const radians = degrees * Math.PI / 180
      return [x+(825+63*radius*Math.cos(radians))*sx, y+(639+36*radius*Math.sin(radians))*sy]
    }
    for (const [r,a,b,n] of [[1,-80,-16,6],[.78,-81,-34,4],[1,18,94,7],[.78,17,86,5],[.56,16,75,3],[.34,14,41,2]]) {
      const arc = (b-a)/n
      for (let i=0;i<n;i++) {
        const start = a+arc*i, end = start+arc-1
        stroke([point(r,start),point(r,end),point(r-.2,end),point(r-.2,start)],color,.8,true)
      }
    }
  }
  if (el('paving').checked) {
    for (const [u,v] of [[834,608],[837,648]]) {
      const outline = [[0,7],[5,0],[29,4],[31,15],[26,18],[4,15]]
      stroke(outline.map(([a,b]) => [x+(u+a)*sx,y+(v+b)*sy]), '#faefb7', 1.2, true)
    }
  }
  for(const b of frame.buildings){
    const [left,top,width,h]=b.icon
    if(el('types').checked){
      ctx.strokeStyle='#ffdd76';ctx.lineWidth=1.6;ctx.strokeRect(left,top,width,h)
    }
    if(el('plates').checked){ctx.strokeStyle='#a9ffbd';ctx.lineWidth=1.4;ctx.strokeRect(...b.plate)}
  }
}
function updateSizes() {
  const size = el('size')
  const current = Number(size.value)
  const heights = choices[el('layout').value]
  size.replaceChildren(...heights.map(h => new Option('960 × ' + h, h)))
  size.value = String(heights.includes(current) ? current : 600)
  render()
}
el('before').addEventListener('click',()=>{original=true;render()})
el('after').addEventListener('click',()=>{original=false;render()})
el('layout').addEventListener('change', updateSizes)
document.querySelectorAll('input,#size').forEach(control => control.addEventListener('change', render))
updateSizes()
const steps = ['升级中','打开队列','计时结束','查看完整说明','返回城内','选中伐木场','收割完成','重新打开队列']
const flowStep = el('flowStep')
flowStep.replaceChildren(...steps.map((step,i) => new Option(step,i)))
flowStep.value = '2'
function showStep() {
  const i = Number(flowStep.value)
  const run = runs.find(item => item.height === Number(el('flowSize').value))
  const item = run.frames[i]
  const url = run.folder + '/' + item.name + '.png'
  el('flow').src = el('flowRaw').href = url
  el('flow').alt = '伐木场 · ' + steps[i]
  el('prev').disabled = i === 0
  el('next').disabled = i === steps.length-1
  el('progress').textContent = (i+1) + ' / ' + steps.length
  el('flowNotes').textContent = '本地模拟存档　到点时顶栏字号 ' + run.header + ' px　' + (run.maxY > 1 ? '向下滚动 ' + run.maxY.toFixed(2) + ' px 可见完整说明' : '详情可完整显示') + '　收割请求 ' + run.collectRequests + ' 次'
  el('flowHash').textContent = 'PNG SHA-256　' + item.sha256
}
for (const [id, delta] of [['prev',-1],['next',1]]) {
  el(id).addEventListener('click', () => { flowStep.selectedIndex += delta; showStep() })
}
for (const id of ['flowSize','flowStep']) el(id).addEventListener('change',showStep)
showStep()
</script></html>`
writeFileSync(path.join(root,'review.html'), html)
