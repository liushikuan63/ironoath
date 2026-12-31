/**
 * 职责：大地图上实体格的那一行字 —— 引擎无关，可脱离 Cocos 跑单测（B00 铁律 2）。
 * 依赖：`game/ui/ResourceNames`（资源中文名的唯一一份）。
 *
 * <p><b>为什么从 `scene/WorldMap.ts` 里搬出来</b：这个函数原本长在场景文件里，于是
 * "地图格子上印的是 `铁矿` 还是 `IRON`" 这条判据**只能靠跑真产物去看截图**，而默认缩放档
 * 根本不画资源格标签（`renderEntities` 只在 `zoom > 0` 时给文案），headless 又送不进触摸
 * —— 结果那道门永远走不到正向分支（台账 #269/#272 记的就是这件事）。搬进无引擎依赖的模块后，
 * 同一件事改成单测判：不需要浏览器、不需要缩放、不需要点得动任何东西。
 *
 * <p><b>纪律照旧</b>：只搬运服务端已经下发的字段，客户端一个都不自己判（等级、昵称、
 * 资源类型都照原样显示）。唯一允许的加工是**把枚举翻成中文名**，因为服务端给的是
 * `WOOD/STONE/IRON/GRAIN` 这种枚举原文，印给玩家读不出来（#255 同族）。
 */

import type { WorldEntity, WorldEntityType } from '../../net/generated/WorldProtocol'
import { resourceName } from '../ui/ResourceNames'

/**
 * 实体上的文字。空串表示这一格**不该画标签**，调用方不得把空串显示成 `null` 或 `undefined`。
 */
export function entityCaption(entity: WorldEntity): string {
  const level = entity.level === null ? '' : `Lv${entity.level}`
  switch (entity.type) {
    case 'CITY':
      return entity.ownerName ?? level
    case 'MONSTER':
      return level
    case 'RESOURCE':
      // 服务端只给 `WOOD/STONE/IRON/GRAIN` 这个枚举，格子上印原文玩家读不出（#255 同族）
      return entity.resourceType === null ? '' : resourceName(entity.resourceType)
    case 'BUILDING':
      return entity.allianceTag ?? level
    case 'GATE':
      return strategicTargetCaption(entity.displayName || '关卡',entity.terrainName)
    case 'CAPITAL':
      return strategicTargetCaption(entity.displayName || '王城',entity.terrainName)
    case 'FORTRESS':
      return strategicTargetCaption(entity.displayName || '要塞',entity.terrainName)
    case 'MARCH':
      return entity.load === null ? '' : `${entity.load}`
    case 'EMPTY':
    default:
      return ''
  }
}

function strategicTargetCaption(displayName: string,terrainName: string|null): string {
  return terrainName ? `${displayName} · ${terrainName}` : displayName
}

/** 概览只为选中项写状态行，避免满屏名牌。归属由本帧实体提供，旧回包缺字段时只报名称。 */
export function selectedEntityHint(entity: WorldEntity): string {
  const caption = entityCaption(entity)
  if (entity.type !== 'GATE' && entity.type !== 'CAPITAL' && entity.type !== 'FORTRESS') return caption
  if (entity.ownerName === null) return caption + ' · 中立'
  return entity.ownerName ? caption + ' · 归属 ' + entity.ownerName : caption
}

/** 名牌板子的高度（与 `WorldMap.drawCaptionPlate` 画的那一条一致，两处只此一份定义）。 */
export const CAPTION_PLATE_HEIGHT = 18
const PLATE_GAP = 2

/**
 * 名牌板子的宽度：按字数估（CJK 12px 字号 ≈ 每字 13px），上限 150。
 *
 * <p>为什么从视图里搬出来：藏牌要先知道牌有多宽。公式留在 `WorldMap` 里的话，
 * 纯函数就得抄第二份，而"抄第二份"正是本项目反复出问题的形状。
 */
export function captionPlateWidth(caption: string): number {
  return Math.min(150, 14 + caption.length * 13)
}

/** 名牌底板在 mapLayer 本地坐标中的左下角和尺寸。 */
export interface CaptionBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 名牌允许出现的矩形（mapLayer 本地坐标）。HUD 带与屏幕外的牌一律不画。 */
export interface CaptionViewport {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
}

export function captionBox(centerX: number, centerY: number, iconSize: number, caption: string): CaptionBox {
  const width = captionPlateWidth(caption)
  return {
    x: centerX - width / 2,
    y: centerY + iconSize / 2 + PLATE_GAP,
    width,
    height: CAPTION_PLATE_HEIGHT,
  }
}

/**
 * 谁的名牌在挤的时候留下：城 > 资源 > 联盟建筑 > 怪物 > 行军。
 *
 * <p>理由：玩家扫这张图最先要回答的是"这是谁的地盘"和"这里能采什么"，
 * 野怪等级在自己头上有图标形状可辨，行军名牌是自家队伍的临时信息、看一眼就够。
 */
const CAPTION_PRIORITY: Readonly<Record<WorldEntityType, number>> = {
  CITY: 0,
  RESOURCE: 1,
  BUILDING: 2,
  GATE: 0,
  CAPITAL: 0,
  FORTRESS: 0,
  MONSTER: 3,
  MARCH: 4,
  EMPTY: 5,
}

export function captionPriority(type: WorldEntityType): number {
  return CAPTION_PRIORITY[type] ?? CAPTION_PRIORITY.EMPTY
}

