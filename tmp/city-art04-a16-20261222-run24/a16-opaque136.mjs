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


  async function readGeometry() {
    const geometry = await page.evaluate(() => {
      const cc = window.cc
      const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
      const view = find(cc.director.getScene()).getComponent('CityPanelView')
      const corners = (node, width, height) => {
        const ui = node.getComponent('cc.UITransform')
        const w = width ?? ui.width, h = height ?? ui.height
        return [[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>{
          const point = ui.convertToWorldSpaceAR(new cc.Vec3((x-ui.anchorX)*w, (1-ui.anchorY-y)*h,0))
          return [point.x,view.contentHeight-point.y]
        })
      }
      // The four corners retain source UV order (TL, TR, BR, BL), even on
      // the reflected keep. All public rectangles have positive extents.
      const bounds = node => {
        if (!node?.getComponent('cc.UITransform')) return null
        const points = corners(node)
        const xs = points.map(p => p[0]), ys = points.map(p => p[1])
        const l = Math.min(...xs), t = Math.min(...ys)
        return [l, t, Math.max(...xs) - l, Math.max(...ys) - t].map(v => Number(v.toFixed(4)))
      }
      const grid = view.stage.getChildByName('CityGrid')
      const scale = view.sceneLayout.scale
      const project = (x, y) => {
        const point = grid.getComponent('cc.UITransform').convertToWorldSpaceAR(new cc.Vec3(x, y, 0))
        return [point.x, view.contentHeight - point.y]
      }
      const drawFrames = []
      const frame = node => {
        const sprite = node.getComponent('cc.Sprite')
        const sf = sprite?.spriteFrame, draw = sf?.texture, rect = sf?.rect
        // Cocos 3.8.7 SpriteFrame._setDynamicAtlasFrame saves the source
        // texture and origin only. Width, height, offset and node transforms
        // still belong to the live frame. Reading these fields is side-effect free.
        const original = sf?.original ?? sf?._original
        const tex = original ? original._texture : draw
        const x = original ? original._x : rect?.x, y = original ? original._y : rect?.y
        const imageId = tex?.image?.uuid || tex?.image?._uuid || null
        const textureId = tex?.uuid || tex?._uuid || null
        if (!rect || !draw || !tex || !(imageId || textureId)) throw Error('Missing source for ' + node.name)
        const dx = rect.x - x, dy = rect.y - y
        if (![dx,dy,rect.width,rect.height].every(Number.isInteger) || dx < 0 || dy < 0
            || dx + tex.width > draw.width || dy + tex.height > draw.height
            || (original && (draw === tex || dx < 2 || dy < 2 || draw.width !== 2048 || draw.height !== 2048))) {
          throw Error('Invalid atlas placement for ' + node.name + ' ' + [x,y,rect.x,rect.y,draw.width,draw.height])
        }
        // Reloading a scene may repack the same source at a different address.
        // Validate draw placement on every capture and compare source-space
        // geometry between captures independently of the atlas allocation.
        drawFrames.push({ name:node.name, parent:node.parent.name, packed:Boolean(original),
          textureSize:[draw.width,draw.height], crop:[rect.x,rect.y,rect.width,rect.height],
          atlasOffset:[dx,dy], imageId, textureId })
        return {
          name:node.name, parent:node.parent.name, bounds:bounds(node), corners:corners(node), angle:node.angle,
          active:node.activeInHierarchy, loaded:Boolean(draw && tex), enabled:Boolean(sprite?.enabledInHierarchy),
          opacity:sprite?.color.a, rotated:sf.rotated, trim:sprite?.trim,
          originalSize:[sf.originalSize.width,sf.originalSize.height], offset:[sf.offset.x,sf.offset.y],
          crop:[x,y,rect.width,rect.height], textureSize:[tex.width,tex.height], imageId, textureId,
          touches:['touch-start','touch-move','touch-end','touch-cancel'].filter(type => node.hasEventListener(type)),
        }
      }
      const buildings = view.gridTiles.filter(t => t.nameplate.active).map(t => {
        const row = view.resp.buildings.find(b => b.gridX === t.plate.gridX && b.gridY === t.plate.gridY)
        const towers = t.node.children.filter(n => n.name.startsWith('GateTower') && n.activeInHierarchy).map(frame)
        const iconActive = t.icon.activeInHierarchy
        return {id:row.id, type:row.configId, grid:[row.gridX,row.gridY], tile:bounds(t.node), node:t.node.name,
          plateHit:bounds(t.labelAnchor), drawOrder:t.node.getSiblingIndex(), icon:bounds(t.icon), iconActive,
          iconScaleX:t.icon.scale.x, iconCorners:corners(t.icon), iconFrame:iconActive ? frame(t.icon) : null,
          towers, plate:bounds(t.nameplate), label:bounds(t.nameLabel.node), levelBox:bounds(t.levelLabel.node),
          fs:t.nameLabel.fontSize*t.nameLabel.node.worldScale.x, name:t.nameLabel.string,
          world:[t.node.worldPosition.x,t.node.worldPosition.y], nodeLocal:[t.node.position.x,t.node.position.y],
          plateLocal:[t.plate.x,t.plate.y], plateCenter:project(t.plate.x,t.plate.y),
          raw:t.icon._components.map(c => c.__classname__), level:t.levelLabel.string, active:t.nameplate.activeInHierarchy,
          texture:iconActive ? !!t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture : false,
          children:t.icon.children.map(n => n.name)}
      })
      const footprintRects = view.gridTiles.map(t=>({grid:[t.plate.gridX,t.plate.gridY],
        corners:corners(t.node,t.plate.width,t.plate.height)}))
      const walls = grid.children.filter(n => /^CityWall(?:West|East)(?:Wing)?$/.test(n.name)).map(n => {
        const piece = name => {
          const child = n.getChildByName(name)
          return child?.activeInHierarchy ? frame(child) : null
        }
        return { ...frame(n), jamb:piece('GateJamb'), roof:piece('GateRoof'),
          relief:!!n.getChildByName('GateRelief')?.getComponent('cc.Graphics')?.enabledInHierarchy }
      })
      const hud=[]
      const inspect = n => {
        if(!n.activeInHierarchy) return
        if(/(ResourcePlate|Button|Zone|Plate$|Terrain|Backdrop|Stage|Ground|Wall|CityBackground|Gate|NavBar)/.test(n.name)&&!/^Grid/.test(n.name)) hud.push([n.name,bounds(n)])
        n.children.forEach(inspect)
      }
      inspect(cc.director.getScene())
      return {viewport:[innerWidth, innerHeight], dpr:devicePixelRatio, canvas:[cc.game.canvas.width,cc.game.canvas.height], content:[view.contentWidth,view.contentHeight], zoom:view.zoom,viewAdjusted:view.viewAdjusted, buildings,hud,footprintRects,walls,drawFrames,workOrigin:project(0,0),sceneScale:scale}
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
    assert.ok(visible?.active && row.name && visible.name.includes(row.name), 'missing nameplate '+row.configId)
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
  const gate = geometry.buildings.find(b => b.type === 'wall')
  const guideBox = geometry.guide?.bubble
  const inside = ([x,y], [l,t,w,h], margin = 0) => x >= l-margin && x <= l+w+margin && y >= t-margin && y <= t+h+margin
  const blockedPoint = ([x,y]) => guideBox && x > guideBox.left-2 && x < guideBox.right+2
    && y > guideBox.top-2 && y < guideBox.bottom+2
  const workPoint = (x, y) => [geometry.workOrigin[0] + (x-500)*geometry.sceneScale*geometry.zoom,
    geometry.workOrigin[1] + (y-312.5)*geometry.sceneScale*geometry.zoom]
  function near(a, b, title) {
    assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= .01),
      title + ' ' + JSON.stringify({ actual:a, expected:b }))
  }
  function plan(type, part, point, expected, sample = null) {
    assert.ok(inside(point,[0,0,...geometry.content],-1) && !blockedPoint(point), type + ' ' + part + ' occluded')
    assert.ok(!cases.some(c => c.type === type && c.part === part), 'duplicate case ' + type + ' ' + part)
    cases.push({ type, part, point, expected, sample })
  }
  assert.deepEqual(geometry.viewport, [960, viewportHeight])
  assert.deepEqual(geometry.canvas, geometry.viewport)
  assert.deepEqual(geometry.content, geometry.viewport)
  assert.equal(geometry.dpr, 1)
  assert.equal(geometry.zoom, state.zoom)
  assert.equal(geometry.footprintRects.length, city.gridSize ** 2)
  assert.equal(new Set(geometry.footprintRects.map(f => f.grid.join())).size, city.gridSize ** 2)
  assert.ok(Math.abs(geometry.sceneScale-Math.max(geometry.content[0]/1000,geometry.content[1]/625)) < 1e-6, 'work scale')
  const stageBox = geometry.hud.find(([name]) => name === 'CityStage')[1]
  near(geometry.workOrigin, [stageBox[0] + stageBox[2]/2, stageBox[1] + stageBox[3]/2], 'stage center')
  const towerCrops = { GateTowerWest:[20,37,84,149], GateTowerEast:[138,55,112,161] }
  const expectedTowers = starter ? [] : Object.keys(towerCrops).sort()
  assert.deepEqual(allNodes.map(node => node.name).filter(n => n.startsWith('GateTower')).sort(), expectedTowers)
  assert.deepEqual(geometry.walls.map(w=>w.name).sort(), ['CityWallEast','CityWallEastWing','CityWallWest','CityWallWestWing'])
  function checkFrame(frame, key) {
    assert.ok(frame.active && frame.enabled && frame.loaded && frame.opacity > 0 && !frame.rotated, frame.name)
    assert.deepEqual(frame.touches, [], frame.name + ' unexpectedly handles touch')
    const image = sourceAudit.images[key]
    assert.deepEqual(frame.textureSize, image.size, key + ' texture dimensions')
    const [x,y,w,h] = frame.crop
    assert.ok(frame.crop.every(Number.isInteger) && w > 0 && h > 0 && x >= 0 && y >= 0
      && x+w <= image.size[0] && y+h <= image.size[1], key + ' crop')
    assert.ok(frame.corners.flat().every(Number.isFinite) && frame.bounds[2] > 0 && frame.bounds[3] > 0)
    const compact = image.uuid.slice(0, 2) + Buffer.from(image.uuid.replaceAll('-', '').slice(2), 'hex').toString('base64')
    const identities = [frame.imageId, frame.textureId].filter(Boolean)
    assert.ok(identities.length, key + ' missing source identity')
    for (const id of identities) assert.ok([image.uuid, compact].includes(id.split('@')[0]), key + ' texture ' + id)
  }
  for (const row of geometry.buildings) {
    const source = city.buildings.find(b => b.id === row.id)
    assert.equal(row.type, source.configId)
    assert.deepEqual(row.grid, [source.gridX,source.gridY])
    assert.equal(row.node, 'Grid-' + (source.gridY * city.gridSize + source.gridX))
    near(row.nodeLocal,row.plateLocal,row.type + ' tile vs plate')
    near([row.world[0],viewportHeight-row.world[1]],row.plateCenter,row.type + ' center')
    assert.equal(row.iconActive, row !== gate)
    if (row === gate) {
      near(row.plateCenter,workPoint(321,495.5),'gate core')
      assert.deepEqual(row.towers.map(t => t.name).sort(),expectedTowers)
      assert.equal(row.texture,false)
      for (const tower of row.towers) {
        checkFrame(tower,'wall')
        assert.equal(tower.parent,row.node)
        assert.deepEqual(tower.crop,towerCrops[tower.name])
        assert.deepEqual(tower.originalSize,tower.crop.slice(2))
        const west = tower.name === 'GateTowerWest'
        const [left,,width] = tower.bounds
        assert.ok(west ? left+width/2 < row.plateCenter[0] : left+width/2 > row.plateCenter[0], tower.name)
      }
      continue
    }
    assert.deepEqual(row.towers,[])
    assert.ok(row.texture)
    checkFrame(row.iconFrame,row.type)
    assert.equal(row.iconFrame.trim,false)
    assert.deepEqual(row.iconFrame.crop,sourceAudit.images[row.type].imported.crop,row.type + ' source rect')
    assert.deepEqual(row.iconFrame.offset,sourceAudit.images[row.type].imported.offset,row.type + ' trim offset')
    assert.deepEqual(row.iconFrame.originalSize, sourceAudit.images[row.type].size)
    const mirrored = row.type === 'main_city'
    assert.equal(row.iconScaleX,mirrored ? -1 : 1,row.type + ' local X scale')
    const [x,y,w,h] = row.icon
    const [left,right] = mirrored ? [x+w,x] : [x,x+w]
    const expectedCorners = [[left,y],[right,y],[right,y+h],[left,y+h]]
    row.iconCorners.forEach((p,i) => near(p,expectedCorners[i],row.type + ' UV corner ' + i))
  }
  const wallCrops = {
    CityWallWest:[0,88,480,222], CityWallEast:[304,88,464,222],
    CityWallWestWing:[72,0,240,310], CityWallEastWing:[472,0,120,310],
  }
  for (const wall of geometry.walls) {
    assert.deepEqual(wall.crop,wallCrops[wall.name],wall.name + ' source rect')
    checkFrame(wall,'decoration')
    assert.deepEqual(wall.originalSize,wall.crop.slice(2))
  }
  const spots = {
    main_city: [0.53,0.29], barracks: [0.41,0.39], academy: [0.62,0.44], farm: [0.55,0.43],
    warehouse: [0.59,0.43], iron_mine: [0.46,0.43], lumber_camp: [0.46,0.45],
    quarry: [0.57,0.49], drill_ground: [0.54,0.45], embassy: [0.42,0.41],
    archery_range: [0.45,0.37], stable: [0.48,0.4], siege_workshop: [0.46,0.4],
    hospital: [0.55,0.42]
  }
  // A dropped tower, a label-only route, or another building underneath cannot
  // substitute for an artwork hit. Test in screen space, then invert the actual
  // UV basis of the frame. The keep has a negative determinant by design.
  const frames = geometry.buildings.flatMap(row => row === gate ? row.towers : [row.iconFrame])
  // Recheck the sampled PNG pixels against the source hit mask. Select
  // candidates by PNG alpha only, so a stale mask fails instead of steering
  // the probe towards points where two inconsistent inputs happen to agree.
  const masks = new Map()
  const artText = readFileSync(path.join(repo, artPath),'utf8')
  const maskRows = /\b([a-z0-9_]+):\s*\{\s*side:\s*(\d+),\s*edges:\s*\[([^\]]+)\]/g
  for (const [,key,side,data] of artText.matchAll(maskRows)) {
    const edges = data.split(',').map(s => s.trim()).filter(Boolean).map(Number)
    assert.ok(!masks.has(key) && edges.length > 0 && edges.length % 2 === 0, key + ' mask pairs')
    masks.set(key, {side:Number(side),edges})
  }
  function checkMask(key, sample) {
    const mask = masks.get(key)
    assert.ok(mask, key + ' hit mask')
    assert.deepEqual([mask.side,mask.side],sourceAudit.images[key].size)
    const [x,y] = sample.pixel, pixel = y*mask.side+x
    const opaque = mask.edges.some((start,i) => i%2 === 0 && pixel >= start && pixel < mask.edges[i+1])
    assert.equal(opaque,sample.alpha >= 220,key + ' mask vs alpha at ' + sample.pixel)
  }
  const samples = new Set()
  const alpha = {}
  const clearFromBuildings = (point, target, margin = 1) => !blockedPoint(point)
    && inside(point,[0,0,...geometry.content],-1)
    && geometry.buildings.every(b => !inside(point,b.plateHit,margin) && !inside(point,b.plate,margin)
      && diamond(b,...point) > 1.02)
    && frames.every(frame => frame === target || !inside(point,frame.bounds,margin))
  async function sampleFrame(key, frame, targets, fullImage = false) {
    const [l,t,w,h] = frame.bounds
    const [[x0,y0],[x1,y1],,[x3,y3]] = frame.corners
    const ux = x1-x0, uy = y1-y0, vx = x3-x0, vy = y3-y0
    const determinant = ux*vy - uy*vx
    assert.ok(Number.isFinite(determinant) && Math.abs(determinant)>1, frame.name + ' degenerate geometry')
    const crop = fullImage ? [0,0,...sourceAudit.images[key].size] : frame.crop
    const [left,top,width,height] = crop
    const points = targets.map(([part,u,v,clear,mode]) => {
      const cx = Math.round(x0+u*ux+v*vx), cy = Math.round(y0+u*uy+v*vy)
      const candidates = []
      const wide = mode === 'mirror' || mode === 'piece'
      const dx = wide || part === 'air' ? Math.ceil(w) : 3
      const dy = wide ? Math.ceil(h) : 3
      for (let y = Math.max(Math.ceil(t+1),cy-dy); y <= Math.min(t+h-1,cy+dy); y++) {
        for (let x = Math.max(Math.ceil(l+1),cx-dx); x <= Math.min(l+w-1,cx+dx); x++) {
          const normalizedX = ((x-x0)*vy - (y-y0)*vx) / determinant
          const normalizedY = ((y-y0)*ux - (x-x0)*uy) / determinant
          if (!(normalizedX > 0 && normalizedX < 1 && normalizedY > 0 && normalizedY < 1)) continue
          const point = [x,y]
          if (!clearFromBuildings(point,frame,mode === 'piece' ? .2 : 1)) continue
          // Prefer stage dispatch for art samples. The tower can have a larger
          // rectangular Grid hit box than its diamond, which is verified below.
          const onGrid = geometry.buildings.some(b => inside(point,b.tile,.1))
          const pixel = [Math.floor(left+normalizedX*width),Math.floor(top+normalizedY*height)]
          const otherX = Math.floor(left+(1-normalizedX)*width)
          candidates.push({point,pixel,otherX,d:(x-cx)**2 + (y-cy)**2, onGrid})
        }
      }
      candidates.sort((a,b) => Number(a.onGrid)-Number(b.onGrid) || a.d-b.d)
      return {part,clear,mirror:mode === 'mirror',candidates:candidates.map(({point,pixel,otherX}) => ({point,pixel,otherX}))}
    })
    const result = await page.evaluate(async ({url,points,key,crop,frameName}) => {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(image,0,0)
      const raster = ctx.getImageData(0,0,canvas.width,canvas.height).data
      const at = (x,y) => raster[(y*canvas.width+x)*4+3]
      const taken = new Set()
      return points.map(({part,clear,mirror,candidates}) => {
        for (const {point,pixel,otherX} of candidates) {
          if (taken.has(point.join())) continue
          const [x,y] = pixel
          const alpha = at(x,y)
          if (clear ? alpha !== 0 : alpha < 220) continue
          const sample = {part,point,pixel,alpha,clear,crop,frame:frameName}
          if (mirror) {
            const otherAlpha = at(otherX,y)
            if (clear ? otherAlpha < 220 : otherAlpha !== 0) continue
            sample.unmirrored = { pixel:[otherX,y], alpha:otherAlpha }
          }
          taken.add(point.join())
          return sample
        }
        throw Error('No independent pixel sample for ' + [key,frameName,part,crop,candidates.length].join(' '))
      })
    }, {url:images.get(key),points,key,crop,frameName:frame.name})
    for (const item of result) {
      assert.ok(item.clear ? item.alpha === 0 : item.alpha >= 220)
      if (key !== 'decoration') {
        checkMask(key,item)
        if (item.unmirrored) checkMask(key,item.unmirrored)
      }
      const id = key + ':' + item.frame + ':' + item.part
      assert.ok(!samples.has(id), 'duplicate pixel ' + id)
      samples.add(id)
    }
    return result
  }
  for (const row of geometry.buildings) {
    if (row === gate) {
      alpha.wall = []
      for (const tower of gate.towers) {
        const west = tower.name === 'GateTowerWest'
        const side = west ? 'west' : 'east'
        const targets = [[side+'-face',west ? .62 : .38,.46,false,'piece'],
          [side+'-air',west ? .15 : .85,.09,true,'piece']]
        alpha.wall.push(...await sampleFrame('wall',tower,targets))
      }
    } else {
      const targets = [['face',...spots[row.type],false],['air',.045,.055,true]]
      if (row.type === 'main_city') targets.push(
        ['body',.50,.28535,false],['turret',.132,.46,false],['battlement',.873,.59,false],['sky',.3,.226,true],
        ['mirror-face',.64,.26,false,'mirror'],['mirror-air',.36,.26,true,'mirror'])
      alpha[row.type] = await sampleFrame(row.type,row.iconFrame,targets,true)
    }
    for (const item of alpha[row.type]) plan(row.type,item.part,item.point,item.clear ? null : row,item)
  }
  writeFileSync(path.join(out,'points.json'),JSON.stringify(alpha,null,2)+'\n')
  if (gate) {
    const previous = { '0,0':[368,319], '5,5':[780,500] }[gate.grid.join()]
    assert.ok(previous,'missing historical anchor for wall at ' + gate.grid)
    const oldSite = workPoint(...previous).map(Math.round)
    assert.ok(clearFromBuildings(oldSite,null,0),'old site now blocked ' + oldSite)
    plan('wall','old-site',oldSite,null)
  }
  const empty = geometry.footprintRects.filter(f => !geometry.buildings.some(b => b.grid.join() === f.grid.join()))
    .map(f => [Math.round((f.corners[0][0]+f.corners[2][0])/2),Math.round((f.corners[0][1]+f.corners[2][1])/2)])
    .filter(([x,y]) => x>180 && x<780 && y>95 && y<geometry.content[1]-84 && clearFromBuildings([x,y],null)
      && !geometry.buildings.some(b => inside([x,y],b.tile,1)))
  assert.ok(empty.length)
  plan('empty','plot',empty[0],null)
  for (const wall of geometry.walls) {
    const [item] = await sampleFrame('decoration',wall,[['decoration',.5,.5,false,'piece']])
    plan(wall.name,'decoration',item.point,null,item)
  }
  for (const row of geometry.buildings) {
    plan(row.type,'base',[row.world[0],viewportHeight-row.world[1]],row)
    const [x,y,w,h] = row.plate
    plan(row.type,'plate',[x+w/2,y+h/2],row)
  }
  // Predict the recipient from geometry and paint order. Grid rectangles also
  // receive transparent taps outside their diamond. Only the production touch
  // path decides whether a building is selected there.
  function dispatchTarget(rows, observed) {
    const label = rows.find(row => inside(observed,row.plateHit))
    if (label) return label.node.replace('Grid-','LabelAnchor-')
    const grids = rows.filter(row => inside(observed,row.tile)).sort((a,b) => b.drawOrder-a.drawOrder)
    return grids[0]?.node ?? 'CityStage'
  }
  const clicks = []
  for (const {type, part, point, expected, sample} of cases) {
    const dismissal = clicks.length ? await openCity() : offline
    const before = await readSceneState()
    const fresh = await readGeometry()
    assert.equal(before.selectedId, null)
    assert.equal(before.buildMode, false)
    assert.equal(fresh.zoom, geometry.zoom)
    assert.equal(fresh.viewAdjusted, false)
    assert.deepEqual(fresh.buildings, geometry.buildings)
    assert.deepEqual(fresh.walls, geometry.walls)
    assert.deepEqual(fresh.footprintRects, geometry.footprintRects)
    assert.deepEqual(before.tiles, state.tiles)
    assert.equal(before.zoom, state.zoom)
    assert.equal(before.referenceStage, true)
    const diamonds = fresh.buildings.filter(b => diamond(b, ...point) <= 1).map(b=>b.type)
    const plates = fresh.buildings.filter(b => {
      const [l,t,w,h] = b.plate
      return point[0]>=l && point[0]<=l+w && point[1]>=t && point[1]<=t+h
    }).map(b=>b.type)
    if (part === 'base') assert.deepEqual(diamonds,[type])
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
    const observed = dispatched ? [dispatched.ui[0], viewportHeight - dispatched.ui[1]] : null
    const expectedNode = observed && dispatchTarget(fresh.buildings,observed)
    const actualDiamonds = observed ? fresh.buildings.filter(b => diamond(b,...observed) <= 1).map(b => b.type) : []
    const actualPlates = observed ? fresh.buildings.filter(b => inside(observed,b.plateHit)).map(b => b.type) : []
    const isArt = Boolean(sample)
    const precise = observed && observed.every((v,i) => Number.isFinite(v) && Math.abs(v-point[i]) <= (isArt ? 0 : 1.001))
    const routed = event.frame > preflight.frame && event.targets.length === 1 && dispatched.node === expectedNode
    let isolated = actualDiamonds.length === 0 && actualPlates.length === 0
    if (part === 'base') isolated = actualDiamonds.length === 1 && actualDiamonds[0] === type
      && expectedNode === expected.node && !actualPlates.length
    if (part === 'plate') isolated = actualPlates.length === 1 && actualPlates[0] === type
      && expectedNode === expected.node.replace('Grid-','LabelAnchor-')
    if (part === 'decoration' || part === 'plot' || part === 'old-site') isolated &&= expectedNode === 'CityStage'
    const selected = expected ? after.selectedId === expected.id && after.visible && after.title.includes(expected.name)
      : after.selectedId === null && !after.visible
    const ok = Boolean(precise && routed && isolated && selected && !after.buildMode && !after.viewAdjusted
      && after.zoom === before.zoom)
    const result = { type, part, expected:expected?.id ?? null, dismissal, preflight, event,
      before:before.selectedId, zoom:before.zoom, observed, actualDiamonds, diamonds, plates, point, actual, after,
      sample, actualPlates, expectedNode, precise, routed, isolated, selected, ok }
    clicks.push(result)
    writeFileSync(path.join(out, 'clicks.json'), JSON.stringify(clicks,null,2)+'\n')
    if (!ok || type === 'main_city' && ['body','mirror-face'].includes(part)
        || type === 'barracks' && part === 'face' || type === 'wall' && expected) {
      await page.screenshot({path:path.join(out, (ok ? 'hit-' : 'fail-') + type + '-' + part + '.png')})
    }
  }
  // Four probes per building, six extra for the keep, three extra for the
  // gate (two extra tower samples and the old site), empty plot and four walls.
  assert.equal(clicks.length, geometry.buildings.length * 4 + 6 + (gate ? 3 : 0) + 1 + 4)
  assert.equal(clicks.filter(click => click.expected !== null).length, geometry.buildings.length * 3 + 4 + (gate ? 1 : 0))
  assert.equal(samples.size,geometry.buildings.length * 2 + 6 + (gate ? 2 : 0) + 4)
  assert.deepEqual(clicks.filter(row => !row.ok).map(r => [r.type,r.part,r.expectedNode,r.event.targets,r.after.selectedId]), [])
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
  const report = { task: 'CITY-ART-04 A16 #2807 mirrored keep and gate click boundaries',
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
