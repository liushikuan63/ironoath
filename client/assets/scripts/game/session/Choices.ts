/**
 * 二级选择器的纯数据组装。AppRoot 只把服务端响应转成候选，场景层只负责画出来。
 * 这里不判断“能不能选”，最终请求仍由服务端校验。
 */

import type { ArmyListResp, UnitType } from '../../net/generated/ArmyProtocol'
import type { BagListResp } from '../../net/generated/BagProtocol'
import type { BuildOptionView, CityListResp } from '../../net/generated/CityProtocol'
import type { HeroListResp } from '../../net/generated/HeroProtocol'
import type { StageUnit, UnitRestriction } from '../../net/generated/StageProtocol'
import type { ShareChannel } from '../../net/generated/BattleProtocol'
import type { ReportReason } from '../../net/generated/SocialProtocol'
import { buildingTypeName } from '../ui/ResourceNames'

export interface ChoiceOption {
  readonly id: string
  readonly label: string
  readonly detail: string
}

export interface SpeedupChoice extends ChoiceOption {
  readonly targetId: string
}

/** 研究加速的一项：用哪个道具、用几张。选择器回抛的就是这一整份，不做字符串反解。 */
export interface ResearchSpeedupChoice extends ChoiceOption {
  readonly itemId: string
  readonly count: number
}

/** 一次开宝箱的协议天花板（`OpenBatchReq.count` 的上界，B04 验收 3 按它定的）。 */
/**
 * 批量使用的上限 —— **服务端随背包行下发**（`BagItem.batchCap`），不是客户端写死的一份。
 *
 * <p><b>为什么必须下发</b>：上限住在 `chest` 表的 `maxBatchCount`，而**客户端没有配置表加载器**
 * （表不进包，客户端只有生成的类型、没有表数据）⇒ 客户端拿不到表。
 * 抄一份的后果比「少拉几行」严重得多：服务端对超出的批量请求是**明确拒绝**而不是静默截断
 * （静默只开一部分却扣全部等于吞道具）⇒ 客户端那份数一旦过期，
 * 玩家点「全开」就是**当场报错**，而屏上「一次最多开 N 个」还是旧的那句 ⇒ 提示与裁决对不上。
 *
 * <p><b>这个兜底值为什么还在</b>：背包响应还没到时（首帧、或拉背包失败）客户端总得有个数可用。
 * 它**不是「抄表」**：它会被服务端的值覆盖，而抄表是永远不覆盖。
 * 两者由 `AppRoot.test.ts` 那条用例钉着。
 */
// numeric-copy-exempt: 这是「先发后覆盖」里的兜底默认值 —— 服务端随背包行下发的
// BagItem.batchCap 一到就被覆盖，而抄表是永远不覆盖。两者由 `Choices.test.ts` 的
// 「「全开」说的上限是服务端下发的那份」与「兜底上限只在上限还没到时用」两条用例分别钉着。
const CHEST_BATCH_CEILING_FALLBACK = 100

export interface LineupChoice extends ChoiceOption {
  readonly heroes: readonly string[]
  readonly units: readonly StageUnit[]
}

/** 战报分享的目标频道（B22 §一 2）。只有小队 / 联盟两个：世界频道是陌生人广场，不该贴战报。 */
export interface ShareChannelChoice extends ChoiceOption {
  readonly channel: ShareChannel
}

/**
 * 分享频道的候选。**不按"我在不在这个组织里"过滤**：那要在客户端存一份组织关系的副本，
 * 副本过期时玩家会看到两个都点不动的按钮，而服务端本来就会给出一句更准的理由
 * （未入盟 → `SOCIAL_CHAT_CHANNEL_INVALID`）。与聊天页签的四个频道按钮同一条口径。
 */
export function buildShareChannelChoices(): readonly ShareChannelChoice[] {
  return [
    { id: 'ALLIANCE', channel: 'ALLIANCE', label: '分享到联盟', detail: '本盟成员都能点开这场回放' },
    { id: 'SQUAD', channel: 'SQUAD', label: '分享到小队', detail: '本队成员都能点开这场回放' },
  ]
}

/**
 * 军队那一行的「队列」菜单（B26 S15）。
 *
 * <p>今天只有一条：取消这一口训练。另外两条看着像缺口的（`/army/speedUp`、
 * `/army/treatSpeedUp`）**不放进这里** —— 服务端要求加速必须带 `itemId`，
 * 而"用加速道具 + 选一个正在训练的队列"在背包那条路已经接通了（`useItem` 的
 * `buildSpeedupChoices` 里就含训练队列），再摆一颗键等于给同一件事两个入口。
 *
 * <p>没有可做的动作时返回空数组，由编排层回一句人话，而不是画一颗点了没反应的键。
 */
