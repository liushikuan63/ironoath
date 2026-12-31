// Offline C214 comparison. Run from the release checkout with Node 20 and the two capture directories.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
const { PNG } = createRequire(resolve('package.json'))('playwright-core/lib/utilsBundle')
const [before, after] = process.argv.slice(2)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const known = {
  north: 'dc693404724ba396a5da9efdf20804ab429280ed6be8615c2f0e211c4c4cd6a9',
  partial: '95105a830dc3c64e24dfe3245b9347f3b2242afed51fb50d6b5ab749a3db75cb',
}

function load(root, layout, baseline) {
  const dir = join(root, 'corners-' + layout)
  const bytes = readFileSync(join(dir, 'landscape-corners-audit.json'))
  if (baseline) assert.equal(sha(bytes), known[layout])
  const r = JSON.parse(bytes)
  assert.deepEqual([r.status, r.layout, r.cleanup, r.errors, r.audit.blocked], ['FIXTURE_PASS', layout, true, [], []])
  const shots = new Map(r.viewports.flatMap(v => v.shots).map(s => [s.screenshot,s]))
  assert.equal(shots.size, 41)
  const frame = name => {
    const s = shots.get(name)
    const png = readFileSync(join(dir,name))
    assert.equal(sha(png),s.sha256)
    assert.equal(s.sha256,r.screenshots[name])
    const image = PNG.sync.read(png,{checkCRC:true})
    assert.deepEqual([image.width,image.height,s.width,Math.round(s.terrainWidth),Math.round(s.terrainHeight)],[960,s.height,960,960,640])
    return {s, data:image.data}
  }
  return { frame, shots, fixture:r.inputs.fixture, panel:r.inputs.files['client/assets/scripts/scene/CityPanelView.ts'],
    main:r.audit.files['assets/main/index.js'] }
}

// Work in original city-base-v2 coordinates. Clip before the navigation bar, even on short screens.
function measure(image, height, zoom) {
  const scale = zoom * 960 / 1536
  const projectX = u => Math.round(480 + (u - 768) * scale)
  const projectY = v => Math.min(height - 60, Math.round(height / 2 + (v - 512) * scale))
  const luma = i => 0.2126 * image[i] + 0.7152 * image[i+1] + 0.0722 * image[i+2]
  const samples = (left, right, top, bottom) => {
    let dx = 0, dy = 0, light = 0, count = 0
    for (let y = projectY(top); y < projectY(bottom); y++) {
      for (let x = projectX(left); x < projectX(right); x++) {
        const i = 4 * (y * 960 + x)
        light += luma(i)
        dx += Math.abs(luma(i) - luma(i - 4))
        dy += Math.abs(luma(i) - luma(i - 3840))
        count++
      }
    }
    assert(count > 0)
    return { dx: dx / count, dy: dy / count, light: light / count, count }
  }
  // Stream bed, rock and grove. A single sharp patch cannot hide a blurred band beside it.
  const sections = [[280,560], [560,800], [800,1080], [280,1080]].map(([left,right]) => ({
    left, right, upstream: samples(left,right,930,970),
    seam: samples(left,right,996,1024), downstream: samples(left,right,1024,1152),
  }))
  const creek = []
  for (let y = projectY(974); y < projectY(1152); y++) {
    const v = 512 + (y + 0.5 - height / 2) / scale
    const centre = 424 + Math.max(0, v - 1024) * 1.25
    let total = 0, sum = 0
    for (let x = projectX(centre - 74); x < projectX(centre + 74); x++) {
      const i = 4 * (y * 960 + x)
      if (image[i+2] > image[i] + 10 && image[i+2] >= image[i+1] + 2 && image[i+2] > 57) {
        total++
        sum += x
      }
    }
    creek.push({ y, total, x: total ? sum / total : null })
  }
  let gap = 0, longest = 0, wet = 0
  for (const row of creek) {
    gap = row.total >= 2 ? 0 : gap + 1
    if (!gap) wet++
    longest = Math.max(longest, gap)
  }
  return { sections, rows: creek.length, wet, longest, first: creek[0].y, last: creek.at(-1).y,
    upstreamX: creek.find(r => r.total >= 3)?.x, downstreamX: creek.findLast(r => r.total >= 3)?.x }
}

