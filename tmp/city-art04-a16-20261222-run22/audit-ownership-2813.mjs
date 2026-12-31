#!/usr/bin/env node
// Node 20. Input is run18-compatible full/, including all nine initial snapshot JSONs.
// Report on stdout only. Exit 0 = pass, 1 = geometric failure, 2 = bad input.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const heights = [360, 540, 600]
const layouts = ['north', 'mixed', 'south']
const targets = ['wall', 'siege_workshop']
const epsilon = 1e-6
const snapshotName = 'city-occlusion-initial-snapshot.json'

// CitySceneAnchors.ts REFERENCE_ROADS. Image coordinates, radii include the 1px border.
const roads = [
  [33, [[880, 342], [916, 391], [969, 438], [978, 462], [949, 495], [870, 537], [813, 575], [796, 607],
    [799, 644], [778, 667], [696, 702], [542, 770], [439, 817], [304, 852], [171, 900], [95, 948]]],
  [8, [[225, 331], [348, 337], [429, 354], [484, 382], [531, 429], [587, 451], [773, 494], [900, 510]]],
  [8, [[103, 535], [254, 511], [354, 473], [530, 430]]],
  [8, [[254, 511], [311, 545], [401, 585], [525, 623], [639, 632], [747, 667]]],
  [8, [[801, 625], [880, 640], [1038, 679], [1131, 685], [1233, 715], [1390, 759]]],
  [8, [[947, 413], [1031, 389], [1143, 370], [1199, 325]]],
  [8, [[984, 454], [1130, 469], [1323, 501], [1392, 515]]],
  [8, [[430, 354], [482, 334], [547, 301]]],
].flatMap(([radius, points]) => points.slice(1).map(([x, y], index) => {
  const [x0, y0] = points[index]
  return { x0, y0, x, y, radius }
}))
assert.equal(roads.length, 43)

// run18 default fixtures, gridX then gridY. Columns are north / mixed / south.
const cells = {
  main_city: ['33', '33', '33'],
  barracks: ['02', '45', '53'],
  warehouse: ['41', '25', '14'],
  farm: ['01', '44', '54'],
  lumber_camp: ['20', '30', '35'],
  archery_range: ['42', '31', '52'],
  quarry: ['40', '50', '15'],
  stable: ['22', '11', '13'],
  iron_mine: ['21', '05', '34'],
  academy: ['04', '43', '31'],
  hospital: ['43', '13', '51'],
  drill_ground: ['23', '32', '12'],
  siege_workshop: ['03', '12', '32'],
  wall: ['00', '10', '55'],
  embassy: ['24', '24', '11'],
}
// CitySceneAnchors.ts TABLE and gate, independently checked against run16 footprintRects.
// The old JSON contains foot centres but omits the footprint dimensions.
const plots = {
  '01': [116, 236, 58, 28], '02': [372, 232, 60, 30], '03': [272, 424, 58, 28],
  '04': [452, 370, 56, 28], '05': [107, 297, 54, 28], '11': [200, 268, 58, 28],
  '12': [103, 380, 60, 30], '13': [434, 340.75, 58, 28], '14': [195, 392, 56, 28],
  '15': [112, 264, 54, 28], '20': [262, 250.5, 56, 28], '21': [162, 364, 56, 28],
  '22': [284, 336, 60, 30], '23': [814, 380, 56, 28], '24': [614, 512, 58, 28],
  '25': [212, 420, 54, 28], '30': [838, 502, 56, 28], '31': [782, 264, 60, 30],
  '32': [348, 347, 58, 28], '33': [520, 193, 60, 30], '34': [874, 356, 56, 28],
  '35': [510, 510, 64, 30], '40': [730, 332, 58, 28], '41': [804, 235, 58, 28],
  '42': [888, 284, 60, 30], '43': [642, 372, 58, 28], '44': [886, 384, 58, 28],
  '45': [730, 388, 56, 28], '50': [700, 490, 56, 28], '51': [700, 360, 58, 28],
  '52': [790, 351.5, 58, 28], '53': [866, 252, 56, 28], '54': [642, 476, 56, 28],
  'gate': [321, 495.5, 60, 24],
}

