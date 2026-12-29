/**
 * 职责：聊天页签的展示数据组装（B22 §一 1）—— 四个频道、私聊会话列表、未读计数、
 *      本地保留上限。引擎无关，可在 node:test 里直接驱动。
 * 依赖：生成的协议类型。
 *
 * <p><b>判定仍然一条都不做</b>（与 SocialPanel 同一条纪律）：频道资格（未入盟不能发联盟频道）
 * 由服务端 `requireChannelKey` 裁决，客户端只把失败原因翻成可读文本（{@link chatFailureText}）。
 * 本地先拦一次的代价是要在客户端存一份"我有没有联盟"的副本，副本过期时玩家会被自己的客户端
 * 挡住一次本来合法的发言 —— 而这类失败两边都不会报错。
 *
 * <p><b>未读的唯一来源是服务端事件</b>（C23）：私聊推送与离线补偿共用同一个对象，
 * `relatedId` 就是发信人 id、`title` 里带昵称。客户端按发信人分组、数条数，
 * 打开会话时走 `/social/ackEvents` 消账；不自己记第二本"读过没有"的账 ——
 * 两本账一旦不同步，症状是红点永远亮着或永远不亮，而两边都没有报错。
 *
 * <p>**事件不带正文是刻意设计**（收口清单 #23）：推送只是"有人找你"的信标，
 * 正文的家是 `/chat/list`。所以本模块只拿事件做未读账，一个字的正文都不从事件里取。
 */

import { channelText, socialPlayerName } from './SocialPanel'
import { contentPerPage, pageCount } from '../ui/PanelPaging'
import type {
  ChatChannel, ChatMessageView, FriendView, SocialEventView,
} from '../../net/generated/SocialProtocol'

/**
 * 客户端每个频道本地保留的历史条数上限 —— **服务端下发**，不是客户端写死的一份。
 *
 * <p><b>为什么必须下发</b>：这个数住在 `global.json`（`CHAT_LOCAL_HISTORY_MAX`），
 * 而**客户端没有配置表加载器**（`global.json` 不进包，客户端只有生成的类型、没有表数据）
 * ⇒ 客户端拿不到表。写死一份的后果分两种：
 * <ul>
 *   <li><b>作为请求的 limit 发出</b>（`AppRoot` 拉历史时）：**无害** ——
 *       服务端会再夹一次（`SocialAppService` 的 `Math.min(..., CHAT_LOCAL_HISTORY_MAX)`），
 *       客户端发大了也越不过服务端。</li>
 *   <li><b>作为本地缓存的丢弃上限</b>（`mergeChatHistory` 的 cap）：**有害** ——
 *       这一处**没有服务端兜底**，客户端缓存留多少条完全由客户端自己那份数决定。
 *       表里 200→100 那一改，客户端仍然留 200 条（内存多一倍、屏上翻得更远），
 *       而**没有任何测试会红**（断言钉的是同一份硬编码）。</li>
 * </ul>
 *
 * <p>⇒ 结论：<b>能被服务端兜住的那一处不必改，被兜不住的那一处必须改</b>。
 * 所以本笔把「本地缓存上限」改成服务端下发（`ChatListResp.historyCap`），
 * 而**请求里的 limit 照旧发**（它会被服务端夹，发什么都不越界 —— 那是既有的、正确的行为）。
 *
 * <p><b>这个兜底值为什么还在</b>：服务端还没回第一页时（首帧、或拉历史失败），
 * 客户端总得有个数可用 —— 那时用服务端**上一次**下发的值；一次都没有时用这个兜底值。
 * 它**不是「抄表」**：它会被服务端的值覆盖，而抄表是永远不覆盖。
 * 两者的区别在 `ChatPanel.test.ts` 那条用例里钉着。
 */
// numeric-copy-exempt: 这是「先发后覆盖」里的兜底默认值 —— 服务端下发的 historyCap 一到就被覆盖
// （AppRoot 按 outcome.data.historyCap 传进 mergeChatHistory），而抄表是永远不覆盖。
// 两者由 `AppRoot.test.ts` 那条「本地缓存留多少条用服务端下发的 historyCap」用例钉着。
export const CHAT_LOCAL_HISTORY_FALLBACK_MAX = 200

