/**
 * 职责：把 6×6 逻辑城格**投影**成内城场景锚点（显示落点、脚印、所属区、接的道路）。
 * 依赖：无（引擎无关，可在 node:test 里跑 —— B00 铁律 2）。
 *
 * <p><b>为什么单独成一个模块</b>：城景化最大的风险不是画得不好看，而是**顺手改了存档坐标**——
 * 服务端拥有 `gridX/gridY` 与建造校验，视图一旦为了构图去挪格子，就会做出"玩家建筑凭空搬家"。
 * 所以投影表放在引擎无关层：视图只能读它，改它要走单测与评审，而不是在绘制代码里就地算。
 * 规格出处：`art-src/内城场景美术_VibeCoding规格.md` §3.3 方案 A。
 *
 * <p><b>区不否决建筑</b>：`district` 描述这块地长什么样（地坪、路网、装饰），
 * **不描述它能建什么**。老号把农田建在王庭台基上，就照画农田 + 台基地坪；
 * 强制搬迁旧坐标要另立裁决，不由表现层顺手做掉。
 *
 * <p><b>坐标口径</b>：`x/y/w/h` 是 1000×625 工作视图里的显示值，
 * 不是像素承诺；真机尺寸由 `view.getVisibleSize()` 缩放，见素材缺口清单 §十。
 */

/** 与 `CityPanel.ts` 的 CITY_GRID_WIDTH/HEIGHT 同源；改了那边要同步这里，单测会红。 */
export const SCENE_GRID_WIDTH = 6
export const SCENE_GRID_HEIGHT = 6

export type SceneDistrict = 'crown' | 'civic' | 'military' | 'suburb' | 'wall'

export const DISTRICT_NAMES: Readonly<Record<SceneDistrict, string>> = {
  crown: '王庭高地',
  civic: '行政与民生区',
  military: '城门与军事区',
  suburb: '城郊生产带',
  wall: '城郭与通道',
}

/**
 * 各区地皮的底色（RGB 0-255）。放在引擎无关层，是为了让"同区同色、不成棋盘"
 * 能被 `tests/CityGroundTint.test.ts` 真的判失败 —— 那是一条数据属性，
 * 写在视图里就只能靠人眼看截图。视图侧用 `new Color(...tint, 255)` 包一层。
 *
 * <p>色相按区的功能走，并且**每两区之间拉开到可辨**（单测判欧氏距离 ≥12）：
 * 王庭暖棕（石台 + 火光，R 明显压过 G/B）、行政区蓝灰（B 最高）、军事区暗红（R 压过 B 和 G）、
 * 城郊墨绿（G 双高）、城郭通道中性灰（三者接近）。第一版把王庭和军事区都写成暗棕，
 * 距离只有 6.6 —— 在地面上就是同一块泥，新加的判据当场把它判红了。
 */
export const DISTRICT_TINT_RGB: Readonly<Record<SceneDistrict, readonly [number, number, number]>> = {
  crown: [52, 38, 22],
  civic: [26, 38, 50],
  military: [46, 22, 26],
  suburb: [28, 44, 26],
  wall: [40, 38, 44],
}

/** 36 格地皮颜色，按 `row` 主序、`column` 次序铺开；越界格退回 `wall`。 */
export function groundTintGrid(): readonly (readonly [number, number, number])[] {
  const out: (readonly [number, number, number])[] = []
  for (let row = 0; row < SCENE_GRID_HEIGHT; row += 1) {
    for (let column = 0; column < SCENE_GRID_WIDTH; column += 1) {
      out.push(DISTRICT_TINT_RGB[sceneAnchorAt(column, row)?.district ?? 'wall'])
    }
  }
  return out
}

export interface SceneAnchor {
  /** 稳定 id：由格位算出，**不是数组下标** —— 加格删格不会让老建筑跳到别处。 */
  readonly anchorId: string
  readonly gridX: number
  readonly gridY: number
  readonly district: SceneDistrict
  /** 落地点（工作视图坐标，y 越大越靠画面下方/城门一侧）。 */
  readonly x: number
  readonly y: number
  /** 脚印宽深：决定贴图缩放与点击多边形外接盒。 */
  readonly footprintWidth: number
  readonly footprintDepth: number
  /** 美术净空较窄的地块仅缩放贴图，保留原有基座和点击范围。 */
  readonly artScale?: number | undefined
  /** 接的道路名，只用于美术对齐与调试文案，不参与玩法。 */
  readonly road: string
}