/** 参与藏牌判定的一个候选名牌。`key` 由调用方给（渲染器用 `type:id`），`pinned` 表示玩家正选中它。 */
export interface CaptionCandidate {
  readonly key: string
  readonly type: WorldEntityType
  readonly box: CaptionBox
  readonly pinned?: boolean
}

/** 本帧实际绘制的本体。即使没有文字，图标也参与避让。 */
export interface WorldCaptionMarker {
  readonly key: string
  readonly type: WorldEntityType
  readonly x: number
  readonly y: number
  readonly size: number
  readonly caption: string
  readonly selectedHint?: string
}

function boxesOverlap(a: CaptionBox, b: CaptionBox): boolean {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1
    && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1
}

function boxInsideViewport(box: CaptionBox, viewport: CaptionViewport): boolean {
  // 0.5px 容差只吸收世界坐标换算的取整误差；真的压进 HUD 时交集远大于它。
  const epsilon = 0.5
  return box.x >= viewport.minX - epsilon
    && box.x + box.width <= viewport.maxX + epsilon
    && box.y >= viewport.minY - epsilon
    && box.y + box.height <= viewport.maxY + epsilon
}

/**
 * 从一堆候选名牌里挑出"该画字"的那些：按优先级贪心占位，与已留下的牌相交就藏。
 *
 * <p>各牌已先绕开图标。缩放 1 时一格 30px，而一张最窄的牌 40px 宽、18px 高 ——
 * 横向相邻两格的两张牌**几何上就放不下**（实测 4 对压叠全是同一行、原点相差 30px）。
 * 挪位只会把冲突推到下一格，调字号是把缺陷藏进更小更难读的字里。
 *
 * <p>被 `pinned`（玩家选中）的那一张**一定留**，与它冲突的高优先牌反而让位 ——
 * 选中项被藏起来，玩家会以为点没生效。
 *
 * <p>结果与输入顺序无关（同优先级按 `key` 定序），所以同一帧重画不会让牌子闪来闪去。
 *
 * <p>传入 `viewport` 时，盒子超出安全区的候选先被裁掉，不参与占位 —— HUD 是另一层，
 * 不裁的话滚到屏幕边缘的实体牌必然压在顶按钮带或底导航带上。
 */
export function pickVisibleCaptions(
  candidates: readonly CaptionCandidate[], viewport?: CaptionViewport,
): Set<string> {
  const sorted = [...candidates].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
    const rank = captionPriority(a.type) - captionPriority(b.type)
    if (rank !== 0) return rank
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
  })
  const kept: CaptionCandidate[] = []
  for (const candidate of sorted) {
    if (candidate.box.width <= 0 || candidate.box.height <= 0) {
      continue
    }
    if (viewport !== undefined && !boxInsideViewport(candidate.box, viewport)) {
      continue
    }
    if (kept.some((other) => boxesOverlap(other.box, candidate.box))) {
      continue
    }
    kept.push(candidate)
  }
  return new Set(kept.map((candidate) => candidate.key))
}

/** 底板含 1px 描边。图标矩形比可见轮廓略宽，预留半个像素容纳描边。 */
function touchesIcon(box: CaptionBox, icon: WorldCaptionMarker): boolean {
  const half = icon.size / 2 + 0.5
  return box.x < icon.x + half && box.x + box.width > icon.x - half
    && box.y < icon.y + half && box.y + box.height > icon.y - half
}

/** 先避让所有图标，再按优先级藏掉相撞的牌。图标、名牌与选中环共用同一帧的位置。 */
export function layoutWorldCaptions(
  markers: readonly WorldCaptionMarker[], viewport: CaptionViewport, selectedKey: string | null,
): { boxes: Map<string, CaptionBox>; selectionHint: string | null } {
  const candidates: CaptionCandidate[] = []
  let selectionHint: string | null = null
  for (const marker of markers) {
    const { key, type, x, y, size, caption } = marker
    // 本体中心已出净区时，不能把牌留给底栏或相邻的另一格。
    if (x < viewport.minX || x >= viewport.maxX || y < viewport.minY || y >= viewport.maxY) continue
    const pinned = key === selectedKey
    if (pinned && marker.selectedHint && marker.selectedHint !== caption) selectionHint = marker.selectedHint
    if (!caption) continue
    const above = captionBox(x, y, size, caption)
    const gap = size / 2 + PLATE_GAP
    const choices = [above, { ...above, y: y - gap - above.height }]
    // 侧牌离本体中心较远，只为选中项、城池等大图标及行军倒计时启用。
    if (pinned || captionPriority(type) === 0 || type === 'MARCH') {
      const middle = y - above.height / 2
      choices.push({ ...above, x: x + gap, y: middle }, { ...above, x: x - gap - above.width, y: middle })
    }
    const box = choices.find(choice => boxInsideViewport(choice, viewport)
      && !markers.some(icon => touchesIcon(choice, icon)))
    if (box) candidates.push({ key, type, box, pinned })
    else if (pinned && !selectionHint) selectionHint = caption
  }
  const visible = pickVisibleCaptions(candidates)
  const boxes = new Map<string, CaptionBox>()
  for (const candidate of candidates) {
    if (visible.has(candidate.key)) boxes.set(candidate.key, candidate.box)
  }
  return { boxes, selectionHint }
}