function close(a, b) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < epsilon
}

function rect(x, y, w, h) {
  assert.ok([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0, 'Invalid rectangle')
  return { x, y, w, h, right: x + w, bottom: y + h, cx: x + w / 2, cy: y + h / 2 }
}

function corners(points, mirror = false) {
  assert.equal(points.length, 4)
  const [a, b, c, d] = points
  assert.ok(points.every(p => Number.isFinite(p.roundTripDrift) && Math.abs(p.roundTripDrift) < epsilon))
  assert.ok(close(a.y, b.y) && close(c.y, d.y) && close(a.x, d.x) && close(b.x, c.x), 'Bad corner order')
  assert.equal(b.x < a.x, mirror, 'Unexpected mirror')
  return rect(Math.min(a.x, b.x), a.y, Math.abs(b.x - a.x), d.y - a.y)
}

function sameBox(a, b, label) {
  assert.ok(['x', 'y', 'w', 'h'].every(k => close(a[k], b[k])), label + ' geometry mismatch')
}

function gap(a, b) {
  return Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom, a.y - b.bottom)
}

function distance(a, b) {
  return Math.hypot(Math.max(0, b.x - a.right, a.x - b.right), Math.max(0, b.y - a.bottom, a.y - b.bottom))
}

function diamondDistance(box, base) {
  return Math.max(0, Math.abs(box.cx - base.cx) - box.w / 2) / (base.w / 2)
    + Math.max(0, Math.abs(box.cy - base.cy) - box.h / 2) / (base.h / 2)
}

// The signed separating-axis margin matches coversReferenceRoad, including end caps.
// A positive margin separates the box. Tangency at zero counts as blocked.
function roadMargin(box, { x0, y0, x, y, radius }) {
  const dx = x - x0, dy = y - y0
  const normal = Math.abs((box.cx - x0) * dy - (box.cy - y0) * dx)
  const support = (box.w * Math.abs(dy) + box.h * Math.abs(dx)) / 2
  return Math.max(Math.min(x, x0) - box.right, box.x - Math.max(x, x0),
    Math.min(y, y0) - box.bottom, box.y - Math.max(y, y0),
    (normal - support) / Math.hypot(dx, dy)) - radius
}

function plazaDistance(box) {
  return Math.hypot(Math.max(0, Math.abs(box.cx - 825) - box.w / 2) / 64,
    Math.max(0, Math.abs(box.cy - 639) - box.h / 2) / 37)
}

function roadCheck(box, view) {
  const k = view.scale / 1.536
  const image = rect(768 + (box.x - view.x) / k, 512 + (box.y - view.y) / k, box.w / k, box.h / k)
  const margins = roads.map(road => roadMargin(image, road))
  const margin = Math.min(...margins)
  return { road: roads[margins.indexOf(margin)], marginPx: margin * k, plazaRatio: plazaDistance(image) }
}

// projectNameplateBounds additionally reserves the left pause mark and progress bar.
function protect(plate, unit) {
  return rect(plate.x - 8 * unit, plate.y - 2.5 * unit, plate.w + 8 * unit, plate.h + 6.5 * unit)
}