/**
 * 聊天一屏**最多**画几行（容量，不是每页行数）。
 *
 * <p>与其它页签同一条口径：装不下时最后一格留给翻页行，内容行少一行
 * （走 `contentPerPage`，与其它页签共用同一个算式）。所以
 * {@link CHAT_PAGE_ROWS} 是"容量 5"，而真正每页几条由 `contentPerPage(总数, 5)` 现算 ——
 * **5 条消息 + 1 行翻页 = 6 行塞不下**，会把翻页行压到输入行上
 * （2026-09-30 的截图抓到的，当时探针 33 条全绿：判据只看了文字，没看它们在哪一行）。
 *
 * <p>可视高从 V15 之前就是写死的 5；本格只把它从视图挪到这里，换的是**外面那层真分页**。
 */
export const CHAT_PAGE_ROWS = 5

/**
 * 「更早」一次向服务端要多少条。
 *
 * <p>**与 {@link CHAT_LOCAL_HISTORY_FALLBACK_MAX} 是两个数，别合并**：200 是本地缓存上限
 * （`global.CHAT_LOCAL_HISTORY_MAX`，超出丢最旧），这里是"往前翻一屏要补多少"。
 * 取 20 = 4 屏的量：翻 4 次才发一枪，而弱网下多一次往返就是多一次超时机会。
 */
// numeric-copy-exempt: 这是**交互节奏**（往前翻一屏补多少条），不是表值的副本 ——
// 它的注释自己写着「与本地缓存上限是两个数，别合并」：本地缓存上限是 200（表里的行），
// 这里是「翻 4 次才发一枪」的取舍。两者语义不同，合并就是丢信息。
export const CHAT_FETCH_OLDER = 20

/**
 * 输入框的字符上限。**必须显式设置**：`EditBox` 的默认上限是 20 个字符，
 * 不设置就等于把玩家的半句话静默截断；服务端今天只有"非空 + 内容送检"，没有长度上限。
 */
export const CHAT_INPUT_MAX_LENGTH = 200

/** 服务端错误码（`ErrorCode.java`）。只用它决定文案语气，不做任何分支判定。 */
export const SOCIAL_CHAT_RATE_LIMITED = 10044

/** 四个频道与展示名。顺序即页签顺序：世界在最前（陌生人能被发现），私聊在最后（最私密的一层）。 */
export const CHAT_CHANNELS: ReadonlyArray<{ readonly key: ChatChannel; readonly text: string }> = [
  { key: 'WORLD', text: '世界' },
  { key: 'ALLIANCE', text: '联盟' },
  { key: 'SQUAD', text: '小队' },
  { key: 'PRIVATE', text: '私聊' },
]

/** 本地历史的分桶键。私聊按会话（双方 id 拼），其余按频道。 */
export function chatKey(channel: ChatChannel, peerId: string | null): string {
  return channel === 'PRIVATE' ? `PRIVATE:${peerId ?? ''}` : channel
}

/** 一条消息行。 */
export interface ChatMessageRow {
  readonly messageId: string
  /**
   * 发信人 id。举报与拉黑都要连人一起交出去（B22 §一 3），
   * 而面板行里带的 id 是消息 id —— 两件事都得有，所以这里显式带上。
   */
  readonly senderId: string
  /** 自己发的写「我」—— 每一行都重复一遍自己的昵称是噪音 */
  readonly author: string
  readonly mine: boolean
  readonly content: string
  /**
   * 这条消息分享了一份战报（B22 §一 2）⇒ 行上要能点开回放。
   * 正文里的标记由服务端拟（`BattleReportService.shareText`），解析只此一处。
   */
  readonly reportId: string | null
  /** 「12:07」；不是今天的补上「9-17 12:07」 */
  readonly timeText: string
}

/**
 * 一条关注（B22 §一 4）。**它是私聊的发起入口**：会话列表只列出"有人给我发过私信"的人，
 * 想主动找谁说话，就得先关注他 —— 这也是 S1 里刻意留给这一块的那半件事。
 */