export function buildArmyQueueChoices(army: ArmyListResp | null,
                                      unitId: string): readonly ChoiceOption[] {
  const unit = army === null ? undefined : army.units.find((it) => it.unitId === unitId)
  if (unit === undefined || unit.training <= 0) {
    return []
  }
  return [{
    id: 'CANCEL_TRAIN',
    label: '取消这一口训练',
    // 一行放得下才算写完：选择器每行只有 ~14 个字的宽度，长了会折到下一行与下一条撞在一起
    detail: `${unit.training} 个${unit.name} · 资源按比例退回`,
  }]
}

/**
 * 一次开几个宝箱的候选。
 *
 * <p><b>为什么把"这一种宝箱单次最多开几个"留给服务端</b>：那个上限在 `chest` 表里
 * （`maxBatchCount`），响应没下发给客户端。客户端要么抄配置、要么猜 —— 两条都是本仓库
 * 反复抓的那类"把判定搬过来"。所以这里只按**玩家手里有几个**给档位，
 * 超了服务端会明确拒绝（它刻意不静默截断：只开一部分却扣全部等于吞道具），
 * 那句"单次最多开 X 个"原样显示给玩家，他照着改一次就行。
 *
 * @param held 背包里这一种宝箱的数量（服务端下发，不自己数）
 * @param cap  单次批量开箱的上限（服务端随背包行下发，{@code BagItem.batchCap}）
 */
export function buildChestOpenChoices(held: number, cap: number = CHEST_BATCH_CEILING_FALLBACK): readonly ChoiceOption[] {
  if (held <= 0) {
    return []
  }
  const out: ChoiceOption[] = []
  for (const n of [1, 5, 10]) {
    if (n <= held) {
      out.push({ id: String(n), label: `开 ${n} 个`, detail: `还剩 ${held - n} 个没开` })
    }
  }
  const all = Math.min(held, cap)
  if (all > 10) {
    out.push({
      id: 'all',
      label: `全开 ${all} 个`,
      detail: all === held ? '一次开完手里这些' : `手里 ${held} 个，一次最多开 ${cap} 个`,
    })
  }
  return out
}

/**
 * 加速道具候选按服务端下发的 `effectKind` 筛；研究给「用 1 张 / 全用」，训练和治疗只给一张。
 *
 * <p><b>为什么敢给"全用"</b>：服务端对 `count` 只校验"为正"与"背包里够"，而且**用超了会退**
 * （`TechAppService.applySpeedUp` 里那句 `refundItems`：研究提前完成后剩下的张数原路归还），
 * 所以"一次交完"不需要玩家自己算账 —— 协议注释也写明研究后期一步以天计，一张一张点才是折磨。
 *
 * <p><b>筛的是服务端下发的 `effectKind` 这一列，不按 id 硬编码</b>：`type=SPEEDUP` 底下有建造令、
 * 训练令与研究令三种，走错端点会被服务端拒（协议注释：宁可响，也不静默按另一种加速处理）——
 * 与其让玩家挑一颗必然被拒的，不如在这一层就不列出来。
 *
 * <p>本函数是把原先只服务研究的那一份**参数化**（V12）：治疗与训练共用同一类道具
 * （`ArmyAppService.treatSpeedUp` 的注释："两者的语义完全相同，再开一种只会让玩家背包里多两种功能重复的道具"），
 * 所以调用方只需要给出正确的 `effectKind`。
 */
function buildSpeedupItemChoices(bag: BagListResp | null, effectKind: string,
                                allowAll = true): readonly ResearchSpeedupChoice[] {
  if (bag === null) {
    return []
  }
  const out: ResearchSpeedupChoice[] = []
  for (const item of bag.items) {
    if (item.type !== 'SPEEDUP' || item.effectKind !== effectKind
        || (!allowAll && item.count <= 0)) {
      continue
    }
    // `BagItem` 里没有 `effectValue` —— 一张减多少秒**没下发**，所以这句不许编：
    // 只说手里有几张，减多少由服务端的回执说（想知道单价去道具详情那条读口）
    out.push({
      id: `${item.itemId}:one`, itemId: item.itemId, count: 1,
      label: item.name, detail: `用 1 张 · 持有 ${item.count} 张`,
    })
    if (allowAll && item.count > 1) {
      out.push({
        id: `${item.itemId}:all`, itemId: item.itemId, count: item.count,
        label: `${item.name} 全用`, detail: `一次用掉 ${item.count} 张 · 用不完的会退回`,
      })
    }
  }
  return out
}