function readPlate(row, view) {
  const { unit, height } = view
  assert.ok(row.labelsVisible === true && row.labelActive.length === 4 && row.labelActive.every(b => b === true))
  assert.deepEqual(row.texts, [row.level, row.name])
  assert.equal(row.labelCorners.length, 3)
  const [plate, name, level] = row.labelCorners.map(points => corners(points))
  const compact = height === 360
  const levelWidth = compact ? 32 : 30
  const slot = levelWidth + (compact ? 4 : 5)
  const letters = Math.max(2, Math.min(4, row.name.length))
  const width = Math.max(row.configId === 'main_city' ? 96 : 0, letters * (compact ? 18 : 14) + 5 + slot)
  sameBox(plate, rect(plate.x, plate.y, width * unit, 22 * unit), row.configId)
  sameBox(name, rect(plate.x + 1.5 * unit, plate.y - 2.5 * unit,
    (width - slot - 3) * unit, 27 * unit), row.configId + ' name')
  sameBox(level, rect(plate.right - (slot + levelWidth) * unit / 2, plate.y - 2.5 * unit,
    levelWidth * unit, 27 * unit), row.configId + ' level')
  return plate
}
// Workshop and neighbouring buildings use the actual imported frame rectangle,
// projected through the untrimmed sprite. This is a rectangle, not a pixel mask.
function readIcon(row, base, view) {
  const main = row.configId === 'main_city'
  const box = corners(row.screenCorners, main)
  const size = row.contentSize
  assert.ok(row.trim === false && row.spriteAlpha === 255 && row.rotated === false)
  assert.deepEqual(row.scale, [main ? -1 : 1, 1])
  assert.deepEqual(row.local, [0, 0])
  assert.ok(close(size.anchorX, 0.5) && close(size.height, size.width))
  const side = size.width * view.zoom
  sameBox(box, rect(base.cx - side / 2, base.cy - side * (1 - size.anchorY), side, side), row.configId)
  const { x, y, width, height } = row.frameRect
  const sizePx = main ? 512 : 256
  assert.deepEqual(row.originalSize, { width: sizePx, height: sizePx })
  assert.ok(x >= 0 && y >= 0 && x + width <= sizePx && y + height <= sizePx)
  if (row.configId === 'siege_workshop') {
    assert.deepEqual([x, y, width, height], [10, 38, 241, 185])
    assert.ok(close(size.anchorY, 36 / 256))
  }
  const k = side / sizePx
  const body = rect(box.x + (main ? sizePx - x - width : x) * k, box.y + y * k, width * k, height * k)
  return { icon: box, body }
}

function readTowers(row, view) {
  assert.equal(row.parts.length, 2)
  return [[245.32, 452.75, 84, 149, 0.27], [374, 494.75, 112, 161, 0.25]]
    .map(([x, y, width, height, ratio], i) => {
      const part = row.parts[i]
      assert.equal(part.name, i === 0 ? 'GateTowerWest' : 'GateTowerEast')
      assert.ok(part.drawable === true && part.spriteAlpha === 255 && part.trim === true)
      assert.deepEqual(part.scale, [1, 1])
      assert.deepEqual(part.frameRect, { x: i === 0 ? 20 : 138, y: i === 0 ? 37 : 55, width, height })
      const box = corners(part.screenCorners)
      sameBox(box, rect(view.x + (x - 500) * view.scale, view.y + (y - 312.5) * view.scale,
        width * ratio * view.scale, height * ratio * view.scale), part.name)
      return box
    })
}

// GATE_BOUNDS also contains two jambs, both wall bands and both outer wings.
function gateBoxes(view, towers) {
  const result = { west: towers[0], east: towers[1] }
  const unit = 41 / 310
  const parts = {
    westWall: [234.5, 472.75, 480 * unit, 41], eastWall: [406.25, 514.5, 464 * unit, 41],
    westWing: [234.5 - 360 * unit, 472.75, 240 * unit, 41],
    eastWing: [406.25 + 292 * unit, 514.5, 120 * unit, 41],
    westJamb: [273.5, 479.5, 15, 15], eastJamb: [368.5, 511.5, 15, 17],
  }
  for (const [key, [x, y, w, h]] of Object.entries(parts)) {
    result[key] = rect(view.x + (x - 500 - w / 2) * view.scale,
      view.y + (y - 312.5 - h / 2) * view.scale, w * view.scale, h * view.scale)
  }
  return result
}

