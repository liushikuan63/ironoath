export const UNMATCHED_RESPONSE_ROUTE = '/__unmatched-route__'
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE'])
const METRIC_KEYS = ['route', 'method', 'status', 'code', 'bytes', 'success']
const safeRoute = (route) => typeof route === 'string' && /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(route)
const validStatus = (status) => Number.isInteger(status) && status >= 0 && status <= 599
const validCode = (code) => code === null || Number.isSafeInteger(code)
const validBytes = (bytes) => bytes === null || (Number.isSafeInteger(bytes) && bytes >= 0)
const isSuccess = ({ status, code, bytes }) => status >= 200 && status < 300 && code === 0 && bytes > 0

/** 只读实际 body 字节；读取、UTF-8 或 JSON 失败绝不借 content-length 补数。 */
export async function measureResponseBody({ route, method, status, readBody }) {
  if (!safeRoute(route) || !METHODS.has(method) || !validStatus(status)) {
    throw new TypeError('response metrics require a static route, HTTP method and numeric status')
  }
  const record = { route, method, status, code: null, bytes: null, success: false }
  try {
    const body = await readBody()
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body)
      : ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : null
    if (bytes === null) return record
    record.bytes = bytes.byteLength
    if (record.bytes === 0) return record
    const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (envelope !== null && !Array.isArray(envelope) && typeof envelope === 'object'
      && Object.hasOwn(envelope, 'code') && Number.isSafeInteger(envelope.code)) {
      record.code = envelope.code
    }
    record.success = isSuccess(record)
  } catch {
    // 不记录异常原文：URL、响应体或票据可能被夹在错误消息里。
  }
  return record
}

/** 精确 origin + 已知静态路径；可把未知路径放进无标识桶，保住预算而不记录 UID/query。 */
export function createResponseRouteMatcher(backend, routes, { includeUnmatched = false } = {}) {
  const origin = new URL(backend)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new TypeError('response metrics backend must be an explicit HTTP origin')
  }
  const allowed = new Set(routes)
  if ([...allowed].some((route) => !safeRoute(route))) {
    throw new TypeError('response metrics routes must be known static paths')
  }
  return (value) => {
    try {
      const url = new URL(value)
      if (url.origin !== origin.origin || url.username || url.password) return null
      return allowed.has(url.pathname) ? url.pathname : includeUnmatched ? UNMATCHED_RESPONSE_ROUTE : null
    } catch {
      return null
    }
  }
}

/** 包装 Node fetch，不改参数、不读原 body；后台只读 clone，drain 可等待已发出的采样。 */
export function createFetchMetricsCollector({ fetchImpl, backend, routes, includeUnmatched = false,
  onRecord, onError = () => {} }) {
  if (typeof fetchImpl !== 'function' || typeof onRecord !== 'function') {
    throw new TypeError('response metrics collector requires fetch and a record sink')
  }
  const matchRoute = createResponseRouteMatcher(backend, routes, { includeUnmatched })
  const pending = new Set()
  let errorCount = 0
  async function fetchWithMetrics(...args) {
    const [input, init] = args
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
    const url = typeof input === 'string' || input instanceof URL ? input : request?.url
    const route = matchRoute(url)
    const method = String(init?.method ?? request?.method ?? 'GET').toUpperCase()
    const response = await Reflect.apply(fetchImpl, this, args)
    if (route === null || !METHODS.has(method) || response.redirected
      || (response.url && matchRoute(response.url) !== route)) return response
    let clone
    try { clone = response.clone() } catch { /* 已消费等异常会记为 bytes=null，不借头部补数。 */ }
    const task = measureResponseBody({ route, method, status: response.status,
      readBody: () => clone.arrayBuffer() })
      .then((record) => onRecord(record))
      .catch(() => {
        errorCount += 1
        try { onError() } catch { /* 采样器错误不能改写业务 fetch 的结果。 */ }
      })
      .finally(() => pending.delete(task))
    pending.add(task)
    return response
  }
  return {
    fetch: fetchWithMetrics,
    async drain() {
      while (pending.size > 0) await Promise.all([...pending])
    },
    get pendingCount() { return pending.size },
    get errorCount() { return errorCount },
  }
}

