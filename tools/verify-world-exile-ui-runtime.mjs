#!/usr/bin/env node
/**
 * 真实指针验收：迁城确认/冷却；troops-away用真实训练驻扎、灰态拦截及自然归队刷新恢复。
 * BACKEND_ORIGIN / EXILE_UI_OWNER 必填：仅本轮自有 loopback dev/memory 城1、1×夹具。
 * EXILE_UI_PORT 指定预览端口；EXILE_UI_OUT 指定证据目录。
 * EXILE_UI_CASE=ready（默认）或troops-away；后者需EXILE_UI_OPS_TOKEN，仅邮寄武将/道具。
 * 负控：ready的skip-confirm省略确认；troops-away的skip-march省派兵、skip-refresh省归队后刷新。
 * 不替换业务响应、不注入迁城状态、不 emit 节点事件；仅可隐藏新手引导覆盖层。
 * 0=全通过，1=断言/执行失败，2=前置不足且不发业务请求。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { resolveCocosClickPoint } from './lib/cocos-click.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'
import { prepareExileTroop, exileStationTarget, exileTroopState } from './lib/exile-troop-fixture.mjs'

const EXILE_PATH = '/world/exile'
const mode = process.env.EXILE_UI_NEGCTL ?? ''
const scenario = process.env.EXILE_UI_CASE ?? 'ready'
const opsToken = process.env.EXILE_UI_OPS_TOKEN
const out = path.resolve(process.env.EXILE_UI_OUT ?? 'client/build/exile-ui-verify')
const port = Number(process.env.EXILE_UI_PORT ?? 18273)
let origin
let owner
try {
  const url = new URL(process.env.BACKEND_ORIGIN)
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash)
  origin = url.origin
  assert.ok(['ready', 'troops-away'].includes(scenario) && Number.isInteger(port) && port > 1024 && port < 65536)
  assert.ok((scenario === 'ready' ? ['', 'skip-confirm'] : ['', 'skip-march', 'skip-refresh']).includes(mode))
  if (scenario === 'troops-away') assert.ok(typeof opsToken === 'string' && opsToken.length > 0)
  owner = JSON.parse(readFileSync(process.env.EXILE_UI_OWNER, 'utf8').replace(/^\uFEFF/, ''))
  assert.equal(owner.origin, origin)
  assert.ok(/^exile-ui-254[56]-/.test(owner.owner) && Number.isInteger(owner.pid) && owner.pid > 0)
  assert.ok(owner.storage === 'memory' && owner.profile === 'dev' && owner.cityLevel === 1 && owner.timeSpeed === 1)
  const age = Date.now() - Date.parse(owner.startedUtc)
  assert.ok(Number.isFinite(age) && age >= -5000 && age < 15 * 60_000)
  assert.ok(existsSync('client/build/web-mobile/index.html'))
} catch {
  console.error('PREREQ：需要当前自有回环 dev/memory 城1、1×后端、有效 EXILE_UI_OWNER 与 web-mobile 产物；不发请求。')
  process.exit(2)
}
mkdirSync(out, { recursive: true })
const uid = randomUUID()
const readout = { mode, scenario, origin, owner: owner.owner, viewport: { width: 1440, height: 900 },
  requests: [], responses: [], clicks: [], screenshots: [], errors: [], externalRequests: [], accepted: false }
let browser
let preview
let page
let playerId

async function call(method, route, body, ops = false) {
  const headers = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (ops) headers['X-Ops-Token'] = opsToken
  else if (playerId) headers['X-Player-Id'] = playerId
  const response = await fetch(origin + route, { method, headers,
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000) })
  assert.equal(response.status, 200, `${method} ${route} HTTP200`)
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i)
  const result = await response.json()
  assert.equal(result.code, 0, `${method} ${route} code0`)
  assert.ok(result.data && typeof result.data === 'object')
  return result.data
}
const state = ({ home, peaceUntil, nextExileAt, marches }) => ({ home, peaceUntil, nextExileAt,
  marches: marches.map(({ serverNow, ...business }) => business) })
const readWorld = () => call('GET', '/world/marches')
async function until(label, read, good, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (good(value)) return value
    assert.ok(Date.now() < deadline, `${label}超时`)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

// 浏览器侧只读：要求唯一活动 WorldMap 与唯一 Game/root.api；缺字段不能当作冷却结束。
function snapshot() {
  const scene = window.cc?.director?.getScene?.()
  const maps = []
  const hosts = []
  const gifts = []
  const walk = node => {
    if (!node) return
    if (node.activeInHierarchy === true) {
      const map = node.getComponent?.('WorldMap')
      if (map) maps.push(map)
      if (node.name === 'Game') for (const component of node.components ?? []) {
        if (component?.root?.api) hosts.push(component)
      }
      if (node.name === 'giftPopup') gifts.push(node)
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(scene)
  if (maps.length !== 1 || hosts.length !== 1) return { found: false, maps: maps.length, hosts: hosts.length }
  const map = maps[0]
  const facts = map.lastExileSnapshot
  return { found: typeof map.exileRequesting === 'boolean' && map.exileCaption != null && facts != null,
    navKey: hosts[0].nav?.currentKey ?? null, worldReady: hosts[0].root.api.worldReady,
    caption: map.exileCaption?.string ?? null, coordText: map.coordLabel?.string ?? null,
    requesting: map.exileRequesting, confirmUntil: map.exileConfirmUntil,
    nextExileAt: facts?.nextExileAt, peaceUntil: facts?.peaceUntil, troopsAway: facts?.troopsAway, serverNow: facts?.serverNow,
    giftActive: gifts.length > 0 }
}

function afterDraw() {
  return new Promise(resolve => {
    const cc = window.cc
    const director = cc?.director
    const event = cc?.Director?.EVENT_AFTER_DRAW
    if (!event || typeof director?.getTotalFrames !== 'function') { resolve({ accepted: false, frames: [] }); return }
    const frames = []
    const finish = () => { clearTimeout(timer); director.off(event, tick); resolve({ accepted: frames.length === 2, frames }) }
    const tick = () => {
      const frame = director.getTotalFrames()
      if (Number.isFinite(frame) && !frames.includes(frame)) frames.push(frame)
      if (frames.length === 2) finish()
    }
    const timer = setTimeout(finish, 2000)
    director.on(event, tick)
  })
}

// 用唯一节点及独立 hitTest 装观察器，真实 mouse.click 后验证这一次 touch-start 的位置。
function observeInput({ action, token, name, within, point }) {
  const registry = window.__exileUiObservers ??= Object.create(null)
  if (action === 'read') {
    const item = registry[token]
    if (!item) return { accepted: false, events: [] }
    item.node.off('touch-start', item.callback)
    item.canvas.removeEventListener('mousedown', item.domCapture, true)
    delete registry[token]
    return { accepted: item.events.length === 1 && item.events[0].matches, events: item.events,
      dom: item.dom,
      targetUuid: item.node.uuid, targetActive: item.node.activeInHierarchy, targetValid: item.node.isValid }
  }
  const collect = (root, target) => {
    const found = []
    const walk = node => {
      if (!node) return
      if (node.name === target && node.activeInHierarchy === true) found.push(node)
      for (const child of node.children ?? []) walk(child)
    }
    walk(root)
    return found
  }
  const scene = window.cc?.director?.getScene?.()
  const hosts = within ? collect(scene, within) : [scene]
  const nodes = hosts.length === 1 ? collect(hosts[0], name) : []
  const node = nodes.length === 1 ? nodes[0] : null
  if (!node || !node.hasEventListener('touch-start') || point?.verified !== true || registry[token]) {
    return { accepted: false, reason: 'Unique active production input target required' }
  }
  const rect = document.querySelector('canvas')?.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  if (!rect) return { accepted: false, reason: 'No canvas' }
  const expected = { x: (point.x - rect.left) * dpr, y: (rect.top + rect.height - point.y) * dpr }
  if (node.getComponent('cc.UITransform')?.hitTest(new window.cc.Vec2(expected.x, expected.y), 0) !== true) {
    return { accepted: false, reason: 'Independent target hitTest failed' }
  }
  const events = []
  const callback = event => {
    const location = event?.getLocation?.()
    events.push({ type: event?.type, x: location?.x, y: location?.y,
      matches: Number.isFinite(location?.x) && Number.isFinite(location?.y)
        && Math.abs(location.x - expected.x) <= dpr * 2 && Math.abs(location.y - expected.y) <= dpr * 2 })
  }
  const canvas = document.querySelector('canvas')
  const domTarget = document.elementFromPoint(point.x, point.y)
  if (domTarget !== canvas) return { accepted: false, reason: 'Actual DOM input target is not the canvas', tag: domTarget?.tagName, id: domTarget?.id }
  const dom = []
  const domCapture = event => dom.push({ type: event.type, trusted: event.isTrusted, x: event.clientX, y: event.clientY })
  // 仅旁观 DOM 和已有生产目标；Scene 根没有 UITransform，不能挂指针监听。
  canvas.addEventListener('mousedown', domCapture, true)
  node.on('touch-start', callback)
  registry[token] = { node, callback, events, canvas, domCapture, dom }
  return { accepted: true, expected, name: node.name, targetUuid: node.uuid }
}

async function click(name, phase, within) {
  const prepared = await page.evaluate(afterDraw)
  assert.equal(prepared.accepted, true, `点击前两帧绘制：${phase}`)
  const point = await page.evaluate(resolveCocosClickPoint, { name, within })
  assert.equal(point.verified, true, `可信的实际点击坐标：${phase}`)
  const input = { token: phase, name, within, point }
  const armed = await page.evaluate(observeInput, { ...input, action: 'arm' })
  assert.equal(armed.accepted, true, `唯一活动生产监听器：${phase}`)
  let drawn
  let observed
  try {
    await page.mouse.click(point.x, point.y)
    drawn = await page.evaluate(afterDraw)
  } finally {
    observed = await page.evaluate(observeInput, { ...input, action: 'read' })
  }
  const result = { phase, point, armed, drawn, observed }
  readout.clicks.push(result)
  assert.equal(drawn?.accepted, true, `两帧绘制：${phase}`)
  assert.equal(observed?.accepted, true, `实际指针命中：${phase}`)
}
async function shot(name) {
  const file = path.join(out, name + '.png')
  await page.screenshot({ path: file })
  readout.screenshots.push(file)
}
const assertStateUnchanged = async (expected, label) => assert.deepEqual(state(await readWorld()), state(expected), label)

async function openWorld(phase, reload = false) {
  // 登录后礼包异步加载；地图先就绪不代表覆盖层已确定。先等真实响应和对应视图，再实点关闭。
  const [response] = await Promise.all([
    page.waitForResponse(value => {
      const url = new URL(value.url())
      return url.origin === origin && url.pathname === '/gift/popup' && value.request().method() === 'GET'
    }, { timeout: 25_000 }),
    reload ? page.reload({ waitUntil: 'networkidle' }) : page.goto(`${preview.origin}/?panel=world`, { waitUntil: 'networkidle' }),
  ])
  assert.equal(response.status(), 200, '启动覆盖层真实响应HTTP200')
  const result = await response.json()
  assert.equal(result.code, 0, '启动覆盖层真实响应code0')
  assert.equal(typeof result.data?.popup, 'boolean', '启动覆盖层必须明确是否显示')
  const settled = await until('世界与启动覆盖层就绪', () => page.evaluate(snapshot), value => value.found
    && value.worldReady === true && value.navKey === 'world' && value.serverNow > 0
    && value.requesting === false && value.giftActive === result.data.popup, 15_000)
  if (settled.giftActive) await click('close', `${phase}-gift-close`, 'giftPopup')
  const guideFixtureApplied = await hideGuideOverlay(page)
  assert.equal((await page.evaluate(afterDraw)).accepted, true, '启动覆盖层处理后两帧绘制')
  const ready = await page.evaluate(snapshot)
  assert.equal(ready.giftActive, false, '关闭启动弹窗后不应残留礼包遮罩')
  ;(readout.startups ??= []).push({ phase, popup: result.data.popup, closed: settled.giftActive,
    guideFixtureApplied, ready })
  return ready
}

try {
  const config = JSON.parse(readFileSync(new URL('../contract/config/global.json', import.meta.url), 'utf8')).rows
  const configuredMs = id => {
    const seconds = config.find(row => row.id === id)?.value
    assert.ok(Number.isSafeInteger(seconds) && seconds > 0, `配置 ${id}`)
    return seconds * 1000
  }
  const peaceMs = configuredMs('EXILE_PEACE_SECONDS')
  const cooldownMs = configuredMs('EXILE_COOLDOWN_SECONDS')
  const deviceId = `exile-ui-${uid}`
  const init = await call('POST', '/player/init', { requestId: `exile-ui-init-${uid}`, deviceId,
    nickName: `UI${uid.slice(0, 8)}`, clientTime: Date.now(), wxCode: '' })
  assert.equal(init.cityLevel, 1, '普通新号城1')
  assert.ok(typeof init.playerId === 'string' && init.playerId.length > 0)
  playerId = init.playerId
  readout.playerId = playerId
  readout.before = await readWorld()
  assert.deepEqual(state(readout.before), { home: readout.before.home, peaceUntil: null, nextExileAt: null, marches: [] })
  if (scenario === 'troops-away') {
    readout.fixture = await prepareExileTroop({ api: call, playerId, requestId: randomUUID,
      ops: body => call('POST', '/ops/mail/send', body, true) })
    if (mode === 'skip-march') console.log('NEGCTL skip-march：仅省略真实派兵，先召回队伍断言不变')
    else {
      const target = exileStationTarget(readout.before, readout.fixture.unit.unitId)
      const sent = await call('POST', '/world/march', { requestId: randomUUID(), toX: target.x, toY: target.y,
        units: [{ unitId: readout.fixture.unit.unitId, count: 1 }], action: 'STATION' })
      assert.notEqual(sent.march.targetType, 'PLAYER_CITY', '驻扎不得针对其他玩家城')
      assert.equal(sent.march.status, 'MARCHING')
      assert.ok(Number.isSafeInteger(sent.durationSec) && sent.durationSec >= 16 && sent.durationSec <= 45)
      readout.sent = sent
      readout.before = await until('真实驻扎到达', readWorld,
        value => value.marches.length === 1 && value.marches[0].marchId === sent.march.marchId
          && value.marches[0].status === 'STATIONED', sent.durationSec * 1000 + 10000)
    }
  }
  preview = await startPreviewServer({ root: 'client/build/web-mobile', backend: origin, port, host: '127.0.0.1' })
  preview.assertRewritten()
  readout.preview = preview.origin
  browser = await chromium.launch({ headless: true })
  readout.browser = browser.version()
  const context = await browser.newContext({ viewport: readout.viewport })
  await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), deviceId)
  const allowedOrigins = [origin, preview.origin]
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (['http:', 'https:'].includes(url.protocol) && !allowedOrigins.includes(url.origin)) {
      readout.externalRequests.push(url.origin + url.pathname)
      return route.abort('blockedbyclient')
    }
    return route.continue()
  })
  page = await context.newPage()
  page.on('pageerror', error => readout.errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') readout.errors.push(message.text()) })
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === origin && url.pathname === EXILE_PATH && request.method() === 'POST') {
      readout.requests.push({ method: request.method(), path: url.pathname,
        playerId: request.headers()['x-player-id'], body: request.postDataJSON() })
    }
  })
  page.on('response', async response => {
    if (new URL(response.url()).origin === origin && new URL(response.url()).pathname === EXILE_PATH
      && response.request().method() === 'POST') {
      try { readout.responses.push({ status: response.status(), result: await response.json() }) }
      catch (error) { readout.errors.push(`迁城回执不可读：${error.message}`) }
    }
  })
  readout.initial = await openWorld('initial')
  assert.ok(readout.initial.found && readout.initial.navKey === 'world' && readout.initial.worldReady === true)
  if (scenario === 'troops-away') {
    readout.away = readout.initial
    await shot('exile-troops-away')
    assert.equal(readout.away.caption, '先召回队伍', '真实部队在外时按钮必须显示先召回队伍')
    assert.equal(readout.away.troopsAway, 1, '按钮的在外数量必须来自唯一真实行军')
    await click('ExileButton', 'away-click-one')
    await click('ExileButton', 'away-click-two')
    await page.waitForTimeout(300)
    readout.blocked = await page.evaluate(snapshot)
    assert.equal(readout.requests.length, 0, '在外部队期间实际点击不发迁城POST')
    assert.equal(readout.blocked.confirmUntil, 0, '灰态点击不进入二次确认')
    assert.equal(readout.blocked.caption, '先召回队伍')
    await assertStateUnchanged(readout.before, '灰态点击不改完整驻扎与迁城状态')
    readout.awayArmy = exileTroopState(await call('GET', '/army/list'))
    assert.deepEqual(readout.awayArmy, exileTroopState(readout.fixture.trained)
      .map(row => row.unitId === readout.fixture.unit.unitId ? { ...row, count: row.count - 1 } : row), '唯一真实一兵在外，所有兵种库存准确')
    console.log('PASS 真实驻扎灰态：两次实际点击零POST、未进入确认、服务器状态及全兵量不变')

    readout.recall = await call('POST', '/world/recall', { requestId: randomUUID(), marchId: readout.sent.march.marchId })
    assert.equal(readout.recall.march.status, 'RETURNING')
    assert.ok(readout.recall.returnArriveAt > readout.recall.serverNow, '自然返程截止仍在未来')
    const waitMs = readout.recall.returnArriveAt - readout.recall.serverNow + 10000
    assert.ok(Number.isSafeInteger(waitMs) && waitMs > 0 && waitMs <= 55000)
    readout.returned = await until('真实一兵自然归队', readWorld, value => value.marches.length === 0, waitMs)
    assert.ok(readout.returned.serverNow >= readout.recall.returnArriveAt, '归队读回时服务器已过返程截止')
    assert.deepEqual(readout.returned.home, readout.before.home)
    assert.equal(readout.returned.nextExileAt, null)
    assert.equal(readout.returned.peaceUntil, null)
    readout.returnedArmy = exileTroopState(await call('GET', '/army/list'))
    assert.deepEqual(readout.returnedArmy, exileTroopState(readout.fixture.trained), '自然归队完整兵量恢复')
    if (mode === 'skip-refresh') console.log('NEGCTL skip-refresh：仅省略自然归队后的浏览器刷新，恢复可迁断言不变')
    else await openWorld('returned', true)
    assert.equal((await page.evaluate(afterDraw)).accepted, true, '归队恢复后两帧绘制完成')
    readout.restored = await page.evaluate(snapshot)
    await shot('exile-after-return')
    assert.equal(readout.restored.caption, '流亡迁城', '自然归队并刷新后按钮必须恢复可迁')
    assert.equal(readout.restored.troopsAway, 0)
    assert.ok(readout.restored.coordText.includes(`(${readout.returned.home.x}, ${readout.returned.home.y})`), '刷新后仍显示真实原家坐标')
    if (readout.restored.giftActive) await click('close', 'return-gift-close', 'giftPopup')
    assert.equal(readout.requests.length, 0, '归队和刷新不自动发迁城写请求')
    readout.before = readout.returned
    readout.initial = readout.restored
    console.log('PASS 自然召回归队全兵量恢复，刷新读回在外0且按钮恢复可迁')
  }
  assert.equal(readout.initial.caption, '流亡迁城')
  assert.equal(readout.initial.nextExileAt, null)
  await shot('exile-ready')

  await click('ExileButton', 'first-confirm')
  readout.firstConfirm = await page.evaluate(snapshot)
  assert.equal(readout.firstConfirm.caption, '确认迁城?')
  assert.equal(readout.requests.length, 0, '第一次点击不发迁城请求')
  await assertStateUnchanged(readout.before, '第一次确认不改变服务器状态')
  await shot('exile-confirm')
  await page.waitForFunction(() => {
    const find = n => n?.getComponent?.('WorldMap') ?? (n?.children ?? []).map(find).find(Boolean)
    return find(window.cc.director.getScene())?.exileCaption?.string === '流亡迁城'
  }, null, { timeout: 7500 })
  readout.expired = await page.evaluate(snapshot)
  assert.equal(readout.expired.confirmUntil, 0)
  assert.equal(readout.requests.length, 0, '确认过期仍无迁城请求')
  await assertStateUnchanged(readout.before, '确认超时不改变服务器状态')
  console.log('PASS 首次实际点击只确认，确认自然过期后零POST、服务器状态不变')

  await click('ExileButton', 'confirm-again')
  assert.equal((await page.evaluate(snapshot)).caption, '确认迁城?')
  if (mode === 'skip-confirm') console.log('NEGCTL skip-confirm：只省略第二次实际确认点击，其余断言不变')
  else await click('ExileButton', 'submit-confirm')
  const responseDeadline = Date.now() + 5000
  while (readout.responses.length === 0 && Date.now() < responseDeadline) await page.waitForTimeout(50)
  readout.afterSecond = await page.evaluate(snapshot)
  await shot('exile-after-second')
  assert.equal(readout.requests.length, 1, '二次确认必须且只应发出一次迁城请求')
  assert.equal(readout.responses.length, 1, '唯一迁城响应已读回')
  const sent = readout.requests[0]
  const reply = readout.responses[0]
  assert.equal(sent.playerId, playerId)
  assert.ok(typeof sent.body.requestId === 'string' && sent.body.requestId.length > 0, '客户端自动生成幂等键')
  assert.equal(reply.status, 200)
  assert.equal(reply.result.code, 0, '真实浏览器迁城HTTP成功')
  const moved = reply.result.data
  readout.after = await readWorld()
  assert.notDeepEqual(readout.after.home, readout.before.home, '迁城后独立读回主城坐标改变')
  assert.deepEqual(readout.after.home, moved.coord)
  assert.ok(['x', 'y'].every(key => Number.isInteger(moved.coord?.[key]) && moved.coord[key] >= 0
    && moved.coord[key] < readout.before.worldSize), '落点在下发世界边界内')
  assert.equal(moved.peaceUntil - moved.serverNow, peaceMs)
  assert.equal(moved.nextExileAt - moved.serverNow, cooldownMs)
  assert.equal(readout.after.peaceUntil, moved.peaceUntil)
  assert.equal(readout.after.nextExileAt, moved.nextExileAt)
  await page.waitForFunction(expected => {
    const find = n => n?.getComponent?.('WorldMap') ?? (n?.children ?? []).map(find).find(Boolean)
    const map = find(window.cc.director.getScene())
    return map?.exileCaption?.string.startsWith('冷却 ') && map.exileRequesting === false
      && map.lastExileSnapshot?.nextExileAt === expected
  }, moved.nextExileAt, { timeout: 5000 })
  readout.cooling = await page.evaluate(snapshot)
  assert.ok(readout.cooling.coordText.includes(`(${moved.coord.x}, ${moved.coord.y})`), '地图视野随真实迁城回执移动')
  console.log('PASS 二次实际点击唯一POST/code0，独立读回落点与配置时长，地图移动且按钮显示冷却')

  await click('ExileButton', 'cooldown-click-one')
  await click('ExileButton', 'cooldown-click-two')
  await page.waitForTimeout(300)
  assert.equal(readout.requests.length, 1, '冷却期间真实点击不新增写请求')
  await assertStateUnchanged(readout.after, '冷却点击不改变迁城状态')
  await shot('exile-cooling')
  await openWorld('cooldown', true)
  await page.waitForFunction(expected => {
    const find = n => n?.getComponent?.('WorldMap') ?? (n?.children ?? []).map(find).find(Boolean)
    const map = find(window.cc?.director?.getScene?.())
    return map?.exileCaption?.string.startsWith('冷却 ') && map.lastExileSnapshot?.nextExileAt === expected
  }, moved.nextExileAt, { timeout: 15_000 })
  readout.reloaded = await page.evaluate(snapshot)
  assert.ok(readout.reloaded.found && readout.reloaded.worldReady === true)
  assert.ok(readout.reloaded.coordText.includes(`(${moved.coord.x}, ${moved.coord.y})`))
  assert.equal(readout.requests.length, 1, '刷新只读回状态，不重放迁城')
  await assertStateUnchanged(readout.after, '刷新后服务器迁城状态保持')
  await shot('exile-reloaded')
  assert.deepEqual(readout.externalRequests, [], '业务请求均留在自有回环来源')
  assert.deepEqual(readout.errors, [], '页面与控制台零error')
  readout.accepted = true
  console.log('PASS 冷却点击零新POST，刷新保留新落点和冷却，零页面错误')
} catch (error) {
  readout.failure = { message: error.message, stack: error.stack }
  console.error(`FAIL 流亡UI：${error.message}`)
  process.exitCode = 1
} finally {
  if (page && !page.isClosed() && !readout.accepted) {
    try { await shot('exile-failure') } catch { /* 保留原始失败 */ }
  }
  await browser?.close()
  await preview?.close()
  writeFileSync(path.join(out, 'readout.json'), JSON.stringify(readout, null, 2) + '\n')
  console.log(`READOUT ${path.join(out, 'readout.json')} accepted=${readout.accepted}`)
}
