/**
 * 职责：在真实城景量默认构图、镜头边界、逐步缩放与刷新后的焦点。
 * 同一相机核对主堡朝向、楼体和旗塔、可见铭牌的热区、绘制顺序和 HUD 遮挡。
 * 依赖：`client/build/web-mobile` 产物 + 一台本轮自己的 dev 后端（`BACKEND_ORIGIN`）+ Playwright。
 *
 * <p>缩放倍数与步长从 `CityPanelView.ts` 现读（不在量具里抄第二份）；
 * 点击走**真鼠标坐标**（共用相机往返 + 引擎 hitTest），不是 `emit` —— 这一格要验的正是"玩家点得到"。
 *
 * 退出码：0 全绿；1 判据失败；2 前置不满足。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'
import { clickNodeViaCocos, resolveCocosClickPoint } from './lib/cocos-click.mjs'
import { observeNameplateIntersections, runCityHudEdgeMatrix } from './lib/city-hud-edge-evidence.mjs'
import { runCityQueueMatrix } from './lib/city-queue-runtime-evidence.mjs'

const ROOT = 'client/build/web-mobile'
const BACKEND = process.env.BACKEND_ORIGIN ?? 'http://localhost:8080'
const PORT = Number(process.env.CITY_ZOOM_PORT ?? 8305)
const OUT = process.env.CITY_ZOOM_SHOT_OUT ?? 'client/build/city-zoom-verify'
const VIEW_SOURCE = 'client/assets/scripts/scene/CityPanelView.ts'
/** 可接续同一后端上 full-city 刚养好的真实账号。追加边缘相在自有号真实暂停升级后取消并核对建筑集合恢复。 */
const EXPECT_BUILDINGS = Number(process.env.CITY_ZOOM_EXPECT_BUILDINGS ?? 1)
/** 主堡的显示名（`contract/config/building.json` 里 main_city 那一行）。认名字不认坐标：格子位置由服务端下发。 */
const KEEP_NAME = '主城'

if (!existsSync(path.resolve(process.cwd(), ROOT, 'index.html'))) {
  console.error('[city-zoom][前置] 产物不存在（先跑 scripts/build-webmobile.sh）')
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

const source = readFileSync(VIEW_SOURCE, 'utf8')
const constant = (name) => Number((source.match(new RegExp(`const ${name} = ([0-9.]+)`)) ?? [])[1])
const ZOOM_MIN = constant('CITY_ZOOM_MIN')
const ZOOM_MAX = constant('CITY_ZOOM_MAX')
const ZOOM_DEFAULT = constant('CITY_ZOOM_DEFAULT')
const ZOOM_MID = constant('CITY_ZOOM_MID_VIEW')
const ZOOM_STEP = constant('CITY_ZOOM_STEP')
if (![ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT, ZOOM_MID, ZOOM_STEP].every(Number.isFinite)
  || ZOOM_STEP <= 0 || !(0 < ZOOM_MIN && ZOOM_MIN < ZOOM_MID && ZOOM_MID < ZOOM_DEFAULT && ZOOM_DEFAULT <= ZOOM_MAX)) {
  console.error(`[city-zoom][前置] 从 ${VIEW_SOURCE} 读不到缩放常量`)
  process.exit(2)
}
const WALL_ASSET_ID = JSON.parse(readFileSync('client/assets/resources/ui/generated/buildings/building-wall-v1.png.meta', 'utf8')).uuid
const ZOOM_EPSILON = 1e-4
const clampZoom = value => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, value))
const expectedDefaultZoom = ({ height, referenceStage }) => {
  if (height <= 360) return ZOOM_MIN
  if (referenceStage) return ZOOM_MIN + (ZOOM_MID - ZOOM_MIN) * Math.min(1, (height - 360) / 180)
  return height <= 640 ? ZOOM_MID : ZOOM_DEFAULT
}

if (!Number.isInteger(EXPECT_BUILDINGS) || EXPECT_BUILDINGS < 1) {
  console.error('[city-zoom][前置] CITY_ZOOM_EXPECT_BUILDINGS 必须是正整数')
  process.exit(2)
}

const deviceId = process.env.CITY_ZOOM_DEVICE ?? `city-zoom-${Date.now()}`
const init = await fetch(`${BACKEND}/player/init`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    requestId: `city-zoom-${Date.now()}`, deviceId, nickName: '镜头探针',
    clientTime: Date.now(), wxCode: '',
  }),
}).then((response) => response.json())
if (init.code !== 0) {
  console.error(`[city-zoom][前置] 建号失败：${JSON.stringify(init)}`)
  process.exit(2)
}

// /player/init 每次都会推进 lastLoginAt。连着刷新二十次也凑不出一个完整的离线窗口。
// 在第一次浏览器登录前按服务端下发的门槛真实等待，后面仍须命中并关闭实际弹窗。
const minIdle = init.data?.offlineReport?.minIdleMinutes
const waitMs = minIdle * 60_000
if (typeof init.data?.playerId !== 'string' || !init.data.playerId.trim() || !Number.isSafeInteger(init.data.serverNow)
    || !Number.isSafeInteger(minIdle) || minIdle < 0 || waitMs > 0x7fffffff) {
  console.error('[city-zoom][前置] 缺少登录身份、服务端时间或可用的离线汇总时长')
  process.exit(2)
}
console.log('[city-zoom] 等待首轮同号重入，服务端离线门槛（分钟）', minIdle)
await delay(waitMs)

const preview = await startPreviewServer({ root: ROOT, backend: BACKEND, port: PORT })
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.addInitScript((value) => localStorage.setItem('ironoath.deviceId', value), deviceId)
const page = await context.newPage()
// 只在真实后端入口监听首个登录响应。离线夹具复用下方的场景操作，不发起登录取证。
const firstLogin = page.waitForResponse(response => response.request().method() === 'POST'
  && new URL(response.url()).pathname === '/player/init').then(async response => {
  const { code, data } = await response.json()
  const report = data?.offlineReport
  return {
    samePlayer: response.ok() && code === 0 && data?.playerId === init.data.playerId,
    sameLoginWindow: report?.previousLoginAt === init.data.serverNow,
    minIdleMinutes: report?.minIdleMinutes,
    minItems: report?.minItems,
    idleMs: Number.isSafeInteger(report?.previousLoginAt) && Number.isSafeInteger(data.serverNow)
      ? data.serverNow - report.previousLoginAt : null,
  }
}).catch(error => ({ error: error.name }))

