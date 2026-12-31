// Node 20: node audit-gate135.mjs D:/.../c135. Only JSON goes to stdout.
// Exit 0: all measured, 1: a measured violation, 2: evidence incomplete.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const repo = 'D:/tmp/ironoath-release-20261205'
const towerCrops = { GateTowerWest: [20, 37, 84, 149], GateTowerEast: [138, 55, 112, 161] }
const flanks = ['CityWallWest', 'CityWallEast', 'CityWallWestWing', 'CityWallEastWing']
const alphaMinimum = 128
const readJSON = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const finite = (p, n) => Array.isArray(p) && p.length === n && p.every(Number.isFinite)
const rect = p => finite(p, 4) && p[2] > 0 && p[3] > 0
const near = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.001)

function need(value, reason) {
  if (!value) throw new Error(reason)
}

function sources() {
  // The PNG decoder already ships with Playwright. No browser or build input is opened.
  const { PNG } = createRequire(import.meta.url)(path.join(repo, 'node_modules/playwright-core/lib/utilsBundle.js'))
  function load(name, size) {
    const file = path.join(repo, 'client/assets/resources/ui/generated', name)
    const bytes = readFileSync(file)
    const { data, width, height } = PNG.sync.read(bytes)
    need(same([width, height], size), name + ' unexpected dimensions')
    const { uuid } = readJSON(file + '.meta')
    const compact = uuid.slice(0, 2) + Buffer.from(uuid.replaceAll('-', '').slice(2), 'hex').toString('base64')
    return { name, size, uuid, compact, sha256: sha256(bytes), alpha: (x, y) => data[(y * width + x) * 4 + 3] }
  }
  const bytes = readFileSync(path.join(repo, 'client/assets/scripts/game/city/CitySceneAnchors.ts'))
  const road = bytes.toString('utf8').match(/const REFERENCE_ROADS\s*=\s*\[\s*\.\.\.roadSegments\(\s*(\d+)\s*,\s*(\[\[[\d\s.,\[\]]+?\]\])\s*\)/)
  need(road && Number(road[1]) === 33, 'Cannot verify the primary stone road in CitySceneAnchors.ts')
  const points = JSON.parse(road[2])
  need(points.length > 1 && points.every(p => finite(p, 2)) && points.at(-1)[0] < 200, 'Incomplete southwest road')
  return { anchorsSha256: sha256(bytes), radius: Number(road[1]), points,
    wall: load('buildings/building-wall-v1.png', [256, 256]),
    decoration: load('city/city-wall-band-v1.png', [768, 310]) }
}

function projection(g, height) {
  need(finite(g.workOrigin, 2) && g.sceneScale > 0 && g.zoom > 0, 'Missing workOrigin / sceneScale / zoom')
  need(same(g.content, [960, height]) && same(g.viewport, g.content) && same(g.canvas, g.content) && g.dpr === 1,
    'Inconsistent DPR or viewport, canvas and content units')
  const stages = g.hud.filter(([name]) => name === 'CityStage')
  need(stages.length === 1 && rect(stages[0][1]), 'Expected one measured CityStage')
  const [left, top, width, heightPx] = stages[0][1]
  const scale = g.sceneScale * g.zoom * 1000 / 1536
  need(near(g.workOrigin, [left + width / 2, top + heightPx / 2]) && near([width, heightPx], [1536 * scale, 1024 * scale]),
    'CityStage disagrees with source-to-screen transform')
  return { scale, left: g.workOrigin[0] - 768 * scale, top: g.workOrigin[1] - 512 * scale }
}

// The hud array also contains the whole terrain, the gate itself, and its shadows.
function obstacles(g, starter) {
  const controls = g.hud.filter(([name]) => /^(ResourcePlate|NavBar|GuideBubblePlate)|(?:Buttons?|Zone)$/.test(name))
  for (const name of ['NavBar', 'ResourcePlate', 'CollectAllButton', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton']) {
    need(controls.some(([n]) => n === name), 'Missing HUD ' + name)
  }
  if (starter) {
    const b = g.guide?.bubble
    need(g.guide?.active && b, 'Missing active starter guide')
    controls.push(['GuideBubble', [b.left, b.top, b.right - b.left, b.bottom - b.top]])
  }
  const labels = g.buildings.flatMap(row => ['plate', 'plateHit', 'label', 'levelBox'].map(key => [row.type + '.' + key, row[key]]))
  for (const [name, bounds] of [...controls, ...labels]) need(rect(bounds), 'Missing rectangle ' + name)
  return { controls, labels }
}

function roadSegments(points) {
  return points.slice(1).map(([endX, endY], index) => {
    const [x, y] = points[index]
    const dx = endX - x, dy = endY - y
    const length2 = dx * dx + dy * dy
    need(length2 > 0, 'Degenerate primary road segment')
    return { x, y, dx, dy, length2, index }
  })
}

function nearestBox(boxes) {
  let gap = Infinity, closest, hits = 0
  return {
    sample(x, y) {
      let inside = false
      for (const [name, [left, top, width, height]] of boxes) {
        const dx = Math.max(left - x, x - left - width)
        const dy = Math.max(top - y, y - top - height)
        if (dx <= 0 && dy <= 0) inside = true
        const distance = Math.max(dx, dy) <= 0 ? Math.max(dx, dy) : Math.hypot(Math.max(0, dx), Math.max(0, dy))
        if (distance < gap) {
          gap = distance
          closest = { name, screen: [x, y] }
        }
      }
      if (inside) hits++
    },
    result() { return { gap, hits, closest } },
  }
}

// Pixel centers are mapped by TL, TR and BL in UV order, never by the axis-aligned bounds.
function measure(frame, image, scene, tower) {
  const { corners, crop } = frame
  need(rect(crop) && crop.every(Number.isInteger), 'Missing integer crop')
  const [x0, y0, width, height] = crop
  need(x0 >= 0 && y0 >= 0 && x0 + width <= image.size[0] && y0 + height <= image.size[1], 'Crop outside PNG')
  need(same(frame.textureSize, image.size) && same(frame.originalSize, [width, height]) && frame.rotated === false,
    'Missing texture size, untrimmed crop or UV rotation evidence')
  need(corners?.length === 4 && corners.every(point => finite(point, 2)), 'Missing frame corners')
  const [[x, y], [rightX, rightY], last, [bottomX, bottomY]] = corners
  const ux = (rightX - x) / width, uy = (rightY - y) / width
  const vx = (bottomX - x) / height, vy = (bottomY - y) / height
  need(Math.abs(ux * vy - uy * vx) > 1e-9 && near(last, [rightX + bottomX - x, rightY + bottomY - y]),
    'Degenerate or non-affine frame')
  const { left, top, scale } = scene.stage
  const error = Math.max(Math.hypot(ux + vx, uy + vy), Math.hypot(ux - vx, uy - vy)) / 2
  const labels = nearestBox(scene.labels), hud = nearestBox(scene.controls)
  let samples = 0, hits = 0, min2 = Infinity, closest
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      if (image.alpha(x0 + col, y0 + row) < alphaMinimum) continue
      samples++
      const sx = x + (col + 0.5) * ux + (row + 0.5) * vx
      const sy = y + (col + 0.5) * uy + (row + 0.5) * vy
      if (tower) {
        labels.sample(sx, sy)
        hud.sample(sx, sy)
      }
      const px = (sx - left) / scale, py = (sy - top) / scale
      let outside = true
      for (const line of scene.segments) {
        const a = px - line.x, b = py - line.y
        const t = Math.max(0, Math.min(1, (a * line.dx + b * line.dy) / line.length2))
        const dx = a - line.dx * t, dy = b - line.dy * t
        const d2 = dx * dx + dy * dy
        if (d2 <= scene.radius ** 2) outside = false
        if (d2 < min2) {
          min2 = d2
          closest = { segment: line.index, pixel: [x0 + col, y0 + row], source: [px, py], screen: [sx, sy] }
        }
      }
      if (!outside) hits++
    }
  }
  need(samples, 'No solid samples in crop')
  const road = { gap: Math.sqrt(min2) - scene.radius, hits, error: error / scale, closest }
  return { crop, samples, road, ...(tower && { screenError: error + 0.0001, labels: labels.result(), hud: hud.result() }) }
}

