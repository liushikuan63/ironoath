/**
 * 职责：赛季页的纯逻辑用例（V04-S1）。
 * 依赖：node:test + game/season/SeasonPanel（不碰 cc）。
 *
 * <p><b>四处最容易做假的地方</b>：① 未启用赛季时**整块收起**（服务端把相位与日期给成 null，
 * 那是权威答案，不是"第 0 天"）；② 倒计时**只用服务端两个时刻相减**（铁律 5）；
 * ③ 三条闸门的话**照抄服务端的布尔**，不许从图标颜色反推；④ 保留项那一句**照抄 B14**，
 * 不自己发明"全部清零"或"全部保留"。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSeasonPanel, phaseLabel, remainTextOf, SEASON_KEEP_NOTE, tierLabel,
} from '../assets/scripts/game/season/SeasonPanel'
import type { SeasonStatusResp } from '../assets/scripts/net/generated/SeasonProtocol'

const NOW = 1_700_000_000_000

function resp(overrides: Partial<SeasonStatusResp> = {}): SeasonStatusResp {
  return {
    seasonId: 'season_01', phase: 'EXPAND',
    // 阶段名由服务端下发（season 表的 name 列）—— 客户端没有配置表加载器 ⇒ 拿不到表。
    phaseName: '立盟期',
    seasonStartAt: NOW - 12 * 86_400_000,
    dayIndex: 11, totalDays: 45, phaseEndAt: NOW + 5 * 86_400_000,
    allowsPvp: true, allowsCapitalWar: false, readOnly: false,
    glory: { gloryLevel: 3, highestTier: 'GOLD', badges: ['season_01', 'season_02', 'season_03'] },
    myRank: 12, serverNow: NOW,
    ...overrides,
  }
}

test('未启用赛季时整块收起：不显示"第 0 天"（相位为 null 是服务端的权威答案）', () => {
  const view = buildSeasonPanel(resp({ phase: null, seasonStartAt: null, dayIndex: null, phaseEndAt: null }))
  assert.equal(view.visible, false)
  assert.equal(view.titleText, '')
  // 这一条钉的是分隔符：`phaseLabel(null)` 与 `remainTextOf(null, …)` 都返回空串，
  // 而 `phaseText` 是无条件拼 `${相位} · ${倒计时}` 的 —— 少了上面那个提前返回，
  // 玩家读到的就是「 · 」两个标点（同族缺陷在战令那一格真的发生过，见收口清单 #351）。
  // 服务端两个 null 成对出现（`SeasonTimeline.phaseEndAt` 返回原始 long，启用时不可能为 null），
  // 所以今天不可达；这条判据要防的是以后有人把提前返回拆掉。
  assert.equal(view.phaseText, '', '未启用时相位那一格必须是空串，不能是悬空分隔符')
  assert.deepEqual(view.gates, [])
  assert.match(view.noticeText ?? '', /尚未启用赛季/)
})

test('列表还没拉回来时画一句说明，不画一个假赛季', () => {
  const view = buildSeasonPanel(null)
  assert.equal(view.visible, false)
  assert.match(view.noticeText ?? '', /还没拉回来/)
})

test('天数按 1 起算：dayIndex 是 0-based（第 12 天 = dayIndex 11）', () => {
  const view = buildSeasonPanel(resp())
  assert.equal(view.visible, true)
  assert.equal(view.titleText, '赛季 · 第 12 / 45 天')
})

/**
 * 这一条**以前是反的**：它原来断言 `titleText === 'season_01 赛季 · …'`，
 * 也就是把"把 season 表行 id 印给玩家"钉成了规格（与 #268 那两条 `'WOOD 12000/12000'`、
 * #255 的 `'building_wood Lv6'` 同一种绿灯替缺陷作证）。
 * 赛季中文名在表里而响应没带 ⇒ 客户端不许自己查表拼（只有类型没有数据），
 * 在 `SeasonStatusResp` 补 name 之前，标题里就不该出现任何行 id。
 */
test('标题不印 season 表行 id（客户端也不许自己查表拼名字）', () => {
  const view = buildSeasonPanel(resp({ seasonId: 'season_01_phase_3' }))
  assert.ok(!/season_\d/.test(view.titleText), `标题里漏出行 id：「${view.titleText}」`)
  assert.ok(!view.titleText.includes('phase_'), `标题里漏出阶段行 id：「${view.titleText}」`)
})

test('阶段名用服务端下发的那个，客户端不自己翻', () => {
  // 缺陷形状：客户端按**规则阶段**自己翻中文名，而 season 表里「立盟期」与「争锋期」
  // 是**两个目标阶段、同一条 EXPAND 规则**（契约里 SeasonPhase 的说明写着
  // 「两者不能按序号对齐 —— 映射走 season 表的 rulePhase 列」）
  // ⇒ 客户端只拿到规则阶段就翻不出当前该显示哪个名字，只能两个里挑一个（挑错就是屏上写错）。
  assert.equal(phaseLabel('争锋期', 'EXPAND'), '争锋期',
    'EXPAND 阶段服务端说「争锋期」时，屏上就该是「争锋期」—— 客户端自己翻只能翻成「立盟期」')
  assert.equal(phaseLabel('立盟期', 'EXPAND'), '立盟期')
  assert.equal(phaseLabel('开垦期', 'PREPARE'), '开垦期')
})

