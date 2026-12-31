import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const base = 'tmp/city-art04-tall-20261216-run'
const read = name => JSON.parse(readFileSync(path.join(root, base + name, 'runtime/report.actual.json'), 'utf8'))
const hashFile = name => createHash('sha256').update(readFileSync(path.join(root, name))).digest('hex')
const first = read('04')
const narrow = read('05')
const red1 = read('01')
const red2 = read('02')
const red3 = read('03')
assert.equal(first.exit, 0)
assert.equal(narrow.exit, 0)
assert.equal(first.state.gridSize, 6)
assert.equal(narrow.state.gridSize, 6)
assert.equal(first.state.tiles.length, 36)
assert.equal(narrow.state.tiles.length, 36)
assert.equal(first.fixture.layout, 'north')
assert.equal(first.sourceAudit.fixtureSha256, 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2')
assert.deepEqual(first.sourceAudit, narrow.sourceAudit)
const expectedRear = [[1,0],[0,0],[4,1],[4,0]]
function geometry(report) {
  const tower = report.interaction.geometry.tower
  const rearCells = report.state.tiles.filter(tile => tile.sibling < tower.sibling)
    .sort((a,b) => a.sibling-b.sibling)
    .map(tile => ({ gridX: tile.gridX, gridY: tile.gridY, sibling: tile.sibling, base: tile.base,
      inside: tile.base.x >= tower.iconBounds.left && tile.base.x <= tower.iconBounds.right
        && tile.base.y >= tower.iconBounds.top && tile.base.y <= tower.iconBounds.bottom }))
  assert.deepEqual(rearCells.map(cell => [cell.gridX,cell.gridY]), expectedRear)
  assert.equal(rearCells.some(cell => cell.inside), false)
  const nearest = [...rearCells].sort((a,b) => {
    const dx = p => Math.max(tower.iconBounds.left-p.base.x, 0, p.base.x-tower.iconBounds.right)
    const dy = p => Math.max(tower.iconBounds.top-p.base.y, 0, p.base.y-tower.iconBounds.bottom)
    return Math.hypot(dx(a),dy(a))-Math.hypot(dx(b),dy(b))
  })[0]
  const dx = Math.max(tower.iconBounds.left-nearest.base.x, 0, nearest.base.x-tower.iconBounds.right)
  const dy = Math.max(tower.iconBounds.top-nearest.base.y, 0, nearest.base.y-tower.iconBounds.bottom)
  return { tower, rearCells, nearestRearBase: { ...nearest, distanceToTowerBounds: Math.hypot(dx,dy) },
    boundType: 'axis-aligned Cocos UITransform of main_city icon', unit: 'CSS px' }
}
const wideGeometry = geometry(first)
const narrowGeometry = geometry(narrow)
const occupiedRearCells = first.fixture.buildings.filter(building => expectedRear.some(([x,y]) => building.gridX === x && building.gridY === y)).map(building => ({configId:building.configId,gridX:building.gridX,gridY:building.gridY})).sort((a,b)=>a.gridY-b.gridY||a.gridX-b.gridX)
const emptyRearCells = expectedRear.filter(([x,y]) => !first.fixture.buildings.some(building => building.gridX === x && building.gridY === y)).map(([gridX,gridY])=>({gridX,gridY}))
assert.deepEqual(emptyRearCells, [{gridX:1,gridY:0}])
function validateRuntime(report, width, height) {
  assert.deepEqual(report.viewport, { width, height, deviceScaleFactor: 1 })
  assert.equal(report.interaction.steps.length, 3)
  assert.deepEqual(report.interaction.steps.map(step => step.configId), ['main_city','warehouse','main_city'])
  for (const step of report.interaction.steps) {
    assert.equal(step.click.verified, true)
    assert.equal(step.click.clicked, true)
    assert.ok(step.click.attempts.every(attempt => attempt.hitTest && attempt.insideCanvas && attempt.roundTripOk))
    assert.equal(step.after.selectedId, step.expected.selectedId)
    assert.equal(step.after.selectedTitle, step.expected.selectedTitle)
    assert.equal(step.after.selectedStatus, step.expected.selectedStatus)
    assert.equal(step.after.buildMode, false)
  }
  assert.equal(report.requests.length, 21)
  assert.equal(report.fallbacks.length, 8)
  for (const key of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.equal(report[key].length, 0, key)
  assert.ok(Object.values(report.cleanup).every(Boolean))
  for (const step of report.interaction.steps) {
    const imagePath = step.screenshot.path
    assert.equal(hashFile(imagePath), step.screenshot.sha256)
  }
}
validateRuntime(first, 1440, 900)
validateRuntime(narrow, 960, 360)
assert.equal(red1.exit, 1)
assert.match(red1.error.message, /2bffb6ba682b64735d616d49b598dbd1a7f70298/)
assert.equal(red2.exit, 1)
assert.ok(red2.error.message.includes('M client/assets/scripts/scene/CityPanelView.ts'))
assert.equal(red3.exit, 1)
assert.equal(red3.error, null)
assert.equal(red3.interaction.steps.length, 3)
assert.equal(red3.screenshot, null)

const evidence = {
  task: '#2775 CITY-ART-04 tall main_city and legal rear-base availability',
  verdict: 'PASS_MAIN_CITY_AND_WAREHOUSE_SELECTION_ONLY; TALL_REAR_BASE_INTERSECTION_NOT_AVAILABLE_IN_TESTED_LEGAL_VIEWPORTS',
  contract: { source: 'art-src/内城场景美术_VibeCoding规格.md:186', requirement: 'Each building base center must hit itself; samples must include adjacent, overlapping, tall and edge cases.' },
  provenance: { branch: first.sourceAudit.currentSourceHead ? 'codex/actionable-main-20261205' : null,
    currentSourceHeadAtRun: first.sourceAudit.currentSourceHead,
    frozenBundleHead: first.sourceAudit.isolatedBuildHead,
    frozenWorktreeStatus: first.sourceAudit.isolatedWorktreeStatus,
    CityPanelViewSha256: first.sourceAudit.primaryCityPanelViewSha256,
    isolatedCityPanelViewSha256: first.sourceAudit.isolatedCityPanelViewSha256,
    buildIndexSha256: first.sourceAudit.buildIndexSha256,
    buildApplicationSha256: first.sourceAudit.buildApplicationSha256,
    build: 'Reused the frozen Cocos Creator 3.8.7 web-mobile bundle built during #2774; no build was run in this stage.' },
  fixture: { path: first.sourceAudit.fixturePath, sha256: first.sourceAudit.fixtureSha256,
    layout: first.fixture.layout, profile: 'test', backingStore: first.fixture.backingStore,
    playerId: first.fixture.playerId, gridSize: 6, buildingCount: first.fixture.buildings.length,
    mainCity: first.fixture.buildings.find(item => item.configId === 'main_city'),
    warehouse: first.fixture.buildings.find(item => item.configId === 'warehouse'),
    fixtureOrigin: 'Previously captured normal test-profile HTTP service response and stored-state readback; reused byte-identically.' },
  runtime: [
    { run: 'run04', command: 'PowerShell ./tmp/city-art04-tall-20261216-run04/runner.ps1', viewport: first.viewport,
      zoom: first.state.zoom, exitCode: first.exit, geometry: wideGeometry,
      transitions: first.interaction.steps.map(step => ({ configId: step.configId, id: step.id,
        gridX: step.gridX, gridY: step.gridY, hitNode: step.hitNode, click: step.click,
        selectedId: step.after.selectedId, selectedTitle: step.after.selectedTitle,
        selectedStatus: step.after.selectedStatus, screenshot: step.screenshot })) },
    { run: 'run05', command: 'PowerShell ./tmp/city-art04-tall-20261216-run05/runner.ps1', viewport: narrow.viewport,
      zoom: narrow.state.zoom, exitCode: narrow.exit, geometry: narrowGeometry,
      transitions: narrow.interaction.steps.map(step => ({ configId: step.configId, id: step.id,
        gridX: step.gridX, gridY: step.gridY, hitNode: step.hitNode, click: step.click,
        selectedId: step.after.selectedId, selectedTitle: step.after.selectedTitle,
        selectedStatus: step.after.selectedStatus, screenshot: step.screenshot })) }
  ],
  preservedHarnessFailures: [
    { run: 'run01', exitCode: red1.exit, error: red1.error.message, classification: 'stale expected isolated source HEAD; browser was not started' },
    { run: 'run02', exitCode: red2.exit, error: red2.error.message, classification: 'stale clean-worktree expectation; #2774 frozen source intentionally contains the modified production file' },
    { run: 'run03', exitCode: red3.exit, error: 'All three clicks/selection assertions succeeded, but the aggregate screenshot variable was not assigned, so runner reported exit1.', classification: 'harness false negative; original report retained' }
  ],
  bounds: { measuredLegalViewports: ['1440x900 (logical 960x600, zoom 0.95)', '960x360 (logical 960x360, zoom 0.6)'],
    rearGridCellsByActualSceneSiblingOrder: expectedRear.map(([gridX,gridY])=>({gridX,gridY})),
    occupiedRearGridCells: occupiedRearCells, emptyRearGridCells: emptyRearCells,
    testedRearBaseCentersWithinMainCityIconBounds: 0,
    conclusion: 'The north fixture has no rear grid base center inside the main_city icon rectangle in either tested supported viewport. Therefore this stage did not exercise a tall-sprite hit-stealing case; it does not prove no such case exists at every legal camera/layout.' },
  sourceGeometryTrace: { cityStageCreatedAt: 'client/assets/scripts/scene/CityPanelView.ts:691',
    gridBuiltUnderStageAt: 'client/assets/scripts/scene/CityPanelView.ts:958, 1404-1464',
    zoomTransformAt: 'client/assets/scripts/scene/CityPanelView.ts:866',
    implication: 'For a fixed viewport layout, zoom applies a uniform CityStage scale/translation to both Grid base points and BuildingIcon bounds; zoom alone cannot create a base-center/bounds intersection absent from the captured layout. Viewport reflow can change layout, so only the two measured viewport layouts are covered.' },
  runtimeSummary: { eachViewport: { loopbackRequests: 21, fixtureFallbacks: 8,
    deniedWrites: 0, blockedRequests: 0, failedRequests: 0, pageErrors: 0, consoleErrors: 0,
    cleanup: { page: true, context: true, browser: true, preview: true } },
    realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN' },
  boundaries: { noProductSourceChanged: true, cityArt04Complete: false, overallVisualAccepted: false, projectComplete: false }
}
const visualReview = {
  reviewedAt: new Date().toISOString(),
  source: 'Full-size 1440x900 and 960x360 Cocos screenshots from run04 and run05, visually inspected.',
  screenshots: [
    ...first.interaction.steps.map(step=>({path:step.screenshot.path,sha256:step.screenshot.sha256,viewport:'1440x900'})),
    ...narrow.interaction.steps.map(step=>({path:step.screenshot.path,sha256:step.screenshot.sha256,viewport:'960x360'}))
  ],
  observations: [
    '1440x900: main castle and warehouse are visible; the detail title/status changes to 主城Lv8/空闲, 仓库Lv1/空闲, then 主城Lv8/空闲, matching actual selected instance IDs.',
    '960x360: the same three actual selections and details are visible, but the city presentation and labels are much smaller; the detail panel overlaps lower building plaques.',
    'In both screenshots, no tested rear base center lies within the main-city icon rectangle; these images cannot establish the required tall-overlap sample.',
    'This review does not accept CITY-ART-06 minimum-view readability or CITY-ART-04 tall hit coverage.'
  ],
  result: 'SELECTION_READBACK_PASS; TALL_OVERLAP_SAMPLE_UNAVAILABLE_IN_THE_TESTED_NORTH_FIXTURE_VIEWPORTS',
  overallProjectAcceptance: false
}
const runDir = path.join(root, base + '06')
writeFileSync(path.join(runDir,'evidence.actual.json'), JSON.stringify(evidence,null,2)+String.fromCharCode(10), {flag:'w'})
writeFileSync(path.join(runDir,'visual-review.actual.json'), JSON.stringify(visualReview,null,2)+String.fromCharCode(10), {flag:'w'})
console.log(JSON.stringify({verdict:evidence.verdict,runs:evidence.runtime.map(item=>({run:item.run,exitCode:item.exitCode,viewport:item.viewport,nearest:item.geometry.nearestRearBase,inside:item.geometry.rearCells.filter(cell=>cell.inside).length})),screenshots:visualReview.screenshots.length},null,2))
