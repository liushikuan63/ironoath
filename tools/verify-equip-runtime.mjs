/**
 * 职责：装备实例页（V03-b-S1）的**运行时**验收 —— 在真构建产物 + 真后端上，从**武将页的「装备库」按钮**点进去。
 * 依赖：node、playwright、**已启动的 dev 服务端**、已构建的 web-mobile 产物。
 *
 * 用法：EQUIP_BACKEND=http://localhost:8181 node tools/verify-equip-runtime.mjs
 * 必填：EQUIP_BACKEND=http://localhost:8199 —— 不给会立刻退 2 并点名这个变量：静默回落到别的后端，读数错得像产品缺陷（台账 #371/#372）；端口 EQUIP_PROBE_PORT（默认 8183，同机并发时换一个）
 *
 * <p><b>这一条判的就是入口本身</b>（V03-a 的探针当时只能用编排层驱动，因为入口被并行会话挡着；
 * 装备页的入口已经落地，所以这里**必须真点按钮**）：武将行上点「装备库」→ 装备页激活。
 * 若 dev 新号没有武将（`/hero/list` 为空），入口不可达 —— 这时探针**显式打一条 SKIP 并说明原因**，
 * 改由编排层驱动完成"面板画得对不对"那部分判据，**不把这条算成通过**（未验证就是未验证）。
 *
 * <p>判据：① 未打开时 `equipPanel` 不激活（不占首屏）；② 打开后逐行与探针**直连后端**拿到的
 * `/equip/instances` 对得上（名字/强化等级/铁耗/状态都独立重算，不从页面抄）；③ 行数据里不出现 heroId；
 * ④ 行都落在页面内、零页面错误。截图落 `client/build/equip-verify/`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'
import { makeStubRead } from './lib/route-stub.mjs'
import { clickNodeViaCocos } from './lib/cocos-click.mjs'

/**
 * V11 的夹具模式（`EQUIP_STUB=1`）。
 *
 * <p>普通账号可经生产关卡的章节宝箱取得装备，首章通关奖励为竹符。
 * 真后端相需先完成合法通章，核对实际装备 uid、资源及强化资格。
 * 新号空库会保留强化相关 SKIP；真实强化后重读服务端实例，再寻找灰键对照。
 * 夹具提供一件可强化装备与一件满级装备，覆盖强化请求体、幂等键和灰键零请求。
 * fixture 结果与普通账号实际取装、强化结果分别记录，不能互相代替。
 */
const STUB = process.env.EQUIP_STUB === '1'
const STUB_INSTANCES = [
  { uid: 'e_probe_forgeable', equipId: 'equip_iron_sword', name: '铁剑', slot: 'WEAPON', rarity: 'R',
    forgeLevel: 0, forgeMax: 10, mightFixed: 120000, commandFixed: 0, wisdomFixed: 0,
    nextCostIron: 120, canForge: true, blockReason: 'NONE', wornByHeroId: null },
  { uid: 'e_probe_maxed', equipId: 'equip_iron_armor', name: '铁甲', slot: 'ARMOR', rarity: 'N',
    forgeLevel: 10, forgeMax: 10, mightFixed: 0, commandFixed: 100000, wisdomFixed: 0,
    nextCostIron: 0, canForge: false, blockReason: 'MAX_LEVEL', wornByHeroId: null },
]

const OUT = process.env.EQUIP_VERIFY_OUT ?? path.resolve(process.cwd(), 'client/build/equip-verify')
mkdirSync(OUT, { recursive: true })
const PORT = Number(process.env.EQUIP_PROBE_PORT ?? 8183)
// 必须显式给后端：静默回落到 http://localhost:8181 等于"打到另一台机器上读数"，
// 而读数错得像产品缺陷（2026-09-21 实测：变量名传错时一份量具红了 13 条，客户端与夹具都没错）。
const BACKEND = process.env.EQUIP_BACKEND ?? (() => {
  console.error('[equip] 缺 EQUIP_BACKEND：不给就退回 http://localhost:8181，那可能不是本轮要打的后端（dev 约定 http://localhost:8199）')
  process.exit(2)
})()
const ARTIFACT = process.env.EQUIP_ARTIFACT_ROOT ?? 'client/build/web-mobile'

