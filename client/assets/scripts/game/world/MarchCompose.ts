/**
 * 职责：出征的**编成**与「上次出征」的展示数据组装（B25-S1，裁决②(a) 与 ④(b)）。引擎无关，可脱离 Cocos 跑单测。
 * 依赖：生成的协议类型（`ArmyProtocol` / `WorldProtocol` / `SocialProtocol` 的集结政策）。
 *
 * <p><b>本模块不做任何"能不能打"的判定</b>（B08 禁止项：客户端不做战力校验）：圈层、目标合法性、
 * 负载、体力、武将是否可用——全部由服务端在 `MarchAppService.send` 里判。这里只组装玩家可编辑的展示与成功快照：
 * ① 把服务端下发的可用兵力摊成"可勾选的编成"（数量夹在 [0, 可用] 之内）；
 * ② 根据服务端名册和人数上限组装有序主副将选择；
 * ③ 记住**最后一次成功**出征的业务参数，供「再次出征」重发。
 *
 * <p><b>裁决④(b) 的落点：不自动勾选全军</b>。默认全军看起来省事，但打野时倾巢而出会把家底一次性押在一场
 * 不划算的仗上——那不是"减负"，是给玩家挖坑。所以 `picked` 由调用方给，本模块只负责夹取与汇总。
 *
 * <p><b>裁决②(a) 的落点：记住的是"最后一次成功"的参数，不是"最后一次发出"的</b>。
 * 失败的请求（被圈层拒、目标已失效、网络断）记下来的话，「再次出征」会重发一支本来就发不出去的队伍，
 * 第二次失败对玩家是纯噪声。
 *
 * <p><b>过时参数不静默改小</b>：上一次带了 800 兵，今天只剩 300——重发时必须**明确说凑不齐**，
 * 而不是偷偷按 300 发出去。后者在玩家眼里是"我点的是同一支队伍，怎么打输了"，而原因（兵力不够）他永远看不到。
 */

import type { ArmyListResp, UnitView } from '../../net/generated/ArmyProtocol'
import type { MarchAction, MarchReq, MarchUnit } from '../../net/generated/WorldProtocol'
import type { RallyPolicyView } from '../../net/generated/SocialProtocol'

/** 编成里的一行（一个兵种）。 */
export interface ComposeOption {
  readonly unitId: string
  readonly name: string
  readonly tier: number
  /** 可出征上限 = 服务端下发的可用兵力（不含训练中、不含伤兵） */
  readonly available: number
  /** 本次勾选的数量，恒在 [0, available] 内 */
  readonly selected: number
  readonly unlocked: boolean
  /** 未解锁时的结构化提示（服务端下发），已解锁为 null */
  readonly unlockHint: string | null
}

/** 编成面板的完整展示数据。 */
export interface ComposeView {
  readonly options: readonly ComposeOption[]
  /** 勾选总数 */
  readonly totalText: string
  /** 至少带了一个兵 */
  readonly hasTroops: boolean
  /** 能不能提交；不能时为 false */
  readonly canSubmit: boolean
  /** 不能提交的原因（人话）；能提交时为 null。**必须给原因**：一个灰按钮会让玩家以为坏了 */
  readonly blockedReason: string | null
}


/** 当前名册与人数上限都取自英雄响应，兼容旧后端尚未提供上限的响应。 */
export interface MarchHeroRoster {
  readonly heroes: readonly { readonly heroId: string; readonly name: string }[]
  readonly marchHeroLimit?: number | null
}

export interface ComposeHeroOption {
  readonly heroId: string
  readonly name: string
  readonly selected: boolean
  /** 选择顺序从 1 开始，0 表示未选。第一名为主将。 */
  readonly order: number
  readonly primary: boolean
  readonly canToggle: boolean
  readonly canSetPrimary: boolean
  readonly blockedReason: string | null
}

