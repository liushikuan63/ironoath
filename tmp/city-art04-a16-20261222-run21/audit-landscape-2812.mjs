/** #2812 offline landscape audit. Node 20 + Python/Pillow. Reads one local fixture only. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const viewports = [[960, 360], [960, 540], [960, 600], [960, 640], [1440, 900], [1688, 780]]
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const near = (a, b, delta = 0.0001) => Number.isFinite(a) && Math.abs(a - b) <= delta
const round = value => Math.round(value * 10000) / 10000
const limits = {
  minVisiblePixels: 100, minVisibleShare: 0.025, minSpriteShare: 0.99,
  maxDarkShare: 0.2, maxDarkRun: 3, maxDominantShare: 0.85, minChangeShare: 0.005,
}

// Keep the plan independent of the recorder. Zoom-out is still clicked at the 360px clamp.
function plan(width, height) {
  const logical = 960 * height / width
  const initial = Math.min(0.95, Math.max(0.6, 0.6 + (logical - 360) * 0.35 / 180))
  const steps = [['initial', initial]]
  if (initial > 0.9) steps.push(['zoom-065', 0.65])
  steps.push(['minimum', 0.6], ['returned-main', initial])
  return steps.map(([phase, zoom]) => ({ phase, zoom, file: width + 'x' + height + '-' + phase + '.png' }))
}

function checkMatrix(receipt, files) {
  assert.equal(receipt.scope, 'LOCAL_FIXTURE_LANDSCAPE')
  assert.equal(receipt.status, 'FIXTURE_PASS')
  assert.ok(['north', 'partial'].includes(receipt.layout) && receipt.cleanup === true && !receipt.error)
  assert.deepEqual(receipt.errors, [])
  assert.deepEqual(receipt.audit?.blocked, [])
  assert.deepEqual(receipt.viewports.map(v => [v.viewport.width, v.viewport.height]), viewports, 'six viewport matrix')
  const expected = viewports.flatMap(([w, h]) => plan(w, h).map(step => step.file)).sort()
  assert.equal(expected.length, 22)
  assert.deepEqual(Object.keys(receipt.screenshots).sort(), expected, 'screenshot index')
  assert.deepEqual(files.filter(file => /\.png$/i.test(file)).sort(), expected, 'PNG file set')
  for (const { viewport, shots } of receipt.viewports) {
    const steps = plan(viewport.width, viewport.height)
    assert.deepEqual(shots.map(s => [s.phase, s.screenshot]), steps.map(s => [s.phase, s.file]), 'capture phases')
  }
}

// Verify CRCs and force full pixel decoding from the same bytes whose SHA was checked.
const decoder = [
  'from io import BytesIO',
  'from PIL import Image',
  'import sys',
  'source = BytesIO(sys.stdin.buffer.read())',
  'with Image.open(source, formats=["PNG"]) as im:',
  '    if im.n_frames != 1: raise ValueError("unexpected APNG")',
  '    im.verify()',
  'source.seek(0)',
  'with Image.open(source, formats=["PNG"]) as im:',
  '    sys.stdout.buffer.write(im.convert("RGBA").tobytes())',
].join('\n')

function imageBytes(png, shot, hash, width, height) {
  const digest = sha256(png)
  assert.equal(shot.sha256, digest, 'shot SHA256')
  assert.equal(hash, digest, 'index SHA256')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG signature')
  assert.equal(png.readUInt32BE(16), width, 'PNG width')
  assert.equal(png.readUInt32BE(20), height, 'PNG height')
  const size = width * height * 4
  const child = spawnSync('python', ['-I', '-B', '-c', decoder], {
    input: png, maxBuffer: size + 65536, windowsHide: true, timeout: 15000,
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0, 'Pillow decode: ' + child.stderr.toString().slice(-350))
  assert.equal(child.stdout.length, size, 'RGBA byte count')
  return child.stdout
}

function sprite(node) {
  return node.active === true && node.spriteEnabled === true && node.alpha > 0 && node.crop?.length === 4
    && node.crop[2] > 0 && node.crop[3] > 0 && node.css && node.css.right > node.css.left && node.css.bottom > node.css.top
}

function projection(shot, step, width, height, first) {
  const scale = width / 960
  const logicalHeight = height / scale
  const terrainWidth = Math.max(960, logicalHeight * 1.6)
  const terrainHeight = terrainWidth / 1.5
  const screen = shot.screenViewport
  assert.ok(screen?.verified && near(screen.width, width) && near(screen.height, height)
    && near(screen.x, width / 2) && near(screen.y, height / 2), 'canvas viewport')
  assert.ok(near(shot.width, 960) && near(shot.height, logicalHeight), 'logical viewport')
  assert.ok(near(shot.zoom, step.zoom) && near(shot.expected, step.zoom), 'zoom')
  assert.equal(shot.viewAdjusted, step.phase === 'minimum' || step.phase === 'zoom-065', 'camera state')
  if (step.phase !== 'initial') {
    assert.ok(shot.point?.clicked === true && shot.point.verified === true, 'missing verified click')
  }
  if (step.phase === 'returned-main') {
    assert.ok(near(shot.stageX, first.stageX, 1) && near(shot.stageY, first.stageY, 1), 'return framing')
  }
  assert.ok(shot.reference?.drawable && near(shot.reference.width, terrainWidth) && near(shot.reference.height, terrainHeight)
    && near(shot.terrainWidth, terrainWidth) && near(shot.terrainHeight, terrainHeight), 'reference extent')
  const w = terrainWidth * step.zoom * scale
  const h = terrainHeight * step.zoom * scale
  const x = width / 2 + shot.stageX * scale
  const y = height / 2 - shot.stageY * scale
  assert.ok(Math.abs(x - width / 2) <= Math.max(0, (w - width) / 2) + 0.1
    && Math.abs(y - height / 2) <= Math.max(0, (h - height) / 2) + 0.1, 'stage bounds')
  assert.ok(shot.background.some(n => n.active && near(n.scaleX, step.zoom) && near(n.scaleY, step.zoom)
    && near(n.x, shot.stageX) && near(n.y, shot.stageY)), 'stage transform')
  // Match physical bounds and dimensions, never a renderer-specific node name.
  const reference = shot.background.find(n => sprite(n) && near(n.width, terrainWidth) && near(n.height, terrainHeight)
    && near(n.css.left, x - w / 2, 0.1) && near(n.css.right, x + w / 2, 0.1)
    && near(n.css.top, y - h / 2, 0.1) && near(n.css.bottom, y + h / 2, 0.1))
  assert.ok(reference, 'reference projection')
  return reference.css
}

function masks(shot, width, height) {
  const scenery = new Uint8Array(width * height)
  const ui = new Uint8Array(width * height)
  function paint(mask, left, top, right, bottom) {
    const x0 = Math.max(0, Math.floor(left)), x1 = Math.min(width, Math.ceil(right))
    const y0 = Math.max(0, Math.floor(top)), y1 = Math.min(height, Math.ceil(bottom))
    if (x1 <= x0) return
    for (let y = y0; y < y1; y++) mask.fill(1, y * width + x0, y * width + x1)
  }
  // A full-canvas Graphics fill or an input-only UITransform is not scenery.
  for (const node of shot.background.filter(sprite)) {
    const { left, top, right, bottom } = node.css
    assert.ok([left, top, right, bottom].every(Number.isFinite), 'invalid sprite projection')
    paint(scenery, left, top, right, bottom)
  }
  const padding = Math.ceil(width / 960)
  function exclude(item) {
    if (!item || typeof item !== 'object' || item.active === false || item.drawable === false) return
    const box = item.fullBox || item.box
    if (!box) {
      for (const part of Object.values(item)) exclude(part)
      return
    }
    const { x, y, width: w, height: h } = box
    assert.ok(box.verified && [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0, 'invalid HUD projection')
    paint(ui, x - w / 2 - padding, y - h / 2 - padding, x + w / 2 + padding, y + h / 2 + padding)
  }
  assert.ok(shot.hud?.nav?.drawable && shot.hud.header?.drawable, 'HUD projections missing')
  exclude(shot.hud)
  return { scenery, ui }
}

// Split at the actual projection. A center band cannot compensate for one uncovered corner.
// Frames without a vertical gap still get edge samples, including exposed lateral wings.
function regions(ref, width, height) {
  const top = Math.floor(ref.top + 1e-5) - 1
  const bottom = height - Math.ceil(ref.bottom - 1e-5) - 1
  const depth = Math.round(Math.min(height / 4, width / 10))
  const left = ref.left > 4 ? Math.floor(ref.left) : Math.round(width / 6)
  const right = ref.right < width - 4 ? Math.ceil(ref.right) : width - Math.round(width / 6)
  const bands = []
  for (const [edge, gap] of [['top', top], ['bottom', bottom]]) {
    const size = gap > 0 ? gap : depth
    const y0 = edge === 'top' ? 0 : height - size
    for (const [part, x0, x1] of [['Left', 0, left], ['', left, right], ['Right', right, width]]) {
      bands.push({ name: edge + part, exposed: gap > 0, bounds: [x0, y0, x1, y0 + size] })
    }
  }
  return bands
}

function measure({ pixels, scenery, ui, width }, { name, bounds }) {
  const [x0, y0, x1, y1] = bounds
  const span = Math.round(2 * width / 960)
  const colors = new Map()
  let visible = 0, covered = 0, dark = 0, alpha = 0, dominant = 0
  let rows = 0, darkRun = 0, xPairs = 0, yPairs = 0, changeX = 0, changeY = 0
  const changed = (a, b) => Math.abs(pixels[a] - pixels[b]) >= 2 || Math.abs(pixels[a + 1] - pixels[b + 1]) >= 2
    || Math.abs(pixels[a + 2] - pixels[b + 2]) >= 2
  for (let y = y0; y < y1; y++) {
    let rowPixels = 0, rowDark = 0
    for (let x = x0; x < x1; x++) {
      const p = y * width + x
      if (ui[p]) continue
      const i = p * 4
      const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2]
      visible++
      rowPixels++
      covered += scenery[p]
      if (pixels[i + 3] < 250) alpha++
      // c182 backing RGB 22/18/16 darkens to 16/13/11 beneath the translucent header.
      if (red <= 25 && green <= 22 && blue <= 20) {
        dark++
        rowDark++
      }
      const color = (red << 16) | (green << 8) | blue
      const count = (colors.get(color) || 0) + 1
      colors.set(color, count)
      dominant = Math.max(dominant, count)
      if (x >= x0 + span && !ui[p - span]) {
        xPairs++
        if (changed(i, i - span * 4)) changeX++
      }
      if (y >= y0 + span && !ui[p - span * width]) {
        yPairs++
        if (changed(i, i - span * width * 4)) changeY++
      }
    }
    rows = rowPixels >= 10 && rowDark >= 0.9 * rowPixels ? rows + 1 : 0
    darkRun = Math.max(darkRun, rows)
  }
  const total = (x1 - x0) * (y1 - y0)
  const ratio = count => count / Math.max(visible, 1)
  const dx = changeX / Math.max(xPairs, 1), dy = changeY / Math.max(yPairs, 1)
  const defects = []
  if (visible < limits.minVisiblePixels || visible < total * limits.minVisibleShare || Math.min(xPairs, yPairs) < 40) {
    defects.push('insufficient-visible-sample')
  }
  if (ratio(covered) < limits.minSpriteShare) defects.push('uncovered-projection')
  if (alpha) defects.push('transparent-pixels')
  if (ratio(dark) > limits.maxDarkShare || darkRun > limits.maxDarkRun) defects.push('dark-band')
  if (ratio(dominant) > limits.maxDominantShare || Math.min(dx, dy) < limits.minChangeShare) defects.push('flat-texture')
  return { name, bounds, visible, masked: total - visible, coverage: round(ratio(covered)), dark: round(ratio(dark)),
    darkRun, dominant: round(ratio(dominant)), dx: round(dx), dy: round(dy), defects }
}

function inspect(shot, ref, width, height, pixels) {
  const frame = { width, pixels, ...masks(shot, width, height) }
  const bands = regions(ref, width, height)
  const samples = bands.map(band => measure(frame, band))
  const failed = samples.filter(sample => sample.defects.length).map(sample => sample.name)
  return { screenshot: shot.screenshot, sha256: shot.sha256, zoom: shot.zoom, canvas: [width, height],
    reference: [ref.left, ref.top, ref.right, ref.bottom].map(round),
    verticalExposure: bands.some(band => band.exposed), samples, failed }
}

function audit(directory) {
  const root = path.resolve(directory)
  assert.ok(!root.startsWith('\\\\') && lstatSync(root).isDirectory(), 'expected one local directory')
  const read = name => {
    const file = path.join(root, name)
    assert.ok(lstatSync(file).isFile(), 'expected regular file: ' + name)
    return readFileSync(file)
  }
  const manifest = read('landscape-fixture-audit.json')
  const receipt = JSON.parse(manifest.toString('utf8'))
  checkMatrix(receipt, readdirSync(root))
  const frames = []
  for (const { viewport, shots } of receipt.viewports) {
    const { width, height } = viewport
    for (const [index, step] of plan(width, height).entries()) {
      const shot = shots[index]
      try {
        const ref = projection(shot, step, width, height, shots[0])
        const pixels = imageBytes(read(step.file), shot, receipt.screenshots[step.file], width, height)
        frames.push(inspect(shot, ref, width, height, pixels))
      } catch (error) {
        throw new Error(step.file + ': ' + error.message)
      }
    }
  }
  const failed = frames.filter(f => f.failed.length).map(f => f.screenshot)
  const exposed = frames.filter(f => f.verticalExposure).length
  assert.equal(exposed, 9, 'exposed vertical bands in the six-view camera plan')
  return { status: failed.length ? 'FAIL' : 'PASS', scope: 'OFFLINE_LANDSCAPE_PIXELS', layout: receipt.layout,
    manifestSha256: sha256(manifest), viewports: receipt.viewports.length, screenshots: frames.length, exposed,
    checkedRegions: frames.reduce((n, f) => n + f.samples.length, 0), failed, limits, frames }
}

function selfTest() {
  const controls = []
  function reject(label, fn) {
    assert.throws(fn, undefined, label)
    controls.push(label)
  }
  const matrix = viewports.map(([width, height]) => ({ viewport: { width, height },
    shots: plan(width, height).map(step => ({ phase: step.phase, screenshot: step.file })) }))
  const files = matrix.flatMap(v => v.shots.map(s => s.screenshot))
  const receipt = { scope: 'LOCAL_FIXTURE_LANDSCAPE', status: 'FIXTURE_PASS', cleanup: true, layout: 'north',
    viewports: matrix, errors: [], audit: { blocked: [] }, screenshots: Object.fromEntries(files.map(f => [f, 'hash'])) }
  checkMatrix(receipt, files)
  reject('missing-viewport', () => checkMatrix({ ...receipt, viewports: matrix.slice(1) }, files))
  reject('missing-png', () => checkMatrix(receipt, files.slice(1)))
  const duplicate = structuredClone(receipt)
  duplicate.viewports[1].shots[2] = duplicate.viewports[1].shots[1]
  reject('duplicate-phase', () => checkMatrix(duplicate, files))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const digest = sha256(png)
  assert.deepEqual([...imageBytes(png, { sha256: digest }, digest, 1, 1)], [0, 0, 0, 255])
  reject('wrong-sha', () => imageBytes(png, { sha256: digest }, 'bad', 1, 1))
  reject('wrong-ihdr', () => imageBytes(png, { sha256: digest }, digest, 1, 2))
  const width = 960, height = 540
  const ref = { left: 192, top: 78, right: 768, bottom: 462 }
  const stage = { active: true, x: 0, y: 0, scaleX: 0.6, scaleY: 0.6 }
  const center = { active: true, spriteEnabled: true, alpha: 255, width, height: 640, css: ref, crop: [0, 0, 1536, 1024] }
  const extension = { ...center, width: 1600, height: 900, css: { left: 0, top: 0, right: width, bottom: height } }
  const shot = { zoom: 0.6, expected: 0.6, width, height, stageX: 0, stageY: 0, viewAdjusted: true,
    point: { clicked: true, verified: true }, terrainWidth: width, terrainHeight: 640,
    screenViewport: { verified: true, x: 480, y: 270, width, height }, reference: { drawable: true, width, height: 640 },
    background: [stage, center, extension], hud: {
      header: { drawable: true, box: { verified: true, x: 150, y: 16, width: 240, height: 28 } },
      nav: { drawable: true, box: { verified: true, x: 480, y: 506, width: 900, height: 52 } },
    } }
  const check = patch => projection({ ...shot, ...patch }, plan(width, height)[2], width, height)
  assert.deepEqual(check({}), ref)
  reject('wrong-zoom', () => check({ zoom: 0.65 }))
  reject('wrong-screen', () => check({ screenViewport: { ...shot.screenViewport, height: 640 } }))
  reject('wrong-projection', () => check({ background: [stage, { ...center, css: { ...ref, top: 0 } }] }))
  const { ui } = masks(shot, width, height)
  const pixels = Buffer.alloc(width * height * 4)
  function paint(color) {
    for (let i = 0; i < ui.length; i++) {
      const x = i % width, y = Math.floor(i / width)
      const texture = (0x807080 + ((x * 7 + y * 11) % 29) * 0x010101) >>> 0
      const rgb = color(x, y, texture, ui[i])
      pixels.writeUInt32BE(rgb * 256 + 255, 4 * i)
    }
  }
  const sample = (patch = {}) => inspect({ ...shot, ...patch }, ref, width, height, pixels)
  const defective = (label, frame, defect, expected) => {
    const found = frame.samples.filter(s => s.defects.includes(defect)).map(s => s.name)
    assert.deepEqual(found, expected, label)
    controls.push(label)
  }
  const all = ['topLeft', 'top', 'topRight', 'bottomLeft', 'bottom', 'bottomRight']
  paint((x, y, texture, hidden) => hidden ? 0x161210 : texture)
  assert.deepEqual(sample().failed, [], 'textured pixels with HUD obstruction')
  defective('geometry-gap', sample({ background: [stage, center] }), 'uncovered-projection', all)
  const covered = { drawable: true, box: { verified: true, x: 480, y: 270, width, height } }
  defective('fully-masked', sample({ hud: { ...shot.hud, covered } }), 'insufficient-visible-sample', all)
  paint((x, y, texture, hidden) => hidden ? texture : 0x161210)
  defective('HUD-only-texture', sample(), 'dark-band', all)
  paint(() => 0xcacaca)
  defective('bright-flat-fill', sample(), 'flat-texture', all)
  paint((x, y) => 0x707070 + y % 31)
  defective('vertical-gradient', sample(), 'flat-texture', all)
  paint((x, y, texture) => x >= ref.right && y >= ref.bottom ? 0x161210 : texture)
  defective('missing-single-corner', sample(), 'dark-band', ['bottomRight'])
  paint((x, y, texture) => y < 5 ? 0x161210 : texture)
  defective('thin-dark-strip', sample(), 'dark-band', all.slice(0, 3))
  return { status: 'PASS', scope: 'SELF_TEST', rejections: controls.length, controls }
}

try {
  const args = process.argv.slice(2)
  assert.equal(args.length, 1, 'usage: node audit-landscape-2812.mjs <fixture-directory> | --self-test')
  const result = args[0] === '--self-test' ? selfTest() : audit(args[0])
  console.log(JSON.stringify(result, null, 2))
  if (result.status !== 'PASS') process.exitCode = 1
} catch (error) {
  console.log(JSON.stringify({ status: 'ERROR', error: error.message }, null, 2))
  process.exitCode = 2
}
