// Node 20 from checkout: node drag-starter.mjs <web-mobile> <bundle.json> <new-directory>
// Capture the road below the live guide, without disabling the overlay or editing the save.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [web, manifest, destination] = process.argv.slice(2).map(v => path.resolve(v))
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const runner = 'tmp/city-art04-a16-20261224-run01/a16-opaque136.mjs'
const fixturePath = 'tmp/city-art02-new-account-20261214-run06/new-account-http-fixture.actual.json'
const previewFile = 'tools/lib/preview-server.mjs'
assert.equal(digest(runner), '0fbc8b610dc793e4c931e3444da1f33324cf6e4130e3bb131c51bc44dd2b0cdc')
assert.equal(digest(fixturePath), 'f31f9b08ddc4ebf8d5af145ef8bfc8ec033bc88f0bb769a8bf6e20205196c77e')
assert.equal(digest(previewFile), '092ca393cc43505b92db8d506db688a38cc5dc1efbf6cd738f172d3f71516890')
assert.equal(digest('contract/config/guide.json'), '581afdf53d2ce14a7415af985ee18fd3576f423f9fc8022d3b174816eb34c93a')
const bundle = JSON.parse(readFileSync(manifest, 'utf8'))
assert.deepEqual(bundle.map(r => r.Path).sort(), ['application.js', 'assets/internal/config.json',
  'assets/main/config.json', 'assets/main/index.js', 'assets/resources/config.json', 'index.html'])
const verify = () => {
  for (const row of bundle) assert.equal(digest(path.join(web, row.Path)), row.Hash.toLowerCase())
}
verify()
const { chromium } = await import(pathToFileURL(path.resolve('node_modules/playwright/index.mjs')).href)
const { startPreviewServer } = await import(pathToFileURL(path.resolve(previewFile)).href)
const source = readFileSync(runner, 'utf8')
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + 1)
  assert.ok(a >= 0 && b > a, start)
  return source.slice(a, b)
}
// Execute only the pinned request interception, page startup and read-only coordinate sampler.
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
const capture = new AsyncFunction('args', [
  'const { assert, web, out, repo, fixturePath, readFileSync, createServer, path, chromium, startPreviewServer, existsSync, run } = args',
  'const process = { env: { CITY_H: "360" } }',
  section('const input = JSON.parse', 'async function readSceneState()'),
  'try {',
  section('  const port = await freeLoopbackPort()', '  const allNodes = await page.evaluate('),
  section('  async function readGeometry()', '  const geometry = await readGeometry()'),
  '  async function sample() {',
  section('  const geometry = await readGeometry()', '    const { bubble, mainCityIcon, next, textBox, actualFont, font }'),
  '  } return geometry }',
  '  await run(page, sample, settleTwoFrames)',
  '  return { requests, fallbacks, deniedWrites, blocked, failed, pageErrors, consoleErrors }',
  '} finally {',
  section('  const cleanup = { pageClosed:', '  const report = {'),
  '  assert.ok(Object.values(cleanup).every(Boolean))',
  '}',
].join('\n'))
assert.ok(!existsSync(destination), 'use a fresh parent directory')
const out = path.join(destination, '360-starter-art')
mkdirSync(out, { recursive: true })
const save = (name, value) => writeFileSync(path.join(out, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const gesture = { start: [530, 206], end: [530, 260], steps: 10 }
async function run(page, sample, settle) {
  const initial = await sample()
  assert.equal(initial.viewAdjusted, false)
  assert.ok(Math.abs(initial.workOrigin[1] - 168) < 0.01)
  assert.equal(initial.guide.bubble.bottom, 162)
  save('initial.json', initial)
  await page.screenshot({ path: path.join(out, 'initial.png') })
  await page.mouse.move(...gesture.start)
  await page.mouse.down()
  try { await page.mouse.move(...gesture.end, { steps: gesture.steps }) } finally { await page.mouse.up() }
  await settle()
  const after = await sample()
  save('geometry.json', after)
  await page.screenshot({ path: path.join(out, 'city.png') })
  assert.equal(after.viewAdjusted, true)
  assert.equal(after.zoom, 0.6)
  assert.deepEqual(after.guide.bubble, initial.guide.bubble)
  assert.equal(after.guide.stepIndex, initial.guide.stepIndex)
  assert.equal(after.workOrigin[0], initial.workOrigin[0])
  assert.ok(after.workOrigin[1] - 49 * 0.375 > after.guide.bubble.bottom)
}
const transport = await capture({ assert, web, out, repo: process.cwd(), fixturePath, readFileSync, createServer,
  path, chromium, startPreviewServer, existsSync, run })
verify()
for (const k of ['deniedWrites', 'blocked', 'failed', 'pageErrors', 'consoleErrors']) assert.deepEqual(transport[k], [])
const report = { exit: 0, fixtureOnly: true, gesture, transport, cleanup: true,
  sourceAudit: { runner: digest(runner), adapter: digest(new URL(import.meta.url)), fixtureSha256: digest(fixturePath), bundle },
  initial: { sha256: digest(path.join(out, 'initial.png')) }, screenshot: { sha256: digest(path.join(out, 'city.png')) } }
save('report.actual.json', report)
console.log('PASS', report.screenshot.sha256, 'requests', transport.requests.length, 'fallbacks', transport.fallbacks.length)