export interface ComposeHeroesView {
  readonly options: readonly ComposeHeroOption[]
  readonly selectedIds: readonly string[]
  readonly limit: number | null
  readonly summaryText: string
  readonly applicable: boolean
  /** 空名单保持合法，失效的非空草稿保留并要求玩家显式调整。 */
  readonly canSubmit: boolean
  readonly blockedReason: string | null
  readonly notice: string | null
}

function marchHeroLimit(roster: MarchHeroRoster | null): number | null {
  const limit = roster?.marchHeroLimit
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : null
}

function marchHeroName(heroId: string, name: string | undefined): string {
  const trimmed = name?.trim()
  return trimmed && trimmed !== heroId ? trimmed : '未知武将'
}

/** 已选失效项也留在候选区，允许玩家移除，避免重拉后静默丢掉编成。 */
export function buildComposeHeroes(roster: MarchHeroRoster | null, picked: readonly string[],
                                   applicable = true): ComposeHeroesView {
  const limit = marchHeroLimit(roster)
  const heroes = new Map((roster?.heroes ?? []).map(hero => [hero.heroId, hero]))
  const selectedIds = [...picked]
  const missing = picked.some(id => !heroes.has(id))
  const duplicated = new Set(picked).size !== picked.length
  const blockedReason = picked.length === 0 ? null
    : limit === null ? '随军武将人数上限尚未就绪，请等待刷新或移除已选武将'
      : missing ? '已选武将已不在当前名册，请移除后再确认'
        : duplicated ? '已选武将重复，请移除重复项后再确认'
          : picked.length > limit ? `已选武将超过当前 ${limit} 人上限，请调整后再确认` : null
  const ids = Array.from(new Set([...(roster?.heroes ?? []).map(hero => hero.heroId), ...picked]))
  const options = ids.map(heroId => {
    const order = picked.indexOf(heroId) + 1
    const selected = order > 0
    const reason = !applicable ? '侦察命令不携带武将'
      : selected ? null
        : !heroes.has(heroId) ? '武将已不在当前名册'
          : limit === null ? '随军武将人数上限尚未就绪'
            : picked.length >= limit ? `已达到 ${limit} 人上限，先移除一名武将` : null
    return { heroId, name: marchHeroName(heroId, heroes.get(heroId)?.name), selected,
      order, primary: order === 1, canToggle: reason === null,
      canSetPrimary: applicable && selected && order > 1, blockedReason: reason }
  })
  return {
    options, selectedIds, limit, applicable,
    summaryText: limit === null ? `已选 ${picked.length} 人，上限读取中` : `已选 ${picked.length}/${limit} 人`,
    canSubmit: !applicable || blockedReason === null,
    blockedReason: applicable ? blockedReason : null,
    notice: !applicable ? '侦察命令不携带武将，切回出征可继续编辑本次名单'
      : limit === null ? '随军武将人数上限尚未就绪，可先不带武将出征' : null,
  }
}

/** 重复点击取消，追加按点击顺序，移除保持其余顺序。 */
export function toggleComposeHero(roster: MarchHeroRoster | null, picked: readonly string[],
                                  heroId: string): string[] {
  if (picked.includes(heroId)) return picked.filter(id => id !== heroId)
  const option = buildComposeHeroes(roster, picked).options.find(hero => hero.heroId === heroId)
  return option?.canToggle ? [...picked, heroId] : [...picked]
}

/** 仅将已选武将移到首位，其余位置保持原顺序。 */
export function setComposePrimaryHero(picked: readonly string[], heroId: string): string[] {
  return picked.includes(heroId) ? [heroId, ...picked.filter(id => id !== heroId)] : [...picked]
}

/** 一次出征的业务参数。<b>刻意不含 requestId</b>：键属于"这一次提交"，不属于"这支队伍"。 */
export interface MarchSpec {
  readonly toX: number
  readonly toY: number
  readonly units: readonly MarchUnit[]
  readonly heroes: readonly string[]
  readonly action: MarchAction
}

