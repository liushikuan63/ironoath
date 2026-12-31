// Node 20: node audit-gateflow136.mjs <absolute archive directory>
// Reads only the six named cases, archived manifests, build receipts and the adjacent runner.
// Exit 0 PASS, 1 contract violation, 2 missing or unreadable evidence.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { inflateSync } from 'node:zlib'

const runnerSha = '991b5125a3f390f588266637d9758db8c5fb6cfc339c91a35808a17a40f05944'
const baseHead = '37015cd8bb06da1cdd3454f90cc987f57afff97d'
const sourceFields = {
  'game/art/ArtFamilies.ts': 'artSha256', 'game/city/CityPanel.ts': 'panelSha256',
  'game/city/CitySceneAnchors.ts': 'anchorsSha256', 'game/ui/GuideLayout.ts': 'guideLayoutSha256',
  'scene/ArtCatalog.ts': 'catalogSha256', 'scene/CityPanelView.ts': 'primaryCityPanelViewSha256',
  'scene/GameBootstrap.ts': 'bootstrapSha256', 'scene/GuideView.ts': 'guideSha256',
}
const scripts = 'client/assets/scripts/'
const webFiles = ['index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
  'assets/resources/config.json', 'assets/internal/config.json']
const boundaries = { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const json = file => JSON.parse(read(file))
const sorted = values => [...values].sort()
function check(ok, label) {
  if (!ok) throw new Error(label)
}
function same(actual, expected, label) {
  check(isDeepStrictEqual(actual, expected), label)
}
function fields(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) same(actual?.[key], value, label + '.' + key)
}
function manifest(entries, files, label) {
  const hashes = {}
  for (const { Path, Hash } of entries) {
    const name = Path.replaceAll('\\', '/').replace(/^.*\/client\/assets\/scripts\//, scripts)
    check(files.includes(name) && !hashes[name] && /^[a-f\d]{64}$/i.test(Hash), label + ' invalid or duplicate ' + name)
    hashes[name] = Hash.toLowerCase()
  }
  same(sorted(Object.keys(hashes)), sorted(files), label + ' paths')
  return hashes
}

export function readBasis(root) {
  check(path.isAbsolute(root), 'absolute directory required')
  const runner = readFileSync(new URL('./a16-gateflow136.mjs', import.meta.url))
  same(sha(runner), runnerSha, 'adjacent runner SHA-256')
  const paths = Object.keys(sourceFields).map(name => scripts + name)
  const inputs = manifest(json(path.join(root, 'inputs.json')), paths, 'inputs.json')
  const bundle = manifest(json(path.join(root, 'bundle.json')), webFiles, 'bundle.json')
  const wrapper = read(path.join(root, existsSync(path.join(root, 'wrapper.txt')) ? 'wrapper.txt' : 'wrapper.log'))
  const raw = wrapper.match(/CocosCreator\s+退出码\s*=\s*(\d+)/)?.[1]
  check(raw && ['36', '0'].includes(raw) && wrapper.includes('missing or invalid = 0'), 'Cocos wrapper receipt')
  same(read(path.join(root, 'wrapper.exit')).trim(), '0', 'wrapper.exit')
  const build = { tool: 'Cocos Creator 3.8.7', sourceHead: baseHead, wrapperExitCode: 0, cocosRawExitCode: Number(raw) }
  return { inputs, bundle, build, runnerSha }
}

function auditSource(report, basis) {
  const source = report.sourceAudit
  same(report.build, basis.build, 'build receipt')
  fields(source, {
    runnerSha256: runnerSha, isolatedBuildHead: baseHead,
    fixturePath: 'tmp/city-art04-wall-overlap-20261216-run04/wall-overlap-http-fixture.actual.json',
    fixtureSha256: '0cd8d93b53d7106273513ce63e7397141c64c705614282808e7819a642ed818d',
    northPath: 'tmp/city-art02-layouts-20261215-run02/north.actual.json',
    northSha256: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
    buildIndexSha256: basis.bundle['index.html'], buildApplicationSha256: basis.bundle['application.js'],
    isolatedCityPanelViewSha256: basis.inputs[scripts + 'scene/CityPanelView.ts'],
  }, 'sourceAudit')
  check(/^[0-9a-f]{40}$/.test(source.currentSourceHead), 'currentSourceHead')
  const dirty = source.isolatedWorktreeStatus.split(/\r?\n/).map(line => line.trim().replace(/^M +/, ''))
  same(sorted(dirty), sorted(Object.keys(basis.inputs)), 'isolated worktree paths')
  for (const [file, field] of Object.entries(sourceFields)) same(source[field], basis.inputs[scripts + file], file)
  same(manifest(source.bundle, webFiles, 'sourceAudit.bundle'), basis.bundle, 'bundle hashes')
}

// Chromium captures RGB8, non-interlaced. Decode scroll frames to compare the actual row pixels.
function decodeRgb(bytes, height, name) {
  const chunks = []
  for (let i = 8; i < bytes.length;) {
    const size = bytes.readUInt32BE(i)
    check(i + size + 12 <= bytes.length, name + ' truncated chunk')
    if (bytes.toString('ascii', i + 4, i + 8) === 'IDAT') chunks.push(bytes.subarray(i + 8, i + 8 + size))
    i += size + 12
  }
  const stride = 960 * 3
  const total = (stride + 1) * height
  const filtered = inflateSync(Buffer.concat(chunks), { maxOutputLength: total })
  same(filtered.length, total, name + ' scanlines')
  const rgb = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + 1)
    const type = filtered[offset]
    check(type <= 4, name + ' PNG filter')
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const a = x < 3 ? 0 : rgb[i - 3]
      const b = y === 0 ? 0 : rgb[i - stride]
      const c = x < 3 || y === 0 ? 0 : rgb[i - stride - 3]
      let predictor = 0
      if (type === 1) predictor = a
      if (type === 2) predictor = b
      if (type === 3) predictor = (a + b) >>> 1
      if (type === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      rgb[i] = filtered[offset + x + 1] + predictor
    }
  }
  return rgb
}

