#!/usr/bin/env node
// Node 20 + the checkout's client/node_modules/typescript. No Cocos or browser.
// Usage: node audit-stalls-2814.mjs <checkout-root> [--self-test]
// Reads only source and its pinned city-base-v2.png. All output goes to stdout.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'

const EPS = 1e-7
const mapHash = '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf'
const limits = { minWidthPx: 15, minHeightPx: 7, shoulderMapPx: 1, legacyShoulderMapPx: 0.25 }
const digest = data => createHash('sha256').update(data).digest('hex')

// Pin the survey to the inspected 1536x1024 base image, not a similarly named map.
// Full width is 64 for the main road, 14 for side streets. The runtime radii
// (33 and 8) already include one map pixel of shoulder on either side.
const survey = [
  [33, [[880, 342], [916, 391], [969, 438], [978, 462], [949, 495], [870, 537], [813, 575], [796, 607], [799, 644], [778, 667], [696, 702], [542, 770], [439, 817], [304, 852], [171, 900], [95, 948]]],
  [8, [[225, 331], [348, 337], [429, 354], [484, 382], [531, 429], [587, 451], [773, 494], [900, 510]]],
  [8, [[103, 535], [254, 511], [354, 473], [530, 430]]],
  [8, [[254, 511], [311, 545], [401, 585], [525, 623], [639, 632], [747, 667]]],
  [8, [[801, 625], [880, 640], [1038, 679], [1131, 685], [1233, 715], [1390, 759]]],
  [8, [[947, 413], [1031, 389], [1143, 370], [1199, 325]]],
  [8, [[984, 454], [1130, 469], [1323, 501], [1392, 515]]],
  [8, [[430, 354], [482, 334], [547, 301]]],
].flatMap(([radius, points], group) => points.slice(1).map((b, i) => ({
  a: points[i], b, radius, group: group === 0 ? 'main' : group === 4 ? 'east' : 'other',
})))
assert.equal(survey.length, 43)

class Color {
  constructor(r, g, b, a = 255) {
    this.rgba = [r, g, b, a]
    assert.ok(this.rgba.every(v => Number.isFinite(v) && v >= 0 && v <= 255))
  }
}

class Graphics {
  fills = []
  stalls = []
  current = null
  points = []
  closed = false

  moveTo(x, y) {
    assert.equal(this.points.length, 0)
    this.points.push([x, -y])
  }
  lineTo(x, y) {
    assert.ok(this.points.length && !this.closed)
    this.points.push([x, -y])
  }
  close() {
    this.closed = true
  }
  fill() {
    const points = this.points
    assert.ok(this.closed && points.length >= 3 && points.flat().every(Number.isFinite), 'Invalid path')
    const rgba = this.fillColor.rgba
    const index = this.fills.length
    this.fills.push({ points, rgba })
    if (this.current) {
      assert.ok(rgba[3] > 0 && Math.abs(area(points)) > EPS, 'Invisible or degenerate stall polygon')
      this.current.push({ index, paint: this.paint, points, rgba })
    }
    this.points = []
    this.closed = false
  }
  tag(paint, slab) {
    this.paint = paint
    return slab
  }
  stall(paint) {
    return (...args) => {
      assert.equal(this.current, null)
      this.current = []
      paint(...args)
      this.stalls.push(this.current)
      this.current = null
    }
  }
}

function extract(ts, name, text, names) {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  assert.equal(source.parseDiagnostics.length, 0, name + ' parse failure')
  const selected = new Map()
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) selected.set(node.name.text, node)
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) selected.set(d.name.getText(source), node)
    }
  }
  const segments = names.map(key => {
    const node = selected.get(key)
    assert.ok(node, name + ' is missing ' + key)
    return node.getText(source).replace(/^export\s+/, '')
  })
  return segments.join('\n')
}

