// Run with Node 20 in the project root after the Web Mobile fixture captures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const read = (...parts) => JSON.parse(readFileSync(join(dir, ...parts), 'utf8'))
const sha = (...parts) => createHash('sha256').update(readFileSync(join(dir, ...parts))).digest('hex')
const sizes = {"north":[600,540,361,360],"south":[641,600,540,463,462,444,361,360],"mixed":[600,540,484,483,390,360],"partial":[600,540,360]}
const fields = ['anchorsSha256', 'primaryCityPanelViewSha256', 'guideSha256', 'bootstrapSha256', 'guideLayoutSha256', 'catalogSha256']
const inputs = read('inputs.json')
assert.equal(inputs.length, fields.length)
assert.equal(read('wrapper.exit'), 0)
const reference = read('600-north-register', 'report.actual.json').sourceAudit
const round = value => Number(value.toFixed(4))

function gaps(g) {
  const nav = g.hud.find(([name]) => name === 'NavBar')[1]
  assert.equal(nav[1], g.canvas[1] - 60)
  assert.equal(g.walls.length, 2)
  assert.ok(g.walls.every(w => w.corners.length === 4))
  const wallBottom = Math.max(...g.walls.flatMap(w => w.corners.map(p => p[1])))
  const lowerEdge = ([, top, , h]) => top + h
  const buildings = Math.max(...g.buildings.flatMap(b => [lowerEdge(b.icon), lowerEdge(b.plate)]))
  return { gate: round(nav[1] - wallBottom), buildings: round(nav[1] - buildings) }
}

const before = read('controls', '361-south', 'geometry.json')
const beforeReport = read('controls', '361-south', 'report.actual.json')
assert.equal(sha('controls', '361-south', 'city.png'), beforeReport.screenshot.sha256)
assert.deepEqual(before.canvas, [960, 361])
assert.equal(before.zoom, 0.95)
const previous = gaps(before)
assert.ok(previous.gate < -110 && previous.buildings < 0)
const failed = read('controls', '360-partial', 'clicks.json').filter(c => !c.ok)
assert.equal(failed.length, 1)
const [miss] = failed
assert.equal(miss.part, 'plate')
assert.equal(miss.type, 'farm')
assert.equal(miss.after.selectedId, null)
assert.equal(read('controls', '360-partial', 'report.actual.json').exit, 1)
const popupScreenshot = sha('controls', '360-partial', 'fail-farm-plate.png')

function verifyReceipt(folder, height, fixture) {
  const report = read(folder, 'report.actual.json')
  assert.equal(report.exit, 0, folder)
  assert.equal(report.fixture.realBackendReached, false)
  assert.deepEqual(report.viewport, { width: 960, height, deviceScaleFactor: 1 })
  assert.equal(report.build.wrapperExitCode, 0)
  assert.equal(report.build.missingOrInvalidCount, 0)
  assert.equal(report.build.profilerDisabled, true)
  assert.deepEqual(report.cleanup, { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true })
  for (const key of ['deniedWrites', 'blocked', 'failed', 'pageErrors', 'consoleErrors']) assert.deepEqual(report[key], [], folder + ' ' + key)
  fields.forEach((field, index) => assert.equal(report.sourceAudit[field], inputs[index].Hash.toLowerCase()))
  for (const field of ['buildIndexSha256', 'buildApplicationSha256']) {
    assert.match(report.sourceAudit[field], /^[0-9a-f]{64}$/)
    assert.equal(report.sourceAudit[field], reference[field])
  }
  assert.equal(report.sourceAudit.fixtureSha256, fixture)
  return report
}

