import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CITY_STATE_OUTPUT_FILES,
  CityStateRequestError,
  DEFAULT_CITY_STATE_OUT,
  captureCityStateRequestFailure,
  captureCityStateResponse,
  cleanupCityStateResources,
  cityStateReceiptFailures,
  createCityStatePost,
  resolveCityStateOutput,
} from './city-state-evidence.mjs'

function temporaryRoot() {
  return mkdtempSync(path.join(os.tmpdir(), 'ironoath-city-state-evidence-'))
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true })
}

test('连续建造探针在启动前拒绝覆盖每一种既有证据，首红内容保持不变', () => {
  const root = temporaryRoot()
  const script = fileURLToPath(new URL('../verify-city-build-many.mjs', import.meta.url))
  try {
    for (const name of ['08-two-buildings-queued.png', '09-two-buildings-done.png', 'multi-building-failure.png', 'multi-building-report.json']) {
      const output = path.join(root, name.replaceAll('.', '-'))
      mkdirSync(output)
      const evidence = path.join(output, name)
      writeFileSync(evidence, 'first failure evidence')
      const result = spawnSync(process.execPath, [script], {
        cwd: root,
        env: { ...process.env, CITY_MANY_OUT: output, BACKEND_ORIGIN: 'http://127.0.0.1:1' },
        encoding: 'utf8', timeout: 10_000,
      })
      assert.equal(result.error, undefined)
      assert.equal(result.status, 2)
      assert.match(result.stderr, /拒绝覆盖既有证据/)
      assert.equal(readFileSync(evidence, 'utf8'), 'first failure evidence')
    }
  } finally { cleanup(root) }
})

function mockResponse({ status = 200, body = { code: 0 }, contentType = 'application/json' } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => name.toLowerCase() === 'content-type' ? contentType : null },
    text: async () => raw,
  }
}

test('默认保留旧目录，相对/绝对自定义目录都归一化', () => {
  const cwd = path.join(os.tmpdir(), 'city-state-project')
  assert.equal(resolveCityStateOutput({ cwd }), path.resolve(cwd, DEFAULT_CITY_STATE_OUT))
  assert.equal(resolveCityStateOutput({ cwd, value: 'evidence/run-1' }), path.resolve(cwd, 'evidence/run-1'))

  const absolute = path.resolve(os.tmpdir(), 'city-state-output-absolute')
  assert.equal(resolveCityStateOutput({ cwd, value: absolute }), absolute)
})

test('拒绝根目录、项目根、路径回跳、盘符相对路径及受保护构建产物', () => {
  const cwd = path.join(os.tmpdir(), 'city-state-project')
  const protectedPath = path.resolve(cwd, 'client/build/web-mobile')
  for (const value of ['.', '..\\outside', 'a/../outside', 'C:relative']) {
    assert.throws(() => resolveCityStateOutput({ cwd, value, protectedPaths: [protectedPath] }), /STATE_PROBE_OUT/)
  }
  assert.throws(() => resolveCityStateOutput({ cwd, value: path.parse(cwd).root }), /STATE_PROBE_OUT/)
  assert.throws(() => resolveCityStateOutput({ cwd, value: 'client/build/web-mobile/run', protectedPaths: [protectedPath] }),
    /受保护产物目录/)
})

test('目标目录已有任一探针产物时拒绝覆盖，并拒绝目录路径实际为文件', () => {
  const root = temporaryRoot()
  try {
    const output = path.join(root, 'output')
    mkdirSync(output)
    const existingArtifact = path.join(output, CITY_STATE_OUTPUT_FILES[1])
    writeFileSync(existingArtifact, 'old evidence', { flag: 'wx' })
    assert.throws(() => resolveCityStateOutput({ cwd: root, value: 'output' }), /会覆盖既有探针产物/)
    assert.equal(readFileSync(existingArtifact, 'utf8'), 'old evidence')

    const filePath = path.join(root, 'not-a-directory')
    writeFileSync(filePath, 'fixture')
    assert.throws(() => resolveCityStateOutput({ cwd: root, value: filePath }), /不是目录/)
  } finally {
    cleanup(root)
  }
})

