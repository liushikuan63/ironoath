// Run from the project root with Node 20 and the Web Mobile capture directory as argument.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

const dir = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const art = 'client/assets/resources/ui/generated'
const masks = new Map()
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  const files = readdirSync(join(art, 'buildings')).filter(file => file.endsWith('.png'))
  const entries = files.map(file => [file.slice(9, -7).replaceAll('-', '_'), 'buildings/' + file])
  entries.push(['gate', 'city/city-wall-band-v1.png'])
  for (const [key, file] of entries) {
    const png = readFileSync(join(art, file)).toString('base64')
    const mask = await page.evaluate(async data => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + data
      await img.decode()
      const canvas = document.createElement('canvas')
      const width = canvas.width = img.naturalWidth
      const height = canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const pixels = ctx.getImageData(0, 0, width, height).data
      const rows = []
      for (let y = 0; y < height; y++) {
        let start = -1
        for (let x = 0; x <= width; x++) {
          const visible = x < width && pixels[(y * width + x) * 4 + 3] >= 128
          if (visible && start < 0) start = x
          if (!visible && start >= 0) {
            rows.push([y, start, x])
            start = -1
          }
        }
      }
      return { width, height, rows }
    }, png)
    assert.ok(mask.rows.length, file)
    masks.set(key, mask)
  }
} finally {
  await browser.close()
}
assert.equal(masks.size, 16)
const gate = masks.get('gate')
assert.deepEqual([gate.width, gate.height], [768, 310])
const round = n => Number(n.toFixed(4))

function measureWall(wall, boxes) {
  const [left, top, width, height] = wall.crop
  assert.ok(wall.active && wall.loaded && wall.enabled)
  assert.ok(left >= 0 && top === 0 && left + width <= gate.width && height === gate.height)
  const [[x, y], [x1, y1], , [x2, y2]] = wall.corners
  const dx = (x1 - x) / width, dy = (y1 - y) / width
  const ex = (x2 - x) / height, ey = (y2 - y) / height
  const uncertainty = Math.hypot(dx, dy, ex, ey) / 2
  assert.ok(Math.abs(Math.hypot(dx, dy) / Math.hypot(ex, ey) - 1) < 0.01)
  const measurements = boxes.map(([label, [x0, y0, w, h]]) => {
    assert.ok([x0, y0, w, h].every(Number.isFinite) && w > 0 && h > 0)
    return { label, x0, y0, x1: x0 + w, y1: y0 + h, gap: Infinity, hits: 0 }
  })
  let samples = 0
  for (const [row, start, end] of gate.rows) {
    for (let col = Math.max(start, left); col < Math.min(end, left + width); col++) {
      const u = col + 0.5 - left, v = row + 0.5
      const px = x + u * dx + v * ex, py = y + u * dy + v * ey
      for (const m of measurements) {
        const gap = Math.max(m.x0 - px, px - m.x1, m.y0 - py, py - m.y1)
        m.gap = Math.min(m.gap, gap)
        if (gap < 0) m.hits++
      }
      samples++
    }
  }
  assert.ok(samples > 0)
  const { label, gap, hits } = measurements.sort((a, b) => a.gap - b.gap)[0]
  return { name: wall.name, samples, closest: label, screenGap: round(gap), hits, halfDiagonal: round(uncertainty) }
}

// Reconstruct the previous 72 x 42 west wall with its old 528 px crop in the same camera.
function oldWest(project) {
  const angle = 7 * Math.PI / 180
  const c = Math.cos(angle), s = Math.sin(angle)
  const corners = [[-36, -21], [36, -21], [36, 21], [-36, 21]].map(([u, v]) =>
    project((237 + u * c + v * s) * 1.536, 32 + (475 - u * s + v * c) * 1.536))
  return { name: 'oldWest', crop: [0, 0, 528, 310], active: true, enabled: true, loaded: true, corners }
}

