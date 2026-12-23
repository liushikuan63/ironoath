// Node 20 from the repository root. Only the two input directories and repository assets are read.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'

const EAST = 'CityWallEastWing'
const OLD = [472, 0, 120, 310]
const NEW = [551, 0, 120, 310]
const WALL = 'client/assets/resources/ui/generated/city/city-wall-band-v1.png'
const WALL_SHA = '2e30c6e74aef8376d567e48c63b069c0775f7e59ef8a2971c0b5bc0c192337ee'
const screen = {
  360: [443.6739, 272.544, 9.1417, 23.616],
  540: [422.4837, 422.528, 14.4743, 37.392],
  600: [422.4837, 465.528, 14.4743, 37.392],
}
const layouts = { 'north-art': [0, 0], 'starter-art': null, 'mixed-wing': [1, 0], 'south-wing': [5, 5] }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const readJSON = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const round = n => Number(n.toFixed(2))

function check(ok, message) {
  if (!ok) throw Error(message)
}

function loadWall(PNG) {
  const bytes = readFileSync(WALL)
  const uuid = readJSON(WALL + '.meta').uuid
  const image = PNG.sync.read(bytes)
  check(sha(bytes) === WALL_SHA && uuid === '57ebd198-89f3-457f-a732-a9bf8fb80df5', 'Wrong wall-band asset')
  check(image.width === 768 && image.height === 310, 'Wrong wall-band dimensions')
  return { uuid, image }
}

// A Cocos dynamic atlas may repack building sprites. Require a valid placement and
// compare its actual source crop, not the address allocated in the current atlas.
function sourceDraw(draw, buildings) {
  if (!draw.packed) {
    check(draw.packed === false && equal(draw.atlasOffset, [0, 0]), draw.name + ' nonzero unpacked offset')
    return draw
  }
  const icon = buildings.find(b => b.node === draw.parent)?.iconFrame
  const [dx, dy] = draw.atlasOffset
  const [x, y, width, height] = draw.crop
  check(draw.packed === true && draw.name === 'BuildingIcon' && icon && equal(draw.textureSize, [2048, 2048])
    && [dx, dy].every(n => Number.isInteger(n) && n >= 2)
    && dx + icon.textureSize[0] <= 2048 && dy + icon.textureSize[1] <= 2048
    && icon.imageId === draw.imageId && icon.textureId === draw.textureId
    && equal([x - dx, y - dy, width, height], icon.crop), 'Invalid atlas frame ' + draw.parent)
  return { ...draw, crop: icon.crop, atlasOffset: [0, 0] }
}

function scene(geometry, height, layout, uuid) {
  const g = structuredClone(geometry)
  const size = [960, height]
  check([g.viewport, g.content, g.canvas].every(v => equal(v, size)) && g.dpr === 1 && g.viewAdjusted === false
    && g.sceneScale === 0.96 && g.zoom === (height === 360 ? 0.6 : 0.95), 'Unexpected camera')
  check(g.footprintRects.length === 36 && g.buildings.length === (layouts[layout] ? 15 : 1)
    && equal(g.buildings.find(b => b.type === 'wall')?.grid ?? null, layouts[layout])
    && g.drawFrames.length === (layouts[layout] ? 24 : 9), 'Wrong layout or incomplete scene')
  const crops = { CityWallWest: [0, 88, 480, 222], CityWallEast: [304, 88, 464, 222],
    CityWallWestWing: [72, 0, 240, 310], CityWallEastWing: OLD }
  check(equal(g.walls.map(w => w.name).sort(), Object.keys(crops).sort()), 'Wall names')
  g.drawFrames = g.drawFrames.map(draw => sourceDraw(draw, g.buildings))
  let crop
  for (const w of g.walls) {
    const draws = g.drawFrames.filter(f => f.name === w.name)
    const hud = g.hud.filter(([name]) => name === w.name)
    check(draws.length === 1 && hud.length === 1 && equal(hud[0][1], w.bounds), w.name + ' missing/duplicate or wrong bounds')
    const draw = draws[0]
    check([w, draw].every(f => f.parent === 'CityGrid' && f.imageId === uuid && f.textureId === uuid + '@6c48a'
      && equal(f.textureSize, [768, 310])) && equal(w.crop, draw.crop) && equal(w.originalSize, w.crop.slice(2))
      && equal(w.offset, [0, 0]) && equal(w.touches, []) && w.active && w.loaded && w.enabled && w.trim
      && w.rotated === false && w.angle === 0 && w.opacity === 255, w.name + ' texture or draw contract')
    if (w.name === EAST) {
      check(equal(w.bounds, screen[height]), 'Unexpected east wing screen box')
      crop = w.crop
      // The one allowed difference is checked independently for both sides below.
      w.crop = draw.crop = OLD
    }
    check(equal(w.crop, crops[w.name]), w.name + ' crop')
  }
  return { normalized: g, crop }
}

