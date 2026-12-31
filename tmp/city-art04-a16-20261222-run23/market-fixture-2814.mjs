/** #2814. Static self-test or isolated Cocos clicks, from the release checkout on Node 20.
 *  node market-fixture-2814.mjs --self-test
 *  node market-fixture-2814.mjs <web-mobile> <fresh-dir> [layout|all] [height|all]
 *  Set MARKET_MANIFEST_DIR to the directory containing inputs.json and bundle.json.
 *  MARKET_INPUTS / MARKET_BUNDLE may name individual files. Optional MARKET_POINTS = [[854,617],[854,653]].
 *  node market-fixture-2814.mjs --verify-manifests <web-mobile>  (no browser or writes)
 *  Per case: unblocked overview, both stalls, then plaque -> each stall, using fresh transforms.
 *  Transport, local bootstrap and controls adapted from ownership-fixture-2813-v3.mjs.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Script } from 'node:vm'

const adapter = fileURLToPath(import.meta.url)
const transport = path.resolve('tmp/city-art04-a16-20261222-run18/zoom-fixture-adapter-2809.mjs')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const load = file => import(pathToFileURL(file).href)

function sections(bytes) {
  const source = bytes.toString('utf8').replaceAll('\r\n', '\n')
  const locate = marker => {
    const index = source.indexOf(marker)
    assert.ok(index >= 0 && index === source.lastIndexOf(marker), 'missing or ambiguous anchor: ' + marker)
    return index
  }
  return (start, end) => {
    const first = locate(start), last = locate(end)
    assert.ok(first < last, 'reversed anchors')
    return source.slice(first, last)
  }
}

// #2809 has top-level CLI actions. Bind its pinned transport and checked local file reader only.
function bindTransport() {
  const bytes = readFileSync(transport)
  assert.equal(sha(bytes), '606b2d551dc428ef8dbe55cd31ccb052d4a2cbe8c12c564c1d9348395284ccc1', 'review changed #2809 transport')
  const part = sections(bytes)
  const declarations = [
    part('const origin = ', '// Compile the integrated probe'),
    part('function localPath(file)', 'async function run(layout, webPath, outPath)'),
    'function setup(fixture, webPath, outPath) {',
    part('const web = realpathSync(localPath(webPath))', 'const sourceFiles = '),
    'return { web, out, http, ws, audit } }',
    '({ makeRoutes, setup, origin, socketUrl, localPath })',
  ].join('\n')
  return new Script(declarations, { filename: transport }).runInNewContext({
    assert, createHash, existsSync, path, readFileSync, realpathSync, URL,
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}
const { setup, makeRoutes, origin, socketUrl, localPath } = bindTransport()
const nav = path.resolve('tmp/city-art04-a16-20261222-run17/a16-lift167.mjs')
const view = 'client/assets/scripts/scene/CityPanelView.ts'
const map = 'client/assets/resources/ui/generated/city/city-base-v2.png'
const files = [adapter, transport, nav, view, map, 'client/assets/scripts/game/city/CitySceneAnchors.ts']
const hashes = {
  north: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
  mixed: '5e1ce807342632b85092ac1a1784bfac8e2f6ffe2e0201aadf684097e3560fad',
  south: '8bbffb93668003c675f0e25b57492cd5e6ee74301371b65a9274f990986ac4ae',
  partial: 'eb6f87e4dbd5b549bbe5d66356e51d431621f7e2d06d7c5e75aa76fdf45a5bb5',
}
const inputs = Object.fromEntries(files.map(file => [file, fileHash(file)]))
assert.equal(inputs[map], '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf', 'changed reference map')
assert.equal(inputs[nav], '756dab34671aa6994c8d7b50f79f33aeab00b079ca84e10d5252d3c143b585d2', 'changed run17 controls')

function fixtureFor(layout) {
  assert.ok(Object.hasOwn(hashes, layout), 'invalid layout')
  const bytes = readFileSync('tmp/city-art02-layouts-20261215-run02/' + layout + '.actual.json')
  assert.equal(sha(bytes), hashes[layout], 'fixture bytes differ')
  const data = JSON.parse(bytes)
  assert.equal(data.profile, 'test')
  assert.equal(data.backingStore, 'in-memory repositories')
  assert.equal(data.layout, layout)
  assert.equal(data.expectedAndAssertedHttpStatus, 200)
  assert.equal(data.playerInitResponse.code, 0)
  assert.equal(data.cityListResponse.code, 0)
  const city = data.cityListResponse.data, init = data.playerInitResponse.data, now = data.fixedClockEpochMs
  delete init.authToken
  const offline = init.offlineReport
  const popup = offline?.previousLoginAt != null && Math.floor((now - offline.previousLoginAt) / 60000) >= offline.minIdleMinutes
  assert.equal(popup, layout !== 'north')
  assert.equal(city.buildings.length, layout === 'partial' ? 8 : 15)
  assert.equal(city.buildOptions.length, layout === 'partial' ? 7 : 0)
  assert.ok(city.buildings.every(b => b.status === 'IDLE'))
  assert.equal(city.gridSize, 6)
  return { now, city, init, layout, popup, deviceId: data.deviceId }
}

// Reuse the real offline-report dismissal. All seven measured frames follow it.
function bindPage(page, fixture, out) {
  const section = sections(readFileSync(nav))
  const body = section('  async function openCity() {', '  const offline = await openCity()') + '\nopenCity'
  return new Script(body).runInNewContext({ page, origin, URL, assert, starter: false, requests: [],
    expectedPopup: fixture.popup, existsSync, path, out, settleTwoFrames: () => settle(page),
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

const center = ([l, t, w, h]) => [l + w / 2, t + h / 2]
const inside = ([x, y], [l, t, w, h], pad = 0) => x >= l - pad && x <= l + w + pad && y >= t - pad && y <= t + h + pad
const stalls = JSON.parse(process.env.MARKET_POINTS || '[[854,617],[854,653]]')
assert.ok(Array.isArray(stalls) && stalls.length === 2 && stalls.every(p => Array.isArray(p) && p.length === 2
  && p.every(Number.isFinite) && p[0] > 0 && p[0] < 1536 && p[1] > 0 && p[1] < 1024)
  && stalls[0][1] < stalls[1][1], 'expected two source points from upper to lower stall')
const heights = ['360', '540', '600']
const digestRows = city => sha(JSON.stringify([city.buildings, city.queues, city.buildOptions]))
const writeCounts = audit => Object.fromEntries(Object.entries(audit.api).filter(([key]) => !key.startsWith('GET ')))

function near(actual, expected, label, tolerance = .02) {
  assert.ok(actual.length === expected.length && actual.every((n, i) => Math.abs(n - expected[i]) <= tolerance),
    label + ': ' + actual + ' vs ' + expected)
}

// As in run17, dispatch is observed, never invoked by this probe. No added listener alters hit testing.
function trace() {
  const scene = window.cc.director.getScene()
  const v = scene.getComponentInChildren('CityPanelView')
  const proto = Object.getPrototypeOf(scene.children[0])
  const dispatch = proto.dispatchEvent
  const probe = window.marketTrace = { v, events: [], calls: [] }
  proto.dispatchEvent = function (event) {
    if (!['touch-start', 'touch-end', 'touch-cancel'].includes(event.type)) return dispatch.call(this, event)
    const p = event.getUILocation()
    const item = { type: event.type, target: this.name, at: [p.x, v.contentHeight - p.y], before: v.selectedId }
    probe.events.push(item)
    try { return dispatch.call(this, event) }
    finally { item.after = v.selectedId }
  }
  for (const key of ['selectBuilding', 'openBuildPicker', 'onUpgrade', 'onCollect', 'onSpeedUp', 'onPause', 'onResume', 'onCancelBuild']) {
    const method = v[key]
    if (typeof method !== 'function') {
      if (key === 'selectBuilding' || key === 'openBuildPicker') throw new Error('missing method ' + key)
      continue
    }
    v[key] = function (...args) {
      probe.calls.push(key === 'selectBuilding' ? [key, args[0].id] : [key])
      return method.apply(this, args)
    }
  }
}

// Measure both the displayed reference sprite and the independent vector decoration in the same engine frame.
function readFrame(stalls) {
  const cc = window.cc, scene = cc.director.getScene()
  const probe = window.marketTrace, v = probe.v
  const canvas = cc.game.canvas.getBoundingClientRect()
  const dpr = window.devicePixelRatio
  const cameras = scene.getComponentsInChildren('cc.Camera')
  function screen(node, x, y) {
    const ui = node.getComponent('cc.UITransform')
    const camera = cameras.find(c => c.enabled && c.node.activeInHierarchy && (c.visibility & node.layer) !== 0)
    const point = camera.worldToScreen(ui.convertToWorldSpaceAR(new cc.Vec3(x, y, 0)))
    return [canvas.left + point.x / dpr, canvas.bottom - point.y / dpr]
  }
  function box(node) {
    const ui = node.getComponent('cc.UITransform')
    const [x, y] = screen(node, -ui.anchorX * ui.width, (1 - ui.anchorY) * ui.height)
    const [r, b] = screen(node, (1 - ui.anchorX) * ui.width, -ui.anchorY * ui.height)
    return [x, y, r - x, b - y].map(n => +n.toFixed(4))
  }
  const ref = v.stage.getChildByName('CityReferenceScene')
  const paving = v.stage.getChildByName('CityGrid').getChildByName('Ground').getChildByName('CityPaving')
  const sprite = ref.getComponent('cc.Sprite'), frame = sprite.spriteFrame
  const size = ref.getComponent('cc.UITransform')
  const projections = stalls.map(([x, y]) => ({
    point: screen(ref, (x / 1536 - size.anchorX) * size.width, (1 - y / 1024 - size.anchorY) * size.height),
    paving: screen(paving, x, -y),
  }))
  const shown = (n, name) => n.activeInHierarchy && (n.name === name || n.children.some(child => shown(child, name)))
  const interactive = n => n.activeInHierarchy && ['Queue', 'ResourcePlate', 'ResourcePlateRight', 'ResourceToggleButton',
    'ReturnMainCityButton', 'TechOpenButton', 'CollectAllButton', 'ZoomInButton', 'ZoomOutButton'].includes(n.name)
  const buttons = [...v.actionButtons].filter(([n]) => n.activeInHierarchy)
  const blockers = [...v.card.children.filter(interactive), ...buttons.map(([n]) => n)]
    .map(n => ({ name: n.name, box: box(n) }))
  const navs = []
  function visit(node) {
    if (!node.activeInHierarchy) return
    if (node.name === 'NavBar') navs.push(node)
    for (const child of node.children) visit(child)
  }
  visit(scene)
  if (navs.length !== 1) throw new Error('expected a single NavBar')
  const nav = box(navs[0])
  const expanded = v.selectionBarBackground.activeInHierarchy
  const details = expanded ? box(v.selectionBarBackground) : null
  const tiles = v.resp.buildings.map(row => {
    const t = v.gridTiles.find(item => item.plate.gridX === row.gridX && item.plate.gridY === row.gridY)
    return { id: row.id, anchor: t.labelAnchor.name, base: screen(t.node, 0, 0),
      shown: [t.labelAnchor, t.nameplate, t.nameLabel.node, t.levelLabel.node].every(n => n.activeInHierarchy),
      hit: box(t.labelAnchor), plate: box(t.nameplate), text: [t.nameLabel.string, t.levelLabel.string] }
  })
  return {
    frame: cc.director.getTotalFrames(), dpr, canvas: [canvas.left, canvas.top, canvas.width, canvas.height],
    reference: { visible: v.referenceStage && ref.activeInHierarchy && sprite.enabled && !!frame.texture && sprite.color.a === 255,
      name: frame.name, size: [frame.originalSize.width, frame.originalSize.height],
      crop: [frame.rect.x, frame.rect.y, frame.rect.width, frame.rect.height], box: box(ref),
      paving: paving.activeInHierarchy && paving.getComponent('cc.Graphics').enabled },
    projected: projections, zoom: v.zoom, stage: [v.stage.position.x, v.stage.position.y], adjusted: v.viewAdjusted,
    nav, details, blockers, tiles, city: { buildings: v.resp.buildings, queues: v.resp.queues, buildOptions: v.resp.buildOptions },
    selected: v.selectedId, mode: v.buildMode, title: v.selectedTitle.node.activeInHierarchy ? v.selectedTitle.string : null,
    actions: buttons.map(([, action]) => action).sort(),
    offline: shown(scene, 'OfflineReport') || shown(scene, '离线汇总知道了'),
    events: probe.events.splice(0), calls: probe.calls.splice(0),
  }
}

function clear(snap, point) {
  const [x, y] = point
  return x > 1 && x < 959 && y > 36 && y < (snap.details ?? snap.nav)[1] - 1
    && !snap.blockers.some(control => inside(point, control.box, 1))
}
function plaque(snap, height) {
  // Selection moves a low building upward. On 360px screens its action bar starts at y=208.
  // Rank by measured distance, skipping candidates that would leave the lower stall behind this bar.
  // This estimate only chooses the plaque. The actual click always uses the next frame's projection.
  const [x, y] = snap.projected[1].point
  const top = height - 152
  const candidates = snap.tiles.filter(tile => tile.shown && clear(snap, center(tile.hit))).map(tile => {
    const point = center(tile.hit)
    const lift = Math.max(0, tile.base[1] + 31 * (5 / 6) * snap.zoom + 12 - top)
    return { id: tile.id, receiver: tile.anchor, point, box: tile.hit, lift,
      distance: Math.hypot(point[0] - x, point[1] - y) }
  }).filter(t => y - t.lift < top - 2).sort((a, b) => a.distance - b.distance)
  assert.ok(candidates.length, 'no adjacent plaque with both stalls clear of details')
  return candidates[0]
}
function stall(snap, index) {
  const point = snap.projected[index].point
  return { point, index, receiver: 'CityStage' }
}

function checkClick(snap, previous) {
  const { action, events, calls } = snap
  if (!action) {
    assert.deepEqual(events, [], 'unexpected initial event')
    assert.deepEqual(calls, [], 'unexpected initial callback')
    return
  }
  assert.ok(snap.frame > previous.frame, 'stale Cocos frame')
  assert.deepEqual(snap.writes, previous.writes, 'additional HTTP write after input')
  assert.ok(clear(previous, action.point), 'target under HUD: ' + action.point)
  assert.equal(events.length, 2, 'one down and release required')
  const [down, up] = events
  assert.equal(down.type, 'touch-start')
  for (const event of events) {
    assert.equal(event.target, action.receiver, 'incorrect receiver at ' + action.point)
    near(event.at, action.point, event.type, 1.01)
  }
  assert.equal(down.before, previous.selected)
  assert.equal(up.before, down.after)
  assert.equal(up.after, snap.selected)
  if (action.id) {
    // Opening a panel can move the plaque before touch-end. Cocos may cancel the release.
    assert.ok(up.type === 'touch-end' || up.type === 'touch-cancel')
    assert.equal(previous.selected, null)
    const tile = previous.tiles.find(t => t.id === action.id)
    assert.ok(tile.shown && tile.anchor === action.receiver)
    near(action.point, center(tile.plate), 'plaque center')
    near(tile.hit, tile.plate, 'plaque hit box')
    assert.deepEqual(calls, [['selectBuilding', action.id]])
    assert.equal(down.after, action.id, 'plaque press must select its building')
  } else {
    assert.equal(up.type, 'touch-end', 'ground release must complete')
    assert.equal(down.target, 'CityStage')
    near(action.point, previous.projected[action.index].point, 'stale stall coordinates')
    assert.ok(!previous.tiles.some(t => t.shown && inside(action.point, t.hit)), 'plaque covers stall')
    assert.equal(down.after, previous.selected, 'ground press changed selection before release')
    assert.equal(up.after, null, 'ground release left panel open')
    assert.deepEqual(calls, [], 'stall intercepted a building or action')
  }
}

function checkFrame(snap, fixture, height, previous, initial) {
  const { reference: ref, stage, zoom } = snap
  assert.equal(snap.dpr, 1)
  near(snap.canvas, [0, 0, 960, height], 'canvas')
  assert.equal(snap.offline, false)
  assert.equal(snap.mode, false)
  assert.equal(snap.adjusted, false)
  assert.equal(snap.cityHash, digestRows(fixture.city), 'buildings, queues or build options changed')
  assert.equal(ref.name, 'city-base-v2')
  assert.ok(ref.visible && ref.paving, 'inactive reference or paving')
  assert.deepEqual(ref.size, [1536, 1024])
  assert.deepEqual(ref.crop, [0, 0, 1536, 1024])
  near([zoom], [height === 360 ? .6 : .95], 'default zoom')
  near(ref.box, [480 + stage[0] - 480 * zoom, height / 2 - stage[1] - 320 * zoom, 960 * zoom, 640 * zoom], 'reference')
  const [x, y, w, h] = ref.box
  assert.equal(snap.projected.length, stalls.length)
  for (const [i, [u, v]] of stalls.entries()) {
    near(snap.projected[i].point, [x + w * u / 1536, y + h * v / 1024], 'source projection ' + i)
    near(snap.projected[i].paving, snap.projected[i].point, 'paving drift ' + i)
  }
  checkClick(snap, previous)
  const row = fixture.city.buildings.find(b => b.id === snap.action?.id)
  assert.equal(snap.selected, row?.id ?? null, 'selected identity')
  assert.equal(snap.title, row ? row.name + ' Lv' + row.level : null, 'detail title')
  const actions = fixture.city.buildOptions.length ? ['build'] : []
  if (row) actions.push('upgrade')
  assert.deepEqual(snap.actions, actions, 'visible actions')
  assert.equal(snap.tiles.length, fixture.city.buildings.length)
  if (row) {
    near(snap.details, [0, height - 152, 960, 76], 'detail background')
    assert.ok(snap.tiles.some(t => t.id === row.id && t.shown), 'selected caption missing')
  } else {
    assert.equal(snap.details, null)
    if (initial) near(stage, initial.stage, 'camera not restored')
  }
  for (const tile of snap.tiles) {
    const b = fixture.city.buildings.find(b => b.id === tile.id)
    assert.equal(tile.anchor, 'LabelAnchor-' + (b.gridY * 6 + b.gridX))
    assert.deepEqual(tile.text, [b.name, b.level + '级'])
  }
}

function checkTransport(audit, errors) {
  assert.equal(audit.blocked.length, 0, 'unexpected network traffic')
  for (const key of ['POST /player/init', 'GET /city/list']) assert.ok(audit.api[key] > 0, 'missing ' + key)
  assert.ok(audit.httpRewrites > 0 && audit.wsRewrites > 0 && audit.sockets > 0 && audit.binds > 0, 'unbound transport')
  assert.deepEqual(errors, [], 'page, console or loading errors')
}
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
function manifest(file) {
  const full = localPath(file)
  const bytes = readFileSync(full)
  const rows = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
  assert.ok(Array.isArray(rows) && rows.length, 'empty manifest ' + full)
  return { full, hash: sha(bytes), rows }
}
function entries(rows, root, source) {
  const result = {}
  for (const { Path: file, Hash: digest } of rows) {
    assert.ok(typeof file === 'string' && file && /^[a-f0-9]{64}$/i.test(digest), 'invalid manifest row')
    const candidate = path.isAbsolute(file) ? localPath(file) : path.resolve(root, file)
    const full = realpathSync(candidate)
    const key = path.relative(root, full).split(path.sep).join('/')
    assert.ok(key && !key.startsWith('../') && !path.isAbsolute(key) && !Object.hasOwn(result, key),
      'unexpected or duplicate manifest path: ' + file)
    const expected = digest.toLowerCase()
    if (source) {
      assert.ok(key.startsWith('client/assets/'), 'unexpected source path ' + key)
      assert.equal(fileHash(key), expected, 'checkout source mismatch ' + key)
    }
    assert.equal(fileHash(full), expected, 'build input or output mismatch ' + key)
    result[key] = expected
  }
  return result
}
function bundleIdentity(web) {
  const dir = process.env.MARKET_MANIFEST_DIR
  const source = manifest(process.env.MARKET_INPUTS || path.join(dir || '.', 'inputs.json'))
  const build = manifest(process.env.MARKET_BUNDLE || path.join(dir || '.', 'bundle.json'))
  const sourceFiles = entries(source.rows, path.resolve(web, '../../..'), true)
  const buildFiles = entries(build.rows, web, false)
  for (const file of [view, 'client/assets/scripts/game/city/CitySceneAnchors.ts']) {
    assert.equal(sourceFiles[file], inputs[file], 'required source missing or changed: ' + file)
  }
  for (const file of ['index.html', 'application.js', 'assets/main/index.js']) {
    assert.ok(Object.hasOwn(buildFiles, file), 'required bundle file missing: ' + file)
  }
  return { source: { path: source.full, sha256: source.hash, files: sourceFiles },
    build: { path: build.full, sha256: build.hash, files: buildFiles } }
}

async function runCase(browser, web, folder, layout, height, bundle) {
  const fixture = fixtureFor(layout)
  const { out, http, ws, audit } = setup(fixture, web, folder)
  mkdirSync(out)
  const evidence = { layout, height, fixtureHash: hashes[layout], source: stalls,
    sourceManifest: bundle.source.sha256, buildManifest: bundle.build.sha256,
    cleanup: false, audit, errors: [], phases: [], status: 'FAILED' }
  let context, page
  try {
    context = await browser.newContext({ viewport: { width: 960, height }, deviceScaleFactor: 1, serviceWorkers: 'block' })
    await context.route(() => true, http)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(deviceId => localStorage.setItem('ironoath.deviceId', deviceId), fixture.deviceId)
    page = await context.newPage()
    page.on('pageerror', error => evidence.errors.push(error.message))
    page.on('console', msg => { if (msg.type() === 'error') evidence.errors.push(msg.text()) })
    page.on('requestfailed', request => evidence.errors.push([new URL(request.url()).pathname, request.failure()?.errorText]))
    const openCity = bindPage(page, fixture, out)
    evidence.dismissal = await openCity()
    if (evidence.dismissal) evidence.offlineHash = fileHash(path.join(out, 'before-dismiss.png'))
    await page.evaluate(trace)
    let previous, initial
    async function phase(name, action = null) {
      if (action) await page.mouse.click(...action.point)
      await settle(page)
      const snap = { name, action, ...await page.evaluate(readFrame, stalls), writes: writeCounts(audit) }
      snap.cityHash = digestRows(snap.city)
      delete snap.city
      const png = await page.screenshot({ path: path.join(out, name + '.png') })
      snap.sha256 = sha(png)
      const { tiles, blockers, ...record } = snap
      record.intercepts = snap.projected.map(({ point }) => [
        ...blockers.filter(control => inside(point, control.box)).map(control => control.name),
        ...tiles.filter(t => t.shown && inside(point, t.hit)).map(t => t.anchor),
      ])
      evidence.phases.push(record)
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [960, height])
      checkFrame(snap, fixture, height, previous, initial)
      checkTransport(audit, evidence.errors)
      previous = snap
      return snap
    }
    initial = await phase('initial')
    for (const i of [0, 1]) await phase('idle-' + i, stall(previous, i))
    for (const i of [0, 1]) {
      await phase('selected-' + i, plaque(previous, height))
      await phase('dismissed-' + i, stall(previous, i))
    }
    assert.equal(evidence.phases.length, 7)
    assert.deepEqual(writeCounts(audit), initial.writes)
    for (const [file, digest] of Object.entries(bundle.build.files)) {
      assert.equal(audit.files[file], digest, 'served bundle mismatch: ' + file)
    }
    assert.ok(Object.values(audit.files).includes(inputs[map]), 'reference image missing from served files')
    evidence.status = 'PASS'
  } catch (error) {
    evidence.error = error.stack ?? error.message
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, 'failure.png'), timeout: 3000 }).catch(() => {})
  } finally {
    try {
      await context?.close()
      evidence.cleanup = true
      if (evidence.status === 'PASS') {
        checkTransport(audit, evidence.errors)
        assert.deepEqual(writeCounts(audit), evidence.phases[0].writes)
      }
    } catch (error) {
      evidence.status = 'FAILED'
      evidence.cleanupError = error.message
    }
    const served = Object.entries(audit.files).sort(([a], [b]) => a.localeCompare(b))
    evidence.assets = { count: served.length, sha256: sha(JSON.stringify(served)), reference: inputs[map] }
    delete audit.files
    save(path.join(out, 'report.actual.json'), evidence)
  }
  return { folder: path.basename(out), layout, height, status: evidence.status, cleanup: evidence.cleanup,
    phases: evidence.phases.length, error: evidence.error ?? evidence.cleanupError, blocked: audit.blocked.length,
    reportSha256: fileHash(path.join(out, 'report.actual.json')) }
}

// Historical run17 plaque geometry plus synthesized state transitions. No page, server or outputs.
function offlineFrame(fixture, height, action, previous) {
  const layout = fixture.layout === 'partial' ? 'north' : fixture.layout
  const archived = path.join(path.dirname(nav), height + '-' + layout + '-nav/captions.json')
  const [s] = JSON.parse(readFileSync(archived))
  const row = fixture.city.buildings.find(b => b.id === action?.id)
  const shift = action?.lift ?? 0
  const stage = [s.x, s.y + shift]
  const zoom = s.zoom
  const box = [480 + s.x - 480 * zoom, height / 2 - stage[1] - 320 * zoom, 960 * zoom, 640 * zoom]
  const projected = stalls.map(([x, y]) => {
    const point = [480 + s.x + (x - 768) * zoom / 1.6, height / 2 - stage[1] + (y - 512) * zoom / 1.6]
    return { point, paving: [...point] }
  })
  const tiles = fixture.city.buildings.map(b => {
    const anchor = 'LabelAnchor-' + (b.gridY * 6 + b.gridX)
    const t = s.tiles.find(t => t.anchor === anchor)
    return { id: b.id, anchor, base: t.base, hit: t.boxes[0], plate: t.boxes[1],
      shown: t.shown.every(Boolean), text: [b.name, b.level + '级'] }
  })
  const selected = row?.id ?? null
  const events = []
  if (action) {
    const before = previous.selected, after = selected ?? before
    events.push({ type: 'touch-start', target: action.receiver, at: [...action.point], before, after },
      { type: 'touch-end', target: action.receiver, at: [...action.point], before: after, after: selected })
  }
  return { action, frame: (previous?.frame ?? 0) + 3, stage, zoom, canvas: s.canvas, dpr: 1,
    reference: { name: 'city-base-v2', visible: true, paving: true, box, size: [1536, 1024], crop: [0, 0, 1536, 1024] },
    tiles, nav: s.nav, blockers: s.hud, projected, selected, details: row ? [0, height - 152, 960, 76] : null,
    mode: false, adjusted: false, offline: false, events, calls: row ? [['selectBuilding', row.id]] : [],
    title: row ? row.name + ' Lv' + row.level : null, cityHash: digestRows(fixture.city), writes: { 'POST /player/init': 1 },
    actions: [...(fixture.layout === 'partial' ? ['build'] : []), ...(row ? ['upgrade'] : [])] }
}

async function selfTest() {
  let phases = 0, negatives = 0
  const chosen = {}
  const reject = f => { assert.throws(f); negatives++ }
  for (const layout of Object.keys(hashes)) {
    const fixture = fixtureFor(layout)
    const routes = makeRoutes(fixture, () => Buffer.from('http://localhost:8080 ws://localhost:8080/ws'))
    const request = (url, method = 'GET') => routes.http({ request: () => ({ url: () => url, method: () => method }),
      fulfill: reply => reply, abort: reason => reason })
    assert.equal((await request(origin + '/application.js')).body, origin + ' ' + socketUrl)
    assert.equal((await request(origin + '/city/list')).json.data, fixture.city)
    assert.equal((await request(origin + '/player/init', 'POST')).json.data.authToken, undefined)
    let receive
    await routes.ws({ url: () => socketUrl, onMessage: fn => { receive = fn }, send: msg => assert.equal(JSON.parse(msg).type, 'connected') })
    receive('{"type":"bind"}')
    checkTransport(routes.audit, [])
    for (const [url, method] of [['https://example.invalid/'], [origin + '/city/list', 'POST'], [origin + '/city/upgrade', 'POST'],
      [origin + '/unlisted'], [origin + '/assets%2f..%2fx.js']]) {
      assert.equal(await request(url, method), 'blockedbyclient')
      negatives++
    }
    await routes.ws({ url: () => 'ws://example.invalid/ws', close: e => assert.equal(e.code, 1008) })
    assert.equal(routes.audit.blocked.length, 6)
    negatives++
    reject(() => checkTransport(routes.audit, []))
    assert.equal(typeof bindPage({}, fixture, '.'), 'function')
    for (const height of heights.map(Number)) {
      let previous, initial
      function check(action) {
        const snap = offlineFrame(fixture, height, action, previous)
        const verify = value => checkFrame(value, fixture, height, previous, initial)
        verify(snap)
        phases++
        const mutate = fn => {
          const candidate = structuredClone(snap)
          fn(candidate)
          reject(() => verify(candidate))
        }
        if (!action) {
          mutate(s => { s.offline = true })
          mutate(s => { s.reference.box[1]++ })
          mutate(s => { s.projected[1].paving[0]++ })
        } else {
          mutate(s => { s.events[0].target = 'Grid-5' })
          mutate(s => { s.writes['POST /ops/track/batch'] = 1 })
          mutate(s => { s.cityHash = 'modified' })
          mutate(s => { s.calls.push(['onUpgrade']) })
          if (action.id) mutate(s => { s.title = null })
          else {
            mutate(s => { s.events[0].after = 'unexpected' })
            mutate(s => { s.events[1].type = 'touch-cancel' })
            mutate(s => { s.action.point[1] += .5 })
          }
        }
        previous = snap
        return snap
      }
      initial = check(null)
      for (const i of [0, 1]) check(stall(previous, i))
      for (const i of [0, 1]) {
        const target = plaque(previous, height)
        chosen[height + '-' + layout] = target.receiver
        check(target)
        if (height === 360) assert.ok(previous.projected[1].point[1] < height - 152)
        check(stall(previous, i))
      }
    }
  }
  assert.equal(phases, 84)
  console.log(JSON.stringify({ status: 'PASS', mode: 'offline simulation', phases, negatives, chosen }))
}
function choose(value, allowed) {
  if (!value || value === 'all') return allowed
  assert.ok(allowed.includes(value), 'expected ' + allowed.join('|') + '|all')
  return [value]
}
async function run(args) {
  assert.ok(args.length >= 2 && args.length <= 4, 'expected <web-mobile> <fresh-dir> [layout] [height]')
  const [webPath, outPath, layoutArg, heightArg] = args
  const layouts = choose(layoutArg, Object.keys(hashes))
  const selectedHeights = choose(heightArg, heights).map(Number)
  const { web, out } = setup(fixtureFor(layouts[0]), webPath, outPath)
  assert.equal(localPath(outPath), out)
  const bundle = bundleIdentity(web)
  const evidence = { scope: 'LOCAL_HTTP_WS_FIXTURE', web, inputs, layouts, heights: selectedHeights, status: 'FAILED',
    node: process.version, bundle, cases: [], cleanup: false }
  mkdirSync(out)
  let browser
  try {
    const { chromium } = await load(path.resolve('node_modules/playwright/index.mjs'))
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
    evidence.chromium = browser.version()
    for (const height of selectedHeights) for (const layout of layouts) {
      const folder = path.join(out, height + '-' + layout)
      const row = await runCase(browser, web, folder, layout, height, bundle)
      evidence.cases.push(row)
      console.log(row.folder, row.status, row.phases, row.error?.split('\n')[0] ?? '')
    }
    assert.equal(evidence.cases.length, layouts.length * selectedHeights.length)
    assert.ok(evidence.cases.every(row => row.status === 'PASS' && row.cleanup && !row.blocked), 'failed market cases')
    assert.deepEqual(bundleIdentity(web), bundle, 'web root changed')
    for (const [file, digest] of Object.entries(inputs)) assert.equal(fileHash(file), digest, file + ' changed')
    evidence.status = 'PASS'
  } catch (error) {
    evidence.error = error.stack ?? error.message
  } finally {
    try {
      await browser?.close()
      evidence.cleanup = true
    } catch (error) {
      evidence.cleanupError = error.message
      evidence.status = 'FAILED'
    }
    save(path.join(out, 'market.json'), evidence)
  }
  if (evidence.status !== 'PASS') process.exitCode = 1
}
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--self-test') await selfTest()
else if (args.length === 2 && args[0] === '--verify-manifests') {
  const bundle = bundleIdentity(realpathSync(localPath(args[1])))
  console.log(JSON.stringify({ status: 'PASS', source: Object.keys(bundle.source.files).length,
    build: Object.keys(bundle.build.files).length, manifests: [bundle.source.sha256, bundle.build.sha256] }))
} else await run(args)
