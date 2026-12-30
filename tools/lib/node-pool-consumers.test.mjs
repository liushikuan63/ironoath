import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { CONSUMERS, PANELS, canonical, validateNodePoolABOwner, consumerOptions, classifyConsumerRequest,
  stableConsumerApi, normalizeConsumerSnapshot, assessNodePoolConsumers, consumerRunOutcome, nodePoolConsumersPage } from './node-pool-consumers.mjs'

function runtimeArmFailure(error) {
  const source = ts.createSourceFile('runtime.mjs', readFileSync(new URL('../verify-node-pool-consumers-runtime.mjs', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  let status
  const visit = (node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && node.left.getText(source) === 'arm.status') status ??= node.right.getText(source)
    ts.forEachChild(node, visit)
  }
  visit(source); assert.ok(status)
  return { failure: error.message, status: new Function('error', `return ${status}`)(error) }
}

const hash = (v) => createHash('sha256').update(String(v)).digest('hex')
const H = hash('fixture'), SESSION = 'local_11111111-2222-4333-8444-555555555555'
const env = () => ({ BACKEND_ORIGIN: 'http://127.0.0.1:9845', NODE_POOL_CONSUMERS_OWNER: 'D:/owned/owner.json', NODE_POOL_CONSUMERS_SESSION_ID: SESSION })
const ownerInput = () => ({ backend: env().BACKEND_ORIGIN, sessionId: SESSION,
  owner: { host: 'claude-desktop', sessionId: SESSION, pid: 4321, port: 9845, cityLevel: 1,
    storage: 'memory', newUidOnly: true, timeSpeed: 1, jar: 'D:/owned/game.jar', jarSha256: H,
    configDir: 'D:/owned/config', configHashes: { 'unit.json': H }, token: 'never-forward' } })
test('only six explicit production pools, including both Quest pools', () => {
  assert.equal(CONSUMERS.length, 6); assert.equal(PANELS.length, 5)
  assert.deepEqual(CONSUMERS.filter((s) => s.panel === 'quest').map((s) => s.pool), ['rowPool', 'activityPool'])
})
test('options default to six repeats and real warmup; explicit prepared device remains private input', () => {
  assert.equal(consumerOptions(env()).cycles, 6); assert.equal(consumerOptions(env()).warmupCycles, 2)
  assert.equal(consumerOptions({ ...env(), NODE_POOL_CONSUMERS_DEVICE_ID: 'prepared-new-device' }).device, 'prepared-new-device')
})
for (const key of Object.keys(env())) test(`options reject missing ${key} and legacy fallbacks`, () => {
  const value = env(); delete value[key]
  Object.assign(value, { NODE_POOL_AB_OWNER: 'old-owner', NODE_POOL_AB_SESSION_ID: SESSION, BACKEND: 'http://localhost:8080' })
  assert.throws(() => consumerOptions(value), /not-verified/)
})
for (const [key, value] of [['CYCLES', '2'], ['CYCLES', '3.5'], ['CYCLES', '31'], ['WARMUP_CYCLES', '0'], ['PORT', '0'], ['DEVICE_ID', 'bad device']]) {
  test(`options reject ${key}=${value}`, () => assert.throws(() => consumerOptions({ ...env(), [`NODE_POOL_CONSUMERS_${key}`]: value }), /not-verified/))
}
test('owner is the existing strict validator and never forwards raw token', () => {
  assert.equal(validateNodePoolABOwner(ownerInput()).timeSpeed, 1)
  assert.equal('token' in validateNodePoolABOwner(ownerInput()), false)
})
for (const [name, change] of [
  ['other session', (v) => { v.sessionId = 'local_99999999-2222-4333-8444-555555555555' }],
  ['missing backend', (v) => { v.backend = '' }], ['localhost', (v) => { v.backend = 'http://localhost:9845' }],
  ['persistent store', (v) => { v.owner.storage = 'mongo' }], ['boosted', (v) => { v.owner.timeSpeed = 100 }],
  ['city16', (v) => { v.owner.cityLevel = 16 }], ['old UID instance', (v) => { v.owner.newUidOnly = false }],
  ['incomplete configs', (v) => { v.owner.configHashes = {} }],
]) test(`shared owner guard still rejects ${name} as a preflight prerequisite`, () => {
  const value = ownerInput(); change(value)
  let failure
  assert.throws(() => validateNodePoolABOwner(value), (error) => { assert.match(error.message, /前提不足/); failure = error; return true })
  const report = { fatal: failure.message, arms: [] }; report.verdict = assessNodePoolConsumers(report)
  assert.deepEqual(consumerRunOutcome(report, false), { status: 'not-verified', exitCode: 2 })
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'failed', exitCode: 1 })
})
test('only genuine chat POST read and infrastructure posts are allowed during A/B', () => {
  assert.equal(classifyConsumerRequest('POST', '/chat/list', true), 'read')
  assert.equal(classifyConsumerRequest('POST', '/alliance/sync', true), 'read')
  assert.equal(classifyConsumerRequest('GET', '/quest/list', true), 'read')
  assert.equal(classifyConsumerRequest('POST', '/player/init', false), 'bootstrap')
  assert.equal(classifyConsumerRequest('POST', '/player/init', true), 'blocked')
  assert.equal(classifyConsumerRequest('POST', '/ops/track/batch', true), 'telemetry')
  for (const path of ['/chat/send', '/social/ackEvents', '/quest/claim', '/activity/claim', '/stage/challenge', '/bag/use']) {
    assert.equal(classifyConsumerRequest('POST', path, true), 'blocked')
  }
})
test('API comparison excludes only numeric top-level serverNow, never resources/progress/deadlines/nested time', () => {
  const value = { serverNow: 10, resources: { wood: 9, serverNow: 3 }, progress: 7, windowEndAt: 100 }
  assert.deepEqual(stableConsumerApi(value), { resources: { wood: 9, serverNow: 3 }, progress: 7, windowEndAt: 100 })
  assert.equal(value.serverNow, 10)
})
test('social time exclusions are exact contractual sampling fields, not arbitrary nested timestamps', () => {
  const resp = { serverNow: 1, squad: { serverNow: 2, dailyQuestProgress: 7, lastActiveAt: 20 },
    alliance: { serverNow: 3, fund: 19, members: [{ serverNow: 4, lastActiveAt: 30 }] }, events: [{ expiresAt: 50 }] }
  const normalized = stableConsumerApi(resp, '/social/summary')
  assert.deepEqual(normalized, { squad: { dailyQuestProgress: 7, lastActiveAt: 20 },
    alliance: { fund: 19, members: [{ serverNow: 4, lastActiveAt: 30 }] }, events: [{ expiresAt: 50 }] })
  assert.equal(stableConsumerApi(resp).squad.serverNow, 2)
  const a = { models: { lastResp: resp }, visible: [] }, b = structuredClone(a)
  b.models.lastResp.serverNow++; b.models.lastResp.squad.serverNow++; b.models.lastResp.alliance.serverNow++
  assert.equal(canonical(normalizeConsumerSnapshot(a).models), canonical(normalizeConsumerSnapshot(b).models))
  assert.equal(normalizeConsumerSnapshot(a).timeExclusions.length, 3)
  b.models.lastResp.squad.dailyQuestProgress++
  assert.notEqual(canonical(normalizeConsumerSnapshot(a).models), canonical(normalizeConsumerSnapshot(b).models))
})
test('rally source sampling time excludes neither departAt nor visible countdown', () => {
  const a = { models: { rallyData: { source: { serverNow: 10, rallies: [{ departAt: 100, members: [] }] }, myPlayerId: 'fixture' } },
    visible: [{ path: '/social/Detail', text: '剩余 1 分' }] }, b = structuredClone(a)
  b.models.rallyData.source.serverNow++
  assert.equal(canonical(normalizeConsumerSnapshot(a).models), canonical(normalizeConsumerSnapshot(b).models))
  b.models.rallyData.source.rallies[0].departAt++
  assert.notEqual(canonical(normalizeConsumerSnapshot(a).models), canonical(normalizeConsumerSnapshot(b).models))
  b.visible[0].text = '剩余 59 秒'
  assert.notEqual(canonical(normalizeConsumerSnapshot(a).visible), canonical(normalizeConsumerSnapshot(b).visible))
})
const timeSnapshot = () => ({ models: { activity: { rows: [{ activityId: 'activity-fixture', name: '活动', details: null, remainingText: '剩余 4 分',
  progressText: '2/5', rewardText: '金币 ×10', statusText: '进行中', windowEndAt: 300000 }] } },
visible: [{ path: '/quest[0]/ActivityRow[0]/Detail[0]', text: '2/5 · 金币 ×10\n剩余 4 分', box: [0, 0, 100, 30] }],
activityLabels: [{ index: 0, path: '/quest[0]/ActivityRow[0]/Detail[0]' }] })
const timeClock = (serverNow = 60000) => ({ data: { serverNow,
  activities: [{ id: 'activity-fixture', name: '活动', windowEndAt: 300000 }] },
  requestedAtMs: serverNow - 10, receivedAtMs: serverNow + 10 })