function frame(root, folder, height, layout, PNG, wall) {
  const path = file => join(root, folder, file)
  const bytes = readFileSync(path('city.png'))
  const geometry = readJSON(path('geometry.json'))
  const image = PNG.sync.read(bytes)
  check(image.width === 960 && image.height === height, 'Wrong PNG dimensions')
  const hash = sha(bytes)
  const reportName = path('report.actual.json')
  const report = existsSync(reportName) ? readJSON(reportName) : null
  const audit = report?.sourceAudit
  if (report) {
    check(report.exit === 0 && report.error === null && report.screenshot.sha256 === hash
      && report.screenshot.bytes === bytes.length, 'Capture failed or screenshot receipt mismatch')
    check(audit.images.decoration.uuid === wall.uuid && audit.images.decoration.sha256 === WALL_SHA
      && /^[a-f0-9]{64}$/.test(audit.fixtureSha256), 'Wall texture or fixture receipt mismatch')
  }
  return { ...scene(geometry, height, layout, wall.uuid), image, hash, audit }
}

function pixelDiff(before, after, [left, top, w, h]) {
  const result = { inside: 0, edge: 0, outside: 0, peakOutside: 0, firstOutside: null }
  const a = before.data, b = after.data
  for (let i = 0; i < a.length; i += 4) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]))
    if (!delta) continue
    const x = i / 4 % before.width, y = Math.floor(i / 4 / before.width)
    // A subpixel edge can cover a portion of the pixel even when its center is outside.
    const distance = Math.max(left - (x + 0.5), top - (y + 0.5), x + 0.5 - (left + w), y + 0.5 - (top + h))
    if (distance > 0.5) result.peakOutside = Math.max(result.peakOutside, delta)
    if (delta <= 2) continue
    if (distance <= 0) result.inside++
    else if (distance <= 0.5) result.edge++
    else {
      result.outside++
      result.firstOutside ??= { x, y, delta }
    }
  }
  return result
}

function luma(image, x, y) {
  const i = (y * image.width + x) * 4
  // The indexed wall PNG uses alpha 253 to 255 in this solid strip.
  check(image.data[i + 3] >= 253, 'Low-alpha post sample at ' + [x, y])
  return 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2]
}

function bilinear(image, u, v) {
  const x = Math.floor(u), y = Math.floor(v), dx = u - x, dy = v - y
  const row = j => (1 - dx) * luma(image, x, j) + dx * luma(image, x + 1, j)
  return (1 - dy) * row(y) + dy * row(y + 1)
}

// Fix the shaft band in the 768x310 source, below the braces and above the plinth.
// Select the rightmost pixel whose center is actually in the sprite, excluding AA.
function postSamples(before, after, source, [left, top, w, h]) {
  const x = Math.ceil(left + w - 0.5) - 1
  const y0 = Math.ceil(top + h * 195 / 310 - 0.5)
  const y1 = Math.ceil(top + h * 258 / 310 - 0.5)
  const u = (x + 0.5 - left) * 120 / w - 0.5
  const rows = Array.from({ length: y1 - y0 }, (_, i) => y0 + i)
  check(rows.length >= 5 && 551 + u >= 666 && 551 + u < 667, 'Wrong post projection')
  const mean = values => round(values.reduce((sum, n) => sum + n, 0) / values.length)
  function photograph(image) {
    const column = rows.map(y => luma(image, x, y))
    return { end: mean(column), left: mean(rows.map(y => luma(image, x - 1, y))), values: column.map(round) }
  }
  function reference(crop) {
    return mean(rows.map(y => bilinear(source, crop[0] + u, (y + 0.5 - top) * 310 / h - 0.5)))
  }
  const old = photograph(before), current = photograph(after)
  const oldSource = reference(OLD), newSource = reference(NEW)
  // Exclude both edge columns. A recolored endpoint alone cannot stand in for a
  // shifted crop. Compare mean absolute error against both source projections.
  function textureError(image, crop) {
    let sum = 0, count = 0
    for (let i = Math.ceil(left - 0.5) + 1; i < x; i++) {
      const sx = crop[0] + (i + 0.5 - left) * 120 / w - 0.5
      for (const y of rows) {
        const sy = (y + 0.5 - top) * 310 / h - 0.5
        sum += Math.abs(luma(image, i, y) - bilinear(source, sx, sy))
        count++
      }
    }
    check(count > 0, 'No interior samples')
    return round(sum / count)
  }
  const interior = { samples: (x - Math.ceil(left - 0.5) - 1) * rows.length,
    oldMAE: [textureError(before, OLD), textureError(before, NEW)],
    newMAE: [textureError(after, OLD), textureError(after, NEW)] }
  const midpoint = (oldSource + newSource) / 2
  const dark = sample => sample.end < midpoint && sample.end < sample.left
  return { x, yRange: [y0, y1], sourceX: [round(OLD[0] + u), round(NEW[0] + u)],
    sourceMean: [oldSource, newSource], interior, old, current, drop: round(old.end - current.end),
    oldLight: oldSource > newSource && old.end > midpoint && old.end > old.left,
    newDark: dark(current), oldRejectedAsDark: !dark(old) }
}

