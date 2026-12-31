/**
 * 职责：客户端 API 适配层 —— 把 12 个 Controller 的端点绑成类型安全的方法，
 *       并在每次成功响应后统一做时钟校准、Store 写入与世界模型喂数据。
 * 依赖：net/NetModule、game/store/Store、core/TimeSync、game/world/WorldContext、生成的契约类型。
 *
 * <p><b>这一层是「场景」与「传输」之间唯一缺的那块</b>。场景层的数据入口是 {@code attach(resp)}、
 * 意图出口是 {@code onXxx} 回调，它们刻意不碰网络（换传输实现不用动表现层）；
 * 本类就是接线的人：把回调翻译成带 requestId 的请求，把响应喂回场景。
 *
 * <p><b>与 GameSession 同一条纪律（铁律 2、3）：本类是客户端少数几个会写入 Store 的地方</b>。
 * 它不做任何数值判定 —— 不校验战力、不计算产出、不预测战斗结果、不猜服务端会不会同意。
 * 服务端返回什么就是什么。
 *
 * <p><b>每个响应都是一次免费的时钟校准</b>：信封里恒有 serverNow，
 * 所以每次 ok 都调一次 {@code TimeSync.offer(rtt, serverNow - sentAt)}。
 * 这正是 TimeSync 存在的理由 —— 单次采样含一个单程网络延迟，
 * 必须由它做 rtt/2 补偿 + 加权平均 + 抖动剔除，本类只负责把样本递过去。
 *
 * <p><b>变更类接口默认不入离线队列</b>。NetModule 有这个能力（幂等请求可安全重放），
 * 但「玩家三小时前点的那次抽卡在网络恢复后悄悄执行」是一个产品决策而不是技术决策：
 * 它会扣掉玩家当下的资源去兑现一个他已经忘了的操作。所以默认失败即失败并如实提示，
 * 需要入队的端点由调用方显式打开 {@code queueWhenOffline}（绝不静默失败）。
 */

import type { TimeSync } from '../../core/TimeSync'
import type { NetModule, NetOutcome } from '../../net/NetModule'
import type { Store } from '../store/Store'
import {
  applyExileResult, bindWorldRequester, feedMarches, feedTimeOffset, feedViewport, initializeWorld, worldModel,
} from '../world/WorldContext'
import type { WorldActionResult } from '../world/WorldContext'
import type {
  AvatarFrameListResp, PowerDetailResp, StaminaBuyReq, StaminaBuyResp, StaminaResp, WearFrameReq,
  WearFrameResp,
} from '../../net/generated/Protocol'
import type {
  BattlePassClaimReq, BattlePassClaimResp, BattlePassStatusResp,
} from '../../net/generated/BattlePassProtocol'
import type {
  LevelRewardClaimReq, LevelRewardClaimResp, LevelRewardListResp,
} from '../../net/generated/LevelRewardProtocol'
import type {
  CityHarvestLearningResp, CityCancelReq, CityCancelResp, CityCollectReq, CityCollectResp, CityListResp, CityPauseReq,
  CityPauseResp, CityResumeReq, CityResumeResp, CityUpgradeReq,
  CityUpgradeResp, SpeedUpReq, SpeedUpResp,
} from '../../net/generated/CityProtocol'
import type { ResourceDetailResp } from '../../net/generated/BagProtocol'
import type {
  BagListResp, ItemUseReq, ItemUseResp, OpenBatchReq, OpenBatchResp,
} from '../../net/generated/BagProtocol'
import type {
  ArmyListResp, ArmyTreatSpeedUpReq, ArmyUnitReq, AutoTrainReq, AutoTrainResp, TrainCancelResp,
  TrainReq, TrainResp,
  TreatReq, TreatResp,
} from '../../net/generated/ArmyProtocol'
import type {
  GachaDrawReq, GachaDrawResp, GachaPoolsResp, GachaProbResp, HeroEquipReq, HeroGrowResp, HeroIdReq, HeroItemReq,
  HeroLevelUpReq, HeroListResp, SetLineupReq, SetLineupResp,
} from '../../net/generated/HeroProtocol'
import type {
  ExileReq, ExileResp, GatherResp, MarchIdReq, MarchListResp, MarchReq, MarchResp, RecallResp,
  ScoutListResp, ScoutReq,
  SearchTargetsReq, SearchTargetsResp, ViewportReq, ViewportResp,
} from '../../net/generated/WorldProtocol'
import type {
  BattleReportBrief, BattleReportListResp, BattleReportPageResp, BattleReportResp, ReportShareReq, ReportShareResp,
} from '../../net/generated/BattleProtocol'
import type {
  AppVersionReq, AppVersionResp, CrashReportReq, CrashReportResp, TrackBatchReq, TrackBatchResp, TrackEvent,
} from '../../net/generated/OpsProtocol'
import type {
  ChallengeStageReq, ChallengeStageResp, StageListResp, SweepReq, SweepResp,
} from '../../net/generated/StageProtocol'
import type {
  BlockListView,
  BlockReq,
  FollowReq,
  FriendListView,
  ReportReq,
  ReportResp,
  AllianceApplicationListResp, AllianceCreateReq, AllianceDonateReq, AllianceDonateResp,
  AllianceIdReq, AllianceMemberReq,
  AllianceListResp, AllianceReviewReq, AllianceRoleReq, AllianceSelfReq, AllianceSyncReq,
  AllianceSyncResp,
  AllianceTechReq, AllianceTechResp, ChatListReq, ChatListResp, ChatSendReq, ChatSendResp,
  HelpReq, HelpResp, PermissionListResp, RallyJoinReq, RallyPolicyResp, RallyResp, SocialEventAckReq,
  SocialCreatePolicyResp, SocialHelpListResp, SocialSummaryResp, SquadCreateReq, SquadIdReq,
  SquadListResp, SquadMemberReq, SquadRallyReq,
  SquadSelfReq, AllianceRallyReq, NationRallyReq, ReddotTreeResp, RallyListResp,
} from '../../net/generated/SocialProtocol'
import type { ShopBuyReq, ShopBuyResp, ShopCurrency, ShopListResp } from '../../net/generated/ShopProtocol'
import type { QuestClaimReq, QuestClaimResp, QuestListResp } from '../../net/generated/QuestProtocol'
import type { QuestScope } from '../quest/QuestScope'
import type {
  MailClaimAllReq, MailClaimAllResp, MailListResp, MailReadReq, MailReadResp,
} from '../../net/generated/MailProtocol'
import type {
  ActivityClaimReq, ActivityClaimResp, ActivityListResp,
} from '../../net/generated/ActivityProtocol'
import type { CardClaimReq, CardClaimResp, CardStatusResp, CreateOrderReq, CreateOrderResp, GachaHistoryResp, GiftPopupResp, OrderStatusResp } from '../../net/generated/PayProtocol'
import type {
  GuideProgressReq, GuideProgressResp, GuideScriptResp,
} from '../../net/generated/GuideProtocol'
import type {
  RankListResp, RankSnapshotResp, RankType,
} from '../../net/generated/RankProtocol'
import type { SeasonStatusResp } from '../../net/generated/SeasonProtocol'
import type {
  TechCancelReq, TechCancelResp, TechListView, TechResearchReq, TechResearchResp,
  TechSpeedUpReq, TechSpeedUpResp,
} from '../../net/generated/TechProtocol'
import type { EquipForgeReq, EquipForgeResp, EquipInstanceListView, EquipInstancePageView, EquipInstanceView } from '../../net/generated/EquipProtocol'
import type { NoticeListResp } from '../../net/generated/NoticeProtocol'
import type {
  NationAppointReq, NationCapitalMigrationReq, NationCapitalMigrationResp,
  NationDisbandReq, NationDisbandResp, NationDiplomacyReq, NationDiplomacyResp,
  NationFoundReq, NationJoinReq, NationLeaveReq, NationLeaveResp, NationPolicyProposeReq,
  NationPolicyProposeResp, NationPolicyRoundView, NationPolicyVoteReq, NationPolicyVoteResp,
  NationResp, NationTreasuryResp, NationTreasurySpendReq, NationTreasurySpendResp,
  NationRelationsResp, WarCooldownsResp, WarDeclareReq, WarGoalClaimReq, WarGoalClaimResp,
  WarStatusResp,
} from '../../net/generated/NationProtocol'
import type {
  NationTechListView, NationTechResearchReq, NationTechResearchResp,
} from '../../net/generated/NationTechProtocol'
export interface GameApiDeps {
  readonly net: NetModule
  readonly store: Store
  readonly timeSync: TimeSync
  readonly now: () => number
  readonly newRequestId: () => string
}

export class GameApi {
  private readonly deps: GameApiDeps
  private worldReady = false
  private sessionGeneration = 0
  private powerRead = 0
  private worldGeneration = 0

  constructor(deps: GameApiDeps) {
    this.deps = deps
  }

  /** 登录开始即失效旧请求，先于新身份和新世界写入。 */
  beginSession(): void {
    this.sessionGeneration++
    this.deps.net.invalidatePlayerRequests()
    this.leaveWorld()
  }

  // ---------- 玩家与战力（B01 / B08） ----------

  /** GET /player/power。成功后写入 Store.power —— 战力明细面板与顶部横幅都读它。 */
  async playerPower(): Promise<NetOutcome<PowerDetailResp>> {
    // 面板的迟到保护挡不住这里的 Store 写入，横幅也只接受最新一次明细。
    const read = ++this.powerRead
    const session = this.sessionGeneration
    const outcome = await this.read<PowerDetailResp>('/player/power', undefined, true)
    if (read !== this.powerRead || session !== this.sessionGeneration) return this.staleOutcome()
    if (outcome.kind === 'ok') {
      this.deps.store.patch({ power: outcome.data.power, serverNow: outcome.data.serverNow })
    }
    return outcome
  }

  /** GET /stamina/view（B09 §5）。 */
  staminaView(): Promise<NetOutcome<StaminaResp>> {
    return this.read<StaminaResp>('/stamina', undefined, true)
  }

  /**
   * GET /rank/list?type=&page=（B23 §一 1）。纯读，客户端不做任何名次计算（B23 禁止项）。
   *
   * <p>`page` 出界由服务端夹到最后一页（而不是回空页）：所以这里不预判范围，
   * 直接把服务端回显的 `page` 写进界面 —— 玩家点"下一页"点到头时，看到的是最后一页而不是一片空白。
   */
  rankList(type: RankType, page: number, size: number): Promise<NetOutcome<RankListResp>> {
    return this.read<RankListResp>('/rank/list', { type, page, size }, true)
  }

  /** GET /rank/snapshot?type=&dayKey=（B23 §一 2 的申诉读取；只回自己那一行）。 */
  rankSnapshot(type: RankType, dayKey: string): Promise<NetOutcome<RankSnapshotResp>> {
    return this.read<RankSnapshotResp>('/rank/snapshot', { type, dayKey }, true)
  }

