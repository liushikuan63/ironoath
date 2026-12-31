// Node 20, from the checkout: node check-road-2829.mjs <c205> <candidate> | --self-test
// Offline PNGs only. All pixel rectangles are half-open. No image below the HUD top enters the road metrics.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const { PNG } = createRequire(resolve('package.json'))('playwright-core/lib/utilsBundle')
const width = 960
const phases = { minimum: 0.60, 'zoom-065': 0.65 }
const reports = {
  north: 'ec3153b51598d7a1391f06cb0d8829ad23a9bde7327df0e5850324b3f7625246',
  partial: '238fc066ae66c2432862989a232ca2b3db2a3df5e55b538cddd10a02302a84a0',
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const round = value => Number(value.toFixed(2))
const mean = values => values.reduce((a, b) => a + b, 0) / values.length
const near = (actual, expected) => assert(Number.isFinite(actual) && Math.abs(actual - expected) < 0.001,
  'Expected ' + expected + ', received ' + actual)

function only(items, predicate, name) {
  const matches = items.filter(predicate)
  assert.equal(matches.length, 1, name + ' must occur exactly once')
  return matches[0]
}

function receipt(root, layout, baseline) {
  const dir = join(root, 'corners-' + layout)
  const bytes = readFileSync(join(dir, 'landscape-corners-audit.json'))
  const hash = sha(bytes)
  if (!baseline) assert.equal(hash, reports[layout], 'Baseline receipt must match the C205 archive')
  const r = JSON.parse(bytes)
  assert.equal(r.scope, 'LOCAL_FIXTURE_LANDSCAPE_CORNERS')
  assert.equal(r.status, 'FIXTURE_PASS')
  assert.equal(r.layout, layout)
  assert.equal(r.cleanup, true)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.audit.blocked, [])
  const inputs = {
    cityPanel: r.inputs.files['client/assets/scripts/scene/CityPanelView.ts'],
    main: r.audit.files['assets/main/index.js'],
    fixture: r.inputs.fixture,
  }
  for (const value of Object.values(inputs)) assert.match(value, /^[0-9a-f]{64}$/)
  if (baseline) assert.equal(inputs.fixture, baseline.inputs.fixture, 'Fixture differs from C205')
  return { dir, hash, inputs, r }
}

function geometry(height, zoom) {
  // The 1536 x 1024 source occupies 960 x 640 scene units, centered in these two shots.
  const k = zoom * width / 1536
  const left = Math.round(width / 2 - 768 * k)
  const bottom = Math.round(height / 2 + 512 * k)
  return { height, zoom, k, left, bottom, nav: height - 60 }
}

function frame(archive, height, phase, baseline) {
  const { r, dir } = archive
  const v = only(r.viewports, v => v.viewport.width === width && v.viewport.height === height, 'viewport')
  const name = '960x' + height + '-' + phase + '.png'
  const s = only(v.shots, s => s.phase === phase || s.screenshot === name, name)
  const zoom = phases[phase]
  const g = geometry(height, zoom)
  assert.equal(s.phase, phase)
  assert.equal(s.screenshot, name)
  assert.deepEqual([s.width, s.height, s.stageX, s.stageY, s.viewAdjusted, s.selection.selectedId,
    s.selection.buildMode], [width, height, 0, 0, true, null, false])
  near(s.zoom, zoom)
  near(s.terrainWidth, 960)
  near(s.terrainHeight, 640)
  const reference = only(s.background, b => b.name === 'Background/CityStage/CityReferenceScene', 'terrain')
  assert(reference.active && reference.spriteEnabled && reference.alpha === 255)
  assert.equal(reference.frame, 'city-base-v2')
  assert.deepEqual(reference.crop, [0, 0, 1536, 1024])
  for (const box of [s.coverage.reference, reference.css]) {
    near(box.left, g.left)
    near(box.right, width - g.left)
    near(box.top, height - g.bottom)
    near(box.bottom, g.bottom)
  }
  const bar = only(s.hud, h => h.width === 900 && h.height === 52 && h.x === 480, 'navigation')
  assert.equal(bar.verified, true)
  near(bar.y - bar.height / 2, g.nav)
  if (baseline) {
    assert.deepEqual(s.configuration, baseline.s.configuration, 'Grid or building mismatch')
    assert.deepEqual(s.bases, baseline.s.bases, 'Projected building positions changed')
  }
  const raw = readFileSync(join(dir, name))
  const hash = sha(raw)
  assert.equal(hash, s.sha256, name + ' shot SHA mismatch')
  assert.equal(hash, r.screenshots[name], name + ' manifest SHA mismatch')
  const img = PNG.sync.read(raw, { checkCRC: true })
  assert.deepEqual([img.width, img.height, img.data.length], [width, height, width * height * 4])
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] !== 255) throw Error(name + ' has transparency')
  return { s, data: img.data, g, hash }
}

