/** #2826. From release checkout: node compare-render.mjs <baseline-tree> <candidate-tree> <fresh-dir> */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Script } from 'node:vm'
import { chromium } from 'playwright'
import { clickNodeViaCocos } from '../../tools/lib/cocos-click.mjs'
import { hideGuideOverlay } from '../../tools/lib/guide-overlay.mjs'
import { observeNameplateIntersections } from '../../tools/lib/city-hud-edge-evidence.mjs'

const [oldRoot, newRoot, output] = process.argv.slice(2).map(p => path.resolve(p))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const fileHash = file => sha(readFileSync(file))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' })
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const adapter = 'tmp/city-art04-a16-20261222-run19/queue-fixture-adapter-2810.mjs'
const transport = 'tmp/city-art04-a16-20261222-run18/zoom-fixture-adapter-2809.mjs'
const zoomProbe = 'tools/verify-city-zoom-runtime.mjs'
const receipts = 'tmp/city-art08-a16-20261223-run02'
const dependencies = [adapter, transport, zoomProbe, 'tools/lib/cocos-click.mjs',
  'tools/lib/guide-overlay.mjs', 'tools/lib/city-hud-edge-evidence.mjs']
const hashes = files => Object.fromEntries(files.map(file => [file, fileHash(file)]))
const sourceHashes = hashes(dependencies)
assert.equal(sourceHashes[adapter], 'a6c0b6bbea52615d7c81b42eb9859dbcd11d3f809d19435c1a0275d794997bfa')
// Reuse the pinned, read-only mock routes and the real player dismissal path. Skip both CLI entry points.
const adapterSource = readFileSync(adapter, 'utf8')
const start = adapterSource.indexOf('function sections(bytes)')
const end = adapterSource.indexOf('async function dependencies(file)')
assert(start >= 0 && end > start)
const bindings = new Script(adapterSource.slice(start, end) + '\n;({ fixtureFor, setup, pageProgram, hashes })',
  { filename: adapter }).runInNewContext({ assert, Script, readFileSync, realpathSync, existsSync, createHash,
    transport, sha, path, URL }, { contextCodeGeneration: { strings: false, wasm: false } })
const bindPage = bindings.pageProgram(zoomProbe)
const durationMs = 5000
const warmupMs = 1600
const expected = {
  // Frozen copy of the #2825 candidate, verified byte for byte against the original receipts.
  before: { root: oldRoot, receipts: 'tmp/city-art05-a16-20261223-run01',
    manifest: '6fd5f729b7101b2ffefd94ec685792dbbd023897a2da936fd741497c1736f38b' },
  after: { root: newRoot, receipts, manifest: '9085e89a2a821edcf0efc92301ed1268828d20a0a2b2a0d8c53eef016ab5a17e' },
}
const web = root => path.join(root, 'client/build/web-mobile')

function listFiles(directory) {
  const output = []
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) visit(absolute)
      else output.push(absolute)
    }
  }
  visit(directory)
  return output.sort().map((absolute) => ({ path: path.relative(directory, absolute).replaceAll(path.sep, '/'),
    bytes: statSync(absolute).size, sha256: fileHash(absolute) }))
}

function freeze() {
  const builds = {}
  const head = git(newRoot, 'rev-parse', 'HEAD')
  assert.equal(head, '37015cd8bb06da1cdd3454f90cc987f57afff97d')
  for (const [stage, { root, receipts, manifest }] of Object.entries(expected)) {
    const files = read(receipts + '/inputs.json')
    const bundle = read(receipts + '/bundle.json')
    assert.equal(files.length, 8)
    assert.equal(bundle.length, 6)
    const list = listFiles(web(root))
    assert.equal(sha(JSON.stringify(list)), manifest)
    const sources = {}
    for (const { Path, Hash } of files) {
      const relative = path.relative(newRoot, Path).replaceAll(path.sep, '/')
      assert(relative.startsWith('client/assets/scripts/'))
      sources[relative] = fileHash(path.join(root, relative))
      assert.equal(sources[relative], Hash.toLowerCase())
      if (stage === 'after') assert.equal(fileHash(relative), sources[relative])
    }
    const keyOutputs = {}
    for (const { Path, Hash } of bundle) {
      keyOutputs[Path] = fileHash(path.join(web(root), Path))
      assert.equal(keyOutputs[Path], Hash.toLowerCase())
    }
    builds[stage] = { head, manifest, sources, keyOutputs, fileCount: list.length,
      webBytes: list.reduce((total, row) => total + row.bytes, 0) }
  }
  const changed = Object.keys(builds.after.sources).filter(key => builds.before.sources[key] !== builds.after.sources[key])
  assert.deepEqual(changed, ['client/assets/scripts/scene/CityPanelView.ts'])
  assert.deepEqual(hashes(dependencies), sourceHashes)
  return builds
}

