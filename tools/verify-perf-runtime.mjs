#!/usr/bin/env node
/**
 * 职责：在真实浏览器里量客户端运行期的四项性能指标，并按 `global.json` 的阈值判定。
 * 必填：BACKEND_ORIGIN=http://localhost:8199 —— 不给会立刻退 2 并点名这个变量：静默回落到别的后端，读数错得像产品缺陷（台账 #371/#372）；端口 PERF_PORT（默认 8092，同机并发时换一个）
 * 依赖：node、playwright、**已启动的 dev 服务端（默认 8080）**、已构建的 `client/build/web-mobile`。
 *
 * <p>对应 `CC开发全流程.md` 阶段 6 里能在这台机器上做的四项：
 * 首屏 ≤ PERF_FIRST_SCREEN_MAX_MS、单个接口响应 ≤ PERF_PAYLOAD_MAX_BYTES、
 * JS 堆峰值 ≤ PERF_MEMORY_PEAK_MAX_MB、帧率 ≥ PERF_MIN_FPS。
 *
 * <p><b>阈值一律从 `contract/config/global.json` 读</b>（铁律 1：一个数一个家）——
 * 工具里写死一个 4MB 或 50fps，就等于给同一个事实造了第二个家，改了表这里也不会跟着动。
 *
 * <p><b>三项必须说清的边界</b>：
 * ① 这是**无头桌面浏览器**，不是低端安卓。帧率与内存在这里量到的是「有没有明显退化」，
 *    真机数字仍归阶段 6 的人工项 —— 本工具的输出里字段名带 `DesktopHeadless` 就是为了不让人误读；
 * ② 首屏从 `goto` 算到客户端自己那行 `[boot]` 结构化自检，**含真实登录请求**，不是纯渲染耗时；
 * ③ payload 只统计打到后端的响应体，不含客户端静态资源（那是包体预算管的事）。
 *
 * <p><b>反空转下限</b>：一次首屏至少要观测到 N 个后端响应、拿到 `[boot]`、量到非零堆 ——
 * 少任何一项都按失败处理，而不是"没量到所以跳过"（本项目踩过"检查器自己空转还全绿"）。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from 'playwright'
import { startPreviewServer, BAKED_HTTP } from './lib/preview-server.mjs'
import { measureResponseBody, createResponseRouteMatcher, parseResponseMetrics,
  summarizeResponseMetrics, UNMATCHED_RESPONSE_ROUTE } from './lib/response-body-metrics.mjs'

const require = createRequire(import.meta.url)
/**
 * 「客户端绑了哪些路径」的唯一解析在这里 —— 与 CI 卡口 `check-endpoint-paths` 同一份。
 * 覆盖率的分子分母必须出自同一处，否则量具报的"80 条里量到 N 条"和卡口说的端点数会对不上，
 * 而对不上的时候没人知道该信谁。
 */
const { clientBoundPaths, serverPaths } = require('../scripts/lib/endpoint-paths.js')

const ROOT = path.resolve('client/build/web-mobile')
// 必须显式给后端：静默回落到 http://localhost:8080 等于"打到另一台机器上读数"，
// 而读数错得像产品缺陷（2026-09-21 实测：变量名传错时一份量具红了 13 条，客户端与夹具都没错）。
const BACKEND = process.env.BACKEND_ORIGIN ?? (() => {
  console.error('[perf] 缺 BACKEND_ORIGIN：不给就退回 http://localhost:8080，那可能不是本轮要打的后端（dev 约定 http://localhost:8199）')
  process.exit(2)
})()
const PORT = Number(process.env.PERF_PORT ?? 8092)
const SOAK_SECONDS = Number(process.env.PERF_SOAK_SECONDS ?? 600)
const FPS_SAMPLE_MS = Number(process.env.PERF_FPS_SAMPLE_MS ?? 5000)

/** 阈值：全部来自配置表，工具内不写死任何一个数。 */
function threshold(id) {
  const table = JSON.parse(readFileSync('contract/config/global.json', 'utf8'))
  const row = table.rows.find((r) => r.id === id)
  if (row === undefined) {
    throw new Error(`global.json 里没有 ${id}：阈值必须住在配置表里，别在工具里补一个`)
  }
  return Number(row.value)
}