  /**
   * GET /season/status（V04-S1）。**不要求身份**：阶段与时限是全服信息，
   * 带身份时才多回 `myRank` 与荣耀三件套。
   *
   * <p>未启用赛季时服务端把 `phase` / 日期一律回 null（不是 0）——
   * 客户端按 null 把整块收起，不显示"第 0 天"。
   */
  seasonStatus(): Promise<NetOutcome<SeasonStatusResp>> {
    // 匿名读取仍可用，退避重试不得从匿名或旧玩家变成另一个玩家。
    return this.read<SeasonStatusResp>('/season/status', undefined, true)
  }

  /**
   * GET /tech/list（V03-a-S1 研究页读侧）。**要身份**：`level` 是"我研究到几级了"，
   * 与阶段那种全服信息不同。
   *
   * <p>响应里已经带了 `canResearch` / `blockedReason` / `nextCost` / `nextTimeSec` ——
   * 客户端不再自己判前置、不算曲线（判一遍只会与服务器分叉）。
   */
  techList(): Promise<NetOutcome<TechListView>> {
    return this.read<TechListView>('/tech/list')
  }

  /**
   * POST /tech/research（V03-a-S1 只接了读侧，这一条是玩家真正要的那一半）。
   *
   * <p>服务端依次校验：行存在 → 未满级 → 队列空 → 学院等级够 → 资源够，顺序与城建一致
   * （先把"不该花的钱"挡住再扣）。响应带回扣掉的资源与算出的时长，界面据此更新，不必再拉一次列表。
   */
  techResearch(req: Omit<TechResearchReq, 'requestId'>): Promise<NetOutcome<TechResearchResp>> {
    return this.mutate<TechResearchReq, TechResearchResp>('/tech/research', req)
  }

  /**
   * 取消当前研究。**请求里没有 techId**：一次一队列，队列里那一项就是被取消的那一项 ——
   * 让客户端再传一次等于给它一个说错的机会。返还比例与城建共用一份配置（服务端算，客户端只念）。
   */
  techCancel(): Promise<NetOutcome<TechCancelResp>> {
    return this.mutate<TechCancelReq, TechCancelResp>('/tech/cancel', {})
  }

  /**
   * 用研究加速道具推进当前研究。道具必须是 `type=SPEEDUP` 且 `effectKind=REDUCE_RESEARCH_SECONDS`
   * 那一种 —— 建造令与训练令走到这里会被服务端拒（它宁可响一声，也不静默按另一种加速处理），
   * 所以候选由 `effectKind` 这一列筛，不按 id 硬编码。
   */
  techSpeedUp(req: Omit<TechSpeedUpReq, 'requestId'>): Promise<NetOutcome<TechSpeedUpResp>> {
    return this.mutate<TechSpeedUpReq, TechSpeedUpResp>('/tech/speedUp', req)
  }

  /**
   * GET /equip/instances（V03-b-S1 读侧）。**要身份**：这些是"我拥有的装备实例"。
   *
   * <p>响应里已经带了 `canForge` / `blockReason` / `nextCostIron` —— 客户端不再自己判前置、不重算铁耗曲线。
   */
  async equipInstances(isCurrent?: () => boolean): Promise<NetOutcome<EquipInstanceListView>> {
    const session = this.sessionGeneration
    const player = this.deps.net.currentPlayerId
    const instances: EquipInstanceView[] = []
    const seen = new Set<string>()
    const invalid = (): NetOutcome<EquipInstanceListView> => ({
      kind: 'network', message: '装备清单已变化，请重新查看', queued: false, requestId: null,
    })
    let first: EquipInstancePageView | undefined
    let serverNow = 0
    // 只在同一玩家的完整快照收齐后交付。中途失败不能用部分列表覆盖穿戴和强化状态。
    while (true) {
      const query = { paged: true, offset: first ? instances.length : undefined, snapshot: first?.snapshot }
      const page = await this.read<EquipInstancePageView | EquipInstanceListView>('/equip/instances', query, true, isCurrent)
      if (session !== this.sessionGeneration || player !== this.deps.net.currentPlayerId ||
          isCurrent?.() === false) return this.staleOutcome()
      if (page.kind !== 'ok') return page
      const data = page.data
      if (!Array.isArray(data?.instances) || !Number.isSafeInteger(data.serverNow) ||
          data.serverNow < serverNow) return invalid()
      serverNow = data.serverNow
      if ('snapshot' in data) {
        if (typeof data.snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(data.snapshot) ||
            !Number.isSafeInteger(data.totalCount) || data.totalCount < 0 ||
            data.offset !== instances.length || instances.length + data.instances.length > data.totalCount ||
            (!data.instances.length && data.totalCount !== 0)) return invalid()
        if (!first) first = data
        if (data.snapshot !== first.snapshot || data.totalCount !== first.totalCount) return invalid()
      } else if (first || 'offset' in data || 'totalCount' in data) {
        return invalid()
      }
      for (const row of data.instances) {
        if (!GameApi.validEquipRow(row) || seen.has(row.uid)) return invalid()
        seen.add(row.uid)
        instances.push(row)
      }
      // 旧服忽略查询参数，只有首次请求允许直接接收无分页字段的完整结果。
      if (!first || instances.length === first.totalCount) return { ...page, data: { instances, serverNow } }
    }
  }

  /** 只检查清单契约，强化资格和价格仍由服务端判定。旧服可能省略未穿戴的归属字段。 */
  private static validEquipRow(row: EquipInstanceView): boolean {
    return typeof row?.uid === 'string' && row.uid.trim() !== '' && row.uid.length <= 32
      && typeof row.equipId === 'string' && row.equipId.trim() !== ''
      && typeof row.name === 'string' && row.name.trim() !== ''
      && ['WEAPON', 'ARMOR', 'MOUNT', 'ACCESSORY'].includes(row.slot)
      && ['N', 'R', 'SR', 'SSR'].includes(row.rarity)
      && Number.isSafeInteger(row.forgeMax) && row.forgeMax >= 1
      && [row.forgeLevel, row.mightFixed, row.commandFixed, row.wisdomFixed, row.nextCostIron]
        .every(n => Number.isSafeInteger(n) && n >= 0)
      && typeof row.canForge === 'boolean'
      && ['NONE', 'MAX_LEVEL', 'IRON_LOW'].includes(row.blockReason)
      && (row.wornByHeroId == null || (typeof row.wornByHeroId === 'string' && row.wornByHeroId.trim() !== ''))
  }

  /**
   * POST /equip/forge。强化**一件**装备一级（B20 块②：纯消耗、必成，没有「一键 +5」）。
   *
   * <p><b>必须带幂等键</b>：契约里写明这是全链"唯一一处『重试比不重试更糟』的地方" ——
   * 双击或客户端重试会一次扣两级铁。`requestId` 由请求层注入（与城建/训练/研究同一套机制）。
   *
   * <p>入参要 **uid（实例号）不是配置行 id**：传行 id 服务端回 `PARAM_INVALID`。
   */
  forgeEquip(req: Omit<EquipForgeReq, 'requestId'>): Promise<NetOutcome<EquipForgeResp>> {
    return this.mutate<EquipForgeReq, EquipForgeResp>('/equip/forge', req, false, true)
  }

  /** POST /stamina/buy。扣金币与体力上限判定都在服务端。 */
  staminaBuy(req: Omit<StaminaBuyReq, 'requestId'>): Promise<NetOutcome<StaminaBuyResp>> {
    return this.mutate<StaminaBuyReq, StaminaBuyResp>('/stamina/buy', req, false, true)
  }

  // ---------- 国家（B13，V13-S1：入籍 + 国库） ----------

  /**
   * GET /nation —— 我现在有没有国家。
   *
   * <p><b>「不在任何国家」是业务拒绝（13000 NATION_NOT_FOUND），不是网络失败</b>：
   * 两种结局含义完全不同 —— 前者是面板的正常起点，后者要提示重试。
   * 所以调用方必须按 `kind` + `code` 分开处理，**不许把 13000 当成"面板打不开"**。
   *
   * <p>也是个带副作用的读：服务端在这一次读里先结清当周周税（与 `/nation/treasury` 同理），
   * 所以面板每次打开都真拉，不缓存。
   */
  nationView(): Promise<NetOutcome<NationResp>> {
    return this.read<NationResp>('/nation')
  }

  /**
   * GET /nation/war —— 当前这一场国战的状态（B13 承载切片 1 的读口，B21 §二 点名的 `WarStatusResp`）。
   *
   * <p><b>「现在没有仗」是正常返回而不是错误</b>：`hasWar=false` 时 `phase`/`startedAt`/`capitalHolder`
   * 一并缺席（协议刻意不给它们填 0 或空串 —— 一个事实只允许一种表示），所以调用方按 `hasWar` 分支，
   * **不要拿 `phase === null` 当"没仗"**：那会把"字段缺了"和"真没有仗"混成同一件事。
   *
   * <p>这个口带惰性推进（服务端在这一次读里结算到期的那一场），所以面板每次打开都真拉，不缓存 ——
   * 与 {@link nationView} 那条同一条理由。
   */
  /**
   * GET /nation/relations —— 本国对全部已知国家的关系表（只读）。
   *
   * <p><b>为什么除了外交写口还要这一读</b>：写口回的那张表只在"改关系"那一次是新的 ——
   * 宣战（`/nation/war/declare`）也会把对目标国那一行置成 HOSTILE，而它回的是国战状态不是关系表。
   * 没有这一读，玩家宣完战切到外交页看到的还是旧关系。
   */
  nationRelations(): Promise<NetOutcome<NationRelationsResp>> {
    return this.read<NationRelationsResp>('/nation/relations')
  }

  /**
   * GET /nation/war/cooldowns —— **我国**对仍在冷却中的各目标的剩余秒数（#755）。
   *
   * <p>面板拿它把候选目标里还在冷却的那些灰掉并写下"还要等多久" —— 口径与宣战那一枪共用同一个判据，
   * 所以灰下去的那一刻正是服务端会拒的那一刻（客户端不自己算冷却：那是第二真源）。
   */
  warCooldowns(): Promise<NetOutcome<WarCooldownsResp>> {
    return this.read<WarCooldownsResp>('/nation/war/cooldowns')
  }

  /**
   * POST /nation/war/goal/claim —— 领这一场的全服目标奖励（B13 §一 §7；每人每场一次）。
   *
   * <p>**幂等键只挡网络重放**：同一个人换一条请求再点一次，靠的是服务端那份领取名单（回 13025）。
   * 所以界面上"已领取"那一态不能只靠本地记 —— 它是服务端 `myGoalClaimed` 下发的。
   */
  claimWarGoal(req: Omit<WarGoalClaimReq, 'requestId'>): Promise<NetOutcome<WarGoalClaimResp>> {
    return this.mutate<WarGoalClaimReq, WarGoalClaimResp>('/nation/war/goal/claim', req)
  }

