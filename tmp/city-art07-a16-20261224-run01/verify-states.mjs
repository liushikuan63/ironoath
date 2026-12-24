import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from '../../tools/lib/preview-server.mjs'
import { clickNodeViaCocos, resolveCocosClickPoint } from '../../tools/lib/cocos-click.mjs'

const repo = process.cwd()
const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
const artifactHead = '37015cd8bb06da1cdd3454f90cc987f57afff97d'
const buildRoot = path.resolve(process.env.CITY_ART07_BUILD_ROOT)
const receipts = path.resolve(process.env.CITY_ART07_RECEIPTS)
const webRoot = path.join(buildRoot, 'client/build/web-mobile')
const out = path.resolve(process.env.CITY_ART07_OUT)
const readJson = file => JSON.parse(readFileSync(file,'utf8'))
const shaFile = file => createHash('sha256').update(readFileSync(file)).digest('hex')
assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:buildRoot,encoding:'utf8'}).trim(),artifactHead)
const sourceFiles = readJson(path.join(receipts,'inputs.json'))
const bundle = readJson(path.join(receipts,'bundle.json'))
assert.equal(sourceFiles.length,8)
assert.equal(bundle.length,6)
const frozenInputs = {}
for(const {Path,Hash} of sourceFiles) {
  const relative = path.relative(buildRoot,Path).replaceAll(path.sep,'/')
  assert(relative.startsWith('client/assets/scripts/'))
  assert.equal(shaFile(Path),Hash.toLowerCase(),relative)
  frozenInputs[relative] = Hash.toLowerCase()
}
for(const {Path,Hash} of bundle) assert.equal(shaFile(path.join(webRoot,Path)),Hash.toLowerCase(),Path)
const log = readFileSync(path.join(receipts,'wrapper.log'),'utf8')
assert(log.includes('missing or invalid = 0') && log.includes('profiler 浮层已关'))
const build = {sourceHead:artifactHead,wrapperExit:Number(readFileSync(path.join(receipts,'wrapper.exit'),'utf8').trim()),
  cocosRawExit:Number(log.match(/退出码=(\d+)/)[1]),missingOrInvalid:0,inputDrift:false}
const frozenManifest = listFiles(webRoot)
const freeze = {sourceHead:artifactHead,build,sourceInputs:frozenInputs,web:{root:path.relative(repo,webRoot).replaceAll(path.sep,'/'),
  fileCount:frozenManifest.length,manifestSha256:createHash('sha256').update(JSON.stringify(frozenManifest)).digest('hex')}}
const requiredMainLevel = readJson('contract/config/global.json').rows.find(r=>r.id==='CITY_COLLECT_ALL_MAIN_LEVEL').value
const learning = readJson('contract/config/resource.json').rows.map(r=>({type:r.id,name:r.name,description:r.tutorialText,
  manualRequired:r.manualLearningRequired,manuallyCollected:false,collectableBuildingId:null}))
const reportPath = path.join(out, 'city-art-07-report.actual.json')
const viewport = { width: Number(process.env.CITY_ART07_WIDTH ?? 960), height: Number(process.env.CITY_ART07_HEIGHT ?? 360) }
const statusProfilePath = path.resolve('tmp/city-art02-layouts-20261215-run02/partial.actual.json')
const statusProfile = JSON.parse(readFileSync(statusProfilePath, 'utf8'))
const statusProfileSha256 = createHash('sha256').update(readFileSync(statusProfilePath)).digest('hex')
const baseCityData = structuredClone(statusProfile.cityListResponse.data)
const basePlayerInit = structuredClone(statusProfile.playerInitResponse.data)
delete basePlayerInit.authToken
const targetBuilding = baseCityData.buildings.find((row) => row.configId === 'barracks')
assert(targetBuilding, 'Test-profile snapshot has no barracks instance')
const targetId = targetBuilding.id
const targetGridNode = 'Grid-' + (targetBuilding.gridY * 6 + targetBuilding.gridX)
const occupiedGridKeys = new Set(baseCityData.buildings.map((row) => row.gridX + ',' + row.gridY))
const emptyBuildGrid = Array.from({ length: baseCityData.gridSize ** 2 }, (_, index) => ({
  gridX: index % baseCityData.gridSize, gridY: Math.floor(index / baseCityData.gridSize), index,
})).filter((cell) => !occupiedGridKeys.has(cell.gridX + ',' + cell.gridY))
  .sort((a, b) => (Math.abs(a.gridX - targetBuilding.gridX) + Math.abs(a.gridY - targetBuilding.gridY))
    - (Math.abs(b.gridX - targetBuilding.gridX) + Math.abs(b.gridY - targetBuilding.gridY)) || a.index - b.index)[0]
