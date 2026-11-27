#!/usr/bin/env node
/**
 * 纯 HTTP：新合成账号迁城，读回落点、免战和冷却，并核对拒绝不改状态。
 * BACKEND_ORIGIN 必须显式指向本次自有的本地 dev 内存后端，配置与当前仓库一致；无默认地址。
 * EXILE_NEGCTL=skip-move 跳过合法写请求，其余走同一落点读回断言，预期退出 1。
 * 此处不构造在外部队；6012 的真实 HTTP 夹具另见 verify-world-exile-away-runtime.mjs。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const EXILE_PATH = '/world/exile'
const OMIT_MOVE = process.env.EXILE_NEGCTL ?? ''
const origin = parseOrigin(process.env.BACKEND_ORIGIN)
if (!origin || !['', 'skip-move'].includes(OMIT_MOVE)) {
  console.error('PREREQ：指定自有 dev 内存后端的本地 HTTP 地址和端口；EXILE_NEGCTL 只能为空或 skip-move。')
  process.exit(2)
}

function parseOrigin(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && url.port && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password) {
      return url.origin
    }
  } catch { /* 无有效 URL */ }
  return null
}

async function call(method, route, body, playerId) {
  const headers = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (playerId) headers['X-Player-Id'] = playerId
  const response = await fetch(origin + route, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000), redirect: 'error',
  })
  assert.equal(response.status, 200, `${method} ${route} 的 HTTP 状态`)
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i, `${method} ${route} 必须返回 JSON`)
  return response.json()
}

function accept(result, label) {
  assert.equal(result.code, 0, label)
  assert.ok(result.data && typeof result.data === 'object', `${label}：业务回包不能为空`)
  return result.data
}

function reject(result, code, why) {
  assert.equal(result.code, code, why)
  assert.equal(result.data, null, `${why}：拒绝不能带成功回执`)
}

function state({ home, peaceUntil, nextExileAt, marches }) {
  return { home, peaceUntil, nextExileAt, marches }
}

function inBounds(coord, size) {
  return ['x', 'y'].every(key => Number.isInteger(coord?.[key]) && coord[key] >= 0 && coord[key] < size)
}

function configuredMillis(rows, id) {
  const seconds = rows.find(row => row.id === id)?.value
  assert.ok(Number.isSafeInteger(seconds) && seconds > 0, `配置表缺少有效的 ${id}`)
  return seconds * 1000
}

async function main() {
  console.log(`后端 ${origin}；${OMIT_MOVE ? '负控：省略合法迁城请求' : '正常运行'}`)
  const { rows } = JSON.parse(readFileSync(new URL('../contract/config/global.json', import.meta.url), 'utf8'))
  const peaceMs = configuredMillis(rows, 'EXILE_PEACE_SECONDS')
  const cooldownMs = configuredMillis(rows, 'EXILE_COOLDOWN_SECONDS')
  const uid = randomUUID()
  const { playerId, cityLevel } = accept(await call('POST', '/player/init', {
    requestId: `exile-init-${uid}`, deviceId: `exile-dev-${uid}`, nickName: `EX${uid.slice(0, 8)}`,
    clientTime: Date.now(), wxCode: '',
  }), '创建合成账号')
  assert.ok(typeof playerId === 'string' && playerId.length > 0, '建号回执缺少玩家 ID')
  if (cityLevel !== 1) {
    console.error(`PREREQ：需要普通 dev 新号等级 1，实际 ${cityLevel}；请清除 IRONOATH_DEV_* 提速变量。`)
    process.exitCode = 2
    return
  }
  const readWorld = async () => accept(await call('GET', '/world/marches', undefined, playerId), '读回行军与家坐标')
  const exile = body => call('POST', EXILE_PATH, body, playerId)
  const before = await readWorld()
  assert.ok(Number.isInteger(before.worldSize) && before.worldSize > 0, '世界边长未下发')
  assert.ok(inBounds(before.home, before.worldSize), '新号未取得有效家坐标')
  assert.deepEqual(before.marches, [], '合成账号应没有在外部队')
  assert.equal(before.peaceUntil, null, '合成账号不应已有免战')
  assert.equal(before.nextExileAt, null, '合成账号不应已有迁城冷却')

  reject(await exile({}), 1003, '缺 requestId 必须被拒')
  assert.deepEqual(state(await readWorld()), state(before), '缺幂等键被拒后不改坐标、免战、冷却或行军')
  console.log('PASS 新号前置和缺幂等键拒绝（1003）')

  const requestId = `exile-move-${uid}`
  if (OMIT_MOVE) console.log('NEGCTL skip-move：省略合法迁城，其余断言不变')
  const moved = OMIT_MOVE ? null : accept(await exile({ requestId }), '用合法幂等键迁城')
  const after = await readWorld()
  assert.notDeepEqual(after.home, before.home, '迁城后读回的主城坐标必须改变')
  assert.ok(inBounds(after.home, before.worldSize), '新落点必须落在世界边界内')
  assert.deepEqual(after.home, moved?.coord, '独立读回的坐标必须等于迁城回执')
  assert.ok(Number.isSafeInteger(moved.serverNow) && moved.serverNow >= before.serverNow, '迁城回执应使用服务端时间')
  assert.equal(moved.peaceUntil - moved.serverNow, peaceMs, '免战时长必须与配置一致')
  assert.equal(moved.nextExileAt - moved.serverNow, cooldownMs, '冷却时长必须与配置一致')
  assert.equal(after.peaceUntil, moved.peaceUntil, '独立读回免战到期时刻')
  assert.equal(after.nextExileAt, moved.nextExileAt, '独立读回冷却到期时刻')
  assert.deepEqual(after.marches, [], '迁城不应凭空创建行军')
  console.log(`PASS 迁城状态读回：免战 ${peaceMs / 1000}s、冷却 ${cooldownMs / 1000}s`)

  reject(await exile({ requestId }), 1002, '原 requestId 重放必须被拒')
  assert.deepEqual(state(await readWorld()), state(after), '幂等重放被拒后不改迁城状态')
  const cooldownRequestId = `exile-cooldown-${uid}`
  reject(await exile({ requestId: cooldownRequestId }), 6011, '换新 requestId 仍须遵守迁城冷却')
  assert.deepEqual(state(await readWorld()), state(after), '冷却拒绝后不改迁城状态')
  reject(await exile({ requestId: cooldownRequestId }), 6011, '冷却失败必须释放幂等键，同 key 重试仍应返回 6011')
  assert.deepEqual(state(await readWorld()), state(after), '同 key 冷却重试被拒后不改迁城状态')
  console.log('PASS 重放（1002）和同 key 冷却重试（6011 两次）拒绝，状态保持不变')
}

main().catch(error => {
  console.error(`FAIL 流亡迁城：${error.message}`)
  process.exitCode = 1
})