  warStatus(): Promise<NetOutcome<WarStatusResp>> {
    return this.read<WarStatusResp>('/nation/war')
  }

  /**
   * POST /nation/war/declare —— 对本国之外的某一个国家宣战（B13 §一 §7 的开局那一步）。
   *
   * <p>**幂等键由 {@link mutate} 每次新生成**：一次确认 = 一次新意图；重复提交不会开第二场
   * （服务端那条「同时只有一场未结束的仗」在存储层挡）。**客户端不许自己判冷却或权限**：
   * 两种情况服务端都会给带理由的拒绝码（`WAR_DECLARE_COOLDOWN` / `SOCIAL_PERMISSION_DENIED`），
   * 原样显示即可 —— 自己算一遍就是留一个与表分叉的第二真源。
   */
  declareWar(req: Omit<WarDeclareReq, 'requestId'>): Promise<NetOutcome<WarStatusResp>> {
    return this.mutate<WarDeclareReq, WarStatusResp>('/nation/war/declare', req)
  }

  /**
   * POST /nation/found —— 建国。
   *
   * <p><b>幂等键是必需且不能省的那一种</b>：契约里写明建国重放会造出两个同名国家
   * （并发时"查重名 → 写库"之间没有锁，两次都能通过）。`requestId` 由 mutate 统一注入。
   *
   * <p>三条前置（主城 16 级 / 开服 D14 / 在某联盟中）全在服务端判，协议里也没有
   * 「我已满足前置」这种字段 —— 客户端不做这个判断，被拒时把 `detail` 原样显示。
   */
  foundNation(req: Omit<NationFoundReq, 'requestId'>): Promise<NetOutcome<NationResp>> {
    return this.mutate<NationFoundReq, NationResp>('/nation/found', req)
  }

  /** 迁都只提交意向坐标；权限、目标格及旧都城前置全部由服务端裁决。 */
  migrateNationCapital(req: Omit<NationCapitalMigrationReq, 'requestId'>): Promise<NetOutcome<NationCapitalMigrationResp>> {
    return this.mutate<NationCapitalMigrationReq, NationCapitalMigrationResp>('/nation/capital/migrate', req, false, true)
  }

  /**
   * POST /nation/join —— 盟主代表全盟加入一个国家。
   *
   * <p>发起权按「你是不是这个盟的盟主」判，**不查 role_permission**（入籍那一刻人还不在目标国）。
   * 能不能加入（冷却 / 名额 / 是否已属他国）也全在服务端，客户端只指名 `nationId`。
   */
  joinNation(req: Omit<NationJoinReq, 'requestId'>): Promise<NetOutcome<NationResp>> {
    return this.mutate<NationJoinReq, NationResp>('/nation/join', req)
  }

  /**
   * POST /nation/leave —— 全盟退出所属国家。
   *
   * <p><b>这条不回国家视图</b>（`NationLeaveResp`）：退出后已经没有国家可看了，
   * 回一份再也无权查询的视图会让客户端刷新到一个假入口上。唯一要立刻显示的是
   * 「什么时候能再入籍」，而那个时刻必须由服务端下发（`cooldownUntil`）——
   * 客户端自己拿 24 小时去加，会在本地钟偏时出现"显示能加入、服务端却拒绝"。
   */
  leaveNation(): Promise<NetOutcome<NationLeaveResp>> {
    return this.mutate<NationLeaveReq, NationLeaveResp>('/nation/leave', {})
  }

  /**
   * POST /nation/disband —— 解散国家（不可逆，且连带全体成员联盟的入籍冷却）。
   *
   * <p>回的是审计四件套（哪个国、叫什么、带着几个联盟、核销了多少钱），不是视图。
   * 界面上「解散」必须二次确认：国库是公共资产，一笔静默消失的钱正是 B13 §三 要防的形状。
   */
  disbandNation(): Promise<NetOutcome<NationDisbandResp>> {
    return this.mutate<NationDisbandReq, NationDisbandResp>('/nation/disband', {})
  }

  /**
   * GET /nation/treasury —— 国库余额与流水。
   *
   * <p>**余额与流水在同一个响应里**（契约里写明理由：分两次查会拿到两个时刻的数，
   * 而"余额与流水对不上"正是这张表唯一要防的那种形状）。这也是带副作用的读，每次打开都真拉。
   *
   * <p>谁能读：本国任一成员联盟的成员 —— 只给国王看等于没有。
   */
  nationTreasury(): Promise<NetOutcome<NationTreasuryResp>> {
    return this.read<NationTreasuryResp>('/nation/treasury')
  }

  /**
   * POST /nation/treasury/spend —— 国库支出。
   *
   * <p>`payeeType` 两类：PLAYER 俸禄（扣账后走发放器发 GOLD）、SINK 消耗性用途
   * （国家科技 / 国战增益，没有收款人）。**两者都给或都不给都会被服务端拒** ——
   * 含糊的支给对象是这张日志最怕的东西，所以调用方只能把「选中的那一种」原样传上去。
   *
   * <p>两种失败是两个错误码（13010 余额不足 / 13011 超本周限额），玩家的下一步不同，
   * 所以**不许在客户端把它们合成一句话**。
   */
  spendTreasury(req: Omit<NationTreasurySpendReq, 'requestId'>): Promise<NetOutcome<NationTreasurySpendResp>> {
    return this.mutate<NationTreasurySpendReq, NationTreasurySpendResp>('/nation/treasury/spend', req)
  }

  // ---------- 国家 S2（B13 §2 任命 / §5 外交 / B20 块③ 国家科技） ----------

  /**
   * POST /nation/appoint —— 任命一名成员担任官职。
   *
   * <p>入参是 **`playerId` 而不是 allianceId**：被任命者必须属于某个已入籍的联盟，
   * 而个人不能脱离联盟单独入籍（所以服务端按 `allianceOf(targetId)` 反查）。
   * Bot 会被合规闸门拒绝（`bots.requireMayHoldOffice`）—— 协议里没有任何字段能让客户端
   * 声明「这个人是真人」，所以这条线客户端绕不过。
   *
   * <p>回的是**操作后的完整国家视图**（`NationResp`），面板据此刷新，不必再查一次。
   */
  appointNationOffice(req: Omit<NationAppointReq, 'requestId'>): Promise<NetOutcome<NationResp>> {
    return this.mutate<NationAppointReq, NationResp>('/nation/appoint', req)
  }

  /**
   * POST /nation/diplomacy —— 变更与另一个国家的外交关系。
   *
   * <p><b>关系直接决定 `mayAttackNation`**：盟约之间不能互相攻击、敌对之间才可以 ——
   * 所以这不是一个装饰性的标签，改一次就立刻改变「谁能打谁」。
   *
   * <p>**单方面声明、双方都记着才成立**（2026-09-13 裁决 C21）：一份 `ALLIED` 只有两侧都记着
   * 同一个关系才双向禁攻。屏上因此不能说"结盟成功"就等于"条约已生效"。
   *
   * <p>**写口回的这张表只是"变更之后"那一刻的**：只读入口是 `nationRelations()`
   * （`GET /nation/relations`），两者一起用 —— 写口立刻改，读口把别处造成的改动拉回屏幕。
   */
  setNationDiplomacy(req: Omit<NationDiplomacyReq, 'requestId'>): Promise<NetOutcome<NationDiplomacyResp>> {
    return this.mutate<NationDiplomacyReq, NationDiplomacyResp>('/nation/diplomacy', req)
  }

  /**
   * GET /nation/tech —— 国家科技整棵树 + 当前账本 + 国库余额。
   *
   * <p>**要身份**：花钱的与看账的都是本国成员，而"看得到"本身就是审计的一部分
   * （与 `/nation/treasury` 同一条理由：只给国王看等于没有）。
   *
   * <p>行里的 `canResearch` / `blockedReason` / `nextCostTreasury` 都是服务端算好的，
   * 客户端不再自己判等级与余额。
   */
  nationTech(): Promise<NetOutcome<NationTechListView>> {
    return this.read<NationTechListView>('/nation/tech')
  }

  /**
   * POST /nation/tech/research —— 研究一级国家科技（国库出资，走 `sink:NATIONAL_TECH` 核销）。
   *
   * <p>即时生效、没有队列与完成时刻；回执带花掉多少与扣完剩多少 —— 国库是公共账，
   * 界面不回余额就得再拉一次列表才能确认钱只扣了一次。
   *
   * <p><b>幂等键在这一条比个人科技更要紧</b>：国库是公共池，弱网重投若不去重，
   * 症状是同一级研究扣了两笔公共钱，而没有任何一个人的余额因此变少。
   */
  researchNationTech(req: Omit<NationTechResearchReq, 'requestId'>): Promise<NetOutcome<NationTechResearchResp>> {
    return this.mutate<NationTechResearchReq, NationTechResearchResp>('/nation/tech/research', req)
  }

  // ---------- 国策（B13 §4，2026-09-30） ----------

  /**
   * GET /nation/policy —— 国策轮次全量视图。
   *
   * <p><b>这个「读」会推进轮次</b>（服务端惰性结算），所以它不是纯查询：
   * 面板打开一次就等于替这个国家推了一次时间，返回的 `serverNow` / `nextVoteAt` /
   * `voteEndsAt` 是推进之后的那一份。
   */
  nationPolicy(): Promise<NetOutcome<NationPolicyRoundView>> {
    return this.read<NationPolicyRoundView>('/nation/policy')
  }

  /**
   * POST /nation/policy/propose —— 提案。
   *
   * <p>请求里**没有金额**：国库三用途（科技 / 国战增益 / 俸禄）里没有国策，
   * 所以这一条不消耗任何资源。回执带整份轮次视图，提案面板据此刷新，不再多发一次查询
   * —— 多发一次就会看到两个时刻的数（提案刚被投掉、面板还挂着上一份）。
   */
  proposeNationPolicy(req: Omit<NationPolicyProposeReq, 'requestId'>): Promise<NetOutcome<NationPolicyProposeResp>> {
    return this.mutate<NationPolicyProposeReq, NationPolicyProposeResp>('/nation/policy/propose', req)
  }

  /**
   * POST /nation/policy/vote —— 对一条提案投赞成或反对。
   *
   * <p><b>幂等键在这一条比提案更要紧</b>：重放一次投票会让票数凭空 +1，而公示的两个数字
   * （票数与参与者名单）都从这份账本算出来 —— 票数与名单对不上正是这一格唯一要防的形状。
   */
  voteNationPolicy(req: Omit<NationPolicyVoteReq, 'requestId'>): Promise<NetOutcome<NationPolicyVoteResp>> {
    return this.mutate<NationPolicyVoteReq, NationPolicyVoteResp>('/nation/policy/vote', req)
  }