assert(emptyBuildGrid, 'Test-profile snapshot has no legal empty plot')
emptyBuildGrid.nodeName = 'Grid-' + emptyBuildGrid.index
const playerId = statusProfile.playerId
const deviceId = statusProfile.deviceId
const serverNow = statusProfile.fixedClockEpochMs
const sourceInputs = Object.keys(freeze.sourceInputs)
const sourceHash = (relative) => createHash('sha256').update(readFileSync(path.resolve(repo, relative))).digest('hex')
function fileHash(file) { return shaFile(file) }
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/', '/stage/',
  '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/', '/activity/', '/mail/',
  '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/']
const knownPaths = new Set(['/ops/app/version', '/ops/track/batch', '/player/init', '/time/sync', '/city/list',
  '/city/upgrade', '/city/harvest-learning', '/army/list', '/hero/list', '/bag/list', '/resource/detail', '/stage/list',
  '/stamina', '/social/summary', '/social/help/list', '/social/reddot', '/player/power', '/world/enter', '/quest/list',
  '/guide/script', '/gift/popup', '/world/marches', '/battle/reports', '/world/reports'])
const apiRequests = [], apiResponses = [], unexpectedApiPaths = [], blockedOrigins = [], failedRequests = [], pageErrors = [], consoleErrors = []
const states = [], actions = []
let cityState
let rejectNextUpgrade = false
let browser, context, page, preview, report
let cameraDefaultZoom = null
let exitCode = 0
let failure = null

