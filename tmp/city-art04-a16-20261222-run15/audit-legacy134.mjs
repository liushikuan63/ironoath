// Node 20: node audit-legacy134.mjs <absolute evidence directory>
// Only archived receipts and PNGs below the supplied directory are read.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = process.argv[2]
const read = (...parts) => readFileSync(path.join(root, ...parts))
const json = (...parts) => JSON.parse(read(...parts).toString('utf8').replace(/^\uFEFF/, ''))
const same = assert.deepEqual
const id = 'bld_d347bd68_lumber_camp'
const option = 'lumber_camp'
const now = 1797711664000
const phases = ['pending', 'base', 'selected', 'active', 'released', 'choosing', 'picker', 'restored']
const sources = {
  'game/city/CitySceneAnchors.ts': 'anchorsSha256', 'scene/CityPanelView.ts': 'primaryCityPanelViewSha256',
  'scene/GuideView.ts': 'guideSha256', 'scene/GameBootstrap.ts': 'bootstrapSha256',
  'game/ui/GuideLayout.ts': 'guideLayoutSha256', 'scene/ArtCatalog.ts': 'catalogSha256',
  'game/city/CityPanel.ts': 'panelSha256', 'game/art/ArtFamilies.ts': 'artSha256',
}
const assets = ['index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
  'assets/resources/config.json', 'assets/internal/config.json']
const expectedGrid = {
  main_city: [3, 3], wall: [0, 0], quarry: [4, 0], farm: [0, 1], iron_mine: [2, 1],
  warehouse: [4, 1], barracks: [0, 2], stable: [2, 2], archery_range: [4, 2], siege_workshop: [0, 3],
  drill_ground: [2, 3], hospital: [4, 3], academy: [0, 4], embassy: [2, 4],
}
let context = 'inputs'

