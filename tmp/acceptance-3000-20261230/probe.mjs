// B16 #8. Start a new browser context per synthetic version. Only loopback URLs may be used.
// Run from repository root with Node 20, Playwright and a freshly built web-mobile tree.
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
const { startPreviewServer } = await import(pathToFileURL(resolve('tools/lib/preview-server.mjs')))

const here = dirname(fileURLToPath(import.meta.url))
// node .../probe.mjs <web-mobile> <new evidence dir> low same high stock business short wide
// Byte-for-byte replay from #2999 applies to low/same/high, short and wide.
// Business simulates a lookup failure. Stock simulates a raised release for the original client.
const [base, output, ...ids] = process.argv.slice(2)
assert.ok(base && output && ids.length)
const root = resolve(base)
const out = resolve(output)
mkdirSync(out)
const hash = b => createHash('sha256').update(b).digest('hex')
const read = f => readFileSync(f, 'utf8')
const save = (id, data) => writeFileSync(join(out, id + '.json'), JSON.stringify(data, null, 2) + '\n')
const main = read(join(root, 'assets/main/index.js'))
const cases = {
  low: ['0.9.9', 0, 960, 640], same: ['1.0.0', 1, 960, 640], high: ['1.0.1', 2, 960, 640],
  short: ['0.9.9', 0, 960, 360], wide: ['0.9.9', 0, 1440, 900],
  stock: ['1.0.0', 0, 960, 640], business: ['0.9.9', 0, 960, 640],
}
const versionPath = '/ops/app/version'
const login = '/player/init'
const take = (b, k) => b.filter(v => v === k).length
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] })
try {
  for (const id of ids) await verify(id)
} finally { await browser.close() }