/**
 * [gridX, gridY, district, x, y, 脚印宽, 脚印深, 道路]。
 *
 * <p>舞台只提供地形与道路，全部功能建筑从真实实例画到基座上。
 * p33 对齐 city-base-v2 的石台，台阶向东南接入石路。两侧建筑让出中部弯道，
 * 格位身份仍由 gridX/gridY 决定，不按建筑类型重新选格。
 *
 * <p>坐标口径：1000×625 工作视图，落点是**基座中心**。
 * 格位与显示位置解耦：`(gridX, gridY)` 是服务器坐标，`x/y` 只决定画在哪，
 * 所以重排显示不会动玩家存档。
 *
 * <p>`p33` 是服务器默认主城格；它的显示坐标是地面落点，不再依赖背景里预画的城堡。
 */
const TABLE: ReadonlyArray<readonly [number, number, SceneDistrict, number, number, number, number, string, number?]> = [
  // 主堡短阶接入东南长阶。基座只圈住石台，不伸进第一阶。
  [3, 3, 'crown', 520, 193, 60, 30, '王庭主轴'],
  [3, 1, 'crown', 782, 264, 60, 30, '王庭内阶', 0.88],
  [2, 2, 'crown', 284, 336, 60, 30, '主堡前庭西'],
  [4, 2, 'crown', 888, 284, 60, 30, '主堡前庭东'],
  [2, 1, 'crown', 162, 364, 56, 28, '王庭西阶', 0.8],
  [4, 1, 'crown', 804, 235, 58, 28, '王庭东阶', 0.94],

  // ── 城郊生产带：林缘以下的近景基座，保留错落间距与右侧湖岸退距。
  [0, 0, 'suburb', 368, 319, 56, 28, '西南门外坡', 0.92],
  [1, 0, 'suburb', 260, 173, 56, 28, '北坡木场'],
  [2, 0, 'suburb', 262, 250.5, 56, 28, '北坡田埂', 0.82],
  [3, 0, 'suburb', 838, 502, 56, 28, '东南农田', 0.82],
  // p04 向北退开 p15 的屋脊。保留与旧城市场东街的横距，楼体仍按东街路沿限幅。
  [4, 0, 'suburb', 730, 326, 58, 28, '东田埂', 0.82],
  [5, 0, 'suburb', 700, 490, 56, 28, '东南林缘'],
  // 两格向西退，让北坡田埂的牌留在支路以北。西坡矿道上方要留出资源栏，西工坊两侧要留出邻楼铭牌。
  [0, 1, 'suburb', 107, 236, 58, 28, '西坡矿道', 0.84],
  [1, 1, 'suburb', 176, 269, 58, 28, '西工坊场', 0.92],
  [5, 1, 'suburb', 700, 360, 58, 28, '东岩采石'],
  [5, 2, 'suburb', 790, 351.5, 58, 28, '东坡矿口'],
  [5, 3, 'suburb', 866, 252, 56, 28, '东岩台', 1.1],
  [5, 5, 'suburb', 780, 500, 54, 28, '东南林缘'],

  // ── 行政与民生区：中左（原学院）、中右（原使馆/医院）
  [1, 2, 'civic', 103, 380, 60, 30, '西坡林缘', 0.82],
  [3, 2, 'civic', 348, 347, 58, 28, '北坡院落'],
  [1, 3, 'civic', 434, 340.75, 58, 28, '广场西廊', 0.88],
  [2, 3, 'civic', 814, 380, 56, 28, '市场东街'],
  [4, 3, 'civic', 642, 372, 58, 28, '医院小巷', 0.88],
  [4, 4, 'civic', 908, 398, 58, 28, '仓储东道'],

  // ── 城门与军事区：近景两翼；外围地块通过现有舞台拖动、缩放查看。
  [0, 2, 'military', 372, 232, 60, 30, '西营外场', 0.8],
  [0, 4, 'military', 452, 370, 56, 28, '西营内街', 1.05],
  [1, 4, 'military', 218, 386, 56, 28, '营区南道', 0.88],
  [2, 4, 'military', 614, 512, 58, 28, '马厩南场'],
  [3, 4, 'military', 874, 356, 56, 28, '校场东道', 0.8],
  [5, 4, 'military', 642, 476, 56, 28, '东营道'],
  // 混合和南侧旧城分别在这两格与西工坊相邻，各自保留 84 的横向间距。
  [0, 5, 'military', 92, 297, 54, 28, '门西外场'],
  [1, 5, 'military', 92, 264, 54, 28, '西营草坡'],
  [2, 5, 'military', 212, 420, 54, 28, '门西营道', 0.82],
  [4, 5, 'military', 730, 388, 56, 28, '门东外场', 1.1],

  // ── 城郭与通道：城门主轴与城墙沿线
  [0, 3, 'wall', 272, 424, 58, 28, '西坡草地', 0.94],
  [3, 5, 'wall', 510, 510, 64, 30, '城门内侧'],
]

