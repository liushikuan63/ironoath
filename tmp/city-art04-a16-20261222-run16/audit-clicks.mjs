// Read-only Node 20 replay. Usage: node audit-clicks.mjs <absolute-evidence-directory>
// No browser, Cocos, live build tree, git, or network. All output goes to stdout.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(process.argv[2] || '.')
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
const fixtureNames = {
  starter: 'tmp/city-art02-new-account-20261214-run06/new-account-http-fixture.actual.json',
  north: 'tmp/city-art02-layouts-20261215-run02/north.actual.json',
  mixed: 'tmp/city-art02-layouts-20261215-run02/mixed.actual.json',
  south: 'tmp/city-art02-layouts-20261215-run02/south.actual.json',
}
const fallbackPaths = ['/army/list', '/bag/list', '/hero/list', '/quest/list', '/resource/detail', '/stage/list', '/stamina']
const walls = ['CityWallWest', 'CityWallEast', 'CityWallWestWing', 'CityWallEastWing']
const faceSpots = {
  main_city: [0.53, 0.29], barracks: [0.41, 0.39], academy: [0.62, 0.44], farm: [0.55, 0.43],
  warehouse: [0.59, 0.43], iron_mine: [0.46, 0.43], lumber_camp: [0.46, 0.45],
  quarry: [0.57, 0.49], drill_ground: [0.54, 0.45], embassy: [0.42, 0.41],
  archery_range: [0.45, 0.37], stable: [0.48, 0.4], siege_workshop: [0.46, 0.4],
  hospital: [0.55, 0.42],
}
const keepSpots = { body: [0.5, 0.28535], turret: [0.132, 0.46], battlement: [0.873, 0.59], sky: [0.3, 0.226] }
const savedSites = {
  mixed: { grid: [1, 0], origin: [260, 173], size: [56, 28] },
  south: { grid: [5, 5], origin: [780, 500], size: [54, 28] },
}
const towers = { GateTowerWest: [20, 37, 84, 149], GateTowerEast: [138, 55, 112, 161] }
const wallCrops = {
  CityWallWest: [0, 88, 480, 222], CityWallEast: [304, 88, 464, 222],
  CityWallWestWing: [72, 0, 240, 310], CityWallEastWing: [472, 0, 120, 310],
}
const cases = [360, 540, 600].flatMap(height => Object.keys(fixtureNames).map(city => {
  const wing = Object.hasOwn(savedSites, city)
  return { height, city, wing, name: height + '-' + city + (wing ? '-wing' : '-art'),
    count: wing ? 40 : city === 'north' ? 74 : 15, runner: wing ? 'a16-wing137.mjs' : 'a16-opaque136.mjs' }
}))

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
const center = ([x, y, w, h]) => [x + w / 2, y + h / 2]
function diamond(point, footprint) {
  const [[x, y], , [right, bottom]] = footprint.corners
  assert.ok(right > x && bottom > y)
  return Math.abs(2 * point[0] - x - right) / (right - x) + Math.abs(2 * point[1] - y - bottom) / (bottom - y)
}
function inside([x, y], [left, top, w, h], pad = 0) {
  return x >= left - pad && x <= left + w + pad && y >= top - pad && y <= top + h + pad
}
function findRepo() {
  for (const dir of [root, here, process.cwd(), path.resolve(here, '../ironoath-release-20261205')]) {
    for (let parent = dir; ; parent = path.dirname(parent)) {
      if (existsSync(path.join(parent, 'client/assets/resources/ui/generated/buildings'))) return parent
      if (parent === path.dirname(parent)) break
    }
  }
  throw Error('Run from the checkout containing client/assets/resources and the two archived fixtures')
}
function readInputs(repo) {
  // inputs.json contains absolute paths from the original build machine. Keep
  // the recorded identity, never open a path supplied by a report.
  const files = json(path.join(root, 'inputs.json'))
  const hashes = {}
  const parents = new Set(), sourceDrift = []
  same(files.length, Object.keys(sourcePaths).length)
  for (const [file, field] of Object.entries(sourcePaths)) {
    const relative = 'client/assets/scripts/' + file
    const matches = files.filter(row => row.Path.replaceAll('\\', '/').endsWith('/' + relative))
    same(matches.length, 1, 'source ' + relative)
    const row = matches[0]
    assert.match(row.Hash, /^[a-f\d]{64}$/i)
    hashes[field] = row.Hash.toLowerCase()
    parents.add(row.Path.slice(0, -relative.length))
    const current = path.join(repo, relative)
    if (!existsSync(current) || sha(current) !== hashes[field]) sourceDrift.push(relative)
  }
  same(parents.size, 1)
  hashes.isolatedCityPanelViewSha256 = hashes.primaryCityPanelViewSha256
  const bundle = json(path.join(root, 'bundle.json'))
  const built = uniqueBy(bundle, item => item.Path)
  same([...built.keys()].sort(), [...requiredBundle].sort())
  for (const row of bundle) assert.match(row.Hash, /^[a-f\d]{64}$/i)
  hashes.buildIndexSha256 = built.get('index.html').Hash.toLowerCase()
  hashes.buildApplicationSha256 = built.get('application.js').Hash.toLowerCase()
  same(read(path.join(root, 'wrapper.exit')).trim(), '0')
  const logs = ['wrapper.txt', 'wrapper.log'].map(name => path.join(root, name)).filter(existsSync)
  assert.ok(logs.length, 'missing wrapper.txt or wrapper.log')
  for (const log of logs) {
    const wrapper = read(log)
    assert.match(wrapper, /CocosCreator 退出码=36\b/)
    assert.match(wrapper, /missing or invalid = 0/)
    assert.match(wrapper, /showFPS: false/)
  }
  const runners = {}
  for (const runner of new Set(cases.map(test => test.runner))) runners[runner] = sha(path.join(root, runner))
  const fixtures = {}
  for (const [key, file] of Object.entries(fixtureNames)) {
    const filename = path.join(repo, file)
    const input = json(filename)
    same([input.profile, input.backingStore], ['test', 'in-memory repositories'])
    const builds = input.buildHttpStatuses ?? input.history?.map(() => input.expectedAndAssertedHttpStatus) ?? []
    assert.ok(builds.every(code => code === 200))
    fixtures[key] = { hash: sha(filename), city: input.cityListResponse.data, player: input.playerId, builds }
  }
  const manifest = json(path.join(root, 'screenshot-manifest.json'))
  assert.ok(manifest && typeof manifest === 'object' && !Array.isArray(manifest))
  return { hashes, runners, sourceDrift, bundle, fixtures, manifest }
}