const errors = []
page.on('pageerror', (error) => errors.push(error.message))
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`)
})

const url = new URL(`${preview.origin}/`)
url.searchParams.set('panel', 'city')
const modalExitEvidence = []
const openCity = async ({ dismissOfflineReport = true } = {}) => {
  await page.goto(url.toString(), { waitUntil: 'networkidle' })
  await page.waitForFunction(() => window.cc?.director?.getScene?.() != null, null, { timeout: 25_000 })
    .catch(() => {})
  await page.waitForTimeout(3000)
  await hideGuideOverlay(page)
  await page.evaluate(() => {
    const scene = window.cc.director.getScene()
    const visit = node => {
      if (node.name === 'giftPopup' && node.activeInHierarchy) node.getComponent('GiftPopupView')?.hide()
      for (const child of node.children) visit(child)
    }
    visit(scene)
  })
  await page.waitForTimeout(180)
  // 同号重载可能出现真实离线汇总。先点玩家出口并核对收起，再验城景输入。
  const offlineReportHidden = () => {
    const visible = node => {
      if (!node?.activeInHierarchy) return false
      if (node.name === 'OfflineReport') return true
      return (node.children ?? []).some(visible)
    }
    return !visible(window.cc.director.getScene())
  }
  const modalExit = { navigation: modalExitEvidence.length + 1, viewport: page.viewportSize(),
    dismissOfflineReport, beforeVisible: !(await page.evaluate(offlineReportHidden)),
    point: null, afterVisible: null }
  modalExitEvidence.push(modalExit)
  if (dismissOfflineReport && modalExit.beforeVisible) {
    modalExit.point = await clickNodeViaCocos(page, { name: '离线汇总知道了', within: 'OfflineReport' })
    if (modalExit.point.clicked !== true) {
      throw new Error(`离线汇总关闭点未通过引擎命中自检：${modalExit.point.reason ?? 'unknown'}`)
    }
    await page.waitForFunction(offlineReportHidden, null, { timeout: 5000 })
    await hideGuideOverlay(page)
  }
  modalExit.afterVisible = !(await page.evaluate(offlineReportHidden))
}
await openCity()

/**
 * 读镜头与 36 格。
 *
 * 视口边界采用舞台设计坐标。HUD、楼体与铭牌均另用真实相机投影到 CSS 像素。
 */
const readView = (options = {}) => page.evaluate(({ keepName, moveResourcePlate, moveNonMainCaptionToResource }) => {
  const scene = window.cc.director.getScene()
  const game = scene.getChildByName('Canvas')?.getChildByName('Game') ?? null
  const city = game?.children.find((child) => child.name === 'city') ?? null
  const cityView = scene.getComponentInChildren('CityPanelView')
  const refsByTile = new Map((cityView?.gridTiles ?? []).map(tile => [tile.node.name, tile]))
  const find = (root, name) => {
    let out = null
    const walk = (n) => {
      if (out !== null) return
      if (n.name === name) { out = n; return }
      for (const c of n.children) walk(c)
    }
    if (root !== null) walk(root)
    return out
  }
  const stage = find(city, 'CityStage')
  const grid = find(city, 'CityGrid')
  if (stage === null || grid === null) return { found: false, stage: stage !== null, grid: grid !== null }
  const visible = window.cc.view.getVisibleSize()
  const zoom = stage.scale.x
  const stageX = stage.position.x
  const stageY = stage.position.y
  const panelX = (lx) => stageX + lx * zoom
  const panelY = (ly) => stageY + ly * zoom
  const inside = (lx, ly) => Math.abs(panelX(lx)) <= visible.width / 2 + 2
    && Math.abs(panelY(ly)) <= visible.height / 2 + 2
  const tiles = []
  // 统一后绘制层与移父节点负控都读取生产ref指向的同一颗真实文字节点。
  const nameNode = tile => refsByTile.get(tile.name)?.nameLabel?.node ?? null
  for (const tile of grid.children) {
    if (!tile.name.startsWith('Grid-')) continue
    const label = nameNode(tile)?.getComponent('cc.Label') ?? null
    tiles.push({
      name: label === null ? '' : String(label.string),
      inside: inside(tile.position.x, tile.position.y),
      panelX: panelX(tile.position.x),
      panelY: panelY(tile.position.y),
    })
  }
  const keep = tiles.find((tile) => tile.name === keepName) ?? null
  const keepNode = keep === null ? null : grid.children
    .find((tile) => tile.name.startsWith('Grid-')
      && String(nameNode(tile)?.getComponent('cc.Label')?.string ?? '') === keepName)
  const keepIcon = keepNode?.getChildByName('BuildingIcon') ?? null
  const keepSprite = keepIcon?.getComponent('cc.Sprite') ?? null
  const keepBox = keepIcon?.getComponent('cc.UITransform') ?? null
  // 主堡正稿翻转后 x 方向有符号，左右边界要按实际变换后的两端重排。
  const keepCenterLocal = keepNode && keepIcon && keepBox ? {
    x: keepNode.position.x + keepIcon.position.x + (0.5 - keepBox.anchorX) * keepBox.width * keepIcon.scale.x,
    y: keepNode.position.y + keepIcon.position.y + (0.5 - keepBox.anchorY) * keepBox.height * keepIcon.scale.y,
  } : null
  const keepBounds = keepCenterLocal && keepBox ? {
    left: panelX(keepCenterLocal.x - Math.abs(keepBox.width * keepIcon.scale.x) / 2),
    right: panelX(keepCenterLocal.x + Math.abs(keepBox.width * keepIcon.scale.x) / 2),
    bottom: panelY(keepCenterLocal.y - Math.abs(keepBox.height * keepIcon.scale.y) / 2),
    top: panelY(keepCenterLocal.y + Math.abs(keepBox.height * keepIcon.scale.y) / 2),
  } : null
  let ancestorOpacity = true
  for (let ancestor = keepIcon; ancestor; ancestor = ancestor.parent) {
    if (ancestor.getComponent('cc.UIOpacity')?.opacity === 0) ancestorOpacity = false
  }
  const keepDrawable = keepIcon !== null && keepIcon.activeInHierarchy && keepSprite?.enabled === true
    && keepSprite.spriteFrame?.name === 'building-main-city-v1' && keepIcon._uiProps?.uiComp === keepSprite
    && keepSprite.color.a > 0 && ancestorOpacity && scene.getComponentsInChildren('cc.Camera')
      .some(camera => camera.enabled && camera.node.activeInHierarchy && (camera.visibility & keepIcon.layer) !== 0)
  const cameras = scene.getComponentsInChildren('cc.Camera')
  const canvas = document.querySelector('canvas')?.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  // 脚面比必须取正在运行的生产模块；不把十五张图的 alpha 几何再抄进量具。
  const artFamilyEntry = typeof window.System?.entries === 'function'
    ? Array.from(window.System.entries()).find(([key, module]) => /(?:^|\/)ArtFamilies\.ts(?:$|\?)/.test(key)
      && typeof module?.buildingArtFootRatio === 'function') : undefined
  const artFamilies = artFamilyEntry?.[1] ?? null
  const platesByTile = new Map((cityView?.gridTiles ?? []).map(tile => [tile.node.name, tile.plate]))
  const rowsByPlate = new Map((cityView?.panel?.rows ?? []).map(row => [`${row.gridX}:${row.gridY}`, row]))
  const expectedBuildings = (cityView?.panel?.rows ?? [])
    .filter(row => row.level > 0 || row.upgrading || row.paused || row.collectable).map(row => {
      const tile = (cityView?.gridTiles ?? []).find(tile => tile.plate.gridX === row.gridX && tile.plate.gridY === row.gridY)
      const name = typeof row.name === 'string' ? row.name.trim() : ''
      return { tile: tile?.node.name ?? null, id: row.id, configId: row.configId, gridX: row.gridX, gridY: row.gridY,
        name: name !== '' && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) ? name : '未知建筑', level: `${row.level}级` }
    })
  const cameraFor = (node) => cameras.find(camera => camera.enabled && camera.node.activeInHierarchy
    && (camera.visibility & node.layer) !== 0) ?? null
  const drawable = (node, component) => {
    if (!node?.activeInHierarchy || !component?.enabled || node._uiProps?.uiComp !== component
      || cameraFor(node) === null) return false
    for (let ancestor = node; ancestor; ancestor = ancestor.parent) {
      if (ancestor.getComponent('cc.UIOpacity')?.opacity === 0) return false
    }
    return true
  }
  const screenPoint = (node, x = 0, y = 0) => {
    const box = node?.getComponent('cc.UITransform') ?? null
    const camera = node == null ? null : cameraFor(node)
    if (box === null || camera === null || canvas === undefined || canvas.width <= 0 || canvas.height <= 0) return null
    const world = box.convertToWorldSpaceAR(new window.cc.Vec3(x, y, 0))
    const p = camera.worldToScreen(new window.cc.Vec3(world.x, world.y, world.z))
    const back = camera.screenToWorld(new window.cc.Vec3(p.x, p.y, p.z))
    const roundTripDrift = Math.max(Math.abs(back.x - world.x), Math.abs(back.y - world.y))
    // 与仓库 cocos-click 同口径：引擎点按 dpr 回到 CSS 像素，不除设计空间尺寸。
    return { x: canvas.left + p.x / dpr, y: canvas.top + canvas.height - p.y / dpr, roundTripDrift }
  }
  // UITransform 的四角经实际相机投影到浏览器像素，名字与框是否跟随由读数判定。
  const screenBox = (node, localMargin = 0) => {
    const box = node?.getComponent('cc.UITransform') ?? null
    if (box === null) return null
    const project = (x, y) => screenPoint(node, x, y)
    const points = [project(-box.anchorX * box.width - localMargin, -box.anchorY * box.height - localMargin),
      project((1 - box.anchorX) * box.width + localMargin, -box.anchorY * box.height - localMargin),
      project(-box.anchorX * box.width - localMargin, (1 - box.anchorY) * box.height + localMargin),
      project((1 - box.anchorX) * box.width + localMargin, (1 - box.anchorY) * box.height + localMargin)]
    if (points.some(point => point === null)) return null
    const xs = points.map(p => p.x)
    const ys = points.map(p => p.y)
    const left = Math.min(...xs), right = Math.max(...xs)
    const top = Math.min(...ys), bottom = Math.max(...ys)
    const origin = project(0, 0)
    return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top,
      origin, points, verified: [...points, origin].every(point => Number.isFinite(point.roundTripDrift)
        && point.roundTripDrift <= 0.5) }
  }
  const renderOrders = new Map()
  const recordOrder = (node, siblings = []) => {
    renderOrders.set(node, { index: renderOrders.size, siblings, camera: cameraFor(node)?.node.uuid ?? null })
    node.children.forEach((child, index) => recordOrder(child, [...siblings, index]))
  }
  if (city) recordOrder(city)
  // Keep every measured descendant. Full controls include their actual root hitbox and visible descendants.
  const measuredSubtree = (root) => {
    const parts = []
    const visit = node => {
      const label = node.getComponent('cc.Label')
      const sprite = node.getComponent('cc.Sprite')
      const graphics = node.getComponent('cc.Graphics')
      const component = label ?? sprite ?? graphics
      const visibleInk = label ? label.color.a > 0 && label.string !== ''
        : sprite ? sprite.color.a > 0 && !!sprite.spriteFrame
          : graphics ? graphics.fillColor.a > 0 || graphics.strokeColor.a > 0 : false
      if (node === root || (drawable(node, component) && visibleInk)) {
        const margin = graphics && graphics.strokeColor.a > 0 ? Math.max(0, graphics.lineWidth / 2) : 0
        parts.push({ name: node.name, uuid: node.uuid, parentUuid: node.parent?.uuid ?? null,
          active: node.activeInHierarchy === true, drawable: drawable(node, component) && visibleInk,
          component: label ? 'Label' : sprite ? 'Sprite' : graphics ? 'Graphics' : null,
          text: label ? String(label.string ?? '') : null, box: screenBox(node),
          outerBox: screenBox(node, margin), localStrokeMargin: margin,
          renderOrder: renderOrders.get(node) ?? null })
      }
      for (const child of node.children ?? []) visit(child)
    }
    if (root) visit(root)
    return parts
  }
  const reference = stage.getChildByName('CityReferenceScene')
  const referenceSprite = reference?.getComponent('cc.Sprite')
  const referenceBox = reference?.getComponent('cc.UITransform')
  const resourcePlate = find(city, 'ResourcePlate')
  const resourcePlateRight = find(city, 'ResourcePlateRight')
  // 非主堡负控只移动真实框/名字/等级，移动与相机投影在同轮读取，避免生产刷新抢先还原。
  let resourceCaptionNegative = null
  if (moveNonMainCaptionToResource) {
    const row = (cityView?.panel?.rows ?? []).find(row => row.configId !== 'main_city' && row.level > 0)
    const refs = row ? cityView.gridTiles.find(tile => tile.plate.gridX === row.gridX && tile.plate.gridY === row.gridY) : null
    const anchorBox = refs?.labelAnchor?.getComponent('cc.UITransform') ?? null
    const plateBox = resourcePlate?.getComponent('cc.UITransform') ?? null
    const frameBox = refs?.nameplate?.getComponent('cc.UITransform') ?? null
    const nodes = [refs?.nameplate, refs?.nameLabel?.node, refs?.levelLabel?.node]
    if (anchorBox && plateBox && frameBox && nodes.every(node => node?.activeInHierarchy)
      && drawable(resourcePlate, resourcePlate.getComponent('cc.Graphics'))) {
      const destination = anchorBox.convertToNodeSpaceAR(plateBox.convertToWorldSpaceAR(new window.cc.Vec3(
        (0.5 - plateBox.anchorX) * plateBox.width, (0.5 - plateBox.anchorY) * plateBox.height, 0)))
      const dx = destination.x - refs.nameplate.position.x - (0.5 - frameBox.anchorX) * frameBox.width
      const dy = destination.y - refs.nameplate.position.y - (0.5 - frameBox.anchorY) * frameBox.height
      if ([dx, dy].every(Number.isFinite)) {
        globalThis.__cityZoomResourceCaptionRestore = nodes.map(node => ({ node, position: node.position.clone() }))
        for (const node of nodes) node.setPosition(new window.cc.Vec3(node.position.x + dx, node.position.y + dy, node.position.z))
        resourceCaptionNegative = { tile: refs.node.name, id: row.id, configId: row.configId }
      }
    }
  }
  const readTower = node => {
    const sprite = node.getComponent('cc.Sprite')
    const frame = sprite?.spriteFrame
    const rect = frame?.rect
    const original = frame?.original ?? frame?._original
    const texture = original ? original._texture : frame?.texture
    return { name: node.name, parent: node.parent?.name, box: screenBox(node), order: renderOrders.get(node),
      drawable: drawable(node, sprite) && !!frame?.texture && sprite.color.a === 255 && !frame.rotated
        && node.angle === 0 && node.scale.x > 0 && node.scale.y > 0,
      crop: rect ? [original ? original._x : rect.x, original ? original._y : rect.y, rect.width, rect.height] : null,
      size: frame ? [frame.originalSize.width, frame.originalSize.height] : null,
      textureId: texture?.image?.uuid || texture?.image?._uuid || texture?.uuid || texture?._uuid || null }
  }
  const buildings = grid.children.filter(tile => /^Grid-\d+$/.test(tile.name)).flatMap(tile => {
    const icon = tile.getChildByName('BuildingIcon')
    const sprite = icon?.getComponent('cc.Sprite') ?? null
    const iconDrawn = drawable(icon, sprite) && !!sprite.spriteFrame && sprite.color.a > 0
    const towers = tile.children.filter(child => child.name.startsWith('GateTower')).map(readTower)
    const refs = refsByTile.get(tile.name)
    const anchor = refs?.labelAnchor
    const frame = refs?.nameplate ?? null
    const name = nameNode(tile)
    const level = refs?.levelLabel?.node ?? null
    const nameLabel = name?.getComponent('cc.Label') ?? null
    const levelLabel = level?.getComponent('cc.Label') ?? null
    const plate = platesByTile.get(tile.name)
    const row = plate ? rowsByPlate.get(`${plate.gridX}:${plate.gridY}`) : undefined
    const gate = cityView?.referenceStage === true && row?.configId === 'wall'
      && (row.level > 0 || row.upgrading || row.paused || row.collectable)
    if (!gate && !iconDrawn && !towers.length) return []
    const iconBox = icon?.getComponent('cc.UITransform')
    const footRatio = row && artFamilies && !gate ? artFamilies.buildingArtFootRatio(row.configId) : Number.NaN
    const expectedFrame = row && artFamilies ? artFamilies.FAMILY_ASSETS?.building?.[row.configId]?.split('/').at(-1) : null
    const entityFootLocalY = iconBox && Number.isFinite(footRatio) ? iconBox.height * (footRatio - iconBox.anchorY) : Number.NaN
    // 门洞中央是石板路。城墙的落点来自参考构图，双塔各量自己的真实绘制盒。
    const sceneScale = Math.max(visible.width / 1000, visible.height / 625)
    const foot = gate ? screenPoint(grid, (321 - 500) * sceneScale, (312.5 - 495.5) * sceneScale)
      : Number.isFinite(entityFootLocalY) ? screenPoint(icon, 0, entityFootLocalY) : null
    const base = screenPoint(tile)
    const footDistance = foot && base ? Math.hypot(foot.x - base.x, foot.y - base.y) : null
    const footGeometryValid = footDistance !== null && footDistance <= 0.5 && (gate
      ? !icon?.active && towers.length === 2 && towers.every(tower => tower.drawable)
      : iconDrawn && Number.isFinite(footRatio) && footRatio >= 0 && footRatio <= 1
        && sprite.trim === false && expectedFrame === sprite.spriteFrame.name)
    const adjustment = cityView?.cameraCaptions?.find(entry => entry.anchor === anchor)
    return [{ tile: tile.name, id: row?.id ?? null, configId: row?.configId ?? null, name: String(nameLabel?.string ?? ''),
      level: String(levelLabel?.string ?? ''), art: sprite?.spriteFrame?.name ?? null, gate, towers,
      iconActive: icon?.activeInHierarchy === true, iconScaleX: icon?.scale.x, iconScaleY: icon?.scale.y,
      localBase: { x: tile.position.x, y: tile.position.y },
      foot, base, footGeometryValid, footVerified: foot !== null && base !== null
        && Number.isFinite(foot.roundTripDrift) && foot.roundTripDrift <= 0.5
        && Number.isFinite(base.roundTripDrift) && base.roundTripDrift <= 0.5,
      footMetadata: { configId: row?.configId ?? null, expectedFrame, footRatio: Number.isFinite(footRatio) ? footRatio : null,
        trim: sprite?.trim, anchorY: iconBox?.anchorY ?? null, entityFootLocalY: Number.isFinite(entityFootLocalY) ? entityFootLocalY : null,
        footDistance },
      frame: screenBox(frame), nameBox: screenBox(name), levelBox: screenBox(level),
      iconBox: iconDrawn ? screenBox(icon) : null,
      caption: anchor ? { active: anchor.activeInHierarchy, hiddenByCamera: adjustment?.position === null,
        anchor: screenPoint(anchor), hitBox: screenBox(anchor), localX: anchor.position.x, localY: anchor.position.y,
        scaleX: anchor.scale.x, scaleY: anchor.scale.y,
        projected: screenPoint(grid, anchor.position.x, anchor.position.y) } : null,
      captionNodes: measuredSubtree(anchor ?? null),
      renderOrder: { icon: iconDrawn ? renderOrders.get(icon) : null, frame: renderOrders.get(frame),
        nameBox: renderOrders.get(name), levelBox: renderOrders.get(level) },
      frameDrawable: drawable(frame, frame?.getComponent('cc.Graphics')),
      nameDrawable: drawable(name, nameLabel) && nameLabel.color.a > 0 && nameLabel.string !== '',
      levelDrawable: drawable(level, levelLabel) && levelLabel.color.a > 0 && levelLabel.string !== '' }]
  })
  // HUD 与建筑使用同一真实相机口径；登记绘制不代表没有被后绘制的操作栏盖住。
  const selectedRow = cityView?.panel?.rows?.find(row => row.id === cityView.selectedId)
  const selectionBar = find(city, 'SelectionBar')
  const selectionBackground = selectionBar?.getChildByName('SelectionBarBackground') ?? null
  const resourcePanel = node => {
    const graphics = node?.getComponent('cc.Graphics')
    return { name: node.name, box: screenBox(node), backgroundMetadata: graphics != null,
      drawable: drawable(node, graphics) && graphics.fillColor.a > 0, renderOrder: renderOrders.get(node) }
  }
  // 负控移动和几何读取在同一浏览器轮次完成，避免秒级生产重画先对移动后的HUD重新取景。
  let resourceNegativePosition = null
  if (moveResourcePlate && resourcePlate && keepIcon && keepBox) {
    const parentBox = resourcePlate.parent?.getComponent('cc.UITransform')
    if (parentBox) {
      resourceNegativePosition = { x: resourcePlate.position.x, y: resourcePlate.position.y, z: resourcePlate.position.z }
      const center = keepBox.convertToWorldSpaceAR(new window.cc.Vec3((0.5 - keepBox.anchorX) * keepBox.width,
        (0.5 - keepBox.anchorY) * keepBox.height, 0))
      resourcePlate.setPosition(parentBox.convertToNodeSpaceAR(center))
    }
  }
  const hudControl = name => {
    const node = find(city, name)
    const component = node?.getComponent('cc.Sprite') ?? node?.getComponent('cc.Graphics') ?? null
    const parts = measuredSubtree(node)
    const boxes = parts.map(part => part.outerBox ?? part.box)
    const complete = boxes.length > 0 && boxes.every(box => box?.verified === true
      && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0)
    let fullBox = null
    if (complete) {
      const left = Math.min(...boxes.map(box => box.x - box.width / 2))
      const right = Math.max(...boxes.map(box => box.x + box.width / 2))
      const top = Math.min(...boxes.map(box => box.y - box.height / 2))
      const bottom = Math.max(...boxes.map(box => box.y + box.height / 2))
      fullBox = { x: (left + right) / 2, y: (top + bottom) / 2,
        width: right - left, height: bottom - top, verified: true }
    }
    return { name, uuid: node?.uuid ?? null, active: node?.activeInHierarchy === true, renderOrder: renderOrders.get(node),
      box: screenBox(node), drawable: drawable(node, component), parts, fullBox,
      caption: String(node?.getChildByName('Caption')?.getComponent('cc.Label')?.string ?? '') }
  }
  const guideBubble = find(scene, 'GuideBubble')
  const giftPopup = find(scene, 'giftPopup')
  const hudLabel = (name) => {
    const node = find(city, name)
    const label = node?.getComponent('cc.Label') ?? null
    return { name, renderOrder: renderOrders.get(node), box: screenBox(node), drawable: drawable(node, label) && label.color.a > 0 && label.string !== '',
      text: String(label?.string ?? '') }
  }
  return {
    found: true,
    width: visible.width, height: visible.height,
    terrainWidth: cityView?.terrainWidth, terrainHeight: cityView?.terrainHeight,
    referenceStage: cityView?.referenceStage, viewAdjusted: cityView?.viewAdjusted,
    safeInsets: cityView?.safeInsets,
    reference: { drawable: drawable(reference, referenceSprite) && !!referenceSprite.spriteFrame && referenceSprite.color.a > 0,
      width: referenceBox?.width, height: referenceBox?.height },
    gridCenter: screenPoint(grid),
    zoom: Number(zoom.toFixed(4)), stageScaleY: stage.scale.y,
    stageX: Number(stageX.toFixed(2)),
    stageY: Number(stageY.toFixed(2)),
    tileCount: tiles.length,
    insideCount: tiles.filter((tile) => tile.inside).length,
    keepPanel: keep === null ? null : { x: keep.panelX, y: keep.panelY },
    /** 主堡那一格的**舞台本地坐标**：夹取上限算不算得对，要靠它自己复算一遍。 */
    keepLocal: keepNode === null ? null
      : { x: Number(keepNode.position.x.toFixed(2)), y: Number(keepNode.position.y.toFixed(2)) },
    keepCenterLocal,
    keepBounds,
    keepDrawable,
    keepScreenBox: screenBox(keepIcon),
    resourceNegativePosition,
    resourceCaptionNegative,
    // 与screenBox同为浏览器CSS像素，屏内集合不能用设计分辨率或建筑脚点代替。
    screenViewport: canvas ? { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2,
      width: canvas.width, height: canvas.height, verified: canvas.width > 0 && canvas.height > 0 } : null,
    giftPopup: { present: giftPopup !== null, active: giftPopup?.activeInHierarchy === true },
    hud: { selectionBar: { name: 'SelectionBar', box: screenBox(selectionBar), renderOrder: renderOrders.get(selectionBackground),
       backgroundMetadata: selectionBackground?.getComponent('cc.Graphics') != null,
       drawable: drawable(selectionBackground, selectionBackground?.getComponent('cc.Graphics') ?? null) },
      header: hudLabel('Header'), queue: hudLabel('Queue'),
      message: hudLabel('Message'), overflow: hudLabel('ResourceOverflow'),
      nav: { name: 'NavBar', box: screenBox(find(scene, 'NavBar')), drawable: find(scene, 'NavBar')?.activeInHierarchy === true },
      resourcePlate: resourcePlate ? resourcePanel(resourcePlate) : null,
      resourcePlateRight: resourcePlateRight ? resourcePanel(resourcePlateRight) : null,
      collect: hudControl('CollectAllButton'), tech: hudControl('TechOpenButton'),
      build: hudControl('DetailBuildButton'),
      resourcesExpanded: cityView?.resourcesExpanded,
      resources: (cityView?.resourceLabels ?? []).map(label => ({ text: String(label.string),
        box: screenBox(label.node), drawable: drawable(label.node, label) && label.color.a > 0 && label.string !== '' })),
      expectedResources: (cityView?.panel?.resourceLines ?? []).slice(0, 6).map(line => line.text),
      resourceToggle: hudControl('ResourceToggleButton'), returnMain: hudControl('ReturnMainCityButton'),
      edgeControls: Object.fromEntries(['DetailCancelButton', 'ZoomOutButton', 'ZoomInButton']
        .map(name => [name, hudControl(name)])),
      guide: { box: screenBox(guideBubble), active: guideBubble?.activeInHierarchy === true } },
    identity: { documentTimeOrigin: performance.timeOrigin, cityUuid: city?.uuid, cardUuid: cityView?.card?.uuid },
    buildState: { optionIds: (cityView?.panel?.buildOptions ?? []).map(option => option.configId),
      pickerActive: cityView?.buildPicker?.node?.activeInHierarchy === true,
      pickerOptionIds: (cityView?.buildPicker?.options ?? []).map(option => option.id),
      pickerCancelUuid: cityView?.buildPicker?.node?.getChildByName('ChoiceCancel')?.uuid ?? null,
      emptyTiles: (cityView?.gridTiles ?? []).filter(tile => !(cityView?.panel?.rows ?? []).some(row =>
        row.gridX === tile.plate.gridX && row.gridY === tile.plate.gridY)).map(tile => ({
          name: tile.node.name, gridX: tile.plate.gridX, gridY: tile.plate.gridY })) },
    selectionState: { selectedId: cityView?.selectedId ?? null, buildMode: cityView?.buildMode,
      selectedRow: selectedRow ? { id: selectedRow.id, configId: selectedRow.configId, level: selectedRow.level,
        paused: selectedRow.paused, upgrading: selectedRow.upgrading, collectable: selectedRow.collectable } : null,
      barActive: selectionBar?.active, backgroundActive: selectionBackground?.active,
      title: cityView?.selectedTitle?.string, titleActive: cityView?.selectedTitle?.node.active,
      status: cityView?.selectedStatus?.string, statusActive: cityView?.selectedStatus?.node.active,
      buttons: Array.from(cityView?.actionButtons ?? []).map(([node]) => ({ name: node.name, active: node.active })) },
    buildings,
    expectedBuildings,
    buildingDataReady: Array.isArray(cityView?.panel?.rows) && (cityView?.gridTiles?.length ?? 0) > 0,
    buildingFootSource: artFamilyEntry?.[0] ?? null,
    viewport: { width: visible.width, height: visible.height },
  }
}, { keepName: KEEP_NAME, moveResourcePlate: options.moveResourcePlate === true,
  moveNonMainCaptionToResource: options.moveNonMainCaptionToResource === true })

const nameplateOverlapEvidence = []
const captureScreenshot = async (options) => {
  const snapshot = await readView()
  nameplateOverlapEvidence.push({ screenshot: path.basename(options.path),
    ordinal: nameplateOverlapEvidence.length + 1, observedAt: Date.now(),
    ...observeNameplateIntersections(snapshot) })
  return page.screenshot(options)
}

/** 真鼠标点 HUD 键，坐标由仓库共用的相机往返/引擎 hitTest 验证。 */
const tapNode = async (name) => {
  await hideGuideOverlay(page, 120)
  const point = await clickNodeViaCocos(page, { name, within: 'city' })
  if (point.clicked !== true) return false
  await page.waitForTimeout(220)
  return true
}

let failed = 0
const report = (label, ok, detail) => {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail === undefined ? '' : `：${detail}`}`)
}
const near = (actual, expected, slack = 0.02) => Math.abs(actual - expected) <= slack