test('未启用相位保持空标签，包括带有旧阶段名的响应', () => {
  for (const name of [null, undefined, '', '旧阶段名']) {
    assert.equal(phaseLabel(name as string | null, null), '')
  }
})

test('已启用赛季缺少有效名称时显示未知阶段，不回退规则枚举', () => {
  for (const name of [null, undefined, '', ' \t\n ']) {
    assert.equal(phaseLabel(name as string | null, 'EXPAND'), '未知阶段')
  }
  assert.equal(phaseLabel(null, 'FUTURE_INTERNAL_PHASE' as never), '未知阶段')
  assert.equal(phaseLabel('  争锋期  ', 'EXPAND'), '  争锋期  ', '非空名称保持服务端原文')
})

test('段位保留六档既有名称，未知档位使用中文回退', () => {
  assert.deepEqual(
    (['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND', 'KING'] as const).map((t) => tierLabel(t)),
    ['青铜', '白银', '黄金', '铂金', '钻石', '王者'],
  )
  assert.equal(tierLabel(null), '')
  assert.equal(tierLabel('MYTHIC' as never), '未知段位')
})

test('赛季面板组装在旧响应缺阶段名时保持启用并显示中文回退', () => {
  for (const phaseName of [null, '', ' \t ']) {
    const view = buildSeasonPanel(resp({ phaseName }))
    assert.equal(view.visible, true)
    assert.equal(view.phaseText, '未知阶段 · 还剩 5 天')
    assert.doesNotMatch(view.phaseText, /EXPAND|undefined|null/)
  }
  const legacy = resp()
  delete (legacy as Partial<SeasonStatusResp>).phaseName
  const view = buildSeasonPanel(legacy)
  assert.equal(view.visible, true)
  assert.equal(view.phaseText, '未知阶段 · 还剩 5 天')
})

test('赛季面板组装不把未知段位或关闭相位的旧名称写给玩家', () => {
  const future = buildSeasonPanel(resp({ glory: { gloryLevel: 3,
    highestTier: 'FUTURE_INTERNAL_TIER' as never, badges: [] } }))
  assert.equal(future.gloryText, '荣耀 3 级 · 最高段位 未知段位 · 徽章 0 枚')
  assert.doesNotMatch(future.gloryText ?? '', /FUTURE_INTERNAL_TIER/)
  const closed = buildSeasonPanel(resp({ phase: null, phaseName: '旧阶段名' }))
  assert.equal(closed.visible, false)
  assert.equal(closed.phaseText, '')
})

test('倒计时用服务端两个时刻相减（铁律 5）：天/小时/即将切换三档，不给负数', () => {
  assert.equal(remainTextOf(NOW + 5 * 86_400_000, NOW), '还剩 5 天')
  assert.equal(remainTextOf(NOW + 3 * 3_600_000, NOW), '还剩 3 小时')
  assert.equal(remainTextOf(NOW - 1, NOW), '即将切换阶段')
  assert.equal(remainTextOf(null, NOW), '')
  assert.equal(buildSeasonPanel(resp()).phaseText, '立盟期 · 还剩 5 天')
})

test('三条闸门照抄服务端的布尔：允许/禁止各有各的话，不写成"维护中"', () => {
  const open = buildSeasonPanel(resp({ allowsPvp: true, allowsCapitalWar: true, readOnly: false }))
  assert.deepEqual(open.gates.map((g) => g.allowed), [true, true, true])
  assert.equal(open.gates[0]?.text, '可以攻击其他玩家')

  const closed = buildSeasonPanel(resp({ allowsPvp: false, allowsCapitalWar: false, readOnly: true }))
  assert.equal(closed.gates[0]?.text, '当前阶段禁止玩家间攻击')
  assert.equal(closed.gates[1]?.text, '中央王城尚未开放（问鼎期才开）')
  assert.match(closed.gates[2]?.text ?? '', /只展示荣耀/)
})

test('名次与荣耀：没上榜（0）或没带身份（null）都不显示名次，并说明为什么', () => {
  const ranked = buildSeasonPanel(resp({ myRank: 12 }))
  assert.equal(ranked.rankText, '我的名次：第 12 名')
  assert.equal(ranked.noticeText, null)
  assert.equal(ranked.gloryText, '荣耀 3 级 · 最高段位 黄金 · 徽章 3 枚')

  const unranked = buildSeasonPanel(resp({ myRank: 0 }))
  assert.equal(unranked.rankText, null, '0 名不是"第 0 名"，是没上榜')

  const anonymous = buildSeasonPanel(resp({ myRank: null, glory: null }))
  assert.equal(anonymous.rankText, null)
  assert.equal(anonymous.gloryText, null)
  assert.match(anonymous.noticeText ?? '', /带上身份/)
})

test('保留项那一句照抄 B14：说清保留什么、降段、归档几季', () => {
  assert.match(SEASON_KEEP_NOTE, /保留：荣耀等级、历史最高段位、赛季徽章/)
  assert.match(SEASON_KEEP_NOTE, /降 1~2 段/)
  assert.match(SEASON_KEEP_NOTE, /归档保留 3 个赛季/)
  assert.equal(buildSeasonPanel(resp()).keepText, SEASON_KEEP_NOTE)
})
