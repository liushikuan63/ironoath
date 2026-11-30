import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const BACKEND = process.env.BACKEND_ORIGIN || ''
let backendOrigin = ''
const NEGCTL = process.env.MONTHLY_CARD_NEGCTL || ''
const NODE_MAJOR = Number(process.versions.node.split('.')[0])
const SKU_IDS = ['monthly_material_card', 'monthly_gold_card']
const DAY_MS = 24 * 60 * 60 * 1000
const BEIJING_RESET_UTC_MS = 20 * 60 * 60 * 1000
const RESET_GUARD_MS = 60 * 1000
const RUN_ID = `monthly-card-${Date.now()}-${randomUUID()}`
let businessDate = null
let passed = 0
let failed = 0

class ProbePrerequisiteError extends Error {}
class ProbeAssertionError extends Error {}

function prereq(message) {
  throw new ProbePrerequisiteError(message)
}

function valueText(value) {
  const text = JSON.stringify(value)
  return text === undefined ? String(value) : text
}

function check(name, actual, expected) {
  if (isDeepStrictEqual(actual, expected)) {
    passed += 1
    console.log(`通过  ${name}`)
    return true
  }
  failed += 1
  console.log(`失败  ${name}：期望 ${valueText(expected)}，实际 ${valueText(actual)}`)
  return false
}

function must(name, actual, expected) {
  if (!check(name, actual, expected)) throw new ProbeAssertionError(name)
}

function nextRequestId(tag) {
  return `mc-${tag}-${randomUUID()}`
}

function validateBackend() {
  if (!BACKEND) prereq('缺少 BACKEND_ORIGIN；不会回退连接默认端口。')
  let url
  try {
    url = new URL(BACKEND)
  } catch {
    prereq('BACKEND_ORIGIN 不是有效 URL；只接受本机 loopback HTTP origin。')
  }
  const host = url.hostname.toLowerCase()
  const ipv4Parts = host.split('.').map(Number)
  const ipv4Loopback = ipv4Parts.length === 4 && ipv4Parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) && ipv4Parts[0] === 127
  const loopback = host === 'localhost' || host === '[::1]' || ipv4Loopback
  if (url.protocol !== 'http:' || !loopback || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    prereq('拒绝非本机或非纯 HTTP origin；只允许 localhost、127.0.0.0/8 或 [::1]。')
  }
  return url.origin.replace(/\/+$/, '')
}

function loadRows(name) {
  const parsed = JSON.parse(readFileSync(new URL(`../contract/config/${name}.json`, import.meta.url), 'utf8'))
  if (!Array.isArray(parsed.rows)) prereq(`配置表 ${name}.json 缺少 rows。`)
  return parsed.rows
}

function productExpectations() {
  let products
  let rewards
  let globals
  try {
    products = loadRows('pay_product')
    rewards = loadRows('product_reward')
    globals = loadRows('global')
  } catch (error) {
    if (error instanceof ProbePrerequisiteError) throw error
    prereq(`无法读取付费配置表：${error.message}`)
  }
  const result = SKU_IDS.map((sku) => {
    const product = products.find((row) => row.id === sku)
    const dailyRows = rewards.filter((row) => row.productId === sku && row.requireMainLevel == null)
    const price = product && globals.find((row) => row.id === product.priceCentsParam)
    if (!product || product.saleable !== true || product.grantOccasion !== 'DAILY'
        || !['MONTHLY_MATERIAL_CARD', 'MONTHLY_GOLD_CARD'].includes(product.kind)
        || typeof product.name !== 'string' || !product.name
        || !Number.isSafeInteger(product.durationDays) || product.durationDays <= 0
        || !Number.isSafeInteger(product.initialGold) || product.initialGold < 0
        || !price || !Number.isSafeInteger(price.value) || price.value <= 0
        || dailyRows.length === 0
        || dailyRows.some((row) => !['ITEM', 'RESOURCE'].includes(row.rewardType)
          || (row.rewardType === 'RESOURCE' && row.rewardId !== 'GOLD')
          || typeof row.rewardId !== 'string' || !row.rewardId
          || !Number.isSafeInteger(row.count) || row.count <= 0)) {
      prereq(`配置表未提供 ${sku} 的有效月卡报价和日包，不能执行。`)
    }
    return {
      sku,
      name: product.name,
      durationDays: product.durationDays,
      initialGold: product.initialGold,
      priceCents: price.value,
      dailyRewards: dailyRows.map((row) => ({ type: row.rewardType, id: row.rewardId, count: row.count })),
    }
  })
  const nonMonthly = products.find((row) => row.kind === 'GROWTH_FUND')
  if (!nonMonthly) prereq('pay_product.json 缺少用于负向验证的非月卡商品。')
  return { cards: result, nonMonthlySku: nonMonthly.id, nonMonthlyName: nonMonthly.name }
}