// The castle stands on the upper landing. The ascending steps and plaza must stay open.
function pavingAt(x, y) {
  if (((x - 825) / 63) ** 2 + ((y - 639) / 36) ** 2 <= 1) return 'plaza'
  if (x < 643 || x > 956 || y < 317 || y > 405) return null
  for (let i = 0; i < 11; i++) {
    const u = x - (876 + i * 4.35), v = y - (341 + i * 5)
    const along = (9 * (u + 32) - 4 * (v - 5)) / 611
    const down = (11 * (u + 32) + 63 * (v - 5)) / 611
    if (along >= 0 && along <= 1 && down >= 0 && down <= 1) return 'steps'
  }
  if (y >= 317 && y <= 344 && x >= 645 && x <= 888) return 'landing'
  return null
}

function measurePaving(g, unproject) {
  const hits = []
  for (const b of g.buildings) {
    const mask = masks.get(b.type)
    const [ix, iy, iw, ih] = b.icon
    const [x, y] = unproject(ix, iy)
    const [right, bottom] = unproject(ix + iw, iy + ih)
    const dx = (right - x) / mask.width, dy = (bottom - y) / mask.height
    assert.ok(dx > 0 && dy > 0 && Number.isFinite(dx + dy))
    const area = new Map()
    if (right >= 643 && x <= 956 && y <= 675 && bottom >= 317) {
      for (const [row, start, end] of mask.rows) {
        for (let col = start; col < end; col++) {
          const surface = pavingAt(x + (col + 0.5) * dx, y + (row + 0.5) * dy)
          if (!surface || (surface === 'landing' && b.type === 'main_city')) continue
          area.set(surface, (area.get(surface) ?? 0) + 1)
        }
      }
    }
    if (area.size) hits.push([b.type, 'icon', Object.fromEntries(area)])
    const [px, py, pw, ph] = b.plate
    const [x0, y0] = unproject(px, py), [x1, y1] = unproject(px + pw, py + ph)
    const step = 0.25
    const surfaces = new Set()
    for (let v = y0; v <= y1 + step; v += step) {
      for (let u = x0; u <= x1 + step; u += step) {
        const surface = pavingAt(Math.min(x1, u), Math.min(y1, v))
        if (surface) surfaces.add(surface)
      }
    }
    if (surfaces.size) hits.push([b.type, 'plate', [...surfaces]])
  }
  return hits
}

const review = readFileSync(join(dir, 'render-review.mjs'), 'utf8')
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
// Sample in source space, never more than 0.25 px between samples. Rotate the segment into each wall's frame.
function nearest([cx,cy,width,height], degrees = 0) {
  const angle = degrees*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle)
  let best = { margin: Infinity }
  roads.forEach((line, index) => {
    const radius = index === 0 ? 32 : 7
    for (let j = 1; j < line.length; j++) {
      const [x,y] = line[j-1], dx = line[j][0]-x, dy = line[j][1]-y
      const n = Math.ceil(Math.hypot(dx,dy)*4)
      for (let k = 0; k <= n; k++) {
        const u=x+dx*k/n-cx, v=y+dy*k/n-cy
        const mx=Math.max(0,Math.abs(c*u+s*v)-width/2)
        const my=Math.max(0,Math.abs(c*v-s*u)-height/2)
        const margin = Math.hypot(mx,my)-radius
        if (margin < best.margin) best={margin,road:index,at:[round(u+cx),round(v+cy)]}
      }
    }
  })
  return {...best,margin:round(best.margin)}
}
const old = nearest([429*1.536,492*1.536+32,56*1.536,28*1.536])
assert.ok(old.margin<0)
const oldKeep = nearest([508*1.536,201*1.536+32,138*1.536,52*1.536])
const oldWall = nearest([413*1.536,496*1.536+32,80*1.536,32*1.536],8)
assert.ok(oldKeep.margin<0 && oldWall.margin<0)

