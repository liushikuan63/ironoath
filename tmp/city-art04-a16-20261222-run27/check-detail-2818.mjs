// Node 20, repository root. Compare same-fixture Cocos frames at their native pixel size.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const require = createRequire(resolve('package.json'))
const { PNG } = require('./node_modules/playwright-core/lib/utilsBundle.js')
const [baseline, candidate, ...subset] = process.argv.slice(2)
const folders = [360, 540, 600].flatMap(h =>
  ['north-art', 'starter-art', 'mixed-wing', 'south-wing'].map(layout => h + '-' + layout))
const samples = {
  barracks: { bounds: [107, 162, 148, 196], strong: (r, g) => r > 100 && r - g > 55 },
  farm: { bounds: [143, 165, 219, 202], strong: (r, g, b) => r > 170 && r - b > 85 },
}
const sha = data => createHash('sha256').update(data).digest('hex')
const masks = {}
for (const type of Object.keys(samples)) {
  const bytes = readFileSync('client/assets/resources/ui/generated/buildings/building-' + type + '-v1.png')
  const image = PNG.sync.read(bytes)
  assert.deepEqual([image.width, image.height], [256, 256])
  masks[type] = { image, sha256: sha(bytes) }
}

function frame(root, name) {
  const read = file => readFileSync(join(root, name, file))
  const report = JSON.parse(read('report.actual.json'))
  const geometry = JSON.parse(read('geometry.json'))
  const png = read('city.png')
  const image = PNG.sync.read(png)
  assert.equal(sha(png), report.screenshot.sha256)
  assert.deepEqual([report.exit, geometry.viewAdjusted, geometry.dpr], [0, false, 1])
  assert.deepEqual([image.width, image.height], [960, Number.parseInt(name, 10)])
  assert.deepEqual(geometry.viewport, [image.width, image.height])
  return { image, geometry, fixture: report.sourceAudit.fixtureSha256, sha256: sha(png) }
}

function positions(g) {
  return [g.workOrigin, g.zoom, g.sceneScale, g.footprintRects, g.walls,
    g.buildings.map(b => [b.id, b.type, b.grid, b.level, b.iconCorners, b.plateCenter, b.plateHit,
      b.tile, b.towers, b.iconFrame?.textureId, b.iconFrame?.touches, b.drawOrder])]
}

function measure(folder) {
  assert.ok(folders.includes(folder))
  const old = frame(baseline, folder), current = frame(candidate, folder)
  assert.ok(old.fixture && old.fixture === current.fixture, folder)
  assert.deepEqual(positions(old.geometry), positions(current.geometry), folder)
  const details = current.geometry.buildings.filter(b => Object.hasOwn(samples, b.type)).map(b => {
    const [[x, y], [right]] = b.iconCorners
    assert.ok(b.iconActive && b.iconFrame.loaded && !b.iconFrame.trim)
    assert.deepEqual(b.iconFrame.originalSize, [256, 256])
    return { type: b.type, grid: b.grid, x, y, scale: (right - x) / 256, changed: 0, before: 0, after: 0 }
  })
  assert.deepEqual(details.map(b => b.type).sort(), folder.includes('starter') ? [] : ['barracks', 'farm'])
  const { width, data } = current.image, previous = old.image.data
  let outsidePeak = 0
  for (let i = 0; i < data.length; i += 4) {
    const delta = Math.max(Math.abs(data[i] - previous[i]), Math.abs(data[i + 1] - previous[i + 1]),
      Math.abs(data[i + 2] - previous[i + 2]), Math.abs(data[i + 3] - previous[i + 3]))
    if (delta <= 2) {
      outsidePeak = Math.max(outsidePeak, delta)
      continue
    }
    const x = i / 4 % width + 0.5, y = Math.floor(i / 4 / width) + 0.5
    const item = details.find(d => {
      const [left, top, right, bottom] = samples[d.type].bounds
      // Half a screen pixel allows a shared raster edge. The source alpha check is independent.
      return x >= d.x + left * d.scale - 0.5 && x <= d.x + right * d.scale + 0.5
        && y >= d.y + top * d.scale - 0.5 && y <= d.y + bottom * d.scale + 0.5
    })
    assert.ok(item, folder + ' unexpected change at ' + [x, y, delta])
    const u = Math.floor((x - item.x) / item.scale), v = Math.floor((y - item.y) / item.scale)
    assert.ok(masks[item.type].image.data[4 * (256 * v + u) + 3] >= 128, folder + ' transparent ' + [u, v])
    item.changed++
    const strong = samples[item.type].strong
    if (strong(previous[i], previous[i + 1], previous[i + 2])) item.before++
    if (strong(data[i], data[i + 1], data[i + 2])) item.after++
  }
  for (const item of details) {
    assert.ok(item.changed > 0 && item.after > item.before, folder + ' ' + JSON.stringify(item))
  }
  return { folder, fixture: old.fixture, before: old.sha256, after: current.sha256, outsidePeak, details }
}
const cases = (subset.length ? subset : folders).map(measure)
console.log(JSON.stringify({ masks: { barracks: masks.barracks.sha256, farm: masks.farm.sha256 }, cases }, null, 2))