export const SCENE_ANCHORS: readonly SceneAnchor[] = TABLE.map(
  ([gridX, gridY, district, x, y, w, h, road, artScale]) => ({
    anchorId: `p${gridY}${gridX}`,
    gridX, gridY, district, x, y,
    footprintWidth: w, footprintDepth: h, road, artScale,
  }),
)

/** 按格位取锚点；越界返回 null（视图据此退回网格表现，不画半截场景）。 */
export function sceneAnchorAt(gridX: number, gridY: number): SceneAnchor | null {
  if (!Number.isInteger(gridX) || !Number.isInteger(gridY)
    || gridX < 0 || gridX >= SCENE_GRID_WIDTH
    || gridY < 0 || gridY >= SCENE_GRID_HEIGHT) {
    return null
  }
  return SCENE_ANCHORS.find((a) => a.gridX === gridX && a.gridY === gridY) ?? null
}

/**
 * 锚点与 reference 原图共用的固定工作视图，不同屏比使用同一登记裁口。
 *
 * <p>2026-09-21 由 1000×563 改为 1000×625（1.6 = 设计分辨率 960×600 的比例）。
 * 旧的 1.776 与屏幕不同源，投影时只能靠留白找平，热区因此整体偏移。
 */
export const SCENE_VIEW_WIDTH = 1000
export const SCENE_VIEW_HEIGHT = 625

// city-base-v2 的 1536×1024 原图。半宽包含一像素描边，弯道按相邻线段连续判断。
function roadSegments(radius: number, points: readonly (readonly [number, number])[]) {
  return points.slice(1).map(([x, y], i) => {
    const [x0, y0] = points[i]!
    const dx = x - x0, dy = y - y0
    return { x0, y0, dx, dy, radius, lengthSquared: dx * dx + dy * dy, clearance: radius * Math.hypot(dx, dy),
      left: Math.min(x, x0) - radius, right: Math.max(x, x0) + radius,
      top: Math.min(y, y0) - radius, bottom: Math.max(y, y0) + radius }
  })
}

// 东西街口的铺石外沿。与绘制共用原图像素坐标，西侧两个角仍是学院门前的草地。
export const CITY_PLAZA = { x: 825, y: 639, rx: 63, ry: 36 } as const

// 东街的支巷绕过柏树，在 (2,4) 院前收住。首点落在 (880,640) 到 (1038,679) 的石路上。
export const EAST_LANE = [
  [910, 640 + 30 * 39 / 158], [910, 660], [905, 676], [898, 692], [895, 706], [899, 723],
] as const
// 东岩台 (5,3) 的巷口落在东街 (1130,469) 到 (1323,501) 之间，巷尾给升级条留空。
export const EAST_TERRACE_LANE = [
  [1281, 469 + 151 * 32 / 193], [1288, 483], [1296, 477], [1300, 470],
] as const
export const EAST_LANE_HALF_WIDTH = 6

