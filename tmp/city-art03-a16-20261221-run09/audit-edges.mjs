// Node 20, from the project root. All points are browser pixels counted from the top left.
import assert from 'node:assert/strict'
import { checkGate } from './check-gate.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const dir = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const prior = join(dir, '..', 'city-art03-a16-20261221-run07')
const read = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'))
const digest = (...parts) => createHash('sha256').update(readFileSync(join(...parts))).digest('hex')
const heights = [360,361,390,444,462,463,480,483,484,540,600,641]
const reference = read(dir, '600-north-register', 'report.actual.json')
const baseline = read(prior, '600-north-register', 'report.actual.json')
assert.notEqual(reference.sourceAudit.primaryCityPanelViewSha256, baseline.sourceAudit.primaryCityPanelViewSha256)

function receipt(folder, old = false) {
  const report = read(dir, folder, 'report.actual.json')
  const source = old ? baseline : reference
  assert.equal(report.exit, old ? 1 : 0, folder)
  assert.equal(report.fixture.realBackendReached, false)
  assert.deepEqual(report.build, source.build)
  assert.deepEqual(report.cleanup, reference.cleanup)
  for (const key of ['failed','deniedWrites','blocked','pageErrors','consoleErrors']) assert.deepEqual(report[key], [])
  for (const key of Object.keys(source.sourceAudit).filter(k => k.endsWith('Sha256') && k !== 'fixtureSha256')) {
    assert.equal(report.sourceAudit[key], source.sourceAudit[key], folder + ' ' + key)
  }
  assert.equal(report.screenshot.sha256, digest(dir, folder, 'city.png'))
  const g = read(dir, folder, 'geometry.json')
  assert.deepEqual(g.canvas, [960, Number(folder.split('/').at(-1).split('-')[0])])
  assert.equal(g.buildings.length, 15)
  return g
}

// An axis-aligned rectangle touches a diamond exactly when its nearest point is inside it.
// Rotation receipts omit the keep's caption. Only the keep's fixed base is added to those rows.
function checkPlates(g, rows) {
  const boxes = new Map(g.footprintRects.map(f => [f.grid.join(), f.corners]))
  assert.equal(boxes.size, 36)
  const occupied = new Set(rows.map(b => b.grid.join()))
  assert.equal(occupied.size, rows.length)
  occupied.add('3,3')
  let hits = 0, min = Infinity
  for (const row of rows) {
    const [x, y, w, h] = row.plate
    assert.ok(w > 0 && h > 0)
    if (row.plateHit) assert.deepEqual(row.plateHit, row.plate)
    for (const grid of occupied) {
      if (row.grid.join() === grid) continue
      const [[l,t], , [r,b]] = boxes.get(grid)
      assert.ok(r > l && b > t)
      const cx = (l+r)/2, cy = (t+b)/2
      const dx = Math.max(x-cx, cx-x-w, 0)
      const dy = Math.max(y-cy, cy-y-h, 0)
      const distance = 2*dx/(r-l) + 2*dy/(b-t)
      min = Math.min(min, distance)
      if (distance <= 1) hits++
    }
  }
  assert.ok(Number.isFinite(min))
  return { hits, min }
}

function rotations(root) {
  let checks = 0, hits = 0, min = Infinity
  for (const height of heights) {
    const folder = height + '-north-swap'
    const g = read(root, folder, 'geometry.json')
    const rows = read(root, folder, 'placements.json')
    assert.equal(rows.length, 475)
    const rounds = Array.from({length:35}, () => [])
    for (const row of rows) rounds[row.round].push(row)
    for (const group of rounds) {
      assert.equal(group.filter(row => row.type !== 'wall').length, 13)
      const result = checkPlates(g, group)
      checks += group.length
      hits += result.hits
      min = Math.min(min, result.min)
    }
  }
  return { checks, hits, min }
}
const before = rotations(prior)
const after = rotations(dir)
assert.deepEqual([before.checks, before.hits, after.checks, after.hits], [5700, 462, 5700, 0])

function checkEvent(click, height) {
  assert.ok(click.preflight.clear && click.event.frame > click.preflight.frame)
  assert.equal(click.event.targets.length, 1)
  const {node, ui} = click.event.targets[0]
  assert.deepEqual(click.observed, [ui[0], height-ui[1]])
  assert.ok(click.observed.every((value,i) => Math.abs(value-click.point[i]) < 1))
  assert.equal(click.after.selectedId, click.expected)
  assert.equal(click.after.visible, Boolean(click.expected))
  assert.equal(click.after.buildMode, false)
  return node
}

function checkWallClicks(g, clicks, height) {
  const walls = new Map(g.walls.map(w => [w.name, w]))
  for (const side of ['West','East']) {
    const tower = 'CityWall' + side
    const wing = tower + 'Wing'
    const seam = walls.get(wing).corners[side === 'West' ? 1 : 0][0]
    const samples = clicks.filter(c => c.type === tower || c.type === wing)
    assert.deepEqual(samples.map(c => c.part), ['tower','wing','joint-2','joint0','joint2'])
    for (const c of samples) {
      assert.equal(c.expected, null)
      assert.equal(c.after.viewAdjusted, false)
      assert.equal(c.after.zoom, g.zoom)
      const [x, y] = c.observed
      const piece = g.walls.filter(w => {
        const [[l,t],,[r,b]] = w.corners
        return x >= l && x < r && y >= t && y < b
      })
      assert.equal(piece.length, 1)
      const [{ name, corners:[[l,t],,[r,b]], crop:[u,v,w,h] }] = piece
      if (c.part.startsWith('joint')) {
        assert.equal(x - Math.round(seam), Number(c.part.slice(5)))
        assert.equal(name, (x < seam) === (side === 'West') ? wing : tower)
      } else {
        assert.equal(name, c.type)
      }
      const column = Math.floor(u + w * (x-l)/(r-l))
      const row = Math.floor(v + h * (y-t)/(b-t))
      wallChecks.push({height, name, part:c.part, point:[x,y], texel:[column,row]})
    }
  }
}

