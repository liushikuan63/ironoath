import { AsyncLocalStorage } from 'node:async_hooks'
import { measureResponseBody, createResponseRouteMatcher, parseResponseMetrics, UNMATCHED_RESPONSE_ROUTE } from './response-body-metrics.mjs'

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE'])
const VERBS = ['fetch', 'get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'connect', 'trace']

/**
 * Opt-in observer for one installed Playwright instance. Only public methods/events are used.
 * Bodies are reusable Playwright Buffers, not headers or replacement responses. Redirect hops
 * hidden by APIRequestContext are not reconstructed or reissued; a changed final path is excluded.
 * drain() is bounded: a timeout remains observable through errorCount and/or pendingCount.
 */
export function createPlaywrightResponseBodyMetrics({ playwright, backend, routes, includeUnmatched = false,
  onRecord, onError = () => {}, drainTimeoutMs = 5000 }) {
  if (typeof onRecord !== 'function' || typeof playwright?.chromium?.launch !== 'function'
    || typeof playwright?.request?.newContext !== 'function'
    || !Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs <= 0) {
    throw new TypeError('playwright response metrics require public factories, a sink and a positive drain timeout')
  }
  const allowed = [...new Set([...routes, ...(includeUnmatched ? [UNMATCHED_RESPONSE_ROUTE] : [])])]
  const match = createResponseRouteMatcher(backend, allowed, { includeUnmatched })
  const pending = new Set()
  const calls = new AsyncLocalStorage()
  const responses = new WeakMap()
  const browserRequests = new WeakMap()
  const fulfilled = new WeakSet()
  const apis = new WeakSet()
  const contexts = new WeakSet()
  const browsers = new WeakSet()
  const pages = new WeakSet()
  const routeObjects = new WeakSet()
  let errorCount = 0
  let installed = false

  const error = () => {
    errorCount += 1
    try { onError() } catch { /* Never expose an observer/sink error to the business call. */ }
  }
  const observe = (fn) => {
    try { return fn() } catch { error(); return undefined }
  }
  const patch = (object, name, wrap) => {
    if (typeof object?.[name] === 'function') object[name] = wrap(object[name])
  }
  const describe = (input, options, baseURL, verb) => {
    try {
      const value = typeof input === 'string' || input instanceof URL ? input : input?.url()
      const url = new URL(value, baseURL)
      const method = String(verb ?? options?.method ?? (typeof input?.method === 'function' ? input.method() : 'GET')).toUpperCase()
      const route = match(url)
      if (route === null) return null
      if (!METHODS.has(method)) { error(); return null }
      return { route, method, pathname: url.pathname }
    } catch { return null }
  }
  const begin = (scopes, info) => {
    let resolve
    const ticket = { scopes: new Set(scopes), info, sampling: false, incomplete: false,
      done: new Promise((done) => { resolve = done }), resolve: () => resolve() }
    pending.add(ticket)
    return ticket
  }
  const finish = (ticket) => {
    pending.delete(ticket)
    ticket.resolve()
  }
  const run = (ticket, task) => {
    if (ticket.sampling) return
    ticket.sampling = true
    void Promise.resolve().then(task).catch(error).finally(() => finish(ticket))
  }
  const publish = async (record) => {
    // Reuse the strict six-field importer at the persistence boundary as well as the byte reader.
    const [safe] = parseResponseMetrics(JSON.stringify(record), allowed)
    await onRecord(safe)
  }
  const failed = (ticket) => run(ticket, () => publish({ route: ticket.info.route, method: ticket.info.method,
    status: 0, code: null, bytes: null, success: false }))

  async function drain(scope) {
    const select = () => [...pending].filter((ticket) => scope === undefined || ticket.scopes.has(scope))
    let timer
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), drainTimeoutMs) })
    try {
      const empty = (async () => {
        while (select().length > 0) await Promise.all(select().map((ticket) => ticket.done))
        return true
      })()
      const completed = await Promise.race([empty, timeout])
      if (!completed) {
        for (const ticket of select()) {
          if (!ticket.incomplete) { ticket.incomplete = true; error() }
        }
      }
      return completed
    } catch { error(); return false } finally { clearTimeout(timer) }
  }

  function boundary(object, name, scope = object) {
    patch(object, name, (original) => async function (...args) {
      await drain(scope)
      return Reflect.apply(original, this, args)
    })
  }

  function capture(response, info) {
    if (responses.has(response)) return responses.get(response)
    const task = Promise.resolve().then(async () => {
      const url = new URL(response.url())
      const route = match(url)
      // Never assign an external/redirected final response to the initially requested route.
      if (route === null || route !== info.route || url.pathname !== info.pathname) return
      const record = await measureResponseBody({ route, method: info.method, status: response.status(),
        readBody: () => response.body() })
      await publish(record)
    })
    responses.set(response, task)
    boundary(response, 'dispose')
    return task
  }

  function apiCall(original, receiver, args, scopes, info, api) {
    // Public verbs may delegate to public fetch, even after an await. Keep one invocation ticket.
    if (calls.getStore() === api) return Reflect.apply(original, receiver, args)
    if (info === null) return Reflect.apply(original, receiver, args)
    const ticket = begin(scopes, info)
    let result
    try { result = calls.run(api, () => Reflect.apply(original, receiver, args)) } catch (cause) {
      failed(ticket)
      throw cause
    }
    return Promise.resolve(result).then((response) => {
      ticket.scopes.add(response)
      run(ticket, () => capture(response, info))
      return response
    }, (cause) => { failed(ticket); throw cause })
  }

  function wrapAPI(api, owners = [], baseURL) {
    if (apis.has(api)) return api
    apis.add(api)
    for (const verb of VERBS) {
      patch(api, verb, (original) => function (...args) {
        const info = describe(args[0], args[1], baseURL, verb === 'fetch' ? undefined : verb.toUpperCase())
        return apiCall(original, this, args, [api, ...owners], info, api)
      })
    }
    boundary(api, 'dispose')
    return api
  }

  function wrapRoute(route, owners, baseURL, api) {
    if (routeObjects.has(route)) return
    routeObjects.add(route)
    patch(route, 'fulfill', (original) => function (...args) {
      // Must happen BEFORE fulfill: its response event may be delivered before it resolves.
      observe(() => fulfilled.add(this.request()))
      return Reflect.apply(original, this, args)
    })
    patch(route, 'fetch', (original) => function (...args) {
      const request = observe(() => this.request())
      const method = observe(() => args[0]?.method ?? request?.method())
      const info = describe(args[0]?.url ?? request, args[0], baseURL, method)
      return apiCall(original, this, args, [...owners, api], info, api ?? route)
    })
  }

  function routing(owner, owners, baseURL, api) {
    const handlers = new WeakMap()
    patch(owner, 'route', (original) => function (...args) {
      const handler = args[1]
      if (typeof handler !== 'function') return Reflect.apply(original, this, args)
      let wrapped = handlers.get(handler)
      if (!wrapped) {
        wrapped = function (...handlerArgs) {
          observe(() => wrapRoute(handlerArgs[0], owners, baseURL, api))
          return Reflect.apply(handler, this, handlerArgs)
        }
        handlers.set(handler, wrapped)
      }
      const forwarded = [...args]
      forwarded[1] = wrapped
      return Reflect.apply(original, this, forwarded)
    })
    patch(owner, 'unroute', (original) => function (...args) {
      const forwarded = [...args]
      if (typeof args[1] === 'function' && handlers.has(args[1])) forwarded[1] = handlers.get(args[1])
      return Reflect.apply(original, this, forwarded)
    })
  }

  function wrapPage(page, context, browser, baseURL) {
    if (pages.has(page)) return page
    pages.add(page)
    routing(page, [page, context, browser], baseURL, context.request)
    boundary(page, 'close')
    return page
  }

  function wrapContext(context, browser, baseURL) {
    if (contexts.has(context)) return context
    contexts.add(context)
    wrapAPI(context.request, [context, browser], baseURL)
    routing(context, [context, browser], baseURL, context.request)
    context.on('request', (request) => observe(() => {
      const info = describe(request)
      if (info === null) return
      let page
      try { page = request.frame().page() } catch { /* Service-worker requests may have no frame. */ }
      browserRequests.set(request, begin([context, browser, page], info))
    }))
    context.on('response', (response) => observe(() => {
      const request = response.request()
      const ticket = browserRequests.get(request)
      if (!ticket) return
      if (fulfilled.has(request) || response.fromServiceWorker?.()) { finish(ticket); return }
      ticket.scopes.add(response)
      run(ticket, () => capture(response, ticket.info))
    }))
    context.on('requestfailed', (request) => observe(() => {
      const ticket = browserRequests.get(request)
      if (!ticket || ticket.sampling) return
      if (fulfilled.has(request)) finish(ticket)
      else failed(ticket)
    }))
    context.on('page', (page) => observe(() => wrapPage(page, context, browser, baseURL)))
    for (const page of context.pages()) wrapPage(page, context, browser, baseURL)
    patch(context, 'newPage', (original) => function (...args) {
      return Reflect.apply(original, this, args).then((page) => {
        observe(() => wrapPage(page, context, browser, baseURL))
        return page
      })
    })
    boundary(context, 'close')
    return context
  }

  function wrapBrowser(browser) {
    if (browsers.has(browser)) return browser
    browsers.add(browser)
    patch(browser, 'newContext', (original) => function (...args) {
      return Reflect.apply(original, this, args).then((context) => {
        observe(() => wrapContext(context, browser, args[0]?.baseURL))
        return context
      })
    })
    patch(browser, 'newPage', (original) => function (...args) {
      return Reflect.apply(original, this, args).then((page) => {
        observe(() => wrapContext(page.context(), browser, args[0]?.baseURL))
        observe(() => wrapPage(page, page.context(), browser, args[0]?.baseURL))
        return page
      })
    })
    for (const context of browser.contexts()) wrapContext(context, browser)
    boundary(browser, 'close')
    return browser
  }

  return {
    install() {
      if (installed) return
      installed = true
      patch(playwright.chromium, 'launch', (original) => function (...args) {
        return Reflect.apply(original, this, args).then((browser) => {
          observe(() => wrapBrowser(browser))
          return browser
        })
      })
      patch(playwright.request, 'newContext', (original) => function (...args) {
        return Reflect.apply(original, this, args).then((api) => {
          observe(() => wrapAPI(api, [], args[0]?.baseURL))
          return api
        })
      })
    },
    drain,
    get pendingCount() { return pending.size },
    get errorCount() { return errorCount },
  }
}