function screenshot(folder, phase, height) {
  const name = phase.phase + '.png'
  const bytes = readFileSync(path.join(folder, name))
  same(sha(bytes), phase.sha256, name + ' SHA-256')
  same(bytes.subarray(0, 16).toString('hex'), '89504e470d0a1a0a0000000d49484452', name + ' PNG')
  same([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [960, height], name + ' dimensions')
  same(bytes.subarray(24, 29).toString('hex'), '0802000000', name + ' RGB8')
  same(bytes.subarray(-12).toString('hex'), '0000000049454e44ae426082', name + ' IEND')
  return bytes
}

// Canonical hashes of the two historical city snapshots. Sort object keys only, never rows.
function fingerprint(value) {
  return sha(JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(sorted(Object.keys(v)).map(key => [key, v[key]])) : v))
}
const options = ['lumber_camp', 'quarry', 'farm', 'iron_mine', 'warehouse', 'barracks', 'stable',
  'archery_range', 'siege_workshop', 'drill_ground', 'hospital', 'wall', 'academy', 'embassy']
const choiceNames = ['伐木场', '采石场', '农田', '铁矿场', '仓库', '兵营', '马厩', '箭场', '攻城工坊', '校场', '医院', '城墙']
const cost = [{ type: 'WOOD', amount: 300 }, { type: 'STONE', amount: 1200 }, { type: 'IRON', amount: 100 }]
const refund = [{ type: 'WOOD', amount: 180 }, { type: 'STONE', amount: 720 }, { type: 'IRON', amount: 60 }]
const producers = { WOOD: 'lumber_camp', STONE: 'quarry', IRON: 'iron_mine', GRAIN: 'farm' }
const firstSnapshot = {
  player: 'P61c215a128614a6cb4ea18d68ede8b39', now: 1797250107000, recordTime: 1797250107000,
  buildings: '8e113f5dbd668567eabca9e1e44d76d6736243a7e801e28abd2198529ca1fedc',
  resources: '57ca5147ffe7a922ce5c8d2cfde5a579e2d5f168a59d4e769cd2a298bd5fff3a',
  plate: [372, 232], gridY: 2, level: 0, available: 2, ops: ['/city/upgrade', '/city/cancel'],
}
const builtSnapshot = {
  player: 'Pb8acddb72f1a4558a2136290d347bd68', now: 1797711664000, recordTime: 1797711164000,
  buildings: '05dfc06df11bff3f467fac91fdc37b1e328b5e27a427fd24a9c908bfcae32b88',
  resources: 'e87742c3a9374dc0067358dc8d0d6f151232021222c90b421f9b55ae622ad54c',
  plate: [368, 319], gridY: 0, level: 1, available: 1, ops: ['/city/upgrade', '/city/pause', '/city/resume', '/city/cancel'],
}