/**
 * 把服务端下发的军队摊成可勾选的编成。
 *
 * @param picked 各兵种勾选数量；缺省视为 0（**不自动勾选**，见类注释的裁决④(b)）
 */
export function buildCompose(army: ArmyListResp, picked: Readonly<Record<string, number>>): ComposeView {
  if (army === null || army === undefined) {
    throw new Error('army 不得为空')
  }
  const options: ComposeOption[] = army.units.map((unit: UnitView) => {
    const wanted = picked[unit.unitId] ?? 0
    const available = Math.max(0, unit.count)
    return {
      unitId: unit.unitId,
      name: unit.name,
      tier: unit.tier,
      available,
      // 未解锁的兵种即使有存量也带不出去（服务端会拒），所以夹到 0
      selected: unit.unlocked ? clamp(wanted, 0, available) : 0,
      unlocked: unit.unlocked,
      unlockHint: unit.unlockHint,
    }
  })
  const total = options.reduce((sum, option) => sum + option.selected, 0)
  const hasTroops = total > 0
  return {
    options,
    totalText: `${total}`,
    hasTroops,
    canSubmit: hasTroops,
    blockedReason: hasTroops
      ? null
      // 玩家可见的一句，不提"服务端"（那道判定在服务端，但那是实现细节）
      : '至少带一个兵才能出征',
  }
}

/** 勾选/取消某个兵种。返回新的勾选表（本模块不改入参）。 */
export function setPick(army: ArmyListResp, picked: Readonly<Record<string, number>>,
                        unitId: string, next: number): Record<string, number> {
  const unit = army.units.find(candidate => candidate.unitId === unitId)
  if (unit === undefined) {
    throw new Error(`军队里没有这个兵种：${unitId}`)
  }
  const bound = unit.unlocked ? Math.max(0, unit.count) : 0
  return { ...picked, [unitId]: clamp(Math.floor(next), 0, bound) }
}

/**
 * 由编成视图拼出 `MarchReq.units`：**只带选中的兵种**（0 的整行不出现）。
 *
 * <p>带 0 的行不是"等价写法"：服务端的兵种校验里有 `count <= 0` 那条拒绝，
 * 多带一行 0 会让一次正常的出征被回一句「兵种数量必须为正」。
 */
export function marchUnitsOf(view: ComposeView): MarchUnit[] {
  return view.options
    .filter(option => option.selected > 0)
    .map(option => ({ unitId: option.unitId, count: option.selected }))
}

/** 记住一次**成功**的出征（失败的不记：记了就是让「再次出征」重发一支发不出去的队伍）。 */
export function rememberMarch(_previous: MarchSpec | null, spec: MarchSpec): MarchSpec {
  if (spec === null || spec === undefined) {
    throw new Error('spec 不得为空')
  }
  if (spec.units.length === 0) {
    throw new Error('一次成功的出征不可能不带兵：这个 spec 记错了')
  }
  return {
    ...spec,
    units: spec.units.map(unit => ({ ...unit })),
    heroes: [...spec.heroes],
  }
}

/** 再次出征的确认摘要，仅含可向玩家展示的名称和数量。 */
export interface RepeatMarchConfirmationView {
  readonly targetText: string
  readonly unitsText: string
  readonly heroesText: string
  readonly submitting: boolean
  readonly canConfirm: boolean
  readonly notice: string | null
}

export function repeatConfirmation(spec: MarchSpec, army: ArmyListResp,
                                   heroNames: ReadonlyMap<string, string>): RepeatMarchConfirmationView {
  return {
    targetText: `${spec.action === 'GATHER' ? '采集目标' : '出征目标'}（${spec.toX}, ${spec.toY}）`,
    unitsText: spec.units.map(unit => {
      const name = army.units.find(current => current.unitId === unit.unitId)?.name
      return `${name && name !== unit.unitId ? name : '未知兵种'} × ${unit.count}`
    }).join('、'),
    heroesText: spec.heroes.length === 0 ? '无武将' : spec.heroes.map(id => {
      const name = heroNames.get(id)
      return name && name !== id ? name : '未知武将'
    }).join('、'),
    submitting: false,
    canConfirm: true,
    notice: null,
  }
}

