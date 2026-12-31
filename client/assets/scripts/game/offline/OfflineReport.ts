/**
 * 职责：「自上次登录以来」的汇总（B25-S3）—— **只聚合既有账本**，不新造第二本账。
 * 依赖：生成的协议类型（引擎无关，可脱离 Cocos 跑单测 —— B00 铁律 2）。
 *
 * <p><b>起点是服务端给的那一个</b>：`offlineReport.previousLoginAt`，不是 `profile.lastLoginAt`
 * （后者在 init 返回时已经推进成"现在"，拿它算永远是 0）。新号拿到 null ⇒ 没有「上一次」可言，
 * 此时一条都不列、也不弹（见 {@link offlineReportGate}）。
 *
 * <p><b>为什么不许把"结算量"与"当前库存"混着加总</b>（§8.8.3 P1 原文）：资源那一行的诱惑写法是
 * 「现在 − 上次看到的」，但**自动续训会在离线期间真的花掉资源**，那样算出来的差会把花费记成产出。
 * 服务端没有逐窗口的流水账（那要新开一本账，超出"零新系统"），所以这里给的是**估算**：
 * 每条资源 `perHour × 窗口小时`，文案里明写「约」，且**不与任何面板数字做等式**。
 * 事件类条目（建筑到点 / 战斗 / 社交）相反 —— 它们逐条可点进去看到那一笔，是严格对得上的。
 *
 * <p><b>三条事件来源都是玩家能点进去的那一页</b>：建筑取 `/city/list` 里窗口内完成的那批、
 * 战斗取战报列表里 `createdAt` 落在窗口内的那几封、
 * 社交取 `/social/summary.events` 里 `occurredAt` 落在窗口内且没过期的条。
 * 每一条都带 `jump`，客户端据此"点条目跳到对应面板"（验收 6 的可见即可核对）。
 */

import type { OfflineReportView } from '../../net/generated/Protocol'
import type { BuildingView, ResourceStateView } from '../../net/generated/CityProtocol'
import { currentResourceNames } from '../ui/ResourceNames'
import { summarizeBattles } from '../battle/BattleReportPanel'
import type { BattleReportBrief } from '../../net/generated/BattleProtocol'
import type { SocialEventView } from '../../net/generated/SocialProtocol'

/** 汇总条目能跳去的那几页。刻意只列本模块会用到的那三个，取值与 `PanelNav` 的 key 一致。 */
export type OfflineJump = 'city' | 'reports' | 'social'

/** 一条汇总。key 标记显示类别，sourceIds 区分同类、同数量的不同批明细。 */
export interface OfflineItem {
  readonly key: string
  readonly sourceIds?: readonly string[]
  /** 一句话（标题），玩家读的就是它 */
  readonly text: string
  /** 明细（第二条信息，可为空） */
  readonly detail: string | null
  /** 点它跳到哪一页 */
  readonly jump: OfflineJump
}

/** 组装汇总需要的输入：全是客户端**已经拉到**的那几份响应 + 服务端给的边界与阈值。 */
export interface OfflineSources {
  readonly offlineReport: OfflineReportView
  /** 本次 /player/init 的服务端时刻。汇总窗口为 (previousLoginAt, serverNow]。 */
  readonly serverNow: number
  /** `/city/list` 的结算快照 */
  readonly resources: Record<string, ResourceStateView>
  /** `/city/list` 的建筑（含最近一次完成时刻） */
  readonly buildings: readonly BuildingView[]
  /** `/battle/reports` 的列表（按时间倒序） */
  readonly reports: readonly BattleReportBrief[]
  /** `/social/summary` 的未读事件 */
  readonly events: readonly SocialEventView[]
}

function completedAt(building: BuildingView, now: number): number | null {
  return building.status === 'UPGRADING' && building.finishAt != null && building.finishAt <= now
    ? building.finishAt : building.lastFinishedAt
}

/** 回城重读后按整笔完成记录核对。不能按同类、同格或拆分实例名来猜。 */
export function offlineBuildingId(source: string, buildings: readonly BuildingView[], now: number): string | null {
  const match = buildings.find(building => {
    // 再次升级后暂停仍保留上次完成时间，旧报告不能把焦点带到暂停中的队列。
    if (building.status === 'PAUSED') return false
    const at = completedAt(building, now)
    return building.id && at != null && at <= now && source === building.id + ':' + at
  })
  if (!match || buildings.filter(b => b.id === match.id).length !== 1) return null
  return match.id
}

/**
 * 组装汇总条目。**顺序即展示顺序**（资源 → 建筑 → 战斗 → 社交），没有条目的类别不出现。
 */
