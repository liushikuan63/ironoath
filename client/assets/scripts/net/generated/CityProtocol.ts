/**
 * 由 tools/config-gen 依据 contract/proto/ 下的 JSON Schema 自动生成，禁止手改。
 * 要改协议请改 Schema，然后运行 `npm run gen`；CI 会用 scripts/check-contract-sync.sh 校验同步性。
 *
 * 本文件只有类型声明，不含任何运行期逻辑 —— 客户端不得在此实现影响数值或胜负的判断（铁律 2）。
 */

/**
 * 资源类型枚举。取值必须与 contract/config/resource.json 的 rows[].id 完全一致（CI 校验）。
 *
 * 取值与配置表 resource 的 id 集合强制一致，由生成器在 CI 中校验。
 */
export type ResourceType =
  | 'WOOD'
  | 'STONE'
  | 'IRON'
  | 'GRAIN'
  | 'GOLD'
  | 'STAMINA'

/**
 * 建筑状态。与 game-core 的 BuildingStatus 枚举一一对应。
 */
export type BuildingStatus =
  | 'IDLE'
  | 'UPGRADING'
  | 'PAUSED'

/**
 * 加速来源。免费与付费共用同一接口，用本字段区分，供埋点与防刷使用（B03 §3）。AD 有每日次数上限，GOLD 走扣费。
 */
export type SpeedUpSource =
  | 'AD'
  | 'ALLIANCE'
  | 'SQUAD'
  | 'ITEM'
  | 'GOLD'

/**
 * 资源快照（城建列表用）。字段语义与 player.schema.json 的 ResourceState 一致。
 */
export interface ResourceStateView {
  current: number
  cap: number
  protectedAmount: number
  perHour: number
  lastSettle: number
}

/**
 * 资源数量条目。用数组而不是 Map 是为了让客户端能保持配置表顺序展示。
 */
export interface ResourceAmount {
  type: ResourceType
  amount: number
}

/**
 * 结构化错误详情（B03 §2）。客户端直接拼成「还缺 XXX」，不显示笼统的「条件不足」。need 与 current 都必填，缺一即退化成笼统提示。
 */
export interface ErrorDetail {
  /** 需要什么，如「主城 8 级」「木材 12000」 */
  need: string
  /** 当前是什么，如「主城 6 级」「木材 3400」 */
  current: string
}

/**
 * 单个建筑的客户端视图。finishAt 是服务端时间戳，客户端用 TimeSync 换算成本地倒计时后每秒本地刷新，不再请求服务端（B03 §4）。
 */
export interface BuildingView {
  /** 建筑实例 id（玩家城内唯一） */
  id: string
  /** 配置表 building.json 的行 id */
  configId: string
  /** 建筑中文名，取自配置表 building.json 的 name。下发而不是让客户端自己翻译：客户端只有 ConfigTypes 里的类型、没有表数据，而背包那侧早已定了同一口径（来源标签由服务端下发，客户端不得自行翻译） */
  name: string
  level: number
  gridX: number
  gridY: number
  status: BuildingStatus
  /** 当前升级预计完成时刻（毫秒）。暂停时保留原值，恢复时顺延，空闲时为 null。 */
  finishAt: number | null
  /** 最近一次实际升级完成时刻（毫秒）。惰性结算沿用到点时刻，尚无记录为 null，旧响应可缺省。 */
  lastFinishedAt: number | null
  /** 剩余秒数，服务端算好后下发，客户端不得自行推算负数 */
  remainingSeconds: number | null
  /** 进度（定点 0~10000），响应时刻的快照。客户端用 startedAt/totalSeconds 在本地把它推进起来（见下），本字段同时作为 totalSeconds=0 时的回退值 */
  progress: number
  /** 升级开始时刻（服务端时间戳）；非升级中为 0。与 totalSeconds 一起让客户端能在本地复刻服务端的进度公式 —— 否则进度是响应快照、倒计时在本地走，两者会越差越远 */
  startedAt: number
  /** 本次升级的当前总时长（秒，加速会把 finishAt 与它一起压缩）；非升级中为 0。进度 = (服务端当前时刻 - startedAt) / (totalSeconds × 1000) */
  totalSeconds: number
  /** 已获得的联盟/小队帮助次数 */
  helpCount: number
}

