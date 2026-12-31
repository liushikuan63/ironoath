/**
 * 职责：社交面板 —— 小队 / 联盟 / 互助 / 事件四个页签（B10 §1~§5，验收 1/3/6/7/12）。
 * 依赖：cc（渲染）、game/social/SocialPanel（展示数据组装，已单测）、scene/NodePool。
 *
 * <p><b>本场景不做任何判定</b>（铁律 2、B10 禁止项：不要把权限判断硬编码在代码里）：
 * 按钮灰不灰由服务端下发的权限列表决定，人数上限、红点数、过期与否全部照搬服务端结论。
 *
 * <p><b>验收 1（小队不被稀释）在表现层的落点</b>：加入联盟后小队页签<b>不隐藏、不合并</b>，
 * 而是多一行「本小队是联盟分队，聊天 / 互助 / 集结功能全部保留」。
 * 把小队页签藏进联盟页签是最省事的做法，也正是 B10 明令禁止的那件事 ——
 * 熟人圈子一旦被大组织吃掉，玩家就失去了最紧密的那层关系。
 *
 * <p><b>必须在 Cocos 编辑器里补的部分</b>：.scene / .prefab 资产、聊天输入框与频道切换、
 * 长列表 ScrollView、正式美术与红点图标。占位期用 Graphics 色块 + Label，item 已池化。
 */

import { _decorator, Color, Component, EditBox, EventTouch, Graphics, Label, Node, Size, UITransform, Vec3, sys, view } from 'cc'
import { buildSocialPanel, channelText } from '../game/social/SocialPanel'
import { EMPTY_PERMISSIONS, gate } from '../game/social/PermissionGates'
import type { Gate, PermissionState } from '../game/social/PermissionGates'
import { createEntries } from '../game/social/SocialCreate'
import type { CreateEntry, CreateScope } from '../game/social/SocialCreate'
import { exitEntry, transferEntry } from '../game/social/SocialExit'
import { EMPTY_DISCOVERY } from '../game/social/AllianceDiscovery'
import { EMPTY_SQUAD_DISCOVERY } from '../game/social/SquadDiscovery'
import { EMPTY_APPLICATIONS } from '../game/social/AllianceApplications'
import { buildTechRows } from '../game/social/AllianceTechCatalog'
import { roleChoices } from '../game/social/AllianceRoles'
import type { RoleChoice } from '../game/social/AllianceRoles'
import type { ApplicationView } from '../game/social/AllianceApplications'
import type { DiscoveryView } from '../game/social/AllianceDiscovery'
import type { SquadListView } from '../game/social/SquadDiscovery'
import { clampPage, contentPerPage, pageNotice, pageCount, pageWindow } from '../game/ui/PanelPaging'
import type { ExitAction, ExitEntry, ExitKey, ExitScope } from '../game/social/SocialExit'
import type {
  AllianceSection, EventRow, HelpRow, SocialMemberRow, SocialPanelView as SocialData,
} from '../game/social/SocialPanel'
import { CHAT_CHANNELS, CHAT_INPUT_MAX_LENGTH, chatMessageText } from '../game/social/ChatPanel'
import { ChoiceOverlay } from './ChoiceOverlay'
import type { ChatActionChoice } from '../game/session/Choices'
import type { ChatPanelData } from '../game/social/ChatPanel'
import type {
  AllianceMember, AllianceRole, ChatChannel, HelpRequestView, SocialSummaryResp,
} from '../net/generated/SocialProtocol'
import { ClientReddotTree } from '../game/reddot/ReddotTree'
import { applyCommandButton } from './ArtCatalog'
import { NodePool } from './NodePool'
import { applyPanelSurface } from './DialogStyle'
import { buildRallyPanel } from '../game/social/RallyPanel'
import type { RallyPanelData } from '../game/session/AppRoot'
import { applySystemUiFont, capWidth } from './UiFont'

const { ccclass } = _decorator

/** 配色沿用 B00「铜金 + 暗红」的题材调性。美术方向常量，不是游戏数值。 */
const COLOR_BACKGROUND = new Color(22, 18, 16, 255)
const COLOR_PANEL = new Color(40, 33, 27, 255)
const COLOR_ROW = new Color(52, 43, 35, 255)
const COLOR_ROW_ALT = new Color(46, 38, 31, 255)
const COLOR_ROW_DISABLED = new Color(32, 29, 27, 255)
const COLOR_COPPER_GOLD = new Color(184, 134, 11, 255)
const COLOR_TEXT = new Color(226, 214, 190, 255)
const COLOR_TEXT_DIM = new Color(150, 140, 124, 255)
const COLOR_WARNING = new Color(200, 96, 64, 255)
const COLOR_GOOD = new Color(120, 176, 96, 255)
/** 红点色。B10 验收 6 要求「一键帮助全部，红点清零」，所以红点必须显眼 */
const COLOR_RED_DOT = new Color(214, 60, 50, 255)

const PANEL_WIDTH = 680
const ROW_HEIGHT = 52
const ROW_GAP = 5
const HEADER_HEIGHT = 104
const PADDING = 16
/** 一屏最多画几行。150 人的联盟名单要靠 ScrollView（编辑器资产） */
const MAX_VISIBLE_ROWS = 8
/**
 * 聊天页签里消息行整体下移的高度：上面要给频道切换条让位（页签行底 159 / 频道条 122~154）
 *
 * <p>原先还有一个 `CHAT_VISIBLE_ROWS = 5` 写在这里 —— V15 真分页之后一屏画几行
 * 搬进了 `ChatPanel.CHAT_PAGE_ROWS`（编排层要知道它才能算"共几页"，
 * 而这个数与屏幕上能塞几行必须**是同一个数**，两处各写一份必然分叉）。
 */
const CHAT_TOP_OFFSET = 32
const CHANNEL_BUTTON_WIDTH = 92
const CHANNEL_BUTTON_HEIGHT = 32
/** 输入框的占位文案。**只有一个家**：建组件时与每次渲染同步时都读它。 */
const CHAT_INPUT_PLACEHOLDER = '说点什么…'
const SEND_BUTTON_WIDTH = 92
const SEND_BUTTON_HEIGHT = 36
/**
 * 输入行底边距面板底边的距离。
 *
 * <p>不能贴底：底部导航条（`NavBar`，y=-236、高 52）压在最上面，
 * 量出来的自由区到 -210 为止。72 让输入行落在 -198 之上，与导航留 12px 缝。
 */
const CHAT_INPUT_BOTTOM = 72

type Tab = 'squad' | 'alliance' | 'help' | 'events' | 'chat' | 'rally'

const TABS: ReadonlyArray<{ tab: Tab; text: string; reddotKey: string | null }> = [
  { tab: 'squad', text: '小队', reddotKey: null },
  { tab: 'alliance', text: '联盟', reddotKey: 'social/invite' },
  { tab: 'help', text: '互助', reddotKey: 'social/help' },
  { tab: 'events', text: '事件', reddotKey: 'social/events' },
  // 聊天页签（B22 §五 裁决①：进社交面板的页签，导航 13 项不再加）。
  // 角标读的是既有的事件叶：私信未读本身就是一条未读事件，两处各算一次就会漂移
  { tab: 'chat', text: '聊天', reddotKey: 'social/events' },
  // 集结（V02）：与「谁一起打」同族 —— 它要的是队/盟里的具体一支队伍，
  // 而不是另一套社交关系，所以放在社交面板里而不是导航第 17 项
  { tab: 'rally', text: '集结', reddotKey: null },
]

/** 一行要画的内容。四个页签共用同一套节点结构。 */
interface RowDraft {
  readonly title: string
  readonly titleColor: Color
  readonly detail: string
  readonly value: string
  /** 按钮文本；null 表示这一行没有按钮 */
  readonly actionText: string | null
  readonly actionEnabled: boolean
  readonly actionId: string | null
  readonly actionKind: RowAction
  /**
   * 第二个按钮（只有「退出与解散」那一行用）。
   *
   * <p>为什么不是两行：一屏画得下 6 行（可视高 540 实测），而联盟页已经有概况 + 三档捐献 + 成员名单，
   * 再加两行就必然挤掉成员那一行 —— 挤掉的是"看得见的功能"，比省一行严重得多。
   */
  /** 第三颗（B26 S11「设职」）：一颗都不许漏复位，池化行会带着上一行的字过来 */
  readonly action3?: {
    readonly text: string
    readonly enabled: boolean
    readonly id: string
    readonly kind: RowAction
  }
  readonly action2?: {
    readonly text: string
    readonly enabled: boolean
    readonly id: string
    readonly kind: RowAction
  } | null
}

type RowAction = 'none' | 'kick' | 'help' | 'helpAll' | 'event' | 'donate' | 'chatPeer' | 'report'
  | 'chatMenu' | 'blocks' | 'friend' | 'rallyJoin' | 'rallyQuit' | 'rallyCancel' | 'socialCreate'
  | 'socialExit' | 'socialExpand' | 'socialApply' | 'socialTransfer' | 'socialJoin'
  | 'socialReview' | 'socialReject' | 'socialResearch' | 'pagePrev' | 'pageNext'
  | 'socialSetRole' | 'nation' | 'chatOlder' | 'chatNewer'

/**
 * 职责：社交面板 —— 联盟/小队的行操作、批量求助、捐献、创建、退出与转移。
 * 依赖：行操作按权限点亮，**权限由服务端算**（`PermissionGates`）；这层不自己判能不能踢人。
 */

@ccclass('SocialPanelView')
export class SocialPanelView extends Component {
  private data: SocialData | null = null
  /**
   * 我在两个层级各自的权限码与职位，来自 GET /social/permissions（一次一个 scope，拉两回）。
   *
   * <p>验收 4 要求权限完全配置化，客户端据此置灰按钮。
   * 没有它的话，无权的人点下去只会收到一个 SOCIAL_PERMISSION_DENIED 报错 ——
   * 而「置灰而不是隐藏」正是本项目对不可用功能的统一做法。
   */
  private permissions: PermissionState = EMPTY_PERMISSIONS
  /** 两行「创建」（B26 S2）。没读到政策时它们是「创建条件读取中」的灰行，不是没有行。 */
  private create: Record<CreateScope, CreateEntry> = createEntries(null, null, null)
  /** 退出/解散里已经按下第一下的那一行（第二下才发请求）。 */
  private armedExit: ExitKey | null = null
  /** 转让已经按下第一下的那个成员（B26 S4）。 */
  private armedTransfer: { scope: ExitScope, memberId: string } | null = null
  /** 可申请联盟那一屏（B26 S6）。没读到是「读取中」，不等于"没有联盟可加"。 */
  private discovery: DiscoveryView = EMPTY_DISCOVERY
  /** 可加入小队那一屏（B26 S7）。同一族的判断：没读到不等于没人建队。 */
  private squadDiscovery: SquadListView = EMPTY_SQUAD_DISCOVERY
  /** 入盟申请名单（B26 S8）。没有审核权时恒为空，这一段就不画。 */
  private applications: ApplicationView = EMPTY_APPLICATIONS
  /** 行区当前页（B26 S10）。换页签不重置：越界由 clampPage 夹回，玩家停在哪页就还在哪页。 */
  private page = 0