const offset = (x, y) => 4 * (y * width + x)
const luma = (data, i) => 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]

function controls(g) {
  // Tower positions are in the 1000 x 625 artwork space. Check the entrance between them, too.
  const box = (x, y, w, h) => {
    const scale = 0.96 * g.zoom
    return [Math.floor(480 + (x - 500) * scale), Math.floor(g.height / 2 + (y - 312.5) * scale),
      Math.ceil(480 + (x + w - 500) * scale), Math.ceil(g.height / 2 + (y + h - 312.5) * scale)]
  }
  return {
    westTower: box(245.32, 452.75, 84 * 0.27, 149 * 0.27),
    eastTower: box(374, 494.75, 112 * 0.25, 161 * 0.25),
    entrance: box(268, 451, 106, 83),
    upstream: box(146, 401, 375, 143),
  }
}

function pixelDelta(old, data, [left, top, right, bottom]) {
  let max = 0
  let changed = 0
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = offset(x, y)
      const delta = Math.max(...[i, i + 1, i + 2].map(j => Math.abs(data[j] - old[j])))
      max = Math.max(max, delta)
      if (delta > 2) changed++
    }
  }
  return { max, changed }
}

// Evaluate a 12 px core and two shoulders. A lighter frame, isolated white pixels, or a solid
// stripe does not establish a textured stone road. All quantities are in screenshot RGB units.
function crossSection(old, data, x, y) {
  let red = 0, green = 0, blue = 0, before = 0, shoulder = 0, texture = 0, lighter = 0
  for (let j = -6; j < 6; j++) {
    const i = offset(x + j, y)
    const value = luma(data, i)
    const previous = luma(old, i)
    red += data[i]
    green += data[i + 1]
    blue += data[i + 2]
    before += previous
    shoulder += luma(data, i - 4 * 38) + luma(data, i + 4 * 38)
    if (j > -6) texture += Math.abs(value - luma(data, i - 4))
    if (value - previous >= 10) lighter++
  }
  const brightness = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 12
  const gain = brightness - before / 12
  const contrast = brightness - shoulder / 24
  const rg = (red - green) / 12
  const gb = (green - blue) / 12
  const warm = rg >= 2 && rg <= 30 && gb >= 7 && gb <= 46
  const valid = brightness >= 78 && brightness <= 205 && warm && gain >= 8 && lighter >= 5
  return { x, y, brightness, gain, contrast, texture: texture / 11, valid }
}

// Fit a connected, descending southwest line, with the old road near source (130, 940).
// The center can move by a few pixels within the lane. The two halves meet at the same x.
function road(old, data, g) {
  const start = g.bottom - Math.round(73 * g.k)
  const cache = new Map()
  function sample(x, y) {
    const key = y * width + x
    if (!cache.has(key)) cache.set(key, crossSection(old, data, x, y))
    return cache.get(key)
  }
  let best = null
  for (let shift = -12; shift <= 48; shift += 6) {
    const seam = g.left + shift * g.k
    for (const slope of [0.6, 0.9, 1.2, 1.5, 1.8, 2.1]) {
      const rows = []
      let score = 0
      for (let y = start; y < g.nav; y++) {
        const d = y + 0.5 - g.bottom
        const x = Math.round(seam - d * (d < 0 ? (130 - shift) / 84 : slope))
        const row = sample(x, y)
        rows.push(row)
        score += (row.valid ? 30 : 0) + Math.min(64, row.gain) / 4 + Math.min(64, row.contrast) / 4
      }
      if (!best || score > best.score) best = { score, rows }
    }
  }
  return best.rows
}

