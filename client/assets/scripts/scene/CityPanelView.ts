/**
 * 职责：城建面板 —— 6×6 城内网格、建筑详情、升级、加速、收割（B03 §2/§3/§4）。
 * 依赖：cc（渲染）、game/city/CityPanel（展示数据组装，已单测）。
 *
 * <p>平面列表回答不了“我的城现在长什么样”，所以建筑按服务端下发的 gridX/gridY 放置。
 * 本场景仍然不做任何数值判断：升级、加速、收割全部由现有回调交给 AppRoot 和服务端裁定。
 */

import {
  _decorator, Color, Component, EventMouse, EventTouch, Graphics, Label, LabelOutline, Material, Node, Size, Sprite,
  UITransform, Vec2, Vec3, sys, view,
} from 'cc'
import {
  CITY_GRID_FALLBACK_SIZE, buildCityGrid, buildCityPanel, cancelMessage, collectMessage,
} from '../game/city/CityPanel'
import type { BuildingRow, CityGrid, CityPanelView as CityPanelData } from '../game/city/CityPanel'
import { offlineBuildingId } from '../game/offline/OfflineReport'
import { buildBuildChoices } from '../game/session/Choices'
import type {
  CityHarvestLearningResp, CityCancelResp, CityCollectResp, CityListResp, SpeedUpSource,
} from '../net/generated/CityProtocol'
import { ChoiceOverlay } from './ChoiceOverlay'
import { DIALOG_SCRIM, applyDialogButton, createDialogScroll, dialogContentRect, fitExistingDialog, observeDialogSize, paintCompactDialogFrame } from './DialogStyle'
import { dialogLayout } from '../game/ui/DialogLayout'
import {
  applyAnyIconSprite, applyCommandButton, applyFamilySprite, applyIconSprite, applySimpleSprite,
  applySlicedSprite, applyTiledSprite, artFrame, buildingIconKey, ensureFamily,
} from './ArtCatalog'
import { buildingArtContains, buildingArtFootRatio, buildingArtKey, PANEL_FRAME_BAND } from '../game/art/ArtFamilies'
import { applySystemUiFont, capWidth, oneLineFloorHeight } from './UiFont'
import { viewportSafeInsets } from './ViewportSafeArea'
import { guideBubbleLayout } from '../game/ui/GuideLayout'
import {
  CITY_PLAZA, DISTRICT_TINT_RGB, EAST_LANE, EAST_LANE_HALF_WIDTH, EAST_TERRACE_LANE,
  SCENE_GRID_WIDTH, SCENE_RUNTIME_HEIGHT, SCENE_RUNTIME_WIDTH,
  SCENE_STAGE_HEIGHT, SCENE_STAGE_WIDTH, SCENE_VIEW_HEIGHT, SCENE_VIEW_WIDTH,
  buildingIconSize, compareScenePlates, coversReferenceRoad, projectGatePlate, fitBuildingToRoads, referenceSceneSize, scenePanLimit,
  fitSceneLandmark, projectSceneLayout, scenePlatesBackToFront, scenePointInFootprint,
} from '../game/city/CitySceneAnchors'
import type { ProjectedPlate, SceneDistrict, SceneLayout } from '../game/city/CitySceneAnchors'

const { ccclass } = _decorator

const COLOR_BACKGROUND = new Color(22, 18, 16, 255)
const COLOR_PANEL = new Color(40, 33, 27, 255)
const COLOR_COPPER_GOLD = new Color(184, 134, 11, 255)
const COLOR_TEXT = new Color(226, 214, 190, 255)
const COLOR_TEXT_DIM = new Color(150, 140, 124, 255)
const COLOR_WARNING = new Color(200, 96, 64, 255)
const COLOR_TERRAIN_WARNING = new Color(255, 195, 142, 255)
const COLOR_TERRAIN_SUCCESS = new Color(207, 245, 165, 255)
const COLOR_GOOD = new Color(120, 176, 96, 255)
/**
 * 建筑名 / 等级字的描边色。城景是亮暗交错的厚涂，小字不描边就与城墙同亮度、几乎读不出来
 * （2026-09-26 的 1:1 裁剪目视：「伐木场」三个字压在城墙上时只剩轮廓可猜）。
 * 取近黑的暖色而不是纯黑：纯黑描边在亮山脊上会现出一圈硬边，反而更"贴"。
 */
const COLOR_LABEL_OUTLINE = new Color(12, 9, 7, 210)
/** 建筑铭牌只占基座下的一条窄带；冷暗铁与古铜细边对应日光灰石城景。 */
const COLOR_NAMEPLATE_IRON = new Color(30, 34, 33, 225)
const COLOR_CAST_SHADOW = new Color(43, 35, 26, 50)
const COLOR_CONTACT_SHADOW = new Color(36, 29, 23, 80)
const COLOR_NAMEPLATE_BRONZE = new Color(144, 119, 79, 235)
const COLOR_NAMEPLATE_IVORY = new Color(239, 232, 213, 255)
const NAMEPLATE_WIDTH = 96
const NAMEPLATE_HEIGHT = 22
const NAMEPLATE_Y = -16
const NAMEPLATE_BASE_SCALE = 5 / 6
const BUILD_MARKER_RX = 24
const BUILD_MARKER_RY = 11
// 原始贴图上缘透明留白占比。主城使用 512px 母版，其余为 256px。
const BUILDING_ROOF_INSET: Readonly<Record<string, number>> = {
  main_city: 5 / 512, lumber_camp: 62 / 256, quarry: 70 / 256, iron_mine: 45 / 256,
  academy: 14 / 256, archery_range: 52 / 256, barracks: 43 / 256, drill_ground: 43 / 256,
  embassy: 27 / 256, farm: 37 / 256, hospital: 28 / 256, siege_workshop: 41 / 256,
  stable: 41 / 256, wall: 39 / 256, warehouse: 41 / 256,
}
const LANDMARK_HUD_GAP = 4
const HEADER_CONTROL_WIDTH = 80
const HEADER_CONTROL_HEIGHT = 28
const HEADER_CONTROL_GAP = 8

/**
 * 五区地皮色。色值真源在 `CitySceneAnchors.DISTRICT_TINT_RGB`（引擎无关层）。
 * 运行时只画大块地势，不再逐格铺方块；区只决定环境色，不否决建筑。
 */
const GROUND_BY_DISTRICT = Object.fromEntries(
  (Object.keys(DISTRICT_TINT_RGB) as SceneDistrict[])
    .map((district) => [district, new Color(...DISTRICT_TINT_RGB[district], 28)]),
) as Readonly<Record<SceneDistrict, Color>>
const CONTENT_WIDTH_FALLBACK = SCENE_RUNTIME_WIDTH
const CONTENT_HEIGHT_FALLBACK = SCENE_RUNTIME_HEIGHT
const ROAD_COLOR = new Color(76, 66, 51, 225)
const PLAZA_COLOR = new Color(111, 99, 78, 225)
const WALL_SHADOW = new Color(18, 14, 12, 150)
const COTTAGE_WALL = new Color(76, 63, 49, 235)
const COTTAGE_ROOF = new Color(42, 45, 49, 245)
const TREE_COLOR = new Color(35, 55, 34, 220)
const PREVIEW_TINT = new Color(238, 226, 204, 222)

/**
 * 未建建筑的规划预览只决定“这座城看起来哪里像什么”，不参与 placement：
 * key 是 building.json 的 configId，值时 [gridX, gridY, iconScale]。
 * 真正的 placement 仍由服务器的 gridX/gridY 决定；一旦该 configId 已建，预览消失。
 */
const BUILDING_PREVIEWS: Readonly<Record<string, readonly [number, number, number]>> = {
  lumber_camp: [1, 1, 0.92],
  quarry: [0, 3, 0.92],
  farm: [0, 5, 0.96],
  iron_mine: [1, 3, 0.92],
  warehouse: [4, 3, 0.96],
  barracks: [1, 2, 0.98],
  stable: [1, 4, 0.95],
  archery_range: [0, 4, 0.96],
  siege_workshop: [0, 1, 0.95],
  drill_ground: [1, 5, 0.92],
  hospital: [4, 1, 0.94],
  wall: [2, 5, 0.90],
  academy: [3, 2, 0.98],
  embassy: [4, 2, 0.96],
}

/** 左上光。以 512 主堡母版的立面转角分面，子节点继承翻面与缩放。 */
function paintKeepLighting(graphics: Graphics): void {
  type Point = readonly [number, number]
  const foot = 512 * (1 - buildingArtFootRatio('main_city'))
  const face = (color: Color, first: Point, ...rest: Point[]): void => {
    graphics.fillColor = color
    graphics.moveTo(first[0] - 256, foot - first[1])
    for (const [x, y] of rest) graphics.lineTo(x - 256, foot - y)
    graphics.close()
    graphics.fill()
  }
  // 材质按原色 × 2 × 分面色相乘，128 附近为中性，石缝、窗洞和浮雕仍取自原图。
  const sun = new Color(201, 195, 185, 255)
  const shade = new Color(79, 82, 89, 255)
  const halfShade = new Color(102, 104, 111, 255)
  const reflected = new Color(161, 158, 153, 255)
  // 主塔、前墙和城门。踏步上表面与旗帜保留原来的明度。
  face(shade, [230, 124], [306, 144], [306, 332], [269, 318], [269, 287], [230, 274])
  face(sun, [306, 144], [354, 122], [354, 242], [351, 249], [351, 318], [306, 337])
  face(halfShade, [240, 118], [270, 55], [305, 64], [291, 131])
  face(reflected, [291, 131], [305, 64], [330, 117], [306, 129])
  face(shade, [90, 278], [160, 301], [160, 397], [138, 398], [90, 378])
  face(shade, [160, 301], [254, 329], [254, 443], [230, 434], [230, 409], [160, 397])
  face(reflected, [254, 329], [270, 320], [270, 442], [254, 448])
  face(shade, [270, 334], [335, 355], [335, 468], [270, 444])
  face(sun, [335, 355], [429, 321], [429, 429], [335, 468])
  // 圆塔用窄带过渡。向原图右侧提亮，翻转后朝向画面左方。
  const tower = (x: number, y: number, width: number, height: number): void => {
    const bands = [shade, shade, halfShade, reflected, sun, sun]
    const edge = (i: number, offset: number): Point => [x + width * i / bands.length,
      y + offset + 4 * Math.sin(Math.PI * i / bands.length)]
    bands.forEach((color, i) => face(color, edge(i, 0), edge(i + 1, 0), edge(i + 1, height), edge(i, height)))
  }
  tower(45, 237, 43, 147)
  tower(431, 286, 39, 136)
}

/** 在参考图上补王庭前阶和街口铺石。坐标从原图左上角起算，向下为正。 */
function paintCityPaving(graphics: Graphics): void {
  type Point = readonly [number, number]
  const slab = (color: Color, first: Point, ...rest: Point[]): void => {
    graphics.fillColor = color
    graphics.moveTo(first[0], -first[1])
    for (const [x, y] of rest) graphics.lineTo(x, -y)
    graphics.close()
    graphics.fill()
  }
  const shadow = new Color(48, 38, 27, 172)
  const light = new Color(249, 228, 185, 152)
  const stone = [new Color(173, 155, 124, 177), new Color(201, 183, 150, 185),
    new Color(163, 149, 127, 174), new Color(187, 169, 138, 175), new Color(216, 199, 166, 183)]

  // 主堡正门与长阶同朝东南。短阶落在这块扇形平台里，四排踏面收至长阶首沿。
  const landing = (u: number, v: number): Point => [
    818 + 28 * v + (68 - 5 * v) * u,
    320 + 29 * v - (27 - 16 * v) * u,
  ]
  slab(shadow, landing(0, 0), landing(1, 0), landing(1, 1), landing(0, 1))
  for (let row = 0; row < 4; row++) {
    const near = row / 4, far = near + 0.23
    // 隔排错开半块，边砖收在石台轮廓内。
    const shift = (row % 2) / 2
    for (let col = 0; col < 3 + shift; col++) {
      const left = Math.max(0, (col - shift) / 3), right = Math.min(1, (col + 1 - shift) / 3) - 0.01
      slab(stone[(row * 2 + col * 3) % stone.length]!, landing(left, near), landing(right, near),
        landing(right, far), landing(left, far))
    }
  }
  for (let step = 0; step < 11; step++) {
    const x = 876 + step * 4.35, y = 341 + step * 5
    slab(shadow, [x - 32, y + 5], [x + 31, y - 6], [x + 36, y + 3], [x - 28, y + 14])
    slab(stone[step % stone.length]!, [x - 32, y + 5], [x + 31, y - 6], [x + 35, y - 2], [x - 29, y + 9])
    slab(light, [x - 30, y + 8], [x + 34, y - 3], [x + 35, y - 2], [x - 29, y + 9])
  }

  // 原图主路由西南转向北，东街斜穿广场。只补东街两侧的扇形空地，露出原有的石板和路口。
  const { x, y, rx, ry } = CITY_PLAZA
  const rim = (radius: number, degrees: number): Point => {
    const angle = degrees * Math.PI / 180
    return [x + rx * radius * Math.cos(angle), y + ry * radius * Math.sin(angle)]
  }
  // 外圈压深石缝，用窄亮边接住左上来光，沿路口逐排退让。
  const curb = new Color(79, 66, 53, 207)
  const lip = new Color(251, 229, 183, 222)
  const course = (radius: number, start: number, end: number, blocks: number): void => {
    const angle = (end - start) / blocks
    for (let i = 0; i < blocks; i++) {
      const a = start + i * angle, b = a + angle - 1
      const inner = radius - 0.2
      const face = stone[(i * 3 + blocks) % stone.length]!
      slab(radius === 1 ? curb : face, rim(radius, a), rim(radius, b), rim(inner, b), rim(inner, a))
      if (radius === 1) {
        slab(lip, rim(0.94, a), rim(0.94, b), rim(0.87, b), rim(0.87, a))
      }
    }
  }
  course(1, -80, -16, 6)
  course(0.78, -81, -34, 4)
  course(1, 18, 94, 7)
  course(0.78, 17, 86, 5)
  course(0.56, 16, 75, 3)
  course(0.34, 14, 41, 2)

  // 两座摊棚顺着东街错开。用同一副 31×18 的木架，按两侧铺石的斜率调整屋檐。
  const timber = new Color(69, 44, 29, 248)
  const canvas = new Color(239, 210, 155, 252)
  const counter = new Color(175, 119, 63, 250)
  const awning = (left: number, top: number, depth: number, fall: number, cloth: Color): void => {
    const at = (dx: number, dy: number): Point => [left + 42 * dx / 31, top + depth * dy / 18 + fall * dx / 31]
    slab(shadow, at(3, 13), at(23, 11), at(31, 15), at(26, 18), at(4, 15))
    for (const dx of [3, 23]) {
      const dy = (dx - 3) / 5
      slab(timber, at(dx, 6 + dy), at(dx + 2, 6 + dy), at(dx + 2, 14 + dy), at(dx, 14 + dy))
    }
    // 木台前脸比台面暗，让短屏下的篷面与地面之间仍有一层明暗变化。
    slab(timber, at(4, 10), at(24, 13), at(24, 17), at(4, 14))
    slab(counter, at(4, 10), at(24, 13), at(24, 15), at(4, 12))
    slab(timber, at(0, 7), at(24, 11), at(30, 8), at(25, 14), at(1, 10))
    slab(shadow, at(5, 0), at(28, 4), at(30, 8), at(24, 11))
    for (let i = 0; i < 4; i++) {
      const dx = i * 6
      slab(i % 2 === 0 ? cloth : canvas, at(dx + 5, i), at(dx + 11, i + 1),
        at(dx + 6, i + 8), at(dx, i + 7))
    }
  }
  awning(833, 607, 15.5, 5.5, new Color(160, 50, 32, 252))
  awning(833.5, 643, 18, 2, new Color(148, 76, 37, 252))
}

const BUILDING_DETAILS = [
  ['barracks', 'BarracksShields'], ['farm', 'FarmRows'], ['drill_ground', 'DrillYard'],
] as const

/** 以 256 像素母版的脚面为原点，沿原画轮廓保留总览下的辨识特征。 */
function paintBuildingDetail(graphics: Graphics, kind: typeof BUILDING_DETAILS[number][0]): void {
  const foot = 256 * (1 - buildingArtFootRatio(kind))
  const face = (color: Color, ...points: [number, number][]): void => {
    graphics.fillColor = color
    graphics.moveTo(points[0]![0] - 128, foot - points[0]![1])
    for (const [x, y] of points.slice(1)) graphics.lineTo(x - 128, foot - y)
    graphics.close()
    graphics.fill()
  }
  if (kind === 'drill_ground') {
    // 浅沙沿两侧围栏向后收窄，木人按前后排错开，留出中间的训练区。
    const wood = new Color(71, 42, 22, 243)
    const sun = new Color(244, 202, 125, 226)
    face(new Color(222, 182, 117, 173), [51, 177], [109, 139], [205, 165], [148, 198])
    face(new Color(250, 218, 154, 119), [69, 182], [122, 148], [186, 166], [136, 195])
    face(wood, [39, 165], [82, 151], [82, 159], [39, 173])
    face(sun, [39, 160], [82, 149], [82, 152], [39, 166])
    face(wood, [174, 180], [218, 164], [218, 171], [174, 189])
    face(sun, [174, 176], [218, 160], [218, 165], [174, 182])
    for (const [x, y] of [[108, 154], [146, 167]] as const) {
      face(wood, [x - 16, y + 31], [x - 4, y + 17], [x + 5, y + 18], [x + 15, y + 31], [x, y + 25])
      face(wood, [x - 20, y - 7], [x + 20, y + 1], [x + 20, y + 9], [x - 20, y + 1])
      face(wood, [x - 8, y - 13], [x + 8, y - 12], [x + 5, y + 25], [x - 5, y + 23])
      face(sun, [x - 6, y - 11], [x + 4, y - 10], [x + 4, y - 6], [x - 6, y - 7])
      face(new Color(168, 41, 24, 242), [x - 8, y - 4], [x + 8, y - 1], [x + 6, y + 10], [x - 8, y + 7])
    }
    return
  }
  if (kind === 'barracks') {
    for (const x of [109, 130]) {
      const y = x === 109 ? 162 : 168
      face(new Color(75, 42, 20, 214), [x - 2, y], [x + 18, y + 4], [x + 15, y + 22], [x + 6, y + 28], [x - 2, y + 17])
      face(new Color(175, 40, 28, 218), [x, y + 2], [x + 16, y + 5], [x + 13, y + 20], [x + 6, y + 25], [x, y + 16])
      face(new Color(239, 192, 97, 225), [x, y + 1], [x + 17, y + 4], [x + 16, y + 8], [x, y + 5])
      face(new Color(235, 179, 79, 211), [x + 6, y + 4], [x + 10, y + 5], [x + 8, y + 21], [x + 5, y + 18])
    }
    return
  }
  face(new Color(98, 67, 31, 170), [143, 187], [201, 165], [219, 180], [162, 202])
  for (let i = 0; i < 3; i++) {
    const x = 145 + 7 * i, y = 186 + 5 * i
    face(new Color(229, 175, 69, 199), [x, y], [x + 56, y - 20], [x + 60, y - 17], [x + 4, y + 4])
    face(new Color(253, 211, 113, 161), [x, y], [x + 56, y - 20], [x + 57, y - 19], [x + 1, y + 2])
  }
}

/** 支巷和墙顶走道错缝铺石。共用转角截面，避免路弯处留下草缝或叠出深色三角。 */
function paintStoneStrip(graphics: Graphics, lane: readonly (readonly [number, number])[], stone: readonly Color[],
                         half = EAST_LANE_HALF_WIDTH, mortar = new Color(84, 69, 48, 148)): void {
  type Point = readonly [number, number]
  const sections = lane.map(([x, y], i) => {
    const [x0, y0] = lane[Math.max(0, i - 1)]!
    const [x1, y1] = lane[Math.min(lane.length - 1, i + 1)]!
    const length = Math.hypot(x1 - x0, y1 - y0)
    return { x, y, nx: (y1 - y0) / length, ny: (x0 - x1) / length }
  })
  for (let i = 1; i < sections.length; i++) {
    const start = sections[i - 1]!, end = sections[i]!
    const at = (offset: number, t: number): Point => [
      start.x + (end.x - start.x) * t + offset * (start.nx + (end.nx - start.nx) * t),
      start.y + (end.y - start.y) * t + offset * (start.ny + (end.ny - start.ny) * t),
    ]
    const slab = (color: Color, left: number, right: number, from: number, to: number): void => {
      graphics.fillColor = color
      const [x, y] = at(left, from)
      graphics.moveTo(x, -y)
      for (const [u, v] of [at(right, from), at(right, to), at(left, to)]) graphics.lineTo(u, -v)
      graphics.close()
      graphics.fill()
    }
    slab(mortar, -half, half, 0, 1)
    for (let row = 0; row < 3; row++) {
      const seam = (i + row) % 2 === 0 ? -1.5 : 1.5
      const top = row / 3, bottom = (row + 0.85) / 3
      slab(stone[(i + row) % stone.length]!, -half, seam - 0.35, top, bottom)
      slab(stone[(i + row + 2) % stone.length]!, seam + 0.35, half, top, bottom)
    }
  }
}

/** 墙片原图中以 (392, 0) 为原点的塔面。只给向阳石材、绛旗和墙脚着色，保留砖纹。 */
function paintGateRelief(graphics: Graphics, pitched: boolean): void {
  if (!pitched) {
    graphics.fillColor = new Color(249, 213, 149, 76)
    graphics.rect(-62, -43, 116, 19)
    graphics.fill()
  }
  // 向阳石面和背光侧墙用半透明色，檐下保留原砖纹。
  const top = pitched ? 88 : 65
  graphics.fillColor = new Color(249, 216, 164, 76)
  graphics.rect(-70, -149, 95, 149 - top)
  graphics.fill()
  graphics.fillColor = new Color(27, 23, 20, 92)
  graphics.rect(38, -287, 36, 287 - top)
  graphics.fill()
  graphics.fillColor = new Color(30, 24, 16, 168)
  graphics.rect(-76, -top - 20, 152, 10)
  graphics.fill()
  // 沿原旗的中线悬挂。短屏仍留出可辨识的绛色、暗褶与金属横梁。
  graphics.fillColor = new Color(176, 40, 26, 220)
  graphics.moveTo(-47, -132)
  graphics.lineTo(37, -132)
  graphics.lineTo(30, -248)
  graphics.lineTo(-5, -271)
  graphics.lineTo(-40, -248)
  graphics.close()
  graphics.fill()
  graphics.fillColor = new Color(73, 22, 17, 150)
  graphics.moveTo(9, -132)
  graphics.lineTo(37, -132)
  graphics.lineTo(30, -248)
  graphics.lineTo(14, -258)
  graphics.close()
  graphics.fill()
  graphics.fillColor = new Color(241, 193, 104, 229)
  graphics.rect(-55, -139, 100, 11)
  graphics.fill()
  graphics.fillColor = new Color(28, 19, 12, 159)
  graphics.rect(-76, -303, 152, 25)
  graphics.fill()
}

function paintCottage(graphics: Graphics, x: number, y: number,
                      width: number, height: number): void {
  graphics.fillColor = COTTAGE_WALL
  graphics.rect(x - width / 2, y, width, height * 0.52)
  graphics.fill()
  graphics.fillColor = COTTAGE_ROOF
  graphics.moveTo(x - width * 0.58, y + height * 0.52)
  graphics.lineTo(x, y + height)
  graphics.lineTo(x + width * 0.58, y + height * 0.52)
  graphics.close()
  graphics.fill()
}

function paintTree(graphics: Graphics, x: number, y: number, size: number): void {
  graphics.fillColor = TREE_COLOR
  graphics.circle(x, y + size * 0.45, size * 0.55)
  graphics.circle(x - size * 0.35, y + size * 0.2, size * 0.42)
  graphics.circle(x + size * 0.35, y + size * 0.2, size * 0.42)
  graphics.fill()
}

function paintTent(graphics: Graphics, x: number, y: number,
                   width: number, height: number): void {
  graphics.fillColor = new Color(88, 56, 42, 230)
  graphics.rect(x - width / 2, y, width, height * 0.42)
  graphics.fill()
  graphics.fillColor = new Color(122, 48, 42, 238)
  graphics.moveTo(x - width * 0.62, y + height * 0.42)
  graphics.lineTo(x, y + height)
  graphics.lineTo(x + width * 0.62, y + height * 0.42)
  graphics.close()
  graphics.fill()
}

function paintRoad(graphics: Graphics, points: readonly (readonly [number, number])[],
                   width: number): void {
  const first = points[0]
  if (first === undefined) {
    return
  }
  graphics.strokeColor = ROAD_COLOR
  graphics.lineWidth = width
  graphics.moveTo(first[0], first[1])
  for (const point of points.slice(1)) {
    graphics.lineTo(point[0], point[1])
  }
  graphics.stroke()
}
/**
 * 36 格地皮投影进**整块可视区**（不再是卡片里的一个子矩形）。
 *
 * <p>为什么必须满屏：底图是铺满全屏的，而锚点原先只铺在 1240×560 的卡片内容区里，
 * 于是屏幕中部的热区永远对不上画面上真实建筑的位置（审计 §2.3）。
 * 现在两者都吃 `view.getVisibleSize()`，热区才能跟着底图走。
 */
const BASE_SCENE_LAYOUT = projectSceneLayout(SCENE_STAGE_WIDTH, SCENE_STAGE_HEIGHT, 6)

/**
 * 面板框的四角尺寸：**切分几何的唯一真源是 `ui/generated/ui/panel-kingdom-v1.png.meta` 的 border***，
 * 这里的常量只是把它交给布局用（两者由 `tests/ArtFamilies.test.ts` 对账，不一致就红）。
 */
const FRAME_BAND = PANEL_FRAME_BAND
// 程序地面的信息条下方没有参考图的高台主堡，可使用较长的渐变。
const HEADER_HEIGHT = 104
const ACTION_HEIGHT = 76
const ACTION_BUTTON_WIDTH = 82
const ACTION_BUTTON_HEIGHT = 32
/**
 * 底部导航条（PanelNav）占的高度（设计分辨率下的估算）。
 * 选择栏与提示文案要落在它上方 —— 否则会像审计里那条"底部导航盖住城门"一样互相压。
 */
const NAV_BAR_HEIGHT = 76
// 每段依次为原图裁框和在 1024 高外景中的上下沿。相邻段的交叠区用于从树林过渡到草坡和近岸。
const LANDSCAPE_WEST = [
  [216, 50, 288, 254, 0, 456],
  [1236, 536, 300, 164, 392, 704],
  [724, 804, 352, 220, 640, 1024],
] as const
const LANDSCAPE_EAST = [
  [380, 2, 324, 240, 0, 376],
  [0, 558, 300, 164, 320, 624],
  [1232, 780, 304, 244, 560, 1024],
] as const
const CITY_WALL_WIDTH = 140
const CITY_WALL_HEIGHT = 56
const CITY_WALL_ANGLE = 7
const CITY_GATE_HUD_CLEARANCE = 4
// A16 的北垣与东西墙根。工作视图中的墙脚折线在山岩、主堡和城门处收住。
// 只从背景墙片取无塔石墙。真实城防的门楼、标牌和命中仍由存档实例绘制。
const PERIMETER = [
  [[31, 212], [105, 166], [177, 126], [254, 93], [342, 75], [411, 98]],
  [[642, 132], [746, 159], [840, 178], [934, 198], [965, 234]],
  [[7, 297], [31, 212]], [[7, 297], [22, 376], [40, 433], [79, 459], [139, 473]],
  [[965, 234], [991, 300]], [[938, 487], [970, 397], [991, 300]],
  [[533, 571], [641, 574], [765, 572], [875, 571], [938, 487]],
] as const

function buildCityPerimeter(ground: Node, scale: number, paving: Graphics): void {
  const perimeter = new Node('CityPerimeter')
  perimeter.layer = ground.layer
  ground.addChild(perimeter)
  perimeter.setScale(scale, scale, 1)
  const source = { x: 0, y: 88, width: 304, height: 215 }
  const walks: [number, number][][] = []
  const pixel = scale / paving.node.scale.x
  const top = paving.node.position.y / paving.node.scale.y - SCENE_VIEW_HEIGHT * pixel / 2
  for (const path of PERIMETER) {
    const course = new Node('RampartCourse')
    course.layer = ground.layer
    perimeter.addChild(course)
    for (let i = 1; i < path.length; ++i) {
      const [x, y] = path[i - 1]!, [endX, endY] = path[i]!
      const length = Math.hypot(endX - x, endY - y)
      const half = Math.atan2(y - endY, endX - x) / 2
      // 将横轴投到坡向、纵轴保留竖直。沿两轴的角平分线分别缩放，不旋歪垛口和立柱。
      const slope = new Node('RampartSlope')
      slope.layer = ground.layer
      course.addChild(slope)
      slope.setPosition(new Vec3(x - SCENE_VIEW_WIDTH / 2, SCENE_VIEW_HEIGHT / 2 - y, 0))
      slope.angle = 45 + half * 180 / Math.PI
      slope.setScale(Math.cos(half) + Math.sin(half), Math.cos(half) - Math.sin(half), 1)
      const count = Math.max(1, Math.round(length / (y < 175 ? 20 : 26)))
      const step = length / count
      const width = step + 0.5
      // 沿视线的墙身投影很窄，露出俯视垛道；基准线取墙身中部，避免接头悬空。
      if (Math.abs(endY - y) > endX - x) {
        const walk: [number, number][] = []
        for (let j = 0; j <= count; ++j) {
          walk.push([(x + (endX - x) * j / count) * pixel, top + (y - 9 + (endY - y) * j / count) * pixel])
        }
        walks.push(walk)
      }
      for (let j = 0; j < count; ++j) {
        const piece = new Node('RampartStone')
        piece.layer = ground.layer
        slope.addChild(piece)
        const offset = j * step * Math.SQRT1_2
        piece.setPosition(new Vec3(offset, -offset, 0))
        piece.angle = -45
        if (!applySimpleSprite(piece, 'city.wall', width, width * source.height / source.width, source)) {
          perimeter.destroy()
          return
        }
        piece.getComponent(UITransform)!.setAnchorPoint(0, 0)
        const sprite = piece.getComponent(Sprite)
        if (sprite) sprite.color = new Color(255, 252, 242, y < 175 ? 212 : 235)
      }
    }
  }
  // 所有墙片就绪后才填静态底层。缺图时不留下孤立的垛道。
  const stone = [new Color(145, 133, 107, 211), new Color(102, 94, 77, 207),
    new Color(130, 120, 103, 225), new Color(115, 104, 83, 218)]
  const mortar = new Color(35, 29, 21, 232)
  for (const walk of walks) paintStoneStrip(paving, walk, stone, 5.5 * pixel, mortar)
}