/**
 * 当前尚未放置、可进入首次建造流程的建筑配置。这里不预先判断具体地块能否放置；地块在玩家点选坐标后由服务端统一校验，客户端不得复制网格规则。
 */
export interface BuildOptionView {
  /** building.json 的行 id */
  configId: string
  /** 建筑中文名，来自配置表 */
  name: string
  /** 建筑类型，来自 building 表的 type */
  type: string
  /** 主城等级门槛，仅用于展示；实际校验在服务端 */
  requireMainLevel: number
  /** 前置建筑 id；null 表示无前置。**只用于服务端校验与埋点，不许拼进玩家文案** —— 界面上要显示就用下面那个 `requireBuildingName`。 */
  requireBuilding: string | null
  /** 前置建筑的**中文显示名**（building.json 的 name）。客户端不查表：缺了它只能把 `requireBuilding` 印给玩家（`前置 main_city` 就是 #255 同族的形态，2026-09-21 复检在 `Choices.buildOptionDetail` 上抓到）。查不到行时回 null，**不许回 id**，客户端退成「前置建筑」这句人话。 */
  requireBuildingName: string | null
}

/**
 * 建造队列视图。used 与 available 都下发，客户端据此显示「可开启第 N 队列」（B03 验收 7）。
 */
export interface QueueView {
  used: number
  /** 当前可用队列数，已含新手保护期的额外队列与特权队列 */
  available: number
  /** 队列上限（含特权），来源 city_rule_max_queue_count */
  max: number
}

/**
 * POST /city/upgrade 请求体。gridX/gridY 用于新建 placement，已存在的建筑升级时可省略（服务端按 configId 找实例）。
 */
export interface CityUpgradeReq {
  /** 幂等键。同一 requestId 只扣一次资源（B03 验收 10） */
  requestId: string
  /** building.json 的行 id，如 barracks */
  configId: string
  /** 首次放置时的地块坐标 */
  gridX: number | null
  gridY: number | null
}

/**
 * POST /city/upgrade 响应体。
 */
export interface CityUpgradeResp {
  buildingId: string
  /** 升级后的等级（升级中为目标等级） */
  level: number
  /** 完成时刻（服务端毫秒时间戳） */
  finishAt: number
  /** 本次实际扣除的资源 */
  cost: ResourceAmount[]
  /** 战力变化量，客户端飘字用（B03 §4） */
  powerDelta: number
}

/**
 * POST /city/speedUp 请求体。免费与付费共用（B03 §3），source 决定校验与埋点路径。
 */
export interface SpeedUpReq {
  requestId: string
  buildingId: string
  source: SpeedUpSource
  /** source=ITEM 时必填，指向 item.json 的行 id */
  itemId: string | null
}

/**
 * POST /city/speedUp 响应体。
 */
export interface SpeedUpResp {
  buildingId: string
  /** 实际提前的秒数，会被剩余时间截断（不会出现负数，B03 禁止项） */
  reducedSeconds: number
  remainingSeconds: number
  /** 是否已加速到完成 */
  finished: boolean
}

/**
 * POST /city/cancel 请求体。
 */
export interface CityCancelReq {
  requestId: string
  buildingId: string
}

/**
 * POST /city/cancel 响应体。refund 是实际返还量（B03 §2：取消返还 60%）。
 */
export interface CityCancelResp {
  buildingId: string
  refund: ResourceAmount[]
}

/**
 * POST /city/pause 请求体（B03 §2：队列中可暂停 / 取消）。暂停**不返还资源**：取消才返还 60%，两件事不要混。
 */
export interface CityPauseReq {
  requestId: string
  buildingId: string
}

/**
 * POST /city/pause 响应体。回的是暂停后的那一行读数，界面直接照着改，不用再拉一次 /city/list（拉一次会顺带把已完成的建筑收割掉，那是另一个动作）。
 */