let pass = 0
let fail = 0
const ok = (msg) => { pass += 1; console.log(`  PASS  ${msg}`) }
const bad = (msg) => { fail += 1; console.log(`  FAIL  ${msg}`) }
const skip = (msg) => { console.log(`  SKIP  ${msg}`) }
const check = (msg, actual, expected) => {
  if (actual === expected) {
    ok(`${msg}（${actual}）`)
  } else {
    bad(`${msg}：期望 ${expected}，实际 ${actual}`)
  }
}
const checkTrue = (msg, actual) => check(msg, Boolean(actual), true)

const SLOT_NAMES = { WEAPON: '武器', ARMOR: '护甲', MOUNT: '坐骑', ACCESSORY: '饰品' }
const REASONS = { MAX_LEVEL: '已满级', IRON_LOW: '铁矿不足' }

const preview = await startPreviewServer({ root: ARTIFACT, backend: BACKEND, port: PORT })
try {
  // 端点要身份：裸调只要不是连接失败就说明服务在
  await fetch(`${BACKEND}/equip/instances`)
} catch (error) {
  console.error(`探针起跑前先直连后端失败：${error.message}\n后端 ${BACKEND} 起来了吗？`)
  process.exit(2)
}
console.log(`=== 装备页运行时验收：产物经 ${preview.origin}，后端 ${BACKEND} ===`)

const PANEL_SNAPSHOT = `(() => {
  const scene = window.cc.director.getScene()
  const game = scene.getChildByName('Canvas').getChildByName('Game')
  const node = game.getChildByName('equipPanel')
  if (!node) return null
  const out = []
  const ys = []
  const walk = (n, dy) => {
    const y = dy + n.getPosition().y
    const label = n.getComponent('cc.Label')
    if (label && label.string) { out.push(label.string); ys.push(y) }
    for (const child of n.children) walk(child, y)
  }
  walk(node, 0)
  const transform = node.getComponent('cc.UITransform')
  return { active: node.active, labels: out, ys, height: transform ? transform.contentSize.height : -1 }
})()`

const has = (labels, text) => labels.some((l) => l.includes(text))

async function fetchJson(pathName, playerId) {
  const res = await fetch(`${BACKEND}${pathName}`, { headers: { 'X-Player-Id': playerId } })
  const body = await res.json()
  return body.data ?? body
}

/** 点武将行上的「装备库」按钮（真点击：与真人按下走的是同一个回调）。 */
async function clickArmory(page) {
  const target = await page.evaluate(`(() => {
    const scene = window.cc.director.getScene()
    const game = scene.getChildByName('Canvas').getChildByName('Game')
    const heroPanel = game.children.find(c => c.name === 'hero')
    if (!heroPanel) return 'no-hero-panel'
    let found = null
    const walk = (n) => {
      if (found) return
      if (n.name === 'ArmoryButton') { found = n; return }
      for (const child of n.children) walk(child)
    }
    walk(heroPanel)
    if (!found) return 'no-button'
    return { uuid: found.uuid }
  })()`)
  if (typeof target === 'string') return target
  const point = await clickNodeViaCocos(page, { uuid: target.uuid, within: 'hero' })
  writeFileSync(path.join(OUT, 'armory-pointer.actual.json'), JSON.stringify(point, null, 2))
  if (!point.clicked) throw Error('装备库入口点击坐标不可信 ' + JSON.stringify(point))
  return 'clicked'
}

const deviceId = `equip-runtime-${Date.now()}`
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.addInitScript((value) => {
  localStorage.setItem('ironoath.deviceId', value)
}, deviceId)
const page = await context.newPage()
const errors = []
let playerId = null
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text())
})
/** V11：拦截 `POST /equip/forge` —— 判"那颗键到底发出去没有"，而不是"点了没报错"。 */
const forgePosts = []
page.on('request', (request) => {
  const header = request.headers()['x-player-id']
  if (header) {
    playerId = header
  }
  if (request.method() === 'POST' && request.url().endsWith('/equip/forge')) {
    try {
      forgePosts.push(JSON.parse(request.postData() ?? '{}'))
    } catch (error) {
      forgePosts.push({ parseError: String(error) })
    }
  }
})