  // ---------- 城建（B03） ----------

  /**
   * GET /city/list。
   *
   * <p>这是个「带副作用的读」：服务端会顺带收割到点的升级（惰性结算，不跑定时器）。
   * 所以面板每次打开都调它，而不是只在登录后调一次。
   */
  cityHarvestLearning(): Promise<NetOutcome<CityHarvestLearningResp>> {
    return this.read<CityHarvestLearningResp>('/city/harvest-learning', undefined, true)
  }

  async cityList(): Promise<NetOutcome<CityListResp>> {
    const outcome = await this.read<CityListResp>('/city/list', undefined, true)
    if (outcome.kind === 'ok') {
      // ResourceStateView 与 Store 的 ResourceState 结构完全一致（同一个 Schema 的两份拷贝），
      // 所以可以整体替换。刻意不做逐字段合并：合并意味着客户端在猜哪个字段更权威
      this.deps.store.patch({ resources: outcome.data.resources, serverNow: outcome.data.serverNow })
    }
    return outcome
  }

  cityUpgrade(req: Omit<CityUpgradeReq, 'requestId'>): Promise<NetOutcome<CityUpgradeResp>> {
    return this.mutate<CityUpgradeReq, CityUpgradeResp>('/city/upgrade', req)
  }

  citySpeedUp(req: Omit<SpeedUpReq, 'requestId'>): Promise<NetOutcome<SpeedUpResp>> {
    return this.mutate<SpeedUpReq, SpeedUpResp>('/city/speedUp', req)
  }

  cityCancel(req: Omit<CityCancelReq, 'requestId'>): Promise<NetOutcome<CityCancelResp>> {
    return this.mutate<CityCancelReq, CityCancelResp>('/city/cancel', req)
  }

  /** 暂停升级（B03 §2）。暂停不返还资源，只把剩余时间冻在服务端。 */
  cityPause(req: Omit<CityPauseReq, 'requestId'>): Promise<NetOutcome<CityPauseResp>> {
    return this.mutate<CityPauseReq, CityPauseResp>('/city/pause', req)
  }

  /** 恢复升级：把暂停的那段时间还给这栋楼。 */
  cityResume(req: Omit<CityResumeReq, 'requestId'>): Promise<NetOutcome<CityResumeResp>> {
    return this.mutate<CityResumeReq, CityResumeResp>('/city/resume', req)
  }

  cityCollect(req: Omit<CityCollectReq, 'requestId'>): Promise<NetOutcome<CityCollectResp>> {
    return this.mutate<CityCollectReq, CityCollectResp>('/city/collect', req, false, true)
  }

  // ---------- 资源与背包（B04） ----------

  /** GET /resource/detail。产出明细面板的数据源（Σ明细必须等于 perHour，验收 5）。 */
  resourceDetail(): Promise<NetOutcome<ResourceDetailResp>> {
    return this.read<ResourceDetailResp>('/resource/detail', undefined, true)
  }

  /** GET /bag/list。type 为 null 时不带该参数（服务端 required=false，空串与缺参是两种语义）。 */
  bagList(type: string | null = null): Promise<NetOutcome<BagListResp>> {
    return this.read<BagListResp>('/bag/list', { type }, true)
  }

  itemUse(req: Omit<ItemUseReq, 'requestId'>): Promise<NetOutcome<ItemUseResp>> {
    return this.mutate<ItemUseReq, ItemUseResp>('/item/use', req, false, true)
  }

  itemOpenBatch(req: Omit<OpenBatchReq, 'requestId'>): Promise<NetOutcome<OpenBatchResp>> {
    return this.mutate<OpenBatchReq, OpenBatchResp>('/item/openBatch', req, false, true)
  }

  // ---------- 军队与医院（B05） ----------

  /** GET /army/list。同样是「带副作用的读」：会顺带收割到点的训练与治疗。 */
  armyList(): Promise<NetOutcome<ArmyListResp>> {
    return this.read<ArmyListResp>('/army/list', undefined, true)
  }

  armyTrain(req: Omit<TrainReq, 'requestId'>): Promise<NetOutcome<TrainResp>> {
    return this.mutate<TrainReq, TrainResp>('/army/train', req, false, true)
  }

  armyCancel(req: Omit<ArmyUnitReq, 'requestId'>): Promise<NetOutcome<TrainCancelResp>> {
    return this.mutate<ArmyUnitReq, TrainCancelResp>('/army/cancel', req)
  }

  armySpeedUp(req: Omit<ArmyUnitReq, 'requestId'>): Promise<NetOutcome<TrainResp>> {
    return this.mutate<ArmyUnitReq, TrainResp>('/army/speedUp', req, false, true)
  }

  armyTreat(req: Omit<TreatReq, 'requestId'>): Promise<NetOutcome<TreatResp>> {
    return this.mutate<TreatReq, TreatResp>('/army/treat', req)
  }

  armyTreatSpeedUp(req: Omit<ArmyTreatSpeedUpReq, 'requestId'>): Promise<NetOutcome<TreatResp>> {
    return this.mutate<ArmyTreatSpeedUpReq, TreatResp>('/army/treatSpeedUp', req, false, true)
  }

  armyCollectTreated(req: Omit<TreatReq, 'requestId'>): Promise<NetOutcome<TreatResp>> {
    return this.mutate<TreatReq, TreatResp>('/army/collectTreated', req)
  }

  /**
   * 开关自动续训 / 自动补兵（B25-S2d）。
   *
   * <p>它是**策略**而不是一次性动作：服务端保存它、并在军队结算那次读里惰性执行
   * （真扣资源、真占队列，与手动训练同一条路径）。开起来之后这批兵的账单是持续的，
   * 所以面板上要写清"还剩几批"与"为什么停了"。
   */
  armyAutoTrain(req: Omit<AutoTrainReq, 'requestId'>): Promise<NetOutcome<AutoTrainResp>> {
    return this.mutate<AutoTrainReq, AutoTrainResp>('/army/autoTrain', req, false, true)
  }

  // ---------- 武将与抽卡（B06） ----------

  heroList(): Promise<NetOutcome<HeroListResp>> {
    return this.read<HeroListResp>('/hero/list', undefined, true)
  }

  heroLevelUp(req: Omit<HeroLevelUpReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroLevelUpReq, HeroGrowResp>('/hero/levelUp', req, false, true)
  }

  heroStarUp(req: Omit<HeroIdReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroIdReq, HeroGrowResp>('/hero/starUp', req, false, true)
  }

  heroCompose(req: Omit<HeroIdReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroIdReq, HeroGrowResp>('/hero/compose', req, false, true)
  }

  heroAwaken(req: Omit<HeroItemReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroItemReq, HeroGrowResp>('/hero/awaken', req, false, true)
  }

  heroSkillUp(req: Omit<HeroItemReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroItemReq, HeroGrowResp>('/hero/skillUp', req, false, true)
  }

  heroEquip(req: Omit<HeroEquipReq, 'requestId'>): Promise<NetOutcome<HeroGrowResp>> {
    return this.mutate<HeroEquipReq, HeroGrowResp>('/hero/equip', req, false, true)
  }

  heroSetLineup(req: Omit<SetLineupReq, 'requestId'>): Promise<NetOutcome<SetLineupResp>> {
    return this.mutate<SetLineupReq, SetLineupResp>('/hero/lineup', req)
  }

  /**
   * POST /gacha/draw。
   *
   * <p><b>刻意不开离线队列</b>：抽卡会扣资源，三小时前点的那一次在网络恢复后悄悄执行，
   * 玩家看到的是「我的钻石少了但我不记得抽过」—— 那比抽卡失败严重得多。
   */
  gachaDraw(req: Omit<GachaDrawReq, 'requestId'>): Promise<NetOutcome<GachaDrawResp>> {
    return this.mutate<GachaDrawReq, GachaDrawResp>('/gacha/draw', req, false, true)
  }

  /**
   * GET /gacha/pools。有哪些池、叫什么、抽一次花什么、这个号在该池抽过几次 ——
   * 没有这一份，poolId 就只能硬编码进客户端（= 抄 gacha 表），而上一个新池就得发一次版本。
   */
  gachaPools(): Promise<NetOutcome<GachaPoolsResp>> {
    return this.read<GachaPoolsResp>('/gacha/pools', undefined, true)
  }

  /** GET /gacha/probability。合规公示的数据源，必须原文展示（B06 §6）。 */
  gachaProbability(poolId: string): Promise<NetOutcome<GachaProbResp>> {
    return this.read<GachaProbResp>('/gacha/probability', { poolId }, true)
  }

  /**
   * GET /gacha/history。最近 N 次抽取记录 —— B15 §三 合规三件套的第三件
   * （概率公示 + 最近 50 次可查 + 日志保留 90 天，缺一即公示不实）。
   *
   * <p>与概率公示一样只读。退避期间切换登录时，禁止用新身份继续旧查询。
   * 条数窗口与保留天数都由服务端下发，客户端不截断、不推算。
   */
  gachaHistory(): Promise<NetOutcome<GachaHistoryResp>> {
    return this.read<GachaHistoryResp>('/gacha/history', undefined, true)
  }

  // ---------- 世界大地图（B07 / B08） ----------

  /**
   * 进入世界地图：先拉一次行军列表拿到家坐标与地图布局，再据此建立世界模型。
   *
   * <p><b>为什么用 /world/marches 而不是让玩家自己给坐标</b>：家坐标是权威数据，
   * 它随 MarchListResp.home 下发（那个响应本来就要拉，因为地图上必须画出自己的队伍）。
   * 视野初始中心用家坐标而不是 (0,0)：玩家打开大地图第一眼要看到自己的城。
   *
   * <p><b>布局参数（worldSize / chunkSize / maxChunks）也来自这个响应</b>：
   * 以前它们由启动流程注入（GameBootstrap 里镜像 global.json 的常数），
   * 现在服务端随响应下发 —— 改表即两端同步，客户端不再持有 512/32/9 的第二份家。
   */
  async enterWorld(): Promise<NetOutcome<MarchListResp>> {
    const world = this.worldGeneration
    const outcome = await this.marches()
    if (world !== this.worldGeneration) return this.staleOutcome()
    if (outcome.kind === 'ok' && !this.worldReady) {
      initializeWorld({
        worldSize: outcome.data.worldSize,
        chunkSize: outcome.data.chunkSize,
        maxChunks: outcome.data.maxChunks,
      }, this.deps.timeSync.offsetMs(), outcome.data.home)
      bindWorldRequester({
        viewport: (req) => {
          void this.worldViewport(req)
        },
        marches: () => {
          void this.marches()
        },
        // 必须把 Promise 交回场景：按钮要等真正的迁城响应落地后才解除“迁城中”锁。
        exile: () => this.doExile().then(() => undefined),
        recall: (marchId) => this.doRecall(marchId),
        collectGather: (marchId) => this.doCollectGather(marchId),
      })
      this.worldReady = true
    }
    return outcome
  }

