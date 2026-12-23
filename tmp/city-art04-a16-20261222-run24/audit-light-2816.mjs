#!/usr/bin/env node
// Node 20. Usage: node audit-light-2816.mjs <checkout> <capture-root> [--self-test <c187-root>]
// Offline only. Decode Playwright screenshots and source alpha; never launch a browser.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const heights = [360, 540, 600]
const alphaThreshold = 128
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const close = (x, y) => Number.isFinite(x) && Math.abs(x - y) <= 1e-4

// Coordinates on the UNTRIMMED source PNG, XYXY, upper bounds excluded.
// Left/right refer to screen faces. #2807 mirrors only the keep, so both its
// pairs intentionally use the higher source x for the screen-left sample.
const probes = [
  { type: 'main_city', part: 'keep', left: [309, 172, 355, 257], right: [281, 172, 303, 257] },
  { type: 'main_city', part: 'frontTower', left: [70, 275, 85, 366], right: [44, 275, 60, 366] },
  { type: 'barracks', part: 'barracks', left: [31, 138, 87, 168], right: [154, 139, 196, 175] },
  { type: 'warehouse', part: 'warehouse', left: [38, 121, 112, 147], right: [138, 138, 198, 154] },
  { type: 'academy', part: 'academy', left: [157, 92, 179, 137], right: [183, 92, 201, 137] },
  { type: 'farm', part: 'farm', left: [89, 148, 110, 182], right: [118, 147, 136, 178] },
]

// C187 fixed alpha masks allow the RGB material to change without re-sampling
// a different silhouette. Binary mask = one byte (0/1) per top-down texel.
const fixtures = {
  main_city: { grid: [3, 3], side: 512, foot: 487, sign: -1,
    mask: 'e5b717170d5561f496abf55e29e9a4c473473abd8c9e9a4c95438b3e3df3f125' },
  barracks: { grid: [0, 2], side: 256, foot: 212, sign: 1,
    mask: '122bf845da91f5cfcd87af4439e810115a9243f5236c8627ef57217cbcbb6c2b' },
  warehouse: { grid: [4, 1], side: 256, foot: 214, sign: 1,
    mask: 'c1feea663c97544f168c105375a7e933c071659f5e65905cce6c050b79065099' },
  academy: { grid: [0, 4], side: 256, foot: 235, sign: 1,
    mask: '716c0bfa9c7b6ee10d1b85a262d25ac4378909edf0b627221eafbf32d372a407' },
  farm: { grid: [0, 1], side: 256, foot: 214, sign: 1,
    mask: 'd5078b933069d0c2e9930b54de8da9ea0ffa7bc27f30edcf03afb109f6b5880d' },
}

const c187 = {
  360: { city: '27a4ced1cfe237503d5d9cb8b2bccd2e9d4e2e0c4cc8468e29886a079d3c5114',
    geometry: '7150ec1b4dc67ee8d537581ae7348695a3717863afca0956f85547f23cff4c7a' },
  540: { city: '194752d0300a88d93807b951e9186b06b6c0f713f1bba97baa93fed869897024',
    geometry: '77da221f117babf854dd269c1e51eb8b713d0361ec535298f4f5df9a333aa035' },
  600: { city: '0486cdd0f2a2f7b31853d01fff1775330b54995a513357f1a533f5f304dd6313',
    geometry: '8c0f00ddea39120312c46fa2d0ecf2e1b0ee0bdfc7652403a28dc2049d211e9b' },
}

function unique(list, what) {
  assert.equal(list.length, 1, 'Expected a single ' + what)
  return list[0]
}

function readSource(root, PNG, type) {
  const filename = 'building-' + type.replaceAll('_', '-') + '-v1.png'
  const path = join(root, 'client/assets/resources/ui/generated/buildings', filename)
  const source = readFileSync(path)
  const meta = JSON.parse(readFileSync(path + '.meta', 'utf8'))
  const frames = Object.values(meta.subMetas)
  const frame = unique(frames.filter(m => m.name === 'spriteFrame'), filename).userData
  const { side, mask } = fixtures[type]
  const image = PNG.sync.read(source)
  assert.deepEqual([image.width, image.height, image.data.length], [side, side, side * side * 4])
  assert.deepEqual([frame.rawWidth, frame.rawHeight, frame.rotated], [side, side, false])
  const alpha = Buffer.alloc(side * side)
  for (let i = 0; i < alpha.length; i++) alpha[i] = Number(image.data[4 * i + 3] >= alphaThreshold)
  assert.equal(sha256(alpha), mask, type + ' silhouette changed; the sampled faces must be reviewed')
  const info = { filename, imageId: meta.uuid, sha256: sha256(source), maskSha256: mask,
    crop: [frame.trimX, frame.trimY, frame.width, frame.height], offset: [frame.offsetX, frame.offsetY] }
  return { side, alpha, info }
}