function validateRecord(record, allowed) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)
    || Object.keys(record).length !== METRIC_KEYS.length || !METRIC_KEYS.every((key) => Object.hasOwn(record, key))
    || !safeRoute(record.route) || !allowed.has(record.route) || !METHODS.has(record.method)
    || !validStatus(record.status) || !validCode(record.code) || !validBytes(record.bytes)
    || ((record.bytes === null || record.bytes === 0) && record.code !== null)
    || typeof record.success !== 'boolean' || record.success !== isSuccess(record)) {
    throw new TypeError('invalid response metric: expected six safe fields and consistent success evidence')
  }
  return Object.fromEntries(METRIC_KEYS.map((key) => [key, record[key]]))
}

/** 严格 JSONL 输入；旧版只有 status/bytes 的记录不能伪装成成功应用响应。 */
export function parseResponseMetrics(text, routes) {
  const allowed = new Set(routes)
  const records = []
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '') continue
    try {
      records.push(validateRecord(JSON.parse(line), allowed))
    } catch {
      throw new TypeError(`invalid response metrics JSONL at line ${index + 1}`)
    }
  }
  return records
}

/** 只有成功响应贡献覆盖与常态体积；失败响应的实际大 body 也不能逃过原预算。 */
export function summarizeResponseMetrics(records, { routes, coverageRoutes = routes, budgetBytes }) {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0) {
    throw new TypeError('response metrics require a positive configured byte budget')
  }
  const allowed = new Set(routes)
  const validated = records.map((record) => validateRecord(record, allowed))
  const qualified = validated.filter((record) => record.success)
  const byPath = new Map()
  for (const record of qualified) {
    if (!byPath.has(record.route)) byPath.set(record.route, [])
    byPath.get(record.route).push(record.bytes)
  }
  const payloadByPath = [...byPath.entries()].map(([route, sizes]) => {
    const sorted = [...sizes].sort((a, b) => a - b)
    return { path: route, responses: sorted.length, maxBytes: sorted.at(-1),
      medianBytes: sorted[Math.floor((sorted.length - 1) / 2)], overBudget: sorted.at(-1) > budgetBytes }
  }).sort((a, b) => b.maxBytes - a.maxBytes)
  const rejectedByPath = new Map()
  for (const record of validated.filter((row) => !row.success)) {
    if (!rejectedByPath.has(record.route)) rejectedByPath.set(record.route, { path: record.route,
      responses: 0, unreadableBodies: 0, emptyBodies: 0, httpRejected: 0, applicationRejected: 0, invalidEnvelopes: 0 })
    const row = rejectedByPath.get(record.route)
    row.responses += 1
    row.unreadableBodies += Number(record.bytes === null)
    row.emptyBodies += Number(record.bytes === 0)
    row.httpRejected += Number(record.status < 200 || record.status >= 300)
    row.applicationRejected += Number(record.code !== null && record.code !== 0)
    row.invalidEnvelopes += Number(record.bytes > 0 && record.code === null)
  }
  const readable = validated.filter((record) => record.bytes !== null).sort((a, b) => b.bytes - a.bytes)
  const maxPayloadBytes = readable[0]?.bytes ?? 0
  const failures = []
  if (qualified.length === 0) failures.push('没有真实成功响应：要求 HTTP 2xx、数值 code=0、非空且可读的实际 body')
  if (maxPayloadBytes > budgetBytes) {
    failures.push(`最大实际响应 ${maxPayloadBytes}B > ${budgetBytes}B（${readable[0].route}）`)
  }
  return {
    observedResponses: validated.length,
    successfulResponses: qualified.length,
    rejectedResponses: validated.length - qualified.length,
    rejectedByPath: [...rejectedByPath.values()].sort((a, b) => a.path.localeCompare(b.path)),
    payloadByPath,
    unmeasured: [...new Set(coverageRoutes)].filter((route) => !byPath.has(route)).sort(),
    maxPayloadBytes,
    biggestResponses: readable.slice(0, 8).map((record) => `${record.route} ${record.bytes}B`),
    failures,
  }
}