function envelope(data, overrides = {}) {
  return { code: 0, msg: '', data, traceId: 'city-art07-isolated-fixture', serverNow, detail: null, ...overrides }
}
function makeCityState(kind) {
  const state = structuredClone(baseCityData)
  const target = state.buildings.find((row) => row.id === targetId)
  assert(target, 'Test-profile status target disappeared')
  if (['upgrading', 'collectable', 'paused'].includes(kind)) {
    const elapsed = kind === 'collectable' ? 900001 : 360000
    target.status = kind === 'paused' ? 'PAUSED' : 'UPGRADING'
    target.finishAt = kind === 'collectable' ? serverNow - 1 : serverNow + 900000 - elapsed
    target.remainingSeconds = kind === 'paused' ? 0 : Math.max(0, Math.ceil((target.finishAt - serverNow) / 1000))
    target.progress = 4000
    target.startedAt = serverNow - elapsed
    target.totalSeconds = 900
    target.helpCount = 0
    state.queues.used = 1
  } else {
    state.queues.used = 0
  }
  if (kind === 'shortage') state.resources.WOOD.current = 20
  state.serverNow = serverNow
  return state
}
function apiData(pathname, body) {
  switch (pathname) {
    case '/ops/app/version': return { latest: '1.0.0', forceUpdate: false, grayEnabled: false, notice: null,
      trackPolicy: { maxBatchSize: 1000, flushSeconds: 3600 }, networkTuning: { maxRetryAttempts: 1,
        retryBaseDelayMs: 250, retryMaxDelayMs: 1000, offlineQueueMax: 32, requestTimeoutMs: 5000,
        timeSyncAlphaFixed: 2000, timeSyncJitterFactorFixed: 50000, timeSyncInitialBestRttMs: 500 }, support: null }
    case '/player/init': return { ...basePlayerInit, serverNow, resources: cityState.resources }
    case '/time/sync': return { serverNow }
    case '/city/list': return structuredClone(cityState)
    case '/city/upgrade':
      if (rejectNextUpgrade) {
        rejectNextUpgrade = false
        return envelope(null, { code: 19001, msg: '木材不足，无法建造马厩', detail: '木材不足' })
      }
      return envelope(null, { code: 19001, msg: '隔离夹具拒绝未预期的升级提交', detail: '未预期请求' })
    case '/city/harvest-learning': return { resources:learning, collectAllUnlocked:false, requiredMainLevel,
      unlockReason:'一键收割需主城 '+requiredMainLevel+' 级，并完成四种资源手动采集。',serverNow }
    case '/world/marches': return { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
      peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow }
    case '/battle/reports': case '/world/reports': return { reports: [], serverNow }
    case '/guide/script': return { steps: [], version: 'city-art07-no-guide', nextStepIndex: null, applies: false, serverNow }
    case '/gift/popup': return { popup: false, giftId: null, offerId: null, productId: null, expiresAt: null }
    case '/ops/track/batch': return { accepted: Array.isArray(body?.events) ? body.events.length : 0,
      droppedBatches: body?.droppedBatches ?? 0 }
    default: return null
  }
}
async function reservePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address(); assert(address && typeof address === 'object')
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return address.port
}
function listFiles(directory) {
  const output = []
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) visit(absolute)
      else output.push(absolute)
    }
  }
  visit(directory)
  return output.sort().map((absolute) => ({ path: path.relative(directory, absolute).replaceAll(path.sep, '/'),
    bytes: statSync(absolute).size, sha256: fileHash(absolute) }))
}
async function settleDraw() {
  await page.evaluate(() => new Promise((resolve) => {
    const cc = window.cc
    cc.director.once(cc.Director.EVENT_AFTER_DRAW, () => cc.director.once(cc.Director.EVENT_AFTER_DRAW, resolve))
  }))
}
async function dismissOfflineReport() {
  await settleDraw()
  await page.waitForFunction(() => {
    const find = (node) => node?.name === 'OfflineReport' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    return find(window.cc?.director?.getScene())?.activeInHierarchy === true
  }, null, { timeout: 8000 })
  const visibleBefore = await page.evaluate(() => {
    const find = (node) => node?.name === 'OfflineReport' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    return find(window.cc?.director?.getScene())?.activeInHierarchy ?? null
  })
  assert.equal(visibleBefore, true, 'test-profile snapshot should show the real login summary overlay')
  const overlayIndex = actions.filter((item) => item.name === 'dismissOfflineReport').length + 1
  const overlayTag = String(overlayIndex).padStart(2, '0')
  const screenshotBefore = '00-offline-report-' + overlayTag + '-before-dismiss.png'
  const screenshotAfter = '00-offline-report-' + overlayTag + '-dismissed.png'
  await page.screenshot({ path: path.join(out, screenshotBefore), fullPage: false })
  const click = await clickNodeViaCocos(page, { name: '离线汇总知道了', within: 'OfflineReport' })
  assert.ok(click.verified && click.clicked, 'offline summary button click was not Cocos-verified: ' + JSON.stringify(click))
  await settleDraw()
  const visibleAfter = await page.evaluate(() => {
    const find = (node) => node?.name === 'OfflineReport' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null
    return find(window.cc?.director?.getScene())?.activeInHierarchy ?? null
  })
  assert.equal(visibleAfter, false, 'real offline summary overlay did not close after its button click')
  await page.screenshot({ path: path.join(out, screenshotAfter), fullPage: false })
  const result = { name: 'dismissOfflineReport', visibleBefore, click, visibleAfter, screenshotBefore, screenshotAfter }
  actions.push(result)
  report.offlineReports ??= []
  report.offlineReports.push(result)
}
async function clickNode(name, within) {
  await settleDraw()
  const before = await readCity()
  const armed = await page.evaluate((targetName) => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView')
    const walk = (root) => {
      if (!root) return null
      if (root.name === targetName) return root
      for (const child of root.children ?? []) { const found = walk(child); if (found) return found }
      return null
    }
    const node = walk(city.node)
    if (!node) return { found: false }
    window.__cityArt07TouchEvents ??= []
    window.__cityArt07ProbeNodes ??= new Set()
    if (!window.__cityArt07ProbeNodes.has(node.uuid)) {
      node.on('touch-start', () => window.__cityArt07TouchEvents.push({ name: targetName, at: performance.now() }))
      window.__cityArt07ProbeNodes.add(node.uuid)
    }
    return { found: true, active: node.active, activeInHierarchy: node.activeInHierarchy,
      hasTouchStart: typeof node.hasEventListener === 'function' ? node.hasEventListener('touch-start') : null,
      node: node.name, uuid: node.uuid }
  }, name)
  const result = await clickNodeViaCocos(page, { name, within })
  await settleDraw()
  const after = await readCity()
  const touchEvents = await page.evaluate(() => window.__cityArt07TouchEvents ?? [])
  actions.push({ name, within, armed, result, before, after, touchEvents })
  assert.equal(result.clicked, true, `Cocos 真点击未通过 ${within}/${name}: ${JSON.stringify(result)}`)
  return result
}
// Read the actual mark and the toolbar after entering build mode. Pan from the
// empty landscape wing so the gesture cannot open a picker on touch-start.
async function bringPlotIntoView() {
  const measure = () => page.evaluate(name => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView')
    const tile = city.gridTiles.find(item => item.node.name === name)
    const bar = city.selectionBar
    const barTop = bar.position.y + bar.getComponent('cc.UITransform').height / 2
    const marks = city.gridTiles.filter(item => !item.nameplate.active).map(item => ({
      name: item.node.name,
      clearance: city.stage.position.y + (item.plate.y - 12) * city.zoom - barTop,
    }))
    return { zoom: city.zoom, y: city.stage.position.y, barTop, marks,
      buildMode: city.buildMode, occupied: tile.nameplate.active, picker: city.buildPicker.node.activeInHierarchy }
  }, emptyBuildGrid.nodeName)
  const before = await measure()
  assert(before.buildMode && !before.occupied && !before.picker)
  const from = { x: 40, y: viewport.height * .54 }
  await page.evaluate(() => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView')
    window.__plotTouches = []
    city.stage.on('touch-start', event => window.__plotTouches.push(event.target.name), null, true)
  })
  const to = { x: from.x, y: from.y - 138 }
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 16 })
  await page.mouse.up()
  await settleDraw()
  const after = await measure()
  const targets = await page.evaluate(() => window.__plotTouches)
  actions.push({ name: 'bringPlotIntoView', before, after, from, to, targets })
  assert.deepEqual(targets, ['CityStage'])
  assert(after.buildMode && !after.occupied && !after.picker)
  assert.equal(after.zoom, before.zoom)
  assert.equal(after.marks.length, baseCityData.gridSize ** 2 - occupiedGridKeys.size)
  for (const mark of after.marks) assert(mark.clearance >= 4 - .001, JSON.stringify(mark))
  await page.screenshot({ path: path.join(out, 'plot-after-drag.png') })
}
async function waitForCity() {
  const list = page.waitForResponse((response) => new URL(response.url()).pathname === '/city/list', { timeout: 30000 })
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 })
  const response = await list
  assert.equal(response.status(), 200)
  const body = await response.json()
  assert.equal(body.code, 0)
  await page.waitForFunction(() => {
    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      ?.getChildByName('city')?.getComponent('CityPanelView')
    return city?.resp?.buildings?.some((row) => row.id === 'bld_main_city') && city.gridTiles?.length === 36
  }, null, { timeout: 30000 })
  await dismissOfflineReport()
}
async function readCity() {
  return page.evaluate(() => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView')
    const row = city.panel?.rows?.find((item) => item.id === city.selectedId) ?? null
    const tile = city.gridTiles?.find((item) => item.node.name === 'Grid-12') ?? null
    const bounds = (node) => {
      if (!node?.activeInHierarchy) return null
      const transform = node.getComponent('cc.UITransform')
      if (!transform) return null
      const card = city.card.getComponent('cc.UITransform')
      const points = [[-transform.anchorX * transform.width, -transform.anchorY * transform.height],
        [-transform.anchorX * transform.width, (1 - transform.anchorY) * transform.height],
        [(1 - transform.anchorX) * transform.width, -transform.anchorY * transform.height],
        [(1 - transform.anchorX) * transform.width, (1 - transform.anchorY) * transform.height]]
        .map(([x, y]) => card.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new cc.Vec3(x, y, 0))))
      return { left: Math.min(...points.map((point) => point.x)), right: Math.max(...points.map((point) => point.x)),
        bottom: Math.min(...points.map((point) => point.y)), top: Math.max(...points.map((point) => point.y)) }
    }
    return { panel: 'city', status: row?.statusText ?? null, countdown: row?.countdownText ?? null,
      progress: row?.progressText ?? null, upgrading: row?.upgrading ?? false, paused: row?.paused ?? false,
      collectable: row?.collectable ?? false, title: city.selectedTitle?.string ?? '',
      selectedStatus: city.selectedStatus?.string ?? '', message: city.messageLabel?.string ?? '',
      selectedId: city.selectedId, buildMode: city.buildMode, buildPickerActive: city.buildPicker?.node?.activeInHierarchy === true,
      rowStatus: city.resp?.buildings?.find((item) => item.id === 'bld_d347bd68_barracks')?.status ?? null,
      targetNameplateVisible: tile?.nameplate?.activeInHierarchy === true,
      targetPlate: tile ? { x: tile.plate.x, y: tile.plate.y, width: tile.plate.width, height: tile.plate.height } : null,
      targetBounds: tile ? bounds(tile.nameplate) : null,
      detailBuildButton: (() => {
        const button = Array.from(city.actionButtons?.keys?.() ?? []).find((node) => node.name === 'DetailBuildButton')
        if (!button) return null
        const transform = button.getComponent('cc.UITransform')
        const caption = button.getChildByName('Caption')?.getComponent('cc.Label')
        return { active: button.active, activeInHierarchy: button.activeInHierarchy,
          hasTouchStart: typeof button.hasEventListener === 'function' ? button.hasEventListener('touch-start') : null,
          position: { x: button.position.x, y: button.position.y },
          size: transform ? { width: transform.width, height: transform.height } : null,
          caption: caption?.string ?? null }
      })(),
      viewport: { width: innerWidth, height: innerHeight },
      consoleErrors: [], }
  })
}
async function captureState(name, meta = {}) {
  await settleDraw()
  const color = path.join(out, `${name}-color.png`)
  const grayscale = path.join(out, `${name}-gray.png`)
  await page.screenshot({ path: color, fullPage: false })
  await page.evaluate(() => {
    const style = document.createElement('style')
    style.dataset.cityArt07Gray = 'true'
    style.textContent = 'html { filter: grayscale(1) !important; }'
    document.head.appendChild(style)
  })
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await settleDraw()
  const appliedFilter = await page.evaluate(() => getComputedStyle(document.documentElement).filter)
  assert(appliedFilter.includes('grayscale'), `灰度过滤未生效：${appliedFilter}`)
  await page.screenshot({ path: grayscale, fullPage: false })
  await page.evaluate(() => document.querySelector('style[data-city-art07-gray]')?.remove())
  await settleDraw()
  const state = await readCity()
  const record = { name, meta, ...state, appliedFilter, screenshots: {
    color: { path: path.relative(repo, color), bytes: statSync(color).size, sha256: fileHash(color) },
    grayscale: { path: path.relative(repo, grayscale), bytes: statSync(grayscale).size, sha256: fileHash(grayscale) },
  } }
  states.push(record)
  return record
}
async function main() {
  mkdirSync(out, { recursive: true })
  assert.equal(readdirSync(out).length, 0, 'Evidence output must be empty; preserve all previous failures')
  assert.equal(build.wrapperExit, 0, '复用的 Cocos Web 构建必须 wrapper exit 0')
  assert.equal(freeze.sourceHead, artifactHead)
  assert.equal(build.sourceHead, artifactHead)
  assert.equal(freeze.build.inputDrift, false)
  assert.equal(freeze.web.root, path.relative(repo, webRoot).replaceAll(path.sep, '/'))
  execFileSync('git', ['merge-base', '--is-ancestor', artifactHead, sourceHead], { cwd: repo })
  const inputsBefore = Object.fromEntries(sourceInputs.map((file) => [file, sourceHash(file)]))
  assert.deepEqual(inputsBefore, freeze.sourceInputs, '当前生产源码与复用 Web 的冻结输入不一致')
  const manifest = listFiles(webRoot)
  assert.equal(manifest.length, freeze.web.fileCount)
  assert.equal(createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), freeze.web.manifestSha256,
    '冻结 Web 文件清单 SHA 与原始冻结回执不一致')

  const port = await reservePort()
  const origin = `http://127.0.0.1:${port}`
  preview = await startPreviewServer({ root: webRoot, backend: origin, port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  await context.addInitScript((device) => localStorage.setItem('ironoath.deviceId', device), deviceId)
  await context.route('**/*', async (route) => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== origin) { blockedOrigins.push({ origin: url.origin, path: url.pathname }); await route.abort(); return }
    if (!apiPrefixes.some((prefix) => url.pathname === prefix.slice(0, -1) || url.pathname.startsWith(prefix))) {
      if (!['GET', 'HEAD'].includes(request.method())) { unexpectedApiPaths.push(url.pathname); await route.abort(); return }
      await route.continue(); return
    }
    let body = null; try { body = request.postDataJSON() } catch {}
    apiRequests.push({ method: request.method(), path: url.pathname, body })
    const data = apiData(url.pathname, body)
    if (data === null) {
      if (!knownPaths.has(url.pathname)) unexpectedApiPaths.push(url.pathname)
      apiResponses.push({ method: request.method(), path: url.pathname, status: 200, code: 19001, fixture: 'not provided' })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(null,
        { code: 19001, msg: `隔离夹具未提供 ${url.pathname}`, detail: null })) })
    } else {
      const response = url.pathname === '/city/upgrade' ? data : envelope(data)
      apiResponses.push({ method: request.method(), path: url.pathname, status: 200, code: response.code,
        message: response.msg ?? '' })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) })
    }
  })
  const localHost = new URL(origin).host
  await context.routeWebSocket((url) => url.protocol === 'ws:' && url.host === localHost && url.pathname === '/ws', (socket) => {
    socket.onMessage((raw) => {
      let message; try { message = JSON.parse(String(raw)) } catch { message = {} }
      if (message.type === 'bind') socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow }))
      else if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', serverNow }))
    })
  })
  page = await context.newPage()
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('requestfailed', (request) => { const url = new URL(request.url())
    if (url.pathname !== '/favicon.ico') failedRequests.push({ path: url.pathname, error: request.failure()?.errorText ?? 'unknown' }) })

  cityState = makeCityState('build')
  const initialCity = page.waitForResponse((response) => new URL(response.url()).pathname === '/city/list', { timeout: 30000 })
  await page.goto(`${origin}/?panel=city`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await initialCity
  await page.waitForFunction(() => {
    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      ?.getChildByName('city')?.getComponent('CityPanelView')
    return city?.resp?.buildings?.some((row) => row.id === 'bld_main_city') && city.gridTiles?.length === 36
  }, null, { timeout: 30000 })

  const camera = await page.evaluate(() => {
    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city')?.getComponent('CityPanelView')
    return { zoom: city?.zoom ?? null, logicalHeight: window.cc?.view?.getVisibleSize?.()?.height ?? null }
  })
  const expectedZoom = viewport.height <= 360 ? 0.6 : 0.95
  assert.equal(Number(camera.zoom), expectedZoom, '默认镜头缩放没有匹配当前短视口合同')
  cameraDefaultZoom = { expected: expectedZoom, actual: Number(camera.zoom), logicalHeight: camera.logicalHeight, viewport }
  report.cameraDefaultZoom = cameraDefaultZoom

  await settleDraw()
  await dismissOfflineReport()

  // 1) Empty plot build state: use the real detail action button and production grid renderer.
  await page.screenshot({ path: path.join(out, 'initial-before-build.png'), fullPage: false })
  await clickNode('DetailBuildButton', 'city')
  const buildState = await readCity()
  assert.equal(buildState.buildMode, true)
  assert(buildState.selectedStatus.includes('金色落点'))
  await captureState('01-build-mode-empty-plot', { action: 'real Cocos click DetailBuildButton', contract: '空地建造态' })

  // 2) The four server-descriptor states are loaded through the actual /city/list→buildCityPanel→render path.
  for (const [kind, expected, name] of [
    ['upgrading', '升级中', '02-building-upgrading'],
    ['collectable', '已完成，待收割', '03-building-collectable'],
    ['paused', '已暂停', '04-building-paused'],
  ]) {
    cityState = makeCityState(kind)
    await waitForCity()
    await settleDraw()
    await clickNode('Grid-12', 'CityGrid')
    await page.waitForFunction((status) => {
      const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
        ?.getChildByName('city')?.getComponent('CityPanelView')
      return city?.selectedId === 'bld_d347bd68_barracks' && city?.selectedStatus?.string?.includes(status)
    }, expected, { timeout: 10000 })
    const state = await readCity()
    assert.equal(state.selectedId, 'bld_d347bd68_barracks')
    assert(state.status.includes(expected), `状态文案与 API 描述不符：${JSON.stringify(state)}`)
    if (kind === 'upgrading') assert(state.progress && state.countdown)
    if (kind === 'collectable') {
      assert.equal(state.collectable, true)
      assert.equal(state.selectedStatus, expected)
    }
    if (kind === 'paused') assert.equal(state.paused, true)
    await captureState(name, { action: 'real Cocos click Grid-12; /city/list fixture; production row builder and renderer',
      contract: expected })
  }

  // 3) Real empty-plot selection and build-option click; the isolated API returns an insufficient-resource error.
  cityState = makeCityState('shortage')
  await waitForCity()
  await settleDraw()
  await clickNode('DetailBuildButton', 'city')
  await bringPlotIntoView()
  await clickNode(emptyBuildGrid.nodeName, 'CityGrid')
  await page.waitForFunction(() => {
    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      ?.getChildByName('city')?.getComponent('CityPanelView')
    return city?.buildPicker?.node?.activeInHierarchy === true
  }, null, { timeout: 10000 })
  const option = await page.evaluate(() => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView')
    const picker = city.buildPicker
    const index = picker.options.findIndex((row) => row.id === 'stable')
    const visibleIndex = index - picker.page * picker.optionNodes.length
    return { index, visibleIndex, nodeName: picker.optionNodes[visibleIndex]?.name ?? null,
      label: picker.optionTitleLabels[visibleIndex]?.string ?? null }
  })
  assert(option.nodeName && option.label === '马厩', `建造选项未显示：${JSON.stringify(option)}`)
  rejectNextUpgrade = true
  const shortageResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/city/upgrade'
    && response.request().method() === 'POST', { timeout: 15000 })
  await clickNode(option.nodeName, 'city')
  const response = await shortageResponse
  const submitted = response.request().postDataJSON()
  assert.equal(submitted.configId, 'stable')
  assert.equal(submitted.gridX, emptyBuildGrid.gridX)
  assert.equal(submitted.gridY, emptyBuildGrid.gridY)
  const body = await response.json()
  assert.equal(body.code, 19001)
  assert.equal(body.msg, '木材不足，无法建造马厩')
  await page.waitForFunction(() => {
    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      ?.getChildByName('city')?.getComponent('CityPanelView')
    return city?.messageLabel?.string?.includes('木材不足') === true
  }, null, { timeout: 10000 })
  await captureState('05-resource-insufficient', { action: 'real Cocos click ' + emptyBuildGrid.nodeName + ' then build option; fixture POST /city/upgrade returns code=19001',
    contract: '资源不足', option, response: { status: response.status(), code: body.code, message: body.msg, detail: body.detail } })

  assert.equal(unexpectedApiPaths.length, 0, `出现未识别 API：${JSON.stringify(unexpectedApiPaths)}`)
  assert.equal(blockedOrigins.length, 0, `出现外部源请求：${JSON.stringify(blockedOrigins)}`)
  assert.equal(failedRequests.length, 0, `浏览器请求失败：${JSON.stringify(failedRequests)}`)
  assert.equal(pageErrors.length, 0, `页面异常：${JSON.stringify(pageErrors)}`)
  assert.equal(consoleErrors.length, 0, `控制台错误：${JSON.stringify(consoleErrors)}`)
  assert.equal(rejectNextUpgrade, false, '资源不足 API fixture 未被真实建造请求消费')
  const inputsAfter = Object.fromEntries(sourceInputs.map((file) => [file, sourceHash(file)]))
  assert.deepEqual(inputsAfter, inputsBefore, '执行过程中生产源码输入发生漂移')
  report.result = 'PASS_CITY_ART_07_CURRENT_CAMERA_REGRESSION'
  assert.deepEqual(listFiles(webRoot),frozenManifest,'Web build changed during capture')
  report.inputsAfter = inputsAfter
  report.inputDrift = false
  report.cameraDefaultZoom = cameraDefaultZoom
  report.assertions = { states: states.length, expectedStates: 5, ccosClicks: true, realBackend: false,
    externalOriginsBlocked: true, pageErrors: pageErrors.length, consoleErrors: consoleErrors.length,
    failedRequests: failedRequests.length, unexpectedApiPaths: unexpectedApiPaths.length, defaultCameraZoom: cameraDefaultZoom }
}