/**
 * 覆盖面下限：**触到过多少条接口路径**。
 *
 * <p>为什么要一个下限：逐接口体积、首屏、堆峰这三项测的都是「打出去的那几条报文」，
 * 一旦面板巡游整段失败、或首屏的并发读取被拆掉，被测的接口会**悄悄变少**，
 * 而所有体积/耗时读数都会更漂亮 —— 越退化越绿，是这类测量最典型的假绿形状。
 * 下限把「这次量了几条」也变成判据：2026-11-13 现跑 34 条（客户端绑定 147 条），
 * 留 2 条余量取 32（巡游偶尔少进一屏不该判红，整段断掉必须红）。
 */
const MIN_COVERED = Number(process.env.PERF_MIN_COVERED_PATHS ?? 32)

const LIMITS = {
  firstScreenMs: threshold('PERF_FIRST_SCREEN_MAX_MS'),
  payloadBytes: threshold('PERF_PAYLOAD_MAX_BYTES'),
  memoryPeakMb: threshold('PERF_MEMORY_PEAK_MAX_MB'),
  minFps: threshold('PERF_MIN_FPS'),
}

// 路由仍用同一解析真源：启动/config 等未写在 GameApi 的路径也要量，不能借白名单放宽预算。
// 未知路径只进入无标识桶；不会留下 query 或路径 UID，也不能给客户端覆盖率充数。
const clientPaths = clientBoundPaths()
const metricRoutes = [...new Set([...clientPaths, ...serverPaths(), UNMATCHED_RESPONSE_ROUTE])]
const matchBackendRoute = createResponseRouteMatcher(BACKEND, metricRoutes, { includeUnmatched: true })
// 可合并其他真动作量具旁路采集的 JSONL；同轮、同后端输入由调用者显式选择，不隐式找旧文件。
// Windows 多文件以分号分隔；详见 tools/lib/response-body-metrics-preload.mjs。
const metricFiles = (process.env.PERF_RESPONSE_METRICS_FILES ?? '').split(path.delimiter)
  .map((file) => file.trim()).filter(Boolean)
const importedResponses = metricFiles.flatMap((file) => parseResponseMetrics(readFileSync(file, 'utf8'), metricRoutes))

/** 在关页面之前等真实 body 读取完成；不能让 context.close 制造失败，再用响应头把失败藏掉。 */
function collectResponseMetrics(target, records) {
  const pendingReads = new Set()
  const capture = (response) => {
    const route = matchBackendRoute(response.url())
    if (route === null) return
    const pending = measureResponseBody({ route, method: response.request().method(), status: response.status(),
      readBody: () => response.body() })
      .then((record) => records.push(record))
      .finally(() => pendingReads.delete(pending))
    pendingReads.add(pending)
  }
  target.on('response', capture)
  return async () => {
    target.off('response', capture)
    while (pendingReads.size > 0) await Promise.all([...pendingReads])
  }
}

// 客户端的后端地址是**构建期写死在 Boot.scene 里的两个编辑器字段**（baseUrl / wsUrl），不是运行期配置。
// 指了非默认后端就真的把产物里那两个值换掉，换不动即判失败。规则与服务本体在 ./lib/preview-server.mjs，
// 与 verify-devtools-panels.mjs **共用同一份**：存在两份时改了这份忘了那份，没改的那一份会把请求打到
// 别人那台后端，而读数看起来一切正常（这条坑本工具踩过一次，所以宁可不留在两个文件里）。
const preview = await startPreviewServer({ root: ROOT, backend: BACKEND, port: PORT })
const REWRITE = BACKEND !== BAKED_HTTP

const browser = await chromium.launch({ headless: true, args: ['--enable-precise-memory-info'] })

