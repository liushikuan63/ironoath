// Run with Node 20 in the project root after the Web Mobile fixture captures.
import assert from 'node:assert/strict'
import { checkGate } from './check-gate.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const read = (...parts) => JSON.parse(readFileSync(join(dir, ...parts), 'utf8'))
const sha = (...parts) => createHash('sha256').update(readFileSync(join(dir, ...parts))).digest('hex')
const sizes = {"north":[600,540,483,480,361,360],"south":[641,600,540,463,462,444,361,360],"mixed":[600,540,484,483,390,360],"partial":[600,540,360]}
const fields = ['anchorsSha256', 'primaryCityPanelViewSha256', 'guideSha256', 'bootstrapSha256', 'guideLayoutSha256', 'catalogSha256', 'panelSha256']
const inputs = read('inputs.json')
assert.equal(inputs.length, fields.length)
assert.equal(read('wrapper.exit'), 0)
const reference = read('600-north-register', 'report.actual.json').sourceAudit
const round = value => Number(value.toFixed(4))

function gaps(g) {
  const nav = g.hud.find(([name]) => name === 'NavBar')[1]
  assert.equal(nav[1], g.canvas[1] - 60)
  checkGate(g.walls, g.canvas.join('x'))
  const west = g.walls.find(w => w.name === 'CityWallWest')
  const east = g.walls.find(w => w.name === 'CityWallEast')
  const towerGap = Math.min(...east.corners.map(p => p[0])) - Math.max(...west.corners.map(p => p[0]))
  const stageScale = (g.terrain[1][0] - g.terrain[0][0]) / 1000
  assert.ok(towerGap / stageScale >= 100 && towerGap / stageScale <= 110)
  const opening = east.jamb.corners[0][0] - west.jamb.corners[2][0]
  assert.ok(Math.abs(opening / stageScale - 80) < .001)
  const wallBottom = Math.max(...g.walls.flatMap(w => w.corners.map(p => p[1])))
  const lowerEdge = ([, top, , h]) => top + h
  const buildings = Math.max(...g.buildings.flatMap(b => [lowerEdge(b.icon), lowerEdge(b.plate)]))
  return { towerGap: round(towerGap), opening: round(opening), gate: round(nav[1] - wallBottom), buildings: round(nav[1] - buildings) }
}

function verifyReceipt(folder, height, fixture) {
  const report = read(folder, 'report.actual.json')
  assert.equal(report.exit, 0, folder)
  assert.equal(report.fixture.realBackendReached, false)
  assert.deepEqual(report.viewport, { width: 960, height, deviceScaleFactor: 1 })
  assert.equal(report.build.wrapperExitCode, 0)
  assert.equal(report.build.cocosRawExitCode, 36)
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
for (const [layout, heights] of Object.entries({ ...sizes, swap: [360, 600] })) {
  for (const height of heights) {
    const id = height + '-' + layout
    const swapped = layout === 'swap'
    const folder = swapped ? height + '-north-swap' : id + '-register'
    const clicked = swapped ? folder + '-clicks' : id + '-verified'
    const g = read(folder, 'geometry.json')
    const fixture = read('600-' + (swapped ? 'north' : layout) + '-register', 'report.actual.json').sourceAudit.fixtureSha256
    assert.match(fixture, /^[0-9a-f]{64}$/)
    const report = verifyReceipt(folder, height, fixture)
    const matrix = verifyReceipt(clicked, height, fixture)
    assert.deepEqual(matrix.fixture.buildings, report.fixture.buildings)
    if (swapped) {
      const original = read(height + '-north-register', 'report.actual.json').fixture.buildings
      const changed = original.map(row => {
        if (row.configId === 'embassy') return { ...row, gridX: 2, gridY: 1 }
        if (row.configId === 'iron_mine') return { ...row, gridX: 2, gridY: 4 }
        return row
      })
      assert.deepEqual(report.fixture.buildings, changed)
      assert.equal(report.fixture.variant, matrix.fixture.variant)
    }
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
    const clicks = read(clicked, 'clicks.json')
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
        assert.equal(click.expectedPopup, !swapped && layout !== 'north')
        assert.equal(Boolean(click.dismissal), click.expectedPopup)
        const [x, y, w, h] = b.plate
        const [px, py] = part === 'plate' ? [x + w / 2, y + h / 2] : [b.world[0], height - b.world[1]]
        assert.ok(Math.hypot(px - click.actual[0], py - click.actual[1]) < 0.002)
        assert.equal(click.before, null)
        assert.equal(click.after.selectedId, row.id)
        assert.equal(click.after.title, row.name + ' Lv' + row.level)
        assert.equal(click.after.zoom, g.zoom)
        assert.ok(click.ok && click.after.visible && !click.after.buildMode && !click.after.viewAdjusted)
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
assert.deepEqual([frames.length, events, dismissals, homes], [25, 708, 468, 8])
const report = { units: 'screen px', frames, events, dismissals, homes }
writeFileSync(join(dir, 'overview-audit.json'), JSON.stringify(report, null, 2) + '\n')
console.log({ frames: frames.length, events, dismissals, homes })
