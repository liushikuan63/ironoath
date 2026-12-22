import assert from 'node:assert/strict'

// Start on the released 14-building city, after closing the original-site picker.
export async function checkSites(page, settleTwoFrames, height) {
  await settleTwoFrames()
  const probe = await page.evaluateHandle(() => {
    const find = (node, name) => {
      if (node?.name === name) return node
      for (const child of node?.children ?? []) {
        const hit = find(child, name)
        if (hit) return hit
      }
    }
    const v = find(window.cc.director.getScene(), 'city').getComponent('CityPanelView')
    const canvas = document.querySelector('#GameCanvas') ?? document.querySelector('canvas')
    const transform = node => node.getComponent('cc.UITransform')
    const world = (node, x, y) => transform(node).convertToWorldSpaceAR(new window.cc.Vec3(x, y, 0))
    const screen = point => {
      const rect = canvas.getBoundingClientRect()
      return [rect.left + point.x * rect.width / v.contentWidth,
        rect.bottom - point.y * rect.height / v.contentHeight]
    }
    const center = node => {
      if (!node?.activeInHierarchy) return null
      const box = transform(node)
      return screen(world(node, (0.5 - box.anchorX) * box.width, (0.5 - box.anchorY) * box.height))
    }
    const inside = (node, point, margin = 0) => {
      if (!node?.activeInHierarchy) return false
      const box = transform(node)
      const { x, y } = box.convertToNodeSpaceAR(point)
      return x >= -box.anchorX * box.width + margin && x <= (1 - box.anchorX) * box.width - margin
        && y >= -box.anchorY * box.height + margin && y <= (1 - box.anchorY) * box.height - margin
    }
    const occupied = (x, y) => v.resp.buildings.some(row => row.gridX === x && row.gridY === y)
    const calls = []
    const original = v.openBuildPicker
    const descriptor = Object.getOwnPropertyDescriptor(v, 'openBuildPicker')
    if (typeof original !== 'function') throw new Error('CityPanelView.openBuildPicker unavailable')
    function recordPicker(...args) {
      calls.push(args.slice(0, 2))
      return Reflect.apply(original, this, args)
    }
    v.openBuildPicker = recordPicker
    return {
      read() {
        const button = find(v.selectionBar, 'DetailBuildButton')
        return {
          size: [v.contentWidth, v.contentHeight], zoom: v.zoom,
          count: v.resp.buildings.length, released: !occupied(2, 0), used: v.resp.queues.used,
          mode: v.buildMode, selected: v.selectedId, bar: v.selectionBar.activeInHierarchy,
          expanded: v.selectionBarBackground.activeInHierarchy,
          modal: v.buildPicker.node.activeInHierarchy, cancel: center(find(v.buildPicker.node, 'ChoiceCancel')),
          build: center(button), caption: button?.getChildByName('Caption')?.getComponent('cc.Label')?.string,
          calls: calls.slice(),
        }
      },
      points() {
        const bar = v.selectionBarBackground
        const tileAt = (x, y) => v.gridTiles.find(t => t.plate.gridX === x && t.plate.gridY === y)
        const targets = [
          [[3, 4], [4, 4]], [[5, 2], [2, 3]], [[1, 3], [0, 4]], [[1, 4], [2, 5]],
        ].map(([grid, neighbor]) => {
          const point = world(tileAt(...grid).node, 0, -10)
          const at = screen(point)
          return { grid, neighbor, local: [0, -10], at, occupied: occupied(...grid),
            overlap: inside(tileAt(...neighbor).node, point), underBar: inside(bar, point) }
        })
        // Right-hand blank area, clear of the action cluster, text and zoom buttons.
        const controls = v.selectionBar.children.filter(n => n.name.endsWith('Button'))
        const blanks = v.gridTiles.flatMap(({ plate, node }) => {
          const grid = [plate.gridX, plate.gridY]
          if (occupied(...grid)) return []
          const point = world(node, 0, 0)
          if (!inside(bar, point, 5) || controls.some(n => inside(n, point, -3))) return []
          if (point.x < 0.64 * v.contentWidth || point.x > 0.88 * v.contentWidth) return []
          return [{ grid, at: screen(point) }]
        })
        return { targets, blank: blanks.find(b => b.grid[0] === 5 && b.grid[1] === 0) ?? blanks[0] }
      },
      restore() {
        if (v.openBuildPicker !== recordPicker) throw new Error('Picker method changed during site probe')
        if (descriptor) Object.defineProperty(v, 'openBuildPicker', descriptor)
        else delete v.openBuildPicker
      },
    }
  })
  const read = () => probe.evaluate(p => p.read())
  const click = async (at, label) => {
    assert.ok(at && at[0] >= 0 && at[0] < 960 && at[1] >= 0 && at[1] < height,
      label + ' outside viewport: ' + JSON.stringify(at))
    await page.mouse.click(...at)
    await settleTwoFrames()
    return read()
  }
  const assertIdle = state => {
    assert.deepEqual([state.count, state.released, state.used, state.mode, state.selected,
      state.bar, state.modal, state.caption], [14, true, 0, false, null, true, false, '建造'])
  }
  const enter = async idle => {
    assertIdle(idle)
    const choosing = await click(idle.build, '建造')
    assert.deepEqual([choosing.mode, choosing.selected, choosing.bar, choosing.expanded,
      choosing.modal, choosing.caption, choosing.calls], [true, null, true, true, false, '取消建造', idle.calls])
    return choosing
  }
  try {
    const initial = await read()
    assert.deepEqual(initial.size, [960, Number(height)])
    let choosing = await enter(initial)
    const { targets, blank } = await probe.evaluate(p => p.points())
    assert.ok(blank, 'Missing empty grid center behind the expanded bar')
    const afterBlank = await click(blank.at, 'SelectionBarBackground')
    assert.deepEqual(afterBlank, choosing, 'Click through the expanded bar at ' + JSON.stringify(blank))
    const sites = []
    const covered = []
    let idle
    for (const target of targets) {
      assert.equal(target.occupied, false, 'Expected empty grid ' + target.grid)
      if (target.underBar) {
        covered.push(target)
        continue
      }
      if (idle) choosing = await enter(idle)
      const picker = await click(target.at, 'grid ' + target.grid)
      assert.deepEqual(picker.calls, [...choosing.calls, target.grid], JSON.stringify({ target, picker }))
      assert.deepEqual([picker.modal, picker.bar, picker.selected], [true, false, null])
      idle = await click(picker.cancel, 'ChoiceCancel')
      assertIdle(idle)
      assert.deepEqual(idle.calls, picker.calls)
      sites.push({ ...target, actual: picker.calls.at(-1), modal: picker.modal, cancel: picker.cancel,
        restored: !idle.mode && !idle.modal && idle.bar })
    }
    assert.deepEqual(sites[0]?.grid, [3, 4], 'Required (3,4) site not exercised')
    return { height: Number(height), initial, hud: { ...blank, after: afterBlank }, sites, covered, final: idle }
  } finally {
    try {
      await probe.evaluate(p => p.restore())
    } finally {
      await probe.dispose()
    }
  }
}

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
const variant = 'north-legacy-unfinished'
assert.equal(fileHash(fixturePath),'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2')
const initialFile = path.join(repo,'tmp/city-art02-new-account-20261214-run06/new-account-http-fixture.actual.json')
assert.equal(fileHash(initialFile),'f31f9b08ddc4ebf8d5af145ef8bfc8ec033bc88f0bb769a8bf6e20205196c77e')
const buildOption = JSON.parse(readFileSync(initialFile,'utf8')).cityListResponse.data.buildOptions.find(b => b.configId === 'lumber_camp')
const site = city.buildings.find(b=>b.configId === 'lumber_camp')
assert.deepEqual([site.gridX,site.gridY,site.level,site.status,city.buildOptions.length], [2,0,1,'IDLE',0])
const northBuild = input.history.find(entry => entry.request.configId === site.configId).response
assert.equal(input.expectedAndAssertedHttpStatus, 200)
assert.equal(input.playerInitResponse.code, 0)
assert.equal(input.cityListResponse.code, 0)
assert.equal(northBuild.code, 0)
assert.equal(city.serverNow, now)
assert.equal(city.buildings.length, 15)
assert.equal(buildOption.name, '伐木场')
const durationSeconds = (northBuild.data.finishAt - northBuild.serverNow) / 1000
assert.deepEqual([northBuild.data.buildingId, northBuild.data.level, northBuild.data.cost,
  northBuild.data.powerDelta, durationSeconds], [site.id, 1, [{ type: 'STONE', amount: 400 }], 4, 20])
