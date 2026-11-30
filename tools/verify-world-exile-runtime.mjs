#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const POLL_MS = 1000
const PREP_WAIT_MS = 180000
const RETURN_WAIT_MS = 90000
const VIEWPORT_WAIT_MS = 30000
const REQUEST_TIMEOUT_MS = 15000

class ProbeFailure extends Error {}
class PrerequisiteFailure extends Error {}

let failures = 0
function pass(label) {
  console.log(`PASS  ${label}`)
}
function check(label, ok, detail = '') {
  if (ok) {
    pass(label)
    return
  }
  failures += 1
  const message = detail ? `${label}：${detail}` : label
  console.log(`FAIL  ${message}`)
  throw new ProbeFailure(message)
}
function prerequisite(message) {
  throw new PrerequisiteFailure(message)
}
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
function requestId() {
  return randomUUID()
}

function loadJson(relativePath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'))
  } catch (error) {
    prerequisite(`读取契约配置失败 ${relativePath}：${error.message}`)
  }
}
function configRow(table, id) {
  const row = table?.rows?.find(item => item.id === id)
  if (!row) prerequisite(`契约配置缺少 ${id}`)
  return row
}
function positiveInteger(value, label) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) prerequisite(`契约配置 ${label} 无效`)
  return number
}

let backend
let opsToken
let negativeControl
let exilePeaceSeconds
let exileCooldownSeconds
let worldSize
let chunkSize
let viewportChunkCount
let hero
let building
let unit
let strategicCoords
let setupFailure = null
try {
  const rawBackend = process.env.BACKEND_ORIGIN
  opsToken = process.env.WORLD_EXILE_OPS_TOKEN
  negativeControl = process.env.WORLD_EXILE_NEGCTL || ''
  if (!rawBackend || !String(rawBackend).trim()) prerequisite('必须设置 BACKEND_ORIGIN')
  if (!opsToken || !String(opsToken).trim()) prerequisite('必须设置 WORLD_EXILE_OPS_TOKEN')
  if (!['', 'skip-exile'].includes(negativeControl)) prerequisite('WORLD_EXILE_NEGCTL 仅支持 skip-exile')
  try {
    const parsed = new URL(rawBackend)
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase())
    if (!loopback || parsed.protocol !== 'http:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      prerequisite('BACKEND_ORIGIN 必须是纯 HTTP loopback origin')
    }
    backend = parsed.origin
  } catch (error) {
    if (error instanceof PrerequisiteFailure) throw error
    prerequisite('BACKEND_ORIGIN 不是有效 URL')
  }

  const globalConfig = loadJson('contract/config/global.json')
  const globalValue = id => configRow(globalConfig, id).value
  exilePeaceSeconds = positiveInteger(globalValue('EXILE_PEACE_SECONDS'), 'EXILE_PEACE_SECONDS')
  exileCooldownSeconds = positiveInteger(globalValue('EXILE_COOLDOWN_SECONDS'), 'EXILE_COOLDOWN_SECONDS')
  worldSize = positiveInteger(globalValue('WORLD_SIZE'), 'WORLD_SIZE')
  chunkSize = positiveInteger(globalValue('WORLD_CHUNK_SIZE'), 'WORLD_CHUNK_SIZE')
  viewportChunkCount = positiveInteger(globalValue('VIEWPORT_CHUNK_COUNT'), 'VIEWPORT_CHUNK_COUNT')
  hero = configRow(loadJson('contract/config/hero.json'), 'hero_ssr_01')
  building = configRow(loadJson('contract/config/building.json'), 'barracks')
  unit = configRow(loadJson('contract/config/unit.json'), 'unit_infantry_t1')
  const targetsConfig = loadJson('contract/config/world_target.json')
  strategicCoords = new Set((targetsConfig.rows || []).map(row => `${row.x},${row.y}`))
  if (!hero.name || Number(building.requireMainLevel) < 1 || !Number(unit.speed) || Number(unit.trainTimeSec) <= 0) {
    prerequisite('流亡备兵所需的既有武将、兵营或兵种配置不完整')
  }
} catch (error) {
  setupFailure = error
}

