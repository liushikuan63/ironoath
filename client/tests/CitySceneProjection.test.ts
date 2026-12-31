/**
 * 职责：钉住"36 个锚点 → 面板落点"的投影，让"退回均匀棋盘"这件事**会红**。
 * 依赖：node:test / node:assert；只读引擎无关的 `CitySceneAnchors`。
 *
 * <p>为什么这条判据只能放在这里：视图照抄投影，所以观感对不对 = 投影对不对。
 * 规格 §3.3 的原话是"不允许把 36 个锚点仍均匀排成棋盘，再称为完成城景化"——
 * 那是一句**可以被算出来**的话，不必靠人看截图。
 *
 * <p>每条都值得红：
 * ① 出框 ⇒ 建筑画到卡片九宫格的角饰底下，玩家看不见它但点得到；
 * ② 重叠 ⇒ 两栋楼叠在一起，其中一栋"凭空消失"；
 * ③ 行列间距全相等 ⇒ 就是棋盘，本格的立论被推翻；
 * ④ 两轴缩放不等 ⇒ 城被拉扁，屋顶全变椭圆；
 * ⑤ 格数/格位与锚点表不符 ⇒ 有格没有落点，那格上的建筑不画。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SCENE_ANCHORS, SCENE_GRID_WIDTH, SCENE_GRID_HEIGHT, projectSceneLayout,
  SCENE_RUNTIME_WIDTH, SCENE_RUNTIME_HEIGHT, buildingIconSize, coverSceneSize, referenceSceneSize, scenePanLimit, fitSceneLandmark, scenePlatesBackToFront,
} from '../assets/scripts/game/city/CitySceneAnchors'
import { buildingArtFootRatio } from '../assets/scripts/game/art/ArtFamilies'
import { safeAreaInsets } from '../assets/scripts/game/ui/DialogLayout'

/** 与 `CityPanelView` 同一组真源，避免视图变大而测试仍拿旧棋盘尺寸判绿。 */
const AREA_WIDTH = SCENE_RUNTIME_WIDTH
const AREA_HEIGHT = SCENE_RUNTIME_HEIGHT
const PADDING = 6
const layout = projectSceneLayout(AREA_WIDTH, AREA_HEIGHT, PADDING)

const plateAt = (gridX: number, gridY: number) => {
  const plate = layout.plates.find((p) => p.gridX === gridX && p.gridY === gridY)
  assert.ok(plate !== undefined, `第 ${gridY} 行第 ${gridX} 列没有投影落点`)
  return plate
}

test('1.5 比例地形在 1.6 视口中按原比覆盖，两端裁切而不是压扁', () => {
  const size = coverSceneSize(960, 600, 1536, 1024)
  assert.equal(size.width, 960)
  assert.equal(size.height, 640)
  assert.equal((size.height - 600) / 2, 20, '舞台居中时上下各裁 20 设计像素')
  assert.equal(size.width / size.height, 1536 / 1024)
})

test('地形 cover 在横屏和竖屏均保比例、无露底，至少一边恰好贴合视口', () => {
  const viewports = [[1440, 900], [960, 600], [480, 320], [600, 960]] as const
  for (const [width, height] of viewports) {
    const size = coverSceneSize(width, height, 1536, 1024)
    assert.ok(size.width >= width && size.height >= height, 'cover 不能露出底图之外的背景')
    assert.ok(Math.abs(size.width / size.height - 1.5) < 1e-9, 'cover 必须保持原图比例')
    assert.ok(Math.abs(size.width - width) < 1e-9 || Math.abs(size.height - height) < 1e-9,
      '至少一边贴合视口，不能无故额外放大并裁掉地形')
  }
})