// Decode the original indexed images and reverse PNG row filters. No canvas or probe imports.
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
function readImages(repo, inputs) {
  const imagePaths = { decoration: 'city/city-wall-band-v1', roof: 'map/map-alliance-building-v1' }
  for (const { configId } of inputs.fixtures.north.city.buildings) {
    imagePaths[configId] = 'buildings/building-' + configId.replaceAll('_', '-') + '-v1'
  }
  same(Object.keys(imagePaths).length, 17)
  const images = new Map()
  for (const [key, relative] of Object.entries(imagePaths)) {
    const file = path.join(repo, 'client/assets/resources/ui/generated', relative + '.png')
    const bytes = readFileSync(file)
    const { width, height, at } = indexedAlpha(bytes)
    const size = [width, height]
    const { uuid, subMetas } = json(file + '.meta')
    assert.match(uuid, /^[0-9a-f-]{36}$/)
    const data = subMetas.f9941.userData
    const imported = { crop: [data.trimX, data.trimY, data.width, data.height],
      offset: [data.offsetX, data.offsetY], size: [data.rawWidth, data.rawHeight], rotated: data.rotated }
    same([imported.size, imported.rotated], [size, false])
    const native = 'assets/resources/native/' + uuid.slice(0, 2) + '/' + uuid + '.png'
    images.set(key, { meta: { uuid, native, sha256: hash(bytes), size, imported }, at })
  }
  // The probe archives PNG hashes but no mask file. Recheck the production mask
  // when the checkout still contains the exact recorded ArtFamilies.ts.
  const artPath = 'client/assets/scripts/game/art/ArtFamilies.ts'
  if (!inputs.sourceDrift.includes(artPath)) {
    const source = read(path.join(repo, artPath))
    const pattern = /\b([a-z0-9_]+):\s*\{\s*side:\s*(\d+),\s*edges:\s*\[([^\]]+)\]/g
    for (const [, key, side, data] of source.matchAll(pattern)) {
      if (!images.has(key)) continue
      const image = images.get(key)
      same(image.meta.size, [Number(side), Number(side)])
      const edges = data.split(',').map(part => part.trim()).filter(Boolean).map(Number)
      assert.ok(!image.mask && edges.length > 0 && edges.length % 2 === 0)
      image.mask = new Uint8Array(Number(side) ** 2)
      for (let i = 0; i < edges.length; i += 2) image.mask.fill(1, edges[i], edges[i + 1])
    }
    for (const key of [...Object.keys(faceSpots), 'wall']) assert.ok(images.get(key).mask, key + ' hit mask')
  }
  return images
}