/**
 * 先跑一遍把**后端**暖起来。
 *
 * <p>这不是可有可无的装饰：同一份产物，服务刚起来时首屏量到 3002ms（判红），
 * 后端暖了之后是 2705 / 2715ms。那 300 毫秒是服务端的 JIT 与连接池预热，
 * 跟"玩家打开游戏到能操作"没有关系 —— 让它进这条指标，就是拿量具的暖机过程冒充产品的首屏。
 *
 * <p>刻意用**另一个 context**：新 context 有自己的 HTTP 缓存，所以只暖到服务端，
 * 被测页面仍是"第一次下载 HTML/JS"的冷态（那一段本来就是首屏的一部分）。
 * 判据取"预跑看见 `[boot]`"而不是固定 sleep —— 那才是"这一轮服务端已经走完一遍完整链路"的准信。
 */
{
  const warmContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const warmPage = await warmContext.newPage()
  let warmed = false
  warmPage.on('console', (m) => { if (m.text().includes('[boot]')) warmed = true })
  await warmPage.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' })
  // 自检：产物里那两处写死的后端地址有没有真的被改写成本轮要打的那棵。
  // 漏了这一句，传错变量名就是"打到另一台机器上读数"，红得像是产品缺陷（台账 #371）。
  preview.assertRewritten()
  const deadline = Date.now() + 30_000
  while (!warmed && Date.now() < deadline) await warmPage.waitForTimeout(200)
  await warmContext.close()
  if (!warmed) console.log('[perf] 注意：预热那一遍没等到 [boot]，首屏可能仍带着后端冷启动的开销')
}

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.addInitScript((v) => localStorage.setItem('ironoath.deviceId', v), `perf-${Date.now()}`)
const page = await context.newPage()

const errors = []
const backendResponses = []
let bootAtMs = null
let bootLine = null
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('console.error: ' + m.text())
  if (m.text().includes('[boot]') && bootAtMs === null) {
    bootAtMs = Date.now()
    bootLine = m.text()
  }
})
const stopMainResponseMetrics = collectResponseMetrics(page, backendResponses)

const startedAt = Date.now()
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' })
await page.waitForFunction(() => window.cc !== undefined && window.cc.director.getScene() !== null, { timeout: 30_000 })
const readyAt = Date.now()
const sceneReadyMs = readyAt - startedAt
// 等客户端自己那行 [boot]。它是"真的跑起来了"的权威信号（登录与十个面板预拉都完成才打），
// 因此首屏口径要用它 —— 但它比"场景就绪"晚几秒，等太短会把正常启动误判成"没起来"（本轮踩过）。
const bootDeadline = Date.now() + 20_000
while (bootAtMs === null && Date.now() < bootDeadline) {
  await page.waitForTimeout(200)
}
const firstScreenMs = (bootAtMs ?? readyAt) - startedAt
const bootLineSeen = bootAtMs !== null

/**
 * 客户端自报的首屏耗时（`[boot]` 里的 `bootMs`）。
 *
 * <p>本工具量的是<b>外部墙钟</b>（从 goto 到看见那行），而小游戏运行时里没有这样一个外部时钟
 * —— 那一头唯一的输入就是这个自报数。所以这里顺手核对它真的在：缺了它，
 * 「首屏耗时的小游戏运行时版本」这条仍然不是难量，而是没有东西可量。
 */
const clientBootMs = (() => {
  if (bootLine === null) {
    return null
  }
  const hit = /"bootMs":([0-9]+)/.exec(bootLine)
  return hit === null ? null : Number(hit[1])
})()
/** 两个时钟之差 = 本工具能看到、而自报数看不到的那一段（HTML/JS 下载与解析、引擎初始化）。 */
const preJsLoadMs = clientBootMs === null ? null : firstScreenMs - clientBootMs

const cdp = await context.newCDPSession(page)
await cdp.send('Performance.enable')
async function heapUsedMb() {
  const { metrics } = await cdp.send('Performance.getMetrics')
  const row = metrics.find((m) => m.name === 'JSHeapUsedSize')
  return row ? Number((row.value / (1024 * 1024)).toFixed(1)) : 0
}

const fps = await page.evaluate(async (sampleMs) => {
  let frames = 0
  const start = performance.now()
  await new Promise((resolve) => {
    const tick = () => {
      frames += 1
      if (performance.now() - start < sampleMs) requestAnimationFrame(tick)
      else resolve()
    }
    requestAnimationFrame(tick)
  })
  const seconds = (performance.now() - start) / 1000
  return Number((frames / seconds).toFixed(1))
}, FPS_SAMPLE_MS)

const heapStartMb = await heapUsedMb()
console.log(`[perf] 首屏 ${firstScreenMs}ms（[boot] ${bootLineSeen ? '已捕获' : '未捕获，退到场景就绪'}），` +
  `客户端自报 ${clientBootMs ?? '无'}ms（差 ${preJsLoadMs ?? '无'}ms = 本包 JS 被求值之前的下载与解析），` +
  `帧率 ${fps}（无头桌面 5s 采样），堆起始 ${heapStartMb}MB；开始 ${SOAK_SECONDS}s 挂机采样…`)