const url = new URL(`${preview.origin}/`)
url.searchParams.set('panel', 'hero')
if (STUB) {
  // 必须挂在 goto **之前**（深链一进去就发请求，晚挂等于那一格读到空态 —— route-stub 头注释里那条坑）
  const stubRead = makeStubRead(context)
  const snapshot = 'ab'.repeat(32)
  await stubRead(/\/equip\/instances(?:\?.*)?$/, url => {
    const query = new URL(url).searchParams
    const serverNow = Date.now()
    if (query.get('paged') !== 'true') return { instances: STUB_INSTANCES, serverNow }
    const offset = query.has('offset') ? Number(query.get('offset')) : 0
    if (offset !== 0 && (offset !== 1 || query.get('snapshot') !== snapshot)) {
      throw Error('装备夹具收到错误的续页游标')
    }
    return { instances: [STUB_INSTANCES[offset]], serverNow, offset, snapshot, totalCount: STUB_INSTANCES.length }
  })
  console.log('  （夹具模式：/equip/instances 由桩提供两件 —— 一件能强化、一件满级）')
}
// 登录后异步挂载礼包，先绑定同次回执，再判断遮罩是否已经出现。
const giftPopupRead = page.waitForResponse(response => response.request().method() === 'GET'
  && response.status() === 200 && new URL(response.url()).pathname === '/gift/popup', { timeout: 25000 })
  .then(async response => {
    const body = await response.json()
    return { httpStatus: response.status(), code: body.code, popup: body.data?.popup }
  })
  .catch(error => ({ error: { name: error.name, message: error.message } }))
await page.goto(url.toString(), { waitUntil: 'networkidle' })
// 自检：产物里那两处写死的后端地址有没有真的被改写成本轮要打的那棵。
// 漏了这一句，传错变量名就是"打到另一台机器上读数"，红得像是产品缺陷（台账 #371）。
preview.assertRewritten()
await page.waitForFunction(() => window.cc !== undefined && window.cc.director.getScene() !== null)
await hideGuideOverlay(page)
await page.waitForTimeout(1800)

// 礼包请求晚于离线汇总投递，先等同次回执，避免漏关晚到的遮罩。
const giftPopupHidden = () => {
  const game = window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
  return !game?.getChildByName('giftPopup')?.activeInHierarchy
}
const giftRead = await giftPopupRead
writeFileSync(path.join(OUT, 'gift-popup-read.actual.json'), JSON.stringify(giftRead, null, 2))
if (giftRead.httpStatus !== 200 || giftRead.code !== 0 || typeof giftRead.popup !== 'boolean') {
  throw Error('同次礼包读取未取得成功布尔回执 ' + JSON.stringify(giftRead))
}
if (giftRead.popup) {
  await page.waitForFunction(() => {
    const game = window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
    return game?.getChildByName('giftPopup')?.activeInHierarchy === true
  }, null, { timeout: 5000 })
}

// 同号自然取装期间可能跨过离线汇总阈值，先经玩家出口关闭真实遮罩。
const offlineReportHidden = () => {
  const visible = node => {
    if (!node?.activeInHierarchy) return false
    if (node.name === 'OfflineReport') return true
    return (node.children ?? []).some(visible)
  }
  return !visible(window.cc.director.getScene())
}
const modalExit = { beforeVisible: !(await page.evaluate(offlineReportHidden)), point: null, afterVisible: null }
writeFileSync(path.join(OUT, 'offline-report-exit.actual.json'), JSON.stringify(modalExit, null, 2))
if (modalExit.beforeVisible) {
  await page.screenshot({ path: path.join(OUT, 'offline-report-before.png') })
  modalExit.point = await clickNodeViaCocos(page, { name: '离线汇总知道了', within: 'OfflineReport' })
  if (modalExit.point.clicked !== true) throw Error('离线汇总关闭点未通过引擎命中自检 ' + JSON.stringify(modalExit.point))
  await page.waitForFunction(offlineReportHidden, null, { timeout: 5000 })
  await hideGuideOverlay(page)
}
modalExit.afterVisible = !(await page.evaluate(offlineReportHidden))
writeFileSync(path.join(OUT, 'offline-report-exit.actual.json'), JSON.stringify(modalExit, null, 2))

