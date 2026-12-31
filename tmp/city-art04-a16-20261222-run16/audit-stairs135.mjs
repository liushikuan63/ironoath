// Node 20. Usage: node audit-stairs135.mjs D:/.../c134 (or c135). JSON to stdout only.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const version = 'c135-p33-520x193-v2'
// The 1000 x 625 working view is centred in 1536 x 1024 source pixels.
// The art is sized independently of the smaller selectable footprint. Measure
// its actual HUD-constrained scale from the UV corners on each viewport.
const sourcePerUnit = 1536 / 1000
const p33 = { anchor: [520, 193], footprint: [60, 30], artWidth: 138, factor: 1.30 }
const road = { segment: [[880, 342], [916, 391]], halfWidth: 32 }

// Both images and the recorded viewport use a top-left origin, y increasing down.
// In building-main-city-v1 the dark wood changes to stone at (195,397).
// The end points are on the last solid edge of the stair at alpha >= 128, excluding the posts.
const texture = {
  name: 'building-main-city-v1.png', size: [512, 512],
  sha256: '5d1cda03ae1e618bad7e9f4254ef99ab290313336c8f914239c19a3920505c44',
  sill: [195, 397], lip: [[108, 442], [180, 471]],
}
// city-base-v2 and paintCityPaving coordinates. The join is tested against the top
// edge of the stone itself, not the larger shadow. Only the former has a walkable face.
const ground = {
  name: 'city-base-v2.png', size: [1536, 1024],
  sha256: '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf',
  landing: [[818, 320], [886, 293], [909, 338], [846, 349]],
  firstEdge: [[844, 346], [907, 335]], lastEdge: [[890.5, 400], [954.5, 389]],
}
const [start, end] = ground.firstEdge
const [lastLeft, lastRight] = ground.lastEdge
const longStair = [start, end, lastRight, lastLeft]
const delta = ([x, y], [u, v]) => [x - u, y - v]
const along = ([x, y], [dx, dy], t) => [x + t * dx, y + t * dy]
const dot = ([x, y], [u, v]) => x * u + y * v
const cross = ([x, y], [u, v]) => x * v - y * u
const magnitude = p => Math.hypot(...p)
const mean = (a, b) => along(a, delta(b, a), 0.5)
const rounded = n => Number(n.toFixed(5))
const finite = (p, length) => Array.isArray(p) && p.length === length && p.every(Number.isFinite)
// Probe bounds are rounded to 0.001 viewport px. Opposite edges use x + width or y + height.
const rounding = 0.002

function requireData(valid, issue) {
  if (!valid) throw new Error(issue)
}

function rectangle(box, key) {
  requireData(finite(box, 4) && box[2] > 0 && box[3] > 0, key + ' requires [left, top, width>0, height>0]')
  const [x, y, w, h] = box
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
}

function edges(poly) {
  return poly.map((a, index) => [a, poly[(index + 1) % poly.length]])
}

// Positive distance to every inward half-plane of the clockwise landing in image coordinates.
function landingInset(p) {
  return Math.min(...edges(ground.landing).map(([a, b]) => {
    const edge = delta(b, a)
    return cross(edge, delta(p, a)) / magnitude(edge)
  }))
}

// Exact Euclidean clearance for convex polygons. A separating axis proves disjointness,
// then the closest pair has a vertex on at least one polygon. Contact returns zero.
function clearance(a, b) {
  let separated = false
  let distance = Infinity
  for (const [boundary, points] of [[a, b], [b, a]]) {
    for (const [from, to] of edges(boundary)) {
      const direction = delta(to, from)
      const project = point => cross(direction, delta(point, from))
      const own = boundary.map(project)
      const other = points.map(project)
      if (Math.max(...own) < Math.min(...other) || Math.max(...other) < Math.min(...own)) separated = true
      for (const p of points) {
        const t = Math.min(1, Math.max(0, dot(delta(p, from), direction) / dot(direction, direction)))
        distance = Math.min(distance, magnitude(delta(p, along(from, direction, t))))
      }
    }
  }
  return separated ? distance : 0
}

function intersectMouth(p, direction) {
  // Solve p + t * (lipCenter - sill) = start + u * (end - start).
  const edge = delta(end, start)
  const determinant = cross(direction, edge)
  requireData(determinant !== 0, 'projected short stair runs parallel to the first long step')
  const t = cross(delta(start, p), edge) / determinant
  const u = cross(delta(start, p), direction) / determinant
  return { t, u, intersection: along(start, edge, u), run: t * magnitude(direction) }
}

// Distance to the complete road capsule, including the circular cap at (880,342).
function roadGap(polygon) {
  return clearance(polygon, road.segment) - road.halfWidth
}

