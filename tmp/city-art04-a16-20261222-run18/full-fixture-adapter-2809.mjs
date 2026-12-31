// Run from the release checkout under Node 20. No listener, backend account or server provisioning.
// FULL_CITY_ROOT=<web-mobile> FULL_CITY_OUT=<new directory> FULL_FIXTURE_BUNDLE=<bundle.json>
// Optional FULL_FIXTURE_HEIGHTS=360,540,600,900. Default: the production probe's 1440x900.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileFunction } from 'node:vm'

const requireProject = createRequire(path.resolve('package.json'))
const ts = requireProject('typescript')
const sceneFile = 'tools/verify-city-full-city.mjs'
const clickFile = 'tools/lib/cocos-click.mjs'
const maskFile = 'tools/lib/city-occlusion.py'
const mockFile = 'tmp/city-art04-a16-20261222-run16/a16-opaque136.mjs'
const origin = 'http://127.0.0.1:2809'
const mockSocket = origin.replace('http:', 'ws:') + '/ws'
const layouts = {
  north: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
  south: '8bbffb93668003c675f0e25b57492cd5e6ee74301371b65a9274f990986ac4ae',
  mixed: '5e1ce807342632b85092ac1a1784bfac8e2f6ffe2e0201aadf684097e3560fad',
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
const scope = 'Offline Web fixture only. No live service, account provisioning, persistence, or native client.'

function loadFixture(layout) {
  const file = 'tmp/city-art02-layouts-20261215-run02/' + layout + '.actual.json'
  const bytes = readFileSync(file)
  assert.equal(sha(bytes), layouts[layout], file)
  const input = JSON.parse(bytes)
  assert.equal(input.layout, layout)
  assert.equal(input.playerInitResponse.code, 0)
  assert.equal(input.cityListResponse.code, 0)
  const { playerId, deviceId, fixedClockEpochMs: now } = input
  const city = input.cityListResponse.data
  const initData = input.playerInitResponse.data
  delete initData.authToken
  assert.equal(initData.playerId, playerId)
  assert.ok(Number.isSafeInteger(now) && deviceId && playerId)
  // Expected grids are bound to immutable source bytes, never derived from the rendered response.
  const intended = Object.fromEntries(city.buildings.map(b => [b.configId, [b.gridX, b.gridY]]))
  return { layout, deviceId, playerId, now, city, initData, intended, traceId: 'full-fixture-' + layout }
}

function parseScript(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  assert.equal(ast.parseDiagnostics.length, 0, file + ' syntax')
  return ast
}

// Compile only declarations. Importing the CLI module would run its top-level backend operations.
function sceneFactory(source) {
  const ast = parseScript(sceneFile, source)
  const required = new Set(['GRID', 'towerSpecs', 'MIN_ZOOM', 'near', 'same', 'referenceZoom',
    'buildingSources', 'cityFailures', 'readFrame', 'visibleQuad', 'matchesSource', 'towerPlaced',
    'snapshotFailures', 'verifyScene'])
  const declarations = []
  for (const node of ast.statements) {
    let name
    if (ts.isFunctionDeclaration(node)) name = node.name?.text
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      name = node.declarationList.declarations[0].name.text
    }
    if (required.delete(name)) declarations.push(node.getText(ast))
  }
  assert.equal(required.size, 0, 'Missing integrated full-city declarations: ' + [...required].join(', '))
  const body = declarations.join('\n')
  const bind = compileFunction([
    '"use strict"',
    'const { ROOT, OUT, SHOT, LAYOUT, BACKEND, built, intended, playerId, deviceId, errors, failures,',
    '  path, process, existsSync, readFileSync, writeFileSync, unlinkSync, createHash, clickNodeViaCocos, spawnSync } = deps',
    'let sources', body,
    'return { cityFailures, verifyScene, loadSources() { sources = buildingSources(); return sources } }',
  ].join('\n'), ['deps'], { filename: sceneFile })
  return { bind, declarationsSha256: sha(body) }
}

