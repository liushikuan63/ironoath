import test from 'node:test'
import assert from 'node:assert/strict'
import { validateWarOwner, warGatePlan, serverDelayMs, trainingBatch,
  gateCaptureState } from './war-gate-fixture.mjs'

const SESSION = 'local_11111111-2222-4333-8444-555555555555'
const ownerInput = () => ({ owner: { sessionId: SESSION, host: 'claude-desktop',
  storage: 'memory', newUidOnly: true, pid: 4321, port: 19001, timeSpeed: 100 },
backend: 'http://127.0.0.1:19001', sessionId: SESSION, opsToken: 'explicit-isolated-test-token' })
const configs = () => [{ rows: [
  { id: 'new_gate_b', kind: 'GATE', x: 2, y: 3, defenderId: 'npc_b' },
  { id: 'new_capital', kind: 'CAPITAL', x: 4, y: 5, defenderId: 'npc_c' },
  { id: 'new_gate_a', kind: 'GATE', x: 6, y: 7, defenderId: 'npc_a' },
] }, { rows: Object.entries({ WAR_GATE_COUNT: 2, RALLY_MAX_SIZE_NATION: 50,
  RALLY_PREPARE_MAX_SECONDS: 1800, TRAIN_BATCH_MAX: 100000, HERO_STAR_MAX: 5,
  WAR_DURATION_MINUTES: 90 }).map(([id, value]) => ({ id, value })) },
{ rows: [{ id: 'unit_infantry_t1', trainTimeSec: 60,
  trainCostWood: 0, trainCostIron: 30, trainCostGrain: 20 }] }]
const trainInput = () => ({ owned: 0, target: 3490, troopCap: 3490, batchMax: 100000,
  resources: { IRON: { current: 100, cap: 10000 }, GRAIN: { current: 0, cap: 10000 } },
  unit: configs()[2].rows[0] })
const battleInput = () => ({ war: { hasWar: true, startedAt: 1000,
  phase: 'PREPARATION', preparationAbandoned: false, scores: [{ nationId: 'n1', gatesHeld: 1 }] },
warStartedAt: 1000, nationId: 'n1', gate: { id: 'configured_gate' }, rallyId: 'rally1',
march: { rallyId: 'rally1', targetId: 'configured_gate', status: 'STATIONED' }, previous: 0 })

test('explicit current Claude owner is accepted without a Codex identity shim', () => {
  const input = ownerInput()
  assert.equal(validateWarOwner(input), input.owner)
})

test('native Codex owner requires its own UUID and host', () => {
  const input = ownerInput()
  input.owner.host = 'codex'
  input.owner.sessionId = input.sessionId = SESSION.slice(6)
  assert.equal(validateWarOwner(input), input.owner)
})