  /** 联盟成员缓存。汇总接口不下发它，只有 /alliance/sync 的 diff 会更新它 */
  private readonly allianceMembers: AllianceMember[] = []
  /** 重建面板所需的上一次原始输入。diff 到达时要用它们重新组装，而不是去改已组装好的 data */
  private lastResp: SocialSummaryResp | null = null
  private lastHelps: HelpRequestView[] = []
  private lastOffsetMs = 0
  private tab: Tab = 'squad'
  /** 集结页签的数据（响应 + 我的 id + 提示行）；组合根整份递过来。 */
  private rallyData: RallyPanelData | null = null
  private pending: {
    resp: SocialSummaryResp; helps: HelpRequestView[]; members: AllianceMember[]; offsetMs: number
  } | null = null

  private rowPool: NodePool | null = null
  private readonly drawnRows: Node[] = []
  private readonly rowActionIds = new Map<Node, string>()
  private rowRevision = 0
  private readonly staleMemberships = new Set<ExitScope>()
  private readonly tabLabels = new Map<Tab, Label>()
  private readonly tabButtons = new Map<Tab, Node>()
  private readonly tabDots = new Map<Tab, Graphics>()
  private headerLabel: Label | null = null
  private hintLabel: Label | null = null
  /** 与服务端整树下发保持同一个实例；每次刷新后只重画角标。 */
  private reddot: ClientReddotTree | null = null

  // ---------- 聊天页签（B22 §一 1） ----------

  /** 聊天页签的数据。由组合根每次状态变化后整份递过来（面板不自己拼） */
  private chatData: ChatPanelData | null = null
  /** 上一次见到的成功发送计数：变了说明「刚才那条发出去了」，于是清空输入框 */
  private chatSentSeq = -1
  /** 频道切换条 + 输入行的整块容器：只在聊天页签里显示 */
  private chatControls: Node | null = null
  /** 消息行上的动作选择器（举报原因 / 拉黑）：与出战阵容同一个组件 */
  private chatActionPicker: ChoiceOverlay | null = null
  /** 任命职位的小弹层（B26 S11）。选项由纯逻辑给出，这里只画与回调。 */
  private rolePicker: ChoiceOverlay | null = null
  private readonly chatChannelButtons = new Map<ChatChannel, { node: Node, label: Label }>()
  private chatInput: EditBox | null = null
  private sendButton: Node | null = null

  /**
   * 点某一行的动作按钮。权限已由服务端下发的列表裁决过，这里只把 id 与页签归属交出去；
   * 踢人需要知道从小队还是联盟发起，组合根不猜当前组织。
   */
  onRowAction: ((kind: RowAction, id: string, from: 'squad' | 'alliance') => void) | null = null
  /** 点「一键帮助全部」（验收 6）。count 是服务端算好的可帮助条数 */
  onHelpAll: ((count: number) => void) | null = null
  /** 点某个捐献档位 */
  onDonate: ((tier: number) => void) | null = null
  /** 点「创建小队 / 创建联盟」那一行（B26 S2）：由编排层打开表单弹层。 */
  onSocialCreate: ((scope: CreateScope) => void) | null = null
  /** 点「退出 / 解散」那一行（B26 S3）：第一下由编排层把行改成"确认…"，第二下才发请求。 */
  onCancelConfirmation: (() => void) | null = null
  onSocialExit: ((scope: ExitScope, action: ExitAction) => void) | null = null
  /** 点成员行上的「转让」（B26 S4）：同样两下才算数，目标就是这一行的人。 */
  onSocialTransfer: ((scope: ExitScope, memberId: string) => void) | null = null
  /** 点概况行的「扩建」（B26 S5）：花联盟资金扩人数上限，一按就发（与捐献同一条纪律）。 */
  onSocialExpand: (() => void) | null = null
  /** 点「申请加入」那一行（B26 S6）：由编排层发那一枪。 */
  onSocialApply: ((allianceId: string) => void) | null = null
  /** 点「加入」那一行（B26 S7）：小队这一路不要审核，一按就是真进队。 */
  onSocialJoin: ((squadId: string) => void) | null = null
  /** 批准 / 拒绝某一条申请（B26 S8）：一按就发，不做两下确认。 */
  onSocialReview: ((applicantId: string, approve: boolean) => void) | null = null
  /** 点成员行的「设职」（B26 S11）：由视图开选人弹层，编排层只负责发那一枪。 */
  onSocialSetRole: ((memberId: string, role: AllianceRole) => void) | null = null
  /**
   * 点「国家」那一行（V13-S1）。**入口放在联盟页是因为入籍的单位是联盟**（B13 §一：
   * 国家成员表的最小单位是联盟，个人不能单独入籍），而没有联盟的人根本走不到建国那一步。
   */
  onNation: (() => void) | null = null
  /** 点某一行的「研究」（B26 S9）：一次一级，扣的是联盟公账。 */
  onSocialResearch: ((techId: string) => void) | null = null


  /** 进聊天页签（首次画之前先拉一次历史） */
  onChatEnter: (() => void) | null = null
  /** 进集结页签拉一次（集结状态随时间推进，缓存会显示过期的"准备还剩"）。 */
  onRallyEnter: (() => void) | null = null
  onRallyRetry: (() => void) | null = null
  /** 加入：走编队（`/rally/join` 要带承诺兵力），由编排层打开编成面板。 */
  onRallyJoin: ((rallyId: string) => void) | null = null
  onRallyQuit: ((rallyId: string) => void) | null = null
  onRallyCancel: ((rallyId: string) => void) | null = null
  /** 切频道（世界/联盟/小队/私聊） */
  onChatChannel: ((channel: ChatChannel) => void) | null = null
  /** 点开一个私聊会话 */
  onChatOpenPeer: ((peerId: string) => void) | null = null
  /** 点发送。文本从输入框读，这里只交出去 */
  onChatSend: ((text: string) => void) | null = null
  /** 点开一条「分享了战报」的消息：把战报 id 交给编排层去拉回放（B22 §一 2） */
  onChatOpenReport: ((reportId: string) => void) | null = null
  /** 点别人发的那条消息上的动作按钮（B22 §一 3：举报 / 拉黑） */
  onChatAction: ((senderId: string, messageId: string) => void) | null = null
  /** 点私聊列表顶部那条「黑名单」（解除拉黑的唯一入口） */
  onChatManageBlocks: (() => void) | null = null
  /**
   * 聊天翻页（V15 真分页）。**`step` 是页码增量：`+1` = 往更早、`-1` = 往更新。**
   *
   * <p>方向之所以与直觉相反，是因为聊天的页码从**最新**往回数（0 = 最新那一页）——
   * 详见 `ChatPanel.chatPageOf`。这里按页码增量传，不在两处各转一次语义。
   *
   * <p>与其它页签的 `pagePrev/pageNext` **刻意不共用**：那两个只改视图自己的 `page` 就够，
   * 而聊天往前翻到底要去拉更旧的一段（一次网络动作）⇒ 必须交给编排层。
   */
  onChatTurnPage: ((step: number) => void) | null = null

  override onLoad(): void {
    const size = view.getVisibleSize()
    this.buildBackground(size.width, size.height)
    this.rowPool = new NodePool(this.node, () => this.createRow(), MAX_VISIBLE_ROWS)
    this.buildHeader(size.height)
    this.buildChatControls(size.height)
    if (this.pending !== null) {
      const pending = this.pending
      this.pending = null
      this.attach(pending.resp, pending.helps, pending.members, pending.offsetMs)
    }
  }

  /** 弹层也属于打开它的成员行，换页、换号或重绘后旧选项必须一起失效。 */
  private invalidateRows(): void {
    this.rowRevision++
    this.rolePicker?.hide()
  }

  override onDisable(): void {
    this.onCancelConfirmation?.()
    this.invalidateRows()
  }

  override onEnable(): void {
    if (this.tab === 'rally') this.onRallyRetry?.()
    this.render()
  }

  override onDestroy(): void {
    this.invalidateRows()
    this.rowPool?.destroy()
    this.rowPool = null
    this.drawnRows.length = 0
    this.rowActionIds.clear()
    this.permissions = EMPTY_PERMISSIONS
    this.create = createEntries(null, null, null)
    this.armedExit = null
    this.armedTransfer = null
    this.discovery = EMPTY_DISCOVERY
    this.squadDiscovery = EMPTY_SQUAD_DISCOVERY
    this.applications = EMPTY_APPLICATIONS
    this.allianceMembers.length = 0
    this.lastResp = null
    this.lastHelps = []
    this.tabLabels.clear()
    this.tabButtons.clear()
    this.tabDots.clear()
    this.reddot = null
    this.onRowAction = null
    this.onHelpAll = null
    this.onDonate = null
    this.onSocialCreate = null
    this.onCancelConfirmation = null
    this.onSocialExit = null
    this.onSocialTransfer = null
    this.onSocialExpand = null
    this.onSocialApply = null
    this.onSocialJoin = null
    this.onSocialReview = null
    this.onSocialResearch = null
    this.onSocialSetRole = null
    this.onNation = null
    this.chatData = null
    this.chatControls = null
    this.chatInput = null
    this.sendButton = null
    this.chatChannelButtons.clear()
    this.onChatEnter = null
    this.onRallyEnter = null
    this.onRallyRetry = null
    this.onRallyJoin = null
    this.onRallyQuit = null
    this.onRallyCancel = null
    this.onChatChannel = null
    this.onChatOpenPeer = null
    this.onChatSend = null
    this.onChatOpenReport = null
    this.onChatAction = null
    this.onChatManageBlocks = null
    this.onChatTurnPage = null
    this.chatActionPicker?.hide()
    this.chatActionPicker = null
  }

  /**
   * 装载社交汇总。
   *
   * @param offsetMs 服务端时刻 - 本地时刻（core/TimeSync），用于把服务端时间戳换成倒计时
   */
  attach(resp: SocialSummaryResp, helpRequests: readonly HelpRequestView[],
         allianceMembers: readonly AllianceMember[], offsetMs: number): void {
    if (this.rowPool === null) {
      this.pending = { resp, helps: [...helpRequests], members: [...allianceMembers], offsetMs }
      return
    }
    this.allianceMembers.length = 0
    this.allianceMembers.push(...allianceMembers)
    this.staleMemberships.clear()
    this.lastResp = resp
    this.lastHelps = [...helpRequests]
    this.lastOffsetMs = offsetMs
    this.rebuild()
  }

