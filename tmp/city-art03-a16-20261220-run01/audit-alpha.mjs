import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const dir = path.resolve(process.argv[2])
const art = 'client/assets/resources/ui/generated/buildings'
const files = readdirSync(art).filter(file => file.endsWith('.png'))
assert.equal(files.length, 15)
const review = readFileSync(path.join(dir, 'render-review.mjs'), 'utf8')
const roads = JSON.parse(review.match(/const roads = (\[.*\])/)[1])
assert.equal(roads.length, 8)
const segments = roads.flatMap((road, index) => road.slice(1).map(([x, y], point) => {
  const [x0, y0] = road[point]
  const dx = x - x0
  const dy = y - y0
  const radius = index === 0 ? 32 : 7
  const lengthSquared = dx * dx + dy * dy
  assert.ok(Number.isFinite(lengthSquared) && lengthSquared > 0)
  return {
    x0, y0, dx, dy, radius, index, lengthSquared,
    minX: Math.min(x, x0) - radius, maxX: Math.max(x, x0) + radius,
    minY: Math.min(y, y0) - radius, maxY: Math.max(y, y0) + radius,
  }
}))

const browser = await chromium.launch({ headless: true })
const masks = new Map()
try {
  const page = await browser.newPage()
  for (const file of files) {
    const type = file.slice(9, -7).replaceAll('-', '_')
    const uri = 'data:image/png;base64,' + readFileSync(path.join(art, file)).toString('base64')
    const mask = await page.evaluate(async url => {
      const image = new Image()
      image.src = url
      await image.decode()
      const width = image.naturalWidth
      const height = image.naturalHeight
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      const data = context.getImageData(0, 0, width, height).data
      const runs = []
      for (let row = 0; row < height; row++) {
        let start = -1
        for (let column = 0; column <= width; column++) {
          const solid = column < width && data[(row * width + column) * 4 + 3] >= 128
          if (solid && start < 0) start = column
          if (!solid && start >= 0) {
            runs.push([row, start, column])
            start = -1
          }
        }
      }
      return { width, height, runs }
    }, uri)
    assert.ok(mask.runs.length, file)
    masks.set(type, mask)
  }
} finally {
  await browser.close()
}

function measure(id, terrain, building) {
  const [[tx, ty], [right], [, bottom]] = terrain
  const sx = 1536 / (right - tx)
  const sy = 1024 / (bottom - ty)
  const [left, top, width, height] = building.icon
  assert.ok([sx, sy, width, height].every(value => Number.isFinite(value) && value > 0), id)
  assert.ok([left, top].every(Number.isFinite), id)
  const mask = masks.get(building.type)
  assert.ok(mask, building.type)
  const x0 = (left - tx) * sx
  const y0 = (top - ty) * sy
  const px = width * sx / mask.width
  const py = height * sy / mask.height
  const nearby = segments.filter(segment => segment.minX <= x0 + width * sx && segment.maxX >= x0
    && segment.minY <= y0 + height * sy && segment.maxY >= y0)
  let area = 0
  let covered = 0
  let depth = 0
  const lanes = new Set()
  // The sprite uses an untrimmed frame. Project each opaque texel centre to the original terrain.
  for (const [row, start, end] of mask.runs) {
    const y = y0 + (row + 0.5) * py
    area += end - start
    for (let column = start; column < end; column++) {
      const x = x0 + (column + 0.5) * px
      let inside = false
      for (const segment of nearby) {
        if (x < segment.minX || x > segment.maxX || y < segment.minY || y > segment.maxY) continue
        const u = x - segment.x0
        const v = y - segment.y0
        const projection = (u * segment.dx + v * segment.dy) / segment.lengthSquared
        const t = Math.max(0, Math.min(1, projection))
        const intrusion = segment.radius - Math.hypot(u - t * segment.dx, v - t * segment.dy)
        if (intrusion > 0) {
          inside = true
          lanes.add(segment.index)
          depth = Math.max(depth, intrusion)
        }
      }
      if (inside) covered++
    }
  }
  return {
    id, anchor: 'p' + building.grid[1] + building.grid[0], type: building.type, name: building.name,
    lanes: [...lanes], covered, area, sourceArea: Number((covered * px * py).toFixed(2)),
    screenArea: Number((covered * width * height / mask.width / mask.height).toFixed(2)),
    pct: Number((100 * covered / area).toFixed(2)), depth: Number(depth.toFixed(3)), error: Math.hypot(px, py) / 2,
  }
}

const results = []
for (const height of [600, 540, 360]) {
  for (const layout of ['north', 'south', 'mixed', 'partial']) {
    const id = height + '-' + layout
    const geometry = JSON.parse(readFileSync(path.join(dir, id + '-register', 'geometry.json'), 'utf8'))
    assert.equal(geometry.buildings.length, layout === 'partial' ? 8 : 15, id)
    for (const building of geometry.buildings) results.push(measure(id, geometry.terrain, building))
  }
}
assert.equal(results.length, 159)
writeFileSync(path.join(dir, 'alpha-audit.json'), JSON.stringify(results, null, 2))
const failures = results.filter(row => row.covered > 0)
console.log('Road intrusions:', failures.length, '/', results.length)
if (failures.length) {
  console.table(failures.map(({ id, anchor, type, covered, depth }) => ({ id, anchor, type, covered, depth })))
  process.exitCode = 1
}