// 768×310 墙片的旗塔占 [312,472)。内缘各留 8 像素，塔脚依斜坡错层，塔身保持竖直。
const GATE_HEIGHT = 41
const WALL_SCALE = GATE_HEIGHT / 310
// 外翼只取无塔墙身，沿各自塔脚向外拼接，和旗塔一起参与铭牌避让。
const GATE_FLANKS = [
  { name: 'CityWallWest', x: 234.5, y: 472.75, cropX: 0, cropWidth: 480 },
  { name: 'CityWallEast', x: 406.25, y: 514.5, cropX: 304, cropWidth: 464 },
  { name: 'CityWallWestWing', x: 234.5 - (480 + 240) * WALL_SCALE / 2, y: 472.75, cropX: 72, cropWidth: 240 },
  // 取右段两块完整垛口到外侧木柱，末端停在下一块垛口之前。
  { name: 'CityWallEastWing', x: 406.25 + (464 + 120) * WALL_SCALE / 2, y: 514.5, cropX: 551, cropWidth: 120 },
].map(({ name, x, y, cropX, cropWidth }) => ({
  name, cropX, cropWidth, width: cropWidth * WALL_SCALE,
  x: x - SCENE_VIEW_WIDTH / 2, y: SCENE_VIEW_HEIGHT / 2 - y,
}))
// 低墙咬住塔脚，取原片下半部的无旗垛口。斜坡南侧的路缘更低，不能沿塔顶等高平伸。
const GATE_JAMBS = [
  { tower: 'CityWallWest', x: 273.5, y: 479.5, height: 15, cropX: 72, cropWidth: 220 },
  { tower: 'CityWallEast', x: 368.5, y: 511.5, height: 17, cropX: 482, cropWidth: 194 },
].map(jamb => ({ ...jamb, width: 15, x: jamb.x - SCENE_VIEW_WIDTH / 2, y: SCENE_VIEW_HEIGHT / 2 - jamb.y }))
// 城墙母版的门洞是不透明闸门，只用两侧旗塔，石路和门洞之间不铺跨路贴图。
const GATE_TOWERS = [
  { name: 'GateTowerWest', left: 245.32, top: 452.75, ratio: 0.27, crop: { x: 20, y: 37, width: 84, height: 149 } },
  { name: 'GateTowerEast', left: 374, top: 494.75, ratio: 0.25, crop: { x: 138, y: 55, width: 112, height: 161 } },
].map(({ name, left, top, ratio, crop }) => ({
  name, crop, width: crop.width * ratio, height: crop.height * ratio,
  x: left + crop.width * ratio / 2 - SCENE_VIEW_WIDTH / 2,
  y: SCENE_VIEW_HEIGHT / 2 - top - crop.height * ratio / 2,
}))
const GATE_BOUNDS = [...GATE_FLANKS.map(wall => ({ ...wall, height: GATE_HEIGHT })), ...GATE_JAMBS, ...GATE_TOWERS]
const GATE_BOTTOM = Math.min(...GATE_BOUNDS.map(wall => wall.y - wall.height / 2))
/** 右上角「一键收割」与左下角「学院 · 研究」共用的键宽（origin 线的实测值）。 */
const CORNER_KEY_WIDTH = 132

/** Place the flanking wall band above the fixed city action controls after the live camera transform. */
function cityGateWallCenterY(contentHeight: number, safeBottom: number, decorScale: number,
                             stageY: number, stageScale: number): number {
  const actionBarTop = -contentHeight / 2 + safeBottom + NAV_BAR_HEIGHT + ACTION_HEIGHT
  const angle = CITY_WALL_ANGLE * Math.PI / 180
  const halfHeight = decorScale * (CITY_WALL_WIDTH / 2 * Math.sin(angle)
    + CITY_WALL_HEIGHT / 2 * Math.cos(angle))
  return (actionBarTop + CITY_GATE_HUD_CLEARANCE - stageY) / stageScale + halfHeight
}

/**
 * 内城镜头（用户 2026-09-26：「内城地图要可以放大缩小，默认为放大，只显示主城周围建筑」）。
 *
 * <p>**为什么默认是放大而不是"整城尽收"**：36 格铺满 960×600 时，一格只有 ~150 物理像素宽，
 * 建筑正稿缩到那个尺寸就读不出造型，玩家也分不清哪栋是哪栋（审计 §5.3「信息辨识度极低」）。
 * 默认 1.5 倍并对准主堡，让主体与基座铭牌留在顶部文字和底部操作栏之间，
 * 想看全城就缩小（下限 1.0 = 改动前那一屏，一寸不多留）。
 *
 * <p>**缩放的是"城景舞台"这一个容器**（底图 + 36 格），HUD（资源条 / 选择栏 / 提示）不跟着缩：
 * 读数与按钮的尺寸是排版契约，缩放了就会与量具钉的几何分家。
 */
// At the minimum supported landscape viewport the registered outer anchors must fit
// between the fixed resource plate and bottom navigation without shrinking the buildings
// below a readable scale. The stationary backing canvas permits this sub-1 overview.
const CITY_ZOOM_MIN = 0.6
const CITY_ZOOM_MAX = 2.4
const CITY_ZOOM_DEFAULT = 1.5
const CITY_ZOOM_MID_VIEW = 0.95
const CITY_ZOOM_STEP = 0.3
const ZOOM_BUTTON_WIDTH = 40
const ZOOM_BUTTON_HEIGHT = 34

type RowAction = 'build' | 'upgrade' | 'speedAd' | 'speedGold' | 'collect' | 'pause' | 'resume' | 'cancel'

function defaultCityZoom(height: number, reference = false): number {
  if (height <= 360) return CITY_ZOOM_MIN
  // 参考图按宽度登记，短横屏多出来的高度逐步分给楼体和前庭，避免跨一像素就裁掉城门。
  if (reference) {
    const progress = Math.min(1, (height - 360) / (540 - 360))
    return CITY_ZOOM_MIN + (CITY_ZOOM_MID_VIEW - CITY_ZOOM_MIN) * progress
  }
  if (height <= 640) return CITY_ZOOM_MID_VIEW
  return CITY_ZOOM_DEFAULT
}

interface HudBounds {
  left: number
  right: number
  bottom: number
  top: number
}

/** 仅排版公共回执，队列和本地反馈仍用原文。四项金额每行一对，标题独占首行。 */
function resultHintLayout(text: string): { caption: string; width: number; height: number } {
  const groups = text.split(' · ')
  // 只识别“标题 项目 +数额”的排版结构。资源名、顺序及标题均来自上游原文。
  const first = groups[0]?.match(/^(\S+) (.+ \+\d+)$/)
  if (first && groups.length === 4 && groups.every(item => /^.+ \+\d+$/.test(item))) {
    const caption = first[1] + '\n' + first[2] + ' · ' + groups[1] + '\n' + groups.slice(2).join(' · ')
    // 每行两项六位数在 16px 下可排进 256px；更长的金额按每位 10px 预留。
    const digits = Math.max(...caption.split('\n').map(line => line.replace(/\D/g, '').length))
    const width = Math.min(540, 256 + Math.max(0, digits - 12) * 10)
    return { caption, width, height: ACTION_HEIGHT - 8 }
  }
  const width = Math.max(168, text.length * 16 + 24)
  const multiline = width > 540 || text.includes('\n')
  return { caption: text, width: Math.min(540, width), height: multiline ? 54 : 32 }
}

/** 先扣掉固定控件的并集，重叠的 HUD 只计一次。后续排入的楼牌不参与楼体可见性。 */
function sceneAreaMeasure(viewport: HudBounds, hud: readonly HudBounds[]): (box: HudBounds) => number {
  let visibleRegions = [viewport]
  for (const obstacle of hud) {
    visibleRegions = visibleRegions.flatMap(region => {
      const left = Math.max(region.left, obstacle.left), right = Math.min(region.right, obstacle.right)
      const bottom = Math.max(region.bottom, obstacle.bottom), top = Math.min(region.top, obstacle.top)
      if (left >= right || bottom >= top) return [region]
      return [{ ...region, right: left }, { ...region, left: right },
        { left, right, bottom: region.bottom, top: bottom },
        { left, right, bottom: top, top: region.top }]
        .filter(box => box.left < box.right && box.bottom < box.top)
    })
  }
  return box => visibleRegions.reduce((area, region) => area
    + Math.max(0, Math.min(box.right, region.right) - Math.max(box.left, region.left))
    * Math.max(0, Math.min(box.top, region.top) - Math.max(box.bottom, region.bottom)), 0)
}

/** 铭牌保护区包含左侧暂停点和下方进度条。 */
function projectNameplateBounds(x: number, y: number, zoom: number, stageX: number, stageY: number,
                                width = NAMEPLATE_WIDTH, scale = NAMEPLATE_BASE_SCALE): HudBounds {
  return {
    left: (x - (width / 2 + 8) * scale) * zoom + stageX,
    right: (x + width / 2 * scale) * zoom + stageX,
    bottom: (y + (NAMEPLATE_Y - 15) * scale) * zoom + stageY,
    top: (y + (NAMEPLATE_Y + 13.5) * scale) * zoom + stageY,
  }
}

interface GridTileRefs {
  readonly node: Node
  readonly graphics: Graphics
  /** 主体保持母版原色；交互反馈只画在真实基座上。 */
  readonly icon: Node
  /** 真实铭牌锚点与本格同坐标，统一放在所有楼体之后绘制，继承同一镜头变换。 */
  readonly labelAnchor: Node
  readonly nameplate: Node
  readonly nameplateGraphics: Graphics
  readonly levelLabel: Label
  /**
   * 建筑名。#257 曾把它和状态一起收进选择栏，理由是"脚印只有 24~45 高塞不下三行字" ——
   * 三行确实塞不下，但**一行**塞得下，而收进选择栏换来两个代价：
   * ① 36 格再也看不出"哪栋是哪栋"，要点一下才知道；② 显示名这条链路（#255 整格在修的东西）
   *    变成"必须点中才可见"，量具点不动格子时就完全无法验收 —— 本轮就是这么暴露的。
   * 状态仍留在选择栏（它本来就有描边 / 进度条 / 暂停点三种非文字表达）。
   */
  readonly nameLabel: Label
  /** 这一格投影后的落点与尺寸；视图照抄，不再自己算坐标。 */
  plate: ProjectedPlate
  gate?: { readonly plot: ProjectedPlate; readonly towers: readonly { node: Node; part: typeof GATE_TOWERS[number] }[] }
  hasBuildingArt?: boolean
}

/**
 * 职责：内城主面板 —— 建筑升级与加速、收割、学习引导的开关与出口。
 * 依赖：数据经 `attach` 推来；写动作（`onUpgrade` / `onSpeedUp` / `onCollect`）一律抛回 AppRoot。
 */