const sameNameActivities = () => {
  const raw = timeSnapshot(), clock = timeClock()
  raw.models.activity.rows.push({ ...raw.models.activity.rows[0], activityId: 'activity-other', windowEndAt: 180000, remainingText: '剩余 2 分' })
  raw.visible.push({ ...raw.visible[0], path: '/quest[0]/ActivityRow[1]/Detail[0]', text: '2/5 · 金币 ×10\n剩余 2 分' })
  raw.activityLabels.push({ index: 1, path: raw.visible[1].path })
  clock.data.activities.push({ ...clock.data.activities[0], id: 'activity-other', windowEndAt: 180000 })
  return { raw, clock }
}
test('activity countdown requires one-to-one label/model binding for same-name activities', () => {
  const { raw, clock } = sameNameActivities()
  raw.visible[1].text = raw.visible[0].text
  raw.activityLabels[1].index = 0
  assert.throws(() => normalizeConsumerSnapshot(raw, clock), /not-verified/)
})
test('activity countdown rejects ambiguous proof indices or visible paths', () => {
  for (const mutate of [
    (raw) => { raw.activityLabels[0].index = '0' },
    (raw) => { raw.visible.push({ ...raw.visible[0] }) },
    (raw) => { raw.activityLabels[1].path = raw.activityLabels[0].path },
  ]) {
    const { raw, clock } = sameNameActivities(); mutate(raw)
    assert.throws(() => normalizeConsumerSnapshot(raw, clock), /not-verified/)
  }
})
test('activity countdown accepts distinct one-to-one labels for same-name activities', () => {
  const a = sameNameActivities(), b = sameNameActivities()
  b.clock.data.serverNow += 60000; b.clock.requestedAtMs += 60000; b.clock.receivedAtMs += 60000
  for (const [index, remainingText] of ['剩余 3 分', '剩余 1 分'].entries()) {
    b.raw.models.activity.rows[index].remainingText = remainingText
    b.raw.visible[index].text = `2/5 · 金币 ×10\n${remainingText}`
  }
  const pick = ({ raw, clock }) => { const n = normalizeConsumerSnapshot(raw, clock); return canonical({ models: n.models, visible: n.visible }) }
  assert.equal(pick(a), pick(b))
})
test('activity countdown rejects a matching model/label with impossible 400-day duration', () => {
  const raw = timeSnapshot()
  raw.models.activity.rows[0].remainingText = '剩余 400 天'
  raw.visible[0].text = '2/5 · 金币 ×10\n剩余 400 天'
  assert.throws(() => normalizeConsumerSnapshot(raw, timeClock()), /not-verified/)
})
test('activity countdown rejects API time outside its actual local 1x request interval', () => {
  const clock = timeClock(); clock.data.serverNow = 1
  assert.throws(() => normalizeConsumerSnapshot(timeSnapshot(), clock), /not-verified/)
})
test('only proven activity Detail second-line countdown is normalized, with explicit boundary evidence', () => {
  const raw = timeSnapshot(), other = timeSnapshot()
  other.models.activity.rows[0].remainingText = '剩余 3 分'; other.visible[0].text = '2/5 · 金币 ×10\n剩余 3 分'
  const a = normalizeConsumerSnapshot(raw, timeClock()), b = normalizeConsumerSnapshot(other, timeClock(120000))
  assert.equal(canonical(a.visible), canonical(b.visible)); assert.equal(canonical(a.models), canonical(b.models))
  assert.equal(a.timeExclusions.length, 2); assert.match(a.timeExclusions[0].boundary, /第二行/)
  assert.equal(raw.visible[0].text, '2/5 · 金币 ×10\n剩余 4 分')
})
test('activity countdown requires the actual API row and request interval before excluding text', () => {
  assert.throws(() => normalizeConsumerSnapshot(timeSnapshot()), /not-verified/)
  for (const mutate of [
    (clock) => { clock.data.activities[0].id = 'another-activity' },
    (clock) => { clock.data.activities.push({ ...clock.data.activities[0] }) },
    (clock) => { clock.data.activities[0].windowEndAt = null },
    (clock) => { clock.data.activities[0].windowEndAt = clock.data.serverNow },
    (clock) => { clock.requestedAtMs = clock.receivedAtMs + 1 },
    (clock) => { clock.data.serverNow = clock.receivedAtMs + 1 },
  ]) {
    const clock = timeClock(); mutate(clock)
    assert.throws(() => normalizeConsumerSnapshot(timeSnapshot(), clock), /not-verified/)
  }
})
test('normalization preserves actual API window changes even though production display rows omit timestamps', () => {
  const a = timeSnapshot(), b = timeSnapshot(), ca = timeClock(), cb = timeClock()
  delete a.models.activity.rows[0].windowEndAt; delete b.models.activity.rows[0].windowEndAt
  cb.data.activities[0].windowEndAt += 60000
  b.models.activity.rows[0].remainingText = '剩余 5 分'; b.visible[0].text = '2/5 · 金币 ×10\n剩余 5 分'
  assert.notEqual(canonical(normalizeConsumerSnapshot(a, ca).models), canonical(normalizeConsumerSnapshot(b, cb).models))
})
test('duration-equivalent but non-production countdown units cannot be normalized away', () => {
  for (const [text, seconds] of [['剩余 60 分', 3600], ['剩余 24 小时', 86400], ['剩余 1 天 24 小时', 172800], ['剩余 1 小时 60 分', 7200]]) {
    const clock = timeClock(), raw = timeSnapshot()
    clock.data.activities[0].windowEndAt = clock.data.serverNow + seconds * 1000
    raw.models.activity.rows[0].remainingText = text; raw.visible[0].text = `2/5 · 金币 ×10\n${text}`
    assert.throws(() => normalizeConsumerSnapshot(raw, clock), /not-verified/, text)
  }
})
test('non-null activity details preserve visible content while proven hidden countdown stays stable', () => {
  const code = ts.transpileModule(readFileSync(new URL('../../client/assets/scripts/game/activity/ActivityPanel.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const exports = {}; new Function('exports', code)(exports)
  const sample = (serverNow) => {
    const clock = timeClock(serverNow)
    clock.data.activities[0] = { ...clock.data.activities[0], progress: 2, goal: 5, state: 'RUNNING', claimed: false,
      category: 'SIGN_IN', details: '每日签到领取奖励', rewards: [{ name: '金币', count: 10 }] }
    const row = exports.buildActivityList(clock.data, serverNow).rows[0]
    const raw = { models: { activity: { rows: [row] } }, activityLabels: [],
      visible: [{ path: '/quest[0]/ActivityRow[0]/Detail[0]', text: `${row.progressText} · ${row.rewardText}\n${row.details}`, box: [0, 0, 100, 30] }] }
    return { raw, clock }
  }
  const a = sample(60000), b = sample(120000)
  assert.notEqual(a.raw.models.activity.rows[0].remainingText, b.raw.models.activity.rows[0].remainingText)
  assert.equal(canonical(stableConsumerApi(a.clock.data)), canonical(stableConsumerApi(b.clock.data)))
  const pick = ({ raw, clock }) => { const n = normalizeConsumerSnapshot(raw, clock); return canonical({ models: n.models, visible: n.visible }) }
  assert.equal(pick(a), pick(b))
  assert.throws(() => normalizeConsumerSnapshot(a.raw), /not-verified/)
  b.raw.models.activity.rows[0].details = '签到奖励内容已变更'
  b.raw.visible[0].text = '2/5 · 金币 ×10\n签到奖励内容已变更'
  assert.notEqual(pick(a), pick(b))
  const invalid = sample(120000); invalid.raw.activityLabels.push({ index: 0, path: invalid.raw.visible[0].path })
  assert.throws(() => normalizeConsumerSnapshot(invalid.raw, invalid.clock), /not-verified/)
})
test('all production ActivityPanel countdown rounding boundaries are accepted only with matching real clock evidence', () => {
  const code = ts.transpileModule(readFileSync(new URL('../../client/assets/scripts/game/activity/ActivityPanel.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const exports = {}; new Function('exports', code)(exports)
  for (const seconds of [1, 59, 60, 119, 120, 3599, 3600, 3659, 3660, 86399, 86400, 90000, 34560000]) {
    const clock = timeClock(), raw = timeSnapshot()
    const source = { ...clock.data.activities[0], progress: 2, goal: 5, state: 'RUNNING', claimed: false,
      category: 'EVENT', details: null, rewards: [{ name: '金币', count: 10 }],
      windowEndAt: clock.data.serverNow + seconds * 1000 + 999 }
    clock.data.activities = [source]
    const row = exports.buildActivityList(clock.data, clock.data.serverNow).rows[0]
    raw.models.activity.rows = [row]; raw.visible[0].text = `${row.progressText} · ${row.rewardText}\n${row.remainingText}`
    assert.doesNotThrow(() => normalizeConsumerSnapshot(raw, clock), `${seconds}: ${row.remainingText}`)
  }
})
for (const [name, mutate] of [
  ['substantive details', (v) => { v.models.activity.rows[0].details = '剩余 4 分' }],
  ['first line changed', (v) => { v.visible[0].text = '3/5 · 金币 ×10\n剩余 4 分' }],
  ['wrong label', (v) => { v.activityLabels[0].path = '/quest[0]/QuestRow[0]/Detail[0]' }],
  ['unknown countdown', (v) => { v.models.activity.rows[0].remainingText = '剩余 4 秒' }],
]) test(`time exclusion refuses ${name}`, () => { const v = timeSnapshot(); mutate(v); assert.throws(() => normalizeConsumerSnapshot(v, timeClock()), /not-verified/) })
for (const [name, mutate] of [
  ['progress', (v) => { v.models.activity.rows[0].progressText = '3/5'; v.visible[0].text = '3/5 · 金币 ×10\n剩余 4 分' }],
  ['reward', (v) => { v.models.activity.rows[0].rewardText = '金币 ×11'; v.visible[0].text = '2/5 · 金币 ×11\n剩余 4 分' }],
  ['window', (v) => { v.models.activity.rows[0].windowEndAt++ }],
  ['geometry', (v) => { v.visible[0].box[3]++ }],
  ['historic first victory', (v) => { v.models.firstVictoryText = '首胜时间 2026-11-29 10:00' }],
]) test(`normalization preserves ${name} changes`, () => {
  const a = timeSnapshot(), b = timeSnapshot(); mutate(b)
  const pick = (v) => { const n = normalizeConsumerSnapshot(v, timeClock()); return canonical({ models: n.models, visible: n.visible }) }
  assert.notEqual(pick(a), pick(b))
})

const tabs = { bag: ['resource', 'bag'], hero: ['heroes', 'lineups'], quest: ['quest', 'signin', 'activity', 'achievement', 'firstkill'],
  stage: [], social: ['squad', 'alliance', 'help', 'events', 'chat', 'rally'] }
const apiPaths = { bag: ['/bag/list', '/resource/detail'], hero: ['/hero/list'], quest: ['/quest/list', '/activity/list'],
  stage: ['/stage/list', '/stamina'], social: ['/social/summary', '/chat/list', '/rally/list'] }
function fixtureArm(panel, mode, repeat = 1) {
  const specs = CONSUMERS.filter((s) => s.panel === panel)
  let state = { tab: tabs[panel][0] ?? null, page: 0, subtab: null }
  const totals = Object.fromEntries(specs.map((s) => [s.id, 0]))
  const drawn = (spec) => panel === 'quest' ? Number(spec.id === 'quest.activities' ? ['signin', 'activity'].includes(state.tab) : !['signin', 'activity'].includes(state.tab)) : 1
  const sample = () => ({ state: { ...state }, inputHash: H,
    visible: [{ path: `/${panel}/Title`, text: `${state.tab}:${state.subtab}:${state.page}`, box: [0, 0, 100, 30] }],
    pager: panel === 'stage' ? { next: { name: 'NextPageButton', usable: state.page === 0 }, prev: { name: 'PrevPageButton', usable: state.page === 1 } } : { next: null, prev: null },
    pools: Object.fromEntries(specs.map((spec) => {
      const n = totals[spec.id], live = drawn(spec), fresh = mode === 'normal' ? 0 : n
      return [spec.id, { initialCreated: 3, created: 3 + fresh, constructedRows: fresh, factoryOutputNodes: fresh * 4,
        acquires: n, releases: n, reused: mode === 'normal' ? n : 0, destroyedRows: mode === 'normal' ? 0 : 3 + fresh - live,
        destroyConfirmed: mode === 'normal' ? 0 : 3 + fresh - live, pendingDestroy: 0, idle: mode === 'normal' ? 3 - live : 0,
        live, drawn: live, presentedRows: live, bindingKeys: live, detachedBindingKeys: 0, danglingBindingKeys: 0, bindingCleanupFailures: 0, peakLive: 1 }]
    })) })
  const arm = { panel, mode, uidHash: H, poolSourceHash: H, discovery: { tabs: tabs[panel], bagTypes: panel === 'bag' ? ['CHEST', 'MATERIAL'] : [] },
    baseline: sample(), warmups: [], cycles: [], navigation: [{ clicked: true, verified: true, afterVerified: true, point: { x: 1, y: 2 } }],
    loginResponses: 1, failure: null, pageErrors: [], apiErrors: [], foreignRequests: [], businessWrites: [], contextClosed: true,
    inputObserverCleanup: { removed: true },
    apiInputs: apiPaths[panel].map((path) => ({ path, key: hash(path), method: path === '/chat/list' ? 'POST' : 'GET', hashes: [H], count: ['bag', 'stage'].includes(panel) || mode === 'normal' ? 2 : 7 })),
    cleanup: { confirmed: true, panelDetached: true, panelDestroyed: true, mapsCleared: true, engineFrames: 2,
      productionCleanup: { calls: 1, poolsCleared: true, mapsCleared: true, callbacksCleared: true }, pools: Object.fromEntries(specs.map((s) =>
      [s.id, { patchRestored: true, bindingKeys: 0, drawn: 0, idle: 0, live: 0, pendingDestroy: 0 }])) } }
  if (['bag', 'stage'].includes(panel)) Object.assign(arm, { contextId: H, panelUuid: `same-real-${panel}`, reusedCache: mode === 'disabled',
    loginSource: mode === 'normal' ? 'network' : 'shared-page', navigationSource: mode === 'normal' ? 'pointer' : 'shared-page',
    sharedNavigation: mode === 'disabled' ? { current: panel, active: true, sourceMode: 'normal' } : undefined,
    apiRequestCount: arm.apiInputs.reduce((total, input) => total + input.count, 0),
    restoration: mode === 'normal' ? { restored: true, pools: { [`${panel}.rows`]: { patchRestored: true } } } : undefined })
  const phase = (cycle) => {
    const actions = []
    const action = (kind, key, target) => {
      const from = { ...state }; state = { ...target }
      for (const spec of specs) totals[spec.id] += drawn(spec) * repeat
      const snapshot = sample()
      actions.push({ kind, key, from, to: { ...state }, node: kind === 'next' ? 'NextPageButton' : kind === 'prev' ? 'PrevPageButton' : `Tab_${key}`,
        clicked: true, verified: true, point: { x: 10, y: 20, reason: null }, snapshot })
    }
    if (panel === 'stage') {
      action('next', null, { ...state, page: 1 }); action('prev', null, { ...state, page: 0 })
    } else {
      const home = tabs[panel][0]
      for (const tab of [...tabs[panel].slice(1), home]) {
        action('tab', tab, { tab, page: 0, subtab: panel === 'bag' && tab === 'bag' ? 'CHEST' : null })
        if (panel === 'bag' && tab === 'bag') for (const type of ['MATERIAL', 'CHEST']) action('type', type, { ...state, subtab: type })
      }
    }
    return { cycle, actions, snapshot: sample() }
  }
  arm.warmups.push(phase(1))
  for (let i = 1; i <= 3; i++) arm.cycles.push(phase(i))
  return arm
}
const validReport = () => ({ arms: PANELS.flatMap((panel) => [fixtureArm(panel, 'normal'), fixtureArm(panel, 'disabled', 2)]),
  workload: { cycles: 3, warmupCycles: 1 }, inputs: { before: { artifact: H, sources: H, backend: H }, after: { artifact: H, sources: H, backend: H } },
  browserClosed: true, previewClosed: true, claims: { heapGcBenefit: false, fpsBenefit: false } })
test('oracle accepts all six pools, unequal refresh/API counts and per-acquire normalized construction', () => {
  const verdict = assessNodePoolConsumers(validReport())
  assert.equal(verdict.pass, true, JSON.stringify(verdict.checks.filter((c) => !c.pass)))
})
for (const [name, cleanup] of [['missing', undefined], ['null', null], ['empty', {}], ['false', { removed: false }], ['truthy string', { removed: 'true' }]]) {
  test(`oracle fails every arm when input observer cleanup is ${name}`, () => {
    for (const panel of PANELS) for (const mode of ['normal', 'disabled']) {
      const report = validReport(), arm = report.arms.find((value) => value.panel === panel && value.mode === mode)
      if (cleanup === undefined) delete arm.inputObserverCleanup
      else arm.inputObserverCleanup = cleanup
      report.verdict = assessNodePoolConsumers(report)
      const check = report.verdict.checks.find((value) => value.name === `${panel}/${mode}: restore/destroy/Map/context 全清理`)
      assert.equal(check?.pass, false, `${panel}/${mode}`)
      assert.equal(report.verdict.failed, true)
      assert.equal(consumerRunOutcome(report, true).exitCode, 1)
    }
  })
}
test('bag shared-page schedule keeps both modes in one session alongside stage', async () => {
  const module = await import('./node-pool-consumers.mjs')
  assert.ok(Array.isArray(module.CONSUMER_RUNS), 'shared-page schedule must be explicit')
  assert.deepEqual(module.CONSUMER_RUNS.filter((run) => run.panel === 'bag'), [{ panel: 'bag', modes: ['normal', 'disabled'] }])
  assert.equal(module.CONSUMER_RUNS.filter((run) => !['bag', 'stage'].includes(run.panel)).length, 6)
  assert.equal(module.CONSUMER_RUNS.flatMap((run) => run.modes).length, 10)
})
test('cross-time bag resources remain strict API and model inputs', () => {
  const before = { resources: [{ type: 'WOOD', current: 5373, lastSettle: 1000 }], serverNow: 1000 }
  for (const field of ['current', 'lastSettle']) {
    const after = structuredClone(before); after.resources[0][field]++
    assert.notEqual(canonical(stableConsumerApi(before, '/resource/detail')), canonical(stableConsumerApi(after, '/resource/detail')))
    const report = validReport(), arm = report.arms.find((value) => value.panel === 'bag' && value.mode === 'disabled')
    arm.apiInputs.find((input) => input.path === '/resource/detail').hashes = [hash(canonical(after))]
    assert.ok(assessNodePoolConsumers(report).checks.some((check) => !check.pass && check.name.startsWith('bag: API 数据')))
    const raw = { models: { resources: before }, visible: [] }, changed = { models: { resources: after }, visible: [] }
    assert.notEqual(canonical(normalizeConsumerSnapshot(raw).models), canonical(normalizeConsumerSnapshot(changed).models))
  }
})
const targetArm = (v, mode = 'disabled', panel = 'hero') => v.arms.find((a) => a.panel === panel && a.mode === mode)
function partialReport(panel = 'quest', mode = 'disabled') {
  const report = validReport(), arm = targetArm(report, mode, panel)
  Object.assign(arm, { status: 'not-verified', failure: 'not-verified: 后续阶段缺少合法前提', cycles: arm.cycles.slice(0, 1) })
  return report
}
for (const [name, mutate] of [
  ['one completed cycle', () => {}],
  ['only a valid baseline', (v) => { Object.assign(targetArm(v, 'disabled', 'quest'), { warmups: [], cycles: [] }) }],
  ['no collected measurements', (v) => {
    const arm = targetArm(v, 'disabled', 'quest')
    Object.assign(arm, { warmups: [], cycles: [], navigation: [], apiInputs: [] })
    delete arm.baseline; delete arm.poolSourceHash; delete arm.discovery
  }],
  ['both arms partially collected', (v) => {
    const arm = targetArm(v, 'normal', 'quest')
    Object.assign(arm, { status: 'not-verified', failure: 'not-verified: 后续阶段缺少合法前提', cycles: arm.cycles.slice(0, 1) })
  }],
  ['API data not yet collected', (v) => { targetArm(v, 'disabled', 'quest').apiInputs = [] }],
  ['discovery not yet collected', (v) => { const arm = targetArm(v, 'disabled', 'quest'); delete arm.discovery; arm.warmups = []; arm.cycles = [] }],
]) test(`partial evidence without a contradiction stays exit2: ${name}`, () => {
  const report = partialReport(); mutate(report); report.verdict = assessNodePoolConsumers(report)
  assert.equal(report.verdict.pass, false)
  assert.equal(report.verdict.failed, false, JSON.stringify(report.verdict.checks.filter((check) => !check.pass)))
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'not-verified', exitCode: 2 })
})
for (const panel of ['bag', 'stage']) test(`missing ${panel} workload before a shared handoff stays exit2`, () => {
  const report = validReport()
  for (const mode of ['normal', 'disabled']) {
    const arm = targetArm(report, mode, panel)
    Object.assign(arm, { status: 'not-verified', failure: 'not-verified: 缺真实行或分页', baseline: null,
      warmups: [], cycles: [], apiInputs: [], apiRequestCount: 0, discovery: null,
      contextId: hash(`${panel}-${mode}`), reusedCache: false, loginSource: 'network', navigationSource: 'pointer' })
    delete arm.restoration; delete arm.sharedNavigation
  }
  report.verdict = assessNodePoolConsumers(report)
  assert.equal(report.verdict.failed, false)
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'not-verified', exitCode: 2 })
})
for (const [name, panel, mode, mutate] of [
  ['source mismatch', 'quest', 'disabled', (a) => { a.poolSourceHash = hash('other') }],
  ['discovery mismatch', 'quest', 'disabled', (a) => { a.discovery = { ...a.discovery, tabs: [...a.discovery.tabs, 'other'] } }],
  ['API mismatch', 'quest', 'disabled', (a) => { a.apiInputs[0].hashes = [hash('other')] }],
  ['unstable API data', 'quest', 'disabled', (a) => { a.apiInputs[0].hashes.push(hash('other')) }],
  ['visible text mismatch', 'quest', 'disabled', (a) => { a.cycles[0].actions[0].snapshot.visible[0].text = 'different' }],
  ['visible geometry mismatch', 'quest', 'disabled', (a) => { a.cycles[0].actions[0].snapshot.visible[0].box[2]++ }],
  ['model mismatch', 'quest', 'disabled', (a) => { a.cycles[0].actions[0].snapshot.inputHash = hash('other') }],
  ['missed pointer', 'quest', 'disabled', (a) => { a.cycles[0].actions[0].verified = false }],
  ['missing pointer proof', 'quest', 'disabled', (a) => { delete a.cycles[0].actions[0].point }],
  ['missed navigation', 'quest', 'disabled', (a) => { a.navigation[0].afterVerified = false }],
  ['recorded cycle with missing action', 'quest', 'disabled', (a) => { a.cycles[0].actions.shift() }],
  ['dangling baseline binding', 'quest', 'disabled', (a) => { a.baseline.pools['quest.rows'].danglingBindingKeys = 1 }],
  ['baseline-only dangling binding', 'quest', 'disabled', (a) => {
    a.warmups = []; a.cycles = []; a.baseline.pools['quest.rows'].danglingBindingKeys = 1
  }],
  ['unconfirmed destruction', 'quest', 'disabled', (a) => { a.baseline.pools['quest.rows'].pendingDestroy = 1 }],
  ['forged construction count', 'quest', 'disabled', (a) => { a.cycles[0].snapshot.pools['quest.rows'].created++ }],
  ['no phase acquire', 'quest', 'disabled', (a) => {
    a.cycles[0].snapshot.pools['quest.rows'].acquires = a.warmups[0].snapshot.pools['quest.rows'].acquires
  }],
  ['disabled construction mismatch', 'quest', 'disabled', (a) => {
    const p = a.cycles[0].snapshot.pools['quest.rows']; p.created--; p.constructedRows--
  }],
  ['disabled reuse', 'quest', 'disabled', (a) => { a.cycles[0].snapshot.pools['quest.rows'].reused++ }],
  ['disabled idle retention', 'quest', 'disabled', (a) => { a.cycles[0].snapshot.pools['quest.rows'].idle++ }],
  ['disabled Map retention', 'quest', 'disabled', (a) => { a.cycles[0].snapshot.pools['quest.rows'].detachedBindingKeys++ }],
  ['normal construction growth', 'hero', 'normal', (a) => {
    const p = a.cycles[0].snapshot.pools['hero.rows']; p.created++; p.constructedRows++; p.factoryOutputNodes += 4
  }],
  ['normal reuse missing', 'hero', 'normal', (a) => { a.cycles[0].snapshot.pools['hero.rows'].reused = a.warmups[0].snapshot.pools['hero.rows'].reused }],
  ['shared context changed', 'bag', 'disabled', (a) => { a.contextId = hash('other') }],
  ['shared panel replaced', 'bag', 'disabled', (a) => { a.panelUuid = 'different-panel' }],
  ['shared cache lost', 'bag', 'disabled', (a) => { a.reusedCache = false }],
  ['shared API read added', 'bag', 'disabled', (a) => { a.apiInputs[0].count++; a.apiRequestCount++ }],
  ['shared restore failed', 'bag', 'disabled', (a, report) => { targetArm(report, 'normal', 'bag').restoration.pools['bag.rows'].patchRestored = false }],
]) test(`later missing prerequisite cannot hide collected ${name}`, () => {
  const report = partialReport(panel, mode), arm = targetArm(report, mode, panel)
  mutate(arm, report); report.verdict = assessNodePoolConsumers(report)
  assert.equal(report.verdict.failed, true, name)
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'failed', exitCode: 1 })
})
for (const [name, mutate, predicate] of [
  ['bag new context', (v) => { targetArm(v, 'disabled', 'bag').contextId = hash('another context') }, '同页'],
  ['bag replaced panel', (v) => { targetArm(v, 'disabled', 'bag').panelUuid = 'different-panel' }, '同页'],
  ['bag fresh cache', (v) => { targetArm(v, 'disabled', 'bag').reusedCache = false }, '同页'],
  ['bag duplicate login', (v) => { targetArm(v, 'disabled', 'bag').loginSource = 'network' }, '同页'],
  ['bag extra data read', (v) => { const arm = targetArm(v, 'disabled', 'bag'); arm.apiInputs[0].count++; arm.apiRequestCount++ }, '同页'],
  ['bag intermediate restore failed', (v) => { targetArm(v, 'normal', 'bag').restoration.pools['bag.rows'].patchRestored = false }, '同页'],
  ['data differs', (v) => { targetArm(v).cycles[0].actions[0].snapshot.visible[0].text = 'different' }, '可见内容'],
  ['geometry differs', (v) => { targetArm(v).cycles[0].actions[0].snapshot.visible[0].box[2]++ }, '可见内容'],
  ['model differs', (v) => { targetArm(v).cycles[0].actions[0].snapshot.inputHash = hash('other') }, '可见内容'],
  ['UID differs', (v) => { targetArm(v).uidHash = hash('other') }, '同一 UID'],
  ['source differs', (v) => { targetArm(v).poolSourceHash = hash('other') }, '生产实现'],
  ['pointer missed', (v) => { targetArm(v).cycles[0].actions[0].verified = false }, '真实点击'],
  ['pointer missing', (v) => { delete targetArm(v).cycles[0].actions[0].point }, '真实点击'],
  ['pointer same state', (v) => { const a = targetArm(v).cycles[0].actions[0]; a.snapshot.state = { ...a.from }; a.to = { ...a.from } }, '真实点击'],
  ['navigation missed', (v) => { targetArm(v).navigation[0].afterVerified = false }, '真实导航'],
  ['missing cycle', (v) => { targetArm(v).cycles.pop() }, '循环完整'],
  ['missing warmup', (v) => { targetArm(v).warmups = [] }, '循环完整'],
  ['two repeats', (v) => { v.workload.cycles = 2 }, '至少三轮'],
  ['missing scope', (v) => { delete targetArm(v).baseline.pools['hero.rows'] }, '计数真实'],
  ['empty pool', (v) => { for (const a of targetArm(v).cycles[0].actions) a.snapshot.pools['hero.rows'].drawn = 0 }, '计数真实'],
  ['all action rows empty despite acquire', (v) => {
    const a = targetArm(v)
    for (const snapshot of [a.baseline, ...[...a.warmups, ...a.cycles].flatMap((p) => [p.snapshot, ...p.actions.map((x) => x.snapshot)])]) {
      const p = snapshot.pools['hero.rows']; p.drawn = 0; p.live = 0; p.presentedRows = 0
    }
  }, '非空行实际展示'],
  ['no acquire', (v) => { const a = targetArm(v); a.cycles[0].snapshot.pools['hero.rows'].acquires = a.warmups[0].snapshot.pools['hero.rows'].acquires }, 'acquire 大于零'],
  ['no normal reuse', (v) => { targetArm(v, 'normal').cycles[2].snapshot.pools['hero.rows'].reused = 0 }, '真正复用'],
  ['normal keeps constructing', (v) => { const p = targetArm(v, 'normal').cycles[2].snapshot.pools['hero.rows']; p.created++; p.constructedRows++; p.factoryOutputNodes += 4 }, '峰值收敛'],
  ['disabled construction mismatch', (v) => { const p = targetArm(v).cycles[2].snapshot.pools['hero.rows']; p.created--; p.constructedRows-- }, '构造率'],
  ['disabled reuses', (v) => { targetArm(v).cycles[2].snapshot.pools['hero.rows'].reused++ }, '无复用'],
  ['disabled idle retained', (v) => { targetArm(v).cycles[2].snapshot.pools['hero.rows'].idle++ }, '无复用'],
  ['disabled Map retained', (v) => { targetArm(v).cycles[2].snapshot.pools['hero.rows'].detachedBindingKeys++ }, '留存Map'],
  ['created getter forged', (v) => { targetArm(v).cycles[2].snapshot.pools['hero.rows'].created++ }, '计数真实'],
  ['destroy merely requested', (v) => { targetArm(v).cycles[2].snapshot.pools['hero.rows'].pendingDestroy++ }, '已销毁'],
  ['business mutation', (v) => { targetArm(v).businessWrites.push({ method: 'POST', path: '/hero/levelUp' }) }, '业务写'],
  ['API content differs', (v) => { targetArm(v).apiInputs[0].hashes = [hash('other')] }, 'API 数据'],
  ['empty API', (v) => { targetArm(v).apiInputs = [] }, 'API 数据'],
  ['foreign origin', (v) => { targetArm(v).foreignRequests.push('http://127.0.0.1:8080') }, '越界'],
  ['page error', (v) => { targetArm(v).pageErrors.push('TypeError') }, '页面/接口'],
  ['input SHA changed', (v) => { v.inputs.after.sources = hash('other') }, 'SHA 未漂移'],
  ['restore failed', (v) => { targetArm(v).cleanup.pools['hero.rows'].patchRestored = false }, '全清理'],
  ['cleanup Map retained', (v) => { targetArm(v).cleanup.pools['hero.rows'].bindingKeys = 1 }, '全清理'],
  ['panel still valid', (v) => { targetArm(v).cleanup.panelDestroyed = false }, '全清理'],
  ['context open', (v) => { targetArm(v).contextClosed = false }, '全清理'],
  ['browser open', (v) => { v.browserClosed = false }, 'browser'],
  ['preview open', (v) => { v.previewClosed = false }, 'preview'],
  ['unearned memory claim', (v) => { v.claims.heapGcBenefit = true }, 'heap/GC'],
]) test(`oracle rejects ${name}`, () => {
  const value = validReport(); mutate(value)
  const verdict = assessNodePoolConsumers(value)
  assert.equal(verdict.pass, false)
  assert.ok(verdict.checks.some((c) => !c.pass && c.name.includes(predicate)), JSON.stringify(verdict.checks.filter((c) => !c.pass)))
  Object.assign(targetArm(value, 'normal', 'quest'), { status: 'not-verified', failure: 'not-verified: 缺同号合法前提' })
  value.verdict = assessNodePoolConsumers(value)
  assert.deepEqual(consumerRunOutcome(value, true), { status: 'failed', exitCode: 1 }, 'an unrelated missing prerequisite cannot downgrade an observed oracle failure')
})
test('empty report cannot become vacuously green', () => {
  assert.equal(assessNodePoolConsumers({}).pass, false); assert.equal(assessNodePoolConsumers(null).pass, false)
})