let heapPeakMb = heapStartMb
for (let elapsed = 0; elapsed < SOAK_SECONDS; elapsed += 30) {
  await page.waitForTimeout(Math.min(30, SOAK_SECONDS - elapsed) * 1000)
  const now = await heapUsedMb()
  heapPeakMb = Math.max(heapPeakMb, now)
  if ((elapsed / 30) % 4 === 0) console.log(`[perf]   +${Math.min(elapsed + 30, SOAK_SECONDS)}s 堆 ${now}MB（峰值 ${heapPeakMb}MB）`)
}
const heapEndMb = await heapUsedMb()
await stopMainResponseMetrics()

/**
 * 面板巡游：把「客户端绑定了、但主城挂机那 120s 里一次都没打到」的读接口逐屏打一遍。
 *
 * <p><b>为什么单开 context 逐屏进</b>：主城那段量的是首屏与堆，多开面板会把这两个读数搅浑；
 * 巡游放在 heapEnd 之后，只贡献「还有哪些接口是真的会发」这件事。
 *
 * <p><b>为什么用 `?panel=<key>` 而不是点按钮</b>：深链是纯客户端跳转
 * （`client/assets/scripts/scene/PanelNav.ts` 的 `initialPanelFromUrl`），不需要命中测试、
 * 也不发写请求；点按钮要换算画布坐标，测出来的绿会混进「点得动/点不动」另一件事（见 tools/lib/panel-clicks.mjs 的头注）。
 *
 * <p>覆盖面原来是 21/147 条 —— 缺的是覆盖面而不是量具，所以这一步只加"去看"，不改阈值。
 */
const TOUR_PANELS = (process.env.PERF_TOUR_PANELS
  ?? 'army,hero,gacha,bag,stage,reports,quest,battlePass,levelReward,mail,social,power,shop,avatarFrames,targets,world')
  .split(',').map((s) => s.trim()).filter((s) => s !== '')
const tourResponses = []
const tourPerPanel = {}
const tourProblems = []
for (const key of TOUR_PANELS) {
  const tourContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await tourContext.addInitScript((v) => localStorage.setItem('ironoath.deviceId', v), `perf-tour-${key}-${Date.now()}`)
  const tourPage = await tourContext.newPage()
  const seen = []
  const stopTourResponseMetrics = collectResponseMetrics(tourPage, seen)
  try {
    await tourPage.goto(`http://localhost:${PORT}/?panel=${key}`, { waitUntil: 'domcontentloaded' })
    await tourPage.waitForFunction(() => window.cc !== undefined && window.cc.director.getScene() !== null,
      { timeout: 30_000 })
    // 面板要等读接口回来才画全：只等"场景就绪"会把只有壳的状态读成"这屏就这样"（同 verify-panel-paging-runtime.mjs 的教训）
    await tourPage.waitForTimeout(2500)
  } catch (error) {
    tourProblems.push(`面板巡游 ${key} 没进得去：${error.message}`)
  }
  await stopTourResponseMetrics()
  await tourContext.close()
  tourResponses.push(...seen)
  tourPerPanel[key] = Array.from(new Set(seen.filter((row) => row.success).map((row) => row.route)))
}
// 巡游期间的响应并进同一份逐接口统计：它们同样是这台客户端打出去的报文
backendResponses.push(...tourResponses)

/**
 * 每条路径只用 HTTP 2xx + code=0 + 非空可读实际 body 的成功样本取最大/中位数。
 * 其他真动作量具的 JSONL 也按路径合并；应用拒绝、空体、不可读不能贡献覆盖面。
 * 失败响应的实际大 body 仍受原预算约束，不因“不合格成功样本”而获得豁免。
 */
const responseMetrics = summarizeResponseMetrics([...backendResponses, ...importedResponses],
  { routes: metricRoutes, coverageRoutes: clientPaths, budgetBytes: LIMITS.payloadBytes })
const biggest = responseMetrics.biggestResponses
const maxPayload = responseMetrics.maxPayloadBytes
const payloadByPath = responseMetrics.payloadByPath
const browserSuccessfulResponses = backendResponses.filter((row) => row.success).length

