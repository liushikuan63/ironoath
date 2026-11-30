import { gateBattleOutcome } from './war-probe-preconditions.mjs'

const T1 = 'unit_infantry_t1'
const HEROES = ['hero_ssr_01', 'hero_ssr_02', 'hero_ssr_03']
const COST_FIELDS = [['IRON', 'trainCostIron'], ['GRAIN', 'trainCostGrain'], ['WOOD', 'trainCostWood']]

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

export function validateWarOwner({ owner, backend, sessionId, opsToken }) {
  const origin = new URL(backend)
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  requireValue(origin.origin === backend && origin.protocol === 'http:'
    && origin.hostname === '127.0.0.1' && Number(origin.port) > 0,
  'WAR_REAL backend must be an explicit http://127.0.0.1:port origin')
  requireValue(owner?.storage === 'memory' && owner.newUidOnly === true
    && Number.isSafeInteger(owner.pid) && owner.pid > 0
    && owner.port === Number(origin.port)
    && Number.isFinite(owner.timeSpeed) && owner.timeSpeed >= 50,
  'WAR_REAL owner must identify the matching live memory/newUID port, PID and dev speed')
  requireValue(typeof sessionId === 'string' && owner.sessionId === sessionId
    && ((owner.host === 'claude-desktop' && new RegExp(`^local_${uuid}$`, 'i').test(sessionId))
      || (owner.host === 'codex' && new RegExp(`^${uuid}$`, 'i').test(sessionId))),
  'WAR_REAL owner host/session differs from the explicitly supplied current session')
  requireValue(typeof opsToken === 'string' && opsToken.trim().length > 0,
    'WAR_REAL_OPS_TOKEN must be explicitly supplied; no default token is allowed')
  return owner
}

export function warGatePlan(worldTargets, global, units) {
  const values = new Map(global.rows.map((row) => [row.id, row.value]))
  const positive = (id) => {
    const value = values.get(id)
    requireValue(Number.isSafeInteger(value) && value > 0, `Invalid global ${id}`)
    return value
  }
  const gateCount = positive('WAR_GATE_COUNT')
  const gates = worldTargets.rows.filter((row) => row.kind === 'GATE')
    .map(({ id, x, y, defenderId }) => ({ id, x, y, defenderId }))
    .sort((a, b) => a.id.localeCompare(b.id))
  requireValue(gates.length === gateCount, 'Configured GATE count differs from WAR_GATE_COUNT')
  const ids = new Set()
  const coords = new Set()
  for (const gate of gates) {
    requireValue(typeof gate.id === 'string' && gate.id.length > 0 && !ids.has(gate.id)
      && Number.isSafeInteger(gate.x) && gate.x >= 0 && Number.isSafeInteger(gate.y) && gate.y >= 0
      && !coords.has(`${gate.x},${gate.y}`) && typeof gate.defenderId === 'string'
      && gate.defenderId.length > 0, 'Invalid or duplicate configured GATE')
    ids.add(gate.id)
    coords.add(`${gate.x},${gate.y}`)
  }
  const unit = units.rows.find((row) => row.id === T1)
  requireValue(unit && Number.isSafeInteger(unit.trainTimeSec) && unit.trainTimeSec > 0
    && COST_FIELDS.every(([, key]) => Number.isSafeInteger(unit[key]) && unit[key] >= 0),
  'Configured T1 training time/cost is missing')
  const members = positive('RALLY_MAX_SIZE_NATION')
  const prepareSeconds = positive('RALLY_PREPARE_MAX_SECONDS')
  requireValue(members === 50 && prepareSeconds % 60 === 0,
    'The real-circle fixture requires the configured 50-member national rally and whole prepare minutes')
  return { gates, unit, members, prepareMinutes: prepareSeconds / 60,
    trainBatchMax: positive('TRAIN_BATCH_MAX'), starMax: positive('HERO_STAR_MAX'),
    durationSec: positive('WAR_DURATION_MINUTES') * 60 }
}

export function serverDelayMs(finishAt, serverNow, speed) {
  requireValue(Number.isSafeInteger(finishAt) && Number.isSafeInteger(serverNow)
    && Number.isFinite(speed) && speed > 0, 'Missing authoritative clock/deadline')
  return Math.ceil(Math.max(0, finishAt - serverNow) / speed)
}