  /** 用缓存里的成员列表重新组装一次面板。没有原始响应时什么也不做。 */
  private rebuild(): void {
    if (this.lastResp === null) {
      return
    }
    this.data = buildSocialPanel(this.lastResp, this.lastHelps, this.allianceMembers,
      this.lastOffsetMs, sys.now())
    this.render()
  }

  /**
   * 装载社交页的三道门（B26 S1 + S2）：两个 scope 各一份权限、两行「创建」的可用性。
   *
   * <p>**不许合成一份**：小队与联盟都有 `KICK_MEMBER`，合成后"小队能踢人"会让联盟那一页的按钮
   * 也跟着亮 —— 玩家点下去拿到的正是服务端那句拒绝。
   */
  attachSocialGates(state: PermissionState, create: Record<CreateScope, CreateEntry>): void {
    this.permissions = state
    this.create = create
    this.render()
  }

  /** 编排层告知"哪一行已经按下第一下"（null = 没有）。只改字，不发请求。 */
  attachExitArmed(armed: ExitKey | null): void {
    this.armedExit = armed
    this.render()
  }

  /** 可申请联盟那一屏（B26 S6）：行与那句总量说明都由编排层算好，这里只画。 */
  attachDiscovery(view: DiscoveryView): void {
    this.discovery = view
    this.render()
  }

  /** 可加入小队那一屏（B26 S7）：与上面同一族，小队页签用。 */
  /** 入盟申请那一屏（B26 S8）：行与那句说明都由编排层算好，这里只画。 */
  attachApplications(view: ApplicationView): void {
    this.applications = view
    this.render()
  }

  attachSquadDiscovery(view: SquadListView): void {
    this.squadDiscovery = view
    this.render()
  }

  /** 同上，管的是成员行上的「转让」（B26 S4）。 */
  attachTransferArmed(armed: { scope: ExitScope, memberId: string } | null): void {
    this.armedTransfer = armed
    this.render()
  }

  /** 某个层级里"转让给这一行那个人"那颗键现在的样子。 */
  private transferFor(scope: ExitScope): (memberId: string) => ExitEntry {
    const gateOf = gate(this.permissions, scope === 'squad' ? 'SQUAD' : 'ALLIANCE',
      'TRANSFER_LEADER')
    return (memberId: string): ExitEntry => transferEntry(gateOf,
      this.armedTransfer !== null && this.armedTransfer.scope === scope
        && this.armedTransfer.memberId === memberId)
  }

  /**
   * 装载聊天页签的数据（B22 §一 1）。组合根每次状态变化后整份递过来。
   *
   * <p>这里**不回拉任何东西**：频道、会话、消息、提示行全是组合根算好的结论。
   * 面板自己判断"要不要再拉一次"就会与组合根各记一份状态，
   * 之后必然出现"徽标说 2 条、列表只画 1 条"这类两处不同步。
   */
  attachChat(data: ChatPanelData): void {
    this.chatData = data
    if (data.sentSeq !== this.chatSentSeq) {
      this.chatSentSeq = data.sentSeq
      // 只有发送成功才会推进 sentSeq：失败时玩家打的字要留着（重打一遍是最烦人的失败）
      if (this.chatInput !== null) {
        this.chatInput.string = ''
      }
    }
    if (this.tab === 'chat') {
      this.render()
    }
  }

  /**
   * 绑定服务端权威红点树。
   *
   * <p>社交摘要里的 `redDots` 仍用于文案与动作计数，但页签是否亮只读红点树：
   * 两个来源各画一次会让“导航亮了、页签没亮”这类漂移永远修不干净。
   */
  attachReddot(tree: ClientReddotTree): void {
    this.reddot = tree
    this.renderTabs()
    if (this.hintLabel !== null) {
      this.hintLabel.color = this.socialReddotLit() ? COLOR_WARNING : COLOR_TEXT_DIM
    }
  }

  /**
   * 装载集结页签的数据（V02-S1）。与聊天同一条纪律：面板不回拉任何东西，
   * 展示数据与"能不能点"全由组合根算好。
   */
  attachRallies(data: RallyPanelData): void {
    this.rallyData = data
    if (this.tab === 'rally') {
      this.render()
    }
  }

  invalidateMembership(scope: ExitScope): void {
    this.staleMemberships.add(scope)
    this.pending = null
    this.invalidateRows()
  }

  switchTab(tab: Tab): void {
    if (this.tab === tab) {
      if (tab === 'rally') this.onRallyRetry?.()
      return
    }
    this.tab = tab
    this.onCancelConfirmation?.()
    // 换页签就撤销"已按下第一下"：那一行不在这页上了，留着会让下一次点击把另一页的动作发出去
    this.armedExit = null
    this.armedTransfer = null
    if (tab === 'rally') {
      // 集结的剩余时间随时在走：每次进来都重拉一次（缓存会显示过期的倒计时）
      this.onRallyEnter?.()
    }
    if (tab === 'chat') {
      // 进聊天页签拉一次（世界/联盟/小队三条没有推送，离开又回来的消息只能靠这一拉补上）
      this.onChatEnter?.()
    }
    this.render()
  }

  // ---------- 搭建 ----------

  private buildBackground(width: number, height: number): void {
    const node = new Node('Background')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(new Size(width, height))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BACKGROUND
    graphics.rect(-width / 2, -height / 2, width, height)
    graphics.fill()

    // 列表原先直接浮在整屏纯色上：每行虽有铜边，页面本身仍缺少承托和完整外框。
    // 外框包住页签下的内容区，并在底部导航上沿留安全边距；窄屏按可见尺寸收缩。
    const surface = new Node('SocialPanelSurface')
    surface.layer = this.node.layer
    this.node.addChild(surface)
    const surfaceTop = height / 2 - PADDING - HEADER_HEIGHT + 12
    const surfaceBottom = -height / 2 + 62
    const surfaceHeight = Math.max(1, surfaceTop - surfaceBottom)
    surface.setPosition(new Vec3(0, (surfaceTop + surfaceBottom) / 2, 0))
    applyPanelSurface(surface, 'ui.panel.iron', Math.min(width - 32, PANEL_WIDTH + 40), surfaceHeight)
  }

  private buildHeader(height: number): void {
    const top = height / 2 - PADDING
    this.headerLabel = this.addLabel(this.node, 'Header', 0, top - 20, COLOR_COPPER_GOLD, 20)
    this.hintLabel = this.addLabel(this.node, 'Hint', 0, top - 46, COLOR_TEXT_DIM, 14)

    const tabWidth = 92
    const startX = -(TABS.length - 1) * tabWidth / 2
    TABS.forEach((item, index) => {
      const node = new Node(`Tab_${item.tab}`)
      node.layer = this.node.layer
      this.node.addChild(node)
      node.setPosition(new Vec3(startX + index * tabWidth, top - 78, 0))
      node.addComponent(UITransform).setContentSize(new Size(tabWidth - 6, 34))
      if (!applyCommandButton(node, item.tab === this.tab ? 'hover' : 'normal',
        tabWidth - 6, 34)) {
        const graphics = node.addComponent(Graphics)
        graphics.fillColor = COLOR_PANEL
        graphics.strokeColor = COLOR_COPPER_GOLD
        graphics.lineWidth = 1
        graphics.roundRect(-(tabWidth - 6) / 2, -17, tabWidth - 6, 34, 5)
        graphics.fill()
        graphics.stroke()
      }
      const label = this.addLabel(node, 'Caption', 0, 0, COLOR_TEXT, 16)
      label.string = item.text
      this.tabLabels.set(item.tab, label)
      this.tabButtons.set(item.tab, node)

      // 红点画在页签右上角。B10 验收 6 要求「红点清零」，所以它必须可见且能被清掉
      const dot = new Node('RedDot')
      dot.layer = node.layer
      node.addChild(dot)
      dot.setPosition(new Vec3((tabWidth - 6) / 2 - 8, 12, 0))
      dot.addComponent(UITransform).setContentSize(new Size(14, 14))
      const dotGraphics = dot.addComponent(Graphics)
      dotGraphics.fillColor = COLOR_RED_DOT
      dotGraphics.rect(-7, -7, 14, 14)
      dotGraphics.fill()
      dot.active = false
      this.tabDots.set(item.tab, dotGraphics)

      const tab = item.tab
      node.on('touch-start', (_event: EventTouch) => this.switchTab(tab), this)
    })
  }

  private createRow(): Node {
    const node = new Node('SocialRow')
    node.layer = this.node.layer
    node.addComponent(UITransform).setContentSize(new Size(PANEL_WIDTH, ROW_HEIGHT))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_ROW
    graphics.strokeColor = COLOR_COPPER_GOLD
    graphics.lineWidth = 1.5
    graphics.roundRect(-PANEL_WIDTH / 2, -ROW_HEIGHT / 2, PANEL_WIDTH, ROW_HEIGHT, 5)
    graphics.fill()
    graphics.stroke()

    const title = this.addLabel(node, 'Title', -PANEL_WIDTH / 2 + PADDING, 11, COLOR_TEXT, 17)
    title.horizontalAlign = Label.HorizontalAlign.LEFT
    title.node.getComponent(UITransform)?.setAnchorPoint(0, 0.5)
    capWidth(title, 380)
    const detail = this.addLabel(node, 'Detail', -PANEL_WIDTH / 2 + PADDING, -11, COLOR_TEXT_DIM, 13)
    detail.horizontalAlign = Label.HorizontalAlign.LEFT
    detail.node.getComponent(UITransform)?.setAnchorPoint(0, 0.5)
    capWidth(detail, 380)
    const value = this.addLabel(node, 'Value', PANEL_WIDTH / 2 - 120, 0, COLOR_COPPER_GOLD, 15)
    value.horizontalAlign = Label.HorizontalAlign.RIGHT
    value.node.getComponent(UITransform)?.setAnchorPoint(1, 0.5)
    capWidth(value, 160)

    const action = new Node('ActionButton')
    action.layer = node.layer
    node.addChild(action)
    action.setPosition(new Vec3(PANEL_WIDTH / 2 - 44, 0, 0))
    action.addComponent(UITransform).setContentSize(new Size(72, 30))
    if (!applyCommandButton(action, 'normal', 72, 30)) {
      const actionGraphics = action.addComponent(Graphics)
      actionGraphics.fillColor = COLOR_PANEL
      actionGraphics.strokeColor = COLOR_COPPER_GOLD
      actionGraphics.lineWidth = 1
      actionGraphics.roundRect(-36, -15, 72, 30, 4)
      actionGraphics.fill()
      actionGraphics.stroke()
    }
    const caption = this.addLabel(action, 'Caption', 0, 0, COLOR_TEXT, 13)
    caption.string = ''

    // 第二颗（只有「退出与解散」那一行会画它）：默认不激活，renderRow 按行决定
    const second = new Node('ActionButton2')
    second.layer = node.layer
    node.addChild(second)
    second.setPosition(new Vec3(PANEL_WIDTH / 2 - 44, 0, 0))
    second.addComponent(UITransform).setContentSize(new Size(72, 30))
    if (!applyCommandButton(second, 'normal', 72, 30)) {
      const secondGraphics = second.addComponent(Graphics)
      secondGraphics.fillColor = COLOR_PANEL
      secondGraphics.strokeColor = COLOR_COPPER_GOLD
      secondGraphics.lineWidth = 1
      secondGraphics.roundRect(-36, -15, 72, 30, 4)
      secondGraphics.fill()
      secondGraphics.stroke()
    }
    const secondCaption = this.addLabel(second, 'Caption', 0, 0, COLOR_TEXT, 13)
    secondCaption.string = ''
    second.active = false

    // 第三颗（B26 S11）：成员行的「设职」。同样默认不激活，由 renderRow 按行决定
    const third = new Node('ActionButton3')
    third.layer = node.layer
    node.addChild(third)
    third.setPosition(new Vec3(PANEL_WIDTH / 2 - 44, 0, 0))
    third.addComponent(UITransform).setContentSize(new Size(72, 30))
    if (!applyCommandButton(third, 'normal', 72, 30)) {
      const thirdGraphics = third.addComponent(Graphics)
      thirdGraphics.fillColor = COLOR_PANEL
      thirdGraphics.strokeColor = COLOR_COPPER_GOLD
      thirdGraphics.lineWidth = 1
      thirdGraphics.roundRect(-36, -15, 72, 30, 4)
      thirdGraphics.fill()
      thirdGraphics.stroke()
    }
    const thirdCaption = this.addLabel(third, 'Caption', 0, 0, COLOR_TEXT, 13)
    thirdCaption.string = ''
    third.active = false
    return node
  }

