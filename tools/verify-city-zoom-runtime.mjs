/**
 * 职责：内城镜头的运行时验收 —— 默认放大并对准主堡、缩小能看全城、放大键与夹取都真的生效、
 *       玩家动过镜头之后数据刷新不许把镜头抢回去；建筑薄框、名字与等级始终跟随真实脚面。
 * 依赖：`client/build/web-mobile` 产物 + 一台本轮自己的 dev 后端（`BACKEND_ORIGIN`）+ Playwright。
 *
 * <p>为什么需要它：这一格改的是"默认看得见什么"。默认放大时屏上只剩主堡周围那几栋 ——
 * 这件事**只有运行时数得清**（36 格里几格落在视口内），源码里读不出来；
 * 而"缩到 1 倍能看全城"是它的对照组：两个读数必须一起变，只报一个等于没量。
 *
 * <p>缩放倍数与步长从 `CityPanelView.ts` 现读（不在量具里抄第二份）；
 * 点击走**真鼠标坐标**（共用相机往返 + 引擎 hitTest），不是 `emit` —— 这一格要验的正是"玩家点得到"。
 *
 * 退出码：0 全绿；1 判据失败；2 前置不满足。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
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
const ZOOM_STEP = constant('CITY_ZOOM_STEP')
if (![ZOOM_MIN, ZOOM_MAX, ZOOM_DEFAULT, ZOOM_STEP].every((value) => Number.isFinite(value))) {
  console.error(`[city-zoom][前置] 从 ${VIEW_SOURCE} 读不到缩放常量`)
  process.exit(2)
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

const preview = await startPreviewServer({ root: ROOT, backend: BACKEND, port: PORT })
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.addInitScript((value) => localStorage.setItem('ironoath.deviceId', value), deviceId)
const page = await context.newPage()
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
 * <p>**几何全部在舞台本地坐标里算**，不换算屏幕像素：舞台本地点 p 落到面板坐标是
 * `stage.position + p * zoom`，而面板原点就是屏幕中心、面板尺寸就是 `view.getVisibleSize()`。
 * 这条路不依赖"世界原点在哪儿"（它在设计区左下角，不在屏幕中心 —— 量具里抄错过一次，
 * 见 `tools/lib/node-screen-pos.mjs` 的注释），也不受视口像素与设计分辨率的比例影响。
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
  const keepCenterLocal = keepNode === null || keepIcon === null || keepBox === null ? null : {
    x: keepNode.position.x + keepIcon.position.x + (0.5 - keepBox.anchorX) * keepBox.width,
    y: keepNode.position.y + keepIcon.position.y + (0.5 - keepBox.anchorY) * keepBox.height,
  }
  const keepBounds = keepNode === null || keepIcon === null || keepBox === null ? null : {
    left: panelX(keepNode.position.x + keepIcon.position.x - keepBox.anchorX * keepBox.width),
    right: panelX(keepNode.position.x + keepIcon.position.x + (1 - keepBox.anchorX) * keepBox.width),
    bottom: panelY(keepNode.position.y + keepIcon.position.y - keepBox.anchorY * keepBox.height),
    top: panelY(keepNode.position.y + keepIcon.position.y + (1 - keepBox.anchorY) * keepBox.height),
  }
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
      return { tile: tile?.node.name ?? null, configId: row.configId, gridX: row.gridX, gridY: row.gridY,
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
  const resourcePlate = find(city, 'ResourcePlate')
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
  const buildings = grid.children.filter(tile => /^Grid-\d+$/.test(tile.name)).flatMap(tile => {
    const icon = tile.getChildByName('BuildingIcon')
    const sprite = icon?.getComponent('cc.Sprite') ?? null
    if (!drawable(icon, sprite) || !sprite.spriteFrame || sprite.color.a <= 0) return []
    const refs = refsByTile.get(tile.name)
    const frame = refs?.nameplate ?? null
    const name = nameNode(tile)
    const level = refs?.levelLabel?.node ?? null
    const nameLabel = name?.getComponent('cc.Label') ?? null
    const levelLabel = level?.getComponent('cc.Label') ?? null
    const plate = platesByTile.get(tile.name)
    const row = plate ? rowsByPlate.get(`${plate.gridX}:${plate.gridY}`) : undefined
    const iconBox = icon.getComponent('cc.UITransform')
    const footRatio = row && artFamilies ? artFamilies.buildingArtFootRatio(row.configId) : Number.NaN
    const expectedFrame = row && artFamilies ? artFamilies.FAMILY_ASSETS?.building?.[row.configId]?.split('/').at(-1) : null
    const entityFootLocalY = iconBox && Number.isFinite(footRatio) ? iconBox.height * (footRatio - iconBox.anchorY) : Number.NaN
    const foot = Number.isFinite(entityFootLocalY) ? screenPoint(icon, 0, entityFootLocalY) : null
    const base = screenPoint(tile)
    const footDistance = foot && base ? Math.hypot(foot.x - base.x, foot.y - base.y) : null
    const footGeometryValid = !!row && !!artFamilies && Number.isFinite(footRatio) && footRatio >= 0 && footRatio <= 1
      && sprite.trim === false && expectedFrame === sprite.spriteFrame.name
      && footDistance !== null && footDistance <= 0.5
    return [{ tile: tile.name, id: row?.id ?? null, configId: row?.configId ?? null, name: String(nameLabel?.string ?? ''),
      level: String(levelLabel?.string ?? ''), art: sprite.spriteFrame.name,
      foot, base, footGeometryValid, footVerified: foot !== null && base !== null
        && Number.isFinite(foot.roundTripDrift) && foot.roundTripDrift <= 0.5
        && Number.isFinite(base.roundTripDrift) && base.roundTripDrift <= 0.5,
      footMetadata: { configId: row?.configId ?? null, expectedFrame, footRatio: Number.isFinite(footRatio) ? footRatio : null,
        trim: sprite.trim, anchorY: iconBox?.anchorY ?? null, entityFootLocalY: Number.isFinite(entityFootLocalY) ? entityFootLocalY : null,
        footDistance },
      frame: screenBox(frame), nameBox: screenBox(name), levelBox: screenBox(level),
      iconBox: screenBox(icon),
      captionNodes: measuredSubtree(refs?.labelAnchor ?? null),
      renderOrder: { icon: renderOrders.get(icon), frame: renderOrders.get(frame),
        nameBox: renderOrders.get(name), levelBox: renderOrders.get(level) },
      frameDrawable: drawable(frame, frame?.getComponent('cc.Graphics')),
      nameDrawable: drawable(name, nameLabel) && nameLabel.color.a > 0 && nameLabel.string !== '',
      levelDrawable: drawable(level, levelLabel) && levelLabel.color.a > 0 && levelLabel.string !== '' }]
  })
  // HUD 与建筑使用同一真实相机口径；登记绘制不代表没有被后绘制的操作栏盖住。
  const selectionBar = find(city, 'SelectionBar')
  const selectionBackground = selectionBar?.getChildByName('SelectionBarBackground') ?? null
  const resourceGraphics = resourcePlate?.getComponent('cc.Graphics') ?? null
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
    return { name, uuid: node?.uuid ?? null, active: node?.activeInHierarchy === true,
      box: screenBox(node), drawable: drawable(node, component), parts, fullBox,
      caption: String(node?.getChildByName('Caption')?.getComponent('cc.Label')?.string ?? '') }
  }
  const guideBubble = find(scene, 'GuideBubble')
  const giftPopup = find(scene, 'giftPopup')
  const hudLabel = (name) => {
    const node = find(city, name)
    const label = node?.getComponent('cc.Label') ?? null
    return { box: screenBox(node), drawable: drawable(node, label) && label.color.a > 0 && label.string !== '',
      text: String(label?.string ?? '') }
  }
  return {
    found: true,
    zoom: Number(zoom.toFixed(4)),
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
    hud: { selectionBar: { box: screenBox(selectionBar),
      backgroundMetadata: selectionBackground?.getComponent('cc.Graphics') != null,
      drawable: drawable(selectionBackground, selectionBackground?.getComponent('cc.Graphics') ?? null) },
      header: hudLabel('Header'), queue: hudLabel('Queue'),
      resourcePlate: { box: screenBox(resourcePlate), backgroundMetadata: resourceGraphics != null,
        drawable: drawable(resourcePlate, resourceGraphics) && resourceGraphics.fillColor.a > 0,
        renderOrder: renderOrders.get(resourcePlate) },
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
    if (building.configId !== row.configId || building.name !== row.name || building.level !== row.level) {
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

/** 只比较真实投影、屏内交集与实测绘制次序，不复制资源排版或镜头构图公式。 */
const resourceCaptionFailures = snapshot => {
  const resource = snapshot.hud?.resourcePlate
  if (!resource?.drawable || !validBox(resource.box)) return []
  if (!validBox(snapshot.screenViewport)) return ['默认HUD门：屏内铭牌缺少实际画布像素边界']
  const failures = []
  for (const building of snapshot.buildings) {
    for (const [key, drawableKey] of [['nameBox', 'nameDrawable'], ['levelBox', 'levelDrawable']]) {
      if (building[drawableKey] !== true) continue
      const box = building[key]
      if (!validBox(box)) { failures.push(`默认HUD门：${building.tile}.${key}真实投影缺失`); continue }
      if (!overlaps(box, snapshot.screenViewport)) continue
      const captionOrder = building.renderOrder?.[key]
      const resourceOrder = resource.renderOrder
      if (!captionOrder?.camera || captionOrder.camera !== resourceOrder?.camera
        || !Number.isFinite(captionOrder.index) || !Number.isFinite(resourceOrder?.index)) {
        failures.push(`默认HUD门：${building.tile}.${key}与资源板的同相机绘制顺序缺失`)
      } else if (resourceOrder.index > captionOrder.index && overlaps(box, resource.box, snapshot.screenViewport)) {
        failures.push(`默认HUD门：${building.tile}.${key}与后绘制实际ResourcePlate重叠`)
      }
    }
  }
  return failures
}

