import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { setImmediate as turn } from 'node:timers/promises'
import { createPlaywrightResponseBodyMetrics } from './playwright-response-body-metrics.mjs'
import { parseResponseMetrics, UNMATCHED_RESPONSE_ROUTE } from './response-body-metrics.mjs'

const BACKEND = 'http://127.0.0.1:19001'
const ROUTES = ['/player/init', '/nation/war', UNMATCHED_RESPONSE_ROUTE]
const KEYS = ['route', 'method', 'status', 'code', 'bytes', 'success']
const PRELOAD = new URL('./playwright-response-body-metrics-preload.mjs', import.meta.url).href
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const envelope = (data = { name: '列王纪·铁誓', token: 'secret-response-token' }, code = 0) =>
  Buffer.from(JSON.stringify({ code, data }), 'utf8')
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const response = (body = envelope(), { url = `${BACKEND}/player/init`, status = 200,
  read = async () => body, dispose = async () => {} } = {}) => ({
  url: () => url, status: () => status, body: read, dispose,
  headers: () => { assert.fail('metrics must never consult headers or content-length') },
})
function fakeAPI(send = async () => response(), dispose = async () => {}) {
  const api = { fetch: send, dispose }
  for (const name of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
    api[name] = async function (input, options) {
      // Deliberately asynchronous delegation, not a dependency on today's implementation.
      await Promise.resolve()
      return this.fetch(input, { ...options, method: name.toUpperCase() })
    }
  }
  return api
}
function fakeWorld(api = fakeAPI()) {
  const context = new EventEmitter()
  const page = new EventEmitter()
  const registrations = new Map()
  for (const owner of [context, page]) {
    registrations.set(owner, [])
    owner.route = async function (...args) { registrations.get(owner).push(args); return 'registered' }
    owner.unroute = async function (...args) {
      const entries = registrations.get(owner)
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (entries[i][0] === args[0] && (args[1] === undefined || entries[i][1] === args[1])) entries.splice(i, 1)
      }
      return args
    }
    owner.close = async function (...args) { return { receiver: this, args } }
  }
  page.context = () => context
  context.pages = () => [page]
  context.newPage = async () => page
  context.request = api
  const browser = { contexts: () => [], newContext: async () => context,
    // Bypass newContext on purpose: browser.newPage must be independently covered.
    newPage: async () => page, close: async function (...args) { return { receiver: this, args } } }
  const playwright = { chromium: { launch: async () => browser }, request: { newContext: async () => api } }
  const request = (url = `${BACKEND}/player/init`, method = 'GET') => ({ url: () => url, method: () => method,
    frame: () => ({ page: () => page }), failure: () => ({ errorText: 'secret-original-error' }) })
  return { playwright, context, page, browser, registrations, request }
}
function collect(playwright, options = {}) {
  const records = []
  const metrics = createPlaywrightResponseBodyMetrics({ playwright, backend: BACKEND, routes: ROUTES,
    includeUnmatched: true, onRecord: (row) => records.push(row), ...options })
  metrics.install()
  return { metrics, records }
}
function safeRows(rows) {
  for (const row of rows) assert.deepEqual(Object.keys(row), KEYS)
  assert.deepEqual(parseResponseMetrics(rows.map((row) => JSON.stringify(row)).join('\n'), ROUTES), rows)
  assert.ok(!JSON.stringify(rows).includes('secret'))
}

for (const [name, body, status, code, success] of [
  ['UTF-8 Buffer bytes', envelope(), 200, 0, true],
  ['HTTP rejection', envelope(), 403, 0, false],
  ['application rejection', envelope({}, 1001), 200, 1001, false],
  ['string code', Buffer.from('{"code":"0"}'), 200, null, false],
  ['invalid JSON', Buffer.from('secret-invalid-json'), 200, null, false],
  ['invalid UTF-8', Buffer.from([0xff]), 200, null, false],
  ['empty body', Buffer.alloc(0), 200, null, false],
  ['JSON null', Buffer.from('null'), 200, null, false],
]) {
  test(`API measurement: ${name}`, async () => {
    const original = response(body, { status })
    const api = fakeAPI(async () => original)
    const { playwright } = fakeWorld(api)
    const { metrics, records } = collect(playwright)
    assert.equal(await (await playwright.request.newContext()).get(`${BACKEND}/player/init`), original)
    await api.dispose()
    assert.deepEqual(records, [{ route: ROUTES[0], method: 'GET', status, code, bytes: body.length, success }])
    safeRows(records)
    assert.equal(metrics.errorCount, 0)
    assert.equal(metrics.pendingCount, 0)
  })
}

