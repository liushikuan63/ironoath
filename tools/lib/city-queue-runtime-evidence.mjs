/** Real Queue pointer, production refresh, scrim and scroll evidence for the owned city account. */
import path from 'node:path'
import { HUD_EDGE_VIEWPORTS } from './city-hud-edge-evidence.mjs'
import { hideGuideOverlay } from './guide-overlay.mjs'

const QUEUE_VIEWPORTS = [...HUD_EDGE_VIEWPORTS, ['short-360', 960, 360], ['mid-540', 960, 540]]
const ROW_NAMES = ['QueueStatus', 'QueueExpansion', 'QueueLimit', 'QueueUnplaced', 'QueueCollectHint']
const validBox = box => box?.verified === true
  && [box.x, box.y, box.width, box.height].every(Number.isFinite)
  && box.width > 0 && box.height > 0
const edges = box => ({ left: box.x - box.width / 2, right: box.x + box.width / 2,
  top: box.y - box.height / 2, bottom: box.y + box.height / 2 })
const contains = (outer, inner, tolerance = 2) => {
  if (!validBox(outer) || !validBox(inner)) return false
  const a = edges(outer), b = edges(inner)
  return b.left >= a.left - tolerance && b.right <= a.right + tolerance
    && b.top >= a.top - tolerance && b.bottom <= a.bottom + tolerance
}
const sameCity = (a, b) => a?.selectedId === b?.selectedId && a?.buildMode === b?.buildMode
  && ['zoom', 'stageX', 'stageY'].every(key => Number.isFinite(a?.[key])
    && Number.isFinite(b?.[key]) && Math.abs(a[key] - b[key]) <= 0.01)
const requireEvidence = (condition, message) => { if (!condition) throw new Error(message) }

const hasFont = (label, size, snapshot) => {
  const scale = snapshot.screen?.width / snapshot.viewport?.width
  // The engine rounds raster sizes to pixels. Compare against the actual canvas scale.
  return label?.fontSize === size && label.lineHeight === size + 6
    && Number.isFinite(label.actualFontSize) && Math.abs(label.actualFontSize - size * scale) < 1
}
const count = value => Number.isSafeInteger(value) && value >= 0

function matchesQueueHeader(snapshot) {
  const { queues, unplacedCount, productionGridModule } = snapshot.expected ?? {}
  const header = snapshot.queue
  return Boolean(productionGridModule) && count(unplacedCount)
    && [queues?.used, queues?.available, queues?.max].every(count)
    && header?.name === 'Queue' && header.drawable === true && header.activeInHierarchy === true && header.wrap === false
    && hasFont(header, 16, snapshot) && contains(snapshot.screen, header.box)
    && header.text === `队列${queues.used}/${queues.available} ${unplacedCount === 0 ? '详情' : '异常'}`
}

function guideMatches(guide, open) {
  if (!guide?.found || guide.openPanel !== 'city' || guide.citySuppressed !== open
      || guide.cityModalSuppressed !== open) return false
  // GuideView.clearLayer destroys the bubble while the overlay is suppressed.
  if (open) return guide.nodeActiveInHierarchy === false && guide.bubbleExists === false
  return guide.bubbleExists === false || guide.bubbleActive === true
}

