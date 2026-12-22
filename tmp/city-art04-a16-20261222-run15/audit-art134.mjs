// Node 20. Usage: node audit-art134.mjs <result directory>. Read-only, JSON on stdout.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const root = path.resolve(process.argv[2] || here)
const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const json = file => JSON.parse(read(file))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const sha = file => hash(readFileSync(file))
const same = assert.deepEqual
const sourcePaths = {
  'game/city/CitySceneAnchors.ts': 'anchorsSha256', 'scene/CityPanelView.ts': 'primaryCityPanelViewSha256',
  'scene/GuideView.ts': 'guideSha256', 'scene/GameBootstrap.ts': 'bootstrapSha256',
  'game/ui/GuideLayout.ts': 'guideLayoutSha256', 'scene/ArtCatalog.ts': 'catalogSha256',
  'game/city/CityPanel.ts': 'panelSha256', 'game/art/ArtFamilies.ts': 'artSha256',
}
const requiredBundle = ['index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
  'assets/resources/config.json', 'assets/internal/config.json']
const runners = { art: 'a16-opaque134.mjs', edge: 'a16-edges134.mjs', home: 'a16-selected134.mjs' }
const fixtureNames = {
  starter: 'tmp/city-art02-new-account-20261214-run06/new-account-http-fixture.actual.json',
  north: 'tmp/city-art02-layouts-20261215-run02/north.actual.json',
  south: 'tmp/city-art02-layouts-20261215-run02/south.actual.json',
}
const pairs = { 12: ['quarry', 'embassy'], 26: ['archery_range', 'wall'], 30: ['siege_workshop', 'stable'] }
const fallbackPaths = ['/army/list', '/bag/list', '/hero/list', '/quest/list', '/resource/detail', '/stage/list', '/stamina']
const walls = ['CityWallWest', 'CityWallEast', 'CityWallWestWing', 'CityWallEastWing']
const faceSpots = {
  main_city: [0.53, 0.29], barracks: [0.41, 0.39], academy: [0.62, 0.44], farm: [0.55, 0.43],
  warehouse: [0.59, 0.43], iron_mine: [0.46, 0.43], lumber_camp: [0.46, 0.45],
  quarry: [0.57, 0.49], drill_ground: [0.54, 0.45], embassy: [0.42, 0.41],
  archery_range: [0.45, 0.37], stable: [0.48, 0.4], siege_workshop: [0.46, 0.4],
  wall: [0.4, 0.5], hospital: [0.55, 0.42],
}
const keepSpots = { body: [0.5, 0.28535], turret: [0.132, 0.46], battlement: [0.873, 0.59], sky: [0.3, 0.226] }
const cases = []
for (const height of [360, 540, 600]) {
  for (const city of ['starter', 'north']) cases.push({ name: height + '-' + city + '-art', city, height, kind: 'art' })
  if (height === 540) continue
  for (const variant of ['default', ...Object.keys(pairs)]) {
    cases.push({ name: height + '-north-edge-' + variant, city: 'north', height, kind: 'edge', variant })
  }
  cases.push({ name: height + '-south-home', city: 'south', height, kind: 'home' })
}

