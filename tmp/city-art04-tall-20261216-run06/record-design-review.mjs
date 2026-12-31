import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const run06 = 'tmp/city-art04-tall-20261216-run06/'
const report = run => JSON.parse(readFileSync(path.join(root, 'tmp/city-art04-tall-20261216-run' + run, 'runtime/report.actual.json'), 'utf8'))
const hashFile = file => createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex')
const wide = report('04')
const narrow = report('05')
const red16x9 = report('07')
const sixteenNine = report('08')
const evidencePath = path.join(root, run06, 'evidence.actual.json')
const reviewPath = path.join(root, run06, 'visual-review.actual.json')
const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'))
const review = JSON.parse(readFileSync(reviewPath, 'utf8'))

assert.equal(red16x9.exit, 1)
assert.match(red16x9.error.message, /540 !== 600/)
assert.equal(red16x9.screenshot, null)
assert.ok(red16x9.failureScreenshot)
assert.equal(hashFile(red16x9.failureScreenshot.path), red16x9.failureScreenshot.sha256)
assert.equal(Object.values(red16x9.cleanup).every(Boolean), true)
assert.equal(sixteenNine.exit, 0)
assert.deepEqual(sixteenNine.viewport, { width: 1280, height: 720, deviceScaleFactor: 1 })
assert.equal(sixteenNine.state.contentWidth, 960)
assert.equal(sixteenNine.state.contentHeight, 540)
assert.equal(sixteenNine.state.zoom, 0.95)
assert.equal(sixteenNine.interaction.steps.length, 3)
assert.deepEqual(sixteenNine.interaction.steps.map(step => step.configId), ['main_city', 'warehouse', 'main_city'])
assert.equal(sixteenNine.interaction.steps.every(step => step.click.verified && step.after.selectedId === step.expected.selectedId), true)
assert.equal(sixteenNine.requests.length, 21)
assert.equal(sixteenNine.fallbacks.length, 8)
for (const key of ['deniedWrites', 'blocked', 'failed', 'pageErrors', 'consoleErrors']) assert.equal(sixteenNine[key].length, 0, key)
assert.equal(Object.values(sixteenNine.cleanup).every(Boolean), true)
for (const step of sixteenNine.interaction.steps) assert.equal(hashFile(step.screenshot.path), step.screenshot.sha256)

const mainTile = sixteenNine.state.tiles.find(tile => tile.gridX === 3 && tile.gridY === 3 && tile.name === '主城')
assert.ok(mainTile)
const rearTiles = sixteenNine.state.tiles.filter(tile => tile.sibling < mainTile.sibling).sort((a, b) => a.sibling - b.sibling)
assert.deepEqual(rearTiles.map(tile => [tile.gridX, tile.gridY]), [[1,0], [0,0], [4,1], [4,0]])
const rearGeometry = rearTiles.map(tile => {
  const bounds = mainTile.iconBounds
  const dx = Math.max(bounds.left - tile.base.x, 0, tile.base.x - bounds.right)
  const dy = Math.max(bounds.top - tile.base.y, 0, tile.base.y - bounds.bottom)
  return { gridX: tile.gridX, gridY: tile.gridY, sibling: tile.sibling, base: tile.base,
    insideMainCityIconBounds: dx === 0 && dy === 0, distanceToBoundsCssPx: Math.hypot(dx, dy) }
})
assert.equal(rearGeometry.some(tile => tile.insideMainCityIconBounds), false)
const nearestRear = [...rearGeometry].sort((a, b) => a.distanceToBoundsCssPx - b.distanceToBoundsCssPx)[0]
assert.equal(nearestRear.gridX, 4)
assert.equal(nearestRear.gridY, 1)

