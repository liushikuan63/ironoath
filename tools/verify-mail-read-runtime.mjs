#!/usr/bin/env node
/**
 * 邮件已读与一次领取 50 封附件的真 HTTP 探针；只对显式指定的本机后端造新号、发邮件。
 * BACKEND_ORIGIN / OPS_TOKEN 必填；不回退端口或令牌。
 * MAIL_READ_NEGCTL=skip-read / skip-claim：跳过对应写入，仍执行同一组成功与资产断言，必须退 1。
 * 只核对配置保留期公式；真实跨期清理、坏附件和存储故障不在本 HTTP 探针内。
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const BASE = localOrigin(process.env.BACKEND_ORIGIN || '')
const TOKEN = (process.env.OPS_TOKEN || '').trim()
const NEGCTL = process.env.MAIL_READ_NEGCTL || ''
if (!TOKEN) prereq('缺少 OPS_TOKEN；须显式提供本轮本机后端的运维令牌。')
if (!['', 'skip-read', 'skip-claim'].includes(NEGCTL)) prereq('MAIL_READ_NEGCTL 只支持 skip-read 或 skip-claim。')

const BATCH_SIZE = 50
const GOLD_PER_MAIL = 10
const ITEM_EVERY = 5
const ITEM_PER_MAIL = 1 + 2
const ITEM_TOTAL = Math.ceil(BATCH_SIZE / ITEM_EVERY) * ITEM_PER_MAIL
const RUN = randomUUID().slice(0, 12)
const failures = []
const calls = []
let passed = 0
let seq = 0
const rid = (tag) => `mail-read-${tag}-${RUN}-${++seq}`

function prereq(message) {
  console.log(`=== 前提不足（不是功能红）：${message} ===`)
  process.exit(2)
}

function localOrigin(value) {
  let url
  try { url = new URL(value.trim()) } catch { prereq('BACKEND_ORIGIN 必须是显式的本机 HTTP(S) origin。') }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
  if (!loopback || !['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) {
    prereq('BACKEND_ORIGIN 只接受无凭据、路径、查询和片段的 loopback HTTP(S) origin。')
  }
  return url.origin
}

function configRows(name) {
  let rows
  try { rows = JSON.parse(readFileSync(new URL(`../contract/config/${name}.json`, import.meta.url), 'utf8')).rows }
  catch { prereq(`contract/config/${name}.json 不可读或不是有效 JSON。`) }
  if (!Array.isArray(rows)) prereq(`contract/config/${name}.json 缺少 rows 数组。`)
  return rows
}

function check(label, actual, expected) {
  if (isDeepStrictEqual(actual, expected)) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    const detail = `${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`
    failures.push(detail)
    console.log(`  FAIL  ${detail}`)
  }
}

function requireShape(label, ok) {
  if (!ok) throw new Error(`${label}：响应字段不符合契约，不能以空值代替真实快照。`)
}

function checkReply(label, response, code = 0) {
  check(`${label} HTTP`, response?.http, 200)
  check(`${label} code`, response?.code, code)
  return response?.http === 200 && response?.code === code
}

function requireData(label, response) {
  if (!checkReply(label, response)) throw new Error(`${label} 响应不符，停止依赖它的后续写入。`)
  requireShape(label, response.data !== null && typeof response.data === 'object')
  return response.data
}

async function call(method, path, body, playerId, extraHeaders = {}) {
  calls.push({ method, path, playerId })
  const response = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(playerId ? { 'X-Player-Id': playerId } : {}), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const text = await response.text()
  let json
  try { json = JSON.parse(text) } catch { throw new Error(`${method} ${path} HTTP ${response.status} 返回非 JSON。`) }
  return { http: response.status, code: json?.code, data: json?.data }
}

async function newPlayer(who) {
  const data = requireData(`${who} 建号`, await call('POST', '/player/init', {
    requestId: rid(`init-${who}`), deviceId: `probe-mail-read-${RUN}-${who}`,
    nickName: `邮件${who}${Date.now() % 100000}`, clientTime: Date.now(), wxCode: '',
  }))
  requireShape(`${who} playerId`, typeof data.playerId === 'string' && data.playerId.startsWith('P'))
  return data.playerId
}

async function mailList(playerId, label) {
  const data = requireData(label, await call('GET', '/mail/list', undefined, playerId))
  requireShape(label, Array.isArray(data.mails)
    && data.mails.every((mail) => typeof mail.mailId === 'string' && mail.mailId.length > 0
      && typeof mail.claimed === 'boolean' && typeof mail.read === 'boolean' && Array.isArray(mail.rewards)
      && Number.isSafeInteger(mail.createdAt) && Number.isSafeInteger(mail.expireAt))
    && new Set(data.mails.map((mail) => mail.mailId)).size === data.mails.length
    && Number.isSafeInteger(data.unreadCount) && Number.isSafeInteger(data.claimedCount))
  return { ...data, mails: [...data.mails].sort((a, b) => a.mailId.localeCompare(b.mailId)) }
}

async function sendMail(playerId, rewards, label) {
  const response = await call('POST', '/ops/mail/send', {
    requestId: rid('send'), playerId, title: `邮件探针：${label}`,
    text: '本机独立新号的邮件已读、附件批领与精确入账验收。', rewards, actor: 'probe-mail-read',
  }, undefined, { 'X-Ops-Token': TOKEN })
  if (response.http === 200 && response.code === 1009) prereq('/ops/mail/send 拒绝令牌（HTTP 200 / code 1009）；请核对本轮后端的 OPS_TOKEN。')
  const data = requireData(`${label} 补发`, response)
  requireShape(`${label} 补发回执`, typeof data.mailId === 'string' && data.mailId.length > 0 && Number.isSafeInteger(data.expireAt))
  check(`${label} 附件条数`, data.rewardCount, rewards.length)
  return { mailId: data.mailId, expireAt: data.expireAt, rewards }
}

async function assets(playerId, label, material) {
  const detail = requireData(`${label} 资源`, await call('GET', '/resource/detail', undefined, playerId))
  requireShape(`${label} resources`, Array.isArray(detail.resources))
  const gold = detail.resources.filter((row) => row.type === 'GOLD')
  requireShape(`${label} GOLD.current`, gold.length === 1 && Number.isSafeInteger(gold[0].current) && gold[0].current >= 0)
  const bag = requireData(`${label} 背包`, await call('GET', '/bag/list', undefined, playerId))
  requireShape(`${label} items`, Array.isArray(bag.items))
  const counts = new Map()
  for (const item of bag.items) {
    requireShape(`${label} 背包条目`, typeof item.itemId === 'string' && item.itemId.length > 0
      && Number.isSafeInteger(item.count) && item.count > 0)
    const count = (counts.get(item.itemId) || 0) + item.count
    requireShape(`${label} 背包总数`, Number.isSafeInteger(count))
    counts.set(item.itemId, count)
    if (item.itemId === material.id) {
      check(`${label} 材料名来自配置`, item.name, material.name)
      check(`${label} 材料类型`, item.type, 'MATERIAL')
    }
  }
  return { gold: gold[0].current, items: [...counts].sort(([a], [b]) => a.localeCompare(b)) }
}

function withRewards(before, material) {
  const items = new Map(before.items)
  items.set(material.id, (items.get(material.id) || 0) + ITEM_TOTAL)
  return { gold: before.gold + BATCH_SIZE * GOLD_PER_MAIL, items: [...items].sort(([a], [b]) => a.localeCompare(b)) }
}

// 不重聚合实际回执：若服务端回了多条同 type+id，这里必须保留重复行并判红。
function rewardLines(rows) {
  if (!Array.isArray(rows)) return undefined
  return rows.map((row) => ({ type: row.type, id: row.id, count: row.count }))
    .sort((a, b) => `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`))
}

async function claimAll(playerId, requestId) {
  if (NEGCTL === 'skip-claim') return undefined
  return call('POST', '/mail/claimAll', { requestId }, playerId)
}
const claimCalls = (playerId) => calls.filter((entry) => entry.method === 'POST' && entry.path === '/mail/claimAll' && entry.playerId === playerId).length

function checkClaim(label, response, claimed, rewards) {
  checkReply(label, response)
  check(`${label} claimed`, response?.data?.claimed, claimed)
  check(`${label} rewards 按 type+id 精确聚合`, rewardLines(response?.data?.rewards), rewards)
  check(`${label} failed`, response?.data?.failed, [])
}

async function main() {
  const retention = configRows('global').find((row) => row.id === 'MAIL_RETENTION_DAYS')?.value
  if (!Number.isSafeInteger(retention) || retention <= 0 || !Number.isSafeInteger(retention * 86400000)) prereq('MAIL_RETENTION_DAYS 必须是可安全换算为毫秒的正整数。')
  const material = configRows('item').find((row) => row.type === 'MATERIAL' && row.effectKind === 'GRANT_HERO_EXP'
    && typeof row.id === 'string' && row.id.length > 0 && typeof row.name === 'string' && row.name.trim()
    && Number.isSafeInteger(row.stackMax) && row.stackMax >= ITEM_TOTAL)
  if (!material) prereq('item 表缺少能容纳本批奖励的合法普通经验材料及名称。')
  console.log(`=== 邮件已读与 50 封批领：后端 ${BASE}${NEGCTL ? `，负控=${NEGCTL}` : ''} ===`)
  console.log(`配置保留期 ${retention} 天；材料 ${material.name}，本批预期 ${ITEM_TOTAL} 个。`)
  if (NEGCTL === 'skip-claim') console.log('负控：不执行任何 /mail/claimAll，但保留相同成功、邮件状态及资产断言。')

  const playerA = await newPlayer('A')
  const emptyA = await mailList(playerA, 'A 新号列表')
  check('A 新号邮件为空且未读、已领数均为 0', emptyA, { mails: [], unreadCount: 0, claimedCount: 0 })
  const initialAssets = await assets(playerA, 'A 发信前', material)

  const notice = await sendMail(playerA, [], '纯通知')
  const noticeList = await mailList(playerA, 'A 纯通知列表')
  check('纯通知恰好一封', noticeList.mails.length, 1)
  check('纯通知无附件也 claimed=true', noticeList.mails.find((mail) => mail.mailId === notice.mailId)?.claimed, true)
  check('纯通知仍是未读', noticeList.mails.find((mail) => mail.mailId === notice.mailId)?.read, false)
  check('纯通知未读数', noticeList.unreadCount, 1)
  check('纯通知已结算数', noticeList.claimedCount, 1)

  const readRequestId = rid('read')
  const read = NEGCTL === 'skip-read' ? undefined
    : await call('POST', '/mail/read', { requestId: readRequestId, mailId: notice.mailId }, playerA)
  checkReply('标已读', read)
  check('标已读回显同一封', read?.data?.mailId, notice.mailId)
  check('标已读回执未读数降到 0', read?.data?.unreadCount, 0)
  const replay = NEGCTL === 'skip-read' ? undefined
    : await call('POST', '/mail/read', { requestId: readRequestId, mailId: notice.mailId }, playerA)
  checkReply('标已读同键重放', replay, 1002)
  const readList = await mailList(playerA, 'A 已读后列表')
  check('列表中的通知已读', readList.mails.find((mail) => mail.mailId === notice.mailId)?.read, true)
  check('已读后红点与列表同源', readList.unreadCount, 0)
  const again = NEGCTL === 'skip-read' ? undefined
    : await call('POST', '/mail/read', { requestId: rid('read-again'), mailId: notice.mailId }, playerA)
  checkReply('已读换键重读', again)
  check('换键重读仍回同一封', again?.data?.mailId, notice.mailId)
  check('换键重读未读数不减成负数', again?.data?.unreadCount, 0)
  checkReply('不存在的邮件', await call('POST', '/mail/read', { requestId: rid('missing'), mailId: 'mail_does_not_exist' }, playerA), 12004)

  const seeded = []
  for (let index = 0; index < BATCH_SIZE; index += 1) {
    const rewards = [{ type: 'RESOURCE', id: 'GOLD', count: GOLD_PER_MAIL, name: '金币' }]
    if (index % ITEM_EVERY === 0) rewards.push(
      { type: 'ITEM', id: material.id, count: 1, name: material.name },
      { type: 'ITEM', id: material.id, count: 2, name: material.name },
    )
    seeded.push(await sendMail(playerA, rewards, `附件信 ${index + 1}`))
  }
  const beforeList = await mailList(playerA, 'A 批领前列表')
  const byId = new Map(beforeList.mails.map((mail) => [mail.mailId, mail]))
  check('50 封附件信加 1 封通知都在', beforeList.mails.length, BATCH_SIZE + 1)
  check('50 封附件信 id 互异且不含通知', new Set([...seeded.map((mail) => mail.mailId), notice.mailId]).size, BATCH_SIZE + 1)
  check('批领前只有 50 封未读', beforeList.unreadCount, BATCH_SIZE)
  check('批领前只有通知视为已领', beforeList.claimedCount, 1)
  check('50 封附件信均未读、未领且附件原样可见', seeded.every((sent) => {
    const mail = byId.get(sent.mailId)
    return mail?.read === false && mail?.claimed === false && isDeepStrictEqual(mail.rewards, sent.rewards)
  }), true)
  check('51 封 expireAt 与回执一致，且 expireAt-createdAt 等于配置毫秒', [notice, ...seeded].every((sent) => {
    const mail = byId.get(sent.mailId)
    return mail?.expireAt === sent.expireAt && mail.expireAt - mail.createdAt === retention * 86400000
  }), true)
  const before = await assets(playerA, 'A 批领前', material)
  check('发信与标已读没有直接给金币或道具', before, initialAssets)
  const materialBefore = new Map(before.items).get(material.id) || 0
  if (materialBefore + ITEM_TOTAL > material.stackMax) {
    if (failures.length) throw new Error('已有功能失败，不能被后续材料溢出前提覆盖。')
    prereq('本号材料余量不足以避免溢出，本探针只验完整入包。')
  }

  // 在 A 还未领取时检查 B，避免“附件已经领完”掩盖越权问题。
  const playerB = await newPlayer('B')
  check('A 与 B 是不同新号', playerB !== playerA, true)
  const emptyB = await mailList(playerB, 'B 隔离前列表')
  check('B 看不到 A 的邮件', emptyB, { mails: [], unreadCount: 0, claimedCount: 0 })
  const beforeB = await assets(playerB, 'B 隔离前', material)
  checkReply('B 读 A 的附件信', await call('POST', '/mail/read', { requestId: rid('foreign-read'), mailId: seeded[0].mailId }, playerB), 12004)
  checkClaim('B 不能领取 A 的附件', await claimAll(playerB, rid('claim-b')), 0, [])
  check('B 列表仍为空', await mailList(playerB, 'B 越权后列表'), emptyB)
  check('B 金币与整个背包不变', await assets(playerB, 'B 越权后', material), beforeB)
  check('B 的操作未改 A 的任何邮件', await mailList(playerA, 'A 隔离后列表'), beforeList)
  check('B 的操作未改 A 的金币或背包', await assets(playerA, 'A 隔离后', material), before)

  const requestId = rid('claim-a')
  const firstClaimCalls = claimCalls(playerA)
  const claimed = await claimAll(playerA, requestId)
  check('A 首轮批领只发一次请求', claimCalls(playerA) - firstClaimCalls, 1)
  checkClaim('A 一次批领 50 封（通知不计入）', claimed, BATCH_SIZE, rewardLines([
    { type: 'RESOURCE', id: 'GOLD', count: BATCH_SIZE * GOLD_PER_MAIL },
    { type: 'ITEM', id: material.id, count: ITEM_TOTAL },
  ]))
  check('聚合材料的展示名来自配置', claimed?.data?.rewards?.find((row) => row.type === 'ITEM' && row.id === material.id)?.name, material.name)
  const after = await assets(playerA, 'A 首领后', material)
  check('A 金币精确增加 500、材料精确入包且其他道具不变', after, withRewards(before, material))
  const expectedList = { ...beforeList, claimedCount: BATCH_SIZE + 1, mails: beforeList.mails.map((mail) => ({ ...mail, claimed: true })) }
  const afterList = await mailList(playerA, 'A 首领后列表')
  check('50 封附件信领取后仍保留，claimed=true 且 read、附件与保留期均不变', afterList, expectedList)
  check('领取不等于已读，50 封未读仍在', afterList.unreadCount, BATCH_SIZE)
  check('通知加附件共 51 封均无附件可再领', afterList.claimedCount, BATCH_SIZE + 1)

  checkReply('A 批领同键重放', await claimAll(playerA, requestId), 1002)
  check('同键重放后资产未二发', await assets(playerA, 'A 同键后', material), after)
  check('同键重放后邮件不变', await mailList(playerA, 'A 同键后列表'), afterList)
  checkClaim('A 换键再领无附件', await claimAll(playerA, rid('claim-again')), 0, [])
  check('换键后余额与包仍不变', await assets(playerA, 'A 换键后', material), after)
  check('换键后邮件仍不变', await mailList(playerA, 'A 换键后列表'), afterList)
  check('A 领取后 B 仍无邮件', await mailList(playerB, 'B 最终列表'), emptyB)
  check('A 领取未给 B 任何资产', await assets(playerB, 'B 最终资产', material), beforeB)

  console.log(`未验证：真实跨过 ${retention} 天后的过期清理、坏附件与存储故障（现有单测覆盖，本轮未执行）；未改时钟或注入坏邮件。`)
  finish()
}

function finish() {
  console.log(`=== 邮件已读与批领：${passed} 通过 / ${failures.length} 失败 ===`)
  if (failures.length) console.log('失败清单：\n' + failures.map((failure) => `  - ${failure}`).join('\n'))
  process.exitCode = failures.length ? 1 : 0
}

main().catch((error) => {
  console.log(`=== 探针异常（未取得完整功能结论）：${error?.stack ?? error} ===`)
  process.exit(1)
})
