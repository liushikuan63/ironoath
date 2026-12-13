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
  /** 接的道路名，只用于美术对齐与调试文案，不参与玩法。 */
  readonly road: string
}

/**
 * [gridX, gridY, district, x, y, 脚印宽, 脚印深, 道路]。
 *
 * <p>舞台只提供地形与道路，全部功能建筑从真实实例画到基座上。
 * p33 保留王庭主路基座，前庭两侧留出主堡楼体与通行空地。其它落点下移到近景草地，
 * 普通建筑按基座缩小，错开林岩、湖岸与相邻楼体。格位身份只由 gridX/gridY 决定，
 * 不按建筑类型重新选格，旧存档仍使用自己的稳定格位。
 *
 * <p>坐标口径：1000×625 工作视图，落点是**基座中心**。
 * 格位与显示位置解耦：`(gridX, gridY)` 是服务器坐标，`x/y` 只决定画在哪，
 * 所以重排显示不会动玩家存档。
 *
 * <p>`p33` 是服务器默认主城格；它的显示坐标是地面落点，不再依赖背景里预画的城堡。
 */
const TABLE: ReadonlyArray<readonly [number, number, SceneDistrict, number, number, number, number, string]> = [
  // ── 王庭高地：主堡基座接在地面主轴，主体由 main_city 实例绘制。
  [3, 3, 'crown', 495, 270, 138, 52, '王庭主轴'],
  // p13完整基座离开岩树，落在东南草地；保持格位、王庭区、尺寸与前庭楼体分离。
  [3, 1, 'crown', 820, 470, 60, 30, '王庭内阶'],
  [2, 2, 'crown', 300, 390, 60, 30, '主堡前庭西'],
  [4, 2, 'crown', 745, 390, 60, 30, '主堡前庭东'],
  [2, 1, 'crown', 680, 315, 56, 28, '王庭西阶'],
  [4, 1, 'crown', 680, 240, 58, 28, '王庭东阶'],

  // ── 城郊生产带：林缘以下的近景基座，保留错落间距与右侧湖岸退距。
  [0, 0, 'suburb', 180, 240, 56, 28, '西北林场'],
  [1, 0, 'suburb', 260, 230, 56, 28, '北坡木场'],
  // p02基座避开北坡石径；298保留短视口原有铭牌覆盖，格位、脚印和道路身份不变。
  [2, 0, 'suburb', 380, 298, 56, 28, '北坡田埂'],
  // p03退到斜路下的草地，并与p55保留完整脚印间距；服务器格位不变。
  [3, 0, 'suburb', 840, 500, 56, 28, '东北农田'],
  [4, 0, 'suburb', 770, 240, 58, 28, '东田埂'],
  // p05旧脚印压东北岩树；重标到南侧道路下的净草地，服务器格位与区不变。
  [5, 0, 'suburb', 700, 490, 56, 28, '东北林缘'],
  [0, 1, 'suburb', 130, 315, 58, 28, '西坡矿道'],
  [1, 1, 'suburb', 225, 305, 58, 28, '西工坊场'],
  // p15退到东岩采石带内侧的开阔草地，保留服务器格位、脚印与道路身份。
  [5, 1, 'suburb', 700, 360, 58, 28, '东岩采石'],
  // p25基座上移避开东坡灌木，保留服务器格位、尺寸和周围建筑的显示落点。
  [5, 2, 'suburb', 840, 350, 58, 28, '东坡矿口'],
  [5, 3, 'suburb', 775, 315, 56, 28, '东岩台'],
  // p55基座退到岸内净草地；旧(885,530)压树根，(835,500)仍碰右侧岩石带。
  // 只重标显示落点，p55的存档格位、脚印大小和所属区不变。
  [5, 5, 'suburb', 780, 500, 54, 28, '东南林缘'],

  // ── 行政与民生区：中左（原学院）、中右（原使馆/医院）
  [1, 2, 'civic', 320, 315, 60, 30, '学院坡道'],
  [3, 2, 'civic', 395, 380, 58, 28, '使馆大道'],
  [1, 3, 'civic', 205, 380, 58, 28, '广场西廊'],
  [2, 3, 'civic', 435, 540, 56, 28, '市场西街'],
  [4, 3, 'civic', 720, 455, 58, 28, '医院小巷'],
  [4, 4, 'civic', 625, 465, 58, 28, '仓储东道'],

  // ── 城门与军事区：近景两翼；外围地块通过现有舞台拖动、缩放查看。
  // p20基座从西侧树冠/小径移入近景净草地，保留服务器格位、军区、脚印和道路身份。
  [0, 2, 'military', 300, 420, 60, 30, '西营外场'],
  [0, 4, 'military', 215, 455, 56, 28, '西营门道'],
  [1, 4, 'military', 405, 455, 56, 28, '营区南道'],
  [2, 4, 'military', 310, 465, 58, 28, '马厩南场'],
  [3, 4, 'military', 340, 530, 56, 28, '校场东道'],
  // p45从东侧斜路/岩树带移到p14与p25之间的净草地，保留服务器格位和所属区。
  [5, 4, 'military', 760, 350, 56, 28, '东营道'],
  [0, 5, 'military', 150, 530, 54, 28, '门西外场'],
  [1, 5, 'military', 245, 540, 54, 28, '门西墙道'],
  // p52完整基座离开前景树冠，移入营区净草地；服务器格位、军区、尺寸与道路身份不变。
  [2, 5, 'military', 365, 422, 54, 28, '门东营道'],
  [4, 5, 'military', 790, 540, 56, 28, '门东外场'],

  // ── 城郭与通道：城门主轴与城墙沿线
  [0, 3, 'wall', 120, 460, 58, 28, '西墙根'],
  [3, 5, 'wall', 600, 535, 64, 30, '城门内侧'],
]