const icons = sixteenNine.state.tiles.filter(tile => tile.icon && tile.iconBounds)
const configByGrid = new Map(sixteenNine.fixture.buildings.map(building => [building.gridX + ',' + building.gridY, building]))
const rectangleCandidates = []
for (const front of icons) for (const rear of icons) {
  if (front.sibling <= rear.sibling) continue
  if (rear.base.x < front.iconBounds.left || rear.base.x > front.iconBounds.right
      || rear.base.y < front.iconBounds.top || rear.base.y > front.iconBounds.bottom) continue
  const frontBuild = configByGrid.get(front.gridX + ',' + front.gridY)
  const rearBuild = configByGrid.get(rear.gridX + ',' + rear.gridY)
  rectangleCandidates.push({ front: frontBuild.configId + ' (' + front.gridX + ',' + front.gridY + ')',
    rear: rearBuild.configId + ' (' + rear.gridX + ',' + rear.gridY + ')', geometryOnly: true })
}
const candidateKeys = rectangleCandidates.map(pair => pair.front + ' > ' + pair.rear).sort()
assert.deepEqual(candidateKeys, [
  'embassy (2,4) > barracks (0,2)',
  'embassy (2,4) > stable (2,2)',
  'hospital (4,3) > archery_range (4,2)',
  'iron_mine (2,1) > warehouse (4,1)',
  'barracks (0,2) > stable (2,2)',
].sort())