function auditOperations(report, flow, spec) {
  const { first, now, ops, id, level, gridY, available, original } = spec
  const fixture = report.fixture
  const queues = { used: 0, available, max: 3 }
  const actions = ops.map((path, i) => i === 0
    ? { path, configId: 'wall', gridX: first ? 0 : null, gridY: first ? 2 : null, requestIdPresent: true }
    : { path, buildingId: id, requestIdPresent: true })
  const sourceWallBuild = { httpStatus: 200, serverNow: spec.recordTime, data: {
    buildingId: id, level: 1, cost, finishAt: spec.recordTime + 50000, powerDelta: 7 } }
  fields(fixture, { variant: spec.variant, id: 'city-wall-' + spec.variant + '-' + spec.player.slice(-8),
    backingStore: 'in-memory repositories', realBackendReached: false, playerId: spec.player,
    initialCity: first ? 'wall-overlap.mainCityUpgradeSettlements[2]' : 'north.cityListResponse',
    initialCityClock: now, gridSize: 6, gridX: 0, gridY, buildingId: id, sourceHttpStatus: 200,
    recordedWriteDataReplayed: first ? ['wall-overlap.buildResponses[0].data'] : [], sourceWallBuild,
    buildOptions: first ? options : [], queues, actions, distinctRequestIds: ops.length }, 'fixture')
  same(fixture.simulated.cityWrites, first ? ['/city/cancel'] : ops, 'simulated city writes')
  same(fingerprint(fixture.buildings), spec.buildings, 'original city buildings')
  fields(flow, { variant: spec.variant, original, actions, refreshes: fixture.refreshes }, 'gateflow')
  same(flow.refreshes.length, ops.length, 'refresh count')
  const { requests } = report
  same(requests.filter(r => r.method !== 'GET' && r.path.startsWith('/city/')),
    ops.map(path => ({ method: 'POST', path })), 'city writes')
  const start = requests.findIndex(r => r.path === ops[0])
  check(start > 0 && requests.slice(0, start).some(r => r.method === 'GET' && r.path === '/city/list'), 'initial city read')
  const chain = []
  const resources = structuredClone(flow.refreshes[0].resources)
  for (const { type, amount } of cost) resources[type].current += amount
  same(fingerprint(resources), spec.resources, 'initial resources')
  const states = [{ wall: first ? null : original, resources, queues }]
  for (const [i, step] of flow.refreshes.entries()) {
    const endpoint = ops[i]
    const cancelled = endpoint === '/city/cancel'
    const paused = endpoint === '/city/pause'
    const sequence = [endpoint, '/city/list', '/city/harvest-learning']
    if (i === 0) sequence.push('/player/power')
    if (cancelled) sequence.push('/resource/detail')
    sequence.push('/social/reddot')
    const received = sequence.map((path, j) => ({ method: j ? 'GET' : 'POST', path }))
    chain.push(...received)
    const changed = structuredClone(states.at(-1).resources)
    if (i === 0) for (const { type, amount } of cost) changed[type].current -= amount
    if (cancelled) for (const { type, amount } of refund) changed[type].current += amount
    const active = { ...original, level, status: paused ? 'PAUSED' : 'UPGRADING', progress: 0,
      startedAt: now, finishAt: now + 50000, totalSeconds: 50, remainingSeconds: paused ? 0 : 50 }
    const state = { wall: cancelled ? states[0].wall : active, resources: changed, queues: { ...queues, used: cancelled ? 0 : 1 } }
    states.push(state)
    fields(step, { ...state, endpoint, received, reddot: { nodes: [], leafCount: 0, serverNow: now } }, endpoint)
    fields(step.harvest, { serverNow: now, collectAllUnlocked: false, requiredMainLevel: 12 }, endpoint + ' harvest')
    same(step.harvest.resources.map(r => [r.type, r.manualRequired, r.manuallyCollected, r.collectableBuildingId]),
      ['WOOD', 'STONE', 'IRON', 'GRAIN', 'GOLD', 'STAMINA'].map(type => [type, Boolean(producers[type]), false,
        first || !producers[type] ? null : id.replace(/wall$/, producers[type])]), endpoint + ' harvest rows')
    if (i === 0) {
      same(step.receipt, { buildingId: id, level: level + 1, cost, finishAt: now + 50000, powerDelta: first ? 7 : 9 }, 'upgrade receipt')
      const building = first ? 98 : 298, matchPower = first ? 80 : 72
      same(step.detail, { power: { displayPower: building, matchPower, peakPower: first ? 100 : 90 },
        currentMatchPower: 0, peakMemoryFloor: matchPower, serverNow: now,
        breakdown: { building, troops: 0, heroes: 0, tech: 0, equipment: 0 } }, 'power refresh')
    } else if (cancelled) {
      same(step.receipt, { buildingId: id, refund }, 'refund')
      same(step.detail.serverNow, now, 'resource clock')
      same(sorted(step.detail.resources.map(r => r.type)), sorted(Object.keys(changed)), 'resource types')
      for (const { type, breakdown, full, ...row } of step.detail.resources) {
        same(row, changed[type], 'refunded ' + type)
        same(full, row.current >= row.cap, type + ' capacity')
        same(breakdown.reduce((sum, item) => sum + item.amount, 0), row.perHour, type + ' production')
      }
    } else {
      const receipt = { buildingId: id, status: active.status, remainingSeconds: active.remainingSeconds }
      if (!paused) receipt.finishAt = active.finishAt
      same(step.receipt, receipt, endpoint + ' receipt')
      same(step.detail, null, endpoint + ' detail')
    }
  }
  same(requests.slice(start).filter(r => r.path.startsWith('/city/') ||
    ['/player/power', '/resource/detail', '/social/reddot'].includes(r.path)), chain, 'request refresh order')
  return states
}