function fields(actual, expected) {
  for (const [key, value] of Object.entries(expected)) same(actual[key], value, context + ' / ' + key)
}
function digest(value) {
  assert.match(value, /^[a-f0-9]{64}$/i)
  return value.toLowerCase()
}
function manifests() {
  const inputs = json('inputs.json')
  const bundle = json('bundle.json')
  same(inputs.length, Object.keys(sources).length)
  same(bundle.map(row => row.Path).sort(), [...assets].sort())
  const hashes = {}
  for (const [relative, key] of Object.entries(sources)) {
    const suffix = '/client/assets/scripts/' + relative
    const found = inputs.filter(row => row.Path.replaceAll('\\', '/').endsWith(suffix))
    same(found.length, 1, relative)
    hashes[key] = digest(found[0].Hash)
  }
  const byName = new Map(bundle.map(row => [row.Path, digest(row.Hash)]))
  same(read('wrapper.exit').toString('utf8').trim(), '0')
  return { ...hashes, isolatedCityPanelViewSha256: hashes.primaryCityPanelViewSha256,
    buildIndexSha256: byName.get('index.html'), buildApplicationSha256: byName.get('application.js'), bundle,
    isolatedBuildHead: '37015cd8bb06da1cdd3454f90cc987f57afff97d',
    fixturePath: 'tmp/city-art02-layouts-20261215-run02/north.actual.json',
    fixtureSha256: 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2',
    runnerSha256: 'af2ad0312d901f6dd9fdf711e6e81f97017d7621903de6c0813388f901dffcd1' }
}
function point(at, height) {
  assert.ok(Array.isArray(at) && at.length === 2 && at.every(Number.isFinite)
    && at[0] >= 0 && at[0] < 960 && at[1] >= 0 && at[1] < height, 'outside viewport ' + at)
}
function verifyPhases(dir, height, zoom, legacy, report) {
  context = dir + '/legacy'
  same(legacy.originalSite, { id, configId: option, name: '伐木场', level: 0, gridX: 2, gridY: 0,
    status: 'IDLE', finishAt: null, remainingSeconds: 0, progress: 10000, startedAt: 0, totalSeconds: 0, helpCount: 0 })
  same(legacy.phases.map(p => p.phase), phases)
  const [pending, base, selected, active, released, choosing, picker, restored] = legacy.phases
  for (const [index, p] of legacy.phases.entries()) {
    context = dir + '/' + p.phase
    const png = read(dir, p.phase + '.png')
    same(png.subarray(0, 16).toString('hex'), '89504e470d0a1a0a0000000d49484452')
    same([png.readUInt32BE(16), png.readUInt32BE(20)], [960, height])
    same(png.subarray(-12).toString('hex'), '0000000049454e44ae426082')
    same(createHash('sha256').update(png).digest('hex'), p.sha256, context + '.png SHA256')
    const onSite = index <= 3
    const selectedSite = onSite && p !== pending
    const open = p === picker
    const mode = p === choosing || open
    const upgrading = p === active
    fields(p, { zoom, adjusted: false, at: pending.at, actions: onSite ? Number(upgrading) : 2,
      id: onSite ? id : null, level: onSite ? 0 : null, status: onSite ? (upgrading ? 'UPGRADING' : 'IDLE') : null,
      selected: selectedSite ? id : null, occupied: onSite ? 15 : 14, used: Number(upgrading), woodRate: 200,
      stone: onSite ? (upgrading ? 10622 : 11022) : 10862, icon: upgrading, tag: onSite,
      label: onSite ? ['伐木场', upgrading ? '0级' : '待建'] : ['', ''],
      mode, modal: open, bar: !open, buildOptions: onSite ? [] : [option],
      title: selectedSite ? '伐木场 Lv0' : mode ? '建造 · 选择空地' : '点击建筑查看详情',
      message: p === released ? '已取消建造 · 退回 石料 +240' : '' })
    if (upgrading) assert.match(p.description, /^升级中 · (?:[0-9]|[1-9][0-9])% · 00分(?:0[1-9]|1[0-9]|20)秒$/)
    else same(p.description, selectedSite ? '原址待建' : mode ? '金色落点可以建造，点选后选择建筑' : '点建筑查看详情，或点「建造」放置新建筑')
    point(p.at, height)
    point(p.plate, height)
    for (const [button, caption] of [[p.upgrade, selectedSite && !upgrading && '续建'],
      [p.cancel, upgrading && '取消'], [p.build, !onSite && !open && (mode ? '取消建造' : '建造')]]) {
      if (!caption) same(button, null)
      else {
        same(button.text, caption)
        point(button.at, height)
      }
    }
    fields(p.picker, { open, scrim: open, ids: open ? [option] : [], rows: [open, false, false, false],
      titleVisible: open, pageVisible: open })
    if (open) {
      fields(p.picker, { firstTitle: '伐木场', pageLabel: '1 个可选项' })
      point(p.picker.cancel, height)
    } else same(p.picker.cancel, null)
    const covers = onSite ? (height === 360 && p !== pending ? [] : ['伐木场'])
      : height === 360 && !mode ? ['马厩'] : []
    same(p.visible.map(row => row.name), covers, context + ' nameplate coverage')
    for (const { dx, dy } of p.visible) assert.ok(Number.isFinite(dx) && Number.isFinite(dy) && dx < 1 && dy < 1)
  }
  same({ ...base, phase: 'selected', sha256: selected.sha256 }, selected)
  same({ ...released, phase: 'restored', message: '', picker: restored.picker, sha256: restored.sha256 }, restored)
  same(report.screenshot, { path: 'pending.png', sha256: pending.sha256 })
  same(new Set(legacy.phases.filter(p => p !== base).map(p => p.sha256)).size, 7)
  return { choosing, picker, restored }
}

