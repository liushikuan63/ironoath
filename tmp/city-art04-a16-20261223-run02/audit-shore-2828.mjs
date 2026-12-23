/** Offline first-frame comparison for #2828. Run from the checkout with Node 20.
 * node audit-shore-2828.mjs <run01 absolute directory> <candidate absolute directory>
 * Repeat run01 as both arguments for the original and shoreline in-memory controls.
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const legacySha = '7fc2cdaf0dcc20d95e0b0c1f03c41f09c5d09cae02dbe6f4d75ee08475670a3f'
const baselinePanel = '4f81810d13844052e7bc497bae91994c7ac922a8611477fd2684179727d670fe'
const candidatePanel = '6285559695b98cc00afd0280b50409bebb4438d49faf7ffaaf12f4d9c6f18a53'
const anchorSha = 'e2bfc83d2523f3f307034f49795c2e8bb882f289fbe7c9d29a81c01fe9199f78'
const sha = value => createHash('sha256').update(value).digest('hex')
const require = createRequire(resolve('package.json'))
const assert = (condition, reason) => { if (!condition) throw Error(reason) }
const report = { status: 'FAIL', scope: 'offline-local-fixture-web-mobile', legacySha, baselinePanel, candidatePanel,
  anchorSha, cases: [], seams: {}, shore: {}, errors: [] }

// Expose only the declarations in the byte-verified sibling. Its original CLI never runs.
async function legacyLibrary() {
  const file = new URL('./audit-wings-2828.mjs', import.meta.url)
  const text = readFileSync(file, 'utf8')
  assert(sha(text) === legacySha, 'audit-wings-2828.mjs SHA mismatch')
  const end = text.indexOf("const result = { status: 'FAIL', scope:")
  assert(end > 0, 'missing legacy CLI boundary')
  const exports = 'export { heights, variants, tolerance, width, readCase, compareEvidence, comparePixels, matchedWings, seamSamples, runControls, delta, exposedColor, sample, record }'
  return import('data:text/javascript;base64,' + Buffer.from(text.slice(0, end) + exports).toString('base64'))
}

// Derive the draw calls by replaying only the pinned production buildLandscapeEnds method.
// run01 used the same projection, with a 148 high crop at y=876 and white tint.
function sourceModel() {
  const panel = readFileSync('client/assets/scripts/scene/CityPanelView.ts', 'utf8')
  const anchors = readFileSync('client/assets/scripts/game/city/CitySceneAnchors.ts', 'utf8')
  assert(sha(panel) === candidatePanel, 'CityPanelView source differs from the [465,872,1071,152] tint198 candidate')
  assert(sha(anchors) === anchorSha, 'CitySceneAnchors source changed')
  assert(panel.includes('[380, 2, 324, 240, 0, 376]'), 'missing upper-east forest crop')
  const road = anchors.match(/roadSegments\((33), (\[\[880, 342\][\s\S]*?\[95, 948\]\])\)/)
  assert(road, 'southwest road cap missing')
  const points = JSON.parse(road[2])
  const [endX, endY] = points.at(-1)
  const radius = Number(road[1])
  const cityTop = Math.max(...points.map(([, y]) => y)) + radius
  assert(cityTop === 981 && endY + radius === cityTop, 'road southern edge drift')
  const ts = require(require.resolve('typescript', { paths: [resolve('client')] }))
  const method = panel.match(/  private buildLandscapeEnds\(stage: Node\): void \{[\s\S]*?\n  \}/)?.[0]
  assert(method, 'buildLandscapeEnds missing')
  const constants = ['ACTION_HEIGHT', 'NAV_BAR_HEIGHT', 'CITY_ZOOM_MIN'].map(name => {
    const line = panel.split('\n').find(s => s.startsWith('const ' + name + ' = '))
    assert(line, 'missing ' + name)
    return line
  })
  class Node {
    constructor(name) { this.name = name; this.children = [] }
    addChild(child) { this.children.push(child) }
    setPosition(point) { this.y = point.y }
    addComponent() { return { setContentSize: size => { this.size = size } } }
    getComponent() { return this }
  }
  class Vec3 { constructor(x, y) { this.x = x; this.y = y } }
  class Size { constructor(w, h) { this.w = w; this.h = h } }
  class Color { constructor(r, g, b, a) { this.r = r; this.g = g; this.b = b; this.a = a } }
  function draw(node, key, w, h, crop) { Object.assign(node, { key, crop }) }
  function compile(body) {
    const js = ts.transpileModule(constants.join('\n') + '\nclass Probe {\n' + body + '\n}',
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    const make = new Function('Node', 'Vec3', 'Size', 'Color', 'UITransform', 'Sprite', 'artFrame', 'applySimpleSprite',
      js + '\nreturn Probe.prototype.buildLandscapeEnds')
    return make(Node, Vec3, Size, Color, null, null, () => true, draw)
  }
  const before = method.replace('x: 465, y: 872, width: 1071, height: 152', 'x: 472, y: 876, width: 1024, height: 148')
    .replace('sky ? 255 : 198', '255')
  return { builds: [compile(before), compile(method)], points, endX, endY, radius, roadBottom: cityTop }
}

// Squared distance to an axis-aligned source rectangle is piecewise quadratic along each road segment.
// Its minimum occurs at an endpoint, a slab crossing or a perpendicular projection of a corner.
function donorGap(model, box) {
  let min = Infinity
  for (let i = 1; i < model.points.length; i++) {
    const [x, y] = model.points[i - 1], [u, v] = model.points[i]
    const dx = u - x, dy = v - y
    const values = [0, 1]
    for (const cx of [box.x, box.right]) for (const cy of [box.y, box.bottom]) {
      if (dx) values.push((cx - x) / dx)
      if (dy) values.push((cy - y) / dy)
      values.push(((cx - x) * dx + (cy - y) * dy) / (dx * dx + dy * dy))
    }
    for (const t of values) {
      if (t < 0 || t > 1) continue
      const px = x + dx * t, py = y + dy * t
      const distance = Math.hypot(Math.max(0, box.x - px, px - box.right), Math.max(0, box.y - py, py - box.bottom))
      min = Math.min(min, distance)
    }
  }
  return min - model.radius
}

function project(model, frame) {
  const { height, g, projection: { left, right, top, scale } } = frame
  const bottom = top + 1024 * scale, zoom = g.zoom
  const roadEnd = top + model.roadBottom * scale
  const roadX = Math.floor(left + model.endX * scale)
  const dx = (roadX + .5 - left) / scale - model.endX
  const roadY = Math.floor(top + (model.endY + Math.sqrt(model.radius ** 2 - dx ** 2)) * scale - .5)
  assert(roadY >= 0 && roadY < height, 'missing road mouth sample')
  const draw = model.builds.map((method, index) => {
    const stage = { children: [], addChild(child) { this.children.push(child) } }
    method.call({ contentWidth: 960, contentHeight: height, terrainWidth: (right - left) / zoom,
      terrainHeight: 1024 * scale / zoom, safeInsets: { bottom: 0 } }, stage)
    const south = stage.children.find(n => n.name === 'CityLandscapeSouth')
    assert(south?.children.length === 12, 'missing south transition strips')
    const { x, y, width, height: h } = south.crop
    const expected = index ? [465, 872, 1071, 152] : [472, 876, 1024, 148]
    assert([x, y, width, h].every((n, i) => n === expected[i]), 'wrong shore source')
    const donor = { x, y: y - 12, right: x + width, bottom: y + h }
    const donorClearance = donorGap(model, donor)
    assert(donorClearance > 0 && donor.right <= 1536 && donor.bottom === 1024, 'shore crop touches road or exceeds source')
    const shade = index ? 198 : 255
    const rows = new Uint8Array(height)
    let highest = Infinity
    const center = top + scale * 512
    for (const [n, part] of [south, ...south.children].entries()) {
      const { r, g, b, a } = part.color
      const alpha = n === 0 ? 255 : Math.round(255 * Math.cos((n - 1) * Math.PI / 24) ** 2)
      assert(r === shade && g === shade && b === shade && a === alpha, 'shore tint or alpha changed')
      assert(part.key === 'city.scene.reference' && part.size.w * zoom >= 960 && part.crop.x === x &&
        part.crop.width === width && part.crop.y === y - n && part.crop.height === (n ? 1 : h), 'wrong shore strip')
      const cy = center - (south.y + (n ? part.y : 0)) * zoom
      const from = cy - part.size.h * zoom / 2, to = cy + part.size.h * zoom / 2
      highest = Math.min(highest, from)
      // Rasterize by pixel centers. Strip 0 covers the one-stage-unit overlap of the solid patch.
      for (let row = 0; row < height; row++) if (row + .5 >= from && row + .5 < to) rows[row] = a
    }
    assert(highest > roadEnd && !rows[roadY], 'shore over southwest road')
    const first = rows.findIndex(Boolean)
    if (first !== -1) assert(rows.slice(first).every(Boolean), 'hole in south rows')
    return { crop: expected, shade, donorClearance, highest, first, gapPx: highest - roadEnd,
      gapSourcePx: (highest - roadEnd) / scale, rows }
  })
  const coverage = Array.from(draw[0].rows, (alpha, y) => Math.max(alpha, draw[1].rows[y]))
  const first = coverage.findIndex(Boolean)
  const expectedFirst = { 360: 347, 540: -1, 600: 583 }[height]
  assert(first === expectedFirst, 'unexpected projected rows')
  return { coverage, first, roadX, roadY, roadEnd, bottom, projections: draw.map(({ rows, ...metrics }) => metrics) }
}

function inspect(core, a, b, identity, plan) {
  const { left, right } = a.projection
  const clean = { ...b, pixels: Buffer.from(b.pixels) }
  const shore = core.sample(), faults = {}
  const fail = (key, x, y, d) => {
    faults[key] ??= { count: 0, first: [x, y, d] }
    faults[key].count++
  }
  for (let y = 0; y < a.height; y++) {
    const alpha = plan.coverage[y]
    if (!alpha) continue
    for (let x = left; x < right; x++) {
      const i = 4 * (y * core.width + x)
      const d = core.delta(a.pixels, b.pixels, i)
      core.record(shore, d)
      // At fixed underlay and fixed HUD the largest possible channel delta is max(oldAlpha,newAlpha).
      if (d > alpha + core.tolerance) fail('shoreAlphaBound', x, y, d)
      if (core.exposedColor(a.pixels, i) || core.exposedColor(b.pixels, i)) fail('shoreBackground', x, y, d)
      if (identity && d > core.tolerance) fail('shoreIdentity', x, y, d)
      // The legacy whole-frame alpha check still sees the original candidate alpha channel.
      a.pixels.copy(clean.pixels, i, i, i + 3)
    }
  }
  if (!identity && shore.count && !shore.aboveTwo) faults.shoreUnchanged = { count: 1 }
  const roadDelta = core.delta(a.pixels, b.pixels, 4 * (plan.roadY * core.width + plan.roadX))
  if (roadDelta > core.tolerance) fail('roadMouth', plan.roadX, plan.roadY, roadDelta)
  const old = core.comparePixels(a, clean, identity)
  old.central.count -= shore.count
  return { ...old, shore, roadDelta, faults: { ...old.faults, ...faults } }
}

function compareShoreLayouts(core, reference, other, plan, starter) {
  const { left, right } = reference[0].projection
  const result = { measured: 0, mismatches: 0, maxError: 0 }
  for (let y = 0; y < plan.coverage.length; y++) {
    if (!plan.coverage[y]) continue
    for (let x = left; x < right; x++) {
      const i = 4 * (y * core.width + x)
      let error = 0
      for (let c = i; c < i + 3; c++) {
        const full = reference[1].pixels[c] - reference[0].pixels[c]
        const actual = other[1].pixels[c] - other[0].pixels[c]
        // GuideView.COLOR_MASK = UiTokens.MASK_SCRIM with alpha 190 over the navigation area.
        error = Math.max(error, Math.abs(actual - full * (starter ? 65 / 255 : 1)))
      }
      result.measured++
      result.maxError = Math.max(result.maxError, error)
      if (error > core.tolerance) {
        result.mismatches++
        result.first ??= [x, y, error]
      }
    }
  }
  return result
}

function controls(core, frame, plan) {
  const b = { ...frame, pixels: Buffer.from(frame.pixels) }
  const mutate = (x, y, d) => {
    const i = (y * core.width + x) * 4
    const r = frame.pixels[i]
    b.pixels[i] = r > 127 ? r - d : r + d
  }
  const check = () => inspect(core, frame, b, false, plan).faults
  const result = { height: frame.height, passed: [] }
  const expect = (name, pass) => { assert(pass, 'shore control failed ' + name); result.passed.push(name) }
  mutate(1, 156, 8)
  mutate(958, 156, 8)
  if (plan.first >= 0) {
    expect('stale shore rejected', check().shoreUnchanged)
    mutate(480, frame.height - 1, 3)
    result.legacyRed = core.comparePixels(frame, b, false).faults.central
    expect('legacy rejects changed shore', result.legacyRed?.count === 1)
    expect('projected shore accepted', !Object.keys(check()).length)
    mutate(480, plan.first, plan.coverage[plan.first] + 3)
    expect('outermost alpha +3 rejected', check().shoreAlphaBound)
    mutate(480, plan.first, 0)
    const i = 4 * ((frame.height - 1) * core.width + 482)
    b.pixels.set([22, 18, 16, 0], i)
    const failures = check()
    expect('shore background and alpha rejected', failures.shoreBackground && failures.nonOpaque)
    frame.pixels.copy(b.pixels, i, i, i + 4)
  } else expect('offscreen shore fully protected', !Object.keys(check()).length)
  const prior = (plan.first < 0 ? frame.height : plan.first) - 1
  mutate(480, prior, 2)
  expect('prior row +2 accepted', !Object.keys(check()).length)
  mutate(480, prior, 3)
  expect('prior row +3 rejected', check().central?.count === 1)
  mutate(plan.roadX, plan.roadY, 3)
  const red = check()
  expect('road mouth +3 rejected', red.roadMouth?.count === 1 && red.central?.count === 2)
  return result
}

try {
  const args = process.argv.slice(2)
  assert(args.length === 2 && args.every(isAbsolute), 'node audit-shore-2828.mjs <run01-absolute> <candidate-absolute>')
  const [old, candidate] = args.map(p => realpathSync(p))
  const identity = old === candidate
  const core = await legacyLibrary()
  const model = sourceModel()
  const png = require(join(dirname(require.resolve('playwright-core')), 'lib/utilsBundle.js')).PNG.sync
  Object.assign(report, { old, candidate, mode: identity ? 'BASELINE' : 'A/B', tolerance: core.tolerance, shoreControls: [] })
  for (const height of core.heights) {
    const frames = {}
    for (const suffix of Object.keys(core.variants)) {
      const name = height + '-' + suffix
      try {
        const pair = [old, candidate].map(root => core.readCase(root, height, suffix, png))
        const [a, b] = pair
        core.compareEvidence(a, b)
        pair.forEach(({ report: r }, i) => {
          const expected = i === 0 || identity ? baselinePanel : candidatePanel
          assert(r.sourceAudit.primaryCityPanelViewSha256 === expected, 'unexpected panel hash ' + r.sourceAudit.primaryCityPanelViewSha256)
          assert(r.sourceAudit.anchorsSha256 === anchorSha, 'road anchor hash mismatch')
        })
        const plan = project(model, a)
        const pixels = inspect(core, a, b, identity, plan)
        const row = { name, buildings: a.g.buildings.length, walls: a.g.walls.length, terrain: a.projection,
          screenshotHashes: pair.map(row => row.report.screenshot.sha256), ...pixels }
        report.cases.push(row)
        frames[suffix] = pair
        if (Object.keys(pixels.faults).length) report.errors.push({ name, error: 'pixel check', faults: pixels.faults })
        if (suffix === 'north-art') {
          const { coverage, ...geometry } = plan
          report.shore[height] = { ...geometry, visibleAlphaBounds: coverage.filter(Boolean) }
          report.seams[height] = core.seamSamples(pair)
          report.shoreControls.push(controls(core, a, plan))
        } else if (frames['north-art']) {
          const starter = suffix === 'starter-art'
          row.crossLayout = core.matchedWings(frames['north-art'], pair, starter)
          row.crossShore = compareShoreLayouts(core, frames['north-art'], pair, plan, starter)
          if (row.crossLayout.mismatches || row.crossShore.mismatches) report.errors.push({ name, error: 'north/variant comparison',
            wings: row.crossLayout, shore: row.crossShore })
        }
      } catch (error) { report.errors.push({ name, error: error.message }) }
    }
    if (height === 360 && frames['north-art'] && frames['starter-art']) {
      report.controls = core.runControls(frames['north-art'][0], frames['starter-art'][0], old)
    }
  }
  assert(report.cases.length === 12, 'incomplete frame pairs: ' + report.cases.length + '/12')
  assert(report.shoreControls.length === 3 && report.controls?.length === 15, 'missing controls')
  if (!report.errors.length) report.status = identity ? 'BASELINE_OK' : 'PASS'
} catch (error) { report.errors.push({ error: error.message }) }
console.log(JSON.stringify(report, null, 2))
if (report.errors.length) process.exitCode = 1
