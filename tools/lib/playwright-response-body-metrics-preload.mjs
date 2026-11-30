/**
 * Independent opt-in preload; the frozen Node-fetch sampler is imported, never edited.
 * PERF_RESPONSE_METRICS_FILE=<new.jsonl> PERF_RESPONSE_METRICS_BACKEND=http://127.0.0.1:<port>
 *   node --import ./tools/lib/playwright-response-body-metrics-preload.mjs <probe.mjs>
 * No environment opt-in means no Playwright load, factory changes, hooks or file writes.
 * Use an existing output directory. Only the six safe metric fields are appended.
 */
const output = process.env.PERF_RESPONSE_METRICS_FILE
const backend = process.env.PERF_RESPONSE_METRICS_BACKEND
if (output !== undefined || backend !== undefined) {
  if (typeof output !== 'string' || output.trim() === '' || typeof backend !== 'string' || backend.trim() === '') {
    throw new TypeError('[perf-playwright-metrics] FILE and BACKEND must both be explicit')
  }
  try {
    const { appendFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { createRequire } = await import('node:module')
    const { fileURLToPath } = await import('node:url')
    const { createPlaywrightResponseBodyMetrics } = await import('./playwright-response-body-metrics.mjs')
    const { UNMATCHED_RESPONSE_ROUTE } = await import('./response-body-metrics.mjs')
    const require = createRequire(import.meta.url)
    // Same CJS singleton objects that Playwright's ESM entry exports to existing probes.
    const playwright = require('playwright')
    const { clientBoundPaths, serverPaths } = require('../../scripts/lib/endpoint-paths.js')
    const clientRoutes = clientBoundPaths(fileURLToPath(new URL('../../client/assets/scripts/game/session/GameApi.ts', import.meta.url)))
    const serverRoutes = serverPaths(fileURLToPath(new URL('../../server/game-web/src/main/java', import.meta.url)))
    if (clientRoutes.length === 0 || serverRoutes.length === 0) throw new TypeError('empty static allowlist')
    const routes = [...new Set([...clientRoutes, ...serverRoutes, UNMATCHED_RESPONSE_ROUTE])]
    const file = resolve(output)
    const collector = createPlaywrightResponseBodyMetrics({ playwright, backend, routes, includeUnmatched: true,
      onRecord: (record) => appendFileSync(file, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 }) })
    // Preflight before replacing any public factory; do not create directories or clear receipts.
    appendFileSync(file, '', { encoding: 'utf8', mode: 0o600 })
    await import('./response-body-metrics-preload.mjs')
    collector.install()
    process.once('beforeExit', () => { void collector.drain() })
    // Synchronous exit check, NOT an asynchronous process.exit replacement.
    process.once('exit', () => {
      if (collector.pendingCount > 0 || collector.errorCount > 0) {
        console.error('[perf-playwright-metrics] 采集不完整')
        if (!process.exitCode) process.exitCode = 1
      }
    })
  } catch {
    // Setup errors may contain paths, origins or credentials. Never attach the original cause.
    throw new TypeError('[perf-playwright-metrics] 无法启用安全采集')
  }
}