export interface CityPauseResp {
  buildingId: string
  /** 暂停后的状态，恒为 PAUSED。 */
  status: string
  /** 剩余秒数。**暂停时恒为 0**：服务端不给暂停中的建筑算倒计时（照 finishAt 算会显示一个永远不走的表）。真正的剩余时间冻结在服务端，恢复时原样接上。 */
  remainingSeconds: number
}

/**
 * POST /city/resume 请求体。
 */
export interface CityResumeReq {
  requestId: string
  buildingId: string
}

/**
 * POST /city/resume 响应体。恢复会把**暂停的那段时间还给这栋楼**（剩余时间与暂停前一致），所以这里的 remainingSeconds 是接上之后的真实剩余。
 */
export interface CityResumeResp {
  buildingId: string
  /** 恢复后的状态，恒为 UPGRADING。 */
  status: string
  /** 恢复后的完成时刻（已把暂停时长顺延进去）。客户端的倒计时以它为准。 */
  finishAt: number
  remainingSeconds: number
}

/**
 * GET /city/list 响应体 —— 含离线结算后的资源与到点收割后的建筑状态（B03 §2）。
 */
export interface CityListResp {
  buildings: BuildingView[]
  /** 尚未放置的建筑配置；已放置的不会重复出现。 */
  buildOptions: BuildOptionView[]
  queues: QueueView
  /** 离线结算后的资源快照 */
  resources: Record<ResourceType, ResourceStateView>
  /** 城内网格边长（`gridSize` × `gridSize`）。**为什么必须下发**：客户端要按网格排布内城与判定坐标越界，而网格边长住在 `city_rule.city_rule_grid_size` 这张表里 —— 客户端不抄配置表（数值一律服务端下发），所以这个数只能走协议过来。**不这么做会怎样**：表里的边长一改（6 → 8），服务端按新网格下发坐标（到 7），客户端还按 6×6 判越界 ⇒ 玩家自己的城被说成「坐标非法」，建筑掉进 unplaced。**注意**：这是 `CityListResp` 的必填字段 —— 旧服务端滚动升级期间不带它时，客户端按「没有这个字段」处理（见 `CityPanel` 的回退分支），不许静默当成 6。 */
  gridSize: number
  serverNow: number
}

/**
 * POST /city/collect 请求体。收割已到点的升级并结算其离线产出（B03 §2：升级中不产资源，完成后一次性结算）。
 */
export interface CityCollectReq {
  requestId: string
  /** 指定收割某个建筑；为空表示收割全部已到点的建筑 */
  buildingId: string | null
}

/**
 * POST /city/collect 响应体。output 是本次结算实际入账的产量：产出走连续惰性结算（建筑按等级计入每小时产率，升级中不计，完成时刻起按新等级计），所以「收割升级」与「结算产量」是同一个动作的两面。离线累积的上限由仓储容量承担（满仓即停产），不另设追溯时长上限。buildings 是本次被收割的建筑（等级已 +1），客户端据此播放升级动效。
 */
export interface CityCollectResp {
  /** 本次完成升级的建筑（等级已 +1、状态回到 IDLE） */
  collected: BuildingView[]
  /** 补结算的离线产出合计 */
  output: ResourceAmount[]
  serverNow: number
}

export interface ResourceLearningView {
  type: ResourceType
  /** 服务端资源中文名 */
  name: string
  /** 服务端资源用途与手动教学说明 */
  description: string
  /** 是否要求手动采集 */
  manualRequired: boolean
  /** 是否已确认该种资源真实产出 */
  manuallyCollected: boolean
  /** 有可确认产出的已建成资源建筑；无产出时为null */
  collectableBuildingId: string | null
}

export interface CityHarvestLearningResp {
  resources: ResourceLearningView[]
  /** 主城等级与全部手动教学均完成 */
  collectAllUnlocked: boolean
  /** 面向玩家的解锁原因或已解锁说明 */
  unlockReason: string
  /** 配置中的主城等级门槛 */
  requiredMainLevel: number
  serverNow: number
}