test('body views respect byte offsets; unreadable bodies cannot borrow headers', async () => {
  for (const unreadable of [false, true]) {
    const body = envelope()
    const padded = Buffer.concat([Buffer.from('padding'), body, Buffer.from('tail')])
    const original = response(body, { read: async () => {
      if (unreadable) throw new Error('secret-body-error')
      return padded.subarray(7, 7 + body.length)
    } })
    const api = fakeAPI(async () => original)
    const { playwright } = fakeWorld(api)
    const { metrics, records } = collect(playwright)
    await (await playwright.request.newContext()).fetch(`${BACKEND}/player/init`)
    await metrics.drain()
    assert.equal(records[0].bytes, unreadable ? null : body.length)
    assert.equal(records[0].success, !unreadable)
    safeRows(records)
  }
})

test('all public API verbs and fetch are captured once despite nested delegation', async () => {
  const original = response()
  const api = fakeAPI(async () => original)
  const { playwright } = fakeWorld(api)
  const { metrics, records } = collect(playwright)
  metrics.install() // Installing the same collector twice does not stack wrappers.
  const context = await playwright.request.newContext({ baseURL: BACKEND })
  for (const name of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
    // All calls deliberately return the same object to exercise response-identity deduplication.
    await context[name]('/player/init')
  }
  await context.fetch('/player/init', { method: 'TRACE' })
  await metrics.drain()
  assert.equal(records.length, 1)
  assert.equal(records[0].method, 'GET')
  safeRows(records)
})