export interface FriendRow {
  readonly peerId: string
  readonly name: string
  readonly online: boolean
  /** 「在线」/「3 小时前」 */
  readonly presenceText: string
}

/** 一个私聊会话。 */
export interface ChatConversationRow {
  readonly peerId: string
  /** 已知昵称；还不知道时退回事件标题（「X 给你发来一条私信」），打开一次后就会变成昵称 */
  readonly label: string
  readonly unread: number
  readonly timeText: string
}

/** 组装聊天页签所需的全部输入。 */
export interface ChatViewInput {
  readonly channel: ChatChannel
  readonly peerId: string | null
  readonly messages: readonly ChatMessageView[]
  /** 未读社交事件（`/social/summary` 的 events + 推送追加的那些） */
  readonly events: readonly SocialEventView[]
  readonly myPlayerId: string | null
  /** 已学到的昵称。没有它时会话行只能显示事件标题 */
  readonly peerNames: ReadonlyMap<string, string>
  readonly offsetMs: number
  readonly localNow: number
  /**
   * 成功发送的累计次数。面板只看它有没有变：变了就说明"刚才那条发出去了"，于是清空输入框。
   * 失败时这个数不动，玩家打的字留着（重打一遍是最烦人的那种失败）。
   */
  readonly sentSeq: number
  /** 上一次失败的可读原因（限流、没资格…）。成功一次或切换频道后由调用方清空 */
  readonly notice: string | null
  /**
   * 我拉黑了几个（B22 §一 3）。**大于 0 时私聊列表顶部多一行「黑名单」**：
   * 拉黑之后那个人的消息就看不见了，而"解除拉黑"的入口只能在这里 ——
   * 只靠"再点他一条消息"是够不着的（那条消息已经不在屏幕上了）。
   */
  readonly blockedCount: number
  /** 我关注的人，最近关注的在前（服务端给的顺序） */
  readonly friends: readonly FriendView[]
  /**
   * 当前页（0 = 最新那一页）。**住在编排层**：往前翻到底要去拉更旧的一段，
   * 而那是一次网络动作 —— 页码不能由一个只会重画的视图持有。
   */
  readonly page: number
  /** 服务端上一次回的 `hasMore`（还能不能往更早翻）。 */
  readonly hasMoreOlder: boolean
  /** 首屏不足一页时记录已经看过的条数，补包后不移动这条分界。 */
  readonly firstRows?: number
}

/** 聊天页签的展示数据。 */
export interface ChatPanelData {
  readonly channel: ChatChannel
  readonly channelTabs: ReadonlyArray<{
    readonly key: ChatChannel
    readonly text: string
    readonly selected: boolean
    readonly unread: number
  }>
  /** 私聊且未选中会话 ⇒ 'conversations'（画会话列表），其余 ⇒ 'messages' */
  readonly mode: 'messages' | 'conversations'
  /**
   * **当前这一页**的消息行（已按 `page` 切好，升序）。表现层直接画，不再自己 slice ——
   * 原先那句 `drafts.slice(-CHAT_VISIBLE_ROWS)` 正是"历史没有入口"的成因（V15）。
   */
  readonly messages: readonly ChatMessageRow[]
  /** 页码与总页数（`page` 0 = 最新那一页）。 */
  readonly page: number
  readonly pages: number
  /** 本地缓存里一共几条（翻页行的「共 N 条」）。 */
  readonly totalMessages: number
  readonly canOlder: boolean
  readonly canNewer: boolean
  /** 「共 37 条 · 第 2/8 页（第 1 页最新）」；只有一页时为空串（不占一行）。 */
  readonly pageNotice: string
  readonly conversations: readonly ChatConversationRow[]
  readonly peerId: string | null
  readonly peerLabel: string | null
  /** 我拉黑了几个（>0 时私聊列表多一行「黑名单」入口） */
  readonly blockedCount: number
  /** 我关注的人（私聊页用来发起会话） */
  readonly friends: readonly FriendRow[]
  /** 原样带过去给面板比对（见 {@link ChatViewInput.sentSeq}） */
  readonly sentSeq: number
  /** 输入行提示 */
  readonly hintText: string
  /** true ⇒ 按告警色画（失败原因），false ⇒ 常规说明 */
  readonly hintIsWarning: boolean
  readonly canSend: boolean
  readonly emptyText: string
}

