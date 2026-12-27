/**
 * 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
 * 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
 *
 * 本文件只有类型声明，不含任何运行期逻辑 —— 客户端不得在此实现影响数值或胜负的判断（铁律 2）。
 */

/**
 * 订单状态。取值必须与 game-core 的 PayOrder.Status 一致（由 PayContractParityTest 断言）。
 *
 * FAILED 与「发货失败」不是一件事：FAILED 是支付本身没成功（取消、超时、验签不过），发货失败时订单仍然是 SUCCESS 并进补单队列 —— 玩家已经付了钱，把订单标成 FAILED 等于账面上否认收到过这笔钱。
 */
export type OrderStatus =
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'

/**
 * 一个商品的价格。**由服务端下发，客户端不得内置任何价格**：不同渠道/地区的定价可以不同，而内置价格的客户端在调价时必须发版 —— 更糟的是，发版前的旧客户端会显示旧价格却按新价格扣款。
 */
export interface ProductPrice {
  /** 商品 id，形如 monthly_card / growth_fund / first_charge。 */
  productId: string
  /** 价格，单位是分。来源 global.PRODUCT_*_CENTS。 */
  cents: number
  /** 币种（ISO 4217，如 CNY）。客户端据此决定货币符号的位置与小数位数 —— 写死「¥」的话，出海时每一个界面都要改。 */
  currency: string
  /** 划线价（分），无折扣时为 null。**为 null 时客户端不得显示划线** —— 显示一个等于现价的划线价是价格欺诈的常见形态，而监管对这一条查得很细。 */
  originalCents: number | null
}

/**
 * GET /pay/prices 响应：价格表。
 */
export interface PricesResp {
  /** 全部在售商品。下架的商品不出现在这里，而不是标一个「已下架」—— 客户端拿到一个买不了的商品只会做出一个灰掉的按钮，而玩家会以为是 bug。 */
  products: ProductPrice[]
  /** 本次下发的地区口径。客户端要把它记在缓存里：换区之后价格表必须重新拉，否则会用旧区的价格下单，而服务端按新区扣款。 */
  region: string
}

/**
 * 微信小游戏道具直购响应，直接对应官方 wx.requestMidasPaymentGameItem。旧游戏币参数不再下发；旧客户端缺少 GameItem 字段时必须失败关闭。outTradeNo 与内部订单号分离并稳定映射。
 */
export interface PayParams {
  /** 官方 GameItem 支付原串：服务端按固定属性顺序序列化的 JSON 字符串；paySig 与用户态 signature 均绑定这一个原串。旧订单缺少该字段时客户端不得临时重建。 */
  signData: string | null
  /** GameItem 服务端支付签名：HMAC-SHA256(AppKey, 'requestMidasPaymentGameItem&' + signData) 的小写十六进制结果。AppKey 不下发客户端。 */
  paySig: string | null
  /** GameItem 用户态签名，使用服务端持有的微信 session_key 对 signData 计算。旧订单可为 null，客户端遇到 null 必须拒绝拉起。session_key 不下发客户端，也不得写日志。 */
  signature: string | null
  /** 米大师通道订单号，稳定映射当前内部订单。新订单为32位小写十六进制；老订单无冻结映射时为null且不得据此新拉起支付。 */
  outTradeNo: string | null
}

/**
 * POST /pay/order 请求体：下单。
 */
export interface CreateOrderReq {
  /** 幂等键。下单必须幂等：弱网下客户端重发一次下单请求，若不幂等就会造出两笔订单，而玩家只会付其中一笔的钱 —— 另一笔会永久停在 PENDING，最后在补单队列里变成一条谁也说不清的记录。 */
  requestId: string
  /** 商品 id。**价格不由客户端传**：客户端传价格等于把定价权交出去，改一下请求体就能一分钱买月卡。价格永远由服务端按 productId 查表。 */
  productId: string
  /** 购买份数。有单次限购的商品由服务端按限购规则裁剪或拒绝，客户端传的只是意愿。 */
  count: number
  /** 「三选一」武将的选择，仅对 `pay_product.heroChoices` 非空的商品（首充）有意义。 **为什么随下单提交、而不是发货时由服务端替玩家挑一个**：替玩家默认挑等于把一次本应由玩家做的决定写进了付费流程，事后玩家的感受是「我花钱买到的不是我选的那位」。也**不放到发货之后再补一个选将端点**：那会造出「钱已付、权益还没选完」这个中间态，而它必须再有一套超时与提醒规则来收口。放在下单时，服务端就能在扣款之前当场拒掉非法候选。 为空而商品要求选将 ⇒ 下单直接被拒（PARAM_INVALID），不产生订单。 */
  heroChoice: string | null
}