// Tag the original slab calls by their colour expression and bracket each real
// awning invocation. No coordinates, transforms, colour values or loops change.
function tagged(ts, paving) {
  const ast = ts.createSourceFile('paving.ts', paving, ts.ScriptTarget.Latest, true)
  const edits = []
  function walk(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const id = node.expression
      if (id.text === 'slab') {
        const paint = JSON.stringify(node.arguments[0].getText(ast))
        edits.push([id.getStart(ast), id.end, 'graphics.tag(' + paint + ', slab)'])
      }
      if (/^(awning|stall|marketStall)$/.test(id.text)) {
        edits.push([id.getStart(ast), id.end, 'graphics.stall(' + id.text + ')'])
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(ast)
  for (const [start, end, replacement] of edits.reverse()) {
    paving = paving.slice(0, start) + replacement + paving.slice(end)
  }
  return paving
}

function execute(ts, source) {
  const result = ts.transpileModule(source + '\npaintCityPaving(graphics);' +
    '\nJSON.stringify({ plaza: CITY_PLAZA, roads: REFERENCE_ROADS, zooms: [360,540,600].map(h => defaultCityZoom(h, true)) })',
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }, reportDiagnostics: true })
  assert.equal(result.diagnostics.length, 0, 'TypeScript transpile failure')
  const graphics = new Graphics()
  const data = runInNewContext(result.outputText, { graphics, Color }, { timeout: 2000 })
  assert.equal(graphics.points.length, 0)
  return { graphics, ...JSON.parse(data) }
}

function load(checkout) {
  const ts = createRequire(join(checkout, 'client/package.json'))('typescript')
  const root = join(checkout, 'client/assets')
  const map = readFileSync(join(root, 'resources/ui/generated/city/city-base-v2.png'))
  assert.equal(digest(map), mapHash, 'Base changed, survey must be checked again')
  assert.deepEqual([map.readUInt32BE(16), map.readUInt32BE(20)], [1536, 1024])
  const view = readFileSync(join(root, 'scripts/scene/CityPanelView.ts'), 'utf8')
  const anchors = readFileSync(join(root, 'scripts/game/city/CitySceneAnchors.ts'), 'utf8')
  assert.match(view, /const scale = this\.terrainWidth \/ 1536\s+paving\.setScale\(new Vec3\(scale, scale, 1\)\)/)
  assert.match(view, /paintCityPaving\(paving\.addComponent\(Graphics\)\)/)
  const shared = extract(ts, 'anchors.ts', anchors, ['roadSegments', 'CITY_PLAZA', 'REFERENCE_ROADS']) + '\n'
    + extract(ts, 'view.ts', view, ['CITY_ZOOM_MIN', 'CITY_ZOOM_MID_VIEW', 'CITY_ZOOM_DEFAULT', 'defaultCityZoom']) + '\n'
  const paving = extract(ts, 'view.ts', view, ['paintCityPaving'])
  const original = execute(ts, shared + paving)
  const { graphics, roads, plaza, zooms } = execute(ts, shared + tagged(ts, paving))
  assert.deepEqual(graphics.fills, original.graphics.fills, 'Tagging altered the original paint sequence')
  assert.deepEqual(plaza, { x: 825, y: 639, rx: 63, ry: 36 })
  assert.equal(roads.length, survey.length)
  for (const [i, road] of roads.entries()) {
    const { x0, y0, dx, dy, radius } = road
    const expected = survey[i]
    assert.deepEqual([x0, y0, x0 + dx, y0 + dy, radius], [...expected.a, ...expected.b, expected.radius], 'Road ' + i)
  }
  assert.deepEqual(zooms, [0.6, 0.95, 0.95])
  const scales = zooms.map(zoom => zoom * 960 / 1536)
  const input = { checkout, node: process.version, typescript: ts.version, baseSha256: mapHash,
    viewSha256: digest(view), anchorsSha256: digest(anchors), paintSha256: digest(paving),
    paints: graphics.fills.length, verifiedIdenticalFillStream: true, plaza, zooms, scales }
  return { input, stalls: graphics.stalls }
}

function cross([x, y], [a, b], [c, d]) {
  return (a - x) * (d - y) - (b - y) * (c - x)
}

function area(points) {
  return points.reduce((sum, p, i) => sum + cross([0, 0], p, points[(i + 1) % points.length]), 0) / 2
}