function stats(rows) {
  let holes = 0, gap = 0
  for (const row of rows) {
    gap = row.valid ? 0 : gap + 1
    holes = Math.max(holes, gap)
  }
  const result = { pixels: rows.length * 12, validRows: rows.filter(row => row.valid).length, longestGap: holes }
  for (const k of ['brightness', 'gain', 'contrast', 'texture']) result[k] = round(mean(rows.map(r => r[k])))
  return result
}

function offRoad(old, data, rows) {
  let washed = 0, total = 0, positiveGain = 0
  for (const row of rows) {
    for (let x = 0; x < width; x++) {
      if (Math.abs(x - row.x) < 55) continue
      const i = offset(x, row.y)
      const delta = luma(data, i) - luma(old, i)
      if (delta > 30) washed++
      total++
      positiveGain += Math.max(0, delta)
    }
  }
  return { brightPercent: round(100 * washed / total), gain: round(positiveGain / total) }
}

function evaluate(old, data, g) {
  const issues = []
  const control = {}
  for (const [key, rect] of Object.entries(controls(g))) {
    control[key] = pixelDelta(old, data, rect)
    if (control[key].changed) issues.push(key)
  }
  const rows = road(old, data, g)
  const exposed = g.nav - g.bottom
  const bands = {
    approach: rows.filter(row => row.y < g.bottom - 8),
    seam: rows.filter(row => row.y >= g.bottom - 8 && row.y < g.bottom),
  }
  // Use the complete 18, 48, 32, or 2 exposed rows. The 2-row case is a seam witness only.
  const pieces = Math.ceil(exposed / 12)
  const outside = rows.slice(-exposed)
  for (let n = 0; n < pieces; n++) {
    bands['extension' + (n + 1)] = outside.slice(Math.floor(n * exposed / pieces), Math.floor((n + 1) * exposed / pieces))
  }
  const metrics = {}
  for (const [name, group] of Object.entries(bands)) {
    const st = stats(group)
    metrics[name] = st
    const short = group.length === 2
    if (st.validRows < group.length * (short ? 0.5 : 0.6) || st.gain < 14 || st.contrast < 12 ||
        st.brightness < 87 || st.texture < (short ? 3 : 5) || st.texture > 56) issues.push(name)
  }
  if (stats(rows).longestGap > 4) issues.push('break')
  // Score the exposed region separately: a two-row flood must not dilute into the approach.
  const off = [offRoad(old, data, rows.slice(0, -exposed)), offRoad(old, data, outside)]
  if (off.some(s => s.brightPercent > 30 || s.gain > 20)) issues.push('washout')
  const xy = row => [row.x, row.y]
  return { issues, bottom: g.bottom, navTop: g.nav, exposed, seamOnly: exposed === 2,
    center: [xy(rows[0]), xy(outside[0]), xy(rows.at(-1))], control, metrics,
    offRoad: { approach: off[0], outside: off[1] } }
}

function audit(baselineRoot, candidateRoot) {
  const archives = {}, shots = []
  let binding
  for (const layout of Object.keys(reports)) {
    const old = receipt(baselineRoot, layout)
    const candidate = receipt(candidateRoot, layout, old)
    const { cityPanel, main } = candidate.inputs
    if (binding) assert.deepEqual([cityPanel, main], binding, 'Candidate layouts use different inputs')
    binding = [cityPanel, main]
    archives[layout] = { c205: old.hash, candidate: candidate.hash, ...candidate.inputs }
    for (const height of [540, 600]) {
      for (const phase of Object.keys(phases)) {
        const first = frame(old, height, phase)
        const next = frame(candidate, height, phase, first)
        shots.push({ layout, name: next.s.screenshot, baselinePng: first.hash, candidatePng: next.hash,
          ...evaluate(first.data, next.data, first.g) })
      }
    }
  }
  const passed = shots.filter(s => s.issues.length === 0).length
  return { scope: 'C205_OFFLINE_SOUTHWEST_ROAD', passed, total: shots.length, archives, shots }
}