let events = 0
let dismissals = 0
let homes = 0
const frames = []
for (const [layout, heights] of Object.entries(sizes)) {
  for (const height of heights) {
    const id = height + '-' + layout
    const folder = id + '-register'
    const g = read(folder, 'geometry.json')
    const fixture = read('600-' + layout + '-register', 'report.actual.json').sourceAudit.fixtureSha256
    assert.match(fixture, /^[0-9a-f]{64}$/)
    const report = verifyReceipt(folder, height, fixture)
    const matrix = verifyReceipt(id + '-verified', height, fixture)
    assert.equal(sha(folder, 'city.png'), report.screenshot.sha256)
    assert.deepEqual(g.canvas, [960, height])
    assert.deepEqual(g.content, g.canvas)
    assert.equal(g.viewAdjusted, false)
    assert.equal(g.buildings.length, layout === 'partial' ? 8 : 15)
    assert.equal(g.buildings.length, report.fixture.buildings.length)
    assert.equal(matrix.state.zoom, g.zoom)
    const expectedZoom = Math.min(0.95, 0.6 + (height - 360) * 7 / 3600)
    assert.ok(Math.abs(g.zoom - expectedZoom) < 1e-6, id)
    const clearance = gaps(g)
    assert.ok(clearance.gate >= 3 && clearance.buildings >= 2, id)
    if (height === 483 || height === 484) {
      const panel = g.hud.find(([name]) => name === 'ResourcePlate')[1]
      assert.equal(panel[2] < 160, height === 483)
    }
    const clicks = read(id + '-verified', 'clicks.json')
    assert.equal(clicks.length, g.buildings.length * 2, id)
    for (const b of g.buildings) {
      const row = report.fixture.buildings.find(entry => entry.id === b.id)
      assert.deepEqual(b.grid, [row.gridX, row.gridY])
      assert.equal(b.type, row.configId)
      assert.ok(b.active && b.texture)
      for (const part of ['base', 'plate']) {
        const matches = clicks.filter(c => c.expected === row.id && c.part === part)
        assert.equal(matches.length, 1)
        const [click] = matches
        const pos = row.gridY * report.fixture.gridSize + row.gridX
        const target = (part === 'plate' ? 'LabelAnchor-' : 'Grid-') + pos
        assert.deepEqual(click.event.targets, [target], id + ' ' + b.type + ' ' + part)
        assert.ok(click.preflight.clear && click.event.frame > click.preflight.frame)
        assert.equal(click.expectedPopup, layout !== 'north')
        assert.equal(Boolean(click.dismissal), click.expectedPopup)
        const [x, y, w, h] = b.plate
        const [px, py] = part === 'plate' ? [x + w / 2, y + h / 2] : [b.world[0], height - b.world[1]]
        assert.ok(Math.hypot(px - click.actual[0], py - click.actual[1]) < 0.002)
        assert.equal(click.before, null)
        assert.equal(click.after.selectedId, row.id)
        assert.equal(click.after.title, row.name + ' Lv' + row.level)
        assert.equal(click.after.zoom, g.zoom)
        assert.ok(click.ok && click.after.visible && !click.after.buildMode && !click.after.viewAdjusted)
        if (id === '360-partial' && b.id === miss.expected && part === miss.part) assert.deepEqual(click.actual, miss.actual)
        if (click.dismissal) dismissals++
        events++
      }
    }
    if (layout === 'south') {
      verifyReceipt(id + '-home', height, fixture)
      const steps = read(id + '-home', 'gesture.json')
      assert.deepEqual(steps.map(s => s.phase), ['selected', 'drag', 'refresh', 'zoomed', 'home'])
      const keep = g.buildings.find(b => b.type === 'main_city')
      const mill = g.buildings.find(b => b.type === 'lumber_camp')
      assert.ok(steps.slice(0, 4).every(s => s.id === mill.id))
      assert.ok(steps[1].adjusted && steps[2].adjusted && steps[3].zoom > g.zoom)
      const home = steps.at(-1)
      assert.equal(home.id, keep.id)
      assert.equal(home.zoom, g.zoom)
      assert.equal(home.adjusted, false)
      assert.deepEqual(home.label, [keep.name, keep.level])
      const { x, y, r, b } = home.icon
      assert.ok([x, y, r - x, b - y].every((v, i) => Math.abs(v - keep.icon[i]) < 0.01))
      homes++
    }
    frames.push({ id, zoom: round(g.zoom), clearance, clicks: clicks.length, sha256: report.screenshot.sha256 })
  }
}
assert.deepEqual([frames.length, events, dismissals, homes], [21, 588, 468, 8])
const report = { previous, popupScreenshot, units: 'screen px', frames, events, dismissals, homes }
writeFileSync(join(dir, 'overview-audit.json'), JSON.stringify(report, null, 2) + '\n')
console.log({ previous, frames: frames.length, events, dismissals, homes })