// The A16 fixture's switch handles responses only. Transport, allowlists and blocking belong here.
function mockResponder(source) {
  assert.equal(sha(source), '9f2807aacbfdef711532c7bed5a819ab911195944f22c1cb9f85df76b90cbb51', mockFile)
  const ast = parseScript(mockFile, source)
  const blocks = []
  function visit(node) {
    if (ts.isSwitchStatement(node) && node.expression.getText(ast) === 'url.pathname') blocks.push(node.getText(ast))
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.equal(blocks.length, 1)
  return compileFunction([
    '"use strict"', 'const { city, initData, now, traceId } = fixture',
    'const starter = false', 'let data', blocks[0],
    'return { code: 0, msg: "", data, traceId, serverNow: now, detail: null }',
  ].join('\n'), ['fixture', 'url', 'request', 'body', 'fallbacks'], { filename: mockFile })
}

const bundlePaths = ['application.js', 'assets/internal/config.json', 'assets/main/config.json',
  'assets/main/index.js', 'assets/resources/config.json', 'index.html']
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
}
function localFile(root, name) {
  const file = realpathSync(path.join(root, name))
  const relative = path.relative(root, file)
  assert.ok(relative && !path.isAbsolute(relative) && !relative.startsWith('..'), 'outside static root')
  return file
}
function verifyBundle(root, entries) {
  assert.deepEqual(entries.map(item => item.Path).sort(), bundlePaths)
  for (const { Path, Hash } of entries) assert.equal(fileHash(localFile(root, Path)), Hash.toLowerCase(), Path)
}
function staticResponse(root, pathname, audit) {
  if (pathname === '/favicon.ico') return { status: 204 }
  const name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1))
  assert.ok(!name.includes(':') && !name.includes('\\'), 'bad URL path')
  assert.ok(name.split('/').every(p => p && p !== '.' && p !== '..'), 'bad URL path')
  const ext = path.extname(name)
  assert.ok(ext, 'unknown API path')
  let body = readFileSync(localFile(root, name))
  if (['.js', '.mjs', '.json'].includes(ext)) {
    const text = body.toString('utf8')
    const after = text.replaceAll('http://localhost:8080', origin).replaceAll('ws://localhost:8080/ws', mockSocket)
    if (text !== after) {
      audit.rewrites++
      body = Buffer.from(after)
    }
  }
  audit.staticCount++
  return { status: 200, contentType: types[ext] ?? 'application/octet-stream', body }
}

const getPaths = new Set(['/army/list', '/bag/list', '/battle/reports', '/city/harvest-learning', '/city/list',
  '/gift/popup', '/guide/script', '/hero/list', '/player/power', '/quest/list', '/resource/detail',
  '/social/helpRequests', '/social/reddot', '/social/summary', '/stage/list', '/stamina',
  '/world/marches', '/world/reports', '/time/sync'])
const postPaths = new Set(['/ops/app/version', '/player/init', '/ops/track/batch', '/time/sync'])
function responseFor(request, fixture, respond, root, audit) {
  const url = new URL(request.url())
  assert.ok(url.origin === origin && !url.username && !url.password, 'unexpected origin')
  const method = request.method()
  const name = url.pathname
  if (method === 'GET' && !getPaths.has(name)) return staticResponse(root, name, audit)
  assert.ok(method === 'GET' || (method === 'POST' && postPaths.has(name)), 'unexpected write')
  const body = method === 'POST' ? request.postDataJSON() : null
  if (name === '/player/init') assert.ok(body?.deviceId === fixture.deviceId && !body.wxCode, 'unexpected login')
  if (name === '/city/list') {
    assert.ok(request.headers()['x-player-id'] === String(fixture.playerId), 'unexpected player')
  }
  const response = respond(fixture, url, request, body, audit.fallbacks)
  audit.requests.push({ method, path: name })
  return { status: 200, contentType: 'application/json', body: JSON.stringify(response) }
}

