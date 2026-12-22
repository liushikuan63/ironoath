#!/usr/bin/env node
/** #2811. Run with Node 20 from the checkout root. Reads two source files and writes JSON to stdout only. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const hashes = {}
function source(file) {
  const bytes = readFileSync(file)
  hashes[file] = createHash('sha256').update(bytes).digest('hex')
  return bytes.toString('utf8').replaceAll('\r\n', '\n')
}
const edge = source('tools/lib/city-hud-edge-evidence.mjs')
const zoom = source('tools/verify-city-zoom-runtime.mjs')
function between(start, end) {
  const from = zoom.indexOf(start)
  const to = zoom.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, 'Missing zoom readView fragment: ' + start)
  return zoom.slice(from, to)
}

// Evaluate only the relevant readView expressions. Never run the zoom tool's top-level initialization.
const selectedRow = between('const selectedRow = cityView?', '\n  const selectionBar =')
const selection = between('selectionState: { selectedId:', '\n    buildings,')
const defaults = between('const clampZoom =', '\n\nif (!Number.isInteger(EXPECT_BUILDINGS)')
const zoomFixture = vm.runInNewContext(defaults + '\n({ clampZoom, expectedDefaultZoom, ' +
  'readSelection(cityView, selectionBar, selectionBackground) { ' + selectedRow +
  '\nreturn ({' + selection + '}).selectionState } })',
{ ZOOM_MIN: 0.6, ZOOM_MID: 0.95, ZOOM_DEFAULT: 1.5, ZOOM_MAX: 2.4 })

// Keep the real predicates, request observer, response decoder, two cycles and final count guard together.
const edgeProgram = new vm.Script(edge.replace(/^import path from 'node:path'$/m, '')
  .replace(/^export /gm, '') + '\n;({ selectedBuildingMatches, singleCancelRequest, runCityHudEdgeMatrix })',
{ filename: 'tools/lib/city-hud-edge-evidence.mjs' })
const { selectedBuildingMatches, singleCancelRequest } = edgeProgram.runInNewContext({ path })
const main = { id: 'keep-21', configId: 'main_city', status: 'IDLE', level: 8, gridX: 2, gridY: 2 }
const farm = { id: 'farm-07', configId: 'farm', status: 'IDLE', level: 2, gridX: 3, gridY: 1 }
const states = {
  PAUSED: { paused: true, upgrading: false, resume: true, pause: false, cancel: true },
  UPGRADING: { paused: false, upgrading: true, resume: false, pause: true, cancel: true },
  IDLE: { paused: false, upgrading: false, resume: false, pause: false, cancel: false },
}
const resume = 'DetailResumeButton'
const pause = 'DetailPauseButton'
const cancel = 'DetailCancelButton'
const zoomIn = 'ZoomInButton'
const zoomOut = 'ZoomOutButton'
function cityView(status) {
  const { paused, upgrading, resume: canResume, pause: canPause, cancel: canCancel } = states[status]
  const row = { ...main, paused, upgrading, collectable: false, status }
  return { selectedId: main.id, panel: { rows: [farm, row] }, buildMode: false,
    actionButtons: new Map([[{ name: resume, active: canResume }, null],
      [{ name: pause, active: canPause }, null], [{ name: cancel, active: canCancel }, null]]) }
}
function snapshot(status, screen = { width: 960, height: 540 }) {
  const scale = screen.width / 960
  const height = screen.height / scale
  const selectionState = zoomFixture.readSelection(cityView(status), { active: true }, { active: true })
  const control = (name, x, active) => {
    const box = { x: x * scale, y: 120 * scale, width: 40 * scale, height: 32 * scale, verified: true }
    return { name, uuid: name, active, drawable: active, box, fullBox: box, parts: [{ box }] }
  }
  const edgeControls = { [cancel]: control(cancel, 600, states[status].cancel),
    [zoomOut]: control(zoomOut, 700, true), [zoomIn]: control(zoomIn, 800, true) }
  const view = { viewport: { width: 960, height }, height, screenViewport: screen,
    referenceStage: true, selectionState, hud: { edgeControls } }
  view.zoom = zoomFixture.expectedDefaultZoom(view)
  return view
}

const results = {}
function record(group, label, expected, actual) {
  assert.equal(actual, expected, group + ' / ' + label)
  results[group] ??= { accepted: [], rejected: [] }
  results[group][expected ? 'accepted' : 'rejected'].push(label)
}
for (const status of Object.keys(states)) {
  for (const observed of Object.keys(states)) {
    record('selection', status + ' vs ' + observed, status === observed,
      selectedBuildingMatches(snapshot(observed), main, status))
  }
  const faults = {
    'wrong selection': s => { s.selectedId = farm.id },
    'no row': s => { s.selectedRow = null },
    'wrong row': s => { s.selectedRow.id = farm.id },
    'wrong config': s => { s.selectedRow.configId = farm.configId },
    'level changed': s => { s.selectedRow.level++ },
    'level missing': s => { delete s.selectedRow.level },
    'wrong level type': s => { s.selectedRow.level = String(main.level) },
    'collectable': s => { s.selectedRow.collectable = true },
    'collectable missing': s => { delete s.selectedRow.collectable },
    'paused flag': s => { s.selectedRow.paused = !states[status].paused },
    'upgrading flag': s => { s.selectedRow.upgrading = !states[status].upgrading },
    'cancel visibility': (_, hud) => { hud.edgeControls[cancel].active = !states[status].cancel },
    'cancel visibility missing': (_, hud) => { delete hud.edgeControls[cancel].active },
  }
  for (const name of [resume, pause]) {
    faults[name + ' missing'] = s => { s.buttons = s.buttons.filter(b => b.name !== name) }
    faults[name + ' visibility'] = s => {
      const button = s.buttons.find(b => b.name === name)
      button.active = !button.active
    }
  }
  for (const [label, change] of Object.entries(faults)) {
    const view = snapshot(status)
    change(view.selectionState, view.hud)
    record('selection', status + ' / ' + label, false, selectedBuildingMatches(view, main, status))
  }
}
const unknown = cityView('PAUSED')
unknown.selectedId = 'unknown'
assert.equal(zoomFixture.readSelection(unknown).selectedRow, null)

const firstId = 'request-001'
const secondId = 'request-002'
const valid = { requestId: firstId, buildingId: main.id }
const receipt = { ...valid, envelope: { code: 0, data: { buildingId: main.id } } }
const other = { requestId: secondId, buildingId: farm.id }
const requestCases = [
  ['one cancel', [valid], receipt, true],
  ['zero', [], receipt], ['repeat', [valid, valid], receipt],
  ['extra foreign', [valid, other], receipt], ['extra malformed', [{}, valid], receipt],
  ['wrong building', [other], { ...receipt, ...other }],
  ['wrong request building only', [{ ...valid, buildingId: farm.id }], receipt],
  ['missing request building only', [{ requestId: firstId }], receipt],
  ['wrong requestId', [valid], { ...receipt, requestId: secondId }],
  ['wrong receipt building', [valid], { ...receipt, buildingId: farm.id }],
  ['wrong response building', [valid], { ...receipt, envelope: { code: 0, data: { buildingId: farm.id } } }],
  ['missing envelope', [valid], { ...receipt, envelope: null }],
  ['missing response data', [valid], { ...receipt, envelope: { code: 0 } }],
  ['missing response building', [valid], { ...receipt, envelope: { code: 0, data: {} } }],
]
for (const requestId of [undefined, null, '', ' \t ', 42]) {
  requestCases.push(['invalid id ' + String(JSON.stringify(requestId)), [{ ...valid, requestId }],
    { ...receipt, requestId }])
}
for (const [label, requests, response, expected = false] of requestCases) {
  record('request', label, expected, singleCancelRequest(requests, response, main.id))
}

// In-memory fixture. No sockets, browser, timers, user data or screenshots. Only the API replies and
// scene inputs are synthetic. Drive the actual request listener, action receipt parser and both cycles.
async function replay(fault) {
  const backend = 'https://hud.invalid'
  const original = { width: 1440, height: 900 }
  let screen = original
  let view = snapshot('IDLE', screen)
  let status = 'IDLE'
  let cycle = 0
  let listener, waiting, armed
  const rejected = []
  const request = (pathname, data, method = 'POST') => ({
    url: () => backend + pathname, method: () => method,
    postDataJSON() {
      if (data === null) throw new SyntaxError('invalid fixture payload')
      return data
    },
  })
  const fakeFetch = async (url, options) => {
    const pathname = new URL(url).pathname
    const body = options.body ? JSON.parse(options.body) : null
    let data
    if (pathname === '/city/list') {
      data = { buildings: [{ ...main, status }, farm] }
      if (fault === 'other building changed' && cycle === 2 && status === 'IDLE') {
        data.buildings[1] = { ...farm, level: farm.level + 1 }
      }
    } else if (pathname === '/city/upgrade') {
      assert.equal(body.configId, main.configId)
      assert.equal(status, 'IDLE')
      cycle++
      status = 'UPGRADING'
      data = { buildingId: main.id, finishAt: 2000 }
    } else if (pathname === '/city/pause') {
      assert.equal(body.buildingId, main.id)
      assert.equal(status, 'UPGRADING')
      status = 'PAUSED'
      data = { buildingId: main.id, status }
    } else throw new Error('Unexpected fixture API: ' + pathname)
    return { status: 200, ok: true, json: async () => ({ code: 0, serverNow: 1000, data }) }
  }
  function action(pathname, body, data) {
    const outgoing = request(pathname, body)
    listener(outgoing)
    const failed = pathname === '/city/cancel' && fault === 'HTTP ' + cycle
    const code = pathname === '/city/cancel' && fault === 'code ' + cycle ? 3007 : 0
    const response = { request: () => outgoing, url: outgoing.url, status: () => failed ? 500 : 200,
      ok: () => !failed, json: async () => ({ code, data }) }
    waiting(response)
    waiting = null
  }
  function updateView() {
    const zoom = view.zoom
    view = snapshot(status, screen)
    view.zoom = zoom
  }
  const scene = {
    getComponentInChildren: () => cityView(status),
    children: [cancel, zoomIn, zoomOut].map(name => ({ name, uuid: name, activeInHierarchy: true,
      once(type, callback) { armed = { type, node: this, callback } },
      off() { armed = null },
    })),
  }
  const { runCityHudEdgeMatrix } = edgeProgram.runInNewContext({ path, URL, fetch: fakeFetch,
    AbortSignal: { timeout: () => undefined }, performance: { now: () => 1 },
    window: { cc: { director: { getScene: () => scene } } } })
  function resolveCocosClickPoint({ uuid, compare }) {
    const { box } = view.hud.edgeControls[uuid]
    return { verified: true, camera: 'city', compare: compare.map(({ x, y, label }) => ({ label,
      insideCanvas: x >= 0 && x < screen.width && y >= 0 && y < screen.height,
      city: Math.abs(x - box.x) <= box.width / 2 && Math.abs(y - box.y) <= box.height / 2 })) }
  }
  const page = {
    viewportSize: () => screen,
    setViewportSize(size) { screen = size },
    on(type, fn) { assert.equal(type, 'request'); listener = fn },
    off(type, fn) { assert.equal(listener, fn); listener = null },
    evaluate: (fn, input) => fn(input),
    waitForTimeout() {},
    waitForFunction(fn, input) { assert.ok(fn(input)) },
    waitForResponse(predicate) {
      return new Promise((resolve, reject) => {
        waiting = response => predicate(response) ? resolve(response) : reject(new Error('Unmatched fixture action'))
      })
    },
    mouse: { click() {
      const { node, callback, type } = armed
      callback({ type, target: node, currentTarget: node })
      if (node.name !== cancel) {
        view.zoom = zoomFixture.clampZoom(view.zoom + (node.name === zoomIn ? 0.3 : -0.3))
        if (fault === 'cancel during zoom') listener(request('/city/cancel', valid))
        if (fault === 'stale zoom state') view.selectionState.selectedRow.paused = false
        return
      }
      assert.equal(status, cycle === 1 ? 'UPGRADING' : 'PAUSED')
      const requestId = cycle === 1 || fault === 'reuse' ? firstId : secondId
      const body = { buildingId: main.id, requestId }
      if (fault === 'duplicate ' + cycle) listener(request('/city/cancel', body))
      if (fault === 'foreign ' + cycle) listener(request('/city/cancel', other))
      if (fault === 'malformed ' + cycle) listener(request('/city/cancel', null))
      if (fault === 'wrong target ' + cycle) body.buildingId = farm.id
      const responseId = fault === 'response ' + cycle ? farm.id : main.id
      action('/city/cancel', body, { buildingId: responseId })
      status = 'IDLE'
      updateView()
      if (fault === 'stale idle ' + cycle) view.selectionState.selectedRow.level++
    } },
  }
  const evidence = await runCityHudEdgeMatrix({ page, backend, playerId: 'offline', out: '.',
    zoomDefault: 1.5, zoomStep: 0.3, expectedDefaultZoom: zoomFixture.expectedDefaultZoom,
    clampZoom: zoomFixture.clampZoom, resolveCocosClickPoint, defaultHudFailures: () => [],
    openCity() { view = snapshot(status, screen) },
    readView: () => structuredClone(view),
    report(name, ok) { if (!ok) rejected.push(name) },
    captureScreenshot({ path: filename }) {
      if (fault === 'between cycles' && filename.endsWith('edge-real-cancelled.png')) {
        listener(request('/city/cancel', other))
      }
      if (fault === 'late extra' && filename.endsWith('direct-paused-cancelled.png')) {
        listener(request('/city/cancel', other))
      }
    },
    clickNodeViaCocos(_, { name }) {
      if (name === resume) {
        action('/city/resume', { buildingId: main.id, requestId: 'resume-01' },
          { buildingId: main.id, status: 'UPGRADING' })
        status = 'UPGRADING'
        updateView()
        if (fault === 'stale resume') view.selectionState.selectedRow.upgrading = false
      } else {
        assert.equal(name, 'ReturnMainCityButton')
        listener(request('/city/cancel', other, 'GET'))
        if (fault === 'wrong direct level' && cycle === 2) view.selectionState.selectedRow.level++
      }
      return { clicked: true, verified: true }
    },
  })
  assert.deepEqual(screen, original)
  assert.equal(listener, null)
  assert.equal(waiting ?? null, null)
  assert.equal(evidence.uiRestoration?.failures?.length, 0)
  if (!fault) {
    assert.equal(evidence.status, 'PASSED', JSON.stringify(evidence.error))
    assert.equal(rejected.length, 0)
    assert.deepEqual(Array.from(evidence.viewports, r => [r.viewport.width, r.viewport.height]),
      [[960, 360], [960, 540], [1440, 900], [1688, 780], [960, 640], [960, 600]])
    assert.ok(evidence.viewports.every(row => row.zoomChanged))
    assert.equal(evidence.viewports[0].zoomIn.passed, true)
    assert.equal(evidence.resume.row.upgrading, true)
    for (const [result, requestId] of [[evidence.cancel, firstId], [evidence.directPausedCancel, secondId]]) {
      assert.equal(result.passed, true)
      assert.equal(result.requests.length, 1)
      assert.equal(result.requests[0].requestId, requestId)
    }
  } else {
    assert.equal(evidence.status, 'FAILED', fault)
    assert.ok(rejected.length > 0, fault)
    if (fault === 'late extra') {
      assert.equal(evidence.directPausedCancel.passed, true)
      assert.equal(evidence.directPausedCancel.requests.length, 2)
      assert.equal(evidence.error, null)
      assert.deepEqual(rejected, ['两轮各产生一次取消请求'])
    } else if (fault.endsWith('zoom') || fault === 'stale zoom state') {
      assert.equal(evidence.viewports[0].zoomIn?.passed, false)
    } else if (fault === 'stale resume') {
      assert.equal(evidence.resume.row.upgrading, false)
      assert.equal(evidence.cancel, null)
    } else if (fault === 'wrong direct level') {
      assert.equal(evidence.directPausedCancel.row.level, main.level + 1)
      assert.equal(evidence.directPausedCancel.click, null)
    } else {
      const first = fault.endsWith(' 1')
      const result = first ? evidence.cancel : evidence.directPausedCancel
      if (!first) assert.equal(evidence.cancel.passed, true, fault)
      assert.equal(result.passed, false, fault)
      assert.ok(result.after && result.receipt, fault)
      assert.match(evidence.error.message, first ? /真实取消边缘回执/ : /暂停态直接取消输入/)
      const extra = /^(duplicate|foreign|malformed|between cycles)/.test(fault)
      assert.equal(result.requests.length, extra ? 2 : 1, fault)
      if (extra || /^(reuse|response|wrong target)/.test(fault)) assert.equal(result.requestMatches, false, fault)
    }
  }
  record('matrix', fault || 'both cycles', !fault, evidence.status === 'PASSED')
}
await replay(null)
for (const fault of ['cancel during zoom', 'stale zoom state', 'stale resume', 'wrong direct level',
  'reuse', 'between cycles', 'late extra', 'other building changed']) await replay(fault)
for (const fault of ['duplicate', 'foreign', 'malformed', 'response', 'wrong target', 'HTTP', 'code', 'stale idle']) {
  for (const cycle of [1, 2]) await replay(fault + ' ' + cycle)
}
const counts = Object.fromEntries(Object.entries(results).map(([name, cases]) => [name,
  { accepted: cases.accepted.length, rejected: cases.rejected.length }]))
console.log(JSON.stringify({ status: 'PASS', mode: 'offline-vm-fixture', node: process.version,
  sha256: hashes, counts, results }, null, 2))
