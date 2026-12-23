/** #2828 offline Web Mobile first-frame audit. Run from the checkout with its locked playwright-core.
 * node audit-wings-2828.mjs <old-archive-absolute> <candidate-archive-absolute>
 * Passing the same directory twice runs the identity and in-memory controls only.
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const width = 960
const heights = [360, 540, 600]
const variants = { 'north-art': 'north', 'starter-art': 'new-account', 'mixed-wing': 'mixed', 'south-wing': 'south' }
const tolerance = 2
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const check = (condition, message) => { if (!condition) throw Error(message) }
const same = (left, right, label) => check(isDeepStrictEqual(left, right), label + ' mismatch')
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const wallNames = ['CityWallEast', 'CityWallEastWing', 'CityWallWest', 'CityWallWestWing']

function checkReceipt(report, bytes, name, height, variant) {
  const { build, cleanup, fixture, screenshot, sourceAudit, state, viewport } = report
  check(report.exit === 0 && report.error === null, 'report exit/error')
  for (const field of ['blocked', 'deniedWrites', 'failed', 'pageErrors', 'consoleErrors']) same(report[field], [], field)
  for (const key of ['pageClosed', 'contextClosed', 'browserClosed', 'previewClosed']) check(cleanup[key] === true, 'cleanup ' + key)
  check(build.wrapperExitCode === 0 && build.missingOrInvalidCount === 0, 'build status')
  same([viewport.width, viewport.height, viewport.deviceScaleFactor], [width, height, 1], 'report viewport')
  check(screenshot.path.replaceAll('\\', '/').endsWith('/' + name + '/city.png'), 'screenshot case')
  check(screenshot.bytes === bytes.length && screenshot.sha256 === hash(bytes), 'screenshot bytes/sha256')
  for (const key of ['fixtureSha256', 'primaryCityPanelViewSha256', 'buildApplicationSha256']) {
    check(isHash(sourceAudit[key]), 'sourceAudit ' + key)
  }
  same(sourceAudit.primaryCityPanelViewSha256, sourceAudit.isolatedCityPanelViewSha256, 'isolated CityPanelView')
  check(fixture.variant === variant && fixture.gridSize === 6 && fixture.realBackendReached === false, 'fixture variant/size/backend')
  check(state.gridSize === 6 && state.tiles.length === 36 && state.referenceStage === true && !state.buildMode, 'stage/tiles')
  check(state.selectedId === null && state.contentWidth === width && state.contentHeight === height, 'first-frame state')
  same(state.buildings, fixture.buildings, 'fixture buildings')
}

function validateGeometry(g, state, height, starter) {
  for (const field of ['viewport', 'canvas', 'content']) same(g[field], [width, height], field)
  same([g.dpr, g.zoom, g.viewAdjusted, g.sceneScale], [1, height === 360 ? .6 : .95, false, .96], 'camera')
  same(g.zoom, state.zoom, 'state.zoom')
  const stage = g.hud.filter(([name]) => name === 'CityStage')
  check(stage.length === 1, 'expected one CityStage')
  const [x, y, w, h] = stage[0][1]
  // CityStage is the input rectangle. Its width is NOT the 3:2 physical terrain width.
  const scale = h / 1024
  const left = x + w / 2 - 768 * scale
  const right = x + w / 2 + 768 * scale
  same([left, right, h], height === 360 ? [192, 768, 384] : [24, 936, 608], 'terrain projection')
  check(y <= 0 && y + h >= height, 'terrain leaves exposed vertical area')
  same(g.workOrigin.map(Math.round), [x + w / 2, y + h / 2], 'work origin')
  check(g.footprintRects.length === 36 && new Set(g.footprintRects.map(row => row.grid.join())).size === 36, 'footprints')
  check(g.drawFrames.length === (starter ? 9 : 24), 'missing foreground draw frames')
  check(g.buildings.length === (starter ? 1 : 15) && state.buildings.length === g.buildings.length, 'building count')
  same(g.walls.map(wall => wall.name).sort(), wallNames, 'wall set')
  const hudNames = new Set(g.hud.map(([name]) => name))
  for (const key of ['ResourcePlate', 'NavBar', 'ZoomInButton', 'ZoomOutButton', 'CollectAllButton', 'TechOpenButton']) {
    check(hudNames.has(key), 'HUD missing ' + key)
  }
  check((g.guide?.active === true) === starter && hudNames.has('GuideBubblePlate') === starter, 'guide state')
  if (starter) check(g.guide.stepIndex === 1 && g.guide.text && g.guide.next && hudNames.has('GuideButtons'), 'guide receipt')
  const inCenter = rect => {
    const [x, y, w, h] = rect
    check(rect.every(Number.isFinite) && w > 0 && h > 0 && x >= left && x + w <= right && y >= 0 && y + h <= height,
      'foreground outside center ' + rect)
  }
  const visible = frame => {
    check(frame.active && frame.enabled && frame.loaded && frame.opacity === 255, 'missing or hidden ' + frame.name)
    inCenter(frame.bounds)
  }
  for (const wall of g.walls) visible(wall)
  for (const entry of state.buildings) {
    const item = g.buildings.find(row => row.id === entry.id)
    check(item?.active && item.type === entry.configId, 'building ' + entry.configId)
    same(item.grid, [entry.gridX, entry.gridY], 'building grid ' + item.type)
    for (const key of ['plate', 'label', 'levelBox', 'plateHit']) inCenter(item[key])
    if (item.type === 'wall') {
      same(item.towers.map(t => t.name).sort(), ['GateTowerEast', 'GateTowerWest'], 'gate towers')
      item.towers.forEach(visible)
    } else {
      check(item.texture && item.iconActive, 'missing icon ' + item.type)
      visible(item.iconFrame)
    }
  }
  return { left, right, top: y, scale }
}

function readCase(root, height, suffix, png) {
  const name = height + '-' + suffix
  const folder = join(root, name)
  const report = readJson(join(folder, 'report.actual.json'))
  const g = readJson(join(folder, 'geometry.json'))
  const bytes = readFileSync(join(folder, 'city.png'))
  checkReceipt(report, bytes, name, height, variants[suffix])
  const projection = validateGeometry(g, report.state, height, suffix === 'starter-art')
  const image = png.read(bytes, { checkCRC: true })
  same([image.width, image.height, image.data.length], [width, height, width * height * 4], 'decoded screenshot')
  return { name, g, report, height, projection, pixels: image.data }
}

function compareEvidence(a, b) {
  // Texture packing is runtime-specific. Compare the original crop and identity for every submitted draw.
  const unpack = g => g.drawFrames.map(({ name, parent, imageId, textureId, crop, atlasOffset }) => {
    const [x, y, w, h] = crop
    return [name, parent, imageId, textureId, x - atlasOffset[0], y - atlasOffset[1], w, h]
  })
  same(unpack(a.g), unpack(b.g), 'unpacked draw frames')
  for (const key of new Set([...Object.keys(a.g), ...Object.keys(b.g)])) {
    if (key !== 'drawFrames') same(a.g[key], b.g[key], 'geometry.' + key)
  }
  same(a.report.state, b.report.state, 'report.state')
  for (const key of ['fixtureSha256', 'images']) same(a.report.sourceAudit[key], b.report.sourceAudit[key], 'sourceAudit.' + key)
}

// Classify flattened controls to measure transmitted changes separately. No pixel in the central map is masked out.
const hud = 1, guide = 2, resourceInterior = 3
function overlayMask({ height, g }) {
  const mask = new Uint8Array(width * height)
  // CityPanelView TopShade: 4 + 28/2 solid, then 28 fade. Starter GuideMask extends to both viewport edges below NavBar.y.
  mask.fill(hud, 0, 46 * width)
  for (const [key, rect] of g.hud) {
    if (!/^(?:ResourcePlate|Guide|NavBar)|Button$/u.test(key)) continue
    const [x, y, w, h] = rect
    if (key === 'NavBar' && g.guide?.active) mask.fill(guide, y * width)
    for (let row = Math.floor(y); row < y + h; row++) {
      const offset = row * width
      mask.fill(key.startsWith('Guide') ? guide : hud, offset + Math.floor(x), offset + Math.ceil(x + w))
      if (key.startsWith('ResourcePlate')) {
        // Exclude the 6px-radius rounded corners. The plate is RGBA(14,11,9,172) before text.
        mask.fill(resourceInterior, offset + x + 6, offset + x + w - 6)
      }
    }
  }
  return mask
}
const delta = (a, b, i, j = i) => Math.max(Math.abs(a[i] - b[j]), Math.abs(a[i + 1] - b[j + 1]), Math.abs(a[i + 2] - b[j + 2]))
const sample = () => ({ count: 0, changed: 0, aboveTwo: 0, max: 0 })
function record(bucket, value) {
  bucket.count++
  if (value) bucket.changed++
  if (value > tolerance) bucket.aboveTwo++
  bucket.max = Math.max(bucket.max, value)
}
function exposedColor(rgb, offset) {
  const r = rgb[offset], g = rgb[offset + 1], b = rgb[offset + 2]
  // Exact CityPanelView.COLOR_BACKGROUND, plus black/white cleared canvas signatures.
  return (r === 22 && g === 18 && b === 16) || (r === g && g === b && (r === 0 || r === 255))
}
function comparePixels(a, b, identity) {
  const { left, right } = a.projection
  const mask = overlayMask(a)
  const central = sample()
  const side = () => ({ terrain: sample(), hud: sample(), guide: sample() })
  const west = side(), east = side()
  const faults = {}
  const fail = (key, x, y, value) => {
    faults[key] ??= { count: 0, first: [x, y, value] }
    faults[key].count++
  }
  for (let p = 0; p < width * a.height; p++) {
    const i = p * 4, x = p % width, y = Math.floor(p / width)
    const d = delta(a.pixels, b.pixels, i)
    if (a.pixels[i + 3] !== 255 || b.pixels[i + 3] !== 255) fail('nonOpaque', x, y, b.pixels[i + 3])
    if (x >= left && x < right) {
      record(central, d)
      if (d > tolerance) fail('central', x, y, d)
      continue
    }
    const wing = x < left ? west : east
    const layer = mask[p]
    record(layer === 0 ? wing.terrain : layer === guide ? wing.guide : wing.hud, d)
    if (exposedColor(a.pixels, i)) fail('oldBackground', x, y, Array.from(a.pixels.subarray(i, i + 3)))
    if (exposedColor(b.pixels, i)) fail('newBackground', x, y, Array.from(b.pixels.subarray(i, i + 3)))
    if (layer === resourceInterior && d > 255 - 172 + tolerance) fail('resourceOpacity', x, y, d)
    if (identity && d > tolerance) fail('identityDiff', x, y, d)
  }
  for (const [key, wing] of Object.entries({ west, east })) {
    if (!identity && !wing.terrain.aboveTwo) faults[key + 'Unchanged'] = { count: 1 }
  }
  return { central, west, east, faults }
}

// Where one layout supplies bare terrain, an unchanged stack of translucent HUD sprites obeys
// deltaRGB(control) = transmission * deltaRGB(ground), with the same transmission on all three channels.
function alphaPossible(over, bare, i) {
  let low = 0, high = 1
  for (let c = i; c < i + 3; c++) {
    const observed = over[1].pixels[c] - over[0].pixels[c]
    const ground = bare[1].pixels[c] - bare[0].pixels[c]
    if (ground === 0) {
      if (Math.abs(observed) > tolerance) return false
      continue
    }
    const a = (observed - tolerance) / ground, b = (observed + tolerance) / ground
    low = Math.max(low, Math.min(a, b))
    high = Math.min(high, Math.max(a, b))
  }
  return low <= high
}
// Compare a stacked, rounded resource plate against the exposed terrain in the other save.
// The three channels must admit one coverage for this pixel in each frame. A change in
// coverage is only allowed at an antialiased edge, with the same occupancy on both sides.
function plateCoverage(over, bare, i) {
  let low = 0, high = 1
  const color = [14, 11, 9]
  for (let channel = 0; channel < color.length; channel++) {
    const ground = bare[i + channel]
    const span = (color[channel] - ground) * 172 / 255
    const observed = over[i + channel] - ground
    if (!span) {
      if (Math.abs(observed) > tolerance) return null
      continue
    }
    const a = (observed - tolerance) / span, b = (observed + tolerance) / span
    low = Math.max(low, Math.min(a, b))
    high = Math.min(high, Math.max(a, b))
  }
  if (low > high || (low === 0 && high === 1)) return null
  const state = low === 0 ? 'bare' : high === 1 ? 'full' : 'edge'
  return { state, low, high }
}

function stackedCorners(north, starter, ref, mask) {
  const plate = name => starter[0].g.hud.find(([key]) => key === name)?.[1]
  const [x, y, w, h] = plate('ResourcePlateRight')
  const [firstX, firstY, firstW, firstH] = plate('ResourcePlate')
  const radius = 6
  const left = north[0].projection.left
  check(x === firstX && w === firstW && y === firstY + firstH + 2 && x + radius <= left && x + w - radius >= left,
    'stacked resource plate must expose exactly two left corners in the wing')
  const result = { bare: 0, full: 0, edge: 0, samples: [], controls: [] }
  const edges = new Set()
  const points = []
  for (const top of [y, y + h - radius]) {
    for (let row = top; row < top + radius; row++) {
      for (let col = x; col < x + radius; col++) {
        const p = row * width + col
        check(!ref[p] && mask[p] === hud, 'corner lacks exposed terrain or plate')
        const matches = starter.map((frame, j) => plateCoverage(frame.pixels, north[j].pixels, p * 4))
        check(matches[0] && matches[0].state === matches[1]?.state, 'resource corner mismatch ' + col + ',' + row)
        const state = matches[0].state
        result[state]++
        points.push({ p, state })
        if (state === 'edge') {
          result.samples.push({ col, row, matches })
          edges.add(p)
        }
      }
    }
  }
  check(result.bare && result.full && result.edge, 'missing rounded plate edge')
  const pixels = Buffer.from(starter[1].pixels)
  const terrain = north[1].pixels
  const probe = (y + h - 4) * width + x
  check(edges.has(probe), 'expected partial coverage on lower curve')
  const countErrors = (offset = 0) => points.filter(({ p, state }) => {
    const foreground = pixels.subarray((p + offset) * 4, (p + offset) * 4 + 4)
    return plateCoverage(foreground, terrain.subarray(p * 4, p * 4 + 4), 0)?.state !== state
  }).length
  const reject = name => {
    const count = countErrors()
    check(count === 1, 'negative control ' + name)
    result.controls.push({ name, count })
    starter[1].pixels.copy(pixels, probe * 4, probe * 4, probe * 4 + 4)
  }
  terrain.copy(pixels, probe * 4, probe * 4, probe * 4 + 4)
  reject('deleted edge')
  for (const offset of [-1, 1]) {
    const count = countErrors(offset)
    check(count > 0, 'plate displacement control')
    result.controls.push({ name: 'horizontal shift ' + offset, count })
  }
  if (starter[0].report.screenshot.sha256 !== starter[1].report.screenshot.sha256) {
    pixels[probe * 4] += 3
    reject('red channel +3')
  }
  return { result, edges }
}

function matchedWings(north, other, starter) {
  const { left, right } = north[0].projection
  const ref = overlayMask(north[0]), mask = overlayMask(other[0])
  const result = { matched: 0, alphaChecked: 0, bothCovered: 0, mismatches: 0 }
  const corners = starter && other[0].height === 540 ? stackedCorners(north, other, ref, mask) : null
  if (corners) result.corners = corners.result
  for (let p = 0; p < mask.length; p++) {
    const x = p % width, i = p * 4
    if (x >= left && x < right) continue
    let ok
    if (!starter || (!ref[p] && !mask[p])) {
      result.matched++
      ok = delta(north[0].pixels, other[0].pixels, i) <= tolerance && delta(north[1].pixels, other[1].pixels, i) <= tolerance
    } else if (!ref[p] || !mask[p]) {
      result.alphaChecked++
      if (corners?.edges.has(p)) ok = true // already checked per frame against the actual RGBA plate
      else ok = ref[p] ? alphaPossible(north, other, i) : alphaPossible(other, north, i)
    } else {
      result.bothCovered++
      continue
    }
    if (!ok) {
      result.mismatches++
      result.first ??= [x, Math.floor(p / width)]
    }
  }
  return result
}

// Paired RGB channel means at the true main/wing join and all 4-step blend boundaries.
// These are descriptive samples, not a visual pass threshold. Covered lines have no estimate.
function seamSamples([a, b]) {
  const { left, right, top, scale } = a.projection
  const mask = overlayMask(a)
  const take = pairs => {
    const visible = pairs.filter(([i, j]) => mask[i] === 0 && mask[j] === 0)
    const measure = frame => {
      if (!visible.length) return null
      let sum = 0
      for (const [i, j] of visible) {
        for (let c = 0; c < 3; c++) sum += Math.abs(frame.pixels[i * 4 + c] - frame.pixels[j * 4 + c])
      }
      return Number((sum / (3 * visible.length)).toFixed(3))
    }
    return { count: visible.length, old: measure(a), candidate: measure(b) }
  }
  const side = (edge, startX, endX, joins) => {
    const vertical = take(Array.from({ length: a.height }, (_, y) => [y * width + edge - 1, y * width + edge]))
    const cuts = joins.flatMap(([start, end]) => Array.from({ length: 5 }, (_, step) => {
      const y = Math.round(top + (start + (end - start) * step / 4) * scale)
      return { y, ...take(Array.from({ length: endX - startX }, (_, x) => [(y - 1) * width + startX + x, y * width + startX + x])) }
    }))
    return { edge, vertical, cuts }
  }
  return { west: side(left, 0, left, [[392, 456], [640, 704]]), east: side(right, right, width, [[320, 376], [560, 624]]) }
}

function runControls(frame, starter, root) {
  const passed = []
  const expect = (name, ok) => { check(ok, 'control failed ' + name); passed.push(name) }
  const rejects = (name, action, expected) => {
    let reason = ''
    try { action() } catch (error) { reason = error.message }
    expect(name, reason.includes(expected))
  }
  const clone = { ...frame, pixels: Buffer.from(frame.pixels) }
  const pixel = (x, y, rgb) => clone.pixels.set(rgb, 4 * (y * width + x))
  const mutate = (x, y, difference) => {
    const offset = 4 * (y * width + x)
    const r = frame.pixels[offset]
    pixel(x, y, [r > 127 ? r - difference : r + difference])
  }
  const faults = identity => comparePixels(frame, clone, identity).faults
  expect('unchanged candidate fails', faults(false).westUnchanged && faults(false).eastUnchanged)
  mutate(50, 156, 9)
  mutate(905, 156, 9)
  mutate(192, 150, 2)
  expect('both wings and tolerance 2', !Object.keys(faults(false)).length)
  mutate(192, 150, 3)
  mutate(767, 150, 3)
  pixel(1, 150, [22, 18, 16])
  pixel(958, 150, [0, 0, 0, 0])
  pixel(42, 58, [255, 0, 255])
  const failures = faults(false)
  expect('central exact edges +3', failures.central?.count === 2)
  expect('background/black', failures.newBackground?.count === 2)
  expect('alpha channel', failures.nonOpaque?.count === 1)
  expect('resource transmission bound', failures.resourceOpacity?.count === 1)
  for (const field of ['walls', 'buildings', 'hud', 'footprintRects']) {
    const g = structuredClone(frame.g)
    g[field].pop()
    rejects('changed ' + field, () => compareEvidence(frame, { ...frame, g }), 'geometry.' + field)
  }
  const g = structuredClone(starter.g)
  g.guide.stepIndex++
  rejects('changed Guide', () => compareEvidence(starter, { ...starter, g }), 'geometry.guide')
  const bytes = readFileSync(join(root, frame.name, 'city.png'))
  const receipt = structuredClone(frame.report)
  const replay = () => checkReceipt(receipt, bytes, frame.name, frame.height, 'north')
  receipt.exit = 1
  rejects('failed receipt', replay, 'exit/error')
  receipt.exit = 0
  receipt.screenshot.sha256 = '0'.repeat(64)
  rejects('PNG hash', replay, 'bytes/sha256')
  const pair = d => [{ pixels: [0, 0, 0] }, { pixels: d }]
  expect('translucent Guide', alphaPossible(pair([5, 10, 15]), pair([10, 20, 30]), 0))
  expect('inconsistent Guide color', !alphaPossible(pair([5, 10, 24]), pair([10, 20, 30]), 0))
  return passed
}

const result = { status: 'FAIL', scope: 'offline-local-fixture-web-mobile', tolerance, cases: [], seams: {}, errors: [] }
try {
  const paths = process.argv.slice(2)
  check(paths.length === 2 && paths.every(isAbsolute), 'node audit-wings-2828.mjs <old-archive-absolute> <candidate-archive-absolute>')
  const [old, candidate] = paths.map(root => realpathSync(root))
  const identity = old === candidate
  Object.assign(result, { mode: identity ? 'BASELINE' : 'A/B', old, candidate })
  const require = createRequire(resolve('package.json'))
  const core = dirname(require.resolve('playwright-core'))
  const png = require(join(core, 'lib/utilsBundle.js')).PNG.sync
  const panelHashes = [new Set(), new Set()]
  for (const height of heights) {
    const frames = {}
    for (const suffix of Object.keys(variants)) {
      const name = height + '-' + suffix
      try {
        const pair = [old, candidate].map(root => readCase(root, height, suffix, png))
        const [a, b] = pair
        compareEvidence(a, b)
        pair.forEach((frame, i) => panelHashes[i].add(frame.report.sourceAudit.primaryCityPanelViewSha256))
        const pixels = comparePixels(a, b, identity)
        const row = { name, buildings: a.g.buildings.length, walls: a.g.walls.length, terrain: a.projection,
          screenshotHashes: pair.map(row => row.report.screenshot.sha256), ...pixels }
        result.cases.push(row)
        frames[suffix] = pair
        if (Object.keys(pixels.faults).length) result.errors.push({ name, error: 'pixel check', faults: pixels.faults })
        if (suffix === 'north-art') result.seams[height] = seamSamples(pair)
        else if (frames['north-art']) {
          row.crossLayout = matchedWings(frames['north-art'], pair, suffix === 'starter-art')
          if (row.crossLayout.mismatches) result.errors.push({ name, error: 'north/variant wing comparison', ...row.crossLayout })
        }
      } catch (error) {
        result.errors.push({ name, error: error.message })
      }
    }
    if (identity && height === 360 && frames['north-art'] && frames['starter-art']) {
      result.controls = runControls(frames['north-art'][0], frames['starter-art'][0], old)
    }
  }
  result.panelHashes = panelHashes.map(set => [...set])
  if (panelHashes.some(set => set.size !== 1)) result.errors.push({ error: 'missing or mixed CityPanelView hashes' })
  check(result.cases.length === 12, 'incomplete frame pairs: ' + result.cases.length + '/12')
  if (!result.errors.length) result.status = identity ? 'BASELINE_OK' : 'PASS'
} catch (error) {
  result.errors.push({ error: error.message })
}
console.log(JSON.stringify(result, null, 2))
if (result.errors.length) process.exitCode = 1