function verifyActions(dir, { actions, refreshes }, report) {
  context = dir + '/actions'
  same(actions, [{ path: '/city/upgrade', configId: option, gridX: null, gridY: null, requestIdPresent: true },
    { path: '/city/cancel', buildingId: id, requestIdPresent: true }])
  fields(report.fixture, { actions, refreshes, distinctRequestIds: 2 })
  same(refreshes.length, 2)
  const types = ['GOLD', 'GRAIN', 'IRON', 'STAMINA', 'STONE', 'WOOD']
  for (const [index, row] of refreshes.entries()) {
    const endpoint = actions[index].path
    const received = [endpoint, '/city/list', '/city/harvest-learning', index ? '/resource/detail' : '/player/power',
      '/social/reddot'].map((path, i) => ({ path, method: i ? 'GET' : 'POST' }))
    fields(row, { endpoint, received, stone: index ? 10862 : 10622, woodRate: 200,
      queues: { used: 1 - index, available: 1, max: 3 }, reddot: { nodes: [], leafCount: 0, serverNow: now } })
    fields(row.harvest, { collectAllUnlocked: false, requiredMainLevel: 12, serverNow: now })
    same(row.harvest.resources.map(r => r.type).sort(), types)
    same(row.harvest.resources.find(r => r.type === 'WOOD').collectableBuildingId, null)
  }
  const [upgrade, cancel] = refreshes
  same(upgrade.receipt, { buildingId: id, level: 1, finishAt: now + 20000, cost: [{ type: 'STONE', amount: 400 }], powerDelta: 4 })
  same(upgrade.detail, { power: { displayPower: 294, matchPower: 72, peakPower: 90 }, currentMatchPower: 0,
    peakMemoryFloor: 72, breakdown: { building: 294, troops: 0, heroes: 0, tech: 0, equipment: 0 }, serverNow: now })
  same(cancel.receipt, { buildingId: id, refund: [{ type: 'STONE', amount: 240 }] })
  same(cancel.harvest, upgrade.harvest)
  same(cancel.detail.serverNow, now)
  const resources = cancel.detail.resources
  same(resources.map(row => row.type).sort(), types)
  same(resources.find(row => row.type === 'WOOD').perHour, 200)
  same(resources.find(row => row.type === 'STONE').current, 10862)
  for (const r of resources) {
    same(r.full, r.current >= r.cap)
    same(r.breakdown.reduce((sum, b) => sum + b.amount, 0), r.perHour)
  }
  const tail = refreshes.flatMap(r => r.received)
  same(report.requests.slice(-tail.length), tail)
  const login = ['/ops/app/version', '/player/init'].map(path => ({ method: 'POST', path }))
  same(report.requests.filter(r => r.method !== 'GET'), [...login, ...login, upgrade.received[0], cancel.received[0]])
  const fallback = ['/army/list', '/hero/list', '/bag/list', '/stage/list', '/stamina', '/quest/list']
  same(report.fallbacks, [...fallback, ...fallback].map(path => ({ method: 'GET', path })))
}

function verifySites(dir, height, zoom, sites, { choosing, picker, restored }) {
  context = dir + '/sites'
  same(sites.height, height)
  const idle = { size: [960, height], zoom, count: 14, released: true, used: 0, mode: false, selected: null,
    bar: true, expanded: false, modal: false, cancel: null, build: restored.build.at, caption: '建造', calls: [] }
  same(sites.initial, idle)
  same(sites.hud.after, { ...idle, mode: true, expanded: true, build: choosing.build.at, caption: '取消建造' })
  same(sites.hud.grid, height === 360 ? [5, 5] : [5, 0])
  point(sites.hud.at, height)
  const [x, y] = sites.hud.at
  assert.ok(x >= 960 * 0.64 && x <= 960 * 0.88 && y >= height - 152 + 5 && y <= height - 76 - 5)
  const targets = [[[3, 4], [4, 4]], [[5, 2], [2, 3]], [[1, 3], [0, 4]], [[1, 4], [2, 5]]]
  same(sites.covered.length, height === 360 ? 1 : 0)
  const points = [...sites.sites, ...sites.covered]
  same(points.length, targets.length)
  for (const [i, p] of points.entries()) {
    const [grid, neighbor] = targets[i]
    const underBar = i >= sites.sites.length
    point(p.at, height)
    same(p.at[1] >= height - 152 && p.at[1] <= height - 76, underBar)
    const placement = { grid, neighbor, local: [0, -10], at: p.at, occupied: false, overlap: true, underBar }
    if (underBar) same(p, placement)
    else same(p, { ...placement, actual: grid, modal: true, cancel: picker.picker.cancel, restored: true })
  }
  same(new Set(points.map(p => p.at.join(','))).size, targets.length)
  same(sites.final, { ...idle, calls: sites.sites.map(p => p.grid) })
}