test('independent public verbs preserve their actual methods and exact fetch arguments/receiver', async () => {
  const received = []
  const api = fakeAPI(async function (...args) {
    received.push({ receiver: this, args })
    return response()
  })
  const { playwright } = fakeWorld(api)
  const { metrics, records } = collect(playwright)
  const context = await playwright.request.newContext({ baseURL: BACKEND })
  for (const name of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) await context[name]('/player/init')
  const options = { method: 'TRACE', data: 'secret-body', headers: { authorization: 'secret-header' } }
  const input = `${BACKEND}/player/init?uid=secret-uid&token=secret-query`
  await context.fetch(input, options, 'secret-extra-argument')
  await metrics.drain()
  assert.deepEqual(records.map((row) => row.method), ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE'])
  assert.equal(received.at(-1).receiver, api)
  assert.equal(received.at(-1).args[0], input)
  assert.equal(received.at(-1).args[1], options)
  assert.equal(received.at(-1).args[2], 'secret-extra-argument')
  safeRows(records)
})

test('unknown routes are anonymized; external origins, credentials and redirected paths are excluded', async () => {
  const api = fakeAPI(async (url) => response(envelope(), { url }))
  const { playwright } = fakeWorld(api)
  const { metrics, records } = collect(playwright, { routes: ROUTES.slice(0, 2) })
  const context = await playwright.request.newContext()
  await context.get(`${BACKEND}/player/secret-uid?token=secret-query`)
  for (const url of ['http://127.0.0.1:19002/player/init', 'http://127.0.0.1:19001.evil.invalid/player/init',
    'http://user:secret@127.0.0.1:19001/player/init']) await context.get(url)
  await metrics.drain()
  assert.equal(records.length, 1)
  assert.equal(records[0].route, UNMATCHED_RESPONSE_ROUTE)
  safeRows(records)
  const redirectedAPI = fakeAPI(async () => response(envelope(), { url: `${BACKEND}/nation/war` }))
  const other = fakeWorld(redirectedAPI)
  const redirected = collect(other.playwright)
  await (await other.playwright.request.newContext()).get(`${BACKEND}/player/init`)
  await redirected.metrics.drain()
  assert.deepEqual(redirected.records, [])
})

test('real request failures are safe terminal rows and preserve rejection identity, including sync throws', async () => {
  for (const synchronous of [false, true]) {
    const cause = new Error('secret-original-network-error')
    const api = fakeAPI(synchronous ? () => { throw cause } : async () => { throw cause })
    const { playwright } = fakeWorld(api)
    const { metrics, records } = collect(playwright)
    const context = await playwright.request.newContext()
    if (synchronous) assert.throws(() => context.fetch(`${BACKEND}/player/init`), (error) => error === cause)
    else await assert.rejects(context.fetch(`${BACKEND}/player/init`), (error) => error === cause)
    await metrics.drain()
    assert.deepEqual(records, [{ route: ROUTES[0], method: 'GET', status: 0, code: null, bytes: null, success: false }])
    assert.equal(metrics.pendingCount, 0)
    assert.equal(metrics.errorCount, 0)
    safeRows(records)
  }
})

test('sink errors are observable, never leak original text or swallow dispose errors', async () => {
  const disposal = new Error('secret-original-dispose-error')
  const notices = []
  const api = fakeAPI(async () => response(), async function (...args) {
    assert.equal(this, api)
    assert.equal(args[0].reason, 'secret-reason')
    assert.equal(args[1], 'secret-extra')
    throw disposal
  })
  const { playwright } = fakeWorld(api)
  const { metrics } = collect(playwright, { onRecord: async () => { throw new Error('secret-sink-error') },
    onError: (...args) => { notices.push(args); throw new Error('secret-notice-error') } })
  const context = await playwright.request.newContext()
  assert.ok(await context.get(`${BACKEND}/player/init`))
  await assert.rejects(context.dispose({ reason: 'secret-reason' }, 'secret-extra'), (error) => error === disposal)
  assert.equal(metrics.errorCount, 1)
  assert.deepEqual(notices, [[]])
})

test('dispose waits for a request which has not returned headers, then samples before original disposal', async () => {
  const gate = deferred()
  let disposed = false
  const api = fakeAPI(() => gate.promise, async () => { disposed = true })
  const { playwright } = fakeWorld(api)
  const { metrics, records } = collect(playwright)
  const context = await playwright.request.newContext()
  const fetching = context.fetch(`${BACKEND}/player/init`)
  assert.equal(metrics.pendingCount, 1)
  const closing = context.dispose()
  await turn()
  assert.equal(disposed, false)
  gate.resolve(response(envelope(), { read: async () => { assert.equal(disposed, false); return envelope() } }))
  await Promise.all([fetching, closing])
  assert.equal(disposed, true)
  assert.equal(records[0].success, true)
  assert.equal(metrics.pendingCount, 0)
})

test('a bounded drain marks incompleteness but still calls original dispose and propagates its error', async () => {
  const gate = deferred()
  const disposal = new Error('secret-disposal-failure')
  let disposed = 0
  const api = fakeAPI(() => gate.promise, async () => { disposed += 1; throw disposal })
  const { playwright } = fakeWorld(api)
  const { metrics } = collect(playwright, { drainTimeoutMs: 10 })
  const context = await playwright.request.newContext()
  const fetching = context.fetch(`${BACKEND}/player/init`)
  await assert.rejects(context.dispose(), (error) => error === disposal)
  assert.equal(disposed, 1)
  assert.equal(metrics.pendingCount, 1)
  assert.equal(metrics.errorCount, 1)
  gate.resolve(response())
  await fetching
  assert.equal(await metrics.drain(), true)
  assert.equal(metrics.errorCount, 1)
})

test('response.dispose also waits for actual body collection and preserves its arguments', async () => {
  const gate = deferred()
  let disposed = false
  const original = response(envelope(), { read: () => gate.promise, dispose: async function (...args) {
    assert.equal(this, original)
    assert.deepEqual(args, ['secret-extra'])
    disposed = true
    return 'disposed'
  } })
  const api = fakeAPI(async () => original)
  const { playwright } = fakeWorld(api)
  const { records } = collect(playwright)
  const context = await playwright.request.newContext()
  const actual = await context.get(`${BACKEND}/player/init`)
  const closing = actual.dispose('secret-extra')
  await turn()
  assert.equal(disposed, false)
  gate.resolve(envelope())
  assert.equal(await closing, 'disposed')
  assert.equal(records.length, 1)
})

test('browser.newPage and context.request are covered; page/context/browser close wait before headers', async () => {
  for (const closingOwner of ['page', 'context', 'browser']) {
    const world = fakeWorld()
    const { metrics, records } = collect(world.playwright)
    const browser = await world.playwright.chromium.launch()
    const page = await browser.newPage({ baseURL: BACKEND })
    await page.context().request.get('/player/init')
    await metrics.drain()
    assert.equal(records.length, 1)
    const request = world.request()
    world.context.emit('request', request)
    assert.equal(metrics.pendingCount, 1)
    let closed = false
    const closing = world[closingOwner].close({ reason: 'secret-close' }, 'secret-extra').then((value) => {
      closed = true
      assert.equal(value.receiver, world[closingOwner])
      assert.deepEqual(value.args, [{ reason: 'secret-close' }, 'secret-extra'])
    })
    await turn()
    assert.equal(closed, false)
    world.context.emit('response', { ...response(), request: () => request })
    await closing
    assert.equal(records.length, 2)
    assert.equal(metrics.pendingCount, 0)
  }
})

test('route/unroute retain handler identity, this, options and every argument; fulfill is marked before response', async () => {
  for (const ownerName of ['context', 'page']) {
    const world = fakeWorld()
    const { metrics, records } = collect(world.playwright)
    const browser = await world.playwright.chromium.launch()
    await browser.newContext()
    const owner = world[ownerName]
    const request = world.request()
    let fulfilledArgs
    const route = { request: () => request, fulfill: async function (...args) {
      assert.equal(this, route)
      fulfilledArgs = args
      world.context.emit('response', { ...response(), request: () => request })
      return 'fulfilled'
    } }
    const handlerThis = { name: 'handler-this' }
    const options = { times: 1 }
    const extra = { marker: 'secret-extra' }
    const payload = { json: { code: 0, token: 'secret-fixture' } }
    function handler(...args) {
      assert.equal(this, handlerThis)
      assert.deepEqual(args, [route, request, extra])
      return route.fulfill(payload, extra)
    }
    assert.equal(await owner.route('**/player/init', handler, options, extra), 'registered')
    const registration = world.registrations.get(owner)[0]
    assert.equal(registration[2], options)
    assert.equal(registration[3], extra)
    world.context.emit('request', request)
    assert.equal(await registration[1].apply(handlerThis, [route, request, extra]), 'fulfilled')
    await metrics.drain()
    assert.deepEqual(fulfilledArgs, [payload, extra])
    assert.deepEqual(records, [])
    const removal = await owner.unroute('**/player/init', handler, extra)
    assert.equal(removal[1], registration[1])
    assert.equal(removal[2], extra)
    assert.equal(world.registrations.get(owner).length, 0)
  }
})

test('route.fetch captures upstream once, inherits method with URL override, and never counts fulfilled modifications', async () => {
  const world = fakeWorld()
  const { metrics, records } = collect(world.playwright)
  const browser = await world.playwright.chromium.launch()
  const context = await browser.newContext()
  const request = world.request(`${BACKEND}/player/init`, 'POST')
  const upstream = response(envelope(), { url: `${BACKEND}/nation/war` })
  const opts = { url: `${BACKEND}/nation/war`, headers: { authorization: 'secret-token' } }
  const extra = { extra: true }
  const route = { request: () => request, fetch: async function (...args) {
    assert.equal(this, route)
    assert.deepEqual(args, [opts, extra])
    return upstream
  }, fulfill: async () => world.context.emit('response', { ...response(envelope({}, 1001)), request: () => request }) }
  await context.route('**/player/init', async (actualRoute) => {
    assert.equal(await actualRoute.fetch(opts, extra), upstream)
    assert.equal(await actualRoute.fetch(opts, extra), upstream) // Same response object: one record.
    await actualRoute.fulfill({ response: upstream, body: 'secret-fixture-modification' })
  })
  context.emit('request', request)
  await world.registrations.get(context)[0][1](route, request)
  await metrics.drain()
  assert.equal(records.length, 1)
  assert.equal(records[0].route, '/nation/war')
  assert.equal(records[0].method, 'POST')
  assert.equal(records[0].bytes, envelope().length)
  safeRows(records)
})

test('browser failures are safe terminal rows; foreign and service-worker responses are not backend evidence', async () => {
  const world = fakeWorld()
  const { metrics, records } = collect(world.playwright)
  await (await world.playwright.chromium.launch()).newContext()
  const failed = world.request()
  world.context.emit('request', failed)
  world.context.emit('requestfailed', failed)
  const foreign = world.request('http://127.0.0.1:19002/player/init')
  world.context.emit('request', foreign)
  world.context.emit('response', { ...response(), request: () => foreign })
  const worker = world.request()
  world.context.emit('request', worker)
  world.context.emit('response', { ...response(), request: () => worker, fromServiceWorker: () => true })
  await metrics.drain()
  assert.equal(records.length, 1)
  assert.equal(records[0].status, 0)
  safeRows(records)
  assert.equal(metrics.pendingCount, 0)
})

async function fixture(handler) {
  const server = createServer((request, reply) => {
    request.resume()
    reply.setHeader('access-control-allow-origin', '*')
    Promise.resolve().then(() => handler(request, reply)).catch(() => reply.destroy())
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { origin: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    } }
}
function child(script, env, preload = false) {
  return new Promise((resolve, reject) => {
    const processEnv = { ...process.env }
    delete processEnv.PERF_RESPONSE_METRICS_FILE
    delete processEnv.PERF_RESPONSE_METRICS_BACKEND
    delete processEnv.NODE_OPTIONS
    const subprocess = spawn(process.execPath, [...(preload ? ['--import', PRELOAD] : []), '--input-type=module', '-e', script], {
      cwd: ROOT, env: { ...processEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
    })
    let stdout = ''
    let stderr = ''
    subprocess.stdout.on('data', (data) => { stdout += data })
    subprocess.stderr.on('data', (data) => { stderr += data })
    subprocess.once('error', reject)
    subprocess.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })
}
async function temp(run) {
  const directory = await mkdtemp(join(tmpdir(), 'playwright-body-metrics-'))
  try { return await run(directory, join(directory, 'metrics.jsonl')) } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('without opt-in preload does not load Playwright, change fetch/exit/listeners, or write files', async () => {
  await temp(async (directory) => {
    const result = await child(`
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const before = [globalThis.fetch, process.exit, process.listenerCount('exit'), process.listenerCount('beforeExit')];
      await import(${JSON.stringify(new URL('./playwright-response-body-metrics-preload.mjs', import.meta.url).href)});
      assert.deepEqual([globalThis.fetch, process.exit, process.listenerCount('exit'), process.listenerCount('beforeExit')], before);
      assert.ok(!Object.keys(require.cache).some(p => /playwright(?:-core)?[\\\\/]/.test(p)));
    `)
    assert.equal(result.code, 0)
    assert.equal(result.stderr, '')
    assert.equal(result.stdout, '')
    assert.deepEqual(await readdir(directory), [])
  })
})

test('partial opt-in and invalid origins fail safely without exposing configuration values', async () => {
  await temp(async (directory, file) => {
    for (const env of [
      { PERF_RESPONSE_METRICS_FILE: file },
      { PERF_RESPONSE_METRICS_BACKEND: 'secret-invalid-origin' },
      { PERF_RESPONSE_METRICS_FILE: file, PERF_RESPONSE_METRICS_BACKEND: 'http://user:secret-password@127.0.0.1' },
      { PERF_RESPONSE_METRICS_FILE: file, PERF_RESPONSE_METRICS_BACKEND: 'secret-invalid-origin' },
    ]) {
      const result = await child(`await import(${JSON.stringify(new URL('./playwright-response-body-metrics-preload.mjs', import.meta.url).href)})`, env)
      assert.notEqual(result.code, 0)
      assert.ok(result.stderr.includes('[perf-playwright-metrics]'))
      assert.ok(!result.stderr.includes('secret-'))
    }
    assert.deepEqual(await readdir(directory), [])
  })
})

test('one preload samples same-instance ESM/CJS Playwright and Node fetch without changing process.exit', async () => {
  const body = envelope()
  const server = await fixture((request, reply) => reply.end(body))
  try {
    await temp(async (_, file) => {
      const result = await child(`
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        const exit = process.exit;
        await import(${JSON.stringify(new URL('./playwright-response-body-metrics-preload.mjs', import.meta.url).href)});
        assert.equal(process.exit, exit);
        const esm = await import('playwright');
        const cjs = createRequire(import.meta.url)('playwright');
        assert.equal(esm.request, cjs.request);
        const context = await esm.request.newContext({ baseURL: ${JSON.stringify(server.origin)} });
        const response = await context.post('/player/init?token=secret-query', { data: { uid: 'secret-uid' } });
        assert.equal((await response.json()).code, 0);
        await response.dispose();
        await context.dispose();
        const native = await fetch(${JSON.stringify(server.origin + '/nation/war')});
        assert.equal((await native.json()).code, 0);
      `, { PERF_RESPONSE_METRICS_FILE: file, PERF_RESPONSE_METRICS_BACKEND: server.origin }, true)
      assert.equal(result.code, 0)
      assert.equal(result.stderr, '')
      assert.equal(result.stdout, '')
      const text = await readFile(file, 'utf8')
      const records = parseResponseMetrics(text, ROUTES)
      assert.equal(records.length, 2)
      assert.deepEqual(records.map((row) => row.route).sort(), ['/nation/war', '/player/init'])
      assert.ok(records.every((row) => row.bytes === body.length && row.success))
      safeRows(records)
    })
  } finally { await server.close() }
})

test('hard process.exit with a no-headers request remains synchronous, exits nonzero, and prints only fixed diagnostics', async () => {
  let hangingRequests = 0
  const server = await fixture((request, reply) => {
    if (request.url.startsWith('/player/init')) { hangingRequests += 1; return }
    reply.end(envelope())
  })
  try {
    await temp(async (_, file) => {
      const result = await child(`
        import assert from 'node:assert/strict';
        const originalExit = process.exit;
        await import(${JSON.stringify(new URL('./playwright-response-body-metrics-preload.mjs', import.meta.url).href)});
        assert.equal(process.exit, originalExit);
        const { request } = await import('playwright');
        const context = await request.newContext({ baseURL: ${JSON.stringify(server.origin)} });
        void context.get('/player/init?token=secret-query', { timeout: 0 }).catch(() => {});
        await context.get('/nation/war');
        process.exit(0);
        console.log('secret-business-must-not-continue');
      `, { PERF_RESPONSE_METRICS_FILE: file, PERF_RESPONSE_METRICS_BACKEND: server.origin })
      assert.equal(hangingRequests, 1)
      assert.equal(result.code, 1)
      assert.equal(result.signal, null)
      assert.equal(result.stdout, '')
      assert.equal(result.stderr.trim(), '[perf-playwright-metrics] 采集不完整')
      safeRows(parseResponseMetrics(await readFile(file, 'utf8'), ROUTES))
    })
  } finally { await server.close() }
})

test('installed Playwright: real API/browser bodies, route fixtures, upstream fetch, verbs and closing lifecycle', { timeout: 60000 }, async (t) => {
  const body = envelope({ name: '铁誓', pad: 'x'.repeat(500), token: 'secret-response-token' })
  const compressed = gzipSync(body)
  const gateSeen = deferred()
  const gateRelease = deferred()
  const browserGateSeen = deferred()
  const browserGateRelease = deferred()
  const hits = []
  const require = createRequire(import.meta.url)
  // Resolve the optional test runtime before opening fixture servers. When CI forgot to install
  // the root gate dependencies, module resolution used to fail here after listen(), leaving the
  // servers alive and the Node test worker hung instead of reporting the missing prerequisite.
  const playwright = require('playwright')
  let server
  let foreign
  let metrics
  let records
  let browser
  const apis = []
  try {
    server = await fixture(async (request, reply) => {
      const url = new URL(request.url, 'http://fixture.invalid')
      hits.push({ path: url.pathname, method: request.method })
      if (url.searchParams.has('gate')) {
        const isBrowser = url.searchParams.get('gate') === 'browser'
        const seen = isBrowser ? browserGateSeen : gateSeen
        seen.resolve()
        await (isBrowser ? browserGateRelease : gateRelease).promise
      }
      if (url.pathname === '/document') {
        reply.setHeader('content-type', 'text/html')
        reply.end('<!doctype html><title>Metrics fixture</title>')
      } else if (url.searchParams.has('reject')) {
        reply.statusCode = 403
        reply.end(envelope({}, 0))
      } else if (url.searchParams.has('application')) reply.end(envelope({}, 1001))
      else {
        reply.setHeader('content-type', 'application/json')
        reply.setHeader('content-encoding', 'gzip')
        reply.setHeader('content-length', String(compressed.length))
        reply.end(request.method === 'HEAD' ? undefined : compressed)
      }
    })
    foreign = await fixture((request, reply) => reply.end(body))
    ;({ metrics, records } = collect(playwright, { backend: server.origin, drainTimeoutMs: 10000 }))
    await t.test('direct API verbs and compressed UTF-8 bytes; failed envelopes remain unsuccessful', async () => {
      const api = await playwright.request.newContext({ baseURL: server.origin })
      apis.push(api)
      const start = records.length
      for (const name of ['get', 'post', 'put', 'patch', 'delete', 'head']) {
        const actual = await api[name]('/player/init?token=secret-query')
        assert.deepEqual(await actual.body(), name === 'head' ? Buffer.alloc(0) : body)
        await actual.dispose()
      }
      await api.fetch('/player/init', { method: 'OPTIONS' })
      await api.get('/player/init?reject=1')
      await api.get('/player/init?application=1')
      await api.get('/player/secret-uid?token=secret-query')
      await api.get(`${foreign.origin}/player/init`)
      await api.dispose()
      const rows = records.slice(start)
      assert.equal(rows.length, 10)
      assert.deepEqual(rows.slice(0, 7).map((row) => row.method), ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
      assert.equal(rows[0].bytes, body.length)
      assert.notEqual(rows[0].bytes, compressed.length)
      assert.equal(rows[5].bytes, 0)
      assert.equal(rows[5].success, false)
      assert.equal(rows[7].status, 403)
      assert.equal(rows[7].success, false)
      assert.equal(rows[8].code, 1001)
      assert.equal(rows[8].success, false)
      assert.equal(rows[9].route, UNMATCHED_RESPONSE_ROUTE)
      safeRows(rows)
    })
    browser = await playwright.chromium.launch({ headless: true })
    const context = await browser.newContext({ baseURL: server.origin, serviceWorkers: 'block' })
    const page = await context.newPage()
    await page.goto(`${server.origin}/document`)
    await metrics.drain()
    await t.test('context.request and ordinary browser fetch retain the original readable body', async () => {
      const start = records.length
      const actual = await context.request.post('/nation/war')
      assert.deepEqual(await actual.body(), body)
      const text = await page.evaluate(() => fetch('/player/init').then((reply) => reply.text()))
      assert.equal(text, body.toString('utf8'))
      await metrics.drain()
      assert.equal(records.slice(start).filter((row) => row.route === '/player/init' && row.success).length, 1)
      assert.equal(records.slice(start).filter((row) => row.route === '/nation/war' && row.success).length, 1)
    })
    for (const owner of [context, page]) {
      await t.test(`${owner === page ? 'page' : 'context'}.route fulfill is excluded; unroute by original identity restores the backend`, async () => {
        const pattern = '**/player/init*'
        const handler = async (route) => route.fulfill({ json: { code: 0, data: 'secret-fixture' } })
        await owner.route(pattern, handler)
        const before = records.filter((row) => row.route === '/player/init').length
        const beforeHits = hits.length
        assert.equal(await page.evaluate(() => fetch('/player/init?fixture=1').then((reply) => reply.json()).then((json) => json.data)), 'secret-fixture')
        await metrics.drain()
        assert.equal(records.filter((row) => row.route === '/player/init').length, before)
        assert.equal(hits.length, beforeHits)
        await owner.unroute(pattern, handler)
        await page.evaluate(() => fetch('/player/init?real=1').then((reply) => reply.text()))
        await metrics.drain()
        assert.equal(records.filter((row) => row.route === '/player/init').length, before + 1)
      })
    }
    await t.test('route.fetch counts only the true upstream even when fulfill replaces the response', async () => {
      const before = records.length
      const beforeHits = hits.length
      await page.route('**/player/init*', async (route) => {
        const upstream = await route.fetch({ url: `${server.origin}/nation/war`, method: 'POST' })
        await route.fulfill({ response: upstream, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code: 0, data: 'secret-modified-fixture' }) })
        await upstream.dispose()
      })
      assert.equal(await page.evaluate(() => fetch('/player/init').then((reply) => reply.json()).then((json) => json.data)), 'secret-modified-fixture')
      await metrics.drain()
      const rows = records.slice(before)
      assert.deepEqual(rows, [{ route: '/nation/war', method: 'POST', status: 200, code: 0, bytes: body.length, success: true }])
      assert.deepEqual(hits.slice(beforeHits), [{ path: '/nation/war', method: 'POST' }])
      await page.unroute('**/player/init*')
    })
    await t.test('browser.newPage shortcut is observed without a separate newContext call', async () => {
      const shortcut = await browser.newPage({ serviceWorkers: 'block' })
      await shortcut.goto(`${server.origin}/document`)
      const before = records.filter((row) => row.route === '/player/init').length
      await shortcut.evaluate(() => fetch('/player/init').then((reply) => reply.text()))
      await shortcut.close()
      assert.equal(records.filter((row) => row.route === '/player/init').length, before + 1)
    })
    await t.test('real no-headers API request completes before dispose releases its body storage', async () => {
      const api = await playwright.request.newContext({ baseURL: server.origin })
      apis.push(api)
      const before = records.length
      const fetching = api.get('/player/init?gate=1')
      await gateSeen.promise
      let closed = false
      const closing = api.dispose({ reason: 'secret-dispose' }).then(() => { closed = true })
      await turn()
      assert.equal(closed, false)
      assert.ok(metrics.pendingCount > 0)
      gateRelease.resolve()
      await Promise.all([fetching, closing])
      assert.ok(records.slice(before).some((row) => row.route === '/player/init' && row.bytes === body.length && row.success))
    })
    await t.test('real browser no-headers request is drained before context.close', async () => {
      const closingContext = await browser.newContext({ serviceWorkers: 'block' })
      const trace = []
      closingContext.on('request', () => trace.push({ stage: 'request', closed: closingContext.isClosed(), pending: metrics.pendingCount }))
      closingContext.on('requestfailed', () => trace.push('requestfailed'))
      closingContext.on('close', () => trace.push('close'))
      closingContext.on('response', () => trace.push('response'))
      const closingPage = await closingContext.newPage()
      await closingPage.goto(`${server.origin}/document`)
      await metrics.drain()
      const before = records.filter((row) => row.route === '/player/init').length
      // The loopback server can see bytes before the remote browser's request event reaches
      // Node. Anchor this no-headers test at that earliest public observation, not HTTP timing.
      const sent = closingContext.waitForEvent('request', { predicate: (request) => request.url().endsWith('?gate=browser') })
      const fetching = closingPage.evaluate(() => fetch('/player/init?gate=browser').then((reply) => reply.text()))
      // close may race the page's JS promise after the sampled body has finished. Keep its
      // original outcome, but do not mistake that business cancellation for sampler failure.
      const outcome = Promise.allSettled([fetching])
      await Promise.all([browserGateSeen.promise, sent])
      let closed = false
      trace.push({ stage: 'close-start', closed: closingContext.isClosed(), pending: metrics.pendingCount })
      const closing = closingContext.close().then(() => { closed = true })
      await turn()
      assert.equal(closed, false)
      assert.ok(metrics.pendingCount > 0)
      browserGateRelease.resolve()
      await closing
      await outcome
      assert.equal(records.filter((row) => row.route === '/player/init').length, before + 1)
      assert.equal(records.filter((row) => row.route === '/player/init').at(-1).bytes, body.length, JSON.stringify(trace))
    })
    await context.close()
    await browser.close()
    browser = undefined
    assert.equal(metrics.pendingCount, 0)
    assert.equal(metrics.errorCount, 0)
    safeRows(records)
  } finally {
    gateRelease.resolve()
    browserGateRelease.resolve()
    // Every temporary fixture and Playwright owner created by this test is closed here.
    try { await Promise.all(apis.map((api) => api.dispose())) } finally {
      try { if (browser) await browser.close() } finally {
        await Promise.all([server, foreign].filter(Boolean).map((owner) => owner.close()))
      }
    }
  }
})