// PNG integrity is independently checked even for hit screenshots without a
// capture-time digest. Never treat a calculated hash as an external reference.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})
function checkScreenshot(bytes, height) {
  same(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  same([bytes.readUInt32BE(8), bytes.toString('ascii', 12, 16)], [13, 'IHDR'])
  same([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [960, height])
  const channels = { 2: 3, 6: 4 }[bytes[25]]
  assert.ok(channels && bytes[24] === 8)
  same([...bytes.subarray(26, 29)], [0, 0, 0])
  const idat = []
  let ended = false
  for (let pos = 8; pos < bytes.length;) {
    const length = bytes.readUInt32BE(pos), end = pos + 8 + length
    assert.ok(!ended && end + 4 <= bytes.length, 'PNG chunk length')
    const tag = bytes.toString('ascii', pos + 4, pos + 8)
    let crc = 0xffffffff
    for (let i = pos + 4; i < end; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8)
    same((crc ^ 0xffffffff) >>> 0, bytes.readUInt32BE(end), 'PNG CRC32 ' + tag)
    if (tag === 'IDAT') idat.push(bytes.subarray(pos + 8, end))
    if (tag === 'IEND') {
      same(length, 0)
      ended = true
    }
    pos = end + 4
  }
  assert.ok(ended && idat.length > 0)
  const stride = 960 * channels + 1
  const pixels = inflateSync(Buffer.concat(idat), { maxOutputLength: stride * height })
  same(pixels.length, stride * height)
  for (let row = 0; row < pixels.length; row += stride) assert.ok(pixels[row] <= 4, 'PNG filter')
}
function verifyScreenshots(test, folder, report, manifest) {
  const names = test.wing
    ? ['city.png', 'before-dismiss.png', 'hit-wall-base.png', 'hit-wall-plate.png', 'hit-wall-old-site.png',
      'hit-wall-east-face.png', 'hit-wall-west-face.png', 'hit-wall-east-air.png', 'hit-wall-west-air.png']
    : ['city.png', 'hit-main_city-body.png', 'hit-main_city-mirror-face.png']
  if (test.city === 'north') names.push('hit-barracks-face.png', 'hit-wall-base.png', 'hit-wall-plate.png',
    'hit-wall-east-face.png', 'hit-wall-west-face.png')
  same(readdirSync(folder).filter(name => /\.png$/i.test(name)).sort(), names.sort())
  const output = {}
  const original = report.screenshot.path.replaceAll('\\', '/').split('/').slice(-2).join('/')
  same(original, test.name + '/city.png')
  for (const name of names) {
    const key = path.basename(folder) + '/' + name
    const bytes = readFileSync(path.join(folder, name))
    checkScreenshot(bytes, test.height)
    const digest = hash(bytes)
    if (name === 'city.png') same([bytes.length, digest], [report.screenshot.bytes, report.screenshot.sha256], key)
    if (manifest) same(digest, manifest[key], 'screenshot manifest ' + key)
    output[key] = digest
  }
  return output
}

function verifyReport(test, report, folder, inputs, images) {
  const { city, height, count, name } = test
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
  same(audit.runnerSha256, inputs.runners[test.runner], test.runner)
  same(audit.bundle, inputs.bundle, 'sourceAudit.bundle')
  same(audit.currentSourceHead, '32dea9130c76da4c461d4809f922eda677800afa')
  same(audit.isolatedWorktreeStatus.trim().split(/\r?\n/).map(line => line.trim()).sort(),
    Object.keys(sourcePaths).map(name => 'M client/assets/scripts/' + name).sort())
  same(audit.isolatedBuildHead, '37015cd8bb06da1cdd3454f90cc987f57afff97d')
  same(report.build, { tool: 'Cocos Creator 3.8.7', sourceHead: audit.isolatedBuildHead,
    wrapperExitCode: 0, cocosRawExitCode: 36, missingOrInvalidCount: 0, profilerDisabled: true })
  same(report.viewport, { width: 960, height, deviceScaleFactor: 1 })
  same(report.task, test.wing ? 'CITY-ART-04 A16 gate and plaque on mixed and south saved cities'
    : 'CITY-ART-04 A16 #2807 mirrored keep and gate click boundaries')
  assert.ok(Number.isFinite(Date.parse(report.finishedAtUtc)))
  same(fixture.id, 'city-art02-midgame-' + String(input.player).slice(-8))
  same(fixture.variant, city === 'starter' ? 'new-account' : city)
  same([fixture.permutation, fixture.gridSize, fixture.queues], [null, 6, input.city.queues])
  const buildings = input.city.buildings
  same(buildings.length, city === 'starter' ? 1 : 15)
  const keys = [...buildings.map(b => b.configId), 'decoration']
  same(Object.keys(audit.images).sort(), keys.sort())
  for (const key of keys) same(audit.images[key], images.get(key).meta, key + ' image or import mismatch')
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
  same(initializations, count)
  for (const route of ['/ops/app/version', '/guide/script']) same(report.requests.filter(req => req.path === route).length, count)
  for (const req of report.requests) {
    assert.match(req.path, /^\/[a-zA-Z0-9/-]+$/)
    assert.ok(req.method === 'GET' || (req.method === 'POST' && ['/ops/app/version', '/player/init', '/ops/track/batch', '/time/sync'].includes(req.path)))
  }
  assert.ok(report.fallbacks.every(req => req.method === 'GET' && fallbackPaths.includes(req.path)))
  for (const route of fallbackPaths) {
    const count = report.fallbacks.filter(req => req.path === route).length
    same(count, report.requests.filter(req => req.path === route).length, route)
  }
  assert.ok(report.requests.filter(r => r.path === '/city/list').length >= initializations)
  for (const route of fallbackPaths) same(report.fallbacks.filter(req => req.path === route).length, count, route)
  const summaryFiles = [folder + '.log', folder + '.txt'].filter(existsSync)
  for (const file of summaryFiles) {
    const summary = json(file)
    same([summary.exit, summary.cleanup, summary.requests, summary.fallbacks], [0, report.cleanup, report.requests.length, report.fallbacks.length])
    const recorded = summary.report.replaceAll('\\', '/').split('/').slice(-2).join('/')
    same(recorded, name + '/report.actual.json')
    for (const key of ['state', 'screenshot', 'error', 'blocked', 'failed', 'pageErrors', 'consoleErrors', 'deniedWrites']) {
      same(summary[key], report[key], 'log mismatch ' + key)
    }
  }
  const processExit = existsSync(folder + '.exit')
  if (processExit) same(read(folder + '.exit').trim(), '0', 'process exit')
  return { buildings, processExit, summary: summaryFiles.length > 0 }
}

function checkCorners(corners, bounds, reversed = false) {
  const [left, top, width, height] = bounds
  assert.ok(bounds.length === 4 && bounds.every(Number.isFinite) && width > 0 && height > 0)
  const [x0, x1] = reversed ? [left + width, left] : [left, left + width]
  const expected = [[x0, top], [x1, top], [x1, top + height], [x0, top + height]]
  same(corners.length, 4)
  corners.forEach((point, i) => samePoint(point, expected[i]))
}
function verifyFrame(frame, drawFrames, name, parent, key, images, subrect) {
  const { uuid, size, imported } = images.get(key).meta
  same([frame.name, frame.parent, frame.active, frame.enabled, frame.loaded, frame.rotated, frame.touches, frame.angle],
    [name, parent, true, true, true, false, [], 0])
  assert.ok(frame.opacity > 0 && frame.opacity <= 255)
  const crop = subrect ?? imported.crop
  same(frame.textureSize, size)
  same(frame.crop, crop, name + ' crop')
  same(frame.trim, Boolean(subrect))
  same(frame.originalSize, subrect ? crop.slice(2) : size)
  same(frame.offset, subrect ? [0, 0] : imported.offset)
  const [x, y, w, h] = crop
  assert.ok(crop.every(Number.isInteger) && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= size[0] && y + h <= size[1])
  checkCorners(frame.corners, frame.bounds, key === 'main_city')
  same([frame.imageId, frame.textureId], [uuid, uuid + '@6c48a'], key + ' texture')
  const draw = drawFrames.get(parent + '/' + name)
  assert.ok(draw, 'missing draw ' + parent + '/' + name)
  same([draw.imageId, draw.textureId], [frame.imageId, frame.textureId])
  const [dx, dy] = draw.atlasOffset
  assert.ok(Number.isInteger(dx) && Number.isInteger(dy))
  same(draw.crop, [x + dx, y + dy, w, h], name + ' atlas crop')
  same(typeof draw.packed, 'boolean')
  if (draw.packed) {
    same(draw.textureSize, [2048, 2048])
    assert.ok(dx >= 2 && dy >= 2 && dx + size[0] <= 2048 && dy + size[1] <= 2048)
  } else {
    same(draw.atlasOffset, [0, 0])
    same(draw.textureSize, size)
  }
  drawFrames.delete(parent + '/' + name)
}
function project(g, x, y) {
  const scale = g.sceneScale * g.zoom
  return [g.workOrigin[0] + (x - 500) * scale, g.workOrigin[1] + (y - 312.5) * scale]
}
function verifyGeometry(test, g, state, buildings, images, nodes, repo) {
  const starter = test.city === 'starter'
  for (const value of [g.viewport, g.canvas, g.content]) same(value, [960, test.height])
  same([g.dpr, g.viewAdjusted, g.zoom, g.sceneScale], [1, false, state.zoom, 0.96])
  near(g.zoom, test.height === 360 ? 0.6 : 0.95)
  const stage = g.hud.filter(([key]) => key === 'CityStage')
  same(stage.length, 1)
  samePoint(g.workOrigin, center(stage[0][1]))
  const byType = uniqueBy(g.buildings, row => row.type)
  const rows = uniqueBy(state.rows, row => row.id)
  const tiles = uniqueBy(state.tiles, tile => [tile.gridX, tile.gridY].join())
  const feet = uniqueBy(g.footprintRects, f => f.grid.join())
  const draws = uniqueBy(g.drawFrames, f => f.parent + '/' + f.name)
  uniqueBy(g.buildings, row => row.drawOrder)
  same([byType.size, rows.size, tiles.size, feet.size], [buildings.length, buildings.length, 36, 36])
  const occupied = uniqueBy(buildings, b => [b.gridX, b.gridY].join())
  for (const [grid, f] of feet) {
    same(f.grid.length, 2)
    assert.ok(f.grid.every(n => Number.isInteger(n) && n >= 0 && n < 6))
    const [[left, top], , [right, bottom]] = f.corners
    checkCorners(f.corners, [left, top, right - left, bottom - top])
    const tile = tiles.get(grid)
    const b = occupied.get(grid), active = Boolean(b), wall = b?.configId === 'wall'
    same([tile.labelAnchor, tile.nameplate, tile.icon, tile.towers, tile.nameLabel, tile.levelLabel],
      [active, active, active && !wall, wall ? Object.keys(towers).sort() : [], active, active])
  }
  const names = nodes.map(row => row.name)
  assert.ok(names.includes('CityStage') && !names.includes('OfflineReport') && !names.includes('离线汇总知道了'))
  same(names.filter(n => n.startsWith('GateTower')).sort(), starter ? [] : Object.keys(towers).sort())
  same(names.filter(n => n === 'BuildingIcon').length, starter ? 1 : 14)
  same(names.includes('GuideBubble'), starter)
  if (starter) {
    const guide = g.guide
    const first = json(path.join(repo, 'contract/config/guide.json')).rows[0]
    same([guide.active, guide.stepIndex, guide.text], [true, first.stepIndex, first.text])
    same([guide.overlapsMainCityIcon, guide.overlapsMainCityNameplate, guide.overlapsMainCityLabelAnchor], [false, false, false])
    assert.ok(guide.bubble.left >= guide.mainCityIcon.right + 11.99 && guide.next.top + 0.001 >= guide.textBox.bottom)
  }
  for (const b of buildings) {
    const r = byType.get(b.configId), row = rows.get(b.id), wall = b.configId === 'wall'
    const node = 'Grid-' + (b.gridY * 6 + b.gridX)
    same([r.id, r.name, r.level, r.grid, r.active, r.node, r.texture, r.iconActive],
      [b.id, b.name, b.level + '级', [b.gridX, b.gridY], true, node, !wall, !wall])
    same([row.configId, row.gridX, row.gridY, row.name, row.level, row.title],
      [b.configId, b.gridX, b.gridY, b.name, b.level, b.name + ' Lv' + b.level])
    assert.ok(Number.isInteger(r.drawOrder))
    samePoint(r.nodeLocal, r.plateLocal)
    samePoint(r.plateCenter, [r.world[0], test.height - r.world[1]])
    samePoint(r.plateCenter, [g.workOrigin[0] + g.zoom * r.nodeLocal[0], g.workOrigin[1] - g.zoom * r.nodeLocal[1]])
    samePoint(r.plateCenter, center(r.tile))
    const [[x, y], , [x1, y1]] = feet.get(r.grid.join()).corners
    samePoint([(x + x1) / 2, (y + y1) / 2], r.plateCenter)
    same(r.plateHit, r.plate)
    if (wall) {
      same(r.grid, test.wing ? savedSites[test.city].grid : [0, 0])
      samePoint(r.plateCenter, project(g, 321, 495.5))
      same(r.iconFrame, null)
      same(r.towers.map(t => t.name).sort(), Object.keys(towers).sort())
      for (const tower of r.towers) {
        verifyFrame(tower, draws, tower.name, node, 'wall', images, towers[tower.name])
        const west = tower.name === 'GateTowerWest'
        const towerX = center(tower.bounds)[0]
        assert.ok(west ? towerX < r.plateCenter[0] : towerX > r.plateCenter[0])
        same(g.hud.find(([name]) => name === tower.name)?.[1], tower.bounds)
      }
    } else {
      same(r.towers, [])
      verifyFrame(r.iconFrame, draws, 'BuildingIcon', node, r.type, images)
      same(r.iconScaleX, b.configId === 'main_city' ? -1 : 1)
      same(r.iconCorners, r.iconFrame.corners)
      same(r.icon, r.iconFrame.bounds)
    }
  }
  same(g.walls.map(w => w.name).sort(), [...walls].sort())
  for (const w of g.walls) {
    verifyFrame(w, draws, w.name, 'CityGrid', 'decoration', images, wallCrops[w.name])
    same(g.hud.find(([name]) => name === w.name)?.[1], w.bounds)
    if (w.name.endsWith('Wing')) {
      same([w.jamb, w.roof, w.relief], [null, null, false])
    } else {
      same(w.relief, true)
      const crop = w.name === 'CityWallWest' ? [72, 85, 220, 220] : [482, 85, 194, 220]
      verifyFrame(w.jamb, draws, 'GateJamb', w.name, 'decoration', images, crop)
      verifyFrame(w.roof, draws, 'GateRoof', w.name, 'roof', images, [52, 26, 35, 15])
    }
  }
  same(draws.size, 0, 'unbound draw frame')
  return { feet, byType, occupied }
}

// An untrimmed sprite covers its whole PNG even when the imported rect is
// tighter. Subframes cover only their own crop. The source corner order
// preserves the sign of the mirrored keep's horizontal transform.
function verifyPixel(sample, frame, image, part, point, clear, target) {
  const [[x0, y0], [x1], , [, y1]] = frame.corners
  const u = (point[0] - x0) / (x1 - x0), v = (point[1] - y0) / (y1 - y0)
  assert.ok(point.every(Number.isInteger) && u > 0 && u < 1 && v > 0 && v < 1)
  assert.ok(inside(point, frame.bounds, -1))
  if (target) {
    if (part !== 'air') near(point[0], Math.round(x0 + target[0] * (x1 - x0)), 3)
    near(point[1], Math.round(y0 + target[1] * (y1 - y0)), 3)
  }
  const crop = frame.trim ? frame.crop : [0, 0, ...image.meta.size]
  const [left, top, width, height] = crop
  function lookup(horizontal, transparent) {
    const x = Math.floor(left + horizontal * width), y = Math.floor(top + v * height)
    const alpha = image.at(x, y)
    assert.ok(transparent ? alpha === 0 : alpha >= 220, part + ' alpha ' + alpha)
    if (image.mask) same(image.mask[y * image.meta.size[0] + x], Number(!transparent), part + ' production mask')
    return { pixel: [x, y], alpha }
  }
  const expected = { part, point, ...lookup(u, clear), clear, crop, frame: frame.name }
  if (part.startsWith('mirror-')) expected.unmirrored = lookup(1 - u, !clear)
  same(sample, expected, frame.name + ' ' + part + ' independent PNG sample')
}
function verifySavedGate(test, g, report, wall) {
  const { gatePosition: gate, oldSiteControl: old } = report
  const site = savedSites[test.city]
  const original = project(g, ...site.origin)
  samePoint([g.dismissal.x, g.dismissal.y], [480, test.height / 2 + (test.height === 360 ? 66 : 86)])
  same([old.grid, old.workCenter], [site.grid, site.origin])
  samePoint(old.center, original)
  samePoint(old.radii, site.size.map(side => side * g.zoom * g.sceneScale / 2))
  same([old.original, old.chosen.point], [original.map(Math.round), original.map(Math.round)])
  same([old.substituted, old.reasons], [false, []])
  const [dx, dy] = original.map((v, i) => Math.abs(v - old.original[i]))
  near(old.chosen.norm, dx / old.radii[0] + dy / old.radii[1])
  near(old.chosen.distance, Math.hypot(dx, dy))
  assert.ok(old.chosen.norm < 1)
  const west = wall.towers.find(t => t.name === 'GateTowerWest').bounds
  const east = wall.towers.find(t => t.name === 'GateTowerEast').bounds
  const [x, y, w, h] = wall.plate
  const mid = x + w / 2
  assert.ok(west[0] + west[2] < mid && mid < east[0], 'gate caption outside opening')
  assert.ok(y <= east[1] + east[3] + 3 && y + h >= west[1] - 3, 'gate caption too far from towers')
  same(gate, { grid: site.grid, west, east, plate: wall.plate, plateCenterX: mid,
    westRight: west[0] + west[2], eastLeft: east[0], plateTop: y, plateBottom: y + h,
    westTop: west[1], eastBottom: east[1] + east[3], tolerancePx: 3, horizontal: true, vertical: true })
  same(report.counts, { clicks: 40, positive: 32, negative: 8, pixels: 8, successful: 40 })
}

function verifyClicks(test, clicks, points, g, geometry, images, report) {
  const { feet, occupied, byType } = geometry
  const events = uniqueBy(clicks, c => c.type + '/' + c.part)
  uniqueBy(clicks, c => c.observed.join())
  same(events.size, test.count)
  same(Object.keys(points).sort(), test.wing ? ['wall', ...walls].sort() : [...byType.keys()].sort())
  const frames = g.buildings.flatMap(b => b.iconActive ? [b.iconFrame] : b.towers)
  const counts = { positive: 0, negative: 0, opaque: 0, clear: 0, decoration: 0, towers: 0, oldSite: 0, mirror: 0 }
  const hits = (point, field) => g.buildings.filter(b => inside(point, b[field])).map(b => b.type)
  const diamonds = point => g.buildings.filter(b => diamond(point, feet.get(b.grid.join())) <= 1).map(b => b.type)
  const clearPoint = (point, frame, margin) => g.buildings.every(b => !inside(point, b.plateHit, margin)
    && !inside(point, b.plate, margin) && diamond(point, feet.get(b.grid.join())) > 1.02)
    && frames.every(other => other === frame || !inside(point, other.bounds, margin))
  const onScreen = point => {
    const bubble = g.guide?.bubble
    return inside(point, [0, 0, ...g.content], -1) && !(bubble && point[0] > bubble.left - 2 && point[0] < bubble.right + 2
      && point[1] > bubble.top - 2 && point[1] < bubble.bottom + 2)
  }
  function check(type, part, expectedPoint, positive, frame = null, target = null) {
    const id = type + '/' + part
    const c = events.get(id)
    assert.ok(c, 'missing event ' + id)
    events.delete(id)
    const row = byType.get(type), expected = positive ? row.id : null
    if (test.wing) {
      same(c.dismissal, g.dismissal, 'offline report dismissal')
      if (part === 'old-site') same(c.oldSite, report.oldSiteControl)
    }
    same([c.before, c.zoom, c.preflight.clear, c.expected], [null, g.zoom, true, expected], id + ' preflight')
    assert.ok(Number.isInteger(c.preflight.frame) && c.preflight.frame >= 0 && Number.isInteger(c.event.frame)
      && c.event.frame > c.preflight.frame, id + ' dispatch timing')
    samePoint(c.point, expectedPoint)
    samePoint(c.actual, c.point)
    const observed = c.actual.map(Math.trunc)
    same(c.observed, observed)
    assert.ok(onScreen(c.point) && onScreen(observed), id + ' clipped or covered by guide')
    const footHits = diamonds(observed), labelHits = hits(observed, 'plateHit')
    same([c.diamonds, c.plates], [diamonds(c.point), hits(c.point, 'plate')])
    same([c.actualDiamonds, c.actualPlates], [footHits, labelHits])
    const node = part === 'base' ? row.node : part === 'plate' ? row.node.replace('Grid-', 'LabelAnchor-') : 'CityStage'
    const tile = g.buildings.filter(b => inside(observed, b.tile)).sort((a, b) => b.drawOrder - a.drawOrder)[0]
    const dispatch = labelHits.length ? byType.get(labelHits[0]).node.replace('Grid-', 'LabelAnchor-') : tile?.node ?? 'CityStage'
    same([c.expectedNode, dispatch], [node, node], id + ' node from hit boxes')
    same(c.event.targets, [{ node, ui: [observed[0], test.height - observed[1]] }], id + ' dispatched touch')
    if (part === 'base') {
      same([c.diamonds, footHits, labelHits], [[type], [type], []])
    } else if (part === 'plate') {
      same([c.plates, labelHits], [[type], [type]])
    } else {
      same([c.diamonds, c.plates, footHits, labelHits], [[], [], [], []], id + ' isolation')
      const margin = part === 'old-site' ? 0 : frame?.trim ? 0.2 : 1
      assert.ok(clearPoint(observed, frame, margin), id + ' overlaps another target')
    }
    if (frame) {
      same(c.point, observed)
      const clear = part.endsWith('air') || part === 'sky'
      const key = part === 'decoration' ? 'decoration' : type
      verifyPixel(c.sample, frame, images.get(key), part, observed, clear, target)
      if (clear) counts.clear++
      else counts.opaque++
      if (part === 'decoration') counts.decoration++
      if (part.startsWith('mirror-')) counts.mirror++
      if (type === 'wall') counts.towers++
    } else same(c.sample, null)
    if (part === 'old-site') counts.oldSite++
    same([c.after.selectedId, c.after.visible, c.after.zoom, c.after.buildMode, c.after.viewAdjusted],
      [expected, positive, g.zoom, false, false], id + ' after')
    if (positive) {
      const b = occupied.get(row.grid.join())
      same(c.after.title, b.name + ' Lv' + b.level, id + ' selected title')
      counts.positive++
    } else counts.negative++
    for (const flag of ['precise', 'routed', 'isolated', 'selected', 'ok']) same(c[flag], true, id + ' ' + flag)
  }
  for (const row of g.buildings) {
    const { type } = row
    if (!test.wing || type === 'wall') {
      const samples = uniqueBy(points[type], point => point.part)
      const desired = type === 'wall' ? { 'west-face': null, 'west-air': null, 'east-face': null, 'east-air': null }
        : { face: faceSpots[type], air: [0.045, 0.055] }
      if (type === 'main_city') Object.assign(desired, keepSpots, { 'mirror-face': null, 'mirror-air': null })
      same([...samples.keys()].sort(), Object.keys(desired).sort())
      for (const [part, target] of Object.entries(desired)) {
        const sample = samples.get(part)
        const tower = part.startsWith('west-') ? 'GateTowerWest' : 'GateTowerEast'
        const frame = type === 'wall' ? row.towers.find(t => t.name === tower) : row.iconFrame
        same(events.get(type + '/' + part)?.sample, sample, type + ' ' + part + ' points.json')
        check(type, part, sample.point, !part.endsWith('air') && part !== 'sky', frame, target)
      }
    }
    check(type, 'base', row.plateCenter, true)
    check(type, 'plate', center(row.plate), true)
    if (type === 'wall') {
      const original = test.wing ? report.oldSiteControl.original : project(g, 368, 319).map(Math.round)
      check(type, 'old-site', original, false)
    }
  }
  const empty = g.footprintRects.filter(f => !occupied.has(f.grid.join())).map(f => {
    const [[left, top], , [right, bottom]] = f.corners
    return [Math.round((left + right) / 2), Math.round((top + bottom) / 2)]
  }).find(([x, y]) => x > 180 && x < 780 && y > 95 && y < test.height - 84 && onScreen([x, y])
    && clearPoint([x, y], null, 1) && !g.buildings.some(b => inside([x, y], b.tile, 1))
    && (!test.wing || Math.hypot(x - report.oldSiteControl.original[0], y - report.oldSiteControl.original[1]) > 2))
  assert.ok(empty, 'no independent empty plot')
  check('empty', 'plot', empty, false)
  for (const wall of g.walls) {
    const event = events.get(wall.name + '/decoration')
    if (test.wing) same(points[wall.name], [event.sample], wall.name + ' points.json')
    check(wall.name, 'decoration', event.sample.point, false, wall)
  }
  same(events.size, 0, 'unverified click')
  same([counts.positive, counts.negative, counts.opaque, counts.clear, counts.decoration, counts.towers, counts.oldSite, counts.mirror],
    test.wing ? [32, 8, 6, 2, 4, 4, 1, 0] :
      test.city === 'north' ? [50, 24, 24, 18, 4, 4, 1, 2] : [7, 8, 9, 3, 4, 0, 0, 2])
  return counts
}

function auditCase(test, folder, repo, inputs, images) {
  const load = name => json(path.join(folder, name + '.json'))
  const report = load('report.actual')
  const { buildings, processExit, summary } = verifyReport(test, report, folder, inputs, images)
  const g = load('geometry')
  const geometry = verifyGeometry(test, g, report.state, buildings, images, load('active-nodes.actual'), repo)
  if (test.wing) verifySavedGate(test, g, report, geometry.byType.get('wall'))
  const counts = verifyClicks(test, load('clicks'), load('points'), g, geometry, images, report)
  const screenshots = verifyScreenshots(test, folder, report, inputs.manifest)
  return { name: path.basename(folder), sourceHead: report.sourceAudit.currentSourceHead,
    clicks: test.count, ...counts, frames: g.drawFrames.length, packed: g.drawFrames.filter(d => d.packed).length,
    requests: report.requests.length, fallbacks: report.fallbacks.length, cleanup: true, processExit, summary, screenshots }
}
function errorInfo(error) {
  return { error: error.message.slice(0, 500), at: error.stack.split('\n').find(line => line.includes('audit-clicks.mjs:'))?.trim() }
}
function run() {
  assert.ok(process.argv.length === 3 && path.isAbsolute(process.argv[2]), 'Usage: node audit-clicks.mjs <absolute-evidence-directory>')
  const repo = findRepo()
  const inputs = readInputs(repo)
  const images = readImages(repo, inputs)
  const results = [], failures = [], missing = []
  for (const test of cases) {
    const folder = path.join(root, test.name)
    if (!existsSync(path.join(folder, 'report.actual.json'))) {
      missing.push(path.basename(folder))
      continue
    }
    try {
      results.push(auditCase(test, folder, repo, inputs, images))
    } catch (error) {
      failures.push({ name: path.basename(folder), ...errorInfo(error) })
    }
  }
  const heads = [...new Set(results.map(r => r.sourceHead))]
  const screenshots = Object.assign({}, ...results.map(r => r.screenshots))
  const sums = ['clicks', 'positive', 'negative', 'opaque', 'clear', 'decoration', 'towers', 'oldSite', 'mirror',
    'frames', 'packed', 'requests', 'fallbacks', 'cleanup', 'processExit', 'summary']
  const totals = Object.fromEntries(sums.map(key => [key, results.reduce((sum, r) => sum + Number(r[key]), 0)]))
  totals.screenshots = Object.keys(screenshots).length
  totals.manifestVerified = inputs.manifest ? totals.screenshots : 0
  totals.reportScreenshotVerified = results.length
  if (results.length === cases.length) {
    same([heads.length, totals.clicks, totals.positive, totals.negative, totals.screenshots, totals.cleanup], [1, 507, 363, 144, 87, 12])
    same([totals.oldSite, totals.towers, totals.decoration, totals.mirror], [9, 36, 48, 12])
  }
  const exit = failures.length ? 1 : missing.length ? 2 : 0
  return { exit, status: ['PASS', 'FAIL', 'INCOMPLETE'][exit], expected: cases.length, passed: results.length,
    missing, failures, totals, heads, sourceSHA256: inputs.hashes, runnerSHA256: inputs.runners, sourceDriftSinceCapture: inputs.sourceDrift,
    maskVerified: Boolean(images.get('main_city').mask), bundle: inputs.bundle,
    fixtureSHA256: Object.fromEntries(Object.entries(inputs.fixtures).map(([key, fixture]) => [key, fixture.hash])),
    imageSHA256: Object.fromEntries([...images].map(([key, image]) => [key, image.meta.sha256])),
    boundaries: { evidence: 'offline Chromium fixture replay', bundle: 'recorded SHA256 and wrapper receipt only',
      screenshots: inputs.manifest ? 'manifest, city report and PNG integrity' : 'city report and PNG integrity; hit hashes calculated only',
      roof: 'frame identity and source metadata only; no captured native roof digest',
      visualReview: 'NO_RUN', realBackend: 'NO_RUN', database: 'NO_RUN', wechat: 'NO_RUN' },
    results: results.map(({ screenshots, ...summary }) => summary), screenshots }
}
try {
  const result = run()
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.exit
} catch (error) {
  console.log(JSON.stringify({ exit: 1, status: 'FAIL', ...errorInfo(error) }))
  process.exitCode = 1
}
