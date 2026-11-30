import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const BACKEND = validateBackend(process.env.BACKEND_ORIGIN || '')
const NEGCTL = process.env.HERO_GROW_NEGCTL || ''
const OPS_TOKEN = process.env.HERO_GROW_OPS_TOKEN || 'art-verify-local'
const HERO = process.env.HERO_GROW_HERO || 'hero_ssr_01'
const EXP_ITEM = process.env.HERO_GROW_EXP_ITEM || 'item_hero_exp_l'
const AUX_EXP_ITEM = EXP_ITEM === 'item_hero_exp_m' ? 'item_hero_exp_s' : 'item_hero_exp_m'
const table = (name) => JSON.parse(readFileSync(new URL(`../contract/config/${name}.json`, import.meta.url), 'utf8')).rows
const heroCfg = table('hero').find((row) => row.id === HERO)
const STAR_COST = Number(table('hero_rarity').find((row) => row.id === heroCfg?.rarity)?.starUpFragment)
const STAR_MAX = Number(table('global').find((row) => row.id === 'HERO_STAR_MAX')?.value)
const FRAG_ITEM = process.env.HERO_GROW_FRAG_ITEM || `item_mat_hero_frag_${heroCfg?.rarity?.toLowerCase()}`

function validateBackend(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    return ''
  }
  const host = url.hostname.toLowerCase()
  const ipv4Parts = host.split('.').map(Number)
  const ipv4Loopback = ipv4Parts.length === 4 && ipv4Parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) && ipv4Parts[0] === 127
  const loopback = host === 'localhost' || host === '[::1]' || ipv4Loopback
  if (url.protocol !== 'http:' || !loopback || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return ''
  return url.origin
}

if (!BACKEND || !heroCfg || !Number.isInteger(STAR_COST) || STAR_COST <= 0 || !Number.isInteger(STAR_MAX) || STAR_MAX < 2 || !['', 'skip-levelup'].includes(NEGCTL)) {
  console.error('=== 前提不足：需要本机纯 HTTP origin 的 BACKEND_ORIGIN、有效武将配置与已知 HERO_GROW_NEGCTL；只允许自有 dev 后端 ===')
  process.exit(2)
}

