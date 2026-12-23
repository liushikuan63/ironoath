// Node 20. Supply the run24 archive (including prior/), final archive and destination HTML.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'

const heights = [360, 540, 600]
const groups = { north: 'north-art', starter: 'starter-art', south: 'south-wing', mixed: 'mixed-wing' }
const wallGrids = { north: [0, 0], starter: null, south: [5, 5], mixed: [1, 0] }
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))

function loadFrame(dir, height, group) {
  const png = readFileSync(join(dir, 'city.png'))
  const geometry = readJson(join(dir, 'geometry.json'))
  const report = readJson(join(dir, 'report.actual.json'))
  const viewport = [960, height]
  assert.equal(report.exit, 0, dir + ' capture failed')
  assert.equal(createHash('sha256').update(png).digest('hex'), report.screenshot.sha256, dir + ' SHA-256')
  assert.equal(png.length, report.screenshot.bytes, dir + ' PNG length')
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', dir + ' PNG signature')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], viewport, dir + ' PNG viewport')
  assert.deepEqual(geometry.viewport, viewport, dir + ' geometry viewport')
  assert.deepEqual([geometry.dpr, geometry.viewAdjusted], [1, false], dir + ' camera')
  const { buildings, zoom } = geometry
  const wall = buildings.find(b => b.type === 'wall')
  const keep = buildings.find(b => b.type === 'main_city')
  assert.equal(buildings.length, group === 'starter' ? 1 : 15, dir + ' building count')
  assert.deepEqual(wall?.grid ?? null, wallGrids[group], dir + ' wall position')
  assert.ok(keep?.active && (!wall || wall.active), dir + ' inactive building')
  const fixture = report.sourceAudit.fixtureSha256
  assert.match(fixture, /^[0-9a-f]{64}$/, dir + ' fixture')
  const instances = buildings.map(b => [b.id, b.type, b.level, b.grid]).sort(([a], [b]) => a.localeCompare(b))
  return { src: 'data:image/png;base64,' + png.toString('base64'), geometry, wall, keep, fixture, zoom, instances }
}

// All local views use unmodified PNGs. Derive a shared crop size for each height,
// then center each version on its own target. The original wall is a single icon.
function bounds(boxes) {
  for (const box of boxes) {
    assert.ok(box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0, 'Invalid target box')
  }
  const left = Math.min(...boxes.map(b => b[0]))
  const top = Math.min(...boxes.map(b => b[1]))
  const right = Math.max(...boxes.map(b => b[0] + b[2]))
  const bottom = Math.max(...boxes.map(b => b[1] + b[3]))
  return [left, top, right - left, bottom - top]
}

function targets({ geometry, keep, wall }, original) {
  const keepBox = bounds([keep.icon, keep.plate])
  if (original) return { keep: keepBox, gate: bounds([wall.icon, wall.plate]) }
  const walls = geometry.walls
  assert.deepEqual(walls.map(w => w.name).sort(), ['CityWallEast', 'CityWallEastWing', 'CityWallWest', 'CityWallWestWing'])
  const parts = walls.map(w => w.bounds)
  if (wall) {
    assert.equal(wall.towers.length, 2, 'Expected both gate towers')
    parts.push(wall.plate, ...wall.towers.map(t => t.bounds))
  }
  return { keep: keepBox, gate: bounds(parts) }
}

function crop([x, y, w, h], width, height, bottom) {
  const left = Math.max(0, Math.min(960 - width, Math.round(x + (w - width) / 2)))
  const top = Math.max(0, Math.min(bottom - height, Math.round(y + (h - height) / 2)))
  assert.ok(left <= x && top <= y && x + w <= left + width && y + h <= top + height, 'Target outside crop')
  return [left, top, width, height]
}

function collect(initial, final) {
  const data = {}
  for (const height of heights) {
    const frames = { initial: loadFrame(join(initial, 'prior', String(height)), height, 'north') }
    for (const [group, folder] of Object.entries(groups)) {
      frames[group] = loadFrame(join(final, height + '-' + folder), height, group)
    }
    for (const key of ['instances', 'fixture', 'zoom']) {
      assert.deepEqual(frames.initial[key], frames.north[key], height + ' north ' + key + ' mismatch')
    }
    const boxes = Object.fromEntries(Object.entries(frames).map(([key, f]) => [key, targets(f, key === 'initial')]))
    const gateWidth = Math.ceil(Math.max(...Object.values(boxes).map(b => b.gate[2])) * 1.16)
    const gateHeight = Math.ceil(gateWidth * 0.5)
    const keepHeight = Math.ceil(Math.max(...Object.values(boxes).map(b => b.keep[3])) * 1.22)
    const keepWidth = Math.ceil(keepHeight * 1.45)
    data[height] = {}
    for (const [key, frame] of Object.entries(frames)) {
      const bottom = frame.geometry.hud.find(([name]) => name === 'NavBar')?.[1][1] ?? height
      data[height][key] = {
        src: frame.src,
        full: [0, 0, 960, height],
        gate: crop(boxes[key].gate, gateWidth, gateHeight, bottom),
        keep: crop(boxes[key].keep, keepWidth, keepHeight, bottom),
      }
    }
  }
  return data
}