const wallChecks = []
const samples = [], fixes = [], corners = [], cameras = []
for (const height of [360,600]) {
  for (const variant of ['default',12,26,30]) {
    const folder = height + '-north-edge-' + variant
    const g = receipt(folder)
    assert.equal(checkPlates(g, g.buildings).hits, 0)
    const clicks = read(dir, folder, 'clicks.json')
    assert.equal(clicks.length, variant === 'default' ? 19 : 6)
    checkGate(g.walls, folder)
    if (variant === 'default') checkWallClicks(g, clicks, height)
    for (const c of clicks) {
      assert.ok(c.ok && c.before === null)
      const node = checkEvent(c, height)
      if (c.expected) {
        const row = g.buildings.find(b => b.type === c.type)
        assert.equal(c.expected, row.id)
        assert.ok(c.after.title.startsWith(row.name))
        const index = row.grid[1]*6 + row.grid[0]
        assert.equal(node, (c.plates.length ? 'LabelAnchor-' : 'Grid-') + index)
        if (c.part === 'plate') assert.deepEqual(c.plates, [c.type])
        else assert.deepEqual(c.actualDiamonds, [c.type])
      } else {
        assert.deepEqual(c.plates, [])
        assert.deepEqual(c.actualDiamonds, [])
        if (c.part !== 'outside-diamond') assert.equal(node, 'CityStage')
        if (c.part.startsWith('upper-')) {
          const [x,y,w,h] = g.buildings.find(b => b.type === 'main_city').icon
          corners.push([(c.observed[0]-x)/w, (c.observed[1]-y)/h])
        }
      }
      samples.push({ folder, type:c.type, part:c.part, point:c.observed, node, selected:c.after.selectedId })
    }
    if (height === 360 && variant === 30 || height === 600 && variant === 26) {
      const oldFolder = '../city-art03-a16-20261221-run08/' + height + '-north-edge72-red-' + variant
      const old = receipt(oldFolder, true)
      assert.ok(checkPlates(old, old.buildings).hits > 0)
      for (const c of read(dir, oldFolder, 'clicks.json').filter(c => !c.ok)) {
        const match = clicks.find(n => n.type === c.type && n.part === c.part)
        assert.deepEqual(match.observed, c.observed)
        assert.equal(match.expected, c.expected)
        assert.notEqual(c.after.selectedId, c.expected)
        fixes.push({height, point:c.observed, before:c.event.targets[0].node, after:match.event.targets[0].node})
      }
    }
  }
  const folder = height + '-south-camera76'
  receipt(folder)
  const click = read(dir, folder, 'focused-click.json')
  const node = checkEvent(click, height)
  const frames = ['focused','visible'].map(phase => read(dir, folder, phase+'.json'))
  for (const g of frames) assert.equal(checkPlates(g, g.buildings).hits, 0)
  const [focused, visible] = frames
  assert.equal(focused.buildings.find(b => b.type === click.menu.start).id, click.selected)
  const row = visible.buildings.find(b => b.type === click.menu.end)
  assert.equal(row.id, click.expected)
  assert.equal(node, 'Grid-' + (row.grid[1]*6 + row.grid[0]))
  assert.deepEqual(click.observed, height === 360 ? [271,180] : [261,390])
  assert.equal(click.after.zoom, click.menu.zoom)
  assert.ok(click.after.viewAdjusted && click.point[1] < height-60)
  cameras.push({ height, ...click.menu, point:click.observed, node, selected:click.after.selectedId })
}
assert.equal(samples.length, 74)
assert.deepEqual(fixes.map(f => f.point), [[642,142], [647,192], [217,400]])
assert.equal(corners.length, 4)
const png = readFileSync('client/assets/resources/ui/generated/buildings/building-main-city-v1.png')
const browser = await chromium.launch({ headless:true })
try {
  const page = await browser.newPage()
  const alpha = await page.evaluate(async ({base64, corners}) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + base64
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img,0,0)
    return corners.map(([u,v]) => {
      if (!(u>=0 && u<1 && v>=0 && v<1)) throw Error('point outside keep')
      return ctx.getImageData(Math.floor(u*img.width), Math.floor(v*img.height),1,1).data[3]
    })
  }, {base64:png.toString('base64'), corners})
  assert.deepEqual(alpha, [0,0,0,0])
  assert.equal(wallChecks.length, 20)
  const wallPng = readFileSync('client/assets/resources/ui/generated/city/city-wall-band-v1.png')
  const wallAlpha = await page.evaluate(async ({ base64, positions }) => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + base64
    await img.decode()
    if (img.width !== 768 || img.height !== 310) throw Error('unexpected wall texture')
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img,0,0)
    return positions.map(([x,y]) => ctx.getImageData(x,y,1,1).data[3])
  }, {base64:wallPng.toString('base64'), positions:wallChecks.map(c => c.texel)})
  assert.ok(wallAlpha.every(a => a >= 128))
  const walls = wallChecks.map((row,i) => ({...row, alpha:wallAlpha[i]}))
  const audit = { before, after, fixes, transparentAlpha:alpha, cameras, walls, samples }
  writeFileSync(join(dir, 'edge-audit.json'), JSON.stringify(audit,null,2)+'\n')
  console.log({before, after, fixes, alpha, clicks:samples.length, cameras:cameras.length})
} finally {
  await browser.close()
}
