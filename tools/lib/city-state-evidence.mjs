import { lstatSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_CITY_STATE_OUT = 'client/build/art-verify'
export const CITY_STATE_OUTPUT_FILES = Object.freeze([
  '10-city-paused.png',
  '11-city-upgrading.png',
  '12-city-harvestable.png',
  '15-city-cancelled.png',
  'city-states-cancel-selection.json',
  'city-state-evidence.json',
])

function isWithin(candidate, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function hasParentSegment(value) {
  return value.replaceAll('\\', '/').split('/').includes('..')
}

function lstatOrNull(target) {
  try {
    return lstatSync(target)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

/**
 * Resolve an isolated output directory and refuse to overwrite any artifact this probe writes.
 * Relative paths stay under cwd; absolute paths are accepted after the same normalization checks.
 */
export function resolveCityStateOutput({ value, cwd = process.cwd(), protectedPaths = [] } = {}) {
  const raw = value == null || value.trim?.() === '' ? DEFAULT_CITY_STATE_OUT : value
  if (typeof raw !== 'string' || raw.length === 0 || /[\0-\x1f\x7f]/.test(raw)) {
    throw new Error('STATE_PROBE_OUT 必须是非空且不含控制字符的路径')
  }
  if (hasParentSegment(raw)) throw new Error('STATE_PROBE_OUT 不允许包含 .. 路径段')
  if (/^[a-z]:[^\\/]/i.test(raw)) throw new Error('STATE_PROBE_OUT 不允许使用盘符相对路径')
  if (/^(\\\\|\/\/)/.test(raw)) throw new Error('STATE_PROBE_OUT 不允许使用 UNC 路径')

  const root = path.parse(path.resolve(cwd)).root
  const output = path.resolve(cwd, raw)
  if (output === root || output === path.resolve(cwd)) {
    throw new Error('STATE_PROBE_OUT 不能指向文件系统根目录或项目根目录')
  }
  for (const protectedPath of protectedPaths) {
    if (isWithin(output, protectedPath)) {
      throw new Error(`STATE_PROBE_OUT 不能落在受保护产物目录内：${path.resolve(protectedPath)}`)
    }
  }

  // Reject symlinks on the path to keep a seemingly-contained relative path from redirecting writes.
  let cursor = output
  while (cursor !== path.dirname(cursor)) {
    const info = lstatOrNull(cursor)
    if (info?.isSymbolicLink()) throw new Error(`STATE_PROBE_OUT 路径不能经过符号链接：${cursor}`)
    cursor = path.dirname(cursor)
  }
  const outputInfo = lstatOrNull(output)
  if (outputInfo !== null && !outputInfo.isDirectory()) {
    throw new Error(`STATE_PROBE_OUT 已存在但不是目录：${output}`)
  }
  if (outputInfo !== null) {
    for (const name of CITY_STATE_OUTPUT_FILES) {
      const target = path.join(output, name)
      if (lstatOrNull(target) !== null) throw new Error(`STATE_PROBE_OUT 会覆盖既有探针产物：${target}`)
    }
  }
  return output
}

function pathFromUrl(value) {
  try {
    return new URL(value).pathname
  } catch {
    return String(value ?? '').split('?')[0]
  }
}

function requestIdFrom(request, fallbackBody, fallbackHeaders) {
  let body = fallbackBody
  if (body == null && typeof request?.postDataJSON === 'function') {
    try { body = request.postDataJSON() } catch { body = null }
  }
  const bodyId = body?.requestId
  if (typeof bodyId === 'string' && bodyId.length > 0) return bodyId
  const headers = fallbackHeaders ?? (() => {
    try { return request?.headers?.() ?? {} } catch { return {} }
  })()
  return headers?.['x-request-id'] ?? headers?.['X-Request-Id'] ?? null
}

function responseCode(envelope) {
  return envelope !== null && typeof envelope === 'object' && Object.hasOwn(envelope, 'code')
    ? envelope.code : null
}

function errorSummary(error) {
  return { name: error?.name ?? 'Error', message: error?.message ?? String(error) }
}

function receiptFor({ method, pathname, requestId }) {
  return {
    method: method ?? null,
    path: pathname ?? null,
    httpStatus: null,
    ok: null,
    requestId: requestId ?? null,
    businessCode: null,
    responseJson: null,
    nonJson: null,
    networkError: null,
    error: null,
  }
}

export class CityStateRequestError extends Error {
  constructor(message, receipt, cause) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'CityStateRequestError'
    this.receipt = receipt
  }
}

/** POST while returning the same JSON envelope existing probe callers inspect. Never retries. */
export function createCityStatePost({ backend, fetchImpl = globalThis.fetch, receipts = [] } = {}) {
  if (typeof backend !== 'string' || typeof fetchImpl !== 'function' || !Array.isArray(receipts)) {
    throw new TypeError('createCityStatePost 需要 backend、fetchImpl 和 receipts')
  }
  return async function post(requestPath, body, headers = {}) {
    const requestUrl = `${backend}${requestPath}`
    const receipt = receiptFor({ method: 'POST', pathname: pathFromUrl(requestUrl),
      requestId: requestIdFrom(null, body, headers) })
    let responseReceived = false
    try {
      const response = await fetchImpl(requestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
      responseReceived = true
      receipt.httpStatus = Number.isFinite(response?.status) ? response.status : null
      receipt.ok = response?.ok === true

      let raw
      try {
        raw = await response.text()
      } catch (error) {
        receipt.networkError = errorSummary(error)
        throw new CityStateRequestError(`读取 ${requestPath} 响应失败：${error.message}`, receipt, error)
      }

      let envelope
      try {
        envelope = JSON.parse(raw)
        receipt.responseJson = true
        receipt.businessCode = responseCode(envelope)
      } catch (error) {
        receipt.responseJson = false
        receipt.nonJson = {
          contentType: response?.headers?.get?.('content-type') ?? null,
          responseBytes: Buffer.byteLength(String(raw), 'utf8'),
        }
        receipt.error = { type: 'non-json-response', ...errorSummary(error) }
        throw new CityStateRequestError(`非 JSON 响应：POST ${requestPath} HTTP ${receipt.httpStatus ?? '?'}`,
          receipt, error)
      }

      if (receipt.ok !== true) {
        receipt.error = { type: 'http-error', message: `HTTP ${receipt.httpStatus ?? '?'}` }
        throw new CityStateRequestError(`POST ${requestPath} HTTP ${receipt.httpStatus ?? '?'}（ok=false）`, receipt)
      }
      return envelope
    } catch (error) {
      if (!responseReceived && receipt.networkError === null) {
        receipt.networkError = errorSummary(error)
        receipt.error = { type: 'network-error', ...errorSummary(error) }
      }
      throw error
    } finally {
      receipts.push({ ...receipt })
    }
  }
}

/** Record a Playwright POST response without consuming or changing the caller's JSON envelope. */
export async function captureCityStateResponse(response, receipts) {
  const request = response.request()
  const method = request.method()
  const pathname = pathFromUrl(response.url())
  if (method !== 'POST' || !pathname.startsWith('/city/')) return null

  const receipt = receiptFor({ method, pathname, requestId: requestIdFrom(request) })
  receipt.source = 'playwright'
  receipt.httpStatus = response.status()
  receipt.ok = response.ok()
  let raw
  try {
    raw = await response.text()
  } catch (error) {
    receipt.responseJson = false
    receipt.networkError = errorSummary(error)
    receipt.error = { type: 'response-body-error', ...errorSummary(error) }
    receipts.push(receipt)
    return receipt
  }

  try {
    const envelope = JSON.parse(raw)
    receipt.responseJson = true
    receipt.businessCode = responseCode(envelope)
  } catch (error) {
    receipt.responseJson = false
    receipt.nonJson = {
      contentType: response.headers?.()?.['content-type'] ?? null,
      responseBytes: Buffer.byteLength(String(raw), 'utf8'),
    }
    receipt.error = { type: 'non-json-response', ...errorSummary(error) }
  }
  receipts.push(receipt)
  return receipt
}

/** Record a failed Playwright POST request; the deliberate harvest-list route abort may be marked expected. */
export function captureCityStateRequestFailure(request, error, receipts, { expected = false } = {}) {
  const method = request.method()
  const pathname = pathFromUrl(request.url())
  if (method !== 'POST' || !pathname.startsWith('/city/')) return null
  const receipt = receiptFor({ method, pathname, requestId: requestIdFrom(request) })
  receipt.source = 'playwright'
  receipt.ok = false
  receipt.expected = expected
  receipt.networkError = errorSummary(error)
  receipt.error = { type: 'network-error', ...receipt.networkError }
  receipts.push(receipt)
  return receipt
}

/** Add failures from captured app requests, excluding only explicitly expected route aborts. */
export function cityStateReceiptFailures(receipts) {
  return receipts.filter(receipt => receipt.expected !== true && (
    receipt.ok !== true || receipt.responseJson !== true || receipt.businessCode !== 0
      || receipt.networkError !== null || receipt.error !== null
  )).map(receipt => `城市请求回执失败：${receipt.method} ${receipt.path} requestId=${receipt.requestId ?? '(无)'} `
    + `HTTP=${receipt.httpStatus ?? '?'} ok=${receipt.ok} businessCode=${JSON.stringify(receipt.businessCode)} `
    + `error=${JSON.stringify(receipt.error ?? receipt.networkError ?? receipt.nonJson)}`)
}

/** Close only the objects explicitly passed in (all of which must have been created by this run). */
export async function cleanupCityStateResources(resources = {}) {
  const errors = []
  const steps = []
  if (resources.routeInstalled === true && resources.page != null && resources.route != null) {
    steps.push(['route', () => resources.page.unroute(resources.route.pattern, resources.route.handler)])
  }
  if (resources.page != null) steps.push(['page', () => resources.page.close()])
  if (resources.context != null) steps.push(['context', () => resources.context.close()])
  if (resources.browser != null) steps.push(['browser', () => resources.browser.close()])
  if (resources.preview != null) steps.push(['preview', () => resources.preview.close()])

  for (const [resource, close] of steps) {
    try {
      await close()
      if (resource === 'route' || resource === 'page') resources.routeInstalled = false
    } catch (error) {
      errors.push({ resource, ...errorSummary(error) })
    }
  }
  return errors
}