  /**
   * 聊天页签的频道切换条与输入行（B22 §一 1）。
   *
   * <p>两块一起建、一起显隐：**输入框是整块面板里唯一会吃掉键盘的东西**，
   * 在别的页签上还留着它，玩家在城建页里就会莫名其妙地弹出键盘。
   *
   * <p>占位期用运行时构造的 `EditBox`（不依赖编辑器资产）：它自己会补一个
   * TEXT_LABEL / PLACEHOLDER_LABEL 子节点，背景由我们自己画一块色块 ——
   * 正式输入框与键盘行为仍要在编辑器/真机里过一遍。
   */
  private buildChatControls(height: number): void {
    const container = new Node('ChatControls')
    container.layer = this.node.layer
    this.node.addChild(container)
    container.active = false
    this.chatControls = container

    // 频道切换条：页签行（159~193）之下、消息行（122 起）之上
    const top = height / 2 - PADDING
    const barY = top - HEADER_HEIGHT - ROW_HEIGHT / 2 + 14
    const startX = -(CHAT_CHANNELS.length - 1) * CHANNEL_BUTTON_WIDTH / 2
    CHAT_CHANNELS.forEach((channel, index) => {
      const node = new Node(`Channel_${channel.key}`)
      node.layer = container.layer
      container.addChild(node)
      node.setPosition(new Vec3(startX + index * CHANNEL_BUTTON_WIDTH, barY, 0))
      node.addComponent(UITransform).setContentSize(new Size(CHANNEL_BUTTON_WIDTH - 6,
        CHANNEL_BUTTON_HEIGHT))
      if (!applyCommandButton(node, 'normal', CHANNEL_BUTTON_WIDTH - 6, CHANNEL_BUTTON_HEIGHT)) {
        const graphics = node.addComponent(Graphics)
        graphics.fillColor = COLOR_PANEL
        graphics.strokeColor = COLOR_COPPER_GOLD
        graphics.lineWidth = 1
        graphics.roundRect(-(CHANNEL_BUTTON_WIDTH - 6) / 2, -CHANNEL_BUTTON_HEIGHT / 2,
          CHANNEL_BUTTON_WIDTH - 6, CHANNEL_BUTTON_HEIGHT, 5)
        graphics.fill()
        graphics.stroke()
      }
      const label = this.addLabel(node, 'Caption', 0, 0, COLOR_TEXT_DIM, 15)
      label.string = channel.text
      this.chatChannelButtons.set(channel.key, { node, label })
      node.on('touch-start', (_event: EventTouch) => this.onChatChannel?.(channel.key), this)
    })

    // 输入行：屏幕底部，左输入框右发送
    const inputY = -height / 2 + CHAT_INPUT_BOTTOM + SEND_BUTTON_HEIGHT / 2
    const inputWidth = PANEL_WIDTH - SEND_BUTTON_WIDTH - 32
    const background = new Node('ChatInputBg')
    background.layer = container.layer
    container.addChild(background)
    background.setPosition(new Vec3(-(SEND_BUTTON_WIDTH + 16) / 2, inputY, 0))
    background.addComponent(UITransform).setContentSize(new Size(inputWidth, SEND_BUTTON_HEIGHT))
    const backgroundGraphics = background.addComponent(Graphics)
    backgroundGraphics.fillColor = COLOR_PANEL
    backgroundGraphics.strokeColor = COLOR_COPPER_GOLD
    backgroundGraphics.lineWidth = 1
    backgroundGraphics.roundRect(-inputWidth / 2, -SEND_BUTTON_HEIGHT / 2, inputWidth,
      SEND_BUTTON_HEIGHT, 5)
    backgroundGraphics.fill()
    backgroundGraphics.stroke()

    const input = new Node('ChatInput')
    input.layer = container.layer
    container.addChild(input)
    input.setPosition(new Vec3(-(SEND_BUTTON_WIDTH + 16) / 2, inputY, 0))
    input.addComponent(UITransform).setContentSize(new Size(inputWidth - 16, SEND_BUTTON_HEIGHT))
    const box = input.addComponent(EditBox)
    box.placeholder = CHAT_INPUT_PLACEHOLDER
    box.inputMode = EditBox.InputMode.SINGLE_LINE
    // **必须显式设置**：真实实现的默认上限是 20 个字符，不设就会把玩家的半句话静默截断
    box.maxLength = CHAT_INPUT_MAX_LENGTH
    // EditBox 按左上角定位标签；动态 Label 的默认中心锚点会把文字推到框外。
    // 显式准备两个标签，也覆盖面板尚未激活、引擎还没生成默认标签的情况。
    const prepareInputLabel = (existing: Label | null, name: string, color: Color): Label => {
      let label = existing
      if (label === null) {
        const labelNode = input.getChildByName(name) ?? new Node(name)
        labelNode.layer = input.layer
        if (labelNode.parent !== input) input.addChild(labelNode)
        label = labelNode.getComponent(Label) ?? labelNode.addComponent(Label)
      }
      const transform = label.node.getComponent(UITransform) ?? label.node.addComponent(UITransform)
      transform.setAnchorPoint(0, 1)
      transform.setContentSize(new Size(inputWidth - 16, SEND_BUTTON_HEIGHT))
      label.node.setPosition(new Vec3(-(inputWidth - 16) / 2, SEND_BUTTON_HEIGHT / 2, 0))
      applySystemUiFont(label)
      label.fontSize = 16
      label.lineHeight = SEND_BUTTON_HEIGHT
      label.horizontalAlign = Label.HorizontalAlign.LEFT
      label.verticalAlign = Label.VerticalAlign.CENTER
      label.color = color
      label.overflow = Label.Overflow.SHRINK
      return label
    }
    box.textLabel = prepareInputLabel(box.textLabel, 'TEXT_LABEL', COLOR_TEXT)
    box.placeholderLabel = prepareInputLabel(box.placeholderLabel, 'PLACEHOLDER_LABEL', COLOR_TEXT_DIM)
    // 键盘上的"发送/回车"与右侧按钮走同一条路：单行输入里回车就是发送
    input.on(EditBox.EventType.EDITING_RETURN, () => this.sendChatDraft(), this)
    this.chatInput = box

    const send = new Node('ChatSend')
    send.layer = container.layer
    container.addChild(send)
    send.setPosition(new Vec3((PANEL_WIDTH - SEND_BUTTON_WIDTH) / 2 - 8, inputY, 0))
    send.addComponent(UITransform).setContentSize(new Size(SEND_BUTTON_WIDTH, SEND_BUTTON_HEIGHT))
    if (!applyCommandButton(send, 'normal', SEND_BUTTON_WIDTH, SEND_BUTTON_HEIGHT)) {
      const graphics = send.addComponent(Graphics)
      graphics.fillColor = COLOR_PANEL
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 1
      graphics.roundRect(-SEND_BUTTON_WIDTH / 2, -SEND_BUTTON_HEIGHT / 2, SEND_BUTTON_WIDTH,
        SEND_BUTTON_HEIGHT, 5)
      graphics.fill()
      graphics.stroke()
    }
    const sendLabel = this.addLabel(send, 'Caption', 0, 0, COLOR_TEXT, 16)
    sendLabel.string = '发送'
    send.on('touch-start', (_event: EventTouch) => this.sendChatDraft(), this)
    this.sendButton = send
  }

  /**
   * 消息行上的动作选择器（B22 §一 3）。选项由编排层给出（它才知道我拉黑过谁），这里只画和回调。
   */
  /**
   * 「设职」弹层（B26 S11）。盟主不在选项里 —— 把盟主给出去是转让那件事，
   * 一颗按钮管两种后果完全不同的操作，迟早有人误点。
   */
  showRolePicker(currentRole: string | null, onPick: (choice: RoleChoice) => void): void {
    if (this.rolePicker === null) {
      // display-name-exempt: 客户端**自己**的动作词文案，与 role_permission 表的 permissionName 撞词
      // （表里 ALLIANCE|SET_ROLE 也叫「任命职位」）。**它不是翻表**：证据见 NationPanelView.ts 里
      // 同一条豁免的说明（客户端另外 4 处权限词与表里的值不同 ⇒ 客户端写的是自己的产品文案）。
      this.rolePicker = new ChoiceOverlay(this.node, '任命职位', 560)
    }
    const options = roleChoices(currentRole)
    this.rolePicker.show(options.map((choice) => ({
      id: choice.id,
      label: choice.current ? `${choice.label}（现任）` : choice.label,
      detail: choice.detail,
    })), (id) => {
      const choice = options.find((option) => option.id === id)
      if (choice !== undefined) {
        onPick(choice)
      }
    })
  }

  showChatActionPicker(options: readonly ChatActionChoice[],
                       onPick: (choice: ChatActionChoice) => void): void {
    if (this.chatActionPicker === null) {
      this.chatActionPicker = new ChoiceOverlay(this.node, '这条消息', 620)
    }
    this.chatActionPicker.show(options, (id) => {
      const choice = options.find((option) => option.id === id)
      if (choice !== undefined) {
        onPick(choice)
      }
    })
  }

