#!/usr/bin/env node
/**
 * 职责：把「一键帮助」这条路走通并钉住语义 —— `POST /social/helpAll` 一次请求处理全部可帮助项，
 * 而不是让客户端逐条发（逐条发在弱网下会「点了全部只帮到一半」，见 SocialAppService#helpAll 的注释）。
 *
 * <p><b>为什么单开一份</b>：`/social/helpAll` 在 `check-probe-endpoint-coverage` 上长期「没有任何探针碰过」。
 * 它的前置可以真造出来：联盟里 A 发起一次**真的会跑一段时间**的升级（`CityAppService` 只在
 * `finishAt > now` 时登记求助，秒完成的不登记），B 就能在 `/social/helpRequests` 里看到这条并一键帮助。
 *
 * <p><b>判据</b>：求助真的登记、一键帮助真的帮到、额度按实际 helped 扣、红点同步、重放不再扣；
 * 然后同一个帮助方再加入小队，帮助一个「只有小队、没有联盟」的新成员，钉住跨来源共用额度。
 * HelpRequestView 没有 source 字段：来源用真实组织名册证明，不编造协议字段。
 * 联盟源走 /social/helpAll，小队源走 /social/help；两次合计扣减必须等于实际 helped，
 * 加入第二种组织不重置额度，换入口重帮旧请求也不能再扣。这里不冒充「已耗尽全天额度」测试。
 *
 * <p><b>前提</b>：本轮自有、干净的 loopback dev 后端，开着 `IRONOATH_DEV_CITY_LEVEL=16` +
 * `IRONOATH_DEV_START_AMOUNT=2000000`；组织解锁/资金不足或无法造出两个有效请求退 2。
 * 一键帮助候选里混入非本轮账号时也退 2，不顺手帮助别人的请求。功能断言失败退 1。
 *
 * 用法：必填 `BACKEND_ORIGIN`（不给退 2，绝不回退 8080）。自检口 `SOCIAL_HELP_NEGCTL=skip-help`
 * 真正跳过一键帮助调用，照旧断言「帮到了」，随后退出 1；后续帮助调用也不会执行。
 */
const backendInput = process.env.BACKEND_ORIGIN
let backend
try { backend = new URL(backendInput) } catch {
  console.error('[verify-social-help-runtime] 前提不足：必填有效的 BACKEND_ORIGIN，绝不回退 8080')
  process.exit(2)
}
if (!['http:', 'https:'].includes(backend.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname)
    || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
  console.error('[verify-social-help-runtime] 前提不足：BACKEND_ORIGIN 只接受无凭据、路径和查询的 loopback HTTP(S) origin')
  process.exit(2)
}
const BASE = backend.origin
const NEGCTL = process.env.SOCIAL_HELP_NEGCTL ?? ''
if (NEGCTL !== '' && NEGCTL !== 'skip-help') {
  console.error('[verify-social-help-runtime] 前提不足：SOCIAL_HELP_NEGCTL 只支持 skip-help')
  process.exit(2)
}
const rnd = Math.random().toString(36).slice(2, 10)

let passed = 0
const failures = []