function near(actual, expected, limit = 0.001) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= limit,
    'coordinate mismatch ' + actual + ' vs ' + expected + ' (tolerance ' + limit + ')')
}
function samePoint(actual, expected, tolerance) {
  same(actual.length, 2)
  near(actual[0], expected[0], tolerance)
  near(actual[1], expected[1], tolerance)
}
function uniqueBy(rows, key) {
  const map = new Map(rows.map(row => [key(row), row]))
  same(map.size, rows.length, 'duplicate ' + key.toString())
  return map
}
function verifyInputs() {
  // The original audit bound the live build to the source checkout. Replays use its hashes.
  const baseline = json(path.join(root, 'art-audit.json'))
  const inputs = uniqueBy(json(path.join(root, 'inputs.json')), row => row.Path.replaceAll('\\', '/').split('/client/assets/scripts/').pop())
  same(inputs.size, 8)
  const hashes = {}
  for (const [name, key] of Object.entries(sourcePaths)) {
    const input = inputs.get(name)
    assert.ok(input, 'missing source ' + name)
    hashes[key] = input.Hash.toLowerCase()
    same(hashes[key], baseline.sourceSHA256[key], 'recorded source mismatch ' + name)
  }
  hashes.isolatedCityPanelViewSha256 = hashes.primaryCityPanelViewSha256
  const bundle = json(path.join(root, 'bundle.json'))
  const files = uniqueBy(bundle, row => row.Path)
  for (const name of requiredBundle) assert.ok(files.has(name), 'missing bundle file ' + name)
  same(bundle, baseline.bundle, 'recorded bundle')
  hashes.buildIndexSha256 = files.get('index.html').Hash.toLowerCase()
  hashes.buildApplicationSha256 = files.get('application.js').Hash.toLowerCase()

  same(read(path.join(root, 'wrapper.exit')).trim(), '0')
  const wrapper = read(path.join(root, 'wrapper.txt'))
  assert.match(wrapper, /CocosCreator 退出码=36\b/)
  assert.match(wrapper, /missing or invalid = 0/)
  assert.match(wrapper, /showFPS: false/)
  const scripts = Object.fromEntries(Object.entries(runners).map(([key, name]) => [key, sha(path.join(here, name))]))
  const edgeSource = read(path.join(here, runners.edge))
  const layouts = JSON.parse(edgeSource.match(/const layouts = (\{[\s\S]+?\r?\n\})\r?\nif \(variant/)[1])
  same(Object.keys(layouts), Object.keys(pairs))
  const fixtures = {}
  for (const [city, name] of Object.entries(fixtureNames)) {
    const file = path.join(repo, name)
    const input = json(file)
    same([input.profile, input.backingStore], ['test', 'in-memory repositories'])
    const builds = input.buildHttpStatuses ?? input.history?.map(() => input.expectedAndAssertedHttpStatus) ?? []
    assert.ok(builds.every(status => status === 200))
    fixtures[city] = { hash: sha(file), city: input.cityListResponse.data, player: input.playerId, builds }
  }
  return { hashes, bundle, scripts, layouts, fixtures }
}

// Cocos keeps the original 8-bit indexed PNGs here. Decode palette indices for an
// independent alpha check, refusing other formats rather than trusting points.json.
function indexedAlpha(png) {
  same(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  same([...png.subarray(24, 29)], [8, 3, 0, 0, 0])
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  assert.ok(width > 0 && width <= 1024 && height > 0 && height <= 1024)
  const data = []
  let palette
  for (let pos = 8; pos < png.length;) {
    const size = png.readUInt32BE(pos), kind = png.toString('ascii', pos + 4, pos + 8)
    const bytes = png.subarray(pos + 8, pos + 8 + size)
    if (kind === 'tRNS') palette = bytes
    if (kind === 'IDAT') data.push(bytes)
    pos += size + 12
  }
  assert.ok(palette && data.length)
  const length = (width + 1) * height
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: length })
  same(pixels.length, length)
  for (let row = 0; row < length; row += width + 1) {
    const filter = pixels[row]
    assert.ok(filter <= 4)
    if (filter === 0) continue
    for (let i = row + 1; i <= row + width; i++) {
      const left = i === row + 1 ? 0 : pixels[i - 1]
      const up = row === 0 ? 0 : pixels[i - width - 1]
      const corner = row === 0 || i === row + 1 ? 0 : pixels[i - width - 2]
      const prediction = left + up - corner
      const distances = [left, up, corner].map(value => Math.abs(prediction - value))
      const paeth = [left, up, corner][distances.indexOf(Math.min(...distances))]
      pixels[i] += [0, left, up, Math.floor((left + up) / 2), paeth][filter]
    }
  }
  return { width, height, at: (x, y) => palette[pixels[y * (width + 1) + x + 1]] ?? 255 }
}
function buildingImages(fixtures) {
  const nativeHashes = json(path.join(root, 'art-audit.json')).buildingPNGs
  const images = new Map()
  for (const { configId } of fixtures.north.city.buildings) {
    const name = 'ui/generated/buildings/building-' + configId.replaceAll('_', '-') + '-v1'
    const file = 'client/assets/resources/' + name + '.png'
    const bytes = readFileSync(path.join(repo, file))
    const digest = hash(bytes)
    same(digest, nativeHashes[configId], 'recorded native image ' + name)
    images.set(configId, { ...indexedAlpha(bytes), sha256: digest })
  }
  same(images.size, 15)
  return images
}