/**
 * 下单结果：订单号 + 调起支付所需的参数。
 */
export interface CreateOrderResp {
  /** 服务端订单号。**回调验签与补单都以它为唯一键** —— 用渠道的 transactionId 做键是不行的，因为取消后重新支付会产生新的 transactionId，而那是同一笔订单。 */
  orderId: string
  /** 未成年付费额度的**提示**，不是错误：**超限也照常下单**，这一句只告诉玩家「本月还剩多少」。**可空**（null/缺省 = 本次无需提示：成年、或年龄未知）。 **为什么单独一列而不是复用错误码**：B15 §3 明写「❌ 不要让未成年限额提示变成硬拦截（体验友好优先）」，而 `Result.detail` 在 prod 被置 null —— 动态文案放在那里玩家永远看不到。所以提示必须有一列自己的送达路径。 */
  minorNotice: string | null
  /** 调起支付所需参数。 */
  payParams: PayParams
}

/**
 * POST /pay/callback 请求体：渠道支付结果回调。
 *
 * **这个端点不校验玩家身份**：调用方是渠道服务器而不是客户端，所以它的可信性完全靠 sign 验签，而不是靠 X-Player-Id 头。
 */
export interface PayCallbackReq {
  /** 服务端订单号（下单时下发的那个）。 */
  orderId: string
  /** 渠道流水号。同一个 orderId 可能对应多个 transactionId（取消后重付），所以它不能当幂等键，只作为凭据留存。 */
  transactionId: string
  /** 渠道签名。验签失败必须拒绝（PAY_SIGN_INVALID）—— 不验签的回调端点等于任何人 POST 一下就能给自己发货。 */
  sign: string
  /** 渠道告知的支付结果。false 时订单转为 FAILED，不发货。 */
  success: boolean | null
}

/**
 * Tencent MiniGame GameItem 发货回调。HTTP 头 TC-Timestamp/TC-Signature 与原始 payload 的 payEventSig 均需验签。
 */
export interface MidasGameItemDeliveryEvent {
  /** TRANSACTION.SUCCESS 或 TRANSACTION.PAYERROR。 */
  eventType: string
  /** 创建订单时使用的事件名。 */
  event: string
  /** 支付回调 JSON 原串，验签时不得先 parse 再重序列化。 */
  payload: string
  /** HMAC-SHA256(AppKey, event + '&' + payload) 的小写十六进制签名。 */
  payEventSig: string
  /** 平台回调外层订单号，必须与已验签 payload 内订单号一致。 */
  outTradeNo: string
  /** 平台流水号；履约使用签名 Payload.PayInfo 中的值。 */
  transactionId: string | null
}

/**
 * 道具发货事件的 Payload JSON 内容。
 */
export interface MidasGameItemDeliveryPayload {
  OpenId: string
  OutTradeNo: string
  GoodsInfo: MidasGameItemGoodsInfo
  PayInfo: MidasGameItemPayInfo
}

export interface MidasGameItemGoodsInfo {
  ProductId: string
  Quantity: number
  /** 官方回调中的金额字符串，按两位小数换算为分校验。 */
  OrigPrice: string
  /** 官方回调中的实付金额字符串。 */
  ActualPrice: string
  Attach: string
  OrderSource: number
}

export interface MidasGameItemPayInfo {
  MchOrderNo: string
  TransactionId: string | null
  PaidTime: number | null
}

/**
 * Tencent MiniGame GameItem 支付回调应答；returnCode='0' 表示成功，requestId回显本次HTTP trace id。
 */
export interface MidasGameItemDeliveryAck {
  returnCode: string
  returnMessage: string
  data: string
  /** Callback ACK correlation id, echoed from the server trace context. */
  requestId: string
}

/**
 * 一项已发放的奖励。type 是裸字符串（取值同 bag 协议的 RewardType），理由见本文件 description 末尾的取舍说明。
 */