function replay(data, height, starter, historical) {
  const errors = []
  const check = (condition, message) => { if (!condition) errors.push(message) }
  for (const key of ['viewport', 'canvas', 'content']) {
    requireData(finite(data[key], 2) && data[key][0] === 960 && data[key][1] === height,
      key + ' must be 960x' + height + ' in unscaled viewport coordinates')
  }
  requireData(data.dpr === 1 && data.viewAdjusted === false && data.zoom === (height === 360 ? 0.6 : 0.95),
    'expected DPR=1, default camera and default zoom for ' + height)
  const stages = data.hud.filter(([name]) => name === 'CityStage')
  requireData(stages.length === 1, 'expected exactly one CityStage in hud')
  const stage = stages[0][1]
  rectangle(stage, 'CityStage')
  const [x0, y0, width, depth] = stage
  const scale = width / ground.size[0]
  requireData(Math.abs(depth - scale * ground.size[1]) <= rounding, 'CityStage aspect differs from 1536x1024')
  const source = ([x, y]) => [(x - x0) / scale, (y - y0) / scale]
  const screen = ([x, y]) => [x0 + x * scale, y0 + y * scale]
  const mains = data.buildings.filter(row => row.type === 'main_city')
  requireData(mains.length === 1, 'expected one main_city, found ' + mains.length)
  const main = mains[0]
  requireData(main.active && main.texture && main.grid.join(',') === '3,3', 'missing visible textured main_city on p33')
  const icon = rectangle(main.icon, 'main_city.icon')
  // c134 recorded unsigned bounds for the unmirrored sprite. Never accept that schema as a new pass.
  const legacy = historical && main.iconCorners === undefined && main.iconScaleX === undefined
  const corners = legacy ? icon : main.iconCorners
  const sx = legacy ? 1 : main.iconScaleX
  requireData(Number.isFinite(sx) && sx !== 0 && corners?.length === 4 && corners.every(p => finite(p, 2)),
    'missing/invalid main_city.iconScaleX or iconCorners (texture TL,TR,BR,BL)')
  const expected = sx < 0 ? [icon[1], icon[0], icon[3], icon[2]] : icon
  requireData(corners.every((p, index) => magnitude(delta(p, expected[index])) <= rounding),
    'iconCorners disagree with icon bounds or scale.x sign')
  requireData(Math.abs(main.icon[2] - main.icon[3]) <= rounding, 'main_city icon has lost its square canvas')
  const [origin, right, , bottom] = corners.map(source)
  const project = ([x, y]) => along(along(origin, delta(right, origin), x / texture.size[0]),
    delta(bottom, origin), y / texture.size[1])
  const textureScale = magnitude(delta(right, origin)) / texture.size[0]
  const plots = data.footprintRects.filter(plot => plot.grid.join(',') === '3,3')
  requireData(plots.length === 1 && plots[0].corners?.length === 4 && plots[0].corners.every(p => finite(p, 2)),
    'expected one p33 footprint rectangle')
  const box = plots[0].corners.map(source)
  const foot = mean(box[0], box[2])
  const footprint = delta(box[2], box[0]).map(length => length / sourcePerUnit)
  const anchor = [foot[0] / sourcePerUnit, (foot[1] - 32) / sourcePerUnit]
  const diamond = edges(box).map(([a, b]) => mean(a, b))
  const footprintGap = roadGap(diamond)
  const footDrift = magnitude(delta(foot, project([256, 487])))
  const tolerance = rounding / scale
  check(magnitude(delta(anchor, p33.anchor)) * sourcePerUnit <= tolerance, 'p33 is at ' + anchor.map(rounded))
  check(magnitude(delta(footprint, p33.footprint)) * sourcePerUnit <= tolerance, 'p33 footprint is ' + footprint.map(rounded))
  check(footDrift <= tolerance, 'sprite does not meet its ground anchor: drift=' + rounded(footDrift))
  check(footprintGap >= 0, 'p33 footprint enters first road segment by ' + rounded(-footprintGap))
  const plate = rectangle(main.plate, 'main_city.plate').map(source)
  const plateOffset = delta(mean(plate[0], plate[2]), foot).map(n => n * scale / data.zoom)
  const gate = project(texture.sill)
  const [left, rightLip] = texture.lip.map(project).sort((a, b) => a[0] - b[0])
  const center = mean(left, rightLip)
  const short = delta(center, gate)
  const down = delta(mean(lastLeft, lastRight), mean(start, end))
  const angle = Math.atan2(Math.abs(cross(short, down)), dot(short, down)) * 180 / Math.PI
  check(sx < 0, 'main_city is not mirrored' + (legacy ? ' (c134 recorded unmirrored bounds only)' : ''))
  check(short[0] > 0 && short[1] > 0, 'gate to short step must descend to the right, direction=' + short.map(rounded))
  const rays = {}
  for (const [key, point] of Object.entries({ left, center, right: rightLip })) {
    const ray = intersectMouth(point, short)
    const margin = landingInset(point)
    rays[key] = { point, landingInset: margin, ...ray }
    check(margin >= 0, key + ' lip lies outside the landing, signed margin=' + rounded(margin) + ' source px')
    check(ray.t > 0 && ray.u >= 0 && ray.u <= 1, key + ' ray misses first edge: t=' + rounded(ray.t)
      + ', u=' + rounded(ray.u) + ' (need t>0 and 0<=u<=1)')
  }
  requireData([start, end].every(p => landingInset(p) >= 0), 'landing does not cover the full first edge')
  const route = { short: [gate, left, rightLip], landing: ground.landing, longStair }
  const gaps = {}
  let closest = null
  // A clear sprite rectangle proves separation. A zero box gap alone cannot resolve alpha.
  let nearestNeighbor = null
  for (const building of data.buildings.filter(row => row.active)) {
    if (building !== main) {
      const neighbors = building.towers?.length
        ? building.towers.map(tower => tower.corners)
        : [rectangle(building.icon, building.type + '.icon')]
      for (const neighbor of neighbors) {
        requireData(neighbor?.length === 4 && neighbor.every(p => finite(p, 2)),
          building.type + ' missing projected corners')
        const screenPx = clearance(icon, neighbor)
        if (!nearestNeighbor || screenPx < nearestNeighbor.screenPx) {
          nearestNeighbor = { type: building.type, screenPx, boxOverlapNeedsAlphaCheck: screenPx === 0 }
        }
      }
    }
    const parts = ['plate', 'plateHit', 'label']
    if (!legacy || building.levelBox) parts.push('levelBox')
    for (const part of parts) {
      const key = building.type + '.' + part
      const box = rectangle(building[part], key).map(source)
      const distances = {}
      for (const [section, polygon] of Object.entries(route)) {
        const gap = clearance(box, polygon)
        distances[section] = gap
        if (!closest || gap < closest.gap) closest = { key, section, gap, screenPx: gap * scale }
        check(gap > 0, key + ' touches or covers ' + section)
      }
      if (building === main) {
        distances.firstRoad = roadGap(box)
        check(distances.firstRoad >= 0, key + ' covers first road segment')
        gaps[part] = distances
      }
    }
  }
  requireData(main.plate.every((v, n) => Math.abs(v - main.plateHit[n]) <= rounding),
    'main_city.plateHit does not follow the visible plate')
  let guideGapPx = null
  if (starter) {
    requireData(data.guide?.active, 'starter scene has no active Guide')
    const bubble = data.guide.bubble
    const rect = rectangle([bubble.left, bubble.top, bubble.right - bubble.left, bubble.bottom - bubble.top], 'Guide')
    guideGapPx = bubble.left - icon[1][0]
    // Same right-hand 12px Guide gap as CityPanelViewBuildEntry.test.ts.
    check(guideGapPx + rounding >= 12, 'Guide right-side clearance below 12 px: ' + rounded(guideGapPx))
    for (const [section, polygon] of Object.entries(route)) {
      check(clearance(rect.map(source), polygon) > 0, 'Guide overlaps ' + section)
    }
  }
  return { errors, zoom: data.zoom, stage, scale, buildings: data.buildings.length,
    p33: { anchor, footprint, footprintGap, footDrift, textureScale, plateOffsetStageYDown: plateOffset },
    projection: legacy ? 'c134 legacy (unmirrored, no levelBox)' : 'iconCorners', iconScaleX: legacy ? null : sx,
    screen: { gate: screen(gate), center: screen(center), first: screen(mean(start, end)) },
    gate, angleDegrees: angle, rays, mainGaps: gaps, closest, nearestNeighbor, guideGapPx }
}

