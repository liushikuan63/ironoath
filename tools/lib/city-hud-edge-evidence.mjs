/** Additional real HUD geometry and input evidence for the owned city matrix. */
import path from 'node:path'

export const HUD_EDGE_VIEWPORTS = [
  ['base-1440-900', 1440, 900],
  ['wechat-landscape-ratio', 1688, 780],
  ['design-640', 960, 640],
  ['common-600', 960, 600],
]

const validBox = box => box?.verified === true
  && [box.x, box.y, box.width, box.height].every(Number.isFinite)
  && box.width > 0 && box.height > 0
const bounds = box => ({ left: box.x - box.width / 2, right: box.x + box.width / 2,
  top: box.y - box.height / 2, bottom: box.y + box.height / 2 })
const intersection = (first, second) => {
  if (!validBox(first) || !validBox(second)) return null
  const a = bounds(first), b = bounds(second)
  const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right)
  const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom)
  return right > left && bottom > top
    ? { x: (left + right) / 2, y: (top + bottom) / 2,
      width: right - left, height: bottom - top, area: (right - left) * (bottom - top), verified: true }
    : null
}

/** Observation only. Each screenshot keeps every production row and measured caption node. */
export function observeNameplateIntersections(snapshot) {
  const buildings = snapshot.buildings ?? []
  const intersections = []
  let comparisonCount = 0
  for (let i = 0; i < buildings.length; i++) {
    for (let j = i + 1; j < buildings.length; j++) {
      const a = buildings[i], b = buildings[j]
      for (const aKey of ['frame', 'nameBox', 'levelBox']) {
        for (const bKey of ['frame', 'nameBox', 'levelBox']) {
          comparisonCount++
          const overlap = intersection(a[aKey], b[bKey])
          if (!overlap) continue
          intersections.push({ first: { tile: a.tile, id: a.id, configId: a.configId, part: aKey,
            drawable: a[aKey === 'frame' ? 'frameDrawable' : aKey === 'nameBox' ? 'nameDrawable' : 'levelDrawable'],
            renderOrder: a.renderOrder?.[aKey] },
          second: { tile: b.tile, id: b.id, configId: b.configId, part: bKey,
            drawable: b[bKey === 'frame' ? 'frameDrawable' : bKey === 'nameBox' ? 'nameDrawable' : 'levelDrawable'],
            renderOrder: b.renderOrder?.[bKey] },
          overlap, visibleOverlap: intersection(overlap, snapshot.screenViewport) })
        }
      }
    }
  }
  return { schemaVersion: 1, judgment: 'OBSERVATION_ONLY',
    geometryBoundary: 'Actual UITransform projections and drawable metadata. Screenshot review is required for glyph ink and graphics paths.',
    snapshot, buildingCount: buildings.length, comparisonCount, intersections }
}

/** Read complete projected hitbox plus drawable descendants. No production layout formula is copied. */
export function hudControlSeparation(snapshot, minimumLogicalGap = 8) {
  const failures = []
  const scaleX = snapshot.screenViewport?.width / snapshot.viewport?.width
  const scaleY = snapshot.screenViewport?.height / snapshot.viewport?.height
  if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)) failures.push('实际画布与逻辑可视区换算缺失')
  const controls = snapshot.hud?.edgeControls ?? {}
  for (const name of ['DetailCancelButton', 'ZoomOutButton', 'ZoomInButton']) {
    const control = controls[name]
    if (!control?.active || !control.drawable || !validBox(control.box) || !validBox(control.fullBox)
      || !Array.isArray(control.parts) || control.parts.length === 0
      || control.parts.some(part => !validBox(part.outerBox ?? part.box))) {
      failures.push(`${name}完整真实边界或绘制元数据缺失`)
    }
  }
  const gaps = []
  const cancel = controls.DetailCancelButton
  for (const name of ['ZoomOutButton', 'ZoomInButton']) {
    const zoom = controls[name]
    if (!validBox(cancel?.fullBox) || !validBox(zoom?.fullBox)) continue
    const a = bounds(cancel.fullBox), b = bounds(zoom.fullBox)
    const cssGap = b.left - a.right
    const logicalGap = cssGap / scaleX
    const verticalOverlapCss = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
    gaps.push({ first: 'DetailCancelButton', second: name, cssGap, logicalGap,
      verticalOverlapCss, minimumLogicalGap })
    if (!Number.isFinite(logicalGap) || logicalGap < minimumLogicalGap - 0.001) {
      failures.push(`DetailCancelButton与${name}完整边界净隙不足${minimumLogicalGap}逻辑px`)
    }
  }
  return { minimumLogicalGap, scaleX, scaleY, controls, gaps, failures }
}