function verifyReport(test, report, inputs, folder) {
  const { kind, city, height, variant } = test
  const { sourceAudit: audit, fixture, state } = report
  const input = inputs.fixtures[city]
  same(report.exit, 0)
  same(report.error, null)
  same(report.cleanup, { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true })
  for (const key of ['pageErrors', 'consoleErrors', 'deniedWrites', 'blocked', 'failed']) same(report[key], [], key)
  same(report.boundaries, { localFixtureOnly: true, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false })
  same([fixture.realBackendReached, fixture.backingStore, fixture.playerId], [false, 'in-memory repositories', input.player])
  same([audit.fixturePath, audit.fixtureSha256], [fixtureNames[city], input.hash])
  for (const [key, expected] of Object.entries(inputs.hashes)) same(audit[key], expected, key)
  same(audit.bundle, inputs.bundle, 'sourceAudit.bundle')
  same(audit.runnerSha256, inputs.scripts[kind], 'runner ' + runners[kind])
  assert.match(audit.currentSourceHead, /^[0-9a-f]{40}$/)
  same(audit.isolatedWorktreeStatus.trim().split(/\r?\n/).map(line => line.trim()).sort(),
    Object.keys(sourcePaths).map(name => 'M client/assets/scripts/' + name).sort())
  same(audit.isolatedBuildHead, '37015cd8bb06da1cdd3454f90cc987f57afff97d')
  same(report.build, { tool: 'Cocos Creator 3.8.7', sourceHead: audit.isolatedBuildHead,
    wrapperExitCode: 0, cocosRawExitCode: 36, missingOrInvalidCount: 0, profilerDisabled: true })
  same(report.viewport, { width: 960, height, deviceScaleFactor: 1 })
  const screen = readFileSync(path.join(folder, 'city.png'))
  assert.ok(report.screenshot.path.replaceAll('\\', '/').endsWith('/' + test.name + '/city.png'))
  same([screen.length, hash(screen)], [report.screenshot.bytes, report.screenshot.sha256])
  same([screen.readUInt32BE(16), screen.readUInt32BE(20)], [960, height])
  const nodes = json(path.join(folder, 'active-nodes.actual.json')).map(node => node.name)
  assert.ok(nodes.includes('CityStage') && !nodes.includes('OfflineReport') && !nodes.includes('离线汇总知道了'))
  if (city === 'starter') assert.ok(nodes.includes('GuideBubble'))
  const log = folder + '.log'
  if (existsSync(log)) {
    const summary = json(log)
    same([summary.exit, summary.cleanup, summary.requests, summary.fallbacks], [0, report.cleanup, report.requests.length, report.fallbacks.length])
    same(path.resolve(summary.report), path.join(folder, 'report.actual.json'))
    for (const key of ['state', 'screenshot', 'error', 'blocked', 'failed', 'pageErrors', 'consoleErrors', 'deniedWrites']) {
      same(summary[key], report[key], 'log mismatch ' + key)
    }
  }
  const exitFile = folder + '.exit'
  if (existsSync(exitFile)) same(read(exitFile).trim(), '0', 'process exit')
  const layout = inputs.layouts[variant] ?? null
  if (kind !== 'home') {
    same(fixture.variant, variant ?? (city === 'starter' ? 'new-account' : city))
    same(fixture.permutation, layout)
  }
  const buildings = structuredClone(input.city.buildings)
  if (layout) for (const building of buildings) {
    if (building.configId === 'main_city') continue
    const [x, y] = layout[building.configId]
    building.gridX = x
    building.gridY = y
  }
  same(buildings.length, city === 'starter' ? 1 : 15)
  same(fixture.buildings, buildings, 'fixture buildings')
  same(state.buildings, buildings, 'state buildings')
  same(fixture.buildOptions, input.city.buildOptions.map(row => row.configId))
  same(fixture.sourceHttpStatus, { playerInit: 200, builds: input.builds, finalCityList: 200 })
  if (city === 'starter') {
    same([buildings[0].configId, buildings[0].level, fixture.buildOptions.length], ['main_city', 1, 14])
  }
  same([state.selectedId, state.buildMode, state.referenceStage, state.gridSize, state.contentWidth, state.contentHeight],
    [null, false, true, 6, 960, height])
  assert.ok(state.previews.every(row => row.active === false))
  const initializations = report.requests.filter(r => r.method === 'POST' && r.path === '/player/init').length
  for (const req of report.requests) {
    assert.ok(req.method === 'GET' || (req.method === 'POST' && ['/ops/app/version', '/player/init', '/ops/track/batch', '/time/sync'].includes(req.path)))
  }
  assert.ok(report.fallbacks.every(req => req.method === 'GET' && fallbackPaths.includes(req.path)))
  for (const route of fallbackPaths) {
    const count = report.fallbacks.filter(req => req.path === route).length
    same(count, report.requests.filter(req => req.path === route).length, route)
  }
  assert.ok(report.requests.filter(r => r.path === '/city/list').length >= initializations)
  if (kind === 'art') same(report.requests.filter(r => r.path === '/guide/script').length, initializations)
  return { buildings, initializations, processExit: existsSync(exitFile) ? 0 : null }
}

