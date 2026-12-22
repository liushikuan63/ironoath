// Node 20. Usage: node replay-full-2809.mjs <checkout> <fixture-output> <web-mobile>
// Read-only. Importing the probe directly would start its account and browser workflow.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { compileFunction } from 'node:vm'

assert.equal(process.argv.length, 5, 'Usage: node replay-full-2809.mjs <checkout> <fixture-output> <web-mobile>')
const [repo, evidence, web] = process.argv.slice(2).map(dir => realpathSync(dir))
process.chdir(repo)
const ts = createRequire(path.resolve('package.json'))('typescript')
const scene = 'tools/verify-city-full-city.mjs'
const mask = 'tools/lib/city-occlusion.py'
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const summary = read(path.join(evidence, 'fixture-summary.json'))
assert.ok(summary.ok && summary.browserClosed && !summary.errors.length)
assert.equal(hash(scene), summary.tools.scene, 'scene version')
assert.equal(hash(mask), summary.tools.mask, 'mask version')
assert.equal(hash('tools/lib/cocos-click.mjs'), summary.tools.click, 'click version')
for (const file of summary.bundle) assert.equal(hash(path.join(web, file.Path)), file.Hash.toLowerCase(), file.Path)

// Compile the production predicates alone. Neither top-level calls nor browser code are loaded.
const ast = ts.createSourceFile(scene, readFileSync(scene, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
assert.equal(ast.parseDiagnostics.length, 0)
const wanted = new Set(['GRID', 'towerSpecs', 'MIN_ZOOM', 'near', 'same', 'referenceZoom', 'buildingSources',
  'cityFailures', 'visibleQuad', 'matchesSource', 'towerPlaced', 'snapshotFailures'])
const declarations = []
for (const node of ast.statements) {
  const name = ts.isFunctionDeclaration(node) ? node.name.text : node.declarationList?.declarations[0].name.text
  if (wanted.delete(name)) declarations.push(node.getText(ast))
}
assert.equal(wanted.size, 0, 'missing predicates ' + [...wanted])
const bind = compileFunction([...declarations, 'const sources = buildingSources()',
  'return { sources, cityFailures, snapshotFailures, near, MIN_ZOOM, referenceZoom }'].join('\n'),
['ROOT', 'LAYOUT', 'intended', 'path', 'readFileSync', 'createHash'], { filename: scene })

// Use analyze_snapshot directly, since the CLI writes a JSON file. Decode all PNGs with Pillow.
function measure(shots, snapshots, viewport) {
  const python = [
    'import json, runpy, sys',
    'from PIL import Image',
    'analyze = runpy.run_path(sys.argv[1])["analyze_snapshot"]',
    'shots, snapshots, viewport = json.load(sys.stdin)',
    'for file in shots:',
    '    with Image.open(file) as image:',
    '        image.load()',
    '        if image.format != "PNG" or image.size != tuple(viewport): raise ValueError(file)',
    'for snapshot in snapshots:',
    '    result, code = analyze(snapshot)',
    '    print(json.dumps(dict(result, exitCode=code), allow_nan=False))',
  ].join('\n')
  const child = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-X', 'utf8', '-c', python, mask], {
    input: JSON.stringify([shots, snapshots, [viewport.width, viewport.height]]), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  })
  assert.equal(child.status, 0, child.error?.message || child.stderr)
  return child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
}

const phases = { initial: '', overview: '-overview', 'negative-academy': '-negative-academy', restored: '-restored-overview' }
const find = (rows, id) => rows.find(row => row.configId === id)
let rejected = 0
function checkMutations(initial, check, built) {
  function reject(reason, mutate) {
    const frame = structuredClone(initial)
    const { tiles, canvas, content, stagePosition, zoom } = frame
    const wall = find(tiles, 'wall')
    const center = canvas.left + canvas.width / 2 + (stagePosition[0] + wall.actualPosition.x * zoom) * canvas.width / content.width
    mutate(wall, find(tiles, 'main_city'), find(tiles, 'academy'), center)
    tiles.sort((a, b) => a.order[0] - b.order[0])
    const errors = check(frame, built, 'initial')
    assert.equal(errors.length, 1, JSON.stringify(errors))
    assert.match(errors[0], reason)
    rejected++
  }
  reject(/真实城墙未成对投影/, (wall, main, academy, center) => {
    for (const tower of wall.parts) for (const p of tower.screenCorners) p.x = center + (p.x - center) * 0.25
  })
  reject(/36格实际绘序/, (wall, main, academy) => {
    const first = main.order[0]
    main.order[0] = academy.order[0]
    academy.order[0] = first
  })
  reject(/真实城墙未成对投影/, wall => wall.parts.pop())
  reject(/源纹理、裁口/, wall => wall.parts[0].frameRect.x++)
  reject(/镜像/, (wall, main) => {
    main.scale[0] = 1
    main.screenCorners = [1, 0, 3, 2].map(i => main.screenCorners[i])
  })
  reject(/镜像/, (wall, main) => { main.screenCorners[0].roundTripDrift = 1 })
  reject(/标签可见性/, wall => { wall.labelActive[0] = false })
}

// Only the masks are exercised here. Place one 8x8 academy behind each tower and in the open gate.
function probes(frame) {
  const wall = find(frame.buildings, 'wall')
  const [west, east] = wall.parts.map(t => t.screenCorners)
  const pair = (a, w) => ({ phase: 'mask-control', canvas: frame.canvas, buildings: [a, w] })
  const academy = find(frame.buildings, 'academy')
  const covers = [west, [...west, ...east], east].map(points => {
    const mean = axis => points.reduce((sum, p) => sum + p[axis], 0) / points.length
    const screenCorners = [[-4, -4], [4, -4], [4, 4], [-4, 4]].map(([dx, dy]) => ({ x: mean('x') + dx, y: mean('y') + dy }))
    return pair({ ...academy, order: [0, 0], screenCorners }, wall)
  })
  const duplicate = pair(academy, { ...wall, parts: [wall.parts[0], wall.parts[0]] })
  const shared = pair({ ...academy, order: [wall.order[0], 99] }, wall)
  return [...covers, duplicate, shared]
}