  /** 行里带的 id 是 messageId，而举报要连发信人一起交出去 —— 从最近一次聊天数据里查即可。 */
  private senderIdOf(messageId: string): string {
    for (const row of this.chatData?.messages ?? []) {
      if (row.messageId === messageId) {
        return row.senderId
      }
    }
    return ''
  }

  /** 把输入框里的文字交出去。**不清空**：清不清由组合根说了算（失败要留着让玩家重试）。 */
  private sendChatDraft(): void {
    this.onChatSend?.(this.chatInput?.string ?? '')
  }

  private addLabel(parent: Node, name: string, x: number, y: number, color: Color, fontSize: number): Label {
    const node = new Node(name)
    node.layer = parent.layer
    parent.addChild(node)
    node.addComponent(UITransform)
    node.setPosition(new Vec3(x, y, 0))
    const label = applySystemUiFont(node.addComponent(Label))
    label.string = ''
    label.color = color
    label.fontSize = fontSize
    label.horizontalAlign = Label.HorizontalAlign.CENTER
    label.verticalAlign = Label.VerticalAlign.CENTER
    return label
  }

  // ---------- 渲染 ----------

  private render(): void {
    const data = this.data
    const pool = this.rowPool
    if (data === null || pool === null) {
      return
    }
    this.renderTabs()
    this.renderChatControls()

    if (this.tab === 'chat') {
      const chat = this.chatData
      if (this.headerLabel !== null) {
        this.headerLabel.string = chat === null ? '聊天' : `聊天 · ${channelText(chat.channel)}`
      }
      if (this.hintLabel !== null) {
        // 失败原因（限流、没资格）就画在这一行上：面板里没有别的地方能承载它
        this.hintLabel.string = chat?.hintText ?? '聊天加载中…'
        this.hintLabel.color = chat?.hintIsWarning === true ? COLOR_WARNING : COLOR_TEXT_DIM
      }
      // 消息按时间升序，而**当前这一页已由编排层切好**（V15 真分页）：
      // 表现层直接画，不再自己 `slice(-N)` —— 那种打补丁的写法正是"历史消息没有入口"的成因。
      // `limit` 传 `drafts.length` ⇒ 这一层的分页器不介入（页码属于编排层，见 ChatPanel.chatPageOf）
      const drafts = chat === null ? [] : chatDrafts(chat)
      this.drawRows(drafts, drafts.length, CHAT_TOP_OFFSET)
      return
    }

    const drafts = this.draftsFor(data)
    if (this.headerLabel !== null) {
      this.headerLabel.string = this.headerText(data)
    }
    if (this.hintLabel !== null) {
      this.hintLabel.string = this.hintText(data)
      this.hintLabel.color = this.socialReddotLit() ? COLOR_WARNING : COLOR_TEXT_DIM
    }
    if (this.tab === 'rally') {
      this.drawRows(this.rallyRows(), this.rowCapacity(0), 0)
      this.setHint(this.rallyHint())
      return
    }
    this.drawRows(drafts, this.rowCapacity(0), 0)
  }

  /**
   * 一屏画得下几行：**按可视高度现算**，不写死。
   *
   * <p>写死 8 行那一版在 1280×720 的窗口里可视高只有 540，第 6 行起就压到导航条上
   * （本仓库在军队页与编队弹层各踩过一次，同一条教训）。底部让出的高度 = 8（下边距）
   * + 52（`PanelNav.BAR_HEIGHT`）+ 8（安全间隙），与 `ArmyPanelView` 用的是同一个口径。
   */
  private rowCapacity(topOffset: number): number {
    const size = view.getVisibleSize()
    const firstRowBottom = size.height / 2 - PADDING - HEADER_HEIGHT - topOffset - ROW_HEIGHT
    const room = firstRowBottom - (-size.height / 2 + 8 + 52 + 8)
    return Math.max(1, Math.min(MAX_VISIBLE_ROWS, Math.floor(room / (ROW_HEIGHT + ROW_GAP)) + 1))
  }

  /** 池化地画一批行。`topOffset` 给聊天页签上面的频道条让出位置。 */
  private drawRows(drafts: readonly RowDraft[], limit: number, topOffset: number): void {
    const pool = this.rowPool
    if (pool === null) {
      return
    }
    const size = view.getVisibleSize()
    const topY = size.height / 2 - PADDING - HEADER_HEIGHT - ROW_HEIGHT / 2 - topOffset
    // 切页再回来可能复用同一节点和目标 ID，释放前先撤销上一轮的入队和申请回调。
    this.invalidateRows()
    pool.releaseAll(this.drawnRows)
    this.drawnRows.length = 0
    this.rowActionIds.clear()

    // 装不下时以前是"最后一格换成那句『另有 N 项未显示』"—— 话说诚实了，但下面的东西**永远拿不到**，
    // 于是"功能看不见"换了件衣服回来（收口清单 #307 的科技目录就是这么被整段截到屏外的）。
    // 现在改成真分页：那一格留给翻页行（复用池化行与它的两颗按钮，不动任何布局），
    // 所以内容行少一行、但每一行都够得着。
    // 三处必须用同一个 perPage，原先各抄一遍 `Math.max(1, limit - (...))`：
    // 抄漏一处就是"共几页"与"切哪一段"对不上，翻页会翻出空白页
    const perPage = contentPerPage(drafts.length, limit)
    const pages = pageCount(drafts.length, perPage)
    this.page = clampPage(this.page, drafts.length, perPage)
    const sliceWindow = pageWindow(drafts.length, this.page, perPage)
    const shown = drafts.slice(sliceWindow.start, sliceWindow.end)
    if (pages > 1) {
      shown.push({
        title: pageNotice(this.page, pages),
        titleColor: COLOR_TEXT_DIM,
        detail: `共 ${drafts.length} 项`,
        value: '',
        actionText: '上一页',
        actionEnabled: this.page > 0,
        actionId: 'prev',
        actionKind: 'pagePrev',
        action2: {
          text: '下一页',
          enabled: this.page < pages - 1,
          id: 'next',
          kind: 'pageNext',
        },
      })
    }
    shown.forEach((draft, index) => {
      const node = pool.acquire()
      node.setPosition(new Vec3(0, topY - index * (ROW_HEIGHT + ROW_GAP), 0))
      this.drawnRows.push(node)
      this.renderRow(node, draft, index)
    })
  }

  /**
   * 频道切换条与输入组的显隐与状态。
   *
   * <p>未读数直接写在按钮上（B22 验收 2：私聊页签亮红点 + 未读数 +1）——
   * 红点是"有没有"，里那一层要的是"有几条"。
   */
  private renderChatControls(): void {
    const visible = this.tab === 'chat'
    if (this.chatControls !== null) {
      this.chatControls.active = visible
    }
    if (!visible) {
      return
    }
    const data = this.chatData
    for (const channel of CHAT_CHANNELS) {
      const item = this.chatChannelButtons.get(channel.key)
      if (item === undefined) {
        continue
      }
      const tab = data?.channelTabs.find(candidate => candidate.key === channel.key)
      const selected = tab?.selected === true
      const unread = tab?.unread ?? 0
      item.label.string = unread > 0 ? `${channel.text}（${unread}）` : channel.text
      item.label.color = selected ? COLOR_COPPER_GOLD : COLOR_TEXT_DIM
      applyCommandButton(item.node, selected ? 'hover' : 'normal', CHANNEL_BUTTON_WIDTH - 6,
        CHANNEL_BUTTON_HEIGHT)
    }
    if (this.sendButton !== null) {
      // 私聊没选对象时发送是灰的：那一次请求在结构上就缺 toPlayerId
      applyCommandButton(this.sendButton, data?.canSend === true ? 'normal' : 'disabled',
        SEND_BUTTON_WIDTH, SEND_BUTTON_HEIGHT)
    }
    this.syncChatPlaceholder()
  }

  /**
   * 把占位文案与字体**每次渲染都同步一遍**。
   *
   * <p>为什么不能只在建 `EditBox` 那一处设：`placeholderLabel` 是 EditBox 自己在
   * **onEnable 之后**才创建的，建组件那一刻它还是 null ⇒ 那一处设的 `placeholder` 与字体
   * 都落不到这个标签上，屏上留的是引擎的默认串 —— 就是一个孤零零的 `label`
   * 挂在输入框左上角（2026-09-30 的截图里能看到它，玩家也看得到）。
   * 同族的坑在 `NationPanelView` 也踩过一次（那边是 `box.placeholder = ''` 处理掉的）。
   */
  private syncChatPlaceholder(): void {
    const box = this.chatInput
    if (box === null) {
      return
    }
    const label = box.placeholderLabel
    if (label === null) {
      return
    }
    applySystemUiFont(label)
    label.fontSize = 16
    label.color = COLOR_TEXT_DIM
    if (label.string !== CHAT_INPUT_PLACEHOLDER) {
      label.string = CHAT_INPUT_PLACEHOLDER
    }
  }

  private renderTabs(): void {
    for (const [tab, label] of this.tabLabels) {
      label.color = tab === this.tab ? COLOR_COPPER_GOLD : COLOR_TEXT_DIM
      const button = this.tabButtons.get(tab)
      if (button !== undefined) {
        applyCommandButton(button, tab === this.tab ? 'hover' : 'normal', 86, 34)
      }
    }
    for (const item of TABS) {
      this.setDot(item.tab,
        this.reddot !== null && item.reddotKey !== null && this.reddot.isLit(item.reddotKey))
    }
  }

  private socialReddotLit(): boolean {
    return this.reddot?.isLit('social') === true
  }

  private setDot(tab: Tab, visible: boolean): void {
    const dot = this.tabDots.get(tab)
    if (dot !== undefined) {
      dot.node.active = visible
    }
  }

  private headerText(data: SocialData): string {
    switch (this.tab) {
      case 'squad':
        return data.squad.joined ? data.squad.title : '小队'
      case 'alliance':
        return data.alliance.joined ? data.alliance.title : '联盟'
      case 'help':
        return `互助 · ${data.helpRemainingText}`
      case 'events':
        return `社交事件 ${data.events.length} 条`
      case 'chat':
        // 聊天页签的表头在 render 里单独给（它要的是频道名，不是社交区块）
        return '聊天'
      case 'rally':
        return '集结'
    }
  }