// This function is serialized into the standalone review. No external image requests or libraries.
function mount(data) {
  const byId = id => document.getElementById(id)
  const state = { height: '600', group: 'north', area: 'full', mode: 'split' }
  const names = { north: '北城', starter: '初登', south: '南城', mixed: '混合' }
  const areas = { full: '全幅', gate: '门道', keep: '主堡' }
  const modes = { split: '初版与改后', initial: '初版', current: '改后' }
  const stage = byId('stage')
  const range = byId('divider')
  const buttons = document.querySelectorAll('button[data-key]')

  function position(id, frame, label) {
    const image = byId(id)
    const scene = state.group + '-' + state.height
    const [x, y, width, height] = frame[state.area]
    if (image.dataset.frame !== scene) {
      image.src = frame.src
      image.dataset.frame = scene
    }
    image.alt = label
    Object.assign(image.style, {
      width: (960 / width * 100) + '%', height: (Number(state.height) / height * 100) + '%',
      left: (-x / width * 100) + '%', top: (-y / height * 100) + '%',
    })
  }

  function move() {
    stage.style.setProperty('--cut', range.value + '%')
    range.setAttribute('aria-valuetext', '初版 ' + range.value + '%，改后 ' + (100 - range.value) + '%')
  }

  function render() {
    const { height, group, area } = state
    const north = group === 'north'
    const mode = north ? state.mode : 'current'
    const split = mode === 'split'
    const view = data[height]
    const title = names[group] + ' · 960 × ' + height
    const detail = area === 'full' ? '' : areas[area]
    const before = area === 'gate' ? '初版城墙' : '初版' + detail
    const after = '改后' + detail
    const single = mode === 'initial' ? before : after
    const caption = split ? '左侧' + before + '，右侧' + after : names[group] + ' · ' + single
    document.title = title + ' · ' + areas[area] + ' · ' + modes[mode] + ' | 列王纪·铁誓'
    byId('title').textContent = title
    byId('caption').textContent = caption
    byId('modes').hidden = !north
    byId('handle').hidden = range.hidden = !split
    byId('older').hidden = mode === 'current'
    byId('newer').hidden = mode === 'initial'
    stage.dataset.mode = mode
    const [, , width, boxHeight] = view[group][area]
    stage.style.aspectRatio = width + ' / ' + boxHeight
    if (north) position('original', view.initial, title + ' ' + before)
    position('current', view[group], title + ' ' + after)
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(state[button.dataset.key] === button.value))
    }
    move()
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      state[button.dataset.key] = button.value
      if (button.value === 'split' && (range.value === '0' || range.value === '100')) range.value = '50'
      render()
    })
  }
  range.addEventListener('input', move)
  render()
}