const pending = new Set([360, 540, 600, 900].flatMap(h => ['north', 'south', 'mixed'].map(layout => h + '-' + layout)))
const ratios = []
let maxNormal = 0
for (const { layout, viewport, ok, reportSha256 } of summary.cases) {
  const key = viewport.height + '-' + layout
  assert.ok(ok && pending.delete(key), key)
  assert.equal(viewport.width, viewport.height === 900 ? 1440 : 960)
  const dir = path.join(evidence, key)
  const reportFile = path.join(dir, 'report.actual.json')
  assert.equal(hash(reportFile), reportSha256, key)
  const report = read(reportFile)
  assert.ok(report.ok && report.contextClosed && !report.errors.length && !report.blocked.length && !report.failures.length)
  assert.equal(report.layout, layout)
  assert.deepEqual(report.viewport, viewport)
  const fixture = 'tmp/city-art02-layouts-20261215-run02/' + layout + '.actual.json'
  assert.equal(hash(fixture), report.fixtureSha256)
  assert.equal(report.fixtureSha256, summary.fixtureSha256[layout])
  const city = read(fixture).cityListResponse.data
  const intended = Object.fromEntries(city.buildings.map(b => [b.configId, [b.gridX, b.gridY]]))
  const gate = bind(web, layout, intended, path, readFileSync, createHash)
  assert.deepEqual(gate.cityFailures(city), [])
  assert.deepEqual(gate.sources, report.sources)
  function verified(name) {
    const file = path.join(dir, name)
    assert.equal(hash(file), report.files[name], key + '/' + name)
    return file
  }
  const shots = Object.values(phases).map(suffix => verified('14-city-full' + suffix + '.png'))
  assert.equal(hash(shots[1]), hash(shots[3]), key + ' overview not restored')
  assert.notEqual(hash(shots[1]), hash(shots[2]), key + ' academy image unchanged')
  const snapshots = Object.keys(phases).map(phase => {
    const frame = read(verified('city-occlusion-' + phase + '-snapshot.json'))
    assert.equal(frame.phase, phase)
    assert.equal(frame.layout, layout)
    assert.deepEqual(frame.canvas, { left: 0, top: 0, ...viewport })
    assert.deepEqual(frame.built, city.buildings)
    assert.deepEqual(frame.buildings, frame.tiles.filter(t => t.drawable))
    assert.deepEqual(frame.identityErrors, [])
    assert.deepEqual(gate.snapshotFailures(frame, city.buildings, phase), [], key + '/' + phase)
    const steps = frame.metadata.steps
    assert.equal(steps.length, phase === 'initial' ? 0 : 3)
    let expected = gate.referenceZoom(frame.content.height)
    for (const step of steps) {
      expected = Math.max(gate.MIN_ZOOM, expected - 0.3)
      assert.ok(gate.near(step.expected, expected) && gate.near(step.observed, expected))
    }
    return frame
  })
  assert.deepEqual(snapshots[1].tiles, snapshots[3].tiles, key + ' restored tiles')
  checkMutations(snapshots[0], gate.snapshotFailures, city.buildings)
  const results = measure(shots, [...snapshots, ...probes(snapshots[0])], viewport)
  for (const [i, frame] of snapshots.entries()) {
    const result = results[i]
    const original = read(verified('city-occlusion-' + frame.phase + '.json'))
    assert.deepEqual(result, original, key + '/' + frame.phase + ' mask replay')
    assert.equal(result.buildings.length, 15)
    for (const row of result.buildings) assert.equal(row.sourcePngSha256, gate.sources[row.configId].sha256)
    if (frame.phase === 'negative-academy') {
      const academy = find(result.buildings, 'academy')
      assert.ok(!result.ok && result.exitCode === 1 && result.errors.length === 1 && !academy.ok)
      assert.ok(academy.occludedRatio > 0.2 && find(academy.occluders, 'main_city').overlapRatio > 0.2)
      ratios.push(academy.occludedRatio)
    } else {
      assert.ok(result.ok && result.exitCode === 0 && !result.errors.length)
      maxNormal = Math.max(maxNormal, result.maxObservedOcclusion)
    }
  }
  const [west, gap, east, duplicate, shared] = results.slice(4)
  assert.ok(gap.ok && gap.exitCode === 0 && gap.buildings[0].occludedPixels === 0)
  for (const hit of [west, east]) {
    assert.ok(hit.exitCode === 1 && find(hit.buildings[0].occluders, 'wall').overlapRatio > 0.2)
  }
  assert.match(duplicate.errors[0], /distinct west and east towers/)
  assert.match(shared.errors[0], /second building shares the wall cell/)
  assert.ok(duplicate.exitCode === 1 && shared.exitCode === 1)
  console.log(key, 'PASS', 'academy', ratios.at(-1).toFixed(6), 'west/gap/east', [west, gap, east].map(r => r.buildings[0].occludedPixels))
}
assert.equal(pending.size, 0, 'missing ' + [...pending])
console.log(JSON.stringify({ cases: ratios.length, screenshots: ratios.length * 4, masks: ratios.length * 4,
  maxNormal, academyRange: [Math.min(...ratios), Math.max(...ratios)], rejectedMutations: rejected,
  maskControls: ratios.length * 5 }))