/** 研究加速的候选（`effectKind=REDUCE_RESEARCH_SECONDS`，走 `/tech/speedUp`）。 */
export function buildResearchSpeedupChoices(bag: BagListResp | null): readonly ResearchSpeedupChoice[] {
  return buildSpeedupItemChoices(bag, 'REDUCE_RESEARCH_SECONDS')
}

/**
 * 训练 / 治疗加速的候选（`effectKind=REDUCE_TRAIN_SECONDS`）。
 *
 * <p><b>为什么两者共用一份</b>：`ArmyAppService.treatSpeedUp` 里写明治疗与训练共用"减少秒数"这一类道具 ——
 * 服务端要求 `itemId` 的 `effectKind` 必须正是 `REDUCE_TRAIN_SECONDS`（"秒数只能来自道具配置"）。
 * 而 `/army/treatSpeedUp` 的请求体只有 `{requestId, itemId}`（治疗是**全局一批**，没有 unitId/targetId）。
 * 两个军队端点每次只吃一张，因此只给「用 1 张」，不展示仅研究支持的「全用」。
 */
export function buildTrainSpeedupChoices(bag: BagListResp | null): readonly ResearchSpeedupChoice[] {
  return buildSpeedupItemChoices(bag, 'REDUCE_TRAIN_SECONDS', false)
}

/** 未放置建筑候选。地块能否放置由玩家点选坐标后交给服务端判定。 */
export function buildBuildChoices(city: CityListResp | null): readonly ChoiceOption[] {
  if (city === null) {
    return []
  }
  return (city.buildOptions ?? []).map((option: BuildOptionView) => ({
    id: option.configId,
    label: option.name,
    detail: buildOptionDetail(option),
  }))
}

/** 加速道具当前可选目标：正在升级的建筑 + 正在训练的兵种。 */
export function buildSpeedupChoices(city: CityListResp | null,
                                    army: ArmyListResp | null): readonly SpeedupChoice[] {
  const out: SpeedupChoice[] = []
  if (city !== null) {
    for (const building of city.buildings ?? []) {
      if (building.status !== 'UPGRADING' || building.remainingSeconds === null
          || building.remainingSeconds <= 0) {
        continue
      }
      out.push({
        id: building.id,
        targetId: building.id,
        label: `${building.name} Lv${building.level}`,
        detail: `建筑升级 · 剩余 ${formatSeconds(building.remainingSeconds)}`,
      })
    }
  }
  if (army !== null) {
    for (const unit of army.units ?? []) {
      if (unit.training <= 0 || unit.remainingSeconds === null
          || unit.remainingSeconds <= 0) {
        continue
      }
      out.push({
        id: unit.unitId,
        targetId: unit.unitId,
        label: `${unit.name} ×${unit.training}`,
        detail: `兵种训练 · 剩余 ${formatSeconds(unit.remainingSeconds)}`,
      })
    }
  }
  return out
}

/** 按关卡响应中的入场门槛筛选现役兵力，保留各阶 unitId 交给服务端。 */
export function buildLineupChoices(heroes: HeroListResp | null,
                                   army: ArmyListResp | null,
                                   restriction: UnitRestriction | undefined): readonly LineupChoice[] {
  if (heroes === null) {
    return []
  }
  const nameById = new Map<string, string>()
  for (const hero of heroes.heroes ?? []) {
    nameById.set(hero.heroId, hero.name)
  }
  const allowed = stageUnitTypes(restriction)
  const units: StageUnit[] = (army?.units ?? [])
    .filter(unit => unit.count > 0 && allowed.includes(unit.type))
    .map(unit => ({ unitId: unit.unitId, count: unit.count }))
  const troopCount = units.reduce((sum, unit) => sum + unit.count, 0)

  const out: LineupChoice[] = []
  for (const lineup of heroes.lineups ?? []) {
    if (lineup.main === null) {
      continue
    }
    // 挑战协议用数组下标表示站位。只省略末尾空槽，副二前面的空槽按服务端约定传空串。
    const slots = [lineup.main, lineup.sub1, lineup.sub2]
    const heroIds = [lineup.main]
    if (lineup.sub1 !== null || lineup.sub2 !== null) heroIds.push(lineup.sub1 ?? '')
    if (lineup.sub2 !== null) heroIds.push(lineup.sub2)
    const names = slots.map((heroId) => {
      if (heroId === null) {
        return '空位'
      }
      const name = nameById.get(heroId)
      return typeof name === 'string' && name.trim() !== '' ? name : '未知武将'
    })
    out.push({
      id: `lineup:${lineup.presetIndex}`,
      label: `编队 ${lineup.presetIndex + 1} · ${names[0]}`,
      detail: `${names.join(' / ')} · 兵力 ${troopCount} · 统帅 ${lineup.bonus.commandValue}`,
      heroes: heroIds,
      units,
    })
  }
  return out
}

