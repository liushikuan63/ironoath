/** #2813. Run from the release checkout with Node 20.
 *  node ownership-fixture-2813.mjs <web-mobile> <fresh-dir> [layout|all] [height|all] [state|all]
 *  node ownership-fixture-2813.mjs --self-test     (no browser, network or writes)
 *  Default matrix: north/mixed/south x 360/540/600. Each of the five idle hits starts
 *  at the restored default camera. Synthetic wall and workshop statuses use separate local contexts.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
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
const art = path.resolve('tmp/city-art04-a16-20261222-run16/a16-opaque136.mjs')
const nav = path.resolve('tmp/city-art04-a16-20261222-run17/a16-lift167.mjs')
const view = 'client/assets/scripts/scene/CityPanelView.ts'
const files = [adapter, transport, art, nav, view, 'client/assets/scripts/game/city/CitySceneAnchors.ts']
const hashes = {
  north: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
  mixed: '5e1ce807342632b85092ac1a1784bfac8e2f6ffe2e0201aadf684097e3560fad',
  south: '8bbffb93668003c675f0e25b57492cd5e6ee74301371b65a9274f990986ac4ae',
}
const states = ['IDLE', 'PAUSED', 'UPGRADING', 'WORKSHOP_PAUSED', 'WORKSHOP_UPGRADING']
const targets = [
  { key: 'wall-plate', type: 'wall' },
  { key: 'west-tower', type: 'wall', part: 'GateTowerWest', spot: [.62, .46] },
  { key: 'east-tower', type: 'wall', part: 'GateTowerEast', spot: [.38, .46] },
  { key: 'workshop-plate', type: 'siege_workshop' },
  { key: 'workshop-body', type: 'siege_workshop', part: 'BuildingIcon', spot: [.46, .4] },
]
function targetsFor(state) {
  if (state === 'IDLE') return targets
  return targets.filter(target => target.key === (state.startsWith('WORKSHOP_') ? 'workshop-plate' : 'wall-plate'))
}
const { PNG } = createRequire(import.meta.url)(path.resolve('node_modules/playwright-core/lib/utilsBundle.js'))
const images = {}
for (const type of ['wall', 'siege_workshop']) {
  const file = 'client/assets/resources/ui/generated/buildings/building-' + type.replaceAll('_', '-') + '-v1.png'
  files.push(file, file + '.meta')
  const uuid = JSON.parse(readFileSync(file + '.meta', 'utf8')).uuid
  const compact = uuid.slice(0, 2) + Buffer.from(uuid.replaceAll('-', '').slice(2), 'hex').toString('base64')
  images[type] = { uuid, compact, pixels: PNG.sync.read(readFileSync(file)) }
}
const inputs = Object.fromEntries(files.map(file => [file, fileHash(file)]))
assert.equal(inputs[art], '9f2807aacbfdef711532c7bed5a819ab911195944f22c1cb9f85df76b90cbb51', 'changed run16 geometry reader')
assert.equal(inputs[nav], '756dab34671aa6994c8d7b50f79f33aeab00b079ca84e10d5252d3c143b585d2', 'changed run17 controls')

function fixtureFor(layout, state) {
  assert.ok(Object.hasOwn(hashes, layout) && states.includes(state), 'invalid layout or state')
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
  assert.equal(city.buildings.length, 15)
  assert.equal(city.buildOptions.length, 0)
  assert.ok(city.buildings.every(b => b.status === 'IDLE'))
  assert.equal(city.gridSize, 6)
  for (const type of ['wall', 'siege_workshop']) assert.equal(city.buildings.filter(b => b.configId === type).length, 1)
  const wall = city.buildings.find(b => b.configId === 'wall')
  const active = state.startsWith('WORKSHOP_') ? city.buildings.find(b => b.configId === 'siege_workshop') : wall
  const status = state.replace('WORKSHOP_', '')
  if (status !== 'IDLE') {
    // One queue only. Fix half progress and leave ample time to capture the active bar.
    Object.assign(active, { status, startedAt: now - 150000, finishAt: now + 150000,
      totalSeconds: 300, remainingSeconds: status === 'PAUSED' ? 0 : 150, progress: 5000 })
    city.queues.used = 1
  }
  return { now, city, init, layout, state, popup, deviceId: data.deviceId, wall, active }
}

// Keep the run16 UV projection and the run17 real dismiss/touch trace. No server bootstrap,
// HTTP handlers, mutations or executable entry points from either file are included.
function bindPage(page, fixture, out) {
  const section = sections(readFileSync(nav))
  const geometry = sections(readFileSync(art))
  const body = [
    geometry('  async function readGeometry() {', '  const geometry = await readGeometry()'),
    section('  async function openCity() {', '  const offline = await openCity()'),
    'async function trace() {',
    section('  await page.evaluate(() => {\n    const scene = window.cc.director.getScene()\n    const find = n =>',
      '  async function phase(name, selected, adjusted=false) {'),
    '}',
    'async function snapshot() {',
    section('    const snap = await page.evaluate(() => {', "    const png = path.join(out,name+'.png')"),
    'return snap }',
    '({readGeometry, openCity, trace, snapshot})',
  ].join('\n')
  return new Script(body).runInNewContext({ page, origin, URL, assert, starter: false, requests: [],
    expectedPopup: fixture.popup, existsSync, path, out,
    settleTwoFrames: () => settle(page),
  }, { contextCodeGeneration: { strings: false, wasm: false } })
}
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

const center = ([l, t, w, h]) => [l + w / 2, t + h / 2]
const inside = ([x, y], [l, t, w, h], pad = 0) => x >= l - pad && x <= l + w + pad && y >= t - pad && y <= t + h + pad
const overlaps = ([x, y, w, h], [l, t, a, b]) => x < l + a && x + w > l && y < t + b && y + h > t
function near(a, b, note, epsilon = .01) {
  assert.ok(a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) <= epsilon), note + ' ' + a + ' vs ' + b)
}
function diamond(geometry, row, [x, y]) {
  const shape = geometry.footprintRects.find(f => f.grid.join() === row.grid.join())
  const [[l, t], , [r, b]] = shape.corners
  return Math.abs((2 * x - l - r) / (r - l)) + Math.abs((2 * y - t - b) / (b - t))
}
function pixelAt(frame, [x, y]) {
  const [[l, t], [right, top], , [left, bottom]] = frame.corners
  const ux = right - l, uy = top - t, vx = left - l, vy = bottom - t
  const det = ux * vy - uy * vx
  assert.ok(Number.isFinite(det) && Math.abs(det) > 1, 'degenerate artwork')
  const u = ((x - l) * vy - (y - t) * vx) / det
  const v = ((y - t) * ux - (x - l) * uy) / det
  if (!(u > 0 && u < 1 && v > 0 && v < 1)) return null
  const [sx, sy, w, h] = frame.trim ? frame.crop : [0, 0, ...frame.originalSize]
  return [Math.floor(sx + u * w), Math.floor(sy + v * h)]
}
function plan(geometry, overview, target) {
  const row = geometry.buildings.find(b => b.type === target.type)
  const tile = overview.tiles.find(t => t.id === row.id)
  const blockers = [...overview.hud.map(h => h.box), overview.nav]
  assert.ok(row.active && tile.shown.every(Boolean) && row.name === tile.text[0])
  near(row.plateHit, tile.boxes[0], target.key + ' tap region')
  const usable = p => inside(p, [0, 0, ...geometry.viewport], -1) && p[1] >= 36
    && blockers.every(box => !inside(p, box, 1))
  if (!target.part) {
    const point = center(row.plate).map(Math.round)
    assert.ok(usable(point) && inside(point, row.plateHit, -1), target.key + ' blocked')
    assert.ok(geometry.buildings.every(b => b === row || !inside(point, b.plateHit, 1)), 'other plaque intercepts ' + target.key)
    return { ...target, point, id: row.id, receiver: tile.anchor }
  }
  const frame = row.type === 'wall' ? row.towers.find(t => t.name === target.part) : row.iconFrame
  assert.ok(frame?.active && frame.loaded && frame.enabled && frame.opacity === 255 && !frame.rotated, target.key + ' sprite')
  assert.equal(frame.parent, row.node)
  assert.equal(frame.name, target.part)
  const { pixels, uuid, compact } = images[row.type]
  const ids = [frame.imageId, frame.textureId].filter(Boolean)
  assert.ok(ids.length && ids.every(id => [uuid, compact].includes(id.split('@')[0])), target.key + ' source')
  assert.deepEqual(frame.textureSize, [pixels.width, pixels.height])
  assert.equal(frame.trim, row.type === 'wall')
  if (row.type === 'wall') {
    const west = target.part === 'GateTowerWest'
    assert.deepEqual(frame.crop, west ? [20, 37, 84, 149] : [138, 55, 112, 161])
    assert.ok(west ? center(frame.bounds)[0] < row.plateCenter[0] : center(frame.bounds)[0] > row.plateCenter[0])
  }
  // Choose by the independent source PNG, excluding all ground diamonds, plaques,
  // HUD and foreign frames. An opaque point cannot pass via the base shortcut.
  const others = geometry.buildings.flatMap(b => b.iconActive ? [b.iconFrame] : b.towers).filter(f => f !== frame)
  const [l, t, w, h] = frame.bounds
  const cx = l + w * target.spot[0], cy = t + h * target.spot[1]
  const candidates = []
  for (let y = Math.ceil(t + 1); y < t + h - 1; y++) {
    for (let x = Math.ceil(l + 1); x < l + w - 1; x++) {
      const point = [x, y]
      const pixel = pixelAt(frame, point)
      if (!pixel || !usable(point)) continue
      const alpha = pixels.data[(pixel[1] * pixels.width + pixel[0]) * 4 + 3]
      if (!(alpha >= 220) || others.some(f => inside(point, f.bounds, .2))) continue
      if (!geometry.buildings.every(b => !inside(point, b.plateHit, 1) && diamond(geometry, b, point) > 1.02)) continue
      const grid = geometry.buildings.find(b => inside(point, b.tile, .2))
      candidates.push({ point, pixel, alpha, grid: grid?.node ?? null, distance: Math.hypot(x - cx, y - cy) })
    }
  }
  candidates.sort((a, b) => Number(!!a.grid) - Number(!!b.grid) || a.distance - b.distance)
  assert.ok(candidates.length, target.key + ' no exposed solid pixel')
  const sample = candidates[0]
  return { ...target, id: row.id, ...sample, receiver: sample.grid ?? 'CityStage' }
}
function statusMarks(shot, plate, state) {
  if (state === 'IDLE') return []
  const [x, y, w, h] = plate, s = h / 22
  const marks = state === 'PAUSED'
    ? [{ name: 'paused', box: [x - 8 * s, y + h / 2 - 3 * s, 6 * s, 6 * s], color: [200, 96, 64] }]
    : [{ name: 'progress', box: [x + w / 2 - 30 * s, y + h, 24 * s, 4 * s], color: [184, 134, 11] },
       { name: 'track', box: [x + w / 2 + 12 * s, y + h, 18 * s, 4 * s], color: [40, 33, 27] }]
  return marks.map(mark => {
    const [l, t, width, height] = mark.box
    const samples = []
    for (let j = Math.ceil(t - .5); j < t + height - .5; j++) {
      for (let i = Math.ceil(l - .5); i < l + width - .5; i++) {
        assert.ok(i >= 0 && i < shot.width && j >= 0 && j < shot.height, mark.name + ' clipped')
        const offset = 4 * (j * shot.width + i)
        const rgb = [...shot.data.subarray(offset, offset + 3)]
        if (mark.color.every((v, c) => Math.abs(v - rgb[c]) <= 8)) samples.push([i, j, ...rgb])
      }
    }
    assert.ok(samples.length >= (state === 'PAUSED' ? 2 : Math.floor(width * .5)), mark.name + ' missing pixels ' + JSON.stringify(mark))
    return { ...mark, count: samples.length, sample: samples[0] }
  })
}

async function feedback(page) {
  return page.evaluate(() => {
    const view = window.cityView
    return { status: view.selectedStatus.node.activeInHierarchy ? view.selectedStatus.string : null,
      expanded: view.selectionBarBackground.activeInHierarchy, mode: view.buildMode, reference: view.referenceStage,
      actions: Array.from(view.actionButtons).filter(([n]) => n.activeInHierarchy).map(([, action]) => action).sort(),
      rows: view.resp.buildings.map(b => [b.id, b.configId, b.gridX, b.gridY, b.status, b.level]) }
  })
}
function checkSnapshot(snap, fixture, height, action, overview) {
  assert.equal(snap.offline, false)
  assert.equal(snap.reference, true)
  assert.equal(snap.mode, false)
  assert.equal(snap.adjusted, false)
  near([snap.zoom], [height === 360 ? .6 : .95], 'default zoom', .0001)
  near(snap.canvas, [0, 0, 960, height], 'canvas')
  assert.ok(snap.nav[2] > 0 && snap.nav[3] > 0 && Math.abs(snap.nav[1] + snap.nav[3] - height) <= 12, 'nav')
  assert.equal(snap.tiles.length, fixture.city.buildings.length)
  assert.deepEqual(snap.rows, fixture.city.buildings.map(b => [b.id, b.configId, b.gridX, b.gridY, b.status, b.level]))
  const selected = fixture.city.buildings.find(b => b.id === action?.id)
  assert.equal(snap.selected, selected?.id ?? null, 'selection')
  assert.equal(snap.expanded, !!selected, 'detail visibility')
  assert.equal(snap.title, selected ? selected.name + ' Lv' + selected.level : null, 'title')
  assert.equal(snap.bottom, selected ? height - 152 : snap.nav[1], 'detail or nav top')
  if (!action) assert.deepEqual(snap.events, [])
  else {
    assert.deepEqual(snap.events.map(e => e.target), [action.receiver], 'Cocos receiver')
    near(snap.events[0].at, action.point, 'Cocos touch', 1.01)
  }
  if (!selected) {
    assert.equal(snap.status, null)
    assert.deepEqual(snap.actions, [])
    if (overview) {
      near([snap.x, snap.y], [overview.x, overview.y], 'default position restored')
      assert.deepEqual(snap.tiles, overview.tiles, 'default tiles restored')
    }
  } else if (selected.status === 'IDLE') {
    assert.equal(snap.status, '空闲')
    assert.deepEqual(snap.actions, ['upgrade'])
  } else if (selected.status === 'PAUSED') {
    assert.equal(snap.status, '已暂停（倒计时不走）')
    assert.deepEqual(snap.actions, ['cancel', 'resume'])
  } else {
    assert.match(snap.status, /^升级中\s*·\s*5\d%\s*·/)
    assert.deepEqual(snap.actions, ['cancel', 'pause', 'speedAd', 'speedGold'])
  }
  const blockers = [...snap.hud, { name: 'nav', box: snap.nav }]
  for (const tile of snap.tiles) {
    const b = fixture.city.buildings.find(b => b.id === tile.id)
    assert.ok(b && b.configId === tile.type && tile.grid === 'Grid-' + (b.gridY * 6 + b.gridX), 'instance binding')
    assert.deepEqual(tile.text, [b.name, b.level + '级'])
    assert.ok(tile.shown.every(active => active === tile.shown[0]), 'partial caption ' + tile.type)
    if (!tile.shown[0]) {
      assert.ok(selected && selected.id !== tile.id, 'hidden ' + tile.type)
      continue
    }
    near(tile.boxes[0], tile.boxes[1], tile.type + ' plate/hit')
    const boxes = [...tile.boxes]
    if (tile.id === fixture.active.id) boxes.push(...snap.marks.map(m => m.box))
    for (const box of boxes) {
      const [x, y, w, h] = box
      assert.ok(w > 0 && h > 0 && x >= 0 && x + w <= 960 && y >= 35.99 && y + h <= snap.bottom + .01,
        tile.type + ' outside city ' + box + ' bottom=' + snap.bottom)
      for (const control of blockers) assert.ok(!overlaps(box, control.box), tile.type + ' covered by ' + control.name)
    }
  }
  const wall = snap.tiles.find(t => t.type === 'wall'), workshop = snap.tiles.find(t => t.type === 'siege_workshop')
  if (wall.shown[0] && workshop.shown[0]) {
    const [owner, neighbor] = fixture.active.id === wall.id ? [wall, workshop] : [workshop, wall]
    for (const mark of [owner.boxes[0], ...snap.marks.map(m => m.box)]) {
      assert.ok(neighbor.boxes.every(b => !overlaps(mark, b)), 'wall and workshop captions overlap')
    }
  }
}
function checkTransport(audit, errors) {
  assert.equal(audit.blocked.length, 0, 'unexpected network traffic')
  for (const key of ['POST /player/init', 'GET /city/list']) assert.ok(audit.api[key] > 0, 'missing ' + key)
  assert.ok(audit.httpRewrites > 0 && audit.wsRewrites > 0 && audit.sockets > 0 && audit.binds > 0, 'unbound transport')
  assert.deepEqual(errors, [], 'page, console or loading errors')
}
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
async function runCase(browser, web, folder, layout, height, state) {
  const fixture = fixtureFor(layout, state)
  const { out, http, ws, audit } = setup(fixture, web, folder)
  mkdirSync(out)
  const evidence = { layout, height, state, source: state === 'IDLE' ? 'ORIGINAL' : 'SYNTHETIC_' + fixture.active.configId.toUpperCase(),
    fixtureHash: hashes[layout], active: fixture.active, cleanup: false, audit, errors: [], phases: [], status: 'FAILED' }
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
    const api = bindPage(page, fixture, out)
    evidence.dismissal = await api.openCity()
    if (evidence.dismissal) evidence.offlineHash = fileHash(path.join(out, 'before-dismiss.png'))
    await api.trace()
    const geometry = await api.readGeometry()
    save(path.join(out, 'geometry.json'), geometry)
    assert.deepEqual(geometry.viewport, [960, height])
    assert.deepEqual(geometry.canvas, geometry.viewport)
    assert.deepEqual(geometry.content, geometry.viewport)
    assert.equal(geometry.dpr, 1)
    assert.equal(geometry.viewAdjusted, false)
    assert.equal(geometry.buildings.length, 15)
    assert.equal(geometry.footprintRects.length, 36)
    async function phase(name, action, overview) {
      if (action) await page.mouse.click(...action.point)
      await settle(page)
      const snap = { name, action, ...await api.snapshot(), ...await feedback(page), marks: [] }
      evidence.phases.push(snap)
      const png = await page.screenshot({ path: path.join(out, name + '.png') })
      snap.sha256 = sha(png)
      const pixels = PNG.sync.read(png)
      assert.deepEqual([pixels.width, pixels.height], [960, height])
      const owner = snap.tiles.find(t => t.id === fixture.active.id)
      if (owner.shown[0]) snap.marks = statusMarks(pixels, owner.boxes[1], fixture.active.status)
      checkSnapshot(snap, fixture, height, action, overview)
      return snap
    }
    const initial = await phase('initial')
    const dismiss = { key: 'dismiss', point: height === 360 ? [214, 145] : [60, 240], receiver: 'CityStage' }
    const plans = targetsFor(state).map(t => plan(geometry, initial, t))
    evidence.plans = plans
    for (const action of plans) {
      await phase(action.key, action, initial)
      await phase(action.key + '-closed', dismiss, initial)
    }
    assert.equal(evidence.phases.length, 1 + 2 * targetsFor(state).length)
    checkTransport(audit, evidence.errors)
    evidence.status = 'PASS'
  } catch (error) {
    evidence.error = error.stack ?? error.message
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(out, 'failure.png'), timeout: 3000 }).catch(() => {})
  } finally {
    try {
      await context?.close()
      evidence.cleanup = true
      if (evidence.status === 'PASS') checkTransport(audit, evidence.errors)
    } catch (error) {
      evidence.status = 'FAILED'
      evidence.cleanupError = error.message
    }
    save(path.join(out, 'report.actual.json'), evidence)
  }
  return { folder: path.basename(out), layout, height, state, status: evidence.status, cleanup: evidence.cleanup,
    phases: evidence.phases.length, error: evidence.error ?? evidence.cleanupError, blocked: audit.blocked.length,
    reportSha256: fileHash(path.join(out, 'report.actual.json')) }
}

async function selfTest() {
  let sites = 0, captions = 0, negatives = 0, paused = 0
  const reject = f => { assert.throws(f); negatives++ }
  for (const layout of Object.keys(hashes)) {
    const fixture = fixtureFor(layout, 'IDLE')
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
    for (const state of states) {
      const fresh = fixtureFor(layout, state)
      assert.equal(fresh.active.status, state.replace('WORKSHOP_', ''))
      assert.equal(fresh.city.queues.used, state === 'IDLE' ? 0 : 1)
      assert.equal(fixture.wall.status, 'IDLE')
      bindPage({}, fresh, '.')
    }
    for (const height of [360, 540, 600]) {
      const dir = path.join(path.dirname(art), height + '-' + layout + (layout === 'north' ? '-art' : '-wing'))
      const geometry = JSON.parse(readFileSync(path.join(dir, 'geometry.json')))
      const archive = path.join(path.dirname(nav), height + '-' + layout + '-nav/captions.json')
      const [initial, selected] = JSON.parse(readFileSync(archive))
      const common = { reference: true, mode: false, marks: [], rows: fixture.city.buildings.map(b =>
        [b.id, b.configId, b.gridX, b.gridY, b.status, b.level]) }
      const first = { ...initial, ...common, expanded: false, status: null, actions: [] }
      const second = { ...selected, ...common, expanded: true, status: '空闲', actions: ['upgrade'] }
      const action = { id: fixture.wall.id, receiver: selected.events[0].target, point: selected.events[0].at }
      checkSnapshot(first, fixture, height)
      checkSnapshot(second, fixture, height, action, first)
      captions += 2
      for (const corrupt of [{ selected: 'other' }, { events: [] }, { status: '升级中' }, { actions: [] }, { title: 'wrong' },
        { expanded: false }, { bottom: 0 }, { adjusted: true }, { hud: [{ name: 'obstacle', box: [0, 0, 960, height] }] }]) {
        reject(() => checkSnapshot({ ...second, ...corrupt }, fixture, height, action, first))
      }
      for (const target of targets) {
        const site = plan(geometry, first, target)
        assert.equal(site.id, fixture.city.buildings.find(b => b.configId === target.type).id)
        if (target.part) assert.ok(site.alpha >= 220)
        sites++
      }
      reject(() => plan(geometry, { ...first, hud: [{ box: [0, 0, 960, height] }] }, targets[0]))
      const broken = structuredClone(geometry)
      broken.buildings.find(b => b.type === 'wall').towers = []
      reject(() => plan(broken, first, targets[1]))
      if (layout === 'north') {
        const file = path.join(path.dirname(art), height + '-built/paused.png')
        const pausedPlate = second.tiles.find(t => t.type === 'wall').boxes[1]
        const pixels = PNG.sync.read(readFileSync(file))
        statusMarks(pixels, pausedPlate, 'PAUSED')
        paused++
        pixels.data.fill(0)
        reject(() => statusMarks(pixels, pausedPlate, 'PAUSED'))
        reject(() => statusMarks(pixels, pausedPlate, 'UPGRADING'))
        const [x, y, w, h] = pausedPlate, s = h / 22
        for (let j = Math.ceil(y + h - .5); j < y + h + 4 * s - .5; j++) {
          for (let i = Math.ceil(x + w / 2 - 30 * s); i < x + w / 2 + 30 * s; i++) {
            pixels.data.set(i < x + w / 2 ? [184, 134, 11] : [40, 33, 27], (j * 960 + i) * 4)
          }
        }
        statusMarks(pixels, pausedPlate, 'UPGRADING')
      }
    }
  }
  assert.equal(sites, 45)
  console.log(JSON.stringify({ status: 'PASS', sites, captions, paused, syntheticBars: 3, negatives }))
}
function choose(value, allowed) {
  if (!value || value === 'all') return allowed
  assert.ok(allowed.includes(value), 'expected ' + allowed.join('|') + '|all')
  return [value]
}
async function run(args) {
  assert.ok(args.length >= 2 && args.length <= 5, 'expected <web-mobile> <fresh-dir> [layout] [height] [state]')
  const [webPath, outPath, layoutArg, heightArg, stateArg] = args
  const layouts = choose(layoutArg, Object.keys(hashes))
  const heights = choose(heightArg, ['360', '540', '600']).map(Number)
  const variants = choose(stateArg && stateArg !== 'all' ? stateArg.toUpperCase() : stateArg, states)
  const { web, out } = setup(fixtureFor(layouts[0], variants[0]), webPath, outPath)
  assert.equal(localPath(outPath), out)
  const evidence = { scope: 'LOCAL_HTTP_WS_FIXTURE', web, inputs, layouts, heights, variants, status: 'FAILED',
    application: fileHash(path.join(web, 'application.js')), cases: [], cleanup: false }
  mkdirSync(out)
  let browser
  try {
    const { chromium } = await load(path.resolve('node_modules/playwright/index.mjs'))
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
    for (const state of variants) for (const height of heights) for (const layout of layouts) {
      const folder = path.join(out, height + '-' + layout + (state === 'IDLE' ? '' : '-' + state.toLowerCase()))
      const row = await runCase(browser, web, folder, layout, height, state)
      evidence.cases.push(row)
      console.log(row.folder, row.status, row.phases, row.error?.split('\n')[0] ?? '')
    }
    assert.equal(evidence.cases.length, layouts.length * heights.length * variants.length)
    assert.ok(evidence.cases.every(row => row.status === 'PASS' && row.cleanup && !row.blocked), 'failed ownership cases')
    assert.equal(fileHash(path.join(web, 'application.js')), evidence.application, 'web root changed')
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
    save(path.join(out, 'ownership.json'), evidence)
  }
  if (evidence.status !== 'PASS') process.exitCode = 1
}
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--self-test') await selfTest()
else await run(args)
