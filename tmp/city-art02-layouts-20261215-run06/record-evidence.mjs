import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const root = process.cwd()
const names = ['partial', 'north', 'south', 'mixed']
const fixtureDir = path.join(root, 'tmp/city-art02-layouts-20261215-run02')
const runtimeDir = path.join(root, 'tmp/city-art02-layouts-20261215-run05')
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const cellUnion = new Set()
const configs = new Set()
const layouts = {}
for (const name of names) {
  const fixturePath = path.join(fixtureDir, name + '.actual.json')
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
  const reportDir = path.join(runtimeDir, name)
  const report = JSON.parse(readFileSync(path.join(reportDir, 'report.actual.json'), 'utf8'))
  const city = fixture.cityListResponse.data
  const expectedCount = name === 'partial' ? 8 : 15
  assert.equal(report.exit, 0)
  assert.equal(report.state.buildings.length, expectedCount)
  assert.equal(report.state.rows.length, expectedCount)
  assert.equal(report.state.tiles.filter(tile => tile.icon).length, expectedCount)
  assert.equal(city.buildings.length + city.buildOptions.length, 15)
  assert.equal(report.state.selectedId, null)
  assert.equal(report.state.buildMode, false)
  assert.deepEqual(report.pageErrors, [])
  assert.deepEqual(report.consoleErrors, [])
  assert.deepEqual(report.failed, [])
  assert.deepEqual(report.blocked, [])
  assert.deepEqual(report.deniedWrites, [])
  assert.ok(Object.values(report.cleanup).every(Boolean))
  const rows = city.buildings.map(building => {
    const cell = building.gridY * city.gridSize + building.gridX
    cellUnion.add(cell)
    configs.add(building.configId)
    const saved = fixture.storedCity.buildings.find(row => row.instanceId === building.id)
    const rendered = report.state.tiles.find(row => row.gridX === building.gridX && row.gridY === building.gridY && row.icon)
    assert.ok(saved && rendered)
    assert.equal(saved.configId, building.configId)
    assert.equal(saved.level, building.level)
    assert.equal(saved.status, building.status)
    assert.equal(rendered.name, building.name)
    assert.equal(rendered.level, building.level + '级')
    assert.equal(rendered.frameUuid, report.fixture.expectedFrames[building.configId])
    return { id: building.id, configId: building.configId, name: building.name, level: building.level,
      gridX: building.gridX, gridY: building.gridY, status: building.status,
      spriteFrameUuid: rendered.frameUuid, baseScreenPx: rendered.base, nameplateScreenPx: rendered.label }
  })
  const imagePath = path.join(reportDir, 'city-art02-layout-1440x900.png')
  assert.ok(existsSync(imagePath))
  assert.equal(hash(imagePath), report.screenshot.sha256)
  layouts[name] = { fixturePath: path.relative(root, fixturePath), fixtureSha256: hash(fixturePath),
    layout: name, deviceId: fixture.deviceId, fixedClockEpochMs: fixture.fixedClockEpochMs,
    historyEntries: fixture.history.length, buildingCount: expectedCount, buildOptionCount: city.buildOptions.length,
    rows, screenshot: { path: path.relative(root, imagePath), width: 1440, height: 900,
      bytes: statSync(imagePath).size, sha256: hash(imagePath) },
    runtime: { exit: report.exit, requests: report.requests.length, fallbacks: report.fallbacks.length,
      cleanup: report.cleanup, overlay: report.overlay } }
}
assert.equal(cellUnion.size, 36)
assert.equal(configs.size, 15)
const out = path.join(root, 'tmp/city-art02-layouts-20261215-run06')
mkdirSync(out, { recursive: true })
const evidence = { task: '#2767 CITY-ART-02 service-created layouts and visual instance mapping',
  result: 'POSITION_AND_INSTANCE_MAPPING_PASS_WITH_VISUAL_OVERLAP_FINDINGS',
  checkout: { branch: 'codex/actionable-main-20261205', sourceHead: '53385266289f646d1fa83a6580bd01435c9b7618' },
  method: { springProfile: 'test', backingStore: 'in-memory repositories', threeIndependentDevices: true,
    sameDeviceRelogin: true, buildsViaCityAppService: true, injectedCitySnapshots: false },
  coverage: { gridSize: 6, legalCells: [...cellUnion].sort((a, b) => a - b), legalCellCount: cellUnion.size,
    configIds: [...configs].sort(), fullLayouts: ['north', 'south', 'mixed'], partialLayout: 'partial',
    everyConfigAtEveryCell: false },
  frozenClient: { cocosCreator: '3.8.7', buildHead: '613e57e1c6c2d22b210ef762bef531d63e237f7b',
    cityPanelViewSha256: 'c0f6644a17a61dd4d93379449fcb6a053fbe1fad063473422d95b8d06b9c8a1c',
    physicalViewport: '1440x900', logicalViewport: '960x600', zoom: 0.95 }, layouts,
  preservedFailures: [
    { run: 'run01', exit: 1, surefire: '1 run, 0 failures, 1 error, 0 skipped',
      cause: 'Spring context read the fixed clock before the test method; ActivityRuleHistory rejected rollback with 活动修订时钟倒退，拒绝改写规则历史.',
      resolution: 'Initialize the AtomicLong clock before Spring context creation.' },
    { run: 'run03', exit: 1, cause: "Harness omitted social summary events. Client raised Cannot read properties of undefined (reading 'filter'), POST /ops/crash code19001; no usable screenshot.",
      resolution: 'Add the local empty events fixture before scene initialization.' },
    { run: 'run04', exit: 1, cause: 'A real offline-report popup obscured the city screenshot.',
      resolution: 'run05 hit-tested and clicked 离线汇总知道了 with the project Cocos click helper.' }
  ], boundaries: { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN',
    strictG01B09: 'FAIL', overallVisual: 'OPEN', projectAcceptance: 'OPEN' } }
const review = { task: evidence.task,
  method: 'Manually inspected each original 1440x900 screenshot at delivered resolution after browser assertions passed.',
  screenshots: Object.values(layouts).map(item => ({ layout: item.layout, ...item.screenshot })),
  findings: [
    { layout: 'partial', detail: 'The lower-left build button obscures part of the barracks nameplate.' },
    { layout: 'north', detail: 'The Academy/Research control overlaps the Siege Workshop sprite and nameplate.' },
    { layout: 'south', detail: 'Several south-edge nameplates overlap building sprites or controls.' },
    { layout: 'mixed', detail: 'Several lower-right and lower-edge labels overlap building sprites or each other.' }
  ],
  outcome: 'All stored building instances and 15 sprite-frame UUIDs are mapped in Cocos readback. The four HTTP layouts cover all 36 cells in aggregate. Readability overlaps leave CITY-ART-02 visual acceptance open.',
  limitation: 'This evidence does not test every building type at every cell or prove readability of all arrangements.' }
writeFileSync(path.join(out, 'evidence.actual.json'), JSON.stringify(evidence, null, 2) + String.fromCharCode(10), { flag: 'wx' })
writeFileSync(path.join(out, 'visual-review.actual.json'), JSON.stringify(review, null, 2) + String.fromCharCode(10), { flag: 'wx' })
console.log(JSON.stringify({ legalCells: cellUnion.size, configs: configs.size, result: evidence.result }, null, 2))