/** 默认镜头检查全部屏内铭牌；主动拖缩后用真实收起资源验证玩家出口。 */
const defaultHudFailures = (snapshot) => {
  const failures = [...resourceCaptionFailures(snapshot)]
  const mains = snapshot.buildings.filter(building => building.configId === 'main_city')
  if (mains.length !== 1) return ['默认HUD门：必须有且仅有一栋真实主堡']
  const main = mains[0]
  const hud = snapshot.hud
  if (!snapshot.keepDrawable || !validBox(snapshot.keepScreenBox)) failures.push('默认HUD门：主堡真实Sprite投影或登记绘制缺失')
  if (!main.frameDrawable || !main.nameDrawable || !main.levelDrawable) failures.push('默认HUD门：主堡薄框、名字或级数未登记绘制')
  if (hud?.selectionBar?.backgroundMetadata !== true || !validBox(hud?.selectionBar?.box)) failures.push('默认HUD门：实际SelectionBar背景元数据或四角投影缺失')
  for (const key of ['frame', 'nameBox', 'levelBox']) {
    if (!validBox(main[key])) failures.push(`默认HUD门：主堡${key}真实投影缺失`)
    else if (hud?.selectionBar?.drawable === true && validBox(hud.selectionBar.box) && overlaps(main[key], hud.selectionBar.box)) {
      failures.push(`默认HUD门：主堡${key}与实际SelectionBar重叠`)
    }
  }
  for (const key of ['header', 'queue']) {
    const text = hud?.[key]
    if (!text?.drawable || !validBox(text.box)) failures.push(`默认HUD门：真实${key}文字绘制或四角投影缺失`)
    else if (validBox(snapshot.keepScreenBox) && overlaps(snapshot.keepScreenBox, text.box)) {
      failures.push(`默认HUD门：主堡Sprite与真实${key}文字盒重叠`)
    }
  }
  // 资源实底是后绘制的真实HUD，单看Header/Queue不能覆盖它对主体或铭牌的遮挡。
  const resource = hud?.resourcePlate
  if (resource?.backgroundMetadata !== true || !validBox(resource?.box)) failures.push('默认HUD门：真实资源板背景或投影缺失')
  if (resource?.drawable && validBox(resource.box)) {
    for (const [key, box] of [['主体', snapshot.keepScreenBox], ['frame', main.frame], ['nameBox', main.nameBox], ['levelBox', main.levelBox]]) {
      if (validBox(box) && overlaps(box, resource.box)) failures.push(`默认HUD门：主堡${key}与实际ResourcePlate重叠`)
    }
  }
  // 直接量实际HUD间隙，不把生产构图helper的平移/尺寸公式复制成“期望”。
  const joint = [snapshot.keepScreenBox, main.frame, main.nameBox, main.levelBox]
  if (joint.every(validBox) && validBox(hud?.selectionBar?.box)
      && ['header', 'queue'].every(key => hud?.[key]?.drawable && validBox(hud[key].box))) {
    const jointTop = Math.min(...joint.map(box => box.y - box.height / 2))
    const jointBottom = Math.max(...joint.map(box => box.y + box.height / 2))
    const hudTop = Math.max(...['header', 'queue'].map(key => hud[key].box.y + hud[key].box.height / 2))
    const hudBottom = hud.selectionBar.box.y - hud.selectionBar.box.height / 2
    if (jointTop < hudTop - 0.5) failures.push('默认HUD门：主堡主体与铭牌联合上沿侵入顶部文字带')
    if (jointBottom > hudBottom + 0.5) failures.push('默认HUD门：主堡主体与铭牌联合下沿侵入操作栏')
  }
  return failures
}