// Deterministic synthetic fixtures stay in memory. The forced center and texture are independent of the search grid.
function selfTest() {
  const counts = {}
  for (const height of [540, 600]) {
    for (const zoom of Object.values(phases)) {
      const g = geometry(height, zoom)
      const old = Buffer.alloc(width * height * 4, 255)
      const paint = (data, left, top, right, bottom, color) => {
        for (let y = top; y < bottom; y++) {
          for (let x = left; x < right; x++) data.set(color(x, y), offset(x, y))
        }
      }
      paint(old, 0, 0, width, height, (x, y) => {
        const noise = (x * 5 + y * 11) % 19
        return [54 + noise, 53 + noise, 33 + noise]
      })
      const roadColor = (x, y) => {
        const grain = (x * 13 + y * 7) % 43
        return [127 + grain, 113 + grain, 87 + grain]
      }
      const draw = (data, color, shift = 0, radius = 16) => {
        for (let y = g.bottom - 32; y < g.nav; y++) {
          const x = Math.round(g.left + g.k * 16 - 1.32 * (y - g.bottom)) + shift
          paint(data, x - radius, y, x + radius, y + 1, color)
        }
      }
      const good = Buffer.from(old)
      draw(good, roadColor)
      const check = (name, data, expected) => {
        const result = evaluate(old, data, g)
        assert.equal(result.exposed, ({ '540-0.6': 18, '540-0.65': 2, '600-0.6': 48, '600-0.65': 32 })[height + '-' + zoom])
        if (expected) assert(result.issues.includes(expected), name + ': ' + JSON.stringify(result))
        else assert.deepEqual(result.issues, [], name)
        counts[name] = (counts[name] ?? 0) + 1
      }
      check('stone', good)
      check('old', old, 'extension1')
      const changed = (name, base, modify, expected) => {
        const data = Buffer.from(base)
        modify(data)
        check(name, data, expected)
      }
      const white = () => [245, 245, 245]
      changed('flat', old, data => draw(data, () => [149, 138, 107]), 'extension1')
      changed('cold', old, data => draw(data, (x, y) => roadColor(x, y).reverse()), 'extension1')
      changed('wrongSide', old, data => draw(data, roadColor, 90), 'extension1')
      changed('thin', old, data => draw(data, roadColor, 0, 1), 'extension1')
      changed('flood', good, data => paint(data, 300, g.bottom - 22, width, g.nav, white), 'washout')
      changed('exposedFlood', good, data => paint(data, 300, g.bottom, width, g.nav, white), 'washout')
      changed('roadTooWide', old, data => draw(data, roadColor, 0, 90), 'extension1')
      const restoreRows = (top, bottom) => data => old.copy(data, offset(0, top), offset(0, top), offset(0, bottom))
      changed('noJoin', good, restoreRows(g.bottom - 6, g.bottom + 1), 'break')
      changed('stopsAtTerrain', good, restoreRows(g.bottom, g.nav), 'extension1')
      changed('navigationOnly', old, data => paint(data, 0, g.nav, width, height, roadColor), 'extension1')
      changed('ignoreNavigation', good, data => paint(data, 0, g.nav, width, height, white))
      for (const [name, [x, y]] of Object.entries(controls(g))) {
        changed(name, good, data => paint(data, x, y, x + 3, y + 3, white), name)
      }
    }
  }
  return { scope: 'SYNTHETIC_ONLY', checks: Object.values(counts).reduce((a, b) => a + b), counts }
}

try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--self-test') {
    console.log(JSON.stringify(selfTest()))
  } else if (args.length === 2) {
    const result = audit(...args)
    console.log(JSON.stringify(result, null, 2))
    if (result.passed !== result.total) process.exitCode = 1
  } else {
    console.error('Usage: node check-road-2829.mjs <c205> <candidate> | --self-test')
    process.exitCode = 2
  }
} catch (error) {
  console.error(String(error.stack ?? error).slice(0, 1800))
  process.exitCode = ['ENOENT', 'ENOTDIR', 'MODULE_NOT_FOUND'].includes(error.code) ? 2 : 1
}