export interface PayRewardItem {
  /** 奖励类别：RESOURCE / ITEM / HERO / HERO_FRAGMENT / STAMINA 等，取值与 bag 协议的 RewardType 一致（由 parity 测试钉住）。 */
  type: string
  /** 类别内的具体 id（资源 id / item 表行 id / 武将 id）。 */
  id: string
  /** 数量。 */
  count: number
}

/**
 * GET /pay/order 响应：订单当前状态与已发放的奖励。
 *
 * **客户端在支付返回后必须轮询这个端点**，不能凭 `wx.requestMidasPayment` 的成功回调直接发货显示 —— 那个回调只表示「渠道侧完成了」，而发货是服务端在收到渠道服务器回调之后才做的。凭客户端回调直接显示「已到账」，会在补单场景下变成一句谎话。
 */
export interface OrderStatusResp {
  /** 订单状态。 */
  status: OrderStatus
  /** 已发放的奖励。SUCCESS 但 rewards 为空表示「钱收到了、货还在补单队列里」—— 这是一种必须能表达的状态，否则客户端只能显示「已购买」而玩家什么都还没拿到。 */
  rewards: PayRewardItem[]
  /** 是否已进补单队列。为 true 时客户端应当显示「发货处理中」并给出客服入口，而不是显示失败 —— 钱已经收了，说失败会引发退款投诉。 */
  retryQueued: boolean | null
  /** 仅发货完成时返回原订单的总价（分），待支付、未发货或旧响应没有确认金额。 */
  deliveredCents: number | null
}

/**
 * POST /pay/retry 请求体：手工触发一次补单（客服入口用）。
 */
export interface PayRetryReq {
  /** 幂等键。 */
  requestId: string
  /** 要补发的订单号。 */
  orderId: string
}

/**
 * 带服务器玩家可见名称的月卡奖励预览；id仅作为识别键。
 */
export interface MonthlyCardRewardView {
  type: string
  id: string
  name: string
  count: number
}

/**
 * 服务器报价与当前已购快照分离的月卡视图。购买价、每日数量和资格均由服务器下发；客户端不推算付费权益。
 */
export interface MonthlyCardView {
  /** 商品标识，用于请求；界面展示name。 */
  productId: string
  /** 服务器商品名称。 */
  name: string
  /** 是否仍可购买；旧综合卡停售但已购买权益仍可领取。 */
  saleable: boolean
  /** 购买当前报价，分。 */
  priceCents: number
  /** 本次商品每份持续天数。 */
  durationDays: number
  /** 当前报价的购买初始金币，旧权益不补发。 */
  initialGold: number
  /** 当前购买报价的每日奖励。 */
  dailyRewards: MonthlyCardRewardView[]
  /** 当前有效已购订单快照的每日奖励；领取按该快照，不随新报价修改。 */
  ownedDailyRewards: MonthlyCardRewardView[] | null
  /** 是否有当前有效已购周期。 */
  active: boolean
  /** 同商品续购后的最后到期时刻；未买null。 */
  expireAt: number | null
  /** 目前可领份数；新卡04:00业务日、已购周期总份数上限，剩余有效天数封顶。 */
  claimableDays: number
  /** 该商品当前有效权益，免播放不增加次数。 */
  adFree: boolean
  /** 该商品当前有效额外队列数。 */
  bonusQueues: number
  /** 该商品当前有效提前收割权益；不豁免四资源手动教学。 */
  earlyCollectAll: boolean
  /** 新卡下一次北京时间04:00刷新；旧综合卡仍采用既有自然日。 */
  nextRefreshAt: number
  /** 当前购买报价免广告权益，和active生效权益分开。 */
  offerAdFree: boolean
  /** 当前购买报价的额外队列。 */
  offerBonusQueues: number
  /** 当前购买报价的提前收割权益，仍须四种手动教学。 */
  offerEarlyCollectAll: boolean
}

/**
 * GET /pay/card 响应：月卡当前状态（B19 §一.1a）。
 *
 * **为什么要把权益也回给客户端而不是让客户端自己判断**：免广告与队列 +1 的判定住在服务端（`pay_product` 的 adFree / extraQueues），客户端只展示。客户端自己算「买过月卡 = 有权益」的话，月卡到期那一刻两端就会分叉：一边还在跳过广告，另一边已经把跳过收走了。
 */