/** 以本轮面板生产行与实际 plate 配对，校验每一栋楼的名字/等级，不用“至少 N 栋”替代覆盖。 */
const buildingSourceFailures = (snapshot) => {
  if (!snapshot.buildingDataReady || snapshot.expectedBuildings.length === 0) return ['生产城建行或格位元数据缺失']
  const failures = []
  const expected = snapshot.expectedBuildings
  const live = new Map(snapshot.buildings.map(building => [building.tile, building]))
  if (expected.length !== snapshot.buildings.length || live.size !== snapshot.buildings.length
    || new Set(expected.map(building => building.tile)).size !== expected.length) failures.push('生产城建集合与真实建筑格位未一一覆盖')
  for (const row of expected) {
    const building = live.get(row.tile)
    if (!row.tile || !building) { failures.push(`${row.configId}: 生产建筑缺少真实绘制格位`); continue }
    if (!row.id || building.id !== row.id || building.configId !== row.configId || building.name !== row.name || building.level !== row.level) {
      failures.push(`${row.tile}: 名字/等级未对应生产行（${building.name} ${building.level}，应为${row.name} ${row.level}）`)
    }
  }
  return failures
}

const validBox = box => box?.verified === true
  && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0
const overlaps = (...boxes) => Math.min(...boxes.map(box => box.x + box.width / 2))
  > Math.max(...boxes.map(box => box.x - box.width / 2))
  && Math.min(...boxes.map(box => box.y + box.height / 2))
  > Math.max(...boxes.map(box => box.y - box.height / 2))

const captionParts = [['frame', 'frameDrawable'], ['nameBox', 'nameDrawable'], ['levelBox', 'levelDrawable']]
const resourcePanels = snapshot => [snapshot.hud?.resourcePlate, snapshot.hud?.resourcePlateRight].filter(Boolean)
const contained = (box, viewport) => validBox(box) && validBox(viewport)
  && Math.abs(box.x - viewport.x) + box.width / 2 <= viewport.width / 2 + 0.5
  && Math.abs(box.y - viewport.y) + box.height / 2 <= viewport.height / 2 + 0.5
const sameBox = (a, b, slack = 0.5) => validBox(a) && validBox(b)
  && ['x', 'y', 'width', 'height'].every(key => near(a[key], b[key], slack))
const laterThan = (a, b) => !!a?.camera && a.camera === b?.camera && Number.isFinite(a.index)
  && Number.isFinite(b?.index) && a.index > b.index

/** 资源可能分列在画布两翼。只使用登记绘制、同一相机的屏内交集。 */
const resourceCaptionFailures = snapshot => {
  const failures = []
  if (!validBox(snapshot.screenViewport)) return ['默认HUD门：屏内铭牌缺少实际画布像素边界']
  for (const resource of resourcePanels(snapshot)) {
    if (resource.backgroundMetadata !== true || !validBox(resource.box)) {
      failures.push(`默认HUD门：${resource.name}真实资源板背景或投影缺失`)
      continue
    }
    if (!resource.drawable) continue
    for (const building of snapshot.buildings) {
      for (const [key, drawableKey] of captionParts) {
        if (!building[drawableKey]) continue
        const box = building[key]
        if (!validBox(box)) { failures.push(`默认HUD门：${building.tile}.${key}真实投影缺失`); continue }
        if (!overlaps(box, snapshot.screenViewport)) continue
        if (!laterThan(resource.renderOrder, building.renderOrder[key])) {
          failures.push(`默认HUD门：${resource.name}与${building.tile}.${key}同相机绘制次序无效`)
        } else if (overlaps(box, resource.box, snapshot.screenViewport)) {
          failures.push(`默认HUD门：${building.tile}.${key}与后绘制实际${resource.name}重叠`)
        }
      }
    }
  }
  return failures
}

const hudControls = hud => [hud.header, hud.queue, hud.collect, hud.tech, hud.build,
  hud.resourceToggle, hud.returnMain, hud.selectionBar, hud.message, hud.overflow, hud.nav, ...Object.values(hud.edgeControls)]