const upgradeReceipt = { ...northBuild.data, finishAt: now + durationSeconds * 1000 }
const stoneCost = upgradeReceipt.cost[0].amount
const stoneRefund = Math.floor(stoneCost * 0.60) // city_rule_cancel_refund_ratio, fixed north fixture
const cancelReceipt = { buildingId: site.id, refund: [{ type: 'STONE', amount: stoneRefund }] }
const resourceConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/resource.json'), 'utf8')).rows
const buildingConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/building.json'), 'utf8')).rows
const buildingsById = new Map(buildingConfig.map(cfg => [cfg.id, cfg]))
const producers = new Map(buildingConfig.filter(cfg => cfg.outputResource).map(cfg => [cfg.outputResource, cfg]))
const otherBuildings = structuredClone(city.buildings.filter(row => row !== site))
assert.ok(otherBuildings.every(row => row.status === 'IDLE' && row.level > 0))
assert.deepEqual(city.queues, { used: 0, available: 1, max: 3 })
assert.deepEqual([city.resources.WOOD.perHour, city.resources.STONE.current], [320, 11022])
site.level = 0
const originalSite = structuredClone(site)
city.resources.WOOD.perHour = resourceConfig.find(row => row.id === 'WOOD').basePerHour
assert.equal(city.resources.WOOD.perHour, 200)
const actions = []
const phases = []
const refreshes = []
const requestIds = new Set()