export interface CardStatusResp {
  /** 当前是否在有效期内。**由服务端用服务器时间判定**（铁律 5）：客户端时钟可以改，改快就能多领几天。 */
  active: boolean
  /** 到期时刻（毫秒）。null = 从未买过。续费是在原到期时刻上叠加（B19 §五②c：未到期再买 +30 天，不设上限），所以这个值可以大于「购买时刻 + 30 天」。 */
  expireAt: number | null
  /** 今日（UTC+8 的 DayKey）是否已领过日包。 */
  claimedToday: boolean
  /** 现在点领取会发出几天的日包。漏领的天数在有效期内累计补领，但**封顶为剩余有效天数**（B19 §五②a）—— 补发不会超过卡本身还剩多少天，所以「两周后回来一次领完」拿不到比日常更多的东西。0 表示今天无可领。 */
  claimableDays: number
  /** 免广告收益（仅指**跳过播放**）：`city_rule_ad_speedup_daily_limit` 的次数上限照旧生效。把次数一起免掉等于让「时间」这个核心卡点被付费彻底绕过，那是当初给广告加速设上限的理由。 */
  adFree: boolean
  /** 月卡带来的额外建造队列格数（0 表示没有）。**这是临时权益、到期即收回**：客户端不得把它累加成永久值，服务端也不落库（每次按当前有效期推导），否则到期那一刻就出现「存档里还留着 +1」的第二真相。 */
  bonusQueues: number
  /** 服务端当前时刻，客户端据此画倒计时（铁律 5）。 */
  serverNow: number
  /** 新服务端月卡列表；旧响应缺字段或null时客户端保留兼容。旧顶层active/expireAt/claimableDays只表示旧综合月卡。 */
  cards: MonthlyCardView[] | null
}

/**
 * POST /pay/card/claim 请求体：领取月卡日包。
 */
export interface CardClaimReq {
  /** 幂等键。日包是「点一下给东西」的写操作，弱网重发不幂等就会一天领两份。 */
  requestId: string
  /** 选定月卡商品，缺字段/null只领取旧综合月卡，绝不隐式选择两新卡；服务端按自身存档和04:00业务日确定资格与份数。 */
  productId: string | null
}

/**
 * 月卡日包领取结果。
 */
export interface CardClaimResp {
  /** 本次实际补发了几天（含今日）。为 1 就是最常见的情形；大于 1 说明前面有漏领且仍在有效期内 —— 客户端要把这个数显示出来，否则玩家的感受是「今天怎么给得特别多」，而这是策划刻意要的效果。 */
  claimedDays: number
  /** 本次发出的奖励（日包内容 × claimedDays）。溢出部分由发放器转邮件，不在这个列表里重复计。 */
  rewards: PayRewardItem[]
  /** 领取后的到期时刻，与 GET /pay/card 同口径。 */
  expireAt: number | null
  /** 服务端当前时刻。 */
  serverNow: number
  /** 实际领取的月卡商品；旧响应缺字段兼容。 */
  productId: string | null
}

/**
 * GET /pay/fund 响应：成长基金档位与解锁状态（B19 §一.1b）。
 */
export interface FundStatusResp {
  /** 是否买过基金。没买过 ⇒ 所有档位只展示不可领，`claimable` 一律 false。 */
  purchased: boolean
  /** 档位列表，按主城等级升序。来源是 `product_reward` 里挂在 growth_fund 上的行 —— 表加一档，这里就多一档，不在代码里写死六档。 */
  tiers: FundTier[]
  /** 玩家当前主城等级（判门槛用的是它，不是任何客户端上报的值）。 */
  mainCityLevel: number
  /** 服务端当前时刻。 */
  serverNow: number
}

/**
 * 成长基金的一个返还档位。
 */
export interface FundTier {
  /** `product_reward` 的行 id（形如 pr_fund_t1）。领取时原样回传 —— 用行 id 而不用「第几档」的序号，是因为序号会在表里插行时整体错位，而一次错位的后果是玩家领到别档的钱。 */
  tierId: string
  /** 解锁所需主城等级。 */
  requireMainLevel: number
  /** 该档发的金币数（`product_reward.count`）。 */
  count: number
  /** 是否已领过。**已领的档位永久不再出现可领状态**，基金本身不过期（B19 §五②d：一次性付费的权益不设过期）。 */
  claimed: boolean
  /** 现在能不能领（= 已购买 且 等级达标 且 未领过）。分开给两个布尔而不是只给一个，是因为客户端要把「还没到」和「已经领过」画成两种不同的样子。 */
  claimable: boolean
}

