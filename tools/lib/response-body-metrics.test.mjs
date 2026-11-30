import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { measureResponseBody, createResponseRouteMatcher, createFetchMetricsCollector,
  parseResponseMetrics, summarizeResponseMetrics, UNMATCHED_RESPONSE_ROUTE } from './response-body-metrics.mjs'

const BACKEND = 'http://127.0.0.1:19001'
const ROUTES = ['/player/init', '/nation/war', '/nation/war/declare']
const envelope = (data = { title: '铁誓' }, code = 0) => Buffer.from(JSON.stringify({ code, data }), 'utf8')
const measure = (body, status = 200, route = ROUTES[0]) => measureResponseBody({ route, method: 'POST', status,
  readBody: async () => body })
const summary = (records, budgetBytes = 20480) => summarizeResponseMetrics(records, { routes: ROUTES, budgetBytes })

// 实际 UTF-8 字节数，不是 JS string.length；视图的 offset 也必须被尊重。
test('UTF-8 multibyte response uses actual byte length and returns only six safe fields', async () => {
  const body = envelope({ name: '列王纪·铁誓', authToken: 'never-persist-this' })
  const record = await measure(body)
  assert.ok(body.length > body.toString('utf8').length)
  assert.deepEqual(record, { route: ROUTES[0], method: 'POST', status: 200, code: 0,
    bytes: body.length, success: true })
  assert.ok(!JSON.stringify(record).includes('never-persist-this'))
  const padded = Buffer.concat([Buffer.from('prefix'), body, Buffer.from('suffix')])
  assert.deepEqual(await measure(padded.subarray(6, 6 + body.length)), record)
  assert.deepEqual(await measure(Uint8Array.from(body).buffer), record)
})

for (const [name, body, status, expectedCode] of [
  ['HTTP rejection with code zero', envelope({}, 0), 403, 0],
  ['HTTP redirect with code zero', envelope({}, 0), 302, 0],
  ['HTTP 200 application rejection', envelope({}, 1001), 200, 1001],
  ['string code zero', Buffer.from('{"code":"0"}'), 200, null],
  ['missing code', Buffer.from('{"data":{}}'), 200, null],
  ['invalid JSON', Buffer.from('not-json'), 200, null],
  ['empty body', Buffer.alloc(0), 200, null],
  ['JSON null', Buffer.from('null'), 200, null],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"code":0,"data":"'), Buffer.from([0xff]), Buffer.from('"}')]), 200, null],
]) {
  test(`${name} is not a successful payload or covered path`, async () => {
    const record = await measure(body, status)
    assert.equal(record.success, false)
    assert.equal(record.code, expectedCode)
    assert.equal(record.bytes, body.length)
    const report = summary([record])
    assert.equal(report.successfulResponses, 0)
    assert.equal(report.rejectedResponses, 1)
    assert.deepEqual(report.payloadByPath, [])
    assert.deepEqual(report.unmeasured, [...ROUTES].sort())
    assert.ok(report.failures.some((failure) => failure.includes('没有真实成功响应')))
  })
}

test('body read failure stays unmeasured and cannot borrow a content-length header', async () => {
  const record = await measureResponseBody({ route: ROUTES[0], method: 'GET', status: 200,
    headers: { 'content-length': '10' },
    readBody: async () => { throw new Error('private body read failure') } })
  assert.equal(record.bytes, null)
  assert.equal(record.code, null)
  assert.equal(record.success, false)
  assert.ok(!JSON.stringify(record).includes('private'))
  assert.equal(summary([record]).rejectedByPath[0].unreadableBodies, 1)
  assert.ok(summary([record]).failures.length > 0)
  assert.equal((await measure('not actual bytes')).bytes, null)
})