const REFERENCE_ROADS = [
  ...roadSegments(33, [[880, 342], [916, 391], [969, 438], [978, 462], [949, 495], [870, 537],
    [813, 575], [796, 607], [799, 644], [778, 667], [696, 702], [542, 770], [439, 817],
    [304, 852], [171, 900], [95, 948]]),
  ...roadSegments(8, [[225, 331], [348, 337], [429, 354], [484, 382], [531, 429], [587, 451], [773, 494], [900, 510]]),
  ...roadSegments(8, [[103, 535], [254, 511], [354, 473], [530, 430]]),
  ...roadSegments(8, [[254, 511], [311, 545], [401, 585], [525, 623], [639, 632], [747, 667]]),
  ...roadSegments(8, [[801, 625], [880, 640], [1038, 679], [1131, 685], [1233, 715], [1390, 759]]),
  ...roadSegments(8, [[947, 413], [1031, 389], [1143, 370], [1199, 325]]),
  ...roadSegments(8, [[984, 454], [1130, 469], [1323, 501], [1392, 515]]),
  ...roadSegments(8, [[430, 354], [482, 334], [547, 301]]),
  ...roadSegments(EAST_LANE_HALF_WIDTH + 1, EAST_LANE),
  ...roadSegments(EAST_LANE_HALF_WIDTH + 1, EAST_TERRACE_LANE),
]

// 256px 建筑母版 alpha ≥ 128 的外轮廓折点，相对脚面中心向右、向上为正。
// 只登记两侧和屋脊，底边沿脚面闭合。透明树梢与画布留白不占路宽。
const BUILDING_PROFILES: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  academy: [[-111, 48], [-93, 116], [-64, 178], [51, 221], [70, 205], [112, 38]],
  archery_range: [[-105, 98], [-71, 160], [-67, 163], [-64, 163], [75, 144], [78, 142], [113, 96]],
  barracks: [[-108, 53], [-105, 107], [-72, 167], [-63, 169], [55, 147], [106, 80]],
  drill_ground: [[-105, 38], [-104, 61], [-50, 161], [-44, 164], [75, 122], [107, 85]],
  embassy: [[-112, 45], [-100, 120], [-70, 169], [-18, 195], [57, 181], [87, 145], [114, 110], [116, 34]],
  farm: [[-112, 35], [-74, 124], [8, 177], [110, 50], [116, 34]],
  hospital: [[-94, 92], [-49, 156], [7, 173], [12, 173], [19, 171], [104, 68]],
  iron_mine: [[-116, 38], [-57, 167], [-29, 174], [50, 128], [100, 84], [117, 39], [118, 33]],
  lumber_camp: [[-119, 39], [-92, 87], [-61, 134], [-57, 138], [-53, 138], [66, 123], [104, 72], [120, 27]],
  quarry: [[-118, 51], [-102, 89], [-76, 124], [-8, 152], [39, 151], [105, 132], [119, 38]],
  siege_workshop: [[-117, 40], [-114, 96], [-64, 171], [-53, 179], [-47, 179], [66, 162], [109, 98], [121, 29]],
  stable: [[-107, 45], [-103, 87], [-59, 142], [23, 167], [41, 156], [105, 80], [111, 33]],
  wall: [[-106, 61], [-104, 104], [-84, 136], [-52, 175], [57, 155], [78, 143], [94, 123], [110, 52], [114, 7]],
  warehouse: [[-107, 28], [-102, 91], [-52, 140], [54, 173], [62, 171], [111, 106], [114, 36]],
}

/** 沿基座到最近路点的方向量楼体伸出量。只在越过路沿时以脚面为轴等比收小。 */
export function fitBuildingToRoads(configId: string, plate: ProjectedPlate, scale: number, preferred: number): number {
  const profile = BUILDING_PROFILES[configId]
  if (!profile) return preferred
  const pixels = 1536 / (SCENE_VIEW_WIDTH * scale)
  const footX = 768 + plate.x * pixels, footY = 512 - plate.y * pixels
  let side = preferred * pixels
  for (const road of REFERENCE_ROADS) {
    const x = footX - road.x0, y = footY - road.y0
    const t = Math.max(0, Math.min(1, (x * road.dx + y * road.dy) / road.lengthSquared))
    // 底图 y 向下，轮廓 y 向上。端点取到脚面的实际距离，避免把弯道当成无限直线。
    const towardX = t * road.dx - x, towardY = y - t * road.dy
    const distance = Math.hypot(towardX, towardY)
    const gap = distance - road.radius
    if (gap >= side || gap <= 0) continue
    let extent = 0
    for (const [offset, height] of profile) {
      extent = Math.max(extent, offset * towardX + height * Math.max(0, towardY))
    }
    if (extent > 0) side = Math.min(side, gap * distance * 256 / extent)
  }
  return side / pixels
}

