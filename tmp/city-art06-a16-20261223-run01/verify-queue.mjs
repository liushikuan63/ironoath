import { runCityQueueMatrix } from '../../tools/lib/city-queue-runtime-evidence.mjs'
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
const buildRoot = path.resolve(process.env.CITY_ART06_BUILD_ROOT)
const receipts = path.resolve(process.env.CITY_ART06_RECEIPTS)
const webRoot = path.join(buildRoot, 'client/build/web-mobile')
const out = path.resolve(process.env.CITY_ART06_OUT)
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
const reportPath = path.join(out, 'city-art-06-report.actual.json')
const viewport = { width: Number(process.env.CITY_ART06_WIDTH ?? 960), height: Number(process.env.CITY_ART06_HEIGHT ?? 360) }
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
  '/city/harvest-learning', '/army/list', '/hero/list', '/bag/list', '/resource/detail', '/stage/list',
  '/stamina', '/social/summary', '/social/help/list', '/social/reddot', '/player/power', '/world/enter', '/quest/list',
  '/guide/script', '/gift/popup', '/world/marches', '/battle/reports', '/world/reports'])
const apiRequests = [], apiResponses = [], unexpectedApiPaths = [], blockedOrigins = [], failedRequests = [], pageErrors = [], consoleErrors = []
const actions = [], screens = [], visits = [], failures = []
let cityState, scenario, queueRefresh
let browser, context, page, preview, report
let exitCode = 0
let failure = null