@ccclass('CityPanelView')
export class CityPanelView extends Component {
  private buildButtonBoundsInCard(): HudBounds | null {
    const button = this.selectionBar?.getChildByName('DetailBuildButton')
    const transform = button?.getComponent(UITransform)
    const cardTransform = this.card?.getComponent(UITransform)
    if (button == null || transform == null || cardTransform == null) return null
    const points = [
      new Vec3(-transform.anchorX * transform.width, -transform.anchorY * transform.height, 0),
      new Vec3((1 - transform.anchorX) * transform.width, -transform.anchorY * transform.height, 0),
      new Vec3(-transform.anchorX * transform.width, (1 - transform.anchorY) * transform.height, 0),
      new Vec3((1 - transform.anchorX) * transform.width, (1 - transform.anchorY) * transform.height, 0),
    ].map(point => cardTransform.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(point)))
    return { left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
      bottom: Math.min(...points.map(point => point.y)), top: Math.max(...points.map(point => point.y)) }
  }

  private resp: CityListResp | null = null
  private panel: CityPanelData | null = null
  private offsetMs = 0
  private lastRenderedSecond = -1
  private pending: CityListResp | null = null

  private card: Node | null = null
  private backgroundNode: Node | null = null
  /** 城景舞台：底图 + 36 格都在这个容器里。缩放与平移只动它，HUD 不跟着缩。 */
  private stage: Node | null = null
  /** 当前缩放倍数，以及镜头对准的那个点（舞台本地坐标）。 */
  private zoom = CITY_ZOOM_DEFAULT
  private focusX = 0
  private focusY = 0
  /** 玩家自己动过镜头（缩放 / 拖动）之后就不再按数据自动回中 —— 否则每次刷新都把玩家拽回主堡。 */
  private viewAdjusted = false
  /** 单指拖动与双指捏合的上一次触点（屏幕像素；差值除以 zoom 才是舞台上的位移）。 */
  private lastPointerX = 0
  private lastPointerY = 0
  private pinchDistance = 0
  /** 上一次布局用的视口尺寸；与当前不符就整棵重建（resize 不重排是审计 §5.2 的硬缺陷）。 */
  private lastViewWidth = 0
  private lastViewHeight = 0
  private referenceStage = false
  private frameGraphics: Graphics | null = null
  /** 城景内容区 = 整块可视区；onLoad 时按 `view.getVisibleSize()` 定，回退值见常量。 */
  private contentWidth = CONTENT_WIDTH_FALLBACK
  private contentHeight = CONTENT_HEIGHT_FALLBACK
  private safeInsets = { left: 0, right: 0, top: 0, bottom: 0 }
  /** 36 格落点；与 `contentWidth/Height` 同源，参考图模式下它就是建筑与热区的唯一位置来源。 */
  private sceneLayout: SceneLayout =
    projectSceneLayout(CONTENT_WIDTH_FALLBACK, CONTENT_HEIGHT_FALLBACK, 0)
  /** 程序化装饰层的缩放（只在没有参考图时用）。 */
  private decorScale = 1
  /** reference 地形的实际尺寸，供舞台拖缩夹取。 */
  private terrainWidth = CONTENT_WIDTH_FALLBACK
  private terrainHeight = CONTENT_HEIGHT_FALLBACK
  private headerLabel: Label | null = null
  /** 资源行数超过那 6 颗固定 Label 时，多出来的部分在这里显式说一句，不静默丢 */
  private resourceOverflowLabel: Label | null = null
  /** 资源板可由玩家收起以查看其后的建筑；重建与秒级刷新保留该选择。 */
  private resourcesExpanded = true
  private cityGuideVisible = false
  private positionResourceControls: ((guideVisible: boolean) => void) | null = null
  private resourceToggleLabel: Label | null = null
  private queueLabel: Label | null = null
  private queueDetails: { node: Node; labels: readonly Label[]; layout: (reset?: boolean) => void } | null = null
  private readonly resourceLabels: Label[] = []
  private messageLabel: Label | null = null
  /** 只清理选地流程自己的提示，showBlocked 写入的真实反馈由公共消息通路保留。 */
  private buildPromptVisible = false
  private messageFramingBounds: HudBounds | null = null
  placeResultHint: ((text: string) => (HudBounds & { caption: string }) | null) | null = null
  private layoutFeedbackForNameplate: ((caption: HudBounds | null, showMessage: boolean, showOverflow: boolean) => void) | null = null
  /** 主城图标与铭牌是真实城景镜头子节点，供Guide按当前相机避让。 */
  private mainCityIcon: Node | null = null
  private mainNameplate: Node | null = null

  private readonly gridTiles: GridTileRefs[] = []
  private buildingShadows: Graphics | null = null
  private keepLightMaterial: Material | null = null
  private nameplateLayoutKey = ''
  private readonly cameraCaptions: Array<{ anchor: Node; position: Vec3 | null }> = []
  private readonly previewNodes = new Map<string, Node>()
  private selectedId: string | null = null
  private buildMode = false
  /** 选地/选择器取消后返回仍存在的原选择，不把主堡选择清除当作建造入口。 */
  private buildSelectionId: string | null = null
  private selectedTitle: Label | null = null
  private selectedStatus: Label | null = null
  /** 仅选中态避让的基准锚点；下一次场景布局前先恢复，避免把补偿累积进默认铭牌布局。 */
  private selectedNameplateBase: { readonly anchor: Node; readonly position: Vec3 } | null = null
  /** Temporary camera/HUD avoidance for the main-city caption while another building is selected. */
  private mainNameplateBase: { readonly anchor: Node; readonly position: Vec3 } | null = null
  private selectionBar: Node | null = null
  private selectionBarBackground: Node | null = null
  private readonly actionButtons = new Map<Node, RowAction>()
  private buildPicker: ChoiceOverlay | null = null

  onUpgrade: ((configId: string, gridX?: number, gridY?: number) => void) | null = null
  onSpeedUp: ((buildingId: string, source: SpeedUpSource) => void) | null = null
  private harvestLearning: CityHarvestLearningResp | null = null
  private collectAllButton: Node | null = null
  private resourceTutor: Node | null = null
  /** 沿用既有城内 Guide 抑制回调；多个本地详情打开时按可见并集通知。 */
  onResourceTutorialVisibility: ((visible: boolean) => void) | null = null
  onOpenHarvestQuest: (() => void) | null = null

  /** 引导播放时把右侧资源并回左侧，收展仍由玩家控制。 */
  setCityGuideVisible(visible: boolean): void {
    if (this.cityGuideVisible === visible) return
    this.cityGuideVisible = visible
    this.positionResourceControls?.(visible)
    if (this.referenceStage && this.panel !== null) this.renderGrid(buildCityGrid(this.panel.rows))
  }

  /**
   * 当前Guide可见的真实障碍节点。只提供玩家此刻能看见的主堡与文字/动作自身盒，
   * 不把整条选择栏或空消息槽当障碍；Guide负责用UITransform四角换到自己的局部坐标。
   */
  guideObstacleNodes(): readonly Node[] {
    const nodes: Node[] = []
    const add = (node: Node | null, requireText = false): void => {
      if (node === null || !node.activeInHierarchy) return
      const box = node.getComponent(UITransform)
      if (box === null || box.width <= 0 || box.height <= 0) return
      if (requireText && (node.getComponent(Label)?.string ?? '').trim().length === 0) return
      nodes.push(node)
    }
    add(this.mainCityIcon)
    add(this.mainNameplate)
    for (const node of this.mainNameplate?.children ?? []) {
      if (node.getComponent(Label) !== null) add(node, true)
    }
    add(this.messageLabel?.node ?? null, true)
    add(this.resourceOverflowLabel?.node ?? null, true)
    // 资源教学入口与研究入口都是城内可见、可点击的固定 HUD。
    // Guide 必须在它们旁边落位，不能只避让主堡和底部动作栏。
    add(this.collectAllButton)
    add(this.card?.getChildByName('TechOpenButton') ?? null)
    for (const name of ['ResourcePlate', 'ResourcePlateRight', 'ResourceToggleButton', 'ReturnMainCityButton']) {
      add(this.card?.getChildByName(name) ?? null)
    }
    add(this.selectedTitle?.node ?? null, true)
    add(this.selectedStatus?.node ?? null, true)
    if (this.selectionBar?.activeInHierarchy) {
      for (const [button] of this.actionButtons) add(button)
    }
    return nodes
  }

  attachHarvestLearning(resp: CityHarvestLearningResp): void {
    const unlockedBefore = this.harvestLearning?.collectAllUnlocked === true
    this.harvestLearning = resp
    const button = this.collectAllButton
    if (button !== null) {
      button.getChildByName('Caption')!.getComponent(Label)!.string = resp.collectAllUnlocked ? '一键收割' : '资源教学'
      const box = button.getComponent(UITransform)!
      applyCommandButton(button, 'normal', box.width, box.height)
    }
    if (!unlockedBefore && resp.collectAllUnlocked) this.showMessage(resp.unlockReason, COLOR_GOOD)
    this.renderSelection(this.panel?.rows.find(row => row.id === this.selectedId) ?? null)
  }

  private openResourceTutorial(index = 0): void {
    const learning = this.harvestLearning
    if (learning === null) { this.showMessage('资源资料加载中，请稍后再试。', COLOR_TEXT_DIM); return }
    const resource = learning.resources[index]
    if (resource === undefined) return
    this.resourceTutor?.destroy()
    const dialog = new Node('ResourceTutorialPanel')
    dialog.layer = this.node.layer; this.node.addChild(dialog); dialog.addComponent(UITransform)
    dialog.on('touch-start', () => {}, this)
    this.resourceTutor = dialog
    this.publishCityModalVisibility()
    const title = this.addLabel(dialog, 'ResourceTutorialTitle', 0, 0, COLOR_COPPER_GOLD, 22)
    title.string = resource.name + ' · ' + (index + 1) + '/' + learning.resources.length
    const wrapped = createDialogScroll(dialog, 'ResourceTutorialViewport', 1, 1, 0, 0)
    const body = this.addLabel(wrapped.content, 'ResourceTutorialBody', 0, 0, COLOR_TEXT, 18)
    body.string = resource.description + '\n\n' + (resource.manualRequired
      ? (resource.manuallyCollected ? '已完成本资源的手动采集。' : '请选择对应资源建筑，等待产出后手动收割。')
      : '本资源只需了解用途，不计入四种手动采集。') + '\n\n' + learning.unlockReason
    const close = () => {
      dialog.destroy(); if (this.resourceTutor === dialog) this.resourceTutor = null
      this.publishCityModalVisibility()
    }
    const actions: Array<{ name: string; caption: string; enabled: boolean; action: () => void }> = [
      { name: 'ResourceTutorialPrev', caption: '上一种', enabled: index > 0, action: () => this.openResourceTutorial(index - 1) },
      { name: 'ResourceTutorialCollect', caption: resource.manualRequired ? '手动收割' : '用途说明',
        enabled: resource.manualRequired && resource.collectableBuildingId !== null,
        action: () => { close(); if (resource.collectableBuildingId !== null) this.onCollect?.(resource.collectableBuildingId) } },
      { name: 'ResourceTutorialNext', caption: '下一种', enabled: index + 1 < learning.resources.length,
        action: () => this.openResourceTutorial(index + 1) },
      { name: 'ResourceTutorialQuest', caption: '任务领奖', enabled: this.onOpenHarvestQuest !== null,
        action: () => { close(); this.onOpenHarvestQuest?.() } },
      { name: 'ResourceTutorialClose', caption: '返回城内', enabled: true, action: close },
    ]
    const buttons = actions.map(action => {
      const node = new Node(action.name); node.layer = dialog.layer; dialog.addChild(node)
      node.addComponent(UITransform); node.addComponent(Graphics)
      const label = this.addLabel(node, 'Caption', 0, 0, action.enabled ? COLOR_TEXT : COLOR_TEXT_DIM, 16)
      label.string = action.caption
      if (action.enabled) node.on('touch-end', action.action, this)
      return { node, label, enabled: action.enabled }
    })
    const layout = () => {
      const area = dialogContentRect(this.node), rect = dialogLayout(area, 600, 400)
      dialog.getComponent(UITransform)!.setContentSize(rect.width, rect.height)
      dialog.setPosition(new Vec3(area.x + area.width / 2, rect.centerY, 0))
      paintCompactDialogFrame(dialog, rect.width, rect.height)
      const top = rect.innerTop - rect.centerY, bottom = rect.innerBottom - rect.centerY
      title.node.getComponent(UITransform)!.setContentSize(rect.innerWidth, 30)
      title.lineHeight = 28; title.overflow = Label.Overflow.SHRINK; title.enableWrapText = false
      title.node.setPosition(new Vec3(0, top - 15, 0))
      const viewportHeight = Math.max(1, top - bottom - 30 - 12 - 38 - 12)
      wrapped.node.getComponent(UITransform)!.setContentSize(rect.innerWidth, viewportHeight)
      wrapped.node.setPosition(new Vec3(0, top - 42 - viewportHeight / 2, 0))
      const offset = wrapped.scroll.getScrollOffset()
      body.node.getComponent(UITransform)!.setContentSize(rect.innerWidth - 16, 28)
      body.lineHeight = 26; body.enableWrapText = true; body.overflow = Label.Overflow.RESIZE_HEIGHT
      body.horizontalAlign = Label.HorizontalAlign.LEFT; body.verticalAlign = Label.VerticalAlign.TOP
      body.updateRenderData(true)
      const contentHeight = Math.max(viewportHeight, body.node.getComponent(UITransform)!.height)
      body.node.setPosition(new Vec3(0, -body.node.getComponent(UITransform)!.height / 2, 0))
      wrapped.content.getComponent(UITransform)!.setContentSize(rect.innerWidth, contentHeight)
      wrapped.content.setPosition(new Vec3(0, viewportHeight / 2, 0))
      wrapped.scroll.scrollToOffset(new Vec2(0, Math.max(0, Math.min(offset.y, contentHeight - viewportHeight))), 0)
      const width = (rect.innerWidth - 8 * (buttons.length - 1)) / buttons.length
      buttons.forEach((button, i) => {
        button.node.setPosition(new Vec3((i - (buttons.length - 1) / 2) * (width + 8), bottom + 19, 0))
        applyDialogButton(button.node, button.enabled, width, 38)
        button.label.node.getComponent(UITransform)!.setContentSize(width - 8, 28)
        button.label.lineHeight = 24; button.label.overflow = Label.Overflow.SHRINK; button.label.enableWrapText = false
      })
    }
    layout(); observeDialogSize(dialog, layout)
  }

  onCollect: ((buildingId: string | null) => void) | null = null
  /**
   * 点资源条上的「体力」那一行（B09 §5）。
   *
   * <p>为什么挂在**那一行**而不是别处：体力是资源条上的一员（配置表把它做成资源行），
   * 玩家看到「体力 87/100」的第一反应就是点它 —— 而在此之前那一行**点了什么都不会发生**
   * （`/stamina` 与 `/stamina/buy` 一处调用都没有）。
   */
  onStamina: (() => void) | null = null
  /** 暂停/恢复升级（B03 §2）。两个回调分开：面板不做"当前该发哪个"的判断，状态由服务端说了算。 */
  onPause: ((buildingId: string) => void) | null = null
  onResume: ((buildingId: string) => void) | null = null
  /** 取消升级（B03 §2 的另一半，返还 60%）。返还额由服务端算，这里只负责把意图发出去。 */
  /** 玩家点了「取消」这一行的建造。返还多少由服务端算，本场景只把回执念出来 */
  onCancelBuild: ((buildingId: string) => void) | null = null
  /** 卡片左下角那颗「学院 · 研究」：打开全局研究页（V03-a-S1 的读侧 + #323 的写侧都在那一页） */
  onOpenTech: (() => void) | null = null

  override onLoad(): void {
    const size = view.getVisibleSize()
    this.setup(size.width, size.height)
    this.lastViewWidth = size.width
    this.lastViewHeight = size.height
    // 建筑正稿族按需拉取：先画一帧图集小图标，正稿到了补一帧；拉不到就停在图集上。
    // 不进启动预载。主城 512px、其余 256px 共约 396KB，放在 resources 分包，
    // 换掉旧 128px 是为了让自由城景里主堡像地标，而不是一个缩略图标。
    ensureFamily('building').then((loaded) => {
      if (loaded > 0 && this.isValid) {
        this.syncPreviews()
        this.render()
      }
    })
    this.renderGrid(buildCityGrid([]))
    this.renderSelection(null)

    if (this.pending !== null) {
      const pending = this.pending
      this.pending = null
      this.attach(pending, this.offsetMs)
    }
  }

  /**
   * 按一块可视区把面板整棵搭起来。抽成方法是为了 resize 时能原样重建 ——
   * 内容区尺寸、锚点投影、背景底图、顶部渐变、选择栏位置全都依赖它，
   * 散在 `onLoad` 里就没法重跑（姊妹审计 §5.2 记的硬缺陷）。
   */
  private setup(width: number, height: number): void {
    this.contentWidth = width
    this.contentHeight = height
    if (!this.viewAdjusted) {
      this.zoom = defaultCityZoom(height)
      this.focusX = 0
      this.focusY = 0
    }
    this.safeInsets = viewportSafeInsets(width, height)
    const fit = artFrame('city.scene.reference') === null ? 'contain' : 'cover'
    this.sceneLayout = projectSceneLayout(width, height, 0, fit)
    this.terrainWidth = width
    this.terrainHeight = height
    this.decorScale = this.sceneLayout.scale / BASE_SCENE_LAYOUT.scale
    this.buildBackground(width, height)
    const card = new Node('Card')
    card.layer = this.node.layer
    this.node.addChild(card)
    card.addComponent(UITransform).setContentSize(new Size(width, height))
    this.card = card
    this.buildCard()
    this.layoutCard()
    if (!this.viewAdjusted && this.zoom === CITY_ZOOM_MIN) this.zoomTo(this.zoom)
    else this.setFocus(this.focusX, this.focusY)
    this.buildPicker = new ChoiceOverlay(card, '选择要建造的建筑', width - 24)
  }

  /** 拆掉 `setup` 建的一切并清空引用；不碰 `resp`/`panel`，它们由调用方决定去留。 */
  private teardown(): void {
    this.buildPicker?.hide()
    this.buildPicker = null
    this.closeQueueDetails()
    this.backgroundNode?.destroy()
    this.backgroundNode = null
    // 舞台是 Background 的子节点，随它一起销毁；这里只断引用，免得留着指已销毁的节点
    this.stage = null
    this.card?.destroy()
    this.card = null
    this.gridTiles.length = 0
    this.buildingShadows = null
    this.cameraCaptions.length = 0
    this.nameplateLayoutKey = ''
    this.previewNodes.clear()
    this.actionButtons.clear()
    this.resourceLabels.length = 0
    this.positionResourceControls = null
    this.resourceOverflowLabel = null
    this.resourceToggleLabel = null
    this.headerLabel = null
    this.queueLabel = null
    this.messageLabel = null
    this.messageFramingBounds = null
    this.placeResultHint = null
    this.layoutFeedbackForNameplate = null
    this.mainCityIcon = null
    this.mainNameplate = null
    this.selectedTitle = null
    this.selectedStatus = null
    this.selectedNameplateBase = null
    this.mainNameplateBase = null
    this.selectionBar = null
    this.selectionBarBackground = null
    this.frameGraphics = null
    this.referenceStage = false
  }

  /**
   * 视口尺寸变了就按新尺寸整棵重建。
   *
   * <p>为什么在 `update` 里查而不是监听事件：Cocos 3.8 的 resize 事件在不同平台名字不一，
   * 而这里本来就有逐帧回调，比较两个数字比赌事件名可靠。比较放在秒级早退**之前**，
   * 否则 resize 要等下一次重绘才生效。
   */
  private relayoutIfResized(): void {
    const size = view.getVisibleSize()
    const safe = viewportSafeInsets(size.width, size.height)
    if (size.width === this.lastViewWidth && size.height === this.lastViewHeight
        && safe.left === this.safeInsets.left && safe.right === this.safeInsets.right
        && safe.top === this.safeInsets.top && safe.bottom === this.safeInsets.bottom) {
      return
    }
    this.lastViewWidth = size.width
    this.lastViewHeight = size.height
    this.teardown()
    this.setup(size.width, size.height)
    // 重建成默认帧再按现有数据补一帧：选中态由 `render` 依 `selectedId` 自动恢复，
    // 因为 `render` 只保留仍在 `panel.rows` 里的选中项。
    this.renderGrid(buildCityGrid([]))
    this.renderSelection(null)
    this.lastRenderedSecond = -1
    if (this.resp !== null) {
      this.panel = buildCityPanel(this.resp, this.offsetMs, sys.now())
      this.render()
    }
  }

  override onEnable(): void {
    this.publishCityModalVisibility()
  }

  override onDisable(): void {
    this.closeQueueDetails()
    this.publishCityModalVisibility()
  }

  override onDestroy(): void {
    this.resourceTutor?.destroy()
    this.resourceTutor = null
    this.closeQueueDetails()
    this.publishCityModalVisibility()
    this.onResourceTutorialVisibility = null
    this.onOpenHarvestQuest = null
    this.gridTiles.length = 0
    this.buildingShadows = null
    this.keepLightMaterial?.destroy()
    this.keepLightMaterial = null
    this.previewNodes.clear()
    this.actionButtons.clear()
    this.buildPicker?.hide()
    this.buildPicker = null
    this.onUpgrade = null
    this.onSpeedUp = null
    this.onCollect = null
    this.onStamina = null
    this.onPause = null
    this.onResume = null
    this.onCancelBuild = null
    this.onOpenTech = null
  }

  attach(resp: CityListResp, offsetMs: number): void {
    this.offsetMs = offsetMs
    if (this.card === null) {
      this.pending = resp
      return
    }
    this.resp = resp
    this.clearBuildPrompt()
    this.buildMode = false
    this.panel = buildCityPanel(resp, offsetMs, sys.now())
    this.lastRenderedSecond = -1
    this.render()
  }

  updateOffset(offsetMs: number): void {
    this.offsetMs = offsetMs
  }

  /** 取消建造的回执：退回来多少，照服务端给的数念。 */
  attachCancel(resp: CityCancelResp): void {
    this.showMessage(cancelMessage(resp, this.referenceStage), COLOR_GOOD)
  }

  attachCollect(resp: CityCollectResp): void {
    const message = collectMessage(resp)
    if (message === null) {
      return
    }
    this.showMessage(message.text, message.kind === 'done' ? COLOR_GOOD : COLOR_TEXT_DIM)
  }

  override update(): void {
    // 放在秒级早退之前：resize 要立刻生效，不能等下一次整帧重绘
    this.relayoutIfResized()
    const resp = this.resp
    if (resp === null) {
      return
    }
    const now = sys.now()
    const second = Math.floor(now / 1000)
    if (second === this.lastRenderedSecond) {
      return
    }
    this.panel = buildCityPanel(resp, this.offsetMs, now)
    this.render()
  }

  private buildBackground(width: number, height: number): void {
    const node = new Node('Background')
    node.layer = this.node.layer
    this.node.addChild(node)
    this.backgroundNode = node
    node.addComponent(UITransform).setContentSize(new Size(width, height))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BACKGROUND
    graphics.rect(-width / 2, -height / 2, width, height)
    graphics.fill()

    // 城景和装饰层共享舞台变换，销毁 Background 时一起释放。
    const stage = new Node('CityStage')
    stage.layer = node.layer
    node.addChild(stage)
    // 必须有铺满屏的 UITransform：触摸命中按它算，少了这层就收不到拖动与捏合
    stage.addComponent(UITransform).setContentSize(new Size(width, height))
    this.stage = stage
    this.wireStageInput(stage)

    const reference = new Node('CityReferenceScene')
    reference.layer = stage.layer
    stage.addChild(reference)
    const referenceFrame = artFrame('city.scene.reference')
    const cover = referenceSceneSize(this.sceneLayout.scale,
      referenceFrame?.originalSize.width ?? SCENE_RUNTIME_WIDTH,
      referenceFrame?.originalSize.height ?? SCENE_RUNTIME_HEIGHT)
    reference.addComponent(UITransform).setContentSize(new Size(cover.width, cover.height))
    if (applySimpleSprite(reference, 'city.scene.reference', cover.width, cover.height)) {
      this.referenceStage = true
      if (!this.viewAdjusted) this.zoom = this.defaultCameraZoom()
      this.terrainWidth = cover.width
      this.terrainHeight = cover.height
      if (cover.width * CITY_ZOOM_MIN < width) {
        this.buildLandscapeWings(stage, width)
      }
      this.buildLandscapeEnds(stage)
      const shore = new Node('CityNearShore')
      shore.layer = stage.layer
      stage.addChild(shore)
      // reference可拖入默认裁口外，触摸框也须覆盖整块地形，否则可见草地会失去后续拖动。
      stage.getComponent(UITransform)!.setContentSize(new Size(cover.width, cover.height))
      this.applyStageTransform()
      return
    }

    // 目录有 frame 而贴图应用失败时，也恢复备用网格的 contain 投影。
    this.sceneLayout = projectSceneLayout(width, height, 0)
    this.decorScale = this.sceneLayout.scale / BASE_SCENE_LAYOUT.scale

    // 一体化地形舞台加载失败时，先铺地面再压远山；功能建筑仍由真实实例绘制。
    const ground = new Node('CityGround')
    ground.layer = stage.layer
    stage.addChild(ground)
    ground.addComponent(UITransform).setContentSize(new Size(width, height))
    applyTiledSprite(ground, 'city.ground', width, height)
    const groundSprite = ground.getComponent(Sprite)
    if (groundSprite !== null) {
      groundSprite.color = new Color(205, 198, 178, 205)
    }

    const ridgeWidth = width * 1.02
    const ridgeHeight = ridgeWidth * 525 / 1344
    const ridge = new Node('CityRidge')
    ridge.layer = stage.layer
    stage.addChild(ridge)
    ridge.setPosition(new Vec3(0, height / 2 - ridgeHeight / 2 + 72, 0))
    applySimpleSprite(ridge, 'city.ridge', ridgeWidth, ridgeHeight)
    const ridgeSprite = ridge.getComponent(Sprite)
    if (ridgeSprite !== null) {
      ridgeSprite.color = new Color(255, 255, 255, 142)
    }
    this.applyStageTransform()
  }

  /** 视口缩到最小时超过地形的部分由远天与近岸补齐。选中前排还会把舞台抬到操作栏顶。 */
  private buildLandscapeEnds(stage: Node): void {
    const width = Math.max(this.terrainWidth, this.contentWidth / CITY_ZOOM_MIN) + 2
    const gap = (this.contentHeight / CITY_ZOOM_MIN - this.terrainHeight) / 2
    const lift = (this.safeInsets.bottom + NAV_BAR_HEIGHT + ACTION_HEIGHT) / CITY_ZOOM_MIN
    const height = Math.max(gap, lift, width / 6) + 2
    for (const sky of [true, false]) {
      if (sky && gap <= 0) continue
      const side = sky ? 1 : -1
      const end = new Node(sky ? 'CityLandscapeNorth' : 'CityLandscapeSouth')
      end.layer = stage.layer
      stage.addChild(end)
      end.setPosition(new Vec3(0, side * ((this.terrainHeight + height) / 2 - 1), 0))
      end.addComponent(UITransform).setContentSize(new Size(width, height))
      // 远山只取峰顶以上的云层。近景从石路右侧取林岸，避开城门外的路头。
      const clouds = sky && artFrame('city.ridge') !== null
      const key = clouds ? 'city.ridge' : 'city.scene.reference'
      const region = clouds ? { x: 0, y: 16, width: 1344, height: 224 }
        : sky ? { x: 366, y: 0, width: 348, height: 12 }
        : { x: 465, y: 872, width: 1071, height: 152 }
      // 近岸与过渡条共用前景的暗色，避免石路下方露出一条亮草坡。
      const shade = sky ? 255 : 198
      const tint = (alpha: number) => clouds ? new Color(186, 212, 255, alpha) : new Color(shade, shade, shade, alpha)
      applySimpleSprite(end, key, width, height, region)
      const sprite = end.getComponent(Sprite)
      if (sprite) sprite.color = tint(255)

      // 用连续的相邻裁片向主图内淡出，四角与左右外景共用同一条天际线、岸线。
      const bands = 12
      const strip = clouds ? 2 : 1
      // 衔接处延用裁片的纵向比例。路口最南沿为原图 y=948+33，近岸最多向内延伸 42px。
      const step = Math.min(height * strip / region.height, this.terrainHeight * 42 / (1024 * bands))
      for (let i = 0; i < bands; i++) {
        const band = new Node('LandscapeBlend-' + i)
        band.layer = stage.layer
        end.addChild(band)
        band.setPosition(new Vec3(0, -side * (height / 2 + step * (i + 0.5) - 1), 0))
        band.addComponent(UITransform).setContentSize(new Size(width, step))
        const y = sky ? region.y + region.height + i * strip : region.y - (i + 1) * strip
        applySimpleSprite(band, key, width, step, { x: region.x, y, width: region.width, height: strip })
        const blend = band.getComponent(Sprite)
        if (blend) blend.color = tint(Math.round(255 * Math.cos(i * Math.PI / (2 * bands)) ** 2))
      }
    }
  }

  /** 原图南端的石路和水面跨过林岸，按原图坐标继续向外铺，避免缩远时被同一条树线横切。 */
  private buildNearShore(stage: Node, shore: Node): void {
    const pixel = this.terrainHeight / 1024
    const draw = (name: string, region: { x: number; y: number; width: number; height: number },
                  left: number, top: number, width: number, height: number, alpha: number) => {
      const part = new Node(name)
      part.layer = shore.layer
      shore.addChild(part)
      part.setPosition(new Vec3((left + width / 2 - 768) * pixel, (512 - top - height / 2) * pixel, 0))
      part.addComponent(UITransform).setContentSize(new Size(width * pixel, height * pixel))
      applySimpleSprite(part, 'city.scene.reference', width * pixel, height * pixel, region)
      const sprite = part.getComponent(Sprite)
      if (sprite) sprite.color = new Color(255, 255, 255, alpha)
    }

    // 从南缘以内 64 像素接出石路。按同一投影取样，路肩渐隐在原有树丛中。
    const centers = [724, 700, 674, 650, 624, 598, 566, 532, 504, 474, 436, 396, 346]
    for (let i = 0; i < centers.length; i++) {
      const center = centers[i]!
      const alpha = Math.min(242, 128 + i * 90, (centers.length - i) * 88)
      const top = 960 + i * 20
      const y = 688 + i * 12
      draw('Road-' + i, { x: center - 64, y, width: 128, height: 12 },
        (center - 64) * 0.9 - 558, top, 128 * 0.9, 20, alpha)
      for (const side of [-1, 1]) {
        const x = center + (side === -1 ? -90 : 64)
        draw('RoadEdge-' + i + '-' + side, { x, y, width: 26, height: 12 },
          x * 0.9 - 558, top, 26 * 0.9, 20, Math.round(alpha * 0.48))
      }
    }

    // 远景的整幅林带放大后会盖住南溪。溪床和两岸取同一片原图，按出水口对齐，
    // 四边渐入林地。上缘在石路尽头 (948 + 33) 以南，近景不侵入城内。
    const groveX = [0, 24, 48, 624, 648, 672]
    const groveY = [0, 6, 12, 18, 96, 102, 108]
    const sideFade = [0.18, 0.65, 1, 0.65, 0.18]
    const rowAlpha = [42, 130, 214, 255, 166, 52]
    for (let row = 0; row < rowAlpha.length; row++) {
      const y = groveY[row]!, h = groveY[row + 1]! - y
      for (let column = 0; column < sideFade.length; column++) {
        const x = groveX[column]!, w = groveX[column + 1]! - x
        draw('Grove-' + row + '-' + column, { x: 188 + x, y: 916 + y, width: w, height: h },
          228 + x * 1.375, 982 + y * 1.75, w * 1.375, h * 1.75,
          Math.round(rowAlpha[row]! * sideFade[column]!))
      }
    }

    // 共用原图右下的一段岩岸与水面，跨过主图和外景的接缝。横纵取样保持相同比例。
    const wing = stage.getChildByName('CityLandscapeEast')
    const right = 1536 + Math.max(0, (wing?.getComponent(UITransform)?.width ?? 0) - 1) / pixel
    const left = 1200
    const width = right - left
    const sourceWidth = 240
    const scale = width / sourceWidth
    const stops = [0, 8, 16, 24, 36, 170, 186, 202]
    const opacity = [50, 150, 228, 252, 255, 170, 74]
    const bankOpacity = [0.84, 0.5, 0.16]
    for (let i = 0; i < opacity.length; i++) {
      const from = stops[i]!, height = stops[i + 1]! - from
      const region = { x: 1536 - sourceWidth, y: 1024 - (202 - from) / scale, width: sourceWidth, height: height / scale }
      const name = 'Water-' + i
      draw(name, region, left, 984 + from, width, height, opacity[i]!)
      // 左沿延用同一片斜岩岸的相邻像素，避免整列水纹在林地里截断。
      for (let j = 0; j < bankOpacity.length; j++) {
        const offset = (j + 1) * 16
        draw(name + '-bank-' + j, { ...region, x: region.x - offset, width: 16 },
          left - offset * scale, 984 + from, 16 * scale, height, Math.round(opacity[i]! * bankOpacity[j]!))
      }
    }
  }

  /** 两翼沿用 1536×1024 地形中的无人景物。分段取景，使树木与主图中的远近比例相接。 */
  private buildLandscapeWings(stage: Node, viewportWidth: number): void {
    const gap = (viewportWidth / CITY_ZOOM_MIN - this.terrainWidth) / 2
    const width = Math.max(this.terrainWidth / 3, gap) + 2
    const height = this.terrainHeight
    for (const side of [-1, 1]) {
      const wing = new Node(side < 0 ? 'CityLandscapeWest' : 'CityLandscapeEast')
      wing.layer = stage.layer
      stage.addChild(wing)
      wing.setSiblingIndex(0)
      wing.setPosition(new Vec3(side * ((this.terrainWidth + width) / 2 - 1), 0, 0))
      wing.addComponent(UITransform).setContentSize(new Size(width, height))
      const pixel = height / 1024
      const rows = side < 0 ? LANDSCAPE_WEST : LANDSCAPE_EAST
      let previousBottom = 0
      for (let i = 0; i < rows.length; i++) {
        const [x, y, sourceWidth, sourceHeight, top, bottom] = rows[i]!
        const ratio = sourceHeight / (bottom - top)
        const draw = (from: number, to: number, name: string, alpha: number) => {
          const part = new Node(name)
          part.layer = wing.layer
          wing.addChild(part)
          const h = (to - from) * pixel
          part.setPosition(new Vec3(0, height / 2 - from * pixel - h / 2, 0))
          part.addComponent(UITransform).setContentSize(new Size(width, h))
          applySimpleSprite(part, 'city.scene.reference', width, h, {
            x, y: y + (from - top) * ratio, width: sourceWidth, height: (to - from) * ratio,
          })
          const sprite = part.getComponent(Sprite)
          if (sprite) sprite.color = new Color(255, 255, 255, alpha)
        }
        const step = (previousBottom - top) / 4
        for (let n = 0; n < 4 && step > 0; n++) {
          const alpha = Math.round(255 * Math.sin((n + 0.5) * Math.PI / 8) ** 2)
          draw(top + step * n, top + step * (n + 1), 'SlopeBlend-' + i + '-' + n, alpha)
        }
        draw(previousBottom, bottom, wing.name + '-' + i, 255)
        previousBottom = bottom
      }

      // 只从主图边缘的 48 像素取样。靠内第一条在最小倍率下约一像素，向外逐渐淡入外景。
      const edges = [0, 8 / 3, 8, 16, 24, 32, 40, 48]
      for (let i = 1; i < edges.length; i++) {
        const start = edges[i - 1]!, end = edges[i]!
        const strip = end - start
        const band = new Node('LandscapeBlend-' + i)
        band.layer = wing.layer
        wing.addChild(band)
        band.addComponent(UITransform).setContentSize(new Size(strip * pixel, height))
        band.setPosition(new Vec3(side * (1 - width / 2 + (start + end) * pixel / 2), 0, 0))
        const x = side < 0 ? start : 1536 - end
        applySimpleSprite(band, 'city.scene.reference', strip * pixel, height, { x, y: 0, width: strip, height: 1024 })
        const sprite = band.getComponent(Sprite)
        const alpha = i === 1 ? 255 : Math.round(255 * Math.cos((start + end) * Math.PI / 192) ** 2)
        if (sprite) sprite.color = new Color(255, 255, 255, alpha)
      }
    }
  }

  // ---------- 内城镜头 ----------

  /**
   * 舞台上的三种输入：滚轮缩放（Web）、双指捏合（真机）、单指拖动平移。
   *
   * <p>**为什么单指拖动会和"点中一栋楼"同时发生**：格子的选中挂在 `touch-start` 上
   * （全仓量具都按这个事件名点格子，换事件名等于把所有探针的点击一起弄哑），
   * 所以手指落下的那一刻选中就已经发生了，之后移动才被判成拖动。
   * 代价是"从一栋楼上起手的拖动会顺手选中它" —— 选中只点亮底部详情条、不发任何写请求，
   * 比"为了不误选而把拖动做不出来"便宜。
   */
  private wireStageInput(stage: Node): void {
    // 事件名用字面量而不是 `Node.EventType.*`：与 WorldMap 同一口径，
    // 也让 headless 类型桩不必为一张常量表负责（桩里缺的是常量表，不是引擎能力）。
    stage.on('mouse-wheel', (event: EventMouse) => {
      this.zoomBy(event.getScrollY() > 0 ? CITY_ZOOM_STEP : -CITY_ZOOM_STEP)
    }, this)
    // 空白处抬指才收起详情，保留从同一片地面起手的拖动和捏合。
    let dismissSelection: string | null = null
    stage.on('touch-start', (event: EventTouch) => {
      dismissSelection = null
      if (event.getAllTouches().length >= 2) {
        this.pinchDistance = this.touchDistance(event)
        return
      }
      const point = event.getUILocation()
      // 屋顶常在格子的触摸盒之外。只接手舞台直收的单指事件，铭牌和空地继续走各自入口。
      if (event.target === stage && !this.buildMode && !this.selectBuildingAt(point)) {
        dismissSelection = this.selectedId
      }
      this.lastPointerX = point.x
      this.lastPointerY = point.y
    }, this)
    stage.on('touch-move', (event: EventTouch) => {
      if (event.getAllTouches().length >= 2) {
        dismissSelection = null
        const distance = this.touchDistance(event)
        if (this.pinchDistance > 0 && distance > 0) {
          this.beginCameraInput()
          this.zoomTo(this.zoom * (distance / this.pinchDistance))
        }
        this.pinchDistance = distance
        return
      }
      const point = event.getUILocation()
      const dx = point.x - this.lastPointerX
      const dy = point.y - this.lastPointerY
      this.lastPointerX = point.x
      this.lastPointerY = point.y
      if (dx === 0 && dy === 0) {
        return
      }
      dismissSelection = null
      this.beginCameraInput()
      // 舞台放大了 zoom 倍：手指在屏幕上走 dx，镜头对准的那一点只要走 dx/zoom
      this.setFocus(this.focusX - dx / this.zoom, this.focusY - dy / this.zoom)
    }, this)
    stage.on('touch-end', (event: EventTouch) => {
      this.endPinch(event)
      if (dismissSelection !== null && dismissSelection === this.selectedId && !this.buildMode && event.target === stage) {
        this.selectedId = null
        this.render()
      }
      dismissSelection = null
    }, this)
    stage.on('touch-cancel', (event: EventTouch) => {
      dismissSelection = null
      this.endPinch(event)
    }, this)
  }

  /**
   * 双指抬起一根时，剩下那根的"上一次位置"还停在两指时代 —— 直接拿它算 dx 会得到一个
   * 巨大的位移，镜头瞬移（WorldMap 的同族缺陷注释记的正是这个形状）。
   * 把单指拖动的起点重置到剩下那根的当前位置，瞬移就没有了。
   */
  private endPinch(event: EventTouch): void {
    const remaining = event.getAllTouches()
    if (remaining.length === 1) {
      const point = remaining[0]?.getUILocation()
      if (point !== undefined) {
        this.lastPointerX = point.x
        this.lastPointerY = point.y
      }
    }
    this.pinchDistance = 0
  }

  private touchDistance(event: EventTouch): number {
    const touches = event.getAllTouches()
    const first = touches[0]?.getUILocation()
    const second = touches[1]?.getUILocation()
    if (first === undefined || second === undefined) {
      return 0
    }
    return Math.hypot(first.x - second.x, first.y - second.y)
  }

  /** 第一次主动操作从当前可见位置接手，包括详情栏让出的位移。 */
  private beginCameraInput(): void {
    if (!this.viewAdjusted && this.stage) {
      this.focusX = -this.stage.position.x / this.zoom
      this.focusY = -this.stage.position.y / this.zoom
    }
    this.viewAdjusted = true
  }

  private zoomBy(delta: number): void {
    this.beginCameraInput()
    this.zoomTo(this.zoom + delta)
  }

  private zoomTo(target: number): void {
    const overview = this.defaultCameraZoom()
    // 连续总览倍率经加减一步后有浮点尾差。空闲时缩回总览，下一次选楼仍需抬升前排铭牌。
    if (this.referenceStage && !this.selectedId && !this.buildMode && this.zoom > overview
        && Math.abs(target - overview) < 1e-6) {
      this.viewAdjusted = false
      target = overview
    }
    this.zoom = Math.min(CITY_ZOOM_MAX, Math.max(CITY_ZOOM_MIN, target))
    // 缩小同时收回焦点，避免舞台已贴边而focus还在旧范围，吞掉下一次小拖。
    // 最小总览把地形余量用于上移舞台，让最外围基座落在固定资源板与底栏之间。
    if (this.zoom === CITY_ZOOM_MIN && !(this.viewAdjusted && this.selectedId && this.referenceStage)) {
      // 矮屏缩回初始总览时，下一次选楼仍须为详情栏抬升镜头。后续拖动会重新接管焦点。
      if (this.referenceStage && !this.buildMode && this.defaultCameraZoom() === CITY_ZOOM_MIN) {
        this.viewAdjusted = false
      }
      const maxY = scenePanLimit(this.contentHeight, this.terrainHeight, this.zoom)
      this.setFocus(0, -maxY / this.zoom)
      return
    }
    this.setFocus(this.focusX, this.focusY)
  }

  private defaultCameraZoom(): number {
    return defaultCityZoom(this.contentHeight, this.referenceStage)
  }

  private setFocus(x: number, y: number): void {
    this.focusX = x
    this.focusY = y
    this.applyStageTransform()
  }

  /**
   * 把 `focus` 那一点搬到屏幕中心，再夹回"底图必须铺满视口"的范围里。
   *
   * <p>上限由真实地形尺寸和视口求得，reference 裁口以外的地块可经拖动查看。
   * 默认主堡仍经 mainCityFraming 的 HUD 联合边界求解。
   */
  private applyStageTransform(): void {
    const stage = this.stage
    if (stage === null) {
      return
    }
    stage.setScale(this.zoom, this.zoom, 1)
    const maxX = scenePanLimit(this.contentWidth, this.terrainWidth, this.zoom)
    const maxY = scenePanLimit(this.contentHeight, this.terrainHeight, this.zoom)
    const x = Math.max(-maxX, Math.min(maxX, -this.focusX * this.zoom))
    const selected = this.panel?.rows.find(row => row.id === this.selectedId) ?? null
    // 城门沿坡错层，东塔脚比门洞的铭牌更低。选中时两者都要让出详情栏。
    let selectionY = -maxY
    if (this.referenceStage && selected && this.selectionBar) {
      const tile = this.gridTiles.find(item => item.plate.gridX === selected.gridX && item.plate.gridY === selected.gridY)
      if (tile) {
        const top = this.selectionBar.position.y + ACTION_HEIGHT / 2
        const caption = projectNameplateBounds(tile.plate.x, tile.plate.y, this.zoom, x, 0)
        let captionY = top + 12 - caption.bottom
        // 总览镜头随屏高连续缩放，展开详情时给相邻前排楼牌一并留出换选空间。
        if (!this.viewAdjusted && !tile.gate) {
          for (const other of this.gridTiles) {
            if (!other.nameplate.active || other.gate || other.plate.y >= tile.plate.y) continue
            if (tile.plate.y - other.plate.y > tile.plate.height + other.plate.height
                || Math.abs(tile.plate.x - other.plate.x) > (tile.plate.width + other.plate.width) / 2) continue
            const front = projectNameplateBounds(other.plate.x, other.plate.y, this.zoom, x, 0)
            captionY = Math.max(captionY, top + 4 - front.bottom)
          }
        }
        const requiredY = selected.configId === 'wall'
          ? Math.max(captionY, top + CITY_GATE_HUD_CLEARANCE - GATE_BOTTOM * this.sceneLayout.scale * this.zoom)
          : captionY
        selectionY = Math.min(requiredY, top + this.terrainHeight * this.zoom / 2)
      }
    }
    // 选址栏会盖住南侧地块。手动上拖时，让最南端空地的金圈连同描边越过栏顶。
    if (this.referenceStage && this.buildMode && this.selectionBar && this.viewAdjusted) {
      const top = this.selectionBar.position.y + ACTION_HEIGHT / 2
      for (const tile of this.gridTiles) {
        if (tile.nameplate.active) continue
        const bottom = (tile.plate.y - BUILD_MARKER_RY - 1) * this.zoom
        selectionY = Math.max(selectionY, top + CITY_GATE_HUD_CLEARANCE - bottom)
      }
    }
    // 收回越界焦点，默认镜头的临时位移不写回，切换建筑从总览重算。
    const upperY = this.viewAdjusted ? Math.max(maxY, selectionY) : maxY
    const projectedY = Math.max(-maxY, Math.min(upperY, -this.focusY * this.zoom))
    this.focusX = -x / this.zoom
    this.focusY = -projectedY / this.zoom
    const y = this.viewAdjusted ? projectedY : Math.max(projectedY, selectionY)
    // 触摸框覆盖两翼和抬高镜头后露出的近岸，空地轻点、拖动与双指缩放共用舞台。
    if (this.referenceStage) {
      const hitWidth = Math.max(this.terrainWidth, (this.contentWidth + 2 * Math.abs(x)) / this.zoom)
      const hitHeight = Math.max(this.terrainHeight, (this.contentHeight + 2 * Math.abs(y)) / this.zoom)
      stage.getComponent(UITransform)!.setContentSize(new Size(hitWidth, hitHeight))
      const shore = stage.getChildByName('CityNearShore')
      if (shore) {
        shore.active = this.terrainHeight * this.zoom / 2 - y < this.contentHeight / 2 - 0.5
        if (shore.active && shore.children.length === 0) this.buildNearShore(stage, shore)
      }
    }
    stage.setPosition(new Vec3(x, y, 0))
    this.layoutGateWalls()
    this.refreshFeedbackLayout()
    this.layoutSelectedNameplate(selected)
  }

  private refreshFeedbackLayout(): void {
    const showMessage = !!this.messageLabel?.node.active && !!this.messageLabel.string
    const showOverflow = this.resourcesExpanded && !!this.resourceOverflowLabel?.string
    if (!showMessage && !showOverflow) {
      this.layoutFeedbackForNameplate?.(null, false, false)
      return
    }
    const anchor = this.mainNameplate
    const stage = this.stage
    const caption = anchor?.active && stage !== null
      ? projectNameplateBounds(anchor.position.x, anchor.position.y, this.zoom, stage.position.x, stage.position.y)
      : null
    this.layoutFeedbackForNameplate?.(caption, showMessage, showOverflow)
  }

  /** 右下角两颗缩放键。滚轮只在 Web 上有、捏合在真机上容易和拖动打架，键是那条兜底路径。 */
  private buildZoomControls(parent: Node): void {
    const x = this.contentWidth / 2 - this.safeInsets.right - FRAME_BAND - ZOOM_BUTTON_WIDTH / 2 - 6
    // 2026-10-04：**缩放键挪出网格占用区**（裁决 callId 7e1d1eae-47d1-4480-84f8-e0ab2bce152c 选项一）。
    // 原来 `lowerY = -contentHeight/2 + NAV_BAR_HEIGHT + ACTION_HEIGHT + 26`
    // —— 那个值比网格底边**还高 26px**，两颗键整个落在网格里。
    // 而缩放键与格子在**同一个 stage**（父链 `ZoomOutButton → Card → city`，
    // `city` 就是被 `applyStageTransform` 平移缩放的那层）⇒ **相对位置固定**，
    // 于是右下角那一格被**永久**压在「−」键下面、玩家永远点不到。
    // 实测（`verify-city-multi-types` 的 `[hud-blocked]` 读数）：36 格里 1 格被压住，
    // 就是 `Grid-35` 被 `ZoomOutButton` 压住。
    // ⇒ 改放进**动作条带**（`-contentHeight/2 + NAV_BAR_HEIGHT` 起、高 `ACTION_HEIGHT`），
    // 那一带在网格之外，两颗键竖排正好放得下（34×2 + 4 间距 = 72 ≤ 76）。
    const bandCenterY = -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + ACTION_HEIGHT / 2
    const stackGap = 4
    if (this.defaultGuideLayout().inlinePosition) {
      // 低可用高度的Guide占上排，两颗缩放键改同排，操作簇同步给出完整宽度。
      const y = bandCenterY - (ZOOM_BUTTON_HEIGHT + stackGap) / 2
      this.createZoomButton(parent, 'ZoomOutButton', '-', x - ZOOM_BUTTON_WIDTH - stackGap, y)
      this.createZoomButton(parent, 'ZoomInButton', '+', x, y)
      return
    }
    this.createZoomButton(parent, 'ZoomOutButton', '-', x, bandCenterY - (ZOOM_BUTTON_HEIGHT + stackGap) / 2)
    this.createZoomButton(parent, 'ZoomInButton', '+', x, bandCenterY + (ZOOM_BUTTON_HEIGHT + stackGap) / 2)
  }

  private createZoomButton(parent: Node, name: string, caption: string, x: number, y: number): void {
    const button = new Node(name)
    button.layer = parent.layer
    parent.addChild(button)
    button.setPosition(new Vec3(x, y, 0))
    button.addComponent(UITransform).setContentSize(new Size(ZOOM_BUTTON_WIDTH, ZOOM_BUTTON_HEIGHT))
    if (!applyCommandButton(button, 'normal', ZOOM_BUTTON_WIDTH, ZOOM_BUTTON_HEIGHT)) {
      const graphics = button.addComponent(Graphics)
      graphics.fillColor = COLOR_PANEL
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 1
      graphics.roundRect(-ZOOM_BUTTON_WIDTH / 2, -ZOOM_BUTTON_HEIGHT / 2,
        ZOOM_BUTTON_WIDTH, ZOOM_BUTTON_HEIGHT, 5)
      graphics.fill()
      graphics.stroke()
    }
    const label = this.addLabel(button, 'Caption', 0, 0, COLOR_TEXT, 20)
    label.string = caption
    button.on('touch-start', (_event: EventTouch) => {
      this.zoomBy(name === 'ZoomInButton' ? CITY_ZOOM_STEP : -CITY_ZOOM_STEP)
    }, this)
  }

  private buildCard(): void {
    const card = this.card
    if (card === null) {
      return
    }
    const frame = new Node('CardFrame')
    frame.layer = card.layer
    card.addChild(frame)
    frame.addComponent(UITransform).setContentSize(new Size(this.contentWidth, this.contentHeight))
    frame.active = false
    this.frameGraphics = null

    // **先建城景，再把 HUD 叠上去**。反过来的话，玩家在画面上方盖的楼会把自己的资源数字挡掉 ——
    // 实测伐木场建在 y≈21% 时正好压住「铁矿 2000/10000」那一行。
    // Cocos 按子节点次序绘制，所以这里的添加顺序就是层级。
    // 36 格挂在**舞台**上（跟着缩放），HUD 挂在卡片上（不跟着缩）：读数与按钮的尺寸是排版契约。
    const stage = this.stage
    this.buildGrid(stage ?? card)

    // 标题和队列需要深色衬底。参考场景的资源各有底板，让渐变在主堡屋脊前结束。
    const topShade = new Node('TopShade')
    topShade.layer = card.layer
    card.addChild(topShade)
    const solid = this.referenceStage ? this.safeInsets.top + 4 + HEADER_CONTROL_HEIGHT / 2 : 0
    const fade = this.referenceStage ? HEADER_CONTROL_HEIGHT : HEADER_HEIGHT
    topShade.addComponent(UITransform).setContentSize(new Size(this.contentWidth, solid + fade))
    const shade = topShade.addComponent(Graphics)
    const steps = this.referenceStage ? 14 : 5
    const bandHeight = fade / steps
    for (let i = 0; i < steps; i++) {
      const t = (i + 1) / steps
      const alpha = this.referenceStage ? Math.round(196 * (1 - t * t * (3 - 2 * t))) : 196 - i * 34
      shade.fillColor = new Color(14, 11, 9, alpha)
      shade.rect(-this.contentWidth / 2, this.contentHeight / 2 - solid - bandHeight * (i + 1),
        this.contentWidth, bandHeight + (i === 0 ? solid : 0))
      shade.fill()
    }

    this.buildActionBar(card)
    this.layoutGateWalls()
    this.buildZoomControls(card)
    const top = this.contentHeight / 2 - this.safeInsets.top - 4
    const cornerX = this.contentWidth / 2 - this.safeInsets.right - FRAME_BAND - 76
    // 与实际Guide使用同一布局函数：只给右上提示留空间，不依赖引导状态，也不缩字号避让。
    const guide = this.defaultGuideLayout()
    const textLeft = -this.contentWidth / 2 + this.safeInsets.left + 22
    const headerRight = Math.min(cornerX - CORNER_KEY_WIDTH / 2 - 8, guide.x - guide.width / 2 - 8)
    // 矮屏的主堡塔尖与标题行等高。把两个按钮收在左侧，同时给队列留出文字宽度。
    const blockTop = top - HEADER_CONTROL_HEIGHT - 2
    const barTop = this.selectionBar!.position.y + ACTION_HEIGHT / 2
    const rowGap = guide.inlinePosition ? 0 : 2
    const defaultInset = guide.inlinePosition ? 0 : 4
    const splitHeight = 3 * oneLineFloorHeight() + 2 * (rowGap + defaultInset)
    const narrowWings = this.defaultCameraZoom() < 0.84 && blockTop - barTop >= splitHeight + 4
    // 中档总览的北坡紧邻顶栏，两翼各一行，保留中间的主堡塔尖。
    const wideWings = this.referenceStage && !narrowWings
      && this.contentHeight < 600 && !guide.inlinePosition
    const edgeInset = narrowWings ? 12 : 14
    const blockLeft = -this.contentWidth / 2 + this.safeInsets.left + edgeInset
    const columns = narrowWings ? 1 : 3
    // 单行资源板下方紧邻北坡屋顶，保留文字行高，只收窄板内留白。
    const rowInset = wideWings ? 1 : defaultInset
    const columnWidth = Math.min(110, (headerRight - blockLeft - 12) / columns)
    const blockWidth = columnWidth * columns + 12
    const rightPlateLeft = this.contentWidth / 2 - this.safeInsets.right - edgeInset - blockWidth
    const guideLimit = narrowWings ? rightPlateLeft - guide.width - 16 : headerRight
    const controlsRight = Math.min(guideLimit, headerRight, Math.max(textLeft + 376, -40))
    const headerCap = Math.max(1, controlsRight - textLeft)
    // 标题、队列与两入口共用第一行，避免短横屏三层信息区压住城郊铭牌。
    const titleCap = Math.min(160, headerCap * 0.28)
    const queueLeft = textLeft + titleCap + 8
    const queueRight = controlsRight - 2 * (HEADER_CONTROL_WIDTH + HEADER_CONTROL_GAP)
    this.headerLabel = this.addLabel(card, 'Header', textLeft, 0, COLOR_COPPER_GOLD, 22, true, titleCap)
    const headerY = top - HEADER_CONTROL_HEIGHT / 2
    this.headerLabel.node.setPosition(new Vec3(textLeft, headerY, 0))
    this.queueLabel = this.addLabel(card, 'Queue', queueLeft, headerY, COLOR_COPPER_GOLD, 16, true,
      Math.max(1, queueRight - queueLeft))
    this.queueLabel.node.on('touch-start', (event?: EventTouch) => {
      if (event !== undefined) event.propagationStopped = true
      this.openQueueDetails()
    }, this)

    // 总览的两翼各有一块空地，拆开六项资源，避免单列伸入建造栏或三列盖住兵营。
    const rows = narrowWings ? 3 : wideWings ? 1 : 2
    const addResources = (name: string, left: number) => {
      const plate = new Node(name)
      plate.layer = card.layer
      card.addChild(plate)
      const labels: Label[] = []
      for (let i = 0; i < rows * columns; i++) {
        const index = this.resourceLabels.length
        const label = this.addLabel(card, `Resource-${Math.floor(index / 3)}-${index % 3}`,
          0, 0, COLOR_TEXT, 15, true, columnWidth - 10)
        this.resourceLabels.push(label)
        labels.push(label)
      }
      const rowHeight = Math.max(...labels.map(label => label.node.getComponent(UITransform)!.height))
      const transform = plate.addComponent(UITransform)
      const graphics = plate.addComponent(Graphics)
      plate.on('touch-start', (event?: EventTouch) => {
        if (event !== undefined) event.propagationStopped = true
      }, this)
      const place = (x: number, topY: number, horizontal: boolean): void => {
        const cols = horizontal ? 3 : columns
        const inset = horizontal ? 1 : rowInset
        const width = columnWidth * cols + 12
        const count = labels.length / cols
        const height = rowHeight * count + rowGap * (count - 1) + inset * 2
        transform.setContentSize(new Size(width, height))
        plate.setPosition(new Vec3(x + width / 2, topY - height / 2, 0))
        graphics.clear()
        graphics.fillColor = new Color(14, 11, 9, 172)
        graphics.roundRect(-width / 2, -height / 2, width, height, 6)
        graphics.fill()
        labels.forEach((label, index) => {
          const y = topY - inset - rowHeight / 2 - Math.floor(index / cols) * (rowHeight + rowGap)
          label.node.setPosition(new Vec3(x + 8 + columnWidth * (index % cols), y, 0))
        })
      }
      place(left, blockTop, false)
      return { plate, place, rowHeight }
    }
    const primary = addResources('ResourcePlate', blockLeft)
    const plate = primary.plate
    let positionWing: ((visible: boolean) => void) | undefined
    if (narrowWings || wideWings) {
      const wing = addResources('ResourcePlateRight', rightPlateLeft)
      const pairedLeft = blockLeft + blockWidth + 4
      const columnBottom = blockTop - wing.plate.getComponent(UITransform)!.height
      const lineHeight = primary.rowHeight + 2
      const stackedRight = blockLeft + 3 * columnWidth + 12
      const stackedBottom = blockTop - 2 * lineHeight - rowGap
      // 矮屏引导把右栏移到左边时，若并列会压楼且两行都能放下，沿用中屏的两行布局。
      // 只看默认镜头，手动拖缩时资源栏保持原位。
      const shouldStack = (): boolean => {
        if (wideWings) return true
        if (!this.referenceStage || !this.stage || this.viewAdjusted || stackedRight > headerRight) return false
        const zoom = this.defaultCameraZoom()
        const { x: dx, y: dy } = this.stage.position
        let obstructs = false
        for (const tile of this.gridTiles) {
          if (!tile.icon.active || !tile.nameplate.active) continue
          const icon = tile.icon.getComponent(UITransform)!
          const x = tile.plate.x * zoom + dx, y = tile.plate.y * zoom + dy
          if (y - icon.anchorY * icon.height * zoom >= blockTop) continue
          const left = x - icon.width * zoom / 2, right = x + icon.width * zoom / 2
          const top = y + (1 - icon.anchorY) * icon.height * zoom
          if (left < stackedRight && right > blockLeft && top > stackedBottom) return false
          if (left < pairedLeft + blockWidth && right > pairedLeft && top > columnBottom) obstructs = true
        }
        return obstructs
      }
      let lastVisible = false, stacked = false
      positionWing = visible => {
        const stack = visible && shouldStack()
        if (visible === lastVisible && stack === stacked) return
        lastVisible = visible
        stacked = stack
        primary.place(blockLeft, blockTop, stack)
        const left = stack ? blockLeft : visible ? pairedLeft : rightPlateLeft
        wing.place(left, stack ? blockTop - lineHeight - rowGap : blockTop, stack)
      }
    }
    this.resourceToggleLabel = this.createHeaderControl(card, 'ResourceToggleButton',
      controlsRight - HEADER_CONTROL_WIDTH * 1.5 - HEADER_CONTROL_GAP, headerY,
      '收起资源', () => this.setResourcesExpanded(!this.resourcesExpanded))
    this.createHeaderControl(card, 'ReturnMainCityButton', controlsRight - HEADER_CONTROL_WIDTH / 2,
      headerY, '回主堡', () => this.returnToMainCity())
    this.layoutHarvestButton(card)
    this.buildFeedback(card, plate, guide)
    // 气泡收起后，入口靠上沿排列，避免东侧铭牌在连续缩放时被迫离开基座。
    const harvest = this.collectAllButton!
    const guided = new Vec3(harvest.position.x, harvest.position.y, 0)
    const headerX = narrowWings ? this.contentWidth / 6 : guided.x
    const header = new Vec3(headerX, this.contentHeight / 2 - this.safeInsets.top - 17, 0)
    const useHeader = this.referenceStage && (narrowWings || this.defaultCameraZoom() >= 0.84)
      && headerX - harvest.getComponent(UITransform)!.width / 2 >= controlsRight + HEADER_CONTROL_GAP
    this.positionResourceControls = visible => {
      positionWing?.(visible)
      harvest.setPosition(!visible && useHeader ? header : guided)
    }
    this.positionResourceControls(this.cityGuideVisible)
    this.setResourcesExpanded(this.resourcesExpanded)
  }

  private buildFeedback(card: Node, plate: Node, guide: ReturnType<typeof guideBubbleLayout>): void {
    const plateBox = plate.getComponent(UITransform)!
    const blockLeft = plate.position.x - plateBox.width / 2
    const blockRight = plate.position.x + plateBox.width / 2
    const navTop = -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT
    const lineHeight = oneLineFloorHeight()
    const minimumWidth = 120
    const rowY = guide.inlinePosition
      ? Math.max(navTop, guide.y - guide.height / 2 - 8 - lineHeight) + lineHeight / 2
      : navTop + ACTION_HEIGHT + 26
    const messageStart = guide.inlinePosition ? blockLeft : NAMEPLATE_WIDTH * CITY_ZOOM_DEFAULT / 2 + 12
    const messageLeft = Math.max(-this.contentWidth / 2 + this.safeInsets.left, messageStart)
    const messageRight = this.contentWidth / 2 - this.safeInsets.right - 12
    const inlineShelfY = this.selectionBar!.position.y - 4 - lineHeight / 2

    const rect = (node: Node): HudBounds => {
      const box = node.getComponent(UITransform)!
      let x = node.position.x, y = node.position.y
      for (let parent = node.parent; parent !== null && parent !== card; parent = parent.parent) {
        x += parent.position.x; y += parent.position.y
      }
      return {
        left: x - box.anchorX * box.width, right: x + (1 - box.anchorX) * box.width,
        bottom: y - box.anchorY * box.height, top: y + (1 - box.anchorY) * box.height,
      }
    }
    // 场景与底板只负责绘制。交互槽按可能出现的动作预留，切换建筑时文字也能保持可读。
    const names = new Set(['Header', 'Queue', 'ResourceToggleButton', 'ReturnMainCityButton',
      'ResourcePlate', 'ResourcePlateRight', 'CollectAllButton', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton'])
    const hudNodes = [
      ...card.children.filter(node => names.has(node.name)),
      ...this.selectionBar!.children.filter(node => node.name.startsWith('Detail')),
    ]
    const guideBox = {
      left: guide.x - guide.width / 2, right: guide.x + guide.width / 2,
      bottom: guide.y - guide.height / 2, top: guide.y + guide.height / 2,
    }
    const hudBoxes = [...hudNodes.map(rect), guideBox]

    const title = this.selectedTitle!
    const status = this.selectedStatus!
    const titleBox = rect(title.node)
    const statusBox = rect(status.node)
    const compactTitle = { ...titleBox, bottom: titleBox.top - title.lineHeight - 1 }
    const compactStatusTop = compactTitle.bottom - 4
    const compactStatus = { ...statusBox, top: compactStatusTop, bottom: compactStatusTop - status.lineHeight - 1 }
    const fullHud = [...hudBoxes, titleBox, statusBox]
    const compactHud = [...hudBoxes, compactTitle, compactStatus]

    const width = (box: HudBounds): number => box.right - box.left
    const conflicts = (slot: HudBounds, obstacle: HudBounds): boolean =>
      slot.left < obstacle.right + 8 && slot.right > obstacle.left - 8
      && slot.bottom < obstacle.top + 4 && slot.top > obstacle.bottom - 4
    const slotsAt = (y: number, left: number, right: number, obstacles: readonly HudBounds[],
                     height = lineHeight): HudBounds[] => {
      const bottom = y - height / 2, top = y + height / 2
      const cuts = obstacles.filter(box => box.top > bottom - 4 && box.bottom < top + 4)
        .map(box => ({ left: Math.max(left, box.left - 8), right: Math.min(right, box.right + 8) }))
        .filter(box => box.left < box.right).sort((a, b) => a.left - b.left)
      const slots: HudBounds[] = []
      let from = left
      for (const cut of cuts) {
        if (cut.left > from) slots.push({ left: from, right: cut.left, bottom, top })
        from = Math.max(from, cut.right)
      }
      if (right > from) slots.push({ left: from, right, bottom, top })
      return slots
    }
    const slotAt = (y: number, left: number, right: number, obstacles: readonly HudBounds[]): HudBounds =>
      slotsAt(y, left, right, obstacles).sort((a, b) => width(b) - width(a))[0]
      ?? { left, right: left, bottom: y - lineHeight / 2, top: y + lineHeight / 2 }
    const messageAt = (y: number, obstacles: readonly HudBounds[], reserveDefaultCaption: boolean): HudBounds => {
      if (!reserveDefaultCaption || !guide.inlinePosition) return slotAt(y, messageLeft, messageRight, obstacles)
      const captionScale = NAMEPLATE_BASE_SCALE * CITY_ZOOM_DEFAULT
      const captionHalfWidth = NAMEPLATE_WIDTH / 2 * captionScale
      const left = slotAt(y, messageLeft, -captionHalfWidth - 8 * captionScale - 8, obstacles)
      const right = slotAt(y, captionHalfWidth + 8, messageRight, obstacles)
      return width(left) >= width(right) ? left : right
    }
    const messageSlot = (obstacles: readonly HudBounds[], reserveDefaultCaption: boolean): HudBounds => {
      const preferred = messageAt(rowY, obstacles, reserveDefaultCaption)
      if (!guide.inlinePosition || width(preferred) >= minimumWidth) return preferred
      const alternate = messageAt(inlineShelfY, obstacles, reserveDefaultCaption)
      return width(alternate) > width(preferred) ? alternate : preferred
    }
    const inlineOverflowLeft = rect(this.selectedStatus!.node).right + 8
    const inlineOverflowRight = rect(this.selectionBar!.getChildByName('DetailUpgradeButton')!).left - 8
    const zoom = card.getChildByName('ZoomInButton')
    const overflowSlot = (message: HudBounds, obstacles: readonly HudBounds[]): HudBounds => {
      if (!guide.inlinePosition) {
        return slotAt(message.bottom - 4 - lineHeight / 2, message.left,
          zoom === null ? message.right : rect(zoom).left - 8, obstacles)
      }
      const preferred = slotAt(inlineShelfY, inlineOverflowLeft, inlineOverflowRight, obstacles)
      const resourceY = plate.position.y
      if (width(preferred) >= minimumWidth || resourceY - lineHeight / 2 < navTop) return preferred
      const alternate = slotAt(resourceY, blockRight + 8, guide.x - guide.width / 2 - 8, obstacles)
      return width(alternate) > width(preferred) ? alternate : preferred
    }
    const baseMessage = messageSlot(fullHud, true)
    const baseOverflow = overflowSlot(baseMessage, [...fullHud, baseMessage])
    this.messageFramingBounds = baseMessage
    const message = this.addLabel(card, 'Message', 0, 0, COLOR_WARNING, 15, false, Math.max(1, width(baseMessage)))
    this.outlineFor(message)
    const overflow = this.addLabel(card, 'ResourceOverflow', 0, 0, COLOR_TEXT_DIM, 12, true, Math.max(1, width(baseOverflow)))
    this.messageLabel = message
    this.resourceOverflowLabel = overflow
    const place = (label: Label, slot: HudBounds, parentY = 0): void => {
      const box = label.node.getComponent(UITransform)!
      const nextWidth = Math.max(1, width(slot))
      const height = slot.top - slot.bottom
      const x = slot.left + box.anchorX * nextWidth
      const y = slot.bottom + box.anchorY * height - parentY
      if (box.width !== nextWidth || box.height !== height) box.setContentSize(new Size(nextWidth, height))
      if (label.node.position.x !== x || label.node.position.y !== y) label.node.setPosition(new Vec3(x, y, 0))
    }
    const placeFeedback = (messageBox: HudBounds, overflowBox: HudBounds, compact = false): void => {
      const barY = this.selectionBar!.position.y
      place(title, compact ? compactTitle : titleBox, barY)
      place(status, compact ? compactStatus : statusBox, barY)
      place(message, messageBox)
      place(overflow, overflowBox)
    }
    const safeLeft = -this.contentWidth / 2 + this.safeInsets.left
    const safeTop = this.contentHeight / 2 - this.safeInsets.top
    // 操作栏放不下完整回执时，优先保留当前镜头下的楼体、铭牌与城门。
    const sceneObstacles = (geometry = this.nameplateGeometry(this.resourcesExpanded)): HudBounds[] => {
      if (!this.stage) return []
      const { occupiedTiles } = geometry
      const { x: dx, y: dy } = this.stage.position
      const scale = this.zoom
      const sceneScale = this.sceneLayout.scale
      const boxes: HudBounds[] = []
      for (const { tile, icon, width } of occupiedTiles) {
        const anchor = tile.labelAnchor
        boxes.push(projectNameplateBounds(anchor.position.x, anchor.position.y, scale, dx, dy, width, anchor.scale.x))
        if (!icon || !tile.icon.active) continue
        const x = tile.plate.x * scale + dx, y = tile.plate.y * scale + dy
        boxes.push({ left: x - icon.width * scale / 2, right: x + icon.width * scale / 2,
          bottom: y - icon.anchorY * icon.height * scale, top: y + (1 - icon.anchorY) * icon.height * scale })
      }
      for (const part of GATE_BOUNDS) {
        const x = part.x * sceneScale * scale + dx, y = part.y * sceneScale * scale + dy
        const w = part.width * sceneScale * scale / 2, h = part.height * sceneScale * scale / 2
        boxes.push({ left: x - w, right: x + w, bottom: y - h, top: y + h })
      }
      return boxes
    }
    // 公共回执停留三秒。取出队时的操作与状态，按资源或建筑分组换行，保留队列中的原文。
    this.placeResultHint = text => {
      // 串行队列实际播到这条时，才让本地的同一回执让位。排队期间新到的其他反馈仍须可读。
      if (message.string === text && !this.buildPromptVisible) message.node.active = false
      const barTop = rect(this.selectionBar!).top
      const obstacles = [...hudNodes.filter(node => node.activeInHierarchy).map(rect), titleBox, statusBox]
      if (message.node.activeInHierarchy) obstacles.push(rect(message.node))
      if (overflow.node.activeInHierarchy && overflow.string) obstacles.push(rect(overflow.node))
      if (this.cityGuideVisible) obstacles.push(guideBox)
      const { caption, width: preferredWidth, height } = resultHintLayout(text)
      const upper = slotsAt(barTop - 4 - height / 2, 0, messageRight, obstacles, height).reverse()
        .find(slot => width(slot) >= preferredWidth)
      if (upper) return { ...upper, left: upper.right - preferredWidth, caption }
      const aboveBar = (boxes: HudBounds[]): HudBounds[] => {
        const bottoms = [barTop + 4, ...boxes.map(box => box.top + 4)]
          .filter(y => y >= barTop + 4 && y + height <= safeTop).sort((a, b) => a - b)
        return bottoms.flatMap(bottom => slotsAt(bottom + height / 2, safeLeft, messageRight, boxes, height))
      }
      const slots = aboveBar(obstacles)
      const slot = aboveBar([...obstacles, ...sceneObstacles()]).find(box => width(box) >= preferredWidth)
        ?? slots.find(box => width(box) >= preferredWidth) ?? slots.sort((a, b) => width(b) - width(a))[0]
      if (!slot) return null
      const half = Math.min(preferredWidth, width(slot)) / 2
      const x = Math.max(slot.left + half, Math.min(0, slot.right - half))
      return { ...slot, left: x - half, right: x + half, caption }
    }
    const upperRowTop = rect(plate).top - 2
    const compactMessageHeight = message.lineHeight + 1
    const compactOverflowHeight = overflow.lineHeight + 1
    // 选择栏收掉行高之外的留白，给原字号的两条反馈留出独立行盒。
    const compactSlots = (height: number, obstacles: readonly HudBounds[]): HudBounds[] => {
      return [navTop + height / 2, upperRowTop - height / 2,
        upperRowTop - compactMessageHeight - 4 - height / 2]
        .filter(y => y - height / 2 >= navTop && y + height / 2 <= safeTop)
        .flatMap(y => slotsAt(y, safeLeft, messageRight, obstacles, height))
        .filter(slot => width(slot) >= minimumWidth)
    }
    // 常态使用初始槽，保护区进入文字行时才重新切分。
    let atBaseSlots = true
    this.layoutFeedbackForNameplate = (caption, showMessage, showOverflow) => {
      if (showMessage && message.string.includes('\n') && this.stage) {
        const geometry = this.nameplateGeometry(this.resourcesExpanded)
        const { hud } = geometry
        const { x: dx, y: dy } = this.stage.position
        const scale = this.zoom
        const sceneScale = this.sceneLayout.scale
        if (caption) hud.push(caption)
        if (showOverflow) hud.push(baseOverflow)
        if (this.cityGuideVisible) hud.push(guideBox)
        for (const name of ['ZoomInButton', 'ZoomOutButton']) {
          const button = card.getChildByName(name)
          if (button) hud.push(rect(button))
        }
        hud.push(...sceneObstacles(geometry))
        const height = message.string.split('\n').length * message.lineHeight + 4
        const span = 212
        const upper = this.cameraCaptionTop() - height / 2
        const lower = navTop + 4 + height / 2
        let fallback: HudBounds | undefined
        for (let y = upper; y >= lower; y -= 8) {
          const slots = slotsAt(y, safeLeft, messageRight, hud, height)
          for (const slot of slots) {
            if (width(slot) < span) continue
            fallback ??= slot
            for (let left = slot.left; left + span <= slot.right; left += 8) {
              if (coversReferenceRoad((left + span / 2 - dx) / scale, (y - dy) / scale,
                span / scale, height / scale, sceneScale)) continue
              atBaseSlots = false
              placeFeedback({ ...slot, left, right: left + span }, baseOverflow)
              return
            }
          }
        }
        if (fallback) {
          atBaseSlots = false
          placeFeedback(fallback, baseOverflow)
          return
        }
      }
      const blocksMessage = showMessage && caption !== null && conflicts(baseMessage, caption)
      const blocksOverflow = showOverflow && caption !== null && conflicts(baseOverflow, caption)
      if (caption === null || (!blocksMessage && !blocksOverflow)) {
        if (!atBaseSlots) placeFeedback(baseMessage, baseOverflow)
        atBaseSlots = true
        return
      }
      atBaseSlots = false
      const obstacles = [...fullHud, caption]
      const nextMessage = blocksMessage
        ? messageSlot(showOverflow ? [...obstacles, baseOverflow] : obstacles, false) : baseMessage
      const nextOverflow = showOverflow && (blocksOverflow || (showMessage && conflicts(baseOverflow, nextMessage)))
        ? overflowSlot(nextMessage, showMessage ? [...obstacles, nextMessage] : obstacles) : baseOverflow

      const messageTooNarrow = showMessage && width(nextMessage) < minimumWidth
      const overflowTooNarrow = showOverflow && width(nextOverflow) < minimumWidth
      if (guide.inlinePosition && (messageTooNarrow || overflowTooNarrow)) {
        const compactObstacles = [...compactHud, caption]
        const messageSlots = messageTooNarrow ? compactSlots(compactMessageHeight, compactObstacles) : [nextMessage]
        if (showMessage && !messageTooNarrow && showOverflow) {
          messageSlots.push(...compactSlots(compactMessageHeight, compactObstacles))
        }
        for (const candidate of messageSlots) {
          const occupied = showMessage ? [...compactObstacles, candidate] : compactObstacles
          const overflowBox = showOverflow ? compactSlots(compactOverflowHeight, occupied)[0] : baseOverflow
          if (overflowBox !== undefined) {
            placeFeedback(candidate, overflowBox, true)
            return
          }
        }
      }
      placeFeedback(nextMessage, nextOverflow)
    }
    placeFeedback(baseMessage, baseOverflow)
  }

  /** 短横屏保留完整教学键，避让现有HUD的真实盒及尚未显示的操作槽。 */
  private layoutHarvestButton(card: Node): number {
    const button = this.collectAllButton!
    const box = button.getComponent(UITransform)!
    const guide = this.defaultGuideLayout()
    type Rect = { left: number, right: number, bottom: number, top: number }
    const rect = (node: Node): Rect => {
      const transform = node.getComponent(UITransform)!
      let x = node.position.x, y = node.position.y
      for (let parent = node.parent; parent !== null && parent !== card; parent = parent.parent) {
        x += parent.position.x; y += parent.position.y
      }
      return { left: x - transform.anchorX * transform.width,
        right: x + (1 - transform.anchorX) * transform.width,
        bottom: y - transform.anchorY * transform.height,
        top: y + (1 - transform.anchorY) * transform.height }
    }
    const obstacles = card.children.filter(node => ['Header', 'Queue', 'ResourceToggleButton',
      'ReturnMainCityButton', 'ResourcePlate', 'ResourcePlateRight', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton'].includes(node.name))
    obstacles.push(...(this.selectionBar?.children ?? []).filter(node => node.name.startsWith('Detail')
      || ['SelectedTitle', 'SelectedStatus'].includes(node.name)))
    const blocked: Rect[] = obstacles.map(rect)
    blocked.push({ left: guide.x - guide.width / 2, right: guide.x + guide.width / 2,
      bottom: guide.y - guide.height / 2, top: guide.y + guide.height / 2 })
    const zoomIn = rect(card.getChildByName('ZoomInButton')!)
    const zoomLeft = zoomIn.left
    const candidates = [
      // 右侧入口与缩放键沿边排列，给东营楼体留出完整高度。
      ...(this.referenceStage ? [{ x: button.position.x, y: zoomIn.top + 8 + box.height / 2 }] : []),
      // 右侧中段让出东坡建筑随镜头放大经过的区域，短屏仍受引导与操作栏约束。
      { x: button.position.x, y: Math.min(button.position.y, -10) },
      { x: button.position.x, y: button.position.y },
      { x: zoomLeft - 8 - box.width / 2, y: button.position.y },
      // Guide底缘已进入动作条时，占用其左侧的操作条上排，给下排动作保留4px。
      { x: guide.inlinePosition
        ? this.selectedTitle!.node.position.x + this.selectedTitle!.node.getComponent(UITransform)!.width + 8 + box.width / 2
        : Math.min(guide.x - guide.width / 2 - 8, NAMEPLATE_WIDTH * CITY_ZOOM_DEFAULT / 2 + 4) - box.width / 2,
      y: this.selectionBar!.position.y + ACTION_HEIGHT / 2 - 4 - box.height / 2 },
    ]
    const fits = ({ x, y }: { x: number, y: number }): boolean => {
      const candidate = { left: x - box.width / 2, right: x + box.width / 2,
        bottom: y - box.height / 2, top: y + box.height / 2 }
      return candidate.left >= -this.contentWidth / 2 + this.safeInsets.left
        && candidate.right <= this.contentWidth / 2 - this.safeInsets.right
        && candidate.bottom >= -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT
        && candidate.top <= this.contentHeight / 2 - this.safeInsets.top
        && blocked.every(other => candidate.right <= other.left || candidate.left >= other.right
          || candidate.top <= other.bottom || candidate.bottom >= other.top)
    }
    const chosen = candidates.find(fits) ?? candidates[candidates.length - 1]!
    button.setPosition(new Vec3(chosen.x, chosen.y, 0))
    return chosen.x - box.width / 2
  }

  private publishCityModalVisibility(): void {
    // 教学随城市隐藏并保留状态；全局引导抑制只跟随可见的城市，回城再恢复。
    this.onResourceTutorialVisibility?.(this.node.activeInHierarchy
      && (this.resourceTutor !== null || this.queueDetails !== null))
  }

  private closeQueueDetails(): void {
    const details = this.queueDetails
    if (details === null) return
    this.queueDetails = null
    details.node.active = false
    details.node.destroy()
    this.publishCityModalVisibility()
  }

  /** 顶栏只放可辨读的占用摘要，完整服务端说明交给既有可滚动详情样式。 */
  private openQueueDetails(): void {
    const panel = this.panel, card = this.card
    if (panel === null || this.resp === null || card === null || this.queueDetails !== null) return
    this.buildPicker?.hide()
    const dialog = new Node('QueueDetailsPanel')
    dialog.layer = card.layer
    ;(this.node.parent ?? this.node).addChild(dialog)
    dialog.addComponent(UITransform).setContentSize(520, 360)
    dialog.on('touch-start', (event?: EventTouch) => {
      if (event !== undefined) event.propagationStopped = true
    }, this)
    const scrim = new Node('scrim')
    scrim.layer = dialog.layer
    dialog.addChild(scrim)
    scrim.addComponent(UITransform).setContentSize(4000, 4000)
    const mask = scrim.addComponent(Graphics)
    mask.fillColor = DIALOG_SCRIM
    mask.rect(-2000, -2000, 4000, 4000)
    mask.fill()
    scrim.on('touch-start', (event?: EventTouch) => {
      if (event !== undefined) event.propagationStopped = true
    }, this)
    const title = this.addLabel(dialog, 'title', 0, 0, COLOR_COPPER_GOLD, 22)
    title.string = '建造队列详情'
    const labels = ['QueueStatus', 'QueueExpansion', 'QueueLimit', 'QueueUnplaced', 'QueueCollectHint'].map(name => {
      const label = this.addLabel(dialog, name, 0, 0, name === 'QueueUnplaced' ? COLOR_WARNING : COLOR_TEXT, 18)
      label.horizontalAlign = Label.HorizontalAlign.LEFT
      return label
    })
    const close = new Node('QueueDetailsClose')
    close.layer = dialog.layer
    dialog.addChild(close)
    close.addComponent(UITransform)
    applyDialogButton(close, true, 160, 36)
    this.addLabel(close, 'Caption', 0, 0, COLOR_TEXT, 16).string = '返回城内'
    close.on('touch-start', (event?: EventTouch) => {
      if (event !== undefined) event.propagationStopped = true
      this.closeQueueDetails()
    }, this)
    const layout = fitExistingDialog(dialog, dialog, [title.node, ...labels.map(label => label.node)],
      [close], 'ui.panel.iron', 520, 360, { flow: true })
    this.queueDetails = { node: dialog, labels, layout }
    this.publishCityModalVisibility()
    this.renderQueueDetails(buildCityGrid(panel.rows, panel.gridSize ?? CITY_GRID_FALLBACK_SIZE))
  }

  /** 后台刷新更新已打开的内容，继续保留同一弹窗与滚动位置。 */
  private renderQueueDetails(grid: CityGrid): void {
    const details = this.queueDetails, panel = this.panel, resp = this.resp
    if (details === null || panel === null || resp === null) return
    const collect = panel.collectHint === null ? ''
      : panel.collectHint + '。返回城内，选中等级为绿色的建筑，点击「收割」同时结算离线产出。'
    const texts = [panel.queueText, panel.queueExpandText ?? '', `总上限 ${resp.queues.max} 条`,
      grid.unplaced.length === 0 ? '' : `${grid.unplaced.length} 栋坐标异常`, collect]
    details.labels.forEach((label, index) => {
      label.string = texts[index] ?? ''
      label.node.active = label.string.length > 0
    })
    details.layout(false)
  }

  /** 按钮留在标题行的既有净区，与队列、Guide 和资源读数分别占槽。 */
  private createHeaderControl(parent: Node, name: string, x: number, y: number,
                              caption: string, action: () => void): Label {
    const button = new Node(name)
    button.layer = parent.layer
    parent.addChild(button)
    button.setPosition(new Vec3(x, y, 0))
    button.addComponent(UITransform).setContentSize(new Size(HEADER_CONTROL_WIDTH, HEADER_CONTROL_HEIGHT))
    if (!applyCommandButton(button, 'normal', HEADER_CONTROL_WIDTH, HEADER_CONTROL_HEIGHT)) {
      const graphics = button.addComponent(Graphics)
      graphics.fillColor = COLOR_PANEL
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 1
      graphics.roundRect(-HEADER_CONTROL_WIDTH / 2, -HEADER_CONTROL_HEIGHT / 2,
        HEADER_CONTROL_WIDTH, HEADER_CONTROL_HEIGHT, 4)
      graphics.fill()
      graphics.stroke()
    }
    const label = this.addLabel(button, 'Caption', 0, 0, COLOR_TEXT, 14)
    label.string = caption
    button.on('touch-start', (event?: EventTouch) => {
      if (event !== undefined) event.propagationStopped = true
      action()
    }, this)
    return label
  }

  private setResourcesExpanded(expanded: boolean): void {
    this.resourcesExpanded = expanded
    for (const name of ['ResourcePlate', 'ResourcePlateRight']) {
      const plate = this.card?.getChildByName(name)
      if (plate != null) plate.active = expanded
    }
    for (const label of this.resourceLabels) label.node.active = expanded
    if (this.resourceOverflowLabel !== null) this.resourceOverflowLabel.node.active = expanded
    this.refreshFeedbackLayout()
    this.layoutSelectedNameplate(this.panel?.rows.find(row => row.id === this.selectedId) ?? null)
    if (this.resourceToggleLabel !== null) this.resourceToggleLabel.string = expanded ? '收起资源' : '查看资源'
  }

  /** 显式回主堡才重新默认取景，正常数据刷新继续尊重玩家拖缩后的镜头。 */
  private returnToMainCity(): void {
    const main = this.panel?.rows.find(row => row.configId === 'main_city')
    if (main === undefined) return
    this.buildPicker?.hide()
    this.clearBuildPrompt()
    this.buildMode = false
    this.buildSelectionId = null
    this.selectedId = main.id
    this.zoom = this.defaultCameraZoom()
    this.viewAdjusted = false
    this.render()
  }

  private buildGrid(parent: Node): void {
    const grid = new Node('CityGrid')
    grid.layer = parent.layer
    parent.addChild(grid)
    grid.addComponent(UITransform).setContentSize(new Size(this.contentWidth, this.contentHeight))
    // 满屏：内容区与可视区重合，锚点落点才是底图上建筑的真实屏幕位置
    grid.setPosition(new Vec3(0, 0, 0))
    this.buildGround(grid)
    this.buildPreviews(grid)
    // 共用一层地面投影，避免前排建筑的阴影穿过自身透明处，压暗身后的屋顶。
    const shadows = new Node('BuildingShadows')
    shadows.layer = grid.layer
    grid.addChild(shadows)
    shadows.addComponent(UITransform)
    this.buildingShadows = shadows.addComponent(Graphics)
    // Cocos 按子节点次序绘制。落地越靠画面下方越晚画；服务器格位只负责取数据。
    const ordered = scenePlatesBackToFront(this.sceneLayout.plates)
    const nameplates = new Node('CityNameplates')
    nameplates.layer = grid.layer
    nameplates.addComponent(UITransform).setContentSize(new Size(this.contentWidth, this.contentHeight))
    for (const plate of ordered) {
      // 这里的 index 只是**节点名**（`Grid-35`），不参与任何查表 ⇒ 用锚点表自己的网格宽度。
      // 查表那一侧走 `grid.size`（服务端下发的边长），两件事别混。
      const index = plate.gridY * SCENE_GRID_WIDTH + plate.gridX
      const tile = new Node(`Grid-${index}`)
      tile.layer = grid.layer
      grid.addChild(tile)
      tile.setPosition(new Vec3(plate.x, plate.y, 0))
      // 命中盒只包住基座附近；透明屋顶不抢相邻建筑的点击。
      tile.addComponent(UITransform).setContentSize(
        new Size(Math.max(46, plate.width), Math.max(42, plate.height)))
      const graphics = tile.addComponent(Graphics)
      const icon = new Node('BuildingIcon')
      icon.layer = tile.layer
      tile.addChild(icon)
      // 图标底边就是锚点：建筑向上长，名字压在基座下，场景不再显示矩形脚印。
      icon.setPosition(new Vec3(0, 0, 0))
      const iconBox = icon.addComponent(UITransform)
      iconBox.setAnchorPoint(0.5, 0)
      iconBox.setContentSize(new Size(plate.width, plate.width))
      const labelAnchor = new Node(`LabelAnchor-${index}`)
      labelAnchor.layer = grid.layer
      nameplates.addChild(labelAnchor)
      labelAnchor.setPosition(new Vec3(plate.x, plate.y, 0))
      labelAnchor.setScale(new Vec3(NAMEPLATE_BASE_SCALE, NAMEPLATE_BASE_SCALE, 1))
      const labelHitBox = labelAnchor.addComponent(UITransform)
      labelHitBox.setContentSize(new Size(NAMEPLATE_WIDTH, NAMEPLATE_HEIGHT))
      // 锚点仍是建筑脚面；触摸盒仅覆盖其下的真实铭牌，不扩大到相邻楼体。
      labelHitBox.setAnchorPoint(0.5, 0.5 - NAMEPLATE_Y / NAMEPLATE_HEIGHT)
      const nameplate = new Node('BuildingNameplate')
      nameplate.layer = labelAnchor.layer
      labelAnchor.addChild(nameplate)
      nameplate.setPosition(new Vec3(0, NAMEPLATE_Y, 0))
      nameplate.addComponent(UITransform).setContentSize(new Size(NAMEPLATE_WIDTH, NAMEPLATE_HEIGHT))
      const nameplateGraphics = nameplate.addComponent(Graphics)
      const levelLabel = this.addLabel(labelAnchor, 'Level', 30, NAMEPLATE_Y, COLOR_NAMEPLATE_IVORY, 12)
      this.outlineFor(levelLabel)
      capWidth(levelLabel, 30)
      const nameLabel = this.addLabel(labelAnchor, 'Name', -17, NAMEPLATE_Y, COLOR_NAMEPLATE_IVORY, 14)
      this.outlineFor(nameLabel)
      capWidth(nameLabel, 57)
      this.gridTiles.push({ node: tile, graphics, icon, labelAnchor, nameplate, nameplateGraphics,
        levelLabel, nameLabel, plate })
    }
    // 整层晚于全部建筑：前庭的楼体不能盖住后方主堡的框与文字。
    grid.addChild(nameplates)
  }

  /** 铭牌中的浅字加一圈细暗边，缩放后仍清楚，但不形成粗重黑字块。 */
  private outlineFor(label: Label): void {
    const outline = label.node.addComponent(LabelOutline)
    outline.color = COLOR_LABEL_OUTLINE
    outline.width = 1
  }

  private buildPreviews(grid: Node): void {
    if (this.referenceStage) {
      return
    }
    for (const [configId, [gridX, gridY]] of Object.entries(BUILDING_PREVIEWS)) {
      const plate = this.sceneLayout.plates.find((entry) =>
        entry.gridX === gridX && entry.gridY === gridY)
      if (plate === undefined) {
        continue
      }
      const node = new Node(`Plan-${configId}`)
      node.layer = grid.layer
      grid.addChild(node)
      node.setPosition(new Vec3(plate.x, plate.y - 2, 0))
      const box = node.addComponent(UITransform)
      box.setAnchorPoint(0.5, 0)
      node.active = false
      this.previewNodes.set(configId, node)
    }
  }

  private syncPreviews(): void {
    if (this.referenceStage) {
      for (const node of this.previewNodes.values()) {
        node.active = false
      }
      return
    }
    const built = new Set(this.panel?.rows.map((row) => row.configId) ?? [])
    const planned = new Set(this.panel?.buildOptions.map((option) => option.configId) ?? [])
    for (const [configId, node] of this.previewNodes) {
      const ref = BUILDING_PREVIEWS[configId]
      const artKey = buildingArtKey(configId)
      const plate = ref === undefined ? undefined : this.sceneLayout.plates.find((entry) =>
        entry.gridX === ref[0] && entry.gridY === ref[1])
      if (ref === undefined || plate === undefined || artKey === null
          || built.has(configId) || !planned.has(configId)) {
        node.active = false
        continue
      }
      const size = buildingIconSize(configId, plate.width) * ref[2] * 1.18
      const shown = applyAnyIconSprite(node, artKey, size, size)
      const sprite = node.getComponent(Sprite)
      if (sprite !== null) {
        sprite.color = PREVIEW_TINT
      }
      node.active = shown
    }
  }

  /**
   * 城界地基：同类 SLG 的城界语言 —— 先有"地皮"，建筑才是"盖在上面"。
   * 之前格子直接浮在面板底色上，读起来像表格而不像一座城。
   */
  private buildGround(grid: Node): void {
    const ground = new Node('Ground')
    ground.layer = grid.layer
    grid.addChild(ground)
    ground.addComponent(UITransform)
    if (this.referenceStage) {
      const paving = new Node('CityPaving')
      paving.layer = ground.layer
      ground.addChild(paving)
      paving.addComponent(UITransform)
      const scale = this.terrainWidth / 1536
      paving.setScale(new Vec3(scale, scale, 1))
      paving.setPosition(new Vec3(-this.terrainWidth / 2, this.terrainHeight / 2, 0))
      // 静态地景都在墙体下方，按底图像素顺序绘制，共用一份顶点和索引缓冲。
      const graphics = paving.addComponent(Graphics)
      paintCityPaving(graphics)
      paintStoneStrip(graphics, EAST_LANE, [
        new Color(197, 178, 140, 204), new Color(175, 156, 124, 202),
        new Color(215, 197, 160, 195), new Color(188, 173, 143, 213),
      ])
      paintStoneStrip(graphics, EAST_TERRACE_LANE, [
        new Color(174, 156, 98, 204), new Color(152, 134, 82, 202),
        new Color(192, 175, 118, 195), new Color(165, 151, 101, 213),
      ])
      buildCityPerimeter(ground, this.sceneLayout.scale, graphics)
      this.buildGateWalls(grid, graphics)
      return
    }
    ground.setScale(new Vec3(this.decorScale, this.decorScale, 1))
    const graphics = ground.addComponent(Graphics)
    const byDistrict = new Map<SceneDistrict, ProjectedPlate[]>()
    for (const plate of this.sceneLayout.plates) {
      const list = byDistrict.get(plate.district) ?? []
      list.push(plate)
      byDistrict.set(plate.district, list)
    }
    for (const [district, plates] of byDistrict) {
      const cx = plates.reduce((sum, p) => sum + p.x, 0) / plates.length
      const cy = plates.reduce((sum, p) => sum + p.y, 0) / plates.length
      const minX = Math.min(...plates.map((p) => p.x - p.width / 2))
      const maxX = Math.max(...plates.map((p) => p.x + p.width / 2))
      const minY = Math.min(...plates.map((p) => p.y - p.height))
      const maxY = Math.max(...plates.map((p) => p.y + p.height))
      graphics.fillColor = GROUND_BY_DISTRICT[district]
      graphics.ellipse(cx, cy, (maxX - minX) * 0.32 + 24,
        (maxY - minY) * 0.32 + 22)
      graphics.fill()
    }

    // 主轴和支路就是“像城”的第一语言，不能再靠格线暗示地块。
    paintRoad(graphics, [
      [-18, 196], [-6, 140], [12, 88], [-2, 42], [4, -8], [-8, -76], [8, -142],
      [0, cityGateWallCenterY(this.contentHeight, this.safeInsets.bottom, this.decorScale,
        this.stage?.position.y ?? 0, this.stage?.scale.y ?? this.zoom) / this.decorScale],
    ], 28)
    paintRoad(graphics, [[0, 32], [-105, 30], [-190, 4], [-270, -48]], 12)
    paintRoad(graphics, [[0, 32], [105, 30], [190, 4], [270, -48]], 12)
    paintRoad(graphics, [[0, -52], [-100, -78], [-185, -126], [-250, -166]], 11)
    paintRoad(graphics, [[0, -52], [100, -78], [185, -126], [250, -166]], 11)
    graphics.fillColor = PLAZA_COLOR
    graphics.ellipse(0, 8, 82, 40)
    graphics.fill()
    graphics.strokeColor = new Color(174, 154, 117, 175)
    graphics.lineWidth = 4
    graphics.ellipse(0, 8, 82, 40)
    graphics.stroke()
    graphics.fillColor = new Color(143, 129, 101, 245)
    graphics.ellipse(0, 8, 54, 26)
    graphics.fill()
    graphics.fillColor = new Color(182, 171, 145, 250)
    graphics.circle(0, 12, 13)
    graphics.fill()
    graphics.fillColor = new Color(68, 65, 59, 245)
    graphics.circle(0, 12, 6)
    graphics.fill()
    for (const [x, y, w, h] of [
      [-105, -8, 34, 22], [-70, -42, 30, 20], [66, -42, 31, 21],
      [102, -8, 34, 22], [-88, 40, 30, 20], [84, 40, 31, 21],
    ] as const) {
      paintTent(graphics, x, y, w, h)
    }

    // 非功能民居只负责把街巷串成一座城，点击与存档都不消费它们。
    for (const [x, y, w, h] of [
      [-318, 138, 32, 24], [-276, 112, 38, 27], [-244, 74, 31, 23],
      [-320, 34, 35, 25], [-278, 4, 30, 22], [-226, -24, 36, 26],
      [282, 138, 35, 25], [322, 110, 31, 23], [251, 76, 38, 27],
      [318, 38, 33, 24], [278, 4, 30, 22], [232, -26, 36, 26],
      [-292, -102, 34, 24], [-246, -130, 31, 22],
      [258, -104, 34, 24], [302, -132, 31, 22],
    ] as const) {
      paintCottage(graphics, x, y, w, h)
    }
    for (const [x, y, size] of [
      [-360, 166, 24], [-340, 74, 20], [-350, -48, 22],
      [342, 164, 25], [356, 70, 21], [344, -48, 22],
      [-205, 170, 18], [210, 170, 18],
    ] as const) {
      paintTree(graphics, x, y, size)
    }

    this.buildGateWalls(grid, graphics)
  }

  private buildGateWalls(grid: Node, shadowGraphics: Graphics): void {
    if (this.referenceStage) {
      // 参考图的石板路从西南斜入城，门塔与外翼随地形一起移动，门洞对准斜坡。
      const scale = this.sceneLayout.scale
      for (const { name, x, y, width, cropX, cropWidth } of GATE_FLANKS) {
        const wall = new Node(name)
        wall.layer = grid.layer
        grid.addChild(wall)
        wall.setPosition(new Vec3(x * scale, y * scale, 0))
        const jamb = GATE_JAMBS.find(part => part.tower === name)
        // 预载图只取无旗的灰瓦斜顶。缺图时仍用原来的完整平顶，外翼只取墙身。
        const roof = jamb ? new Node('GateRoof') : null
        const roofHeight = 13 * scale
        const pitched = roof !== null && applySimpleSprite(roof, 'map.entity.allianceBuilding', 23 * scale, roofHeight,
          { x: 52, y: 26, width: 35, height: 15 })
        const cut = pitched ? 88 : 0
        const pixel = WALL_SCALE * scale
        const loaded = applySimpleSprite(wall, 'city.wall', width * scale, (310 - cut) * pixel,
          { x: cropX, y: cut, width: cropWidth, height: 310 - cut })
        if (loaded) {
          // 墙片以舞台中心为原点，铺石以底图左上角为原点。暗影下沿与墙脚相切。
          const paving = shadowGraphics.node
          const cx = (wall.position.x - paving.position.x) / paving.scale.x
          const cy = (wall.position.y - paving.position.y - (GATE_HEIGHT / 2 - 3) * scale) / paving.scale.y
          shadowGraphics.fillColor = WALL_SHADOW
          shadowGraphics.ellipse(cx, cy, width * scale / (2 * paving.scale.x), 3 * scale / paving.scale.y)
          shadowGraphics.fill()
        }
        if (!loaded || !jamb) {
          roof?.destroy()
          continue
        }
        const towerX = (392 - cropX - cropWidth / 2) * pixel
        if (roof && pitched) {
          // 裁去平顶后固定原墙脚，斜檐与塔身搭接，整塔原包络继续参与避让。
          wall.getComponent(UITransform)!.setAnchorPoint(0.5, 155 / (310 - cut))
          roof.layer = wall.layer
          wall.addChild(roof)
          roof.setPosition(new Vec3(towerX, GATE_HEIGHT * scale / 2 - roofHeight / 2, 0))
        } else {
          roof?.destroy()
        }
        const light = new Node('GateRelief')
        light.layer = wall.layer
        wall.addChild(light)
        light.setPosition(new Vec3(towerX, 155 * pixel, 0))
        light.setScale(new Vec3(pixel, pixel, 1))
        paintGateRelief(light.addComponent(Graphics), pitched)
        const stone = new Node('GateJamb')
        stone.layer = wall.layer
        wall.addChild(stone)
        stone.setPosition(new Vec3((jamb.x - x) * scale, (jamb.y - y) * scale, 0))
        applySimpleSprite(stone, 'city.wall', jamb.width * scale, jamb.height * scale,
          { x: jamb.cropX, y: 85, width: jamb.cropWidth, height: 220 })
      }
      return
    }
    // 程序地面把路画到操作栏上缘，两段短墙与这条路共用终点。
    const wallY = cityGateWallCenterY(this.contentHeight, this.safeInsets.bottom, this.decorScale,
      this.stage?.position.y ?? 0, this.stage?.scale.y ?? this.zoom)
    const westWall = new Node('CityWallWest')
    westWall.layer = grid.layer
    grid.addChild(westWall)
    westWall.setPosition(new Vec3(-330 * this.decorScale, wallY, 0))
    westWall.angle = CITY_WALL_ANGLE
    applySimpleSprite(westWall, 'city.wall', CITY_WALL_WIDTH * this.decorScale, CITY_WALL_HEIGHT * this.decorScale)
    const eastWall = new Node('CityWallEast')
    eastWall.layer = grid.layer
    grid.addChild(eastWall)
    eastWall.setPosition(new Vec3(330 * this.decorScale, wallY, 0))
    eastWall.angle = -CITY_WALL_ANGLE
    applySimpleSprite(eastWall, 'city.wall', CITY_WALL_WIDTH * this.decorScale, CITY_WALL_HEIGHT * this.decorScale)
    shadowGraphics.fillColor = WALL_SHADOW
    shadowGraphics.ellipse(0, wallY / this.decorScale - 18, 160, 18)
    shadowGraphics.fill()
    this.layoutGateWalls()
  }

  private layoutGateWalls(): void {
    if (this.referenceStage) return
    const stage = this.stage
    const bar = this.selectionBar
    const grid = stage?.getChildByName('CityGrid')
    const stageTransform = stage?.getComponent(UITransform)
    const barTransform = bar?.getComponent(UITransform)
    if (stage === null || stage === undefined || grid === null || grid === undefined
        || stageTransform === null || stageTransform === undefined
        || bar === null || bar === undefined || barTransform === null || barTransform === undefined
        || Math.abs(stage.scale.y) < 0.001) {
      return
    }
    const barTopWorld = barTransform.convertToWorldSpaceAR(new Vec3(0, barTransform.height / 2, 0))
    const barTopInStage = stageTransform.convertToNodeSpaceAR(barTopWorld)
    const localClearance = CITY_GATE_HUD_CLEARANCE / Math.abs(stage.scale.y)
    for (const name of ['CityWallWest', 'CityWallEast']) {
      const wall = grid.getChildByName(name)
      const transform = wall?.getComponent(UITransform)
      if (wall === null || wall === undefined || transform === null || transform === undefined) continue
      const angle = Math.abs(wall.angle) * Math.PI / 180
      const halfHeight = transform.width / 2 * Math.sin(angle) + transform.height / 2 * Math.cos(angle)
      wall.setPosition(new Vec3(wall.position.x, barTopInStage.y + localClearance + halfHeight, wall.position.z))
    }
  }

  private buildActionBar(parent: Node): void {
    const bar = new Node('SelectionBar')
    bar.layer = parent.layer
    parent.addChild(bar)
    this.selectionBar = bar
    bar.addComponent(UITransform).setContentSize(new Size(this.contentWidth, ACTION_HEIGHT))
    // 落在底部导航条之上：满屏城景后不能再按卡片高度算，否则会被导航压住
    bar.setPosition(new Vec3(0, -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + ACTION_HEIGHT / 2, 0))
    const background = new Node('SelectionBarBackground')
    background.layer = bar.layer
    bar.addChild(background)
    background.addComponent(UITransform).setContentSize(new Size(this.contentWidth, ACTION_HEIGHT))
    // 展开时整块底板都挡住城景，不能从按钮之间点中背后的空地。
    background.on('touch-start', () => {}, this)
    this.selectionBarBackground = background
    const graphics = background.addComponent(Graphics)
    graphics.fillColor = COLOR_PANEL
    graphics.strokeColor = COLOR_COPPER_GOLD
    graphics.lineWidth = 1
    graphics.roundRect(-this.contentWidth / 2, -ACTION_HEIGHT / 2,
      this.contentWidth, ACTION_HEIGHT, 8)
    graphics.fill()
    graphics.stroke()

    const left = -this.contentWidth / 2 + this.safeInsets.left + 12
    const compact = this.defaultGuideLayout().inlinePosition
    // 按钮簇整体靠右：左半给名字与状态，右半给动作，
    // 否则满屏城景下选择栏右半永远是一条空带（实测空约 45% 宽）。
    // 缩放键同在动作条带，按其完整左缘为取消键留8px，而非只给按钮中心留位置。
    const zoomLeft = this.contentWidth / 2 - this.safeInsets.right - FRAME_BAND - ZOOM_BUTTON_WIDTH - 6
    const clusterLeft = zoomLeft - (compact ? ZOOM_BUTTON_WIDTH + 4 : 0) - 8 - ACTION_BUTTON_WIDTH / 2 - 348
    const firstActionLeft = clusterLeft - 12 - ACTION_BUTTON_WIDTH / 2
    const textCap = compact ? 140 : Math.max(160, Math.min(300, firstActionLeft - left - 8))
    this.selectedTitle = this.addLabel(bar, 'SelectedTitle', left, 0, COLOR_COPPER_GOLD, 17, true, textCap)
    this.selectedStatus = this.addLabel(bar, 'SelectedStatus', left, 0, COLOR_TEXT_DIM, 14, true, textCap)
    const titleHeight = this.selectedTitle.node.getComponent(UITransform)!.height
    const statusHeight = this.selectedStatus.node.getComponent(UITransform)!.height
    const titleY = ACTION_HEIGHT / 2 - 4 - titleHeight / 2
    this.selectedTitle.node.setPosition(new Vec3(left, titleY, 0))
    this.selectedStatus.node.setPosition(new Vec3(left, titleY - titleHeight / 2 - 4 - statusHeight / 2, 0))
    this.selectedStatus.overflow = Label.Overflow.SHRINK

    // 展开操作栏时使用上排。空闲时把入口移到研究下方，留出西营与城门。
    const sideEntry = this.referenceStage && this.defaultCameraZoom() >= 0.8
    const entryWidth = compact || sideEntry ? 96 : CORNER_KEY_WIDTH
    const sideInset = FRAME_BAND + (sideEntry ? 6 + entryWidth / 2 : 76)
    const firstEntryX = left + textCap + 8 + entryWidth / 2
    const build = this.createActionButton(bar, 'DetailBuildButton', '建造',
      compact ? firstEntryX + entryWidth + 8 : 0, 'build')
    if (compact) build.setPosition(new Vec3(build.position.x, ACTION_HEIGHT / 2 - 21, 0))
    else this.positionBuildEntry(false)
    this.createActionButton(bar, 'DetailUpgradeButton', '升级', clusterLeft - 12, 'upgrade')
    this.createActionButton(bar, 'DetailCollectButton', '收割', clusterLeft - 12, 'collect')
    this.createActionButton(bar, 'DetailSpeedAdButton', '广告加速', clusterLeft + 78, 'speedAd')
    this.createActionButton(bar, 'DetailSpeedGoldButton', '金币加速', clusterLeft + 168, 'speedGold')
    // 暂停/恢复共用同一个 x：同一时刻只可能显示一个（升级中才可暂停、已暂停才能恢复），
    // 与「升级 / 收割」共用 -12 是同一个做法。
    this.createActionButton(bar, 'DetailPauseButton', '暂停', clusterLeft + 258, 'pause')
    this.createActionButton(bar, 'DetailResumeButton', '恢复', clusterLeft + 258, 'resume')
    this.createActionButton(bar, 'DetailCancelButton', '取消', clusterLeft + 348, 'cancel')

    const collectAll = new Node('CollectAllButton')
    collectAll.layer = parent.layer
    parent.addChild(collectAll)
    this.collectAllButton = collectAll
    // 先按Guide下方放教学入口，资源板建好后再用真实HUD矩形择位。
    const guide = this.defaultGuideLayout()
    const teachingWidth = entryWidth
    collectAll.setPosition(new Vec3(
      this.contentWidth / 2 - this.safeInsets.right - sideInset,
      guide.y - guide.height / 2 - 8 - 17, 0))
    collectAll.addComponent(UITransform).setContentSize(new Size(teachingWidth, 34))
    if (!applyCommandButton(collectAll, 'normal', teachingWidth, 34)) {
      const collectGraphics = collectAll.addComponent(Graphics)
      collectGraphics.fillColor = COLOR_PANEL
      collectGraphics.strokeColor = COLOR_COPPER_GOLD
      collectGraphics.lineWidth = 2
      collectGraphics.roundRect(-teachingWidth / 2, -17, teachingWidth, 34, 6)
      collectGraphics.fill()
      collectGraphics.stroke()
    }
    this.addLabel(collectAll, 'Caption', 0, 0, COLOR_TEXT, 15).string = this.harvestLearning?.collectAllUnlocked === true ? '一键收割' : '资源教学'
    collectAll.on('touch-start', (_event: EventTouch) => {
      if (this.harvestLearning?.collectAllUnlocked === true) this.onCollect?.(null)
      else this.openResourceTutorial()
    }, this)

    // 研究页是**全局一页一队列**，不是某个建筑的属性 ⇒ 不挂在学院行上（挂上去会带来两个够不着的
    // 时刻：没选中学院、学院正在升级把按钮条占满）。学院等级仍是服务端的真门槛
    // （TECH_ACADEMY_REQUIRED 会把原因原样送回来）。
    //
    // 常规高度放内容区左下、选择栏上沿；低可用高度放操作条上排，
    // 与建造入口同宽同排，避开Guide及下排动作键簇。
    // 研究入口与左侧资源栏对齐，给西坡工坊和楼脚铭牌留出空间。
    const researchInset = this.referenceStage ? 12 + entryWidth / 2 : sideInset
    const tech = new Node('TechOpenButton')
    tech.layer = parent.layer
    parent.addChild(tech)
    tech.setPosition(new Vec3(
      compact ? firstEntryX + (entryWidth + 8) * 2 : -this.contentWidth / 2 + this.safeInsets.left + researchInset,
      compact ? bar.position.y + ACTION_HEIGHT / 2 - 21
        : -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + ACTION_HEIGHT + 17, 0))
    tech.addComponent(UITransform).setContentSize(new Size(entryWidth, 34))
    if (!applyCommandButton(tech, 'normal', entryWidth, 34)) {
      const techGraphics = tech.addComponent(Graphics)
      techGraphics.fillColor = COLOR_PANEL
      techGraphics.strokeColor = COLOR_COPPER_GOLD
      techGraphics.lineWidth = 2
      techGraphics.roundRect(-entryWidth / 2, -17, entryWidth, 34, 6)
      techGraphics.fill()
      techGraphics.stroke()
    }
    this.addLabel(tech, 'Caption', 0, 0, COLOR_TEXT, 15).string = '学院 · 研究'
    tech.on('touch-start', (event: EventTouch) => {
      // 展开后嵌在详情栏内的入口只响应自身，栏外仍给可见的楼脚让位。
      if (tech.position.y > bar.position.y + ACTION_HEIGHT / 2 && this.selectBuildingAt(event.getUILocation(), false)) return
      this.onOpenTech?.()
    }, this)
  }

  private createActionButton(parent: Node, name: string, text: string, x: number,
                             kind: RowAction): Node {
    const button = new Node(name)
    button.layer = parent.layer
    parent.addChild(button)
    button.setPosition(new Vec3(x, -20, 0))
    const width = kind === 'build' ? (this.defaultGuideLayout().inlinePosition ? 96 : CORNER_KEY_WIDTH) : ACTION_BUTTON_WIDTH
    const height = kind === 'build' ? 34 : ACTION_BUTTON_HEIGHT
    button.addComponent(UITransform).setContentSize(new Size(width, height))
    if (!applyCommandButton(button, 'normal', width, height)) {
      const graphics = button.addComponent(Graphics)
      graphics.fillColor = COLOR_PANEL
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 1
      graphics.roundRect(-width / 2, -height / 2, width, height, 5)
      graphics.fill()
      graphics.stroke()
    }
    const caption = this.addLabel(button, 'Caption', 0, 0, COLOR_TEXT, 12)
    caption.string = text
    caption.overflow = Label.Overflow.SHRINK
    if (kind === 'build') {
      caption.lineHeight = caption.fontSize + 6
      caption.enableWrapText = false
      capWidth(caption, width - 16)
    }
    button.active = false
    this.actionButtons.set(button, kind)
    return button
  }

  private layoutCard(): void {
    const card = this.card
    if (card === null) {
      return
    }
    card.getComponent(UITransform)?.setContentSize(new Size(this.contentWidth, this.contentHeight))
    const frame = this.frameGraphics
    if (frame !== null) {
      frame.clear()
      frame.fillColor = COLOR_PANEL
      frame.strokeColor = COLOR_COPPER_GOLD
      frame.lineWidth = 2
      frame.roundRect(-this.contentWidth / 2, -this.contentHeight / 2,
        this.contentWidth, this.contentHeight, 10)
      frame.fill()
      frame.stroke()
      applySlicedSprite(frame.node, 'ui.panel.kingdom', this.contentWidth, this.contentHeight)
    }
    // 城景铺满整块可视区：既不缩放也不偏移。
    // 旧版按卡片尺寸缩到 0.56 并上移 48px —— 那正是热区只覆盖屏幕中部的另一半原因。
    card.setScale(new Vec3(1, 1, 1))
    card.setPosition(new Vec3(0, 0, 0))
  }

  private render(): void {
    const panel = this.panel
    if (panel === null) {
      return
    }
    this.lastRenderedSecond = Math.floor(sys.now() / 1000)
    // 网格边长用**服务端下发的那个**（`CityListResp.gridSize`）：
    // 写死就是「客户端抄配置表」，而表一改客户端就会判错坐标（建筑被说成越界）。
    const gridSize = panel.gridSize ?? CITY_GRID_FALLBACK_SIZE
    const grid = buildCityGrid(panel.rows, gridSize)

    const selected = this.buildMode ? null
      : panel.rows.find((row) => row.id === this.selectedId) ?? null
    this.selectedId = selected?.id ?? null

    const placedCount = grid.cells.reduce((count, cell) => count + (cell === null ? 0 : 1), 0)
    if (this.headerLabel !== null) {
      // 只在标题行显示到点数量，长说明在紧邻的队列详情里随状态刷新。
      this.headerLabel.string = panel.collectHint ?? `内城 · 建筑 ${placedCount}/${gridSize * gridSize}`
      this.headerLabel.color = panel.collectHint === null ? COLOR_COPPER_GOLD : COLOR_GOOD
    }
    if (this.queueLabel !== null) {
      // 直接消费结构化队列数值，不从完整中文说明中反解数字。
      const queues = this.resp?.queues
      const queue = queues === undefined ? panel.queueText : `队列${queues.used}/${queues.available}`
      this.queueLabel.string = `${queue} ${grid.unplaced.length === 0 ? '详情' : '异常'}`
      this.queueLabel.color = grid.unplaced.length === 0 ? COLOR_COPPER_GOLD : COLOR_WARNING
    }
    this.renderQueueDetails(grid)
    panel.resourceLines.forEach((line, index) => {
      const label = this.resourceLabels[index]
      if (label !== undefined) {
        label.string = line.text
        // 「体力」那一行可点：打开体力详情。**按资源种类认**（协议枚举 STAMINA），
        // 不按中文名前缀 —— 中文名是 `resource.json` 的表值，
        // 它一改（或者客户端那份映射一改）这条判断就**静默失效**：
        // 那一行不再可点，玩家点体力没反应，而所有测试都照绿。
        // 也不写死行列号：资源条的排列来自服务端下发的资源表，
        // 写死第 5 格这种事会在改表那天静默失效。
        const node = label.node
        node.off('touch-start')
        if (line.type === 'STAMINA') {
          node.on('touch-start', () => this.onStamina?.(), this)
        }
      }
    })
    // 尾部要清：`resources` 是服务端按玩家状态拼的 map（`CityAppService.toResourceMap`），
    // 键数不固定 —— 只写不清的话，条数一变短，后面那几颗就还留着**上一次的旧数值**，
    // 玩家读到的是"我还有 8000 石头"，而那个数属于上一帧。
    for (let index = panel.resourceLines.length; index < this.resourceLabels.length; index++) {
      const stale = this.resourceLabels[index]
      if (stale !== undefined) {
        stale.node.off('touch-start')
        stale.string = ''
      }
    }
    // 比槽位多的那一截不能静默丢掉（丢了就是"资源少了一种"却没有任何地方说），
    // 但也绝不因此撑破头部那一块 —— 交给 `resourceOverflowLabel` 显式说一句还有几项没画。
    if (this.resourceOverflowLabel !== null) {
      const hidden = panel.resourceLines.length - this.resourceLabels.length
      this.resourceOverflowLabel.string = hidden > 0 ? `另有 ${hidden} 项资源未显示` : ''
    }

    this.syncPreviews()
    this.renderGrid(grid)
    this.renderSelection(selected)
  }

  /** 邻格的矩形热区可能盖住金圈边缘，按所绘椭圆判定玩家实际点中的空地。 */
  private openMarkedPlot(event?: EventTouch): boolean {
    if (!this.buildMode || !event || !this.panel?.buildOptions.length) return false
    const point = event.getUILocation()
    const world = new Vec3(point.x, point.y, 0)
    for (const tile of this.gridTiles) {
      if (tile.nameplate.active) continue
      const local = tile.node.getComponent(UITransform)!.convertToNodeSpaceAR(world)
      if ((local.x / BUILD_MARKER_RX) ** 2 + (local.y / BUILD_MARKER_RY) ** 2 <= 1) {
        this.openBuildPicker(tile.plate.gridX, tile.plate.gridY)
        return true
      }
    }
    return false
  }

  /** 先保证每栋楼的地面入口，再按绘制顺序从前往后检查实色楼体。 */
  private selectBuildingAt(point: Vec2, includeArt = true): boolean {
    const panel = this.panel
    if (panel === null) return false
    const world = new Vec3(point.x, point.y, 0)
    let hit: BuildingRow | undefined
    for (let i = this.gridTiles.length - 1; i >= 0; i--) {
      const tile = this.gridTiles[i]!
      // 牌面记录格位是否有实例，镜头避让只会隐藏其父节点，楼脚仍可点。
      if (!tile.nameplate.active) continue
      const plate = tile.plate
      const row = panel.rows.find(candidate => candidate.gridX === plate.gridX && candidate.gridY === plate.gridY)
      if (row === undefined) continue
      const local = tile.node.getComponent(UITransform)!.convertToNodeSpaceAR(world)
      if (scenePointInFootprint(local.x, local.y, plate.width, plate.height)) {
        hit = row
        break
      }
      if (hit || !includeArt) continue
      if (tile.gate) {
        for (const { node, part } of tile.gate.towers) {
          if (!node.activeInHierarchy) continue
          const box = node.getComponent(UITransform)!
          const pixel = box.convertToNodeSpaceAR(world)
          const u = box.anchorX + pixel.x / box.width, v = 1 - box.anchorY - pixel.y / box.height
          if (u < 0 || u >= 1 || v < 0 || v >= 1) continue
          const crop = part.crop
          if (buildingArtContains(row.configId, (crop.x + u * crop.width) / 256, (crop.y + v * crop.height) / 256)) hit = row
        }
      } else if (tile.hasBuildingArt && tile.icon.activeInHierarchy) {
        const box = tile.icon.getComponent(UITransform)!
        const pixel = box.convertToNodeSpaceAR(world)
        const u = box.anchorX + pixel.x / box.width
        const v = 1 - box.anchorY - pixel.y / box.height
        if (buildingArtContains(row.configId, u, v)) hit = row
      }
    }
    if (!hit) return false
    this.selectBuilding(hit)
    return true
  }

  /** 只用这次回城后的快照。读取失败、目标已变或玩家已另选时不抢焦点。 */
  async locateOfflineBuilding(source: string, refresh: Promise<void>, current: () => boolean): Promise<void> {
    const before = this.resp
    if (this.selectedId !== null) {
      this.selectedId = null
      this.render()
    }
    await refresh
    const resp = this.resp
    if (!current() || !resp || resp === before || this.selectedId !== null || this.buildMode) return
    const id = offlineBuildingId(source, resp.buildings, resp.serverNow)
    const row = this.panel?.rows.find(building => building.id === id)
    if (row) this.selectBuilding(row)
  }

  private selectBuilding(row: BuildingRow): void {
    if (this.selectedId === row.id && !this.buildMode) return
    const previous = this.selectedId
    this.clearBuildPrompt()
    this.buildMode = false
    this.buildSelectionId = null
    this.selectedId = row.id
    const panel = this.panel
    if (previous === null && panel !== null) {
      // 首次展开按详情栏占位重排。进度计时由 update 用新时刻重建面板后推进。
      this.renderGrid(buildCityGrid(panel.rows, panel.gridSize ?? CITY_GRID_FALLBACK_SIZE))
    } else {
      // 快速切楼只重画新旧两格的底圈和描边，保留正在处理触摸的节点及监听器。
      for (const building of [panel?.rows.find(item => item.id === previous), row]) {
        if (!building) continue
        const tile = this.gridTiles.find(candidate => candidate.plate.gridX === building.gridX
          && candidate.plate.gridY === building.gridY)
        if (!tile) continue
        const wasVisible = tile.icon.active
        this.paintTile(tile, building)
        if (wasVisible !== tile.icon.active) this.paintBuildingShadows()
      }
    }
    this.renderSelection(row)
  }

  private positionBuildEntry(expanded: boolean): void {
    const build = this.selectionBar?.getChildByName('DetailBuildButton')
    if (!build || this.defaultGuideLayout().inlinePosition) return
    const researchX = -this.contentWidth / 2 + this.safeInsets.left + FRAME_BAND + 76
    const tech = this.card?.getChildByName('TechOpenButton')
    const title = this.selectedTitle?.node
    if (this.referenceStage && tech && title && this.selectionBar) {
      // 展开时让建造键留在详情栏上排，栏外的西侧楼脚仍可换选。矮屏的研究键也要入栏。
      const short = this.defaultCameraZoom() < 0.8
      const first = title.position.x + title.getComponent(UITransform)!.width + 8 + CORNER_KEY_WIDTH / 2
      if (short) {
        const barTop = this.selectionBar.position.y + ACTION_HEIGHT / 2
        const sideX = title.position.x + CORNER_KEY_WIDTH / 2
        tech.setPosition(new Vec3(expanded ? first : sideX, barTop + (expanded ? -21 : 17), 0))
      }
      if (expanded) {
        const x = short ? first + CORNER_KEY_WIDTH + 8 : first
        build.setPosition(new Vec3(x, ACTION_HEIGHT / 2 - 21, 0))
        return
      }
    }
    const x = expanded ? researchX + CORNER_KEY_WIDTH + 12 : researchX
    const y = expanded ? ACTION_HEIGHT / 2 + 17 : ACTION_HEIGHT / 2 - 25
    build.setPosition(new Vec3(x, y, 0))
  }

  /** 只在实例进出城门时改投影。原地块始终由该实例占用，取消首建后在原处重新选址。 */
  private syncGate(tile: GridTileRefs, isGate: boolean): boolean {
    if (isGate === !!tile.gate) return false
    const scale = this.sceneLayout.scale
    if (tile.gate) {
      tile.plate = tile.gate.plot
      for (const { node } of tile.gate.towers) {
        node.active = false
        node.destroy()
      }
      delete tile.gate
    } else {
      const plot = tile.plate
      tile.plate = projectGatePlate(plot, scale)
      const towers = GATE_TOWERS.map(part => {
        const node = new Node(part.name)
        node.layer = tile.node.layer
        node.active = false
        tile.node.addChild(node)
        node.addComponent(UITransform)
        node.setPosition(new Vec3(part.x * scale - tile.plate.x, part.y * scale - tile.plate.y, 0))
        return { node, part }
      })
      tile.gate = { plot, towers }
    }
    const { x, y, width, height } = tile.plate
    tile.node.setPosition(new Vec3(x, y, 0))
    tile.node.getComponent(UITransform)!.setContentSize(new Size(Math.max(46, width), Math.max(42, height)))
    tile.labelAnchor.setPosition(new Vec3(x, y, 0))
    return true
  }

  private renderGrid(grid: CityGrid): void {
    this.positionBuildEntry(this.selectionExpanded(this.selectedId !== null))
    this.restoreCameraCaptions()
    this.restoreSelectedNameplateBase()
    // 主堡在哪一格由服务端下发（gridX/gridY），所以默认对焦点要现读，不能写死坐标。
    let keepTile: GridTileRefs | undefined
    let projectionChanged = false
    this.gridTiles.forEach((tile) => {
      // 按格位取格子，不按数组下标：下标一旦和锚点表的顺序耦合，改投影就会改玩法
      const index = tile.plate.gridY * grid.size + tile.plate.gridX
      const row = grid.cells[index] ?? null
      if (this.syncGate(tile, this.referenceStage && row?.configId === 'wall' && !isUnbuiltPlot(row))) {
        projectionChanged = true
      }
      tile.node.off('touch-start')
      tile.labelAnchor.off('touch-start')
      this.paintTile(tile, row)
      if (row === null) {
        const panel = this.panel
        if (this.buildMode && panel !== null && panel.buildOptions.length > 0) {
          tile.node.on('touch-start', (event?: EventTouch) => {
            if (this.buildMode && !this.openMarkedPlot(event)) this.openBuildPicker(tile.plate.gridX, tile.plate.gridY)
          }, this)
        }
        return
      }
      if (row.configId === 'main_city') {
        keepTile = tile
      }
      // 避让后的铭牌可在基座之外，按本次绘制的实例选中，手势继续冒泡到舞台。
      tile.labelAnchor.on('touch-start', (event?: EventTouch) => {
        if (!this.openMarkedPlot(event)) this.selectBuilding(row)
      }, this)
      tile.node.on('touch-start', (event?: EventTouch) => {
        if (this.openMarkedPlot(event)) return
        if (event !== undefined) {
          this.selectBuildingAt(event.getUILocation())
          return
        }
        this.selectBuilding(row)
      }, this)
    })
    if (projectionChanged) {
      // 只调整 Grid-* 层，地面、影子和整层铭牌保持原来的前后关系。
      const first = this.gridTiles[0]!.node
      const start = first.parent?.children.indexOf(first) ?? 0
      this.gridTiles.sort((a, b) => compareScenePlates(a.plate, b.plate))
      this.gridTiles.forEach((tile, index) => tile.node.setSiblingIndex(start + index))
      this.nameplateLayoutKey = ''
    }
    this.paintBuildingShadows()
    // 默认主体与铭牌都要位于顶部文字和操作栏之间；只居中楼体会吞掉窄横屏的铭牌。
    // 玩家自己缩放过或拖动过就不再抢镜头 —— 否则每次数据刷新都把人拽回主堡。
    if (keepTile !== undefined) {
      const { x, y } = keepTile.plate
      const size = keepTile.icon.getComponent(UITransform)?.height ?? 0
      const framing = this.mainCityFraming(y, size, x)
      const zoom = this.defaultCameraZoom()
      const stageY = framing.stageY
      if (!this.viewAdjusted) this.setFocus(zoom === CITY_ZOOM_MIN ? 0 : x, -stageY / zoom)
      else if (this.stage && this.stage.position.y > scenePanLimit(this.contentHeight, this.terrainHeight, this.zoom)) {
        this.applyStageTransform()
      }
      // 先还原选中和镜头造成的临时位移，复用的是舞台局部坐标。
      this.restoreSelectedNameplateBase()
      this.restoreMainNameplateBase()
      if (this.cityGuideVisible && !this.viewAdjusted) this.positionResourceControls?.(true)
      const geometry = this.nameplateGeometry()
      const key = JSON.stringify([x, y, stageY, zoom, this.contentWidth, this.contentHeight,
        this.terrainWidth, this.terrainHeight, this.referenceStage, this.sceneLayout.scale,
        this.safeInsets, this.buildMode, geometry.expanded, geometry.hud, geometry.teaching,
        geometry.occupiedTiles.map(({ tile, width, icon, lumber, roofHeight }) =>
          [tile.plate.x, tile.plate.y, tile.plate.width, tile.plate.height, width,
            tile.icon.active, icon?.width, lumber, roofHeight])])
      if (key !== this.nameplateLayoutKey) {
        this.layoutNameplates(x, y, stageY, geometry)
        this.nameplateLayoutKey = key
      }
    } else {
      this.nameplateLayoutKey = ''
    }
    this.mainCityIcon = keepTile?.icon ?? null
    this.mainNameplate = keepTile?.labelAnchor ?? null
    this.refreshFeedbackLayout()
    this.layoutSelectedNameplate(this.panel?.rows.find(row => row.id === this.selectedId) ?? null)
  }

  /** 牌面本身就是触摸区。舞台坐标中检查矩形离邻楼中心最近的点，保护整块菱形。 */
  private blocksNeighborBase(tile: GridTileRefs, x: number, y: number, width: number, scale = NAMEPLATE_BASE_SCALE): boolean {
    const centerY = y + NAMEPLATE_Y * scale
    const halfWidth = width * scale / 2
    const halfHeight = NAMEPLATE_HEIGHT * scale / 2
    for (const other of this.gridTiles) {
      if (other === tile) continue
      const plate = other.plate
      const dx = Math.abs(x - plate.x) - halfWidth
      const dy = Math.abs(centerY - plate.y) - halfHeight
      if (!other.nameplate?.active) {
        // 选址时给金色十字留出半长 7 和描边 1，避免顶部铭牌截走空地的点击。
        if (this.buildMode && dx < 8 && dy < 8) return true
        continue
      }
      if (scenePointInFootprint(Math.max(0, dx), Math.max(0, dy), plate.width, plate.height)) return true
    }
    return false
  }

  /** 把当前选中铭牌放在玩家镜头下的活动HUD上方；无相交就保留原锚点。 */
  private layoutSelectedNameplate(row: BuildingRow | null): void {
    this.restoreCameraCaptions()
    this.restoreSelectedNameplateBase()
    this.restoreMainNameplateBase()
    // 短屏总览为抵消缩小使用 18/16 号字，放大后限制到原字号。热区、等级、进度和牌面同缩放。
    if (this.referenceStage && this.defaultCameraZoom() < 0.8) {
      const scale = this.viewAdjusted ? Math.min(NAMEPLATE_BASE_SCALE, 1 / this.zoom) : NAMEPLATE_BASE_SCALE
      for (const { labelAnchor } of this.gridTiles) {
        const target = labelAnchor === this.mainNameplate ? NAMEPLATE_BASE_SCALE : scale
        if (labelAnchor.scale.x !== target) labelAnchor.setScale(new Vec3(target, target, 1))
      }
    }
    // 主堡切换选中时继续使用同一套文字外框和位移步长，避免已避让的铭牌再次跳动。
    if (row?.configId !== 'main_city') this.layoutSelectedNameplateForRow(row)
    this.layoutMainNameplate()
    this.layoutCameraCaptions(row)
  }

  /** 拖动时始终从默认局部坐标投影，切换选中楼、刷秒和回城都不能带入上一帧的补偿。 */
  private restoreCameraCaptions(): void {
    for (const { anchor, position } of this.cameraCaptions) {
      if (position === null) anchor.active = true
      else anchor.setPosition(position)
    }
    this.cameraCaptions.length = 0
  }

  private blocksGate(x: number, y: number, width: number, zoom: number, scaleAtAnchor = NAMEPLATE_BASE_SCALE): boolean {
    const scale = this.sceneLayout.scale
    const gap = 2 / zoom
    return this.referenceStage && GATE_BOUNDS.some(wall =>
      Math.abs(x - wall.x * scale) < (wall.width * scale + width * scaleAtAnchor) / 2 + gap
      && Math.abs(y - wall.y * scale) < (wall.height * scale + NAMEPLATE_HEIGHT * scaleAtAnchor) / 2 + gap)
  }

  /** 顶栏文字两侧仍有整宽渐变，越过按钮上下各 4px 后才足够亮。 */
  private cameraCaptionTop(): number {
    return this.contentHeight / 2 - this.safeInsets.top - HEADER_CONTROL_HEIGHT - 8
  }

  /** 自动抬起镜头只收起受遮挡的楼牌，手动拖缩时再尝试沿楼体避让。 */
  private layoutCameraCaptions(selected: BuildingRow | null): void {
    const stage = this.stage
    if (!this.referenceStage || !stage || !this.card) return
    // 切换到后排建筑时舞台可能回到总览位置，展开的详情栏仍会遮住前排楼牌。
    if (!this.viewAdjusted && !selected) return
    const { hud, occupiedTiles, expanded } = this.nameplateGeometry(this.resourcesExpanded)
    for (const name of ['ZoomInButton', 'ZoomOutButton', 'Message', 'ResourceOverflow']) {
      const node = this.card.getChildByName(name)
      const box = node?.getComponent(UITransform)
      if (!node?.activeInHierarchy || !box || (name === 'Message' && !this.messageLabel?.string)
          || (name === 'ResourceOverflow' && !(this.resourcesExpanded && this.resourceOverflowLabel?.string))) continue
      const left = node.position.x - box.anchorX * box.width
      const bottom = node.position.y - box.anchorY * box.height
      hud.push({ left, bottom, right: left + box.width, top: bottom + box.height })
    }
    const bottom = -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + (expanded ? ACTION_HEIGHT : 0)
    const top = this.cameraCaptionTop()
    const left = -this.contentWidth / 2 + this.safeInsets.left
    const right = this.contentWidth / 2 - this.safeInsets.right
    const visibleArea = sceneAreaMeasure({ left, right, bottom, top }, hud)
    const zoom = this.zoom
    const gap = 2
    const fits = (box: HudBounds): boolean => box.left >= left && box.right <= right
      && box.bottom >= bottom + gap && box.top <= top - gap
      && !hud.some(other => box.left < other.right + gap && box.right > other.left - gap
        && box.bottom < other.top + gap && box.top > other.bottom - gap)
    const displaced = []
    for (const { tile, width, icon, roofHeight } of occupiedTiles) {
      const anchor = tile.labelAnchor
      const { x, y } = anchor.position
      const box = projectNameplateBounds(x, y, zoom, stage.position.x, stage.position.y, width, anchor.scale.x)
      const isSelected = tile.plate.gridX === selected?.gridX && tile.plate.gridY === selected.gridY
      // 主堡有独立的提示和教学避让。选中别的楼时，额外收起被顶栏截断的主堡牌。
      if (!this.viewAdjusted || anchor === this.mainNameplate) {
        if (selected && !isSelected && !fits(box)) {
          this.cameraCaptions.push({ anchor, position: null })
          anchor.active = false
        } else if (anchor === this.mainNameplate) {
          hud.push(box)
        }
        continue
      }
      // 楼体随手势退出场景后，详情仍指向选中楼。不能把它的铭牌抬到前一排屋顶上。
      const foot = tile.plate.y * zoom + stage.position.y
      const centerX = tile.plate.x * zoom + stage.position.x
      const halfIcon = icon && tile.icon.active ? icon.width / 2 : 0
      const halfWidth = halfIcon * zoom
      const height = roofHeight * zoom
      // 以实色屋顶到楼脚为立面。只剩不足四分之一时，楼牌已难以辨认归属。
      if (halfWidth > 0 && height > 0 && visibleArea({ left: centerX - halfWidth, right: centerX + halfWidth,
        bottom: foot, top: foot + height }) < 2 * halfWidth * height / 4) {
        this.cameraCaptions.push({ anchor, position: null })
        anchor.active = false
        continue
      }
      // 放大后文字不再跟随楼体变大。已在侧面的铭牌被详情栏抬起时，沿立面外缘排布。
      const side = Math.sign(x - tile.plate.x)
      const beside = anchor.scale.x < NAMEPLATE_BASE_SCALE && halfIcon > 0
        && Math.abs(x - tile.plate.x) >= halfIcon
      const sideX = beside ? tile.plate.x + side * (halfIcon + width * anchor.scale.x / 2 + gap / zoom) : x
      if (!beside && fits(box)) hud.push(box)
      else displaced.push({ tile, width, box, sideX, halfIcon, roof: foot + roofHeight * zoom, isSelected })
    }
    for (const { tile, width, box: original, sideX: x, halfIcon, roof, isSelected } of displaced) {
      const anchor = tile.labelAnchor
      const { y, z } = anchor.position
      const scale = anchor.scale.x
      const box = x === anchor.position.x ? original
        : projectNameplateBounds(x, y, zoom, stage.position.x, stage.position.y, width, scale)
      // 沿当前楼脚的垂线试相邻空隙。最多移动两行，避免把屏外建筑的牌拉回别栋楼上。
      const shifts = [0, bottom + gap - box.bottom, top - gap - box.top]
      const sideways: number[] = []
      for (const obstacle of hud) {
        if (box.left >= obstacle.right + gap || box.right <= obstacle.left - gap) continue
        shifts.push(obstacle.top + gap - box.bottom, obstacle.bottom - gap - box.top)
        // 高牌遇到资源栏时，沿屋顶向最近的空边横移，牌心仍须落在本楼宽度内。
        if (box.bottom >= roof && box.top > obstacle.bottom - gap && box.bottom < obstacle.top + gap) {
          sideways.push(obstacle.left - gap - box.right, obstacle.right + gap - box.left)
        }
      }
      const place = (dx: number, dy: number): boolean => {
        const nextX = x + dx / zoom
        const nextY = y + dy / zoom
        const target = { left: box.left + dx, right: box.right + dx, bottom: box.bottom + dy, top: box.top + dy }
        if (!fits(target)) return false
        const center = nextY + NAMEPLATE_Y * scale
        if (this.blocksNeighborBase(tile, nextX, nextY, width, scale) || this.blocksGate(nextX, center, width, zoom, scale)
            || coversReferenceRoad(nextX, center, width * scale,
              NAMEPLATE_HEIGHT * scale, this.sceneLayout.scale)) return false
        this.cameraCaptions.push({ anchor, position: new Vec3(anchor.position.x, y, z) })
        anchor.setPosition(new Vec3(nextX, nextY, z))
        hud.push(target)
        return true
      }
      const nearest = (a: number, b: number) => Math.abs(a) - Math.abs(b)
      const placed = shifts.sort(nearest).some(dy => Math.abs(dy) <= 2 * NAMEPLATE_HEIGHT * scale * zoom && place(0, dy))
        || sideways.sort(nearest).some(dx => Math.abs(x + dx / zoom - tile.plate.x) <= halfIcon && place(dx, 0))
      if (!placed && isSelected && original.top <= top) {
        hud.push(original)
        continue
      }
      if (!placed) {
        // nameplate.active 记录格位是否有实例。整组隐藏时热区跟随父节点，基座照常可点。
        this.cameraCaptions.push({ anchor, position: null })
        anchor.active = false
      }
    }
  }

  private layoutSelectedNameplateForRow(row: BuildingRow | null): void {
    if (row === null || this.selectionBar?.activeInHierarchy !== true) return
    const tile = this.gridTiles.find(candidate => candidate.plate.gridX === row.gridX
      && candidate.plate.gridY === row.gridY && candidate.nameplate?.activeInHierarchy === true)
    const card = this.card
    const cardTransform = card?.getComponent(UITransform)
    const anchorTransform = tile?.labelAnchor.getComponent(UITransform)
    const parentTransform = tile?.labelAnchor.parent?.getComponent(UITransform)
    const bar = this.selectionBar
    if (tile === undefined || card === null || cardTransform === null || cardTransform === undefined
        || anchorTransform === null || anchorTransform === undefined
        || parentTransform === null || parentTransform === undefined || bar === null) return

    const bounds = (node: Node): HudBounds | null => {
      if (!node.activeInHierarchy) return null
      const transform = node.getComponent(UITransform)
      if (transform === null || transform.width <= 0 || transform.height <= 0) return null
      const left = -transform.anchorX * transform.width, right = (1 - transform.anchorX) * transform.width
      const bottom = -transform.anchorY * transform.height, top = (1 - transform.anchorY) * transform.height
      const corners = [new Vec3(left, bottom, 0), new Vec3(left, top, 0),
        new Vec3(right, bottom, 0), new Vec3(right, top, 0)]
        .map(point => cardTransform.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(point)))
      const xs = corners.map(point => point.x), ys = corners.map(point => point.y)
      return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) }
    }
    const caption = bounds(tile.nameplate)
    const barBounds = bounds(bar)
    if (caption === null || barBounds === null) return

    // The existing nameplate pass owns the base position. Only current-camera overlaps can
    // request a temporary offset; a clear selection remains pixel-for-pixel stable.
    const hudNames = new Set(['Header', 'Queue', 'ResourceToggleButton', 'ReturnMainCityButton',
      'ResourcePlate', 'ResourcePlateRight', 'CollectAllButton', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton',
      'Message', 'ResourceOverflow'])
    const obstacles = [
      { bounds: barBounds, clearance: 12 },
      ...[...card.children, ...bar.children].filter(node => (hudNames.has(node.name) || node.name === 'DetailBuildButton')
        && (node.name !== 'Message' || (this.messageLabel?.string.length ?? 0) > 0)
        && (node.name !== 'ResourceOverflow' || (this.resourcesExpanded
          && (this.resourceOverflowLabel?.string.length ?? 0) > 0))).flatMap(node => {
        const box = bounds(node)
        return box === null ? [] : [{ bounds: box, clearance: 8 }]
      }),
      ...this.gridTiles.filter(other => other !== tile && other.nameplate !== undefined).flatMap(other => {
        const box = bounds(other.nameplate)
        return box === null ? [] : [{ bounds: box, clearance: 4 }]
      }),
    ]
    const blockers = obstacles.filter(blocker => caption.left < blocker.bounds.right + blocker.clearance
      && caption.right > blocker.bounds.left - blocker.clearance
      && caption.bottom < blocker.bounds.top + blocker.clearance
      && caption.top > blocker.bounds.bottom - blocker.clearance)
    const requiredShift = Math.max(0, ...blockers.map(blocker =>
      blocker.bounds.top + blocker.clearance - caption.bottom))
    if (requiredShift <= 0) return

    const base = tile.labelAnchor.position
    this.selectedNameplateBase = { anchor: tile.labelAnchor, position: new Vec3(base.x, base.y, base.z) }
    const originWorld = anchorTransform.convertToWorldSpaceAR(new Vec3(0, 0, 0))
    const originCard = cardTransform.convertToNodeSpaceAR(originWorld)
    const minY = -this.contentHeight / 2 + this.safeInsets.bottom + 4
    // 上移到资源板上方仍会被顶栏盖住时，保留原始锚点给手动镜头沿屋顶避让。
    const maxY = this.referenceStage && this.viewAdjusted
      ? this.cameraCaptionTop() - 2 : this.contentHeight / 2 - this.safeInsets.top - 4
    const intersects = (a: HudBounds, b: HudBounds, gap: number): boolean =>
      a.left < b.right + gap && a.right > b.left - gap
      && a.bottom < b.top + gap && a.top > b.bottom - gap

    // Search upward from the smallest sufficient movement. Keep the selected building near
    // its projected anchor and preserve a 12 UI-pixel clearance above the active detail bar.
    for (let shift = requiredShift; shift <= requiredShift + 120; shift += 4) {
      const targetWorld = cardTransform.convertToWorldSpaceAR(new Vec3(originCard.x, originCard.y + shift, 0))
      const targetParent = parentTransform.convertToNodeSpaceAR(targetWorld)
      if (this.blocksNeighborBase(tile, targetParent.x, targetParent.y, anchorTransform.width, tile.labelAnchor.scale.x)) continue
      tile.labelAnchor.setPosition(new Vec3(targetParent.x, targetParent.y, base.z))
      const placed = bounds(tile.nameplate)
      if (placed === null || placed.bottom < minY || placed.top > maxY) continue
      if (obstacles.some(blocker => intersects(placed, blocker.bounds, blocker.clearance))) continue
      return
    }
    this.restoreSelectedNameplateBase()
  }

  /** 主堡铭牌始终按实时镜头和文字外框避让。 */
  private layoutMainNameplate(): void {
    const anchor = this.mainNameplate
    const tile = this.gridTiles.find(candidate => candidate.labelAnchor === anchor
      && candidate.nameplate?.activeInHierarchy === true)
    const card = this.card
    const cardTransform = card?.getComponent(UITransform)
    const anchorTransform = anchor?.getComponent(UITransform)
    const parentTransform = anchor?.parent?.getComponent(UITransform)
    if (anchor == null || tile === undefined || card === null || cardTransform == null
        || cardTransform === undefined || anchorTransform == null || anchorTransform === undefined
        || parentTransform == null || parentTransform === undefined) return

    type Box = { left: number; right: number; bottom: number; top: number }
    const bounds = (node: Node): Box | null => {
      if (!node.activeInHierarchy) return null
      const transform = node.getComponent(UITransform)
      if (transform === null || transform.width <= 0 || transform.height <= 0) return null
      const left = -transform.anchorX * transform.width, right = (1 - transform.anchorX) * transform.width
      const bottom = -transform.anchorY * transform.height, top = (1 - transform.anchorY) * transform.height
      const corners = [new Vec3(left, bottom, 0), new Vec3(left, top, 0),
        new Vec3(right, bottom, 0), new Vec3(right, top, 0)]
        .map(point => cardTransform.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(point)))
      const xs = corners.map(point => point.x), ys = corners.map(point => point.y)
      return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) }
    }
    const union = (nodes: readonly Node[]): Box | null => {
      const parts = nodes.map(node => bounds(node)).filter((box): box is Box => box !== null)
      if (parts.length === 0) return null
      return { left: Math.min(...parts.map(box => box.left)), right: Math.max(...parts.map(box => box.right)),
        bottom: Math.min(...parts.map(box => box.bottom)), top: Math.max(...parts.map(box => box.top)) }
    }
    const captionNodes = [tile.nameplate, tile.nameLabel.node, tile.levelLabel.node]
    const caption = union(captionNodes)
    if (caption === null) return
    const intersects = (a: Box, b: Box, gap: number): boolean =>
      a.left < b.right + gap && a.right > b.left - gap
      && a.bottom < b.top + gap && a.top > b.bottom - gap
    const hudNames = new Set(['Header', 'Queue', 'ResourceToggleButton', 'ReturnMainCityButton',
      'ResourcePlate', 'ResourcePlateRight', 'CollectAllButton', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton',
      'SelectionBar', 'Message', 'ResourceOverflow'])
    const obstacles = [
      ...Array.from(card.children).filter(node => hudNames.has(node.name)
        && (node.name !== 'Message' || (this.messageLabel?.string.length ?? 0) > 0)
        && (node.name !== 'ResourceOverflow' || (this.resourcesExpanded
          && (this.resourceOverflowLabel?.string.length ?? 0) > 0))).flatMap(node => {
        const box = bounds(node)
        return box === null ? [] : [{ bounds: box, clearance: node === this.selectionBar ? 12 : 8 }]
      }),
      ...this.gridTiles.filter(other => other !== tile && other.nameplate !== undefined).flatMap(other => {
        const box = union([other.nameplate, other.nameLabel.node, other.levelLabel.node])
        return box === null ? [] : [{ bounds: box, clearance: 4 }]
      }),
    ]
    const initialBlockers = obstacles.filter(blocker => intersects(caption, blocker.bounds, blocker.clearance))
    if (initialBlockers.length === 0) return

    // Cocos 会原地更新 Node.position，先保存试位前的坐标。
    const base = new Vec3(anchor.position.x, anchor.position.y, anchor.position.z)
    this.mainNameplateBase = { anchor, position: base }
    const originWorld = anchorTransform.convertToWorldSpaceAR(new Vec3(0, 0, 0))
    const originCard = cardTransform.convertToNodeSpaceAR(originWorld)
    const minY = -this.contentHeight / 2 + this.safeInsets.bottom + 4
    const maxY = this.contentHeight / 2 - this.safeInsets.top - 4
    const upward = Math.max(0, ...initialBlockers.map(blocker =>
      blocker.bounds.top + blocker.clearance - caption.bottom))
    const downward = Math.max(0, ...initialBlockers.map(blocker =>
      caption.top - blocker.bounds.bottom + blocker.clearance))
    const directions = [{ sign: -1, distance: downward }, { sign: 1, distance: upward }]
      .sort((a, b) => a.distance - b.distance)

    // HUD boxes may be above (resources) or below (actions) the caption. Try the nearest
    // clear side first, then cross additional blockers using live transformed corners.
    for (const direction of directions) {
      let shift = Math.ceil(direction.distance / 4) * 4
      while (shift <= this.contentHeight) {
        const targetWorld = cardTransform.convertToWorldSpaceAR(
          new Vec3(originCard.x, originCard.y + direction.sign * shift, 0))
        const targetParent = parentTransform.convertToNodeSpaceAR(targetWorld)
        if (this.blocksNeighborBase(tile, targetParent.x, targetParent.y, anchorTransform.width)) {
          shift += 4
          continue
        }
        anchor.setPosition(new Vec3(targetParent.x, targetParent.y, base.z))
        const placed = union(captionNodes)
        if (placed === null || placed.bottom < minY || placed.top > maxY) break
        const blockers = obstacles.filter(blocker => intersects(placed, blocker.bounds, blocker.clearance))
        if (blockers.length === 0) return
        const nextDistance = Math.max(shift, ...blockers.map(blocker => direction.sign > 0
          ? blocker.bounds.top + blocker.clearance - caption.bottom
          : caption.top - blocker.bounds.bottom + blocker.clearance))
        const nextShift = Math.ceil(nextDistance / 4) * 4
        if (nextShift <= shift) break
        shift = nextShift
      }
      anchor.setPosition(base)
    }

    // 矮屏放大后，资源板下方可能紧接研究入口。只在纵向无解时横移，仍让牌面跨过主堡中线。
    const moveRight = Math.max(...initialBlockers.map(({ bounds, clearance }) => bounds.right + clearance - caption.left))
    const moveLeft = Math.min(...initialBlockers.map(({ bounds, clearance }) => bounds.left - clearance - caption.right))
    for (const dx of [moveRight, moveLeft].sort((a, b) => Math.abs(a) - Math.abs(b))) {
      if (Math.abs(dx) >= (caption.right - caption.left) / 2) continue
      const placed = { ...caption, left: caption.left + dx, right: caption.right + dx }
      if (placed.left < -this.contentWidth / 2 + this.safeInsets.left + 4
          || placed.right > this.contentWidth / 2 - this.safeInsets.right - 4
          || placed.bottom < minY || placed.top > maxY) continue
      if (obstacles.some(other => intersects(placed, other.bounds, other.clearance))) continue
      const point = cardTransform.convertToWorldSpaceAR(new Vec3(originCard.x + dx, originCard.y, 0))
      const target = parentTransform.convertToNodeSpaceAR(point)
      if (this.blocksNeighborBase(tile, target.x, target.y, anchorTransform.width)) continue
      anchor.setPosition(new Vec3(target.x, target.y, base.z))
      return
    }
    this.restoreMainNameplateBase()
  }

  private restoreSelectedNameplateBase(): void {
    const saved = this.selectedNameplateBase
    this.selectedNameplateBase = null
    if (saved !== null && saved.anchor.parent !== null) saved.anchor.setPosition(saved.position)
  }

  private restoreMainNameplateBase(): void {
    const saved = this.mainNameplateBase
    this.mainNameplateBase = null
    if (saved !== null && saved.anchor.parent !== null) saved.anchor.setPosition(saved.position)
  }

  // 默认排位预留资源板，手动镜头按玩家当前的展开状态释放空间。
  private nameplateGeometry(reserveResources = true) {
    const hud: HudBounds[] = []
    let teaching: HudBounds | null = null
    const expanded = this.selectionExpanded(this.selectedId !== null)
    const nodes = ['Header', 'Queue', 'ResourceToggleButton', 'ReturnMainCityButton',
      'CollectAllButton', 'TechOpenButton', 'SelectionBar']
    if (reserveResources) nodes.push('ResourcePlate', 'ResourcePlateRight')
    for (const name of nodes) {
      const node = this.card?.getChildByName(name)
      const box = node?.getComponent(UITransform)
      if (node == null || box == null || (node === this.selectionBar && !expanded)) continue
      const bounds = { left: node.position.x - box.anchorX * box.width,
        right: node.position.x + (1 - box.anchorX) * box.width,
        bottom: node.position.y - box.anchorY * box.height,
        top: node.position.y + (1 - box.anchorY) * box.height }
      hud.push(bounds)
      if (node.name === 'CollectAllButton') teaching = bounds
    }
    // This button is a child of the selection bar, not a sibling in card coordinates.
    const buildButtonBounds = this.panel?.buildOptions.length ? this.buildButtonBoundsInCard() : null
    if (buildButtonBounds !== null) hud.push(buildButtonBounds)
    const occupiedTiles = this.gridTiles.filter(tile => tile.nameplate?.active).map(tile => {
      const building = this.resp?.buildings.find(row => row.gridX === tile.plate.gridX
        && row.gridY === tile.plate.gridY)
      const icon = tile.icon.getComponent(UITransform)
      // 对齐母版的首行实色像素，楼体避让和高牌定位共用实际屋顶。
      const lumber = building?.configId === 'lumber_camp'
      const roofRatio = 1 - (building ? BUILDING_ROOF_INSET[building.configId] ?? 0.2 : 0.2)
      const roofHeight = icon ? icon.height * (roofRatio - icon.anchorY) : 0
      const width = tile.nameplate.getComponent(UITransform)!.width
      return { tile, icon, width, lumber, roofHeight }
    })
    return { hud, teaching, expanded, occupiedTiles }
  }

  /** 用默认镜头的局部坐标稳定避让，拖缩和秒级刷新不会把铭牌钉回屏幕。 */
  private layoutNameplates(mainX: number, mainY: number, stageY: number, geometry = this.nameplateGeometry()): void {
    const { hud, teaching, expanded, occupiedTiles } = geometry
    const zoom = this.defaultCameraZoom()
    type Box = { left: number; right: number; bottom: number; top: number }
    const intersects = (a: Box, b: Box): boolean => a.left < b.right + 4 && a.right > b.left - 4
      && a.bottom < b.top + 4 && a.top > b.bottom - 4
    // Resource teaching owns the full continuous-zoom sweep below; keep the
    // default-placement checks for the other HUD boxes only.
    const fixedHud = hud.filter(obstacle => obstacle !== teaching)
    const navTop = -this.contentHeight / 2 + this.safeInsets.bottom + 60
    const viewport = { left: -this.contentWidth / 2 + 4, right: this.contentWidth / 2 - 4,
      bottom: -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + (expanded ? ACTION_HEIGHT : 0) + 4,
      top: this.contentHeight / 2 - this.safeInsets.top }
    const visibleArea = sceneAreaMeasure(viewport, hud)
    const viewportArea = (box: Box): number =>
      Math.max(0, Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left))
      * Math.max(0, Math.min(box.top, viewport.top) - Math.max(box.bottom, viewport.bottom))
    // 放大时从初始镜头实际能到达的焦点起算，尤其是铺不满屏幕的总览。
    const terrainHeight = this.referenceStage ? this.terrainHeight : this.contentHeight
    const focusX = Math.min(scenePanLimit(this.contentWidth, this.terrainWidth, zoom) / zoom, Math.abs(mainX)) * Math.sign(mainX)
    const projectCamera = (scale: number) => {
      const maxX = scenePanLimit(this.contentWidth, this.terrainWidth, scale)
      const maxY = scenePanLimit(this.contentHeight, terrainHeight, scale)
      if (scale === CITY_ZOOM_MIN) return { scale, dx: 0, dy: maxY }
      return { scale, dx: Math.max(-maxX, Math.min(maxX, -focusX * scale)),
        dy: Math.max(-maxY, Math.min(maxY, stageY * scale / zoom)) }
    }
    const camera = projectCamera(zoom)
    // 包含27高字盒、左侧暂停点和框下进度条，所有状态与文字使用同一个锚点。
    // 焦点夹取只在两个阈值切换，阈值之间的舞台投影随倍率线性变化。
    // 求四条相交不等式的共同区间，覆盖双指缩放的连续值且保留稳定本地锚点。
    const teachingScales = new Set([CITY_ZOOM_MIN, 1, zoom, CITY_ZOOM_DEFAULT, CITY_ZOOM_MAX])
    for (const [extent, terrain, focus] of [[this.contentWidth, this.terrainWidth, focusX],
      [this.contentHeight, terrainHeight, stageY / zoom]] as const) {
      const size = Math.max(extent, terrain)
      for (const threshold of [extent / size, extent / (size - 2 * Math.abs(focus))]) {
        if (threshold > CITY_ZOOM_MIN && threshold < CITY_ZOOM_MAX) teachingScales.add(threshold)
      }
    }
    // Creator 3.8.7 发布构建会将 Set 展开编译成 [].concat(set)，只留下一个无效倍率。
    const teachingViews = Array.from(teachingScales).sort((a, b) => a - b).map(projectCamera)
    const projectAtView = (x: number, y: number, view: typeof teachingViews[number], width: number): Box =>
      projectNameplateBounds(x, y, view.scale, view.dx, view.dy, width)
    const enlarged = projectCamera(CITY_ZOOM_DEFAULT)
    const clearAcrossZooms = (x: number, y: number, obstacle: Box, width: number): boolean => {
      const projected = teachingViews.map(view => projectAtView(x, y, view, width))
      return projected.slice(1).every((last, index) => {
        const first = projected[index]!
        const distances = [
          [first.right - obstacle.left + 4, last.right - obstacle.left + 4],
          [obstacle.right - first.left + 4, obstacle.right - last.left + 4],
          [first.top - obstacle.bottom + 4, last.top - obstacle.bottom + 4],
          [obstacle.top - first.bottom + 4, obstacle.top - last.bottom + 4],
        ] as const
        let from = 0, to = 1
        for (const [begin, end] of distances) {
          if (begin <= 0 && end <= 0) return true
          if (begin <= 0) from = Math.max(from, begin / (begin - end))
          else if (end <= 0) to = Math.min(to, begin / (begin - end))
        }
        return from >= to
      })
    }
    const offsets: Array<{ x: number; y: number }> = []
    for (let y = -96; y <= 96; y += 8) {
      for (let x = -96; x <= 96; x += 8) offsets.push({ x, y })
    }
    // 最小倍率下为楼脚取整预留半像素。舞台坐标保留小数，避免额外下移后挤进道路或详情栏。
    const footGap = -(NAMEPLATE_Y + NAMEPLATE_HEIGHT / 2) * NAMEPLATE_BASE_SCALE
    const footLift = footGap - 0.5 / CITY_ZOOM_MIN
    for (let x = -30; x <= 30; x += 2) offsets.push({ x, y: footLift })
    offsets.sort((a, b) => a.x * a.x + a.y * a.y - b.x * b.x - b.y * b.y
      || Math.abs(a.x) - Math.abs(b.x) || b.y - a.y || a.x - b.x)
    const isMain = (tile: GridTileRefs): boolean => Math.abs(tile.plate.x - mainX) < 1e-7
      && Math.abs(tile.plate.y - mainY) < 1e-7
    // 方形母版外围是透明留白。用楼体中部保护屋顶与立面，允许牌沿贴近脚印。
    const facades = occupiedTiles.flatMap(({ tile, icon, roofHeight }) => {
      if (!tile.icon.active || !icon) return []
      const halfWidth = icon.width * camera.scale * 0.3
      const centerX = tile.plate.x * camera.scale + camera.dx
      const foot = tile.plate.y * camera.scale + camera.dy
      return [{ left: centerX - halfWidth, right: centerX + halfWidth,
        bottom: foot, top: foot + roofHeight * camera.scale }]
    })
    const sceneScale = this.sceneLayout.scale
    const plaqueHeight = NAMEPLATE_HEIGHT * NAMEPLATE_BASE_SCALE
    const footLimit = -14

    const westTower = GATE_TOWERS[0]!
    const towerRight = (westTower.x + westTower.width / 2) * sceneScale
    const towerTop = (westTower.y + westTower.height / 2) * sceneScale
    const tiles = occupiedTiles.map(({ tile, icon, width, lumber, roofHeight }) => {
      const bounds = (x: number, y: number): Box => projectAtView(x, y, camera, width)
      const teachingClear = (x: number, y: number): boolean => teaching === null
        || clearAcrossZooms(x, y, teaching, width)
      // 墙与铭牌同属舞台，按可见牌面保留两屏幕像素，排除 HUD 触摸余量。
      const plaqueWidth = width * NAMEPLATE_BASE_SCALE
      const roofY = tile.plate.y + roofHeight + 4 + (NAMEPLATE_HEIGHT / 2 - NAMEPLATE_Y) * NAMEPLATE_BASE_SCALE
      // 楼脚与屋顶共用道路、邻楼和控件检查。先固定可见面积的比较基准。
      const labelBaseY = tile.plate.y
      const roofOffset = roofY - labelBaseY
      const teachingRisk = !teachingClear(tile.plate.x, labelBaseY)
      const roofSlots = []
      for (let x = -24; x <= 24; x += 4) {
        for (let gap = 0; gap <= 16; gap += 4) roofSlots.push({ x, y: roofOffset + gap })
      }
      // 门前的楼脚紧挨西塔。两块牌各自沿右缘排，给左侧的暂停点留足空间。
      const sideInset = (width / 2 + 8) * NAMEPLATE_BASE_SCALE
      let beside: { x: number; y: number } | undefined
      if (tile.gate) {
        beside = {
          x: towerRight + sideInset + 0.25 / zoom - tile.plate.x,
          y: towerTop + 2.65 / zoom - NAMEPLATE_Y * NAMEPLATE_BASE_SCALE - labelBaseY,
        }
        const west = GATE_FLANKS[0]!
        roofSlots.push({
          x: towerRight + 2 - tile.plate.x,
          y: (west.y + GATE_HEIGHT / 2) * sceneScale + 2.25 / zoom - labelBaseY
            + (NAMEPLATE_HEIGHT / 2 - NAMEPLATE_Y) * NAMEPLATE_BASE_SCALE,
        })
      } else if (this.referenceStage && tile.icon.active && icon
          && Math.abs(tile.plate.x - towerRight) < icon.width / 2
          && labelBaseY > towerTop && labelBaseY - towerTop < GATE_HEIGHT * sceneScale) {
        beside = {
          x: icon.width / 2 + sideInset,
          y: (NAMEPLATE_HEIGHT / 2 - NAMEPLATE_Y) * NAMEPLATE_BASE_SCALE + 2.25 / zoom,
        }
      }
      if (beside) roofSlots.push(beside)
      // 常规步长 8 会跳过楼脚下最后一行可用净空，教学入口横穿时也尝试该边界。
      if (teachingRisk) roofSlots.push({ x: 0, y: footLimit })
      const baseX = tile.plate.x - (isMain(tile) && this.referenceStage ? 30 : 0)
      const enlargedArea = visibleArea(projectAtView(baseX, labelBaseY, enlarged, width))
      const original = bounds(baseX, labelBaseY)
      const originalArea = visibleArea(original)
      const originalViewportArea = viewportArea(original)
      const inView = originalViewportArea > 0
      const candidates = (isMain(tile) ? [{ x: 0, y: 0 }] : offsets.concat(roofSlots)).flatMap(offset => {
        const x = baseX + offset.x, y = labelBaseY + offset.y
        const box = bounds(x, y)
        const area = viewportArea(box)
        if (inView && (area <= 0 || area + 1e-7 < originalArea)) return []
        if (area > 0 && fixedHud.some(obstacle => intersects(box, obstacle))) return []
        const plaqueY = y + NAMEPLATE_Y * NAMEPLATE_BASE_SCALE
        if (this.blocksGate(x, plaqueY, width, camera.scale) || this.blocksNeighborBase(tile, x, y, width)
            || !teachingClear(x, y)) return []
        // 先让铭牌与本楼相邻、避开楼体；同一位置范围内再比较放大后的可见性。
        const plateTop = (y + (NAMEPLATE_Y + NAMEPLATE_HEIGHT / 2) * NAMEPLATE_BASE_SCALE) * camera.scale + camera.dy
        const coversBuilding = facades.some(facade => box.left < facade.right && box.right > facade.left
          && box.bottom < facade.top && plateTop > facade.bottom)
        const distance = offset.x * offset.x + offset.y * offset.y
        const enlargedBox = projectAtView(x, y, enlarged, width)
        const clear = visibleArea(enlargedBox) + 1e-7 >= enlargedArea
          && (viewportArea(enlargedBox) <= 1e-7 || !fixedHud.some(obstacle => intersects(enlargedBox, obstacle)))
        // 原位即使被 HUD 挡住，也优先保留完整铭牌，避免挪到视口边缘只露出半行字。
        // 南场原位有时完全处于操作栏预留带内，此时仍要让牌面离开可见的导航顶沿。
        const clipped = area + 1e-7 < originalViewportArea || (!expanded && box.bottom < navTop)
        const obstructsRoad = this.referenceStage && coversReferenceRoad(x, plaqueY, plaqueWidth, plaqueHeight, sceneScale)
        const centered = Math.abs(offset.x) < width * NAMEPLATE_BASE_SCALE / 3
        const byFoot = offset.y >= footLimit && offset.y <= footLift
        const byRoof = offset.y >= roofOffset - 1e-7 && offset.y <= roofOffset + 16
        // 伐木场优先紧贴屋顶，跨过山路才能上移时，先在楼脚找净空。
        const closeRoof = centered && tile.icon.active && byRoof
        const aboveLumber = closeRoof && lumber && offset.y <= roofOffset + 2
        const belowFoot = centered && byFoot
        // 教学按钮的连续缩放轨迹可能封住楼脚。此时只取与立面同高的侧位，右侧还要让出暂停点。
        const sideGap = Math.abs(offset.x) - (icon?.width ?? 0) / 2 - (offset.x > 0 ? sideInset : plaqueWidth / 2)
        const alongside = teachingRisk && tile.icon.active && sideGap * zoom >= 2 && sideGap <= plaqueHeight
          && plaqueY >= labelBaseY && plaqueY <= labelBaseY + roofHeight
        const near = !clipped && !obstructsRoad && !coversBuilding
          && (offset === beside || belowFoot || closeRoof || alongside)
        return [{ x, y, box, clear, clipped, coversBuilding, obstructsRoad, beside: offset === beside,
          aboveLumber, belowFoot, closeRoof, near, distance }]
      }).sort((a, b) => Number(a.clipped) - Number(b.clipped)
        || Number(a.obstructsRoad) - Number(b.obstructsRoad)
        || Number(a.coversBuilding) - Number(b.coversBuilding)
        || Number(b.beside) - Number(a.beside)
        || Number(b.aboveLumber) - Number(a.aboveLumber)
        || Number(b.belowFoot) - Number(a.belowFoot)
        || Number(b.closeRoof) - Number(a.closeRoof)
        || Number(b.near) - Number(a.near)
        || Number(b.clear) - Number(a.clear)
        || a.distance - b.distance || Math.abs(a.y - labelBaseY) - Math.abs(b.y - labelBaseY))
      const horizontallyVisible = original.left >= viewport.left && original.right <= viewport.right
      return { tile, baseX, original, candidates, priority: inView && horizontallyVisible, teachingRisk }
    })
    while (tiles.length) {
      // 每次放置后，资源板和邻楼之间的可用位置都会改变。先安排选择最少的铭牌。
      tiles.sort((a, b) => Number(isMain(b.tile)) - Number(isMain(a.tile))
        || Number(b.teachingRisk) - Number(a.teachingRisk)
        || Number(b.priority) - Number(a.priority)
        || a.candidates.length - b.candidates.length
        || a.tile.plate.x - b.tile.plate.x || b.tile.plate.y - a.tile.plate.y)
      const { tile, baseX, original, candidates } = tiles.shift()!
      // 先给仍有近位的邻楼至少留一处近位，避免先排的楼占走邻楼最后一个贴脚位置。
      // 密集布局无法兼顾时，仍按原有顺序给每栋楼保留可显示的位置。
      const leavesRoom = (box: Box, reserveNear: boolean): boolean => tiles.every(next => {
        const requireNear = reserveNear && next.candidates[0]?.near
        return next.candidates.length === 0 || next.candidates.some(other =>
          (!requireNear || other.near) && !intersects(box, other.box))
      })
      const chosen = candidates.find(candidate => candidate.near && leavesRoom(candidate.box, true))
        ?? candidates.find(candidate => leavesRoom(candidate.box, false)) ?? candidates[0]
      tile.labelAnchor.setPosition(new Vec3(chosen?.x ?? baseX, chosen?.y ?? tile.plate.y, 0))
      const occupied = chosen?.box ?? original
      for (const next of tiles) {
        next.candidates = next.candidates.filter(candidate => !intersects(candidate.box, occupied))
      }
    }
  }

  /** 默认倍数决定实体尺寸；玩家缩放时只变舞台，不重新缩小楼体或铭牌。 */
  private defaultGuideLayout(): ReturnType<typeof guideBubbleLayout> {
    // PanelNav的内容洞从52高导航条加8px间隔起，必须与真实Guide取同一底边。
    const bottom = -this.contentHeight / 2 + this.safeInsets.bottom + 60
    return guideBubbleLayout({ x: -this.contentWidth / 2 + this.safeInsets.left, y: bottom,
      width: this.contentWidth - this.safeInsets.left - this.safeInsets.right,
      height: this.contentHeight / 2 - this.safeInsets.top - bottom },
    this.contentWidth, this.contentHeight, 'city', { width: 420, height: 150, margin: 24, buttonWidth: 150 })
  }

  private mainCityFraming(footY: number, preferredSize: number, footX = 0): { size: number, stageY: number } {
    const bar = this.selectionBar
    const barBox = bar?.getComponent(UITransform)
    const bottom = bar !== null && barBox != null
      ? bar.position.y + (1 - barBox.anchorY) * barBox.height
      : -this.contentHeight / 2 + this.safeInsets.bottom + NAV_BAR_HEIGHT + ACTION_HEIGHT
    const zoom = this.defaultCameraZoom()
    const maxFocusX = scenePanLimit(this.contentWidth, this.terrainWidth, zoom) / zoom
    const centerX = footX * zoom - Math.max(-maxFocusX, Math.min(maxFocusX, footX)) * zoom
    let top = this.contentHeight / 2 - this.safeInsets.top
    // 顶栏只在横向相交时压低主堡。若塔尖可从按钮右侧露出，保留该处的完整高度。
    const controls = this.card?.getChildByName('ReturnMainCityButton')
    const controlBox = controls?.getComponent(UITransform)
    if (controls != null && controlBox != null) {
      const right = controls.position.x + (1 - controlBox.anchorX) * controlBox.width
      const clearWidth = 2 * (centerX - right - LANDMARK_HUD_GAP)
      const below = controls.position.y - controlBox.anchorY * controlBox.height
      if (clearWidth >= Math.min(preferredSize * zoom, top - footY * zoom)) {
        preferredSize = Math.min(preferredSize, clearWidth / zoom)
      } else {
        top = Math.min(top, below)
      }
    }
    // 默认总览同时取景东墙最低角和主堡。安全区过窄时优先保留可辨认的主堡。
    const limit = scenePanLimit(this.contentHeight, this.terrainHeight, zoom)
    const gateY = -GATE_BOTTOM * this.sceneLayout.scale * zoom
    const gateMargin = Math.min(NAV_BAR_HEIGHT, 60 + Math.max(0, (this.contentHeight - 480) * 16 / 60))
    const gateShift = Math.ceil(gateY - this.contentHeight / 2 + this.safeInsets.bottom + gateMargin + CITY_GATE_HUD_CLEARANCE)
    const crownLimit = top - LANDMARK_HUD_GAP - (footY + 76) * zoom
    const overviewY = !this.referenceStage || zoom > 1 ? 0 : zoom === CITY_ZOOM_MIN ? limit
      : Math.max(-limit, Math.min(limit, Math.max(0, gateShift), crownLimit))
    const terrainHeight = this.referenceStage && zoom > 1 ? this.terrainHeight : this.contentHeight
    const captionHalfHeight = Math.max(NAMEPLATE_HEIGHT, oneLineFloorHeight()) / 2
    const footRatio = buildingArtFootRatio('main_city')
    const fit = () => {
      const frame = fitSceneLandmark(this.contentHeight, zoom, footY, preferredSize, footRatio,
        { bottom: NAMEPLATE_Y - Math.max(captionHalfHeight, NAMEPLATE_HEIGHT / 2 + 4),
          top: NAMEPLATE_Y + captionHalfHeight },
        { bottom: bottom + LANDMARK_HUD_GAP - overviewY, top: top - LANDMARK_HUD_GAP - overviewY },
        terrainHeight)
      return { size: frame.size, stageY: frame.stageY + overviewY }
    }
    let framing = fit()
    // GuideView 根据实际主堡和铭牌避让，预留尚未定位的气泡会把台基上的主堡挤成一个点。
    const bounds = () => ({ left: centerX - framing.size * zoom / 2, right: centerX + framing.size * zoom / 2,
      bottom: footY * zoom + framing.stageY - framing.size * footRatio * zoom,
      top: footY * zoom + framing.stageY + framing.size * (1 - footRatio) * zoom })
    // 同一父卡片下按资源板自身盒计算；竖向收紧后主体也不能挤到资源读数后面。
    const plate = this.card?.getChildByName('ResourcePlate')
    const plateBox = plate?.getComponent(UITransform)
    if (plate != null && plateBox != null) {
      const body = bounds()
      const right = plate.position.x + (1 - plateBox.anchorX) * plateBox.width
      const left = plate.position.x - plateBox.anchorX * plateBox.width
      const low = plate.position.y - plateBox.anchorY * plateBox.height
      const high = plate.position.y + (1 - plateBox.anchorY) * plateBox.height
      if (body.left < right + LANDMARK_HUD_GAP && body.right > left - LANDMARK_HUD_GAP
          && body.top > low - LANDMARK_HUD_GAP && body.bottom < high + LANDMARK_HUD_GAP) {
        const width = 2 * (centerX - right - LANDMARK_HUD_GAP) / zoom
        if (width > 0) preferredSize = Math.min(preferredSize, width)
        else top = Math.min(top, low)
        framing = fit()
      }
    }
    // 资源板变矮后可留出更大的主堡，但主体右缘仍须避开底部消息的实际盒。
    if (this.messageFramingBounds !== null) {
      const body = bounds()
      const { left, right, bottom: low, top: high } = this.messageFramingBounds
      if (body.left < right + LANDMARK_HUD_GAP && body.right > left - LANDMARK_HUD_GAP && body.top > low - LANDMARK_HUD_GAP
          && body.bottom < high + LANDMARK_HUD_GAP) {
        const distance = Math.max(left - centerX, centerX - right) - LANDMARK_HUD_GAP
        preferredSize = Math.min(preferredSize, Math.max(1, 2 * distance / zoom))
        framing = fit()
      }
    }
    return framing
  }

  private openBuildPicker(gridX: number, gridY: number): void {
    const options = buildBuildChoices(this.resp)
    if (options.length === 0) {
      this.showMessage('没有可建造的建筑', COLOR_TEXT_DIM)
      return
    }
    this.clearBuildPrompt()
    // 选择器是模态：底部选择栏让位。否则两层提示叠在画面上（审计 §2.5 第三条），
    // 而且选择栏那行文字说的是"点空地"，此刻已经点过了。
    const bar = this.selectionBar
    if (bar !== null) {
      bar.active = false
    }
    this.buildPicker?.show(options, (configId) => {
      this.buildMode = false
      this.onUpgrade?.(configId, gridX, gridY)
    }, () => {
      // 关闭时恢复。比对 `this.selectionBar` 而不是只看闭包里的 `bar`：
      // 面板若在此期间被 resize 重建过，旧节点已经不该再被点亮。
      if (bar !== null && this.selectionBar === bar) {
        bar.active = true
      }
      this.closeBuildSelection()
    })
  }

  private closeBuildSelection(): void {
    this.clearBuildPrompt()
    this.buildMode = false
    const row = this.panel?.rows.find((it) => it.id === this.buildSelectionId) ?? null
    this.buildSelectionId = null
    this.selectedId = row?.id ?? null
    this.renderGrid(buildCityGrid(this.panel?.rows ?? []))
    this.renderSelection(row)
  }

  private paintBuildingShadows(): void {
    const graphics = this.buildingShadows
    if (!graphics) return
    graphics.clear()
    for (const { icon, plate, gate } of this.gridTiles) {
      if (gate) {
        // 塔脚各自落影，门洞中央只有石板路。
        const scale = this.sceneLayout.scale
        for (const { node, part } of gate.towers) {
          if (!node.active) continue
          graphics.fillColor = COLOR_CONTACT_SHADOW
          graphics.ellipse(part.x * scale, (part.y - part.height / 2 + 3) * scale,
            part.width * scale / 2, 3 * scale)
          graphics.fill()
        }
        continue
      }
      if (!icon.active) continue
      // 脚面落在地皮中心。左上受光，外影略偏右下，内影紧贴基座。两层均收在地皮内。
      const { x, y, width, height } = plate
      graphics.fillColor = COLOR_CAST_SHADOW
      graphics.ellipse(x + width * 0.06, y - height * 0.08, width * 0.35, height * 0.34)
      graphics.fill()
      graphics.fillColor = COLOR_CONTACT_SHADOW
      graphics.ellipse(x + width * 0.02, y - height * 0.03, width * 0.28, height * 0.21)
      graphics.fill()
    }
  }

  private syncBuildingDetail(icon: Node, kind: string, side: number): void {
    for (const [type, name] of BUILDING_DETAILS) {
      let detail = icon.getChildByName(name)
      if (type !== kind) {
        if (detail) detail.active = false
        continue
      }
      if (!detail) {
        detail = new Node(name)
        detail.layer = icon.layer
        icon.addChild(detail)
        paintBuildingDetail(detail.addComponent(Graphics), type)
      }
      detail.active = true
      detail.setScale(side / 256, side / 256, 1)
    }
  }

  private syncKeepLighting(icon: Node, mirror: boolean, side: number): void {
    let lighting = icon.getChildByName('KeepLighting')
    if (!mirror) {
      if (lighting) lighting.active = false
      return
    }
    if (!lighting) {
      if (!this.keepLightMaterial) {
        const material = new Material()
        material.initialize({
          effectName: 'internal/builtin-graphics',
          states: { blendState: { targets: [{ blend: true,
            blendSrc: Graphics.BlendState.DST_COLOR, blendDst: Graphics.BlendState.SRC_COLOR }] } },
        })
        this.keepLightMaterial = material
      }
      lighting = new Node('KeepLighting')
      lighting.layer = icon.layer
      icon.addChild(lighting)
      const graphics = lighting.addComponent(Graphics)
      graphics.customMaterial = this.keepLightMaterial
      paintKeepLighting(graphics)
    }
    lighting.active = true
    lighting.setScale(side / 512, side / 512, 1)
  }

  private paintTile(tile: GridTileRefs, row: BuildingRow | null): void {
    const selected = row !== null && row.id === this.selectedId
    const graphics = tile.graphics
    graphics.clear()
    const nameplateGraphics = tile.nameplateGraphics
    nameplateGraphics.clear()
    if (row === null) {
      tile.labelAnchor.active = false
      tile.levelLabel.string = ''
      tile.nameLabel.string = ''
      tile.levelLabel.node.active = false
      tile.nameLabel.node.active = false
      tile.nameplate.active = false
      tile.icon.active = false
      tile.hasBuildingArt = false
      // 默认城景没有“空格子”；只有进入建造模式才显示可落点。
      if (this.buildMode) {
        graphics.fillColor = new Color(41, 32, 20, 176)
        graphics.ellipse(0, 0, BUILD_MARKER_RX, BUILD_MARKER_RY)
        graphics.fill()
        graphics.strokeColor = new Color(235, 199, 117, 230)
        graphics.lineWidth = 2
        graphics.ellipse(0, 0, BUILD_MARKER_RX, BUILD_MARKER_RY)
        graphics.stroke()
        graphics.strokeColor = new Color(255, 230, 164, 255)
        graphics.lineWidth = 3
        graphics.moveTo(-7, 0)
        graphics.lineTo(7, 0)
        graphics.moveTo(0, -7)
        graphics.lineTo(0, 7)
        graphics.stroke()
      }
      return
    }

    const preferredSide = buildingIconSize(row.configId, tile.plate.width, this.contentHeight, tile.plate.artScale)
    let iconSide = preferredSide
    if (row.configId === 'main_city') {
      iconSide = this.mainCityFraming(tile.plate.y, preferredSide, tile.plate.x).size
    } else if (this.referenceStage && !tile.gate) {
      iconSide = fitBuildingToRoads(row.configId, tile.plate, this.sceneLayout.scale, preferredSide)
    }
    // 实体脚面来自最终素材的 alpha 下缘；节点原点仍是命中与深度排序使用的真实基座。
    tile.icon.getComponent(UITransform)?.setAnchorPoint(0.5, buildingArtFootRatio(row.configId))
    // 铭牌、文字与状态条使用同一固定基础比例，仍随 CityStage 一起拖动与缩放。
    // 不按玩家当前 zoom 反向改比例，避免秒级刷新时铭牌尺寸或位置跳动。
    // 旧快照中的零级空闲实例仍占原格。留待建牌和基座入口，楼体与阴影等施工后再显示。
    const built = !isUnbuiltPlot(row)
    tile.labelAnchor.active = true

    /**
     * 「这栋楼点得动」的三级地面语言（用户 2026-09-26：要凸显可操作建筑，但不能破坏自然感）。
     *
     * <p>三级都画在**地面**上，一律不给楼体套框 —— 套框（矩形卡片 / 整栋描边）就是把厚涂底图
     * 上的建筑变成"贴在画上的 UI"，正是自然感的杀手：
     * <ol>
     *   <li><b>常置台座</b>：凡建成的楼，脚下都有一枚极淡的暖色椭圆（alpha 26 填充 / 46 描边）。
     *       读作"这块地踩实了、是有主的"，而不是"这是个按钮"；</li>
     *   <li><b>有事可做</b>：可收割 ⇒ 换成绿色光环（alpha 58 + 2px 描边），一眼看出哪栋能收；</li>
     *   <li><b>选中</b>：基座金色光环，不给楼体复制一圈描边。</li>
     * </ol>
     * 椭圆宽深读同一块地皮，不随楼体贴图放大而侵入邻地。颜色取自画面自己的暖调（214,186,132 /
     * 铜金 184,134,11），不用饱和原色 —— 所以它像地上的光，不像叠上去的图形。
     *
     * <p>主堡与其它建筑走同一条基座状态路径，舞台不预画任何功能楼。
     */
    if (tile.gate) {
      // 保留门心点击与拖动；选中只标在路两旁的塔脚。
      if (selected) {
        graphics.strokeColor = COLOR_COPPER_GOLD
        graphics.lineWidth = 2
        for (const { node, part } of tile.gate.towers) {
          const scale = this.sceneLayout.scale
          graphics.ellipse(node.position.x, node.position.y - (part.height / 2 - 3) * scale,
            part.width * scale / 2, 3 * scale)
          graphics.stroke()
        }
      }
    } else if (selected || row.collectable) {
      graphics.fillColor = row.collectable
        ? new Color(120, 176, 96, 58) : new Color(184, 134, 11, 48)
      graphics.ellipse(0, 0, tile.plate.width / 2, tile.plate.height / 2)
      graphics.fill()
      graphics.strokeColor = row.collectable ? COLOR_GOOD : COLOR_COPPER_GOLD
      graphics.lineWidth = 2
      graphics.ellipse(0, 0, tile.plate.width / 2, tile.plate.height / 2)
      graphics.stroke()
    } else if (built) {
      graphics.fillColor = new Color(214, 186, 132, 26)
      graphics.ellipse(0, 0, tile.plate.width / 2, tile.plate.height / 2)
      graphics.fill()
      graphics.strokeColor = new Color(214, 186, 132, 46)
      graphics.lineWidth = 1
      graphics.ellipse(0, 0, tile.plate.width / 2, tile.plate.height / 2)
      graphics.stroke()
    }

    const displayName = typeof row.name === 'string' ? row.name.trim() : ''
    tile.nameLabel.string = displayName !== '' && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(displayName)
      ? displayName : '未知建筑'
    // 0.6 倍总览下铭牌的合成比例为 1/2。按本次楼名和等级重排，换楼时同步更新热区。
    const shortView = this.referenceStage && this.defaultCameraZoom() < 0.8
    tile.nameLabel.fontSize = shortView ? 18 : 14
    tile.levelLabel.fontSize = shortView ? 16 : 12
    tile.nameLabel.lineHeight = tile.nameLabel.fontSize + 6
    tile.levelLabel.lineHeight = tile.levelLabel.fontSize + 6
    const letters = Math.max(2, Math.min(4, tile.nameLabel.string.length))
    const levelWidth = shortView ? (row.level >= 10 || !built ? 36 : 32) : 30
    // 矮屏只收窄槽边，文字盒仍保留楼名描边和完整等级宽度，牌面与点击范围同步避让道路。
    const namePadding = shortView ? 1 : 3
    const levelSlot = levelWidth + (shortView ? 2 : 5)
    const nameSlot = letters * tile.nameLabel.fontSize + 2 + namePadding
    const width = Math.max(row.configId === 'main_city' ? NAMEPLATE_WIDTH : 0, nameSlot + levelSlot)
    const divider = width / 2 - levelSlot
    tile.nameplate.active = true
    tile.nameplate.getComponent(UITransform)!.setContentSize(width, NAMEPLATE_HEIGHT)
    tile.labelAnchor.getComponent(UITransform)!.setContentSize(width, NAMEPLATE_HEIGHT)
    // 预留左右各 1 像素描边，否则 Cocos 会把 18 号楼名缩到 17 号。
    capWidth(tile.nameLabel, width - levelSlot - namePadding)
    capWidth(tile.levelLabel, levelWidth)
    tile.nameLabel.node.setPosition(new Vec3(-levelSlot / 2, NAMEPLATE_Y, 0))
    tile.levelLabel.node.setPosition(new Vec3(divider + levelSlot / 2, NAMEPLATE_Y, 0))
    nameplateGraphics.fillColor = COLOR_NAMEPLATE_IRON
    nameplateGraphics.strokeColor = row.collectable ? COLOR_GOOD
      : selected ? COLOR_COPPER_GOLD : COLOR_NAMEPLATE_BRONZE
    nameplateGraphics.lineWidth = 1
    nameplateGraphics.roundRect(-width / 2, -NAMEPLATE_HEIGHT / 2, width, NAMEPLATE_HEIGHT, 2)
    nameplateGraphics.fill()
    nameplateGraphics.stroke()
    nameplateGraphics.moveTo(divider, -6)
    nameplateGraphics.lineTo(divider, 6)
    nameplateGraphics.stroke()
    tile.levelLabel.string = built ? `${row.level}级` : '待建'
    tile.levelLabel.node.active = true
    tile.levelLabel.color = row.collectable ? COLOR_GOOD : COLOR_NAMEPLATE_IVORY

    // 暂停保持琥珀点的状态语言，位置在铭牌外侧，不遮楼体与建筑名。
    if (row.paused) {
      nameplateGraphics.fillColor = COLOR_WARNING
      nameplateGraphics.circle(-width / 2 - 5, 0, 3)
      nameplateGraphics.fill()
    }

    tile.nameLabel.node.active = true
    tile.nameLabel.color = COLOR_NAMEPLATE_IVORY
    const artKey = buildingArtKey(row.configId)
    if (tile.gate && artKey !== null) {
      const scale = this.sceneLayout.scale
      for (const { node, part } of tile.gate.towers) {
        if (!node.active) node.active = applyFamilySprite(node, artKey, part.width * scale, part.height * scale, part.crop)
      }
    }
    tile.hasBuildingArt = !tile.gate && built && artKey !== null && applyAnyIconSprite(tile.icon, artKey, iconSide, iconSide)
    let iconVisible = tile.hasBuildingArt
    if (!tile.gate && !iconVisible && built) {
      // 没有正稿、或族图这一次没拉到：退回图集小图标，而不是留一个空格子
      iconVisible = applyIconSprite(tile.icon, buildingIconKey(row.configId), iconSide, iconSide)
    }
    tile.icon.active = iconVisible
    // SIMPLE 在赋材质时会重置缩放。只翻转主堡正稿，牌面、基座和后续复用图标按原方向绘制。
    const mirror = this.referenceStage && tile.hasBuildingArt && row.configId === 'main_city'
    tile.icon.setScale(mirror ? -1 : 1, 1, 1)
    this.syncKeepLighting(tile.icon, mirror, iconSide)
    this.syncBuildingDetail(tile.icon, this.referenceStage && tile.hasBuildingArt ? row.configId : '', iconSide)
    if (iconVisible) {
      const iconSprite = tile.icon.getComponent(Sprite) as (Sprite & { trim: boolean }) | null
      if (iconSprite !== null) {
        // Cocos 3.8.7 SIMPLE 的 trim=false 保持 originalSize 几何；否则导入裁边会重拉满方形框，
        // 基于原 canvas 的脚面比也随之失效。headless 桩尚未声明这条真实 Sprite API。
        iconSprite.trim = false
        iconSprite.color = new Color(255, 255, 255, 255)
      }
    }

    if (row.upgrading) {
      const ratio = row.collectable ? 1 : Math.min(1, Math.max(0, Number.parseInt(row.progressText ?? '0', 10) / 100))
      // 以最短铭牌两边各留 4 为基准。长楼名不把进度条拉进支路，最小总览仍有两像素高。
      const barWidth = 60, barHeight = 4
      const barBottom = -NAMEPLATE_HEIGHT / 2 - barHeight
      nameplateGraphics.fillColor = COLOR_PANEL
      nameplateGraphics.rect(-barWidth / 2, barBottom, barWidth, barHeight)
      nameplateGraphics.fill()
      nameplateGraphics.fillColor = row.collectable ? COLOR_GOOD : COLOR_COPPER_GOLD
      nameplateGraphics.rect(-barWidth / 2, barBottom, barWidth * ratio, barHeight)
      nameplateGraphics.fill()
    }
  }

  // renderGrid 早于 renderSelection，不能根据上一帧的节点 active 判断操作栏是否占位。
  private selectionExpanded(hasSelection: boolean): boolean {
    return hasSelection || this.buildMode
  }

  private renderSelection(row: BuildingRow | null): void {
    const expanded = this.selectionExpanded(row !== null)
    this.positionBuildEntry(expanded)
    if (this.selectionBarBackground !== null) {
      this.selectionBarBackground.active = expanded
    }
    if (this.selectedTitle !== null) {
      this.selectedTitle.node.active = expanded
    }
    if (this.selectedStatus !== null) {
      this.selectedStatus.node.active = expanded
    }
    if (this.selectedTitle !== null) {
      this.selectedTitle.string = row?.title ?? (this.buildMode ? '建造 · 选择空地' : '点击建筑查看详情')
      this.selectedTitle.color = row?.collectable ? COLOR_GOOD : COLOR_COPPER_GOLD
    }
    if (this.selectedStatus !== null) {
      this.selectedStatus.string = row === null
        ? (this.buildMode ? '金色落点可以建造，点选后选择建筑' : '点建筑查看详情，或点「建造」放置新建筑')
        : selectionStatus(row, this.defaultGuideLayout().inlinePosition)
      this.selectedStatus.color = row?.paused ? COLOR_WARNING : COLOR_TEXT_DIM
    }
    this.wireActionButtons(row)
    if (this.referenceStage && !this.viewAdjusted) this.applyStageTransform()
    else this.layoutSelectedNameplate(row)
  }

  private wireActionButtons(row: BuildingRow | null): void {
    for (const [button, kind] of Array.from(this.actionButtons)) {
      button.off('touch-start')
      const hasBuildChoices = (this.panel?.buildOptions.length ?? 0) > 0
      const visible = kind === 'build' ? hasBuildChoices
        : row !== null && (kind === 'collect' ? row.collectable || this.harvestLearning?.resources.some(resource => resource.collectableBuildingId === row.id) === true
          : kind === 'upgrade' ? !row.upgrading && !row.collectable && !row.paused
            // 暂停：只有"正在升级且还没到点"才可暂停；已暂停的那一行给「恢复」
            : kind === 'pause' ? row.upgrading && !row.collectable && !row.paused
              : kind === 'resume' ? row.paused
                // 取消：升级中与已暂停都能取消（服务端口径 isUpgrading = UPGRADING 或 PAUSED），
                // 但到点待收割的那一格不给取消 —— 那时候收下来就是收益，取消等于白干。
                : kind === 'cancel' ? (row.upgrading || row.paused) && !row.collectable
                  : row.upgrading && !row.collectable)
      button.active = visible
      if (kind === 'build') {
        const caption = button.getChildByName('Caption')?.getComponent(Label)
        if (caption !== null && caption !== undefined) caption.string = this.buildMode ? '取消建造' : '建造'
      } else if (kind === 'upgrade' && visible && row !== null) {
        const caption = button.getChildByName('Caption')?.getComponent(Label)
        if (caption) caption.string = isUnbuiltPlot(row) ? '续建' : '升级'
      }
      if (!visible || (row === null && kind !== 'build')) {
        continue
      }
      button.on('touch-start', (_event: EventTouch) => {
        if (kind === 'build') {
          if (this.buildMode) {
            this.closeBuildSelection()
            return
          }
          this.buildSelectionId = this.selectedId
          this.buildMode = true
          this.selectedId = null
          // 参考城景的详情栏已说明选址，场内重复提示会压住金色落点。
          this.showMessage(this.referenceStage ? '' : '请选择一块空地', COLOR_COPPER_GOLD)
          this.buildPromptVisible = !this.referenceStage
          this.renderSelection(null)
          this.renderGrid(buildCityGrid(this.panel?.rows ?? []))
          return
        }
        if (row === null) {
          return
        }
        switch (kind) {
          case 'upgrade':
            this.onUpgrade?.(row.configId)
            return
          case 'speedAd':
            this.onSpeedUp?.(row.id, 'AD')
            return
          case 'speedGold':
            this.onSpeedUp?.(row.id, 'GOLD')
            return
          case 'collect':
            this.onCollect?.(row.id)
            return
          case 'pause':
            this.onPause?.(row.id)
            return
          case 'resume':
            this.onResume?.(row.id)
            return
          case 'cancel':
            this.onCancelBuild?.(row.id)
            return
        }
      }, this)
    }
  }

  private addLabel(parent: Node, name: string, x: number, y: number, color: Color, fontSize: number,
                   leftAligned = false, maxWidth = 0): Label {
    const node = new Node(name)
    node.layer = parent.layer
    parent.addChild(node)
    const transform = node.addComponent(UITransform)
    node.setPosition(new Vec3(x, y, 0))
    const label = applySystemUiFont(node.addComponent(Label))
    label.string = ''
    label.color = color
    label.fontSize = fontSize
    label.lineHeight = fontSize + 6
    label.enableWrapText = false
    label.horizontalAlign = leftAligned ? Label.HorizontalAlign.LEFT : Label.HorizontalAlign.CENTER
    label.verticalAlign = Label.VerticalAlign.CENTER
    if (leftAligned) {
      transform.setAnchorPoint(0, 0.5)
    }
    if (maxWidth > 0) {
      // 盒高用量出来的下限：`字号 × 1.6` 在 16 号字上只有 26，而 SHRINK 会把字形压到 26/30
      // —— 那一行本来就是常态性小一号（台账 #366/#367 实测，`tools/verify-label-fit-runtime.mjs` 会点名）
      transform.setContentSize(new Size(maxWidth, Math.max(oneLineFloorHeight(), label.lineHeight)))
      // SHRINK 而不是 CLAMP：这里装的是资源数值，裁掉尾数会读成另一个数（10000 变 1000），
      // 字变小至少还是那个值。
      label.overflow = Label.Overflow.SHRINK
    } else if (name === 'Caption') {
      const buttonBox = parent.getComponent(UITransform)
      if (buttonBox !== null) {
        transform.setContentSize(new Size(Math.max(1, buttonBox.width - 12),
          Math.max(label.lineHeight, Math.min(buttonBox.height, oneLineFloorHeight()))))
      }
    } else {
      // 不限宽的说明仍让Label自然测宽，但行高也有真实自身盒。
      transform.setContentSize(new Size(transform.width, Math.max(oneLineFloorHeight(), label.lineHeight)))
    }
    return label
  }

  /**
   * 适配层把「这件事现在做不了」写到那条文案带上（#356/#357：以前只进 console.warn）。
   *
   * <p>与 #355 删掉的那颗 `showError` 不是一回事：那颗是**视图自己另开的一条错误通路**，
   * 会绕过 `AppRoot.say` 那个既显示又上报的收口点；这一颗是**收口点下面的落点**，
   * 只有适配层会调它，本场景不判断任何"能不能"。
   */
  showBlocked(message: string): void {
    this.showMessage(message, this.referenceStage ? COLOR_TERRAIN_WARNING : COLOR_WARNING)
  }

  private showMessage(text: string, color: Color): void {
    this.buildPromptVisible = false
    if (this.messageLabel === null) {
      return
    }
    this.messageLabel.node.active = true
    this.messageLabel.string = text
    this.messageLabel.color = this.referenceStage && color === COLOR_GOOD ? COLOR_TERRAIN_SUCCESS : color
    this.refreshFeedbackLayout()
    this.layoutSelectedNameplate(this.panel?.rows.find(row => row.id === this.selectedId) ?? null)
  }

  private clearBuildPrompt(): void {
    if (this.buildPromptVisible) this.showMessage('', COLOR_TEXT_DIM)
  }
}

function isUnbuiltPlot(row: BuildingRow): boolean {
  return row.level === 0 && !row.upgrading && !row.paused && !row.collectable
}

function selectionStatus(row: BuildingRow, compact: boolean): string {
  if (isUnbuiltPlot(row)) return '原址待建'
  if (row.collectable) return row.statusText
  const parts = [row.statusText]
  if (row.progressText !== null) {
    parts.push(row.progressText)
  }
  if (row.countdownText !== null) {
    parts.push(row.countdownText)
  }
  if (row.helpText !== null) {
    parts.push(row.helpText)
  }
  return parts.join(compact ? '·' : ' · ')
}
