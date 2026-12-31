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
      towers: tile.node.children.filter(n => n.activeInHierarchy && n.name.startsWith('GateTower')).map(n => n.name).sort(),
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

  assert.ok([360,540,600].includes(Number(process.env.CITY_H)), 'expected a reference viewport')
  assert.equal(process.env.CITY_WRAPPER_EXIT, '0', 'Cocos wrapper exit')
  assert.ok(['0','36'].includes(process.env.CITY_COCOS_EXIT), 'Cocos build exit')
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
  assert.deepEqual(sourceAudit.bundle.map(item => item.Path).sort(), [
    'application.js', 'assets/internal/config.json', 'assets/main/config.json', 'assets/main/index.js',
    'assets/resources/config.json', 'index.html',
  ])
  for (const item of sourceAudit.bundle) assert.equal(fileHash(path.join(web, item.Path)), item.Hash.toLowerCase(), item.Path)
  // Sample the exact native PNG carried by this bundle. Reject displacement of
  // a resource path, or drift between the isolated and the release checkouts.
  const config = JSON.parse(readFileSync(path.join(web, 'assets/resources/config.json'), 'utf8'))
  const images = new Map()
  sourceAudit.images = {}
  function bindImage(key, name) {
    const file = 'client/assets/resources/' + name + '.png'
    const meta = JSON.parse(readFileSync(path.join(sourceRoot, file + '.meta'), 'utf8'))
    const releaseMeta = JSON.parse(readFileSync(path.join(repo, file + '.meta'), 'utf8'))
    const uuid = meta.uuid
    assert.equal(releaseMeta.uuid, uuid)
    const data = meta.subMetas.f9941.userData
    const frameMeta = ({ trimX, trimY, width, height, offsetX, offsetY, rawWidth, rawHeight, rotated }) => ({
      crop:[trimX,trimY,width,height], offset:[offsetX,offsetY], size:[rawWidth,rawHeight], rotated,
    })
    const imported = frameMeta(data)
    assert.deepEqual(frameMeta(releaseMeta.subMetas.f9941.userData), imported, key + ' sprite import')
    const compact = uuid.slice(0, 2) + Buffer.from(uuid.replaceAll('-', '').slice(2), 'hex').toString('base64')
    const entry = config.paths[config.uuids.indexOf(compact)]
    assert.equal(entry?.[0], name, 'resource ' + name)
    assert.equal(config.types[entry[1]], 'cc.ImageAsset')
    const native = 'assets/resources/native/' + uuid.slice(0, 2) + '/' + uuid + '.png'
    const bytes = readFileSync(path.join(web, native))
    const sha256 = hash(bytes)
    for (const root of [repo, sourceRoot]) assert.equal(fileHash(path.join(root, file)), sha256, name)
    const size = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
    assert.deepEqual(imported.size, size, key + ' raw PNG dimensions')
    assert.equal(imported.rotated, false)
    sourceAudit.images[key] = { uuid, native, sha256, size, imported }
    images.set(key, 'data:image/png;base64,' + bytes.toString('base64'))
  }
  for (const { configId } of city.buildings) {
    bindImage(configId, 'ui/generated/buildings/building-' + configId.replaceAll('_', '-') + '-v1')
  }
  bindImage('decoration', 'ui/generated/city/city-wall-band-v1')
  assert.equal(images.size, city.buildings.length + 1)
  assert.equal(city.buildings.filter(b => b.configId === 'main_city').length, 1)
  assert.equal(city.buildings.filter(b => b.configId === 'wall').length, starter ? 0 : 1)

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
      const ready = n => n?.activeInHierarchy && n.getComponent('cc.Sprite')?.spriteFrame?.texture
      return view.resp.buildings.every(b => {
        const tile = view.gridTiles.find(t => b.gridX === t.plate.gridX && b.gridY === t.plate.gridY)
        if (!tile) return false
        if (b.configId !== 'wall') return ready(tile.icon)
        return ['GateTowerWest', 'GateTowerEast'].every(name => ready(tile.node.getChildByName(name)))
      })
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
  const visibleTiles = state.tiles.filter(tile => tile.labelAnchor || tile.nameplate || tile.icon || tile.towers.length || tile.levelLabel || tile.nameLabel)
  assert.deepEqual(visibleTiles.map(tile => ({ gridX: tile.gridX, gridY: tile.gridY })).sort((a, b) =>
    a.gridY - b.gridY || a.gridX - b.gridX), state.buildings.map(row => ({ gridX: row.gridX, gridY: row.gridY }))
      .sort((a, b) => a.gridY - b.gridY || a.gridX - b.gridX))
  for (const building of state.buildings) {
    const tile = visibleTiles.find(candidate => candidate.gridX === building.gridX && candidate.gridY === building.gridY)
    assert.ok(tile, `missing rendered tile for ${building.configId} at (${building.gridX},${building.gridY})`)
    assert.deepEqual(tile, { gridX: building.gridX, gridY: building.gridY,
      labelAnchor: true, nameplate: true, icon: building.configId !== 'wall',
      towers: building.configId === 'wall' ? ['GateTowerEast', 'GateTowerWest'] : [],
      levelLabel: true, nameLabel: true })
  }
  assert.equal(state.referenceStage, true, 'the final-source scene should be using its reference-stage terrain')
  // CityPanelView intentionally does not construct Plan-* nodes for a reference-stage terrain.
  // If a future stage does create them, the check below requires every one to stay hidden.
  assert.equal(state.previews.filter(node => node.active).length, 0)


  assert.ok(['north','south','mixed'].includes(variant))
  assert.equal(state.buildings.length, 15)
  const phases = []
  const center = ([x,y,w,h]) => [x+w/2, y+h/2]
  const entry = (snap, type) => snap.tiles.find(tile => tile.type === type)
  const near = (a,b,label) => assert.ok(Math.abs(a-b)<0.01, label+' '+a+' vs '+b)
  await page.evaluate(() => {
    const scene = window.cc.director.getScene()
    const find = n => n.name === 'city' ? n : n.children.map(find).find(Boolean)
    const v = find(scene).getComponent('CityPanelView')
    const proto = Object.getPrototypeOf(scene.children[0])
    const dispatch = proto.dispatchEvent
    window.pointerTrace = []
    window.cityView = v
    proto.dispatchEvent = function (event) {
      if (event.type === 'touch-start') {
        const p = event.getUILocation()
        window.pointerTrace.push({target:this.name, at:[p.x,v.contentHeight-p.y]})
      }
      return dispatch.call(this, event)
    }
  })
  async function phase(name, selected, adjusted=false) {
    await settleTwoFrames()
    const snap = await page.evaluate(() => {
      const v = window.cityView, cc = window.cc
      const box = n => {
        const ui = n.getComponent('cc.UITransform')
        const transform = (x,y) => ui.convertToWorldSpaceAR(new cc.Vec3((x-ui.anchorX)*ui.width,(y-ui.anchorY)*ui.height,0))
        const a=transform(0,1), b=transform(1,0)
        return [a.x,v.contentHeight-a.y,b.x-a.x,a.y-b.y].map(x=>+x.toFixed(4))
      }
      const tiles = v.resp.buildings.map(row=>{
        const t=v.gridTiles.find(item=>item.plate.gridX===row.gridX && item.plate.gridY===row.gridY)
        const parts=[t.labelAnchor,t.nameplate,t.nameLabel.node,t.levelLabel.node]
        return {type:row.configId, id:row.id, grid:t.node.name, anchor:t.labelAnchor.name,
          shown:parts.map(n=>n.activeInHierarchy), boxes:parts.map(box),
          text:[t.nameLabel.string,t.levelLabel.string], base:[t.node.worldPosition.x,v.contentHeight-t.node.worldPosition.y]}
      })
      const navs = []
      function visit(node) {
        if (!node.activeInHierarchy) return
        if (node.name === 'NavBar') navs.push(node)
        for (const child of node.children) visit(child)
      }
      visit(cc.director.getScene())
      if (navs.length !== 1) throw new Error('expected one visible NavBar: '+navs.length)
      const nav = box(navs[0])
      const button = v.card.getChildByName('ReturnMainCityButton')
      const hud = v.card.children.filter(n=>n.activeInHierarchy && ['ResourcePlate','ResourcePlateRight','Queue',
        'ReturnMainCityButton','ResourceToggleButton','TechOpenButton','CollectAllButton','ZoomInButton','ZoomOutButton'].includes(n.name))
        .map(n=>({name:n.name,box:box(n)}))
      const canvas = cc.game.canvas.getBoundingClientRect()
      return { tiles, hud, home:box(button), zoom:v.zoom, frame:cc.director.getTotalFrames(),
        second:v.lastRenderedSecond, adjusted:v.viewAdjusted, x:v.stage.position.x,y:v.stage.position.y,
        selected:v.selectedId, title:v.selectedTitle.node.activeInHierarchy ? v.selectedTitle.string : null,
        nav, bottom: v.selectionBar.getChildByName('SelectionBarBackground').activeInHierarchy ? box(v.selectionBar)[1] : nav[1],
        events:window.pointerTrace.splice(0),canvas:[canvas.x,canvas.y,canvas.width,canvas.height],
        offline: cc.director.getScene().getChildByName('OfflineReport')?.activeInHierarchy===true }
    })
    const png = path.join(out,name+'.png')
    await page.screenshot({path:png})
    phases.push({name,...snap,sha256:fileHash(png)})
    writeFileSync(path.join(out,'captions.json'),JSON.stringify(phases,null,2)+'\n')
    if (name==='overview') screenshot={path:name+'.png',bytes:statSync(png).size,sha256:fileHash(png)}
    assert.equal(snap.offline,false)
    assert.deepEqual(snap.canvas,[0,0,960,viewportHeight])
    assert.equal(snap.adjusted,adjusted,name+' camera')
    near(snap.zoom,expectedZoom,'zoom')
    const row=city.buildings.find(b=>b.configId===selected)
    assert.equal(snap.selected,row?.id??null,name+' selection')
    if (row) assert.ok(snap.title.includes(row.name), name+' '+snap.title)
    const hidden=[]
    for (const tile of snap.tiles) {
      const [shown]=tile.shown
      assert.ok(tile.shown.every(active=>active===shown),name+' '+tile.type+' partial visibility')
      if (!shown) { hidden.push(tile.type); continue }
      tile.boxes[0].forEach((v,i)=>near(v,tile.boxes[1][i],name+' '+tile.type+' hit'))
      const b=city.buildings.find(b=>b.id===tile.id)
      assert.deepEqual(tile.text,[b.name,b.level+'级'])

      for(const [x,y,w,h] of tile.boxes) {
        assert.ok(y>=36-0.01 && y+h<=snap.bottom+0.01,name+' '+tile.type+' clipped '+[x,y,w,h])
        for (const {name:control,box:[l,t,bw,bh]} of snap.hud) {
          assert.ok(x+w<=l || l+bw<=x || y+h<=t || t+bh<=y,name+' '+tile.type+' under '+control)
        }
      }
    }
    assert.ok(!hidden.includes(selected),name+' selected label hidden')
    if (!row) {
      assert.deepEqual(hidden, [], name)
      assert.equal(snap.title, null)
      assert.equal(snap.bottom, snap.nav[1])
      assert.ok(snap.nav[2]>0 && snap.nav[3]>0 && Math.abs(snap.nav[1]+snap.nav[3]-viewportHeight)<=12, 'invalid NavBar')
    } else assert.equal(snap.bottom, viewportHeight - 152)
    if (selected==='wall' && viewportHeight===360) {
      assert.ok(hidden.includes('main_city'),name+' keep')
      const covered={north:'archery_range',mixed:'iron_mine'}[variant]
      if(covered && !adjusted) assert.ok(hidden.includes(covered),name+' '+covered)
    }
    return snap
  }
  async function click(snap,type,name,base=false) {
    const tile=entry(snap,type)
    const home=name==='home'
    const target=home?'ReturnMainCityButton':base?tile.grid:tile.anchor
    const point=home?center(snap.home):base?tile.base:center(tile.boxes[0])
    await page.mouse.click(...point)
    const result=await phase(name,type)
    assert.deepEqual(result.events.map(e=>e.target),[target],name+' receiver')
    assert.ok(result.events[0].at.every((v,i)=>Math.abs(v-point[i])<=1.01),name+' coordinate')
    return result
  }
  const overview=await phase('overview',null)
  const wall=await click(overview,'wall','selected',true)
  assert.ok(wall.y>overview.y,'expected selection lift')
  await page.waitForFunction(second=>window.cityView.lastRenderedSecond>second,wall.second,{timeout:4000})
  const refreshed=await phase('refreshed','wall')
  assert.ok(refreshed.second>wall.second)
  assert.deepEqual(refreshed.tiles,wall.tiles,'refresh')
  const other=await click(refreshed,'hospital','switched')
  assert.ok(other.y<wall.y && entry(other,'main_city').shown[0])
  const blank = viewportHeight === 360 ? [214,145] : [60,240]
  async function dismiss(name) {
    await page.mouse.click(...blank)
    const snap=await phase(name,null)
    assert.deepEqual(snap.events.map(e=>e.target),['CityStage'],name+' receiver')
    assert.ok(snap.events[0].at.every((v,i)=>Math.abs(v-blank[i])<=1.01),name+' coordinate')
    near(snap.y,overview.y,name+' center')
    assert.deepEqual(snap.tiles,overview.tiles,name+' restore')
    return snap
  }
  assert.ok(!entry(other,'wall').shown[0], 'hidden gate behind hospital details')
  const closed=await dismiss('closed')
  const again=await click(closed,'wall','reselected',true)
  near(again.y,wall.y,'reselect')
  assert.deepEqual(again.tiles,wall.tiles,'reselect')
  const [dragX,dragY]=blank
  await page.mouse.move(dragX,dragY)
  await page.mouse.down()
  await page.mouse.move(dragX,dragY+4,{steps:2})
  await page.mouse.up()
  const dragged=await phase('dragged','wall',true)
  near(dragged.y,wall.y-4,'drag')
  const home=await click(dragged,'main_city','home')
  near(home.y,overview.y,'home')
  assert.ok(entry(home,'main_city').shown[0])
  const reset=await dismiss('reset')
  const restored={north:'archery_range',mixed:'iron_mine',south:'quarry'}[variant]
  await click(reset,restored,'restored')
  assert.equal(phases.length,10)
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
  const report = { task: 'CITY-ART-04 A16 #2808 lifted camera captions',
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
        && tile.gridY === building.gridY && tile.labelAnchor && tile.nameplate
        && (building.configId === 'wall' ? !tile.icon && tile.towers.join() === 'GateTowerEast,GateTowerWest'
          : tile.icon && tile.towers.length === 0)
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
