// From the checkout: node check-corners-2841.mjs <C205> <captured north + partial directory>
// Preserve #2829's pixel regions, archive SHA checks, thresholds and original captures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const [baseline, candidate] = process.argv.slice(2)
assert.ok(baseline && candidate)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const pins = {
  water: 'bdb2e6cf1c801261b522e53cbf50b10105432d86eaf05deddb6d5477406a55d7',
  road: '83fb0e50c0f35a074a073c8d9075f7668b5b69b2d03edd2ea7006b02046727d6',
}

// 北侧与半城存档只有 p04 采石场和 p10 农田用到了移动过的锚点。
function compareFrame(now, old) {
  for (const key of ['phase', 'screenshot', 'zoom', 'stageX', 'stageY', 'buildOptions', 'keep']) {
    assert.deepEqual(now[key], old[key], key)
  }
  const rows = structuredClone(old.configuration)
  const bases = structuredClone(old.bases)
  const update = (row, index, actual, delta) => {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - row[index] - delta) < 1e-8)
    row[index] = actual
  }
  const expected = [
    { grid: 'Grid-4', identity: ['quarry', 4, 0, 1], from: [730, 332], to: [730, 326] },
    { grid: 'Grid-6', identity: ['farm', 0, 1, 1], from: [116, 236], to: [107, 236] },
  ]
  for (const { grid, identity, from, to } of expected) {
    const [row, ...others] = rows.filter(item => item[5] === grid)
    const [base, ...more] = bases.filter(item => item[0] === grid)
    assert.ok(row && base && !others.length && !more.length)
    assert.deepEqual(row.slice(1, 5), identity)
    assert.ok(Math.abs(row[6] - (from[0] - 500) * .96) < 1e-9)
    assert.ok(Math.abs(row[7] - (312.5 - from[1]) * .96) < 1e-9)
    const dx = (to[0] - from[0]) * .96
    const dy = (to[1] - from[1]) * .96
    // 原图和 CSS 的 y 轴向下，舞台的 y 轴向上。
    const point = now.configuration[rows.indexOf(row)]
    const foot = now.bases[bases.indexOf(base)]
    update(row, 6, point[6], dx)
    update(row, 7, point[7], -dy)
    update(base, 1, foot[1], dx * old.zoom)
    update(base, 2, foot[2], dy * old.zoom)
  }
  assert.deepEqual(now.configuration, rows)
  assert.deepEqual(now.bases, bases)
}

const reports = {}
const bundle = sha(readFileSync('client/build/web-mobile/assets/main/index.js'))
for (const layout of ['north', 'partial']) {
  const dir = 'corners-' + layout
  const file = join(dir, 'landscape-corners-audit.json')
  const old = JSON.parse(readFileSync(join(baseline, file)))
  const raw = readFileSync(join(candidate, file))
  const current = JSON.parse(raw)
  assert.equal(current.status, 'FIXTURE_PASS')
  assert.equal(current.cleanup, true)
  assert.equal(current.audit.files['assets/main/index.js'], bundle)
  const shots = r => r.viewports.flatMap(v => v.shots)
  const before = shots(old), after = shots(current)
  assert.equal(before.length, 41)
  assert.equal(after.length, 41)
  assert.equal(new Set(after.map(s => s.screenshot)).size, 41)
  for (const [i, shot] of after.entries()) {
    compareFrame(shot, before[i])
    assert.equal(sha(readFileSync(join(candidate, dir, shot.screenshot))), shot.sha256)
    assert.equal(current.screenshots[shot.screenshot], shot.sha256)
  }
  const controls = [
    s => { s.configuration.find(r => r[5] === 'Grid-4')[7] += .01 },
    s => { s.bases.find(r => r[0] === 'Grid-4')[2] -= .01 },
    s => { s.configuration.find(r => r[5] === 'Grid-6')[6] += .01 },
    s => { s.bases.find(r => r[0] === 'Grid-6')[1] -= .01 },
    s => { s.bases[0][1]++ }, s => { s.zoom++ },
  ]
  for (const mutate of controls) {
    const wrong = structuredClone(after[0])
    mutate(wrong)
    assert.throws(() => compareFrame(wrong, before[0]))
  }
  reports[layout] = { sha256: sha(raw), frames: after.length, negativeControls: controls.length }
}

// Each pinned checker runs as a separate CLI. Replace only the former equality check on the
// two moved grids with the projection check above. Keep decoding, pixel controls and exits intact.
const checks = {}
for (const type of ['water', 'road']) {
  const name = resolve('tmp/city-art04-a16-20261224-run04/check-' + type + '-2829.mjs')
  const bytes = readFileSync(name)
  assert.equal(sha(bytes), pins[type])
  const source = bytes.toString('utf8')
  const old = type === 'water'
    ? "assert.deepEqual(frame.shot[key], old.shot[key], key);"
    : "assert.deepEqual(s.configuration, baseline.s.configuration, 'Grid or building mismatch')\n    assert.deepEqual(s.bases, baseline.s.bases, 'Projected building positions changed')"
  assert.equal(source.split(old).length, 2)
  const call = type === 'water'
    ? "if (key === 'configuration') compareFrame(frame.shot, old.shot);"
    : 'compareFrame(s, baseline.s)'
  const result = spawnSync(process.execPath, ['--input-type=module', '-', baseline, candidate], {
    input: compareFrame.toString() + '\n' + source.replace(old, call), encoding: 'utf8',
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr || result.stdout)
  for (const [layout, report] of Object.entries(reports)) {
    const path = join(candidate, 'corners-' + layout, 'landscape-corners-audit.json')
    assert.equal(sha(readFileSync(path)), report.sha256)
  }
  checks[type] = JSON.parse(result.stdout)
}
assert.equal(checks.water.results.length, 4)
assert.equal(checks.water.status, 'WATER_PASS')
assert.equal(checks.road.total, 8)
assert.equal(checks.road.passed, 8)
console.log(JSON.stringify({ bundle, reports, pins, checks }, null, 2))