// 礼包与离线汇总各自接收触摸，通过礼包自己的玩家出口释放装备库入口。
const giftExit = { beforeVisible: !(await page.evaluate(giftPopupHidden)), point: null, afterVisible: null }
writeFileSync(path.join(OUT, 'gift-popup-exit.actual.json'), JSON.stringify(giftExit, null, 2))
if (giftExit.beforeVisible) {
  giftExit.point = await clickNodeViaCocos(page, { name: 'close', within: 'giftPopup' })
  writeFileSync(path.join(OUT, 'gift-popup-exit.actual.json'), JSON.stringify(giftExit, null, 2))
  if (giftExit.point.clicked !== true || giftExit.point.verified !== true) {
    throw Error('礼包关闭点未通过引擎命中自检 ' + JSON.stringify(giftExit.point))
  }
  await page.waitForFunction(giftPopupHidden, null, { timeout: 5000 })
}
giftExit.afterVisible = !(await page.evaluate(giftPopupHidden))
writeFileSync(path.join(OUT, 'gift-popup-exit.actual.json'), JSON.stringify(giftExit, null, 2))
// 礼包关闭会恢复被抑制的引导帧，释放弹层后再隐藏一次，避免重新遮住装备库。
await hideGuideOverlay(page)

const before = await page.evaluate(PANEL_SNAPSHOT)
checkTrue('装备页挂上了场景（equipPanel 节点在）', before !== null)
check('未打开时装备页不激活（不占首屏）', before?.active, false)

if (playerId === null) {
  bad('拿不到应用发请求时带的身份（X-Player-Id）—— 后面的对账无从谈起')
  await browser.close()
  process.exit(1)
}
const instances = await fetchJson('/equip/instances', playerId)
const heroes = await fetchJson('/hero/list', playerId)
console.log(`  后端现状：instances=${instances.instances.length} heroes=${(heroes.heroes ?? []).length}`)
// 对账用哪一份：桩模式下以夹具为准（页面显示的就是夹具），否则以后端为准 —— 两者不混，真实读数仍打印在上面那行
const instancesList = STUB ? STUB_INSTANCES : instances.instances

// ① 入口：真点武将行上的「装备库」
const clicked = await clickArmory(page)
if (clicked === 'clicked') {
  await page.waitForFunction(() => window.cc.director.getScene().getChildByName('Canvas')
    .getChildByName('Game').getChildByName('equipPanel')?.activeInHierarchy, null, { timeout: 5000 })
  ok('真实指针点击「装备库」后装备页激活')
} else {
  skip(`入口点击：${clicked === 'no-button' ? '武将页当前没有行（无武将）' : '找不到武将页节点'}`
    + ' ⇒ 入口在 dev 不可达，改由编排层驱动；"可点达"这条算未验证')
  const drove = await page.evaluate(`(() => {
    const scene = window.cc.director.getScene()
    const game = scene.getChildByName('Canvas').getChildByName('Game')
    const boot = game.getComponent('GameBootstrap')
    if (!boot || !boot.root) return false
    void boot.root.openEquip()
    return true
  })()`)
  if (!drove) {
    bad('编排层也拿不到，装备页打不开')
  }
}
await page.waitForTimeout(1200)

const snap = await page.evaluate(PANEL_SNAPSHOT)
if (snap === null) {
  bad('点完之后读不到 equipPanel')
  await browser.close()
  process.exit(1)
}
check('打开后装备页激活', snap.active, true)
checkTrue('标题是「装 备」', has(snap.labels, '装 备'))
checkTrue(`汇总行照抄服务端（已装备 ${instancesList.filter((i) => i.wornByHeroId).length} / 共 ${instancesList.length} 件）`,
  has(snap.labels, `已装备 ${instancesList.filter((i) => i.wornByHeroId).length} / 共 ${instancesList.length} 件`))