async function verify(id) {
  const [version, index, width, height] = cases[id]
  const blocked = index === 0 && id !== 'business'
  // Stock exercises the unmodified 1.0.0 bundle with a synthetic higher release response.
  const prior = readFileSync(join(here, 'version-' + index + '.json'))
  const envelope = JSON.parse(prior)
  if (id === 'stock') envelope.data.latest = '1.0.1'
  const payload = id === 'business' ? Buffer.from(JSON.stringify({ code: 1000, msg: '合成查版失败', data: null }))
    : id === 'stock' ? Buffer.from(JSON.stringify(envelope)) : prior
  const r = { id, version, width, height, browser: browser.version(), prior: hash(prior),
    response: hash(payload), main: hash(main), boot: [], http: [], browserHttp: [], wsCreated: 0,
    browserSockets: 0, upgrades: 0, binds: 0, bound: 0, external: [], errors: [], warnings: 0, checks: {} }
  const playerId = 'fixture-' + id
  const authToken = randomBytes(10).toString('hex')
  const sockets = new Set()
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    res.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS,DELETE,PUT',
      'access-control-allow-headers': '*', 'content-type': 'application/json' })
    if (req.method === 'OPTIONS') return res.end()
    r.http.push(path)
    const chunks = []
    for await (const b of req) chunks.push(b)
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    if (path === versionPath) {
      r.versionReq = { method: req.method, version: body.clientVersion, nullPlayer: body.playerId === null }
      return res.end(payload)
    }
    const now = Date.now()
    const ok = data => res.end(JSON.stringify({ code: 0, msg: '成功', data, serverNow: now }))
    if (path === '/time/sync') return ok({ sync: { offset: 0, syncAt: body.clientTime } })
    if (path === '/ops/track/batch') {
      r.events = body.events.map(e => e.event ?? e.name ?? e.eventName)
      return ok({ accepted: body.events.length, serverNow: now })
    }
    if (path === login) {
      const resources = Object.fromEntries(['WOOD','STONE','IRON','GRAIN','GOLD','STAMINA'].map(k =>
        [k, { current: 100, cap: 1000, protectedAmount: 0, perHour: 0, lastSettle: now }]))
      return ok({ playerId, authToken, serverNow: now, resources,
        profile: { playerId, nickName: '合成联验', avatarId: 1, createdAt: now, lastLoginAt: now },
        power: { displayPower: 100, matchPower: 100, peakPower: 100 }, cityLevel: 1,
        protectUntil: now + 86400000, offlineReport: null })
    }
    // Only control for successful login and binding. No fabricated panel success.
    res.end(JSON.stringify({ code: 1000, msg: '合成夹具未提供该面板', data: null, serverNow: now }))
  })
  // Same local framing as tools/b13-online-ws-loopback.test.mjs. No credentials or query strings are logged.
  server.on('upgrade', (req, sock) => {
    r.upgrades++
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    sock.on('error', e => r.errors.push(e.code))
    const url = new URL(req.url, 'http://127.0.0.1')
    const key = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + key + '\r\n\r\n')
    function send(obj) {
      const b = Buffer.from(JSON.stringify(obj))
      assert.ok(b.length < 126)
      sock.write(Buffer.concat([Buffer.from([129, b.length]), b]))
    }
    send({ type: 'connected', heartbeatSeconds: 10, serverNow: Date.now() })
    let buf = Buffer.alloc(0)
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 6) {
        const op = buf[0] & 15, len = buf[1] & 127
        if (len === 127 || !(buf[1] & 128)) { r.errors.push('unsupported-frame'); return sock.destroy() }
        const start = len === 126 ? 8 : 6
        const end = start + (len === 126 ? buf.readUInt16BE(2) : len)
        if (buf.length < end) return
        const msg = buf.subarray(start, end).map((v, i) => v ^ buf[start - 4 + (i % 4)])
        buf = buf.subarray(end)
        if (op === 8) return sock.end()
        if (op !== 1) continue
        const m = JSON.parse(msg.toString())
        if (m.type === 'bind') {
          r.binds++
          r.identityMatches = url.pathname === '/ws' && url.searchParams.get('playerId') === playerId &&
            url.searchParams.get('token') === authToken && m.playerId === playerId && m.token === authToken
          send({ type: 'bound', playerId, serverNow: Date.now() })
        }
      }
    })
  })
  let preview, ctx
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const host = '127.0.0.1'
    const backend = 'http://' + host + ':' + server.address().port
    const ws = backend.replace('http:', 'ws:')
    const free = createServer()
    await new Promise(resolve => free.listen(0, host, resolve))
    const port = free.address().port
    await new Promise(resolve => free.close(resolve))
    preview = await startPreviewServer({ root, backend, port, host })
    preview.assertRewritten()
    ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: true, serviceWorkers: 'block' })
    await ctx.route('**/*', async route => {
      const request = route.request()
      const u = new URL(request.url())
      if (![backend, preview.origin].includes(u.origin)) {
        r.external.push('http')
        return route.abort()
      }
      if (u.origin === backend) r.browserHttp.push(u.pathname)
      if (u.origin === preview.origin && u.pathname === '/assets/main/index.js') {
        const response = await route.fetch({ maxRedirects: 0 })
        const original = await response.text()
        // Cocos emits the same constant in two places, the startup variable and the inlined label.
        const occurrences = original.match(/1\.0\.0/g) ?? []
        r.versionSites = occurrences.length
        const modified = original.replaceAll('1.0.0', version)
        r.roundTrip = modified.replaceAll(version, '1.0.0') === original
        r.served = hash(modified)
        r.unchangedVersion = modified === original
        return route.fulfill({ response, body: modified })
      }
      return route.continue()
    })
    const page = await ctx.newPage()
    page.on('pageerror', e => r.errors.push(e.name + ' ' + e.message.split('?')[0].slice(0, 160)))
    page.on('console', m => {
      if (m.type() === 'error') r.errors.push('console: ' + m.text().split('?')[0].slice(0, 160))
      if (m.type() === 'warning') r.warnings++
      if (m.text().startsWith('[boot] {')) r.boot.push(JSON.parse(m.text().slice(7)))
    })
    page.on('websocket', s => {
      r.browserSockets++
      s.on('framereceived', ({payload}) => {
        if (typeof payload === 'string' && JSON.parse(payload).type === 'bound') r.bound++
      })
    })
    await page.addInitScript(origin => {
      window.__ws = []
      window.WebSocket = new Proxy(window.WebSocket, { construct(Target, args) {
        const u = new URL(args[0])
        window.__ws.push(u.origin === origin)
        if (u.origin !== origin) throw Error('Non-fixture WebSocket')
        return Reflect.construct(Target, args)
      } })
    }, ws)
    const started = page.waitForEvent('console', { predicate: m => m.text().startsWith('[boot] {'), timeout: 40000 })
    await Promise.all([started, page.goto(preview.origin + '/', { waitUntil: 'load', timeout: 40000 })])
    const snap = () => page.evaluate(() => {
      const scene = window.cc.director.getScene()
      const canvas = scene.getChildByName('Canvas')
      const game = canvas.getChildByName('Game')
      const notice = canvas.getChildByName('UpdateNotice')
      const boot = game.getComponent('GameBootstrap')
      const label = key => notice?.getChildByName(key)?.getComponent(window.cc.Label)?.string ?? null
      return { scene: scene.name, active: canvas.children.filter(c => c.activeInHierarchy).map(c => c.name),
        camera: canvas.getChildByName('Camera')?.getComponent(window.cc.Camera)?.enabledInHierarchy ?? false,
        game: game.activeInHierarchy, bootstrap: !!boot, root: !!boot?.root, nav: boot?.nav?.current(),
        title: label('Title'), body: label('Body'), notice: !!notice?.activeInHierarchy, ws: window.__ws,
        frame: window.cc.director.getTotalFrames() }
    })
    r.before = await snap()
    if (blocked) {
      await page.screenshot({ path: join(out, id + '-first.png') })
      for (const [x,y] of [[0.05,0.95],[0.51,0.94],[0.87,0.95],[0.50,0.5],[0.9,0.05]]) {
        await page.touchscreen.tap(Math.round(width*x), Math.round(height*y))
      }
    }
    const delta = id === 'low' ? 11500 : 950
    const since = Date.now()
    await page.waitForFunction(({ t, first }) => performance.now() >= t && window.cc.director.getTotalFrames() > first + 2,
      { t: await page.evaluate(ms => performance.now()+ms, delta), first: r.before.frame }, {timeout: delta + 12000})
    r.observedMs = Date.now() - since
    r.after = await snap()
    await page.screenshot({ path: join(out, id + '.png') })
    if (blocked) {
      // Inspect the compositor screenshot, including any DOM layer above the WebGL canvas.
      const bytes = readFileSync(join(out, id + '.png')).toString('base64')
      r.pixels = await page.evaluate(async png => {
        const image = new Image()
        image.src = 'data:image/png;base64,' + png
        await image.decode()
        const c = document.createElement('canvas')
        c.width = image.width
        c.height = image.height
        const g = c.getContext('2d')
        g.drawImage(image, 0, 0)
        const p = g.getImageData(0, 0, c.width, c.height).data
        let bg = 0, heading = 0, body = 0, lastTitle = -1, firstBody = c.height
        for (let i = 0; i < p.length; i += 4) {
          const [red, green, blue] = [p[i],p[i+1],p[i+2]]
          // Allow two levels per channel for WebGL blending and screenshot rounding.
          if (Math.abs(red-18) <= 2 && Math.abs(green-16) <= 2 && Math.abs(blue-14) <= 2) bg++
          const y = Math.floor(i / 4 / c.width)
          if (red > 130 && red - blue > 50 && green > blue) { heading++; lastTitle = y }
          if (red > 120 && green > 110 && blue > 100 && red - blue < 32) { body++; firstBody = Math.min(firstBody, y) }
        }
        return { background: bg / (c.width * c.height), heading, body, gapPx: firstBody - lastTitle - 1 }
      }, bytes)
    }
    r.wsCreated = r.after.ws.length
    r.rewrites = preview.rewrites()
    const expected = blocked ? 0 : 1
    const [boot] = r.boot
    r.checks = {
      input: r.versionSites === 2 && r.roundTrip && r.unchangedVersion === (version === '1.0.0') && r.rewrites >= 2,
      request: r.http[0] === versionPath && take(r.http, versionPath) === 1 && take(r.browserHttp, versionPath) === 1 &&
        r.versionReq?.method === 'POST' && r.versionReq.version === version && r.versionReq.nullPlayer,
      boot: r.boot.length === 1 && boot.started === !blocked && boot.clientVersion === version &&
        (blocked ? boot.blocked === 'force-update' && boot.latestVersion === envelope.data.latest : boot.hasAuthToken && boot.playerId === playerId),
      login: take(r.http, login) === expected && take(r.browserHttp, login) === expected,
      socket: [r.wsCreated,r.browserSockets,r.upgrades,r.binds,r.bound].every(n => n === expected) && (blocked || r.identityMatches),
      scope: !r.errors.length && !r.external.length && (id !== 'low' || r.events?.includes('boot_check')) && (!blocked || r.http.every(p => [versionPath,'/ops/track/batch'].includes(p))),
      pixels: !blocked || (r.pixels.background > 0.90 && r.pixels.heading > 50 && r.pixels.body > 200 && r.pixels.gapPx >= 10),
      scene: [r.before,r.after].every(s => s.bootstrap && s.camera && s.game && s.notice === blocked && s.root === !blocked &&
        (!blocked || (s.title === '需要更新' && s.body === envelope.data.notice + '\n\n当前版本 ' + version + ' ｜ 最新版本 ' + envelope.data.latest &&
          s.nav === r.before.nav))),
    }
  } catch(e) {
    r.errors.push(e.message.split('?')[0].slice(0,200))
  } finally {
    if (ctx) await ctx.close()
    for (const s of sockets) s.destroy()
    if (preview) await preview.close()
    await new Promise(resolve => server.close(resolve))
    const failed = Object.keys(r.checks).filter(k => !r.checks[k])
    r.ok = !r.errors.length && !failed.length && Object.keys(r.checks).length === 8
    save(id, r)
    console.log(id, r.ok, failed, r.errors.slice(0,2), r.after?.active, r.versionReq, r.http.length, r.binds)
    if (!r.ok) process.exitCode = 1
  }
}
