/**
 * #2809 • Run from the checkout containing the integrated city zoom probe.
 *   node zoom-fixture-adapter-2809.mjs --self-test [probe.mjs]
 *   node zoom-fixture-adapter-2809.mjs north|partial <web-mobile> <new-evidence-dir>
 * No HTTP listener, backend, account creation, ops, build, or modified checkout.
 * The actual page runs only in the second mode. Every intercepted request ends here.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const adapter = fileURLToPath(import.meta.url)
const tool = 'tools/verify-city-zoom-runtime.mjs'
const viewFile = 'client/assets/scripts/scene/CityPanelView.ts'
const wallMeta = 'client/assets/resources/ui/generated/buildings/building-wall-v1.png.meta'
const helpers = ['guide-overlay', 'cocos-click', 'city-hud-edge-evidence']
const origin = 'http://127.0.0.1:27809'
const socketUrl = 'ws://127.0.0.1:27809/ws'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hashes = {
  north: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
  partial: 'eb6f87e4dbd5b549bbe5d66356e51d431621f7e2d06d7c5e75aa76fdf45a5bb5',
}

function fixtureFor(layout) {
  assert.ok(Object.hasOwn(hashes, layout), 'expected north or partial')
  const bytes = readFileSync('tmp/city-art02-layouts-20261215-run02/' + layout + '.actual.json')
  assert.equal(sha(bytes), hashes[layout], 'fixture bytes differ')
  const input = JSON.parse(bytes)
  assert.equal(input.profile, 'test')
  assert.equal(input.backingStore, 'in-memory repositories')
  assert.equal(input.layout, layout)
  assert.equal(input.expectedAndAssertedHttpStatus, 200)
  assert.equal(input.playerInitResponse.code, 0)
  assert.equal(input.cityListResponse.code, 0)
  const init = input.playerInitResponse.data
  delete init.authToken
  const city = input.cityListResponse.data
  const now = input.fixedClockEpochMs
  const offline = init.offlineReport
  const popup = offline?.previousLoginAt != null && Math.floor((now - offline.previousLoginAt) / 60000) >= offline.minIdleMinutes
  assert.equal(popup, layout === 'partial')
  assert.equal(city.gridSize, 6)
  assert.equal(city.buildings.length, layout === 'north' ? 15 : 8)
  assert.equal(city.buildOptions.length, layout === 'north' ? 0 : 7)
  assert.ok(city.buildings.some(b => b.configId === 'wall'))
  return { layout, now, init, city, popup, deviceId: input.deviceId }
}

// Only the observed read endpoints and four in-memory bootstrap POSTs are allowed.
// The seven empty auxiliary lists match the run16 a16-opaque136 fixture.
function responses({ now, city, init, layout }) {
  const empty = { items: [], list: [], rows: [], resources: [], reports: [], marches: [], heroes: [], equipment: [], serverNow: now }
  const traceId = 'zoom-fixture-' + layout
  const routes = new Map([
    ['POST /ops/app/version', { latest: '1.0.0', forceUpdate: false, grayEnabled: false, notice: null,
      trackPolicy: { maxBatchSize: 1000, flushSeconds: 3600 }, networkTuning: { maxRetryAttempts: 1,
        retryBaseDelayMs: 250, retryMaxDelayMs: 1000, offlineQueueMax: 32, requestTimeoutMs: 5000,
        timeSyncAlphaFixed: 2000, timeSyncJitterFactorFixed: 50000, timeSyncInitialBestRttMs: 500 }, support: null }],
    ['POST /player/init', init],
    ['POST /time/sync', { serverNow: now }],
    ['POST /ops/track/batch', body => ({ accepted: body?.events?.length ?? 0, droppedBatches: body?.droppedBatches ?? 0 })],
    ['GET /player/power', { power: init.power, currentMatchPower: init.power.matchPower,
      peakMemoryFloor: init.power.peakPower, breakdown: init.power.breakdown ?? {}, serverNow: now }],
    ['GET /city/list', city],
    ['GET /city/harvest-learning', { resources: [], collectAllUnlocked: false, requiredMainLevel: 4, unlockReason: 'fixture', serverNow: now }],
    ['GET /world/marches', { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
      peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow: now }],
    ['GET /battle/reports', { reports: [], serverNow: now }],
    ['GET /world/reports', { reports: [], serverNow: now }],
    ['GET /guide/script', { steps: [], version: traceId, nextStepIndex: null, applies: false, serverNow: now }],
    ['GET /gift/popup', { popup: false, giftId: null, offerId: null, productId: null, expiresAt: null }],
    ['GET /social/summary', { squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0,
      helpRemainingToday: 10, events: [], serverNow: now }],
    ['GET /social/reddot', { nodes: [], leafCount: 0, serverNow: now }],
    ['GET /social/helpRequests', { requests: [], pendingHelps: 0, serverNow: now }],
  ])
  for (const name of ['/army/list', '/bag/list', '/hero/list', '/quest/list', '/resource/detail', '/stage/list', '/stamina']) {
    routes.set('GET ' + name, empty)
  }
  return (key, request) => {
    if (!routes.has(key)) return null
    const value = routes.get(key)
    const data = typeof value === 'function' ? value(request.postDataJSON()) : value
    return { code: 0, msg: '', data, traceId, serverNow: now, detail: null }
  }
}

const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }

function staticReply(pathname, readStatic, audit) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1))
  assert.ok(!/[\\:\x00]/.test(relative) && !relative.split('/').some(part => ['', '.', '..'].includes(part)), 'invalid static path')
  const ext = path.extname(relative).toLowerCase()
  assert.ok(ext && !ext.endsWith(' '), 'unlisted API')
  if (relative === 'favicon.ico') return { status: 204 }
  let body = readStatic(relative)
  audit.files[relative] = sha(body)
  if (['.js', '.mjs', '.json'].includes(ext)) {
    const text = body.toString('utf8')
    audit.httpRewrites += text.split('http://localhost:8080').length - 1
    audit.wsRewrites += text.split('ws://localhost:8080/ws').length - 1
    body = text.replaceAll('http://localhost:8080', origin).replaceAll('ws://localhost:8080/ws', socketUrl)
  }
  return { status: 200, contentType: mime[ext] ?? 'application/octet-stream', body }
}

function makeRoutes(fixture, readStatic) {
  const respond = responses(fixture)
  const audit = { api: {}, files: {}, httpRewrites: 0, wsRewrites: 0, sockets: 0, binds: 0, pings: 0, blocked: [] }
  const http = async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    let reply
    try {
      assert.ok(url.origin === origin && !url.username && !url.password, 'non-fixture HTTP origin')
      const key = method + ' ' + url.pathname
      const json = respond(key, request)
      if (json) {
        audit.api[key] = (audit.api[key] ?? 0) + 1
        reply = { status: 200, json }
      } else {
        assert.equal(method, 'GET', 'unlisted method or write')
        reply = staticReply(url.pathname, readStatic, audit)
      }
    } catch (error) {
      audit.blocked.push({ method, path: url.origin === origin ? url.pathname : '<external>', reason: error.message.split('\n')[0] })
      return route.abort('blockedbyclient')
    }
    return route.fulfill(reply)
  }
  const ws = async socket => {
    const url = new URL(socket.url())
    const reject = reason => {
      audit.blocked.push({ method: 'WS', reason })
      return socket.close({ code: 1008, reason })
    }
    if (url.origin + url.pathname !== socketUrl || url.username || url.password) return reject('non-fixture socket')
    audit.sockets++
    socket.onMessage(raw => {
      let msg
      try { msg = JSON.parse(String(raw)) } catch { return reject('invalid socket message') }
      if (msg?.type === 'bind') {
        audit.binds++
        socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow: fixture.now }))
      } else if (msg?.type === 'ping') {
        audit.pings++
        socket.send(JSON.stringify({ type: 'pong', serverNow: fixture.now }))
      } else return reject('unlisted socket message')
    })
  }
  return { http, ws, audit }
}

// Compile the integrated probe's unmodified criterion bodies, not its network/bootstrap
// or later live-account writes. A changed boundary must be reviewed before use.
function extractProbe(file, popup) {
  const bytes = readFileSync(file)
  const source = bytes.toString('utf8').replaceAll('\r\n', '\n')
  function index(marker) {
    const at = source.indexOf(marker)
    assert.ok(at >= 0 && at === source.lastIndexOf(marker), 'missing or ambiguous probe anchor: ' + marker)
    return at
  }
  const section = (start, end) => {
    const a = index(start), b = index(end)
    assert.ok(a < b, 'out-of-order anchors')
    return source.slice(a, b)
  }
  const code = [
    section('const KEEP_NAME = ', 'if (!existsSync('),
    section('const source = readFileSync(VIEW_SOURCE', 'const deviceId = process.env.'),
    section('const errors = []', 'const hudEdgeEvidence = await runCityHudEdgeMatrix('),
    section(popup ? "report('同号重入至少一次" : "report('每次要求关闭的离线汇总", "writeFileSync(path.join(OUT, 'city-nameplate-follow.json')"),
  ].join('\n')
  assert.doesNotMatch(code, /\b(?:import|require|fetch|runCityQueueMatrix|runCityHudEdgeMatrix|startPreviewServer|writeFileSync)\s*\(|process\.env|\.request\.|\.route\(/)
  for (const marker of ['await openCity()', 'await verifyResourceControls(label, initial)', 'await page.mouse.wheel(',
    'await page.mouse.move(', 'buildCancelEvidence.push(', 'samePageResizeEvidence.push(', 'const expectedDefaultZoom = ']) {
    assert.ok(code.includes(marker), 'missing probe action: ' + marker)
  }
  const result = 'return { failed, initial: first, hudEvidence, resourceControlEvidence, modalExitEvidence, buildCancelEvidence, ' +
    'samePageResizeEvidence, zoomEvidence, captionEvidence, followEvidence, viewportEvidence, nameplateOverlapEvidence, errors }'
  const program = new Script('(async () => {\n"use strict"\n' + code + '\n' + result + '\n})()', { filename: 'fixture-slice-2809.mjs' })
  return { program, toolSha256: sha(bytes), sliceSha256: sha(code) }
}

function verifyCoverage(data, fixture, audit) {
  assert.ok(data && data.failed === 0, 'original zoom criteria failed')
  assert.equal(data.errors.length, 0, 'page errors')
  assert.equal(audit.blocked.length, 0, 'unexpected requests')
  assert.ok(audit.httpRewrites > 0 && audit.wsRewrites > 0, 'missing static endpoint rewrite')
  assert.ok(audit.binds > 0 && audit.sockets > 0, 'missing fixture socket bind')
  const counts = audit.api
  assert.equal(data.modalExitEvidence.length, 7)
  assert.ok(counts['POST /player/init'] >= 7 && counts['GET /city/list'] >= 7, 'incomplete bootstrap requests')
  assert.ok(data.modalExitEvidence.every(item => item.beforeVisible === fixture.popup), 'modal did not match fixture')
  assert.ok(data.viewportEvidence.some(item => item.label === 'web-844-narrow-guard' && item.guard?.present))
  const phases = ['default', 'short-360', 'mid-540', 'wechat-landscape-ratio', 'design-640', 'common-600']
  for (const phase of phases) {
    if (phase !== 'default') {
      const rows = data.viewportEvidence.filter(item => item.label === phase)
      assert.ok(rows.some(item => item.initial) && rows.some(item => item.afterInput && item.dragDistance > 20),
        'missing initial or post-drag snapshot for ' + phase)
    }
    const entry = data.resourceControlEvidence.find(item => item.phase === phase)
    assert.ok(entry?.initial && entry.hidden && entry.refreshed && entry.restored, 'missing resource actions for ' + phase)
    const buildings = entry.initial.expectedBuildings
    assert.equal(buildings.length, fixture.city.buildings.length)
    for (const expected of fixture.city.buildings) {
      assert.ok(buildings.some(b => b.id === expected.id && b.configId === expected.configId && b.gridX === expected.gridX &&
        b.gridY === expected.gridY && b.name === expected.name && b.level === expected.level + '级'), 'production building differs from fixture')
    }
  }
  assert.ok(data.zoomEvidence.length && data.followEvidence.length && data.nameplateOverlapEvidence.length)
  assert.equal(data.samePageResizeEvidence.length, 1)
  assert.equal(data.buildCancelEvidence.length, 1)
  const build = data.buildCancelEvidence[0]
  if (fixture.layout === 'partial') {
    assert.ok(build.cancelPoint?.verified && build.cancelPoint.clicked && build.picker?.buildState?.pickerActive)
    assert.equal(build.choosing.buildState.optionIds.length, fixture.city.buildOptions.length)
  } else assert.ok(build.notExecuted, 'north should have no vacant building type')
}

function localPath(file) {
  const full = path.resolve(file)
  assert.ok(!/^[\\/]{2}/.test(full), 'expected a local path')
  return full
}

async function run(layout, webPath, outPath) {
  const fixture = fixtureFor(layout)
  const { program, toolSha256, sliceSha256 } = extractProbe(tool, fixture.popup)
  const web = realpathSync(localPath(webPath))
  const out = localPath(outPath)
  assert.ok(existsSync(path.join(web, 'index.html')) && existsSync(path.join(web, 'application.js')), 'incomplete web root')
  assert.ok(!existsSync(out), 'use a fresh output directory')
  const readStatic = relative => {
    const target = realpathSync(path.resolve(web, relative))
    const rel = path.relative(web, target)
    assert.ok(rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel), 'static path escapes web root')
    return readFileSync(target)
  }
  const { http, ws, audit } = makeRoutes(fixture, readStatic)
  const sourceFiles = [viewFile, wallMeta, ...helpers.map(key => 'tools/lib/' + key + '.mjs')]
  const inputs = Object.fromEntries(sourceFiles.map(file => [file, sha(readFileSync(file))]))
  const load = file => import(pathToFileURL(path.resolve(file)).href)
  const [{ chromium }, guide, clicks, hud] = await Promise.all([
    load('node_modules/playwright/index.mjs'), ...helpers.map(key => load('tools/lib/' + key + '.mjs')),
  ])
  const skipped = ['runCityHudEdgeMatrix (live ops and cancellation)', 'runCityQueueMatrix (live queue)']
  if (!fixture.popup) skipped.push('offline dismissal and ChoiceCancel (north has neither popup nor build options)')
  const evidence = { scope: 'LOCAL_FIXTURE_CAMERA_AND_RESOURCES', status: 'FAILED', layout, skipped,
    inputs: { adapter: sha(readFileSync(adapter)), toolSha256, sliceSha256, fixture: hashes[layout], web, ...inputs },
    audit, failedCriteria: [], passes: 0, cleanup: false }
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
    const record = line => {
      if (line.startsWith('PASS ')) evidence.passes++
      if (line.startsWith('FAIL ')) evidence.failedCriteria.push(line)
      if (!line.includes('设备号=')) console.log(line)
    }
    // No process.env, fetch, backend, or account client is supplied to the retained code.
    const data = await program.runInNewContext({ page, browser, preview: { origin, close: async () => {} },
      path, URL, console: { log: record, error: console.error }, process: { exit: code => { throw Error('probe prerequisite exit ' + code) } },
      VIEW_SOURCE: viewFile, OUT: out, BACKEND: origin, deviceId: fixture.deviceId, EXPECT_BUILDINGS: fixture.city.buildings.length,
      readFileSync(file, encoding) {
        assert.ok(file === viewFile || file === wallMeta)
        return readFileSync(file, encoding)
      },
      hideGuideOverlay: guide.hideGuideOverlay, clickNodeViaCocos: clicks.clickNodeViaCocos,
      resolveCocosClickPoint: clicks.resolveCocosClickPoint, observeNameplateIntersections: hud.observeNameplateIntersections,
    }, { contextCodeGeneration: { strings: false, wasm: false } })
    writeFileSync(path.join(out, 'city-nameplate-follow.fixture.json'), JSON.stringify({ scope: evidence.scope, layout, skipped, ...data }))
    assert.ok(evidence.passes > 0 && evidence.failedCriteria.length === data.failed, 'incomplete report capture')
    verifyCoverage(data, fixture, audit)
    assert.equal(sha(readFileSync(tool)), toolSha256, 'probe changed during run')
    for (const file of sourceFiles) assert.equal(sha(readFileSync(file)), inputs[file], 'input changed: ' + file)
    evidence.status = 'FIXTURE_PASS'
  } catch (error) {
    evidence.error = error.message
    throw error
  } finally {
    try {
      if (browser?.isConnected()) {
        try { await context?.close() } finally { await browser.close() }
      }
      evidence.cleanup = !browser?.isConnected()
    } finally {
      if (audit.blocked.length || !evidence.cleanup) evidence.status = 'FAILED'
      writeFileSync(path.join(out, 'zoom-fixture-audit.json'), JSON.stringify(evidence, null, 2))
    }
  }
  assert.equal(evidence.status, 'FIXTURE_PASS')
  console.log('[zoom-fixture]', layout, evidence.status, evidence.passes, 'passed. Skipped:', skipped.join(', '))
}

function testCoverage(fixture, audit) {
  const initial = { expectedBuildings: fixture.city.buildings.map(b => ({ ...b, level: b.level + '级' })) }
  const widths = ['short-360', 'mid-540', 'wechat-landscape-ratio', 'design-640', 'common-600']
  const data = { failed: 0, errors: [], modalExitEvidence: Array.from({ length: 7 }, () => ({ beforeVisible: fixture.popup })),
    viewportEvidence: [{ label: 'web-844-narrow-guard', guard: { present: true } },
      ...widths.flatMap(label => [{ label, initial }, { label, afterInput: {}, dragDistance: 21 }])],
    resourceControlEvidence: ['default', ...widths].map(phase => ({ phase, initial, hidden: {}, refreshed: {}, restored: {} })),
    zoomEvidence: [{}], followEvidence: [{}], nameplateOverlapEvidence: [{}], samePageResizeEvidence: [{}],
    buildCancelEvidence: [fixture.layout === 'north' ? { notExecuted: true } : { cancelPoint: { verified: true, clicked: true },
      picker: { buildState: { pickerActive: true } }, choosing: { buildState: { optionIds: fixture.city.buildOptions } } }],
  }
  const network = { ...audit, api: { 'GET /city/list': 7, 'POST /player/init': 7 } }
  verifyCoverage(data, fixture, network)
  assert.throws(() => verifyCoverage({ ...data, viewportEvidence: data.viewportEvidence.slice(0, -1) }, fixture, network), /post-drag/)
  assert.throws(() => verifyCoverage({ ...data, resourceControlEvidence: [] }, fixture, network), /resource actions/)
  assert.throws(() => verifyCoverage({ ...data, failed: 1 }, fixture, network), /criteria failed/)
  assert.throws(() => verifyCoverage(data, fixture, { ...network, blocked: [{}] }), /unexpected requests/)
}

async function selfTest(file) {
  for (const layout of ['north', 'partial']) {
    const fixture = fixtureFor(layout)
    const { program, toolSha256, sliceSha256 } = extractProbe(localPath(file), fixture.popup)
    // Exercise the original bootstrap up to the first navigation, with no Playwright import.
    const halt = Error('test reached mocked page.goto')
    await assert.rejects(program.runInNewContext({ VIEW_SOURCE: viewFile, EXPECT_BUILDINGS: fixture.city.buildings.length,
      readFileSync, URL, preview: { origin }, page: { on() {}, goto(url) {
        assert.equal(url, origin + '/?panel=city')
        throw halt
      } },
    }), error => error === halt)
    const { http, ws, audit } = makeRoutes(fixture, file => {
      assert.equal(file, 'application.js')
      return Buffer.from('http://localhost:8080 ws://localhost:8080/ws')
    })
    const request = (url, method = 'GET') => http({ request: () => ({ url: () => url, method: () => method,
      postDataJSON: () => ({ events: [{}, {}] }) }), fulfill: response => response, abort: () => 'BLOCK' })
    assert.equal((await request(origin + '/application.js')).body, origin + ' ' + socketUrl)
    assert.equal((await request(origin + '/city/list?x=1')).json.data, fixture.city)
    assert.equal((await request(origin + '/player/init', 'POST')).json.data.authToken, undefined)
    assert.equal((await request(origin + '/ops/track/batch', 'POST')).json.data.accepted, 2)
    const messages = []
    let receive
    const connect = url => ws({ url: () => url, onMessage: handler => { receive = handler },
      send: raw => messages.push(JSON.parse(raw).type), close: () => 'BLOCK' })
    await connect(socketUrl + '?playerId=test')
    receive('{"type":"bind"}')
    receive('{"type":"ping"}')
    assert.deepEqual(messages, ['connected', 'pong'])
    assert.equal(audit.blocked.length, 0)
    testCoverage(fixture, audit)
    for (const [url, method] of [
      ['https://example.invalid/x.js'], ['http://127.0.0.1:8080/city/list'], [origin + '/city/unknown'],
      [origin + '/city/upgrade', 'POST'], [origin + '/city/list', 'POST'], [origin + '/player/init', 'GET'],
      [origin + '/assets%2f..%2fprivate.js'], [origin + '/assets%5cprivate.js'], [origin + '/application.js', 'PUT'],
    ]) assert.equal(await request(url, method), 'BLOCK')
    for (const url of ['wss://example.invalid/ws', 'ws://127.0.0.1:8080/ws', socketUrl + '/other']) {
      assert.equal(await connect(url), 'BLOCK')
    }
    assert.equal(receive('{"type":"write"}'), 'BLOCK')
    assert.equal(receive('malformed'), 'BLOCK')
    assert.equal(audit.blocked.length, 14)
    console.log(JSON.stringify({ layout, toolSha256, sliceSha256, buildings: fixture.city.buildings.length,
      buildingOptions: fixture.city.buildOptions.length, popup: fixture.popup, negativeControls: audit.blocked.length,
      evidenceNegativeControls: 4, result: 'STATIC_AND_MOCK_PASS' }))
  }
}

const args = process.argv.slice(2)
if (args[0] === '--self-test' && args.length <= 2) {
  await selfTest(args[1] ?? path.join(path.dirname(adapter), 'zoom-runtime-2809.mjs'))
} else if (args.length === 3 && Object.hasOwn(hashes, args[0])) {
  await run(...args)
} else throw Error('Usage: --self-test [probe.mjs] | north|partial <web-mobile> <fresh-output>')