function audit(directory, height, kind, basis) {
  const starter = kind === 'starter'
  const failures = [], missing = [], pieces = {}
  const result = { name: path.basename(directory), failures, missing, pieces }
  const check = (condition, note) => { if (!condition) failures.push(note) }
  try {
    const g = readJSON(path.join(directory, 'geometry.json'))
    need(Array.isArray(g.hud) && Array.isArray(g.buildings) && Array.isArray(g.walls), 'Missing HUD, buildings or walls')
    const stage = projection(g, height)
    const scene = { stage, ...obstacles(g, starter), radius: basis.radius, segments: roadSegments(basis.points) }
    result.stage = stage
    result.controls = scene.controls.map(([name]) => name)
    result.labelBoxes = scene.labels.length
    const gate = g.buildings.filter(b => b.type === 'wall')
    need(g.buildings.every(b => Array.isArray(b.towers)), 'Missing per-tile active tower data')
    const towers = g.buildings.flatMap(b => b.towers)
    const expected = starter ? [] : Object.keys(towerCrops).sort()
    const hudTowers = g.hud.filter(([name]) => name.startsWith('GateTower')).map(([name]) => name).sort()
    check(gate.length === (starter ? 0 : 1), 'Wrong functional wall count')
    check(g.buildings.length === (starter ? 1 : 15) && g.buildings.some(b => b.type === 'main_city'), 'Incomplete fixture buildings')
    check(same(towers.map(t => t.name).sort(), expected) && same(hudTowers, expected), 'Active towers differ from expected gate state')
    check(same(g.walls.map(w => w.name).sort(), [...flanks].sort()), 'Expected four unique decorative walls')
    result.towers = hudTowers
    const reportPath = path.join(directory, 'report.actual.json')
    const audit = existsSync(reportPath) ? readJSON(reportPath).sourceAudit : null
    if (audit) {
      check(audit.anchorsSha256?.toLowerCase() === basis.anchorsSha256, 'CitySceneAnchors.ts drift')
      for (const key of starter ? ['decoration'] : ['wall', 'decoration']) {
        const entry = audit.images?.[key]
        check(entry?.sha256 === basis[key].sha256 && entry.uuid === basis[key].uuid, key + ' PNG source drift')
      }
    }
    result.reportBound = Boolean(audit)
    function inspect(frame, key, parent, functional = false) {
      const image = functional ? basis.wall : basis.decoration
      try {
        need(frame, 'Missing frame')
        check(frame.parent === parent, key + ' wrong parent')
        check(frame.active && frame.enabled && frame.loaded && frame.opacity > 0, key + ' inactive or unloaded')
        check(same(frame.touches, []), key + ' unexpected direct touch listener')
        if (frame.imageId) check([image.uuid, image.compact].includes(frame.imageId.split('@')[0]), key + ' wrong PNG')
        if (!frame.imageId && !audit) missing.push(key + ' lacks texture ID and source report')
        const item = measure(frame, image, scene, functional)
        pieces[key] = item
        function clear(label, metric, uncertainty) {
          if (metric.hits) failures.push(key + ' overlaps ' + label)
          else if (!(metric.gap > uncertainty)) missing.push(key + ' clearance within sampling uncertainty at ' + label)
        }
        clear('road', item.road, item.road.error)
        if (functional) {
          clear('nameplate', item.labels, item.screenError)
          clear('HUD', item.hud, item.screenError)
        }
      } catch (error) {
        missing.push(key + ': ' + error.message)
      }
    }
    for (const w of g.walls) {
      inspect(w, w.name, 'CityGrid')
      if (!w.name.endsWith('Wing')) {
        check(w.jamb?.name === 'GateJamb', w.name + ' missing GateJamb')
        inspect(w.jamb, w.name + '.GateJamb', w.name)
      } else check(!w.jamb, w.name + ' unexpected jamb')
    }
    if (gate.length) {
      check(!gate[0].iconActive && !gate[0].texture, 'Closed wall sprite still visible')
      for (const t of towers) {
        check(same(t.crop, towerCrops[t.name]), t.name + ' incorrect functional crop')
        inspect(t, t.name, gate[0].node, true)
      }
    }
  } catch (error) {
    missing.push(error.message)
  }
  result.status = failures.length ? 'FAIL' : missing.length ? 'INCOMPLETE' : 'PASS'
  return result
}