export function trainingBatch({ owned, target, troopCap, batchMax, resources, unit }) {
  requireValue([owned, target, troopCap, batchMax].every(Number.isSafeInteger)
    && owned >= 0 && target > owned && target <= troopCap && batchMax > 0,
  'Invalid real training target or troop capacity')
  let count = Math.min(target - owned, batchMax)
  for (const [type, field] of COST_FIELDS) {
    const cost = unit[field]
    requireValue(Number.isSafeInteger(cost) && cost >= 0, `Invalid ${field}`)
    if (!cost) continue
    const row = resources[type]
    requireValue(row && Number.isSafeInteger(row.current) && row.current >= 0
      && Number.isSafeInteger(row.cap) && row.cap > 25, `Missing ${type} storage receipt`)
    count = Math.min(count, Math.floor(Math.max(row.current, row.cap - 25) / cost))
  }
  requireValue(count > 0, 'Storage cannot legally fund one T1 training batch')
  const rewards = []
  for (const [type, field] of COST_FIELDS) {
    if (!unit[field]) continue
    const row = resources[type]
    const deficit = Math.max(0, count * unit[field] - row.current)
    requireValue(deficit <= Math.max(0, row.cap - row.current - 25),
      `Training refill would overflow ${type} storage`)
    if (deficit) rewards.push({ type: 'RESOURCE', id: type, count: deficit, name: type })
  }
  return { count, rewards }
}

export function gateCaptureState({ war, warStartedAt, nationId, gate, rallyId, march, previous }) {
  requireValue(war?.hasWar === true && war.startedAt === warStartedAt
    && war.preparationAbandoned !== true && ['PREPARATION', 'SIEGE'].includes(war.phase),
  'Gate battle left its original active War')
  const held = war.scores?.find((row) => row.nationId === nationId)?.gatesHeld
  requireValue(Number.isSafeInteger(held) && held >= previous && held <= previous + 1,
    'Unexpected War gate-count receipt')
  if (!march) return 'PENDING'
  requireValue(march.rallyId === rallyId && march.targetId === gate.id,
    'Gate battle March belongs to a different rally or target')
  return gateBattleOutcome({ marchStatus: march.status, previousGateCount: previous, currentGateCount: held })
}

async function mapLimit(values, limit, fn) {
  const results = new Array(values.length)
  let index = 0
  let error = null
  await Promise.all(Array.from({ length: Math.min(values.length, limit) }, async () => {
    while (!error && index < values.length) {
      const current = index++
      try { results[current] = await fn(values[current], current, () => error !== null) }
      catch (cause) { error ??= cause }
    }
  }))
  if (error) throw error
  return results
}