/**
 * 「再次出征」的提交体：**业务字段照搬、requestId 由调用方新生成**。
 *
 * <p>复用旧键的后果不是"重复提交被去重"，而是 `REQUEST_DUPLICATED`——那键的语义是"用过了"，
 * 不是"幂等回放"（B25 服务端红线用例记过这条）。所以键必须新的，而队伍参数必须一模一样。
 */
export function repeatRequestOf(spec: MarchSpec, requestId: string): MarchReq {
  if (requestId === null || requestId.trim().length === 0) {
    throw new Error('requestId 不得为空：服务端会按它判幂等')
  }
  return {
    requestId,
    toX: spec.toX,
    toY: spec.toY,
    units: spec.units.map(unit => ({ unitId: unit.unitId, count: unit.count })),
    heroes: [...spec.heroes],
    action: spec.action,
  }
}

/**
 * 「再次出征」此刻能不能发；不能时给出**人话原因**（而不是悄悄改小队伍）。
 *
 * @param army 当前军队（服务端最近一次下发的），用来判断"上次那支队伍现在还凑不齐吗"
 */
export function repeatBlockedReason(spec: MarchSpec | null, army: ArmyListResp | null): string | null {
  if (spec === null) {
    return '还没有成功出征过，没有可以重复的队伍'
  }
  if (army === null) {
    return '军队信息还没拉到，先等一下'
  }
  for (const unit of spec.units) {
    const current = army.units.find(candidate => candidate.unitId === unit.unitId)
    if (current === undefined) {
      return '上次带的兵种不在了，请重新编成'
    }
    if (!current.unlocked) {
      return `上次带的 ${current.name} 现在不可用（${current.unlockHint ?? '未解锁'}）`
    }
    if (current.count < unit.count) {
      // 关键：**说清差多少**，而不是按当前有的数量发出去
      return `上次带了 ${unit.count} 个 ${current.name}，现在只剩 ${current.count} 个 —— 凑不齐就不是同一支队伍了`
    }
  }
  return null
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) {
    return min
  }
  return Math.min(Math.max(value, min), max)
}

// ---------- 集结层级与那两个数（B26 S14）----------

/** 这一份编成要发给哪一层：小队 / 联盟 / 国家（V22-b 接上国家那一档）。 */
export type RallyScope = 'SQUAD' | 'ALLIANCE' | 'NATION'

/**
 * 这一层在编成面板上要不要玩家填那两个数（人数上限、等待时长）。
 *
 * <p>写成一条谓词而不是四处 `=== 'ALLIANCE'`：小队层的那两个数由服务端自己定，
 * 而联盟与国家两层收的是同一对字段（`AllianceRallyReq` 与 `NationRallyReq` 字段集一致）。
 * 判断散在四处时，漏改其中一处的症状是"切到国家层那两个数不画 ⇒ 提交被拦成政策还没拉到"。
 */
export function rallyTakesNumbers(scope: RallyScope): boolean {
  return scope === 'ALLIANCE' || scope === 'NATION'
}

/** 联盟集结要收的两个数所在的行。 */
export type RallyField = 'maxMembers' | 'prepareMinutes'

/** 发起联盟集结的业务参数。<b>不含 requestId</b>，与 `MarchSpec` 同一条理由。 */
export interface RallyForm {
  readonly maxMembers: number
  readonly prepareMinutes: number
}

/** 层级入口的一行（含服务端那句"此刻能不能发起"的原因）。 */
export interface RallyScopeRow {
  readonly scope: RallyScope
  readonly label: string
  /** 不能发起时那句人话；null = 可以发起，或政策还没拉到（后者不是"你不行"，交给服务端判） */
  readonly blocked: string | null
}