const resourceControlEvidence = []
const resourceStateFailures = (snapshot, expanded) => {
  const hud = snapshot.hud
  const failures = []
  if (hud?.resourcesExpanded !== expanded || hud.resourcePlate?.drawable !== expanded) failures.push('资源展开状态与真实背景不一致')
  if (!Array.isArray(hud?.resources) || hud.resources.length !== 6 || !Array.isArray(hud.expectedResources)) return [...failures, '六个实际资源槽或生产文本缺失']
  for (const [index, slot] of hud.resources.entries()) {
    const expected = hud.expectedResources[index] ?? ''
    if (slot.text !== expected || slot.drawable !== (expanded && expected !== '')) failures.push(`资源槽${index}文本或实际绘制不符生产状态`)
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

/** Cocos同相机的真实UI子树按兄弟序遍历绘制，框和文字必须晚于全部建筑实体。 */
const captionOrderFailures = snapshot => {
  const failures = [...buildingSourceFailures(snapshot)]
  if (!snapshot.buildings.length) return ['没有可测的真实铭牌']
  for (const caption of snapshot.buildings) {
    if (!caption.frameDrawable || !caption.nameDrawable || !caption.levelDrawable) failures.push(`${caption.tile}: 真实铭牌未绘制`)
    for (const key of ['frame', 'nameBox', 'levelBox']) {
      const order = caption.renderOrder?.[key]
      for (const body of snapshot.buildings) {
        const entity = body.renderOrder?.icon
        if (!order || !entity || !order.camera || order.camera !== entity.camera || order.index <= entity.index) {
          failures.push(`${caption.tile}.${key}: 未在${body.tile}真实楼体之后绘制`)
        }
      }
    }
  }
  return failures
}
const captionBodyOverlaps = snapshot => {
  const main = snapshot.buildings.find(building => building.configId === 'main_city')
  if (!main?.frame) return []
  return snapshot.buildings.filter(body => body.configId !== 'main_city' && body.iconBox
    && Math.abs(main.frame.x - body.iconBox.x) < (main.frame.width + body.iconBox.width) / 2
    && Math.abs(main.frame.y - body.iconBox.y) < (main.frame.height + body.iconBox.height) / 2)
    .map(body => ({ configId: body.configId, name: body.name, iconBox: body.iconBox, renderOrder: body.renderOrder.icon,
      mainCaptionOrder: main.renderOrder.frame }))
}

/**
 * 同一栋楼前后两次实测的框/文字中心与盒子尺寸，都必须服从它自己的脚面与实测 zoom。
 * 不检查 parent；负控移到固定面板后仍送进这一条，必须由真正的投影偏差判红。
 */
const attachmentFailures = (before, after, slack = 1.5) => {
  const failures = [...buildingSourceFailures(before), ...buildingSourceFailures(after)]
  if (before.buildings.length === 0) return ['没有可测的真实建筑']
  const ratio = after.zoom / before.zoom
  if (!Number.isFinite(ratio) || ratio <= 0) return ['缩放读数无效']
  const live = new Map(after.buildings.map(building => [building.tile, building]))
  for (const old of before.buildings) {
    const current = live.get(old.tile)
    if (!current?.foot || !old.foot) { failures.push(`${old.tile}: 真实脚面缺失`); continue }
    if (old.footVerified !== true || current.footVerified !== true) {
      failures.push(`${old.tile}: 脚面相机投影往返校验失败`); continue
    }
    if (old.footGeometryValid !== true || current.footGeometryValid !== true) {
      failures.push(`${old.tile}: 实体脚面未贴合基座、trim或生产素材脚面元数据错误`); continue
    }
    if (![old, current].every(building => building.frameDrawable && building.nameDrawable && building.levelDrawable)) {
      failures.push(`${old.tile}: 框/名字/等级未登记绘制`); continue
    }
    for (const key of ['frame', 'nameBox', 'levelBox']) {
      const a = old[key], b = current[key]
      if (!a || !b) { failures.push(`${old.tile}.${key}: 投影盒缺失`); continue }
      if (a.verified !== true || b.verified !== true) {
        failures.push(`${old.tile}.${key}: 相机投影往返校验失败`); continue
      }
      const drift = Math.hypot((b.x - current.foot.x) - (a.x - old.foot.x) * ratio,
        (b.y - current.foot.y) - (a.y - old.foot.y) * ratio)
      const sizeDrift = Math.max(Math.abs(b.width - a.width * ratio), Math.abs(b.height - a.height * ratio))
      if (!Number.isFinite(drift) || !Number.isFinite(sizeDrift) || drift > slack || sizeDrift > slack) {
        failures.push(`${old.tile}.${key}: 脚面相对偏差=${drift.toFixed(2)}px，盒尺寸偏差=${sizeDrift.toFixed(2)}px`)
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
    `${before.buildings.length} 栋，zoom ${before.zoom} → ${after.zoom}${failures.length ? `；${failures.slice(0, 3).join('；')}` : '；框/名字/等级均跟随脚面'}`)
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

const first = await readView()
if (first.found !== true) {
  console.error(`[city-zoom][前置] 读不到城景舞台：${JSON.stringify(first)}`)
  await browser.close()
  await preview.close()
  process.exit(2)
}
console.log(`[city-zoom] 视口 ${first.viewport.width}x${first.viewport.height}，36 格落点读到 ${first.tileCount} 个`)
console.log(`[city-zoom] 后端 ${BACKEND}，设备号=${deviceId}，期望真实建筑至少 ${EXPECT_BUILDINGS} 栋`)

// ---------- 第 1 相：默认就是放大 + 对准主堡 ----------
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
report('生产素材的真实实体脚面贴合每栋建筑基座（≤0.5屏幕px，trim=false）',
  first.buildingFootSource !== null && first.buildings.length > 0 && first.buildings.every(building => building.footGeometryValid),
  `脚面源=${first.buildingFootSource}；${first.buildings.map(building => `${building.name}:${JSON.stringify(building.footMetadata)}`).join('；')}`)
report('每栋真实建筑的薄框、名字与等级都登记绘制', first.buildings.length > 0
  && first.buildings.every(building => building.frameDrawable && building.nameDrawable && building.levelDrawable),
  first.buildings.map(building => `${building.name}:框=${building.frameDrawable}/名=${building.nameDrawable}/级=${building.levelDrawable}`).join('；'))
report('薄框与文字的投影坐标通过相机往返校验', first.buildings.length > 0
  && first.buildings.every(building => building.footVerified
    && ['frame', 'nameBox', 'levelBox'].every(key => building[key]?.verified === true)),
  `${first.buildings.length} 栋，框/名字/等级各四角与中心往返偏差≤0.5世界单位`)
report(`默认缩放 = 源码常量 ${ZOOM_DEFAULT}`, near(first.zoom, ZOOM_DEFAULT), `实测 ${first.zoom}`)
/**
 * 水平对准主堡，纵向构图由真实主体+铭牌与HUD的间隙独立验收。
 * 低高度横屏不能再要求“主体居中”：底部铭牌也必须看得见。
 */
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value))
const maxX = first.viewport.width * (first.zoom - 1) / 2
const maxY = first.viewport.height * (first.zoom - 1) / 2
const expectedX = first.keepCenterLocal === null ? Number.NaN : clamp(-first.keepCenterLocal.x * first.zoom, maxX)
report('默认镜头水平对准真实主堡（夹取后±1px）',
  first.keepCenterLocal !== null
  && Math.abs(first.stageX - expectedX) <= 1,
  first.keepLocal === null ? '屏上找不到「主城」那一格'
    : `stageX=${first.stageX} 期望=${expectedX.toFixed(1)}`)
report('默认安全构图仍遵守舞台铺满边界，不露底',
  Math.abs(first.stageX) <= maxX + 1 && Math.abs(first.stageY) <= maxY + 1,
  `stage=(${first.stageX}, ${first.stageY})，边界=(${maxX}, ${maxY})`)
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
/**
 * "只显示主城周围建筑"的可计算口径：默认这一屏里落点可见的格子必须**少于全部**、且不止一格。
 * 只报"少于一半"是拍脑袋的阈值 —— 真正要钉的是"不是全城尽收"，所以用 < 36 与 ≥ 2 两条边。
 */
report('默认放大时屏上只有主堡周围那几栋（不是全城尽收）',
  first.insideCount < first.tileCount && first.insideCount >= 2,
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

// 同门负控：先经生产renderSelection展开真实栏，再把真实铭牌与文字移到栏心。
const putMainCaptionInBar = () => page.evaluate(() => {
  const scene = window.cc.director.getScene()
  const cityView = scene.getComponentInChildren('CityPanelView')
  const row = cityView?.panel?.rows?.find(row => row.configId === 'main_city')
  const refs = row ? cityView.gridTiles.find(tile => tile.plate.gridX === row.gridX && tile.plate.gridY === row.gridY) : null
  const city = scene.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city') ?? null
  const bar = city?.getChildByName('Card')?.getChildByName('SelectionBar') ?? null
  const barBox = bar?.getComponent('cc.UITransform') ?? null
  const anchorBox = refs?.labelAnchor?.getComponent('cc.UITransform') ?? null
  const nodes = [refs?.nameplate, refs?.nameLabel?.node, refs?.levelLabel?.node]
  if (!row || !barBox || !anchorBox || nodes.some(node => !node?.activeInHierarchy)
    || typeof cityView?.renderSelection !== 'function') return false
  globalThis.__cityZoomHudRestore = { nodes: nodes.map(node => ({ node, position: node.position.clone() })), cityView,
    selectedId: cityView.selectedId, buildMode: cityView.buildMode, barActive: bar.active }
  cityView.selectedId = row.id
  cityView.buildMode = false
  cityView.renderSelection(row)
  bar.active = true
  const destination = anchorBox.convertToNodeSpaceAR(barBox.convertToWorldSpaceAR(new window.cc.Vec3(0, 0, 0)))
  if (![destination.x, destination.y, destination.z].every(Number.isFinite)) return false
  const dx = destination.x - nodes[0].position.x, dy = destination.y - nodes[0].position.y
  for (const node of nodes) node.setPosition(new window.cc.Vec3(node.position.x + dx, node.position.y + dy, node.position.z))
  return true
})
const restoreMainCaption = () => page.evaluate(() => {
  const saved = globalThis.__cityZoomHudRestore
  if (!saved) return
  for (const entry of saved.nodes) entry.node.setPosition(entry.position)
  saved.cityView.selectedId = saved.selectedId
  saved.cityView.buildMode = saved.buildMode
  saved.cityView.renderSelection(saved.cityView.panel?.rows.find(row => row.id === saved.selectedId) ?? null)
  saved.cityView.selectionBar.active = saved.barActive
  delete globalThis.__cityZoomHudRestore
})
const hudNegativeReady = await putMainCaptionInBar()
report('HUD负控前置：真实主堡铭牌与文字移到真实操作栏中心', hudNegativeReady)
try {
  if (hudNegativeReady) {
    await page.waitForTimeout(180)
    const hidden = await readView()
    const hiddenMain = hidden.buildings.find(building => building.configId === 'main_city')
    const deviations = defaultHudFailures(hidden)
    const barBox = hidden.hud?.selectionBar?.box
    report('HUD负控：真实薄框与文字仍登记绘制且薄框位于栏心', !!hiddenMain?.frameDrawable
      && hiddenMain.nameDrawable && hiddenMain.levelDrawable && !!hiddenMain.frame && !!barBox
      && hidden.hud.selectionBar.drawable === true
      && Math.hypot(hiddenMain.frame.x - barBox.x, hiddenMain.frame.y - barBox.y) <= 0.5)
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
  const restoredFailures = defaultHudFailures(restored)
  const positions = snapshot => {
    const main = snapshot.buildings.find(building => building.configId === 'main_city')
    return main ? [main.frame, main.nameBox, main.levelBox] : null
  }
  hudEvidence.push({ phase: 'HUD负控还原后默认可见性门恢复绿', snapshot: restored, failures: restoredFailures })
  report('HUD负控还原后同一可见性门恢复绿，真实框/文字投影回到首相', restoredFailures.length === 0
    && JSON.stringify(positions(restored)) === JSON.stringify(positions(first))
    && JSON.stringify(restored.selectionState) === JSON.stringify(first.selectionState), restoredFailures.join('；'))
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
  view.renderSelection(view.panel.rows.find(row => row.id === saved.selectedId) ?? null)
  view.selectionBar.active = saved.barActive
}, first.selectionState)

// ---------- 第 2 相：缩小到下限 ⇒ 全城尽收 ----------
const stepsDown = Math.ceil((ZOOM_DEFAULT - ZOOM_MIN) / ZOOM_STEP) + 1
let tapped = 0
for (let i = 0; i < stepsDown; i += 1) {
  if (await tapNode('ZoomOutButton')) tapped += 1
}
report('缩小键点得到（真鼠标坐标命中）', tapped === stepsDown, `${tapped}/${stepsDown} 次命中`)
const zoomedOut = await readView()
const overviewCaptionFailures = captionOrderFailures(zoomedOut)
const mainBodyOverlaps = captionBodyOverlaps(zoomedOut)
captionEvidence.push({ phase: '全城真实铭牌覆盖全部楼体', snapshot: zoomedOut, failures: overviewCaptionFailures, mainBodyOverlaps })
report('全城铭牌与文字均晚于全部实体，主堡铭牌与前庭相交仍处于其上方', overviewCaptionFailures.length === 0,
  overviewCaptionFailures.length ? overviewCaptionFailures.slice(0, 3).join('；') : JSON.stringify(mainBodyOverlaps))
reportFollow('缩小键之后薄框与文字随建筑同比例移动/缩小', first, zoomedOut)
report(`缩小到下限 ${ZOOM_MIN}（夹取生效，不多缩）`, near(zoomedOut.zoom, ZOOM_MIN), `实测 ${zoomedOut.zoom}`)
report('缩小后 36 格全在视口里（对照组：这才是"全城尽收"）',
  zoomedOut.insideCount === zoomedOut.tileCount, `${zoomedOut.insideCount}/${zoomedOut.tileCount} 格可见`)
report('缩到 1 倍时舞台回到居中（不露底图外的深色底）',
  Math.abs(zoomedOut.stageX) <= 1 && Math.abs(zoomedOut.stageY) <= 1,
  `stage=(${zoomedOut.stageX}, ${zoomedOut.stageY})`)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-full.png') })
// 实测存在天然遮挡时验证同点收起出口；无遮挡时仍验证完整生产铭牌与真实资源板。
const plateBox = zoomedOut.hud.resourcePlate?.box
// 体力资源行本身有合法点击入口；使用服务端资源顺序排除该行，量具只验证资源板的拦截。
const staminaIndexes = await page.evaluate(() => {
  const cityView = window.cc.director.getScene().getComponentInChildren('CityPanelView')
  return (cityView?.panel?.resourceLines ?? []).flatMap((line, index) => line.type === 'STAMINA' ? [index] : [])
})
const staminaBoxes = staminaIndexes.map(index => zoomedOut.hud.resources[index]?.box).filter(Boolean)
const resourceCoveredTarget = plateBox && zoomedOut.buildings.find(building => building.configId !== 'main_city'
  && building.id !== zoomedOut.selectionState.selectedId
  && building.nameBox?.verified && building.nameBox.x > plateBox.x - plateBox.width / 2 + 2
  && building.nameBox.x < plateBox.x + plateBox.width / 2 - 2
  && building.nameBox.y > plateBox.y - plateBox.height / 2 + 2
  && building.nameBox.y < plateBox.y + plateBox.height / 2 - 2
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
  if (zoomedOut.hud.resourcePlate?.backgroundMetadata !== true || !validBox(plateBox)
    || !validBox(zoomedOut.screenViewport)) failures.push('全城资源无遮挡门：资源板或实际画布投影缺失')
  report('全城资源展开时全部生产铭牌无资源板覆盖', failures.length === 0, failures.join('；'))
  resourceControlEvidence.push({ phase: '全城资源板后方真实建筑出口', mode: 'UNOBSTRUCTED',
    snapshot: zoomedOut, failures, expectedBuildings: EXPECT_BUILDINGS, staminaIndexes, staminaBoxes })
}

// ---------- 第 3 相：玩家动过镜头之后，数据刷新不许抢回去 ----------
// 先放大一步（1 → 1.3）：1 倍时夹取上限为 0、舞台恒居中，"没回中"这条会恒真（假绿）。
await tapNode('ZoomInButton')
const beforeDrag = await readView()
reportFollow('放大键之后薄框与文字随建筑同比例移动/放大', zoomedOut, beforeDrag)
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
  Math.abs(afterTick.stageX - dragged.stageX) <= 1 && Math.abs(afterTick.stageY - dragged.stageY) <= 1,
  `拖后 (${dragged.stageX}, ${dragged.stageY}) → 刷新后 (${afterTick.stageX}, ${afterTick.stageY})`)

// 同页负控：临时把一个名字移到固定面板、保持当前世界变换，再真拖镜头。
// 不能以“名字不在父节点里”为失败理由；readView 继续投影它的真实 reference。
const detached = await page.evaluate(() => {
  const scene = window.cc.director.getScene()
  const view = scene.getComponentInChildren('CityPanelView')
  const card = scene.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city')?.getChildByName('Card')
  const refs = view?.gridTiles.find(tile => tile.icon.activeInHierarchy && tile.nameLabel.string)
  const tile = refs?.node
  const name = refs?.nameLabel.node ?? null
  if (!name || !card) return false
  globalThis.__cityZoomDetachedName = { node: name, tileUuid: tile.uuid, parent: name.parent,
    position: name.position.clone(), scale: name.scale.clone(), rotation: name.rotation.clone(), sibling: name.getSiblingIndex() }
  name.setParent(card, true)
  return true
})
report('负控前置：真实名字保世界变换移到固定面板', detached)
if (detached) {
  const frozen = await readView()
  const moved = attachmentFailures(afterTick, frozen)
  report('负控前置：移父节点当下没有改变文字屏幕几何', moved.length === 0, moved.slice(0, 3).join('；'))
  await drag(-90, -30)
  const broken = await readView()
  const deviations = attachmentFailures(frozen, broken)
  const footMoved = frozen.buildings.some(old => {
    const live = broken.buildings.find(building => building.tile === old.tile)
    return old.foot && live?.foot && Math.hypot(live.foot.x - old.foot.x, live.foot.y - old.foot.y) > 20
  })
  followEvidence.push({ phase: '负控：固定面板名字必须被同一几何门抓住', before: frozen, after: broken, failures: deviations })
  report('负控：真拖后建筑脚面确实移动', footMoved)
  report('负控：同一跟随判据抓到名字脱离（必须红）',
    deviations.some(failure => failure.includes('.nameBox: 脚面相对偏差=')), deviations.slice(0, 3).join('；'))
  await captureScreenshot({ path: path.join(OUT, 'city-zoom-negative-fixed-name.png') })
  await page.evaluate(() => {
    const saved = globalThis.__cityZoomDetachedName
    saved.node.setParent(saved.parent)
    saved.node.setPosition(saved.position)
    saved.node.setScale(saved.scale)
    saved.node.setRotation(saved.rotation)
    saved.node.setSiblingIndex(saved.sibling)
    delete globalThis.__cityZoomDetachedName
  })
  const restored = await readView()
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
for (let i = 0; i < 12; i += 1) {
  await tapNode('ZoomInButton')
}
const zoomedIn = await readView()
reportFollow('放大到上限之后薄框与文字保持脚面相对比例', afterTick, zoomedIn)
report(`放大到上限 ${ZOOM_MAX}（夹取生效）`, near(zoomedIn.zoom, ZOOM_MAX), `实测 ${zoomedIn.zoom}`)
await tapNode('ZoomOutButton')
const oneStep = await readView()
reportFollow('上限缩小一步之后薄框与文字保持脚面相对比例', zoomedIn, oneStep)
report(`放大键与缩小键都按步长 ${ZOOM_STEP} 走`, near(oneStep.zoom, ZOOM_MAX - ZOOM_STEP, 0.03),
  `实测 ${oneStep.zoom}（期望 ${(ZOOM_MAX - ZOOM_STEP).toFixed(2)}）`)
await captureScreenshot({ path: path.join(OUT, 'city-zoom-max.png') })

// ---------- 第 5 相：真实滚轮缩放也走同一条跟随判据 ----------
await hideGuideOverlay(page, 120)
await page.mouse.move(700, 450)
await page.mouse.wheel(0, -120)
await page.waitForTimeout(350)
const wheeled = await readView()
report('真鼠标滚轮改变缩放倍数', !near(wheeled.zoom, oneStep.zoom), `${oneStep.zoom} → ${wheeled.zoom}`)
reportFollow('真滚轮缩放之后薄框与文字保持脚面相对比例', oneStep, wheeled)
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
  const failures = [...defaultHudFailures(initial), ...buildingSourceFailures(initial), ...captionOrderFailures(initial)]
  viewportEvidence.push({ label, viewport: { width, height }, initial, failures })
  hudEvidence.push({ phase: `${label}默认全部屏内建筑文字避开资源板且主堡避开HUD`, snapshot: initial, failures })
  report(`${label}默认全部屏内建筑名字与等级避开资源板且主堡位于HUD间隙`, failures.length === 0,
    failures.length ? failures.slice(0, 4).join('；') : JSON.stringify({ main: initial.keepScreenBox, hud: initial.hud }))
  report(`${label}默认1.5倍且舞台铺满边界有效`, near(initial.zoom, ZOOM_DEFAULT)
    && Math.abs(initial.stageX) <= initial.viewport.width * (initial.zoom - 1) / 2 + 1
    && Math.abs(initial.stageY) <= initial.viewport.height * (initial.zoom - 1) / 2 + 1)
  await verifyResourceControls(label, initial)
  await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-default.png`) })

  const negativeReady = await putMainCaptionInBar()
  report(`${label}HUD负控前置：真实铭牌移动到真实操作栏`, negativeReady)
  try {
    if (negativeReady) {
      await page.waitForTimeout(180)
      const hidden = await readView()
      const deviations = defaultHudFailures(hidden)
      hudEvidence.push({ phase: `${label}负控：实际铭牌被操作栏覆盖`, snapshot: hidden, failures: deviations })
      report(`${label}相同HUD门抓住真实铭牌遮挡，必须翻红`,
        deviations.includes('默认HUD门：主堡frame与实际SelectionBar重叠'), deviations.join('；'))
      await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-negative-hud.png`) })
    }
  } finally {
    await restoreMainCaption()
  }
  const restored = await readView()
  const restoredFailures = defaultHudFailures(restored)
  const mainBoxes = snapshot => {
    const main = snapshot.buildings.find(building => building.configId === 'main_city')
    return main ? [main.frame, main.nameBox, main.levelBox] : null
  }
  report(`${label}HUD负控还原后几何完全还原且同一门恢复绿`, restoredFailures.length === 0
    && JSON.stringify(mainBoxes(restored)) === JSON.stringify(mainBoxes(initial)), restoredFailures.join('；'))
  hudEvidence.push({ phase: `${label}负控还原`, snapshot: restored, failures: restoredFailures })

  const clicked = await clickNodeViaCocos(page, { labelPrefix: KEEP_NAME, within: 'CityNameplates' })
  await page.waitForTimeout(180)
  const selected = await readView()
  report(`${label}真实点击主堡名称可选中对应生产建筑`, clicked.clicked === true
    && selected.selectionState.selectedId === initial.buildings.find(building => building.configId === 'main_city')?.id)
  report(`${label}玩家拖缩前真实收起资源以查看全部建筑文字`, await tapNode('ResourceToggleButton'))
  report(`${label}放大键实际命中`, await tapNode('ZoomInButton'))
  const zoomed = await readView()
  report(`${label}放大键确实改变倍数且资源保持收起`, near(zoomed.zoom, ZOOM_DEFAULT + ZOOM_STEP, 0.03)
    && resourceStateFailures(zoomed, false).length === 0 && resourceCaptionFailures(zoomed).length === 0)
  reportFollow(`${label}真点击放大后所有建筑框/文字仍随脚面同比例`, selected, zoomed)
  const origin = zoomed.keepScreenBox ? { x: zoomed.keepScreenBox.x, y: zoomed.keepScreenBox.y } : null
  report(`${label}拖动前置：真实主堡投影中心存在`, origin !== null)
  if (origin !== null) {
    await drag(90, 12, origin)
    const moved = await readView()
    const distance = Math.hypot(moved.stageX - zoomed.stageX, moved.stageY - zoomed.stageY)
    report(`${label}真实拖动舞台移动超过20设计px`, distance > 20, distance.toFixed(2))
    reportFollow(`${label}真拖后所有薄框/名字/等级仍跟随实体`, zoomed, moved)
    await page.waitForTimeout(2200)
    const refreshed = await readView()
    report(`${label}秒级刷新不抢回玩家镜头`, Math.abs(refreshed.stageX - moved.stageX) <= 1
      && Math.abs(refreshed.stageY - moved.stageY) <= 1,
      JSON.stringify({ moved: [moved.stageX, moved.stageY], refreshed: [refreshed.stageX, refreshed.stageY] }))
    reportFollow(`${label}刷新后框/文字仍随原建筑`, moved, refreshed)
    report(`${label}真缩放拖动与刷新后收起保持，屏内全部建筑文字无资源板覆盖`,
      resourceStateFailures(refreshed, false).length === 0 && resourceCaptionFailures(refreshed).length === 0)
    hudEvidence.push({ phase: `${label}玩家真缩放拖动后资源收起出口`, snapshot: refreshed, failures: resourceCaptionFailures(refreshed) })
    viewportEvidence.push({ label, afterInput: refreshed, dragDistance: distance })
    await captureScreenshot({ path: path.join(OUT, `city-zoom-${label}-after-input.png`) })
    report(`${label}回主堡前真实恢复资源展开`, await tapNode('ResourceToggleButton'))
    report(`${label}拖缩后回主堡入口实际命中`, await tapNode('ReturnMainCityButton'))
    const returned = await readView()
    const returnedFailures = defaultHudFailures(returned)
    report(`${label}回主堡恢复默认倍数与真实主堡选中，主体铭牌避开完整HUD`, near(returned.zoom, ZOOM_DEFAULT)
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
  for (let i = 0; i < Math.ceil((buildBefore.zoom - ZOOM_MIN) / ZOOM_STEP) + 1; i++) await tapNode('ZoomOutButton')
  const before = await readView()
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
    const blocked = [choosing.hud.header.box, choosing.hud.queue.box, choosing.hud.selectionBar.box,
      choosing.hud.resourceToggle.box, choosing.hud.returnMain.box,
      ...choosing.buildings.flatMap(building => [building.frame, building.nameBox, building.levelBox])]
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
    && returned.selectionState.selectedId === mainId && near(returned.zoom, ZOOM_DEFAULT)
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
  openCity, readView, report, captureScreenshot, out: OUT, zoomDefault: ZOOM_DEFAULT, zoomStep: ZOOM_STEP,
  resolveCocosClickPoint, clickNodeViaCocos, defaultHudFailures })

