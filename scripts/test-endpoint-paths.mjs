import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { clientBoundPaths } from './lib/endpoint-paths.js'

function fixture(t, name, contents) {
  const dir = mkdtempSync(join(tmpdir(), 'ironoath-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, name)
  writeFileSync(file, contents)
  return file
}

test('绑定路径去重，忽略注释、查询串与路径本身的动态片段', t => {
  const file = fixture(t, 'GameApi.ts', [
    "api.read('/city')",
    'api.read("/pay/order")',
    'api.mutate("/pay/order")',
    'api.read(`/quest/list?scope=${scope}`)',
    'api.read(`/market`)',
    'api.read("/static?sort=asc")',
    'api.read(`/user/${id}?view=short`)',
    "api.read('/dynamic/' + id)",
    "// api.read('/disabled')",
    '/* api.read("/old") */',
  ].join('\n'))
  assert.deepEqual(clientBoundPaths(file), ['/city', '/market', '/pay/order', '/quest/list', '/static'])
})

function report(t, log) {
  const file = fixture(t, 'probe.log', log)
  const result = spawnSync(process.execPath, ['tools/report-endpoint-probe-coverage.mjs'], {
    env: { ...process.env, PERF_LOG: file }, encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim().split('\n').at(-1)
}

test('离线统计按成功样本和当前路径取交集，兼容 CRLF 和纯 JSON', t => {
  const data = {
    coverage: { clientBoundPaths: 2, measuredPaths: 1, neverMeasured: ['/old'] },
    responseSampling: { successfulResponses: 4, rejectedByPath: [{ path: '/player/power' }] },
    payloadByPath: ['/quest/list', '/pay/order', '/quest/list', '/server-only'].map(path =>
      ({ path, responses: 1, maxBytes: 42 })),
  }
  const expected = '本次量到=2 未量=' + (clientBoundPaths().length - 2) + '（'
  for (const log of [JSON.stringify(data), 'prefix\r\n' + JSON.stringify(data, null, 2).replaceAll('\n', '\r\n')]) {
    assert.ok(report(t, log).includes(expected))
  }
})

test('旧回执保留原批口径，未量字段两种拼写都能读取', t => {
  for (const key of ['neverMeasured', 'unmeasured']) {
    const coverage = { measuredPaths: 3, [key]: ['/old-a', '/old-b'] }
    const line = report(t, 'old\n' + JSON.stringify({ coverage }, null, 2))
    assert.match(line, /原批量到=3 未量=2/)
  }
})

test('拒绝清单和空体不能补足成功覆盖', t => {
  const line = report(t, JSON.stringify({
    responseSampling: { successfulResponses: 0, rejectedByPath: [{ path: '/quest/list' }] },
    payloadByPath: [{ path: '/pay/order', responses: 1, maxBytes: 0 }],
  }))
  assert.match(line, /本次量到=0 未量=/)
})