function check(label, actual, expected) {
  if (actual === expected) {
    passed += 1
    console.log(`PASS  ${label}`)
  } else {
    failures.push(label)
    console.log(`FAIL  ${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}

function checkThat(label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`PASS  ${label}`)
  } else {
    failures.push(label)
    console.log(`FAIL  ${label}${detail ? '：' + detail : ''}`)
  }
}

let seq = 0
const rid = (tag) => `sh-${tag}-${rnd}-${++seq}`

async function call(method, path, body, playerId) {
  const res = await fetch(BASE + path, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/json', 'X-Player-Id': playerId ?? '' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  })
  let json = null
  try { json = await res.json() } catch (e) { json = { parseError: String(e) } }
  return { http: res.status, code: json?.code, msg: json?.msg, detail: json?.detail, data: json?.data }
}

function prerequisite(detail) {
  console.log(`=== 前提不足（不是功能通过）：${detail} ===`)
  return finish(2)
}

function responseOk(label, out) {
  check(`${label} HTTP 200`, out?.http, 200)
  check(`${label} code 0`, out?.code, 0)
  return out?.http === 200 && out?.code === 0
}

function sameDay(label, now, firstNow) {
  const valid = Number.isSafeInteger(now) && now > 0
  checkThat(`${label} 带有效 serverNow`, valid, `serverNow=${now}`)
  if (!valid) return false
  // DayKey.businessDateOf：UTC+8 再减 4 小时，即北京时间 04:00 日切；不是 UTC 零点。
  const businessDate = ms => new Date(ms + (8 - 4) * 60 * 60 * 1000).toISOString().slice(0, 10)
  if (firstNow !== undefined && businessDate(now) !== businessDate(firstNow)) {
    return prerequisite('构造跨来源场景时跨了北京时间 04:00 日切，请在同一业务日重跑')
  }
  return true
}

async function board(playerId, label, firstNow) {
  const out = await call('GET', '/social/helpRequests', undefined, playerId)
  if (!responseOk(label, out)) return null
  const data = out.data
  const valid = Array.isArray(data?.requests)
    && data.requests.every(r => r && typeof r.requestId === 'string' && r.requestId.length > 0
      && typeof r.fromPlayerId === 'string' && typeof r.alreadyHelped === 'boolean'
      && Number.isSafeInteger(r.helpedCount) && r.helpedCount >= 0)
    && Number.isSafeInteger(data.helpRemainingToday) && data.helpRemainingToday >= 0
    && Number.isSafeInteger(data.pendingHelps) && data.pendingHelps >= 0
  checkThat(`${label} 列表及额度字段完整（缺字段不算通过）`, valid, JSON.stringify(data))
  if (!valid || !sameDay(label, data.serverNow, firstNow)) return null
  return data
}

function ownedCandidates(data, allowedIds) {
  // 生产 helpBoard 当前遍历全服请求，不按盟/队筛选。没有干净输入就拒绝 helpAll，不能帮到别人的账号。
  const foreign = data.requests.filter(r => !r.alreadyHelped && !allowedIds.includes(r.requestId))
  if (foreign.length > 0) prerequisite(`一键帮助候选混入 ${foreign.length} 条非本轮请求，需要干净的自有后端`)
}

async function newPlayer(tag) {
  const out = await call('POST', '/player/init', {
    requestId: rid('init-' + tag),
    deviceId: `sh-dev-${tag}-${rnd}`,
    nickName: `sh${tag}`.slice(0, 12),
    clientTime: Date.now(),
    wxCode: '',
  }, '')
  if (!responseOk(`建号 ${tag}`, out)) return null
  const playerId = out.data?.playerId
  checkThat(`建号 ${tag} 带 playerId`, typeof playerId === 'string' && playerId.length > 0, `playerId=${playerId}`)
  return typeof playerId === 'string' && playerId.length > 0 ? playerId : null
}

async function produceRequest(playerId, label) {
  const city = await call('GET', '/city/list', undefined, playerId)
  if (!responseOk(`${label} 城内列表`, city)) return null
  checkThat(`${label} 建筑列表完整`, Array.isArray(city.data?.buildings), JSON.stringify(city.data))
  if (!Array.isArray(city.data?.buildings) || !sameDay(label, city.data.serverNow)) return null
  const targets = city.data.buildings.filter(b => b && typeof b.configId === 'string')
  const blocked = []
  for (const target of targets) {
    const upgraded = await call('POST', '/city/upgrade', {
      requestId: rid('upgrade'),
      configId: target.configId,
      gridX: target.gridX ?? null,
      gridY: target.gridY ?? null,
    }, playerId)
    // ErrorCode：等级/满级/队列/升级中/前置/资源不足。拒绝不会造求助，换下一栋现有建筑。
    if (upgraded.http === 200 && [3000, 3002, 3003, 3004, 3005, 3006].includes(upgraded.code)) {
      blocked.push(`${target.configId}:${upgraded.code}`)
      continue
    }
    if (!responseOk(`${label} 真升级`, upgraded)) return null
    const finishAt = upgraded.data?.finishAt
    checkThat(`${label} 升级带完成时刻`, Number.isSafeInteger(finishAt) && finishAt >= 0, `finishAt=${finishAt}`)
    if (!Number.isSafeInteger(finishAt) || finishAt < 0) return null
    // CityUpgradeResp 没有 serverNow；使用刚读到的 CityListResp 时钟，不编造不存在的字段。
    if (finishAt <= city.data.serverNow) return prerequisite(`${label} 升级秒完成，无法构造有效求助`)
    return { finishAt }
  }
  return prerequisite(`${label} 没有可升级的现有建筑（${blocked.join(', ') || '建筑为空'}），需要合适的 dev 输入`)
}

function producedRow(data, playerId, upgrade, label) {
  if (upgrade.finishAt <= data.serverNow) return prerequisite(`${label} 求助在帮助前已到期，需要足够长的升级`)
  const rows = data.requests.filter(r => r.fromPlayerId === playerId)
  check(`${label} 真实生产者恰有一条求助（不是空跑）`, rows.length, 1)
  const row = rows[0]
  check(`${label} 还没帮过`, row?.alreadyHelped, false)
  checkThat(`${label} 带服务端目标描述`, typeof row?.targetDesc === 'string' && row.targetDesc.length > 0,
    `targetDesc=${JSON.stringify(row?.targetDesc)}`)
  if (!row || rows.length !== 1 || row.alreadyHelped !== false || !row.targetDesc) return null
  checkThat(`${label} 剩余时长字段有效`, Number.isSafeInteger(row.remainingSeconds) && row.remainingSeconds >= 0,
    `remainingSeconds=${row.remainingSeconds}`)
  if (!Number.isSafeInteger(row.remainingSeconds) || row.remainingSeconds < 0) return null
  if (row.remainingSeconds === 0) return prerequisite(`${label} 求助不足一秒，无法可靠完成帮助与重放`)
  return row
}

function expectHelp(label, out, expectedHelped, beforeRemaining, firstNow) {
  const start = failures.length
  responseOk(label, out)
  const data = out?.data
  check(`${label} 真的帮到预期条数`, data?.helped, expectedHelped)
  checkThat(`${label} 扣减字段是非负整数`, Number.isSafeInteger(data?.helped) && data.helped >= 0
    && Number.isSafeInteger(data?.helpRemainingToday) && data.helpRemainingToday >= 0, JSON.stringify(data))
  check(`${label} 额度按实际 helped 扣`, data?.helpRemainingToday, beforeRemaining - data?.helped)
  checkThat(`${label} 加速比例符合实际帮助`, Number.isSafeInteger(data?.speedupGranted)
    && (expectedHelped > 0 ? data.speedupGranted > 0 : data.speedupGranted === 0), `speedupGranted=${data?.speedupGranted}`)
  check(`${label} 帮助后红点清零`, data?.pendingHelps, 0)
  sameDay(label, data?.serverNow, firstNow)
  return failures.length === start
}

async function main() {
  console.log(`=== 一键帮助：后端 ${BASE}${NEGCTL ? `，负控=${NEGCTL}` : ''} ===`)
  const giver = await newPlayer('give')
  const taker = await newPlayer('take')
  if (!giver || !taker) return finish()
  checkThat('A 两个真号不同人', giver !== taker, `${giver} / ${taker}`)
  if (failures.length) return finish()

  // A：只有联盟关系的第一来源；先不建小队，避免把两个来源混在同一条请求上。
  const created = await call('POST', '/alliance/create', {
    requestId: rid('create'),
    name: `帮${rnd}`,
    tag: ('H' + rnd).slice(0, 4).toUpperCase(),
  }, taker)
  if (created.http === 200 && [10013, 10014, 10016].includes(created.code)) {
    return prerequisite(`建盟门槛/资金不足或名称冲突：${created.detail ?? created.msg}；需要 dev 等级与资源输入`)
  }
  if (!responseOk('A 建盟', created)) return finish()
  const allianceId = created.data?.alliance?.id
  checkThat('A 建盟有 allianceId', typeof allianceId === 'string' && allianceId.length > 0, `allianceId=${allianceId}`)
  if (!allianceId) return finish()
  const applied = await call('POST', '/alliance/apply', { requestId: rid('apply'), allianceId }, giver)
  if (!responseOk('A 成员申请', applied)) return finish()
  const approved = await call('POST', '/alliance/review', { requestId: rid('review'), applicantId: giver, approve: true }, taker)
  if (!responseOk('A 盟主审核', approved)) return finish()
  const ally = await call('GET', '/social/summary', undefined, giver)
  if (!responseOk('A 帮助方组织状态', ally)) return finish()
  check('A 帮助方确实在同盟', ally.data?.alliance?.id, allianceId)
  check('A 被帮助方确实在同盟', approved.data?.alliance?.id, allianceId)
  check('A 帮助方尚无小队', ally.data?.squad, null)
  check('A 第一来源没有小队', approved.data?.squad, null)
  if (failures.length) return finish()

  const upgrade = await produceRequest(taker, 'B 联盟源')
  if (!upgrade) return finish()
  const before = await board(giver, 'C 帮助前')
  if (!before) return finish()
  const mine = producedRow(before, taker, upgrade, 'C 联盟源')
  if (!mine || failures.length) return finish()
  ownedCandidates(before, [mine.requestId])
  if (before.helpRemainingToday < 2) return prerequisite('当天剩余额度不足两次，无法完成两个来源的正链路')
  check('C 联盟源帮助前红点为一条', before.pendingHelps, 1)
  if (failures.length) return finish()

  // D：负控在调用之前分支；缺失结果照旧接受正向断言，不构造假回执。
  const helped = NEGCTL === 'skip-help' ? null
    : await call('POST', '/social/helpAll', { requestId: rid('helpAll') }, giver)
  const firstOk = expectHelp('D 联盟一键帮助', helped, 1, before.helpRemainingToday, before.serverNow)
  if (NEGCTL === 'skip-help') {
    const unchanged = await board(giver, 'D 负控跳过后', before.serverNow)
    if (unchanged) {
      check('D 负控没有扣帮助额度', unchanged.helpRemainingToday, before.helpRemainingToday)
      const row = unchanged.requests.find(r => r.requestId === mine.requestId)
      check('D 负控没有帮助目标', row?.alreadyHelped, false)
      check('D 负控没有增加目标帮助次数', row?.helpedCount, mine.helpedCount)
    }
    return finish() // 必须退 1；绝不落到重放或第二来源的真实帮助调用。
  }
  if (!firstOk) return finish()

  // E：新 requestId 重放仍不能帮第二遍；helpAll 的候选已空，skipped 可以是 0。
  const after = await board(giver, 'E 帮助后', before.serverNow)
  if (!after) return finish()
  ownedCandidates(after, [mine.requestId])
  check('E 列表额度与一键帮助回执一致', after.helpRemainingToday, helped.data.helpRemainingToday)
  const rowAfter = after.requests.find(r => r.requestId === mine.requestId)
  checkThat('E 原求助已消失或已帮', rowAfter === undefined || rowAfter.alreadyHelped === true, JSON.stringify(rowAfter))
  if (failures.length) return finish()
  const again = await call('POST', '/social/helpAll', { requestId: rid('helpAll') }, giver)
  if (!expectHelp('E 一键帮助重放', again, 0, after.helpRemainingToday, before.serverNow)) return finish()

  // F：同一个帮助方加入小队，第二个生产者只有小队、没有联盟。
  const squadmate = await newPlayer('squad')
  if (!squadmate) return finish()
  check('F 三个真号互不相同', new Set([giver, taker, squadmate]).size, 3)
  if (failures.length) return finish()
  const squad = await call('POST', '/squad/create', { requestId: rid('squad-create'), name: `助${rnd}` }, giver)
  if (squad.http === 200 && [10004, 10006].includes(squad.code)) {
    return prerequisite(`小队未解锁或名称冲突：${squad.detail ?? squad.msg}`)
  }
  if (!responseOk('F 建小队', squad)) return finish()
  const squadId = squad.data?.squad?.id
  checkThat('F 建队有 squadId', typeof squadId === 'string' && squadId.length > 0, `squadId=${squadId}`)
  if (!squadId) return finish()
  const joined = await call('POST', '/squad/join', { requestId: rid('squad-join'), squadId }, squadmate)
  if (!responseOk('F 第二来源入队', joined)) return finish()
  const both = await call('GET', '/social/summary', undefined, giver)
  if (!responseOk('F 帮助方双组织状态', both)) return finish()
  check('F 帮助方保留同一个联盟', both.data?.alliance?.id, allianceId)
  check('F 帮助方在新小队', both.data?.squad?.id, squadId)
  check('F 第二来源确实在同一小队', joined.data?.squad?.id, squadId)
  check('F 第二来源没有联盟（不是同一盟换个称呼）', joined.data?.alliance, null)
  if (!sameDay('F 双组织状态', both.data?.serverNow, before.serverNow)) return finish()
  check('F 加入第二种组织没有重置额度', both.data?.helpRemainingToday, helped.data.helpRemainingToday)
  if (failures.length) return finish()

  const squadUpgrade = await produceRequest(squadmate, 'G 小队源')
  if (!squadUpgrade) return finish()
  const second = await board(giver, 'G 第二来源帮助前', before.serverNow)
  if (!second) return finish()
  const squadRow = producedRow(second, squadmate, squadUpgrade, 'G 小队源')
  if (!squadRow || failures.length) return finish()
  ownedCandidates(second, [mine.requestId, squadRow.requestId])
  checkThat('G 两个来源是不同请求', squadRow.requestId !== mine.requestId)
  check('G 第二来源沿用联盟帮助后的额度', second.helpRemainingToday, helped.data.helpRemainingToday)
  check('G 第二来源可帮助红点为一条', second.pendingHelps, 1)
  if (failures.length) return finish()
  const squadHelp = await call('POST', '/social/help', { requestId: rid('squad-help'), helpRequestId: squadRow.requestId }, giver)
  if (!expectHelp('G 小队单条帮助', squadHelp, 1, second.helpRemainingToday, before.serverNow)) return finish()
  const totalHelped = helped.data.helped + squadHelp.data.helped
  check('G 跨来源合计额度减少等于实际 helped 之和', before.helpRemainingToday - squadHelp.data.helpRemainingToday, totalHelped)
  if (failures.length) return finish()

  // H：跨入口重帮联盟旧请求、再一键帮助，两个来源都不能被重复记账。
  const directReplay = await call('POST', '/social/help', { requestId: rid('old-alliance'), helpRequestId: mine.requestId }, giver)
  if (!expectHelp('H 换入口重帮联盟请求', directReplay, 0, squadHelp.data.helpRemainingToday, before.serverNow)) return finish()
  const finalBoard = await board(giver, 'H 双来源帮助后', before.serverNow)
  if (!finalBoard) return finish()
  ownedCandidates(finalBoard, [mine.requestId, squadRow.requestId])
  check('H 列表沿用共同额度', finalBoard.helpRemainingToday, squadHelp.data.helpRemainingToday)
  for (const id of [mine.requestId, squadRow.requestId]) {
    const row = finalBoard.requests.find(r => r.requestId === id)
    checkThat('H 已帮来源消失或标记已帮', row === undefined || row.alreadyHelped === true, `requestId=${id}`)
  }
  if (failures.length) return finish()
  const allReplay = await call('POST', '/social/helpAll', { requestId: rid('both-replay') }, giver)
  expectHelp('H 双来源一键重放', allReplay, 0, finalBoard.helpRemainingToday, before.serverNow)
  check('H 最终共同额度仍只扣实际帮助总数', allReplay.data?.helpRemainingToday, before.helpRemainingToday - totalHelped)
  return finish()
}

function finish(prerequisiteCode = 0) {
  console.log(`\n=== 一键帮助：${passed} 通过 / ${failures.length} 失败 ===`)
  if (prerequisiteCode !== 0) {
    process.exit(failures.length === 0 ? prerequisiteCode : 1)
  }
  process.exitCode = failures.length === 0 ? prerequisiteCode : 1
}

main().catch(err => {
  console.error('[verify-social-help-runtime] 崩了：' + (err && err.stack ? err.stack : err))
  process.exit(1)
})
