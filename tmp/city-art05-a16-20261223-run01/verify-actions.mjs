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
const buildRoot = path.resolve(process.env.CITY_ART05_BUILD_ROOT)
const receipts = path.resolve(process.env.CITY_ART05_RECEIPTS)
const webRoot = path.join(buildRoot, 'client/build/web-mobile')
const out = path.resolve(process.env.CITY_ART05_OUT)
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
const reportPath = path.join(out, 'city-art-05-report.actual.json')
const viewport = { width: Number(process.env.CITY_ART05_WIDTH ?? 960), height: Number(process.env.CITY_ART05_HEIGHT ?? 360) }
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
const configs = readJson('contract/config/building.json').rows
const ratio = Number(readJson('contract/config/city_rule.json').rows.find(r => r.id === 'city_rule_cancel_refund_ratio').value)
assert.equal(ratio, .6)
const stableId = 'fixture-stable-1-2'
const writes = []
const mutations = new Set(['/city/upgrade', '/city/collect', '/city/cancel'])
let scenario
const amounts = state => Object.fromEntries(Object.entries(state.resources).map(([type, item]) => [type, item.current]))
function ledger(state) {
  return { balances: amounts(state), queues: { ...state.queues }, buildings: state.buildings.map(({ id, configId, gridX, gridY, status, level }) =>
    ({ id, configId, gridX, gridY, status, level })) }
}
function idle(row) {
  Object.assign(row, { status: 'IDLE', progress: 10000, startedAt: 0, finishAt: null, totalSeconds: 0, remainingSeconds: 0, helpCount: 0 })
}
function costs(id) {
  const cfg = configs.find(item => item.id === id)
  return ['Wood', 'Stone', 'Iron', 'Grain'].map(key => ({ type: key.toUpperCase(), amount: cfg['costBase' + key] })).filter(item => item.amount > 0)
}
function transact(endpoint, body) {
  const state = cityState
  const row = state.buildings.find(b => b.id === body.buildingId)
  if (endpoint === '/city/cancel') {
    if (row?.status !== 'UPGRADING') return envelope(null, { code: 19001, msg: '没有进行中的建造' })
    const refund = costs(row.configId).map(item => ({ type: item.type, amount: Math.round(item.amount * ratio) }))
    for (const item of refund) state.resources[item.type].current += item.amount
    state.queues.used--
    if (row.level === 0) {
      state.buildings = state.buildings.filter(b => b.id !== row.id)
      state.buildOptions = structuredClone(baseCityData.buildOptions)
    } else idle(row)
    return envelope({ buildingId: row.id, refund })
  }
  if (endpoint === '/city/collect') {
    if (scenario === 'collect-rejected') return envelope(null, { code: 3004, msg: '建筑正在升级中', detail: '建筑尚未完成升级' })
    if (row?.status !== 'UPGRADING') return envelope(null, { code: 19001, msg: '未进入到点状态' })
    idle(row)
    row.level++
    state.queues.used--
    return envelope({ collected: [structuredClone(row)], output: [], serverNow })
  }
  const config = configs.find(c => c.id === body.configId)
  if (!config || !['stable', 'barracks'].includes(config.id)) return envelope(null, { code: 19001, msg: '未预期的建筑' })
  const cost = costs(config.id)
  if (cost.some(c => state.resources[c.type].current < c.amount)) return envelope(null, { code: 3006, msg: '资源不足', detail: '木材不足' })
  const first = config.id === 'stable'
  const target = first ? { id: stableId, configId: config.id, name: config.name, level: 0, gridX: body.gridX, gridY: body.gridY }
    : state.buildings.find(b => b.configId === config.id)
  if (first) {
    state.buildings.push(target)
    state.buildOptions = state.buildOptions.filter(item => item.configId !== config.id)
  }
  const seconds = config.timeBaseSec
  for (const item of cost) state.resources[item.type].current -= item.amount
  state.queues.used++
  Object.assign(target, { status: 'UPGRADING', startedAt: serverNow, finishAt: serverNow + seconds * 1000,
    totalSeconds: seconds, remainingSeconds: seconds, progress: 0, helpCount: 0 })
  return envelope({ buildingId: target.id, level: target.level + 1, finishAt: target.finishAt, cost,
    powerDelta: Math.round(config.powerBase * ((target.level + 1) ** 1.15 - target.level ** 1.15)) })
}
function mutationResponse(endpoint, body) {
  const before = ledger(cityState)
  const response = transact(endpoint, body)
  writes.push({ scenario, endpoint, body, before, response, after: ledger(cityState) })
  return response
}

