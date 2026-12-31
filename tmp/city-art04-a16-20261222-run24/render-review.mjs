// Run from the checkout with Node 20. Render the archived PNGs unchanged, with removable HTML labels.
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const root = resolve(process.argv[2])
const prior = process.argv[3] ? resolve(process.argv[3]) : root
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const light = read(join(root, 'lighting.json'))
const stairs = read(join(root, 'stairs-review.json'))
const clicks = read(join(root, 'clicks-review.json'))
assert.equal(clicks.exit, 0)
assert.equal(stairs.passed, 6)
const types = ['main_city', 'barracks', 'warehouse', 'academy', 'farm', 'wall']
const names = ['主堡', '兵营', '仓库', '学院', '农田', '西南门']
const snapshots = {}
for (const height of [360, 540, 600]) {
  const view = light.views.find(row => row.height === height)
  const stair = stairs.cases.find(row => row.name === height + '-north-art')
  const original = join(prior, 'prior', String(height))
  const current = join(root, height + '-north-art')
  const values = [original, current].map((dir, index) => {
    const folder = index ? height + '-north-art' : (prior === root ? '' : '../' + prior.split(/[\\/]/).at(-1) + '/') + 'prior/' + height
    const state = read(join(dir, 'geometry.json'))
    const report = read(join(dir, 'report.actual.json'))
    const sha = createHash('sha256').update(readFileSync(join(dir, 'city.png'))).digest('hex')
    assert.equal(sha, report.screenshot.sha256)
    if (index) assert.equal(sha, view.sha256.city)
    assert.deepEqual([report.exit, state.viewport, state.viewAdjusted], [0, [960, height], false])
    const instances = state.buildings.map(b => [b.id, b.type, b.level, b.grid]).sort()
    const boxes = types.map(type => {
      const item = state.buildings.find(b => b.type === type)
      assert.ok(item.active)
      return item.towers?.length ? item.towers.map(t => t.bounds) : [item.icon]
    })
    return { src: folder + '/city.png', instances, zoom: state.zoom, boxes, fixture: report.sourceAudit.fixtureSha256 }
  })
  const [before, after] = values
  assert.deepEqual(before.instances, after.instances)
  assert.equal(after.instances.length, 15)
  assert.equal(before.fixture, after.fixture)
  assert.equal(before.zoom, after.zoom)
  const probes = view.rows.map(r => ({ type: r.type, part: r.part, left: r.left.pixels, right: r.right.pixels,
    l: Math.round(r.left.mean), r: Math.round(r.right.mean), pass: r.pass }))
  const ray = [stair.screen.gate, stair.screen.center, stair.screen.first]
  snapshots[height] = { files: values.map(v => v.src), boxes: values.map(v => v.boxes), zoom: after.zoom, ray, probes }
}

