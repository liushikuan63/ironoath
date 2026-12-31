// Run with CITY_ART07_BUILD_ROOT, CITY_ART07_RECEIPTS, CITY_ART07_OUT and CITY_ART07_HEIGHT.
// Reuse the frozen renderer check and local transport, changing the fixture and observation only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const runner = new URL('../city-art07-a16-20261223-run01/verify-states.mjs', import.meta.url)
const original = readFileSync(runner, 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(original).digest('hex'),
  'fd1265c3d4b77ef77f47dd4a41b49207c74507f48187cfd010d82de7aa979e47')
function section(start, end) {
  const a = original.indexOf(start)
  const b = end ? original.indexOf(end, a + 1) : original.length
  assert.ok(a >= 0 && b > a, start)
  return original.slice(a, b)
}
async function observe() {
  assert.equal(statusProfileSha256, '8bbffb93668003c675f0e25b57492cd5e6ee74301371b65a9274f990986ac4ae')
  assert.deepEqual([targetBuilding.gridX, targetBuilding.gridY, targetBuilding.status], [5, 3, 'IDLE'])
  await settleDraw()
  const state = await readCity()
  assert.equal(state.rowStatus, 'UPGRADING')
  assert.ok(state.upgrading && state.targetNameplateVisible)
  assert.match(state.progress, /^40%/)
  assert.equal(state.selectedId, null)
  const image = path.join(out, 'upgrading.png')
  await page.screenshot({ path: image })
  report.upgrading = { targetId, targetGridNode, sha256: shaFile(image), state }
  assert.ok(!apiRequests.some(r => r.path === '/city/upgrade'))
}
const main = section('async function main()', '  // 1) Empty plot build state:')
  .replace("makeCityState('build')", "makeCityState('upgrading')")
const readTarget = section('async function readCity()', 'async function captureState(')
  .replace('item.id === city.selectedId', "item.id === 'bld_e5a85d2e_barracks'")
  .replace("'Grid-12'", "'Grid-23'").replace('bld_d347bd68_barracks', 'bld_e5a85d2e_barracks')
const code = [
  section('import assert', 'async function clickNode(name, within)')
    .replace('partial.actual.json', 'south.actual.json')
    .replace("from 'playwright'", 'from ' + JSON.stringify(import.meta.resolve('playwright')))
    .replaceAll("from '../../tools/lib/", "from '" + new URL('../../tools/lib/', runner).href),
  readTarget, observe.toString(), main, '  await observe()',
  section('  assert.equal(unexpectedApiPaths.length, 0', '  report.result ='),
  "  report.result = 'SOUTH_BARRACKS_UPGRADING'",
  section('  assert.deepEqual(listFiles(webRoot),frozenManifest', '  report.assertions ='), '}',
  section('report = { startedAtUtc:').replace('new URL(import.meta.url)', 'new URL(' + JSON.stringify(import.meta.url) + ')'),
].join('\n')
await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64')).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