function verifyGeometry(test, g, state, buildings) {
  const size = [960, test.height]
  for (const value of [g.viewport, g.canvas, g.content]) same(value, size)
  same([g.dpr, g.viewAdjusted, g.zoom], [1, false, state.zoom])
  near(g.zoom, test.height === 360 ? 0.6 : 0.95, 1e-6)
  const byType = uniqueBy(g.buildings, b => b.type)
  const rows = uniqueBy(state.rows, row => row.id)
  const tiles = uniqueBy(state.tiles, t => [t.gridX, t.gridY].join())
  same([byType.size, rows.size, tiles.size], [buildings.length, buildings.length, 36])
  uniqueBy(buildings, b => [b.gridX, b.gridY].join())
  for (const b of buildings) {
    const rendered = byType.get(b.configId)
    const row = rows.get(b.id)
    const tile = tiles.get([b.gridX, b.gridY].join())
    same([rendered.id, rendered.name, rendered.level, rendered.grid, rendered.active, rendered.texture],
      [b.id, b.name, b.level + '级', [b.gridX, b.gridY], true, true])
    same([row.configId, row.gridX, row.gridY, row.name, row.level], [b.configId, b.gridX, b.gridY, b.name, b.level])
    assert.ok(tile.labelAnchor && tile.nameplate && tile.icon && tile.levelLabel && tile.nameLabel)
  }
  if (test.city === 'starter') {
    const guide = g.guide
    const first = json(path.join(repo, 'contract/config/guide.json')).rows[0]
    same([guide.active, guide.stepIndex, guide.text], [true, first.stepIndex, first.text])
    same([guide.overlapsMainCityIcon, guide.overlapsMainCityLabelAnchor], [false, false])
    assert.ok(guide.bubble.left >= guide.mainCityIcon.right + 11.99 && guide.next.top + 0.001 >= guide.textBox.bottom)
  }
  return byType
}
const inside = ([x, y], [left, top, w, h]) => x >= left && x <= left + w && y >= top && y <= top + h
const center = ([x, y, w, h]) => [x + w / 2, y + h / 2]
function diamond(point, footprint) {
  const [[x, y], , [right, bottom]] = footprint.corners
  assert.ok(right > x && bottom > y)
  return Math.abs(2 * point[0] - x - right) / (right - x) + Math.abs(2 * point[1] - y - bottom) / (bottom - y)
}
function verifyPixels(folder, images, g, plan) {
  const points = json(path.join(folder, 'points.json'))
  same(Object.keys(points).sort(), g.buildings.map(b => b.type).sort())
  const positive = [], negative = []
  for (const building of g.buildings) {
    const { type, icon } = building
    const image = images.get(type)
    const [left, top, width, height] = icon
    const parts = { face: faceSpots[type], air: [0.045, 0.055] }
    if (type === 'main_city') Object.assign(parts, keepSpots)
    const samples = uniqueBy(points[type], sample => sample.part)
    same(samples.size, Object.keys(parts).length)
    for (const [part, [u, v]] of Object.entries(parts)) {
      const { point, pixel, alpha } = samples.get(part)
      const clear = part === 'air' || part === 'sky'
      assert.ok(point.every(Number.isInteger))
      near(point[0], Math.round(left + width * u), part === 'air' ? Math.round(width * 0.94) : 3)
      near(point[1], Math.round(top + height * v), 3)
      const x = Math.floor((point[0] - left) * image.width / width)
      const y = Math.floor((point[1] - top) * image.height / height)
      same(pixel, [x, y])
      assert.ok(x >= 0 && x < image.width && y >= 0 && y < image.height)
      same(alpha, image.at(x, y), type + ' ' + part + ' alpha')
      assert.ok(clear ? alpha === 0 : alpha >= 220, type + ' ' + part)
      assert.ok(g.buildings.every(other => other === building || !inside(point, other.icon)))
      if (clear) negative.push(alpha)
      else positive.push(alpha)
      plan(type, part, point, !clear, true)
    }
  }
  return { opaque: positive.length, transparent: negative.length, minOpaqueAlpha: Math.min(...positive), maxTransparentAlpha: Math.max(...negative) }
}
function wallCases(g, plan, edges) {
  same(g.walls.map(w => w.name).sort(), [...walls].sort())
  for (const wall of g.walls) {
    const { name } = wall
    const [[x, y], , [right, bottom]] = wall.corners
    same([wall.loaded, wall.active, wall.enabled, wall.angle], [true, true, true, 0])
    const mid = Math.round((x + right) / 2)
    if (!edges) {
      plan(name, 'decoration', [mid, Math.round((y + bottom) / 2)], false)
    } else if (name.endsWith('Wing')) {
      const west = name === 'CityWallWestWing'
      const tower = g.walls.find(other => other.name + 'Wing' === name)
      const joint = west ? right : x
      near(joint, tower.corners[west ? 0 : 2][0], 0.01)
      const row = Math.round(y + 0.65 * (bottom - y))
      plan(name, 'wing', [mid, row], false)
      for (const dx of [-2, 0, 2]) plan(name, 'joint' + dx, [Math.round(joint) + dx, row], false)
    } else {
      const [u, , width, height] = wall.crop
      plan(name, 'tower', [x + (392 - u) * (right - x) / width, bottom - 0.35 * 310 * (bottom - y) / height], false)
      for (const part of ['roof', 'jamb']) {
        const piece = wall[part]
        assert.ok(piece.loaded && piece.active && piece.enabled)
        const [[l, t], , [r, b]] = piece.corners
        const y = part === 'roof' ? t + 0.67 * (b - t) : (t + b) / 2
        plan(name + (part === 'roof' ? 'Roof' : 'Jamb'), part, [Math.round((l + r) / 2), Math.round(y)], false)
      }
    }
  }
}
function verifyClicks(test, folder, images, g, byType) {
  const { height, variant, kind } = test
  const footprints = uniqueBy(g.footprintRects, f => f.grid.join())
  same(footprints.size, 36)
  const footprint = b => footprints.get(b.grid.join())
  const cases = new Map()
  const plan = (type, part, point, positive = true, pixel = false) => {
    const id = type + '/' + part
    assert.ok(!cases.has(id), 'duplicate plan ' + id)
    cases.set(id, { point, positive, pixel })
  }
  const base = type => {
    const [x, y] = byType.get(type).world
    plan(type, 'base', [x, height - y])
  }
  const plate = type => plan(type, 'plate', center(byType.get(type).plate))
  let pixels
  if (kind === 'art') {
    pixels = verifyPixels(folder, images, g, plan)
    for (const type of byType.keys()) { base(type); plate(type) }
    wallCases(g, plan, false)
    const free = g.footprintRects.filter(f => !g.buildings.some(b => footprint(b) === f))
    const plot = free.map(f => [0, 1].map(i => Math.round((f.corners[0][i] + f.corners[2][i]) / 2)))
      .find(([x, y]) => x > 180 && x < 780 && y > 95 && y < height - 84
        && (!g.guide || x <= g.guide.bubble.left - 2 || y >= g.guide.bubble.bottom + 2)
        && !g.buildings.some(b => [b.icon, b.plate, b.tile].some(([l, t, w, h]) => inside([x, y], [l - 1, t - 1, w + 2, h + 2]))))
    assert.ok(plot, 'empty plot')
    plan('empty', 'plot', plot, false)
  } else if (variant === 'default') {
    for (const type of ['main_city', 'farm', 'embassy', 'archery_range']) base(type)
    plate('main_city')
    const keep = byType.get('main_city')
    const [left, top, width] = keep.icon
    const [[x, y], , [, bottom]] = footprint(keep).corners
    plan('main_city', 'upper-left', [left + 2, top + 2], false)
    plan('main_city', 'upper-right', [left + width - 2, top + 2], false)
    plan('main_city', 'inside-diamond', [x + 3, (y + bottom) / 2])
    plan('main_city', 'outside-diamond', [x + 3, y + 2], false)
    wallCases(g, plan, true)
  } else {
    for (const type of pairs[variant]) {
      base(type)
      plate(type)
      const [x, y] = byType.get(type).world
      plan(type, 'inner-foot', [x, height - y + 2])
    }
  }
  const clicks = json(path.join(folder, 'clicks.json'))
  same(clicks.length, cases.size, 'incomplete click set')
  const coordinates = new Map()
  const innerFoot = { grid: 0, labelOverlap: [] }
  const hits = point => g.buildings.filter(b => diamond(point, footprint(b)) <= 1).map(b => b.type)
  const labels = point => g.buildings.filter(b => inside(point, b.plate)).map(b => b.type)
  let positive = 0
  for (const click of clicks) {
    const { type, part, observed, event, preflight, after } = click
    const key = type + '/' + part
    const expected = cases.get(key)
    assert.ok(cases.delete(key), 'unexpected or duplicate click ' + key)
    samePoint(click.point, expected.point)
    samePoint(click.actual, expected.point)
    same([preflight.clear, click.before, click.zoom, click.ok], [true, null, g.zoom, true], key)
    assert.ok(Number.isInteger(preflight.frame) && Number.isInteger(event.frame) && event.frame > preflight.frame)
    same(event.targets.length, 1, key)
    const { node, ui } = event.targets[0]
    const grid = byType.get(type)?.grid
    const gridIndex = grid && grid[1] * 6 + grid[0]
    samePoint(observed, [ui[0], height - ui[1]])
    samePoint(observed, expected.point, expected.pixel ? 0 : 1.001)
    assert.ok(observed[0] >= 0 && observed[0] < 960 && observed[1] >= 0 && observed[1] < height)
    assert.ok(!coordinates.has(observed.join()), 'duplicate observed point ' + key)
    coordinates.set(observed.join(), key)
    same(click.diamonds, hits(click.point), key)
    same(click.actualDiamonds, hits(observed), key)
    same(click.plates, labels(click.point), key)
    if (expected.pixel || !expected.positive) {
      same([...click.diamonds, ...click.actualDiamonds, ...click.plates, ...labels(observed)], [], key)
      if (part !== 'outside-diamond') same(node, 'CityStage', key)
      else same(node, 'Grid-21', key)
    } else if (part === 'plate') {
      same(click.plates, [type], key)
      same(labels(observed), [type], key)
      same(node, 'LabelAnchor-' + gridIndex, key)
    } else {
      same(click.diamonds, [type], key)
      same(click.actualDiamonds, [type], key)
      // A +2 px foot sample can enter its own label. Count the dispatch route separately.
      if (part === 'inner-foot' && labels(observed).length) {
        same(labels(observed), [type], key)
        same(node, 'LabelAnchor-' + gridIndex, key)
        innerFoot.labelOverlap.push({ type, observed, node })
      } else {
        same(labels(observed), [], key)
        same(node, 'Grid-' + gridIndex, key)
        if (part === 'inner-foot') innerFoot.grid++
      }
    }
    const target = expected.positive ? byType.get(type) : null
    same([click.expected, after.selectedId, after.visible, after.buildMode, after.viewAdjusted, after.zoom],
      [target?.id ?? null, target?.id ?? null, expected.positive, false, false, g.zoom], key)
    if (target) {
      same(after.title, target.name + ' Lv' + parseInt(target.level, 10), key)
      positive++
    }
  }
  same(cases.size, 0)
  return { positive, negative: clicks.length - positive, coordinates, pixels, innerFoot }
}

