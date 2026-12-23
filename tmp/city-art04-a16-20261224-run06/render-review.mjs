// From the repository root, render the C215 captures with removable overlays in the viewer.
// This extends tmp/city-art04-a16-20261222-run24/render-review.mjs to five current saves.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('.',import.meta.url))
const previous = '../city-art04-a16-20261224-run05/'
const read = file=>JSON.parse(readFileSync(join(root,file),'utf8'))
const result = read('layout-review.json')
const light = read(previous+'lighting.json')
const stairs = read(previous+'stairs-terrain.json')
assert.deepEqual([result.frames,result.failures.length,light.total,light.failed.length,stairs.passed],[15,0,18,0,6])
const types = ['main_city','barracks','warehouse','academy','farm','wall']
const names = ['主堡','兵营','仓库','学院','农田','西南门']
const saves = ['starter-art','partial-art','north-art','mixed-wing','south-wing']
const snapshots = {}
const edge = {}
for (const {height,samples} of result.overlap) {
  const src = 'overlap/'+height+'/city.png'
  const report = read('overlap/'+height+'/report.actual.json')
  assert.equal(createHash('sha256').update(readFileSync(join(root,src))).digest('hex'),report.screenshot.sha256)
  assert.deepEqual(samples.map(v=>v.part),['plate','outside-plate','last-grid','stage','face','face'])
  edge[height] = {src,samples:samples.map(v=>({point:v.point,selected:!!v.selected}))}
}
for (const height of [360,540,600]) {
  const view = light.views.find(v=>v.height===height)
  const stair = stairs.cases.find(v=>v.name===height+'-north-art')
  snapshots[height] = saves.map(save=>{
    const folder = height+'-'+save
    const dir = (save==='partial-art'?'':previous)+folder+'/'
    const layout = result.reports.find(row=>row.folder===folder)
    const report = read(dir+'report.actual.json')
    const state = read(dir+'geometry.json')
    const src = dir+'city.png'
    const sha = createHash('sha256').update(readFileSync(join(root,src))).digest('hex')
    assert.equal(sha,report.screenshot.sha256)
    assert.deepEqual([report.exit,state.viewport,state.viewAdjusted],[0,[960,height],false])
    const clicks = read(dir+'clicks.json')
    const north = save==='north-art'
    const probes = []
    if (north) {
      assert.equal(sha,view.sha256.city)
      for (const p of view.rows) {
        assert.ok(p.pass && p.left.mean>p.right.mean)
        probes.push({type:p.type,part:p.part,left:p.left.pixels,right:p.right.pixels,
          l:Math.round(p.left.mean),r:Math.round(p.right.mean)})
      }
    }
    const ray = north?[stair.screen.gate,stair.screen.center,stair.screen.first]:[]
    const buildings = types.map(type=>{
      const b = state.buildings.find(b=>b.type===type)
      if (!b) return null
      const row = layout.buildings.find(v=>v.id===b.id)
      assert.deepEqual(row.center,b.plateCenter)
      const hit = clicks.find(v=>v.type===type && v.part==='base')
      assert.deepEqual(hit.point,row.center)
      assert.equal(hit.after.selectedId,b.id)
      return {boxes:type==='wall'?b.towers.map(t=>t.bounds):[b.icon],center:hit.observed,level:row.level}
    })
    return {src,zoom:state.zoom,buildings,probes,ray,count:layout.buildings.length}
  })
}
const markup = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>铁誓 · 内城布局评审</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#161713;color:#ede7d9;font:15px/1.55 'Microsoft YaHei',sans-serif}main{max-width:960px;width:calc(100% - clamp(20px,6vw,72px));padding:24px 0 48px;margin:auto}
header,nav,.switch,footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}h1{font:600 clamp(23px,4vw,32px) 'SimSun',serif;margin:0}p{margin:8px 0 16px}button,a{border:1px solid #686556;background:#262720;border-radius:5px;padding:7px 12px;cursor:pointer;color:inherit;font:inherit;text-decoration:none}button:hover,a:hover{border-color:#f4d7a0}button[aria-pressed=true]{background:#edce91;color:#292214;border-color:#edce91}button:focus-visible,a:focus-visible{outline:2px solid #8fe3dc;outline-offset:2px}nav{margin-bottom:10px}.switch{margin:12px 0}small,footer{color:#c7c4b5}figure{margin:0;position:relative;background:#0d100d;overflow:hidden}img{width:100%;height:auto;display:block}#marks{position:absolute;inset:0;pointer-events:none}.box{position:absolute;border:1.5px solid #ffdc91;outline:1px solid #292213;outline-offset:0;border-radius:2px}.box b{position:absolute;left:-1px;top:-1px;transform:translateY(-100%);padding:1px 5px;background:#ffdc91;color:#181a16;font-size:clamp(10px,1.5vw,13px);white-space:nowrap}.sample{position:absolute;outline:1px solid #8ce2ee}.dot{position:absolute;transform:translate(-50%,-50%);background:#9feeff;border:1px solid #112832;height:7px;width:7px;border-radius:50%}#detail{display:block;min-height:54px;padding:12px 0;color:#f4d296}footer{justify-content:space-between;font-size:13px}#original{padding:4px 10px}.spacer{flex:1}label{white-space:nowrap}input{accent-color:#deb77a}@media(max-width:670px){main{padding-top:15px}button{padding:5px 9px}.switch .spacer{display:none}nav{gap:5px}header{align-items:flex-start}#detail{min-height:76px}}
button:disabled{opacity:.55;cursor:default}.pin{position:absolute;background:#fff;outline:1px solid #402811;width:6px;height:6px;transform:translate(-50%,-50%);border-radius:50%}#marks[hidden]{display:none}
.keep b{left:50%;transform:translate(-50%,-100%)}#focus{display:flex;flex-wrap:wrap;align-items:center;gap:14px;margin:12px 0}
#focus[hidden]{display:none}#crop{position:relative;width:min(256px,100%);aspect-ratio:2;overflow:hidden}
#crop img{image-rendering:pixelated;position:absolute;width:3000%;max-width:none}
#crop::after{content:"";position:absolute;left:50%;top:50%;width:3.125%;height:6.25%;outline:2px solid #fff;box-shadow:0 0 0 3px #24170c}
#focus p{max-width:38ch}#focus nav{max-width:42ch}
</style></head>
<body><main><header><h1>铁誓 · 内城布局评审</h1><div aria-label="视口" id="heights" class="switch"></div></header>
<p id="context"></p><nav id="targets" aria-label="定位建筑"></nav>
<div class="switch"><div aria-label="存档" id="versions" class="switch" style="margin:0"></div><div class="spacer"></div><label><input id="markers" type="checkbox" checked> 显示标注</label><a id="original" target="_blank" rel="noopener">查看原图</a></div>
<figure><img id="scene" width="960" height="600" alt=""><div id="marks"></div></figure>
<output id="detail" aria-live="polite"></output><section id="focus" hidden aria-label="伐木场和马厩边缘点按"><div id="crop"><img id="zoomed" alt="实拍落点放大，白框标出选中的一个像素"></div>
<div><nav id="points" aria-label="切换实测点"></nav><p id="outcome" aria-live="polite"></p></div></section><footer><span>本地 Chromium 实拍 · Cocos Creator 3.8.7</span><span>用 ← → 切换存档</span></footer></main>
<script>
const data = ${JSON.stringify(snapshots)}
const types = ${JSON.stringify(types)}
const names = ${JSON.stringify(names)}
const $ = id => document.getElementById(id)
const edge = ${JSON.stringify(edge)}
const state = {height:600,version:2,target:-1,point:0}
const edgeNames = ['铭牌末列','铭牌外侧','地块末列','地块外侧','伐木场实色','马厩实色']
const saves = ['新号','半城','北城','混合','南城']
const descriptions = [
  '主堡居高台。蓝点沿门槛、短阶下沿和长阶首沿标出下行方向。',
  '兵营位于主堡西侧，双坡屋面下悬红旗。西边的木棚是伐木场。',
  '仓库靠东侧林坡，宽石拱落在通往高台的支路旁。',
  '学院尖塔在主路西侧，院墙伸向路肩，铭牌留在路外。',
  '农田在西北林缘，低矮的小屋、麦垄和木篱勾出外沿。',
  '西南门的两座塔共用一处城墙实例，石路从中穿过。'
]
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
choices('points','point',edgeNames.map((label,i)=>[i,label]))
choices('heights','height',[600,540,360].map(h=>[h,'960 × '+h]))
choices('targets','target',[[-1,'全景'],...names.map((n,i)=>[i,n]),[6,'重叠边界']])
choices('versions','version',saves.map((label,i)=>[i,label]))
function rect(cls, [x,y,w,h], caption) {
  const box = document.createElement('div')
  box.className = cls
  Object.assign(box.style,{left:x/9.6+'%',top:y/state.height*100+'%',width:w/9.6+'%',height:h/state.height*100+'%'})
  if(caption){const label=document.createElement('b');label.textContent=caption;box.append(label)}
  $('marks').append(box)
}
function render() {
  const {height,version} = state
  const frame = data[height][version]
  if (state.target===6 ? version!==2 : !frame.buildings[state.target]) state.target = -1
  const target = state.target
  for (const el of document.querySelectorAll('button')) {
    const i = Number(el.value)
    el.setAttribute('aria-pressed',String(state[el.dataset.field]===i))
    el.disabled = el.dataset.field==='target' && i>=0 && (i===6 ? version!==2 : !frame.buildings[i])
  }
  $('context').textContent=saves[version]+' · 已建 '+frame.count+' 栋 · 默认镜头 '+frame.zoom+' 倍'
  const detail=target===6
  const src=detail?edge[height].src:frame.src
  $('scene').src=src
  $('scene').height=height
  $('original').href=src
  $('scene').alt=saves[version]+'，960 × '+height+'，内城实拍'
  $('marks').replaceChildren()
  $('marks').hidden=!$('markers').checked
  frame.buildings.forEach((b,i)=>{
    if (!b || (target!==-1 && target!==i)) return
    b.boxes.forEach((box,j)=>rect(i===0?'box keep':'box',box,i===5?(j?'东塔':'西塔'):names[i]))
  })
  let text='金框显示建筑贴图边界。点选建筑，查看基座中心的实际点击位置。'
  if (version===0) text='新号仅有主堡。西南门两翼的静态墙段没有城防功能，路边保留空地。'
  $('focus').hidden=!detail || !$('markers').checked
  if (detail) {
    const {point:[x,y],selected}=edge[height].samples[state.point]
    const route=['铭牌','地块','地块','舞台','舞台','舞台'][state.point]
    const result=selected?(state.point===5?'选中马厩':'选中伐木场'):'未选中建筑'
    rect('pin',[x,y,6,6])
    $('zoomed').src=src
    $('zoomed').style.left=((16-x)*100/32)+'%'
    $('zoomed').style.top=((8-y)*100/16)+'%'
    $('outcome').textContent='实点 ('+x+', '+y+') 由'+route+'接收，'+result+'。'
    text='伐木场与马厩的外框共用一行透明像素。切换落点，白框内显示对应的原图像素。'
  } else if (target!==-1) {
    const b=frame.buildings[target]
    const [x,y]=b.center
    rect('pin',[x,y,6,6])
    text=names[target]+' '+b.level+'，白点为基座中心，实点命中自身。'
    if (version===2) text+=' '+descriptions[target]
    if (target===0) for (const point of frame.ray) rect('dot',[...point,7,7])
    for (const p of frame.probes.filter(v=>v.type===types[target])) {
      for (const [a,b,c,d] of [p.left,p.right]) rect('sample',[a,b,c-a,d-b])
      text+=' '+(p.part==='frontTower'?'前塔':names[target])+'左、右立面亮度 '+p.l+' / '+p.r+'。'
    }
  }
  $('detail').textContent=$('markers').checked?text:''
}
$('markers').onchange=render
window.addEventListener('keydown',e=>{
  if (!['ArrowLeft','ArrowRight'].includes(e.key)) return
  e.preventDefault()
  state.version=(state.version+(e.key==='ArrowRight'?1:-1)+saves.length)%saves.length
  render()
})
render()
</script></body></html>
`
writeFileSync(join(root,'review.html'),markup)
console.log('15 captures, 3 heights, 18 lighting samples')