/** 画出来的一行数字（带界，表现层据此点亮 −/＋，不自己算、也不自己拼字）。 */
export interface RallyNumberRow {
  readonly field: RallyField
  /** 格式化好的数（带单位与上界）：格式化只有一份，不然两屏各写一遍迟早对不上。
   *  这一串是**自描述**的（"2/2人"、"30分"）—— 铁誓底板把净区收到 460 之后同一行放不下
   *  "表头 + 数"，省掉的是表头而不是数（推导见 `MarchComposeOverlay` 的 BAND_* 常量）。 */
  readonly text: string
  readonly value: number
  readonly min: number
  readonly max: number
}

/** 一次点 −/＋ 走多少：人数按人走，分钟按 5 分钟走（10~30 分钟这一档来回点 4 下到位）。 */
const RALLY_STEPS: Record<RallyField, number> = { maxMembers: 1, prepareMinutes: 5 }

/**
 * 联盟集结的初始表单：两个数都照政策给的值取，**客户端不挑默认值**。
 *
 * <p>政策还没拉到时返回 null 而不是猜一组：猜出来的数会真的发出去，而玩家以为自己在
 * 「30 人 · 等 30 分钟」的档上按了确认。null 由提交口拦成一句人话。
 */
export function rallyFormOf(policy: RallyPolicyView | null): RallyForm | null {
  if (policy === null) {
    return null
  }
  return {
    maxMembers: clamp(policy.maxMembers, policy.minMembers, policy.maxMembers),
    prepareMinutes: clamp(policy.defaultPrepareMinutes, policy.minPrepareMinutes, policy.maxPrepareMinutes),
  }
}

/** 点某个层级时那句"现在不能发起"的原因；null = 切得过去。 */
export function rallySwitchBlocked(policy: RallyPolicyView | null): string | null {
  if (policy === null) {
    return null
  }
  return policy.canStart ? null : (policy.reason ?? '现在还不能发起这一层的集结')
}

/** 加减一档，夹在政策的界内；政策或表单没到齐时原样返回（没有界就不猜）。 */
export function adjustRallyNumber(form: RallyForm | null, policy: RallyPolicyView | null,
                                  field: RallyField, direction: number): RallyForm | null {
  if (form === null || policy === null) {
    return form
  }
  const step = RALLY_STEPS[field] * Math.sign(direction)
  if (field === 'maxMembers') {
    return {
      ...form,
      maxMembers: clamp(form.maxMembers + step, policy.minMembers, policy.maxMembers),
    }
  }
  return {
    ...form,
    prepareMinutes: clamp(form.prepareMinutes + step, policy.minPrepareMinutes, policy.maxPrepareMinutes),
  }
}

/**
 * 编成面板上那两行数字（给要填数的那几层：联盟与国家，见 {@link rallyTakesNumbers}）：
 * 界与值一起下发，表现层不再自己夹取（同一份界在两处写的结局是滑条显示一个必然被服务端夹掉的上限）。
 */
export function rallyNumbersOf(form: RallyForm | null, policy: RallyPolicyView | null): readonly RallyNumberRow[] {
  if (form === null || policy === null) {
    return []
  }
  return [
    {
      field: 'maxMembers', value: form.maxMembers,
      min: policy.minMembers, max: policy.maxMembers,
      text: `${form.maxMembers}/${policy.maxMembers}人`,
    },
    {
      field: 'prepareMinutes', value: form.prepareMinutes,
      min: policy.minPrepareMinutes, max: policy.maxPrepareMinutes,
      text: `${form.prepareMinutes}分`,
    },
  ]
}

/** 政策没拉到时提交口那句人话（拉到就没有拦它的理由）。 */
export function rallyFormBlocked(form: RallyForm | null): string | null {
  return form === null ? '集结的人数与时长还没拉到，稍等一下再发起' : null
}