export function buildOfflineItems(src: OfflineSources): OfflineItem[] {
  const from = src.offlineReport.previousLoginAt
  if (from === null) {
    return []   // 新号：没有「上一次」，一条都不列
  }
  const items: OfflineItem[] = []

  // ① 资源产出（约）：服务端没有逐窗口流水账，而"当前库存 − 上次库存"会把自动续训的花费算成产出
  // （红线禁止的算法），所以这里只给"按产率算的估算"，文案写「约」，也不与任何面板数字做等式
  const hours = Math.max(0, src.serverNow - from) / 3_600_000
  const produced: string[] = []
  for (const [id, state] of Object.entries(src.resources)) {
    if (state.perHour <= 0 || id === 'STAMINA') {
      continue   // 体力不按产率走（买与恢复是两条路），列它只会让人对不上账
    }
    const amount = Math.floor(state.perHour * hours)
    if (amount > 0) {
      // 没有名字时用「未知资源」而不是枚举原文 —— 资源键是内部 id，
      // 印给玩家就是「不许把内部 id 印给玩家」那条红线（`pool_unknown` 不该出现在屏上）。
      const label = currentResourceNames()[id] ?? '未知资源'
      produced.push(`${label} 约+${amount}`)
    }
  }
  if (produced.length > 0) {
    items.push({
      key: 'resources',
      sourceIds: [String(from)],
      text: `资源产出（约 ${formatHours(hours)}）`,
      detail: produced.join('、'),
      jump: 'city',
    })
  }

  // ② 列表惰性结算会清掉 finishAt。旧快照仍在升级时，只认已到点的计时，暂停不推进。
  // 同一座建筑按最近一次完成计数，结算前后沿用相同的明细指纹。
  const ready: string[] = []
  for (const building of src.buildings) {
    const finishedAt = completedAt(building, src.serverNow)
    if (finishedAt != null && finishedAt > from && finishedAt <= src.serverNow) {
      ready.push(building.id + ':' + finishedAt)
    }
  }
  if (ready.length > 0) {
    items.push({
      key: 'buildings',
      sourceIds: ready.sort(),
      text: `${ready.length} 座建筑已升级完成`,
      detail: '回城查看建筑等级',
      jump: 'city',
    })
  }

  // ③ 战斗：窗口内产生的战报（逐封可点开回放）
  const battles = src.reports.filter((r) => r.createdAt > from && r.createdAt <= src.serverNow)
  if (battles.length > 0) {
    const summary = summarizeBattles(battles)
    items.push({
      key: `battles:${battles.length}:${summary.won}`,
      sourceIds: battles.map(b => b.reportId).sort(),
      text: `${battles.length} 场战斗`,
      detail: summary.text,
      jump: 'reports',
    })
  }

  // ④ 社交：窗口内的未读事件（过期的置灰不可跳，这里直接不列 —— 汇总里列一条点不动的更糟）
  const social = src.events.filter((e) => e.occurredAt > from && e.occurredAt <= src.serverNow && !e.expired)
  if (social.length > 0) {
    items.push({
      key: `social:${social.length}`,
      sourceIds: social.map(e => e.eventId).sort(),
      text: `${social.length} 条社交动态`,
      detail: social[0]?.title ?? null,
      jump: 'social',
    })
  }

  return items
}

/** 「3 小时」/「45 分钟」这种给玩家读的时长。窗口不足 1 分钟时说「1 分钟内」。 */
export function formatHours(hours: number): string {
  const minutes = Math.round(hours * 60)
  if (minutes < 1) {
    return '1 分钟内'
  }
  if (minutes < 60) {
    return `${minutes} 分钟`
  }
  return `${Math.floor(minutes / 60)} 小时${minutes % 60 === 0 ? '' : ` ${minutes % 60} 分钟`}`
}

/** 明细先按来源 ID 排序。接口返回顺序和资源估算的时钟偏移不产生新批次。 */
export function fingerprintOf(items: readonly OfflineItem[]): string {
  return JSON.stringify(items.map(item => [item.key, item.sourceIds]))
}

/** 判定结果。`reason` 在 `show=false` 时说清为什么（纯逻辑用例与排障都用它，不必猜）。 */
export interface OfflineGate {
  readonly show: boolean
  readonly reason: string | null
  /** 真要展示时把它交给调用方记住（下次同一批就不弹了）；不展示时为 null */
  readonly fingerprint: string | null
}

/**
 * 该不该弹这一屏汇总（验收 7）。
 *
 * <p>四条闸门，缺一不可：**新号没有起点**（previousLoginAt 为 null）、**离得太近**（不足
 * `minIdleMinutes`）、**没有东西可说**（条目数不足 `minItems`）、**同一批已经给他看过**
 * （指纹相同）。阈值全部来自服务端下发的那两个数 —— 客户端一个都不填。
 *
 * <p><b>为什么"同一批"要靠指纹而不是一个布尔</b>：玩家看完汇总、去打了场仗再切回来，
 * 这时窗口没变而明细变了（多了一封战报）—— 那条新的值得说，旧的不用再说。指纹让"新出现的"
 * 自然通过，而"已经看过的同一批"被挡掉。
 */
export function offlineReportGate(
  report: OfflineReportView, items: readonly OfflineItem[], serverNow: number,
  shownFingerprint: string | null,
): OfflineGate {
  if (report.previousLoginAt === null) {
    return { show: false, reason: '新号没有「上一次登录」，这份汇总没有起点', fingerprint: null }
  }
  const idleMinutes = Math.floor((serverNow - report.previousLoginAt) / 60_000)
  if (idleMinutes < report.minIdleMinutes) {
    return {
      show: false,
      reason: `距上次登录只有 ${idleMinutes} 分钟（不足 ${report.minIdleMinutes} 分钟）`,
      fingerprint: null,
    }
  }
  if (items.length < report.minItems) {
    return {
      show: false,
      reason: `只有 ${items.length} 条可说的（至少要 ${report.minItems} 条）`,
      fingerprint: null,
    }
  }
  const fingerprint = fingerprintOf(items)
  if (fingerprint === shownFingerprint) {
    return { show: false, reason: '这一批明细已经给他看过了', fingerprint: null }
  }
  return { show: true, reason: null, fingerprint }
}