async function isolate(context, fixture, respond, root, audit) {
  // Fulfill even static bytes in memory. No continue(), route.fetch(), or socket upstream is used.
  await context.route(() => true, async route => {
    const request = route.request()
    try {
      await route.fulfill(responseFor(request, fixture, respond, root, audit))
    } catch (error) {
      audit.blocked.push({ method: request.method(), path: new URL(request.url()).pathname, reason: error.message })
      await route.abort().catch(() => {})
    }
  })
  await context.routeWebSocket(() => true, async socket => {
    const url = new URL(socket.url())
    if (url.origin + url.pathname !== mockSocket || url.username || url.password) {
      audit.blocked.push({ method: 'WS', path: url.pathname })
      await socket.close({ code: 1008, reason: 'offline fixture' })
      return
    }
    audit.sockets++
    socket.onMessage(raw => {
      let message
      try { message = JSON.parse(String(raw)) } catch { audit.errors.push('invalid WS message'); return }
      if (message.type === 'bind') {
        socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow: fixture.now }))
      } else if (message.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong', serverNow: fixture.now }))
      }
    })
  })
  context.on('requestfailed', request => audit.errors.push('failed: ' + new URL(request.url()).pathname))
}

function evidence(out, viewport) {
  const hashes = {}
  for (const suffix of ['', '-overview', '-negative-academy', '-restored-overview']) {
    const name = '14-city-full' + suffix + '.png'
    const bytes = readFileSync(path.join(out, name))
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(bytes.readUInt32BE(16), viewport.width, name)
    assert.equal(bytes.readUInt32BE(20), viewport.height, name)
    hashes[name] = sha(bytes)
  }
  for (const phase of ['initial', 'overview', 'negative-academy', 'restored']) {
    for (const suffix of ['-snapshot.json', '.json']) {
      const name = 'city-occlusion-' + phase + suffix
      hashes[name] = fileHash(path.join(out, name))
    }
  }
  return hashes
}

function newAudit(layout, viewport) {
  return { layout, viewport, scope, fixtureSha256: layouts[layout], staticCount: 0, rewrites: 0, sockets: 0,
    requests: [], fallbacks: [], blocked: [], errors: [], failures: [], contextClosed: false }
}

async function runCase({ browser, bind, respond, clickNodeViaCocos, root, env }, fixture, viewport, out) {
  mkdirSync(out)
  const { layout, deviceId, playerId, intended, city } = fixture
  const audit = newAudit(layout, viewport)
  let context
  try {
    const scene = bind({
      ROOT: root, OUT: out, SHOT: path.join(out, '14-city-full.png'), BACKEND: origin, LAYOUT: layout,
      intended, built: city.buildings, deviceId, playerId, errors: audit.errors, failures: audit.failures,
      path, process: { platform: process.platform, env }, existsSync, readFileSync, writeFileSync,
      unlinkSync() { throw new Error('Existing output in a new evidence directory') },
      createHash, clickNodeViaCocos, spawnSync,
    })
    assert.deepEqual(scene.cityFailures(city), [])
    audit.sources = scene.loadSources()
    await scene.verifyScene({ origin }, {
      async newContext(options) {
        assert.ok(!context, 'unexpected second context')
        context = await browser.newContext({ ...options, viewport, deviceScaleFactor: 1,
          offline: true, serviceWorkers: 'block' })
        await isolate(context, fixture, respond, root, audit)
        return context
      },
    })
    audit.files = evidence(out, viewport)
    assert.ok(audit.staticCount > 0 && audit.rewrites > 0, 'bundle not served or endpoint not rewritten')
    for (const name of ['/player/init', '/city/list']) assert.ok(audit.requests.some(r => r.path === name), name)
  } catch (error) {
    audit.failures.push(error.message)
  } finally {
    try {
      if (context) await context.close()
      audit.contextClosed = Boolean(context)
    } catch (error) { audit.errors.push('cleanup: ' + error.message) }
  }
  audit.ok = audit.contextClosed && !audit.errors.length && !audit.failures.length && !audit.blocked.length
  save(path.join(out, 'report.actual.json'), audit)
  console.log('[fixture]', layout, viewport.height, audit.ok ? 'PASS' : 'FAIL',
    audit.failures[0] ?? audit.errors[0] ?? audit.blocked[0] ?? '')
  return { layout, viewport, ok: audit.ok, reportSha256: fileHash(path.join(out, 'report.actual.json')) }
}

