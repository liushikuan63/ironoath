// From the repo root: node verify-hints.mjs <C220 receipts> <fresh output root> [heights ...]
// Reuse the verified click/transaction helpers and inject four-resource fixture responses.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [, , candidate, dest, ...heights] = process.argv
const root = resolve(candidate)
const wrapper = fileURLToPath(import.meta.url)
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
  '830FA6D237D152F6458D3B5CE2B2682EF6409639E4124C8F74BC315F14729B1A')

function replaceOnce(from, to) {
  assert.equal(source.split(from).length, 2, from)
  source = source.replace(from, () => to)
}

// Read the opaque hint plate and active HUD in the same logical frame. Ignore empty labels.
async function captureHint(expected, selected) {
  const entry = await page.evaluate(() => {
    const cc = window.cc
    const canvas = cc.director.getScene().getChildByName('Canvas')
    const game = canvas.getChildByName('Game')
    const city = game.getChildByName('city').getComponent('CityPanelView')
    const rect = node => {
      const t = node.getComponent('cc.UITransform')
      if (!t) throw new Error('No UITransform on ' + node.name)
      const pts = [0,1].flatMap(x => [0,1].map(y => t.convertToWorldSpaceAR(
        new cc.Vec3(t.width * (x - t.anchorX), t.height * (y - t.anchorY), 0))))
      return { name: node.name, left: Math.min(...pts.map(p => p.x)), right: Math.max(...pts.map(p => p.x)),
        bottom: Math.min(...pts.map(p => p.y)), top: Math.max(...pts.map(p => p.y)) }
    }
    const overlays = canvas.children.filter(n => n.name === 'SettingsHint' && n.activeInHierarchy)
    if (overlays.length !== 1) return { count: overlays.length }
    const hint = overlays[0]
    const label = hint.getChildByName('Caption').getComponent('cc.Label')
    const controls = []
    function walk(node) {
      if (!node.activeInHierarchy) return
      if (/Button$|^(Header|Queue|ResourcePlate|ResourcePlateRight|Message|ResourceOverflow|SelectedStatus|SelectedTitle)$/.test(node.name)
        && node.getComponent('cc.Label')?.string !== '') controls.push(rect(node))
      node.children.forEach(walk)
    }
    walk(city.card)
    const measure = document.createElement('canvas').getContext('2d')
    measure.font = label.actualFontSize + 'px ' + label.fontFamily
    const out = { count: 1, frame: cc.director.getTotalFrames(), key: hint.uuid, box: rect(hint),
      bar: rect(city.selectionBar),
      unwrappedWidth: measure.measureText(label.string.replace('\n', ' ').replace('\n', ' · ')).width,
      lineWidths: label.string.split('\n').map(line => measure.measureText(line).width),
      caption: rect(label.node), text: label.string, size: label.actualFontSize, wraps: label.enableWrapText,
      fontSize: label.fontSize, lineHeight: label.lineHeight, selected: city.selectedId, controls,
      safe: city.safeInsets, screen: rect(canvas), message: city.messageLabel.string,
      localActive: city.messageLabel.node.activeInHierarchy }
    const button = city.selectionBar.getChildByName('DetailUpgradeButton')
    if (button.activeInHierarchy) {
      button.once('touch-start', () => {
        window.__hintAtUpgrade = { frame: cc.director.getTotalFrames(), key: hint.uuid,
          active: hint.activeInHierarchy, present: canvas.children.includes(hint), text: label.string }
      })
    }
    return out
  })
  report.hints.push({ scenario, ...entry })
  assert.equal(entry.count, 1)
  assert.equal(entry.text.replace('\n', ' ').replace('\n', ' · '), expected)
  if (selected) assert(entry.box.top <= entry.bar.top && entry.box.bottom >= entry.bar.bottom)
  assert(entry.lineWidths.every(w => w <= entry.caption.right - entry.caption.left))
  assert.equal(entry.message, expected)
  assert.equal(entry.selected, selected ? targetId : null)
  assert.equal(entry.size, 16, JSON.stringify(entry))
  const { box, controls, screen, safe } = entry
  assert(box.left >= screen.left + safe.left && box.right <= screen.right - safe.right)
  assert(box.bottom >= screen.bottom + safe.bottom + 76 && box.top <= screen.top - safe.top)
  const names = controls.map(c => c.name)
  assert.equal(entry.localActive, false)
  assert(!names.includes('Message'))
  for (const name of ['Queue', 'Header', 'ResourcePlate', 'ReturnMainCityButton',
    'TechOpenButton', 'DetailBuildButton', 'ZoomInButton', 'ZoomOutButton', 'CollectAllButton']) assert(names.includes(name), name)
  for (const name of ['DetailUpgradeButton', 'SelectedTitle', 'SelectedStatus']) assert.equal(names.includes(name), selected)
  for (const c of controls) {
    c.gap = Math.max(c.left - box.right, box.left - c.right, c.bottom - box.top, box.bottom - c.top)
    assert(c.gap >= 3.999, JSON.stringify({ box, c }))
  }
  if (scenario.startsWith('all')) {
    assert.equal(entry.text, '补结算产出\n木材 +8765 · 石料 +6543\n铁矿 +4321 · 粮草 +12345')
    assert.equal(entry.wraps, true)
    assert(entry.unwrappedWidth > entry.caption.right - entry.caption.left)
    assert(box.top - box.bottom >= 3 * entry.lineHeight)
    assert(entry.caption.top - entry.caption.bottom >= 3 * entry.lineHeight)
  }
  return entry
}