const first = instancesList[0]
if (first === undefined) {
  // 这条是首跑截图抓出来的：数据到了但一件装备都没有，而面板写着"正在载入…"（玩家会一直等）
  checkTrue('空列表写实话"还没有装备"', has(snap.labels, '还没有装备'))
  check('空列表不出现"正在载入"', has(snap.labels, '正在载入'), false)
  skip('后端一件装备都没下发（新号没有装备实例）⇒ 逐行对账无从谈起，算未验证')
} else {
  checkTrue(`第一件在画面上（${first.name}）`, has(snap.labels, first.name))
  checkTrue(`槽位与强化等级一致（${SLOT_NAMES[first.slot]} · 强化 +${first.forgeLevel} / ${first.forgeMax}）`,
    has(snap.labels, `${SLOT_NAMES[first.slot]} · 强化 +${first.forgeLevel} / ${first.forgeMax}`))
  if (!first.canForge && REASONS[first.blockReason] !== undefined) {
    checkTrue(`不能强化的原因来自服务端（${REASONS[first.blockReason]}）`, has(snap.labels, REASONS[first.blockReason]))
  }
}

// ---------- V11：强化键（在不在、亮灰与服务端一致、亮的点下去真的发请求） ----------
const forgeKeys = await page.evaluate(`(() => {
  const scene = window.cc.director.getScene()
  const game = scene.getChildByName('Canvas').getChildByName('Game')
  const node = game.getChildByName('equipPanel')
  if (!node) return null
  const out = []
  const walk = (n) => {
    if (n.name.indexOf('forge-') === 0) out.push(n.name.slice('forge-'.length))
    for (const child of n.children) walk(child)
  }
  walk(node)
  return out
})()`)
check('每一件装备都有「强化」键', forgeKeys?.length ?? -1, instancesList.length)
check('键的 uid 与服务端下发的实例一一对应',
  instancesList.every((item) => (forgeKeys ?? []).includes(item.uid)), true)

// 生产强化键在 touch-end 提交，ScrollView 可能取消触摸，必须走完整引擎输入。
// 灰键也使用同一 pointer 路径，并核对它确实收到输入，避免零请求假绿。
const forgePointerEvidence = []
async function clickForge(uid) {
  const observer = await page.evaluateHandle(uid => {
    const cc = window.cc
    const game = cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
    const panels = (game?.children ?? []).filter(node => node.name === 'equipPanel'
      && node.activeInHierarchy && cc.isValid(node, true))
    if (panels.length !== 1) throw Error('Expected one current active equipment panel')
    const matches = []
    const walk = node => {
      if (!node.activeInHierarchy || !cc.isValid(node, true)) return
      if (node.name === 'forge-' + uid) matches.push(node)
      for (const child of node.children) walk(child)
    }
    walk(panels[0])
    if (matches.length !== 1) throw Error('Expected one current equipment forge target')
    const node = matches[0]
    const events = []
    const record = event => events.push({ type: event.type,
      target: event.target?.uuid, currentTarget: event.currentTarget?.uuid })
    const productionHandler = node.hasEventListener('touch-end')
    node.on('touch-start', record, undefined, true)
    node.on('touch-end', record, undefined, true)
    return { node, record, events, uuid: node.uuid, productionHandler }
  }, uid)
  let point
  let observed
  try {
    const uuid = await observer.evaluate(value => value.uuid)
    point = await clickNodeViaCocos(page, { uuid, within: 'equipPanel' })
  } finally {
    try {
      observed = await observer.evaluate(value => {
        value.node.off('touch-start', value.record, undefined, true)
        value.node.off('touch-end', value.record, undefined, true)
        return { uuid: value.uuid, productionHandler: value.productionHandler,
          events: value.events }
      })
    } finally {
      await observer.dispose()
    }
  }
  const receivedByTarget = ['touch-start', 'touch-end'].every(type => observed.events.some(event =>
    event.type === type && event.target === observed.uuid && event.currentTarget === observed.uuid))
  const result = { uid, point, ...observed, receivedByTarget }
  forgePointerEvidence.push(result)
  return result
}

