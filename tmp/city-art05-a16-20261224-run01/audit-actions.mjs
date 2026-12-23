// Compare the actor's visible state against the pinned A16 sequence and the request contract.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { auditSample } from './observe-clock.mjs'

const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle')
const base = 'tmp/city-art05-a16-20261223-run01'
const directory = process.argv[2]
const digest = data => createHash('sha256').update(data).digest('hex')
const normalized = name => readFileSync(name, 'utf8').replaceAll('\r\n', '\n')
const reference = JSON.parse(normalized(join(base, 'acceptance.json')))
const costs = JSON.parse(normalized('contract/config/building.json')).rows
const resourceNames = ['WOOD', 'STONE', 'IRON', 'GRAIN', 'GOLD', 'STAMINA']
const rules = JSON.parse(normalized('contract/config/city_rule.json')).rows
const ratio = Number(rules.find(r => r.id === 'city_rule_cancel_refund_ratio').value)
const writePaths = ['/city/upgrade', '/city/cancel', '/city/upgrade', '/city/cancel',
  '/city/upgrade', '/city/upgrade', '/city/collect', '/city/collect']
const withoutId = ({ requestId, ...body }) => body
assert.equal(ratio, 0.6)
assert.equal(digest(normalized(join(base, 'verify-actions.mjs'))), reference.files['verify-actions.mjs'])
assert.deepEqual(reference.changesColumns.slice(4), resourceNames)

function checkScreenshots(folder, height, report) {
  const names = readdirSync(folder).filter(name => name.endsWith('.png'))
  assert.equal(names.length, 37)
  const hashes = new Map()
  for (const name of names) {
    const buffer = readFileSync(join(folder, name))
    const image = PNG.sync.read(buffer)
    assert.deepEqual([image.width, image.height], [960, height])
    assert.ok(new Set(image.data).size > 100, 'empty frame ' + name)
    hashes.set(name, digest(buffer))
  }
  for (const item of [...report.states, ...report.samples]) assert.equal(hashes.get(item.screenshot), item.sha256)
  const planned = [...report.states, ...report.samples].map(s => s.screenshot)
  for (const action of report.actions) {
    if (action.within) {
      assert.ok(action.armed.activeInHierarchy && action.armed.hasTouchStart)
      assert.equal(action.result.node, action.name)
      assert.ok(action.result.verified && action.result.clicked)
      assert.ok(action.result.x >= 0 && action.result.x < 960 && action.result.y >= 0 && action.result.y < height)
    } else if (action.from) {
      assert.deepEqual(action.targets, ['CityStage'])
      assert.ok(!action.after.picker && action.after.buildMode && !action.after.occupied)
    } else {
      assert.ok(action.click.clicked && action.click.verified && action.visibleBefore && !action.visibleAfter)
      planned.push(action.screenshotBefore, action.screenshotAfter)
    }
  }
  for (const name of ['exit-picker', 'build', 'reselect', 'build-rejected']) planned.push(name + '-after-drag.png')
  assert.deepEqual(planned.sort(), names.sort())
  return names.length
}

function checkClock(r, index) {
  const sample = r.samples[index]
  const w = r.writes[index < 2 ? 0 : 2]
  const config = costs.find(c => c.id === w.body.configId)
  const key = w.response.data.buildingId
  const building = w.after.buildings.find(b => b.id === key)
  const target = { ...building, name: config.name, startedAt: w.response.serverNow,
    finishAt: w.response.data.finishAt, totalSeconds: config.timeBaseSec }
  const expected = structuredClone(r.states.find(s => s.label === w.scenario).authority)
  assert.equal(sample.id, key)
  assert.equal(sample.label, config.id + (index % 2 ? '-second' : '-first'))
  assert.deepEqual(Object.fromEntries(Object.entries(sample.resources).map(([k, v]) => [k, v.current])), expected.balances)
  assert.deepEqual(auditSample(sample, target, sample.resources, expected.queues), sample.comparison)
  const asRead = r.apiRequests.filter(q => q.clock === sample.label)
  assert.equal(asRead.length, 1)
  assert.deepEqual([asRead[0].method, asRead[0].path, asRead[0].time], ['GET', '/city/list', sample.serverNow])
  if (index % 2) {
    const first = r.samples[index - 1]
    assert.ok(sample.lastRenderedSecond >= first.lastRenderedSecond + 2 && sample.frame > first.frame)
    assert.ok(sample.api.remainingSeconds < first.api.remainingSeconds && sample.comparison.shown < first.comparison.shown)
    assert.ok(sample.comparison.pct > first.comparison.pct)
    assert.deepEqual(sample.resources, first.resources)
    assert.deepEqual(sample.queues, first.queues)
  }
  const wrong = structuredClone(sample)
  wrong.ui.countdown = '09分59秒'
  wrong.status = wrong.status.replace(sample.ui.countdown, wrong.ui.countdown)
  assert.throws(() => auditSample(wrong, target, sample.resources, expected.queues), /countdown outside the measured draw/)
  return { label: sample.label, screenshot: sample.screenshot, frame: sample.frame, ...sample.comparison }
}

