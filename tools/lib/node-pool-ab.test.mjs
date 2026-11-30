import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { assessNodePoolAB, canonical, nodePoolABPage, stableArmyInput, validateNodePoolABOwner } from './node-pool-ab.mjs'

const HASH = 'a'.repeat(64)
const SESSION = 'local_11111111-2222-4333-8444-555555555555'
const ownerInput = () => ({ owner: { host: 'claude-desktop', sessionId: SESSION, pid: 4321, port: 9845,
  storage: 'memory', timeSpeed: 1, cityLevel: 1, newUidOnly: true, jar: 'D:/owned/runtime.jar',
  jarSha256: HASH, configDir: 'D:/owned/config', configHashes: { 'unit.json': HASH }, token: 'must-not-leak' },
backend: 'http://127.0.0.1:9845', sessionId: SESSION })
test('explicit current owner accepts ordinary memory/newUID and never forwards token', () => {
  const owner = validateNodePoolABOwner(ownerInput())
  assert.equal(owner.storage, 'memory')
  assert.equal(owner.timeSpeed, 1)
  assert.equal('token' in owner, false)
})
for (const [name, change] of [
  ['missing backend', (v) => { v.backend = '' }],
  ['remote backend', (v) => { v.backend = 'http://example.invalid:9845' }],
  ['ambiguous localhost', (v) => { v.backend = 'http://localhost:9845' }],
  ['credentials', (v) => { v.backend = 'http://user:secret@127.0.0.1:9845' }],
  ['path', (v) => { v.backend += '/other' }],
  ['other port', (v) => { v.owner.port++ }],
  ['other session', (v) => { v.sessionId = 'local_99999999-2222-4333-8444-555555555555' }],
  ['missing explicit session', (v) => { delete v.sessionId }],
  ['missing PID', (v) => { delete v.owner.pid }],
  ['persistent database', (v) => { v.owner.storage = 'mysql' }],
  ['boosted server', (v) => { v.owner.timeSpeed = 100 }],
  ['old account allowed', (v) => { v.owner.newUidOnly = false }],
  ['boosted city', (v) => { v.owner.cityLevel = 16 }],
  ['bad JAR hash', (v) => { v.owner.jarSha256 = 'unknown' }],
  ['empty configs', (v) => { v.owner.configHashes = {} }],
  ['config traversal', (v) => { v.owner.configHashes = { '../unit.json': HASH } }],
]) test(`owner rejects ${name}`, () => {
  const input = ownerInput(); change(input)
  assert.throws(() => validateNodePoolABOwner(input), /前提不足/)
})
const armyInput = () => ({ units: [{ unitId: 'unit_1', training: 0, finishAt: null, count: 0, serverNow: 1 }],
  hospital: { treating: false, capacity: 0 }, autoTrain: { enabled: false }, troopCap: 0, serverNow: 1 })
test('army comparison strips only serverNow and retains authoritative state', () => {
  const a = armyInput(), b = armyInput(); b.serverNow = 200; b.units[0].serverNow = 200
  assert.equal(canonical(stableArmyInput(a)), canonical(stableArmyInput(b)))
  b.units[0].count++
  assert.notEqual(canonical(stableArmyInput(a)), canonical(stableArmyInput(b)))
})
for (const [name, change] of [
  ['training', (v) => { v.units[0].training = 1 }],
  ['pending finish', (v) => { v.units[0].finishAt = 200 }],
  ['treatment', (v) => { v.hospital.treating = true }],
  ['auto train', (v) => { v.autoTrain.enabled = true }],
  ['empty workload', (v) => { v.units = [] }],
]) test(`army precondition rejects ${name}`, () => { const input = armyInput(); change(input); assert.throws(() => stableArmyInput(input)) })

const snapshot = (mode, n, filter = 'ALL') => ({ filter, page: 0, drawn: 2,
  visible: [{ path: '/army/Header', text: '部队', box: [80, 20], position: [0, 0] }],
  pool: { created: mode === 'normal' ? 3 : 3 + n, constructedRows: mode === 'normal' ? 0 : n,
    factoryOutputNodes: mode === 'normal' ? 0 : n * 4, acquires: n, releases: n,
    reused: mode === 'normal' ? n : 0, destroyedRows: mode === 'normal' ? 0 : n + 1,
    idle: mode === 'normal' ? 1 : 0, live: 2, bindingKeys: 6,
    detachedBindingKeys: 0, bindingCleanupFailures: 0 } })