// Limits describe this local diagnostic, not product settings. C214 loses over half its
// downstream texture and has a 12–58 row dry band. Allow individual foam or stone rows.
function evaluate(sample) {
  const errors = []
  if (sample.wet < 0.85 * sample.rows || sample.longest > 3) errors.push('creek')
  if (!(sample.downstreamX > sample.upstreamX)) errors.push('course')
  for (const s of sample.sections) {
    for (const part of ['seam','downstream']) {
      const zone = s[part]
      if (zone.dx < 0.6 * s.upstream.dx || zone.dy < 0.5 * s.upstream.dy ||
          zone.dx > 1.5 * s.upstream.dx || zone.dy > 1.5 * s.upstream.dy) errors.push([s.left,part,'texture'])
      if (Math.abs(zone.light - s.upstream.light) > 30) errors.push([s.left,part,'tone'])
    }
  }
  return errors
}

function difference(old, current, s) {
  const k = s.zoom * s.terrainWidth / 1536
  const left = s.width / 2 + s.stageX - 768 * k
  const top = s.height / 2 - s.stageY - 512 * k
  const visible = s.terrainHeight * s.zoom / 2 - s.stageY < s.height / 2 - 0.5
  const x0 = Math.floor(left + 228*k), x1 = Math.ceil(left + 1152*k)
  const y0 = Math.floor(top + 982*k), y1 = Math.ceil(top + 1171*k)
  let inside = 0, outside = 0, maximum = 0
  for (let i = 0; i < old.length; i += 4) {
    if (old.readUInt32LE(i) === current.readUInt32LE(i)) continue
    const x = i/4 % 960, y = Math.floor(i/3840)
    if (visible && x >= x0 && x < x1 && y >= y0 && y < y1) {
      inside++
      continue
    }
    outside++
    for (let channel = i; channel < i+4; channel++) maximum = Math.max(maximum,Math.abs(old[channel] - current[channel]))
  }
  return { inside, outside, maximum }
}

const cases = [], frames = [], inputs = []
for (const layout of Object.keys(known)) {
  const a = load(before, layout, true), b = load(after, layout, false)
  assert.equal(a.fixture,b.fixture)
  inputs.push({layout,fixture:a.fixture,baseline:known[layout],main:b.main,panel:b.panel})
  for (const name of a.shots.keys()) {
    const old = a.frame(name), {s,data} = b.frame(name)
    for (const key of ['zoom','stageX','stageY','phase','height','selection','configuration','keep','bases','buildOptions']) {
      assert.deepEqual(s[key],old.s[key],name + ' ' + key)
    }
    const delta = difference(old.data,data,s)
    frames.push({layout,name,...delta})
    if (s.height === 360 || !['minimum','zoom-065'].includes(s.phase)) continue
    assert.deepEqual([s.zoom,s.stageX,s.stageY,s.selection.selectedId],[s.phase === 'minimum' ? 0.60 : 0.65,0,0,null])
    const base = measure(old.data,s.height,s.zoom), result = measure(data,s.height,s.zoom)
    const red = evaluate(base)
    assert(red.includes('creek') && red.some(e => e[2] === 'texture'))
    const errors = evaluate(result)
    if (!delta.inside || delta.outside) errors.push('extent')
    cases.push({layout,name,base,result,errors,sha256:s.sha256})
  }
}
assert.equal(cases.length,8)
assert.equal(frames.length,82)
assert.equal(new Set(inputs.map(i=>i.main)).size,1)
assert.equal(new Set(inputs.map(i=>i.panel)).size,1)
const passed = cases.filter(c => !c.errors.length).length
const drift = frames.filter(f => f.maximum > 2)
const status = passed === cases.length && !drift.length ? 'PASS' : 'FAIL'
console.log(JSON.stringify({status,inputs,passed,total:cases.length,drift,cases,frames},null,2))
if (status !== 'PASS') process.exitCode = 1
