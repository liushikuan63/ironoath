#!/usr/bin/env node
/**
 * 职责：把「抽卡记录查得到」钉成一条能失败的运行时判据（V10；B15 §三 合规三件套的第三件）。
 * 依赖：node、playwright、**已启动的后端**、已构建的 `client/build/web-mobile`。
 *
 * 用法：
 * 必填：BACKEND_ORIGIN=http://localhost:8199（不给就退 2 并点名这个变量：静默回落到别的后端
 *   会把读数错得像产品缺陷 —— 台账 #371/#372）；端口 GH_PORT（默认 8217）
 *   BACKEND_ORIGIN=http://localhost:8199 node tools/verify-gacha-history.mjs
 * 第二段（真抽一枪再看记录）：GH_DRAW=1 —— 需要这个号的金币够抽一次，指定后必须实抽成功。
 *
 * <p><b>为什么这一相只能运行时量</b>：`buildGachaHistory` 有免引擎单测（`client/tests/GachaHistory.test.ts`），
 * 但"那颗键点得动、点了之后那一屏真的挂上去、关得掉"过的是另一条路：
 * `RecruitPanelView` 的按钮**灰掉时不吃触摸**，`GachaHistoryView` 建出来是 `active = false`，
 * 编排层要先把节点点亮再 attach。把其中任何一环写漏，964 项单测仍然全绿，而屏上永远没有这一页。
 *
 * <p><b>读的是场景图不是 DOM</b>：Cocos 把面板画在 canvas 上，DOM 里一个字都没有；
 * 组件只按注册名 `getComponent('cc.Label')` 取（release 产物会压缩类名，`constructor.name` 不可靠）。
 */
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'
import assert from 'node:assert/strict'
import { clickNodeViaCocos, resolveCocosClickPoint } from './lib/cocos-click.mjs'
import path from 'node:path'

const ROOT = path.resolve(process.env.GH_WEB_ROOT ?? 'client/build/web-mobile')
const BACKEND = process.env.BACKEND_ORIGIN ?? (() => {
  console.error('[verify-gacha-history] 缺 BACKEND_ORIGIN：不给就退回 http://localhost:8080，那可能不是本轮要打的后端（dev 约定 http://localhost:8199）')
  process.exit(2)
})()
const PORT = Number(process.env.GH_PORT ?? 8217)
const OUT = process.env.GH_OUT ?? 'tmp/gacha-history'
const WITH_DRAW = process.env.GH_DRAW === '1'

/** 在页面里读记录屏：节点在不在、亮没亮、屏上写了什么。 */
function readHistoryPanel() {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('gachaHistory')
  if (!panel) return { missing: true, active: false, texts: [] }
  const texts = []
  const walk = (n) => {
    const lab = n.getComponent('cc.Label')
    if (lab && n.activeInHierarchy && String(lab.string ?? '').trim() !== '') texts.push(lab.string)
    for (const c of n.children) walk(c)
  }
  walk(panel)
  return { missing: false, active: panel.activeInHierarchy, texts }
}

const preview = await startPreviewServer({ root: ROOT, backend: BACKEND, port: PORT, host: '127.0.0.1' })
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
await context.addInitScript((v) => localStorage.setItem('ironoath.deviceId', v),
  `gacha-history-${Date.now()}`)
const page = await context.newPage()
// 只记录真正的业务请求。遮罩上的点击也计入同一份写请求计数。
const draws = []
const histories = []
const errors = []
const isRoute = (request, method, route) => request.method() === method && new URL(request.url()).pathname === route
page.on('request', request => {
  if (isRoute(request, 'POST', '/gacha/draw')) draws.push(request.postDataJSON())
  if (isRoute(request, 'GET', '/gacha/history')) histories.push(request)
})
page.on('pageerror', error => errors.push(error.message))
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })

async function click(name, within = 'gacha') {
  const point = await clickNodeViaCocos(page, { name, within })
  assert.ok(point.clicked, within + '/' + name + ' 坐标不可验证 ' + point.reason)
  console.log('CLICK', within, name, point.x, point.y)
  return point
}

async function requestOnClick(name, method, route) {
  const [response] = await Promise.all([
    page.waitForResponse(r => isRoute(r.request(), method, route), { timeout: 8000 }),
    click(name),
  ])
  assert.equal(response.status(), 200, route)
  const body = await response.json()
  assert.equal(body.code, 0, route + ' ' + body.msg)
  return body.data
}