test('POST 成功时保留原 JSON envelope，并完整记录请求方法、路径、HTTP 与 requestId', async () => {
  const receipts = []
  const envelope = { code: 0, data: { playerId: 'fixture-only' } }
  let calls = 0
  const post = createCityStatePost({ backend: 'http://127.0.0.1:8765', receipts,
    fetchImpl: async (url, init) => {
      calls += 1
      assert.equal(url, 'http://127.0.0.1:8765/player/init')
      assert.equal(init.method, 'POST')
      assert.equal(JSON.parse(init.body).requestId, 'init-fixture-1')
      return mockResponse({ body: envelope })
    } })

  assert.deepEqual(await post('/player/init', { requestId: 'init-fixture-1' }), envelope)
  assert.equal(calls, 1)
  assert.deepEqual(receipts[0], {
    method: 'POST', path: '/player/init', httpStatus: 200, ok: true,
    requestId: 'init-fixture-1', businessCode: 0, responseJson: true,
    nonJson: null, networkError: null, error: null,
  })
})

test('负控：旧 JSON-only 判定会接受 HTTP 503/code 0；新 POST 必须失败且留完整回执', async () => {
  const receipts = []
  const response = mockResponse({ status: 503, body: { code: 0, data: { playerId: 'fixture-only' } } })

  // 旧逻辑只取 response.json()，完全忽略 HTTP 状态，所以本反例确实能被旧分类误判为绿。
  const legacyEnvelope = JSON.parse(await response.text())
  assert.equal(legacyEnvelope.code, 0)
  const post = createCityStatePost({ backend: 'http://127.0.0.1:8765', receipts,
    fetchImpl: async () => response })

  await assert.rejects(post('/player/init', { requestId: 'negative-control-503' }), error => {
    assert.ok(error instanceof CityStateRequestError)
    assert.equal(error.receipt.httpStatus, 503)
    return true
  })
  assert.equal(receipts.length, 1, '失败请求也必须保留一条证据')
  assert.equal(receipts[0].requestId, 'negative-control-503')
  assert.equal(receipts[0].businessCode, 0)
  assert.equal(receipts[0].ok, false)
  assert.equal(receipts[0].error.type, 'http-error')
  assert.equal(cityStateReceiptFailures(receipts).length, 1)
})

test('非 JSON 响应保留 HTTP/content-type/请求ID，并作为首个失败抛出', async () => {
  const receipts = []
  const post = createCityStatePost({ backend: 'http://127.0.0.1:8765', receipts,
    fetchImpl: async () => mockResponse({ status: 502, body: '<html>proxy error</html>', contentType: 'text/html' }) })
  await assert.rejects(post('/city/upgrade', { requestId: 'non-json-2' }), /非 JSON 响应/)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].method, 'POST')
  assert.equal(receipts[0].path, '/city/upgrade')
  assert.equal(receipts[0].httpStatus, 502)
  assert.equal(receipts[0].ok, false)
  assert.equal(receipts[0].requestId, 'non-json-2')
  assert.equal(receipts[0].responseJson, false)
  assert.equal(receipts[0].nonJson.contentType, 'text/html')
  assert.equal(receipts[0].nonJson.responseBytes, Buffer.byteLength('<html>proxy error</html>'))
})

test('网络失败只调用一次，并将 requestId 与网络错误留在证据中', async () => {
  const receipts = []
  let calls = 0
  const networkFailure = new TypeError('fetch failed (offline fixture)')
  const post = createCityStatePost({ backend: 'http://127.0.0.1:8765', receipts,
    fetchImpl: async () => { calls += 1; throw networkFailure } })
  await assert.rejects(post('/city/upgrade', { requestId: 'network-error-3' }), error => error === networkFailure)
  assert.equal(calls, 1, '业务写入失败不得自动重发')
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].requestId, 'network-error-3')
  assert.equal(receipts[0].httpStatus, null)
  assert.equal(receipts[0].ok, null)
  assert.deepEqual(receipts[0].networkError, { name: 'TypeError', message: 'fetch failed (offline fixture)' })
})