// run16 camera-matched geometry.json HUD baseline. Full snapshots do not capture
// HUD geometry. If the producer supplies HUD tuples, require all named controls.
function hudBoxes(height, hud) {
  const small = height === 360
  const controls = {
    CollectAllButton: small ? [574, 0, 132, 34] : [834, 0, 96, 34],
    TechOpenButton: [12, height - 186, small ? 132 : 96, 34],
    ZoomOutButton: [890, height - 112, 40, 34], ZoomInButton: [890, height - 150, 40, 34],
    ResourcePlate: small ? [12, 34, 122, 93] : [14, 34, 342, height === 600 ? 64 : 29],
    ResourceToggleButton: [272, 4, 80, 28], ReturnMainCityButton: [360, 4, 80, 28],
    NavBar: [30, height - 60, 900, 52],
  }
  if (height !== 600) controls.ResourcePlateRight = small ? [826, 34, 122, 93] : [604, 34, 342, 29]
  const source = hud === undefined ? controls : Object.fromEntries(hud)
  return Object.fromEntries(Object.keys(controls).map(k => [k, rect(...source[k])]))
}

function readScene(snapshot, height, layout) {
  const { canvas, content, sceneScale, zoom, stagePosition, terrain, buildings, tiles, built } = snapshot
  assert.equal(snapshot.phase, 'initial')
  assert.equal(snapshot.layout, layout)
  assert.equal(snapshot.metadata.layout, layout)
  assert.equal(snapshot.referenceStage, true)
  assert.equal(snapshot.viewAdjusted, false)
  assert.deepEqual(snapshot.geometryErrors, [])
  assert.deepEqual(snapshot.identityErrors, [])
  assert.deepEqual([canvas.left, canvas.top, canvas.width, canvas.height], [0, 0, 960, height])
  assert.deepEqual([content.width, content.height], [960, height])
  assert.ok(close(sceneScale, 0.96) && close(terrain[0], 960) && close(terrain[1], 640))
  assert.ok(close(zoom, height === 360 ? 0.6 : 0.95) && close(snapshot.zoomY, zoom))
  assert.ok(close(stagePosition[0], 0) && close(stagePosition[1], { 360: 12, 540: 13, 600: 0 }[height]))
  const view = { height, zoom, x: 480, y: height / 2 - stagePosition[1], scale: sceneScale * zoom, unit: zoom * 5 / 6 }
  assert.equal(tiles.length, 36)
  assert.equal(new Set(tiles.map(t => t.tile)).size, 36)
  assert.equal(tiles.filter(t => t.configId).length, 15)
  assert.equal(buildings.length, 15)
  assert.equal(built.length, 15)
  assert.equal(new Set(built.map(t => t.id)).size, 15)
  const items = {}
  for (const [key, choices] of Object.entries(cells)) {
    const row = buildings.find(b => b.configId === key)
    assert.ok(row, 'Missing building ' + key)
    const cell = choices[layouts.indexOf(layout)]
    const [gx, gy] = cell.split('').map(Number)
    assert.deepEqual([row.gridX, row.gridY, row.tile], [gx, gy, 'Grid-' + (gy * 6 + gx)])
    assert.deepEqual(row, tiles.find(t => t.tile === row.tile), key + ' tile mismatch')
    const record = built.find(t => t.configId === key)
    assert.deepEqual([row.id, row.gridX, row.gridY, row.level, row.name],
      [record.id, record.gridX, record.gridY, record.level + '级', record.name])
    assert.equal(row.expectedFrame, 'building-' + key.replaceAll('_', '-') + '-v1')
    assert.equal(row.expectedFrame, row.frameName)
    if (key === 'wall') assert.equal(row.name, '城墙')
    if (key === 'siege_workshop') assert.equal(row.name, '攻城工坊')
    assert.equal(row.drawable, true)
    assert.equal(row.hasGate, key === 'wall')
    assert.equal(row.iconActive, key !== 'wall')
    const [x, y, width, height] = plots[key === 'wall' ? 'gate' : cell]
    assert.ok(close(row.plate.x, (x - 500) * sceneScale) && close(row.plate.y, (312.5 - y) * sceneScale))
    assert.ok(close(row.plate.depth, y) && close(row.actualPosition.x, row.plate.x) && close(row.actualPosition.y, row.plate.y))
    const base = rect(view.x + row.plate.x * zoom - width * view.scale / 2,
      view.y - row.plate.y * zoom - height * view.scale / 2, width * view.scale, height * view.scale)
    if (snapshot.footprintRects !== undefined) {
      const measured = snapshot.footprintRects.find(f => f.grid[0] === gx && f.grid[1] === gy)
      const [[left, top], , [right, bottom]] = measured.corners
      sameBox(base, rect(left, top, right - left, bottom - top), key + ' footprint')
    }
    const plate = readPlate(row, view)
    const art = key === 'wall' ? { towers: readTowers(row, view) } : readIcon(row, base, view)
    items[key] = { base, plate, ...art }
  }
  return { view, layout, items, gates: gateBoxes(view, items.wall.towers), hud: hudBoxes(view.height, snapshot.hud),
    hudSource: snapshot.hud === undefined ? 'run16-camera-baseline' : 'snapshot',
    footprintSource: snapshot.footprintRects === undefined ? 'fixed-grid-with-measured-centres' : 'snapshot-verified' }
}