function validReport() {
  const make = (mode) => ({ mode, uidHash: HASH, armyHash: HASH, poolSourceHash: HASH,
    tabs: [{ key: 'ONE', name: 'Tab_one' }, { key: 'ALL', name: 'Tab_all' }],
    baseline: snapshot(mode, 0), warm: snapshot(mode, 4),
    cycles: [8, 12, 16].map((n, index) => ({ cycle: index + 1, snapshot: snapshot(mode, n) })),
    actions: Array.from({ length: 8 }, (_, i) => ({ tab: i % 2 === 0 ? 'ONE' : 'ALL',
      clicked: true, verified: true, point: { x: 10, y: 20, reason: null },
      snapshot: snapshot(mode, i * 2, i % 2 === 0 ? 'ONE' : 'ALL') })),
    pageErrors: [], apiErrors: [], foreignRequests: [], measuredBusiness: [], armyResponses: 1, loginResponses: 1,
    cleanup: { patchRestored: true, bindingKeys: 0, drawn: 0, idle: 0, live: 0,
      panelDetached: true, panelDestroyed: true, confirmed: true }, contextClosed: true })
  return { arms: [make('normal'), make('disabled')], workload: { cycles: 3, warmupCycles: 1 },
    inputsUnchanged: true, claims: { heapGcBenefit: false } }
}
test('oracle accepts converged normal and growing, fresh-construction disabled', () => assert.equal(assessNodePoolAB(validReport()).pass, true))
for (const [name, mutate, failingCheck] of [
  ['disable ineffective', (v) => { v.arms[1].cycles = v.arms[0].cycles }, 'disabled 每轮'],
  ['normal keeps allocating', (v) => { const p = v.arms[0].cycles.at(-1).snapshot.pool; p.created++; p.constructedRows++ }, 'normal 预热'],
  ['presentation differs', (v) => { v.arms[1].actions[2].snapshot.visible[0].text = 'wrong' }, '可见内容'],
  ['geometry differs', (v) => { v.arms[1].actions[2].snapshot.visible[0].box = [90, 20] }, '可见内容'],
  ['click not verified', (v) => { v.arms[1].actions[0].verified = false }, '真实点击'],
  ['pointer differs', (v) => { v.arms[1].actions[0].point.x++ }, '可见内容'],
  ['pointer missing', (v) => { delete v.arms[1].actions[0].point }, '真实点击'],
  ['no state change', (v) => { v.arms[1].actions[0].snapshot.filter = 'ALL' }, '真实点击'],
  ['different UID', (v) => { v.arms[1].uidHash = 'b'.repeat(64) }, '同一 UID'],
  ['different input', (v) => { v.arms[1].armyHash = 'b'.repeat(64) }, '同一 UID'],
  ['different implementation', (v) => { v.arms[1].poolSourceHash = 'b'.repeat(64) }, '生产池实现'],
  ['missing measurement', (v) => { v.arms[1].cycles = [] }, '计数真实'],
  ['forged created getter', (v) => { v.arms[1].cycles[1].snapshot.pool.created++ }, '计数真实'],
  ['retained free rows', (v) => { v.arms[1].cycles[1].snapshot.pool.idle = 4 }, '没有复用'],
  ['retained map keys', (v) => { v.arms[1].cycles[1].snapshot.pool.detachedBindingKeys = 2 }, '没有复用'],
  ['wrong API action', (v) => { v.arms[1].measuredBusiness.push({ method: 'POST', path: '/army/train' }) }, 'API 副作用'],
  ['backend response failed', (v) => { v.arms[1].apiErrors.push({ code: 400 }) }, '错误响应'],
  ['foreign backend', (v) => { v.arms[1].foreignRequests.push({ origin: 'http://127.0.0.1:8080' }) }, '越界后端'],
  ['pageerror', (v) => { v.arms[0].pageErrors.push('TypeError') }, '无脚本'],
  ['patch not restored', (v) => { v.arms[1].cleanup.patchRestored = false }, '均清理'],
  ['page not closed', (v) => { v.arms[1].contextClosed = false }, '均清理'],
  ['build changed', (v) => { v.inputsUnchanged = false }, '冻结产物'],
  ['unearned heap claim', (v) => { v.claims.heapGcBenefit = true }, 'heap/GC'],
]) test(`oracle rejects ${name} at intended predicate`, () => {
  const report = validReport(); mutate(report)
  const verdict = assessNodePoolAB(report)
  assert.equal(verdict.pass, false)
  assert.ok(verdict.checks.some((check) => !check.pass && check.name.includes(failingCheck)), JSON.stringify(verdict.checks))
})
test('empty/malformed reports cannot go vacuously green', () => {
  assert.equal(assessNodePoolAB({}).pass, false)
  assert.equal(assessNodePoolAB(null).pass, false)
})