/** 合并一段历史：按 messageId 去重、按时间升序、超出上限丢最旧。 */
export function mergeChatHistory(existing: readonly ChatMessageView[],
                                 incoming: readonly ChatMessageView[],
                                 cap: number = CHAT_LOCAL_HISTORY_FALLBACK_MAX,
                                 older = false): ChatMessageView[] {
  const byId = new Map<string, ChatMessageView>()
  // 同毫秒不能按 ID 重排，首条还要用作下一次请求的游标。旧包先占位，再由新回包覆盖内容。
  if (older) {
    for (const message of incoming) byId.set(message.messageId, message)
  }
  for (const message of existing) {
    byId.set(message.messageId, message)
  }
  // 新到的覆盖旧的：同一条消息重复下发时以最新一次为准（服务端是唯一写方，两者应当相同）
  for (const message of incoming) {
    byId.set(message.messageId, message)
  }
  // Array.from 而不是 [...byId.values()]：Cocos 的转译（SWC loose）把 iterable 的 spread 编成
  // `[].concat(map.values())`，运行时得到的是"装着迭代器的一元数组" —— 于是排序/映射全都对着
  // 迭代器做，症状是面板整个画不出来（而 node:test 用 tsc 编译、真展开，测试全绿）。
  // 同一条纪律见 `game/store/Store.ts`（那里踩过一次 Set 的同一个坑）
  const all = Array.from(byId.values()).sort((a, b) => a.sentAt - b.sentAt)
  return all.length <= cap ? all : all.slice(all.length - cap)
}

/** 未读的私聊事件。`relatedId` 就是发信人 id（C23 的两个调用点都这么写）。 */
export function unreadPrivateMessages(events: readonly SocialEventView[]): SocialEventView[] {
  return events.filter((event) => event.type === 'PRIVATE_MESSAGE' && event.relatedId !== null)
}

/**
 * 未读私信的条数。
 *
 * <p>服务端对同一个发信人只留一条未读（3 小时窗口内连发不叠加），所以这个数
 * 基本等于「有几个会话在等你回话」；但过期的旧未读仍计在内 —— 判据与红点叶
 * `social/events` 完全一致（那个叶也是"有任何未读事件就亮"），
 * 两边口径不同的话会立刻表现成"红点亮着而计数为零"。
 *
 * <p>自己发给自己的事件服务端根本不发（`notifyPrivateMessage` 第一行就挡了），
 * 这里仍然按 `myPlayerId` 滤一次：徽标数必须等于会话列表里各行之和，
 * 两条路径各一套口径就会在某个边缘上分叉（分叉的样子是徽标 4、点进去 3 个会话）。
 */
export function chatUnreadCount(events: readonly SocialEventView[], myPlayerId: string | null): number {
  return unreadPrivateMessages(events).filter((event) => event.relatedId !== myPlayerId).length
}

/** 打开某个私聊会话时要消账的事件 id：只消这一个发信人的，别把别人的未读一起清了。 */
export function ackablePrivateEventIds(events: readonly SocialEventView[], peerId: string): string[] {
  return unreadPrivateMessages(events)
    .filter((event) => event.relatedId === peerId)
    .map((event) => event.eventId)
}

/**
 * 会话列表：按发信人分组、数未读、按最近一条排序。
 *
 * <p>昵称优先用已学到的（打开过一次会话就从消息里学到了），学不到时**退回事件标题**
 * 而不是解析标题里的昵称 —— 标题是给人读的句子（「X 给你发来一条私信」），
 * 按分隔符切一遍就等于把展示文案当协议用，文案一改就静默错位。
 */