function run(height) {
  const folder = join(directory, String(height))
  const relative = height + '/city-art-05-report.actual.json'
  const record = normalized(join(base, relative))
  assert.equal(digest(record), reference.files[relative])
  const old = JSON.parse(record)
  const r = JSON.parse(normalized(join(directory, relative)))
  assert.equal(normalized(join(folder, 'exit.txt')).trim(), '0')
  assert.deepEqual([r.result, r.exit, r.inputDrift], ['PASS_CITY_ART_05_TRANSACTIONS', 0, false])
  assert.deepEqual([r.viewport.width, r.viewport.height, r.cameraDefaultZoom.actual], [960, height, height === 360 ? 0.6 : 0.95])
  assert.equal(r.fixture.sourceSnapshotSha256, old.fixture.sourceSnapshotSha256)
  assert.equal(r.fixture.realBackendReached, false)
  assert.equal(r.fixture.realPlayerDatabase, false)
  assert.equal(r.fixture.wechatNative, 'NO_RUN')
  for (const key of ['pageErrors', 'consoleErrors', 'blockedOrigins', 'failedRequests', 'unexpectedApiPaths']) assert.deepEqual(r[key], [])
  assert.deepEqual(r.process.cleanup, { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true })
  const fallbacks = r.apiResponses.filter(v => v.fixture)
  assert.ok(fallbacks.every(v => v.method === 'GET' && v.code === 19001 && !v.path.startsWith('/city/')))
  assert.deepEqual(r.apiResponses.filter(v => !v.fixture && v.code).map(v => v.code), [3006, 3006, 3004])
  assert.equal(r.apiRequests.length, r.apiResponses.length)
  assert.deepEqual(r.actions.map(a => a.name), old.actions.map(a => a.name))
  const cityClicks = r.actions.filter(a => a.within).length
  const dismissals = r.actions.filter(a => a.name === 'dismissOfflineReport').length
  const drags = r.actions.filter(a => a.from).length
  assert.deepEqual([r.states.length, r.samples.length, cityClicks, dismissals, drags], [19, 4, 25, 5, 4])
  const images = checkScreenshots(folder, height, r)
  const fields = ({ label, scenario, frame, authority, writes }) => ({ label, scenario, frame, authority, writes })
  assert.deepEqual(r.states.map(fields), old.states.map(fields))
  for (const label of ['initial', 'select-plot', 'exit-build', 'picker', 'exit-picker']) {
    assert.equal(r.states.find(s => s.label === label).writes, 0)
  }
  const posts = r.apiRequests.filter(q => q.method === 'POST' && q.path.startsWith('/city/'))
  assert.deepEqual(posts.map(q => q.path), writePaths)
  assert.equal(new Set(posts.map(q => q.body.requestId)).size, 8)
  assert.equal(r.writes.length, 8)
  const changes = r.writes.map((w, index) => {
    const prior = old.writes[index]
    const { before, after, scenario, response } = w
    assert.equal(w.endpoint, posts[index].path)
    assert.deepEqual(w.body, posts[index].body)
    assert.deepEqual(withoutId(w.body), withoutId(prior.body))
    assert.deepEqual([before, after], [prior.before, prior.after])
    assert.deepEqual(r.states.find(s => s.label === scenario).authority, after)
    if (response.code) assert.deepEqual(before, after)
    const deltas = resourceNames.map(k => after.balances[k] - before.balances[k])
    if (index < 4) {
      const config = costs.find(c => c.id === (index < 2 ? 'stable' : 'barracks'))
      const expected = ['Wood', 'Stone', 'Iron', 'Grain'].map(key => config['costBase' + key])
      assert.deepEqual(deltas, [...expected.map(v => index % 2 ? Math.round(v * ratio) : v ? -v : 0), 0, 0])
      const entries = index % 2 ? response.data.refund : response.data.cost
      assert.deepEqual(entries, deltas.map((v, i) => ({ type: resourceNames[i], amount: Math.abs(v) })).filter(e => e.amount))
    }
    return [scenario, response.code, before.queues.used, after.queues.used, ...deltas]
  })
  assert.deepEqual(changes, reference.runs.find(v => v.height === height).changes)
  const clock = r.samples.map((_, i) => checkClock(r, i))
  return { height, report: relative, baseline: digest(record), changes, clock, counts: { states: r.states.length, images,
    cityClicks, dismissals, drags, writes: posts.length, rejected: changes.filter(v => v[1]).length,
    http: r.apiRequests.length, fallbackGets: fallbacks.length, clock: clock.length, rejectedClockControls: clock.length } }
}
const runs = [360, 540, 600].map(run)
const totals = Object.fromEntries(Object.keys(runs[0].counts).map(k => [k, runs.reduce((n, r) => n + r.counts[k], 0)]))
console.log(JSON.stringify({ base, columns: reference.changesColumns, runs, totals }, null, 2))
