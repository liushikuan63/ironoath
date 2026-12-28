/**
 * 职责：StagePanel 的单测 —— B09 §三（挑战/结算）、§6（扫荡）、验收 1（失败不扣体力）、
 * 验收 9（10 次扫荡 1 次请求）。
 * 依赖：node:test / node:assert。
 *
 * <p>重点盯两类错误：
 * <ol>
 *   <li><b>从星数总数反推达成情况</b>。三星是三个独立条件之和，2 星可能是「通关+限时」
 *       而不是「通关+无损」。反推会告诉玩家一个假消息，比不显示更糟</li>
 *   <li><b>静默失败</b>。未解锁不给原因、扫荡少扫了不说明、失败扣没扣体力不说清 ——
 *       这三种情况玩家都会理解成 bug 或者被偷扣</li>
 * </ol>
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildChallengeSummary, buildStageList, buildStageRow, buildSweepSummary,
  mechanicText, restrictionText, starConditionText, starText,
} from '../assets/scripts/game/stage/StagePanel'
import type {
  BossMechanic, ChallengeStageResp, StageEntry, StageListResp, StageReward, SweepResp, UnitRestriction,
} from '../assets/scripts/net/generated/StageProtocol'

function progress(stars: number, bestRounds: number, clearedAt: number,
  conditions: Pick<StageEntry['progress'], 'cleared' | 'noLoss' | 'withinRounds'> = {
    cleared: false, noLoss: false, withinRounds: false,
  }): StageEntry['progress'] {
  return { stageId: 'stage_01_01', stars, ...conditions, bestRounds, clearedAt, sweepCount: 0 }
}

function entry(overrides: Partial<StageEntry> = {}): StageEntry {
  return {
    stageId: 'stage_01_01',
    chapterId: 'chapter_01',
    stageNo: 1,
    name: '边境哨站',
    staminaCost: 6,
    roundLimit: 8,
    unitRestriction: 'NONE',
    bossMechanic: 'NONE',
    unlocked: true,
    lockedReason: null,
    attempted: false,
    progress: progress(0, 0, 0),
    ...overrides,
  }
}

function listResp(stages: StageEntry[], stamina = 100): StageListResp {
  return { stages, stamina, serverNow: 0 }
}

function reward(id: string, name: string, count: number): StageReward {
  return { type: 'RESOURCE', id, count, name }
}

function challengeResp(overrides: Partial<ChallengeStageResp> = {}): ChallengeStageResp {
  return {
    reportId: 'r1',
    defeated: null,
    stars: { cleared: true, noLoss: false, withinRounds: true, total: 2 },
    starsEarned: 2,
    newBest: true,
    rewards: [reward('WOOD', '木材', 100)],
    losses: [{ unitId: 'unit_infantry_t1', name: '重步兵', count: 3 }],
    staminaCost: 6,
    staminaCharged: 6,
    progress: progress(2, 5, 1700000000000, { cleared: true, noLoss: false, withinRounds: true }),
    serverNow: 1700000000000,
    ...overrides,
  }
}

function sweepResp(executed: number, overrides: Partial<SweepResp> = {}): SweepResp {
  return {
    results: Array.from({ length: executed }, (_, index) => ({
      reportId: `sr${index}`,
      defeated: null,
      stars: { cleared: true, noLoss: false, withinRounds: true, total: 2 },
      rewards: [reward('GOLD', '金币', 10)],
    })),
    totalRewards: [reward('GOLD', '金币', 10 * executed)],
    staminaCost: 6 * executed,
    staminaCharged: 6 * executed,
    executed,
    stopReason: null,
    progress: progress(3, 5, 1700000000000, { cleared: true, noLoss: true, withinRounds: true }),
    serverNow: 1700000000000,
    ...overrides,
  }
}

// ---------- 三态可区分 ----------

test('关卡标题使用服务端序号与名称，不向玩家显示内部章节或关卡 id', () => {
  const row = buildStageRow(entry({
    chapterId: 'chapter_09_internal',
    stageId: 'stage_09_07_internal',
    stageNo: 7,
    name: '山口防线',
  }))
  assert.equal(row.title, '第 7 关 山口防线')
  assert.doesNotMatch(row.title, /chapter_|stage_/)
  assert.equal(row.stageId, 'stage_09_07_internal', '操作标识仍使用服务端关卡 id')
})

test('「未挑战」「打过但 0 星」「N 星」三态必须能区分', () => {
  assert.equal(starText(entry({ attempted: false, progress: progress(0, 0, 0) })), '未挑战')
  assert.equal(starText(entry({ attempted: true, progress: progress(0, 0, 0) })), '0 星')
  assert.equal(starText(entry({ attempted: true, progress: progress(3, 4, 1700000000000) })), '3 星')

  // 协议专门拆了 attempted 与 progress 两个字段就是为了这个区别：
  // 把「没打过」显示成 0 星，玩家会以为自己打砸了，从而不敢再点
  const never = buildStageRow(entry({ attempted: false }))
  const failed = buildStageRow(entry({ attempted: true, progress: progress(0, 0, 0) }))
  assert.notEqual(never.starText, failed.starText)
  assert.notEqual(never.conditionText, failed.conditionText)
  assert.equal(never.conditionText, '三星条件：通关 / 无损 / 限时')
  assert.match(failed.conditionText, /✗通关 ✗无损 ✗限时/)
})

test('两种二星历史按服务端条件分别展示，不能从总数反推缺哪颗星', () => {
  for (const conditions of [
    { cleared: true, noLoss: false, withinRounds: true },
    { cleared: true, noLoss: true, withinRounds: false },
  ]) {
    const row = buildStageRow(entry({
      attempted: true,
      progress: progress(2, 5, 1700000000000, conditions),
      roundLimit: 8,
    }))
    assert.equal(row.starText, '2 星')
    assert.match(row.conditionText, /已得 2\/3 星/)
    assert.ok(row.conditionText.includes(starConditionText(
      conditions.cleared, conditions.noLoss, conditions.withinRounds)))
    assert.match(row.conditionText, /历史最少 5 回合/)
    assert.match(row.conditionText, /上限 8 回合/)
  }
})

test('星数取服务端总数，条件只用于展示，不在客户端重新计星', () => {
  // 故意让总数与布尔值不一致，展示层仍分别信任两个服务端字段，不自行纠正。
  const row = buildStageRow(entry({
    attempted: true,
    progress: progress(2, 5, 1700000000000, { cleared: true, noLoss: true, withinRounds: true }),
  }))
  assert.equal(row.starText, '2 星')
  assert.match(row.conditionText, /已得 2\/3 星/)
  assert.match(row.conditionText, /✓通关 ✓无损 ✓限时/)
})

for (const field of ['cleared', 'noLoss', 'withinRounds'] as const) {
  for (const invalid of ['missing', undefined, null] as const) {
    test(`历史条件 ${field}=${String(invalid)} 时整组回退旧总星说明`, () => {
      const legacy: Record<string, unknown> = {
        ...progress(2, 5, 1700000000000, { cleared: true, noLoss: false, withinRounds: true }),
      }
      if (invalid === 'missing') {
        delete legacy[field]
      } else {
        legacy[field] = invalid
      }
      const row = buildStageRow(entry({
        attempted: true,
        progress: legacy as unknown as StageEntry['progress'],
      }))
      assert.equal(row.starText, '2 星')
      assert.equal(row.conditionText, '已得 2/3 星 · 历史最少 5 回合 · 上限 8 回合')
      assert.doesNotMatch(row.conditionText, /[✓✗]/)
    })
  }
}

test('结算页有三个布尔值，逐条打勾；三条互相独立，不从总数推', () => {
  // 通关 + 限时，但没有无损 ⇒ total=2。若按 total>=2 反推「无损达成」就会给出假消息
  assert.equal(starConditionText(true, false, true), '✓通关 ✗无损 ✓限时')
  assert.equal(starConditionText(true, true, false), '✓通关 ✓无损 ✗限时')
  assert.equal(starConditionText(false, false, false), '✗通关 ✗无损 ✗限时')

  const summary = buildChallengeSummary(challengeResp({
    stars: { cleared: true, noLoss: false, withinRounds: true, total: 2 },
  }))
  assert.equal(summary.conditionText, '✓通关 ✗无损 ✓限时')
})

test('跨次累计的历史三星不覆盖本次二星或失败的条件', () => {
  const history = progress(3, 5, 1700000000000, { cleared: true, noLoss: true, withinRounds: true })
  for (const stars of [
    { cleared: true, noLoss: false, withinRounds: true, total: 2 },
    { cleared: false, noLoss: false, withinRounds: false, total: 0 },
  ]) {
    const summary = buildChallengeSummary(challengeResp({ progress: history, stars }))
    assert.equal(summary.starsText, '3 星（历史最好）')
    assert.equal(summary.conditionText, starConditionText(stars.cleared, stars.noLoss, stars.withinRounds))
  }
})

// ---------- 解锁与门槛 ----------

test('未解锁的关卡不可点，且原因原样透传（绝不静默失败）', () => {
  const row = buildStageRow(entry({
    unlocked: false,
    lockedReason: '需要先通关第 1 章第 5 关并建造医院',
  }))
  assert.equal(row.tappable, false)
  assert.equal(row.lockedReason, '需要先通关第 1 章第 5 关并建造医院')

  const open = buildStageRow(entry({ unlocked: true, lockedReason: null }))
  assert.equal(open.tappable, true)
  assert.equal(open.lockedReason, null)
})

test('兵种限制是入场门槛，文案里不能出现「星」——它不是三星条件之一', () => {
  assert.equal(restrictionText('NONE'), null)
  for (const restriction of ['NO_SIEGE', 'CAVALRY_ONLY', 'RANGED_ONLY'] as UnitRestriction[]) {
    const text = restrictionText(restriction)
    assert.notEqual(text, null)
    assert.doesNotMatch(text ?? '', /星/)
  }
  assert.equal(restrictionText('NO_SIEGE'), '禁带攻城器')
  assert.equal(restrictionText('CAVALRY_ONLY'), '仅限骑兵')
  assert.equal(restrictionText('RANGED_ONLY'), '仅限远程')
})

test('BOSS 机制要显示出来：内核补齐前服务端会拒绝，提前写明玩家才不会把报错当 bug', () => {
  assert.equal(mechanicText('NONE'), null)
  for (const mechanic of ['REINFORCEMENT', 'SHIELD_PHASE', 'COUNTER_STRIKE'] as BossMechanic[]) {
    assert.match(mechanicText(mechanic) ?? '', /^BOSS 机制：/)
  }
})

test('列表行数与服务端下发严格一一对应，不排序、不过滤', () => {
  const stages = [
    entry({ stageId: 'c', stageNo: 3, unlocked: false, lockedReason: '未解锁' }),
    entry({ stageId: 'a', stageNo: 1 }),
    entry({ stageId: 'b', stageNo: 2 }),
  ]
  const list = buildStageList(listResp(stages, 42))
  assert.deepEqual(list.rows.map((row) => row.stageId), ['c', 'a', 'b'], '顺序必须照搬服务端')
  assert.equal(list.rows.length, 3, '未解锁的行不能被过滤掉，玩家要看得见它以及为什么锁着')
  assert.equal(list.staminaText, '体力 42')
  assert.equal(list.lockedCountText, '1 个关卡尚未解锁')
})

test('全部解锁时不再提示「N 个尚未解锁」', () => {
  assert.equal(buildStageList(listResp([entry(), entry({ stageId: 'x' })])).lockedCountText, null)
})

// ---------- 挑战结算（验收 1） ----------

test('失败不扣体力必须可见：应扣与实扣两个数都摆出来，并单独说明已退回', () => {
  const summary = buildChallengeSummary(challengeResp({
    stars: { cleared: false, noLoss: false, withinRounds: false, total: 0 },
    starsEarned: 0,
    newBest: false,
    staminaCost: 6,
    staminaCharged: 0,
    rewards: [],
  }))
  assert.equal(summary.refunded, true)
  assert.equal(summary.staminaText, '体力 应扣 6 / 实扣 0')
  assert.equal(summary.earnedText, '本次未得新星')
  assert.equal(summary.newBest, false)
  assert.deepEqual(summary.rewardLines, [])
})

test('通关时不算「退回体力」，即使实扣恰好为 0（免费关卡）', () => {
  const summary = buildChallengeSummary(challengeResp({
    stars: { cleared: true, noLoss: true, withinRounds: true, total: 3 },
    staminaCost: 0,
    staminaCharged: 0,
  }))
  assert.equal(summary.refunded, false, '本来就不扣体力的关卡不能说「已退回」')
  assert.equal(summary.staminaText, '体力 应扣 0 / 实扣 0')
})

test('损失逐阶级列出且用服务端下发的名字：只给总数的话玩家看不出掉的是 T1 还是 T5', () => {
  const summary = buildChallengeSummary(challengeResp({
    losses: [
      { unitId: 'unit_infantry_t1', name: '重步兵', count: 30 },
      { unitId: 'unit_siege_t5', name: '重型投石车', count: 2 },
    ],
  }))
  assert.deepEqual(summary.lossLines, ['重步兵 −30', '重型投石车 −2'])
  // 这一族第七次复发的形态就是把 unitId 印给玩家（#255/#268/#278/#281/#288/#290）。
  // 原来这条断言写的正是缺陷本身（'unit_infantry_t1 −30'），所以它一直绿。
  for (const line of summary.lossLines) {
    assert.doesNotMatch(line, /unit_|_t\d/, `损失行里露出内部 id：${line}`)
  }
  assert.match(summary.starsText, /2 星（历史最好）/)
  assert.equal(summary.reportId, 'r1')
})

// ---------- 扫荡结算（验收 9） ----------

test('少扫时仅展示服务器实际返回的停因和合计奖励', () => {
  const summary = buildSweepSummary(sweepResp(7, { stopReason: 'INSUFFICIENT_STAMINA' }), 10)
  assert.equal(summary.executedText, '实际扫荡 7 / 10 次')
  assert.equal(summary.shortfallText, '少扫 3 次：体力不足')
  assert.deepEqual(summary.rewardLines, ['金币 ×70'])
  assert.equal(summary.reportIds.length, 7, '每次扫荡都是一场独立战斗，都要有战报可查')
  const empty = buildSweepSummary(sweepResp(0, { stopReason: 'NO_ELIGIBLE_TROOPS', totalRewards: [] }), 10)
  assert.equal(empty.shortfallText, '少扫 10 次：没有符合关卡要求的可出战兵力')
  assert.deepEqual(empty.rewardLines, [])
  assert.equal(empty.allWon, false)
})

test('缺停因、空值和未知停因都不猜原因或向玩家泄露原文', () => {
  const legacy = sweepResp(1)
  Reflect.deleteProperty(legacy, 'stopReason')
  for (const resp of [legacy, sweepResp(1), sweepResp(1, { stopReason: 'UNKNOWN_STOP' })]) {
    const summary = buildSweepSummary(resp, 10)
    assert.equal(summary.shortfallText, '少扫 9 次：请检查体力和可出战兵力')
    assert.equal(summary.allWon, false)
  }
})

test('只按本次逐场通关判定统计胜场，历史三星、体力和奖励不能替代战果', () => {
  const resp = sweepResp(2, { totalRewards: [reward('GOLD', '金币', 10)], staminaCharged: 6 })
  resp.results[1] = { defeated: null, reportId: 'lost', rewards: [],
    stars: { cleared: false, noLoss: false, withinRounds: false, total: 0 } }
  const summary = buildSweepSummary(resp, 2)
  assert.equal(summary.outcomeText, '胜利 1 次 · 未通关 1 次')
  assert.equal(summary.allWon, false)
  assert.deepEqual(summary.reportIds, ['sr0', 'lost'])
  assert.deepEqual(summary.rewardLines, ['金币 ×10'])
  assert.equal(summary.staminaText, '体力 应扣 12 / 实扣 6')
  const paid = buildSweepSummary({ ...resp, totalRewards: [], staminaCharged: 12 }, 2)
  assert.equal(paid.outcomeText, summary.outcomeText)
  assert.equal(paid.staminaText, '体力 应扣 12 / 实扣 12')
  assert.deepEqual(paid.rewardLines, [])
})

test('逐场数据缺失或通关标记类型错误时不报告胜场或全胜', () => {
  const mismatch = sweepResp(2, { results: [] })
  const missing = sweepResp(2)
  assert.ok(missing.results[1])
  Reflect.deleteProperty(missing.results[1], 'stars')
  const malformed = sweepResp(2)
  assert.ok(malformed.results[1])
  Reflect.set(malformed.results[1].stars, 'cleared', 'false')
  for (const resp of [mismatch, missing, malformed]) {
    const summary = buildSweepSummary(resp, 2)
    assert.equal(summary.outcomeText, null)
    assert.equal(summary.allWon, false)
  }
})

test('次数足额时不提「少扫」，免得玩家以为出了岔子', () => {
  const summary = buildSweepSummary(sweepResp(10), 10)
  assert.equal(summary.executedText, '实际扫荡 10 / 10 次')
  assert.equal(summary.shortfallText, null)
  assert.equal(summary.outcomeText, '胜利 10 次 · 未通关 0 次')
  assert.equal(summary.allWon, true)
  assert.equal(summary.reportIds.length, 10)
})

test('扫荡请求次数必须是 1~10 的正整数：协议规定超过 10 直接拒绝而不是截断', () => {
  assert.throws(() => buildSweepSummary(sweepResp(1), 0), /正整数/)
  assert.throws(() => buildSweepSummary(sweepResp(1), 1.5), /正整数/)
  assert.throws(() => buildSweepSummary(sweepResp(1), -3), /正整数/)
})

test('空列表也能组装（新号第一次打开面板）', () => {
  const list = buildStageList(listResp([]))
  assert.deepEqual(list.rows, [])
  assert.equal(list.lockedCountText, null)
})

test('未知出战限制和机制显示中文回退，NONE 仍不占说明行', () => {
  assert.equal(restrictionText('FUTURE_RESTRICTION' as UnitRestriction), '未知出战限制')
  assert.equal(mechanicText('FUTURE_MECHANIC' as BossMechanic), 'BOSS 机制：未知机制')
  assert.equal(restrictionText('NONE'), null)
  assert.equal(mechanicText('NONE'), null)
  assert.deepEqual(
    (['REINFORCEMENT', 'SHIELD_PHASE', 'COUNTER_STRIKE'] as BossMechanic[]).map(mechanicText),
    ['BOSS 机制：增援', 'BOSS 机制：护盾阶段', 'BOSS 机制：反击'],
  )
})

test('未知规则不丢关卡行，组装保留关卡标识、服务端顺序、锁定原因与门槛', () => {
  const unitRestriction = 'FUTURE_RESTRICTION' as UnitRestriction
  const bossMechanic = 'FUTURE_MECHANIC' as BossMechanic
  const stages = [
    entry({ stageId: 'future-open', stageNo: 3, unitRestriction, bossMechanic }),
    entry({ stageId: 'known-none', stageNo: 1 }),
    entry({ stageId: 'future-locked', stageNo: 2, unitRestriction, bossMechanic,
      unlocked: false, lockedReason: '先通关前一关' }),
  ]
  const original = JSON.stringify(stages)
  const view = buildStageList(listResp(stages, 42))
  assert.equal(view.rows.length, 3)
  assert.deepEqual(view.rows.map(row => row.stageId), ['future-open', 'known-none', 'future-locked'])
  assert.deepEqual(view.rows.map(row => row.restrictionText), ['未知出战限制', null, '未知出战限制'])
  assert.deepEqual(view.rows.map(row => row.mechanicText), ['BOSS 机制：未知机制', null, 'BOSS 机制：未知机制'])
  assert.deepEqual(view.rows.map(row => row.tappable), [true, true, false])
  assert.deepEqual(view.rows.map(row => row.lockedReason), [null, null, '先通关前一关'])
  assert.equal(view.rows[0]?.title, '第 3 关 边境哨站')
  assert.equal(view.rows[0]?.costText, '体力 6 · 限 8 回合')
  assert.equal(view.staminaText, '体力 42')
  assert.equal(view.lockedCountText, '1 个关卡尚未解锁')
  assert.doesNotMatch(JSON.stringify(view), /FUTURE_RESTRICTION|FUTURE_MECHANIC/)
  assert.equal(JSON.stringify(stages), original, '请求仍以原关卡和规则为依据')
})
