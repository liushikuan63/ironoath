import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const { chromium } = await import(pathToFileURL(path.resolve('node_modules/playwright/index.mjs')).href)
const { startPreviewServer } = await import(pathToFileURL(path.resolve('tools/lib/preview-server.mjs')).href)

const artPath = 'client/assets/scripts/game/art/ArtFamilies.ts'
const expectedArtSha = process.env.CITY_ART_SHA
const panelPath = 'client/assets/scripts/game/city/CityPanel.ts'
const expectedPanelSha = process.env.CITY_PANEL_SHA
const repo = process.cwd()
const sourceRoot = path.resolve(process.env.CITYART02_SOURCE_ROOT)
const web = path.resolve(process.env.CITYART02_WEB_ROOT)
const out = path.resolve(process.env.CITYART02_OUT)
const fixturePath = path.resolve(process.env.CITYART02_FIXTURE_PATH)
const baseHead = '37015cd8bb06da1cdd3454f90cc987f57afff97d'
const cityViewPath = 'client/assets/scripts/scene/CityPanelView.ts'
const expectedCityViewSha256 = process.env.CITY_VIEW_SHA
const anchorsPath = 'client/assets/scripts/game/city/CitySceneAnchors.ts'
const expectedAnchorSha = process.env.CITY_ANCHOR_SHA
const guidePath = 'client/assets/scripts/scene/GuideView.ts'
const expectedGuideSha = process.env.CITY_GUIDE_SHA
const bootstrapPath = 'client/assets/scripts/scene/GameBootstrap.ts'
const expectedBootstrapSha = process.env.CITY_BOOTSTRAP_SHA
const guideLayoutPath = 'client/assets/scripts/game/ui/GuideLayout.ts'
const expectedLayoutSha = process.env.CITY_LAYOUT_SHA
const catalogPath = 'client/assets/scripts/scene/ArtCatalog.ts'
const expectedCatalogSha = process.env.CITY_CATALOG_SHA
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => hash(readFileSync(file))

const variant = process.env.CITY_GATE_FLOW
assert.ok(['built', 'first'].includes(variant), 'CITY_GATE_FLOW must be built or first')
const firstPlacement = variant === 'first'
const height = Number(process.env.CITY_H)
assert.ok(Number.isInteger(height) && height > 0, 'CITY_H')
const northPath = path.join(repo, 'tmp/city-art02-layouts-20261215-run02/north.actual.json')
const wallSha = '0cd8d93b53d7106273513ce63e7397141c64c705614282808e7819a642ed818d'
const northSha = 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2'
assert.equal(fileHash(fixturePath), wallSha, 'CITYART02_FIXTURE_PATH must point at wall-overlap-http-fixture.actual.json')
assert.equal(fileHash(northPath), northSha)
const overlap = JSON.parse(readFileSync(fixturePath, 'utf8'))
const north = JSON.parse(readFileSync(northPath, 'utf8'))
for (const receipt of [north, overlap]) {
  assert.equal(receipt.profile, 'test')
  assert.equal(receipt.backingStore, 'in-memory repositories')
  assert.equal(receipt.expectedAndAssertedHttpStatus, 200)
  assert.equal(receipt.playerInitResponse.code, 0)
  assert.equal(receipt.cityListResponse.code, 0)
}
const preWall = overlap.mainCityUpgradeSettlements[2]
const placed = overlap.settlementReadbacks[0]
const builtReceipt = north.history.find(row => row.request.configId === 'wall')
const input = firstPlacement ? overlap : north
const baseline = firstPlacement ? preWall.data : north.cityListResponse.data
const city = structuredClone(baseline)
const now = baseline.serverNow
const gridX = 0, gridY = firstPlacement ? 2 : 0
const original = (firstPlacement ? placed.data : baseline).buildings.find(row => row.configId === 'wall')
const wallId = original.id
const initialLevel = firstPlacement ? 0 : 1
const wall = { ...original, level: initialLevel }
const expectedCosts = [{ type: 'WOOD', amount: 300 }, { type: 'STONE', amount: 1200 }, { type: 'IRON', amount: 100 }]
assert.equal(overlap.buildHttpStatuses[0], 200)
assert.deepEqual([preWall.code, placed.code, preWall.data.buildings.length, preWall.data.buildings[0].level,
  preWall.data.buildOptions.length, preWall.data.buildOptions[11].configId], [0, 0, 1, 4, 14, 'wall'])
assert.deepEqual([overlap.buildRequests[0].configId, overlap.buildRequests[0].gridX, overlap.buildRequests[0].gridY], ['wall', 0, 2])
assert.equal(preWall.serverNow, overlap.buildResponses[0].serverNow)
assert.deepEqual(placed.data.buildOptions, preWall.data.buildOptions.filter(row => row.configId !== 'wall'))
assert.deepEqual([original.status, original.level, original.name, original.gridX, original.gridY], ['IDLE', 1, '城墙', gridX, gridY])
assert.deepEqual([city.gridSize, city.buildings.length, city.buildOptions.length], firstPlacement ? [6, 1, 14] : [6, 15, 0])
assert.deepEqual(city.queues, { used: 0, available: firstPlacement ? 2 : 1, max: 3 })
assert.ok(city.buildings.every(row => row.status === 'IDLE' && row.level > 0))
for (const receipt of [overlap.buildResponses[0], builtReceipt.response]) {
  assert.deepEqual([receipt.code, receipt.data.level, receipt.data.cost, receipt.data.powerDelta,
    receipt.data.finishAt - receipt.serverNow], [0, 1, expectedCosts, 7, 50000])
}
const recordedBuild = firstPlacement ? overlap.buildResponses[0] : builtReceipt.response
assert.equal(recordedBuild.data.buildingId, wallId)
assert.equal(baseline.buildings.some(row => row.id === wallId), !firstPlacement)
for (const { type, amount } of expectedCosts) assert.ok(baseline.resources[type].current >= amount, type)

const resourceConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/resource.json'), 'utf8')).rows
const buildingConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/building.json'), 'utf8')).rows
const buildingsById = new Map(buildingConfig.map(cfg => [cfg.id, cfg]))
const producers = new Map(buildingConfig.filter(cfg => cfg.outputResource).map(cfg => [cfg.outputResource, cfg]))
const wallCfg = buildingsById.get('wall')
assert.deepEqual([wallCfg.timeBaseSec, wallCfg.powerBase, wallCfg.costBaseWood, wallCfg.costBaseStone,
  wallCfg.costBaseIron, wallCfg.requireMainLevel], [50, 7, 300, 1200, 100, 4])
const cancelRule = JSON.parse(readFileSync(path.join(repo, 'contract/config/city_rule.json'), 'utf8')).rows
  .find(row => row.id === 'city_rule_cancel_refund_ratio')
assert.equal(Number(cancelRule.value), 0.60)
// CityAppService uses curve index max(1, targetLevel - 1) for these two levels.
// The built branch models a new upgrade at the north clock. Only first placement replays a recorded write.
const durationSeconds = 50
const upgradeReceipt = firstPlacement ? structuredClone(recordedBuild.data) : {
  buildingId: wallId, level: 2, cost: recordedBuild.data.cost, finishAt: now + durationSeconds * 1000,
  powerDelta: Math.round(wallCfg.powerBase * (2 ** 1.15 - 1)) }
const cancelReceipt = { buildingId: wallId,
  refund: upgradeReceipt.cost.map(({ type, amount }) => ({ type, amount: Math.round(amount * Number(cancelRule.value)) })) }
const operations = firstPlacement ? ['/city/upgrade', '/city/cancel']
  : ['/city/upgrade', '/city/pause', '/city/resume', '/city/cancel']

const actions = []
const phases = []
const refreshes = []
const requestIds = new Set()
function powerDetail() {
  const building = city.buildings.reduce((sum, row) => {
    const cfg = buildingsById.get(row.configId)
    const level = Math.min(row.level, cfg.powerLevelCap ?? row.level)
    return sum + Math.round(cfg.powerBase * level ** 1.15)
  }, 0)
  const peakPower = input.playerInitResponse.data.power.peakPower
  const peakMemoryFloor = Math.round(peakPower * 0.8)
  return { power: { displayPower: building, matchPower: peakMemoryFloor, peakPower }, currentMatchPower: 0,
    peakMemoryFloor, breakdown: { building, troops: 0, heroes: 0, tech: 0, equipment: 0 }, serverNow: now }
}

function producerFor(type) {
  return city.buildings.find(row => row.configId === producers.get(type)?.id && row.level > 0 && row.status === 'IDLE')
}

function harvestLearning() {
  // Fixture assumption: no manual collection, with pending income for completed producers only.
  const resources = resourceConfig.map(cfg => ({ type: cfg.id, name: cfg.name, description: cfg.tutorialText,
    manualRequired: cfg.manualLearningRequired, manuallyCollected: false,
    collectableBuildingId: cfg.manualLearningRequired ? producerFor(cfg.id)?.id ?? null : null }))
  return { resources, collectAllUnlocked: false, requiredMainLevel: 12,
    unlockReason: '一键收割需主城 12 级，并完成四种资源手动采集。', serverNow: now }
}

function resourceDetail() {
  const resources = resourceConfig.map(({ id: type, basePerHour }) => {
    const snapshot = city.resources[type]
    const producer = producerFor(type)
    const breakdown = []
    if (basePerHour > 0) breakdown.push({ source: '领地基础产出', amount: basePerHour, isPercent: false })
    if (producer) {
      // All completed producers in the north snapshot are Lv1.
      breakdown.push({ source: producer.name + ' Lv' + producer.level,
        amount: producers.get(type).outputBasePerHour, isPercent: false })
    }
    for (const source of ['科技、国家、国策与要塞加成', '联盟加成', '道具 buff']) {
      breakdown.push({ source, amount: 0, isPercent: true, percentFixed: 0 })
    }
    return { type, ...snapshot, full: snapshot.current >= snapshot.cap, breakdown }
  })
  return { resources, serverNow: now }
}
const initData = structuredClone(input.playerInitResponse.data)
delete initData.authToken // The test harness scrubs auth tokens from persisted evidence; the local UI fixture does not require one.
initData.serverNow = now
assert.equal(initData.cityLevel, firstPlacement ? 4 : 8)
initData.resources = structuredClone(city.resources)
initData.power = powerDetail().power
const deviceId = input.deviceId
const traceId = `city-wall-${variant}-${String(input.playerId).slice(-8)}`
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/',
  '/stage/', '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/',
  '/activity/', '/mail/', '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/', '/guide/']
const requests = [], fallbacks = [], deniedWrites = [], blocked = [], failed = [], pageErrors = [], consoleErrors = []
let browser, context, preview, page, origin, state = null, screenshot = null, error = null, sourceAudit = null
const envelope = (data, extra = {}) => ({ code: 0, msg: '成功', data, traceId, serverNow: now, detail: null,
  success: (extra.code ?? 0) === 0, ...extra })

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
    const tiles = view?.gridTiles?.map(tile => ({ gridX: tile.plate.gridX, gridY: tile.plate.gridY,
      labelAnchor: tile.labelAnchor.active, nameplate: tile.nameplate.active, icon: tile.icon.active,
      levelLabel: tile.levelLabel.node.active, nameLabel: tile.nameLabel.node.active })) ?? []
    const previews = [...(view?.previewNodes?.entries?.() ?? [])]
      .map(([configId, node]) => ({ configId, active: node.active }))
    return { zoom: view?.zoom ?? null, selectedId: view?.selectedId ?? null,
      gridSize: view?.resp?.gridSize ?? null, buildings: view?.resp?.buildings ?? [],
      rows: view?.panel?.rows ?? [], tiles, previews, referenceStage: view?.referenceStage ?? null,
      buildMode: view?.buildMode ?? null,
      contentWidth: view?.contentWidth ?? null, contentHeight: view?.contentHeight ?? null }
  })
}


