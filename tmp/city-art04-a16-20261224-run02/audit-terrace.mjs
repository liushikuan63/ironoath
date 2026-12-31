// From the checkout: node audit-terrace.mjs <C209> <candidate> [height-layout ...]
// Image pairs must share the fixture, individual building projections and camera.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const { PNG } = createRequire(resolve('package.json'))('playwright-core/lib/utilsBundle')
const [baseline, candidate, ...options] = process.argv.slice(2)
const dragged = options[0] === '--dragged'
const upgrade = options[0] === '--upgrade'
const selected = upgrade ? [360, 540, 600].map(h => h + '-south-wing') : dragged ? ['360-starter-art'] : options
const lane = [[1281, 469 + 151 * 32 / 193], [1288, 483], [1296, 477], [1300, 470]]
const all = [360, 540, 600].flatMap(h => ['starter-art', 'north-art', 'south-wing', 'mixed-wing'].map(name => h + '-' + name))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const round = n => Math.round(1000 * n) / 1000

function read(root, folder) {
  assert.ok(all.includes(folder))
  const readFile = name => readFileSync(join(root, folder, name))
  const report = JSON.parse(readFile('report.actual.json'))
  const geo = JSON.parse(readFile('geometry.json'))
  const bytes = readFile('city.png')
  const png = PNG.sync.read(bytes)
  assert.equal(report.exit, 0)
  assert.equal(report.screenshot.sha256, sha(bytes))
  assert.deepEqual([png.width, png.height], [960, Number(folder.split('-')[0])])
  assert.deepEqual(geo.viewport, [png.width, png.height])
  assert.equal(geo.viewAdjusted, dragged)
  if (dragged) {
    const initial = JSON.parse(readFile('initial.json'))
    assert.equal(report.initial.sha256, sha(readFile('initial.png')))
    assert.equal(report.cleanup, true)
    assert.equal(initial.viewAdjusted, false)
    assert.deepEqual(geo.guide.bubble, initial.guide.bubble)
    assert.deepEqual(geo.guide.bubble, { left: 624, right: 948, top: 12, bottom: 162 })
    assert.ok(geo.guide.active && geo.guide.stepIndex === 1 && initial.guide.stepIndex === 1)
    assert.ok(Math.abs(geo.workOrigin[1] - initial.workOrigin[1] - 24) < 0.01)
  }
  assert.equal(geo.dpr, 1)
  assert.equal(geo.zoom, png.height === 360 ? 0.6 : 0.95)
  assert.ok(geo.buildings.length > 0 && geo.sceneScale > 0)
  assert.equal(geo.workOrigin.length, 2)
  return { geo, png, hash: sha(bytes), fixture: report.sourceAudit.fixtureSha256 }
}

function geometry(g) {
  return [g.workOrigin, g.zoom, g.sceneScale, g.footprintRects, g.walls,
    g.buildings.map(b => [b.id, b.type, b.grid, b.level, b.iconCorners, b.plateCenter, b.plateHit, b.towers])]
}

function distance(x, y, route) {
  return Math.min(...route.slice(1).map(([x1, y1], i) => {
    const [x0, y0] = route[i]
    const dx = x1 - x0, dy = y1 - y0
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)))
    return Math.hypot(x - x0 - t * dx, y - y0 - t * dy)
  }))
}

function checkUpgrade(folder, geo, png, changed) {
  const read = name => readFileSync(join(candidate, 'upgrade', String(png.height), name))
  const report = JSON.parse(read('city-art-07-report.actual.json'))
  const idle = geo.buildings.find(b => b.type === 'barracks' && b.grid.join(',') === '5,3')
  assert.deepEqual(report.bundle, JSON.parse(readFileSync(join(candidate, 'bundle.json'))))
  assert.equal(report.exit, 0)
  assert.ok(Object.values(report.process.cleanup).every(Boolean))
  assert.equal(report.result, 'SOUTH_BARRACKS_UPGRADING')
  assert.equal(report.upgrading.targetId, idle.id)
  const { state } = report.upgrading
  assert.ok(state.targetNameplateVisible && state.upgrading && state.progress === '40%')
  const bytes = read('upgrading.png')
  assert.equal(sha(bytes), report.upgrading.sha256)
  const image = PNG.sync.read(bytes)
  assert.deepEqual([image.width, image.height], [960, png.height])
  const bounds = state.targetBounds
  const center = 480 + (bounds.left + bounds.right) / 2
  const y = png.height / 2 - bounds.bottom
  const unit = (bounds.top - bounds.bottom) / 22
  assert.ok(Math.abs(center - idle.plateHit[0] - idle.plateHit[2] / 2) < 0.01)
  assert.ok(Math.abs(y - idle.plateHit[1] - idle.plateHit[3]) < 0.01)
  const left = center - 30 * unit, right = center + 30 * unit
  const bottom = y + 4 * unit
  let gold = 0, dark = 0, gap = Infinity, covered = 0
  const row = Math.floor((y + bottom) / 2)
  for (let x = Math.ceil(left); x < Math.floor(right); x++) {
    const index = (row * png.width + x) * 4
    const [r, g, b] = image.data.subarray(index, index + 3)
    if (r > 130 && g > 90 && b < 50) gold++
    if (r < 70 && g < 65 && b < 60) dark++
  }
  assert.ok(Math.abs(gold - 24 * unit) <= 2 && Math.abs(dark - 36 * unit) <= 2)
  for (const pixel of changed) {
    const x0 = pixel % png.width, y0 = Math.floor(pixel / png.width)
    gap = Math.min(gap, Math.hypot(Math.max(0, left - x0 - 1, x0 - right), Math.max(0, y - y0 - 1, y0 - bottom)))
    const i = 4 * pixel
    if ([0, 1, 2].some(c => Math.abs(image.data[i + c] - png.data[i + c]) > 2)) covered++
  }
  assert.ok(changed.size && gap > 0 && covered === 0, folder + ' upgrade bar crosses paving')
  return { row, gold, dark, gap: round(gap), covered, hash: sha(bytes) }
}