/** 避开实际绘制的 HUD。短屏塔尖与标题同高，但在按钮右侧。 */
const defaultHudFailures = snapshot => {
  const failures = [...resourceCaptionFailures(snapshot)]
  const mains = snapshot.buildings.filter(building => building.configId === 'main_city')
  if (mains.length !== 1) return ['默认HUD门：必须有且仅有一栋真实主堡']
  const main = mains[0]
  const hud = snapshot.hud
  if (!snapshot.keepDrawable || !sameBox(snapshot.keepScreenBox, main.iconBox)) failures.push('默认HUD门：主堡真实Sprite投影或登记绘制缺失')
  if (!main.frameDrawable || !main.nameDrawable || !main.levelDrawable) failures.push('默认HUD门：主堡薄框、名字或级数未登记绘制')
  if (!hud.resourcePlate) failures.push('默认HUD门：缺少实际资源板')
  if (hud.selectionBar?.backgroundMetadata !== true || !validBox(hud.selectionBar?.box)) failures.push('默认HUD门：实际SelectionBar背景元数据或四角投影缺失')
  for (const key of ['header', 'queue']) {
    if (!hud[key]?.drawable || !validBox(hud[key].box)) failures.push(`默认HUD门：真实${key}文字绘制或四角投影缺失`)
  }
  const obstacles = [...hudControls(hud), ...resourcePanels(snapshot)].filter(node => node?.drawable)
  for (const control of obstacles) {
    if (!validBox(control.box)) failures.push(`默认HUD门：${control.name}实际投影缺失`)
  }
  if (!snapshot.viewAdjusted && !hud.selectionBar.drawable) {
    for (const building of snapshot.buildings) {
      if (building === main) continue
      for (const [key, drawn] of captionParts) {
        const box = building[key]
        if (!building[drawn] || !contained(box, snapshot.screenViewport)) {
          failures.push(`默认HUD门：${building.tile}.${key}未完整进入视口`)
          continue
        }
        for (const control of hudControls(hud)) {
          if (control.drawable && validBox(control.box) && overlaps(box, control.box)) {
            failures.push(`默认HUD门：${building.tile}.${key}与${control.name}重叠`)
          }
        }
      }
    }
  }
  for (const [key, box] of [['主体', snapshot.keepScreenBox], ...captionParts.map(([key]) => [key, main[key]])]) {
    if (!contained(box, snapshot.screenViewport)) { failures.push(`默认HUD门：主堡${key}未完整进入视口`); continue }
    for (const control of obstacles) {
      if (validBox(control.box) && overlaps(box, control.box)) failures.push(`默认HUD门：主堡${key}与实际${control.name}重叠`)
    }
  }
  return failures
}

