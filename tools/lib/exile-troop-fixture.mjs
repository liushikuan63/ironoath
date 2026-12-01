/**
 * 流亡验收共用夹具：普通城1实际升到3、建营、上阵与训练一兵；仅邮件补英雄和道具。
 * api/ops 由调用方绑定已核归属的本地后端与玩家；不读令牌、不注兵、不改档或时钟。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const config = name => JSON.parse(readFileSync(new URL(`../../contract/config/${name}.json`, import.meta.url), 'utf8')).rows

export const exileTroopState = value => value.units.map(({ unitId, count, wounded, training }) => ({ unitId, count, wounded, training }))

export function exileStationTarget(before, unitId) {
  const speed = Number(config('unit').find(row => row.id === unitId)?.speed)
  const perTile = Number(config('global').find(row => row.id === 'MARCH_SECONDS_PER_TILE')?.value)
  assert.ok(speed > 0 && Number.isFinite(perTile) && perTile > 0, '行军时长夹具必须来自既有兵种与配置')
  // 留16秒给运动阶段断言；只派生测试距离，不调整产品时钟或数值。
  const distance = Math.ceil(16 * speed / perTile)
  const strategic = new Set(config('world_target').map(row => `${row.x},${row.y}`))
  const target = [[distance, 0], [-distance, 0], [0, distance], [0, -distance]]
    .map(([dx, dy]) => ({ x: before.home.x + dx, y: before.home.y + dy }))
    .find(point => point.x >= 0 && point.y >= 0 && point.x < before.worldSize && point.y < before.worldSize
      && !strategic.has(`${point.x},${point.y}`))
  assert.ok(target, '需要界内且不涉及战略目标的驻扎坐标')
  return target
}

export async function prepareExileTroop({ api, ops, playerId, requestId }) {
  const hero = config('hero').find(row => row.id === 'hero_r_01')
  const items = config('item')
  const buildItem = items.find(row => row.id === 'item_speedup_build_1h')
  const trainItem = items.find(row => row.id === 'item_speedup_train_1h')
  assert.ok(hero?.name && buildItem?.name && trainItem?.name, '武将与加速道具必须来自现有配置')

  async function upgrade(configId, extra = {}) {
    const started = await api('POST', '/city/upgrade', { requestId: requestId(), configId, ...extra })
    const city = await api('GET', '/city/list')
    const row = city.buildings.find(building => building.id === started.buildingId)
    assert.ok(row, '升级回执对应的建筑必须能独立读回')
    if (row.status === 'UPGRADING' && row.remainingSeconds > 0) {
      const sped = await api('POST', '/city/speedUp', {
        requestId: requestId(), buildingId: row.id, source: 'ITEM', itemId: buildItem.id,
      })
      assert.equal(sped.finished, true, '一张建造令应完成本次低级建筑夹具')
    }
    await api('POST', '/city/collect', { requestId: requestId(), buildingId: row.id })
    const after = await api('GET', '/city/list')
    const built = after.buildings.find(building => building.id === started.buildingId)
    assert.equal(built?.level, started.level, '升级后的建筑等级必须独立读回')
    assert.equal(built?.status, 'IDLE', '建筑应已完成本次升级')
    return after
  }

  await ops({
    requestId: requestId(), playerId, title: '迁城在外部队验收夹具', text: '仅武将和加速道具，不发兵、不改档', actor: 'verify-world-exile',
    rewards: [{ type: 'HERO', id: hero.id, count: 1, name: hero.name },
      { type: 'ITEM', id: buildItem.id, count: 3, name: buildItem.name },
      { type: 'ITEM', id: trainItem.id, count: 1, name: trainItem.name }],
  })
  await api('POST', '/mail/claimAll', { requestId: requestId() })
  const lineup = await api('POST', '/hero/lineup', { requestId: requestId(), presetIndex: 0, main: hero.id, sub1: null, sub2: null })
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
  const emptyArmy = await api('GET', '/army/list')
  assert.ok(emptyArmy.units.every(unit => unit.count === 0 && unit.training === 0), '夹具没有补兵或已有训练')
  const unit = emptyArmy.units.find(row => row.unitId === 'unit_infantry_t1')
  assert.equal(unit?.unlocked, true, '兵营建成应解锁 T1 步兵')
  await api('POST', '/army/train', { requestId: requestId(), unitId: unit.unitId, count: 1 })
  const sped = await api('POST', '/army/speedUp', { requestId: requestId(), unitId: unit.unitId, itemId: trainItem.id })
  assert.equal(sped.remainingSeconds, 0, '一张训练令应完成一兵的真实训练')
  const trained = await api('GET', '/army/list')
  assert.equal(trained.units.find(row => row.unitId === unit.unitId)?.count, 1, '独立读回真实训练产出的一兵')
  return { unit, trained }
}
