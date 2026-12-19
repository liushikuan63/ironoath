import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from '../../tools/lib/preview-server.mjs'

const repo = process.cwd()
const sourceRoot = path.resolve(process.env.CITYART02_SOURCE_ROOT)
const web = path.resolve(process.env.CITYART02_WEB_ROOT)
const out = path.resolve(process.env.CITYART02_OUT)
const fixturePath = path.resolve(process.env.CITYART02_FIXTURE_PATH)
const baseHead = '41507d1765248621490b82ccafb9ed99d1994541'
const cityViewPath = 'client/assets/scripts/scene/CityPanelView.ts'
const expectedCityViewSha256 = '984919fe15684903f7bc2876b8a658fa1e401b6871fc62539318b0d850ef2df6'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => hash(readFileSync(file))
const input = JSON.parse(readFileSync(fixturePath, 'utf8'))
const now = input.fixedClockEpochMs ?? input.initialFixedClockEpochMs
const city = input.cityListResponse.data
const initData = structuredClone(input.playerInitResponse.data)
delete initData.authToken // The test harness scrubs auth tokens from persisted evidence; the local UI fixture does not require one.
const deviceId = input.deviceId
const traceId = `city-art02-midgame-${String(input.playerId).slice(-8)}`
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/',
  '/stage/', '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/',
  '/activity/', '/mail/', '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/']
const requests = [], fallbacks = [], deniedWrites = [], blocked = [], failed = [], pageErrors = [], consoleErrors = []
let browser, context, preview, page, origin, state = null, screenshot = null, error = null, sourceAudit = null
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