function nearest(p, candidates, measure) {
  const entries = Object.entries(candidates).map(([key, box]) => ({ key, value: measure(p, box) }))
  const first = entries.sort((a, b) => a.value - b.value)[0]
  assert.ok(first && Number.isFinite(first.value), 'Missing or invalid neighbour')
  return first
}

function inspect(scene, key) {
  const { view, layout, items, gates, hud } = scene
  const { west, east } = gates
  const { plate, base } = items[key]
  const guard = protect(plate, view.unit)
  const shop = items.siege_workshop.body
  const isWall = key === 'wall'
  const labels = {}, bases = {}, bodies = {}
  for (const [name, item] of Object.entries(items)) {
    if (key === name) continue
    labels[name] = protect(item.plate, view.unit)
    bases[name] = item.base
    if (item.body) bodies[name] = item.body
  }
  const errors = []
  function check(condition, code) {
    if (!condition) errors.push(key + '.' + code)
  }
  const towerGap = Math.min(gap(plate, west), gap(plate, east))
  const shopGap = gap(plate, shop)
  const ownershipMargin = isWall ? shopGap - towerGap : towerGap - shopGap
  const ownGap = isWall ? towerGap : shopGap
  const otherBody = nearest(plate, bodies, gap)
  const gateGap = nearest(plate, gates, gap)
  const diamond = nearest(plate, bases, diamondDistance)
  const guardVsPlate = nearest(guard, labels, gap)
  const guardVsHud = nearest(guard, hud, gap)
  const road = roadCheck(plate, view)
  check(ownershipMargin > epsilon, 'ownership')
  check(otherBody.value > ownGap + epsilon, 'closerToOtherBuilding')
  check(gateGap.value >= 2 - epsilon, 'gateClearance')
  check(diamond.value > 1 + epsilon, 'base')
  check(guardVsPlate.value >= 4 - epsilon, 'guardVsPlate')
  check(guardVsHud.value >= 4 - epsilon, 'guardVsHud')
  check(guard.x >= 0 && guard.y >= 0 && guard.right <= 960 && guard.bottom <= view.height, 'viewport')
  check(road.marginPx > epsilon, 'road')
  check(road.plazaRatio > 1 + epsilon, 'plaza')
  const pauseGap = guard.x - (isWall ? west.right : shop.right)
  if (isWall) {
    check(plate.cx >= west.right && plate.cx <= east.x, 'betweenTowers')
    check(plate.y <= east.bottom + 3 && plate.bottom >= west.y - 3, 'towerHeight')
  }
  if (layout === 'north') {
    check(pauseGap >= -epsilon, 'pause')
    if (!isWall) check(plate.bottom > shop.y && plate.y < shop.bottom, 'beside')
  } else if (!isWall) {
    check(Math.abs(plate.cx - base.cx) < plate.w / 3 && plate.y >= base.cy - epsilon
      && plate.y <= base.cy + plate.h + epsilon, 'foot')
  }
  return { key, errors, plate, guard, towerGap, shopGap, ownershipMargin, otherBody,
    pauseGap: layout === 'north' ? pauseGap : null, gateGap, diamond, guardVsPlate, guardVsHud, road,
    diagnostic: { guardVsRoad: roadCheck(guard, view), guardVsGate: nearest(guard, gates, gap),
      guardVsBase: nearest(guard, bases, diamondDistance),
      euclideanToTowers: Math.min(distance(plate, west), distance(plate, east)), euclideanToWorkshop: distance(plate, shop) } }
}

