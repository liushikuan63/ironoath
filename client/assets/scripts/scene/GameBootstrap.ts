/**
 * 职责：唯一的启动入口 —— 造出 transport / NetModule / GameSession / GameApi / AppRoot，
 *      登录、拉首屏，并把本场景里**已经挂着**的面板 View 接到根上。
 * 依赖：cc（本文件是场景层，只有这里允许 import 'cc'）、game/session/*、scene/*PanelView。
 *
 * <p><b>为什么根在场景层而编排在 `game/session/AppRoot`</b>：`AppRoot` 要能在 node:test 里
 * 被完整驱动（点了按钮有没有真的发请求、失败有没有刷新），一旦它 import 'cc' 就做不到了。
 * 所以这个文件只干三件只有场景能干的事：选 transport、找面板组件、把 `home` 转给 WorldMap。
 *
 * <p><b>面板必须与本组件挂在同一个节点上</b>（`getComponent` 而不是 `getComponentInChildren`）：
 * 这是刻意的窄约定。自动去子节点里翻找会带来一种更难查的状态——「面板在场景里，但没接到根上」，
 * 表现仍是按钮没反应；挂在同一节点上则接不上就是显式的装配错误。
 *
 * <p><b>两个 baseUrl/wsUrl 是编辑器可改字段</b>：客户端的 generated 里
 * 只有配置表的类型没有值（`global.json` 不进包），所以地址必须由启动流程注入。
 * （`worldLayout` 曾同在这份名单里，2026-09-13 起改由 `MarchListResp` 随响应下发，
 * 客户端不再镜像 global.json 的 512/32/9。）
 */

// 这一行必须在所有 import 之前：模块按导入顺序深度优先求值，把它挪到后面（哪怕只挪一行）
// 就等于把锚点推迟，`bootMs` 会凭空少算一段 —— 而且少多少取决于前面那些模块谁先跑，
// 每次少得不一样多，所以退化不会以"变慢了"的形式出现，只会以"变快了"的形式出现。
import { bootElapsedMs } from '../game/session/BootClock'
import { _decorator, Color, Component, director, Graphics, Label, Node, Size, sys, UITransform, view } from 'cc'
import { FetchHttpTransport } from '../net/FetchTransport'
import { NetModule } from '../net/NetModule'
import type { NetConfig, NetDeps } from '../net/NetModule'
import { WxHttpTransport, WxSocketTransport } from '../net/WxTransport'
import { BrowserSocketTransport } from '../net/BrowserTransport'
import type { HttpTransport, SocketTransport } from '../net/NetTransport'
import { Prng } from '../core/Prng'
import { TimeSync } from '../core/TimeSync'
import { gameStore } from '../game/store/Store'
import { AppRoot } from '../game/session/AppRoot'
import type { PanelTargets, Tracker } from '../game/session/AppRoot'
import { GameApi } from '../game/session/GameApi'
import type { GameApiDeps } from '../game/session/GameApi'
import { GameSession } from '../game/session/GameSession'
import { ApiTrackTransport } from '../game/track/ApiTrackTransport'
import { CrashReporter, installGlobalHooks } from '../game/session/CrashReporter'
import { TRACK_EVENTS } from '../game/track/TrackEvents'
import { decideUpdateGate } from '../game/release/UpdateGate'
import { applySystemUiFont } from './UiFont'
import { SettingsPanelView } from './SettingsPanelView'
import { GiftPopupView } from './GiftPopupView'
import { StaminaDetailOverlay } from './StaminaDetailOverlay'
import { TechPanelView } from './TechPanelView'
import { EquipPanelView } from './EquipPanelView'
import { ExpPickOverlay } from './ExpPickOverlay'
import { AwakenPickOverlay } from './AwakenPickOverlay'
import { SkillPickOverlay } from './SkillPickOverlay'
import { ComposePickOverlay } from './ComposePickOverlay'
import { RecruitPanelView } from './RecruitPanelView'
import { GachaDisclosureView } from './GachaDisclosureView'
import { GachaHistoryView } from './GachaHistoryView'
import { NationPanelView } from './NationPanelView'
import { CreditsOverlay } from './CreditsOverlay'
import { LineupEditOverlay } from './LineupEditOverlay'
import { SocialCreateOverlay } from './SocialCreateOverlay'
import { buildSettingsView } from '../game/settings/SettingsPanel'
import type { SettingsAction } from '../game/settings/SettingsPanel'
import { authorizePrivacy } from '../game/privacy/PrivacyConsent'
import type { PrivacyApiLike, PrivacyPlan } from '../game/privacy/PrivacyConsent'
import { NetworkNotice } from '../game/network/NetworkNotice'
import type { UpdateGateDecision } from '../game/release/UpdateGate'
import type { AppVersionResp, NetworkTuning } from '../net/generated/OpsProtocol'
import type { DiplomacyRelation, NationOffice } from '../net/generated/NationProtocol'
import type { NetOutcome, NetworkSignal } from '../net/NetModule'
import { TrackClient } from '../game/track/TrackClient'
import { CityPanelView } from './CityPanelView'
import { ArmyPanelView } from './ArmyPanelView'
import { HeroPanelView } from './HeroPanelView'
import { BagPanelView } from './BagPanelView'
import { StagePanelView } from './StagePanelView'
import { QuestPanelView } from './QuestPanelView'
import { MailPanelView } from './MailPanelView'
import { GuideView } from './GuideView'
import { BattleReportPanelView } from './BattleReportPanelView'
import { playbackOptionsOf } from '../game/battle/BattleReportPanel'
import { SocialPanelView } from './SocialPanelView'
import { PowerPanelView } from './PowerPanelView'
import { ShopPanelView } from './ShopPanelView'
import { AvatarFramePanelView } from './AvatarFramePanelView'
import { BattlePassPanelView } from './BattlePassPanelView'
import { LevelRewardPanelView } from './LevelRewardPanelView'
import { TargetSearchView } from './TargetSearchView'
import { ChoiceOverlay } from './ChoiceOverlay'
import { MarchComposeOverlay } from './MarchComposeOverlay'
import { AutoRefillOverlay } from './AutoRefillOverlay'
import { RepeatMarchOverlay } from './RepeatMarchOverlay'
import { OfflineReportOverlay } from './OfflineReportOverlay'
import { WorldMap } from './WorldMap'
import { PanelNav } from './PanelNav'
import { installAudio, isMuted, playSfx, setMuted } from './AudioService'
import { RewardToastQueue } from '../game/reward/RewardToastQueue'
import type { ToastTuning } from '../net/generated/Protocol'
import { preloadRuntimeArt } from './ArtCatalog'
import { claimReceiptText } from '../game/activity/ActivityPanel'
import { buildClaimSummary } from '../game/quest/QuestPanel'

const { ccclass } = _decorator

/**
 * 客户端网络层与时钟校准的**内置默认值**。
 *
 * <p><b>这些不是「最终值」</b>：它们是**第一个请求**（版本检查）用的值，
 * 因为那个响应本身就是用这些参数发的（鸡生蛋）。响应到达后，服务端下发的真值会覆盖它们
 * （`net.applyNetworkTuning` / `timeSync.applyTimeSyncTuning`），**之后的请求一律用服务端那份**。
 *
 * <p><b>为什么真值由服务端下发而不是客户端抄表</b>：这些数住在 `global.json`，
 * 而**客户端没有配置表加载器**（`global.json` 不进包，客户端只有生成的类型、没有表数据）
 * ⇒ 客户端拿不到表。写死一份会与服务端悄悄漂移，症状是「谁都没报错」的偏差
 * （与 `TrackPolicy` 随 `/ops/app/version` 下发是同一条理由）。
 *
 * <p><b>为什么这里还留着一份</b>：因为版本检查本身要用它们发出去。
 * 留一份**默认值**不是「抄表」—— 它会被服务端的值覆盖，而抄表是永远不覆盖。
 * 两者的区别在下面那条测试里钉着。
 */
const DEFAULT_NET_TUNING = {
  maxRetryAttempts: 3,
  retryBaseDelayMs: 500,
  retryMaxDelayMs: 8_000,
  offlineQueueMax: 50,
  requestTimeoutMs: 5_000,
}
const DEFAULT_TIME_SYNC_TUNING = {
  alphaFixed: 2_000,
  jitterFactorFixed: 30_000,
  initialBestRttMs: 150,
}

/**
 * 客户端自报版本。点分数字，服务端按段比较（`ReleaseSystemTest` 钉过 "1.10.0" > "1.9.0"）。
 * 它是**发出去的参数**而不是玩法数值，所以不进 `global.json`；真正权威的那个是表里的
 * `RELEASE_LATEST_VERSION`，这里只是"我是谁"。
 */
// config-copy-exempt: 客户端自报版本不是 global 表的行值 —— 它是「我是谁」的出站参数，
// 与表里的「最新版本号」是两个不同的事实（表里那两条管的是服务端认不认这个版本）。
const CLIENT_VERSION = '1.0.0'
/** 离线未发批次的缓冲上限。`TrackQueue` 刻意不设默认值，必须由组合根给一个。 */
const TRACK_MAX_UNSENT_BATCHES = 3
/** `tick()` 的驱动间隔。埋点攒批按秒判定，所以一秒一次足够且不会每帧读时钟。 */
const TRACK_TICK_INTERVAL_MS = 1_000
/** 会话结束时若已连续空闲超过这个秒数，就把它记成一次流失信号。 */
const CHURN_IDLE_SECONDS = 120

/** 微信回调 API 由纯模块串成启动前置；浏览器预览传 null。 */
function privacyApi(): PrivacyApiLike | null {
  return isWxRuntime() ? ((globalThis as Record<string, unknown>).wx as PrivacyApiLike) : null
}

/** 打开平台配置的协议页（设置页那一行）。 */
function openPrivacyContract(): void {
  const wxApi = (globalThis as Record<string, unknown>).wx as {
    openPrivacyContract?: (options: Record<string, unknown>) => void
  } | undefined
  if (wxApi?.openPrivacyContract === undefined) {
    console.warn('[privacy] 当前平台没有 openPrivacyContract（浏览器/编辑器预览）')
    return
  }
  wxApi.openPrivacyContract({
    fail: (error: unknown) => console.warn('[privacy] 打开隐私协议失败', error),
  })
}

function isWxRuntime(): boolean {
  return typeof (globalThis as Record<string, unknown>).wx !== 'undefined'
}

@ccclass('GameBootstrap')
export class GameBootstrap extends Component {
  /** HTTP 基址，无尾斜杠。 */
  baseUrl = 'http://localhost:8080'
  wsUrl = 'ws://localhost:8080/ws'
  deviceId = ''
  /** 最近一次 /ops/app/version 的响应：设置页要显示版本与客服入口，拦更新时也要用。 */
  private appVersion: AppVersionResp | null = null
  /** 隐私授权计划：启动时问一次平台，设置页那行与 [boot] 自检行都要用它。 */
  private privacyPlan: PrivacyPlan = { request: false, contractName: null, apiAvailable: false }
  /** 弱网提示的判定（该说什么由 {@code NetworkNotice} 决定，场景只负责把它写进那一行）。 */
  private netNotice: NetworkNotice | null = null
  /** 顶部那一行（节点 + 文本）。没内容时节点不激活，所以它不长期占屏幕。 */
  private netNoticeRow: Node | null = null
  private netNoticeLabel: Label | null = null
  nickName = '无名君主'

  /** 编排本体。其它场景组件要调服务端就通过它，不要各自 new 一条网络栈。 */
  root: AppRoot | null = null

  private net: NetModule | null = null
  /**
   * 时钟校准器。**存成字段是为了版本检查响应到达后能改它的参数**
   * （服务端下发的对时参数，见 {@link applyServerNetworkTuning}）。
   */
  private timeSync: TimeSync | null = null
  /**
   * HTTP 传输层。**存成字段是为了版本检查响应到达后能改它的超时**
   * （超时的执行点在这一层，见 {@link applyServerNetworkTuning}）。
   */
  private httpTransport: HttpTransport | null = null
  private nav: PanelNav | null = null
  /** 出征编成弹层（B25-S1）。它是弹层不是面板，所以不走 `panel()` 那张按名字查表的通道。 */
  private marchCompose: MarchComposeOverlay | null = null
  private autoRefill: AutoRefillOverlay | null = null
  private repeatMarch: RepeatMarchOverlay | null = null
  /** 军队行上「队列」的菜单（B26 S15）。挂在 Game 节点上，不挂在军队面板里：
   * 面板每为倒计时重渲染一次就会把行 addChild 到父节点末尾，建在面板里的弹层必然被压住 */
  private armyQueue: ChoiceOverlay | null = null
  /** 「用哪一张加速治疗」（V12）。与 `armyQueue` 同组件不同实例：标题在构造时定死。 */
  private treatSpeedupPicker: ChoiceOverlay | null = null
  /** 开源许可与署名（V14）。内容是静态的，建一次、只切可见性。 */
  private creditsOverlay: CreditsOverlay | null = null
  private offlineReport: OfflineReportOverlay | null = null
  /** 引导层（B18）：整屏遮罩 + 气泡，挂在所有面板与导航条之上。 */
  private guide: GuideView | null = null
  private unsubscribeNetworkEvents: (() => void) | null = null
  /** 推送订阅的退订句柄。`gameBus` 是模块级单例，不退订会让重登的第二个根也被调一次。 */
  private unsubscribePush: (() => void) | null = null
  private openingAttackMap = false
  private booting = false
  private destroyed = false
  private trackClient: TrackClient | null = null
  private crash: CrashReporter | null = null
  private uninstallCrashHooks: (() => void) | null = null
  private lastTickAt = 0
  private lastActionAt = 0
  private noticeOpenSerial = 0
  /** 本次启动的面板视图装配账（targets() 里写）。找不到视图是静默的，所以账必须自己记。 */
  private panelViews: { attempted: number, missing: string[] } = { attempted: 0, missing: [] }