/** 与服务端 StageUnitRule 一致。未知规则或兵种不能默认为无限制。 */
function stageUnitTypes(restriction: UnitRestriction | undefined): readonly UnitType[] {
  switch (restriction) {
    case 'NONE': return ['INFANTRY', 'CAVALRY', 'ARCHER', 'SIEGE']
    case 'NO_SIEGE': return ['INFANTRY', 'CAVALRY', 'ARCHER']
    case 'CAVALRY_ONLY': return ['CAVALRY']
    case 'RANGED_ONLY': return ['ARCHER', 'SIEGE']
    default: return []
  }
}

function buildOptionDetail(option: BuildOptionView): string {
  // `option.type` 是配置表的枚举原文（RESOURCE / MILITARY …），直接印出来就是玩家读到英文枚举 ——
  // 与收口清单 #255 的 `main_city` 同类。走 `buildingTypeName` 这一份映射。
  const parts = [buildingTypeName(option.type), `需要主城 ${option.requireMainLevel} 级`]
  if (option.requireBuilding !== null && option.requireBuilding.length > 0) {
    // **显示名走服务端下发的 `requireBuildingName`，绝不印 `requireBuilding`**：
    // 后者是 building.json 的行 id，拼上屏就是「前置 main_city」——#255 同族。
    // 旧服务端缺这一位时退成「前置建筑」这句人话：少一点提示只是信息少，多一个编号是界面在说黑话
    // （与 `QuestPanel.preQuestLabel` 同一条口径）。
    const name = option.requireBuildingName
    parts.push(name !== null && name.length > 0 ? `前置 ${name}` : '前置建筑')
  }
  return parts.join(' · ')
}

function formatSeconds(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const rest = safe % 60
  if (hours > 0) {
    return `${hours}小时${minutes}分`
  }
  if (minutes > 0) {
    return `${minutes}分${rest}秒`
  }
  return `${rest}秒`
}

/** 聊天消息行上的动作（B22 §一 3）。举报的四种原因与拉黑合并成一层选择：多一层嵌套选择器只会让人放弃。 */
export interface ChatActionChoice extends ChoiceOption {
  /** 'REPORT' 走举报（带 reason），其余分别走拉黑名单、关注与私聊 */
  readonly kind: 'REPORT' | 'BLOCK' | 'UNBLOCK' | 'FOLLOW' | 'UNFOLLOW' | 'PRIVATE'
  readonly reason: ReportReason | null
}

/**
 * 一条别人发的消息能做什么。
 *
 * <p>**举报的原因直接摆在选项里**（而不是先选"举报"再选原因）：举报是一个需要当场完成的小动作，
 * 两层选择器的第二层会让一半人放弃 —— 而放弃的那一半就变成了运营永远看不到的骚扰。
 *
 * <p>`blocked` 由调用方从服务端名单里读（组合根持有），这里不猜。
 */
export function buildChatActionChoices(blocked: boolean, following = false): readonly ChatActionChoice[] {
  return [
    { id: 'REPORT_ABUSE', kind: 'REPORT', reason: 'ABUSE', label: '举报：辱骂', detail: '人身攻击、恶意谩骂' },
    { id: 'REPORT_SPAM', kind: 'REPORT', reason: 'SPAM', label: '举报：刷屏', detail: '广告、复读、无意义刷屏' },
    { id: 'REPORT_CHEAT', kind: 'REPORT', reason: 'CHEAT_SUSPECT', label: '举报：疑似作弊', detail: '交给运营与反作弊判定' },
    { id: 'REPORT_OTHER', kind: 'REPORT', reason: 'OTHER', label: '举报：其他', detail: '说不上来但觉得不对' },
    { id: 'PRIVATE', kind: 'PRIVATE', reason: null, label: '私聊他', detail: '直接开一段一对一会话' },
    following
      ? { id: 'UNFOLLOW', kind: 'UNFOLLOW', reason: null, label: '取消关注', detail: '不再出现在我的关注列表里' }
      : { id: 'FOLLOW', kind: 'FOLLOW', reason: null, label: '关注他', detail: '看他在不在线，随时找他说话' },
    blocked
      ? { id: 'UNBLOCK', kind: 'UNBLOCK', reason: null, label: '取消拉黑', detail: '恢复与他的私聊' }
      : { id: 'BLOCK', kind: 'BLOCK', reason: null, label: '拉黑', detail: '不再看到他的消息（不影响战斗）' },
  ]
}