/** Pure gate used by the real reader and offline rejection checks. */
export function queueDetailsFailures(snapshot) {
  const failures = []
  if (snapshot?.found !== true || snapshot.dialog?.active !== true) return ['Queue真实弹窗缺失']
  if (snapshot.modalCount !== 1 || snapshot.host?.matchesCityHost !== true
      || snapshot.host?.dialogAfterNav !== true || snapshot.nav?.current !== 'city') {
    failures.push('Queue未在城市Game宿主导航之后保持唯一活动模态')
  }
  if (!matchesQueueHeader(snapshot)) failures.push('Queue顶栏占用、详情或异常、字号或生产网格依据不符')
  if (snapshot.scrim?.active !== true || snapshot.resourceTutorPresent !== false) failures.push('Queue遮罩缺失或资源教学仍在')
  if (!contains(snapshot.screen, snapshot.dialog.box)) failures.push('Queue完整弹窗超出实际画布')
  if (!contains(snapshot.screen, snapshot.close?.box) || !contains(snapshot.dialog.box, snapshot.close?.box) || snapshot.close?.active !== true
      || snapshot.close.caption !== '返回城内' || snapshot.close.label?.text !== snapshot.close.caption || snapshot.close.label?.drawable !== true
      || !hasFont(snapshot.close.label, 16, snapshot) || !contains(snapshot.close.box, snapshot.close.label.box)) {
    failures.push('Queue返回城内出口缺失、字号异常或越界')
  }
  if (snapshot.title?.text !== '建造队列详情' || snapshot.title.drawable !== true
      || !hasFont(snapshot.title, 22, snapshot) || snapshot.title.wrap !== false
      || !contains(snapshot.scroll?.content, snapshot.title.box)) {
    failures.push('Queue详情标题未真实绘制或字号异常')
  }
  const scroll = snapshot.scroll
  if (scroll?.vertical !== true || scroll?.horizontal !== false || scroll?.masked !== true
      || !scroll.uuid || !scroll.contentUuid || scroll.enabled !== true || !contains(snapshot.dialog.box, scroll.viewport) || !validBox(scroll.content)
      || !Number.isFinite(scroll.maxY) || scroll.maxY < -0.5 || !Number.isFinite(scroll.offsetY)
      || scroll.offsetY < -1 || scroll.offsetY > scroll.maxY + 1) failures.push('Queue真实ScrollView或Mask几何缺失')
  if (!guideMatches(snapshot.guide, true)) failures.push('Queue打开未同时抑制Guide气泡与cityModal遮罩')
  if (snapshot.rows?.length !== ROW_NAMES.length || snapshot.expected?.texts?.length !== ROW_NAMES.length) {
    failures.push('Queue信息行数量与生产数据不符')
  }
  const visible = [snapshot.title]
  for (const [index, name] of ROW_NAMES.entries()) {
    const row = snapshot.rows?.[index]
    const expected = snapshot.expected?.texts?.[index]
    if (row?.name !== name || typeof expected !== 'string' || row.text !== expected
        || row.active !== (expected.length > 0)) {
      failures.push(`${name}完整文案或空行显隐与生产数据不符`)
      continue
    }
    if (!row.active) continue
    visible.push(row)
    if (!row.drawable || !hasFont(row, 18, snapshot) || row.wrap !== true || !validBox(row.box)
        || !contains(scroll?.content, row.box)) failures.push(`${name}完整正文绘制或内容边界不符`)
    if (validBox(row.box) && validBox(scroll?.viewport)) {
      const a = edges(scroll.viewport), b = edges(row.box)
      if (b.left < a.left - 2 || b.right > a.right + 2) failures.push(`${name}正文横向越过滚动视窗`)
    }
  }
  // The title scrolls with the body. Only require it inside the Mask at the top.
  if (scroll?.offsetY <= 1 && !contains(scroll.viewport, snapshot.title?.box)) failures.push('Queue首屏标题被裁切')
  if (scroll?.maxY <= 1 && visible.some(row => !contains(scroll.viewport, row?.box))) {
    failures.push('Queue无溢出正文未完整落在视窗内')
  }
  for (let index = 1; index < visible.length; index++) {
    if (validBox(visible[index - 1]?.box) && validBox(visible[index].box)
        && edges(visible[index].box).top < edges(visible[index - 1].box).bottom - 1) {
      failures.push(`${visible[index - 1].name}与${visible[index].name}正文重叠`)
    }
  }
  return failures
}