function readCapture(root, height, PNG) {
  const folder = join(root, height + '-north-art')
  const geometry = readFileSync(join(folder, 'geometry.json'))
  const city = readFileSync(join(folder, 'city.png'))
  const data = JSON.parse(geometry.toString('utf8'))
  const image = PNG.sync.read(city)
  assert.deepEqual([image.width, image.height, image.data.length], [960, height, 960 * height * 4])
  for (const field of ['viewport', 'canvas', 'content']) assert.deepEqual(data[field], [960, height], field)
  assert.equal(data.dpr, 1)
  assert.equal(data.viewAdjusted, false)
  assert.equal(data.buildings.length, 15)
  assert.ok(close(data.zoom, height === 360 ? 0.6 : 0.95) && close(data.sceneScale, 0.96), 'Camera mismatch')
  return { data, image, height, sha256: { geometry: sha256(geometry), city: sha256(city) } }
}

function projection(data, type, source) {
  const row = unique(data.buildings.filter(b => b.type === type), type)
  const { grid, side, sign, foot } = fixtures[type]
  const node = 'Grid-' + (grid[1] * 6 + grid[0])
  assert.deepEqual(row.grid, grid)
  assert.equal(row.node, node)
  assert.equal(row.iconScaleX, sign, type + ' mirror mismatch')
  assert.ok(row.active === true && row.iconActive === true && row.texture === true, type + ' hidden')
  const frame = row.iconFrame
  assert.equal(frame.name, 'BuildingIcon')
  assert.equal(frame.parent, node)
  assert.deepEqual([frame.active, frame.loaded, frame.enabled, frame.opacity], [true, true, true, 255])
  assert.deepEqual([frame.angle, frame.trim, frame.rotated], [0, false, false])
  assert.deepEqual(frame.originalSize, [side, side])
  assert.deepEqual(frame.textureSize, [side, side])
  assert.equal(frame.imageId, source.info.imageId)
  assert.deepEqual(frame.crop, source.info.crop)
  assert.deepEqual(frame.offset, source.info.offset)
  const drawn = unique(data.drawFrames.filter(f => f.name === 'BuildingIcon' && f.parent === node), node + ' draw')
  assert.equal(drawn.imageId, frame.imageId)
  assert.equal(drawn.textureId, frame.textureId)
  const [ox, oy] = drawn.atlasOffset
  const [tx, ty, tw, th] = frame.crop
  assert.deepEqual(drawn.crop, [tx + ox, ty + oy, tw, th])
  assert.ok(tx + ox >= 0 && ty + oy >= 0 && tx + ox + tw <= drawn.textureSize[0]
    && ty + oy + th <= drawn.textureSize[1], type + ' invalid texture crop')
  assert.deepEqual(row.iconCorners, frame.corners)
  assert.equal(row.iconCorners.length, 4)
  const [[x, y], [right, top], [x2, bottom], [x3, y3]] = row.iconCorners
  const sx = (right - x) / side, sy = (bottom - y) / side
  assert.ok(close(top, y) && close(x2, right) && close(y3, bottom) && close(x3, x), 'Skewed quad')
  assert.ok(sy > 0 && close(sx * sign, sy), type + ' wrong orientation or scale')
  const expected = [Math.min(x, right), y, Math.abs(right - x), bottom - y]
  for (const bounds of [row.icon, frame.bounds]) {
    assert.ok(expected.every((v, i) => close(bounds[i], v)), type + ' icon bounds mismatch')
  }
  assert.ok(close(x + sx * side / 2, row.plateCenter[0]) && close(y + sy * foot, row.plateCenter[1]),
    type + ' icon not registered to foot')
  return { x, y, sx, sy, corners: row.iconCorners }
}