  /**
   * POST /world/exile（B08 §5 流亡迁城）。走 {@link mutate} 是为了让幂等键由适配层注入 ——
   * 迁城改的是世界坐标，重放一次等于白送一次逃生。
   */
  worldExile(req: Omit<ExileReq, 'requestId'>): Promise<NetOutcome<ExileResp>> {
    return this.mutate<ExileReq, ExileResp>('/world/exile', req)
  }

  /**
   * 场景按下「流亡迁城」之后的落地。
   *
   * <p><b>成功与失败都要重拉一次行军列表</b>：按钮的每一个输入（冷却、在外的队伍数、免战）
   * 都来自那份响应。失败大概率就是服务端否决了冷却或在外队伍，此时若不刷新，
   * 按钮会一直显示「可以迁」而每次都回同样的错误 —— 玩家看到的是按钮在骗他。
   * 中心已经搬走后地图会缺新块，场景按需向 requester 要视野，这里不替它发请求。
   */
  async doExile(): Promise<NetOutcome<ExileResp>> {
    const outcome = await this.worldExile({})
    if (outcome.kind === 'ok') {
      applyExileResult(outcome.data.coord, outcome.data.peaceUntil,
          outcome.data.nextExileAt, outcome.data.serverNow)
    }

    // 必须 await：调用方（和单测）在这个函数返回后读到的状态才是一致的那份。
    // 挂在后台刷新，表现就是「失败之后按钮还是亮的」——而它只差一次没被等待的刷新
    await this.marches()
    return outcome
  }

  /** 退出世界地图（切账号、回登录）。解绑传输层，否则旧账号的响应会写进新账号的地图。 */
  leaveWorld(): void {
    this.worldGeneration++
    bindWorldRequester(null)
    this.worldReady = false
  }

  /** POST /world/viewport。响应喂给 WorldContext，场景订阅模型变化后自动重绘。 */
  async worldViewport(req: ViewportReq): Promise<NetOutcome<ViewportResp>> {
    const owner = worldModel()
    const world = this.worldGeneration
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    try {
      const outcome = await this.deps.net.post<ViewportReq, ViewportResp>('/world/viewport', req)
      // 切账号或重入世界后的旧回执不能写进新模型，也不能校准它的世界时间。
      if (world !== this.worldGeneration || owner !== worldModel() || !this.worldReady) {
        return this.staleOutcome()
      }
      const calibrated = this.calibrate(outcome, sentAt, session)
      if (calibrated.kind === 'ok') feedViewport(calibrated.data)
      else owner?.requestFailed()
      return calibrated
    } catch (error) {
      if (world === this.worldGeneration && owner === worldModel() && this.worldReady) owner?.requestFailed()
      throw error
    }
  }

  /** GET /world/marches。响应喂给 WorldContext，行军插值与纠偏都从它来（B07 验收 10）。 */
  async marches(): Promise<NetOutcome<MarchListResp>> {
    const world = this.worldGeneration
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const outcome = await this.deps.net.get<MarchListResp>('/world/marches')
    if (world !== this.worldGeneration) return this.staleOutcome()
    const calibrated = this.calibrate(outcome, sentAt, session)
    if (calibrated.kind === 'ok') {
      // localNow 必须是「收到响应那一刻」的本地时刻，理由见 WorldViewModel.applyMarches
      feedMarches(calibrated.data, this.deps.now())
    }
    return calibrated
  }

  worldMarch(req: Omit<MarchReq, 'requestId'>): Promise<NetOutcome<MarchResp>> {
    return this.mutate<MarchReq, MarchResp>('/world/march', req, false, true)
  }

  worldScout(req: Omit<ScoutReq, 'requestId'>): Promise<NetOutcome<MarchResp>> {
    return this.mutate<ScoutReq, MarchResp>('/world/scout', req, false, true)
  }

  worldRecall(req: Omit<MarchIdReq, 'requestId'>): Promise<NetOutcome<RecallResp>> {
    return this.mutate<MarchIdReq, RecallResp>('/world/recall', req)
  }

  worldCollectGather(req: Omit<MarchIdReq, 'requestId'>): Promise<NetOutcome<GatherResp>> {
    return this.mutate<MarchIdReq, GatherResp>('/world/collectGather', req)
  }

  /** 场景按下召回后的落地；无论成功失败都重拉列表，避免面板停留在旧状态。 */
  async doRecall(marchId: string): Promise<WorldActionResult> {
    const outcome = await this.worldRecall({ marchId })
    return this.finishWorldAction(outcome,
      data => `召回成功，${Math.max(0, data.returnSeconds)} 秒后到家`)
  }

  /** 场景按下收取后的落地；成功时把服务端结算的资源原样告诉玩家。 */
  async doCollectGather(marchId: string): Promise<WorldActionResult> {
    const outcome = await this.worldCollectGather({ marchId })
    return this.finishWorldAction(outcome, data => {
      const loot = data.collected
        .map(entry => `${entry.resourceType} ×${entry.amount}`)
        .join('、')
      return loot.length > 0 ? `已收取 ${loot}，队伍返程中` : '采集已结算，队伍返程中'
    })
  }

  private async finishWorldAction<T>(outcome: NetOutcome<T>,
                                     success: (data: T) => string): Promise<WorldActionResult> {
    const result = outcome.kind === 'ok'
      ? { ok: true, message: success(outcome.data) }
      : { ok: false, message: outcomeMessage(outcome) }
    await this.marches()
    return result
  }
  /**
   * 下单（B19 S3-iv）。**价格与发货内容都由服务端按 productId 现查**，客户端只报"买哪一档"。
   *
   * <p>失败要把服务端的话原样带给面板：15011（今天买过了）与 15012（报价过期）都是给玩家写的句子。
   */
  /**
   * 这一屏弹不弹（B19 S3-ii 的端点）。**弹不弹由服务端算**：它读的是触发时刻与频控，
   * 客户端只把答案交给面板。
   */
  async giftPopup(): Promise<NetOutcome<GiftPopupResp>> {
    return this.read<GiftPopupResp>('/gift/popup')
  }

  /**
   * 当前生效的运营公告（收口清单 #2287 ⑤ / V26-2b）。
   *
   * <p>**哪些公告在生效、它们的顺序，全部由服务端算**（客户端时钟可改，自己判窗口的症状是
   * 「该显示时没显示 / 过期了还在显示」）。响应带 notice 表的版本号 ⇒ 客户端拿它判断
   * 「要不要重绘」。
   *
   * <p>这是**按需拉取**的端点（打开公告时取一次），不是登录时拉一次 —— 那一刻
   * 就是「安全刷新点」：改了公告不用发版，玩家下次打开就看到新内容。
   */
  async noticeList(): Promise<NetOutcome<NoticeListResp>> {
    return this.read<NoticeListResp>('/notice/list')
  }


  monthlyCardStatus(): Promise<NetOutcome<CardStatusResp>> {
    return this.read<CardStatusResp>('/pay/card')
  }
  async claimMonthlyCard(req: Omit<CardClaimReq, 'requestId'>): Promise<NetOutcome<CardClaimResp>> {
    const requestId = this.deps.newRequestId()
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const outcome = await this.deps.net.post<CardClaimReq, CardClaimResp>('/pay/card/claim', { ...req, requestId },
      { idempotent: true, requestId, queueWhenOffline: false, retryOnNetworkFailure: false })
    return this.calibrate(outcome, sentAt, session)
  }

  async createPayOrder(productId: string, requestId?: string): Promise<NetOutcome<CreateOrderResp>> {
    return this.mutate<CreateOrderReq, CreateOrderResp>("/pay/order",
      { productId, count: 1, heroChoice: null }, false, true, requestId)
  }

  /**
   * 查订单状态。**发货只认这个端点的回答** —— 拉起支付的返回值只说"渠道侧成没成"，
   * 而补单是服务端在收到渠道回调之后做的（契约里那句注释就是这条纪律）。
   */
  async payOrderStatus(orderId: string): Promise<NetOutcome<OrderStatusResp>> {
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const result = await this.deps.net.get<OrderStatusResp>('/pay/order', { orderId }, { bindPlayerIdentity: true })
    return this.calibrate(result, sentAt, session)
  }

  scoutReports(): Promise<NetOutcome<ScoutListResp>> {
    return this.read<ScoutListResp>('/world/reports', undefined, true)
  }

  /** POST /world/searchTargets（B08 §8）。响应里没有距离数值字段，只有档位（验收 12）。 */
  async searchTargets(req: SearchTargetsReq): Promise<NetOutcome<SearchTargetsResp>> {
    // 搜索没有副作用，不需要幂等键
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const outcome = await this.deps.net.post<SearchTargetsReq, SearchTargetsResp>('/world/searchTargets', req)
    return this.calibrate(outcome, sentAt, session)
  }

  // ---------- 运营（B16：版本闸门与埋点） ----------

  /**
   * POST /ops/app/version。既是强制更新的判定入口，也是**埋点攒批策略的唯一来源**
   * （`trackPolicy`：攒够多少条或隔多少秒发一批，由服务端下发而不是客户端写死）。
   *
   * @param playerId 未登录传 null。灰度按它做稳定哈希，所以**未登录的人不进灰度** ——
   *                 灰度批次里的崩溃必须能归因到具体玩家。
   */
  appVersion(clientVersion: string, playerId: string | null): Promise<NetOutcome<AppVersionResp>> {
    return this.postRead<AppVersionReq, AppVersionResp>('/ops/app/version', { clientVersion, playerId })
  }

  /**
   * POST /ops/track/batch。
   *
   * <p>与 `mutate` 的区别是**协议里就没有 requestId**（`TrackBatchReq` 只有 `events`）：
   * 埋点是允许丢的统计流，给它加幂等键等于在分析库里留一份"这条到底算几次"的争议。
   * 因此这里走 `postRead`：不发幂等键，但仍然享受免费的一次时钟校准。
   */
  async trackBatch(events: readonly TrackEvent[], droppedBatches = 0): Promise<NetOutcome<TrackBatchResp>> {
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const result = await this.deps.net.post<TrackBatchReq, TrackBatchResp>('/ops/track/batch',
      { events: [...events], droppedBatches })
    // 换号后的旧批回执只交回原批，避免已经入库的统计流重投，也不校准新会话的时钟。
    return session === this.sessionGeneration ? this.calibrate(result, sentAt, session) : result
  }