// Each write is allowed only in its expected phase. Both branches use one fixed server time.
function mutateWall(endpoint) {
  if (endpoint === '/city/upgrade') {
    if (firstPlacement) {
      city.buildings.push(wall)
      city.buildOptions = city.buildOptions.filter(row => row.configId !== 'wall')
    }
    const current = city.buildings.find(row => row.id === wallId)
    Object.assign(current, { status: 'UPGRADING', startedAt: now, finishAt: upgradeReceipt.finishAt,
      totalSeconds: durationSeconds, remainingSeconds: durationSeconds, progress: 0 })
    for (const { type, amount } of upgradeReceipt.cost) city.resources[type].current -= amount
    city.queues.used = 1
    return upgradeReceipt
  }
  if (endpoint === '/city/cancel') {
    city.buildings = structuredClone(baseline.buildings)
    city.buildOptions = structuredClone(baseline.buildOptions)
    city.queues.used = 0
    for (const { type, amount } of cancelReceipt.refund) city.resources[type].current += amount
    return cancelReceipt
  }
  const current = city.buildings.find(row => row.id === wallId)
  current.status = endpoint === '/city/pause' ? 'PAUSED' : 'UPGRADING'
  current.remainingSeconds = current.status === 'PAUSED' ? 0 : durationSeconds
  const data = { buildingId: wallId, status: current.status, remainingSeconds: current.remainingSeconds }
  if (endpoint === '/city/resume') data.finishAt = current.finishAt
  return data
}

