// From the checkout: node check-corners-2838.mjs <C205> <captured north + partial directory>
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

// Only p04 changed. In both archived layouts it holds a quarry, not the default probe's mine.
function compareFrame(now, old) {
  for (const key of ['phase', 'screenshot', 'zoom', 'stageX', 'stageY', 'buildOptions', 'keep']) {
    assert.deepEqual(now[key], old[key], key)
  }
  const rows = structuredClone(old.configuration)
  const bases = structuredClone(old.bases)
  const [quarry, ...other] = rows.filter(row => row[5] === 'Grid-4')
  const [base, ...more] = bases.filter(row => row[0] === 'Grid-4')
  assert.ok(quarry && base && !other.length && !more.length)
  assert.deepEqual(quarry.slice(1, 6), ['quarry', 4, 0, 1, 'Grid-4'])
  assert.ok(Math.abs(quarry[7] + 18.72) < 1e-9)
  const dy = 6 * .96
  const update = (row, index, actual, delta) => {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - row[index] - delta) < 1e-8)
    row[index] = actual
  }
  update(quarry, 7, now.configuration[rows.indexOf(quarry)][7], dy)
  update(base, 2, now.bases[bases.indexOf(base)][2], -dy * old.zoom)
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
  for (const mutate of [s => { s.configuration.find(r => r[5] === 'Grid-4')[7] += .01 },
    s => { s.bases.find(r => r[0] === 'Grid-4')[2] -= .01 }, s => { s.bases[0][1]++ }, s => { s.zoom++ }]) {
    const wrong = structuredClone(after[0])
    mutate(wrong)
    assert.throws(() => compareFrame(wrong, before[0]))
  }
  reports[layout] = { sha256: sha(raw), frames: after.length, negativeControls: 4 }
}

// Each pinned checker runs as a separate CLI. Replace only the former equality check on the
// moved grid with the projection check above. Keep decoding, pixel controls and exits intact.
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
