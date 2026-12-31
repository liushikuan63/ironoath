/**
 * 职责：客户端组合根 —— 把「面板按钮的意图」接到「网络请求」，并把响应送回面板。
 * 依赖：`GameApi` / `GameSession` / `Store` / `TimeSync` 与各面板的窄接口 {@link PanelTargets}。
 *       **不 import `cc`**，所以本文件能在 node:test 里被完整驱动（场景层做不到这件事）。
 *
 * <p><b>为什么要有这个文件</b>：此前 `GameApi` 只在单测里被构造过，没有任何生产代码 new 它，
 * 于是每个面板 View 暴露的回调字段永远是 null —— 按钮画出来了、按下去什么都不发生，
 * 而且不报错。本文件是那根缺失的线。
 *
 * <p><b>三条写死的纪律</b>：
 * <ol>
 *   <li><b>写操作成功后必须重拉受影响的面板列表</b>。客户端不自己改本地数字 ——
 *       那会产生「资源显示为负」这类只有玩家才会发现的差异。</li>
 *   <li><b>失败只报原因，不刷新也不半成功</b>。刷新会把玩家正在看的错误提示覆盖掉，
 *       而「飘了成功 toast 却没刷新」是本项目反复出现的那类不一致。</li>
 *   <li><b>信息不足时不猜</b>。出战阵容、道具目标这类需要选择器的动作统一走
 *       {@link PanelTargets.error} 明确说出「还缺什么」，而不是替玩家挑一个阵容 ——
 *       挑错阵容消耗的是玩家的体力与兵，且不会有任何报错。</li>
 * </ol>
 */

import { TRACK_EVENTS, trackParam } from '../track/TrackEvents'
import { collectMessage } from '../city/CityPanel'
import type { GameApi } from './GameApi'
import type { GameSession } from './GameSession'
import type { NetOutcome } from '../../net/NetModule'
import type { Store } from '../store/Store'
import type { TimeSync } from '../../core/TimeSync'
import type { OfflineReportView, PowerDetailResp, StaminaBuyResp, StaminaResp } from '../../net/generated/Protocol'
import type {
  BuildingView, CityHarvestLearningResp, CityCancelResp, CityCollectResp, CityListResp, SpeedUpSource,
} from '../../net/generated/CityProtocol'
import type { ArmyListResp } from '../../net/generated/ArmyProtocol'
import type { BagListResp, OpenBatchResp, ResourceDetailResp } from '../../net/generated/BagProtocol'
import type { GachaDrawResp, GachaPoolsResp, HeroListResp } from '../../net/generated/HeroProtocol'
import type { ChallengeStageResp, StageListResp, SweepResp } from '../../net/generated/StageProtocol'
import type {
  AllianceMember, AllianceRole, AllianceSyncResp, ChatChannel, ChatMessageView, FriendView, HelpRequestView,
  ReportReason, RallyPolicyResp, RallyPolicyView, SocialCreatePolicy, SocialCreatePolicyResp,
  SocialEventView, SocialSummaryResp,
} from '../../net/generated/SocialProtocol'
import {
  ackablePrivateEventIds, buildChatPanel, chatContentPerPage, chatFailureText, chatKey, chatPageCount,
  CHAT_FETCH_OLDER, CHAT_LOCAL_HISTORY_FALLBACK_MAX, CHAT_PAGE_ROWS, mergeChatHistory,
} from '../social/ChatPanel'
import type { ChatPanelData } from '../social/ChatPanel'
import { buildRankBoard, buildRankSnapshotView } from '../power/RankBoard'
import { buildStaminaBoard } from '../stage/StaminaBoard'
import { restrictionText } from '../stage/StagePanel'
import {
  adjustRallyNumber, buildCompose, buildComposeHeroes, marchUnitsOf, rallyFormBlocked, rallyFormOf, rallyNumbersOf,
  rallySwitchBlocked, rallyTakesNumbers, rememberMarch, repeatBlockedReason, repeatConfirmation, setPick,
  setComposePrimaryHero, toggleComposeHero,
} from '../world/MarchCompose'
import type {
  ComposeHeroesView, ComposeView, MarchSpec, RallyField, RallyForm, RallyNumberRow, RallyScope, RallyScopeRow,
  RepeatMarchConfirmationView,
} from '../world/MarchCompose'
import type { RankBoardView, RankSnapshotView, RankTabKey } from '../power/RankBoard'
import type { RankListResp } from '../../net/generated/RankProtocol'
import { buildSeasonPanel } from '../season/SeasonPanel'
import type { SeasonPanelView } from '../season/SeasonPanel'
import type { SeasonStatusResp } from '../../net/generated/SeasonProtocol'
import type { ScoutListResp } from '../../net/generated/WorldProtocol'
import { blockReasonText, buildTechPanel } from '../tech/TechPanel'
import type { TechPanelView } from '../tech/TechPanel'
import type {
  TechCancelResp, TechListView, TechSpeedUpResp,
} from '../../net/generated/TechProtocol'
import { buildEquipPanel } from '../equip/EquipPanel'
import type { EquipPanelView } from '../equip/EquipPanel'
import type { EquipInstanceListView, EquipSlot } from '../../net/generated/EquipProtocol'
import { buildExpPick, bumpPick, expPickRows, pickedPayload } from '../hero/ExpPick'
import type { ExpPickView } from '../hero/ExpPick'
import { buildAwakenPick } from '../hero/AwakenPick'
import type { AwakenPickView, AwakenStage } from '../hero/AwakenPick'
import { buildSkillPick } from '../hero/SkillPick'
import type { SkillPickView, SkillStage } from '../hero/SkillPick'
import { buildComposeView } from '../hero/HeroCompose'
import type { HeroComposeView } from '../hero/HeroCompose'
import { buildHeroPanel } from '../hero/HeroPanel'
import { buildLineupEdit, lineupBody } from '../hero/LineupEdit'
import type { LineupEditView, LineupSlot } from '../hero/LineupEdit'
import { EMPTY_PERMISSIONS, gate, withPermissionScope, withoutNationPermissions } from '../social/PermissionGates'
import type { PermissionState } from '../social/PermissionGates'
import { buildCreateForm, createEntries, withDisbandCountdown } from '../social/SocialCreate'
import type { CreateEntry, CreateForm, CreateScope } from '../social/SocialCreate'
import { buildDiscovery, canApply, EMPTY_DISCOVERY, markAllianceUnavailable } from '../social/AllianceDiscovery'
import { buildSquadDiscovery, canJoin, EMPTY_SQUAD_DISCOVERY } from '../social/SquadDiscovery'
import type { DiscoveryView } from '../social/AllianceDiscovery'
import type { SquadListView } from '../social/SquadDiscovery'
import { socialPlayerName } from '../social/SocialPanel'
import { buildApplications, EMPTY_APPLICATIONS, withoutApplication } from '../social/AllianceApplications'
import type { ApplicationView } from '../social/AllianceApplications'

import type { ExitAction, ExitKey, ExitScope } from '../social/SocialExit'
import { buildGachaPanel, TEN_DRAW_COUNT } from '../gacha/GachaPanel'
import type { GachaBalances, GachaPanelView } from '../gacha/GachaPanel'
import { buildDisclosure } from '../gacha/GachaDisclosure'
import type { GachaDisclosure } from '../gacha/GachaDisclosure'
import { buildGachaHistory } from '../gacha/GachaHistory'
import type { GachaHistoryView } from '../gacha/GachaHistory'
import { buildNationPanel, amountText, cooldownText } from '../nation/NationPanel'
import type { NationCandidate, NationPanelView, NationTabKey, SpendDraft } from '../nation/NationPanel'
import {
  APPOINTABLE_OFFICES, DIPLOMACY_OPTIONS, buildNationSections, diplomacyNotice,
  warDeclarationNotice,
} from '../nation/NationSections'
import type {
  DiplomacyRelation, NationLeaveResp, NationOffice, NationRelationView, NationResp, NationTreasuryResp,
} from '../../net/generated/NationProtocol'
import type { NationTechListView } from '../../net/generated/NationTechProtocol'
import type { NationPolicyRoundView, WarCooldownsResp, WarStatusResp } from '../../net/generated/NationProtocol'
import { buildPolicyPanel } from '../nation/NationPolicyPanel'
import type { PolicyPanel } from '../nation/NationPolicyPanel'
import { gameBus } from '../../core/EventBus'
import type { MarchResp, SearchTargetsResp } from '../../net/generated/WorldProtocol'
import { worldModel } from '../world/WorldContext'
import { selectedVisibleMonster, selectedVisibleResource } from '../world/WorldViewModel'
import { applyResourceNames, resourceName } from '../ui/ResourceNames'
import type { QuestClaimResp, QuestListResp } from '../../net/generated/QuestProtocol'
import type { QuestScope } from '../quest/QuestScope'
import type {
  BattleReportBrief, BattleReportListResp, BattleReportResp, ShareChannel,
} from '../../net/generated/BattleProtocol'
import type { MailClaimAllResp, MailListResp } from '../../net/generated/MailProtocol'
import type { ActivityClaimResp, ActivityListResp } from '../../net/generated/ActivityProtocol'
import type { GuideAction, GuideProgressResp, GuideScriptResp } from '../../net/generated/GuideProtocol'
import { claimActivityReq } from '../activity/ActivityPanel'
import {
  buildArmyQueueChoices, buildChestOpenChoices, buildChatActionChoices, buildLineupChoices,
  buildResearchSpeedupChoices, buildShareChannelChoices, buildSpeedupChoices,
  buildTrainSpeedupChoices,
} from './Choices'
import type {
  ChatActionChoice, ChoiceOption, LineupChoice, ResearchSpeedupChoice, ShareChannelChoice, SpeedupChoice,
} from './Choices'
import type { GachaHistoryResp, GiftPopupResp } from '../../net/generated/PayProtocol'
import type { NoticeView } from '../notice/NoticePanel'
import { refreshNoticeView } from '../notice/NoticePanel'
import type { PayView } from '../pay/GiftPayFlow'
import { GiftPayFlow } from '../pay/GiftPayFlow'
import { requestMidasPayment } from '../../net/MidasPayment'
import { ClientReddotTree } from '../reddot/ReddotTree'
import { pickUnavailable, actionUnavailable } from '../ui/BlockedPickCopy'
import { buildStaminaDetail } from '../ui/StaminaDetail'
import type { StaminaDetailView } from '../ui/StaminaDetail'
import { autoTrainBlockedReason, autoTrainRequest, prepareAutoRefill, rememberTrain, applyAutoTrainDefaultBatches } from '../army/AutoTrain'
import type { AutoRefillConfirmationView } from '../army/AutoTrain'
import { buildShopPanel, buyBodyOf, buyResultText, shopRowStateText } from '../shop/ShopPanel'
import { buildMonthlyCardPanel, monthlyClaimBody, monthlyPurchaseId, monthlyClaimResultText } from '../shop/MonthlyCardPanel'
import type { MonthlyCardPanel as MonthlyCardPanelData } from '../shop/MonthlyCardPanel'
import type { CardStatusResp } from '../../net/generated/PayProtocol'
import type { ShopPanelView } from '../shop/ShopPanel'
import type { ShopCurrency, ShopListResp } from '../../net/generated/ShopProtocol'
import { buildAvatarFramePanel, wearBodyOf, wearResultText } from '../avatar/AvatarFramePanel'
import type { AvatarFramePanelView } from '../avatar/AvatarFramePanel'
import type { AvatarFrameListResp } from '../../net/generated/Protocol'
import type { BattlePassStatusResp, BattlePassTrack } from '../../net/generated/BattlePassProtocol'
import { buildRallyRow } from '../social/RallyPanel'
import type { RallyListResp, RallyResp } from '../../net/generated/SocialProtocol'
import { buildBattlePassPanel, claimBodyOf, claimResultText } from '../battlePass/BattlePassPanel'
// 等级奖励（收口清单 #829）。`claimBodyOf` / `claimResultText` 与战令那两个同名，所以带域前缀引入 ——
// 同名不同物是本仓反复出现过的形状（两个 remainTextOf 一个给词一个给空串），不给别名就会静默覆盖。
import {
  buildLevelRewardPanel,
  claimBodyOf as levelRewardClaimBodyOf,
  claimResultText as levelRewardClaimResultText,
} from '../levelReward/LevelRewardPanel'
import type { LevelRewardPanelData } from '../levelReward/LevelRewardPanel'
import type { LevelRewardListResp } from '../../net/generated/LevelRewardProtocol'
import { buildOfflineItems, offlineReportGate } from '../offline/OfflineReport'
import type { OfflineItem } from '../offline/OfflineReport'
import type { TrainMemory } from '../army/AutoTrain'

/**
 * 军队还没拉到时用的空样本：编成面板在拿到真实军队之前也要能画出来（全 0、不可提交），
 * 而不是等到拉完才第一次出现 —— 面板突然弹出的观感比"先画个空的"差得多。
 */
const EMPTY_ARMY: ArmyListResp = {
  units: [], troopCap: 0, troopsInUse: 0, trainingInUse: 0, queueSlots: 0, queueSlotsMax: 0,
  hospital: {
    capacity: 0, used: 0, treating: false, treatFinishAt: null, treatRemainingSeconds: 0,
    treatSecondsPerWounded: 0, treatCostRatio: 0,
  },
  autoTrain: {
    enabled: false, unitId: '', batchCount: 0, batchBudget: 0, targetCount: 0, stopReason: null,
  },
  serverNow: 0,
}

/** 面板需要落地的一类数据。全部可选：某个场景里没有这个面板时就不实现。 */
/** 出征编成面板的整块视图：目标 + 编成 + 提示。 */
export interface MarchComposeView {
  /** 野怪与资源入口只提供普通讨伐/采集，不借玩家城的侦察/集结参数。 */
  readonly targetKind?: 'MONSTER' | 'RESOURCE'
  readonly targetId: string
  readonly targetName: string
  readonly coordText: string
  readonly compose: ComposeView
  /** 本次有序武将草稿，旧表现层可渐进接入。 */
  readonly heroes?: ComposeHeroesView
  /** 提交失败/成功后的提示行；没有时为 null */
  readonly notice: string | null
  /** 正在提交（面板据此禁用确认键，防双击发两份） */
  readonly submitting: boolean
  /**
   * 这一份编成是要**发起集结**、**派侦察**还是普通出征（B26 S12 / B26 S18）。省略等于 MARCH：
   * 「再次出征」那几条提示走的是同一个面板，它们永远不出集结也不派侦察，就不该各自补一遍字段。
   */
  readonly mode?: 'MARCH' | 'RALLY' | 'SCOUT'
  /** 确认键上的字（出征 / 发起集结）。面板不自己翻，免得两处写两份 */
  readonly submitLabel?: string
  /** 不能发起集结时那句原因（读不到权限时**不为它**置灰：那是"暂时不知道"，不是"你不行"） */
  readonly rallyBlocked?: string | null
  /**
   * 集结态下的两个层级入口（B26 S14）。出征态不画这一行，所以省略即"没有层级可选"。
   * 「联盟集结要收两个数」这件事不能让玩家在别处填 —— 同一份兵、同一个目标，
   * 换的只是命令种类与召集范围，所以层级就摆在编成面板里。
   */
  readonly rallyScopes?: readonly RallyScopeRow[]
  /** 当前选中的层级（省略 = 小队，与 `mode` 省略等于 MARCH 同一口径） */
  readonly rallyScope?: RallyScope
  /** 联盟层的两个数（含界）；政策还没拉到时是空数组，面板就少画两行而不是画一对猜出来的数 */
  readonly rallyNumbers?: readonly RallyNumberRow[]
}

/** 商店面板：货架那块来自 game/shop/ShopPanel.ts，notice 是**上一次兑换的结果**（临时提示）。 */
export interface MonthlyShopView extends MonthlyCardPanelData { readonly notice: string | null }

export interface ShopView extends ShopPanelView {
  readonly notice: string | null
}

/** 「自上次登录以来」那一屏：只装条目，判定与阈值全在 game/offline/OfflineReport.ts 里。 */
export interface OfflineReportPopup {
  readonly items: readonly OfflineItem[]
}

/** 外观面板（B24 块③ 头像框）：框列表那块来自 game/avatar/AvatarFramePanel.ts，notice 是上一次操作的结果。 */
export interface AvatarFramesView extends AvatarFramePanelView {
  readonly notice: string | null
}

/**
 * 战令面板（B24 S-d-e）。**递的是原始响应 + 提示行**，不是组装好的视图：
 * 一屏画几档取决于实测可视高度（只有视图知道），所以窗口在视图里现算 ——
 * 在编排层算死会让"窗口高度变了"这件事在换设备时静默错位。
 */
export interface BattlePassPanelData {
  readonly source: BattlePassStatusResp
  readonly notice: string | null
}

/**
 * 集结面板（V02-S1）：原始响应 + 我自己的 playerId + 上一次动作的结果。
 *
 * <p>**playerId 必须由编排层给**：`RallyView.members` 是服务端下发的权威名单，
 * 而"我是谁"只有登录响应里有 —— 纯逻辑层拿它去对名单，不重新判任何规则。
 */
export interface RallyPanelData {
  readonly source: RallyListResp
  readonly myPlayerId: string
  readonly notice: string | null
}

export interface PanelTargets {
  city?(resp: CityListResp, offsetMs: number): void
  /** 一次收割的即时结果（要立刻飘字，之后再被 city 列表覆盖）。 */
  cityHarvestLearning?(resp: CityHarvestLearningResp): void
  cityCollect?(resp: CityCollectResp): void
  /** 体力详情弹层（B09 §5）。视图模型已经算好文案与置灰，表现层只负责画。 */
  staminaDetail?(view: StaminaDetailView, receipt?: string): void
  /** 一次取消建造的即时回执（退回来多少，照服务端给的数念）。 */
  cityCancelled?(resp: CityCancelResp): void
  /**
   * 军队面板。`trainMemory` 是客户端记住的上一次成功训练 —— 面板只用它决定
   * 「自动续训」现在能不能开（开关本身的策略全部来自响应，见 game/army/AutoTrain.ts）。
   */
  army?(resp: ArmyListResp, offsetMs: number, trainMemory: TrainMemory | null): void
  autoRefill?(view: AutoRefillConfirmationView | null): void
  repeatMarch?(view: RepeatMarchConfirmationView | null): void
  hero?(resp: HeroListResp): void
  resources?(resp: ResourceDetailResp): void
  bag?(resp: BagListResp): void
  /** 登录开始即撤下库存、旧回执和依赖它的选择器。 */
  bagReset?(): void
  stage?(resp: StageListResp): void
  /**
   * 体力那一屏（画在关卡面板表头下面）。`gold` 由本层从资源明细里取来 ——
   * 场景层不参与"够不够"的算账，它只把 `StaminaBoard` 给的字画出来。
   */
  stamina?(resp: StaminaResp, gold: number | null): void
  staminaStatus?(status: 'refreshing' | 'failed'): void
  /** 一次购买的回执（到账 / 扣币 / 今日已购）。画在关卡面板那条摘要带上。 */
  staminaBought?(resp: StaminaBuyResp): void
  /**
   * 一次挑战的结算（星级、掉落、达成条件、体力）。同样画在那条摘要带上 ——
   * 只刷关卡列表等于把「这一把到底打成什么样」丢掉，而那是玩家刚花掉一次体力的结果。
   */
  challengeResult?(resp: ChallengeStageResp): void
  /**
   * 一次批量扫荡的结算。`requested` 是客户端发出去的次数：响应里没有这个字段，
   * 而没有它就解释不了「我要 10 次为什么只扫了 7 次」。
   */
  sweepResult?(resp: SweepResp, requested: number): void
  /** 取消研究的回执：取消了哪一行、退回来多少资源（比例服务端算，与城建同一份配置）。 */
  techCancelled?(resp: TechCancelResp): void
  /** 研究加速用哪一张（候选按 `effectKind` 筛，不按 id 硬编码；一份选项自带张数）。 */
  researchSpeedupChoice?(options: readonly ResearchSpeedupChoice[],
    onPick: (choice: ResearchSpeedupChoice) => void): void
  /** 一次研究加速的回执：减了多少秒、还剩多少、是否因此完成。 */
  techSpeededUp?(resp: TechSpeedUpResp): void
  /**
   * 社交面板。`members` 走 `/alliance/sync` 的 diff 通道，`helps` 走
   * `/social/helpRequests`；两者都由服务端给出，客户端只转手，不自己拼列表。
   */
  social?(resp: SocialSummaryResp, helps: readonly HelpRequestView[],
    members: readonly AllianceMember[], offsetMs: number): void
  /**
   * 聊天页签（B22 §一 1）。频道、会话列表、消息与提示行都从这一份数据来 ——
   * 拆成多个回调就会出现"未读变了但会话列表还停在旧数"这类两半不同步。
   */
  chat?(data: ChatPanelData): void
  /**
   * 聊天消息行上能做什么（B22 §一 3）：举报的四种原因 + 拉黑/取消拉黑，一层选择器里全给出。
   * 选项由根给出（它才知道我拉黑过谁），场景层只画和回调。
   */
  chatActionChoice?(options: readonly ChatActionChoice[], onPick: (choice: ChatActionChoice) => void): void
  /**
   * 礼包弹窗（B19 S3-iv）。`resp.popup=false` 时面板自己藏起来 —— 判"弹不弹"的是服务端，
   * 客户端只负责画。
   */
  giftPopup?(resp: GiftPopupResp, serverNowMs: number): void
  /** 每次打开都交付最新视图；changed 只决定已打开时是否重绘。 */
  noticeList?(view: NoticeView, changed: boolean): void
  /** 一次购买的结果（由 `GiftPayFlow` 判定；面板只显示）。 */
  payResult?(view: PayView): void
  power?(resp: PowerDetailResp): void
  powerReset?(): void
  targets?(resp: SearchTargetsResp): void
  /**
   * 出征编成（B25-S1 首次出征入口）。整块视图由编排层组装：目标是谁、可带哪些兵、够不够提交，
   * 表现层只画不判。**没有这个回调时确认键不会扣兵也不会发请求**（裁决：确认之前不发请求）。
   */
  marchCompose?(view: MarchComposeView): void
  /**
   * 排行榜面板（B23 §一 3）。**整块视图由编排层组装好下发**（名次、页号、我的名次都在里面）：
   * 表现层只画，不做任何名次计算 —— 客户端算一遍的结局是与服务端差一位，而名次决定发不发奖。
   */
  rank?(view: RankBoardView): void
  /**
   * 赛季页（V04-S1）。与榜同一个面板的第六个页签，但**数据源不同**：
   * 阶段/时限/三条闸门来自 `/season/status`，不是从榜里推的。
   */
  season?(view: SeasonPanelView): void
  /**
   * 研究页（V03-a-S1）。入口在内城「学院」：学院等级就是科技的前置，
   * 玩家问"我这学院能研究什么"的地方就在那儿。
   */
  tech?(view: TechPanelView, reveal: boolean): void
  /** 登录切换时立即清空实际研究面板，避免旧账号行与回执短暂留屏。 */
  techReset?(): void
  /**
   * 装备实例页（V03-b-S1）。入口在武将页：装备穿在武将身上，需要它的人就在那一页。
   */
  equip?(view: EquipPanelView): void
  /** 登录开始时隐藏旧账号的装备行，避免把旧实例号交给新账号。 */
  equipReset?(): void
  /**
   * 升级喂道具的弹层（V03-d）。**每次都带一份完整视图**：加减之后编排层会重发一次，
   * 视图不认识计数规则（夹取/全 0 能不能发都在纯逻辑里）。
   */
  expPick?(view: ExpPickView, heroName: string): void
  /**
   * 觉醒选石头的弹层（V03-d）。与升级弹层同形：**每次都带一份完整视图**，
   * 哪块石点亮由纯逻辑按当前这一阶判（`game/hero/AwakenPick.ts`）。
   */
  awakenPick?(view: AwakenPickView, heroName: string): void
  /**
   * 技能选书的弹层（V03-d 最后一条）。行上带 `slot` —— **槽位是那本书决定的**（`effectTarget`），
   * 不是玩家先选一个再赌一本对得上的书。
   */
  skillPick?(view: SkillPickView, heroName: string): void
  /**
   * 碎片合成弹层（V03-d 第六条线）。第二个参数是**碎片钱包**那几行（各档持有多少），
   * 由 `HeroPanel.fragmentTexts` 给出 —— 同一个格式化函数只有一份，弹层不重抄一遍（#281 那笔账）。
   */
  composePick?(view: HeroComposeView, purse: readonly string[]): void
  /**
   * 抽卡面板（抽卡入口）。整块视图由编排层组装：池页签、两个键亮不亮、余额、上一次抽到了什么。
   * 表现层只画不判 —— 判"够不够"的数全在 `game/gacha/GachaPanel.ts`，而那些数全来自服务端。
   */
  gacha?(view: GachaPanelView): void
  gachaReset?(): void
  /**
   * 编队编辑弹层（`POST /hero/lineup` 的唯一入口）。整块视图由编排层组装：
   * 三槽现在站着谁、正在选哪一槽、名单里谁灰、能不能保存 —— 视图只画。
   */
  lineupEdit?(view: LineupEditView): void
  /**
   * 社交页的三道门（B26 S1 + S2）：两个 scope 的权限、一份创建政策。两者总是同时到齐，
   * 所以走同一个回调 —— 分成两条就会有一条先到，面板按半份数据画一次。
   *
   * <p>接不上时的症状很隐蔽：`permissions` 永远是空数组 ⇒ 已经接好线的「踢出」「捐献」行
   * **永远置灰**，玩家看得见按钮却永远点不动，界面还不说原因。
   */
  socialGates?(state: PermissionState, create: Record<CreateScope, CreateEntry>): void
  /** 创建小队/联盟那一屏（null = 关掉）。全部文字与「确认」能不能点都由编排层算好。 */
  socialCreate?(form: CreateForm | null): void
  /** 退出/解散里"已按下第一下"的那一行（null = 没有）。视图只改字，不发请求。 */
  socialExit?(armed: ExitKey | null): void
  /** 原组织的行在新摘要交付之前也不得继续响应。 */
  socialMembershipReset?(scope: ExitScope): void
  /** 转让里"已按下第一下"的那个成员（null = 没有）。 */
  socialTransfer?(armed: { scope: ExitScope, memberId: string } | null): void
  /** 可申请联盟那一屏（B26 S6）：行与那句总量说明都由纯逻辑算好。 */
  allianceDiscovery?(view: DiscoveryView): void
  /**
   * 国家面板（V13-S1 · B13）。整块视图由 `game/nation/NationPanel` 组装：
   * 有没有国家、能做什么、国库余额与流水全在里面。
   *
   * <p>**「不在任何国家」不是错误**：那是 13000 `NATION_NOT_FOUND`，被折成 `mode: 'NONE'` 那一态。
   */
  nation?(view: NationPanelView): void
  /**
   * 可选的国库收款人（联盟成员，id → 昵称）。**只在玩家真的要点「发给成员」时才发那一枪** ——
   * 为一颗还没按的键多发一次读，弱网下就是白等一个来回。
   */
  nationPayees?(payees: readonly { id: string; name: string }[]): void
  /** 可加入小队那一屏（B26 S7）：同一族，只是小队不要审核。 */
  squadDiscovery?(view: SquadListView): void
  /** 入盟申请那一屏（B26 S8）：**只有能审核的人才拿得到这一份**，画不画由有没有行决定。 */
  allianceApplications?(view: ApplicationView): void

  /** 合规公示原文只属于当前登录和当前选中的池。 */
  gachaDisclosure?(view: GachaDisclosure): void
  gachaDisclosureClosed?(): void

  /**
   * 抽取记录那一屏（B15 §三 合规三件套的第三件：最近 N 次可查）。
   * 与 `gachaDisclosure` 分开两个口：一个是事前告知，一个是事后可查，合成一个会让两种失败分不开。
   */
  gachaHistory?(view: GachaHistoryView): void
  gachaHistoryClosed?(): void
  /**
   * 任务面板（B12 §1）。**行里带 {@code heroChoices}**：首日那条主线送将任务是三选一，
   * 界面必须先让玩家选一个再领（服务端刻意不替玩家默认挑）。
   */
  /** 常驻任务面板也承载活动与签到，重新登录时一并清除。 */
  questReset?(): void
  /** 登录成功且资源名称已就绪，允许面板按当前页签重新取数。 */
  questReady?(): void
  /** 任务列表到货。**scope 是客户端自己请求的那一族**（响应里不重复它，见 `QuestScope.ts`）。 */
  quest?(resp: QuestListResp, scope: QuestScope): void
  /** 服务端任务领取回执，成功一次只递一次；实际额度及邮箱说明均取响应。 */
  questClaimed?(resp: QuestClaimResp): void
  /**
   * 邮件面板（B12 §2）。列表本身是「带副作用的读」：服务端在这次读里顺手清过期。
   */
  mail?(resp: MailListResp, serverNowMs: number): void
  /** 活动列表（B17）：口子与邮件同形 —— 响应 + 服务端时刻（剩余时间由两者相减得出）。 */
  activity?(resp: ActivityListResp, serverNowMs: number): void
  /** 战报列表（B12 §3）。时刻由外层给：列表里每行都写着「N 天后过期」，那是相对时间。 */
  reports?(resp: BattleReportListResp, serverNowMs: number): void
  /** 敌情列表（B26 S19）：与战报同一块面板的第二个页签，同样由视图自己装配 */
  scoutIntel?(resp: ScoutListResp, serverNowMs: number): void
  /**
   * 提示 / 飘字队列的参数（B04 验收 8）：init 一回来就递给表现层。
   * 这里刻意写结构类型而不是生成的名字：契约改列时这一行必须跟着红一次 ——
   * 只有一处引用的话，改协议时它不会动，队列就会静默读到 undefined。
   */
  hintTuning?(toast: { gapMs: number, maxQueued: number, stuckTimeoutMs: number } | null): void
  /**
   * 一句结果回执（#791）。存在的理由：编成弹层在成功那一帧就被关掉（`composeTarget = null`），
   * 于是写在 `composeNotice` 上的"已发起…/已出征…"是写给一个已经隐藏的层 —— 玩家点了确认之后
   * 屏幕上什么都没发生。这类回执只有一个出口：视图层的 `showHint`（V20 的飘字队列）。
   */
  hint?(text: string): void
  /** 「自上次登录以来」那一屏（B25-S3）。条目为空时编排层不会调它 —— 一个空面板比不弹更糟。 */
  offlineReport?(view: OfflineReportPopup): void
  /** 汇总里点了一条：跳到那一页（key 与 PanelNav 的 key 一致）。 */
  offlineJump?(key: string, buildingSource?: string): void
  /** 商店面板（B24 S-b）。整块视图由编排层组装好递过来。 */
  shop?(view: ShopView): void
  /** 旧行不可再兑换。仅同币种补读时保留翻页位置。 */
  shopReset?(keepPage: boolean): void
  shopReadFailed?(): void
  monthlyCards?(view: MonthlyShopView): void
  /** 外观面板（B24 块③）。同形：整块视图由编排层组装好递过来。 */
  avatarFrames?(view: AvatarFramesView): void
  /** 战令面板（B24 S-d-e）：原始响应 + 上一次领取的结果。 */
  battlePass?(data: BattlePassPanelData): void
  /** 登录开始即撤下战令状态、领取资格和提示。 */
  battlePassReset?(): void
  /** 等级奖励面板（收口清单 #829）：同形 —— 原始响应 + 上一次领取的结果，判定全在服务端那一份里。 */
  levelReward?(data: LevelRewardPanelData): void
  /** 集结面板（V02-S1）。 */
  rallies?(data: RallyPanelData): void
  /** 登录交替时清掉已展示和未挂载的两份列表及回放。 */
  reportsReset?(): void
  reportReplayLoading?(): void
  /** 一场的完整战果 + 回放参数。回放怎么演由 {@code playbackOptionsOf} 装配，本类不算。 */
  reportReplay?(resp: BattleReportResp): void
  reportReplayFailed?(): void
  /**
   * 一键领取的回执单独递一次：它要落在「刚才那一下」的结果行上，
   * 而不是等下一次列表拉取（列表拉回来的是"领完之后"的样子，玩家看不到自己领到了什么）。
   */
  mailClaimed?(resp: MailClaimAllResp): void
  /** 领完一次活动奖励的回执（界面用它飘字「领到了什么」）。 */
  activityClaimed?(resp: ActivityClaimResp): void
  /**
   * 引导脚本（B18）。整个客户端引导层唯一的数据来源：
   * 步骤、文案、遮罩、能不能跳，全部由服务端下发，本类一个字段都不补。
   */
  guide?(resp: GuideScriptResp): void
  /** 服务端权威红点树。导航与面板只读取它，不在业务层重算。 */
  reddot?(tree: ClientReddotTree): void
  /** 失败或不能做的说明。`panel` 是分流用的面板名，不是错误码。 */
  error?(panel: string, message: string): void
  /** 15013 登录拒绝的玩家可见提示；不把只供开发者看的 error 通道当作屏幕。 */
  loginBlocked?(message: string): void
  /** 家坐标（登录、进世界、迁城之后）。场景用它接「回城」按钮。 */
  home?(x: number, y: number): void
  memberAttack?(event: SocialEventView | null): void
  showAttackMap?(): boolean
  focusAttack?(x: number, y: number): boolean
  /** 加速道具目标选择器。回调由场景层在选择后触发一次。 */
  speedupTargetChoice?(options: readonly SpeedupChoice[], onPick: (targetId: string) => void): void
  /** 军队那一行的「队列」菜单（B26 S15）：选项与"点了做什么"都由编排层给，面板只画与回抛 */
  armyQueueChoice?(options: readonly ChoiceOption[], onPick: (id: string) => void): void
  /**
   * 用哪一张训练令加速训练或治疗。两者共用标题「用哪一张加速」的选择器。
   * 选项由编排层按 `effectKind` 筛好，面板只画与回抛 ——
   * 与 `speedupTargetChoice` 分开，是因为两者回抛的东西不同：那个回 `targetId`（给 `/item/use`），
   * 这个回 `itemId`（给军队的训练或治疗加速端点，一次只吃一张）。
   */
  treatSpeedupChoice?(options: readonly ResearchSpeedupChoice[],
    onPick: (choice: ResearchSpeedupChoice) => void): void
  /** 宝箱那一行的「开几个」选择器。选项按手里有几个给（逐箱上限在 chest 表里，没下发）。 */
  chestOpenChoice?(options: readonly ChoiceOption[], onPick: (id: string) => void): void
  /** 一次开箱的回执：实际开了几个、开出什么、装不下的那部分转了邮件。 */
  chestOpened?(resp: OpenBatchResp): void
  /** 关卡出战阵容选择器。回调由场景层在选择后触发一次。 */
  lineupChoice?(options: readonly LineupChoice[], onPick: (choice: LineupChoice) => void): void
  /**
   * 战报分享的目标频道选择器（B22 §一 2）。与出战阵容同一个形状：
   * 选项由根给出、场景层只负责画和回调。
   */
  shareChannelChoice?(options: readonly ShareChannelChoice[], onPick: (choice: ShareChannelChoice) => void): void
  /**
   * 一次分享的结果（成功与失败都走这里）：界面在回放页顶那行显示一句话。
   * **失败也要走这里**：targets.error 只进 console，玩家看不见 —— 而"分享没成功"
   * 是玩家必须看得见的一件事（他会以为战友看到了）。
   */
  reportShared?(text: string, warning: boolean): void
}

/** 一次写操作影响的列表：成功后重拉这些面板。 */
export type PanelKey =
  'city' | 'army' | 'hero' | 'bag' | 'resources' | 'stage' | 'stamina' | 'social' | 'power' | 'world'
  | 'quest' | 'reddot' | 'mail' | 'reports' | 'activity' | 'guide' | 'shop' | 'avatarFrames'
  | 'battlePass' | 'rallies' | 'tech' | 'equip' | 'gacha' | 'levelReward'

/** 「全开」这一档的天花板：`OpenBatchReq.count` 的协议上界（逐箱上限由服务端判，超了会明确拒）。 */
/**
 * 批量开箱的上限 —— **服务端随背包行下发**（`BagItem.batchCap`），不是客户端写死的一份。
 *
 * <p>为什么必须下发、为什么还有兜底值：见 `Choices.ts` 的 `CHEST_BATCH_CEILING_FALLBACK` 注释
 * （同一个道理：上限住在表里，客户端拿不到表；而服务端对超出的批量请求是**明确拒绝**不是静默截断，
 * 客户端那份数一旦过期，玩家点「全开」就是当场报错）。
 */
// numeric-copy-exempt: 这是「先发后覆盖」里的兜底默认值 —— 服务端随背包行下发的
// BagItem.batchCap 一到就被覆盖，而抄表是永远不覆盖。两者由 `Choices.test.ts` 的
// 「「全开」说的上限是服务端下发的那份」与「兜底上限只在上限还没到时用」两条用例分别钉着。
const CHEST_OPEN_CEILING_FALLBACK = 100

interface NationReadContext {
  readonly session: number
  readonly lifecycle: number
  readonly sequence: number
  readonly capitalRevision: number
}

interface TechPageIntent {
  readonly owner: string | null
  readonly session: number
  readonly version: number
  readonly sceneVersion: number
}

/** 埋点出口。只要一个 `track`，为的是单测能塞一个数组进来，而不是塞整个 TrackClient。 */export interface Tracker {
  track(name: string, params?: Record<string, string>): void
}

const BUILDING_HISTORY_PREFIX = 'ironoath.track.buildings.v1.'

interface BuildingFinishHistory {
  readonly since: number
  readonly reported: Set<string>
}

interface BuildingHistoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export class AppRoot {
  private readonly api: GameApi
  private readonly session: GameSession
  private readonly store: Store
  private readonly timeSync: TimeSync
  private readonly targets: PanelTargets
  private readonly tracker: Tracker | null
  /** 双来源红点树。服务端下发权威结论，本地来源将来仍通过同一棵树注册。 */
  private readonly reddot = new ClientReddotTree()
  /** 未绑定 tracker 时只提醒一次：每次动作都刷一行日志，等于把这条信号埋进噪音里。 */
  private warnedNoTracker = false
  /** 联盟成员 diff 的游标。由服务端每次返回的 version 推进，绝不自己加一。 */
  private memberVersion = 0
  private memberAllianceId: string | null = null
  private allianceMembers: AllianceMember[] = []
  private helpRequests: HelpRequestView[] = []

  /** 二级选择器的最近一次权威响应；不参与任何数值判断。 */
  private cityResp: CityListResp | null = null
  private stageResp: StageListResp | null = null
  private stageRead = 0
  private stageChoice = 0
  /**
   * 服务端下发的「本地聊天历史留多少条」上限。
   *
   * <p>第一次拿到之前用兜底值（{@link CHAT_LOCAL_HISTORY_FALLBACK_MAX}）——
   * 服务端还没回第一页时客户端总得有个数可用。
   * 拿到之后**一律用服务端那份**：本地缓存留多少条没有服务端兜底，
   * 客户端自己写死一份的话，表一改它就静默留着旧上限。
   */
  private chatHistoryCap: number = CHAT_LOCAL_HISTORY_FALLBACK_MAX
  private armyResp: ArmyListResp | null = null
  private armyRead = 0
  private heroRead = 0
  private bagReadVersion = 0
  private bagPickVersion = 0
  /** 打开邮箱和写后刷新共用序号，旧列表不能把已读或已领取的邮件画回原状。 */
  private mailReadVersion = 0
  /** 领奖后整份替换活动列表和红点树。两者也能独立刷新，分别淘汰各自的旧响应。 */
  private activityReadVersion = 0
  private reddotReadVersion = 0
  /** 任务、活动与签到共用登录就绪标记。登录失败后 playerId 仍可能保留旧值。 */
  private questOwner: string | null = null
  /** QUEST权威刷新使此前发出的其他族响应过期；同族只接受最后一次请求。 */
  private questGeneration: object = {}
  private readonly questRequestTokens = new Map<QuestScope, object>()
  /** 商店：当前页签与最近一次兑换的临时提示。货架来自 /shop/list 的响应，不缓存计算 */
  private shopTab: ShopCurrency = 'GOLD'
  private shopOwner: string | null = null
  private shopResp: ShopListResp | null = null
  private shopNotice: string | null = null
  private monthlyShop = false
  private monthlyResp: CardStatusResp | null = null
  private monthlyBusy = false
  private shopEpoch = 0
  /** 同页正常重读会推进 shopEpoch，但只有重新打开页签才撤销这次兑换的提示。 */
  private shopTabVersion = 0
  /** 登录失败时 Store 仍保留上次的玩家，战报只在本次登录成功后开放。 */
  private reportsReady = false
  /** 同页重选只刷新列表，重登时两种读取一起作废。 */
  private reportListEpoch = 0
  private reportDetailEpoch = 0
  /** 外观：最近一次框列表与上一次操作的结果。拥有/佩戴两位都取自响应，本地不改。 */
  private frameOwner: string | null = null
  private frameRead = 0
  private frameWrite: Promise<void> | null = null
  private frameResp: AvatarFrameListResp | null = null
  private frameNotice: string | null = null
  /** 预览头像上那个字用的昵称（登录时玩家填的那个） */
  private nickName = ''
  /** 集结：最近一次列表与上一次动作的结果（临时提示）。 */
  private rallyOwner: string | null = null
  private rallyRead = 0
  private failedRallyFirstRead: number | null = null
  private readonly leavingRallies = new Set<string>()
  private rallyResp: RallyListResp | null = null
  private rallyNotice: string | null = null
  /** 正在为哪一支集结编队；null = 普通出征的编成。**加入集结必须带兵力**（服务端要锁兵）。 */
  private composeRallyId: string | null = null
  /** 编成面板当前是"发起小队集结"还是"出征"（B26 S12）。换目标就回到出征 */
  private composeRally = false
  /** 这一份编成是派去侦察的（B26 S18）。与集结互斥：一条命令只有一个种类 */
  private composeScout = false
  /** 集结发给哪一层（B26 S14）。每次进集结态都从小队层起步：那是玩家已经点过的那条路 */
  private composeRallyScope: RallyScope = 'SQUAD'
  /**
   * 联盟集结那两个数（人数上限 / 等待时长）。null = 还没按政策填出来，
   * 而 null 会让确认键拦下一句人话 —— 猜一组数发出去是最坏的结果。
   */
  private rallyForm: RallyForm | null = null
  /** 集结政策（B26 S13 的读口）：两个层级的界、起始值、此刻能不能发起。没拉到是 null */
  private rallyPolicy: RallyPolicyResp | null = null
  /** 战令：最近一次状态与上一次领取的结果（临时提示）。**进度两位都取自响应，本地不改**。 */
  private battlePassResp: BattlePassStatusResp | null = null
  private battlePassNotice: string | null = null
  private battlePassReadVersion = 0
  /** 等级奖励（收口清单 #829）：**已领/待领/未达三位全部取自服务端，本地一位都不改**。 */
  private levelRewardReadVersion = 0
  private levelRewardResp: LevelRewardListResp | null = null
  private levelRewardNotice: string | null = null
  /** 每个玩家只保留最近展示的一批。切回原账号时也能识别重复明细。 */
  private readonly offlineShown = new Map<string, string>()
  private readonly buildingHistories = new Map<string, BuildingFinishHistory>()
  private readonly reportedStageLosses = new Set<string>()
  private readonly sweepsInFlight = new Set<string>()
  private readonly buildingHistoryStorage: BuildingHistoryStorage | null
  /**
   * 客户端记住的「上一次成功训练」，自动续训要续的就是这一批（B25-S2d）。
   * 只在内存里：换设备后没有它，玩家重新训一批即可 —— 与「上一次出征」同一条口径（裁决②(a)）。
   */
  private lastTrain: TrainMemory | null = null
  private lastTrainOwner: string | null = null
  private lastMarchOwner: string | null = null
  private refillSession = 0
  private refillLoginPending = false
  // 重登失败时 Store 会保留旧 playerId。关卡只接受当前轮成功登录的身份。
  private stageOwner: string | null = null
  private readonly refillInFlightOwners = new Set<string>()
  private refillIntent: {
    owner: string
    session: number
    request: ReturnType<typeof autoTrainRequest>
    view: AutoRefillConfirmationView
  } | null = null
  /** 最近一次目标搜索的结果：出征要知道目标的坐标，而坐标只在下发的 brief 里（B25-S1） */
  private searchResp: SearchTargetsResp | null = null
  /** 当前正在编成的目标；没有编成时为 null */
  private composeTarget: { id: string; name: string; x: number; y: number; kind?: 'MONSTER' | 'RESOURCE' } | null = null
  /** 编成的勾选表（unitId → 数量）。**由本层持有**：面板重画时不能丢，也不该由表现层记 */
  private composePicks: Record<string, number> = {}
  private composeHeroes: string[] = []
  /** 慢加入入口在取消、新目标和登录开始时失效。 */
  private composeOpenVersion = 0
  private composeNotice: string | null = null
  private composeSubmitting = false
  /** 最后一次**成功**出征的参数（裁决②(a)）；「再次出征」重发它 */
  private lastMarch: MarchSpec | null = null
  /** 普通出征和再次出征共享，登录不会释放尚未结束的旧账号请求。 */
  private readonly marchInFlightOwners = new Set<string>()
  /** 研究面板关闭、重开或切账号后，先前的异步读取与回执都失效。 */
  private techPageVersion = 0
  private techPageOpen = false
  /** 场景销毁会阻止该场景中的成功写入继续触发科技、背包和资源回读。 */
  private techSceneVersion = 0
  private techSceneDestroyed = false
  /** 同账号的较新科技列表请求取代较早结果；当前打开意图随最新读取保留。 */
  private techReadVersion = 0
  private marchIntent: {
    owner: string
    session: number
    target: NonNullable<AppRoot['composeTarget']>
    unresolved: boolean
    completed: boolean
  } | null = null
  private repeatIntent: {
    owner: string
    session: number
    spec: MarchSpec
    view: RepeatMarchConfirmationView
  } | null = null
  private heroResp: HeroListResp | null = null

  // ---------- 排行榜状态（B23 §一 3） ----------

  /**
   * 一屏要几条。**按面板能画几行来要**，不是按服务端上限：面板放不下 20 行时，
   * 显示 20 行里的前 8 行会让第 9~20 名永远看不到，而翻页又会跳过它们。
   * 服务端仍会把它夹在上限内（上限管的是体积预算，见 RankBoardService#effectivePageSize）。
   */
  private static readonly RANK_SCREEN_ROWS = 8

  /**
   * 服务端「你不在任何国家里」那一条错误码（`ErrorCode.NATION_NOT_FOUND`）。
   *
   * <p>**必须与网络失败严格分开**：它是面板的正常起点（`mode: 'NONE'` 那一屏给创建与可加入两条路），
   * 而网络失败要提示重试。合并处理的后果是"断网时看见一张'你还没有国家'的表单"。
   */
  private static readonly NATION_NOT_FOUND = 13000

  /**
   * 可加入国家要几条。**版式常量**（国家面板那一屏排得下 6 行，面板自己再截），
   * 候选来自国家榜而不是 `/nation/list`（服务端没有那个端点，见 {@link loadNationCandidates}）。
   */
  private static readonly NATION_CANDIDATE_ROWS = 8

  /** 当前页签。默认停在「明细」：那是这个页面原本的内容，四类榜是新加的邻居 */
  private rankTab: RankTabKey = 'DETAIL'
  private powerOwner: string | null = null
  private powerRead = 0
  private rankRead = 0
  /** 最近一次 `/rank/list` 的响应。**只有当前页签那一张**（切页签就换掉，不缓存多张 —— 榜是会变的） */
  private rankResp: RankListResp | null = null
  /**
   * 今日快照那一块（B23 §一 2）。**用 `/rank/list` 下发的 `dayKey` 去查**，客户端自己不算日期
   * —— 契约明写"不许出现第二个日切轴"（2026-09-22 接上，此前这一格是"有口没读"）。
   */
  private rankSnapshot: RankSnapshotView | null = null
  /** 拉榜失败的可读原因（限流/断网）；成功一次或切页签后清空 */
  private rankNotice: string | null = null
  /** 最近一次 `/season/status` 的响应与失败原因（V04-S1）。与榜同一条纪律：失败不清空上一次的 */
  private seasonResp: SeasonStatusResp | null = null
  private seasonNotice: string | null = null
  /** 最近一次 `/tech/list` 的响应与失败原因（V03-a-S1）。同样：失败只加一行理由，不清空 */
  private techResp: TechListView | null = null
  private techNotice: string | null = null
  private equipOwner: string | null = null
  private equipRead = 0
  /** 仅在同一登录内保留上次完整清单。失败不能用半份新清单替换它。 */
  private equipResp: EquipInstanceListView | null = null
  private equipNotice: string | null = null
  /** 换装目标（V03-d 第一批）：从武将行进装备库时带上的那个武将；null = 只读浏览 */
  private equipTarget: { heroId: string, heroName: string } | null = null
  /** 最近一次 `/bag/list` 的响应（V03-d）：升级弹层的候选取它，不额外发请求 */
  private bagResp: BagListResp | null = null
  /** 升级弹层的状态：给谁喂、每样选了几件。null = 没开着 */
  private expPick: { heroId: string, heroName: string, picks: Record<string, number> } | null = null
  /** 觉醒弹层的状态：给谁觉醒、选了哪块石（单选）。null = 没开着 */
  private awakenPick: { heroId: string, heroName: string, stage: AwakenStage, itemId: string | null } | null = null
  /** 技能弹层的状态：给谁升、选了哪本书（槽位由那本书决定）。null = 没开着 */
  private skillPick: { heroId: string, heroName: string, stage: SkillStage, itemId: string | null } | null = null
  /** 合成弹层的状态：选了哪个**还没拥有**的武将。null = 没开着 */
  private composePick: { heroId: string | null } | null = null
  /** 编队编辑的状态：改哪一队、三槽站着谁（编辑中，未提交）、正在选哪一槽。null = 没开着 */
  private lineupEdit: {
    presetIndex: number,
    slots: Record<LineupSlot, string | null>,
    pickingSlot: LineupSlot | null
  } | null = null
  /** 社交权限（两个 scope 各一份）。`permissionsLoaded` 只在拉过之后为 true（见 'social' 那一支的注释） */
  private permissions: PermissionState = EMPTY_PERMISSIONS
  private permissionsLoaded = false
  /** 正在飞的那一次权限拉取（并发调用共享同一份，见 loadSocialGates） */
  private gatesFlight: { session: number; callers: Array<() => boolean>; promise: Promise<void> } | null = null
  /** 创建小队/联盟的门槛与消耗（B26 S2），一份回两个层级；没读到就是 null（行上写「读取中」） */
  private createPolicy: SocialCreatePolicyResp | null = null
  private checkedDisbandDeadline: number | null = null
  /** 创建表单开着时的输入态（null = 没开）。打字只改这里，一条请求都不发。 */
  private creating: { scope: CreateScope, name: string, tag: string } | null = null
  /** 退出/解散里已经按下第一下的那一行（第二下才真发请求，见 `SocialExit` 的那条不对称）。 */
  private armedExit: ExitKey | null = null
  /** 以请求自身作标记。退队再入同一队也不能让旧请求复活或解除新请求的保护。 */
  private readonly membershipWrites = new Map<ExitScope, symbol>()
  /** 成员操作可以并发。按层级撤销整批旧请求，不能用当前组织 ID 判断离开后又回来的情况。 */
  private readonly membershipRevision: Record<ExitScope, number> = { squad: 0, alliance: 0 }
  /** 转让里已经按下第一下的那个成员（B26 S4，同样两下才算数）。 */
  private armedTransfer: { scope: ExitScope, memberId: string } | null = null
  /** 可申请联盟那一屏（B26 S6）。只在"没有联盟"的时候拉，入盟的人不需要看别人家。 */
  private discovery: DiscoveryView = EMPTY_DISCOVERY
  /** 可加入小队那一屏（B26 S7）。同样只在没有小队的时候拉。 */
  private squadDiscoveryView: SquadListView = EMPTY_SQUAD_DISCOVERY
  private discoveryRead = 0
  private socialOwner: string | null = null
  private joiningSquad = false
  private readonly applyingAlliances = new Set<string>()
  /** 已入盟拒绝没有附摘要，只有此后发起的摘要查询才能重新开放申请。 */
  private joinedAtSocialRead: number | null = null
  /** 入盟申请名单（B26 S8）。没权限时恒为空 —— 这一段根本不该出现。 */
  private applications: ApplicationView = EMPTY_APPLICATIONS
  // 一次决策使在途读失效，换盟或失权才同时撤销其他人的在途决策。
  private applicationRead = 0
  private reviewEpoch = 0
  private readonly reviewingApplicants = new Set<string>()

  /** 玩家是否真进过社交页（决定两份发现型列表拉不拉，见 loadSocialDiscovery）。 */
  private socialVisited = false
  /** 最近一次社交摘要：发现型列表要按它决定拉哪一份（没队才拉小队列表）。 */
  private lastSocialSummary: SocialSummaryResp | null = null
  /** 最近一次 `/gacha/pools` 与 `/resource/detail`（抽卡面板比余额要，与 bagResp 同一条做法） */
  private gachaResp: GachaPoolsResp | null = null
  private resourceResp: ResourceDetailResp | null = null
  /** 最近一次 `/stamina`：买不买得动由它决定，买完之后服务端回的那一份立刻覆盖它 */
  private staminaResp: StaminaResp | null = null
  // 登录、结算和下一次资源读取都会使旧请求失效，防止迟到的金币余额重新放行购买。
  private balanceVersion = 0
  private staminaRead = 0
  private buyingStamina = false
  /** 抽卡面板：选中哪个池、上一次抽取的结果、上一次失败的理由 */
  private gachaRead = 0
  private gachaBusy = false
  private gachaNeedsPools = false
  private gachaPoolId: string | null = null
  private gachaLast: GachaDrawResp | null = null
  private gachaNotice: string | null = null
  /** 抽取记录那一屏：响应留一份（翻页要在本地切段），页码是"看的是哪一页"的唯一来源。 */
  private gachaHistoryResp: GachaHistoryResp | null = null
  /**
   * 已取到的公告**内容 hash**；null = 还没取过。
   *
   * <p>用内容 hash 而不是人工表版本：表版本在「内容变了却忘了升版本」时不动
   * ⇒ 客户端以为没变而继续显示旧文案；hash 由内容算出 ⇒ 内容变它就变
   * （而且它覆盖「服务端时刻跨过生效窗口」—— 那一刻表内容没变、返回的列表变了）。
   */
  private noticeVersion: string | null = null
  private noticeEpoch = 0
  private gachaHistory: GachaHistoryView | null = null
  private gachaHistoryPage = 0
  private gachaHistoryEpoch = 0
  // 从点击到关窗都记住请求的池。切走再切回同一池也不能恢复旧请求。
  private disclosureEpoch = 0
  private disclosurePoolId: string | null = null

  // ---------- 国家状态（V13-S1 · B13） ----------

  /** `GET /nation` 的结果。不在任何国家时为 null（13000，不是网络失败）。 */
  private nationResp: NationResp | null = null
  /** 迁都成功后，不能让此前在途的国家读响应把都城坐标回滚。 */
  private nationCapitalRevision = 0
  private nationLifecycle = 0
  private nationReadSequence = 0
  private nationRefreshTask: { context: NationReadContext; task: Promise<boolean> } | null = null
  /** 国库余额与流水。读不到时为 null（与"账上没流水"是两种状态，面板要说得清不同）。 */
  private nationTreasuryResp: NationTreasuryResp | null = null
  /** 可加入的国家（来自 `GET /rank/list?type=NATION` 的 id + 名字，都是服务端下发）。 */
  private nationCandidates: NationCandidate[] = []
  /** 上一次操作的结果（成功一句 / 服务端拒绝的理由）。没有则 null。 */
  private nationNotice: string | null = null
  /** notice 的语气。**默认失败** —— 编排层每一次成功都要显式翻成 `'ok'`。 */
  private nationNoticeTone: 'ok' | 'warn' = 'warn'
  /** 国库收款人名单已拉到没有 —— 拉过就别反复发那一枪。 */
  private nationPayeesLoaded = false
  /** S2：当前页签。默认停在国库（余额与流水是这一屏最该先看见的东西）。 */
  private nationTab: NationTabKey = 'TREASURY'
  /**
   * 国战状态（`GET /nation/war`）。**「没拉到」与「没有仗」是两个值**：前者 null，
   * 后者是 `hasWar=false` 的那一份响应 —— 面板据此说不同的话（见 `buildWarSection` 的三分支）。
   */
  private nationWarResp: WarStatusResp | null = null
  /** 我国对各目标的剩余冷却（#755）。与国战态同一支里拉 —— 面板要用它把冷却中的目标灰掉。 */
  private nationWarCooldowns: WarCooldownsResp | null = null
  /** S2：国家科技那一棵树。没拉过为 null（面板据它说"这一次没读到"，不是空白）。 */
  private nationTechResp: NationTechListView | null = null
  /** 国策轮次。没拉过为 null —— 与「拉到了但本轮没有提案」是两件事。 */
  private nationPolicyResp: NationPolicyRoundView | null = null
  /**
   * S2：外交关系表。**null = 还没打过一次交道**，不是"没有关系" ——
   * 服务端只有写口（`/nation/diplomacy`）能拿到这张表，所以第一次打开之前是空的。
   */
  private nationRelations: NationRelationView[] | null = null

  // ---------- 聊天状态（B22 §一 1） ----------

  /** 当前频道；私聊且 `chatPeerId` 为 null 时画会话列表 */
  private chatChannel: ChatChannel = 'WORLD'
  private chatPeerId: string | null = null
  /** 各频道/会话已拉到的历史，键见 `chatKey`。**只在内存里**：B10 §5 说的"本地保留 200 条"是本次会话的窗口，不落盘 */
  private readonly chatHistory = new Map<string, ChatMessageView[]>()
  /**
   * 聊天当前页（V15：0 = 最新那一页）。**住在编排层而不是视图**：
   * 往更早翻翻到本地窗口之外时要发一次请求（游标 = 手里最旧那条），
   * 而视图只会重画、不该发请求。
   */
  private chatPage = 0
  /** 重开、换会话或回翻都撤销在途的翻页。 */
  private chatRead = 0
  /**
   * 服务端说"还有更早的"（`/chat/list` 的 `hasMore`）。V15 之前这一位**下发了但客户端零读取** ——
   * 于是历史消息在面板里没有入口。现在它决定最旧那一页的「更早」键还亮不亮。
   */
  private readonly chatMore = new Set<string>()
  /** 首包很短时也先交付。后续页从实际展示过的行数接着算。 */
  private chatFirstRows = 0
  /** 已学到的昵称（打开过会话就从消息里学到）。会话列表没有它时只能显示事件标题 */
  private readonly chatPeerNames = new Map<string, string>()
  /**
   * 未读社交事件。**推送与离线补偿共用这一份**（服务端两条路发的是同一个对象）：
   * 分开存两份就会出现"推送加过、离线又加一遍"的重复计数。
   */
  private unreadEvents: SocialEventView[] = []
  private attackNotice: SocialEventView | null = null
  private socialVisit = 0
  private visitingEvent: string | null = null
  private worldRead = 0
  private socialRead = 0
  /** 上一次聊天失败的可读原因（限流/没资格）。成功一次或切频道后清空 */
  private chatNotice: string | null = null
  /** 成功发送的计数：面板靠它决定"这一次该把输入框清空了"（失败时不清，玩家要能重试） */
  private chatSentSeq = 0
  /** 我拉黑的名单（B22 §一 3）。菜单里显示"拉黑"还是"取消拉黑"要看它 */
  private myBlocked: readonly string[] = []
  /** 名单里的显示名（服务端解析好下发，见 #322）；id → 名字，只给"取消拉黑"那一行用。 */
  private myBlockedNames: ReadonlyMap<string, string> = new Map()
  /** 名单是否已经从服务端取过。懒取：首屏不必为它多打一轮请求 */
  private blocksLoaded = false
  /** 我关注的人（B22 §一 4）。与黑名单同一套懒取策略：第一次点消息菜单时才拉 */
  private myFriends: readonly FriendView[] = []
  private friendsLoaded = false

  constructor(deps: {
    api: GameApi
    session: GameSession
    store: Store
    timeSync: TimeSync
    targets?: PanelTargets
    tracker?: Tracker | null
    buildingHistoryStorage?: BuildingHistoryStorage | null
  }) {
    this.api = deps.api
    this.session = deps.session
    this.store = deps.store
    this.timeSync = deps.timeSync
    this.targets = deps.targets ?? {}
    this.tracker = deps.tracker ?? null
    this.buildingHistoryStorage = deps.buildingHistoryStorage ?? null
  }

  /**
   * 打一个点。
   *
   * <p>tracker 是**可选**的，两件事同时成立才有意义：埋点不能成为玩法的前置（拿不到
   * `TrackPolicy` 时游戏必须还能玩），但也不能静默消失（漏斗少一环而没人知道原因，
   * 是分析侧最难查的一种事故）。所以未绑定时告警一次并继续。
   */
  private track(name: string, params: Record<string, string> = {}): void {
    if (this.tracker === null) {
      if (!this.warnedNoTracker) {
        this.warnedNoTracker = true
        console.warn('[track] 未绑定 tracker，埋点不会上报（本次会话只提醒一次）。'
          + '通常是 /ops/app/version 没拿到 TrackPolicy')
      }
      return
    }
    this.tracker.track(name, params)
  }

  // ---------- 启动 ----------

  /**
   * 登录并拉一遍首屏。
   *
   * <p>登录失败时**不**继续发请求：那些端点全都要求身份头，拿不到 playerId 就是一片 400，
   * 表现会是「一进游戏就被七八个错误弹窗糊住」。
   */
  async start(deviceId: string, nickName: string, wxCode: string | null = null): Promise<boolean> {
    this.refillSession++
    this.equipOwner = null
    this.equipResp = null
    this.equipNotice = null
    this.equipTarget = null
    this.targets.equipReset?.()
    this.shopOwner = null
    // 即使同号重登，也必须撤掉旧行和闭包里的操作资格，不能沿用 Store 残留的身份。
    this.rallyOwner = null
    this.leavingRallies.clear()
    this.rallyRead++
    this.rallyNotice = null
    if (this.rallyResp !== null) {
      const { serverNow } = this.rallyResp
      this.rallyResp = null
      this.targets.rallies?.({ source: { rallies: [], serverNow }, myPlayerId: '', notice: null })
    }
    this.frameOwner = null
    this.frameRead++
    this.frameWrite = null
    this.frameNotice = null
    if (this.frameResp !== null) {
      this.frameResp = null
      this.targets.avatarFrames?.({ ...buildAvatarFramePanel(null), notice: null })
    }
    // 登录失败仍可能留有旧 playerId。同号重登也撤销明细、榜单和已绘制的名次。
    this.powerOwner = null
    this.powerRead++
    this.rankRead++
    this.rankTab = 'DETAIL'
    this.rankResp = null
    this.rankSnapshot = null
    this.rankNotice = null
    this.seasonResp = null
    this.seasonNotice = null
    this.store.patch({ power: null })
    this.targets.powerReset?.()
    this.questOwner = null
    this.questRequestTokens.clear()
    this.targets.questReset?.()
    // 同一道具可同时出现在两个账号里。新库存尚未读到或读取失败时，旧选择也不能继续用。
    this.bagResp = null
    this.bagPickVersion++
    this.expPick = null
    this.awakenPick = null
    this.skillPick = null
    this.composePick = null
    this.targets.bagReset?.()
    // 领取资格和到账提示都来自原账号，重新登录时立即撤销，不能等新列表回来。
    this.levelRewardResp = null
    this.levelRewardNotice = null
    this.battlePassReadVersion++
    this.battlePassResp = null
    this.battlePassNotice = null
    this.targets.battlePassReset?.()
    this.stageOwner = null
    this.reportedStageLosses.clear()
    this.invalidateApplications()
    if (this.createPolicy !== null || this.permissionsLoaded || this.permissions !== EMPTY_PERMISSIONS) {
      this.createPolicy = null
      this.checkedDisbandDeadline = null
      this.creating = null
      this.permissions = EMPTY_PERMISSIONS
      this.permissionsLoaded = false
      this.publishCreateGates()
    }
    this.reportsReady = false
    this.reportListEpoch++
    this.reportDetailEpoch++
    this.targets.reportsReset?.()
    this.shopEpoch++
    this.monthlyBusy = false
    this.monthlyResp = null
    this.invalidateShelf(false)
    this.shopNotice = null
    this.balanceVersion++
    this.staminaRead++
    this.staminaResp = null
    this.resourceResp = null
    this.buyingStamina = false
    this.cityResp = null
    this.invalidateArmy()
    this.stageResp = null
    this.stageRead++
    this.visitingEvent = null
    this.cancelSocialVisit()
    this.worldRead++
    this.socialRead++
    // 同一会话键可由不同账号复用，登录开始即作废旧回包并移除已绘制的历史。
    const hadChat = this.socialOwner !== null
    this.socialOwner = null
    this.chatRead++
    this.chatHistory.clear()
    this.chatPeerNames.clear()
    this.chatHistoryCap = CHAT_LOCAL_HISTORY_FALLBACK_MAX
    this.chatChannel = 'WORLD'
    this.chatPeerId = null
    this.chatPage = 0
    this.chatMore.clear()
    this.chatFirstRows = 0
    this.chatNotice = null
    this.chatSentSeq = 0
    this.resetMembership('squad')
    this.resetMembership('alliance')
    this.myFriends = []
    this.friendsLoaded = false
    this.myBlocked = []
    this.myBlockedNames = new Map()
    this.blocksLoaded = false
    this.joiningSquad = false
    this.applyingAlliances.clear()
    this.joinedAtSocialRead = null
    this.invalidateAllianceDiscovery()
    this.invalidateSquadDiscovery()
    this.unreadEvents = []
    if (hadChat) this.deliverChat()
    this.lastSocialSummary = null
    this.clearMemberSync()
    this.clearAttackNotice()
    this.techPageVersion++
    this.techPageOpen = false
    this.techReadVersion++
    this.techResp = null
    this.techNotice = null
    this.targets.techReset?.()
    // 池标识可能相同，限额、上次抽取与选择都属于原登录。
    this.gachaResp = null
    this.gachaLast = null
    this.gachaNotice = null
    this.gachaPoolId = null
    this.gachaBusy = false
    this.gachaNeedsPools = false
    this.targets.gachaReset?.()
    this.closeGachaProbability()
    this.closeGachaHistory()
    this.api.beginSession()
    this.invalidateNationReads()
    const loginSession = this.refillSession
    this.refillLoginPending = true
    this.refillIntent = null
    this.targets.autoRefill?.(null)
    this.repeatIntent = null
    this.targets.repeatMarch?.(null)
    this.marchIntent = null
    const hadCompose = this.composeTarget !== null || this.composeSubmitting
    this.composeSubmitting = false
    this.composeTarget = null
    this.composePicks = {}
    this.composeHeroes = []
    this.heroResp = null
    this.composeOpenVersion++
    this.composeRallyId = null
    this.composeRally = false
    this.composeScout = false
    this.composeRallyScope = 'SQUAD'
    this.rallyForm = null
    this.composeNotice = null
    if (hadCompose) this.deliverCompose()
    this.nickName = nickName
    const outcome = await this.session.login(deviceId, nickName, wxCode)
    if (loginSession !== this.refillSession) return false
    this.refillLoginPending = false
    if (outcome.kind !== 'ok') {
      this.say('session', outcome)
      if (outcome.kind === 'biz' && outcome.code === 15013) {
        // msg 带服务端给的下次可玩时刻；生产环境的 detail 会被剥离。
        this.targets.loginBlocked?.(outcome.msg)
      }
      return false
    }
    this.reportsReady = true
    this.equipOwner = outcome.data.playerId
    this.stageOwner = outcome.data.playerId
    this.questOwner = outcome.data.playerId
    this.powerOwner = outcome.data.playerId
    this.shopOwner = outcome.data.playerId
    this.rallyOwner = outcome.data.playerId
    this.socialOwner = outcome.data.playerId
    this.frameOwner = outcome.data.playerId
    this.track(TRACK_EVENTS.login, {
      playerId: outcome.data.playerId,
      mainLevel: trackParam(this.store.getState().cityLevel),
    })
    // 边界与阈值随登录一起下发（B25-S3）：previousLoginAt 是"自上次登录以来"的起点，
    // 而 profile.lastLoginAt 此刻已被推进成现在 —— 两者差一个"永远是 0 秒"的 bug
    const offlineConfig = outcome.data.offlineReport ?? null
    this.openBuildingHistory(outcome.data.playerId, offlineConfig?.previousLoginAt ?? outcome.data.serverNow)
    // 队列参数与离线汇总同源同刻：都在 init 这一次响应里，且都必须早于任何一次提示
    this.targets.hintTuning?.(outcome.data.toast ?? null)
    // 资源中文名同理：**在 init 这一次响应里一次给全**（服务端读 resource 表递过来），
    // 客户端只建一张运行时映射，不在代码里留一份表数据的副本。
    // 必须在任何面板读名字之前收下 —— 这一行就是那个「之前」。
    // ⚠️ **字段缺省时不清空**：那是滚动升级期间旧服务端的样子（它压根不知道有这个字段），
    // 而「服务端明确下发了一份空清单」才是「它说没有资源名」—— 两者语义不同，不能混。
    if (Array.isArray(outcome.data.resourceNames)) {
      applyResourceNames(outcome.data.resourceNames)
    }
    // 续训默认批数独立于资源名；滚动升级缺少资源名字段时也必须接收它，
    // 缺少批数字段则回到最小值，不能继承此前会话的默认设置。
    applyAutoTrainDefaultBatches(outcome.data.autoTrainDefaultBatches ?? 1)
    this.targets.questReady?.()
    await this.prefetch('city', 'army', 'hero', 'bag', 'resources', 'stage', 'stamina', 'social', 'power',
      'world', 'quest', 'reddot')
    // 首屏拉齐之后再弹「自上次登录以来」（B25-S3）：它要读城市/社交那两份已到的数据，
    // 早于首屏弹会少条目 —— 而少条目正是这个功能最容易骗人的地方
    if (loginSession !== this.refillSession) return false
    await this.deliverOfflineReport(loginSession, outcome.data.playerId, offlineConfig, outcome.data.serverNow)
    return loginSession === this.refillSession
  }

  /**
   * 「自上次登录以来」那一屏（B25-S3，裁决①(a)）。
   *
   * <p><b>它只做取数与投递</b>：判定（四条闸门）与条目组装全在 `game/offline/OfflineReport.ts`
   * 那份纯逻辑里，阈值来自服务端随登录下发的两个数（客户端一个都不填）。
   *
   * <p><b>战报是这一屏唯一的额外请求</b>，而且只在"过了时长门槛"时才发 ——
   * 几分钟内切号重连的人不该为一份不会弹的汇总多打一次接口。拉不到就不列那一条
   * （留痕但不上报错），因为把登录后的第一屏变成错误弹窗，比少说一场仗糟得多。
   */
  private async deliverOfflineReport(loginSession: number, playerId: string,
                                     boundary: OfflineReportView | null, serverNow: number): Promise<void> {
    if (boundary === null || boundary.previousLoginAt === null) {
      return   // 新号（或老服务端）：没有「上一次」可言，这一屏没有起点
    }
    // 本次 init 的时间是下次登录的起点。首屏预拉期间跨到点的明细归下一个窗口。
    const idleMinutes = Math.floor((serverNow - boundary.previousLoginAt) / 60_000)
    if (serverNow <= boundary.previousLoginAt || idleMinutes < boundary.minIdleMinutes) {
      return   // 离得太近：连战报都不拉，免得为一份不会弹的汇总多打一次接口
    }
    let reports: readonly BattleReportBrief[] = []
    const outcome = await this.api.battleReports()
    if (loginSession !== this.refillSession) return
    if (outcome.kind === 'ok') {
      reports = outcome.data.reports
    } else {
      console.warn('[offline] 战报拉不到，这一屏会少一条明细', outcome.kind)
    }
    const items = buildOfflineItems({
      offlineReport: boundary,
      serverNow,
      resources: this.cityResp?.resources ?? {},
      buildings: this.cityResp?.buildings ?? [],
      reports,
      events: this.unreadEvents,
    })
    const gate = offlineReportGate(boundary, items, serverNow, this.offlineShown.get(playerId) ?? null)
    if (!gate.show || gate.fingerprint === null) {
      console.log(`[offline] 这一屏不弹：${gate.reason ?? ''}`)
      return
    }
    this.offlineShown.set(playerId, gate.fingerprint)
    this.track(TRACK_EVENTS.offlineReport, { items: trackParam(items.length) })
    this.targets.offlineReport?.({ items })
  }

  /**
   * 点汇总里的一条：跳到那一页。
   *
   * <p>跳转由场景层执行（导航条在那边），这里只把意图转出去并记一次 ——
   * 看板据此能回答"哪一类汇总最常被点开"，那正是这个功能值不值得继续投的方向。
   */
  offlineReportJump(item: OfflineItem | string): void {
    const jump = typeof item === 'string' ? item : item.jump
    // 资源行也回城。只有唯一一笔建筑完成可定位，多座保留汇总入口。
    const source = typeof item !== 'string' && item.key === 'buildings' && item.sourceIds?.length === 1
      ? item.sourceIds[0] : undefined
    this.track(TRACK_EVENTS.offlineReportJump, { target: jump })
    this.targets.offlineJump?.(jump, source)
  }

  /**
   * 首屏预拉：**并发**取回这一批面板。
   *
   * <p><b>为什么与 {@link refresh} 分成两个方法</b>：首屏要这批全部到齐才算「可交互」，
   * 而串行时墙钟是它们之和 —— 实测（无头桌面）这一串占掉约 1.8 秒，把可交互时刻推到 3.9 秒，
   * 越过 `PERF_FIRST_SCREEN_MAX_MS` 的 3 秒线。那个参数自己的口径写的是「首屏**可交互**」
   * 而不是「首屏可见」（`why` 里那句「能看见但不能点的 3 秒，体感和白屏没有区别」），
   * 所以该被压的是这条串行链。面板之间没有先后依赖，各自写各自的 target，
   * 串行唯一的产出是一个没有任何调用方在读的顺序。
   *
   * <p>点完按钮之后的重拉仍走 {@link refresh} 的串行：那里一次只有两三个键，
   * 而且已有断言盯着它们的落地顺序（例如「先落社交再刷红点」），改它没有收益、只有回归面。
   *
   * <p>隔离性与串行一致：用 allSettled，一个面板失败不会把其它面板拖住。
   */
  private async prefetch(...keys: PanelKey[]): Promise<void> {
    await Promise.allSettled(keys.map(key => this.refreshOne(key)))
  }

  /** 逐个面板拉取。单个失败只让那个面板显示原因，不牵连其它面板。 */
  async refresh(...keys: PanelKey[]): Promise<void> {
    if ((keys.includes('stage') || keys.includes('stamina')) && !this.stageReady()) return
    const session = this.refillSession
    const worldRead = keys.includes('world') ? ++this.worldRead : null
    if (worldRead !== null) {
      // 回城和战损会改变可出征数量；地图入口不能继续拿上一次练兵时的快照编成。
      // 先失效旧快照，读取失败时仍由既有编成守卫阻止使用旧兵力；首屏并发预拉不走这里。
      this.invalidateArmy()
      if (!keys.includes('army')) {
        await this.refreshOne('army')
      }
    }
    for (const key of keys) {
      if (session !== this.refillSession) return
      if (key === 'world' && worldRead !== this.worldRead) continue
      await this.refreshOne(key)
    }
  }

  /** 战损和回城都会改变可用兵力。在展示结算、等待其他面板之前撤销旧选择和在途读。 */
  private invalidateArmy(): void {
    this.armyRead++
    this.armyResp = null
    this.stageChoice++
  }

  /** 面板、集结补读和出征查回共用同一份兵力，只允许最新请求更新或报错。 */
  private async refreshArmy(current: () => boolean, onFailure?: (result: NetOutcome<ArmyListResp>) => void): Promise<void> {
    const session = this.refillSession
    const read = ++this.armyRead
    const result = await this.api.armyList()
    if (read !== this.armyRead || session !== this.refillSession || !current()) return
    if (result.kind !== 'ok') {
      onFailure?.(result)
      return
    }
    this.armyResp = result.data
    this.targets.army?.(result.data, this.timeSync.offsetMs(), this.lastTrain)
  }

  private async refreshOne(key: PanelKey, current: () => boolean = () => true): Promise<void> {
    if (!current()) return
    const offsetMs = this.timeSync.offsetMs()
    switch (key) {
      case 'city': {
        if (this.refillLoginPending) return
        const session = this.refillSession
        const isCurrent = () => current() && session === this.refillSession
        const city = await this.api.cityList()
        if (!isCurrent()) return
        this.deliver('city', city, r => {
          this.cityResp = r
          this.trackBuildingFinishes(r.buildings, r.serverNow)
          this.targets.city?.(r, offsetMs)
        })
        if (this.targets.cityHarvestLearning !== undefined && isCurrent()) {
          const learning = await this.api.cityHarvestLearning()
          if (!isCurrent()) return
          this.deliver('city', learning, r => this.targets.cityHarvestLearning?.(r))
        }
        return
      }
      case 'army':
        return this.refreshArmy(current, failure => this.say('army', failure))
      case 'hero': {
        const owner = this.playerId
        const session = this.refillSession
        const read = ++this.heroRead
        const outcome = await this.api.heroList()
        if (read !== this.heroRead || !current() || owner !== this.playerId || session !== this.refillSession) return
        this.deliver('hero', outcome, r => {
          this.heroResp = r
          this.targets.hero?.(r)
          if (this.composeTarget !== null) this.deliverCompose()
        })
        return
      }
      case 'bag': {
        if (this.refillLoginPending) return
        const session = this.refillSession
        const version = ++this.bagReadVersion
        const outcome = await this.api.bagList()
        if (!current() || session !== this.refillSession || version !== this.bagReadVersion) return
        this.deliver('bag', outcome, r => {
          // 存一份给升级弹层用（V03-d）：它按 effectKind 筛候选，不额外发请求
          this.bagResp = r
          // 库存减少时同步收紧选择。之后补货也不自动恢复已失效的数量。
          if (this.expPick !== null) {
            const rows = expPickRows(r.items, this.expPick.picks)
            this.expPick.picks = Object.fromEntries(rows.map(row => [row.itemId, row.picked]))
            this.deliverExpPick()
          }
          if (this.awakenPick !== null) this.deliverAwakenPick()
          if (this.skillPick !== null) this.deliverSkillPick()
          this.targets.bag?.(r)
          if (this.gachaResp && !this.gachaBusy) this.deliverGacha()
        })
        return
      }
      case 'resources': {
        const version = ++this.balanceVersion
        const outcome = await this.api.resourceDetail()
        if (!current() || version !== this.balanceVersion) return
        this.deliver('resources', outcome, r => {
          // 存一份给抽卡面板比余额（按资源计价的池）：与 bagResp 同一条做法，不额外发请求
          this.resourceResp = r
          this.targets.resources?.(r)
          if (this.gachaResp && !this.gachaBusy) this.deliverGacha()
        })
        return
      }
      case 'stage': {
        const read = ++this.stageRead
        this.stageResp = null
        const outcome = await this.api.stageList()
        if (!current() || read !== this.stageRead) return
        // PLAYER_NOT_FOUND 的 detail 含内部玩家标识。只把服务端公开文案送到关卡摘要。
        if (outcome.kind === 'biz' && outcome.code === 2000) {
          this.say('stage', outcome, outcome.msg)
          return
        }
        this.deliver('stage', outcome, r => {
          this.stageResp = r
          this.targets.stage?.(r)
        })
        return
      }
      case 'stamina': {
        // /stage/list 只带 current，体力上限、恢复时间、下次买价要由 /stamina 刷新。
        const read = ++this.staminaRead
        const outcome = await this.api.staminaView()
        if (!current() || read !== this.staminaRead) return
        if (outcome.kind !== 'ok') {
          if (this.staminaResp === null) this.targets.staminaStatus?.('failed')
          else this.targets.stamina?.(this.staminaResp, this.goldBalance())
          this.say('stamina', outcome)
          return
        }
        this.showStamina(outcome.data)
        return
      }
      case 'social': {
        if (!this.socialReady()) return
        // 受击与已读都刷新同一份摘要。旧响应不得恢复已读事件或盖掉新提醒。
        const read = ++this.socialRead
        const callerCurrent = current
        current = () => read === this.socialRead && callerCurrent()
        const summary = await this.api.socialSummary(current)
        if (!current()) return
        if (summary.kind !== 'ok') {
          this.say('social', summary)
          return
        }
        // 成员同步、互助和列表都可能慢回，已入盟或入队的摘要一到就撤下旧入口。
        this.acceptSocialSummary(summary.data)
        if (this.joinedAtSocialRead !== null && read > this.joinedAtSocialRead) this.joinedAtSocialRead = null
        if (summary.data.alliance !== null) this.invalidateAllianceDiscovery()
        if (summary.data.squad !== null) this.invalidateSquadDiscovery()
        const degraded: string[] = []
        // 成员走 diff 通道（B10 验收 10）：首次 version=0 拿全量，之后带上服务端给的版本号
        // 只取变化的那几个。每次全量拉 150 人既是浪费，也让"谁刚刚变了"这件事看不出来。
        //
        // **没入盟时这一问根本不该发**：服务端会回 10010「联盟不存在或已解散」，那是
        // 「本来就没有」而不是「暂时拉不到」。当成可重试的降级，玩家每次刷新都会看到一句
        // 永远等不到结果的话，而这一次请求每次刷新也白发。摘要里的 alliance 为 null
        // 就是权威答案 —— 判定仍在服务端，客户端只是不再对一个已知为空的状态发起查询。
        const allianceId = summary.data.alliance?.id ?? null
        if (this.memberAllianceId !== allianceId) {
          this.clearMemberSync()
          this.memberAllianceId = allianceId
        }
        if (allianceId !== null) {
          const sync = await this.api.allianceSync({ version: this.memberVersion, wantMembers: true })
          if (!current()) return
          if (sync.kind === 'ok') {
            this.applyMemberDiff(sync.data)
          } else {
            degraded.push('成员列表暂时拉不到')
          }
        }
        // 互助列表与徽标由服务端同一次遍历给出，客户端只转手，不自己数
        const help = await this.api.socialHelpList()
        if (!current()) return
        if (help.kind === 'ok') {
          this.helpRequests = help.data.requests
        } else {
          this.helpRequests = []
          degraded.push('互助列表暂时拉不到')
        }
        // 面板照常落地：摘要本身是好的。让整块不显示等于把"网络抖了一下"
        // 升级成"我好像没进联盟"，而玩家会去做一件本来不必要的事（重新申请）
        // 同一份摘要也是聊天页签的未读账本（不另发一次请求）：两处读同一份数据，
        // 就不会出现"事件页签说 3 条、聊天徽标说 2 条"
        this.unreadEvents = summary.data.events
        // 两份发现型列表（可申请联盟 B26 S6 / 可加入小队 B26 S7）都**不在这里拉**：
        // 这一支是首屏预取批次的一员，而「没队又没盟」恰好是新号的默认状态 ——
        // 挂在这里等于给每一个新玩家的首屏多加两条他还没点开的请求（实测：那条预算门从 14 变 15）。
        // 只在玩家真进过社交页之后，才跟着社交页一起刷（与上面的权限门同一条纪律）。
        // 降职后的刷新必须先确认权限，再决定是否读取申请。首屏仍不额外预取。
        if (this.socialVisited) {
          await this.loadSocialDiscovery(current, true)
          if (!current()) return
        } else {
          this.deliverDiscovery(EMPTY_DISCOVERY, EMPTY_SQUAD_DISCOVERY)
          if (this.permissionsLoaded) {
            await this.loadSocialGates(current)
            if (!current()) return
          }
        }
        this.targets.social?.(summary.data, this.helpRequests, this.allianceMembers, offsetMs)
        this.deliverChat()
        if (degraded.length > 0) {
          this.targets.error?.('social', `${degraded.join('、')}，稍后会自动重试`)
        }
        return
      }
      case 'power': {
        if (!this.powerReady()) return
        const read = ++this.powerRead
        const rank = this.rankRead
        const result = await this.api.playerPower()
        if (read !== this.powerRead || !current() || !this.powerReady()) return
        this.deliver('power', result, r => this.targets.power?.(r))
        // 等明细时玩家已切签或翻页，那次操作自己供数，不能再抢一次刷新。
        if (rank === this.rankRead && read === this.powerRead) await this.loadRankIfBoard()
        return
      }
      case 'tech':
        await this.loadTech(undefined, false, current)
        return
      case 'equip':
        await this.loadEquip(current)
        return
      case 'quest':
        // 任务列表**按族下发**：服务端一次全发 76 行 ⇒ 响应体 28513B ⇒
        // 超了全局响应预算 PERF_PAYLOAD_MAX_BYTES（20480B；探针 verify-perf-runtime 实测 28162B，超 37%）。
        // 分成三族后每份都在预算内（任务 17 行 6273B、成就 9 行 3453B、首杀 50 行 18877B）。
        //
        // **启动时只拉「任务」族**（不是三族并行）：面板一打开就要有内容，
        // 而多发的那两个请求正是「一次启动只发 PANEL_PULLS 条请求」那道守卫不许的
        // （每多一个请求，玩家就多等一段白屏）⇒ 另两族等玩家切到那个页签再拉
        // （见 refreshQuestScope；面板在那一族没到货时写「读取中…」，不留上一页的行）。
        await this.refreshQuestScope('QUEST')
        return
      case 'reports': {
        if (!this.reportsReady) return
        // 战报与敌情同一次刷新一起拉（B26 S19）：它们是同一块面板的两个页签，
        // 分两次进就会让玩家切页签时看到「读取中」
        const epoch = ++this.reportListEpoch
        const [battles, scouts] = await Promise.all([this.api.battleReports(), this.api.scoutReports()])
        if (epoch !== this.reportListEpoch) return
        // 列表的到期时间与该快照的服务端时刻配对，避免平滑对时的偏差跨过整天边界。
        this.deliver('reports', battles, r => this.targets.reports?.(r, r.serverNow))
        this.deliver('reports', scouts, r => this.targets.scoutIntel?.(r, r.serverNow))
        return
      }
      case 'shop': {
        if (this.monthlyShop) {
          const epoch = this.shopEpoch
          const outcome = await this.api.monthlyCardStatus()
          if (!this.monthlyShop || epoch !== this.shopEpoch) return
          this.deliver('shop', outcome, r => { this.monthlyResp = r; this.deliverShop() })
        } else {
          if (!this.shopReady()) return
          // 同一币种重开也会并发读货架。新读取发出后，旧余额、限购和错误都不能再交付。
          const epoch = ++this.shopEpoch
          const outcome = await this.api.shopList(this.shopTab)
          if (!this.shopReady() || this.monthlyShop || epoch !== this.shopEpoch) return
          // 已撤销的行不能拿来表示加载失败。只让当前请求提示玩家重新读货架。
          if (outcome.kind !== 'ok') this.targets.shopReadFailed?.()
          this.deliver('shop', outcome, r => { this.shopResp = r; this.deliverShop() })
        }
        return
      }
      case 'gacha': {
        if (this.refillLoginPending) return
        const active = this.inventorySession()
        const read = ++this.gachaRead
        const outcome = await this.api.gachaPools()
        if (!active() || !current() || read !== this.gachaRead) return
        if (outcome.kind !== 'ok') {
          this.say('gacha', outcome, '卡池暂时无法刷新，请重新打开招募')
          if (this.gachaNeedsPools) this.deliverGacha()
          return
        }
        this.gachaResp = outcome.data
        // 刷新也可能移除选中池或改变默认池，抽取期间暂不重画也要撤销旧公示。
        if (this.disclosurePoolId !== null && this.disclosurePoolId !== this.selectedGachaPool()) {
          this.closeGachaProbability()
        }
        this.gachaNeedsPools = false
        if (!this.gachaBusy) this.deliverGacha()
        return
      }
      case 'rallies':
        return this.refreshRallies(current)
      case 'battlePass': {
        if (this.refillLoginPending) return
        const session = this.refillSession
        const version = ++this.battlePassReadVersion
        const outcome = await this.api.battlePassStatus()
        if (!current() || session !== this.refillSession || version !== this.battlePassReadVersion) return
        this.deliver('battlePass', outcome, r => {
          this.battlePassResp = r
          this.deliverBattlePass()
        })
        return
      }
      case 'levelReward': {
        // 打开时才拉（不进首屏批次）：40 行是面板自己的数据，玩家没点开就等于白发一次请求。
        // 每次打开都重拉 —— 「刚升的那两级能不能领」必须以服务端为准，缓存会让它迟到。
        const session = this.refillSession
        const version = ++this.levelRewardReadVersion
        const result = await this.api.levelRewardList()
        if (!current() || session !== this.refillSession || version !== this.levelRewardReadVersion) return
        this.deliver('levelReward', result, r => {
          this.levelRewardResp = r
          this.deliverLevelReward()
        })
        return
      }
      case 'avatarFrames': {
        if (!this.framesReady()) return
        // 佩戴回执也带完整快照。重进页等它落定再读，多次重进只保留最后一次。
        const read = ++this.frameRead
        if (this.frameWrite !== null) await this.frameWrite
        if (read !== this.frameRead || !this.framesReady()) return
        const result = await this.api.playerFrames()
        if (read !== this.frameRead || !this.framesReady()) return
        this.deliver('avatarFrames', result, r => {
          if (this.frameNotice !== null && this.frameNotice !== wearResultText(r.frames)) this.frameNotice = null
          this.frameResp = r
          this.deliverAvatarFrames()
        })
        return
      }
      case 'mail': {
        const session = this.refillSession
        const version = ++this.mailReadVersion
        const result = await this.api.mailList()
        if (session !== this.refillSession || version !== this.mailReadVersion) return
        this.deliver('mail', result, r => this.targets.mail?.(r, this.timeSync.serverNow()))
        return
      }
      case 'activity': {
        const owner = this.questOwner
        if (owner === null || owner !== this.playerId) return
        const session = this.refillSession
        const version = ++this.activityReadVersion
        const result = await this.api.activityList()
        if (!current() || session !== this.refillSession || owner !== this.playerId
            || version !== this.activityReadVersion) return
        // 剩余时间用响应自带的 serverNow 和窗口结束时刻相减（铁律 5）。
        this.deliver('activity', result, r => this.targets.activity?.(r, r.serverNow))
        return
      }
      case 'guide':
        // 引导只在登录后拉一次（它是"新号前 5 分钟"的东西，不该每次切面板都发一遍请求）
        this.deliver('guide', await this.api.guideScript(), r => this.targets.guide?.(r))
        return
      case 'reddot': {
        const session = this.refillSession
        const version = ++this.reddotReadVersion
        const result = await this.api.socialReddot(() => current() && version === this.reddotReadVersion)
        if (!current() || session !== this.refillSession || version !== this.reddotReadVersion) return
        this.deliver('reddot', result, r => {
          this.reddot.applyServer(r.nodes)
          this.targets.reddot?.(this.reddot)
        })
        return
      }
      case 'world':
        await this.loadWorld(current)
    }
  }

  /**
   * 未入盟与退盟走同一条：成员清空、游标归零。
   *
   * <p>游标必须一起清：留着上一个联盟的版本号，入新盟后的第一次 diff 会拿着
   * 一个对端从没发过的游标去要增量，表现是成员列表缺一截而请求全都成功。
   */
  private clearMemberSync(): void {
    this.memberVersion = 0
    this.memberAllianceId = null
    this.allianceMembers = []
  }

  /**
   * 合并一次成员 diff。
   *
   * <p>游标只能用服务端返回的 `version`，不能本地 +1：成员变动与踢人是并发发生的，
   * 版本号是服务端那份账的游标。自己加一个数就会与对端错位，表现是
   * "某人早就退盟了却一直挂在列表里"或"新成员永远进不来"，而两边都有日志、都没报错。
   */
  private applyMemberDiff(resp: AllianceSyncResp): void {
    // 旧档或历史淘汰后，服务端用当前全员回退；快照外的旧成员也要一并清除。
    if (!resp.unchanged && resp.changedMembers.length === resp.memberCount) {
      this.allianceMembers = resp.changedMembers.slice()
    } else if (resp.changedMembers.length > 0 || resp.removedMemberIds.length > 0) {
      const byId = new Map(this.allianceMembers.map(m => [m.id, m]))
      for (const id of resp.removedMemberIds) {
        byId.delete(id)
      }
      const positions = resp.changedMemberPositions
      if (positions?.length === resp.changedMembers.length) {
        // 先摘下全部变更行，再按服务端给出的最终位置从前往后插入。重入者也会移到新位置。
        for (const member of resp.changedMembers) byId.delete(member.id)
        const members = Array.from(byId.values())
        resp.changedMembers.forEach((member, index) => members.splice(positions[index] ?? members.length, 0, member))
        this.allianceMembers = members
      } else {
        // 兼容旧服未携带位置的响应。
        for (const member of resp.changedMembers) byId.set(member.id, member)
        this.allianceMembers = Array.from(byId.values())
      }
    }
    this.memberVersion = resp.version
  }

  // ---------- 城建 ----------

  /**
   * 升级。生成物把 `gridX` / `gridY`（原地升级时为空）声明成**必填但可空**，
   * 所以这里必须写 null —— 这不是样板，而是「漏参数会在编译期报错」这条契约的正常样子。
   */
  upgradeBuilding(configId: string, gridX: number | null = null,
                  gridY: number | null = null): Promise<void> {
    const params = gridX === null || gridY === null
      ? { buildingId: configId }
      : { buildingId: configId, gridX: String(gridX), gridY: String(gridY) }
    this.track(TRACK_EVENTS.buildingUpgradeStart, params)
    return this.write('city', this.api.cityUpgrade({ configId, gridX, gridY }),
      ['city', 'power', 'reddot'])
  }

  /** `itemId: null` = 用金币加速而不是用加速道具。 */
  speedUpBuilding(buildingId: string, source: SpeedUpSource): Promise<void> {
    this.track(TRACK_EVENTS.speedupUsed, { target: buildingId, source })
    return this.write('city', this.api.citySpeedUp({ buildingId, source, itemId: null }),
      ['city', 'reddot'])
  }

  /** 训练加速必须由玩家选择一张训练令，秒数由服务端道具配置裁定。 */
  speedUpTraining(unitId: string): Promise<void> {
    if (this.armyResp === null) {
      this.rejectNeeds('army', '军队清单还没读到，稍后再试')
      return Promise.resolve()
    }
    const unit = this.armyResp.units.find(row => row.unitId === unitId)
    if (unit === undefined || unit.training <= 0) {
      this.rejectNeeds('army', '这一队没有在训练，用不了加速')
      return Promise.resolve()
    }
    if (this.bagResp === null) {
      this.rejectNeeds('army', '道具清单还没读到，稍后再试')
      return Promise.resolve()
    }
    const options = buildTrainSpeedupChoices(this.bagResp)
    if (options.length === 0) {
      this.rejectNeeds('army', '手里没有训练令（建造令与研究令用不到训练上）')
      return Promise.resolve()
    }
    if (this.targets.treatSpeedupChoice === undefined) {
      this.rejectNeeds('army', pickUnavailable('加速道具'))
      return Promise.resolve()
    }
    const current = this.inventorySession()
    this.targets.treatSpeedupChoice(options, picked => {
      if (!current()) return
      this.track(TRACK_EVENTS.speedupUsed, { target: unitId, source: 'TRAIN', itemId: picked.itemId })
      void this.write('army', this.api.armySpeedUp({ unitId, seconds: null, itemId: picked.itemId }),
        ['army', 'bag', 'reddot'], undefined, this.inventorySession())
    })
    return Promise.resolve()
  }

  /**
   * 军队：取消正在训练的那一批（B05），按规格返还一部分资源。
   *
   * <p>刷新里带 resources：退的资源要让玩家立刻看见（与城建那边的取消同一条口径）。
   */
  cancelTraining(unitId: string): Promise<void> {
    this.track(TRACK_EVENTS.armyTrain, { unitId, action: 'cancel' })
    return this.write('army', this.api.armyCancel({ unitId, seconds: null, itemId: null }),
      ['army', 'resources', 'reddot'])
  }

  /**
   * 收取治好的伤兵（`/army/collectTreated`）。
   *
   * <p>请求体只有 `requestId`（`TreatReq`）—— 治疗是**全局一批**，不按兵种，所以这里没有 unitId。
   * 军队四格里它是唯一一只"纯接线"的：另外三只各有前置（训练两只要上阵武将，加速治疗要道具选择器）。
   */
  collectTreated(): Promise<void> {
    this.track(TRACK_EVENTS.armyTreat, { action: 'collect' })
    return this.write('army', this.api.armyCollectTreated({}), ['army', 'reddot'])
  }

  /**
   * 军队：加速正在治疗的那一批（V12，`/army/treatSpeedUp`）。
   *
   * <p><b>请求体只有 `{requestId, itemId}`</b>（`ArmyTreatSpeedUpReq`）—— 治疗是**全局一批**，
   * 没有 unitId / targetId。`itemId` 必须是 `REDUCE_TRAIN_SECONDS` 那一类（治疗与训练共用，
   * 服务端原话："两者的语义完全相同"），候选取 `buildTrainSpeedupChoices`。
   *
   * <p><b>一次只吃一张</b>（服务端扣 1 个并把它减掉的秒数回在回执里），与研究的 `count` 不同 ——
   * 所以这里没有档位可挑，选择器只回答"用哪一种训练令"。
   */
  armyTreatSpeedUp(itemId: string): Promise<void> {
    this.track(TRACK_EVENTS.speedupUsed, { target: 'hospital', source: 'TREAT' })
    return this.write('army', this.api.armyTreatSpeedUp({ itemId }), ['army', 'bag', 'reddot'], undefined, this.inventorySession())
  }

  /**
   * 玩家点了「加速治疗」：先问用哪一张训练令，手里一张都没有就明说。
   *
   * <p>与 `requestResearchSpeedUp` 同一条纪律：**不给一颗点开只会失败的键** ——
   * "没在治疗"与"没有可用道具"都在这里拦下来并给人话，而不是让玩家按下去收一个错误码。
   * 判"在不在治疗"读的是服务端下发的 `hospital.treating`，客户端不自己算倒计时。
   */
  requestTreatSpeedUp(): void {
    const hospital = this.armyResp?.hospital
    if (hospital === null || hospital === undefined || hospital.treating !== true) {
      this.rejectNeeds('army', '现在没有在治疗的伤兵，用不了加速')
      return
    }
    if (this.bagResp === null) {
      // "还没读到"与"手里没有"是两句话（与研究加速同一条口径）
      this.rejectNeeds('army', '道具清单还没读到，稍后再试')
      return
    }
    const options = buildTrainSpeedupChoices(this.bagResp)
    if (options.length === 0) {
      this.rejectNeeds('army', '手里没有训练令（建造令与研究令用不到治疗上）')
      return
    }
    if (this.targets.treatSpeedupChoice === undefined) {
      this.rejectNeeds('army', pickUnavailable('加速道具'))
      return
    }
    const current = this.inventorySession()
    this.targets.treatSpeedupChoice(options, (picked) => {
      if (!current()) return
      void this.armyTreatSpeedUp(picked.itemId)
    })
  }

  /**
   * 批量开箱（B04 验收 3）。`count` 是持有数量，这里按**协议天花板 100** 夹一次；
   * 逐箱的实际上限（`chest.maxBatchCount`）由服务端再取小 —— 客户端不查表（铁律 2）。
   */
  openChestBatch(itemId: string, count: number): Promise<void> {
    const capped = Math.max(1, Math.min(100, Math.floor(count)))
    this.track(TRACK_EVENTS.itemUse, { itemId, batch: trackParam(capped) })
    return this.write('bag', this.api.itemOpenBatch({ itemId, count: capped }),
      ['bag', 'reddot'], undefined, this.inventorySession())
  }

  /** 主城和关卡共用读数，购买前校验与弹层看到的价格、体力一致。 */
  async openStaminaDetail(): Promise<void> {
    if (!this.stageReady()) return
    this.track(TRACK_EVENTS.staminaView)
    const session = this.refillSession
    if (this.goldBalance() === null) await this.refresh('resources')
    if (session !== this.refillSession) return
    const read = ++this.staminaRead
    const outcome = await this.api.staminaView()
    if (read !== this.staminaRead) return
    if (outcome.kind !== 'ok') {
      if (this.staminaResp === null) this.targets.staminaStatus?.('failed')
      this.say('city', outcome)
      return
    }
    this.showStamina(outcome.data)
    this.targets.staminaDetail?.(this.staminaDetailView(outcome.data))
  }

  private staminaDetailView(resp: StaminaResp): StaminaDetailView {
    const gold = this.goldBalance()
    if (gold !== null) return buildStaminaDetail(resp, gold)
    return { ...buildStaminaDetail(resp, 0), buyEnabled: false, noteText: '金币余额暂未读到' }
  }

  private showStamina(resp: StaminaResp): void {
    this.staminaResp = resp
    this.targets.stamina?.(resp, this.goldBalance())
  }

  /** 先撤掉结算前的读数，立即关窗也不能把旧体力或金币当成新余额。 */
  private invalidateBalances(): void {
    this.balanceVersion++
    this.staminaRead++
    this.resourceResp = null
    this.staminaResp = null
    this.targets.staminaStatus?.('refreshing')
  }

  /** 登录成功先记本机观察起点。即使这次首屏失败，下次也有机会补回最近一次完成。 */
  private openBuildingHistory(playerId: string, since: number): void {
    if (this.tracker === null || !Number.isSafeInteger(since) || this.buildingHistories.has(playerId)) return
    const key = BUILDING_HISTORY_PREFIX + playerId
    try {
      const raw = this.buildingHistoryStorage?.getItem(key)
      if (raw) {
        const saved = JSON.parse(raw)
        if (Number.isSafeInteger(saved?.since) && saved.since > 0 && saved.since <= since
          && Array.isArray(saved.reported) && saved.reported.every((id: unknown) => typeof id === 'string')) {
          this.buildingHistories.set(playerId, { since: saved.since, reported: new Set(saved.reported) })
          return
        }
      }
    } catch {
      // 受限存储和损坏数据不能阻塞进入内城。
    }
    const history = { since, reported: new Set<string>() }
    this.buildingHistories.set(playerId, history)
    this.saveBuildingHistory(playerId, history)
  }

  private saveBuildingHistory(playerId: string, history: BuildingFinishHistory): void {
    try {
      this.buildingHistoryStorage?.setItem(BUILDING_HISTORY_PREFIX + playerId,
        // Creator 3.8.7 的 Web 构建把 Set 展开编译为 [].concat(set)，写成 [{}] 会让重登丢失去重记录。
        JSON.stringify({ since: history.since, reported: Array.from(history.reported) }))
    } catch {
      // 存储不可用时仍按当前运行期内的事实去重。
    }
  }

  /** 列表只认实际完成时刻。旧版明确收割的清单也能证明完成，预计结束时间不能。 */
  private trackBuildingFinishes(buildings: readonly BuildingView[], serverNow: number, collected = false): void {
    const playerId = this.playerId
    if (playerId === null || this.refillLoginPending || !Number.isSafeInteger(serverNow)) return
    const history = this.buildingHistories.get(playerId)
    if (history === undefined) return
    const before = history.reported.size
    for (const { id, configId, level, lastFinishedAt } of buildings) {
      if (!id || !configId || !Number.isSafeInteger(level) || level <= 0) continue
      if (lastFinishedAt == null) {
        if (!collected) continue
      } else if (!Number.isSafeInteger(lastFinishedAt) || lastFinishedAt <= history.since || lastFinishedAt > serverNow) {
        continue
      }
      // 对齐服务端 building:<实例>:<等级>，保留低等级晚于高等级到达的情况。
      const fact = id + ':' + level
      if (history.reported.has(fact)) continue
      history.reported.add(fact)
      // 与开始升级按配置归组。上次登录只限定观察范围，无法还原离线秒数。
      this.track(TRACK_EVENTS.buildingUpgradeFinish, {
        buildingId: configId, level: trackParam(level), offlineSec: trackParam(null),
      })
    }
    if (history.reported.size !== before) this.saveBuildingHistory(playerId, history)
  }

  collect(buildingId: string | null): Promise<void> {
    if (this.refillLoginPending) return Promise.resolve()
    this.track(TRACK_EVENTS.gatherCollect, { buildingId: trackParam(buildingId), all: trackParam(buildingId === null) })
    const session = this.refillSession
    return this.write('city', this.api.cityCollect({ buildingId }),
      ['city', 'resources', 'reddot'], r => {
        this.trackBuildingFinishes(r.collected, r.serverNow, true)
        this.targets.cityCollect?.(r)
        const message = collectMessage(r)
        if (message !== null) this.targets.hint?.(message.text)
      }, () => session === this.refillSession && !this.refillLoginPending)
  }

  /**
   * 离开世界地图时的收尾（`GameApi.leaveWorld`：解绑 world requester + 清 `worldReady`）。
   *
   * <p>由 `GameBootstrap` 在"从 world 切到别的面板"时调用（2026-09-22 之前这个方法**一处调用都没有**）。
   * **不是玩家可见功能**：它的作用是"绑了要解"——别把世界那套 requester 一直挂在适配层上，
   * 并让下次进场重新初始化世界。放在编排层而不是视图里，是因为它改的是会话级状态。
   */
  leaveWorld(): void {
    this.worldRead++
    this.cancelSocialVisit()
    // 埋点是门禁要求的（`check-track-coverage`：每个面板动作都要有上报点），
    // 也确实有读法：它是"世界地图这一屏的会话有多长"的唯一信号（与 march_send 分开，别让它冲淡出征率）
    this.track(TRACK_EVENTS.worldLeave)
    this.api.leaveWorld()
  }

  /**
   * 取消一格正在升级或已暂停的建造，与服务端 `BuildingInstance.isUpgrading` 口径一致。
   * 列表还没到手时不能放行，避免把一次读侧故障变成一次注定失败的写请求。
   */
  cancelBuild(buildingId: string): Promise<void> {
    const row = this.cityResp?.buildings.find((b) => b.id === buildingId)
    if (row === undefined) {
      this.rejectNeeds('city', '这一格的状态还没读到，稍后再试')
      return Promise.resolve()
    }
    if (row.status !== 'UPGRADING' && row.status !== 'PAUSED') {
      this.rejectNeeds('city', '这一格现在没有在建，不用取消')
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.buildingCancel, { buildingId })
    return this.write('city', this.api.cityCancel({ buildingId }),
      ['city', 'resources', 'reddot'], r => this.targets.cityCancelled?.(r))
  }

  // ---------- 武将养成（V03 前置：把已有的养成能力接到玩家手上） ----------

  /**
   * 暂停一栋正在升级的建筑（B03 §2："队列中可暂停 / 取消"，收口清单 #324）。
   *
   * <p>与升级/收割同一套路：**只发请求、按服务端回执刷新**，客户端不自己改本地那一行 ——
   * 暂停要冻的是服务端的剩余时间，本地改状态只会让两边不一致（面板显示的"已暂停"必须来自服务端）。
   */
  pauseBuilding(buildingId: string): Promise<void> {
    this.track(TRACK_EVENTS.buildingUpgradeStart, { target: buildingId, action: 'pause' })
    return this.write('city', this.api.cityPause({ buildingId }), ['city', 'reddot'])
  }

  /** 恢复一栋已暂停的建筑：服务端会把暂停的那段时间还给这栋楼。 */
  resumeBuilding(buildingId: string): Promise<void> {
    this.track(TRACK_EVENTS.buildingUpgradeStart, { target: buildingId, action: 'resume' })
    return this.write('city', this.api.cityResume({ buildingId }), ['city', 'reddot'])
  }

  /**
   * 取消升级，按 B03 §2 返还 60% 资源（这一半规格原先也只有服务端）。
   *
   * <p>刷新里**必须带 resources**：取消会真的把资源退回来，不刷资源玩家会以为白扣了。
   * 与暂停一样，客户端不自己算返还额 —— 退多少由服务端算好，界面照着刷新即可。
   */
  cancelBuilding(buildingId: string): Promise<void> {
    this.track(TRACK_EVENTS.buildingUpgradeStart, { target: buildingId, action: 'cancel' })
    return this.write('city', this.api.cityCancel({ buildingId }), ['city', 'resources', 'reddot'])
  }

  // ---------- 武将养成（V03 前置：把已有的养成能力接到玩家手上） ----------
  /**
   * 武将升星。**只带 heroId** —— 六条养成接口里只有升星与碎片合成不需要先选道具/技能槽，
   * 所以这两个能从武将行直接点出去；升级（要喂经验道具）、觉醒与技能（要选道具）、装备（要选装备）
   * 各自的"选择输入"是独立的一格（现在点它们仍只打日志，见 `GameBootstrap` 的派发）。
   *
   * 刷新 `hero` 与 `bag`：升星吃的是碎片（在背包里），不刷背包玩家会看到碎片没扣。
   */
  heroStarUp(heroId: string): Promise<void> {
    this.track(TRACK_EVENTS.heroStarUp, { heroId: trackParam(heroId) })
    return this.write('hero', this.api.heroStarUp({ heroId }), ['hero', 'bag'], undefined, this.inventorySession())
  }

  // ---------- 军队 ----------

  requestAutoRefill(): void {
    if (this.refillLoginPending) {
      this.receipt('登录仍在进行，请稍候再开启补兵')
      return
    }
    if (this.refillIntent?.view.submitting) return
    const owner = this.playerId
    if (owner !== null && this.refillInFlightOwners.has(owner)) {
      this.receipt('上次补兵请求仍在处理中，请稍候再确认')
      return
    }
    const prepared = prepareAutoRefill(
      owner !== null && this.lastTrainOwner === owner ? this.lastTrain : null,
      owner !== null && this.lastMarchOwner === owner ? this.lastMarch : null,
      this.armyResp,
    )
    if (prepared.kind === 'blocked' || owner === null) {
      this.receipt(prepared.kind === 'blocked' ? prepared.reason : '请先登录，再开启补兵')
      return
    }
    this.refillIntent = { owner, session: this.refillSession,
      request: prepared.request, view: prepared.view }
    this.targets.autoRefill?.(prepared.view)
  }

  cancelAutoRefill(): void {
    if (this.refillIntent?.view.submitting) return
    this.refillIntent = null
    this.targets.autoRefill?.(null)
  }

  async confirmAutoRefill(): Promise<void> {
    const intent = this.refillIntent
    if (intent === null || intent.view.submitting || intent.owner !== this.playerId
      || intent.session !== this.refillSession || this.refillLoginPending
      || this.refillInFlightOwners.has(intent.owner)) return
    this.refillInFlightOwners.add(intent.owner)
    try {
      intent.view = { ...intent.view, submitting: true, notice: null }
      this.targets.autoRefill?.(intent.view)
      this.track(TRACK_EVENTS.autoTrain, { on: trackParam(true) })
      const outcome = await this.api.armyAutoTrain(intent.request)
      // A login or a newer dialog invalidates this response before any view or refresh is touched.
      if (this.refillIntent !== intent || intent.owner !== this.playerId
        || intent.session !== this.refillSession) return
      if (outcome.kind === 'ok' && outcome.data.autoTrain.enabled) {
        this.refillIntent = null
        this.targets.autoRefill?.(null)
        this.receipt(`${intent.view.unitName}目标补兵已开启`)
        await this.refresh('army')
        return
      }
      const stopped = outcome.kind === 'ok' ? outcome.data.autoTrain.stopReason : null
      const notice = outcome.kind !== 'ok' ? AppRoot.reason(outcome)
        : stopped === 'RESOURCE_NOT_ENOUGH' ? '资源不足，补兵已停止；补足资源后可重新确认'
        : stopped !== null && !/^[A-Z_0-9]+$/.test(stopped) ? stopped
        : '补兵当前未开启，请查看军队状态后重新确认'
      intent.view = { ...intent.view, submitting: false, notice }
      this.targets.autoRefill?.(intent.view)
      if (outcome.kind === 'ok') await this.refresh('army')
    } finally {
      this.refillInFlightOwners.delete(intent.owner)
    }
  }

  train(unitId: string, count: number): Promise<void> {
    const owner = this.playerId
    const session = this.refillSession
    this.track(TRACK_EVENTS.armyTrain, { unitId, count: trackParam(count) })
    return this.write('army', this.api.armyTrain({ unitId, count }), ['army'], () => {
      // 只记**成功**的那一批：被拒的训练（兵营没到级、队列满）不该成为"要续的那一批"，
      // 否则玩家之后开的自动续训会一直盯着一支永远排不出来的兵种
      if (session === this.refillSession && owner === this.playerId) {
        this.lastTrain = rememberTrain(unitId, count)
        this.lastTrainOwner = owner
      }
    }, () => session === this.refillSession && owner === this.playerId)
  }

  /**
   * 打开某一行的「队列」菜单（B26 S15）。
   *
   * <p>没有可做的动作时回一句人话，**不画一颗空菜单**：点了什么都不发生的键，
   * 在玩家眼里就是"这功能坏了"（与 `useItem` 那条"没有可用目标就明说"同一口径）。
   */
  openArmyQueue(unitId: string): void {
    if (this.armyResp === null) {
      this.rejectNeeds('army', '军队数据还没到，稍后再试')
      return
    }
    const options = buildArmyQueueChoices(this.armyResp, unitId)
    if (options.length === 0) {
      this.rejectNeeds('army', '这一口没有在训练的队伍')
      return
    }
    if (this.targets.armyQueueChoice === undefined) {
      this.rejectNeeds('army', pickUnavailable('取消哪一口训练'))
      return
    }
    this.targets.armyQueueChoice(options, (id) => {
      if (id === 'CANCEL_TRAIN') {
        void this.cancelTrain(unitId)
      }
    })
  }

  /** 取消某一口的训练。退多少由服务端按比例算（配置来的），客户端不参与计算也不猜。 */
  cancelTrain(unitId: string): Promise<void> {
    this.track(TRACK_EVENTS.armyTrainCancel, { unitId })
    return this.write('army', this.api.armyCancel({ unitId, seconds: null, itemId: null }),
      ['army', 'resources'])
  }

  /**
   * 开关自动续训 / 自动补兵（B25-S2d）。
   *
   * <p><b>续的是哪一批</b>由 {@link lastTrain} 决定 —— 服务端保存的是一份策略，
   * 而"哪一批值得重复"只有玩家的上一手操作知道（裁决③(a) 把策略放服务端，
   * 裁决②(a) 把"上一次"放客户端）。没训过就没有可续的那一批：明确说清，不发一个必然被拒的请求。
   *
   * <p>关掉只发 `enabled:false`（契约明写不必再报一遍目标）—— 也因此关得掉这件事不依赖任何本地记忆。
   */
  toggleAutoTrain(): Promise<void> {
    const policy = this.armyResp?.autoTrain ?? null
    if (policy === null) {
      this.rejectNeeds('army', '军队数据还没到，稍后再试')
      return Promise.resolve()
    }
    if (!policy.enabled) {
      const blocked = autoTrainBlockedReason(this.lastTrain)
      if (blocked !== null) {
        this.rejectNeeds('army', blocked)
        return Promise.resolve()
      }
    }
    this.track(TRACK_EVENTS.autoTrain, { on: trackParam(!policy.enabled) })
    return this.write('army', this.api.armyAutoTrain(autoTrainRequest(policy, this.lastTrain)), ['army'])
  }

  /** 治哪些伤兵由服务端裁定（面板只给一个「治疗伤兵」按钮），所以这里不挑。 */
  treatWounded(): Promise<void> {
    this.track(TRACK_EVENTS.armyTreat)
    return this.write('army', this.api.armyTreat({}), ['army'])
  }

  // ---------- 背包 ----------

  /** 回调可能被选择器持有到下次登录。原会话在退避、回执与补拉三个阶段都必须仍有效。 */
  private inventorySession(): () => boolean {
    const session = this.refillSession
    return () => session === this.refillSession && !this.refillLoginPending
  }

  /**
   * 使用道具。建造与训练加速先由玩家选目标。研究加速按服务端 effectKind
   * 识别，使用单例研究队列并发送空 targetId，兼容旧调用者留下的目标参数。
   *
   * <p>宝箱类走另一条路：服务端对宝箱的 `/item/use` **直接拒绝**并写明"请走 /item/openBatch"
   * （它的产出可能是道具或武将碎片，不是资源），所以这一按过去只会拿到一句报错。
   */
  useItem(itemId: string, needsTarget: boolean,
          targetId: string | null = null): Promise<void> {
    const held = this.bagResp?.items.find((it) => it.itemId === itemId)
    if (held !== undefined && held.type === 'CHEST') {
      this.track(TRACK_EVENTS.itemUse, { itemId, blocked: 'chest_picker' })
      // 上限随背包行下发（`BagItem.batchCap`）：0 = 这一种不支持批量。
      const batchCap = held.batchCap > 0 ? held.batchCap : CHEST_OPEN_CEILING_FALLBACK
      const options = buildChestOpenChoices(held.count, batchCap)
      if (options.length === 0) {
        this.rejectNeeds('bag', '手里这一种宝箱已经没有了')
        return Promise.resolve()
      }
      if (this.targets.chestOpenChoice === undefined) {
        this.rejectNeeds('bag', pickUnavailable('开几个'))
        return Promise.resolve()
      }
      const current = this.inventorySession()
      this.targets.chestOpenChoice(options, (picked) => {
        if (!current()) return
        void this.openChest(itemId, picked === 'all'
          ? Math.min(held.count, batchCap) : Number(picked))
      })
      return Promise.resolve()
    }
    // 研究一次一队列，按当前背包效果兼容旧调用者的目标参数。
    const researchSpeedup = held?.effectKind === 'REDUCE_RESEARCH_SECONDS'
    if (needsTarget && !researchSpeedup && targetId === null) {
      this.track(TRACK_EVENTS.itemUse, { itemId, blocked: 'picker' })
      const options = buildSpeedupChoices(this.cityResp, this.armyResp)
      if (options.length === 0) {
        this.rejectNeeds('bag', '当前没有正在升级或训练的队列，加速道具没有可用目标')
        return Promise.resolve()
      }
      if (this.targets.speedupTargetChoice === undefined) {
        this.rejectNeeds('bag', pickUnavailable('加速的队列'))
        return Promise.resolve()
      }
      const current = this.inventorySession()
      this.targets.speedupTargetChoice(options, (picked) => {
        if (!current()) return
        void this.useItem(itemId, false, picked)
      })
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.itemUse, { itemId, blocked: 'false' })
    const refresh: PanelKey[] = ['bag', 'city', 'army', 'resources', 'reddot']
    if (researchSpeedup) refresh.push('tech')
    return this.write('bag', this.api.itemUse({ itemId, count: 1,
      targetId: researchSpeedup ? null : targetId }), refresh, undefined, this.inventorySession())
  }

  /**
   * 开 N 个宝箱。随机、逐箱上限、溢出转邮件全在服务端（B04 禁止项：不得在客户端本地开箱），
   * 本层只发一次请求、把回执交给面板，并重拉那四本账（背包 / 资源 / 武将碎片 / 红点）。
   *
   * <p>**不重拉邮件**：邮件本来就不在首屏预拉里（点开那一格才拉），溢出那件事由红点那条通路
   * 告诉玩家就够了 —— 为一件玩家可能根本不看的事多塞一次首屏预算外的请求，是本仓库反复避的那种浪费。
   */
  openChest(itemId: string, count: number): Promise<void> {
    this.track(TRACK_EVENTS.chestOpen, { itemId, count: trackParam(count) })
    return this.write('bag', this.api.itemOpenBatch({ itemId, count }),
      ['bag', 'resources', 'hero', 'reddot'],
      (resp) => this.targets.chestOpened?.(resp), this.inventorySession())
  }

  // ---------- 关卡 ----------

  private stageReady(): boolean {
    return this.stageOwner !== null && this.stageOwner === this.playerId
  }

  /** 选择器与请求共用同一份合规兵力。关卡、阵容或军队更新后必须重新确认。 */
  challenge(stageId: string): void {
    if (!this.stageReady()) return
    const picker = ++this.stageChoice
    const { stageResp, heroResp, armyResp } = this
    const restriction = stageResp?.stages?.find(entry => entry.stageId === stageId)?.unitRestriction
    const options = buildLineupChoices(heroResp, armyResp, restriction)
    if (options.length === 0) {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'lineup_empty' })
      this.rejectNeeds('stage', '没有已编成的阵容，请先在武将面板设置主将')
      return
    }
    if (restriction === undefined) {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'stage_unavailable' })
      this.rejectNeeds('stage', '关卡信息尚未就绪，请刷新关卡列表后重试')
      return
    }
    if (armyResp === null) {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'army_unavailable' })
      this.rejectNeeds('stage', '军队信息尚未就绪，请稍后再试')
      return
    }
    const withTroops = options.filter((option) => option.units.length > 0)
    if (withTroops.length === 0) {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'troops_empty' })
      const limit = restrictionText(restriction)
      this.rejectNeeds('stage', limit === null ? '没有可出战兵力，请先训练士兵'
        : '本关' + limit + '，没有符合条件的兵力')
      return
    }
    if (this.targets.lineupChoice === undefined) {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'lineup_picker' })
      this.rejectNeeds('stage', pickUnavailable('出战阵容'))
      return
    }
    this.track(TRACK_EVENTS.battleStart, { battleType: 'stage', stageId, blocked: 'lineup_picker' })
    this.targets.lineupChoice(withTroops, (choice) => {
      if (picker !== this.stageChoice || !this.stageReady()) return
      this.stageChoice++
      if (this.stageResp !== stageResp || this.heroResp !== heroResp || this.armyResp !== armyResp) {
        this.rejectNeeds('stage', '关卡或出战信息已更新，请重新选择阵容')
        return
      }
      const currentChoice = withTroops.find((option) => option.id === choice.id)
      if (currentChoice !== undefined) void this.submitChallenge(stageId, currentChoice)
    })
  }

  private submitChallenge(stageId: string, choice: LineupChoice): Promise<void> {
    this.track(TRACK_EVENTS.battleStart, {
      battleType: 'stage',
      stageId,
      heroes: choice.heroes.join(','),
      units: String(choice.units.length),
      blocked: 'false',
    })
    const session = this.refillSession
    return this.write('stage', this.api.stageChallenge({
      stageId,
      units: Array.from(choice.units),
      heroes: Array.from(choice.heroes),
    }), ['resources', 'stamina', 'stage', 'army', 'hero'], resp => {
      this.invalidateArmy()
      this.invalidateBalances()
      this.trackStageLoss('stage', stageId, resp)
      this.targets.challengeResult?.(resp)
    }, () => session === this.refillSession && this.stageReady())
  }

  /** B09 验收 9：×10 只发一次 count=10，同一按钮连点也不另开请求号。 */
  async sweep(stageId: string, count: number): Promise<void> {
    if (!this.stageReady()) return
    const session = this.refillSession
    // 旧登录的回执只能释放自己的请求，其他关卡或次数仍可独立操作。
    const key = `${session}:${count}:${stageId}`
    if (this.sweepsInFlight.has(key)) return
    this.sweepsInFlight.add(key)
    try {
      this.track(TRACK_EVENTS.battleStart, { battleType: 'sweep', stageId, count: trackParam(count) })
      const outcome = await this.api.stageSweep({ stageId, count })
      if (session !== this.refillSession || !this.stageReady()) return
      if (outcome.kind === 'biz' && outcome.code !== 1002) {
        this.say('stage', outcome)
        return
      }
      // 同键重投可能只收到 1002。撤掉战前快照，查回现状，战果只能取本次回执。
      // 金币回读期间也不能让迟到的关卡或军队响应恢复战前选择。
      this.invalidateArmy()
      this.stageRead++
      this.stageResp = null
      this.invalidateBalances()
      if (outcome.kind === 'ok') {
        for (const battle of outcome.data.results) this.trackStageLoss('sweep', stageId, battle)
        this.targets.sweepResult?.(outcome.data, count)
      } else {
        this.say('stage', outcome, '扫荡结果暂未确认，请核对体力和关卡进度后再操作')
      }
      if (session === this.refillSession && this.stageReady()) {
        await this.refresh('resources', 'stamina', 'stage', 'army')
      }
    } finally {
      this.sweepsInFlight.delete(key)
    }
  }

  /** 按本次登录收到的战报去重。旧服没有胜负标记，平局与战败都可能是零星。 */
  private trackStageLoss(battleType: 'stage' | 'sweep', stageId: string,
                         battle: Pick<ChallengeStageResp, 'reportId' | 'defeated'>): void {
    if (battle.defeated !== true || !battle.reportId || this.reportedStageLosses.has(battle.reportId)) return
    this.reportedStageLosses.add(battle.reportId)
    // 回执没有双方参战战力，按埋点缺值约定留空。
    this.track(TRACK_EVENTS.battleLost, { battleType, stageId, powerRatio: trackParam(null) })
  }

  // ---------- 体力（B09 §5） ----------

  /**
   * 买一次体力。买不买得动、扣多少金币、实际到账多少全由服务端裁定，本层只做协议
   * 明确要求客户端做的两件事：① 买不动时把原因说在按下去<b>之前</b>（体力已满还要买是
   * 「到账 0、金币照扣、溢出永久损失」，协议注释点名要客户端先提示）；② 买完把响应里
   * 的 {@code granted / costGold / boughtToday} 照实念出来，不自己算。
   */
  async buyStamina(panel: 'city' | 'stage' = 'stage'): Promise<void> {
    if (this.buyingStamina || !this.stageReady()) return
    const resp = this.staminaResp
    if (resp === null) {
      this.rejectNeeds(panel, '体力信息还没读到，稍后再试')
      return
    }
    const board = buildStaminaBoard(resp, this.goldBalance())
    if (board.buyBlocked) {
      this.rejectNeeds(panel, board.buyBlockedReason ?? '现在买不了')
      return
    }
    this.track(TRACK_EVENTS.staminaBuy, { priceGold: trackParam(resp.buyCostGold) })
    const session = this.refillSession
    const current = () => session === this.refillSession
    this.buyingStamina = true
    try {
      const result = await this.api.staminaBuy({ times: 1 })
      if (!current()) return
      if (result.kind !== 'ok') {
        this.say(panel, result)
        // 主城的底层消息条被详情遮住，借用回执通道只更新仍打开的弹层。
        if (panel === 'city' && this.staminaResp !== null) {
          this.targets.staminaDetail?.(this.staminaDetailView(this.staminaResp), AppRoot.reason(result))
        }
        return
      }
      this.invalidateBalances()
      const bought = result.data
      this.showStamina(bought.stamina)
      const receipt = `到账 ${bought.granted} 体力 · 扣 ${bought.costGold} 金币`
      if (panel === 'city') {
        const pending = { ...this.staminaDetailView(bought.stamina), noteText: '金币余额更新中' }
        this.targets.staminaDetail?.(pending, receipt)
      } else {
        this.targets.staminaBought?.(bought)
      }
      await this.refreshOne('resources', current)
      await this.refreshOne('stamina', current)
      if (!current()) return
      if (panel === 'city' && this.staminaResp !== null) {
        this.targets.staminaDetail?.(this.staminaDetailView(this.staminaResp), receipt)
        await this.refresh('city')
      }
      if (current()) await this.refresh('stage')
    } finally {
      if (current()) this.buyingStamina = false
    }
  }

  private goldBalance(): number | null {
    // `?? []` 与 `gachaBalances` 同一条：协议类型写着 resources 必有，但一份缺字段的响应
    // 不该把整个体力那条炸掉（实测：桩里给的是 entries 时这里直接 TypeError）
    const row = (this.resourceResp?.resources ?? []).find((r) => r.type === 'GOLD')
    return row === undefined ? null : row.current
  }

  // ---------- 任务（B12 §1） ----------

  /**
   * 领取一条任务的奖励。
   *
   * <p><b>{@code heroChoice} 必须由界面在「三选一」弹窗里选出来再传</b>：
   * 带候选的任务不选就领会被服务端拒（它刻意不替玩家默认挑一个 —— 那会让三选一变成系统内定）。
   * 没有候选的任务传 null（多传也会被拒），所以这里的判断只有一处：
   * {@code heroChoice === null ? … : …}，而「这个任务有没有候选」由服务端的
   * {@code QuestView.heroChoices} 决定，不在客户端另判。
   *
   * <p>成功先递到账回执并重读武将；成功或回应失败都重读任务、资源和红点。
   * 钱包可能已接受而回应丢失，刷新只读权威结果，不自动再次领取。
   */
  /**
   * 补拉某个任务族（成就 / 首杀图鉴）。
   *
   * <p><b>为什么按需补拉</b>：面板打开时只拉「任务」族（多发请求 = 玩家多等白屏，
   * 有守卫盯着）⇒ 玩家切到别的页签时那一族才拉；拉到过就留在面板里（切回去不用重拉）。
   */
  async refreshQuestScope(scope: QuestScope): Promise<void> {
    if (this.questOwner === null || this.questOwner !== this.playerId) return
    const token = {}
    const generation = this.questGeneration
    const session = this.refillSession
    const owner = this.playerId
    this.questRequestTokens.set(scope, token)
    const outcome = await this.api.questList(scope)
    if (session !== this.refillSession || owner !== this.playerId
        || this.questRequestTokens.get(scope) !== token
        || (scope !== 'QUEST' && this.questGeneration !== generation)) return
    this.deliver('quest', outcome, r => {
      if (scope === 'QUEST') this.questGeneration = {}
      this.targets.quest?.(r, scope)
    })
  }

  claimQuest(questId: string, heroChoice: string | null): Promise<void> {
    const owner = this.questOwner
    if (owner === null || owner !== this.playerId) return Promise.resolve()
    // 同号重登也要截断旧回执。成功后等待武将列表时仍可能重登，收尾补拉要再次核对。
    const session = this.refillSession
    const current = () => session === this.refillSession && owner === this.playerId
    this.track(TRACK_EVENTS.questClaim, {
      questId,
      needsChoice: trackParam(heroChoice !== null),
      heroId: trackParam(heroChoice),
    })
    return this.write('quest', this.api.questClaim({ questId, heroChoice }), ['hero'],
      resp => this.targets.questClaimed?.(resp), current)
      .finally(() => current() ? this.refresh('quest', 'resources', 'reddot') : undefined)
  }

  // ---------- 新手引导（B18） ----------

  /**
   * 上报引导的一步（`COMPLETE` 是"请检查我"，`SKIP` 是可跳的那几步）。
   *
   * <p><b>不重拉任何面板</b>：位置只按回执里的 `nextStepIndex` 交给 `onAdvanced`，
   * 服务端说没达成（`advanced=false`）时引导就留在原步 —— 这是正常路径而不是失败，
   * 所以这里既不报错也不改位置。失败（顺序不对、脚本过期）走 `write` 的统一提示口。
   */
  guideProgress(stepId: string, action: GuideAction,
                onAdvanced: (resp: GuideProgressResp) => void): Promise<void> {
    return this.write('guide', this.api.guideProgress({ stepId, action }), [], onAdvanced)
  }

  /**
   * 引导埋点的唯一出口：动作、步骤 id、脚本版本三件一起走。
   *
   * <p>刻意由 `GuideDriver` 决定"什么时候该记"（enter 一步一次、乱点一步一次），
   * 本方法只负责把它送到埋点通道上 —— 记不记的口径如果在两处各判一遍，
   * 看板上"完成率"就会随调用顺序漂移。
   */
  trackGuideStep(action: string, stepId: string, guideVersion: string): void {
    this.track(TRACK_EVENTS.guideStep, {
      action,
      stepId,
      guideVersion: trackParam(guideVersion),
    })
  }

  // ---------- 邮件（B12 §2） ----------

  /**
   * 一键领取全部。成功后重拉收件箱（那几封要变成「已领取」），
   * 并把回执单独递一次给结果行 —— 只重拉的话玩家看到的是"列表变灰了"，
   * 而不是"我刚才领到了什么"，而后者才是他来这一趟想知道的。
   */
  async claimAllMail(): Promise<void> {
    const session = this.refillSession
    this.track(TRACK_EVENTS.mailClaimAll)
    const outcome = await this.api.mailClaimAll({})
    if (session !== this.refillSession) return
    if (outcome.kind === 'ok') {
      this.targets.mailClaimed?.(outcome.data)
    } else {
      this.say('mail', outcome)
      // 首次领取已入账但回包丢失时，浏览器同键重发可能只交付 1002。
      // 查回权威列表，不重发领取，也不从附件推算一份成功回执。
      if (outcome.kind !== 'biz' || outcome.code !== 1002) return
    }
    if (session === this.refillSession) await this.refresh('mail')
  }

  /**
   * 点开一封未读邮件。重拉一次列表而不是本地把那行改成已读：
   * 未读封数是服务端算的（红点与列表同源），本地改法迟早和徽标各说一套。
   */
  /** 组装并递一次商店视图。`notice` 是**上一次兑换的结果**，进货架时一并带上（面板只画一次）。 */
  private deliverShop(): void {
    if (this.monthlyShop) {
      if (this.monthlyResp !== null) this.targets.monthlyCards?.({ ...buildMonthlyCardPanel(this.monthlyResp), notice: this.shopNotice })
      return
    }
    const resp = this.shopResp
    if (resp === null) {
      return
    }
    this.targets.shop?.({ ...buildShopPanel(resp, this.shopTab), notice: this.shopNotice })
  }

  /**
   * 切商店页签（B24 S-b）。切完重拉那一页 —— 四个币种的余额与限购各是各的账本，
   * 客户端不能拿金币页的数据去画赛季币页。
   */

  openMonthlyCardTab(): Promise<void> {
    this.track(TRACK_EVENTS.shopTab, { currency: 'MONTHLY_CARD' })
    this.monthlyShop = true
    this.shopEpoch++
    this.shopNotice = null
    return this.refresh('shop')
  }
  async claimMonthlyCard(productId: string | null): Promise<void> {
    if (this.monthlyBusy || this.refillLoginPending) return
    const row = this.monthlyResp === null ? undefined : buildMonthlyCardPanel(this.monthlyResp).rows.find(r => r.productId === productId)
    const body = row === undefined ? null : monthlyClaimBody(row)
    if (row === undefined || body === null) { this.rejectNeeds('shop', row?.statusText ?? '月卡信息尚未加载，请刷新后再试'); return }
    this.track(TRACK_EVENTS.monthlyCardClaim, { productId: productId ?? '' })
    this.monthlyBusy = true
    const session = this.refillSession
    const epoch = this.shopEpoch
    try {
      const outcome = await this.api.claimMonthlyCard(body)
      if (session !== this.refillSession) return
      if (outcome.kind === 'ok') {
        if (this.monthlyShop && this.shopEpoch === epoch) this.shopNotice = monthlyClaimResultText(outcome.data, row)
      } else {
        if (this.monthlyShop && this.shopEpoch === epoch) {
          this.shopNotice = outcome.kind === 'network'
            ? '领取结果尚未确认，请以刷新后的月卡、背包和邮件状态为准'
            : AppRoot.reason(outcome)
        }
        this.say('shop', outcome)
      }
      // 即使后续状态读取仍离线，也先显示本次回执，不能留下上一笔成功提示。
      if (this.monthlyShop && this.shopEpoch === epoch) this.deliverShop()
      // 未知响应也只重读；服务端接受的稳定回执会恢复游标，绝不自动POST重试。
      await this.refresh('shop', 'resources', 'bag', 'city')
    } finally {
      if (session === this.refillSession) this.monthlyBusy = false
    }
  }
  async buyMonthlyCard(productId: string): Promise<void> {
    if (this.monthlyBusy || this.refillLoginPending) return
    const row = this.monthlyResp === null ? undefined : buildMonthlyCardPanel(this.monthlyResp).rows.find(r => r.productId === productId)
    if (row === undefined || monthlyPurchaseId(row) === null) { this.rejectNeeds('shop', '这张月卡当前不提供购买'); return }
    this.monthlyBusy = true
    const session = this.refillSession
    const epoch = this.shopEpoch
    try {
      const result = await this.purchaseProduct(productId, (name, params) => this.tracker?.track(name, params))
      if (session !== this.refillSession || result === null) return
      if (this.monthlyShop && this.shopEpoch === epoch) {
        this.shopNotice = [result.title, result.detail, result.minorNotice].filter(Boolean).join('；')
        this.deliverShop()
      }
      await this.refresh('shop', 'resources', 'bag', 'city')
    }
    finally {
      if (session === this.refillSession) this.monthlyBusy = false
    }
  }

  private shopReady(): boolean {
    // 登录被拒时 Store 可能仍有旧 playerId，只有当前轮登录成功才可发请求。
    return this.shopOwner !== null && this.shopOwner === this.playerId
  }

  private invalidateShelf(keepPage: boolean): void {
    this.shopResp = null
    this.targets.shopReset?.(keepPage)
  }

  openShopTab(currency: ShopCurrency): Promise<void> {
    if (!this.shopReady()) return Promise.resolve()
    if (this.monthlyShop || this.shopTab !== currency) this.invalidateShelf(false)
    this.monthlyShop = false
    this.shopEpoch++
    this.shopTabVersion++
    this.shopTab = currency
    this.shopNotice = null
    this.track(TRACK_EVENTS.shopTab, { currency })
    return this.refresh('shop')
  }

  /**
   * 兑换一行。一次点一个（数量选择器属编辑器资产，见 `game/shop/ShopPanel.ts`）。
   *
   * <p><b>不能兑换的那一行不发请求</b>：服务端已经把原因（等级/限购/余额/不在盟里）算好了，
   * 直接说给玩家听比发一次注定被拒的请求好；真发了也会被同一套规则拒。
   *
   * <p>同一登录会话成功后补读背包、资源和红点。仍在原币种时才补读余额与限购，
   * 上一次打开货架的提示不能跟到新页。
   */
  async buyShopRow(rowId: string): Promise<void> {
    const resp = this.shopResp
    if (!this.shopReady() || this.monthlyShop || resp === null || resp.currency !== this.shopTab) return
    const view = buildShopPanel(resp, this.shopTab)
    const body = buyBodyOf(view, rowId)
    if (body === null) {
      const row = view.rows.find((candidate) => candidate.rowId === rowId)
      this.rejectNeeds('shop', row === undefined ? '这一行不在货架上了' : shopRowStateText(row))
      return
    }
    const name = view.rows.find((candidate) => candidate.rowId === rowId)?.name ?? ''
    const session = this.refillSession
    const tab = this.shopTabVersion
    this.track(TRACK_EVENTS.shopBuy, { currency: body.currency, rowId })
    const outcome = await this.api.shopBuy(body)
    if (session !== this.refillSession || !this.shopReady()) return

    // 离开再回来仍要更新同币种余额，但上一页的提示和错误不能跟过来。
    const sameCurrency = !this.monthlyShop && this.shopTab === body.currency
    const samePage = sameCurrency && tab === this.shopTabVersion
    if (outcome.kind !== 'ok') {
      if (samePage) this.say('shop', outcome)
      return
    }
    if (samePage) this.shopNotice = buyResultText(name, outcome.data.spent)
    // 同号切签不影响到账。只有仍在原币种才补读货架，避免挤掉新页的在途请求。
    const keys: PanelKey[] = ['bag', 'resources', 'reddot']
    if (sameCurrency) {
      // 回执已改变限购。补读等待或失败时不能继续按兑换前的资格发请求。
      this.invalidateShelf(true)
      keys.unshift('shop')
    }
    await this.refresh(...keys)
  }

  private rallyReady(): boolean {
    return !this.refillLoginPending && this.rallyOwner !== null && this.rallyOwner === this.playerId
  }

  /** 同签和重开只补本次首读的网络失败。发起新读、重登或收到单队回执都会推进序号，旧失败随即失效。 */
  async retryRallyList(): Promise<void> {
    if (this.failedRallyFirstRead !== this.rallyRead) return
    await this.refresh('rallies')
  }

  /** 进页与编成补读共用顺序。作废的成功和失败都不能影响较新的名单。 */
  private async refreshRallies(current: () => boolean): Promise<void> {
    if (!this.rallyReady() || !current()) return
    const read = ++this.rallyRead
    const outcome = await this.api.rallyList()
    if (read !== this.rallyRead || !this.rallyReady() || !current()) return
    if (outcome.kind === 'network' && this.rallyResp === null) this.failedRallyFirstRead = read
    this.deliver('rallies', outcome, data => {
      // 服务端列举后逐队惰性结算，返回的行可能已经出发或取消。
      this.rallyResp = { ...data, rallies: data.rallies.filter(row => row.status === 'PREPARING') }
      this.deliverRallies()
    })
  }

  /** 单队回执先撤销所有更早的读。保留原行序，补读失败也能正确显示人数和按钮。 */
  private applyRallyReceipt({ rally, serverNow }: RallyResp, notice: string): void {
    this.rallyRead++
    const rows = [...(this.rallyResp?.rallies ?? [])]
    const index = rows.findIndex(row => row.rallyId === rally.rallyId)
    if (rally.status !== 'PREPARING') {
      if (index >= 0) rows.splice(index, 1)
    } else if (index < 0) rows.push(rally)
    else rows[index] = rally
    this.rallyResp = { rallies: rows, serverNow }
    this.rallyNotice = notice
    this.deliverRallies()
  }

  private joinableRally(rallyId: string) {
    const row = this.rallyResp?.rallies.find(it => it.rallyId === rallyId)
    return row && this.rallyReady() && buildRallyRow(row, this.playerId!).action === 'join' ? row : null
  }

  /** 组装并递一次集结视图。 */
  private deliverRallies(): void {
    const resp = this.rallyResp
    if (resp === null) {
      return
    }
    this.targets.rallies?.({
      source: resp,
      myPlayerId: this.playerId ?? '',
      notice: this.rallyNotice,
    })
  }

  /**
   * 为「加入集结」编队：复用出征那套编成面板（同一个 `composeTarget` 与同一份勾选表）。
   *
   * <p><b>为什么加入要先编队</b>：`/rally/join` 要带 `troops`（服务端要按这份承诺锁兵），
   * 所以"点一下加入"在协议上根本不成立 —— 那是另一支队伍的兵力构成，不能空手加入。
   */
  async beginRallyCompose(rallyId: string): Promise<void> {
    if (!this.rallyReady()) return
    const version = ++this.composeOpenVersion
    const owner = this.playerId
    const session = this.refillSession
    const current = (): boolean => version === this.composeOpenVersion
      && owner === this.playerId && session === this.refillSession && !this.refillLoginPending
    if (!current()) return
    const rejectJoin = () => this.rejectNeeds('rallies', this.rallyResp?.rallies.some(it => it.rallyId === rallyId)
      ? '这一支集结当前无法加入，请查看最新名单' : '这一支集结已经结束了')
    if (this.joinableRally(rallyId) === null) {
      rejectJoin()
      return
    }
    this.cancelRepeatMarch(true)
    this.marchIntent = null
    this.clearComposeDraft()
    this.deliverCompose()
    if (this.armyResp === null) {
      await this.refreshArmy(current, failure => {
        this.say('army', failure)
        this.rejectNeeds('rallies', '军队信息尚未就绪，请稍后再试')
      })
      if (this.armyResp === null) return
    }
    if (!current()) return
    const rally = this.joinableRally(rallyId)
    if (rally === null) {
      rejectJoin()
      return
    }
    this.composeRallyId = rallyId
    this.composeTarget = { id: rallyId, name: '集结目标', x: rally.targetCoord.x, y: rally.targetCoord.y }
    this.deliverCompose()
  }

  /** 退出一支集结（自己走，队伍还在）。 */
  quitRally(rallyId: string): Promise<void> {
    return this.leaveRally(rallyId, 'quit')
  }

  /** 发起人取消整支集结（与退出分开：这一下会退掉所有人承诺的兵）。 */
  cancelRally(rallyId: string): Promise<void> {
    return this.leaveRally(rallyId, 'cancel')
  }

  private async leaveRally(rallyId: string, action: 'quit' | 'cancel'): Promise<void> {
    if (!this.rallyReady() || !this.rallyResp?.rallies.some(it => it.rallyId === rallyId)) return
    const session = this.refillSession
    if (this.leavingRallies.has(rallyId)) return
    this.leavingRallies.add(rallyId)
    try {
      const cancel = action === 'cancel'
      this.track(cancel ? TRACK_EVENTS.rallyCancel : TRACK_EVENTS.rallyQuit, { rallyId })
      const request = cancel ? this.api.rallyCancel({ rallyId }) : this.api.rallyQuit({ rallyId, troops: [], heroes: null })
      await this.write('rallies', request, ['rallies'], data => {
        this.applyRallyReceipt(data, cancel ? '已取消集结（大家承诺的兵已退回）' : '已退出集结')
      }, () => session === this.refillSession && this.rallyReady())
    } finally {
      // 同号重登后同一队可能已有新操作，旧请求不得解除它的保护。
      if (session === this.refillSession) this.leavingRallies.delete(rallyId)
    }
  }

  /** 组装并递一次战令视图（窗口由视图按实测高度现算，这里只递原始响应与提示行）。 */
  private deliverBattlePass(): void {
    const resp = this.battlePassResp
    if (resp === null) {
      return
    }
    this.targets.battlePass?.({ source: resp, notice: this.battlePassNotice })
  }

  /**
   * 领某一档的某一条线（B24 S-d-e）。`track` 是 `FREE` / `PAID`。
   *
   * <p><b>不能领的那一次不发请求</b>：服务端已经把原因算好了（没达成 / 没买战令 / 已领），
   * 面板根本不给不可领的那条线画亮按钮（见 `game/battlePass/BattlePassPanel.ts`），
   * 这里是第二道：真点到了也只是提示一句，不发请求。
   *
   * <p>成功后用**回执里的全量状态**重画（不再多发一次 GET），并顺带刷新背包与资源 ——
   * 奖励进的是那两个地方，不刷会让玩家在背包里看不见刚到的东西。
   */
  claimBattlePassTier(tier: number, track: BattlePassTrack): Promise<void> {
    if (this.refillLoginPending) return Promise.resolve()
    const session = this.refillSession
    const resp = this.battlePassResp
    if (resp === null) {
      this.rejectNeeds('battlePass', '战令进度还没拉回来，稍后再试')
      return Promise.resolve()
    }
    const view = buildBattlePassPanel(resp, resp.tiers.length)
    const row = view.rows.find((candidate) => candidate.tier === tier) ?? null
    const body = row === null ? null : claimBodyOf(row, track)
    if (body === null) {
      this.rejectNeeds('battlePass', track === 'PAID'
        ? '付费线现在还领不了 —— 要么这一档还没达成，要么本赛季战令还没买'
        : '这一档现在还领不了 —— 要么还没达成，要么已经领过了')
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.battlePassClaim, { tier: String(tier), track })
    return this.write('battlePass', this.api.battlePassClaim(body), ['bag', 'resources'], r => {
      // 双线可并发领取。若另一份同季快照已经确认了本次领取，保留它及其提示，
      // 避免迟到的单线快照把另一条线重新点亮。两份响应的 serverNow 可以相同。
      const current = this.battlePassResp
      if (current !== null && current !== resp) {
        if (current.seasonId !== resp.seasonId && r.status.seasonId === resp.seasonId) return
        const confirmed = current.seasonId === r.status.seasonId
          ? current.tiers.find(item => item.tier === tier) : undefined
        if (track === 'PAID' ? confirmed?.paidClaimed : confirmed?.freeClaimed) return
      }
      // 领取回执带全量状态。此前在途的列表无论成功还是失败，都不能再改写面板。
      this.battlePassReadVersion++
      this.battlePassResp = r.status
      this.battlePassNotice = claimResultText(r.reward)
      this.deliverBattlePass()
    }, () => session === this.refillSession && !this.refillLoginPending)
  }

  /** 组装并递一次等级奖励视图（窗口由视图按实测高度现算，这里只递原始响应与提示行）。 */
  private deliverLevelReward(): void {
    const resp = this.levelRewardResp
    if (resp === null) {
      return
    }
    this.targets.levelReward?.({ source: resp, notice: this.levelRewardNotice })
  }

  /**
   * 领一级的奖励（收口清单 #829 裁决②：这是客户端唯一能让等级奖励入账的动作）。
   *
   * <p><b>不能领的那一次不发请求</b>：三态是服务端算好的（未达 / 已领 / 可领），
   * 面板本来就不给不可领的行画亮按钮（见 `game/levelReward/LevelRewardPanel.ts`），这里是第二道。
   *
   * <p><b>写完之后重拉本域列表</b>：回执只带「实发的那几项」（协议注释），不带全量 40 行 ——
   * 战令那条路能省一次 GET 是因为它的回执自带全量状态，这里省不了。
   * 「已领」这一位由服务端那份列表翻，客户端不本地改（改了就会出现"界面说领过而服务端说没有"）。
   */
  async claimLevelReward(level: number): Promise<void> {
    const resp = this.levelRewardResp
    if (resp === null) {
      this.rejectNeeds('levelReward', '等级奖励还没拉回来，稍后再试')
      return Promise.resolve()
    }
    const view = buildLevelRewardPanel(resp, resp.rows.length)
    const row = view.rows.find((candidate) => candidate.level === level) ?? null
    const body = row === null ? null : levelRewardClaimBodyOf(row)
    if (body === null) {
      this.rejectNeeds('levelReward', '这一级现在还领不了 —— 要么主城还没升到这一级，要么已经领过了')
      return Promise.resolve()
    }
    const session = this.refillSession
    this.track(TRACK_EVENTS.levelRewardClaim, { level: String(level) })
    const outcome = await this.api.levelRewardClaim(body)
    if (session !== this.refillSession) return
    if (outcome.kind === 'ok') {
      this.levelRewardNotice = levelRewardClaimResultText(outcome.data)
    } else {
      this.say('levelReward', outcome)
      // 丢包、重复请求或已领都可能意味着已到账。只核对状态，不从预览奖励拼回执。
      if (outcome.kind === 'biz' && outcome.code !== 1002 && outcome.code !== 3016) return
      this.levelRewardNotice = null
    }
    if (session === this.refillSession) await this.refresh('bag', 'resources', 'levelReward', 'reddot')
  }

  private framesReady(): boolean {
    return this.frameOwner !== null && this.frameOwner === this.playerId
  }

  /** 组装并递一次外观视图。`notice` 是**上一次操作的结果**，进面板时一并带上（面板只画一次）。 */
  private deliverAvatarFrames(): void {
    const resp = this.frameResp
    if (resp === null) {
      return
    }
    this.targets.avatarFrames?.({
      ...buildAvatarFramePanel(resp, this.nickName), notice: this.frameNotice,
    })
  }

  /**
   * 戴上 / 卸下（B24 块③）。`frameId` 为 null = 卸下。
   *
   * <p><b>没拥有的框不发请求</b>：服务端已经把 `owned` 算好下发，点一颗注定被拒的按钮
   * 只会换来一句报错 —— 面板根本不给未拥有的行画按钮（见 `game/avatar/AvatarFramePanel.ts`），
   * 这里是第二道：真点到了也只是提示一句，不发请求。
   *
   * <p>成功后重画**整块视图**（响应本身就是操作之后的完整列表，不再多发一次 GET）：
   * 面板上的「佩戴中」、预览圈的颜色、按钮文案全都跟着这份响应走，
   * 客户端一处都不在本地翻状态 —— 本地翻法在「服务端拒了但界面已经翻过去了」时会骗人。
   */
  wearFrame(frameId: string | null): Promise<void> {
    if (!this.framesReady() || this.frameWrite !== null) return Promise.resolve()
    const resp = this.frameResp
    if (resp === null) {
      this.rejectNeeds('avatarFrames', '外观列表还没拉回来，稍后再试')
      return Promise.resolve()
    }
    const view = buildAvatarFramePanel(resp, this.nickName)
    const target = frameId === null
      ? view.rows.find((row) => row.worn) ?? null
      : view.rows.find((row) => row.frameId === frameId) ?? null
    const body = target === null ? null : wearBodyOf(target)
    if (body === null) {
      this.rejectNeeds('avatarFrames', target === null
        ? '这一枚不在外观列表里了'
        : '这一枚还没有拿到 —— 先在商店里兑换')
      return Promise.resolve()
    }
    // 行可能已经由另一份回执切到“卸下”。旧佩戴意图不能反向发出 null。
    if (body.frameId !== frameId) return Promise.resolve()
    const session = this.refillSession
    this.frameRead++
    this.track(TRACK_EVENTS.frameWear, { frameId: frameId ?? 'none' })
    this.frameWrite = this.write('avatarFrames', this.api.wearFrame(body), [], r => {
      // 回执就是操作之后的完整列表：直接落进缓存并重画，不再多发一次 GET
      this.frameResp = { frames: r.frames, serverNow: r.serverNow }
      this.frameNotice = wearResultText(r.frames)
      this.deliverAvatarFrames()
    }, () => session === this.refillSession && this.framesReady()).finally(() => {
      if (session === this.refillSession) this.frameWrite = null
    })
    return this.frameWrite
  }

  /**
   * 点开一场战报进回放。走 {@link deliver} 而不是 {@link write}：拉详情没有副作用，
   * 成功后也不重拉列表 —— 列表刚刚拉过，而重拉会把玩家正看着的那一屏换掉。
   */
  async openReport(reportId: string): Promise<void> {
    if (!this.reportsReady) return
    const epoch = ++this.reportDetailEpoch
    this.targets.reportReplayLoading?.()
    const response = await this.api.battleReport(reportId)
    if (epoch !== this.reportDetailEpoch) return
    if (response.kind !== 'ok') this.targets.reportReplayFailed?.()
    this.deliver('reports', response, r => this.targets.reportReplay?.(r))
  }

  dismissReport(): void {
    this.reportDetailEpoch++
  }

  readMail(mailId: string): Promise<void> {
    const session = this.refillSession
    this.track(TRACK_EVENTS.mailRead, { mailId })
    // 领取不改变未读。标已读成功后另取服务端红点树，不能根据可见行消点。
    return this.write('mail', this.api.mailRead({ mailId }), ['mail', 'reddot'],
      undefined, () => session === this.refillSession)
  }

  // ---------- 活动（B17） ----------

  /**
   * 只向发起领取的会话递交回执。丢包后重试被拒也可能已经到账，
   * 同一会话始终补拉三处，切号后连补拉也要跳过，避免以新身份发请求。
   */
  claimActivity(activityId: string): Promise<void> {
    const owner = this.questOwner
    if (owner === null || owner !== this.playerId) return Promise.resolve()
    const session = this.refillSession
    const isCurrent = () => session === this.refillSession && owner === this.playerId
    this.track(TRACK_EVENTS.activityClaim, { activityId })
    return this.write('activity', this.api.activityClaim(claimActivityReq(activityId)), [],
      r => this.targets.activityClaimed?.(r), isCurrent)
      .finally(() => isCurrent() ? this.refresh('activity', 'resources', 'reddot') : undefined)
  }

  // ---------- 社交 ----------

  help(helpRequestId: string): Promise<void> {
    this.track(TRACK_EVENTS.socialHelp, { requestId: helpRequestId })
    return this.write('social', this.api.socialHelp({ helpRequestId }),
      ['social', 'army', 'city', 'reddot'])
  }

  helpAll(): Promise<void> {
    this.track(TRACK_EVENTS.socialHelpAll)
    return this.write('social', this.api.socialHelpAll(), ['social', 'army', 'city', 'reddot'])
  }

  donate(tier: number): Promise<void> {
    this.track(TRACK_EVENTS.allianceDonate, { tier: trackParam(tier) })
    return this.write('social', this.api.allianceDonate({ tier }), ['social', 'resources'])
  }

  /**
   * 拉社交页的四道门（B26 S1 + S2 + S14）：两个 scope 的权限、一份创建政策、一份集结政策
   * （各一次回两个层级）。
   *
   * <p>权限两份都到齐才把 `loaded` 置 true：只拿到一半就放开按钮，等于拿缺的那一半去猜。
   * 失败时保持原样并说一句"暂时拉不到"—— 灰着的按钮比一个点了会被拒的按钮诚实。
   */
  loadSocialGates(current: () => boolean = () => true): Promise<void> {
    if (!current() || this.refillLoginPending) return Promise.resolve()
    const previous = this.gatesFlight
    if (previous !== null && previous.session === this.refillSession
      && previous.callers.some(isCurrent => isCurrent())) {
      previous.callers.push(current)
      return previous.promise
    }
    this.permissionsLoaded = true
    // 并发调用各有生存期。取消编成后，仍在等待的公共社交页继续接收同会话政策。
    const flight = { session: this.refillSession, callers: [current], promise: Promise.resolve() }
    flight.promise = this.pullSocialGates(() =>
      this.gatesFlight === flight && flight.callers.some(isCurrent => isCurrent())).finally(() => {
      if (this.gatesFlight === flight) this.gatesFlight = null
    })
    this.gatesFlight = flight
    return flight.promise
  }

  private async pullSocialGates(current: () => boolean): Promise<void> {
    const owner = this.playerId
    const session = this.refillSession
    const [squad, alliance, create, rally] = await Promise.all([
      this.api.socialPermissions('SQUAD'), this.api.socialPermissions('ALLIANCE'),
      this.api.socialCreatePolicy(), this.api.rallyPolicy(),
    ])
    if (!current() || owner !== this.playerId || session !== this.refillSession) return
    let state = EMPTY_PERMISSIONS
    if (squad.kind === 'ok') {
      state = withPermissionScope(state, 'SQUAD', squad.data.permissions, squad.data.role, false)
    } else {
      this.say('social', squad)
    }
    if (alliance.kind === 'ok') {
      state = withPermissionScope(state, 'ALLIANCE', alliance.data.permissions,
        alliance.data.role, squad.kind === 'ok' && alliance.kind === 'ok')
    } else {
      this.say('social', alliance)
    }
    if (create.kind === 'ok') {
      const policy = create.data
      const until = policy.disbandProtectedUntil
      // 同一到期时刻刚核过，服务端仍在保护期内时沿用其原因，避免时钟偏差触发每秒重读。
      if (until && until === this.checkedDisbandDeadline) {
        this.createPolicy = { ...policy, disbandProtectedUntil: null }
      } else {
        this.checkedDisbandDeadline = null
        this.createPolicy = until ? withDisbandCountdown(policy, this.timeSync.remainingMs(until)) : policy
      }
    } else {
      this.say('social', create)
    }
    if (rally.kind === 'ok') {
      this.rallyPolicy = rally.data
      // 编成面板正停在要填数的那一层等这两个数：政策晚到一步就要立刻补上，否则那一屏停在"读取中"
      if (this.rallyForm === null && this.composeRally && rallyTakesNumbers(this.composeRallyScope)) {
        this.rallyForm = rallyFormOf(this.rallyPolicyOf(this.composeRallyScope))
      }
    } else {
      this.say('social', rally)
    }
    const transfer = this.armedTransfer?.scope
    const disband = this.armedExit?.action === 'disband' ? this.armedExit.scope : null
    if ((transfer && !gate(state, transfer === 'squad' ? 'SQUAD' : 'ALLIANCE', 'TRANSFER_LEADER').allowed)
      || (disband && !gate(state, disband === 'squad' ? 'SQUAD' : 'ALLIANCE',
        disband === 'squad' ? 'DISBAND_SQUAD' : 'DISBAND_ALLIANCE').allowed)) {
      this.cancelSocialConfirmation()
    }
    this.permissions = state
    if (!this.canReviewApplications()) this.invalidateApplications()
    this.publishCreateGates()
    // 编成面板可能正停在联盟层等那两个数：政策晚到也要立刻补上那一屏
    this.deliverCompose()
  }

  /** 仅社交页可见时逐秒更新。到点仍保持禁用，创建资格由下一份服务端政策决定。 */
  tickDisbandProtection(): Promise<void> | void {
    const policy = this.createPolicy
    const until = policy?.disbandProtectedUntil
    if (!policy || !until || this.refillLoginPending || policy.alliance.canCreate) return
    const remaining = this.timeSync.remainingMs(until)
    if (remaining > 0) {
      this.createPolicy = withDisbandCountdown(policy, remaining)
      this.publishCreateGates()
      return
    }
    // 到点只重读一次。并发刷新沿用同一请求，断网时保留重进页的提示。
    this.checkedDisbandDeadline = until
    this.createPolicy = { ...policy, disbandProtectedUntil: null,
      alliance: { ...policy.alliance, reason: '请重新打开社交页查看创建条件' } }
    this.publishCreateGates()
    return this.loadSocialGates()
  }

  private publishCreateGates(): void {
    this.targets.socialGates?.(this.permissions, createEntries(this.createPolicy,
      this.createBalance('squad'), this.createBalance('alliance')))
    this.deliverSocialCreate()
  }

  /**
   * 打开创建表单（B26 S2）。
   *
   * <p>余额没拉过就在这里补一次：这一屏要比「够不够扣」，而 `/resource/detail` 不在首屏预拉里
   * （与抽卡/商店同一条预算纪律）。拉不到也只是少一句「还差多少」，不挡着表单。
   */
  async openSocialCreate(scope: CreateScope): Promise<void> {
    this.creating = { scope, name: '', tag: '' }
    if (this.resourceResp === null) {
      await this.refresh('resources')
    }
    this.deliverSocialCreate()
  }

  /** 打字不是意图动作：只改界面，一条请求都不发。 */
  typeSocialCreate(field: 'name' | 'tag', value: string): void {
    if (this.creating === null) {
      return
    }
    this.creating = field === 'name'
      ? { ...this.creating, name: value }
      : { ...this.creating, tag: value }
    this.deliverSocialCreate()
  }

  cancelSocialCreate(): void {
    this.creating = null
    this.deliverSocialCreate()
  }

  async submitSocialCreate(): Promise<void> {
    const form = this.creating
    if (form === null) {
      return
    }
    const view = buildCreateForm(form.scope, this.policyOf(form.scope),
      this.createBalance(form.scope), form.name, form.tag)
    if (!view.canSubmit) {
      // 灰着的确认点了不该发那一枪（与抽卡"钱不够就不发"同一条）
      this.rejectNeeds('social', view.hint)
      return
    }
    this.track(TRACK_EVENTS.socialCreate, {
      scope: trackParam(form.scope === 'squad' ? 'SQUAD' : 'ALLIANCE'),
    })
    const name = form.name.trim()
    return this.write('social',
      form.scope === 'squad'
        ? this.api.squadCreate({ name })
        : this.api.allianceCreate({ name, tag: form.tag.trim() }),
      // 'social' 那一路会顺手重拉门（权限与创建政策）：刚建成盟主，按钮必须当场亮起来
      ['social', 'resources', 'reddot'],
      () => {
        this.creating = null
        this.deliverSocialCreate()
      })
  }

  /** 切页、离开面板、换行或换登录都撤销第一按。已发出的请求另按组织归属处理。 */
  cancelSocialConfirmation(): void {
    if (this.armedExit !== null) {
      this.armedExit = null
      this.targets.socialExit?.(null)
    }
    if (this.armedTransfer !== null) {
      this.armedTransfer = null
      this.targets.socialTransfer?.(null)
    }
  }

  private memberCommandCurrent(scope: ExitScope): () => boolean {
    const revision = this.membershipRevision[scope]
    return () => this.membershipRevision[scope] === revision && this.socialReady()
  }

  private resetMembership(scope: ExitScope): void {
    this.membershipRevision[scope]++
    // 同一账号离开再加入，即使组织 ID 相同，也不能沿用旧频道的内容和游标。
    const channel = scope === 'alliance' ? 'ALLIANCE' : 'SQUAD'
    this.chatHistory.delete(channel)
    this.chatMore.delete(channel)
    if (this.chatChannel === channel) {
      this.chatRead++
      this.chatNotice = null
      this.resetChatFirstPage()
      this.deliverChat()
    }
    this.membershipWrites.delete(scope)
    this.targets.socialMembershipReset?.(scope)
    if (this.armedExit?.scope === scope || this.armedTransfer?.scope === scope) {
      this.cancelSocialConfirmation()
    }
  }

  private async changeMembership(scope: ExitScope, action: ExitAction | 'transfer',
      send: (current: () => boolean) => Promise<NetOutcome<SocialSummaryResp>>): Promise<void> {
    const token = Symbol()
    this.membershipWrites.set(scope, token)
    const current = () => this.membershipWrites.get(scope) === token && this.socialReady()
    try {
      const result = await send(current)
      if (!current()) return
      if (result.kind !== 'ok') {
        this.say('social', result)
        return
      }
      // 成功退队本身会撤销令牌，仍须补拉。另一层级可能刚换过组织，不用旧回执覆盖它。
      if (action === 'transfer') {
        if (scope === 'alliance') this.invalidateAlliancePermissions()
        else this.invalidateSquadPermissions()
      } else if (this.lastSocialSummary !== null) {
        this.acceptSocialSummary({ ...this.lastSocialSummary, [scope]: result.data[scope] })
      }
      await this.refresh('social', 'reddot')
    } finally {
      if (this.membershipWrites.get(scope) === token) this.membershipWrites.delete(scope)
    }
  }

  /**
   * 按下「退出 / 解散」：第一下只把那一行改成"确认…"，第二下才真发请求（B26 S3）。
   *
   * <p>解散与退队都不可逆，一键生效的代价是整个联盟没了；而"要不要再确认一次"是界面行为，
   * 不该为此在服务端请求里多塞一个参数。换一行按就等于重新数第一下。
   */
  requestExit(scope: ExitScope, action: ExitAction): Promise<void> {
    if (!this.socialReady() || this.membershipWrites.has(scope)) return Promise.resolve()
    const armed = this.armedExit
    if (armed === null || armed.scope !== scope || armed.action !== action) {
      this.cancelSocialConfirmation()
      this.armedExit = { scope, action }
      this.targets.socialExit?.(this.armedExit)
      return Promise.resolve()
    }
    this.cancelSocialConfirmation()
    this.track(action === 'leave' ? TRACK_EVENTS.socialLeave : TRACK_EVENTS.socialDisband, {
      scope: trackParam(scope === 'squad' ? 'SQUAD' : 'ALLIANCE'),
    })
    return this.changeMembership(scope, action, current => scope === 'squad'
      ? (action === 'leave' ? this.api.squadLeave({}, current) : this.api.squadDisband({}, current))
      : (action === 'leave' ? this.api.allianceLeave({}, current) : this.api.allianceDisband({}, current)))
  }

  /**
   * 按下「转让」（B26 S4）：与退出/解散同样两下才算数 —— 转让之后自己降为成员，
   * 想反悔就得求新队长把人换回来，所以它和那两条一样不可逆。
   */
  requestTransfer(scope: ExitScope, memberId: string): Promise<void> {
    if (!this.socialReady() || this.membershipWrites.has(scope)) return Promise.resolve()
    const armed = this.armedTransfer
    if (armed === null || armed.scope !== scope || armed.memberId !== memberId) {
      this.cancelSocialConfirmation()
      this.armedTransfer = { scope, memberId }
      this.targets.socialTransfer?.(this.armedTransfer)
      return Promise.resolve()
    }
    this.cancelSocialConfirmation()
    this.track(TRACK_EVENTS.socialTransfer, {
      scope: trackParam(scope === 'squad' ? 'SQUAD' : 'ALLIANCE'),
      memberId: trackParam(memberId),
    })
    return this.changeMembership(scope, 'transfer', current => scope === 'squad'
      ? this.api.squadTransfer({ memberId }, current)
      : this.api.allianceTransfer({ memberId }, current))
  }

  /**
   * 扩建联盟人数上限（B26 S5）：花联盟资金，不改成员，所以与捐献一样一按就发，
   * 不做"两下才算数"（那套是给不可逆的组织去留用的）。
   */
  expandAlliance(): Promise<void> {
    this.track(TRACK_EVENTS.allianceExpand)
    return this.write('social', this.api.allianceExpand({}), ['social', 'reddot'])
  }

  /**
   * 拉可申请联盟列表（B26 S6）。读不到就写「读取中」，不把空表当成"没有联盟可加"——
   * 那是两件事：前者过一会儿会自己好，后者会让人放弃找队。
   */
  private async loadAllianceDiscovery(current: () => boolean = () => true): Promise<void> {
    const outcome = await this.api.allianceList()
    if (!current()) return
    if (outcome.kind === 'ok') {
      this.discovery = buildDiscovery(outcome.data)
      return
    }
    this.say('social', outcome)
    this.discovery = buildDiscovery(null)
  }

  private socialReady(): boolean {
    return this.socialOwner !== null && this.socialOwner === this.playerId && !this.refillLoginPending
  }

  private invalidateAllianceDiscovery(): void {
    this.discoveryRead++
    if (this.discovery === EMPTY_DISCOVERY) return
    this.discovery = EMPTY_DISCOVERY
    this.targets.allianceDiscovery?.(this.discovery)
  }

  private invalidateSquadDiscovery(): void {
    this.discoveryRead++
    if (this.squadDiscoveryView === EMPTY_SQUAD_DISCOVERY) return
    this.squadDiscoveryView = EMPTY_SQUAD_DISCOVERY
    this.targets.squadDiscovery?.(this.squadDiscoveryView)
  }

  /**
   * 拉那两份发现型列表（B26 S6 + S7），由「玩家打开社交页」触发。
   *
   * <p>为什么不是一个公共方法两次内部调用就完事：这一条同时是**首屏预算的边界**。
   * 摘要说 squad / alliance 为 null 就是权威答案，只拉缺的那一份 —— 已经有队的人
   * 一次请求都不该为别人家的名单发。
   */
  async loadSocialDiscovery(current: () => boolean = () => true, refreshGates = false): Promise<void> {
    if (!current()) return
    this.socialVisited = true
    if (!this.socialReady()) return
    // 进页与社交刷新共用顺序。权限、联盟列表也可能慢回，必须在第一次等待前取号。
    // 单独进页只替换发现列表，不能取消刷新方尚未投递的社交摘要和聊天徽标。
    const read = ++this.discoveryRead
    const callerCurrent = current
    current = () => read === this.discoveryRead && this.socialReady() && callerCurrent()
    // 门要先于名单：社交页打开时 loadSocialGates 与这一条是并发跑的，权限还没回来就把
    // APPROVE_APPLICATION 判成"不能"，结果是那一问一次都不发、而屏上安静得像"没人申过"。
    // 实测踩过：探针 G 相六条全红，而三条"不该出现"的断言反而全绿 —— 那是空转，不是通过。
    if (refreshGates || !this.permissions.loaded || this.gatesFlight !== null) {
      await this.loadSocialGates(current)
      if (!current()) return
    }
    const summary = this.lastSocialSummary
    if (summary === null) {
      // 摘要还没落地（首屏还在飞）：先记下"玩家进来了"，等这一轮刷完自然带上
      return
    }
    if (summary.alliance === null && this.joinedAtSocialRead === null) {
      await this.loadAllianceDiscovery(current)
      if (!current()) return
    } else {
      this.discovery = EMPTY_DISCOVERY
    }
    if (summary.squad === null) {
      await this.loadSquadDiscovery(current)
      if (!current()) return
    } else {
      this.squadDiscoveryView = EMPTY_SQUAD_DISCOVERY
    }
    // 入盟申请（B26 S8）：能不能审由服务端那份权限码说，客户端不自己按职位推。
    // 没有这一问的时候 `/alliance/review` 是玩家永远打不到的端点 —— 名单读不出来，批谁？
    if (this.canReviewApplications()) {
      await this.loadApplications(current)
      if (!current()) return
    } else {
      this.applications = EMPTY_APPLICATIONS
    }
    this.deliverDiscovery(this.discovery, this.squadDiscoveryView)
    this.targets.allianceApplications?.(this.applications)

  }

  /**
   * 拉本盟待审申请（B26 S8）。读不到写「读取中」，不把空表当成"没人申" ——
   * 盟主据此决定要不要去喊人，写错一句就会让人去做一件本来不必要的事。
   */
  private async loadApplications(current: () => boolean = () => true): Promise<void> {
    const read = ++this.applicationRead
    const outcome = await this.api.allianceApplications()
    if (!current() || read !== this.applicationRead || !this.canReviewApplications()) return
    if (outcome.kind === 'ok') {
      this.applications = buildApplications(outcome.data)
      return
    }
    this.say('social', outcome)
    // 权限或归属已撤销时，旧决定也不能再补读。普通暂时失败保留读取提示。
    if (outcome.kind === 'biz' && (outcome.code === 10010 || outcome.code === 10040)) {
      this.invalidateAlliancePermissions()
      return
    }
    this.applications = buildApplications(null)
  }

  private acceptSocialSummary(summary: SocialSummaryResp): void {
    const changed = this.lastSocialSummary?.alliance?.id !== summary.alliance?.id
    if (this.lastSocialSummary?.squad?.id !== summary.squad?.id) {
      this.resetMembership('squad')
      this.invalidateSquadPermissions()
    }
    if (changed) this.resetMembership('alliance')
    this.lastSocialSummary = summary
    if (changed) this.invalidateAlliancePermissions()
  }

  private canReviewApplications(): boolean {
    return this.socialReady() && this.lastSocialSummary?.alliance != null
      && gate(this.permissions, 'ALLIANCE', 'APPROVE_APPLICATION').allowed
  }

  private invalidateSquadPermissions(): void {
    // 退队或交出队长后，即使摘要补读失败，旧授权也不能恢复管理键。
    this.gatesFlight = null
    this.permissions = withPermissionScope(this.permissions, 'SQUAD', [], null, this.permissions.loaded)
    if (this.permissionsLoaded) this.publishCreateGates()
  }

  private invalidateAlliancePermissions(): void {
    // 已经在路上的旧盟授权也不能再合并给新盟的读者。
    this.gatesFlight = null
    this.permissions = withPermissionScope(this.permissions, 'ALLIANCE', [], null, false)
    this.invalidateApplications()
    if (this.permissionsLoaded) this.publishCreateGates()
  }

  private invalidateApplications(): void {
    this.applicationRead++
    this.reviewEpoch++
    this.reviewingApplicants.clear()
    if (this.applications === EMPTY_APPLICATIONS) return
    this.applications = EMPTY_APPLICATIONS
    this.targets.allianceApplications?.(this.applications)
  }

  private removeApplication(applicantId: string): void {
    this.applicationRead++
    this.applications = withoutApplication(this.applications, applicantId)
    this.targets.allianceApplications?.(this.applications)
  }

  /**
   * 研究一级联盟科技（B26 S9）。一次一级、扣的是全盟公账，所以带幂等键；
   * 灰态（到上限 / 资金不够 / 职位不够）由服务端那两条结论决定，客户端只在"这一行现在能发"时发。
   */
  researchAllianceTech(techId: string): Promise<void> {
    this.track(TRACK_EVENTS.allianceResearch, { techId: trackParam(techId) })
    return this.write('social', this.api.allianceResearchTech({ techId, levels: 1 }),
      ['social', 'reddot'])
  }

  /**
   * 任命联盟成员（B26 S11）。职位能不能给、压不压得下去都由服务端裁决
   * （表里的 SET_ROLE 位 + `Alliance.setRole` 的域内规则），客户端只负责把这一枪发出去。
   */
  async setAllianceRole(memberId: string, role: AllianceRole): Promise<void> {
    const current = this.memberCommandCurrent('alliance')
    if (!current()) return
    this.track(TRACK_EVENTS.allianceSetRole, {
      memberId: trackParam(memberId),
      role: trackParam(role),
    })
    const result = await this.api.allianceSetRole({ memberId, role }, current)
    if (!current()) return
    if (result.kind !== 'ok') {
      this.say('social', result)
      return
    }
    // 摘要可能首次告知已经换盟，仍须完整展示新组织。只有原盟的后续红点补读应随之撤销。
    await this.refreshOne('social')
    await this.refreshOne('reddot', current)
  }

  /** 批准和拒绝消费同一份申请。只允许处理本盟当前名单中的人。 */
  async reviewApplication(applicantId: string, approve: boolean): Promise<void> {
    if (!this.canReviewApplications() || this.reviewingApplicants.has(applicantId)
      || !this.applications.rows.some(row => row.id === applicantId)) return
    const epoch = this.reviewEpoch
    this.reviewingApplicants.add(applicantId)
    try {
      this.track(TRACK_EVENTS.allianceReview, {
        applicantId: trackParam(applicantId),
        approve: trackParam(approve ? 'yes' : 'no'),
      })
      const result = await this.api.allianceReview({ applicantId, approve })
      if (epoch !== this.reviewEpoch || !this.canReviewApplications()) return
      if (result.kind !== 'ok') {
        // 服务端先移除申请再校验对方归属和容量。权限错误则整份名单都不再可信。
        if (result.kind === 'biz') {
          if (result.code === 10040 || result.code === 10010) this.invalidateAlliancePermissions()
          if (result.code === 10021 || result.code === 10011 || result.code === 10012) {
            this.removeApplication(applicantId)
          }
          if (result.code === 10021) {
            // social 的错误通道只记诊断，详情可能含申请人 ID。玩家只收一次明确的提示。
            const message = '申请不存在或已处理'
            this.receipt(message)
            return this.say('social', result, message)
          }
          if (result.code === 10011) return this.say('social', result, '申请人已加入其他联盟')
        }
        return this.say('social', result)
      }
      this.removeApplication(applicantId)
      await this.refresh('social', 'reddot')
    } finally {
      if (epoch === this.reviewEpoch) this.reviewingApplicants.delete(applicantId)
    }
  }

  private deliverDiscovery(alliance: DiscoveryView, squad: SquadListView): void {
    this.targets.allianceDiscovery?.(alliance)
    this.targets.squadDiscovery?.(squad)
  }

  private async loadSquadDiscovery(current: () => boolean): Promise<void> {
    const outcome = await this.api.squadList()
    if (!current()) return
    if (outcome.kind === 'ok') {
      this.squadDiscoveryView = buildSquadDiscovery(outcome.data)
      return
    }
    this.say('social', outcome)
    this.squadDiscoveryView = buildSquadDiscovery(null)
  }

  /**
   * 加入某一支小队（B26 S7）。满不满由服务端那个布尔决定，客户端只判断
   * 「这一行现在能不能发」；进了队之后能不能用，是摘要里那一份 squad 说话。
   */
  async joinSquad(squadId: string): Promise<void> {
    if (!this.socialReady() || this.joiningSquad || this.lastSocialSummary?.squad !== null
      || !canJoin(this.squadDiscoveryView, squadId)) return
    const session = this.refillSession
    const current = () => session === this.refillSession && this.socialReady()
    // 一个玩家只能在一支小队。相同操作的网络重试由传输层沿用原请求号。
    this.joiningSquad = true
    try {
      this.track(TRACK_EVENTS.squadJoin, { squadId: trackParam(squadId) })
      await this.write('social', this.api.squadJoin({ squadId }), ['social', 'reddot'], summary => {
        // 成功回执本身就是摘要。即使随后的补读失败，也不能再凭入队前的名单发请求。
        this.acceptSocialSummary(summary)
        this.invalidateSquadDiscovery()
      }, current)
    } finally {
      if (session === this.refillSession) this.joiningSquad = false
    }
  }

  /**
   * 申请加入某个联盟（B26 S6）。灰态（已满 / 已申请）由服务端那两个布尔决定，
   * 客户端只在"这一行现在能点"时发请求；其余判断（是否还在人数上限内）由服务端裁决。
   */
  async applyToAlliance(allianceId: string): Promise<void> {
    if (!this.socialReady() || this.lastSocialSummary?.alliance !== null || this.joinedAtSocialRead !== null
      || this.applyingAlliances.has(allianceId) || !canApply(this.discovery, allianceId)) return
    const session = this.refillSession
    // 玩家可同时向多个联盟申请。只合并同一登录、同一目标的未决操作。
    this.applyingAlliances.add(allianceId)
    try {
      this.track(TRACK_EVENTS.allianceApply, { allianceId: trackParam(allianceId) })
      const result = await this.api.allianceApply({ allianceId })
      if (session !== this.refillSession || !this.socialReady()) return
      const code = result.kind === 'biz' ? result.code : null
      if (code === 10011 || (result.kind === 'ok' && result.data.alliance !== null)) {
        this.joinedAtSocialRead = this.socialRead
        this.invalidateAllianceDiscovery()
      } else if (result.kind === 'ok' || code === 10022 || code === 10012) {
        // 申请成功时通常仍未入盟。先更新目标行并作废在途旧名单，补读失败也不能再发。
        // 通用幂等冲突不证明已申请，只有明确的业务结论才能改变行状态。
        this.discoveryRead++
        this.discovery = markAllianceUnavailable(this.discovery, allianceId, code === 10012 ? 'full' : 'applied')
        this.targets.allianceDiscovery?.(this.discovery)
      }
      if (result.kind !== 'ok') {
        this.say('social', result)
        return
      }
      if (session === this.refillSession && this.socialReady()) await this.refresh('social', 'reddot')
    } finally {
      if (session === this.refillSession) this.applyingAlliances.delete(allianceId)
    }
  }

  /** 表单没开着就不发视图（开着才画，避免每次刷新都弹人一脸表单）。 */
  private deliverSocialCreate(): void {
    const form = this.creating
    if (form === null) {
      this.targets.socialCreate?.(null)
      return
    }
    this.targets.socialCreate?.(buildCreateForm(form.scope, this.policyOf(form.scope),
      this.createBalance(form.scope), form.name, form.tag))
  }

  private policyOf(scope: CreateScope): SocialCreatePolicy | null {
    if (this.createPolicy === null) {
      return null
    }
    return scope === 'squad' ? this.createPolicy.squad : this.createPolicy.alliance
  }

  /** 创建消耗那种资源的余额；没读到返回 null（读不到不等于零，不能因此把确认按死）。 */
  private createBalance(scope: CreateScope): number | null {
    const cost = this.policyOf(scope)?.costResource
    const rows = this.resourceResp?.resources
    if (cost === undefined || cost === null || rows === undefined) {
      return null
    }
    const row = rows.find(r => r.type === cost)
    return row === undefined ? null : row.current
  }

  /** 踢人必须知道从哪个组织踢：View 的两个页签共用一个行内回调，分流由调用方给 `from`。 */
  kick(memberId: string, from: 'squad' | 'alliance'): Promise<void> {
    const current = this.memberCommandCurrent(from)
    if (!current()) return Promise.resolve()
    this.track(TRACK_EVENTS.memberKick, { memberId, from })
    const call = from === 'squad'
      ? this.api.squadKick({ memberId }, current) : this.api.allianceKick({ memberId }, current)
    return this.write('social', call, ['social'], undefined, current)
  }

  /** 只让本次进场更新镜头。后到的预拉不能覆盖支援地点。 */
  private async loadWorld(current: () => boolean): Promise<boolean> {
    const read = this.worldRead
    const result = await this.api.enterWorld()
    if (read !== this.worldRead || !current()) return false
    this.deliver('world', result, r => this.targets.home?.(r.home.x, r.home.y))
    return result.kind === 'ok'
  }

  cancelSocialVisit(): void {
    if (this.visitingEvent !== null) {
      this.track(TRACK_EVENTS.socialAttackVisit, { kind: 'cancel' })
    }
    this.socialVisit++
    this.visitingEvent = null
  }

  private clearAttackNotice(): void {
    if (!this.attackNotice) return
    this.attackNotice = null
    this.targets.memberAttack?.(null)
  }

  /** 推送和事件页共用入口。支援过期由点击时的服务端判定。 */
  async openSocialEvent(eventId: string): Promise<void> {
    if (this.refillLoginPending || this.visitingEvent === eventId) return
    const cached = this.attackNotice?.eventId === eventId ? this.attackNotice
      : this.unreadEvents.find(event => event.eventId === eventId)
    if (!cached || cached.expired) return
    if (cached.type !== 'MEMBER_ATTACKED') return this.ackEvents([eventId])

    if (this.visitingEvent !== null) this.cancelSocialVisit()
    this.track(TRACK_EVENTS.socialAttackVisit, { kind: 'open' })
    const visit = ++this.socialVisit
    this.visitingEvent = eventId
    const current = () => visit === this.socialVisit
    try {
      const result = await this.api.socialSummary()
      if (!current()) return
      if (result.kind !== 'ok') {
        this.say('social', result)
        this.targets.hint?.('暂时无法确认支援地点，请稍后重试')
        return
      }
      const event = result.data.events.find(item => item.eventId === eventId)
      if (this.attackNotice?.eventId === eventId) this.clearAttackNotice()
      if (!isActiveAttack(event)) {
        this.visitingEvent = null
        this.targets.hint?.('该支援地点已失效')
        await this.refresh('social', 'reddot')
        return
      }
      if (!this.targets.showAttackMap?.()) return
      // 和普通地图入口一样先补兵力，再由行军列表建立地图并记住真正的回城位置。
      const read = ++this.worldRead
      const inMap = () => current() && read === this.worldRead
      this.invalidateArmy()
      await this.refreshOne('army', inMap)
      if (!inMap()) return
      if (!await this.loadWorld(inMap)) {
        if (inMap()) this.targets.hint?.('地图加载失败，请稍后重试')
        return
      }
      if (inMap() && this.targets.focusAttack?.(event.coord.x, event.coord.y)) {
        this.visitingEvent = null
        await this.ackEvents([eventId])
      }
    } finally {
      if (current()) this.visitingEvent = null
    }
  }

  /** 事件已读（红点与离线补偿都挂在这本账上）。 */
  ackEvents(eventIds: readonly string[], current?: () => boolean): Promise<void> {
    this.track(TRACK_EVENTS.eventsAck, { kind: 'ack', count: trackParam(eventIds.length) })
    return this.write('social', this.api.socialAckEvents({ eventIds: [...eventIds] }, current),
      ['social', 'reddot'], undefined, current)
  }

  // ---------- 聊天（B22 §一 1） ----------

  /** 名单属于本次登录。频道请求还要检查会话对象与组织版本，包括退避后的重试。 */
  private chatLoginCurrent(): () => boolean {
    const session = this.refillSession
    return () => session === this.refillSession && this.socialReady()
  }

  private chatChannelCurrent(): () => boolean {
    const channel = this.chatChannel
    const peer = this.chatPeerId
    const current = channel === 'ALLIANCE' ? this.memberCommandCurrent('alliance')
      : channel === 'SQUAD' ? this.memberCommandCurrent('squad') : this.chatLoginCurrent()
    return () => current() && this.chatChannel === channel && this.chatPeerId === peer
  }

  /**
   * 进聊天页签：拉当前这条会话/频道的历史。
   *
   * <p>每次进都拉一次（而不是"拉过就不拉"）：聊天没有推送的是世界/联盟/小队三条，
   * 离开又回来时那三条的消息只能靠这一拉补上。私聊那条虽然有推送，推送也只说"有人找你"
   * 不带正文（C23 的刻意设计），正文同样得从这里拉。
   */
  async openChat(): Promise<void> {
    await this.loadChat()
  }

  /**
   * 切频道。**一律回到"未选会话"**：私聊的会话键由双方 id 拼成，
   * 留着上一个对象就等于在联盟频道里悄悄带着别人的 id 发消息。
   */
  async selectChatChannel(channel: ChatChannel): Promise<void> {
    if (!this.socialReady()) return
    this.chatChannel = channel
    this.chatPeerId = null
    this.chatNotice = null
    await this.loadChat()
  }

  /**
   * 打开一个私聊会话，并把它标记为已读。
   *
   * <p>消账走 `/social/ackEvents`（服务端那本账），消完由 `refresh('social')` 的返回值
   * 把新的未读账本送回面板 —— 客户端不在本地把未读减一：减错了没人能发现，
   * 而红点亮着、计数为零正是这条的典型症状。
   */
  async openConversation(peerId: string): Promise<void> {
    if (!this.socialReady()) return
    this.chatChannel = 'PRIVATE'
    this.chatPeerId = peerId
    this.chatNotice = null
    const current = this.chatChannelCurrent()
    const delivered = await this.loadChat()
    // 失败、同一对象重开或切页时，旧读没有把消息交给玩家，不能代为消账。
    if (delivered !== this.chatRead || !current()) return
    const eventIds = ackablePrivateEventIds(this.unreadEvents, peerId)
    if (eventIds.length > 0) {
      await this.ackEvents(eventIds, current)
    }
  }

  /**
   * 发一条消息。
   *
   * <p>失败**不吞**：原因写进提示行（限流那句"慢一点"是可读文案），成功才清输入框 ——
   * 失败时把玩家打的字清掉，等于让他重打一遍。
   */
  async sendChat(text: string): Promise<void> {
    const content = text.trim()
    if (content === '' || (this.chatChannel === 'PRIVATE' && this.chatPeerId === null)) {
      return
    }
    if (!this.socialReady()) return
    const current = this.chatChannelCurrent()
    const key = chatKey(this.chatChannel, this.chatPeerId)
    const outcome = await this.api.chatSend({
      channel: this.chatChannel,
      content,
      toPlayerId: this.chatChannel === 'PRIVATE' ? this.chatPeerId : null,
    }, current)
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.chatNotice = outcome.kind === 'biz'
        ? chatFailureText(outcome.code, outcome.detail, outcome.msg)
        : AppRoot.reason(outcome)
      // 面板的提示行是玩家唯一看得见这句话的地方（targets.error 只进 console），
      // 所以这里既要 say（埋点/日志）也要 deliverChat（提示行）
      this.say('chat', outcome)
      this.deliverChat()
      return
    }
    this.chatRead++
    // 用服务端回执里的那条消息，而不是本地拼一条：id 与时刻都是权威的，
    // 本地拼的那条会在下一次拉取时与本尊撞成两条
    this.chatHistory.set(key,
      mergeChatHistory(this.chatHistory.get(key) ?? [], [outcome.data.message], this.chatHistoryCap))
    this.chatNotice = null
    this.chatSentSeq += 1
    // **发完一条回到最新那一页**：停在"更早"那一页时，自己刚发的话落在最新页上，
    // 屏上什么都不动 —— 玩家会以为没发出去（这正是 V15 之前那个 slice(-5) 在补的坑）
    this.resetChatFirstPage()
    this.deliverChat()
  }

  /**
   * 订阅服务端推送（B22 §一 1 的"最后一公里"）。
   *
   * <p>此前 `gameBus.serverPush` 全仓库零订阅：服务端两条路都发了，帧到了客户端被直接丢掉。
   * 私聊是唯一会推的聊天事件（C23），它**不带正文** —— 所以这里收到事件只加未读账
   * 并把红点树刷成服务端的结论，不顺手去拉正文（那是"信标"这个设计要避免的事）。
   *
   * <p>返回退订函数：`gameBus` 是模块级单例，重登/切场景会再构造一个组合根，
   * 不退订就会在同一条推送上被调 N 次（红点变成"第 N 次才亮"）。
   */
  bindPush(): () => void {
    const offPush = gameBus.on('serverPush', (push) => {
      if (push.type === 'PRIVATE_MESSAGE') {
        this.absorbPrivateEvent(push.data)
      } else if (push.type === 'MEMBER_ATTACKED' && isActiveAttack(push.data)) {
        const event = push.data
        if (this.refillLoginPending || this.attackNotice?.eventId === event.eventId
            || this.unreadEvents.some(item => item.eventId === event.eventId)) return
        this.attackNotice = event
        this.unreadEvents = [...this.unreadEvents, event]
        this.targets.memberAttack?.(event)
        void this.refresh('social', 'reddot')
      }
    })
    const offReconnected = gameBus.on('netReconnected', () => {
      // 断线期间的推送全丢了，B01 要求走 HTTP 补拉。不补拉的话未读账会一直缺一块，
      // 直到玩家下一次手动刷新社交面板才可能被纠正
      void this.refresh('social', 'reddot')
    })
    return () => {
      offPush()
      offReconnected()
      this.cancelSocialVisit()
      this.clearAttackNotice()
    }
  }

  /**
   * 把一条推送的私信事件并进未读账。
   *
   * <p>**同一 eventId 只记一次**：重连之后补拉（`/social/summary`）与推送可能带来同一条事件，
   * 不去重就会数出两条未读。
   */
  private absorbPrivateEvent(payload: unknown): void {
    const event = asPrivateMessageEvent(payload)
    if (event === null) {
      return
    }
    if (this.unreadEvents.some((item) => item.eventId === event.eventId)) {
      return
    }
    this.unreadEvents = [...this.unreadEvents, event]
    // 页签上那颗红点只读服务端权威树 —— 推送把树刷一次，而不是在客户端替它点亮
    void this.refresh('reddot')
    this.deliverChat()
  }

  /** 拉一段历史并并进本地缓存。`PRIVATE` 且没有对象时只画会话列表，不发请求。 */
  private async loadChat(): Promise<number | null> {
    if (!this.socialReady()) return null
    this.resetChatFirstPage()
    this.deliverChat()
    if (this.chatChannel === 'PRIVATE' && this.chatPeerId === null) {
      this.chatRead++
      return null
    }
    return this.readChatPage(0)
  }

  /** 从拉到的人消息里学昵称。会话列表在没学到之前只能显示事件标题（「X 给你发来一条私信」）。 */
  private learnPeerNames(messages: readonly ChatMessageView[]): void {
    for (const message of messages) {
      if (message.senderId !== this.playerId) {
        this.chatPeerNames.set(message.senderId, message.senderName)
      }
    }
  }

  // ---------- 排行榜（B23 §一 3） ----------

  private powerReady(): boolean {
    return this.powerOwner !== null && this.powerOwner === this.playerId
  }

  /**
   * 切页签。点「明细」不发请求（那一页由 `/player/power` 供数），点四类榜才拉 `/rank/list`。
   *
   * <p>**页码回到第 1 页**：换了一张榜还停在第 5 页，会让玩家看到某个榜的第 5 页却说不出为什么。
   */
  async openRankTab(key: RankTabKey): Promise<void> {
    if (!this.powerReady()) return
    if (key === 'SEASON') {
      // 赛季页不是一张榜：混进 rank_view 会让"玩家看哪张榜"那一栏多出一个假榜
      this.track(TRACK_EVENTS.seasonView)
    } else if (key !== 'DETAIL') {
      // 榜的关注度只有这里能答（明细页是原本就有的页面，不算"看榜"这个动作）
      this.track(TRACK_EVENTS.rankView, { type: trackParam(key) })
    }
    if (key !== this.rankTab) {
      this.rankResp = null
      this.rankSnapshot = null
    }
    this.rankTab = key
    this.rankNotice = null
    await this.loadRankIfBoard(1)
  }

  /**
   * 面板每次被打开时重拉当前页签那一份（榜或赛季）。
   *
   * <p>为什么必须重拉而不是复用上一次：赛季页那一行是**倒计时**，而面板节点是常驻的、
   * 不会自己重画 —— 复用旧值会显示一个已经过期的「还剩 N 天」，而玩家正好会拿它决定
   * 今天要不要把这一仗打完。榜那一侧同理（名次一直在变）。
   * 明细页不在此列：它的数字由既有的 `refresh('power')` 那条通路负责。
   */
  async reloadRankTab(): Promise<void> {
    if (this.rankTab === 'DETAIL') {
      return
    }
    await this.loadRankIfBoard()
  }

  /** 下一页。能不能翻**由服务端的 hasMore 决定**（客户端不猜最后一页在哪）。 */
  async rankNextPage(): Promise<void> {
    if (this.rankResp === null || !this.rankResp.hasMore) {
      return
    }
    await this.loadRankIfBoard(this.rankResp.page + 1)
  }

  /** 上一页。第 1 页时什么都不做（面板也会把按钮画灰）。 */
  async rankPrevPage(): Promise<void> {
    if (this.rankResp === null || this.rankResp.page <= 1) {
      return
    }
    await this.loadRankIfBoard(this.rankResp.page - 1)
  }

  /**
   * 按当前页签拉一次榜并下发视图。<b>明细页签只重画不拉榜</b>。
   *
   * <p>失败时把服务端的理由原样放进 notice 那一行（限流/断网）：榜拉不到不该清空面板 ——
   * 清空会让玩家以为"榜没了"，而实际只是这一次没拉到。
   */
  private async loadRankIfBoard(page = this.rankResp?.page ?? 1): Promise<void> {
    if (!this.powerReady()) return
    const read = ++this.rankRead
    const tab = this.rankTab
    const current = () => read === this.rankRead && this.powerReady()
    if (tab === 'DETAIL') {
      this.deliverRank()
      return
    }
    if (tab === 'SEASON') {
      await this.loadSeason(current)
      if (current()) this.deliverRank()
      return
    }
    const outcome = await this.api.rankList(tab, page, AppRoot.RANK_SCREEN_ROWS)
    if (!current()) return
    if (outcome.kind === 'ok') {
      // 只按本榜回传的日切键取快照。两份一起替换，等待时翻页仍从屏上的页码出发。
      const list = outcome.data
      if (list.type !== tab) {
        this.deliverRank()
        return
      }
      const snapshot = await this.api.rankSnapshot(tab, list.dayKey)
      if (!current()) return
      this.rankResp = list
      this.rankNotice = null
      // 快照缺失不阻断榜本身，也不沿用上一页的名次。
      this.rankSnapshot = snapshot.kind === 'ok' && snapshot.data.type === tab && snapshot.data.dayKey === list.dayKey
        ? buildRankSnapshotView(snapshot.data) : null
    } else {
      // 榜拉不到时把服务端给的**理由**原样放上提示行（业务拒绝看 detail，网络失败看 reason）。
      // 不自己编一句"加载失败"：限流与断网的下一步动作完全不同（等一会儿 / 检查网络）
      this.rankNotice = outcome.kind === 'biz'
        ? (outcome.detail ?? outcome.msg)
        : AppRoot.reason(outcome)
      this.say('rank', outcome)
    }
    if (current()) this.deliverRank()
  }

  /**
   * 拉一次赛季状态（V04-S1）。失败时把服务端给的理由原样放到说明行，
   * **不清空手里那一份**：赛季阶段不会因为一次限流就变成"不存在"，
   * 清空会让玩家以为赛季没了（与榜同一条纪律）。
   */
  private async loadSeason(current: () => boolean): Promise<void> {
    const outcome = await this.api.seasonStatus()
    if (!current()) return
    if (outcome.kind === 'ok') {
      this.seasonResp = outcome.data
      this.seasonNotice = null
    } else {
      this.seasonNotice = outcome.kind === 'biz'
        ? (outcome.detail ?? outcome.msg)
        : AppRoot.reason(outcome)
      this.say('season', outcome)
    }
  }

  /** 组装并下发整块视图。表现层不参与任何计算（名次/页号/倒计时全部来自上面那两份响应）。 */
  private deliverRank(): void {
    this.targets.rank?.(buildRankBoard(this.rankResp, this.rankTab, this.playerId ?? '',
      this.rankNotice, this.rankSnapshot))
    // 赛季页与榜同屏（第六个页签），但正文来自另一份响应：页签高亮与正文必须同一次下发，
    // 否则会出现"赛季页签亮着、正文还是上一张榜"
    if (this.rankTab === 'SEASON') {
      this.targets.season?.(buildSeasonPanel(this.seasonResp, undefined, this.seasonNotice))
    }
  }

  // ---------- 研究页（V03-a-S1 读侧） ----------

  /**
   * 打开研究页。入口在内城「学院」（由编排层发起）。**每次打开都重拉**：
   * 队列剩余时间会走，复用上一次的值会显示一个过期的「还剩 N 分」。
   */
  async openTech(): Promise<void> {
    this.techPageVersion++
    this.techPageOpen = true
    const intent = this.captureTechPageIntent()
    this.track(TRACK_EVENTS.techView)
    await this.loadTech(intent, true)
  }

  /** 关闭入口使页面当前意图失效，防止飞行中的读取或写入回执重新打开旧状态。 */
  closeTech(): void {
    this.techPageOpen = false
    this.techPageVersion++
  }

  /** 场景销毁与玩家手动关闭不同，之后完成的写入不再启动任何研究页回读。 */
  destroyTechScene(): void {
    this.techSceneDestroyed = true
    this.techSceneVersion++
    this.closeTech()
  }

  /**
   * 拉一次研究列表并下发整块视图。
   *
   * <p>失败时把服务端的理由原样放到说明行，**不清空手里那份**：研究进度不会因为一次限流就消失
   * （与榜/赛季同一条纪律）。"能不能研究"的判定全部来自响应，本方法不自己判一遍。
   */
  private async loadTech(intent?: TechPageIntent, reveal = false,
                         current: () => boolean = () => true): Promise<void> {
    if (this.techSceneDestroyed || !current()) return
    const owner = this.playerId
    const session = this.refillSession
    const sceneVersion = this.techSceneVersion
    const pageIntent = intent ?? (this.techPageOpen ? this.captureTechPageIntent() : undefined)
    const version = ++this.techReadVersion
    const outcome = await this.api.techList()
    if (!current() || owner !== this.playerId || session !== this.refillSession
        || sceneVersion !== this.techSceneVersion || version !== this.techReadVersion) return
    if (intent !== undefined && !this.isCurrentTechPage(intent)) return
    if (outcome.kind === 'ok') {
      this.techResp = outcome.data
      this.techNotice = null
    } else {
      this.techNotice = outcome.kind === 'biz'
        ? (outcome.detail ?? outcome.msg)
        : AppRoot.reason(outcome)
      this.say('tech', outcome)
    }
    const canDeliver = pageIntent === undefined || this.isCurrentTechPage(pageIntent)
    if (canDeliver) this.deliverTech(reveal || (intent === undefined && pageIntent !== undefined))
  }

  /**
   * 组装并递一次科技面板。**纯重递、不发请求** —— 被拒的说明要走这条路
   * （`showNeedsInPanel`），一次拒绝不该变成一次读放大。
   */
  private deliverTech(reveal = false): void {
    // 背包使用研究令也要更新科技数据，显示意图只由打开学院的入口携带。
    this.targets.tech?.(buildTechPanel(this.techResp, this.techNotice), reveal)
  }

  /**
   * 开始研究一行科技（V03-a-S1 只接了读侧，这一按才是玩家真正要做的动作）。
   *
   * <p>点之前先看服务端怎么说这一行：`canResearch=false` 就把那句原因报出去、**不发请求** ——
   * 灰着的行点下去只换来一个报错，那是本仓库反复在抓的"界面画了但动作是死的"。
   * 判定本身仍在服务端（它会再校验一遍队列 / 学院等级 / 资源），这里只是不让人对着一句"不行"再按一次。
   */
  async researchTech(techId: string): Promise<void> {
    const intent = this.captureTechPageIntent()
    if (!this.isCurrentTechPage(intent)) return
    const row = this.techResp?.techs.find((t) => t.techId === techId)
    if (row === undefined) {
      this.rejectNeeds('tech', '这一行研究项还没拉到，稍后再试')
      return Promise.resolve()
    }
    if (!row.canResearch) {
      this.rejectNeeds('tech', blockReasonText(row.blockedReason) ?? '这一行现在研究不了')
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.techResearch, { techId, nextLevel: trackParam(row.level + 1) })
    const outcome = await this.api.techResearch({ techId })
    if (!this.isCurrentTechSession(intent) || !this.isCurrentTechScene(intent)) return
    if (outcome.kind !== 'ok') {
      if (this.isCurrentTechPage(intent)) {
        this.say('tech', outcome)
        this.showNeedsInPanel('tech', AppRoot.reason(outcome))
      }
      return
    }
    await this.refreshTechOperation(intent, 'tech', 'resources')
  }

  /**
   * 取消当前研究。请求不带 techId（一次一队列，服务端知道是哪一行），返还比例与城建共用一份配置，
   * 客户端只把服务端回的那份 `refund` 念出来 —— 自己按比例重算就是第二个真相。
   *
   * <p>**回执在重拉之后才交**：那句回执占的正是队列那一行的位置，而重拉会把这一行重画一遍 ——
   * 走 `write()` 的 `onOk`（在刷新之前）会被紧接着的渲染清掉（实测：取消成功了但屏幕上什么都没有）。
   */
  async cancelResearch(): Promise<void> {
    const intent = this.captureTechPageIntent()
    if (!this.isCurrentTechPage(intent)) return
    const queueId = this.techResp?.queue.techId ?? null
    if (queueId === null || queueId === undefined) {
      // "没在研究"与"取消失败"是两件事：前者不该发请求，后者由服务端说原因
      this.rejectNeeds('tech', '现在没有在研究的项目，不用取消')
      return
    }
    this.track(TRACK_EVENTS.techCancel, { techId: queueId })
    const outcome = await this.api.techCancel()
    if (!this.isCurrentTechSession(intent) || !this.isCurrentTechScene(intent)) return
    if (outcome.kind !== 'ok') {
      if (this.isCurrentTechPage(intent)) {
        this.say('tech', outcome)
        this.showNeedsInPanel('tech', AppRoot.reason(outcome))
      }
      return
    }
    await this.refreshTechOperation(intent, 'tech', 'resources')
    if (this.isCurrentTechPage(intent)) this.targets.techCancelled?.(outcome.data)
  }

  /**
   * 用一张研究加速道具推进当前研究。候选由 `effectKind` 筛（不按 id 硬编码），
   * 减多少秒、还剩多少秒、有没有完成都由服务端回。
   *
   * <p>与 `cancelResearch()` 同一条时序教训：**回执在重拉之后交**，因为它占的是队列那一行的位置。
   */
  async speedUpResearch(itemId: string, count: number): Promise<void> {
    const intent = this.captureTechPageIntent()
    if (!this.isCurrentTechPage(intent)) return
    this.track(TRACK_EVENTS.techSpeedUp, { itemId, count: trackParam(count) })
    const outcome = await this.api.techSpeedUp({ itemId, count })
    if (!this.isCurrentTechSession(intent) || !this.isCurrentTechScene(intent)) return
    if (outcome.kind !== 'ok') {
      if (this.isCurrentTechPage(intent)) {
        this.say('tech', outcome)
        this.showNeedsInPanel('tech', AppRoot.reason(outcome))
      }
      return
    }
    await this.refreshTechOperation(intent, 'tech', 'bag', 'resources')
    if (this.isCurrentTechPage(intent)) this.targets.techSpeededUp?.(outcome.data)
  }

  private captureTechPageIntent(): TechPageIntent {
    return {
      owner: this.playerId,
      session: this.refillSession,
      version: this.techPageVersion,
      sceneVersion: this.techSceneVersion,
    }
  }

  private isCurrentTechSession(intent: TechPageIntent): boolean {
    return intent.owner === this.playerId && intent.session === this.refillSession && !this.refillLoginPending
  }

  private isCurrentTechPage(intent: TechPageIntent): boolean {
    return this.techPageOpen && intent.version === this.techPageVersion
      && this.isCurrentTechSession(intent) && this.isCurrentTechScene(intent)
  }

  private isCurrentTechScene(intent: TechPageIntent): boolean {
    return !this.techSceneDestroyed && intent.sceneVersion === this.techSceneVersion
  }

  /** 逐项串行刷新，场景销毁后停止后续请求并丢弃正在返回的面板数据。 */
  private async refreshTechOperation(intent: TechPageIntent, ...keys: PanelKey[]): Promise<void> {
    const current = (): boolean => this.isCurrentTechSession(intent) && this.isCurrentTechScene(intent)
    for (const key of keys) {
      if (!current()) return
      await this.refreshOne(key, current)
    }
  }

  /**
   * 玩家点了队列那一行的「加速」：先问用哪一张（只有 `REDUCE_RESEARCH_SECONDS` 那一种能用），
   * 手里一张都没有就明说 —— 不给一颗点开只会失败的键。
   */
  requestResearchSpeedUp(): void {
    const intent = this.captureTechPageIntent()
    if (!this.isCurrentTechPage(intent)) return
    const queueId = this.techResp?.queue.techId ?? null
    if (queueId === null || queueId === undefined) {
      this.rejectNeeds('tech', '现在没有在研究的项目，用不了加速')
      return
    }
    if (this.bagResp === null) {
      // "还没读到"与"手里没有"是两句话：写成后者会把一次读侧故障说成玩家的错
      this.rejectNeeds('tech', '道具清单还没读到，稍后再试')
      return
    }
    const options = buildResearchSpeedupChoices(this.bagResp)
    if (options.length === 0) {
      this.rejectNeeds('tech', '手里没有研究加速道具（建造令与训练令用不到研究上）')
      return
    }
    if (this.targets.researchSpeedupChoice === undefined) {
      this.rejectNeeds('tech', pickUnavailable('加速道具'))
      return
    }
    this.targets.researchSpeedupChoice(options, (picked) => {
      if (!this.isCurrentTechPage(intent)) return
      void this.speedUpResearch(picked.itemId, picked.count)
    })
  }

  // ---------- 装备实例页（V03-b-S1 读侧） ----------

  /**
   * 打开装备页。入口在武将页（由编排层发起）。**每次打开都重拉**：
   * 穿戴与强化都会改这里的数据（`wornByHeroId` / `forgeLevel`），复用旧值会显示一件已经被换下的装备。
   */
  async openEquip(heroId?: string): Promise<void> {
    if (!this.equipReady()) return
    this.track(TRACK_EVENTS.equipView)
    this.equipTarget = heroId === undefined
      ? null
      : { heroId, heroName: this.heroNameOf(heroId) }
    await this.loadEquip()
  }

  /**
   * 武将名字从**服务端给的武将列表**里查，查不到也不印 id（#255 的同一根因：id 不是名字）。
   */
  private heroNameOf(heroId: string): string {
    const hero = this.heroResp?.heroes?.find((h) => h.heroId === heroId)
    return hero === undefined ? '该武将' : hero.name
  }

  /**
   * 给选中的武将穿上某件（`uid`/`slot` 来自装备库那一行）。
   * 刷新 `hero` 与 `equip`：一行是"谁穿了什么"，另一行是"这件在谁身上"，两边都得跟着变。
   */
  equipWear(uid: string, slot: EquipSlot): Promise<void> {
    const heroId = this.equipTarget?.heroId
    if (heroId === undefined) {
      // 只有带着武将进来时视图才会给动作，这里不会发生；真发生了也什么都不发（不发一个注定被拒的请求）
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroEquip, { heroId, slot: trackParam(slot), action: 'wear' })
    return this.write('equip', this.api.heroEquip({ heroId, slot, equipUid: uid }), ['hero', 'equip'],
      undefined, this.inventorySession())
  }

  /**
   * 从选中武将身上卸下某个槽位（`equipUid: null` 就是卸下 —— 服务端的口径）。
   */
  equipTakeOff(slot: EquipSlot): Promise<void> {
    const heroId = this.equipTarget?.heroId
    if (heroId === undefined) {
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroEquip, { heroId, slot: trackParam(slot), action: 'takeOff' })
    return this.write('equip', this.api.heroEquip({ heroId, slot, equipUid: null }), ['hero', 'equip'],
      undefined, this.inventorySession())
  }

  /**
   * 强化**一件**装备一级（V11；B20 块②：纯消耗、必成）。
   *
   * <p><b>成功后重拉三样</b>：`equip`（等级、三维与下一级价格都在服务端那份视图里，**不本地 +1**）、
   * `resources`（扣的是铁，资源条必须跟着变）、`hero`（这件穿在身上时战力才涨 ——
   * 契约里 `powerDelta` 那句"不是 0 就说明它此刻确实作用于某个武将"就是这个意思）。
   *
   * <p><b>不带 heroId</b>：强化看的是"这一件"，与它此刻穿在谁身上无关；能不能强化由服务端的
   * `canForge` / `blockReason` 说了算，客户端不自己拿 `forgeLevel` 与 `forgeMax` 比一遍
   * （契约注释写明：两份判定的分叉不报错，症状是"按钮亮着却按失败"）。
   */
  forgeEquip(uid: string): Promise<void> {
    if (!this.equipReady()) return Promise.resolve()
    this.track(TRACK_EVENTS.equipForge)
    return this.write('equip', this.api.forgeEquip({ equipUid: uid }), ['equip', 'resources', 'hero'],
      undefined, this.inventorySession())
  }

  // ---------- 武将升级（V03-d：口径＝逐件选数量） ----------

  /**
   * 打开升级弹层。候选是背包里 `effectKind = GRANT_HERO_EXP` 的行 —— **不额外发请求**：
   * 背包没拉过就先拉一次（弹层空着比多一个请求更糟）。
   */
  async openExpPick(heroId: string): Promise<void> {
    if (this.refillLoginPending) return
    const opening = ++this.bagPickVersion
    if (this.bagResp === null) {
      await this.refresh('bag')
      if (opening !== this.bagPickVersion || this.bagResp === null) return
    }
    this.expPick = { heroId, heroName: this.heroNameOf(heroId), picks: {} }
    this.deliverExpPick()
  }

  /** 加减一件。夹取在纯逻辑里做（按到边界再按一下是正常操作，不该报错）。 */
  bumpExpPick(itemId: string, delta: number): void {
    if (this.expPick === null) {
      return
    }
    const rows = expPickRows(this.bagResp?.items ?? [], this.expPick.picks)
    this.expPick = { ...this.expPick, picks: bumpPick(rows, itemId, delta) }
    this.deliverExpPick()
  }

  /**
   * 确认喂：只带**选了**的那些发上去。全 0 不发（服务端要求 `expItems` 非空，
   * 发了只是把一次失误变成一条错误提示）。
   *
   * <p>提交后即清空选择：失败（道具不够/已满级）时服务端的理由走统一上报口，
   * 玩家重新点「升级」会拿到一份干净的候选（而不是一份"上次选了但没发出去"的残留）。
   */
  confirmExpPick(): Promise<void> {
    const state = this.expPick
    if (state === null) {
      return Promise.resolve()
    }
    const payload = pickedPayload(expPickRows(this.bagResp?.items ?? [], state.picks))
    if (payload.length === 0) {
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroLevelUp, {
      heroId: trackParam(state.heroId), kinds: trackParam(payload.length),
    })
    this.expPick = null
    return this.write('hero', this.api.heroLevelUp({ heroId: state.heroId, expItems: [...payload] }),
      ['hero', 'bag'], undefined, this.inventorySession())
  }

  /** 组装并下发弹层视图。视图不认识计数规则（夹取 / 全 0 能不能发都在纯逻辑里）。 */
  private deliverExpPick(): void {
    if (this.expPick === null) {
      return
    }
    const view = buildExpPick(this.bagResp?.items ?? [], this.expPick.picks)
    this.targets.expPick?.(view, this.expPick.heroName)
  }

  /** 取消：关掉弹层，什么都不发（选择清掉，重开是干净的一份）。 */
  cancelExpPick(): void {
    this.bagPickVersion++
    this.expPick = null
  }

  // ---------- 武将觉醒（V03-d 第二条：一次只吃一块石，所以是单选） ----------

  /**
   * 打开觉醒弹层。候选取手里那份背包，"这一阶认哪块石"取手里那份 `/hero/list` 的两个数 ——
   * 都不额外发请求（武将页上那个「觉醒」按钮只会来自 heroResp，所以它必然已在）。
   */
  async openAwakenPick(heroId: string): Promise<void> {
    if (this.refillLoginPending) return
    const opening = ++this.bagPickVersion
    if (this.bagResp === null) {
      await this.refresh('bag')
      if (opening !== this.bagPickVersion || this.bagResp === null) return
    }
    const hero = this.heroResp?.heroes.find((h) => h.heroId === heroId)
    if (hero === undefined) {
      // 列表里没这个人就弹一个空弹层，比不弹更糟：玩家会以为觉醒线坏了
      return
    }
    this.awakenPick = {
      heroId, heroName: hero.name,
      stage: { awaken: hero.awaken, maxAwaken: hero.maxAwaken }, itemId: null,
    }
    this.deliverAwakenPick()
  }

  /** 选哪块石。**这里不判可用不可用**：判据在纯逻辑里，灰掉的行既点不动也发不出去。 */
  pickAwakenItem(itemId: string): void {
    if (this.awakenPick === null) {
      return
    }
    this.awakenPick = { ...this.awakenPick, itemId }
    this.deliverAwakenPick()
  }

  /**
   * 确认觉醒：只带**选中的那一块**发上去。没选中可用的石就不发
   * （服务端对未知 itemId 一律拒绝，发了只是把一次误点变成一条提示）。
   *
   * <p>提交后即关掉：成功后 `hero` 与 `bag` 都要重读（觉醒阶数与石头余数各在一边）。
   */
  confirmAwakenPick(): Promise<void> {
    const state = this.awakenPick
    if (state === null) {
      return Promise.resolve()
    }
    const view = buildAwakenPick(this.bagResp?.items ?? [], state.stage, state.itemId)
    const itemId = view.selectedItemId
    if (itemId === null) {
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroAwaken, {
      heroId: trackParam(state.heroId), itemId: trackParam(itemId),
      tier: trackParam(state.stage.awaken + 1),
    })
    this.awakenPick = null
    return this.write('hero', this.api.heroAwaken({ heroId: state.heroId, itemId, skillSlot: null }),
      ['hero', 'bag'], undefined, this.inventorySession())
  }

  /** 组装并下发弹层视图（哪块点亮、进度那一行，全在纯逻辑里判）。 */
  private deliverAwakenPick(): void {
    const state = this.awakenPick
    if (state === null) {
      return
    }
    this.targets.awakenPick?.(buildAwakenPick(this.bagResp?.items ?? [], state.stage, state.itemId),
      state.heroName)
  }

  /** 取消：关掉弹层，什么都不发。 */
  cancelAwakenPick(): void {
    this.bagPickVersion++
    this.awakenPick = null
  }

  // ---------- 武将技能（V03-d 最后一条：选一本书，槽位由那本书决定） ----------

  /**
   * 打开技能弹层。候选取手里那份背包，两路技能的当前等级与上限取手里那份 `/hero/list` ——
   * 都不额外发请求（武将页上那个「技能」按钮只会来自 heroResp）。
   */
  async openSkillPick(heroId: string): Promise<void> {
    if (this.refillLoginPending) return
    const opening = ++this.bagPickVersion
    if (this.bagResp === null) {
      await this.refresh('bag')
      if (opening !== this.bagPickVersion || this.bagResp === null) return
    }
    const hero = this.heroResp?.heroes.find((h) => h.heroId === heroId)
    if (hero === undefined) {
      return
    }
    this.skillPick = {
      heroId, heroName: hero.name,
      stage: { mainLevel: hero.mainSkillLevel, subLevel: hero.subSkillLevel, maxLevel: hero.maxSkillLevel },
      itemId: null,
    }
    this.deliverSkillPick()
  }

  /** 选哪本书。**这里不判可用不可用**：判据在纯逻辑里，灰掉的行既点不动也发不出去。 */
  pickSkillItem(itemId: string): void {
    if (this.skillPick === null) {
      return
    }
    this.skillPick = { ...this.skillPick, itemId }
    this.deliverSkillPick()
  }

  /**
   * 确认升技能：`skillSlot` **只从选中的那本书拿**（`effectTarget`）——
   * 客户端先选槽位再挑一本书，就是把自己送进服务端那句"书与槽位不一致"的拒绝里。
   */
  confirmSkillPick(): Promise<void> {
    const state = this.skillPick
    if (state === null) {
      return Promise.resolve()
    }
    const view = buildSkillPick(this.bagResp?.items ?? [], state.stage, state.itemId)
    const itemId = view.selectedItemId
    const slot = view.selectedSlot
    if (itemId === null || slot === null) {
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroSkillUp, {
      heroId: trackParam(state.heroId), itemId: trackParam(itemId), slot: trackParam(slot),
    })
    this.skillPick = null
    return this.write('hero', this.api.heroSkillUp({ heroId: state.heroId, itemId, skillSlot: slot }),
      ['hero', 'bag'], undefined, this.inventorySession())
  }

  /** 组装并下发弹层视图（哪一本点亮、升哪一路，全在纯逻辑里判）。 */
  private deliverSkillPick(): void {
    const state = this.skillPick
    if (state === null) {
      return
    }
    this.targets.skillPick?.(buildSkillPick(this.bagResp?.items ?? [], state.stage, state.itemId),
      state.heroName)
  }

  /** 取消：关掉弹层，什么都不发。 */
  cancelSkillPick(): void {
    this.bagPickVersion++
    this.skillPick = null
  }

  // ---------- 武将碎片合成（V03-d 第六条线：合的是"还没有的武将"，所以入口在页眉、不在行上） ----------

  /**
   * 打开合成弹层。门槛、余额、候选名单全取手里那份 `/hero/list` —— 不额外发请求
   * （入口按钮就在武将页页眉，heroResp 必然已在）。
   *
   * <p><b>为什么这里没有 heroId 参数</b>：合成得到的是玩家**没有**的那个武将，而武将页每一行
   * 都是已有的 —— 从行进出的话第一下就撞上服务端那句"已拥有不能重复合成"。
   */
  async openComposePick(): Promise<void> {
    if (this.refillLoginPending) return
    const opening = ++this.bagPickVersion
    if (this.heroResp === null) {
      await this.refresh('hero')
      if (opening !== this.bagPickVersion) return
    }
    if (this.heroResp === null) {
      // 读不到武将列表就弹一个空弹层，比不弹更糟：玩家会以为合成线坏了
      return
    }
    this.composePick = { heroId: null }
    this.deliverComposePick()
  }

  /** 选哪个武将。**这里不判够不够**：判据在纯逻辑里，灰掉的行既点不动也发不出去。 */
  pickComposeHero(heroId: string): void {
    if (this.composePick === null) {
      return
    }
    this.composePick = { heroId }
    this.deliverComposePick()
  }

  /**
   * 确认合成：只带**选中的那个武将**发上去。碎片不够的那一行压根发不出去 ——
   * 服务端按 hero_rarity 扣碎片、扣不动就拒绝，客户端不该把一次误点变成一条拒绝提示。
   *
   * <p>成功后 `hero` 与 `bag` 都要重读：新武将进名册、碎片从背包扣，一边一样。
   */
  confirmComposePick(): Promise<void> {
    const state = this.composePick
    if (state === null) {
      return Promise.resolve()
    }
    const view = buildComposeView(this.heroResp?.fragments ?? [], state.heroId)
    const heroId = view.selectedHeroId
    if (heroId === null) {
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroCompose, { heroId: trackParam(heroId) })
    this.composePick = null
    return this.write('hero', this.api.heroCompose({ heroId }), ['hero', 'bag'], undefined, this.inventorySession())
  }

  /** 组装并下发弹层视图（够不够、键上写什么，全在纯逻辑里判）。 */
  private deliverComposePick(): void {
    const resp = this.heroResp
    if (this.composePick === null || resp === null) {
      return
    }
    this.targets.composePick?.(buildComposeView(resp.fragments, this.composePick.heroId),
      buildHeroPanel(resp).fragmentTexts)
  }

  /** 取消：关掉弹层，什么都不发。 */
  cancelComposePick(): void {
    this.bagPickVersion++
    this.composePick = null
  }

  // ---------- 编队编辑（B06 §4：三套预设 × 每队三人；`/hero/lineup` 此前生产零调用点） ----------

  /**
   * 打开某一队的编辑器。槽位从手里那份 `/hero/list` 的 `lineups` 起步 ——
   * 编队行本来就是从那份响应画出来的，再拉一次只是多一个请求与一次不一致的机会。
   */
  async openLineupEdit(presetIndex: number): Promise<void> {
    if (this.heroResp === null) {
      await this.refresh('hero')
    }
    const resp = this.heroResp
    if (resp === null) {
      return
    }
    const lineup = resp.lineups.find((row) => row.presetIndex === presetIndex)
    this.lineupEdit = {
      presetIndex,
      slots: {
        main: lineup?.main ?? null,
        sub1: lineup?.sub1 ?? null,
        sub2: lineup?.sub2 ?? null,
      },
      pickingSlot: null,
    }
    this.deliverLineupEdit()
  }

  /** 点某一槽 = 要换这一槽的人。名单由纯逻辑出（谁灰、为什么灰、谁在别的队）。 */
  pickLineupSlot(slot: LineupSlot): void {
    if (this.lineupEdit === null) {
      return
    }
    this.lineupEdit = { ...this.lineupEdit, pickingSlot: slot }
    this.deliverLineupEdit()
  }

  /** 换上新选的人（只改编辑中的槽位，**不发请求**：编队是"改完一起提交"的动作）。 */
  chooseLineupHero(heroId: string): void {
    const state = this.lineupEdit
    if (state === null || state.pickingSlot === null) {
      return
    }
    this.lineupEdit = {
      ...state,
      slots: { ...state.slots, [state.pickingSlot]: heroId },
      pickingSlot: null,
    }
    this.deliverLineupEdit()
  }

  /** 清空正在选的那一槽（服务端接受 null = 这一位没人）。 */
  clearLineupSlot(): void {
    const state = this.lineupEdit
    if (state === null || state.pickingSlot === null) {
      return
    }
    this.lineupEdit = {
      ...state,
      slots: { ...state.slots, [state.pickingSlot]: null },
      pickingSlot: null,
    }
    this.deliverLineupEdit()
  }

  /**
   * 保存这一队：一次发出三槽的最终状态。
   *
   * <p>**逐次换人不逐次发**：每换一次就发一次的后果是中途失败时存档停在"半支队"，
   * 而玩家以为保存过了。发不出去的那两种（名册没读到 / 选的人不在名册里）只说理由，不发。
   */
  saveLineup(): Promise<void> {
    const state = this.lineupEdit
    const resp = this.heroResp
    if (state === null || resp === null) {
      return Promise.resolve()
    }
    const view = buildLineupEdit(resp.heroes, resp.lineups, state.presetIndex,
      state.slots, state.pickingSlot)
    if (!view.canSave) {
      this.rejectNeeds('hero', view.saveText)
      return Promise.resolve()
    }
    this.track(TRACK_EVENTS.heroLineupSave, {
      presetIndex: trackParam(String(state.presetIndex)),
      main: trackParam(state.slots.main ?? ''),
      sub1: trackParam(state.slots.sub1 ?? ''),
      sub2: trackParam(state.slots.sub2 ?? ''),
    })
    this.lineupEdit = null
    return this.write('hero',
      this.api.heroSetLineup(lineupBody(state.presetIndex, state.slots)), ['hero'])
  }

  /** 取消：关掉编辑器。编辑中的槽位随之丢弃（没保存过就不该有任何东西被改）。 */
  cancelLineupEdit(): void {
    this.lineupEdit = null
  }

  /** 组装并下发编队编辑视图。 */
  private deliverLineupEdit(): void {
    const state = this.lineupEdit
    const resp = this.heroResp
    if (state === null || resp === null) {
      return
    }
    this.targets.lineupEdit?.(buildLineupEdit(resp.heroes, resp.lineups,
      state.presetIndex, state.slots, state.pickingSlot))
  }

  // ---------- 抽卡（B06 §2 抽取与 §6 合规公示；公示那半在 scene/GachaDisclosureView） ----------

  /**
   * 打开抽卡面板。卡池与两份余额各存一份快照，缺哪一份补哪一份 ——
   * 首屏预拉通常已经带着 bag 与 resources，所以正常路径这里是**零额外请求**。
   */
  async openGacha(): Promise<void> {
    if (this.refillLoginPending) return
    const current = this.inventorySession()
    if (this.gachaResp === null || this.gachaNeedsPools) {
      await this.refresh('gacha')
      if (!current()) return
    }
    if (this.resourceResp === null) {
      await this.refresh('resources')
      if (!current()) return
    }
    if (this.bagResp === null) {
      await this.refresh('bag')
      if (!current()) return
    }
    this.deliverGacha()
  }

  /** 换选中哪个池：只重画，不发请求（概率那一屏走「概率公示」，是另一次读）。 */
  selectGachaPool(poolId: string): void {
    if (this.gachaBusy || !this.gachaResp?.pools.some(pool => pool.poolId === poolId)) return
    if (this.disclosurePoolId !== null && poolId !== this.disclosurePoolId) this.closeGachaProbability()
    this.gachaPoolId = poolId
    this.gachaNotice = null
    this.deliverGacha()
  }

  /**
   * 抽一次 / 抽十次。
   *
   * <p><b>灰掉的键不发请求</b>：抽满与余额不足这两种情况服务端都算好了理由，
   * 客户端把同一句原样说出来即可（与商店那条纪律同一句），发一次只是多一条拒绝日志。
   *
   * <p><b>失败的理由要进面板</b>，不能只进 console：抽卡是花钱的动作，"为什么没抽成"
   * 玩家必须看得见 —— 而 `write` 的统一出口只到 `targets.error`（那里是 console.warn）。
   * 成功后重拉四样：卡池（已抽次数变了）、武将（新将进名册）、背包与资源（扣的与转的各在一边）。
   */
  async drawGacha(count: number): Promise<void> {
    if (this.refillLoginPending || this.gachaBusy || this.gachaNeedsPools) return
    const current = this.inventorySession()
    const resp = this.gachaResp
    if (resp === null) {
      this.rejectNeeds('gacha', '卡池还没拉回来，稍后再试')
      return
    }
    const view = buildGachaPanel(resp.pools, this.gachaBalances(), this.gachaPoolId)
    const row = view.selected
    if (row === null) {
      this.rejectNeeds('gacha', '先选一个卡池')
      return
    }
    const reason = count === TEN_DRAW_COUNT ? row.tenReason : row.onceReason
    if (reason !== null) {
      this.rejectNeeds('gacha', reason)
      return
    }
    // 两次点击会生成两个不同的幂等键。直到扣费和限额查回前，只允许一笔在途。
    this.gachaBusy = true
    try {
      this.deliverGacha()
      if (!current()) return
      this.track(TRACK_EVENTS.gachaDraw, {
        poolId: trackParam(row.poolId), count: trackParam(String(count)),
      })
      const outcome = await this.api.gachaDraw({ poolId: row.poolId, count })
      if (!current()) return
      if (outcome.kind === 'ok') {
        this.gachaLast = outcome.data
        this.gachaNotice = null
      } else {
        // 重复键只表示服务端已占用该键。detail 可能含请求或道具标识，不直接展示。
        const uncertain = outcome.kind === 'network' || outcome.code === 1002
        this.gachaNotice = uncertain ? '抽取结果未确认，请核对抽取记录' : outcome.msg
        this.say('gacha', outcome, this.gachaNotice)
        if (!current() || !uncertain) return
        this.gachaLast = null
      }
      // 旧读即使在补读失败后才返回，也不能恢复抽前的额度或余额。
      this.gachaRead++
      this.gachaNeedsPools = true
      this.bagReadVersion++
      this.bagResp = null
      this.balanceVersion++
      this.resourceResp = null
      await this.refresh('hero', 'bag', 'resources', 'reddot', 'gacha')
    } finally {
      if (current()) {
        this.gachaBusy = false
        this.deliverGacha()
      }
    }
  }

  /** 抽卡面板比余额要的那两份快照。缺哪份就是真没读到，纯逻辑会写成"余额还没读到"。 */
  private gachaBalances(): GachaBalances {
    return {
      resources: this.resourceResp?.resources ?? [],
      items: this.bagResp?.items ?? null,
      blocked: this.gachaNeedsPools ? '卡池待刷新，请重新打开招募' : this.gachaBusy ? '抽取处理中' : null,
    }
  }

  private selectedGachaPool(): string | null {
    if (!this.gachaResp) return null
    return buildGachaPanel(this.gachaResp.pools, this.gachaBalances(), this.gachaPoolId).selectedPoolId
  }

  /**
   * 拉选中那个池的概率公示并交给合规那一屏（B06 §6：原文呈现，不得删减或折叠）。
   *
   * <p>每次点都拉而不是缓存：公示数字是"服务端此刻怎么说"，缓存到热更之后就会与
   * 真实掉率脱节 —— 而脱节的公示是要被追责的那一份。
   */
  async openGachaProbability(): Promise<void> {
    if (this.refillLoginPending) return
    if (this.gachaResp === null) {
      this.rejectNeeds('gacha', '卡池还没拉回来，稍后再试')
      return
    }
    const poolId = this.selectedGachaPool()
    if (poolId === null) {
      this.rejectNeeds('gacha', '没有可公示的卡池')
      return
    }
    const epoch = ++this.disclosureEpoch
    this.disclosurePoolId = poolId
    const outcome = await this.api.gachaProbability(poolId)
    // 先过滤迟到的成功和错误，再检查本次响应本身是否串池。
    if (epoch !== this.disclosureEpoch) return
    if (outcome.kind !== 'ok') {
      this.say('gacha', outcome)
      return
    }
    const invalid = '概率公示数据异常，请重新查看'
    if (outcome.data?.poolId !== poolId) {
      this.rejectNeeds('gacha', invalid)
      return
    }
    let disclosure: GachaDisclosure
    try {
      disclosure = buildDisclosure(outcome.data)
    } catch {
      // 校验异常包含内部池标识和原始字段，不能直接显示给玩家。
      this.rejectNeeds('gacha', invalid)
      return
    }
    this.targets.gachaDisclosure?.(disclosure)
  }

  closeGachaProbability(): void {
    this.disclosureEpoch++
    this.disclosurePoolId = null
    this.targets.gachaDisclosureClosed?.()
  }

  /**
   * 打开「抽取记录」（B15 §三 合规三件套的第三件：最近 N 次可查）。
   *
   * <p><b>每次打开都重拉</b>：它要答的问题是"我刚抽的那一枪在不在"，缓存一份就会漏掉刚抽的那次。
   * 翻页只重画不重拉 —— 服务端给的是完整窗口（最近 50 条），翻页是本地切段。
   */
  async openGachaHistory(): Promise<void> {
    if (this.refillLoginPending) return
    const epoch = ++this.gachaHistoryEpoch
    const outcome = await this.api.gachaHistory()
    // 关闭、离开招募或重开后，旧请求的成功和错误都不能再操作当前页面。
    if (epoch !== this.gachaHistoryEpoch) return
    if (outcome.kind !== 'ok') {
      this.rejectNeeds('gacha', AppRoot.reason(outcome))
      return
    }
    this.gachaHistoryPage = 0
    this.gachaHistoryResp = outcome.data
    this.deliverGachaHistory()
  }

  closeGachaHistory(): void {
    this.gachaHistoryEpoch++
    this.gachaHistoryResp = null
    this.gachaHistory = null
    this.gachaHistoryPage = 0
    this.targets.gachaHistoryClosed?.()
  }

  /** 翻页：只重画不重拉。页码越界由数据层夹回，这里不做第二遍判定。 */
  turnGachaHistoryPage(delta: number): void {
    const view = this.gachaHistory
    if (view === null) {
      return
    }
    this.gachaHistoryPage = view.page + delta
    this.deliverGachaHistory()
  }

  /**
   * 组装并递一次记录页。
   *
   * <p>名字表来自**随行下发的那两份**（`/gacha/pools` 与 `/hero/list`）：记录里只有
   * `poolId` / `heroId`，客户端没有 gacha 表也没有 hero 表，自己拼名字会在表改名之后对玩家说谎
   * （#255 建筑名 / #268 资源名 / #303 兵种名那一族）。
   */
  private deliverGachaHistory(): void {
    const resp = this.gachaHistoryResp
    if (resp === null) {
      return
    }
    const view = buildGachaHistory(resp, {
      poolNames: new Map((this.gachaResp?.pools ?? []).map(pool => [pool.poolId, pool.name])),
      heroNames: new Map((this.heroResp?.heroes ?? []).map(hero => [hero.heroId, hero.name])),
    }, this.gachaHistoryPage)
    this.gachaHistory = view
    this.gachaHistoryPage = view.page
    this.targets.gachaHistory?.(view)
  }

  // ---------- 国家（V13-S1 · B13：入籍 + 国库） ----------

  /**
   * 打开国家面板。每次都重拉：国家身份、官员、国库余额与流水都是会变的（周税惰性结清、别人也在花钱），
   * 拿缓存会让玩家照着一份过期的账做决定。
   *
   * <p>**"不在任何国家"走的是正常路径**：13000 `NATION_NOT_FOUND` 被折成 `nationResp = null`，
   * 与网络失败严格分开 —— 后者要提示重试，前者是面板的起点。
   */
  async openNation(): Promise<boolean> {
    this.nationNotice = null
    return this.refreshNation()
  }

  private captureNationContext(): NationReadContext {
    return { session: this.refillSession, lifecycle: this.nationLifecycle,
      sequence: this.nationReadSequence, capitalRevision: this.nationCapitalRevision }
  }

  private isNationLifecycleCurrent(context: NationReadContext): boolean {
    return context.session === this.refillSession && context.lifecycle === this.nationLifecycle
  }

  private isNationReadCurrent(context: NationReadContext): boolean {
    return this.isNationLifecycleCurrent(context) && context.sequence === this.nationReadSequence
      && context.capitalRevision === this.nationCapitalRevision
  }

  /** 登录、离开或解散结束旧生命周期；缓存与在途任务都不能带到下一次入国。 */
  private invalidateNationReads(): void {
    this.nationLifecycle++
    this.nationReadSequence++
    this.nationRefreshTask = null
    this.nationResp = null
    this.nationTreasuryResp = null
    this.nationWarResp = null
    this.nationWarCooldowns = null
    this.nationTechResp = null
    this.nationPolicyResp = null
    this.nationRelations = null
    this.nationCandidates = []
    this.nationPayeesLoaded = false
    this.permissions = withoutNationPermissions(this.permissions)
    this.nationNotice = null
    this.nationNoticeTone = 'warn'
  }

  private refreshNation(): Promise<boolean> {
    this.nationReadSequence++
    const context = this.captureNationContext()
    const task = this.readNation(context)
    this.nationRefreshTask = { context, task }
    return task
  }

  /** 只跟随同生命周期中严格较新的完整读取；绝不等待自己或已作废的任务。 */
  private followNationRead(context: NationReadContext): Promise<boolean> {
    if (!this.isNationLifecycleCurrent(context)) return Promise.resolve(false)
    if (context.capitalRevision !== this.nationCapitalRevision) return this.refreshNation()
    const latest = this.nationRefreshTask
    return latest !== null && latest.context.sequence > context.sequence
      && this.isNationReadCurrent(latest.context) ? latest.task : Promise.resolve(false)
  }

  private async readNation(context: NationReadContext): Promise<boolean> {
    const view = await this.api.nationView()
    if (!this.isNationReadCurrent(context)) return this.followNationRead(context)
    if (view.kind === 'ok') {
      this.nationResp = view.data
    } else if (view.kind === 'biz' && view.code === AppRoot.NATION_NOT_FOUND) {
      this.nationResp = null
    } else {
      // 读不到身份就不能画面板：宁可说一句"这次没读到"，也不要画一份"你没有国家"的假面板
      this.rejectNeeds('nation', AppRoot.reason(view))
      return false
    }
    this.nationTreasuryResp = null
    if (this.nationResp !== null) {
      // 在国里才读国库：不在国里发这一枪只会换一个同义的错误码回来
      const treasury = await this.api.nationTreasury()
      if (!this.isNationReadCurrent(context)) return this.followNationRead(context)
      if (treasury.kind === 'ok') {
        this.nationTreasuryResp = treasury.data
      } else {
        this.say('nation', treasury)
      }
      // 国家层的权限位（V13-d：灰键的权威来源）。**只有在国里才有意义**，
      // 所以与国库一起在这一支里拉，而不是并进进社交页那次 pullSocialGates
      await this.loadNationPermissions(context)
      if (!this.isNationReadCurrent(context)) return this.followNationRead(context)
      // 国战状态：轻量读（一次内存/库读，顺带惰性结算到期的那一场）。**只在国里拉** ——
      // 不在国里时那一页根本不画（sections 为 null），发了只是换一个没人看的响应回来。
      await this.loadNationWar(context)
    } else {
      // 不在国里：把上一次那份清掉。留着就是让一个已经离开的国家继续授权
      this.permissions = withoutNationPermissions(this.permissions)
      await this.loadNationCandidates(context)
    }
    if (!this.isNationReadCurrent(context)) return this.followNationRead(context)
    this.deliverNation()
    return true
  }

  /**
   * 拉一次国家层的权限码（`GET /social/permissions?scope=NATION`）。
   *
   * <p>失败时**把 `nationLoaded` 留在 false**：面板据此把三颗键画成"权限还没读到"，
   * 而不是画成"你不能" —— 一次读失败被说成身份结论，玩家会去申请升职。
   */
  private async loadNationPermissions(context: NationReadContext): Promise<void> {
    const outcome = await this.api.socialPermissions('NATION')
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.permissions = withoutNationPermissions(this.permissions)
      this.say('nation', outcome)
      return
    }
    this.permissions = withPermissionScope(this.permissions, 'NATION',
      outcome.data.permissions, outcome.data.role, false)
  }

  /**
   * 可加入的国家列表。
   *
   * <p><b>服务端没有 `/nation/list` 这个端点**（B13 交付的只有 found/join/leave/disband/appoint/
   * diplomacy/view/treasury/…），所以候选名单取自**国家榜**（`GET /rank/list?type=NATION`）：
   * 那一栏的 `id` 就是 nationId、`name` 就是国名，两样都是服务端下发的 ——
   * 客户端一份表都不用抄（红线：不抄配置表）。"榜上有的国家"不等于"全部国家"，
   * 面板据此写「不是全部」。
   */
  /**
   * 重新读一次关系表。**宣战之后必须调**：宣战会把对目标国那一行置成 HOSTILE，
   * 而国战状态里没有关系表 —— 不重读的话玩家切到外交页看到的还是旧关系。
   * 失败时**不清空手里那一份**（与科技/国策同一条纪律）。
   */
  private async reloadNationRelations(context: NationReadContext): Promise<void> {
    const outcome = await this.api.nationRelations()
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationRelations = outcome.data.allRelations
    }
  }

  private async loadNationCandidates(context: NationReadContext): Promise<void> {
    const outcome = await this.api.rankList('NATION', 1, AppRoot.NATION_CANDIDATE_ROWS)
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationCandidates = outcome.data.entries.map(entry => ({
        nationId: entry.id, name: entry.name,
      }))
    } else {
      this.nationCandidates = []
      this.say('nation', outcome)
    }
  }

  /**
   * 建国。
   *
   * <p>三条前置（主城 16 级 / 开服 D14 / 在某联盟中）全在服务端判，协议里也没有
   * 「我已满足前置」这种字段 —— 所以客户端不预判，被拒时把服务端那句 `detail` 原样显示。
   */
  async foundNation(name: string, capitalX: number, capitalY: number): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.foundNation({ name, capitalX, capitalY })
    if (!this.isNationLifecycleCurrent(context)) return
    this.track(TRACK_EVENTS.nationFound)
    if (outcome.kind !== 'ok') {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    const accepted = await this.acceptNationView(outcome.data, context)
    if (accepted === null || !this.isNationReadCurrent(accepted)) return
    await this.reloadNationTreasury(accepted)
    if (!this.isNationReadCurrent(accepted)) return
    this.nationNotice = `已建国：${outcome.data.nation.name}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  async migrateNationCapital(x: number, y: number): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.migrateNationCapital({ x, y })
    if (!this.isNationLifecycleCurrent(context)) return
    this.track(TRACK_EVENTS.nationMigrate)
    const uncertain = outcome.kind === 'network' || (outcome.kind === 'biz' && outcome.code === 1002)
    if (outcome.kind !== 'ok' && !uncertain) {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.nationNoticeTone = 'warn'
      this.deliverNation()
      return
    }
    // 响应时间不是都城版本，写请求结束后重新读取并隔离旧响应。
    this.nationCapitalRevision += 1
    const refresh = this.refreshNation()
    const refreshedContext = this.captureNationContext()
    const refreshed = await refresh
    if (!this.isNationReadCurrent(refreshedContext)) return
    if (uncertain) {
      this.nationNotice = refreshed
        ? '迁都结果未确认，已刷新国家状态，请核对当前都城后再决定是否重试'
        : '迁都结果未确认，暂时无法核实国家状态，请恢复连接后重新打开国家面板'
      this.nationNoticeTone = 'warn'
    } else if (!refreshed) {
      this.nationNotice = '迁都已完成，但国家状态暂未刷新，请重新打开国家面板'
      this.nationNoticeTone = 'warn'
    } else if (outcome.kind === 'ok') {
      const current = this.nationResp?.nation
      this.nationNotice = current?.nationId === outcome.data.nationId
        ? `迁都已完成，当前都城：${current.capitalX}, ${current.capitalY}`
        : '迁都已完成，已刷新当前国家状态'
      this.nationNoticeTone = 'ok'
    }
    this.deliverNation()
  }

  /** 联盟入籍。能不能加入（冷却 / 名额 / 是否已属他国）由服务端判，拒绝理由原样显示。 */
  async joinNation(nationId: string): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.joinNation({ nationId })
    if (!this.isNationLifecycleCurrent(context)) return
    this.track(TRACK_EVENTS.nationJoin, { scope: 'ALLIANCE' })
    if (outcome.kind !== 'ok') {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    const accepted = await this.acceptNationView(outcome.data, context)
    if (accepted === null || !this.isNationReadCurrent(accepted)) return
    await this.reloadNationTreasury(accepted)
    if (!this.isNationReadCurrent(accepted)) return
    this.nationNotice = `已加入 ${outcome.data.nation.name}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /**
   * 退出国家。
   *
   * <p>响应只回"什么时候能再入籍"，所以**清掉手里那份国家视图** ——
   * 留着它会让面板继续画一个我已经被踢出国的国家（下一读才回 13000）。
   * 冷却到期时刻由服务端下发，客户端不自己加 24 小时。
   */
  async leaveNation(): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.leaveNation()
    if (!this.isNationLifecycleCurrent(context)) return
    // 埋点打在**这一枪**上，不在共用的收尾里：`recordLeave` 只是复用响应形状的那段收尾，
    // 意图的位置要落在"玩家按了退国"的方法上（`check-track-coverage` 也是这么判的）
    this.track(TRACK_EVENTS.nationLeave)
    if (outcome.kind !== 'ok') {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.recordLeave(outcome.data)
  }

  /** 解散国家。同上：回的是审计四件套，**没有国家视图可留**。 */
  async disbandNation(): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.disbandNation()
    if (!this.isNationLifecycleCurrent(context)) return
    this.track(TRACK_EVENTS.nationDisband)
    if (outcome.kind !== 'ok') {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.invalidateNationReads()
    this.nationNotice = `${outcome.data.nationName} 已解散：`
      + `${outcome.data.memberAllianceCount} 个成员联盟进入入籍冷却，`
      + `核销国库 ${amountText(outcome.data.treasuryWrittenOff)}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /** 退国成功后的收尾：清掉手里那份国家视图（下一读才回 13000），并把冷却提示摆出来。 */
  private recordLeave(resp: NationLeaveResp): void {
    this.invalidateNationReads()
    this.nationNotice = `已退出 ${resp.nationName}：${cooldownText(resp.cooldownUntil, resp.serverNow)}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /**
   * 国库支出。
   *
   * <p>**两种失败是两个错误码，客户端不合成一句话**：13010 余额不足（下一步是等进钱）、
   * 13011 超本周限额（下一步是等下周额度刷新）。合成一句"国库不够"会让玩家做错那一步。
   */
  async spendTreasury(draft: SpendDraft): Promise<void> {
    // 落点是枚举（`TreasuryPayeeType` / `TreasurySink`），而表单那侧是展示态的 string ——
    // 这里做一次**词面**收窄：选项只有那两个 sink（`spendSinkOptions` 给的），别的值一律不成立。
    // 写成 `as TreasurySink` 的话，协议将来多一个用途就会静默地按错的发出去。
    const sink = draft.payeeType === 'SINK' && (draft.sink === 'NATIONAL_TECH' || draft.sink === 'WAR_BOOST')
      ? draft.sink
      : null
    if (draft.payeeType === 'SINK' && sink === null) {
      this.nationNotice = '先选一个消耗性用途'
      this.deliverNation()
      return
    }
    const context = this.captureNationContext()
    const outcome = await this.api.spendTreasury({
      amount: draft.amount,
      reason: draft.reason,
      payeeType: draft.payeeType,
      payeeId: draft.payeeType === 'PLAYER' ? draft.payeeId : null,
      sink,
    })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.track(TRACK_EVENTS.treasurySpend, {
      payeeType: draft.payeeType,
      amount: String(draft.amount),
    })
    this.nationNotice = `已支出 ${amountText(outcome.data.amount)}，国库余额 ${amountText(outcome.data.balance)}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    await this.reloadNationTreasury(context)
    if (!this.isNationReadCurrent(context)) return
    this.deliverNation()
  }

  /**
   * 拉一次可收款的成员名单（`PLAYER` 落点专用）。
   *
   * <p>用手里那份联盟成员 diff（`/alliance/sync` 已经推过的），**不额外发请求** ——
   * 国库只能发给本盟成员，而本盟名单社交页一直在维护。
   */
  requestNationPayees(): void {
    this.nationPayeesLoaded = true
    this.targets.nationPayees?.(this.allianceMembers.map(member => ({ id: member.id, name: member.name })))
  }

  /** 名单还没拉过时点「发给成员」会来这么一下：社交页打开过就一定拉过一次，这里不重复。 */
  get nationPayeesReady(): boolean {
    return this.nationPayeesLoaded
  }

  /** 国库那一块单独重拉（写操作之后要看到最新余额与流水）。 */
  private async reloadNationTreasury(context: NationReadContext): Promise<void> {
    if (!this.isNationReadCurrent(context)) return
    if (this.nationResp === null) {
      this.nationTreasuryResp = null
      return
    }
    const treasury = await this.api.nationTreasury()
    if (!this.isNationReadCurrent(context)) return
    if (treasury.kind === 'ok') {
      this.nationTreasuryResp = treasury.data
    } else {
      this.say('nation', treasury)
    }
  }

  /** 写回执也受读取代次约束：旧完整快照不能覆盖后来一次 openNation。 */
  private async acceptNationView(view: NationResp, context: NationReadContext): Promise<NationReadContext | null> {
    if (!this.isNationLifecycleCurrent(context)) return null
    if (!this.isNationReadCurrent(context)) {
      const refresh = this.refreshNation()
      const refreshedContext = this.captureNationContext()
      const refreshed = await refresh
      return refreshed && this.isNationReadCurrent(refreshedContext) ? refreshedContext : null
    }
    // 接受写回执后，之前尚未完成的读取也必须作废，不能再盖回旧快照。
    this.nationReadSequence++
    this.nationRefreshTask = null
    this.nationResp = view
    return this.captureNationContext()
  }

  /**
   * 组装并递一次国家面板。
   *
   * <p>成员名表来自**手里那份联盟成员 diff**（id → 昵称）：国库流水里的"谁做的 / 支给谁"只有
   * 玩家 id，客户端不印裸 id（同 #255 建筑名 / #268 资源名那一族）。
   */
  private deliverNation(): void {
    const members = this.allianceMembers.map(member => ({ id: member.id, name: member.name }))
    const view = buildNationPanel({
      nation: this.nationResp?.nation ?? null,
      treasury: this.nationTreasuryResp,
      candidates: this.nationCandidates,
      playerId: this.playerId ?? '',
      memberNames: new Map(members.map(member => [member.id, member.name])),
      notice: this.nationNotice,
      noticeTone: this.nationNoticeTone,
      permissions: this.permissions.nation,
      permissionsLoaded: this.permissions.nationLoaded,
      tab: this.nationTab,
      sections: buildNationSections(this.nationTechResp, this.nationRelations,
        this.nationCandidates, members, this.permissions.nation, this.permissions.nationLoaded,
        this.nationPolicyPanel(), this.nationWarResp, this.nationWarCooldowns),
    })
    this.targets.nation?.(view)
  }

  /**
   * 国策那一页的视图模型。
   *
   * <p><b>「没拉过」与「拉到了」要能分开</b>：拉之前给 null，面板说「这一次没拉到」；
   * 拉到了而本轮一条提案都没有，给的是「本轮还没有提案」。
   * 两者混成同一个空面板，玩家会以为这个国家没有国策可议。
   */
  private nationPolicyPanel(): PolicyPanel | null {
    const resp = this.nationPolicyResp
    if (resp === null) {
      return null
    }
    return buildPolicyPanel(resp, this.playerId ?? '')
  }

  // ---------- 国家 S2：页签 + 科技 / 外交 / 任命 ----------

  /**
   * 切页签。
   *
   * <p><b>每次切都重拉当前那一份</b>：国家等级、官员、国库余额与关系都一直在变
   * （周税惰性结清、别人也在花钱与改关系），拿缓存会让玩家照着一份过期的账做决定。
   *
   * <p>切到「科技」时才发 `/nation/tech` 那���枪 —— 打开面板不预拉它：
   * 那是这一屏里最贵的一份，而大多数玩家只是来看一眼国库。
   */
  async selectNationTab(tab: NationTabKey): Promise<void> {
    const context = this.captureNationContext()
    this.nationTab = tab
    this.nationNotice = null
    if (tab === 'TECH' && this.nationTechResp === null && this.nationResp !== null) {
      await this.loadNationTech(context)
      if (!this.isNationReadCurrent(context)) return
    }
    if (tab === 'DIPLO') {
      // 外交页每次切都重读一次关系表：**别的写入也会改它**（宣战把目标国置 HOSTILE、
      // 对方亡国会把它从表里去掉），只靠写口回的那一份会旧。
      await this.reloadNationRelations(context)
      if (!this.isNationReadCurrent(context)) return
    }
    if ((tab === 'DIPLO' || tab === 'WAR') && this.nationCandidates.length === 0) {
      // 外交页与国战页的候选目标都来自国家榜（服务端没有"列出全部国家"的端点）：
      // 国战页也要它 —— 宣战要选一个国家，而候选从同一次读里来（不另开一个口）
      await this.loadNationCandidates(context)
      if (!this.isNationReadCurrent(context)) return
    }
    // 国策页**每次切都重拉**：轮次是在服务端惰性推进的，而投票窗只有 24 小时 ——
    // 拿缓存的话玩家会在窗口已经关掉的屏上点「赞成」，点回去才被拒。
    if (tab === 'POLICY' && this.nationResp !== null) {
      await this.loadNationPolicy(context)
      if (!this.isNationReadCurrent(context)) return
    }
    // 国战页**每次切都重拉**（与国策同一条理由，而且更硬）：读这一下顺带把到期的仗结算掉，
    // 剩余时间也是服务端在那一次读里现算的 —— 拿缓存会让玩家盯着一份停住的时间。
    if (tab === 'WAR' && this.nationResp !== null) {
      await this.loadNationWar(context)
      if (!this.isNationReadCurrent(context)) return
    }
    this.deliverNation()
  }

  /** 拉一次国策轮次。失败时理由进 notice，**不清空手里那一份**（与科技同一条纪律）。 */
  private async loadNationPolicy(context: NationReadContext): Promise<void> {
    const outcome = await this.api.nationPolicy()
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationPolicyResp = outcome.data
      return
    }
    this.nationPolicyResp = null
    this.nationNotice = AppRoot.reason(outcome)
    this.nationNoticeTone = 'warn'
  }

  /**
   * 提案。
   *
   * <p>回执带整份轮次视图，所以**不再多发一次查询** —— 多发一次就会看到两个时刻的数
   * （提案刚被投掉、面板还挂着上一份）。
   */
  async proposeNationPolicy(policyId: string): Promise<void> {
    if (this.nationPolicyResp === null) {
      return
    }
    const context = this.captureNationContext()
    const outcome = await this.api.proposeNationPolicy({ policyId })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationPolicyResp = outcome.data.round
      const name = outcome.data.round.policies.find(p => p.policyId === policyId)?.name ?? '那一条国策'
      this.nationNotice = `已把「${name}」放进本轮提案，等开票`
      this.nationNoticeTone = 'ok'
      this.track(TRACK_EVENTS.nationPolicyPropose, { policy: policyId })
    } else {
      this.nationNotice = AppRoot.reason(outcome)
      this.nationNoticeTone = 'warn'
    }
    this.deliverNation()
  }

  /**
   * 投票。
   *
   * <p><b>不做本地乐观更新</b>：票数与参与者名单都从服务端那一份账本算出来，
   * 本地先把数字 +1 的话，屏上会出现「赞成了但名单里没有我」的那一刻。
   */
  async voteNationPolicy(proposalId: string, support: boolean): Promise<void> {
    if (this.nationPolicyResp === null) {
      return
    }
    const context = this.captureNationContext()
    const outcome = await this.api.voteNationPolicy({ proposalId, support })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationPolicyResp = outcome.data.round
      this.nationNotice = support ? '已投赞成' : '已投反对'
      this.nationNoticeTone = 'ok'
      this.track(TRACK_EVENTS.nationPolicyVote, { support: support ? 'yes' : 'no' })
    } else {
      this.nationNotice = AppRoot.reason(outcome)
      this.nationNoticeTone = 'warn'
    }
    this.deliverNation()
  }

  /** 拉一次国家科技。失败时理由进 notice，**不清空手里那一份**（与榜/赛季同一条纪律）。 */
  /**
   * 拉一次国战状态。失败时理由进 notice，**不清空手里那一份**（与科技同一条纪律）。
   */
  private async loadNationWar(context: NationReadContext): Promise<void> {
    const outcome = await this.api.warStatus()
    if (!this.isNationReadCurrent(context)) return
    // 冷却表与国战态一起拉：面板上"哪些目标现在不能打"与"这一场打到哪一步"是同一屏的两半，
    // 分两次到会让玩家看到半截（例如目标已经灰了而参战方那一块还是旧的）
    const cd = await this.api.warCooldowns()
    if (!this.isNationReadCurrent(context)) return
    if (cd.kind === 'ok') {
      this.nationWarCooldowns = cd.data
    }
    if (outcome.kind === 'ok') {
      this.nationWarResp = outcome.data
      return
    }
    this.nationWarResp = null
    this.nationNotice = AppRoot.reason(outcome)
    this.nationNoticeTone = 'warn'
  }

  private async loadNationTech(context: NationReadContext): Promise<void> {
    const outcome = await this.api.nationTech()
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind === 'ok') {
      this.nationTechResp = outcome.data
      return
    }
    this.nationTechResp = null
    this.nationNotice = AppRoot.reason(outcome)
    this.say('nation', outcome)
  }

  /**
   * 研究一级国家科技（国库出资）。
   *
   * <p>成功后**立刻重拉科技表**：等级、下一级花费与国库余额全变了，
   * 而这三样都由服务端算 —— 客户端改一个 `level + 1` 就是第二个家（#281 那一族）。
   */
  async researchNationTech(techId: string): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.researchNationTech({ techId })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.track(TRACK_EVENTS.nationTechResearch, {
      techId,
      cost: String(outcome.data.costTreasury),
    })
    // **说行名不说 techId**：行 id 是 `nation_tech_wood` 这种内部值，印上玩家面就是
    // 「不许把内部 id / 枚举原文印给玩家」那条红线（S1 的国库流水已经栽过一次）。
    // 名字从刚拉的那份科技表里按 id 取 —— 服务端下发的，客户端不自己拼。
    const techName = this.nationTechResp?.techs.find(tech => tech.techId === techId)?.name ?? '那一行'
    this.nationNotice = `研究完成：${techName} 到 Lv${outcome.data.level}，`
      + `花掉 ${amountText(outcome.data.costTreasury)}，国库剩 ${amountText(outcome.data.treasuryAfter)}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    await this.loadNationTech(context)
    if (!this.isNationReadCurrent(context)) return
    await this.reloadNationTreasury(context)
    if (!this.isNationReadCurrent(context)) return
    this.deliverNation()
  }

  /**
   * 变更与另一个国家的外交关系。
   *
   * <p>**成功后整张关系表换掉**（`allRelations` 是变更之后那张全表），
   * 于是第一次打完交道之后，这一页就能显示"与所有国家现在各是什么关系"。
   */
  /**
   * 宣战（B13 §一 §7 的开局那一步）。**不可逆、影响全服**：面板那边要按两次才走到这里
   * （第一次只是武装），这里只管发那一枪并把结果折成一句给玩家看的话。
   *
   * <p><b>冷却与权限一律由服务端判</b>：客户端不自己算 24 小时、也不自己查"我是不是国王"——
   * 两者服务端都会给带理由的拒绝码，原样显示。自己算一遍就是留一个与表分叉的第二真源，
   * 而表改了的那天症状是"面板上那颗键亮着、点下去被拒"（V13 那轮已经栽过一次）。
   *
   * <p>成功之后**重拉一次国战状态**（写口回的也是那一份）：面板随即从空态变成"两行参战方"，
   * 而不用等玩家手动切页签。
   */
  async declareNationWar(targetNationId: string): Promise<void> {
    const context = this.captureNationContext()
    const name = this.nationCandidates.find(item => item.nationId === targetNationId)?.name ?? '那个国家'
    const outcome = await this.api.declareWar({ targetNationId })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.nationNotice = AppRoot.reason(outcome)
      this.nationNoticeTone = 'warn'
      this.deliverNation()
      return
    }
    this.nationWarResp = outcome.data
    // 宣战改了外交关系（对目标国置 HOSTILE）⇒ 手里那张关系表旧了，当场重读一次，
    // 免得玩家切到外交页看到"宣战了却没敌对"
    await this.reloadNationRelations(context)
    if (!this.isNationReadCurrent(context)) return
    // 同时重读国战态与冷却表：宣战这一刻起，**这一对进入冷却**（#755）—— 面板要立刻把那个目标灰掉，
    // 否则玩家会以为还能立刻再宣一次
    await this.loadNationWar(context)
    if (!this.isNationReadCurrent(context)) return
    // 只记"做成了"的那一枪（与 `setNationRelation` 同口径）：被冷却/权限挡住的不进这一格，
    // 它们的读数在服务端错误码里，混进来会把"想宣战"和"宣战成功"揉成一个数
    this.track(TRACK_EVENTS.warDeclare)
    this.nationNotice = warDeclarationNotice(name, outcome.data.durationSec)
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /**
   * 领全服目标奖励（B13 §一 §7）。**不需要二次确认**：领失败不会造成损失（服务端名单挡着），
   * 与宣战那种不可逆动作不是一回事。回执里带着金额 —— 那句话用服务端给的数，不抄配置。
   */
  async claimWarGoal(): Promise<void> {
    const context = this.captureNationContext()
    const outcome = await this.api.claimWarGoal({})
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.nationNotice = AppRoot.reason(outcome)
      this.nationNoticeTone = 'warn'
      this.deliverNation()
      return
    }
    this.track(TRACK_EVENTS.warGoalClaim)
    this.nationNotice = `全服奖励已领取：${amountText(outcome.data.gold)} 金币`
    this.nationNoticeTone = 'ok'
    // 领完重拉一次：`myGoalClaimed` 要跟着翻（键从"可以领"变成"已领取"）
    await this.loadNationWar(context)
    if (!this.isNationReadCurrent(context)) return
    this.deliverNation()
  }

  async setNationRelation(targetNationId: string, relation: DiplomacyRelation): Promise<void> {
    // 关系是协议里的四个枚举之一；不认识的值一律不发出去 ——
    // 发出去等于让服务端替我们猜一个玩家没选过的关系
    if (!DIPLOMACY_OPTIONS.some(option => option.key === relation)) {
      this.nationNotice = '先选一种关系'
      this.deliverNation()
      return
    }
    const context = this.captureNationContext()
    const name = this.nationCandidates.find(item => item.nationId === targetNationId)?.name ?? '那个国家'
    const outcome = await this.api.setNationDiplomacy({ targetNationId, relation })
    if (!this.isNationReadCurrent(context)) return
    if (outcome.kind !== 'ok') {
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.track(TRACK_EVENTS.nationDiplomacy, { relation })
    this.nationRelations = outcome.data.allRelations
    this.nationNotice = diplomacyNotice(name, outcome.data.relation)
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /**
   * 任命一名成员。
   *
   * <p>回执是**操作后的完整国家视图**，所以直接换掉手里那份国家视图 ——
   * 不必再查一次（少一次往返在弱网下就是少一次超时机会）。
   */
  async appointNationOffice(playerId: string, office: NationOffice): Promise<void> {
    if (!APPOINTABLE_OFFICES.some(item => item.key === office)) {
      this.nationNotice = '这个官职没有任命入口'
      this.deliverNation()
      return
    }
    const name = this.allianceMembers.find(member => member.id === playerId)?.name ?? '那名成员'
    const context = this.captureNationContext()
    const outcome = await this.api.appointNationOffice({ playerId, office })
    if (!this.isNationLifecycleCurrent(context)) return
    if (outcome.kind !== 'ok') {
      if (!this.isNationReadCurrent(context)) return
      this.nationNotice = AppRoot.reason(outcome)
      this.deliverNation()
      return
    }
    this.track(TRACK_EVENTS.nationAppoint, { office })
    const accepted = await this.acceptNationView(outcome.data, context)
    if (accepted === null || !this.isNationReadCurrent(accepted)) return
    this.nationNotice = `已任命 ${name}`
    // 成功语气：这一句是"做成了"，不能染成失败红（V13-S2 目视截图抓到的那处）
    this.nationNoticeTone = 'ok'
    this.deliverNation()
  }

  /** 组装并递一次抽卡面板。 */
  private deliverGacha(): void {
    const resp = this.gachaResp
    if (resp === null) {
      return
    }
    this.targets.gacha?.(buildGachaPanel(resp.pools, this.gachaBalances(),
      this.gachaPoolId, this.gachaNotice ?? (this.gachaNeedsPools ? '卡池待刷新，请重新打开招募' : null),
      this.gachaLast))
  }

  /**
   * 拉一次装备实例并下发整块视图。失败时理由原样进说明行、**不清空手里那份**（与科技/榜/赛季同一条纪律）。
   * "能不能强化"的判定全部来自响应的 `canForge`/`blockReason`，本方法不自己判。
   */
  private async loadEquip(current: () => boolean = () => true): Promise<void> {
    if (!current() || !this.equipReady()) return
    const session = this.refillSession
    const read = ++this.equipRead
    // 后发读取替换整份清单。失效的中间页也不能再发下一页，或在退避后重试。
    const active = () => session === this.refillSession && read === this.equipRead && current() && this.equipReady()
    const outcome = await this.api.equipInstances(active)
    if (!active()) return
    if (outcome.kind === 'ok') {
      this.equipResp = outcome.data
      this.equipNotice = null
    } else {
      this.equipNotice = outcome.kind === 'biz'
        ? (outcome.detail ?? outcome.msg)
        : AppRoot.reason(outcome)
      this.say('equip', outcome)
    }
    this.targets.equip?.(buildEquipPanel(this.equipResp, this.equipNotice, this.equipTarget))
  }

  private equipReady(): boolean {
    return !this.refillLoginPending && this.equipOwner !== null && this.equipOwner === this.playerId
  }

  // ---------- 聊天（B22 §一 1） ----------

  /** 组装并递一次聊天页签的数据。任何一处状态变了都走这里，面板因此永远只有一份输入。 */
  private deliverChat(): void {
    const key = chatKey(this.chatChannel, this.chatPeerId)
    this.targets.chat?.(buildChatPanel({
      channel: this.chatChannel,
      peerId: this.chatPeerId,
      messages: this.chatHistory.get(key) ?? [],
      events: this.unreadEvents,
      myPlayerId: this.playerId,
      peerNames: this.chatPeerNames,
      offsetMs: this.timeSync.offsetMs(),
      localNow: Date.now(),
      sentSeq: this.chatSentSeq,
      notice: this.chatNotice,
      blockedCount: this.myBlocked.length,
      friends: this.myFriends,
      page: this.chatPage,
      hasMoreOlder: this.chatMore.has(key),
      firstRows: this.chatFirstRows,
    }))
  }

  /**
   * 聊天翻页（V15 真分页）。
   *
   * <p><b>`step` 是页码增量，而页码从最新往回数**（0 = 最新那一页）⇒
   * `step = +1` 是往**更早**翻、`-1` 是往**更新**翻。** 这个方向与直觉相反，
   * 所以调用方（表现层）按语义传 `+1/-1`，而这里只认页码增量 —— 两处各转一次必然错一次
   * （第一版表现层按"更早 = -1"传，于是页码被夹回 0，点了没反应）。
   *
   * <p>往更早翻到本地窗口之外时**要先去拉一段更旧的**（`beforeMessageId` = 当前手里最旧那条，
   * `hasMore` 由服务端给）。这就是 `hasMore` 从"下发但没人读"变成真在用的那一步。
   *
   * <p>拉不到就**不动页码**：往前翻一格显示一片空白，比"停在原地说一句拉不到"更让人以为记录丢了。
   */
  async turnChatPage(step: number): Promise<void> {
    if (!this.socialReady() || (this.chatChannel === 'PRIVATE' && this.chatPeerId === null)) return
    const key = chatKey(this.chatChannel, this.chatPeerId)
    const total = this.chatHistory.get(key)?.length ?? 0
    const target = this.chatPage + step
    // 还有更早消息时，即使当前包很短也要为翻页按钮预留一行。
    const size = chatContentPerPage(CHAT_PAGE_ROWS + 1)
    const needed = (this.chatFirstRows || size) + target * size
    if (step > 0 && this.chatMore.has(key) && total > 0 && total < needed) {
      await this.readChatPage(target, needed)
      return
    }
    this.chatRead++
    this.chatPage = Math.max(0, Math.min(target, chatPageCount(total, CHAT_PAGE_ROWS, this.chatFirstRows) - 1))
    this.deliverChat()
  }

  private resetChatFirstPage(): void {
    const key = chatKey(this.chatChannel, this.chatPeerId)
    const total = this.chatHistory.get(key)?.length ?? 0
    this.chatPage = 0
    this.chatFirstRows = this.chatMore.has(key) && total <= CHAT_PAGE_ROWS
      ? Math.min(total, chatContentPerPage(CHAT_PAGE_ROWS + 1)) : 0
  }

  private async readChatPage(target: number, needed = 0): Promise<number | null> {
    const read = ++this.chatRead
    const ownsChannel = this.chatChannelCurrent()
    const current = () => read === this.chatRead && ownsChannel()
    const key = chatKey(this.chatChannel, this.chatPeerId)
    let loaded = this.chatHistory.get(key) ?? []
    let before: string | null = target === 0 ? null : loaded[0]!.messageId
    // 先补齐再展示。已展示的残页若被后来的旧包填满，直接翻到下一页会跳过补入的行。
    for (;;) {
      const outcome = await this.api.chatList({
        channel: this.chatChannel,
        toPlayerId: this.chatChannel === 'PRIVATE' ? this.chatPeerId : null,
        beforeMessageId: before,
        limit: before === null ? this.chatHistoryCap : CHAT_FETCH_OLDER,
      }, current)
      if (!current()) return null
      if (outcome.kind !== 'ok') {
        this.chatNotice = outcome.kind === 'biz'
          ? chatFailureText(outcome.code, outcome.detail, outcome.msg)
          : AppRoot.reason(outcome)
        this.say('chat', outcome)
        this.deliverChat()
        return null
      }
      const { messages, historyCap, hasMore } = outcome.data
      const cap = historyCap ?? this.chatHistoryCap
      // 首拉是最新窗口的权威快照。只保留有交集的旧前缀，整页被过滤时也能清掉旧内容。
      if (before === null) {
        const overlap = hasMore && messages.length > 0
          ? loaded.findIndex(m => m.messageId === messages[0]!.messageId) : -1
        loaded = overlap > 0 ? loaded.slice(0, overlap) : []
      }
      const grown = mergeChatHistory(loaded, messages, cap, before !== null)
      // 空包没有续拉游标，重复包或触顶也不能再推进。禁止对同一窗口循环请求。
      const more = hasMore && messages.length > 0 && grown.length < cap
        && (before === null || grown.length > loaded.length)
      loaded = grown
      if (!more || loaded.length >= needed) {
        this.chatHistoryCap = cap
        this.chatHistory.set(key, loaded)
        if (more) this.chatMore.add(key)
        else this.chatMore.delete(key)
        this.learnPeerNames(loaded)
        if (target === 0) this.resetChatFirstPage()
        else this.chatPage = Math.min(target, chatPageCount(loaded.length, CHAT_PAGE_ROWS, this.chatFirstRows) - 1)
        this.chatNotice = null
        this.deliverChat()
        return read
      }
      before = loaded[0]!.messageId
    }
  }

  // ---------- 举报与拉黑（B22 §一 3） ----------

  /**
   * 点了某条别人发的消息上的动作按钮：先把"这条消息能做什么"问出来
   * （举报的四种原因 + 拉黑/取消拉黑），选中之后再发请求。
   *
   * <p>名单是懒取的（第一次点才拉）：它只在生成选项时需要，而首屏那 13 次拉取每一次都要钱。
   */
  async openChatActions(senderId: string, messageId: string): Promise<void> {
    if (!this.socialReady() || senderId === this.playerId) {
      // 自己的消息没有可举报/拉黑的：按钮本来就不该出现在那一行（面板已按 mine 过滤）
      return
    }
    if (this.targets.chatActionChoice === undefined) {
      this.rejectNeeds('chat', actionUnavailable('举报或拉黑'))
      return
    }
    const current = this.chatChannelCurrent()
    await this.ensureChatLists(current)
    if (!current()) return
    const following = this.myFriends.some((friend) => friend.playerId === senderId)
    this.targets.chatActionChoice(buildChatActionChoices(this.myBlocked.includes(senderId), following),
      (choice) => {
        if (!current()) return
        if (choice.kind === 'REPORT' && choice.reason !== null) {
          void this.reportMessage(senderId, messageId, choice.reason)
        } else if (choice.kind === 'BLOCK') {
          void this.blockPlayer(senderId)
        } else if (choice.kind === 'FOLLOW') {
          void this.followPlayer(senderId)
        } else if (choice.kind === 'UNFOLLOW') {
          void this.unfollowPlayer(senderId)
        } else if (choice.kind === 'PRIVATE') {
          void this.openConversation(senderId)
        } else if (choice.kind === 'UNBLOCK') {
          void this.unblockPlayer(senderId)
        }
      })
  }

  /**
   * 关注一个人（B22 §一 4，单向）。**不通知对方**：关注是"我想看他在不在线、想随时找他"，
   * 通知就成了请求，而请求那套流程联盟入盟已经有一份了。
   */
  async followPlayer(targetId: string): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    this.track(TRACK_EVENTS.followChanged, { action: 'add' })
    const outcome = await this.api.socialFollow({ targetPlayerId: targetId })
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.say('chat', outcome)
      this.chatNotice = AppRoot.reason(outcome)
      this.deliverChat()
      return
    }
    this.applyFriends(outcome.data.friends)
    this.chatNotice = '已关注，打开私聊页就能找到他'
    this.deliverChat()
  }

  /** 取消关注（幂等）。 */
  async unfollowPlayer(targetId: string): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    this.track(TRACK_EVENTS.followChanged, { action: 'remove' })
    const outcome = await this.api.socialUnfollow({ targetPlayerId: targetId })
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.say('chat', outcome)
      this.chatNotice = AppRoot.reason(outcome)
      this.deliverChat()
      return
    }
    this.applyFriends(outcome.data.friends)
    this.chatNotice = '已取消关注'
    this.deliverChat()
  }

  /**
   * 从关注列表发起一段私聊（B22 §一 4 的"互相发私聊入口"，也是 S1 里刻意留下的那半件事）。
   *
   * <p>与"点开一个已有会话"走同一条路（{@link openConversation}），唯一的差别是这次没有历史消息：
   * `/chat/list` 会回一个空列表，而名字来自关注列表 —— 所以关注的人要先喂进昵称表，
   * 否则会话页会显示成一串 id。
   */
  private applyFriends(friends: readonly FriendView[]): void {
    this.myFriends = [...friends]
    this.friendsLoaded = true
    for (const friend of friends) {
      this.chatPeerNames.set(friend.playerId, socialPlayerName(friend.playerId, friend.name))
    }
  }

  /**
   * 动作菜单要知道两件事：我拉黑过谁（决定显示"拉黑"还是"取消拉黑"）与我关注过谁（同理）。
   * 两份都懒取 —— 首屏那十几次拉取每一次都要钱，而这两份只有点开消息菜单时才用得上。
   */
  private async ensureChatLists(current: () => boolean): Promise<void> {
    await this.ensureBlocks(current)
    if (current() && !this.friendsLoaded) {
      const follows = await this.api.socialFollows()
      if (current() && !this.friendsLoaded && follows.kind === 'ok') {
        this.applyFriends(follows.data.friends)
      }
    }
  }

  /**
   * 举报一条消息（B22 §一 3）。**只做留痕**：回执只说"记下了"，不说"会不会封"
   * （说成"报了就封"会让举报变成一种攻击工具）。
   */
  async reportMessage(senderId: string, messageId: string, reason: ReportReason): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    this.track(TRACK_EVENTS.reportSubmit, { reason })
    const outcome = await this.api.socialReport({
      targetPlayerId: senderId, messageId, reason, detail: null,
    })
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.say('chat', outcome)
      this.chatNotice = AppRoot.reason(outcome)
      this.deliverChat()
      return
    }
    this.chatNotice = '举报已受理，运营会看到这条记录'
    this.deliverChat()
  }

  /** 拉黑（幂等）。拉黑之后他的消息在我的频道里立刻消失 —— 本地那份缓存也要一起丢。 */
  async blockPlayer(targetId: string): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    this.track(TRACK_EVENTS.blockChanged, { action: 'add' })
    const outcome = await this.api.socialBlock({ targetPlayerId: targetId })
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.say('chat', outcome)
      this.chatNotice = AppRoot.reason(outcome)
      this.deliverChat()
      return
    }
    this.applyBlockList(outcome.data.blocked)
    // 先重拉再写提示：loadChat 成功时会把提示行清空（它自己的规矩），
    // 顺序反了的话玩家看不到"已拉黑"这一句
    await this.reloadChatAfterFilterChange()
    if (!current()) return
    this.chatNotice = '已拉黑，他的消息不再显示（不影响战斗）'
    this.deliverChat()
  }

  /** 取消拉黑（幂等）。 */
  async unblockPlayer(targetId: string): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    this.track(TRACK_EVENTS.blockChanged, { action: 'remove' })
    const outcome = await this.api.socialUnblock({ targetPlayerId: targetId })
    if (!current()) return
    if (outcome.kind !== 'ok') {
      this.say('chat', outcome)
      this.chatNotice = AppRoot.reason(outcome)
      this.deliverChat()
      return
    }
    this.applyBlockList(outcome.data.blocked)
    await this.reloadChatAfterFilterChange()
    if (!current()) return
    this.chatNotice = '已取消拉黑'
    this.deliverChat()
  }

  /**
   * 打开黑名单（B22 §一 3 的"本人列表（加/删）"里的删）：**这是解除拉黑的唯一入口**。
   *
   * <p>为什么不复用消息行：拉黑之后那个人的消息就看不见了，"再点他一条消息"根本够不着。
   */
  async manageBlocks(): Promise<void> {
    if (!this.socialReady()) return
    const current = this.chatLoginCurrent()
    await this.ensureBlocks(current)
    if (!current()) return
    if (this.targets.chatActionChoice === undefined) {
      this.rejectNeeds('chat', actionUnavailable('解除拉黑'))
      return
    }
    if (this.myBlocked.length === 0) {
      this.chatNotice = '黑名单是空的'
      this.deliverChat()
      return
    }
    // 2026-09-22（收口清单 #322）：名单现在是**对象列表**，显示名由服务端解析好下发 ——
    // 所以这一行印真名（「取消拉黑：卫无咎」）。旧服务端只回 id 列表时退回"名单第 N 位"，
    // **绝不把 id 拼进这一行**（那串 `P9179c…` 是内部编号，印给玩家就是 #255 同族）。
    const options = this.myBlocked.map((id, index) => ({
      id, kind: 'UNBLOCK' as const, reason: null,
      label: `取消拉黑：${this.myBlockedNames.get(id) ?? `名单第 ${index + 1} 位`}`,
      detail: '恢复与他的私聊与频道可见',
    }))
    this.targets.chatActionChoice(options, (choice) => {
      if (current()) void this.unblockPlayer(choice.id)
    })
  }

  private applyBlockList(blocked: readonly { playerId: string, name: string }[]): void {
    this.myBlocked = blocked.map((entry) => entry.playerId)
    // 名字单独存一份：门控逻辑只认 id（`includes`），显示那一行才要名字。
    this.myBlockedNames = new Map(blocked.map((entry) => [entry.playerId, entry.name]))
    this.blocksLoaded = true
  }

  private async ensureBlocks(current: () => boolean): Promise<void> {
    if (this.blocksLoaded) {
      return
    }
    const outcome = await this.api.socialBlocks()
    if (current() && !this.blocksLoaded && outcome.kind === 'ok') {
      this.applyBlockList(outcome.data.blocked)
    }
    // 拉不到就按"没拉黑过任何人"生成选项：点在"拉黑"上仍然会被服务端受理（幂等），
    // 而如果已经拉黑过，菜单会多出一个"拉黑"项 —— 它点了也只是幂等地再拉一次，不会出错
  }

  /**
   * 拉黑状态变了之后重拉当前频道的消息。
   *
   * <p>**本地缓存要整份丢掉**：过滤发生在服务端，而 `mergeChatHistory` 只增不减 ——
   * 不丢缓存的话，被拉黑的人刚才那几句仍然挂在我的聊天记录里，
   * 玩家会以为"拉黑没生效"（而服务端已经滤掉了）。
   */
  private async reloadChatAfterFilterChange(): Promise<void> {
    this.chatHistory.clear()
    this.chatMore.clear()
    await this.loadChat()
  }

  /** 同一场可先后分享到两个频道，面板只有一行提示，归最近一次提交。 */
  private reportShareVersion = 0

  /**
   * 点回放里的「分享」（B22 §一 2）：先把目标频道问出来，选中之后才发请求。
   * 选择器没接上就说清楚，而不是静默什么都不发生（与挑战关卡那条同一条口径）。
   */
  requestShare(reportId: string): void {
    if (!this.reportsReady) return
    const epoch = this.reportDetailEpoch
    if (this.targets.shareChannelChoice === undefined) {
      this.rejectNeeds('reports', pickUnavailable('发到哪个频道'))
      return
    }
    this.targets.shareChannelChoice(buildShareChannelChoices(), (choice) => {
      // 选频道和提交之间可能已经重登、关闭回放或切换战报。
      if (epoch !== this.reportDetailEpoch) return
      void this.shareReport(reportId, choice.channel)
    })
  }

  /**
   * 战报回放里的「分享」（B22 §一 2）。目标频道由场景层用选择器问出来（`shareChannelChoice`），
   * 这里只负责发出去并把回执交给面板。
   *
   * <p>**分享不发奖励**（B15 禁止诱导分享）：成功后只是把那条消息落到频道里，
   * 客户端这边不做任何奖励或解锁。
   */
  async shareReport(reportId: string, channel: ShareChannel): Promise<void> {
    if (!this.reportsReady) return
    const epoch = this.reportDetailEpoch
    const version = ++this.reportShareVersion
    this.track(TRACK_EVENTS.reportShare, { reportId, channel })
    const outcome = await this.api.reportShare({ reportId, channel })
    if (epoch !== this.reportDetailEpoch || version !== this.reportShareVersion) return
    const target = channel === 'ALLIANCE' ? '联盟频道' : '小队频道'
    if (outcome.kind === 'ok') {
      this.targets.reportShared?.('已分享到' + target, false)
      return
    }
    // 写后丢响应或重复请求都不能确认投递结果。提示和埋点共用玩家文案，避免泄露请求号。
    if (outcome.kind === 'network' || outcome.code === 1002) {
      const message = '分享结果待确认，请查看' + target
      this.say('reports', outcome, message)
      this.targets.reportShared?.(message, true)
      return
    }
    this.say('reports', outcome)
    this.targets.reportShared?.(AppRoot.reason(outcome), true)
  }

  // ---------- 出征编成（B25-S1 首次出征入口；裁决④(b) 手动编成、②(a) 记成功参数） ----------

  /**
   * 点一个搜索到的目标 → 拉起编成面板。**只准备数据，不发任何请求**（裁决：确认之前不扣兵、不发请求）。
   *
   * <p>目标从最近一次搜索结果里找：搜到的目标都是**玩家城**（那份 brief 的 id 就是 playerId，
   * 见 `TargetSearchService.briefOf`），所以行动恒为 ATTACK —— 客户端不需要猜目标类型。
   */
  beginMarchCompose(targetId: string): void {
    this.composeOpenVersion++
    const brief = this.searchResp?.targets.find(candidate => candidate.id === targetId)
    if (brief === undefined) {
      this.say('targets', {
        kind: 'biz', code: 0, msg: '目标不在最近一次搜索结果里', detail: '请重新搜索', traceId: '',
      })
      return
    }
    if (this.armyResp === null) {
      this.composeNotice = '军队信息还没拉到，先等一下'
      return
    }
    this.cancelRepeatMarch(true)
    this.marchIntent = null
    this.clearComposeDraft()
    this.composeTarget = { id: brief.id, name: brief.name, x: brief.coord.x, y: brief.coord.y }
    this.deliverCompose()
  }

  /** 野怪来自当前探索视野；确认前只编成，坐标与可攻击性仍由出征服务裁定。 */
  beginMonsterMarchCompose(entityKey: string): void {
    this.composeOpenVersion++
    const monster = selectedVisibleMonster(worldModel()?.frame(Date.now()) ?? null, entityKey)
    if (monster === null || this.armyResp === null) {
      this.receipt(monster === null ? '附近地图目标已变化，请重新选择' : '军队信息尚未就绪，请稍后再试')
      return
    }
    this.cancelRepeatMarch(true)
    this.marchIntent = null
    this.clearComposeDraft()
    this.composeTarget = { id: monster.id, name: monster.level === null ? '野怪' : `野怪 ${monster.level}级`,
      x: monster.x, y: monster.y, kind: 'MONSTER' }
    this.deliverCompose()
  }

  /** 从当前视野准备资源采集；确认前不扣兵，资源种类/容量/可占用性由服务端裁决。 */
  beginResourceMarchCompose(entityKey: string): void {
    this.composeOpenVersion++
    const resource = selectedVisibleResource(worldModel()?.frame(Date.now()) ?? null, entityKey)
    if (resource === null || this.armyResp === null) {
      this.receipt(resource === null ? '附近资源点已变化，请重新选择' : '军队信息尚未就绪，请稍后再试')
      return
    }
    const caption = resource.resourceType ? resourceName(resource.resourceType) : ''
    this.cancelRepeatMarch(true)
    this.marchIntent = null
    this.clearComposeDraft()
    this.composeTarget = { id: resource.id,
      name: caption && caption !== resource.resourceType ? caption : '资源点',
      x: resource.x, y: resource.y, kind: 'RESOURCE' }
    this.deliverCompose()
  }

  /**
   * 在编成面板上把这条命令从"出征"切成"发起小队集结"（B26 S12）。
   *
   * <p>为什么放在编成面板而不是在目标行上再加一颗按钮：同一份兵、同一个目标，
   * 换的只是**命令种类** —— 在目标行上摆两颗键会把"我打他"这件事拆成两个入口，
   * 而玩家在选目标那一刻通常还没决定要派多少兵。
   *
   * <p>能不能发起：读得到权限就按 `START_RALLY` 那一位说；**读不到不置灰**，
   * 因为"权限还没拉到"不是"你不行"（同一口径见 PermissionGates 的注释），
   * 真发出去由服务端裁决并回一句人话。
   */
  async toggleComposeRally(): Promise<void> {
    if (!this.canEditCompose() || this.composeTarget?.kind !== undefined || this.composeRallyId !== null) {
      return
    }
    const target = this.composeTarget
    const version = this.composeOpenVersion
    const owner = this.playerId
    const session = this.refillSession
    const current = (): boolean => target === this.composeTarget && version === this.composeOpenVersion
      && owner === this.playerId && session === this.refillSession
    if (!this.composeRally) {
      const blocked = this.rallyBlockedReason()
      if (blocked !== null) {
        this.composeNotice = blocked
        this.deliverCompose()
        return
      }
    }
    this.composeRally = !this.composeRally
    if (this.composeRally) {
      this.composeScout = false
    }
    if (!this.composeRally) {
      // 切回出征：层级与那两个数一起收掉，下次进集结态从小队层起步
      this.composeRallyScope = 'SQUAD'
      this.rallyForm = null
    }
    this.composeNotice = null
    this.deliverCompose()
    // 从来没开过社交页的玩家手里没有政策：不补这一次，他看到的就是一个
    // 「没有层级可切、两个数一行都不画」的集结面板，而缺的那一样看起来像功能坏了。
    // 放在切完之后：被门挡住的那一下不该预拉（与上面 rallyBlockedReason 同一条预算）。
    if (this.composeRally && this.rallyPolicy === null) {
      await this.loadSocialGates(current)
    }
  }

  /**
   * 某一层级的政策；还没拉到就是 null（面板不为它猜界）。
   *
   * <p>第三档必须真的走 `nation` 那一份：原写法是 `scope === 'SQUAD' ? squad : alliance`，
   * 于是国家层亮的是**联盟的人数上限**，而写口夹的是国家折叠上限 ——「写口夹什么，读口就说什么」
   * 在国家这一层直接失效（V24-D1 点名的"两套数"藏身处）。认不出来的档位回 null 而不是回某一份
   * 看着合理的：回错那份和回对长得一样，只有玩家能看出来。
   */
  private rallyPolicyOf(scope: RallyScope): RallyPolicyView | null {
    if (this.rallyPolicy === null) {
      return null
    }
    const view = scope === 'SQUAD' ? this.rallyPolicy.squad
      : scope === 'ALLIANCE' ? this.rallyPolicy.alliance
        : scope === 'NATION' ? this.rallyPolicy.nation : null
    // 旧后端（契约加 nation 之前打的 jar）那份响应里没这个键：缺就是没有政策，不是"用联盟的"
    return view ?? null
  }

  /**
   * 换集结的召集范围：小队 / 联盟 / 国家（B26 S14 起两档，V22-b 接第三档）。
   *
   * <p>政策说不能时才拦下并给服务端那句原因；**政策没拉到时不拦**（"暂时不知道"不是"你不行"，
   * 同一口径见 {@link rallyBlockedReason}）。切到要填数的那几层才填那两个数：小队层的上限与时长
   * 由服务端按自己的配置定，客户端没有可填的字段。
   */
  setComposeRallyScope(scope: RallyScope): void {
    if (!this.canEditCompose() || !this.composeRally || scope === this.composeRallyScope) {
      return
    }
    const blocked = rallySwitchBlocked(this.rallyPolicyOf(scope))
    if (blocked !== null) {
      this.composeNotice = blocked
      this.deliverCompose()
      return
    }
    this.composeRallyScope = scope
    this.rallyForm = rallyTakesNumbers(scope) ? rallyFormOf(this.rallyPolicyOf(scope)) : null
    this.composeNotice = null
    this.deliverCompose()
  }

  /** 把人数上限 / 等待时长调一档。夹取在纯逻辑里按政策的界做，表现层不自己算。 */
  adjustComposeRallyNumber(field: RallyField, direction: number): void {
    if (!this.canEditCompose() || !this.composeRally || !rallyTakesNumbers(this.composeRallyScope)) {
      return
    }
    this.rallyForm = adjustRallyNumber(this.rallyForm, this.rallyPolicyOf(this.composeRallyScope),
      field, direction)
    this.composeNotice = null
    this.deliverCompose()
  }

  /**
   * 发起不了集结时那句原因；null = 可以发起（或政策还没拉到，交给服务端判）。
   *
   * <p>这一句**只能来自 `/rally/policy`**：客户端先前自己按权限位与摘要拼过一份同样的判定，
   * 那是把服务端已经写成人话的东西再翻一遍 —— 两边一漂，玩家看到的原因就和被拒的原因不是一回事。
   */
  private rallyBlockedReason(): string | null {
    return rallySwitchBlocked(this.rallyPolicyOf('SQUAD'))
  }

  /**
   * 一句"这件事成了"的回执（#791）。**不要**把它写成 `composeNotice`：编成弹层在成功那一帧
   * 就 `composeTarget = null` 了，而 `MarchComposeOverlay.render` 见到空 target 直接隐藏并早退
   * ⇒ 提示行写在一个已经看不见的层上，玩家点了确认等于没反应（小队/联盟/国家/加入/出征五处同形）。
   * 视图没接这个口时（单测、或将来换宿主）宁可什么都不说，也不要把话写进一个隐藏的面板。
   */
  private receipt(text: string): void {
    this.targets.hint?.(text)
  }

  /**
   * 在出征与派侦察之间切（B26 S18）。
   *
   * <p>落点与集结同一条理由：同一份兵、同一个目标，换的只是命令种类 —— `ScoutReq.units`
   * 要的就是玩家正在编的这一队，另开一屏只会让他再编一遍。
   * 这里不判"能不能侦察"（体力、目标合法性都在服务端），点下去由服务端裁决并回一句人话。
   */
  toggleComposeScout(): void {
    if (!this.canEditCompose() || this.composeTarget?.kind !== undefined || this.composeRallyId !== null) {
      return
    }
    this.composeScout = !this.composeScout
    if (this.composeScout) {
      this.composeRally = false
      this.composeRallyScope = 'SQUAD'
      this.rallyForm = null
    }
    this.composeNotice = null
    this.deliverCompose()
  }

  /** 勾选/改数量。夹取在纯逻辑里做（表现层不做夹取，也不做判定）。 */
  pickMarchUnit(unitId: string, count: number): void {
    if (this.armyResp === null || !this.canEditCompose()) {
      return
    }
    this.composePicks = setPick(this.armyResp, this.composePicks, unitId, count)
    this.deliverCompose()
  }

  /** 选将只编辑当前草稿，不改持久阵容预设。 */
  toggleMarchHero(heroId: string): void {
    if (!this.canEditCompose() || this.composeScout) return
    this.composeHeroes = toggleComposeHero(this.heroResp, this.composeHeroes, heroId)
    this.deliverCompose()
  }

  setMarchPrimaryHero(heroId: string): void {
    if (!this.canEditCompose() || this.composeScout) return
    this.composeHeroes = setComposePrimaryHero(this.composeHeroes, heroId)
    this.deliverCompose()
  }

  private canEditCompose(): boolean {
    return this.composeTarget !== null && !this.composeSubmitting
      && !(this.marchIntent?.target === this.composeTarget && this.marchIntent.unresolved)
  }

  /** 保留在途 owner 锁，清理本次路由、模式、兵力和有序英雄。 */
  private clearComposeDraft(): void {
    this.composeSubmitting = false
    this.composeTarget = null
    this.composeRallyId = null
    this.composeRally = false
    this.composeScout = false
    this.composeRallyScope = 'SQUAD'
    this.rallyForm = null
    this.composePicks = {}
    this.composeHeroes = []
    this.composeNotice = null
  }

  /** 取消会失效慢打开意图和旧回执，在途请求的锁由捕获 owner 的 finally 释放。 */
  cancelMarchCompose(): void {
    this.composeOpenVersion++
    this.marchIntent = null
    this.clearComposeDraft()
    this.deliverCompose()
  }

  /** 所有耗兵确认共享身份锁与不变快照，写请求的幂等键由 GameApi 创建一次。 */
  async confirmMarch(): Promise<void> {
    if (this.composeTarget === null || this.armyResp === null || !this.canEditCompose()
      || this.refillLoginPending) return
    const compose = buildCompose(this.armyResp, this.composePicks)
    const heroView = buildComposeHeroes(this.heroResp, this.composeHeroes, !this.composeScout)
    if (!compose.canSubmit || !heroView.canSubmit) {
      this.composeNotice = compose.blockedReason ?? heroView.blockedReason
      this.deliverCompose()
      return
    }
    const owner = this.playerId
    if (owner === null || this.marchInFlightOwners.has(owner)) {
      this.receipt(owner === null ? '请先登录，再确认出征' : '上次出征请求仍在处理中，请稍候再确认')
      return
    }
    const target = this.composeTarget
    const rallyId = this.composeRallyId
    if (rallyId !== null && this.joinableRally(rallyId) === null) {
      this.composeNotice = '集结名单已更新，请返回集结页查看'
      this.deliverCompose()
      return
    }
    const command = rallyId !== null ? 'JOIN'
      : this.composeScout ? 'SCOUT' : this.composeRally ? this.composeRallyScope : 'MARCH'
    const form = this.rallyForm === null ? null : { ...this.rallyForm }
    if ((command === 'ALLIANCE' || command === 'NATION') && form === null) {
      this.composeNotice = rallyFormBlocked(form)
      this.deliverCompose()
      return
    }
    const units = marchUnitsOf(compose)
    const action = target.kind === 'RESOURCE' ? 'GATHER' : 'ATTACK'
    const spec = rememberMarch(null, { toX: target.x, toY: target.y, units,
      heroes: command === 'SCOUT' ? [] : [...this.composeHeroes], action })
    const intent = { owner, session: this.refillSession, target, unresolved: false, completed: false }
    this.marchIntent = intent
    this.marchInFlightOwners.add(owner)
    const current = (): boolean => this.marchIntent === intent
      && intent.session === this.refillSession && intent.owner === this.playerId
      && (this.composeTarget === target || (intent.completed && this.composeTarget === null))
    const troops = trackParam(units.reduce((sum, unit) => sum + unit.count, 0))
    if (command === 'JOIN') this.track(TRACK_EVENTS.rallyJoin, { rallyId: rallyId!, troops })
    else if (command === 'SCOUT') this.track(TRACK_EVENTS.scoutSend, { troops })
    else if (command === 'MARCH') this.track(TRACK_EVENTS.marchSend, { action, troops })
    else this.track(TRACK_EVENTS.rallyInitiate, { scope: trackParam(command), troops })
    this.composeSubmitting = true
    this.composeNotice = null
    this.deliverCompose()
    try {
      const rallyReq = { targetCoord: { x: target.x, y: target.y }, targetType: 'PLAYER_CITY' as const,
        troops: spec.units.map(unit => ({ ...unit })), heroes: [...spec.heroes] }
      let outcome: NetOutcome<MarchResp | RallyResp>
      switch (command) {
        case 'JOIN':
          outcome = await this.api.rallyJoin({ rallyId: rallyId!, troops: rallyReq.troops, heroes: rallyReq.heroes })
          break
        case 'SCOUT':
          outcome = await this.api.worldScout({ toX: spec.toX, toY: spec.toY, units: rallyReq.troops })
          break
        case 'SQUAD':
          outcome = await this.api.squadRally(rallyReq)
          break
        case 'ALLIANCE':
          outcome = await this.api.allianceRally({ ...rallyReq, ...form! })
          break
        case 'NATION':
          outcome = await this.api.nationRally({ ...rallyReq, ...form! })
          break
        default:
          outcome = await this.api.worldMarch({ ...spec,
            units: spec.units.map(unit => ({ ...unit })), heroes: [...spec.heroes] })
      }
      if (!current()) return
      this.composeSubmitting = false
      if (outcome.kind === 'ok') {
        if (command === 'MARCH') {
          this.lastMarch = rememberMarch(this.lastMarch, spec)
          this.lastMarchOwner = owner
        }
        intent.completed = true
        this.clearComposeDraft()
        const receipt = command === 'JOIN' ? '已加入集结：承诺的兵力已锁定'
          : command === 'SCOUT' ? `侦察队已出发：${target.name}`
            : command === 'SQUAD' ? `已发起集结：${target.name}`
              : command === 'ALLIANCE' ? `已发起联盟集结：${target.name}`
                : command === 'NATION' ? `已发起国家集结：${target.name}`
                  : `${action === 'GATHER' ? '采集队已出发' : '已出征'}：${target.name}`
        this.receipt(receipt)
        this.deliverCompose()
        if (command === 'JOIN' && 'rally' in outcome.data) this.applyRallyReceipt(outcome.data, receipt)
        await this.refreshMarchState(current)
        if (!current()) return
        if (command === 'JOIN') await this.refreshRallies(current)
        else if (command !== 'MARCH' && command !== 'SCOUT') await this.refreshOne('social', current)
        if (current()) this.marchIntent = null
        return
      }
      if (outcome.kind === 'network' || outcome.code === 1002) {
        intent.unresolved = true
        this.composeNotice = '编成请求结果尚待确认，请查看行军、集结与兵力状态后再决定下一次操作'
        this.receipt(this.composeNotice)
        this.deliverCompose()
        await this.refreshMarchState(current)
        if (current() && command !== 'MARCH' && command !== 'SCOUT') await this.refreshRallies(current)
        return
      }
      this.marchIntent = null
      this.composeNotice = outcome.detail ?? outcome.msg
      this.say(command === 'JOIN' ? 'rallies' : 'targets', outcome)
      this.deliverCompose()
    } finally {
      this.marchInFlightOwners.delete(owner)
    }
  }

  /** 打开最后一次成功出征的独立快照，明确确认前不创建派遣请求。 */
  async repeatLastMarch(): Promise<void> {
    if (this.refillLoginPending) {
      this.receipt('登录仍在进行，请稍候再确认出征')
      return
    }
    if (this.repeatIntent?.view.submitting) return
    if (this.repeatIntent !== null && !this.repeatIntent.view.canConfirm) {
      this.targets.repeatMarch?.(this.repeatIntent.view)
      return
    }
    const owner = this.playerId
    if (owner !== null && this.marchInFlightOwners.has(owner)) {
      this.receipt('上次出征请求仍在处理中，请稍候再确认')
      return
    }
    const memory = owner !== null && this.lastMarchOwner === owner ? this.lastMarch : null
    const blocked = repeatBlockedReason(memory, this.armyResp)
    if (blocked !== null || owner === null || memory === null || this.armyResp === null) {
      this.receipt(blocked ?? '请先登录，再确认出征')
      return
    }
    const spec = rememberMarch(null, memory)
    const names = new Map((this.heroResp?.heroes ?? []).map(hero => [hero.heroId, hero.name]))
    this.cancelMarchCompose()
    this.repeatIntent = { owner, session: this.refillSession, spec,
      view: repeatConfirmation(spec, this.armyResp, names) }
    this.targets.repeatMarch?.(this.repeatIntent.view)
  }

  cancelRepeatMarch(invalidatePending = false): void {
    if (this.repeatIntent?.view.submitting && !invalidatePending) return
    this.repeatIntent = null
    this.targets.repeatMarch?.(null)
  }

  async confirmRepeatMarch(): Promise<void> {
    const intent = this.repeatIntent
    if (intent === null || intent.view.submitting || !intent.view.canConfirm
      || this.refillLoginPending || intent.owner !== this.playerId
      || intent.session !== this.refillSession || this.marchInFlightOwners.has(intent.owner)) return
    const blocked = repeatBlockedReason(intent.spec, this.armyResp)
    if (blocked !== null) {
      intent.view = { ...intent.view, notice: blocked }
      this.targets.repeatMarch?.(intent.view)
      this.receipt(blocked)
      return
    }
    const current = (): boolean => this.repeatIntent === intent
      && intent.session === this.refillSession && intent.owner === this.playerId
    this.marchInFlightOwners.add(intent.owner)
    intent.view = { ...intent.view, submitting: true, notice: null }
    this.targets.repeatMarch?.(intent.view)
    this.track(TRACK_EVENTS.marchSend, {
      action: trackParam(intent.spec.action),
      troops: trackParam(intent.spec.units.reduce((sum, unit) => sum + unit.count, 0)),
    })
    try {
      // GameApi owns the one fresh key. NetModule retries this same frozen request with that key.
      const outcome = await this.api.worldMarch({ ...intent.spec,
        units: intent.spec.units.map(unit => ({ ...unit })), heroes: [...intent.spec.heroes] })
      if (!current()) return
      if (outcome.kind === 'ok') {
        this.lastMarch = rememberMarch(this.lastMarch, intent.spec)
        this.lastMarchOwner = intent.owner
        this.targets.repeatMarch?.(null)
        this.receipt(`已再次出征：${intent.spec.toX}, ${intent.spec.toY}`)
        await this.refreshMarchState(current)
        if (current()) this.repeatIntent = null
        return
      }
      const unresolved = outcome.kind === 'network' || outcome.code === 1002
      const notice = unresolved
        ? '出征结果尚待确认，请查看行军与兵力状态后再决定下一次出征'
        : outcome.detail ?? outcome.msg
      intent.view = { ...intent.view, submitting: false, canConfirm: !unresolved, notice }
      this.targets.repeatMarch?.(intent.view)
      this.receipt(notice)
      if (unresolved) await this.refreshMarchState(current)
    } finally {
      this.marchInFlightOwners.delete(intent.owner)
    }
  }

  /** 结果不明只读查回，不按相同编成猜测某个 requestId 的成败。每次 await 后重核归属。 */
  private async refreshMarchState(current: () => boolean): Promise<void> {
    if (!current()) return
    this.invalidateArmy()
    await this.refreshArmy(current)
    if (!current()) return
    await this.api.marches()
  }

  /** 把编成整块推给面板。**没有编成目标时也推一次**，面板据此收起。 */
  private deliverCompose(): void {
    const troops = buildCompose(this.armyResp ?? EMPTY_ARMY, this.composePicks)
    const heroDraft = buildComposeHeroes(this.heroResp, this.composeHeroes, !this.composeScout)
    const heroes = this.canEditCompose() ? heroDraft : { ...heroDraft,
      options: heroDraft.options.map(hero => ({ ...hero, canToggle: false, canSetPrimary: false })) }
    const base = !heroes.canSubmit
      ? { ...troops, canSubmit: false, blockedReason: troops.blockedReason ?? heroes.blockedReason } : troops
    const compose = this.marchIntent?.target === this.composeTarget && this.marchIntent?.unresolved
      ? { ...base, canSubmit: false, blockedReason: this.composeNotice } : base
    if (this.composeTarget === null) {
      this.targets.marchCompose?.({
        targetId: '', targetName: '', coordText: '', compose, heroes,
        notice: this.composeNotice, submitting: false,
        mode: 'MARCH', submitLabel: '出征', rallyBlocked: null,
      })
      return
    }
    this.targets.marchCompose?.({
      targetId: this.composeTarget.id,
      targetName: this.composeTarget.name,
      ...(this.composeTarget.kind !== undefined ? { targetKind: this.composeTarget.kind } : {}),
      coordText: `${this.composeTarget.x}, ${this.composeTarget.y}`,
      compose, heroes,
      notice: this.composeNotice,
      submitting: this.composeSubmitting,
      mode: this.composeScout ? 'SCOUT' : this.composeRally ? 'RALLY' : 'MARCH',
      // display-name-exempt: 客户端**自己**的动作词文案，与 role_permission 表的 permissionName 撞词
      // （表里 SQUAD|START_RALLY 也叫「发起集结」）。**它不是翻表**：证据见 NationPanelView.ts 里
      // 同一条豁免的说明（客户端另外 4 处权限词与表里的值不同 ⇒ 客户端写的是自己的产品文案）。
      submitLabel: this.composeRallyId !== null ? '加入集结' : this.composeScout ? '派侦察' : this.composeRally ? '发起集结'
        : this.composeTarget.kind === 'RESOURCE' ? '采集' : '出征',
      rallyBlocked: this.rallyBlockedReason(),
      rallyScope: this.composeRallyScope,
      rallyScopes: this.composeRally ? this.rallyScopeRows() : [],
      rallyNumbers: this.composeRally && rallyTakesNumbers(this.composeRallyScope)
        ? rallyNumbersOf(this.rallyForm, this.rallyPolicyOf(this.composeRallyScope))
        : [],
    })
  }

  /**
   * 集结态下的三行层级入口。原因直接抄政策那句（服务端已经把"不在盟/职位不够/人数不够"
   * 说成人话了，客户端不再判第二遍）。政策没拉到时三行都不带原因 —— 点下去由服务端裁决。
   */
  private rallyScopeRows(): RallyScopeRow[] {
    const rowOf = (scope: RallyScope, label: string): RallyScopeRow => ({
      scope, label, blocked: rallySwitchBlocked(this.rallyPolicyOf(scope)),
    })
    return [rowOf('SQUAD', '小队'), rowOf('ALLIANCE', '联盟'), rowOf('NATION', '国家')]
  }

  // ---------- 目标搜索与流亡 ----------

  /** `radius` 为 null = 客户端还不知道上下界（第一次搜索），服务端按 SEARCH_DEFAULT_RADIUS 搜。 */
  searchTargets(radius: number | null): Promise<void> {
    this.track(TRACK_EVENTS.targetsSearch, { radius: trackParam(radius) })
    return this.write('targets', this.api.searchTargets({ radius, maxCount: 30 }), [],
      r => {
        this.searchResp = r
        this.targets.targets?.(r)
      })
  }

  /**
   * 流亡迁城。`doExile` 内部已经成功与失败都重拉了行军列表（按钮的冷却与在外部队数
   * 全来自那份响应），所以这里不再声明要刷新的面板 —— 再刷一遍只会多打一轮请求。
   */
  exile(): Promise<void> {
    this.track(TRACK_EVENTS.exile)
    return this.write('world', this.api.doExile(), [])
  }

  // ---------- 内部 ----------

  /**
   * 统一的写操作收尾：成功就落数据 + 重拉受影响列表，失败就只报原因。
   *
   * <p>`onOk` 跑在刷新<b>之前</b>：刷新会把面板重画，先落地这次的结果才不会被覆盖掉
   * （收割飘字就是这一类）。
   */
  private async write<T>(panel: string, call: Promise<NetOutcome<T>>, refresh: PanelKey[],
                         onOk?: (resp: T) => void, isCurrent?: () => boolean): Promise<void> {
    const outcome = await call
    if (isCurrent !== undefined && !isCurrent()) return
    if (outcome.kind !== 'ok') {
      this.say(panel, outcome)
      return
    }
    onOk?.(outcome.data)
    if (refresh.length > 0 && (isCurrent === undefined || isCurrent())) {
      await this.refresh(...refresh)
    }
  }

  private deliver<T>(panel: string, outcome: NetOutcome<T>, ok: (resp: T) => void): void {
    if (outcome.kind === 'ok') {
      ok(outcome.data)
      return
    }
    this.say(panel, outcome)
  }

  private rejectNeeds(panel: string, message: string): void {
    this.targets.error?.(panel, message)
    this.showNeedsInPanel(panel, message)
  }

  /**
   * 把「这件事现在做不了」写进面板**自己那条提示行**，再纯重递一次。
   *
   * <p>#357 只接了关卡与内城（它们各有一条瞬时带）。这一族里还有一批面板的提示是
   * 随数据重算的 `notice`（商店、战令、外观、集结、聊天）—— 直接改标签会被下一次
   * `attach` 覆盖掉，所以正确落点是**它们本来就带着的那个字段**。
   *
   * <p>只调"不发请求"的重递口：一次拒绝不该变成一次读放大。
   * army / bag / hero / social / reports 没有瞬时提示面（要新建 UI 面才能接），
   * 这里刻意不给它们造落点 —— 见台账 #358 未做②。
   */
  private showNeedsInPanel(panel: string, message: string): void {
    switch (panel) {
      case 'tech':
        this.techNotice = message
        this.deliverTech()
        return
      case 'gacha':
        this.gachaNotice = message
        this.deliverGacha()
        return
      case 'shop':
        this.shopNotice = message
        this.deliverShop()
        return
      case 'battlePass':
        this.battlePassNotice = message
        this.deliverBattlePass()
        return
      case 'levelReward':
        this.levelRewardNotice = message
        this.deliverLevelReward()
        return
      case 'avatarFrames':
        this.frameNotice = message
        this.deliverAvatarFrames()
        return
      case 'rallies':
        this.rallyNotice = message
        this.deliverRallies()
        return
      case 'chat':
        this.chatNotice = message
        this.deliverChat()
        return
      case 'nation':
        this.nationNotice = message
        this.deliverNation()
        return
      default:
      }
  }

  private say(panel: string, outcome: NetOutcome<unknown>, reason = AppRoot.reason(outcome)): void {
    this.targets.error?.(panel, reason)
    // 同一句话发给服务端：`targets.error` 的落点是 console.warn，只有开发者看得见，
    // 于是"某个面板一直是空的"这件事在没有人盯着 Console 的时候永远没人知道。
    // 这是所有面板读取的同一个收口点，所以只在这里加一次（刻意不写有几个：一写就会过期）。
    this.track(TRACK_EVENTS.panelLoadFailed, {
      panel,
      kind: outcome.kind,
      reason,
    })
  }

  /**
   * 从失败里取一句人看得懂的话。
   *
   * <p>网络失败与业务失败必须分得开：前者说「网络不通」（玩家会等），后者说服务端给的
   * 具体原因（玩家会去改操作）。合并成一句「操作失败」是玩家投诉的头号来源。
   */
  private static reason(outcome: NetOutcome<unknown>): string {
    switch (outcome.kind) {
      case 'network':
        return outcome.queued
          ? `网络不通，本次操作已排队，恢复后会自动重发：${outcome.message}`
          : `网络不通：${outcome.message}`
      case 'biz':
        return outcome.detail ?? outcome.msg
    }
    return '操作未完成'
  }

  get playerId(): string | null {
    return this.store.getState().playerId
  }

  /** 当前红点树。场景层绑定时读取，避免各面板再维护一份副本。 */
  get reddotTree(): ClientReddotTree {
    return this.reddot
  }

  /**
   * 问一次"这一屏弹不弹"，把答案交给面板（B19 S3-iv）。
   *
   * <p>**在登录之后、以及每次回到前台时问**：弹窗的时机由服务端的触发与频控决定，
   * 客户端不轮询也不猜 —— 问早了没触发、问晚了报价过期，两个都由服务端说了算。
   */
  /**
   * 回到前台要做的事（B19 S3-iv 的再触发）。由平台的前台回调驱动（`wx.onShow`）。
   *
   * <p><b>为什么重校时</b>：挂后台期间本地时钟可能漂移，而产出倒计时、弹窗倒计时全靠它；
   * 断线重连那条路径已经在做同一件事（见 `GameSession.bindNetworkEvents`），这里是第二条入口。
   *
   * <p><b>为什么再问一次弹窗</b>：挂后台期间玩家看不到任何东西，而礼包的触发是**有时效**的
   * （报价 60 分钟）—— 回来不问，那次触发就白过了。
   */
  async afterForeground(): Promise<void> {
    await this.session.syncTime()
    await this.showGiftPopup()
  }

  /**
   * 取一次运营公告（**安全刷新点**，收口清单 #2287 ⑤ / V26-2b）。
   *
   * <p><b>为什么是「点公告时取」而不是「登录时取」</b>：登录时取一次 ⇒ 玩家整个会话都看的是
   * 旧公告，除非重登 ⇒ 「运营改完公告玩家看不到」这件事会一直存在。
   *
   * <p>每次都通知视图“玩家打开了公告”；视图只有已经在公告模式且版本未变时才跳过重绘。
   * 若从公告返回了设置页，同版也必须再次打开。晚到的旧请求不能覆盖新公告。
   *
   * <p>拉不到就保持原样，**绝不因此报错打断玩家**（与礼包弹窗同一条纪律）。
   */
  async openNotice(): Promise<void> {
    // **点了就发**：口径是「有多少人想去看公告」，不是「有多少人成功看到了」——
    // 把拉取失败也算成想看，才看得出「公告位点了没反应」这类问题。
    this.track(TRACK_EVENTS.noticeOpen)
    const epoch = ++this.noticeEpoch
    const outcome = await this.api.noticeList()
    if (epoch !== this.noticeEpoch) return
    if (outcome.kind !== 'ok') {
      this.receipt(AppRoot.reason(outcome))
      return
    }
    const result = refreshNoticeView(outcome.data, this.noticeVersion)
    this.noticeVersion = result.view.version
    this.targets.noticeList?.(result.view, result.changed)
  }

  async showGiftPopup(): Promise<void> {
    const outcome = await this.api.giftPopup()
    if (outcome.kind !== 'ok') {
      return // 弹窗是加法：拉不到就这一屏不弹，绝不因此报错打断玩家
    }
    this.targets.giftPopup?.(outcome.data, outcome.data.serverNow)
    if (outcome.data.popup) {
      // 只在「服务端说弹」时记一次：拉到接口但 popup=false 不是一次展示，
      // 拿它当展示会让漏斗虚高（B19 S3-iv 的埋点口径）
      this.tracker?.track(TRACK_EVENTS.payPopupShow, {
        giftId: outcome.data.giftId ?? '',
        productId: outcome.data.productId ?? '',
      })
    }
  }

  /**
   * 买一档礼包：下单 → 拉起支付 → 轮询 → 把结果交给面板。
   *
   * <p>流程本体在 `GiftPayFlow`（有独立用例），这里只把它需要的四样依赖接上：
   * 两个网络调用、拉起支付的桥、以及埋点与时钟。
   */
  async buyGift(productId: string): Promise<void> {
    if (!this.targets.payResult || this.refillLoginPending) return
    const session = this.refillSession
    const result = await this.purchaseProduct(productId, (name, params) => this.tracker?.track(name, params))
    if (session === this.refillSession && result !== null) this.targets.payResult?.(result)
  }

  /** 复用同一支付与查单流程，结果由发起购买的界面显示。 */
  private async purchaseProduct(productId: string,
                                track: (name: string, params: Record<string, string>) => void): Promise<PayView | null> {
    const session = this.refillSession
    const owner = this.playerId
    const isCurrent = () => session === this.refillSession && owner === this.playerId && !this.refillLoginPending
    const flow = new GiftPayFlow({
      isCurrent,
      createOrder: (id, requestId) => this.api.createPayOrder(id, requestId),
      orderStatus: (orderId) => this.api.payOrderStatus(orderId),
      invokePayment: (params) => requestMidasPayment(params),
      now: () => Date.now(),
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      track,
    })
    const result = await flow.buy(productId)
    return isCurrent() ? result : null
  }
}

/**
 * 推送帧的最小校验，通过则按事件使用。
 *
 * <p>WS 帧是外部输入（服务端序列化 → 网络 → `JSON.parse`），字段缺失在这里是可能的，
 * 而缺一个字段的症状不是报错、是"未读账少一块"。所以按**我们要用的那几个字段**逐个确认；
 * 形状不对就当没收到：
 * 一条数得出来却读不出的未读，比少一条难查得多（前者永远清不掉）。
 *
 * <p>其余字段原样使用：服务端两条路（推送 / 离线补偿）发的是同一个视图结构
 * （`SocialEventView`，有 `coord` 与 `expired`），这一点由 `SocialPushShapeTest` 钉住 ——
 * 客户端不替它兜底重造字段，否则两边的形状会越走越远。
 */
function asPrivateMessageEvent(payload: unknown): SocialEventView | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const it = payload as Record<string, unknown>
  if (it.type !== 'PRIVATE_MESSAGE' || typeof it.eventId !== 'string'
      || typeof it.title !== 'string' || typeof it.relatedId !== 'string'
      || typeof it.occurredAt !== 'number') {
    console.warn('[chat] 私聊推送的字段不全，已忽略（未读账宁可少一条，也不能数出一条读不出的）')
    return null
  }
  return payload as SocialEventView
}

/** 显式校验推送和摘要里的数值坐标，坐标轴上的 0 也是有效地点。 */
function isActiveAttack(value: unknown): value is SocialEventView & { coord: { x: number, y: number } } {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<SocialEventView>
  return event.type === 'MEMBER_ATTACKED' && event.expired === false
    && typeof event.eventId === 'string' && event.eventId.length > 0
    && typeof event.title === 'string' && Number.isFinite(event.occurredAt)
    && Number.isSafeInteger(event.coord?.x) && Number.isSafeInteger(event.coord?.y)
}