// Capture the current device totals only after present(). A camera-less frame would otherwise repeat stale counters.
function sampleFrames(durationMs) {
  const { director, Director } = window.cc
  const device = director.root.device
  return new Promise((resolve, reject) => {
    let rendered = -1
    const frames = []
    const mark = () => { rendered = director.getTotalFrames() }
    const stop = error => {
      clearTimeout(timer)
      director.off(Director.EVENT_AFTER_RENDER, mark)
      director.off(Director.EVENT_AFTER_DRAW, collect)
      if (error) reject(error)
      else resolve(frames)
    }
    const collect = () => {
      const frame = director.getTotalFrames()
      if (frame !== rendered) return
      const now = performance.now()
      const memory = device.memoryStatus
      frames.push([frame, now, device.numDrawCalls, device.numInstances, device.numTris,
        memory.textureSize, memory.bufferSize])
      if (now - frames[0][1] >= durationMs) stop()
    }
    const timer = setTimeout(() => stop(new Error('missing presented frames: ' + frames.length)), durationMs + 12000)
    director.on(Director.EVENT_AFTER_RENDER, mark)
    director.on(Director.EVENT_AFTER_DRAW, collect)
  })
}

function snapshot() {
  const cc = window.cc
  const city = cc.director.getScene().getComponentInChildren('CityPanelView')
  const ground = city.stage.getChildByName('CityGrid').getChildByName('Ground')
  const groundLayers = []
  function scan(node) {
    if (node.getComponent('cc.Graphics')?.enabledInHierarchy) groundLayers.push(node.name)
    for (const child of node.children) scan(child)
  }
  scan(ground)
  const gl = cc.director.root.device.gl
  const debugInfo = gl?.getExtension('WEBGL_debug_renderer_info')
  const originals = new Map(), atlases = new Map()
  const count = (set, texture, name) => {
    if (!set.has(texture)) set.set(texture, { width: texture.width, height: texture.height, names: [] })
    set.get(texture).names.push(name)
  }
  const walk = node => {
    if (!node.activeInHierarchy) return
    const sprite = node.getComponent('cc.Sprite')
    if (sprite?.enabledInHierarchy && sprite.spriteFrame?.texture && sprite.color.a > 0) {
      const frame = sprite.spriteFrame
      // Creator 3.8.7 keeps the pre-atlas texture on the original frame record.
      const original = frame.original?._texture ?? frame.texture
      count(originals, original, node.name)
      if (frame.texture !== original) count(atlases, frame.texture, node.name)
    }
    for (const child of node.children) walk(child)
  }
  walk(city.node)
  return {
    groundLayers, engine: cc.ENGINE_VERSION ?? cc.VERSION, renderer: debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
    api: gl?.getParameter(gl.VERSION), dpr: devicePixelRatio, pixels: [innerWidth, innerHeight], visibility: document.visibilityState,
    zoom: city.zoom, adjusted: city.viewAdjusted, selected: city.selectedId, reference: city.referenceStage,
    grid: city.gridTiles.length, names: city.gridTiles.filter(t => t.nameplate.activeInHierarchy).length,
    buildings: city.resp.buildings.map(b => [b.id, b.configId, b.gridX, b.gridY, b.level]),
    originalTextures: [...originals.values()], dynamicAtlases: [...atlases.values()],
  }
}

function summary(values) {
  const sorted = values.slice().sort((a, b) => a - b)
  const value = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { min: sorted[0], median: value(.5), p95: value(.95), max: sorted.at(-1) }
}
function measure(frames) {
  assert(frames.length > 1)
  for (const [i, row] of frames.entries()) {
    assert(row.length === 7 && row.every(Number.isFinite) && row[2] > 0 && row[4] > 0 && row[5] > 0)
    if (i > 0) assert(row[0] === frames[i - 1][0] + 1 && row[1] > frames[i - 1][1], 'missing frame')
  }
  const times = frames.slice(1).map((row, i) => row[1] - frames[i][1])
  const elapsed = frames.at(-1)[1] - frames[0][1]
  assert(elapsed >= durationMs)
  const counters = ['drawCalls', 'instances', 'triangles', 'textureBytes', 'bufferBytes']
  return { intervals: times.length, elapsed, fps: 1000 * times.length / elapsed, gapMs: summary(times),
    over50ms: times.filter(t => t > 50).length, ...Object.fromEntries(counters.map((key, i) => [key, summary(frames.map(r => r[i + 2]))])) }
}

function resources(root, requested, shot) {
  let fileBytes = 0, pngBytes = 0, rgba8Bytes = 0
  const images = []
  for (const [name, hash] of Object.entries(requested)) {
    const bytes = readFileSync(path.join(root, name))
    assert.equal(sha(bytes), hash)
    fileBytes += bytes.length
    if (name.endsWith('.png')) {
      assert.equal(bytes.readUInt32BE(0), 0x89504e47)
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
      pngBytes += bytes.length
      rgba8Bytes += width * height * 4
      images.push({ name, width, height, bytes: bytes.length })
    }
  }
  const rgba = entries => entries.reduce((s, item) => s + item.width * item.height * 4, 0)
  return { fileBytes, pngBytes, rgba8Bytes, images, citySpriteRGBA8: rgba(shot.originalTextures), atlasRGBA8: rgba(shot.dynamicAtlases) }
}