  private hintText(data: SocialData): string {
    switch (this.tab) {
      case 'squad':
        // 没加入时那句门槛由服务端下发（创建那一行的 detail），这里不再印客户端抄的那份
        if (!data.squad.joined) {
          return ''
        }
        // 验收 1：分队身份要与小队身份并列显示，而不是把小队藏进联盟
        return data.squad.subSquadText ?? data.squad.capHint ?? ''
      case 'alliance': {
        const parts = [data.alliance.fundText, data.alliance.contributionText, data.alliance.donateText]
        return parts.filter((part) => part.length > 0).join(' · ')
      }
      case 'help':
        // 验收 6：一键帮助要跳过已帮过的，所以按钮上写的是「实际会帮到几条」
        return data.helpAllCount > 0
          ? `一键帮助全部（${data.helpAllCount} 条，已跳过帮过的）`
          : '没有可帮助的请求'
      case 'events':
        return '过期事件已置灰：三小时前的求援已经支援不上了'
      case 'chat':
        return ''
      case 'rally':
        // 集结的顶部那句由专门的方法给（提示行 > 空态 > 通用说明）
        return this.rallyHint()
    }
  }

  /**
   * 「退出与解散」那一行（B26 S3）：**两颗按钮共用一行**。
   *
   * <p>解散看权限位（服务端有 `DISBAND_SQUAD` / `DISBAND_ALLIANCE`），退出谁都能点 ——
   * 表里根本没有 LEAVE 这一位，把两条写成同一个门槛等于把想走的人关在队里。
   *
   * <p>为什么不做成两行：一屏画得下 6 行（可视高 540 实测），而联盟页已经有概况 + 三档捐献 +
   * 成员名单；再多一行就会把成员行挤出去 —— **挤掉一个看得见的功能，比省一行严重得多**。
   */
  private exitRow(scope: ExitScope): RowDraft {
    const disbandGate = gate(this.permissions, scope === 'squad' ? 'SQUAD' : 'ALLIANCE',
      scope === 'squad' ? 'DISBAND_SQUAD' : 'DISBAND_ALLIANCE')
    const isArmed = (action: ExitAction) =>
      this.armedExit !== null && this.armedExit.scope === scope && this.armedExit.action === action
    const leave = exitEntry(scope, 'leave', true, null, isArmed('leave'))
    const disband = exitEntry(scope, 'disband', true, disbandGate, isArmed('disband'))
    return {
      title: '退出与解散',
      titleColor: COLOR_TEXT,
      detail: [leave.detailText, disband.detailText].filter(text => text.length > 0).join(' · '),
      value: '',
      actionText: leave.actionText,
      actionEnabled: leave.enabled,
      actionId: 'leave',
      actionKind: 'socialExit',
      action2: {
        text: disband.actionText,
        enabled: disband.enabled,
        id: 'disband',
        kind: 'socialExit',
      },
    }
  }

  /**
   * 可申请联盟那几行（B26 S6）。一行一个联盟，那句总量说明单独占一行 ——
   * 它没有按钮，只是把"这不是全部"说清楚，免得玩家以为世界上的联盟就这几个。
   */
  private discoveryRows(): RowDraft[] {
    const rows = this.discovery.rows.map((row): RowDraft => ({
      title: row.titleText,
      titleColor: row.enabled ? COLOR_TEXT : COLOR_TEXT_DIM,
      detail: row.reason.length > 0 ? `${row.memberText} · ${row.reason}` : row.memberText,
      value: '',
      actionText: row.actionText,
      actionEnabled: row.enabled,
      actionId: row.id,
      actionKind: 'socialApply',
    }))
    return this.discovery.notice.length === 0
      ? rows
      : [...rows, infoRow(this.discovery.notice)]
  }

  /**
   * 可加入小队那几行（B26 S7）。与联盟那一段同一条形状：行 + 那句「这不是全部」。
   */
  private squadDiscoveryRows(): RowDraft[] {
    const rows = this.squadDiscovery.rows.map((row): RowDraft => ({
      title: row.titleText,
      titleColor: row.enabled ? COLOR_TEXT : COLOR_TEXT_DIM,
      detail: row.reason.length > 0 ? `${row.memberText} · ${row.reason}` : row.memberText,
      value: '',
      actionText: row.actionText,
      actionEnabled: row.enabled,
      actionId: row.id,
      actionKind: 'socialJoin',
    }))
    return this.squadDiscovery.notice.length === 0
      ? rows
      : [...rows, infoRow(this.squadDiscovery.notice)]
  }

  /**
   * 待审申请那几行（B26 S8）。一行两颗按钮：批准与拒绝都是真动作。
   * 空表也画一句「暂时没有待处理的申请」—— 不画的话，盟主分不清"没人申"和"这功能没有"。
   */
  private applicationRows(): RowDraft[] {
    if (this.applications.rows.length === 0) {
      return this.applications.notice.length === 0
        ? []
        : [infoRow(this.applications.notice)]
    }
    const rows = this.applications.rows.map((row): RowDraft => ({
      title: row.titleText,
      titleColor: COLOR_TEXT,
      detail: row.detailText,
      value: '',
      actionText: '批准',
      actionEnabled: true,
      actionId: row.id,
      actionKind: 'socialReview',
      action2: {
        text: '拒绝',
        enabled: true,
        id: row.id,
        kind: 'socialReject',
      },
    }))
    return this.applications.notice.length === 0
      ? rows
      : [...rows, infoRow(this.applications.notice)]
  }

  /**
   * 联盟科技那几行（B26 S9）。灰态原因分两条门说：职位不能研究 vs 此刻研究不动（上限/资金），
   * 混成一条会让人去捐一笔本不需要的钱。
   */
  private techRows(alliance: AllianceSection): RowDraft[] {
    const researchGate = gate(this.permissions, 'ALLIANCE', 'RESEARCH_TECH')
    return buildTechRows(alliance.techs, researchGate).map((row): RowDraft => ({
      title: row.titleText,
      titleColor: row.enabled ? COLOR_TEXT : COLOR_TEXT_DIM,
      detail: row.reason === null ? row.detailText : `${row.detailText} · ${row.reason}`,
      value: '',
      actionText: row.actionText,
      actionEnabled: row.enabled,
      actionId: row.id,
      actionKind: 'socialResearch',
    }))
  }

  private draftsFor(data: SocialData): RowDraft[] {
    switch (this.tab) {
      case 'squad':
        // 没加入时这一页此前**整块空白**（成员行是空的，别的东西也没有）：
        // 看不见功能存在，玩家会以为这个游戏没有小队
        return data.squad.joined
          ? [
            this.exitRow('squad'),
            ...memberDrafts(data.squad.members,
              gate(this.permissions, 'SQUAD', 'KICK_MEMBER'), this.transferFor('squad'), null),
          ]
          : [
            createDraft('squad', data.squad.title, this.create.squad),
            ...this.squadDiscoveryRows(),
          ]
      case 'alliance': {
        if (!data.alliance.joined) {
          return [
            createDraft('alliance', data.alliance.title, this.create.alliance),
            ...this.discoveryRows(),
          ]
        }
        const rows = allianceDrafts(data.alliance, this.permissions, this.transferFor('alliance'))
        // 插在联盟概况那一行之后、捐献与成员名单之前（名单是不定长的，固定那一行不能排在它后面）
        rows.splice(1, 0, this.exitRow('alliance'))
        // 待审申请紧跟概况行（B26 S8）：成员名单是不定长的，固定那一行不能排在它后面
        rows.splice(2, 0, ...this.applicationRows())
        // 科技目录紧跟在申请行之后（B26 S9）。**不能 push 到最后**：一屏只画得下六行，
        // 而捐献三行 + 成员若干行本来就排在后面 —— 排最后等于永远截断在屏外，
        // 这一格要修的"功能看不见"就以另一种形式回来了。
        rows.splice(2 + this.applicationRows().length, 0, ...this.techRows(data.alliance))
        return rows
      }
      case 'help':
        return helpDrafts(data.helpRows)
      case 'events':
        return eventDrafts(data.events)
      case 'chat':
        // 聊天页签的行来自聊天数据（chatDrafts），这里不会再被调到
        return []
      case 'rally':
        // 集结的行在 render 里单独画（它要的是点一下就进编队的动作，见 rallyRows）
        return []
    }
  }