function main(root) {
  const basis = sources()
  const cases = []
  for (const height of [360, 540, 600]) {
    for (const kind of ['north', 'starter']) {
      cases.push(audit(path.join(root, height + '-' + kind + '-art'), height, kind, basis))
    }
  }
  const count = status => cases.filter(c => c.status === status).length
  const summary = { passed: count('PASS'), failed: count('FAIL'), incomplete: count('INCOMPLETE') }
  const result = { root, ...summary, basis, alphaMinimum,
    units: 'road gap/error in 1536x1024 source px; labels/HUD gap and screenError in content px',
    scope: 'Initial frame. Four wall sprites, two jambs and active functional towers only. Excludes GateRoof, graphics, shadows, unrecorded HUD and input dispatch.',
    cases }
  console.log(JSON.stringify(result, (_, value) => typeof value === 'number' ? Number(value.toFixed(6)) : value, 2))
  process.exitCode = summary.failed ? 1 : summary.incomplete ? 2 : 0
}

try {
  need(process.argv.length === 3 && path.isAbsolute(process.argv[2]), 'Usage: node audit-gate135.mjs <absolute result directory>')
  main(path.resolve(process.argv[2]))
} catch (error) {
  console.log(JSON.stringify({ status: 'INCOMPLETE', issue: error.message }))
  process.exitCode = 2
}
