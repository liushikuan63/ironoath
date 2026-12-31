#!/usr/bin/env node
/**
 * 职责：检查关卡行与结算版式、体力购买、挑战回执，以及 960×360 下扫荡奖励的首屏可见性。
 * 短屏在当前页切换真实视口，通过 attachChallenge 和 attachSweep 展示固定战果，布局夹具与 HTTP 回执分别留证。
 * 依赖：node、playwright、**已启动的后端**、已构建的 `client/build/web-mobile`。
 *
 * 用法：
 * 必填：BACKEND_ORIGIN=http://localhost:8199 —— 不给会立刻退 2 并点名这个变量：静默回落到别的后端，读数错得像产品缺陷（台账 #371/#372）；端口 STAGE_PORT（默认 8195，同机并发时换一个）
 *   BACKEND_ORIGIN=http://localhost:8199 STAGE_PORT=8195 node tools/verify-stage-summary-runtime.mjs
 *
 * STAGE_SUMMARY_DEVICE 指向已通过公共接口上阵、训练、解锁首关的合成号。加 STAGE_SUMMARY_REQUIRE_FULL=1 强制 A。
 * 默认空号走 B。仅无外部账号的 B 版式检查允许解锁首行，证据中单列。
 *
 * <p><b>为什么单独跑这一份</b>：#316 与 #319 各修过一处「SHRINK 标签没盒子」（弹层行、战报行），
 * 本仓库里同族还剩这一处：`StagePanelView.buildSummary` 的 `SummaryText` 走本地 `addLabel`，
 * 那个助手只 `addComponent(UITransform)` 不给尺寸，于是默认 100×100 —— 摘要是五行上下的多行文本
 * （结算 / 体力 / 差额 / 奖励 / 损失），100 宽会把每一行再挤成两三行。
 *
 * <p><b>对照组是这份量具的关键一条</b>：探针里现建一个裸 `UITransform` 读出默认宽就是 100。
 * 没有它，"`w > 400` 说明修过了"只是我的断言而不是证据（默认值万一不是 100，判据永远为真）。
 *
 * <p><b>体力那三份读口都被钉死</b>（`/stamina`、`/stamina/buy`、`/resource/detail`）：
 * dev 新号的金币与今日已购是随机的，不钉死的话"点一下能不能买成"这条判据每次跑都在换前提。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { clickNodeViaCocos } from './lib/cocos-click.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'

// 必须显式给后端：静默回落到 http://localhost:8080 等于"打到另一台机器上读数"，
// 而读数错得像产品缺陷（2026-09-21 实测：变量名传错时一份量具红了 13 条，客户端与夹具都没错）。
const BACKEND = process.env.BACKEND_ORIGIN ?? (() => {
  console.error('[stage-summary] 缺 BACKEND_ORIGIN：不给就退回 http://localhost:8080，那可能不是本轮要打的后端（dev 约定 http://localhost:8199）')
  process.exit(2)
})()
const PORT = Number(process.env.STAGE_PORT ?? 8195)
// 可交接由公共API真实准备的账号；不替换页面收到的武将或兵力。
const DEVICE = process.env.STAGE_SUMMARY_DEVICE ?? `stage-summary-${Date.now()}`
const REQUIRE_FULL = process.env.STAGE_SUMMARY_REQUIRE_FULL === '1'
const OUT = path.resolve(process.cwd(), 'client/build/stage-summary-verify')
mkdirSync(OUT, { recursive: true })
/** 记录发出去的 `POST /stamina/buy` 请求体，用来断言"这一按真的发出去了、且带了幂等键" */
const BUY_CALLS = []

