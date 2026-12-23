// From the repo root: node verify-actions.mjs <C215 receipts> <fresh output root> [heights ...]
// Reuse the archived interaction sequence and its assertions with a live local clock.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [, , candidate, dest, ...heights] = process.argv
const root = resolve(candidate)
const wrapper = fileURLToPath(import.meta.url)
const clock = new URL('./observe-clock.mjs', import.meta.url)
const digest = value => createHash('sha256').update(value).digest('hex')
const original = 'tmp/city-art05-a16-20261223-run01/verify-actions.mjs'
let source = readFileSync(original, 'utf8').replaceAll('\r', '').trimEnd()
const originalHash = digest(source)
assert.equal(originalHash, '0b1c7353cdb12ac2b400c9149e5e0389817f646b0b544c317c691d8d913c4f4c')
const checkout = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const parent = checkout()
const fixture = 'tmp/city-art02-layouts-20261215-run02/partial.actual.json'
assert.equal(digest(readFileSync(fixture)), 'eb6f87e4dbd5b549bbe5d66356e51d431621f7e2d06d7c5e75aa76fdf45a5bb5')
const bundle = JSON.parse(readFileSync(join(root, 'bundle.json')))
assert.equal(bundle.find(b => b.Path === 'assets/main/index.js').Hash,
  '33781BE4E4324956E7DDA15B29E73F0CCC2447E07D385F38703F06ED3AA592B1')

function replaceOnce(from, to) {
  assert.equal(source.split(from).length, 2, from)
  source = source.replace(from, () => to)
}

// Only the fixture advances. No writes to GameBootstrap, the client view, sys.now or Date.
function cityAt(state, serverNow) {
  const data = structuredClone(state)
  data.serverNow = serverNow
  for (const row of data.buildings) {
    if (row.status !== 'UPGRADING') continue
    row.remainingSeconds = Math.ceil(Math.max(0, row.finishAt - serverNow) / 1000)
    const elapsed = Math.max(0, serverNow - row.startedAt)
    row.progress = Math.min(10000, Math.round(10000 * elapsed / (row.totalSeconds * 1000)))
  }
  return data
}

source = source.replaceAll("from '../../tools/", "from './tools/")
replaceOnce('const serverNow = statusProfile.fixedClockEpochMs', 'let serverNow = Date.now()')
replaceOnce('const data = apiData(url.pathname, body)',
  "serverNow = Date.now()\n    apiRequests.at(-1).time = serverNow\n    apiRequests.at(-1).clock = request.headers()['x-city-art-clock-sample'] ?? null\n    const data = apiData(url.pathname, body)")
replaceOnce("case '/city/list': return structuredClone(cityState)", "case '/city/list': return cityAt(cityState, serverNow)")
replaceOnce('socket.onMessage((raw) => {', 'socket.onMessage((raw) => {\n      const serverNow = Date.now()')
replaceOnce("scenario = 'cancel-build'", "await observeClock(page, out, report, cityState, stableId)\n  scenario = 'cancel-build'")
replaceOnce("scenario = 'cancel-upgrade'", "await observeClock(page, out, report, cityState, targetId)\n  scenario = 'cancel-upgrade'")
replaceOnce('runnerSha256:shaFile(new URL(import.meta.url)), bundle,',
  'runnerSha256: shaFile(' + JSON.stringify(wrapper) + '), bundle, samples: [], ' +
  'clockSha256: shaFile(' + JSON.stringify(fileURLToPath(clock)) + '), originalHash: ' + JSON.stringify(originalHash) + ',')
replaceOnce('await exercise()', "report.runtime.chromium = browser.version()\n  await exercise()\n  assert.equal(report.samples.length, 4)")
for (const resource of ['page', 'context', 'browser', 'preview']) {
  replaceOnce('await ' + resource + '.close().catch(() => {})', 'await ' + resource + '.close()')
}
source = 'import { observeClock } from ' + JSON.stringify(clock.href) + '\n' + cityAt.toString() + '\n' + source
for (const height of heights.length ? heights : ['360', '540', '600']) {
  assert.match(height, /^(360|540|600)$/)
  const out = resolve(dest, height)
  assert.ok(!existsSync(out), '请用全新路径保留首红 ' + out)
  const env = { ...process.env, CITY_ART05_HEIGHT: height, CITY_ART05_WIDTH: '960', CITY_ART05_OUT: out,
    CITY_ART05_BUILD_ROOT: resolve(root, '../build-a16'), CITY_ART05_RECEIPTS: root, GIT_OPTIONAL_LOCKS: '0' }
  const result = spawnSync(process.execPath, ['--input-type=module', '-'], { env, input: source, encoding: 'utf8' })
  if (result.error) throw result.error
  if (existsSync(out)) writeFileSync(join(out, 'exit.txt'), String(result.status) + '\n', { flag: 'wx' })
  if (result.status !== 0) throw Error(height + ' ' + (result.stderr + result.stdout).slice(-1800))
  const report = JSON.parse(readFileSync(join(out, 'city-art-05-report.actual.json')))
  assert.equal(report.exit, 0)
  assert.equal(report.checkoutHead, parent)
  assert.equal(checkout(), parent)
  assert.ok(Object.values(report.process.cleanup).every(Boolean))
  console.log(height, 'PASS', report.states.length, 'states', report.writes.length, 'writes',
    report.samples.map(s => [s.label, s.comparison.apiCeil, s.comparison.uiFloor, s.comparison.viewMinusLaterGlobalMs]))
}