  /**
   * 崩溃时所在场景名。拿不到就返回 null ——
   * "崩在场景切换之间"本身就是有效信息，编一个名字反而会把排查的人带到别处去。
   */
  /**
   * 本机固定账号 id。
   *
   * <p><b>为什么必须持久化</b>：留空时原来每次刷新都生成 `web-<时间戳>` ——
   * 也就是说玩家每次刷页面都会变成一个新号，刚升的建筑、刚领的任务全都不见了。
   * 用 {@code sys.localStorage} 而不是 window.localStorage：后者在微信小游戏里不存在。
   *
   * <p>受限环境（隐私模式、部分 WebView）读写可能抛异常：那就退回"本次临时账号"，
   * 但**不能因此启动失败** —— 登不进去比丢档更糟。
   */
  private resolveDeviceId(): string {
    if (this.deviceId.length > 0) {
      return this.deviceId
    }
    const key = 'ironoath.deviceId'
    try {
      const saved = sys.localStorage.getItem(key)
      if (saved !== null && saved.length > 0) {
        return saved
      }
      const created = `web-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`
      sys.localStorage.setItem(key, created)
      return created
    } catch (error) {
      console.warn('[session] 本机存储不可用，本次使用临时账号（刷新后会换号）', error)
      return `web-${Date.now()}`
    }
  }