export function chatConversations(events: readonly SocialEventView[],
                                 peerNames: ReadonlyMap<string, string>,
                                 myPlayerId: string | null,
                                 offsetMs: number,
                                 localNow: number): ChatConversationRow[] {
  const nowServer = localNow + offsetMs
  const byPeer = new Map<string, { unread: number, lastAt: number, title: string }>()
  for (const event of unreadPrivateMessages(events)) {
    const peerId = event.relatedId
    if (peerId === null || peerId === myPlayerId) {
      continue
    }
    const current = byPeer.get(peerId)
    if (current === undefined) {
      byPeer.set(peerId, { unread: 1, lastAt: event.occurredAt, title: event.title })
    } else {
      current.unread += 1
      current.lastAt = Math.max(current.lastAt, event.occurredAt)
    }
  }
  // 同上：entries() 是迭代器，必须走 Array.from（spread 会被编成 [].concat，拿不到元素）
  return Array.from(byPeer.entries())
    .sort((a, b) => b[1].lastAt - a[1].lastAt || a[0].localeCompare(b[0]))
    .map(([peerId, item]): ChatConversationRow => ({
      peerId,
      label: peerNames.get(peerId) ?? item.title,
      unread: item.unread,
      timeText: clockText(item.lastAt, nowServer),
    }))
}

/** 消息行。 */
export function buildChatMessages(messages: readonly ChatMessageView[], myPlayerId: string | null,
                                  nowServer: number): ChatMessageRow[] {
  return messages.map((message): ChatMessageRow => ({
    messageId: message.messageId,
    senderId: message.senderId,
    author: message.senderId === myPlayerId ? '我' : message.senderName,
    mine: message.senderId === myPlayerId,
    content: message.content,
    reportId: parseSharedReport(message.content),
    timeText: clockText(message.sentAt, nowServer),
  }))
}

/**
 * 一页装几条内容。**与其它页签共用 `contentPerPage`**：装不下时最后一格让给翻页行 ——
 * 两处各算一遍就是"共几页"与"切哪一段"对不上，翻页会翻出空白页（本仓记过一次）。
 */
export function chatContentPerPage(total: number, capacity: number = CHAT_PAGE_ROWS): number {
  return contentPerPage(total, capacity)
}

/** 一段本地历史共几页。**与 {@link chatPageOf} 用同一个 perPage**，抄一份就会分叉。 */
export function chatPageCount(total: number, capacity: number = CHAT_PAGE_ROWS, firstRows = 0): number {
  const size = chatContentPerPage(firstRows ? capacity + 1 : total, capacity)
  return firstRows ? pageCount(total + size - firstRows, size) : pageCount(total, size)
}

/** 聊天的一页。 */
export interface ChatPageView {
  /** 这一页的消息行，**升序**（面板从上往下画）。 */
  readonly rows: readonly ChatMessageRow[]
  /** 页码。**0 = 最新那一页**（与其它页签相反，理由见 {@link chatPageOf}）。 */
  readonly page: number
  readonly pages: number
  /** 还能往前翻（本地还有更旧的，或服务端说 `hasMore`）。 */
  readonly canOlder: boolean
  /** 还能往新翻（当前不在最新那一页）。 */
  readonly canNewer: boolean
  /** 「共 37 条 · 第 2/8 页（第 1 页最新）」 */
  readonly noticeText: string
  /** 这一屏对应的本地窗口，给"最旧一条"的游标用。 */
  readonly start: number
  readonly end: number
}

/**
 * 把一段本地历史切成一页。
 *
 * <p><b>页码从最新往回数</b>（0 = 最新那一页），这与其它页签的正序分页**刻意相反**：
 * 聊天要看的永远是"最新的几条"，所以每次打开、每发一条、每换一个频道都必须落在第 0 页。
 * 若沿用正序（0 = 最早），打开聊天会先给人看三小时前的那几句 —— 而"自己刚发的消息不出现"
 * 这个缺陷在本仓已经被探针逮过一次（原先靠 `drafts.slice(-5)` 打补丁）。
 *
 * <p>`canOlder` 把 `hasMoreOlder` 也算进去：本地窗口翻到头但服务端还有更旧的，
 * 那颗「更早」必须继续亮着（点它才去拉下一段），否则玩家会以为历史就这么多。
 */