// For reversed x, low < center <= high, so a half-pixel on a boundary
// belongs to the same source texel as in the unmirrored case.
function sample(image, source, quad, box) {
  const [u0, v0, u1, v1] = box
  const { x, y, sx, sy } = quad
  const x0 = x + sx * u0, x1 = x + sx * u1
  const startX = sx > 0 ? Math.ceil(x0 - 0.5) : Math.floor(x1 + 0.5)
  const endX = sx > 0 ? Math.ceil(x1 - 0.5) : Math.floor(x0 + 0.5)
  const startY = Math.ceil(y + sy * v0 - 0.5)
  const endY = Math.ceil(y + sy * v1 - 0.5)
  assert.ok(startX >= 0 && startY >= 0 && endX <= image.width && endY <= image.height, 'Clipped sample')
  const values = []
  let excluded = 0
  for (let py = startY; py < endY; py++) {
    for (let px = startX; px < endX; px++) {
      const u = Math.floor((px + 0.5 - x) / sx)
      const v = Math.floor((py + 0.5 - y) / sy)
      assert.ok(u >= u0 && u < u1 && v >= v0 && v < v1, 'Sample outside source face')
      const pos = (py * image.width + px) * 4
      if (!source.alpha[v * source.side + u] || image.data[pos + 3] < alphaThreshold) {
        excluded++
        continue
      }
      values.push(0.2126 * image.data[pos] + 0.7152 * image.data[pos + 1] + 0.0722 * image.data[pos + 2])
    }
  }
  const count = values.length
  assert.ok(count > 0, 'No opaque pixels in sample')
  const mean = values.reduce((sum, value) => sum + value, 0) / count
  values.sort((a, b) => a - b)
  const median = (values[Math.floor(count / 2)] + values[Math.floor((count - 1) / 2)]) / 2
  return { source: box, pixels: [startX, startY, endX, endY], count, excluded, mean, median }
}

function measure(capture, assets) {
  const { data, height, image, sha256 } = capture
  const rows = probes.map(({ type, part, left, right }) => {
    const source = assets[type]
    const quad = projection(data, type, source)
    const L = sample(image, source, quad, left)
    const R = sample(image, source, quad, right)
    assert.ok(L.pixels[2] <= R.pixels[0], part + ' projected sides overlap or changed places')
    const delta = L.mean - R.mean
    return { type, part, iconCorners: quad.corners, left: L, right: R, delta, pass: delta > 0 }
  })
  return { height, sha256, rows, failed: rows.filter(r => !r.pass).map(r => r.part) }
}

function controls(root, assets, PNG) {
  const evidence = []
  for (const h of heights) {
    const capture = readCapture(root, h, PNG)
    assert.deepEqual(capture.sha256, c187[h], 'Expected original c187 city.png and geometry.json')
    const result = measure(capture, assets)
    assert.deepEqual(result.failed, ['keep', 'frontTower'], 'Expected both mirrored faces to fail at ' + h)
    evidence.push({ height: h, sha256: result.sha256, failed: result.failed, deltas: result.rows.map(r => r.delta) })
    const main = capture.data.buildings.find(b => b.type === 'main_city')
    const quad = projection(capture.data, 'main_city', assets.main_city)
    const transparent = { side: 512, alpha: Buffer.alloc(512 * 512) }
    assert.throws(() => sample(capture.image, transparent, quad, probes[0].left), /No opaque pixels/)
    main.iconScaleX = 1
    assert.throws(() => measure(capture, assets), /mirror mismatch/)
    main.iconScaleX = -1
    main.iconCorners[0][0] += 1
    assert.throws(() => measure(capture, assets), { code: 'ERR_ASSERTION' })
  }
  return { pass: true, negativeReceipts: evidence, rejectedPerView: ['emptyMask', 'mirrorOff', 'badCorner'] }
}

function main() {
  const args = process.argv.slice(2)
  assert.ok(args.length === 2 || (args.length === 4 && args[2] === '--self-test'),
    'Usage: node audit-light-2816.mjs <checkout> <capture-root> [--self-test <c187-root>]')
  const checkout = resolve(args[0]), root = resolve(args[1])
  const require = createRequire(join(checkout, 'package.json'))
  const { PNG } = require('playwright-core/lib/utilsBundle')
  const playwright = require('playwright-core/package.json').version
  const types = Object.keys(fixtures)
  const assets = Object.fromEntries(types.map(type => [type, readSource(checkout, PNG, type)]))
  const views = heights.map(h => measure(readCapture(root, h, PNG), assets))
  const failed = views.flatMap(view => view.failed.map(part => view.height + '/' + part))
  const selfTest = args[3] ? controls(resolve(args[3]), assets, PNG) : undefined
  const output = {
    checkout, root, node: process.version, playwright,
    method: 'Screen-left mean Y-prime > screen-right; 0.2126R+0.7152G+0.0722B on camera PNG bytes. '
      + 'Directional evidence on named faces only. XYXY half-open source and screen boxes, '
      + 'inverse sample at pixel center, source and screenshot alpha >= ' + alphaThreshold,
    assets: types.map(type => assets[type].info), views, selfTest,
    total: probes.length * views.length, failed, pass: failed.length === 0,
  }
  console.log(JSON.stringify(output, null, 2))
  process.exitCode = output.pass ? 0 : 1
}

try {
  main()
} catch (error) {
  console.error('[audit-light-2816] invalid input or failed control:', error.message)
  process.exitCode = 2
}