/** Read production references, labels and projected rectangles without changing the scene. */
export function readCityQueueSnapshot() {
  const cc = window.cc
  const scene = cc?.director?.getScene?.()
  const view = scene?.getComponentInChildren('CityPanelView') ?? null
  const bootstrap = scene?.getComponentInChildren('GameBootstrap') ?? null
  const guide = bootstrap?.guide ?? scene?.getComponentInChildren('GuideView') ?? null
  const details = view?.queueDetails ?? null
  const find = (node, name) => {
    if (!node) return null
    if (node.name === name) return node
    for (const child of node.children ?? []) {
      const result = find(child, name)
      if (result) return result
    }
    return null
  }
  const canvas = document.querySelector('canvas')?.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const cameras = scene?.getComponentsInChildren('cc.Camera') ?? []
  const cameraFor = node => cameras.find(camera => camera.enabled && camera.node.activeInHierarchy
    && (camera.visibility & node.layer) !== 0) ?? null
  const drawable = (node, component) => {
    if (!node?.activeInHierarchy || !component?.enabled || node._uiProps?.uiComp !== component
        || cameraFor(node) === null || component.color?.a === 0) return false
    for (let parent = node; parent; parent = parent.parent) {
      if (parent.getComponent('cc.UIOpacity')?.opacity === 0) return false
    }
    return true
  }
  const screenBox = node => {
    const transform = node?.getComponent('cc.UITransform')
    const camera = node && cameraFor(node)
    if (!transform || !camera || !canvas?.width || !canvas?.height) return null
    const points = []
    for (const x of [-transform.anchorX * transform.width, (1 - transform.anchorX) * transform.width]) {
      for (const y of [-transform.anchorY * transform.height, (1 - transform.anchorY) * transform.height]) {
        const world = transform.convertToWorldSpaceAR(new cc.Vec3(x, y, 0))
        const projected = camera.worldToScreen(new cc.Vec3(world.x, world.y, world.z))
        const back = camera.screenToWorld(new cc.Vec3(projected.x, projected.y, projected.z))
        points.push({ x: canvas.left + projected.x / dpr,
          y: canvas.top + canvas.height - projected.y / dpr,
          drift: Math.max(Math.abs(back.x - world.x), Math.abs(back.y - world.y)) })
      }
    }
    const xs = points.map(point => point.x), ys = points.map(point => point.y)
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
    return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top,
      verified: points.every(point => Number.isFinite(point.drift) && point.drift <= 0.5), points }
  }
  const labelInfo = node => {
    const label = node?.getComponent('cc.Label')
    return { name: node?.name ?? null, uuid: node?.uuid ?? null, text: label?.string ?? null,
      active: node?.active === true, activeInHierarchy: node?.activeInHierarchy === true,
      drawable: drawable(node, label), wrap: label?.enableWrapText ?? null,
      fontSize: label?.fontSize ?? null, actualFontSize: label?.actualFontSize ?? null,
      lineHeight: label?.lineHeight ?? null, box: screenBox(node) }
  }
  const dialog = details?.node ?? null
  const viewport = find(dialog, 'DialogContent')
  const scroll = viewport?.getComponent('cc.ScrollView') ?? null
  const content = scroll?.content ?? null
  const close = find(dialog, 'QueueDetailsClose')
  const closeLabel = labelInfo(find(close, 'Caption'))
  const gridEntry = typeof window.System?.entries === 'function'
    ? Array.from(window.System.entries()).find(([key, module]) => /(?:^|\/)CityPanel\.ts(?:$|\?)/.test(key)
      && typeof module?.buildCityGrid === 'function') : null
  const gridModule = gridEntry?.[1]
  const grid = gridModule && view?.panel
    ? gridModule.buildCityGrid(view.resp?.buildings ?? view.panel.rows,
      view.resp?.gridSize ?? view.panel.gridSize ?? gridModule.CITY_GRID_FALLBACK_SIZE) : null
  const unplacedCount = grid?.unplaced?.length ?? null
  const readyCount = view?.panel?.rows.filter(row => row.collectable).length ?? 0
  const collectText = readyCount === 0 ? ''
    : readyCount + ' 个建筑已升级完成。返回城内，选中等级为绿色的建筑，点击「收割」同时结算离线产出。'
  const stage = find(view?.node, 'CityStage')
  const host = view?.node?.parent ?? view?.node ?? null
  const navigation = find(host, 'NavBar')
  const nav = bootstrap?.nav ?? scene?.getComponentInChildren('PanelNav') ?? null
  const visible = cc?.view?.getVisibleSize?.()
  return { found: dialog !== null, documentTimeOrigin: performance.timeOrigin,
    viewport: { width: visible?.width ?? null, height: visible?.height ?? null },
    queue: labelInfo(view?.queueLabel?.node),
    screen: canvas ? { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2,
      width: canvas.width, height: canvas.height, verified: true } : null,
    city: { selectedId: view?.selectedId ?? null, buildMode: view?.buildMode ?? null,
      zoom: view?.zoom ?? null, stageX: stage?.position.x ?? null, stageY: stage?.position.y ?? null },
    modalCount: (host?.children ?? []).filter(node => node.name === 'QueueDetailsPanel'
      && node.activeInHierarchy === true).length,
    host: { uuid: host?.uuid ?? null, name: host?.name ?? null,
      dialogParent: dialog?.parent?.uuid ?? null, matchesCityHost: dialog !== null && dialog.parent === host,
      dialogAfterNav: dialog !== null && navigation?.parent === host && dialog.parent === host
        && host.children.indexOf(dialog) > host.children.indexOf(navigation) },
    nav: { uuid: navigation?.uuid ?? null, current: nav?.current?.() ?? null,
      box: screenBox(navigation) },
    dialog: { uuid: dialog?.uuid ?? null, active: dialog?.activeInHierarchy === true, box: screenBox(dialog) },
    scrim: { uuid: find(dialog, 'scrim')?.uuid ?? null,
      active: find(dialog, 'scrim')?.activeInHierarchy === true },
    title: labelInfo(find(dialog, 'title')),
    rows: (details?.labels ?? []).map(label => labelInfo(label.node)),
    close: { uuid: close?.uuid ?? null, active: close?.activeInHierarchy === true,
      caption: closeLabel.text, label: closeLabel, box: screenBox(close) },
    scroll: { uuid: viewport?.uuid ?? null, contentUuid: content?.uuid ?? null,
      enabled: scroll?.enabled === true && content?.activeInHierarchy === true,
      viewport: screenBox(viewport), content: screenBox(content),
      vertical: scroll?.vertical ?? null, horizontal: scroll?.horizontal ?? null,
      masked: viewport?.getComponent('cc.Mask')?.enabled === true,
      offsetY: scroll?.getScrollOffset().y ?? null, maxY: scroll?.getMaxScrollOffset().y ?? null },
    expected: { productionGridModule: gridEntry?.[0] ?? null, unplacedCount,
      texts: view?.panel && view?.resp ? [gridModule?.queueText?.(view.resp.queues) ?? view.panel.queueText,
        typeof gridModule?.queueExpandText === 'function' ? gridModule.queueExpandText(view.resp.queues) ?? ''
          : view.panel.queueExpandText ?? '',
        `总上限 ${view.resp.queues.max} 条`, unplacedCount === null ? null
          : unplacedCount === 0 ? '' : `${unplacedCount} 栋坐标异常`, collectText] : [],
      queues: view?.resp?.queues ?? null, gridSize: grid?.size ?? null,
      serverNow: view?.resp?.serverNow ?? null },
    guide: { found: guide !== null, nodeActiveInHierarchy: guide?.node.activeInHierarchy ?? null,
      openPanel: guide?.openPanelKey?.() ?? null, citySuppressed: guide?.suppressedPanels?.has('city') ?? null,
      cityModalSuppressed: guide?.suppressedOverlays?.has('cityModal') ?? null,
      bubbleExists: guide?.bubble !== null && guide?.bubble !== undefined,
      bubbleActive: guide?.bubble?.active ?? null, bubbleActiveInHierarchy: guide?.bubble?.activeInHierarchy ?? null },
    resourceTutorPresent: view?.resourceTutor !== null && view?.resourceTutor !== undefined }
}

