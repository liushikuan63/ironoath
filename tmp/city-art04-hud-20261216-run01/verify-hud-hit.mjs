import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { clickNodeViaCocos } from '../../tools/lib/cocos-click.mjs'
import { startPreviewServer } from '../../tools/lib/preview-server.mjs'

const repo = process.cwd()
const sourceRoot = path.resolve(process.env.CITYART02_SOURCE_ROOT)
const web = path.resolve(process.env.CITYART02_WEB_ROOT)
const out = path.resolve(process.env.CITYART02_OUT)
const fixturePath = path.resolve(process.env.CITYART02_FIXTURE_PATH)
const baseHead = '2bffb6ba682b64735d616d49b598dbd1a7f70298'
const cityViewPath = 'client/assets/scripts/scene/CityPanelView.ts'
const expectedCityViewSha256 = 'ac74324c74f76ffb6c73041f5c2ccc4eee0b08b2e45353afc4ce6fb98e1d41ea'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => hash(readFileSync(file))
const input = JSON.parse(readFileSync(fixturePath, 'utf8'))
const now = input.fixedClockEpochMs
const city = input.cityListResponse.data
const initData = structuredClone(input.playerInitResponse.data)
delete initData.authToken // The test harness scrubs auth tokens from persisted evidence; the local UI fixture does not require one.
const deviceId = input.deviceId
const traceId = `city-art02-layout-${String(input.playerId).slice(-8)}`
const count = input.layout === 'partial' ? 8 : 15
const frames = Object.fromEntries(city.buildings.map(({configId}) => {
  const asset = 'building-' + configId.replaceAll('_', '-') + '-v1'
  const meta = JSON.parse(readFileSync(path.join(repo, 'client/assets/resources/ui/generated/buildings', asset + '.png.meta'), 'utf8'))
  return [configId, Object.values(meta.subMetas).find(entry => entry.importer === 'sprite-frame').uuid]
}))
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/',
  '/stage/', '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/',
  '/activity/', '/mail/', '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/']
const offline = initData.offlineReport
const overlay = { expected: now - offline.previousLoginAt >= offline.minIdleMinutes * 60000, before: null, click: null, after: null }
function offlineVisible() {
  const find = n => n?.name === 'OfflineReport' ? n : (n?.children ?? []).map(find).find(Boolean)
  return find(window.cc.director.getScene())?.activeInHierarchy ?? null
}
const requests = [], fallbacks = [], deniedWrites = [], blocked = [], failed = [], pageErrors = [], consoleErrors = []
let browser, context, preview, page, origin, state = null, screenshot = null, failureScreenshot = null, error = null, sourceAudit = null, interaction = null, techFixture = null
const envelope = (data, extra = {}) => ({ code: 0, msg: '', data, traceId, serverNow: now, detail: null, ...extra })

async function freeLoopbackPort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
  return port
}

async function settleTwoFrames() {
  await page.evaluate(() => new Promise(resolve => window.cc.director.once(window.cc.Director.EVENT_AFTER_DRAW,
    () => window.cc.director.once(window.cc.Director.EVENT_AFTER_DRAW, resolve))))
}

async function readSceneState() {
  return page.evaluate(() => {
    const find = (node, name) => {
      if (!node) return null
      if (node.name === name) return node
      for (const child of node.children ?? []) { const found = find(child, name); if (found) return found }
      return null
    }
    const view = find(window.cc.director.getScene(), 'city')?.getComponent('CityPanelView')
    const sx = window.cc.view.getScaleX(), sy = window.cc.view.getScaleY()
    const visible = window.cc.view.getVisibleSize()
    const fillsViewport = innerWidth === Math.round(visible.width * sx) && innerHeight === Math.round(visible.height * sy)
    const pos = node => {
      const world = node.getWorldPosition()
      return { x: world.x * sx, y: innerHeight - world.y * sy }
    }
    const tiles = view.gridTiles.map(tile => {
      const frame = tile.icon.getComponent('cc.Sprite')?.spriteFrame
      return { gridX: tile.plate.gridX, gridY: tile.plate.gridY,
        labelAnchor: tile.labelAnchor.activeInHierarchy, nameplate: tile.nameplate.activeInHierarchy,
        icon: tile.icon.activeInHierarchy, levelLabel: tile.levelLabel.node.activeInHierarchy,
        nameLabel: tile.nameLabel.node.activeInHierarchy, name: tile.nameLabel.string, level: tile.levelLabel.string,
        frameUuid: frame?.uuid ?? frame?._uuid ?? null, frameName: frame?.name ?? null,
        base: pos(tile.icon), label: pos(tile.nameplate) }
    })
    const previews = [...(view?.previewNodes?.entries?.() ?? [])]
      .map(([configId, node]) => ({ configId, active: node.active }))
    return { fillsViewport, sx, sy, zoom: view?.zoom ?? null, selectedId: view?.selectedId ?? null,
      selectedTitle: view?.selectedTitle?.string ?? null, selectedStatus: view?.selectedStatus?.string ?? null,
      gridSize: view?.resp?.gridSize ?? null, buildings: view?.resp?.buildings ?? [],
      rows: view?.panel?.rows ?? [], tiles, previews, referenceStage: view?.referenceStage ?? null,
      buildMode: view?.buildMode ?? null,
      contentWidth: view?.contentWidth ?? null, contentHeight: view?.contentHeight ?? null }
  })
}