function compare(baseline, candidate, height, layout, PNG, wall) {
  const folder = height + '-' + layout
  const old = frame(baseline, folder, height, layout, PNG, wall)
  const current = frame(candidate, folder, height, layout, PNG, wall)
  const errors = []
  const requireCase = (ok, message) => { if (!ok) errors.push(message) }
  requireCase(equal(old.crop, OLD), 'Baseline crop is not [472,0,120,310]')
  requireCase(equal(current.crop, NEW), 'Candidate crop is not [551,0,120,310]')
  requireCase(old.audit?.fixtureSha256 === current.audit?.fixtureSha256 && equal(old.audit?.images, current.audit?.images),
    'Fixture or source texture identity changed')
  const keys = new Set([...Object.keys(old.normalized), ...Object.keys(current.normalized)])
  for (const key of keys) requireCase(equal(old.normalized[key], current.normalized[key]), 'Scene changed in ' + key)
  const bounds = screen[height]
  const pixels = pixelDiff(old.image, current.image, bounds)
  requireCase(pixels.inside > 0, 'No change inside the east wing')
  requireCase(pixels.outside === 0, 'Pixel change outside the east wing')
  const post = postSamples(old.image, current.image, wall.image, bounds)
  requireCase(post.oldLight && post.newDark && post.drop > 0, 'Wall end did not change from light to dark')
  const { oldMAE, newMAE } = post.interior
  requireCase(oldMAE[0] < oldMAE[1] && newMAE[0] > newMAE[1], 'Interior pixels disagree with the crop shift')
  const negative = { oldCropRejected: !equal(old.crop, NEW), oldPixelsRejected: post.oldRejectedAsDark }
  requireCase(negative.oldCropRejected && negative.oldPixelsRejected, 'Old crop negative control failed')
  return { folder, pass: errors.length === 0, errors, fixture: old.audit?.fixtureSha256 ?? null,
    sha256: [old.hash, current.hash], bounds, crops: [old.crop, current.crop], pixels, post, negative }
}

function main() {
  const args = process.argv.slice(2)
  if (args.length !== 2 || !args.every(isAbsolute)) {
    return { exit: 2, error: 'Usage: node wall-audit-2827.mjs <absolute old evidence dir> <absolute new evidence dir>' }
  }
  const [baseline, candidate] = args
  const require = createRequire(resolve('package.json'))
  const { PNG } = require('./node_modules/playwright-core/lib/utilsBundle.js')
  const wall = loadWall(PNG)
  const cases = []
  let missing = false
  for (const height of [360, 540, 600]) {
    for (const layout of Object.keys(layouts)) {
      try {
        cases.push(compare(baseline, candidate, height, layout, PNG, wall))
      } catch (error) {
        missing ||= error.code === 'ENOENT'
        cases.push({ folder: height + '-' + layout, pass: false, errors: [error.message] })
      }
    }
  }
  const passed = cases.filter(c => c.pass).length
  const exit = missing ? 2 : passed === 12 ? 0 : 1
  return { exit, passed, total: cases.length, baseline, candidate,
    sprite: EAST, texture: WALL, uuid: wall.uuid, sha256: WALL_SHA,
    method: 'Native PNG, max absolute channel difference >2. Half-pixel AA margin. Screen XYWH, half-open row ranges. Y-prime = 0.2126R + 0.7152G + 0.0722B. End column vs left neighbor and both source estimates at y in [195,258). Interior MAE pairs are against the 472 and 551 crops respectively.',
    cases }
}

let result
try {
  result = main()
} catch (error) {
  result = { exit: ['ENOENT', 'MODULE_NOT_FOUND'].includes(error.code) ? 2 : 1, error: error.message }
}
console.log(JSON.stringify(result, null, 2))
process.exitCode = result.exit