const resourceControlEvidence = []
const resourceStateFailures = (snapshot, expanded) => {
  const hud = snapshot.hud
  const failures = []
  if (hud?.resourcesExpanded !== expanded || hud.resourcePlate?.drawable !== expanded
    || resourcePanels(snapshot).some(plate => plate.drawable !== expanded || !validBox(plate.box))) failures.push('资源展开状态与真实背景不一致')
  if (!Array.isArray(hud?.resources) || hud.resources.length !== 6 || !Array.isArray(hud.expectedResources)) return [...failures, '六个实际资源槽或生产文本缺失']
  for (const [index, slot] of hud.resources.entries()) {
    const expected = hud.expectedResources[index] ?? ''
    if (slot.text !== expected || slot.drawable !== (expanded && expected !== '')) failures.push(`资源槽${index}文本或实际绘制不符生产状态`)
    if (slot.drawable && (!validBox(slot.box) || !resourcePanels(snapshot).some(plate => validBox(plate.box)
      && plate.drawable && contained(slot.box, plate.box)))) failures.push(`资源槽${index}没有完整落入实际资源板`)
  }
  const caption = expanded ? '收起资源' : '查看资源'
  if (!hud.resourceToggle?.drawable || hud.resourceToggle.caption !== caption) failures.push('资源收展入口或状态文案缺失')
  if (!hud.returnMain?.drawable || hud.returnMain.caption !== '回主堡') failures.push('回主堡入口缺失')
  return failures
}
const verifyResourceControls = async (label, initial) => {
  const before = resourceStateFailures(initial, true)
  report(`${label}资源初始完整显示，收展与回主堡入口登记绘制`, before.length === 0, before.join('；'))
  report(`${label}真点击收起资源入口`, await tapNode('ResourceToggleButton'))
  const hidden = await readView()
  const hiddenFailures = [...resourceStateFailures(hidden, false), ...resourceCaptionFailures(hidden)]
  report(`${label}收起后实底与六槽均退出绘制且未误选地图`, hiddenFailures.length === 0
    && hidden.selectionState.selectedId === initial.selectionState.selectedId
    && near(hidden.stageX, initial.stageX) && near(hidden.stageY, initial.stageY), hiddenFailures.join('；'))
  await page.waitForTimeout(1200)
  const refreshed = await readView()
  report(`${label}数据刷新保留资源收起，屏内全部建筑文字无资源板覆盖`, resourceStateFailures(refreshed, false).length === 0
    && resourceCaptionFailures(refreshed).length === 0)
  await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-resources-hidden.png`) })
  report(`${label}真点击查看资源入口`, await tapNode('ResourceToggleButton'))
  const restored = await readView()
  const restoredFailures = resourceStateFailures(restored, true)
  report(`${label}资源重新显示并逐槽对应当前服务端展示数据`, restoredFailures.length === 0, restoredFailures.join('；'))
  resourceControlEvidence.push({ phase: label, initial, hidden, refreshed, restored, before, hiddenFailures, restoredFailures })
}

const panLimit = (viewport, terrain, zoom) => Math.max(0, (Math.max(terrain, viewport) * zoom - viewport) / 2)
const cameraLimits = snapshot => {
  const { width, height, terrainWidth, terrainHeight, zoom } = snapshot
  const maxX = panLimit(width, terrainWidth, zoom)
  const maxY = panLimit(height, terrainHeight, zoom)
  let upperY = maxY
  const selected = snapshot.buildings.find(building => building.id === snapshot.selectionState.selectedId)
  const bar = snapshot.hud.selectionBar?.box
  // 展开详情时前排楼的牌可以高于通常的地形限制。以真实操作栏上沿为准。
  if (snapshot.referenceStage && selected && validBox(bar)) {
    const view = snapshot.screenViewport
    const top = (view.y - bar.y + bar.height / 2) * height / view.height
    const captionBottom = (selected.localBase.y - 31 * 5 / 6) * zoom
    upperY = Math.max(maxY, Math.min(top + 12 - captionBottom, top + terrainHeight * zoom / 2))
  }
  return { maxX, maxY, upperY }
}
const cameraFailures = (snapshot, isDefault = false) => {
  const failures = []
  const { width, height, terrainWidth, terrainHeight, stageX, stageY, zoom, reference, referenceStage } = snapshot
  if (![width, height, terrainWidth, terrainHeight, zoom].every(value => Number.isFinite(value) && value > 0)
    || ![stageX, stageY].every(Number.isFinite) || typeof referenceStage !== 'boolean') return ['实际镜头与地形读数缺失']
  if (referenceStage && (!reference.drawable || !near(reference.width, terrainWidth) || !near(reference.height, terrainHeight))) {
    failures.push('参考地形绘制与实际地形尺寸不一致')
  }
  if (!near(snapshot.stageScaleY, zoom, ZOOM_EPSILON) || !near(zoom, clampZoom(zoom), ZOOM_EPSILON)) failures.push('舞台两轴比例或缩放范围错误')
  const { maxX, maxY, upperY } = cameraLimits(snapshot)
  if (!(Math.abs(stageX) <= maxX + 0.5 && stageY >= -maxY - 0.5 && stageY <= upperY + 0.5)) failures.push('舞台位置越过地形或详情栏边界')
  if (isDefault) {
    if (!near(zoom, expectedDefaultZoom(snapshot), ZOOM_EPSILON) || snapshot.viewAdjusted !== false) failures.push('未处于默认缩放')
    const expectedX = zoom === ZOOM_MIN ? 0 : Math.max(-maxX, Math.min(maxX, -snapshot.keepLocal?.x * zoom))
    if (!near(stageX, expectedX, 1)) failures.push('主堡水平对准或夹取有误')
    if (snapshot.tileCount !== 36 || (referenceStage && snapshot.insideCount !== 36)) failures.push('默认格位数量或参考镜头可见范围错误')
    if (!referenceStage) failures.push('本轮参考场景未实际绘制')
  }
  return failures
}

const towerSpecs = [
  { name: 'GateTowerWest', x: 245.32, y: 452.75, scale: 0.27, crop: [20, 37, 84, 149] },
  { name: 'GateTowerEast', x: 374, y: 494.75, scale: 0.25, crop: [138, 55, 112, 161] },
]
const gateFailures = (snapshot, gate) => {
  const failures = []
  if (gate.iconActive || gate.iconBox || gate.towers.length !== 2) failures.push(`${gate.tile}: 城墙必须只绘制两座旗塔`)
  const scale = Math.max(snapshot.width / 1000, snapshot.height / 625) * snapshot.stageScaleY
  const sx = scale * snapshot.screenViewport.width / snapshot.width
  const sy = scale * snapshot.screenViewport.height / snapshot.height
  for (const spec of towerSpecs) {
    const tower = gate.towers.find(part => part.name === spec.name)
    if (!tower?.drawable || tower.parent !== gate.tile || !WALL_ASSET_ID || tower.textureId?.split('@')[0] !== WALL_ASSET_ID
      || JSON.stringify(tower.crop) !== JSON.stringify(spec.crop) || JSON.stringify(tower.size) !== JSON.stringify(spec.crop.slice(2))) {
      failures.push(`${gate.tile}.${spec.name}: 旗塔素材、裁片或绘制缺失`)
      continue
    }
    const width = spec.crop[2] * spec.scale * sx, height = spec.crop[3] * spec.scale * sy
    const expected = { x: snapshot.gridCenter?.x + (spec.x - 500) * sx + width / 2,
      y: snapshot.gridCenter?.y + (spec.y - 312.5) * sy + height / 2, width, height, verified: true }
    if (!sameBox(tower.box, expected)) failures.push(`${gate.tile}.${spec.name}: 旗塔四角投影偏离城门`)
  }
  return failures
}
const bodyParts = building => building.gate ? building.towers : [{ box: building.iconBox, order: building.renderOrder.icon }]
const visibleCaption = building => captionParts.every(([, key]) => building[key] === true)
const verifiedPoint = p => p && [p.x, p.y, p.roundTripDrift].every(Number.isFinite) && p.roundTripDrift <= 0.5
const distance = (a, b) => Math.hypot(a?.x - b?.x, a?.y - b?.y)

/** 每个实体都有基座。只允许手动相机显式整组隐藏普通楼牌，热区、文字、框必须一起退出。 */
// 自动回中只允许受实际 HUD 或安全边界影响的非选中铭牌整组隐藏。
const obscuredBySelection = (snapshot, building) => {
  const selected = snapshot.selectionState?.selectedId
  const { screenViewport: view, hud, safeInsets } = snapshot
  const box = building.frame
  if (!selected || selected === building.id || !hud.selectionBar?.drawable || !validBox(box)
    || !validBox(view) || !safeInsets || !sameBox(box, building.caption.hitBox)) return false
  const sx = view.width / snapshot.width
  const sy = view.height / snapshot.height
  const left = view.x - view.width / 2 + safeInsets.left * sx
  const right = view.x + view.width / 2 - safeInsets.right * sx
  const top = view.y - view.height / 2 + (safeInsets.top + 28 + 8) * sy
  const bar = hud.selectionBar.box
  if (!validBox(bar)) return false
  if (box.x - box.width / 2 < left || box.x + box.width / 2 > right
    || box.y - box.height / 2 < top + 2 * sy || box.y + box.height / 2 > bar.y - bar.height / 2 - 2 * sy) return true
  const padded = { ...box, width: box.width + 4 * sx, height: box.height + 4 * sy }
  return [...hudControls(hud), ...resourcePanels(snapshot)]
    .some(control => control?.drawable && validBox(control.box) && overlaps(padded, control.box))
}
const captionOrderFailures = snapshot => {
  const failures = [...buildingSourceFailures(snapshot), ...cameraFailures(snapshot)]
  if (!snapshot.buildings.length) return ['没有可测的真实铭牌']
  for (const building of snapshot.buildings) {
    const { tile, caption, configId } = building
    if (!building.footVerified || !building.footGeometryValid) failures.push(`${tile}: 实体脚面或基座错误`)
    if (configId === 'wall' && snapshot.referenceStage) {
      failures.push(...gateFailures(snapshot, building))
    } else {
      const mirror = snapshot.referenceStage && configId === 'main_city'
      const box = building.iconBox
      if (building.towers.length || !building.iconActive || !validBox(box)
        || !near(building.iconScaleX, mirror ? -1 : 1) || !near(building.iconScaleY, 1)
        || !(mirror ? box.points?.[0]?.x > box.points?.[1]?.x : box.points?.[0]?.x < box.points?.[1]?.x)) {
        failures.push(`${tile}: 楼体显示、朝向或投影错误`)
      }
    }
    if (caption?.hiddenByCamera === true && snapshot.referenceStage && caption.active === false
      && captionParts.every(([, key]) => building[key] === false)
      && ((snapshot.viewAdjusted === true && configId !== 'main_city') || obscuredBySelection(snapshot, building))) continue
    if (!caption?.active || caption.hiddenByCamera || !visibleCaption(building)) {
      failures.push(`${tile}: 真实铭牌未绘制或隐藏不完整`)
      continue
    }
    const scale = snapshot.referenceStage && snapshot.viewAdjusted && expectedDefaultZoom(snapshot) < 0.8 && configId !== 'main_city'
      ? Math.min(5 / 6, 1 / snapshot.stageScaleY) : 5 / 6
    if (!near(caption.scaleX, scale, ZOOM_EPSILON) || !near(caption.scaleY, scale, ZOOM_EPSILON)
      || !verifiedPoint(caption.anchor) || !verifiedPoint(caption.projected) || distance(caption.anchor, caption.projected) > 0.5
      || !sameBox(caption.hitBox, building.frame)) failures.push(`${tile}: 铭牌热区、缩放或锚点与实测投影不一致`)
    const { frame, nameBox, levelBox } = building
    if ([frame, nameBox, levelBox].every(validBox) && (!near(nameBox.y, frame.y, 0.5) || !near(levelBox.y, frame.y, 0.5)
      || nameBox.x >= levelBox.x || nameBox.x < frame.x - frame.width / 2 || levelBox.x > frame.x + frame.width / 2)) {
      failures.push(`${tile}: 名字或级数中心脱离真实牌面`)
    }
    for (const [key] of captionParts) {
      if (!validBox(building[key])) failures.push(`${tile}.${key}: 投影盒缺失`)
      const order = building.renderOrder[key]
      for (const body of snapshot.buildings) {
        if (bodyParts(body).some(part => !laterThan(order, part.order))) failures.push(`${tile}.${key}: 未在${body.tile}真实楼体之后绘制`)
      }
    }
  }
  return failures
}
const captionBodyOverlaps = snapshot => {
  const main = snapshot.buildings.find(building => building.configId === 'main_city')
  if (!validBox(main?.frame)) return []
  return snapshot.buildings.filter(body => body !== main).flatMap(body => bodyParts(body)
    .filter(part => validBox(part.box) && overlaps(main.frame, part.box))
    .map(part => ({ configId: body.configId, name: body.name, iconBox: part.box, renderOrder: part.order,
      mainCaptionOrder: main.renderOrder.frame })))
}

/** 按楼体脚面投影验证舞台位移。锚点可以为 HUD 让位，子节点必须按当帧真实比例跟随锚点。 */
const attachmentFailures = (before, after, slack = 1.5) => {
  const failures = [...captionOrderFailures(before), ...captionOrderFailures(after)]
  const live = new Map(after.buildings.map(building => [building.tile, building]))
  if (before.buildings.length !== after.buildings.length) failures.push('操作前后建筑集合变化')
  const zoomRatio = after.stageScaleY / before.stageScaleY
  for (const old of before.buildings) {
    const current = live.get(old.tile)
    if (!current || old.id !== current.id || old.configId !== current.configId) { failures.push(`${old.tile}: 实例变化或缺失`); continue }
    if (!old.foot || !current.foot || !before.gridCenter || !after.gridCenter) { failures.push(`${old.tile}: 脚面投影缺失`); continue }
    const footDrift = Math.hypot((current.foot.x - after.gridCenter.x) - (old.foot.x - before.gridCenter.x) * zoomRatio,
      (current.foot.y - after.gridCenter.y) - (old.foot.y - before.gridCenter.y) * zoomRatio)
    if (!(footDrift <= slack)) failures.push(`${old.tile}: 实体脚面未跟随舞台`)
    if (!visibleCaption(old) || !visibleCaption(current) || !old.caption || !current.caption) continue
    const ratio = zoomRatio * current.caption.scaleX / old.caption.scaleX
    for (const [key] of captionParts) {
      const a = old[key], b = current[key]
      if (!validBox(a) || !validBox(b)) continue
      const prior = old.caption.projected, next = current.caption.projected
      if (!verifiedPoint(prior) || !verifiedPoint(next)) continue
      const drift = Math.hypot((b.x - next.x) - (a.x - prior.x) * ratio, (b.y - next.y) - (a.y - prior.y) * ratio)
      const sizeDrift = Math.max(Math.abs(b.width - a.width * ratio), Math.abs(b.height - a.height * ratio))
      if (!(drift <= slack && sizeDrift <= slack)) {
        failures.push(`${old.tile}.${key}: 锚点相对偏差=${drift.toFixed(2)}px，盒尺寸偏差=${sizeDrift.toFixed(2)}px`)
      }
    }
  }
  return failures
}
const followEvidence = []
const reportFollow = (label, before, after) => {
  const failures = attachmentFailures(before, after)
  followEvidence.push({ phase: label, before, after, failures })
  report(label, failures.length === 0,
    `${before.buildings.length} 栋，zoom ${before.zoom} → ${after.zoom}，当前可见铭牌${after.buildings.filter(visibleCaption).length}块；${failures.slice(0, 3).join('；')}`)
  return failures
}
const drag = async (dx, dy, origin = { x: 700, y: 450 }) => {
  await hideGuideOverlay(page, 120)
  await page.mouse.move(origin.x, origin.y)
  await page.mouse.down()
  await page.mouse.move(origin.x + dx, origin.y + dy, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
}

const zoomEvidence = []
const stepZoom = async (label, before, direction) => {
  const expected = clampZoom(before.zoom + direction * ZOOM_STEP)
  const clicked = await tapNode(direction > 0 ? 'ZoomInButton' : 'ZoomOutButton')
  const after = await readView()
  const matched = clicked && near(after.zoom, expected, ZOOM_EPSILON) && after.viewAdjusted === true
  report(`${label}实际命中并按步长夹取`, matched, `${before.zoom} → ${after.zoom}，期望 ${expected}`)
  zoomEvidence.push({ label, direction, clicked, expected, actual: after.zoom, matched, limits: cameraLimits(after) })
  reportFollow(`${label}的楼体、旗塔与可见铭牌`, before, after)
  return after
}
const zoomToLimit = async (label, initial, direction) => {
  const target = direction > 0 ? ZOOM_MAX : ZOOM_MIN
  // 多点一次，分别验证“走到上下限”和“继续点击也保持边界”。
  const count = Math.ceil(Math.abs(target - initial.zoom) / ZOOM_STEP - 1e-8) + 1
  let state = initial
  for (let i = 0; i < count; i++) state = await stepZoom(`${label}第${i + 1}次`, state, direction)
  return state
}
const preparePan = async (label, initial) => {
  let state = initial
  const maxSteps = Math.ceil((ZOOM_MAX - ZOOM_MIN) / ZOOM_STEP)
  for (let i = 0; i < maxSteps; i++) {
    state = await stepZoom(`${label}放大第${i + 1}次`, state, 1)
    if (cameraLimits(state).maxX > 20 || state.zoom >= ZOOM_MAX - ZOOM_EPSILON) break
  }
  report(`${label}实际地形支持横向平移超过20设计px`, cameraLimits(state).maxX > 20)
  return state
}

const first = await readView()
if (first.found !== true) {
  console.error(`[city-zoom][前置] 读不到城景舞台：${JSON.stringify(first)}`)
  await browser.close()
  await preview.close()
  process.exit(2)
}
console.log(`[city-zoom] 视口 ${first.viewport.width}x${first.viewport.height}，36 格落点读到 ${first.tileCount} 个`)
console.log(`[city-zoom] 后端 ${BACKEND}，设备号=${deviceId}，期望真实建筑至少 ${EXPECT_BUILDINGS} 栋`)

// ---------- 第 1 相：参考镜头默认取景 ----------
report('首屏 1440×900 对应 960×600 参考镜头和 0.95 倍', first.referenceStage === true
  && near(first.screenViewport?.width, 1440) && near(first.screenViewport?.height, 900)
  && near(first.width, 960) && near(first.height, 600) && near(first.zoom, 0.95, ZOOM_EPSILON))
report('36 格都建出来了', first.tileCount === 36, `实测 ${first.tileCount}`)
report('首相礼包弹窗已实际收起，不遮城景截图', first.giftPopup.active === false, JSON.stringify(first.giftPopup))
const firstCaptionFailures = captionOrderFailures(first)
report('所有真实铭牌与文字在全部楼体之后绘制', firstCaptionFailures.length === 0, firstCaptionFailures.slice(0, 3).join('；'))
const captionEvidence = [{ phase: '默认真实铭牌在全部楼体上方', snapshot: first, failures: firstCaptionFailures,
  mainBodyOverlaps: captionBodyOverlaps(first) }]
report('真实建筑数量满足本轮验收前提', first.buildings.length >= EXPECT_BUILDINGS,
  `${first.buildings.length}/${EXPECT_BUILDINGS} 栋（满城复用 CITY_ZOOM_DEVICE 与 CITY_ZOOM_EXPECT_BUILDINGS=15）`)
const sourceFailures = buildingSourceFailures(first)
report('每一栋生产建筑的真实格位、名字与中文等级一一对应', sourceFailures.length === 0,
  sourceFailures.length ? sourceFailures.join('；') : `${first.buildings.length} 栋与生产城建集合完整对应`)
report('普通楼体的母版脚面与城门双塔基座均贴合（≤0.5屏幕px）',
  first.buildingFootSource !== null && first.buildings.length > 0 && first.buildings.every(building => building.footGeometryValid),
  `脚面源=${first.buildingFootSource}；${first.buildings.map(building => `${building.name}:${JSON.stringify(building.footMetadata)}`).join('；')}`)
report('每栋真实建筑的薄框、名字与等级都登记绘制', first.buildings.length > 0
  && first.buildings.every(building => building.frameDrawable && building.nameDrawable && building.levelDrawable),
  first.buildings.map(building => `${building.name}:框=${building.frameDrawable}/名=${building.nameDrawable}/级=${building.levelDrawable}`).join('；'))
report('薄框与文字的投影坐标通过相机往返校验', first.buildings.length > 0
  && first.buildings.every(building => building.footVerified
    && ['frame', 'nameBox', 'levelBox'].every(key => building[key]?.verified === true)),
  `${first.buildings.length} 栋，框/名字/等级各四角与中心往返偏差≤0.5世界单位`)
const defaultZoom = expectedDefaultZoom(first)
const firstCameraFailures = cameraFailures(first, true)
report(`默认镜头按真实逻辑高度取景并对准主堡，期望 ${defaultZoom}`, firstCameraFailures.length === 0,
  JSON.stringify({ zoom: first.zoom, stage: [first.stageX, first.stageY], limits: cameraLimits(first), failures: firstCameraFailures }))
if (!first.buildings.some(building => building.configId === 'wall')) {
  console.log('[city-zoom][PREREQ] 本号未绘制城墙，双塔实测需有城墙的真实账号')
  captionEvidence.push({ phase: '双塔实测', notExecuted: '无城墙实例' })
  if (EXPECT_BUILDINGS >= 15) report('满城账号必须绘制城门双塔', false)
}
report('真实主堡正稿登记在可见相机层', first.keepDrawable, JSON.stringify(first.keepBounds))
report('默认镜头中的主堡主体完整进入视口', first.keepBounds !== null
  && first.keepBounds.left >= -first.viewport.width / 2 - 1
  && first.keepBounds.right <= first.viewport.width / 2 + 1
  && first.keepBounds.bottom >= -first.viewport.height / 2 - 1
  && first.keepBounds.top <= first.viewport.height / 2 + 1, JSON.stringify(first.keepBounds))
report('主堡自己在默认这一屏里（"主城周围"必须包含主城）',
  first.keepPanel !== null
  && Math.abs(first.keepPanel.x) <= first.viewport.width / 2
  && Math.abs(first.keepPanel.y) <= first.viewport.height / 2,
  first.keepPanel === null ? '找不到主堡'
    : `panel=(${first.keepPanel.x.toFixed(0)}, ${first.keepPanel.y.toFixed(0)})，`
      + `离中心 ${(Math.abs(first.keepPanel.y) / first.viewport.height * 100).toFixed(1)}% 屏高`)
report('默认参考构图中36格中心完整进入视口', first.referenceStage === true && first.insideCount === 36,
  `可见 ${first.insideCount}/${first.tileCount} 格`)
await verifyResourceControls('default', first)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-default.png') })

const hudEvidence = []
const resourceNegative = await readView({ moveResourcePlate: true })
const resourceNegativePosition = resourceNegative.resourceNegativePosition
report('资源HUD负控前置：实际资源实底移到真实主堡主体中心', resourceNegativePosition !== null)
try {
  if (resourceNegativePosition !== null) {
    const hidden = resourceNegative
    const failures = defaultHudFailures(hidden)
    report('同一默认HUD门抓住实际资源实底遮挡主堡', failures.includes('默认HUD门：主堡主体与实际ResourcePlate重叠'), failures.join('；'))
    hudEvidence.push({ phase: '资源实底实际遮挡负控', snapshot: hidden, failures })
    await captureScreenshot({ path: path.join(OUT, 'city-zoom-negative-resource-plate.png') })
  }
} finally {
  if (resourceNegativePosition !== null) await page.evaluate(saved => {
    const cityView = window.cc.director.getScene().getComponentInChildren('CityPanelView')
    cityView.card.getChildByName('ResourcePlate').setPosition(new window.cc.Vec3(saved.x, saved.y, saved.z))
  }, resourceNegativePosition)
}
await page.waitForTimeout(1200)
const resourceNegativeRestored = await readView()
report('资源实底负控还原后同门恢复绿，实际盒回到初始位置', defaultHudFailures(resourceNegativeRestored).length === 0
  && JSON.stringify(resourceNegativeRestored.hud.resourcePlate.box) === JSON.stringify(first.hud.resourcePlate.box))
const initialHudFailures = defaultHudFailures(first)
hudEvidence.push({ phase: '默认主堡与全部屏内建筑文字避开真实资源HUD', snapshot: first, failures: initialHudFailures })
report('默认全部屏内建筑名字与等级避开资源板，主堡避开实际HUD', initialHudFailures.length === 0,
  initialHudFailures.length ? initialHudFailures.join('；') : JSON.stringify({ main: first.keepScreenBox, hud: first.hud }))

// 同门负控：真实非主堡铭牌移入资源板，主堡与资源板本身保持本相原位。
if (first.buildings.some(building => building.configId !== 'main_city')) {
  const hidden = await readView({ moveNonMainCaptionToResource: true })
  const target = hidden.resourceCaptionNegative
  report('非主堡资源负控前置：真实非主堡框/名字/等级移入资源实底', target !== null)
  try {
    if (target !== null) {
      const building = hidden.buildings.find(building => building.tile === target.tile)
      const deviations = defaultHudFailures(hidden)
      const expected = ['nameBox', 'levelBox'].map(key => `默认HUD门：${target.tile}.${key}与后绘制实际ResourcePlate重叠`)
      report('非主堡资源负控：真实名字与等级仍绘制且同一默认HUD门逐项翻红', building?.nameDrawable === true
        && building.levelDrawable === true && target.configId !== 'main_city' && expected.every(item => deviations.includes(item))
        && JSON.stringify(hidden.keepScreenBox) === JSON.stringify(first.keepScreenBox)
        && JSON.stringify(hidden.hud.resourcePlate.box) === JSON.stringify(first.hud.resourcePlate.box), deviations.join('；'))
      hudEvidence.push({ phase: '负控：非主堡真实名字与等级被资源板覆盖', target, snapshot: hidden, failures: deviations })
      await captureScreenshot({ path: path.join(OUT, 'city-zoom-negative-non-main-resource-caption.png') })
    }
  } finally {
    await page.evaluate(() => {
      for (const entry of globalThis.__cityZoomResourceCaptionRestore ?? []) entry.node.setPosition(entry.position)
      delete globalThis.__cityZoomResourceCaptionRestore
    })
  }
  const restored = await readView()
  const deviations = defaultHudFailures(restored)
  const boxes = snapshot => snapshot.buildings.map(building => [building.tile, building.frame, building.nameBox, building.levelBox])
  report('非主堡资源负控还原后所有铭牌投影恢复且同门恢复绿', deviations.length === 0
    && JSON.stringify(boxes(restored)) === JSON.stringify(boxes(first)), deviations.join('；'))
  hudEvidence.push({ phase: '非主堡资源负控还原', snapshot: restored, failures: deviations })
  await captureScreenshot({ path: path.join(OUT, 'city-zoom-restored-non-main-resource-caption.png') })
} else {
  console.log('[city-zoom][PREREQ] 当前号只有主堡，非主堡资源遮挡负控未执行；需接续至少两栋真实建筑账号')
  hudEvidence.push({ phase: '负控：非主堡真实名字与等级被资源板覆盖', notExecuted: '当前生产号只有主堡' })
}

// 用真实选中态，把牌面和文字临时放在同一绘制层，避免主堡的 HUD 避让带走负控。
const putMainCaptionInBar = () => page.evaluate(() => {
  const scene = window.cc.director.getScene()
  const cityView = scene.getComponentInChildren('CityPanelView')
  const row = cityView?.panel?.rows?.find(row => row.configId === 'main_city')
  const refs = row ? cityView.gridTiles.find(tile => tile.plate.gridX === row.gridX && tile.plate.gridY === row.gridY) : null
  const city = scene.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city') ?? null
  const bar = city?.getChildByName('Card')?.getChildByName('SelectionBar') ?? null
  const barBox = bar?.getComponent('cc.UITransform') ?? null
  const layer = refs?.labelAnchor?.parent
  const layerBox = layer?.getComponent('cc.UITransform') ?? null
  const nodes = [refs?.nameplate, refs?.nameLabel?.node, refs?.levelLabel?.node]
  const anchor = refs?.labelAnchor
  if (!row || !barBox || !layerBox || nodes.some(node => !node?.activeInHierarchy || node.parent !== anchor)
    || typeof cityView?.render !== 'function') return false
  const saved = { cityView, anchor, selectedId: cityView.selectedId, buildMode: cityView.buildMode,
    nodes: nodes.map(node => ({ node, sibling: node.getSiblingIndex() })).sort((a, b) => a.sibling - b.sibling) }
  globalThis.__cityZoomHudRestore = saved
  cityView.selectedId = row.id
  cityView.buildMode = false
  cityView.render()
  const destination = layerBox.convertToNodeSpaceAR(barBox.convertToWorldSpaceAR(new window.cc.Vec3(0, 0, 0)))
  if (!bar.activeInHierarchy || ![destination.x, destination.y, destination.z].every(Number.isFinite)) return false
  const offset = new anchor.constructor('HudCaptionOffset')
  saved.offset = offset
  offset.layer = anchor.layer
  offset.setParent(layer)
  offset.setScale(anchor.scale)
  const center = nodes[0].position
  offset.setPosition(destination.x - center.x * anchor.scale.x, destination.y - center.y * anchor.scale.y, 0)
  for (const entry of saved.nodes) entry.node.setParent(offset)
  return true
})
const restoreMainCaption = () => page.evaluate(() => {
  const saved = globalThis.__cityZoomHudRestore
  if (!saved) return
  if (saved.offset) {
    for (const { node, sibling } of saved.nodes) {
      node.setParent(saved.anchor)
      node.setSiblingIndex(sibling)
    }
    saved.offset.setParent(null)
    saved.offset.destroy()
  }
  saved.cityView.selectedId = saved.selectedId
  saved.cityView.buildMode = saved.buildMode
  // 详情栏收起时必须同时重算前排楼牌、热区和镜头。
  saved.cityView.render()
  delete globalThis.__cityZoomHudRestore
})
const captionPositions = snapshot => snapshot.buildings.map(building => [building.id, building.tile,
  building.frame, building.nameBox, building.levelBox, building.caption?.hitBox, building.caption?.active])
const restoredHudFailures = (initial, restored) => {
  const failures = [...defaultHudFailures(restored), ...captionOrderFailures(restored)]
  if (JSON.stringify(captionPositions(restored)) !== JSON.stringify(captionPositions(initial))) {
    failures.push('还原后楼牌、文字或热区偏离初始投影')
  }
  if (JSON.stringify(restored.selectionState) !== JSON.stringify(initial.selectionState)) failures.push('还原后选择状态改变')
  return failures
}
const centeredInSelection = snapshot => {
  const main = snapshot.buildings.find(building => building.configId === 'main_city')
  const bar = snapshot.hud?.selectionBar
  return main?.frameDrawable && main.nameDrawable && main.levelDrawable
    && validBox(main.frame) && bar?.drawable && validBox(bar.box)
    && Math.hypot(main.frame.x - bar.box.x, main.frame.y - bar.box.y) <= 0.5
}
const hudNegativeReady = await putMainCaptionInBar()
report('HUD负控前置：真实主堡铭牌与文字移到真实操作栏中心', hudNegativeReady)
try {
  if (hudNegativeReady) {
    await page.waitForTimeout(1200)
    const hidden = await readView()
    const deviations = defaultHudFailures(hidden)
    report('HUD负控：刷新后真实薄框与文字仍登记绘制且薄框位于栏心', centeredInSelection(hidden))
    hudEvidence.push({ phase: '负控：操作栏覆盖真实铭牌必须红', snapshot: hidden, failures: deviations })
    report('HUD负控：同一默认可见性门因真实薄框与操作栏覆盖翻红',
      deviations.includes('默认HUD门：主堡frame与实际SelectionBar重叠'), deviations.join('；'))
    await captureScreenshot({ path: path.join(OUT, 'city-zoom-negative-hud-nameplate.png') })
  }
} finally {
  await restoreMainCaption()
}
if (hudNegativeReady) {
  await page.waitForTimeout(180)
  const restored = await readView()
  const restoredFailures = restoredHudFailures(first, restored)
  hudEvidence.push({ phase: 'HUD负控还原后默认可见性门恢复绿', snapshot: restored, failures: restoredFailures })
  report('HUD负控还原后全部建筑牌面、文字和热区回到首相', restoredFailures.length === 0, restoredFailures.join('；'))
  await captureScreenshot({ path: path.join(OUT, 'city-zoom-restored-hud-nameplate.png') })
}

const clickedCaption = await clickNodeViaCocos(page, { labelPrefix: KEEP_NAME, within: 'CityNameplates' })
await page.waitForTimeout(180)
const selectedCaption = await readView()
report('真实点击主堡名字仍选择对应建筑', clickedCaption.clicked === true
  && selectedCaption.selectionState.selectedId === first.buildings.find(building => building.configId === 'main_city')?.id,
  JSON.stringify({ clicked: clickedCaption.clicked, selection: selectedCaption.selectionState.selectedId }))
await page.evaluate(saved => {
  const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
  view.selectedId = saved.selectedId
  view.buildMode = saved.buildMode
  view.render()
  view.selectionBar.active = saved.barActive
}, first.selectionState)

// ---------- 第 2 相：缩小到下限 ⇒ 全城尽收 ----------
const zoomedOut = await zoomToLimit('缩小', await readView(), -1)
const overviewCaptionFailures = captionOrderFailures(zoomedOut)
const mainBodyOverlaps = captionBodyOverlaps(zoomedOut)
captionEvidence.push({ phase: '全城真实铭牌覆盖全部楼体', snapshot: zoomedOut, failures: overviewCaptionFailures, mainBodyOverlaps })
report('全城铭牌与文字均晚于全部实体，主堡铭牌与前庭相交仍处于其上方', overviewCaptionFailures.length === 0,
  overviewCaptionFailures.length ? overviewCaptionFailures.slice(0, 3).join('；') : JSON.stringify(mainBodyOverlaps))
reportFollow('缩小后可见铭牌保持实测锚点与比例', first, zoomedOut)
report(`缩小到下限 ${ZOOM_MIN}`, near(zoomedOut.zoom, ZOOM_MIN, ZOOM_EPSILON), `实测 ${zoomedOut.zoom}`)
report('缩小后 36 格全在视口里', zoomedOut.insideCount === 36, `${zoomedOut.insideCount}/${zoomedOut.tileCount} 格可见`)
const overviewLimits = cameraLimits(zoomedOut)
report('最小总览横向居中且纵向取到地形上限', near(zoomedOut.stageX, 0, 0.5)
  && near(zoomedOut.stageY, overviewLimits.maxY, 0.5),
  JSON.stringify({ stageX: zoomedOut.stageX, stageY: zoomedOut.stageY, overviewLimits }))
await captureScreenshot({ path: path.join(OUT, 'city-zoom-full.png') })
// 实测存在天然遮挡时验证同点收起出口；无遮挡时仍验证完整生产铭牌与真实资源板。
const plateBoxes = resourcePanels(zoomedOut).filter(plate => plate.drawable && validBox(plate.box)).map(plate => plate.box)
// 体力资源行本身有合法点击入口；使用服务端资源顺序排除该行，量具只验证资源板的拦截。
const staminaIndexes = await page.evaluate(() => {
  const cityView = window.cc.director.getScene().getComponentInChildren('CityPanelView')
  return (cityView?.panel?.resourceLines ?? []).flatMap((line, index) => line.type === 'STAMINA' ? [index] : [])
})
const staminaBoxes = staminaIndexes.map(index => zoomedOut.hud.resources[index]?.box).filter(Boolean)
const resourceCoveredTarget = zoomedOut.buildings.find(building => building.configId !== 'main_city'
  && building.id !== zoomedOut.selectionState.selectedId && visibleCaption(building) && validBox(building.nameBox)
  && plateBoxes.some(box => Math.abs(building.nameBox.x - box.x) < box.width / 2 - 2
    && Math.abs(building.nameBox.y - box.y) < box.height / 2 - 2)
  && staminaBoxes.every(box => building.nameBox.x < box.x - box.width / 2 - 2
    || building.nameBox.x > box.x + box.width / 2 + 2
    || building.nameBox.y < box.y - box.height / 2 - 2
    || building.nameBox.y > box.y + box.height / 2 + 2))
if (resourceCoveredTarget) {
  const readInputModals = () => page.evaluate(() => {
    const names = []
    const walk = node => {
      if (!node?.activeInHierarchy) return
      if (['OfflineReport', 'StaminaDetail', 'ChoiceOverlay', 'ResourceTutorialPanel', 'giftPopup'].includes(node.name)) names.push(node.name)
      for (const child of node.children ?? []) walk(child)
    }
    walk(window.cc.director.getScene())
    return names.sort()
  })
  const expandedModalsBefore = await readInputModals()
  report('资源拦截前置：真实资源展开、目标尚未选中且无活动模态', resourceStateFailures(zoomedOut, true).length === 0
    && zoomedOut.selectionState.selectedId !== resourceCoveredTarget.id && expandedModalsBefore.length === 0)
  // 不增加触摸监听，也不改生产分发；由展开与收起后的同点实际行为构成正反例。
  const expandedPointer = await clickNodeViaCocos(page, { labelPrefix: resourceCoveredTarget.name, within: 'CityNameplates' })
  await page.waitForTimeout(180)
  const expandedAfter = await readView()
  const expandedModalsAfter = await readInputModals()
  report('资源展开时同坐标真实点击由实底拦截且不误选或平移缩放', expandedPointer.clicked === true
    && expandedPointer.verified === true && resourceStateFailures(expandedAfter, true).length === 0
    && expandedAfter.selectionState.selectedId === zoomedOut.selectionState.selectedId
    && near(expandedAfter.zoom, zoomedOut.zoom)
    && near(expandedAfter.stageX, zoomedOut.stageX) && near(expandedAfter.stageY, zoomedOut.stageY)
    && JSON.stringify(expandedModalsAfter) === JSON.stringify(expandedModalsBefore),
    JSON.stringify({ point: expandedPointer, expandedModalsBefore, expandedModalsAfter,
      selectedId: expandedAfter.selectionState.selectedId }))
  report('全城真点击收起资源以查看被覆盖建筑', await tapNode('ResourceToggleButton'))
  const hidden = await readView()
  const hiddenPoint = await page.evaluate(resolveCocosClickPoint,
    { labelPrefix: resourceCoveredTarget.name, within: 'CityNameplates' })
  const samePoint = expandedPointer?.verified === true && hiddenPoint.verified === true
    && near(hiddenPoint.x, expandedPointer.x, 0.5) && near(hiddenPoint.y, expandedPointer.y, 0.5)
  const clicked = { ...hiddenPoint, clicked: false }
  if (samePoint) {
    await page.mouse.click(expandedPointer.x, expandedPointer.y)
    clicked.clicked = true
    clicked.x = expandedPointer.x
    clicked.y = expandedPointer.y
  }
  const selected = await readView()
  report('收起资源后同一真实坐标点击原被覆盖建筑名称选中对应生产行', samePoint
    && resourceStateFailures(hidden, false).length === 0
    && clicked.clicked === true && selected.selectionState.selectedId === resourceCoveredTarget.id,
    JSON.stringify({ target: resourceCoveredTarget.name, click: clicked, selectedId: selected.selectionState.selectedId }))
  await captureScreenshot({ path: path.join(OUT, 'city-zoom-covered-building-selected.png') })
  report('原被覆盖建筑选中后资源可实际重新展开', await tapNode('ResourceToggleButton'))
  const restored = await readView()
  report('恢复资源后保持真实选中且资源槽完整', resourceStateFailures(restored, true).length === 0
    && restored.selectionState.selectedId === resourceCoveredTarget.id)
  resourceControlEvidence.push({ phase: '全城资源板后方真实建筑出口', target: resourceCoveredTarget,
    staminaIndexes, staminaBoxes, expandedBefore: zoomedOut, expandedPointer, expandedAfter, expandedModalsBefore, expandedModalsAfter,
    hidden, hiddenPoint, clicked, selected, restored })
} else {
  const failures = [...captionOrderFailures(zoomedOut), ...resourceStateFailures(zoomedOut, true),
    ...resourceCaptionFailures(zoomedOut)]
  if (zoomedOut.buildings.length < EXPECT_BUILDINGS) failures.push('全城资源无遮挡门：真实建筑数量不足本轮验收前提')
  if (zoomedOut.hud.resourcePlate?.backgroundMetadata !== true || !plateBoxes.length
    || !validBox(zoomedOut.screenViewport)) failures.push('全城资源无遮挡门：资源板或实际画布投影缺失')
  report('全城资源展开时全部生产铭牌无资源板覆盖', failures.length === 0, failures.join('；'))
  resourceControlEvidence.push({ phase: '全城资源板后方真实建筑出口', mode: 'UNOBSTRUCTED',
    snapshot: zoomedOut, failures, expectedBuildings: EXPECT_BUILDINGS, staminaIndexes, staminaBoxes })
}

// ---------- 第 3 相：玩家动过镜头之后，数据刷新不许抢回去 ----------
const beforeDrag = await preparePan('最小总览后', await readView())
// 真拖一段。拖动本身必须真的移动了舞台 —— 否则后面"没回中"量的是一个没动过的东西
await drag(130, 30)
const dragged = await readView()
const movedByDrag = Math.hypot(dragged.stageX - beforeDrag.stageX, dragged.stageY - beforeDrag.stageY)
report('单指拖动真的平移了镜头（> 20 设计px）', movedByDrag > 20,
  `位移 ${movedByDrag.toFixed(1)}（(${beforeDrag.stageX}, ${beforeDrag.stageY}) → (${dragged.stageX}, ${dragged.stageY})）`)
reportFollow('真鼠标拖动之后薄框与文字仍贴着各自建筑脚面', beforeDrag, dragged)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-drag.png') })
// 面板每秒重画一次（`update` 里的秒级重绘），等两秒就是两次 renderGrid：镜头不许被抢回主堡
await page.waitForTimeout(2200)
const afterTick = await readView()
reportFollow('秒级数据刷新之后薄框与文字仍贴着各自建筑脚面', dragged, afterTick)
report('数据刷新后镜头仍在玩家停的地方（没有自动回中）',
  near(afterTick.zoom, dragged.zoom, ZOOM_EPSILON) && near(afterTick.stageX, dragged.stageX, 1) && near(afterTick.stageY, dragged.stageY, 1),
  `拖后 (${dragged.stageX}, ${dragged.stageY}) → 刷新后 (${afterTick.stageX}, ${afterTick.stageY})`)

// 同页负控：临时把一个名字移到固定面板、保持当前世界变换，再真拖镜头。
// 不能以“名字不在父节点里”为失败理由；readView 继续投影它的真实 reference。
const detached = await page.evaluate(() => {
  const scene = window.cc.director.getScene()
  const view = scene.getComponentInChildren('CityPanelView')
  const card = scene.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city')?.getChildByName('Card')
  const main = view?.panel?.rows.find(row => row.configId === 'main_city')
  const refs = main && view.gridTiles.find(tile => tile.plate.gridX === main.gridX && tile.plate.gridY === main.gridY)
  const tile = refs?.node
  const name = refs?.nameLabel.node ?? null
  if (!name?.activeInHierarchy || !card) return null
  // 每秒重绘会重设楼名相对铭牌的位置。固定与铭牌同变换的父节点，让真实文字继续接收刷新。
  const parent = name.parent
  const fixed = new parent.constructor('FixedCaptionControl')
  fixed.layer = parent.layer
  fixed.setParent(card)
  fixed.setWorldPosition(parent.worldPosition)
  fixed.setWorldRotation(parent.worldRotation)
  fixed.setWorldScale(parent.worldScale)
  globalThis.__cityZoomDetachedName = { node: name, tileUuid: tile.uuid, parent, fixed, sibling: name.getSiblingIndex() }
  name.setParent(fixed)
  return { tile: tile.name, uuid: name.uuid }
})
report('负控前置：主堡真实名字保世界变换移到固定面板', !!detached)
if (detached) {
  try {
    const frozen = await readView()
    const moved = attachmentFailures(afterTick, frozen)
    report('负控前置：移父节点当下没有改变文字屏幕几何', moved.length === 0, moved.slice(0, 3).join('；'))
    await drag(-90, -30)
    const broken = await readView()
    const deviations = attachmentFailures(frozen, broken)
    const target = snapshot => snapshot.buildings.find(building => building.tile === detached.tile)
    const old = target(frozen), current = target(broken)
    const footMoved = distance(old?.foot, current?.foot)
    const anchorMoved = distance(old?.caption?.projected, current?.caption?.projected)
    const stayed = sameBox(old?.nameBox, current?.nameBox)
    followEvidence.push({ phase: '负控：固定面板名字必须被同一几何门抓住', detached, footMoved, anchorMoved,
      stayed, before: frozen, after: broken, failures: deviations })
    report('负控：同一主堡脚面及锚点真实移动，名字停在原地', footMoved > 20 && anchorMoved > 20 && stayed)
    report('负控：同一跟随判据抓到指定名字脱离',
      deviations.some(failure => failure.startsWith(`${detached.tile}.nameBox: 锚点相对偏差=`)), deviations.slice(0, 3).join('；'))
    await captureScreenshot({ path: path.join(OUT, 'city-zoom-negative-fixed-name.png') })
  } finally {
    await page.evaluate(() => {
      const saved = globalThis.__cityZoomDetachedName
      saved.node.setParent(saved.parent)
      saved.node.setSiblingIndex(saved.sibling)
      saved.fixed.destroy()
      delete globalThis.__cityZoomDetachedName
    })
  }
  const restored = await readView()
  reportFollow('还原名字后与原锚点及脚面重新对齐', afterTick, restored)
  await drag(90, 30)
  const restoredDrag = await readView()
  const restoredMovement = Math.max(0, ...restored.buildings.map(old => {
    const live = restoredDrag.buildings.find(building => building.tile === old.tile)
    return old.foot && live?.foot ? Math.hypot(live.foot.x - old.foot.x, live.foot.y - old.foot.y) : 0
  }))
  report('还原负控后再次真拖，实体脚面确实移动（>20屏幕px）', restoredMovement > 20,
    `实体脚面位移 ${restoredMovement.toFixed(2)}px`)
  reportFollow('还原负控后再次真拖，薄框与文字跟随判据恢复绿', restored, restoredDrag)
  await captureScreenshot({ path: path.join(OUT, 'city-zoom-restored-follow.png') })
}

// ---------- 第 4 相：放大键与上限夹取 ----------
const zoomedIn = await zoomToLimit('放大', await readView(), 1)
report(`放大到上限 ${ZOOM_MAX}`, near(zoomedIn.zoom, ZOOM_MAX, ZOOM_EPSILON), `实测 ${zoomedIn.zoom}`)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-max.png') })
const oneStep = await stepZoom('上限缩小一步', zoomedIn, -1)

// ---------- 第 5 相：真实滚轮缩放也走同一条跟随判据 ----------
await hideGuideOverlay(page, 120)
await page.mouse.move(700, 450)
await page.mouse.wheel(0, -120)
await page.waitForTimeout(350)
const wheeled = await readView()
report('真鼠标滚轮按一步放大至上限', near(wheeled.zoom, clampZoom(oneStep.zoom + ZOOM_STEP), ZOOM_EPSILON)
  && wheeled.zoom > oneStep.zoom, `${oneStep.zoom} → ${wheeled.zoom}`)
reportFollow('真滚轮缩放之后薄框与文字保持锚点相对比例', oneStep, wheeled)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-wheel.png') })

// ---------- 第 6 相：微信横屏比例与标准尺寸；同一实际投影门、真实点击/拖动/缩放 ----------
// Web 的844 CSS宽会触发正常的窄窗口DOM提示；不能拿它遮住输入后的结果冒充微信触摸失败。
// 先真验该提示，再用1688x780保持相同844:390比例，Cocos可视区仍为960x443.6019。
// 微信844x390的系统安全区和实际输入另由原生开发者工具验收，不在本Web量具中伪装平台。
const viewportEvidence = []
await page.setViewportSize({ width: 844, height: 390 })
// 这一相只验真实 Web 窄窗提示，DOM 遮罩期间保留离线弹窗，宽屏相再走真实关闭按钮。
await openCity({ dismissOfflineReport: false })
const narrowGuardState = () => page.evaluate(() => {
  const overlay = [...document.body.children].find(node => node.style.position === 'fixed'
    && node.textContent?.includes('窗口太窄，画面会小到看不清'))
  return { present: !!overlay, display: overlay ? getComputedStyle(overlay).display : null,
    fullscreen: document.fullscreenElement !== null, width: innerWidth, height: innerHeight }
})
const narrow = await narrowGuardState()
report('Web844宽真实显示窄窗口提示且未误点进入全屏', narrow.present && narrow.display !== 'none'
  && narrow.fullscreen === false, JSON.stringify(narrow))
viewportEvidence.push({ label: 'web-844-narrow-guard', viewport: { width: 844, height: 390 }, guard: narrow })
await captureScreenshot({ path: path.join(OUT, 'city-zoom-web-844-narrow-guard.png') })
for (const [label, width, height] of [
  ['short-360', 960, 360], ['mid-540', 960, 540],
  ['wechat-landscape-ratio', 1688, 780], ['design-640', 960, 640], ['common-600', 960, 600],
]) {
  await page.setViewportSize({ width, height })
  await openCity()
  const guard = await narrowGuardState()
  report(`${label}真实交互前Web窄窗口提示已自然消失`, guard.present && guard.display === 'none'
    && guard.fullscreen === false, JSON.stringify(guard))
  const initial = await readView()
  const targetHeight = 960 * height / width
  report(`${label}实际可视区覆盖目标横屏比例`, initial.found === true
    && near(initial.viewport?.width, 960, 0.1) && near(initial.viewport?.height, targetHeight, 0.1),
    JSON.stringify(initial.viewport))
  if (initial.found !== true) {
    viewportEvidence.push({ label, viewport: { width, height }, initial, failures: ['城景舞台未加载'] })
    continue
  }
  const failures = [...defaultHudFailures(initial), ...cameraFailures(initial, true), ...captionOrderFailures(initial)]
  viewportEvidence.push({ label, viewport: { width, height }, initial, failures })
  hudEvidence.push({ phase: `${label}默认全部屏内建筑文字避开资源板且主堡避开HUD`, snapshot: initial, failures })
  report(`${label}默认全部屏内建筑名字与等级避开资源板且主堡位于HUD间隙`, failures.length === 0,
    failures.length ? failures.slice(0, 4).join('；') : JSON.stringify({ main: initial.keepScreenBox, hud: initial.hud }))
  report(`${label}按实际逻辑高度取景并符合舞台边界`, cameraFailures(initial, true).length === 0,
    JSON.stringify({ expected: expectedDefaultZoom(initial), measured: initial.zoom, limits: cameraLimits(initial) }))
  await verifyResourceControls(label, initial)
  await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-default.png`) })

  const negativeReady = await putMainCaptionInBar()
  report(`${label}HUD负控前置：真实铭牌移动到真实操作栏`, negativeReady)
  try {
    if (negativeReady) {
      await page.waitForTimeout(1200)
      const hidden = await readView()
      const deviations = defaultHudFailures(hidden)
      hudEvidence.push({ phase: `${label}负控：实际铭牌被操作栏覆盖`, snapshot: hidden, failures: deviations })
      report(`${label}相同HUD门抓住真实铭牌遮挡，必须翻红`,
        centeredInSelection(hidden) && deviations.includes('默认HUD门：主堡frame与实际SelectionBar重叠'), deviations.join('；'))
      await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-negative-hud.png`) })
    }
  } finally {
    await restoreMainCaption()
  }
  const restored = await readView()
  const restoredFailures = restoredHudFailures(initial, restored)
  report(label + 'HUD负控还原后全部楼牌、热区和选择状态恢复', restoredFailures.length === 0, restoredFailures.join('；'))
  hudEvidence.push({ phase: `${label}负控还原`, snapshot: restored, failures: restoredFailures })

  const clicked = await clickNodeViaCocos(page, { labelPrefix: KEEP_NAME, within: 'CityNameplates' })
  await page.waitForTimeout(180)
  const selected = await readView()
  report(`${label}真实点击主堡名称可选中对应生产建筑`, clicked.clicked === true
    && selected.selectionState.selectedId === initial.buildings.find(building => building.configId === 'main_city')?.id)
  report(`${label}玩家拖缩前真实收起资源以查看全部建筑文字`, await tapNode('ResourceToggleButton'))
  const zoomed = await preparePan(label, await readView())
  report(`${label}放大后实际资源板保持收起`,
    resourceStateFailures(zoomed, false).length === 0 && resourceCaptionFailures(zoomed).length === 0)
  reportFollow(`${label}真点击放大后可见框和文字仍随锚点`, selected, zoomed)
  // 矮屏放大两次后主堡中心会离开视口。舞台中段的真实空隙仍可起拖。
  const viewport = zoomed.screenViewport
  const hudBoxes = hudControls(zoomed.hud).filter(control => control.drawable).map(control => control.box)
  const origin = [0.42, 0.35, 0.5].flatMap(y => [0.5, 0.6, 0.4].map(x => ({
    x: viewport.x + (x - 0.5) * viewport.width, y: viewport.y + (y - 0.5) * viewport.height,
  }))).find(point => hudBoxes.every(box => validBox(box) && (Math.abs(box.x - point.x) > box.width / 2 + 2
    || Math.abs(box.y - point.y) > box.height / 2 + 2)))
  report(`${label}拖动前置：舞台中段有避开真实HUD的落点`, !!origin)
  if (origin) {
    await drag(zoomed.stageX > 0 ? -90 : 90, 12, origin)
    const moved = await readView()
    const distance = Math.abs(moved.stageX - zoomed.stageX)
    report(`${label}真实拖动舞台移动超过20设计px`, distance > 20, distance.toFixed(2))
    reportFollow(`${label}真拖后所有薄框/名字/等级仍跟随实体`, zoomed, moved)
    await page.waitForTimeout(2200)
    const refreshed = await readView()
    report(`${label}秒级刷新不抢回玩家镜头`, near(refreshed.zoom, moved.zoom, ZOOM_EPSILON)
      && Math.abs(refreshed.stageX - moved.stageX) <= 1
      && Math.abs(refreshed.stageY - moved.stageY) <= 1,
      JSON.stringify({ moved: [moved.stageX, moved.stageY], refreshed: [refreshed.stageX, refreshed.stageY] }))
    reportFollow(`${label}刷新后框/文字仍随原建筑`, moved, refreshed)
    report(`${label}真缩放拖动与刷新后收起保持，屏内全部建筑文字无资源板覆盖`,
      resourceStateFailures(refreshed, false).length === 0 && resourceCaptionFailures(refreshed).length === 0)
    hudEvidence.push({ phase: `${label}玩家真缩放拖动后资源收起出口`, snapshot: refreshed, failures: resourceCaptionFailures(refreshed) })
    viewportEvidence.push({ label, afterInput: refreshed, dragOrigin: origin, dragDistance: distance })
    await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-after-input.png`) })
    report(`${label}回主堡前真实恢复资源展开`, await tapNode('ResourceToggleButton'))
    report(`${label}拖缩后回主堡入口实际命中`, await tapNode('ReturnMainCityButton'))
    const returned = await readView()
    const returnedFailures = [...defaultHudFailures(returned), ...cameraFailures(returned, true), ...captionOrderFailures(returned)]
    report(`${label}回主堡恢复默认倍数与真实主堡选中，主体铭牌避开完整HUD`, near(returned.zoom, expectedDefaultZoom(initial), ZOOM_EPSILON)
      && returned.selectionState.selectedId === initial.buildings.find(building => building.configId === 'main_city')?.id
      && near(returned.stageX, initial.stageX, 1) && near(returned.stageY, initial.stageY, 1)
      && returnedFailures.length === 0, returnedFailures.join('；'))
    hudEvidence.push({ phase: `${label}真实回主堡`, snapshot: returned, failures: returnedFailures })
    await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-returned-main.png`) })
  }
}
const buildCancelEvidence = []
const buildBefore = await readView()
if (buildBefore.buildState.optionIds.length > 0) {
  if (buildBefore.hud.resourcesExpanded) report('建造模态前真实收起资源板', await tapNode('ResourceToggleButton'))
  const before = await zoomToLimit('建造模态前缩小', await readView(), -1)
  const buildPoint = await clickNodeViaCocos(page, { name: 'DetailBuildButton', within: 'city' })
  await page.waitForTimeout(180)
  const choosing = await readView()
  report('真实建造入口进入选空地且保留生产建造选项', buildPoint.clicked === true
    && choosing.selectionState.buildMode === true && choosing.selectionState.selectedId === null
    && choosing.buildState.pickerActive === false && choosing.buildState.optionIds.length > 0)
  const candidates = []
  for (const tile of choosing.buildState.emptyTiles) {
    const point = await page.evaluate(resolveCocosClickPoint, { name: tile.name, within: 'CityGrid' })
    if (point.verified !== true) continue
    const blocked = [...hudControls(choosing.hud), ...resourcePanels(choosing)].filter(control => control.drawable)
      .map(control => control.box).concat(choosing.buildings.filter(visibleCaption)
        .flatMap(building => [building.frame, building.nameBox, building.levelBox]))
      .filter(Boolean).some(box => point.x >= box.x - box.width / 2 - 2 && point.x <= box.x + box.width / 2 + 2
        && point.y >= box.y - box.height / 2 - 2 && point.y <= box.y + box.height / 2 + 2)
    if (!blocked) candidates.push({ tile, point })
  }
  const viewport = page.viewportSize()
  candidates.sort((a, b) => Math.hypot(a.point.x - viewport.width / 2, a.point.y - viewport.height / 2)
    - Math.hypot(b.point.x - viewport.width / 2, b.point.y - viewport.height / 2))
  const empty = candidates[0] ?? null
  report('建造空地前置：实际空格中心在画布内且避开HUD与已有建筑铭牌', empty !== null)
  if (empty !== null) await page.mouse.click(empty.point.x, empty.point.y)
  await page.waitForTimeout(180)
  const picker = await readView()
  report('真实空地点击打开生产ChoiceOverlay并隐藏选择栏', empty !== null
    && picker.buildState.pickerActive === true && picker.selectionState.barActive === false
    && JSON.stringify(picker.buildState.pickerOptionIds) === JSON.stringify(picker.buildState.optionIds))
  const cancelPoint = picker.buildState.pickerCancelUuid
    ? await clickNodeViaCocos(page, { uuid: picker.buildState.pickerCancelUuid, within: 'city' }) : { clicked: false, verified: false }
  await page.waitForTimeout(180)
  const cancelled = await readView()
  report('真实ChoiceCancel退出模态并恢复原建筑选择', cancelPoint.clicked === true && cancelPoint.verified === true
    && cancelled.buildState.pickerActive === false && cancelled.selectionState.buildMode === false
    && cancelled.selectionState.barActive === true && cancelled.selectionState.selectedId === before.selectionState.selectedId)
  const returnPoint = await clickNodeViaCocos(page, { name: 'ReturnMainCityButton', within: 'city' })
  await page.waitForTimeout(220)
  const returned = await readView()
  const mainId = returned.buildings.find(building => building.configId === 'main_city')?.id
  report('取消建造模态后回主堡真实可达且恢复默认镜头', returnPoint.clicked === true && returnPoint.verified === true
    && returned.buildState.pickerActive === false && returned.selectionState.buildMode === false
    && returned.selectionState.selectedId === mainId && cameraFailures(returned, true).length === 0
    && captionOrderFailures(returned).length === 0
    && defaultHudFailures(returned).length === 0)
  if (buildBefore.hud.resourcesExpanded) report('建造模态流程后真实恢复资源展开', await tapNode('ResourceToggleButton'))
  buildCancelEvidence.push({ before, buildPoint, choosing, candidateCount: candidates.length, empty, picker,
    cancelPoint, cancelled, returnPoint, returned, restored: await readView() })
} else {
  console.log('[city-zoom][PREREQ] 当前生产号无可建造选项，ChoiceCancel真实流程未执行')
  if (EXPECT_BUILDINGS < 15) report('新号必须具备真实建造模态前提', false, '实际建造选项为0')
  buildCancelEvidence.push({ notExecuted: '当前生产号无可建造选项', before: buildBefore })
}

// 同一页面真实收起再resize，记录文档与节点身份以区分重载和原组件重建。
const samePageResizeEvidence = []
const resizeViewport = page.viewportSize()
const resizeInitial = await readView()
if (resizeInitial.hud.resourcesExpanded) report('同页resize前实际收起资源', await tapNode('ResourceToggleButton'))
const resizeBefore = await readView()
await page.setViewportSize({ width: 960, height: 640 })
await page.waitForFunction(previousCard => {
  const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
  return Math.abs(window.cc.view.getVisibleSize().height - 640) < 0.1 && view?.card?.uuid !== previousCard
}, resizeBefore.identity.cardUuid, { timeout: 5000 })
const resized = await readView()
report('同页resize重建资源板后保留收起且全部建筑文字无资源覆盖', resourceStateFailures(resized, false).length === 0
  && resourceCaptionFailures(resized).length === 0
  && resized.identity.documentTimeOrigin === resizeBefore.identity.documentTimeOrigin
  && resized.identity.cityUuid === resizeBefore.identity.cityUuid && resized.identity.cardUuid !== resizeBefore.identity.cardUuid
  && resized.selectionState.selectedId === resizeBefore.selectionState.selectedId)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-same-page-resize-hidden.png') })
const expandPoint = await clickNodeViaCocos(page, { name: 'ResourceToggleButton', within: 'city' })
await page.waitForTimeout(220)
const expanded = await readView()
report('同页resize后真实重新展开资源且逐槽对应当前生产文本', expandPoint.clicked === true && expandPoint.verified === true
  && resourceStateFailures(expanded, true).length === 0)
await page.setViewportSize(resizeViewport)
await page.waitForFunction(({ width, height, previousCard }) => {
  const actual = window.cc.view.getVisibleSize()
  const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
  return Math.abs(actual.width - 960) < 0.1 && Math.abs(actual.height - 960 * height / width) < 0.1
    && view?.card?.uuid !== previousCard
}, { ...resizeViewport, previousCard: expanded.identity.cardUuid }, { timeout: 5000 })
const resizeRestored = await readView()
report('同页恢复原尺寸后资源展开与原选择保持', resourceStateFailures(resizeRestored, true).length === 0
  && resizeRestored.identity.documentTimeOrigin === resizeBefore.identity.documentTimeOrigin
  && resizeRestored.selectionState.selectedId === resizeBefore.selectionState.selectedId)
samePageResizeEvidence.push({ originalViewport: resizeViewport, resizeInitial, before: resizeBefore,
  resized, expandPoint, expanded, restored: resizeRestored })

// All preceding gates stay in their original order. This additional owned-account phase restores building state.
const hudEdgeEvidence = await runCityHudEdgeMatrix({ page, backend: BACKEND, playerId: init.data.playerId,
  openCity, readView, report, captureScreenshot, out: OUT, zoomDefault: defaultZoom, zoomStep: ZOOM_STEP,
  expectedDefaultZoom, clampZoom,
  resolveCocosClickPoint, clickNodeViaCocos, defaultHudFailures })

const queueDetailsEvidence = await runCityQueueMatrix({ page, openCity, report, captureScreenshot, out: OUT,
  resolveCocosClickPoint, clickNodeViaCocos, playerId: init.data.playerId })

const reentryEvidence = await firstLogin
report('同号重入达到服务器下发的完整离线窗口', reentryEvidence.samePlayer === true && reentryEvidence.sameLoginWindow === true
  && reentryEvidence.minIdleMinutes === minIdle
  && Number.isSafeInteger(reentryEvidence.idleMs) && reentryEvidence.idleMs >= waitMs, JSON.stringify(reentryEvidence))
report('同号重入至少一次实际关闭离线汇总并记录真实命中与关闭状态（限定首次）', modalExitEvidence.some(item =>
  item.navigation === 1 && item.beforeVisible && item.dismissOfflineReport && item.point?.clicked === true
  && item.point.verified === true && item.afterVisible === false))
report('每次要求关闭的离线汇总均真实退出后才验城景输入', modalExitEvidence.every(item => !item.dismissOfflineReport
  || item.afterVisible === false))
writeFileSync(path.join(OUT, 'city-nameplate-follow.json'), JSON.stringify({
  backend: BACKEND, deviceId, expectedBuildings: EXPECT_BUILDINGS, initial: first,
  hudEvidence, resourceControlEvidence, modalExitEvidence, reentryEvidence, buildCancelEvidence, samePageResizeEvidence,
  zoomEvidence, captionEvidence, followEvidence, viewportEvidence,
  hudEdgeEvidence, queueDetailsEvidence, nameplateOverlapEvidence, errors,
}, null, 2))

await browser.close()
await preview.close()
if (errors.length > 0) {
  console.error(`[city-zoom][FAIL] 页面报错 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`)
  process.exit(1)
}
if (failed > 0) {
  console.error(`[city-zoom][FAIL] ${failed} 条判据未过`)
  process.exit(1)
}
console.log(`[city-zoom] 全绿：默认 ${defaultZoom} 倍对准主堡、屏上 ${first.insideCount}/${first.tileCount} 格；`
  + `缩到 ${ZOOM_MIN} 倍全城 ${zoomedOut.insideCount} 格尽收；截图在 ${OUT}`)
process.exit(0)
