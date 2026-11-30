#!/usr/bin/env node
/**
 * 社交关系真 HTTP 探针（#2529）：名单读回 + 拉黑的交流效果 + 按目标举报限额。
 *
 * 只连显式指定的本地后端，所有写操作只涉及本轮新建的设备号；不起浏览器。
 * 空 wxCode + 非 wx: 的设备号走 PlayerInitService 已有的本地账号路径，
 * ContentSecurityGuard 对这种账号不调用外部审核。这不是内容审核通过的证据，
 * 也不验证微信账号/线上送检；不修改守卫、不伪造微信身份、不添加免检参数。
 *
 * 拉黑前先让双方独立读到中性消息；拉黑后精确检查 HTTP 200 / SOCIAL_BLOCKED，
 * 再用发送者读口证明拒绝未落库、频道原文仍在；解除后原文可见且新私聊可读回。
 * 频道按 messageId + senderId + content 核对，并保留更早的未屏蔽消息作窗口对照，
 * 不以 messages.length < limit 推断过滤成功或翻页结束。
 *
 * 举报额度只读 contract/config/global.json 的 SOCIAL_REPORT_DAILY_LIMIT。
 * 独立计数来自 GET /ops/report/recent（需显式 SOCIAL_REL_OPS_TOKEN / OPS_TOKEN /
 * OPS_TOKEN_VALUE）；只有 total === listed === rows.length 的完整窗口才可作计数证据。
 * 该读口无按玩家过滤或翻页，窗口被截断/令牌缺失时不发举报，记 PREREQ，不能退 0。
 * detail:null 是契约已有的无补充说明形式；实际服务按(举报人,目标)计数，不按正文去重。
 *
 * SOCIAL_REL_NEGCTL=no-block / no-follow 保留：跳过首次写入，C / F 必须红。
 * 退出码：0 全部判据通过；1 功能/响应/探针异常；2 有未验证的明确前提（失败优先）。
 */
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

const BACKEND = (process.env.BACKEND_ORIGIN ?? process.env.SOCIAL_REL_BACKEND ?? '').replace(/\/+$/, '')
const NEGCTL = process.env.SOCIAL_REL_NEGCTL ?? ''
const OPS_TOKEN = process.env.SOCIAL_REL_OPS_TOKEN ?? process.env.OPS_TOKEN ?? process.env.OPS_TOKEN_VALUE ?? ''
const REPORT_WINDOW_SECONDS = 24 * 3600 // SocialAppService.REPORT_WINDOW_MILLIS
const REPORT_READ_LIMIT = 200 // recentReportsForOps 的服务端最大行数，不是举报额度。
const SOCIAL_BLOCKED = 10058 // ErrorCode.SOCIAL_BLOCKED
const SOCIAL_REPORT_DUPLICATE = 10049 // ErrorCode.SOCIAL_REPORT_DUPLICATE

try {
  const origin = new URL(BACKEND)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== BACKEND ||
      !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) throw new Error('需要本地 origin')
} catch {
  console.error('[social-rel][PREREQ] BACKEND_ORIGIN / SOCIAL_REL_BACKEND 必须显式指定本地 origin，不回退到 8080')
  process.exit(2)
}
if (!['', 'no-block', 'no-follow'].includes(NEGCTL)) {
  console.error('[social-rel][PREREQ] 未知 SOCIAL_REL_NEGCTL；只支持 no-block / no-follow')
  process.exit(2)
}

