import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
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
const input = JSON.parse(readFileSync(fixturePath, 'utf8'))
const now = input.fixedClockEpochMs ?? input.initialFixedClockEpochMs
const city = input.cityListResponse.data
const starter = path.basename(fixturePath) === 'new-account-http-fixture.actual.json'
const variant = starter ? 'new-account' : path.basename(fixturePath).split('.')[0]
const guideConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/guide.json'), 'utf8'))
const guideRow = guideConfig.rows[0]
const guideResponse = { steps: guideConfig.rows.map(row => ({ id: row.id, name: row.name, stepIndex: row.stepIndex,
  trigger: row.trigger, panelKey: row.panelKey, highlightPath: row.highlightPath,
  maskArea: row.maskArea, text: row.text, skippable: row.skippable })),
  version: String(guideConfig.version), nextStepIndex: guideRow.stepIndex, applies: true, serverNow: now }
const initData = structuredClone(input.playerInitResponse.data)
delete initData.authToken // The test harness scrubs auth tokens from persisted evidence; the local UI fixture does not require one.
const deviceId = input.deviceId
const traceId = `city-art02-midgame-${String(input.playerId).slice(-8)}`
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/',
  '/stage/', '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/',
  '/activity/', '/mail/', '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/', '/guide/']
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
  if (starter) {
    assert.equal(fileHash(fixturePath),'f31f9b08ddc4ebf8d5af145ef8bfc8ec033bc88f0bb769a8bf6e20205196c77e')
    assert.equal(input.cityListHttpStatus,200)
    assert.equal(input.playerInitHttpStatus,200)
    assert.equal(input.cityListResponse.code,0)
    assert.equal(input.playerInitResponse.code,0)
    assert.equal(city.buildings.length,1)
    const keep = city.buildings[0]
    assert.deepEqual([keep.name,keep.level,keep.gridX,keep.gridY,keep.status], ['主城',1,3,3,'IDLE'])
    assert.equal(city.buildOptions.length,14)
    assert.equal(initData.offlineReport?.previousLoginAt ?? null,null)
    assert.equal(input.storedCity.buildings[0].instanceId,keep.id)
    assert.equal(guideResponse.steps.length,7)
  } else assert.ok(city.buildings.length >= 8)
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
  assert.ok(sourceAudit.bundle.some(item => item.Path === 'assets/main/index.js'))
  assert.ok(sourceAudit.bundle.some(item => item.Path === 'assets/resources/config.json'))
  for (const item of sourceAudit.bundle) assert.equal(fileHash(path.join(web, item.Path)), item.Hash.toLowerCase(), item.Path)

  const port = await freeLoopbackPort()
  origin = `http://127.0.0.1:${port}`
  preview = await startPreviewServer({ root: web, backend: origin, port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport: { width: 960, height: Number(process.env.CITY_H) }, deviceScaleFactor: 1 })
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
      case '/guide/script': data = starter ? structuredClone(guideResponse) : { steps: [], version: traceId, nextStepIndex: null, applies: false, serverNow: now }; break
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
  // These four snapshots have a resource entry when the idle-time gate opens.
  // The city can be drawn before AppRoot's battle-reports request completes.
  const boundary = initData.offlineReport
  const expectedPopup = boundary?.previousLoginAt != null &&
    Math.floor((now - boundary.previousLoginAt) / 60000) >= boundary.minIdleMinutes
  assert.equal(expectedPopup, !starter && path.basename(fixturePath) !== 'north.actual.json')
  async function openCity() {
    const guideStart = requests.filter(r=>r.path==='/guide/script').length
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
    await page.waitForFunction(() => {
      const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
      const view = find(window.cc.director.getScene())?.getComponent('CityPanelView')
      const tiles = view.gridTiles.filter(t=>t.icon.activeInHierarchy)
      return tiles.length===view.resp.buildings.length && tiles.every(t=>t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture || t.icon.children.some(n=>n.getComponent('cc.Sprite')?.spriteFrame?.texture))
    },null,{timeout:9000})
    if (starter) {
  await page.waitForFunction(expected => {
    const find = (node, name) => node?.name === name ? node : (node?.children ?? []).map(child => find(child, name)).find(Boolean) ?? null
    const guide = find(window.cc.director.getScene(), 'Guide')?.getComponent('GuideView')
    return guide?.bubble?.activeInHierarchy === true && guide?.driver?.current?.()?.stepIndex === expected.stepIndex
      && guide?.bubbleText?.string === expected.text
  }, { stepIndex: guideRow.stepIndex, text: guideRow.text }, { timeout: 30000 })
      const scripts=requests.filter(r=>r.path==='/guide/script').slice(guideStart)
      assert.deepEqual(scripts.map(r=>r.method),['GET'])
    }
    await settleTwoFrames()
    if (expectedPopup) {
      await page.waitForFunction(() => {
        const visible = n => n.activeInHierarchy && (n.name === '离线汇总知道了' || n.children.some(visible))
        return visible(window.cc.director.getScene())
      }, null, { timeout: 9000 })
    }
    const offline = await page.evaluate(() => {
      const find = (node, name) => node.name === name ? node : node.children.map(n => find(n, name)).find(Boolean)
      const popup = find(window.cc.director.getScene(), 'OfflineReport')
      if (!popup?.activeInHierarchy) return null
      const button = find(popup, '离线汇总知道了')
      if (!button?.activeInHierarchy) throw new Error('offline dismiss action missing')
      const pos = button.worldPosition
      const rect = window.cc.game.canvas.getBoundingClientRect()
      const size = window.cc.view.getVisibleSize()
      return { x: rect.left + pos.x * rect.width / size.width, y: rect.bottom - pos.y * rect.height / size.height }
    })
    assert.equal(Boolean(offline), expectedPopup, 'unexpected offline report before city input')
    if (offline) {
      if (!existsSync(path.join(out, 'before-dismiss.png'))) await page.screenshot({ path: path.join(out, 'before-dismiss.png') })
      await page.mouse.click(offline.x, offline.y)
      await page.waitForFunction(() => {
        const shown = node => node.activeInHierarchy && (node.name === 'OfflineReport' || node.children.some(shown))
        return !shown(window.cc.director.getScene())
      }, null, { timeout: 4000 })
      await settleTwoFrames()
    }
    return offline
  }
  const offline = await openCity()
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
  assert.ok(!allNodes.some(n => n.name === 'OfflineReport' || n.name === '离线汇总知道了'))
  writeFileSync(path.join(out, 'active-nodes.actual.json'), JSON.stringify(allNodes, null, 2))
  state = await readSceneState()
  const center = Math.floor(city.gridSize / 2)
  assert.equal(state.gridSize, city.gridSize)
  assert.equal(state.contentWidth, 960)
  assert.equal(state.contentHeight, Number(process.env.CITY_H))
  const viewportHeight = Number(process.env.CITY_H)
  const expectedZoom = Math.max(0.6, Math.min(0.95, 0.6 + (viewportHeight - 360) * 7 / 3600))
  assert.ok(Math.abs(state.zoom - expectedZoom) < 1e-6, 'Unexpected default zoom ' + state.zoom + ' at ' + viewportHeight)
  assert.equal(state.selectedId, null)
  assert.equal(state.buildMode, false)
  const actualBuildings = state.buildings.map(({ id, configId, level, gridX, gridY, status, name }) =>
    ({ id, configId, level, gridX, gridY, status, name })).sort((a, b) => a.configId.localeCompare(b.configId))
  assert.deepEqual(actualBuildings, expectedBuildings)
  for (const configId of ['main_city', 'barracks', 'warehouse', 'academy', 'farm']) {
    if (city.buildings.some(building=>building.configId===configId)) assert.ok(state.buildings.some(building => building.configId === configId), 'missing CITY-ART-03 required type: ' + configId)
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


  async function readGeometry() {
    const geometry = await page.evaluate(() => {
      const cc = window.cc
      const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
      const view = find(cc.director.getScene()).getComponent('CityPanelView')
      const bounds = node => {
        const ui = node?.getComponent('cc.UITransform')
        if (!ui) return null
        const pos = ui.convertToWorldSpaceAR(new cc.Vec3(0,0,0))
        const size = node.worldScale
        const w = ui.width*size.x, h=ui.height*size.y
        return [pos.x - w*ui.anchorX, view.contentHeight - pos.y - h*(1-ui.anchorY), w,h].map(x=>Number(x.toFixed(3)))
      }
      const buildings = view.gridTiles.filter(t=>t.icon.activeInHierarchy).map(t=>{
        const row = view.resp.buildings.find(b=>b.gridX===t.plate.gridX && b.gridY===t.plate.gridY)
        return {id:row.id, type:row.configId, grid:[row.gridX,row.gridY], tile:bounds(t.node),plateHit:bounds(t.labelAnchor),drawOrder:t.node.getSiblingIndex(),icon:bounds(t.icon),plate:bounds(t.nameplate), label:bounds(t.nameLabel.node), fs:t.nameLabel.fontSize*t.nameLabel.node.worldScale.x, name:t.nameLabel.string,world:[t.node.worldPosition.x,t.node.worldPosition.y],raw:t.icon._components.map(c=>c.__classname__),level:t.levelLabel.string,active:t.nameplate.activeInHierarchy,texture:Boolean(t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture),children:t.icon.children.map(n=>n.name)}
      })
      const corners = (node, width, height) => {
        const ui = node.getComponent('cc.UITransform')
        const w = width ?? ui.width, h = height ?? ui.height
        return [[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>{
          const point = ui.convertToWorldSpaceAR(new cc.Vec3((x-ui.anchorX)*w, (1-ui.anchorY-y)*h,0))
          return [point.x,view.contentHeight-point.y]
        })
      }
      const footprintRects = view.gridTiles.map(t=>({grid:[t.plate.gridX,t.plate.gridY],
        corners:corners(t.node,t.plate.width,t.plate.height)}))
      const walls = view.stage.getChildByName('CityGrid').children
        .filter(n=>/^CityWall(?:West|East)(?:Wing)?$/.test(n.name)).map(n=>{
          const sprite = n.getComponent('cc.Sprite')
          const { x, y, width, height } = sprite.spriteFrame.rect
          const piece = key => {
            const child = n.getChildByName(key)
            if (!child) return null
            const face = child.getComponent('cc.Sprite')
            const r = face.spriteFrame.rect
            return { corners:corners(child), crop:[r.x,r.y,r.width,r.height],
              active:child.activeInHierarchy, loaded:!!face.spriteFrame.texture, enabled:face.enabled, angle:child.angle }
          }
          return { name:n.name, angle:n.angle, jamb:piece('GateJamb'), roof:piece('GateRoof'),
            relief:!!n.getChildByName('GateRelief')?.getComponent('cc.Graphics')?.enabledInHierarchy, corners:corners(n), crop:[x,y,width,height],
            active:n.activeInHierarchy, loaded:Boolean(sprite.spriteFrame.texture), enabled:sprite.enabled }
        })
      const hud=[]
      const inspect = n => {
        if(!n.activeInHierarchy) return
        if(/(ResourcePlate|Button|Zone|Plate$|Terrain|Backdrop|Stage|Ground|Wall|CityBackground|Gate|NavBar)/.test(n.name)&&!/^Grid/.test(n.name)) hud.push([n.name,bounds(n)])
        n.children.forEach(inspect)
      }
      inspect(cc.director.getScene())
      return {viewport:[innerWidth, innerHeight], dpr:devicePixelRatio, canvas:[cc.game.canvas.width,cc.game.canvas.height], content:[view.contentWidth,view.contentHeight], zoom:view.zoom,viewAdjusted:view.viewAdjusted, buildings,hud,footprintRects,walls}
    })
    return geometry
  }
  const geometry = await readGeometry()
  if (starter) {
  const guideEvidence = await page.evaluate(() => {
    const find = (node, name) => node?.name === name ? node : (node?.children ?? []).map(child => find(child, name)).find(Boolean) ?? null
    const scene = window.cc.director.getScene()
    const guide = find(scene, 'Guide')?.getComponent('GuideView')
    const city = find(scene, 'city')?.getComponent('CityPanelView')
    const bubble = guide?.bubble ?? find(scene, 'GuideBubble')
    const box = node => {
      const ui = node?._components?.find(component => component.constructor?.name === 'UITransform'
        || component.__classname__ === 'cc.UITransform' || component.__type__ === 'cc.UITransform') ?? null
      if (!ui) return null
      const pts = [-ui.anchorX*ui.width,(1-ui.anchorX)*ui.width].flatMap(x =>
        [-ui.anchorY*ui.height,(1-ui.anchorY)*ui.height].map(y => ui.convertToWorldSpaceAR(new window.cc.Vec3(x,y,0))))
      const sx=window.cc.view.getScaleX(), sy=window.cc.view.getScaleY()
      const xs=pts.map(p=>p.x*sx), ys=pts.map(p=>innerHeight-p.y*sy)
      return { left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys) }
    }
    const overlaps = (a,b) => Boolean(a&&b&&a.left < b.right&&a.right > b.left&&a.top < b.bottom&&a.bottom > b.top)
    const tile = city?.gridTiles?.find(t=>t.plate.gridX===3&&t.plate.gridY===3)
    const icon = box(tile?.icon), nameplate = box(tile?.nameplate), labelAnchor = box(tile?.labelAnchor), bubbleBox = box(bubble)
    return { active: bubble?.activeInHierarchy===true, text: guide?.bubbleText?.string??null,
      stepIndex: guide?.driver?.current?.()?.stepIndex??null, bubble: bubbleBox, mainCityIcon: icon,
      mainCityNameplate: nameplate, mainCityLabelAnchor: labelAnchor,
      textBox: box(guide.bubbleText.node), next: box(guide.nextButton),
      font: guide.bubbleText.fontSize, actualFont: guide.bubbleText.actualFontSize,
      overlapsMainCityIcon: overlaps(bubbleBox,icon), overlapsMainCityNameplate: overlaps(bubbleBox,nameplate),
      overlapsMainCityLabelAnchor: overlaps(bubbleBox,labelAnchor), zoom:city?.zoom??null,
      viewAdjusted:city?.viewAdjusted??null, viewport:{width:innerWidth,height:innerHeight} }
  })
    geometry.guide = guideEvidence
    assert.ok(guideEvidence.active && guideEvidence.text===guideRow.text)
    assert.ok(!guideEvidence.overlapsMainCityIcon && !guideEvidence.overlapsMainCityLabelAnchor, JSON.stringify(guideEvidence))
  }
  if (starter) {
    const { bubble, mainCityIcon, next, textBox, actualFont, font } = geometry.guide
    assert.ok(bubble.top <= 12.01 && bubble.right <= 948.01 && bubble.left >= mainCityIcon.right + 11.99,
      'Guide must keep the stairs and market visible')
    assert.ok(next.top + .001 >= textBox.bottom && font === 20 && actualFont >= font && actualFont <= font + 1)
    for (const rect of [next, textBox]) {
      assert.ok(rect.left >= bubble.left && rect.right <= bubble.right && rect.top >= bubble.top && rect.bottom <= bubble.bottom)
    }
    for (const [name, [x, y, w, h]] of geometry.hud) {
      if (!/(Button$|^ResourcePlate|^NavBar)/.test(name)) continue
      assert.ok(x >= bubble.right || x + w <= bubble.left || y >= bubble.bottom || y + h <= bubble.top, name)
    }
  }
  geometry.dismissal = offline
  writeFileSync(path.join(out,'geometry.json'),JSON.stringify(geometry,null,2)+'\n')
  assert.equal(geometry.viewAdjusted, false)
  assert.equal(geometry.buildings.length,city.buildings.length)
  for (const row of city.buildings) {
    const visible=geometry.buildings.find(b=>b.id===row.id)
    assert.ok(visible?.active && visible.name.includes(row.name), 'missing nameplate '+row.configId)
  }
  const screenshotPath = path.join(out, 'city.png')
  assert.equal(existsSync(screenshotPath), false, 'refusing to overwrite screenshot')
  await page.screenshot({ path: screenshotPath, fullPage: false })
  screenshot = { path: path.relative(repo, screenshotPath).replaceAll(path.sep, '/'),
    bytes: statSync(screenshotPath).size, sha256: fileHash(screenshotPath) }
  function diamond(row, x, y) {
    const footprint = geometry.footprintRects.find(f => f.grid.join() === row.grid.join())
    const [[l,t], , [r,b]] = footprint.corners
    return Math.abs(2*x-l-r)/(r-l) + Math.abs(2*y-t-b)/(b-t)
  }
  const cases = []
  function plan(type, part, point, expectedType = type) {
    const expected = geometry.buildings.find(row => row.type === expectedType)
    if (expectedType) assert.ok(expected, expectedType)
    cases.push({ type, part, point, expected })
  }
  function building(type) {
    const row = geometry.buildings.find(b => b.type === type)
    assert.ok(row?.active && row.texture, type)
    return row
  }
  function base(type) {
    const row = building(type)
    const [x, y] = row.world
    plan(type, 'base', [x, geometry.content[1] - y])
  }
  function plate(type) {
    const [x,y,w,h] = building(type).plate
    plan(type, 'plate', [x+w/2, y+h/2])
  }
  const spots = {
    main_city: [0.53,0.29], barracks: [0.41,0.39], academy: [0.62,0.44], farm: [0.55,0.43],
    warehouse: [0.59,0.43], iron_mine: [0.46,0.43], lumber_camp: [0.46,0.45],
    quarry: [0.57,0.49], drill_ground: [0.54,0.45], embassy: [0.42,0.41],
    archery_range: [0.45,0.37], stable: [0.48,0.4], siege_workshop: [0.46,0.4],
    wall: [0.4,0.5], hospital: [0.55,0.42]
  }
  const alpha = {}
  const guideBox=geometry.guide?.bubble
  const inside=([x,y],[l,t,w,h],margin=1)=>x>=l-margin && x<=l+w+margin && y>=t-margin && y<=t+h+margin
  const blockedPoint=([x,y])=>guideBox && x>guideBox.left-2 && x<guideBox.right+2 && y>guideBox.top-2 && y<guideBox.bottom+2
  for (const row of geometry.buildings) {
    const file = path.join(repo,'client/assets/resources/ui/generated/buildings','building-'+row.type.replaceAll('_','-')+'-v1.png')
    const png = readFileSync(file)
    const [l,t,w,h] = row.icon
    const targets = [['face',...spots[row.type]],['air',.045,.055]]
    if (row.type === 'main_city') targets.push(['body',.50,.28535],['turret',.132,.46],['battlement',.873,.59],['sky',.3,.226])
    const others=geometry.buildings.filter(b=>b!==row)
    const points=targets.map(([part,u,v])=>{
      const clear=part==='air'||part==='sky'
      const candidates=[]
      const limit=part==='air'?Math.round(w*.94):3
      for(let dx=-limit;dx<=limit;dx++)for(let dy=-3;dy<=3;dy++) {
        const point=[Math.round(l+w*u)+dx,Math.round(t+h*v)+dy]
        if(!inside(point,row.icon,-1)||blockedPoint(point)||geometry.buildings.some(b=>inside(point,b.plate,2)||diamond(b,...point)<=1.02))continue
        if(others.some(b=>inside(point,b.icon)))continue
        candidates.push({point,d:dx*dx+dy*dy})
      }
      candidates.sort((a,b)=>a.d-b.d)
      return {part,clear,candidates:candidates.map(c=>c.point)}
    })
    alpha[row.type] = await page.evaluate(async ({url,points,box:[l,t,w,h]})=>{
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width=image.width;canvas.height=image.height
      const ctx=canvas.getContext('2d')
      ctx.drawImage(image,0,0)
      const raster=ctx.getImageData(0,0,image.width,image.height).data
      return points.map(({part,clear,candidates})=>{
        for(const [x,y] of candidates) {
          const u=Math.floor((x-l)*image.width/w), v=Math.floor((y-t)*image.height/h)
          const alpha=raster[(v*image.width+u)*4+3]
          if(clear?alpha===0:alpha>=220)return {part,point:[x,y],pixel:[u,v],alpha}
        }
        throw Error('No independent pixel sample for '+part+' at '+[l,t,w,h])
      })
    }, {url:'data:image/png;base64,'+png.toString('base64'),points,box:row.icon})
    for(const {part,point,alpha:value} of alpha[row.type]) {
      const clear = part==='air' || part==='sky'
      assert.equal(value < 128,clear,row.type+' '+part+' alpha '+value)
      plan(row.type,part,point,clear?null:row.type)
    }
  }
  writeFileSync(path.join(out,'points.json'),JSON.stringify(alpha,null,2)+'\n')
  const empty = geometry.footprintRects.filter(f=>!geometry.buildings.some(b=>b.grid.join()===f.grid.join()))
    .map(f=>[Math.round((f.corners[0][0]+f.corners[2][0])/2),Math.round((f.corners[0][1]+f.corners[2][1])/2)])
    .filter(([x,y])=> x>180 && x<780 && y>95 && y<geometry.content[1]-84 && !blockedPoint([x,y]) && !geometry.buildings.some(b=>[b.icon,b.plate,b.tile].some(box=>inside([x,y],box))))
  assert.ok(empty.length)
  plan('empty','plot',empty[0],null)
  assert.deepEqual(geometry.walls.map(w=>w.name).sort(), ['CityWallEast','CityWallEastWing','CityWallWest','CityWallWestWing'])
  for(const wall of geometry.walls) {
    const [[x,y],,[r,b]]=wall.corners
    const point=[Math.round((x+r)/2),Math.round((y+b)/2)]
    assert.ok(!blockedPoint(point),'guide covers wall '+wall.name)
    plan(wall.name,'decoration',point,null)
  }
  for (const row of geometry.buildings) {
    base(row.type)
    plate(row.type)
  }
  const clicks = []
  for (const {type, part, point, expected} of cases) {
    const dismissal = clicks.length ? await openCity() : offline
    const before = await readSceneState()
    const fresh = await readGeometry()
    assert.equal(before.selectedId, null)
    assert.equal(before.buildMode, false)
    assert.equal(fresh.zoom, geometry.zoom)
    assert.equal(fresh.viewAdjusted, false)
    assert.deepEqual(fresh.buildings, geometry.buildings)
    assert.deepEqual(fresh.walls, geometry.walls)
    const diamonds = fresh.buildings.filter(b => diamond(b, ...point) <= 1).map(b=>b.type)
    const plates = fresh.buildings.filter(b => {
      const [l,t,w,h] = b.plate
      return point[0]>=l && point[0]<=l+w && point[1]>=t && point[1]<=t+h
    }).map(b=>b.type)
    if (part === 'base' || part === 'inner-foot' || part === 'inside-diamond') assert.deepEqual(diamonds,[type])
    if (part === 'plate') assert.deepEqual(plates,[type])
    if (!expected) assert.deepEqual([...diamonds,...plates],[])
    const actual = await page.evaluate(([x, y]) => {
      const cc = window.cc
      const rect = cc.game.canvas.getBoundingClientRect(), size = cc.view.getVisibleSize()
      return [rect.left + x * rect.width / size.width, rect.top + y * rect.height / size.height]
    }, point)
    const preflight = await page.evaluate(() => {
      const scene = window.cc.director.getScene()
      const shown = n => n.activeInHierarchy && (n.name === 'OfflineReport' || n.children.some(shown))
      window.cityClickTrace = []
      // Observe dispatch on existing nodes. Registering a root touch listener changes hit testing.
      const nodeProto = Object.getPrototypeOf(scene.children[0])
      const dispatch = nodeProto.dispatchEvent
      nodeProto.dispatchEvent = function (event) {
        if (event.type === 'touch-start') window.cityClickTrace.push({node:this.name, ui:[event.getUILocation().x, event.getUILocation().y]})
        return dispatch.call(this, event)
      }
      return { clear: !shown(scene), frame: window.cc.director.getTotalFrames() }
    })
    assert.ok(preflight.clear)
    await page.mouse.click(...actual)
    await settleTwoFrames()
    const after = await page.evaluate(() => {
      const find = n => n.name === 'city' ? n : n.children.map(find).find(Boolean)
      const view = find(window.cc.director.getScene()).getComponent('CityPanelView')
      return { selectedId: view.selectedId, title: view.selectedTitle.string, visible: view.selectedTitle.node.activeInHierarchy,
        zoom: view.zoom, buildMode: view.buildMode, viewAdjusted: view.viewAdjusted }
    })
    const event = await page.evaluate(() => ({ targets: window.cityClickTrace, frame: window.cc.director.getTotalFrames() }))
    const dispatched = event.targets[0]
    const observed = [dispatched.ui[0], geometry.content[1] - dispatched.ui[1]]
    assert.ok(observed.every((value,i) => Math.abs(value - point[i]) <= 1.001))
    const actualDiamonds = fresh.buildings.filter(b => diamond(b, ...observed) <= 1).map(b=>b.type)
    if (part === 'inner-foot') assert.deepEqual(actualDiamonds, [type])
    if (type.startsWith('CityWall')) {
      assert.deepEqual(event.targets.map(t => t.node), ['CityStage'])
      assert.deepEqual(actualDiamonds, [])
      assert.equal(after.visible, false)
      assert.ok(fresh.buildings.every(({plate:[x,y,w,h]}) => observed[0] < x || observed[0] > x + w
        || observed[1] < y || observed[1] > y + h))
    }
    const selected = expected ? after.selectedId === expected.id && after.visible && after.title.includes(expected.name)
      : after.selectedId === null
    const ok = selected && !after.buildMode && !after.viewAdjusted && after.zoom === before.zoom && event.targets.length > 0
      && event.targets.every(t => !t.node.startsWith('CityWall'))
    const result = { type, part, expected:expected?.id ?? null, dismissal, preflight, event,
      before:before.selectedId, zoom:before.zoom, observed, actualDiamonds, diamonds, plates, point, actual, after, ok }
    clicks.push(result)
    writeFileSync(path.join(out, 'clicks.json'), JSON.stringify(clicks,null,2)+'\n')
    if (!ok || type === 'main_city' && part === 'body' || type === 'barracks' && part === 'face') {
      await page.screenshot({path:path.join(out, (ok ? 'hit-' : 'fail-') + type + '-' + part + '.png')})
    }
  }
  // 每栋楼 4 点，主堡加 4 点，空地 1 点，两塔两翼各 1 点。
  assert.equal(clicks.length, geometry.buildings.length * 4 + 4 + 1 + 4)
  assert.deepEqual(clicks.filter(row => !row.ok).map(r=>[r.type,r.part,r.after.selectedId]), [])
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
  const report = { task: 'CITY-ART-04 A16 click boundaries',
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, wrapperExitCode: Number(process.env.CITY_WRAPPER_EXIT),
      cocosRawExitCode: Number(process.env.CITY_COCOS_EXIT), missingOrInvalidCount: 0, profilerDisabled: true },
    viewport: { width: 960, height: Number(process.env.CITY_H), deviceScaleFactor: 1 },
    fixture: { variant, id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      sourceHttpStatus: { playerInit: input.playerInitHttpStatus ?? input.expectedAndAssertedHttpStatus, builds: input.buildHttpStatuses ?? input.history?.map(() => input.expectedAndAssertedHttpStatus) ?? [],
        finalCityList: input.finalCityListHttpStatus ?? input.cityListHttpStatus ?? input.expectedAndAssertedHttpStatus },
      permutation: null,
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