async function openHistory() {
  const data = await requestOnClick('history', 'GET', '/gacha/history')
  await page.waitForFunction(() => {
    const game = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
    return game.getChildByName('gachaHistory').activeInHierarchy
  }, null, { timeout: 5000 })
  const view = await page.evaluate(readHistoryPanel)
  assert.ok(view.active)
  const text = view.texts.join(' ｜ ')
  assert.match(text, /抽取记录/)
  assert.ok(text.includes('记录保留 ' + data.retentionDays + ' 天'), text)
  assert.doesNotMatch(text, /pool_|hero_/)
  console.log('HISTORY', data.records.length, text)
  return { records: data.records, text }
}

async function closeHistory() {
  await click('CloseButton', 'gachaHistory')
  await page.waitForFunction(() => {
    const game = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
    return game.getChildByName('gachaHistory').activeInHierarchy === false
  }, null, { timeout: 5000 })
}

try {
  if (process.env.GH_NEGCTL === 'no-history-request') {
    await context.route('**/gacha/history*', route => route.abort('failed'))
  }
  await page.goto(preview.origin + '/?panel=gacha')
  await page.waitForFunction(() => {
    const game = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
    return game?.getChildByName('gacha')?.getChildByName('history')?.activeInHierarchy
  }, null, { timeout: 60000 })
  await hideGuideOverlay(page)
  const before = await page.evaluate(readHistoryPanel)
  assert.equal(before.missing, false)
  assert.equal(before.active, false)
  await page.screenshot({ path: path.resolve(OUT, 'closed.png') })
  const empty = await openHistory()
  assert.equal(empty.records.length, 0)
  assert.match(empty.text, /还没有抽取记录/)
  await page.screenshot({ path: path.resolve(OUT, 'empty.png') })

  // 用同一个屏幕点验证遮挡和解除遮挡。在关闭前，底层按钮不得发起写请求。
  const covered = await click('drawOnce')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  assert.ok((await page.evaluate(readHistoryPanel)).active)
  assert.equal(draws.length, 0, '遮罩穿透到抽取按钮')
  await closeHistory()
  assert.equal(draws.length, 0, '关闭记录前已发起抽取')
  console.log('MASKED draw requests', draws.length)

  if (WITH_DRAW) {
    const point = await page.evaluate(resolveCocosClickPoint, { within: 'gacha', name: 'drawOnce' })
    assert.ok(point.verified && point.x === covered.x && point.y === covered.y)
    const [result] = await Promise.all([
      requestOnClick('drawOnce', 'POST', '/gacha/draw'),
      page.waitForResponse(r => isRoute(r.request(), 'GET', '/gacha/pools') && draws.length === 1, { timeout: 10000 }),
    ])
    assert.equal(draws.length, 1)
    assert.equal(draws[0].count, 1)
    assert.equal(result.results.length, 1)
    // 卡池响应先于 Cocos 重绘到达。等旧按钮销毁且本次结果已绘制，再点新的记录入口。
    await page.waitForFunction(hero => {
      const game = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      const panel = game.getChildByName('gacha')
      return panel.getChildByName('history')?.activeInHierarchy
        && panel.children.some(node => node.activeInHierarchy && node.getComponent('cc.Label')?.string.startsWith(hero))
    }, result.results[0].name, { timeout: 8000 })
    await page.screenshot({ path: path.resolve(OUT, 'drawn.png') })
    const after = await openHistory()
    await page.screenshot({ path: path.resolve(OUT, 'after-draw.png') })
    assert.equal(after.records.length, 1)
    assert.equal(after.records[0].poolId, draws[0].poolId)
    assert.equal(after.records[0].heroId, result.results[0].heroId)
    assert.equal(after.records[0].isPity, result.results[0].isPity)
    assert.match(after.text, /刚刚/)
    assert.doesNotMatch(after.text, /还没有抽取记录/)
    assert.ok(after.text.includes(result.results[0].name), '记录未显示实际抽到的武将')
    await closeHistory()
  }
  assert.equal(histories.length, WITH_DRAW ? 2 : 1)
  assert.equal(draws.length, WITH_DRAW ? 1 : 0)
  assert.deepEqual(errors, [])
  console.log('[verify-gacha-history] PASS', { histories: histories.length, draws: draws.length,
    drawPhase: WITH_DRAW ? 'PASS' : 'NO_RUN (GH_DRAW != 1)', errors })
} catch (error) {
  await page.screenshot({ path: path.resolve(OUT, 'failure.png') }).catch(() => {})
  console.error('[verify-gacha-history] FAIL', { histories: histories.length, draws: draws.length, errors }, error)
  process.exitCode = 1
} finally {
  await browser.close()
  await preview.close()
}