test('生产referenceSceneSize在矮屏、高屏及竖屏共用登记裁口，36格不漂移且拖动四边不露底', () => {
  // 960×600 是现有登记视图；比较原图中的相对位置，而非复算投影公式。
  const baseline = projectSceneLayout(960, 600)
  const baselineImage = referenceSceneSize(baseline.scale, 1536, 1024)
  for (const [width, height] of [[960, 320], [960, 360], [960, 443.6018957345971],
    [960, 900], [600, 960], [320, 960], [1440, 900]] as const) {
    const layout = projectSceneLayout(width, height, 0, 'cover')
    const image = referenceSceneSize(layout.scale, 1536, 1024)
    assert.ok(Math.abs(image.width / image.height - 1.5) < 1e-9)
    for (const zoom of [1, 1.3, 2.4]) {
      for (const [viewExtent, terrainExtent] of [[width, image.width], [height, image.height]] as const) {
        const limit = scenePanLimit(viewExtent, terrainExtent, zoom)
        for (const sign of [-1, 1]) {
          assert.ok(sign * limit - terrainExtent * zoom / 2 <= -viewExtent / 2 + 1e-7)
          assert.ok(sign * limit + terrainExtent * zoom / 2 >= viewExtent / 2 - 1e-7)
        }
      }
    }
    for (const original of baseline.plates) {
      const plate = layout.plates.find(p => p.gridX === original.gridX && p.gridY === original.gridY)!
      assert.ok(Math.abs(plate.x / image.width - original.x / baselineImage.width) < 1e-9,
        `p${plate.gridY}${plate.gridX}在${width}×${height}横向漂离原图登记点`)
      assert.ok(Math.abs(plate.y / image.height - original.y / baselineImage.height) < 1e-9,
        `p${plate.gridY}${plate.gridX}在${width}×${height}纵向漂离原图登记点`)
    }
  }
})

test('36 个锚点全部投影出来，格位与锚点表一一对上', () => {
  assert.equal(layout.plates.length, SCENE_GRID_WIDTH * SCENE_GRID_HEIGHT)
  assert.equal(layout.plates.length, SCENE_ANCHORS.length, '有锚点没被投影')
  for (const anchor of SCENE_ANCHORS) {
    const plate = plateAt(anchor.gridX, anchor.gridY)
    assert.equal(plate.district, anchor.district)
    assert.ok(Number.isFinite(plate.x) && Number.isFinite(plate.y),
      `${anchor.anchorId} 投影出了 NaN —— 面积或锚点表被算坏了`)
  }
})

test('每一格地皮都完整落在内容框内（不压到卡片角饰下面）', () => {
  const halfW = AREA_WIDTH / 2 - PADDING
  const halfH = AREA_HEIGHT / 2 - PADDING
  for (const plate of layout.plates) {
    assert.ok(Math.abs(plate.x) + plate.width / 2 <= halfW + 0.5,
      `p${plate.gridY}${plate.gridX} 横向出框：${(Math.abs(plate.x) + plate.width / 2 - halfW).toFixed(1)}px`)
    assert.ok(Math.abs(plate.y) + plate.height / 2 <= halfH + 0.5,
      `p${plate.gridY}${plate.gridX} 纵向出框：${(Math.abs(plate.y) + plate.height / 2 - halfH).toFixed(1)}px`)
  }
})

test('地皮互不重叠：重叠就是两栋楼盖在同一块地上', () => {
  for (let i = 0; i < layout.plates.length; i++) {
    for (let j = i + 1; j < layout.plates.length; j++) {
      const a = layout.plates[i] as typeof layout.plates[number]
      const b = layout.plates[j] as typeof layout.plates[number]
      const gapX = Math.abs(a.x - b.x) - (a.width + b.width) / 2
      const gapY = Math.abs(a.y - b.y) - (a.height + b.height) / 2
      assert.ok(gapX >= -0.5 || gapY >= -0.5,
        `p${a.gridY}${a.gridX} 与 p${b.gridY}${b.gridX} 的地皮重叠（${gapX.toFixed(1)}×${gapY.toFixed(1)}）`)
    }
  }
})

test('投影不是均匀棋盘：每一行的水平间距都至少有一个不等', () => {
  for (let row = 0; row < SCENE_GRID_HEIGHT; row++) {
    const xs = Array.from({ length: SCENE_GRID_WIDTH },
      (_, column) => plateAt(column, row).x).sort((m, n) => m - n)
    const gaps = xs.slice(1).map((x, i) => Math.round((x - (xs[i] as number)) * 10) / 10)
    assert.ok(new Set(gaps).size > 1,
      `第 ${row} 行的水平间距全相等（${gaps.join('/')}）—— 这就是棋盘，规格 §3.3 禁止的形态`)
  }
})

