/** #2811. From the checkout: node hud-fixture-2811.mjs north|partial <web-mobile> <fresh-dir> */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const adapter = fileURLToPath(import.meta.url)
const transport = path.resolve(path.dirname(adapter), '../city-art04-a16-20261222-run18/zoom-fixture-adapter-2809.mjs')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const scope = 'LOCAL_FIXTURE_HUD_EDGE'
const boundary = 'Cocos Web input in Chromium. Upgrades, pauses, resumes, cancellations and list responses are simulated in memory. Fixed clock, no costs, no live account.'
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
const { fixtureFor, setup, origin, hashes } = bindTransport()

const hud = 'tools/lib/city-hud-edge-evidence.mjs'
const zoom = 'tools/verify-city-zoom-runtime.mjs'
const view = 'client/assets/scripts/scene/CityPanelView.ts'
const wall = 'client/assets/resources/ui/generated/buildings/building-wall-v1.png.meta'
const clicks = 'tools/lib/cocos-click.mjs'
const guide = 'tools/lib/guide-overlay.mjs'
const files = [adapter, transport, hud, zoom, view, wall, clicks, guide]
const inputs = Object.fromEntries(files.map(file => [file, fileHash(file)]))

// Use the original HUD matrix, with a closed in-memory fetch implementation for its setup calls.
function bindMatrix(fixtureFetch) {
  const source = readFileSync(hud, 'utf8').replace("import path from 'node:path'", '').replaceAll('export ', '')
  const program = new Script(source + '\n;({ runCityHudEdgeMatrix, observeNameplateIntersections })', { filename: hud })
  return program.runInNewContext({ path, URL, AbortSignal, fetch: fixtureFetch },
    { contextCodeGeneration: { strings: false, wasm: false } })
}