let pass = 0
let fail = 0
function check(name, actual, expected) {
  if (isDeepStrictEqual(actual, expected)) {
    pass += 1
    console.log(`PASS  ${name}`)
  } else {
    fail += 1
    console.log(`FAIL  ${name}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}
const rid = (tag) => `hg-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

async function call(method, path, body, playerId, extra) {
  const res = await fetch(BACKEND + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(playerId ? { 'X-Player-Id': playerId } : {}), ...extra },
    redirect: 'error',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { http: res.status, json, text }
}

function prerequisite(label, response) {
  if (response.http !== 200 || response.json?.code !== 0) {
    console.error(`=== 前提不足：${label} ${response.http} ${response.text.slice(0, 180)} ===`)
    process.exit(2)
  }
}

async function newPlayer(tag) {
  const out = await call('POST', '/player/init', {
    requestId: rid('init'), deviceId: rid(`device-${tag}`), nickName: `hg${tag}`, clientTime: Date.now(), wxCode: '',
  })
  prerequisite('建号失败', out)
  if (!out.json.data?.playerId) throw new Error('建号成功但没有 playerId')
  return out.json.data.playerId
}

async function grant(playerId, rewards) {
  const sent = await call('POST', '/ops/mail/send', {
    requestId: rid('mail'), playerId, title: '武将养成验收材料', text: '自有 dev 验收',
    actor: 'tools/verify-hero-grow-runtime', rewards,
  }, undefined, { 'X-Ops-Token': OPS_TOKEN })
  prerequisite('发道具邮件失败', sent)
  prerequisite('领取材料失败', await call('POST', '/mail/claimAll', { requestId: rid('claim') }, playerId))
}

async function heroOf(playerId) {
  const out = await call('GET', '/hero/list', undefined, playerId)
  if (out.http !== 200 || out.json?.code !== 0) throw new Error(`武将读回失败：${out.text.slice(0, 180)}`)
  return out.json.data.heroes.find((hero) => hero.heroId === HERO) ?? null
}

async function bagOf(playerId) {
  const out = await call('GET', '/bag/list', undefined, playerId)
  if (out.http !== 200 || out.json?.code !== 0) throw new Error(`背包读回失败：${out.text.slice(0, 180)}`)
  return Object.fromEntries(out.json.data.items.map((item) => [item.itemId, Number(item.count)]))
}
const countOf = (bag, itemId) => bag[itemId] ?? 0

async function rejectedLevelUp(playerId, label, expItems, code) {
  const beforeHero = await heroOf(playerId)
  const beforeBag = await bagOf(playerId)
  const out = await call('POST', '/hero/levelUp', { requestId: rid('reject'), heroId: HERO, expItems }, playerId)
  check(`${label} HTTP 200`, out.http, 200)
  check(`${label} 精确业务码`, out.json?.code, code)
  check(`${label} 武将不变`, await heroOf(playerId), beforeHero)
  check(`${label} 整个背包不变`, await bagOf(playerId), beforeBag)
}

async function main() {
  console.log(`=== 武将养成：后端 ${BACKEND}，升星消耗 ${STAR_COST}，上限 ${STAR_MAX}${NEGCTL ? `，负控=${NEGCTL}` : ''} ===`)
  const a = await newPlayer('A')
  const b = await newPlayer('B')
  const heroReward = { type: 'HERO', id: HERO, count: 1, name: heroCfg.name }
  await grant(a, [heroReward, { type: 'ITEM', id: EXP_ITEM, count: 5 }])
  await grant(b, [heroReward])
  check('两个独立真号都拿到武将', Boolean(await heroOf(a)) && Boolean(await heroOf(b)) && a !== b, true)
  check('经验书初始到账五本', countOf(await bagOf(a), EXP_ITEM), 5)

  await rejectedLevelUp(a, '空经验书列表', [], 1001)
  await rejectedLevelUp(a, '非经验书', [{ itemId: FRAG_ITEM, count: 1 }], 4004)
  await rejectedLevelUp(a, '后项材料不足', [{ itemId: EXP_ITEM, count: 1 }, { itemId: AUX_EXP_ITEM, count: 1 }], 4003)
  await rejectedLevelUp(a, '后项类型错误', [{ itemId: EXP_ITEM, count: 1 }, { itemId: FRAG_ITEM, count: 1 }], 4004)
  for (const count of [0, -1]) {
    await rejectedLevelUp(a, `后项数量 ${count}`, [{ itemId: EXP_ITEM, count: 1 }, { itemId: AUX_EXP_ITEM, count }], 1001)
  }
  await rejectedLevelUp(a, '重复条目合计超额', [{ itemId: EXP_ITEM, count: 2 }, { itemId: EXP_ITEM, count: 4 }], 4003)

  const beforeHero = await heroOf(a)
  const beforeBag = await bagOf(a)
  const levelReq = { requestId: rid('level'), heroId: HERO, expItems: NEGCTL === 'skip-levelup' ? [] : [{ itemId: EXP_ITEM, count: 5 }] }
  const levelUp = await call('POST', '/hero/levelUp', levelReq, a)
  check('喂经验书 HTTP 200', levelUp.http, 200)
  check('喂经验书成功', levelUp.json?.code, 0)
  check('等级确实提高', Number(levelUp.json?.data?.hero?.level ?? 0) > Number(beforeHero?.level ?? 0), true)
  check('回执实耗五本', levelUp.json?.data?.consumed, [{ itemId: EXP_ITEM, count: 5 }])
  check('背包实扣五本', countOf(beforeBag, EXP_ITEM) - countOf(await bagOf(a), EXP_ITEM), 5)
  check('升级读回等于回执', await heroOf(a), levelUp.json?.data?.hero)
  const levelAfter = await heroOf(a)
  const bagAfter = await bagOf(a)
  check('升级成功请求重放拒绝', (await call('POST', '/hero/levelUp', levelReq, a)).json?.code, 1002)
  check('升级重放不再加经验', await heroOf(a), levelAfter)
  check('升级重放不再扣材', await bagOf(a), bagAfter)

  await grant(a, [{ type: 'ITEM', id: EXP_ITEM, count: 3 }, { type: 'ITEM', id: AUX_EXP_ITEM, count: 2 }])
  const mixedBefore = await bagOf(a)
  const mixedItems = [{ itemId: EXP_ITEM, count: 1 }, { itemId: AUX_EXP_ITEM, count: 1 }, { itemId: EXP_ITEM, count: 1 }]
  const mixed = await call('POST', '/hero/levelUp', { requestId: rid('mixed'), heroId: HERO, expItems: mixedItems }, a)
  check('多种与重复条目一起成功', mixed.json?.code, 0)
  check('多种材料回执逐项一致', mixed.json?.data?.consumed, mixedItems)
  const mixedAfter = await bagOf(a)
  check('主经验书按重复条目合计扣二本', countOf(mixedBefore, EXP_ITEM) - countOf(mixedAfter, EXP_ITEM), 2)
  check('副经验书实扣一本', countOf(mixedBefore, AUX_EXP_ITEM) - countOf(mixedAfter, AUX_EXP_ITEM), 1)
  check('多种经验书升级已落档', await heroOf(a), mixed.json?.data?.hero)

  const insufficientHero = await heroOf(b)
  const insufficient = await call('POST', '/hero/starUp', { requestId: rid('short-star'), heroId: HERO }, b)
  check('碎片不足精确拒绝', insufficient.json?.code, 4003)
  check('碎片不足不改武将', await heroOf(b), insufficientHero)
  await grant(a, [{ type: 'ITEM', id: FRAG_ITEM, count: STAR_COST * STAR_MAX }])
  for (let expectedStar = 2; expectedStar <= STAR_MAX; expectedStar += 1) {
    const before = await bagOf(a)
    const req = { requestId: rid('star'), heroId: HERO }
    const out = await call('POST', '/hero/starUp', req, a)
    check(`升到 ${expectedStar} 星成功`, out.json?.code, 0)
    check(`星级恰为 ${expectedStar}`, out.json?.data?.hero?.star, expectedStar)
    check(`第 ${expectedStar} 星实耗回执`, out.json?.data?.consumed, [{ itemId: FRAG_ITEM, count: STAR_COST }])
    const after = await bagOf(a)
    check(`第 ${expectedStar} 星背包实扣`, countOf(before, FRAG_ITEM) - countOf(after, FRAG_ITEM), STAR_COST)
    check(`第 ${expectedStar} 星落档`, await heroOf(a), out.json?.data?.hero)
    check(`第 ${expectedStar} 星重放拒绝`, (await call('POST', '/hero/starUp', req, a)).json?.code, 1002)
    check(`第 ${expectedStar} 星重放不扣材`, await bagOf(a), after)
  }
  const maxHero = await heroOf(a)
  const maxBag = await bagOf(a)
  check('满星时仍留有足量碎片', countOf(maxBag, FRAG_ITEM) >= STAR_COST, true)
  check('满星继续升精确拒绝', (await call('POST', '/hero/starUp', { requestId: rid('max-star'), heroId: HERO }, a)).json?.code, 4004)
  check('满星拒绝不吞碎片', await bagOf(a), maxBag)
  check('满星拒绝不改武将', await heroOf(a), maxHero)
  check('不存在路径负向对照', (await call('GET', '/__verify_hero_missing__', undefined, a)).http, 404)

  console.log(`\n=== 武将养成：${pass} 通过 / ${fail} 失败 ===`)
  process.exitCode = fail === 0 ? 0 : 1
}

main().catch((error) => {
  console.error(`=== 武将养成执行中断：${error.stack ?? error} ===`)
  process.exitCode = 1
})
