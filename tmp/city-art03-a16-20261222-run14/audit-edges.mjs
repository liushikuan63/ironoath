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
// The historic run has no per-round keep data. The candidate records the keep separately.
function checkPlates(g, rows) {
  const boxes = new Map(g.footprintRects.map(f => [f.grid.join(), f.corners]))
  assert.equal(boxes.size, 36)
  const occupied = new Set(rows.map(b => b.grid.join()))
  assert.equal(occupied.size, rows.length)
  occupied.add('3,3')
  let hits = 0, min = Infinity
  for (const row of rows) {
    if (row.active === false) continue // A hidden anchor has no hit rectangle but its base is still occupied.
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
  let checks = 0, hits = 0, min = Infinity, keepChecks = 0
  for (const height of heights) {
    const folder = height + '-north-swap'
    const g = read(root, folder, 'geometry.json')
    const rows = read(root, folder, 'placements.json')
    assert.equal(rows.length, 475)
    const rounds = Array.from({length:35}, () => [])
    for (const row of rows) rounds[row.round].push(row)
    const keeps = root === dir ? read(root, folder, 'keeps.json') : null
    if (keeps) assert.equal(keeps.length, rounds.length)
    for (const [index, group] of rounds.entries()) {
      if (keeps) {
        const keep = keeps[index]
        const expected = g.buildings.find(b => b.type === 'main_city')
        assert.equal(keep.round, index)
        assert.ok(keep.active && keep.loaded && keep.untrimmed)
        assert.deepEqual([keep.type, keep.grid, keep.name, keep.level], ['main_city',[3,3],expected.name,expected.level])
        for (const key of ['plate','icon']) {
          assert.equal(keep[key].length, 4)
          assert.ok(keep[key].every((v,i) => Math.abs(v-expected[key][i]) < 0.001))
        }
        assert.equal(checkPlates(g, [...group,keep]).hits, 0)
        keepChecks++
      }
      assert.equal(group.filter(row => row.type !== 'wall').length, 13)
      const result = checkPlates(g, group)
      checks += group.length
      hits += result.hits
      min = Math.min(min, result.min)
    }
  }
  return { checks, hits, min, keepChecks }
}
const before = rotations(prior)
const after = rotations(dir)
assert.equal(after.keepChecks, 420)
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
    const pieces = [...g.walls, {name:tower+'Jamb',...walls.get(tower).jamb}, {name:tower+'Roof',...walls.get(tower).roof}]
    const samples = clicks.filter(c => c.type === tower || c.type === wing || c.type === tower+'Jamb' || c.type === tower+'Roof')
    assert.deepEqual(samples.map(c => c.part), ['tower','roof','jamb','wing','joint-2','joint0','joint2'])
    for (const c of samples) {
      assert.equal(c.expected, null)
      assert.equal(c.after.viewAdjusted, false)
      assert.equal(c.after.zoom, g.zoom)
      const [x, y] = c.observed
      const piece = pieces.filter(w => {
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

function intersects([x,y,w,h], [l,t,a,b]) {
  return Math.min(x+w-l, l+a-x, y+h-t, t+b-y) > 0.001
}

function checkCaptions(g, folder, adjusted) {
  checkGate(g.walls, folder)
  for (const wall of g.walls) assert.equal(wall.relief, !wall.name.endsWith('Wing'), folder)
  const controls = g.hud.filter(([key]) => /Button$|^ResourcePlate|^Header|^Queue|^NavBar/.test(key)
    || (adjusted && key === 'SelectionBar'))
  const bar = g.hud.find(([key]) => key === 'SelectionBar')[1]
  const active = g.buildings.filter(b => b.active)
  assert.ok(active.length > 0)
  for (const b of g.buildings) {
    if (adjusted) assert.deepEqual(b.visibility, Array(4).fill(b.active), folder + ' ' + b.name)
    else assert.ok(b.active && b.texture, folder + ' ' + b.name)
    if (!b.active) continue
    assert.deepEqual(b.plateHit, b.plate)
    for (const box of [b.plate,b.label,b.levelBox]) {
      assert.ok(box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)
      for (const [key,rect] of controls) assert.ok(!intersects(box,rect), folder + ' ' + b.name + ' ' + key)
      for (const other of active) if (b !== other) assert.ok(!intersects(box,other.plate), folder + ' ' + b.name + ' ' + other.name)
      // The main-city guide anchor can remain wholly outside the panned viewport.
      if (adjusted && box[1]+box[3] > 0) {
        assert.ok(box[1] >= 36 && box[1]+box[3] <= bar[1], folder + ' ' + b.name)
        assert.ok(box[0] >= 0 && box[0]+box[2] <= g.canvas[0], folder + ' ' + b.name)
      }
    }
  }
}

// Replay the short-screen pan in two independent cities. A base point must miss every label.
const nearby = []
for (const height of [360, 600]) {
 for (const part of ['base','plate']) {
  const folder = (height === 360 ? '360-south-five-' : '600-south-fit-') + part
  const initial = receipt(folder)
  const get = name => read(dir, folder, name + '.json')
  const types = ['barracks','siege_workshop','stable','hospital','archery_range','academy']
  const steps = get('touches')
  assert.deepEqual(steps.map(s => s.type), types)
  const focused = get('focused')
  const moved = height === 360 ? get('moved') : null
  const restored = height === 360 ? get('restored') : null
  if (height === 360) {
    const frames = ['focused','barracks','moved',...types.slice(1,5),'restored','academy']
    const tower = g => g.buildings.find(b => b.type === 'barracks')
    assert.ok(tower(focused).active && !tower(moved).active)
    const academy = g => g.buildings.find(b => b.type === 'academy')
    assert.deepEqual(tower(restored).plate, tower(focused).plate)
    assert.deepEqual(academy(restored).plate, academy(focused).plate)
    assert.ok(academy(focused).active && academy(restored).active)
    for (const phase of ['moved',...types.slice(1,5)]) {
      const b = academy(get(phase))
      assert.ok(b.texture && !b.active && b.visibility.every(v => !v), phase)
      const footY = 360 - b.world[1]
      const roofY = b.icon[1] + b.icon[3] * 14/256
      assert.ok(footY > 36 && footY-36 < (footY-roofY)/4, phase+' clipped academy')
    }
    for (const frame of frames) {
      const g = get(frame)
      assert.ok(g.viewAdjusted && g.zoom === 1.8)
      checkCaptions(g, folder+'/'+frame, true)
      if (tower(g).active) {
        const [x,y,w,h] = tower(g).plate
        const right = g.hud.find(([key]) => key === 'ResourcePlateRight')[1]
        assert.ok(x+w+2 <= right[0]+.001 && y >= 36 && y+h <= tower(g).icon[1]+tower(g).icon[3]*43/256)
      }
    }
  } else {
    for (const frame of ['focused', ...types]) {
      const view = get(frame)
      assert.equal(view.zoom, 1.5)
      assert.ok(view.viewAdjusted)
      assert.deepEqual(view.canvas, [960, height])
      checkCaptions(view, folder + '/' + frame, true)
    }
  }
  let prev = focused
  for (const step of steps) {
    if (moved && step.type === 'siege_workshop') prev = moved
    if (restored && step.type === 'academy') prev = restored
    const b = prev.buildings.find(b=>b.type === step.type)
    const [x,y] = step.point
    const hit = ([l,t,w,h]) => x>l && x<l+w && y>t && y<t+h
    assert.equal(step.prior,prev.selected)
    assert.notEqual(step.prior,b.id)
    assert.ok(b.active && step.part === part && step.expected === b.id)
    assert.deepEqual(step.plate,b.plate)
    assert.deepEqual(step.grid,b.grid)
    assert.deepEqual(prev.buildings.filter(r=>r.active && hit(r.plateHit)).map(r=>r.id), part==='base' ? [] : [b.id])
    if (part==='base') {
      const matches = prev.footprintRects.filter(({corners:[[l,t],,[r,d]]}) =>
        Math.abs(2*x-l-r)/(r-l) + Math.abs(2*y-t-d)/(d-t) < 1)
      assert.deepEqual(matches.map(row=>row.grid),[b.grid])
    }
    const node = (part==='base'?'Grid-':'LabelAnchor-')+(b.grid[0]+6*b.grid[1])
    assert.equal(step.event.length, 1)
    assert.equal(step.event[0].node, node)
    const [uiX, uiY] = step.event[0].ui
    assert.ok(Math.abs(uiX-x) < 1 && Math.abs(uiY-(height-y)) < 1)
    const after = get(step.type)
    assert.ok(after.selected===b.id && step.selected===b.id && after.title.startsWith(b.name))
    assert.ok(after.buildings.find(r=>r.id===b.id).active)
    nearby.push({height, part, point:[x,y], node, title:after.title})
    prev = after
  }
  const home = get('home')
  const keep = initial.buildings.find(b=>b.type==='main_city')
  assert.equal(home.selected, height === 360 ? focused.selected : keep.id)
  assert.ok(!home.viewAdjusted && home.zoom === initial.zoom)
  assert.ok(home.buildings.every(b=>b.active))
 }
}
assert.equal(nearby.length,24)

const overview = read(dir, 'overview-audit.json')
const folders = overview.frames.filter(f => !f.id.endsWith('-swap')).map(f => f.id + '-register')
folders.push(...heights.map(h => h + '-north-swap'))
assert.equal(new Set(folders).size, 35)
for (const folder of folders) checkCaptions(read(dir,folder,'geometry.json'), folder, false)

const wallChecks = []
const samples = [], fixes = [], corners = [], cameras = []
for (const height of [360,600]) {
  for (const variant of ['default',12,26,30]) {
    const folder = height + '-north-edge-' + variant
    const g = receipt(folder)
    assert.equal(checkPlates(g, g.buildings).hits, 0)
    const clicks = read(dir, folder, 'clicks.json')
    assert.equal(clicks.length, variant === 'default' ? 23 : 6)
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
  for (const part of ['base', 'plate']) {
    const folder = height + (part === 'base' ? '-south-camera76' : '-south-camera-plate')
    receipt(folder)
    const load = phase => read(dir, folder, phase + '.json')
    const click = load('focused-click')
    assert.equal(click.part, part)
    const node = checkEvent(click, height)
    const focused = load('focused')
    const visible = load('visible')
    const refreshed = load('refreshed')
    const selected = load('focused-selected')
    assert.ok(refreshed.second > visible.second)
    assert.deepEqual({ ...refreshed, second: visible.second }, visible)
    const source = focused.buildings.find(b => b.type === click.menu.start)
    const row = visible.buildings.find(b => b.type === click.menu.end)
    assert.equal(source.id, click.selected)
    assert.equal(focused.selected, source.id)
    assert.equal(visible.selected, source.id)
    assert.ok(row.active && row.id === click.expected)
    assert.equal(selected.selected, row.id)
    assert.equal(selected.title, click.after.title)
    assert.ok(selected.title.startsWith(row.name) && selected.buildings.find(b => b.id === row.id).active)
    const plate = part === 'plate'
    assert.equal(node, (plate ? 'LabelAnchor-' : 'Grid-') + (row.grid[1] * 6 + row.grid[0]))
    const points = height === 360 ? [[271,161],[271,180]] : [[261,390],[261,416]]
    assert.deepEqual(click.observed, points[plate ? 1 : 0])
    assert.equal(click.after.zoom, click.menu.zoom)
    assert.ok(click.after.viewAdjusted && click.point[1] < height - 152)
    const [x,y] = click.observed
    const hit = ([l,t,w,h]) => x > l && x < l + w && y > t && y < t + h
    assert.deepEqual(visible.buildings.filter(b => b.active && hit(b.plateHit)).map(b => b.id), plate ? [row.id] : [])
    if (!plate) {
      const [[l,t],,[r,b]] = visible.footprintRects.find(f => f.grid.join() === row.grid.join()).corners
      assert.ok(Math.abs(2*x-l-r)/(r-l) + Math.abs(2*y-t-b)/(b-t) < 1)
    }
    const frames = [focused, visible, selected]
    assert.equal(visible.buildings.find(b => b.type === 'drill_ground').active, false)
    if (height === 360) {
      assert.deepEqual(click.menu.focus, [150,65])
      const academy = g => g.buildings.find(b => b.type === 'academy')
      assert.ok(academy(focused).active)
      for (const phase of [visible,refreshed,selected]) assert.ok(!academy(phase).active)
      assert.equal(click.menu.zoom, 1.8)
      assert.equal(focused.buildings.find(b => b.id === row.id).active, false)
      const resource = focused.hud.find(([name]) => name === 'ResourcePlate')[1]
      for (const rect of [source.plate, source.label, source.levelBox]) assert.ok(rect[1] >= resource[1] + resource[3] + 8)
      for (const g of [visible, selected]) {
        for (const type of ['siege_workshop','stable','archery_range','hospital']) {
          const house = g.buildings.find(b => b.type === type)
          assert.ok(house.active && house.fs === 18, type)
          const [left,top,width,size] = house.icon
          const [px,py,pw] = house.plate
          assert.ok(px + pw <= left || px >= left + width || py >= top + 0.70 * size, type + ' facade')
        }
      }
    } else {
      assert.deepEqual(click.menu.focus, [0,36])
      assert.equal(click.menu.zoom, 1.5)
      const returned = load('returned')
      const reselected = load('reselected')
      const drill = returned.buildings.find(b => b.type === 'drill_ground')
      assert.equal(returned.selected, row.id)
      assert.ok(drill.active && reselected.selected.selected === drill.id)
      assert.deepEqual(reselected.targets.map(t => t.node), ['LabelAnchor-' + (drill.grid[1] * 6 + drill.grid[0])])
      const [u,v] = reselected.targets[0].ui
      const [l,t,w,h] = drill.plateHit
      assert.ok(u > l && u < l+w && height-v > t && height-v < t+h)
      frames.push(returned, reselected.selected)
    }
    for (const g of frames) {
      assert.ok(g.viewAdjusted && g.zoom === click.menu.zoom)
      assert.equal(checkPlates(g, g.buildings).hits, 0, folder)
      checkCaptions(g, folder, true)
    }
    cameras.push({height, ...click.menu, part, point:click.observed, node, selected:click.after.selectedId,
      frames:frames.length, refreshSeconds:refreshed.second-visible.second, restoredDrill:height === 600})
  }
}
assert.equal(cameras.length, 4)
assert.equal(samples.length, 82)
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
  assert.equal(wallChecks.length, 28)
  const walls = []
  for (const [roof, file, width, height] of [[false, 'city/city-wall-band-v1.png', 768, 310],
      [true, 'map/map-alliance-building-v1.png', 128, 128]]) {
    const points = wallChecks.filter(c => (c.part === 'roof') === roof)
    assert.equal(points.length, roof ? 4 : 24)
    const base64 = readFileSync(join('client/assets/resources/ui/generated',file)).toString('base64')
    const alphas = await page.evaluate(async ({ base64, positions, width, height }) => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + base64
      await img.decode()
      if (img.width !== width || img.height !== height) throw Error('unexpected texture dimensions')
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img,0,0)
      return positions.map(([x,y]) => ctx.getImageData(x,y,1,1).data[3])
    }, {base64, positions:points.map(c => c.texel), width, height})
    assert.ok(alphas.every(a => a >= 128))
    for (const [i,row] of points.entries()) walls.push({...row, alpha:alphas[i]})
  }
  const audit = { frames: folders.length, before, after, fixes, transparentAlpha:alpha, cameras, walls, samples, nearby }
  writeFileSync(join(dir, 'edge-audit.json'), JSON.stringify(audit,null,2)+'\n')
  console.log({before, after, fixes, alpha, clicks:samples.length, cameras:cameras.length})
} finally {
  await browser.close()
}