const designPath = 'art-src/generated/concepts/a16-city-composition/a16-city-composition-v0-raw.png'
const designSha = hashFile(designPath)
assert.equal(designSha, 'aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70')
const groundPath = 'client/assets/resources/ui/generated/city/city-base-v2.png'
const groundSha = hashFile(groundPath)
assert.equal(groundSha, '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
const staticTest = readFileSync(path.join(root, 'client/tests/CityPanelViewBuildEntry.test.ts'), 'utf8')
assert.ok(staticTest.includes("const skip = (p: anchors.ProjectedPlate) => (p.gridX === 4 && p.gridY === 5) || (p.gridX === 3 && p.gridY === 3)"))
assert.ok(staticTest.includes("const tall = mount(tallCity, 'main_city')"))
assert.ok(staticTest.includes('dispatch(tallFront.icon, center(tallRear))'))

const a16Review = {
  userAttachmentMatchesRepositoryOriginal: true,
  referenceImage: { path: designPath, sha256: designSha, dimensions: '1792x1024', role: 'A16 composition concept, not a runtime screenshot or packaged scene asset' },
  referenceIntent: ['central highland keep as dominant landmark', 'continuous city boundary and southern gate', 'gate-to-plaza-to-stairs-to-keep axial road', 'market stalls and civic, military and production districts around the keep'],
  companionDesign: { path: 'art-src/generated/concepts/a16-city-composition/A16_构图与锚点方案.md:25-39,56', generator: 'art-src/generated/concepts/a16-city-composition/make-a16-diagrams.mjs:66', p33InOriginalA16Table: 'civic at grid (3,3), display (560,366)',
    implementationProjection: 'client/assets/scripts/game/city/CitySceneAnchors.ts:93', p33Current: 'crown at grid (3,3), display (495,270); actual main_city base' },
  runtimeAtDesignRatio: { command: 'PowerShell ./tmp/city-art04-tall-20261216-run08/runner.ps1', exitCode: sixteenNine.exit,
    viewport: sixteenNine.viewport, logicalView: '960x540', zoom: sixteenNine.state.zoom, screenshot: sixteenNine.screenshot,
    selectedTransitions: sixteenNine.interaction.steps.map(step => ({ id: step.after.selectedId, title: step.after.selectedTitle, status: step.after.selectedStatus, screenshot: step.screenshot })) },
  currentTerrain: { path: groundPath, sha256: groundSha, roleFromSource: '1536x1024 ground-only stage; no main city or functional buildings baked; actual buildings are drawn as server-backed instances (client/assets/scripts/game/art/ArtFamilies.ts:22-24).' },
  visualComparison: { cuesRetained: ['central keep on the main axis', 'surrounding separately rendered building instances', 'terrain and road'], missingInRuntimeShot: ['continuous ring wall', 'southern gate structure', 'market stalls/plaza architecture'], interpretation: 'A16 is a spatial composition reference only; it cannot supply functional building instances, runtime hit coordinates, or acceptance screenshots.' },
  anchorGeometry: { source: 'client/assets/scripts/game/city/CitySceneAnchors.ts:93,270,333-350; client/assets/scripts/scene/CityPanelView.ts:691,866,958,1404-1464', mainCityGrid: [3,3], mainCityAnchorWorkView: {x:495,y:270}, rearCellsByCocosSibling: rearGeometry,
    nearestRearBaseToMainCityBounds: nearestRear, testedViewportCount: 3,
    result: 'No rear base center in the tested legal north fixture lies within the actual main-city icon UITransform rectangle in 1440x900, 960x360, or 1280x720. The closest 16:9 rear base is p41/(4,1), 157.404 CSS px outside the rectangle. This is a bounded runtime result, not a claim about arbitrary future layouts.' },
  otherOverlayCandidates: { method: 'actual active Cocos sprite UITransform axis-aligned bounds contain a later-drawn building base center; geometry only, not pixel-alpha or Cocos input evidence', pairs: rectangleCandidates, note: 'The barracks/stable pair was already exercised as a real overlap in #2770; these pairs do not turn a main-city rear-base sample into a valid one.' },
  staticRegressionBoundary: { path: 'client/tests/CityPanelViewBuildEntry.test.ts:2770,2778-2785,2829-2845', finding: 'The test chooses a generic overlapping plate pair while excluding p33, injects two synthetic rows at that pair, then mounts main_city on the arbitrary front tile and directly dispatches to the icon. It verifies handler geometry but is not a normal HTTP state with main_city fixed at p33 and does not model Cocos topmost input routing.' },
  preservedHarnessFailure: { run: 'tmp/city-art04-tall-20261216-run07', exitCode: red16x9.exit, exactError: red16x9.error.message, classification: 'stale 960x600 logical-height assertion; actual 1280x720 viewport maps to 960x540; no acceptance screenshot; diagnostic failure-state saved; cleanup succeeded', diagnosticScreenshot: { ...red16x9.failureScreenshot, acceptanceScreenshot: false } },
  overallVisualAcceptance: false
}

const newRun = { run: 'run08', command: 'PowerShell ./tmp/city-art04-tall-20261216-run08/runner.ps1', viewport: sixteenNine.viewport,
  logicalView: { width: sixteenNine.state.contentWidth, height: sixteenNine.state.contentHeight }, zoom: sixteenNine.state.zoom,
  exitCode: sixteenNine.exit, geometry: { mainCity: mainTile, rearCells: rearGeometry, nearestRearBase: nearestRear },
  requests: sixteenNine.requests.length, fallbackRequests: sixteenNine.fallbacks.length, deniedWrites: sixteenNine.deniedWrites.length,
  blocked: sixteenNine.blocked.length, failed: sixteenNine.failed.length, pageErrors: sixteenNine.pageErrors.length,
  consoleErrors: sixteenNine.consoleErrors.length, cleanup: sixteenNine.cleanup,
  transitions: sixteenNine.interaction.steps.map(step => ({ configId: step.configId, id: step.id, gridX: step.gridX, gridY: step.gridY,
    hitNode: step.hitNode, hitTest: step.click.verified, selectedId: step.after.selectedId, selectedTitle: step.after.selectedTitle,
    selectedStatus: step.after.selectedStatus, screenshot: step.screenshot })) }
evidence.runtime = evidence.runtime.filter(item => item.run !== 'run08')
evidence.runtime.push(newRun)
evidence.bounds.measuredLegalViewports = evidence.bounds.measuredLegalViewports.filter(value => !value.startsWith('1280x720'))
evidence.bounds.measuredLegalViewports.push('1280x720 (logical 960x540, zoom 0.95)')
evidence.bounds.rearCells16x9 = rearGeometry
evidence.bounds.nearestRearBase16x9 = nearestRear
evidence.bounds.conclusion = 'The real main_city at p33 has no rear-grid base center within its active icon rectangle in the three tested legal viewports. The central A16 keep is fixed to this p33 projection; the tested north fixture does not supply a tall-city hit-stealing sample. The older static tall test injects main_city at a synthetic non-p33 cell, so it cannot substitute for this evidence.'
evidence.sourceGeometryTrace.projectedAnchorTable = 'client/assets/scripts/game/city/CitySceneAnchors.ts:93,270'
evidence.sourceGeometryTrace.maxMainCitySize = 'client/assets/scripts/game/city/CitySceneAnchors.ts:333-350; size cap <= 300 work-view units'
evidence.designReference = a16Review
evidence.staticRegressionBoundary = a16Review.staticRegressionBoundary
evidence.preservedHarnessFailures = evidence.preservedHarnessFailures.filter(item => item.run !== 'run07')
evidence.preservedHarnessFailures.push({ run: 'run07', exitCode: red16x9.exit, error: red16x9.error.message, failureScreenshot: red16x9.failureScreenshot,
  classification: 'logical-height harness expectation stale (600 versus observed 540); no acceptance screenshot; diagnostic failure-state saved; runtime cleanup true' })
evidence.runtimeSummary.testedViewports = ['1440x900', '960x360', '1280x720']

review.source = 'A16 raw composition concept plus full-size Cocos screenshots from run04, run05 and run08; all run08 state screenshots and the run07 diagnostic failure-state image were visually inspected.'
review.screenshots = review.screenshots.filter(item => !item.path.includes('city-art04-tall-20261216-run07/runtime/failure-state.png') && !item.path.includes('city-art04-tall-20261216-run08/'))
review.screenshots.push({ ...red16x9.failureScreenshot, viewport: '1280x720 (16:9)', classification: 'diagnostic on harness red; not acceptance screenshot' }, ...sixteenNine.interaction.steps.map(step => ({ path: step.screenshot.path, sha256: step.screenshot.sha256, viewport: '1280x720 (16:9)' })))
const designObservationPrefixes = ['The user attachment is byte-identical', 'The 1280x720 Cocos view', 'The adopted city-base-v2', 'At all three tested viewports', 'The existing #2754', 'AABB candidate overlaps', 'The run07 diagnostic image']
review.observations = review.observations.filter(item => !designObservationPrefixes.some(prefix => item.startsWith(prefix)))
review.observations.push(
  'The user attachment is byte-identical to the repository A16 concept image: central highland keep, ring boundary, gate, axial road, plaza/market and surrounding districts.',
  'The 1280x720 Cocos view places the real main_city at p33 on the central road and separately renders the 15 service-backed buildings; main-city, warehouse, main-city selections match IDs/titles/statuses.',
  'The run07 diagnostic image shows the complete 15-building view without the selected-detail panel; it supports visual comparison but is not an acceptance screenshot because the harness exited1.',
  'The adopted city-base-v2 image is an empty terrain-and-road stage. Compared with the A16 composition, the runtime screenshot lacks the continuous ring wall, gate structure and market/plaza architecture; this remains a broader visual gap, not evidence that the concept image is a runtime deliverable.',
  'At all three tested viewports the rear base centers remain outside the main-city icon rectangle; in 16:9 the nearest is p41/(4,1), 157.404 CSS pixels away. The A16 image itself does not specify hit coordinates.',
  'The existing #2754 static tall test places main_city on a generic synthetic overlapping tile pair and directly dispatches to the sprite; that proves handler logic only, not a legal main_city-at-p33 Cocos interaction.',
  'AABB candidate overlaps among other instance pairs are geometry-only. The stable/barracks pair has separate real runtime evidence in #2770; those observations do not satisfy the main-city tall sample.'
)
review.designReference = a16Review
review.result = 'A16_LAYOUT_REVIEWED; MAIN_CITY_SELECTION_PASS_AT_16_9; NO_LEGAL_MAIN_CITY_REAR_BASE_INTERSECTION_IN_THREE_TESTED_VIEWPORTS; CITY_ART_04_AND_OVERALL_VISUAL_ACCEPTANCE_OPEN'
review.overallProjectAcceptance = false

const designReportPath = path.join(root, run06, 'design-reference-review.actual.json')
writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + String.fromCharCode(10))
writeFileSync(reviewPath, JSON.stringify(review, null, 2) + String.fromCharCode(10))
writeFileSync(designReportPath, JSON.stringify(a16Review, null, 2) + String.fromCharCode(10), { flag: 'w' })
console.log(JSON.stringify({ a16Sha256: designSha, cityBaseV2Sha256: groundSha, run08Exit: sixteenNine.exit,
  viewports: evidence.bounds.measuredLegalViewports, rearBaseIntersectionCount: rearGeometry.filter(tile => tile.insideMainCityIconBounds).length,
  nearestRear: nearestRear, screenshotCount: review.screenshots.length, staticTestLimitation: true }, null, 2))