// Keep every trial in a new directory. Never overwrite an earlier failed run in finally.
if (existsSync(out)) assert.equal(readdirSync(out).length, 0, 'CITYART02_OUT must be empty')
mkdirSync(out, { recursive: true })
try {
  assert.equal(existsSync(path.join(web, 'index.html')) && existsSync(path.join(web, 'application.js')), true,
    'isolated Cocos build is incomplete')
  const isolatedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const isolatedStatus = execFileSync('git', ['status', '--porcelain'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const cityViewSha = fileHash(path.join(repo, cityViewPath))
  const isolatedCityViewSha = fileHash(path.join(sourceRoot, cityViewPath))
  assert.equal(isolatedHead, baseHead)
  const trackedInputs = isolatedStatus.split(/\r?\n/).filter(Boolean)
  assert.ok(trackedInputs.every(line => [anchorsPath, cityViewPath, guidePath, bootstrapPath, guideLayoutPath, catalogPath, panelPath, artPath].includes(line.trim().replace(/^M +/, ''))), isolatedStatus)
  assert.equal(fileHash(path.join(repo, anchorsPath)), expectedAnchorSha)
  assert.equal(fileHash(path.join(sourceRoot, anchorsPath)), expectedAnchorSha)
  assert.equal(fileHash(path.join(repo, guidePath)), expectedGuideSha)
  assert.equal(fileHash(path.join(sourceRoot, guidePath)), expectedGuideSha)
  assert.equal(fileHash(path.join(repo, bootstrapPath)), expectedBootstrapSha)
  assert.equal(fileHash(path.join(sourceRoot, bootstrapPath)), expectedBootstrapSha)
  assert.equal(fileHash(path.join(repo, guideLayoutPath)), expectedLayoutSha)
  assert.equal(fileHash(path.join(sourceRoot, guideLayoutPath)), expectedLayoutSha)
  assert.equal(fileHash(path.join(repo, catalogPath)), expectedCatalogSha)
  assert.equal(fileHash(path.join(sourceRoot, catalogPath)), expectedCatalogSha)
  assert.equal(fileHash(path.join(repo, panelPath)), expectedPanelSha)
  assert.equal(fileHash(path.join(sourceRoot, panelPath)), expectedPanelSha)
  assert.equal(fileHash(path.join(repo, artPath)), expectedArtSha)
  assert.equal(fileHash(path.join(sourceRoot, artPath)), expectedArtSha)
  assert.equal(cityViewSha, expectedCityViewSha256)
  assert.equal(isolatedCityViewSha, expectedCityViewSha256)
  sourceAudit = { currentSourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
    artSha256: expectedArtSha, panelSha256: expectedPanelSha, catalogSha256: expectedCatalogSha, guideLayoutSha256: expectedLayoutSha, bootstrapSha256: expectedBootstrapSha, guideSha256: expectedGuideSha, anchorsSha256: expectedAnchorSha, isolatedBuildHead: isolatedHead, isolatedWorktreeStatus: isolatedStatus,
    primaryCityPanelViewSha256: cityViewSha, isolatedCityPanelViewSha256: isolatedCityViewSha,
    fixturePath: path.relative(repo, fixturePath).replaceAll(path.sep, '/'), fixtureSha256: fileHash(fixturePath),
    buildIndexSha256: fileHash(path.join(web, 'index.html')),
    buildApplicationSha256: fileHash(path.join(web, 'application.js')),
    runnerSha256: fileHash(new URL(import.meta.url)),
    bundle: JSON.parse(readFileSync(path.join(out, '../bundle.json'), 'utf8')) }
  sourceAudit.northPath = path.relative(repo, northPath).replaceAll(path.sep, '/')
  sourceAudit.northSha256 = fileHash(northPath)
  const expectedBundle = ['index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
    'assets/resources/config.json', 'assets/internal/config.json']
  assert.deepEqual(sourceAudit.bundle.map(item => item.Path).sort(), expectedBundle.sort())
  for (const item of sourceAudit.bundle) assert.equal(fileHash(path.join(web, item.Path)), item.Hash.toLowerCase(), item.Path)

  const port = await freeLoopbackPort()
  origin = `http://127.0.0.1:${port}`
  preview = await startPreviewServer({ root: web, backend: origin, port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport: { width: 960, height: Number(process.env.CITY_H) }, deviceScaleFactor: 1, serviceWorkers: 'block' })
  await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), deviceId)
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== origin) {
      blocked.push({ method: request.method(), origin: url.origin, path: url.pathname })
      return route.abort()
    }
    if (!apiPrefixes.some(prefix => url.pathname === prefix.slice(0, -1) || url.pathname.startsWith(prefix))) {
      if (['GET', 'HEAD'].includes(request.method())) return route.continue()
      deniedWrites.push({ method: request.method(), path: url.pathname })
      return route.abort()
    }
    let body = null
    try { body = request.postDataJSON() } catch {}
    requests.push({ method: request.method(), path: url.pathname })
    const validId = typeof body?.requestId === 'string' && body.requestId.trim().length > 0
      && body.requestId.length >= 8 && body.requestId.length <= 64 && !requestIds.has(body.requestId)
    if (request.method() === 'POST' && url.pathname === operations[actions.length] && validId) {
      const expected = url.pathname === '/city/upgrade' ? {
        configId: 'wall', gridX: firstPlacement ? gridX : null, gridY: firstPlacement ? gridY : null,
      } : { buildingId: wallId }
      const validBody = Object.keys(body).length === Object.keys(expected).length + 1
        && Object.entries(expected).every(([key, value]) => body[key] === value)
      if (validBody) {
        requestIds.add(body.requestId)
        actions.push({ path: url.pathname, ...expected, requestIdPresent: true })
        return route.fulfill({ status: 200, json: envelope(mutateWall(url.pathname)) })
      }
    }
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
      case '/player/init': data = initData; break
      case '/time/sync': data = { serverNow: now }; break
      case '/player/power': data = powerDetail(); break
      case '/resource/detail': data = resourceDetail(); break
      case '/city/list': data = structuredClone(city); break
      case '/city/harvest-learning': data = harvestLearning(); break
      case '/world/marches': data = { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
        peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow: now }; break
      case '/battle/reports': case '/world/reports': data = { reports: [], serverNow: now }; break
      case '/guide/script': data = { steps: [], version: traceId, nextStepIndex: null, applies: false, serverNow: now }; break
      case '/gift/popup': data = { popup: false, giftId: null, offerId: null, productId: null, expiresAt: null }; break
      case '/ops/track/batch': data = { accepted: Array.isArray(body?.events) ? body.events.length : 0,
        droppedBatches: body?.droppedBatches ?? 0 }; break
      case '/social/summary': data = { squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0,
        helpRemainingToday: 10, events: [], serverNow: now }; break
      case '/social/reddot': data = { nodes: [], leafCount: 0, serverNow: now }; break
      case '/social/helpRequests': data = { requests: [], pendingHelps: 0, helpRemainingToday: 10, serverNow: now }; break
      default:
        fallbacks.push({ method: request.method(), path: url.pathname })
        data = { items: [], list: [], rows: [], resources: [], reports: [], marches: [], heroes: [], equipment: [], serverNow: now }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(data)) })
  })
  await context.routeWebSocket(() => true, socket => {
    const url = new URL(socket.url())
    if (url.protocol !== 'ws:' || url.host !== new URL(origin).host || url.pathname !== '/ws') {
      blocked.push({ method: 'WS', origin: url.origin, path: url.pathname })
      return socket.close()
    }
    socket.onMessage(raw => {
      let message = {}
      try { message = JSON.parse(String(raw)) } catch {}
      if (message.type === 'bind') socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow: now }))
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', serverNow: now }))
    })
  })
  page = await context.newPage()
  page.on('pageerror', exception => pageErrors.push(exception.message))
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('requestfailed', request => {
    if (new URL(request.url()).pathname !== '/favicon.ico') failed.push({ url: request.url(), error: request.failure()?.errorText })
  })
  const boundary = initData.offlineReport
  const expectedPopup = boundary?.previousLoginAt != null &&
    Math.floor((now - boundary.previousLoginAt) / 60000) >= boundary.minIdleMinutes
  assert.equal(expectedPopup, false)
  async function openCity() {
    const guide = page.waitForResponse(response => new URL(response.url()).pathname === '/guide/script', { timeout: 30000 })
    const initResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/player/init'
      && response.request().method() === 'POST', { timeout: 30000 })
    const cityResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/city/list', { timeout: 30000 })
    await page.goto(`${origin}/?panel=city`, { waitUntil: 'domcontentloaded', timeout: 30000 })
    assert.equal((await initResponse).status(), 200)
    assert.equal((await cityResponse).status(), 200)
    await page.waitForFunction(() => {
      const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
      const view = find(window.cc?.director?.getScene())?.getComponent('CityPanelView')
      return view?.resp?.buildings?.length > 0 && view.gridTiles?.length === view.resp.gridSize ** 2
    }, null, { timeout: 30000 })
    assert.equal((await guide).status(), 200)
    await page.waitForFunction(() => {
      const find = node => node?.name === 'city' ? node : node?.children?.map(find).find(Boolean)
      const view = find(window.cc.director.getScene()).getComponent('CityPanelView')
      const ordinary = view.resp.buildings.filter(row => row.configId !== 'wall')
      const tiles = view.gridTiles.filter(tile => tile.icon.activeInHierarchy)
      const loaded = node => Boolean(node.getComponent('cc.Sprite')?.spriteFrame?.texture)
      return tiles.length === ordinary.length && tiles.every(tile => loaded(tile.icon) || tile.icon.children.some(loaded))
    }, null, { timeout: 9000 })
    await settleTwoFrames()
  }

  function click(point) {
    assert.ok(point && point[0] > 0 && point[0] < 960 && point[1] > 0 && point[1] < height,
      'unavailable click target: ' + JSON.stringify(point))
    return page.mouse.click(...point)
  }

  async function phase(name) {
    await settleTwoFrames()
    const snap = await page.evaluate(({ x, y }) => {
      const find = (node, name) => node?.name === name ? node : node?.children?.map(n => find(n, name)).find(Boolean)
      const scene = window.cc.director.getScene()
      const view = find(scene, 'city').getComponent('CityPanelView')
      const located = row => row.gridX === x && row.gridY === y
      const tiles = view.gridTiles.filter(tile => located(tile.plate))
      const t = tiles[0]
      const layout = view.sceneLayout
      const origin = layout.plates.find(located)
      const scenePoint = p => [500 + p.x / layout.scale, 312.5 - p.y / layout.scale]
      const size = window.cc.view.getVisibleSize()
      const rect = window.cc.game.canvas.getBoundingClientRect()
      const center = node => node?.activeInHierarchy ? [rect.left + node.worldPosition.x * rect.width / size.width,
        rect.bottom - node.worldPosition.y * rect.height / size.height] : null
      const button = key => {
        const node = find(view.selectionBar, 'Detail' + key + 'Button')
        const label = node?.getChildByName('Caption')?.getComponent('cc.Label')
        return label?.node.activeInHierarchy ? { text: label.string, at: center(node) } : null
      }
      const overlay = view.buildPicker
      const viewport = overlay.node.getChildByName('DialogContent')
      const bounds = node => {
        if (!node?.activeInHierarchy) return null
        const box = node.getComponent('cc.UITransform')
        const corners = [[0,0],[1,1]].map(([x,y]) => {
          const point = box.convertToWorldSpaceAR(new window.cc.Vec3((x - box.anchorX)*box.width, (y - box.anchorY)*box.height, 0))
          return [rect.left + point.x * rect.width / size.width, rect.bottom - point.y * rect.height / size.height]
        })
        return {left:corners[0][0],top:corners[1][1],right:corners[1][0],bottom:corners[0][1]}
      }
      const picker = {
        viewport: bounds(viewport),
        open: overlay.node.activeInHierarchy,
        scrim: overlay.node.getChildByName('ChoiceScrim')?.activeInHierarchy,
        ids: overlay.options.map(option => option.id),
        pageLabel: overlay.pageLabel.node.activeInHierarchy ? overlay.pageLabel.string : null,
        next: center(overlay.node.getChildByName('ChoiceNext')),
        cancel: center(overlay.node.getChildByName('ChoiceCancel')),
        rows: overlay.optionNodes.map((node, i) => ({ at: center(node), box: bounds(node),
          title: overlay.optionTitleLabels[i].node.activeInHierarchy ? overlay.optionTitleLabels[i].string : null,
          detail: overlay.optionDetailLabels[i].node.activeInHierarchy ? overlay.optionDetailLabels[i].string : null })),
      }
      const activeTowers = tile => tile.node.children
        .filter(node => node.activeInHierarchy && ['GateTowerWest', 'GateTowerEast'].includes(node.name))
        .map(node => node.name).sort()
      return {
        occupied: view.resp.buildings.length, gridSize: view.resp.gridSize, gridCount: view.gridTiles.length,
        gridName: t.node.name, tileCount: tiles.length, referenceStage: view.referenceStage,
        sourcePlate: scenePoint(origin), plate: scenePoint(t.plate), node: scenePoint(t.node.position),
        at: center(t.node), labelAt: center(t.nameplate), zoom: view.zoom, adjusted: view.viewAdjusted,
        wallRow: view.resp.buildings.find(located) ?? null,
        wallRows: view.resp.buildings.filter(row => row.configId === 'wall').length,
        options: view.resp.buildOptions.map(row => row.configId), queues: view.resp.queues,
        resources: Object.fromEntries(Object.entries(view.resp.resources).map(([type, data]) => [type, data.current])),
        icon: t.icon.active, nameplate: t.nameplate.active, label: [t.nameLabel.string, t.levelLabel.string],
        labelVisible: t.nameplate.activeInHierarchy && t.nameLabel.node.activeInHierarchy && t.levelLabel.node.activeInHierarchy,
        wallLabels: view.gridTiles.filter(tile => tile.nameplate.active && tile.nameLabel.string === '城墙').length,
        towers: activeTowers(t), totalTowers: view.gridTiles.flatMap(activeTowers).length,
        selected: view.selectedId, title: view.selectedTitle.node.activeInHierarchy ? view.selectedTitle.string : null,
        description: view.selectedStatus.node.activeInHierarchy ? view.selectedStatus.string : null,
        message: view.messageLabel?.node.activeInHierarchy ? view.messageLabel.string : null,
        mode: view.buildMode, bar: view.selectionBar.activeInHierarchy, picker,
        upgrade: button('Upgrade'), pause: button('Pause'), resume: button('Resume'), cancel: button('Cancel'), build: button('Build'),
        offline: Boolean(find(scene, 'OfflineReport')?.activeInHierarchy),
      }
    }, { x: gridX, y: gridY })
    const png = path.join(out, name + '.png')
    await page.screenshot({ path: png })
    phases.push({ phase: name, ...snap, sha256: fileHash(png), actions: actions.length })
    writeFileSync(path.join(out, 'gateflow.json'), JSON.stringify({ variant, original, phases, actions, refreshes }, null, 2) + '\n')
    assert.deepEqual([snap.offline, snap.referenceStage, snap.gridSize, snap.gridCount, snap.tileCount, snap.gridName],
      [false, true, 6, 36, 1, 'Grid-' + (gridY * 6 + gridX)], name)
    assert.deepEqual(snap.wallRow, city.buildings.find(row => row.id === wallId) ?? null, name)
    assert.equal(snap.occupied, city.buildings.length, name)
    assert.deepEqual(snap.options, city.buildOptions.map(row => row.configId), name)
    assert.deepEqual(snap.resources, Object.fromEntries(Object.entries(city.resources).map(([key, row]) => [key, row.current])), name)
    assert.deepEqual(snap.queues, city.queues, name)
    const exists = snap.wallRow !== null
    assert.equal(snap.icon, false, name + ' legacy wall sprite should be inactive')
    assert.ok(snap.at, name + ' grid must be active')
    assert.deepEqual([snap.wallRows, snap.wallLabels, snap.nameplate, snap.totalTowers],
      exists ? [1, 1, true, 2] : [0, 0, false, 0], name)
    assert.deepEqual(snap.towers, exists ? ['GateTowerEast', 'GateTowerWest'] : [], name)
    if (exists) {
      assert.equal(snap.label[0], '城墙', name)
      assert.ok(!snap.options.includes('wall'), name)
    } else {
      assert.deepEqual(snap.label, ['', ''], name)
      assert.equal(snap.labelVisible, false, name)
    }
    const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.01
    const gate = [321, 495.5]
    assert.ok(!near(snap.sourcePlate, gate), 'lost original layout plate')
    assert.ok(near(snap.sourcePlate, phases[0].sourcePlate), 'layout plate moved in ' + name)
    const target = exists ? gate : snap.sourcePlate
    assert.ok(near(snap.plate, target) && near(snap.node, target), name + ' unexpected wall projection ' + JSON.stringify(snap.plate))
    return snap
  }

  function checkDetail(snap, status) {
    assert.deepEqual([snap.wallRow.id, snap.wallRow.level, snap.wallRow.status, snap.selected, snap.mode, snap.bar, snap.picker.open],
      [wallId, initialLevel, status, wallId, false, true, false])
    assert.equal(snap.title, '城墙 Lv' + initialLevel)
    assert.ok(snap.description?.startsWith({ IDLE: '空闲', UPGRADING: '升级中', PAUSED: '已暂停' }[status]), snap.description)
    assert.deepEqual([snap.upgrade?.text, snap.pause?.text, snap.resume?.text, snap.cancel?.text],
      { IDLE: ['升级', undefined, undefined, undefined], UPGRADING: [undefined, '暂停', undefined, '取消'],
        PAUSED: [undefined, undefined, '恢复', '取消'] }[status])
  }

  async function chooseOriginalSite(snap, prefix) {
    assert.equal(snap.build?.text, '建造')
    const before = actions.length
    await click(snap.build.at)
    const choosing = await phase(prefix + '-choosing')
    assert.deepEqual([choosing.mode, choosing.bar, choosing.picker.open, choosing.build?.text], [true, true, false, '取消建造'])
    await click(choosing.at)
    let picker
    for (let index = 0; index < 3; index++) {
      if (index > 0) await click(picker.next)
      const current = await phase(prefix + '-picker-' + (index + 1))
      picker = current.picker
      assert.deepEqual([current.mode, current.bar, current.selected, picker.open, picker.scrim], [true, false, null, true, true])
      assert.deepEqual(picker.ids, baseline.buildOptions.map(row => row.configId))
      assert.equal(picker.pageLabel, '第 ' + (index + 1) + '/4 页')
      assert.deepEqual(picker.rows.map(row => row.title), baseline.buildOptions.slice(4 * index, 4 * index + 4).map(row => row.name))
      assert.ok(picker.rows.every(row => row.at && row.detail))
    }
    const visible = p => p.rows[3].box.top >= p.viewport.top - 0.05 && p.rows[3].box.bottom <= p.viewport.bottom + 0.05
    for (let n = 1; !visible(picker) && n <= 3; n++) {
      const {left,top,right,bottom} = picker.viewport
      const x = (left+right)/2
      assert.ok(top >= 0 && bottom < picker.next[1] && bottom-top > 40)
      await page.mouse.move(x,bottom-12)
      await page.mouse.down()
      await page.mouse.move(x,top+10,{steps:16})
      await page.mouse.up()
      await page.waitForTimeout(480)
      const dragged = await phase(prefix+'-scrolled-'+n)
      assert.ok(dragged.mode && dragged.picker.open && dragged.picker.scrim && !dragged.bar)
      assert.equal(dragged.picker.pageLabel,picker.pageLabel)
      assert.ok(dragged.picker.rows[3].at[1] < picker.rows[3].at[1]-1,'drag did not move fourth row')
      picker = dragged.picker
    }
    assert.ok(visible(picker),'fourth row outside scroll mask')
    assert.equal(picker.rows[3].title, '城墙')
    assert.match(picker.rows[3].detail, /需要主城 4 级/)
    assert.equal(actions.length, before, 'opening picker caused a write')
    return picker
  }


  async function writeAndCheck(point, endpoint) {
    assert.equal(endpoint, operations[actions.length])
    const cancelled = endpoint === '/city/cancel'
    const paths = [endpoint, '/city/list', '/city/harvest-learning']
    if (endpoint === '/city/upgrade') paths.push('/player/power')
    if (cancelled) paths.push('/resource/detail')
    paths.push('/social/reddot')
    const start = requests.length
    const sequence = paths.map((path, i) => ({ method: i === 0 ? 'POST' : 'GET', path }))
    const pending = sequence.map(({ method, path }) => page.waitForResponse(response =>
      response.request().method() === method && new URL(response.url()).pathname === path, { timeout: 9000 }))
    const responses = await Promise.all([...pending, click(point)])
    const watched = ['/city/list', '/city/harvest-learning', '/resource/detail', '/player/power', '/social/reddot']
    const received = requests.slice(start).filter(request => watched.includes(request.path) || request.path.startsWith('/city/'))
    assert.deepEqual(received, sequence)
    const data = await Promise.all(responses.slice(0, paths.length).map(async (response, index) => {
      assert.equal(response.status(), 200, paths[index])
      const payload = await response.json()
      assert.equal(payload.code, 0, paths[index])
      assert.equal(payload.success, true, paths[index])
      assert.equal(payload.serverNow, now, paths[index])
      assert.ok(payload.data, paths[index])
      return payload.data
    }))
    const [receipt, list, harvest] = data
    const detail = data.length === 5 ? data[3] : null
    const reddot = data.at(-1)
    refreshes.push({ endpoint, received, receipt, queues: list.queues, resources: list.resources,
      wall: list.buildings.find(row => row.id === wallId) ?? null, harvest, detail, reddot })
    assert.deepEqual(reddot, { nodes: [], leafCount: 0, serverNow: now })
    assert.equal(list.serverNow, now)
    assert.deepEqual(list.queues, { used: cancelled ? 0 : 1, available: firstPlacement ? 2 : 1, max: 3 })
    assert.deepEqual(list.buildings.filter(row => row.id !== wallId), baseline.buildings.filter(row => row.id !== wallId))
    assert.deepEqual(list.buildOptions, cancelled ? baseline.buildOptions : baseline.buildOptions.filter(row => row.configId !== 'wall'))
    const expectedResources = structuredClone(baseline.resources)
    for (const { type, amount } of expectedCosts) expectedResources[type].current -= cancelled ? amount * 0.4 : amount
    assert.deepEqual(list.resources, expectedResources)
    assert.equal(harvest.resources.length, 6)
    assert.deepEqual([harvest.requiredMainLevel, harvest.collectAllUnlocked], [12, false])
    const expectedStatus = endpoint === '/city/pause' ? 'PAUSED' : 'UPGRADING'
    const remainingSeconds = endpoint === '/city/pause' ? 0 : 50
    if (cancelled) {
      assert.deepEqual(receipt, { buildingId: wallId, refund: [
        { type: 'WOOD', amount: 180 }, { type: 'STONE', amount: 720 }, { type: 'IRON', amount: 60 }] })
      assert.deepEqual(list.buildings, baseline.buildings)
      assert.equal(detail.serverNow, now)
      assert.deepEqual(detail.resources.map(row => row.type).sort(), Object.keys(list.resources).sort())
      for (const { type, breakdown, full, ...snapshot } of detail.resources) {
        assert.deepEqual(snapshot, list.resources[type])
        assert.equal(full, snapshot.current >= snapshot.cap)
        assert.equal(breakdown.reduce((total, row) => total + row.amount, 0), snapshot.perHour, type)
      }
    } else {
      assert.deepEqual(list.buildings.filter(row => row.id === wallId), [{ ...original, level: initialLevel, status: expectedStatus,
        startedAt: now, finishAt: now + 50000, totalSeconds: 50, remainingSeconds, progress: 0 }])
      if (endpoint === '/city/upgrade') {
        assert.deepEqual(receipt, { buildingId: wallId, level: initialLevel + 1, finishAt: now + 50000, cost: expectedCosts,
          powerDelta: firstPlacement ? 7 : 9 })
        const building = firstPlacement ? 98 : 298
        const matchPower = firstPlacement ? 80 : 72
        assert.deepEqual(detail, { power: { displayPower: building, matchPower, peakPower: firstPlacement ? 100 : 90 },
          currentMatchPower: 0, peakMemoryFloor: matchPower, serverNow: now,
          breakdown: { building, troops: 0, heroes: 0, tech: 0, equipment: 0 } })
      } else {
        const expected = { buildingId: wallId, status: expectedStatus, remainingSeconds }
        if (endpoint === '/city/resume') expected.finishAt = now + 50000
        assert.deepEqual(receipt, expected)
      }
    }
    await page.waitForFunction(({ id, status }) => {
      const find = node => node?.name === 'city' ? node : node?.children?.map(find).find(Boolean)
      const view = find(window.cc.director.getScene()).getComponent('CityPanelView')
      const row = view.resp.buildings.find(b => b.id === id)
      return (row?.status ?? null) === status
    }, { id: wallId, status: cancelled ? (firstPlacement ? null : 'IDLE') : expectedStatus }, { timeout: 7000 })
  }

  await openCity()
  const initial = await phase('initial')
  assert.deepEqual([initial.selected, initial.mode, initial.picker.open, actions.length], [null, false, false, 0])
  let active
  if (firstPlacement) {
    const picker = await chooseOriginalSite(initial, 'place')
    await writeAndCheck(picker.rows[3].at, '/city/upgrade')
    const placed = await phase('placed')
    assert.deepEqual([placed.mode, placed.picker.open, placed.wallRow.gridX, placed.wallRow.gridY], [false, false, 0, 2])
    assert.equal(placed.selected, null)
    await click(placed.at)
    active = await phase('selected')
  } else {
    await click(initial.at)
    const selected = await phase('selected')
    checkDetail(selected, 'IDLE')
    assert.equal(actions.length, 0)
    await writeAndCheck(selected.upgrade.at, '/city/upgrade')
    active = await phase('upgrading')
    checkDetail(active, 'UPGRADING')
    await writeAndCheck(active.pause.at, '/city/pause')
    const paused = await phase('paused')
    checkDetail(paused, 'PAUSED')
    await writeAndCheck(paused.resume.at, '/city/resume')
    active = await phase('resumed')
  }
  checkDetail(active, 'UPGRADING')
  await writeAndCheck(active.cancel.at, '/city/cancel')
  const cancelled = await phase('cancelled')
  assert.equal(cancelled.message, '已取消建造 · 退回 木材 +180 · 石料 +720 · 铁矿 +60')
  if (firstPlacement) {
    assert.deepEqual([cancelled.wallRow, cancelled.selected, cancelled.queues.used, cancelled.options.length], [null, null, 0, 14])
    const reopened = await chooseOriginalSite(cancelled, 'reopen')
    await click(reopened.cancel)
    const restored = await phase('restored')
    assert.deepEqual([restored.selected, restored.mode, restored.bar, restored.build?.text, restored.picker.open,
      restored.picker.scrim, restored.picker.ids, restored.wallRow], [null, false, true, '建造', false, false, [], null])
    assert.ok(restored.picker.rows.every(row => !row.at && !row.title && !row.detail))
    assert.deepEqual(restored.plate, initial.plate)
  } else {
    checkDetail(cancelled, 'IDLE')
    assert.deepEqual(cancelled.wallRow, original)
  }
  assert.deepEqual(requests.filter(req => req.method !== 'GET' && req.path.startsWith('/city/')),
    operations.map(path => ({ path, method: 'POST' })))
  assert.deepEqual(actions.map(action => action.path), operations)
  assert.deepEqual(refreshes.map(step => step.endpoint), operations)
  assert.equal(requestIds.size, operations.length)
  assert.deepEqual(deniedWrites, [])
  assert.ok(fallbacks.every(row => row.method === 'GET' && ['/army/list', '/hero/list', '/bag/list',
    '/stage/list', '/stamina', '/quest/list'].includes(row.path)), JSON.stringify(fallbacks))
  state = await readSceneState()
  assert.deepEqual(state.buildings, baseline.buildings)
  assert.equal(state.rows.length, baseline.buildings.length)
  assert.ok(state.buildings.every(building => state.tiles.some(tile => tile.gridX === building.gridX
    && tile.gridY === building.gridY && tile.nameplate && tile.levelLabel && tile.nameLabel
    && (building.configId === 'wall' ? !tile.icon : tile.icon))))
  const last = phases.at(-1)
  screenshot = { file: last.phase + '.png', sha256: last.sha256 }

} catch (exception) {
  error = { name: exception.name, message: exception.message, stack: exception.stack }
  if (page && !page.isClosed()) {
    const diagnostic = path.join(out, 'failure-state.png')
    if (!existsSync(diagnostic)) await page.screenshot({ path: diagnostic }).catch(() => {})
  }
} finally {
  const cleanup = { pageClosed: false, contextClosed: false, browserClosed: false, previewClosed: false }
  await page?.close().then(() => cleanup.pageClosed = true).catch(() => {})
  await context?.close().then(() => cleanup.contextClosed = true).catch(() => {})
  await browser?.close().then(() => cleanup.browserClosed = true).catch(() => {})
  await preview?.close().then(() => cleanup.previewClosed = true).catch(() => {})
  const report = { task: 'CITY-ART-04 wall gate interaction #2806',
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead,
      wrapperExitCode: Number(process.env.CITY_WRAPPER_EXIT), cocosRawExitCode: Number(process.env.CITY_COCOS_EXIT) },
    viewport: { width: 960, height, deviceScaleFactor: 1 },
    fixture: { variant, id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      initialCity: firstPlacement ? 'wall-overlap.mainCityUpgradeSettlements[2]' : 'north.cityListResponse',
      initialCityClock: now, gridX, gridY, buildingId: wallId, sourceHttpStatus: input.expectedAndAssertedHttpStatus,
      sourceWallBuild: { httpStatus: firstPlacement ? overlap.buildHttpStatuses[0] : north.expectedAndAssertedHttpStatus,
        serverNow: recordedBuild.serverNow, data: recordedBuild.data },
      recordedWriteDataReplayed: firstPlacement ? ['wall-overlap.buildResponses[0].data'] : [],
      simulated: {
        playerInit: 'Replay profile at the chosen city snapshot time with matching resources and calculated completed-level power',
        cityWrites: firstPlacement ? ['/city/cancel'] : operations,
        refreshes: ['city/list', 'city/harvest-learning', 'player/power', 'resource/detail', 'social/reddot'],
        clock: 'Fixed, no elapsed construction, pause duration, or passive accrual between writes',
        pause: 'PAUSED has remainingSeconds = 0, restoring within the same tick resumes at 50 s',
        production: firstPlacement ? 'No producers' : 'Pending output on all four completed producers, no manual collections',
        additional: 'Local envelopes and ancillary panels including guide, WebSocket, power and red dots',
      },
      actions, refreshes, distinctRequestIds: requestIds.size,
      realBackendReached: false, gridSize: city.gridSize, buildings: city.buildings,
      buildOptions: city.buildOptions.map(option => option.configId), queues: city.queues,
      omittedField: 'authToken (redacted from the HTTP fixture artifact)' },
    phases: phases.map(({ phase, sha256, actions }) => ({ phase, sha256, actions })),
    state, requests, fallbacks, deniedWrites, blocked, failed, pageErrors, consoleErrors, screenshot,
    cleanup, error, exit: !error && Boolean(screenshot) && state?.tiles.length === city.gridSize ** 2
      && state?.buildings.length === city.buildings.length && state?.rows.length === city.buildings.length
      && state?.referenceStage === true && state?.previews.every(node => !node.active)
      && deniedWrites.length === 0 && blocked.length === 0 && failed.length === 0
      && pageErrors.length === 0 && consoleErrors.length === 0 && Object.values(cleanup).every(Boolean) ? 0 : 1,
    finishedAtUtc: new Date().toISOString(),
    boundaries: { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false } }
  writeFileSync(path.join(out, 'report.actual.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify({ exit: report.exit, variant, actions: actions.length, phases: phases.length,
    requests: requests.length, fallbacks: fallbacks.length, deniedWrites, blocked, failed, pageErrors, consoleErrors,
    screenshot, cleanup, error, report: path.join(out, 'report.actual.json') }, null, 2))
  process.exitCode = report.exit
}
