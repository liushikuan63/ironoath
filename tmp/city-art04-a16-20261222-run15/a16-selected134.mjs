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
  await page.waitForFunction(() => {
    const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    const view = find(window.cc.director.getScene())?.getComponent('CityPanelView')
    const tiles = view.gridTiles.filter(t=>t.icon.activeInHierarchy)
    return tiles.length===view.resp.buildings.length && tiles.every(t=>t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture || t.icon.children.some(n=>n.getComponent('cc.Sprite')?.spriteFrame?.texture))
  },null,{timeout:9000})
  await settleTwoFrames()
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
  if (offline) {
    await page.screenshot({ path: path.join(out, 'before-dismiss.png') })
    await page.mouse.click(offline.x, offline.y)
    await page.waitForFunction(() => {
      const shown = node => node.activeInHierarchy && (node.name === 'OfflineReport' || node.children.some(shown))
      return !shown(window.cc.director.getScene())
    }, null, { timeout: 4000 })
    await settleTwoFrames()
  }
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
      return {id:row.id, type:row.configId, grid:[row.gridX,row.gridY], tile:bounds(t.node),icon:bounds(t.icon),plate:bounds(t.nameplate), label:bounds(t.nameLabel.node), fs:t.nameLabel.fontSize*t.nameLabel.node.worldScale.x, name:t.nameLabel.string,world:[t.node.worldPosition.x,t.node.worldPosition.y],raw:t.icon._components.map(c=>c.__classname__),level:t.levelLabel.string,active:t.nameplate.activeInHierarchy,texture:Boolean(t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture),children:t.icon.children.map(n=>n.name)}
    })
    const hud=[]
    const inspect = n => {
      if(!n.activeInHierarchy) return
      if(/(ResourcePlate|Button|Zone|Plate$|Terrain|Backdrop|Stage|Ground|Wall|CityBackground|Gate|NavBar)/.test(n.name)&&!/^Grid/.test(n.name)) hud.push([n.name,bounds(n)])
      n.children.forEach(inspect)
    }
    inspect(cc.director.getScene())
    return {viewport:[innerWidth, innerHeight], dpr:devicePixelRatio, canvas:[cc.game.canvas.width,cc.game.canvas.height], content:[view.contentWidth,view.contentHeight], zoom:view.zoom,viewAdjusted:view.viewAdjusted, buildings,hud}
  })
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
  const clickTarget = process.env.CITY_CLICK_TYPE || 'lumber_camp'
  const part = process.env.CITY_CLICK_PART || 'plate'
  const target = geometry.buildings.find(b => b.type === clickTarget)
  assert.ok(target && target.active && target.texture, 'missing clickable building ' + clickTarget)
  assert.equal(state.selectedId, null, 'selection must start empty')
  const [left, top, width, height] = target.plate
  const point = part === 'plate' ? [left + width / 2, top + height / 2] : [target.world[0], geometry.content[1] - target.world[1]]
  const actual = await page.evaluate(([x, y]) => {
    const cc = window.cc
    const rect = cc.game.canvas.getBoundingClientRect(), size = cc.view.getVisibleSize()
    return [rect.left + x * rect.width / size.width, rect.top + y * rect.height / size.height]
  }, point)
  await page.mouse.click(...actual)
  await settleTwoFrames()
  const after = await page.evaluate(() => {
    const find = n => n.name === 'city' ? n : n.children.map(find).find(Boolean)
    const view = find(window.cc.director.getScene()).getComponent('CityPanelView')
    return { selectedId: view.selectedId, title: view.selectedTitle.string, visible: view.selectedTitle.node.activeInHierarchy,
      zoom: view.zoom, buildMode: view.buildMode, viewAdjusted: view.viewAdjusted }
  })
  const click = { type: clickTarget, part, expected: target.id, before: state.selectedId, actual, after }
  writeFileSync(path.join(out, 'click.json'), JSON.stringify(click, null, 2))
  await page.screenshot({path: path.join(out, 'after-click.png')})
  assert.equal(after.selectedId, target.id, JSON.stringify(click))
  assert.ok(after.visible && after.title.includes(target.name) && !after.buildMode && !after.viewAdjusted, JSON.stringify(click))
  const snapshots = []
  async function inspectCamera(phase) {
    const shot = await page.evaluate(() => {
      const cc = window.cc
      const find = n => n.name === 'city' ? n : n.children.map(find).find(Boolean)
      const v = find(cc.director.getScene()).getComponent('CityPanelView')
      const css = cc.game.canvas.getBoundingClientRect()
      const size = cc.view.getVisibleSize()
      const rect = n => {
        const ui = n.getComponent('cc.UITransform')
        const x = n.worldPosition.x - ui.width * ui.anchorX * n.worldScale.x
        const y = size.height - n.worldPosition.y - ui.height * (1-ui.anchorY) * n.worldScale.y
        return {x,y,r:x+ui.width*n.worldScale.x,b:y+ui.height*n.worldScale.y}
      }
      const row = v.resp.buildings.find(b => b.id === v.selectedId)
      const tile = v.gridTiles.find(t=>row.gridX===t.plate.gridX && row.gridY===t.plate.gridY)
      const home = v.card.children.find(n=>n.children.some(c=>c.getComponent('cc.Label')?.string==='回主堡'))
      return { id:v.selectedId, zoom:v.zoom, adjusted:v.viewAdjusted, title:v.selectedTitle.string,
        offset:v.stage.position.y, focus:v.focusY, scaleY:css.height/size.height, plate:rect(tile.nameplate),
        label:[tile.nameLabel.string, tile.levelLabel.string], icon:rect(tile.icon), bar:rect(v.selectionBar),
        terrain:rect(v.stage.getChildByName('CityReferenceScene')), home: home ? rect(home) : null }
    })
    const expected = phase === 'home' ? geometry.buildings.find(b => b.type === 'main_city') : target
    assert.equal(shot.id, expected.id)
    assert.deepEqual(shot.label, [expected.name, expected.level])
    assert.equal(shot.title, expected.name+' Lv'+Number.parseInt(expected.level,10))
    snapshots.push({phase, ...shot})
    writeFileSync(path.join(out,'gesture.json'),JSON.stringify(snapshots,null,2))
    await page.screenshot({path:path.join(out,phase+'.png')})
    return shot
  }
  const start = await inspectCamera('selected')
  assert.ok(start.plate.b <= start.bar.y, 'plate clipped under detail panel '+ JSON.stringify(start))
  assert.ok(start.terrain.b >= start.bar.y, 'terrain edge exposed '+JSON.stringify(start))
  const pointer = [actual[0], (start.plate.b + start.plate.y) / 2]
  await page.mouse.move(...pointer)
  await page.mouse.down()
  await page.mouse.move(pointer[0],pointer[1]+4)
  await page.mouse.up()
  await settleTwoFrames()
  const moved = await inspectCamera('drag')
  assert.equal(moved.id, target.id)
  assert.equal(moved.adjusted,true)
  assert.ok(Math.abs(moved.offset-start.offset+4/start.scaleY) < 0.05, 'drag mismatch ' + JSON.stringify(moved))
  await page.waitForTimeout(1250)
  const settled=await inspectCamera('refresh')
  assert.ok(Math.abs(settled.offset-moved.offset)<0.05 && settled.id===moved.id)
  await page.mouse.wheel(0,-120)
  await settleTwoFrames()
  const zoomed=await inspectCamera('zoomed')
  assert.ok(zoomed.zoom>settled.zoom && zoomed.id===target.id)
  const button=zoomed.home
  assert.ok(button, 'home control missing')
  await page.mouse.click((button.x+button.r)/2,(button.y+button.b)/2)
  await settleTwoFrames()
  const home=await inspectCamera('home')
  assert.equal(home.id,geometry.buildings.find(x=>x.type==='main_city').id)
  assert.equal(home.adjusted,false)
  assert.equal(home.zoom,geometry.zoom)
  const main = geometry.buildings.find(b=>b.type==='main_city')
  const [keepLeft,keepTop,keepWidth,keepHeight] = main.icon
  assert.ok(Math.abs(home.icon.x-keepLeft) < .01 && Math.abs(home.icon.y-keepTop) < .01)
  assert.ok(Math.abs(home.icon.r-keepLeft-keepWidth) < .01 && Math.abs(home.icon.b-keepTop-keepHeight) < .01)
  assert.ok(home.icon.y>=0 && home.icon.b<=home.bar.y && home.plate.b<=home.bar.y)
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
  const report = { task: 'CITY-ART-03 A16 visible layout verification',
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, wrapperExitCode: Number(process.env.CITY_WRAPPER_EXIT),
      cocosRawExitCode: Number(process.env.CITY_COCOS_EXIT), missingOrInvalidCount: 0, profilerDisabled: true },
    viewport: { width: 960, height: Number(process.env.CITY_H), deviceScaleFactor: 1 },
    fixture: { id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      sourceHttpStatus: { playerInit: input.playerInitHttpStatus ?? input.expectedAndAssertedHttpStatus, builds: input.buildHttpStatuses ?? input.history?.map(() => input.expectedAndAssertedHttpStatus) ?? [],
        finalCityList: input.finalCityListHttpStatus ?? input.expectedAndAssertedHttpStatus },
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