function closest(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const n = dx * dx + dy * dy
  const u = n === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / n
  const t = Math.min(1, Math.max(0, u))
  return [a[0] + t * dx, a[1] + t * dy]
}

function contains(points, [x, y]) {
  let inside = false
  for (const [i, [x1, y1]] of points.entries()) {
    const [x2, y2] = points[(i + 1) % points.length]
    if ((y1 > y) !== (y2 > y) && x < x1 + (x2 - x1) * (y - y1) / (y2 - y1)) inside = !inside
  }
  return inside
}

// Exact closed polygon versus finite centreline. A crossing or contained segment
// has zero distance even when every polygon vertex is clear of the road.
function distanceToRoad(points, { a, b }) {
  for (const p of [a, b]) {
    if (contains(points, p)) return { distance: 0, at: p, centre: p }
  }
  let best = { distance: Infinity }
  function consider(at, centre) {
    const distance = Math.hypot(at[0] - centre[0], at[1] - centre[1])
    if (distance < best.distance) best = { distance, at, centre }
  }
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length]
    const u = cross(a, b, p), v = cross(a, b, q)
    if (u * v < 0 && cross(p, q, a) * cross(p, q, b) < 0) {
      const t = u / (u - v)
      const at = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]
      return { distance: 0, at, centre: at }
    }
    consider(p, closest(p, a, b))
    for (const end of [a, b]) consider(closest(end, p, q), end)
  }
  return best
}