  get trackPlayerId(): string | null {
    return this.deps.net.currentPlayerId
  }

  /** POST /ops/crash。完整堆栈 + traceId，服务端同步落库（见 OpsController 的说明）。 */
  reportCrash(req: CrashReportReq): Promise<NetOutcome<CrashReportResp>> {
    return this.postRead<CrashReportReq, CrashReportResp>('/ops/crash', req)
  }

  // ---------- 战报（B05 / B09） ----------

  /** 离线指纹与战报面板都依赖全量。仅在本次登录的所有页成功后交付。 */
  async battleReports(): Promise<NetOutcome<BattleReportListResp>> {
    const session = this.sessionGeneration
    const player = this.deps.net.currentPlayerId
    const reports: BattleReportBrief[] = []
    const seen = new Set<string>()
    const invalid = (): NetOutcome<BattleReportListResp> => ({
      kind: 'network', message: '战报分页数据异常，请重新加载', queued: false, requestId: null,
    })
    let last: BattleReportBrief | undefined
    while (true) {
      const query = { paged: true, afterCreatedAt: last?.createdAt, afterReportId: last?.reportId }
      const page = await this.read<BattleReportPageResp | BattleReportListResp>('/battle/reports', query, true)
      if (session !== this.sessionGeneration || player !== this.deps.net.currentPlayerId) return this.staleOutcome()
      if (page.kind !== 'ok') return page
      const data = page.data
      if (!Array.isArray(data?.reports)) return invalid()
      // 旧服忽略分页参数，一次返回完整列表。中途切到旧服时不能拼接两份结果。
      if (!('hasMore' in data)) return last ? invalid() : page
      if (!Number.isSafeInteger(data.serverNow) || data.serverNow < 0 ||
          typeof data.hasMore !== 'boolean' || (data.hasMore && data.reports.length === 0)) return invalid()
      for (const row of data.reports) {
        if (!Number.isSafeInteger(row?.createdAt) || row.createdAt < 0 ||
            !Number.isSafeInteger(row.expiresAt) || row.expiresAt < row.createdAt ||
            typeof row.reportId !== 'string' || !row.reportId.trim() || seen.has(row.reportId)) return invalid()
        if (last && (row.createdAt > last.createdAt ||
            (row.createdAt === last.createdAt && row.reportId <= last.reportId))) return invalid()
        seen.add(row.reportId)
        reports.push(row)
        last = row
      }
      if (!data.hasMore) {
        // 前页的战报可能在翻页期间到期。保留原游标续读，最后按服务端清理边界交付。
        const current = reports.filter(row => row.expiresAt > data.serverNow)
        return { ...page, data: { reports: current, serverNow: data.serverNow } }
      }
    }
  }

  battleReport(reportId: string): Promise<NetOutcome<BattleReportResp>> {
    return this.read<BattleReportResp>('/battle/report', { reportId }, true)
  }

  /**
   * 把一份自己的战报分享到小队 / 联盟频道（B22 §一 2）。
   * 走 mutate：它会往频道里写一条消息（并过限流与内容送检），是有副作用的一次动作。
   */
  reportShare(req: Omit<ReportShareReq, 'requestId'>): Promise<NetOutcome<ReportShareResp>> {
    return this.mutate<ReportShareReq, ReportShareResp>('/battle/share', req, false, true)
  }

  // ---------- 关卡（B09） ----------

  stageList(): Promise<NetOutcome<StageListResp>> {
    return this.read<StageListResp>('/stage/list', undefined, true)
  }

  stageChallenge(req: Omit<ChallengeStageReq, 'requestId'>): Promise<NetOutcome<ChallengeStageResp>> {
    return this.mutate<ChallengeStageReq, ChallengeStageResp>('/stage/challenge', req, false, true)
  }

  /**
   * POST /stage/sweep。
   *
   * <p><b>一次请求带 count，绝不逐次发 N 个请求</b>（验收 9）：
   * 逐次发的话每一次都要走幂等、加锁、结算，弱网下会有几次超时，
   * 玩家看到的是「扫荡了 7 次」这种无法解释的结果。
   */
  stageSweep(req: Omit<SweepReq, 'requestId'>): Promise<NetOutcome<SweepResp>> {
    return this.mutate<SweepReq, SweepResp>('/stage/sweep', req, false, true)
  }

  // ---------- 小队与联盟（B10） ----------

  /** GET /social/summary。三层社交一屏给全，红点数由服务端算好（验收 6）。 */
  socialSummary(isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.read<SocialSummaryResp>('/social/summary', undefined, true, isCurrent)
  }

  /**
   * GET /social/reddot。整棵红点树一次下发，客户端不按业务字段自行拼判断。
   *
   * <p>响应刻意是全量的：合并增量会让已经消失的红点留在界面上，
   * 那正是 B12 验收 1 要禁止的假红点。
   */
  socialReddot(isCurrent?: () => boolean): Promise<NetOutcome<ReddotTreeResp>> {
    return this.read<ReddotTreeResp>('/social/reddot', undefined, true, isCurrent)
  }

  /**
   * GET /social/helpRequests。互助面板的数据源。
   *
   * <p>徽标数取响应里的 `pendingHelps`，**不在客户端数 `requests`**：服务端那份是
   * 一次遍历同时算出来的（含"已经帮过的跳过"和今日额度截断），客户端再数一遍就是第二份真相。
   */
  socialHelpList(): Promise<NetOutcome<SocialHelpListResp>> {
    return this.read<SocialHelpListResp>('/social/helpRequests')
  }

  /**
   * GET /social/permissions（验收 4）。**一次只回一个 scope**（服务端默认 ALLIANCE）。
   *
   * <p>下发的是「我能做什么」的结论列表，不是整张权限矩阵：
   * 把矩阵给客户端等于把权限模型交出去，而客户端的任何判断都可以被绕过。
   *
   * <p>两个 scope 都要各拉一次：小队与联盟的权限码**同名不同授予**（两边都有 `KICK_MEMBER`），
   * 合成一份的话就是"这一页能踢人，那一页的按钮也跟着亮"。
   */
  socialPermissions(scope: 'SQUAD' | 'ALLIANCE' | 'NATION'): Promise<NetOutcome<PermissionListResp>> {
    return this.read<PermissionListResp>('/social/permissions', { scope })
  }

  /**
   * GET /social/createPolicy（B26 S2）。一次回两个层级的创建门槛与消耗。
   *
   * <p>面板要写「创建联盟：需要主城 10 级，当前 4 级」和「消耗 500 金币」，而这些数字全在
   * squad_config/alliance_config 与 global 表里 —— 客户端一份都不抄，抄了就是第二真相。
   */
  socialCreatePolicy(): Promise<NetOutcome<SocialCreatePolicyResp>> {
    return this.read<SocialCreatePolicyResp>('/social/createPolicy')
  }

  /**
   * GET /alliance/list（B26 S6）。可申请联盟的前 N 个。
   *
   * <p>没有这一条的时候 `/alliance/apply` 是死的：端点在、用例在，但玩家读不到"有哪些联盟可申"，
   * 只能自己花金币建一个，或者根本不知道联盟玩法能进。
   */
  allianceList(): Promise<NetOutcome<AllianceListResp>> {
    return this.read<AllianceListResp>('/alliance/list', undefined, true)
  }

  /**
   * GET /alliance/applications（B26 S8）。本盟待审申请 —— `/alliance/review` 那颗按钮的
   * 唯一数据来源：在它之前服务端只数得出几条、问不出是谁，盟主谁都批不了。
   *
   * <p>读口与写口同一条权限门（`APPROVE_APPLICATION`），所以**没有权限的人根本不该发这一问**：
   * 拿到的是一份别人身份的名单，被拒只是把一次注定失败的请求写进日志。
   */
  allianceApplications(): Promise<NetOutcome<AllianceApplicationListResp>> {
    return this.read<AllianceApplicationListResp>('/alliance/applications', undefined, true)
  }

  /** POST /social/help。帮助一次，消耗共用的每日额度。 */
  socialHelp(req: Omit<HelpReq, 'requestId'>): Promise<NetOutcome<HelpResp>> {
    return this.mutate<HelpReq, HelpResp>('/social/help', req)
  }

  /**
   * POST /social/helpAll（验收 6：一键帮助全部，红点清零）。
   *
   * <p><b>一次请求，不是 N 次</b>：与扫荡同一条纪律（B09 验收 9）。
   * 逐条发 20 个请求的话，弱网下会有几次超时，
   * 玩家看到的是「我点了全部却只帮到 5 个人」而红点还剩一半 ——
   * 那比没有一键功能更糟。
   */
  socialHelpAll(): Promise<NetOutcome<HelpResp>> {
    return this.mutate<{ requestId: string }, HelpResp>('/social/helpAll', {})
  }

  /** POST /social/ackEvents。离线补偿的事件必须能标记已读，否则每次上线都会重收同一批（验收 12）。 */
  socialAckEvents(req: Omit<SocialEventAckReq, 'requestId'>, current?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SocialEventAckReq, SocialSummaryResp>('/social/ackEvents', req, false, true, undefined, current)
  }

  squadCreate(req: Omit<SquadCreateReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadCreateReq, SocialSummaryResp>('/squad/create', req)
  }

  /**
   * GET /squad/list（B26 S7）。可加入小队的前 N 个 —— 与 `/alliance/list` 同一族：
   * 加入是不要审核、也不要金币的那一种，却是这三格里最容易被玩家忽略的一条路，
   * 因为没有发现口的时候，那一屏只有一句「未加入小队」。
   */
  squadList(): Promise<NetOutcome<SquadListResp>> {
    return this.read<SquadListResp>('/squad/list', undefined, true)
  }

  squadJoin(req: Omit<SquadIdReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadIdReq, SocialSummaryResp>('/squad/join', req, false, true)
  }

  squadLeave(req: Omit<SquadSelfReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadSelfReq, SocialSummaryResp>('/squad/leave', req, false, true, undefined, isCurrent)
  }

  /**
   * POST /squad/disband（B26 S3）。端点早就有（`SocialEndpointTest` 里那三条解散用例一直在打它），
   * 客户端却连方法都没有 —— 于是队长只能退队、不能解散，而这两条在服务端是两套账。
   */
  squadDisband(req: Omit<SquadSelfReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadSelfReq, SocialSummaryResp>('/squad/disband', req, false, true, undefined, isCurrent)
  }

  squadKick(req: Omit<SquadMemberReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadMemberReq, SocialSummaryResp>('/squad/kick', req, false, true, undefined, isCurrent)
  }

  squadTransfer(req: Omit<SquadMemberReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<SquadMemberReq, SocialSummaryResp>('/squad/transfer', req, false, true, undefined, isCurrent)
  }

