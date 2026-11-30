/**
 * Opt-in Node global.fetch 旁路采样，不覆盖浏览器/Playwright 内部 fetch。
 * 用法（先建好输出父目录，每轮使用新的文件）：
 * PERF_RESPONSE_METRICS_FILE=<本轮.jsonl> PERF_RESPONSE_METRICS_BACKEND=http://127.0.0.1:<端口> \
 *   node --import ./tools/lib/response-body-metrics-preload.mjs tools/verify-<动作>.mjs
 * 合并：PERF_RESPONSE_METRICS_FILES=<本轮.jsonl> BACKEND_ORIGIN=... node tools/verify-perf-runtime.mjs
 * 多个输入以 path.delimiter 分隔（Windows 为分号）。已知路径取服务端静态路由，未知路径只记无标识桶；
 * 不写 URL/query/UID、请求体、响应体、头或 token。正常退出会等待采样；硬 process.exit 有未完成采样则报不完整。
 */
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createFetchMetricsCollector, UNMATCHED_RESPONSE_ROUTE } from './response-body-metrics.mjs'

const output = process.env.PERF_RESPONSE_METRICS_FILE
if (output !== undefined) {
  if (output.trim() === '' || !process.env.PERF_RESPONSE_METRICS_BACKEND) {
    throw new TypeError('PERF_RESPONSE_METRICS_FILE and PERF_RESPONSE_METRICS_BACKEND must both be explicit')
  }
  const require = createRequire(import.meta.url)
  const { clientBoundPaths, serverPaths } = require('../../scripts/lib/endpoint-paths.js')
  const clientRoutes = clientBoundPaths(fileURLToPath(new URL('../../client/assets/scripts/game/session/GameApi.ts', import.meta.url)))
  const serverRoutes = serverPaths(fileURLToPath(new URL('../../server/game-web/src/main/java', import.meta.url)))
  if (clientRoutes.length === 0 || serverRoutes.length === 0) throw new TypeError('response metrics route allowlist is empty')
  const routes = [...new Set([...clientRoutes, ...serverRoutes, UNMATCHED_RESPONSE_ROUTE])]
  const file = path.resolve(output)
  const collector = createFetchMetricsCollector({ fetchImpl: globalThis.fetch,
    backend: process.env.PERF_RESPONSE_METRICS_BACKEND, routes, includeUnmatched: true,
    onRecord: (record) => appendFileSync(file, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 }),
    onError: () => console.error('[perf-metrics] 采样记录写入失败；本轮采集不完整'),
  })
  // 不自动建目录、不清旧文件；父目录错误在发业务请求之前就失败。
  appendFileSync(file, '', { encoding: 'utf8', mode: 0o600 })
  globalThis.fetch = collector.fetch
  process.once('beforeExit', () => { void collector.drain() })
  process.once('exit', () => {
    if (collector.pendingCount > 0 || collector.errorCount > 0) {
      console.error(`[perf-metrics] 采集不完整：未完成 ${collector.pendingCount} 条，写入失败 ${collector.errorCount} 条`)
      if (!process.exitCode) process.exitCode = 1
    }
  })
}