test('configured budget remains inclusive at 20480 bytes and fails at 20481, even for rejected bodies', async () => {
  const seed = envelope({ pad: '' })
  const sized = (bytes, code = 0) => {
    const base = envelope({ pad: '' }, code)
    return envelope({ pad: 'a'.repeat(bytes - base.length) }, code)
  }
  assert.ok(seed.length < 20480)
  const exact = summary([await measure(sized(20480))])
  assert.equal(exact.maxPayloadBytes, 20480)
  assert.equal(exact.payloadByPath[0].overBudget, false)
  assert.deepEqual(exact.failures, [])
  const over = summary([await measure(sized(20481))])
  assert.equal(over.payloadByPath[0].overBudget, true)
  assert.ok(over.failures.some((failure) => failure.includes('20481B > 20480B')))
  const rejected = summary([await measure(seed), await measure(sized(20481, 1001))])
  assert.equal(rejected.successfulResponses, 1)
  assert.equal(rejected.payloadByPath[0].maxBytes, seed.length)
  assert.equal(rejected.maxPayloadBytes, 20481)
  assert.ok(rejected.failures.some((failure) => failure.includes('20481B > 20480B')))
})

test('successful route samples merge by path while rejection-only routes remain unmeasured', async () => {
  const records = [await measure(envelope({ pad: 'aaa' })), await measure(envelope({ pad: 'a' })),
    await measure(envelope({ pad: 'aa' })), await measure(envelope({}, 1001), 200, ROUTES[1])]
  const fromFile = parseResponseMetrics(records.map((record) => JSON.stringify(record)).join('\n'), ROUTES)
  const report = summary(fromFile)
  assert.equal(report.payloadByPath.length, 1)
  assert.equal(report.payloadByPath[0].responses, 3)
  assert.equal(report.payloadByPath[0].medianBytes, envelope({ pad: 'aa' }).length)
  assert.deepEqual(report.unmeasured, ROUTES.slice(1))
  assert.equal(report.rejectedByPath[0].applicationRejected, 1)
  assert.ok(summary([]).failures.length > 0)
})

test('metric imports reject forged success, legacy fallback rows and secret-bearing fields', async () => {
  const valid = await measure(envelope())
  for (const invalid of [
    { ...valid, status: 403 }, { ...valid, code: 1001 }, { ...valid, bytes: 0 },
    { ...valid, bytes: null }, { ...valid, bytes: -1 }, { ...valid, bytes: 2.5 },
    { ...valid, route: '/player/init?uid=private' }, { ...valid, route: '/player/private-uid' },
    { ...valid, token: 'private' }, { ...valid, body: 'private' },
    { path: ROUTES[0], status: 200, bytes: 12 },
  ]) {
    assert.throws(() => parseResponseMetrics(JSON.stringify(invalid), ROUTES), /JSONL at line 1/)
  }
  assert.throws(() => parseResponseMetrics('{private', ROUTES), /JSONL at line 1/)
  assert.deepEqual(parseResponseMetrics('\r\n', ROUTES), [])
})

test('route matcher strips query/hash and excludes UID segments, unrelated origins and redirects', () => {
  const match = createResponseRouteMatcher(BACKEND, ROUTES)
  assert.equal(match(`${BACKEND}/player/init?uid=private&token=private#private`), ROUTES[0])
  for (const url of [`${BACKEND}/player/private-uid`, 'http://127.0.0.1:19002/player/init',
    'http://127.0.0.1:19001.evil.invalid/player/init', 'http://user:private@127.0.0.1:19001/player/init', 'invalid']) {
    assert.equal(match(url), null)
  }
  assert.throws(() => createResponseRouteMatcher(`${BACKEND}/api`, ROUTES))
  assert.throws(() => createResponseRouteMatcher(`${BACKEND}?token=private`, ROUTES))
})

test('fetch collector forwards exact arguments and returns original readable response, never headers', async () => {
  const body = envelope({ title: '真实动作', token: 'private-response-token' })
  const response = new Response(body, { status: 200, headers: { 'content-length': '1', authorization: 'private' } })
  const records = []
  const input = new URL(`${BACKEND}/player/init?uid=private&authToken=private`)
  const init = { method: 'POST', body: '{"uid":"private"}', headers: { authorization: 'Bearer private' } }
  let received
  const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
    fetchImpl: async (...args) => { received = args; return response }, onRecord: (record) => records.push(record) })
  const actual = await collector.fetch(input, init)
  assert.equal(actual, response)
  assert.equal(received[0], input)
  assert.equal(received[1], init)
  assert.equal(actual.bodyUsed, false)
  assert.deepEqual(Buffer.from(await actual.arrayBuffer()), body)
  await collector.drain()
  assert.equal(records.length, 1)
  assert.equal(records[0].bytes, body.length)
  assert.equal(records[0].method, 'POST')
  assert.equal(records[0].success, true)
  assert.ok(!JSON.stringify(records).includes('private'))
  assert.equal(collector.pendingCount, 0)
  assert.equal(collector.errorCount, 0)
})