// 直接执行生产 NodePool.ts，只用最小 Cocos 假件；不连接、mock 或启动游戏 API/UI。
let nextId = 1, pendingDestruction = []
class FakeNode {
  constructor(name) { this.name = name; this.uuid = `fixture-${nextId++}`; this.children = []; this.parent = null;
    this.valid = true; this.active = true; this.requested = false; this.position = { x: 0, y: 0, z: 0 }; this.components = {}
    this.components['cc.UITransform'] = { width: 680, height: name === 'Game' ? 800 : 60, anchorX: 0.5, anchorY: 0.5,
      convertToWorldSpaceAR: (point) => ({ x: point.x, y: point.y, z: point.z }),
      getBoundingBoxToWorld: () => ({ x: -340, y: -30, width: 680, height: name === 'Game' ? 800 : 60 }) }
  }
  get activeInHierarchy() { return this.active && this.valid && (this.parent?.activeInHierarchy ?? true) }
  addChild(node) { node.removeFromParent(); this.children.push(node); node.parent = this }
  removeFromParent() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null }
  getChildByName(name) { return this.children.find((node) => node.name === name) ?? null }
  getComponent(name) { return this.components[name] ?? null }
  on(type, listener, target, capture) { (this.listeners ??= []).push({ type, listener, target, capture }) }
  off(type, listener, target, capture) { this.listeners = (this.listeners ?? []).filter((item) => item.type !== type || item.listener !== listener || item.target !== target || item.capture !== capture) }
  destroy() {
    if (this.requested) return false
    this.requested = true; pendingDestruction.push(this)
    return true
  }
  destroyImmediate() {
    if (!this.valid) return
    this.requested = true
    for (const component of Object.values(this.components)) component.onDestroy?.()
    for (const child of [...this.children]) child.destroyImmediate()
    this.valid = false; this.removeFromParent()
  }
}
function engineFrame() {
  for (const node of pendingDestruction.splice(0)) node.destroyImmediate()
  window.cc.director.emit(window.cc.Director.EVENT_END_FRAME)
}
function finishCleanup() {
  engineFrame(); engineFrame()
  return nodePoolConsumersPage({ op: 'confirmCleanup' })
}
let Pool
function productionPool() {
  if (Pool) return Pool
  const code = ts.transpileModule(readFileSync(new URL('../../client/assets/scripts/scene/NodePool.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const exports = {}
  new Function('require', 'exports', code)((name) => { assert.equal(name, 'cc'); return { Node: FakeNode } }, exports)
  Pool = exports.NodePool; return Pool
}
const panelContracts = new Map()
function productionPanelContract(panel) {
  if (panelContracts.has(panel)) return panelContracts.get(panel)
  const component = CONSUMERS.find((spec) => spec.panel === panel).component
  const source = ts.createSourceFile(`${component}.ts`, readFileSync(new URL(`../../client/assets/scripts/scene/${component}.ts`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const declaration = source.statements.find((node) => ts.isClassDeclaration(node) && node.name.text === component)
  const callbacks = declaration.members.filter((member) => ts.isPropertyDeclaration(member)
    && /^on[A-Z]/.test(member.name.getText(source)) && member.initializer?.kind === ts.SyntaxKind.NullKeyword)
    .map((member) => member.name.getText(source))
  const methods = declaration.members.filter((member) => member.name?.getText(source) === 'onDestroy'
    || (panel === 'quest' && member.name?.getText(source) === 'hidePrompt')
    // SocialPanelView.onDestroy 通过真实的行版本和弹层失效逻辑清理旧操作。
    || (panel === 'social' && ['invalidateRows', 'rowRevision'].includes(member.name?.getText(source)))
    || (ts.isPropertyDeclaration(member) && /^on[A-Z]/.test(member.name.getText(source)) && ts.isArrowFunction(member.initializer)))
  const code = ts.transpileModule(`class Cleanup { ${methods.map((member) => member.getText(source)).join('\n')} }; exports.Cleanup = Cleanup`,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const exports = {}
  new Function('exports', 'EMPTY_PERMISSIONS', 'createEntries', 'EMPTY_DISCOVERY', 'EMPTY_SQUAD_DISCOVERY', 'EMPTY_APPLICATIONS', code)
    (exports, {}, () => ({}), {}, {}, {})
  const result = { callbacks, Cleanup: exports.Cleanup }
  panelContracts.set(panel, result)
  return result
}
function withPanel(panel, mode, run, install = true) {
  const previous = globalThis.window, previousPending = pendingDestruction, specs = CONSUMERS.filter((s) => s.panel === panel), component = specs[0].component
  pendingDestruction = []
  const scene = new FakeNode('Scene'), game = new FakeNode('Game'), host = new FakeNode(panel)
  scene.addChild(game); game.addChild(host)
  const { callbacks, Cleanup } = productionPanelContract(panel)
  const view = Object.assign(new Cleanup(), { node: host, enabled: true, tab: tabs[panel][0] ?? null, page: 0,
    tabButtons: new Map(), tabLabels: new Map(), bag: { pages: [{ type: 'CHEST', items: [{}] }] }, resources: { wood: 3 },
    panel: { heroes: [{}] }, list: { rows: [{}] }, data: {}, activity: { rows: [] },
    listsByScope: new Map(['QUEST', 'ACHIEVEMENT', 'FIRST_KILL'].map((key) => [key, { rows: [{}] }])) })
  if (panel === 'quest') { delete view.tabButtons; view.tabNodes = new Map() }
  for (const key of tabs[panel]) {
    const node = new FakeNode(`Tab_${key}`); host.addChild(node)
    if (panel === 'quest') view.tabNodes.set(node, key); else view.tabButtons.set(key, node)
  }
  const instances = {}
  for (const spec of specs) {
    view[spec.drawn] = []; for (const key of spec.maps) view[key] = new Map()
    const parent = panel === 'hero' ? new FakeNode('ScrollContent') : host
    if (parent !== host) host.addChild(parent)
    const factory = () => {
      const root = new FakeNode(spec.root)
      const title = new FakeNode('Title'); title.components['cc.Label'] = { string: '夹具行', fontSize: 16, color: { r: 1, g: 2, b: 3, a: 255 } }; root.addChild(title)
      for (const key of spec.maps) {
        if (key === 'buttonKinds') for (let i = 0; i < 3; i++) { const button = new FakeNode(`Button${i}`); root.addChild(button); view[key].set(button, 'fixture-kind') }
        else view[key].set(root, 'fixture-value')
      }
      return root
    }
    const pool = new (productionPool())(parent, factory, 3)
    view[spec.pool] = pool; instances[spec.id] = pool
    for (let i = 0; i < 2; i++) view[spec.drawn].push(pool.acquire())
  }
  Object.assign(view, { promptPanel: null, optionHeroIds: new Map(), tabDots: new Map(),
    chatChannelButtons: new Map(), allianceMembers: [] })
  for (const key of callbacks) view[key] = () => {}
  view.onDestroy = view.onDestroy.bind(view)
  host.components[component] = view
  const listeners = new Map()
  const director = { getScene: () => scene,
    on: (event, listener) => { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(listener) },
    off: (event, listener) => listeners.get(event)?.delete(listener),
    emit: (event) => { for (const listener of [...(listeners.get(event) ?? [])]) listener() } }
  globalThis.window = { cc: { Node: FakeNode, Director: { EVENT_END_FRAME: 'end_frame' }, director,
    isValid: (node, strict = false) => node.valid && (!strict || !node.requested) } }
  const args = { panel, component, specs }
  const renderFixture = () => {
    for (const spec of specs) {
      const pool = instances[spec.id]
      pool.releaseAll(view[spec.drawn]); view[spec.drawn].length = 0
      for (let i = 0; i < 2; i++) {
        const node = pool.acquire(); view[spec.drawn].push(node)
        for (const key of spec.maps.filter((key) => key !== 'buttonKinds')) view[key].set(node, 'new-binding')
      }
    }
    engineFrame(); engineFrame()
  }
  try { return run({ view, host, specs, instances, args, renderFixture,
    initial: install ? nodePoolConsumersPage({ ...args, op: 'install', mode }) : null }) }
  finally { globalThis.window = previous; pendingDestruction = previousPending }
}
function paintActivityFixture(view, tab, page, remainingText = '剩余 4 分') {
  const code = ts.transpileModule(readFileSync(new URL('../../client/assets/scripts/game/ui/PanelPaging.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const paging = {}; new Function('exports', code)(paging)
  const rows = Array.from({ length: 9 }, (_, index) => ({ ...timeSnapshot().models.activity.rows[0],
    activityId: `activity-${index}`, category: index % 2 === 0 ? 'SIGN_IN' : 'EVENT', remainingText }))
  view.activity = { rows }; view.tab = tab; view.page = page
  const selected = rows.map((row, index) => ({ row, index })).filter(({ row }) => tab === 'signin' ? row.category === 'SIGN_IN' : row.category !== 'SIGN_IN')
  const perPage = paging.contentPerPage(selected.length, 3), slice = paging.pageWindow(selected.length, page, perPage)
  view.canNext = page < paging.pageCount(selected.length, perPage) - 1; view.canPrev = page > 0
  view.activityPool.releaseAll(view.drawnActivity); view.drawnActivity.length = 0
  for (const { row } of selected.slice(slice.start, slice.end)) {
    const root = view.activityPool.acquire(); view.drawnActivity.push(root)
    for (const [name, text] of [['Title', row.name], ['Status', row.statusText], ['Detail', `${row.progressText} · ${row.rewardText}\n${row.remainingText}`]]) {
      let label = root.getChildByName(name)
      if (!label) { label = new FakeNode(name); root.addChild(label) }
      label.components['cc.Label'] = { string: text, fontSize: 16, color: { r: 1, g: 2, b: 3, a: 255 } }
    }
  }
  const clock = timeClock(remainingText === '剩余 4 分' ? 60000 : 120000)
  clock.data.activities = rows.map((row) => ({ id: row.activityId, name: row.name, windowEndAt: row.windowEndAt }))
  return clock
}
for (const [tab, page, indices] of [['activity', 0, [1, 3]], ['activity', 1, [5, 7]], ['signin', 2, [8]]]) {
  test(`identical activity labels bind original indices on ${tab} page ${page}, including the short final page`, () => withPanel('quest', 'normal', ({ view }) => {
    const clockA = paintActivityFixture(view, tab, page), a = nodePoolConsumersPage({ op: 'sample' })
    assert.deepEqual(a.activityLabels.map((proof) => proof.index), indices)
    const clockB = paintActivityFixture(view, tab, page, '剩余 3 分'), b = nodePoolConsumersPage({ op: 'sample' })
    assert.deepEqual(b.activityLabels.map((proof) => proof.index), indices)
    const shape = (raw, clock) => { const value = normalizeConsumerSnapshot(raw, clock); return canonical({ models: value.models, visible: value.visible }) }
    assert.equal(shape(a, clockA), shape(b, clockB))
  }))
}
for (const [name, mutate] of [
  ...['Title', 'Status', 'Detail'].map((name) => [name, (view) => { view.drawnActivity[0].getChildByName(name).getComponent('cc.Label').string = 'wrong-visible-value' }]),
  ['missing rows', (view) => { view.activityPool.releaseAll(view.drawnActivity); view.drawnActivity.length = 0 }],
  ['invalid pagination', (view) => { view.canNext = false }],
]) test(`activity binding reports ${name} as a failure even after successful cleanup`, () => withPanel('quest', 'normal', ({ view }) => {
  paintActivityFixture(view, 'activity', 0); mutate(view)
  let failure
  assert.throws(() => nodePoolConsumersPage({ op: 'sample' }), (error) => {
    assert.match(error.message, /活动/); failure = runtimeArmFailure(error); return true
  })
  nodePoolConsumersPage({ op: 'cleanup' })
  const cleanup = finishCleanup(); assert.equal(cleanup.confirmed, true)
  const report = validReport()
  Object.assign(targetArm(report, 'normal', 'quest'), failure, { cleanup })
  report.verdict = assessNodePoolConsumers(report)
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'failed', exitCode: 1 })
  assert.equal(failure.status, 'failed')
}))
for (const panel of PANELS) test(`${panel}: cleanup observes exactly the production nullable callback slots`, () => withPanel(panel, 'normal', ({ view }) => {
  const internal = view.onConfirmHero
  // Cocos 销毁父面板时子按钮的事件处理器可能已被释放，不能再解绑。
  const visibility = []
  if (panel === 'quest') {
    const destroyed = { isValid: false, off: () => assert.fail('off after child destruction'),
      getChildByName: () => assert.fail('caption after child destruction'),
      set active(_) { assert.fail('toggle after child destruction') } }
    view.promptCancel = view.promptConfirm = view.promptPanel = destroyed
    view.prompt = {}; view.selectedHeroId = 'choice'
    view.onPromptVisibility = (value) => visibility.push(value)
  }
  const revision = view.rowRevision
  let pickerHidden = false
  if (panel === 'social') view.rolePicker = { hide: () => { pickerHidden = true } }
  nodePoolConsumersPage({ op: 'cleanup' })
  assert.deepEqual([...window.__ironoathNodePoolConsumersCleanup.callbacks].sort(), [...productionPanelContract(panel).callbacks].sort())
  const result = finishCleanup()
  assert.equal(result.productionCleanup.callbacksCleared, true, JSON.stringify(productionPanelContract(panel).callbacks.filter((key) => view[key] !== null)))
  assert.equal(result.confirmed, true)
  if (panel === 'social') {
    assert.ok(view.rowRevision > revision)
    assert.equal(pickerHidden, true)
  }
  if (panel === 'quest') {
    assert.equal(typeof internal, 'function'); assert.equal(view.onConfirmHero, internal)
    assert.equal(view.prompt, null); assert.equal(view.selectedHeroId, null)
    assert.deepEqual(visibility, [false])
  }
}))
for (const panel of PANELS) for (const key of productionPanelContract(panel).callbacks) {
  test(`${panel}: retaining external callback ${key} remains a cleanup failure`, () => withPanel(panel, 'normal', ({ view }) => {
    const cleanup = view.onDestroy
    view.onDestroy = () => { cleanup(); view[key] = () => {} }
    nodePoolConsumersPage({ op: 'cleanup' })
    const result = finishCleanup()
    assert.equal(result.productionCleanup.callbacksCleared, false); assert.equal(result.confirmed, false)
  }))
}
test('loaded empty bag fails its prerequisite immediately before pool installation', () => withPanel('bag', 'normal', ({ view, host, args }) => {
  assert.equal(window.__ironoathNodePoolConsumers, undefined)
  const loaded = view.bag
  view.bag = null
  assert.equal(nodePoolConsumersPage({ ...args, op: 'ready' }), false)
  view.bag = { pages: [] }; view.resources = null
  assert.equal(nodePoolConsumersPage({ ...args, op: 'ready' }), false)
  view.resources = { wood: 3 }
  assert.throws(() => nodePoolConsumersPage({ ...args, op: 'ready' }), /not-verified:.*非空物品页/)
  assert.equal(window.__ironoathNodePoolConsumers, undefined)
  host.active = false
  assert.equal(nodePoolConsumersPage({ ...args, op: 'ready' }), false)
  host.active = true; view.bag = loaded
  assert.equal(nodePoolConsumersPage({ ...args, op: 'ready' }), true)
}, false))
for (const panel of PANELS) for (const mode of ['normal', 'disabled']) test(`${panel}/${mode}: production pool fixture exercises actual patches, maps and cleanup`, () => withPanel(panel, mode, ({ view, specs, instances, renderFixture, initial }) => {
  const originalAcquire = Object.getPrototypeOf(instances[specs[0].id]).acquire
  for (let i = 0; i < 6; i++) renderFixture()
  const end = nodePoolConsumersPage({ op: 'sample' })
  assert.deepEqual(end.tabs.map((t) => t.key), tabs[panel])
  for (const spec of specs) {
    const p = end.pools[spec.id]
    assert.equal(p.acquires, 12); assert.equal(p.live, 2); assert.equal(p.presentedRows, 2)
    assert.equal(p.bindingCleanupFailures, 0); assert.equal(p.danglingBindingKeys, 0)
    if (mode === 'normal') {
      assert.equal(p.created, initial.pools[spec.id].created); assert.equal(p.constructedRows, 0); assert.equal(p.reused, 12)
    } else {
      assert.equal(p.constructedRows, 12); assert.equal(p.created, initial.pools[spec.id].created + 12)
      assert.equal(p.reused, 0); assert.equal(p.idle, 0); assert.equal(p.detachedBindingKeys, 0)
      assert.equal(p.destroyConfirmed, p.destroyedRows); assert.equal(p.pendingDestroy, 0)
      assert.equal(p.bindingKeys, spec.maps.length === 0 ? 0 : spec.panel === 'stage' ? 6 : 2)
    }
  }
  assert.equal(nodePoolConsumersPage({ op: 'cleanup' }).requested, true)
  const clean = finishCleanup()
  assert.equal(clean.confirmed, true); assert.equal(clean.panelDestroyed, true); assert.equal(clean.mapsCleared, true)
  for (const spec of specs) {
    assert.equal(instances[spec.id].acquire, originalAcquire)
    assert.equal(Object.hasOwn(instances[spec.id], 'acquire'), false)
    assert.deepEqual(clean.pools[spec.id], { patchRestored: true, bindingKeys: 0, drawn: 0, idle: 0, live: 0, pendingDestroy: 0 })
  }
  assert.equal(Object.entries(view).filter(([key, value]) => key !== 'listsByScope' && value instanceof Map).every(([, map]) => map.size === 0), true)
}))
test('bag shared-page restore preserves real cache and live rows, then reinstalls and fully destroys', () => withPanel('bag', 'normal', ({ view, host, args, renderFixture, instances }) => {
  const resources = view.resources, bag = view.bag, parent = host.parent
  const original = Object.getPrototypeOf(instances['bag.rows']).acquire
  for (let i = 0; i < 3; i++) renderFixture()
  const restored = nodePoolConsumersPage({ ...args, op: 'restore' })
  assert.equal(restored.restored, true)
  assert.equal(restored.pools['bag.rows'].patchRestored, true)
  assert.equal(host.parent, parent); assert.equal(host.valid, true); assert.equal(view.enabled, true)
  assert.equal(view.resources, resources); assert.equal(view.bag, bag)
  assert.equal(view.drawnRows.length, 2); assert.equal(instances['bag.rows'].liveCount, 2)
  assert.equal(instances['bag.rows'].acquire, original)
  assert.equal(Object.hasOwn(instances['bag.rows'], 'acquire'), false)
  const disabled = nodePoolConsumersPage({ ...args, op: 'install', mode: 'disabled' })
  assert.equal(disabled.reusedCache, true); assert.equal(disabled.panelUuid, host.uuid)
  for (let i = 0; i < 3; i++) renderFixture()
  const snapshot = nodePoolConsumersPage({ op: 'sample' })
  assert.equal(snapshot.pools['bag.rows'].constructedRows, 6)
  assert.equal(snapshot.pools['bag.rows'].reused, 0)
  assert.deepEqual(snapshot.models.resources, resources); assert.deepEqual(snapshot.models.bag, bag)
  nodePoolConsumersPage({ op: 'cleanup' })
  const cleaned = finishCleanup()
  assert.equal(cleaned.confirmed, true); assert.equal(cleaned.panelDestroyed, true)
}))
test('bag shared-page restore refuses mutated resources instead of normalizing current or lastSettle', () => withPanel('bag', 'normal', ({ view, args }) => {
  view.resources = { rows: [{ current: 5373, lastSettle: 1000 }] }
  assert.equal(nodePoolConsumersPage({ ...args, op: 'restore' }).restored, true)
  view.resources.rows[0].current++
  assert.throws(() => nodePoolConsumersPage({ ...args, op: 'install', mode: 'disabled' }), /同页.*缓存.*变化/)
  nodePoolConsumersPage({ op: 'cleanup' })
  assert.equal(finishCleanup().confirmed, true)
}))
test('replaced patch is rejected and originals remain restorable', () => withPanel('stage', 'disabled', ({ instances }) => {
  instances['stage.rows'].acquire = () => new FakeNode('forged')
  assert.throws(() => nodePoolConsumersPage({ op: 'sample' }), /patch unexpectedly replaced/)
  nodePoolConsumersPage({ op: 'cleanup' }); assert.equal(finishCleanup().confirmed, true)
}))
test('factory returning an existing UUID cannot masquerade as construction', () => withPanel('hero', 'disabled', ({ view, instances }) => {
  window.__ironoathNodePoolConsumers.pools[0].original.factory = () => view.drawnRows[0]
  assert.throws(() => instances['hero.rows'].acquire(), /已有 UUID/)
  nodePoolConsumersPage({ op: 'cleanup' })
  const cleanup = finishCleanup()
  assert.equal(cleanup.confirmed, false)
  assert.equal(cleanup.pools['hero.rows'].patchRestored, false)
}))
test('strict destroy-request is insufficient for final component cleanup', () => withPanel('quest', 'normal', () => {
  window.cc.isValid = (_node, strict = false) => !strict
  nodePoolConsumersPage({ op: 'cleanup' })
  assert.equal(nodePoolConsumersPage({ op: 'confirmCleanup' }).confirmed, false)
}))
test('startup discovery requires a unique active close control and ignores inactive modals', () => withPanel('hero', 'normal', () => {
  const scene = window.cc.director.getScene(), offline = new FakeNode('OfflineReport'), gift = new FakeNode('giftPopup')
  const dismiss = new FakeNode('离线汇总知道了'), close = new FakeNode('close')
  scene.addChild(offline); scene.addChild(gift); offline.addChild(dismiss); gift.addChild(close)
  assert.deepEqual(nodePoolConsumersPage({ op: 'startup' }).map((v) => [v.name, v.close.uuid]),
    [['OfflineReport', dismiss.uuid], ['giftPopup', close.uuid]])
  gift.addChild(new FakeNode('close'))
  assert.equal(nodePoolConsumersPage({ op: 'startup' })[1].close, null)
  gift.active = false; offline.active = false
  assert.deepEqual(nodePoolConsumersPage({ op: 'startup' }), [])
}))
test('navigation reads actual current and active state independently from a visible target', () => withPanel('hero', 'normal', ({ host }) => {
  const scene = window.cc.director.getScene(), navNode = new FakeNode('Nav'), button = new FakeNode('Nav-hero')
  scene.addChild(navNode); navNode.addChild(button); host.active = false
  const nav = { current: () => 'city', panelNodes: new Map([['hero', host]]), buttonNodes: new Map([['hero', button]]), moreOpen: false }
  navNode.components.PanelNav = nav
  const before = nodePoolConsumersPage({ op: 'navigation', panel: 'hero' })
  assert.equal(before.target.uuid, button.uuid); assert.equal(before.active, false); assert.equal(before.current, 'city')
  host.active = true; nav.current = () => 'hero'
  const after = nodePoolConsumersPage({ op: 'navigation', panel: 'hero' })
  assert.equal(after.active, true); assert.equal(after.current, 'hero')
}))
test('input diagnostics use the Game UITransform and detach from the original host after scene replacement', () => withPanel('hero', 'normal', () => {
  const scene = window.cc.director.getScene(), game = scene.getChildByName('Game')
  const overlay = new FakeNode('OfflineReport'), receiver = new FakeNode('scrim')
  delete scene.components['cc.UITransform']
  game.addChild(overlay); overlay.addChild(receiver)
  assert.equal(nodePoolConsumersPage({ op: 'observeInput' }).installed, true)
  assert.equal(scene.listeners?.length ?? 0, 0, 'Scene without UITransform must not receive an input listener')
  const listener = game.listeners.find((item) => item.type === 'touch-start' && item.capture === true)
  listener.listener({ type: 'touch-start', target: receiver })
  const state = nodePoolConsumersPage({ op: 'diagnostics' })
  assert.equal(state.receivedTouches[0].uuid, receiver.uuid)
  assert.equal(state.receivedTouches[0].target, 'Scene/Game/OfflineReport/scrim')
  assert.ok(state.activeLayers.some((item) => item.uuid === overlay.uuid))
  window.cc.director.getScene = () => new FakeNode('ReplacementScene')
  assert.equal(nodePoolConsumersPage({ op: 'stopInputObservation' }).removed, true)
  assert.equal(game.listeners.length, 0)
  assert.equal(nodePoolConsumersPage({ op: 'stopInputObservation' }).removed, true)
}))
test('input observer rejects missing UITransform, inactive or ambiguous Game hosts without installing', () => withPanel('hero', 'normal', () => {
  const scene = window.cc.director.getScene(), game = scene.getChildByName('Game')
  const transform = game.components['cc.UITransform']
  delete game.components['cc.UITransform']
  assert.throws(() => nodePoolConsumersPage({ op: 'observeInput' }), /输入观察器需要唯一且激活的 Game UITransform 宿主/)
  game.components['cc.UITransform'] = transform; game.active = false
  assert.throws(() => nodePoolConsumersPage({ op: 'observeInput' }), /输入观察器需要唯一且激活的 Game UITransform 宿主/)
  game.active = true; scene.addChild(new FakeNode('Game'))
  assert.throws(() => nodePoolConsumersPage({ op: 'observeInput' }), /输入观察器需要唯一且激活的 Game UITransform 宿主/)
  assert.equal(window.__ironoathNodePoolConsumersInput, undefined)
  assert.equal(scene.listeners?.length ?? 0, 0)
  assert.equal(game.listeners?.length ?? 0, 0)
}))
test('runtime clears asynchronous Guide after API settlement before discovering pointer controls', () => {
  const source = readFileSync(new URL('../verify-node-pool-consumers-runtime.mjs', import.meta.url), 'utf8')
  assert.match(source, /const preparePointer = async \(\) => \{\s*await settle\(\)\s*await hideGuideOverlay\(page, 0\)\s*await settle\(\)/)
  assert.match(source, /interaction\(!input\.activeLayers\.some/)
  assert.match(source, /await preparePointer\(\)\s*const modals =/)
  assert.match(source, /await preparePointer\(\)\s*let nav =/)
  assert.match(source, /await Promise\.all\(\[\s*page\.waitForResponse\(/)
  assert.ok(source.indexOf('page.waitForResponse(') < source.indexOf('page.goto('))
  assert.match(source, /url\.pathname === '\/player\/init'/)
  assert.match(source, /response\.request\(\)\.method\(\) === 'POST'/)
})
for (const kind of ['tab', 'type', 'next', 'prev']) test(`runtime re-resolves ${kind} UUID and from-state after pointer preparation`, async () => {
  const source = ts.createSourceFile('runtime.mjs', readFileSync(new URL('../verify-node-pool-consumers-runtime.mjs', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  let perform
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'perform') perform = node.initializer.getText(source)
    ts.forEachChild(node, visit)
  }
  visit(source); assert.ok(perform)
  const controls = (uuid) => ({ tabs: [{ key: 'resource', uuid, usable: true }], subtabs: [{ key: 'MATERIAL', uuid, usable: true }],
    pager: { next: { uuid, usable: true }, prev: { uuid, usable: true } } })
  const initial = { state: { tab: 'bag', subtab: 'CHEST', page: 0 }, ...controls('stale') }
  const fresh = { state: { tab: 'bag', subtab: 'CHEST', page: 2 }, ...controls('fresh') }
  const after = { state: kind === 'tab' ? { tab: 'resource', subtab: null, page: 0 }
    : kind === 'type' ? { tab: 'bag', subtab: 'MATERIAL', page: 0 }
      : { ...fresh.state, page: kind === 'next' ? 3 : 1 }, ...controls('after') }
  let prepared = false, clicked = false
  const make = new Function('preparePointer', 'interaction', 'clickNodeViaCocos', 'page', 'nodePoolConsumersPage', 'args', 'snapshot', 'point', 'panel', 'initial',
    `let current = initial; return { perform: ${perform}, current: () => current }`)
  const runtime = make(async () => { prepared = true }, (ok, message) => assert.ok(ok, message), async (_page, target) => {
    assert.equal(prepared, true); assert.equal(target.uuid, 'fresh'); clicked = true
    return { clicked: true, verified: true, node: 'real-target' }
  }, { waitForFunction: async () => {} }, nodePoolConsumersPage, {}, async () => {
    assert.equal(prepared, true); return clicked ? after : fresh
  }, () => ({ x: 10, y: 20 }), 'bag', initial)
  const actions = []
  await runtime.perform(kind, kind === 'tab' ? 'resource' : kind === 'type' ? 'MATERIAL' : null, actions)
  assert.equal(clicked, true); assert.equal(actions.length, 1)
  assert.deepEqual(actions[0].from, fresh.state); assert.deepEqual(actions[0].to, after.state)
  assert.equal(actions[0].verified, true); assert.equal(runtime.current(), after)
})
for (const [name, mutate] of [
  ['Graphics fill', (view) => { view.drawnRows[0].getComponent('cc.Graphics').fillColor.r = 250 }],
  ['Graphics stroke', (view) => { view.drawnRows[0].getComponent('cc.Graphics').strokeColor.g = 250 }],
  ['Label enabled', (view) => { view.drawnRows[0].getChildByName('Title').getComponent('cc.Label').enabled = false }],
]) test(`render style sampling detects ${name}`, () => withPanel('hero', 'normal', ({ view }) => {
  view.drawnRows[0].components['cc.Graphics'] = { enabled: true, fillColor: { r: 10, g: 20, b: 30, a: 255 },
    strokeColor: { r: 40, g: 50, b: 60, a: 255 }, lineWidth: 1 }
  const before = nodePoolConsumersPage({ op: 'sample' })
  mutate(view)
  const after = nodePoolConsumersPage({ op: 'sample' })
  assert.notEqual(canonical(before.visible), canonical(after.visible))
}))
test('Mask own bounds exclude rows hidden by a long active ScrollContent', () => withPanel('hero', 'normal', ({ host, view }) => {
  const content = view.drawnRows[0].parent, mask = new FakeNode('HeroRows')
  host.addChild(mask); mask.addChild(content); mask.components['cc.Mask'] = { enabled: true }
  Object.assign(mask.components['cc.UITransform'], { width: 100, height: 100, anchorX: 0, anchorY: 0,
    convertToWorldSpaceAR: (point) => ({ x: point.x, y: point.y, z: 0 }),
    getBoundingBoxToWorld: () => ({ x: -1000, y: -1000, width: 2000, height: 2000 }) })
  host.components['cc.UITransform'].getBoundingBoxToWorld = () => ({ x: -1000, y: -1000, width: 2000, height: 2000 })
  for (const row of view.drawnRows) Object.assign(row.components['cc.UITransform'], { width: 80, height: 30, anchorX: 0, anchorY: 0,
    convertToWorldSpaceAR: (point) => ({ x: point.x, y: point.y + content.position.y, z: 0 }),
    getBoundingBoxToWorld: () => ({ x: 0, y: content.position.y, width: 80, height: 30 }) })
  content.position.y = -200
  assert.equal(nodePoolConsumersPage({ op: 'sample' }).pools['hero.rows'].presentedRows, 0)
  content.position.y = 0
  assert.equal(nodePoolConsumersPage({ op: 'sample' }).pools['hero.rows'].presentedRows, 2)
}))
test('live binding values remain part of the model comparison', () => withPanel('hero', 'normal', ({ view }) => {
  const before = nodePoolConsumersPage({ op: 'sample' })
  view.rowHeroes.set(view.drawnRows[0], 'wrong-hero-id')
  const after = nodePoolConsumersPage({ op: 'sample' })
  assert.notEqual(canonical(before.models), canonical(after.models))
  assert.equal(canonical(before.visible), canonical(after.visible))
}))
test('production destruction cannot be replaced by harness pre-clearing', () => withPanel('hero', 'normal', ({ view }) => {
  view.onDestroy = () => {}
  nodePoolConsumersPage({ op: 'cleanup' })
  assert.equal(finishCleanup().confirmed, false)
}))
for (const missed of ['drawn', 'binding', 'callback']) test(`production onDestroy missing ${missed} cleanup stays red after engine destruction`, () => withPanel('hero', 'normal', ({ view, specs }) => {
  view.onDestroy = () => {
    for (const spec of specs) {
      view[spec.pool].destroy(); view[spec.pool] = null
      if (missed !== 'drawn') view[spec.drawn].length = 0
    }
    if (missed !== 'binding') for (const [key, value] of Object.entries(view)) if (value instanceof Map && key !== 'listsByScope') value.clear()
    if (missed !== 'callback') for (const key of productionPanelContract('hero').callbacks) view[key] = null
  }
  nodePoolConsumersPage({ op: 'cleanup' })
  const result = finishCleanup()
  assert.equal(result.panelDestroyed, true)
  assert.equal(result.confirmed, false)
  assert.equal(result.productionCleanup[{ drawn: 'poolsCleared', binding: 'mapsCleared', callback: 'callbacksCleared' }[missed]], false)
}))
test('production destruction is observed at the real onDestroy exit', () => withPanel('hero', 'normal', ({ view }) => {
  let calls = 0
  const destroy = view.onDestroy
  view.onDestroy = () => { calls++; destroy() }
  nodePoolConsumersPage({ op: 'cleanup' })
  assert.equal(calls, 0)
  assert.equal(nodePoolConsumersPage({ op: 'cleanupReady' }), false)
  engineFrame()
  assert.equal(calls, 1)
  assert.equal(nodePoolConsumersPage({ op: 'cleanupReady' }), false, 'one frame cannot prove nested deferred destruction')
  engineFrame()
  assert.equal(nodePoolConsumersPage({ op: 'cleanupReady' }), true)
  assert.equal(nodePoolConsumersPage({ op: 'confirmCleanup' }).confirmed, true)
}))
test('stage shared-page cache retains the exact legal non-full stamina model', async () => {
  const module = await import('./node-pool-consumers.mjs')
  assert.deepEqual(module.CONSUMER_RUNS.filter((run) => run.panel === 'stage'), [{ panel: 'stage', modes: ['normal', 'disabled'] }])
  withPanel('stage', 'normal', ({ view, args }) => {
    const list = view.list, stamina = { current: 119, cap: 120, recoverText: '每小时 +10 · 5 分 0 秒后 +1' }
    view.stamina = stamina
    assert.equal(nodePoolConsumersPage({ ...args, op: 'restore' }).restored, true)
    const after = nodePoolConsumersPage({ ...args, op: 'install', mode: 'disabled' })
    assert.equal(after.reusedCache, true); assert.equal(view.list, list); assert.equal(view.stamina, stamina)
    assert.equal(after.models.stamina.recoverText, stamina.recoverText)
  })
})
for (const [name, report, complete, expected] of [
  ['missing explicit prerequisite', { fatal: 'not-verified: 缺显式 BACKEND_ORIGIN', arms: [] }, false, { status: 'not-verified', exitCode: 2 }],
  ['unclassified preflight crash', { fatal: 'TypeError: unexpected failure', arms: [] }, false, { status: 'failed', exitCode: 1 }],
  ['late prerequisite-looking fatal', { fatal: 'not-verified: late failure', arms: [] }, true, { status: 'failed', exitCode: 1 }],
  ...['inputError', 'browserCloseError', 'previewCloseError'].map((key) => [key,
    { fatal: 'not-verified: 缺显式 BACKEND_ORIGIN', [key]: 'real failure', arms: [] }, false, { status: 'failed', exitCode: 1 }]),
  ['cleanup failure before preflight', { fatal: 'not-verified: 缺显式 BACKEND_ORIGIN', arms: [{ status: 'not-verified', cleanup: { confirmed: false } }] }, false, { status: 'failed', exitCode: 1 }],
  ['verified verdict', { arms: [], verdict: { pass: true } }, true, { status: 'verified', exitCode: 0 }],
]) test(`run outcome preserves ${name}`, async () => {
  const { consumerRunOutcome } = await import('./node-pool-consumers.mjs')
  assert.deepEqual(consumerRunOutcome(report, complete), expected)
})
test('mixed prerequisites never downgrade an interaction failure to exit two', async () => {
  const module = await import('./node-pool-consumers.mjs')
  assert.equal(typeof module.consumerRunOutcome, 'function')
  const value = validReport()
  value.arms[0].status = 'not-verified'; value.arms[0].failure = 'not-verified: empty bag'
  value.arms[2].status = 'failed'; value.arms[2].failure = 'pointer 后没有预期生产状态变化'
  value.verdict = assessNodePoolConsumers(value)
  assert.deepEqual(module.consumerRunOutcome(value, true), { status: 'failed', exitCode: 1 })
})
for (const all of [false, true]) test(`genuine ${all ? 'all-arm' : 'single-arm'} missing prerequisites remain exit two without independent failures`, () => {
  const report = validReport()
  for (const arm of all ? report.arms : [targetArm(report, 'normal', 'quest')]) {
    Object.assign(arm, { status: 'not-verified', failure: 'not-verified: 缺同号合法前提', baseline: null,
      warmups: [], cycles: [], cleanup: null, apiInputs: [], apiRequestCount: 0, discovery: null })
  }
  report.verdict = assessNodePoolConsumers(report)
  assert.equal(report.verdict.pass, false)
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'not-verified', exitCode: 2 })
})
for (const [name, mutate] of [
  ['close error', (report) => { targetArm(report).closeError = 'actual context.close failure' }],
  ['context not closed', (report) => { targetArm(report).contextClosed = false }],
]) test(`independent ${name} overrides an unrelated missing prerequisite`, () => {
  const report = validReport()
  Object.assign(targetArm(report, 'normal', 'quest'), { status: 'not-verified', failure: 'not-verified: 缺同号合法前提' })
  mutate(report); report.verdict = assessNodePoolConsumers(report)
  assert.deepEqual(consumerRunOutcome(report, true), { status: 'failed', exitCode: 1 })
})
test('runtime source has pointer-only navigation and no render/attach/emit/clock/API mocking', () => {
  const source = readFileSync(new URL('../verify-node-pool-consumers-runtime.mjs', import.meta.url), 'utf8')
  assert.match(source, /clickNodeViaCocos/); assert.match(source, /validateNodePoolABOwner/)
  assert.doesNotMatch(source, /\.emit\s*\(|\.attach\w*\s*\(|\.render\s*\(|route\.fulfill\s*\(|Date\.now\s*=/)
  assert.doesNotMatch(source, /process\.env\.(?:ROOT|OUT|PORT|BACKEND|NODE_POOL_AB_OWNER)\b/)
  assert.ok(source.indexOf("interaction(nav.current === panel && nav.active") < source.indexOf("await page.waitForFunction(nodePoolConsumersPage"))
  assert.doesNotMatch(source, /not-verified:\|Timeout/)
  assert.match(source, /\$\{panel\}-\$\{mode\}-failure\.png/)
})
