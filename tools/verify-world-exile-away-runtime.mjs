#!/usr/bin/env node
/**
 * 纯 HTTP：普通 dev 新号真升级、建兵营、训练一兵，验证去程/驻扎/返程的迁城 6012 与失败键释放。
 * BACKEND_ORIGIN 必须显式指向本次自有本地 dev 内存后端；EXILE_AWAY_OPS_TOKEN 是该夹具的邮件令牌。
 * 邮件仅补武将与建造/训练加速道具；不补兵、不改档、不调整服务器时间。
 * EXILE_AWAY_NEGCTL=skip-march 省略派兵；finish-return 先等待返程结束；相应 6012 断言不变，均应退出 1。
 * EXILE_AWAY_CASE=due-return 在返程到期后直接迁城，中间不查询；其 early-exile 负控提前迁城，同一成功断言应退出 1。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const mode = process.env.EXILE_AWAY_NEGCTL ?? ''
const scenario = process.env.EXILE_AWAY_CASE ?? 'phases'
const allowedModes = scenario === 'due-return' ? ['', 'early-exile'] : ['', 'skip-march', 'finish-return']
const opsToken = process.env.EXILE_AWAY_OPS_TOKEN
const origin = localOrigin(process.env.BACKEND_ORIGIN)
if (!origin || !opsToken || !['phases', 'due-return'].includes(scenario) || !allowedModes.includes(mode)) {
  console.error('PREREQ：需要显式的本地 HTTP 后端和 EXILE_AWAY_OPS_TOKEN；phases 负控为 skip-march/finish-return，due-return 负控为 early-exile。')
  process.exit(2)
}
const config = name => JSON.parse(readFileSync(new URL(`../contract/config/${name}.json`, import.meta.url), 'utf8')).rows
const hero = config('hero').find(row => row.id === 'hero_r_01')
const items = config('item')
const buildItem = items.find(row => row.id === 'item_speedup_build_1h')
const trainItem = items.find(row => row.id === 'item_speedup_train_1h')
const globalRows = config('global')
const milliseconds = id => {
  const seconds = globalRows.find(row => row.id === id)?.value
  assert.ok(Number.isSafeInteger(seconds) && seconds > 0, `配置缺少 ${id}`)
  return seconds * 1000
}
let playerId
const rid = () => randomUUID()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function localOrigin(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) return url.origin
  } catch { /* 无有效 URL */ }
  return null
}
async function call(method, route, body, ops = false) {
  const response = await fetch(origin + route, {
    method, headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(ops ? { 'X-Ops-Token': opsToken } : playerId ? { 'X-Player-Id': playerId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10_000), redirect: 'error',
  })
  assert.equal(response.status, 200, `${method} ${route} 的 HTTP 状态`)
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i, `${route} 必须返回 JSON`)
  return response.json()
}
function accept(reply, label) {
  assert.equal(reply.code, 0, `${label}：${reply.detail ?? reply.msg ?? ''}`)
  assert.ok(reply.data && typeof reply.data === 'object', `${label} 缺成功回执`)
  return reply.data
}
async function api(method, route, body) { return accept(await call(method, route, body), `${method} ${route}`) }
async function until(label, read, good, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (good(value)) return value
    assert.ok(Date.now() < deadline, `${label}超时`)
    await sleep(300)
  }
}
const world = () => api('GET', '/world/marches')
const army = () => api('GET', '/army/list')
// MarchView.serverNow 是每次读回的时钟，所有驻扎业务字段仍须逐字段相等。
const migrationState = ({ home, peaceUntil, nextExileAt, marches }) => ({
  home, peaceUntil, nextExileAt, marches: marches.map(({ serverNow, ...business }) => business),
})
const troopState = value => value.units.map(({ unitId, count, wounded, training }) => ({ unitId, count, wounded, training }))
const movingState = value => ({
  ...migrationState(value),
  marches: value.marches.map(({ serverNow, position, progressFixed, ...business }) => business),
})
function motion(march, expectedStatus) {
  assert.equal(march.status, expectedStatus, `必须在 ${expectedStatus} 状态实测`)
  assert.ok(Number.isSafeInteger(march.serverNow), '行军读回必须包含权威时钟')
  const endAt = expectedStatus === 'RETURNING' ? march.returnArriveAt : march.arriveAt
  assert.ok(Number.isSafeInteger(endAt) && endAt > march.serverNow, '判定时该段行军必须尚未到期')
  assert.ok(Number.isInteger(march.progressFixed) && march.progressFixed >= 0 && march.progressFixed <= 10000, '行军进度必须合法')
  for (const axis of ['x', 'y']) {
    assert.ok(Number.isInteger(march.position?.[axis]), '行军位置必须是整数坐标')
    assert.ok(march.position[axis] >= Math.min(march.from[axis], march.to[axis])
      && march.position[axis] <= Math.max(march.from[axis], march.to[axis]), '运动坐标不得离开起终点范围')
  }
}
async function refusedInPhase(expectedStatus, requestId, marchId, unitId, trained) {
  let before = await world()
  const armyBefore = troopState(await army())
  const moving = expectedStatus !== 'STATIONED'
  const snapshot = moving ? movingState : migrationState
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const refused = await call('POST', '/world/exile', { requestId })
    assert.equal(refused.code, 6012, `${expectedStatus} 在外部队必须拒绝迁城（6012）`)
    assert.equal(refused.data, null, '6012 拒绝不能带迁城成功回执')
    const after = await world()
    assert.equal(before.marches.length, 1, '6012 前置必须是唯一的真实在外部队')
    assert.equal(after.marches.length, 1, '6012 不得丢失或新增在外部队')
    const oldMarch = before.marches[0]
    const newMarch = after.marches[0]
    assert.equal(oldMarch.marchId, marchId, '前置必须对应本次真实行军')
    assert.equal(newMarch.marchId, marchId, '被拒后必须保留同一支行军')
    assert.equal(oldMarch.status, expectedStatus, '被拒前处于待测行军阶段')
    assert.equal(newMarch.status, expectedStatus, '被拒后仍在同一段行军中')
    assert.deepEqual(snapshot(after), snapshot(before), `${expectedStatus} 拒绝不改主城、免战、冷却与行军业务字段`)
    if (moving) {
      motion(oldMarch, expectedStatus)
      motion(newMarch, expectedStatus)
      assert.ok(newMarch.serverNow >= oldMarch.serverNow, '连续读回的服务器时钟不得倒退')
      assert.ok(newMarch.progressFixed >= oldMarch.progressFixed, '同一段行军进度不得倒退')
      const destination = expectedStatus === 'RETURNING' ? newMarch.from : newMarch.to
      const distance = point => Math.abs(point.x - destination.x) + Math.abs(point.y - destination.y)
      assert.ok(distance(newMarch.position) <= distance(oldMarch.position), '同一段行军不得远离目的地')
    }
    assert.deepEqual(troopState(await army()), armyBefore, '6012 拒绝不改变全兵种库存')
    before = after
  }
  assert.deepEqual(armyBefore, troopState(trained).map(row => row.unitId === unitId ? { ...row, count: row.count - 1 } : row), '唯一一兵已从全兵种库存准确扣除')
  console.log(`PASS ${expectedStatus}：同一失败键两次 6012，主城/免战/冷却/全兵量/行军业务不变${moving ? '，合法运动继续' : ''}`)
}
function stationTarget(before, unitId) {
  const speed = Number(config('unit').find(row => row.id === unitId)?.speed)
  const perTile = Number(globalRows.find(row => row.id === 'MARCH_SECONDS_PER_TILE')?.value)
  assert.ok(speed > 0 && Number.isFinite(perTile) && perTile > 0, '行军时长夹具必须来自既有兵种与配置')
  // 留 16 秒供每个运动阶段的两次拒绝和独立读回；只派生测试距离，不改产品时钟或数值。
  const distance = Math.ceil(16 * speed / perTile)
  const strategic = new Set(config('world_target').map(row => `${row.x},${row.y}`))
  const target = [[distance, 0], [-distance, 0], [0, distance], [0, -distance]]
    .map(([dx, dy]) => ({ x: before.home.x + dx, y: before.home.y + dy }))
    .find(point => point.x >= 0 && point.y >= 0 && point.x < before.worldSize && point.y < before.worldSize
      && !strategic.has(`${point.x},${point.y}`))
  assert.ok(target, '需要界内且不涉及战略目标的驻扎坐标')
  return target
}