test('缩放各向同性，且格子的疏密确实拉开了（不是把棋盘换个坐标写）', () => {
  const anchor = SCENE_ANCHORS[0] as typeof SCENE_ANCHORS[number]
  const plate = plateAt(anchor.gridX, anchor.gridY)
  assert.ok(Math.abs(plate.width / anchor.footprintWidth - layout.scale) < 1e-9,
    '横向缩放与 layout.scale 不符 ⇒ 两轴被分别缩放了')
  assert.ok(Math.abs(plate.height / anchor.footprintDepth - layout.scale) < 1e-9,
    '纵向缩放与 layout.scale 不符 ⇒ 两轴被分别缩放了')
  // 棋盘的样子是"所有脚印一样大且等距"；这里要求投影后的宽度**至少出现三种**
  const widths = new Set(layout.plates.map((p) => Math.round(p.width)))
  assert.ok(widths.size >= 3, `投影后只有 ${widths.size} 种地皮宽度，读起来仍是一排排等宽格子`)
})

test('非均匀锚点按真实落地深度绘制，服务器后排不盖住画面前排', () => {
  const sorted = scenePlatesBackToFront(layout.plates)
  const front = sorted.findIndex((p) => p.gridX === 5 && p.gridY === 2)
  const back = sorted.findIndex((p) => p.gridX === 5 && p.gridY === 3)
  assert.ok(front > back, 'p25 在画面前方，却比 p35 先画；按 gridY 排会重现这处遮挡')
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(sorted[i]!.depth >= sorted[i - 1]!.depth)
  }
  assert.equal(new Set(sorted.map((p) => `${p.gridX},${p.gridY}`)).size, layout.plates.length)
})

test('深度排序不改变源数组或格位，输入次序变化也不让同深度建筑闪烁', () => {
  const original = [...layout.plates]
  const sorted = scenePlatesBackToFront(layout.plates)
  assert.deepEqual(layout.plates, original)
  assert.deepEqual(scenePlatesBackToFront([...layout.plates].reverse()), sorted)
  assert.deepEqual([...sorted].sort((a, b) => a.gridY * 6 + a.gridX - b.gridY * 6 - b.gridX),
    [...original].sort((a, b) => a.gridY * 6 + a.gridX - b.gridY * 6 - b.gridX))
})

/** 实测微信横屏 HUD：操作栏世界 y76..152，Queue 为 H-56、27 高，名字等级盒27高。 */
const nativeFraming = (width: number, height: number, insets = { left: 0, right: 0, top: 0, bottom: 0 },
  legacyFoot = false) => {
  const projected = projectSceneLayout(width, height)
  const keep = projected.plates.find(plate => plate.gridX === 3 && plate.gridY === 3)!
  // 旧构图回归固定到重排前的落点，当前台基由各视口联合边界用例独立覆盖。
  const main = legacyFoot ? { ...keep, y: (312.5 - 270) * projected.scale, width: 138 * projected.scale } : keep
  const zoom = 1.5
  const footRatio = buildingArtFootRatio('main_city')
  // 老构图的贴图由旧基座定标，当前主堡则用生产尺寸，避免缩小点击区后遮挡反例失效。
  const preferred = legacyFoot ? Math.max(76, Math.min(300, height * 0.36, main.width * 2.30))
    : buildingIconSize('main_city', main.width, height, main.artScale)
  const safe = { bottom: insets.bottom + 152 + 4 - height / 2,
    top: height / 2 - insets.top - 56 - 27 / 2 - 4 }
  const caption = { bottom: -16 - 27 / 2, top: -16 + 27 / 2 }
  const fit = fitSceneLandmark(height, zoom, main.y, preferred, footRatio, caption, safe)
  return { main, zoom, footRatio, preferred, safe, caption, ...fit }
}

/** 独立测联合边界，不复算 fitSceneLandmark 的尺寸或平移公式作为“期望”。 */
const framingBounds = (frame: ReturnType<typeof nativeFraming>) => ({
  bodyBottom: frame.stageY + (frame.main.y - frame.size * frame.footRatio) * frame.zoom,
  bodyTop: frame.stageY + (frame.main.y + frame.size * (1 - frame.footRatio)) * frame.zoom,
  captionBottom: frame.stageY + (frame.main.y + frame.caption.bottom) * frame.zoom,
  captionTop: frame.stageY + (frame.main.y + frame.caption.top) * frame.zoom,
})

const framingSafe = (frame: ReturnType<typeof nativeFraming>) => {
  const bounds = framingBounds(frame)
  return Math.min(bounds.bodyBottom, bounds.captionBottom) >= frame.safe.bottom - 1e-7
    && Math.max(bounds.bodyTop, bounds.captionTop) <= frame.safe.top + 1e-7
}