async function call(method, path, playerId, body) {
  const headers = { 'Content-Type': 'application/json' }
  if (playerId) headers['X-Player-Id'] = playerId
  let response
  try {
    response = await fetch(backendOrigin + path, {
      method,
      headers,
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { http: response.status, json, text }
  } catch (error) {
    prereq(`${method} ${path} 无法取得后端响应：${error.message}`)
  }
}

function requireData(label, response) {
  must(`${label} HTTP 200`, response.http, 200)
  if (response.http === 200 && response.json?.code === 15003
      && /ironoath\.pay\.offer-id/.test(`${response.json?.detail ?? ''} ${response.json?.msg ?? ''}`)) {
    prereq('独占 dev JVM 缺少假 ironoath.pay.offer-id；未配置时不能模拟月卡下单。')
  }
  if (response.http === 200 && response.json?.code === 1007 && label.includes('本地模拟回调')) {
    prereq('当前后端禁用了本地 /pay/callback；本探针只允许开启该能力的自有 dev JVM。')
  }
  must(`${label} 业务码`, response.json?.code, 0)
  if (!response.json || !Object.hasOwn(response.json, 'data') || response.json.data == null) {
    must(`${label} 回执含 data`, false, true)
  }
  return response.json.data
}

function checkServerTime(serverNow, label) {
  must(`${label} 服务端时间有效`, Number.isSafeInteger(serverNow) && serverNow > 0, true)
  const utcTime = ((serverNow % DAY_MS) + DAY_MS) % DAY_MS
  const distance = ((utcTime - BEIJING_RESET_UTC_MS) % DAY_MS + DAY_MS) % DAY_MS
  if (Math.min(distance, DAY_MS - distance) <= RESET_GUARD_MS) {
    prereq(`${label} 落在北京时间04:00前后${RESET_GUARD_MS / 1000}秒保护区，未执行跨日领取断言。`)
  }
  const currentBusinessDate = new Date(serverNow + 4 * 60 * 60 * 1000).toISOString().slice(0, 10)
  if (businessDate && currentBusinessDate !== businessDate) {
    prereq(`${label} 执行期间跨过北京时间04:00，整轮按前提不足处理。`)
  }
  businessDate ??= currentBusinessDate
}

async function readCardStatus(playerId, label = '月卡状态') {
  const data = requireData(label, await call('GET', '/pay/card', playerId))
  checkServerTime(data.serverNow, label)
  must(`${label} cards[] 可读`, Array.isArray(data.cards), true)
  return data
}

function cardFor(data, sku) {
  const matches = data.cards.filter((card) => card.productId === sku)
  must(`${sku} 在 cards[] 中唯一`, matches.length, 1)
  return matches[0]
}

function normalizedRewards(rewards) {
  if (!Array.isArray(rewards) || rewards.some((reward) => !reward
      || !['ITEM', 'RESOURCE'].includes(reward.type)
      || typeof reward.id !== 'string' || !reward.id
      || !Number.isSafeInteger(reward.count) || reward.count <= 0)) return null
  return rewards.map((reward) => ({ type: reward.type, id: reward.id, count: reward.count }))
    .sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`))
}

async function inventorySnapshot(playerId, label) {
  const city = requireData(`${label} 城内资源`, await call('GET', '/city/list', playerId))
  const gold = city.resources?.GOLD?.current
  must(`${label} 金币余额可读`, Number.isSafeInteger(gold) && gold >= 0, true)
  const bag = requireData(`${label} 背包`, await call('GET', '/bag/list', playerId))
  must(`${label} 背包 items 可读`, Array.isArray(bag.items), true)
  const items = {}
  for (const item of bag.items) {
    must(`${label} 背包条目字段有效`, typeof item.itemId === 'string' && item.itemId.length > 0
      && Number.isSafeInteger(item.count) && item.count > 0, true)
    items[item.itemId] = (items[item.itemId] ?? 0) + item.count
  }
  return { gold, items }
}

function checkItemDelta(label, before, after, expectedRewards) {
  const expected = new Map()
  for (const reward of expectedRewards.filter((item) => item.type === 'ITEM')) {
    expected.set(reward.id, (expected.get(reward.id) ?? 0) + reward.count)
  }
  const itemIds = new Set([...Object.keys(before.items), ...Object.keys(after.items), ...expected.keys()])
  for (const itemId of [...itemIds].sort()) {
    const actualDelta = (after.items[itemId] ?? 0) - (before.items[itemId] ?? 0)
    check(`${label} 道具 ${itemId} 实账变化`, actualDelta, expected.get(itemId) ?? 0)
  }
}

function resourceGoldDelta(expectedRewards) {
  return expectedRewards.filter((item) => item.type === 'RESOURCE' && item.id === 'GOLD')
    .reduce((total, item) => total + item.count, 0)
}

async function orderStatus(playerId, orderId, label) {
  const result = await call('GET', `/pay/order?orderId=${encodeURIComponent(orderId)}`, playerId)
  return requireData(label, result)
}

async function rejectedClaim(playerId, label, body, expectedCode) {
  const cardsBefore = await readCardStatus(playerId, `${label} 前月卡状态`)
  const inventoryBefore = await inventorySnapshot(playerId, `${label} 前`)
  const response = await call('POST', '/pay/card/claim', playerId, body)
  check(`${label} HTTP 200`, response.http, 200)
  check(`${label} 精确业务码`, response.json?.code, expectedCode)
  const inventoryAfter = await inventorySnapshot(playerId, `${label} 后`)
  check(`${label} 拒绝后金币与整包不变`, inventoryAfter, inventoryBefore)
  const cardsAfter = await readCardStatus(playerId, `${label} 后月卡状态`)
  check(`${label} 拒绝后 cards[] 不变`, cardsAfter.cards, cardsBefore.cards)
}

async function main() {
  console.log('=== 月卡运行探针：本地模拟，不代表真实支付/原生UI/跨进程持久化 ===')
  if (NODE_MAJOR < 20) prereq(`本探针至少需要 Node 20，当前为 ${process.versions.node}。`)
  if (!['', 'skip-callback'].includes(NEGCTL)) prereq('MONTHLY_CARD_NEGCTL 只允许空值或 skip-callback。')
  backendOrigin = validateBackend()
  const expectations = productExpectations()
  console.log(`后端 ${backendOrigin}；支付只走自有 dev /pay/callback 本地模拟，不调用微信或真实商户接口。`)
  if (NEGCTL) console.log('负控 skip-callback：跳过本地履约，但仍要求订单 SUCCESS，预期退出 1。')

  const syncResponse = await call('POST', '/time/sync', undefined, { clientTime: Date.now() })
  const sync = requireData('运行前时间读取', syncResponse)
  must('运行前时钟字段有效', Number.isSafeInteger(sync.sync?.syncAt), true)
  checkServerTime(sync.sync.syncAt, '运行前时间前提')

  const deviceId = `${RUN_ID}-device`
  const init = await call('POST', '/player/init', undefined, {
    requestId: nextRequestId('init'),
    deviceId,
    nickName: `月卡验收${Date.now()}`,
    clientTime: Date.now(),
    wxCode: '',
  })
  const initialized = requireData('本轮唯一新账号初始化', init)
  must('本轮新账号 playerId 有效', typeof initialized.playerId === 'string' && initialized.playerId.length > 0, true)
  const playerId = initialized.playerId
  checkServerTime(initialized.serverNow, '新账号初始化')
  console.log('本轮仅使用 /player/init 创建的新账号；不接收或操作已有 UID。')

  const initialStatus = await readCardStatus(playerId, '新账号月卡状态')
  for (const product of expectations.cards) {
    const card = cardFor(initialStatus, product.sku)
    must(`${product.name} 初始未生效`, card.active, false)
    must(`${product.name} 初始可领天数`, card.claimableDays, 0)
    must(`${product.name} 配置价格`, card.priceCents, product.priceCents)
    must(`${product.name} 配置期限`, card.durationDays, product.durationDays)
    must(`${product.name} 配置首购金币`, card.initialGold, product.initialGold)
    must(`${product.name} 配置日包`, normalizedRewards(card.dailyRewards), normalizedRewards(product.dailyRewards))
    await rejectedClaim(playerId, `${product.name} 未购领取`, {
      requestId: nextRequestId('inactive-claim'), productId: product.sku,
    }, 15007)
  }

  for (const product of expectations.cards) {
    const beforeOrderStatus = await readCardStatus(playerId, `${product.name} 下单前月卡状态`)
    const beforeOrderInventory = await inventorySnapshot(playerId, `${product.name} 下单前`)
    const orderBody = { requestId: nextRequestId('order'), productId: product.sku, count: 1 }
    const orderResponse = await call('POST', '/pay/order', playerId, orderBody)
    const orderReceipt = requireData(`${product.name} 下单`, orderResponse)
    const orderId = orderReceipt.orderId
    must(`${product.name} 下单回执订单号`, typeof orderId === 'string' && orderId.length > 0, true)
    const afterOrderStatus = await readCardStatus(playerId, `${product.name} 下单后月卡状态`)
    const afterOrderInventory = await inventorySnapshot(playerId, `${product.name} 下单后`)
    check(`${product.name} 未履约下单不改金币与背包`, afterOrderInventory, beforeOrderInventory)
    check(`${product.name} 未履约下单不激活卡`, afterOrderStatus.cards, beforeOrderStatus.cards)

    const pending = await orderStatus(playerId, orderId, `${product.name} 回调前查单`)
    must(`${product.name} 回调前订单待处理`, pending.status, 'PENDING')
    if (NEGCTL === 'skip-callback') {
      must(`${product.name} 负控仍要求查单 SUCCESS`, pending.status, 'SUCCESS')
    }

    const callbackBody = {
      orderId,
      transactionId: `${RUN_ID}-${product.sku}-dev-transaction`,
      sign: 'dev-test',
      success: true,
    }
    const beforeCallback = await inventorySnapshot(playerId, `${product.name} 履约前`)
    const callback = await call('POST', '/pay/callback', undefined, callbackBody)
    const callbackReceipt = requireData(`${product.name} 本地模拟回调`, callback)
    must(`${product.name} 回调回执 SUCCESS`, callbackReceipt.status, 'SUCCESS')
    must(`${product.name} 回调回执 retryQueued=false`, callbackReceipt.retryQueued, false)

    const status = await orderStatus(playerId, orderId, `${product.name} 履约后查单`)
    must(`${product.name} 查单 SUCCESS`, status.status, 'SUCCESS')
    must(`${product.name} 查单 retryQueued=false`, status.retryQueued, false)
    const afterCallback = await inventorySnapshot(playerId, `${product.name} 履约后`)
    must(`${product.name} 首购金币实账变化`, afterCallback.gold - beforeCallback.gold, product.initialGold)
    check(`${product.name} 购买不发日包道具`, afterCallback.items, beforeCallback.items)

    const activeStatus = await readCardStatus(playerId, `${product.name} 履约后月卡状态`)
    const activeCard = cardFor(activeStatus, product.sku)
    check(`${product.name} 履约不改其他月卡`, activeStatus.cards.filter((card) => card.productId !== product.sku),
      beforeOrderStatus.cards.filter((card) => card.productId !== product.sku))
    must(`${product.name} cards[] 显示 active`, activeCard.active, true)
    must(`${product.name} cards[] 首日可领 1 份`, activeCard.claimableDays, 1)
    must(`${product.name} cards[] 有未来到期时间`, Number.isSafeInteger(activeCard.expireAt)
      && activeCard.expireAt > activeStatus.serverNow, true)
    const expiryBeforeReplay = activeCard.expireAt

    const beforeCallbackReplay = await inventorySnapshot(playerId, `${product.name} 重复回调前`)
    const callbackReplay = await call('POST', '/pay/callback', undefined, callbackBody)
    must(`${product.name} 重复回调 HTTP 200`, callbackReplay.http, 200)
    must(`${product.name} 重复回调业务码`, callbackReplay.json?.code, 0)
    must(`${product.name} 重复回调仍为 SUCCESS`, callbackReplay.json?.data?.status, 'SUCCESS')
    must(`${product.name} 重复回调 retryQueued=false`, callbackReplay.json?.data?.retryQueued, false)
    const replayStatus = await orderStatus(playerId, orderId, `${product.name} 重复回调后查单`)
    must(`${product.name} 重复回调后查单 SUCCESS`, replayStatus.status, 'SUCCESS')
    must(`${product.name} 重复回调后查单 retryQueued=false`, replayStatus.retryQueued, false)
    const afterCallbackReplay = await inventorySnapshot(playerId, `${product.name} 重复回调后`)
    check(`${product.name} 重复回调不重复发金币`, afterCallbackReplay.gold, beforeCallbackReplay.gold)
    check(`${product.name} 重复回调不改背包`, afterCallbackReplay.items, beforeCallbackReplay.items)
    const replayCardStatus = await readCardStatus(playerId, `${product.name} 重复回调后月卡状态`)
    const replayCard = cardFor(replayCardStatus, product.sku)
    check(`${product.name} 重复回调不延长有效期`, replayCard.expireAt, expiryBeforeReplay)
    must(`${product.name} 重复回调仍 active`, replayCard.active, true)

    const beforeClaim = await inventorySnapshot(playerId, `${product.name} 领取前`)
    const claimBody = { requestId: nextRequestId('daily-claim'), productId: product.sku }
    const claimResponse = await call('POST', '/pay/card/claim', playerId, claimBody)
    must(`${product.name} 领取 HTTP 200`, claimResponse.http, 200)
    must(`${product.name} 领取业务码`, claimResponse.json?.code, 0)
    const claimReceipt = claimResponse.json?.data
    checkServerTime(claimReceipt?.serverNow, `${product.name} 领取回执`)
    must(`${product.name} 首次领取 claimedDays=1`, claimReceipt?.claimedDays, 1)
    must(`${product.name} 领取回执商品`, claimReceipt?.productId, product.sku)
    must(`${product.name} 领取回执奖励`, normalizedRewards(claimReceipt?.rewards), normalizedRewards(product.dailyRewards))

    const afterClaim = await inventorySnapshot(playerId, `${product.name} 领取后`)
    must(`${product.name} 每日金币实账变化`, afterClaim.gold - beforeClaim.gold, resourceGoldDelta(product.dailyRewards))
    checkItemDelta(`${product.name} 每日`, beforeClaim, afterClaim, product.dailyRewards)
    const claimedStatus = await readCardStatus(playerId, `${product.name} 领取后月卡状态`)
    const claimedCard = cardFor(claimedStatus, product.sku)
    must(`${product.name} 领取后 cards[] active`, claimedCard.active, true)
    must(`${product.name} 领取后 cards[] claimableDays=0`, claimedCard.claimableDays, 0)
    must(`${product.name} 领取回执到期时间可复读`, claimReceipt?.expireAt, claimedCard.expireAt)

    await rejectedClaim(playerId, `${product.name} 成功请求原样重放`, claimBody, 1002)
    await rejectedClaim(playerId, `${product.name} 新键同日重复领取`, {
      requestId: nextRequestId('same-day-claim'), productId: product.sku,
    }, 15008)
    await rejectedClaim(playerId, `${product.name} 领取缺少 requestId`, { productId: product.sku }, 1003)
  }

  await rejectedClaim(playerId, '未知商品冒充月卡领取', {
    requestId: nextRequestId('unknown-sku'), productId: `missing-card-${randomUUID()}`,
  }, 15010)
  await rejectedClaim(playerId, '非月卡商品冒充领取', {
    requestId: nextRequestId('invalid-product-claim'), productId: expectations.nonMonthlySku,
  }, 15010)

  const missing = await call('GET', '/__verify_monthly_card_missing__', undefined)
  must('不存在路径 HTTP 404 对照', missing.http, 404)
  console.log(`=== 月卡运行探针：${passed} 项通过 / ${failed} 项失败 ===`)
  process.exitCode = failed === 0 ? 0 : 1
}

main().catch((error) => {
  if (error instanceof ProbePrerequisiteError) {
    console.error(`=== PREREQ2 前提不足：${error.message} ===`)
    console.error(`=== 月卡运行探针：${passed} 项通过 / ${failed} 项失败；未验收 ===`)
    process.exitCode = 2
    return
  }
  if (!(error instanceof ProbeAssertionError)) {
    failed += 1
    console.error(`=== 月卡运行探针执行中断：${error.stack ?? error} ===`)
  }
  console.error(`=== 月卡运行探针：${passed} 项通过 / ${failed} 项失败 ===`)
  process.exitCode = 1
})