function verifyReport(dir, height, zoom, report, hashes) {
  context = dir + '/report'
  fields(report, { task: 'CITY-ART-04 legacy pending site, fixture mutations', exit: 0, error: null,
    deniedWrites: [], blocked: [], failed: [], pageErrors: [], consoleErrors: [],
    viewport: { width: 960, height, deviceScaleFactor: 1 },
    cleanup: { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true },
    boundaries: { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false },
    build: { tool: 'Cocos Creator 3.8.7', sourceHead: hashes.isolatedBuildHead, wrapperExitCode: 0,
      cocosRawExitCode: 36, missingOrInvalidCount: 0, profilerDisabled: true } })
  fields(report.sourceAudit, hashes)
  assert.match(report.sourceAudit.currentSourceHead, /^[0-9a-f]{40}$/)
  same(report.sourceAudit.isolatedWorktreeStatus.split(/\r?\n/).map(line => line.trim()).sort(),
    Object.keys(sources).map(key => 'M client/assets/scripts/' + key).sort())
  const { fixture, state } = report
  fields(fixture, { variant: 'north-legacy-unfinished', id: 'city-art02-midgame-d347bd68',
    backingStore: 'in-memory repositories', realBackendReached: false, gridSize: 6, buildOptions: [option],
    queues: { used: 0, available: 1, max: 3 }, sourceHttpStatus: { playerInit: 200, builds: Array(21).fill(200), finalCityList: 200 } })
  fields(state, { zoom, contentWidth: 960, contentHeight: height, selectedId: null, gridSize: 6,
    referenceStage: true, buildMode: false, previews: [], buildings: fixture.buildings })
  same(state.buildings.map(b => b.configId).sort(), Object.keys(expectedGrid).sort())
  same(state.rows.length, 14)
  const occupied = new Set()
  for (const b of state.buildings) {
    const { configId, gridX, gridY, name, level } = b
    same([gridX, gridY], expectedGrid[configId])
    occupied.add(gridY * 6 + gridX)
    fields(b, { id: configId === 'main_city' ? 'bld_main_city' : 'bld_d347bd68_' + configId,
      level: configId === 'main_city' ? 8 : 1, status: 'IDLE', finishAt: null, remainingSeconds: 0 })
    fields(state.rows.find(row => row.id === b.id), { configId, gridX, gridY, name, level,
      title: name + ' Lv' + level, statusText: '空闲', upgrading: false, paused: false })
  }
  same(state.tiles.length, 36)
  for (let i = 0; i < 36; i++) {
    const tile = state.tiles.find(t => t.gridX === i % 6 && t.gridY === Math.floor(i / 6))
    assert.ok(tile, 'missing tile ' + i)
    same([tile.icon, tile.nameplate, tile.labelAnchor, tile.nameLabel, tile.levelLabel], Array(5).fill(occupied.has(i)))
  }
}

try {
  assert.ok(process.argv.length === 3 && path.isAbsolute(root), 'usage: node audit-legacy134.mjs <absolute evidence directory>')
  const hashes = manifests()
  const results = []
  let source
  for (const height of [360, 540, 600]) {
    const dir = height + '-north-picker'
    context = dir
    const zoom = height === 360 ? 0.6 : 0.95
    const legacy = json(dir, 'legacy.json')
    const sites = json(dir, 'sites.json')
    const report = json(dir, 'report.actual.json')
    verifyReport(dir, height, zoom, report, hashes)
    source ??= report.sourceAudit
    same(report.sourceAudit, source, 'sourceAudit differs across heights')
    const picked = verifyPhases(dir, height, zoom, legacy, report)
    verifyActions(dir, legacy, report)
    verifySites(dir, height, zoom, sites, picked)
    results.push({ height, png: legacy.phases.length, actions: legacy.actions.length,
      hits: sites.sites.length, covered: sites.covered.map(p => p.grid), hudBlocked: true, restored: true, cleanup: true })
  }
  console.log(JSON.stringify({ ok: true, scope: 'archived-local-fixture', sourceHead: source.currentSourceHead,
    cityViewSha256: hashes.primaryCityPanelViewSha256, results }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, context, error: error.message.slice(0, 400) }))
  process.exitCode = 1
}