export function chatPageOf(messages: readonly ChatMessageView[], myPlayerId: string | null,
                           nowServer: number, page: number, hasMoreOlder: boolean,
                           capacity: number = CHAT_PAGE_ROWS, firstRows = 0): ChatPageView {
  const total = messages.length
  // 每页几条由**容量**现算：装不下时为翻页行让出一格（见 CHAT_PAGE_ROWS 的说明）
  const size = chatContentPerPage(firstRows ? capacity + 1 : total, capacity)
  const pages = chatPageCount(total, capacity, firstRows)
  const safe = Math.max(0, Math.min(page, pages - 1))
  // 只给首屏的空位留空间。用实际首屏宽度倒推后续页，不让新消息行挤进已经读过的页。
  const end = safe === 0 ? total : total - (firstRows || size) - (safe - 1) * size
  const start = Math.max(0, end - (safe === 0 && firstRows ? firstRows : size))
  // 一句话说不清"第几页"与"还剩多少"：行数会被那一格让位改掉，所以每页几条也报出来
  const perPageText = pages > 1 ? ` · 每页 ${size} 条` : ''
  return {
    rows: buildChatMessages(messages.slice(start, end), myPlayerId, nowServer),
    page: safe,
    pages,
    canOlder: safe < pages - 1 || hasMoreOlder,
    canNewer: safe > 0,
    noticeText: total === 0
      ? ''
      : `共 ${total} 条${perPageText} · 第 ${safe + 1}/${pages} 页（第 1 页最新）`,
    start,
    end,
  }
}

/**
 * 从正文里认出"分享了一份战报"，返回被分享的战报 id（不是分享就返回 null）。
 *
 * <p><b>认的是结尾的结构化标记</b> `[report:<id>]`，不是前缀文案：前缀是给人读的
 * （「分享了战报：对手名」），改一个词不该让入口消失。服务端那侧是唯一的生产者
 * （`BattleReportService.shareText`），两边的约定写在 Schema 的 `ReportShareReq` 注释里。
 *
 * <p>标志串**必须完整占一个词**（前后是空白或串首尾），否则一句普通发言里恰好写到
 * `[report:x]` 也会长出按钮；而按钮点下去会去拉一份不存在的战报（回 5005）。
 * 解析失败不抛错：聊天记录是玩家自己的话，认不出就当普通消息。
 */
export function parseSharedReport(content: string): string | null {
  const matched = /(?:^|\s)\[report:([A-Za-z0-9_]+)\](?=\s|$)/.exec(content)
  return matched === null ? null : (matched[1] ?? null)
}

/** 消息行要显示的文字：把结尾的结构化标记摘掉（它是给代码看的，给人看的是前缀那句）。 */
export function chatMessageText(row: ChatMessageRow): string {
  if (row.reportId === null) {
    return row.content
  }
  return row.content
    .replace(/(?:^|\s)\[report:[A-Za-z0-9_]+\](?=\s|$)/, '')
    .trim()
}

/**
 * 失败原因的可读文本。
 *
 * <p>限流是唯一需要加工语气的一类：服务端的 detail 是「同一句话 X 秒后才能再发」，
 * 原样甩出去像报错，而 B22 要的是"慢一点"这样的提示。其余错误原样透出 ——
 * 服务端的 detail 已经把"哪一件事、下一步怎么办"写清楚了，再包一层只会丢信息。
 */
export function chatFailureText(code: number, detail: string | null, msg: string): string {
  const base = detail !== null && detail.trim() !== '' ? detail : msg
  return code === SOCIAL_CHAT_RATE_LIMITED ? `慢一点：${base}` : base
}