function requiredPath(name) {
  assert.ok(process.env[name]?.trim(), name + ' required')
  return path.resolve(process.env[name])
}
async function main() {
  const root = realpathSync(requiredPath('FULL_CITY_ROOT'))
  const out = requiredPath('FULL_CITY_OUT')
  const manifest = requiredPath('FULL_FIXTURE_BUNDLE')
  const bundle = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''))
  const heights = (process.env.FULL_FIXTURE_HEIGHTS ?? '900').split(',').map(Number)
  assert.ok(heights.every(h => [360, 540, 600, 900].includes(h)) && heights.length === new Set(heights).size)
  assert.ok(!existsSync(out), 'FULL_CITY_OUT must be a new directory')
  const fixtures = Object.keys(layouts).map(loadFixture)
  const factory = sceneFactory(readFileSync(sceneFile, 'utf8'))
  const respond = mockResponder(readFileSync(mockFile, 'utf8'))
  verifyBundle(root, bundle)
  const tools = () => ({ adapter: fileHash(new URL(import.meta.url)), scene: fileHash(sceneFile),
    click: fileHash(clickFile), mask: fileHash(maskFile), mock: fileHash(mockFile), manifest: fileHash(manifest) })
  const report = { scope, root, bundle, fixtureSha256: layouts, tools: tools(),
    declarationsSha256: factory.declarationsSha256, heights, cases: [], errors: [], browserClosed: false }
  const { chromium } = requireProject('playwright')
  const { clickNodeViaCocos } = await import(pathToFileURL(path.resolve(clickFile)).href)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(Path|PATHEXT|SystemRoot|windir|TEMP|TMP|SystemDrive|LocalAppData|AppData|UserProfile|HOMEDRIVE|HOMEPATH|LANG)$/i.test(key)))
  mkdirSync(path.dirname(out), { recursive: true })
  mkdirSync(out)
  let browser
  try {
    browser = await chromium.launch({ headless: true, env, args: ['--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'] })
    report.browser = browser.version()
    const deps = { browser, root, env, clickNodeViaCocos, bind: factory.bind, respond }
    for (const height of heights) {
      const viewport = { width: height === 900 ? 1440 : 960, height }
      for (const fixture of fixtures) {
        const dir = path.join(out, height + '-' + fixture.layout)
        report.cases.push(await runCase(deps, fixture, viewport, dir))
      }
    }
    verifyBundle(root, bundle)
    assert.deepEqual(tools(), report.tools, 'tool or manifest changed during run')
  } catch (error) {
    report.errors.push(error.message)
  } finally {
    try {
      if (browser) await browser.close()
      report.browserClosed = Boolean(browser && !browser.isConnected())
    } catch (error) { report.errors.push('cleanup: ' + error.message) }
  }
  report.ok = report.browserClosed && !report.errors.length && report.cases.length === fixtures.length * heights.length
    && report.cases.every(item => item.ok)
  save(path.join(out, 'fixture-summary.json'), report)
  console.log('[fixture]', report.cases.filter(item => item.ok).length, '/', fixtures.length * heights.length,
    report.errors[0] ?? '', out)
  process.exitCode = report.ok ? 0 : 1
}

main().catch(error => {
  console.error('[fixture prerequisite]', error.message)
  process.exitCode = 2
})