/** 舞台局部坐标转到原图后，沿矩形两轴及路段法线检查净空，拖缩不改变结果。 */
export function coversReferenceRoad(centerX: number, centerY: number, width: number, height: number, scale: number): boolean {
  const pixels = 1536 / (SCENE_VIEW_WIDTH * scale)
  const x = 768 + centerX * pixels, y = 512 - centerY * pixels
  const halfWidth = width * pixels / 2, halfHeight = height * pixels / 2
  const dx = Math.max(0, Math.abs(x - CITY_PLAZA.x) - halfWidth) / (CITY_PLAZA.rx + 1)
  const dy = Math.max(0, Math.abs(y - CITY_PLAZA.y) - halfHeight) / (CITY_PLAZA.ry + 1)
  if (dx * dx + dy * dy <= 1) return true
  return REFERENCE_ROADS.some(road => {
    if (x + halfWidth < road.left || x - halfWidth > road.right
      || y + halfHeight < road.top || y - halfHeight > road.bottom) return false
    const normalDistance = Math.abs((x - road.x0) * road.dy - (y - road.y0) * road.dx)
    return normalDistance <= halfWidth * Math.abs(road.dy) + halfHeight * Math.abs(road.dx) + road.clearance
  })
}

/** 程序化装饰（非参考图模式）的基准尺寸；视图与投影单测共用这一组值。 */
export const SCENE_STAGE_WIDTH = 760
export const SCENE_STAGE_HEIGHT = 440

/**
 * 城景内容区基准尺寸 = Cocos 设计分辨率（960×600）。
 *
 * <p>2026-09-21 起城景**铺满全屏**：规格 §1.1 要的就是满屏城景，而锚点只铺在卡片子矩形里
 * 时，热区永远对不上满屏底图上的建筑（审计 §2.3 的根因之一）。
 * 视图实际取 `view.getVisibleSize()`，这组常量给投影单测与取不到视口时兜底。
 */
export const SCENE_RUNTIME_WIDTH = 960
export const SCENE_RUNTIME_HEIGHT = 600

/** 一格地皮投影到面板之后的落点与尺寸（面板局部坐标：x 右正、y 上正，原点在内容区中心）。 */
export interface ProjectedPlate {
  readonly artScale?: number | undefined
  readonly gridX: number
  readonly gridY: number
  readonly district: SceneDistrict
  readonly road: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** 离城门的远近（工作视图 y，越大越靠画面下方）。建筑压叠时的绘制次序按它排。 */
  readonly depth: number
}

export interface SceneLayout {
  /** 工作视图 → 面板的统一缩放。 */
  readonly scale: number
  readonly plates: readonly ProjectedPlate[]
}

/** 地形舞台按原图比例铺满视口，超出的两侧由视口裁切，不能为了满屏压扁地貌。 */
export function coverSceneSize(areaWidth: number, areaHeight: number,
                               imageWidth: number, imageHeight: number): { width: number; height: number } {
  if (!Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)
      || imageWidth <= 0 || imageHeight <= 0) {
    return { width: areaWidth, height: areaHeight }
  }
  const scale = Math.max(areaWidth / imageWidth, areaHeight / imageHeight)
  return { width: imageWidth * scale, height: imageHeight * scale }
}

/**
 * reference 原图以 1000×625 工作视图的居中 cover 裁口登记。
 * 固定登记尺寸再乘建筑使用的同一 scale，避免视口变化时地形与落点分别缩放。
 */
export function referenceSceneSize(scale: number, imageWidth: number, imageHeight: number): {
  width: number; height: number
} {
  const canonical = coverSceneSize(SCENE_VIEW_WIDTH, SCENE_VIEW_HEIGHT, imageWidth, imageHeight)
  return { width: canonical.width * scale, height: canonical.height * scale }
}