function audit(scene) {
  const measures = targets.map(key => inspect(scene, key))
  return { measures, errors: measures.flatMap(m => m.errors) }
}

// In-memory positive control. No measurements from the original receipt are replaced in normal mode.
function simulate(scene) {
  const copy = structuredClone(scene)
  const { items, gates, view, layout } = copy
  const wall = items.wall
  const shop = items.siege_workshop
  const offset = 8 * view.unit
  wall.plate = rect(gates.west.right + offset + 0.25, gates.west.y - wall.plate.h / 2 - 2.65, wall.plate.w, wall.plate.h)
  if (layout === 'north') {
    shop.plate = rect(shop.icon.right + offset, shop.base.cy - shop.plate.h - 2.25, shop.plate.w, shop.plate.h)
  }
  return copy
}

function exercise(scene) {
  const candidate = simulate(scene)
  const positive = audit(candidate)
  assert.deepEqual(positive.errors, [], 'In-memory candidate failed: ' + positive.errors.join(', '))
  const controls = []
  function expect(code, mutate) {
    const mutated = structuredClone(candidate)
    mutate(mutated)
    const actual = audit(mutated).errors
    assert.ok(actual.includes(code), 'Missed control ' + code + ' (' + actual.join(', ') + ')')
    controls.push(code)
  }
  const { view, items, gates } = candidate
  const plate = items.wall.plate
  const guard = protect(plate, view.unit)
  // Exactly 4 px and 2 px are allowed. 0.01 px inside the exclusion band must fail.
  const boundary = structuredClone(candidate)
  boundary.hud.test = rect(guard.x - 5, guard.y, 1, 1)
  boundary.gates.test = rect(plate.x - 3, plate.y, 1, 1)
  assert.deepEqual(audit(boundary).errors, [])
  expect('wall.guardVsHud', copy => { copy.hud.test = rect(guard.x - 4.99, guard.y, 1, 1) })
  expect('wall.guardVsPlate', copy => {
    const p = copy.items.academy.plate
    copy.items.academy.plate = rect(guard.x - p.w - 3.99, guard.y, p.w, p.h)
  })
  expect('wall.gateClearance', copy => { copy.gates.test = rect(plate.x - 2.99, plate.y, 1, 1) })
  expect('wall.base', copy => { copy.items.academy.base = rect(plate.right, plate.cy - 4, 10, 8) })
  expect('wall.closerToOtherBuilding', copy => { copy.items.academy.body = rect(plate.right, plate.y, 2, 2) })
  expect('wall.ownership', copy => {
    const tie = Math.min(gap(plate, gates.west), gap(plate, gates.east))
    copy.items.siege_workshop.body = rect(plate.right + tie, plate.y, 1, 1)
  })
  expect('siege_workshop.ownership', copy => { copy.items.siege_workshop.plate = plate })
  const k = view.scale / 1.536
  const imageAt = (x, y) => rect(view.x + (x - 768) * k, view.y + (y - 512) * k, plate.w, plate.h)
  expect('wall.road', copy => { copy.items.wall.plate = imageAt(880, 342) })
  expect('wall.plaza', copy => { copy.items.wall.plate = imageAt(825 + 64, 639) })
  if (scene.layout === 'north') {
    expect('wall.pause', copy => {
      copy.items.wall.plate = rect(gates.west.right + 8 * view.unit - 0.01, plate.y, plate.w, plate.h)
    })
    const p = items.siege_workshop.plate
    const body = items.siege_workshop.body
    expect('siege_workshop.pause', copy => {
      copy.items.siege_workshop.plate = rect(body.right + 8 * view.unit - 0.01, p.y, p.w, p.h)
    })
    expect('siege_workshop.beside', copy => {
      copy.items.siege_workshop.plate = rect(p.x, body.bottom, p.w, p.h)
    })
    if (view.height === 360) {
      // run18 observed plate bounds (top-left CSS px), reproduced even for new fixtures.
      expect('wall.ownership', copy => { copy.items.wall.plate = rect(357.646, 237.958, 38.5, 11) })
    }
  } else {
    expect('siege_workshop.foot', copy => {
      const p = items.siege_workshop.plate
      copy.items.siege_workshop.plate = rect(p.x, items.siege_workshop.base.cy + p.h + 0.01, p.w, p.h)
    })
  }
  return { controls, simulated: positive.measures }
}