// The login snapshot predates the final embassy settlement. Recompute from completed levels.
// This fixed north account has no troops, heroes, tech or equipment contributing to power.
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
  // The north sequence has accrued income but never performed a manual collection.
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
      // All three completed production buildings on this fixture are Lv1.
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
const guideConfig = JSON.parse(readFileSync(path.join(repo, 'contract/config/guide.json'), 'utf8'))
const guideRow = guideConfig.rows[0]
const guideResponse = { steps: guideConfig.rows.map(row => ({ id: row.id, name: row.name, stepIndex: row.stepIndex,
  trigger: row.trigger, panelKey: row.panelKey, highlightPath: row.highlightPath,
  maskArea: row.maskArea, text: row.text, skippable: row.skippable })),
  version: String(guideConfig.version), nextStepIndex: guideRow.stepIndex, applies: true, serverNow: now }
const initData = structuredClone(input.playerInitResponse.data)
delete initData.authToken // The test harness scrubs auth tokens from persisted evidence; the local UI fixture does not require one.
initData.resources = structuredClone(city.resources)
initData.power = powerDetail().power
const deviceId = input.deviceId
const traceId = `city-art02-midgame-${String(input.playerId).slice(-8)}`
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
    const validId = typeof body?.requestId === 'string' && body.requestId.trim().length > 0
      && body.requestId.length >= 8 && body.requestId.length <= 64 && !requestIds.has(body.requestId)
    if (request.method() === 'POST' && url.pathname === '/city/upgrade' && actions.length === 0 && validId
        && body.configId === site.configId && body.gridX === null && body.gridY === null && Object.keys(body).length === 4) {
      requestIds.add(body.requestId)
      actions.push({ path: url.pathname, configId: body.configId, gridX: body.gridX, gridY: body.gridY, requestIdPresent: true })
      Object.assign(site, { status: 'UPGRADING', startedAt: now, finishAt: upgradeReceipt.finishAt,
        totalSeconds: durationSeconds, remainingSeconds: durationSeconds, progress: 0 })
      city.queues.used = 1
      city.resources.STONE.current -= stoneCost
      return route.fulfill({ status: 200, json: envelope(upgradeReceipt) })
    }
    if (request.method() === 'POST' && url.pathname === '/city/cancel' && actions.length === 1 && validId
        && body.buildingId === site.id && Object.keys(body).length === 2) {
      requestIds.add(body.requestId)
      actions.push({ path: url.pathname, buildingId: body.buildingId, requestIdPresent: true })
      city.buildings = city.buildings.filter(row => row !== site)
      city.buildOptions.push(buildOption)
      city.queues.used = 0
      city.resources.STONE.current += stoneRefund
      return route.fulfill({ status: 200, json: envelope(cancelReceipt) })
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
      return tiles.length===view.resp.buildings.length-1 && tiles.every(t=>t.icon.getComponent('cc.Sprite')?.spriteFrame?.texture || t.icon.children.some(n=>n.getComponent('cc.Sprite')?.spriteFrame?.texture))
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
  await openCity()
  async function readPhase(phase) {
    await settleTwoFrames()
    const snap=await page.evaluate(({x,y})=>{
      const find=(node,n)=>node?.name===n?node:node?.children?.map(c=>find(c,n)).find(Boolean)
      const v=find(window.cc.director.getScene(),'city').getComponent('CityPanelView')
      const t=v.gridTiles.find(t=>t.plate.gridX===x && t.plate.gridY===y)
      const row=v.resp.buildings.find(b=>b.gridX===x && b.gridY===y)
      const visible=[...v.gridTiles].filter(t=>t.nameplate.activeInHierarchy).map(t=>{
        const box=t.nameplate.getComponent('cc.UITransform')
        const w=box.width*t.nameplate.worldScale.x, h=box.height*t.nameplate.worldScale.y
        const dx=Math.abs(t.nameplate.worldPosition.x-v.gridTiles.find(r=>r.plate.gridX===x && r.plate.gridY===y).node.worldPosition.x)
        const dy=Math.abs(t.nameplate.worldPosition.y-v.gridTiles.find(r=>r.plate.gridX===x && r.plate.gridY===y).node.worldPosition.y)
        return {name:t.nameLabel.string,dx:dx-w/2,dy:dy-h/2}
      }).filter(k=>k.dx<1 && k.dy<1)
      const center=n=>[n.worldPosition.x, v.contentHeight-n.worldPosition.y]
      const button=key=>{
        const n=find(v.selectionBar,'Detail'+key+'Button')
        return n.activeInHierarchy?{text:n.getChildByName('Caption').getComponent('cc.Label').string,at:center(n)}:null
      }
      const overlay = v.buildPicker
      const cancel = overlay.node.getChildByName('ChoiceCancel')
      const picker = {
        open: overlay.node.activeInHierarchy,
        scrim: overlay.node.getChildByName('ChoiceScrim')?.activeInHierarchy ?? null,
        ids: overlay.options.map(option => option.id),
        rows: overlay.optionNodes.map(node => node.activeInHierarchy),
        firstTitle: overlay.optionTitleLabels[0].string,
        titleVisible: overlay.optionTitleLabels[0].node.activeInHierarchy,
        pageLabel: overlay.pageLabel.string,
        pageVisible: overlay.pageLabel.node.activeInHierarchy,
        cancel: cancel?.activeInHierarchy ? center(cancel) : null,
      }
      const message = v.messageLabel?.node.activeInHierarchy ? v.messageLabel.string : null
      const stone = v.resp.resources.STONE.current
      const woodRate = v.resp.resources.WOOD.perHour
      return { picker, message, stone, woodRate, bar: v.selectionBar.activeInHierarchy,
        visible,mode:v.buildMode,modal:!v.selectionBar.activeInHierarchy,id:row?.id??null,level:row?.level??null,status:row?.status??null,selected:v.selectedId,
        title:v.selectedTitle.string,description:v.selectedStatus.string,zoom:v.zoom,adjusted:v.viewAdjusted,
        icon:t.icon.activeInHierarchy,tag:t.nameplate.activeInHierarchy,label:[t.nameLabel.string,t.levelLabel.string],
        at:center(t.node),plate:center(t.nameplate),upgrade:button('Upgrade'),cancel:button('Cancel'),build:button('Build'),
        buildOptions:v.resp.buildOptions.map(o=>o.configId),occupied:v.resp.buildings.length,used:v.resp.queues.used}
    },{x:site.gridX,y:site.gridY})
    const pathName=path.join(out,phase+'.png')
    await page.screenshot({path:pathName})
    phases.push({phase,...snap,sha256:fileHash(pathName),actions:actions.length})
    writeFileSync(path.join(out,'legacy.json'),JSON.stringify({originalSite,phases,actions,refreshes},null,2)+'\n')
    return snap
  }
  async function tapAndRefresh(point, endpoint) {
    const cancelled = endpoint === '/city/cancel'
    const paths = [endpoint, '/city/list', '/city/harvest-learning',
      cancelled ? '/resource/detail' : '/player/power', '/social/reddot']
    const sequence = paths.map((path, index) => ({ method: index === 0 ? 'POST' : 'GET', path }))
    const start = requests.length
    const pending = sequence.map(({ method, path }) => page.waitForResponse(response =>
      response.request().method() === method && new URL(response.url()).pathname === path, { timeout: 9000 }))
    const responses = await Promise.all([...pending, page.mouse.click(...point)])
    const received = requests.slice(start).filter(request => paths.includes(request.path))
    assert.deepEqual(received, sequence)
    const [receipt, list, harvest, detail, reddot] = await Promise.all(responses.slice(0, paths.length).map(async (response, index) => {
      assert.equal(response.status(), 200, paths[index])
      const payload = await response.json()
      assert.equal(payload.code, 0, paths[index])
      assert.equal(payload.serverNow, now, paths[index])
      assert.ok(payload.data, paths[index])
      return payload.data
    }))
    refreshes.push({ endpoint, received, receipt, stone: list.resources.STONE.current,
      woodRate: list.resources.WOOD.perHour, queues: list.queues, harvest, detail, reddot })
    assert.deepEqual(list.queues, { used: cancelled ? 0 : 1, available: 1, max: 3 })
    assert.deepEqual(list.buildings.filter(row => row.id !== site.id), otherBuildings)
    assert.deepEqual(list.buildOptions, cancelled ? [buildOption] : [])
    assert.equal(list.resources.WOOD.perHour, 200)
    assert.equal(list.resources.STONE.current, cancelled ? 10862 : 10622)
    assert.equal(list.serverNow, now)
    assert.equal(harvest.resources.length, 6)
    assert.equal(harvest.resources.find(row => row.type === 'WOOD').collectableBuildingId, null)
    assert.deepEqual([harvest.requiredMainLevel, harvest.collectAllUnlocked], [12, false])
    assert.deepEqual(reddot, { nodes: [], leafCount: 0, serverNow: now })
    assert.equal(detail.serverNow, now)
    if (cancelled) {
      assert.deepEqual(receipt, { buildingId: site.id, refund: [{ type: 'STONE', amount: 240 }] })
      assert.deepEqual(list.buildings, otherBuildings)
      assert.deepEqual(detail.resources.map(row => row.type).sort(), Object.keys(list.resources).sort())
      for (const { type, breakdown, full, ...snapshot } of detail.resources) {
        assert.deepEqual(snapshot, list.resources[type])
        assert.equal(full, snapshot.current >= snapshot.cap)
        assert.equal(breakdown.reduce((total, row) => total + row.amount, 0), snapshot.perHour, type)
      }
    } else {
      assert.deepEqual(receipt, { buildingId: site.id, level: 1, finishAt: now + 20000,
        cost: [{ type: 'STONE', amount: 400 }], powerDelta: 4 })
      assert.equal(list.buildings.length, 15)
      assert.deepEqual(list.buildings.find(row => row.id === site.id), { ...originalSite, status: 'UPGRADING',
        startedAt: now, finishAt: receipt.finishAt, remainingSeconds: 20, totalSeconds: 20, progress: 0 })
      assert.deepEqual(detail, { power: { displayPower: 294, matchPower: 72, peakPower: 90 }, currentMatchPower: 0,
        peakMemoryFloor: 72, breakdown: { building: 294, troops: 0, heroes: 0, tech: 0, equipment: 0 }, serverNow: now })
    }
    await page.waitForFunction(({id,cancelled})=>{
      const find=node=>node?.name==='city'?node:node?.children?.map(find).find(Boolean)
      const v=find(window.cc.director.getScene()).getComponent('CityPanelView')
      const row=v.resp.buildings.find(b=>b.id===id)
      return cancelled ? !row : row?.status==='UPGRADING'
    },{id:site.id,cancelled},{timeout:7000})
  }
  const first=await readPhase('pending')
  screenshot={path:'pending.png',sha256:phases[0].sha256}
  assert.deepEqual([first.id,first.selected,first.icon,first.tag,first.buildOptions,first.label],[site.id,null,false,true,[],['伐木场','待建']])
  assert.deepEqual([first.stone, first.woodRate, first.used], [11022, 200, 0])
  await page.mouse.click(...first.at)
  const base=await readPhase('base')
  assert.equal(base.selected,site.id)
  await openCity()
  await page.mouse.click(...first.plate)
  const selected=await readPhase('selected')
  assert.deepEqual([selected.selected,selected.description,selected.upgrade?.text,actions.length],[site.id,'原址待建','续建',0])
  await tapAndRefresh(selected.upgrade.at,'/city/upgrade')
  const active=await readPhase('active')
  assert.deepEqual(actions,[{path:'/city/upgrade',configId:site.configId,gridX:null,gridY:null,requestIdPresent:true}])
  assert.deepEqual([active.id,active.icon,active.selected,active.cancel?.text,active.used],[site.id,true,site.id,'取消',1])
  assert.deepEqual([active.level, active.status, active.stone, active.woodRate], [0, 'UPGRADING', 10622, 200])
  await tapAndRefresh(active.cancel.at,'/city/cancel')
  const empty=await readPhase('released')
  assert.deepEqual(actions[1],{path:'/city/cancel',buildingId:site.id,requestIdPresent:true})
  assert.deepEqual([empty.id,empty.icon,empty.tag,empty.selected,empty.build?.text,empty.buildOptions,empty.used],[null,false,false,null,'建造',['lumber_camp'],0])
  assert.deepEqual([empty.stone, empty.woodRate, empty.message], [10862, 200, '已取消建造 · 退回 石料 +240'])
  await page.mouse.click(...empty.build.at)
  const choosing=await readPhase('choosing')
  assert.ok(choosing.mode && !choosing.modal)
  await page.mouse.click(...choosing.at)
  const picker=await readPhase('picker')
  assert.equal(picker.selected,null)
  assert.deepEqual(choosing.visible,[])
  assert.equal(picker.modal,true)
  assert.equal(actions.length,2)
  assert.ok(picker.mode && !picker.bar && picker.picker.open && picker.picker.scrim)
  assert.deepEqual(picker.picker.ids, ['lumber_camp'])
  assert.deepEqual(picker.picker.rows, [true, false, false, false])
  assert.equal(picker.picker.firstTitle, '伐木场')
  assert.equal(picker.picker.pageLabel, '1 个可选项')
  assert.ok(picker.picker.titleVisible && picker.picker.pageVisible && picker.picker.cancel)
  await page.mouse.click(...picker.picker.cancel)
  const restored = await readPhase('restored')
  assert.deepEqual([restored.mode, restored.modal, restored.bar, restored.selected, restored.build?.text],
    [false, false, true, null, '建造'])
  assert.deepEqual([restored.picker.open, restored.picker.scrim, restored.picker.ids, restored.picker.cancel],
    [false, false, [], null])
  assert.ok(restored.picker.rows.every(active => !active))
  assert.deepEqual([restored.id, restored.icon, restored.tag, restored.occupied, restored.used, restored.buildOptions],
    [null, false, false, 14, 0, ['lumber_camp']])
  assert.deepEqual([restored.stone, restored.woodRate], [10862, 200])
  const sites = await checkSites(page, settleTwoFrames, Number(process.env.CITY_H))
  for (const site of sites.sites) assert.equal(site.overlap, true, 'missing neighboring touch box at ' + site.grid)
  writeFileSync(path.join(out, 'sites.json'), JSON.stringify(sites, null, 2) + '\n')
  assert.deepEqual(requests.filter(request => request.method !== 'GET' && request.path.startsWith('/city/')),
    [{ method: 'POST', path: '/city/upgrade' }, { method: 'POST', path: '/city/cancel' }])
  assert.deepEqual(deniedWrites, [])
  assert.deepEqual([actions.length, requestIds.size, refreshes.length], [2, 2, 2])
  state=await readSceneState()
  assert.equal(state.buildings.length,14)
  assert.deepEqual(state.buildings, otherBuildings)
  assert.ok(state.buildings.every(building => building.status === 'IDLE'))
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
  const report = { task: 'CITY-ART-04 legacy pending site, fixture mutations',
    sourceAudit, build: { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, wrapperExitCode: Number(process.env.CITY_WRAPPER_EXIT),
      cocosRawExitCode: Number(process.env.CITY_COCOS_EXIT), missingOrInvalidCount: 0, profilerDisabled: true },
    viewport: { width: 960, height: Number(process.env.CITY_H), deviceScaleFactor: 1 },
    fixture: { variant, id: traceId, backingStore: input.backingStore, playerId: input.playerId,
      sourceHttpStatus: { playerInit: input.expectedAndAssertedHttpStatus,
        builds: input.history.map(() => input.expectedAndAssertedHttpStatus), finalCityList: input.expectedAndAssertedHttpStatus },
      permutation: { source: 'north', change: 'lumber_camp IDLE level 1 to 0; adjust hourly wood and building power',
        simulated: ['upgrade', 'cancel', 'city/list', 'harvest-learning', 'player/power', 'resource/detail', 'social/reddot'],
        assumedPendingOutput: ['STONE', 'IRON', 'GRAIN'] },
      actions, refreshes, distinctRequestIds: requestIds.size,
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