const queueDetailsEvidence = await runCityQueueMatrix({ page, openCity, report, captureScreenshot, out: OUT,
  resolveCocosClickPoint, clickNodeViaCocos, playerId: init.data.playerId })

report('同号重入至少一次实际关闭离线汇总并记录真实命中与关闭状态', modalExitEvidence.some(item => item.beforeVisible
  && item.dismissOfflineReport && item.point?.clicked === true && item.point.verified === true && item.afterVisible === false))
report('每次要求关闭的离线汇总均真实退出后才验城景输入', modalExitEvidence.every(item => !item.dismissOfflineReport
  || item.afterVisible === false))
writeFileSync(path.join(OUT, 'city-nameplate-follow.json'), JSON.stringify({
  backend: BACKEND, deviceId, expectedBuildings: EXPECT_BUILDINGS, initial: first,
  hudEvidence, resourceControlEvidence, modalExitEvidence, buildCancelEvidence, samePageResizeEvidence, captionEvidence, followEvidence, viewportEvidence,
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
console.log(`[city-zoom] 全绿：默认 ${ZOOM_DEFAULT} 倍对准主堡、屏上 ${first.insideCount}/${first.tileCount} 格；`
  + `缩到 ${ZOOM_MIN} 倍全城 ${zoomedOut.insideCount} 格尽收；截图在 ${OUT}`)
process.exit(0)