let browser, context, page, preview, report
let cameraDefaultZoom = null
let exitCode = 0
let failure = null

function envelope(data, overrides = {}) {
  return { code: 0, msg: '', data, traceId: 'city-art05-isolated-fixture', serverNow, detail: null, ...overrides }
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
    case '/city/upgrade': case '/city/collect': case '/city/cancel': return mutationResponse(pathname, body)
    case '/city/harvest-learning': return { resources:learning, collectAllUnlocked:false, requiredMainLevel,
      unlockReason:'一键收割需主城 '+requiredMainLevel+' 级，并完成四种资源手动采集。',serverNow }
    case '/world/marches': return { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
      peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow }
    case '/battle/reports': case '/world/reports': return { reports: [], serverNow }
    case '/guide/script': return { steps: [], version: 'city-art05-no-guide', nextStepIndex: null, applies: false, serverNow }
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
    city.stage.once('touch-start', event => window.__plotTouches.push(event.target.name), null, true)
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
  await page.screenshot({ path: path.join(out, scenario + '-after-drag.png') })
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
async function recordFrame(label) {
  await settleDraw()
  const frame = await page.evaluate(() => {
    const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('city').getComponent('CityPanelView')
    return { balances: Object.fromEntries(Object.entries(city.resp.resources).map(([type, v]) => [type, v.current])),
      queues: city.resp.queues, buildings: city.resp.buildings.map(({ id, configId, gridX, gridY, status, level }) =>
        ({ id, configId, gridX, gridY, status, level })), queueLabel: city.queueLabel.string,
      lines: city.panel.resourceLines.map((line, i) => ({ type: line.type, text: city.resourceLabels[i].string })),
      message: city.messageLabel.string, messageSize: city.messageLabel.actualFontSize,
      mode: city.buildMode, selected: city.selectedId, title: city.selectedTitle.string,
      picker: city.buildPicker.node.activeInHierarchy, heading: city.headerLabel.string,
      occupied: city.gridTiles.filter(tile => tile.nameplate.active).map(tile => tile.node.name) }
  })
  const screenshot = label + '.png'
  await page.screenshot({ path: path.join(out, screenshot) })
  states.push({ scenario, label, screenshot, sha256: shaFile(path.join(out, screenshot)), frame, authority: ledger(cityState), writes: writes.length })
  const expected = ledger(cityState)
  for (const key of ['balances', 'queues', 'buildings']) assert.deepEqual(frame[key], expected[key], label + ' ' + key)
  assert.equal(frame.queueLabel, '队列' + expected.queues.used + '/' + expected.queues.available + ' 详情')
  assert.equal(frame.lines.length, Object.keys(expected.balances).length)
  for (const { type, text } of frame.lines) assert(text.includes(' ' + expected.balances[type] + '/' + cityState.resources[type].cap), text)
  assert.equal(frame.occupied.length, expected.buildings.length)
  return frame
}
async function openPicker() {
  await clickNode('DetailBuildButton', 'city')
  await bringPlotIntoView()
  await clickNode(emptyBuildGrid.nodeName, 'CityGrid')
  const option = await page.evaluate(() => {
    const picker = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('city').getComponent('CityPanelView').buildPicker
    if (!picker.node.activeInHierarchy) return null
    const index = picker.options.findIndex(o => o.id === 'stable') - picker.page * picker.optionNodes.length
    return { node: picker.optionNodes[index]?.name, label: picker.optionTitleLabels[index]?.string }
  })
  assert.equal(option?.label, '马厩')
  return option.node
}
async function submit(button, endpoint, code, expectedFields) {
  const prior = writes.length
  const start = apiRequests.length
  const [response] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === endpoint && r.request().method() === 'POST', { timeout: 10000 }), clickNode(button, 'city')])
  assert.equal(response.status(), 200)
  const result = await response.json()
  assert.equal(result.code, code)
  const body = response.request().postDataJSON()
  assert(typeof body.requestId === 'string' && body.requestId.length >= 8 && body.requestId.length <= 64)
  assert.deepEqual(body, { ...expectedFields, requestId: body.requestId })
  const event = writes[prior]
  assert.equal(event.endpoint, endpoint)
  assert.deepEqual(event.response, result)
  assert.deepEqual(event.body, body)
  if (!code) {
    await page.waitForFunction(snapshot => {
      const city = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('city').getComponent('CityPanelView')
      return city.resp.queues.used === snapshot.queues.used && city.resp.buildings.length === snapshot.buildings.length
        && Object.entries(snapshot.balances).every(([key, amount]) => city.resp.resources[key].current === amount)
    }, event.after, { timeout: 8000 })
    assert(apiRequests.slice(start).some(r => r.path === '/city/list'))
  } else {
    assert.deepEqual(event.after, event.before)
    await page.waitForFunction(() => window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('city').getComponent('CityPanelView').messageLabel.string.length > 0, null, { timeout: 8000 })
  }
  const frame = await recordFrame(scenario)
  assert.equal(writes.length, prior + 1)
  assert.equal(apiRequests.slice(start).filter(r => mutations.has(r.path)).length, 1)
  return frame
}
async function exercise() {
  const stable = { configId: 'stable', gridX: 1, gridY: 2 }
  const barracks = { configId: 'barracks', gridX: null, gridY: null }
  const start = await recordFrame('initial')
  scenario = 'exit-build'
  await clickNode('DetailBuildButton', 'city')
  assert((await recordFrame('select-plot')).mode)
  await clickNode('DetailBuildButton', 'city')
  const exit = await recordFrame('exit-build')
  assert(!exit.mode && !exit.picker && exit.selected === start.selected)
  scenario = 'exit-picker'
  await openPicker()
  await recordFrame('picker')
  await clickNode('ChoiceCancel', 'city')
  const cancelled = await recordFrame('exit-picker')
  assert(!cancelled.mode && !cancelled.picker && cancelled.selected === start.selected)
  assert.equal(writes.length, 0)
  scenario = 'build'
  const built = await submit(await openPicker(), '/city/upgrade', 0, stable)
  assert(built.occupied.includes('Grid-13'))
  await clickNode('Grid-13', 'CityGrid')
  assert.equal((await recordFrame('stable-selected')).selected, stableId)
  scenario = 'cancel-build'
  const removed = await submit('DetailCancelButton', '/city/cancel', 0, { buildingId: stableId })
  assert(!removed.occupied.includes('Grid-13'))
  assert(removed.message.includes('已取消建造'))
  assert(removed.messageSize >= 13, '马厩退款字号 ' + removed.messageSize)
  for (const amount of ['木材 +420', '石料 +180', '铁矿 +180', '粮草 +120']) assert(removed.message.includes(amount), removed.message)
  scenario = 'reselect'
  await openPicker()
  await recordFrame('stable-slot-reopened')
  await clickNode('ChoiceCancel', 'city')
  assert.equal(writes.length, 2)
  scenario = 'upgrade'
  await clickNode(targetGridNode, 'CityGrid')
  assert.equal((await recordFrame('barracks-selected')).selected, targetId)
  await submit('DetailUpgradeButton', '/city/upgrade', 0, barracks)
  scenario = 'cancel-upgrade'
  const restored = await submit('DetailCancelButton', '/city/cancel', 0, { buildingId: targetId })
  assert(restored.occupied.includes(targetGridNode))
  assert(restored.messageSize >= 13, '兵营退款字号 ' + restored.messageSize)
  assert.equal(restored.buildings.find(b => b.id === targetId).level, 1)
  for (const amount of ['木材 +480', '石料 +240', '铁矿 +120']) assert(restored.message.includes(amount), restored.message)
  for (const kind of ['build-rejected', 'upgrade-rejected', 'collect-rejected', 'collect']) {
    scenario = kind
    cityState = makeCityState(kind.startsWith('collect') ? 'collectable' : 'shortage')
    await waitForCity()
    if (kind === 'build-rejected') {
      await submit(await openPicker(), '/city/upgrade', 3006, stable)
      continue
    }
    await clickNode(targetGridNode, 'CityGrid')
    assert.equal((await recordFrame(kind + '-selected')).selected, targetId)
    if (kind === 'upgrade-rejected') await submit('DetailUpgradeButton', '/city/upgrade', 3006, barracks)
    else {
      const frame = await submit('DetailCollectButton', '/city/collect', kind === 'collect' ? 0 : 3004, { buildingId: targetId })
      if (kind === 'collect') assert(frame.message.includes('升级完成 兵营 Lv2'), frame.message)
      else assert(!frame.message.includes('升级完成'))
    }
  }
  assert.equal(writes.length, 8)
  assert.equal(new Set(writes.map(w => w.body.requestId)).size, 8)
  assert.equal(apiRequests.filter(item => mutations.has(item.path)).length, 8)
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
    apiRequests.push({ scenario, method: request.method(), path: url.pathname, body })
    const data = apiData(url.pathname, body)
    if (data === null) {
      if (!knownPaths.has(url.pathname)) unexpectedApiPaths.push(url.pathname)
      apiResponses.push({ method: request.method(), path: url.pathname, status: 200, code: 19001, fixture: 'not provided' })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(null,
        { code: 19001, msg: `隔离夹具未提供 ${url.pathname}`, detail: null })) })
    } else {
      const response = mutations.has(url.pathname) ? data : envelope(data)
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

  scenario = 'initial'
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

  await exercise()
  assert.equal(unexpectedApiPaths.length, 0, `出现未识别 API：${JSON.stringify(unexpectedApiPaths)}`)
  assert.equal(blockedOrigins.length, 0, `出现外部源请求：${JSON.stringify(blockedOrigins)}`)
  assert.equal(failedRequests.length, 0, `浏览器请求失败：${JSON.stringify(failedRequests)}`)
  assert.equal(pageErrors.length, 0, `页面异常：${JSON.stringify(pageErrors)}`)
  assert.equal(consoleErrors.length, 0, `控制台错误：${JSON.stringify(consoleErrors)}`)
  const inputsAfter = Object.fromEntries(sourceInputs.map((file) => [file, sourceHash(file)]))
  assert.deepEqual(inputsAfter, inputsBefore, '执行过程中生产源码输入发生漂移')
  report.result = 'PASS_CITY_ART_05_TRANSACTIONS'
  assert.deepEqual(listFiles(webRoot),frozenManifest,'Web build changed during capture')
  report.inputsAfter = inputsAfter
  report.inputDrift = false
  report.cameraDefaultZoom = cameraDefaultZoom
  report.assertions = { states: states.length, writes: writes.length, cocosClicks: true, realBackend: false,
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
  writes, apiRequests, apiResponses, actions, unexpectedApiPaths, blockedOrigins, failedRequests, pageErrors, consoleErrors, states }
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
    states: states.length, screenshots: states.map(state => state.screenshot),
    errors: pageErrors.length + consoleErrors.length + failedRequests.length + unexpectedApiPaths.length }, null, 2))
}
process.exitCode = exitCode