function plan(first, height) {
  if (!first) return [['initial', 0], ['selected', 0], ['upgrading', 1], ['paused', 2], ['resumed', 3], ['cancelled', 4]]
  function pages(prefix, writes) {
    const names = ['choosing', 'picker-1', 'picker-2', 'picker-3']
    if (height === 360) names.push('scrolled-1')
    return names.map(name => [prefix + '-' + name, writes])
  }
  return [['initial', 0], ...pages('place', 0), ['placed', 1], ['selected', 1], ['cancelled', 2], ...pages('reopen', 2), ['restored', 2]]
}
const near = (a, b) => Number.isFinite(a) && Math.abs(a - b) <= 0.05
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
const onScreen = (p, h) => point(p) && p[0] > 0 && p[0] < 960 && p[1] > 0 && p[1] < h
const rect = b => b && [b.left, b.top, b.right, b.bottom].every(Number.isFinite) && b.left < b.right && b.top < b.bottom
const inside = (a, b) => a.left >= b.left - 0.05 && a.right <= b.right + 0.05 && a.top >= b.top - 0.05 && a.bottom <= b.bottom + 0.05

function auditPicker(p, height) {
  const { picker, phase } = p
  const scrolled = phase.includes('-scrolled-')
  const page = scrolled ? 3 : Number(phase.at(-1))
  fields(picker, { ids: options, pageLabel: '第 ' + page + '/4 页' }, phase)
  const mask = picker.viewport
  check(rect(mask) && inside(mask, { left: 0, top: 0, right: 960, bottom: height }), phase + ' mask')
  for (const button of [picker.next, picker.cancel]) check(onScreen(button, height) && button[1] > mask.bottom, phase + ' controls')
  same(picker.rows.map(row => row.title), choiceNames.slice((page - 1) * 4, page * 4), phase + ' row titles')
  for (const { at, box, detail } of picker.rows) {
    check(detail && rect(box) && point(at) && near(at[0], (box.left + box.right) / 2) && near(at[1], (box.top + box.bottom) / 2), phase + ' row box')
  }
  if (page !== 3) return
  const row = picker.rows[3]
  same(row.detail, '防御 · 需要主城 4 级', phase + ' fourth row')
  if (height === 360 && !scrolled) check(row.at[1] > mask.bottom && !inside(row.box, mask), phase + ' wall already visible')
  else check(inside(row.box, mask) && onScreen(row.at, height), phase + ' fourth row outside mask')
}