/** 未量到必须逐个点名；见过 HTTP 响应但只有拒绝/读体失败的路径仍属未量到。 */
const measuredPaths = new Set(payloadByPath.map((row) => row.path).filter((route) => clientPaths.includes(route)))
const neverMeasured = responseMetrics.unmeasured

const failures = [...responseMetrics.failures]
if (clientPaths.length === 0) {
  failures.push('客户端绑定清单一条都没读到：契约侧的真源读不到，覆盖面这项等于没测')
}
if (measuredPaths.size < MIN_COVERED) {
  failures.push(`这次只有 ${measuredPaths.size} 条接口路径取得合格成功响应，低于下限 ${MIN_COVERED}`
    + `（客户端绑定 ${clientPaths.length} 条）：覆盖面回退了 —— 先看面板巡游是否整段失败、`
    + '首屏的并发读取是否被拆掉；这一项变少会让体积/耗时读数反而更漂亮')
}
failures.push(...tourProblems)
if (!bootLineSeen) failures.push('没拿到 [boot] 自检行：首屏口径退化了，这次测量不算数')
// 自报数是小游戏运行时里唯一可读的首屏耗时（那边没有本工具这样的外部墙钟），所以它必须在
// 本工具跑得通的路径上先被核对存在 —— 否则"能在 DevTools 里读那一行"仍然只是一句愿望
if (bootLineSeen && clientBootMs === null) {
  failures.push('[boot] 里没有可解析的 bootMs：小游戏运行时那一头只能读这个自报数，缺它等于那条路又是空的')
}
if (clientBootMs !== null && clientBootMs > firstScreenMs) {
  failures.push(`自报首屏 ${clientBootMs}ms > 外部墙钟 ${firstScreenMs}ms：两个数在同一台机器的同一个时钟上，`
    + '客户端那段严格被包在里面 —— 只能是锚点被推迟（BootClock 的 import 被挪到了后面）或时钟倒拨被夹过')
}
if (browserSuccessfulResponses < 8) {
  failures.push(`浏览器合格成功响应只有 ${browserSuccessfulResponses} 条（少于 8；实际观测 ${backendResponses.length} 条）：测量空转嫌疑，导入样本不能代替本轮浏览器真响应`)
}
if (REWRITE && preview.rewrites() === 0) {
  failures.push(`指定了后端 ${BACKEND} 却在产物里一处都没换到：客户端实际打的仍是 ${BAKED_HTTP}，`
    + '这台量出来的延迟不是那台打出来的请求')
}
if (heapPeakMb <= 0) failures.push('没量到 JS 堆：内存这项等于没测')
if (firstScreenMs > LIMITS.firstScreenMs) failures.push(`首屏 ${firstScreenMs}ms > ${LIMITS.firstScreenMs}ms`)
if (heapPeakMb > LIMITS.memoryPeakMb) failures.push(`堆峰值 ${heapPeakMb}MB > ${LIMITS.memoryPeakMb}MB`)
// 帧率**刻意不进 failures**：PERF_MIN_FPS 是给低端安卓真机定的数，而无头桌面浏览器在这台机器上
// 量到 ~38 —— 拿它判红等于造一个永远红、然后被所有人忽略的卡口。真机 FPS 仍归 CC 文档阶段 6 的人工项，
// 这里只把数字记下来，低于参数时额外说一句。
if (fps < LIMITS.minFps) {
  console.log(`[perf] 注意：无头桌面帧率 ${fps} 低于 PERF_MIN_FPS=${LIMITS.minFps}，` +
    '这一项只能用真机判定，本工具不据此判失败')
}
if (errors.length > 0) failures.push(`控制台报错 ${errors.length} 条`)

console.log(`[perf] 逐接口体积：取得成功样本 ${payloadByPath.length} 条后端路径（客户端覆盖 ${measuredPaths.size}/${clientPaths.length} 条），` +
  `最小 ${MIN_COVERED} 条 / 最大实际响应 ${maxPayload}B / 预算 ${LIMITS.payloadBytes}B；尚无合格成功响应 ${neverMeasured.length} 条` +
  `（见 JSON.coverage.unmeasured，不等于已通过）`)
console.log(`[perf] 响应资格：成功 ${responseMetrics.successfulResponses} / 不合格 ${responseMetrics.rejectedResponses}，` +
  `其中导入 ${importedResponses.length} 条（${metricFiles.length} 个显式 JSONL）；实际 body 字节计量，不用 content-length 回退`)