report = { startedAtUtc: new Date().toISOString(), sourceHead, artifactHead, checkoutHead: sourceHead,
  sourceInputs: {}, build: { wrapperExit: build.wrapperExit, cocosRawExit: build.cocosRawExit,
    missingOrInvalid: build.missingOrInvalid, inputDrift: build.inputDrift },
  frozenWeb: { path: path.relative(repo, webRoot), fileCount: freeze.web.fileCount,
    manifestSha256: freeze.web.manifestSha256, sourceInputs: freeze.sourceInputs },
  runnerSha256:shaFile(new URL(import.meta.url)), bundle,
  runtime: { node: process.version, browser: 'Playwright Chromium headless', playwright: 'root package lock 1.63.0' },
  viewport, cameraDefaultZoom: null,
  fixture: { playerId, deviceId, profile: statusProfile.profile, backingStore: statusProfile.backingStore,
    layout: statusProfile.layout, sourceSnapshot: path.relative(repo, statusProfilePath), sourceSnapshotSha256: statusProfileSha256,
    emptyBuildGrid,
    backend: 'isolated local HTTP/WebSocket response fixture derived from test-profile in-memory snapshot',
    realBackendReached: false, realPlayerDatabase: false, wechatNative: 'NO_RUN' },
  apiRequests, apiResponses, actions, unexpectedApiPaths, blockedOrigins, failedRequests, pageErrors, consoleErrors, states }