/** 平移夹在真实地形边界，允许拖入宽横屏里被默认裁口遮住的外围格。 */
export function scenePanLimit(viewExtent: number, terrainExtent: number, zoom: number): number {
  // 分开计算视口本身的缩放余量与地形外沿，避免小数视口相减时越过铺满边界。
  const overflow = Math.max(0, terrainExtent - viewExtent)
  return Math.max(0, (viewExtent * (zoom - 1) + overflow * zoom) / 2)
}

/** Test a pointer against a registered isometric base diamond in plate-local coordinates. */
export function scenePointInFootprint(localX: number, localY: number, width: number, depth: number): boolean {
  if (![localX, localY, width, depth].every(Number.isFinite) || width <= 0 || depth <= 0) return false
  return Math.abs(localX) / (width / 2) + Math.abs(localY) / (depth / 2) <= 1
}

/** 城墙无论从哪个边缘格建造，都守同一处门洞。只替换显示基座，保留服务器格位。 */
export function projectGatePlate(plot: ProjectedPlate, scale: number): ProjectedPlate {
  return { ...plot, district: 'wall', road: '西南城门', x: (321 - SCENE_VIEW_WIDTH / 2) * scale,
    y: (SCENE_VIEW_HEIGHT / 2 - 495.5) * scale, depth: 495.5, width: 60 * scale, height: 24 * scale }
}

/** 深度来自画面落地位置，不能用服务端 gridY 代替；锚点表刻意不按网格行布景。 */
export function compareScenePlates(a: ProjectedPlate, b: ProjectedPlate): number {
  return a.depth - b.depth || a.x - b.x
    || (a.gridY * SCENE_GRID_WIDTH + a.gridX) - (b.gridY * SCENE_GRID_WIDTH + b.gridX)
}

export function scenePlatesBackToFront(plates: readonly ProjectedPlate[]): ProjectedPlate[] {
  return [...plates].sort(compareScenePlates)
}

/**
 * 把 36 个锚点**按工作视图直接线性映射**进内容区。
 *
 * <p>为什么放在引擎无关层：投影是"格位 → 落点"的唯一换算，视图只照抄。
 * 让它留在 `CityPanelView` 里的话，"退回均匀棋盘"这件事没有任何东西拦得住 ——
 * 而规格 §3.3 禁的正是那个。`tests/CitySceneProjection.test.ts` 判四件事：
 * contain 默认全部落在区内、互不重叠、行列间距不再全等、缩放是各向同性（不拉伸）。
 * reference 显式 cover 时允许外围随地形裁切，由地形边界内拖动查看。
 *
 * <p><b>2026-09-21 改算法</b>：旧版按**锚点包围盒**归一化（把 min/max 铺满内容区），
 * 于是 36 个锚点被整体缩放居中，而底图是铺满全屏的 —— 两者因此错开：
 * 实测 p33 偏了约 36 物理像素，底部几格还被选择栏压住。
 * 固定工作视图与地形使用同一 scale，直接 `(锚点 - 视图中心) × scale` 即可，
 * 锚点坐标就是底图坐标，热区天然落在画面里那栋建筑上。
 *
 * <p>坐标口径：锚点 `x/y` 是**落地中心**、`footprintDepth` 向画面下方延伸，
 * 所以脚印在源里占 `y-h/2 … y+h/2`；面板 y 轴朝上，故取负。
 *
 * @param padding 内容区内缩边距，给描边与选中框留位置
 */
export function projectSceneLayout(
  areaWidth: number, areaHeight: number, padding = 0, fit: 'contain' | 'cover' = 'contain',
): SceneLayout {
  const innerWidth = areaWidth - padding * 2
  const innerHeight = areaHeight - padding * 2
  // 各向同性：两个轴共用一个缩放，否则城会被拉扁——横看是"所有屋顶都变椭圆"
  // reference 地形和建筑共用此比例，旧调用保持 contain 契约。
  const scale = fit === 'cover'
    ? Math.max(innerWidth / SCENE_VIEW_WIDTH, innerHeight / SCENE_VIEW_HEIGHT)
    : Math.min(innerWidth / SCENE_VIEW_WIDTH, innerHeight / SCENE_VIEW_HEIGHT)
  return {
    scale,
    plates: SCENE_ANCHORS.map((anchor) => ({
      gridX: anchor.gridX,
      gridY: anchor.gridY,
      district: anchor.district,
      road: anchor.road,
      artScale: anchor.artScale,
      x: (anchor.x - SCENE_VIEW_WIDTH / 2) * scale,
      y: (SCENE_VIEW_HEIGHT / 2 - anchor.y) * scale,
      width: anchor.footprintWidth * scale,
      height: anchor.footprintDepth * scale,
      depth: anchor.y,
    })),
  }
}