async function run(browser, stage, height, round) {
  const fixture = bindings.fixtureFor('north')
  const name = [round, stage, height].join('-')
  const { web: root, out, http, ws, audit } = bindings.setup(fixture, web(expected[stage].root), path.join(output, name))
  mkdirSync(out)
  const context = await browser.newContext({ viewport: { width: 960, height }, deviceScaleFactor: 1, serviceWorkers: 'block' })
  const report = { name, round, stage, height, audit, status: 'FAIL', failedRequests: [] }
  try {
    await context.route(() => true, http)
    await context.routeWebSocket(() => true, ws)
    await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), fixture.deviceId)
    const page = await context.newPage()
    page.on('requestfailed', req => report.failedRequests.push(new URL(req.url()).pathname))
    const { errors, openCity, modalExitEvidence } = bindPage(page, { clickNodeViaCocos, hideGuideOverlay, observeNameplateIntersections })
    Object.assign(report, { errors, modalExitEvidence })
    await openCity()
    await page.waitForTimeout(warmupMs)
    const shot = report.snapshot = await page.evaluate(snapshot)
    assert.deepEqual(shot.pixels, [960, height])
    assert.equal(shot.engine, '3.8.7')
    assert.equal(shot.dpr, 1)
    assert.equal(shot.visibility, 'visible')
    assert.equal(shot.reference, true)
    assert.equal(shot.grid, 36)
    assert.equal(shot.names, 15)
    assert.deepEqual(shot.groundLayers, stage === 'before' ? ['CityPaving', 'EastLane', 'GateShadows'] : ['CityPaving'])
    assert.equal(shot.zoom, height === 360 ? .6 : .95)
    assert.equal(shot.adjusted, false)
    assert.equal(shot.selected, null)
    assert.deepEqual(shot.buildings, Array.from(fixture.city.buildings, b => [b.id, b.configId, b.gridX, b.gridY, b.level]))
    const cdp = await context.newCDPSession(page)
    report.heapBefore = await cdp.send('Runtime.getHeapUsage')
    const frames = await page.evaluate(sampleFrames, durationMs)
    report.heapAfter = await cdp.send('Runtime.getHeapUsage')
    report.framesHash = sha(JSON.stringify(frames))
    writeFileSync(path.join(out, 'frames.json'), JSON.stringify(frames) + '\n', { flag: 'wx' })
    report.sample = measure(frames)
    report.resources = resources(root, audit.files, shot)
    assert(report.resources.images.length > 0 && report.resources.citySpriteRGBA8 > 0)
    assert(shot.originalTextures.some(t => t.names.includes('CityReferenceScene') && t.width === 1536 && t.height === 1024))
    report.image = sha(await page.screenshot({ path: path.join(out, 'city.png') }))
    report.click = await clickNodeViaCocos(page, { name: 'ZoomInButton', within: 'city' })
    assert.equal(report.click.clicked, true)
    await page.waitForFunction(z => window.cc.director.getScene().getComponentInChildren('CityPanelView').zoom > z, shot.zoom)
    report.zoomAfter = (await page.evaluate(snapshot)).zoom
    assert(audit.api['GET /city/list'] > 0 && audit.binds > 0)
    assert(errors.length === 0 && audit.blocked.length === 0 && report.failedRequests.length === 0)
    report.status = 'PASS'
    console.log(name, shot.renderer, report.sample.fps.toFixed(2), report.sample.drawCalls, report.sample.textureBytes.max)
    return { name, height, stage, round, renderer: shot.renderer, api: shot.api, ...report.sample }
  } catch (error) {
    report.error = error.stack
    throw error
  } finally {
    await context.close()
    report.cleanup = true
    write(path.join(out, 'report.json'), report)
  }
}

assert(!existsSync(output))
const builds = freeze()
mkdirSync(output)
const result = { scope: 'LOCAL_WEB_MOBILE', head: git('.', 'rev-parse', 'HEAD'), fixture: bindings.hashes.north,
  durationMs, warmupMs, sourceHashes, builds, runs: [], status: 'FAIL' }
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--disable-quic',
  '--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
try {
  result.chromium = browser.version()
  for (const height of process.argv[5] === '--short' ? [360] : [360, 540, 600]) {
    for (const [round, order] of [['AB', ['before', 'after']], ['BA', ['after', 'before']]]) {
      for (const stage of order) result.runs.push(await run(browser, stage, height, round))
    }
  }
  assert.equal(new Set(result.runs.map(r => r.renderer)).size, 1)
  assert.equal(new Set(result.runs.map(r => r.api)).size, 1)
  assert(result.runs[0].renderer && result.runs[0].api)
  assert.deepEqual(freeze(), builds)
  result.status = 'PASS'
} finally {
  await browser.close()
  result.cleanup = !browser.isConnected()
  write(path.join(output, 'measurements.json'), result)
}