function renderPage(data) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>北城 · 960 × 600 | 列王纪·铁誓</title>
<style>
:root { color-scheme: dark; --ink: #f2ead7; --gold: #edd09c; --line: #504e43; --soft: #c7c6b8 }
* { box-sizing: border-box }
[hidden] { display: none !important }
body { margin: 0; background: #121614; color: var(--ink); font: 15px/1.5 'Microsoft YaHei', 'PingFang SC', sans-serif }
main { max-width: 1008px; margin: auto; padding: 24px 24px 36px }
header, .toolbar, figcaption { display: flex; align-items: center; justify-content: space-between; gap: 12px }
header { padding-bottom: 17px; border-bottom: 1px solid var(--line) }
h1 { margin: 0; font: 600 clamp(24px, 3vw, 31px)/1.3 'Songti SC', 'SimSun', serif; letter-spacing: 0.02em }
.brand { margin: 0 0 4px; color: var(--gold); font-size: 13px; letter-spacing: 0.1em }
.toolbar { margin: 14px 0 }
.group { display: inline-flex; align-items: stretch; gap: 3px }
.segment { padding: 3px; border-radius: 9px; background: #202622; box-shadow: inset 0 0 0 1px #3d453f }
button { background: transparent; color: var(--soft); font: inherit; font-weight: 500; border: 0; border-radius: 6px;
  padding: 7px 15px; min-height: 38px; cursor: pointer; white-space: nowrap }
button:hover { color: white; background: #323932 }
button:focus-visible { outline: 2px solid #fff4c4; outline-offset: 3px; z-index: 1 }
.segment button[aria-pressed="true"] { color: #251f15; background: var(--gold); font-weight: 700 }
.scenes button { border-radius: 0; padding-inline: 13px; border-bottom: 2px solid transparent }
.scenes button[aria-pressed="true"] { color: var(--gold); border-color: currentColor; font-weight: 700 }
figure { margin: 0 }
#stage { position: relative; width: 100%; overflow: hidden; isolation: isolate; aspect-ratio: 960/600;
  background: #1b1c19; box-shadow: 0 0 0 1px #625942; border-radius: 4px; --cut: 42% }
.layer, #divider { position: absolute; inset: 0; width: 100%; height: 100% }
.layer { overflow: hidden; pointer-events: none }
img { display: block; position: absolute; max-width: none; user-select: none }
#stage[data-mode="split"] #older { clip-path: inset(0 calc(100% - var(--cut)) 0 0) }
#handle { position: absolute; left: var(--cut); top: 0; bottom: 0; width: 2px; transform: translateX(-50%);
  background: #fff3d9; box-shadow: 0 0 4px #080705; pointer-events: none }
#handle span { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 40px; height: 40px;
  border-radius: 50%; background: #20201de8; box-shadow: 0 2px 6px #08070480; border: 2px solid #fff3d9 }
#handle span::before, #handle span::after { content: ''; position: absolute; top: 13px; width: 8px; height: 8px;
  border: solid #fff3d9; border-width: 0 2px 2px 0 }
#handle span::before { left: 8px; transform: rotate(135deg) }
#handle span::after { right: 8px; transform: rotate(-45deg) }
#divider { margin: 0; padding: 0; opacity: 0; cursor: ew-resize; appearance: none; touch-action: pan-y }
#divider::-webkit-slider-thumb { appearance: none; width: 1px; height: 44px }
#divider::-moz-range-thumb { width: 1px; height: 44px; border: none }
#stage:has(#divider:focus-visible) { outline: 3px solid #fff4c4; outline-offset: 4px }
figcaption { padding-top: 14px; color: var(--soft); font-size: 14px }
#caption { margin: 0 }
@media (max-width: 690px) {
  main { padding: 16px 12px 28px }
  header, .toolbar, figcaption { flex-direction: column; align-items: stretch; gap: 10px }
  header { padding-bottom: 0; border-bottom: 0 }
  .identity { display: flex; flex-direction: row-reverse; align-items: baseline; justify-content: space-between; gap: 5px; flex-wrap: wrap }
  .brand { font-size: 12px; letter-spacing: 0.03em; margin: 0 }
  .toolbar { margin: 8px 0 12px }
  button { flex: 1; font-size: 14px; min-height: 40px; padding: 6px 3px }
  .scenes button { padding-inline: 4px }
  figcaption { flex-direction: column-reverse; padding-top: 12px; text-align: center }
  #handle span { transform: translate(-50%,-50%) scale(0.84) }
}
</style>
</head>
<body>
<main>
  <header>
    <div class="identity"><p class="brand">列王纪·铁誓　内城实拍</p><h1 id="title">北城 · 960 × 600</h1></div>
    <div class="group segment" role="group" aria-label="截图视口">
      <button type="button" data-key="height" value="360">960 × 360</button>
      <button type="button" data-key="height" value="540">960 × 540</button>
      <button type="button" data-key="height" value="600">960 × 600</button>
    </div>
  </header>
  <div class="toolbar">
    <div class="group scenes" role="group" aria-label="城市场景">
      <button type="button" data-key="group" value="north">北城</button>
      <button type="button" data-key="group" value="starter">初登</button>
      <button type="button" data-key="group" value="south">南城</button>
      <button type="button" data-key="group" value="mixed">混合</button>
    </div>
    <div class="group segment" role="group" aria-label="查看区域">
      <button type="button" data-key="area" value="full">全幅</button>
      <button type="button" data-key="area" value="gate">门道放大</button>
      <button type="button" data-key="area" value="keep">主堡放大</button>
    </div>
  </div>
  <figure>
    <div id="stage">
      <div class="layer" id="newer"><img id="current" alt="" draggable="false"></div>
      <div class="layer" id="older"><img id="original" alt="" draggable="false"></div>
      <div id="handle" aria-hidden="true"><span></span></div>
      <input type="range" id="divider" min="0" max="100" step="1" value="42"
        aria-label="左右拖动或按方向键调整初版占比" aria-describedby="caption">
    </div>
    <figcaption>
      <p id="caption" aria-live="polite"></p>
      <div id="modes" class="group segment" role="group" aria-label="北城版本">
        <button type="button" data-key="mode" value="initial">初版</button>
        <button type="button" data-key="mode" value="split">拖动对照</button>
        <button type="button" data-key="mode" value="current">改后</button>
      </div>
    </figcaption>
  </figure>
</main>
<script type="application/json" id="captures">${JSON.stringify(data)}</script>
<script>(${mount.toString()})(JSON.parse(document.getElementById('captures').textContent))</script>
</body>
</html>`
}

function main(args) {
  assert.equal(args.length, 3, 'Usage: node render-city-review-2828.mjs <initial-dir> <final-dir> <output.html>')
  const [initial, final, output] = args.map(name => resolve(name))
  assert.ok(['.htm', '.html'].includes(extname(output).toLowerCase()), 'Expected HTML output')
  const data = collect(initial, final)
  const page = renderPage(data)
  writeFileSync(output, page, 'utf8')
  console.log(JSON.stringify({ output, bytes: Buffer.byteLength(page), screenshots: heights.length * (1 + Object.keys(groups).length), heights }))
}

main(process.argv.slice(2))