for (const row of payloadByPath.slice(0, 6)) {
  console.log(`[perf]   ${row.path} 最大 ${row.maxBytes}B · 中位 ${row.medianBytes}B · ${row.responses} 次成功响应`)
}
const tourPaths = new Set(tourResponses.filter((row) => row.success).map((row) => row.route))
const tourOnContract = Array.from(tourPaths).filter((p) => clientPaths.includes(p)).length
console.log(`[perf] 面板巡游：${TOUR_PANELS.length} 屏，取得成功响应 ${tourPaths.size} 条路径，其中 ${tourOnContract} 条在客户端的绑定清单上`)

// ---------- 弱网相位 ----------
//
// 做法是**只掐后端**、不掐整条链路：静态资源照常加载（否则连游戏都起不来，量到的是"页面打不开"），
// 所有打到 :8080 的请求先失败一段时间，再放行。这模拟的是"接口不可用但客户端已经跑起来"，
// 正是 B16 弱网那一条要看的形态。
//
// 两条判据从可观测量取：① 没有未捕获异常（不崩）；② 重试真的发生（同一条路径被打了不止一次）。
// ③（本轮新增）**屏幕上必须出现那句弱网提示，恢复后必须收回**。
// 原先这里写着"界面文案住在 Cocos 场景里、DOM 读不到，所以不据此判定" —— 那句话是对的
// （它确实不在 DOM 里）但结论错了：走 Cocos 场景图就能读到一个 Label 的 string，
// 美术量具 `verify-art-runtime.mjs` 一直就是这么读的。读不到的从来不是界面，是没去读它。
const WEAK_KILL_MS = Number(process.env.PERF_WEAK_KILL_MS ?? 6000)
const weakErrors = []
const attempts = new Map()
let killing = true
const weakPage = await context.newPage()
weakPage.on('pageerror', (e) => weakErrors.push('pageerror: ' + e.message))
await weakPage.route(`${BACKEND}/**`, (route) => {
  const path = new URL(route.request().url()).pathname
  attempts.set(path, (attempts.get(path) ?? 0) + 1)
  if (killing) setTimeout(() => route.abort('failed'), 150)
  else route.continue()
})

/** 读屏幕上那行弱网提示：走 Cocos 场景图（与美术量具同一手法），不是 DOM。 */
async function readNoticeRow(target) {
  return target.evaluate(() => {
    const scene = window.cc.director.getScene()
    if (scene === null) {
      // 页面刚导航完、场景还没建起来 —— 这不是"提示没出现"，读不到就是读不到
      return null
    }
    let found = null
    const visit = (node) => {
      if (found !== null) {
        return
      }
      if (node.name === 'NetworkNotice') {
        const text = node.children.find((c) => c.getComponent && c.getComponent('cc.Label') !== null)
        const label = text === undefined ? null : text.getComponent('cc.Label')
        found = { active: node.active, text: label === null ? null : label.string }
        return
      }
      for (const child of node.children) visit(child)
    }
    visit(scene)
    return found
  })
}

await weakPage.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' })
// 先等场景建起来再开始采样：否则量到的是"页面还没起来"，却会被判成"提示没出现"
await weakPage.waitForFunction(() => window.cc !== undefined && window.cc.director.getScene() !== null,
  { timeout: 30_000 })
const noticeSamples = []
for (let waited = 0; waited < WEAK_KILL_MS; waited += 500) {
  await weakPage.waitForTimeout(500)
  noticeSamples.push(await readNoticeRow(weakPage))
}
killing = false
await weakPage.waitForTimeout(3000)
const weakAlive = await weakPage.evaluate(() =>
  window.cc !== undefined && window.cc.director.getScene() !== null)
const afterRecovery = await readNoticeRow(weakPage)
const retriedPaths = Array.from(attempts.entries()).filter(([, n]) => n > 1).map(([p, n]) => `${p}×${n}`)
/** 抖动期间读到过的提示文案（去重、去掉空值）。 */
const noticeTexts = Array.from(new Set(noticeSamples
  .filter(s => s !== null && s.active && s.text !== null && s.text !== '')
  .map(s => s.text)))
