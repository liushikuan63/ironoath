/** #2812. From checkout: node landscape-fixture-2812.mjs north|partial <web-mobile> <fresh-dir>
 *  --self-test reads only checkout sources and fixture data. Visual review uses the actual PNGs. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const adapter = fileURLToPath(import.meta.url)
const transport = path.resolve('tmp/city-art04-a16-20261222-run18/zoom-fixture-adapter-2809.mjs')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const load = file => import(pathToFileURL(file).href)

function sections(bytes) {
  const source = bytes.toString('utf8').replaceAll('\r\n', '\n')
  const locate = marker => {
    const index = source.indexOf(marker)
    assert.ok(index >= 0 && index === source.lastIndexOf(marker), 'missing or ambiguous anchor: ' + marker)
    return index
  }
  return (start, end) => {
    const first = locate(start), last = locate(end)
    assert.ok(first < last, 'reversed anchors')
    return source.slice(first, last)
  }
}

// #2809 has top-level CLI actions. Bind its pinned transport and checked local file reader only.
function bindTransport() {
  const bytes = readFileSync(transport)
  assert.equal(sha(bytes), '606b2d551dc428ef8dbe55cd31ccb052d4a2cbe8c12c564c1d9348395284ccc1', 'review changed #2809 transport')
  const part = sections(bytes)
  const declarations = [
    part('const origin = ', '// Compile the integrated probe'),
    part('function localPath(file)', 'async function run(layout, webPath, outPath)'),
    'function setup(fixture, webPath, outPath) {',
    part('const web = realpathSync(localPath(webPath))', 'const sourceFiles = '),
    'return { web, out, http, ws, audit } }',
    '({ fixtureFor, makeRoutes, setup, origin, socketUrl, localPath, hashes })',
  ].join('\n')
  return new Script(declarations, { filename: transport }).runInNewContext({
    assert, createHash, existsSync, path, readFileSync, realpathSync, URL,
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}
const { fixtureFor, setup, origin, hashes, makeRoutes } = bindTransport()

const hud = 'tools/lib/city-hud-edge-evidence.mjs'
const zoom = 'tools/verify-city-zoom-runtime.mjs'
const view = 'client/assets/scripts/scene/CityPanelView.ts'
const wall = 'client/assets/resources/ui/generated/buildings/building-wall-v1.png.meta'
const clicks = 'tools/lib/cocos-click.mjs'
const guide = 'tools/lib/guide-overlay.mjs'
const files = [adapter, transport, hud, zoom, view, wall, clicks, guide]
const inputs = Object.fromEntries(files.map(file => [file, fileHash(file)]))

// As in run20, bind only the integrated Cocos page helpers and constants.
async function bindPage(page, fixture, observeNameplateIntersections) {
  const part = sections(readFileSync(zoom))
  const source = [
    part('const KEEP_NAME = ', 'if (!existsSync('),
    part('const source = readFileSync(VIEW_SOURCE', 'const deviceId = process.env.'),
    part('const errors = []', '\nawait openCity()\n'),
    part('const readView = (options = {})', 'const tapNode = async (name)'),
    '({ errors, openCity, modalExitEvidence, captureScreenshot, nameplateOverlapEvidence, readView,',
    '   expectedDefaultZoom, clampZoom, zoomMin: ZOOM_MIN, zoomStep: ZOOM_STEP })',
  ].join('\n')
  assert.doesNotMatch(source, /\b(?:import|require|fetch|startPreviewServer|writeFileSync)\s*\(|process\.env|\.request\.|\.route\(/)
  const { hideGuideOverlay } = await load(path.resolve(guide))
  const { clickNodeViaCocos } = await load(path.resolve(clicks))
  const runtime = new Script(source, { filename: zoom }).runInNewContext({ page, path, URL, preview: { origin },
    hideGuideOverlay, clickNodeViaCocos, observeNameplateIntersections, VIEW_SOURCE: view,
    EXPECT_BUILDINGS: fixture.city.buildings.length,
    readFileSync(file, encoding) {
      assert.ok(file === view || file === wall)
      return readFileSync(file, encoding)
    },
  }, { contextCodeGeneration: { strings: false, wasm: false } })
  return { ...runtime, clickNodeViaCocos, hideGuideOverlay }
}

const viewports = [[960, 360], [960, 540], [960, 600], [960, 640], [1440, 900], [1688, 780]]
const near = (a, b, delta = 0.0001) => Math.abs(a - b) <= delta
const { observeNameplateIntersections } = await load(path.resolve(hud))

// Only include the scenery branch. UITransform extent is recorded separately from sprite drawing.
function backgroundNodes() {
  const cc = window.cc
  const scene = cc.director.getScene()
  const stage = scene.getComponentInChildren('CityPanelView').stage
  const cameras = scene.getComponentsInChildren('cc.Camera')
  const canvas = document.querySelector('canvas').getBoundingClientRect()
  const nodes = []
  function visit(node, parent) {
    if (node.name === 'CityGrid') return
    const name = parent ? parent + '/' + node.name : node.name
    const sprite = node.getComponent('cc.Sprite')
    const frame = sprite?.spriteFrame
    const box = node.getComponent('cc.UITransform')
    const camera = cameras.find(c => c.enabled && c.node.activeInHierarchy && (c.visibility & node.layer) !== 0)
    let css = null
    if (box && camera) {
      const points = [0, 1].flatMap(x => [0, 1].map(y => {
        const local = new cc.Vec3((x - box.anchorX) * box.width, (y - box.anchorY) * box.height, 0)
        return camera.worldToScreen(box.convertToWorldSpaceAR(local))
      }))
      const xs = points.map(p => canvas.left + p.x / window.devicePixelRatio)
      const ys = points.map(p => canvas.bottom - p.y / window.devicePixelRatio)
      css = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
    }
    nodes.push({ name, active: node.activeInHierarchy, index: node.getSiblingIndex(),
      x: node.position.x, y: node.position.y, scaleX: node.scale.x, scaleY: node.scale.y,
      width: box?.width, height: box?.height, css, frame: frame?.name, alpha: sprite?.color?.a,
      spriteEnabled: sprite?.enabled, graphics: node.getComponent('cc.Graphics')?.enabled,
      crop: frame?.rect ? [frame.rect.x, frame.rect.y, frame.rect.width, frame.rect.height] : null })
    for (const child of node.children) visit(child, name)
  }
  visit(stage.parent, '')
  return nodes
}

// Always exercise the minus control, even on a viewport which starts at the lower clamp.
function steps(runtime, width, height) {
  const initial = runtime.expectedDefaultZoom({ height: 960 * height / width, referenceStage: true })
  const first = runtime.clampZoom(initial - runtime.zoomStep)
  const plan = [{ phase: 'initial', expected: initial }]
  if (!near(first, runtime.zoomMin)) {
    assert.ok(near(first, 0.65) && near(runtime.clampZoom(first - runtime.zoomStep), runtime.zoomMin))
    plan.push({ phase: 'zoom-065', name: 'ZoomOutButton', expected: first })
  }
  plan.push({ phase: 'minimum', name: 'ZoomOutButton', expected: runtime.zoomMin },
    { phase: 'returned-main', name: 'ReturnMainCityButton', expected: initial })
  return plan
}

function checkSnapshot(s, fixture, step, viewport, initial) {
  assert.ok(s.found && s.referenceStage && s.reference.drawable && s.keepDrawable && s.keepScreenBox?.verified)
  assert.ok(near(s.width, 960, 0.1) && near(s.height, 960 * viewport.height / viewport.width, 0.1))
  assert.ok([s.stageX, s.stageY].every(Number.isFinite) && [s.terrainWidth, s.terrainHeight].every(n => Number.isFinite(n) && n > 0))
  assert.ok(near(s.zoom, step.expected) && near(s.stageScaleY, step.expected), step.phase + ' zoom: ' + s.zoom)
  assert.equal(s.viewAdjusted, step.name === 'ZoomOutButton', 'camera input was not applied')
  assert.ok(s.hud.returnMain?.drawable && s.hud.edgeControls.ZoomOutButton?.drawable)
  assert.equal(s.buildings.length, fixture.city.buildings.length)
  assert.equal(s.expectedBuildings.length, s.buildings.length)
  for (const row of fixture.city.buildings) {
    const b = s.expectedBuildings.find(item => item.id === row.id)
    assert.ok(b && b.configId === row.configId && b.gridX === row.gridX && b.gridY === row.gridY && b.level === row.level + '级')
    assert.ok(s.buildings.some(item => item.tile === b.tile && item.id === b.id && item.configId === b.configId))
  }
  if (step.phase === 'returned-main') {
    assert.equal(s.selectionState.selectedId, fixture.city.buildings.find(b => b.configId === 'main_city').id)
    assert.ok(near(s.stageX, initial.stageX, 1) && near(s.stageY, initial.stageY, 1), 'return changed default framing')
  }
}

async function collect(page, runtime, fixture, data, out) {
  for (const [width, height] of viewports) {
    const viewport = { width, height }
    const plan = steps(runtime, width, height)
    const row = { viewport, zoom065: plan.length === 4 ? 'reachable' : 'minus-clamps-directly-to-minimum', shots: [] }
    data.viewports.push(row)
    await page.setViewportSize(viewport)
    await runtime.openCity()
    for (const step of plan) {
      const screenshot = width + 'x' + height + '-' + step.phase + '.png'
      const shot = { ...step, screenshot }
      row.shots.push(shot)
      if (step.name) {
        await runtime.hideGuideOverlay(page, 120)
        shot.point = await runtime.clickNodeViaCocos(page, { name: step.name, within: 'city' })
        assert.ok(shot.point.clicked && shot.point.verified && shot.point.node === step.name, screenshot + ' click')
        await page.waitForTimeout(220)
      }
      const target = path.join(out, screenshot)
      const png = await runtime.captureScreenshot({ path: target })
      const observation = runtime.nameplateOverlapEvidence.at(-1)
      assert.equal(observation.screenshot, screenshot)
      const s = observation.snapshot
      shot.sha256 = sha(png)
      data.screenshots[screenshot] = shot.sha256
      Object.assign(shot, { zoom: s.zoom, width: s.width, height: s.height, stageX: s.stageX, stageY: s.stageY,
        terrainWidth: s.terrainWidth, terrainHeight: s.terrainHeight, viewAdjusted: s.viewAdjusted,
        keepPanel: s.keepPanel, keepLocal: s.keepLocal, keepScreenBox: s.keepScreenBox, selectionState: s.selectionState,
        buildingCount: s.buildings?.length, hud: s.hud, reference: s.reference, screenViewport: s.screenViewport,
        identity: s.identity, background: await page.evaluate(backgroundNodes) })
      assert.equal(fileHash(target), shot.sha256)
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.equal(png.readUInt32BE(16), width)
      assert.equal(png.readUInt32BE(20), height)
      checkSnapshot(s, fixture, step, viewport, row.shots[0])
    }
    console.log('[landscape]', fixture.layout, width + 'x' + height, row.shots.map(s => s.zoom).join(' -> '))
  }
}

function verify(data, fixture) {
  const { audit, errors, modalExitEvidence, screenshots } = data
  assert.ok(!errors.length && !audit.blocked.length, 'page errors or unexpected requests')
  assert.ok(audit.binds && audit.sockets && audit.httpRewrites && audit.wsRewrites)
  for (const key of ['GET /city/list', 'POST /player/init']) assert.ok(audit.api[key] >= viewports.length, key)
  assert.equal(modalExitEvidence.length, viewports.length)
  for (const modal of modalExitEvidence) {
    assert.ok(modal.beforeVisible === fixture.popup && modal.afterVisible === false
      && (!fixture.popup || (modal.point?.clicked && modal.point.verified)))
  }
  assert.equal(Object.keys(screenshots).length, 22)
  for (const [file, hash] of Object.entries(inputs)) assert.equal(fileHash(file), hash, 'changed input: ' + file)
}

async function run(layout, webPath, outPath) {
  const fixture = fixtureFor(layout)
  const { web, out, http, ws, audit } = setup(fixture, webPath, outPath)
  const { chromium } = await load(path.resolve('node_modules/playwright/index.mjs'))
  const data = { scope: 'LOCAL_FIXTURE_LANDSCAPE', visualReview: 'PENDING', layout, status: 'FAILED',
    inputs: { ...inputs, fixture: hashes[layout], web }, viewports: [], audit, screenshots: {}, cleanup: false }
  mkdirSync(out)
  let browser, context
  try {
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
    context = await browser.newContext({ viewport: { width: 960, height: 360 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
    await context.route(() => true, http)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), fixture.deviceId)
    const page = await context.newPage()
    const runtime = await bindPage(page, fixture, observeNameplateIntersections)
    Object.assign(data, { errors: runtime.errors, modalExitEvidence: runtime.modalExitEvidence })
    await collect(page, runtime, fixture, data, out)
    verify(data, fixture)
    data.status = 'FIXTURE_PASS'
  } catch (error) {
    data.error = { message: error.message, stack: error.stack }
    throw error
  } finally {
    try {
      try { await context?.close() } finally { await browser?.close() }
      data.cleanup = !browser?.isConnected()
    } finally {
      if (audit.blocked.length || data.errors?.length || !data.cleanup) data.status = 'FAILED'
      writeFileSync(path.join(out, 'landscape-fixture-audit.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    }
  }
  assert.equal(data.status, 'FIXTURE_PASS')
  console.log('[landscape]', layout, data.status, Object.keys(data.screenshots).length, 'captures, visual review pending')
}

async function selfTest() {
  for (const layout of ['north', 'partial']) {
    const fixture = fixtureFor(layout)
    const stop = Error('mock navigation')
    const page = { on() {}, goto(url) { assert.equal(url, origin + '/?panel=city'); throw stop },
      evaluate: () => ({ buildings: fixture.city.buildings }), screenshot: options => options.path }
    const runtime = await bindPage(page, fixture, observeNameplateIntersections)
    await assert.rejects(runtime.openCity(), error => error === stop)
    await runtime.captureScreenshot({ path: 'mock.png' })
    assert.equal(runtime.nameplateOverlapEvidence[0].buildingCount, fixture.city.buildings.length)
    const plans = viewports.map(([w, h]) => steps(runtime, w, h))
    assert.deepEqual(plans.map(plan => plan.length), [3, 4, 4, 4, 4, 3])
    assert.equal(plans.flat().filter(step => step.name === 'ZoomOutButton').length, 10)
    assert.equal(plans.flat().filter(step => step.name === 'ReturnMainCityButton').length, 6)
    const { http, ws, audit } = makeRoutes(fixture, () => Buffer.from('http://localhost:8080 ws://localhost:8080/ws'))
    const request = (url, method = 'GET') => http({ request: () => ({ url: () => url, method: () => method }),
      fulfill: reply => reply, abort: () => 'BLOCK' })
    assert.equal((await request(origin + '/city/list')).json.data, fixture.city)
    assert.ok((await request(origin + '/application.js')).body.includes(origin))
    assert.equal(await request(origin + '/city/upgrade', 'POST'), 'BLOCK')
    assert.equal(await request('https://outside.invalid/'), 'BLOCK')
    assert.equal(await ws({ url: () => 'ws://outside.invalid/ws', close: () => 'BLOCK' }), 'BLOCK')
    assert.equal(audit.blocked.length, 3)
    console.log('[landscape self-test]', layout, 'mock open/capture, 22 planned shots, 16 inputs, 3 blocked controls')
  }
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--self-test') await selfTest()
else {
  assert.equal(args.length, 3, 'expected north|partial <web-mobile> <fresh-dir>')
  await run(...args)
}