  /**
   * GET /rally/policy（B26 S13a 落的服务端，S13b 接上消费者）。
   *
   * <p>一次回小队与联盟两档的**上下界、默认值、能不能发起与不能发起的原因**。编成弹层上
   * 那两格可调项的界与起点只能来自这里：抄 `global.RALLY_*` 就是留第二个真源，
   * 而写口会把越界的值夹掉，界一旦对不上，滑条就显示一个必然被改掉的数。
   */
  rallyPolicy(): Promise<NetOutcome<RallyPolicyResp>> {
    return this.read<RallyPolicyResp>('/rally/policy')
  }

  /** POST /rally/squad（真路径见 `RallyController`，台账 #788）。人数上限由服务端按 global.RALLY_MAX_SIZE_SQUAD 夹，客户端不自己夹。 */
  squadRally(req: Omit<SquadRallyReq, 'requestId'>): Promise<NetOutcome<RallyResp>> {
    return this.mutate<SquadRallyReq, RallyResp>('/rally/squad', req, false, true)
  }

  allianceCreate(req: Omit<AllianceCreateReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceCreateReq, SocialSummaryResp>('/alliance/create', req)
  }

  allianceApply(req: Omit<AllianceIdReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceIdReq, SocialSummaryResp>('/alliance/apply', req, false, true)
  }

  allianceReview(req: Omit<AllianceReviewReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceReviewReq, SocialSummaryResp>('/alliance/review', req, false, true)
  }

  allianceLeave(req: Omit<AllianceSelfReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceSelfReq, SocialSummaryResp>('/alliance/leave', req, false, true, undefined, isCurrent)
  }

  allianceKick(req: Omit<AllianceMemberReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceMemberReq, SocialSummaryResp>('/alliance/kick', req, false, true, undefined, isCurrent)
  }

  allianceTransfer(req: Omit<AllianceMemberReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceMemberReq, SocialSummaryResp>('/alliance/transfer', req, false, true, undefined, isCurrent)
  }

  allianceSetRole(req: Omit<AllianceRoleReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceRoleReq, SocialSummaryResp>('/alliance/setRole', req, false, true, undefined, isCurrent)
  }

  /** POST /alliance/donate（验收 8：资金与贡献值同步增加，响应里两个总额都下发）。 */
  allianceDonate(req: Omit<AllianceDonateReq, 'requestId'>): Promise<NetOutcome<AllianceDonateResp>> {
    return this.mutate<AllianceDonateReq, AllianceDonateResp>('/alliance/donate', req)
  }