const markup = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>铁誓 · 内城布局对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#161713;color:#ede7d9;font:15px/1.55 'Microsoft YaHei',sans-serif}main{max-width:1060px;padding:24px clamp(10px,3vw,36px) 48px;margin:auto}
header,nav,.switch,footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}h1{font:600 clamp(23px,4vw,32px) 'SimSun',serif;margin:0}p{margin:8px 0 16px}button,a{border:1px solid #686556;background:#262720;border-radius:5px;padding:7px 12px;cursor:pointer;color:inherit;font:inherit;text-decoration:none}button:hover,a:hover{border-color:#f4d7a0}button[aria-pressed=true]{background:#edce91;color:#292214;border-color:#edce91}button:focus-visible,a:focus-visible{outline:2px solid #8fe3dc;outline-offset:2px}nav{margin-bottom:10px}.switch{margin:12px 0}small,footer{color:#c7c4b5}figure{margin:0;position:relative;background:#0d100d;overflow:hidden}img{width:100%;height:auto;display:block}#marks{position:absolute;inset:0;pointer-events:none}.box{position:absolute;border:1.5px solid #ffdc91;outline:1px solid #292213;outline-offset:0;border-radius:2px}.box b{position:absolute;left:-1px;top:-1px;transform:translateY(-100%);padding:1px 5px;background:#ffdc91;color:#181a16;font-size:clamp(10px,1.5vw,13px);white-space:nowrap}.sample{position:absolute;outline:1px solid #8ce2ee}.dot{position:absolute;transform:translate(-50%,-50%);background:#9feeff;border:1px solid #112832;height:7px;width:7px;border-radius:50%}#detail{display:block;min-height:54px;padding:12px 0;color:#f4d296}footer{justify-content:space-between;font-size:13px}#original{padding:4px 10px}.spacer{flex:1}label{white-space:nowrap}input{accent-color:#deb77a}@media(max-width:670px){main{padding-top:15px}button{padding:5px 9px}.switch .spacer{display:none}nav{gap:5px}header{align-items:flex-start}#detail{min-height:76px}}
</style></head>
<body><main><header><h1>铁誓 · 内城布局对照</h1><div id="heights" class="switch"></div></header>
<p id="context"></p><nav id="targets" aria-label="定位建筑"></nav>
<div class="switch"><div id="versions" class="switch" style="margin:0"></div><div class="spacer"></div><label><input id="markers" type="checkbox" checked> 显示标注</label><a id="original" target="_blank" rel="noopener">查看原图</a></div>
<figure><img id="scene" width="960" height="600" alt=""><div id="marks"></div></figure>
<output id="detail" aria-live="polite"></output><footer><span>本地 Chromium 实拍 · Cocos Creator 3.8.7</span><span>可用 ← → 键切换前后</span></footer></main>
<script>
const data = ${JSON.stringify(snapshots)}
const types = ${JSON.stringify(types)}
const names = ${JSON.stringify(names)}
const $ = id => document.getElementById(id)
const state = {height:600, version:1, target:-1}
const descriptions = ['主堡抬至高台。蓝点沿门槛、短阶下沿和长阶首沿标示行进方向。','兵营在主堡西侧，双坡屋顶与马厩分开。','仓库移至东侧，正门为宽石拱。','学院在石路西侧，尖塔朝上，牌面在基座下方。','农田位于西缘，可从木篱、麦垄和小屋辨认。','西南门双塔共用原城墙实例。两座塔之间的石路保持连通。']
function choices(id, field, labels) {
  for (const [value, text] of labels) {
    const button = document.createElement('button')
    button.textContent = text
    button.dataset.field = field
    button.value = value
    button.onclick = () => { state[field] = value; render() }
    $(id).append(button)
  }
}
choices('heights','height',[600,540,360].map(h=>[h,'960 × '+h]))
choices('targets','target',[[-1,'全景'],...names.map((n,i)=>[i,n])])
choices('versions','version',[[0,'接续前'],[1,'调整后']])
function rect(cls, [x,y,w,h], caption) {
  const box = document.createElement('div')
  box.className = cls
  Object.assign(box.style,{left:x/9.6+'%',top:y/state.height*100+'%',width:w/9.6+'%',height:h/state.height*100+'%'})
  if(caption){const label=document.createElement('b');label.textContent=caption;box.append(label)}
  $('marks').append(box)
}
function render(){
  const {height,version,target}=state, view=data[height], path=view.files[version]
  for(const el of document.querySelectorAll('button')) el.setAttribute('aria-pressed',String(state[el.dataset.field]===Number(el.value)))
  $('context').textContent='北城 · 同一存档 15 栋 · 默认镜头 '+ view.zoom +' 倍'
  $('scene').src=path; $('scene').height=height; $('original').href=path
  $('scene').alt='北城 '+height+' 高度 '+(version?'调整后':'接续前')
  $('marks').replaceChildren()
  $('marks').hidden=!$('markers').checked
  view.boxes[version].forEach((boxes,i)=>{
    if(target!==-1 && target!==i)return
    boxes.forEach((b,j)=>rect('box',b,boxes.length>1?(j?'东塔':'西塔'):i===5?'城墙':names[i]))
  })
  let text=version?'选中建筑可查看对应轮廓与立面采样。金框按照实际贴图边界绘制。':'接续前，城墙落在西北草地，短阶朝左，兵营与马厩重叠。'
  if(version && target!==-1){
    text=descriptions[target]
    if(target===0)for(const point of view.ray)rect('dot',[...point,7,7])
    for(const p of view.probes.filter(r=>r.type===types[target])) {
      for(const [a,b,c,d] of [p.left,p.right])rect('sample',[a,b,c-a,d-b])
      text+=' '+(p.part==='frontTower'?'前塔':names[target])+'左、右立面亮度 '+p.l+' / '+p.r+'，'+(p.pass?'左侧较亮。':'右侧较亮，与左上光要求相反。')
    }
  }
  $('detail').textContent=text
}
$('markers').onchange=render
window.addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){state.version=Number(e.key==='ArrowRight');render()}})
render()
</script></body></html>
`
writeFileSync(join(root, 'review.html'), markup)