function testMap() {
  assert.equal(roads.filter(r => r.radius === 33).length, 15)
  assert.equal(roads.filter(r => r.radius === 8).length, 28)
  for (const road of roads) {
    const mid = rect((road.x0 + road.x) / 2, (road.y0 + road.y) / 2, 1, 1)
    assert.ok(roadMargin(mid, road) < 0)
    const end = Math.max(road.x, road.x0)
    const y = end === road.x ? road.y : road.y0
    assert.ok(close(roadMargin(rect(end + road.radius, y, 1, 1), road), 0))
    assert.ok(roadMargin(rect(end + road.radius + 0.01, y, 1, 1), road) > 0)
  }
  assert.equal(plazaDistance(rect(825 + 64, 639, 1, 1)), 1)
  assert.equal(plazaDistance(rect(825, 639 + 37, 1, 1)), 1)
  assert.ok(plazaDistance(rect(825, 639 + 37.01, 1, 1)) > 1)
}

function main() {
  const [, , directory, flag] = process.argv
  const selfTest = flag === '--self-test'
  if (!directory || process.argv.length > 4 || (flag !== undefined && !selfTest)) {
    throw new Error('Usage: node audit-ownership-2813.mjs <full-root> [--self-test]')
  }
  const root = resolve(directory)
  const cases = []
  const inputErrors = []
  if (selfTest) testMap()
  for (const height of heights) {
    for (const layout of layouts) {
      const name = height + '-' + layout
      try {
        const bytes = readFileSync(join(root, name, snapshotName))
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const scene = readScene(JSON.parse(bytes.toString('utf8')), height, layout)
        const result = audit(scene)
        cases.push({ name, sha256, hudSource: scene.hudSource, footprintSource: scene.footprintSource,
          ...result, selfTest: selfTest ? exercise(scene) : undefined })
      } catch (error) {
        inputErrors.push({ name, error: String(error.message).slice(0, 320) })
      }
    }
  }
  const failed = cases.filter(c => c.errors.length)
  const exitCode = inputErrors.length ? 2 : (!selfTest && failed.length ? 1 : 0)
  const report = {
    mode: selfTest ? 'self-test-only' : 'measured-initial-snapshots', root, snapshotName, exitCode,
    units: 'CSS px, top left. boxGap = maximum signed axis separation. Diamond and plaza are ratios.',
    coverage: 'Initial view only. Fixed A16 roads and wall geometry. Sprite frame bounds, no alpha masks or click tests.',
    thresholds: { gate: 2, guardHudAndLabels: 4, roadClearanceIncludedMapPx: 1, roadSegments: roads.length },
    measured: { expected: 9, checked: cases.length, passed: cases.length - failed.length,
      failed: failed.length, failures: failed.map(c => c.name), inputErrors },
    selfTest: selfTest ? { simulatedPasses: cases.length, rejectedMutations: cases.reduce((n, c) => n + c.selfTest.controls.length, 0),
      segmentBoundaryPairs: roads.length, plazaAxes: 2 } : undefined,
    cases,
  }
  console.log(JSON.stringify(report, (_, v) => typeof v === 'number' ? +v.toFixed(7) : v, 2))
  process.exitCode = exitCode
}

try {
  main()
} catch (error) {
  console.log(JSON.stringify({ error: error.message, exitCode: 2 }))
  process.exitCode = 2
}