function auditScroll(previous, current, before, after) {
  const a = previous.picker, b = current.picker
  const name = current.phase
  same(b.viewport, a.viewport, name + ' moving mask')
  const row = b.rows[3]
  const delta = a.rows[3].at[1] - row.at[1]
  check(delta > 1, name + ' no upward movement')
  a.rows.forEach(({ box }, i) => {
    const next = b.rows[i].box
    check(near(next.top, box.top - delta) && near(next.bottom, box.bottom - delta) &&
      near(next.left, box.left) && near(next.right, box.right), name + ' inconsistent scroll')
  })
  const pixels = decodeRgb(before, 360, previous.phase), moved = decodeRgb(after, 360, name)
  let changed = 0
  // Count pixels whose centers lie inside the final fourth row, including fractional canvas edges.
  for (let y = Math.ceil(row.box.top - 0.5); y + 0.5 < row.box.bottom; y++) {
    for (let x = Math.ceil(row.box.left - 0.5); x + 0.5 < row.box.right; x++) {
      const i = (960 * y + x) * 3
      if (pixels[i] !== moved[i] || pixels[i + 1] !== moved[i + 1] || pixels[i + 2] !== moved[i + 2]) changed++
    }
  }
  check(changed > 0, name + ' unchanged wall-row pixels')
  return { phase: name, mask: b.viewport, beforeY: a.rows[3].at[1], afterY: row.at[1],
    row: row.box, changedPixels: changed, nextClick: name.startsWith('place-') ? row.at : b.cancel }
}