for (const input of sourceInputs) report.sourceInputs[input] = sourceHash(input)
try {
  await main()
} catch (error) {
  exitCode = 1
  failure = { name: error?.name ?? 'Error', message: error?.message ?? String(error), stack: error?.stack ?? null }
  report.failure = failure
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, 'failure.png'), fullPage: false }).catch(() => {})
  console.error(failure.stack ?? failure.message)
} finally {
  report.finishedAtUtc = new Date().toISOString()
  report.exit = exitCode
  report.process = { pid: process.pid, cleanup: { pageClosed: false, contextClosed: false, browserClosed: false, previewClosed: false } }
  if (page) { await page.close().catch(() => {}); report.process.cleanup.pageClosed = true }
  if (context) { await context.close().catch(() => {}); report.process.cleanup.contextClosed = true }
  if (browser) { await browser.close().catch(() => {}); report.process.cleanup.browserClosed = true }
  if (preview) { await preview.close().catch(() => {}); report.process.cleanup.previewClosed = true }
  mkdirSync(out, { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify({ report: path.relative(repo, reportPath), exit: exitCode,
    states: states.length, screenshots: states.flatMap((state) => [state.screenshots.color.path, state.screenshots.grayscale.path]),
    errors: pageErrors.length + consoleErrors.length + failedRequests.length + unexpectedApiPaths.length }, null, 2))
}
process.exitCode = exitCode
