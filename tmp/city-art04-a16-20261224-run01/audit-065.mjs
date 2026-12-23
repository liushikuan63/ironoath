// Node 20, from the checkout. Arguments are C205 and a fresh candidate's corner captures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle')
const [baseline, candidate] = process.argv.slice(2)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const pinned = {
  north: 'ec3153b51598d7a1391f06cb0d8829ad23a9bde7327df0e5850324b3f7625246',
  partial: '238fc066ae66c2432862989a232ca2b3db2a3df5e55b538cddd10a02302a84a0',
}
const pixel = (x, y) => (y * 960 + x) * 4

function load(dir, layout, height) {
  const root = join(dir, 'corners-' + layout)
  const bytes = readFileSync(join(root, 'landscape-corners-audit.json'))
  if (dir === baseline) assert.equal(sha(bytes), pinned[layout])
  const report = JSON.parse(bytes)
  assert.equal(report.layout, layout)
  assert.equal(report.status, 'FIXTURE_PASS')
  assert.equal(report.cleanup, true)
  assert.deepEqual(report.audit.blocked, [])
  assert.deepEqual(report.errors, [])
  const row = report.viewports.find(v => v.viewport.height === height)
  const shot = row.shots.find(s => s.phase === 'zoom-065')
  assert.equal(shot.screenshot, '960x' + height + '-zoom-065.png')
  assert.deepEqual(shot.expected.camera, [0.65, 0, 0])
  assert.ok(Math.abs(shot.zoom - 0.65) < 1e-6 && !shot.stageX && !shot.stageY)
  const png = readFileSync(join(root, shot.screenshot))
  assert.equal(sha(png), shot.sha256)
  assert.equal(shot.sha256, report.screenshots[shot.screenshot])
  const image = PNG.sync.read(png)
  assert.deepEqual([image.width, image.height], [960, height])
  return { report, shot, data: image.data }
}

// At 0.65 the original bank first dries at centre+199. The bottom bar starts at height-60.
function measure(data, height) {
  const edge = height / 2 + 199
  const target = Math.min(edge + 17, height - 62)
  let previous = new Set()
  const connected = []
  for (let y = edge - 8; y <= target; y++) {
    const current = new Set()
    let run = []
    for (let x = 718; x <= 773; x++) {
      const i = pixel(x, y)
      if (x <= 772 && data[i + 2] >= data[i] + 12 && data[i + 2] >= data[i + 1] + 2) {
        run.push(x)
        continue
      }
      if (y === edge - 8 || run.some(k => previous.has(k - 1) || previous.has(k) || previous.has(k + 1))) {
        for (const k of run) current.add(k)
      }
      run = []
    }
    previous = current
    connected.push(current.size)
  }
  return { edge, target, columns: 55, atEdge: connected[8], atTarget: connected.at(-1), minimum: Math.min(...connected) }
}

const results = []
for (const layout of ['north', 'partial']) for (const height of [540, 600]) {
  const old = load(baseline, layout, height)
  const next = load(candidate, layout, height)
  assert.equal(old.report.inputs.fixture, next.report.inputs.fixture)
  for (const key of ['bases', 'keep', 'configuration', 'buildOptions']) assert.deepEqual(next.shot[key], old.shot[key])
  const controls = { gate: [262, 82, 464, 144], road: [199, 145, 296, 180],
    keep: [435, -178, 558, -61], shore: [729, 165, 781, 180] }
  const changes = {}
  for (const [name, [left, top, right, bottom]] of Object.entries(controls)) {
    let count = 0
    for (let y = top + height / 2; y <= bottom + height / 2; y++) {
      for (let x = left; x <= right; x++) {
        const i = pixel(x, y)
        if (next.data.readUInt32LE(i) !== old.data.readUInt32LE(i)) count++
      }
    }
    changes[name] = count
  }
  const before = measure(old.data, height), after = measure(next.data, height)
  assert.equal(before.atEdge, 0)
  assert.equal(before.atTarget, 0)
  results.push({ layout, height, before, after, changes, sha256: next.shot.sha256 })
}
const passed = results.every(r => r.after.minimum > 0 && r.after.atTarget >= 0.15 * r.after.columns
  && Object.values(r.changes).every(n => n === 0))
console.log(JSON.stringify({ passed, results }, null, 2))
if (!passed) process.exitCode = 1