for (const [width, height] of [[960, 443.6018957345971], [960, 480], [960, 600], [960, 640], [1440, 900]] as const) {
  test(`${width}×${height}默认主堡Sprite及27px名字等级联合边界均避开实际HUD，舞台不露底`, () => {
    const frame = nativeFraming(width, height)
    assert.ok(framingSafe(frame), JSON.stringify({ frame, bounds: framingBounds(frame) }))
    assert.ok(Math.abs(frame.stageY) <= height * (frame.zoom - 1) / 2 + 1e-7)
    assert.ok(frame.size > 0 && frame.size <= frame.preferred)
    assert.equal(frame.caption.bottom, -29.5, '不能用22px薄框替代27px文字盒')
  })
}

test('微信443.6高负控：旧主体居中与整视口尺寸同一联合边界门实红', () => {
  const frame = nativeFraming(960, 443.6018957345971, undefined, true)
  const limit = 443.6018957345971 * (frame.zoom - 1) / 2
  const oldStage = Math.max(-limit, Math.min(limit,
    -(frame.main.y + frame.preferred * (0.5 - frame.footRatio)) * frame.zoom))
  const old = { ...frame, size: frame.preferred, stageY: oldStage }
  assert.equal(framingSafe(old), false)
  const oldBounds = framingBounds(old)
  assert.ok(oldBounds.captionBottom < frame.safe.bottom, '负控必须真的遮住名字下缘')
  assert.ok(oldBounds.bodyTop > frame.safe.top, '负控必须真的撞进Queue盒')
  assert.equal(framingSafe(frame), true)
})

test('微信443.6高负控：只上移旧尺寸救铭牌仍碰Queue，同一边界门不接受半修复', () => {
  const frame = nativeFraming(960, 443.6018957345971, undefined, true)
  const onlyLifted = { ...frame, size: frame.preferred,
    stageY: frame.safe.bottom - (frame.main.y + frame.caption.bottom) * frame.zoom }
  assert.ok(framingBounds(onlyLifted).captionBottom >= frame.safe.bottom - 1e-7)
  assert.equal(framingSafe(onlyLifted), false)
  assert.ok(framingBounds(onlyLifted).bodyTop > frame.safe.top)
})

test('600/640和大视口已安全的原构图保持主堡尺寸及原居中夹取位置', () => {
  for (const [width, height] of [[960, 600], [960, 640], [1440, 900]] as const) {
    const frame = nativeFraming(width, height, undefined, true)
    const limit = height * (frame.zoom - 1) / 2
    const centered = Math.max(-limit, Math.min(limit,
      -(frame.main.y + frame.preferred * (0.5 - frame.footRatio)) * frame.zoom))
    assert.equal(frame.size, frame.preferred)
    assert.ok(Math.abs(frame.stageY - centered) < 1e-7, `${width}×${height}无故改变已有安全构图`)
  }
})

test('较高地标落点需要额外缩主体，联合边界与舞台铺满区间仍有可行交集', () => {
  const base = nativeFraming(960, 443.6018957345971)
  // 高落点夹取属于函数契约，使用独立输入，避免重新布景后这条反例失去前提。
  const plate = { ...base.main, y: base.main.y + 64 }
  const fit = fitSceneLandmark(443.6018957345971, base.zoom, plate.y, base.preferred,
    base.footRatio, base.caption, base.safe)
  const frame = { ...base, main: plate, ...fit }
  assert.ok(framingSafe(frame), JSON.stringify({ frame, bounds: framingBounds(frame) }))
  assert.ok(frame.size < base.size, '较高落点不能沿用仅按总高度算出的主体边长')
  assert.ok(Math.abs(frame.stageY) <= 443.6018957345971 * (frame.zoom - 1) / 2 + 1e-7)
})

test('不可达铭牌不会通过联合可见性门，构图仍遵守舞台铺满边界', () => {
  const base = nativeFraming(960, 443.6018957345971)
  const main = { ...base.main, y: -200 }
  const fit = fitSceneLandmark(443.6018957345971, base.zoom, main.y, base.preferred,
    base.footRatio, base.caption, base.safe)
  const frame = { ...base, main, ...fit }
  assert.equal(framingSafe(frame), false, '没有可行交集就不能称为安全构图')
  assert.ok(Number.isFinite(frame.stageY) && Math.abs(frame.stageY) <= 443.6018957345971 * (frame.zoom - 1) / 2)
})

