/** #2828. Run from the checkout with Node 20.
 * node landscape-corners-2828.mjs north|partial <web-mobile> <absolute-new-dir>
 * node landscape-corners-2828.mjs --self-test    (no browser or output files)
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const adapter = fileURLToPath(import.meta.url)
const legacy = 'tmp/city-art04-a16-20261222-run21/landscape-fixture-2812.mjs'
const transport = 'tmp/city-art04-a16-20261222-run18/zoom-fixture-adapter-2809.mjs'
const pngBundle = 'node_modules/playwright-core/lib/utilsBundle.js'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const load = file => import(pathToFileURL(path.resolve(file)).href)
const pins = {
  [legacy]: '2bef42dbdf2a0898c7be77b770933689a3af8aa90461adfe8e77155f6f4d3cd5',
  [transport]: '606b2d551dc428ef8dbe55cd31ccb052d4a2cbe8c12c564c1d9348395284ccc1',
  'tools/verify-city-zoom-runtime.mjs': 'bbec307f56cb185e66994f530cf5257946ec1cfe1f4c0f5812ec5e80b10f01e5',
  'tools/lib/city-hud-edge-evidence.mjs': 'b6420444bc274d9d0e1adfcc692c867e9d73d6f563fa011f8374ee06d532fb62',
  'tools/lib/cocos-click.mjs': '2705f48382165067a34f18f7cf6b95b66fb6e99210b99f4763a8eef1864c7cf6',
  'tools/lib/guide-overlay.mjs': '40cedab5aa8657b4e4ebde09cfd538e0362f5d88a141b39851e34499dafe6f22',
  [pngBundle]: '2d1ccc01d21b7d54ca99a6305991d7fb6e072ea4e725d7fec5eb6184188c52c9',
}
for (const [file, hash] of Object.entries(pins)) assert.equal(fileHash(file), hash, 'review dependency: ' + file)

// #2812 is a CLI. Retain the checked fixture, camera helpers and actual scene projections,
// excluding its entry point, launch, writes, and viewport assumptions. #2809 pins both layouts.
function bindArchive() {
  const source = readFileSync(legacy, 'utf8').replaceAll('\r\n', '\n')
  function cut(start, end) {
    const a = source.indexOf(start), b = source.indexOf(end)
    assert.ok(a >= 0 && b > a && a === source.lastIndexOf(start) && b === source.lastIndexOf(end))
    return source.slice(a, b)
  }
  const declarations = [
    cut('function sections(bytes)', 'const viewports = '),
    cut('function backgroundNodes()', '// Always exercise'),
    '({ fixtureFor, setup, origin, hashes, makeRoutes, bindPage, backgroundNodes, inputs })',
  ].join('\n')
  return new Script(declarations, { filename: legacy }).runInNewContext({ assert, createHash, existsSync,
    path, readFileSync, realpathSync, URL, Script, adapter, transport, load, sha, fileHash },
  { contextCodeGeneration: { strings: false, wasm: false } })
}
const { fixtureFor, setup, origin, hashes, makeRoutes, bindPage, backgroundNodes, inputs } = bindArchive()
const { observeNameplateIntersections } = await load('tools/lib/city-hud-edge-evidence.mjs')
const { PNG } = (await load(pngBundle)).default
const heights = [360, 540, 600]
const corners = [['NW', 1, -1], ['NE', -1, -1], ['SE', -1, 1], ['SW', 1, 1]]
const near = (a, b, tolerance = 0.02) => Number.isFinite(a) && Math.abs(a - b) <= tolerance
const numbers = (a, b, msg) => assert.ok(a.length === b.length && a.every((v, i) => near(v, b[i])),
  msg + ' actual ' + JSON.stringify(a) + ' expected ' + JSON.stringify(b))
const frame = s => [s.zoom, s.stageX, s.stageY]
const clamp = (value, max) => Math.min(max, Math.max(-max, value))
const limits = (s, zoom) => [Math.max(0, (s.terrainWidth * zoom - s.width) / 2),
  Math.max(0, (s.terrainHeight * zoom - s.height) / 2)]
const leaf = node => node.name.split('/').at(-1)
const projected = node => [node.css.left, node.css.top, node.css.right, node.css.bottom]
const isLayer = node => leaf(node) === 'CityReferenceScene' || /^CityLandscape(West|East|North|South)/.test(leaf(node))
const drawn = node => node.active && node.spriteEnabled === true && node.alpha === 255
  && node.crop?.length === 4 && node.crop.every(Number.isFinite) && node.crop[2] > 0 && node.crop[3] > 0
  && node.css && projected(node).every(Number.isFinite) && node.css.right > node.css.left && node.css.bottom > node.css.top

// Sweep the union of opaque scenery sprites, clipped to the actual canvas. Neither the stage
// touch rectangle nor a translucent blending strip counts as terrain. Allow subpixel seams.
function coverage(s, nodes) {
  const stage = nodes.find(n => leaf(n) === 'CityStage')
  const reference = nodes.find(n => leaf(n) === 'CityReferenceScene')
  assert.ok(stage?.active && drawn(reference), 'missing stage or reference sprite')
  numbers([stage.scaleX, stage.scaleY, stage.x, stage.y], [s.zoom, s.zoom, s.stageX, s.stageY], 'stage')
  numbers([reference.width, reference.height, ...reference.crop], [960, 640, 0, 0, 1536, 1024], 'reference source')
  assert.equal(reference.frame, 'city-base-v2')
  const cx = s.width / 2 + s.stageX, cy = s.height / 2 - s.stageY
  const w = s.terrainWidth * s.zoom / 2, h = s.terrainHeight * s.zoom / 2
  numbers(projected(reference), [cx - w, cy - h, cx + w, cy + h], 'reference projection')
  const hit = stage.css
  assert.ok(hit.left <= 0.1 && hit.top <= 0.1 && hit.right >= s.width - 0.1 && hit.bottom >= s.height - 0.1,
    'CityStage hit area misses visible terrain')
  const layers = nodes.filter(n => isLayer(n) && drawn(n))
  for (const [side, visible] of [['West', cx - w], ['East', s.width - cx - w],
    ['North', cy - h], ['South', s.height - cy - h]]) {
    if (visible > 0.5) assert.ok(layers.some(n => leaf(n).startsWith('CityLandscape' + side)), side + ' sprite absent')
  }
  const boxes = layers.map(n => n.css).sort((a, b) => a.left - b.left)
  const ys = [...new Set([0, s.height, ...boxes.flatMap(b => [b.top, b.bottom])])]
    .filter(y => y >= 0 && y <= s.height).sort((a, b) => a - b)
  const bands = []
  for (let i = 1; i < ys.length; i++) {
    const top = ys[i - 1], bottom = ys[i]
    if (bottom - top <= 0.1) continue
    const y = (top + bottom) / 2
    let right = 0
    for (const box of boxes) {
      if (box.top <= y && y < box.bottom && box.left <= right + 0.1) right = Math.max(right, box.right)
    }
    assert.ok(right >= s.width - 0.1, 'uncovered terrain after x=' + right + ' at y=' + y)
    bands.push({ top, bottom, right })
  }
  assert.ok(bands.length)
  return { stage: hit, reference: reference.css, layers: layers.map(leaf), bands }
}

// Exact COLOR_BACKGROUND in CityPanelView, outside HUD and away from painted objects.
// A flat 8x8 patch touching an edge is evidence of backing exposure. Ordinary rock shadows,
// gradients and palette differences are left to the actual PNG review.
function backing(png, s) {
  const { width, height, data } = PNG.sync.read(png)
  numbers([width, height], [s.width, s.height], 'PNG size')
  const regions = []
  for (const x of [0, width - 8]) for (let y = 0; y <= height - 8; y += 4) regions.push([x, y])
  for (const y of [0, height - 8]) for (let x = 0; x <= width - 8; x += 4) regions.push([x, y])
  const hud = hudBoxes(s)
  let samples = 0
  for (const [x, y] of regions) {
    if (hud.some(box => inside(box, x + 4, y + 4, 5))) continue
    samples++
    let matches = 0
    for (let j = y; j < y + 8; j++) for (let i = x; i < x + 8; i++) {
      const p = 4 * (j * width + i)
      if (data[p] === 22 && data[p + 1] === 18 && data[p + 2] === 16 && data[p + 3] === 255) matches++
    }
    assert.ok(matches < 64, 'backing exposure at ' + [x, y])
  }
  assert.ok(samples > 0, 'no edge samples')
  return samples
}

function hudBoxes(s) {
  const hud = s.hud
  return [...Object.values(hud), ...Object.values(hud.edgeControls), ...hud.resources, hud.guide]
    .filter(item => item?.box && (item.drawable || item.active)).map(item => item.fullBox ?? item.box)
}
function inside(box, x, y, margin) {
  return box && Math.abs(x - box.x) <= box.width / 2 + margin && Math.abs(y - box.y) <= box.height / 2 + margin
}

function verifyFrame(s, fixture, expected, initial) {
  const { height, camera, selected, adjusted } = expected
  assert.ok(s.found && s.referenceStage && s.reference.drawable && s.keepDrawable && s.keepScreenBox?.verified)
  assert.ok(s.screenViewport?.verified && s.hud.returnMain?.drawable && s.hud.edgeControls.ZoomOutButton?.drawable
    && s.hud.edgeControls.ZoomInButton?.drawable && s.tileCount === 36)
  numbers([s.width, s.height, s.screenViewport.width, s.screenViewport.height, s.terrainWidth, s.terrainHeight,
    s.reference.width, s.reference.height], [960, height, 960, height, 960, 640, 960, 640], 'camera extents')
  numbers([...frame(s), s.stageScaleY], [...camera, camera[0]], 'camera')
  assert.equal(s.viewAdjusted, adjusted, 'manual camera mode')
  assert.equal(s.selectionState.selectedId, selected, 'selection after input')
  assert.equal(s.selectionState.buildMode, false)
  assert.equal(s.buildState.pickerActive, false)
  assert.deepEqual([...s.buildState.optionIds], [...fixture.city.buildOptions].map(o => o.configId))
  if (selected) {
    assert.equal(s.selectionState.selectedRow?.id, selected)
    assert.equal(s.selectionState.selectedRow.configId, 'main_city')
    assert.ok(s.selectionState.backgroundActive && s.hud.selectionBar.drawable)
  } else assert.equal(s.selectionState.backgroundActive, false)
  assert.equal(s.buildings.length, fixture.city.buildings.length)
  assert.equal(s.expectedBuildings.length, fixture.city.buildings.length)
  assert.equal(new Set(s.buildings.map(b => b.tile)).size, fixture.city.buildings.length)
  const configuration = [...fixture.city.buildings].map(row => {
    const model = s.expectedBuildings.find(b => b.id === row.id)
    const b = s.buildings.find(b => b.id === row.id)
    assert.ok(model && b && model.configId === row.configId && b.configId === row.configId && model.tile === b.tile
      && model.gridX === row.gridX && model.gridY === row.gridY && model.level === row.level + '级', 'config ' + row.id)
    const { x, y } = b.localBase
    numbers([b.base.x, b.base.y], [480 + s.stageX + x * s.zoom, height / 2 - s.stageY - y * s.zoom], b.tile + ' base')
    assert.ok(b.base.roundTripDrift <= 0.5)
    return [row.id, row.configId, row.gridX, row.gridY, row.level, b.tile, x, y, b.art]
  })
  assert.ok(s.identity.cityUuid && s.identity.cardUuid && Number.isFinite(s.identity.documentTimeOrigin))
  if (initial) {
    assert.deepEqual(s.identity, initial.identity, 'unexpected city rebuild')
    assert.deepEqual(configuration, initial.configuration, 'grid, sprite or placement drift')
  }
  return configuration
}

function wingPoint(s, side) {
  const hud = hudBoxes(s)
  const x = side === 'West' ? 96 : 864
  for (const y of [Math.round(s.height * 0.42), 150, 160, 140, 180, 200]) {
    if (hud.every(box => !inside(box, x, y, 5))) return { x, y }
  }
  throw Error('no HUD-free wing point for ' + side)
}

// Avoid touch-start building selection: its detail bar has a separate, intentional camera limit.
function dragOrigin(s, dx, dy) {
  const obstacles = hudBoxes(s)
  for (const b of s.buildings) {
    obstacles.push({ ...b.base, width: 124, height: 80 }, b.iconBox, ...b.towers.map(t => t.box))
    if (b.caption?.active) obstacles.push(b.caption.hitBox, b.frame, b.nameBox, b.levelBox)
  }
  for (const x of [180, 780, 155, 805, 130, 830, 210, 750, 96, 864, 60, 900, 270, 690, 480]) {
    if (x + dx < 8 || x + dx > s.width - 8) continue
    for (let y = 84; y < s.height - 80; y += 8) {
      if (y + dy < 8 || y + dy > s.height - 8) continue
      if (obstacles.every(box => !inside(box, x, y, 7))) return { x, y }
    }
  }
  throw Error('no unobstructed drag start for ' + [dx, dy])
}

function engineHit({ x, y }) {
  const cc = window.cc
  const stage = cc.director.getScene().getComponentInChildren('CityPanelView').stage
  const canvas = document.querySelector('canvas').getBoundingClientRect()
  const px = (x - canvas.left) * window.devicePixelRatio
  const py = (canvas.bottom - y) * window.devicePixelRatio
  const hit = node => node.getComponent('cc.UITransform').hitTest(new cc.Vec2(px, py), 0)
  return { x, y, px, py, stage: hit(stage), reference: hit(stage.getChildByName('CityReferenceScene')) }
}

function cornerPlan(s, xSign, ySign) {
  const [mx, my] = limits(s, s.zoom)
  assert.ok(mx > 0 && my > 0 && near(s.zoom, 1.2))
  const x = xSign * mx, y = ySign * my
  const dx = Math.round(x - s.stageX), dy = Math.round(s.stageY - y)
  assert.ok(dx || dy)
  const gestures = []
  const count = Math.ceil(Math.max(Math.abs(dx) / 200, Math.abs(dy) / (s.height / 3)))
  let sx = s.stageX, sy = s.stageY
  for (let i = 1; i <= count; i++) {
    // Overshoot the edge so a missing clamp cannot pass just by matching the pointer distance.
    const delta = distance => Math.round(distance * i / count) - Math.round(distance * (i - 1) / count)
      + (i === count ? Math.sign(distance) * 16 : 0)
    const moveX = delta(dx), moveY = delta(dy)
    sx = clamp(sx + moveX, mx)
    sy = clamp(sy - moveY, my)
    gestures.push({ dx: moveX, dy: moveY, expected: [s.zoom, sx, sy] })
  }
  numbers(gestures.at(-1).expected, [s.zoom, x, y], 'planned corner')
  return gestures
}

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))

async function collect(page, runtime, fixture, data, out, height) {
  const viewport = { width: 960, height }
  const row = { viewport, shots: [], actions: [] }
  data.viewports.push(row)
  await page.setViewportSize(viewport)
  await runtime.openCity()
  const mainId = fixture.city.buildings.find(b => b.configId === 'main_city').id
  const initial = [height === 360 ? 0.6 : 0.95, 0, { 360: 12, 540: 13, 600: 0 }[height]]
  numbers([runtime.expectedDefaultZoom({ height, referenceStage: true }), runtime.zoomMin, runtime.zoomStep],
    [initial[0], 0.6, 0.3], 'zoom settings')
  let s
  async function snap(phase, camera, selected = null, adjusted = true) {
    const screenshot = '960x' + height + '-' + phase + '.png'
    const target = path.join(out, screenshot)
    const shot = { phase, screenshot, expected: { height, camera, selected, adjusted } }
    row.shots.push(shot)
    await settle(page)
    const png = await runtime.captureScreenshot({ path: target })
    shot.sha256 = sha(png)
    assert.equal(fileHash(target), shot.sha256)
    const observation = runtime.nameplateOverlapEvidence.at(-1)
    assert.equal(observation.screenshot, screenshot)
    s = observation.snapshot
    const nodes = (await page.evaluate(backgroundNodes)).filter(n => leaf(n) === 'CityStage' || isLayer(n))
    Object.assign(shot, { zoom: s.zoom, stageX: s.stageX, stageY: s.stageY, viewAdjusted: s.viewAdjusted,
      width: s.width, height: s.height, terrainWidth: s.terrainWidth, terrainHeight: s.terrainHeight,
      selection: s.selectionState, identity: s.identity, buildOptions: s.buildState?.optionIds,
      hud: hudBoxes(s), background: nodes, keep: s.keepScreenBox, bases: s.buildings.map(b => [b.tile, b.base.x, b.base.y]) })
    shot.configuration = verifyFrame(s, fixture, shot.expected, phase === 'initial' ? null : row.shots[0])
    shot.coverage = coverage(s, nodes)
    shot.backingSamples = backing(png, s)
    assert.equal(runtime.errors.length + data.audit.blocked.length, 0, 'page/transport errors')
  }
  async function click(opts) {
    const action = { type: 'click', opts, before: frame(s) }
    row.actions.push(action)
    const result = await runtime.clickNodeViaCocos(page, opts)
    action.point = result
    assert.ok(result.clicked && result.verified && (!opts.name || result.node === opts.name), 'click ' + JSON.stringify(opts))
  }
  const button = name => click({ name, within: 'city' })
  await snap('initial', initial, null, false)
  if (height !== 360) {
    await button('ZoomOutButton')
    await snap('zoom-065', [0.65, 0, 0])
  }
  await button('ZoomOutButton')
  const minimum = [0.6, 0, height === 360 ? 12 : 0]
  await snap('minimum', minimum)
  for (const side of ['West', 'East']) {
    await click({ labelPrefix: '主城', within: 'CityNameplates' })
    await snap('select-' + side, minimum, mainId)
    const point = await page.evaluate(engineHit, wingPoint(s, side))
    row.actions.push({ type: 'wing-click', side, point, before: frame(s) })
    assert.ok(point.stage && !point.reference, 'wing must hit the stage outside the reference')
    const wing = row.shots.at(-1).background.find(n => leaf(n).startsWith('CityLandscape' + side) && drawn(n)
      && n.css.left < point.x && point.x < n.css.right && n.css.top < point.y && point.y < n.css.bottom)
    assert.ok(wing, 'wing click misses drawn sprite')
    await page.mouse.click(point.x, point.y)
    await snap('dismiss-' + side, minimum)
  }
  await button('ZoomInButton')
  await snap('zoom-090', [0.9, 0, height === 360 ? 18 : 0])
  await button('ZoomInButton')
  await snap('pan-start', [1.2, 0, height === 360 ? 24 : 0])
  for (const [corner, xSign, ySign] of corners) {
    const gestures = cornerPlan(s, xSign, ySign)
    for (const [i, gesture] of gestures.entries()) {
      const from = await page.evaluate(engineHit, dragOrigin(s, gesture.dx, gesture.dy))
      const to = { x: from.x + gesture.dx, y: from.y + gesture.dy }
      const action = { type: 'drag', corner, from, to, before: frame(s), ...gesture }
      row.actions.push(action)
      assert.ok(from.stage && from.reference, 'drag must start on reference terrain')
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      try { await page.mouse.move(to.x, to.y, { steps: 10 }) } finally { await page.mouse.up() }
      if (i + 1 === gestures.length) await snap(corner, gesture.expected)
      else {
        await settle(page)
        s = await runtime.readView()
        verifyFrame(s, fixture, { height, camera: gesture.expected, selected: null, adjusted: true }, row.shots[0])
      }
      action.after = frame(s)
    }
  }
  await button('ReturnMainCityButton')
  await snap('returned-main', initial, mainId, false)
  assert.equal(row.shots.length, height === 360 ? 13 : 14)
  console.log('[corners]', fixture.layout, height, row.shots.length, 'captures, NW NE SE SW and return main')
}

async function run(layout, webPath, outPath) {
  assert.ok(path.isAbsolute(outPath), 'output must be an absolute path')
  const fixture = fixtureFor(layout)
  const { web, out, http, ws, audit } = setup(fixture, webPath, outPath)
  const { chromium } = await load('node_modules/playwright/index.mjs')
  const files = { ...pins, ...inputs }
  const data = { scope: 'LOCAL_FIXTURE_LANDSCAPE_CORNERS', status: 'FAILED', visualReview: 'PENDING', layout,
    inputs: { files, fixture: hashes[layout], web }, audit, viewports: [], cleanup: false }
  mkdirSync(out)
  let browser, context, page
  try {
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
    context = await browser.newContext({ viewport: { width: 960, height: 360 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
    await context.route(() => true, http)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), fixture.deviceId)
    page = await context.newPage()
    const runtime = await bindPage(page, fixture, observeNameplateIntersections)
    data.errors = runtime.errors
    data.modalExitEvidence = runtime.modalExitEvidence
    for (const height of heights) await collect(page, runtime, fixture, data, out, height)
    assert.ok(audit.binds && audit.sockets && audit.httpRewrites && audit.wsRewrites)
    for (const key of ['GET /city/list', 'POST /player/init']) assert.ok(audit.api[key] >= heights.length, key)
    assert.equal(data.modalExitEvidence.length, heights.length)
    for (const modal of data.modalExitEvidence) {
      assert.ok(modal.beforeVisible === fixture.popup && modal.afterVisible === false
        && (!fixture.popup || (modal.point?.clicked && modal.point.verified)))
    }
    for (const [file, hash] of Object.entries(files)) assert.equal(fileHash(file), hash, 'changed input: ' + file)
    for (const [file, hash] of Object.entries(audit.files)) assert.equal(fileHash(path.join(web, file)), hash, 'bundle drift: ' + file)
    const shots = data.viewports.flatMap(v => v.shots)
    data.screenshots = Object.fromEntries(shots.map(s => [s.screenshot, s.sha256]))
    assert.equal(Object.keys(data.screenshots).length, 41)
    for (const [name, hash] of Object.entries(data.screenshots)) assert.equal(fileHash(path.join(out, name)), hash)
    data.status = 'FIXTURE_PASS'
  } catch (error) {
    data.error = { message: error.message, stack: error.stack }
    if (page && !page.isClosed()) {
      try {
        data.failurePng = sha(await page.screenshot({ path: path.join(out, 'failed.png'), timeout: 3000 }))
      } catch (shotError) { data.failurePngError = shotError.message }
    }
    throw error
  } finally {
    try {
      try { await context?.close() } finally { await browser?.close() }
      data.cleanup = !browser?.isConnected()
    } finally {
      if (audit.blocked.length || data.errors?.length || !data.cleanup) data.status = 'FAILED'
      writeFileSync(path.join(out, 'landscape-corners-audit.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    }
  }
  assert.equal(data.status, 'FIXTURE_PASS')
  console.log('[corners]', layout, data.status, '41 captures, visual review pending')
}

async function selfTest(layout) {
  const fixture = fixtureFor(layout)
  const stop = Error('mock navigation')
  const page = { on() {}, goto(url) { assert.equal(url, origin + '/?panel=city'); throw stop },
    evaluate: () => ({ buildings: fixture.city.buildings }), screenshot: options => options.path }
  const runtime = await bindPage(page, fixture, observeNameplateIntersections)
  await assert.rejects(runtime.openCity(), error => error === stop)
  await runtime.captureScreenshot({ path: 'mock.png' })
  assert.equal(runtime.nameplateOverlapEvidence[0].snapshot.buildings.length, fixture.city.buildings.length)
  const { http, ws, audit } = makeRoutes(fixture, () => Buffer.from('http://localhost:8080 ws://localhost:8080/ws'))
  const request = (url, method = 'GET') => http({ request: () => ({ url: () => url, method: () => method }),
    fulfill: result => result, abort: () => 'BLOCK' })
  assert.equal((await request(origin + '/city/list')).json.data, fixture.city)
  assert.ok((await request(origin + '/application.js')).body.includes(origin))
  assert.equal(await request(origin + '/city/upgrade', 'POST'), 'BLOCK')
  assert.equal(await request('https://outside.invalid/'), 'BLOCK')
  assert.equal(await ws({ url: () => 'ws://outside.invalid/ws', close: () => 'BLOCK' }), 'BLOCK')
  assert.equal(audit.blocked.length, 3)
  const archive = path.join(path.dirname(legacy), layout)
  const receipt = JSON.parse(readFileSync(path.join(archive, 'landscape-fixture-audit.json')))
  let images = 0, gestures = 0
  for (const height of heights) {
    const row = receipt.viewports.find(r => r.viewport.height === height && r.viewport.width === 960)
    for (const s of row.shots) {
      const png = readFileSync(path.join(archive, s.screenshot))
      assert.equal(sha(png), s.sha256)
      backing(png, s)
      images++
      // The 2812 archive predates widened hit areas. First prove the old failure, then
      // simulate only the hit box correction. Leave every sprite and PNG unchanged.
      assert.throws(() => coverage(s, s.background), /hit area/)
      const stage = s.background.find(n => leaf(n) === 'CityStage')
      stage.css = { left: 0, right: s.width, top: 0, bottom: s.height }
      coverage(s, s.background)
      assert.throws(() => coverage(s, s.background.filter(n => !leaf(n).startsWith('CityLandscapeWest'))), /West sprite/)
      const east = s.background.find(n => leaf(n) === 'CityLandscapeEast')
      east.css.right = 951
      assert.throws(() => coverage(s, s.background), /uncovered terrain/)
      if (s.phase === 'minimum') {
        assert.equal(wingPoint(s, 'West').x, 96)
        assert.equal(wingPoint(s, 'East').x, 864)
        const image = PNG.sync.read(png)
        for (let y = 148; y < 156; y++) for (let x = 0; x < 8; x++) image.data.set([22, 18, 16, 255], (y * 960 + x) * 4)
        assert.throws(() => backing(PNG.sync.write(image), s), /backing exposure/)
      }
    }
    const s = { ...row.shots[0], found: true, referenceStage: true, stageScaleY: 1.2, zoom: 1.2,
      stageX: 0, stageY: height === 360 ? 24 : 0, viewAdjusted: true, keepDrawable: true, tileCount: 36,
      buildState: { pickerActive: false, optionIds: [...fixture.city.buildOptions].map(o => o.configId) },
      expectedBuildings: [...fixture.city.buildings].map((b, i) => ({ ...b, tile: 'Grid-' + i, level: b.level + '级' })) }
    s.buildings = s.expectedBuildings.map(b => ({ ...b, towers: [], localBase: { x: b.gridX * 20, y: b.gridY * 20 } }))
    const project = () => {
      for (const b of s.buildings) b.base = { x: 480 + s.stageX + s.zoom * b.localBase.x,
        y: height / 2 - s.stageY - s.zoom * b.localBase.y, roundTripDrift: 0 }
    }
    project()
    const expect = { camera: frame(s), height, selected: null, adjusted: true }
    const initial = { identity: s.identity, configuration: verifyFrame(s, fixture, expect) }
    for (const [corner, xSign, ySign] of corners) {
      for (const g of cornerPlan(s, xSign, ySign)) {
        const p = dragOrigin(s, g.dx, g.dy)
        assert.ok(p.x + g.dx >= 0 && p.x + g.dx < s.width && p.y + g.dy >= 0 && p.y + g.dy < height)
        ;[s.zoom, s.stageX, s.stageY] = g.expected
        project()
        verifyFrame(s, fixture, { ...expect, camera: g.expected }, initial)
        gestures++
      }
      numbers(frame(s), [1.2, xSign * 96, ySign * ({ 360: 204, 540: 114, 600: 84 }[height])], corner)
    }
    expect.camera = frame(s)
    for (const mutate of [v => v.stageX++, v => v.buildings[0].base.x++, v => v.expectedBuildings[0].gridX++,
      v => v.buildings[0].configId = 'wall', v => v.selectionState.selectedId = 'other', v => v.buildState.optionIds.push('extra')]) {
      const v = structuredClone(s)
      mutate(v)
      assert.throws(() => verifyFrame(v, fixture, expect, initial))
    }
  }
  assert.equal(images, 11)
  console.log('[corners self-test]', layout, images, 'archived images,', gestures, 'simulated drags, 12 corners, 57 negative controls')
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--self-test') {
  for (const layout of ['north', 'partial']) await selfTest(layout)
} else {
  assert.equal(args.length, 3, 'expected north|partial <web-mobile> <absolute-new-dir>')
  await run(...args)
}