async function upgrade(configId, extra = {}) {
  const started = await api('POST', '/city/upgrade', { requestId: rid(), configId, ...extra })
  const city = await api('GET', '/city/list')
  const row = city.buildings.find(building => building.id === started.buildingId)
  assert.ok(row, '升级回执对应的建筑必须能独立读回')
  if (row.status === 'UPGRADING' && row.remainingSeconds > 0) {
    const sped = await api('POST', '/city/speedUp', {
      requestId: rid(), buildingId: row.id, source: 'ITEM', itemId: buildItem.id,
    })
    assert.equal(sped.finished, true, '一张建造令应完成本次低级建筑夹具')
  }
  await api('POST', '/city/collect', { requestId: rid(), buildingId: row.id })
  const after = await api('GET', '/city/list')
  const built = after.buildings.find(building => building.id === started.buildingId)
  assert.equal(built?.level, started.level, '升级后的建筑等级必须独立读回')
  assert.equal(built?.status, 'IDLE', '建筑应已完成本次升级')
  return after
}

async function main() {
  console.log(`后端 ${origin}；用例 ${scenario}；${mode ? `负控 ${mode}` : '正常运行'}；普通新号、1×、真实造兵`)
  assert.ok(hero?.name && buildItem?.name && trainItem?.name, '武将与加速道具必须来自现有配置')
  const init = await api('POST', '/player/init', {
    requestId: rid(), deviceId: `exile-away-${rid()}`, nickName: '迁城在外部队验收', clientTime: Date.now(),
  })
  playerId = init.playerId
  assert.ok(typeof playerId === 'string' && playerId.length > 0, '必须有新合成账号')
  if (init.cityLevel !== 1) {
    console.error(`PREREQ：需要普通新号等级 1，实际 ${init.cityLevel}；清除 dev 等级提速。`)
    process.exitCode = 2
    return
  }
  accept(await call('POST', '/ops/mail/send', {
    requestId: rid(), playerId, title: '迁城 6012 验收夹具', text: '仅武将和加速道具，不发兵、不改档', actor: 'verify-world-exile-away',
    rewards: [{ type: 'HERO', id: hero.id, count: 1, name: hero.name },
      { type: 'ITEM', id: buildItem.id, count: 3, name: buildItem.name },
      { type: 'ITEM', id: trainItem.id, count: 1, name: trainItem.name }],
  }, true), '自有 dev 新号夹具邮件')
  await api('POST', '/mail/claimAll', { requestId: rid() })
  const lineup = await api('POST', '/hero/lineup', { requestId: rid(), presetIndex: 0, main: hero.id, sub1: null, sub2: null })
  assert.ok(lineup.troopCap >= 1, '真实上阵后应能训练一兵')
  await upgrade('main_city')
  const city = await upgrade('main_city')
  assert.equal(city.buildings.find(building => building.configId === 'main_city')?.level, 3, '普通新号实际升到主城 3 级')
  assert.ok(Number.isInteger(city.gridSize) && city.gridSize > 0, '城内网格边长必须下发')
  const occupied = new Set(city.buildings.map(building => `${building.gridX},${building.gridY}`))
  const free = Array.from({ length: city.gridSize ** 2 }, (_, index) => ({ gridX: index % city.gridSize, gridY: Math.floor(index / city.gridSize) }))
    .find(point => !occupied.has(`${point.gridX},${point.gridY}`))
  assert.ok(free, '必须有可放兵营的空地')
  await upgrade('barracks', free)
  const emptyArmy = await army()
  assert.ok(emptyArmy.units.every(unit => unit.count === 0 && unit.training === 0), '夹具没有补兵或已有训练')
  const unit = emptyArmy.units.find(row => row.unitId === 'unit_infantry_t1')
  assert.equal(unit?.unlocked, true, '兵营建成应解锁 T1 步兵')
  await api('POST', '/army/train', { requestId: rid(), unitId: unit.unitId, count: 1 })
  const sped = await api('POST', '/army/speedUp', { requestId: rid(), unitId: unit.unitId, itemId: trainItem.id })
  assert.equal(sped.remainingSeconds, 0, '一张训练令应完成一兵的真实训练')
  const trained = await army()
  assert.equal(trained.units.find(row => row.unitId === unit.unitId)?.count, 1, '独立读回真实训练产出的一兵')
  console.log('PASS 普通新号实际升主城 3、建兵营、上阵并训练一兵（仅道具加速）')

  const before = await world()
  assert.deepEqual(before.marches, [], '出征前没有在外部队')
  assert.equal(before.peaceUntil, null, '出征前没有迁城免战')
  assert.equal(before.nextExileAt, null, '出征前没有迁城冷却')
  let marchId
  let durationMs
  if (mode === 'skip-march') console.log('NEGCTL skip-march：只省略真实派兵，MARCHING 6012 断言保持不变')
  else {
    const target = stationTarget(before, unit.unitId)
    const sent = await api('POST', '/world/march', {
      requestId: rid(), toX: target.x, toY: target.y,
      units: [{ unitId: unit.unitId, count: 1 }], action: 'STATION',
    })
    marchId = sent.march.marchId
    durationMs = sent.durationSec * 1000
    assert.ok(typeof marchId === 'string' && marchId.length > 0, '派兵必须产生真实行军 ID')
    assert.notEqual(sent.march.targetType, 'PLAYER_CITY', '驻扎夹具不得针对其他玩家城')
    assert.equal(sent.march.status, 'MARCHING', '真实派兵必须开始去程')
    assert.ok(Number.isSafeInteger(durationMs) && durationMs >= 16000 && durationMs <= 45000, '真实行军应给两次拒绝留出充足窗口')
  }
  const requestId = rid()
  await refusedInPhase('MARCHING', requestId, marchId, unit.unitId, trained)
  await until('真实驻扎到达', world, value => value.marches.some(march => march.marchId === marchId && march.status === 'STATIONED'), durationMs + 10000)
  await refusedInPhase('STATIONED', requestId, marchId, unit.unitId, trained)

  const recall = await api('POST', '/world/recall', { requestId: rid(), marchId })
  assert.equal(recall.march.status, 'RETURNING', '真实召回必须产生返程')
  assert.ok(recall.returnArriveAt > recall.serverNow, '返程截止时间必须在未来')
  if (mode === 'finish-return') {
    console.log('NEGCTL finish-return：只先等到真实归队，RETURNING 6012 断言保持不变')
    await until('负控真实返程完成', world, value => value.marches.length === 0, durationMs + 10000)
  }
  await refusedInPhase('RETURNING', requestId, marchId, unit.unitId, trained)
  let moved
  if (scenario === 'due-return') {
    if (mode === 'early-exile') console.log('NEGCTL early-exile：只省略到期等待，直接迁城成功断言保持不变')
    else {
      // 只安排请求时机；到期事实仍由迁城响应的 serverNow 和完整归队读回证明。
      // 这段等待不发 world/army 或其他请求，不能借查询隐式推进归队。
      const waitMs = recall.returnArriveAt - recall.serverNow + 1000
      assert.ok(Number.isSafeInteger(waitMs) && waitMs > 0 && waitMs <= 46000, '直接迁城等待必须取自服务器返程回执且有界')
      console.log(`WAIT direct-return：${waitMs}ms；中间无 HTTP 请求`)
      await sleep(waitMs)
    }
    const direct = await call('POST', '/world/exile', { requestId })
    console.log(`OBSERVED direct-exile code=${direct.code}；returnArriveAt=${recall.returnArriveAt}；serverNow=${direct.data?.serverNow ?? '无成功回执'}`)
    assert.equal(direct.code, 0, '返程已到期时第一笔迁城请求必须成功')
    assert.ok(direct.data && typeof direct.data === 'object', '直接迁城必须返回成功回执')
    moved = direct.data
    assert.ok(moved.serverNow >= recall.returnArriveAt, '成功请求必须在服务器返程到期之后')
    console.log('PASS 无预查询的第一笔迁城请求完成到期归队并成功，服务器时刻已过返程截止')
  } else {
    const returned = await until('召回一兵归队', world, value => value.marches.length === 0, durationMs + 10000)
    assert.deepEqual(returned.home, before.home, '召回不应改变家坐标')
    assert.deepEqual(troopState(await army()), troopState(trained), '召回后完整兵种库存恢复，无损失或多兵')
    console.log('PASS 真实召回且在外部队清零，完整兵种库存恢复')
    moved = await api('POST', '/world/exile', { requestId })
  }
  const after = await world()
  assert.notDeepEqual(after.home, before.home, '召回后复用原失败键应实际迁城')
  assert.deepEqual(after.home, moved.coord, '迁城坐标应独立读回并等于回执')
  assert.equal(moved.peaceUntil - moved.serverNow, milliseconds('EXILE_PEACE_SECONDS'), '迁城免战时长来自配置')
  assert.equal(moved.nextExileAt - moved.serverNow, milliseconds('EXILE_COOLDOWN_SECONDS'), '迁城冷却时长来自配置')
  assert.equal(after.peaceUntil, moved.peaceUntil, '免战到期时刻应独立读回')
  assert.equal(after.nextExileAt, moved.nextExileAt, '冷却到期时刻应独立读回')
  assert.deepEqual(after.marches, [], '迁城不能新增行军')
  assert.deepEqual(troopState(await army()), troopState(trained), '迁城不能改变完整兵种库存')
  const replay = await call('POST', '/world/exile', { requestId })
  assert.equal(replay.code, 1002, '成功后的同一键才应进入幂等拒绝')
  assert.equal(replay.data, null, '幂等拒绝不能带成功回执')
  assert.deepEqual(migrationState(await world()), migrationState(after), '成功键重放不改迁城状态')
  console.log('PASS 召回后原 6012 失败键迁城成功并读回配置时间，成功键重放才返回 1002')
}
main().catch(error => {
  console.error(`FAIL 流亡在外部队：${error.message}`)
  process.exitCode = 1
})