test('微信真实刘海和手势边距抬高操作栏后，默认主堡与完整铭牌仍处于实际HUD净区', () => {
  const height = 443.6018957345971
  const insets = safeAreaInsets(960, height, { x: 53.459715639810426, y: 23.886255924170616,
    width: 853.0805687203791, height: 419.7156398104265 })
  const frame = nativeFraming(960, height, insets)
  assert.ok(framingSafe(frame), JSON.stringify({ frame, bounds: framingBounds(frame) }))
  const oldFoot = nativeFraming(960, height, insets, true)
  assert.ok(framingSafe(oldFoot))
  assert.ok(oldFoot.size < nativeFraming(960, height, undefined, true).size, '不能沿用未扣底部手势区的主堡边长')
  assert.ok(Math.abs(frame.stageY) <= height * (frame.zoom - 1) / 2 + 1e-7)
})

test('顶部非零安全边距进入实际Queue下沿，联合构图不会顶入状态区', () => {
  const frame = nativeFraming(960, 640, { left: 40, right: 10, top: 30, bottom: 18 })
  assert.ok(framingSafe(frame), JSON.stringify({ frame, bounds: framingBounds(frame) }))
  assert.ok(Math.abs(frame.stageY) <= 640 * (frame.zoom - 1) / 2 + 1e-7)
})


/** 完整 Sprite 外接盒互不叠，是楼体 alpha 分离的充分条件。使用生产尺寸真源。 */
const forecourtBoxes = (width: number, height: number, legacy = false) => {
  const projected = projectSceneLayout(width, height)
  return [
    ['main_city', 3, 3], ['barracks', 2, 2], ['warehouse', 3, 1],
  ].map(([id, gridX, gridY]) => {
    const configId = String(id)
    const plate = projected.plates.find(row => row.gridX === gridX && row.gridY === gridY)!
    const old = configId === 'barracks' ? { x: 430, y: 315, width: 72 }
      : configId === 'warehouse' ? { x: 525, y: 330, width: 74 } : null
    const x = legacy && old !== null ? (old.x - 500) * projected.scale : plate.x
    const y = legacy && old !== null ? (312.5 - old.y) * projected.scale : plate.y
    const plateWidth = legacy && old !== null ? old.width * projected.scale : plate.width
    const size = buildingIconSize(configId, plateWidth, height, legacy ? 1 : plate.artScale)
    const bottom = y - size * buildingArtFootRatio(configId)
    return { configId, left: x - size / 2, right: x + size / 2, bottom, top: bottom + size }
  })
}

const forecourtSeparated = (boxes: ReturnType<typeof forecourtBoxes>) => boxes.every((box, index) =>
  boxes.slice(index + 1).every(other => box.right <= other.left || other.right <= box.left
    || box.top <= other.bottom || other.top <= box.bottom))

for (const [width, height] of [[960, 443.6018957345971], [960, 480], [960, 600], [1440, 900]] as const) {
  test(`${width}×${height}主堡、前庭兵营与仓库完整Sprite互不叠，主堡前保留通行空地`, () => {
    assert.equal(forecourtSeparated(forecourtBoxes(width, height)), true)
  })
}

test('前庭分离负控：旧坐标和旧脚印在同一完整Sprite门下实红', () => {
  assert.equal(forecourtSeparated(forecourtBoxes(960, 600, true)), false)
  assert.equal(forecourtSeparated(forecourtBoxes(960, 600)), true)
})

test('#2792 A16 主堡落在台基，前阶接入石路', () => {
  const keep = SCENE_ANCHORS.find(row => row.anchorId === 'p33')!
  // city-base-v2 的 1536×1024 居中裁口。石台前缘在 1000×625 登记图的 y=210 附近。
  assert.ok(keep.x >= 470 && keep.x <= 545 && keep.y >= 172 && keep.y <= 215,
    '主堡基座脱离石台 ' + JSON.stringify(keep))
})

test('#2792 门洞两侧落在主堡下方，前庭留出石阶入口', () => {
  const anchor = (id: string) => SCENE_ANCHORS.find(row => row.anchorId === id)!
  const keep = anchor('p33')
  const west = anchor('p52'), east = anchor('p53')
  assert.ok(west.x < 450 && east.x > 500 && east.x <= 600)
  assert.ok(west.y >= 400 && east.y >= 490 && Math.abs(east.x - keep.x) <= 90)
  assert.ok(anchor('p22').x < keep.x - 100 && anchor('p24').x > keep.x + 100)
})