function bounds(points) {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const left = Math.min(...xs), top = Math.min(...ys)
  const right = Math.max(...xs), bottom = Math.max(...ys)
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

function classify(polygon) {
  if (/shadow/i.test(polygon.paint)) return 'shadow'
  if (/cloth|canvas|canopy|awning|stripe/i.test(polygon.paint)) return 'awning'
  if (/timber|wood|post|beam|frame|eave/i.test(polygon.paint)) return 'timber'
  if (/desk|table|counter|stand|rack|board|plank|deck|crate|bench/i.test(polygon.paint)) return 'counter'
  return 'detail'
}

function measure(polygons) {
  const roads = survey.map(({ a, b, group, radius }, index) => {
    let best = { distance: Infinity }
    for (const { points, index: fill } of polygons) {
      const measured = distanceToRoad(points, { a, b })
      if (measured.distance < best.distance) best = { ...measured, fill }
    }
    const halfWidth = radius - 1
    return { index, a, b, group, halfWidth, ...best, surfaceGap: best.distance - halfWidth,
      shoulderGap: best.distance - radius }
  })
  roads.sort((x, y) => x.surfaceGap - y.surfaceGap)
  return { sourceBounds: bounds(polygons.flatMap(p => p.points)), count: polygons.length,
    main: roads.find(r => r.group === 'main'), east: roads.find(r => r.group === 'east'),
    closest: roads[0], roadMargins: roads.sort((a, b) => a.index - b.index).map(r => r.surfaceGap) }
}

function projected(box, scales) {
  return Object.fromEntries(scales.map((scale, index) => [[360, 540, 600][index], {
    width: scale * box.width, height: scale * box.height,
  }]))
}

function inspect(stall, side, input) {
  const { scales, plaza } = input
  const polygons = stall.map(p => ({ ...p, type: classify(p) }))
  const full = measure(polygons)
  const structure = polygons.filter(p => p.type !== 'shadow')
  if (!structure.length) return { side, errors: [side + '.missingStructure'] }
  const groups = {}
  for (const type of new Set(polygons.map(p => p.type))) {
    groups[type] = measure(polygons.filter(p => p.type === type))
  }
  const errors = []
  const require = (ok, code) => { if (!ok) errors.push(side + '.' + code) }
  require(!!groups.awning, 'missingAwning')
  require(!!(groups.timber || groups.counter), 'missingWood')
  require(!!groups.shadow, 'missingShadow')
  const allPoints = polygons.flatMap(p => p.points)
  const body = structure.flatMap(p => p.points)
  const visible = projected(bounds(body), scales)
  const composite = projected(full.sourceBounds, scales)
  require(visible[360].width + EPS >= limits.minWidthPx, 'width')
  require(visible[360].height + EPS >= limits.minHeightPx, 'height')
  const east = survey.find(r => r.group === 'east')
  const direction = side === 'north' ? -1 : 1
  const signedDistances = allPoints.map(p => direction * cross(east.a, east.b, p) /
    Math.hypot(east.b[0] - east.a[0], east.b[1] - east.a[1]))
  require(Math.min(...signedDistances) > 0, 'wrongSide')
  const radial = ([x, y]) => Math.hypot((x - plaza.x) / plaza.rx, (y - plaza.y) / plaza.ry)
  const plazaRatio = Math.max(...allPoints.map(radial))
  const bodyRatio = Math.max(...body.map(radial))
  // These stalls BELONG to the plaza. Its ellipse is not a no-build road capsule.
  require(bodyRatio <= 1 + EPS, 'outsidePlaza')
  for (const [type, part] of Object.entries(groups)) {
    if (part.closest.surfaceGap + EPS < limits.shoulderMapPx) {
      errors.push(side + '.' + type + '.' + part.closest.group + '.shoulder')
    }
  }
  return { side, errors, composite, visible, bodyBounds: bounds(body), plazaRatio, bodyRatio,
    passesLegacyRoadMargin: full.closest.surfaceGap + EPS >= limits.legacyShoulderMapPx,
    full, groups, polygons }
}

function audit(stalls, input) {
  if (stalls.length !== 2 || stalls.some(parts => !parts.length)) return { errors: ['twoStallsRequired'], cases: [] }
  const sorted = [...stalls].sort((a, b) => bounds(a.flatMap(p => p.points)).top - bounds(b.flatMap(p => p.points)).top)
  const cases = [inspect(sorted[0], 'north', input), inspect(sorted[1], 'south', input)]
  return { errors: cases.flatMap(c => c.errors), cases }
}

// Archived run18 vectors. Independent of whether the checkout still contains the old layout.
function legacy(left, top) {
  const result = []
  function add(paint, points) {
    const absolute = points.map(([x, y]) => [x + left, y + top])
    result.push({ index: result.length, paint, points: absolute })
  }
  add('shadow', [[3, 13], [23, 11], [31, 15], [26, 18], [4, 15]])
  add('timber', [[3, 6], [5, 6], [5, 14], [3, 14]])
  add('timber', [[23, 10], [25, 10], [25, 18], [23, 18]])
  add('timber', [[0, 7], [24, 11], [30, 8], [25, 14], [1, 10]])
  add('shadow', [[5, 0], [28, 4], [30, 8], [24, 11]])
  for (let i = 0; i < 4; i++) {
    const x = 6 * i
    add('cloth', [[x + 5, i], [x + 11, i + 1], [x + 6, i + 8], [x, i + 7]])
  }
  return result
}

function selfTest(input) {
  const old = [legacy(834, 608), legacy(837, 648)]
  const red = audit(old, input)
  assert.deepEqual(red.errors, ['north.width', 'north.height', 'south.width', 'south.height'])
  for (const c of red.cases) assert.deepEqual(c.composite[360], { width: 11.625, height: 6.75 })
  const fixture = structuredClone(old)
  for (const [side, stall] of fixture.entries()) {
    for (const part of stall) {
      part.points = part.points.map(([x, y]) => {
        const dx = x - (side === 0 ? 834 : 837), dy = y - (side === 0 ? 608 : 648)
        return side === 0 ? [833 + 42 * dx / 31, 607 + 15.5 * dy / 18 + 5.5 * dx / 31]
          : [833.5 + 42 * dx / 31, 643 + dy + 2 * dx / 31]
      })
    }
    const y = side === 0 ? 621 : 660
    stall.push({ index: 9, paint: 'counter', points: [[841, y], [855, y + 2], [855, y + 4], [841, y + 2]] })
  }
  assert.deepEqual(audit(fixture, input).errors, [])
  const rejected = []
  function expect(code, change) {
    const copy = structuredClone(fixture)
    change(copy)
    const { errors } = audit(copy, input)
    assert.ok(errors.includes(code), 'Missed ' + code + ': ' + errors.join(', '))
    rejected.push(code)
  }
  expect('twoStallsRequired', s => s.pop())
  expect('south.wrongSide', s => { s[1] = s[0] })
  expect('north.missingAwning', s => { s[0] = s[0].filter(p => p.paint !== 'cloth') })
  expect('north.outsidePlaza', s => { s[0][1].points[0] = [860, 602] })
  for (const [index, type] of [[0, 'shadow'], [1, 'timber'], [5, 'awning'], [9, 'counter']]) {
    expect('north.' + type + '.east.shoulder', s => { s[0][index].points[0] = [850, 630] })
    expect('south.' + type + '.main.shoulder', s => { s[1][index].points[0] = [825, 652] })
  }
  function resize(stall, axis, pixels) {
    const points = stall.filter(p => p.paint !== 'shadow').flatMap(p => p.points)
    const sizes = points.map(p => p[axis])
    const min = Math.min(...sizes)
    const factor = pixels / ((Math.max(...sizes) - min) * input.scales[0])
    for (const p of points) p[axis] = min + (p[axis] - min) * factor
  }
  const atLimit = structuredClone(fixture)
  for (const [i, name] of ['north', 'south'].entries()) {
    resize(atLimit[i], 0, 15)
    resize(atLimit[i], 1, 7)
    expect(name + '.width', s => resize(s[i], 0, 14.99))
    expect(name + '.height', s => resize(s[i], 1, 6.99))
  }
  assert.deepEqual(audit(atLimit, input).errors, [])
  const horizontal = { a: [0, 0], b: [10, 0] }
  assert.equal(distanceToRoad([[-1, -1], [11, -1], [11, 1], [-1, 1]], horizontal).distance, 0)
  assert.equal(distanceToRoad([[4, -50], [4, 50], [6, 50], [6, -50]], horizontal).distance, 0)
  assert.equal(distanceToRoad([[4, 50], [6, 50], [6, -50]], horizontal).distance, 0)
  assert.equal(distanceToRoad([[13, 4], [14, 6], [14, 7]], horizontal).distance, 5)
  for (const road of survey) {
    const [x, y] = road.a
    const dx = road.b[0] - x, dy = road.b[1] - y, norm = Math.hypot(dx, dy)
    const test = offset => {
      const p = [x - dx / norm * offset, y - dy / norm * offset]
      const triangle = [p, [p[0] - dx, p[1] - dy], [p[0] - dx - dy, p[1] - dy + dx]]
      return distanceToRoad(triangle, road).distance + EPS >= road.radius
    }
    assert.ok(test(road.radius) && !test(road.radius - 0.01))
  }
  return { legacyErrors: red.errors, legacy360: red.cases.map(c => c.composite[360]), candidatePairsPassed: 2,
    rejected, segmentBoundaryPairs: survey.length, crossingContainmentAndEndCapCases: 4 }
}

function main() {
  const [, , root, flag] = process.argv
  if (!root || process.argv.length > 4 || (flag && flag !== '--self-test')) {
    throw new Error('Usage: node audit-stalls-2814.mjs <checkout-root> [--self-test]')
  }
  const { input, stalls } = load(resolve(root))
  const report = audit(stalls, input)
  const tests = flag === '--self-test' ? selfTest(input) : undefined
  const exitCode = !tests && report.errors.length ? 1 : 0
  const output = { mode: tests ? 'self-test-only' : 'source-geometry', exitCode, input, limits,
    units: 'Source coordinates start at top left. Surface gaps in map pixels. Composite includes shadows, visible excludes them.',
    roads: { main: 15, east: 5, other: 23, surfaceHalfWidths: [32, 7], shoulderIncludedRadii: [33, 8] },
    ...report, selfTest: tests }
  console.log(JSON.stringify(output, (_, v) => typeof v === 'number' ? +v.toFixed(8) : v, 2))
  process.exitCode = exitCode
}

try {
  main()
} catch (error) {
  console.log(JSON.stringify({ exitCode: 2, message: error.message, at: error.stack?.split('\n').slice(-7) }))
  process.exitCode = 2
}