/** 舞台局部坐标中的纵向区间；HUD 区间不随镜头缩放。 */
export interface SceneVerticalBounds {
  readonly bottom: number
  readonly top: number
}

/**
 * 默认地标构图：联合楼体与基座铭牌避开实际 HUD，舞台仍覆盖整幅视口。
 *
 * 先限制实体边长，再尽量保留原主体居中位置。仅平移不能解决低高度横屏：
 * 铭牌抬出操作栏时，原尺寸的塔顶会撞进顶部文字。
 * 字体盒可能高于薄框，caption 必须包含框、名称与等级的实际联合边界。
 */
export function fitSceneLandmark(
  viewportHeight: number, zoom: number, footY: number, preferredSize: number,
  footRatio: number, caption: SceneVerticalBounds, safe: SceneVerticalBounds,
  terrainHeight = viewportHeight,
): { size: number, stageY: number } {
  const available = Math.max(0, safe.top - safe.bottom) / zoom
  const coverLimit = scenePanLimit(viewportHeight, terrainHeight, zoom)
  const fromTop = footRatio < 1 ? (available + caption.bottom) / (1 - footRatio) : Infinity
  const fromBottom = footRatio > 0 ? (available - caption.top) / footRatio : Infinity
  const reachTop = footRatio < 1
    ? ((safe.top + coverLimit) / zoom - footY) / (1 - footRatio) : Infinity
  const reachBottom = footRatio > 0
    ? (footY - (safe.bottom - coverLimit) / zoom) / footRatio : Infinity
  const size = Math.max(1, Math.min(preferredSize, available, fromTop, fromBottom, reachTop, reachBottom))
  const bottom = footY + Math.min(-size * footRatio, caption.bottom)
  const top = footY + Math.max(size * (1 - footRatio), caption.top)
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
  // 总览保留前庭，只在塔顶或铭牌越界时平移。放大视角仍以主体为中心。
  const centered = zoom <= 1 ? 0 : clamp(-(footY + size * (0.5 - footRatio)) * zoom, -coverLimit, coverLimit)
  const low = Math.max(-coverLimit, safe.bottom - bottom * zoom)
  const high = Math.min(coverLimit, safe.top - top * zoom)
  // 极小视口或无法移动的格位可能没有可行交集，仍遵守铺满边界，不产生露底位移。
  return { size, stageY: low <= high + 1e-8 ? clamp(centered, low, high) : centered }
}

/** 建筑完整 Sprite 边长；场景与前庭分离回归共用，防止量具沿用旧尺寸。 */
export function buildingIconSize(configId: string, plateWidth: number,
                          viewportHeight = SCENE_RUNTIME_HEIGHT, artScale = 1): number {
  // 按采用版实色轮廓配平。学院几乎顶满画布，伐木场和采石场的屋脊低、横向展开。
  const factors: Readonly<Record<string, number>> = {
    // 王庭地标仍按原 138 单位宽定标，60 单位的可点基座只占石台中段。
    main_city: 1.30 * 138 / 60,
    wall: 1.35,
    warehouse: 1.44,
    barracks: 1.52,
    stable: 1.46,
    academy: 1.36,
    embassy: 1.40,
    farm: 1.43,
    drill_ground: 1.46,
    archery_range: 1.48,
    hospital: 1.43,
    lumber_camp: 1.54,
    iron_mine: 1.41,
    quarry: 1.46,
    siege_workshop: 1.38,
  }
  // 默认 1.5 倍仍需给顶部 HUD 与底部详情留出空间，主堡不能从基座一直顶出视口。
  const upper = configId === 'main_city' ? Math.min(300, viewportHeight * 0.36) : 185
  return Math.max(76, Math.min(upper, plateWidth * (factors[configId] ?? 1.66))) * artScale
}