  /**
   * 取微信登录凭证（B15 §三）。
   *
   * <p>只有小游戏运行时才调 wx.login；浏览器/编辑器预览返回 null，
   * 服务端会退回 deviceId 建档（本地开发与既有单测的行为不变）。
   *
   * <p>登录失败不阻断启动：返回 null 走设备号路径，玩家仍能进游戏 ——
   * 微信侧偶发失败时"进不去"比"这次当作新设备"更糟（后者至少能玩，前者是黑屏）。
   * 服务端拿到 code 后换 openid，同一微信永远回到同一份存档。
   */
  private resolveWxCode(): Promise<string | null> {
    if (!isWxRuntime()) {
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      wx.login({
        success: (res) => {
          if (typeof res.code === 'string' && res.code.length > 0) {
            resolve(res.code)
            return
          }
          console.warn('[session] wx.login 未返回 code，本次使用设备号建档')
          resolve(null)
        },
        fail: (err) => {
          console.warn('[session] wx.login 失败，本次使用设备号建档', err.errMsg)
          resolve(null)
        },
      })
    })
  }

  private currentSceneName(): string | null {
    const d = director as unknown as { getScene?: () => { name?: string } | null }
    const name = typeof d.getScene === 'function' ? d.getScene()?.name : undefined
    return typeof name === 'string' && name.length > 0 ? name : null
  }

  override onLoad(): void {
    this.installViewportGuard()
    void this.startup()
  }

  /** 先预加载美术，再建导航与面板；失败时加载器内部告警，UI 继续使用 Graphics 兜底。 */
  private async startup(): Promise<void> {
    await preloadRuntimeArt()
    if (this.destroyed) {
      return
    }
    // 导航层：由它建出各面板节点（初始未激活，因此不会十七个面板一起画满屏背景），
    // 本组件只按 key 去找它们。放在 boot 之前：targets() 在登录成功后要立刻找得到这些组件。
    this.nav = this.node.addComponent(PanelNav)
    /** onShow 只知道"现在是什么"，判断"刚离开了哪一格"要自己记一个上一次。 */
    let previousKey = this.nav.current()
    // 音效层挂在同一个 host 上：AudioSource 必须属于活跃场景，否则 playOneShot 一声不出且不报错
    installAudio(this.node)
    this.buildGuideLayer()
    // 邮件不占首屏：多一个并发请求会挤那 3 秒预算（首屏判据是「可交互」而不是「可见」），
    // 而邮箱不在可交互的必需项里 —— 玩家点开那一格才拉第一次。onShow 这个钩子此前挂着没人用。
    this.nav.onShow = key => {
      // 离开地图会解绑 requester；每次回到地图都经权威行军列表重新初始化。
      // 只在登录时预取一次，第二次进场便会留在 worldReady=false。
      // 支援入口自己等待进场完成再定位。普通换页会撤销还在取摘要的跳转。
      if (!this.openingAttackMap) {
        this.root?.cancelSocialVisit()
        if (key === 'world') void this.root?.refresh('world')
      }
      if (key === 'mail') {
        void this.root?.refresh('mail')
      }
      // 地图结算发生在预拉之后。再进战报时同批刷新战斗和侦察两个页签。
      if (key === 'reports') {
        void this.root?.refresh('reports')
      }
      // 兵营解锁与带兵上限会被城建、编队改变；训练/治疗到期也由列表读取惰性结算。
      // 每次进入都取权威响应，不能继续复用登录时的兵营等级、容量或训练队列。
      if (key === 'city') { void this.root?.refresh('city') }
      if (key === 'army') {
        void this.root?.refresh('army')
      }
      // 活动不占首屏（B17 §六：它是任务面板里的一个页签），玩家真点开任务那一格才拉第一次。
      // 每次打开都拉而不是"只拉一次"：读取路径在服务端会顺手同步窗口，缓存会让 EXPIRED 迟到
      // 任务进度也会被城建、训练与战斗推进：打开时重拉，才能领刚完成的任务。
      if (key === 'quest') {
        void this.root?.refresh('quest', 'activity')
      }
      // 商店不占首屏：多一个并发请求会挤那 3 秒预算，而货架不在可交互的必需项里
      if (key === 'shop') {
        void this.root?.refresh('shop')
      }
      // 招募同理，而且它每次打开都要重拉：卡池那一行的「还剩几次」是服务端算的，
      // 缓存会让刚刚抽掉的那一次迟到（表现是"明明抽过了还让我抽"）
      if (key === 'gacha') {
        void this.root?.openGacha()
      }
      // 社交页的按钮门控靠权限列表（B26 S1）。此前这一条从来没拉过 ⇒ 面板里
      // 已经接好线的「踢出」「捐献」**永远置灰**，玩家看得见却永远点不动，界面还不说原因。
      if (key === 'social') {
        void this.root?.loadSocialGates()
        // 两份发现型列表（可申请联盟 / 可加入小队）也在这里拉，**不在首屏批次里**：
        // 新号默认既没队也没盟，挂在首屏等于白加两条他还没点开的请求
        void this.root?.loadSocialDiscovery()
      }
      // 外观同理（B24 块③），而且它更该每次打开都拉：框的「佩戴中」是这里唯一的状态来源，
      // 缓存会让"刚刚在商店买的那一枚"迟到（看着像买了没到账）
      if (key === 'avatarFrames') {
        void this.root?.refresh('avatarFrames')
      }
      // 战令同理（B24 S-d-e）：它的进度由任务与活动推进，缓存会让"刚刚领任务加的分"迟到
      if (key === 'battlePass') {
        void this.root?.refresh('battlePass')
      }
      // 等级奖励同理（收口清单 #829 裁决②）：能不能领由服务端按主城等级现算，
      // 而主城刚升的那一级就是它唯一的触发源 —— 用缓存会让"刚升上的那一行"仍是灰的
      if (key === 'levelReward') {
        void this.root?.refresh('levelReward')
      }
      // 战力页重拉"当前页签那一份"：赛季页那一行是倒计时，而面板节点常驻、不会自己重画，
      // 复用上一次的值会显示一个已经过期的「还剩 N 天」（榜那一侧同理，名次一直在变）
      if (key === 'power') {
        void this.root?.reloadRankTab()
      }
      // 引导的每一步都是"在某面板上弹"，所以换面板要重算一次该不该画（判定在驱动器里，这里只触发）
      this.guide?.repaint()
      // 离开世界地图时收尾（`GameApi.leaveWorld`：解绑 world requester + 清 worldReady）。
      // 2026-09-22 之前这个方法**一处调用都没有**（收口清单"客户端发送口缺口"里的 leaveWorld）——
      // 后果不是画错，而是"绑了不解"：世界那一套 requester 一直挂在适配层上，
      // 且重新进场时 `enterWorld` 因为 `worldReady` 仍为真而跳过初始化。
      // 口径（我定的）：离开 = 回内城页签，**不加二次确认**（可回退、无损，没有要保护的东西）。
      if (previousKey === 'world' && key !== 'world') {
        this.root?.leaveWorld()
      }
      if (previousKey === 'gacha' && key !== 'gacha') {
        this.root?.closeGachaProbability()
        this.root?.closeGachaHistory()
      }
      previousKey = key
    }
    void this.boot()
  }

  /**
   * 引导层（B18）。节点在 PanelNav 之后挂上 ⇒ 同层兄弟里它排在最后，遮罩自然压住面板与导航条，
   * 不必给任何面板加"让位"的逻辑（那会在每个面板里各写一遍）。
   *
   * <p>它装配当前面板、可用区域、可见城景障碍、埋点出口与上报一步。
   * 一帧该长什么样、该不该有这一帧，全在 GuideDriver（那部分有 CI 用例）。
   */
  private buildGuideLayer(): void {
    const node = new Node('Guide')
    node.layer = this.node.layer
    this.node.addChild(node)
    const layer = node.addComponent(GuideView)
    this.guide = layer
    layer.openPanelKey = () => this.nav?.current() ?? null
    layer.contentRectFor = key => this.nav?.contentRectFor(key) ?? null
    layer.cityObstacleNodes = () => this.panel(CityPanelView, 'city')?.guideObstacleNodes() ?? []
    layer.onCityGuideVisibility = visible => this.panel(CityPanelView, 'city')?.setCityGuideVisible(visible)
    layer.onTrack = (action, stepId, version) => this.root?.trackGuideStep(action, stepId, version)
    layer.onReport = (stepId, action) => {
      // 回执才能改位置：advanced=false 时服务端给回来的还是当前那一步，界面就留在原步等玩家。
      // `advanced` 一并交给视图，让它把"还没达成"讲给玩家听 —— 否则点了「我完成了」界面毫无反应。
      void this.root?.guideProgress(stepId, action,
        resp => this.guide?.applyProgress(resp.nextStepIndex, resp.advanced))
    }
  }

  /** 按导航 key 取面板组件。未激活的节点也能拿到组件对象（只是还没跑 onLoad）。 */
  private panel<T extends Component>(ctor: new () => T, key: string): T | null {
    const node = this.node.getChildByName(key)
    return node === null ? null : node.getComponent(ctor)
  }

  /**
   * 窄视口提示：游戏按 960×640 横屏设计，在窄高窗口（侧栏、竖屏手机）里等比缩放后
   * 字会小到看不清 —— 表现是"顶部一小条、下面全黑，看不出来是什么"。
   *
   * <p>与其让玩家面对一个缩小的画面猜，不如显式告诉他「把窗口拉宽」，并给一个全屏按钮。
   * 只在有 DOM 的运行时安装（微信小游戏走 wx API，不走这条）。
   */
  private installViewportGuard(): void {
    // 微信小游戏没有 DOM；即使适配层补出了 window/document，屏幕宽度也永远
    // 小于内城设计的 900px。不排除平台，玩家第一眼看到的就是一层"窗口太窄"。
    if (isWxRuntime() || typeof document === 'undefined' || typeof window === 'undefined') {
      return
    }
    const MIN_WIDTH = 900
    const overlay = document.createElement('div')
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:99999', 'display:none',
      'align-items:center', 'justify-content:center', 'flex-direction:column',
      'gap:16px', 'background:rgba(12,10,9,0.96)', 'color:#e2d6be',
      'font:16px/1.6 "Microsoft YaHei",sans-serif', 'text-align:center', 'padding:24px',
    ].join(';')
    const title = document.createElement('div')
    title.textContent = '窗口太窄，画面会小到看不清'
    title.style.cssText = 'font-size:20px;color:#b8860b'
    const detail = document.createElement('div')
    const button = document.createElement('button')
    button.textContent = '进入全屏'
    button.style.cssText = 'padding:10px 24px;font-size:16px;background:#b8860b;'
      + 'color:#1a1310;border:0;border-radius:6px;cursor:pointer'
    button.addEventListener('click', () => {
      const root = document.documentElement
      if (typeof root.requestFullscreen === 'function') {
        void root.requestFullscreen()
      }
    })
    overlay.appendChild(title)
    overlay.appendChild(detail)
    overlay.appendChild(button)
    document.body.appendChild(overlay)
    const sync = (): void => {
      overlay.style.display = window.innerWidth < MIN_WIDTH ? 'flex' : 'none'
      detail.textContent = `当前宽度 ${window.innerWidth}px；游戏按横屏设计，建议至少 ${MIN_WIDTH}px。`
        + '把窗口拉宽后这层提示会自动消失。'
    }
    sync()
    window.addEventListener('resize', sync)
  }

  /**
   * 埋点的秒级驱动 + 活动时间戳。
   *
   * <p>`TrackClient` 刻意不自带定时器（常驻定时器在 Cocos 里会跨场景继续跑），
   * 所以由本组件的 `update` 驱动。这里也不用 `dt` 累加：`sys.now()` 与事件时间戳同源，
   * 累 `dt` 会让"隔 10 秒 flush"在掉帧时比服务端预期慢一截。
   */
  override update(): void {
    const now = sys.now()
    if (now - this.lastTickAt < TRACK_TICK_INTERVAL_MS) {
      return
    }
    this.lastTickAt = now
    if (this.nav?.current() === 'social') void this.root?.tickDisbandProtection()
    this.trackClient?.tick()
  }

  override onDestroy(): void {
    this.destroyed = true
    this.root?.closeGachaProbability()
    this.root?.closeGachaHistory()
    this.root?.destroyTechScene()
    this.autoRefill?.destroy()
    this.autoRefill = null
    this.repeatMarch?.destroy()
    this.repeatMarch = null
    // 先卸载全局钩子：不卸的话场景都没了，异常仍然会回调到这个已释放的组件上，
    // 表现是"切场景之后偶发报错"，而没人知道是谁还在监听
    this.uninstallCrashHooks?.()
    this.uninstallCrashHooks = null
    this.crash = null
    const client = this.trackClient
    if (client !== null) {
      const idleSeconds = Math.floor((sys.now() - this.lastActionAt) / 1000)
      if (idleSeconds >= CHURN_IDLE_SECONDS) {
        client.track(TRACK_EVENTS.churn, { idleSec: String(idleSeconds), lastAction: 'none' })
      }
      // 进程马上就不在了：不冲刷的话这条会话的尾部事件会永远留在内存里
      client.onBackground()
      void client.settle()
    }
    this.unsubscribeNetworkEvents?.()
    this.unsubscribeNetworkEvents = null
    this.unsubscribePush?.()
    this.unsubscribePush = null
    this.net?.disconnect()
    this.net = null
    this.nav = null
    this.root = null
    this.trackClient = null
  }

  /**
   * 起网络栈 → 登录 → 拉首屏 → 接面板。
   *
   * <p>面板**先接后登录**：View 的 `attach()` 在节点 `onLoad` 之前会先进 pending 缓冲，
   * 所以接得早不会丢数据；反过来先登录再接，就会有响应因为没人接而落空。
   */
  /**
   * 用服务端下发的网络层与对时参数覆盖客户端的默认值。
   *
   * <p><b>为什么需要这一步</b>：这些数住在 `global.json`，而**客户端没有配置表加载器**
   * （`global.json` 不进包，客户端只有生成的类型、没有表数据）⇒ 客户端拿不到表。
   * 写死一份会与服务端悄悄漂移，症状是「谁都没报错」的偏差
   * （与 `TrackPolicy` 随 `/ops/app/version` 下发是同一条理由）。
   *
   * <p><b>为什么不是「构造时就用服务端的值」</b>：版本检查**本身就是一个请求**，
   * 而它要用这些参数发出去 ⇒ 鸡生蛋。所以是「先用默认值发第一个请求，拿到响应后覆盖」。
   * 覆盖**只影响之后的请求** —— 已经发出的那个请求用的是默认值，那是对的。
   *
   * <p><b>为什么拆成三处</b>：退避/队列上限在 `NetModule`、超时在**传输层**
   * （`AbortController` / `wx.request` 的 timeout 就在那一层）、对时参数在 `TimeSync` ——
   * 三个参数各自住在不同的执行点，所以各改各的。
   */
  private applyServerNetworkTuning(tuning: NetworkTuning): void {
    this.net?.applyNetworkTuning({
      maxRetryAttempts: tuning.maxRetryAttempts,
      retryBaseDelayMs: tuning.retryBaseDelayMs,
      retryMaxDelayMs: tuning.retryMaxDelayMs,
      offlineQueueMax: tuning.offlineQueueMax,
      requestTimeoutMs: tuning.requestTimeoutMs,
    })
    this.timeSync?.applyTimeSyncTuning(tuning.timeSyncAlphaFixed, tuning.timeSyncJitterFactorFixed)
    // 可选方法：单测注入的假传输实现可能没有它（它们不真的发网络请求）
    this.httpTransport?.applyTimeout?.(tuning.requestTimeoutMs)
  }

  private async boot(): Promise<void> {
    if (this.booting) {
      return
    }
    this.booting = true
    // 微信隐私结果是登录与首个服务端请求的前置条件。查询和弹窗都由平台回调结束，
    // 不能把“已调用授权 API”误作“玩家已同意”；浏览器预览没有微信 API 时继续。
    const privacy = await authorizePrivacy(privacyApi())
    this.privacyPlan = privacy.plan
    if (this.destroyed) return
    if (!privacy.allowed) {
      this.showPrivacyNotice(privacy.blockedReason)
      return
    }
    const timeSync = new TimeSync({
      alphaFixed: DEFAULT_TIME_SYNC_TUNING.alphaFixed,
      jitterFactorFixed: DEFAULT_TIME_SYNC_TUNING.jitterFactorFixed,
      initialBestRttMs: DEFAULT_TIME_SYNC_TUNING.initialBestRttMs,
    })
    this.timeSync = timeSync
    let seq = 0
    // 弱网提示必须在**第一个请求之前**就建好：第一次请求（版本检查）本身就可能在弱网下重投，
    // 而 B16 验收 2 要的那句"重试提示"恰恰是给这一段等待看的
    this.netNotice = new NetworkNotice()
    this.createNetworkNoticeRow()
    // 传输层的超时**可被下发覆盖**（超时的执行点在这一层：AbortController / wx.request 的 timeout）。
    // 与 NetModule 的退避参数一样：先用默认值把第一个请求发出去，拿到响应后换成服务端那份。
    const httpTransport = isWxRuntime() ? new WxHttpTransport(DEFAULT_NET_TUNING.requestTimeoutMs)
      : new FetchHttpTransport(DEFAULT_NET_TUNING.requestTimeoutMs)
    this.httpTransport = httpTransport
    const deps: NetDeps = {
      http: httpTransport,
      socketFactory: (url: string): SocketTransport =>
        isWxRuntime() ? new WxSocketTransport(url) : new BrowserSocketTransport(url),
      now: () => sys.now(),
      delay: (ms: number) => new Promise<void>(resolve => {
        setTimeout(resolve, ms)
      }),
      // 只用于退避抖动，不参与任何结算，所以种子可以来自时钟
      rng: Prng.of(Date.now()),
      newRequestId: () => `req-${Date.now()}-${++seq}`,
      newTraceId: () => `trace-${Date.now()}-${seq}`,
      notifyNetwork: (signal) => this.renderNetworkNotice(signal),
    }
    const config: NetConfig = {
      baseUrl: this.baseUrl,
      wsUrl: this.wsUrl,
      maxRetryAttempts: DEFAULT_NET_TUNING.maxRetryAttempts,
      retryBaseDelayMs: DEFAULT_NET_TUNING.retryBaseDelayMs,
      retryMaxDelayMs: DEFAULT_NET_TUNING.retryMaxDelayMs,
      offlineQueueMax: DEFAULT_NET_TUNING.offlineQueueMax,
      requestTimeoutMs: DEFAULT_NET_TUNING.requestTimeoutMs,
    }
    const net = new NetModule(config, deps)
    this.net = net
    const session = new GameSession({ net, store: gameStore, timeSync,
      now: () => sys.now(), newRequestId: deps.newRequestId })
    const apiDeps: GameApiDeps = {
      net, store: gameStore, timeSync, now: () => sys.now(), newRequestId: deps.newRequestId,
    }
    const api = new GameApi(apiDeps)

    // 版本闸门是**登录之前**的第一件事：协议写明 forceUpdate=true 时客户端必须停在提示页、
    // 不得进入游戏，而"进入游戏"的第一步就是登录与拉十七个面板 —— 判定排在它们之后等于没拦。
    // 同一次响应后面还要用来建埋点（攒批策略在这份响应里），所以只发这一次请求。
    const version = await api.appVersion(CLIENT_VERSION, null)
    this.appVersion = version !== null && version.kind === 'ok' ? version.data : null
    // 服务端下发的网络层与对时参数：从这一刻起，**之后的每个请求**都用它们。
    // （第一个请求用的是内置默认值 —— 那时还没有「服务端说的值」可用，这是对的。）
    if (this.appVersion !== null) {
      this.applyServerNetworkTuning(this.appVersion.networkTuning)
    }
    // 攒批策略由服务端下发（10 条或 10 秒那种），客户端不写死。appVersion 是公开端点，
    // 登录前就能调 —— 所以 startup 这个"登录前"的事件才有地方发。
    // 刻意建在闸门**之前**：被强制更新挡在提示页的那批玩家恰恰是最需要被数到的人
    // （他们"进不来"），没有 tracker 就读不到任何东西。update() 里的 trackClient.tick()
    // 与本方法的提前 return 无关，所以队列照样会冲出去。
    const tracker = await this.buildTracker(api, version)
    this.trackClient = tracker
    const gate = decideUpdateGate(version, CLIENT_VERSION)
    if (gate.blocked) {
      this.showUpdateNotice(gate)
      const blocked = {
        platform: isWxRuntime() ? 'wechat' : 'web',
        started: 'false',
        blocked: 'force-update',
        clientVersion: CLIENT_VERSION,
        latestVersion: gate.latest ?? '',
        bootMs: String(bootElapsedMs()),
      }
      console.log('[boot] ' + JSON.stringify({
        platform: blocked.platform,
        started: false,
        blocked: 'force-update',
        clientVersion: CLIENT_VERSION,
        latestVersion: gate.latest,
        notice: gate.notice,
        // 停在提示页也是一次首屏：玩家已经看到一个界面了。不带这个数的话，
        // "强制更新页出现得有多快"在小游戏运行时里永远是一格空白
        bootMs: bootElapsedMs(),
      }))
      // 自检行只有开发者工具的 Console 能看见，而那边不落文件 —— 同一个事实再发一份到服务端，
      // "被挡在更新页的人有多少"才是可查的。startup 刻意留到闸门之后：崩溃率的分母口径是
      // "这个版本有人跑起来"，把永久停在提示页的那批掺进去会稀释一个已有指标
      tracker?.track(TRACK_EVENTS.bootCheck, blocked)
      return
    }

    // 崩溃上报**不依赖埋点是否可用**：拿不到 TrackPolicy 时游戏照样要能收崩溃。
    // 有 tracker 就走它（`TrackClient.reportCrash` 不排队、不重投、失败只告警），
    // 没有就直接发端点 —— 两条路都是"尽力一次"，因为崩溃上报重投的意义是零（进程可能已退出）
    this.crash = new CrashReporter({
      sink: tracker === null
        ? {
          report: (crash) => {
            void api.reportCrash({ ...crash, ts: Date.now() }).then(
              (outcome) => {
                if (outcome.kind !== 'ok') {
                  console.warn('[crash] 崩溃上报未被收下', outcome.kind)
                }
              },
              (error: unknown) => console.warn('[crash] 崩溃上报失败', error),
            )
          },
        }
        : { report: (crash) => tracker.reportCrash(crash) },
      clientVersion: CLIENT_VERSION,
      sceneName: () => this.currentSceneName(),
      traceId: () => net.lastTraceId(),
      now: () => sys.now(),
    })
    this.uninstallCrashHooks = installGlobalHooks((error) => this.crash?.handle(error))

    this.unsubscribeNetworkEvents = session.bindNetworkEvents()
    // 每次动作都会经过根的 track，所以活动时间戳在这里刷一次就够 ——
    // 否则要在十四个回调里各写一遍"记得我还在"，而漏写的那个动作会变成"玩家没做它"
    const activity: Tracker | null = tracker === null ? null : {
      track: (name, params) => {
        this.lastActionAt = sys.now()
        tracker.track(name, params)
      },
    }
    this.root = new AppRoot({ api, session, store: gameStore, timeSync, targets: this.targets(),
      tracker: activity,
      buildingHistoryStorage: {
        getItem: key => sys.localStorage.getItem(key),
        setItem: (key, value) => sys.localStorage.setItem(key, value),
      },
    })
    // 推送订阅在根构造之后立刻接上（B22 §一 1）：它把私聊「有人找你」的信标变成
    // 未读账 +1 与一次红点刷新。没接之前，服务端两路都发了、帧到了客户端被直接丢掉
    this.unsubscribePush = this.root.bindPush()
    this.lastActionAt = sys.now()
    tracker?.track(TRACK_EVENTS.startup, { clientVersion: CLIENT_VERSION })
    const started = await this.root.start(
      this.resolveDeviceId(), this.nickName, await this.resolveWxCode())
    if (started) {
      // 登录成功后问一次「这一屏弹不弹」（B19 S3-iv）。弹窗是加法：拉不到就这一屏不弹，
      // 所以这里不 await、也不接错误 —— 主流程不该被一个可选弹窗拖住
      void this.root.showGiftPopup()
    }
    // 回到前台：重校时 + 再问一次弹窗（挂后台期间错过的那次触发要补上）。
    // 这个回调只有小游戏运行时才有 —— 浏览器里没有 wx，静默跳过。
    // 根先取到局部变量：闭包里拿 this.root 会让类型收窄失效（它可能是 null）
    const foregroundRoot = this.root
    if (typeof wx !== 'undefined' && typeof wx.onShow === 'function' && foregroundRoot !== null) {
      wx.onShow(() => { void foregroundRoot.afterForeground() })
    }
    // 启动自检行：在微信开发者工具的 Console 里能一眼看出"到底跑起来没有"。
    // 小游戏没有可编程的自动化接口（miniprogram-automator 连上即断），
    // 所以这条日志就是 DevTools 内验证的入口 —— 它必须一行内给全判断依据：
    // 平台、登录结果、挂上的面板数、有没有拿到服务端会话票据。
    // 数的是 targets() 那一次装配里的**视图查找结果**，不是回调条数：一个面板会给 out 添两三个键
    // （city 与 cityCollect），按键数报"面板挂了几个"是一个会说谎的名字
    const missingPanels = this.panelViews.missing.join(',')
    if (missingPanels !== '') {
      // 缺一个视图 = 那个面板永远空白，而组件找不到时是静默返回 null 的：不在这里喊，
      // 就没有任何东西会知道（Console 之外还有一条 boot_check 能被读回来）
      console.warn(`[boot] 面板视图缺失：${missingPanels}`)
    }
    const state = gameStore.getState()
    console.log('[boot] ' + JSON.stringify({
      platform: isWxRuntime() ? 'wechat' : 'web',
      started,
      playerId: state.playerId,
      mountedPanels: this.panelViews.attempted - this.panelViews.missing.length,
      // 「找过几个」必须一起报：只有 mounted 与 missing 的话，
      // 一次都没跑过视图查找（装配整个被跳过）也是 mounted=0 + missing 为空，看起来全绿
      attemptedPanels: this.panelViews.attempted,
      missingPanels,
      hasAuthToken: this.net?.hasAuthToken() ?? false,
      clientVersion: CLIENT_VERSION,
      privacyApi: this.privacyPlan.apiAvailable,
      privacyAsked: this.privacyPlan.request,
      // 首屏耗时（B16 §一）。小游戏运行时里没有外部墙钟可读，这个自报数就是唯一的输入；
      // 但它是**下界** —— 从本包 JS 第一次被求值算起，不含包体下载与引擎初始化，
      // 那一段只能在真机上看。web-mobile 那边另有 verify-perf-runtime.mjs 的外部墙钟，两个数一起看
      bootMs: bootElapsedMs(),
    }))
    // 同一份事实再发一份到服务端：Console 里那行没人能读回来（IDE 不落文件），
    // 而"在开发者工具里跑通了"必须是一个可复核的结论而不是一句目击证词。
    tracker?.track(TRACK_EVENTS.bootCheck, {
      platform: isWxRuntime() ? 'wechat' : 'web',
      started: String(started),
      playerId: state.playerId ?? '',
      mountedPanels: String(this.panelViews.attempted - this.panelViews.missing.length),
      attemptedPanels: String(this.panelViews.attempted),
      missingPanels,
      hasAuthToken: String(this.net?.hasAuthToken() ?? false),
      clientVersion: CLIENT_VERSION,
      privacyApi: String(this.privacyPlan.apiAvailable),
      privacyAsked: String(this.privacyPlan.request),
      bootMs: String(bootElapsedMs()),
    })
    // 战报列表刻意不挤进首屏那一批：那边已经跑在 2.8 秒 / 3.0 秒的预算上。
    // 登录失败时没有会话身份，尤其 15013 已停在提示页，不能继续发战报请求。
    // 深链直达战报时，下方 nav.show 会触发同一读取，避免并发取两次。
    if (started && this.nav?.current() !== 'reports') {
      void this.root?.refresh('reports')
    }
    // 登录后把**当前那一格**再通知一次。PanelNav 的初始 show 跑在它自己的 onLoad 里，
    // 那时上面那句 onShow 还没赋值、会话也还没建出来 —— 于是深链 ?panel=mail 进来的人
    // 看到的邮箱永远只有一副骨架（症状由 tools/verify-devtools-panels.mjs 抓到）。
    // 触发路径仍然只有 onShow 这一条：同 key 的 show() 只发通知、不重排激活，
    // 所以这里不需要再写一份「是邮件就拉邮件」的分支（那会变成第二个家）。
    // 登录没成功时不补：那一次拉取只会变成一条 panel_load_failed 噪声。
    // 引导只在登录后拉一次：老号会拿到 applies=false，于是这一层整个不画（服务端判，客户端不猜）
    if (started) {
      void this.root?.refresh('guide')
    }
    if (started && this.nav !== null) {
      this.nav.show(this.nav.current())
    }
  }

  /**
   * 设置页里点了「联系客服」或「申请退款」。
   *
   * <p><b>两个入口同一条路</b>：B15 §3 要求退款通道必须留，而那条通道就是客服 ——
   * 单开一套退款表单等于自建一个没人看的工单系统，那是另一件事。
   *
   * <p><b>打不开时必须说清是哪种打不开</b>：没配（服务端下发 null ⇒ 上游已经给了说明）、
   * 当前平台没有这个接口（浏览器/编辑器里跑）—— 这两种都不是故障，但都得让玩家看见，
   * 否则他的体感是「点了没反应」，而那会被当成 bug 报上来。
   */
  private handleSettingsAction(action: SettingsAction): void {
    if (action.kind === 'toggle-audio') {
      const next = !isMuted()
      setMuted(next)
      // 立刻重画那一行：文案不跟着翻，玩家会以为自己点错了地方。
      // 这里**不**补一声提示音 —— 刚静音就响，等于告诉玩家开关没生效。
      this.panel(SettingsPanelView, 'settings')
        ?.render(this.appVersion, CLIENT_VERSION, this.privacyPlan, next)
      return
    }
    if (action.kind === 'open-notice') {
      // **安全刷新点**（收口清单 #2287 ⑤）：点「公告」那一行才去取一次 ⇒
      // 运营改完公告，玩家下次点开就看到新文案，**不用等发版**。
      // 内容没变且已经在公告页时，视图不重画；从设置页再次打开同版仍要切入。
      //
      // **为什么在 scene 层发起、而不是让 view 自己调 API**：本仓的客户端发送口一律走
      // AppRoot（`GameApi` 只在 AppRoot 里被调，见 `check-client-send-paths` 那道门）⇒
      // view 只负责画，网络与版本比对都在 AppRoot 一处 ⇒ 不会出现「两个地方各判一次版本」
      // 而分叉。
      //
      // 请求期间只改这一行的副标题；数据到手后才切模式，失败则恢复原字幕。
      const settings = this.panel(SettingsPanelView, 'settings')
      settings?.setNoticePending(true)
      const serial = ++this.noticeOpenSerial
      const request = this.root?.openNotice()
      if (request === undefined) { settings?.setNoticePending(false); return }
      void request.finally(() => {
        if (serial === this.noticeOpenSerial && !this.destroyed) settings?.setNoticePending(false)
      })
      return
    }
    if (action.kind === 'open-privacy-contract') {
      openPrivacyContract()
      return
    }
    if (action.kind === 'open-credits') {
      // V14：第三方素材署名是 CC BY 3.0 的授权条件，不是花絮 —— 入口在设置页一级（与客服入口同一条理由）
      this.creditsOverlay?.show()
      return
    }
    if (action.kind === 'message') {
      this.showHint(action.text)
      return
    }
    const wxApi = (globalThis as Record<string, unknown>).wx as
      { openCustomerServiceChat?: (options: Record<string, unknown>) => void } | undefined
    if (wxApi?.openCustomerServiceChat === undefined) {
      console.warn('[settings] 当前平台没有 openCustomerServiceChat（浏览器/编辑器预览）'
        + '，corpId=' + action.corpId)
      this.showHint('请在微信小游戏内打开客服')
      return
    }
    // 参数形状照微信文档：corpId + extInfo.url；失败回调里把原始信息打出来，
    // 而不是让按钮静默失效 —— 客服打不开是提审与客诉都会撞到的事
    wxApi.openCustomerServiceChat({
      corpId: action.corpId,
      extInfo: { url: action.url },
      fail: (error: unknown) => {
        console.warn('[settings] 打开客服失败', error)
        this.showHint('打开客服失败，请稍后再试')
      },
    })
  }

  /**
   * 屏幕下方的一句提示，几秒后自己消失。
   *
   * <p>不引第三方 Toast：这里的用途只有"把刚刚那次点击的结果说清楚"，
   * 而一个挂在画布上的 Label 就是它的全部实现。
   */
  /** 提示队列（B04 验收 8）。null = 还没拿到 init 下发的参数，此时直接显示而不是丢弃。 */
  private hintQueue: RewardToastQueue | null = null
  private hintSeq = 0
  /** 一条提示的停留时长。**版式常量**（一屏文字读完要多久），不是业务口径，所以不进配置表。 */
  private static readonly HINT_HOLD_MS = 3000

  /**
   * 注入飘字 / 提示队列的三个参数（B04 验收 8）。
   *
   * <p>由编排层在 /player/init 回来后递进来（见 AppRoot 的 hintTuning），
   * 与目标搜索面板"先注入半径上下界再 attach"是同一条形状：
   * **数值住在服务端的 global 表里，客户端只有类型**（B00 铁律），所以队列不能自己挑三个数。
   */
  applyHintTuning(toast: ToastTuning | null | undefined): void {
    if (toast === null || toast === undefined) {
      this.hintQueue = null
      return
    }
    this.hintQueue = new RewardToastQueue(
      { play: (item) => this.paintHint(item.text) },
      { gapMs: toast.gapMs, maxQueued: toast.maxQueued, stuckTimeoutMs: toast.stuckTimeoutMs },
    )
  }

  private showHint(text: string): void {
    // 有话要说就要有声音：这条是"结果提示"的唯一出口，音效挂在这里而不是挂在各视图的失败分支上
    playSfx('alert')
    const queue = this.hintQueue
    if (queue === null) {
      // 首屏之前（参数还没到）宁可叠一次也不丢提示 —— 丢提示等于把"点了没反应"留给玩家
      void this.paintHint(text)
      return
    }
    this.hintSeq += 1
    queue.enqueue([{ id: 'hint-' + this.hintSeq, text, kind: 'item' }])
  }

  /**
   * 画一条提示，停留时长结束后才 resolve。
   *
   * <p>这个 Promise 是队列串行的唯一依据：提前 resolve 会让下一条叠上来（正是验收 8 禁止的），
   * 永不 resolve 会冻结队列（由 stuckTimeoutMs 兜底，那已经是降级路径）。
   */
  private paintHint(text: string): Promise<void> {
    const canvas = this.node.parent ?? this.node
    const hint = new Node('SettingsHint')
    canvas.addChild(hint)
    hint.layer = canvas.layer
    const visible = view.getVisibleSize()
    // 排队的提示在实际出队时取内城 HUD 的净区，覆盖层和全屏 Card 共用画布中心。
    const city = this.nav?.current() === 'city' ? this.panel(CityPanelView, 'city') : null
    const bounds = city?.placeResultHint?.(text)
    const hintWidth = bounds ? bounds.right - bounds.left : visible.width - 80
    const hintHeight = bounds ? bounds.top - bounds.bottom : 36
    hint.addComponent(UITransform).setContentSize(new Size(hintWidth, hintHeight))
    if (bounds) hint.setPosition((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2, 0)
    else hint.setPosition(0, city ? 0 : -visible.height / 2 + 90, 0)
    const caption = new Node('Caption')
    hint.addChild(caption)
    caption.layer = hint.layer
    const captionBox = caption.addComponent(UITransform)
    const label = applySystemUiFont(caption.addComponent(Label))
    label.string = bounds?.caption ?? text
    label.fontSize = 16
    label.lineHeight = 22
    label.color = new Color(226, 214, 190, 255)
    label.overflow = Label.Overflow.SHRINK
    if (bounds) {
      const rows = Math.floor(hintHeight / 20)
      if (rows === 3) label.lineHeight = 20
      label.enableWrapText = hintHeight >= 2 * label.lineHeight
      const textHeight = label.enableWrapText ? rows * label.lineHeight : hintHeight
      captionBox.setContentSize(new Size(hintWidth - 16, textHeight))
    } else captionBox.setContentSize(new Size(hintWidth, hintHeight))
    hint.addComponent(Graphics)
    const background = hint.getComponent(Graphics)
    if (background !== null) {
      background.fillColor = new Color(24, 20, 18, 235)
      background.roundRect(-hintWidth / 2, -hintHeight / 2, hintWidth, hintHeight, 6)
      background.fill()
    }
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        hint.destroy()
        resolve()
      }, GameBootstrap.HINT_HOLD_MS)
    })
  }

  /**
   * 强制更新的提示页（B16 §5）。
   *
   * <p>做法是**把画布上其余节点全部停用**，而不是只盖一层：盖一层的话导航条还在下面接着触摸，
   * 玩家点得动、面板却全是空的 —— 那比直接拦住更像"游戏坏了"。停用之后这一页就是全部，
   * 与协议里那句「必须停在提示页，不得进入游戏」是同一个意思。
   */
  private showUpdateNotice(gate: UpdateGateDecision): void {
    const canvas = this.node.parent ?? this.node
    for (const sibling of Array.from(canvas.children)) {
      sibling.active = false
    }
    const visible = view.getVisibleSize()
    const size = new Size(visible.width, visible.height)

    const layer = new Node('UpdateNotice')
    canvas.addChild(layer)
    layer.layer = canvas.layer
    layer.addComponent(UITransform).setContentSize(size)

    const bg = new Node('Bg')
    layer.addChild(bg)
    bg.layer = layer.layer
    bg.addComponent(UITransform).setContentSize(size)
    const graphics = bg.addComponent(Graphics)
    graphics.fillColor = new Color(18, 16, 14, 255)
    graphics.rect(-size.width / 2, -size.height / 2, size.width, size.height)
    graphics.fill()

    const title = new Node('Title')
    layer.addChild(title)
    title.layer = layer.layer
    title.setPosition(0, size.height * 0.18, 0)
    title.addComponent(UITransform).setContentSize(new Size(size.width - 80, 34))
    const titleLabel = applySystemUiFont(title.addComponent(Label))
    titleLabel.string = '需要更新'
    titleLabel.fontSize = 26
    titleLabel.lineHeight = 32
    titleLabel.color = new Color(224, 190, 120, 255)

    const body = new Node('Body')
    layer.addChild(body)
    body.layer = layer.layer
    body.setPosition(0, 0, 0)
    body.addComponent(UITransform).setContentSize(new Size(size.width - 140, 160))
    const bodyLabel = applySystemUiFont(body.addComponent(Label))
    // 版本号必须一起显示：只说「请更新」的话，玩家分不清是自己版本旧还是服务器炸了
    bodyLabel.string = `${gate.notice ?? ''}\n\n当前版本 ${CLIENT_VERSION} ｜ 最新版本 ${gate.latest}`
    bodyLabel.fontSize = 16
    bodyLabel.lineHeight = 24
    bodyLabel.color = new Color(220, 214, 200, 255)
    bodyLabel.overflow = Label.Overflow.RESIZE_HEIGHT
    bodyLabel.horizontalAlign = Label.HorizontalAlign.CENTER
  }

  /**
   * 登录被 15013 拦下时停在可读的提示页。服务端把“下次可玩”写进公开 msg，
   * 这里原样画出来；不能从已剥离的 detail 或客户端时钟推算另一个时刻。
   */
  private showMinorCurfewNotice(message: string): void {
    this.showBlockingNotice('MinorCurfewNotice', '游玩时段提示', message)
  }

  /** 授权未完成时停在登录前；用户重新进入后由微信再次给出授权状态。 */
  private showPrivacyNotice(reason: 'denied' | 'unavailable' | null): void {
    const message = reason === 'denied'
      ? '你尚未同意微信提供的隐私保护指引。请重新进入游戏后完成授权。'
      : '暂时无法读取微信隐私授权状态。请稍后重新进入游戏。'
    this.showBlockingNotice('PrivacyNotice', '隐私授权未完成', message)
  }

  /** 两种登录前拦截共用不透明遮罩，避免画面下方的导航仍接收触摸。 */
  private showBlockingNotice(name: string, heading: string, message: string): void {
    const canvas = this.node.parent ?? this.node
    // Game 节点承载场景 Camera。停用它会让引擎不再绘制新的一帧，屏幕反而留着
    // 登录前那张旧画面；整屏不透明遮罩盖住它，并由最上层节点吞掉触摸。
    const visible = view.getVisibleSize()
    const size = new Size(visible.width, visible.height)
    const layer = new Node(name)
    canvas.addChild(layer)
    layer.layer = canvas.layer
    layer.addComponent(UITransform).setContentSize(size)
    layer.on('touch-start', () => {}, this)

    const bg = new Node('Bg')
    layer.addChild(bg)
    bg.layer = layer.layer
    bg.addComponent(UITransform).setContentSize(size)
    bg.on('touch-start', () => {}, this)
    const graphics = bg.addComponent(Graphics)
    graphics.fillColor = new Color(18, 16, 14, 255)
    graphics.rect(-size.width / 2, -size.height / 2, size.width, size.height)
    graphics.fill()

    const title = new Node('Title')
    layer.addChild(title)
    title.layer = layer.layer
    title.setPosition(0, size.height * 0.18, 0)
    title.addComponent(UITransform).setContentSize(new Size(size.width - 80, 42))
    const titleLabel = applySystemUiFont(title.addComponent(Label))
    titleLabel.string = heading
    titleLabel.fontSize = 26
    titleLabel.lineHeight = 34
    titleLabel.color = new Color(224, 190, 120, 255)
    titleLabel.horizontalAlign = Label.HorizontalAlign.CENTER

    const body = new Node('Body')
    layer.addChild(body)
    body.layer = layer.layer
    body.addComponent(UITransform).setContentSize(new Size(size.width - 100, 160))
    const bodyLabel = applySystemUiFont(body.addComponent(Label))
    bodyLabel.string = message
    bodyLabel.fontSize = 18
    bodyLabel.lineHeight = 30
    bodyLabel.color = new Color(220, 214, 200, 255)
    bodyLabel.overflow = Label.Overflow.RESIZE_HEIGHT
    bodyLabel.horizontalAlign = Label.HorizontalAlign.CENTER
  }

  /**
   * 建顶部那行弱网提示。
   *
   * <p>位置在顶部而不是底部：底部横条被导航条占着，而一次弱网往往发生在玩家刚点完某个
   * 底部按钮之后 —— 提示压在按钮上会挡住他下一个动作。
   */
  private createNetworkNoticeRow(): void {
    const canvas = this.node.parent ?? this.node
    const visible = view.getVisibleSize()
    const width = visible.width
    const height = 30

    const row = new Node('NetworkNotice')
    canvas.addChild(row)
    row.layer = canvas.layer
    row.addComponent(UITransform).setContentSize(new Size(width, height))
    // 不用调层级：场景里的面板节点在 boot 之前就已经是 Canvas 的子节点，
    // 运行期 addChild 落在最后 = 画在它们上面（2D UI 的兄弟序就是绘制序）
    row.setPosition(0, visible.height / 2 - height, 0)

    const bg = new Node('Bg')
    row.addChild(bg)
    bg.layer = row.layer
    bg.addComponent(UITransform).setContentSize(new Size(width, height))
    const graphics = bg.addComponent(Graphics)
    graphics.fillColor = new Color(18, 16, 14, 200)
    graphics.rect(-width / 2, -height / 2, width, height)
    graphics.fill()

    const text = new Node('Text')
    row.addChild(text)
    text.layer = row.layer
    text.addComponent(UITransform).setContentSize(new Size(width - 24, height))
    const label = applySystemUiFont(text.addComponent(Label))
    label.fontSize = 15
    label.lineHeight = 20
    label.color = new Color(232, 176, 96, 255)
    label.horizontalAlign = Label.HorizontalAlign.CENTER
    this.netNoticeLabel = label
    this.netNoticeRow = row
    // 没有内容时不该占一条屏幕高度：初始就停用，等有话可说再打开
    row.active = false
  }

  /** 传输层的弱网事件 → 那一行的文字。判定全在 {@code NetworkNotice}，这里只做渲染。 */
  private renderNetworkNotice(signal: NetworkSignal): void {
    this.netNotice?.observe(signal)
    const text = this.netNotice?.current ?? null
    const label = this.netNoticeLabel
    if (label === null) {
      return
    }
    label.string = text ?? ''
    if (this.netNoticeRow !== null) {
      this.netNoticeRow.active = text !== null
    }
    if (signal.kind !== 'recovered') {
      // Console 那一行是给开发者工具/真机排查用的：路径与第几次重投都在那里，
      // 而屏幕上刻意不给路径（玩家不需要知道是 /stage/list 还是 /bag/list 没通）
      console.warn(`[net] ${signal.kind} ${'path' in signal ? signal.path : ''} `
        + `${'attempt' in signal ? signal.attempt : ''}${'attempts' in signal ? signal.attempts : ''}`)
    }
  }

  /**
   * 取 `TrackPolicy` 并建埋点客户端。
   *
   * <p>拿不到就返回 null 并说一声：埋点不是玩法功能，一次版本查询失败不该把玩家挡在游戏外；
   * 但也绝不静默 —— 静默的表现是"漏斗少了最前一环"，而没人会怀疑到上报上。
   */
  private async buildTracker(api: GameApi, outcome: NetOutcome<AppVersionResp>) {
    if (outcome.kind !== 'ok') {
      console.warn(`[track] 没拿到 TrackPolicy，本次会话不上报埋点：${outcome.kind === 'biz'
        ? outcome.msg : outcome.message}`)
      return null
    }
    const rules = {
      maxBatchSize: outcome.data.trackPolicy.maxBatchSize,
      flushIntervalMs: outcome.data.trackPolicy.flushSeconds * 1000,
      maxUnsentBatches: TRACK_MAX_UNSENT_BATCHES,
    }
    return new TrackClient(rules, new ApiTrackTransport(api, CLIENT_VERSION), () => sys.now())
  }

  /**
   * 把礼包弹窗的节点挂上（B19 S3-iv 那一屏的宿主）。
   *
   * <p><b>为什么在代码里建</b>：本项目的场景文件里没有任何面板节点 —— 十五个面板全是
   * `PanelNav` 按清单建出来的，而礼包弹窗不在导航条上（它是模态弹窗，不该占一格），
   * 于是它成了唯一一个"只有视图类、没有宿主节点"的面板。`GiftPopupView` 的头注释写着
   * 「必须在编辑器里补 `giftPopup` 节点」，在这个工程里那句话的执行方式就是这里 ——
   * 缺了它的症状不是崩溃而是**那一屏永远不出现**（`/gift/popup` 的答案没有地方画），
   * 而启动自检行会如实报 `missing="giftPopup"`（探针把它当判据之后才有人看这一行）。
   *
   * <p>建出来先 `active = false`：显不显示由 `attach` 按服务端的答案决定，
   * 节点在登录成功之前就在场景里（与离线汇总那一层同一条纪律：别等要弹的时候才建）。
   */
  private mountGiftPopup(): void {
    if (this.node.getChildByName('giftPopup') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('giftPopup')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(GiftPopupView)
    node.active = false
  }

  /**
   * 研究页（V03-a-S1）。**不占导航第 17 项**：它是内城左下角那颗常驻「学院 · 研究」点出来的二级页，
   * 与礼包弹窗同一做法 —— 挂在这一层、初始不激活，找得到就接、找不到就少一份。
   *
   * <p>原注释写的是"从内城「学院」点出来"，量过之后按实际改了：详情按钮条只有 536 宽，
   * 学院升级中那一行已经要放两颗加速键，第三颗放不下（#330）。研究页本身是全局一页一队列，
   * 常驻一颗比"挂在某个建筑上"更对得上玩家要做的事。
   */
  private mountTechPanel(): void {
    if (this.node.getChildByName('techPanel') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('techPanel')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(TechPanelView)
    node.active = false
  }

  /**
   * 升级喂道具的弹层（V03-d）。挂在这一层的二级弹层（不占导航项）。
   */
  private mountExpPickOverlay(): void {
    if (this.node.getChildByName('expPick') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('expPick')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(ExpPickOverlay)
    node.active = false
  }

  /**
   * 觉醒选石头的弹层（V03-d 第二条）。与升级弹层同样挂在这一层的二级弹层，不占导航项。
   */
  private mountAwakenPickOverlay(): void {
    if (this.node.getChildByName('awakenPick') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('awakenPick')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(AwakenPickOverlay)
    node.active = false
  }

  /**
   * 技能选书的弹层（V03-d 最后一条）。与觉醒弹层同样挂在二级弹层，不占导航项。
   */
  private mountSkillPickOverlay(): void {
    if (this.node.getChildByName('skillPick') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('skillPick')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(SkillPickOverlay)
    node.active = false
  }

  /**
   * 碎片合成弹层（V03-d 第六条线）。与觉醒/技能弹层同样挂在二级弹层，不占导航项 ——
   * 但它**不依附于任何一行武将**（合的是还没拥有的那个），所以入口在武将页页眉。
   */
  private mountComposePickOverlay(): void {
    if (this.node.getChildByName('composePick') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('composePick')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(ComposePickOverlay)
    node.active = false
  }

  /**
   * 装备实例页（V03-b-S1）。与研究页同一做法：从**武将页**点出来的二级页，不占导航项。
   */
  private mountEquipPanel(): void {
    if (this.node.getChildByName('equipPanel') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('equipPanel')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(EquipPanelView)
    node.active = false
  }

  /**
   * 编队编辑弹层（B06 §4）。与合成弹层同样挂在二级弹层，不占导航项 ——
   * 入口在武将页的**编队那一页签**（点某一套编队的行）。
   */
  private mountLineupEditOverlay(): void {
    if (this.node.getChildByName('lineupEdit') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('lineupEdit')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(LineupEditOverlay)
    node.active = false
  }

  /** 创建小队/联盟那一屏（B26 S2）：挂成浮层，入口是社交面板里「未加入」那行的按钮。 */
  private mountSocialCreateOverlay(): void {
    if (this.node.getChildByName('socialCreate') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('socialCreate')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(SocialCreateOverlay)
    node.active = false
  }

  /**
   * 合规公示那一屏（B06 §6「原文呈现」）。挂成浮层而不是导航项：它是招募页的一个链接，
   * 而这一屏此前从未被挂载过 —— 它的组装函数原先吃配置行，客户端只有类型没有数据。
   */
  private mountGachaDisclosure(): void {
    if (this.node.getChildByName('gachaDisclosure') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('gachaDisclosure')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(GachaDisclosureView)
    node.active = false
  }

  /**
   * 抽取记录覆盖层（B15 §三 合规三件套的第三件：最近 N 次可查）。
   * 与概率公示同一种承载方式 —— 都是招募面板打开的一屏，自己建节点、建出来先 `active = false`。
   */
  private mountGachaHistory(): void {
    if (this.node.getChildByName('gachaHistory') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('gachaHistory')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(GachaHistoryView)
    node.active = false
  }

  /**
   * 国家面板覆盖层（V13-S1 · B13）。与抽取记录同一种承载方式：自己建节点、建出来先 `active = false`。
   *
   * <p>**入口在联盟页那一行**，因为入籍的最小单位是联盟（个人不能单独入籍）。
   */
  private mountNationPanel(): void {
    if (this.node.getChildByName('nation') !== null) {
      return
    }
    const size = view.getVisibleSize()
    const node = new Node('nation')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(size.width, size.height))
    node.addComponent(NationPanelView)
    node.active = false
  }

  /** 本节点上挂了哪些面板，就接哪些。没挂的面板不会被假装接上（根只会少发那份请求的落地）。 */
  private targets(): PanelTargets {
    this.mountGiftPopup()
    this.mountTechPanel()
    this.mountEquipPanel()
    this.mountExpPickOverlay()
    this.mountAwakenPickOverlay()
    this.mountSkillPickOverlay()
    this.mountComposePickOverlay()
    this.mountLineupEditOverlay()
    this.mountSocialCreateOverlay()
    this.mountGachaDisclosure()
    this.mountGachaHistory()
    this.mountNationPanel()
    const city = this.panel(CityPanelView, 'city')
    const army = this.panel(ArmyPanelView, 'army')
    const hero = this.panel(HeroPanelView, 'hero')
    const bag = this.panel(BagPanelView, 'bag')
    const stage = this.panel(StagePanelView, 'stage')
    const social = this.panel(SocialPanelView, 'social')
    const power = this.panel(PowerPanelView, 'power')
    const search = this.panel(TargetSearchView, 'targets')
    const quest = this.panel(QuestPanelView, 'quest')
    const mail = this.panel(MailPanelView, 'mail')
    const reports = this.panel(BattleReportPanelView, 'reports')
    const world = this.panel(WorldMap, 'world')
    const settings = this.panel(SettingsPanelView, 'settings')
    const shop = this.panel(ShopPanelView, 'shop')
    const avatarFrames = this.panel(AvatarFramePanelView, 'avatarFrames')
    const battlePass = this.panel(BattlePassPanelView, 'battlePass')
    const levelReward = this.panel(LevelRewardPanelView, 'levelReward')
    const giftPopup = this.panel(GiftPopupView, 'giftPopup')
    const tech = this.panel(TechPanelView, 'techPanel')
    const equip = this.panel(EquipPanelView, 'equipPanel')
    const expPick = this.panel(ExpPickOverlay, 'expPick')
    const awakenPick = this.panel(AwakenPickOverlay, 'awakenPick')
    const skillPick = this.panel(SkillPickOverlay, 'skillPick')
    const composePick = this.panel(ComposePickOverlay, 'composePick')
    const recruit = this.panel(RecruitPanelView, 'gacha')
    const lineupEdit = this.panel(LineupEditOverlay, 'lineupEdit')
    const socialCreate = this.panel(SocialCreateOverlay, 'socialCreate')
    const gachaDisclosure = this.panel(GachaDisclosureView, 'gachaDisclosure')
    const gachaHistory = this.panel(GachaHistoryView, 'gachaHistory')
    const nation = this.panel(NationPanelView, 'nation')
    // 体力详情弹层：**自己建节点**（与 OfflineReportOverlay 同一种写法，不是编辑器里的 panel）——
    // `/stamina` 与 `/stamina/buy` 此前一处调用都没有，玩家看得见体力条却点不开也买不了。
    const staminaDetail = new StaminaDetailOverlay(this.node)
    // 这一次装配的账：boot 自检行的 mountedPanels/missingPanels 从这里来。
    // 刻意在这里记而不是在别处再数一遍回调键名 —— 视图找没找到只在这儿知道
    const views = {
      city, army, hero, bag, stage, reports, social, power, search, quest, mail, world, settings,
      shop, avatarFrames, battlePass, levelReward, giftPopup,
    }
    this.panelViews = {
      attempted: Object.keys(views).length,
      missing: Object.entries(views).filter(([, view]) => view === null).map(([key]) => key),
    }
    const out: PanelTargets = {
      // console.warn 保留（那是开发者通路），同时把话送到**该面板已有的那条文案带**上 ——
      // #356 实测：玩家按「挑战」被挡下时屏幕上一个字都不改，而 `AppRoot.say` 上方的注释
      // 自己就写着"只有开发者看得见"。
      // 背包复用已有说明行，失败状态独立保存，列表刷新与翻页不会抹掉原因。
      // 其他面板仍须逐块核对提示状态与 attach 的投递顺序（#354）。
      error: (panel, message) => {
        console.warn(`[${panel}] ${message}`)
        if (panel === 'stage') {
          stage?.showBlocked(message)
        } else if (panel === 'city') {
          city?.showBlocked(message)
        } else if (panel === 'bag') {
          bag?.showBlocked(message)
        }
      },
      loginBlocked: message => this.showMinorCurfewNotice(message),
    }
    out.staminaDetail = (view, receipt) => {
      // 到账提示放在弹层正文里。买完已主动关闭时，回包不能把弹层再打开。
      if (receipt && !staminaDetail.visible) return
      staminaDetail.render(receipt ? { ...view, noteText: [receipt, view.noteText].filter(Boolean).join('\n') } : view)
    }
    staminaDetail.onBuy = () => { void this.root?.buyStamina('city') }
    if (giftPopup !== null) {
      giftPopup.onVisibilityChanged = visible => {
        if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('giftPopup', visible)
      }
      out.giftPopup = resp => giftPopup.attach(resp)
      // 体力详情：弹层自己建节点，目标只负责把那一帧画上去
      out.payResult = view => giftPopup.renderResult(view)
      giftPopup.onBuy = productId => { void this.root?.buyGift(productId) }
      giftPopup.onClose = () => giftPopup.hide()
      giftPopup.onSupport = () => {
        giftPopup.hide()
        const support = buildSettingsView(this.appVersion, CLIENT_VERSION,
          this.privacyPlan, isMuted()).rows.find(row => row.key === 'support')
        if (support !== undefined) this.handleSettingsAction(support.action)
      }
    }
    if (tech !== null) {
      // 打开由编排层发起（`AppRoot.openTech`，入口在内城「学院」）；这里只把"画"接上
      out.tech = (view, reveal) => { if (!this.destroyed) tech.render(view, reveal) }
      out.techReset = () => { if (!this.destroyed) tech.resetSession() }
      tech.onResearch = techId => { if (!this.destroyed) void this.root?.researchTech(techId) }
      tech.onCancelResearch = () => { if (!this.destroyed) void this.root?.cancelResearch() }
      tech.onSpeedUpResearch = () => { if (!this.destroyed) this.root?.requestResearchSpeedUp() }
      tech.onClose = () => { if (!this.destroyed) this.root?.closeTech() }
      out.techCancelled = resp => { if (!this.destroyed) tech.attachTechCancelled(resp) }
      out.techSpeededUp = resp => { if (!this.destroyed) tech.attachTechSpeedUp(resp) }
      out.researchSpeedupChoice = (options, onPick) => {
        if (!this.destroyed) tech.showSpeedupPicker(options, onPick)
      }
    }
    if (equip !== null) {
      // 打开由编排层发起（`AppRoot.openEquip`，入口在武将页）；这里只把"画"接上
      out.equip = view => equip.render(view)
      out.equipReset = () => { if (!this.destroyed) equip.hide() }
      // 行内动作（V03-d 第一批）：表现层只喊一声，请求由编排层发
      equip.onRowAction = (uid, slot, takeOff) => {
        void (takeOff ? this.root?.equipTakeOff(slot) : this.root?.equipWear(uid, slot))
      }
      // 强化（V11）：一次一级，请求与重拉都在编排层
      equip.onForge = uid => { void this.root?.forgeEquip(uid) }
    }
    out.bagReset = () => {
      if (this.destroyed) return
      bag?.resetSession()
      this.treatSpeedupPicker?.hide()
      expPick?.hide()
      awakenPick?.hide()
      skillPick?.hide()
      composePick?.hide()
    }
    if (expPick !== null) {
      // 升级弹层（V03-d）：视图只喊一声，加减与确认都由编排层处理
      out.expPick = (view, heroName) => expPick.render(view, heroName)
      expPick.onBump = (itemId, delta) => this.root?.bumpExpPick(itemId, delta)
      expPick.onConfirm = () => { void this.root?.confirmExpPick() }
      expPick.onCancel = () => this.root?.cancelExpPick()
    }
    if (awakenPick !== null) {
      // 觉醒弹层（V03-d）：单选一块石，选中与确认都由编排层处理，视图只喊一声
      out.awakenPick = (view, heroName) => awakenPick.render(view, heroName)
      awakenPick.onPick = itemId => this.root?.pickAwakenItem(itemId)
      awakenPick.onConfirm = () => { void this.root?.confirmAwakenPick() }
      awakenPick.onCancel = () => this.root?.cancelAwakenPick()
    }
    if (skillPick !== null) {
      // 技能弹层（V03-d 最后一条）：选一本书，升哪一路是那本书的 effectTarget 决定的
      out.skillPick = (view, heroName) => skillPick.render(view, heroName)
      skillPick.onPick = itemId => this.root?.pickSkillItem(itemId)
      skillPick.onConfirm = () => { void this.root?.confirmSkillPick() }
      skillPick.onCancel = () => this.root?.cancelSkillPick()
    }
    if (composePick !== null) {
      // 打开由编排层发起（`AppRoot.openComposePick`，入口在武将页页眉）；这里只把"画"与"喊一声"接上
      out.composePick = (viewData, purse) => composePick.render(viewData, purse)
      composePick.onPick = heroId => this.root?.pickComposeHero(heroId)
      composePick.onConfirm = () => { void this.root?.confirmComposePick() }
      composePick.onCancel = () => this.root?.cancelComposePick()
    }
    if (lineupEdit !== null) {
      // 打开由编排层发起（`AppRoot.openLineupEdit`，入口在武将页的编队页签）；这里只把"画"与四声"喊"接上
      out.lineupEdit = viewData => lineupEdit.render(viewData)
      lineupEdit.onPickSlot = slot => this.root?.pickLineupSlot(slot)
      lineupEdit.onChoose = heroId => this.root?.chooseLineupHero(heroId)
      lineupEdit.onClear = () => this.root?.clearLineupSlot()
      lineupEdit.onSave = () => { void this.root?.saveLineup() }
      lineupEdit.onCancel = () => this.root?.cancelLineupEdit()
    }
    if (recruit !== null) {
      // 打开由导航那一格驱动（`nav.onShow` 里调 `AppRoot.openGacha`）；这里只把"画"与三声"喊"接上
      out.gacha = viewData => recruit.attach(viewData)
      out.gachaReset = () => {
        if (!this.destroyed) recruit.resetSession()
      }
      recruit.onPickPool = poolId => this.root?.selectGachaPool(poolId)
      recruit.onDraw = count => { void this.root?.drawGacha(count) }
      recruit.onProbability = () => { void this.root?.openGachaProbability() }
      recruit.onHistory = () => { void this.root?.openGachaHistory() }
    }
    if (gachaDisclosure !== null) {
      out.gachaDisclosure = disclosure => {
        gachaDisclosure.node.active = true
        gachaDisclosure.attach(disclosure)
      }
      out.gachaDisclosureClosed = () => {
        if (!this.destroyed) gachaDisclosure.resetSession()
      }
      gachaDisclosure.onClose = () => this.root?.closeGachaProbability()
    }
    if (gachaHistory !== null) {
      // 翻页只切换已收到的记录。关闭必须通知编排层，使途中的读取一起失效。
      out.gachaHistory = history => {
        gachaHistory.node.active = true
        gachaHistory.attach(history)
      }
      out.gachaHistoryClosed = () => {
        if (!this.destroyed) gachaHistory.node.active = false
      }
      gachaHistory.onClose = () => this.root?.closeGachaHistory()
      gachaHistory.onPrev = () => { void this.root?.turnGachaHistoryPage(-1) }
      gachaHistory.onNext = () => { void this.root?.turnGachaHistoryPage(1) }
    }
    if (nation !== null) {
      // 打开由编排层发起（`AppRoot.openNation`，入口在联盟页那一行「国家」）。
      // 画与动作接上：建国 / 迁都 / 入籍 / 退国 / 解散 / 支出 / 要收款人名单
      out.nation = view => {
        nation.node.active = true
        nation.attach(view)
      }
      out.nationPayees = payees => nation.attachPayees(payees)
      nation.onClose = () => { nation.node.active = false }
      nation.onFound = (name, capitalX, capitalY) => { void this.root?.foundNation(name, capitalX, capitalY) }
      nation.onMigrateCapital = (x, y) => this.root?.migrateNationCapital(x, y) ?? Promise.resolve()
      nation.onJoin = nationId => { void this.root?.joinNation(nationId) }
      nation.onLeave = () => { void this.root?.leaveNation() }
      nation.onDisband = () => { void this.root?.disbandNation() }
      nation.onSpend = draft => { void this.root?.spendTreasury(draft) }
      nation.onRequestPayees = () => this.root?.requestNationPayees()
      // S2 的四页签与三颗动作：切页签会发读（切到科技才拉 `/nation/tech`），
      // 三颗动作各是一次真实写入，由编排层发那一枪
      nation.onSelectTab = tab => { void this.root?.selectNationTab(tab) }
      nation.onResearchTech = techId => { void this.root?.researchNationTech(techId) }
      nation.onSetRelation = (targetNationId, relation) => {
        void this.root?.setNationRelation(targetNationId, relation as DiplomacyRelation)
      }
      nation.onAppoint = (playerId, office) => {
        void this.root?.appointNationOffice(playerId, office as NationOffice)
      }
      nation.onDeclareWar = targetNationId => {
        void this.root?.declareNationWar(targetNationId)
      }
      nation.onClaimWarGoal = () => {
        void this.root?.claimWarGoal()
      }
      // 国策（B13 §4）。**这两个回调漏绑过一次**：探针点「提案」返回 ok 而屏上纹丝不动，
      // 原因就是它们没接 —— 面板画得出来、按钮点得动、请求一个都没发。
      // 那正是「有方法、玩家点不到」那一族（客户端发送口缺口清单）的形状。
      nation.onProposePolicy = policyId => { void this.root?.proposeNationPolicy(policyId) }
      nation.onVotePolicy = (proposalId, support) => {
        void this.root?.voteNationPolicy(proposalId, support)
      }
    }
    if (settings !== null) {
      settings.onSupport = (row) => this.handleSettingsAction(row.action)
      // 请求返回后才切公告模式：点击时数据未到，先切会闪出空面板。
      // 每次点击都交付打开意图；从公告返回设置后，同一内容 hash 也要重新打开。
      // 已在公告页且版本未变时由视图跳过重绘；离开设置页的迟到响应不得改界面。
      out.noticeList = (noticeView, changed) => {
        if (!this.destroyed && this.nav?.current() === 'settings') settings.attachNotices(noticeView, changed)
      }
      // 数据在 GameBootstrap 手里（版本响应是它拉的），所以这里直接推一次；
      // 面板没有 pending 通道可走 —— 那套是给 AppRoot 预拉的面板用的
      settings.render(this.appVersion, CLIENT_VERSION, this.privacyPlan, isMuted())
    }
    if (city !== null) {
      out.city = (resp, offsetMs) => city.attach(resp, offsetMs)
      out.cityCollect = resp => city.attachCollect(resp)
      out.cityHarvestLearning = resp => city.attachHarvestLearning(resp)
      city.onOpenHarvestQuest = () => this.nav?.show('quest')
      city.onResourceTutorialVisibility = visible => {
        if (!this.destroyed && this.guide?.isValid) {
          // 城市弹窗自带全屏遮罩，GuideMask 也须让出触摸；独立键保留其他弹层的抑制。
          this.guide.setBubbleSuppressed('city', visible)
          this.guide.setOverlaySuppressed('cityModal', visible)
        }
      }
      city.onUpgrade = (configId: string, gridX?: number, gridY?: number) => {
        void this.root?.upgradeBuilding(configId, gridX ?? null, gridY ?? null)
      }
      city.onSpeedUp = (buildingId, source) => { void this.root?.speedUpBuilding(buildingId, source) }
      city.onCollect = buildingId => { void this.root?.collect(buildingId) }
      // 点资源条上的「体力」那一行 → 体力详情（B09 §5）
      city.onStamina = () => { void this.root?.openStaminaDetail() }
      // 暂停/恢复（B03 §2）：动作本身在服务端，这里只把回调送到 AppRoot
      city.onPause = buildingId => { void this.root?.pauseBuilding(buildingId) }
      city.onResume = buildingId => { void this.root?.resumeBuilding(buildingId) }
      // 取消建造走 origin 的口径（回执要念给玩家听）
      city.onCancelBuild = buildingId => { void this.root?.cancelBuild(buildingId) }
      out.cityCancelled = resp => city.attachCancel(resp)
      // 内城左下角那颗「学院 · 研究」：研究页的玩家入口
      city.onOpenTech = () => { void this.root?.openTech() }
    }
    if (army !== null) {
      out.army = (resp, offsetMs, trainMemory) => army.attach(resp, offsetMs, trainMemory)
      army.onTrain = (unitId, count) => { void this.root?.train(unitId, count) }
      // 训练队列的两个动作（收口清单"客户端发送口缺口"·军队四格的头两个）：
      // 服务端与协议早就有 `/army/cancel`、`/army/speedUp`，缺的只是这两条回调
      army.onSpeedUpTrain = unitId => { void this.root?.speedUpTraining(unitId) }
      army.onCancelTrain = unitId => { void this.root?.cancelTraining(unitId) }
      army.onTreat = () => { void this.root?.treatWounded() }
      army.onCollectTreated = () => { void this.root?.collectTreated() }
      // 「加速治疗」（V12）：军队四格最后一格 —— 点下去先弹"用哪一张训练令"，选择器复用已有的 ChoiceOverlay
      army.onTreatSpeedUp = () => this.root?.requestTreatSpeedUp()
      army.onToggleAutoTrain = () => { void this.root?.toggleAutoTrain() }
      army.onRequestAutoRefill = () => this.root?.requestAutoRefill()
      army.onOpenCity = () => this.nav?.show('city')
      // 行上「队列」→ 编排层判有没有可取消的那一口，菜单再由本层画（B26 S15）
      army.onQueue = unitId => this.root?.openArmyQueue(unitId)
      out.armyQueueChoice = (options, onPick) => {
        // 抬层已由 `ChoiceOverlay.show()` 自己负责（八个使用者同一条时序，不在这里各喊一次）
        this.armyQueue?.show(options, onPick)
      }
      // 加速治疗用哪一张训练令（V12）：选项由编排层按 `effectKind` 筛好，这里只画与回抛
      out.treatSpeedupChoice = (options, onPick) => {
        const picker = this.treatSpeedupPicker
        if (picker === null) {
          return
        }
        // `ChoiceOverlay` 回抛的是**选项 id**（它不认识业务对象）：与科技页那份选择器同一条做法 ——
        // 在这里把 id 映射回整份 choice，业务层就不会拿到一个需要字符串反解的东西
        const byId = new Map(options.map((option) => [option.id, option]))
        picker.show(options, (id) => {
          const choice = byId.get(id)
          if (choice !== undefined) {
            onPick(choice)
          }
        })
      }
    }
    if (hero !== null) {
      out.hero = resp => hero.attach(resp)
      hero.onHeroAction = (heroId, action) => {
        if (action === 'armory') {
          // V03-b-S1 的入口：带着这个武将进装备库 —— 行上才会出「装备/卸下」（V03-d 第一批）
          void this.root?.openEquip(heroId)
          return
        }
        if (action === 'starUp') {
          // 升星是六条养成里两条"不需要先选道具"的动作之一，可以直连
          void this.root?.heroStarUp(heroId)
          return
        }
        if (action === 'levelUp') {
          // 升级要先选喂哪些经验道具（V03-d，口径＝逐件选数量）：弹层由编排层出数据
          void this.root?.openExpPick(heroId)
          return
        }
        if (action === 'awaken') {
          // 觉醒要先选哪块石（V03-d 第二条）：两块石同一时刻只有一块点亮，判据在纯逻辑里
          void this.root?.openAwakenPick(heroId)
          return
        }
        if (action === 'skillUp') {
          // 技能要先选哪本书（V03-d 最后一条）：升哪一路由那本书的 effectTarget 决定
          void this.root?.openSkillPick(heroId)
          return
        }
        // 卸下要选下掉哪一件实例 —— 那一条走装备库那一页（行上直接给「卸下」）。
        // 这里兜的是"动作有名字但没接上"，如实说明，不做"点了没反应"的静默失败。
        console.warn(`[hero] "${action}" 需要先选道具/技能槽（选择弹层还没做），暂时不可用`)
      }
      // 页眉那颗「碎片合成」：合的是还没拥有的武将，所以它不带 heroId（见 HeroPanelView.onCompose）
      hero.onCompose = () => { void this.root?.openComposePick() }
      // 编队页签里点某一套编队的行：这一条此前**从来没接过** ⇒ 玩家点编队行什么都不发生，
      // 而 `heroSetLineup` 是"有契约、有端点、有方法，生产零调用点"的那一族（台账 #287）
      hero.onLineupEdit = presetIndex => { void this.root?.openLineupEdit(presetIndex) }
    }
    if (bag !== null) {
      out.bag = resp => bag.attachBag(resp)
      out.resources = resp => bag.attachResources(resp)
      bag.onUseItem = (itemId, needsTarget) => {
        bag.clearBlocked()
        void this.root?.useItem(itemId, needsTarget)
      }
      bag.onOpenBatch = (itemId, count) => {
        bag.clearBlocked()
        void this.root?.openChestBatch(itemId, count)
      }
      out.speedupTargetChoice = (options, onPick) => bag.showTargetPicker(options, onPick)
      out.chestOpenChoice = (options, onPick) => bag.showChestOpenPicker(options, onPick)
      out.chestOpened = resp => bag.showChestReceipt(resp)
    }
    if (stage !== null) {
      out.stage = resp => stage.attach(resp)
      stage.onChallenge = stageId => { this.root?.challenge(stageId) }
      stage.onSweep = (stageId, count) => { void this.root?.sweep(stageId, count) }
      out.stamina = (resp, gold) => stage.attachStamina(resp, gold)
      out.staminaBought = resp => stage.attachStaminaBuy(resp)
      out.staminaStatus = status => stage.showStaminaStatus(status)
      stage.onRetryStamina = () => { void this.root?.refresh('resources', 'stamina') }
      // 两次结算也接到同一条摘要带上：视图里这两个方法一直存在，只是编排层从没给过它们响应
      out.challengeResult = resp => stage.attachChallenge(resp)
      out.sweepResult = (resp, requested) => stage.attachSweep(resp, requested)
      stage.onBuyStamina = () => { void this.root?.buyStamina() }
      out.lineupChoice = (options, onPick) => stage.showLineupPicker(options, onPick)
    }
    if (social !== null) {
      out.social = (resp, helps, members, offsetMs) => social.attach(resp, helps, members, offsetMs)
      // 三道门一起到：权限两份（小队 / 联盟各一份）+ 创建政策。面板按页签分别门控，缺的那一份不拿来猜
      out.socialGates = (state, create) => social.attachSocialGates(state, create)
      if (socialCreate !== null) {
        socialCreate.onVisibilityChanged = visible => {
          if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('socialCreate', visible)
        }
        out.socialCreate = form => {
          if (form === null) {
            socialCreate.hide()
            return
          }
          socialCreate.render(form)
        }
        socialCreate.onType = (field, value) => this.root?.typeSocialCreate(field, value)
        socialCreate.onSubmit = () => { void this.root?.submitSocialCreate() }
        socialCreate.onCancel = () => this.root?.cancelSocialCreate()
      }
      social.onSocialCreate = scope => { void this.root?.openSocialCreate(scope) }
      // 退出与解散（B26 S3）：第一下只把行改成"确认…"，第二下才发请求 —— 分流在编排层
      out.socialMembershipReset = scope => social.invalidateMembership(scope)
      social.onCancelConfirmation = () => this.root?.cancelSocialConfirmation()
      out.socialExit = armed => social.attachExitArmed(armed)
      social.onSocialExit = (scope, action) => { void this.root?.requestExit(scope, action) }
      // 转让（B26 S4）：挂在成员行上，目标就是那一行的人，同样两下才算数
      out.socialTransfer = armed => social.attachTransferArmed(armed)
      social.onSocialTransfer = (scope, memberId) => {
        void this.root?.requestTransfer(scope, memberId)
      }
      // 扩建（B26 S5）：花联盟资金，一按就发，与捐献同一条纪律
      social.onSocialExpand = () => { void this.root?.expandAlliance() }
      // 可申请联盟（B26 S6）：行与那句总量说明都由编排层算好
      out.allianceDiscovery = view => social.attachDiscovery(view)
      social.onSocialApply = allianceId => { void this.root?.applyToAlliance(allianceId) }
      // 可加入小队（B26 S7）：同一族的第二处，小队不要审核所以只有一态「能加 / 已满」
      out.squadDiscovery = view => social.attachSquadDiscovery(view)
      social.onSocialJoin = squadId => { void this.root?.joinSquad(squadId) }
      // 入盟申请（B26 S8）：能不能审由服务端那份权限码说，没有权限时这一份根本不拉、这一段根本不画
      out.allianceApplications = view => social.attachApplications(view)
      social.onSocialReview = (applicantId, approve) => { void this.root?.reviewApplication(applicantId, approve) }
      // 联盟科技（B26 S9）：目录由摘要带下来，这里只接"研究一级"那一枪
      social.onSocialResearch = techId => { void this.root?.researchAllianceTech(techId) }
      // 任命职位（B26 S11）：弹层在视图里，选项由纯逻辑给；这里只接"选完之后的那一枪"
      social.onSocialSetRole = (memberId, role) => { void this.root?.setAllianceRole(memberId, role) }
      // 国家（V13-S1）：入口是联盟页那一行。**开之前先重置输入态** ——
      // 否则"关掉再开还留着上次的国名与用途"（社交页头注里记过这个形态）
      social.onNation = () => {
        nation?.beginSession()
        void this.root?.openNation()
      }

      out.chat = data => social.attachChat(data)
      social.onHelpAll = () => { void this.root?.helpAll() }
      social.onDonate = tier => { void this.root?.donate(tier) }
      social.onChatEnter = () => { void this.root?.openChat() }
      social.onChatChannel = channel => { void this.root?.selectChatChannel(channel) }
      social.onChatOpenPeer = peerId => { void this.root?.openConversation(peerId) }
      social.onChatSend = text => { void this.root?.sendChat(text) }
      // 聊天里点开一条「分享了战报」的消息：与战报列表点开同一路（拉详情 → 回放）
      social.onChatOpenReport = reportId => {
        this.nav?.show('reports')
        void this.root?.openReport(reportId)
      }
      // 消息行上的动作（举报 / 拉黑）：目标与原因都由编排层决定，场景层只交出发信人与消息 id
      social.onChatAction = (senderId, messageId) => {
        void this.root?.openChatActions(senderId, messageId)
      }
      out.chatActionChoice = (options, onPick) => social.showChatActionPicker(options, onPick)
      social.onChatManageBlocks = () => { void this.root?.manageBlocks() }
      // 聊天翻页（V15 真分页）：往前翻到底要给服务端发一次游标请求，所以由编排层发那一枪
      social.onChatTurnPage = delta => { void this.root?.turnChatPage(delta) }
      // 集结页签（V02-S1）：列表与三个动作都经编排层 —— 面板判不了"我参没参"，也发不出 join（要带兵）
      out.rallies = data => social.attachRallies(data)
      social.onRallyEnter = () => { void this.root?.refresh('rallies') }
      social.onRallyJoin = rallyId => {
        // 加入要走编队（协议里 join 必须带承诺兵力），所以这里打开的是出征那套编成面板
        void this.root?.beginRallyCompose(rallyId)
      }
      social.onRallyQuit = rallyId => { void this.root?.quitRally(rallyId) }
      social.onRallyCancel = rallyId => { void this.root?.cancelRally(rallyId) }
      social.onRowAction = (kind, id, from) => {
        switch (kind) {
          case 'help':
            void this.root?.help(id)
            return
          case 'kick':
            void this.root?.kick(id, from)
            return
          case 'event':
            void this.root?.openSocialEvent(id)
            return
          case 'none':
          case 'helpAll':
          case 'donate':
          // 聊天会话行由面板自己分流到 onChatOpenPeer（它带的是会话对象，不是社交动作）
          case 'chatPeer':
            return
        }
      }
    }
    // 红点树是共享实例：导航和面板各自只持引用，避免两处状态在多次刷新后漂移。
    out.reddot = (tree) => {
      this.nav?.attachReddot(tree)
      social?.attachReddot(tree)
    }
    if (power !== null) {
      out.powerReset = () => {
        if (!this.destroyed) power.resetSession()
      }
      out.power = resp => power.render(resp)
      // 榜单与明细共用「战力」这一页（B23 裁决④）：页签与翻页的意图交给编排层，
      // 面板自己不发请求也不判断能不能翻（能翻与否由服务端的 hasMore 决定）
      out.rank = view => power.renderRank(view)
      // 赛季页也挂在这一页里（V04-S1 定的是"不加导航第 17 项"）：第六个页签，另一个数据源
      out.season = view => power.renderSeason(view)
      power.onRankTab = key => { void this.root?.openRankTab(key) }
      power.onRankPage = delta => {
        void (delta < 0 ? this.root?.rankPrevPage() : this.root?.rankNextPage())
      }
    }
    if (search !== null) {
      // 半径的上下界与起点只在服务端的 global 表里（客户端的 config/generated 只有类型没有值），
      // 所以随响应注入。顺序不能反：先注入再 attach，表头第一次画出来就是真正用过的那个半径
      out.targets = resp => {
        search.setRadiusBounds(resp.radiusDefault, resp.radiusMin, resp.radiusMax)
        search.attach(resp)
      }
      search.onSearchRequested = radius => { void this.root?.searchTargets(radius) }
      // 点一行就是把"打他"这个意图交出去：编成由编排层准备，这里不拼任何请求
      search.onTargetSelected = targetId => this.root?.beginMarchCompose(targetId)
    }
    // 出征编成弹层（B25-S1）：挂在最上层，编排层给什么画什么；它是弹层不是面板，所以不走 panel()
    // 「自上次登录以来」那一屏（B25-S3）：挂在导航之后 ⇒ 同层兄弟里它排在更后，遮罩压得住面板与导航条
    this.offlineReport = new OfflineReportOverlay(this.node)
    this.offlineReport.onVisibilityChanged = visible => {
      if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('offlineReport', visible)
    }
    // 点条目 = 玩家就是要看那一页：先收起这一屏再跳，否则弹层盖着刚跳到的面板（#767 实测过）
    this.offlineReport.onJump = jump => {
      this.offlineReport?.hide()
      this.root?.offlineReportJump(jump)
    }
    // 「知道了」的唯一出口（#767 之前 onDismiss 全仓没人赋值 ⇒ 点了零反应）
    this.offlineReport.onDismiss = () => this.offlineReport?.hide()
    this.armyQueue = new ChoiceOverlay(this.node, '这一口队列', 520)
    // 「用哪一张训练令加速治疗」（V12）：与队列菜单同一个组件、另开一个实例 ——
    // 标题不同（构造时定死），复用同一个实例会让标题对不上玩家正在做的事
    this.treatSpeedupPicker = new ChoiceOverlay(this.node, '用哪一张加速', 520)
    // 开源许可与署名（V14）：素材许可不会在两次打开之间变化，所以建一次就够
    const creditsNode = new Node('creditsOverlay')
    creditsNode.layer = this.node.layer
    this.node.addChild(creditsNode)
    const visibleSize = view.getVisibleSize()
    creditsNode.addComponent(UITransform).setContentSize(new Size(visibleSize.width, visibleSize.height))
    const credits = creditsNode.addComponent(CreditsOverlay)
    credits.onClose = () => { creditsNode.active = false }
    creditsNode.active = false
    this.creditsOverlay = credits
    this.marchCompose = new MarchComposeOverlay(this.node)
    this.repeatMarch = new RepeatMarchOverlay(this.node)
    this.repeatMarch.onConfirm = () => { void this.root?.confirmRepeatMarch() }
    this.repeatMarch.onCancel = () => this.root?.cancelRepeatMarch()
    this.repeatMarch.onVisibilityChanged = visible => {
      if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('repeatMarch', visible)
    }
    out.repeatMarch = data => this.repeatMarch?.render(data)
    this.autoRefill = new AutoRefillOverlay(this.node)
    this.autoRefill.onConfirm = () => { void this.root?.confirmAutoRefill() }
    this.autoRefill.onCancel = () => this.root?.cancelAutoRefill()
    this.autoRefill.onVisibilityChanged = visible => {
      if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('autoRefill', visible)
    }
    out.autoRefill = data => this.autoRefill?.render(data)
    this.marchCompose.onVisibilityChanged = visible => {
      if (!this.destroyed && this.guide?.isValid) this.guide.setOverlaySuppressed('marchCompose', visible)
    }
    this.marchCompose.onPick = (unitId, count) => this.root?.pickMarchUnit(unitId, count)
    this.marchCompose.onToggleHero = heroId => this.root?.toggleMarchHero(heroId)
    this.marchCompose.onSetPrimaryHero = heroId => this.root?.setMarchPrimaryHero(heroId)
      // 出征 / 发起集结 的切换（B26 S12）：编成与目标都不变，只换命令种类
    this.marchCompose.onToggleMode = () => { void this.root?.toggleComposeRally() }
      // 出征 / 侦察 也是换命令种类（B26 S18）：同一份兵、同一个目标
    this.marchCompose.onScout = () => { void this.root?.toggleComposeScout() }
      // 换召集范围 / 调那两个数（B26 S14）：都只改这一屏，一条请求都不发
    this.marchCompose.onPickScope = scope => this.root?.setComposeRallyScope(scope)
    this.marchCompose.onAdjustNumber = (field, direction) =>
      this.root?.adjustComposeRallyNumber(field, direction)
    this.marchCompose.onConfirm = () => { void this.root?.confirmMarch() }
    this.marchCompose.onCancel = () => this.root?.cancelMarchCompose()
    out.marchCompose = view => this.marchCompose?.render(view)
    out.offlineReport = view => this.offlineReport?.render(view)
    // 点汇总里的一条：跳页面这件事只有场景层知道怎么做（导航条在它手里）
    out.offlineJump = key => this.nav?.show(key)
    if (this.guide !== null) {
      // 步骤、文案、遮罩、能不能跳，一个字段都不在客户端（验收 1）
      out.guide = resp => this.guide?.attach(resp)
    }
    if (quest !== null) {
      quest.onPromptVisibility = visible => {
        if (!this.destroyed && this.guide?.isValid) this.guide.setBubbleSuppressed('quest', visible)
      }
      if (this.guide?.isValid) this.guide.setBubbleSuppressed('quest', quest.openPrompt !== null)
      out.questReset = () => {
        if (!this.destroyed) quest.resetSession()
      }
      out.questReady = () => {
        if (!this.destroyed) quest.resumeSession()
      }
      out.quest = (resp, scope) => quest.attach(resp, scope)
      out.questClaimed = resp => {
        const summary = buildClaimSummary(resp)
        quest.showReceipt([summary.rewardLines.join('、') || '奖励已领取', summary.remainingText]
          .filter(Boolean).join(' · '))
      }
      out.activity = (resp, serverNowMs) => quest.attachActivity(resp, serverNowMs)
      out.activityClaimed = resp => quest.showReceipt(claimReceiptText(resp))
      quest.onClaim = (questId, heroChoice) => { void this.root?.claimQuest(questId, heroChoice) }
      quest.onClaimActivity = activityId => { void this.root?.claimActivity(activityId) }
      quest.onActivityOpened = () => { void this.root?.refresh('activity') }
      // 任务族按需补拉（成就 / 首杀图鉴）：服务端按族下发是为了守住响应体预算
      quest.onScopeRequested = scope => { void this.root?.refreshQuestScope(scope) }
    }
    if (reports !== null) {
      out.reportsReset = () => reports.resetSession()
      out.reportReplayLoading = () => reports.showReplayLoading()
      out.reports = (resp, serverNowMs) => reports.attach(resp, serverNowMs)
      out.scoutIntel = (resp, serverNowMs) => reports.attachScouts(resp, serverNowMs)
      // 回放参数由服务端随战报下发（表里那两个数），这里只装配不写死。
      // 表里写了不支持的倍速时 playbackOptionsOf 会抛 —— 那是一条配置故障，
      // 让它响到崩溃上报里去，而不是让玩家点开一场看到一屏不动的画
      out.reportReplay = resp => reports.showReplay(resp.reportId, resp.result,
        playbackOptionsOf(resp.playback))
      out.reportReplayFailed = () => reports.showReplayFailed()
      reports.onReplayRequested = reportId => { void this.root?.openReport(reportId) }
      reports.onReplayDismissed = () => { this.root?.dismissReport() }
      reports.onShareRequested = reportId => { this.root?.requestShare(reportId) }
      out.shareChannelChoice = (options, onPick) => reports.showSharePicker(options, onPick)
      out.reportShared = (text, warning) => reports.showShareOutcome(text, warning)
    }
    if (shop !== null) {
      out.shopReadFailed = () => shop.showShelfReadFailure()
      out.shopReset = keepPage => {
        shop.onBuy = null
        shop.resetShelf(keepPage)
      }
      out.shop = view => {
        // 旧货架和新货架可能有同一个 rowId，延迟调用只能使用当前这次挂载的处理器。
        const buy = (rowId: string) => {
          if (shop.onBuy === buy) void this.root?.buyShopRow(rowId)
        }
        shop.onBuy = buy
        shop.attach(view)
      }
      out.monthlyCards = view => shop.attachMonthlyCards(view)
      shop.onMonthlyTab = () => { void this.root?.openMonthlyCardTab() }
      shop.onCardClaim = productId => { void this.root?.claimMonthlyCard(productId) }
      shop.onCardPurchase = productId => { void this.root?.buyMonthlyCard(productId) }
      shop.onTab = currency => { void this.root?.openShopTab(currency) }
    }
    if (battlePass !== null) {
      out.battlePass = data => battlePass.attach(data)
      out.battlePassReset = () => {
        if (!this.destroyed) battlePass.resetSession()
      }
      battlePass.onClaim = (tier, track) => { void this.root?.claimBattlePassTier(tier, track) }
    }
    if (levelReward !== null) {
      out.levelReward = data => levelReward.attach(data)
      levelReward.onClaim = level => { void this.root?.claimLevelReward(level) }
    }
    if (avatarFrames !== null) {
      out.avatarFrames = view => avatarFrames.attach(view)
      // 卸下也走同一条：null 就是"卸下"，与协议的 WearFrameReq 同形
      avatarFrames.onWear = frameId => { void this.root?.wearFrame(frameId) }
    }
    if (mail !== null) {
      out.mail = (resp, serverNowMs) => mail.attach(resp, serverNowMs)
      out.mailClaimed = resp => mail.showOutcome(resp)
      mail.onClaimAll = () => { void this.root?.claimAllMail() }
      mail.onReadRequested = mailId => { void this.root?.readMail(mailId) }
    }
    if (world !== null) {
      // 「回城」按钮此前是个空函数，就是因为没人把家坐标交给它（WorldMap 里那条 TODO）
      out.home = (x, y) => world.focusHome(x, y)
      let attack: ChoiceOverlay | null = null
      out.memberAttack = event => {
        if (this.destroyed) return
        if (!event) {
          attack?.hide()
          return
        }
        attack ??= new ChoiceOverlay(this.node, '成员受击', 520)
        attack.show([{ id: event.eventId, label: event.title, detail: '前往支援' }], id => {
          void this.root?.openSocialEvent(id)
        })
      }
      out.showAttackMap = () => {
        if (this.destroyed || !this.nav) return false
        this.openingAttackMap = true
        try {
          this.nav.show('world')
          return this.nav.current() === 'world'
        } finally {
          this.openingAttackMap = false
        }
      }
      out.focusAttack = (x, y) => !this.destroyed && this.nav?.current() === 'world' && world.focusCoord(x, y)
      // 放大到城市档只切内城面板；不要再加载不存在的 MainCity.scene。
      world.onEnterCity = () => this.nav?.show('city')
      // 空态的「再次出征」：够不够、发不发由编排层判（表现层不碰这些）
      world.onRepeatLastMarch = () => { void this.root?.repeatLastMarch() }
      world.onAttackMonster = entityKey => this.root?.beginMonsterMarchCompose(entityKey)
      world.onGatherResource = entityKey => this.root?.beginResourceMarchCompose(entityKey)
    }
    // 队列参数不属于任何一块面板，但必须早于任何一次提示 —— 挂在 targets 上由 init 递进来
    out.hintTuning = (toast) => this.applyHintTuning(toast)
    // 结果回执走这一条（#791）：编成弹层在成功那一帧就关了，写在它自己的提示行上玩家看不见。
    // `showHint` 是"结果提示"的唯一出口（音效 + V20 的飘字队列都挂在那里），所以这里不再另画一份。
    out.hint = (text) => this.showHint(text)
    return out
  }
}