function verifyHome(folder, g, byType) {
  const click = json(path.join(folder, 'click.json'))
  const target = byType.get('lumber_camp'), keep = byType.get('main_city')
  same([click.type, click.part, click.before, click.expected], [target.type, 'plate', null, target.id])
  samePoint(click.actual, center(target.plate))
  same([click.after.selectedId, click.after.visible, click.after.buildMode, click.after.viewAdjusted, click.after.zoom],
    [target.id, true, false, false, g.zoom])
  const stages = json(path.join(folder, 'gesture.json'))
  same(stages.map(s => s.phase), ['selected', 'drag', 'refresh', 'zoomed', 'home'])
  same(stages.map(s => s.adjusted), [false, true, true, true, false])
  const [selected, drag, refresh, zoomed, home] = stages
  same(click.after.title, selected.title)
  for (const s of stages) {
    const b = s === home ? keep : target
    same([s.id, s.label, s.title], [b.id, [b.name, b.level], b.name + ' Lv' + parseInt(b.level, 10)])
    if (s !== zoomed) same(s.zoom, g.zoom)
    assert.ok(readFileSync(path.join(folder, s.phase + '.png')).length > 32)
  }
  assert.ok(selected.plate.b <= selected.bar.y && selected.terrain.b >= selected.bar.y && selected.scaleY > 0)
  near(drag.offset, selected.offset - 4 / selected.scaleY, 0.05)
  near(refresh.offset, drag.offset, 0.05)
  assert.ok(zoomed.zoom > refresh.zoom && zoomed.home.r > zoomed.home.x && zoomed.home.b > zoomed.home.y)
  const [x, y, w, h] = keep.icon
  samePoint([home.icon.x, home.icon.y], [x, y], 0.01)
  samePoint([home.icon.r, home.icon.b], [x + w, y + h], 0.01)
  assert.ok(home.icon.y >= 0 && home.icon.b <= home.bar.y && home.plate.b <= home.bar.y)
  return { phases: stages.length, zoom: [selected.zoom, zoomed.zoom, home.zoom], drag: drag.offset - selected.offset }
}