export async function captureWarGates({ plan, attacker, nationId, warStartedAt, call, initPlayer,
  rid, waitUntil, speed, opsToken, log }) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const requireOk = (label, response) => {
    requireValue(response?.http === 200 && response.code === 0,
      `${label}: http=${response?.http} code=${response?.code} ${response?.detail ?? response?.msg ?? ''}`)
    return response.data
  }
  const read = async (endpoint, player) => requireOk(endpoint, await call('GET', endpoint, undefined, player))
  const post = async (endpoint, body, player, headers) => requireOk(endpoint,
    await call('POST', endpoint, { requestId: rid('gate'), ...body }, player, headers))
  const mail = async (player, rewards) => {
    await post('/ops/mail/send', { playerId: player.playerId, title: '隔离真实争关养成夹具',
      text: '仅自有memory新UID；兵力由正常训练生产，资源补给不超过仓储空位。',
      actor: 'tools/verify-war-real-battle', rewards }, undefined, { 'X-Ops-Token': opsToken })
    await post('/mail/claimAll', {}, player)
  }
  const readWar = async () => {
    const war = await read('/nation/war', attacker)
    requireValue(war.hasWar === true && war.startedAt === warStartedAt
      && war.gateCount === plan.gates.length && war.preparationAbandoned !== true,
    'Real gate fixture no longer reads its original configured War')
    return war
  }
  const army = (player) => read('/army/list', player)
  const unitOf = (state) => state.units?.find((row) => row.unitId === T1)
  const waitTraining = async (player, state, stopped) => {
    const unit = unitOf(state)
    const waitMs = serverDelayMs(unit?.finishAt, state.serverNow, speed)
    const deadline = Date.now() + Math.ceil(waitMs * 1.25) + 30_000
    let current = state
    while ((unitOf(current)?.training ?? 0) > 0) {
      requireValue(Date.now() <= deadline, `Real training did not finish for ${player.playerId}`)
      const remaining = serverDelayMs(unitOf(current).finishAt, current.serverNow, speed)
      await sleep(Math.min(5000, Math.max(100, remaining + 25)))
      requireValue(!stopped(), 'Other real training failed; stop the remaining synthetic roster')
      current = await army(player)
    }
    return current
  }
  const trainTo = async (player, target, stopped) => {
    requireValue(!stopped(), 'Other real training failed; skip further synthetic preparation')
    let state = await army(player)
    while ((unitOf(state)?.count ?? 0) < target || (unitOf(state)?.training ?? 0) > 0) {
      requireValue(!stopped(), 'Other real training failed; skip further synthetic training')
      const unit = unitOf(state)
      requireValue(unit?.unlocked === true, `T1 unavailable for ${player.playerId}`)
      if (unit.training > 0) { state = await waitTraining(player, state, stopped); continue }
      const resources = Object.fromEntries((await read('/resource/detail', player)).resources
        .map((row) => [row.type, row]))
      const batch = trainingBatch({ owned: unit.count, target, troopCap: state.troopCap,
        batchMax: plan.trainBatchMax, resources, unit: plan.unit })
      if (batch.rewards.length) {
        await mail(player, batch.rewards)
        const after = Object.fromEntries((await read('/resource/detail', player)).resources
          .map((row) => [row.type, row]))
        for (const reward of batch.rewards) {
          requireValue(after[reward.id]?.current >= reward.count + resources[reward.id].current
            && after[reward.id].current <= after[reward.id].cap,
          `Capacity-bounded ${reward.id} refill was not received`)
        }
      }
      const trained = await post('/army/train', { unitId: T1, count: batch.count }, player)
      log('REAL_TRAIN_QUEUED', { playerId: player.playerId, count: batch.count,
        finishAt: trained.finishAt, estimatedRealSeconds:
          Math.ceil(serverDelayMs(trained.finishAt, trained.serverNow, speed) / 1000) })
      state = await army(player)
      if ((unitOf(state)?.training ?? 0) > 0) state = await waitTraining(player, state, stopped)
      requireValue((unitOf(state)?.count ?? 0) >= unit.count + batch.count,
        `Normal training failed to deliver ${batch.count} T1 for ${player.playerId}`)
    }
    return state
  }
  const ensureBarracks = async (player) => {
    if (unitOf(await army(player))?.unlocked) return
    let placed = false
    let last = null
    for (const [gridX, gridY] of [[3, 3], [4, 4], [2, 2], [5, 5], [0, 0], [6, 6], [7, 3], [3, 7]]) {
      last = await call('POST', '/city/upgrade', {
        requestId: rid('gate-barracks'), configId: 'barracks', gridX, gridY }, player)
      if (last.http === 200 && last.code === 0) { placed = true; break }
    }
    requireValue(placed, `No legal barracks cell for ${player.playerId}: ${last?.code} ${last?.detail ?? last?.msg}`)
    requireValue(await waitUntil(async () => unitOf(await army(player))?.unlocked === true,
      90_000, 1000, 'real gate barracks completion'), `Barracks did not unlock for ${player.playerId}`)
  }
  const prepareHeroes = async (player, captain) => {
    const rewards = HEROES.map((id) => ({ type: 'HERO', id, count: 1, name: id }))
    rewards.push({ type: 'ITEM', id: 'item_hero_exp_l', count: 165, name: 'item_hero_exp_l' })
    if (captain) rewards.push({ type: 'ITEM', id: 'item_mat_hero_frag_ssr', count: 480,
      name: 'item_mat_hero_frag_ssr' })
    await mail(player, rewards)
    for (const heroId of HEROES) {
      const leveled = await post('/hero/levelUp', { heroId,
        expItems: [{ itemId: 'item_hero_exp_l', count: 55 }] }, player)
      requireValue(leveled.hero?.level === 100, `Normal hero levelUp did not reach 100: ${heroId}`)
      if (captain) {
        for (let star = 2; star <= plan.starMax; star++) {
          const starred = await post('/hero/starUp', { heroId }, player)
          requireValue(starred.hero?.star === star, `Normal hero starUp did not reach ${star}: ${heroId}`)
        }
      }
    }
    await post('/hero/lineup', { presetIndex: 0, main: HEROES[1], sub1: HEROES[0], sub2: HEROES[2] }, player)
  }
  const returnMarch = async (march) => {
    if (march.status === 'STATIONED') await post('/world/recall', { marchId: march.marchId }, attacker)
    const first = await read('/world/marches', attacker)
    const current = first.marches.find((row) => row.marchId === march.marchId)
    const duration = current?.returnArriveAt == null ? 120_000
      : serverDelayMs(current.returnArriveAt, current.serverNow, speed) + 30_000
    requireValue(await waitUntil(async () => (await read('/world/marches', attacker)).marches
      .every((row) => row.marchId !== march.marchId), duration, 500, 'real gate army return'),
    `Gate army did not return from ${march.targetId}`)
  }

  requireValue((await readWar()).phase === 'PREPARATION', 'Gate fixture must start in PREPARATION')
  requireValue(await waitUntil(async () => (await read('/world/marches', attacker)).marches.length === 0,
    180_000, 1000, 'prior real PvP army return'), 'Prior PvP army did not return before gate training')
  const added = await mapLimit(Array.from({ length: plan.members - 1 }), 8, async (_, index) => {
    const player = await initPlayer(`wargate-${String(index + 1).padStart(2, '0')}`)
    requireValue(player?.cityLevel === 16 && player.token && player.playerId, 'Gate member newUID initialization failed')
    return player
  })
  const players = [attacker, ...added]
  requireValue(new Set(players.map((player) => player.playerId)).size === plan.members
    && new Set(players.map((player) => player.deviceId)).size === plan.members,
  'Gate fixture must contain 50 distinct new player/device identities')
  await mapLimit(players, 8, async (player) => {
    await prepareHeroes(player, player.playerId === attacker.playerId)
    await ensureBarracks(player)
  })
  const groupA = players.slice(0, 30)
  const groupB = players.slice(30)
  const leaderSummary = await read('/social/summary', attacker)
  const allianceA = leaderSummary.alliance?.id
  requireValue(allianceA && leaderSummary.nationId === nationId, 'Original attacker alliance/nation is missing')
  const runTag = String(Date.now() % 1_000_000).padStart(6, '0')
  await post('/alliance/create', { name: `争关盟${runTag}`, tag: `G${runTag.slice(-3)}` }, groupB[0])
  const allianceB = (await read('/social/summary', groupB[0])).alliance?.id
  requireValue(allianceB && allianceB !== allianceA, 'Second synthetic alliance was not created')
  for (const [group, allianceId] of [[groupA, allianceA], [groupB, allianceB]]) {
    for (const member of group.slice(1)) {
      await post('/alliance/apply', { allianceId }, member)
      await post('/alliance/review', { applicantId: member.playerId, approve: true }, group[0])
    }
    requireValue((await read('/social/summary', group[0])).alliance?.memberCount === group.length,
      'Synthetic alliance membership count differs from its roster')
  }
  await post('/nation/join', { nationId }, groupB[0])
  await mapLimit(players, 8, async (player) => requireValue(
    (await read('/social/summary', player)).nationId === nationId, 'Gate member belongs to another nation'))
  const caps = await mapLimit(players, 8, async (player) => (await army(player)).troopCap)
  requireValue(caps.every((cap) => Number.isSafeInteger(cap) && cap >= 3000),
    'Real gate circle preparation did not provide the required troop capacities')
  const ordinaryCount = Math.min(...caps.slice(1))
  const targets = players.map((_, index) => index === 0 ? caps[0] : ordinaryCount)
  log('GATE_ROSTER_READY', { members: players.length, allianceSizes: [groupA.length, groupB.length],
    captainTroops: targets[0], memberTroops: ordinaryCount, timeSpeed: speed,
    initialTrainingRealSeconds: Math.ceil(Math.max(...targets) * plan.unit.trainTimeSec / speed) })
  await mapLimit(players, plan.members, (player, index, stopped) => trainTo(player, targets[index], stopped))
  log('GATE_ARMY_READY', { members: players.length, total: targets.reduce((sum, count) => sum + count, 0) })
  const captures = []
  let lastMarch = null
  for (const gate of plan.gates) {
    const before = await readWar()
    requireValue(before.phase === 'PREPARATION'
      && before.scores.find((row) => row.nationId === nationId)?.gatesHeld === captures.length,
    'War left the expected preparation/gate state before a real rally')
    const start = await post('/rally/nation', { targetCoord: { x: gate.x, y: gate.y },
      targetType: 'STRATEGIC_TARGET', maxMembers: plan.members, prepareMinutes: plan.prepareMinutes,
      troops: [{ unitId: T1, count: targets[0] }], heroes: [HEROES[1]] }, attacker)
    const rallyId = start.rally?.rallyId
    requireValue(typeof rallyId === 'string' && rallyId.length > 0, 'National rally omitted rallyId')
    await mapLimit(added, 12, (player) => post('/rally/join', { rallyId,
      troops: [{ unitId: T1, count: ordinaryCount }], heroes: [HEROES[1]] }, player))
    const joined = (await read(`/rally?rallyId=${encodeURIComponent(rallyId)}`, attacker)).rally
    requireValue(joined?.members?.length === plan.members && joined.joinedCount === plan.members
      && joined.totalTroops === targets.reduce((sum, count) => sum + count, 0),
    'National rally did not retain all 50 real troop commitments')
    log('GATE_RALLY_JOINED', { gate: gate.id, rallyId, members: joined.joinedCount,
      troops: joined.totalTroops, departAt: joined.departAt, serverNow: joined.serverNow })
    const departureWait = serverDelayMs(joined.departAt, joined.serverNow, speed) + 30_000
    const marched = await waitUntil(async () => {
      await read(`/rally?rallyId=${encodeURIComponent(rallyId)}`, attacker)
      const marches = await read('/world/marches', attacker)
      return marches.marches.find((row) => row.rallyId === rallyId) ?? null
    }, departureWait, 500, `real national rally departure ${gate.id}`)
    requireValue(marched, `National rally did not produce a real March for ${gate.id}`)
    const battleWait = serverDelayMs(marched.arriveAt, marched.serverNow, speed) + 120_000
    const captured = await waitUntil(async () => {
      const state = await read('/world/marches', attacker)
      const march = state.marches.find((row) => row.rallyId === rallyId)
      const war = await readWar()
      const result = gateCaptureState({ war, warStartedAt, nationId, gate, rallyId, march,
        previous: captures.length })
      requireValue(result !== 'NO_CAPTURE',
        `Real gate battle failed: ${gate.id} status=${march?.status} phase=${war.phase}`)
      return result === 'CAPTURED' ? { march, war } : null
    }, battleWait, 250, `real gate combat/capture ${gate.id}`)
    requireValue(captured, `Real gate battle/capture timed out: ${gate.id}`)
    captures.push({ gateId: gate.id, rallyId, marchId: captured.march.marchId,
      status: captured.march.status, gatesHeld: captures.length + 1 })
    lastMarch = captured.march
    log('GATE_CAPTURED', captures.at(-1))
    if (captures.length < plan.gates.length) {
      await returnMarch(lastMarch)
      await mapLimit(players, plan.members, (player, index, stopped) => trainTo(player, targets[index], stopped))
    }
  }
  const siege = await readWar()
  requireValue(siege.phase === 'SIEGE' && siege.remainingSec > 0
    && siege.durationSec === plan.durationSec && siege.remainingSec <= siege.durationSec
    && siege.scores.find((row) => row.nationId === nationId)?.gatesHeld === plan.gates.length,
  'All real gate captures did not visibly enter the original non-abandoned SIEGE')
  log('REAL_SIEGE_ENTERED', { warStartedAt, gatesHeld: captures.length,
    remainingSec: siege.remainingSec, durationSec: siege.durationSec, serverNow: siege.serverNow })
  return { siege, captures, returnHome: () => returnMarch(lastMarch) }
}