function run(root) {
  const cases = []
  const absent = []
  const historical = path.basename(root) === 'c134'
  for (const height of [360, 540, 600]) {
    for (const kind of ['north-art', 'starter-art']) {
      const name = height + '-' + kind
      const directory = path.join(root, name)
      const starter = kind === 'starter-art'
      if (starter && !existsSync(directory)) {
        absent.push(name)
        continue
      }
      try {
        const contents = readFileSync(path.join(directory, 'geometry.json'), 'utf8').replace(/^\uFEFF/, '')
        cases.push({ name, ...replay(JSON.parse(contents), height, starter, historical) })
      } catch (error) {
        cases.push({ name, errors: ['invalid geometry: ' + error.message] })
      }
    }
  }
  const failed = cases.filter(row => row.errors.length > 0).length
  const result = { version, root, basis: { texture, ground, road, p33, units: 'source px; anchor and footprint in work units; textureScale is source px per sprite px',
    projection: 'measured icon corners and CityStage; fixed reference polygons, no pixel rendering' },
    checked: cases.length, passed: cases.length - failed, failed, absent, cases }
  console.log(JSON.stringify(result, (key, value) => typeof value === 'number' ? rounded(value) : value, 2))
  process.exitCode = failed ? 1 : 0
}

if (process.argv.length !== 3 || !path.isAbsolute(process.argv[2])) {
  console.error('Usage: node audit-stairs135.mjs <absolute result directory>')
  process.exitCode = 2
} else {
  run(path.resolve(process.argv[2]))
}
