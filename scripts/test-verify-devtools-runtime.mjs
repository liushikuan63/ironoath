import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const verify = fileURLToPath(new URL('../tools/verify-devtools-runtime.mjs', import.meta.url))
const params = { platform: 'wechat', started: 'true', clientVersion: '1.0', attemptedPanels: '2', mountedPanels: '2', bootMs: '1' }
const first = 'Error\n  at ide://helper/boot.js\n'
const product = '  at game/city.js'
const row = { traceId: 'c1', message: 'Error', clientVersion: '1.0', serverTs: 42, stackChars: first.length + product.length }
const recent = { total: 1, listed: 1, crashes: [row] }
const empty = { total: 0, listed: 0, crashes: [] }

async function run({ index = recent, detail, boot = params, indexCode = 0, status = 200 }) {
  const offsets = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const reply = (data, code = 0, http = 200) => {
      res.writeHead(http, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify({ code, data }))
    }
    switch (url.pathname) {
      case '/ops/track/recent': {
        const eventName = url.searchParams.get('name')
        const events = eventName === 'boot_check' ? [{ params: boot }] : []
        return reply({ eventName, events, listed: events.length, total: events.length })
      }
      case '/ops/crash/dashboard':
        return reply({ rows: [] })
      case '/ops/crash/recent':
        return reply(index, indexCode, status)
      case '/ops/crash/detail': {
        const offset = Number(req.headers['x-crash-stack-offset'] ?? 0)
        offsets.push(offset)
        if (offsets.length > 2 || url.searchParams.get('traceId') !== row.traceId) return reply(null, 1001)
        const part = detail(offset)
        if (part.next !== undefined) res.setHeader('X-Crash-Stack-Next', String(part.next))
        return reply({ ...row, stack: part.stack, ...part.fields }, part.code)
      }
      default:
        return reply(null, 1001, 404)
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const backend = 'http://127.0.0.1:' + server.address().port
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [verify], {
      env: { ...process.env, DEVTOOLS_BACKEND: backend, DEVTOOLS_OPS_TOKEN: 'test-only' }, timeout: 10000,
    })
    return { code: 0, stdout, offsets }
  } catch (e) {
    if (e.code !== 1 && e.code !== 2) throw e
    return { code: e.code, stdout: e.stdout, stderr: e.stderr, offsets }
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

const head = { stack: first + '...(服务端截断，原长 ' + row.stackChars + ' 字符)', next: first.length }

test('空页合法，单页完整 IDE 栈仍是噪音', async () => {
  assert.equal((await run({ index: empty })).code, 0)
  const result = await run({ index: { ...recent, crashes: [{ ...row, stackChars: first.length }] },
    detail: () => ({ stack: first }) })
  assert.equal(result.code, 0)
  assert.match(result.stdout, /IDE 本地服务/)
})

test('索引读失败、缺行、重复行或启动版本缺失都无法证明无崩溃', async () => {
  for (const options of [
    { index: null, indexCode: 1001 }, { index: empty, status: 503 }, { index: empty, indexCode: 1001 },
    { index: { ...empty, total: 1 } }, { index: { ...empty, listed: 1 } },
    { index: { ...recent, crashes: [{}] } }, { boot: { ...params, clientVersion: undefined }, index: empty },
    { index: { total: 2, listed: 2, crashes: [row, row] }, detail: () => ({ stack: first + '  at ide://app.js' }) },
  ]) {
    const result = await run(options)
    assert.equal(result.code, 2, JSON.stringify(options))
    assert.match(result.stderr, /ERROR/)
  }
})

test('同版本非 IDE 帧只在续页时也要判红，同长度的 IDE 尾帧仍判绿', async () => {
  for (const tail of [product, '  at ide://app.js']) {
    assert.equal(tail.length, product.length)
    const result = await run({ detail: offset => offset ? { stack: tail } : head })
    assert.deepEqual(result.offsets, [0, first.length])
    assert.equal(result.code, tail === product ? 1 : 0)
    assert.match(result.stdout, tail === product ? /产品自己的 1 条/ : /IDE 本地服务/)
  }
})

test('缺页、短读、续读不前进、截断标记不符、记录被替换均报错', async () => {
  for (const part of [
    { stack: first }, { stack: first, next: first.length }, { ...head, next: 0 },
    { ...head, next: row.stackChars }, { ...head, next: 'NaN' }, { ...head, code: 1001 },
    { ...head, fields: { traceId: 'other' } }, { ...head, fields: { serverTs: 43 } },
    { ...head, fields: { clientVersion: '2.0' } },
  ]) {
    const result = await run({ detail: () => part })
    assert.equal(result.code, 2, JSON.stringify(part))
    assert.ok(result.offsets.length <= 2)
  }
})

test('丢失续读头且截断标记与缺失尾帧等长时，不能判为完整 IDE 栈', async () => {
  const marker = '...(服务端截断，原长 ' + row.stackChars + ' 字符)'
  const tail = product.padEnd(marker.length)
  const stackChars = first.length + tail.length
  const index = { ...recent, crashes: [{ ...row, stackChars }] }
  const stack = first + '...(服务端截断，原长 ' + stackChars + ' 字符)'
  assert.equal(stack.length, stackChars)
  const missing = await run({ index, detail: () => ({ stack }) })
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /续读/)
  assert.deepEqual(missing.offsets, [0])
  const complete = await run({ index, detail: offset => offset ? { stack: tail } : { stack, next: first.length } })
  assert.equal(complete.code, 1)
  assert.match(complete.stdout, /产品自己的 1 条/)
  assert.deepEqual(complete.offsets, [0, first.length])
})

test('历史崩溃未记版本、版本为空白或类型错误时不能当作其他版本跳过', async () => {
  for (const clientVersion of [undefined, null, '', '  ', 1]) {
    const index = { ...recent, crashes: [{ ...row, clientVersion }] }
    const missing = await run({ index, detail: () => ({ stack: first + product }) })
    assert.equal(missing.code, 2, String(clientVersion))
    assert.match(missing.stderr, /崩溃索引/)
    assert.deepEqual(missing.offsets, [])
    assert.equal((await run({ boot: { ...params, clientVersion }, index: empty })).code, 2)
  }
  const other = await run({ index: { ...recent, crashes: [{ ...row, clientVersion: '0' }] } })
  assert.equal(other.code, 0)
  assert.deepEqual(other.offsets, [])
})

test('崩溃索引和详情缺少同一个时间戳也无法证明记录一致', async () => {
  const index = { ...recent, crashes: [{ ...row, serverTs: undefined }] }
  const missing = await run({ index, detail: () => ({ stack: first + product, fields: { serverTs: undefined } }) })
  assert.equal(missing.code, 2)
  assert.match(missing.stderr, /崩溃索引/)
})