  allianceExpand(req: Omit<AllianceSelfReq, 'requestId'>): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceSelfReq, SocialSummaryResp>('/alliance/expand', req)
  }

  allianceResearchTech(req: Omit<AllianceTechReq, 'requestId'>): Promise<NetOutcome<AllianceTechResp>> {
    return this.mutate<AllianceTechReq, AllianceTechResp>('/alliance/tech', req)
  }

  allianceDisband(req: Omit<AllianceSelfReq, 'requestId'>, isCurrent?: () => boolean): Promise<NetOutcome<SocialSummaryResp>> {
    return this.mutate<AllianceSelfReq, SocialSummaryResp>('/alliance/disband', req, false, true, undefined, isCurrent)
  }

  /**
   * POST /alliance/sync（验收 10：只下发 diff，不全量同步）。
   *
   * <p>客户端要带上手里的版本号；版本相同时服务端返回 unchanged=true 与三个空列表。
   * 150 人的成员列表是联盟数据里最大的一块，
   * 每次心跳都带上它就把 diff 同步的意义抵消掉了。
   */
  allianceSync(req: AllianceSyncReq): Promise<NetOutcome<AllianceSyncResp>> {
    return this.postRead<AllianceSyncReq, AllianceSyncResp>('/alliance/sync', req)
  }

  allianceRally(req: Omit<AllianceRallyReq, 'requestId'>): Promise<NetOutcome<RallyResp>> {
    return this.mutate<AllianceRallyReq, RallyResp>('/rally/alliance', req, false, true)
  }

  /**
   * POST /rally/nation（V22-b，服务端 `RallyController` 的 `@PostMapping("/nation")`）。
   *
   * <p>请求体刻意不带 scope：层级由路径决定，"我代表哪一层"是服务端按国籍与职位判定的事，
   * 不让调用方申报（同一口径见 `NationRallyReq` 的注释）。人数上限也不在这里夹 ——
   * 界只在 `/rally/policy` 的 nation 视图里，抄进客户端就是留第二个真源。
   */
  nationRally(req: Omit<NationRallyReq, 'requestId'>): Promise<NetOutcome<RallyResp>> {
    return this.mutate<NationRallyReq, RallyResp>('/rally/nation', req, false, true)
  }

  /** POST /rally/join。承诺的兵力会被锁定，所以必须幂等。 */
  rallyJoin(req: Omit<RallyJoinReq, 'requestId'>): Promise<NetOutcome<RallyResp>> {
    return this.mutate<RallyJoinReq, RallyResp>('/rally/join', req, false, true)
  }

  rallyQuit(req: Omit<RallyJoinReq, 'requestId'>): Promise<NetOutcome<RallyResp>> {
    return this.mutate<RallyJoinReq, RallyResp>('/rally/quit', req, false, true)
  }

  /**
   * GET /rally/list：我所在的小队与联盟里**进行中**的集结（面板列表）。
   *
   * <p>这个读口此前在客户端零调用点 —— 服务端一直有（`RallyController` 的 `GET /rally/list`），
   * 所以玩家发起了集结，同队/同盟的人看不到它。
   */
  rallyList(): Promise<NetOutcome<RallyListResp>> {
    return this.read<RallyListResp>('/rally/list', undefined, true)
  }

  /**
   * POST /rally/cancel：发起人取消整支集结（与「退出」是两条路 —— 退出是成员自己走，
   * 取消是把大家召集的这波解散掉，服务端要退掉所有人承诺的兵）。
   */
  rallyCancel(req: { rallyId: string }): Promise<NetOutcome<RallyResp>> {
    return this.mutate<{ rallyId: string } & { requestId: string }, RallyResp>('/rally/cancel', req, false, true)
  }

  /**
   * POST /chat/send。
   *
   * <p><b>刻意不开离线队列</b>：重放一句几小时前的话没有意义，
   * 而且它会撞上防刷屏限流（同内容 3 次 / 10 秒），
   * 玩家看到的是「我发一句话却提示刷屏」。
   * 被限流时服务端返回 SOCIAL_CHAT_RATE_LIMITED，客户端必须如实显示 ——
   * 假装发成功会让玩家以为对方收到了（验收 9）。
   */
  chatSend(req: Omit<ChatSendReq, 'requestId'>, current?: () => boolean): Promise<NetOutcome<ChatSendResp>> {
    return this.mutate<ChatSendReq, ChatSendResp>('/chat/send', req, false, true, undefined, current)
  }

  /** 举报一个玩家 / 一条消息（B22 §一 3）。 */
  socialReport(req: Omit<ReportReq, 'requestId'>): Promise<NetOutcome<ReportResp>> {
    return this.mutate<ReportReq, ReportResp>('/social/report', req, false, true)
  }

  /** 拉黑（幂等）。回的是更新后的名单，界面直接照着画。 */
  socialBlock(req: Omit<BlockReq, 'requestId'>): Promise<NetOutcome<BlockListView>> {
    return this.mutate<BlockReq, BlockListView>('/social/block', req, false, true)
  }

  /** 取消拉黑。 */
  socialUnblock(req: Omit<BlockReq, 'requestId'>): Promise<NetOutcome<BlockListView>> {
    return this.mutate<BlockReq, BlockListView>('/social/unblock', req, false, true)
  }

  /** 我拉黑了谁。 */
  socialBlocks(): Promise<NetOutcome<BlockListView>> {
    return this.read<BlockListView>('/social/blocks', undefined, true)
  }

  /** 关注一个人（单向，B22 §一 4）。对方不会收到通知。 */
  socialFollow(req: Omit<FollowReq, 'requestId'>): Promise<NetOutcome<FriendListView>> {
    return this.mutate<FollowReq, FriendListView>('/social/follow', req, false, true)
  }

  /** 取消关注。 */
  socialUnfollow(req: Omit<FollowReq, 'requestId'>): Promise<NetOutcome<FriendListView>> {
    return this.mutate<FollowReq, FriendListView>('/social/unfollow', req, false, true)
  }

  /** 我关注的人（带在线状态）。 */
  socialFollows(): Promise<NetOutcome<FriendListView>> {
    return this.read<FriendListView>('/social/follows', undefined, true)
  }

  chatList(req: ChatListReq, current?: () => boolean): Promise<NetOutcome<ChatListResp>> {
    return this.postRead<ChatListReq, ChatListResp>('/chat/list', req, current)
  }

  /**
   * GET /shop/list：某个货币页签的货架。
   *
   * <p>等级门槛与限购剩余都由服务端算好下发（含 `purchasable` 与 `lockReason`），
   * 客户端<b>不要自己比</b>：它比不了「他今天买过几次」，猜的结果是按钮亮着、点下去报错。
   */
  shopList(currency: ShopCurrency): Promise<NetOutcome<ShopListResp>> {
    return this.read<ShopListResp>('/shop/list', { currency }, true)
  }

  /**
   * POST /shop/buy：兑换。会扣货币并发道具，所以必须幂等。
   *
   * <p>响应里的 `spent` 是服务端按当时表算的总价 —— 客户端应当显示这个数而不是自己乘出来的，
   * 否则热更之后显示的与实际扣的会不一致，而差额投诉只会打给客服。
   */
  shopBuy(req: Omit<ShopBuyReq, 'requestId'>): Promise<NetOutcome<ShopBuyResp>> {
    return this.mutate<ShopBuyReq, ShopBuyResp>('/shop/buy', req, false, true)
  }

  /**
   * GET /player/frames：全部头像框（含没拥有的）。
   *
   * <p>没拥有的也要下发 —— 让玩家看见有什么可收集，正是外观存在的意义（与商店把
   * 等级不够的货列出来同一条口径）。
   */
  playerFrames(): Promise<NetOutcome<AvatarFrameListResp>> {
    return this.read<AvatarFrameListResp>('/player/frames', undefined, true)
  }

  /**
   * POST /player/frame：戴上或卸下（`frameId: null` = 卸下）。
   *
   * <p>响应是操作之后的**完整列表**：客户端照它重画，不自己在本地那份上改一位 ——
   * 本地改法在「服务端拒了但界面已经翻过去了」时会让玩家以为戴上了。
   */
  wearFrame(req: Omit<WearFrameReq, 'requestId'>): Promise<NetOutcome<WearFrameResp>> {
    return this.mutate<WearFrameReq, WearFrameResp>('/player/frame', req, false, true)
  }

  /**
   * GET /battlePass/status：本赛季战令全貌（积分、付费线解锁位、20 档含未达成的）。
   *
   * <p>能不能领由服务端算好（`reached` / `freeClaimed` / `paidClaimed`）—— 客户端**不自己比积分**：
   * 它比不了"这一档我领过没有"，猜的结果是按钮亮着、点下去报错。
   */
  battlePassStatus(): Promise<NetOutcome<BattlePassStatusResp>> {
    return this.read<BattlePassStatusResp>('/battlePass/status', undefined, true)
  }

  /**
   * POST /battlePass/claim：领某一档的某一条线。会往背包/资源里写东西，所以必须带幂等键。
   *
   * <p>回执里带**领取之后的全量状态**：客户端照它重画，不在本地把那一档翻成已领。
   */
  battlePassClaim(req: Omit<BattlePassClaimReq, 'requestId'>): Promise<NetOutcome<BattlePassClaimResp>> {
    return this.mutate<BattlePassClaimReq, BattlePassClaimResp>('/battlePass/claim', req, undefined, true)
  }

  // ---------- 等级奖励（收口清单 #829） ----------

  /** GET /level-reward/list：逐级奖励与三态。纯读，服务端不推进任何状态。 */
  levelRewardList(): Promise<NetOutcome<LevelRewardListResp>> {
    return this.read<LevelRewardListResp>('/level-reward/list', undefined, true)
  }

  /**
   * POST /level-reward/claim：领一级的奖励。requestId 由 `mutate` 统一注入（不在这里手填，
   * 忘了填的症状是弱网重试刷出一份奖励）。
   *
   * <p>回执里是**实入账的明细**（装不下的部分已被服务端转邮件），
   * 所以飘字照回执念，不照本地那一行念。
   */
  levelRewardClaim(req: Omit<LevelRewardClaimReq, 'requestId'>): Promise<NetOutcome<LevelRewardClaimResp>> {
    return this.mutate<LevelRewardClaimReq, LevelRewardClaimResp>('/level-reward/claim', req, false, true)
  }

  // ---------- 内部 ----------

  /**
   * 无副作用但必须用 POST 的请求（带查询体的同步与拉取）。
   *
   * <p>不走 {@link #mutate}：它们没有副作用，带上 requestId 反而会让服务端的幂等表
   * 白白多存一条记录。但仍然要过一次时钟校准。
   */
  private async postRead<TReq extends object, TResp>(
    path: string, req: TReq, isCurrent?: () => boolean,
  ): Promise<NetOutcome<TResp>> {
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const outcome = await this.deps.net.post<TReq, TResp>(path, req,
      isCurrent ? { bindPlayerIdentity: true, isCurrent } : {})
    if (isCurrent && !isCurrent()) return this.staleOutcome()
    return this.calibrate(outcome, sentAt, session)
  }

  /**
   * 读请求。GET 无副作用，NetModule 会自动重试且不入离线队列。
   *
   * @param query 查询参数。值为 null 的键会被 NetModule 跳过而不是发一个空值出去
   */
  private read<TResp>(path: string,
                      query?: Readonly<Record<string, string | number | boolean | null | undefined>>,
                      bindPlayerIdentity = false,
                      isCurrent?: () => boolean,
  ): Promise<NetOutcome<TResp>> {
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    return this.deps.net.get<TResp>(path, query,
      isCurrent ? { bindPlayerIdentity, isCurrent } : { bindPlayerIdentity })
      .then((outcome) => this.calibrate(outcome, sentAt, session))
  }

  /**
   * 变更请求默认在这里生成 requestId；支付失联恢复可显式沿用原键。
   * 调用方忘填幂等键的后果是重试刷奖励，
   * 那种 bug 只在弱网下出现，所以不给调用方留忘记的机会。
   *
   * @param queueWhenOffline 断网时是否入离线队列。默认 false，理由见文件头
   */
  private async mutate<TReq extends { requestId: string }, TResp>(
    path: string,
    req: Omit<TReq, 'requestId'>,
    queueWhenOffline = false,
    bindPlayerIdentity = false,
    originalRequestId?: string,
    isCurrent?: () => boolean,
  ): Promise<NetOutcome<TResp>> {
    const requestId = originalRequestId ?? this.deps.newRequestId()
    if (requestId.trim() === '') {
      throw new Error('requestId 不得为空')
    }
    const body = { ...req, requestId } as TReq
    const session = this.sessionGeneration
    const sentAt = this.deps.now()
    const outcome = await this.deps.net.post<TReq, TResp>(path, body,
      { idempotent: true, requestId, queueWhenOffline, bindPlayerIdentity, ...(isCurrent && { isCurrent }) })
    if (isCurrent && !isCurrent()) return this.staleOutcome()
    return this.calibrate(outcome, sentAt, session)
  }

  // ---------- 任务（B12 §1） ----------

  /**
   * GET /quest/list。
   *
   * <p><b>它不是纯读</b>：服务端在这一次读里顺手做日切/周切（跨期清零）与状态型目标的快照刷新，
   * 所以面板每次打开都要真拉一次，不能拿缓存糊弄 —— 拿旧数据会让「每日任务今天已清零」
   * 这件事在界面上晚一整天。
   */
  questList(scope: QuestScope = 'QUEST'): Promise<NetOutcome<QuestListResp>> {
    return this.read<QuestListResp>(`/quest/list?scope=${scope}`, undefined, true)
  }


  /**
   * POST /quest/claim。
   *
   * <p>`heroChoice` 是「三选一」那类奖励的选择结果：**有候选列表的任务必须带上它，
   * 否则服务端会拒**（它刻意不替玩家默认挑一个 —— 那会让三选一变成系统内定）。
   * 没有候选的任务必须传 null（多传也会被拒），所以调用方只该把 {@code QuestRow.heroChoices} 原样传进来。
   */
  questClaim(req: Omit<QuestClaimReq, 'requestId'>): Promise<NetOutcome<QuestClaimResp>> {
    return this.mutate<QuestClaimReq, QuestClaimResp>('/quest/claim', req, undefined, true)
  }

  // ---------- 邮件（B12 §2） ----------

  /**
   * GET /mail/list。
   *
   * <p>又是一个「带副作用的读」：服务端在这一次读里顺手清掉过期邮件（惰性清理，不跑定时器），
   * 所以面板每次打开都要真拉，不能拿缓存糊弄 —— 缓存会让一封已经过期的邮件还能被点。
   */
  mailList(): Promise<NetOutcome<MailListResp>> {
    // 读写都绑定发起时的身份，退避期间重新登录后不能借新身份重试旧邮件操作。
    return this.read<MailListResp>('/mail/list', undefined, true)
  }

  /**
   * POST /mail/claimAll。**不带 mailId 列表**：哪几封可领是服务端状态（B12 禁止一键领发 N 次请求，
   * 而把 id 交给客户端选，等于把「已领过没有」的判断搬到对端去判）。
   */
  mailClaimAll(req: Omit<MailClaimAllReq, 'requestId'>): Promise<NetOutcome<MailClaimAllResp>> {
    return this.mutate<MailClaimAllReq, MailClaimAllResp>('/mail/claimAll', req, false, true)
  }

  /** POST /mail/read。回执带新的未读封数，省一次重拉。 */
  mailRead(req: Omit<MailReadReq, 'requestId'>): Promise<NetOutcome<MailReadResp>> {
    return this.mutate<MailReadReq, MailReadResp>('/mail/read', req, false, true)
  }

  /**
   * GET /activity/list（B17）。读取路径会在服务端顺手做一次窗口同步
   * （上一轮没领的行标 EXPIRED、没碰过的行进新一轮），所以每次都真拉，不拿缓存糊弄。
   */
  activityList(): Promise<NetOutcome<ActivityListResp>> {
    return this.read<ActivityListResp>('/activity/list', undefined, true)
  }

  /** POST /activity/claim。requestId 由 mutate 补（同任务/邮件：客户端不生成幂等键）。 */
  activityClaim(req: Omit<ActivityClaimReq, 'requestId'>): Promise<NetOutcome<ActivityClaimResp>> {
    return this.mutate<ActivityClaimReq, ActivityClaimResp>('/activity/claim', req, false, true)
  }

  /**
   * GET /guide/script（B18）：步骤序列 + 版本 + 这个号的续传位置 + 该不该看引导。
   *
   * <p>服务端不做条件返回（七步的响应远小于单响应体积预算），所以每次都真拉；
   * 比对 `version` 决定要不要重画是调用方的事，权威始终在服务端。
   */
  guideScript(): Promise<NetOutcome<GuideScriptResp>> {
    return this.read<GuideScriptResp>('/guide/script')
  }

  /** POST /guide/progress。requestId 由 mutate 补，同一次上报重投不会把两步并作一步。 */
  guideProgress(req: Omit<GuideProgressReq, 'requestId'>): Promise<NetOutcome<GuideProgressResp>> {
    return this.mutate<GuideProgressReq, GuideProgressResp>('/guide/progress', req)
  }

  /**
   * 把这次响应变成一次时钟校准样本，并把最新偏移推给世界模型。
   *
   * <p>rtt 用本次请求的实测值（now - sentAt），rawOffset 用 serverNow - sentAt。
   * TimeSync 会自己做 rtt/2 补偿、加权平均与抖动剔除 —— 本类绝不直接把 serverNow 当偏移用，
   * 那会让客户端时间系统性超前一个单程延迟。
   */
  private staleOutcome<T>(): NetOutcome<T> {
    return { kind: 'network', message: '登录或地图已更新，本次回执已失效', queued: false, requestId: null }
  }

  private calibrate<T>(outcome: NetOutcome<T>, sentAt: number, session: number): NetOutcome<T> {
    if (session !== this.sessionGeneration) return this.staleOutcome()
    if (outcome.kind !== 'ok' || outcome.serverNow <= 0) {
      return outcome
    }
    const receivedAt = this.deps.now()
    this.deps.timeSync.offer(receivedAt - sentAt, outcome.serverNow - sentAt)
    // 世界模型的行军插值全靠这个偏移；不推的话玩家本地时钟漂移会让自己的队伍比别人早到。
    // Store.serverNow 不在这里写：GameSession 已经订阅了 serverTimeHint 事件，
    // 两处都写会让「谁是权威」变得模糊
    feedTimeOffset(this.deps.timeSync.offsetMs())
    return outcome
  }
}

function outcomeMessage(outcome: NetOutcome<unknown>): string {
  switch (outcome.kind) {
    case 'network':
      return outcome.queued ? `网络不通，操作已排队：${outcome.message}` : `网络不通：${outcome.message}`
    case 'biz':
      return outcome.detail ?? outcome.msg
    default:
      return '操作未完成'
  }
}