/** 组装聊天页签。 */
export function buildChatPanel(input: ChatViewInput): ChatPanelData {
  const conversations = chatConversations(input.events, input.peerNames, input.myPlayerId,
    input.offsetMs, input.localNow)
  const unreadTotal = chatUnreadCount(input.events, input.myPlayerId)
  const channelTabs = CHAT_CHANNELS.map((item) => ({
    key: item.key,
    text: item.text,
    selected: item.key === input.channel,
    // 只有私聊有推送与未读账（C23）：另外三个频道没有推送来源，
    // 数一个客户端不知道的数只会得到一个永远不变的假徽标
    unread: item.key === 'PRIVATE' ? unreadTotal : 0,
  }))
  const conversationsMode = input.channel === 'PRIVATE' && input.peerId === null
  const peerLabel = input.peerId === null ? null : (input.peerNames.get(input.peerId) ?? null)
  const pageView = conversationsMode
    ? null
    : chatPageOf(input.messages, input.myPlayerId, input.localNow + input.offsetMs,
      input.page, input.hasMoreOlder, CHAT_PAGE_ROWS, input.firstRows)
  return {
    channel: input.channel,
    channelTabs,
    mode: conversationsMode ? 'conversations' : 'messages',
    messages: pageView === null ? [] : pageView.rows,
    page: pageView === null ? 0 : pageView.page,
    pages: pageView === null ? 1 : pageView.pages,
    totalMessages: input.messages.length,
    canOlder: pageView !== null && pageView.canOlder,
    canNewer: pageView !== null && pageView.canNewer,
    pageNotice: pageView === null ? '' : pageView.noticeText,
    conversations,
    peerId: input.peerId,
    peerLabel,
    blockedCount: input.blockedCount,
    friends: input.friends.map((friend): FriendRow => ({
      peerId: friend.playerId,
      name: socialPlayerName(friend.playerId, friend.name),
      online: friend.online,
      // 在线状态就是"现在能不能聊上"：绿点说在线，离线说多久没来
      presenceText: friend.online ? '在线' : agoTextOf(friend.lastSeenAt, input.localNow + input.offsetMs),
    })),
    sentSeq: input.sentSeq,
    hintText: input.notice ?? idleHint(input.channel, peerLabel),
    hintIsWarning: input.notice !== null,
    // 私聊没选对象时发送在结构上就缺一个必需字段（service 端的 requireChannelKey 会回 10046），
    // 这里不让它发出去；其余频道的资格由服务端裁决，客户端不预判
    canSend: input.channel !== 'PRIVATE' || input.peerId !== null,
    // 未知回退标签自带“频道”，拼接前去掉这个后缀，避免重复。
    emptyText: conversationsMode
      ? '还没有人给你发过私信'
      : `还没有${channelText(input.channel).replace(/频道$/, '')}频道的消息`,
  }
}

function agoTextOf(at: number, nowServer: number): string {
  if (at === 0) return '活跃时间未知'
  const ago = Math.max(0, nowServer - at)
  if (ago < 60_000) {
    return '刚刚来过'
  }
  const minutes = Math.floor(ago / 60_000)
  if (minutes < 60) {
    return `${minutes} 分钟前`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return `${hours} 小时前`
  }
  return `${Math.floor(hours / 24)} 天前`
}

function idleHint(channel: ChatChannel, peerLabel: string | null): string {
  switch (channel) {
    case 'PRIVATE':
      return peerLabel === null ? '从会话列表选一位再说话' : `与 ${peerLabel} 私聊中`
    case 'WORLD':
      return '世界频道 · 所有人可见'
    case 'ALLIANCE':
      return '联盟频道 · 仅本盟可见'
    case 'SQUAD':
      return '小队频道 · 仅本队可见'
    default:
      return channelText(channel)
  }
}

/**
 * 时刻文本。用设备本地时区渲染服务端时间戳 —— 玩家读的是自己的钟，
 * 与「战报几点打的」同一套换算；不是今天的补上日期，否则"12:07"分不清是哪天。
 */
function clockText(at: number, nowServer: number): string {
  const date = new Date(at)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const sameDay = new Date(nowServer).toDateString() === date.toDateString()
  return sameDay ? `${hh}:${mm}` : `${date.getMonth() + 1}-${date.getDate()} ${hh}:${mm}`
}