function envelope(data, overrides = {}) {
  return { code: 0, msg: '', data, traceId: 'city-art06-isolated-fixture', serverNow, detail: null, ...overrides }
}
function makeCityState(kind) {
  const state = structuredClone(baseCityData)
  const target = state.buildings.find((row) => row.id === targetId)
  assert(target, 'Test-profile status target disappeared')
  target.status = 'UPGRADING'
  // Simulate a completed speed-up on refresh against the same synchronized clock.
  target.startedAt = serverNow - 360000
  target.finishAt = kind === 'collectable' ? serverNow - 1 : serverNow + 540000
  target.totalSeconds = 900
  target.remainingSeconds = kind === 'collectable' ? 0 : 540
  target.progress = kind === 'collectable' ? 9900 : 4000
  target.helpCount = 0
  state.queues.used = 1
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
    case '/city/list': return makeCityState(queueRefresh ? 'collectable' : 'upgrading')
    case '/city/harvest-learning': return { resources:learning, collectAllUnlocked:false, requiredMainLevel,
      unlockReason:'一键收割需主城 '+requiredMainLevel+' 级，并完成四种资源手动采集。',serverNow }
    case '/world/marches': return { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
      peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow }
    case '/battle/reports': case '/world/reports': return { reports: [], serverNow }
    case '/guide/script': return { steps: [], version: 'city-art06-no-guide', nextStepIndex: null, applies: false, serverNow }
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

async function hud(tag) {
  await settleDraw()
  const frame = await page.evaluate(() => {
    const cc = window.cc
    const scene = cc.director.getScene()
    const city = scene.getComponentInChildren('CityPanelView')
    const canvas = document.querySelector('canvas').getBoundingClientRect()
    const cameras = scene.getComponentsInChildren('cc.Camera')
    const boxes = []
    function inspect(node) {
      if (!node.activeInHierarchy) return
      if (/^(Queue|Header|ResourcePlate(Right)?|ResourceToggleButton|ReturnMainCityButton|CollectAllButton|TechOpenButton|Zoom(In|Out)Button|Detail.*Button|NavBar|SelectionBar)$/.test(node.name) || city.resourceLabels.some(label => label.node === node) || node === city.selectedTitle?.node || node === city.selectedStatus?.node || node.name === 'Nameplate') {
        const t = node.getComponent('cc.UITransform')
        const cam = cameras.find(c => c.enabled && c.node.activeInHierarchy && (c.visibility & node.layer) !== 0)
        const corner = (x,y) => {
          const p = cam.worldToScreen(t.convertToWorldSpaceAR(new cc.Vec3((x-t.anchorX)*t.width,(y-t.anchorY)*t.height,0)))
          return [canvas.left+p.x/devicePixelRatio,canvas.bottom-p.y/devicePixelRatio]
        }
        const [left,top] = corner(0,1), [right,bottom] = corner(1,0)
        const l = node.getComponent('cc.Label')
        boxes.push({name:node.name, parent:node.parent?.name, resource:city.resourceLabels.some(label=>label.node===node), text:l?.string, size:l?.actualFontSize, left,top,right,bottom})
      }
      for (const child of node.children) inspect(child)
    }
    inspect(city.node)
    inspect(city.node.parent.getChildByName('NavBar'))
    return {selected:city.selectedId, title:city.selectedTitle?.string, expanded:city.resourcesExpanded, stage:[city.stage.position.x,city.stage.position.y,city.zoom],boxes}
  })
  const file = scenario + '-' + tag + '.png'
  await page.screenshot({ path:path.join(out,file) })
  screens.push({tag,file,...frame})
  return frame
}
async function tap(name,within='city') {
  const hit = await clickNodeViaCocos(page,{ name,within })
  actions.push({name,scenario,hit})
  assert(hit.verified && hit.clicked, name + ' 未命中')
  await settleDraw()
}
async function openCity(origin) {
  const {width,height} = page.viewportSize()
  scenario = width + 'x' + height
  queueRefresh = false
  cityState = makeCityState('upgrading')
  const list = page.waitForResponse(r => new URL(r.url()).pathname === '/city/list')
  await page.goto(origin + '/?panel=city',{ waitUntil:'domcontentloaded' })
  assert.equal((await list).status(),200)
  await page.waitForFunction(() => window.cc?.director?.getScene()?.getComponentInChildren('CityPanelView')?.gridTiles?.length===36)
  await dismissOfflineReport()
  const initial = await hud('initial')
  assert.equal(initial.boxes.filter(b=>b.resource).length,6)
  await tap('ResourceToggleButton')
  const collapsed = await hud('collapsed')
  assert.equal(collapsed.boxes.filter(b=>b.resource).length,0)
  await tap(targetGridNode,'CityGrid')
  const selected = await hud('selected')
  assert.equal(selected.selected,targetId)
  await tap('ResourceToggleButton')
  const restored = await hud('restored')
  assert.equal(restored.selected,targetId)
  assert.match(restored.boxes.find(b => b.name === 'SelectedStatus').text, /升级中/)
  assert(restored.boxes.some(b => b.name === 'DetailPauseButton'))
  assert(!restored.boxes.some(b => b.name === 'DetailCollectButton'))
  assert.deepEqual(restored.boxes.filter(b=>b.resource).map(b=>b.text),initial.boxes.filter(b=>b.resource).map(b=>b.text))
  visits.push({scenario,selected:restored.selected,viewport:page.viewportSize()})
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
    if (url.pathname === '/city/list') {
      queueRefresh = await page.evaluate(() => !!window.cc?.director?.getScene()?.getComponentInChildren('CityPanelView')?.queueDetails?.node?.activeInHierarchy)
    }
    apiRequests.push({ scenario, method: request.method(), path: url.pathname, queueRefresh })
    if (request.method() !== 'GET' && !['/ops/app/version','/ops/track/batch','/time/sync','/player/init'].includes(url.pathname)) {
      unexpectedApiPaths.push(url.pathname)
      return route.abort()
    }
    const data = apiData(url.pathname, body)
    if (data === null) {
      if (!knownPaths.has(url.pathname)) unexpectedApiPaths.push(url.pathname)
      apiResponses.push({ method: request.method(), path: url.pathname, status: 200, code: 19001, fixture: 'not provided' })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(null,
        { code: 19001, msg: `隔离夹具未提供 ${url.pathname}`, detail: null })) })
    } else {
      const response = envelope(data)
      apiResponses.push({ method: request.method(), path: url.pathname, status: 200, code: response.code,
        message: response.msg ?? '' })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) })
    }
  })
  const localHost = new URL(origin).host
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    if (url.protocol !== 'ws:' || url.host !== localHost || url.pathname !== '/ws') {
      blockedOrigins.push(url.origin)
      return socket.close()
    }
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

  report.browserVersion = browser.version()
  report.matrix = await runCityQueueMatrix({ page, playerId, out, resolveCocosClickPoint,
    openCity:()=>openCity(origin),
    report:(name,ok,detail)=>{if (!ok) failures.push({name,detail})},
    captureScreenshot:options=>page.screenshot(options),
    clickNodeViaCocos: async (current,query)=>{
      if (query.name === 'ZoomInButton') {
        const closed = await hud('closed')
        assert.equal(closed.selected,targetId)
        assert.match(closed.boxes.find(b => b.name === 'SelectedStatus').text, /已完成，待收割/)
        assert(closed.boxes.some(b => b.name === 'DetailCollectButton'))
        assert(!closed.boxes.some(b => ['DetailPauseButton', 'DetailCancelButton'].includes(b.name)))
        const index = targetBuilding.gridY * 6 + targetBuilding.gridX
        await tap('LabelAnchor-'+index,'CityNameplates')
        const reselected = await hud('reselected')
        assert.equal(reselected.selected,targetId)
      }
      return clickNodeViaCocos(current,query)
    } })
  assert.equal(report.matrix.status,'PASS',JSON.stringify(failures))
  assert.equal(visits.length,6)
  for (const view of report.matrix.viewports) {
    const viewport = view.viewport.width + 'x' + view.viewport.height
    const lists = apiRequests.filter(r => r.scenario === viewport && r.path === '/city/list')
    assert.equal(lists.filter(r => r.queueRefresh).length, 1)
    assert(lists.some(r => !r.queueRefresh))
    assert.equal(view.opened.rows.at(-1).text, '')
    assert.match(view.afterRefresh.rows.at(-1).text, /^1 个建筑已升级完成/)
    assert.equal(view.afterRefresh.city.selectedId, targetId)
  }
  assert.equal(unexpectedApiPaths.length, 0, `出现未识别 API：${JSON.stringify(unexpectedApiPaths)}`)
  assert.equal(blockedOrigins.length, 0, `出现外部源请求：${JSON.stringify(blockedOrigins)}`)
  assert.equal(failedRequests.length, 0, `浏览器请求失败：${JSON.stringify(failedRequests)}`)
  assert.equal(pageErrors.length, 0, `页面异常：${JSON.stringify(pageErrors)}`)
  assert.equal(consoleErrors.length, 0, `控制台错误：${JSON.stringify(consoleErrors)}`)
  const inputsAfter = Object.fromEntries(sourceInputs.map((file) => [file, sourceHash(file)]))
  assert.deepEqual(inputsAfter, inputsBefore, '执行过程中生产源码输入发生漂移')
  assert.deepEqual(listFiles(webRoot),frozenManifest)
  report.inputDrift = false
  report.result = 'PASS_CITY_ART_06_QUEUE'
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
    targetId,
    backend: 'isolated local HTTP/WebSocket response fixture derived from test-profile in-memory snapshot',
    realBackendReached: false, realPlayerDatabase: false, wechatNative: 'NO_RUN' },
  visits, screens, failures, apiRequests, apiResponses, actions, unexpectedApiPaths, blockedOrigins, failedRequests, pageErrors, consoleErrors }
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
  for (const [key,handle] of Object.entries({page,context,browser,preview})) {
    if (!handle) continue
    try {
      await handle.close()
      report.process.cleanup[key+'Closed'] = true
    } catch (error) {
      report.exit = exitCode = 1
      failures.push({name:key+' cleanup',detail:error.message})
    }
  }
  writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify({exitCode,visits:visits.length,frames:screens.length,failures,cleanup:report.process.cleanup}))
}
process.exitCode = exitCode