test('fetch request method uses init override without consuming the request', async () => {
  const request = new Request(`${BACKEND}/nation/war`, { method: 'POST', body: 'unchanged' })
  const records = []
  const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
    fetchImpl: async () => new Response(envelope()), onRecord: (record) => records.push(record) })
  await collector.fetch(request)
  await collector.fetch(request, { method: 'PATCH' })
  await collector.drain()
  assert.equal(request.bodyUsed, false)
  assert.deepEqual(records.map((record) => record.method).sort(), ['PATCH', 'POST'])
})

test('clone failure and clone read failure remain unsuccessful without blocking original response', async () => {
  for (const clone of [() => { throw new Error('private clone failure') },
    () => ({ arrayBuffer: async () => { throw new Error('private read failure') } })]) {
    const response = new Response(envelope(), { headers: { 'content-length': '12' } })
    response.clone = clone
    const records = []
    const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
      fetchImpl: async () => response, onRecord: (record) => records.push(record) })
    assert.equal(await collector.fetch(`${BACKEND}/nation/war`), response)
    assert.equal((await response.json()).code, 0)
    await collector.drain()
    assert.equal(records[0].bytes, null)
    assert.equal(records[0].success, false)
  }
})

test('fetch rejection remains the original error and produces no fictitious body metric', async () => {
  const failure = new Error('original fetch failure')
  const records = []
  const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
    fetchImpl: async () => { throw failure }, onRecord: (record) => records.push(record) })
  await assert.rejects(collector.fetch(`${BACKEND}/player/init`), (error) => error === failure)
  await collector.drain()
  assert.deepEqual(records, [])
})

test('non-bound, foreign and redirected responses are not misattributed to a client route', async () => {
  for (const [url, redirected, responseUrl] of [
    [`${BACKEND}/player/private-uid`, false, ''], ['http://127.0.0.1:19002/player/init', false, ''],
    [`${BACKEND}/player/init`, true, `${BACKEND}/nation/war`],
    [`${BACKEND}/player/init`, false, 'http://127.0.0.1:19002/player/init'],
  ]) {
    const response = new Response(envelope())
    Object.defineProperties(response, { redirected: { value: redirected }, url: { value: responseUrl } })
    response.clone = () => { assert.fail('excluded response body must not be read') }
    const records = []
    const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
      fetchImpl: async () => response, onRecord: (record) => records.push(record) })
    assert.equal(await collector.fetch(url), response)
    await collector.drain()
    assert.deepEqual(records, [])
  }
})

test('sink errors are observable but do not replace a successful business response', async () => {
  const response = new Response(envelope())
  let errors = 0
  const collector = createFetchMetricsCollector({ backend: BACKEND, routes: ROUTES,
    fetchImpl: async () => response, onRecord: () => { throw new Error('private sink failure') },
    onError: () => { errors += 1 } })
  assert.equal(await collector.fetch(`${BACKEND}/player/init`), response)
  await collector.drain()
  assert.equal(errors, 1)
  assert.equal(collector.errorCount, 1)
  assert.equal((await response.json()).code, 0)
})

test('preloader is inactive without explicit opt-in', () => {
  const url = new URL('./response-body-metrics-preload.mjs', import.meta.url).href
  const env = { ...process.env }
  delete env.PERF_RESPONSE_METRICS_FILE
  delete env.NODE_OPTIONS
  execFileSync(process.execPath, ['--input-type=module', '-e',
    `const original = globalThis.fetch; await import(${JSON.stringify(url)}); if (globalThis.fetch !== original) throw new Error('unexpected fetch replacement')`], { env })
})

