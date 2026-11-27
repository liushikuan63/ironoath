#!/usr/bin/env node
/**
 * 纯 HTTP：普通 dev 新号真升级、建兵营、训练一兵、驻扎，再验证迁城 6012 与失败键释放。
 * BACKEND_ORIGIN 必须显式指向本次自有本地 dev 内存后端；EXILE_AWAY_OPS_TOKEN 是该夹具的邮件令牌。
 * 邮件仅补武将与建造/训练加速道具；不补兵、不改档、不调整服务器时间。
 * EXILE_AWAY_NEGCTL=skip-march 只省略派兵，其他步骤与 6012 断言不变，预期退出 1。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const mode = process.env.EXILE_AWAY_NEGCTL ?? ''
const opsToken = process.env.EXILE_AWAY_OPS_TOKEN
const origin = localOrigin(process.env.BACKEND_ORIGIN)
if (!origin || !opsToken || !['', 'skip-march'].includes(mode)) {
  console.error('PREREQ：需要显式的本地 HTTP 后端、EXILE_AWAY_OPS_TOKEN；负控只支持 skip-march。')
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
  console.log(`后端 ${origin}；${mode ? '负控 skip-march' : '正常运行'}；普通新号、1×、真实造兵`)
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
  if (mode === 'skip-march') console.log('NEGCTL skip-march：只省略真实派兵，6012 断言保持不变')
  else {
    const sent = await api('POST', '/world/march', {
      requestId: rid(), toX: before.home.x + 1 < before.worldSize ? before.home.x + 1 : before.home.x - 1, toY: before.home.y,
      units: [{ unitId: unit.unitId, count: 1 }], action: 'STATION',
    })
    marchId = sent.march.marchId
    assert.ok(typeof marchId === 'string' && marchId.length > 0, '派兵必须产生真实行军 ID')
    assert.notEqual(sent.march.targetType, 'PLAYER_CITY', '驻扎夹具不得针对其他玩家城')
    await until('一格驻扎到达', world, value => value.marches.some(march => march.marchId === marchId && march.status === 'STATIONED'))
  }
  const away = await world()
  const armyAway = await army()
  const requestId = rid()
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const refused = await call('POST', '/world/exile', { requestId })
    assert.equal(refused.code, 6012, '在外部队必须拒绝迁城（6012）')
    assert.equal(refused.data, null, '6012 拒绝不能带迁城成功回执')
    assert.deepEqual(migrationState(await world()), migrationState(away), '6012 拒绝不改家坐标、免战、冷却或已驻扎行军')
    assert.deepEqual(troopState(await army()), troopState(armyAway), '6012 拒绝不改变全兵种库存')
  }
  assert.equal(away.marches.length, 1, '6012 的前提是一支实际在外部队')
  assert.equal(away.marches[0].marchId, marchId, '被拒时保留刚才派出的同一支部队')
  assert.equal(armyAway.units.find(row => row.unitId === unit.unitId)?.count, 0, '该兵确已离开库存')
  console.log('PASS 同一失败幂等键连续两次 6012，坐标、免战、冷却、驻扎行军与兵量不变')

  await api('POST', '/world/recall', { requestId: rid(), marchId })
  const returned = await until('召回一兵归队', world, value => value.marches.length === 0)
  assert.deepEqual(returned.home, before.home, '召回不应改变家坐标')
  assert.deepEqual(troopState(await army()), troopState(trained), '召回后完整兵种库存恢复，无损失或多兵')
  console.log('PASS 真实召回且在外部队清零，完整兵种库存恢复')
  const moved = await api('POST', '/world/exile', { requestId })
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