function auditPhase(p, spec, state, initial) {
  const { first, height, id, plate, level, gridY } = spec
  const { phase, picker } = p
  const open = /-(picker|scrolled)-/.test(phase)
  const choosing = phase.endsWith('-choosing')
  const selected = first ? phase === 'selected' : phase !== 'initial'
  const present = Boolean(state.wall)
  const projection = present ? [321, 495.5] : plate
  const current = Object.fromEntries(Object.entries(state.resources).map(([type, value]) => [type, value.current]))
  fields(p, { tileCount: 1, gridCount: 36, gridName: 'Grid-' + (gridY * 6), gridSize: 6, offline: false,
    referenceStage: true, sourcePlate: plate, wallRow: state.wall, resources: current, queues: state.queues,
    occupied: first ? 1 + Number(present) : 15, wallLabels: Number(present), wallRows: Number(present),
    label: present ? ['城墙', level + '级'] : ['', ''], labelVisible: present, nameplate: present, icon: false,
    totalTowers: present ? 2 : 0, towers: present ? ['GateTowerEast', 'GateTowerWest'] : [],
    options: first ? options.filter(name => !present || name !== 'wall') : [],
    selected: selected ? id : null, mode: open || choosing, bar: !open }, phase)
  for (const key of ['plate', 'node']) {
    const pos = p[key]
    check(point(pos) && Math.hypot(pos[0] - projection[0], pos[1] - projection[1]) < 0.01, phase + ' ' + key + ' projection')
  }
  check(onScreen(p.at, height) && (present ? onScreen(p.labelAt, height) : p.labelAt === null), phase + ' screen coordinates')
  if (!present) same(p.at, initial.at, phase + ' restored plot center')
  if (phase === 'cancelled') same(p.message, '已取消建造 · 退回 木材 +180 · 石料 +720 · 铁矿 +60', 'refund message')
  fields(picker, { open, scrim: open }, phase + ' picker')
  if (open) auditPicker(p, height)
  else {
    fields(picker, { viewport: null, ids: [], pageLabel: null, next: null, cancel: null,
      rows: Array(4).fill({ at: null, box: null, title: null, detail: null }) }, phase + ' inactive picker')
  }
  const buttons = {}
  if (first && !open) buttons.build = choosing ? '取消建造' : '建造'
  if (selected) {
    const status = state.wall.status
    same(p.title, '城墙 Lv' + level, phase + ' title')
    check(p.description?.startsWith({ IDLE: '空闲', UPGRADING: '升级中', PAUSED: '已暂停' }[status]), phase + ' status')
    if (status === 'IDLE') buttons.upgrade = '升级'
    else {
      buttons.cancel = '取消'
      if (status === 'PAUSED') buttons.resume = '恢复'
      else buttons.pause = '暂停'
    }
  }
  for (const key of ['build', 'upgrade', 'pause', 'resume', 'cancel']) {
    if (buttons[key]) check(p[key]?.text === buttons[key] && onScreen(p[key].at, height), phase + ' ' + key)
    else same(p[key], null, phase + ' unexpected ' + key)
  }
}

function auditFinal(report, spec) {
  const { state, fixture } = report
  fields(state, { gridSize: 6, buildings: fixture.buildings, referenceStage: true, buildMode: false,
    selectedId: spec.first ? null : spec.id, contentWidth: 960, contentHeight: spec.height }, 'final scene')
  check(state.previews.every(p => !p.active), 'active preview')
  same(state.rows.length, fixture.buildings.length, 'final row count')
  for (const { id, configId, level, name, gridX, gridY } of fixture.buildings) {
    fields(state.rows.find(row => row.id === id), { configId, level, name, gridX, gridY,
      title: name + ' Lv' + level, statusText: '空闲', upgrading: false, paused: false }, 'final ' + configId)
  }
  same(state.tiles.length, 36, 'final grid count')
  for (let gridY = 0; gridY < 6; gridY++) {
    for (let gridX = 0; gridX < 6; gridX++) {
      const at = row => row.gridX === gridX && row.gridY === gridY
      const building = fixture.buildings.find(at), occupied = Boolean(building)
      fields(state.tiles.find(at), { labelAnchor: occupied, nameplate: occupied, levelLabel: occupied,
        nameLabel: occupied, icon: occupied && building.configId !== 'wall' }, 'final grid ' + gridX + ',' + gridY)
    }
  }
}