async function exercise() {
  report.runtime.chromium = browser.version()
  report.hints = []
  const done = '升级完成 兵营 Lv2'
  const all = '补结算产出 木材 +8765 · 石料 +6543 · 铁矿 +4321 · 粮草 +12345'
  scenario = 'collect'
  await clickNode(targetGridNode, 'CityGrid')
  assert.equal((await recordFrame('collect-selected')).selected, targetId)
  await submit('DetailCollectButton', '/city/collect', 0, { buildingId: targetId })
  const first = await captureHint(done, true)
  scenario = 'upgrade-visible'
  await submit('DetailUpgradeButton', '/city/upgrade', 0, { configId: 'barracks', gridX: null, gridY: null })
  report.upgradeTouch = await page.evaluate(() => window.__hintAtUpgrade)
  assert.equal(report.upgradeTouch?.active, true)
  assert.equal(report.upgradeTouch.present, true)
  assert.equal(report.upgradeTouch.key, first.key)
  assert.equal(report.upgradeTouch.text, done)
  assert.equal(writes.at(-1).after.queues.used, 1)
  for (const selected of [false, true]) {
    scenario = selected ? 'all-selected' : 'all-closed'
    cityState = makeCityState('idle')
    await waitForCity()
    await page.waitForFunction(() => window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('city').getComponent('CityPanelView').harvestLearning?.collectAllUnlocked, null, { timeout: 8000 })
    if (selected) await clickNode(targetGridNode, 'CityGrid')
    await submit('CollectAllButton', '/city/collect', 0, { buildingId: null })
    await captureHint(all, selected)
    await page.waitForFunction(() => !window.cc.director.getScene().getChildByName('Canvas')
      .getChildByName('SettingsHint'), null, { timeout: 7000 })
    await recordFrame(scenario + '-expired')
  }
  assert.equal(writes.length, 4)
  assert.equal(apiRequests.filter(item => mutations.has(item.path)).length, 4)
  assert.equal(new Set(writes.map(item => item.body.requestId)).size, 4)
}

source = source.replaceAll("from '../../tools/", "from './tools/")
replaceOnce('city-art-05-report.actual.json', 'hint-report.actual.json')
replaceOnce('PASS_CITY_ART_05_TRANSACTIONS', 'PASS_CITY_ART_06_HINTS')
replaceOnce('runnerSha256:shaFile(new URL(import.meta.url)), bundle,',
  'runnerSha256: shaFile(' + JSON.stringify(wrapper) + '), originalHash: ' + JSON.stringify(originalHash) + ', bundle,')
replaceOnce("cityState = makeCityState('build')\n  const initialCity", "cityState = makeCityState('collectable')\n  const initialCity")
replaceOnce('resources:learning, collectAllUnlocked:false, requiredMainLevel,',
  "resources:learning.map(r => ({ ...r, manuallyCollected: scenario.startsWith('all') })), collectAllUnlocked:scenario.startsWith('all'), requiredMainLevel,")
replaceOnce("unlockReason:'一键收割需主城 '", "unlockReason:scenario.startsWith('all') ? '已解锁一键收割' : '一键收割需主城 '")
replaceOnce("if (scenario === 'collect-rejected')", `if (scenario.startsWith('all')) {
      assert.equal(body.buildingId, null)
      const output = [{ type: 'WOOD', amount: 8765 }, { type: 'STONE', amount: 6543 },
        { type: 'IRON', amount: 4321 }, { type: 'GRAIN', amount: 12345 }]
      for (const { type, amount } of output) {
        state.resources[type].current += amount
        assert(state.resources[type].current <= state.resources[type].cap)
      }
      return envelope({ collected: [], output, serverNow })
    }
    if (scenario === 'collect-rejected')`)
const start = source.indexOf('async function exercise()')
const end = source.indexOf('async function main()')
assert(start > 0 && end > start)
source = source.slice(0, start) + captureHint.toString() + '\n' + exercise.toString() + '\n' + source.slice(end)
for (const resource of ['page', 'context', 'browser', 'preview']) {
  replaceOnce('await ' + resource + '.close().catch(() => {})', 'await ' + resource + '.close()')
}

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
  const report = JSON.parse(readFileSync(join(out, 'hint-report.actual.json')))
  assert.equal(report.exit, 0)
  assert.equal(report.checkoutHead, parent)
  assert.equal(checkout(), parent)
  assert.ok(Object.values(report.process.cleanup).every(Boolean))
  console.log(height, 'PASS', report.states.length, 'states', report.writes.length, 'writes',
    report.hints.map(s => [s.scenario, s.size, Math.min(...s.controls.map(c => c.gap))]))
}