function measureArt(id, terrain, building) {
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
  for (const [row, start, end] of mask.rows) {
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

function verifyLabels(id, g) {
  const [width, height] = g.canvas
  assert.equal(width, 960)
  let minName = Infinity
  let minLevel = Infinity
  assert.equal(g.captions.length, g.buildings.length)
  for (const c of g.captions) {
    const b = g.buildings.find(b => b.plate.every((x, k) => x === c.plate[k]))
    assert.ok(b, id + ' ' + c.name.text)
    assert.deepEqual([c.name.text, c.level.text], [b.name, b.level])
    assert.deepEqual(c.hit, c.plate)
    for (const font of [c.name, c.level]) {
      assert.equal(font.size, font.actual, id + ' SHRINK ' + font.text)
      assert.ok(Math.abs(font.pixels - font.actual * font.scale) < 1e-6)
      assert.ok(font.box[0] >= c.plate[0] - .002 && font.box[0] + font.box[2] <= c.plate[0] + c.plate[2] + .002)
    }
    assert.ok(c.name.box[0] + c.name.box[2] <= c.level.box[0])
    minName = Math.min(minName, c.name.pixels)
    minLevel = Math.min(minLevel, c.level.pixels)
  }
  assert.deepEqual(g.wings.map(w => w.side), ['West', 'East'])
  for (const wing of g.wings) {
    const west = wing.side === 'West'
    assert.ok(wing.active && wing.loaded)
    assert.deepEqual(wing.crop, west ? [208, 0, 208, 416] : [1296, 0, 240, 480])
    const [x, y, w, h] = wing.bounds
    assert.ok(y <= 0 && y + h >= height - .002)
    let edge = g.terrain[west ? 0 : 1][0]
    assert.ok(west ? x <= 0 && x + w >= edge : x <= edge && x + w >= 960)
    let last = 256
    assert.equal(wing.bands.length, 8)
    assert.equal(wing.bands[0].alpha, 255)
    for (const band of wing.bands) {
      const xs = band.corners.map(p => p[0])
      const near = west ? Math.max(...xs) : Math.min(...xs)
      assert.ok(band.mirrored && band.active && band.loaded && band.alpha < last && band.alpha > 0)
      assert.ok(Math.abs(edge - near) < .002)
      edge = west ? Math.min(...xs) : Math.max(...xs)
      last = band.alpha
    }
    assert.ok(last <= 16)
  }
  assert.ok(minName >= 9 && minLevel >= 8, id)
  if (height >= 540) assert.ok(minName >= 11 && minLevel >= 9.5, id)
  return { count: g.captions.length, name: round(minName), level: round(minLevel) }
}

function verifyRoads(id, g, source, controls) {
  const toRect = corners => {
    const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = corners.map(p => source(...p))
    const w = Math.hypot(bx-ax, by-ay), h = Math.hypot(dx-ax, dy-ay)
    assert.ok(w > 0 && h > 0 && Math.abs(ax+cx-bx-dx)+Math.abs(ay+cy-by-dy) < 1e-5)
    assert.ok(Math.abs((bx-ax)*(dx-ax)+(by-ay)*(dy-ay)) < 1e-5)
    return [[(ax+cx)/2, (ay+cy)/2, w, h], Math.atan2(by-ay, bx-ax)*180/Math.PI]
  }
  const margins = { foot: [], plate: [], wall: [] }
  assert.equal(g.footprintRects.length, 36)
  assert.equal(new Set(g.footprintRects.map(f => f.grid.join(','))).size, 36)
  for (const [kind, objects] of [['foot', g.footprintRects], ['wall', g.walls]]) {
    for (const object of objects) {
      const name = object.name ?? 'p' + object.grid[1] + object.grid[0]
      margins[kind].push({ name, ...nearest(...toRect(object.corners)) })
    }
  }
  for (const name of ['ReturnMainCityButton', 'ResourceToggleButton', 'CollectAllButton', 'TechOpenButton', 'NavBar']) {
    assert.ok(controls.some(([key]) => key === name), id + ' ' + name)
  }
  for (const b of g.buildings) {
    const [x, y, w, h] = b.plate
    const [x0, y0] = source(x, y), [x1, y1] = source(x + w, y + h)
    margins.plate.push({ name: b.type, ...nearest([(x0+x1)/2, (y0+y1)/2, x1-x0, y1-y0]) })
    for (const box of [b.plate, b.icon]) {
      const [left, top, width, height] = box
      assert.ok(left >= 0 && top >= 0 && width > 0 && height > 0 && left+width <= 960 && top+height <= g.canvas[1], id + ' ' + b.type)
      for (const [key, [u, v, a, z]] of controls) {
        const clear = left+width <= u || top+height <= v || u+a <= left || v+z <= top
        assert.ok(clear, id + ' ' + b.type + ' / ' + key)
      }
    }
  }
  const closest = {}
  for (const [key, group] of Object.entries(margins)) {
    closest[key] = group.sort((a, b) => a.margin - b.margin)[0]
    assert.ok(closest[key].margin >= 0.13, id + ' ' + JSON.stringify(closest[key]))
  }
  return closest
}

const frames = []
let control
const overview = JSON.parse(readFileSync(join(dir, 'overview-audit.json'), 'utf8'))
assert.equal(new Set(overview.frames.map(f => f.id)).size, 21)
for (const { id, clicks } of overview.frames) {
  const g = JSON.parse(readFileSync(join(dir, id + '-register', 'geometry.json'), 'utf8'))
  const [[left, top], [right], [, bottom]] = g.terrain
  const sx = (right - left) / 1536, sy = (bottom - top) / 1024
  assert.ok(sx > 0 && Math.abs(sy - sx) < 1e-6)
  const screen = (x, y) => [left + x * sx, top + y * sy]
  const source = (x, y) => [(x - left) / sx, (y - top) / sy]
  assert.equal(g.buildings.length * 2, clicks)
  assert.ok(g.paving.active && g.paving.enabled)
  assert.deepEqual(g.paving.points.map(p => p.source), [[0,0],[1536,1024],[695,342],[843,346],[887,398],[943,388],[825,639],[762,639],[825,675]])
  const error = Math.max(...g.paving.points.map(p => {
    const [x, y] = screen(...p.source)
    return Math.hypot(x - p.screen[0], y - p.screen[1])
  }))
  assert.ok(error < 0.01, id)
  const controls = g.hud.filter(([name, rect]) => rect && /Button$|^ResourcePlate|^NavBar$/.test(name))
  const boxes = g.buildings.flatMap(b => [[b.type + '.plate', b.plate], [b.type + '.icon', b.icon]])
  boxes.push(...controls)
  assert.deepEqual(g.walls.map(w => w.name).sort(), ['CityWallEast', 'CityWallWest'])
  if (id === '360-mixed') control = measureWall(oldWest(screen), boxes)
  const walls = g.walls.map(w => measureWall(w, boxes))
  const blocked = measurePaving(g, source)
  const labels = verifyLabels(id, g)
  const margins = verifyRoads(id, g, source, controls)
  const solid = g.buildings.map(b => measureArt(id, g.terrain, b))
  const intrusions = solid.filter(item => item.covered > 0)
  const sampled = solid.reduce((sum, item) => sum + item.area, 0)
  const maxHalfDiagonal = round(Math.max(...solid.map(item => item.error)))
  frames.push({ id, labels, projectionError: round(error), margins, walls, blocked, sampled, maxHalfDiagonal, intrusions })
}
assert.equal(control.closest, 'siege_workshop.plate')
assert.ok(control.hits > 0 && control.screenGap < 0)
const violations = frames.filter(f => f.intrusions.length || f.blocked.length || f.walls.some(w => w.hits || w.screenGap <= w.halfDiagonal))
const captions = frames.reduce((sum, f) => sum + f.labels.count, 0)
assert.equal(captions, 294)
const report = {
  units: 'source px for roads and paving, screen px for labels and wall clearance',
  roadRadii: [32, 7], maxSamplingError: 0.125, alphaThreshold: 128, plateStepSourcePx: 0.25,
  controls: { west: control, academy: old, keep: oldKeep, east: oldWall }, frames,
}
writeFileSync(join(dir, 'terrain-audit.json'), JSON.stringify(report, null, 2) + '\n')
console.log({ frames: frames.length, captions, violations: violations.map(f => f.id) })
assert.deepEqual(violations, [])