export function auditCase(folder, height, variant, basis) {
  const report = json(path.join(folder, 'report.actual.json'))
  auditSource(report, basis)
  fields(report, { task: 'CITY-ART-04 wall gate interaction #2806', exit: 0, error: null, boundaries,
    viewport: { width: 960, height, deviceScaleFactor: 1 }, deniedWrites: [], blocked: [], failed: [], pageErrors: [], consoleErrors: [],
    cleanup: { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true } }, 'report')
  check(report.fallbacks.every(r => r.method === 'GET' && ['/army/list', '/hero/list', '/bag/list',
    '/stage/list', '/stamina', '/quest/list'].includes(r.path)), 'unexpected fallback')
  const flow = json(path.join(folder, 'gateflow.json'))
  const first = variant === 'first'
  const snapshot = first ? firstSnapshot : builtSnapshot
  const id = 'bld_' + snapshot.player.slice(-8) + '_wall'
  const original = { id, configId: 'wall', name: '城墙', level: 1, gridX: 0, gridY: snapshot.gridY,
    status: 'IDLE', finishAt: null, remainingSeconds: 0, progress: 10000, startedAt: 0, totalSeconds: 0, helpCount: 0 }
  const spec = { ...snapshot, first, height, variant, id, original }
  const states = auditOperations(report, flow, spec)
  const expected = plan(first, height)
  same(flow.phases.map(p => [p.phase, p.actions]), expected, 'phase sequence and write timing')
  same(report.phases, flow.phases.map(({ phase, sha256, actions }) => ({ phase, sha256, actions })), 'phase summaries')
  const files = readdirSync(folder).filter(name => /\.png$/i.test(name))
  const expectedFiles = expected.map(([name]) => name + '.png')
  const missing = expectedFiles.filter(name => !files.includes(name))
  if (missing.length) throw new TypeError('PNG list missing ' + missing.join(', '))
  same(sorted(files), sorted(expectedFiles), 'PNG list')
  const scrolls = []
  let previousBytes
  for (const [i, p] of flow.phases.entries()) {
    const bytes = screenshot(folder, p, height)
    auditPhase(p, spec, states[p.actions], flow.phases[0])
    if (p.phase.includes('-scrolled-')) scrolls.push(auditScroll(flow.phases[i - 1], p, previousBytes, bytes))
    previousBytes = bytes
  }
  const final = flow.phases.at(-1)
  same(report.screenshot, { file: final.phase + '.png', sha256: final.sha256 }, 'final screenshot')
  auditFinal(report, spec)
  return { status: 'PASS', currentSourceHead: report.sourceAudit.currentSourceHead,
    phases: flow.phases.length, screenshots: expected.length, actions: flow.actions.length, refreshes: flow.refreshes.length,
    grid: [0, spec.gridY], sourcePlate: spec.plate, finalPlate: final.plate, finalWall: final.wallRow?.status ?? null, scrolls }
}

function failure(error) {
  const incomplete = error.code || error instanceof SyntaxError || error instanceof TypeError
  return { status: incomplete ? 'INCOMPLETE' : 'FAIL', issue: error.message }
}
function run(root) {
  const basis = readBasis(root)
  const cases = []
  for (const height of [360, 540, 600]) {
    for (const variant of ['first', 'built']) {
      const name = height + '-' + variant
      try {
        cases.push({ name, ...auditCase(path.join(root, name), height, variant, basis) })
      } catch (error) {
        cases.push({ name, ...failure(error) })
      }
    }
  }
  check(new Set(cases.filter(c => c.status === 'PASS').map(c => c.currentSourceHead)).size <= 1, 'mixed source HEADs')
  const count = status => cases.filter(c => c.status === status).length
  const passed = count('PASS'), failed = count('FAIL'), incomplete = count('INCOMPLETE')
  const totals = {}
  for (const key of ['phases', 'screenshots', 'actions', 'refreshes']) totals[key] = cases.reduce((n, c) => n + (c[key] ?? 0), 0)
  return { root, status: failed ? 'FAIL' : incomplete ? 'INCOMPLETE' : 'PASS', passed, failed, incomplete, totals,
    basis, cases, boundaries, evidence: 'Archived source and bundle manifests compared to six reports. Click order follows the pinned runner, recorded geometry, PNG changes and writes. Raw pointer events were not recorded.' }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result
  try {
    if (process.argv.length !== 3 || !path.isAbsolute(process.argv[2])) {
      throw new TypeError('Usage: node audit-gateflow136.mjs <absolute archive directory>')
    }
    result = run(path.resolve(process.argv[2]))
  } catch (error) {
    result = failure(error)
  }
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = { PASS: 0, FAIL: 1, INCOMPLETE: 2 }[result.status]
}