for (const [name, mutate] of [
  ['missing owner', (input) => { delete input.owner }],
  ['foreign session', (input) => { input.sessionId = 'local_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }],
  ['Claude UUID masquerading as Codex', (input) => { input.owner.host = 'codex' }],
  ['unknown host', (input) => { input.owner.host = 'other-client' }],
  ['Mongo storage', (input) => { input.owner.storage = 'mongo' }],
  ['existing UID reuse', (input) => { input.owner.newUidOnly = false }],
  ['different port', (input) => { input.owner.port++ }],
  ['non-numeric PID', (input) => { input.owner.pid = '4321' }],
  ['nonpositive PID', (input) => { input.owner.pid = 0 }],
  ['unrecorded speed', (input) => { delete input.owner.timeSpeed }],
  ['ordinary 1x instance', (input) => { input.owner.timeSpeed = 1 }],
  ['implicit operations token', (input) => { delete input.opsToken }],
  ['blank operations token', (input) => { input.opsToken = '   ' }],
  ['localhost alias', (input) => { input.backend = 'http://localhost:19001' }],
  ['remote address', (input) => { input.backend = 'http://192.0.2.10:19001' }],
  ['origin with route', (input) => { input.backend += '/api' }],
  ['origin with credentials', (input) => { input.backend = 'http://user:pass@127.0.0.1:19001' }],
]) {
  test(`ownership rejects ${name} before business writes`, () => {
    const input = ownerInput()
    mutate(input)
    assert.throws(() => validateWarOwner(input))
  })
}

test('all configured gates are read rather than a historical four-gate ID list', () => {
  const plan = warGatePlan(...configs())
  assert.deepEqual(plan.gates.map((gate) => gate.id), ['new_gate_a', 'new_gate_b'])
  assert.equal(plan.members, 50)
  assert.equal(plan.durationSec, 5400)
  assert.equal(plan.prepareMinutes, 30)
})

for (const [name, mutate] of [
  ['missing gate', (input) => { input[0].rows.pop() }],
  ['duplicate coordinates', (input) => { Object.assign(input[0].rows[2], { x: 2, y: 3 }) }],
  ['duplicate gate ID', (input) => { input[0].rows[2].id = input[0].rows[0].id }],
  ['unconfigured defender', (input) => { input[0].rows[0].defenderId = '' }],
  ['changed rally capacity', (input) => { input[1].rows.find((row) => row.id === 'RALLY_MAX_SIZE_NATION').value = 49 }],
  ['missing training cost', (input) => { delete input[2].rows[0].trainCostIron }],
]) {
  test(`gate plan rejects ${name}`, () => {
    const input = configs()
    mutate(input)
    assert.throws(() => warGatePlan(...input))
  })
}

test('3490 normal T1 soldiers at 100x still require 2094 real seconds', () => {
  const now = 1700000000000
  assert.equal(serverDelayMs(now + 3490 * 60 * 1000, now, 100), 2094000)
  assert.equal(serverDelayMs(now - 1, now, 100), 0)
  assert.throws(() => serverDelayMs(now, now, 0))
  assert.throws(() => serverDelayMs(undefined, now, 100))
})

test('real training batches respect storage and grant only capacity-bounded deficits', () => {
  const input = trainInput()
  const batch = trainingBatch(input)
  assert.equal(batch.count, 332)
  assert.deepEqual(batch.rewards, [
    { type: 'RESOURCE', id: 'IRON', count: 9860, name: 'IRON' },
    { type: 'RESOURCE', id: 'GRAIN', count: 6640, name: 'GRAIN' },
  ])
  for (const reward of batch.rewards) {
    assert.ok(reward.count + input.resources[reward.id].current <= input.resources[reward.id].cap - 25)
  }
})

test('existing dev resources need no new resource mail', () => {
  const input = trainInput()
  input.resources.IRON.current = input.resources.GRAIN.current = 2000000
  assert.deepEqual(trainingBatch(input), { count: 3490, rewards: [] })
})

test('a real replenish never exceeds the remaining troop target or configured batch max', () => {
  const input = trainInput()
  input.owned = 3400
  input.batchMax = 20
  assert.equal(trainingBatch(input).count, 20)
})

for (const [name, mutate] of [
  ['zero troop capacity', (input) => { input.troopCap = 0 }],
  ['finished target', (input) => { input.owned = input.target }],
  ['fractional training quantity', (input) => { input.target = 1.5 }],
  ['negative cost', (input) => { input.unit.trainCostIron = -1 }],
  ['missing resource receipt', (input) => { delete input.resources.IRON }],
  ['insufficient storage for one soldier', (input) => { input.resources.IRON = { current: 0, cap: 26 } }],
]) {
  test(`real training refuses ${name}`, () => {
    const input = trainInput()
    mutate(input)
    assert.throws(() => trainingBatch(input))
  })
}

test('capture requires the matching real March and one newly held gate', () => {
  assert.equal(gateCaptureState(battleInput()), 'CAPTURED')
  const pending = battleInput()
  pending.march.status = 'FIGHTING'
  assert.equal(gateCaptureState(pending), 'PENDING')
})

test('a vanished March cannot alone prove a configured gate was captured', () => {
  const input = battleInput()
  input.march = null
  assert.equal(gateCaptureState(input), 'PENDING')
})

test('returning without a new gate is a failed real battle, not a prerequisite skip', () => {
  const input = battleInput()
  input.march.status = 'RETURNING'
  input.war.scores[0].gatesHeld = 0
  assert.equal(gateCaptureState(input), 'NO_CAPTURE')
})

for (const [name, mutate] of [
  ['another War', (input) => { input.war.startedAt++ }],
  ['abandoned preparation', (input) => { input.war.preparationAbandoned = true }],
  ['settled without observing siege', (input) => { input.war.phase = 'SETTLED' }],
  ['unrelated rally', (input) => { input.march.rallyId = 'other-rally' }],
  ['unrelated target', (input) => { input.march.targetId = 'other-gate' }],
  ['missing nation score', (input) => { input.war.scores = [] }],
  ['unexpected multi-gate jump', (input) => { input.war.scores[0].gatesHeld = 2 }],
]) {
  test(`capture receipt rejects ${name}`, () => {
    const input = battleInput()
    mutate(input)
    assert.throws(() => gateCaptureState(input))
  })
}

test('the last real gate can be captured during the live transition into SIEGE', () => {
  const input = battleInput()
  input.previous = 3
  input.war.phase = 'SIEGE'
  input.war.scores[0].gatesHeld = 4
  assert.equal(gateCaptureState(input), 'CAPTURED')
})