function measure(folder) {
  const before = read(baseline, folder), after = read(candidate, folder)
  const { geo, png } = after
  assert.equal(after.fixture, before.fixture)
  assert.deepEqual(geometry(geo), geometry(before.geo), folder)
  const scale = geo.sceneScale * geo.zoom / 1.536
  const route = lane.map(([x, y]) => [geo.workOrigin[0] + (x - 768) * scale, geo.workOrigin[1] + (y - 512) * scale])
  const labels = geo.buildings.map(b => b.plateHit).filter(r => r?.length === 4)
  assert.ok(labels.length > 0)
  const changed = new Set()
  let outside = 0, worstOutside = 0, labelGap = Infinity
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const offset = (y * png.width + x) * 4
      let delta = 0
      for (let i = offset; i < offset + 4; i++) delta = Math.max(delta, Math.abs(png.data[i] - before.png.data[i]))
      if (!delta) continue
      if (distance(x + 0.5, y + 0.5, route) > 7 * scale + Math.SQRT1_2) {
        worstOutside = Math.max(worstOutside, delta)
        if (delta > 2) outside++
        continue
      }
      if (delta <= 2) continue
      changed.add(y * png.width + x)
      for (const [left, top, w, h] of labels) {
        labelGap = Math.min(labelGap, Math.hypot(Math.max(left - x - 1, x - left - w, 0), Math.max(top - y - 1, y - top - h, 0)))
      }
    }
  }
  // Follow a single connected component through the actual paved pixels to all four reference points.
  let connected = false, largest = 0
  const pending = new Set(changed)
  while (pending.size) {
    const pixels = [pending.values().next().value]
    pending.delete(pixels[0])
    for (const pixel of pixels) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const next = pixel + dx + dy * png.width
      if (pending.delete(next)) pixels.push(next)
    }
    largest = Math.max(largest, pixels.length)
    if (route.every(([x, y]) => pixels.some(p => Math.hypot(p % png.width + 0.5 - x, Math.floor(p / png.width) + 0.5 - y) <= 1.5))) connected = true
  }
  // Sample the perpendicular span at the middle of each straight section. Include both halves of the stonework.
  const widths = route.slice(1).map(([x1, y1], i) => {
    const [x0, y0] = route[i]
    const dx = x1 - x0, dy = y1 - y0, length = Math.hypot(dx, dy)
    const offsets = []
    for (const p of changed) {
      const x = p % png.width + 0.5 - (x0 + x1) / 2
      const y = Math.floor(p / png.width) + 0.5 - (y0 + y1) / 2
      if (Math.abs((x * dx + y * dy) / length) <= 1) offsets.push((x * dy - y * dx) / length)
    }
    return offsets.length ? round(Math.max(...offsets) - Math.min(...offsets) + 1) : 0
  })
  const passed = connected && outside === 0 && labelGap > 0 && widths.every(w => Math.abs(w - 12 * scale) <= 2)
  return { folder, passed, before: before.hash, after: after.hash, expected: round(12 * scale), widths, changed: changed.size,
    largest, connected, outside, worstOutside, labelGap: round(labelGap), labels: labels.length, route,
    upgrade: upgrade ? checkUpgrade(folder, geo, png, changed) : undefined }
}
const results = (selected.length ? selected : all).map(measure)
const passed = results.filter(r => r.passed).length
console.log(JSON.stringify({ passed, total: results.length, results }, null, 2))
if (passed !== results.length) process.exitCode = 1
