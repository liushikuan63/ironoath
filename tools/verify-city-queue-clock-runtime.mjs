#!/usr/bin/env node
/**
 * 城建真 HTTP：暂停冻结时钟、恢复、帮助，以及 ITEM / GOLD 加速的实扣与落地。
 * 输入是自有 BOOST 后端（新号主城至少 16 级、资源充足），时间必须普通 1×。
 * 不改配置、存档或系统时间；道具通过真实商店购买，购买支出与加速支出分开取基线。
 * 数值只读 contract/config；短工期按真实剩余时间截断，不把一小时令硬断成必减一小时。
 * /resource/detail 确有产率与建筑明细：验升级/暂停期间不计该建筑贡献，不能断言领地底产也为零。
 * CITY_CLOCK_NEGCTL=clock-runs 暂停后立即恢复；skip-pause（兼容 no-pause）真的不发暂停请求；
 * skip-item / skip-gold 真的跳过对应加速，仍按背包、金币和建筑读回判红，不制造成功回执。
 * 退出码：0 全部通过；1 断言/功能/请求异常；2 仅显式环境或配置前提不足。PREREQ 不是通过。
 */
import { readFileSync } from 'node:fs'

const BASE = (process.env.BACKEND_ORIGIN || '').replace(/\/+$/, '')
const NEGCTL = (process.env.CITY_CLOCK_NEGCTL || '').trim()
const PAUSE_WAIT_MS = Number(process.env.CITY_CLOCK_PAUSE_WAIT_MS ?? 6000)
let passed = 0
const failures = []
class PrerequisiteError extends Error {}
class ProbeFailure extends Error {}
function prerequisite(message) { throw new PrerequisiteError(message) }
function check(name, actual, expected) {
  return checkThat(name, JSON.stringify(actual) === JSON.stringify(expected),
    `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
}
function checkThat(name, ok, detail = '') {
  if (ok === true) { passed += 1; console.log(`  PASS  ${name}`); return true }
  failures.push(name)
  console.log(`  FAIL  ${name}${detail ? '：' + detail : ''}`)
  return false
}
function requireThat(name, ok, detail = '') {
  if (!checkThat(name, ok, detail)) throw new ProbeFailure(name)
}
function success(label, res) {
  const httpOk = check(`${label} HTTP 200`, res.http, 200)
  const codeOk = check(`${label} code 0`, res.code, 0)
  const dataOk = checkThat(`${label} 有真实响应数据`, res.data !== null && typeof res.data === 'object', res.raw)
  if (!httpOk || !codeOk || !dataOk) throw new ProbeFailure(label)
  return res.data
}
function table(name) {
  try {
    const data = JSON.parse(readFileSync(new URL(`../contract/config/${name}.json`, import.meta.url), 'utf8'))
    if (!Array.isArray(data.rows) || data.rows.length === 0) throw new Error('rows 缺失或为空')
    return data.rows
  } catch (error) { prerequisite(`本地配置 ${name} 读取失败：${error.message}`) }
}
const rid = (tag) => `cityclock-${tag}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function call(method, url, body, playerId) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(playerId ? { 'X-Player-Id': playerId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* HTTP/JSON 异常由断言判红，不是环境不足。 */ }
  return { http: res.status, code: json?.code ?? null, data: json?.data ?? null, raw: text.slice(0, 200) }
}
async function cityOf(playerId, label) {
  const data = success(label, await call('GET', '/city/list', undefined, playerId))
  requireThat(`${label} 建筑、资源、服务端时刻完整`, Array.isArray(data.buildings)
    && data.resources !== null && typeof data.resources === 'object' && Number.isSafeInteger(data.serverNow))
  return data
}
async function bagOf(playerId, label) {
  const data = success(label, await call('GET', '/bag/list', undefined, playerId))
  requireThat(`${label} 道具数量有效`, Array.isArray(data.items) && data.items.every((item) =>
    typeof item.itemId === 'string' && Number.isSafeInteger(item.count) && item.count >= 0))
  return data.items.map((item) => [item.itemId, item.count]).sort(([a], [b]) => a.localeCompare(b))
}
const countOf = (bag, itemId) => bag.find(([id]) => id === itemId)?.[1] ?? 0
function goldOf(city, label) {
  const gold = city.resources.GOLD
  requireThat(`${label} 金币余额有效且没有自然产出`, Number.isSafeInteger(gold?.current)
    && gold.current >= 0 && gold.perHour === 0)
  return gold.current
}
function running(city, buildingId, label) {
  const row = city.buildings.find((building) => building.id === buildingId)
  requireThat(`${label} 是确实在跑的升级队列`, row?.status === 'UPGRADING'
    && Number.isSafeInteger(row.finishAt) && row.finishAt > city.serverNow
    && Number.isSafeInteger(row.remainingSeconds) && row.remainingSeconds > 0,
  `id=${buildingId} status=${row?.status} remaining=${row?.remainingSeconds}`)
  return row
}
async function startUpgrade(playerId, configId, label, coordinates = {}) {
  const before = await cityOf(playerId, `${label} 前城内`)
  const old = before.buildings.find((building) => building.configId === configId)
  const out = success(label, await call('POST', '/city/upgrade', {
    requestId: rid('upgrade'), configId, ...coordinates,
  }, playerId))
  requireThat(`${label} 返回实际建筑和目标等级`, typeof out.buildingId === 'string'
    && out.level === (old?.level ?? 0) + 1 && Number.isSafeInteger(out.finishAt))
  const city = await cityOf(playerId, `${label} 后城内`)
  const row = running(city, out.buildingId, label)
  check(`${label} 回执完成时刻已落档`, row.finishAt, out.finishAt)
  return { city, row }
}

/** 用服务端时刻夹住加速发生时的剩余时间，再由建筑落地反证，不能只相信 reducedSeconds 回执。 */
async function paidSpeedUp(playerId, buildingId, source, item, seconds, cost) {
  const label = `G ${source}`
  const bagBefore = await bagOf(playerId, `${label} 前背包`)
  const before = await cityOf(playerId, `${label} 前城内`)
  const row = running(before, buildingId, label)
  const goldBefore = goldOf(before, label)
  if (source === 'ITEM') requireThat(`${label} 调用前确实持有道具`, countOf(bagBefore, item.id) >= 1)
  else requireThat(`${label} 调用前金币足够`, goldBefore >= cost)
  let receipt = null
  if (NEGCTL === `skip-${source.toLowerCase()}`) console.log(`  NEGCTL 跳过 ${source} 加速请求（不伪造回执）`)
  else receipt = success(`${label} 加速`, await call('POST', '/city/speedUp', {
    requestId: rid(source), buildingId, source, itemId: source === 'ITEM' ? item.id : null,
  }, playerId))
  const after = await cityOf(playerId, `${label} 后城内`)
  const bagAfter = await bagOf(playerId, `${label} 后背包`)
  check(`${label} 仅加速本身的金币实扣`, goldBefore - goldOf(after, label), source === 'GOLD' ? cost : 0)
  check(`${label} 道具实扣`, countOf(bagBefore, item.id) - countOf(bagAfter, item.id), source === 'ITEM' ? 1 : 0)
  const otherItems = (bag) => bag.filter(([id]) => source !== 'ITEM' || id !== item.id)
  check(`${label} 不动其它背包材料`, otherItems(bagAfter), otherItems(bagBefore))
  const next = after.buildings.find((building) => building.id === buildingId)
  checkThat(`${label} 加速有真实回执`, receipt !== null)
  const lower = Math.max(0, Math.ceil((row.finishAt - after.serverNow) / 1000))
  requireThat(`${label} 计时观察窗有效`, lower > 0 && after.serverNow >= before.serverNow
    && after.serverNow - before.serverNow <= 3000, `前=${before.serverNow} 后=${after.serverNow}`)
  checkThat(`${label} 实际减少秒数符合配置及截断`, Number.isSafeInteger(receipt?.reducedSeconds)
    && receipt.reducedSeconds >= Math.min(seconds, lower)
    && receipt.reducedSeconds <= Math.min(seconds, row.remainingSeconds),
  `配置=${seconds}s 窗口剩余=${lower}..${row.remainingSeconds}s 实减=${receipt?.reducedSeconds}s`)
  check(`${label} 回执指向同一建筑`, receipt?.buildingId, buildingId)
  if (receipt !== null) {
    requireThat(`${label} 回执剩余秒数合法`, Number.isSafeInteger(receipt.remainingSeconds) && receipt.remainingSeconds >= 0)
    check(`${label} finished 与剩余秒数一致`, receipt.finished, receipt.remainingSeconds === 0)
    checkThat(`${label} 剩余秒数遵守加速守恒`, receipt.remainingSeconds >= Math.max(0, lower - receipt.reducedSeconds)
      && receipt.remainingSeconds <= Math.max(0, row.remainingSeconds - receipt.reducedSeconds),
    `加速前=${lower}..${row.remainingSeconds}s 实减=${receipt.reducedSeconds}s 回执余=${receipt.remainingSeconds}s`)
    if (receipt.finished) {
      check(`${label} 真列表已收割并升一级`, next?.level, row.level + 1)
      check(`${label} 完工后状态空闲`, next?.status, 'IDLE')
      check(`${label} 完工后倒计时清零`, next?.remainingSeconds, 0)
    } else {
      check(`${label} 未完工时等级不变`, next?.level, row.level)
      check(`${label} 未完工时仍在升级`, next?.status, 'UPGRADING')
      check(`${label} 完成时刻实减回执秒数`, next?.finishAt, row.finishAt - receipt.reducedSeconds * 1000)
      checkThat(`${label} 列表剩余与回执一致`, next?.remainingSeconds <= receipt.remainingSeconds
        && next?.remainingSeconds >= receipt.remainingSeconds - 3)
    }
  } else {
    // 负控仍读真实状态：即使没有回执，也不能跳过建筑效果判据。
    checkThat(`${label} 建筑完成时刻确实提前或已完工`, next?.level === row.level + 1
      || (Number.isSafeInteger(next?.finishAt) && next.finishAt < row.finishAt))
  }
}

async function main() {
  let origin
  try { origin = new URL(BASE) } catch { prerequisite('缺少或无效 BACKEND_ORIGIN（应为自有本机 HTTP origin）') }
  if (!['http:', 'https:'].includes(origin.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    prerequisite('BACKEND_ORIGIN 必须是无凭据、路径、查询和片段的本机 HTTP(S) origin')
  }
  if (!['', 'clock-runs', 'skip-pause', 'no-pause', 'skip-item', 'skip-gold'].includes(NEGCTL)
    || !Number.isSafeInteger(PAUSE_WAIT_MS) || PAUSE_WAIT_MS < 6000 || PAUSE_WAIT_MS > 30000) {
    prerequisite('未知 CITY_CLOCK_NEGCTL，或 CITY_CLOCK_PAUSE_WAIT_MS 不在 6000..30000 毫秒')
  }
  const buildings = table('building')
  const core = buildings.find((cfg) => cfg.type === 'CORE')
  const producer = buildings.find((cfg) => cfg.type === 'RESOURCE' && cfg.outputResource && cfg.outputBasePerHour > 0)
  const item = table('item').find((cfg) => cfg.id === 'item_speedup_build_1h')
  const shop = table('shop').find((cfg) => cfg.itemId === item?.id && cfg.priceCurrency === 'GOLD')
  const rules = table('city_rule')
  const goldCost = rules.find((cfg) => cfg.id === 'city_rule_gold_speedup_cost')?.value
  const goldSeconds = rules.find((cfg) => cfg.id === 'city_rule_gold_speedup_seconds')?.value
  if (!core || !producer || !shop || item?.effectKind !== 'REDUCE_BUILD_SECONDS'
    || ![item?.effectValue, shop?.price, goldCost, goldSeconds].every((n) => Number.isSafeInteger(n) && n > 0)) {
    prerequisite('缺有效的主城、资源建筑、金币建造令商品或城建加速配置')
  }
  console.log(`=== 城内队列时钟：后端 ${BASE}${NEGCTL ? `，负控=${NEGCTL}` : ''} ===`)
  const init = success('A 建号', await call('POST', '/player/init', {
    requestId: rid('init'), deviceId: rid('device'), nickName: '城钟验收', clientTime: Date.now(), wxCode: '',
  }))
  requireThat('A 建号返回 playerId', typeof init.playerId === 'string' && init.playerId.length > 0)
  const playerId = init.playerId
  const initial = await cityOf(playerId, 'A 初始城内')
  const mainCity = initial.buildings.find((building) => building.configId === core.id)
  if (!mainCity || mainCity.level < 16 || mainCity.level >= core.maxLevel
    || goldOf(initial, 'A') < shop.price + goldCost) prerequisite('需要主城 16 级起、可继续升级且金币充足的新号 BOOST 后端')
  const emptyBag = await bagOf(playerId, 'A 初始背包')
  if (countOf(emptyBag, item.id) !== 0) prerequisite('新号已有一小时建造令，无法直接建立零材料拒绝前提')

  const started = await startUpgrade(playerId, core.id, 'A 主城升级')
  const buildingId = started.row.id
  requireThat('A 工期足够覆盖真实暂停观察窗', started.row.remainingSeconds > PAUSE_WAIT_MS / 1000 + 10,
    `remaining=${started.row.remainingSeconds}s；请使用普通 1×，不使用时间提速档`)
  const paused = NEGCTL === 'skip-pause' || NEGCTL === 'no-pause' ? null
    : success('B 暂停', await call('POST', '/city/pause', { requestId: rid('pause'), buildingId }, playerId))
  if (paused === null) console.log('  NEGCTL 真正跳过暂停请求（不伪造 PAUSED）')
  else { check('B 回执状态 PAUSED', paused.status, 'PAUSED'); check('B 暂停回执剩余 0', paused.remainingSeconds, 0) }
  const atPause = await cityOf(playerId, 'B 暂停后城内')
  if (NEGCTL === 'clock-runs') success('B 负控立即恢复', await call('POST', '/city/resume', { requestId: rid('early'), buildingId }, playerId))
  await sleep(PAUSE_WAIT_MS)
  const middle = await cityOf(playerId, 'C 等待后城内')
  const midRow = middle.buildings.find((building) => building.id === buildingId)
  check('C 暂停期间保持 PAUSED', midRow?.status, 'PAUSED')
  check('C 暂停期间剩余为 0', midRow?.remainingSeconds, 0)
  check('C 等待不抬高等级', midRow?.level, started.row.level)
  if (midRow?.status === 'PAUSED') success('D 恢复', await call('POST', '/city/resume', { requestId: rid('resume'), buildingId }, playerId))
  const afterResume = await cityOf(playerId, 'D 恢复后城内')
  const resumed = running(afterResume, buildingId, 'D')
  const pauseWindow = atPause.serverNow - started.city.serverNow
  requireThat('D 暂停请求观察窗足够窄', pauseWindow >= 0 && pauseWindow <= 2000)
  checkThat('D 恢复后剩余没有被等待吃掉', resumed.remainingSeconds >= started.row.remainingSeconds - Math.ceil(pauseWindow / 1000) - 1
    && resumed.remainingSeconds <= started.row.remainingSeconds,
  `前=${started.row.remainingSeconds}s 后=${resumed.remainingSeconds}s 等待=${PAUSE_WAIT_MS}ms`)
  checkThat('D 完成时刻确实补回暂停等待', resumed.finishAt - started.row.finishAt >= PAUSE_WAIT_MS,
    `完成时刻顺延=${resumed.finishAt - started.row.finishAt}ms`)

  const helped = success('E 帮助加速', await call('POST', '/city/speedUp', {
    requestId: rid('help'), buildingId, source: 'ALLIANCE', itemId: null,
  }, playerId))
  checkThat('E 帮助真的减少秒数', Number.isSafeInteger(helped.reducedSeconds) && helped.reducedSeconds > 0)
  const afterHelp = await cityOf(playerId, 'E 帮助后城内')
  check('E 完成时刻实减帮助秒数', running(afterHelp, buildingId, 'E').finishAt, resumed.finishAt - helped.reducedSeconds * 1000)
  const dupId = rid('duplicate')
  success('F 首次暂停', await call('POST', '/city/pause', { requestId: dupId, buildingId }, playerId))
  const duplicate = await call('POST', '/city/pause', { requestId: dupId, buildingId }, playerId)
  check('F 重放 HTTP 200', duplicate.http, 200)
  check('F 重放精确拒绝', duplicate.code, 1002)
  success('F 恢复以建立付费加速前提', await call('POST', '/city/resume', { requestId: rid('resume-paid'), buildingId }, playerId))

  // 拒绝前与购买后分别立基线，不能把买道具花的金币误算为城建加速扣费。
  const shortBag = await bagOf(playerId, 'G 缺材前背包')
  const shortBefore = await cityOf(playerId, 'G 缺材前城内')
  const shortRow = running(shortBefore, buildingId, 'G 缺材')
  requireThat('G 缺材前该道具确为 0', countOf(shortBag, item.id) === 0)
  const rejected = await call('POST', '/city/speedUp', { requestId: rid('short'), buildingId, source: 'ITEM', itemId: item.id }, playerId)
  check('G 材料不足 HTTP 200', rejected.http, 200)
  check('G 材料不足精确拒绝', rejected.code, 4003)
  const shortAfter = await cityOf(playerId, 'G 缺材后城内')
  check('G 拒绝不吞任何背包材料', await bagOf(playerId, 'G 缺材后背包'), shortBag)
  check('G 拒绝不扣金币', goldOf(shortAfter, 'G 缺材后'), goldOf(shortBefore, 'G 缺材前'))
  const rejectedRow = running(shortAfter, buildingId, 'G 缺材后')
  check('G 拒绝不改变完成时刻（自然倒计时不算加速）', rejectedRow.finishAt, shortRow.finishAt)
  check('G 拒绝不改变等级', rejectedRow.level, shortRow.level)
  const bought = success('G 购买一张真实建造令', await call('POST', '/shop/buy', {
    requestId: rid('buy'), currency: 'GOLD', rowId: shop.id, count: 1,
  }, playerId))
  requireThat('G 商店购买有真实回执', bought !== null)
  const boughtCity = await cityOf(playerId, 'G 购买后城内')
  check('G 单独核算购买金币', goldOf(shortAfter, 'G 购买前') - goldOf(boughtCity, 'G 购买后'), shop.price)
  check('G 建造令确实到账一张', countOf(await bagOf(playerId, 'G 购买后背包'), item.id), 1)
  await paidSpeedUp(playerId, buildingId, 'ITEM', item, item.effectValue, 0)
  if (NEGCTL === 'skip-item') return // 已由真实读回判红，不拿仍占用的队列继续造其它前提。

  // 主城升级可能耗尽资源；独立新号建立短工期和生产前提，不给业务存档补数。
  const producerInit = success('H 资源验收建号', await call('POST', '/player/init', {
    requestId: rid('producer-init'), deviceId: rid('producer-device'), nickName: '产率验收', clientTime: Date.now(), wxCode: '',
  }))
  requireThat('H 新号返回 playerId', typeof producerInit.playerId === 'string' && producerInit.playerId.length > 0)
  const producerId = producerInit.playerId
  const placeBefore = await cityOf(producerId, 'H 放置前城内')
  requireThat('H 下发了可建资源建筑', Array.isArray(placeBefore.buildOptions)
    && placeBefore.buildOptions.some((option) => option.configId === producer.id))
  requireThat('H 网格尺寸有效', Number.isSafeInteger(placeBefore.gridSize) && placeBefore.gridSize >= 3)
  const occupied = new Set(placeBefore.buildings.map((building) => `${building.gridX}:${building.gridY}`))
  let coordinates = null
  for (let y = 1; y < placeBefore.gridSize - 1 && coordinates === null; y += 1) {
    for (let x = 1; x < placeBefore.gridSize - 1; x += 1) {
      if (!occupied.has(`${x}:${y}`)) { coordinates = { gridX: x, gridY: y }; break }
    }
  }
  requireThat('H 有真实空闲内格可建', coordinates !== null)
  const placed = await startUpgrade(producerId, producer.id, 'H 首次建资源建筑', coordinates)
  await paidSpeedUp(producerId, placed.row.id, 'GOLD', item, goldSeconds, goldCost)
  if (NEGCTL === 'skip-gold') return

  // 只验服务端确有的生产读口。BOOST 资源可能已超仓，不能拿余额不增冒充“暂停停产”。
  async function output(label) {
    const data = success(label, await call('GET', '/resource/detail', undefined, producerId))
    const resource = data.resources?.find((row) => row.type === producer.outputResource)
    requireThat(`${label} 资源产率与明细可观察`, Number.isSafeInteger(resource?.perHour)
      && resource.perHour >= 0 && Array.isArray(resource.breakdown))
    return resource
  }
  const idleCity = await cityOf(producerId, 'I 生产基线城内')
  const idleRow = idleCity.buildings.find((building) => building.id === placed.row.id)
  requireThat('I 资源建筑已真实建成 1 级', idleRow?.status === 'IDLE' && idleRow.level === 1)
  const idleOutput = await output('I 空闲生产基线')
  const sourceLabel = `${idleRow.name} Lv${idleRow.level}`
  const contribution = idleOutput.breakdown.find((line) => line.source === sourceLabel)
  requireThat('I 空闲时确有该建筑的正产量', Number.isSafeInteger(contribution?.amount) && contribution.amount > 0)
  await startUpgrade(producerId, producer.id, 'I 已建成资源建筑再升级')
  const upgradingOutput = await output('I 升级中生产')
  checkThat('I 升级中不计该建筑贡献', !upgradingOutput.breakdown.some((line) => line.source === sourceLabel))
  checkThat('I 升级后产率确实降低（不是原本就不生产）', upgradingOutput.perHour < idleOutput.perHour)
  success('I 暂停资源建筑', await call('POST', '/city/pause', { requestId: rid('pause-output'), buildingId: idleRow.id }, producerId))
  const pausedOutput = await output('I 暂停中生产')
  check('I 暂停仍不恢复建筑产率', pausedOutput.perHour, upgradingOutput.perHour)
  checkThat('I 暂停中仍无该建筑贡献', !pausedOutput.breakdown.some((line) => line.source === sourceLabel))
  await sleep(PAUSE_WAIT_MS)
  const outputAfterWait = await output('I 暂停等待后生产')
  check('I 等待后产率仍与升级中一致', outputAfterWait.perHour, upgradingOutput.perHour)
  const heldCity = await cityOf(producerId, 'I 暂停等待后城内')
  const held = heldCity.buildings.find((building) => building.id === idleRow.id)
  check('I 暂停等待后建筑仍暂停', held?.status, 'PAUSED')
  check('I 暂停等待不完成升级', held?.level, idleRow.level)
  success('I 恢复资源建筑升级', await call('POST', '/city/resume', { requestId: rid('resume-output'), buildingId: idleRow.id }, producerId))
  const resumedOutput = await output('I 恢复升级后生产')
  check('I 恢复的是升级队列，不是建筑产出', resumedOutput.perHour, upgradingOutput.perHour)
  console.log('范围：生产仅验真实产率/明细边界；未造金币不足状态，未验 UI、重启持久化或完整一小时长工期。')
}

function finish(exitCode = failures.length > 0 ? 1 : 0) {
  console.log(`=== 城内队列时钟：${passed} 通过 / ${failures.length} 失败；EXIT=${exitCode} ===`)
  if (failures.length > 0) console.log('失败清单：\n' + failures.map((name) => `  - ${name}`).join('\n'))
  process.exitCode = exitCode
}
main().then(() => finish()).catch((error) => {
  if (error instanceof PrerequisiteError) {
    console.error(`前提不足（不是通过）：${error.message}`)
    finish(failures.length > 0 ? 1 : 2)
  } else {
    if (!(error instanceof ProbeFailure)) checkThat('运行异常', false, error?.message ?? String(error))
    finish(1)
  }
})