try {
  assert(input.profile === 'test' && input.backingStore === 'in-memory repositories')
  assert.equal(input.expectedAndAssertedHttpStatus, 200)
  assert.equal(input.history.length, count + 6)
  assert.equal(input.playerId, initData.playerId)
  assert.equal(initData.cityLevel, 8)
  assert.deepEqual(input.beforeRelogin.data, city)
  for (const response of [input.playerInitResponse, input.beforeRelogin, input.cityListResponse]) {
    assert.equal(response.code, 0)
    assert.equal(response.serverNow, now)
    assert.equal(response.data.serverNow, now)
  }
  assert.equal(city.buildings.length, count)
  assert.equal(city.buildOptions.length, 15 - count)
  assert.equal(city.gridSize, 6)
  for (const row of city.buildings) {
    const stored = input.storedCity.buildings.find(item => item.instanceId === row.id)
    for (const key of ['configId', 'level', 'gridX', 'gridY', 'status']) assert.equal(stored[key], row[key])
  }
  for (const [key, resource] of Object.entries(city.resources)) {
    assert.equal(resource.current, initData.resources[key].current)
    assert.equal(resource.current, input.storedPlayerResources[key].current)
  }
  const expectedBuildings = city.buildings.map(({ id, configId, level, gridX, gridY, status, name }) =>
    ({ id, configId, level, gridX, gridY, status, name })).sort((a, b) => a.configId.localeCompare(b.configId))
  assert.equal(existsSync(path.join(web, 'index.html')) && existsSync(path.join(web, 'application.js')), true,
    'isolated Cocos build is incomplete')
  assert.equal(existsSync(path.join(out, 'report.actual.json')), false, 'refusing to overwrite this runtime report')
  mkdirSync(out, { recursive: true })

  const isolatedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const isolatedStatus = execFileSync('git', ['status', '--porcelain'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const cityViewSha = fileHash(path.join(repo, cityViewPath))
  const isolatedCityViewSha = fileHash(path.join(sourceRoot, cityViewPath))
  assert.equal(isolatedHead, baseHead)
  assert.equal(isolatedStatus, ' M client/assets/scripts/scene/CityPanelView.ts')
  assert.equal(cityViewSha, expectedCityViewSha256)
  assert.equal(isolatedCityViewSha, expectedCityViewSha256)
  sourceAudit = { currentSourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
    isolatedBuildHead: isolatedHead, isolatedWorktreeStatus: isolatedStatus,
    primaryCityPanelViewSha256: cityViewSha, isolatedCityPanelViewSha256: isolatedCityViewSha,
    fixturePath: path.relative(repo, fixturePath).replaceAll(path.sep, '/'), fixtureSha256: fileHash(fixturePath),
    buildIndexSha256: fileHash(path.join(web, 'index.html')),
    buildApplicationSha256: fileHash(path.join(web, 'application.js')) }

  const port = await freeLoopbackPort()
  origin = `http://127.0.0.1:${port}`
  preview = await startPreviewServer({ root: web, backend: origin, port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), deviceId)
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      blocked.push({ method: request.method(), origin: url.origin, path: url.pathname })
      return route.abort()
    }
    if (!apiPrefixes.some(prefix => url.pathname === prefix.slice(0, -1) || url.pathname.startsWith(prefix))) {
      return route.continue()
    }
    let body = null
    try { body = request.postDataJSON() } catch {}
    requests.push({ method: request.method(), path: url.pathname })
    if (request.method() !== 'GET'
        && !['/ops/app/version', '/player/init', '/ops/track/batch', '/time/sync'].includes(url.pathname)) {
      deniedWrites.push({ method: request.method(), path: url.pathname, code: 19001 })
      return route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify(envelope(null, { code: 19001, msg: 'fixture forbids writes' })) })
    }
    let data
    switch (url.pathname) {
      case '/ops/app/version': data = { latest: '1.0.0', forceUpdate: false, grayEnabled: false, notice: null,
        trackPolicy: { maxBatchSize: 1000, flushSeconds: 3600 }, networkTuning: { maxRetryAttempts: 1,
          retryBaseDelayMs: 250, retryMaxDelayMs: 1000, offlineQueueMax: 32, requestTimeoutMs: 5000,
          timeSyncAlphaFixed: 2000, timeSyncJitterFactorFixed: 50000, timeSyncInitialBestRttMs: 500 }, support: null }; break
      case '/social/summary': data = { events: [], pendingHelps: 0, alliance: null, serverNow: now }; break
      case '/social/helpRequests': data = { requests: [], pendingHelps: 0, serverNow: now }; break
      case '/player/init': data = initData; break
      case '/time/sync': data = { serverNow: now }; break
      case '/player/power': data = { power: initData.power, currentMatchPower: initData.power.matchPower,
        peakMemoryFloor: initData.power.peakPower, breakdown: initData.power.breakdown ?? {}, serverNow: now }; break
      case '/city/list': data = structuredClone(city); break
      case '/city/harvest-learning': data = { resources: [], collectAllUnlocked: false,
        requiredMainLevel: 4, unlockReason: 'fixture', serverNow: now }; break
      case '/world/marches': data = { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
        peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow: now }; break
      case '/battle/reports': case '/world/reports': data = { reports: [], serverNow: now }; break
      case '/guide/script': data = { steps: [], version: traceId, nextStepIndex: null, applies: false, serverNow: now }; break
      case '/gift/popup': data = { popup: false, giftId: null, offerId: null, productId: null, expiresAt: null }; break
      case '/tech/list': data = { techs: [], queue: { techId: null, finishAt: null, startedAt: 0, totalSeconds: 0, remainingSeconds: 0 },
        academyLevel: 1, serverNow: now }; techFixture = { httpStatus: 200, code: 0, academyLevel: 1, techCount: 0 }; break
      case '/ops/track/batch': data = { accepted: Array.isArray(body?.events) ? body.events.length : 0,
        droppedBatches: body?.droppedBatches ?? 0 }; break
      default:
        fallbacks.push({ method: request.method(), path: url.pathname })
        data = { items: [], list: [], rows: [], resources: [], reports: [], marches: [], heroes: [], equipment: [], serverNow: now }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(data)) })
  })
  await context.routeWebSocket(url => url.protocol === 'ws:' && url.host === new URL(origin).host && url.pathname === '/ws', socket => {
    socket.onMessage(raw => {
      let message = {}
      try { message = JSON.parse(String(raw)) } catch {}
      if (message.type === 'bind') socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow: now }))
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', serverNow: now }))
    })
  })
  page = await context.newPage()
  page.on('pageerror', exception => pageErrors.push(exception.stack ?? exception.message))
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('requestfailed', request => {
    if (new URL(request.url()).pathname !== '/favicon.ico') failed.push({ url: request.url(), error: request.failure()?.errorText })
  })
  const initResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/player/init'
    && response.request().method() === 'POST', { timeout: 30000 })
  const cityResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/city/list', { timeout: 30000 })
  await page.goto(`${origin}/?panel=city`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  assert.equal((await initResponse).status(), 200)
  assert.equal((await cityResponse).status(), 200)
  await page.waitForFunction(expected => {
    const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    const view = find(window.cc?.director?.getScene())?.getComponent('CityPanelView')
    return view?.resp?.buildings?.length === expected && view.gridTiles?.length === view.resp.gridSize ** 2
      && view.resp.buildings.every(b => view.gridTiles.some(t =>
        t.plate.gridX === b.gridX && t.plate.gridY === b.gridY && t.icon.activeInHierarchy))
  }, count, { timeout: 30000 })
  await settleTwoFrames()
  const debugNodes = await page.evaluate(() => { const out=[]; const walk=n=>{ if(!n)return; if(String(n.name??'').toLowerCase().includes('tech')||String(n.name??'').toLowerCase().includes('close')) out.push({name:n.name,active:n.activeInHierarchy,enabled:n.active,children:(n.children??[]).map(c=>c.name)}); for(const c of (n.children??[]))walk(c)}; walk(window.cc?.director?.getScene()); return out })
  writeFileSync(path.join(out, 'debug-nodes.json'), JSON.stringify(debugNodes, null, 2))
  const debugLabels = await page.evaluate(() => {
    const out = []
    const walk = n => {
      if (!n) return
      const label = n.getComponent?.('cc.Label')
      const text = String(label?.string ?? '')
      if (text.includes('研究') || text.includes('关闭') || text.includes('科技')) {
        const chain = []
        let p = n
        while (p && chain.length < 12) { chain.push({ name: p.name, active: p.activeInHierarchy, enabled: p.active }); p = p.parent }
        const ui = n.getComponent?.('cc.UITransform')
        out.push({ name: n.name, text, active: n.activeInHierarchy, chain, world: { x: n.worldPosition?.x, y: n.worldPosition?.y }, size: ui ? { width: ui.width, height: ui.height } : null })
      }
      for (const c of (n.children ?? [])) walk(c)
    }
    walk(window.cc?.director?.getScene())
    return out
  })
  writeFileSync(path.join(out, 'debug-labels.json'), JSON.stringify(debugLabels, null, 2))
  if (overlay.expected) await page.waitForFunction(offlineVisible, null, { timeout: 8000 })
  overlay.before = await page.evaluate(offlineVisible)
  assert.equal(overlay.before, overlay.expected)
  if (overlay.before) {
    overlay.click = await clickNodeViaCocos(page, { name: '离线汇总知道了', within: 'OfflineReport' })
    assert.ok(overlay.click.verified && overlay.click.clicked, JSON.stringify(overlay.click))
    await settleTwoFrames()
  }
  overlay.after = await page.evaluate(offlineVisible)
  assert.equal(overlay.after, false)
  const close = await clickNodeViaCocos(page, { name: 'close' })
  writeFileSync(path.join(out, 'close-click.json'), JSON.stringify(close, null, 2))
  if (close.verified && close.clicked) await settleTwoFrames()
  assert.equal(await page.evaluate(() => {
    const find = node => node?.name === 'techPanel' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    return Boolean(find(window.cc?.director?.getScene())?.activeInHierarchy)
  }), false)
  state = await readSceneState()
  assert.equal(state.fillsViewport, true)
  assert.equal(state.gridSize, city.gridSize)
  assert.equal(state.contentWidth, 960)
  assert.equal(state.contentHeight, 600)
  assert.equal(state.zoom, 0.95)
  assert.equal(state.selectedId, null)
  assert.equal(state.buildMode, false)
  const actualBuildings = state.buildings.map(({ id, configId, level, gridX, gridY, status, name }) =>
    ({ id, configId, level, gridX, gridY, status, name })).sort((a, b) => a.configId.localeCompare(b.configId))
  assert.deepEqual(actualBuildings, expectedBuildings)
  assert.equal(state.rows.length, count)
  assert.deepEqual(state.rows.map(({ id, configId, name, level, gridX, gridY }) =>
    ({ id, configId, name, level, gridX, gridY })).sort((a, b) => a.configId.localeCompare(b.configId)),
  expectedBuildings.map(({ id, configId, name, level, gridX, gridY }) =>
    ({ id, configId, name, level, gridX, gridY })))
  assert.equal(state.tiles.length, city.gridSize ** 2)
  const visibleTiles = state.tiles.filter(tile => tile.labelAnchor || tile.nameplate || tile.icon || tile.levelLabel || tile.nameLabel)
  assert.deepEqual(visibleTiles.map(tile => ({ gridX: tile.gridX, gridY: tile.gridY })).sort((a, b) =>
    a.gridY - b.gridY || a.gridX - b.gridX), state.buildings.map(row => ({ gridX: row.gridX, gridY: row.gridY }))
      .sort((a, b) => a.gridY - b.gridY || a.gridX - b.gridX))
  for (const building of state.buildings) {
    const tile = visibleTiles.find(candidate => candidate.gridX === building.gridX && candidate.gridY === building.gridY)
    assert.ok(tile, `missing rendered tile for ${building.configId} at (${building.gridX},${building.gridY})`)
    assert.ok(tile.labelAnchor && tile.nameplate && tile.icon && tile.levelLabel && tile.nameLabel, building.configId)
    assert.equal(tile.name, building.name)
    assert.equal(tile.level, building.level + '级')
    assert.equal(tile.frameUuid, frames[building.configId], building.configId + ' sprite')
    assert.ok([tile.base.x, tile.base.y, tile.label.x, tile.label.y].every(Number.isFinite))
  }
  assert.equal(state.referenceStage, true, 'the final-source scene should be using its reference-stage terrain')
  // CityPanelView intentionally does not construct Plan-* nodes for a reference-stage terrain.
  // If a future stage does create them, the check below requires every one to stay hidden.
  assert.equal(state.previews.filter(node => node.active).length, 0)
  const target = city.buildings.find(row => row.configId === 'siege_workshop')
  assert.ok(target, 'north fixture must contain the registered siege workshop')
  assert.deepEqual([target.gridX, target.gridY], [0, 3])
  const targetRow = state.rows.find(row => row.id === target.id)
  assert.ok(targetRow, 'Cocos detail row must refer to the HTTP building instance')
  const targetTile = state.tiles.find(tile => tile.gridX === target.gridX && tile.gridY === target.gridY)
  assert.ok(targetTile?.icon && targetTile?.nameplate && targetTile?.nameLabel)
  const hitNode = `Grid-${target.gridY * city.gridSize + target.gridX}`
  interaction = { contract: '#2774 CITY-ART-04 north-edge base routed through overlapping research HUD',
    target: { id: target.id, configId: target.configId, name: target.name, title: targetRow.title,
      statusText: targetRow.statusText, gridX: target.gridX, gridY: target.gridY,
      base: targetTile.base, label: targetTile.label, hitNode },
    before: { selectedId: state.selectedId, selectedTitle: state.selectedTitle, selectedStatus: state.selectedStatus },
    beforeTechListRequestCount: requests.filter(request => request.path === '/tech/list').length,
    click: null, after: null }
  interaction.click = await clickNodeViaCocos(page, { name: hitNode, within: 'city' })
  assert.ok(interaction.click.verified && interaction.click.clicked, JSON.stringify(interaction.click))
  assert.ok(Math.abs(interaction.click.x - targetTile.base.x) < 0.5)
  assert.ok(Math.abs(interaction.click.y - targetTile.base.y) < 0.5)
  await settleTwoFrames()
  state = await readSceneState()
  interaction.techListRequestCount = requests.filter(request => request.path === '/tech/list').length
  interaction.hudHit = await page.evaluate((base) => {
    const find = (node, name) => { if (!node) return null; if (node.name === name) return node; for (const child of (node.children ?? [])) { const found = find(child, name); if (found) return found } return null }
    const node = find(window.cc?.director?.getScene(), 'TechOpenButton')
    const ui = node?.getComponent?.('cc.UITransform')
    if (!node || !ui) return null
    const world = node.getWorldPosition(); const sx = window.cc.view.getScaleX(); const sy = window.cc.view.getScaleY()
    const center = { x: world.x * sx, y: innerHeight - world.y * sy }; const width = ui.width * sx; const height = ui.height * sy
    return { active: node.activeInHierarchy, center, width, height, containsBase: base.x >= center.x - width / 2 && base.x <= center.x + width / 2 && base.y >= center.y - height / 2 && base.y <= center.y + height / 2 }
  }, targetTile.base)
  interaction.afterTechPanel = await page.evaluate(() => {
    const find = (node, name) => { if (!node) return null; if (node.name === name) return node; for (const child of (node.children ?? [])) { const found = find(child, name); if (found) return found } return null }
    const panel = find(window.cc?.director?.getScene(), 'techPanel')
    const labels = []
    const walk = node => { if (!node) return; const label = node.getComponent?.('cc.Label'); if (label?.string && String(label.string).includes('研究')) labels.push({ name: node.name, text: String(label.string), active: node.activeInHierarchy }); for (const child of (node.children ?? [])) walk(child) }
    walk(window.cc?.director?.getScene())
    return { panelActive: panel?.activeInHierarchy ?? null, labels }
  })
  interaction.after = { selectedId: state.selectedId, selectedTitle: state.selectedTitle, selectedStatus: state.selectedStatus }
  assert.equal(state.selectedId, target.id)
  assert.equal(interaction.techListRequestCount, interaction.beforeTechListRequestCount)
  assert.equal(interaction.afterTechPanel.panelActive, false)
  assert.equal(state.buildMode, false)

  const screenshotPath = path.join(out, 'city-art04-hud-interception-regression-1440x900.png')
  assert.equal(existsSync(screenshotPath), false, 'refusing to overwrite screenshot')
  await page.screenshot({ path: screenshotPath, fullPage: false })
  screenshot = { path: path.relative(repo, screenshotPath).replaceAll(path.sep, '/'),
    bytes: statSync(screenshotPath).size, sha256: fileHash(screenshotPath) }
} catch (exception) {
  error = { name: exception.name, message: exception.message, stack: exception.stack }
  if (page && !page.isClosed()) {
    if (!state) state = await readSceneState().catch(() => null)
    const diagnostic = path.join(out, 'failure-state.png')
    if (!existsSync(diagnostic)) await page.screenshot({ path: diagnostic }).catch(() => {})
    if (existsSync(diagnostic)) failureScreenshot = { path: path.relative(repo, diagnostic).replaceAll(path.sep, '/'),
      bytes: statSync(diagnostic).size, sha256: fileHash(diagnostic) }
  }
} finally {
  const cleanup = { pageClosed: false, contextClosed: false, browserClosed: false, previewClosed: false }
  await page?.close().then(() => cleanup.pageClosed = true).catch(() => {})
  await context?.close().then(() => cleanup.contextClosed = true).catch(() => {})
  await browser?.close().then(() => cleanup.browserClosed = true).catch(() => {})
  await preview?.close().then(() => cleanup.previewClosed = true).catch(() => {})
  const report = { task: '#2774 CITY-ART-04 north-edge base wins over overlapping research HUD',
    interaction, techFixture, failureScreenshot,
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, cocosCreatorProcessExitCode: 36,
      outputPresent: true, missingOrInvalidCount: 0, profilerDisabled: true,
      command: 'CocosCreator.exe --project <isolated-worktree>/client --build platform=web-mobile;debug=false;showFPS=false;startScene=<Boot UUID> --force' },
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    fixture: { id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      layout: input.layout, expectedFrames: frames, fixedClockEpochMs: now,
      sourceHttpStatus: input.expectedAndAssertedHttpStatus, actions: input.history.length,
      realBackendReached: false, gridSize: city.gridSize, buildings: city.buildings,
      buildOptions: city.buildOptions.map(option => option.configId), queues: city.queues,
      omittedField: 'authToken (redacted from the HTTP fixture artifact)' },
    overlay, state, requests, fallbacks, deniedWrites, blocked, failed, pageErrors, consoleErrors, screenshot,
    cleanup, error, exit: !error && Boolean(screenshot) && state?.tiles.length === city.gridSize ** 2
      && state?.buildings.length === count && state?.rows.length === count
      && state?.buildings.every(building => state.tiles.some(tile => tile.gridX === building.gridX
        && tile.gridY === building.gridY && tile.labelAnchor && tile.nameplate && tile.icon
        && tile.levelLabel && tile.nameLabel))
      && state?.referenceStage === true && state?.previews.every(node => !node.active)
      && interaction?.click?.verified === true && interaction?.click?.clicked === true
      && interaction?.after?.selectedId === interaction?.target?.id
      && interaction?.after?.selectedTitle === interaction?.target?.title
      && interaction?.after?.selectedStatus === interaction?.target?.statusText
      && deniedWrites.length === 0 && blocked.length === 0 && failed.length === 0
      && pageErrors.length === 0 && consoleErrors.length === 0 && Object.values(cleanup).every(Boolean) ? 0 : 1,
    finishedAtUtc: new Date().toISOString(),
    boundaries: { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false } }
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, 'report.actual.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ exit: report.exit, overlay, layout: input.layout, rows: state?.rows.length, requests: requests.length, fallbacks: fallbacks.length,
    deniedWrites, blocked, failed, pageErrors, consoleErrors, screenshot, cleanup, error,
    report: path.join(out, 'report.actual.json') }, null, 2))
  process.exitCode = report.exit
}