async function observeTouch(page, uuid, perform, expectedTarget = true) {
  const key = `queue-input-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const armed = await page.evaluate(({ uuid, key }) => {
    const scene = window.cc.director.getScene()
    let target = null
    const visit = node => {
      if (node.uuid === uuid) target = node
      for (const child of node.children ?? []) visit(child)
    }
    visit(scene)
    if (!target?.activeInHierarchy) return false
    const callback = event => {
      globalThis[key].events.push({ type: event.type, targetUuid: event.target?.uuid ?? null,
        currentTargetUuid: event.currentTarget?.uuid ?? null, observedAt: performance.now() })
    }
    globalThis[key] = { target, callback, events: [] }
    target.on('touch-start', callback, null, true)
    return true
  }, { uuid, key })
  requireEvidence(armed, 'Queue输入观察器未绑定真实节点')
  try {
    const action = await perform()
    await page.waitForTimeout(150)
    const events = await page.evaluate(key => globalThis[key]?.events ?? [], key)
    const delivered = events.length === 1 && events[0].currentTargetUuid === uuid
      && (!expectedTarget || events[0].targetUuid === uuid)
    return { action, events, delivered }
  } finally {
    await page.evaluate(key => {
      const saved = globalThis[key]
      if (saved?.target?.isValid) saved.target.off('touch-start', saved.callback, null, true)
      delete globalThis[key]
    }, key)
  }
}

async function refreshOpenQueue(page) {
  const responsePromise = page.waitForResponse(response => {
    try { return response.request().method() === 'GET' && new URL(response.url()).pathname === '/city/list' }
    catch { return false }
  }, { timeout: 15_000 }).then(async response => ({ path: new URL(response.url()).pathname,
    method: response.request().method(), httpStatus: response.status(), ok: response.ok(),
    playerId: response.request().headers()['x-player-id'] ?? null, envelope: await response.json() }))
  const results = await Promise.allSettled([responsePromise, page.evaluate(async () => {
    const scene = window.cc.director.getScene()
    const bootstrap = scene?.getComponentInChildren('GameBootstrap')
    const city = scene?.getComponentInChildren('CityPanelView')
    if (typeof bootstrap?.root?.refresh !== 'function') throw new Error('AppRoot.refresh生产入口缺失')
    const previousResponse = city?.resp
    await bootstrap.root.refresh('city')
    return { productionCall: "GameBootstrap.root.refresh('city')", completed: true,
      cityResponseReplaced: city?.resp !== previousResponse, receivedServerNow: city?.resp?.serverNow ?? null }
  })])
  for (const result of results) if (result.status !== 'fulfilled') throw result.reason
  return { response: results[0].value, invocation: results[1].value }
}

async function pointerScroll(page, read, direction) {
  let current = await read()
  const box = current.scroll.viewport
  requireEvidence(validBox(box), 'Queue真实滚动缺少视窗投影')
  const attempts = []
  await page.mouse.move(box.x, box.y)
  const limit = direction > 0 ? current.scroll.maxY : 0
  const start = current
  for (let step = 0; step < 16 && Math.abs(current.scroll.offsetY - limit) > 1; step++) {
    await page.mouse.wheel(0, direction * Math.max(240, current.scroll.maxY * 2))
    await page.waitForTimeout(150)
    current = await read()
    attempts.push({ step, offsetY: current.scroll.offsetY, maxY: current.scroll.maxY })
  }
  const travel = direction * (current.scroll.offsetY - start.scroll.offsetY)
  const displacement = direction * (start.scroll.content.y - current.scroll.content.y)
  return { input: 'page.mouse.wheel', direction, target: limit, attempts, final: current, travel, displacement,
    reached: attempts.length > 0 && travel > 0 && displacement > 0
      && current.dialog.uuid === start.dialog.uuid && current.scroll.contentUuid === start.scroll.contentUuid
      && Math.abs(current.scroll.offsetY - limit) <= 1 && queueDetailsFailures(current).length === 0 }
}

/** Run after existing HUD phases, with the same owned account, page and frozen inputs. */
export async function runCityQueueMatrix({ page, openCity, report, captureScreenshot, out,
  resolveCocosClickPoint, clickNodeViaCocos, playerId }) {
  const originalViewport = page.viewportSize()
  const evidence = { schemaVersion: 1, status: 'RUNNING', playerId, viewports: [], error: null,
    boundary: 'Owned web-mobile probe. Real pointer, wheel on overflow and production refresh. Guide flags and bubble state are sampled before re-hiding the restored tutorial for the city input check. Both configured and rendered Label sizes are recorded. Screenshots need separate visual review. Native input and states absent from actual data remain unverified.' }
  const read = () => page.evaluate(readCityQueueSnapshot)
  let current = null
  try {
    for (const [label, width, height] of QUEUE_VIEWPORTS) {
      current = { label, viewport: { width, height }, status: 'RUNNING', checks: [], error: null }
      evidence.viewports.push(current)
      const check = (name, ok, detail = null) => {
        current.checks.push({ name, ok: ok === true, detail })
        report(`${label} Queue ${name}`, ok === true, detail === null ? '' : JSON.stringify(detail))
        requireEvidence(ok === true, `${label} Queue ${name}`)
      }
      await page.setViewportSize({ width, height })
      await openCity()
      current.before = await read()
      check('画布与实际逻辑视口覆盖目标横屏', Math.abs(current.before.screen?.width - width) <= 1
        && Math.abs(current.before.screen?.height - height) <= 1 && Math.abs(current.before.viewport.width - 960) <= 0.1
        && Math.abs(current.before.viewport.height - 960 * height / width) <= 0.1, current.before.viewport)
      check('打开前模态与Guide状态明确', !current.before.found && current.before.modalCount === 0
        && !current.before.resourceTutorPresent && guideMatches(current.before.guide, false))
      check('顶栏占用、详情或异常、字号与生产网格一致', matchesQueueHeader(current.before), current.before.queue)
      current.headerScreenshot = path.join(out, `city-queue-${label}-header.png`)
      await captureScreenshot({ path: current.headerScreenshot, fullPage: true })
      const underlying = await page.evaluate(resolveCocosClickPoint, { name: 'ZoomInButton', within: 'city' })
      check('城景对照点通过引擎命中自检', underlying.verified === true, underlying)
      current.navPoint = await page.evaluate(resolveCocosClickPoint, { name: 'Nav-army', within: 'NavBar' })
      check('非当前导航对照点通过引擎命中自检', current.navPoint.verified === true, current.navPoint)
      current.openInput = await observeTouch(page, current.before.queue.uuid,
        () => clickNodeViaCocos(page, { name: 'Queue', within: 'city' }))
      current.openPoint = current.openInput.action
      check('顶栏入口实际pointer打开', current.openPoint.verified === true && current.openPoint.clicked === true
        && current.openInput.delivered)
      await page.waitForFunction(() => window.cc.director.getScene()?.getComponentInChildren('CityPanelView')
        ?.queueDetails?.node?.activeInHierarchy === true, null, { timeout: 5_000 })
      current.opened = await read()
      current.contentFailures = queueDetailsFailures(current.opened)
      check('五信息行与真实生产数据一致', current.contentFailures.length === 0, current.contentFailures)
      check('打开保持同页与原城景', current.opened.modalCount === 1
        && current.opened.documentTimeOrigin === current.before.documentTimeOrigin
        && sameCity(current.before.city, current.opened.city))
      const box = edges(current.opened.dialog.box)
      check('遮罩对照点位于弹窗外', underlying.x < box.left - 2 || underlying.x > box.right + 2
        || underlying.y < box.top - 2 || underlying.y > box.bottom + 2)
      const scrimPoint = await page.evaluate(resolveCocosClickPoint, { uuid: current.opened.scrim.uuid,
        within: 'QueueDetailsPanel', compare: [{ label: 'underlying-zoom', x: underlying.x, y: underlying.y }] })
      const scrimComparison = scrimPoint.compare?.find(row => row.label === 'underlying-zoom')
      check('遮罩对照点通过实际scrim命中', scrimPoint.verified === true
        && scrimComparison?.insideCanvas === true && scrimComparison[scrimPoint.camera] === true,
      { scrimPoint, scrimComparison })
      current.scrimInput = await observeTouch(page, current.opened.scrim.uuid,
        () => page.mouse.click(underlying.x, underlying.y))
      current.afterScrim = await read()
      check('真实遮罩吃掉底层城景点击', current.scrimInput.delivered
        && current.afterScrim.dialog.uuid === current.opened.dialog.uuid
        && sameCity(current.opened.city, current.afterScrim.city), current.scrimInput)
      const navScrim = await page.evaluate(resolveCocosClickPoint, { uuid: current.opened.scrim.uuid,
        within: 'QueueDetailsPanel', compare: [{ label: 'background-nav', x: current.navPoint.x, y: current.navPoint.y }] })
      const navComparison = navScrim.compare?.find(row => row.label === 'background-nav')
      check('背景导航对照点位于弹窗外并命中遮罩', navScrim.verified === true
        && navComparison?.insideCanvas === true && navComparison[navScrim.camera] === true
        && (current.navPoint.x < box.left - 2 || current.navPoint.x > box.right + 2
          || current.navPoint.y < box.top - 2 || current.navPoint.y > box.bottom + 2), navScrim)
      current.navInput = await observeTouch(page, current.opened.scrim.uuid,
        () => page.mouse.click(current.navPoint.x, current.navPoint.y))
      current.afterNav = await read()
      check('真实遮罩吃掉背景导航且保持城市同弹窗', current.navInput.delivered
        && current.afterNav.nav.current === 'city' && current.afterNav.modalCount === 1
        && current.afterNav.dialog.uuid === current.opened.dialog.uuid
        && sameCity(current.opened.city, current.afterNav.city), current.navInput)

      check('打开时真实滚动视窗在顶部', Math.abs(current.opened.scroll.offsetY) <= 1)
      const scrollDown = async () => {
        current.scroll = { status: 'RUNNING', down: await pointerScroll(page, read, 1) }
        check('实际wheel到达下滚边界', current.scroll.down.reached)
        const bottom = current.scroll.down.final
        const last = bottom.rows.filter(row => row.active).at(-1)
        check('滚到底可见完整末行', last?.drawable === true && contains(bottom.scroll.viewport, last.box))
        current.scroll.screenshot = path.join(out, 'city-queue-' + label + '-bottom.png')
        await captureScreenshot({ path: current.scroll.screenshot, fullPage: true })
      }
      if (current.opened.scroll.maxY > 1) {
        await scrollDown()
      } else {
        current.scroll = { status: 'NO_OVERFLOW', reason: 'Actual content fits the actual viewport',
          maxY: current.opened.scroll.maxY }
        check('无溢出正文完整落在真实视窗', current.contentFailures.length === 0)
      }
      current.beforeRefresh = await read()
      current.refresh = await refreshOpenQueue(page)
      current.afterRefresh = await read()
      const receipt = current.refresh.response
      const refreshed = current.afterRefresh.expected
      check('真实city/list刷新成功', receipt.httpStatus === 200 && receipt.ok === true && receipt.envelope?.code === 0
        && receipt.playerId != null && String(receipt.playerId) === String(playerId)
        && current.refresh.invocation.cityResponseReplaced === true && Number.isSafeInteger(refreshed.serverNow)
        && current.refresh.invocation.receivedServerNow === refreshed.serverNow
        && refreshed.serverNow === receipt.envelope.data?.serverNow
        && ['used', 'available', 'max'].every(key => refreshed.queues?.[key] === receipt.envelope.data?.queues?.[key]),
      { ...receipt, envelope: { code: receipt.envelope?.code, serverNow: receipt.envelope?.data?.serverNow } })
      current.refreshFailures = queueDetailsFailures(current.afterRefresh)
      check('刷新后文案、字号与Guide抑制一致', current.refreshFailures.length === 0, current.refreshFailures)
      check('刷新保持同弹窗和实际滚动位置', current.afterRefresh.dialog.uuid === current.opened.dialog.uuid
        && current.afterRefresh.scroll.uuid === current.opened.scroll.uuid
        && current.afterRefresh.scroll.contentUuid === current.opened.scroll.contentUuid
        && current.afterRefresh.documentTimeOrigin === current.opened.documentTimeOrigin
        && Math.abs(current.afterRefresh.scroll.offsetY - Math.min(Math.max(0, current.beforeRefresh.scroll.offsetY),
          current.afterRefresh.scroll.maxY)) <= 1)
      // A real refresh may introduce overflow or remove it entirely.
      if (current.scroll.status === 'NO_OVERFLOW' && current.afterRefresh.scroll.maxY > 1) await scrollDown()
      if (current.scroll.status !== 'NO_OVERFLOW') {
        const scrolled = await read()
        if (scrolled.scroll.offsetY > 1) {
          current.scroll.up = await pointerScroll(page, read, -1)
          check('实际wheel返回上滚边界', current.scroll.up.reached)
        } else {
          check('刷新已消除滚动溢出', scrolled.scroll.maxY <= 1)
          current.scroll.up = { status: 'NO_OVERFLOW', maxY: scrolled.scroll.maxY }
        }
        current.scroll.status = 'PASS'
      }
      current.screenshot = path.join(out, `city-queue-${label}-open.png`)
      await captureScreenshot({ path: current.screenshot, fullPage: true })
      current.closeInput = await observeTouch(page, current.opened.close.uuid,
        () => clickNodeViaCocos(page, { name: 'QueueDetailsClose', within: 'QueueDetailsPanel' }))
      current.closePoint = current.closeInput.action
      check('返回城内实际pointer命中', current.closePoint.verified === true && current.closePoint.clicked === true
        && current.closeInput.delivered)
      await page.waitForFunction(() => {
        const view = window.cc.director.getScene()?.getComponentInChildren('CityPanelView')
        const host = view?.node?.parent ?? view?.node
        return view?.queueDetails === null && !(host?.children ?? []).some(node => node.name === 'QueueDetailsPanel'
          && node.activeInHierarchy === true)
      }, null, { timeout: 5_000 })
      current.closed = await read()
      check('关闭移除弹窗遮罩并恢复Guide状态', !current.closed.found && current.closed.modalCount === 0
        && !current.closed.resourceTutorPresent && guideMatches(current.closed.guide, false)
        && matchesQueueHeader(current.closed) && sameCity(current.before.city, current.closed.city))
      // Closing repaints active tutorials. Record that state before restoring openCity's input conditions.
      if (current.closed.guide.nodeActiveInHierarchy) {
        current.guideHiddenForReturn = await hideGuideOverlay(page, 120)
        check('恢复底层点击前沿用入城时的Guide隐藏条件', current.guideHiddenForReturn
          && (await read()).guide.nodeActiveInHierarchy === false)
      }
      current.returnInput = await clickNodeViaCocos(page, { name: 'ZoomInButton', within: 'city' })
      await page.waitForTimeout(180)
      current.returned = await read()
      check('关闭后底层城景pointer恢复', current.returnInput.verified === true && current.returnInput.clicked === true
        && current.returned.city.zoom > current.closed.city.zoom && !current.returned.found)
      current.status = 'PASS'
    }
    evidence.status = 'PASS'
  } catch (error) {
    evidence.status = 'FAIL'
    evidence.error = { name: error.name, message: error.message, stack: error.stack }
    if (current) { current.status = 'FAIL'; current.error = evidence.error }
    report('Queue真实运行矩阵完成', false, error.message)
    try {
      evidence.firstFailure = await read()
      evidence.firstFailureScreenshot = path.join(out, 'city-queue-first-failure.png')
      await captureScreenshot({ path: evidence.firstFailureScreenshot, fullPage: true })
    } catch (captureError) { evidence.captureError = { name: captureError.name, message: captureError.message } }
  } finally {
    try {
      const beforeCleanup = await read()
      if (beforeCleanup.found) {
        evidence.cleanupClose = await clickNodeViaCocos(page, { name: 'QueueDetailsClose', within: 'QueueDetailsPanel' })
        await page.waitForTimeout(180)
      }
      evidence.cleanup = await read()
      if (evidence.cleanup.found || evidence.cleanup.modalCount > 0) {
        evidence.status = 'FAIL'
        report('Queue自有弹窗清理完成', false, JSON.stringify(evidence.cleanup))
      }
    } catch (error) {
      evidence.status = 'FAIL'
      evidence.cleanupError = { name: error.name, message: error.message }
      report('Queue自有弹窗清理完成', false, error.message)
    }
    try {
      await page.setViewportSize(originalViewport)
    } catch (error) {
      evidence.status = 'FAIL'
      evidence.viewportRestoreError = { name: error.name, message: error.message }
      report('Queue恢复初始视口', false, error.message)
    }
  }
  return evidence
}
