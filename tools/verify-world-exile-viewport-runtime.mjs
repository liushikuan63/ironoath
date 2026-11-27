#!/usr/bin/env node
/**
 * HTTP：迁城后旧坐标解绑、旧块/新块失效、增量缓存及普通新号迷雾边界。
 * BACKEND_ORIGIN / EXILE_VIEW_OWNER / EXILE_VIEW_OUT 必填，仅本轮自有 loopback dev/memory 城1、1×。
 * skip-exile 仅省迁城；skip-versions 仅省最后一次缓存版本参数，同一业务断言应退出1。
 * 只建合成新号和发起一次迁城；不注兵、改档、改钟，不要求随机迁城跨chunk。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import path from 'node:path'

const mode = process.env.EXILE_VIEW_NEGCTL ?? ''
let origin
let owner
let out
try {
  const url = new URL(process.env.BACKEND_ORIGIN)
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash)
  origin = url.origin
  assert.ok(['', 'skip-exile', 'skip-versions'].includes(mode) && process.env.EXILE_VIEW_OUT)
  out = path.resolve(process.env.EXILE_VIEW_OUT)
  assert.ok(statSync(path.dirname(out)).isDirectory())
  owner = JSON.parse(readFileSync(process.env.EXILE_VIEW_OWNER, 'utf8').replace(/^\uFEFF/, ''))
  assert.equal(owner.origin, origin)
  assert.ok(/^exile-view-2547-/.test(owner.owner) && Number.isInteger(owner.pid) && owner.pid > 0)
  assert.ok(owner.profile === 'dev' && owner.storage === 'memory' && owner.cityLevel === 1 && owner.timeSpeed === 1)
  const age = Date.now() - Date.parse(owner.startedUtc)
  assert.ok(Number.isFinite(age) && age >= -5000 && age < 15 * 60_000)
} catch {
  console.error('PREREQ：需要显式loopback后端、新鲜自有dev/memory城1/1× owner、已存在的输出父目录及合法负控。')
  process.exit(2)
}
const rid = () => randomUUID()
let playerId
let stage = 'init'
const readout = { mode, origin, owner: owner.owner, accepted: false, requests: [], baselineViews: [],
  fogChecks: [], before: null, initial: null, cached: null, exile: null, after: null, failure: null }

async function call(method, route, body) {
  const response = await fetch(origin + route, {
    method, headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(playerId ? { 'X-Player-Id': playerId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000),
  })
  assert.equal(response.status, 200, `${method} ${route} HTTP200`)
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i, `${route} 必须返回JSON`)
  const result = await response.json()
  readout.requests.push({ method, route, body, status: response.status, code: result.code })
  assert.equal(result.code, 0, `${method} ${route}：${result.detail ?? result.msg ?? ''}`)
  assert.ok(result.data && typeof result.data === 'object', `${route} 缺成功回执`)
  return result.data
}
const chunkKey = (coord, size) => `${Math.floor(coord.x / size)}:${Math.floor(coord.y / size)}`
const versionsOf = view => view.chunks.map(({ key, version }) => ({ key, version }))
const ownCities = (entities, coord) => entities.filter(entity => entity.type === 'CITY' && entity.id === playerId
  && (coord === undefined || (entity.x === coord.x && entity.y === coord.y)))
function chunkOf(view, key, label) {
  const chunk = view.chunks.find(item => item.key === key)
  assert.ok(chunk, `${label} 必须下发块 ${key}`)
  return chunk
}
async function viewport(center, versions, label) {
  const view = await call('POST', '/world/viewport', { centerX: center.x, centerY: center.y, zoom: 0, chunkVersions: versions })
  assert.ok(Number.isSafeInteger(view.serverNow) && view.serverNow > 0, `${label} 服务端时钟`)
  for (const field of ['chunks', 'staleChunks', 'exploredChunks', 'fogChunks']) assert.ok(Array.isArray(view[field]), `${label} ${field}`)
  assert.deepEqual(view.staleChunks, [], `${label} 本夹具不能截断payload`)
  const wanted = [...view.exploredChunks, ...view.fogChunks]
  assert.equal(new Set(wanted).size, wanted.length, `${label} 探索/迷雾分类不重叠且无重复`)
  assert.equal(new Set(view.chunks.map(chunk => chunk.key)).size, view.chunks.length, `${label} 块不重复`)
  for (const chunk of view.chunks) {
    assert.ok(wanted.includes(chunk.key) && Number.isSafeInteger(chunk.version) && chunk.version >= 0, `${label} 合法块版本`)
    assert.ok(Array.isArray(chunk.entities), `${label} 实体数组必须存在`)
    assert.equal(chunk.truncated, false, `${label} 块数据完整`)
    // 暴虐城可突破迷雾；本轮新内存后端无战斗，普通合成账号及新孵化Bot均不属该例外。
    if (view.fogChunks.includes(chunk.key)) {
      assert.deepEqual(chunk.entities, [], `${label} 普通新号的未探索块不得泄露实体`)
      readout.fogChecks.push({ label, key: chunk.key, version: chunk.version, entities: 0 })
    }
  }
  // 已持有版本的迷雾块可以不重发，分类列表本身仍然保留。
  if (versions.length === 0) assert.equal(view.chunks.length, wanted.length, `${label} 首次全量块完整`)
  return view
}

try {
  const init = await call('POST', '/player/init', { requestId: rid(), deviceId: `exile-view-${rid()}`,
    nickName: '迁城地图可见性验收', clientTime: Date.now(), wxCode: '' })
  assert.equal(init.cityLevel, 1, '普通新号城1')
  playerId = init.playerId
  readout.playerId = playerId
  assert.ok(typeof playerId === 'string' && playerId.length > 0, '必须有合成玩家ID')
  const before = await call('GET', '/world/marches')
  readout.before = before
  assert.deepEqual(before.marches, [])
  assert.equal(before.nextExileAt, null)
  assert.equal(before.peaceUntil, null)
  const globals = JSON.parse(readFileSync(new URL('../contract/config/global.json', import.meta.url), 'utf8')).rows
  for (const [field, id] of [['worldSize', 'WORLD_SIZE'], ['chunkSize', 'WORLD_CHUNK_SIZE'], ['maxChunks', 'VIEWPORT_CHUNK_COUNT']]) {
    assert.ok(Number.isSafeInteger(before[field]) && before[field] > 0, `服务端 ${field}`)
    assert.equal(before[field], globals.find(row => row.id === id)?.value, `${field} 对应权威配置`)
  }
  const oldKey = chunkKey(before.home, before.chunkSize)
  await viewport(before.home, [], '新号首次视野')

  stage = 'baseline'
  // 落点无法提前指定。逐次最多一个小视口，仅缓存版本，给随机落点保留迁城前独立基线。
  const side = Math.sqrt(before.maxChunks)
  const span = Math.ceil(before.worldSize / before.chunkSize)
  assert.ok(Number.isInteger(side) && side % 2 === 1 && span >= side, '需要合法方形小视口夹具')
  const radius = Math.floor(side / 2)
  const baseline = new Map()
  const centers = []
  for (let y = 0; y < span; y += side) for (let x = 0; x < span; x += side) {
    // 服务端边缘视口保留右/下界外的空块键，也要为其缓存请求留下独立基线。
    centers.push({ x: Math.min(x + radius, span - 1) * before.chunkSize,
      y: Math.min(y + radius, span - 1) * before.chunkSize })
  }
  assert.ok(centers.length <= 64, '小视口版本采样限制64次，不自动扩大为压力测试')
  for (const center of centers) {
    const view = await viewport(center, [], `迁城前版本基线${readout.baselineViews.length + 1}`)
    readout.baselineViews.push({ center, view })
    for (const chunk of view.chunks) baseline.set(chunk.key, chunk.version)
  }
  for (let y = 0; y < span + radius; y++) for (let x = 0; x < span + radius; x++) {
    assert.ok(baseline.has(`${x}:${y}`), '候选落点与边缘视口每块必须有迁城前版本')
  }
  const initial = await viewport(before.home, [], '迁城前家视野')
  readout.initial = initial
  for (const chunk of initial.chunks) baseline.set(chunk.key, chunk.version)
  const oldInitial = chunkOf(initial, oldKey, '迁城前家视野')
  assert.ok(initial.exploredChunks.includes(oldKey), '原家块已探索')
  assert.equal(ownCities(oldInitial.entities, before.home).length, 1, '原坐标必须确有自己的城')
  readout.baselineVersions = [...baseline].map(([key, version]) => ({ key, version }))
  readout.cached = await viewport(before.home, versionsOf(initial), '迁城前同版本视野')
  assert.deepEqual(readout.cached.chunks, [], '客户端持有全部版本时不得重复下发chunk')
  assert.deepEqual(readout.cached.exploredChunks, initial.exploredChunks)
  assert.deepEqual(readout.cached.fogChunks, initial.fogChunks)
  console.log(`PASS ${centers.length}次小视口预读${span * span}块版本；同版本零重发且迷雾数据为空`)

  stage = 'relocation'
  if (mode === 'skip-exile') console.log('NEGCTL skip-exile：仅省略真实迁城，旧坐标解绑断言不变')
  else readout.exile = await call('POST', '/world/exile', { requestId: rid() })
  const after = await call('GET', '/world/marches')
  readout.after = after
  const oldViewport = await viewport(before.home, [], '迁城后旧址全量视野')
  readout.oldViewport = oldViewport
  const oldAfter = chunkOf(oldViewport, oldKey, '迁城后旧址全量视野')
  assert.equal(ownCities(oldAfter.entities, before.home).length, 0, '迁城后旧坐标必须解绑自己的城')
  assert.notDeepEqual(after.home, before.home, '迁城后主城坐标必须改变')
  assert.deepEqual(after.home, readout.exile.coord, '迁城后独立读回与响应落点相同')
  const newKey = chunkKey(after.home, after.chunkSize)
  const newViewport = await viewport(after.home, [], '迁城后新址全量视野')
  readout.newViewport = newViewport
  const newAfter = chunkOf(newViewport, newKey, '迁城后新址全量视野')
  assert.ok(oldAfter.version > baseline.get(oldKey), '旧址块版本必须比迁城前递增')
  assert.ok(newAfter.version > baseline.get(newKey), '新址块版本必须比迁城前递增')
  assert.equal(ownCities(newAfter.entities, after.home).length, 1, '新坐标必须且只应下发自己的城')
  assert.equal(ownCities(newViewport.chunks.flatMap(chunk => chunk.entities)).length, 1, '新视野中自己的城无重复')
  assert.ok(newViewport.exploredChunks.includes(newKey), '迁城后新家块必须点亮')
  assert.ok(oldViewport.exploredChunks.includes(oldKey), '旧家探索状态保留')
  readout.versionChanges = { oldKey, newKey, sameChunk: oldKey === newKey,
    oldBefore: baseline.get(oldKey), oldAfter: oldAfter.version, newBefore: baseline.get(newKey), newAfter: newAfter.version }

  stage = 'delta'
  const oldDelta = await viewport(before.home, versionsOf(initial), '携旧版本请求旧家')
  readout.oldDelta = oldDelta
  assert.equal(chunkOf(oldDelta, oldKey, '旧家增量失效').version, oldAfter.version)
  assert.equal(ownCities(chunkOf(oldDelta, oldKey, '旧家增量失效').entities, before.home).length, 0)
  const newVersions = [...newViewport.exploredChunks, ...newViewport.fogChunks].map(key => ({ key, version: baseline.get(key) }))
  assert.ok(newVersions.every(row => Number.isSafeInteger(row.version)), '新视野每块都有迁城前基线')
  const newDelta = await viewport(after.home, newVersions, '携旧版本请求新家')
  readout.newDelta = newDelta
  assert.equal(chunkOf(newDelta, newKey, '新家增量失效').version, newAfter.version)
  assert.equal(ownCities(chunkOf(newDelta, newKey, '新家增量失效').entities, after.home).length, 1)
  console.log('PASS 旧坐标已解绑，新旧块版本均超过迁城前；携旧版本请求均重发正确实体，新家点亮/旧家探索保留')

  stage = 'cached-after'
  if (mode === 'skip-versions') console.log('NEGCTL skip-versions：仅省略最终缓存版本参数，零重发断言不变')
  const cachedAfter = await viewport(after.home, mode === 'skip-versions' ? [] : versionsOf(newViewport), '迁城后同版本视野')
  readout.cachedAfter = cachedAfter
  assert.deepEqual(cachedAfter.chunks, [], '客户端持有全部版本时不得重复下发chunk')
  assert.deepEqual(cachedAfter.exploredChunks, newViewport.exploredChunks)
  assert.deepEqual(cachedAfter.fogChunks, newViewport.fogChunks)
  assert.ok(readout.fogChecks.length > 0, '必须实际观察过未探索块')
  readout.accepted = true
  console.log('PASS 迁城后同版本再次零重发，普通账号未探索块实体边界保持')
} catch (error) {
  readout.failure = { stage, message: error.message, stack: error.stack }
  console.error(`FAIL 流亡地图可见性：${error.message}`)
  process.exitCode = 1
} finally {
  writeFileSync(out, JSON.stringify(readout, null, 2) + '\n')
  console.log(`READOUT ${out} accepted=${readout.accepted}`)
}