let pass = 0
let fail = 0
const check = (msg, actual, expected) => {
  if (actual === expected) {
    pass += 1
    console.log(`  PASS  ${msg}（${String(actual)}）`)
  } else {
    fail += 1
    console.log(`  FAIL  ${msg}：期望 ${String(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}
const checkTrue = (msg, actual) => check(msg, actual, true)

const preview = await startPreviewServer({ root: 'client/build/web-mobile', backend: BACKEND, port: PORT })
console.log(`=== 关卡摘要版式运行时验收：产物经 ${preview.origin}，后端 ${BACKEND} ===`)

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1280, height: 592 } })
await context.addInitScript((value) => {
  localStorage.setItem('ironoath.deviceId', value)
}, DEVICE)

const cors = (request) => ({
  'access-control-allow-origin': request.headers()['origin'] ?? '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
})
const reply = async (route, data) => route.fulfill({
  status: 200,
  headers: { ...cors(route.request()), 'content-type': 'application/json' },
  body: JSON.stringify({ code: 0, msg: '成功', data, serverNow: Date.now() }),
})
const passthrough = async (route) => {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: cors(route.request()) })
    return true
  }
  return false
}
const STAMINA_NOW = Date.now()
/**
 * 体力的"当前状态"，会被 `/stamina/buy` 推进 —— 面板买完之后必须**重读**才拿得到新值，
 * 所以这份夹具不能是静态的：静态的话"重读到了吗"这条判据根本测不出来（实测就是这样：
 * 第一版把三份读口都写死，买完那一条永远显示 84/120，看着像客户端没刷新）。
 */
const STAMINA = {
  current: 84, cap: 120, recoverPerHour: 5, nextPointAt: STAMINA_NOW + 192_000,
  boughtToday: 2, buyCostGold: 20,
}
const staminaBody = () => ({ ...STAMINA, serverNow: Date.now() })
/** 真点「挑战」那一相：发出去的请求体（要数次数、要核幂等键） */
const CHALLENGE_CALLS = []
const CHALLENGE_RECEIPTS = []

/** 转发真实上游状态和原始字节，不把业务失败包成code0。 */
async function forwardChallengeReceipt(route) {
  if (await passthrough(route)) return
  const request = route.request()
  const rawRequest = request.postData()
  const posted = JSON.parse(rawRequest ?? '{}')
  CHALLENGE_CALLS.push(posted)
  const receipt = { rawRequest, method: request.method(), playerId: request.headers()['x-player-id'] ?? null,
    requestId: posted.requestId ?? null,
    stageId: posted.stageId ?? null, status: null, rawBody: null, code: null, data: null, error: null }
  CHALLENGE_RECEIPTS.push(receipt)
  try {
    const upstream = await route.fetch({ maxRedirects: 0 })
    receipt.status = upstream.status()
    const body = await upstream.body()
    receipt.rawBody = body.toString('utf8')
    try {
      const envelope = JSON.parse(receipt.rawBody)
      receipt.code = envelope?.code ?? null
      receipt.data = envelope?.data ?? null
    } catch (error) { receipt.error = 'Invalid upstream JSON: ' + String(error) }
    await route.fulfill({ response: upstream, body })
  } catch (error) {
    receipt.error = (receipt.error ? receipt.error + '; ' : '') + 'Upstream/forward failed: ' + String(error)
    try { await route.abort('failed') } catch (abortError) {
      receipt.error += '; abort failed: ' + String(abortError)
    }
  }
}

function challengeReceiptIssues(receipts, requests) {
  const issues = []
  if (requests.length !== 1 || receipts.length !== 1) {
    return ['Expected exactly one challenge request and one upstream receipt; requests=' + requests.length
      + ', receipts=' + receipts.length]
  }
  const receipt = receipts[0], request = requests[0], data = receipt.data
  if (receipt.method !== 'POST' || typeof receipt.playerId !== 'string' || !receipt.playerId
      || typeof request.requestId !== 'string' || !request.requestId.trim()
      || typeof request.stageId !== 'string' || !request.stageId
      || receipt.requestId !== request.requestId || receipt.stageId !== request.stageId) {
    issues.push('Upstream receipt must match this POST requestId and stageId')
  }
  if (receipt.error || receipt.status !== 200 || receipt.code !== 0
      || typeof receipt.rawBody !== 'string' || receipt.rawBody.length === 0) {
    issues.push('Expected authentic HTTP200/code0 JSON receipt: ' + JSON.stringify({
      status: receipt.status, code: receipt.code, error: receipt.error }))
  }
  const nonnegative = value => Number.isInteger(value) && value >= 0
  const stars = value => nonnegative(value) && value <= 3
  if (!data || typeof data.reportId !== 'string' || !data.reportId
      || !data.stars || !['cleared', 'noLoss', 'withinRounds'].every(key => typeof data.stars[key] === 'boolean')
      || !stars(data.stars.total) || !stars(data.starsEarned) || typeof data.newBest !== 'boolean'
      || !Array.isArray(data.rewards) || !Array.isArray(data.losses)
      || !nonnegative(data.staminaCost) || !nonnegative(data.staminaCharged) || !nonnegative(data.serverNow)
      || data.progress?.stageId !== request.stageId || !stars(data.progress?.stars)
      || !['bestRounds', 'clearedAt', 'sweepCount'].every(key => nonnegative(data.progress?.[key]))) {
    issues.push('Missing or invalid real ChallengeStageResp fields or matching progress.stageId')
  }
  return issues
}

function stageFullBranchIssues(required, executed) {
  return required && executed !== true ? ['Required full A branch with all eight original assertions did not execute'] : []
}

// 固定挑战前最后一次真实读数。提交后自动刷新的阵容和兵力不能用作选阵依据。
const reads = {}
let branchAExecuted = false
let unlockFixture = false
for (const endpoint of ['stage', 'hero', 'army']) {
  await context.route('**/' + endpoint + '/list*', async route => {
    if (await passthrough(route)) return
    const upstream = await route.fetch()
    const { code, data } = await upstream.json()
    reads[endpoint] = { player: route.request().headers()['x-player-id'], status: upstream.status(), code, data }
    const first = data?.stages?.[0]
    if (endpoint === 'stage' && !process.env.STAGE_SUMMARY_DEVICE && !REQUIRE_FULL && first?.unlocked === false) {
      // 保留未满 5 级的新号对照。外部准备的 A、B 号都不进入这条路径。
      unlockFixture = true
      return reply(route, { ...data, stages: [{ ...first, unlocked: true, lockedReason: null }, ...data.stages.slice(1)] })
    }
    await route.fulfill({ response: upstream })
  })
}
// 挑战**不打桩**：把请求记下来、把服务端的真响应原样转回去。这一相要验的正是
// 「真结算到手后摘要带亮不亮」，用夹具替掉它等于把要验的那一段抽走。
await context.route('**/stage/challenge*', forwardChallengeReceipt)
// 体力三份读口都钉死：dev 新号的金币与今日已购是随机的，
// 不钉死的话"点一下能不能买成"这条判据每次跑都在换前提
await context.route('**/stamina/buy*', async (route) => {
  if (await passthrough(route)) return
  BUY_CALLS.push(JSON.parse(route.request().postData() ?? '{}'))
  STAMINA.current = 104
  STAMINA.boughtToday = 3
  STAMINA.buyCostGold = 40
  await reply(route, {
    stamina: staminaBody(),
    granted: 20, costGold: 20, boughtToday: 3,
  })
})
await context.route('**/stamina*', async (route) => {
  if (await passthrough(route)) return
  // `**/stamina*` 也吃得到 `/stamina/buy`，让给上面那条处理
  if (route.request().url().includes('/stamina/buy')) {
    await route.fallback()
    return
  }
  await reply(route, staminaBody())
})
await context.route('**/resource/detail*', async (route) => {
  if (await passthrough(route)) return
  await reply(route, {
    resources: [{
      type: 'GOLD', current: 5000, cap: 100000, protectedAmount: 0,
      perHour: 0, lastSettle: STAMINA_NOW, full: false, breakdown: [],
    }],
    serverNow: STAMINA_NOW,
  })
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text())
})

const url = new URL(`${preview.origin}/`)
url.searchParams.set('panel', 'stage')
await page.goto(url.toString(), { waitUntil: 'networkidle' })
// 自检：产物里那两处写死的后端地址有没有真的被改写成本轮要打的那棵。
// 漏了这一句，传错变量名就是"打到另一台机器上读数"，红得像是产品缺陷（台账 #371）。
preview.assertRewritten()
await page.waitForFunction(() => window.cc !== undefined && window.cc.director.getScene() !== null)
await hideGuideOverlay(page)

/** 读摘要标签与它所在面板的盒子；顺带把面板节点在不在报出来 */
const BOX = `(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  if (panel === undefined || panel === null) return { found: false }
  let label = null
  let title = null
  let summaryPanel = null
  const walk = (node) => {
    if (node.name === 'SummaryText') label = node
    if (node.name === 'SummaryTitle') title = node
    if (node.name === 'SummaryPanel') summaryPanel = node
    for (const child of node.children) walk(child)
  }
  walk(panel)
  if (label === null || summaryPanel === null) {
    return { found: true, hasLabel: label !== null, hasPanel: summaryPanel !== null }
  }
  const box = label.getComponent('cc.UITransform')
  const frame = summaryPanel.getComponent('cc.UITransform')
  // 行与摘要面板是同一个父节点的兄弟，位置都在同一套节点坐标里 —— 直接比矩形
  let rowsOver = 0
  let rows = 0
  const walkRows = (node) => {
    if (node.name === 'StageRow' && node.active) {
      rows += 1
      const h = node.getComponent('cc.UITransform').height
      const top = node.position.y + h / 2
      const bottom = node.position.y - h / 2
      const pTop = summaryPanel.position.y + frame.height / 2
      if (bottom < pTop) rowsOver += 1
    }
    for (const child of node.children) walkRows(child)
  }
  walkRows(panel)
  return {
    found: true, hasLabel: true, hasPanel: true,
    w: box.width, h: box.height, panelW: frame.width, panelH: frame.height,
    active: summaryPanel.active, rows, rowsOver,
    title: title?.getComponent('cc.Label')?.string,
    text: label.getComponent('cc.Label').string,
  }
})()`

let box = null
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(500)
  box = await page.evaluate(BOX)
  if (box?.hasLabel === true && box?.hasPanel === true) break
}
check('关卡面板里有摘要标签与摘要面板', box?.hasLabel === true && box?.hasPanel === true, true)
// 公共API备号后会再次登录。离线汇总关闭后还可能展示礼包，按真实关闭键
// 逐层处理并查回，否则节点几何读数可通过而鼠标与截图仍被覆盖层挡住。
for (let attempt = 0; attempt < 4; attempt += 1) {
  await hideGuideOverlay(page)
  const modalClose = await page.evaluate(() => {
    const c = window.cc, scene = c.director.getScene()
    const modals = []
    let button = null
    const findButton = (node, name) => {
      if (!node.activeInHierarchy || button) return
      if (node.name === name) { button = node; return }
      for (const child of node.children) findButton(child, name)
    }
    const walk = node => {
      if (!node.activeInHierarchy) return
      if (node.name === 'OfflineReport' || node.name === 'giftPopup') {
        button = null
        findButton(node, node.name === 'OfflineReport' ? '离线汇总知道了' : 'close')
        if (button) {
          const world = button.getComponent('cc.UITransform').convertToWorldSpaceAR(new c.Vec3())
          const size = c.view.getVisibleSize(), rect = document.querySelector('canvas').getBoundingClientRect()
          modals.push({ modal: node.name, x: rect.left + world.x / size.width * rect.width,
            y: rect.top + (1 - world.y / size.height) * rect.height })
        }
      }
      for (const child of node.children) walk(child)
    }
    walk(scene)
    // 同级后绘制的模态拥有输入优先权，不能先点遍历到的下层关闭键。
    return modals.at(-1) ?? null
  })
  if (!modalClose) continue
  console.log('  启动覆盖层真实关闭 ' + JSON.stringify(modalClose))
  await page.screenshot({ path: path.join(OUT, `stage-startup-${attempt}.png`) })
  await page.mouse.click(modalClose.x, modalClose.y)
  try {
    await page.waitForFunction(name => {
      const scene = window.cc.director.getScene()
      const visible = node => node.activeInHierarchy
        && (node.name === name || node.children.some(visible))
      return !visible(scene)
    }, modalClose.modal, { timeout: 3000 })
  } catch (error) {
    await page.screenshot({ path: path.join(OUT, 'stage-startup-blocked.png') })
    throw error
  }
  checkTrue(`启动覆盖层通过真实关闭键退出（${modalClose.modal}）`, true)
}
await hideGuideOverlay(page)
// 对照组：不设尺寸时 UITransform 的默认宽就是 100 —— 没有这条，"`w > 400` 说明修过了"
// 只是我的断言，不是证据（默认值万一不是 100，这条判据就永远为真）。
const control = await page.evaluate(`(() => {
  const node = new window.cc.Node('Control')
  // 取组件只用注册名：全局命名空间里的类对象直接 addComponent 会被引擎按"非本场景类"拒掉
  node.addComponent('cc.UITransform')
  return node.getComponent('cc.UITransform').width
})()`)
check('对照组：新建 UITransform 的默认宽就是 100（判据盯的正是这个默认值）', control, 100)
checkTrue('摘要标签的盒子按面板内框给（不再是默认 100 宽）',
  box !== null && box.w > 400 && box.w <= box.panelW)
checkTrue('空摘要已挂载到滚动正文，宽度按真实卡片给', box !== null && box.w > 400)

// 把二十段长摘要喂进真实渲染路径；短摘要可能已完全放得下，不能拿它冒充滚动前提。
const shown = await page.evaluate(`(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  const view = panel?.getComponent('StagePanelView')
  if (view === undefined || view === null) return false
  view.showBlocked([
    '本次无法出战',
    '请在军营检查可用兵力',
    '上次出战记录',
    '获得 木材 ×12,400 · 石料 ×8,600 · 金币 ×2,300 · 经验 ×41,000 · 加速道具（1 小时） ×2',
    '损失 T1 重步 ×1,240 · T2 弓手 ×380 · T3 骑兵 ×55（按阶级列，只给总数看不出掉的是哪档）',
    ...Array.from({ length: 15 }, (_, i) => '附加明细第' + (i + 1) + '行：金币与战损来源分别列示'),
  ].join('\\n'))
  return true
})()`)
checkTrue('摘要能画出来（真实组件喂入二十段长文案）', shown)
await page.waitForTimeout(400)
const after = await page.evaluate(BOX)
check('喂进去的摘要有二十段（无截断）',
  (after?.text ?? '').split('\n').filter((line) => line.length > 0).length, 20)
check('摘要面板显示中', after?.active, true)
check('摘要独立展示时关卡行全部收起', after?.rows, 0)
check('没有一行压在摘要面板上（两层半透明文字叠在一起就是这坨）', after?.rowsOver, 0)
// getBoundingBoxToWorld 会把滚动内容和子节点算进遮罩。只转换各节点自身的四角，保持世界坐标口径一致。
function readSummaryDialog() {
  const c = window.cc, game = c.director.getScene().getChildByName('Canvas').getChildByName('Game')
  const panel = game.getChildByName('stage').getChildByName('SummaryPanel'), card = panel.getChildByName('SummaryCard')
  const mask = panel.getChildByName('DialogContent'), scroll = mask.getComponent('cc.ScrollView')
  const close = panel.getChildByName('SummaryCloseButton'), nav = game.getChildByName('NavBar')
  const bounds = node => {
    const t = node.getComponent('cc.UITransform')
    const corners = [0, 1].flatMap(x => [0, 1].map(y => t.convertToWorldSpaceAR(
      new c.Vec3((x - t.anchorX) * t.width, (y - t.anchorY) * t.height, 0))))
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y)
    return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) }
  }
  const labels = ['SummaryTitle', 'SummaryText', 'SummaryReward', 'SummaryNote'].map(name => {
    const node = scroll.content.getChildByName(name)
    const label = node.getComponent('cc.Label')
    const { r, g, b, a } = label.color
    return { name, active: node.activeInHierarchy && label.enabled, text: label.string,
      font: label.fontSize, color: [r, g, b, a], box: bounds(node) }
  })
  const { width, height } = c.view.getVisibleSize()
  return { width, height, card: bounds(card), mask: bounds(mask), nav: bounds(nav), back: bounds(close), labels,
    bodyHeight: scroll.content.getComponent('cc.UITransform').height,
    masked: mask.activeInHierarchy && mask.getComponent('cc.Mask')?.enabled && scroll.enabled,
    close: close.activeInHierarchy && close.hasEventListener('touch-start') }
}
const dialog = await page.evaluate(readSummaryDialog)
checkTrue('结算卡片位于真实可视区并让开导航', dialog.card.bottom >= dialog.nav.top && dialog.card.top <= dialog.height)
checkTrue('长结算正文保留完整高度，可通过ScrollView读取', dialog.masked && dialog.bodyHeight > dialog.mask.top - dialog.mask.bottom)
checkTrue('返回关卡按钮有生产触摸监听', dialog.close)
await hideGuideOverlay(page)
await page.screenshot({ path: path.join(OUT, 'stage-summary.png') })
async function closeStageSummary() {
  await hideGuideOverlay(page)
  const hit = await page.evaluate(() => {
    const c = window.cc, panel = c.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('stage').getChildByName('SummaryPanel')
    const n = panel.getChildByName('SummaryCloseButton'); if (!panel.active || !n?.hasEventListener('touch-start')) return null
    const world = n.getComponent('cc.UITransform').convertToWorldSpaceAR(new c.Vec3()), size = c.view.getVisibleSize(), rect = document.querySelector('canvas').getBoundingClientRect()
    return { x: rect.left + world.x / size.width * rect.width, y: rect.top + (1 - world.y / size.height) * rect.height }
  })
  if (!hit) return false
  await page.mouse.click(hit.x, hit.y)
  await page.waitForFunction(() => !window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('stage').getChildByName('SummaryPanel').active)
  return true
}
checkTrue('正常点击返回关卡成功', await closeStageSummary())
check('正常返回后关卡行重新可见', (await page.evaluate(BOX)).rows > 0, true)

// 行标签的盒子：锚点在中心又没设宽度时，左对齐的文字起点会跑到行的左边界外面（标题被屏幕裁字）
const rowBox = await page.evaluate(`(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  let row = null
  const walk = (node) => { if (node.name === 'StageRow' && node.active) row = node; for (const c of node.children) if (c.active) walk(c) }
  walk(panel)
  if (row === null) return { found: false }
  const title = (row.children || []).find((c) => c.name === 'Title')
  const t = title?.getComponent('cc.UITransform')
  return {
    found: true,
    rowW: row.getComponent('cc.UITransform').width,
    titleW: t?.width ?? null,
    // 行的局部坐标里，文字盒子的左边缘（锚点 0 = 左）
    titleLeft: (t === undefined || t === null) ? null : title.position.x - t.anchorX * t.width,
    titleOverflow: title.getComponent('cc.Label').overflow === window.cc.Label.Overflow.SHRINK,
  }
})()`)
check('行上有标题标签且读得到盒子', rowBox?.found, true)
checkTrue('标题盒子的左边缘在行的框内（不再从行的左边界外面起笔）',
  rowBox !== null && rowBox.titleLeft >= -rowBox.rowW / 2)
checkTrue('标题盒子按行的可用宽度给（不是默认 100）', rowBox?.titleW > 300)
check('长文案超宽时是缩字而不是溢出（overflow=SHRINK）', rowBox?.titleOverflow, true)

// 行与摘要都不许压到导航条底下 —— "画了但玩家看不见"比少画一行更难发现
const navClip = await page.evaluate(`(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  if (game === undefined || game === null) return { found: false }
  let nav = null
  const findNav = (node) => { if (node.name === 'NavBar') nav = node; for (const c of node.children) findNav(c) }
  findNav(game)
  if (nav === null) return { found: false }
  const navTop = nav.worldPosition.y + nav.getComponent('cc.UITransform').height / 2
  const hits = []
  const walk = (node) => {
    if ((node.name === 'StageRow' || node.name === 'SummaryPanel') && node.active) {
      const bottom = node.worldPosition.y - node.getComponent('cc.UITransform').height / 2
      if (bottom < navTop) hits.push(node.name)
    }
    for (const c of node.children) if (c.active) walk(c)
  }
  walk(game)
  return { found: true, hits }
})()`)
check('导航条找得到', navClip?.found, true)
check('没有行、也没有摘要框压在导航条底下', navClip?.hits.length, 0)

// 截断通知必须看得见、且落在行区与摘要之间（钉死在"第 7 行下面"会飘进摘要框里）
const notice = await page.evaluate(`(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  let noticeNode = null
  let summary = null
  let lastRowBottom = null
  const walk = (node) => {
    if (node.name === 'Overflow' && node.active) noticeNode = node
    if (node.name === 'SummaryPanel' && node.active) {
      summary = node.worldPosition.y + node.getComponent('cc.UITransform').height / 2
    }
    if (node.name === 'StageRow' && node.active) {
      const bottom = node.worldPosition.y - node.getComponent('cc.UITransform').height / 2
      if (lastRowBottom === null || bottom < lastRowBottom) lastRowBottom = bottom
    }
    for (const c of node.children) if (c.active) walk(c)
  }
  walk(panel)
  if (noticeNode === null) return { found: false }
  return {
    found: true,
    text: noticeNode.getComponent('cc.Label').string,
    y: noticeNode.worldPosition.y, summaryTop: summary, lastRowBottom,
    navTop: game.getChildByName('NavBar').worldPosition.y + game.getChildByName('NavBar').getComponent('cc.UITransform').height / 2,
  }
})()`)
check('翻页那一格找得到', notice?.found, true)
// #450 之前这一格印的是「另有 N 关未显示」——#307 说清了那句话的问题："话说诚实了，
// 但那 N 关永远拿不到"。关卡换成真分页之后，这一格改说"第几页 / 共几关"，判据跟着换形状。
checkTrue('那一格说的是分页位置而不是"还有多少关看不见"（具体数字随窗口高度变，不钉死）',
  /^第 \d+\/\d+ 页 · 共 \d+ 关$/.test(notice?.text ?? ''))
checkTrue('返回后页码位于最后一行之下、导航之上',
  notice !== null && notice.y < notice.lastRowBottom && notice.y > notice.navTop)
console.log(`  截图：${path.join(OUT, 'stage-summary.png')}`)

// ---------- 体力那一条 + 买一次（B26 S22：`staminaView` / `staminaBuy` 第一次有玩家入口） ----------

const BAND = `(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  if (panel === undefined || panel === null) return { found: false }
  const text = (name) => {
    let hit = null
    const walk = (node) => {
      if (node.name === name) hit = node.getComponent('cc.Label')?.string ?? ''
      for (const c of node.children) walk(c)
    }
    walk(panel)
    return hit
  }
  let band = null
  let button = null
  const spans = []
  const find = (node) => {
    if (node.name === 'StaminaBand') band = node
    if (node.name === 'BuyStaminaButton') button = node
    if (node.name === 'StaminaText' || node.name === 'BuyText') {
      const t = node.getComponent('cc.UITransform')
      spans.push({
        name: node.name,
        want: node.getComponent('cc.Label')?.fontSize ?? 0,
        left: node.worldPosition.x - t.width * t.anchorX,
        right: node.worldPosition.x + t.width * (1 - t.anchorX),
        top: node.worldPosition.y + t.height * (1 - t.anchorY),
        bottom: node.worldPosition.y - t.height * t.anchorY,
      })
    }
    for (const c of node.children) find(c)
  }
  find(panel)
  const a = spans.find((s) => s.name === 'StaminaText')
  const b = spans.find((s) => s.name === 'BuyText')
  // 两行都左对齐上下排：横向重叠本来就该有，但**字形带**不许撞上。
  // 下限按字号（em）算而不是按行盒：行盒 ≈ 字号×1.5，两行行盒相切并不代表玩家看见字叠
  // （#365 的教训）。#368/#369 把盒高抬到"装得下一行字"的实测下限之后，这条按行盒写的判据
  // 把中心距 28px、字号 17/15 的健康两行判成了红 —— 红的是判据，不是版式。
  const need = ((a?.want ?? 0) + (b?.want ?? 0)) / 2 + 4
  const centerGap = (a === undefined || b === undefined)
    ? null : Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2)
  const stacked = centerGap === null ? null : centerGap >= need
  return {
    found: true,
    bandActive: band !== null && band.active,
    hasButton: button !== null,
    stacked,
    wantA: a?.want ?? 0,
    wantB: b?.want ?? 0,
    centerGap: centerGap === null ? null : Math.round(centerGap),
    need: Math.round(need),
    // 左对齐真的设上了：addLabel 默认是 CENTER，忘了改会把两行文字往中间飘
    textInset: (a !== undefined && band !== null)
      ? a.left - (band.worldPosition.x - band.getComponent('cc.UITransform').width / 2) : null,
    staminaText: text('StaminaText'),
    buyText: text('BuyText'),
    headerText: text('Header'),
  }
})()`

let band = null
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(500)
  band = await page.evaluate(BAND)
  if (band?.bandActive === true) break
}
check('体力那一条画出来了（`/stamina` 到手且带子激活）', band?.bandActive, true)
check('那一条的两行字形带不相交（中心距 ≥ 两行字号之和的一半 + 4；行盒相交不算，#365）',
  band?.stacked, true)
// 字号读成 0 时上一条的 `need` 会小到恒真 ⇒ 先自证两个数都读到了
checkTrue('反空转前置：两行的字号都读到了（读不到则上一条恒真）',
  band !== null && band.wantA > 0 && band.wantB > 0)
checkTrue('两行都从带子的左内边起笔（没留在默认的中心对齐上）',
  band !== null && band.textInset >= 0 && band.textInset <= 40)
checkTrue('那一条写的是当前/上限与恢复倒计时（不是只有个数字）',
  band !== null && band.staminaText.includes('84/120') && band.staminaText.includes('后 +1'))
checkTrue('价格、今日已购与金币余额都摆出来了', band !== null
  && band.buyText.includes('20 金币') && band.buyText.includes('今日已购 2 次')
  && band.buyText.includes('金币 5000'))
check('表头不再同屏印第二个「体力」（谁新听谁的，两个数迟早有一个是旧的）',
  band?.headerText.includes('体力'), false)

const tappedBuy = await page.evaluate(`(() => {
  const game = window.cc.director.getScene().getChildByName('Canvas')?.getChildByName('Game')
  const panel = game?.getChildByName('stage')
  let hit = null
  const walk = (node) => { if (node.name === 'BuyStaminaButton') hit = node; for (const c of node.children) walk(c) }
  walk(panel)
  if (hit === null) return false
  hit.emit(hit.hasEventListener('touch-end') ? 'touch-end' : 'touch-start')
  return true
})()`)
checkTrue('按得到那颗「买体力」', tappedBuy)
await page.waitForTimeout(1500)
check('点一次只发一个 `/stamina/buy`', BUY_CALLS.length, 1)
check('请求体里是 times=1', BUY_CALLS[0]?.times, 1)
checkTrue('扣金币的写口带了幂等键（没带就等于允许重放刷体力）',
  typeof BUY_CALLS[0]?.requestId === 'string' && BUY_CALLS[0].requestId.length > 0)
const after2 = await page.evaluate(BAND)
checkTrue('买完那一条按重读到的响应更新（104/120、今日已购 3 次、下一次 40 金币）',
  after2 !== null && after2.staminaText.includes('104/120')
    && after2.buyText.includes('今日已购 3 次') && after2.buyText.includes('40 金币'))
const receipt = await page.evaluate(BOX)
check('买体力回执标题', receipt?.title, '体力已到账')
checkTrue('回执写在摘要带上：到账与扣币都照服务端说的念',
  (receipt?.text ?? '').includes('到账 20 体力 · 扣 20 金币'))
// 反空转的另一半：**字在 ≠ 看得见**。`attach()` 里那句 hideSummary() 只把面板关掉、不清字，
// 所以只读 text 的话，「回执被这次写操作自己触发的列表刷新抹掉」这一整类缺陷都是绿的
checkTrue('摘要面板此刻还亮着（等得到刷新回来，回执不会被自己抹掉）',
  receipt?.active === true)
await page.screenshot({ path: path.join(OUT, 'stage-stamina-bought.png') })
console.log(`  截图：${path.join(OUT, 'stage-stamina-bought.png')}`)

// ---------- 真点一次「挑战」：结算要走到摘要带上（#354 只钉到"送到了"，这一相钉"看得见"） ----------
checkTrue('读完买体力回执后正常返回关卡', await closeStageSummary())
await hideGuideOverlay(page)
const navigation = []
// 重新实点关卡入口，等这次关卡刷新完成再读首行，避免触碰过期的阵容快照。
if (!await page.evaluate(() => {
  const active = n => n.activeInHierarchy && (n.name === 'Nav-stage' || n.children.some(active))
  return active(window.cc.director.getScene())
})) navigation.push(await clickNodeViaCocos(page, { name: 'Nav-more' }))
const refreshed = page.waitForResponse(r => r.request().method() === 'GET'
  && new URL(r.url()).pathname === '/stage/list', { timeout: 8000 }).catch(() => null)
navigation.push(await clickNodeViaCocos(page, { name: 'Nav-stage' }))
checkTrue('关卡入口实点后重新取得列表', navigation.every(t => t.clicked) && (await refreshed)?.status() === 200)
await page.waitForLoadState('networkidle')
await hideGuideOverlay(page)
const { stage, hero, army } = reads
const first = stage?.data?.stages?.[0]
const lineup = hero?.data?.lineups?.find(row => row.main)
const main = hero?.data?.heroes?.find(h => h.heroId === lineup?.main)
checkTrue('同一玩家的关卡、阵容、军队均读到成功回执', !!stage?.player && [stage, hero, army]
  .every(read => read?.status === 200 && read.code === 0 && read.player === stage.player))
checkTrue('首关真实解锁，只有默认空号 B 允许解锁夹具',
  first?.unlocked === true || (unlockFixture && !lineup && !REQUIRE_FULL))
const bandBefore = await page.evaluate(BOX)
const clicks = []
await page.screenshot({ path: path.join(OUT, 'stage-challenge-ready.png') })
clicks.push(await clickNodeViaCocos(page, { name: 'ChallengeButton', within: 'stage' }))
checkTrue('实点第一关的挑战按钮', clicks[0].clicked)
await page.waitForTimeout(600)

const picker = await page.evaluate(`(() => {
  let overlay = null
  const walk = (node) => {
    if (overlay === null && node.name === 'ChoiceOverlay' && node.activeInHierarchy) overlay = node
    for (const c of node.children) walk(c)
  }
  walk(window.cc.director.getScene())
  if (overlay === null) return null
  const row = (overlay.getChildByName('DialogContent')?.getChildByName('DialogContentContent')?.getChildByName('Choice-0') ?? overlay.getChildByName('Choice-0'))
  return {
    rowCount: [...overlay.children, ...(overlay.getChildByName('DialogContent')?.getChildByName('DialogContentContent')?.children ?? [])].filter((c) => /^Choice-[0-9]+$/.test(c.name)).length,
    firstRowText: row?.getComponent('cc.Label')?.string
      ?? row?.children.map((c) => c.getComponent('cc.Label')?.string ?? '').join(' ') ?? '',
  }
})()`)

if (lineup) {
  // ---- 分支 A：dev 号有编队 ⇒ 走完整路径（弹窗 → 选 → 一个请求 → 真结算看得见）----
  branchAExecuted = true
  checkTrue('点挑战弹出的是阵容三选一（ChoiceOverlay 亮着且有候选行）',
    picker !== null && picker.rowCount > 0)
  checkTrue('候选那一行有字（空行等于弹层没数据也判绿）', (picker?.firstRowText ?? '').length > 0)

  checkTrue('候选显示已上阵主将且选定前零请求', !!main?.name && picker?.firstRowText.includes(main.name)
    && CHALLENGE_CALLS.length === 0 && !unlockFixture)
  await page.screenshot({ path: path.join(OUT, 'stage-challenge-choice.png') })
  clicks.push(await clickNodeViaCocos(page, { name: 'Choice-0', within: 'ChoiceOverlay' }))
  checkTrue('按得到候选那一行', clicks[1].clicked)
  await page.waitForTimeout(1500)

  check('选完阵容只发一个 `/stage/challenge`（拆成多个请求会在弱网下只成一半）',
    CHALLENGE_CALLS.length, 1)
  checkTrue('打阵容的写口带了幂等键',
    typeof CHALLENGE_CALLS[0]?.requestId === 'string' && CHALLENGE_CALLS[0].requestId.length > 0)
  checkTrue('请求带上了刚选的那个阵容（heroes 或 units 至少一样非空）',
    (CHALLENGE_CALLS[0]?.units?.length ?? 0) > 0 || (CHALLENGE_CALLS[0]?.heroes?.length ?? 0) > 0)

  const posted = CHALLENGE_CALLS[0]
  const heroes = [lineup.main, lineup.sub1 ?? '', lineup.sub2 ?? '']
  while (heroes.at(-1) === '') heroes.pop()
  const units = army?.data?.units?.filter(unit => unit.count > 0).map(({ unitId, count }) => ({ unitId, count }))
  checkTrue('首关、玩家、将位、兵种数量均匹配选阵前快照',
    posted?.stageId === first?.stageId && CHALLENGE_RECEIPTS[0]?.playerId === stage?.player
      && JSON.stringify(posted?.heroes) === JSON.stringify(heroes) && units?.length > 0
      && JSON.stringify(posted?.units) === JSON.stringify(units))
  const settled = await page.evaluate(BOX)
  check('挑战标题对应本次战果', settled?.title, CHALLENGE_RECEIPTS[0]?.data?.stars?.cleared ? '挑战成功' : '挑战未通关')
  checkTrue('结算摘要**亮着**（不是字留在树里而面板已 hide —— #354 那条假绿的教训）',
    settled?.active === true)
  checkTrue('摘要里念的是这次结算（星级与体力都在服务端那份响应里）',
    (settled?.text ?? '').includes('星') && (settled?.text ?? '').includes('体力'))
  const receiptIssues = challengeReceiptIssues(CHALLENGE_RECEIPTS, CHALLENGE_CALLS)
  console.log('  真实挑战上游回执：' + JSON.stringify({ receipts: CHALLENGE_RECEIPTS, issues: receiptIssues }))
  checkTrue('真实挑战上游恰一HTTP200/code0完整回执且对应本次关卡请求', receiptIssues.length === 0)
} else {
  // 分支 B 走未设置主将的提示。
  // 这一支不是降级凑数：`rejectNeeds('stage', ...)` 走的就是 #354 修的那条摘要带，
  // 挡下的话没画出来，玩家按「挑战」就会得到"没反应"——正是这一族最坏的样子。
  console.log('  本次执行 B 支（无已上阵主将），A 支未执行。')
  checkTrue('未编队时没有阵容弹窗', picker === null)
  check('这一支不该发出挑战请求', CHALLENGE_CALLS.length, 0)
  // #356 撤掉的那两条断言现在**还回来了**，而且是带防假绿形状的：先快照、再断"变了"，
  // 因为摘要带是跨相复用的同一块（上一相买体力的字会一直留在那儿）。
  const blocked = await page.evaluate(BOX)
  check('未能发起挑战时显示受阻标题', blocked?.title, '暂时无法操作')
  const reason = blocked?.text ?? ''
  console.log(`  被挡下时带上写的字：${reason.slice(0, 60)}`)
  checkTrue('带上那句话**变了**（不是读到上一相残留的字）',
    reason !== (bandBefore?.text ?? ''))
  checkTrue('变成的是这一件事的原因（`AppRoot.challenge` 三条真分支之一）',
    /没有已编成的阵容|没有可出战兵力|出战阵容/.test(reason))
  checkTrue('而且此刻摘要带是亮着的（#354 那条：字在 ≠ 看得见）', blocked?.active === true)
}
await page.screenshot({ path: path.join(OUT, 'stage-challenge-settled.png') })
console.log(`  截图：${path.join(OUT, 'stage-challenge-settled.png')}`)

if (REQUIRE_FULL) {
  checkTrue('指定完整模式必须实际执行A支全部八条原判据', stageFullBranchIssues(REQUIRE_FULL, branchAExecuted).length === 0)
}
const actualDialog = await page.evaluate(readSummaryDialog)
const visible = actualDialog.labels.filter(label => label.text)
checkTrue('当前结算或受阻说明在首屏遮罩内完整可见', actualDialog.masked && actualDialog.close
  && actualDialog.card.top <= actualDialog.height && actualDialog.card.bottom >= actualDialog.nav.top
  && visible.length >= 2 && visible.every(label => label.active && insideMask(label.box, actualDialog.mask)))
if (branchAExecuted) {
  const data = CHALLENGE_RECEIPTS[0]?.data
  const text = actualDialog.labels[1].text
  checkTrue('可见星级、应扣与实扣体力及退回提示逐项对应本次回执', !!data
    && text.includes(`${data.progress?.stars} 星（历史最好）`)
    && text.includes(`体力 应扣 ${data.staminaCost} / 实扣 ${data.staminaCharged}`)
    && text.includes('本次未通关，体力已退回') === (data.staminaCharged === 0 && data.staminaCost > 0))
}
const challengeEvidence = {
  branch: branchAExecuted ? 'A' : 'B', unlockFixture, navigation, clicks, picker, dialog: actualDialog,
  deviceId: DEVICE, backend: BACKEND, requireFull: REQUIRE_FULL, branchAExecuted,
  aChecksExecuted: branchAExecuted ? 8 : 0,
  calls: CHALLENGE_CALLS, receipts: CHALLENGE_RECEIPTS,
  receiptIssues: branchAExecuted ? challengeReceiptIssues(CHALLENGE_RECEIPTS, CHALLENGE_CALLS) : [],
  fullBranchIssues: stageFullBranchIssues(REQUIRE_FULL, branchAExecuted),
  fixtureBoundary: 'stamina/read/buy and resource display are fixtures; only default B can use unlockFixture; lineup, army, challenge request and HTTP/status/code/body are real',
}
writeFileSync(path.join(OUT, 'stage-challenge-receipt-evidence.json'), JSON.stringify(challengeEvidence, null, 2))
console.log('STAGE_A8_RECEIPT=' + JSON.stringify(challengeEvidence))

// 先收完真实挑战回执，再复用当前场景检查短屏。新纪录的奖励、十连全胜的战报说明都曾在首屏被裁。
checkTrue('挑战结算或受阻提示能正常返回', await closeStageSummary())
await page.setViewportSize({ width: 1152, height: 432 })
await page.waitForFunction(() => Math.abs(window.cc.view.getVisibleSize().height - 360) < 1)
function showShortResult(kind) {
  const game = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
  const view = game.getChildByName('stage').getComponent('StagePanelView')
  const reward = { type: 'RESOURCE', id: 'GOLD', name: '金币', count: 4 }
  const stars = { cleared: true, noLoss: true, withinRounds: true, total: 3 }
  const progress = { stageId: 'stage_01_01', stars: 3, cleared: true, noLoss: true, withinRounds: true,
    bestRounds: 1, clearedAt: 1, sweepCount: 0 }
  if (kind === 'challenge') {
    view.attachChallenge({
      reportId: 'fixture-best', stars, starsEarned: 3, newBest: true, losses: [],
      rewards: [{ ...reward, count: 40 }, { type: 'RESOURCE', id: 'WOOD', name: '木材', count: 220 }],
      staminaCost: 6, staminaCharged: 6, serverNow: 1, progress,
    })
    return
  }
  view.attachSweep({
    results: Array.from({ length: 10 }, (_, i) => ({ reportId: 'fixture-' + i, stars, rewards: [reward] })),
    totalRewards: [{ ...reward, count: 40 }], executed: 10, stopReason: null,
    staminaCost: 10, staminaCharged: 10, serverNow: 1,
    progress: { ...progress, sweepCount: 10 },
  }, 10)
}
const expectedChallenge = [
  ['挑战成功', 22, [218, 179, 107, 255]],
  ['3 星（历史最好） · 本次新得 3 星\n✓通关 ✓无损 ✓限时\n体力 应扣 6 / 实扣 6\n★ 新纪录', 18, [226, 214, 190, 255]],
  ['获得 金币 ×40 · 木材 ×220', 19, [218, 179, 107, 255]],
]
const expectedSweep = [
  ['扫荡全胜', 22, [171, 218, 164, 255]],
  ['实际扫荡 10 / 10 次\n胜利 10 次 · 未通关 0 次\n体力 应扣 10 / 实扣 10', 18, [226, 214, 190, 255]],
  ['合计 金币 ×40', 19, [218, 179, 107, 255]],
  ['战报 10 份 · 每场独立结算', 15, [185, 174, 151, 255]],
]
function insideMask(box, mask) {
  // 容差只吸收坐标变换的小数误差，裁切一整像素也要报错。
  return box.left < box.right && box.bottom < box.top
    && box.left >= mask.left - 0.1 && box.right <= mask.right + 0.1
    && box.bottom >= mask.bottom - 0.1 && box.top <= mask.top + 0.1
}
function checkShortResult(short, expected) {
  checkTrue('夹具命中 960×360 逻辑短屏', Math.abs(short.width - 960) < 1 && Math.abs(short.height - 360) < 1)
  checkTrue('短屏卡片、遮罩和返回键在导航上方依次分开', short.masked && short.close
    && short.card.left >= 0 && short.card.right <= short.width && short.card.top <= short.height
    && short.card.bottom >= short.nav.top && insideMask(short.back, short.card) && short.back.top <= short.mask.bottom
    && insideMask(short.mask, short.card))
  const labels = short.labels.filter(label => label.text.length > 0)
  check('结算各段非空且没有上次残留', labels.length, expected.length)
  if (labels.length !== expected.length) return
  for (const [i, label] of labels.entries()) {
    const [text, font, color] = expected[i]
    check(label.name + ' 短屏内容', label.text, text)
    checkTrue(label.name + ' 字号与颜色', label.font === font && color.every((value, index) => label.color[index] === value))
    checkTrue(label.name + ' 首屏完整可见且与上一段分离', label.active && insideMask(label.box, short.mask)
      && (i === 0 || label.box.top < labels[i - 1].box.bottom - 1))
  }
  const topGap = short.mask.top - labels[0].box.top
  const bottomGap = labels.at(-1).box.bottom - short.mask.bottom
  checkTrue('短屏正文组在遮罩内垂直居中', Math.abs(topGap - bottomGap) < 2)
}
for (const [kind, expected] of [['challenge', expectedChallenge], ['sweep', expectedSweep]]) {
  await page.evaluate(showShortResult, kind)
  await hideGuideOverlay(page)
  await page.waitForTimeout(400)
  const short = await page.evaluate(readSummaryDialog)
  const shot = path.join(OUT, `stage-${kind}-short`)
  await page.screenshot({ path: shot + '.png' })
  writeFileSync(shot + '.json', JSON.stringify({ fixture: kind, ...short }, null, 2))
  checkShortResult(short, expected)
  checkTrue('短屏正常点击返回关卡并恢复行', await closeStageSummary() && (await page.evaluate(BOX)).rows > 0)
}
check('运行期零 error（页面级报错）', errors.length, 0)
if (errors.length > 0) {
  for (const message of errors.slice(0, 3)) console.log(`    error: ${message.slice(0, 160)}`)
}

await browser.close()
check('直到页面关闭仍只有本支预期的挑战请求', CHALLENGE_CALLS.length, branchAExecuted ? 1 : 0)
preview.close?.()
console.log(`\n=== 通过 ${pass} 项，失败 ${fail} 项 ===`)
if (!branchAExecuted) {
  console.log('=== 其中「完整挑战路径」那一支（A 支八条）**未执行**：本次没有已上阵主将 ===')
}
process.exit(fail === 0 ? 0 : 1)