// Read the page and run the restoration gate using the integrated probe, omitting live login.
async function bindPage(page, fixture, observeNameplateIntersections) {
  const part = sections(readFileSync(zoom))
  const source = [
    part('const KEEP_NAME = ', 'if (!existsSync('),
    part('const source = readFileSync(VIEW_SOURCE', 'const deviceId = process.env.'),
    part('const errors = []', '\nawait openCity()\n'),
    part('const readView = (options = {})', 'const tapNode = async (name)'),
    part('const near = (actual, expected, slack = ', 'const resourceControlEvidence = []'),
    '({ errors, openCity, modalExitEvidence, captureScreenshot, nameplateOverlapEvidence, readView,',
    '   defaultHudFailures, expectedDefaultZoom, clampZoom, zoomDefault: ZOOM_DEFAULT, zoomStep: ZOOM_STEP })',
  ].join('\n')
  assert.doesNotMatch(source, /\b(?:import|require|fetch|startPreviewServer|writeFileSync)\s*\(|process\.env|\.request\.|\.route\(/)
  const { hideGuideOverlay } = await load(path.resolve(guide))
  const { clickNodeViaCocos, resolveCocosClickPoint } = await load(path.resolve(clicks))
  const runtime = new Script(source, { filename: zoom }).runInNewContext({ page, path, URL, preview: { origin },
    hideGuideOverlay, clickNodeViaCocos, observeNameplateIntersections, VIEW_SOURCE: view,
    EXPECT_BUILDINGS: fixture.city.buildings.length,
    readFileSync(file, encoding) {
      assert.ok(file === view || file === wall)
      return readFileSync(file, encoding)
    },
  }, { contextCodeGeneration: { strings: false, wasm: false } })
  return { ...runtime, clickNodeViaCocos, resolveCocosClickPoint }
}

function stateMachine({ city, now, init }, audit, http) {
  const main = city.buildings.find(b => b.configId === 'main_city')
  assert.equal(main.status, 'IDLE')
  const original = { ...main }
  const duration = 1800
  const ids = new Set()
  audit.actions = []
  const envelope = data => ({ code: 0, data, serverNow: now, traceId: 'local-hud-edge', msg: '', detail: null })
  const transition = (pathname, body) => {
    assert.ok(typeof body.requestId === 'string' && body.requestId.trim() && !ids.has(body.requestId))
    ids.add(body.requestId)
    const buildingId = main.id
    const status = main.status
    audit.actions.push({ pathname, status, buildingId, requestId: body.requestId })
    if (pathname === '/city/upgrade') {
      assert.equal(body.configId, main.configId)
      assert.equal(status, 'IDLE')
      city.queues.used = 1
      Object.assign(main, { status: 'UPGRADING', progress: 0, startedAt: now, finishAt: now + duration * 1000,
        totalSeconds: duration, remainingSeconds: duration })
      return envelope({ buildingId, finishAt: main.finishAt, level: main.level + 1, cost: [], powerDelta: 0 })
    }
    assert.equal(body.buildingId, buildingId)
    if (pathname === '/city/pause') {
      assert.equal(status, 'UPGRADING')
      Object.assign(main, { status: 'PAUSED', remainingSeconds: 0 })
      return envelope({ buildingId, status: main.status, remainingSeconds: 0 })
    }
    if (pathname === '/city/resume') {
      assert.equal(status, 'PAUSED')
      Object.assign(main, { status: 'UPGRADING', remainingSeconds: duration })
      return envelope({ buildingId, status: main.status, finishAt: main.finishAt, remainingSeconds: duration })
    }
    assert.equal(pathname, '/city/cancel')
    assert.ok(status === 'UPGRADING' || status === 'PAUSED')
    city.queues.used = 0
    Object.assign(main, original)
    return envelope({ buildingId, refund: [] })
  }
  const fixtureFetch = async (url, options) => {
    assert.equal(options.headers['X-Player-Id'], init.playerId)
    const pathname = new URL(url).pathname
    assert.equal(url, origin + pathname)
    let value
    if (pathname === '/city/list') {
      assert.equal(options.method, 'GET')
      value = envelope(structuredClone(city))
    } else {
      assert.ok(['/city/upgrade', '/city/pause'].includes(pathname))
      assert.equal(options.method, 'POST')
      value = transition(pathname, JSON.parse(options.body))
    }
    return { status: 200, ok: true, json: async () => value }
  }
  const route = async handler => {
    const request = handler.request()
    const { pathname } = new URL(request.url())
    if (!['/city/resume', '/city/cancel'].includes(pathname)) return http(handler)
    try {
      assert.equal(request.url(), origin + pathname)
      assert.equal(request.method(), 'POST')
      const json = transition(pathname, request.postDataJSON())
      return handler.fulfill({ status: 200, json })
    } catch (error) {
      audit.blocked.push({ pathname, reason: error.message })
      return handler.abort('blockedbyclient')
    }
  }
  return { fixtureFetch, route }
}

function verify(data, fixture, out) {
  const { audit, matrix, errors, modalExitEvidence, nameplateOverlapEvidence } = data
  assert.equal(matrix.status, 'PASSED', matrix.error?.message ?? 'matrix failed')
  assert.ok(!errors.length && !audit.blocked.length && !data.failedCriteria.length)
  assert.ok(audit.binds && audit.sockets && audit.httpRewrites && audit.wsRewrites)
  assert.equal(matrix.viewports.map(r => r.label).join(','),
    'minimum-360,mid-540,base-1440-900,wechat-landscape-ratio,design-640,common-600')
  assert.equal(modalExitEvidence.length, 8)
  for (const modal of modalExitEvidence) {
    assert.ok(modal.beforeVisible === fixture.popup && modal.afterVisible === false
      && (!fixture.popup || (modal.point?.clicked && modal.point.verified)))
  }
  assert.deepEqual(audit.actions.map(a => a.pathname.slice(6)),
    ['upgrade', 'pause', 'resume', 'cancel', 'upgrade', 'pause', 'cancel'])
  assert.deepEqual(audit.actions.filter(a => a.pathname === '/city/cancel').map(a => a.status), ['UPGRADING', 'PAUSED'])
  assert.ok(matrix.cancel.passed && matrix.directPausedCancel.passed && matrix.viewports[0].zoomIn.passed)
  const restored = matrix.uiRestoration.snapshot
  assert.equal(restored.width, 960)
  assert.equal(restored.height, 600)
  assert.equal(restored.zoom, 0.95)
  const expected = new Map(matrix.viewports.map(row => ['city-hud-edge-' + row.label + '-paused.png', row.viewport]))
  for (const phase of ['resumed', 'real-cancelled', 'direct-paused-before-cancel', 'direct-paused-cancelled']) {
    expected.set('city-hud-edge-' + phase + '.png', { width: 960, height: 600 })
  }
  expected.set('city-hud-edge-restored-original-viewport.png', { width: 1440, height: 900 })
  for (const { screenshot, snapshot } of nameplateOverlapEvidence) {
    const size = expected.get(screenshot)
    assert.ok(size && expected.delete(screenshot), 'unexpected screenshot: ' + screenshot)
    const photo = readFileSync(path.join(out, screenshot))
    assert.equal(photo.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(photo.readUInt32BE(16), size.width)
    assert.equal(photo.readUInt32BE(20), size.height)
    data.screenshots[screenshot] = sha(photo)
    assert.equal(snapshot.expectedBuildings.length, fixture.city.buildings.length)
    for (const b of fixture.city.buildings) {
      assert.ok(snapshot.expectedBuildings.some(item => item.id === b.id && item.configId === b.configId
        && item.gridX === b.gridX && item.gridY === b.gridY && item.level === b.level + '级'))
    }
  }
  assert.equal(expected.size, 0)
  for (const [file, hash] of Object.entries(inputs)) assert.equal(fileHash(file), hash)
}

async function run(layout, webPath, outPath) {
  const fixture = fixtureFor(layout)
  // Fill once in memory so the owned-account ops branch is unreachable.
  for (const resource of Object.values(fixture.city.resources)) resource.current = resource.cap
  const { web, out, http, ws, audit } = setup(fixture, webPath, outPath)
  const { fixtureFetch, route } = stateMachine(fixture, audit, http)
  const { runCityHudEdgeMatrix, observeNameplateIntersections } = bindMatrix(fixtureFetch)
  const { chromium } = await load(path.resolve('node_modules/playwright/index.mjs'))
  const data = { scope, boundary, layout, status: 'FAILED', inputs: { ...inputs, fixture: hashes[layout], web },
    audit, screenshots: {}, passes: 0, failedCriteria: [], cleanup: false }
  const report = (label, ok, detail) => {
    if (ok) data.passes++
    else data.failedCriteria.push({ label, detail })
    console.log(ok ? 'PASS' : 'FAIL', label)
  }
  mkdirSync(out)
  let browser, context
  try {
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: 'block' })
    await context.route(() => true, route)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), fixture.deviceId)
    const page = await context.newPage()
    const helpers = await bindPage(page, fixture, observeNameplateIntersections)
    const { errors, modalExitEvidence, nameplateOverlapEvidence, ...actions } = helpers
    Object.assign(data, { errors, modalExitEvidence, nameplateOverlapEvidence })
    const result = await runCityHudEdgeMatrix({ page, backend: origin, playerId: fixture.init.playerId,
      report, out, ...actions })
    data.matrix = { ...result, scope, boundary, newUidOnly: false }
    verify(data, fixture, out)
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
      writeFileSync(path.join(out, 'hud-fixture-audit.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    }
  }
  assert.equal(data.status, 'FIXTURE_PASS')
  console.log('[hud-fixture]', layout, data.status, data.passes, 'checks', data.audit.actions.length, 'transitions')
}

await run(...process.argv.slice(2))