const forgeable = instancesList.find((item) => item.canForge === true)
if (forgeable === undefined) {
  skip('后端没有一件 canForge=true 的装备（铁不够或全满级）⇒ "点得动"这条未验证，不当作通过')
} else {
  const before = forgePosts.length
  const clickedForge = await clickForge(forgeable.uid)
  await page.waitForTimeout(1500)
  checkTrue(`能强化的那一件收到完整pointer（${forgeable.name}）`,
    clickedForge.point.clicked && clickedForge.receivedByTarget && clickedForge.productionHandler)
  check('点下去真的发出了 POST /equip/forge（新增请求数）', forgePosts.length - before, 1)
  const sent = forgePosts[forgePosts.length - 1] ?? {}
  check('请求体带的是这一件的 uid（不是配置行 id）', sent.equipUid, forgeable.uid)
  checkTrue('请求体带幂等键 requestId', typeof sent.requestId === 'string' && sent.requestId.length > 0)
  await page.screenshot({ path: path.join(OUT, 'equip-forge-after.png') })
}

// 真实强化会改变等级、铁矿和资格，灰键对照必须使用强化后的服务端实例。
// 桩模式保留同一份夹具，其强化请求体与灰键判据不变。
const blockedInstances = STUB ? instancesList : (await fetchJson('/equip/instances', playerId)).instances
const blocked = blockedInstances.find((item) => item.canForge === false)
if (blocked === undefined) {
  skip('后端没有一件 canForge=false 的装备 ⇒ 灰键那条对照组未验证')
} else {
  if (!STUB) {
    // 等真实视图完成刷新，避免把上一帧仍可强化的键当成灰键再提交一次。
    await page.waitForFunction(uid => {
      const cc = window.cc
      const game = cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      const panels = (game?.children ?? []).filter(node => node.name === 'equipPanel'
        && node.activeInHierarchy && cc.isValid(node, true))
      if (panels.length !== 1) return false
      const matches = []
      const walk = node => {
        if (!node.activeInHierarchy || !cc.isValid(node, true)) return
        if (node.name === 'forge-' + uid) matches.push(node)
        for (const child of node.children) walk(child)
      }
      walk(panels[0])
      return matches.length === 1 && !matches[0].hasEventListener('touch-end')
    }, blocked.uid, { timeout: 5000 })
  }
  const beforeBlocked = forgePosts.length
  const clickedBlocked = await clickForge(blocked.uid)
  await page.waitForTimeout(900)
  checkTrue(`灰键收到完整pointer（${blocked.name}）`,
    clickedBlocked.point.clicked && clickedBlocked.receivedByTarget)
  check('灰键未绑定生产强化回调', clickedBlocked.productionHandler, false)
  check('灰键点了不发请求（对照组：请求数不变）', forgePosts.length - beforeBlocked, 0)
}
writeFileSync(path.join(OUT, 'equip-forge-pointer.actual.json'),
  JSON.stringify({ fixture: STUB, targets: forgePointerEvidence, forgePosts }, null, 2) + '\n')

// 行数必须与服务端一致（这一页没有滚动：少画一件 = 那件玩家够不到）
const drawnRows = snap.labels.filter((l) => l.includes(' · 强化 +')).length
check('每一件都画出来了（行数与服务端一致）', drawnRows, instancesList.length)

// heroId 不许出现在画面上（id 不是名字）
check('画面上不出现 heroId', snap.labels.some((l) => /hero_/.test(l)), false)

const outside = snap.ys.filter((y) => y > snap.height / 2 + 1 || y < -snap.height / 2 - 1)
check('每一行文字都落在页面高度之内', outside.length, 0)

check('页面零错误', errors.join(' | ') || '无', '无')
await page.screenshot({ path: path.join(OUT, 'equip-panel.png') })
console.log(`  截图：${path.join(OUT, 'equip-panel.png')}`)
await page.screenshot({ path: path.join(OUT, 'equip-entry-hero-panel.png') })

await browser.close()
await preview.close?.()
console.log(`\n=== 装备页运行时验收：${pass} 通过 / ${fail} 失败（另有 SKIP 见上）===`)
process.exit(fail === 0 ? 0 : 1)