const ENTRY = fileURLToPath(new URL('../verify-node-pool-ab-runtime.mjs', import.meta.url))
for (const kind of ['existing-output', 'inside-artifact']) test(`CLI ${kind} precondition exits 2 without overwriting evidence or starting anything`, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'node-pool-ab-pure-'))
  try {
    const root = path.join(dir, 'artifact'), out = kind === 'inside-artifact' ? root : path.join(dir, 'evidence')
    mkdirSync(root); if (out !== root) mkdirSync(out)
    writeFileSync(path.join(root, 'index.html'), '<html>immutable fixture</html>')
    if (kind === 'existing-output') writeFileSync(path.join(out, 'node-pool-ab.json'), 'first-red-immutable')
    const owner = ownerInput().owner
    // 即便目标 guard 被误删，缺 JAR 也会在任何服务/浏览器启动前失败。
    owner.jar = path.join(dir, 'intentionally-missing.jar')
    const ownerFile = path.join(dir, 'owner.json')
    writeFileSync(ownerFile, JSON.stringify(owner))
    const result = spawnSync(process.execPath, [ENTRY], { encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, BACKEND_ORIGIN: 'http://127.0.0.1:9845', NODE_POOL_AB_OWNER: ownerFile,
        NODE_POOL_AB_SESSION_ID: SESSION, NODE_POOL_AB_ROOT: root, NODE_POOL_AB_OUT: out,
        NODE_POOL_AB_PORT: '8339', NODE_POOL_AB_CYCLES: '3', NODE_POOL_AB_WARMUP_CYCLES: '1' } })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /OUT/)
    assert.equal(readFileSync(path.join(root, 'index.html'), 'utf8'), '<html>immutable fixture</html>')
    if (kind === 'existing-output') assert.equal(readFileSync(path.join(out, 'node-pool-ab.json'), 'utf8'), 'first-red-immutable')
    else assert.throws(() => readFileSync(path.join(root, 'node-pool-ab.json')))
    assert.doesNotMatch(result.stdout, /must-not-leak|=== NodePool A\/B/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// 纯测直接执行当前生产 NodePool.ts（只把 cc.Node 换成几何最小假件），不是抄一个池实现。
// 它只验干预/清理接线；不冒充真实 Cocos Node 或 pointer/浏览器证据。
let nextId = 1
class FakeNode {
  constructor(name) { this.name = name; this.uuid = `pure-${nextId++}`; this.children = []; this.parent = null;
    this.active = true; this.valid = true; this.position = { x: 0, y: 0, z: 0 }; this.components = {} }
  get activeInHierarchy() { return this.active && this.valid && (this.parent?.activeInHierarchy ?? true) }
  addChild(node) { node.removeFromParent(); this.children.push(node); node.parent = this }
  removeFromParent() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null }
  getChildByName(name) { return this.children.find((node) => node.name === name) ?? null }
  getComponent(name) { return this.components[name] ?? null }
  destroy() { this.valid = false; for (const child of this.children) child.destroy(); return true }
}
function productionPool() {
  const file = fileURLToPath(new URL('../../client/assets/scripts/scene/NodePool.ts', import.meta.url))
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020 } }).outputText
  const exports = {}
  new Function('require', 'exports', code)((name) => {
    assert.equal(name, 'cc'); return { Node: FakeNode }
  }, exports)
  return exports.NodePool
}
function withPanel(mode, run) {
  const previous = globalThis.window
  const scene = new FakeNode('Scene'), canvas = new FakeNode('Canvas'), game = new FakeNode('Game'), army = new FakeNode('army')
  scene.addChild(canvas); canvas.addChild(game); game.addChild(army)
  const view = { node: army, enabled: true, filter: null, page: 0, drawnRows: [],
    trainButtons: new Map(), speedButtons: new Map(), cancelButtons: new Map(), tabButtons: new Map() }
  for (const [key, text] of [['ONE', 'one'], ['ALL', 'all']]) {
    const tab = new FakeNode(`Tab_${text}`); army.addChild(tab); view.tabButtons.set(key, tab)
  }
  const factory = () => {
    const row = new FakeNode('UnitRow')
    row.components['cc.Label'] = { string: '真实池的纯假件行', fontSize: 16, color: { r: 1, g: 2, b: 3, a: 255 } }
    for (const name of ['trainButtons', 'speedButtons', 'cancelButtons']) {
      const button = new FakeNode(name); row.addChild(button); view[name].set(button, null)
    }
    return row
  }
  const NodePool = productionPool()
  const pool = new NodePool(army, factory, 3)
  view.rowPool = pool
  const renderFixture = () => { pool.releaseAll(view.drawnRows); view.drawnRows.length = 0;
    for (let i = 0; i < 2; i++) view.drawnRows.push(pool.acquire()) }
  renderFixture()
  army.components.ArmyPanelView = view
  globalThis.window = { cc: { Node: FakeNode, director: { getScene: () => scene }, isValid: (node) => node.valid } }
  try { return run({ view, pool, army, renderFixture, initial: nodePoolABPage({ op: 'install', mode }) }) }
  finally { globalThis.window = previous }
}
for (const mode of ['normal', 'disabled']) test(`${mode} page intervention uses production pool and fully restores/clears it`, () => withPanel(mode, ({ pool, view, renderFixture, initial }) => {
  const acquireBefore = Object.getPrototypeOf(pool).acquire
  const released = [...view.drawnRows]
  for (let i = 0; i < 6; i++) renderFixture()
  const end = nodePoolABPage({ op: 'sample' })
  assert.equal(end.pool.acquires, 12)
  if (mode === 'normal') {
    assert.equal(end.pool.created, initial.pool.created)
    assert.equal(end.pool.constructedRows, 0)
    assert.equal(end.pool.reused, 12)
    assert.ok(released.every((node) => node.valid))
  } else {
    assert.equal(end.pool.constructedRows, 12)
    assert.equal(end.pool.created - initial.pool.created, 12)
    assert.equal(end.pool.factoryOutputNodes, 48)
    assert.equal(end.pool.reused, 0)
    assert.equal(end.pool.idle, 0)
    assert.equal(end.pool.detachedBindingKeys, 0)
    assert.equal(end.pool.bindingKeys, 6)
    assert.equal(end.pool.bindingCleanupFailures, 0)
    assert.ok(released.every((node) => !node.valid))
  }
  const cleanup = nodePoolABPage({ op: 'cleanup' })
  assert.equal(cleanup.patchRestored, true)
  assert.equal(cleanup.bindingKeys, 0)
  assert.equal(cleanup.panelDestroyed, true)
  assert.equal(cleanup.panelDetached, true)
  assert.equal(pool.acquire, acquireBefore)
  assert.equal(Object.hasOwn(pool, 'acquire'), false)
  assert.equal(Object.hasOwn(pool, 'release'), false)
  assert.equal(view.tabButtons.size, 0)
  assert.equal(nodePoolABPage({ op: 'confirmCleanup' }), true)
}))
test('intervention refuses a replaced patch instead of silently measuring its own fake counter', () => withPanel('disabled', ({ pool }) => {
  pool.acquire = () => new FakeNode('wrong')
  assert.throws(() => nodePoolABPage({ op: 'sample' }), /patch unexpectedly replaced/)
  assert.equal(nodePoolABPage({ op: 'cleanup' }).patchRestored, true)
}))
test('factory returning an existing row is not counted as a fresh construction', () => withPanel('disabled', ({ pool, view }) => {
  window.__ironoathNodePoolAB.original.factory = () => view.drawnRows[0]
  assert.throws(() => pool.acquire(), /fresh real Cocos UnitRow/)
  nodePoolABPage({ op: 'cleanup' })
  assert.equal(nodePoolABPage({ op: 'confirmCleanup' }), true)
}))
test('detach or strict destroy-request alone does not prove actual component cleanup', () => withPanel('normal', () => {
  window.cc.isValid = (_node, strict = false) => !strict
  assert.equal(nodePoolABPage({ op: 'cleanup' }).panelDestroyed, true)
  assert.equal(nodePoolABPage({ op: 'confirmCleanup' }), false)
}))