  private renderRow(node: Node, draft: RowDraft, index: number): void {
    const graphics = node.getComponent(Graphics)
    if (graphics !== null) {
      graphics.clear()
      graphics.fillColor = draft.actionEnabled || draft.actionText === null
        ? (index % 2 === 0 ? COLOR_ROW : COLOR_ROW_ALT)
        : COLOR_ROW_DISABLED
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 1.5
      graphics.roundRect(-PANEL_WIDTH / 2, -ROW_HEIGHT / 2, PANEL_WIDTH, ROW_HEIGHT, 5)
      graphics.fill()
      graphics.stroke()
    }
    const title = node.children[0]?.getComponent(Label)
    const detail = node.children[1]?.getComponent(Label)
    const value = node.children[2]?.getComponent(Label)
    if (title !== undefined && title !== null) {
      title.string = draft.title
      title.color = draft.titleColor
    }
    if (detail !== undefined && detail !== null) {
      detail.string = draft.detail
    }
    if (value !== undefined && value !== null) {
      value.string = draft.value
    }

    const button = node.children[3]
    if (button === undefined) {
      return
    }
    button.off('touch-start')
    // 第二颗按钮要先处理，而且**必须在下面那句 `if (!visible) return` 之前**：
    // 行是池化复用的，概况行（没有按钮）一旦提前 return，上一行留下的那颗「转让」就还挂在屏上
    // —— 截图抓到过：联盟概况行右边凭空多出一颗转让键
    const second = node.children[4]
    const third = node.children[5]
    const hasSecond = draft.action2 !== null && draft.action2 !== undefined
    const hasThird = draft.action3 !== null && draft.action3 !== undefined
    // 三颗从右往左排：有幾颗就往前挪幾格，否则它们会叠在同一个点上（池化行复用的老毛病）
    const slots = 1 + (hasSecond ? 1 : 0) + (hasThird ? 1 : 0)
    button.setPosition(new Vec3(PANEL_WIDTH / 2 - 44 - (slots - 1) * 80, 0, 0))

    // 解绑节点无法撤回已派发的触摸。三颗成员键都只能在原页签和当次绘制上操作。
    const revision = this.rowRevision
    const tab = this.tab
    const currentMemberRow = () => revision === this.rowRevision && tab === this.tab
      && (tab === 'squad' || tab === 'alliance') && !this.staleMemberships.has(tab)
    const currentAllianceRow = () => this.tab === 'alliance' && revision === this.rowRevision
    if (third !== undefined) {
      third.off('touch-start')
      third.active = hasThird
      const thirdDraft = draft.action3 ?? null
      if (thirdDraft !== null) {
        applyCommandButton(third, thirdDraft.enabled ? 'normal' : 'disabled', 72, 30)
        const thirdCaption = third.children[0]?.getComponent(Label)
        if (thirdCaption !== undefined && thirdCaption !== null) {
          thirdCaption.string = thirdDraft.text
          thirdCaption.color = thirdDraft.enabled ? COLOR_TEXT : COLOR_TEXT_DIM
        }
        if (thirdDraft.enabled) {
          third.on('touch-start', () => {
            if (thirdDraft.kind === 'socialSetRole' && (tab !== 'alliance' || !currentMemberRow())) return
            this.dispatchRow(thirdDraft.kind, thirdDraft.id)
          }, this)
        }
      }
    }
    if (second !== undefined) {
      second.off('touch-start')
      second.setPosition(new Vec3(PANEL_WIDTH / 2 - (hasThird ? 124 : 44), 0, 0))
      second.active = hasSecond
      const secondDraft = draft.action2 ?? null
      if (secondDraft !== null) {
        applyCommandButton(second, secondDraft.enabled ? 'normal' : 'disabled', 72, 30)
        const secondCaption = second.children[0]?.getComponent(Label)
        if (secondCaption !== undefined && secondCaption !== null) {
          secondCaption.string = secondDraft.text
          secondCaption.color = secondDraft.enabled ? COLOR_TEXT : COLOR_TEXT_DIM
        }
        if (secondDraft.enabled) {
          second.on('touch-start', () => {
            if ((secondDraft.kind === 'socialExit' || secondDraft.kind === 'socialTransfer') && !currentMemberRow()) return
            if (secondDraft.kind === 'socialReject' && !currentAllianceRow()) return
            this.dispatchRow(secondDraft.kind, secondDraft.id)
          }, this)
        }
      }
    }
    const visible = draft.actionText !== null
    button.active = visible
    // 行池里的按钮数量会变，数值栏每次都按真实可见按钮的最左边界复位。
    // 联盟概况有「扩建 / 国家」两颗键，不能仍把资金尾数放在单按钮的旧位置。
    const actionLeft = Math.min(PANEL_WIDTH / 2 - PADDING,
      ...[button, second, third].filter((action): action is Node => action !== undefined && action.active)
        .map((action) => {
          const box = action.getComponent(UITransform)
          return action.position.x - (box?.width ?? 72) * (box?.anchorX ?? 0.5)
        }))
    const valueRight = Math.min(PANEL_WIDTH / 2 - 120, actionLeft - 8)
    let valueWidth = 160
    if (value !== undefined && value !== null) {
      // 先用原字号的自然宽度排版，集结倒计时带「我已加入」时也不能挤进固定窄槽缩字。
      value.overflow = Label.Overflow.NONE
      value.updateRenderData(true)
      valueWidth = Math.max(160, Math.ceil(value.node.getComponent(UITransform)?.width ?? 160))
      value.node.setPosition(new Vec3(valueRight, 0, 0))
      capWidth(value, valueWidth)
    }
    const textWidth = draft.value.length > 0
      ? Math.min(380, valueRight - valueWidth - (-PANEL_WIDTH / 2 + PADDING) - 8) : 380
    if (title !== undefined && title !== null) capWidth(title, textWidth)
    if (detail !== undefined && detail !== null) capWidth(detail, textWidth)
    if (!visible) {
      return
    }
    applyCommandButton(button, draft.actionEnabled ? 'normal' : 'disabled', 72, 30)
    const caption = button.children[0]?.getComponent(Label)
    if (caption !== undefined && caption !== null) {
      caption.string = draft.actionText
      // 置灰而不是隐藏：权限不足时玩家要看得见这个功能存在，
      // 否则他会以为整个游戏没有这个玩法
      caption.color = draft.actionEnabled ? COLOR_TEXT : COLOR_TEXT_DIM
    }
    if (!draft.actionEnabled || draft.actionId === null) {
      return
    }
    const id = draft.actionId
    const kind = draft.actionKind
    this.rowActionIds.set(node, id)
    // 行池复用时，同一支集结在重登后仍可能有相同 id，旧按钮只能操作绘制时的名单。
    const roster = kind === 'rallyJoin' || kind === 'rallyQuit' || kind === 'rallyCancel' ? this.rallyData : undefined
    button.on('touch-start', () => {
      if ((kind === 'kick' || kind === 'socialExit' || kind === 'socialTransfer') && !currentMemberRow()) return
      if (kind === 'socialJoin' && (this.tab !== 'squad' || revision !== this.rowRevision)) return
      if ((kind === 'socialApply' || kind === 'socialReview') && !currentAllianceRow()) return
      if (roster !== undefined && (this.tab !== 'rally' || roster !== this.rallyData)) return
      this.dispatchRow(kind, id)
    }, this)
  }

  /**
   * 行上两颗按钮共用的分流器（B26 S10 抽出来）。
   *
   * <p>原来第二颗按钮自己写了一套 if：只认「转让」，其余一律当成退出/解散 ——
   * 于是给它挂任何一种新动作（这一格挂的是「下一页」）都会**误发一条离队请求**。
   * 一份映射放两处用，才不会再出现"第一颗按钮能做的事第二颗要重写一遍且写歪"。
   */
  private dispatchRow(kind: RowAction, id: string): void {
        if (kind === 'chatPeer' || kind === 'friend') {
          this.onChatOpenPeer?.(id)
          return
        }
        if (kind === 'report') {
          this.onChatOpenReport?.(id)
          return
        }
        if (kind === 'chatMenu') {
          this.onChatAction?.(this.senderIdOf(id), id)
          return
        }
        if (kind === 'blocks') {
          this.onChatManageBlocks?.()
          return
        }
        if (kind === 'helpAll') {
          this.onHelpAll?.(this.data?.helpAllCount ?? 0)
          return
        }
        if (kind === 'rallyJoin') {
          this.onRallyJoin?.(id)
          return
        }
        if (kind === 'rallyQuit') {
          this.onRallyQuit?.(id)
          return
        }
        if (kind === 'rallyCancel') {
          this.onRallyCancel?.(id)
          return
        }
        if (kind === 'donate') {
          this.onDonate?.(Number(id))
          return
        }
        if (kind === 'socialCreate') {
          this.onSocialCreate?.(id === 'squad' ? 'squad' : 'alliance')
          return
        }
        if (kind === 'socialExpand') {
          this.onSocialExpand?.()
          return
        }
        if (kind === 'socialApply') {
          this.onSocialApply?.(id)
          return
        }
        if (kind === 'socialJoin') {
          this.onSocialJoin?.(id)
          return
        }
        if (kind === 'nation') {
          this.onNation?.()
          return
        }
        if (kind === 'chatOlder' || kind === 'chatNewer') {
          // **不走本地改 page**：往前翻到底要发请求拉更旧的一段，页码住在编排层。
          // 页码增量：+1 = 更早（第 0 页是最新，所以往更早是加）
          this.onChatTurnPage?.(kind === 'chatOlder' ? 1 : -1)
          return
        }
        if (kind === 'pagePrev' || kind === 'pageNext') {
          // 翻页不是玩家意图，是一次浏览：不发请求、不打埋点，只重画
          this.onCancelConfirmation?.()
          this.page = kind === 'pagePrev' ? this.page - 1 : this.page + 1
          this.render()
          return
        }
        if (kind === 'socialResearch') {
          this.onSocialResearch?.(id)
          return
        }
        if (kind === 'socialSetRole') {
          const row = this.data?.alliance.members.find(m => m.id === id)
          if (!row) return
          this.showRolePicker(row.role, choice => this.onSocialSetRole?.(id, choice.id))
          return
        }
      if (kind === 'socialTransfer') {
        // 这一条原来只写在第二颗按钮里；抽成共用分流器时必须搬过来，
        // 否则「转让」就没人处理了 —— 权限探针的 B24/B25/B26 正是这么抓红的
        this.onSocialTransfer?.(this.tab === 'squad' ? 'squad' : 'alliance', id)
        return
      }
      if (kind === 'socialReview' || kind === 'socialReject') {
          this.onSocialReview?.(id, kind === 'socialReview')
          return
        }
        if (kind === 'socialExit') {
          // 这两行只在各自那一页画出来，所以层级由当前页签给，动作由行给
          this.onSocialExit?.(this.tab === 'squad' ? 'squad' : 'alliance',
            id === 'disband' ? 'disband' : 'leave')
          return
        }
        this.onRowAction?.(kind, id, this.tab === 'alliance' ? 'alliance' : 'squad')
  }

  /**
   * 集结页签的行：展示数据由纯逻辑层组装（`game/social/RallyPanel.ts`），
   * 这里只把它的结论翻译成面板的行模型 —— 判定一处都不重复。
   */
  private rallyRows(): RowDraft[] {
    const data = this.rallyData
    if (data === null) {
      return []
    }
    const view = buildRallyPanel(data.source, data.myPlayerId)
    return view.rows.map((row) => ({
      title: row.targetText,
      titleColor: row.mine ? COLOR_COPPER_GOLD : COLOR_TEXT,
      detail: `${row.scopeText} · ${row.partyText}`,
      value: row.mine ? `${row.remainText}（我已加入）` : row.remainText,
      actionText: row.actionText,
      actionEnabled: row.action !== null,
      actionId: row.rallyId,
      actionKind: row.action === 'join' ? 'rallyJoin'
        : (row.action === 'quit' ? 'rallyQuit' : (row.action === 'cancel' ? 'rallyCancel' : 'none')),
    }))
  }

  /** 集结页签顶部那句：提示行优先，其次空态说明，最后是通用标题。 */
  private rallyHint(): string {
    const data = this.rallyData
    if (data === null) {
      return '集结列表还没拉回来'
    }
    const view = buildRallyPanel(data.source, data.myPlayerId)
    return data.notice ?? view.emptyText ?? '准备中的集结会统一出发，加入要带兵'
  }

  /** 顶部提示行（各页签共用一处写入，免得某个页签改颜色时漏掉）。 */
  private setHint(text: string): void {
    if (this.hintLabel !== null) {
      this.hintLabel.string = text
    }
  }
}

// ---------- 各页签的行组装 ----------

/**
 * 聊天页签的行。
 *
 * <p>两种形态：私聊未选对象时画**会话列表**（按对象分组 + 未读计数），其余画**消息**。
 * 消息正文放在 detail 槽而不是 title：它是长文本，而 title 是大字号，
 * 长消息在 title 里会被 SHRINK 缩到看不清（多行气泡与 ScrollView 属编辑器资产那一批）。
 */