const requireEvidence = (condition, message) => { if (!condition) throw new Error(message) }

/** Shared hitTest validates the edge point. A capture listener observes the actual input delivery. */
export async function clickHudInnerEdge({ page, snapshot, name, edge, resolveCocosClickPoint }) {
  const control = snapshot.hud?.edgeControls?.[name]
  const scaleX = snapshot.screenViewport?.width / snapshot.viewport?.width
  requireEvidence(control?.active && control.drawable && validBox(control.box)
    && Number.isFinite(scaleX) && scaleX > 0, `${name}边缘点击几何缺失`)
  const box = bounds(control.box)
  const insetCss = Math.min(scaleX, control.box.width / 4)
  const candidate = { label: `${name}-${edge}-inner-edge`,
    x: edge === 'right' ? box.right - insetCss : box.left + insetCss,
    y: control.box.y }
  const point = await page.evaluate(resolveCocosClickPoint,
    { uuid: control.uuid, within: 'city', compare: [candidate] })
  const comparison = point.compare?.find(row => row.label === candidate.label)
  const neighbors = []
  for (const otherName of name === 'DetailCancelButton' ? ['ZoomOutButton', 'ZoomInButton'] : ['DetailCancelButton']) {
    const other = snapshot.hud.edgeControls[otherName]
    const otherPoint = await page.evaluate(resolveCocosClickPoint,
      { uuid: other.uuid, within: 'city', compare: [candidate] })
    const compared = otherPoint.compare?.find(row => row.label === candidate.label)
    neighbors.push({ name: otherName, uuid: other.uuid, resolved: otherPoint, comparison: compared,
      rejected: otherPoint.verified === true && compared?.insideCanvas === true
        && compared[otherPoint.camera] === false })
  }
  const result = { name, uuid: control.uuid, edge, insetLogical: insetCss / scaleX, candidate,
    point, comparison, neighbors, clicked: false, event: null }
  const requireClick = (condition, message) => {
    if (!condition) throw Object.assign(new Error(message), { edgeEvidence: result })
  }
  requireClick(point.verified === true && comparison?.insideCanvas === true
    && comparison[point.camera] === true && neighbors.every(row => row.rejected),
  `${name}真实内边缘引擎自命中或相邻控制排除失败`)
  const key = `city-hud-edge-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const armed = await page.evaluate(({ uuid, key }) => {
    const scene = window.cc.director.getScene()
    let node = null
    const visit = current => {
      if (current.uuid === uuid) node = current
      for (const child of current.children ?? []) visit(child)
    }
    visit(scene)
    if (!node?.activeInHierarchy) return false
    const callback = event => {
      globalThis[key].event = { type: event.type, targetUuid: event.target?.uuid ?? null,
        targetName: event.target?.name ?? null, currentTargetUuid: event.currentTarget?.uuid ?? null,
        currentTargetName: event.currentTarget?.name ?? null,
        eventPhase: event.eventPhase ?? null, observedAt: performance.now() }
    }
    globalThis[key] = { node, callback, event: null }
    node.once('touch-start', callback, null, true)
    return true
  }, { uuid: control.uuid, key })
  requireClick(armed, `${name}真实节点捕获监听未挂上`)
  try {
    await page.mouse.click(candidate.x, candidate.y)
    result.clicked = true
    await page.waitForTimeout(220)
    result.event = await page.evaluate(key => globalThis[key]?.event ?? null, key)
    requireClick(result.event?.targetUuid === control.uuid
      && result.event?.currentTargetUuid === control.uuid, `${name}真实touch-start接收者身份不符`)
    return result
  } finally {
    await page.evaluate(key => {
      const saved = globalThis[key]
      if (saved) saved.node.off('touch-start', saved.callback, null, true)
      delete globalThis[key]
    }, key)
  }
}

function matchesBuildingResponse(response, buildingId, pathname) {
  try {
    return response.request().method() === 'POST' && new URL(response.url()).pathname === pathname
      && response.request().postDataJSON()?.buildingId === buildingId
  } catch { return false }
}

async function buildingActionReceipt(page, buildingId, pathname) {
  try {
    const response = await page.waitForResponse(row => matchesBuildingResponse(row, buildingId, pathname), { timeout: 10_000 })
    const body = response.request().postDataJSON()
    const value = { method: response.request().method(), path: new URL(response.url()).pathname,
      httpStatus: response.status(), ok: response.ok(), requestId: body?.requestId,
      buildingId: body?.buildingId, envelope: null, error: null }
    try { value.envelope = await response.json() }
    catch (error) { value.error = { name: error.name, message: error.message } }
    return value
  } catch (error) { return { method: 'POST', path: pathname, buildingId,
    ok: false, error: { name: error.name, message: error.message } } }
}

const buildingState = city => (city?.buildings ?? []).map(row => ({ id: row.id, configId: row.configId,
  gridX: row.gridX, gridY: row.gridY, level: row.level, status: row.status }))
  .sort((a, b) => a.id.localeCompare(b.id))

// readView records the camera scale to four decimal places.
const matchesZoom = (actual, expected) => Number.isFinite(actual) && Number.isFinite(expected)
  && Math.abs(actual - expected) <= 0.0001

/** Runs after all existing cases. Both owned upgrade cycles restore the original building state. */
export async function runCityHudEdgeMatrix({ page, backend, playerId, openCity, readView, report,
  captureScreenshot, out, zoomDefault, zoomStep, expectedDefaultZoom, clampZoom,
  resolveCocosClickPoint, clickNodeViaCocos, defaultHudFailures }) {
  // Keep the shared Queue matrix and fixed-zoom callers on their original four viewports.
  const viewports = expectedDefaultZoom
    ? [['minimum-360', 960, 360], ...HUD_EDGE_VIEWPORTS]
    : HUD_EDGE_VIEWPORTS
  const defaultZoomFor = expectedDefaultZoom ?? (() => zoomDefault)
  const limitZoom = clampZoom ?? (value => value)
  const evidence = { schemaVersion: 1, status: 'RUNNING', newUidOnly: true,
    boundary: 'Owned dev memory account. Real upgrade/pause, actual UITransform geometry, real mouse and HTTP receipts. Ordinary progression and native input require separate acceptance.',
    apiReceipts: [], viewports: [], resume: null, cancel: null, directPausedCancel: null,
    initialState: null, finalState: null, error: null }
  const originalViewport = page.viewportSize()
  const requests = []
  let pendingResumeReceipt = null
  let pendingCancelReceipt = null
  let pendingDirectCancelReceipt = null
  let firstCancelRequestEnd = null
  let directCancelRequestStart = null
  const onRequest = request => {
    try {
      if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/city/cancel') return
      const body = request.postDataJSON()
      requests.push({ method: request.method(), path: '/city/cancel', requestId: body?.requestId,
        buildingId: body?.buildingId })
    } catch {}
  }
  page.on('request', onRequest)
  const requestId = action => `hud-edge-${action}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const api = async (pathname, body, headers = {}) => {
    const response = await fetch(`${backend}${pathname}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Player-Id': playerId, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) })
    const receipt = { path: pathname, method: body === undefined ? 'GET' : 'POST', body: body ?? null,
      httpStatus: response.status, ok: response.ok, envelope: null }
    evidence.apiReceipts.push(receipt)
    receipt.envelope = await response.json()
    requireEvidence(response.ok && receipt.envelope?.code === 0,
      `${pathname}真实准备/回读失败，HTTP=${response.status} code=${receipt.envelope?.code}`)
    return receipt.envelope
  }
  const fundToCapacity = async city => {
    // Both reversible cycles use live capacities and the existing owned dev ops path.
    const rewards = Object.entries(city.resources ?? {}).flatMap(([id, value]) => {
      const count = value.cap - value.current
      return Number.isSafeInteger(count) && count > 0 ? [{ type: 'RESOURCE', id, count, name: id }] : []
    })
    if (rewards.length > 0) {
      const token = process.env.ART_VERIFY_OPS_TOKEN ?? process.env.IRONOATH_OPS_TOKEN
      requireEvidence(typeof token === 'string' && token.length > 0, '自有dev补发令牌缺失')
      await api('/ops/mail/send', { requestId: requestId('fund'), playerId, title: 'HUD边缘验收资源',
        text: '自有dev账号暂停升级及取消的真实输入验收', actor: 'tools/verify-city-zoom-runtime', rewards },
      { 'X-Ops-Token': token })
      await api('/mail/claimAll', { requestId: requestId('claim') })
    }
  }
  try {
    requireEvidence((expectedDefaultZoom === undefined && clampZoom === undefined)
      || (typeof expectedDefaultZoom === 'function' && typeof clampZoom === 'function'),
      '动态倍率需要配套提供默认倍率与缩放上下限')
    const before = (await api('/city/list')).data
    evidence.initialState = buildingState(before)
    const main = before?.buildings?.find(row => row.configId === 'main_city')
    requireEvidence(main?.id && main.status === 'IDLE' && main.level > 0, '动作栏边缘相须从真实空闲主堡开始')
    await fundToCapacity(before)
    const started = await api('/city/upgrade', { requestId: requestId('upgrade'), configId: main.configId })
    requireEvidence(started.data?.buildingId === main.id && Number.isFinite(started.data.finishAt)
      && started.data.finishAt > started.serverNow, '主堡真实升级身份/未来完工时间缺失')
    const paused = await api('/city/pause', { requestId: requestId('pause'), buildingId: main.id })
    requireEvidence(paused.data?.buildingId === main.id && paused.data.status === 'PAUSED', '真实主堡未暂停')
    const serverPaused = (await api('/city/list')).data?.buildings?.find(row => row.id === main.id)
    requireEvidence(serverPaused?.status === 'PAUSED' && serverPaused.level === main.level, '服务端暂停主堡读回不符')
    evidence.pausedBuilding = serverPaused
    for (const [label, width, height] of viewports) {
      await page.setViewportSize({ width, height })
      await openCity()
      const returnPoint = await clickNodeViaCocos(page, { name: 'ReturnMainCityButton', within: 'city' })
      await page.waitForTimeout(220)
      const beforeZoom = await readView()
      const geometry = hudControlSeparation(beforeZoom)
      const expectedDefault = defaultZoomFor(beforeZoom)
      const row = { label, viewport: { width, height }, returnPoint, beforeZoom, geometry,
        expectedDefault, zoomIn: null, expectedAfter: null, zoomClick: null, afterZoom: null, zoomChanged: false }
      evidence.viewports.push(row)
      const ready = returnPoint.clicked === true && returnPoint.verified === true
        && beforeZoom.selectionState.selectedId === main.id && geometry.failures.length === 0
      report(`${label}取消与缩放完整真实边界至少8逻辑px净隙`, ready, geometry.failures.join('；'))
      await captureScreenshot({ path: path.join(out, `city-hud-edge-${label}-paused.png`) })
      requireEvidence(ready, `${label}回主堡或完整边界门失败`)
      const requestsBeforeZoom = requests.length
      const pausedAtZoom = (snapshot, expected) => matchesZoom(snapshot.zoom, expected)
        && snapshot.selectionState.selectedId === main.id
        && snapshot.hud.edgeControls.DetailCancelButton.active === true
        && requests.length === requestsBeforeZoom
      requireEvidence(pausedAtZoom(beforeZoom, expectedDefault),
        `${label}回主堡未恢复暂停选择和默认倍率，实测${beforeZoom.zoom}，期望${expectedDefault}`)
      let source = beforeZoom
      let expectedSource = expectedDefault
      const atMinimum = matchesZoom(limitZoom(expectedDefault - zoomStep), expectedDefault)
      requireEvidence(label !== 'minimum-360' || atMinimum, '360 高度未覆盖最低倍率')
      if (atMinimum) {
        // A no-op at the lower bound cannot establish that the zoom-out edge works.
        expectedSource = limitZoom(expectedDefault + zoomStep)
        const click = await clickHudInnerEdge({ page, snapshot: beforeZoom, name: 'ZoomInButton',
          edge: 'left', resolveCocosClickPoint })
        source = await readView()
        const zoomInGeometry = hudControlSeparation(source)
        const passed = source.zoom > beforeZoom.zoom && pausedAtZoom(source, expectedSource)
          && zoomInGeometry.failures.length === 0
        row.zoomIn = { click, expected: expectedSource, after: source, geometry: zoomInGeometry, passed }
        report(`${label}最低倍率先点放大内边缘一步且未触发取消`, passed,
          JSON.stringify({ before: beforeZoom.zoom, after: source.zoom, expected: expectedSource }))
        requireEvidence(passed, `${label}放大内边缘未生效、误触取消或完整边界不符`)
      }
      row.expectedAfter = limitZoom(expectedSource - zoomStep)
      row.zoomClick = await clickHudInnerEdge({ page, snapshot: source, name: 'ZoomOutButton',
        edge: 'left', resolveCocosClickPoint })
      row.afterZoom = await readView()
      row.zoomChanged = row.afterZoom.zoom < source.zoom && pausedAtZoom(row.afterZoom, row.expectedAfter)
      report(`${label}缩小键朝取消侧真实内边缘改变倍数且未触发取消`, row.zoomChanged,
        JSON.stringify({ before: source.zoom, after: row.afterZoom.zoom, expected: row.expectedAfter }))
      requireEvidence(row.zoomChanged, `${label}真实缩放内边缘未生效或误触取消`)
    }
    // Retain the production resume and UPGRADING cancellation path before the direct PAUSED cycle.
    evidence.resume = { point: null, receipt: null, row: null }
    pendingResumeReceipt = buildingActionReceipt(page, main.id, '/city/resume').then(receipt => {
      evidence.resume.receipt = receipt
      return receipt
    })
    evidence.resume.point = await clickNodeViaCocos(page, { name: 'DetailResumeButton', within: 'SelectionBar' })
    const resumeReceipt = await pendingResumeReceipt
    requireEvidence(evidence.resume.point.clicked === true && evidence.resume.point.verified === true
      && resumeReceipt.ok === true && resumeReceipt.httpStatus === 200
      && resumeReceipt.envelope?.code === 0 && resumeReceipt.buildingId === main.id
      && typeof resumeReceipt.requestId === 'string' && resumeReceipt.requestId.length > 0
      && resumeReceipt.envelope?.data?.buildingId === main.id
      && resumeReceipt.envelope?.data?.status === 'UPGRADING', '真实恢复按钮或恢复升级业务回执失败')
    await page.waitForFunction(buildingId => {
      const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
      const row = view?.panel?.rows?.find(row => row.id === buildingId)
      return row?.upgrading === true && row?.paused === false && row?.collectable === false
    }, main.id, { timeout: 5000 })
    evidence.resume.row = await page.evaluate(buildingId => {
      const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
      const row = view?.panel?.rows?.find(row => row.id === buildingId)
      return row ? { id: row.id, configId: row.configId, level: row.level,
        upgrading: row.upgrading, paused: row.paused, collectable: row.collectable } : null
    }, main.id)
    report('真实恢复按钮将生产主堡恢复升级后再验取消边缘', evidence.resume.row?.id === main.id
      && evidence.resume.row.upgrading === true && evidence.resume.row.paused === false
      && evidence.resume.row.collectable === false)
    const beforeCancel = await readView()
    const cancelGeometry = hudControlSeparation(beforeCancel)
    report('恢复升级后取消与两个缩放完整边界仍至少8逻辑px', cancelGeometry.failures.length === 0,
      cancelGeometry.failures.join('；'))
    requireEvidence(cancelGeometry.failures.length === 0, '恢复升级后的取消完整边界门失败')
    evidence.cancel = { before: beforeCancel, click: null, receipt: null, requests: [],
      geometry: cancelGeometry, requestMatches: false, after: null, restoredState: false, passed: false }
    pendingCancelReceipt = buildingActionReceipt(page, main.id, '/city/cancel').then(receipt => {
      evidence.cancel.receipt = receipt
      return receipt
    })
    const click = await clickHudInnerEdge({ page, snapshot: beforeCancel, name: 'DetailCancelButton',
      edge: 'right', resolveCocosClickPoint })
    evidence.cancel.click = click
    const receipt = await pendingCancelReceipt
    await page.waitForTimeout(800)
    const afterCancel = await readView()
    const after = (await api('/city/list')).data
    evidence.finalState = buildingState(after)
    firstCancelRequestEnd = requests.length
    const targetRequests = requests.slice(0, firstCancelRequestEnd).filter(row => row.buildingId === main.id)
    const requestMatches = targetRequests.length === 1 && typeof targetRequests[0].requestId === 'string'
      && targetRequests[0].requestId.length > 0
      && targetRequests[0].requestId === receipt.requestId
    const restoredState = JSON.stringify(evidence.initialState) === JSON.stringify(evidence.finalState)
    const cancelPassed = click.clicked === true && receipt.ok === true && receipt.httpStatus === 200
      && receipt.envelope?.code === 0 && receipt.buildingId === main.id && requestMatches && restoredState
      && afterCancel.selectionState.selectedId === main.id
      && afterCancel.hud.edgeControls.DetailCancelButton.active === false
      && Math.abs(afterCancel.zoom - beforeCancel.zoom) <= 0.03
    evidence.cancel = { before: beforeCancel, geometry: cancelGeometry, click, receipt, requests: targetRequests,
      requestMatches, after: afterCancel, restoredState, passed: cancelPassed }
    report('取消键朝缩放侧真实内边缘唯一取消正确建筑且保持原等级集合', cancelPassed)
    await captureScreenshot({ path: path.join(out, 'city-hud-edge-real-cancelled.png') })
    requireEvidence(cancelPassed, '真实取消边缘回执或建筑状态恢复不符')

    directCancelRequestStart = requests.length
    evidence.directPausedCancel = { initialState: buildingState(after), pausedBuilding: null,
      returnPoint: null, row: null, before: null, geometry: null, click: null, receipt: null,
      requests: [], requestMatches: false, after: null, finalState: null, restoredState: false, passed: false }
    const idleMain = after?.buildings?.find(row => row.id === main.id)
    requireEvidence(idleMain?.status === 'IDLE' && idleMain.level === main.level,
      '暂停态直接取消第二轮须从已恢复原等级的空闲主堡开始')
    await fundToCapacity(after)
    const directStarted = await api('/city/upgrade', { requestId: requestId('direct-upgrade'), configId: main.configId })
    requireEvidence(directStarted.data?.buildingId === main.id && Number.isFinite(directStarted.data.finishAt)
      && directStarted.data.finishAt > directStarted.serverNow, '第二轮主堡真实升级身份/未来完工时间缺失')
    const directPaused = await api('/city/pause', { requestId: requestId('direct-pause'), buildingId: main.id })
    requireEvidence(directPaused.data?.buildingId === main.id && directPaused.data.status === 'PAUSED',
      '第二轮真实主堡未暂停')
    const directServerPaused = (await api('/city/list')).data?.buildings?.find(row => row.id === main.id)
    evidence.directPausedCancel.pausedBuilding = directServerPaused
    requireEvidence(directServerPaused?.status === 'PAUSED' && directServerPaused.level === main.level,
      '第二轮服务端暂停主堡读回不符')
    await openCity()
    evidence.directPausedCancel.returnPoint = await clickNodeViaCocos(page,
      { name: 'ReturnMainCityButton', within: 'city' })
    await page.waitForFunction(buildingId => {
      const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
      const row = view?.panel?.rows?.find(row => row.id === buildingId)
      return row?.paused === true && row?.upgrading === false && row?.collectable === false
    }, main.id, { timeout: 5000 })
    evidence.directPausedCancel.row = await page.evaluate(buildingId => {
      const view = window.cc.director.getScene().getComponentInChildren('CityPanelView')
      const row = view?.panel?.rows?.find(row => row.id === buildingId)
      return row ? { id: row.id, configId: row.configId, level: row.level,
        upgrading: row.upgrading, paused: row.paused, collectable: row.collectable } : null
    }, main.id)
    const directBefore = await readView()
    const directGeometry = hudControlSeparation(directBefore)
    evidence.directPausedCancel.before = directBefore
    evidence.directPausedCancel.geometry = directGeometry
    const directReturn = evidence.directPausedCancel.returnPoint
    const directRow = evidence.directPausedCancel.row
    const directReady = directReturn.clicked === true && directReturn.verified === true
      && directRow?.id === main.id && directRow.level === main.level && directRow.paused === true
      && directRow.upgrading === false && directRow.collectable === false
      && directBefore.selectionState.selectedId === main.id && directGeometry.failures.length === 0
    report('第二轮暂停主堡回选且取消与两个缩放完整边界至少8逻辑px', directReady,
      directGeometry.failures.join('；'))
    requireEvidence(directReady, '第二轮暂停主堡回选或取消完整边界门失败')
    await captureScreenshot({ path: path.join(out, 'city-hud-edge-direct-paused-before-cancel.png') })
    pendingDirectCancelReceipt = buildingActionReceipt(page, main.id, '/city/cancel').then(receipt => {
      evidence.directPausedCancel.receipt = receipt
      return receipt
    })
    evidence.directPausedCancel.click = await clickHudInnerEdge({ page, snapshot: directBefore,
      name: 'DetailCancelButton', edge: 'right', resolveCocosClickPoint })
    const directReceipt = await pendingDirectCancelReceipt
    await page.waitForTimeout(800)
    const directAfter = await readView()
    const directFinal = (await api('/city/list')).data
    evidence.finalState = buildingState(directFinal)
    const directRequests = requests.slice(directCancelRequestStart)
    const directRequestMatches = directRequests.length === 1 && directRequests[0].buildingId === main.id
      && typeof directRequests[0].requestId === 'string' && directRequests[0].requestId.trim().length > 0
      && directRequests[0].requestId === directReceipt.requestId
      && directRequests[0].requestId !== receipt.requestId
    const directRestored = JSON.stringify(evidence.initialState) === JSON.stringify(evidence.finalState)
    const directClick = evidence.directPausedCancel.click
    const directPassed = directClick.clicked === true
      && directClick.event?.targetUuid === directBefore.hud.edgeControls.DetailCancelButton.uuid
      && directClick.event?.currentTargetUuid === directBefore.hud.edgeControls.DetailCancelButton.uuid
      && directReceipt.ok === true && directReceipt.httpStatus === 200 && directReceipt.envelope?.code === 0
      && directReceipt.buildingId === main.id && directReceipt.envelope?.data?.buildingId === main.id
      && directRequestMatches && directRestored && directAfter.selectionState.selectedId === main.id
      && directAfter.hud.edgeControls.DetailCancelButton.active === false
      && Math.abs(directAfter.zoom - directBefore.zoom) <= 0.03
    Object.assign(evidence.directPausedCancel, { requests: directRequests, requestMatches: directRequestMatches,
      after: directAfter, finalState: evidence.finalState, restoredState: directRestored, passed: directPassed })
    report('第二轮暂停态取消右内缘唯一新请求业务成功且恢复原等级建筑集合', directPassed)
    await captureScreenshot({ path: path.join(out, 'city-hud-edge-direct-paused-cancelled.png') })
    requireEvidence(directPassed, '第二轮暂停态直接取消输入/回执/原等级集合恢复不符')
    evidence.status = 'PASSED'
  } catch (error) {
    evidence.status = 'FAILED'
    evidence.error = { name: error.name, message: error.message, edgeEvidence: error.edgeEvidence ?? null }
    report('取消与缩放完整边界及真实边缘相完整执行', false, error.message)
  } finally {
    if (pendingResumeReceipt) await pendingResumeReceipt
    if (pendingCancelReceipt) await pendingCancelReceipt
    if (pendingDirectCancelReceipt) await pendingDirectCancelReceipt
    if (evidence.cancel) evidence.cancel.requests = requests.slice(0, firstCancelRequestEnd ?? requests.length)
      .filter(row => row.buildingId === evidence.pausedBuilding?.id)
    if (evidence.directPausedCancel) evidence.directPausedCancel.requests = requests.slice(directCancelRequestStart)
    page.off('request', onRequest)
    try {
      await page.setViewportSize(originalViewport)
      await openCity()
      const restored = await readView()
      const failures = [...defaultHudFailures(restored)]
      if (expectedDefaultZoom && !matchesZoom(restored.zoom, defaultZoomFor(restored))) {
        failures.push('恢复原尺寸后未回到该视口默认倍率')
      }
      evidence.uiRestoration = { viewport: originalViewport, snapshot: restored, failures }
      report('追加边缘相后恢复原尺寸且原完整HUD门保持绿', failures.length === 0, failures.join('；'))
      if (failures.length > 0) evidence.status = 'FAILED'
      await captureScreenshot({ path: path.join(out, 'city-hud-edge-restored-original-viewport.png') })
    } catch (error) {
      evidence.status = 'FAILED'
      evidence.uiRestoration = { error: { name: error.name, message: error.message } }
      report('追加边缘相后真实页面恢复完成', false, error.message)
    }
  }
  return evidence
}