async function call(method, route, body, playerId, ops = false) {
  let response
  try {
    response = await fetch(backend + route, {
      method,
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        ...(playerId && !ops ? { 'X-Player-Id': playerId } : {}),
        ...(ops ? { 'X-Ops-Token': opsToken } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    prerequisite(`后端请求不可达 ${method} ${route}：${error.message}`)
  }
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { http: response.status, json, text }
}
function requireHttp(reply, status, label) {
  check(`${label} HTTP ${status}`, reply.http === status, `实际 HTTP ${reply.http}`)
}
async function ok(method, route, body, playerId, label = `${method} ${route}`, ops = false) {
  const reply = await call(method, route, body, playerId, ops)
  requireHttp(reply, 200, label)
  check(`${label} 业务码 0`, reply.json?.code === 0, `实际业务码 ${reply.json?.code ?? '无 JSON'}`)
  check(`${label} 响应数据存在`, reply.json?.data !== null && reply.json?.data !== undefined)
  return reply.json.data
}
async function expectCode(method, route, body, playerId, code, label) {
  const reply = await call(method, route, body, playerId)
  requireHttp(reply, 200, label)
  check(`${label} 业务码 ${code}`, reply.json?.code === code, `实际业务码 ${reply.json?.code ?? '无 JSON'}`)
  return reply
}
function isCoord(coord) {
  return !!coord && Number.isSafeInteger(coord.x) && Number.isSafeInteger(coord.y)
    && coord.x >= 0 && coord.y >= 0 && coord.x < worldSize && coord.y < worldSize
}
function exileSnapshot(data) {
  return {
    home: data.home,
    peaceUntil: data.peaceUntil,
    nextExileAt: data.nextExileAt,
    marches: data.marches.map(march => ({
      marchId: march.marchId,
      units: [...(march.units || [])]
        .map(row => ({ unitId: row.unitId, count: Number(row.count) }))
        .sort((a, b) => a.unitId.localeCompare(b.unitId)),
    })).sort((a, b) => a.marchId.localeCompare(b.marchId)),
  }
}
async function marches(playerId, label) {
  const data = await ok('GET', '/world/marches', undefined, playerId, label)
  check(`${label} 行军与家字段有效`, Array.isArray(data.marches) && isCoord(data.home))
  check(`${label} 世界布局与本轮契约一致`, data.worldSize === worldSize
    && data.chunkSize === chunkSize && data.maxChunks === viewportChunkCount)
  check(`${label} 行军身份与兵种数量有效`, data.marches.every(march => typeof march.marchId === 'string'
    && march.marchId.length > 0 && Array.isArray(march.units) && march.units.length > 0
    && march.units.every(row => typeof row.unitId === 'string' && row.unitId.length > 0
      && Number.isSafeInteger(row.count) && row.count > 0)))
  return data
}
async function createPlayer(nickName, existingIds) {
  const deviceId = `world-exile-${randomUUID()}`
  const data = await ok('POST', '/player/init', {
    requestId: requestId(), deviceId, nickName, clientTime: Date.now(), wxCode: '',
  }, null, `新建玩家 ${nickName}`)
  check(`${nickName} 来自本轮唯一设备`, typeof data.playerId === 'string' && data.playerId.length > 0
    && !existingIds.has(data.playerId))
  existingIds.add(data.playerId)
  return data
}
function checkExileTiming(data, label) {
  check(`${label} 坐标是界内整数`, isCoord(data.coord))
  check(`${label} 服务端时刻有效`, Number.isSafeInteger(data.serverNow))
  check(`${label} 免战到期按契约计算`, data.peaceUntil === data.serverNow + exilePeaceSeconds * 1000)
  check(`${label} 冷却到期按契约计算`, data.nextExileAt === data.serverNow + exileCooldownSeconds * 1000)
}
async function assertStableAfterExile(playerId, expected, label) {
  const latest = await marches(playerId, `${label}复读 marches`)
  check(`${label} home/peaceUntil/nextExileAt/行军身份与兵种不变`,
    isDeepStrictEqual(exileSnapshot(latest), expected))
  return latest
}
async function cityList(playerId, label) {
  const data = await ok('GET', '/city/list', undefined, playerId, label)
  check(`${label} 建筑列表有效`, Array.isArray(data.buildings) && Number.isInteger(data.gridSize) && data.gridSize > 0)
  return data
}
async function armyList(playerId, label) {
  const data = await ok('GET', '/army/list', undefined, playerId, label)
  check(`${label} 兵种列表有效`, Array.isArray(data.units) && data.units.every(row => typeof row.unitId === 'string'
    && Number.isSafeInteger(row.count) && row.count >= 0))
  return data
}
function armyCounts(data) {
  return data.units.map(row => ({ unitId: row.unitId, count: row.count }))
    .sort((a, b) => a.unitId.localeCompare(b.unitId))
}
function unitRow(data, unitId, label) {
  const row = data.units.find(item => item.unitId === unitId)
  check(`${label} 包含目标兵种`, !!row)
  return row
}
async function waitFor(label, read, accepts, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() <= deadline) {
    last = await read()
    if (accepts(last)) {
      pass(label)
      return last
    }
    const remaining = deadline - Date.now()
    if (remaining > 0) await sleep(Math.min(POLL_MS, remaining))
  }
  check(label, false, `固定等待截止，最后读数 ${JSON.stringify(last).slice(0, 240)}`)
}

async function viewport(playerId, center, label) {
  const versions = new Map()
  const chunks = new Map()
  const explored = new Set()
  const deadline = Date.now() + VIEWPORT_WAIT_MS
  const maxPages = Math.max(1, viewportChunkCount * 4)
  let pages = 0
  let stale = []
  while (Date.now() <= deadline && pages < maxPages) {
    pages += 1
    const data = await ok('POST', '/world/viewport', {
      centerX: center.x,
      centerY: center.y,
      zoom: 0,
      chunkVersions: [...versions.entries()].map(([key, version]) => ({ key, version })),
    }, playerId, `${label} viewport 第${pages}页`)
    check(`${label} viewport 返回块结构`, Array.isArray(data.chunks) && Array.isArray(data.staleChunks)
      && Array.isArray(data.exploredChunks))
    for (const key of data.exploredChunks) explored.add(key)
    stale = [...data.staleChunks]
    for (const chunk of data.chunks) {
      check(`${label} 块版本与实体完整标记有效`, typeof chunk.key === 'string'
        && Number.isSafeInteger(chunk.version) && chunk.version >= 0 && Array.isArray(chunk.entities)
        && typeof chunk.truncated === 'boolean')
      if (chunk.truncated === true) {
        versions.delete(chunk.key)
        chunks.delete(chunk.key)
        if (!stale.includes(chunk.key)) stale.push(chunk.key)
      } else {
        versions.set(chunk.key, chunk.version)
        chunks.set(chunk.key, chunk)
      }
    }
    for (const key of stale) {
      versions.delete(key)
      chunks.delete(key)
    }
    if (stale.length === 0) return { versions, chunks, explored }
  }
  check(`${label} stale 块均通过版本续取`, false, `等待或分页截止仍 stale=${stale.join(',')}`)
}
function homeChunkKey(coord) {
  return `${Math.floor(coord.x / chunkSize)}:${Math.floor(coord.y / chunkSize)}`
}
async function assertViewportHome(playerId, coord, label) {
  check(`${label} 新家不占据战略格`, !strategicCoords.has(`${coord.x},${coord.y}`))
  const map = await viewport(playerId, coord, label)
  const key = homeChunkKey(coord)
  check(`${label} 新家块已探索`, map.explored.has(key))
  const chunk = map.chunks.get(key)
  check(`${label} 新家块有完整视野数据`, !!chunk && chunk.truncated !== true)
  const city = (chunk.entities || []).find(entity => entity.type === 'CITY' && entity.id === playerId)
  check(`${label} viewport CITY 与回执坐标一致`, !!city && city.x === coord.x && city.y === coord.y)
  return map
}
function selectEmptyTile(map, home) {
  const occupied = new Set()
  for (const key of map.explored) {
    const chunk = map.chunks.get(key)
    if (!chunk || chunk.truncated === true) continue
    for (const entity of chunk.entities || []) occupied.add(`${entity.x},${entity.y}`)
  }
  const candidates = []
  for (const key of map.explored) {
    const chunk = map.chunks.get(key)
    if (!chunk || chunk.truncated !== false || !Array.isArray(chunk.entities)) continue
    const [chunkX, chunkY] = key.split(':').map(Number)
    if (!Number.isInteger(chunkX) || !Number.isInteger(chunkY)) continue
    const minX = Math.max(0, chunkX * chunkSize)
    const minY = Math.max(0, chunkY * chunkSize)
    const maxX = Math.min(worldSize, (chunkX + 1) * chunkSize)
    const maxY = Math.min(worldSize, (chunkY + 1) * chunkSize)
    for (let y = minY; y < maxY; y += 1) {
      for (let x = minX; x < maxX; x += 1) {
        const key = `${x},${y}`
        if ((x === home.x && y === home.y) || occupied.has(key) || strategicCoords.has(key)) continue
        candidates.push({ x, y, distance: Math.abs(x - home.x) + Math.abs(y - home.y) })
      }
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x)
  return candidates[0] || null
}

async function main() {
  console.log(`=== 流亡迁城 HTTP 真链路：${backend} ===`)
  const missing = await call('GET', `/__world_exile_probe_missing_${randomUUID()}`)
  check('不存在路径 HTTP 404 对照', missing.http === 404, `实际 HTTP ${missing.http}`)

  const playerIds = new Set()
  const a = await createPlayer('流亡迁城探针A', playerIds)
  const aInitial = await marches(a.playerId, 'A 初始状态')
  check('A 初始无行军', aInitial.marches.length === 0)
  check('A 初始无流亡冷却', aInitial.nextExileAt === null)
  check('A 初始无免战', aInitial.peaceUntil === null)

  const request = { requestId: requestId() }
  let aExile = null
  if (negativeControl === 'skip-exile') {
    console.log('NEGCTL WORLD_EXILE_NEGCTL=skip-exile：跳过 A 的迁城请求，仍保留成功判据')
  } else {
    aExile = await ok('POST', '/world/exile', request, a.playerId, 'A 首次流亡')
  }
  const aAfter = await marches(a.playerId, 'A 首次流亡后的真实状态')
  check('A 首次流亡后存在契约冷却与免战', Number.isSafeInteger(aAfter.nextExileAt)
    && aAfter.nextExileAt > aAfter.serverNow
    && Number.isSafeInteger(aAfter.peaceUntil) && aAfter.peaceUntil > aAfter.serverNow,
  `nextExileAt=${aAfter.nextExileAt}，peaceUntil=${aAfter.peaceUntil}`)
  checkExileTiming(aExile, 'A 首次流亡')
  const aExpected = {
    home: aExile.coord,
    peaceUntil: aExile.peaceUntil,
    nextExileAt: aExile.nextExileAt,
    marches: [],
  }
  await assertStableAfterExile(a.playerId, aExpected, 'A 首次流亡')
  await assertViewportHome(a.playerId, aExile.coord, 'A 迁城后')

  await expectCode('POST', '/world/exile', request, a.playerId, 1002, 'A 相同 requestId 重放')
  await assertStableAfterExile(a.playerId, aExpected, 'A 幂等拒绝后')
  await expectCode('POST', '/world/exile', { requestId: requestId() }, a.playerId, 6011, 'A 新 requestId 冷却拒绝')
  await assertStableAfterExile(a.playerId, aExpected, 'A 冷却拒绝后')

  const b = await createPlayer('流亡迁城探针B', playerIds)
  if (!Number.isInteger(b.cityLevel) || b.cityLevel < 3) prerequisite('B 主城等级不足 3，当前新号不具备真实兵营前提')
  const bInitial = await marches(b.playerId, 'B 初始状态')
  check('B 流亡前无行军', bInitial.marches.length === 0)
  check('B 流亡前未迁城且免战状态空', bInitial.nextExileAt === null && bInitial.peaceUntil === null)

  const cityBefore = await cityList(b.playerId, 'B 初始城内列表')
  const mainCity = cityBefore.buildings.find(row => row.configId === 'main_city')
  if (!mainCity || Number(mainCity.level) < 3) prerequisite('B 城内主城等级低于 3')
  const occupied = new Set(cityBefore.buildings
    .filter(row => Number.isInteger(row.gridX) && Number.isInteger(row.gridY))
    .map(row => `${row.gridX},${row.gridY}`))
  const center = Math.floor(cityBefore.gridSize / 2)
  const buildCells = []
  for (let y = 0; y < cityBefore.gridSize; y += 1) {
    for (let x = 0; x < cityBefore.gridSize; x += 1) {
      if (!occupied.has(`${x},${y}`)) buildCells.push({ x, y, distance: Math.abs(x - center) + Math.abs(y - center) })
    }
  }
  buildCells.sort((x, y) => x.distance - y.distance || x.y - y.y || x.x - y.x)
  if (buildCells.length === 0) prerequisite('B 城内没有可用兵营格子')
  const place = await call('POST', '/city/upgrade', {
    requestId: requestId(), configId: building.id, gridX: buildCells[0].x, gridY: buildCells[0].y,
  }, b.playerId)
  requireHttp(place, 200, 'B 放置兵营')
  if (place.json?.code === 3000 || place.json?.code === 3006 || place.json?.code === 3007 || place.json?.code === 4000) {
    prerequisite(`B 兵营放置前提不足，业务码 ${place.json.code}`)
  }
  check('B 真实放置兵营成功', place.json?.code === 0 && typeof place.json?.data?.buildingId === 'string',
    `实际业务码 ${place.json?.code ?? '无 JSON'}`)

  const unlocked = await waitFor('B 兵营建成并解锁重步兵 T1', async () => {
    const data = await armyList(b.playerId, 'B 等待兵营的 army/list')
    const row = unitRow(data, unit.id, 'B 等待兵营')
    return { data, row }
  }, value => value.row.unlocked === true, PREP_WAIT_MS)
  const cityAfterBuild = await cityList(b.playerId, 'B 兵营完成后的城内列表')
  check('B 城内真实兵营已建成', cityAfterBuild.buildings.some(row => row.configId === building.id && Number(row.level) >= 1))
  if (unlocked.row.unlocked !== true) check('B 兵种解锁', false)

  const ops = await call('POST', '/ops/mail/send', {
    requestId: requestId(), playerId: b.playerId, title: '流亡迁城探针武将',
    text: '仅本轮新建验收账号使用的既有武将输入', actor: 'verify-world-exile-runtime',
    rewards: [{ type: 'HERO', id: hero.id, count: 1, name: hero.name }],
  }, null, true)
  requireHttp(ops, 200, 'B 运维邮件发放既有武将')
  if (ops.json?.code === 1009) prerequisite('B 运维邮件凭据未获服务端授权')
  check('B 运维邮件发放既有武将成功', ops.json?.code === 0, `实际业务码 ${ops.json?.code ?? '无 JSON'}`)
  await ok('POST', '/mail/claimAll', { requestId: requestId() }, b.playerId, 'B 领取武将邮件')
  const heroes = await ok('GET', '/hero/list', undefined, b.playerId, 'B 领取后的武将列表')
  check('B 武将读口返回有效列表', Array.isArray(heroes.heroes))
  check('B 邮件领取后确有发放的既有武将', heroes.heroes.some(row => row.heroId === hero.id))
  const lineup = await ok('POST', '/hero/lineup', {
    requestId: requestId(), presetIndex: 0, main: hero.id, sub1: null, sub2: null,
  }, b.playerId, 'B 上阵主将')
  check('B 上阵回执是 preset0 的既有主将', lineup.lineup?.presetIndex === 0 && lineup.lineup?.main === hero.id)
  if (!Number.isSafeInteger(lineup.troopCap) || lineup.troopCap < 1) prerequisite('B 上阵后的带兵上限不足 1，不能真实备兵')

  const armyBeforeTrain = await armyList(b.playerId, 'B 训练前 army/list')
  const unitBeforeTrain = unitRow(armyBeforeTrain, unit.id, 'B 训练前')
  const trainedBefore = Number(unitBeforeTrain.count)
  check('B 训练前兵力读数为非负整数', Number.isSafeInteger(trainedBefore) && trainedBefore >= 0)
  const train = await call('POST', '/army/train', {
    requestId: requestId(), unitId: unit.id, count: 1,
  }, b.playerId)
  requireHttp(train, 200, 'B 真实训练重步兵 T1')
  if (train.json?.code === 3006 || train.json?.code === 4000) prerequisite('B 训练资源不足，无法建立真实备兵前提')
  check('B 真实训练 1 名重步兵 T1 已受理', train.json?.code === 0
    && train.json?.data?.unitId === unit.id && Number(train.json?.data?.count) === 1,
  `实际业务码 ${train.json?.code ?? '无 JSON'}`)
  await waitFor('B 真实训练完成且至少有 1 名重步兵 T1', async () => {
    const data = await armyList(b.playerId, 'B 等待训练完成的 army/list')
    return unitRow(data, unit.id, 'B 等待训练完成')
  }, row => Number.isSafeInteger(Number(row.count)) && Number(row.count) >= trainedBefore + 1, PREP_WAIT_MS)
  const armyBeforeMarch = await armyList(b.playerId, 'B 出征前 army/list')
  const fullArmyBefore = armyCounts(armyBeforeMarch)
  const availableBeforeMarch = Number(unitRow(armyBeforeMarch, unit.id, 'B 出征前').count)
  check('B 出征前目标兵种至少有 1 名', Number.isSafeInteger(availableBeforeMarch) && availableBeforeMarch >= 1)
  const fullArmyAway = fullArmyBefore.map(row => ({ ...row, count: row.count - (row.unitId === unit.id ? 1 : 0) }))

  const mapBeforeMarch = await viewport(b.playerId, bInitial.home, 'B 备兵后地图')
  const homeKey = homeChunkKey(bInitial.home)
  check('B 出征地图家门块已探索', mapBeforeMarch.explored.has(homeKey))
  const target = selectEmptyTile(mapBeforeMarch, bInitial.home)
  if (!target) prerequisite('B 已探索完整视野中没有可用普通空地')
  const marchData = await ok('POST', '/world/march', {
    requestId: requestId(), toX: target.x, toY: target.y,
    units: [{ unitId: unit.id, count: 1 }], heroes: [], action: 'STATION',
  }, b.playerId, 'B 驻扎出征')
  const march = marchData.march
  check('B 驻扎回执是空地、1 兵、无武将', !!march && march.action === 'STATION'
    && march.targetType === 'EMPTY' && march.to?.x === target.x && march.to?.y === target.y
    && Array.isArray(march.heroes) && march.heroes.length === 0
    && march.units?.length === 1 && march.units[0].unitId === unit.id && Number(march.units[0].count) === 1)
  const armyAfterMarch = await armyList(b.playerId, 'B 驻扎后 army/list')
  check('B 驻扎出征真实扣除 1 兵且其余兵种不变', isDeepStrictEqual(armyCounts(armyAfterMarch), fullArmyAway))
  const stationed = await waitFor('B 驻扎行军真实到达', async () => {
    const data = await marches(b.playerId, 'B 等待驻扎的 marches')
    return data.marches.find(row => row.marchId === march.marchId) || null
  }, row => !!row && row.status === 'STATIONED' && row.action === 'STATION'
    && row.units?.length === 1 && row.units[0].unitId === unit.id && Number(row.units[0].count) === 1,
  RETURN_WAIT_MS)
  await sleep(POLL_MS)
  const held = await marches(b.playerId, 'B 驻扎保持观察')
  check('B 驻扎队伍未自动返城', held.marches.some(row => row.marchId === stationed.marchId && row.status === 'STATIONED'))
  check('B 驻扎前后家坐标不变且仍无流亡冷却', isDeepStrictEqual(held.home, bInitial.home)
    && held.peaceUntil === bInitial.peaceUntil && held.nextExileAt === null)
  const awayState = exileSnapshot(held)
  const exileRequest = { requestId: requestId() }
  await expectCode('POST', '/world/exile', exileRequest, b.playerId, 6012, 'B 有驻扎队伍时拒绝流亡')
  await assertStableAfterExile(b.playerId, awayState, 'B 在外队伍拒绝后')
  const rejectedArmy = await armyList(b.playerId, 'B 流亡拒绝后的 army/list')
  check('B 流亡拒绝后城内各兵种数量不变', isDeepStrictEqual(armyCounts(rejectedArmy), fullArmyAway))

  await ok('POST', '/world/recall', { requestId: requestId(), marchId: stationed.marchId },
    b.playerId, 'B 召回驻扎队伍')
  const returned = await waitFor('B 召回完成、行军清空且兵力归还', async () => {
    const state = await marches(b.playerId, 'B 等待召回的 marches')
    const army = await armyList(b.playerId, 'B 等待召回的 army/list')
    return { state, counts: armyCounts(army) }
  }, value => value.state.marches.length === 0 && isDeepStrictEqual(value.counts, fullArmyBefore), RETURN_WAIT_MS)
  check('B 召回后行军为空', returned.state.marches.length === 0)
  check('B 召回后各兵种完整归还', isDeepStrictEqual(returned.counts, fullArmyBefore))

  const bExile = await ok('POST', '/world/exile', exileRequest, b.playerId, 'B 复用失败 requestId 流亡成功')
  checkExileTiming(bExile, 'B 流亡成功')
  const bExpected = {
    home: bExile.coord,
    peaceUntil: bExile.peaceUntil,
    nextExileAt: bExile.nextExileAt,
    marches: [],
  }
  await assertStableAfterExile(b.playerId, bExpected, 'B 流亡成功')
  await assertViewportHome(b.playerId, bExile.coord, 'B 迁城后')

  console.log(`=== 流亡 HTTP 探针：${failures === 0 ? '全部判据通过' : `${failures} 项失败`} ===`)
  console.log('范围：仅 HTTP 契约与真实服务链路；不覆盖原生 UI 或服务重启持久化。')
}

if (setupFailure) {
  console.log(`=== 前提不足（不是功能红）：${setupFailure.message} ===`)
  process.exitCode = 2
} else {
  main().then(() => {
    process.exitCode = failures === 0 ? 0 : 1
  }).catch(error => {
    if (error instanceof PrerequisiteFailure) {
      console.log(`=== 前提不足（不是功能红）：${error.message} ===`)
      process.exitCode = 2
    } else {
      if (!(error instanceof ProbeFailure)) {
        failures += 1
        console.log(`FAIL  探针异常：${error?.message || error}`)
      }
      console.log(`=== 流亡 HTTP 探针：${failures} 项失败 ===`)
      console.log('范围：仅 HTTP 契约与真实服务链路；不覆盖原生 UI 或服务重启持久化。')
      process.exitCode = 1
    }
  })
}