test('Playwright POST 响应与失败请求都按 requestId 归档；预期拦截列表不报红', async () => {
  const receipts = []
  const request = {
    method: () => 'POST',
    url: () => 'http://127.0.0.1:8765/city/cancel?trace=fixture',
    postDataJSON: () => ({ requestId: 'cancel-ui-4', buildingId: 'fixture-building' }),
    headers: () => ({}),
  }
  const response = {
    request: () => request,
    url: request.url,
    status: () => 200,
    ok: () => true,
    text: async () => JSON.stringify({ code: 0, data: { buildingId: 'fixture-building' } }),
  }
  const captured = await captureCityStateResponse(response, receipts)
  assert.equal(captured.source, 'playwright')
  assert.equal(captured.requestId, 'cancel-ui-4')
  assert.equal(captured.path, '/city/cancel')
  assert.equal(captured.businessCode, 0)

  const failedListRequest = { ...request,
    url: () => 'http://127.0.0.1:8765/city/list',
    postDataJSON: () => ({ requestId: 'list-fixture-5' }),
  }
  const deliberateAbort = captureCityStateRequestFailure(failedListRequest, new Error('route aborted'), receipts,
    { expected: true })
  assert.equal(deliberateAbort.expected, true)
  assert.equal(deliberateAbort.requestId, 'list-fixture-5')
  assert.deepEqual(cityStateReceiptFailures(receipts), [])

  const failedWrite = captureCityStateRequestFailure(request, new Error('net::ERR_CONNECTION_RESET'), receipts)
  assert.equal(failedWrite.requestId, 'cancel-ui-4')
  assert.equal(cityStateReceiptFailures(receipts).length, 1)
})

test('Playwright 响应读取失败与非 JSON 分开分类，HTTP 503/code 0 仍为失败', async () => {
  const receipts = []
  const request = {
    method: () => 'POST',
    url: () => 'http://127.0.0.1:8765/city/cancel',
    postDataJSON: () => ({ requestId: 'cancel-ui-body-6', buildingId: 'fixture-building' }),
    headers: () => ({}),
  }
  const httpFailure = await captureCityStateResponse({
    request: () => request,
    url: request.url,
    status: () => 503,
    ok: () => false,
    headers: () => ({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify({ code: 0 }),
  }, receipts)
  assert.equal(httpFailure.source, 'playwright')
  assert.equal(httpFailure.httpStatus, 503)
  assert.equal(httpFailure.businessCode, 0)
  assert.equal(httpFailure.responseJson, true)
  assert.equal(cityStateReceiptFailures([httpFailure]).length, 1)

  const bodyFailure = await captureCityStateResponse({
    request: () => request,
    url: request.url,
    status: () => 200,
    ok: () => true,
    text: async () => { throw new Error('body stream fixture failure') },
  }, receipts)
  assert.equal(bodyFailure.responseJson, false)
  assert.equal(bodyFailure.nonJson, null)
  assert.deepEqual(bodyFailure.networkError, { name: 'Error', message: 'body stream fixture failure' })
  assert.equal(bodyFailure.error.type, 'response-body-error')
  assert.equal(cityStateReceiptFailures([bodyFailure]).length, 1)
  assert.equal(receipts.length, 2)
})

test('清理只处理本轮显式拥有的资源，逐项尽力执行并返回错误', async () => {
  const calls = []
  const resources = {
    page: {
      unroute: async (pattern, handler) => { calls.push(['unroute', pattern, handler]) },
      close: async () => { calls.push(['page']) },
    },
    context: { close: async () => { calls.push(['context']); throw new Error('context close fixture') } },
    browser: { close: async () => { calls.push(['browser']) } },
    preview: { close: async () => { calls.push(['preview']) } },
    routeInstalled: true,
    route: { pattern: '**/city/list*', handler: 'owned-route-handler' },
  }

  const errors = await cleanupCityStateResources(resources)
  assert.deepEqual(calls, [
    ['unroute', '**/city/list*', 'owned-route-handler'], ['page'], ['context'], ['browser'], ['preview'],
  ])
  assert.equal(resources.routeInstalled, false)
  assert.deepEqual(errors, [{ resource: 'context', name: 'Error', message: 'context close fixture' }])
})

test('路由解除失败仍关闭本轮 page/context/browser/preview，并保留清理失败证据', async () => {
  const calls = []
  const resources = {
    page: {
      unroute: async () => { calls.push('unroute'); throw new Error('unroute fixture failure') },
      close: async () => { calls.push('page') },
    },
    context: { close: async () => { calls.push('context') } },
    browser: { close: async () => { calls.push('browser') } },
    preview: { close: async () => { calls.push('preview') } },
    routeInstalled: true,
    route: { pattern: '**/city/list*', handler: 'owned-route-handler' },
  }

  const errors = await cleanupCityStateResources(resources)
  assert.deepEqual(calls, ['unroute', 'page', 'context', 'browser', 'preview'])
  assert.equal(resources.routeInstalled, false, '成功关闭拥有的 page 后其路由也已失效')
  assert.deepEqual(errors, [{ resource: 'route', name: 'Error', message: 'unroute fixture failure' }])
})