function chatDrafts(data: ChatPanelData): RowDraft[] {
  if (data.mode === 'conversations') {
    const rows = data.conversations.map((row): RowDraft => ({
      title: row.label,
      titleColor: row.unread > 0 ? COLOR_TEXT : COLOR_TEXT_DIM,
      detail: row.unread > 0 ? `未读 ${row.unread} 条` : '已读',
      value: row.timeText,
      actionText: '打开',
      actionEnabled: true,
      actionId: row.peerId,
      actionKind: 'chatPeer',
    }))
    for (const friend of data.friends) {
      // 关注列表是**发起**私聊的入口：会话列表只有"别人先找过我"的那些人
      rows.push({
        title: friend.online ? `${friend.name} · 在线` : friend.name,
        titleColor: friend.online ? COLOR_GOOD : COLOR_TEXT,
        detail: `关注的人 · ${friend.presenceText}`,
        value: '',
        actionText: '私聊',
        actionEnabled: true,
        actionId: friend.peerId,
        actionKind: 'friend',
      })
    }
    if (data.blockedCount > 0) {
      // 解除拉黑的唯一入口：拉黑之后那个人的消息就看不见了，"再点他一条消息"是够不着的
      rows.unshift({
        title: `黑名单（${data.blockedCount}）`,
        titleColor: COLOR_TEXT_DIM,
        detail: '点开可以取消拉黑',
        value: '',
        actionText: '管理',
        actionEnabled: true,
        actionId: 'blocks',
        actionKind: 'blocks',
      })
    }
    if (rows.length === 0) {
      return [infoRow(data.emptyText)]
    }
    return rows
  }
  if (data.messages.length === 0) {
    return [infoRow(data.emptyText)]
  }
  const rows = data.messages.map((message): RowDraft => ({
    title: message.author,
    // 自己的消息用铜金：一眼能分出"我说的"和"别人说的"，而这一行没有气泡可用
    titleColor: message.mine ? COLOR_COPPER_GOLD : COLOR_TEXT,
    // 分享战报的正文里带一段给代码看的标记（[report:id]），显示时摘掉
    detail: chatMessageText(message),
    value: message.timeText,
    // 别人发的消息统一带一个动作按钮：分享战报的那条是「打开」，其余是「举报」（拉黑在它旁边一层选择里）
    actionText: message.reportId !== null ? '打开' : (message.mine ? null : '举报'),
    actionEnabled: true,
    actionId: message.reportId !== null ? message.reportId : message.messageId,
    actionKind: message.reportId !== null ? 'report' : (message.mine ? 'none' : 'chatMenu'),
  }))
  // 翻页行（V15）：**只有一面还有东西时才画** —— 一页装得下就不占那一行。
  // 页码从最新往回数，所以左键是「更早」、右键是「更新」，与其它页签的上一页/下一页方向相反。
  if (data.canOlder || data.canNewer) {
    rows.push({
      title: data.pageNotice,
      titleColor: COLOR_TEXT_DIM,
      detail: '',
      value: '',
      actionText: '更早',
      actionEnabled: data.canOlder,
      actionId: 'older',
      actionKind: 'chatOlder',
      action2: {
        text: '更新',
        enabled: data.canNewer,
        id: 'newer',
        kind: 'chatNewer',
      },
    })
  }
  return rows
}

/** 一行不可点的说明（空列表）。面板没有别的空态展示位。 */
function infoRow(text: string): RowDraft {
  return {
    title: text, titleColor: COLOR_TEXT_DIM, detail: '', value: '',
    actionText: null, actionEnabled: false, actionId: null, actionKind: 'none',
  }
}

/**
 * 「创建小队 / 创建联盟」那一行（B26 S2）。亮灰与那句原因都由服务端下发的政策决定 ——
 * 客户端不写"主城 5 级"这类门槛，抄一份就会在表改动的那天变成假话。
 */
function createDraft(scope: CreateScope, sectionTitle: string, entry: CreateEntry): RowDraft {
  return {
    title: sectionTitle,
    titleColor: COLOR_TEXT_DIM,
    detail: entry.detailText,
    value: '',
    actionText: entry.actionText,
    actionEnabled: entry.enabled,
    actionId: scope,
    actionKind: 'socialCreate',
  }
}

/**
 * 行内 detail 的拼接：去空、**并且去重**。踢人与转让两道门用的是同一句话
 * （「你当前的职位不能做这件事」），不去重就会在行里连写两遍 —— 玩家读到第二遍会以为
 * 界面坏了，而这两颗按钮的权限码其实是两回事。
 */
function dedupe(parts: readonly (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const part of parts) {
    if (part !== null && part !== undefined && part.length > 0 && !out.includes(part)) {
      out.push(part)
    }
  }
  return out
}

function memberDrafts(members: readonly SocialMemberRow[], kickGate: Gate,
                      transfer: (memberId: string) => ExitEntry,
                      setRole: Gate | null): RowDraft[] {
  return members.map((member): RowDraft => {
    const transferEntry = transfer(member.id)
    return {
      title: `${member.name} · ${member.roleText}`,
      // 不活跃的成员标灰：盟主/队长据此决定要不要补人，
      // 而一个挂名不上线的成员提供不了任何庇护（B10 关键设计点 2）
      titleColor: member.inactive ? COLOR_TEXT_DIM : COLOR_TEXT,
      detail: dedupe([member.powerText, member.activeText, member.squadText,
        member.contributionText, kickGate.reason, transferEntry.detailText]).join(' · '),
      value: '',
      actionText: '踢出',
      // 能不能踢由服务端下发的权限列表裁决（验收 4）。
      // 置灰而不是隐藏：看不见「踢人」这个功能存在，玩家会以为游戏根本没有它；
      // 灰的时候把"为什么不行"写在 detail 上，否则只剩一个点不动的按钮
      actionEnabled: kickGate.allowed,
      actionId: member.id,
      actionKind: 'kick',
      // 转让挂在成员行上（B26 S4）：目标就是这一行的人，不需要再开一个选人弹层
      action2: {
        text: transferEntry.actionText,
        enabled: transferEntry.enabled,
        id: member.id,
        kind: 'socialTransfer',
      },
      // 第三颗（B26 S11）：只有联盟侧有 SET_ROLE 这一位，小队侧传 null 就不画。
      // 灰不灰仍由服务端那份权限码说，客户端不自己按职位推。
      // 没有第三颗时**不给这个键**（`exactOptionalPropertyTypes` 会拦显式 undefined，
      // 而池化行按"有没有这个键"决定画不画）
      ...(setRole === null ? {} : {
        action3: {
          text: '设职',
          enabled: setRole.allowed,
          id: member.id,
          kind: 'socialSetRole' as RowAction,
        },
      }),
    }
  })
}

function allianceDrafts(alliance: AllianceSection, permissions: PermissionState,
                        transfer: (memberId: string) => ExitEntry): RowDraft[] {
  const out: RowDraft[] = []
  if (!alliance.joined) {
    return out
  }
  // 扩建挂在概况行的按钮上（B26 S5）：它花的是联盟资金、不改成员，所以不需要"两下才算数"，
  // 与捐献同一条纪律；能不能扩看 EXPAND_CAPACITY 那一位，由服务端下发
  const expandGate = gate(permissions, 'ALLIANCE', 'EXPAND_CAPACITY')
  out.push({
    title: `${alliance.levelText} · ${alliance.memberText}`,
    titleColor: COLOR_COPPER_GOLD,
    detail: [alliance.territoryText, alliance.myRoleText, alliance.expandText, expandGate.reason]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(' · '),
    value: alliance.fundText,
    actionText: '扩建',
    actionEnabled: expandGate.allowed,
    actionId: 'expand',
    actionKind: 'socialExpand',
    // 「国家」入口挂在**概况行的第二颗键**上（V13-S1）。
    //
    // **为什么不单开一行**：那是实测出来的代价。联盟页一屏 7 格（`rowCapacity(0)` 按可视高现算），
    // 而小联盟「概况 + 退出 + 三档捐献 + 两名成员」正好占满 7 格、没有翻页行。
    // 单开一行就把它顶成 8 行 ⇒ 出现翻页行、真成员行落到第 2 页 ——
    // 「踢出 / 设职 / 转让」三颗按钮当场从屏上消失（`verify-social-permission-runtime`
    // 的 B5/B6/I1 红的就是这个：探针只读画出来的行，它不翻页）。
    // 拿**已有功能的可见性**去换一个新入口，方向反了。
    //
    // 挂这里语义也顺：概况行本来就是"这个盟是什么、能对它做什么"，入籍正是联盟层级的决定。
    action2: {
      text: '国家',
      enabled: true,
      id: 'nation',
      kind: 'nation',
    },
  })
  // 捐献三档：档位用完了就不摆按钮，摆了点了只会看到报错
  const tierNames = ['免费捐献', '资源捐献', '金币捐献']
  const donateGate = gate(permissions, 'ALLIANCE', 'DONATE')
  alliance.donateTiersAvailable.forEach((tier) => {
    out.push({
      title: tierNames[tier] ?? `捐献档位 ${tier}`,
      titleColor: COLOR_TEXT,
      detail: donateGate.reason === null
        ? '资金与贡献值同步增加（验收 8）'
        : `资金与贡献值同步增加 · ${donateGate.reason}`,
      value: '',
      // display-name-exempt: 同上（客户端自己的动作词文案，与表里 ALLIANCE|DONATE 撞词）。
      actionText: '捐献',
      actionEnabled: donateGate.allowed,
      actionId: String(tier),
      actionKind: 'donate',
    })
  })
  const mayKick = gate(permissions, 'ALLIANCE', 'KICK_MEMBER')
  for (const member of alliance.members) {
    out.push(...memberDrafts([member], mayKick, transfer,
      gate(permissions, 'ALLIANCE', 'SET_ROLE')))
  }
  return out
}

function helpDrafts(rows: readonly HelpRow[]): RowDraft[] {
  const out: RowDraft[] = rows.map((row): RowDraft => ({
    title: row.title,
    titleColor: row.alreadyHelped ? COLOR_TEXT_DIM : COLOR_TEXT,
    detail: `${row.detail} · ${row.countdownText}`,
    value: '',
    actionText: '帮助',
    // 已帮过的置灰：一键帮助会跳过它，单独点也不该重复消耗每日额度
    actionEnabled: !row.alreadyHelped,
    actionId: row.requestId,
    actionKind: 'help' as RowAction,
  }))
  // 「一键帮助全部」固定在最后一行（验收 6）
  out.push({
    title: '一键帮助全部',
    titleColor: COLOR_GOOD,
    detail: '跳过已帮过的，用满今日剩余额度',
    value: '',
    actionText: '全部',
    actionEnabled: out.some((row) => row.actionEnabled),
    actionId: 'all',
    actionKind: 'helpAll',
  })
  return out
}

function eventDrafts(events: readonly EventRow[]): RowDraft[] {
  return events.map((event): RowDraft => ({
    title: event.title,
    // 验收 12：过期事件置灰且不可跳转。三小时前的求援点进去只会看到一片废墟
    titleColor: event.expired ? COLOR_TEXT_DIM : COLOR_WARNING,
    detail: [event.body, event.timeText, event.coordText]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(' · '),
    value: '',
    actionText: event.expired ? null : '前往',
    actionEnabled: !event.expired,
    actionId: event.eventId,
    actionKind: 'event' as RowAction,
  }))
}