test('server-only and anonymized unknown routes retain the budget without inflating client coverage', async () => {
  const allRoutes = [...ROUTES, '/config/table', UNMATCHED_RESPONSE_ROUTE]
  const body = envelope({ pad: 'x'.repeat(20480) })
  const records = [await measure(body, 200, '/config/table')]
  const collector = createFetchMetricsCollector({ backend: BACKEND, routes: allRoutes, includeUnmatched: true,
    fetchImpl: async () => new Response(body), onRecord: (record) => records.push(record) })
  await collector.fetch(`${BACKEND}/player/private-uid?token=private`)
  await collector.drain()
  assert.equal(records[1].route, UNMATCHED_RESPONSE_ROUTE)
  assert.ok(!JSON.stringify(records).includes('private'))
  const report = summarizeResponseMetrics(records, { routes: allRoutes, coverageRoutes: ROUTES, budgetBytes: 20480 })
  assert.deepEqual(report.unmeasured, [...ROUTES].sort())
  assert.equal(report.payloadByPath.length, 2)
  assert.ok(report.failures.some((failure) => failure.includes('> 20480B')))
})

test('opt-in preloader writes safe JSONL from real entry wiring using an in-memory file sink', () => {
  const url = new URL('./response-body-metrics-preload.mjs', import.meta.url).href
  const env = { ...process.env, PERF_RESPONSE_METRICS_FILE: 'pure-test-no-file.jsonl', PERF_RESPONSE_METRICS_BACKEND: BACKEND }
  delete env.NODE_OPTIONS
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import assert from 'node:assert/strict';
    const writes = [];
    let recordWritten;
    const written = new Promise((resolve) => { recordWritten = resolve });
    fs.appendFileSync = (file, text) => { writes.push(text); if (text) recordWritten() };
    syncBuiltinESMExports();
    const body = JSON.stringify({ code: 0, data: { name: '铁誓', token: 'private-response' } });
    globalThis.fetch = async () => new Response(body, { headers: { 'content-length': '1' } });
    await import(${JSON.stringify(url)});
    const response = await fetch(${JSON.stringify(`${BACKEND}/player/init?uid=private&token=private`)});
    assert.equal(response.bodyUsed, false);
    assert.equal((await response.json()).data.token, 'private-response');
    await written;
    assert.equal(writes.length, 2);
    const record = JSON.parse(writes[1]);
    assert.equal(record.route, '/player/init');
    assert.equal(record.success, true);
    assert.equal(record.bytes, Buffer.byteLength(body));
    assert.equal(Object.keys(record).length, 6);
    assert.ok(!writes[1].includes('private'));
  `], { env })
})

test('forced process.exit with unfinished clone collection is reported as incomplete rather than green', () => {
  const url = new URL('./response-body-metrics-preload.mjs', import.meta.url).href
  const env = { ...process.env, PERF_RESPONSE_METRICS_FILE: 'pure-test-no-file.jsonl', PERF_RESPONSE_METRICS_BACKEND: BACKEND }
  delete env.NODE_OPTIONS
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.appendFileSync = () => {};
    syncBuiltinESMExports();
    globalThis.fetch = async () => {
      const response = new Response('{"code":0}');
      response.clone = () => ({ arrayBuffer: () => new Promise(() => {}) });
      return response;
    };
    await import(${JSON.stringify(url)});
    await fetch(${JSON.stringify(`${BACKEND}/player/init`)});
    process.exit(0);
  `], { env, encoding: 'utf8' })
  assert.equal(child.status, 1)
  assert.match(child.stderr, /采集不完整：未完成 1 条/)
})

test('runtime entry points cannot regress to content-length fallback or raw status coverage', () => {
  const perf = readFileSync(new URL('../verify-perf-runtime.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(perf, /resp\.headers\(\).*content-length/)
  assert.match(perf, /measureResponseBody\(/)
  assert.match(perf, /summarizeResponseMetrics\(/)
  assert.match(perf, /PERF_RESPONSE_METRICS_FILES/)
  assert.match(perf, /successfulResponses/)
})