const weakNetwork = {
  note: '提示文案走 Cocos 场景图读取（节点 NetworkNotice 的 Label），不走 DOM',
  killedMs: WEAK_KILL_MS,
  attempts: Object.fromEntries(attempts),
  retriedPaths,
  noticeTexts,
  noticeAfterRecovery: afterRecovery,
  noticeKnownGap: afterRecovery !== null && afterRecovery.active && afterRecovery.text !== ''
    ? '恢复后未收回，根因是登录后不再有任何请求（收口清单 #139），不是提示没接信号'
    : null,
  aliveAfterRecovery: weakAlive,
  errors: weakErrors,
}
console.log(`[perf] 弱网：掐后端 ${WEAK_KILL_MS}ms，重试过的路径 ${retriedPaths.length} 条（${retriedPaths.join('、')}），` +
  `屏幕提示读到 ${noticeTexts.length} 种（${noticeTexts.join(' / ') || '无'}），` +
  `恢复后场景存活=${weakAlive}`)
await weakPage.close()

if (weakErrors.length > 0) failures.push(`弱网下出现未捕获异常 ${weakErrors.length} 条`)
if (retriedPaths.length === 0) failures.push('弱网下没有任何路径被重试：重试链路等于没生效')
if (!weakAlive) failures.push('弱网恢复后场景没有存活')
// B16 验收 2 的后半句。玩家看不到"正在重试"时的行为是退出重进，而那在弱网下最坏
if (noticeTexts.length === 0) {
  failures.push(`整个抖动期间屏幕上没有出现过弱网提示（采样 ${noticeSamples.length} 次）：`
    + '重试在跑但玩家不知道，他会以为界面卡死')
}
// 恢复后该不该自动收回，取决于"还有没有人再试一次"。今天的答案是没有：
// 登录按网络原因失败后客户端不再发起任何请求（见收口清单 #139），所以没有任何东西能触发 recovered。
// 这条因此只报数、不判红 —— 判据的强度只能等于客户端承诺的强度。等 #139 定了自动重登，
// 把这里挪进 failures 即可（文案与信号都已经就位，改的是一行）。
if (afterRecovery !== null && afterRecovery.active && afterRecovery.text !== '') {
  console.log(`[perf] 注意：网络恢复后那行提示仍挂着（"${afterRecovery.text}"）。`
    + '根因不是提示没接恢复信号，而是登录后客户端不再发任何请求 ⇒ 没有请求成功过。见收口清单 #139')
}

console.log(JSON.stringify({
  note: '无头桌面浏览器测量，真机数字仍归 CC 文档阶段 6 的人工项；阈值全部读自 global.json',
  limits: LIMITS,
  firstScreenMs,
  backend: { origin: BACKEND, rewrittenFromBaked: REWRITE, rewriteHits: preview.rewrites() },
  clientReportedBootMs: clientBootMs,
  preJsLoadMs,
  sceneReadyMs,
  bootLineSeen,
  fpsDesktopHeadless: fps,
  soakSeconds: SOAK_SECONDS,
  heapStartMb,
  heapPeakMb,
  heapEndMb,
  backendResponseCount: backendResponses.length,
  responseSampling: {
    browserSuccessfulResponses,
    importedResponses: importedResponses.length,
    importedFiles: metricFiles.length,
    successfulResponses: responseMetrics.successfulResponses,
    rejectedResponses: responseMetrics.rejectedResponses,
    rejectedByPath: responseMetrics.rejectedByPath,
    note: '成功样本要求 HTTP 2xx、数值 code=0、实际 body 非空可读；最大实际响应预算包含拒绝响应。'
      + '已知路径记静态路由，未知路径记无标识桶；导入只覆盖 opt-in Node global.fetch 实际发出的动作，不代表全部玩家路径。',
  },
  payloadByPath,
  coverage: {
    panelTour: tourPerPanel,
    clientBoundPaths: clientPaths.length,
    measuredPaths: measuredPaths.size,
    minCoveredPaths: MIN_COVERED,
    unmeasured: neverMeasured,
    neverMeasured,
    note: 'unmeasured（兼容旧字段 neverMeasured）不是“没问题”，是“尚无合格成功样本”：'
      + '包括未触发、只有应用拒绝、空体或读取失败的路径。B16 验收 6 只能按已量到的成功响应说，不能声称全部覆盖',
  },
  maxPayloadBytes: maxPayload,
  biggestResponses: biggest,
  weakNetwork,
  errors,
  failures,
}, null, 2))

await browser.close()
await preview.close()
if (failures.length > 0) process.exitCode = 1
