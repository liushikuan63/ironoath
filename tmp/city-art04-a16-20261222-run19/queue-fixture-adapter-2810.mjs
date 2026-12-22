/**
 * #2810. Run from the release checkout under Node 20.
 *   node queue-fixture-adapter-2810.mjs --self-test tools/lib/city-queue-runtime-evidence.mjs
 *   node queue-fixture-adapter-2810.mjs north|partial|overflow <web-mobile> <fresh-dir> tools/lib/city-queue-runtime-evidence.mjs
 * The browser calls the integrated queue matrix. Its requests terminate in the #2809 fixture.
 */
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
const scope = 'LOCAL_FIXTURE_QUEUE'
const boundary = 'Browser input and AppRoot.refresh use the local web-mobile build. HTTP and WS terminate in memory using fixed test data. Guide hiding follows openCity. No live backend, real account, native input or screenshot review. NO_OVERFLOW means wheel input was not exercised.'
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
const { fixtureFor, makeRoutes, setup, origin, socketUrl, localPath, hashes } = bindTransport()

// Preserve the integrated offline-report, guide handling and screenshot observations.
// Exclude the account bootstrap, HUD operations and independent zoom scenarios.
function pageProgram(file) {
  const part = sections(readFileSync(file))
  const source = [
    part('const KEEP_NAME = ', 'if (!existsSync('),
    part('const errors = []', '\nawait openCity()\n'),
    part('const readView = (options = {})', 'const tapNode = async (name)'),
    '({ errors, openCity, modalExitEvidence, captureScreenshot, nameplateOverlapEvidence })',
  ].join('\n;\n')
  assert.doesNotMatch(source, /\b(?:import|require|fetch|startPreviewServer|writeFileSync|runCityHudEdgeMatrix)\s*\(|process\.|\.request\.|\.route\(/)
  const program = new Script(source, { filename: file })
  return (page, helpers) => program.runInNewContext({ page, path, URL, preview: { origin },
    hideGuideOverlay: helpers.hideGuideOverlay, clickNodeViaCocos: helpers.clickNodeViaCocos,
    observeNameplateIntersections: helpers.observeNameplateIntersections,
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}

async function dependencies(file) {
  const matrix = realpathSync(localPath(file))
  assert.equal(path.basename(matrix), 'city-queue-runtime-evidence.mjs')
  const lib = path.dirname(matrix)
  const hud = path.join(lib, 'city-hud-edge-evidence.mjs')
  const guide = path.join(lib, 'guide-overlay.mjs')
  const clicks = path.join(lib, 'cocos-click.mjs')
  const zoom = path.resolve(lib, '../verify-city-zoom-runtime.mjs')
  const files = [adapter, transport, matrix, hud, guide, clicks, zoom]
  const inputs = Object.fromEntries(files.map(source => [source, fileHash(source)]))
  const [{ runCityQueueMatrix }, { HUD_EDGE_VIEWPORTS, observeNameplateIntersections },
    { hideGuideOverlay }, { resolveCocosClickPoint, clickNodeViaCocos }] = await Promise.all([matrix, hud, guide, clicks].map(load))
  for (const fn of [runCityQueueMatrix, observeNameplateIntersections, hideGuideOverlay, resolveCocosClickPoint, clickNodeViaCocos]) {
    assert.equal(typeof fn, 'function', 'missing integrated helper')
  }
  assert.ok(HUD_EDGE_VIEWPORTS.length > 0 && new Set(HUD_EDGE_VIEWPORTS.map(([label]) => label)).size === HUD_EDGE_VIEWPORTS.length)
  for (const [label, width, height] of HUD_EDGE_VIEWPORTS) {
    assert.ok(/^[a-z0-9-]+$/i.test(label) && [width, height].every(n => Number.isInteger(n) && n > 0))
  }
  return { inputs, bindPage: pageProgram(zoom), runCityQueueMatrix, viewports: [...HUD_EDGE_VIEWPORTS, ['short-360', 960, 360], ['mid-540', 960, 540]],
    hideGuideOverlay, observeNameplateIntersections, resolveCocosClickPoint, clickNodeViaCocos }
}

function checkMatrix(matrix, fixture, viewports) {
  assert.equal(matrix.status, 'PASS', matrix.error?.message ?? 'queue matrix failed')
  assert.equal(matrix.playerId, fixture.init.playerId)
  assert.ok(matrix.cleanup?.found === false && matrix.cleanup.modalCount === 0, 'queue cleanup missing')
  assert.equal(matrix.viewports.length, viewports.length, 'missing viewport')
  for (const [index, [label, width, height]] of viewports.entries()) {
    const row = matrix.viewports[index]
    assert.equal(row.label, label)
    assert.deepEqual(row.viewport, { width, height })
    assert.equal(row.status, 'PASS')
    assert.ok(row.checks.length && row.checks.every(check => check.ok === true), 'missing or failed queue checks')
    assert.ok(row.openPoint?.clicked && row.scrimInput?.delivered && row.navInput?.delivered
      && row.closePoint?.clicked && row.returnInput?.clicked, 'missing queue input')
    const { response, invocation } = row.refresh
    assert.ok(response.path === '/city/list' && response.method === 'GET' && response.httpStatus === 200
      && response.playerId === fixture.init.playerId && response.envelope.code === 0
      && response.envelope.traceId === 'zoom-fixture-' + fixture.layout
      && invocation.completed && invocation.cityResponseReplaced, 'wrong refresh source')
    assert.equal(sha(JSON.stringify(response.envelope.data)), sha(JSON.stringify(fixture.city)), 'wrong city payload')
    if (row.opened.scroll.maxY > 1) {
      assert.ok(row.scroll.status === 'PASS' && row.scroll.down.reached && row.scroll.up.reached, 'missing scroll bounds')
    } else assert.equal(row.scroll.status, 'NO_OVERFLOW', 'incorrect scroll coverage')
  }
}

function verify(data, fixture, helpers, out) {
  const { audit, queueDetailsEvidence: matrix, modalExitEvidence, nameplateOverlapEvidence } = data
  const count = helpers.viewports.length
  checkMatrix(matrix, fixture, helpers.viewports)
  assert.ok(!data.errors.length && !audit.blocked.length, 'page errors or blocked traffic')
  assert.ok(audit.binds && audit.sockets && audit.httpRewrites && audit.wsRewrites, 'missing fixture transport')
  assert.ok(audit.api['POST /player/init'] >= count && audit.api['GET /city/list'] >= 2 * count, 'incomplete fixture requests')
  assert.equal(data.failedCriteria.length, 0)
  assert.equal(data.passes, matrix.viewports.reduce((sum, row) => sum + row.checks.length, 0))
  assert.equal(modalExitEvidence.length, count)
  for (const [index, row] of matrix.viewports.entries()) {
    const modal = modalExitEvidence[index]
    const overflow = fixture.layout === 'overflow'
    for (const state of [row.opened, row.afterRefresh]) {
      assert.equal(state.expected.unplacedCount, overflow ? 1 : 0)
      assert.equal(state.rows.filter(line => line.active).length, overflow ? 5 : 3)
      assert.equal(state.rows[4].active, overflow)
    }
    if (overflow && row.label === 'short-360') assert.equal(row.scroll.status, 'PASS', 'missing real wheel case')
    assert.ok(modal.beforeVisible === fixture.popup && modal.dismissOfflineReport && modal.afterVisible === false
      && (!fixture.popup || (modal.point?.clicked && modal.point.verified)), 'offline exit differs from fixture')
    const shots = [['header', row.headerScreenshot], ['open', row.screenshot]]
    if (row.scroll.status === 'PASS') shots.push(['bottom', row.scroll.screenshot])
    for (const [kind, file] of shots) {
      const name = 'city-queue-' + row.label + '-' + kind + '.png'
      assert.equal(file, path.join(out, name))
      const photo = readFileSync(file)
      assert.equal(photo.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
      assert.equal(photo.readUInt32BE(16), row.viewport.width)
      assert.equal(photo.readUInt32BE(20), row.viewport.height)
      data.screenshots[name] = sha(photo)
      const observation = nameplateOverlapEvidence.find(item => item.screenshot === name)
      const buildings = observation.snapshot.expectedBuildings
      assert.equal(buildings.length, fixture.city.buildings.length)
      for (const b of fixture.city.buildings) {
        assert.ok(buildings.some(item => item.id === b.id && item.configId === b.configId
          && item.gridX === b.gridX && item.gridY === b.gridY && item.level === b.level + '级'), 'wrong rendered fixture')
      }
    }
  }
  assert.equal(nameplateOverlapEvidence.length, Object.keys(data.screenshots).length)
  for (const [file, hash] of Object.entries(helpers.inputs)) assert.equal(fileHash(file), hash, 'input changed: ' + file)
}

function queueFixture(layout) {
  if (layout !== 'overflow') return fixtureFor(layout)
  // A separate in-memory case exercises both optional rows, including an out-of-grid save.
  const fixture = fixtureFor('partial')
  fixture.layout = layout
  const farm = fixture.city.buildings.find(b => b.configId === 'farm')
  const warehouse = fixture.city.buildings.find(b => b.configId === 'warehouse')
  warehouse.gridX = fixture.city.gridSize
  Object.assign(farm, { status: 'UPGRADING', startedAt: fixture.now - 61000,
    finishAt: fixture.now - 1000, totalSeconds: 60, remainingSeconds: 0, progress: 10000 })
  fixture.city.queues.used = 1
  return fixture
}

async function run(layout, webPath, outPath, helpers) {
  const fixture = queueFixture(layout)
  const { web, out, http, ws, audit } = setup(fixture, webPath, outPath)
  const { chromium } = await load(path.resolve('node_modules/playwright/index.mjs'))
  const data = { scope, boundary, layout, status: 'FAILED', inputs: { ...helpers.inputs, fixture: hashes[layout] ?? hashes.partial, responseSha256: sha(JSON.stringify(fixture.city)), web },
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
    await context.route(() => true, http)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), fixture.deviceId)
    const page = await context.newPage()
    const { openCity, captureScreenshot, ...observations } = helpers.bindPage(page, helpers)
    Object.assign(data, observations)
    const { runCityQueueMatrix, resolveCocosClickPoint, clickNodeViaCocos } = helpers
    const matrix = await runCityQueueMatrix({ page, openCity, report, captureScreenshot, out,
      resolveCocosClickPoint, clickNodeViaCocos, playerId: fixture.init.playerId })
    // Override the live-account description in this local copy of the result.
    data.queueDetailsEvidence = { ...matrix, scope, boundary }
    verify(data, fixture, helpers, out)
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
      writeFileSync(path.join(out, 'queue-fixture-audit.json'), JSON.stringify(data, null, 2), { flag: 'wx' })
    }
  }
  assert.equal(data.status, 'FIXTURE_PASS')
  console.log('[queue-fixture]', layout, data.status, data.passes, 'checks', data.queueDetailsEvidence.viewports.map(row => row.scroll.status))
}

async function selfTest(helpers) {
  for (const layout of ['north', 'partial']) {
    const fixture = fixtureFor(layout)
    const { http, ws, audit } = makeRoutes(fixture, file => {
      assert.equal(file, 'application.js')
      return Buffer.from('http://localhost:8080 ws://localhost:8080/ws')
    })
    const request = (url, method = 'GET') => http({ request: () => ({ url: () => url, method: () => method }),
      fulfill: reply => reply, abort: () => 'BLOCK' })
    assert.equal((await request(origin + '/application.js')).body, origin + ' ' + socketUrl)
    assert.equal((await request(origin + '/player/init', 'POST')).json.data.authToken, undefined)
    const envelope = (await request(origin + '/city/list')).json
    const sent = []
    let receive
    const connect = url => ws({ url: () => url, onMessage: fn => { receive = fn },
      send: msg => sent.push(JSON.parse(msg).type), close: () => 'BLOCK' })
    await connect(socketUrl)
    receive('{"type":"bind"}')
    receive('{"type":"ping"}')
    assert.deepEqual(sent, ['connected', 'pong'])
    assert.equal(audit.blocked.length, 0)
    for (const [url, method] of [['https://example.invalid/x.js'], [origin + '/city/unknown'],
      [origin + '/city/cancel', 'POST'], [origin + '/city/list', 'POST'], [origin + '/assets%2f..%2fx.js']]) {
      assert.equal(await request(url, method), 'BLOCK')
    }
    assert.equal(await connect('wss://example.invalid/ws'), 'BLOCK')
    assert.equal(receive('{"type":"write"}'), 'BLOCK')
    assert.equal(audit.blocked.length, 7)

    // Execute the integrated matrix up to its first navigation and exercise its failure and cleanup paths.
    const stop = 'mock page.goto reached'
    const page = { on() {}, viewportSize: () => ({ width: 1440, height: 900 }), async setViewportSize() {},
      async goto(url) { assert.equal(url, origin + '/?panel=city'); throw Error(stop) },
      async evaluate() { return { found: false, modalCount: 0 } } }
    const { openCity } = helpers.bindPage(page, helpers)
    const playerId = fixture.init.playerId
    const aborted = await helpers.runCityQueueMatrix({ page, playerId, out: '.', openCity, report() {}, captureScreenshot() {} })
    assert.equal(aborted.status, 'FAIL')
    assert.equal(aborted.error.message, stop)
    assert.equal(aborted.cleanup?.modalCount, 0)
    const matrix = { playerId, status: 'PASS', cleanup: aborted.cleanup,
      viewports: helpers.viewports.map(([label, width, height]) => ({ label, viewport: { width, height }, status: 'PASS',
        checks: [{ ok: true }], openPoint: { clicked: true }, scrimInput: { delivered: true }, navInput: { delivered: true },
        closePoint: { clicked: true }, returnInput: { clicked: true }, opened: { scroll: { maxY: 0 } }, scroll: { status: 'NO_OVERFLOW' },
        refresh: { response: { method: 'GET', path: '/city/list', httpStatus: 200, playerId, envelope },
          invocation: { completed: true, cityResponseReplaced: true } } })) }
    const check = value => checkMatrix(value, fixture, helpers.viewports)
    check(matrix)
    const invalid = [value => value.viewports.pop(), value => { value.cleanup.found = true },
      value => { value.viewports[0].scrimInput.delivered = false }, value => { value.viewports[0].opened.scroll.maxY = 99 },
      value => { value.viewports[0].refresh.response.playerId = 'different' },
      value => { value.viewports[0].refresh.response.envelope.data.buildings.pop() }]
    for (const mutate of invalid) {
      const sample = structuredClone(matrix)
      mutate(sample)
      assert.throws(() => check(sample), assert.AssertionError)
    }
    console.log(JSON.stringify({ layout, result: 'STATIC_AND_MOCK_PASS', viewports: helpers.viewports.length,
      transportNegativeControls: audit.blocked.length, evidenceNegativeControls: invalid.length, matrixAbortObserved: true }))
  }
}

const args = process.argv.slice(2)
if (args[0] === '--self-test' && args.length === 2) await selfTest(await dependencies(args[1]))
else if (args.length === 4 && (args[0] === 'overflow' || Object.hasOwn(hashes, args[0]))) await run(args[0], args[1], args[2], await dependencies(args[3]))
else throw Error('Usage: --self-test <matrix.mjs> | north|partial <web-mobile> <fresh-dir> <matrix.mjs>')
