import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { localHttpLoopbackOrigin } from './capital-ui-origin.mjs'
import { capitalUiRequestViolation, capitalUiWebSocketAllowed, forwardCapitalUiRoute } from './capital-ui-request-policy.mjs'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../..', import.meta.url))
const probe = fileURLToPath(new URL('../verify-nation-capital-ui.mjs', import.meta.url))
const fetchStub = `const calls = []\nglobalThis.fetch = async (...args) => { calls.push(args); return new Response('') }\nprocess.on('exit', () => console.log('CAPITAL_UI_GUARD_RESULT ' + JSON.stringify({ calls })))`
const failingFetchStub = `globalThis.fetch = async () => { throw new TypeError('offline transport') }`
const preload = `data:text/javascript,${encodeURIComponent(fetchStub)}`
const failingPreload = `data:text/javascript,${encodeURIComponent(failingFetchStub)}`

test('real browser post-reads forward while telemetry and other writes never reach the server', { timeout: 30000 }, async () => {
  const wire = []
  const server = createServer((request, response) => {
    wire.push(`${request.method} ${request.url}`)
    response.setHeader('Content-Type', request.url === '/' ? 'text/html' : 'application/json')
    response.end(request.url === '/' ? '<!doctype html><title>Guard fixture</title>' : JSON.stringify({ code: 0, data: {} }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  let browser
  const blocked = []
  try {
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      let body
      try { body = request.postDataJSON() } catch {}
      const violation = capitalUiRequestViolation({ origin: url.origin, method: request.method(), path: url.pathname,
        body, headers: request.headers() }, { backend: origin, preview: origin, playerId: 'fixture-player' })
      if (violation) {
        blocked.push({ path: url.pathname, reason: violation })
        await route.abort('blockedbyclient')
      } else await forwardCapitalUiRoute(route)
    })
    const page = await context.newPage()
    await page.goto(origin)
    const outcomes = await page.evaluate(async () => {
      const requests = [
        ['/ops/app/version', { clientVersion: '0.1.0', playerId: null }, {}],
        ['/alliance/sync', { version: 0, wantMembers: true }, { 'X-Player-Id': 'fixture-player' }],
        ['/ops/track/batch', { droppedBatches: 0, events: [] }, { 'X-Player-Id': 'fixture-player' }],
        ['/alliance/sync', { version: 0, wantMembers: true }, { 'X-Player-Id': 'other-player' }],
        ['/ops/app/version', { clientVersion: '0.1.0', playerId: 'other-player' }, {}],
        ['/alliance/create', {}, {}],
        ['/ops/config/reload', {}, {}],
      ]
      const results = []
      for (const [path, body, headers] of requests) {
        try {
          const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
          results.push(response.status)
        } catch { results.push('blocked') }
      }
      return results
    })
    assert.deepEqual(outcomes, [200, 200, 'blocked', 'blocked', 'blocked', 'blocked', 'blocked'])
    assert.deepEqual(wire, ['GET /', 'POST /ops/app/version', 'POST /alliance/sync'])
    assert.equal(blocked.filter(item => item.reason === 'telemetry').length, 1)
    assert.equal(blocked.filter(item => item.reason === 'mutation').length, 4)
  } finally {
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
  }
})

test('real browser forwarding rejects same-origin and cross-origin redirects without a second hop', { timeout: 30000 }, async () => {
  const forbiddenHits = [], denied = [], firstHops = []
  const foreign = createServer((request, response) => {
    forbiddenHits.push({ method: request.method, path: request.url })
    response.end('unexpected second hop')
  })
  const server = createServer(async (request, response) => {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html')
      response.end('<!doctype html><title>HTTP boundary fixture</title>')
      return
    }
    if (request.url === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    if (request.url === '/read-redirect') {
      response.writeHead(307, { location: `${foreignOrigin}/escaped` }).end()
      return
    }
    if (request.url !== '/player/init' || request.method !== 'POST') {
      forbiddenHits.push({ method: request.method, path: request.url })
      response.end('unexpected same-origin hop')
      return
    }
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)
    firstHops.push(body.status)
    if (body.status >= 300 && body.status < 400) {
      response.writeHead(body.status, { location: body.foreign ? `${foreignOrigin}/escaped` : '/escaped' }).end()
    } else {
      response.writeHead(body.status, { 'content-type': 'application/json' }).end(JSON.stringify({ code: body.status === 200 ? 0 : 1004 }))
    }
  })
  let browser, foreignOrigin
  try {
    await new Promise(resolve => foreign.listen(0, '127.0.0.1', resolve))
    foreignOrigin = `http://127.0.0.1:${foreign.address().port}`
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      let body
      try { body = request.postDataJSON() } catch {}
      const violation = capitalUiRequestViolation({ origin: url.origin, method: request.method(), path: url.pathname,
        search: url.search, body }, { backend: origin, preview: origin, deviceId: 'redirect-fixture' })
      assert.equal(violation, null)
      const status = await forwardCapitalUiRoute(route)
      if (status !== null) denied.push(status)
    })
    const page = await context.newPage()
    await page.goto(origin)
    const post = body => page.evaluate(async value => {
      try {
        const response = await fetch('/player/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })
        return { status: response.status, body: await response.json() }
      } catch { return { blocked: true } }
    }, { deviceId: 'redirect-fixture', ...body })
    assert.deepEqual(await post({ status: 200 }), { status: 200, body: { code: 0 } })
    assert.deepEqual(await post({ status: 403 }), { status: 403, body: { code: 1004 } })
    for (const status of [301, 302, 303, 307, 308]) {
      for (const isForeign of [false, true]) {
        assert.deepEqual(await post({ status, foreign: isForeign }), { blocked: true }, `${status}/${isForeign}`)
      }
    }
    assert.equal(await page.evaluate(() => fetch('/read-redirect').then(() => false).catch(() => true)), true)
    assert.deepEqual(denied, [301, 301, 302, 302, 303, 303, 307, 307, 308, 308, 307])
    assert.deepEqual(firstHops, [200, 403, 301, 301, 302, 302, 303, 303, 307, 307, 308, 308])
    assert.deepEqual(forbiddenHits, [])
  } finally {
    try { await browser?.close() } finally {
      server.closeAllConnections()
      foreign.closeAllConnections()
      await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => foreign.close(resolve))])
    }
  }
})