type TerrainPath = readonly (readonly [number, number])[]

function obstructs(path: TerrainPath, radius: number, x: number, y: number, width: number, depth: number): boolean {
  const scale = 1536 / 1000
  for (let i = 1; i < path.length; i++) {
    const [x0, y0] = path[i - 1]!
    const [x1, y1] = path[i]!
    const length = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
    for (let step = 0; step <= length; step++) {
      const dx = Math.abs(x * scale - x0 - (x1 - x0) * step / length) - width * scale / 2
      const dy = Math.abs(y * scale + 32 - y0 - (y1 - y0) * step / length) - depth * scale / 2
      if (Math.hypot(Math.max(0, dx), Math.max(0, dy)) < radius) return true
    }
  }
  return false
}

test('#2792 台阶、双弯和城门之间的石路贯通，36 个地块均留出路面', () => {
  // city-base-v2 原图中心线。用菱形脚印到路段的外接矩形距离保守核验，单位为源像素。
  const path = [
    [880, 342], [916, 391], [969, 438], [978, 462], [949, 495], [870, 537],
    [813, 575], [796, 607], [799, 644], [778, 667], [696, 702], [542, 770],
    [439, 817], [304, 852], [171, 900], [95, 948],
  ] as const
  assert.ok(obstructs(path, 32, 429, 492, 56, 28), '旧学院基座侵入入城石路必须报错')
  assert.ok(obstructs(path, 32, 508, 201, 138, 52), '旧主堡右侧压住台阶入口必须报错')
  assert.equal(SCENE_ANCHORS.length, 36)
  const blocked = SCENE_ANCHORS.filter(a => obstructs(path, 32, a.x, a.y, a.footprintWidth, a.footprintDepth))
  assert.deepEqual(blocked.map(a => a.anchorId), [])
})

test('#2792 西坡小径与东营支路保留连续地面', () => {
  // 在 city-base-v2 原图上沿支路描点，西坡和东营的细路宽约 14 个源像素。
  const branches: TerrainPath[] = [
    [[225, 331], [348, 337], [429, 354], [484, 382], [531, 429], [587, 451], [773, 494], [900, 510]],
    [[103, 535], [254, 511], [354, 473], [530, 430]],
    [[254, 511], [311, 545], [401, 585], [525, 623], [639, 632], [747, 667]],
    [[801, 625], [880, 640], [1038, 679], [1131, 685], [1233, 715], [1390, 759]],
    [[947, 413], [1031, 389], [1143, 370], [1199, 325]],
    [[984, 454], [1130, 469], [1323, 501], [1392, 515]],
    [[430, 354], [482, 334], [547, 301]],
  ]
  const blocked = SCENE_ANCHORS.filter(a => branches.some(path =>
    obstructs(path, 7, a.x, a.y, a.footprintWidth, a.footprintDepth)))
  assert.ok(obstructs(branches[2]!, 7, 402, 390, 56, 28), '原西营学院脚印压住支路')
  assert.deepEqual(blocked.map(a => a.anchorId), [])
})

test('#2792 三组旧城存档的近邻须留出建筑主体与入口', () => {
  // 按服务端 (gridX, gridY) 读取，避免将按行排列的 anchorId 与存档坐标颠倒。
  const layouts = [
    ['00', '41', '40', '20', '01', '21', '22', '42', '02', '04', '43', '03', '24', '23'],
    ['11', '12', '53', '54', '52', '51', '13', '32', '14', '31', '55', '34', '35', '15'],
    ['10', '11', '12', '13', '32', '25', '43', '24', '44', '31', '50', '30', '05', '45'],
  ]
  for (const cells of layouts) {
    const buildings = SCENE_ANCHORS.filter(row => cells.includes(String(row.gridX) + row.gridY))
    assert.equal(buildings.length, cells.length)
    for (const [i, a] of buildings.entries()) {
      for (const b of buildings.slice(i + 1)) {
        // 普通楼可见宽约 80、纵深约 60，另给基座下的铭牌保留一行空间。
        assert.ok(Math.abs(a.x - b.x) >= 84 || Math.abs(a.y - b.y) >= 82,
          '相邻楼体覆盖入口 ' + a.anchorId + ' / ' + b.anchorId)
      }
    }
  }
})