function run() {
  assert.equal(process.argv.length, 3, 'usage: node audit-art134.mjs <result directory>')
  const inputs = verifyInputs()
  const images = buildingImages(inputs.fixtures)
  const results = [], failures = [], missing = [], seen = new Map(), heads = new Set()
  for (const test of cases) {
    const { name, height, city, kind, variant } = test
    const folder = path.join(root, name)
    const file = path.join(folder, 'report.actual.json')
    if (!existsSync(file)) {
      missing.push(name)
      continue
    }
    try {
      const report = json(file)
      const { buildings, initializations, processExit } = verifyReport(test, report, inputs, folder)
      const g = json(path.join(folder, 'geometry.json'))
      const byType = verifyGeometry(test, g, report.state, buildings)
      const entry = { name, reportExit: report.exit, processExit, requests: report.requests.length, fallbacks: report.fallbacks.length }
      if (kind === 'home') {
        same(initializations, 1)
        entry.home = verifyHome(folder, g, byType)
      } else {
        const { positive, negative, coordinates, pixels, innerFoot } = verifyClicks(test, folder, images, g, byType)
        same(initializations, coordinates.size, 'one initialization per point')
        const layout = city + '-' + (variant ?? 'default')
        for (const [point, key] of coordinates) {
          const location = [layout, height, point].join('/')
          if (seen.has(location)) same(seen.get(location), key, 'conflicting target ' + location)
          seen.set(location, key)
        }
        Object.assign(entry, { positive, negative, pixels })
        if (pairs[variant]) entry.innerFoot = innerFoot
      }
      heads.add(report.sourceAudit.currentSourceHead)
      results.push(entry)
    } catch (error) {
      failures.push({ name, error: error.message.slice(0, 500), at: error.stack.split('\n').find(line => line.includes('audit-art134.mjs:'))?.trim() })
    }
  }
  const count = select => results.reduce((sum, result) => sum + (select(result) ?? 0), 0)
  const positive = count(r => r.positive), negative = count(r => r.negative)
  const clicks = positive + negative
  const opaque = count(r => r.pixels?.opaque), transparent = count(r => r.pixels?.transparent)
  const homeSequences = count(r => Number(Boolean(r.home)))
  if (!missing.length && !failures.length) {
    same([results.length, heads.size, positive, negative, opaque, transparent, homeSequences, seen.size],
      [16, 1, 210, 118, 66, 54, 2, 318])
  }
  const exit = failures.length ? 1 : missing.length ? 2 : 0
  return { exit, status: ['PASS', 'FAIL', 'INCOMPLETE'][exit], expected: cases.length, passed: results.length,
    missing, failures, heads: [...heads], inputFiles: 8, sourceSHA256: inputs.hashes,
    build: { wrapperExit: 0, cocosRawExit: 36 }, bundle: inputs.bundle, runners: inputs.scripts,
    buildingPNGs: Object.fromEntries([...images].map(([name, image]) => [name, image.sha256])),
    fixtureSHA256: Object.fromEntries(Object.entries(inputs.fixtures).map(([name, fixture]) => [name, fixture.hash])),
    totals: { clicks, positive, negative, opaque, transparent, uniqueLayoutHeightObserved: seen.size,
      repeated: clicks - seen.size, homeSequences, requests: count(r => r.requests), fallbacks: count(r => r.fallbacks),
      innerFootGrid: count(r => r.innerFoot?.grid), innerFootLabelOverlap: count(r => r.innerFoot?.labelOverlap.length),
      cleanupVerified: results.length, reportExitsVerified: results.length, processExitsVerified: count(r => Number(r.processExit === 0)) },
    boundaries: { localChromiumFixture: true, referenceOnly: 'recorded events, sample pixels and geometry',
      pointKey: 'fixture + permutation + viewport height + observed coordinates; home counted separately',
      sourcePNGs: 'replay checks the 15 PNGs and archived input hashes against the original live bundle audit',
      homeEvents: 'click result and five snapshots; no dispatch trace or independent timing measurement',
      visualReview: 'NO_RUN', backend: 'NO_RUN', database: 'NO_RUN', wechat: 'NO_RUN', realDevice: 'NO_RUN' }, results }
}
try {
  const audit = run()
  console.log(JSON.stringify(audit, null, 2))
  process.exitCode = audit.exit
} catch (error) {
  console.log(JSON.stringify({ exit: 1, status: 'FAIL', error: error.message.slice(0, 500),
    at: error.stack.split('\n').find(line => line.includes('audit-art134.mjs:'))?.trim() }))
  process.exitCode = 1
}