try {
  assert(input.profile === 'test' && input.backingStore === 'in-memory repositories')
  assert.ok(city.buildings.length >= 8)
  assert.ok(Array.isArray(city.buildOptions))
  const expectedBuildings = city.buildings.map(({ id, configId, level, gridX, gridY, status, name }) => ({ id, configId, level, gridX, gridY, status, name })).sort((a, b) => a.configId.localeCompare(b.configId))
  assert.equal(existsSync(path.join(web, 'index.html')) && existsSync(path.join(web, 'application.js')), true,
    'isolated Cocos build is incomplete')
  assert.equal(existsSync(path.join(out, 'report.actual.json')), false, 'refusing to overwrite this runtime report')
  mkdirSync(out, { recursive: true })

  const isolatedHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const isolatedStatus = execFileSync('git', ['status', '--porcelain'], { cwd: sourceRoot, encoding: 'utf8' }).trim()
  const cityViewSha = fileHash(path.join(repo, cityViewPath))
  const isolatedCityViewSha = fileHash(path.join(sourceRoot, cityViewPath))
  assert.equal(isolatedHead, baseHead)
  assert.equal(isolatedStatus, '')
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
  context = await browser.newContext({ viewport: { width: 960, height: 360 }, deviceScaleFactor: 1 })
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
  await context.routeWebSocket(url => url.protocol === 'ws:' && url.host === new URL(origin).host && url.pathname === '/ws', socket => {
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
  const initResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/player/init'
    && response.request().method() === 'POST', { timeout: 30000 })
  const cityResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/city/list', { timeout: 30000 })
  await page.goto(`${origin}/?panel=city`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  assert.equal((await initResponse).status(), 200)
  assert.equal((await cityResponse).status(), 200)
  await page.waitForFunction(() => {
    const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    const view = find(window.cc?.director?.getScene())?.getComponent('CityPanelView')
    return view?.resp?.buildings?.length >= 8 && view.gridTiles?.length === view.resp.gridSize ** 2
  }, null, { timeout: 30000 })
  await settleTwoFrames()
  const allNodes = await page.evaluate(() => {
    const rows = []
    const visit = (node, depth = 0) => {
      if (!node || depth > 14) return
      if (node.activeInHierarchy) rows.push({ name: node.name, depth, position: node.position?.toJSON?.(),
        components: (node._components ?? []).map(component => component.constructor.name),
        buttonEnabled: node.getComponent?.('cc.Button')?.interactable ?? null,
        label: node.getComponent?.('cc.Label')?.string ?? node.getComponent?.('cc.RichText')?.string ?? null })
      for (const child of node.children ?? []) visit(child, depth + 1)
    }; visit(window.cc.director.getScene()); return rows
  })
  writeFileSync(path.join(out, 'active-nodes.actual.json'), JSON.stringify(allNodes, null, 2))
  state = await readSceneState()
  const center = Math.floor(city.gridSize / 2)
  assert.equal(state.gridSize, city.gridSize)
  assert.equal(state.contentWidth, 960)
  assert.equal(state.contentHeight, 360)
  assert.equal(state.zoom, 0.6)
  assert.equal(state.selectedId, null)
  assert.equal(state.buildMode, false)
  const actualBuildings = state.buildings.map(({ id, configId, level, gridX, gridY, status, name }) =>
    ({ id, configId, level, gridX, gridY, status, name })).sort((a, b) => a.configId.localeCompare(b.configId))
  assert.deepEqual(actualBuildings, expectedBuildings)
  for (const configId of ['main_city', 'barracks', 'warehouse', 'academy', 'farm']) {
    assert.ok(state.buildings.some(building => building.configId === configId), 'missing CITY-ART-03 required type: ' + configId)
  }
  assert.equal(state.rows.length, city.buildings.length)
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
    assert.deepEqual(tile, { gridX: building.gridX, gridY: building.gridY,
      labelAnchor: true, nameplate: true, icon: true, levelLabel: true, nameLabel: true })
  }
  assert.equal(state.referenceStage, true, 'the final-source scene should be using its reference-stage terrain')
  // CityPanelView intentionally does not construct Plan-* nodes for a reference-stage terrain.
  // If a future stage does create them, the check below requires every one to stay hidden.
  assert.equal(state.previews.filter(node => node.active).length, 0)

  const screenshotPath = path.join(out, 'city-art03-five-types-default-960x360.png')
  assert.equal(existsSync(screenshotPath), false, 'refusing to overwrite screenshot')
  await page.screenshot({ path: screenshotPath, fullPage: false })
  screenshot = { path: path.relative(repo, screenshotPath).replaceAll(path.sep, '/'),
    bytes: statSync(screenshotPath).size, sha256: fileHash(screenshotPath) }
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
  const report = { task: '#2790 CITY-ART-03 north-layout default 960x360 five-type identification',
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, wrapperExitCode: 36,
      cocosRawExitCode: 36, missingOrInvalidCount: 0, profilerDisabled: true },
    viewport: { width: 960, height: 360, deviceScaleFactor: 1 },
    fixture: { id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      sourceHttpStatus: { playerInit: input.playerInitHttpStatus, builds: input.buildHttpStatuses,
        finalCityList: input.finalCityListHttpStatus },
      buildRequests: input.buildRequests, buildResponses: input.buildResponses,
      settlementReadbacks: input.settlementReadbacks,
      realBackendReached: false, gridSize: city.gridSize, buildings: city.buildings,
      buildOptions: city.buildOptions.map(option => option.configId), queues: city.queues,
      omittedField: 'authToken (redacted from the HTTP fixture artifact)' },
    state, requests, fallbacks, deniedWrites, blocked, failed, pageErrors, consoleErrors, screenshot,
    cleanup, error, exit: !error && Boolean(screenshot) && state?.tiles.length === city.gridSize ** 2
      && state?.buildings.length === city.buildings.length && state?.rows.length === city.buildings.length
      && state?.buildings.every(building => state.tiles.some(tile => tile.gridX === building.gridX
        && tile.gridY === building.gridY && tile.labelAnchor && tile.nameplate && tile.icon
        && tile.levelLabel && tile.nameLabel))
      && state?.referenceStage === true && state?.previews.every(node => !node.active)
      && deniedWrites.length === 0 && blocked.length === 0 && failed.length === 0
      && pageErrors.length === 0 && consoleErrors.length === 0 && Object.values(cleanup).every(Boolean) ? 0 : 1,
    finishedAtUtc: new Date().toISOString(),
    boundaries: { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false } }
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, 'report.actual.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ exit: report.exit, state, requests: requests.length, fallbacks: fallbacks.length,
    deniedWrites, blocked, failed, pageErrors, consoleErrors, screenshot, cleanup, error,
    report: path.join(out, 'report.actual.json') }, null, 2))
  process.exitCode = report.exit
}
