// Run from the project root with Node 20 and the Web Mobile capture directory as argument.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'

const dir = process.argv[2]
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

const frames = []
let control
for (const height of [360, 540, 600]) {
  for (const layout of ['north', 'south', 'mixed', 'partial']) {
    const id = height + '-' + layout
    const g = JSON.parse(readFileSync(join(dir, id + '-register', 'geometry.json'), 'utf8'))
    const [[left, top], [right], [, bottom]] = g.terrain
    const sx = (right - left) / 1536, sy = (bottom - top) / 1024
    assert.ok(sx > 0 && Math.abs(sy - sx) < 1e-6)
    const screen = (x, y) => [left + x * sx, top + y * sy]
    const source = (x, y) => [(x - left) / sx, (y - top) / sy]
    assert.ok(g.paving.active && g.paving.enabled)
    assert.deepEqual(g.paving.points.map(p => p.source), [[0,0],[1536,1024],[695,342],[843,346],[887,398],[943,388],[825,639],[762,639],[825,675]])
    const error = Math.max(...g.paving.points.map(p => {
      const [x, y] = screen(...p.source)
      return Math.hypot(x - p.screen[0], y - p.screen[1])
    }))
    assert.ok(error < 0.01, id)
    const boxes = g.buildings.flatMap(b => [[b.type + '.plate', b.plate], [b.type + '.icon', b.icon]])
    boxes.push(...g.hud.filter(([name, rect]) => rect && /Button$|^ResourcePlate|^NavBar$/.test(name)))
    assert.equal(g.buildings.length, layout === 'partial' ? 8 : 15)
    assert.deepEqual(g.walls.map(w => w.name).sort(), ['CityWallEast', 'CityWallWest'])
    if (id === '360-mixed') control = measureWall(oldWest(screen), boxes)
    const walls = g.walls.map(w => measureWall(w, boxes))
    const blocked = measurePaving(g, source)
    frames.push({ id, projectionError: round(error), walls, blocked })
  }
}
assert.equal(control.closest, 'siege_workshop.plate')
assert.ok(control.hits > 0 && control.screenGap < 0)
const violations = frames.filter(f => f.blocked.length || f.walls.some(w => w.hits || w.screenGap <= w.halfDiagonal))
const report = { alphaThreshold: 128, plateStepSourcePx: 0.25, control, frames }
writeFileSync(join(dir, 'paving-audit.json'), JSON.stringify(report, null, 2) + '\n')
console.log({ control, closest: frames.flatMap(f => f.walls).sort((a,b) => a.screenGap - b.screenGap)[0], frames: frames.length })
if (violations.length) {
  console.error(JSON.stringify(violations.map(f => [f.id, f.blocked, f.walls.filter(w => w.hits || w.screenGap <= w.halfDiagonal)])))
  process.exitCode = 1
}