/**
 * POST /pay/fund/claim 请求体：领取一档成长基金。
 */
export interface FundClaimReq {
  /** 幂等键。 */
  requestId: string
  /** 要领的档位行 id。**一次只领一档**：一键全领会让「哪一档领了」这件事在失败重发时变得说不清。 */
  tierId: string
}

/**
 * 基金档位领取结果。
 */
export interface FundClaimResp {
  /** 本次领掉的档位。 */
  tierId: string
  /** 本次发出的奖励。 */
  rewards: PayRewardItem[]
  /** 服务端当前时刻。 */
  serverNow: number
}

/**
 * GET /gift/popup 响应：这一屏到底弹不弹、弹哪一个（B19 S3-ii）。
 *
 * **为什么弹窗由读时决定而不是事件推弹窗**：一次结算可能同时收完三个建筑，事件侧直接弹窗就会连弹三包，而「全局冷却 10 分钟」这条恰好是为了挡它（PopupThrottle 类注释原话）。所以事件源只记「什么时候触发过」，弹不弹、弹哪个由这里读时算。
 *
 * **只回『弹哪个包 + 价格档 + 这次报价什么时候过期』，不回礼包内容**：内容住在 product_reward，弹窗里再抄一份就会写「2 张建造令、实际发到 1 张」，而这条分叉只在玩家付费之后才暴露（B19 §四 禁止项）。
 */
export interface GiftPopupResp {
  /** 此刻是否要弹。false 时下面三样都是 null —— 客户端不许自己退回去弹「上一个还在 TTL 里的」，那等于绕过频控。 */
  popup: boolean
  /** 礼包行 id（gift 表）。弹哪个包要能被运营与埋点对上，而不是只给一句文案。 */
  giftId: string | null
  /** 要买就下单这一档（pay_product id）。价格与内容都按它现查，本响应不复制。 */
  productId: string | null
  /** 这一档商品的**显示名**（pay_product.name，如「落成贺礼」）。**必须下发**：客户端不查表，缺了它弹窗只能印 productId，而那是把内部编号印给玩家（#255/#268 同族；2026-09-21 复检在建造完成弹窗上抓到的正是这个形态）。查不到行时回 null，**不许回 id**。 */
  productName: string | null
  /** 本次报价过期时刻（毫秒）= 触发时刻 + gift.offerTtlMinutes。过期之后必须重新触发才有弹窗，不做常驻挂件（§五⑤：玩家不看界面时倒计时照样在走，那是拿焦虑换点击）。 */
  offerExpireAt: number | null
  /** 被压住时「多久之后再问一次」的秒数（本次判定各条压制理由里最短的那个），允许弹出时为 0。客户端拿它做请求节流；它**不是**倒计时，倒计时读 offerExpireAt。 */
  cooldownSec: number
  /** 服务端时刻：任何倒计时都由它减出来，客户端时钟不参与（铁律 5）。 */
  serverNow: number
}

/**
 * 一条抽取记录（合规要求可查）。
 */
export interface GachaRecord {
  /** 抽取时刻（服务端时间戳，铁律 5）。 */
  time: number
  /** 卡池 id。记录必须带池子：不同池子的概率不同，不带池子的记录无法用来核对公示概率。 */
  poolId: string
  /** 抽到的武将 id。 */
  heroId: string
  /** 这一抽是否由保底触发。**必须下发**：公示里写了保底，玩家就要能在自己的记录里看到保底确实生效过 —— 一个从未标记过保底的记录列表，等于让玩家只能相信而无法验证。 */
  isPity: boolean
}

/**
 * GET /gacha/history 响应：最近 50 次抽取记录（B15 §三 合规要求）。
 *
 * 上限 50 来自 B15 文档；服务端日志保留 90 天（global.GACHA_LOG_RETENTION_DAYS），两者是不同的口径 —— 50 条是给玩家看的窗口，90 天是给监管与客服取证的窗口。
 */
export interface GachaHistoryResp {
  /** 最近 50 条，按时间倒序（最新的在前）。 */
  records: GachaRecord[]
  /** 日志保留天数，来自 global.GACHA_LOG_RETENTION_DAYS。**下发它是为了合规可核**：监管问「你们保留多久」时，答案应当能在产品里被玩家和检查者同时看到，而不是只在某个文档里。 */
  retentionDays: number
  /** 服务端时间戳。 */
  serverNow: number
}