test('nonempty output directory fails before network activity without overwriting evidence', () => {
  const output = path.join(os.tmpdir(), `capital-ui-stale-output-${process.pid}-${randomUUID()}`)
  mkdirSync(output, { recursive: true })
  const staleJournal = path.join(output, 'http-journal.jsonl')
  const original = '{"prior":"evidence"}\n'
  writeFileSync(staleJournal, original)
  try {
    const child = spawnSync(process.execPath, ['--import', preload, probe], {
      encoding: 'utf8',
      env: { ...process.env, BACKEND_ORIGIN: 'http://127.0.0.1:18801', CAPITAL_UI_OUT: output,
        CAPITAL_UI_NEGCTL: 'skip-migrate' },
      timeout: 10_000,
    })
    assert.equal(child.status, 2, child.stderr)
    assert.match(child.stderr, /输出目录必须为空/)
    const marker = child.stdout.split(/\r?\n/).find(line => line.startsWith('CAPITAL_UI_GUARD_RESULT '))
    assert.ok(marker)
    assert.deepEqual(JSON.parse(marker.slice('CAPITAL_UI_GUARD_RESULT '.length)).calls, [])
    assert.equal(child.stdout.includes('CAPITAL_UI_NEGATIVE_RESULT'), false)
    assert.equal(readFileSync(staleJournal, 'utf8'), original)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

for (const [name, request, origins, expected] of [
  ['backend reads', { origin: 'http://127.0.0.1:18801', method: 'GET', path: '/nation' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, null],
  ['preview reads', { origin: 'http://127.0.0.1:18802', method: 'GET', path: '/' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, null],
  ['capital migration', { origin: 'http://127.0.0.1:18801', method: 'POST', path: '/nation/capital/migrate' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, null],
  ['external redirected migration', { origin: 'http://example.invalid', method: 'POST', path: '/nation/capital/migrate' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'origin'],
  ['unexpected backend write', { origin: 'http://127.0.0.1:18801', method: 'POST', path: '/alliance/create' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'mutation'],
  ['wrong method for migration', { origin: 'http://127.0.0.1:18801', method: 'PUT', path: '/nation/capital/migrate' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'mutation'],
  ['migration query', { origin: 'http://127.0.0.1:18801', method: 'POST', path: '/nation/capital/migrate', search: '?redirect=1' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'mutation'],
  ['preview mutation', { origin: 'http://127.0.0.1:18802', method: 'POST', path: '/nation/capital/migrate' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'mutation'],
  ['options method', { origin: 'http://127.0.0.1:18801', method: 'OPTIONS', path: '/nation/capital/migrate' },
    { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802' }, 'mutation'],
]) {
  test(`capital UI request policy: ${name}`, () => {
    assert.equal(capitalUiRequestViolation(request, origins), expected)
  })
}

const postReadOrigins = { backend: 'http://127.0.0.1:18801', preview: 'http://127.0.0.1:18802', playerId: 'fixture-player' }
for (const [name, patch, expected] of [
  ['pre-login version read', {}, null],
  ['own-player version read', { body: { clientVersion: '0.1.0', playerId: 'fixture-player' } }, null],
  ['other-player version read', { body: { clientVersion: '0.1.0', playerId: 'other-player' } }, 'mutation'],
  ['empty version', { body: { clientVersion: '', playerId: null } }, 'mutation'],
  ['missing version body', { body: undefined }, 'mutation'],
  ['version extra field', { body: { clientVersion: '0.1.0', playerId: null, redirect: 'elsewhere' } }, 'mutation'],
  ['queried version', { search: '?x=1' }, 'mutation'],
  ['preview version', { origin: postReadOrigins.preview }, 'mutation'],
  ['other-origin version', { origin: 'http://127.0.0.1:8080' }, 'origin'],
  ['own alliance diff read', { path: '/alliance/sync', body: { version: 0, wantMembers: true }, headers: { 'x-player-id': 'fixture-player' } }, null],
  ['own alliance unchanged read', { path: '/alliance/sync', body: { version: 7, wantMembers: false }, headers: { 'x-player-id': 'fixture-player' } }, null],
  ['other-player alliance read', { path: '/alliance/sync', body: { version: 0, wantMembers: true }, headers: { 'x-player-id': 'other-player' } }, 'mutation'],
  ['unbound alliance read', { path: '/alliance/sync', body: { version: 0, wantMembers: true } }, 'mutation'],
  ['negative diff version', { path: '/alliance/sync', body: { version: -1, wantMembers: true }, headers: { 'x-player-id': 'fixture-player' } }, 'mutation'],
  ['fractional diff version', { path: '/alliance/sync', body: { version: 0.5, wantMembers: true }, headers: { 'x-player-id': 'fixture-player' } }, 'mutation'],
  ['alliance extra write field', { path: '/alliance/sync', body: { version: 0, wantMembers: true, role: 'OFFICER' }, headers: { 'x-player-id': 'fixture-player' } }, 'mutation'],
  ['explicitly suppressed own telemetry', { path: '/ops/track/batch', headers: { 'x-player-id': 'fixture-player' } }, 'telemetry'],
  ['explicitly suppressed pre-login telemetry', { path: '/ops/track/batch' }, 'telemetry'],
  ['other-player telemetry', { path: '/ops/track/batch', headers: { 'x-player-id': 'other-player' } }, 'mutation'],
  ['queried telemetry', { path: '/ops/track/batch', search: '?x=1' }, 'mutation'],
  ['crash reporting remains denied', { path: '/ops/crash' }, 'mutation'],
  ['admin write remains denied', { path: '/ops/config/reload' }, 'mutation'],
]) {
  test(`capital UI bounded post-read policy: ${name}`, () => {
    assert.equal(capitalUiRequestViolation({ origin: postReadOrigins.backend, method: 'POST', path: '/ops/app/version',
      body: { clientVersion: '0.1.0', playerId: null }, ...patch }, postReadOrigins), expected)
  })
}
test('capital UI post-reads and telemetry require an explicitly bound player context', () => {
  for (const route of ['/ops/app/version', '/alliance/sync', '/ops/track/batch']) {
    assert.equal(capitalUiRequestViolation({ origin: postReadOrigins.backend, method: 'POST', path: route,
      body: { clientVersion: '0.1.0', playerId: null } }, { backend: postReadOrigins.backend, preview: postReadOrigins.preview }), 'mutation')
  }
})

for (const [name, value, expected] of [
  ['localhost', 'http://localhost:18801', 'http://localhost:18801'],
  ['IPv4 loopback', 'http://127.0.0.1:18801/', 'http://127.0.0.1:18801'],
  ['IPv4 loopback range', 'http://127.8.9.10:18801', 'http://127.8.9.10:18801'],
  ['IPv6 loopback', 'http://[::1]:18801', 'http://[::1]:18801'],
  ['empty', '', null],
  ['malformed', 'not-an-origin', null],
  ['external HTTP', 'http://example.invalid:18801', null],
  ['localhost lookalike', 'http://localhost.example.invalid:18801', null],
  ['private network', 'http://192.168.1.10:18801', null],
  ['wildcard', 'http://0.0.0.0:18801', null],
  ['invalid IPv4 loopback', 'http://127.999.1.1:18801', null],
  ['HTTPS', 'https://localhost:18801', null],
  ['credentials', 'http://user:pass@127.0.0.1:18801', null],
  ['path', 'http://127.0.0.1:18801/api', null],
  ['query', 'http://127.0.0.1:18801?x=1', null],
  ['fragment', 'http://127.0.0.1:18801#x', null],
  ['nonlocal IPv6', 'http://[2001:db8::1]:18801', null],
]) {
  test(`capital UI backend origin: ${name}`, () => {
    assert.equal(localHttpLoopbackOrigin(value), expected)
  })
}

test('capital UI does not treat a failed write transport as a known outcome', () => {
  const output = path.join(os.tmpdir(), `capital-ui-unknown-write-${process.pid}-${randomUUID()}`)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key === 'BACKEND_ORIGIN' || key.startsWith('CAPITAL_UI_')) delete env[key]
  env.BACKEND_ORIGIN = 'http://127.0.0.1:18801'
  env.CAPITAL_UI_OUT = output
  try {
    const child = spawnSync(process.execPath, ['--import', failingPreload, probe], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 65536,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 1, child.stderr)
    assert.match(child.stdout + child.stderr, /FAIL 不存在未知写入回执: 1 != 0/)
    const journal = readFileSync(path.join(output, 'http-journal.jsonl'), 'utf8')
    assert.match(journal, /"type":"request-intent"/)
    assert.match(journal, /"type":"transport-error"/)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

for (const [name, backend, preview] of [
  ['external backend', 'http://example.invalid:18801', undefined],
  ['backend path', 'http://127.0.0.1:18801/api', undefined],
  ['external preview', 'http://127.0.0.1:18801', 'http://example.invalid:18802'],
  ['HTTPS preview', 'http://127.0.0.1:18801', 'https://localhost:18802'],
]) {
  test(`capital UI rejects ${name} before side effects`, () => {
    const output = path.join(os.tmpdir(), `capital-ui-guard-${process.pid}-${randomUUID()}`)
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key === 'BACKEND_ORIGIN' || key.startsWith('CAPITAL_UI_')) delete env[key]
    env.BACKEND_ORIGIN = backend
    env.CAPITAL_UI_OUT = output
    if (preview) env.CAPITAL_UI_ORIGIN = preview
    const child = spawnSync(process.execPath, ['--import', preload, probe], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 65536,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 2, child.stderr)
    const marker = child.stdout.split(/\r?\n/).find(line => line.startsWith('CAPITAL_UI_GUARD_RESULT '))
    assert.ok(marker, 'the offline fetch fixture must report observed calls')
    assert.deepEqual(JSON.parse(marker.slice('CAPITAL_UI_GUARD_RESULT '.length)).calls, [])
    assert.equal(existsSync(output), false)
  })
}

const ownOrigins = { backend: 'http://127.0.0.1:18805', preview: 'http://127.0.0.1:18824', deviceId: 'own-device' }
for (const [name, body, expected] of [
  ['same device login', { deviceId: 'own-device', wxCode: '' }, null],
  ['different device', { deviceId: 'other-device' }, 'mutation'],
  ['WeChat identity exchange', { deviceId: 'own-device', wxCode: 'some-code' }, 'mutation'],
  ['missing body', undefined, 'mutation'],
]) {
  test(`capital UI bound login: ${name}`, () => {
    assert.equal(capitalUiRequestViolation({ origin: ownOrigins.backend, method: 'POST', path: '/player/init', body }, ownOrigins), expected)
  })
}
for (const [name, value, expected] of [
  ['own backend and player', 'ws://127.0.0.1:18805/ws?playerId=own-player&token=issued', true],
  ['empty dev token', 'ws://127.0.0.1:18805/ws?playerId=own-player', true],
  ['old backend', 'ws://localhost:8080/ws?playerId=own-player', false],
  ['old account', 'ws://127.0.0.1:18805/ws?playerId=other-player', false],
  ['preview endpoint', 'ws://127.0.0.1:18824/ws?playerId=own-player', false],
  ['unexpected path', 'ws://127.0.0.1:18805/other?playerId=own-player', false],
  ['unexpected query', 'ws://127.0.0.1:18805/ws?playerId=own-player&redirect=x', false],
  ['duplicate player', 'ws://127.0.0.1:18805/ws?playerId=own-player&playerId=other-player', false],
  ['duplicate token', 'ws://127.0.0.1:18805/ws?playerId=own-player&token=x&token=y', false],
  ['credentials', 'ws://user:pass@127.0.0.1:18805/ws?playerId=own-player', false],
  ['fragment', 'ws://127.0.0.1:18805/ws?playerId=own-player#ignored', false],
  ['HTTP instead of WS', 'http://127.0.0.1:18805/ws?playerId=own-player', false],
  ['malformed', '%', false],
]) {
  test(`capital UI WebSocket policy: ${name}`, () => {
    assert.equal(capitalUiWebSocketAllowed(value, { backend: ownOrigins.backend, playerId: 'own-player' }), expected)
  })
}

const playwrightModule = new URL('../../node_modules/playwright/index.mjs', import.meta.url).href
function offlineSetup(mode, output) {
  return `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
import { chromium } from ${JSON.stringify(playwrightModule)};
const mode = ${JSON.stringify(mode)}, output = ${JSON.stringify(output)};
const state = { calls: [], claims: [], alliance: null, nation: null, closeAttempted: false, checkpointInjected: false };
const originalWrite = fs.writeFileSync;
fs.writeFileSync = function(file, ...args) {
  if (String(file).endsWith('fixture.json') && !state.checkpointInjected
    && (mode === 'checkpoint-before-init' || (mode === 'checkpoint-after-found' && state.nation))) {
    state.checkpointInjected = true; throw new Error('offline checkpoint failure');
  }
  return originalWrite.call(this, file, ...args);
};
syncBuiltinESMExports();
const result = (data, code = 0) => new Response(JSON.stringify({ code, data }), { status: 200 });
const rows = () => [
  { level: 1, claimable: !state.claims.includes(1), claimed: state.claims.includes(1), rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 200 }] },
  { level: 2, claimable: !state.claims.includes(2), claimed: state.claims.includes(2), rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 200 }] },
  { level: 99, claimable: false, claimed: false, rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 9999 }] }
];
globalThis.fetch = async (value, options) => {
  const url = new URL(value), body = options.body ? JSON.parse(options.body) : null;
  if (url.origin !== 'http://127.0.0.1:18805') throw new Error('Unexpected offline origin');
  if (options.method === 'POST') {
    const saved = JSON.parse(fs.readFileSync(output + '/fixture.json', 'utf8'));
    if (!saved.deviceId || !saved.intents.some(intent => intent.requestId === body.requestId)) throw new Error('Missing pre-write checkpoint');
  }
  state.calls.push({ method: options.method, path: url.pathname, body, authorization: options.headers.authorization ?? null });
  if (url.pathname === '/player/init') return result({ playerId: 'own-player', authToken: 'offline-issued-token', resources: { GOLD: { current: 200 } } });
  if (url.pathname === '/social/createPolicy') return result({ alliance: { costGold: 500, costResource: 'GOLD', canCreate: 200 + state.claims.length * 200 >= 500, reason: '' } });
  if (url.pathname === '/level-reward/list') return result({ rows: rows() });
  if (url.pathname === '/level-reward/claim') {
    if (state.claims.includes(body.level) || ![1, 2].includes(body.level)) throw new Error('Repeated or ineligible reward');
    state.claims.push(body.level);
    if (mode === 'reward-lost') throw new TypeError('offline lost reward response');
    return result({ level: body.level, rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 200 }] });
  }
  if (url.pathname === '/alliance/create') {
    if (mode === 'alliance-rejected') return result(null, 10014);
    state.alliance = { id: 'own-alliance', name: body.name, leaderId: 'own-player', memberCount: 1 };
    if (mode === 'alliance-lost') throw new TypeError('offline lost alliance response');
    return result({ alliance: state.alliance });
  }
  if (url.pathname === '/nation/found') {
    if (mode === 'found-rejected') return result(null, 13001);
    state.nation = { nationId: 'own-nation', name: body.name, kingId: mode === 'changed-owner' ? 'other-player' : 'own-player', allianceCount: 1, capitalX: 144, capitalY: 82 };
    if (mode === 'found-lost') throw new TypeError('offline lost nation response');
    if (mode === 'found-malformed') return new Response('not-json', { status: 200 });
    if (mode === 'found-missing-data') return result({});
    return result({ nation: state.nation });
  }
  if (url.pathname === '/social/summary') return result({ alliance: state.alliance, nationId: state.nation?.nationId ?? null });
  if (url.pathname === '/nation') return state.nation ? result({ nation: state.nation }) : result(null, 13000);
  if (url.pathname === '/nation/disband') {
    const nationId = state.nation.nationId; state.nation = null;
    if (mode === 'disband-lost') throw new TypeError('offline lost disband response');
    return result({ nationId });
  }
  if (url.pathname === '/alliance/disband') { state.alliance = null; return result({ alliance: null, nationId: null }); }
  throw new Error('Unexpected offline request ' + url.pathname);
};
chromium.launch = async () => {
  if (mode === 'close-failed') return { newContext: async () => { throw new Error('offline UI stop'); }, close: async () => { state.closeAttempted = true; throw new Error('offline close failed'); } };
  throw new Error('offline UI stop');
};
process.on('exit', () => console.log('OFFLINE_CAPITAL_STATE ' + JSON.stringify(state)));`
}
for (const mode of ['funding', 'reward-lost', 'alliance-rejected', 'alliance-lost', 'found-rejected', 'found-lost',
  'found-malformed', 'found-missing-data', 'changed-owner', 'close-failed', 'disband-lost',
  'checkpoint-before-init', 'checkpoint-after-found']) {
  test(`capital UI partial setup is durable and safely reconciled: ${mode}`, () => {
    const output = path.join(os.tmpdir(), `capital-ui-setup-${process.pid}-${randomUUID()}`)
    const env = { ...process.env, BACKEND_ORIGIN: ownOrigins.backend, CAPITAL_UI_ORIGIN: ownOrigins.preview, CAPITAL_UI_OUT: output, CAPITAL_UI_NEGCTL: '' }
    try {
      const child = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(offlineSetup(mode, output))}`, probe], {
        cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 65536,
      })
      assert.ifError(child.error)
      assert.notEqual(child.status, 0, 'offline UI stop must never masquerade as UI success')
      const marker = child.stdout.split(/\r?\n/).find(line => line.startsWith('OFFLINE_CAPITAL_STATE '))
      assert.ok(marker, child.stderr)
      const state = JSON.parse(marker.slice('OFFLINE_CAPITAL_STATE '.length))
      const fixtureText = readFileSync(path.join(output, 'fixture.json'), 'utf8')
      const fixture = JSON.parse(fixtureText)
      const writes = route => state.calls.filter(call => call.method === 'POST' && call.path === route)
      assert.equal(fixtureText.includes('offline-issued-token'), false, 'credentials must not enter the durable fixture')
      assert.equal(writes('/player/init').length, mode === 'checkpoint-before-init' ? 0 : 1)
      assert.ok(state.calls.filter(call => call.path !== '/player/init').every(call => call.authorization === 'Bearer offline-issued-token'))
      if (mode === 'checkpoint-before-init') {
        assert.deepEqual(state.calls, [])
        assert.equal(fixture.cleanup, 'no-known-player')
        return
      }
      assert.equal(fixture.playerId, 'own-player')
      assert.deepEqual(state.claims, mode === 'reward-lost' ? [1] : [1, 2])
      assert.equal(writes('/level-reward/claim').length, state.claims.length, 'uncertain claims must not be replayed')
      assert.deepEqual(fixture.unknownWriteSequences, [])
      if (mode === 'changed-owner') {
        assert.equal(writes('/nation/disband').length, 0)
        assert.equal(writes('/alliance/disband').length, 0)
        assert.equal(fixture.cleanup, 'failed-or-unknown')
        assert.ok(state.nation)
        return
      }
      const allianceWasCreated = !['reward-lost', 'alliance-rejected'].includes(mode)
      const nationWasCreated = !['reward-lost', 'alliance-rejected', 'alliance-lost', 'found-rejected'].includes(mode)
      assert.equal(writes('/alliance/disband').length, Number(allianceWasCreated), child.stderr)
      assert.equal(writes('/nation/disband').length, Number(nationWasCreated), child.stderr)
      assert.equal(fixture.cleanup, 'owned-nation-and-alliance-absent')
      assert.equal(state.alliance, null)
      assert.equal(state.nation, null)
      if (mode === 'close-failed') assert.equal(state.closeAttempted, true)
      if (mode.startsWith('checkpoint-')) assert.equal(state.checkpointInjected, true)
      assert.match(child.stdout, /PASS 所有HTTP请求均有可核对终态/)
      assert.match(child.stdout, /PASS 不存在未知写入回执/)
    } finally {
      rmSync(output, { recursive: true, force: true })
    }
  })
}