export const SCENE_ANCHORS: readonly SceneAnchor[] = TABLE.map(
  ([gridX, gridY, district, x, y, w, h, road]) => ({
    anchorId: `p${gridY}${gridX}`,
    gridX, gridY, district, x, y,
    footprintWidth: w, footprintDepth: h, road,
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
  return Math.max(0, (Math.max(viewExtent, terrainExtent) * zoom - viewExtent) / 2)
}

/** Test a pointer against a registered isometric base diamond in plate-local coordinates. */
export function scenePointInFootprint(localX: number, localY: number, width: number, depth: number): boolean {
  if (![localX, localY, width, depth].every(Number.isFinite) || width <= 0 || depth <= 0) return false
  return Math.abs(localX) / (width / 2) + Math.abs(localY) / (depth / 2) <= 1
}

/** 深度来自画面落地位置，不能用服务端 gridY 代替；锚点表刻意不按网格行布景。 */
export function scenePlatesBackToFront(plates: readonly ProjectedPlate[]): ProjectedPlate[] {
  return [...plates].sort((a, b) => a.depth - b.depth || a.x - b.x
    || (a.gridY * SCENE_GRID_WIDTH + a.gridX) - (b.gridY * SCENE_GRID_WIDTH + b.gridX))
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
): { size: number, stageY: number } {
  const available = Math.max(0, safe.top - safe.bottom) / zoom
  const coverLimit = Math.max(0, viewportHeight * (zoom - 1) / 2)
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
  const centered = clamp(-(footY + size * (0.5 - footRatio)) * zoom, -coverLimit, coverLimit)
  const low = Math.max(-coverLimit, safe.bottom - bottom * zoom)
  const high = Math.min(coverLimit, safe.top - top * zoom)
  // 极小视口或无法移动的格位可能没有可行交集，仍遵守铺满边界，不产生露底位移。
  return { size, stageY: low <= high + 1e-8 ? clamp(centered, low, high) : centered }
}

/** 建筑完整 Sprite 边长；场景与前庭分离回归共用，防止量具沿用旧尺寸。 */
export function buildingIconSize(configId: string, plateWidth: number,
                          viewportHeight = SCENE_RUNTIME_HEIGHT): number {
  const factors: Readonly<Record<string, number>> = {
    main_city: 2.30,
    wall: 1.25,
    warehouse: 1.68,
    barracks: 1.72,
    stable: 1.68,
    academy: 1.72,
    embassy: 1.68,
    farm: 1.72,
    drill_ground: 1.76,
  }
  // 默认 1.5 倍仍需给顶部 HUD 与底部详情留出空间，主堡不能从基座一直顶出视口。
  const upper = configId === 'main_city' ? Math.min(300, viewportHeight * 0.36) : 185
  return Math.max(76, Math.min(upper, plateWidth * (factors[configId] ?? 1.66)))
}