let failures = 0
let passes = 0
let prerequisites = 0
const check = (label, actual, expected) => {
  const ok = isDeepStrictEqual(actual, expected)
  if (ok) { passes += 1; console.log(`  PASS  ${label}`) }
  else { failures += 1; console.log(`  FAIL  ${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`) }
  return ok
}
const checkThat = (label, ok, detail) => {
  if (ok) { passes += 1; console.log(`  PASS  ${label}`) }
  else { failures += 1; console.log(`  FAIL  ${label}${detail === undefined ? '' : `：${JSON.stringify(detail).slice(0, 300)}`}`) }
  return Boolean(ok)
}
const must = (label, ok, detail) => {
  if (!checkThat(label, ok, detail)) throw new Error(label)
}
const prereq = (detail) => {
  prerequisites += 1
  console.error(`  PREREQ  ${detail}`)
}
const call = async (method, url, body, playerId, extraHeaders = {}) => {
  const response = await fetch(`${BACKEND}${url}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', ...(playerId ? { 'X-Player-Id': playerId } : {}), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 调用方会将缺失的业务码判红。 */ }
  return { status: response.status, json }
}
const post = (url, body, playerId) => call('POST', url, body, playerId)
const get = (url, playerId, headers) => call('GET', url, undefined, playerId, headers)
const reply = (label, response, expectedCode = 0) => {
  const httpOk = check(`${label} HTTP`, response.status, 200)
  const codeOk = check(`${label} 业务码`, response.json?.code, expectedCode)
  if (!httpOk || !codeOk) throw new Error(`${label} 响应不符合契约`)
  return response.json.data
}
const readRows = async (label, route, field, playerId) => {
  const data = reply(label, await get(route, playerId))
  must(`${label} ${field} 是数组`, Array.isArray(data?.[field]))
  return data[field]
}

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`
let seq = 0
const rid = (tag) => `social-rel-${tag}-${stamp}-${++seq}`
const initPlayer = async (tag, nickName) => {
  const init = reply(`A ${tag}建号`, await post('/player/init', {
    requestId: rid(`init-${tag}`), deviceId: `social-rel-${tag}-${stamp}`,
    nickName, clientTime: Date.now(), wxCode: '',
  }))
  must(`A ${tag}带 playerId`, typeof init?.playerId === 'string' && init.playerId.length > 0)
  return init.playerId
}
const signature = (message) => message && ({
  messageId: message.messageId, channel: message.channel, senderId: message.senderId,
  senderName: message.senderName, content: message.content, sentAt: message.sentAt,
})
const snapshot = (messages) => messages.map(signature).sort((a, b) => a.messageId.localeCompare(b.messageId))
const containsMessage = (label, rows, message) => {
  const hits = rows.filter((row) => row.messageId === message.messageId)
  check(`${label} 指定消息恰好一条`, hits.length, 1)
  check(`${label} 消息/发送者/原文一致`, signature(hits[0]), signature(message))
}
const sendNeutral = async (label, playerId, senderName, channel, content, toPlayerId = null) => {
  const data = reply(label, await post('/chat/send', { requestId: rid('chat'), channel, content, toPlayerId }, playerId))
  const message = data?.message
  must(`${label} 消息回执完整`, typeof message?.messageId === 'string' && message.messageId.length > 0 &&
    Number.isSafeInteger(message.sentAt) && message.sentAt > 0)
  must(`${label} 回执准确`, message.channel === channel && message.senderId === playerId &&
    message.senderName === senderName && message.content === content, signature(message))
  return message
}
const listChat = async (label, playerId, channel, toPlayerId, limit) => {
  const data = reply(label, await post('/chat/list', { channel, toPlayerId, beforeMessageId: null, limit }, playerId))
  must(`${label} 列表/游标/上限有效`, Array.isArray(data?.messages) && typeof data.hasMore === 'boolean' &&
    Number.isSafeInteger(data.historyCap) && data.historyCap > 0 && Number.isSafeInteger(data.serverNow) && data.serverNow > 0)
  // 后续用服务端读回的完整历史上限，而不是把短页当作末页。
  if (limit !== 1) check(`${label} 上限未漂移`, data.historyCap, limit)
  return data
}

async function verifyReportCap(reporterId, targetPlayerId, targetMessages) {
  let limit
  try {
    const config = JSON.parse(await readFile(new URL('../contract/config/global.json', import.meta.url), 'utf8'))
    const rows = config.rows?.filter((row) => row.id === 'SOCIAL_REPORT_DAILY_LIMIT')
    if (rows?.length !== 1 || rows[0].valueType !== 'LONG' || !Number.isSafeInteger(rows[0].value) || rows[0].value < 1) {
      throw new Error('SOCIAL_REPORT_DAILY_LIMIT 必须是唯一的正整数 LONG 配置')
    }
    limit = rows[0].value
  } catch (error) {
    prereq(`无法从 contract/config/global.json 可靠读取举报额度：${error.message}；未发举报`)
    return
  }
  if (!OPS_TOKEN) {
    prereq('缺 SOCIAL_REL_OPS_TOKEN / OPS_TOKEN / OPS_TOKEN_VALUE，不能独立读回举报计数；未发举报')
    return
  }
  if (limit > REPORT_READ_LIMIT) {
    prereq(`配置额度 ${limit} 超过现有举报读口最多 ${REPORT_READ_LIMIT} 行，无法完整证实限额；未发举报`)
    return
  }
  console.log(`--- 举报额度来自 contract/config/global.json：${limit} 次 / 同一目标 24h；仅验证本地留痕 ---`)
  const pairRows = async (label) => {
    const result = await get(`/ops/report/recent?windowSeconds=${REPORT_WINDOW_SECONDS}&limit=${REPORT_READ_LIMIT}`,
      undefined, { 'X-Ops-Token': OPS_TOKEN })
    if ([401, 403].includes(result.status) || (result.status === 200 && result.json?.code === 1009)) {
      prereq(`${label} 运维读口鉴权拒绝（HTTP ${result.status} / code ${result.json?.code}），停止举报，不尝试其它令牌`)
      return null
    }
    const data = reply(label, result)
    must(`${label} 窗口/计数结构有效`, data?.windowSeconds === REPORT_WINDOW_SECONDS && Array.isArray(data.rows) &&
      Number.isSafeInteger(data.total) && data.total >= 0 && Number.isSafeInteger(data.listed) && data.listed >= 0)
    must(`${label} listed 与实际行数一致`, data.listed === data.rows.length && data.total >= data.listed)
    if (data.total !== data.listed) {
      prereq(`${label} 窗口不完整：total=${data.total} / listed=${data.listed}；不能以短列表证明计数不变，停止举报`)
      return null
    }
    const rows = data.rows.filter((row) => row.reporterId === reporterId && row.targetPlayerId === targetPlayerId)
    must(`${label} 本轮记录 id/时刻有效且唯一`, rows.every((row) => typeof row.reportId === 'string' &&
      row.reportId.length > 0 && Number.isSafeInteger(row.createdAt) && row.createdAt > 0) &&
      new Set(rows.map((row) => row.reportId)).size === rows.length)
    return rows.sort((a, b) => a.reportId.localeCompare(b.reportId))
  }
  let before = await pairRows('R0 举报前读回')
  if (!before) return
  must('R0 自建号对之间没有旧举报', before.length === 0)
  for (let i = 0; i < limit; i += 1) {
    if (i > 0) before = await pairRows(`R${i + 1} 写前读回`)
    if (!before) return
    must(`R${i + 1} 写前计数准确`, before.length === i)
    // 每次使用新幂等键，引用本轮目标玩家真实发送且已独立读回的消息；不捏造消息 id。
    // report() 不按消息/说明去重，因此不用自由文本制造差异，也不调用外部内容审核。
    const messageId = targetMessages[i % targetMessages.length].messageId
    const result = await post('/social/report', {
      requestId: rid(`report-${i + 1}`), targetPlayerId, messageId, reason: 'OTHER', detail: null,
    }, reporterId)
    const data = reply(`R${i + 1} 额度内举报`, result)
    const after = await pairRows(`R${i + 1} 写后独立读回`)
    if (!after) return
    must(`R${i + 1} 回执带唯一记录 id`, typeof data?.reportId === 'string' && data.reportId.length > 0 &&
      !before.some((row) => row.reportId === data.reportId))
    check(`R${i + 1} 服务端计数恰好增加一`, after.length, before.length + 1)
    check(`R${i + 1} 原有留痕不变`, after.filter((row) => row.reportId !== data.reportId), before)
    const records = after.filter((row) => row.reportId === data.reportId)
    check(`R${i + 1} 新留痕恰好一条`, records.length, 1)
    check(`R${i + 1} 举报人/目标/消息/原因/说明/时刻准确`, records[0], {
      reportId: data.reportId, reporterId, targetPlayerId, messageId, reason: 'OTHER', detail: null, createdAt: data.serverNow,
    })
    if (after.length !== i + 1 || records.length !== 1) {
      prereq('未能可靠积累到配置红线，剩余限额判据未验证；不重放结果未知的写入')
      return
    }
  }
  for (let i = 1; i <= 2; i += 1) {
    const full = await pairRows(`R满额${i} 拒绝前读回`)
    if (!full) return
    must(`R满额${i} 确已达到配置额度`, full.length === limit)
    const rejected = await post('/social/report', {
      requestId: rid(`report-over-${i}`), targetPlayerId, messageId: targetMessages[0].messageId, reason: 'OTHER', detail: null,
    }, reporterId)
    reply(`R满额${i} 精确限频拒绝`, rejected, SOCIAL_REPORT_DUPLICATE)
    const after = await pairRows(`R满额${i} 拒绝后读回`)
    if (!after) return
    check(`R满额${i} 拒绝消息准确`, rejected.json.msg, '你已经举报过这个人了，我们正在处理')
    check(`R满额${i} 拒绝说明使用配置额度`, rejected.json.detail,
      `同一个人 24 小时内最多举报 ${limit} 次：前面那条已经记下了，运营会看到`)
    check(`R满额${i} 没有成功回执`, rejected.json.data, null)
    check(`R满额${i} 服务端计数不再增加`, after.length, limit)
    check(`R满额${i} 留痕完整内容不变`, after, full)
  }
}

async function main() {
  console.log(`=== 社交关系（真后端 ${BACKEND}${NEGCTL ? `，负控=${NEGCTL}` : ''}）===`)
  console.log('范围：自建设备号、本地接口；微信身份与第三方内容审核 NOT_RUN，任何 PREREQ 都不是通过。')
  const meName = '关系探针甲'
  const otherName = '关系探针乙'
  const meId = await initPlayer('甲', meName)
  const otherId = await initPlayer('乙', otherName)
  must('A 两个号是不同的玩家', meId !== otherId)
  const blocks = (label) => readRows(label, '/social/blocks', 'blocked', meId)
  const follows = (label) => readRows(label, '/social/follows', 'friends', meId)
  check('B1 初始拉黑名单为空', (await blocks('B1 拉黑名单')).length, 0)
  check('B2 初始关注名单为空', (await follows('B2 关注名单')).length, 0)
  check('B3 对方初始拉黑名单为空', (await readRows('B3 对方名单', '/social/blocks', 'blocked', otherId)).length, 0)

  const firstPrivate = await listChat('P0 私聊预读', meId, 'PRIVATE', otherId, 1)
  const historyCap = firstPrivate.historyCap
  must('P0 历史上限能容纳四条本轮私聊', historyCap >= 4)
  check('P0 新号对没有私聊历史', firstPrivate.messages, [])
  const privateList = (label, viewer = meId) => listChat(label, viewer, 'PRIVATE', viewer === meId ? otherId : meId, historyCap)
  const worldList = (label, viewer = meId) => listChat(label, viewer, 'WORLD', null, historyCap)
  check('P0 对方读回也没有私聊历史', (await privateList('P0 对方预读', otherId)).messages, [])
  const ownWorld = await sendNeutral('P1 甲频道消息', meId, meName, 'WORLD', `你好，祝大家今天顺利。甲 ${stamp}`)
  const otherWorld = await sendNeutral('P2 乙频道消息', otherId, otherName, 'WORLD', `你好，祝大家今天顺利。乙 ${stamp}`)
  const ownPrivate = await sendNeutral('P3 甲私聊消息', meId, meName, 'PRIVATE', `你好，祝你今天顺利。甲 ${stamp}`, otherId)
  const otherPrivate = await sendNeutral('P4 乙私聊消息', otherId, otherName, 'PRIVATE', `你好，收到问候。乙 ${stamp}`, meId)
  for (const viewer of [meId, otherId]) {
    const world = (await worldList('P5 拉黑前频道读回', viewer)).messages
    containsMessage('P5 甲频道原文', world, ownWorld)
    containsMessage('P5 乙频道原文', world, otherWorld)
    const messages = (await privateList('P6 拉黑前私聊读回', viewer)).messages
    containsMessage('P6 甲私聊原文', messages, ownPrivate)
    containsMessage('P6 乙私聊原文', messages, otherPrivate)
  }
  const privateBefore = snapshot((await privateList('P7 发送方写前快照', otherId)).messages)

  if (NEGCTL !== 'no-block') reply('C0 拉黑', await post('/social/block', { requestId: rid('block-1'), targetPlayerId: otherId }, meId))
  const rows1 = await blocks('C1 拉黑后名单')
  check('C 拉黑后名单里恰好有他一次', rows1.filter((row) => row.playerId === otherId).length, 1)
  check('C2 名单准确带回昵称而非内部 id', rows1.find((row) => row.playerId === otherId)?.name, otherName)
  reply('D0 重复拉黑', await post('/social/block', { requestId: rid('block-2'), targetPlayerId: otherId }, meId))
  check('D 重复拉黑后名单里仍只有一条', (await blocks('D1 重复后读回')).filter((row) => row.playerId === otherId).length, 1)

  const deniedToMe = `你好，这条只验证拒收。乙 ${stamp}`
  const deniedToOther = `你好，这条只验证解除前拒收。甲 ${stamp}`
  check('D2 拒收前发送方历史未变', snapshot((await privateList('D2 拒收前读回', otherId)).messages), privateBefore)
  const denied = await post('/chat/send', { requestId: rid('blocked-in'), channel: 'PRIVATE', content: deniedToMe, toPlayerId: meId }, otherId)
  reply('D3 对方私聊被拉黑拒收', denied, SOCIAL_BLOCKED)
  check('D3 拒收方向准确', denied.json.detail, '对方已将你拉黑，消息发不出去')
  const deniedOut = await post('/chat/send', { requestId: rid('blocked-out'), channel: 'PRIVATE', content: deniedToOther, toPlayerId: otherId }, meId)
  reply('D4 自己也不能向已拉黑对象私聊', deniedOut, SOCIAL_BLOCKED)
  check('D4 提示先解除拉黑', deniedOut.json.detail, '你已拉黑对方，先解除拉黑再发消息')
  check('D5 两次拒收没有写入或删改私聊', snapshot((await privateList('D5 发送者独立读回', otherId)).messages), privateBefore)
  const hiddenPrivate = (await privateList('D6 拉黑者私聊读回')).messages
  check('D6 拉黑者私聊看不到对方原文', hiddenPrivate.filter((row) => row.senderId === otherId).length, 0)
  containsMessage('D6 未被屏蔽的自己私聊仍可见', hiddenPrivate, ownPrivate)
  const hiddenWorld = (await worldList('D7 拉黑者频道读回')).messages
  check('D7 频道没有被拉黑发送者的消息', hiddenWorld.filter((row) => row.senderId === otherId).length, 0)
  containsMessage('D7 更早的未屏蔽频道消息仍在窗口内', hiddenWorld, ownWorld)
  containsMessage('D8 发送者仍看得到频道原文，未全局删除', (await worldList('D8 发送者频道读回', otherId)).messages, otherWorld)

  reply('E0 取消拉黑', await post('/social/unblock', { requestId: rid('unblock'), targetPlayerId: otherId }, meId))
  check('E 取消拉黑后名单里没有他', (await blocks('E1 解除后名单')).filter((row) => row.playerId === otherId).length, 0)
  containsMessage('E2 解除后频道原文恢复可见', (await worldList('E2 解除后频道读回')).messages, otherWorld)
  const restored = (await privateList('E3 解除后私聊预读')).messages
  containsMessage('E3 解除后私聊原文恢复可见', restored, otherPrivate)
  check('E3 解除后证实拒收未落库', snapshot(restored), privateBefore)
  const restoredIn = await sendNeutral('E4 解除后乙私聊', otherId, otherName, 'PRIVATE', `你好，现在继续问候。乙 ${stamp}`, meId)
  const restoredOut = await sendNeutral('E5 解除后甲私聊', meId, meName, 'PRIVATE', `你好，已收到问候。甲 ${stamp}`, otherId)
  for (const viewer of [meId, otherId]) {
    const messages = (await privateList('E6 解除后双方独立读回', viewer)).messages
    for (const message of [ownPrivate, otherPrivate, restoredIn, restoredOut]) containsMessage('E6 私聊准确可见', messages, message)
    check('E6 两个拒收正文都没有悄悄落库', messages.some((row) =>
      (row.senderId === otherId && row.content === deniedToMe) || (row.senderId === meId && row.content === deniedToOther)), false)
  }

  if (NEGCTL !== 'no-follow') reply('F0 关注', await post('/social/follow', { requestId: rid('follow-1'), targetPlayerId: otherId }, meId))
  const friends1 = await follows('F1 关注后读回')
  check('F 关注后名单里恰好有他一次', friends1.filter((row) => row.playerId === otherId).length, 1)
  check('F2 关注名单准确带昵称', friends1.find((row) => row.playerId === otherId)?.name, otherName)
  reply('G0 重复关注', await post('/social/follow', { requestId: rid('follow-2'), targetPlayerId: otherId }, meId))
  check('G 重复关注后仍只有一条', (await follows('G1 重复关注后读回')).filter((row) => row.playerId === otherId).length, 1)
  reply('H0 取消关注', await post('/social/unfollow', { requestId: rid('unfollow'), targetPlayerId: otherId }, meId))
  check('H 取消关注后名单里没有他', (await follows('H1 取关后读回')).filter((row) => row.playerId === otherId).length, 0)

  // requireBlockTarget 不查目标是否存在：当前准确契约是允许加入、显示名回退，不能只断言非 5xx。
  const ghostId = `ghost-${stamp}`
  reply('I0 拉黑不存在的目标', await post('/social/block', { requestId: rid('block-ghost'), targetPlayerId: ghostId }, meId))
  const ghostRows = (await blocks('I1 不存在目标读回')).filter((row) => row.playerId === ghostId)
  check('I1 不存在目标也只记一条', ghostRows.length, 1)
  check('I1 不泄露内部 id 的回退名', ghostRows[0]?.name, '未知玩家')
  reply('I2 清理本轮不存在目标', await post('/social/unblock', { requestId: rid('unblock-ghost'), targetPlayerId: ghostId }, meId))
  check('I2 最终拉黑名单为空', await blocks('I2 最终独立读回'), [])

  await verifyReportCap(meId, otherId, [otherWorld, otherPrivate, restoredIn])
}

main().catch((error) => {
  if (failures === 0) failures += 1
  console.error(`[social-rel][异常] ${error.message}；未执行的后续判据不计通过`)
}).finally(() => {
  console.log(`=== 社交关系：${passes} 通过 / ${failures} 失败 / ${prerequisites} 前提不足 ===`)
  process.exitCode = failures > 0 ? 1 : prerequisites > 0 ? 2 : 0
})
