/**
 * 职责：组合根 AppRoot 的单测 —— 按钮的意图有没有变成请求、响应有没有回到面板、
 *      失败时有没有偷刷新。
 * 依赖：真实的 NetModule / GameApi / GameSession / Store / TimeSync，只有传输是假的。
 *
 * <p>这个文件是「面板按钮通不通」这件事唯一的可验证证据：场景层（`scene/`）在本仓库里
 * 只能过类型桩，跑不起来。所以根被刻意做成不 import 'cc'，才能在这里被真实驱动。
 *
 * <p>假传输用「路径 → 响应」的路由表而不是脚本队列：根一次启动就要发九个请求，
 * 按顺序排的脚本会让每条断言都依赖前面几条的执行次数（本项目踩过这种假绿）。
 */
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as nationPanelLogic from '../assets/scripts/game/nation/NationPanel'
import type { NationPanelView as NationPanelData } from '../assets/scripts/game/nation/NationPanel'
import type { NationResp, WarStatusResp } from '../assets/scripts/net/generated/NationProtocol'
import { NetModule } from '../assets/scripts/net/NetModule'
import type { NetConfig, NetDeps } from '../assets/scripts/net/NetModule'
import type { HttpResponse, HttpTransport, SocketCallbacks, SocketTransport } from '../assets/scripts/net/NetTransport'
import { Prng } from '../assets/scripts/core/Prng'
import { TimeSync } from '../assets/scripts/core/TimeSync'
import { Store } from '../assets/scripts/game/store/Store'
import { GameApi } from '../assets/scripts/game/session/GameApi'
import type { GameApiDeps } from '../assets/scripts/game/session/GameApi'
import { GameSession } from '../assets/scripts/game/session/GameSession'
import { AppRoot } from '../assets/scripts/game/session/AppRoot'
import type { AutoRefillConfirmationView } from '../assets/scripts/game/army/AutoTrain'
import { applyAutoTrainDefaultBatches, autoTrainDefaultBatchBudget } from '../assets/scripts/game/army/AutoTrain'
import type { QuestScope } from '../assets/scripts/game/quest/QuestScope'
import type { QuestListResp } from '../assets/scripts/net/generated/QuestProtocol'
import type { RallyPanelData } from '../assets/scripts/game/session/AppRoot'
import type { AvatarFramesView, OfflineReportPopup, PanelTargets, ShopView } from '../assets/scripts/game/session/AppRoot'
import type {
  ChatActionChoice, LineupChoice, ResearchSpeedupChoice, ShareChannelChoice, SpeedupChoice,
} from '../assets/scripts/game/session/Choices'
import type { ChatPanelData } from '../assets/scripts/game/social/ChatPanel'
import type { RankBoardView } from '../assets/scripts/game/power/RankBoard'
import type { SeasonPanelView } from '../assets/scripts/game/season/SeasonPanel'
import type { TechPanelView } from '../assets/scripts/game/tech/TechPanel'
import type { EquipPanelView } from '../assets/scripts/game/equip/EquipPanel'
import type { ExpPickView } from '../assets/scripts/game/hero/ExpPick'
import type { AwakenPickView } from '../assets/scripts/game/hero/AwakenPick'
import type { HeroComposeView } from '../assets/scripts/game/hero/HeroCompose'
import type { GachaPanelView } from '../assets/scripts/game/gacha/GachaPanel'
import type { GachaDisclosure } from '../assets/scripts/game/gacha/GachaDisclosure'
import type { GachaHistoryView } from '../assets/scripts/game/gacha/GachaHistory'
import type { LineupEditView } from '../assets/scripts/game/hero/LineupEdit'
import type { PermissionState } from '../assets/scripts/game/social/PermissionGates'
import type { CreateEntry, CreateForm, CreateScope } from '../assets/scripts/game/social/SocialCreate'
import type { ExitKey } from '../assets/scripts/game/social/SocialExit'
import type { DiscoveryView } from '../assets/scripts/game/social/AllianceDiscovery'
import type { SquadListView } from '../assets/scripts/game/social/SquadDiscovery'
import type { ApplicationView } from '../assets/scripts/game/social/AllianceApplications'
import type { SkillPickView } from '../assets/scripts/game/hero/SkillPick'
import type { MarchComposeView } from '../assets/scripts/game/session/AppRoot'
import type { ChoiceOption } from '../assets/scripts/game/session/Choices'
import { buildActivityList } from '../assets/scripts/game/activity/ActivityPanel'
import type { ActivityListResp } from '../assets/scripts/net/generated/ActivityProtocol'
import type { ClientReddotTree } from '../assets/scripts/game/reddot/ReddotTree'
import { resetWorld, initializeWorld, feedViewport } from '../assets/scripts/game/world/WorldContext'

const SERVER_NOW = 1_788_000_000_000

function migrationNation(nationId = 'migration-nation', capitalX = 17, capitalY = 18,
  serverNow = SERVER_NOW): NationResp {
  return { nation: { nationId, name: '迁都测试国', kingId: 'another-king', level: 2,
    allianceCount: 1, memberCap: 4, capitalX, capitalY, treasury: 1000,
    treasuryCap: 10000, myOffice: null, serverNow }, serverNow }
}

async function migrationHarness(options: { delay?: NetDeps['delay'] } = {}) {
  const h = harness(options)
  const views: NationPanelData[] = []
  h.targets.nation = value => views.push(value)
  await h.root.start('dev-capital-migration', '君')
  h.http.overrides.set('/nation', migrationNation())
  h.http.overrides.set('/nation/treasury', { balance: 1000, logs: [], serverNow: SERVER_NOW })
  const war: WarStatusResp = { hasWar: false, phase: null, startedAt: null, remainingSec: 0,
    durationSec: 600, gateCount: 4, capitalHolder: null, capitalHolderName: null, scores: [],
    totalKills: 0, serverGoalKills: 100, serverGoalReached: false, myFatigue: 0,
    fatigueMax: 100, canMarch: true, serverNow: SERVER_NOW, myGoalClaimed: false,
    preparationAbandoned: false, capitalWarWindowOpen: true }
  h.http.overrides.set('/nation/war', war)
  h.http.overrides.set('/nation/war/cooldowns', { cooldowns: [], serverNow: SERVER_NOW })
  h.http.overrides.set('/nation/capital/migrate', { nationId: 'migration-nation',
    capitalX: 96, capitalY: 97, serverNow: SERVER_NOW + 1 })
  const post = h.http.post.bind(h.http)
  h.http.post = async (url, bodyText, headers) => {
    const response = await post(url, bodyText, headers)
    if (new URL(url).pathname === '/nation/capital/migrate') {
      const envelope = JSON.parse(response.bodyText) as { code: number; data: {
        nationId: string; capitalX: number; capitalY: number; serverNow: number } | null }
      const current = h.http.overrides.get('/nation') as NationResp
      if (envelope.code === 0 && envelope.data?.nationId === current.nation.nationId) {
        const moved = envelope.data
        h.http.overrides.set('/nation', { nation: { ...current.nation,
          capitalX: moved.capitalX, capitalY: moved.capitalY, serverNow: moved.serverNow },
          serverNow: moved.serverNow })
      }
    }
    return response
  }
  await h.root.openNation()
  await h.root.selectNationTab('CAPITAL')
  return { h, views, latest: () => {
    const value = views.at(-1)
    assert.ok(value !== undefined)
    return value
  } }
}

/** 扣住已经取到的旧响应；后发请求仍走真实传输和最新路由表。 */
function holdMigrationRead(http: RoutingHttp, route: string) {
  const get = http.get.bind(http)
  let release!: () => void, started!: () => void, held = false
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  http.get = async (url, headers) => {
    const response = await get(url, headers)
    if (new URL(url).pathname === route && !held) {
      held = true; started(); await gate
    }
    return response
  }
  return { waiting, release }
}

function migrationReadState(root: AppRoot): unknown[] {
  return ['nationResp', 'nationTreasuryResp', 'permissions', 'nationWarResp',
    'nationWarCooldowns', 'nationCandidates', 'nationTechResp', 'nationPolicyResp',
    'nationRelations', 'nationNotice', 'nationNoticeTone']
    .map(key => Reflect.get(root, key) as unknown)
}

/** 只替换 Cocos 控件外壳；执行真实视图的输入事件、二次确认和持久输入框可见性。 */
class MigrationInputNode {
  active = true
  layer = 0
  readonly components = new Map<unknown, object>()
  readonly events = new Map<string, () => void>()
  addChild(_node: MigrationInputNode): void { /* no engine rendering */ }
  setPosition(_position: unknown): void { /* no engine rendering */ }
  addComponent<T extends object>(ctor: new () => T): T {
    const value = Object.assign(new ctor(), { node: this })
    this.components.set(ctor, value)
    return value
  }
  getComponent<T extends object>(ctor: new () => T): T | null {
    return this.components.get(ctor) as T | undefined ?? null
  }
  on(event: string, callback: () => void): void { this.events.set(event, callback) }
}
class MigrationEditBox {
  static readonly InputMode = { SINGLE_LINE: 1 }
  static readonly EventType = { TEXT_CHANGED: 'text-changed' }
  string = ''
  textLabel = null
}
class MigrationGraphics {
  roundRect(): void { /* no engine rendering */ }
  fill(): void { /* no engine rendering */ }
  stroke(): void { /* no engine rendering */ }
}
interface MigrationSceneProbe {
  built: boolean
  data: NationPanelData | null
  draft: { migrationX: string; migrationY: string; armed: boolean }
  inputs: Map<string, MigrationInputNode>
  onMigrateCapital: ((x: number, y: number) => Promise<void>) | null
  attach(data: NationPanelData): void
  beginSession(): void
  redraw(): void
  syncInputVisibility(): void
  drawCapitalMigration(left: number, top: number, data: NationPanelData): number
  confirmCapitalMigration(): Promise<void>
  label(text: string, ...args: unknown[]): unknown
  button(name: string, text: string, x: number, y: number, width: number,
    enabled: boolean, onClick: () => void): void
}

function migrationScene(data: NationPanelData) {
  // 编译目录可以嵌套在 client/temp 下，始终从本次测试所属的客户端取真实场景。
  let clientDir = __dirname
  while (!existsSync(path.join(clientDir, 'tsconfig.test.json'))) {
    const parent = path.dirname(clientDir)
    if (parent === clientDir) throw new Error('找不到迁都测试所属的客户端目录：' + __dirname)
    clientDir = parent
  }
  const source = readFileSync(path.join(clientDir, 'assets/scripts/scene/NationPanelView.ts'), 'utf8')
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS, experimentalDecorators: true } }).outputText
  const exported: { NationPanelView?: new () => MigrationSceneProbe } = {}
  class Value { constructor(..._values: unknown[]) { /* Cocos value shell */ } }
  runInNewContext(output, { exports: exported, require: (id: string) => {
    if (id === 'cc') return { _decorator: { ccclass: () => (target: unknown) => target },
      Component: class { node = new MigrationInputNode(); isValid = true }, Color: Value,
      Node: MigrationInputNode, EditBox: MigrationEditBox, Graphics: MigrationGraphics,
      UITransform: Value, Vec3: Value, Size: Value }
    if (id === '../game/nation/NationPanel') return nationPanelLogic
    if (id === './UiFont' || id === './ArtCatalog' || id === './DialogStyle') return {}
    throw new Error(`未提供的国家视图测试依赖：${id}`)
  } })
  assert.ok(exported.NationPanelView !== undefined)
  const scene = new exported.NationPanelView()
  const buttons = new Map<string, { text: string; enabled: boolean; click: () => void }>()
  const labels: string[] = [], flights: Promise<void>[] = []
  scene.label = text => { labels.push(text); return null }
  scene.button = (name, text, _x, _y, _width, enabled, click) => buttons.set(name, { text, enabled, click })
  scene.redraw = () => {
    labels.length = 0
    buttons.clear()
    scene.syncInputVisibility()
    if (scene.data?.mode === 'MEMBER' && scene.data.tab === 'CAPITAL') {
      scene.drawCapitalMigration(0, 240, scene.data)
    }
  }
  const confirm = scene.confirmCapitalMigration.bind(scene)
  scene.confirmCapitalMigration = () => { const flight = confirm(); flights.push(flight); return flight }
  scene.built = true
  scene.attach(data)
  return { scene, labels, buttons,
    edit(name: 'MigrationXInput' | 'MigrationYInput', value: string) {
      const node = scene.inputs.get(name), box = node?.getComponent(MigrationEditBox)
      assert.ok(node !== undefined && box !== null && box !== undefined)
      box.string = value
      node.events.get(MigrationEditBox.EventType.TEXT_CHANGED)?.()
    },
    click() {
      const button = buttons.get('MigrateCapitalButton')
      assert.ok(button !== undefined)
      if (button.enabled) button.click()
      return flights.at(-1) ?? Promise.resolve()
    },
    wire(root: AppRoot) {
      const bootstrap = readFileSync(path.join(clientDir, 'assets/scripts/scene/GameBootstrap.ts'), 'utf8')
      const binding = /nation\.onMigrateCapital = [^\r\n]+/.exec(bootstrap)?.[0]
      assert.ok(binding !== undefined, '必须执行生产绑定，不能在测试中另接一条请求路径')
      runInNewContext(`(function () { ${binding} }).call(host)`, { nation: scene, host: { root } })
    },
  }
}

test('迁都：真实页签和回调首次只确认，第二次才发带幂等键的请求并核实当前坐标', async () => {
  const m = await migrationHarness(), p = migrationScene(m.latest())
  p.wire(m.h.root)
  m.h.targets.nation = view => { m.views.push(view); p.scene.attach(view) }
  assert.equal(nationPanelLogic.NATION_TABS.find(tab => tab.key === 'CAPITAL')?.label, '迁都')
  assert.equal(m.latest().tab, 'CAPITAL')
  p.edit('MigrationXInput', '40'); p.edit('MigrationYInput', '41')
  await p.click()
  assert.equal(m.h.http.countOf('/nation/capital/migrate'), 0)
  assert.equal(p.buttons.get('MigrateCapitalButton')?.text, '再次确认迁都')
  assert.ok(p.labels.some(text => text.includes('40, 41')))
  const reads = m.h.http.countOf('/nation')
  await p.click()
  const request = m.h.http.calls.find(call => call.path === '/nation/capital/migrate')
  assert.ok(request !== undefined)
  assert.equal(request.method, 'POST')
  assert.deepEqual(Object.keys(request.body).sort(), ['requestId', 'x', 'y'])
  assert.deepEqual([request.body.x, request.body.y], [40, 41])
  assert.match(String(request.body.requestId), /^req-\d+$/)
  assert.equal(request.headers.Authorization, 'Bearer session-token-1')
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 96, y: 97 })
  assert.equal(m.latest().summary.find(row => row.key === 'capital')?.text, '都城：96, 97')
  assert.equal(m.latest().notice, '迁都已完成，当前都城：96, 97')
  assert.equal(m.latest().noticeTone, 'ok')
  assert.ok(p.labels.includes('当前都城：96, 97'))
  assert.equal(m.h.http.countOf('/nation'), reads + 1, '写操作结束后必须重新读取权威状态')
  m.h.http.bizFailNext = { code: 13001, msg: '操作失败', detail: '当前官职无权迁都' }
  await p.click(); await p.click()
  assert.equal(m.latest().notice, '当前官职无权迁都')
  assert.equal(m.latest().noticeTone, 'warn', '成功后的权限拒绝不能沿用成功语气')
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 96, y: 97 })
})

test('迁都：改动任一坐标即取消确认，改回原值或旧按钮回调也不能直接提交', async () => {
  const m = await migrationHarness(), p = migrationScene(m.latest())
  const sent: number[][] = []
  p.scene.onMigrateCapital = async (x, y) => { sent.push([x, y]) }
  p.edit('MigrationXInput', '40'); p.edit('MigrationYInput', '41')
  await p.click()
  const oldButton = p.buttons.get('MigrateCapitalButton')!
  p.edit('MigrationXInput', '42'); p.edit('MigrationXInput', '40')
  oldButton.click()
  assert.deepEqual(sent, [], '旧的确认按钮闭包必须重读确认态')
  p.edit('MigrationYInput', '43')
  await p.click()
  assert.deepEqual(sent, [])
  await p.click()
  assert.deepEqual(sent, [[40, 43]])
})

test('迁都：小数等非整数零请求，负数与越界交给服务端，拒绝理由显示且坐标不预更新', async () => {
  const m = await migrationHarness(), p = migrationScene(m.latest())
  p.wire(m.h.root)
  m.h.targets.nation = view => { m.views.push(view); p.scene.attach(view) }
  p.edit('MigrationYInput', '41')
  for (const value of ['', '1.5', '1e2', '坐标', '9007199254740992']) {
    p.edit('MigrationXInput', value)
    assert.equal(p.buttons.get('MigrateCapitalButton')?.enabled, false, value)
    await p.click()
  }
  assert.equal(m.h.http.countOf('/nation/capital/migrate'), 0)
  for (const [x, y, reason] of [[-1, 41, '都城坐标超出世界范围'],
    [512, 41, '目标格已被占用'], [40, 41, '旧都城仍有驻军或进攻行军']] as const) {
    p.edit('MigrationXInput', String(x)); p.edit('MigrationYInput', String(y))
    m.h.http.bizFailNext = { code: 13001, msg: '不能迁都', detail: reason }
    await p.click(); await p.click()
    const request = m.h.http.calls.filter(call => call.path === '/nation/capital/migrate').at(-1)!
    assert.deepEqual([request.body.x, request.body.y], [x, y])
    assert.equal(m.latest().notice, reason)
    assert.equal(m.latest().noticeTone, 'warn')
    assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 17, y: 18 })
    assert.equal(p.buttons.get('MigrateCapitalButton')?.text, '迁都', '失败重试也须重新确认')
  }
})

test('迁都：请求在途的连点与重开不会重复发送；持久输入不重建且离开页签后隐藏', async () => {
  const m = await migrationHarness(), p = migrationScene(m.latest())
  p.wire(m.h.root)
  m.h.targets.nation = view => { m.views.push(view); p.scene.attach(view) }
  const input = p.scene.inputs.get('MigrationXInput')
  p.edit('MigrationXInput', '40'); p.edit('MigrationYInput', '41')
  assert.equal(p.scene.inputs.get('MigrationXInput'), input)
  await p.click()
  const release = m.h.http.hold('/nation/capital/migrate')
  const staleButton = p.buttons.get('MigrateCapitalButton')!
  const pending = p.click()
  staleButton.click()
  p.scene.beginSession(); p.scene.attach(m.latest())
  p.edit('MigrationXInput', '50'); p.edit('MigrationYInput', '51')
  staleButton.click()
  assert.equal(m.h.http.countOf('/nation/capital/migrate'), 1)
  assert.equal(p.buttons.get('MigrateCapitalButton')?.enabled, false)
  release(); await pending
  assert.equal(p.buttons.get('MigrateCapitalButton')?.text, '迁都')
  p.scene.attach({ ...m.latest(), tab: 'TREASURY' })
  assert.equal(input?.active, false)
  p.scene.attach(m.latest())
  assert.equal(input?.active, true)
  await p.click()
  p.scene.attach({ ...m.latest(), tab: 'TREASURY' }); p.scene.attach(m.latest())
  await p.click()
  assert.equal(m.h.http.countOf('/nation/capital/migrate'), 1, '切页返回也必须重新确认')
})

test('迁都：此前在途的国家读取和任命快照不能把成功后的坐标回滚', async () => {
  const m = await migrationHarness(), http = m.h.http
  const get = http.get.bind(http)
  let releaseRead!: () => void, readStarted!: () => void, held = false
  const readGate = new Promise<void>(resolve => { releaseRead = resolve })
  const started = new Promise<void>(resolve => { readStarted = resolve })
  http.get = async (url, headers) => {
    const response = await get(url, headers)
    if (new URL(url).pathname === '/nation' && !held) {
      held = true; readStarted(); await readGate
    }
    return response
  }
  const oldRead = m.h.root.openNation()
  await started
  await m.h.root.migrateNationCapital(40, 41)
  releaseRead(); await oldRead
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 96, y: 97 })
  const appointed = migrationNation()
  appointed.nation.level = 3
  http.overrides.set('/nation/appoint', appointed)
  const releaseAppoint = http.hold('/nation/appoint')
  const oldAppoint = m.h.root.appointNationOffice('M2', 'GENERAL')
  http.overrides.set('/nation/capital/migrate', { nationId: 'migration-nation',
    capitalX: 98, capitalY: 99, serverNow: SERVER_NOW + 2 })
  await m.h.root.migrateNationCapital(42, 43)
  const authoritative = http.overrides.get('/nation') as NationResp
  http.overrides.set('/nation', { ...authoritative, nation: { ...authoritative.nation, level: 3 } })
  releaseAppoint(); await oldAppoint
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 98, y: 99 })
  assert.equal(m.latest().summary.find(row => row.key === 'level')?.text, '国家等级：Lv3')
})

test('迁都：成功之后才到达的旧未入国错误不能清空当前国家', async () => {
  const m = await migrationHarness(), get = m.h.http.get.bind(m.h.http)
  let release!: () => void, held = false
  const gate = new Promise<void>(resolve => { release = resolve })
  m.h.http.get = async (url, headers) => {
    if (new URL(url).pathname !== '/nation' || held) return get(url, headers)
    held = true
    await gate
    return { status: 200, bodyText: JSON.stringify({ code: 13000, msg: '尚未入国',
      detail: null, data: null, serverNow: SERVER_NOW }) }
  }
  const stale = m.h.root.openNation()
  await m.h.root.migrateNationCapital(40, 41)
  release(); await stale
  assert.equal(m.latest().mode, 'MEMBER')
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 96, y: 97 })
  assert.equal(m.latest().notice, '迁都已完成，当前都城：96, 97')
})

test('迁都：不同国家的回执触发权威重读，不能把另一国坐标合并到当前国家', async () => {
  const m = await migrationHarness()
  m.h.http.overrides.set('/nation/capital/migrate', { nationId: 'another-nation',
    capitalX: 100, capitalY: 101, serverNow: SERVER_NOW + 1 })
  const reads = m.h.http.countOf('/nation')
  await m.h.root.migrateNationCapital(40, 41)
  assert.equal(m.h.http.countOf('/nation'), reads + 1)
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 17, y: 18 })
  const p = migrationScene(m.latest())
  let sent = 0
  p.scene.onMigrateCapital = async () => { sent += 1 }
  p.edit('MigrationXInput', '40'); p.edit('MigrationYInput', '41')
  await p.click()
  p.scene.attach({ ...m.latest(), capital: { nationId: 'another-nation', x: 100, y: 101 } })
  await p.click()
  assert.equal(sent, 0, '换国家后旧确认态作废')
  m.h.http.failPaths.add('/nation')
  await m.h.root.migrateNationCapital(42, 43)
  assert.equal(m.latest().noticeTone, 'warn')
  assert.match(m.latest().notice ?? '', /迁都已完成.*国家状态暂未刷新/)
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 17, y: 18 })
})

for (const detail of [null, 'requestId=req-3']) {
  test(`迁都恢复：回执丢失后同键1002先核实国家，详情${detail === null ? '关闭' : '开启'}都不显示内部键`, async () => {
    const m = await migrationHarness(), http = m.h.http, post = http.post.bind(http)
    let attempts = 0
    http.post = async (url, body, headers) => {
      if (new URL(url).pathname !== '/nation/capital/migrate') return post(url, body, headers)
      attempts += 1
      if (attempts > 1) http.bizFailNext = { code: 1002, msg: '请求重复提交', detail }
      const response = await post(url, body, headers)
      if (attempts === 1) throw new Error('connection closed after write')
      return response
    }
    const reads = http.countOf('/nation')
    await m.h.root.migrateNationCapital(40, 41)
    assert.equal(http.countOf('/nation'), reads + 1)
    const writes = http.calls.filter(call => call.path === '/nation/capital/migrate')
    assert.equal(writes.length, 2)
    assert.equal(new Set(writes.map(call => call.body.requestId)).size, 1)
    assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 96, y: 97 })
    assert.match(m.latest().notice ?? '', /迁都结果未确认.*已刷新国家状态/)
    assert.doesNotMatch(m.latest().notice ?? '', /requestId|req-\d|重复提交/)
    assert.equal(m.latest().noticeTone, 'warn')
  })
}

test('迁都恢复：持续传输失败只核实不再新键补写，不能把当前坐标当原操作成功', async () => {
  const m = await migrationHarness(), http = m.h.http, post = http.post.bind(http)
  http.post = async (url, body, headers) => {
    const response = await post(url, body, headers)
    if (new URL(url).pathname === '/nation/capital/migrate') throw new Error('response lost')
    return response
  }
  const reads = http.countOf('/nation')
  await m.h.root.migrateNationCapital(40, 41)
  assert.equal(http.countOf('/nation'), reads + 1)
  const writes = http.calls.filter(call => call.path === '/nation/capital/migrate')
  assert.equal(writes.length, 3)
  assert.equal(new Set(writes.map(call => call.body.requestId)).size, 1)
  assert.match(m.latest().notice ?? '', /迁都结果未确认.*已刷新国家状态/)
  assert.equal(m.latest().noticeTone, 'warn')
})

test('迁都恢复：核实通道也失败时保留未知提示和旧状态，不伪造完成', async () => {
  const m = await migrationHarness(), http = m.h.http
  http.bizFailNext = { code: 1002, msg: '请求重复提交', detail: 'requestId=req-3' }
  http.failPaths.add('/nation')
  const reads = http.countOf('/nation')
  await m.h.root.migrateNationCapital(40, 41)
  assert.equal(http.countOf('/nation'), reads + 1)
  assert.equal(http.countOf('/nation/capital/migrate'), 1)
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 17, y: 18 })
  assert.match(m.latest().notice ?? '', /迁都结果未确认.*无法核实/)
  assert.doesNotMatch(m.latest().notice ?? '', /已完成|requestId|req-\d/)
  assert.equal(m.latest().noticeTone, 'warn')
})

test('迁都恢复：明确业务拒绝不刷新、不额外补写且保留可读理由', async () => {
  const m = await migrationHarness(), http = m.h.http
  http.bizFailNext = { code: 13001, msg: '不能迁都', detail: '旧都城仍有驻军' }
  const reads = http.countOf('/nation')
  await m.h.root.migrateNationCapital(40, 41)
  assert.equal(http.countOf('/nation'), reads)
  assert.equal(http.countOf('/nation/capital/migrate'), 1)
  assert.equal(m.latest().notice, '旧都城仍有驻军')
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 17, y: 18 })
})

test('迁都恢复：较早发出但较晚读取到另一端新都城的响应必须重新核实，不能保留旧坐标', async () => {
  const m = await migrationHarness(), http = m.h.http, get = http.get.bind(http)
  let release!: () => void, started!: () => void, held = false
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  http.get = async (url, headers) => {
    if (new URL(url).pathname === '/nation' && !held) {
      held = true; started(); await gate
    }
    return get(url, headers)
  }
  const oldRead = m.h.root.openNation()
  await waiting
  await m.h.root.migrateNationCapital(40, 41)
  http.overrides.set('/nation', migrationNation('migration-nation', 100, 101, SERVER_NOW + 10))
  release(); await oldRead
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
  const stored: unknown = Reflect.get(m.h.root, 'nationResp')
  assert.deepEqual(stored, http.overrides.get('/nation'))
})

test('迁都恢复：旧坐标配更晚响应时间也不能冒充较新版本', async () => {
  const m = await migrationHarness(), http = m.h.http, get = http.get.bind(http)
  let release!: () => void, started!: () => void, held = false
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  http.get = async (url, headers) => {
    const response = await get(url, headers)
    if (new URL(url).pathname === '/nation' && !held) {
      held = true; started(); await gate
      return { status: 200, bodyText: JSON.stringify({ code: 0, msg: '成功',
        data: migrationNation('migration-nation', 17, 18, SERVER_NOW + 100), serverNow: SERVER_NOW + 100 }) }
    }
    return response
  }
  const oldRead = m.h.root.openNation()
  await waiting
  await m.h.root.migrateNationCapital(40, 41)
  release(); await oldRead
  const stored: unknown = Reflect.get(m.h.root, 'nationResp')
  assert.deepEqual(stored, http.overrides.get('/nation'), '必须采用重新读取的完整快照，不能混合时间与坐标')
})

test('迁都恢复：成功回执晚于另一端新都城读取到达时，不回滚坐标和时间', async () => {
  const m = await migrationHarness(), http = m.h.http, post = http.post.bind(http)
  let release!: () => void, started!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  http.post = async (url, body, headers) => {
    const response = await post(url, body, headers)
    if (new URL(url).pathname === '/nation/capital/migrate') { started(); await gate }
    return response
  }
  const migration = m.h.root.migrateNationCapital(40, 41)
  await waiting
  http.overrides.set('/nation', migrationNation('migration-nation', 100, 101, SERVER_NOW + 10))
  await m.h.root.openNation()
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
  release(); await migration
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
  const stored: unknown = Reflect.get(m.h.root, 'nationResp')
  assert.deepEqual(stored, http.overrides.get('/nation'))
  assert.match(m.latest().notice ?? '', /迁都已完成.*当前都城.*100, 101/)
})

for (const nextPlayer of ['P2', 'P1']) {
  test(`迁都隔离：丢回执退避期间同root登录${nextPlayer}，旧意图不重投或污染新会话`, async () => {
    let armed = false, held = false, release!: () => void, started!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const waiting = new Promise<void>(resolve => { started = resolve })
    const m = await migrationHarness({ delay: async () => {
      if (armed && !held) { held = true; started(); await gate }
    } })
    const http = m.h.http, post = http.post.bind(http)
    http.post = async (url, body, headers) => {
      const response = await post(url, body, headers)
      if (new URL(url).pathname === '/nation/capital/migrate') throw new Error('receipt lost')
      return response
    }
    armed = true
    const migration = m.h.root.migrateNationCapital(40, 41)
    await waiting
    http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
      playerId: nextPlayer, authToken: 'session-token-2' })
    await m.h.root.start('dev-capital-next-login', '新君')
    http.overrides.set('/nation', migrationNation('next-session-nation', 200, 201))
    await m.h.root.openNation()
    const current = migrationReadState(m.h.root), view = m.latest(), delivered = m.views.length
    const reads = http.countOf('/nation')
    release(); await migration
    const writes = http.calls.filter(call => call.path === '/nation/capital/migrate')
    assert.equal(writes.length, 1, '不得用新会话身份重投旧迁都，即使playerId相同')
    assert.equal(writes[0]?.headers.Authorization, 'Bearer session-token-1')
    assert.equal(http.countOf('/nation'), reads, '作废的迁都也不能替新会话发核实读')
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.deepEqual(m.latest(), view)
    assert.equal(m.views.length, delivered, '旧迁都收尾不能覆盖新会话提示')
  })
}

test('迁都隔离：旧国库100迟于新openNation900返回，权限和战争失败也不污染最新状态', async () => {
  const m = await migrationHarness(), http = m.h.http
  http.overrides.set('/nation/treasury', { balance: 100, logs: [], serverNow: SERVER_NOW })
  http.overrides.set('/social/permissions', { scope: 'NATION', role: 'KING',
    permissions: ['WITHDRAW_TREASURY'], serverNow: SERVER_NOW })
  const old = holdMigrationRead(http, '/nation/treasury')
  const stale = m.h.root.openNation()
  await old.waiting
  http.overrides.set('/nation/treasury', { balance: 900, logs: [], serverNow: SERVER_NOW + 1 })
  await m.h.root.openNation()
  assert.match(m.latest().treasury?.balanceText ?? '', /900/)
  const current = migrationReadState(m.h.root), errors = m.h.errors.length
  http.failPaths.add('/social/permissions'); http.failPaths.add('/nation/war')
  old.release(); await stale
  assert.deepEqual(migrationReadState(m.h.root), current, '旧子读不能写国库、权限、战争或提示')
  assert.equal(m.h.errors.length, errors, '过时读取不能say或rejectNeeds')
  await m.h.root.selectNationTab('CAPITAL')
  assert.match(m.latest().treasury?.balanceText ?? '', /900/, '下一次重画也必须仍是900')
})

for (const route of ['/social/permissions', '/nation/war', '/nation/war/cooldowns']) {
  test(`迁都隔离：旧${route}子读迟到不覆盖较新完整读取`, async () => {
    const m = await migrationHarness(), http = m.h.http
    if (route !== '/nation/war/cooldowns') http.failPaths.add(route)
    const old = holdMigrationRead(http, route), stale = m.h.root.openNation()
    await old.waiting
    http.failPaths.delete(route)
    http.overrides.set('/social/permissions', { scope: 'NATION', role: 'KING',
      permissions: ['WITHDRAW_TREASURY'], serverNow: SERVER_NOW })
    http.overrides.set('/nation/war', { ...(http.overrides.get('/nation/war') as WarStatusResp), myFatigue: 77 })
    http.overrides.set('/nation/war/cooldowns', { cooldowns: [{ targetNationId: 'next-target',
      targetNationName: '新目标国', remainingSec: 30 }], serverNow: SERVER_NOW + 1 })
    await m.h.root.openNation()
    const current = migrationReadState(m.h.root), errors = m.h.errors.length, delivered = m.views.length
    old.release(); await stale
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.equal(m.h.errors.length, errors)
    assert.equal(m.views.length, delivered)
  })
}

for (const exit of ['disband', 'leave'] as const) {
  test(`迁都隔离：核实GET旧快照暂停期间${exit}成功，释放后仍NONE并保留退出提示`, { timeout: 5000 }, async () => {
    const m = await migrationHarness(), http = m.h.http
    const old = holdMigrationRead(http, '/nation')
    const migration = m.h.root.migrateNationCapital(40, 41)
    await old.waiting
    http.overrides.set('/nation/disband', { nationId: 'migration-nation', nationName: '迁都测试国',
      memberAllianceCount: 1, treasuryWrittenOff: 1000, serverNow: SERVER_NOW })
    http.overrides.set('/nation/leave', { nationId: 'migration-nation', nationName: '迁都测试国',
      cooldownUntil: SERVER_NOW + 3600_000, serverNow: SERVER_NOW })
    await (exit === 'disband' ? m.h.root.disbandNation() : m.h.root.leaveNation())
    assert.equal(m.latest().mode, 'NONE')
    const current = migrationReadState(m.h.root), view = m.latest(), errors = m.h.errors.length
    for (const route of ['/nation/treasury', '/social/permissions', '/nation/war', '/nation/war/cooldowns']) {
      http.failPaths.add(route)
    }
    const reads = http.countOf('/nation')
    old.release(); await migration
    assert.equal(m.latest().mode, 'NONE', '过时核实不得复活已离开或解散的国家')
    assert.deepEqual(m.latest(), view, '迁都收尾不能替换退出或解散提示')
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.equal(m.h.errors.length, errors)
    assert.equal(http.countOf('/nation'), reads, '生命周期作废不能递归重读或自等待')
  })
}

for (const action of ['found', 'join', 'appoint'] as const) {
  test(`迁都隔离：同capitalRevision的旧${action}快照晚于新openNation，不回滚坐标`, async () => {
    const m = await migrationHarness(), http = m.h.http
    const route = `/nation/${action}`, snapshot = migrationNation('migration-nation', 96, 97)
    http.overrides.set(route, snapshot)
    const release = http.hold(route)
    const stale = action === 'found' ? m.h.root.foundNation('迁都测试国', 96, 97)
      : action === 'join' ? m.h.root.joinNation('migration-nation')
        : m.h.root.appointNationOffice('M2', 'GENERAL')
    const fresh = migrationNation('migration-nation', 100, 101)
    fresh.nation.level = 4
    http.overrides.set('/nation', fresh)
    await m.h.root.openNation()
    assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
    release(); await stale
    assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
    assert.deepEqual(Reflect.get(m.h.root, 'nationResp'), fresh, '不以serverNow判断快照版本')
    assert.equal(http.countOf(route), 1)
  })

  test(`迁都隔离：旧${action}成功回执晚于解散，不恢复国家或覆盖解散提示`, async () => {
    const m = await migrationHarness(), http = m.h.http, route = `/nation/${action}`
    http.overrides.set(route, migrationNation())
    const release = http.hold(route)
    const stale = action === 'found' ? m.h.root.foundNation('迁都测试国', 96, 97)
      : action === 'join' ? m.h.root.joinNation('migration-nation')
        : m.h.root.appointNationOffice('M2', 'GENERAL')
    http.overrides.set('/nation/disband', { nationId: 'migration-nation', nationName: '迁都测试国',
      memberAllianceCount: 1, treasuryWrittenOff: 1000, serverNow: SERVER_NOW })
    await m.h.root.disbandNation()
    const current = migrationReadState(m.h.root), view = m.latest(), errors = m.h.errors.length
    http.failPaths.add('/nation/treasury')
    release(); await stale
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.deepEqual(m.latest(), view)
    assert.equal(m.h.errors.length, errors)
  })
}

for (const nextPlayer of ['P1', 'P2']) {
  test(`迁都隔离：旧国家GET不能跨越start登录${nextPlayer}边界`, async () => {
    const m = await migrationHarness(), http = m.h.http
    const old = holdMigrationRead(http, '/nation'), stale = m.h.root.openNation()
    await old.waiting
    http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
      playerId: nextPlayer, authToken: 'session-token-2' })
    await m.h.root.start('dev-capital-new-session', '新君')
    http.overrides.set('/nation', migrationNation('new-session-nation', 200, 201))
    await m.h.root.openNation()
    const current = migrationReadState(m.h.root), delivered = m.views.length
    old.release()
    assert.equal(await stale, false, '生命周期已作废的读取不能冒充新会话读取成功')
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.equal(m.views.length, delivered)
  })
}

test('迁都隔离：旧未入国候选榜迟到不能修改新国家的候选或权限', async () => {
  const m = await migrationHarness(), http = m.h.http
  http.bizFailNext = { code: 13000, msg: '尚未入国', detail: null }
  http.overrides.set('/rank/list', { entries: [{ id: 'old-candidate', name: '旧候选国' }],
    page: 1, pageSize: 20, total: 1, hasMore: false, serverNow: SERVER_NOW })
  const old = holdMigrationRead(http, '/rank/list'), stale = m.h.root.openNation()
  await old.waiting
  await m.h.root.openNation()
  const current = migrationReadState(m.h.root), errors = m.h.errors.length
  old.release(); await stale
  assert.deepEqual(migrationReadState(m.h.root), current)
  assert.equal(m.h.errors.length, errors)
})

for (const action of ['found', 'join'] as const) {
  test(`迁都收尾：${action}后的国库子读晚于新openNation，不能写旧余额或成功提示`, async () => {
    const m = await migrationHarness(), http = m.h.http
    http.overrides.set(`/nation/${action}`, migrationNation())
    http.overrides.set('/nation/treasury', { balance: 100, logs: [], serverNow: SERVER_NOW })
    const old = holdMigrationRead(http, '/nation/treasury')
    const stale = action === 'found' ? m.h.root.foundNation('迁都测试国', 17, 18)
      : m.h.root.joinNation('migration-nation')
    await old.waiting
    http.overrides.set('/nation', migrationNation('migration-nation', 100, 101))
    http.overrides.set('/nation/treasury', { balance: 900, logs: [], serverNow: SERVER_NOW })
    await m.h.root.openNation()
    const current = migrationReadState(m.h.root), delivered = m.views.length, errors = m.h.errors.length
    old.release(); await stale
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.equal(m.views.length, delivered, '旧写操作刷新后的提示同样必须检查读取代次')
    assert.equal(m.h.errors.length, errors)
    assert.match(m.latest().treasury?.balanceText ?? '', /900/)
    assert.equal(m.latest().notice, null)
  })
}

for (const action of ['found', 'join', 'appoint'] as const) {
  test(`迁都收尾：旧${action}的权威重读在解散后才返回，不追加成功提示或请求`, { timeout: 5000 }, async () => {
    const m = await migrationHarness(), http = m.h.http, route = `/nation/${action}`
    http.overrides.set(route, migrationNation())
    const release = http.hold(route)
    const stale = action === 'found' ? m.h.root.foundNation('迁都测试国', 17, 18)
      : action === 'join' ? m.h.root.joinNation('migration-nation')
        : m.h.root.appointNationOffice('M2', 'GENERAL')
    await m.h.root.openNation()
    const old = holdMigrationRead(http, '/nation')
    release(); await old.waiting
    http.overrides.set('/nation/disband', { nationId: 'migration-nation', nationName: '迁都测试国',
      memberAllianceCount: 1, treasuryWrittenOff: 1000, serverNow: SERVER_NOW })
    await m.h.root.disbandNation()
    const current = migrationReadState(m.h.root), delivered = m.views.length, errors = m.h.errors.length
    const reads = http.calls.filter(call => call.method === 'GET').length
    old.release(); await stale
    assert.deepEqual(migrationReadState(m.h.root), current)
    assert.equal(m.views.length, delivered)
    assert.equal(m.h.errors.length, errors)
    assert.equal(http.calls.filter(call => call.method === 'GET').length, reads)
    assert.equal(m.latest().mode, 'NONE')
    assert.match(m.latest().notice ?? '', /已解散/)
  })
}

test('迁都收尾：核实读被新openNation替代后，旧迁都不能覆盖新的无提示状态', async () => {
  const m = await migrationHarness(), http = m.h.http
  const old = holdMigrationRead(http, '/nation')
  const stale = m.h.root.migrateNationCapital(40, 41)
  await old.waiting
  http.overrides.set('/nation', migrationNation('migration-nation', 100, 101))
  await m.h.root.openNation()
  const current = migrationReadState(m.h.root), delivered = m.views.length, errors = m.h.errors.length
  old.release(); await stale
  assert.deepEqual(migrationReadState(m.h.root), current)
  assert.equal(m.views.length, delivered)
  assert.equal(m.h.errors.length, errors)
  assert.equal(m.latest().notice, null)
  assert.deepEqual(m.latest().capital, { nationId: 'migration-nation', x: 100, y: 101 })
})

test('地图采集：可见资源只编成，取消零发送，确认和再次出征保留GATHER', async () => {
  const h = harness()
  await h.root.start('dev-gather', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'resource-internal-17', type: 'RESOURCE', x: 17, y: 16, level: null,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: 'STONE', load: null, displayName: null, terrainName: null,
    }] }] })
  const begin = () => h.root.beginResourceMarchCompose('RESOURCE:resource-internal-17')
  try {
    begin()
    assert.equal(h.lastCompose?.targetName, '石料')
    assert.equal(h.lastCompose?.targetKind, 'RESOURCE')
    assert.equal(h.lastCompose?.compose.hasTroops, false)
    assert.equal(h.lastCompose?.submitLabel, '采集')
    await h.root.toggleComposeRally()
    h.root.toggleComposeScout()
    assert.equal(h.lastCompose?.mode, 'MARCH', '采集不能转成玩家城侦察或集结')
    h.root.cancelMarchCompose()
    assert.equal(h.http.countOf('/world/march'), 0)
    begin()
    h.root.pickMarchUnit('unit_infantry_t1', 100)
    await h.root.confirmMarch()
    const first = h.http.calls.filter(c => c.path === '/world/march')
    assert.equal(first.length, 1)
    assert.deepEqual([first[0]?.body.toX, first[0]?.body.toY, first[0]?.body.action], [17, 16, 'GATHER'])
    assert.deepEqual(first[0]?.body.units, [{ unitId: 'unit_infantry_t1', count: 100 }])
    assert.equal(h.events.filter(e => e.name === 'march_send').length, 1)
    await h.root.repeatLastMarch()
    assert.equal(h.http.countOf('/world/march'), 1, '打开采集重复确认不派兵')
    await repeatDraftControls(h.root).confirmRepeatMarch()
    const sent = h.http.calls.filter(c => c.path === '/world/march')
    assert.equal(sent.length, 2)
    assert.equal(sent[1]?.body.action, 'GATHER')
    assert.equal(h.http.countOf('/world/searchTargets'), 0)
  } finally { resetWorld() }
})

test('地图采集：迷雾、错误类型和消失资源不能打开编成或发送', async () => {
  const h = harness()
  await h.root.start('dev-gather-hidden', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['1:0'], fogChunks: ['0:0'],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'hidden-resource', type: 'RESOURCE', x: 17, y: 16, level: null,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: 'STONE', load: null, displayName: null, terrainName: null,
    }] }, { key: '1:0', version: 1, truncated: false, entities: [{
      id: 'monster', type: 'MONSTER', x: 33, y: 16, level: 1,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }] })
  try {
    for (const key of ['RESOURCE:hidden-resource', 'MONSTER:monster', 'RESOURCE:gone']) {
      h.root.beginResourceMarchCompose(key)
      assert.ok(!h.lastCompose?.targetId)
    }
    assert.equal(h.http.countOf('/world/march'), 0)
  } finally { resetWorld() }
})

test('地图采集：缺少资源名时给安全回退，不把内部资源id印给玩家', async () => {
  const h = harness()
  await h.root.start('dev-gather-name', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'resource-internal-no-name', type: 'RESOURCE', x: 17, y: 16, level: null,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }] })
  try {
    h.root.beginResourceMarchCompose('RESOURCE:resource-internal-no-name')
    assert.equal(h.lastCompose?.targetName, '资源点')
    assert.equal(h.http.countOf('/world/march'), 0)
  } finally { resetWorld() }
})

test('原生首战：选中可见野怪只编成，取消不出征，确认才发送实际坐标和所选兵力', async () => {
  const h = harness()
  await h.root.start('dev-pve', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'monster-internal-17', type: 'MONSTER', x: 17, y: 16, level: 1,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }] })
  const root = h.root
  root.beginMonsterMarchCompose('MONSTER:monster-internal-17')
  assert.equal(h.lastCompose?.targetName, '野怪 1级')
  assert.equal(h.lastCompose?.targetKind, 'MONSTER')
  assert.equal(h.lastCompose?.compose.hasTroops, false, '不自动选择全军')
  assert.equal(h.http.countOf('/world/march'), 0)
  await h.root.toggleComposeRally()
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.mode, 'MARCH', '野怪入口不得套用玩家城侦察或集结参数')
  h.root.cancelMarchCompose()
  assert.equal(h.http.countOf('/world/march'), 0)
  assert.equal(h.events.filter(e => e.name === 'march_send').length, 0, '取消不能伪造出征埋点')
  root.beginMonsterMarchCompose('MONSTER:monster-internal-17')
  h.root.pickMarchUnit('unit_infantry_t1', 100)
  await h.root.confirmMarch()
  const sent = h.http.calls.filter(c => c.path === '/world/march')
  assert.equal(sent.length, 1)
  assert.equal(h.events.filter(e => e.name === 'march_send').length, 1, '确认恰好记录一次真实出征意图')
  assert.deepEqual(sent[0]?.body.units, [{ unitId: 'unit_infantry_t1', count: 100 }])
  assert.deepEqual([sent[0]?.body.toX, sent[0]?.body.toY, sent[0]?.body.action], [17, 16, 'ATTACK'])
  assert.equal(h.http.countOf('/world/searchTargets'), 0, '野怪不走玩家搜索池')
  resetWorld()
})

test('原生首战：迷雾、玩家城或已消失的选中目标均不能变成野怪编成', async () => {
  const h = harness()
  await h.root.start('dev-pve-missing', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['1:0'], fogChunks: ['0:0'],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'hidden', type: 'MONSTER', x: 17, y: 16, level: 1,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }, { key: '1:0', version: 1, truncated: false, entities: [{
      id: 'P9', type: 'CITY', x: 33, y: 16, level: 1,
      ownerName: '邻居', allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }] })
  const root = h.root
  for (const key of ['MONSTER:hidden', 'CITY:P9', 'MONSTER:gone']) {
    root.beginMonsterMarchCompose(key)
    assert.ok(!h.lastCompose?.targetId)
  }
  assert.equal(h.http.countOf('/world/march'), 0)
  resetWorld()
})

/** 出征编成那三条用例的军队：两个兵种，其中一个未解锁（顺带钉住编排层也不放它出去）。 */
const ARMY_FOR_MARCH = {
  units: [
    { unitId: 'unit_infantry_t1', name: '重步', type: 'INFANTRY', tier: 1, count: 500, wounded: 0,
      training: 0, finishAt: null, remainingSeconds: null, unlocked: true, unlockHint: null,
      trainTimeSec: 10 },
    { unitId: 'unit_cavalry_t3', name: '铁骑', type: 'CAVALRY', tier: 3, count: 80, wounded: 0,
      training: 0, finishAt: null, remainingSeconds: null, unlocked: false,
      unlockHint: '需要马厩 10 级，当前 6 级', trainTimeSec: 30 },
  ],
  troopCap: 1000, troopsInUse: 0, trainingInUse: 0, queueSlots: 0, queueSlotsMax: 2,
  hospital: { capacity: 0, used: 0, treating: false, treatFinishAt: null, treatRemainingSeconds: 0,
    treatSecondsPerWounded: 0, treatCostRatio: 0 },
  autoTrain: { enabled: false, unitId: 'none', batchCount: 1, batchBudget: 0, targetCount: 0,
    stopReason: null },
  serverNow: SERVER_NOW,
}

function returnedInfantry(count: number) {
  return { ...ARMY_FOR_MARCH, units: ARMY_FOR_MARCH.units.map(unit =>
    unit.unitId === 'unit_infantry_t1' ? { ...unit, count } : unit) }
}

function visibleReturnMonster() {
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'monster-return-test', type: 'MONSTER', x: 17, y: 16, level: 5,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: null, load: null, displayName: null, terrainName: null,
    }] }] })
}

test('回城后重进地图刷新真实兵力：197变193，编成不会继续展示或选择旧上限', async () => {
  const h = harness()
  await h.root.start('dev-return', '君')
  h.http.overrides.set('/army/list', returnedInfantry(197))
  await h.root.refresh('army')
  h.http.overrides.set('/army/list', returnedInfantry(193))
  const reads = h.http.countOf('/army/list')
  await h.root.refresh('world')
  visibleReturnMonster()
  const callsBeforeCompose = h.http.calls.length
  h.root.beginMonsterMarchCompose('MONSTER:monster-return-test')
  assert.equal(h.lastCompose?.compose.options.find(row => row.unitId === 'unit_infantry_t1')?.available, 193)
  h.root.pickMarchUnit('unit_infantry_t1', 197)
  assert.equal(h.lastCompose?.compose.options.find(row => row.unitId === 'unit_infantry_t1')?.selected, 193)
  assert.equal(h.http.countOf('/army/list'), reads + 1, '地图入口读取一次兵力，而不是复用战损前的快照')
  assert.equal(h.http.calls.length, callsBeforeCompose, '编成和选择仍不发请求，确认之前不出征')
})

test('重进地图兵力读取失败时不沿用战损前快照打开编成', async () => {
  const h = harness()
  await h.root.start('dev-return-fail', '君')
  h.http.overrides.set('/army/list', returnedInfantry(197))
  await h.root.refresh('army')
  h.http.failPaths.add('/army/list')
  await h.root.refresh('world')
  visibleReturnMonster()
  h.root.beginMonsterMarchCompose('MONSTER:monster-return-test')
  assert.equal(h.lastCompose?.targetName ?? null, null, '没取得最新兵力不能把旧197当成可用兵力')
  assert.equal(h.http.countOf('/world/march'), 0)
})

test('首屏不重复读取军队；显式同时刷新军队与地图也只读取一次', async () => {
  const h = harness()
  await h.root.start('dev-return-reads', '君')
  assert.equal(h.http.countOf('/army/list'), 1)
  const reads = h.http.countOf('/army/list')
  await h.root.refresh('army', 'world')
  assert.equal(h.http.countOf('/army/list'), reads + 1)
})

/** 每个端点的响应。只给「代码真的会读到的字段」，其余留空对象。 */
const ROUTES: Record<string, unknown> = {
  // 资源中文名随 /player/init 下发（服务端读 resource 表递过来）——
  // 客户端没有配置表加载器 ⇒ 拿不到表，这里也不该有一份副本。
  '/player/init': {
    resourceNames: [
      { type: 'WOOD', name: '木材' }, { type: 'STONE', name: '石料' },
      { type: 'IRON', name: '铁矿' }, { type: 'GRAIN', name: '粮草' },
      { type: 'GOLD', name: '金币' }, { type: 'STAMINA', name: '体力' },
    ],
    // 「自动续训默认批数」由服务端下发（#2263）：客户端没有配置表加载器 ⇒ 拿不到表。
    autoTrainDefaultBatches: 3,
    playerId: 'P1', profile: { nickName: '君' }, cityLevel: 1, resources: {},
    power: { displayPower: 10, matchPower: 10, peakPower: 10 }, protectUntil: null,
    // 默认给一份"没有上一次"的边界（= 新号）：绝大多数用例不该被一屏汇总干扰，
    // 要弹的用例自己用 overrides 覆盖成过门槛的边界
    offlineReport: { previousLoginAt: null, minIdleMinutes: 10, minItems: 1 },
    // 微信登录后服务端签发的会话票据；之后每条请求以 `Authorization: Bearer <票据>` 带上
    authToken: 'session-token-1', serverNow: SERVER_NOW, isNewPlayer: true,
  },
  '/time/sync': { sync: { offset: 0, syncAt: SERVER_NOW } },
  // 默认不弹：绝大多数用例不该被一个弹窗干扰；要弹的用例自己用 overrides 覆盖
  '/gift/popup': {
    popup: false, giftId: null, productId: null, offerExpireAt: null,
    cooldownSec: 0, serverNow: SERVER_NOW,
  },
  '/city/list': {
    buildings: [], buildOptions: [],
    queues: { used: 0, available: 2, max: 3 }, resources: {}, serverNow: SERVER_NOW,
  },
  '/army/list': {
    units: [], troopCap: 0, troopsInUse: 0, trainingInUse: 0,
    queueSlots: 0, queueSlotsMax: 0, hospital: {},
    autoTrain: { enabled: false, unitId: 'none', batchCount: 1, batchBudget: 0, targetCount: 0,
      stopReason: null },
    serverNow: SERVER_NOW,
  },
  '/hero/list': { heroes: [], lineups: [] },
  '/hero/starUp': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/equip': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/levelUp': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/awaken': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/skillUp': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/compose': { hero: {}, consumed: [], serverNow: SERVER_NOW },
  '/hero/lineup': { lineups: [], troopCap: 360, serverNow: SERVER_NOW },
  '/bag/list': { items: [] },
  '/resource/detail': { entries: [], serverNow: SERVER_NOW },
  '/stage/list': { stages: [{ stageId: 's1', unitRestriction: 'NONE', unlocked: true }], stamina: 0,
    serverNow: SERVER_NOW },
  // 体力那一屏（B26 S22）。默认"恢复中、买得动"：满与买满是另外三条用例专门演的
  '/stamina': {
    current: 84, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 192_000,
    boughtToday: 2, buyCostGold: 20, serverNow: SERVER_NOW,
  },
  '/stamina/buy': {
    stamina: {
      current: 104, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 192_000,
      boughtToday: 3, buyCostGold: 40, serverNow: SERVER_NOW,
    },
    granted: 20, costGold: 20, boughtToday: 3,
  },
  // 可申请联盟（B26 S6）。默认给"一个都没有"：这条读口在真服务端永远存在，
  // 桩里缺它会让所有"未入盟"的用例都多走一次失败上报（实测踩过：那正是 fixture 没镜像真实接线）
  '/alliance/list': { alliances: [], total: 0, limit: 20, serverNow: 1_788_000_000_000 },
  // 可加入小队（B26 S7）：默认桩里必须有这一条，否则所有 squad=null 的用例都会为它发一次
  // 注定失败的读请求并重试 —— 实测过一次，重试把「每个 scope 只拉一次」那条断言打成了假红
  '/squad/list': { squads: [], total: 0, limit: 20, serverNow: 1_788_000_000_000 },
  // 入盟申请（B26 S8）：同上，缺这一条会让重试计数虚高
  '/alliance/applications': { applicants: [], total: 0, limit: 50, serverNow: 1_788_000_000_000 },
  '/social/summary': {
    squad: null,
    // 默认按「已在盟」给：摘要里的 alliance 是否为 null，是客户端决定「要不要拉成员」的
    // 唯一依据（未入盟时那一问必然回 10010）。留成 null 会让 diff 通道那几条用例
    // 悄悄走到"根本没发请求"的分支，而请求断言照旧通过。
    alliance: { id: 'A1', name: '铁盟', tag: '铁', memberCount: 2 },
    nationId: null, pendingInvites: 0, pendingHelps: 0,
    helpRemainingToday: 0, events: [], serverNow: SERVER_NOW,
  },
  '/social/reddot': {
    nodes: [
      { key: 'social', lit: true, children: [
        { key: 'social/help', lit: true, children: [] },
        { key: 'social/invite', lit: false, children: [] },
        { key: 'social/events', lit: false, children: [] },
      ] },
      { key: 'city', lit: false, children: [
        { key: 'city/building', lit: false, children: [] },
      ] },
    ],
    leafCount: 4, serverNow: SERVER_NOW,
  },
  '/rank/list': {
    type: 'POWER',
    entries: [
      { rank: 1, id: 'P9', name: '老王', value: 12345, tag: null },
      { rank: 2, id: 'P1', name: '君', value: 900, tag: null },
    ],
    myRank: 2, myValue: 900, page: 1, pageSize: 20, hasMore: false,
  },
  '/season/status': {
    // 阶段名由服务端下发（season 表的 name 列）—— 客户端没有配置表加载器 ⇒ 拿不到表。
    seasonId: 'season_01', phase: 'EXPAND', phaseName: '立盟期',
    seasonStartAt: SERVER_NOW - 12 * 86_400_000,
    dayIndex: 11, totalDays: 45, phaseEndAt: SERVER_NOW + 5 * 86_400_000,
    allowsPvp: true, allowsCapitalWar: false, readOnly: false,
    glory: { gloryLevel: 3, highestTier: 'GOLD', badges: ['season_01'] },
    myRank: 12, serverNow: SERVER_NOW,
  },
  '/player/power': {
    power: { displayPower: 10, matchPower: 10, peakPower: 10 }, serverNow: SERVER_NOW, lines: [],
  },
  '/tech/list': {
    techs: [
      {
        techId: 'tech_agri_wood', name: '屯田令', school: 'AGRICULTURE', effectAttr: 'WOOD_OUTPUT',
        effectValuePerLevelFixed: 400, level: 3, maxLevel: 30, requireAcademyLevel: 2,
        nextTimeSec: 5, nextCost: [{ type: 'WOOD', amount: 600 }],
        researching: false, canResearch: true, blockedReason: 'NONE',
      },
      {
        techId: 'tech_mil_attack', name: '锻兵令', school: 'MILITARY', effectAttr: 'UNIT_ATTACK',
        effectValuePerLevelFixed: 300, level: 0, maxLevel: 30, requireAcademyLevel: 6,
        nextTimeSec: 12, nextCost: [{ type: 'IRON', amount: 900 }],
        researching: false, canResearch: false, blockedReason: 'ACADEMY_LOW',
      },
    ],
    queue: { techId: null, finishAt: null, startedAt: 0, totalSeconds: 0, remainingSeconds: 0 },
    academyLevel: 2,
    serverNow: SERVER_NOW,
  },
  '/tech/research': {
    techId: 'tech_agri_wood', level: 4, finishAt: SERVER_NOW + 300_000,
    cost: [{ type: 'WOOD', amount: 600 }], timeSec: 300,
  },
  '/tech/cancel': {
    techId: 'tech_agri_wood', refund: [{ type: 'WOOD', amount: 360 }],
  },
  '/tech/speedUp': {
    techId: 'tech_agri_wood', reducedSeconds: 3600, remainingSeconds: 0, finished: true,
  },
  '/equip/instances': {
    instances: [
      {
        uid: 'eq-1', equipId: 'equip_sword_01', name: '铁脊剑', slot: 'WEAPON', rarity: 'R',
        forgeLevel: 2, forgeMax: 20, mightFixed: 120_000, commandFixed: 0, wisdomFixed: 0,
        nextCostIron: 480, canForge: true, blockReason: 'NONE', wornByHeroId: null,
      },
      {
        uid: 'eq-2', equipId: 'equip_armor_01', name: '锁子甲', slot: 'ARMOR', rarity: 'SR',
        forgeLevel: 20, forgeMax: 20, mightFixed: 0, commandFixed: 90_000, wisdomFixed: 0,
        nextCostIron: 0, canForge: false, blockReason: 'MAX_LEVEL', wornByHeroId: 'hero_guanyu',
      },
    ],
    serverNow: SERVER_NOW,
  },
  '/world/marches': {
    marches: [], home: { x: 48, y: 48 }, maxConcurrent: 3,
    worldSize: 512, chunkSize: 32, maxChunks: 9,
    peaceUntil: null, nextExileAt: null, serverNow: SERVER_NOW,
  },
  '/world/exile': {
    coord: { x: 300, y: 220 }, peaceUntil: SERVER_NOW + 3_600_000,
    nextExileAt: SERVER_NOW + 7_200_000, seed: 7, serverNow: SERVER_NOW,
  },
  '/city/upgrade': { accepted: true, serverNow: SERVER_NOW },
  '/city/speedUp': { remainingSeconds: 0, serverNow: SERVER_NOW },
  '/city/collect': { collected: [], output: [], serverNow: SERVER_NOW },
  '/city/cancel': { buildingId: 'b1', refund: [{ type: 'WOOD', amount: 300 }] },
  '/army/train': { started: 1, serverNow: SERVER_NOW },
  // 开关自动续训（B25-S2d）：回一份「开着、还剩 2 批」的策略，够编排用例读回执
  '/army/autoTrain': {
    autoTrain: { enabled: true, unitId: 'unit_infantry_t1', batchCount: 50, batchBudget: 2,
      targetCount: 0, stopReason: null },
    serverNow: SERVER_NOW,
  },
  '/army/treat': { treated: {}, serverNow: SERVER_NOW },
  // 商店（B24 S-b）：金币页一行可兑换、一行被等级锁；赛季币页用另一份响应覆盖
  '/shop/list': {
    currency: 'GOLD', open: true, notice: null, balance: 1200, serverNow: SERVER_NOW,
    rows: [
      { rowId: 'shop_speedup_build_1h', itemId: 'item_speedup_build_1h', name: '建造加速 1 小时',
        currency: 'GOLD', price: 300, refreshType: 'DAILY', limitCount: 2, used: 1,
        remaining: 1, requireMainLevel: 0, purchasable: true, lockReason: null },
      { rowId: 'shop_res_wood_10k', itemId: 'item_res_wood_10k', name: '木材包',
        currency: 'GOLD', price: 500, refreshType: 'NONE', limitCount: 20, used: 0,
        remaining: 20, requireMainLevel: 5, purchasable: false, lockReason: '主城 5 级解锁' },
    ],
  },
  '/shop/buy': { rowId: 'shop_speedup_build_1h', itemId: 'item_speedup_build_1h', count: 1,
    currency: 'GOLD', spent: 300, balance: 900, used: 2, remaining: 0, serverNow: SERVER_NOW },
  '/item/use': { used: 1, remaining: 0, effects: [], serverNow: SERVER_NOW },
  '/item/openBatch': {
    consumed: 5, results: [{ type: 'RESOURCE', id: 'WOOD', count: 500, name: '木材' }],
    overflow: [], mailId: null, seed: 7, serverNow: SERVER_NOW,
  },
  '/stage/sweep': {
    results: Array.from({ length: 3 }, (_, index) => ({
      reportId: 'sweep-' + index, rewards: [],
      stars: { cleared: false, noLoss: false, withinRounds: false, total: 0 },
    })),
    totalRewards: [], staminaCost: 6, staminaCharged: 6,
    executed: 3, stopReason: 'NO_ELIGIBLE_TROOPS',
    progress: { stageId: 's1', stars: 3, cleared: true, noLoss: true, withinRounds: true,
      bestRounds: 2, clearedAt: 1, sweepCount: 3 },
    serverNow: SERVER_NOW,
  },
  '/stage/challenge': {
    reportId: 'r1', stars: { cleared: true, noLoss: true, withinRounds: true, total: 3 },
    starsEarned: 3, newBest: true, rewards: [], losses: [], staminaCost: 6,
    staminaCharged: 6, progress: { stageId: 's1', stars: 3, cleared: true, noLoss: true, withinRounds: true,
      bestRounds: 2, clearedAt: 1, sweepCount: 0 },
    serverNow: SERVER_NOW,
  },
  '/social/help': { helped: 1, skipped: 0, helpRemainingToday: 5, pendingHelps: 0, speedupGranted: 0, serverNow: SERVER_NOW },
  '/social/helpAll': { helped: 2, skipped: 0, helpRemainingToday: 4, pendingHelps: 0, speedupGranted: 0, serverNow: SERVER_NOW },
  '/social/ackEvents': { squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0, helpRemainingToday: 0, events: [], serverNow: SERVER_NOW },
  '/squad/kick': { squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0, helpRemainingToday: 0, events: [], serverNow: SERVER_NOW },
  '/alliance/kick': { squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0, helpRemainingToday: 0, events: [], serverNow: SERVER_NOW },
  '/alliance/donate': { tier: 1, donated: {}, contribution: 0, fund: 0, serverNow: SERVER_NOW },
  '/world/searchTargets': { targets: [], selfMatchPower: 10, lowerBound: 5, upperBound: 20,
    radiusMin: 1, radiusDefault: 48, radiusMax: 128, serverNow: SERVER_NOW },
  '/world/march': {
    march: { marchId: 'm-1', from: { x: 48, y: 48 }, to: { x: 60, y: 60 }, status: 'MARCHING',
      targetType: 'CITY', targetId: 'P9', rallyId: null, action: 'ATTACK', startAt: SERVER_NOW,
      arriveAt: SERVER_NOW + 60000, returnStartAt: null, returnArriveAt: null, units: [], heroes: [],
      load: 0, loadCap: 0, teamSpeed: 0, position: { x: 48, y: 48 }, progressFixed: 0,
      gatherFinishAt: null, serverNow: SERVER_NOW },
    distance: 24, durationSec: 60, serverNow: SERVER_NOW,
  },
  '/rally/list': { rallies: [{
    rallyId: 'r-1', scope: 'SQUAD', groupId: 'sq-1', initiatorId: 'P-leader',
    targetCoord: { x: 60, y: 60 }, targetType: 'MONSTER', maxMembers: 10,
    joinedCount: 1, totalTroops: 0, prepareUntil: SERVER_NOW + 120000,
    departAt: SERVER_NOW + 120000, status: 'PREPARING', members: ['P-leader'],
    heroSlots: [], serverNow: SERVER_NOW,
  }], serverNow: SERVER_NOW },
  '/rally/policy': rallyPolicyBody(),
  '/world/reports': { reports: [], serverNow: SERVER_NOW },
  '/rally/join': { rally: {
    rallyId: 'r-1', scope: 'SQUAD', groupId: 'sq-1', initiatorId: 'P-leader',
    targetCoord: { x: 60, y: 60 }, targetType: 'MONSTER', maxMembers: 10,
    joinedCount: 2, totalTroops: 30, prepareUntil: SERVER_NOW + 120000,
    departAt: SERVER_NOW + 120000, status: 'PREPARING', members: ['P-leader', 'me'],
    heroSlots: [], serverNow: SERVER_NOW,
  }, serverNow: SERVER_NOW },
  '/rally/quit': { rally: {
    rallyId: 'r-1', scope: 'SQUAD', groupId: 'sq-1', initiatorId: 'P-leader',
    targetCoord: { x: 60, y: 60 }, targetType: 'MONSTER', maxMembers: 10,
    joinedCount: 1, totalTroops: 0, prepareUntil: SERVER_NOW + 120000,
    departAt: SERVER_NOW + 120000, status: 'PREPARING', members: ['P-leader'],
    heroSlots: [], serverNow: SERVER_NOW,
  }, serverNow: SERVER_NOW },
  '/rally/cancel': { rally: {
    rallyId: 'r-1', scope: 'SQUAD', groupId: 'sq-1', initiatorId: 'me',
    targetCoord: { x: 60, y: 60 }, targetType: 'MONSTER', maxMembers: 10,
    joinedCount: 0, totalTroops: 0, prepareUntil: SERVER_NOW + 120000,
    departAt: SERVER_NOW + 120000, status: 'CANCELLED', members: [],
    heroSlots: [], serverNow: SERVER_NOW,
  }, serverNow: SERVER_NOW },
  '/activity/list': { activities: [], serverNow: SERVER_NOW, claimableCount: 0 },
  '/activity/claim': { claimed: true, state: 'RUNNING', rewards: [], serverNow: SERVER_NOW },
  '/quest/list': {
    quests: [
      { questId: 'quest_main_01', name: '筑起第一堵墙', type: 'MAIN',
        goalType: 'UPGRADE_BUILDING', goalTarget: 'main_city', goalValue: 2,
        current: 2, complete: true, claimed: false, claimable: true, locked: false,
        preQuestId: null, heroChoices: [
          { heroId: 'hero_sr_01', name: '卫无咎' },
          { heroId: 'hero_sr_02', name: '沈砚秋' },
          { heroId: 'hero_sr_03', name: '崔明烛' },
        ] },
    ],
    claimableCount: 1, serverNow: SERVER_NOW,
  },
  '/battle/reports': {
    reports: [
      { reportId: 'r-1', battleType: 'PVE', opponentId: 'mob_1', opponentName: '叛军斥候',
        winner: 'ATTACKER', won: true, totalRounds: 6, attackerLoss: 120, defenderLoss: 400,
        createdAt: SERVER_NOW - 60_000, expiresAt: SERVER_NOW + 7 * 86_400_000 },
    ],
    serverNow: SERVER_NOW,
  },
  '/social/report': { reportId: 'report_1', serverNow: SERVER_NOW },
  '/social/follows': { friends: [] },
  '/social/follow': {
    friends: [{ playerId: 'P2', name: '乙', online: false, lastSeenAt: SERVER_NOW - 3600_000 }],
  },
  '/social/unfollow': { friends: [] },
  '/social/blocks': { blocked: [] },
  '/social/block': { blocked: [{ playerId: 'P2', name: '乙' }] },
  '/social/unblock': { blocked: [] },
  // 分享落进频道是服务端的事，这里只回执「贴到哪了」
  '/battle/share': { reportId: 'r-1', channel: 'ALLIANCE', messageId: 'msg-share-1', serverNow: SERVER_NOW },
  '/battle/report': {
    reportId: 'r-1',
    result: { reportId: 'r-1', battleType: 'PVE', winner: 'ATTACKER', rounds: [],
      attacker: { units: [], power: 100, loss: 120 }, defender: { units: [], power: 90, loss: 400 },
      loot: [], seed: '1', skillTriggers: [] },
    createdAt: SERVER_NOW - 60_000, expiresAt: SERVER_NOW + 7 * 86_400_000,
    serverNow: SERVER_NOW,
    playback: { roundMs: 900, speeds: '1,2' },
  },
  '/mail/list': {
    mails: [
      { mailId: 'm-1', kind: 'OVERFLOW', title: '奖励放不下', text: '金币 ×500',
        rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 500, name: '金币' }],
        claimed: false, read: false, createdAt: SERVER_NOW, expireAt: SERVER_NOW + 30 * 86_400_000,
        sourceRef: 'battle:r-1' },
    ],
    unreadCount: 1, claimedCount: 0,
  },
  '/mail/claimAll': {
    claimed: 1,
    rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 500, name: '金币' }],
    failed: [],
  },
  '/mail/read': { mailId: 'm-1', unreadCount: 0 },
  '/guide/script': {
    steps: [
      { id: 'g1', name: '升主城', stepIndex: 1, trigger: 'PANEL_OPEN', panelKey: 'city',
        highlightPath: 'city', maskArea: 'full', text: '把主城升两级', skippable: false },
      { id: 'g2', name: '领奖', stepIndex: 2, trigger: 'PANEL_OPEN', panelKey: 'quest',
        highlightPath: 'quest', maskArea: 'full', text: '领那名赠送的武将', skippable: false },
    ],
    version: '7', nextStepIndex: 1, applies: true, serverNow: SERVER_NOW,
  },
  '/guide/progress': { advanced: true, finished: false, nextStepIndex: 2 },
  '/quest/claim': {
    questId: 'quest_main_01',
    rewards: [{ type: 'HERO', id: 'hero_sr_01', count: 1, name: '卫无咎' }],
    claimableCount: 0, serverNow: SERVER_NOW,
  },
  '/social/helpRequests': {
    requests: [
      { requestId: 'h1', fromPlayerId: 'P2', fromPlayerName: '乙', kind: 'BUILDING',
        targetDesc: '伐木场 Lv7→8', remainingSeconds: 600, helpedCount: 0, alreadyHelped: false },
      { requestId: 'h2', fromPlayerId: 'P3', fromPlayerName: '丙', kind: 'TRAINING',
        targetDesc: '训练步兵 100', remainingSeconds: 300, helpedCount: 1, alreadyHelped: true },
    ],
    pendingHelps: 1, helpRemainingToday: 5, serverNow: SERVER_NOW,
  },
  // 聊天（B22）：默认给一段空历史 —— 有内容的用例自己用 overrides 覆盖
  '/chat/list': { messages: [], hasMore: false, serverNow: SERVER_NOW },
  '/chat/send': {
    message: {
      messageId: 'msg-1', channel: 'WORLD', senderId: 'P1', senderName: '君', content: '大家好',
      sentAt: SERVER_NOW,
    },
    serverNow: SERVER_NOW,
  },
  '/alliance/sync': {
    version: 7, unchanged: false, removedMemberIds: [], fund: 100, level: 1, memberCount: 2,
    announcement: '', serverNow: SERVER_NOW,
    changedMembers: [
      { id: 'M1', name: '甲', power: 10, role: 'LEADER', contribution: 5, lastActiveAt: 1, squadId: null, squadName: null },
      { id: 'M2', name: '乙', power: 20, role: 'MEMBER', contribution: 3, lastActiveAt: 2, squadId: null, squadName: null },
    ],
  },
}

function syncResponse(overrides: Record<string, unknown>) {
  return Object.assign({}, ROUTES['/alliance/sync'], overrides)
}

function reddotResponse(socialLit: boolean, helpLit: boolean) {
  return {
    nodes: [
      { key: 'social', lit: socialLit, children: [
        { key: 'social/help', lit: helpLit, children: [] },
        { key: 'social/invite', lit: false, children: [] },
        { key: 'social/events', lit: false, children: [] },
      ] },
      { key: 'city', lit: false, children: [
        { key: 'city/building', lit: false, children: [] },
      ] },
    ],
    leafCount: 4,
    serverNow: SERVER_NOW,
  }
}

for (const suppliesDefault of [true, false]) {
  test(`统合：资源名字段缺省不阻止续训默认值${suppliesDefault ? '下发' : '回退'}`, async () => {
    const h = harness()
    const init = { ...(ROUTES['/player/init'] as Record<string, unknown>) }
    delete init.resourceNames
    if (suppliesDefault) init.autoTrainDefaultBatches = 4
    else delete init.autoTrainDefaultBatches
    h.http.overrides.set('/player/init', init)
    const previous = autoTrainDefaultBatchBudget()
    applyAutoTrainDefaultBatches(5)
    try {
      await h.root.start('integration-init-fields', '君')
      assert.equal(autoTrainDefaultBatchBudget(), suppliesDefault ? 4 : 1,
        '两个独立的init字段不能互相设门槛；旧响应也须清掉此前会话的默认批数')
    } finally {
      applyAutoTrainDefaultBatches(previous)
    }
  })
}

for (const globalRefresh of [false, true]) {
  test(`统合：${globalRefresh ? 'QUEST权威刷新后' : '同族新请求后'}旧成就响应不回滚新结果`, async () => {
    const h = harness()
    await h.root.start('integration-quest-race', '君')
    const delivered: Array<{ scope: QuestScope | undefined, ids: string[] }> = []
    h.targets.quest = (resp, scope) => delivered.push({ scope, ids: resp.quests.map(q => q.questId) })
    const base = ROUTES['/quest/list'] as QuestListResp
    const response = (id: string): QuestListResp => ({ ...base,
      quests: base.quests.map(q => ({ ...q, questId: id })) })
    h.http.overrides.set('/quest/list', response('old-scope'))
    let releaseOld!: () => void
    let capturedOld!: () => void
    const oldGate = new Promise<void>(resolve => { releaseOld = resolve })
    const captured = new Promise<void>(resolve => { capturedOld = resolve })
    const get = h.http.get.bind(h.http)
    let first = true
    h.http.get = async (url, headers = {}) => {
      const reply = await get(url, headers)
      if (new URL(url).searchParams.get('scope') === 'ACHIEVEMENT' && first) {
        first = false
        capturedOld()
        await oldGate
      }
      return reply
    }
    const old = h.root.refreshQuestScope('ACHIEVEMENT')
    await captured
    if (globalRefresh) {
      h.http.overrides.set('/quest/list', response('current-quest'))
      await h.root.refresh('quest')
      releaseOld()
      await old
      assert.deepEqual(delivered.filter(value => value.scope === 'ACHIEVEMENT'), [],
        '跨过QUEST刷新代际的旧响应即使没有同族后继请求，也不能重新灌入缓存')
    }
    h.http.overrides.set('/quest/list', response('fresh-scope'))
    await h.root.refreshQuestScope('ACHIEVEMENT')
    if (!globalRefresh) {
      releaseOld()
      await old
    }
    assert.deepEqual(delivered.filter(value => value.scope === 'ACHIEVEMENT').map(value => value.ids),
      [['fresh-scope']], '晚到的旧请求不能把已刷新的成就缓存换回旧状态')
  })
}

test('统合：新登录待响应期间，旧会话的任务族响应不能灌回面板', async () => {
  const h = harness()
  await h.root.start('integration-old-session', '君')
  const delivered: QuestScope[] = []
  h.targets.quest = (_resp, scope) => { if (scope !== undefined) delivered.push(scope) }
  let releaseOld!: () => void
  let capturedOld!: () => void
  const gate = new Promise<void>(resolve => { releaseOld = resolve })
  const captured = new Promise<void>(resolve => { capturedOld = resolve })
  const get = h.http.get.bind(h.http)
  h.http.get = async (url, headers = {}) => {
    const reply = await get(url, headers)
    if (new URL(url).searchParams.get('scope') === 'ACHIEVEMENT') {
      capturedOld()
      await gate
    }
    return reply
  }
  const old = h.root.refreshQuestScope('ACHIEVEMENT')
  await captured
  const releaseLogin = h.http.hold('/player/init')
  h.http.overrides.set('/player/init', {
    ...(ROUTES['/player/init'] as Record<string, unknown>), playerId: 'P2',
  })
  const login = h.root.start('integration-new-session', '新君')
  try {
    releaseOld()
    await old
    assert.equal(delivered.includes('ACHIEVEMENT'), false,
      '此时尚未收到新QUEST响应，必须由既有登录会话边界挡住旧响应')
  } finally {
    releaseLogin()
    await login
  }
})

interface Call {
  readonly method: 'GET' | 'POST'
  readonly path: string
  /** 查询串。分页/类型这类参数只在 URL 上（GET 没有 body），不记下来就没法断言。 */
  readonly query: URLSearchParams
  readonly body: Record<string, unknown>
  /** 请求头。登录票据（X-Auth-Token）是 B15 之后每条请求都要带的身份凭证。 */
  readonly headers: Readonly<Record<string, string>>
}

/**
 * 长连接的假对象：只记「被谁建出来、连上之后发了什么」。
 *
 * <p>刻意不在 `connect` 里立刻回调 `onOpen`：真实握手的完成是在下一个事件循环里，
 * 假的一开口就"已连接"会让那种**把 bind 排在 connect 之后、以为顺序到了就发得出去**
 * 的实现写得过测试、跑在真机上却一条推送都收不到。要 open 必须由用例自己按一下。
 */
class RecordingSocket implements SocketTransport {
  readonly sent: string[] = []
  open = false
  private callbacks: SocketCallbacks | null = null

  constructor(readonly url: string) {}

  connect(callbacks: SocketCallbacks): void {
    this.callbacks = callbacks
  }

  send(text: string): boolean {
    if (!this.open) {
      return false
    }
    this.sent.push(text)
    return true
  }

  get isOpen(): boolean {
    return this.open
  }

  close(): void {
    this.open = false
  }

  /** 测试驱动：模拟服务端完成握手。 */
  simulateOpen(): void {
    this.open = true
    this.callbacks?.onOpen()
  }

  /** 测试驱动：模拟服务端推来一帧（业务推送就是从这里变成 `serverPush` 的）。 */
  simulateMessage(payload: unknown): void {
    this.callbacks?.onMessage(JSON.stringify(payload))
  }
}

class RoutingHttp implements HttpTransport {
  readonly calls: Call[] = []
  /** 下一条写请求返回这个业务错误。用来验「失败不许刷新」。 */
  bizFailNext: { code: number, msg: string, detail: string | null } | null = null
  /** 这些路径一律回业务错误（用来验"某个面板拉不到"时的降级，而不是整块白屏）。 */
  failPaths = new Set<string>()
  /**
   * 每个用例自己的响应覆盖表。刻意不去改模块级的 ROUTES：那会把上一个用例留下的
   * 响应带给下一个用例，症状是"单独跑是绿的、整文件跑就红"，而这类失败最难查。
   */
  overrides = new Map<string, unknown>()
  /** 指定路径按请求发起顺序返回不同数据，用来稳定复现逆序完成的并发读取。 */
  private readonly orderedResponses = new Map<string, unknown[]>()
  /** 被扣住的路径 → 放行前一直悬着的闸门。见 {@link hold}。 */
  private readonly held = new Map<string, Promise<void>>()

  /**
   * 扣住某个路径的响应，直到调用返回的 release 被调用。
   *
   * <p>用途是把「请求是不是并发发出的」变成可判定的事实：串行实现下，第一个面板没回来时
   * 后面的请求根本不会出现，所以「第一个还被扣着，其余十个已经在路上」这一条只可能并发成立。
   * **只扣第一次匹配**，否则 start 之后的重拉会一起被扣住、用例看起来像卡死。
   */
  hold(path: string): () => void {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    this.held.set(path, gate)
    return () => {
      this.held.delete(path)
      release()
    }
  }

  queueResponses(path: string, ...data: unknown[]): void {
    this.orderedResponses.set(path, [...data])
  }

  post(url: string, bodyText: string,
       headers: Readonly<Record<string, string>> = {}): Promise<HttpResponse> {
    return this.reply('POST', url, bodyText, headers)
  }

  get(url: string, headers: Readonly<Record<string, string>> = {}): Promise<HttpResponse> {
    return this.reply('GET', url, '', headers)
  }

  private async reply(method: 'GET' | 'POST', url: string, bodyText: string,
                      headers: Readonly<Record<string, string>>): Promise<HttpResponse> {
    const parsed = new URL(url)
    const path = parsed.pathname
    this.calls.push({
      method,
      path,
      query: parsed.searchParams,
      body: bodyText === '' ? {} : JSON.parse(bodyText) as Record<string, unknown>,
      headers,
    })
    const queued = this.orderedResponses.get(path)
    const hasQueuedResponse = queued !== undefined && queued.length > 0
    const queuedData = hasQueuedResponse ? queued.shift() : undefined
    const gate = this.held.get(path)
    if (gate !== undefined) {
      this.held.delete(path)
      await gate
    }
    if (this.failPaths.has(path)) {
      return { status: 200, bodyText: JSON.stringify({ code: 9999, msg: '服务繁忙', detail: null, data: null, serverNow: SERVER_NOW }) }
    }
    if (!this.bizFailNext) {
      const data = hasQueuedResponse
        ? queuedData
        : this.overrides.has(path) ? this.overrides.get(path) : ROUTES[path]
      if (data === undefined) {
        throw new Error(`路由表里没有 ${path}：请补上，别让测试拿着空响应假装通过`)
      }
      return { status: 200, bodyText: JSON.stringify({ code: 0, msg: '成功', data, serverNow: SERVER_NOW }) }
    }
    const fail = this.bizFailNext
    this.bizFailNext = null
    return {
      status: 200,
      bodyText: JSON.stringify({ code: fail.code, msg: fail.msg, detail: fail.detail, data: null, serverNow: SERVER_NOW }),
    }
  }

  countOf(path: string): number {
    return this.calls.filter(c => c.path === path).length
  }
}

interface Harness {
  readonly lastAutoRefill: AutoRefillConfirmationView | null
  /** 最近一次落地给社交面板的成员 id 列表（断言 diff 合并结果用）。 */
  readonly lastSocialMembers: string[]
  /** 最近一次落地给社交面板的互助请求 id 列表。 */
  readonly lastSocialHelps: string[]
  /** 最近一次落地给聊天页签的数据（B22）—— 频道、会话、消息、提示行都看它。 */
  readonly lastChat: ChatPanelData | null
  /** 最近一次递给体力那条的三份数：当前 / 上限 / 金币（金币为 null 表示资源明细还没到） */
  readonly lastStamina: { current: number, cap: number, gold: number | null } | null
  /** 最近一次递给「开几个」选择器的选项 */
  readonly chestOptions: readonly ChoiceOption[]
  /** 点「开几个」里的一条 */
  pickChest(id: string): void
  readonly lastChest: { consumed: number, overflow: number } | null
  /** 最近一次取消研究里服务端回的 techId 与那份返还 */
  readonly lastTechCancel: { techId: string, refund: number } | null
  /** 最近一次取消建造里服务端回的返还量 */
  readonly lastCityCancel: number | null
  /** 递给「用哪一张加速」的候选，以及点其中一张 */
  readonly researchSpeedupOptions: readonly ResearchSpeedupChoice[]
  pickResearchSpeedup(itemId: string, count: number): void
  readonly armySpeedupOptions: readonly ResearchSpeedupChoice[]
  pickArmySpeedup(itemId: string): void
  readonly lastTechSpeedUp: { reduced: number, remaining: number, finished: boolean } | null
  /** 最近一次购买回执里服务端说的到账与扣币 */
  readonly lastStaminaBought: { granted: number, costGold: number } | null
  /** 一次挑战的结算有没有送到面板。视图里那个渲染器长期零调用点，这条就是盯住投递 */
  readonly lastChallenge: { stageId: string, stars: number } | null
  /** 一次扫荡的结算 + 客户端请求的次数（缺次数就解释不了「要 10 次只扫了 3 次」） */
  readonly lastSweep: { executed: number, requested: number, stopReason: string | null } | null
  /** 最近一次落地给榜单面板的整块视图。 */
  readonly lastRank: RankBoardView | null
  readonly lastSeason: SeasonPanelView | null
  readonly lastTech: TechPanelView | null
  readonly techResetCalls: number
  readonly techReveals: Array<boolean | undefined>
  readonly lastEquip: EquipPanelView | null
  readonly lastExpPick: { readonly view: ExpPickView, readonly heroName: string } | null
  readonly lastAwakenPick: { readonly view: AwakenPickView, readonly heroName: string } | null
  readonly lastSkillPick: { readonly view: SkillPickView, readonly heroName: string } | null
  /** 最近一次推给碎片合成弹层的视图与那几行钱包。 */
  readonly lastComposePick: { readonly view: HeroComposeView, readonly purse: readonly string[] } | null
  /** 最近一次推给抽卡面板的整块视图。 */
  readonly lastGacha: GachaPanelView | null
  readonly disclosures: GachaDisclosure[]
  readonly historyViews: GachaHistoryView[]
  /** 最近一次推给编队编辑弹层的整块视图。 */
  readonly lastLineupEdit: LineupEditView | null
  /** 最近一次推给面板层的社交权限状态（两个 scope 合并后的那一份）。 */
  readonly lastPermissions: PermissionState | null
  /** 最近一次推给面板层的两行「创建」（B26 S2）。 */
  readonly lastCreateEntries: Record<CreateScope, CreateEntry> | null
  /** 最近一次推给创建弹层的表单（null = 关掉）。 */
  readonly lastCreateForm: CreateForm | null
  /** 最近一次推给面板的"已按下第一下"的那一行（B26 S3）。 */
  readonly lastExitArmed: ExitKey | null
  /** 最近一次推给面板的可申请联盟那一屏（B26 S6）。 */
  readonly lastDiscovery: DiscoveryView | null
  readonly lastSquadDiscovery: SquadListView | null
  readonly lastApplications: ApplicationView | null
  /** 最近一次推给出征编成面板的整块视图。 */
  readonly lastCompose: MarchComposeView | null
  /** #791：飘字出口收到的回执（按送达顺序）。 */
  readonly hintReceipts: readonly string[]
  /** 清空回执记录（断言"这一次动作说了什么"，不带上前面动作的）。 */
  resetHints(): void
  /** 最近一次推给商店面板的整块视图。 */
  readonly lastShop: ShopView | null
  /** 最近一次推给集结面板的整块数据（响应 + 我的 id + 提示行）。 */
  readonly lastRallies: RallyPanelData | null
  /** 最近一次推给「自上次登录以来」那一屏的条目（没弹过就是 null）。 */
  readonly lastOfflineReport: OfflineReportPopup | null
  /** 汇总里点过的跳转目标（按点击顺序）。 */
  readonly offlineJumps: readonly string[]
  /** 最近一次落地给活动页的服务端时刻（断言"剩余时间来自服务端"用）。 */
  readonly lastActivityNow: number
  /** 最近一次落地给活动页的行数。 */
  readonly lastActivityRows: number
  /** 最近一次下发到场景层的那棵红点树。 */
  readonly reddotTree: ClientReddotTree | null

  readonly targets: PanelTargets
  readonly root: AppRoot
  readonly http: RoutingHttp
  /** 长连接实例。用例要靠它按下"服务端完成了握手"（见 {@link RecordingSocket}）。 */
  readonly sockets: RecordingSocket[]
  readonly store: Store
  readonly net: NetModule
  readonly session: GameSession
  readonly timeSync: TimeSync
  readonly errors: Array<[string, string]>
  readonly blockedLoginMessages: readonly string[]
  readonly attached: string[]
  readonly events: Array<{ name: string, params: Record<string, string> }>
  /** 最近一次弹出的军队「队列」菜单选项（B26 S15） */
  readonly queueOptions: readonly ChoiceOption[]
  /** 点「队列」菜单里的一条 */
  pickQueue(id: string): void
  readonly speedupOptions: readonly SpeedupChoice[]
  readonly lineupOptions: readonly LineupChoice[]
  /** 最近一次弹出的分享频道候选（没点分享时为空） */
  readonly shareChannelOptions: readonly ShareChannelChoice[]
  /** 最近一次弹出的聊天动作候选（举报原因 / 拉黑） */
  readonly chatActionOptions: readonly ChatActionChoice[]
  /** 最近一次分享结果（文本 + 是否告警色） */
  readonly lastShareOutcome: readonly [string, boolean]
  pickSpeedup(targetId: string): void
  pickLineup(index: number): void
  pickChatAction(id: string): void
  pickShareChannel(channel: string): void
}

test('城内生产刷新和手动收割后都重读资源教学权威状态，不在客户端推算解锁等级', async () => {
  const h = harness({ resourceTeaching: true })
  const learning = { resources: [], collectAllUnlocked: false, unlockReason: '尚缺手动采集', requiredMainLevel: 5, serverNow: SERVER_NOW }
  h.http.overrides.set('/city/harvest-learning', learning)
  await h.root.start('resource-teaching-fixture', '资源教学测试')
  const before = h.http.countOf('/city/harvest-learning')
  await h.root.refresh('city')
  assert.equal(h.http.countOf('/city/harvest-learning'), before + 1)
  assert.equal(h.attached.at(-1), 'cityTeaching:' + JSON.stringify(learning))
  const unlocked = { ...learning, collectAllUnlocked: true, unlockReason: '教学完成', requiredMainLevel: 99 }
  h.http.overrides.set('/city/harvest-learning', unlocked)
  await h.root.collect('server-resource-building')
  assert.equal(h.http.countOf('/city/harvest-learning'), before + 2)
  assert.ok(h.attached.includes('cityTeaching:' + JSON.stringify(unlocked)))
  assert.equal(h.http.calls.filter(call => call.path === '/city/harvest-learning').every(call => call.method === 'GET'), true)
})

test('教学读取失败使用既有错误回执，下一次打开重新读取；无教学视图时不增加请求', async () => {
  const h = harness({ resourceTeaching: true })
  h.http.failPaths.add('/city/harvest-learning')
  await h.root.refresh('city')
  assert.ok(h.errors.some(error => error[0] === 'city'))
  assert.equal(h.attached.some(item => item.startsWith('cityTeaching:')), false)
  h.http.failPaths.delete('/city/harvest-learning')
  const value = { resources: [], collectAllUnlocked: false, unlockReason: '待完成', requiredMainLevel: 5, serverNow: SERVER_NOW }
  h.http.overrides.set('/city/harvest-learning', value)
  await h.root.refresh('city')
  assert.equal(h.attached.at(-1), 'cityTeaching:' + JSON.stringify(value))
  const headless = harness(); await headless.root.refresh('city')
  assert.equal(headless.http.countOf('/city/harvest-learning'), 0)
})

function harness(options: { transportFails?: boolean, armySpeedupPicker?: boolean, resourceTeaching?: boolean,
  history?: ReturnType<typeof buildingStore>,
  delay?: NetDeps['delay'], notifyNetwork?: NetDeps['notifyNetwork'] } = {}): Harness {
  resetWorld()
  const http = new RoutingHttp()
  const sockets: RecordingSocket[] = []
  const transport: HttpTransport = options.transportFails
    ? {
      post: async (): Promise<HttpResponse> => {
        throw new Error('fetch failed')
      },
      get: async (): Promise<HttpResponse> => {
        throw new Error('fetch failed')
      },
    }
    : http
  const store = new Store()
  const timeSync = new TimeSync({ alphaFixed: 3000, jitterFactorFixed: 30000, initialBestRttMs: 200 })
  const clock = { now: 1_000 }
  let seq = 0
  const config: NetConfig = {
    baseUrl: 'https://game.test', wsUrl: 'wss://game.test/ws', maxRetryAttempts: 2,
    retryBaseDelayMs: 10, retryMaxDelayMs: 40, offlineQueueMax: 5, requestTimeoutMs: 1000,
  }
  const deps: NetDeps = {
    http: transport,
    socketFactory: (url: string) => {
      const socket = new RecordingSocket(url)
      sockets.push(socket)
      return socket
    },
    now: () => clock.now,
    delay: async (ms: number) => {
      clock.now += ms
      await options.delay?.(ms)
    },
    rng: Prng.of(1),
    ...(options.notifyNetwork ? { notifyNetwork: options.notifyNetwork } : {}),
    newRequestId: () => `req-${++seq}`,
    newTraceId: () => `trace-${seq}`,
  }
  const net = new NetModule(config, deps)
  const session = new GameSession({ net, store, timeSync, now: () => clock.now, newRequestId: deps.newRequestId })
  const apiDeps: GameApiDeps = {
    net, store, timeSync, now: () => clock.now, newRequestId: deps.newRequestId,
  }
  const api = new GameApi(apiDeps)
  const errors: Array<[string, string]> = []
  const blockedLoginMessages: string[] = []
  const attached: string[] = []
  let techResetCalls = 0
  const techReveals: Array<boolean | undefined> = []
  let socialMembers: string[] = []
  let socialHelps: string[] = []
  let lastChat: ChatPanelData | null = null
  let lastStamina: { current: number, cap: number, gold: number | null } | null = null
  let lastStaminaBought: { granted: number, costGold: number } | null = null
  let lastChallenge: { stageId: string, stars: number } | null = null
  let lastSweep: { executed: number, requested: number, stopReason: string | null } | null = null
  let lastRank: RankBoardView | null = null
  let lastSeason: SeasonPanelView | null = null
  let lastTech: TechPanelView | null = null
  let lastEquip: EquipPanelView | null = null
  let lastExpPick: { view: ExpPickView, heroName: string } | null = null
  let lastAwakenPick: { view: AwakenPickView, heroName: string } | null = null
  let lastSkillPick: { view: SkillPickView, heroName: string } | null = null
  let lastComposePick: { view: HeroComposeView, purse: readonly string[] } | null = null
  let lastGacha: GachaPanelView | null = null
  const disclosures: GachaDisclosure[] = []
  const historyViews: GachaHistoryView[] = []
  let lastLineupEdit: LineupEditView | null = null
  let lastPermissions: PermissionState | null = null
  let lastCreateEntries: Record<CreateScope, CreateEntry> | null = null
  let lastCreateForm: CreateForm | null = null
  let lastExitArmed: ExitKey | null = null
  let lastDiscovery: DiscoveryView | null = null
  let lastSquadDiscovery: SquadListView | null = null
  let lastApplications: ApplicationView | null = null
  let lastCompose: MarchComposeView | null = null
  let lastAutoRefill: AutoRefillConfirmationView | null = null
  /** #791：结果回执的唯一出口。写在弹层自己的提示行上等于没写（那一帧面板就关了）。 */
  const hintReceipts: string[] = []
  let lastShop: ShopView | null = null
  let lastRallies: RallyPanelData | null = null
  let lastOfflineReport: OfflineReportPopup | null = null
  const offlineJumps: string[] = []
  let reddotTree: ClientReddotTree | null = null
  let activityNow = -1
  let activityRows = -1
  let queueOptions: ChoiceOption[] = []
  let queuePick: ((id: string) => void) | null = null
  let speedupOptions: SpeedupChoice[] = []
  let lineupOptions: LineupChoice[] = []
  let shareChannelOptions: ShareChannelChoice[] = []
  let chatActionOptions: ChatActionChoice[] = []
  let chatActionPick: ((choice: ChatActionChoice) => void) | null = null
  let lastShareOutcome: [string, boolean] = ['', false]
  let shareChannelPick: ((choice: ShareChannelChoice) => void) | null = null
  let speedupPick: ((targetId: string) => void) | null = null
  let chestOptions: ChoiceOption[] = []
  let chestPick: ((id: string) => void) | null = null
  let lastChest: { consumed: number, overflow: number } | null = null
  let lastTechCancel: { techId: string, refund: number } | null = null
  let lastCityCancel: number | null = null
  let researchSpeedupOptions: ResearchSpeedupChoice[] = []
  let researchSpeedupPick: ((choice: ResearchSpeedupChoice) => void) | null = null
  let armySpeedupOptions: ResearchSpeedupChoice[] = []
  let armySpeedupPick: ((choice: ResearchSpeedupChoice) => void) | null = null
  let lastTechSpeedUp: { reduced: number, remaining: number, finished: boolean } | null = null
  let lineupPick: ((choice: LineupChoice) => void) | null = null

  const targets: PanelTargets & { loginBlocked: (message: string) => void, techReset?: () => void } = {
    ...(options.resourceTeaching ? { cityHarvestLearning: (value: import('../assets/scripts/net/generated/CityProtocol').CityHarvestLearningResp) => attached.push('cityTeaching:' + JSON.stringify(value)) } : {}),
    city: () => attached.push('city'),
    cityCollect: () => attached.push('cityCollect'),
    cityCancelled: (resp) => {
      attached.push('cityCancelled')
      lastCityCancel = resp.refund[0]?.amount ?? 0
    },
    army: () => attached.push('army'),
    hero: () => attached.push('hero'),
    resources: () => attached.push('resources'),
    bag: () => attached.push('bag'),
    stage: () => attached.push('stage'),
    stamina: (resp, gold) => {
      attached.push('stamina')
      lastStamina = { current: resp.current, cap: resp.cap, gold }
    },
    staminaBought: (resp) => {
      attached.push('staminaBought')
      lastStaminaBought = { granted: resp.granted, costGold: resp.costGold }
    },
    challengeResult: (resp) => {
      attached.push('challengeResult')
      lastChallenge = { stageId: resp.progress.stageId, stars: resp.starsEarned }
    },
    sweepResult: (resp, requested) => {
      attached.push('sweepResult')
      lastSweep = { executed: resp.executed, requested, stopReason: resp.stopReason }
    },
    social: (_resp, helps, members) => {
      attached.push('social')
      socialMembers = members.map(m => m.id)
      socialHelps = helps.map(h => h.requestId)
    },
    chat: (data) => {
      attached.push('chat')
      lastChat = data
    },
    reddot: (tree) => {
      attached.push('reddot')
      reddotTree = tree
    },
    power: () => attached.push('power'),
    rank: (view) => {
      attached.push('rank')
      lastRank = view
    },
    season: (view) => {
      attached.push('season')
      lastSeason = view
    },
    tech: (view, reveal?: boolean) => {
      attached.push('tech')
      lastTech = view
      techReveals.push(reveal)
    },
    techReset: () => {
      techResetCalls += 1
      lastTech = null
    },
    equip: (view) => {
      attached.push('equip')
      lastEquip = view
    },
    equipReset: () => { lastEquip = null },
    expPick: (view, heroName) => {
      lastExpPick = { view, heroName }
    },
    awakenPick: (view, heroName) => {
      lastAwakenPick = { view, heroName }
    },
    skillPick: (view, heroName) => {
      lastSkillPick = { view, heroName }
    },
    composePick: (view, purse) => {
      lastComposePick = { view, purse }
    },
    gacha: (view) => {
      lastGacha = view
    },
    gachaDisclosure: view => { disclosures.push(view) },
    gachaHistory: view => { historyViews.push(view) },
    lineupEdit: (view) => {
      lastLineupEdit = view
    },
    socialGates: (state, create) => {
      lastPermissions = state
      lastCreateEntries = create
    },
    socialCreate: form => {
      lastCreateForm = form
    },
    socialExit: armed => {
      lastExitArmed = armed
    },
    allianceDiscovery: view => {
      lastDiscovery = view
    },
    squadDiscovery: view => {
      lastSquadDiscovery = view
    },
    allianceApplications: view => {
      lastApplications = view
    },
    targets: () => attached.push('targets'),
    marchCompose: (view) => {
      attached.push('marchCompose')
      lastCompose = view
    },
    autoRefill: view => { lastAutoRefill = view },
    hint: (text) => {
      hintReceipts.push(text)
    },
    shop: view => {
      attached.push('shop')
      lastShop = view
    },
    rallies: data => {
      lastRallies = data
    },
    offlineReport: view => {
      attached.push('offlineReport')
      lastOfflineReport = view
    },
    offlineJump: key => {
      offlineJumps.push(key)
    },
    quest: () => attached.push('quest'),
    ...({ questClaimed: () => attached.push('questClaimed') } as Partial<PanelTargets>),
    mail: () => attached.push('mail'),
    activity: (resp, serverNowMs) => {
      attached.push('activity')
      activityNow = serverNowMs
      activityRows = resp.activities.length
    },
    activityClaimed: () => attached.push('activityClaimed'),
    reports: () => attached.push('reports'),
    reportReplay: () => attached.push('reportReplay'),
    reportReplayFailed: () => attached.push('reportReplayFailed'),
    mailClaimed: () => attached.push('mailClaimed'),
    home: () => attached.push('home'),
    guide: () => attached.push('guide'),
    speedupTargetChoice: (options, onPick) => {
      speedupOptions = [...options]
      speedupPick = onPick
    },
    chestOpenChoice: (options, onPick) => {
      chestOptions = [...options]
      chestPick = onPick
    },
    chestOpened: (resp) => {
      attached.push('chestOpened')
      lastChest = { consumed: resp.consumed, overflow: resp.overflow.length }
    },
    techCancelled: (resp) => {
      attached.push('techCancelled')
      lastTechCancel = { techId: resp.techId, refund: resp.refund[0]?.amount ?? 0 }
    },
    researchSpeedupChoice: (options, onPick) => {
      researchSpeedupOptions = [...options]
      researchSpeedupPick = onPick
    },
    ...(options.armySpeedupPicker === false ? {} : {
      treatSpeedupChoice: (choices: readonly ResearchSpeedupChoice[],
        onPick: (choice: ResearchSpeedupChoice) => void) => {
        armySpeedupOptions = [...choices]
        armySpeedupPick = onPick
      },
    }),
    techSpeededUp: (resp) => {
      attached.push('techSpeededUp')
      lastTechSpeedUp = {
        reduced: resp.reducedSeconds, remaining: resp.remainingSeconds, finished: resp.finished,
      }
    },
    armyQueueChoice: (options, onPick) => {
      queueOptions = [...options]
      queuePick = onPick
    },
    lineupChoice: (options, onPick) => {
      lineupOptions = [...options]
      lineupPick = onPick
    },
    shareChannelChoice: (options, onPick) => {
      shareChannelOptions = [...options]
      shareChannelPick = onPick
    },
    chatActionChoice: (options, onPick) => {
      chatActionOptions = [...options]
      chatActionPick = onPick
    },
    reportShared: (text, warning) => {
      lastShareOutcome = [text, warning]
    },
    error: (panel, message) => errors.push([panel, message]),
    loginBlocked: message => blockedLoginMessages.push(message),
  }
  const events: Array<{ name: string, params: Record<string, string> }> = []
  const root = new AppRoot({
    api, session, store, timeSync, targets,
    buildingHistoryStorage: options.history ?? null,
    tracker: { track: (name, params) => events.push({ name, params: params ?? {} }) },
  })
  return {
    blockedLoginMessages,
    get lastSocialMembers() {
      return socialMembers
    },
    get lastChat() {
      return lastChat
    },
    get lastStamina() {
      return lastStamina
    },
    get lastStaminaBought() {
      return lastStaminaBought
    },
    get lastChallenge() {
      return lastChallenge
    },
    get lastSweep() {
      return lastSweep
    },
    get lastRank() {
      return lastRank
    },
    get lastSeason() {
      return lastSeason
    },
    get lastTech() {
      return lastTech
    },
    get techResetCalls() {
      return techResetCalls
    },
    techReveals,
    get lastEquip() {
      return lastEquip
    },
    get lastExpPick() {
      return lastExpPick
    },
    get lastAwakenPick() {
      return lastAwakenPick
    },
    get lastSkillPick() {
      return lastSkillPick
    },
    get lastComposePick() {
      return lastComposePick
    },
    disclosures,
    historyViews,
    get lastGacha() {
      return lastGacha
    },
    get lastLineupEdit() {
      return lastLineupEdit
    },
    get lastPermissions() {
      return lastPermissions
    },
    get lastCreateEntries() {
      return lastCreateEntries
    },
    get lastCreateForm() {
      return lastCreateForm
    },
    get lastExitArmed() {
      return lastExitArmed
    },
    get lastDiscovery() {
      return lastDiscovery
    },
    get lastSquadDiscovery() {
      return lastSquadDiscovery
    },
    get lastApplications() {
      return lastApplications
    },
    get lastCompose() {
      return lastCompose
    },
    get lastAutoRefill() { return lastAutoRefill },
    get hintReceipts() {
      return hintReceipts
    },
    resetHints() {
      hintReceipts.length = 0
    },
    get lastShop() {
      return lastShop
    },
    get lastRallies() {
      return lastRallies
    },
    get lastOfflineReport() {
      return lastOfflineReport
    },
    get offlineJumps() {
      return offlineJumps
    },
    get lastActivityNow() {
      return activityNow
    },
    get lastActivityRows() {
      return activityRows
    },
    get lastSocialHelps() {
      return socialHelps
    },
    get reddotTree() {
      return reddotTree
    },
    get queueOptions() {
      return queueOptions
    },
    pickQueue(id: string) {
      queuePick?.(id)
    },
    get speedupOptions() {
      return speedupOptions
    },
    get chestOptions() {
      return chestOptions
    },
    pickChest(id) {
      chestPick?.(id)
    },
    get lastChest() {
      return lastChest
    },
    get lastTechCancel() {
      return lastTechCancel
    },
    get lastCityCancel() {
      return lastCityCancel
    },
    get researchSpeedupOptions() {
      return researchSpeedupOptions
    },
    pickResearchSpeedup(itemId, count) {
      const choice = researchSpeedupOptions.find(o => o.itemId === itemId && o.count === count)
      if (choice !== undefined) researchSpeedupPick?.(choice)
    },
    get armySpeedupOptions() {
      return armySpeedupOptions
    },
    pickArmySpeedup(itemId) {
      const choice = armySpeedupOptions.find(o => o.itemId === itemId && o.count === 1)
      if (choice !== undefined) armySpeedupPick?.(choice)
    },
    get lastTechSpeedUp() {
      return lastTechSpeedUp
    },
    get lineupOptions() {
      return lineupOptions
    },
    get shareChannelOptions() {
      return shareChannelOptions
    },
    get chatActionOptions() {
      return chatActionOptions
    },
    get lastShareOutcome() {
      return lastShareOutcome
    },
    pickSpeedup(targetId) {
      speedupPick?.(targetId)
    },
    pickLineup(index) {
      const choice = lineupOptions[index]
      if (choice !== undefined) {
        lineupPick?.(choice)
      }
    },
    pickChatAction(id) {
      const choice = chatActionOptions.find(option => option.id === id)
      if (choice !== undefined) {
        chatActionPick?.(choice)
      }
    },
    pickShareChannel(channel) {
      const choice = shareChannelOptions.find(option => option.channel === channel)
      if (choice !== undefined) {
        shareChannelPick?.(choice)
      }
    },

    root, http, sockets, store, net, session, timeSync, errors, attached, events, targets,
  }
}

// 登录 1 条 + 首屏面板请求。社交面板是三条（摘要 + 成员 diff + 互助列表），
// 2026-09-12 加任务面板（B12 §1 + 收口清单 #98 的三选一送将）后再 +1，
// 阶段 3.4 再把红点树作为独立首屏拉取项 +1，B26 S22 加体力那条（`/stamina` 是会写库的读，
// 不能蹭 `/stage/list` 那份只带 current 的数）再 +1 ——
// 这个数被断言写死正是为了让每一次新增都要被看见并解释
const PANEL_PULLS = 14

test('start：先登录，再把十个面板各拉一次，并把家坐标交出去', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)

  assert.equal(h.http.calls[0]?.path, '/player/init', '登录必须是第一个请求')
  // 首屏预拉改成并发之后，**落地先后不再是代码的性质**（见 #127：串行那一串实测吃掉 1.8 秒，
  // 把首屏可交互推到 3.9 秒越过预算）。所以这里按集合比：新增或删掉一次拉取仍然会被看见，
  // 但谁先谁后不再断言 —— 那个顺序没有任何调用方在读，钉住它只会让并发化变成一次假红。
  assert.deepEqual(Array.from(h.attached).sort(),
    ['army', 'bag', 'chat', 'city', 'hero', 'home', 'power', 'quest', 'rank', 'reddot',
      'resources', 'social', 'stage', 'stamina'])
  assert.equal(h.errors.length, 0)
  assert.equal(h.root.playerId, 'P1')
})

test('start 之后长连接真的被打开：只调 bindPlayer 而不 connect，推送通道一条消息都收不到', async () => {
  // 这条用例盯的是一个"全绿但功能是死的"缺陷：GameSession 登录成功后只做了 bindPlayer，
  // 而 bindPlayer 在没有连接时静默返回 false —— 于是服务端到客户端的推送整条链从未成立，
  // 而所有 HTTP 用例照旧全过（客户端各面板都是拉出来的，看不出推送断了）。
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)

  assert.equal(h.sockets.length, 1, '登录成功后应当开且只开一条长连接')
  const socket = h.sockets[0]
  assert.ok(socket !== undefined)
  assert.ok(socket.url.includes('playerId=P1'), `握手 URL 要带 playerId，实际 ${socket.url}`)
  assert.ok(socket.url.includes('token=session-token-1'), `握手 URL 要带票据，实际 ${socket.url}`)
})

test('握手完成后立刻申报身份：bind 不能由调用方按顺序排在 connect 之后', async () => {
  // 握手的 onOpen 是异步到的（默认 harness 里的假连接在 start 返回时还没 open）。
  // 若谁在 connect 之后顺手 bind 一下就算完，真机上那一发永远发不出去。
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  const socket = h.sockets[0]
  assert.ok(socket !== undefined)
  assert.deepEqual(socket.sent, [], '还没握手成功时不该有任何已发出的帧')

  socket.simulateOpen()
  assert.deepEqual(JSON.parse(socket.sent[0] ?? '{}'),
    { type: 'bind', playerId: 'P1', token: 'session-token-1' })
})

test('回到前台：重校时并再问一次弹窗（挂后台期间触发的那一次不能丢）', async () => {
  // 为什么必须"再问一次"：弹窗的时机由服务端的触发与频控决定，而挂后台期间玩家看不到任何东西 ——
  // 回前台不问，那一次触发就白过了（而它可能正是"卡关补给"这种有时效的机会）
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  const syncsBefore = h.http.countOf('/time/sync')
  const popupsBefore = h.http.countOf('/gift/popup')

  await h.root.afterForeground()

  assert.equal(h.http.countOf('/time/sync'), syncsBefore + 1,
    '回前台要重校时：休眠期间本地时钟可能漂移，而产出倒计时全靠它')
  assert.equal(h.http.countOf('/gift/popup'), popupsBefore + 1,
    '回前台要再问一次礼包弹窗，否则挂后台错过的那次触发永远看不到')
})

test('首屏预拉是并发发出的：第一个面板还扣着时，其余十个已经在路上', async () => {
  // 「首屏可交互」是这批面板全部到齐的时刻，所以它们必须是并发而不是逐个 await 的和。
  // 这条断言只可能对并发实现成立：串行时第一个面板没回来，后面的请求根本不会发出。
  const h = harness()
  const release = h.http.hold('/city/list')

  const started = h.root.start('dev-1', '君')
  for (let i = 0; i < 50 && h.http.calls.length < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  const paths = h.http.calls.map(c => c.path)
  assert.equal(paths.includes('/city/list'), true, '第一个面板得先发出去（并且被扣着）')
  for (const path of ['/army/list', '/hero/list', '/bag/list', '/resource/detail', '/stage/list',
    '/stamina', '/social/summary', '/player/power', '/world/marches', '/quest/list', '/social/reddot']) {
    assert.equal(paths.includes(path), true,
      `第一个面板还卡着时 ${path} 就该已经发出：串行会把这些请求排成一串，`
      + '首屏可交互时间就是它们的和')
  }

  release()
  assert.equal(await started, true, '放行之后启动要正常收尾')
})

test('登录失败就停手：一个面板请求都不发（否则一进游戏被十个 400 糊脸）', async () => {
  const h = harness()
  h.http.bizFailNext = { code: 2002, msg: '设备标识非法', detail: null }

  assert.equal(await h.root.start('bad-device', '君'), false)
  assert.deepEqual(h.http.calls.map(c => c.path), ['/player/init'],
    '登录之外一条都不发')
  assert.equal(h.attached.length, 0)
  assert.deepEqual(h.errors[0], ['session', '设备标识非法'])
  assert.deepEqual(h.blockedLoginMessages, [], '普通登录错误不占用未成年时段提示页')
})

test('15013 登录被拒：下次可玩时刻原样送往屏上，且不拉首屏', async () => {
  const h = harness()
  const next = '当前不在未成年可游玩时段，下次可玩：2026-10-21 20:00'
  h.http.bizFailNext = { code: 15013, msg: next, detail: null }

  assert.equal(await h.root.start('minor-device', '君'), false)
  assert.deepEqual(h.blockedLoginMessages, [next])
  assert.deepEqual(h.http.calls.map(c => c.path), ['/player/init'])
  assert.equal(h.attached.length, 0)
})

test('升级成功：请求带 configId 与幂等键，之后城建列表被重新拉一次', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const before = h.http.countOf('/city/list')

  await h.root.upgradeBuilding('barracks')

  const call = h.http.calls.find(c => c.path === '/city/upgrade')
  assert.notEqual(call, undefined)
  assert.equal(call?.body.configId, 'barracks')
  assert.match(String(call?.body.requestId), /^req-/, '幂等键必须由编排层注入，不给面板漏填的机会')
  assert.equal(h.http.countOf('/city/list'), before + 1, '成功必须重拉列表：客户端不自己改数字')
})

test('首次建造把玩家选中的 gridX/gridY 原样送进 /city/upgrade', async () => {
  const h = harness()
  await h.root.start('dev-1', '测试')
  h.events.length = 0

  await h.root.upgradeBuilding('lumber_camp', 3, 4)
  const call = h.http.calls.find(c => c.path === '/city/upgrade')
  assert.equal(call?.body.gridX, 3)
  assert.equal(call?.body.gridY, 4)
  assert.deepEqual(h.events[0]?.params,
    { buildingId: 'lumber_camp', gridX: '3', gridY: '4' })
})

test('业务失败：只报服务端给的原因，一次都不多拉（刷新会盖掉玩家正在看的提示）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length
  h.http.bizFailNext = { code: 3003, msg: '资源不足', detail: '木材还差 1200' }

  await h.root.upgradeBuilding('barracks')

  assert.equal(h.http.calls.length, total + 1, '只多发这一条写请求，不许顺手重拉列表')
  assert.deepEqual(h.errors.at(-1), ['city', '木材还差 1200'],
    'detail 优先于 msg：玩家要知道差多少，不是听一句「资源不足」')
})

test('业务失败没有 detail 时退回 msg：detail 是「差多少」，msg 只是「哪一类」', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.bizFailNext = { code: 3003, msg: '资源不足', detail: null }

  await h.root.upgradeBuilding('barracks')

  assert.equal(h.errors.at(-1)?.[1], '资源不足')
})

test('生产脱敏仍显示主城所需和当前等级：仅消费公开msg且失败不刷新', async () => {
  const h = harness()
  await h.root.start('dev-city-public-level', '君')
  const total = h.http.calls.length
  const cityReads = h.http.countOf('/city/list')
  const publicMessage = '需要主城 5 级，当前主城 1 级'
  h.http.bizFailNext = { code: 3000, msg: publicMessage, detail: null }

  await h.root.upgradeBuilding('stable', 1, 2)

  assert.deepEqual(h.errors.at(-1), ['city', publicMessage])
  assert.equal(h.http.calls.length, total + 1, '拒绝后仅有这条写请求，不做成功重拉')
  assert.equal(h.http.countOf('/city/list'), cityReads)
})

test('传输抛错时说的是「网络不通」：玩家看到这句会等，看到「操作失败」只会去重试同一件事', async () => {
  const h = harness({ transportFails: true })

  assert.equal(await h.root.start('dev-1', '君'), false)
  assert.equal(h.errors[0]?.[0], 'session')
  assert.match(h.errors[0]?.[1] ?? '', /网络不通/)
})

test('面板读取失败同时是一条埋点：只发给 Console 的话，「某个面板一直是空的」永远查不回来', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0
  h.http.bizFailNext = { code: 2001, msg: '背包还没开', detail: null }

  await h.root.refresh('bag')

  const failed = h.events.find(e => e.name === 'panel_load_failed')
  assert.ok(failed, `必须发一条 panel_load_failed，实际事件=${h.events.map(e => e.name).join('、') || '（一条没有）'}`)
  assert.deepEqual(failed?.params, { panel: 'bag', kind: 'biz', reason: '背包还没开' },
    'panel 与 kind 是分得开的两格：哪个面板、是哪一类失败')
  assert.equal(h.errors.length, 1,
    '埋点不取代给玩家的那句提示 —— 它们是同一个收口点的两半，少一半就是「玩家看不到」或「后台查不到」')
})

test('邮件不在首屏预拉里：点开那一格才拉第一次（多一个并发请求会挤首屏预算）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  assert.equal(h.http.calls.some(c => c.path === '/mail/list'), false,
    '首屏发过 /mail/list 就等于把 3 秒预算分一格给一个玩家未必会打开的面板')

  await h.root.refresh('mail')

  assert.equal(h.http.calls.filter(c => c.path === '/mail/list').length, 1)
  assert.equal(h.attached.includes('mail'), true, '列表必须落到邮件面板')
  assert.equal(h.errors.length, 0)
})

// #2950 打开邮箱与写后刷新可以并发。只有最后一次拉取能更新列表或报告面板错误。
for (const change of ['read', 'claim', 'refresh'] as const) {
  test('邮件并发更新后忽略晚到旧列表 ' + change, async () => {
    const h = harness()
    await h.root.start('mail-order-' + change, '甲')
    const seen: number[][] = []
    h.targets.mail = value => seen.push([value.unreadCount, value.claimedCount])
    const old = ROUTES['/mail/list'] as import('../assets/scripts/net/generated/MailProtocol').MailListResp
    const claimed = change === 'claim'
    h.http.queueResponses('/mail/list', old, {
      mails: old.mails.map(m => ({ ...m, read: true, claimed })), unreadCount: 0, claimedCount: Number(claimed),
    })
    const release = h.http.hold('/mail/list')
    const pending = h.root.refresh('mail')
    assert.equal(h.http.countOf('/mail/list'), 1)
    if (claimed) await h.root.claimAllMail()
    else if (change === 'read') await h.root.readMail('m-1')
    else await h.root.refresh('mail')
    release()
    await pending
    assert.deepEqual(seen, [[0, Number(claimed)]])
    assert.equal(h.http.countOf('/mail/list'), 2)
    assert.equal(h.attached.filter(v => v === 'mailClaimed').length, Number(claimed))
    assert.deepEqual(h.errors, [])
  })
}

test('邮件列表忽略迟到拒绝，当前拒绝照常报告', async () => {
  const h = harness()
  await h.root.start('mail-errors', '甲')
  const release = h.http.hold('/mail/list')
  const pending = h.root.refresh('mail')
  await h.root.refresh('mail')
  h.http.failPaths.add('/mail/list')
  release()
  await pending
  assert.deepEqual(h.errors, [])
  await h.root.refresh('mail')
  assert.equal(h.errors.length, 1)
})

for (const route of ['/mail/list', '/mail/read', '/mail/claimAll']) {
  test('邮件重新登录后忽略旧会话应答 ' + route, async () => {
    const h = harness()
    await h.root.start('mail-session-a', '甲')
    const release = h.http.hold(route)
    const pending = route === '/mail/list' ? h.root.refresh('mail')
      : route === '/mail/read' ? h.root.readMail('m-1') : h.root.claimAllMail()
    assert.equal(h.http.countOf(route), 1)
    h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'mail-session-b' })
    assert.equal(await h.root.start('mail-session-b', '乙'), true)
    h.attached.length = 0
    release()
    await pending
    assert.equal(h.http.countOf('/mail/list'), Number(route === '/mail/list'))
    assert.deepEqual(h.attached.filter(v => v === 'mail' || v === 'mailClaimed'), [])
    assert.deepEqual(h.errors, [])
  })
}

test('邮件领取重试前换号，不带新身份投递旧意图', async () => {
  let resume!: () => void
  let sleeping!: () => void
  const paused = new Promise<void>(resolve => { sleeping = resolve })
  const delay = new Promise<void>(resolve => { resume = resolve })
  const h = harness({ delay: async () => { sleeping(); await delay } })
  await h.root.start('mail-backoff-a', '甲')
  const post = h.http.post.bind(h.http)
  let attempts = 0
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname === '/mail/claimAll' && ++attempts === 1) return { status: 503, bodyText: '' }
    return post(url, body, headers)
  }
  const pending = h.root.claimAllMail()
  await paused
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'mail-backoff-b' })
  assert.equal(await h.root.start('mail-backoff-b', '乙'), true)
  resume()
  await pending
  assert.equal(attempts, 1)
  assert.equal(h.http.countOf('/mail/list'), 0)
  assert.deepEqual(h.errors, [])
})

// B16 #2。领奖后的列表、余额和红点与打开面板时的旧请求可以交错完成。
function activitySnapshot(claimed: boolean): ActivityListResp {
  return {
    activities: [{
      id: 'harvest', name: '丰收', state: claimed ? 'RUNNING' : 'CLAIMABLE',
      progress: 4, goal: 4, claimed, windowEndAt: SERVER_NOW + 60000, windowStartAt: null,
      category: 'EVENT', rewards: null, details: null, automatic: false, processing: false,
    }],
    serverNow: SERVER_NOW + Number(claimed) * 1000, claimableCount: claimed ? 0 : 1,
  }
}

function activityDots(lit: boolean) {
  return {
    nodes: [{ key: 'activity', lit, children: [{ key: 'activity/claimable', lit, children: [] }] }],
    leafCount: 1, serverNow: SERVER_NOW,
  }
}

for (const action of ['claim', 'reopen'] as const) {
  test('活动并发：新列表到达后不再显示旧轮次的可领取按钮 ' + action, async () => {
    const h = harness()
    await h.root.start('activity-order-' + action, '甲')
    const views: unknown[] = []
    h.targets.activity = (data, now) => {
      const view = buildActivityList(data, now)
      views.push([view.rows[0]?.statusText, view.rows[0]?.claimable, view.claimableText, now])
    }
    h.http.queueResponses('/activity/list', activitySnapshot(false), activitySnapshot(true))
    const release = h.http.hold('/activity/list')
    const pending = h.root.refresh('activity')
    if (action === 'claim') await h.root.claimActivity('harvest')
    else await h.root.refresh('activity')
    release()
    await pending
    assert.equal(h.http.countOf('/activity/list'), 2)
    assert.deepEqual(views, [['本轮已领取', false, null, SERVER_NOW + 1000]])
    assert.equal(h.attached.filter(key => key === 'activityClaimed').length, Number(action === 'claim'))
    assert.deepEqual(h.errors, [])
  })
}

test('活动并发：领奖前发出的整树和余额读取不能覆盖新值', async () => {
  const h = harness()
  await h.root.start('activity-dependents', '甲')
  const balances: number[] = []
  h.targets.resources = data => balances.push(data.serverNow)
  h.http.queueResponses('/resource/detail', { resources: [], serverNow: SERVER_NOW },
    { resources: [], serverNow: SERVER_NOW + 1000 })
  h.http.queueResponses('/social/reddot', activityDots(true), activityDots(false))
  const releaseDots = h.http.hold('/social/reddot')
  const releaseBalance = h.http.hold('/resource/detail')
  const first = Promise.all([h.root.refresh('reddot'), h.root.refresh('resources')])
  await h.root.claimActivity('harvest')
  assert.equal(h.reddotTree?.isLit('activity/claimable'), false)
  releaseBalance()
  releaseDots()
  await first
  assert.deepEqual(balances, [SERVER_NOW + 1000])
  assert.equal(h.reddotTree?.isLit('activity/claimable'), false)
  assert.equal(h.reddotTree?.isLit('activity'), false)
  assert.deepEqual(h.errors, [])
})

for (const panel of ['activity', 'reddot'] as const) {
  test('活动并发：旧业务拒绝不报错，当前请求拒绝仍报告 ' + panel, async () => {
    const h = harness()
    await h.root.start('activity-rejection-' + panel, '甲')
    const path = panel === 'activity' ? '/activity/list' : '/social/reddot'
    const release = h.http.hold(path)
    const pending = h.root.refresh(panel)
    await h.root.refresh(panel)
    h.http.failPaths.add(path)
    release()
    await pending
    assert.equal(h.errors.length, 0)
    await h.root.refresh(panel)
    assert.deepEqual(h.errors.map(([key]) => key), [panel])
  })
}

for (const path of ['/activity/list', '/activity/claim', '/social/reddot'] as const) {
  test('活动换号：晚到的应答不得触发回执、报错或补拉 ' + path, async () => {
    const h = harness()
    await h.root.start('activity-owner-a', '甲')
    const release = h.http.hold(path)
    const pending = path === '/activity/claim' ? h.root.claimActivity('harvest')
      : h.root.refresh(path === '/activity/list' ? 'activity' : 'reddot')
    h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'activity-owner-b' })
    assert.equal(await h.root.start('activity-owner-b', '乙'), true)
    const count = h.http.calls.length
    h.attached.length = 0
    release()
    await pending
    assert.deepEqual(h.http.calls.slice(count).map(c => c.path), [])
    assert.deepEqual(h.attached, [])
    assert.deepEqual(h.errors, [])
  })

  test('活动换号：退避时登录后不能以新身份重投 ' + path, async () => {
    let release!: () => void
    let entered!: () => void
    const paused = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const h = harness({ delay: async () => { entered(); await gate } })
    await h.root.start('activity-retry-a', '甲')
    const get = h.http.get.bind(h.http)
    const post = h.http.post.bind(h.http)
    let failed = false
    const interrupt = (url: string) => {
      if (failed || new URL(url).pathname !== path) return false
      failed = true
      return true
    }
    h.http.get = async (url, headers) => interrupt(url) ? { status: 503, bodyText: '' } : get(url, headers)
    h.http.post = async (url, body, headers) => interrupt(url) ? { status: 503, bodyText: '' } : post(url, body, headers)
    const pending = path === '/activity/claim' ? h.root.claimActivity('harvest')
      : h.root.refresh(path === '/activity/list' ? 'activity' : 'reddot')
    await paused
    h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'activity-retry-b' })
    assert.equal(await h.root.start('activity-retry-b', '乙'), true)
    const count = h.http.calls.length
    release()
    await pending
    assert.deepEqual(h.http.calls.slice(count).map(c => c.path), [])
    assert.deepEqual(h.errors, [])
  })
}

test('活动弱网：领奖丢包后同键重试，重复领取被拒仍按服务端状态刷新三处', async () => {
  const signals: string[] = []
  const h = harness({ notifyNetwork: signal => {
    if (signal.path === '/activity/claim') signals.push(signal.kind)
  } })
  await h.root.start('activity-uncertain', '甲')
  h.attached.length = 0
  const post = h.http.post.bind(h.http)
  const bodies: string[] = []
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname === '/activity/claim') {
      bodies.push(body)
      if (bodies.length === 1) throw new Error('连接中断')
    }
    return post(url, body, headers)
  }
  h.http.bizFailNext = { code: 9999, msg: '本轮已领取', detail: null }
  h.http.overrides.set('/activity/list', activitySnapshot(true))
  h.http.overrides.set('/social/reddot', activityDots(false))
  await h.root.claimActivity('harvest')
  assert.equal(bodies.length, 2)
  assert.ok(JSON.parse(bodies[0]!).requestId)
  assert.equal(bodies[0], bodies[1])
  assert.deepEqual(signals, ['retry', 'recovered'])
  assert.deepEqual(h.errors.map(([key]) => key), ['activity'])
  assert.deepEqual(h.attached, ['activity', 'resources', 'reddot'])
  assert.equal(h.lastActivityNow, SERVER_NOW + 1000)
  assert.equal(h.reddotTree?.isLit('activity/claimable'), false)
})

test('活动列表：刷新打 /activity/list，递下去的是响应 + 服务端时刻（剩余时间靠这两个数相减）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  assert.equal(h.http.calls.some(c => c.path === '/activity/list'), false,
    '活动不占首屏：没点开任务那一格之前一次都不许拉（B17 §六）')

  await h.root.refresh('activity')

  assert.equal(h.http.calls.filter(c => c.path === '/activity/list').length, 1)
  assert.equal(h.attached.includes('activity'), true, '列表必须落到面板的活动页')
  assert.equal(h.lastActivityNow, SERVER_NOW,
    '递下去的时刻必须是响应里的 serverNow —— 用本地时钟算剩余时间就是铁律 5 的违规')
  assert.equal(h.errors.length, 0)
})

test('领活动奖励：带 activityId 发一次写请求（含幂等键），成功后重拉列表并把回执单独递一次', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.claimActivity('activity_monster_hunt')

  const claims = h.http.calls.filter(c => c.path === '/activity/claim')
  assert.equal(claims.length, 1, '领一次只发一次请求')
  assert.equal(claims[0]?.body.activityId, 'activity_monster_hunt')
  assert.equal(claims[0]?.body.requestId !== undefined, true, '领取是写操作，必须带幂等键')
  assert.equal(h.http.calls.filter(c => c.path === '/activity/list').length, 1,
    '领完重拉一次列表，那一行才会变成「本轮已领取」')
  assert.deepEqual(h.attached, ['activityClaimed', 'activity', 'resources', 'reddot'],
    '先递领取回执，再刷新列表、金币余额和红点')
  assert.equal(h.events.some(e => e.name === 'activity_claim' && e.params.activityId === 'activity_monster_hunt'),
    true, '领奖要埋点：看板上要能看出哪条活动在发奖')
})

test('签到领取回应失败后仍刷新列表、金币和红点，避免已入账但界面停在可领取', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0
  const before = h.http.calls.length
  h.http.bizFailNext = { code: 1002, msg: '领取回应丢失，请刷新查看', detail: null }

  await h.root.claimActivity('signin_daily')

  const calls = h.http.calls.slice(before)
  assert.equal(calls.filter(c => c.path === '/activity/claim').length, 1)
  assert.equal(calls.filter(c => c.path === '/activity/list').length, 1)
  assert.deepEqual(h.attached, ['activity', 'resources', 'reddot'])
  assert.equal(h.errors.some(e => e[0] === 'activity'), true)
})

test('一键领取：只发 1 次请求（B12 禁止项），成功后重拉列表并把回执单独递一次', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.claimAllMail()

  assert.equal(h.http.calls.filter(c => c.path === '/mail/claimAll').length, 1,
    '50 封邮件发 50 次请求就是那条禁止项')
  assert.equal(h.http.calls.filter(c => c.path === '/mail/list').length, 1,
    '领完重拉一次列表，那几封才会变成「已领取」')
  assert.deepEqual(h.attached, ['mailClaimed', 'mail'],
    '先递回执（玩家要看到领到了什么），再落重拉后的列表')
  const claim = h.http.calls.find(c => c.path === '/mail/claimAll')
  assert.equal(claim?.body.requestId !== undefined, true, '领取是写操作，必须带幂等键')
  assert.equal(claim?.body.mailIds, undefined,
    '请求体里不该出现邮件 id 列表：哪几封可领是服务端状态')
})

test('邮件标已读后补读列表和服务端红点树，不凭当前页推断未读', async () => {
  const h = harness()
  await h.root.start('mail-dot', '君')
  const before = h.http.countOf('/social/reddot')
  h.attached.length = 0
  await h.root.readMail('m-1')
  assert.equal(h.http.countOf('/mail/read'), 1)
  assert.equal(h.http.countOf('/mail/list'), 1)
  assert.equal(h.http.countOf('/social/reddot'), before + 1)
  assert.deepEqual(h.attached.sort(), ['mail', 'reddot'])
})

test('一键领取同键返回 1002 时保留拒绝提示并查回列表，不补造成功回执', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0
  h.attached.length = 0
  h.http.bizFailNext = { code: 1002, msg: '请求重复提交', detail: null }

  await h.root.claimAllMail()

  assert.equal(h.errors.some(e => e[0] === 'mail'), true, '面板名必须是 mail，玩家才知道是哪一格出错')
  const failed = h.events.find(e => e.name === 'panel_load_failed')
  assert.equal(failed?.params.panel, 'mail')
  assert.equal(failed?.params.reason, '请求重复提交')
  assert.equal(h.http.calls.filter(c => c.path === '/mail/list').length, 1)
  assert.deepEqual(h.attached, ['mail'])
  assert.equal(h.http.countOf('/mail/claimAll'), 1)
})

test('领取失败与所有面板一样走同一个收口点：给玩家一句话，并发一条 panel_load_failed', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0
  h.http.bizFailNext = { code: 1003, msg: '缺少请求编号', detail: null }

  await h.root.claimAllMail()

  assert.equal(h.errors.some(e => e[0] === 'mail'), true, '面板名必须是 mail，玩家才知道是哪一格出错')
  const failed = h.events.find(e => e.name === 'panel_load_failed')
  assert.equal(failed?.params.panel, 'mail')
  assert.equal(failed?.params.reason, '缺少请求编号')
  assert.equal(h.http.calls.filter(c => c.path === '/mail/list').length, 0,
    '确定拒绝不重拉列表')
})

for (const path of ['/battle/report', '/world/reports']) {
  for (const nextPlayer of ['B', 'A', null]) {
    test('B12 战报链路退避 ' + path + ' ' + (nextPlayer ?? '原会话'), async () => {
      let lost = false
      let retries = 0
      const h = harness({ delay: async () => {
        if (!lost) return
        retries++
        if (nextPlayer !== null) await offlineLogin(h, nextPlayer, null, [])
      } })
      assert.equal(await offlineLogin(h, 'A', null, []), true)
      const delivered: string[] = []
      h.targets.reports = () => delivered.push('战报')
      h.targets.scoutIntel = () => delivered.push('敌情')
      h.targets.reportReplay = () => delivered.push('详情')
      h.targets.reportReplayFailed = () => delivered.push('失败')
      const get = h.http.get.bind(h.http)
      h.http.get = async (url, headers) => {
        const response = await get(url, headers)
        if (!lost && new URL(url).pathname === path) {
          lost = true
          throw new Error('首次回执丢失')
        }
        return response
      }
      const detail = path === '/battle/report'
      if (detail) await h.root.openReport('r-1')
      else await h.root.refresh('reports')
      assert.equal(retries, 1)
      assert.equal(h.root.playerId, nextPlayer ?? 'A')
      const calls = h.http.calls.filter(c => c.path === path)
      const expected = nextPlayer === null ? ['A', 'A'] : ['A']
      assert.deepEqual(calls.map(c => c.headers['X-Player-Id']), expected)
      if (detail) assert.ok(calls.every(c => c.query.get('reportId') === 'r-1'))
      const current = detail ? ['详情'] : ['战报', '敌情']
      assert.deepEqual(delivered, nextPlayer === null ? current : [])
      assert.deepEqual(h.errors, [])
    })
  }
}

for (const nextPlayer of ['B', 'A']) {
  test('B12 战报链路重登时旧详情和半数已到的列表一起作废 ' + nextPlayer, async () => {
    const h = harness()
    assert.equal(await offlineLogin(h, 'A', null, ['old']), true)
    const delivered: string[] = []
    h.targets.reports = r => delivered.push(r.reports[0]!.reportId)
    h.targets.scoutIntel = () => delivered.push('敌情')
    h.targets.reportReplay = () => delivered.push('回放')
    h.targets.reportReplayFailed = () => delivered.push('失败')
    const releaseScouts = h.http.hold('/world/reports')
    const releaseDetail = h.http.hold('/battle/report')
    const list = h.root.refresh('reports')
    const detail = h.root.openReport('old')
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/battle/reports'), 1)
    assert.equal(await offlineLogin(h, nextPlayer, null, ['new']), true)
    releaseScouts()
    releaseDetail()
    await Promise.all([list, detail])
    assert.deepEqual(delivered, [])
    assert.deepEqual(h.errors, [])
    assert.equal(h.events.some(e => e.name === 'panel_load_failed' && e.params.panel === 'reports'), false)
    await h.root.refresh('reports')
    await h.root.openReport('r-1')
    assert.deepEqual(delivered, ['new', '敌情', '回放'])
  })
}

test('B12 战报链路登录未完成或失败时入口关闭，成功后恢复', async () => {
  const h = harness()
  assert.equal(await offlineLogin(h, 'A', null, []), true)
  const panel: string[] = []
  h.targets.reportsReset = () => panel.push('清空')
  h.targets.reportReplayLoading = () => panel.push('加载')
  const releaseLogin = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const login = offlineLogin(h, 'B', null, [])
  const readReports = async () => {
    await h.root.refresh('reports')
    await h.root.openReport('r-1')
  }
  await readReports()
  releaseLogin()
  assert.equal(await login, false)
  await readReports()
  const requests = () => h.http.calls.filter(c => ['/battle/reports', '/world/reports', '/battle/report'].includes(c.path))
  assert.deepEqual(requests(), [])
  assert.deepEqual(panel, ['清空'])
  h.http.failPaths.delete('/player/init')
  assert.equal(await offlineLogin(h, 'B', null, []), true)
  await readReports()
  assert.deepEqual(requests().map(c => c.headers['X-Player-Id']), ['B', 'B', 'B'])
  assert.deepEqual(panel, ['清空', '清空', '加载'])
})

test('战报列表：refresh 只发一次 GET，回执落到面板（GameApi 那两个方法第一次有了调用方）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.refresh('reports')

  assert.equal(h.http.calls.filter(c => c.path === '/battle/reports').length, 1)
  assert.equal(h.http.calls.filter(c => c.path === '/world/reports').length, 1,
    '敌情与战报是同一块面板的两个页签：一次刷新各拉一次，不多发也不漏发')
  assert.equal(h.attached.includes('reports'), true)
  assert.equal(h.errors.length, 0)
})

test('战报与敌情各按对应列表回包的服务端时刻计算剩余时间', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const timestamps: number[] = []
  h.http.overrides.set('/battle/reports', { reports: [], serverNow: SERVER_NOW + 42000 })
  h.http.overrides.set('/world/reports', { reports: [], serverNow: SERVER_NOW + 43000 })
  h.targets.reports = (_list, now) => timestamps.push(now)
  h.targets.scoutIntel = (_list, now) => timestamps.push(now)
  await h.root.refresh('reports')
  assert.deepEqual(timestamps, [SERVER_NOW + 42000, SERVER_NOW + 43000])
})

test('点开一场：只拉详情，不重拉列表（列表刚拉过，重拉会把玩家正看着的那一屏换掉）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('reports')
  h.http.calls.length = 0
  h.attached.length = 0

  await h.root.openReport('r-1')

  assert.equal(h.http.calls.filter(c => c.path === '/battle/report').length, 1)
  assert.equal(h.http.calls.some(c => c.path === '/battle/reports'), false)
  assert.deepEqual(h.attached, ['reportReplay'], '详情落到回放，而不是又落一次列表')
})

test('战报重进使旧列表和旧详情失效，当前列表晚于聊天详情仍可返回', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0
  const releaseList = h.http.hold('/battle/reports')
  const previousList = h.root.refresh('reports')
  const releaseDetail = h.http.hold('/battle/report')
  const previousDetail = h.root.openReport('old')
  h.root.dismissReport()
  const releaseCurrent = h.http.hold('/world/reports')
  const currentList = h.root.refresh('reports')
  await h.root.openReport('r-1')
  assert.deepEqual(h.attached, ['reportReplay'])
  releaseDetail()
  releaseList()
  await Promise.all([previousList, previousDetail])
  assert.deepEqual(h.attached, ['reportReplay'])
  releaseCurrent()
  await currentList
  assert.deepEqual(h.attached, ['reportReplay', 'reports'])
})

test('同页重选战报刷新列表，正在加载的详情仍然打开', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0
  const release = h.http.hold('/battle/report')
  const detail = h.root.openReport('r-1')
  await h.root.refresh('reports')
  release()
  await detail
  assert.deepEqual(h.attached, ['reports', 'reportReplay'])
})

test('切换到另一场后，上一场迟到的分享回执不覆盖当前提示', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openReport('r-1')
  const release = h.http.hold('/battle/share')
  const share = h.root.shareReport('r-1', 'ALLIANCE')
  await h.root.openReport('r-2')
  release()
  await share
  assert.equal(h.http.countOf('/battle/share'), 1)
  assert.deepEqual(h.lastShareOutcome, ['', false])
})

test('重新进入战报后先前点过的详情晚到，保留新列表', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0
  const release = h.http.hold('/battle/report')
  const previous = h.root.openReport('old')
  h.root.dismissReport()
  await h.root.refresh('reports')
  release()
  await previous
  assert.deepEqual(h.attached, ['reports'])
})

test('切到侦察情报时关闭战报，迟到的失败提示不出现在侦察页', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0
  const release = h.http.hold('/battle/report')
  const detail = h.root.openReport('old')
  h.root.dismissReport()
  h.http.failPaths.add('/battle/report')
  release()
  await detail
  assert.deepEqual(h.attached, [])
  assert.equal(h.errors.some(([panel]) => panel === 'reports'), false)
})

test('详情拉不到：走所有面板同一个收口点（给玩家一句话 + 一条 panel_load_failed）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0
  h.http.bizFailNext = { code: 11003, msg: '战报已过期', detail: null }

  h.attached.length = 0
  await h.root.openReport('r-gone')
  assert.deepEqual(h.attached, ['reportReplayFailed'])

  assert.equal(h.errors.some(e => e[0] === 'reports'), true)
  const failed = h.events.find(e => e.name === 'panel_load_failed')
  assert.equal(failed?.params.panel, 'reports')
  assert.equal(failed?.params.reason, '战报已过期')
})

test('一键收割发的是 buildingId=null，且收割结果先落地再刷新列表', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.collect(null)

  const call = h.http.calls.find(c => c.path === '/city/collect')
  assert.equal(call?.body.buildingId, null,
    '「一键收割」必须是显式的 null，而不是缺字段 —— 缺字段在服务端那是另一种语义')
  assert.deepEqual(h.attached.slice(0, 2), ['cityCollect', 'city'],
    '飘字必须赶在列表重画之前，否则玩家看不到收了多少')
})

test('一键收割四资源正产出进入公共结果提示，短屏不只依赖内城窄提示行', async () => {
  const h = harness()
  await h.root.start('dev-collect-readable', '君')
  h.resetHints()
  h.http.overrides.set('/city/collect', { collected: [], output: [
    { type: 'WOOD', amount: 7 }, { type: 'STONE', amount: 6 },
    { type: 'IRON', amount: 3 }, { type: 'GRAIN', amount: 13 },
  ], serverNow: SERVER_NOW })

  await h.root.collect(null)

  assert.deepEqual(h.hintReceipts, ['补结算产出 木材 +7 · 石料 +6 · 铁矿 +3 · 粮草 +13'])
  assert.equal(h.http.countOf('/city/collect'), 1, '提示不得另发收割请求')
})

test('收割空结果不制造资源到账提示', async () => {
  const h = harness()
  await h.root.start('dev-collect-empty', '君')
  h.resetHints()

  await h.root.collect(null)

  assert.deepEqual(h.hintReceipts, [])
  assert.equal(h.http.countOf('/city/collect'), 1)
})

test('领奖：三选一的 heroChoice 原样进请求体，埋点区分「选完再领」与「直接领」', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.claimQuest('quest_main_01', 'hero_sr_02')

  const claims = h.http.calls.filter(c => c.path === '/quest/claim')
  assert.equal(claims.length, 1)
  assert.equal(claims[0]?.body.questId, 'quest_main_01')
  assert.equal(claims[0]?.body.heroChoice, 'hero_sr_02',
    '选中的武将必须原样进请求体 —— 服务端靠它决定发哪一名')
  assert.deepEqual(h.events.find(e => e.name === 'quest_claim')?.params,
    { questId: 'quest_main_01', needsChoice: 'true', heroId: 'hero_sr_02' })
  assert.deepEqual(h.attached.slice(-5), ['questClaimed', 'hero', 'quest', 'resources', 'reddot'],
    '先递领取回执并重读武将，最终以权威任务、金币和红点收口')
})

test('领奖：没有候选的任务必须带 null 而不是空串（多传或漏传都会被服务端拒）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.claimQuest('quest_side_01', null)

  const claim = h.http.calls.find(c => c.path === '/quest/claim')
  assert.equal(claim?.body.heroChoice, null,
    '无候选就是 null：空串会让服务端把「传了一个空 id」当成选择结果')
  assert.equal(h.events.find(e => e.name === 'quest_claim')?.params.needsChoice, 'false')
})

function battleTrackingHarness() {
  const h = harness()
  h.http.overrides.set('/stage/list', {
    stages: [{ stageId: 's1', unitRestriction: 'NONE', unlocked: true }], stamina: 99, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h1', name: '卫无咎' }],
    lineups: [{ presetIndex: 0, main: 'h1', sub1: null, sub2: null,
      bonus: { commandValue: 120 }, activeBonds: [] }],
    fragments: [], troopCap: 360, troopsInUse: 4, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', {
    ...ROUTES['/army/list'] as object,
    units: [{ unitId: 'unit_infantry_t1', type: 'INFANTRY', name: '步兵', count: 4 }],
    troopCap: 360, troopsInUse: 4,
  })
  return h
}

const lostAttempt = {
  reportId: 'lost-1', defeated: true,
  stars: { cleared: false, noLoss: false, withinRounds: false, total: 0 }, rewards: [],
}

function battleLosses(h: Harness) {
  return h.events.filter(event => event.name === 'battle_lost').map(event => event.params)
}

test('关卡战败只取本次权威结果，历史三星、平局、旧回执与失败请求不能误报', async () => {
  const h = battleTrackingHarness()
  await h.root.start('battle-stage', '甲')
  const challenge = { ...ROUTES['/stage/challenge'] as object, ...lostAttempt,
    starsEarned: 0, newBest: false, staminaCharged: 0 }
  h.http.queueResponses('/stage/challenge',
    { ...challenge, reportId: 'draw', defeated: false },
    { ...challenge, reportId: 'old', defeated: undefined },
    { ...challenge, reportId: 'unknown', defeated: null },
    challenge, challenge)
  for (let index = 0; index < 5; index++) {
    h.root.challenge('s1')
    h.pickLineup(0)
    await settle()
    assert.equal(h.http.countOf('/stage/challenge'), index + 1)
    assert.equal(battleLosses(h).length, index < 3 ? 0 : 1)
  }
  h.http.failPaths.add('/stage/challenge')
  h.root.challenge('s1')
  h.pickLineup(0)
  await settle()
  assert.equal(h.http.countOf('/stage/challenge'), 6)
  assert.deepEqual(battleLosses(h), [{ battleType: 'stage', stageId: 's1', powerRatio: '' }])
  assert.deepEqual(h.lastChallenge, { stageId: 's1', stars: 0 })
  assert.equal(h.http.countOf('/battle/report'), 0)
})

test('关卡战败扫荡按实际逐场结果计数，一次请求允许少做且重复战报只计一次', async () => {
  const h = harness()
  await h.root.start('battle-sweep', '甲')
  const results = [lostAttempt, { ...lostAttempt, reportId: 'draw', defeated: false },
    { ...lostAttempt, reportId: 'win', defeated: false, stars: { cleared: true, total: 1 } },
    { ...lostAttempt, reportId: 'old', defeated: undefined }, { ...lostAttempt, reportId: 'lost-2' }]
  const batch = { ...ROUTES['/stage/sweep'] as object, results, executed: results.length,
    stopReason: 'INSUFFICIENT_STAMINA' }
  h.http.queueResponses('/stage/sweep', batch, batch, { ...batch, results: [], executed: 0 })
  await h.root.sweep('s1', 10)
  assert.equal(h.http.countOf('/stage/sweep'), 1)
  assert.deepEqual(h.lastSweep, { executed: 5, requested: 10, stopReason: 'INSUFFICIENT_STAMINA' })
  const loss = { battleType: 'sweep', stageId: 's1', powerRatio: '' }
  assert.deepEqual(battleLosses(h), [loss, loss])
  await h.root.sweep('s1', 10)
  await h.root.sweep('s1', 10)
  assert.deepEqual(battleLosses(h), [loss, loss])
  assert.equal(h.http.countOf('/battle/report'), 0)
})

test('关卡战败两条回执跨登录到达时都不能写进新会话', async () => {
  const h = battleTrackingHarness()
  await h.root.start('before', '甲')
  h.http.queueResponses('/stage/challenge', { ...ROUTES['/stage/challenge'] as object, ...lostAttempt })
  h.http.queueResponses('/stage/sweep', { ...ROUTES['/stage/sweep'] as object,
    results: [{ ...lostAttempt, reportId: 'late' }], executed: 1 })
  const releaseChallenge = h.http.hold('/stage/challenge')
  const releaseSweep = h.http.hold('/stage/sweep')
  h.root.challenge('s1')
  h.pickLineup(0)
  const sweeping = h.root.sweep('s1', 1)
  await settle()
  assert.equal(h.http.countOf('/stage/challenge'), 1)
  assert.equal(h.http.countOf('/stage/sweep'), 1)
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'OTHER' })
  await h.root.start('after', '乙')
  releaseChallenge()
  releaseSweep()
  await sweeping
  await settle()
  assert.deepEqual(battleLosses(h), [])
  assert.equal(h.attached.includes('challengeResult'), false)
  assert.equal(h.attached.includes('sweepResult'), false)
})

test('×10 扫荡只发一个 count=10 的请求（拆成十个请求，弱网下会只成一半而红点剩一格）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 203 }], serverNow: SERVER_NOW })
  h.http.overrides.set('/stamina', { current: 78, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 192_000,
    boughtToday: 2, buyCostGold: 20, serverNow: SERVER_NOW })
  await h.root.sweep('s1', 10)
  assert.deepEqual(h.lastStamina, { current: 78, cap: 120, gold: 203 })
  assert.equal(h.http.countOf('/stage/list'), 2)

  const sweeps = h.http.calls.filter(c => c.path === '/stage/sweep')
  assert.equal(sweeps.length, 1)
  assert.equal(sweeps[0]?.body.count, 10)
  // 结算必须送到面板，而且要把「客户端请求了几次」一起带过去：
  // 响应里只有 executed=3，不带 requested 就解释不了「我要 10 次为什么只扫了 3 次」
  // —— 视图里那个 `attachSweep` 一直存在，缺的就是这一投递
  assert.deepEqual(h.lastSweep, { executed: 3, requested: 10, stopReason: 'NO_ELIGIBLE_TROOPS' })
})

test('同一登录内资源回读乱序，旧余额不能重新放行体力购买', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  await h.root.start('dev-1', '君')
  const old = holdMigrationRead(h.http, '/resource/detail')
  const first = h.root.refresh('resources')
  await old.waiting
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 0 }] })
  await h.root.refresh('resources')
  old.release()
  await first
  await h.root.buyStamina()
  assert.equal(h.http.countOf('/stamina/buy'), 0)
  await h.root.refresh('stamina')
  assert.equal(h.lastStamina?.gold, 0)
})

test('扫荡结算先失效旧体力与金币，晚到的旧读不覆盖本次余额', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  await h.root.start('dev-1', '君')
  const oldWallet = holdMigrationRead(h.http, '/resource/detail')
  const resources = h.root.refresh('resources')
  await oldWallet.waiting
  const old = holdMigrationRead(h.http, '/stamina')
  const before = h.root.refresh('stamina')
  await old.waiting
  const updates: string[] = []
  h.targets.staminaStatus = status => updates.push(status)
  h.targets.sweepResult = () => updates.push('summary')
  h.http.overrides.set('/stamina', { current: 78, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 192_000,
    boughtToday: 2, buyCostGold: 20, serverNow: SERVER_NOW })
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 203 }] })
  const wallet = holdMigrationRead(h.http, '/resource/detail')
  const sweep = h.root.sweep('s1', 3)
  await wallet.waiting
  const during = updates.slice()
  wallet.release()
  await sweep
  old.release()
  oldWallet.release()
  await Promise.all([before, resources])
  assert.deepEqual(during, ['refreshing', 'summary'])
  assert.deepEqual(h.lastStamina, { current: 78, cap: 120, gold: 203 })
  await h.root.refresh('stamina')
  assert.deepEqual(h.lastStamina, { current: 78, cap: 120, gold: 203 })
})

test('结算后读金币失败不复用旧余额，读体力失败不允许用旧体力买入，恢复后可重试', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  await h.root.start('dev-1', '君')
  const updates: string[] = []
  h.targets.staminaStatus = status => updates.push(status)
  h.http.failPaths.add('/resource/detail')
  await h.root.sweep('s1', 3)
  assert.equal(h.lastStamina?.gold, null)
  h.http.failPaths.delete('/resource/detail')
  h.http.failPaths.add('/stamina')
  await h.root.sweep('s1', 3)
  assert.deepEqual(updates, ['refreshing', 'refreshing', 'failed'])
  await h.root.buyStamina()
  assert.equal(h.http.countOf('/stamina/buy'), 0)
  h.http.failPaths.delete('/stamina')
  await h.root.refresh('stamina')
  await h.root.buyStamina()
  assert.equal(h.http.countOf('/stamina/buy'), 1)
})

test('主城详情按最新体力购买，连按只扣一次，回执只更新仍可见的详情', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  h.http.queueResponses('/stamina', { current: 120, cap: 120, nextPointAt: null, boughtToday: 1,
    recoverPerHour: 5, buyCostGold: 20, serverNow: SERVER_NOW })
  await h.root.start('dev-1', '君')
  const views: string[] = []
  const receipts: string[] = []
  h.targets.staminaDetail = (view, receipt) => {
    if (receipt) receipts.push(receipt)
    views.push([view.titleText, view.buyEnabled, !!receipt].join('/'))
  }
  await h.root.openStaminaDetail()
  assert.equal(views[0], '体力 84/120/true/false')
  h.http.overrides.set('/stamina', { current: 104, cap: 120, nextPointAt: SERVER_NOW + 192_000,
    boughtToday: 3, recoverPerHour: 5, buyCostGold: 40, serverNow: SERVER_NOW })
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 30 }] })
  await Promise.all([h.root.buyStamina('city'), h.root.buyStamina('city')])
  assert.equal(h.http.countOf('/stamina/buy'), 1)
  assert.equal(h.lastStaminaBought, null)
  assert.equal(views[views.length - 1], '体力 104/120/false/true')
  assert.equal(receipts[0], '到账 20 体力 · 扣 20 金币')
  await h.root.openStaminaDetail()
  assert.equal(views[views.length - 1], '体力 104/120/false/false')
})

test('B09 日限额：主城买体力 1004 的公开消息送入当前体力详情，保留原余额', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  await h.root.start('dev-1', '君')
  const views: Array<[string, string | undefined]> = []
  h.targets.staminaDetail = (view, receipt) => views.push([view.titleText, receipt])
  await h.root.openStaminaDetail()
  const msg = '今日体力购买次数已用完（10 次），今日北京时间 04:00 重置'
  h.http.bizFailNext = { code: 1004, msg, detail: null }
  await h.root.buyStamina('city')
  assert.equal(h.http.countOf('/stamina/buy'), 1)
  assert.deepEqual(h.errors.slice(-1), [['city', msg]])
  assert.equal(h.lastStaminaBought, null)
  assert.deepEqual(views, [['体力 84/120', undefined], ['体力 84/120', msg]])
})

test('B09 日限额：关卡买体力与城建广告加速的 1004 各投到发起面板', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  await h.root.start('dev-1', '君')
  h.targets.staminaDetail = () => assert.fail('这两个入口没有打开体力详情')
  const purchase = '今日体力购买次数已用完（10 次），明日北京时间 04:00 重置'
  const speed = '广告加速今日已达上限 5 次，今日北京时间 04:00 重置'
  h.http.bizFailNext = { code: 1004, msg: purchase, detail: null }
  await h.root.buyStamina()
  h.http.bizFailNext = { code: 1004, msg: speed, detail: null }
  await h.root.speedUpBuilding('building-1', 'AD')
  assert.equal(h.http.countOf('/stamina/buy'), 1)
  assert.equal(h.http.countOf('/city/speedUp'), 1)
  assert.deepEqual(h.errors.slice(-2), [['stage', purchase], ['city', speed]])
})

test('买体力：一次请求、回执照服务端说的念、买完重拉那三份账', async () => {
  const h = harness()
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }], serverNow: SERVER_NOW })
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 180 }], serverNow: SERVER_NOW })
  await h.root.buyStamina()
  assert.equal(h.lastStamina?.gold, 180, '体力条要显示扣款后读回的金币')

  const buys = h.http.calls.filter(c => c.path === '/stamina/buy')
  assert.equal(buys.length, 1)
  assert.equal(buys[0]?.body.times, 1)
  assert.ok(typeof buys[0]?.body.requestId === 'string' && buys[0].body.requestId.length > 0,
    '扣金币的写口没有幂等键 = 允许重放刷体力')
  // 到账与扣币都取响应里的数，客户端不自己算
  assert.deepEqual(h.lastStaminaBought, { granted: 20, costGold: 20 })
  // 买完的体力与金币都必须重拉：不重拉的话面板停在买之前的余额上，玩家以为没扣
  assert.equal(h.http.countOf('/stamina'), 2, '买完要重读 `/stamina`')
  assert.equal(h.http.calls.filter(c => c.path === '/resource/detail').length, 2,
    '买完要重读资源明细（金币余额）')
})

test('体力已满时点买：一个请求都不发，并把「白扣金币」说在按下去之前', async () => {
  const h = harness()
  h.http.overrides.set('/stamina', {
    current: 120, cap: 120, recoverPerHour: 5, nextPointAt: null,
    boughtToday: 1, buyCostGold: 20, serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length

  await h.root.buyStamina()

  assert.equal(h.http.calls.length, total, '满了就不该发出这一按的请求')
  assert.match(h.errors.map(e => e[1]).join('\n'), /白扣金币/)
})

test('今日买满（价格下发 0）：同样不发请求，说的是今日上限', async () => {
  const h = harness()
  h.http.overrides.set('/stamina', {
    current: 40, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 60_000,
    boughtToday: 5, buyCostGold: 0, serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length

  await h.root.buyStamina()

  assert.equal(h.http.calls.length, total)
  assert.match(h.errors.map(e => e[1]).join('\n'), /今日购买次数已达上限/)
})

test('买体力是一条埋点：付费点没有漏斗就没人知道它卡在哪一步', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.buyStamina()

  assert.deepEqual(h.events.filter(e => e.name === 'stamina_buy'),
    [{ name: 'stamina_buy', params: { priceGold: '20' } }])
})

test('信息不足的动作不发请求，只说清缺什么（替玩家挑阵容消耗的是他的兵和体力，且不会报错）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length

  h.root.challenge('s1')
  await h.root.useItem('item_speedup', true)

  assert.equal(h.http.calls.length, total, '两个动作都不该发出请求')
  assert.equal(h.errors.length, 2, '两个动作各一条说明；首屏的降级提示是另一条用例的桩造的，不在这里')
// 按内容找而不是按下标：首屏可能再插进别面板的降级提示，下标不是契约
  const messages = h.errors.map(e => e[1]).join('\n')
  assert.match(messages, /阵容/)
  assert.match(messages, /目标/)
  // 「出售」那条断言随 B24 裁决④ 撤掉：出售整条撤下（连表列都删了），不再有点了被拒这条通路
})

test('加速道具先展示真实队列，选中建筑后才带 targetId 发请求', async () => {
  const h = harness()
  h.http.overrides.set('/city/list', {
    buildings: [
      { id: 'b1', configId: 'main_city', level: 2, gridX: 3, gridY: 3,
        status: 'UPGRADING', finishAt: SERVER_NOW + 60_000, remainingSeconds: 60,
        progress: 5000, startedAt: SERVER_NOW - 60_000, totalSeconds: 120, helpCount: 0 },
    ],
    buildOptions: [],
    queues: { used: 1, available: 2, max: 3 },
    resources: {},
    serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '测试')

  await h.root.useItem('item_speedup', true)
  assert.equal(h.http.countOf('/item/use'), 0, '选目标之前不能先扣道具')
  assert.deepEqual(h.speedupOptions.map(option => option.targetId), ['b1'])

  h.pickSpeedup('b1')
  await new Promise(resolve => setTimeout(resolve, 0))
  const call = h.http.calls.find(c => c.path === '/item/use')
  assert.equal(call?.body.targetId, 'b1')
  assert.deepEqual(h.attached.slice(-5), ['bag', 'city', 'army', 'resources', 'reddot'])
})

async function stageAccountHarness(delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h1', name: '卫无咎' }],
    lineups: [{ presetIndex: 0, main: 'h1', sub1: null, sub2: null,
      bonus: { commandValue: 120 }, activeBonds: [] }],
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }] })
  assert.equal(await h.root.start('stage-a', '甲'), true)
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as object), playerId: 'stage-b' })
  return h
}

for (const count of [1, 10]) {
  test('B09 扫荡连点：×' + count + ' 在途只提交和埋点一次，结算后允许再扫', async () => {
    const h = await stageAccountHarness()
    const release = h.http.hold('/stage/sweep')
    const first = h.root.sweep('s1', count)
    const repeat = h.root.sweep('s1', count)
    release()
    await Promise.all([first, repeat])
    assert.equal(h.http.countOf('/stage/sweep'), 1)
    assert.equal(h.events.filter(e => e.name === 'battle_start' && e.params.battleType === 'sweep').length, 1)
    assert.equal(h.attached.filter(key => key === 'sweepResult').length, 1)
    await h.root.sweep('s1', count)
    const calls = h.http.calls.filter(call => call.path === '/stage/sweep')
    assert.equal(calls.length, 2)
    assert.equal(new Set(calls.map(call => call.body.requestId)).size, 2)
  })
}

test('B09 扫荡连点：不同关卡、不同次数和挑战仍可并行', async () => {
  const h = await stageAccountHarness()
  const release = h.http.hold('/stage/sweep')
  const first = h.root.sweep('s1', 10)
  const once = h.root.sweep('s1', 1)
  const other = h.root.sweep('s2', 10)
  h.root.challenge('s1')
  h.pickLineup(0)
  const requests = h.http.calls.filter(call => call.path === '/stage/sweep')
  const challenges = h.http.countOf('/stage/challenge')
  release()
  await Promise.all([first, once, other])
  await settle()
  assert.deepEqual(requests.map(({ body }) => [body.stageId, body.count]), [['s1', 10], ['s1', 1], ['s2', 10]])
  assert.equal(challenges, 1)
  assert.equal(h.attached.filter(key => key === 'sweepResult').length, 3)
  assert.ok(h.attached.includes('challengeResult'))
})

test('B09 扫荡连点：旧号迟到不解开新号的同关同次数请求', async () => {
  const h = await stageAccountHarness()
  const releaseOld = h.http.hold('/stage/sweep')
  const old = h.root.sweep('s1', 10)
  assert.equal(await h.root.start('stage-b', '乙'), true)
  const releaseNew = h.http.hold('/stage/sweep')
  const current = h.root.sweep('s1', 10)
  releaseOld()
  await old
  assert.equal(h.http.countOf('/stage/sweep'), 2)
  assert.ok(!h.attached.includes('sweepResult'))
  const repeat = h.root.sweep('s1', 10)
  releaseNew()
  await Promise.all([current, repeat])
  assert.equal(h.http.countOf('/stage/sweep'), 2)
  assert.equal(h.attached.filter(key => key === 'sweepResult').length, 1)
})

test('B09 扫荡连点：业务失败后可手动重试，使用新请求号', async () => {
  const h = await stageAccountHarness()
  h.http.bizFailNext = { code: 1004, msg: '次数已用完', detail: null }
  await Promise.all([h.root.sweep('s1', 10), h.root.sweep('s1', 10)])
  assert.equal(h.http.countOf('/stage/sweep'), 1)
  assert.equal(h.errors.length, 1)
  assert.equal(h.lastSweep, null)
  await h.root.sweep('s1', 10)
  const calls = h.http.calls.filter(call => call.path === '/stage/sweep')
  assert.equal(calls.length, 2)
  assert.equal(new Set(calls.map(call => call.body.requestId)).size, 2)
  assert.ok(h.attached.includes('sweepResult'))
})

test('B09 扫荡连点：断网退避内的重复点击不另开请求，原请求仍按同键重投', async () => {
  let repeat: Promise<void> | undefined
  const h = await stageAccountHarness(async () => { repeat ??= h.root.sweep('s1', 10) })
  const post = h.http.post.bind(h.http)
  h.http.post = async (url, body, headers) => {
    const response = await post(url, body, headers)
    if (new URL(url).pathname === '/stage/sweep' && h.http.countOf('/stage/sweep') === 1) {
      throw new Error('首次请求失联')
    }
    return response
  }
  await h.root.sweep('s1', 10)
  assert.ok(repeat)
  await repeat
  const calls = h.http.calls.filter(call => call.path === '/stage/sweep')
  assert.equal(calls.length, 2)
  assert.equal(new Set(calls.map(call => call.body.requestId)).size, 1)
  assert.equal(h.attached.filter(key => key === 'sweepResult').length, 1)
})

const sweepDuplicate = { code: 1002, msg: '请求重复提交', detail: 'requestId=req-previous' }

for (const duplicate of [true, false]) {
  test('B09 扫荡查回：' + (duplicate ? '同键重投收到 1002' : '网络退避耗尽') + ' 只读核对，不推断战果', async () => {
    const h = await stageAccountHarness()
    h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 244 }] })
    h.http.overrides.set('/stamina', { ...ROUTES['/stamina'] as object, current: 89, cap: 120 })
    const post = h.http.post.bind(h.http)
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname !== '/stage/sweep') return post(url, body, headers)
      if (duplicate && h.http.countOf('/stage/sweep') > 0) {
        h.http.bizFailNext = sweepDuplicate
        return post(url, body, headers)
      }
      await post(url, body, headers)
      throw new Error('丢失回执 req-previous')
    }
    const start = h.http.calls.length
    await h.root.sweep('s1', 10)
    const calls = h.http.calls.slice(start)
    const writes = calls.filter(call => call.method === 'POST')
    assert.ok(writes.length >= 2)
    assert.equal(new Set(writes.map(call => call.body.requestId)).size, 1)
    assert.deepEqual(calls.filter(call => call.method === 'GET').map(call => call.path),
      ['/resource/detail', '/stamina', '/stage/list', '/army/list'])
    assert.deepEqual(h.lastStamina, { current: 89, cap: 120, gold: 244 })
    assert.equal(h.lastSweep, null)
    assert.deepEqual(battleLosses(h), [])
    const message = h.errors.find(([panel]) => panel === 'stage')?.[1] ?? ''
    assert.match(message, /扫荡结果.*确认/)
    assert.doesNotMatch(message, /requestId|req-|重复提交|扫荡全胜|实际扫荡/)
    assert.equal(h.events.find(event => event.name === 'panel_load_failed')?.params.reason, message)
  })
}

test('B09 扫荡查回：读取失败不复用旧体力、兵力和阵容，恢复后可以刷新', async () => {
  const h = await stageAccountHarness()
  const statuses: string[] = []
  h.targets.staminaStatus = value => statuses.push(value)
  h.http.failPaths.add('/stamina')
  h.http.failPaths.add('/army/list')
  h.http.bizFailNext = sweepDuplicate
  await h.root.sweep('s1', 10)
  assert.deepEqual(statuses, ['refreshing', 'failed'])
  assert.equal(h.http.countOf('/stage/list'), 2)
  assert.equal(h.http.countOf('/army/list'), 2)
  assert.doesNotMatch(h.errors.map(([, text]) => text).join(' '), /已刷新|requestId|req-/)
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 0)
  await h.root.buyStamina()
  assert.equal(h.http.countOf('/stamina/buy'), 0)
  h.http.failPaths.clear()
  await h.root.refresh('stamina', 'army')
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 1)
})

test('B09 扫荡查回：读余额时换号，不向新账号交付旧读、旧错误或继续查回', async () => {
  const h = await stageAccountHarness()
  const release = h.http.hold('/resource/detail')
  const before = h.http.countOf('/resource/detail')
  h.http.bizFailNext = sweepDuplicate
  const pending = h.root.sweep('s1', 10)
  await settle()
  try {
    assert.equal(h.http.countOf('/resource/detail'), before + 1)
    assert.equal(await h.root.start('stage-b', '乙'), true)
    const current = [h.http.calls.length, h.errors.length, h.attached.length]
    release()
    await pending
    assert.deepEqual([h.http.calls.length, h.errors.length, h.attached.length], current)
  } finally { release() }
})

test('B09 扫荡查回：战前发出的兵力晚到不覆盖战后快照', async () => {
  const h = await stageAccountHarness()
  const troops: number[] = []
  h.targets.army = army => troops.push(army.units[0]!.count)
  const held = holdMigrationRead(h.http, '/army/list')
  const old = h.root.refresh('army')
  await held.waiting
  h.http.overrides.set('/army/list', returnedInfantry(42))
  h.http.bizFailNext = sweepDuplicate
  await h.root.sweep('s1', 10)
  held.release()
  await old
  assert.deepEqual(troops, [42])
})

test('B09 扫荡查回：明确的业务拒绝只显示原原因', async () => {
  const h = await stageAccountHarness()
  h.http.bizFailNext = { code: 1004, msg: '次数已用完', detail: null }
  const before = h.http.calls.length
  await h.root.sweep('s1', 10)
  assert.deepEqual(h.http.calls.slice(before).map(call => call.path), ['/stage/sweep'])
  assert.deepEqual(h.errors, [['stage', '次数已用完']])
})

test('B09 扫荡查回：金币未返回时四种战前慢读均作废，不能用旧阵容、旧体力或连点再扣', async () => {
  const h = await stageAccountHarness()
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 1)
  const holds = ['/resource/detail', '/stamina', '/stage/list', '/army/list']
    .map(path => holdMigrationRead(h.http, path))
  const old = (['resources', 'stamina', 'stage', 'army'] as const).map(key => h.root.refresh(key))
  await Promise.all(holds.map(gate => gate.waiting))

  const updates: string[] = []
  h.targets.resources = r => updates.push('金币' + r.resources[0]?.current)
  h.targets.stamina = s => updates.push('体力' + s.current)
  h.targets.stage = s => updates.push('关卡' + s.stages[0]?.stageId)
  h.targets.army = a => updates.push('兵力' + a.units[0]?.count)
  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 244 }] })
  h.http.overrides.set('/stamina', { ...ROUTES['/stamina'] as object, current: 89 })
  h.http.overrides.set('/stage/list', { stages: [{ stageId: 's2', unitRestriction: 'NONE' }] })
  h.http.overrides.set('/army/list', returnedInfantry(42))
  const reads = h.http.countOf('/resource/detail')
  const wallet = holdMigrationRead(h.http, '/resource/detail')
  h.http.bizFailNext = sweepDuplicate
  const pending = h.root.sweep('s1', 10)
  try {
    await Promise.race([wallet.waiting, pending])
    assert.equal(h.http.countOf('/resource/detail'), reads + 1)
    holds.forEach(gate => gate.release())
    await Promise.all(old)
    assert.deepEqual(updates, [])
    h.pickLineup(0)
    h.root.challenge('s1')
    await h.root.buyStamina()
    await h.root.sweep('s1', 10)
    await settle()
    assert.equal(h.http.countOf('/stage/sweep'), 1)
    assert.equal(h.http.countOf('/stage/challenge'), 0)
    assert.equal(h.http.countOf('/stamina/buy'), 0)
  } finally {
    holds.forEach(gate => gate.release())
    wallet.release()
    await pending
  }
  assert.deepEqual(updates, ['金币244', '体力89', '关卡s2', '兵力42'])
  assert.equal(h.lastSweep, null)
})

async function stageAccountAction(h: Harness, path: string): Promise<void> {
  if (path === '/stage/sweep') return h.root.sweep('s1', 10)
  if (path === '/stamina/buy') return h.root.buyStamina('city')
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 1)
  h.pickLineup(0)
  // 阵容选择回调不返回 Promise。等当前轮的仿传输及其微任务全部排空。
  await new Promise<void>(resolve => setImmediate(resolve))
}

for (const path of ['/stage/challenge', '/stage/sweep', '/stamina/buy']) {
  test('B09 账户：' + path + ' 旧响应不向新号报错、结算或重读', async () => {
    const h = await stageAccountHarness()
    const release = h.http.hold(path)
    const old = stageAccountAction(h, path)
    assert.equal(h.http.countOf(path), 1)
    await h.root.start('stage-b', '乙')
    assert.equal(h.root.playerId, 'stage-b')
    const calls = h.http.calls.length
    const attached = h.attached.slice()
    const errors = h.errors.slice()
    release()
    await old
    assert.deepEqual(h.errors, errors)
    assert.deepEqual(h.attached, attached)
    assert.equal(h.http.calls.length, calls)
  })

  test('B09 账户：' + path + ' 退避期间重登，登录响应未到即停止重投', async () => {
    let login: Promise<boolean> | undefined
    const h = await stageAccountHarness(async () => { login ??= h.root.start('stage-b', '乙') })
    const release = h.http.hold('/player/init')
    const post = h.http.post.bind(h.http)
    let attempts = 0
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname === path && ++attempts === 1) throw new Error('首次请求失联')
      return post(url, body, headers)
    }
    try {
      await stageAccountAction(h, path)
      assert.ok(login)
      assert.notEqual(h.root.playerId, 'stage-b')
      assert.equal(attempts, 1)
      assert.deepEqual(h.errors, [])
    } finally { release(); await login }
  })
}

test('B09 账户：换号前打开的阵容选择不能替新号出战', async () => {
  const h = await stageAccountHarness()
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 1)
  await h.root.start('stage-b', '乙')
  h.pickLineup(0)
  assert.equal(h.http.countOf('/stage/challenge'), 0)
  await stageAccountAction(h, '/stage/challenge')
  assert.equal(h.http.countOf('/stage/challenge'), 1)
  assert.equal(h.lastChallenge?.stageId, 's1')
})

test('B09 账户：换号后兵力读取失败，旧兵力不能搭配新号英雄', async () => {
  const h = await stageAccountHarness()
  h.http.failPaths.add('/army/list')
  await h.root.start('stage-b', '乙')
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 0)
})

for (const state of ['等待', '失败']) {
  test('B09 账户：换号登录' + state + '时禁用旧界面的挑战、扫荡、体力购买和重试', async () => {
    const h = await stageAccountHarness()
    const release = h.http.hold('/player/init')
    if (state === '失败') h.http.failPaths.add('/player/init')
    const login = h.root.start('stage-b', '乙')
    if (state === '失败') { release(); assert.equal(await login, false) }
    const count = h.http.calls.length
    const errors = h.errors.slice()
    const events = h.events.slice()
    try {
      h.root.challenge('s1')
      await h.root.sweep('s1', 1)
      await h.root.refresh('resources', 'stamina')
      await h.root.openStaminaDetail()
      await h.root.buyStamina('city')
      await h.root.buyStamina()
      assert.deepEqual(h.http.calls.slice(count).map(call => call.path), [])
      assert.deepEqual(h.errors, errors)
      assert.deepEqual(h.events, events)
    } finally { release(); await login }
  })
}

for (const path of ['/resource/detail', '/stage/list']) {
  test('B09 账户：扫荡后 ' + path + ' 回读期间换号，不继续旧刷新链', async () => {
    const h = await stageAccountHarness()
    const gate = holdMigrationRead(h.http, path)
    const sweep = h.root.sweep('s1', 3)
    await gate.waiting
    await h.root.start('stage-b', '乙')
    const count = h.http.calls.length
    const errors = h.errors.slice()
    gate.release()
    await sweep
    assert.deepEqual(h.http.calls.slice(count).map(call => call.path), [])
    assert.deepEqual(h.errors, errors)
  })
}

test('B09 账户：体力重试在金币读取时换号，不再发旧体力请求', async () => {
  const h = await stageAccountHarness()
  const gate = holdMigrationRead(h.http, '/resource/detail')
  const retry = h.root.refresh('resources', 'stamina')
  await gate.waiting
  await h.root.start('stage-b', '乙')
  const count = h.http.countOf('/stamina')
  gate.release()
  await retry
  assert.equal(h.http.countOf('/stamina'), count)
})

test('B09 账户：关卡读取退避期间换号，旧 GET 停止重试', async () => {
  let login: Promise<boolean> | undefined
  const h = await stageAccountHarness(async () => { login ??= h.root.start('stage-b', '乙') })
  const release = h.http.hold('/player/init')
  const get = h.http.get.bind(h.http)
  let attempts = 0
  h.http.get = async (url, headers) => {
    if (new URL(url).pathname === '/stage/list' && ++attempts === 1) throw new Error('关卡读取失联')
    return get(url, headers)
  }
  try {
    await h.root.refresh('stage')
    assert.ok(login)
    assert.equal(attempts, 1)
    assert.deepEqual(h.errors, [])
  } finally { release(); await login }
})

test('挑战先展示已编成阵容，选中后才把英雄与全部可用兵力送进请求', async () => {
  const h = harness()
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h1', name: '卫无咎' }, { heroId: 'h2', name: '沈砚秋' }],
    lineups: [{
      presetIndex: 0, main: 'h1', sub1: 'h2', sub2: null,
      bonus: { commandValue: 120 }, activeBonds: [],
    }],
    fragments: [], troopCap: 360, troopsInUse: 125, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', {
    units: [
      { unitId: 'unit_infantry_t1', name: '步兵', type: 'INFANTRY', count: 100 },
      { unitId: 'unit_archer_t1', name: '弓兵', type: 'ARCHER', count: 25 },
    ],
    troopCap: 360, troopsInUse: 125, trainingInUse: 0, queueSlots: 0, queueSlotsMax: 2,
    hospital: {}, serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '测试')

  h.root.challenge('s1')
  assert.equal(h.http.countOf('/stage/challenge'), 0, '选阵容之前不能消耗体力与兵力')
  assert.equal(h.lineupOptions.length, 1)

  h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 203 }], serverNow: SERVER_NOW })
  h.http.overrides.set('/stamina', { current: 78, cap: 120, recoverPerHour: 5, nextPointAt: SERVER_NOW + 192_000,
    boughtToday: 2, buyCostGold: 20, serverNow: SERVER_NOW })
  h.pickLineup(0)
  await new Promise(resolve => setTimeout(resolve, 0))
  const call = h.http.calls.find(c => c.path === '/stage/challenge')
  assert.deepEqual(call?.body.heroes, ['h1', 'h2'])
  assert.deepEqual(call?.body.units, [
    { unitId: 'unit_infantry_t1', count: 100 },
    { unitId: 'unit_archer_t1', count: 25 },
  ])
  assert.deepEqual(h.lastStamina, { current: 78, cap: 120, gold: 203 })
  // 挑战回执先到，体力条需要刷新后的钱包余额。
  assert.deepEqual(h.lastChallenge, { stageId: 's1', stars: 3 })
  assert.deepEqual(h.attached.slice(-6), ['challengeResult', 'resources', 'stamina', 'stage', 'army', 'hero'])
})

function stageChallengeFixture() {
  const h = harness()
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h1', name: '卫无咎' }],
    lineups: [{ presetIndex: 0, main: 'h1', sub1: null, sub2: null,
      bonus: { commandValue: 120 }, activeBonds: [] }],
    fragments: [], troopCap: 360, troopsInUse: 331, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', {
    units: [
      { unitId: 'horse1', type: 'CAVALRY', count: 61, wounded: 5, training: 8 },
      { unitId: 'horse2', type: 'CAVALRY', count: 31, unlocked: false },
      { unitId: 'foot', type: 'INFANTRY', count: 239 },
    ],
    troopCap: 360, troopsInUse: 331, trainingInUse: 8, queueSlots: 0, queueSlotsMax: 2,
    hospital: {}, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/stage/list', {
    stages: [{ stageId: 's0', unitRestriction: 'NONE' }, { stageId: 's1', unitRestriction: 'CAVALRY_ONLY' }],
    stamina: 99, serverNow: SERVER_NOW,
  })
  return h
}

test('关卡副一空位不能把副二移到第一副将位，确认框和请求保留原站位', async () => {
  const h = stageChallengeFixture()
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h1', name: '卫无咎' }, { heroId: 'h3', name: '周平' }],
    lineups: [{ presetIndex: 0, main: 'h1', sub1: null, sub2: 'h3',
      bonus: { commandValue: 120 }, activeBonds: [] }],
    serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '测试')
  h.root.challenge('s1')
  assert.match(h.lineupOptions[0]?.detail ?? '', /^卫无咎 \/ 空位 \/ 周平 /)
  assert.equal(h.http.countOf('/stage/challenge'), 0)
  h.pickLineup(0)
  await new Promise(resolve => setImmediate(resolve))
  const post = h.http.calls.find(call => call.path === '/stage/challenge')
  assert.deepEqual(post?.body.heroes, ['h1', '', 'h3'])
  assert.deepEqual(h.lineupOptions[0]?.heroes, post?.body.heroes)
})

test('限兵关卡按关卡 ID 筛选各阶现役兵力，展示和确认请求一致且只能确认一次', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  h.root.challenge('s1')
  const expected = [{ unitId: 'horse1', count: 61 }, { unitId: 'horse2', count: 31 }]
  assert.equal(h.http.countOf('/stage/challenge'), 0)
  assert.equal(h.lineupOptions[0]?.detail, '卫无咎 / 空位 / 空位 · 兵力 92 · 统帅 120')
  assert.deepEqual(h.lineupOptions[0]?.units, expected)
  h.pickLineup(0)
  h.pickLineup(0)
  await new Promise(resolve => setImmediate(resolve))
  const posts = h.http.calls.filter(c => c.path === '/stage/challenge')
  assert.equal(posts.length, 1)
  assert.equal(posts[0]?.body.stageId, 's1')
  assert.deepEqual(posts[0]?.body.units, expected)
})

test('限兵关卡没有可出战骑兵时提示限制，伤兵和在训兵不能填数', async () => {
  const h = stageChallengeFixture()
  h.http.overrides.set('/army/list', { units: [
    { unitId: 'horse', type: 'CAVALRY', count: 0, wounded: 9, training: 17 },
    { unitId: 'unit_cavalry_t1', type: 'INFANTRY', count: 40 },
  ] })
  await h.root.start('dev-1', '测试')
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 0)
  assert.equal(h.http.countOf('/stage/challenge'), 0)
  assert.match(h.errors.at(-1)?.[1] ?? '', /仅限骑兵/)
})

test('限兵关卡缺列表、缺目标或限制未知时说明原因，不能退回全军出战', async () => {
  for (const list of [{}, { stages: [] }, { stages: [{ stageId: 's1', unitRestriction: 'FUTURE' }] }]) {
    const h = stageChallengeFixture()
    h.http.overrides.set('/stage/list', list)
    await h.root.start('dev-1', '测试')
    h.root.challenge('s1')
    assert.equal(h.lineupOptions.length, 0)
    assert.equal(h.http.countOf('/stage/challenge'), 0)
    assert.match(h.errors.at(-1)?.[1] ?? '', /关卡|未知出战限制/)
    assert.doesNotMatch(h.errors.at(-1)?.[1] ?? '', /FUTURE/)
  }
})

test('限兵关卡刷新关卡、兵力、阵容或重新登录后，旧选择均不能提交', async () => {
  for (const key of ['stage', 'army', 'hero', 'login'] as const) {
    const h = stageChallengeFixture()
    await h.root.start('dev-1', '测试')
    h.root.challenge('s1')
    assert.equal(h.lineupOptions.length, 1)
    if (key === 'login') await h.root.start('dev-2', '换号')
    else await h.root.refresh(key)
    h.pickLineup(0)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/stage/challenge'), 0, key)
  }
})

test('关卡列表拒绝时只展示玩家不存在，不显示存档诊断里的玩家标识，也不重试', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  const count = h.http.countOf('/stage/list')
  h.http.bizFailNext = { code: 2000, msg: '玩家不存在', detail: '存档不存在：synthetic-stage-id' }
  await h.root.refresh('stage')
  assert.equal(h.http.countOf('/stage/list'), count + 1)
  assert.deepEqual(h.errors.at(-1), ['stage', '玩家不存在'])
})

test('限兵关卡列表旧响应迟到时沿用新限制，最新刷新失败后阻止出战', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  h.http.queueResponses('/stage/list',
    { stages: [{ stageId: 's1', unitRestriction: 'NONE' }] },
    { stages: [{ stageId: 's1', unitRestriction: 'CAVALRY_ONLY' }] })
  const release = h.http.hold('/stage/list')
  const earlier = h.root.refresh('stage')
  await h.root.refresh('stage')
  release()
  await earlier
  h.root.challenge('s1')
  assert.match(h.lineupOptions[0]?.detail ?? '', /兵力 92 /)
  h.http.failPaths.add('/stage/list')
  await h.root.refresh('stage')
  h.pickLineup(0)
  h.root.challenge('s1')
  assert.match(h.errors.at(-1)?.[1] ?? '', /关卡/)
  assert.equal(h.http.countOf('/stage/challenge'), 0)
})

test('战前读兵晚于扫荡刷新返回，选择器和挑战请求只用战后兵力', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  const old = holdMigrationRead(h.http, '/army/list')
  const stale = h.root.refresh('army')
  await old.waiting
  h.http.overrides.set('/army/list', {
    units: [{ unitId: 'horse1', type: 'CAVALRY', count: 7 }], serverNow: SERVER_NOW,
  })
  await h.root.sweep('s1', 1)
  old.release()
  await stale
  h.root.challenge('s1')
  const expected = [{ unitId: 'horse1', count: 7 }]
  assert.deepEqual(h.lineupOptions[0]?.units, expected)
  h.pickLineup(0)
  await new Promise(resolve => setImmediate(resolve))
  const posts = h.http.calls.filter(call => call.path === '/stage/challenge')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0]?.body.units, expected)
})

test('扫荡结算已到但资源还在回读，旧选择和新挑战都不得用战前兵力', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  h.root.challenge('s1')
  const funds = holdMigrationRead(h.http, '/resource/detail')
  const sweep = h.root.sweep('s1', 1)
  await funds.waiting
  try {
    h.pickLineup(0)
    h.root.challenge('s1')
    h.pickLineup(0)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/stage/challenge'), 0)
  } finally {
    funds.release()
    await sweep
  }
})

test('挑战后兵力回读失败，战前成功响应晚到也不能恢复旧编成', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  const old = holdMigrationRead(h.http, '/army/list')
  const stale = h.root.refresh('army')
  await old.waiting
  h.http.failPaths.add('/army/list')
  h.root.challenge('s1')
  h.pickLineup(0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf('/army/list'), 3)
  old.release()
  await stale
  h.root.challenge('s1')
  assert.match(h.errors.at(-1)?.[1] ?? '', /军队信息尚未就绪/)
  h.pickLineup(0)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf('/stage/challenge'), 1)
  h.http.failPaths.delete('/army/list')
  h.http.overrides.set('/army/list', {
    units: [{ unitId: 'horse1', type: 'CAVALRY', count: 8 }], serverNow: SERVER_NOW,
  })
  await h.root.refresh('army')
  h.root.challenge('s1')
  assert.deepEqual(h.lineupOptions[0]?.units, [{ unitId: 'horse1', count: 8 }])
})

test('同账号阵容更新后，较早的英雄回包不能把主将切回旧人', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '测试')
  const old = holdMigrationRead(h.http, '/hero/list')
  const stale = h.root.refresh('hero')
  await old.waiting
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'h2', name: '山岚' }],
    lineups: [{ presetIndex: 0, main: 'h2', sub1: null, sub2: null,
      bonus: { commandValue: 120 }, activeBonds: [] }],
    serverNow: SERVER_NOW,
  })
  await h.root.refresh('hero')
  old.release()
  await stale
  h.root.challenge('s1')
  assert.deepEqual(h.lineupOptions[0]?.heroes, ['h2'])
})

test('集结补读返回较晚，入队编成使用随后刷新的可用人数', async () => {
  const h = await manualFlowDraftHarness()
  await h.root.refresh('rallies')
  Object.assign(h.root, { armyResp: null })
  const old = holdMigrationRead(h.http, '/army/list')
  const pending = h.root.beginRallyCompose('r-1')
  await old.waiting
  h.http.overrides.set('/army/list', returnedInfantry(7))
  await h.root.refresh('army')
  old.release()
  await pending
  assert.equal(h.lastCompose?.targetName, '集结目标')
  assert.equal(h.lastCompose?.compose.options.find(row => row.unitId === 'unit_infantry_t1')?.available, 7)
})

test('出征查回的旧兵力不能覆盖新读数，行军列表仍要核实', async () => {
  const h = await repeatDraftHarness()
  await h.root.repeatLastMarch()
  const before = h.http.countOf('/world/marches')
  const originalPost = h.http.post.bind(h.http)
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname !== '/world/march') return originalPost(url, body, headers)
    return { status: 200, bodyText: JSON.stringify({ code: 1002, msg: '请求重复提交',
      data: null, serverNow: SERVER_NOW }) }
  }
  const old = holdMigrationRead(h.http, '/army/list')
  const pending = repeatDraftControls(h.root).confirmRepeatMarch()
  await old.waiting
  h.http.overrides.set('/army/list', returnedInfantry(8))
  await h.root.refresh('army')
  old.release()
  await pending
  assert.ok(h.http.countOf('/world/marches') > before)
  h.root.beginMarchCompose('P9')
  assert.equal(h.lastCompose?.compose.options.find(row => row.unitId === 'unit_infantry_t1')?.available, 8)
})

test('兵力与英雄刷新成功后，旧失败回包不重复报错', async () => {
  for (const key of ['army', 'hero'] as const) {
    const h = stageChallengeFixture()
    await h.root.start('dev-1', '测试')
    const path = '/' + key + '/list'
    h.http.failPaths.add(path)
    const old = holdMigrationRead(h.http, path)
    const pending = h.root.refresh(key)
    await old.waiting
    h.http.failPaths.delete(path)
    await h.root.refresh(key)
    const before = h.errors.length
    old.release()
    await pending
    assert.equal(h.errors.length, before, key)
  }
})

test('限兵关卡重新登录拉兵失败，不得带出上个账号的兵力', async () => {
  const h = stageChallengeFixture()
  await h.root.start('dev-1', '甲')
  h.http.failPaths.add('/army/list')
  await h.root.start('dev-2', '乙')
  h.root.challenge('s1')
  assert.equal(h.lineupOptions.length, 0)
  assert.equal(h.http.countOf('/stage/challenge'), 0)
})

test('踢人按页签分流到不同端点：View 的回调不带组织，根必须带上', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.kick('P2', 'squad')
  await h.root.kick('P3', 'alliance')

  const paths = h.http.calls.filter(c => c.path.includes('kick')).map(c => c.path)
  assert.deepEqual(paths, ['/squad/kick', '/alliance/kick'])
})

test('流亡迁城：exile 一次 + 它内部重拉列表一次，不重复刷世界面板', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const marchesBefore = h.http.countOf('/world/marches')

  await h.root.exile()

  assert.equal(h.http.countOf('/world/exile'), 1)
  assert.equal(h.http.countOf('/world/marches'), marchesBefore + 1,
    'doExile 内部已经重拉过，根再拉一次就是双倍请求')
})

test('搜索：半径由面板给、maxCount 由根定，响应回到目标列表', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.searchTargets(64)

  const call = h.http.calls.find(c => c.path === '/world/searchTargets')
  assert.equal(call?.body.radius, 64)
  assert.equal(typeof call?.body.maxCount, 'number')
  assert.deepEqual(h.attached, ['targets'])
})

test('搜索：还不知道半径时发 null，不是一个猜出来的 0', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.searchTargets(null)

  const call = h.http.calls.find(c => c.path === '/world/searchTargets')
  // 发 0 会被服务端夹成地板值 1 格（上下左右四格邻居），玩家读到的是空列表 + 一个说不清的理由。
  // null 才是「按 SEARCH_DEFAULT_RADIUS 搜」的那个意思 —— 与 maxCount 的 null 同一条口径
  assert.strictEqual(call?.body.radius, null)
})

test('每个面板动作都要留下一个事件（B16 验收 3 的客户端半边，卡口比对的就是这件事）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0

  await h.root.upgradeBuilding('barracks')
  await h.root.train('unit_infantry_t1', 10)

  assert.deepEqual(h.events.map(e => e.name), ['building_upgrade_start', 'army_train'],
    '动作的事件必须在请求之前落，否则请求失败时这一环就彻底消失了')
  const [first, second] = h.events
  assert.deepEqual(first?.params, { buildingId: 'barracks' })
  assert.deepEqual(second?.params, { unitId: 'unit_infantry_t1', count: '10' },
    '参数统一是字符串：埋点字段类型化会让每加一种类型都要改双端契约')
})

test('礼包展示只记录服务端允许弹出的那一次，拉取失败和频控拦截都不计数', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const path = '/gift/popup'
  const before = h.http.countOf(path)
  h.events.length = 0

  h.http.failPaths.add(path)
  await h.root.showGiftPopup()
  h.http.failPaths.delete(path)
  h.http.overrides.set(path, {
    popup: false, giftId: null, productId: null, productName: null,
    offerExpireAt: null, cooldownSec: 30, serverNow: SERVER_NOW,
  })
  await h.root.showGiftPopup()
  assert.equal(h.events.filter(e => e.name === 'pay_popup_show').length, 0)

  h.http.overrides.set(path, {
    popup: true, giftId: 'gift1', productId: 'p1', productName: '落成贺礼',
    offerExpireAt: SERVER_NOW + 60_000, cooldownSec: 0, serverNow: SERVER_NOW,
  })
  await h.root.showGiftPopup()
  assert.equal(h.http.countOf(path) - before, 3)
  assert.deepEqual(h.events.filter(e => e.name === 'pay_popup_show'), [
    { name: 'pay_popup_show', params: { giftId: 'gift1', productId: 'p1' } },
  ])
})

test('被挡下的点击同样要留事件，并带上"被什么挡下"：这是产品该不该补选择器的依据', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0

  await h.root.useItem('item_speedup', true)

  assert.deepEqual(h.events, [{ name: 'item_use', params: { itemId: 'item_speedup', blocked: 'picker' } }])
  assert.equal(h.http.calls.filter(c => c.path === '/item/use').length, 0,
    '挡下就不发请求，但事件必须发')
})

test('一次启动只发 PANEL_PULLS 条请求（多出来的每一个都是玩家在等的白屏时长）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  assert.equal(h.http.calls.length, PANEL_PULLS + 1)
})

test('互助列表真拉得到：面板拿到的是一批完整请求，不再用空数组假装', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  assert.deepEqual(h.lastSocialHelps, ['h1', 'h2'],
    '列表包含已经帮过的行（alreadyHelped 标出来），玩家要看得见「我帮过谁」')
  const helpCall = h.http.calls.find(c => c.path === '/social/helpRequests')
  assert.notEqual(helpCall, undefined)
})

test('红点树进入首屏组合根，导航与面板消费的是同一棵服务端权威树', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  assert.equal(h.http.countOf('/social/reddot'), 1)
  assert.equal(h.reddotTree?.isLit('social'), true,
    '父链聚合必须由客户端树完成，导航不应自己看 pendingHelps')
  assert.equal(h.reddotTree?.isLit('social/help'), true)
  assert.equal(h.reddotTree?.isLit('social/invite'), false, '无假红点')
  assert.equal(h.reddotTree?.isLit('city/building'), false)
})

test('一键帮助成功后重拉红点树：已消失的父链和叶子同轮熄灭', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  assert.equal(h.reddotTree?.isLit('social/help'), true)

  h.http.overrides.set('/social/reddot', reddotResponse(false, false))
  await h.root.helpAll()

  assert.equal(h.http.countOf('/social/reddot'), 2,
    '处理完不重拉，导航会一直亮到玩家刷新页面')
  assert.equal(h.reddotTree?.isLit('social/help'), false)
  assert.equal(h.reddotTree?.isLit('social'), false)
  // 聊天页签与社交面板共用同一份摘要（未读账），所以它紧跟在 social 之后落地
  assert.deepEqual(h.attached.slice(-5), ['social', 'chat', 'army', 'city', 'reddot'],
    '互助动作结束后，社交、聊天与红点都应收到权威结果')
})

test('单条帮助也重拉红点树：处理一行后不用刷新页面才熄灭', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/social/reddot', reddotResponse(false, false))

  await h.root.help('h1')

  assert.equal(h.http.countOf('/social/reddot'), 2)
  assert.equal(h.reddotTree?.isLit('social/help'), false)
  assert.equal(h.reddotTree?.isLit('social'), false)
})

test('事件标记已读后重拉红点树：未读事件叶子与社交父链同轮熄灭', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/social/reddot', {
    nodes: [
      { key: 'social', lit: true, children: [
        { key: 'social/help', lit: false, children: [] },
        { key: 'social/invite', lit: false, children: [] },
        { key: 'social/events', lit: true, children: [] },
      ] },
    ],
    leafCount: 4,
    serverNow: SERVER_NOW,
  })
  await h.root.refresh('reddot')
  assert.equal(h.reddotTree?.isLit('social/events'), true)

  h.http.overrides.set('/social/reddot', reddotResponse(false, false))
  await h.root.ackEvents(['event-1'])

  assert.equal(h.http.countOf('/social/reddot'), 3,
    '启动、制造未读事件、标记已读各拉一次')
  assert.equal(h.reddotTree?.isLit('social/events'), false)
  assert.equal(h.reddotTree?.isLit('social'), false)
  assert.deepEqual(h.attached.slice(-3), ['social', 'chat', 'reddot'])
})

test('社交面板的成员走 diff 通道真拉得到：首次 version=0，之后带上服务端给的版本号', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  const social = h.attached.filter(a => a === 'social').length
  assert.equal(social, 1, 'start 之后社交面板要落地一次')
  const syncCall = h.http.calls.find(c => c.path === '/alliance/sync')
  assert.equal(syncCall?.body.version, 0, '首次必须是 0，也就是"给我全量"')

  h.http.calls.length = 0
  await h.root.refresh('social')
  const again = h.http.calls.find(c => c.path === '/alliance/sync')
  assert.equal(again?.body.version, 7,
    '游标必须用服务端返回的那个：本地自增会与对端错位，表现是有人早就退盟了还挂在列表里')
})

test('未入盟不再拉成员列表：摘要说没有联盟就不发那一问，也不报「暂时拉不到」', async () => {
  // 微信开发者工具实测抓到的：新号（无联盟）每次刷新社交面板都打一次 /alliance/sync，
  // 服务端回 10010「联盟不存在或已解散」，客户端把它拼成「成员列表暂时拉不到，稍后会自动重试」。
  // 那句话永远不会兑现，而这一次请求每轮刷新都白发。
  const h = harness()
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], { alliance: null }))

  await h.root.start('dev-1', '君')

  assert.equal(h.http.countOf('/alliance/sync'), 0,
    '未入盟时那一问必然失败：发出去就是每次刷新白发一次请求')
  assert.equal(h.errors.some(e => e[0] === 'social'), false,
    '「本来就没有」不是「暂时拉不到」，报成后者等于给玩家一句永远等不到结果的话')
  assert.deepEqual(h.lastSocialMembers, [])

  // 之后真的入盟了：游标必须仍是"从零要全量"，不能带着上一个状态留下的版本号去要增量
  h.http.overrides.delete('/social/summary')
  h.http.calls.length = 0
  await h.root.refresh('social')
  const sync = h.http.calls.find(c => c.path === '/alliance/sync')
  assert.equal(sync?.body.version, 0, '入盟后的第一次同步必须是全量')
  assert.deepEqual(h.lastSocialMembers, ['M1', 'M2'], '入盟后成员列表要真的能出来')
})

test('成员 diff 的合并：变更覆盖、移除摘掉，面板拿到的永远是合并后的全量', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  let members = h.lastSocialMembers
  assert.deepEqual(members, ['M1', 'M2'])

  h.http.overrides.set('/alliance/sync', syncResponse({
    version: 9,
    changedMembers: [{ id: 'M3', name: '丙', power: 30, role: 'MEMBER', contribution: 0, lastActiveAt: 3, squadId: null, squadName: null }],
    removedMemberIds: ['M1'],
  }))
  await h.root.refresh('social')
  members = h.lastSocialMembers
  assert.deepEqual(members, ['M2', 'M3'], '先删后加，顺序按合并结果断言')
})

test('重入与换职同批返回时只移动变更行，名单顺序与全量一致', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const changed = [
    { id: 'M3', name: '丙', power: 30, role: 'OFFICER', contribution: 2, lastActiveAt: 3, squadId: null, squadName: null },
    { id: 'M1', name: '甲', power: 10, role: 'MEMBER', contribution: 0, lastActiveAt: 1, squadId: null, squadName: null },
  ]
  h.http.overrides.set('/alliance/sync', syncResponse({
    version: 10, memberCount: 3, changedMembers: changed, changedMemberPositions: [0, 2],
  }))
  await h.root.refresh('social')
  assert.deepEqual(h.lastSocialMembers, ['M3', 'M2', 'M1'])
})

test('成员同步全量回退要清除退盟者，随后空增量保留当前成员', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/alliance/sync', syncResponse({
    version: 9, memberCount: 1,
    changedMembers: [{ id: 'M2', name: '乙', power: 20, role: 'LEADER', contribution: 3, lastActiveAt: 2, squadId: null, squadName: null }],
  }))
  await h.root.refresh('social')
  assert.deepEqual(h.lastSocialMembers, ['M2'])
  h.http.overrides.set('/alliance/sync', syncResponse({ version: 9, unchanged: true, memberCount: 1, changedMembers: [] }))
  await h.root.refresh('social')
  assert.deepEqual(h.lastSocialMembers, ['M2'])
})

test('换盟或再次登录必须从零同步，新盟首读失败时不显示旧成员', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.calls.length = 0
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], {
    alliance: { id: 'A2', name: '新盟', tag: '新', memberCount: 1 },
  }))
  h.http.failPaths.add('/alliance/sync')
  await h.root.refresh('social')
  assert.equal(h.http.calls.find(c => c.path === '/alliance/sync')?.body.version, 0)
  assert.deepEqual(h.lastSocialMembers, [])
  h.http.failPaths.clear()
  await h.root.refresh('social')
  h.http.calls.length = 0
  await h.root.start('dev-2', '新君')
  assert.equal(h.http.calls.find(c => c.path === '/alliance/sync')?.body.version, 0)
})

test('某一小块拉不到不连带废掉整个社交面板，且两块都坏时原因一起说清', async () => {
  const h = harness()
  h.http.failPaths.add('/alliance/sync')
  h.http.failPaths.add('/social/helpRequests')

  await h.root.start('dev-1', '君')

  assert.equal(h.attached.includes('social'), true, '摘要本身是好的，整块不显示是过度反应')
  assert.deepEqual(h.lastSocialMembers, [])
  assert.deepEqual(h.lastSocialHelps, [])
  const reason = h.errors.find(e => e[0] === 'social')?.[1] ?? ''
  assert.ok(reason.includes('成员') && reason.includes('互助'),
    '两条支路各坏各的要一起说，只报第一条会让玩家以为另一块是正常的：' + reason)

  h.http.failPaths.clear()
  await h.root.refresh('social')
  assert.equal(h.lastSocialMembers.length, 2, '恢复之后不需要重启就能自动补上')
  assert.equal(h.lastSocialHelps.length, 2)
})

test('微信登录：wx.login 的 code 原样进 /player/init，服务端票据之后每条请求都带', async () => {
  const h = harness()

  // 第三个参数是 wxCode：小游戏里由 wx.login 取，浏览器传 null
  assert.equal(await h.root.start('dev-wx', '君', 'wx-code-xyz'), true)

  const init = h.http.calls.find(c => c.path === '/player/init')
  assert.ok(init !== undefined, '登录请求必须发出去')
  assert.equal(init.body.wxCode, 'wx-code-xyz',
    'code 必须原样交给服务端换 openid；客户端不解析、不缓存、不复用')

  const after = h.http.calls.filter(c => c.path !== '/player/init')
  assert.ok(after.length > 0, '登录后至少要拉首屏')
  // 断言消息里带上实际头，失败时不用再跑一次才知道是哪条请求漏了票
  const missingToken = after.filter(c => c.headers.Authorization !== 'Bearer session-token-1')
    .map(c => `${c.path}:${JSON.stringify(c.headers)}`)
  assert.equal(missingToken.length, 0,
    `登录拿到的会话票据必须自动附到之后每条请求上，漏带的是 ${missingToken.join(', ')}`)
})

/**
 * 引导在 AppRoot 这一层的三件事：脚本走得通路由、位置只跟着回执走、埋点三件参数齐。
 * （一帧该画什么的判定在 GuideDriver.test.ts 里，这里只管"到浏览器之外的边界"。）
 */
test('引导：登录后拉一次脚本、上报之后位置跟着回执走、埋点带 stepId+action+guideVersion', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-guide', '君'), true)

  await h.root.refresh('guide')
  assert.ok(h.attached.includes('guide'), '脚本必须投递给引导层（客户端自己没有第二份脚本）')
  const scriptCall = h.http.calls.find(c => c.path === '/guide/script')
  assert.ok(scriptCall !== undefined, 'refresh("guide") 必须真的打一次 GET /guide/script')
  assert.equal(scriptCall.body.requestId, undefined, '读操作不该带幂等键')

  const acks: Array<number | null> = []
  await h.root.guideProgress('g1', 'COMPLETE', resp => acks.push(resp.nextStepIndex))
  assert.deepEqual(acks, [2], '界面只按回执里的 nextStepIndex 挪位置，不自己加一')
  const progressCall = h.http.calls.find(c => c.path === '/guide/progress')
  assert.equal(progressCall?.body.stepId, 'g1')
  assert.equal(progressCall?.body.action, 'COMPLETE')
  assert.equal(String(progressCall?.body.requestId ?? '').length > 0, true, 'mutate 必须补上幂等键')

  assert.equal(h.events.filter(e => e.name === 'guide_step').length, 0, '进度回执由 onReport 处理，埋点由 onTrack 单独触发')
  h.root.trackGuideStep('skip', 'g2', '7')
  const last = h.events.filter(e => e.name === 'guide_step').pop()
  assert.deepEqual(last?.params, { action: 'skip', stepId: 'g2', guideVersion: '7' },
    '没有 guideVersion，一次热更在看板上会长得像一次流失')
})

for (const nextPlayer of ['A', 'B']) {
  test('B22 分享选频道时已重登，旧选择失效，新选择仍能发送 ' + nextPlayer, async () => {
    const h = harness()
    await offlineLogin(h, 'A', null, [])
    h.root.requestShare('old')
    assert.equal(await offlineLogin(h, nextPlayer, null, []), true)
    h.pickShareChannel('SQUAD')
    h.root.requestShare('current')
    h.pickShareChannel('ALLIANCE')
    await settle()
    const calls = h.http.calls.filter(c => c.path === '/battle/share')
    assert.deepEqual(calls.map(c => [c.headers['X-Player-Id'], c.body.reportId]), [[nextPlayer, 'current']])
    assert.equal(h.events.filter(e => e.name === 'report_share').length, 1)
    assert.deepEqual(h.lastShareOutcome, ['已分享到联盟频道', false])
  })

  test('B22 分享响应迟到，重登后不弹旧提示 ' + nextPlayer, async () => {
    const h = harness()
    await offlineLogin(h, 'A', null, [])
    const release = h.http.hold('/battle/share')
    const old = h.root.shareReport('old', 'ALLIANCE')
    assert.equal(h.http.countOf('/battle/share'), 1)
    assert.equal(await offlineLogin(h, nextPlayer, null, []), true)
    release()
    await old
    assert.deepEqual(h.lastShareOutcome, ['', false])
    assert.deepEqual(h.errors, [])
  })
}

test('B22 分享在返回列表或改看另一场后不能再用旧选择', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.root.requestShare('old')
  h.root.dismissReport()
  h.pickShareChannel('ALLIANCE')
  h.root.requestShare('second')
  await h.root.openReport('r-1')
  h.pickShareChannel('SQUAD')
  assert.equal(h.http.countOf('/battle/share'), 0)
  assert.equal(h.events.some(e => e.name === 'report_share'), false)
})

test('B22 分享在登录等待期间既不弹选择也不提交', async () => {
  const h = harness()
  await offlineLogin(h, 'A', null, [])
  const release = h.http.hold('/player/init')
  const login = offlineLogin(h, 'B', null, [])
  h.root.requestShare('old')
  await h.root.shareReport('old', 'ALLIANCE')
  release()
  assert.equal(await login, true)
  h.pickShareChannel('ALLIANCE')
  assert.equal(h.shareChannelOptions.length, 0)
  assert.equal(h.http.countOf('/battle/share'), 0)
  assert.equal(h.events.some(e => e.name === 'report_share'), false)
})

test('B22 分享同一场连续选择频道，慢回执不覆盖后一次失败', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const release = h.http.hold('/battle/share')
  const first = h.root.shareReport('r-1', 'ALLIANCE')
  h.http.bizFailNext = { code: 10046, msg: '你没有在该频道发言的资格', detail: null }
  await h.root.shareReport('r-1', 'SQUAD')
  release()
  await first
  assert.equal(h.http.countOf('/battle/share'), 2)
  assert.deepEqual(h.lastShareOutcome, ['你没有在该频道发言的资格', true])
})

for (const nextPlayer of ['A', 'B', null]) {
  test('B22 分享丢响应，只有原会话可以沿用原键重试 ' + (nextPlayer ?? '不重登'), async () => {
    let lost = false
    let resumed = false
    const h = harness({ delay: async () => {
      if (!lost || resumed || nextPlayer === null) return
      resumed = true
      assert.equal(await offlineLogin(h, nextPlayer, null, []), true)
    } })
    await offlineLogin(h, 'A', null, [])
    const post = h.http.post.bind(h.http)
    h.http.post = async (url, body, headers) => {
      const result = await post(url, body, headers)
      if (!lost && new URL(url).pathname === '/battle/share') {
        lost = true
        throw new Error('分享回执丢失')
      }
      return result
    }
    await h.root.shareReport('r-1', 'ALLIANCE')
    const sends = h.http.calls.filter(c => c.path === '/battle/share')
    assert.equal(lost, true)
    assert.equal(resumed, nextPlayer !== null)
    assert.deepEqual(sends.map(c => c.headers['X-Player-Id']), nextPlayer ? ['A'] : ['A', 'A'])
    assert.ok(sends[0]?.body.requestId)
    if (!nextPlayer) assert.deepEqual(sends[1]?.body, sends[0].body)
    assert.deepEqual(h.lastShareOutcome, [nextPlayer ? '' : '已分享到联盟频道', false])
    assert.deepEqual(h.errors, [])
  })
}

test('B22 分享重登失败后关闭入口，再次登录成功才恢复', async () => {
  const h = harness()
  await offlineLogin(h, 'A', null, [])
  h.http.bizFailNext = { code: 2002, msg: '设备标识非法', detail: null }
  assert.equal(await h.root.start('bad-device', '君'), false)
  h.root.requestShare('old')
  await h.root.shareReport('old', 'ALLIANCE')
  assert.equal(h.shareChannelOptions.length, 0)
  assert.equal(h.http.countOf('/battle/share'), 0)
  assert.equal(h.events.some(e => e.name === 'report_share'), false)
  assert.equal(await offlineLogin(h, 'B', null, []), true)
  h.root.requestShare('current')
  h.pickShareChannel('SQUAD')
  await settle()
  assert.deepEqual(h.lastShareOutcome, ['已分享到小队频道', false])
})

for (const detail of [null, 'requestId=req-internal']) {
  test('B22 分享丢回执后同键被拒，提示核对频道且不暴露请求号 ' + (detail ? '测试' : '生产'), async () => {
    const h = harness()
    await offlineLogin(h, 'A', null, [])
    const post = h.http.post.bind(h.http)
    let attempts = 0
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname !== '/battle/share') return post(url, body, headers)
      if (++attempts === 1) {
        await post(url, body, headers)
        throw new Error('回执丢失')
      }
      h.http.bizFailNext = { code: 1002, msg: '请求重复提交', detail }
      return post(url, body, headers)
    }
    await h.root.shareReport('r-1', 'SQUAD')
    const calls = h.http.calls.filter(c => c.path === '/battle/share')
    assert.equal(calls.length, 2)
    assert.ok(calls[0]?.body.requestId)
    assert.deepEqual(calls[0].body, calls[1]?.body)
    assert.equal(h.events.filter(e => e.name === 'report_share').length, 1)
    assert.deepEqual(h.lastShareOutcome, ['分享结果待确认，请查看小队频道', true])
    assert.deepEqual(h.errors, [['reports', '分享结果待确认，请查看小队频道']])
    assert.doesNotMatch(JSON.stringify(h.events), /req-internal/)
  })
}

test('B22 分享重试耗尽，保留结果未知提示且省略底层异常', async () => {
  const h = harness()
  await offlineLogin(h, 'A', null, [])
  const post = h.http.post.bind(h.http)
  h.http.post = async (url, body, headers) => {
    const result = await post(url, body, headers)
    if (new URL(url).pathname === '/battle/share') throw new Error('requestId=req-internal')
    return result
  }
  await h.root.shareReport('r-1', 'ALLIANCE')
  assert.ok(h.http.countOf('/battle/share') > 1)
  assert.deepEqual(h.lastShareOutcome, ['分享结果待确认，请查看联盟频道', true])
  assert.doesNotMatch(JSON.stringify([h.errors, h.events]), /req-internal/)
})

test('分享战报：先问目标频道再发请求；失败也走面板那行提示，而不是只进 console', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)

  // 点了「分享」才弹选择器；没选之前一个请求都不该发出去
  h.root.requestShare('r-1')
  assert.deepEqual(h.shareChannelOptions.map(option => option.channel), ['ALLIANCE', 'SQUAD'])
  assert.equal(h.http.countOf('/battle/share'), 0, '还没选频道就不该发请求')

  h.pickShareChannel('ALLIANCE')
  await settle()
  const call = h.http.calls.find(c => c.path === '/battle/share')
  assert.equal(call?.body.reportId, 'r-1')
  assert.equal(call?.body.channel, 'ALLIANCE')
  assert.deepEqual([...h.lastShareOutcome], ['已分享到联盟频道', false])

  // 失败（未入盟发小队）也要让玩家看见：只说进 console 等于分享没成功而没人知道
  h.http.bizFailNext = { code: 10046, msg: '你没有在该频道发言的资格', detail: null }
  await h.root.shareReport('r-2', 'SQUAD')
  assert.deepEqual([...h.lastShareOutcome], ['你没有在该频道发言的资格', true])
})

test('举报与拉黑：一层选择器里给出原因与拉黑；拉黑后本地缓存要丢掉重拉（否则旧消息还挂着）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  h.http.overrides.set('/chat/list', {
    messages: [
      { messageId: 'm1', channel: 'WORLD', senderId: 'P2', senderName: '乙', content: '卖号加我', sentAt: SERVER_NOW - 1000 },
    ],
    hasMore: false, serverNow: SERVER_NOW,
  })
  await h.root.openChat()
  assert.equal(h.lastChat?.messages.length, 1)

  // 点别人那条消息上的按钮：先懒取名单（首屏不为它多打一轮），再给出选项
  await h.root.openChatActions('P2', 'm1')
  assert.equal(h.http.countOf('/social/blocks'), 1, '第一次点才拉名单')
  // 一页放 4 项，所以顺序是：4 种举报原因 → 私聊他 → 关注/取关 → 拉黑/取消拉黑
  assert.deepEqual(h.chatActionOptions.map(option => option.kind),
    ['REPORT', 'REPORT', 'REPORT', 'REPORT', 'PRIVATE', 'FOLLOW', 'BLOCK'])

  // 举报：只记不留（回执说"运营会看到"，不说会不会封）
  h.pickChatAction('REPORT_SPAM')
  await settle()
  const reportCall = h.http.calls.find(c => c.path === '/social/report')
  assert.equal(reportCall?.body.targetPlayerId, 'P2')
  assert.equal(reportCall?.body.messageId, 'm1')
  assert.equal(reportCall?.body.reason, 'SPAM')
  assert.equal(h.lastChat?.hintText, '举报已受理，运营会看到这条记录')

  // 拉黑：名单跟着服务端回执更新，且**本地历史整份丢掉重拉** ——
  // 不丢的话，被拉黑的人刚才那几句还挂在聊天记录里，玩家会以为拉黑没生效
  h.http.overrides.set('/chat/list', { messages: [], hasMore: false, serverNow: SERVER_NOW })
  await h.root.blockPlayer('P2')
  assert.equal(h.http.calls.filter(c => c.path === '/chat/list').length, 2, '拉黑后要重拉当前频道')
  assert.equal(h.lastChat?.messages.length, 0, '被拉黑的人的消息立刻从视图里消失')

  // 再点一次：菜单里变成「取消拉黑」
  await h.root.openChatActions('P2', 'm1')
  assert.equal(h.chatActionOptions.some(option => option.kind === 'UNBLOCK'), true)
  h.pickChatAction('UNBLOCK')
  await settle()
  assert.equal(h.lastChat?.hintText, '已取消拉黑')
})

test('消息菜单私聊他直接打开作者的会话，不写黑名单或关注列表', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  await h.root.openChat()
  await h.root.openChatActions('P2', 'm1')
  h.http.overrides.set('/chat/list', { messages: [], hasMore: false, serverNow: SERVER_NOW })

  const start = h.http.calls.length
  h.pickChatAction('PRIVATE')
  await settle()
  const calls = h.http.calls.slice(start)
  assert.deepEqual(calls.filter(c => c.path.startsWith('/social/')).map(c => c.path), [])
  assert.deepEqual(calls.filter(c => c.path === '/chat/list').map(c => [c.body.channel, c.body.toPlayerId]),
    [['PRIVATE', 'P2']])
  assert.equal(h.lastChat?.channel, 'PRIVATE')
  assert.equal(h.lastChat?.peerId, 'P2')
})

test('切换频道后旧消息菜单的私聊选项失效', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  await h.root.openChat()
  await h.root.openChatActions('P2', 'm1')
  await h.root.selectChatChannel('PRIVATE')
  const start = h.http.calls.length
  h.pickChatAction('PRIVATE')
  await settle()
  assert.equal(h.http.calls.length, start)
  assert.equal(h.lastChat?.peerId, null)
})

test('旧服关注对象缺档时私聊沿用操作编号，标题使用未知玩家', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  h.http.overrides.set('/social/follow', {
    friends: [{ playerId: 'P_MISSING', name: 'P_MISSING', online: false, lastSeenAt: 0 }],
  })
  await h.root.followPlayer('P_MISSING')
  h.http.overrides.set('/chat/list', { messages: [], hasMore: false, serverNow: SERVER_NOW })
  await h.root.openConversation('P_MISSING')
  assert.equal(h.lastChat?.peerId, 'P_MISSING')
  assert.equal(h.lastChat?.peerLabel, '未知玩家')
  assert.equal(h.http.calls.find(c => c.path === '/chat/list')?.body.toPlayerId, 'P_MISSING')
})

test('关注与私聊发起：菜单里关注他 → 私聊页出现他 → 点开就是一段空会话（名字来自关注列表）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)

  await h.root.openChatActions('P2', 'm1')
  assert.equal(h.chatActionOptions.some(option => option.kind === 'FOLLOW'), true,
    '菜单里要有「关注他」（第 2 页，与拉黑并列）')
  assert.equal(h.chatActionOptions.some(option => option.kind === 'PRIVATE'), true,
    '以及「私聊他」——这是 S1 里刻意留给关注那块的私聊发起入口')

  h.pickChatAction('FOLLOW')
  await settle()
  const followCall = h.http.calls.find(c => c.path === '/social/follow')
  assert.equal(followCall?.body.targetPlayerId, 'P2')
  assert.equal(h.lastChat?.friends.length, 1)
  assert.equal(h.lastChat?.friends[0]?.name, '乙')
  assert.equal(h.lastChat?.hintText, '已关注，打开私聊页就能找到他')

  // 从关注列表发起私聊：切到私聊频道 + 拉一段（这次是空的）历史，名字由关注列表喂进昵称表
  h.http.overrides.set('/chat/list', { messages: [], hasMore: false, serverNow: SERVER_NOW })
  await h.root.openConversation('P2')
  assert.equal(h.lastChat?.channel, 'PRIVATE')
  assert.equal(h.lastChat?.peerLabel, '乙', '没有历史消息时名字只能来自关注列表')
  assert.equal(h.lastChat?.messages.length, 0, '新会话是空的 —— 这正是"发起"与"回复"的区别')
})

test('浏览器路径：没有 wxCode 时不带该值，登录链路与旧行为完全一致', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-web', '君'), true)

  const init = h.http.calls.find(c => c.path === '/player/init')
  assert.ok(init !== undefined)
  assert.equal(init.body.wxCode, '',
    '浏览器/编辑器预览必须发空串（服务端按空白判定），而不是让字段缺省成 undefined')
})

// ---------- 聊天（B22 §一 1） ----------

function memberAttack(eventId: string) {
  return {
    eventId, type: 'MEMBER_ATTACKED', title: '盟友正在被攻击', body: '点击跳转支援',
    coord: { x: 15, y: 17 }, relatedId: 'P2', occurredAt: SERVER_NOW, expired: false,
  }
}

test('B10 在线受击经真实推送入口只提醒一次，刷新事件与红点，退订和无效载荷不弹', async () => {
  const h = harness()
  const notices: string[] = []
  h.targets.memberAttack = event => {
    if (event) notices.push(event.eventId)
  }
  assert.equal(await h.root.start('dev-1', '君'), true)
  const socket = h.sockets[0]
  assert.ok(socket)
  socket.simulateOpen()
  const summary = h.http.countOf('/social/summary')
  const reddots = h.http.countOf('/social/reddot')
  const off = h.root.bindPush()
  const push = (data: unknown) => socket.simulateMessage({ type: 'MEMBER_ATTACKED', serverNow: SERVER_NOW, data })
  const event = memberAttack('atk1')
  h.http.overrides.set('/social/summary', summaryWithEvents([event]))
  try {
    push({})
    push({ ...event, eventId: 'bad', coord: { x: 4 } })
    push({ ...event, eventId: 'late', expired: true })
    push({ ...event, eventId: 'wrong', type: 'PRIVATE_MESSAGE' })
    push(event)
    push(event)
    assert.deepEqual(notices, ['atk1'])
    await settle()
    push(event)
    await settle()
    assert.equal(h.http.countOf('/social/summary'), summary + 1)
    assert.equal(h.http.countOf('/social/reddot'), reddots + 1)
    assert.equal(h.http.countOf('/social/ackEvents'), 0)
  } finally {
    off()
  }
  push(memberAttack('after-off'))
  assert.deepEqual(notices, ['atk1'])
})

async function attackHarness() {
  const h = harness()
  const steps: string[] = []
  const event = memberAttack('atk1')
  h.http.overrides.set('/social/summary', summaryWithEvents([event, privateEvent('chat', 'P2', SERVER_NOW)]))
  assert.equal(await h.root.start('dev-1', '君'), true)
  h.targets.showAttackMap = () => { steps.push('world'); return true }
  h.targets.home = (x, y) => steps.push('home ' + x + ',' + y)
  h.targets.focusAttack = (x, y) => { steps.push('attack ' + x + ',' + y); return true }
  return { ...h, steps, event }
}

test('B10 事件页点击取最新坐标，进场后保留家坐标并定位到零轴，成功才消账', async () => {
  const h = await attackHarness()
  h.http.overrides.set('/social/summary', summaryWithEvents([{ ...h.event, coord: { x: 0, y: 26 } }]))
  const before = h.http.countOf('/world/marches')
  const release = h.http.hold('/world/marches')
  const visit = h.root.openSocialEvent('atk1')
  await h.root.openSocialEvent('atk1')
  await settle()
  assert.deepEqual(h.steps, ['world'])
  assert.equal(h.http.countOf('/social/ackEvents'), 0)
  release()
  await visit
  assert.equal(h.http.countOf('/world/marches'), before + 1)
  assert.deepEqual(h.steps, ['world', 'home 48,48', 'attack 0,26'])
  assert.deepEqual(h.events.filter(e => e.name === 'social_attack_visit').map(e => e.params), [{ kind: 'open' }])
  const writes = h.http.calls.filter(c => c.path === '/social/ackEvents')
  assert.equal(writes.length, 1)
  assert.deepEqual((writes[0]?.body as { eventIds: string[] }).eventIds, ['atk1'])
})

test('B10 已过期、已移除、坐标缺失或查询失败均不跳转，不误消账', async () => {
  for (const state of ['expired', 'removed', 'missing', 'network']) {
    const h = await attackHarness()
    const event = { ...h.event, expired: state === 'expired', coord: state === 'missing' ? null : h.event.coord }
    h.http.overrides.set('/social/summary', summaryWithEvents(state === 'removed' ? [] : [event]))
    if (state === 'network') h.http.failPaths.add('/social/summary')
    await h.root.openSocialEvent('atk1')
    assert.deepEqual(h.steps, [], state)
    assert.equal(h.http.countOf('/social/ackEvents'), 0, state)
  }
})

test('B10 点击后换页、离开地图、重登、地图请求失败或未能定位，保留未读', async () => {
  for (const state of ['switch', 'leave', 'login', 'failed', 'no-map']) {
    const h = await attackHarness()
    const release = h.http.hold(state === 'switch' ? '/social/summary' : '/world/marches')
    if (state === 'failed') h.http.failPaths.add('/world/marches')
    if (state === 'no-map') h.targets.focusAttack = () => false
    const visit = h.root.openSocialEvent('atk1')
    await settle()
    if (state === 'switch') h.root.cancelSocialVisit()
    if (state === 'leave') h.root.leaveWorld()
    const login = state === 'login' ? h.root.start('dev-2', '新君') : undefined
    release()
    await Promise.all([visit, login])
    if (state === 'switch') {
      assert.deepEqual(h.steps, [])
      assert.deepEqual(h.events.filter(e => e.name === 'social_attack_visit').map(e => e.params.kind),
        ['open', 'cancel'])
    }
    assert.equal(h.steps.some(s => s.startsWith('attack')), false, state)
    assert.equal(h.http.countOf('/social/ackEvents'), 0, state)
  }
})

test('B10 其他社交事件沿用已读路径', async () => {
  const h = await attackHarness()
  await h.root.openSocialEvent('chat')
  assert.deepEqual(h.steps, [])
  assert.equal(h.http.countOf('/social/ackEvents'), 1)
})

/** 私信事件。字段与 `/social/summary` 和推送两路一致（形状由 SocialPushShapeTest 钉住）。 */
function privateEvent(eventId: string, peerId: string, occurredAt: number): Record<string, unknown> {
  return {
    eventId, type: 'PRIVATE_MESSAGE', title: `${peerId} 给你发来一条私信`, body: null,
    coord: null, relatedId: peerId, occurredAt, expired: false,
  }
}

function summaryWithEvents(events: Array<Record<string, unknown>>): Record<string, unknown> {
  return { ...(ROUTES['/social/summary'] as Record<string, unknown>), events }
}

/** 等异步的推送处理跑完（推送 → 刷新红点 → 落地数据这条链是异步的）。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

function chatBatch(first: number, count: number, hasMore: boolean, sameTime = false) {
  return {
    messages: Array.from({ length: count }, (_, i) => ({
      messageId: 'row-' + (100 - first - i), channel: 'WORLD', senderId: 'P3', senderName: '丙',
      content: String(first + i), sentAt: SERVER_NOW - 100 + (sameTime ? 0 : first + i),
    })),
    hasMore, historyCap: 200, serverNow: SERVER_NOW,
  }
}

test('聊天分页：9 条首包的残页与数个短包连续衔接，更新和再次向旧都只读缓存', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.queueResponses('/chat/list', chatBatch(5, 9, true), chatBatch(4, 1, true),
    chatBatch(3, 1, true), chatBatch(0, 3, false))
  await h.root.openChat()
  const page = () => h.lastChat!.messages.map(m => Number(m.content))
  const pages = [page()]
  while (h.lastChat?.canOlder) {
    assert.ok(pages.length < 14)
    await h.root.turnChatPage(1)
    pages.push(page())
  }
  assert.deepEqual(pages.slice().reverse().flat(), Array.from({ length: 14 }, (_, n) => n))
  for (let i = pages.length - 2; i >= 0; --i) {
    await h.root.turnChatPage(-1)
    assert.deepEqual(page(), pages[i])
  }
  for (let i = 1; i < pages.length; ++i) {
    await h.root.turnChatPage(1)
    assert.deepEqual(page(), pages[i])
  }
  assert.equal(h.http.countOf('/chat/list'), 4)
})

test('聊天分页：同毫秒沿用服务端顺序，整页翻完才从首条游标续读', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.queueResponses('/chat/list', chatBatch(5, 8, true, true), chatBatch(0, 5, false, true))
  await h.root.openChat()
  await h.root.turnChatPage(1)
  assert.equal(h.http.countOf('/chat/list'), 1)
  await h.root.turnChatPage(1)
  const request = h.http.calls.filter(c => c.path === '/chat/list')[1]!.body
  assert.equal(request.beforeMessageId, 'row-95')
  assert.equal(request.limit, 20)
  assert.deepEqual(h.lastChat?.messages.map(m => m.content), ['1', '2', '3', '4'])
  assert.equal(h.lastChat?.pages, 4)
})

test('聊天分页：换号清空历史，迟到的续页不能改写新号的首屏和游标', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.queueResponses('/chat/list', chatBatch(5, 8, true), chatBatch(0, 5, false), chatBatch(20, 1, false))
  await h.root.openChat()
  await h.root.turnChatPage(1)
  const release = h.http.hold('/chat/list')
  const pending = h.root.turnChatPage(1)
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'P2' })
  await h.root.start('dev-2', '乙')
  const afterLogin = h.lastChat?.totalMessages
  await h.root.openChat()
  release()
  await pending
  assert.equal(afterLogin, 0)
  assert.equal(h.lastChat?.totalMessages, 1)
  assert.deepEqual(h.lastChat?.messages.map(m => m.content), ['20'])
  assert.equal(h.lastChat?.canOlder, false)
})

test('聊天：进页签拉当前频道历史，画成消息行；切到私聊未选会话时改画会话列表且不发请求', async () => {
  const h = harness()
  h.http.overrides.set('/chat/list', {
    messages: [
      { messageId: 'm1', channel: 'WORLD', senderId: 'P2', senderName: '乙', content: '有人吗', sentAt: SERVER_NOW - 60_000 },
      { messageId: 'm2', channel: 'WORLD', senderId: 'P1', senderName: '君', content: '在', sentAt: SERVER_NOW - 30_000 },
    ],
    hasMore: false, serverNow: SERVER_NOW,
  })
  assert.equal(await h.root.start('dev-1', '君'), true)

  await h.root.openChat()
  assert.equal(h.lastChat?.mode, 'messages')
  assert.deepEqual(h.lastChat?.messages.map(m => m.author), ['乙', '我'],
    '自己的消息写「我」，别人的用服务端昵称')
  const listCall = h.http.calls.filter(c => c.path === '/chat/list').pop()
  assert.equal(listCall?.body.channel, 'WORLD')
  assert.equal(listCall?.body.toPlayerId, null, '非私聊频道不带对象')

  const before = h.http.countOf('/chat/list')
  await h.root.selectChatChannel('PRIVATE')
  assert.equal(h.lastChat?.mode, 'conversations', '私聊未选对象 = 画会话列表')
  assert.equal(h.http.countOf('/chat/list'), before,
    '没有对象就没有会话键，这一问必然被服务端拒绝 —— 不发这一次注定失败的请求')
  assert.equal(h.lastChat?.canSend, false, '没选对象时结构上发不出去')
})

test('聊天：打开私聊会话拉那一段历史，并把该发信人的未读消账（别人的未读不动）', async () => {
  const h = harness()
  h.http.overrides.set('/social/summary',
    summaryWithEvents([privateEvent('e-p2', 'P2', SERVER_NOW - 10_000), privateEvent('e-p3', 'P3', SERVER_NOW - 9_000)]))
  assert.equal(await h.root.start('dev-1', '君'), true)
  assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 2)

  await h.root.selectChatChannel('PRIVATE')
  assert.equal(h.lastChat?.mode, 'conversations')
  assert.deepEqual((h.lastChat?.conversations ?? []).map(c => c.peerId), ['P3', 'P2'],
    '最近说话的排在前面')

  h.http.overrides.set('/chat/list', {
    messages: [
      { messageId: 'm9', channel: 'PRIVATE', senderId: 'P2', senderName: '乙', content: '来帮我', sentAt: SERVER_NOW - 10_000 },
    ],
    hasMore: false, serverNow: SERVER_NOW,
  })
  await h.root.openConversation('P2')

  const listCall = h.http.calls.filter(c => c.path === '/chat/list').pop()
  assert.equal(listCall?.body.channel, 'PRIVATE')
  assert.equal(listCall?.body.toPlayerId, 'P2')
  assert.equal(h.lastChat?.mode, 'messages')
  assert.equal(h.lastChat?.peerLabel, '乙', '打开一次就从消息里学到了昵称')
  const ack = h.http.calls.find(c => c.path === '/social/ackEvents')
  assert.deepEqual(ack?.body.eventIds, ['e-p2'],
    '只消这一个发信人的未读：把别人的一起清了会让对方那条永远消失')
})

test('聊天：私聊推送到达 ⇒ 未读账 +1 且红点按服务端结论刷新（此前这条链整条是死的）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  const socket = h.sockets[0]
  assert.ok(socket !== undefined)
  socket.simulateOpen()

  const reddotsBefore = h.http.countOf('/social/reddot')
  const off = h.root.bindPush()
  try {
    socket.simulateMessage({
      type: 'PRIVATE_MESSAGE', serverNow: SERVER_NOW,
      data: privateEvent('e-1', 'P2', SERVER_NOW),
    })
    await settle()

    assert.equal(h.http.countOf('/social/reddot'), reddotsBefore + 1,
      '红点只读服务端权威树：推送到了要问一次树，而不是客户端自己点亮')
    assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 1)
    assert.equal(h.lastChat?.conversations.length, 1)

    // 同一条事件重复到达（重连补拉 + 推送）只算一次：数成两条就永远清不掉
    socket.simulateMessage({
      type: 'PRIVATE_MESSAGE', serverNow: SERVER_NOW,
      data: privateEvent('e-1', 'P2', SERVER_NOW),
    })
    await settle()
    assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 1)

    // 别的推送类型不掺和聊天
    socket.simulateMessage({ type: 'MEMBER_ATTACKED', serverNow: SERVER_NOW, data: {} })
    await settle()
    assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 1)
  } finally {
    off()
  }

  // 退订之后再来一条：不再进账（gameBus 是单例，不退订会让重登的第二个根被调一次）
  socket.simulateMessage({
    type: 'PRIVATE_MESSAGE', serverNow: SERVER_NOW,
    data: privateEvent('e-2', 'P2', SERVER_NOW),
  })
  await settle()
  assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 1)
})

test('聊天：形状不对的推送当没收到（数得出来又读不出的未读比少一条更难查）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  const socket = h.sockets[0]
  assert.ok(socket !== undefined)
  socket.simulateOpen()

  const originalWarn = console.warn
  console.warn = () => undefined
  try {
    const off = h.root.bindPush()
    // 存储记录形状（coordX/expireAt、没有 title/relatedId 的推送曾经真的发过）
    socket.simulateMessage({ type: 'PRIVATE_MESSAGE', serverNow: SERVER_NOW, data: { eventId: 'e-1', coordX: 1 } })
    await settle()
    off()
  } finally {
    console.warn = originalWarn
  }
  assert.equal(h.lastChat?.channelTabs.find(t => t.key === 'PRIVATE')?.unread, 0,
    '字段不全就整条丢掉：记进去会让这条未读永远清不掉')
})

test('聊天：发送成功用服务端回执落地并让面板清输入框；限流失败给可读提示且不清', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)

  await h.root.sendChat('  大家好  ')
  const sendCall = h.http.calls.find(c => c.path === '/chat/send')
  assert.equal(sendCall?.body.channel, 'WORLD')
  assert.equal(sendCall?.body.toPlayerId, null)
  assert.equal(sendCall?.body.content, '大家好', '两头的空白要去掉，否则服务端的"同内容"限流判两句话')
  assert.equal(h.lastChat?.messages.length, 1, '落地的是服务端回执那条（有权威 id 与时刻）')
  assert.equal(h.lastChat?.messages[0]?.author, '我')
  assert.equal(h.lastChat?.sentSeq, 1, 'sentSeq 变了 ⇒ 面板清输入框')

  h.http.bizFailNext = { code: 10044, msg: '同一句话发得太快，请稍后再试', detail: '同一句话 8 秒后才能再发' }
  await h.root.sendChat('大家好')
  assert.equal(h.lastChat?.sentSeq, 1, '失败时 sentSeq 不动：玩家打的字不能被清掉')
  assert.equal(h.lastChat?.hintIsWarning, true)
  assert.equal(h.lastChat?.hintText, '慢一点：同一句话 8 秒后才能再发',
    '限流要翻成"慢一点"，不是把服务端的错误原文甩给玩家')
})

test('聊天：未入盟看联盟频道，服务端的拒绝理由原样进提示行（客户端不预判资格）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  h.http.failPaths.add('/chat/list')

  await h.root.selectChatChannel('ALLIANCE')
  assert.equal(h.lastChat?.hintIsWarning, true)
  assert.equal(h.lastChat?.hintText, '服务繁忙',
    'detail 为空时退回 msg；有 detail 就用 detail（服务端已经把下一步写清楚了）')
  assert.equal(h.http.countOf('/chat/list') >= 1, true, '客户端要先敢发出去，才谈得上被服务端裁决')
})

test('聊天：断线重连补拉未读（推送在断线期间全丢了，B01 要求走 HTTP 补拉）', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-1', '君'), true)
  const reddotsBefore = h.http.countOf('/social/reddot')

  const off = h.root.bindPush()
  try {
    // 重连事件由 NetModule 在重连成功时发出；这里直接驱动同一根线
    const { gameBus } = await import('../assets/scripts/core/EventBus')
    gameBus.emit('netReconnected', { downtimeMs: 5_000 })
    await settle()
  } finally {
    off()
  }
  assert.equal(h.http.countOf('/social/summary') >= 2, true, '重连要补拉一次摘要（未读账的家）')
  assert.equal(h.http.countOf('/social/reddot'), reddotsBefore + 1, '顺带把红点树问一次')
})

function powerSessionLogin(h: Harness, playerId = String(randomUUID())) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId })
  return h.root.start(playerId, '合成领主')
}

function powerBoard(h: Harness, type: 'POWER' | 'KILL', page: number, rank: number) {
  const dayKey = '20261229'
  h.http.overrides.set('/rank/list', {
    type, page, dayKey, pageSize: 4, hasMore: page < 3, myRank: rank, myValue: 25,
    entries: [{ rank, id: randomUUID(), name: '合成榜员', value: 25, tag: null }],
  })
  h.http.overrides.set('/rank/snapshot', { type, dayKey, snapshotAt: SERVER_NOW, myRank: rank, myValue: 25 })
}

test('战力会话：切榜后迟到的列表不能借新页签补快照，也不能覆盖新榜', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 2)
  const held = holdMigrationRead(h.http, '/rank/list')
  const stale = h.root.openRankTab('POWER')
  await held.waiting
  powerBoard(h, 'KILL', 1, 5)
  await h.root.openRankTab('KILL')
  held.release()
  await stale
  assert.deepEqual([h.http.countOf('/rank/snapshot'), h.lastRank?.activeKey, h.lastRank?.mine?.rankText],
    [1, 'KILL', '第 5 名'])
})

test('战力会话：快照待回时整页保留，翻页与旧快照乱序也不拼错', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 3)
  await h.root.openRankTab('POWER')
  powerBoard(h, 'POWER', 2, 8)
  const held = holdMigrationRead(h.http, '/rank/snapshot')
  const stale = h.root.rankNextPage()
  await held.waiting
  powerBoard(h, 'POWER', 2, 9)
  await h.root.rankNextPage()
  held.release()
  await stale
  const latest = h.http.calls.filter(c => c.path === '/rank/list').at(-1)
  assert.deepEqual([latest?.query.get('page'), h.lastRank?.pageText, h.lastRank?.snapshot?.rankText],
    ['2', '第 2 页', '那天你排第 9 名'])
})

test('战力会话：迟到拒绝不能污染当前榜或报错', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 3)
  h.http.failPaths.add('/rank/list')
  const held = holdMigrationRead(h.http, '/rank/list')
  const stale = h.root.openRankTab('POWER')
  await held.waiting
  h.http.failPaths.delete('/rank/list')
  await h.root.reloadRankTab()
  held.release()
  await stale
  assert.deepEqual([h.lastRank?.noticeText, h.errors.filter(([k]) => k === 'rank')], [null, []])
})

test('战力会话：重叠赛季刷新只交付最后一份', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const held = holdMigrationRead(h.http, '/season/status')
  const stale = h.root.openRankTab('SEASON')
  await held.waiting
  h.http.overrides.set('/season/status', { ...ROUTES['/season/status'] as object, phaseName: '新阶段' })
  await h.root.reloadRankTab()
  held.release()
  await stale
  assert.match(h.lastSeason?.phaseText ?? '', /^新阶段/)
})

test('战力会话：战力响应逆序不回写横幅、面板或触发新页签重读', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const values: number[] = []
  h.targets.power = resp => values.push(resp.power.displayPower)
  const held = holdMigrationRead(h.http, '/player/power')
  const stale = h.root.refresh('power')
  await held.waiting
  h.http.overrides.set('/player/power', { ...ROUTES['/player/power'] as object,
    power: { displayPower: 28, matchPower: 25, peakPower: 29 } })
  await h.root.refresh('power')
  await h.root.openRankTab('SEASON')
  held.release()
  await stale
  assert.deepEqual([values, h.store.getState().power?.displayPower, h.http.countOf('/season/status')], [[28], 28, 1])
})

test('战力会话：明细等候时切签，不因明细返回重拉新页', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const held = holdMigrationRead(h.http, '/player/power')
  const pending = h.root.refresh('power')
  await held.waiting
  await h.root.openRankTab('SEASON')
  held.release()
  await pending
  assert.equal(h.http.countOf('/season/status'), 1)
})

test('战力会话：重登立即撤销战力，未决与失败期间不能带旧身份查看', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 7)
  await h.root.openRankTab('POWER')
  const release = h.http.hold('/player/init')
  const login = powerSessionLogin(h)
  const power = h.store.getState().power
  const before = [h.http.calls.length, h.events.length]
  await h.root.rankNextPage()
  await h.root.openRankTab('SEASON')
  await h.root.refresh('power')
  h.http.failPaths.add('/player/init')
  release()
  assert.equal(await login, false)
  await h.root.reloadRankTab()
  await h.root.openRankTab('POWER')
  await h.root.refresh('power')
  assert.deepEqual([power, h.http.calls.length], [null, before[0]])
  // 登录拒绝本身应上报一次，不能另报看榜或切赛季。
  assert.deepEqual(h.events.slice(before[1]).map(e => [e.name, e.params.panel]),
    [['panel_load_failed', 'session']])
})

test('战力会话：换号后新榜读取失败不展示旧名次、快照和页码', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 7)
  await h.root.openRankTab('POWER')
  powerBoard(h, 'POWER', 2, 8)
  await h.root.rankNextPage()
  h.http.failPaths.add('/rank/list')
  await powerSessionLogin(h)
  await h.root.openRankTab('POWER')
  assert.deepEqual([h.lastRank?.mine, h.lastRank?.snapshot, h.lastRank?.pageText, h.lastRank?.noticeText],
    [null, null, '第 1 页', '服务繁忙'])
})

test('战力会话：同号重登也撤销旧赛季，旧失败不报告给新会话', async () => {
  const h = harness(), player = randomUUID()
  await powerSessionLogin(h, player)
  await h.root.openRankTab('SEASON')
  const held = holdMigrationRead(h.http, '/season/status')
  const stale = h.root.reloadRankTab()
  await held.waiting
  h.http.failPaths.add('/season/status')
  await powerSessionLogin(h, player)
  await h.root.openRankTab('SEASON')
  const before = h.errors.length
  held.release()
  await stale
  assert.deepEqual([h.lastSeason?.visible, h.errors.length - before], [false, 0])
})

test('战力会话：四种读取在退避中切号均不重试、报错或再次交付', async () => {
  const counts: Array<[string, number, number, number]> = []
  for (const path of ['/player/power', '/rank/list', '/rank/snapshot', '/season/status']) {
    let resume!: () => void, entered!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const h = harness({ delay: async () => { entered(); await gate } })
    await powerSessionLogin(h)
    powerBoard(h, 'POWER', 1, 7)
    let attempts = 0
    const get = h.http.get.bind(h.http)
    h.http.get = async (url, headers) => {
      if (new URL(url).pathname === path && ++attempts === 1) throw new Error('合成断连')
      return get(url, headers)
    }
    const pending = path === '/player/power' ? h.root.refresh('power')
      : h.root.openRankTab(path === '/season/status' ? 'SEASON' : 'POWER')
    await waiting
    await powerSessionLogin(h)
    const before = [attempts, h.errors.length, h.attached.length] as const
    resume()
    await pending
    counts.push([path, attempts - before[0], h.errors.length - before[1], h.attached.length - before[2]])
  }
  assert.deepEqual(counts, counts.map(([path]) => [path, 0, 0, 0]))
})

test('战力会话：首登前不读个人面板，公开赛季仍可匿名读取', async () => {
  const h = harness()
  await h.root.refresh('power')
  await h.root.openRankTab('POWER')
  await h.root.openRankTab('SEASON')
  assert.deepEqual([h.http.calls.length, h.events.length], [0, 0])
  const outcome = await h.root['api'].seasonStatus()
  assert.deepEqual([h.net.currentPlayerId, outcome.kind, h.http.countOf('/season/status')], [null, 'ok', 1])
})

test('战力会话：服务端夹页后重开沿用实际页，失败保留同榜，切榜失败绝不借快照', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 13)
  await h.root.openRankTab('POWER')
  await h.root.rankNextPage()
  h.http.failPaths.add('/rank/list')
  await h.root.reloadRankTab()
  const call = h.http.calls.filter(c => c.path === '/rank/list').at(-1)
  assert.deepEqual([call?.query.get('page'), h.lastRank?.snapshot?.rankText, h.lastRank?.noticeText],
    ['1', '那天你排第 13 名', '服务繁忙'])
  await h.root.openRankTab('KILL')
  await h.root.rankNextPage()
  assert.deepEqual([h.lastRank?.snapshot, h.lastRank?.mine, h.http.countOf('/rank/list')], [null, null, 4])
})

test('战力会话：错日与错榜快照都不展示，翻页成功后上一页仍然可用', async () => {
  const h = harness()
  await powerSessionLogin(h)
  powerBoard(h, 'POWER', 1, 1)
  await h.root.openRankTab('POWER')
  powerBoard(h, 'POWER', 2, 9)
  h.http.overrides.set('/rank/snapshot', { type: 'POWER', dayKey: '20261228', myRank: 6, myValue: 7, snapshotAt: SERVER_NOW })
  await h.root.rankNextPage()
  assert.deepEqual([h.lastRank?.snapshot, h.lastRank?.pageText], [null, '第 2 页'])
  powerBoard(h, 'POWER', 1, 8)
  h.http.overrides.set('/rank/snapshot', { type: 'KILL', dayKey: '20261229', myRank: 5, myValue: 7, snapshotAt: SERVER_NOW })
  await h.root.rankPrevPage()
  assert.deepEqual([h.lastRank?.snapshot, h.lastRank?.pageText, h.lastRank?.mine?.rankText],
    [null, '第 1 页', '第 8 名'])
})

test('战力会话：同一会话赛季拒绝保留阶段，换号后明细和赛季可重新读取', async () => {
  const h = harness()
  await powerSessionLogin(h)
  await h.root.openRankTab('SEASON')
  const phase = h.lastSeason?.phaseText
  assert.ok(phase)
  h.http.failPaths.add('/season/status')
  await h.root.reloadRankTab()
  assert.deepEqual([h.lastSeason?.phaseText, h.lastSeason?.noticeText], [phase, '服务繁忙'])
  h.http.failPaths.delete('/season/status')
  await powerSessionLogin(h)
  assert.equal(h.lastRank?.activeKey, 'DETAIL')
  await h.root.openRankTab('SEASON')
  assert.deepEqual([h.lastSeason?.phaseText, h.lastSeason?.noticeText], [phase, null])
})

test('榜单面板：明细页签不发请求，切到榜才拉，且页码回到第 1 页', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  // 打开战力页：默认停在「明细」，那一页由 /player/power 供数 —— 榜单请求一次都不该发
  await h.root.refresh('power')
  assert.equal(h.http.countOf('/rank/list'), 0, '明细页签不该请求榜单')
  assert.equal(h.lastRank?.activeKey, 'DETAIL')
  assert.equal(h.lastRank?.rows.length, 0, '明细页签一行榜行都不画')

  await h.root.openRankTab('POWER')
  assert.equal(h.http.countOf('/rank/list'), 1)
  const call = h.http.calls.filter(c => c.path === '/rank/list').at(-1)
  assert.equal(call?.query.get('type'), 'POWER')
  assert.equal(call?.query.get('page'), '1', '第一次进来必须是第 1 页')
  assert.equal(h.lastRank?.rows.length, 2)
  assert.equal(h.lastRank?.mine?.rankText, '第 2 名', '我的名次来自服务端下发的 myRank')
  assert.deepEqual(h.lastRank?.rows.map(r => r.mine), [false, true], '按 id 标出我自己那一行')
})

test('分页：下一页按服务端回显的 page 推进；hasMore=false 时再点也不发请求', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/rank/list', {
    type: 'KILL', entries: [{ rank: 21, id: 'P7', name: '丙', value: 5, tag: null }],
    myRank: 21, myValue: 5, page: 1, pageSize: 20, hasMore: true,
  })
  await h.root.openRankTab('KILL')
  assert.equal(h.lastRank?.canNext, true, '服务端说还有下一页')

  // 第二页：服务端把这页回成 2，并且没有更多了
  h.http.overrides.set('/rank/list', {
    type: 'KILL', entries: [{ rank: 41, id: 'P8', name: '丁', value: 4, tag: null }],
    myRank: 21, myValue: 5, page: 2, pageSize: 20, hasMore: false,
  })
  await h.root.rankNextPage()
  const second = h.http.calls.filter(c => c.path === '/rank/list').at(-1)
  assert.equal(second?.query.get('page'), '2')
  assert.equal(h.lastRank?.pageText, '第 2 页')
  assert.equal(h.lastRank?.canNext, false)

  // 到底了再点：不发请求（客户端只是照 hasMore 办事，不猜最后一页在哪）
  const before = h.http.countOf('/rank/list')
  await h.root.rankNextPage()
  assert.equal(h.http.countOf('/rank/list'), before, 'hasMore=false 时翻页是空操作')

  // 换一张榜：页码必须回到第 1 页，否则玩家会看到某张榜的"第 2 页"却说不出为什么
  await h.root.openRankTab('ALLIANCE')
  const switched = h.http.calls.filter(c => c.path === '/rank/list').at(-1)
  assert.equal(switched?.query.get('page'), '1')
  assert.equal(switched?.query.get('type'), 'ALLIANCE')
})

test('榜拉不到时：把服务端的理由放到提示行，且不把上一份榜清空（清空会被读成"榜没了"）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openRankTab('POWER')
  assert.equal(h.lastRank?.noticeText, null)

  h.http.failPaths.add('/rank/list')
  await h.root.openRankTab('POWER')
  assert.equal(h.lastRank?.noticeText, '服务繁忙', '业务拒绝的理由原样进提示行')
  assert.equal(h.lastRank?.rows.length, 2, '拉不到不等于榜没了：上一次的行留在原地')
  assert.equal(h.errors.some(e => e[0] === 'rank'), true, '面板读取失败也要进统一的上报口')
})

test('赛季页：切到赛季页签才拉 /season/status，不拉榜，也不把上一张榜带过来', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('power')
  assert.equal(h.http.countOf('/season/status'), 0, '打开战力页不该顺手拉赛季（首屏预算）')

  await h.root.openRankTab('POWER')
  assert.equal(h.http.countOf('/season/status'), 0, '看榜不拉赛季（两个数据源各管各的）')

  h.events.length = 0
  await h.root.openRankTab('SEASON')
  assert.equal(h.http.countOf('/season/status'), 1)
  assert.equal(h.http.countOf('/rank/list'), 1, '赛季页不发榜单请求')
  assert.equal(h.lastRank?.activeKey, 'SEASON')
  assert.equal(h.lastRank?.rows.length, 0, '赛季页签下不画榜行（手里那张榜属于上一个页签）')
  assert.equal(h.lastSeason?.visible, true)
  assert.deepEqual(h.lastSeason?.gates.map(g => g.allowed), [true, false, true])
  assert.equal(h.lastSeason?.phaseText, '立盟期 · 还剩 5 天', '倒计时用服务端两个时刻相减')
  assert.equal(h.events.some(e => e.name === 'season_view'), true, '看赛季页要上报')
  assert.equal(h.events.some(e => e.name === 'rank_view' && e.params.type === 'SEASON'), false,
    'season_view 不许混进 rank_view（看板上"哪张榜"那一栏会多出一个假榜）')
})

test('赛季页：拉不到时理由原样进说明行且不清空；未启用赛季时整块收起（不画"第 0 天"）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openRankTab('SEASON')
  assert.equal(h.lastSeason?.visible, true)

  h.http.failPaths.add('/season/status')
  await h.root.openRankTab('SEASON')
  assert.match(h.lastSeason?.noticeText ?? '', /服务繁忙/, '服务端的理由原样进说明行')
  assert.equal(h.lastSeason?.visible, true, '拉不到不等于赛季没了：上一次那份留在原地')
  assert.equal(h.errors.some(e => e[0] === 'season'), true, '面板读取失败也要进统一的上报口')

  // 未启用赛季：phase 与日期一律 null（服务端口径），面板整块收起
  h.http.failPaths.delete('/season/status')
  h.http.overrides.set('/season/status', {
    seasonId: '', phase: null, seasonStartAt: null, dayIndex: null, totalDays: 45,
    phaseEndAt: null, allowsPvp: true, allowsCapitalWar: false, readOnly: false,
    glory: null, myRank: null, serverNow: SERVER_NOW,
  })
  await h.root.openRankTab('SEASON')
  assert.equal(h.lastSeason?.visible, false)
  assert.match(h.lastSeason?.noticeText ?? '', /尚未启用赛季/)
  assert.equal(h.lastSeason?.titleText, '', '收起时不留一个"第 0 天"的标题')
})

test('研究页：打开才拉 /tech/list、上报 tech_view，判定字段原样下发（客户端不自己判）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  assert.equal(h.http.countOf('/tech/list'), 0, '没打开研究页不该拉科技列表')

  h.events.length = 0
  await h.root.openTech()
  assert.equal(h.http.countOf('/tech/list'), 1)
  assert.deepEqual(h.techReveals, [true], '学院入口明确打开研究面板')
  assert.deepEqual(h.events.map(e => e.name), ['tech_view'], '打开研究页要上报')
  assert.equal(h.lastTech?.rows.length, 2, '行数与服务端给的条数一致（未解锁的也画）')
  assert.equal(h.lastTech?.academyText, '学院 2 级')
  assert.equal(h.lastTech?.rows[0]?.effectText, '木材产量 +4%/级')
  assert.equal(h.lastTech?.rows[1]?.reasonText, '学院等级不足', '拒绝原因来自服务端的 blockedReason')
  assert.equal(h.lastTech?.rows[1]?.costText, '铁矿 900', '被拒的行也把成本摊开')
})

test('研究页关闭后才完成的打开读取不能重新下发可见页面', async () => {
  const h = harness()
  const release = h.http.hold('/tech/list')
  const opening = h.root.openTech()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/tech/list'), 1)

    h.root.closeTech()
    release()
    await opening

    assert.equal(h.lastTech, null)
    assert.deepEqual(h.techReveals, [], '关闭后的迟到响应不能再次显示科技页')
  } finally {
    release()
    await opening
  }
})

for (const opened of [false, true]) {
  test(`科技场景销毁时丢弃${opened ? '已打开' : '隐藏'}页面的通用刷新`, async () => {
    const h = harness()
    await h.root.refresh('tech')
    if (opened) await h.root.openTech()
    const caches = h.root as unknown as { techResp: unknown, techNotice: unknown }
    const techBefore = caches.techResp
    const noticeBefore = caches.techNotice
    const viewBefore = h.lastTech
    const revealsBefore = [...h.techReveals]
    h.http.overrides.set('/tech/list', {
      ...(ROUTES['/tech/list'] as Record<string, unknown>),
      techs: [],
      academyLevel: 9,
    })
    const release = h.http.hold('/tech/list')
    const refreshing = h.root.refresh('tech')
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      h.root.destroyTechScene()
      release()
      await refreshing

      assert.strictEqual(caches.techResp, techBefore, '已销毁场景的通用刷新不能改写科技缓存')
      assert.strictEqual(caches.techNotice, noticeBefore)
      assert.strictEqual(h.lastTech, viewBefore, '已销毁场景不能接收新的面板')
      assert.deepEqual(h.techReveals, revealsBefore)
    } finally {
      release()
      await refreshing
    }
  })
}

test('科技场景销毁后，通用串行刷新不能再进入科技子项', async () => {
  const h = harness()
  await h.root.openTech()
  const techReadsBefore = h.http.countOf('/tech/list')
  const release = h.http.hold('/resource/detail')
  const refreshing = h.root.refresh('resources', 'tech')
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    h.root.destroyTechScene()
    release()
    await refreshing

    assert.equal(h.http.countOf('/tech/list'), techReadsBefore, '销毁后才轮到的科技子项不得发送请求')
    await h.root.refresh('tech')
    assert.equal(h.http.countOf('/tech/list'), techReadsBefore, '销毁后新触发的后台刷新也不得发送请求')
  } finally {
    release()
    await refreshing
  }
})

test('切换登录会话时立即清空科技缓存并关闭旧面板', async () => {
  const h = harness()
  assert.equal(await h.root.start('dev-tech-session-a', '甲'), true)
  await h.root.openTech()
  assert.ok((h.lastTech?.rows.length ?? 0) > 0)

  const resetsBeforeSwitch = h.techResetCalls
  const switching = h.root.start('dev-tech-session-b', '乙')
  assert.equal(h.lastTech, null, '登录开始时就应关闭并清除旧账号的实际面板')
  assert.equal(h.techResetCalls, resetsBeforeSwitch + 1)
  assert.equal(await switching, true)

  h.http.bizFailNext = { code: 4003, msg: '科技列表读取失败', detail: '新账号暂时无法读取科技' }
  await h.root.openTech()
  const failedReadView = h.lastTech as TechPanelView | null
  assert.deepEqual(failedReadView?.rows, [], '新账号列表失败时不能沿用旧账号的科技行')
  assert.equal(failedReadView?.noticeText, '新账号暂时无法读取科技')
})

for (const action of ['研究', '取消研究', '加速研究'] as const) {
  test(`科技场景销毁时丢弃${action}后的迟到科技回读并停止后续请求`, async () => {
    const h = harness()
    if (action !== '研究') {
      h.http.overrides.set('/tech/list', {
        ...(ROUTES['/tech/list'] as Record<string, unknown>),
        queue: {
          techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
          totalSeconds: 300, remainingSeconds: 300,
        },
      })
    }
    if (action === '加速研究') {
      h.http.overrides.set('/bag/list', {
        items: [{ itemId: 'research-speedup-test', name: '研究令', type: 'SPEEDUP', rarity: 'R',
          count: 1, stackMax: 99, sortKey: 1, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null }],
        capacityUsed: 1, capacityMax: 100,
      })
    }
    await h.root.openTech()
    if (action === '加速研究') await h.root.refresh('bag')
    const caches = h.root as unknown as { techResp: unknown, bagResp: unknown, resourceResp: unknown }
    const techBefore = caches.techResp
    const bagBefore = caches.bagResp
    const resourcesBefore = caches.resourceResp
    const bagReadsBefore = h.http.countOf('/bag/list')
    const resourceReadsBefore = h.http.countOf('/resource/detail')
    const release = h.http.hold('/tech/list')
    let operation: Promise<void>
    if (action === '研究') {
      operation = h.root.researchTech('tech_agri_wood')
    } else if (action === '取消研究') {
      operation = h.root.cancelResearch()
    } else {
      operation = h.root.speedUpResearch('research-speedup-test', 1)
    }
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(h.http.countOf('/tech/list'), 2, '成功写入后应已开始科技回读')

      h.root.destroyTechScene()
      release()
      await operation

      assert.strictEqual(caches.techResp, techBefore, '销毁场景后的迟到响应不能改写科技缓存')
      assert.strictEqual(caches.bagResp, bagBefore, '科技回读被销毁后不能开始背包请求')
      assert.strictEqual(caches.resourceResp, resourcesBefore, '科技回读被销毁后不能开始资源请求')
      assert.equal(h.http.countOf('/bag/list'), bagReadsBefore)
      assert.equal(h.http.countOf('/resource/detail'), resourceReadsBefore)
    } finally {
      release()
      await operation
    }
  })
}

test('科技场景销毁时丢弃迟到的背包回读并停止资源请求', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  h.http.overrides.set('/bag/list', { items: [], capacityUsed: 0, capacityMax: 100 })
  await h.root.openTech()
  await h.root.refresh('bag')
  const caches = h.root as unknown as { bagResp: unknown }
  const bagBefore = caches.bagResp
  h.http.overrides.set('/bag/list', {
    items: [{ itemId: 'research-speedup-test', name: '研究令', type: 'SPEEDUP', rarity: 'R',
      count: 1, stackMax: 99, sortKey: 1, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null }],
    capacityUsed: 1, capacityMax: 100,
  })
  const bagReadsBefore = h.http.countOf('/bag/list')
  const resourceReadsBefore = h.http.countOf('/resource/detail')
  const release = h.http.hold('/bag/list')
  const speeding = h.root.speedUpResearch('research-speedup-test', 1)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/bag/list'), bagReadsBefore + 1, '科技刷新后应已开始背包回读')

    h.root.destroyTechScene()
    release()
    await speeding

    assert.strictEqual(caches.bagResp, bagBefore, '销毁场景后的迟到响应不能改写背包缓存')
    assert.equal(h.http.countOf('/resource/detail'), resourceReadsBefore, '销毁场景后不得继续请求资源')
  } finally {
    release()
    await speeding
  }
})

test('科技场景销毁时丢弃迟到的资源回读', async () => {
  const h = harness()
  await h.root.openTech()
  await h.root.refresh('resources')
  const caches = h.root as unknown as { resourceResp: unknown }
  const resourcesBefore = caches.resourceResp
  const resourceReadsBefore = h.http.countOf('/resource/detail')
  const release = h.http.hold('/resource/detail')
  const researching = h.root.researchTech('tech_agri_wood')
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/resource/detail'), resourceReadsBefore + 1, '科技刷新后应已开始资源回读')

    h.root.destroyTechScene()
    release()
    await researching

    assert.strictEqual(caches.resourceResp, resourcesBefore, '销毁场景后的迟到响应不能改写资源缓存')
  } finally {
    release()
    await researching
  }
})

test('研究页并发读取逆序返回时，较早读取不能覆盖较新打开的状态', async () => {
  const h = harness()
  const route = ROUTES['/tech/list'] as Record<string, unknown>
  h.http.queueResponses('/tech/list',
    { ...route, academyLevel: 5 },
    { ...route, academyLevel: 9 })
  const releaseOld = h.http.hold('/tech/list')
  const oldOpen = h.root.openTech()
  let releaseNew = () => {}
  let newOpen: Promise<void> = Promise.resolve()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    releaseNew = h.http.hold('/tech/list')
    newOpen = h.root.openTech()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/tech/list'), 2)

    releaseNew()
    await newOpen
    assert.equal(h.lastTech?.academyText, '学院 9 级')

    releaseOld()
    await oldOpen
    assert.equal(h.lastTech?.academyText, '学院 9 级', '较早的学院等级不能覆盖新状态')
  } finally {
    releaseOld()
    releaseNew()
    await Promise.all([oldOpen, newOpen])
  }
})

test('旧登录会话的研究读取迟到时不能重新显示旧账号面板', async () => {
  const h = harness()
  await h.root.start('dev-tech-session-a', '甲')
  await h.root.openTech()
  const releaseOld = h.http.hold('/tech/list')
  const oldOpen = h.root.openTech()
  let releaseLogin = () => {}
  let newLogin: Promise<boolean> = Promise.resolve(false)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    releaseLogin = h.http.hold('/player/init')
    newLogin = h.root.start('dev-tech-session-b', '乙')
    await new Promise<void>(resolve => setImmediate(resolve))
    releaseLogin()
    assert.equal(await newLogin, true)

    releaseOld()
    await oldOpen
    assert.equal(h.lastTech, null, '已切换账号后，旧会话的迟到响应不能重新显示面板')
    assert.deepEqual(h.techReveals, [true], '旧会话的迟到响应不能再次下发科技页')
  } finally {
    releaseOld()
    releaseLogin()
    await Promise.all([oldOpen, newLogin])
  }
})

test('研究请求在科技页重开后成功时重读当前页状态', async () => {
  const h = harness()
  const route = ROUTES['/tech/list'] as Record<string, unknown>
  const afterResearch = {
    ...route,
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  }
  h.http.queueResponses('/tech/list', route, route, afterResearch)
  const release = h.http.hold('/tech/research')
  const opening = h.root.openTech()
  await opening
  const researching = h.root.researchTech('tech_agri_wood')
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    h.root.closeTech()
    await h.root.openTech()

    release()
    await researching
    assert.equal(h.lastTech?.queueText, '正在研究 屯田令 · 5 分', '成功写入后的重读应更新当前打开的页面')
  } finally {
    release()
    await researching
  }
})

test('重开的科技列表读取尚未完成时研究成功，最新读取仍负责显示页面', async () => {
  const h = harness()
  await h.root.openTech()
  const releaseResearch = h.http.hold('/tech/research')
  const researching = h.root.researchTech('tech_agri_wood')
  let releaseOpenRead = () => {}
  let opening: Promise<void> = Promise.resolve()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    h.root.closeTech()
    releaseOpenRead = h.http.hold('/tech/list')
    opening = h.root.openTech()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/tech/list'), 2)

    releaseResearch()
    await researching
    assert.deepEqual(h.techReveals, [true, true], '刷新取代尚未完成的打开读取时仍须保留显示意图')

    releaseOpenRead()
    await opening
  } finally {
    releaseResearch()
    releaseOpenRead()
    await Promise.all([researching, opening])
  }
})

for (const action of ['研究', '取消研究', '加速研究'] as const) {
  test(`科技${action}写入失败时在科技面板显示服务端说明`, async () => {
    const h = harness()
    h.http.overrides.set('/tech/list', {
      ...(ROUTES['/tech/list'] as Record<string, unknown>),
      queue: {
        techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
        totalSeconds: 300, remainingSeconds: 300,
      },
    })
    if (action === '加速研究') {
      h.http.overrides.set('/bag/list', {
        items: [{ itemId: 'research-speedup-test', name: '研究令', type: 'SPEEDUP', rarity: 'R',
          count: 1, stackMax: 99, sortKey: 1, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null }],
        capacityUsed: 1, capacityMax: 100,
      })
    }
    await h.root.openTech()
    if (action === '加速研究') await h.root.refresh('bag')

    h.http.bizFailNext = { code: 4003, msg: '科技操作被拒绝', detail: '服务端给出的研究失败原因' }
    if (action === '研究') {
      await h.root.researchTech('tech_agri_wood')
    } else if (action === '取消研究') {
      await h.root.cancelResearch()
    } else {
      h.root.requestResearchSpeedUp()
      h.pickResearchSpeedup('research-speedup-test', 1)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    }

    assert.equal(h.lastTech?.noticeText, '服务端给出的研究失败原因')
    assert.ok(h.errors.some(([panel]) => panel === 'tech'))
  })
}

test('点「研究」：一次 POST、带幂等键，成功后重拉列表与资源两份账', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openTech()

  await h.root.researchTech('tech_agri_wood')

  const calls = h.http.calls.filter(c => c.path === '/tech/research')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.techId, 'tech_agri_wood')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0,
    '扣资源的写口没有幂等键 = 弱网重投会扣两次')
  // 队列与余额都变了：不重拉的话面板停在"没在研究、钱还在"的旧世界上
  assert.equal(h.http.countOf('/tech/list'), 2, '开始研究后要重拉列表（队列那一行是服务端算的）')
  assert.equal(h.http.countOf('/resource/detail'), 2, '开始研究后要重拉资源（扣了钱）')
})

test('服务端说不能研究的那一行：一个请求都不发，把那句原因原样报出来', async () => {
  const h = harness()
  await h.root.openTech()
  const total = h.http.calls.length

  await h.root.researchTech('tech_mil_attack')

  assert.equal(h.http.calls.length, total, '灰着的行点下去不该发出请求')
  assert.equal(h.errors.length, 1)
  assert.equal(h.errors[0]?.[1], '学院等级不足', '原因用服务端给的那句，不自己编')
})

test('研究一行是一条埋点，带目标等级（长线养成要看卡在哪一级不动）', async () => {
  const h = harness()
  await h.root.openTech()
  h.events.length = 0

  await h.root.researchTech('tech_agri_wood')

  assert.deepEqual(h.events.filter(e => e.name === 'tech_research'),
    [{ name: 'tech_research', params: { techId: 'tech_agri_wood', nextLevel: '4' } }])
})

test('研究页：拉不到时理由原样进说明行，且不把上一次那份清空', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openTech()
  assert.equal(h.lastTech?.noticeText, null)

  h.http.failPaths.add('/tech/list')
  await h.root.openTech()
  assert.equal(h.lastTech?.noticeText, '服务繁忙', '服务端给的理由原样进说明行')
  assert.equal(h.lastTech?.rows.length, 2, '拉不到不等于科技树没了：上一次那份留着')
  assert.equal(h.errors.some(e => e[0] === 'tech'), true, '面板读取失败也要进统一的上报口')
})

const equipPath = '/equip/instances'
const equipRows = (ROUTES[equipPath] as { instances: Record<string, unknown>[] }).instances
const equipSnapshot = 'ab'.repeat(32)
function equipPage(offset: number, change: Record<string, unknown> = {}) {
  return { instances: [equipRows[offset]], offset, totalCount: 2, snapshot: equipSnapshot,
    serverNow: SERVER_NOW + offset, ...change }
}

function holdEquipTail(h: Harness) {
  h.http.queueResponses(equipPath, equipPage(0), equipPage(1))
  const get = h.http.get.bind(h.http)
  let release!: () => void, started!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  h.http.get = async (url, headers) => {
    const response = await get(url, headers)
    const parsed = new URL(url)
    if (parsed.pathname === equipPath && parsed.searchParams.has('offset')) {
      started()
      await gate
    }
    return response
  }
  return { waiting, release }
}

test('装备分页：同号、同快照收齐才显示，按已收件数续读，末页穿戴和强化字段进入面板', async () => {
  const h = harness()
  const player = randomUUID()
  await powerSessionLogin(h, player)
  const held = holdEquipTail(h)
  const reading = h.root.openEquip('hero_guanyu')
  await held.waiting
  assert.equal(h.attached.includes('equip'), false)
  const calls = h.http.calls.filter(c => c.path === equipPath)
  assert.deepEqual(calls.map(c => Object.fromEntries(c.query)), [
    { paged: 'true' }, { paged: 'true', offset: '1', snapshot: equipSnapshot },
  ])
  assert.deepEqual(calls.map(c => c.headers['X-Player-Id']), [player, player])
  held.release()
  await reading
  const view = h.lastEquip
  assert.deepEqual(view?.rows.map(r => [r.uid, r.actionText, r.canForge]),
    [['eq-1', '装备', true], ['eq-2', '卸下', false]])
  assert.equal(h.attached.filter(v => v === 'equip').length, 1)
  h.http.queueResponses(equipPath, equipPage(0, { totalCount: 0, instances: [] }))
  await h.root.openEquip()
  assert.equal(h.lastEquip?.noticeText, '还没有装备')
})

test('装备分页：坏续页、缺字段、重复实例与中途回退旧协议均保留同会话上次完整清单', async () => {
  const h = harness()
  await powerSessionLogin(h)
  await h.root.openEquip()
  const original = h.lastEquip?.rows
  assert.equal(original?.length, 2)
  const badTails = [
    equipPage(1, { instances: [] }), equipPage(1, { instances: [equipRows[0]] }),
    equipPage(1, { instances: equipRows }), equipPage(1, { offset: 0 }), equipPage(1, { offset: 2 }),
    equipPage(1, { totalCount: 3 }), equipPage(1, { snapshot: '0'.repeat(64) }),
    equipPage(1, { serverNow: SERVER_NOW - 1 }), ROUTES[equipPath],
    ...[{ name: undefined }, { slot: '?' }, { equipId: '' }, { rarity: '?' }, { uid: 'e'.repeat(33) },
      { forgeMax: 0 }, { forgeLevel: -1 }, { commandFixed: 0.5 }, { wisdomFixed: -1 }, { mightFixed: undefined },
      { nextCostIron: Number.MAX_SAFE_INTEGER + 1 }, { blockReason: '?' }, { canForge: 0 }, { wornByHeroId: 0 }]
      .map(fields => equipPage(1, { instances: [{ ...equipRows[1], ...fields }] })),
  ]
  for (const tail of badTails) {
    const before = h.errors.length
    h.http.queueResponses(equipPath, equipPage(0), tail)
    await h.root.openEquip()
    assert.equal(h.errors.length, before + 1, JSON.stringify(tail))
    assert.deepEqual(h.lastEquip?.rows, original)
    assert.ok(h.lastEquip?.noticeText)
  }
  for (const change of [{ snapshot: undefined }, { totalCount: null }, { snapshot: 'x' }, { offset: -1 }]) {
    const before = h.http.countOf(equipPath)
    h.http.queueResponses(equipPath, equipPage(0, change))
    await h.root.openEquip()
    assert.equal(h.http.countOf(equipPath), before + 1)
    assert.deepEqual(h.lastEquip?.rows, original)
    assert.ok(h.lastEquip?.noticeText)
  }
})

test('装备分页：切号后首读失败不显示前任装备，登录等待及失败后不借用旧身份', async () => {
  const h = harness()
  await powerSessionLogin(h)
  await h.root.openEquip('hero_guanyu')
  assert.equal(h.lastEquip?.rows.length, 2)
  await powerSessionLogin(h)
  h.http.failPaths.add(equipPath)
  await h.root.openEquip()
  assert.deepEqual(h.lastEquip?.rows, [])
  const release = h.http.hold('/player/init')
  const login = powerSessionLogin(h)
  const before = h.http.countOf(equipPath)
  await h.root.openEquip()
  h.http.failPaths.add('/player/init')
  release()
  assert.equal(await login, false)
  await h.root.refresh('equip')
  assert.equal(h.http.countOf(equipPath), before)
  assert.equal(h.lastEquip, null)
})

test('装备分页：同号重登或换号时撤销旧末页，不重画也不向新会话报错', async () => {
  for (const same of [true, false]) {
    const h = harness(), player = randomUUID()
    await powerSessionLogin(h, player)
    const held = holdEquipTail(h)
    const pending = h.root.openEquip()
    await held.waiting
    await powerSessionLogin(h, same ? player : randomUUID())
    const before = [h.errors.length, h.attached.length]
    held.release()
    await pending
    assert.deepEqual([h.errors.length, h.attached.length], before)
    assert.equal(h.lastEquip, null)
  }
})

test('装备分页：旧穿戴、卸下、强化回执不能触发新会话的错误提示或补拉', async () => {
  for (const action of ['wear', 'takeOff', 'forge']) {
    const h = harness()
    await powerSessionLogin(h)
    await h.root.openEquip('hero_guanyu')
    const path = action === 'forge' ? '/equip/forge' : '/hero/equip'
    const release = h.http.hold(path)
    const pending = action === 'forge' ? h.root.forgeEquip('eq-1')
      : action === 'wear' ? h.root.equipWear('eq-1', 'WEAPON') : h.root.equipTakeOff('ARMOR')
    assert.equal(h.http.countOf(path), 1)
    await powerSessionLogin(h)
    const before = [h.errors.length, h.http.calls.length]
    release()
    await pending
    assert.deepEqual([h.errors.length, h.http.calls.length], before)
    assert.equal(h.lastEquip, null)
  }
})

test('装备分页：同会话先发请求的末页迟到，不覆盖后发的完整清单', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const held = holdEquipTail(h)
  const pending = h.root.openEquip()
  await held.waiting
  h.http.queueResponses(equipPath, equipPage(0, { instances: [], totalCount: 0 }))
  await h.root.openEquip()
  held.release()
  await pending
  assert.deepEqual(h.lastEquip?.rows, [])
  assert.equal(h.attached.filter(v => v === 'equip').length, 1)
})

test('装备页：打开才拉 /equip/instances、上报 equip_view，穿没穿不印 heroId', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  assert.equal(h.http.countOf('/equip/instances'), 0, '没打开装备页不该拉实例列表')

  h.events.length = 0
  await h.root.openEquip()
  assert.equal(h.http.countOf('/equip/instances'), 1)
  assert.deepEqual(h.events.map(e => e.name), ['equip_view'], '打开装备页要上报')
  assert.equal(h.lastEquip?.rows.length, 2)
  assert.equal(h.lastEquip?.summaryText, '已装备 1 / 共 2 件')
  assert.equal(h.lastEquip?.rows[0]?.costText, '强化消耗 铁矿 480')
  assert.equal(h.lastEquip?.rows[1]?.reasonText, '已满级', '拒绝原因来自服务端的 blockReason')
  assert.equal(h.lastEquip?.rows[1]?.wornText, '已装备')
  assert.equal(JSON.stringify(h.lastEquip?.rows).includes('hero_guanyu'), false,
    '面板数据里不许出现 heroId（id 不是名字，#255 同族）')
})

test('装备页：拉不到时理由原样进说明行，且不把上一次那份清空', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.openEquip()
  assert.equal(h.lastEquip?.noticeText, null)

  h.http.failPaths.add('/equip/instances')
  await h.root.openEquip()
  assert.equal(h.lastEquip?.noticeText, '服务繁忙')
  assert.equal(h.lastEquip?.rows.length, 2, '拉不到不等于装备没了：上一次那份留着')
  assert.equal(h.errors.some(e => e[0] === 'equip'), true, '面板读取失败也要进统一的上报口')
})

test('武将升星：点一下发 /hero/starUp 并回读武将与背包（碎片扣了要看得见）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.events.length = 0

  await h.root.heroStarUp('hero_1')
  const call = h.http.calls.filter(c => c.path === '/hero/starUp').at(-1)
  assert.equal(call?.body.heroId, 'hero_1', '升星只带 heroId（不需要先选道具）')
  assert.match(String(call?.body.requestId), /^req-/, '幂等键由编排层注入，不给面板漏填的机会')
  assert.equal(h.http.countOf('/hero/list') >= 1, true, '升星后重读武将列表')
  assert.equal(h.http.countOf('/bag/list') >= 1, true, '碎片在背包里：不重读背包玩家会看到碎片没扣')
  assert.deepEqual(
    h.events.filter(e => e.name === 'hero_star_up').map(e => e.params.heroId), ['hero_1'])
})

test('武将升星被拒时把服务端的理由报出来，且不假装刷新过', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.failPaths.add('/hero/starUp')
  const heroBefore = h.http.countOf('/hero/list')

  await h.root.heroStarUp('hero_1')
  assert.equal(h.errors.some(e => e[0] === 'hero' && e[1] === '服务繁忙'), true,
    '失败要把服务端给的理由放进统一上报口')
  assert.equal(h.http.countOf('/hero/list'), heroBefore, '被拒时不重读列表（不掩盖失败，也省一次请求）')
})

test('装备库：带着武将进来才出换装动作，穿/卸各发一条 /hero/equip 并回读两边', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'hero_guanyu', name: '关羽' }], lineups: [],
  })
  await h.root.refresh('hero')

  await h.root.openEquip('hero_guanyu')
  assert.equal(h.lastEquip?.targetText, '给 关羽 换装', '名字来自服务端给的武将列表，不印 id')
  assert.deepEqual(h.lastEquip?.rows.map(r => r.actionText), ['装备', '卸下'])

  h.events.length = 0
  await h.root.equipWear('eq-1', 'WEAPON')
  const wear = h.http.calls.filter(c => c.path === '/hero/equip').at(-1)
  assert.equal(wear?.body.heroId, 'hero_guanyu')
  assert.equal(wear?.body.slot, 'WEAPON')
  assert.equal(wear?.body.equipUid, 'eq-1')
  assert.equal(h.http.countOf('/equip/instances') >= 2, true, '穿完要重读装备库（这件在谁身上）')
  assert.equal(h.http.countOf('/hero/list') >= 2, true, '穿完要重读武将列表（谁穿了什么）')
  assert.deepEqual(
    h.events.filter(e => e.name === 'hero_equip').map(e => [e.params.action, e.params.slot]),
    [['wear', 'WEAPON']])

  await h.root.equipTakeOff('ARMOR')
  const off = h.http.calls.filter(c => c.path === '/hero/equip').at(-1)
  assert.equal(off?.body.equipUid, null, '卸下 = equipUid 为 null（服务端口径）')
  assert.deepEqual(
    h.events.filter(e => e.name === 'hero_equip').map(e => e.params.action), ['wear', 'takeOff'])
})

test('升级弹层：候选只取经验道具，加减后确认发一条 /hero/levelUp 并回读武将与背包', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'hero_guanyu', name: '关羽' }], lineups: [],
  })
  await h.root.refresh('hero')
  h.http.overrides.set('/bag/list', {
    items: [
      { itemId: 'item_hero_exp_s', name: '小经验书', type: 'MATERIAL', rarity: 'R',
        obtainFrom: '主线任务', count: 5, stackMax: 99, sortKey: 10, effectKind: 'GRANT_HERO_EXP' },
      { itemId: 'item_hero_skillbook_main', name: '技能书', type: 'MATERIAL', rarity: 'R',
        obtainFrom: '活动', count: 3, stackMax: 99, sortKey: 11, effectKind: 'UP_HERO_SKILL' },
    ],
  })
  await h.root.refresh('bag')

  await h.root.openExpPick('hero_guanyu')
  assert.equal(h.lastExpPick?.heroName, '关羽', '名字取自服务端给的武将列表')
  assert.deepEqual(h.lastExpPick?.view.rows.map(r => r.itemId), ['item_hero_exp_s'],
    '同 type 的技能书不进候选（按 effectKind 筛）')
  assert.equal(h.lastExpPick?.view.canSend, false, '默认全 0，不发')

  h.root.bumpExpPick('item_hero_exp_s', 1)
  assert.equal(h.lastExpPick?.view.totalPicked, 1)
  assert.equal(h.lastExpPick?.view.canSend, true)

  h.events.length = 0
  await h.root.confirmExpPick()
  const call = h.http.calls.filter(c => c.path === '/hero/levelUp').at(-1)
  assert.equal(call?.body.heroId, 'hero_guanyu')
  assert.deepEqual(call?.body.expItems, [{ itemId: 'item_hero_exp_s', count: 1 }],
    '只带选了的那些（0 的不上报）')
  assert.equal(h.http.countOf('/hero/list') >= 2, true, '喂完重读武将（等级变了）')
  assert.equal(h.http.countOf('/bag/list') >= 2, true, '喂完重读背包（书少了）')
  assert.deepEqual(h.events.filter(e => e.name === 'hero_level_up').map(e => e.params.kinds), ['1'])
})

test('升级弹层：一件都没选时确认是空操作（不发一个注定被拒的请求）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/bag/list', {
    items: [{ itemId: 'item_hero_exp_s', name: '小经验书', type: 'MATERIAL', rarity: 'R',
      obtainFrom: '主线任务', count: 5, stackMax: 99, sortKey: 10, effectKind: 'GRANT_HERO_EXP' }],
  })
  await h.root.refresh('bag')
  await h.root.openExpPick('hero_1')

  const before = h.http.countOf('/hero/levelUp')
  await h.root.confirmExpPick()
  assert.equal(h.http.countOf('/hero/levelUp'), before, '全 0 不发')
  assert.equal(h.lastExpPick?.view.canSend, false, '弹层上那个键也该是灰的')
})

/** 两块觉醒石 + 一件同 type 的经验书（后者不该进觉醒候选）。 */
function awakenBag(): Record<string, unknown> {
  return {
    items: [
      { itemId: 'item_hero_awaken_1', name: '觉醒石·初阶', type: 'MATERIAL', rarity: 'SR',
        obtainFrom: '赛季通行证', count: 4, stackMax: 999, sortKey: 10, effectKind: 'AWAKEN_HERO' },
      { itemId: 'item_hero_awaken_2', name: '觉醒石·高阶', type: 'MATERIAL', rarity: 'SSR',
        obtainFrom: '限定活动', count: 1, stackMax: 999, sortKey: 11, effectKind: 'AWAKEN_HERO' },
      { itemId: 'item_hero_exp_s', name: '小经验书', type: 'MATERIAL', rarity: 'R',
        obtainFrom: '主线任务', count: 5, stackMax: 99, sortKey: 12, effectKind: 'GRANT_HERO_EXP' },
    ],
  }
}

test('觉醒弹层：两块石都列出来但只点亮这一阶认的那块，确认发一条 /hero/awaken 并回读两边', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'hero_guanyu', name: '关羽', awaken: 0, maxAwaken: 3 }], lineups: [],
  })
  h.http.overrides.set('/bag/list', awakenBag())
  await h.root.refresh('hero')
  await h.root.refresh('bag')

  await h.root.openAwakenPick('hero_guanyu')
  assert.equal(h.lastAwakenPick?.heroName, '关羽', '名字取自服务端给的武将列表')
  assert.deepEqual(h.lastAwakenPick?.view.rows.map(r => [r.itemId, r.usable]),
    [['item_hero_awaken_1', true], ['item_hero_awaken_2', false]],
    '第 1 阶只认初阶石，而经验书压根不进候选')
  assert.equal(h.lastAwakenPick?.view.stageText, '第 0 阶 → 第 1 阶（共 3 阶）',
    '进度两个数都来自 HeroView，客户端不自己臆造上限')
  assert.equal(h.lastAwakenPick?.view.canSend, false, '还没选石不给发')

  h.root.pickAwakenItem('item_hero_awaken_2')
  assert.equal(h.lastAwakenPick?.view.selectedItemId, null,
    '灰掉的那块点了也不算选中：发出去只是白拿一条拒绝')
  h.root.pickAwakenItem('item_hero_awaken_1')
  assert.equal(h.lastAwakenPick?.view.canSend, true)

  h.events.length = 0
  await h.root.confirmAwakenPick()
  const call = h.http.calls.filter(c => c.path === '/hero/awaken').at(-1)
  assert.equal(call?.body.heroId, 'hero_guanyu')
  assert.equal(call?.body.itemId, 'item_hero_awaken_1', '单选：只带选中的那一块')
  assert.equal(call?.body.skillSlot, null, 'skillSlot 归技能线用，觉醒必须显式给 null')
  assert.equal(h.http.countOf('/hero/list') >= 2, true, '觉醒完重读武将（阶数变了）')
  assert.equal(h.http.countOf('/bag/list') >= 2, true, '觉醒完重读背包（石头少了）')
  assert.deepEqual(h.events.filter(e => e.name === 'hero_awaken').map(e => e.params),
    [{ heroId: 'hero_guanyu', itemId: 'item_hero_awaken_1', tier: '1' }])
})

test('觉醒弹层：已达上限时两块石都灰、确认是空操作（不发注定被拒的请求）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'hero_guanyu', name: '关羽', awaken: 3, maxAwaken: 3 }], lineups: [],
  })
  h.http.overrides.set('/bag/list', awakenBag())
  await h.root.refresh('hero')
  await h.root.refresh('bag')

  await h.root.openAwakenPick('hero_guanyu')
  assert.equal(h.lastAwakenPick?.view.stageText, '已达觉醒上限 3 阶',
    '满阶还写"第 3 阶 → 第 4 阶"就是把玩家往一个注定失败的请求上推')
  assert.equal(h.lastAwakenPick?.view.rows.every(r => !r.usable), true)
  h.root.pickAwakenItem('item_hero_awaken_1')

  const before = h.http.countOf('/hero/awaken')
  await h.root.confirmAwakenPick()
  assert.equal(h.http.countOf('/hero/awaken'), before)
})

/** 一档还差 38 片、一档刚好凑够（两名候选），外加一名已被排除的假设：候选由服务端给，这里不判拥有与否。 */
function composeHeroList(): Record<string, unknown> {
  return {
    heroes: [], lineups: [], troopCap: 360, troopsInUse: 0, serverNow: SERVER_NOW,
    fragments: [
      {
        itemId: 'item_mat_hero_frag_sr', name: 'SR 武将碎片', count: 12, composeFragment: 50,
        candidates: [{ heroId: 'hero_sr_01', name: '程远' }],
      },
      {
        itemId: 'item_mat_hero_frag_ssr', name: 'SSR 武将碎片', count: 80, composeFragment: 80,
        candidates: [{ heroId: 'hero_ssr_01', name: '李劲' }, { heroId: 'hero_ssr_02', name: '周柯' }],
      },
    ],
  }
}

test('合成弹层：三行都列出来但只点亮凑够的那两档，确认发一条 /hero/compose 并回读两边', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', composeHeroList())
  await h.root.refresh('hero')

  await h.root.openComposePick()
  assert.deepEqual(h.lastComposePick?.view.rows.map(r => [r.heroId, r.usable]),
    [['hero_ssr_01', true], ['hero_ssr_02', true], ['hero_sr_01', false]],
    '凑够的两名浮到前面：一屏画不下时，被截断的只能是灰行，不能是能点的那一名')
  assert.equal(h.lastComposePick?.view.rows[2]?.detailText, 'SR 武将碎片 需 50 片 · 还差 38 片',
    '差几片由服务端下发的门槛与余额相减，玩家据此决定还刷不刷')
  assert.deepEqual(h.lastComposePick?.purse, ['SR 武将碎片 ×12', 'SSR 武将碎片 ×80'],
    '钱包那几行取自 HeroPanel.fragmentTexts —— #281 欠的那个消费者就是这里（弹层不另起一份格式化）')
  assert.equal(h.lastComposePick?.view.canSend, false, '还没挑人不给发')

  h.root.pickComposeHero('hero_sr_01')
  assert.equal(h.lastComposePick?.view.selectedHeroId, null,
    '灰掉的行点了也不算选中：发出去只是白拿一条拒绝')
  h.root.pickComposeHero('hero_ssr_01')
  assert.equal(h.lastComposePick?.view.canSend, true)

  h.events.length = 0
  const heroReads = h.http.countOf('/hero/list')
  const bagReads = h.http.countOf('/bag/list')
  await h.root.confirmComposePick()
  const call = h.http.calls.filter(c => c.path === '/hero/compose').at(-1)
  assert.equal(call?.body.heroId, 'hero_ssr_01', '只带选中的那一名')
  assert.equal(h.http.countOf('/hero/list'), heroReads + 1, '合成完重读武将（名册多了一个人）')
  assert.equal(h.http.countOf('/bag/list'), bagReads + 1, '碎片从背包扣，钱包要重读')
  assert.deepEqual(h.events.filter(e => e.name === 'hero_compose').map(e => e.params),
    [{ heroId: 'hero_ssr_01' }])

  // 确认即关弹层：再点一次不该发出第二条（同一次意图记两次会把漏斗做歪）
  const after = h.http.countOf('/hero/compose')
  await h.root.confirmComposePick()
  assert.equal(h.http.countOf('/hero/compose'), after)
})

test('合成弹层：一档都没凑够时确认是空操作（不发注定被拒的请求）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  const resp = composeHeroList()
  resp.fragments = (resp.fragments as Record<string, unknown>[]).map(f => ({ ...f, count: 0 }))
  h.http.overrides.set('/hero/list', resp)
  await h.root.refresh('hero')

  await h.root.openComposePick()
  assert.equal(h.lastComposePick?.view.rows.every(r => !r.usable), true)
  assert.equal(h.lastComposePick?.view.sendText, '先选一名武将')
  h.root.pickComposeHero('hero_ssr_01')

  const before = h.http.countOf('/hero/compose')
  await h.root.confirmComposePick()
  assert.equal(h.http.countOf('/hero/compose'), before,
    '碎片为 0 还发请求，等于把玩家送去挨一条拒绝')
})

const historyPath = '/gacha/history'
const historyFixture = (count: number) => ({
  records: Array.from({ length: count }, (_, i) => ({
    time: SERVER_NOW - i, poolId: 'gacha_pool_standard', heroId: 'hero_1', isPity: false,
  })),
  retentionDays: 90, serverNow: SERVER_NOW,
})

for (const failed of [false, true]) {
  test('抽取记录：较早的请求迟到' + (failed ? '失败不报错' : '成功不覆盖第二页'), async () => {
    const h = harness()
    await h.root.start('dev-1', '君')
    h.http.queueResponses(historyPath, historyFixture(1), historyFixture(12))
    const release = h.http.hold(historyPath)
    const old = h.root.openGachaHistory()
    await h.root.openGachaHistory()
    h.root.turnGachaHistoryPage(1)
    if (failed) h.http.failPaths.add(historyPath)
    release()
    await old
    assert.deepEqual(h.historyViews.map(v => [v.total, v.page]), [[12, 0], [12, 1]])
    assert.deepEqual(h.errors.filter(([key]) => key === 'gacha'), [])
    assert.equal(h.http.countOf(historyPath), 2)
  })
}

for (const failed of [false, true]) {
  test('抽取记录：关闭后迟到' + (failed ? '失败不打扰当前页面' : '成功不再弹出'), async () => {
    const h = harness()
    await h.root.start('dev-1', '君')
    h.http.overrides.set(historyPath, historyFixture(12))
    await h.root.openGachaHistory()
    const release = h.http.hold(historyPath)
    const pending = h.root.openGachaHistory()
    const eventsBeforeClose = h.events.length
    const drawsBeforeClose = h.http.countOf('/gacha/draw')
    h.root.closeGachaHistory()
    h.root.turnGachaHistoryPage(1)
    if (failed) h.http.failPaths.add(historyPath)
    release()
    await pending
    assert.equal(h.events.length, eventsBeforeClose, '关闭记录与迟到响应都不产生埋点')
    assert.equal(h.http.countOf('/gacha/draw'), drawsBeforeClose, '关闭记录不能触发抽卡')
    assert.deepEqual(h.historyViews.map(v => v.page), [0])
    assert.deepEqual(h.errors.filter(([key]) => key === 'gacha'), [])
    h.http.failPaths.delete(historyPath)
    h.http.overrides.set(historyPath, historyFixture(1))
    await h.root.openGachaHistory()
    assert.deepEqual(h.historyViews.map(v => [v.total, v.page]), [[12, 0], [1, 0]])
    assert.equal(h.http.countOf(historyPath), 3)
  })
}

test('抽取记录：切换账号后旧记录不会重现，当前读取失败仍有反馈', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set(historyPath, historyFixture(1))
  const release = h.http.hold(historyPath)
  const pending = h.root.openGachaHistory()
  await h.root.start('dev-2', '新君')
  release()
  await pending
  assert.deepEqual(h.historyViews, [])
  h.http.failPaths.add(historyPath)
  await h.root.openGachaHistory()
  assert.equal(h.errors.at(-1)?.[0], 'gacha')
})

/** 两个池：新手池已抽满（限 1），标准池单抽够、十抽不够。余额 5000 金币。 */
function gachaPoolsFixture(): Record<string, unknown> {
  return {
    serverNow: SERVER_NOW,
    pools: [
      {
        poolId: 'gacha_pool_newbie', name: '新手招募池', poolType: 'NEWBIE',
        costItemId: null, costItemName: null, costCount: 150,
        lifetimeLimit: 1, lifetimeDraws: 1, costResource: 'GOLD',
      },
      {
        poolId: 'gacha_pool_standard', name: '标准招募池', poolType: 'STANDARD',
        costItemId: null, costItemName: null, costCount: 1200,
        lifetimeLimit: 0, lifetimeDraws: 0, costResource: 'GOLD',
      },
    ],
  }
}

test('抽卡面板：两个池都列出来，抽满的那个点不动也不发请求', async () => {
  const h = harness()
  // override 必须在 start 之前：start 的预拉会填 resourceResp，之后再改 override 就永远读不到那份夹具
  h.http.overrides.set('/gacha/pools', gachaPoolsFixture())
  h.http.overrides.set('/resource/detail', {
    resources: [{ type: 'GOLD', current: 5000, cap: 100000, protectedAmount: 0,
      perHour: 0, lastSettle: 0, full: false, breakdown: [] }],
    serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')

  await h.root.openGacha()
  const view = h.lastGacha
  assert.deepEqual(view?.rows.map(r => [r.poolId, r.onceReason === null]),
    [['gacha_pool_newbie', false], ['gacha_pool_standard', true]],
    '抽满过的那一行灰掉，理由写"已抽满"')
  assert.equal(view?.selectedPoolId, 'gacha_pool_newbie', '默认取服务端给的第一行')
  assert.equal(view?.balanceText, '5000 金币', '余额取快照，不再多打一次接口')

  const before = h.http.countOf('/gacha/draw')
  h.errors.length = 0
  await h.root.drawGacha(1)
  assert.equal(h.http.countOf('/gacha/draw'), before, '抽满还发请求，等于把玩家送去挨一条拒绝')
  assert.deepEqual(h.errors.at(-1), ['gacha', '这个号在该池已抽满'])
  // 同一句话要落在抽卡面板那条 `notice` 上（#358 的 (b) 类落点：写 notice 字段再纯重递）
  assert.equal(h.lastGacha?.notice, '这个号在该池已抽满')
})

test('抽卡：换池后十抽不够就不发、单抽够就发一条，并回读四样与结果行', async () => {
  const h = harness()
  h.http.overrides.set('/gacha/pools', gachaPoolsFixture())
  h.http.overrides.set('/resource/detail', {
    resources: [{ type: 'GOLD', current: 5000, cap: 100000, protectedAmount: 0,
      perHour: 0, lastSettle: 0, full: false, breakdown: [] }],
    serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/gacha/draw', {
    results: [{ heroId: 'hero_ssr_01', name: '李劲', rarity: 'SSR',
      isNew: true, isPity: true, fragments: 0 }],
    ssrPityCounter: 0, srPityCounter: 4, fragmentsAwarded: 0,
    costItemId: null, costCount: 1200, seed: 7, serverNow: SERVER_NOW, costResource: 'GOLD',
  })
  await h.root.start('dev-1', '君')
  await h.root.openGacha()
  h.root.selectGachaPool('gacha_pool_standard')
  assert.equal(h.lastGacha?.selected?.tenReason, '还差 7000 金币', '5000 金币抽不了十连')

  const before = h.http.countOf('/gacha/draw')
  h.errors.length = 0
  await h.root.drawGacha(10)
  assert.equal(h.http.countOf('/gacha/draw'), before, '钱不够就不发')
  assert.deepEqual(h.errors.at(-1), ['gacha', '还差 7000 金币'])

  h.events.length = 0
  const poolsBefore = h.http.countOf('/gacha/pools')
  await h.root.drawGacha(1)
  const call = h.http.calls.filter(c => c.path === '/gacha/draw').at(-1)
  assert.equal(h.http.countOf('/gacha/draw'), before + 1)
  assert.equal(call?.body.poolId, 'gacha_pool_standard')
  assert.equal(call?.body.count, 1)
  assert.deepEqual(h.events.filter(e => e.name === 'gacha_draw').map(e => e.params),
    [{ poolId: 'gacha_pool_standard', count: '1' }])
  assert.equal(h.http.countOf('/gacha/pools'), poolsBefore + 1, '抽完重拉卡池（已抽次数变了）')
  // 卡池必须**最后**重拉：`refresh` 是顺序 await 的，先重拉就会用抽之前的余额快照去画面板
  // （表现是"刚抽掉的那 1200 金币还在"，要等下一次重画才对得上）
  assert.equal(h.http.calls.at(-1)?.path, '/gacha/pools',
    `抽完之后最后一次读应是卡池重拉，实际是 ${h.http.calls.at(-1)?.path}`)
  assert.equal(h.lastGacha?.resultTexts?.[0], '李劲 · 新武将（保底）',
    '抽到了什么必须写在屏上，否则玩家不知道那一下换来了什么')
})

/** 三名已拥有武将 + 三套编队（第 1 队只有主将程远，第 2 队主将沈牧，第 3 队空）。 */
function lineupHeroList(): Record<string, unknown> {
  const hero = (heroId: string, name: string) => ({
    heroId, name, rarity: 'SR', level: 30, exp: 0, expToNext: 500, maxLevel: 60,
    star: 1, maxStar: 5, awaken: 0, maxAwaken: 2,
    mainSkillId: 'skill_a', mainSkillName: '破阵', mainSkillLevel: 1,
    subSkillId: 'skill_b', subSkillName: '蓄势', subSkillLevel: 1, maxSkillLevel: 10,
    equips: [], baseAttrs: { might: 80, command: 70, wisdom: 60 },
    finalAttrs: { might: 80, command: 70, wisdom: 60 }, power: 1200, bondWith: null,
  })
  const lineup = (presetIndex: number, main: string | null, sub1: string | null,
    sub2: string | null) => ({
    presetIndex, main, sub1, sub2,
    bonus: { atkFixed: 0, defFixed: 0, skillFixed: 0, commandValue: 0, capped: false, breakdown: [] },
    activeBonds: [],
  })
  return {
    heroes: [hero('h1', '程远'), hero('h2', '沈牧'), hero('h3', '李劲')],
    lineups: [lineup(0, 'h1', null, null), lineup(1, 'h2', null, null), lineup(2, null, null, null)],
    fragments: [], troopCap: 360, troopsInUse: 0, serverNow: SERVER_NOW,
  }
}

test('编队编辑：换槽位只改界面不发请求，保存才发一条三槽最终态并回读', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', lineupHeroList())
  await h.root.refresh('hero')

  await h.root.openLineupEdit(0)
  assert.deepEqual(h.lastLineupEdit?.slots.map((r) => [r.slot, r.heroName]),
    [['main', '程远'], ['sub1', null], ['sub2', null]], '三槽按存档起步')
  // 这里用 length 而不是 deepEqual：`assert.deepEqual` 带 `asserts actual is T`，
  // 拿 `[]` 去比会把后面同一属性的类型收窄成 `never[]`，下一句 `.map()` 就报"属性不存在"
  assert.equal(h.lastLineupEdit?.picks.length, 0, '没点任何一槽就不该摊出名单')

  h.root.pickLineupSlot('sub1')
  assert.deepEqual(h.lastLineupEdit?.picks.map((r) => [r.heroId, r.usable, r.note]),
    [['h2', true, '已在第 2 队'], ['h3', true, null], ['h1', false, null]],
    '程远在本队主将位 ⇒ 灰；沈牧在别的队 ⇒ **照常能点**，只标注')
  h.root.chooseLineupHero('h2')
  assert.equal(h.http.countOf('/hero/lineup'), 0, '逐次换人不逐次发：中途失败不该留下半支队')
  assert.equal(h.lastLineupEdit?.slots[1]?.heroName, '沈牧', '换完立刻看得见')
  assert.equal(h.lastLineupEdit?.saveText, '保存 · 2 名')

  h.events.length = 0
  const readsBefore = h.http.countOf('/hero/list')
  await h.root.saveLineup()
  const call = h.http.calls.filter((c) => c.path === '/hero/lineup').at(-1)
  assert.deepEqual(
    { presetIndex: call?.body.presetIndex, main: call?.body.main, sub1: call?.body.sub1, sub2: call?.body.sub2 },
    { presetIndex: 0, main: 'h1', sub1: 'h2', sub2: null }, '发的是三槽的最终态')
  assert.equal(typeof call?.body.requestId, 'string')
  assert.deepEqual(h.events.filter((e) => e.name === 'hero_lineup_save').map((e) => e.params),
    [{ presetIndex: '0', main: 'h1', sub1: 'h2', sub2: '' }], '空位上报空串而不是 null 字符串')
  assert.equal(h.http.countOf('/hero/list'), readsBefore + 1, '保存完重读武将（编队与加成都在那份里）')

  await h.root.saveLineup()
  assert.equal(h.http.countOf('/hero/lineup'), 1, '保存即关编辑器：再点不该发出第二条')
})

test('编队编辑：清空一槽是合法意图，三槽全空保存写「清空这一队」', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', lineupHeroList())
  await h.root.refresh('hero')

  await h.root.openLineupEdit(0)
  h.root.pickLineupSlot('main')
  h.root.clearLineupSlot()
  assert.equal(h.lastLineupEdit?.slots[0]?.empty, true)
  assert.equal(h.lastLineupEdit?.saveText, '保存（清空这一队）')
  await h.root.saveLineup()
  const call = h.http.calls.filter((c) => c.path === '/hero/lineup').at(-1)
  assert.deepEqual(
    { main: call?.body.main, sub1: call?.body.sub1, sub2: call?.body.sub2 },
    { main: null, sub1: null, sub2: null }, '服务端接受 null = 这一位没人')
})

test('编队编辑：名册没读到时保存是空操作，并把理由说给玩家', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [], lineups: [], fragments: [], troopCap: 0, troopsInUse: 0, serverNow: SERVER_NOW,
  })
  await h.root.refresh('hero')

  await h.root.openLineupEdit(0)
  h.errors.length = 0
  await h.root.saveLineup()
  assert.equal(h.http.countOf('/hero/lineup'), 0)
  assert.deepEqual(h.errors.at(-1), ['hero', '武将列表还没读到'])
})

test('联盟解散保护：沿用服务端到期时间倒数，到点仅重读一次，仍按新政策决定是否放行', async t => {
  let now = 1_000
  t.mock.method(Date, 'now', () => now)
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/rally/policy', rallyPolicyBody())
  const locked = { canCreate: false, costResource: 'GOLD', costGold: 500, reason: '还需等待 2 秒' }
  h.http.overrides.set('/social/createPolicy', {
    ...createPolicyBody(), alliance: locked, disbandProtectedUntil: SERVER_NOW + 1_001,
  })
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  assert.equal(h.lastCreateEntries?.alliance.detailText, '解散保护还剩 00分02秒')
  assert.equal(h.lastCreateEntries?.squad.enabled, true)
  now += 1_000
  await h.root.tickDisbandProtection()
  assert.equal(h.lastCreateEntries?.alliance.detailText, '解散保护还剩 00分01秒')
  assert.equal(h.http.countOf('/social/createPolicy'), 1)
  h.http.overrides.set('/social/createPolicy', {
    ...createPolicyBody(), alliance: { ...locked, reason: '需要金币 500，当前 200' },
  })
  now++
  const refreshing = h.root.tickDisbandProtection()
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  await Promise.all([refreshing, h.root.tickDisbandProtection()])
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  assert.equal(h.lastCreateEntries?.alliance.detailText, '需要金币 500，当前 200')
  await h.root.tickDisbandProtection()
  assert.equal(h.http.countOf('/social/createPolicy'), 2)
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  await h.root.loadSocialGates()
  assert.equal(h.lastCreateEntries?.alliance.enabled, true)
})

test('联盟解散保护：旧服原句保留，到期读失败仍关闭按钮，重新进页恢复，切号丢弃旧倒计时', async t => {
  let now = 1_000
  t.mock.method(Date, 'now', () => now)
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/rally/policy', rallyPolicyBody())
  const legacy = { ...createPolicyBody(), alliance: {
    canCreate: false, costResource: 'GOLD', costGold: 500, reason: '还需等待 2 秒',
  } }
  h.http.overrides.set('/social/createPolicy', legacy)
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  await h.root.tickDisbandProtection()
  assert.equal(h.lastCreateEntries?.alliance.detailText, '还需等待 2 秒')
  assert.equal(h.http.countOf('/social/createPolicy'), 1)
  h.http.overrides.set('/social/createPolicy', { ...legacy, disbandProtectedUntil: SERVER_NOW + 2_000 })
  await h.root.loadSocialGates()
  h.http.failPaths.add('/social/createPolicy')
  now += 5_000
  await h.root.tickDisbandProtection()
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  assert.match(h.lastCreateEntries?.alliance.detailText ?? '', /重新打开社交页/)
  const afterFailure = h.http.countOf('/social/createPolicy')
  await h.root.tickDisbandProtection()
  assert.equal(h.http.countOf('/social/createPolicy'), afterFailure)
  h.http.failPaths.delete('/social/createPolicy')
  h.http.overrides.set('/social/createPolicy', { ...legacy, disbandProtectedUntil: SERVER_NOW + 10_000 })
  await h.root.loadSocialGates()
  assert.equal(h.lastCreateEntries?.alliance.detailText, '解散保护还剩 00分05秒')
  await h.root.start('dev-2', '新君')
  now += 8_000
  const afterLogin = h.http.countOf('/social/createPolicy')
  await h.root.tickDisbandProtection()
  assert.equal(h.http.countOf('/social/createPolicy'), afterLogin)
  assert.doesNotMatch(h.lastCreateEntries?.alliance.detailText ?? '', /解散保护/)
})

test('联盟解散保护：时钟提前但服务端仍拒绝，不重复轮询也不放行', async t => {
  let now = 1_000
  t.mock.method(Date, 'now', () => now)
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/rally/policy', rallyPolicyBody())
  h.http.overrides.set('/social/createPolicy', {
    ...createPolicyBody(), disbandProtectedUntil: SERVER_NOW + 1_000,
    alliance: { canCreate: false, costResource: 'GOLD', costGold: 500, reason: '还需等待 1 秒' },
  })
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  now += 2_000
  await h.root.tickDisbandProtection()
  await h.root.tickDisbandProtection()
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  assert.equal(h.lastCreateEntries?.alliance.detailText, '还需等待 1 秒')
  assert.equal(h.http.countOf('/social/createPolicy'), 2)
})

test('社交四道门：两个 scope 各拉一次 + 创建政策 + 集结政策，两份权限都到齐才放开按钮，且首屏不占这几条请求', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/rally/policy', rallyPolicyBody())
  // 首屏预拉里就有 /resource/detail：余额 200 而联盟要 500 ⇒ 行上该写「还差 300」
  h.http.overrides.set('/resource/detail', {
    resources: [{
      type: 'GOLD', current: 200, cap: 100_000, protectedAmount: 0, perHour: 0,
      lastSettle: SERVER_NOW, full: false, breakdown: [],
    }],
    serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  // 首屏预算：社交页的四道门不在预拉里（与邮件/商店/外观同一条纪律）
  assert.equal(h.http.countOf('/social/permissions'), 0,
    '开局多两条并发请求会挤那 3 秒可交互预算')
  assert.equal(h.http.countOf('/social/createPolicy'), 0)
  assert.equal(h.http.countOf('/rally/policy'), 0, '集结政策与创建政策同一条预算纪律')

  await h.root.loadSocialGates()
  assert.equal(h.http.countOf('/rally/policy'), 1, '一次并发拉齐，两个层级一份响应')
  const scopeCalls = h.http.calls.filter((c) => c.path === '/social/permissions')
  assert.deepEqual(scopeCalls.map((c) => c.query.get('scope')), ['SQUAD', 'ALLIANCE'],
    '服务端一次只回一个 scope，只拉一次就等于只验了一半')
  assert.equal(h.lastPermissions?.loaded, true)
  assert.deepEqual(h.lastPermissions?.alliance, ['KICK_MEMBER', 'DONATE'])
  assert.equal(h.lastPermissions?.squadRole, 'LEADER')
  assert.equal(h.lastCreateEntries?.alliance.enabled, true,
    '政策说能建，那一行就得是亮的')
  assert.equal(h.lastCreateEntries?.alliance.detailText, '消耗 500 金币 · 还差 300',
    '钱不够的差额写在行上：数额与类型都来自政策，客户端不抄表')
  assert.equal(h.lastCreateEntries?.squad.detailText, '不消耗资源')

  // 拉过一次之后，社交页每次刷新都顺手刷新这三道门：职位变了按钮就得跟着变
  const before = h.http.countOf('/social/permissions')
  await h.root.refresh('social')
  assert.equal(h.http.countOf('/social/permissions'), before + 2)
  assert.equal(h.http.countOf('/social/createPolicy'), 2)
  assert.equal(h.http.countOf('/rally/policy'), 2, '职位/人数变了那两个数也跟着变，不能留在旧政策上')
})

test('社交三道门：拉不到时不放行也不猜，理由走统一上报口', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.failPaths.add('/social/permissions')
  h.http.failPaths.add('/social/createPolicy')
  h.errors.length = 0
  await h.root.loadSocialGates()
  assert.equal(h.lastPermissions?.loaded, false,
    '拿缺的那一半去猜就是放行：按钮亮了而服务端会拒')
  assert.equal(h.lastPermissions?.squad.length, 0)
  assert.equal(h.lastCreateEntries?.alliance.enabled, false)
  assert.equal(h.lastCreateEntries?.alliance.detailText, '创建条件读取中',
    '没读到就说没读到，不把"我没查到"说成"你不能建"')
  assert.ok(h.errors.some(([panel]) => panel === 'social'), '读失败要有一条能追到的说法')
})

test('创建联盟：开表单只拉余额，打字只改界面，确认才发那一枪，发完三道门跟着重拉', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/alliance/create', summaryBody())
  h.http.overrides.set('/resource/detail', {
    resources: [{
      type: 'GOLD', current: 900, cap: 100_000, protectedAmount: 0, perHour: 0,
      lastSettle: SERVER_NOW, full: false, breakdown: [],
    }],
    serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()

  await h.root.openSocialCreate('alliance')
  assert.equal(h.lastCreateForm?.titleText, '创建联盟')
  assert.equal(h.lastCreateForm?.tagLabel, '联盟标签', '联盟要标签，小队不要')
  assert.equal(h.lastCreateForm?.costText, '消耗 500 金币 · 我有 900')
  assert.equal(h.http.countOf('/social/createPolicy'), 1, '余额已拉到 ⇒ 开表单不该再补一次资源')

  h.errors.length = 0
  await h.root.submitSocialCreate()
  assert.equal(h.http.countOf('/alliance/create'), 0, '名字都没填就发请求，等于把服务端的拒绝当正常流程')
  assert.deepEqual(h.errors.at(-1), ['social', '先给联盟起个名字'])

  h.root.typeSocialCreate('name', '  ')
  assert.equal(h.lastCreateForm?.canSubmit, false, '纯空格服务端 trim 完就是空')
  h.root.typeSocialCreate('name', '铁誓')
  h.root.typeSocialCreate('tag', 'TS')
  assert.equal(h.lastCreateForm?.name, '铁誓', '输入态回显：不回显的话打字会把字吃掉')
  assert.equal(h.lastCreateForm?.canSubmit, true)
  assert.equal(h.http.countOf('/alliance/create'), 0, '打字一条都不发')

  const gatesBefore = h.http.countOf('/social/createPolicy')
  await h.root.submitSocialCreate()
  const sent = h.http.calls.filter((c) => c.path === '/alliance/create')
  assert.equal(sent.length, 1)
  const body = sent[0]?.body ?? {}
  assert.deepEqual([body.name, body.tag], ['铁誓', 'TS'], '发出去的是 trim 过的那一份')
  assert.equal(h.lastCreateForm, null, '建成即关表单：留着会让玩家再点一次')
  assert.equal(h.http.countOf('/social/createPolicy'), gatesBefore + 1,
    '刚建成盟主，按钮必须当场亮起来 —— 不重拉就还是"你现在不能做这件事"')
})

test('创建小队：没有标签这一栏，名字填上就能确认（服务端也不判长度，客户端不加假门槛）', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/squad/create', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  await h.root.openSocialCreate('squad')
  assert.equal(h.lastCreateForm?.tagLabel, null)
  h.root.typeSocialCreate('name', '五个人的队')
  assert.equal(h.lastCreateForm?.canSubmit, true)
  await h.root.submitSocialCreate()
  assert.equal(h.http.countOf('/squad/create'), 1)
  assert.equal(h.http.countOf('/alliance/create'), 0, '两个层级走两条路，不该顺带各发一次')
})

test('取消创建：丢掉输入，一条请求都不发', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  await h.root.openSocialCreate('alliance')
  h.root.typeSocialCreate('name', '还没想好')
  h.root.cancelSocialCreate()
  assert.equal(h.lastCreateForm, null)
  await h.root.submitSocialCreate()
  assert.equal(h.http.countOf('/alliance/create'), 0, '表单都关了还发请求，就是凭空建了个联盟')
})

test('退出联盟：第一下只把行改成"确认…"，第二下才发那一枪，发完三道门重拉', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/alliance/leave', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()

  await h.root.requestExit('alliance', 'leave')
  assert.deepEqual(h.lastExitArmed, { scope: 'alliance', action: 'leave' })
  assert.equal(h.http.countOf('/alliance/leave'), 0, '第一下就发请求，等于把不可逆动作交给一次误触')

  await h.root.requestExit('alliance', 'leave')
  assert.equal(h.lastExitArmed, null, '发完就把"确认"态收掉：下一次点击要重新数第一下')
  assert.equal(h.http.countOf('/alliance/leave'), 1)
  assert.equal(h.http.countOf('/social/createPolicy'), 2,
    '退完权限就该空掉 —— 不重拉的话屏幕上还留着盟主的亮按钮')
})

test('解散换一行按就是重新数第一下（按过退队再按解散，不该直接发出去）', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/alliance/disband', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()

  await h.root.requestExit('alliance', 'leave')
  await h.root.requestExit('alliance', 'disband')
  assert.deepEqual(h.lastExitArmed, { scope: 'alliance', action: 'disband' })
  assert.equal(h.http.countOf('/alliance/disband'), 0)
  await h.root.requestExit('alliance', 'disband')
  assert.equal(h.http.countOf('/alliance/disband'), 1)
  assert.equal(h.http.countOf('/alliance/leave'), 0, '两行各数各的，不该串台')
})

test('扩建联盟：一按就发一条，并发完重拉社交页（上限变了概况行要说得出新数字）', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/alliance/expand', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.expandAlliance()
  const sent = h.http.calls.filter(c => c.path === '/alliance/expand')
  assert.equal(sent.length, 1)
  assert.ok(sent[0]?.body.requestId !== undefined, '扣联盟资金的写口必须带幂等键')
  assert.equal(h.http.countOf('/social/summary') >= 2, true, '扩完要重读摘要：概况行上的上限是它给的')
})

test('转让小队队长：第一下只改字，换个人按就重新数，第二下才发且带上目标成员 id', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/squad/transfer', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()

  await h.root.requestTransfer('squad', 'p_member_a')
  assert.equal(h.http.countOf('/squad/transfer'), 0, '一次误触就把队长交出去，这动作不可逆')

  await h.root.requestTransfer('squad', 'p_member_b')
  assert.equal(h.http.countOf('/squad/transfer'), 0, '换了目标就是重新数第一下，不该接着上次的')
  await h.root.requestTransfer('squad', 'p_member_b')
  const sent = h.http.calls.filter(c => c.path === '/squad/transfer')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.body.memberId, 'p_member_b')
  assert.equal(h.http.countOf('/social/createPolicy'), 2, '转让之后自己的职位变了，门得重拉')
})

test('可申请联盟：没入盟才拉列表，灰行点了不发，能申的那行发一条并回读列表', async () => {
  const h = harness()
  h.http.overrides.set('/social/summary',
    Object.assign({}, ROUTES['/social/summary'], { alliance: null }))
  h.http.overrides.set('/alliance/list', {
    alliances: [
      { id: 'al_open', name: '铁誓', tag: 'TS', level: 3, memberCount: 4, memberCap: 30,
        full: false, applied: false },
      { id: 'al_full', name: '铜雀', tag: 'QQ', level: 1, memberCount: 30, memberCap: 30,
        full: true, applied: false },
    ],
    total: 2, limit: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/alliance/apply', summaryBody())
  await h.root.start('dev-1', '君')
  assert.equal(h.http.countOf('/alliance/list'), 0,
    '首屏不为一个玩家还没点开的页签拉列表（那条预算门量的是玩家等白屏的时间）')
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/alliance/list'), 1, '进了社交页、摘要又说我没联盟 ⇒ 该拉一次可申请列表')
  assert.deepEqual(h.lastDiscovery?.rows.map(r => [r.titleText, r.actionText, r.enabled]), [
    ['[TS] 铁誓', '申请加入', true],
    ['[QQ] 铜雀', '已满', false],
  ])

  await h.root.applyToAlliance('al_full')
  assert.equal(h.http.countOf('/alliance/apply'), 0, '服务端说满了还发，等于把拒绝当正常流程')
  const readsBefore = h.http.countOf('/social/summary')
  await h.root.applyToAlliance('al_open')
  const sent = h.http.calls.filter(c => c.path === '/alliance/apply')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.body.allianceId, 'al_open')
  assert.ok(h.http.countOf('/social/summary') > readsBefore, '申请完要回读：那一行得从「申请加入」变成「已申请」')
  assert.ok(h.http.countOf('/alliance/list') >= 2, '列表也要重拉（applied 那一项是它给的）')
})

test('已经在联盟里的人不再拉可申请列表：那一屏他看不见，一次请求都不该发', async () => {
  const h = harness()
  h.http.overrides.set('/social/summary', {
    squad: null,
    alliance: {
      id: 'al_mine', name: '铁誓', tag: 'TS', leaderId: 'p_me', level: 3, exp: 100,
      memberCap: 30, memberCount: 4, fund: 800, techs: [], territoryCount: 1, territoryCap: 12,
      myRole: 'MEMBER', myContribution: 20, myDonateToday: 0, donateTiersUsed: [],
      donateDailyCap: 3, announcement: '', version: 1, serverNow: SERVER_NOW,
    },
    nationId: null, pendingInvites: 0, pendingHelps: 0, helpRemainingToday: 20,
    events: [], serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  assert.equal(h.http.countOf('/alliance/list'), 0,
    '入盟的人看别人家的列表没有意义，白占一次请求')
  assert.deepEqual(h.lastDiscovery?.rows ?? [], [])
})

test('可加入小队：没入队才拉列表，满行点了不发，能加的那行发一条并回读列表', async () => {
  const h = harness()
  h.http.overrides.set('/squad/list', {
    squads: [
      { id: 'sq_open', name: '铁血队', level: 2, memberCount: 3, memberCap: 5, full: false },
      { id: 'sq_full', name: '雪岭队', level: 1, memberCount: 5, memberCap: 5, full: true },
    ],
    total: 2, limit: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/squad/join', summaryBody())
  await h.root.start('dev-1', '君')
  assert.equal(h.http.countOf('/squad/list'), 0, '同联盟那一条：发现型列表不进首屏批次')
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/squad/list'), 1, '进了社交页、摘要又说我没小队 ⇒ 该拉一次可加入列表')
  assert.deepEqual(h.lastSquadDiscovery?.rows.map(r => [r.titleText, r.actionText, r.enabled]), [
    ['铁血队', '加入', true],
    ['雪岭队', '已满', false],
  ])

  await h.root.joinSquad('sq_full')
  assert.equal(h.http.countOf('/squad/join'), 0, '服务端说满了还发，等于把拒绝当正常流程')
  const readsBefore = h.http.countOf('/social/summary')
  await h.root.joinSquad('sq_open')
  const sent = h.http.calls.filter(c => c.path === '/squad/join')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.body.squadId, 'sq_open')
  assert.ok(h.http.countOf('/social/summary') > readsBefore, '加入完要回读：页签要从别人家的名单换成我的队')
  assert.ok(h.http.countOf('/squad/list') >= 2, '列表也要重拉：加入失败时那一行的 full 可能已经变了')
})

test('已经在小队里的人不再拉可加入列表：那一屏他看不见，一次请求都不该发', async () => {
  const h = harness()
  h.http.overrides.set('/social/summary',
    Object.assign({}, ROUTES['/social/summary'], {
      squad: { id: 'SQ_MINE', name: '我的队', memberCount: 3 },
    }))
  await h.root.start('dev-1', '君')
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/squad/list'), 0,
    '进了社交页也不拉：有队的人看别人家的名单没有意义，一次请求都不该发')
  assert.deepEqual(h.lastSquadDiscovery?.rows ?? [], [])
})

test('入盟申请：有 APPROVE_APPLICATION 才拉名单，批准发一条并回读', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER',
    permissions: ['KICK_MEMBER', 'DONATE', 'APPROVE_APPLICATION'], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary']))
  h.http.overrides.set('/alliance/applications', {
    applicants: [
      { playerId: 'p_apply_a', nickname: '阿铁', mainCityLevel: 7 },
      { playerId: 'p_apply_b', nickname: '老周', mainCityLevel: 3 },
    ],
    total: 2, limit: 50, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/alliance/review', ROUTES['/social/summary'])
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  assert.equal(h.http.countOf('/alliance/applications'), 0, '拉门那一轮之后还不该读名单')
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/alliance/applications'), 1,
    '有 APPROVE_APPLICATION ⇒ 才拉这一份（它给的是别人的身份）')
  assert.deepEqual(h.lastApplications?.rows.map(r => [r.titleText, r.detailText]), [
    ['阿铁', '主城 7 级'],
    ['老周', '主城 3 级'],
  ])
  await h.root.reviewApplication('p_apply_b', false)
  const sent = h.http.calls.filter(c => c.path === '/alliance/review')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.body.applicantId, 'p_apply_b')
  assert.equal(sent[0]?.body.approve, false)
  assert.ok(h.http.countOf('/alliance/applications') >= 2, '批完要重拉：那一行得自己消失')
})

test('只调 loadSocialDiscovery（不先拉门）也要能审：门要自己补上，否则名单一次都不发', async () => {
  // 现场缺陷由探针 G 相抓到：社交页打开时 loadSocialGates 与 loadSocialDiscovery 是并发跑的，
  // 权限还没回来就把 APPROVE_APPLICATION 判成"不能"，那一屏安静得像"没人申过"。
  const h = harness()
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER',
    permissions: ['KICK_MEMBER', 'DONATE', 'APPROVE_APPLICATION'], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/alliance/applications', {
    applicants: [{ playerId: 'p_x', nickname: '阿铁', mainCityLevel: 7 }],
    total: 1, limit: 50, serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/social/permissions') >= 2, true, '门没拉过就要先补两层的门')
  assert.equal(h.http.countOf('/alliance/applications'), 1,
    '补完门之后这一问该发出去：顺序错了它就是 0，而 0 看着像「没人申」')
  assert.equal(h.lastApplications?.rows[0]?.titleText, '阿铁')
})
test('没有审核权的人一次都不拉申请名单：读口比写口松就等于把申请人当花名册发', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  await h.root.loadSocialDiscovery()
  assert.equal(h.http.countOf('/alliance/applications'), 0,
    'permissionBody 里没有 APPROVE_APPLICATION ⇒ 这一问根本不该发')
  assert.deepEqual(h.lastApplications?.rows ?? [], [])
})
test('任命职位发一条 /alliance/setRole，带目标与新任（能不能任命由服务端说）', async () => {
  const h = harness()
  assert.equal(await powerSessionLogin(h), true)
  h.http.overrides.set('/alliance/setRole', summaryBody())
  await h.root.setAllianceRole('p_member_b', 'OFFICER')
  const sent = h.http.calls.filter(c => c.path === '/alliance/setRole')
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.body.memberId, 'p_member_b')
  assert.equal(sent[0]?.body.role, 'OFFICER')
  assert.ok(sent[0]?.body.requestId !== undefined, '任命改的是联盟人事，重放等于把同一职位批两次')
})

test('任命要留痕：事件名与两个参数都得进埋点', async () => {
  const h = harness()
  assert.equal(await powerSessionLogin(h), true)
  h.http.overrides.set('/alliance/setRole', summaryBody())
  h.events.length = 0
  await h.root.setAllianceRole('p_member_c', 'MEMBER')
  assert.deepEqual(h.events, [{ name: 'alliance_set_role',
    params: { memberId: 'p_member_c', role: 'MEMBER' } }])
})
test('解散小队走的是 /squad/disband（这个端点早就有，客户端此前连方法都没有）', async () => {
  const h = harness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set('/squad/disband', summaryBody())
  await h.root.start('dev-1', '君')
  await h.root.loadSocialGates()
  await h.root.requestExit('squad', 'disband')
  await h.root.requestExit('squad', 'disband')
  assert.equal(h.http.countOf('/squad/disband'), 1)
})

/** 一份能建的创建政策（两个层级都放行；联盟收 500 金币，小队不要钱）。 */
function createPolicyBody(): Record<string, unknown> {  return {
    squad: { canCreate: true, costGold: 0, costResource: 'GOLD', reason: null },
    alliance: { canCreate: true, costGold: 500, costResource: 'GOLD', reason: null },
    serverNow: SERVER_NOW,
  }
}

/**
 * 一份两层都放行、联盟能凑满 12 人的集结政策（B26 S14）。
 *
 * <p>数字刻意与 global 表的配置上限（20）不同：**这是"此刻按联盟实际人数算出来的上界"**，
 * 用例里要断言客户端下发的是政策那个 12，而不是抄表抄来的 20。
 */
function rallyPolicyBody(): Record<string, unknown> {
  const view = (maxMembers: number): Record<string, unknown> => ({
    minMembers: 2, maxMembers, minPrepareMinutes: 10, maxPrepareMinutes: 30,
    defaultPrepareMinutes: 30, canStart: true, reason: null,
  })
  // 三份的上界**刻意给三个不同的数**（5 / 12 / 30）：国家那档如果回落到联盟那一份（原
  // `scope === 'SQUAD' ? squad : alliance` 的写法），断言"切到国家层亮 30"就会红。
  // 同值的话这条判据钉不住任何东西（台账 #787 记的就是"三档同值 ⇒ 改错也绿"这一族）。
  return { squad: view(5), alliance: view(12), nation: view(30), serverNow: SERVER_NOW }
}

/**
 * 一份「我是盟主，能踢人能捐献」的权限响应。
 *
 * <p>桩里 `/social/permissions` **没有默认路由**：不设这条覆盖，读会失败并走重试，
 * 于是同一个 scope 在调用列表里出现好几次，"各拉一次"那条断言就数错了（实测踩过）。
 * 同一条也适用于 `/social/createPolicy` 与两个 create 写口 —— 桩里都是新路径。
 */
function permissionBody(): Record<string, unknown> {
  return {
    scope: 'ALLIANCE', role: 'LEADER', permissions: ['KICK_MEMBER', 'DONATE'], serverNow: SERVER_NOW,
  }
}

/** 一份空的社交摘要（创建成功的响应就是它；这里只当"成功了"的信封用）。 */
function summaryBody(): Record<string, unknown> {
  return {
    squad: null, alliance: null, nationId: null, pendingInvites: 0, pendingHelps: 0,
    helpRemainingToday: 20, events: [], serverNow: SERVER_NOW,
  }
}

/** 两本标了主/副的技能书 + 一本没标的（同 effectKind，只有 effectTarget 分得开）。 */
function skillBag(): Record<string, unknown> {
  return {
    items: [
      { itemId: 'item_hero_skillbook_main', name: '主技能秘卷', type: 'MATERIAL', rarity: 'SR',
        obtainFrom: '章节宝箱', count: 3, stackMax: 999, sortKey: 10,
        effectKind: 'UP_HERO_SKILL', effectTarget: 'MAIN' },
      { itemId: 'item_hero_skillbook_sub', name: '副技能残卷', type: 'MATERIAL', rarity: 'R',
        obtainFrom: '剿匪掉落', count: 2, stackMax: 999, sortKey: 11,
        effectKind: 'UP_HERO_SKILL', effectTarget: 'SUB' },
      { itemId: 'item_hero_skillbook_odd', name: '无字残页', type: 'MATERIAL', rarity: 'R',
        obtainFrom: '未知', count: 1, stackMax: 999, sortKey: 12,
        effectKind: 'UP_HERO_SKILL', effectTarget: null },
    ],
  }
}

test('技能弹层：槽位跟着书走，确认发的 skillSlot 就是那本书标的那一路', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{
      heroId: 'hero_guanyu', name: '关羽',
      mainSkillLevel: 3, subSkillLevel: 10, maxSkillLevel: 10,
    }], lineups: [],
  })
  h.http.overrides.set('/bag/list', skillBag())
  await h.root.refresh('hero')
  await h.root.refresh('bag')

  await h.root.openSkillPick('hero_guanyu')
  assert.equal(h.lastSkillPick?.heroName, '关羽')
  assert.deepEqual(h.lastSkillPick?.view.rows.map(r => [r.itemId, r.slot, r.usable]),
    [['item_hero_skillbook_main', 'MAIN', true],
      // 副技能已经 10/10 ⇒ 那本该灰；没标的该灰并说明是配置的事
      ['item_hero_skillbook_sub', 'SUB', false],
      ['item_hero_skillbook_odd', null, false]])
  assert.equal(h.lastSkillPick?.view.sendText, '先选技能书')

  h.root.pickSkillItem('item_hero_skillbook_sub')
  assert.equal(h.lastSkillPick?.view.selectedItemId, null, '满级那本点了不该成为选中项')
  h.root.pickSkillItem('item_hero_skillbook_main')
  assert.equal(h.lastSkillPick?.view.selectedSlot, 'MAIN')

  h.events.length = 0
  const heroReads = h.http.countOf('/hero/list')
  await h.root.confirmSkillPick()
  const call = h.http.calls.filter(c => c.path === '/hero/skillUp').at(-1)
  assert.equal(call?.body.heroId, 'hero_guanyu')
  assert.equal(call?.body.itemId, 'item_hero_skillbook_main')
  assert.equal(call?.body.skillSlot, 'MAIN', 'skillSlot 取自那本书的 effectTarget，不是客户端猜的')
  assert.equal(h.http.countOf('/hero/list') > heroReads, true, '升完重读武将（技能等级变了）')
  assert.equal(h.http.countOf('/bag/list') >= 2, true, '升完重读背包（书少了）')
  assert.deepEqual(h.events.filter(e => e.name === 'hero_skill_up').map(e => e.params),
    [{ heroId: 'hero_guanyu', itemId: 'item_hero_skillbook_main', slot: 'MAIN' }])
})

test('技能弹层：两路都满级时确认是空操作，键上也写着"没有可用技能书"', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/hero/list', {
    heroes: [{ heroId: 'hero_guanyu', name: '关羽', mainSkillLevel: 10, subSkillLevel: 10,
      maxSkillLevel: 10 }], lineups: [],
  })
  h.http.overrides.set('/bag/list', skillBag())
  await h.root.refresh('hero')
  await h.root.refresh('bag')

  await h.root.openSkillPick('hero_guanyu')
  assert.equal(h.lastSkillPick?.view.sendText, '没有可用技能书')
  h.root.pickSkillItem('item_hero_skillbook_main')
  const before = h.http.countOf('/hero/skillUp')
  await h.root.confirmSkillPick()
  assert.equal(h.http.countOf('/hero/skillUp'), before, '满级不该发出升级请求')
})

test('点搜索到的目标 → 拉起编成（带坐标与可选项），且一个请求都不发', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  const before = h.http.calls.length

  h.root.beginMarchCompose('P9')

  assert.equal(h.http.calls.length, before, '编成只是准备数据：确认之前不发请求、不扣兵')
  assert.equal(h.lastCompose?.targetName, '邻居')
  assert.equal(h.lastCompose?.coordText, '60, 60')
  assert.equal(h.lastCompose?.compose.options.length, 2, '可选项来自军队列表')
  assert.deepEqual(h.lastCompose?.compose.options.map(o => o.selected), [0, 0],
    '不自动勾选全军（裁决④(b)）')
  assert.equal(h.lastCompose?.compose.canSubmit, false)
})

test('B26 S12：编成里切到集结再确认 → 发 /rally/squad 而不是 /world/march，带目标与承诺的兵', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], {
    squad: { id: 'SQ_MINE', name: '我的队', memberCount: 3 },
  }))
  h.http.overrides.set('/rally/squad', { rally: rallyShape(), serverNow: SERVER_NOW })
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  await h.root.loadSocialGates()
  await h.root.refresh('social')
  h.root.beginMarchCompose('P9')
  assert.equal(h.lastCompose?.mode ?? 'MARCH', 'MARCH', '默认还是出征')
  h.root.toggleComposeRally()
  assert.equal(h.lastCompose?.mode, 'RALLY')
  assert.equal(h.lastCompose?.submitLabel, '发起集结', '确认键上的字跟着变，玩家才知道自己按的是哪种命令')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/world/march'), 0, '切了集结就不该再走普通出征')
  const sent = h.http.calls.filter(c => c.path === '/rally/squad').at(-1)
  assert.ok(sent !== undefined, '集结那一枪要真发出去')
  assert.deepEqual(sent?.body.targetCoord, { x: 60, y: 60 }, '目标是编成前选的那个')
  assert.equal(sent?.body.targetType, 'PLAYER_CITY', '搜索结果都是玩家城，类型由编排层定而不是猜')
  assert.deepEqual(sent?.body.troops, [{ unitId: 'unit_infantry_t1', count: 30 }],
    '发起人自己的兵必须随这一枪交出去：服务端拿它建第一个参与者')
  assert.ok(typeof sent?.body.requestId === 'string', '集结建的是公共事务，重放等于多开一支')
})

test('B26 S12：切换种类本身不发请求也不打埋点，被挡住时只说一句原因', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'MEMBER', permissions: [], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], {
    squad: { id: 'SQ_MINE', name: '我的队', memberCount: 3 },
  }))
  // 「能不能发起」这一句现在只有一个出处：`/rally/policy`。客户端不再按权限位自己拼一份
  h.http.overrides.set('/rally/policy', {
    squad: { minMembers: 2, maxMembers: 5, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: false, reason: '你当前的职位不能发起集结' },
    alliance: { minMembers: 2, maxMembers: 20, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: false, reason: '你当前的职位不能发起集结' },
    serverNow: SERVER_NOW,
  })
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  await h.root.loadSocialGates()
  await h.root.refresh('social')
  h.root.beginMarchCompose('P9')
  h.events.length = 0
  const before = h.http.calls.length
  h.root.toggleComposeRally()
  assert.equal(h.http.calls.length, before, '切换不吃网络：它既不是命令也不该预拉')
  assert.equal(h.events.length, 0, '换种类是一次选择，不是那一次提交')
  assert.equal(h.lastCompose?.mode ?? 'MARCH', 'MARCH', '被挡住就不切')
  assert.equal(h.lastCompose?.notice, '你当前的职位不能发起集结',
    '原因用服务端那句原话：客户端自己拼的那份一旦和权限表漂了，玩家看到的和被拒的就不是同一句')
})

// ---------- B26 S14：编成面板上的联盟集结（层级 + 那两个数） ----------

/**
 * 一支已经按下「改成集结」的编成面板。
 *
 * @param policy 覆盖 `/rally/policy` 的响应；不给就用路由表里那份（两层都放行、联盟上界 12 人）
 */
async function rallyComposeHarness(policy?: Record<string, unknown>): Promise<Harness> {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], {
    squad: { id: 'SQ_MINE', name: '我的队', memberCount: 3 },
  }))
  h.http.overrides.set('/rally/squad', { rally: rallyShape(), serverNow: SERVER_NOW })
  h.http.overrides.set('/rally/alliance', { rally: rallyShape(), serverNow: SERVER_NOW })
  h.http.overrides.set('/rally/nation', { rally: rallyShape(), serverNow: SERVER_NOW })
  if (policy !== undefined) {
    h.http.overrides.set('/rally/policy', policy)
  }
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  await h.root.loadSocialGates()
  await h.root.refresh('social')
  h.root.beginMarchCompose('P9')
  h.root.toggleComposeRally()
  return h
}

test('B26 S14：编成里的层级三行都在（V22-b 加国家档），小队层不带数字，切到联盟就按政策填出那两个数', async () => {
  const h = await rallyComposeHarness()
  assert.equal(h.lastCompose?.mode, 'RALLY')
  assert.deepEqual(h.lastCompose?.rallyScopes?.map(row => [row.scope, row.label, row.blocked]),
    [['SQUAD', '小队', null], ['ALLIANCE', '联盟', null], ['NATION', '国家', null]],
    '三行都带服务端那句"能不能发起"，客户端不再判第二遍')
  assert.equal(h.lastCompose?.rallyScope, 'SQUAD', '进集结态先停在玩家已经点过的那条路（小队）')
  assert.equal(h.lastCompose?.rallyNumbers?.length, 0, '小队层的上限与时长由服务端自己定，没有可填的数')

  h.root.setComposeRallyScope('ALLIANCE')
  assert.equal(h.lastCompose?.rallyScope, 'ALLIANCE')
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => [row.field, row.text]),
    [['maxMembers', '12/12人'], ['prepareMinutes', '30分']],
    '起始值取自政策：上界是"此刻按实际人数算出来的 12"而不是 global 表里的 20，时长是服务端给的 defaultPrepareMinutes')
  assert.equal(h.http.countOf('/rally/alliance'), 0, '选层级不发请求')
})

test('B26 S14：联盟层确认 → 发 /rally/alliance 带那两个数与承诺的兵，不再走小队口', async () => {
  const h = await rallyComposeHarness()
  h.root.setComposeRallyScope('ALLIANCE')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.events.length = 0
  await h.root.confirmMarch()
  const sent = h.http.calls.filter(c => c.path === '/rally/alliance').at(-1)
  assert.ok(sent !== undefined, '联盟集结要真发出去')
  assert.deepEqual(sent?.body.targetCoord, { x: 60, y: 60 })
  assert.equal(sent?.body.targetType, 'PLAYER_CITY')
  assert.equal(sent?.body.maxMembers, 12, '人数上限照政策那一刻的值')
  assert.equal(sent?.body.prepareMinutes, 30)
  assert.deepEqual(sent?.body.troops, [{ unitId: 'unit_infantry_t1', count: 30 }],
    '发起人的兵只有这一个入口')
  assert.equal(h.http.countOf('/rally/squad'), 0, '选了联盟层就不该打到小队口')
  assert.equal(h.http.countOf('/world/march'), 0)
  assert.deepEqual(h.events.find(e => e.name === 'rally_initiate')?.params,
    { scope: 'ALLIANCE', troops: '30' }, '层级要分得开：看板靠它才知道联盟集结有没有人用')
})

// ---------- V22-b：国家层集结的客户端入口 ----------

test('V22-b：切到国家层亮的是政策里 nation 那一份数，不是联盟那一份', async () => {
  const h = await rallyComposeHarness()
  h.root.setComposeRallyScope('NATION')
  assert.equal(h.lastCompose?.rallyScope, 'NATION')
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => [row.field, row.text]),
    [['maxMembers', '30/30人'], ['prepareMinutes', '30分']],
    '国家层的人数上限只能是服务端折出来的那一份：写口夹 nationRallyCap，读口若回联盟的 12 就是两套数（V24-D1 点名处）')
  assert.equal(h.http.countOf('/rally/nation'), 0, '选层级不发请求')
})

test('V22-b：国家层确认 → 发 /rally/nation 带那两个数与承诺的兵，不打联盟口也不打小队口', async () => {
  const h = await rallyComposeHarness()
  h.root.setComposeRallyScope('NATION')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.events.length = 0
  await h.root.confirmMarch()
  const sent = h.http.calls.filter(c => c.path === '/rally/nation').at(-1)
  assert.ok(sent !== undefined, '国家集结要真发出去')
  assert.equal(sent?.body.targetType, 'PLAYER_CITY')
  assert.equal(sent?.body.maxMembers, 30, '人数上限照政策那一刻的国家值')
  assert.equal(sent?.body.prepareMinutes, 30)
  assert.deepEqual(sent?.body.troops, [{ unitId: 'unit_infantry_t1', count: 30 }])
  assert.ok(String(sent?.body.requestId ?? '').length > 0, 'requestId 由传输层注入（一次确认 = 一次新意图）')
  assert.equal(h.http.countOf('/rally/alliance'), 0, '选了国家层就不该打到联盟口')
  assert.equal(h.http.countOf('/rally/squad'), 0)
  assert.equal(h.http.countOf('/world/march'), 0)
  assert.deepEqual(h.events.find(e => e.name === 'rally_initiate')?.params,
    { scope: 'NATION', troops: '30' }, '三档的埋点要分得开')
})

test('V22-b：政策说国家层发起不了 → 点「国家」不切过去、把那一句人话写在提示行、一条写请求都不发', async () => {
  const h = await rallyComposeHarness({
    squad: { minMembers: 2, maxMembers: 5, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: true, reason: null },
    alliance: { minMembers: 2, maxMembers: 12, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: true, reason: null },
    nation: { minMembers: 2, maxMembers: 50, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: false,
      reason: '你当前的职位不能发起集结' },
    serverNow: SERVER_NOW,
  })
  const row = h.lastCompose?.rallyScopes?.find(r => r.scope === 'NATION')
  assert.equal(row?.blocked, '你当前的职位不能发起集结',
    '灰键与理由只有一个出处：政策那份视图（客户端不按职位自己判，也不印 OFFICER 这类原文）')
  h.root.setComposeRallyScope('NATION')
  assert.equal(h.lastCompose?.rallyScope, 'SQUAD', '政策说不能就不切层')
  assert.equal(h.lastCompose?.notice, '你当前的职位不能发起集结')
  assert.equal(h.http.countOf('/rally/nation'), 0, '灰了就一个请求都不发')
  // 另一档仍可发起：不能被国家层的拒绝连着把联盟也灰掉
  h.root.setComposeRallyScope('ALLIANCE')
  assert.equal(h.lastCompose?.rallyScope, 'ALLIANCE')
})

test('V22-b：国家层的两个数按国家的界夹，不借联盟的界', async () => {
  const h = await rallyComposeHarness()
  h.root.setComposeRallyScope('NATION')
  for (let i = 0; i < 40; i++) {
    // 一次一档（RALLY_STEPS 定的是"按人走一步"），所以到界要来回点够数，不是一次 -100
    h.root.adjustComposeRallyNumber('maxMembers', 1)
  }
  assert.equal(h.lastCompose?.rallyNumbers?.[0]?.value, 30,
    '上界是国家那份的 30：若夹到联盟的 12，玩家会以为"加不上去是功能坏了"')
  assert.equal(h.lastCompose?.rallyNumbers?.[0]?.max, 30)
  for (let i = 0; i < 40; i++) {
    h.root.adjustComposeRallyNumber('maxMembers', -1)
    h.root.adjustComposeRallyNumber('prepareMinutes', -1)
  }
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => row.value), [2, 10],
    '下界同样来自国家那份政策（最少人数与最短时长）')
})

test('V22-b：旧后端没有 nation 那一份时不当成"用联盟的" —— 层级切得过去但不猜数', async () => {
  const h = await rallyComposeHarness({
    squad: { minMembers: 2, maxMembers: 5, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: true, reason: null },
    alliance: { minMembers: 2, maxMembers: 12, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: true, reason: null },
    serverNow: SERVER_NOW,
  })
  h.root.setComposeRallyScope('NATION')
  assert.equal(h.lastCompose?.rallyScope, 'NATION', '读不到国家政策不是"你不行"')
  assert.equal(h.lastCompose?.rallyNumbers?.length, 0,
    '缺的那一份就是没有 ⇒ 一行数都不画；回联盟那一份会把 12 说成国家的上限')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/rally/nation'), 0, '猜出来的数不许真的发出去')
})

// ---------- #791：发起成功的回执必须有玩家看得见的出口 ----------

/**
 * 回执原先写成 `composeNotice`，而成功那一帧同时 `composeTarget = null`
 * ⇒ `MarchComposeOverlay.render` 见到空 target 直接隐藏早退，那句话写在看不见的层上。
 * 这三条钉的是"改走全局飘字之后"：回执必须从 `hint` 出口出来，且**不再**留在编成视图里。
 */
for (const [scope, path, expect] of [
  ['SQUAD', '/rally/squad', '已发起集结：邻居'],
  ['ALLIANCE', '/rally/alliance', '已发起联盟集结：邻居'],
  ['NATION', '/rally/nation', '已发起国家集结：邻居'],
] as const) {
  test(`#791：${scope} 层发起成功 → 回执走全局飘字，不留在已关闭的编成层里`, async () => {
    const h = await rallyComposeHarness()
    if (scope !== 'SQUAD') {
      h.root.setComposeRallyScope(scope)
    }
    h.root.pickMarchUnit('unit_infantry_t1', 30)
    h.resetHints()
    await h.root.confirmMarch()
    assert.equal(h.http.countOf(path), 1, '这一层要真发出去（回执的前提是成功）')
    assert.deepEqual(h.hintReceipts as string[], [expect],
      '那句"已发起…"必须交给飘字出口 —— 它是玩家唯一能看到的成功确认')
    assert.notEqual(h.lastCompose?.notice, expect,
      '同一句不许再写回编成层的提示行（那一层此刻已经关了，写了就是死码）')
  })
}

test('#791：出征成功那句也走同一个出口（五处同形，一次扫干净）', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.resetHints()
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/world/march'), 1)
  assert.deepEqual(h.hintReceipts as string[], ['已出征：邻居'])
})

test('B26 S14：政策说这一层发起不了 → 点「联盟」不切过去，把那一句人话写在提示行', async () => {
  const h = await rallyComposeHarness({
    squad: { minMembers: 2, maxMembers: 5, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: true, reason: null },
    alliance: { minMembers: 2, maxMembers: 2, minPrepareMinutes: 10, maxPrepareMinutes: 30,
      defaultPrepareMinutes: 30, canStart: false,
      reason: '你还没有联盟，先申请加入或建一个再发起集结' },
    serverNow: SERVER_NOW,
  })
  h.root.setComposeRallyScope('ALLIANCE')
  assert.equal(h.lastCompose?.rallyScope, 'SQUAD', '政策说不能就不切层')
  assert.equal(h.lastCompose?.notice, '你还没有联盟，先申请加入或建一个再发起集结',
    '原因是服务端那句原话，客户端不另写一遍')
  assert.equal(h.http.countOf('/rally/alliance'), 0)
})

test('B26 S14：那两个数夹在政策的界内，越界的按键直接不画', async () => {
  const h = await rallyComposeHarness()
  h.root.setComposeRallyScope('ALLIANCE')
  h.root.adjustComposeRallyNumber('maxMembers', 1)
  assert.equal(h.lastCompose?.rallyNumbers?.[0]?.value, 12, '已经在上界 ⇒ 加不动（发出去必然被服务端夹回去）')
  h.root.adjustComposeRallyNumber('prepareMinutes', -1)
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => row.value), [12, 25])
  for (let i = 0; i < 30; i++) {
    // 远超下界：夹住而不是绕回，也不是靠表现层少画一颗键来"挡"
    h.root.adjustComposeRallyNumber('prepareMinutes', -1)
    h.root.adjustComposeRallyNumber('maxMembers', -1)
  }
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => row.value), [2, 10],
    '下界是政策的最少人数与最短时长（一个人「集结」就是普通出征）')
  assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => [row.value > row.min, row.value < row.max]),
    [[false, true], [false, true]], '到界那一侧的键不画：灰键会让玩家以为坏了')
})

test('B26 S14：政策还没拉到时不猜数 —— 层级切得过去，但确认拦成一句人话、一条写请求都不发', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', Object.assign({}, ROUTES['/social/summary'], {
    squad: { id: 'SQ_MINE', name: '我的队', memberCount: 3 },
  }))
  h.http.failPaths.add('/rally/policy')
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.toggleComposeRally()
  h.root.setComposeRallyScope('ALLIANCE')
  assert.equal(h.lastCompose?.rallyScope, 'ALLIANCE', '读不到政策不是"你不行"，不挡着玩家选')
  assert.equal(h.lastCompose?.rallyNumbers?.length, 0, '没有政策就没有界 ⇒ 一行数都不画，不猜一组')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/rally/alliance'), 0, '猜出来的数不许真的发出去')
  assert.ok((h.lastCompose?.notice ?? '').includes('还没拉到'), '要说清为什么按不动，以及缺的是哪一样')
})

test('B26 S14：从没开过社交页的玩家切进集结态会补拉一次政策；政策已在手上就不重复拉', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  assert.equal(h.http.countOf('/rally/policy'), 0, '政策不在首屏预拉里（与创建政策同一条预算纪律）')
  await h.root.toggleComposeRally()
  assert.equal(h.http.countOf('/rally/policy'), 1,
    '不补这一次，玩家看到的是「没有层级可切、两个数一行都不画」的面板')
  h.root.setComposeRallyScope('ALLIANCE')
  assert.equal(h.lastCompose?.rallyNumbers?.length, 2, '补拉到的政策当场就把两行数字画上')
  h.root.toggleComposeRally()
  await h.root.toggleComposeRally()
  assert.equal(h.http.countOf('/rally/policy'), 1, '已经在手上就不重复拉')
})

/** 集结那一枪的响应体（面板只把它当"成功了"的信封用）。 */
function rallyShape(): Record<string, unknown> {
  return {
    id: 'r_new', leaderId: 'p_me', allianceId: null, scope: 'SQUAD',
    targetType: 'PLAYER_CITY', targetCoord: { x: 60, y: 60 }, targetName: '邻居',
    state: 'PREPARING', departAt: SERVER_NOW + 600000, prepareMinutes: 10,
    maxMembers: 5, memberCount: 1, troops: 30, myPlayerId: 'p_me',
  }
}
test('V02-S1：集结列表递下来时带上我的 id —— 「我参没参」要用它去对服务端给的名单', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('rallies')
  assert.equal(h.lastRallies?.source.rallies.length, 1)
  assert.equal(h.lastRallies?.myPlayerId, h.store.getState().playerId,
    'playerId 由编排层给（纯逻辑层拿它去对 members）')
  assert.equal(h.lastRallies?.notice, null)
})

test('集结列表里已经没有这一支时点加入：不发请求，原因要写进列表那条说明', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('rallies')
  const before = h.http.calls.length

  // 真实竞态：列表拉回来之后、玩家点下去之前那一支正好结束了
  await h.root.beginRallyCompose('rally-already-over')

  assert.equal(h.http.calls.length, before, '列表里没有这一支，一个请求都不该多发')
  assert.deepEqual(h.errors.at(-1), ['rallies', '这一支集结已经结束了'])
  // console 那条只有开发者看得见（#356/#357/#358）；同一句话要落到列表那条 `notice` 上，
  // 走的是 `deliverRallies` 这条**纯重递**（上面那条 calls.length 不变就是它没顺手重拉）
  assert.equal(h.lastRallies?.notice, '这一支集结已经结束了')
})

test('V02-S1：给集结编队后确认 → POST /rally/join 带 rallyId 与承诺的兵力，并重拉列表', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.refresh('rallies')
  const before = h.http.countOf('/rally/join')
  h.root.beginRallyCompose('r-1')
  assert.equal(h.http.countOf('/rally/join'), before, '编队只是准备：确认之前不发请求')
  assert.equal(h.lastCompose?.targetName, '集结目标')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  const sent = h.http.calls.filter(c => c.path === '/rally/join').at(-1)
  assert.equal(sent?.body.rallyId, 'r-1', '带的是那一支集结的 id')
  assert.deepEqual(sent?.body.troops, [{ unitId: 'unit_infantry_t1', count: 30 }],
    '承诺的兵力来自编队勾选（形状与出征一致）')
  assert.deepEqual(sent?.body.heroes, [], '空选择提交空候选名单，由服务端决定集结站位')
  assert.equal(h.lastRallies?.notice, '已加入集结：承诺的兵力已锁定')
  assert.equal(h.http.countOf('/rally/list') > 1, true, '成功之后重拉列表（人数变了）')
})

test('V02-S1：退出与取消是两条路 —— 发起人「取消」不该被当成「退出」', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('rallies')
  await h.root.quitRally('r-1')
  assert.equal(h.http.countOf('/rally/quit'), 1)
  await h.root.cancelRally('r-1')
  assert.equal(h.http.countOf('/rally/cancel'), 1)
  assert.equal(h.http.countOf('/rally/quit'), 1, '取消走的是另一条路，不该顺带发一次退出')
  assert.equal(h.http.calls.filter(c => c.path === '/rally/cancel').at(-1)?.body.rallyId, 'r-1')
})

test('勾选后确认 → POST /world/march 只带选中的行、坐标是目标的、requestId 是新生成的', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  const marchesBefore = h.http.countOf('/world/marches')

  await h.root.confirmMarch()

  const sent = h.http.calls.filter(c => c.path === '/world/march').at(-1)
  assert.ok(sent, '确认必须真的发出出征请求')
  assert.equal(sent?.body.toX, 60)
  assert.equal(sent?.body.toY, 60)
  assert.equal(sent?.body.action, 'ATTACK', '搜到的目标都是玩家城，行动是 ATTACK')
  assert.deepEqual(sent?.body.units, [{ unitId: 'unit_infantry_t1', count: 30 }],
    '只带选中的行（带 0 会被服务端回「数量必须为正」）')
  assert.match(String(sent?.body.requestId), /^req-\d+$/, '键由 GameApi 每次新生成')
  assert.equal(h.lastCompose?.targetId, '', '成功之后编成收起')
  assert.equal(h.http.countOf('/world/marches'), marchesBefore + 1, '出征后要刷一次行军列表')
})

test('服务端拒绝时：提示原文、编成不收起（玩家能改完再发），且不发第二枪', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 10)

  h.http.bizFailNext = { code: 6004, msg: '战力圈层校验未通过', detail: '对方实力远弱于你' }
  await h.root.confirmMarch()

  assert.equal(h.lastCompose?.notice, '对方实力远弱于你', '服务端的理由原样进提示行')
  assert.equal(h.lastCompose?.targetId, 'P9', '被拒之后编成不收起：玩家要能改完再发')
  assert.equal(h.lastCompose?.submitting, false, '提交态要复位，否则按钮永远灰着')
  assert.equal(h.http.countOf('/world/march'), 1, '一次确认只发一枪')
})

test('B25 repeat RED 再次出征：明确确认后原样重发，兵种缺失或不足时明确拒绝', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)

  const before = h.http.countOf('/world/march')
  await h.root.repeatLastMarch()
  assert.equal(h.http.countOf('/world/march'), before, '没有上一次就不该发请求')
  assert.ok(h.hintReceipts.some(text => text.includes('还没有成功出征过')),
    '无历史原因必须走玩家可见回执口，空编成会被视图隐藏')

  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  await h.root.repeatLastMarch()
  assert.equal(h.http.countOf('/world/march'), before + 1, '打开重复确认不派兵')
  await repeatDraftControls(h.root).confirmRepeatMarch()

  const repeats = h.http.calls.filter(c => c.path === '/world/march')
  assert.equal(repeats.length, 2, '普通确认一次与重复确认一次共发两支')
  const first = repeats[0]!.body
  const second = repeats[1]!.body
  assert.deepEqual(second.units, first.units, '重复的是同一支队伍（业务字段照搬）')
  assert.deepEqual(second.heroes, first.heroes)
  assert.equal(second.toX, first.toX)
  assert.equal(second.toY, first.toY)
  assert.equal(second.action, first.action)
  assert.notEqual(second.requestId, first.requestId, '新的明确确认产生新键')
  assert.ok(h.hintReceipts.some(text => text.includes('已再次出征')),
    '成功回执必须在收起编成后仍可见')

  await h.root.repeatLastMarch()
  assert.equal(h.http.countOf('/world/march'), 2, '打开下一次重复确认仍不派兵')
  h.http.bizFailNext = { code: 6004, msg: '战力圈层校验未通过', detail: '对方实力远弱于你' }
  await repeatDraftControls(h.root).confirmRepeatMarch()
  assert.equal(h.hintReceipts.at(-1), '对方实力远弱于你', '重复请求被服务端拒绝时理由也必须可见')
  assert.equal(h.http.countOf('/world/march'), 3, '一次拒绝只发一枪')
  repeatDraftControls(h.root).cancelRepeatMarch()

  h.http.overrides.set('/army/list', { ...ARMY_FOR_MARCH, units: [] })
  await h.root.refresh('army')
  await h.root.repeatLastMarch()
  await repeatDraftControls(h.root).confirmRepeatMarch()
  assert.equal(h.http.countOf('/world/march'), 3, '缓存兵种缺失时不派遣')
  assert.match(h.hintReceipts.at(-1) ?? '', /兵种/)
  assert.equal((h.hintReceipts.at(-1) ?? '').includes('unit_infantry_t1'), false,
    '缺失兵种回退不能暴露裸ID')

  const shrunk = { ...ARMY_FOR_MARCH, units: [{ ...ARMY_FOR_MARCH.units[0]!, count: 5 },
    ARMY_FOR_MARCH.units[1]!] }
  h.http.overrides.set('/army/list', shrunk)
  await h.root.refresh('army')
  const beforeShrunk = h.http.countOf('/world/march')
  await h.root.repeatLastMarch()
  await repeatDraftControls(h.root).confirmRepeatMarch()
  assert.equal(h.http.countOf('/world/march'), beforeShrunk, '凑不齐就不发')
  assert.ok(h.hintReceipts.some(text => text.includes('30') && text.includes('现在只剩 5')),
    '兵力不足说明也必须走玩家可见回执口')
})

async function refillHarness() {
  const h = harness()
  await h.root.start('dev-refill', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.train('unit_infantry_t1', 5)
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  h.http.overrides.set('/army/autoTrain', { autoTrain: { enabled: true,
    unitId: 'unit_infantry_t1', batchCount: 5, batchBudget: 3, targetCount: 30, stopReason: null },
    serverNow: SERVER_NOW })
  h.resetHints()
  return h
}

test('目标补兵：开窗与取消不发，确认取实际成功编成和训练并生成新键', async () => {
  const h = await refillHarness()
  h.root.requestAutoRefill()
  assert.deepEqual(h.lastAutoRefill, { unitName: '重步', availableCount: 500, trainingCount: 0,
    targetCount: 30, batchCount: 5, batchBudget: 3, submitting: false, notice: null })
  assert.equal(h.http.countOf('/army/autoTrain'), 0)
  h.root.cancelAutoRefill()
  assert.equal(h.lastAutoRefill, null)
  await h.root.confirmAutoRefill()
  assert.equal(h.http.countOf('/army/autoTrain'), 0)
  for (let attempt = 0; attempt < 2; attempt++) {
    h.root.requestAutoRefill()
    await h.root.confirmAutoRefill()
    assert.equal(h.lastAutoRefill, null)
  }
  const calls = h.http.calls.filter(c => c.path === '/army/autoTrain')
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.deepEqual({ ...call.body, requestId: null }, { enabled: true,
      unitId: 'unit_infantry_t1', count: 5, targetCount: 30, batchBudget: 3, requestId: null })
    assert.match(String(call.body.requestId), /^req-/)
  }
  assert.notEqual(calls[0]!.body.requestId, calls[1]!.body.requestId)
  assert.match(h.hintReceipts.at(-1) ?? '', /补兵.*开启|开启.*补兵/)
})

test('目标补兵：未成功训练或出征时说明缺口，无弹窗与请求', async () => {
  const h = harness()
  await h.root.start('dev-refill-missing', '君')
  h.root.requestAutoRefill()
  assert.match(h.hintReceipts.at(-1) ?? '', /先手动训/)
  await h.root.train('unit_infantry_t1', 5)
  h.root.requestAutoRefill()
  assert.match(h.hintReceipts.at(-1) ?? '', /成功出征/)
  assert.equal(h.lastAutoRefill, null)
  assert.equal(h.http.countOf('/army/autoTrain'), 0)
})

test('目标补兵：提交等待时双击只发一次，不能取消后再开第二意图', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/army/autoTrain')
  h.root.requestAutoRefill()
  const pending = h.root.confirmAutoRefill()
  try {
    assert.equal(h.lastAutoRefill?.submitting, true)
    await h.root.confirmAutoRefill()
    h.root.cancelAutoRefill()
    h.root.requestAutoRefill()
    assert.equal(h.lastAutoRefill?.submitting, true)
    assert.equal(h.http.countOf('/army/autoTrain'), 1)
  } finally { release(); await pending }
  assert.equal(h.lastAutoRefill, null)
})

test('目标补兵：HTTP成功但资源阻断时如实显示停止，不说已开启', async () => {
  const h = await refillHarness()
  h.http.overrides.set('/army/autoTrain', { autoTrain: { enabled: false,
    unitId: 'unit_infantry_t1', batchCount: 5, batchBudget: 3, targetCount: 30,
    stopReason: 'RESOURCE_NOT_ENOUGH' }, serverNow: SERVER_NOW })
  h.root.requestAutoRefill()
  await h.root.confirmAutoRefill()
  assert.equal(h.lastAutoRefill?.submitting, false)
  assert.match(h.lastAutoRefill?.notice ?? '', /资源/)
  assert.equal(h.hintReceipts.some(text => text.includes('已开启')), false)
})

test('目标补兵：被业务拒绝时显示具体理由，允许玩家明确重试', async () => {
  const h = await refillHarness()
  h.root.requestAutoRefill()
  h.http.bizFailNext = { code: 5001, msg: '队列已满', detail: '训练队列已满，请等待一批完成' }
  await h.root.confirmAutoRefill()
  assert.equal(h.lastAutoRefill?.submitting, false)
  assert.equal(h.lastAutoRefill?.notice, '训练队列已满，请等待一批完成')
  await h.root.confirmAutoRefill()
  assert.equal(h.http.countOf('/army/autoTrain'), 2)
  assert.equal(h.lastAutoRefill, null)
})

test('目标补兵：切换账号使旧确认和迟到回执失效，不借用另一账号历史', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/army/autoTrain')
  h.root.requestAutoRefill()
  const pending = h.root.confirmAutoRefill()
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
    playerId: 'OTHER_ACCOUNT' })
  try {
    await h.root.start('other-device', '乙')
    h.resetHints()
  } finally { release(); await pending }
  assert.equal(h.lastAutoRefill, null)
  assert.equal(h.hintReceipts.length, 0, '旧成功不能向新号报告开启')
  h.root.requestAutoRefill()
  assert.match(h.hintReceipts.at(-1) ?? '', /先手动训/)
  assert.equal(h.http.countOf('/army/autoTrain'), 1)
})

test('目标补兵：同账号重登不能让尚未结束的策略请求旁边再发一份', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/army/autoTrain')
  h.root.requestAutoRefill()
  const pending = h.root.confirmAutoRefill()
  try {
    await h.root.start('dev-refill', '君')
    h.root.requestAutoRefill()
    await h.root.confirmAutoRefill()
    assert.equal(h.http.countOf('/army/autoTrain'), 1)
  } finally { release(); await pending }
  h.root.requestAutoRefill()
  await h.root.confirmAutoRefill()
  assert.equal(h.http.countOf('/army/autoTrain'), 2, '旧请求结束后允许玩家重新确认')
})

test('目标补兵：登录仍在等待时不使用前一账号身份重新开确认', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/player/init')
  const pending = h.root.start('other-device', '乙')
  try {
    h.root.requestAutoRefill()
    await h.root.confirmAutoRefill()
    assert.equal(h.lastAutoRefill, null)
    assert.equal(h.http.countOf('/army/autoTrain'), 0)
  } finally { release(); await pending }
})

test('目标补兵：切号后旧出征迟到成功不能关新号编成或报旧成功', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/world/march')
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  const pending = h.root.confirmMarch()
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
    playerId: 'OTHER_ACCOUNT' })
  try {
    await h.root.start('other-device', '乙')
    await h.root.searchTargets(64)
    h.root.beginMarchCompose('P9')
    h.root.pickMarchUnit('unit_infantry_t1', 10)
    h.resetHints()
  } finally { release(); await pending }
  assert.equal(h.lastCompose?.targetName, '邻居', '新号当前编成不得被旧出征成功关闭')
  assert.equal(h.hintReceipts.length, 0)
})

test('目标补兵：旧账号迟到训练不能覆盖新账号成功训练历史', async () => {
  const h = await refillHarness()
  const release = h.http.hold('/army/train')
  const pending = h.root.train('unit_infantry_t1', 99)
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
    playerId: 'OTHER_ACCOUNT' })
  try {
    await h.root.start('other-device', '乙')
    await h.root.train('unit_infantry_t1', 7)
    await h.root.searchTargets(64)
    h.root.beginMarchCompose('P9')
    h.root.pickMarchUnit('unit_infantry_t1', 30)
    await h.root.confirmMarch()
  } finally { release(); await pending }
  h.root.requestAutoRefill()
  assert.equal(h.lastAutoRefill?.batchCount, 7)
})

test('自动续训：没训过就不发请求（续的是哪一批只有玩家自己知道），训过之后按那一批发', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')

  // 还没训过任何一批：明确说清，一次请求都不发
  await h.root.toggleAutoTrain()
  assert.equal(h.http.countOf('/army/autoTrain'), 0, '没有可续的那一批就不发')
  assert.match(String(h.errors.at(-1)?.[1]), /先手动训一批/)

  // 手动训一批（成功），再开自动续训
  await h.root.train('unit_infantry_t1', 50)
  await h.root.toggleAutoTrain()

  const call = h.http.calls.find(c => c.path === '/army/autoTrain')
  assert.notEqual(call, undefined)
  assert.equal(call?.body.enabled, true)
  assert.equal(call?.body.unitId, 'unit_infantry_t1', '续的是刚才那一批的兵种')
  assert.equal(call?.body.count, 50, '数量也一样 —— 自动续训 = 按同样的兵种与数量再排一批')
  assert.ok(Number(call?.body.batchBudget) > 0, '开的时候必须带预算：不能是"只要资源够就一直训"')
  assert.equal(call?.body.targetCount, null, '不是补兵模式，没有目标数量')
  assert.match(String(call?.body.requestId), /^req-/, '幂等键由编排层注入')
  assert.equal(h.events.at(-1)?.name, 'auto_train')
  assert.deepEqual(h.events.at(-1)?.params, { on: 'true' })
})

test('自动续训：开着的时候点一下就是关，且只发 enabled:false', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  // 服务端说它开着（这份策略来自 /army/list，不是客户端自己记的）
  h.http.overrides.set('/army/list', { ...ARMY_FOR_MARCH,
    autoTrain: { enabled: true, unitId: 'unit_infantry_t1', batchCount: 50, batchBudget: 2,
      targetCount: 0, stopReason: null } })
  await h.root.refresh('army')

  await h.root.toggleAutoTrain()

  const call = h.http.calls.find(c => c.path === '/army/autoTrain')
  assert.equal(call?.body.enabled, false)
  assert.equal(call?.body.unitId, null, '关掉不必再报一遍目标（契约明写）')
  assert.equal(call?.body.batchBudget, null)
  assert.deepEqual(h.events.at(-1)?.params, { on: 'false' })
})

test('自动续训：被拒时把服务端的理由原样说出去，不静默', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.train('unit_infantry_t1', 50)

  h.http.bizFailNext = { code: 1001, msg: '请求参数不合法', detail: '一次最多自动排 5 批，请求了 6 批' }
  await h.root.toggleAutoTrain()

  assert.deepEqual(h.errors.at(-1), ['army', '一次最多自动排 5 批，请求了 6 批'])
})

function offlineLogin(h: Harness, playerId: string, previousLoginAt: number | null,
                      reportIds: readonly string[], woodPerHour = 0): Promise<boolean> {
  h.http.overrides.set('/player/init', {
    ...ROUTES['/player/init'] as Record<string, unknown>, playerId, isNewPlayer: previousLoginAt === null,
    offlineReport: { previousLoginAt, minIdleMinutes: 10, minItems: 1 },
  })
  h.http.overrides.set('/city/list', {
    ...ROUTES['/city/list'] as Record<string, unknown>,
    resources: { WOOD: { current: 5000, cap: 20000, protectedAmount: 0, perHour: woodPerHour,
      lastSettle: SERVER_NOW } },
  })
  h.http.overrides.set('/social/summary', { ...ROUTES['/social/summary'] as Record<string, unknown>, events: [] })
  const reports = ROUTES['/battle/reports'] as { reports: Record<string, unknown>[] }
  h.http.overrides.set('/battle/reports', {
    reports: reportIds.map(reportId => ({ ...reports.reports[0], reportId })), serverNow: SERVER_NOW,
  })
  return h.root.start('dev-' + playerId, playerId)
}

function completedBuilding(id: string, level: number, lastFinishedAt: number | null) {
  return { id, configId: 'lumber_camp', name: '伐木场', level, gridX: 1, gridY: 2,
    status: 'IDLE', finishAt: null, lastFinishedAt, remainingSeconds: null, progress: 0,
    startedAt: 0, totalSeconds: 0, helpCount: 0 }
}

function buildingEvents(h: Harness) {
  return h.events.filter(e => e.name === 'building_upgrade_finish').map(e => e.params)
}

function cityWith(...buildings: unknown[]) {
  return { ...ROUTES['/city/list'] as Record<string, unknown>, buildings, serverNow: SERVER_NOW + 1000 }
}

test('B16 建筑完成只认服务端窗口内实际完成的等级，复读、再升和暂停不重报', async t => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  const from = SERVER_NOW - 60_000
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>,
    isNewPlayer: false, offlineReport: { previousLoginAt: from, minIdleMinutes: 10, minItems: 1 } })
  const wood = completedBuilding('bld_player_lumber_camp', 2, from + 1)
  const pending = { ...completedBuilding('pending', 1, null), status: 'UPGRADING', finishAt: from + 5 }
  const legacy = { id: 'legacy', configId: 'lumber_camp', level: 3 }
  h.http.overrides.set('/city/list', cityWith(wood, legacy, pending,
    completedBuilding('old', 2, from), completedBuilding('future', 2, SERVER_NOW + 1001),
    completedBuilding('empty', 0, from + 5)))
  assert.equal(await h.root.start('A', '甲'), true)
  assert.deepEqual(buildingEvents(h), [{ buildingId: 'lumber_camp', level: '2', offlineSec: '' }])
  assert.equal(h.timeSync.serverNow(), SERVER_NOW)
  assert.equal(h.attached.includes('offlineReport'), false)
  h.http.overrides.set('/city/list', cityWith({ ...wood, status: 'PAUSED', finishAt: SERVER_NOW - 1 }))
  await h.root.refresh('city')
  await h.root.start('A', '甲')
  assert.equal(buildingEvents(h).length, 1)
})

test('B16 建筑完成时收割回执与刷新共用一次，以实际收割清单兼容旧响应', async () => {
  const h = harness()
  await h.root.start('A', '甲')
  const first = completedBuilding('wood', 1, SERVER_NOW + 1)
  const second = completedBuilding('wood', 2, SERVER_NOW + 800)
  h.http.overrides.set('/city/collect', { collected: [first], output: [], serverNow: SERVER_NOW + 1 })
  h.http.failPaths.add('/city/list')
  await h.root.collect('wood')
  assert.equal(buildingEvents(h).length, 1)
  h.http.failPaths.delete('/city/list')
  h.http.overrides.set('/city/list', cityWith(first))
  await h.root.refresh('city')
  const legacy = { id: 'wood', configId: 'lumber_camp', level: 2 }
  h.http.overrides.set('/city/collect', { collected: [legacy], output: [], serverNow: SERVER_NOW + 900 })
  h.http.overrides.set('/city/list', cityWith(second))
  await h.root.collect(null)
  await h.root.collect(null)
  assert.deepEqual(buildingEvents(h), [
    { buildingId: 'lumber_camp', level: '1', offlineSec: '' },
    { buildingId: 'lumber_camp', level: '2', offlineSec: '' },
  ])
})

test('B16 建筑完成按玩家隔离，新号的历史快照和迟到的旧收割都不能记到新号', async () => {
  const h = harness()
  const before = completedBuilding('wood', 1, SERVER_NOW - 5)
  const current = completedBuilding('wood', 2, SERVER_NOW + 5)
  h.http.overrides.set('/city/list', cityWith(before))
  await h.root.start('A', '甲')
  assert.deepEqual(buildingEvents(h), [])
  h.http.overrides.set('/city/list', cityWith(current))
  await h.root.refresh('city')
  const release = h.http.hold('/city/collect')
  h.http.overrides.set('/city/collect', { collected: [completedBuilding('wood', 3, SERVER_NOW + 9)],
    output: [], serverNow: SERVER_NOW + 9 })
  const old = h.root.collect('wood')
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>, playerId: 'P2' })
  await h.root.start('B', '乙')
  const calls = h.http.calls.length
  release()
  await old
  assert.equal(h.http.calls.length, calls)
  assert.deepEqual(h.errors, [])
  assert.deepEqual(buildingEvents(h).map(event => event.level), ['2', '2'])
})

test('B16 建筑完成在加速后等到列表真实收割，剩余为零和预计到点都不算完成', async () => {
  const h = harness()
  await h.root.start('A', '甲')
  const wood = completedBuilding('wood', 2, SERVER_NOW + 1000)
  h.http.overrides.set('/city/speedUp', { buildingId: 'wood', finished: true, remainingSeconds: 0, reducedSeconds: 7 })
  h.http.overrides.set('/city/list', cityWith({ ...wood, level: 1, lastFinishedAt: null,
    status: 'UPGRADING', finishAt: SERVER_NOW }))
  await h.root.speedUpBuilding('wood', 'GOLD')
  assert.deepEqual(buildingEvents(h), [])
  h.http.overrides.set('/city/list', cityWith(wood))
  await h.root.refresh('city')
  await h.root.refresh('city')
  assert.deepEqual(buildingEvents(h), [{ buildingId: 'lumber_camp', level: '2', offlineSec: '' }])
})

test('B16 建筑完成换号登录未返回时，旧内城不能按新会话发起拉取和收割', async () => {
  const h = harness()
  await h.root.start('A', '甲')
  const release = h.http.hold('/player/init')
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>, playerId: 'P2' })
  const switching = h.root.start('B', '乙')
  const calls = h.http.calls.length
  try {
    await h.root.refresh('city')
    await h.root.collect(null)
    assert.deepEqual(h.http.calls.slice(calls).map(call => call.path), [])
  } finally {
    release()
    await switching
  }
  assert.deepEqual(buildingEvents(h), [])
})

test('B16 建筑完成重试、失败和乱序回包按实例等级去重，切回本人不重报', async () => {
  const h = harness()
  await h.root.start('A', '甲')
  const collect = (level: number) => ({ collected: [completedBuilding('wood', level, SERVER_NOW + level)],
    output: [], serverNow: SERVER_NOW + 10 })
  h.http.failPaths.add('/city/collect')
  await h.root.collect('wood')
  assert.equal(buildingEvents(h).length, 0)
  h.http.failPaths.delete('/city/collect')
  h.http.queueResponses('/city/collect', collect(2), collect(3), collect(3))
  const release = h.http.hold('/city/collect')
  const older = h.root.collect('wood')
  await h.root.collect('wood')
  release()
  await older
  await h.root.collect('wood')
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>, playerId: 'P2' })
  await h.root.start('B', '乙')
  h.http.overrides.delete('/player/init')
  h.http.overrides.set('/city/list', cityWith(completedBuilding('wood', 3, SERVER_NOW + 3)))
  await h.root.start('A', '甲')
  assert.deepEqual(buildingEvents(h).map(event => event.level), ['3', '2'])
})

function buildingStore(initial: string | null = null) {
  const records = new Map<string, string>()
  return {
    getItem(key: string) { return records.get(key) ?? initial },
    setItem(key: string, value: string) { records.set(key, value) },
  }
}

function returningCity(h: Harness, playerId: string, previousLoginAt: number) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>,
    playerId, isNewPlayer: false, serverNow: SERVER_NOW + 600,
    offlineReport: { previousLoginAt, minIdleMinutes: 10, minItems: 1 } })
  h.http.overrides.set('/city/list', cityWith(completedBuilding('wood', 2, SERVER_NOW + 20)))
}

test('B16 建筑完成冷启跳过已报的在线升级，其他账号不共享相同的实例', async () => {
  const history = buildingStore()
  const first = harness({ history })
  await first.root.start('A', '甲')
  first.http.overrides.set('/city/list', cityWith(completedBuilding('wood', 2, SERVER_NOW + 20)))
  await first.root.refresh('city')
  assert.equal(buildingEvents(first).length, 1)
  const next = harness({ history })
  returningCity(next, 'P1', SERVER_NOW)
  await next.root.start('A', '甲')
  assert.deepEqual(buildingEvents(next), [])
  returningCity(next, 'P2', SERVER_NOW)
  await next.root.start('B', '乙')
  assert.equal(buildingEvents(next).length, 1)
})

test('B16 建筑完成首屏读失败，下次冷启补报先前窗口的实际收割', async () => {
  const history = buildingStore()
  const first = harness({ history })
  returningCity(first, 'P1', SERVER_NOW)
  first.http.failPaths.add('/city/list')
  await first.root.start('A', '甲')
  assert.deepEqual(buildingEvents(first), [])
  const next = harness({ history })
  returningCity(next, 'P1', SERVER_NOW + 600)
  await next.root.start('A', '甲')
  assert.deepEqual(buildingEvents(next), [{ buildingId: 'lumber_camp', level: '2', offlineSec: '' }])
})

test('B16 建筑完成存储损坏或访问失败，继续登录并在内存去重', async () => {
  for (const history of [buildingStore('{'), buildingStore('{"since":-1,"reported":1}'), {
    getItem() { throw new Error('storage disabled') }, setItem() { throw new Error('storage disabled') },
  }]) {
    const h = harness({ history })
    returningCity(h, 'P1', SERVER_NOW)
    assert.equal(await h.root.start('A', '甲'), true)
    await h.root.refresh('city')
    assert.equal(buildingEvents(h).length, 1)
  }
})

for (const path of ['/city/list', '/city/harvest-learning', '/city/collect']) {
  test('B16 建筑完成在弱网重试前换号，旧请求不能借用新身份 ' + path, async () => {
    let switchAccount = false
    const h = harness({ resourceTeaching: true, delay: async () => {
      if (!switchAccount) return
      switchAccount = false
      h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>, playerId: 'P2' })
      await h.root.start('B', '乙')
    } })
    h.http.overrides.set('/city/harvest-learning', { unlocked: false })
    await h.root.start('A', '甲')
    const oldCount = h.http.countOf(path)
    const get = h.http.get.bind(h.http)
    const post = h.http.post.bind(h.http)
    switchAccount = true
    h.http.get = async (url, headers) => {
      const response = await get(url, headers)
      if (switchAccount && new URL(url).pathname === path) throw new Error('response lost')
      return response
    }
    h.http.post = async (url, body, headers) => {
      const response = await post(url, body, headers)
      if (switchAccount && new URL(url).pathname === path) throw new Error('response lost')
      return response
    }
    if (path === '/city/collect') await h.root.collect(null)
    else await h.root.refresh('city')
    assert.equal(h.root.playerId, 'P2')
    assert.equal(h.http.countOf(path) - oldCount, path === '/city/collect' ? 1 : 2)
    assert.deepEqual(buildingEvents(h), [])
    assert.deepEqual(h.errors, [])
  })
}

test('B25 建筑跨到期重登显示一次，旧列表和下一次登录不重报', async t => {
  // 与 harness 的请求时钟对齐，TimeSync 会叠加服务端偏移。
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  const finish = SERVER_NOW - 1_800_000
  const old = { id: 'wood', configId: 'lumber_camp', name: '伐木场', level: 1, gridX: 1, gridY: 1,
    status: 'IDLE', finishAt: null, remainingSeconds: null, progress: 0, startedAt: 0, totalSeconds: 0, helpCount: 0 }
  const settled = { ...old, lastFinishedAt: finish }
  const login = async (building: typeof old, previousLoginAt = SERVER_NOW - 3_600_000) => {
    h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>,
      offlineReport: { previousLoginAt, minIdleMinutes: 10, minItems: 1 } })
    h.http.overrides.set('/city/list', { ...ROUTES['/city/list'] as Record<string, unknown>,
      resources: {}, buildings: [building] })
    h.http.overrides.set('/battle/reports', { reports: [], serverNow: SERVER_NOW })
    h.http.overrides.set('/social/summary', { ...ROUTES['/social/summary'] as Record<string, unknown>, events: [] })
    assert.equal(await h.root.start('device-b25', '君'), true)
    assert.equal(h.timeSync.serverNow(), SERVER_NOW)
  }
  await login(old)
  assert.equal(h.attached.includes('offlineReport'), false)
  await login(settled)
  assert.deepEqual(h.lastOfflineReport?.items.map(i => i.key), ['buildings'])
  await login(settled)
  await login(settled, finish)
  assert.equal(h.attached.filter(key => key === 'offlineReport').length, 1)
  assert.equal(h.events.filter(e => e.name === 'offline_report').length, 1)
})

test('B25 相邻登录只计各自窗口的明细，换设备也不重报预拉期间到点的建筑', async t => {
  // /player/init 之后 600ms 才拿到城市，第二次登录换一台设备，没有上一批的内存指纹。
  let clock = 1_000
  t.mock.method(Date, 'now', () => clock)
  const building = { configId: 'lumber_camp', name: '伐木场', level: 2, gridX: 1, gridY: 1,
    status: 'IDLE', finishAt: null, remainingSeconds: 0, progress: 10000, startedAt: 0, totalSeconds: 0, helpCount: 0 }
  const reports = ROUTES['/battle/reports'] as { reports: Record<string, unknown>[] }
  const hour = 3_600_000
  const times = [SERVER_NOW - hour, SERVER_NOW, SERVER_NOW + 1]
  const login = async (device: string, now: number) => {
    clock = 1_000
    const h = harness()
    h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>, serverNow: now,
      offlineReport: { previousLoginAt: now - hour, minIdleMinutes: 10, minItems: 1 } })
    h.http.overrides.set('/city/list', { ...ROUTES['/city/list'] as Record<string, unknown>, serverNow: now + 600,
      resources: { WOOD: { current: 1, cap: 20000, protectedAmount: 0, perHour: 7200, lastSettle: now + 600 } },
      buildings: times.map((lastFinishedAt, i) => ({ ...building, id: 'b' + i, lastFinishedAt })) })
    h.http.overrides.set('/battle/reports', { serverNow: now + 600,
      reports: times.map((createdAt, i) => ({ ...reports.reports[0], reportId: 'r' + i, createdAt })) })
    h.http.overrides.set('/social/summary', { ...ROUTES['/social/summary'] as Record<string, unknown>,
      events: times.map((occurredAt, i) => ({ ...memberAttack('e' + i), occurredAt })) })
    const release = h.http.hold('/city/list')
    const started = h.root.start(device, '君')
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/city/list'), 1)
    clock += 600
    release()
    assert.equal(await started, true)
    assert.equal(h.http.countOf('/battle/reports'), 1)
    assert.equal(h.events.filter(e => e.name === 'offline_report').length, 1)
    const items = h.lastOfflineReport?.items ?? []
    assert.equal(items[0]?.detail, '木材 约+7200')
    return items.map(i => i.sourceIds)
  }
  assert.deepEqual(await login('dev-1', SERVER_NOW), [
    [String(SERVER_NOW - hour)], ['b1:' + SERVER_NOW], ['r1'], ['e1'],
  ])
  assert.deepEqual(await login('dev-2', SERVER_NOW + hour), [
    [String(SERVER_NOW)], ['b2:' + (SERVER_NOW + 1)], ['r2'], ['e2'],
  ])
})

test('B25 离门槛还差 1ms 时，首屏预拉耗时不能触发战报请求', async t => {
  let clock = 1_000
  t.mock.method(Date, 'now', () => clock)
  const h = harness()
  const release = h.http.hold('/city/list')
  const started = offlineLogin(h, 'A', SERVER_NOW - 599_999, ['r1'], 3600)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf('/city/list'), 1)
  clock += 600
  release()
  assert.equal(await started, true)
  assert.equal(h.http.countOf('/battle/reports'), 0)
  assert.equal(h.lastOfflineReport, null)
  assert.equal(h.events.filter(e => e.name === 'offline_report').length, 0)
})

test('B25 汇总按玩家隔离，同一玩家重看同一批仍只弹一次', async t => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  const previous = SERVER_NOW - 3_600_000
  for (const [owner, expected] of [['A', 1], ['A', 1], ['B', 2], ['A', 2]] as const) {
    assert.equal(await offlineLogin(h, owner, previous, ['shared-report']), true)
    assert.equal(h.root.playerId, owner)
    assert.equal(h.attached.filter(key => key === 'offlineReport').length, expected)
  }
  assert.equal(h.events.filter(e => e.name === 'offline_report').length, 2)
})

test('B25 汇总按战报身份去重，乱序不重弹，胜负数相同的新战报也展示', async t => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  const previous = SERVER_NOW - 3_600_000
  await offlineLogin(h, 'A', previous, ['r1', 'r2'])
  await offlineLogin(h, 'A', previous, ['r2', 'r1'])
  assert.equal(h.attached.filter(key => key === 'offlineReport').length, 1)
  await offlineLogin(h, 'A', previous, ['r2', 'r3'])
  assert.equal(h.attached.filter(key => key === 'offlineReport').length, 2)
  assert.equal(h.events.filter(e => e.name === 'offline_report').length, 2)
})

test('B25 换号读城失败时只报本号战斗，不能混入上个玩家的资源', async t => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  assert.equal(await offlineLogin(h, 'A', null, [], 731), true)
  assert.ok(h.attached.includes('city'))
  h.http.failPaths.add('/city/list')
  assert.equal(await offlineLogin(h, 'B', SERVER_NOW - 3_600_000, ['r-b']), true)
  assert.deepEqual(h.errors, [['city', '服务繁忙']])
  assert.deepEqual(h.lastOfflineReport?.items.map(item => item.key), ['battles:1:1'])
  assert.deepEqual(h.events.filter(e => e.name === 'offline_report').map(e => e.params), [{ items: '1' }])
})

for (const path of ['/battle/reports', '/city/list', '/city/harvest-learning']) {
  test('B25 旧登录晚到不再组装汇总、提示失败或触发新请求 ' + path, async t => {
    t.mock.method(Date, 'now', () => 1_000)
    const h = harness({ resourceTeaching: true })
    h.http.overrides.set('/city/harvest-learning', { unlocked: false })
    const release = h.http.hold(path)
    const previous = SERVER_NOW - 3_600_000
    const obsolete = offlineLogin(h, 'A', previous, ['r-a'], 731)
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf(path), 1)
    const newPlayer = path === '/battle/reports'
    assert.equal(await offlineLogin(h, 'B', newPlayer ? null : previous, [], 432), true)
    const before = h.http.calls.length
    release()
    const result = await obsolete
    assert.equal(h.root.playerId, 'B')
    assert.equal(h.attached.filter(key => key === 'offlineReport').length, newPlayer ? 0 : 1)
    assert.equal(h.events.filter(e => e.name === 'offline_report').length, newPlayer ? 0 : 1)
    assert.equal(h.http.calls.length, before)
    assert.deepEqual(h.errors, [])
    assert.equal(result, false)
  })
}

test('「自上次登录以来」：过了门槛且真有明细 ⇒ 弹一屏，条目与来源对得上', async () => {
  const h = harness()
  const hour = 3_600_000
  const now = SERVER_NOW
  h.http.overrides.set('/player/init', {
    ...(ROUTES['/player/init'] as Record<string, unknown>),
    offlineReport: { previousLoginAt: now - hour, minIdleMinutes: 10, minItems: 1 },
  })
  // 一处旧响应中已到点的建筑 + 一封窗口内的战报 + 一条窗口内的社交动态
  h.http.overrides.set('/city/list', {
    ...(ROUTES['/city/list'] as Record<string, unknown>),
    buildings: [{ id: 'b1', configId: 'lumber_camp', level: 8, gridX: 1, gridY: 1,
      status: 'UPGRADING', finishAt: now - 60_000, remainingSeconds: 0, progress: 10000,
      startedAt: now - hour, totalSeconds: 3600, helpCount: 0 }],
    resources: { WOOD: { current: 5000, cap: 20000, protectedAmount: 0, perHour: 200,
      lastSettle: now } },
  })
  h.http.overrides.set('/battle/reports', {
    reports: [{ reportId: 'r1', battleType: 'PVE', opponentId: null, opponentName: '营地',
      winner: 'ATTACKER', won: true, totalRounds: 5, attackerLoss: 3, defenderLoss: 30,
      createdAt: now - 30 * 60_000, expiresAt: now + hour }],
    serverNow: now,
  })
  h.http.overrides.set('/social/summary', {
    ...(ROUTES['/social/summary'] as Record<string, unknown>),
    events: [{ eventId: 'e1', type: 'MEMBER_ATTACKED', title: '盟友 张三 正在被攻击', body: null,
      coord: null, relatedId: null, occurredAt: now - 30 * 60_000, expired: false }],
  })

  await h.root.start('dev-1', '君')

  assert.notEqual(h.lastOfflineReport, null, '过门槛且有明细 ⇒ 该弹')
  const items = h.lastOfflineReport?.items ?? []
  const keys = items.map(i => i.key)
  assert.ok(keys.includes('buildings'), '旧响应中已到点的建筑要列')
  assert.ok(keys.some(k => k.startsWith('battles:')), '窗口内的战报要列')
  assert.ok(keys.some(k => k.startsWith('social:')), '窗口内的社交动态要列')
  assert.ok(keys.includes('resources'), '资源那一行也要有（文案里带"约"）')
  const building = items.find(i => i.key === 'buildings')
  assert.ok(building)
  assert.equal(building.jump, 'city')
  assert.equal(items.find(i => i.key.startsWith('battles:'))?.jump, 'reports')
  assert.deepEqual(h.events.at(-1)?.params, { items: String(items.length) })
  const jumps: unknown[][] = []
  h.targets.offlineJump = (...args) => { jumps.push(args) }
  h.root.offlineReportJump(building)
  assert.deepEqual(jumps[0], ['city', 'b1:' + (now - 60_000)])
  assert.deepEqual(h.events.at(-1), { name: 'offline_report_jump', params: { target: 'city' } })
  for (const other of [{ ...building, key: 'resources' }, { ...building, sourceIds: [] },
    { ...building, sourceIds: ['a:1', 'b:2'] }]) {
    h.root.offlineReportJump(other)
    assert.equal(jumps.at(-1)?.[0], 'city')
    assert.equal(jumps.at(-1)?.[1], undefined)
  }
})

test('「自上次登录以来」：没到时长门槛 ⇒ 不弹，而且连战报都不拉（不白打一次接口）', async () => {
  const h = harness()
  h.http.overrides.set('/player/init', {
    ...(ROUTES['/player/init'] as Record<string, unknown>),
    offlineReport: { previousLoginAt: SERVER_NOW - 60_000, minIdleMinutes: 10, minItems: 1 },
  })

  await h.root.start('dev-1', '君')

  assert.equal(h.lastOfflineReport, null, '过不了时长门槛 ⇒ 不弹')
  assert.equal(h.http.countOf('/battle/reports'), 0, '战报只在要弹的时候才拉')
})

test('点汇总里的一条：跳转意图转给场景层，并记一次"点了哪一类"', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/player/init', {
    ...(ROUTES['/player/init'] as Record<string, unknown>),
    offlineReport: { previousLoginAt: SERVER_NOW - 3_600_000, minIdleMinutes: 10, minItems: 1 },
  })

  h.root.offlineReportJump('reports')

  assert.deepEqual(h.events.at(-1), { name: 'offline_report_jump', params: { target: 'reports' } })
  assert.deepEqual(h.offlineJumps, ['reports'], '跳转交给场景层执行（导航条在那边）')
})

test('普通货架同签重读：后发列表先到，旧余额和限购不能再次上屏', async () => {
  const h = harness()
  await h.root.start('shop-overlap-gold', '货架重读')
  const path = '/shop/list'
  const shelf = (balance: number, used: number) => ({
    currency: 'GOLD', open: true, notice: null, balance, serverNow: SERVER_NOW,
    rows: [{ rowId: 'gold_daily', itemId: 'item_speedup_build_1h', name: '建造加速',
      currency: 'GOLD', price: 100, refreshType: 'DAILY', limitCount: 3, used,
      remaining: 3 - used, requireMainLevel: 0, purchasable: true, lockReason: null }],
  })
  h.http.queueResponses(path, shelf(860, 1), shelf(760, 2))
  const held = holdMigrationRead(h.http, path)
  const first = h.root.refresh('shop')
  await held.waiting
  try {
    await h.root.refresh('shop')
    assert.equal(h.lastShop?.balanceText, '760 金币')
    assert.equal(h.lastShop?.rows[0]?.limitText, '今日限 3，已买 2')
  } finally {
    held.release()
    await first
  }
  const reads = h.http.calls.filter(c => c.path === path)
  assert.deepEqual(reads.map(c => [c.method, c.query.get('currency')]), [['GET', 'GOLD'], ['GET', 'GOLD']])
  assert.deepEqual([h.lastShop?.balanceText, h.lastShop?.rows[0]?.limitText,
    h.attached.filter(key => key === 'shop').length], ['760 金币', '今日限 3，已买 2', 1])
})

/** 让一次读取返回业务错误。闸门扣住的是已生成的响应，切换 failPaths 只影响第二次读取。 */
async function overlapShopFailure(failed: 'first' | 'second'): Promise<Harness> {
  const h = harness()
  await h.root.start('shop-overlap-' + failed, '货架重读')
  const path = '/shop/list'
  if (failed === 'first') h.http.failPaths.add(path)
  const held = holdMigrationRead(h.http, path)
  const first = h.root.refresh('shop')
  await held.waiting
  if (failed === 'first') h.http.failPaths.delete(path)
  else h.http.failPaths.add(path)
  try {
    await h.root.refresh('shop')
  } finally {
    held.release()
    await first
  }
  assert.equal(h.http.calls.filter(c => c.path === path).length, 2)
  return h
}

test('普通货架同签重读：新货架已显示时忽略旧请求的错误', async () => {
  const h = await overlapShopFailure('first')
  assert.equal(h.lastShop?.balanceText, '1200 金币')
  assert.deepEqual(h.errors.filter(([panel]) => panel === 'shop'), [])
  assert.equal(h.events.some(e => e.name === 'panel_load_failed' && e.params.panel === 'shop'), false)
})

test('普通货架同签重读：最新请求失败只提示一次，旧成功不能回填', async () => {
  const h = await overlapShopFailure('second')
  assert.deepEqual(h.errors.filter(([panel]) => panel === 'shop'), [['shop', '服务繁忙']])
  assert.equal(h.events.filter(e => e.name === 'panel_load_failed' && e.params.panel === 'shop').length, 1)
  assert.equal(h.attached.includes('shop'), false)
  assert.equal(h.lastShop, null)
})

/** 仅走内存路由。响应在放行前已生成，余额、资格和实际花费都由各次回执给出。 */
async function shopExchangeHarness(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options)
  assert.equal(await powerSessionLogin(h), true)
  await h.root.refresh('shop')
  assert.equal(h.lastShop?.currency, 'GOLD')
  h.http.calls.length = 0
  h.attached.length = 0
  return h
}

function exchangedShelf(balance: number) {
  return {
    currency: 'GOLD', balance, open: true, notice: null, serverNow: SERVER_NOW,
    rows: [{ rowId: 'shop_speedup_build_1h', itemId: 'item_speedup_build_1h', name: '建造加速 1 小时',
      currency: 'GOLD', price: 300, refreshType: 'DAILY', limitCount: 2, used: 2,
      remaining: 0, requireMainLevel: 0, purchasable: false, lockReason: '今日已售罄' }],
  }
}

function checkExchangeRefresh(h: Harness, balance: number): void {
  assert.deepEqual(h.http.calls.map(c => c.path).filter(path => path !== '/shop/list'),
    ['/shop/buy', '/bag/list', '/resource/detail', '/social/reddot'])
  assert.equal(h.http.countOf('/shop/list'), 2)
  assert.deepEqual(h.attached.filter(k => k === 'shop' || k === 'bag' || k === 'resources' || k === 'reddot'),
    ['shop', 'bag', 'resources', 'reddot'])
  assert.deepEqual([h.lastShop?.balanceText, h.lastShop?.rows[0]?.limitText, h.lastShop?.rows[0]?.purchasable,
    h.lastShop?.notice], [balance + ' 金币', '今日限 2，已买 2', false, '已兑换 建造加速 1 小时，花费 300'])
  assert.deepEqual(h.errors.filter(([panel]) => panel === 'shop'), [])
  assert.equal(h.events.some(e => e.name === 'panel_load_failed' && e.params.panel === 'shop'), false)
}

test('兑换补读：兑换前打开的旧货架晚于补读，不能恢复已售罄行', async () => {
  const h = await shopExchangeHarness()
  const held = holdMigrationRead(h.http, '/shop/list')
  const old = h.root.refresh('shop')
  await held.waiting
  h.http.overrides.set('/shop/list', exchangedShelf(900))
  try {
    await h.root.buyShopRow('shop_speedup_build_1h')
  } finally {
    held.release()
    await old
  }
  checkExchangeRefresh(h, 900)
})

async function supersedeExchangeRead(fail: boolean) {
  const h = await shopExchangeHarness()
  const path = '/shop/list'
  if (fail) h.http.failPaths.add(path)
  h.http.overrides.set(path, exchangedShelf(900))
  const held = holdMigrationRead(h.http, path)
  const buy = h.root.buyShopRow('shop_speedup_build_1h')
  await held.waiting
  h.http.failPaths.delete(path)
  h.http.overrides.set(path, exchangedShelf(945))
  try {
    await h.root.refresh('shop')
  } finally {
    held.release()
    await buy
  }
  checkExchangeRefresh(h, 945)
}

test('兑换补读：新列表先到，旧补读成功不覆盖余额且关联面板仍刷新', () => supersedeExchangeRead(false))
test('兑换补读：新列表先到，旧补读失败不误报且关联面板仍刷新', () => supersedeExchangeRead(true))

function holdShopReceipt(h: Harness) {
  const release = h.http.hold('/shop/buy')
  const buy = h.root.buyShopRow('shop_speedup_build_1h')
  assert.equal(h.http.countOf('/shop/buy'), 1)
  return async () => { release(); await buy }
}

async function switchBeforeShopReceipt(fail: boolean) {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  if (fail) h.http.failPaths.add('/shop/buy')
  h.http.overrides.set('/shop/list', { ...exchangedShelf(55), currency: 'SEASON_COIN', rows: [] })
  await h.root.openShopTab('SEASON_COIN')
  const selected = h.lastShop
  await settle()
  assert.deepEqual([h.lastShop?.balanceText, h.lastShop?.notice, h.http.calls.map(c => c.path),
    h.errors.filter(([panel]) => panel === 'shop'), h.events.filter(e => e.name === 'panel_load_failed')],
  ['55 赛季币', null, ['/shop/buy', '/shop/list', ...(fail ? [] : ['/bag/list', '/resource/detail', '/social/reddot'])], [], []])
  assert.equal(h.lastShop, selected)
}

test('兑换补读：切到赛季币再收到金币成功，只补同号背包资源红点', () => switchBeforeShopReceipt(false))
test('兑换补读：切到赛季币再收到金币拒绝，不污染当前页错误和埋点', () => switchBeforeShopReceipt(true))

test('兑换补读：切号后收到旧兑换成功，不给新号补读或显示旧提示', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  assert.equal(await powerSessionLogin(h), true)
  await h.root.refresh('shop')
  const before = h.http.calls.length
  await settle()
  assert.deepEqual([h.lastShop?.notice, h.http.calls.slice(before).map(c => c.path)], [null, []])
})

test('兑换补读：同页刷新发生在回执前，仍需以回执后的列表为准', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  await h.root.refresh('shop')
  assert.equal(h.lastShop?.balanceText, '1200 金币')
  h.attached.length = 0
  h.http.overrides.set('/shop/list', exchangedShelf(910))
  await settle()
  checkExchangeRefresh(h, 910)
})

test('兑换补读：重登导致旧回执失效时不向新会话报网络错误', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  assert.equal(await powerSessionLogin(h), true)
  const before = [h.errors.length, h.events.length, h.http.calls.length]
  await settle()
  assert.deepEqual([h.errors.length, h.events.length, h.http.calls.length], before)
})

test('兑换补读：离开再回金币页需更新余额，但不恢复上次页签的提示', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  h.http.overrides.set('/shop/list', { ...exchangedShelf(55), currency: 'SEASON_COIN', rows: [] })
  await h.root.openShopTab('SEASON_COIN')
  h.http.overrides.delete('/shop/list')
  await h.root.openShopTab('GOLD')
  h.http.overrides.set('/shop/list', exchangedShelf(970))
  await settle()
  assert.deepEqual([h.lastShop?.balanceText, h.lastShop?.notice, h.http.countOf('/shop/list')], ['970 金币', null, 3])
})

test('兑换补读：同页等待期间重新读过，当前兑换失败仍只报告一次且不补读', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  await h.root.refresh('shop')
  h.http.failPaths.add('/shop/buy')
  await settle()
  assert.deepEqual(h.errors.filter(([p]) => p === 'shop'), [['shop', '服务繁忙']])
  assert.equal(h.events.filter(e => e.name === 'panel_load_failed' && e.params.panel === 'shop').length, 1)
  assert.deepEqual(h.http.calls.map(c => c.path), ['/shop/buy', '/shop/list'])
})

test('兑换补读：新页仍在读取时旧成功不抢占列表，保留同号到账刷新', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  const held = holdMigrationRead(h.http, '/shop/list')
  h.http.overrides.set('/shop/list', { ...exchangedShelf(87), currency: 'SQUAD_COIN', rows: [] })
  const current = h.root.openShopTab('SQUAD_COIN')
  await held.waiting
  try {
    await settle()
    assert.deepEqual(h.attached, ['bag', 'resources', 'reddot'])
  } finally {
    held.release()
    await current
  }
  assert.deepEqual([h.http.countOf('/shop/list'), h.lastShop?.balanceText, h.lastShop?.notice], [1, '87 小队币', null])
})

test('兑换补读：同签重读不撤销当前花费，回执后补读与更新的列表竞争', async () => {
  const h = await shopExchangeHarness()
  const settle = holdShopReceipt(h)
  await h.root.refresh('shop')
  h.attached.length = 0
  const held = holdMigrationRead(h.http, '/shop/list')
  h.http.overrides.set('/shop/list', exchangedShelf(900))
  const receipt = settle()
  await held.waiting
  h.http.overrides.set('/shop/list', exchangedShelf(955))
  try {
    await h.root.refresh('shop')
  } finally {
    held.release()
    await receipt
  }
  assert.deepEqual([h.lastShop?.balanceText, h.lastShop?.notice, h.attached, h.http.countOf('/shop/list')],
    ['955 金币', '已兑换 建造加速 1 小时，花费 300', ['shop', 'bag', 'resources', 'reddot'], 3])
})

async function exerciseUnavailableShop(h: Harness) {
  const before = h.http.calls.length
  const events = h.events.length
  const errors = h.errors.length
  const attached = h.attached.length
  await h.root.refresh('shop')
  await h.root.openShopTab('GOLD')
  await h.root.buyShopRow('shop_speedup_build_1h')
  return [h.http.calls.slice(before).map(c => c.path), h.events.slice(events).map(e => e.name),
    h.errors.slice(errors), h.attached.slice(attached)]
}

test('货架会话：首登前不读货架、不兑换、不记录商店事件', async () => {
  assert.deepEqual(await exerciseUnavailableShop(harness()), [[], [], [], []])
})

test('货架会话：重登等待及拒绝期间，即便保留旧身份也不能读写', async () => {
  const h = await shopExchangeHarness()
  const release = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const pending = powerSessionLogin(h)
  let during
  try {
    during = await exerciseUnavailableShop(h)
  } finally {
    release()
  }
  assert.equal(await pending, false)
  const after = await exerciseUnavailableShop(h)
  assert.deepEqual([during, after], [[[], [], [], []], [[], [], [], []]])
  assert.deepEqual(h.errors.map(([panel]) => panel), ['session'])
})

test('货架会话：切签等待和新签失败期间都不能兑换旧行', async () => {
  const h = await shopExchangeHarness()
  const path = '/shop/list'
  h.http.failPaths.add(path)
  const held = holdMigrationRead(h.http, path)
  const switching = h.root.openShopTab('SEASON_COIN')
  await held.waiting
  try {
    await h.root.buyShopRow('shop_speedup_build_1h')
  } finally {
    held.release()
    await switching
  }
  await h.root.buyShopRow('shop_speedup_build_1h')
  assert.deepEqual([h.http.calls.map(c => c.path), h.events.filter(e => e.name === 'shop_buy').length,
    h.errors, h.attached], [[path], 0, [['shop', '服务繁忙']], []])
})

test('货架会话：兑换成功至补读结束及补读失败后，旧资格均不能再次发出兑换', async () => {
  const h = await shopExchangeHarness()
  const path = '/shop/list'
  h.http.failPaths.add(path)
  const held = holdMigrationRead(h.http, path)
  const buy = h.root.buyShopRow('shop_speedup_build_1h')
  await held.waiting
  try {
    await h.root.buyShopRow('shop_speedup_build_1h')
  } finally {
    held.release()
    await buy
  }
  await h.root.buyShopRow('shop_speedup_build_1h')
  assert.deepEqual([h.http.countOf('/shop/buy'), h.http.countOf(path),
    h.events.filter(e => e.name === 'shop_buy').length, h.errors], [1, 1, 1, [['shop', '服务繁忙']]])
})

test('货架会话：同号重登和切换币种同步撤销已画的货架', async () => {
  const h = await shopExchangeHarness()
  const player = h.root.playerId
  assert.ok(player)
  let resets = 0
  Object.assign(h.targets, { shopReset: () => { resets++ } })
  const release = h.http.hold('/player/init')
  const again = powerSessionLogin(h, player)
  const atLogin = resets
  release()
  assert.equal(await again, true)
  await h.root.refresh('shop')
  const held = holdMigrationRead(h.http, '/shop/list')
  h.http.overrides.set('/shop/list', { ...exchangedShelf(63), currency: 'SEASON_COIN', rows: [] })
  const next = h.root.openShopTab('SEASON_COIN')
  await held.waiting
  const atSwitch = resets
  held.release()
  await next
  assert.deepEqual([atLogin, atSwitch, resets, h.lastShop?.balanceText], [1, 2, 2, '63 赛季币'])
})

async function shopRetry(change: 'other' | 'same' | 'none', path: '/shop/list' | '/shop/buy') {
  let resume!: () => void, entered!: () => void
  const sleeping = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  const h = await shopExchangeHarness({ delay: async () => { entered(); await gate } })
  const player = h.root.playerId
  assert.ok(player)
  const get = h.http.get.bind(h.http), post = h.http.post.bind(h.http)
  let attempts = 0
  const keys: unknown[] = []
  h.http.get = async (url, headers) => {
    if (path === '/shop/list' && new URL(url).pathname === path && ++attempts === 1) throw new Error('合成断连')
    return get(url, headers)
  }
  h.http.post = async (url, body, headers) => {
    if (path === '/shop/buy' && new URL(url).pathname === path) {
      keys.push((JSON.parse(body) as { requestId: unknown }).requestId)
      if (++attempts === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const request = path === '/shop/list' ? h.root.refresh('shop') : h.root.buyShopRow('shop_speedup_build_1h')
  await sleeping
  if (change !== 'none') assert.equal(await powerSessionLogin(h, change === 'same' ? player : randomUUID()), true)
  const before = [h.errors.length, h.events.length, h.attached.length, h.http.calls.length]
  resume()
  await request
  if (change === 'none') {
    assert.equal(attempts, 2)
    if (path === '/shop/buy') {
      assert.ok(typeof keys[0] === 'string' && keys[0].length > 0 && keys[0] === keys[1])
      assert.equal(h.http.countOf('/shop/buy'), 1)
    }
    assert.equal(h.http.countOf('/shop/list'), 1)
    assert.equal(h.errors.length, 0)
  } else {
    assert.deepEqual([attempts, h.errors.length, h.events.length, h.attached.length, h.http.calls.length],
      [1, ...before])
  }
}

test('货架会话：列表退避时切号不再发送旧读取', () => shopRetry('other', '/shop/list'))
test('货架会话：兑换退避时切号不再发送旧兑换', () => shopRetry('other', '/shop/buy'))
test('货架会话：同号重登也中止上一轮兑换重试', () => shopRetry('same', '/shop/buy'))

test('货架会话：同会话断连时列表仍然重试一次', () => shopRetry('none', '/shop/list'))
test('货架会话：同会话断连时兑换保持幂等键且只补读一次', () => shopRetry('none', '/shop/buy'))

test('货架会话：登录失败后恢复，新货架锁定提示和有效点击均可用', async () => {
  const h = await shopExchangeHarness()
  h.http.failPaths.add('/player/init')
  assert.equal(await powerSessionLogin(h), false)
  h.http.failPaths.delete('/player/init')
  assert.equal(await powerSessionLogin(h), true)
  await h.root.openShopTab('GOLD')
  await h.root.buyShopRow('shop_res_wood_10k')
  assert.equal(h.lastShop?.notice, '主城 5 级解锁')
  assert.equal(h.http.countOf('/shop/buy'), 0)
  const resets: boolean[] = []
  Object.assign(h.targets, { shopReset: (keepPage: boolean) => resets.push(keepPage) })
  h.http.overrides.set('/shop/list', exchangedShelf(905))
  await h.root.buyShopRow('shop_speedup_build_1h')
  assert.deepEqual([h.http.countOf('/shop/buy'), resets, h.lastShop?.balanceText, h.lastShop?.rows[0]?.purchasable],
    [1, [true], '905 金币', false])
})

test('货架会话：补读失败给出重试入口，重试成功后迟到的失败不能再触发', async () => {
  const h = await shopExchangeHarness()
  let failed = 0
  h.targets.shopReadFailed = () => { failed++ }
  const path = '/shop/list'
  h.http.failPaths.add(path)
  await h.root.buyShopRow('shop_speedup_build_1h')
  assert.equal(failed, 1)
  const held = holdMigrationRead(h.http, path)
  const stale = h.root.refresh('shop')
  await held.waiting
  h.http.failPaths.delete(path)
  h.http.overrides.set(path, exchangedShelf(917))
  try {
    await h.root.openShopTab('GOLD')
  } finally {
    held.release()
    await stale
  }
  assert.deepEqual([failed, h.lastShop?.balanceText, h.lastShop?.notice, h.http.countOf('/shop/buy')], [1, '917 金币', null, 1])
})

test('商店：按页签拉货架，切页签重拉；余额与限购都来自服务端，客户端不算', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.attached.length = 0

  await h.root.refresh('shop')
  assert.equal(h.lastShop?.currency, 'GOLD')
  assert.equal(h.lastShop?.balanceText, '1200 金币')
  assert.equal(h.lastShop?.rows[0]?.priceText, '300 金币')
  assert.equal(h.lastShop?.rows[0]?.limitText, '今日限 2，已买 1')
  assert.equal(h.lastShop?.rows[1]?.purchasable, false, '等级不够那一行由服务端判 false')
  assert.equal(h.lastShop?.rows[1]?.lockReason, '主城 5 级解锁')

  // 切到赛季币：请求带上新页签，且用那一页的响应覆盖（夹具里用 override 换成另一份）
  h.http.overrides.set('/shop/list', {
    currency: 'SEASON_COIN', open: true, notice: null, balance: 200, serverNow: SERVER_NOW,
    rows: [{ rowId: 'shop_season_boost', itemId: 'item_speedup_build_8h', name: '赛季加速令',
      currency: 'SEASON_COIN', price: 100, refreshType: 'SEASON', limitCount: 1, used: 0,
      remaining: 1, requireMainLevel: 0, purchasable: true, lockReason: null }],
  })
  await h.root.openShopTab('SEASON_COIN')

  const call = h.http.calls.filter(c => c.path === '/shop/list').at(-1)
  assert.equal(call?.query.get('currency'), 'SEASON_COIN')
  assert.equal(h.lastShop?.balanceText, '200 赛季币')
  assert.equal(h.lastShop?.rows[0]?.limitText, '本赛季限 1，已买 0', '限购周期是赛季，文案要说出来')
  assert.deepEqual(h.events.at(-1), { name: 'shop_tab', params: { currency: 'SEASON_COIN' } })
})

test('商店：兑换一次带 currency+rowId+count，成功后四样都重拉，提示用服务端回执的花费', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('shop')
  h.attached.length = 0

  await h.root.buyShopRow('shop_speedup_build_1h')

  const call = h.http.calls.find(c => c.path === '/shop/buy')
  assert.notEqual(call, undefined)
  assert.equal(call?.body.currency, 'GOLD', '带上"我以为在哪个页"——与服务端不一致会被拒（防错价）')
  assert.equal(call?.body.rowId, 'shop_speedup_build_1h')
  assert.equal(call?.body.count, 1)
  assert.match(String(call?.body.requestId), /^req-/, '幂等键由编排层注入')
  assert.deepEqual(h.events.at(-1), { name: 'shop_buy', params: { currency: 'GOLD', rowId: 'shop_speedup_build_1h' } })
  assert.ok(h.attached.filter(a => a === 'shop').length >= 1, '货架重拉（限购与余额变了）')
  for (const panel of ['bag', 'resources', 'reddot']) {
    assert.ok(h.attached.includes(panel), `${panel} 要跟着重拉`)
  }
  assert.equal(h.lastShop?.notice, '已兑换 建造加速 1 小时，花费 300', '花费取服务端回执')
})

test('商店：不能兑换的那一行不发请求，把服务端给的原因说出去', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  await h.root.refresh('shop')
  const before = h.http.countOf('/shop/buy')
  const callsBeforeReject = h.http.calls.length

  await h.root.buyShopRow('shop_res_wood_10k')

  assert.equal(h.http.countOf('/shop/buy'), before, '锁定行不发请求（发了也会被同一套规则拒）')
  assert.deepEqual(h.errors.at(-1), ['shop', '主城 5 级解锁'])
  // console 那条是**开发者通路**（#356 实测：只走它的话玩家屏幕上完全无声）。
  // 商店的提示行是随数据重算的 `notice`，所以被拒时要写进那个字段再纯重递一次 ——
  // 直接改标签会被下一次 attach 覆盖。而"重递"只该重画，不该把一次拒绝变成一次读放大
  assert.equal(h.lastShop?.notice, '主城 5 级解锁')
  assert.equal(h.http.calls.length, callsBeforeReject,
    '重递提示不该再发任何请求（一次拒绝变成一次读放大）')
})

// ---------- B26 S15：军队行上的「队列」菜单与取消训练 ----------

/** 一口在练、一口没练的军队数据。 */
function armyWithQueue(): Record<string, unknown> {
  return {
    units: [
      { unitId: 'unit_infantry_t1', name: '重步', type: 'INFANTRY', tier: 1, count: 100,
        wounded: 0, training: 30, finishAt: SERVER_NOW + 600_000, remainingSeconds: 600,
        unlocked: true, unlockHint: null, trainTimeSec: 10 },
      { unitId: 'unit_archer_t1', name: '长弓', type: 'ARCHER', tier: 1, count: 50,
        wounded: 0, training: 0, finishAt: null, remainingSeconds: null,
        unlocked: true, unlockHint: null, trainTimeSec: 12 },
    ],
    troopCap: 1000, troopsInUse: 0, trainingInUse: 30, queueSlots: 1, queueSlotsMax: 2,
    hospital: { capacity: 100, used: 0, treating: false, treatFinishAt: null,
      treatRemainingSeconds: 0, treatCostRatio: 0 },
    autoTrain: { enabled: false, unitId: 'none', batchCount: 1, batchBudget: 0, targetCount: 0,
      stopReason: null },
    serverNow: SERVER_NOW,
  }
}

test('B26 S15：点「队列」把菜单递给面板，选「取消」才打 POST /army/cancel 并带 unitId', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/army/list', armyWithQueue())
  h.http.overrides.set('/army/cancel', {
    unitId: 'unit_infantry_t1', count: 30, refund: [], serverNow: SERVER_NOW,
  })
  await h.root.refresh('army')
  h.root.openArmyQueue('unit_infantry_t1')
  assert.deepEqual(h.queueOptions.map((it) => it.id), ['CANCEL_TRAIN'])
  assert.equal(h.http.countOf('/army/cancel'), 0, '打开菜单不是下命令：这一下一条请求都不该发')

  const armyBefore = h.http.countOf('/army/list')
  h.events.length = 0
  h.pickQueue('CANCEL_TRAIN')
  await new Promise(resolve => setTimeout(resolve, 0))
  const sent = h.http.calls.filter(c => c.path === '/army/cancel').at(-1)
  assert.ok(sent !== undefined, '选了取消就要真发出去')
  assert.equal(sent?.body.unitId, 'unit_infantry_t1')
  assert.equal(sent?.body.seconds, null, '取消不带加速参数：这一口是"不练了"，不是"练快点"')
  assert.equal(sent?.body.itemId, null)
  assert.ok(typeof sent?.body.requestId === 'string', '取消退资源，重放等于退两次')
  assert.ok(h.http.countOf('/army/list') >= armyBefore + 1,
    '取消退了资源，军队与资源两本账都要重拉')
  assert.deepEqual(h.events.find(e => e.name === 'army_train_cancel')?.params,
    { unitId: 'unit_infantry_t1' }, '取消集中在同一兵种就是训练时长配得不合适')
})

test('B26 S15：没有在训练的那一口不弹空菜单，只说一句原因、一条请求都不发', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/army/list', armyWithQueue())
  await h.root.refresh('army')
  h.errors.length = 0
  const before = h.http.calls.length
  h.root.openArmyQueue('unit_archer_t1')
  assert.deepEqual(h.queueOptions, [], '不画一张什么都没有的菜单')
  assert.equal(h.http.calls.length, before, '没有可取消的东西就不该有任何请求')
  assert.deepEqual(h.errors.at(-1), ['army', '这一口没有在训练的队伍'])
})

// ---------- B26 S18：编成面板的第三种命令 —— 派侦察 ----------

test('B26 S18：切成侦察再确认 → 发 /world/scout 带同一份编成，不再走 /world/march', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/world/scout', ROUTES['/world/march'])
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.mode, 'SCOUT')
  assert.equal(h.lastCompose?.submitLabel, '派侦察', '确认键上的字要说清这一下发的是侦察队')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.events.length = 0
  await h.root.confirmMarch()
  const sent = h.http.calls.filter(c => c.path === '/world/scout').at(-1)
  assert.ok(sent !== undefined, '侦察那一枪要真发出去')
  assert.deepEqual([sent?.body.toX, sent?.body.toY], [60, 60], '目标是编成前选的那个')
  assert.deepEqual(sent?.body.units, [{ unitId: 'unit_infantry_t1', count: 30 }],
    '侦察队会被打：交出去的就是玩家编的这一队，不是免费的看一眼')
  assert.equal(h.http.countOf('/world/march'), 0, '切了侦察就不该再走普通出征')
  assert.deepEqual(h.events.find(e => e.name === 'scout_send')?.params, { troops: '30' })
})

test('B26 S18：命令三态互斥 —— 切侦察会把集结清掉，切回来反之，切换本身不吃网络', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  const before = h.http.calls.length
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.mode, 'SCOUT')
  h.root.toggleComposeRally()
  assert.equal(h.lastCompose?.mode, 'RALLY', '切集结要赢过侦察')
  assert.equal(h.lastCompose?.rallyScope, 'SQUAD')
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.mode, 'SCOUT', '再切侦察要把集结清掉（一条命令只有一个种类）')
  assert.equal(h.http.countOf('/rally/squad'), 0, '切换不发任何写请求')
  assert.ok(h.http.countOf('/rally/policy') <= 1, '政策只在进集结态时补拉一次，来回切不重复拉')
  assert.ok(h.http.calls.length - before <= 5, '切换本身不吃网络（允许多的那几条是政策补拉）')
})

// ---------- 开箱（B04 §2：/item/use 对宝箱直接拒绝，玩家此前根本开不了箱） ----------

function chestBag(count: number): Record<string, unknown> {
  return {
    items: [{
      itemId: 'item_chest_basic', name: '基础宝箱', type: 'CHEST', rarity: 'RARE',
      count, stackMax: 99, sortKey: 10, effectKind: null, effectTarget: null, effectValue: 0,
    }],
    capacityUsed: 1, capacityMax: 100, serverNow: SERVER_NOW,
  }
}

test('宝箱那一行按「使用」不去打那条必然被服务端拒的 /item/use，而是先问开几个', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', chestBag(12))
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length

  await h.root.useItem('item_chest_basic', false)

  assert.equal(h.http.calls.length, total, '问"开几个"之前一个写请求都不该发')
  assert.deepEqual(h.chestOptions.map(o => o.id), ['1', '5', '10', 'all'],
    '档位按手里有几个给（12 个 ⇒ 1/5/10/全开）')
})

test('选「开 5 个」：一次 /item/openBatch、带幂等键，回执交给面板', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', chestBag(12))
  await h.root.start('dev-1', '君')

  await h.root.useItem('item_chest_basic', false)
  h.pickChest('5')
  await new Promise(resolve => setTimeout(resolve, 0))

  const opens = h.http.calls.filter(c => c.path === '/item/openBatch')
  assert.equal(opens.length, 1)
  assert.equal(opens[0]?.body.count, 5)
  assert.equal(opens[0]?.body.itemId, 'item_chest_basic')
  assert.ok(typeof opens[0]?.body.requestId === 'string' && opens[0].body.requestId.length > 0,
    '开箱是有副作用的写：没有幂等键，断网重放会让玩家白丢一箱')
  assert.equal(h.http.countOf('/item/use'), 0, '宝箱不该再走 /item/use')
  assert.deepEqual(h.lastChest, { consumed: 5, overflow: 0 })
  // 开出什么会动到背包、资源与武将碎片；溢出那部分由红点报（邮件不在首屏预拉里，不为一件
  // 玩家可能不看的事多塞一次请求）
  for (const path of ['/bag/list', '/resource/detail', '/hero/list', '/social/reddot']) {
    assert.equal(h.http.countOf(path) >= 2, true, `开完要重拉 ${path}`)
  }
  assert.equal(h.http.countOf('/mail/list'), 0, '开箱不顺手拉邮件：那是点开那一格才拉的')
})

test('手里只剩 1 个时不画"开 5 个"那颗必然被拒的选项', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', chestBag(1))
  await h.root.start('dev-1', '君')

  await h.root.useItem('item_chest_basic', false)

  assert.deepEqual(h.chestOptions.map(o => o.id), ['1'])
})

test('取消研究：请求不带 techId（一次一队列），返还照服务端念', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  await h.root.openTech()

  await h.root.cancelResearch()

  const calls = h.http.calls.filter(c => c.path === '/tech/cancel')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.techId, undefined, '取消哪一行由服务端按队列定，客户端不该再传一个')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0,
    '退资源是写操作，重放会退两次')
  // 返还比例（与城建同一份配置）由服务端算，客户端只念回来的数
  assert.deepEqual(h.lastTechCancel, { techId: 'tech_agri_wood', refund: 360 })
  assert.equal(h.http.countOf('/tech/list'), 2, '取消完要重拉列表（队列那一行清空是服务端算的）')
})

test('取消研究请求完成于关闭并重开之后时不附带旧回执', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  await h.root.openTech()
  const release = h.http.hold('/tech/cancel')
  const cancelling = h.root.cancelResearch()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    h.root.closeTech()
    await h.root.openTech()

    release()
    await cancelling
    assert.equal(h.lastTechCancel, null, '旧页面的回执不能挂到重新打开的科技页')
  } finally {
    release()
    await cancelling
  }
})

test('加速研究请求完成于关闭并重开之后时不附带旧回执', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  h.http.overrides.set('/bag/list', {
    items: [{ itemId: 'research-speedup-test', name: '研究令', type: 'SPEEDUP', rarity: 'R',
      count: 1, stackMax: 99, sortKey: 1, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null }],
    capacityUsed: 1, capacityMax: 100,
  })
  await h.root.openTech()
  await h.root.refresh('bag')

  const release = h.http.hold('/tech/speedUp')
  const speeding = h.root.speedUpResearch('research-speedup-test', 1)
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(h.http.countOf('/tech/speedUp'), 1)

    h.root.closeTech()
    await h.root.openTech()

    release()
    await speeding
    assert.equal(h.lastTechSpeedUp, null, '旧页面的回执不能挂到重新打开的科技页')
  } finally {
    release()
    await speeding
  }
})

test('没在研究时点取消：一个请求都不发，说的是"不用取消"而不是报错', async () => {
  const h = harness()
  await h.root.openTech()
  const total = h.http.calls.length

  await h.root.cancelResearch()

  assert.equal(h.http.calls.length, total, '队列空着就不该发这一按')
  assert.match(h.errors.map(e => e[1]).join('\n'), /没有在研究的项目/)
  // console 那条只有开发者看得见（#356/#357）；同一句话要落到科技页那条 `noticeText` 上，
  // 而落点走的是**纯重递**——上面那条 `calls.length` 不变就是它没顺手去重拉列表的证据
  assert.match(String(h.lastTech?.noticeText), /没有在研究的项目/)
})

const TRAINING_FOR_SPEEDUP = {
  ...ARMY_FOR_MARCH,
  units: [{ ...ARMY_FOR_MARCH.units[0], training: 100,
    finishAt: SERVER_NOW + 6_000_000, remainingSeconds: 6000 }],
}

const BAG_FOR_TRAIN_SPEEDUP = {
  items: [
    { itemId: 'item_speedup_train_1h', name: '一小时训练令', type: 'SPEEDUP', rarity: 'R',
      count: 2, stackMax: 999, sortKey: 1, effectKind: 'REDUCE_TRAIN_SECONDS', effectTarget: null },
    { itemId: 'item_speedup_build_1h', name: '建造令', type: 'SPEEDUP', rarity: 'R',
      count: 9, stackMax: 999, sortKey: 2, effectKind: 'REDUCE_BUILD_SECONDS', effectTarget: null },
    { itemId: 'item_speedup_research_1h', name: '研究令', type: 'SPEEDUP', rarity: 'R',
      count: 3, stackMax: 999, sortKey: 3, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null },
  ],
  capacityUsed: 3, capacityMax: 100,
}

test('训练加速：真选择前零请求，确认后带正确训练令并刷新军队背包红点', async () => {
  const h = harness()
  h.http.overrides.set('/army/list', TRAINING_FOR_SPEEDUP)
  h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
  h.http.overrides.set('/army/speedUp', { unitId: 'unit_infantry_t1', count: 100,
    finishAt: SERVER_NOW + 2_400_000, remainingSeconds: 2400, reducedSeconds: 3600,
    cost: [], troopsInUse: 500, troopCap: 1000, serverNow: SERVER_NOW })
  await h.root.start('dev-1', '君')

  await h.root.speedUpTraining('unit_infantry_t1')
  assert.equal(h.http.countOf('/army/speedUp'), 0, '玩家尚未选择，不得直接消耗或发送空 itemId')
  assert.deepEqual(h.armySpeedupOptions.map(o => [o.itemId, o.count, o.detail]),
    [['item_speedup_train_1h', 1, '用 1 张 · 持有 2 张']])
  const reads = ['/army/list', '/bag/list', '/social/reddot'].map(path => h.http.countOf(path))

  h.pickArmySpeedup('item_speedup_train_1h')
  await new Promise(resolve => setTimeout(resolve, 0))

  const calls = h.http.calls.filter(c => c.path === '/army/speedUp')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.unitId, 'unit_infantry_t1')
  assert.equal(calls[0]?.body.itemId, 'item_speedup_train_1h')
  assert.equal(calls[0]?.body.seconds, null, '加速量仍由道具配置裁定')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0)
  assert.deepEqual(['/army/list', '/bag/list', '/social/reddot'].map(path => h.http.countOf(path)),
    reads.map(count => count + 1), '道具被扣之后必须重读背包，不能留下旧持有量')
  assert.equal(h.errors.length, 0)
})

test('训练加速：军队清单未读到时零请求并明确读取前提', async () => {
  const h = harness()
  await h.root.speedUpTraining('unit_infantry_t1')
  assert.equal(h.http.countOf('/army/speedUp'), 0)
  assert.equal(h.armySpeedupOptions.length, 0)
  assert.ok(h.errors.some(e => /军队清单还没读到/.test(e[1])))
})

test('训练加速：背包未读到时零请求并区分未读取与无道具', async () => {
  const h = harness()
  h.http.overrides.set('/army/list', TRAINING_FOR_SPEEDUP)
  await h.root.refresh('army')
  await h.root.speedUpTraining('unit_infantry_t1')
  assert.equal(h.http.countOf('/army/speedUp'), 0)
  assert.equal(h.armySpeedupOptions.length, 0)
  assert.ok(h.errors.some(e => /道具清单还没读到/.test(e[1])))
})

test('训练加速：没有正库存训练令时不列建造令研究令，也不发空道具请求', async () => {
  const h = harness()
  h.http.overrides.set('/army/list', TRAINING_FOR_SPEEDUP)
  h.http.overrides.set('/bag/list', { ...BAG_FOR_TRAIN_SPEEDUP,
    items: BAG_FOR_TRAIN_SPEEDUP.items.map(item => item.effectKind === 'REDUCE_TRAIN_SECONDS'
      ? { ...item, count: 0 } : item) })
  await h.root.start('dev-1', '君')
  await h.root.speedUpTraining('unit_infantry_t1')
  assert.equal(h.http.countOf('/army/speedUp'), 0)
  assert.equal(h.armySpeedupOptions.length, 0)
  assert.ok(h.errors.some(e => /没有训练令/.test(e[1])))
})

test('训练加速：已完成或不存在的队列不消耗道具', async () => {
  const h = harness()
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
  await h.root.start('dev-1', '君')
  await h.root.speedUpTraining('unit_infantry_t1')
  await h.root.speedUpTraining('unknown-unit')
  assert.equal(h.http.countOf('/army/speedUp'), 0)
  assert.equal(h.armySpeedupOptions.length, 0)
  assert.ok(h.errors.some(e => /没有在训练/.test(e[1])))
})

test('训练加速：选择器缺失时明确失败而不自动选第一张', async () => {
  const h = harness({ armySpeedupPicker: false })
  h.http.overrides.set('/army/list', TRAINING_FOR_SPEEDUP)
  h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
  await h.root.start('dev-1', '君')
  await h.root.speedUpTraining('unit_infantry_t1')
  assert.equal(h.http.countOf('/army/speedUp'), 0)
  assert.ok(h.errors.some(e => /加速道具/.test(e[1])))
})

test('训练加速：道具在确认前已被用掉时保留业务错误并禁止成功刷新', async () => {
  const h = harness()
  h.http.overrides.set('/army/list', TRAINING_FOR_SPEEDUP)
  h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
  await h.root.start('dev-1', '君')
  await h.root.speedUpTraining('unit_infantry_t1')
  const total = h.http.calls.length
  h.http.bizFailNext = { code: 4003, msg: '道具数量不足', detail: '需要训练令 1 张' }
  h.pickArmySpeedup('item_speedup_train_1h')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(h.http.calls.length, total + 1, '业务失败只发送该次写请求，不按成功重拉')
  assert.equal(h.http.calls.at(-1)?.path, '/army/speedUp')
  assert.ok(h.errors.some(e => /需要训练令 1 张/.test(e[1])))
})

test('研究加速：先问用哪一张，选完发一条带幂等键的 POST 并重拉', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  h.http.overrides.set('/bag/list', {
    items: [{
      itemId: 'item_speedup_research_1h', name: '研究令', type: 'SPEEDUP', rarity: 'R',
      count: 2, stackMax: 99, sortKey: 1, effectKind: 'REDUCE_RESEARCH_SECONDS', effectTarget: null,
    }],
    capacityUsed: 1, capacityMax: 100, serverNow: SERVER_NOW,
  })
  await h.root.start('dev-1', '君')
  await h.root.openTech()

  h.root.requestResearchSpeedUp()
  assert.deepEqual(h.researchSpeedupOptions.map(o => `${o.count}:${o.detail}`),
    ['1:用 1 张 · 持有 2 张', '2:一次用掉 2 张 · 用不完的会退回'],
    '两个档位都给出（研究后期一步以天计，一张一张点是折磨；用超了服务端会退剩下的张数）')
  assert.equal(h.http.countOf('/tech/speedUp'), 0, '没选之前不能吃道具')

  h.pickResearchSpeedup('item_speedup_research_1h', 2)
  await new Promise(resolve => setTimeout(resolve, 0))

  const calls = h.http.calls.filter(c => c.path === '/tech/speedUp')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.itemId, 'item_speedup_research_1h')
  assert.equal(calls[0]?.body.count, 2, '选的是「全用」那一档 ⇒ 手里两张一次交完')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0,
    '加速是"消耗品 + 改状态"的双重动作，重放不去重就是白丢一张')
  assert.equal(h.http.countOf('/bag/list') >= 2, true, '吃过一张要重拉背包')
  assert.deepEqual(h.lastTechSpeedUp, { reduced: 3600, remaining: 0, finished: true })
})

test('手里没有研究令：一个请求都不发，并说清建造令训练令用不到研究上', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  await h.root.start('dev-1', '君')
  await h.root.openTech()
  const total = h.http.calls.length

  h.root.requestResearchSpeedUp()

  assert.equal(h.http.calls.length, total)
  assert.match(h.errors.map(e => e[1]).join('\n'), /没有研究加速道具/)
})

test('背包那份还没读到时说"还没读到"，不说成"手里没有"', async () => {
  const h = harness()
  h.http.overrides.set('/tech/list', {
    ...(ROUTES['/tech/list'] as Record<string, unknown>),
    queue: {
      techId: 'tech_agri_wood', finishAt: SERVER_NOW + 300_000, startedAt: SERVER_NOW,
      totalSeconds: 300, remainingSeconds: 300,
    },
  })
  await h.root.openTech()

  h.root.requestResearchSpeedUp()

  assert.match(h.errors.map(e => e[1]).join('\n'), /道具清单还没读到/)
})

// ---------- 取消建造（B03 §2：`/city/cancel` 一直有，客户端零调用点） ----------

const upgradingCity = {
  buildings: [
    { id: 'b1', configId: 'academy', name: '学院', level: 2, gridX: 3, gridY: 3,
      status: 'UPGRADING', finishAt: SERVER_NOW + 60_000, remainingSeconds: 60,
      progress: 500, startedAt: SERVER_NOW - 60_000, totalSeconds: 120, helpCount: 0 },
    { id: 'b2', configId: 'farm', name: '农田', level: 1, gridX: 1, gridY: 1,
      status: 'IDLE', finishAt: null, remainingSeconds: null, progress: 0,
      startedAt: null, totalSeconds: 0, helpCount: 0 },
  ],
  buildOptions: [],
  queues: { used: 1, available: 1, max: 2 },
  resources: {}, serverNow: SERVER_NOW,
}

test('取消建造：一次 POST 带幂等键，返还量照服务端念', async () => {
  const h = harness()
  h.http.overrides.set('/city/list', upgradingCity)
  await h.root.start('dev-1', '君')

  await h.root.cancelBuild('b1')

  const calls = h.http.calls.filter(c => c.path === '/city/cancel')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.buildingId, 'b1')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0,
    '取消退资源是写操作，重放不去重就是退两次')
  assert.equal(h.lastCityCancel, 300, '退多少由服务端算（比例与城建共用一份配置），客户端不重算')
  assert.equal(h.http.countOf('/city/list') >= 2, true, '取消完要重拉城市列表（队列槽位空出来了）')
})

test('暂停建造可取消：发送幂等请求、转发实际退款并刷新城市资源与红点', async () => {
  const h = harness()
  h.http.overrides.set('/city/list', {
    ...upgradingCity,
    buildings: upgradingCity.buildings.map(row => row.id === 'b1'
      ? { ...row, status: 'PAUSED', remainingSeconds: 0 }
      : row),
  })
  h.http.overrides.set('/city/cancel', {
    buildingId: 'b1', refund: [{ type: 'WOOD', amount: 187 }],
  })
  await h.root.start('dev-paused-cancel', '君')
  const refreshPaths = ['/city/list', '/resource/detail', '/social/reddot']
  const readsBefore = refreshPaths.map(path => h.http.countOf(path))
  const errorsBefore = h.errors.length

  await h.root.cancelBuild('b1')

  const calls = h.http.calls.filter(c => c.path === '/city/cancel')
  assert.equal(calls.length, 1, '已暂停的建造必须走到真实取消请求')
  assert.equal(calls[0]?.body.buildingId, 'b1')
  assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0,
    '暂停态取消同样需要幂等键')
  assert.equal(h.lastCityCancel, 187, '退款照服务端回执转发')
  assert.equal(h.attached.includes('cityCancelled'), true)
  assert.deepEqual(refreshPaths.map(path => h.http.countOf(path)), readsBefore.map(count => count + 1),
    '取消成功后城市、资源与红点各刷新一次')
  assert.equal(h.errors.length, errorsBefore, '已暂停的建造取消成功后不再出现没有在建的提示')
})

test('没在建的那一格点取消：一个请求都不发，说的是"不用取消"', async () => {
  const h = harness()
  h.http.overrides.set('/city/list', upgradingCity)
  await h.root.start('dev-1', '君')
  const total = h.http.calls.length

  await h.root.cancelBuild('b2')

  assert.equal(h.http.calls.length, total, 'IDLE 那一格不该发出取消请求')
  assert.ok(h.errors.some(e => /没有在建/.test(e[1])))
})

test('列表还没读到时不说成"没在建"：那是读侧故障，不是玩家的问题', async () => {
  const h = harness()
  await h.root.start('dev-1', '君')

  await h.root.cancelBuild('b9')

  assert.ok(h.errors.some(e => /状态还没读到/.test(e[1])))
})

for (const lostResponse of [false, true]) {
  test(`永久金币领取${lostResponse ? '回应失败' : '成功'}后刷新已接受钱包，且不自动重复领取`, async () => {
    const h = harness()
    h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 200 }], serverNow: SERVER_NOW })
    await h.root.start('dev-quest-gold', '君')
    h.attached.length = 0
    const before = h.http.calls.length
    // 已接受的服务端余额夹具；此处不冒充真实断网或原生玩家验收。
    h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 250 }], serverNow: SERVER_NOW })
    if (lostResponse) h.http.bizFailNext = { code: 1002, msg: '领取回应丢失，请刷新查看', detail: null }
    await h.root.claimQuest('quest_achievement_build_10', null)
    const calls = h.http.calls.slice(before)
    assert.equal(calls.filter(c => c.path === '/quest/claim').length, 1)
    assert.equal(calls.filter(c => c.path === '/quest/list').length, 1)
    assert.equal(calls.filter(c => c.path === '/resource/detail').length, 1)
    assert.equal(calls.filter(c => c.path === '/social/reddot').length, 1)
    assert.deepEqual(h.attached, lostResponse ? ['quest', 'resources', 'reddot'] : ['questClaimed', 'hero', 'quest', 'resources', 'reddot'])
    if (lostResponse) assert.equal(h.errors.some(e => e[0] === 'quest'), true)
    await h.root.refresh('stamina')
    assert.equal(h.lastStamina?.gold, 250, '显示所用金币读取权威余额，不由回执自行加50')
  })
}


interface MonthlyController {
  openMonthlyCardTab():Promise<void>
  claimMonthlyCard(productId:string|null):Promise<void>
  buyMonthlyCard(productId:string):Promise<void>
}
function monthlyStatusForRoot(claimable=true) {
  return {active:false,expireAt:null,claimedToday:false,claimableDays:0,adFree:false,bonusQueues:0,serverNow:SERVER_NOW,cards:[{
    productId:'root-gold-sku',name:'金币月卡',saleable:true,priceCents:3000,durationDays:30,initialGold:300,
    dailyRewards:[{type:'RESOURCE',id:'GOLD',name:'金币',count:90}],ownedDailyRewards:[{type:'RESOURCE',id:'GOLD',name:'金币',count:90}],
    active:true,expireAt:SERVER_NOW+86400000,claimableDays:claimable?1:0,adFree:false,bonusQueues:0,earlyCollectAll:false,nextRefreshAt:SERVER_NOW+86400000,
    offerAdFree:false,offerBonusQueues:0,offerEarlyCollectAll:false,
  }]}
}
function monthlyTarget(h:Harness) {
  const views:Array<import('../assets/scripts/game/session/AppRoot').MonthlyShopView>=[]
  Object.assign(h.targets,{monthlyCards:(view:import('../assets/scripts/game/session/AppRoot').MonthlyShopView)=>views.push(view)})
  h.http.overrides.set('/pay/card',monthlyStatusForRoot())
  h.http.overrides.set('/pay/order',{orderId:'fixture-monthly-order',minorNotice:null,payParams:{signData:null,paySig:null,signature:null,outTradeNo:null}})
  h.http.overrides.set('/pay/card/claim',{claimedDays:1,rewards:[{type:'RESOURCE',id:'GOLD',count:90}],expireAt:SERVER_NOW+86400000,serverNow:SERVER_NOW,productId:'root-gold-sku'})
  return views
}
test('monthly shop tab reads server status and claim uses selected sku then authoritative refresh',async()=>{
  const h=harness({resourceTeaching:true});const views=monthlyTarget(h);const root=h.root as unknown as MonthlyController
  await h.root.start('monthly-root','月卡');await root.openMonthlyCardTab();assert.equal(h.http.countOf('/pay/card'),1);assert.equal(views.at(-1)?.rows[0]?.name,'金币月卡')
  await root.claimMonthlyCard('root-gold-sku');const writes=h.http.calls.filter(c=>c.path==='/pay/card/claim');assert.equal(writes.length,1);assert.equal(writes[0]!.body.productId,'root-gold-sku');assert.equal(typeof writes[0]!.body.requestId,'string')
  assert.equal(h.http.countOf('/pay/card'),2);assert.ok(h.http.countOf('/city/harvest-learning')>=2)
})
test('monthly claim accepted but reply lost sends one POST and disables row from subsequent GET',async()=>{
  const h=harness();const views=monthlyTarget(h);const root=h.root as unknown as MonthlyController;await h.root.start('monthly-loss','月卡');await root.openMonthlyCardTab()
  const original=h.http.post.bind(h.http)
  h.http.post=async(url,body,headers)=>{const result=await original(url,body,headers);if(new URL(url).pathname==='/pay/card/claim'){h.http.overrides.set('/pay/card',monthlyStatusForRoot(false));throw new Error('fixture: accepted daily claim then acknowledgement lost')}return result}
  await root.claimMonthlyCard('root-gold-sku');assert.equal(h.http.countOf('/pay/card/claim'),1);assert.equal(h.http.countOf('/pay/card'),2);assert.equal(views.at(-1)?.rows[0]?.claimable,false)
  assert.match(views.at(-1)?.notice ?? '', /结果尚未确认/)
  await root.claimMonthlyCard('root-gold-sku');assert.equal(h.http.countOf('/pay/card/claim'),1)
})
test('rapid repeated monthly claim intent while first request is pending sends one write',async()=>{
  const h=harness();monthlyTarget(h);const root=h.root as unknown as MonthlyController;await h.root.start('monthly-busy','月卡');await root.openMonthlyCardTab()
  const release=h.http.hold('/pay/card/claim');const first=root.claimMonthlyCard('root-gold-sku');await new Promise<void>(resolve=>setImmediate(resolve));await root.claimMonthlyCard('root-gold-sku');assert.equal(h.http.countOf('/pay/card/claim'),1);release();await first
})
test('late monthly response after switching to ordinary currency cannot replace shop page',async()=>{
  const h=harness();const views=monthlyTarget(h);const root=h.root as unknown as MonthlyController;await h.root.start('monthly-late','月卡')
  const release=h.http.hold('/pay/card');const late=root.openMonthlyCardTab();await h.root.openShopTab('GOLD');release();await late
  assert.equal(views.length,0);assert.equal(h.lastShop?.currency,'GOLD')
})
test('monthly purchase delegates existing payment order with quantity one and no real gateway',async()=>{
  const h=harness();monthlyTarget(h);const root=h.root as unknown as MonthlyController;await h.root.start('monthly-buy','月卡');await root.openMonthlyCardTab();await root.buyMonthlyCard('root-gold-sku')
  const orders=h.http.calls.filter(c=>c.path==='/pay/order');assert.equal(orders.length,1);assert.equal(orders[0]!.body.productId,'root-gold-sku');assert.equal(orders[0]!.body.count,1)
})

test('monthly payment result and server notice remain visible in the shop without a gift popup', async () => {
  const h = harness()
  monthlyTarget(h)
  const views: import('../assets/scripts/game/session/AppRoot').MonthlyShopView[] = []
  h.targets.monthlyCards = view => views.push(view)
  h.http.overrides.set('/pay/order', {
    orderId: 'monthly-unsupported', minorNotice: '服务端额度提醒',
    payParams: { signData: null, paySig: null, signature: null, outTradeNo: '0123456789abcdef0123456789abcdef' },
  })
  await h.root.start('monthly-feedback', '月卡')
  await h.root.openMonthlyCardTab()
  await h.root.buyMonthlyCard('root-gold-sku')
  assert.match(views.at(-1)?.notice ?? '', /开发|浏览器|微信/)
  assert.match(views.at(-1)?.notice ?? '', /服务端额度提醒/)
  assert.equal(h.http.countOf('/pay/order'), 1)
})
test('retired month card cannot create purchase order through root controller',async()=>{
  const h=harness();monthlyTarget(h);const status=monthlyStatusForRoot();status.cards[0]!.saleable=false;h.http.overrides.set('/pay/card',status);const root=h.root as unknown as MonthlyController
  await h.root.start('monthly-retired','月卡');await root.openMonthlyCardTab();await root.buyMonthlyCard('root-gold-sku');assert.equal(h.http.countOf('/pay/order'),0)
})

test('monthly claim rejection replaces an older success notice with the server reason', async () => {
  const h = harness()
  const views = monthlyTarget(h)
  await h.root.start('monthly-rejection', '月卡')
  await h.root.openMonthlyCardTab()
  await h.root.claimMonthlyCard('root-gold-sku')
  assert.match(views.at(-1)?.notice ?? '', /已结算/)
  h.http.bizFailNext = { code: 15003, msg: '本日月卡奖励已领取', detail: null }
  await h.root.claimMonthlyCard('root-gold-sku')
  assert.match(views.at(-1)?.notice ?? '', /本日月卡奖励已领取/)
  assert.doesNotMatch(views.at(-1)?.notice ?? '', /已结算/)
})

for (const lostResponse of [false, true]) {
  test(`monthly claim ${lostResponse ? 'unknown' : 'successful'} result renders even when authoritative GET also fails`, async () => {
    const h = harness()
    const views = monthlyTarget(h)
    await h.root.start('monthly-read-unavailable', '月卡')
    await h.root.openMonthlyCardTab()
    await h.root.claimMonthlyCard('root-gold-sku')
    assert.match(views.at(-1)?.notice ?? '', /已结算/)
    const priorViews = views.length
    const priorWrites = h.http.countOf('/pay/card/claim')
    const priorReads = h.http.countOf('/pay/card')
    const originalGet = h.http.get.bind(h.http)
    h.http.get = async (url, headers) => {
      const response = await originalGet(url, headers)
      if (new URL(url).pathname === '/pay/card') throw new Error('fixture: authoritative read is offline')
      return response
    }
    if (lostResponse) {
      const originalPost = h.http.post.bind(h.http)
      h.http.post = async (url, body, headers) => {
        const response = await originalPost(url, body, headers)
        if (new URL(url).pathname === '/pay/card/claim') throw new Error('fixture: accepted claim acknowledgement lost')
        return response
      }
    }
    await h.root.claimMonthlyCard('root-gold-sku')
    assert.equal(h.http.countOf('/pay/card/claim') - priorWrites, 1, 'a failed read never retries the write')
    assert.ok(h.http.countOf('/pay/card') > priorReads, 'authoritative refresh was attempted')
    assert.ok(views.length > priorViews, 'the result renders independently of the failed read')
    assert.match(views.at(-1)?.notice ?? '', lostResponse ? /结果尚未确认/ : /已结算/)
    if (lostResponse) assert.doesNotMatch(views.at(-1)?.notice ?? '', /已结算/)
  })
}

for (const kind of ['gift', 'monthly'] as const) {
  test('B16 支付桥回执晚于换号时终止原单查单、上报与提示 ' + kind, async () => {
    const h = harness()
    const views = monthlyTarget(h)
    const results: string[] = []
    h.targets.payResult = view => results.push(view.phase)
    await h.root.start('original', '甲')
    if (kind === 'monthly') await h.root.openMonthlyCardTab()
    const outTradeNo = '1'.repeat(32)
    h.http.queueResponses('/pay/order', {
      orderId: 'original-order', minorNotice: null,
      payParams: { outTradeNo, signData: JSON.stringify({ mode: 'goods', outTradeNo }),
        paySig: 'a'.repeat(64), signature: 'b'.repeat(64) },
    }, { status: 'SUCCESS', rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 1 }],
      retryQueued: false, deliveredCents: 1200 })
    let finish!: () => void
    let ready!: () => void
    const waiting = new Promise<void>(resolve => { ready = resolve })
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'wx')
    Object.defineProperty(globalThis, 'wx', { configurable: true, value: {
      requestMidasPaymentGameItem(opts: { success(): void }) {
        finish = opts.success
        ready()
      },
    } })
    try {
      const pending = kind === 'gift' ? h.root.buyGift('gift_stuck_supply') : h.root.buyMonthlyCard('root-gold-sku')
      await waiting
      h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>), playerId: 'second' })
      await h.root.start('second', '乙')
      const before = h.http.calls.length
      finish()
      await pending
      assert.equal(h.http.calls.length, before)
      assert.equal(h.http.countOf('/pay/order'), 1)
      assert.deepEqual(results, [])
      assert.equal(views.some(view => view.notice?.includes('已到账')), false)
      assert.equal(h.events.filter(e => e.name === 'pay_success').length, 0)
    } finally {
      if (previous) Object.defineProperty(globalThis, 'wx', previous)
      else Reflect.deleteProperty(globalThis, 'wx')
    }
  })
}

test('B16 旧月卡请求结束不能释放新号在途购买或显示旧提示', async () => {
  const h = harness()
  const views = monthlyTarget(h)
  await h.root.start('first', '甲')
  await h.root.openMonthlyCardTab()
  const releaseOld = h.http.hold('/pay/card/claim')
  const old = h.root.claimMonthlyCard('root-gold-sku')
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>), playerId: 'second' })
  await h.root.start('second', '乙')
  await h.root.openMonthlyCardTab()
  const releaseCurrent = h.http.hold('/pay/order')
  const current = h.root.buyMonthlyCard('root-gold-sku')
  assert.equal(h.http.countOf('/pay/order'), 1)
  const count = h.http.calls.length
  releaseOld()
  await old
  await h.root.buyMonthlyCard('root-gold-sku')
  assert.equal(h.http.calls.length, count)
  assert.equal(views.at(-1)?.notice, null)
  assert.equal(h.errors.length, 0)
  releaseCurrent()
  await current
})

test('monthly payment feedback remains visible when subsequent status refresh fails', async () => {
  const h = harness()
  const views = monthlyTarget(h)
  await h.root.start('monthly-payment-read-unavailable', '月卡')
  await h.root.openMonthlyCardTab()
  h.http.failPaths.add('/pay/card')
  await h.root.buyMonthlyCard('root-gold-sku')
  assert.match(views.at(-1)?.notice ?? '', /当前环境不支持支付/)
  assert.equal(h.http.countOf('/pay/order'), 1)
})


// ---------- 本地聊天历史上限由服务端下发（#2252） ----------

test('聊天：本地缓存留多少条用服务端下发的 historyCap，不是客户端写死的那份', async () => {
  // 缺陷形状：`CHAT_LOCAL_HISTORY_MAX` 住在 global 表（客户端没有配置表加载器 ⇒ 拿不到表），
  // 客户端于是写死一份 200。**请求里的 limit 那一处无害**（服务端会夹到同一个表值），
  // 但**本地缓存留多少条没有服务端兜底** ⇒ 表里 200→100 那一改，
  // 客户端仍然留 200 条，而没有任何测试会红。
  const h = harness()
  // 服务端说：本地只留 2 条。
  h.http.overrides.set('/chat/list', {
    messages: [
      { messageId: 'm1', channel: 'WORLD', senderId: 'P2', senderName: '乙', content: '一', sentAt: SERVER_NOW - 60_000 },
      { messageId: 'm2', channel: 'WORLD', senderId: 'P1', senderName: '君', content: '二', sentAt: SERVER_NOW - 50_000 },
      { messageId: 'm3', channel: 'WORLD', senderId: 'P2', senderName: '乙', content: '三', sentAt: SERVER_NOW - 40_000 },
    ],
    hasMore: false, historyCap: 2, serverNow: SERVER_NOW,
  })
  assert.equal(await h.root.start('dev-1', '君'), true)

  await h.root.openChat()
  assert.equal(h.lastChat?.mode, 'messages')
  assert.deepEqual(h.lastChat?.messages.map(m => m.content), ['二', '三'],
    '本地只留服务端说的 2 条 ⇒ 丢掉最旧的那条 —— 客户端写死 200 的话三条都会留着')
})

test('公告每次点击都取权威列表，同内容仍交付打开意图但无需重绘', async () => {
  const h = harness()
  const deliveries: Array<{ version: string; changed: boolean }> = []
  h.targets.noticeList = (view, changed) => deliveries.push({ version: view.version, changed })
  h.http.overrides.set('/notice/list', {
    version: 'content-a', notices: [{ id: 'a', title: '公告标题', body: '第一版', priority: 1 }],
  })
  await h.root.start('notice-click', '君')
  assert.equal(h.http.countOf('/notice/list'), 0, '登录不预拉公告')
  await h.root.openNotice()
  await h.root.openNotice()
  assert.equal(h.http.countOf('/notice/list'), 2, '从公告返回后再点也重新读取')
  assert.deepEqual(deliveries, [
    { version: 'content-a', changed: true }, { version: 'content-a', changed: false },
  ])
  h.http.overrides.set('/notice/list', {
    version: 'content-b', notices: [{ id: 'a', title: '公告标题', body: '第二版', priority: 1 }],
  })
  await h.root.openNotice()
  assert.deepEqual(deliveries[2], { version: 'content-b', changed: true })
})

interface RepeatDraftControls {
  confirmRepeatMarch(): Promise<void>
  cancelRepeatMarch(): void
}

function repeatDraftControls(root: AppRoot): RepeatDraftControls {
  return root as unknown as RepeatDraftControls
}

async function repeatDraftHarness() {
  const h = harness()
  await h.root.start('repeat-owned-unit', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  return h
}

test('B25 repeat RED opens confirmation and cancel sends zero marches', async () => {
  const h = await repeatDraftHarness()
  const sendsBefore = h.events.filter(event => event.name === 'march_send').length
  const views: unknown[] = []
  Object.assign(h.targets, { repeatMarch: (view: unknown) => views.push(view) })
  const before = h.http.countOf('/world/march')
  await h.root.repeatLastMarch()
  assert.equal(h.http.countOf('/world/march'), before, 'opening requires no new march intent')
  assert.ok(views.at(-1), 'confirmation must become visible')
  repeatDraftControls(h.root).cancelRepeatMarch()
  assert.equal(h.http.countOf('/world/march'), before, 'cancel must not send')
  assert.equal(views.at(-1), null)
  assert.equal(h.events.filter(event => event.name === 'march_send').length, sendsBefore,
    'opening and cancelling cannot record dispatch intent')
})

test('B25 repeat RED one explicit confirmation and rapid double click create one new key', async () => {
  const h = await repeatDraftHarness()
  const sendsBefore = h.events.filter(event => event.name === 'march_send').length
  const first = h.http.calls.find(call => call.path === '/world/march')!.body
  await h.root.repeatLastMarch()
  const before = h.http.countOf('/world/march')
  const release = h.http.hold('/world/march')
  let pending = Promise.resolve()
  try {
    pending = repeatDraftControls(h.root).confirmRepeatMarch()
    await new Promise<void>(resolve => setImmediate(resolve))
    await repeatDraftControls(h.root).confirmRepeatMarch()
    await h.root.repeatLastMarch()
    assert.equal(h.http.countOf('/world/march'), before + 1)
  } finally { release(); await pending }
  const sent = h.http.calls.filter(call => call.path === '/world/march').at(-1)!.body
  assert.deepEqual(sent.units, first.units)
  assert.deepEqual(sent.heroes, first.heroes)
  assert.equal(sent.toX, first.toX)
  assert.equal(sent.toY, first.toY)
  assert.equal(sent.action, first.action)
  assert.notEqual(sent.requestId, first.requestId)
  assert.equal(h.events.filter(event => event.name === 'march_send').length, sendsBefore + 1,
    'explicit confirmation records one dispatch intent even with rapid clicks')
})

test('B25 repeat RED confirmation rechecks all original troops without clamping', async () => {
  const h = await repeatDraftHarness()
  await h.root.repeatLastMarch()
  h.http.overrides.set('/army/list', { ...ARMY_FOR_MARCH,
    units: [{ ...ARMY_FOR_MARCH.units[0]!, count: 5 }, ARMY_FOR_MARCH.units[1]!] })
  await h.root.refresh('army')
  const before = h.http.countOf('/world/march')
  await repeatDraftControls(h.root).confirmRepeatMarch()
  assert.equal(h.http.countOf('/world/march'), before)
  assert.ok(h.hintReceipts.some(text => text.includes('30') && text.includes('5')))
})

test('B25 repeat RED successful history belongs only to its account', async () => {
  const h = await repeatDraftHarness()
  h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
    playerId: 'REPEAT_OTHER_ACCOUNT' })
  await h.root.start('repeat-other-owned', '乙')
  const before = h.http.countOf('/world/march')
  await h.root.repeatLastMarch()
  assert.equal(h.http.countOf('/world/march'), before)
})

for (const firstEntry of ['ordinary', 'repeat'] as const) {
  test(`B25 repeat RED ${firstEntry} owner lock blocks both entries after A to B to A relogin`, async () => {
    const h = await repeatDraftHarness()
    const initial = ROUTES['/player/init'] as Record<string, unknown>
    const before = h.http.countOf('/world/march')
    const release = h.http.hold('/world/march')
    let pending = Promise.resolve()
    try {
      if (firstEntry === 'ordinary') {
        h.root.beginMarchCompose('P9')
        h.root.pickMarchUnit('unit_infantry_t1', 30)
        pending = h.root.confirmMarch()
      } else {
        pending = h.root.repeatLastMarch()
        await new Promise<void>(resolve => setImmediate(resolve))
        assert.equal(h.http.countOf('/world/march'), before, 'opening remains read only')
        await pending
        pending = repeatDraftControls(h.root).confirmRepeatMarch()
      }
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(h.http.countOf('/world/march'), before + 1,
        'the owned request must be in flight before the relogin sequence')
      h.http.overrides.set('/player/init', { ...initial, playerId: 'REPEAT_OTHER_ACCOUNT' })
      await h.root.start('repeat-other-owned', '乙')
      h.http.overrides.set('/player/init', { ...initial })
      await h.root.start('repeat-original-owned', '甲')
      await h.root.searchTargets(64)
      h.root.beginMarchCompose('P9')
      h.root.pickMarchUnit('unit_infantry_t1', 10)
      await h.root.confirmMarch()
      await h.root.repeatLastMarch()
      await repeatDraftControls(h.root).confirmRepeatMarch()
      assert.equal(h.http.countOf('/world/march'), before + 1,
        'either in-flight entry blocks ordinary and repeat confirmation under the same owner')
    } finally { release(); await pending }
  })
}

for (const newIntent of ['ordinary', 'repeat'] as const) {
  test(`B25 repeat RED late old repeat cannot close the new account ${newIntent} intent`, async () => {
    const h = await repeatDraftHarness()
    const views: unknown[] = []
    Object.assign(h.targets, { repeatMarch: (view: unknown) => views.push(view) })
    await h.root.repeatLastMarch()
    const before = h.http.countOf('/world/march')
    const release = h.http.hold('/world/march')
    const pending = repeatDraftControls(h.root).confirmRepeatMarch()
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(h.http.countOf('/world/march'), before + 1)
      h.http.overrides.set('/player/init', {
        ...(ROUTES['/player/init'] as Record<string, unknown>), playerId: 'REPEAT_NEW_INTENT_OWNER',
      })
      await h.root.start('repeat-new-intent-owned', '乙')
      await h.root.refresh('army')
      await h.root.searchTargets(64)

      // The first hold is consumed by A. B must be able to complete its own ordinary march.
      h.root.beginMarchCompose('P9')
      h.root.pickMarchUnit('unit_infantry_t1', 10)
      await h.root.confirmMarch()
      assert.equal(h.http.countOf('/world/march'), before + 2,
        'an in-flight order for A cannot block independent owner B')
      if (newIntent === 'ordinary') {
        h.root.beginMarchCompose('P9')
        h.root.pickMarchUnit('unit_infantry_t1', 15)
      } else {
        await h.root.repeatLastMarch()
        assert.ok(views.at(-1), 'B must have its own visible repeat confirmation')
      }
      const compose = h.lastCompose
      const repeat = views.at(-1)
      const reads = h.http.countOf('/world/marches')
      h.resetHints()

      release()
      await pending

      assert.equal(h.lastCompose, compose, 'a stale repeat cannot publish a close over the new compose')
      assert.equal(views.at(-1), repeat, 'a stale repeat cannot close or replace B repeat confirmation')
      assert.equal(h.hintReceipts.length, 0, 'A completion cannot announce success or failure to B')
      assert.equal(h.http.countOf('/world/marches'), reads, 'a stale completion cannot start a new-owner refresh')
      assert.equal(h.http.countOf('/world/march'), before + 2)
    } finally { release(); await pending }
  })
}

for (const outcome of ['unknown', 'duplicated'] as const) {
  test(`B25 repeat RED ${outcome} result only reads back and never creates another key`, async () => {
    const h = await repeatDraftHarness()
    await h.root.repeatLastMarch()
    const before = h.http.countOf('/world/march')
    const armyBefore = h.http.countOf('/army/list')
    const marchesBefore = h.http.countOf('/world/marches')
    const originalPost = h.http.post.bind(h.http)
    h.http.post = async (url, body, headers) => {
      const response = await originalPost(url, body, headers)
      if (new URL(url).pathname !== '/world/march') return response
      if (outcome === 'unknown') throw new Error('owned fixture lost acknowledgement')
      return { status: 200, bodyText: JSON.stringify({ code: 1002, msg: '请求重复提交',
        detail: 'requestId=repeat-private-intent', data: null, serverNow: SERVER_NOW }) }
    }
    await repeatDraftControls(h.root).confirmRepeatMarch()
    const after = h.http.countOf('/world/march')
    assert.ok(after > before)
    const attempts = h.http.calls.filter(call => call.path === '/world/march').slice(before)
    assert.equal(new Set(attempts.map(call => call.body.requestId)).size, 1,
      'NetModule retries retain the same intent key')
    assert.ok(h.http.countOf('/army/list') > armyBefore)
    assert.ok(h.http.countOf('/world/marches') > marchesBefore)
    await repeatDraftControls(h.root).confirmRepeatMarch()
    assert.equal(h.http.countOf('/world/march'), after, 'the unresolved dialog cannot send another intent')
    assert.ok(h.hintReceipts.some(text => /结果|确认|行军/.test(text)))
    assert.equal(h.hintReceipts.some(text => text.includes('repeat-private-intent')), false)
  })
}


async function manualFlowDraftHarness(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options)
  await h.root.start('manual-owned-unit', '君')
  h.http.overrides.set('/world/searchTargets', {
    targets: [{ id: 'P9', name: '邻居', coord: { x: 60, y: 60 }, matchPower: 12,
      powerRatio: 12000, distanceBand: 'NEAR', resourceHint: 'NORMAL', isShielded: false,
      tyrannyLevel: null }],
    selfMatchPower: 10, lowerBound: 5, upperBound: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army')
  await h.root.searchTargets(64)
  return h
}

test('加入编成取消后打开玩家城，确认必须走当前世界出征路径', async () => {
  const h = await manualFlowDraftHarness()
  await h.root.refresh('rallies')
  await h.root.beginRallyCompose('r-1')
  h.root.cancelMarchCompose()
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/world/march'), 1)
  assert.equal(h.http.countOf('/rally/join'), 0, '取消后的旧集结路由必须失效')
})

test('加入编成遭业务拒绝后再次明确确认，仍提交当前集结加入意图', async () => {
  const h = await manualFlowDraftHarness()
  await h.root.refresh('rallies')
  await h.root.beginRallyCompose('r-1')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.http.bizFailNext = { code: 6004, msg: '暂时不能加入', detail: '请调整承诺兵力' }
  await h.root.confirmMarch()
  assert.equal(h.lastCompose?.targetId, 'r-1')
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/rally/join'), 2)
  assert.equal(h.http.countOf('/world/march'), 0, '业务拒绝仍保留加入语义')
})


const MANUAL_ROOT_HEROES = {
  heroes: [
    { heroId: 'manual-one', name: '第一武将' },
    { heroId: 'manual-two', name: '第二武将' },
    { heroId: 'manual-three', name: '第三武将' },
  ], lineups: [], marchHeroLimit: 2, serverNow: SERVER_NOW,
}

async function selectedManualFlowHarness(options: Parameters<typeof harness>[0] = {}) {
  const h = await manualFlowDraftHarness(options)
  h.http.overrides.set('/hero/list', MANUAL_ROOT_HEROES)
  await h.root.refresh('hero')
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.root.toggleMarchHero('manual-two')
  h.root.toggleMarchHero('manual-one')
  return h
}

type ManualCommand = 'MARCH' | 'SCOUT' | 'SQUAD' | 'ALLIANCE' | 'NATION' | 'JOIN'

function manualCommandPath(command: ManualCommand): string {
  if (command === 'MARCH') return '/world/march'
  if (command === 'SCOUT') return '/world/scout'
  if (command === 'JOIN') return '/rally/join'
  return `/rally/${command.toLowerCase()}`
}

async function prepareManualCommand(h: Awaited<ReturnType<typeof selectedManualFlowHarness>>,
                                    command: ManualCommand): Promise<void> {
  if (command === 'JOIN') {
    await h.root.refresh('rallies')
    await h.root.beginRallyCompose('r-1')
    h.root.pickMarchUnit('unit_infantry_t1', 30)
    h.root.toggleMarchHero('manual-two')
    h.root.toggleMarchHero('manual-one')
  } else if (command === 'SCOUT') {
    h.http.overrides.set('/world/scout', ROUTES['/world/march'])
    h.root.toggleComposeScout()
  } else if (command !== 'MARCH') {
    h.http.overrides.set('/social/permissions', {
      scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
    })
    h.http.overrides.set(manualCommandPath(command), { rally: rallyShape(), serverNow: SERVER_NOW })
    await h.root.loadSocialGates()
    await h.root.toggleComposeRally()
    h.root.setComposeRallyScope(command)
  }
}

for (const command of ['MARCH', 'SQUAD', 'ALLIANCE', 'NATION', 'JOIN'] as const) {
  test(`手动选将 ${command} 确认沿真实写口提交有序英雄并清理当前草稿`, async () => {
    const h = await selectedManualFlowHarness()
    await prepareManualCommand(h, command)
    assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
    await h.root.confirmMarch()
    const sent = h.http.calls.filter(call => call.path === manualCommandPath(command))
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0]?.body.heroes, ['manual-two', 'manual-one'])
    assert.equal(h.lastCompose?.targetId, '')
    assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [])
    assert.equal(h.http.countOf('/hero/lineup'), 0, '本次编成不写持久阵容预设')
  })
}

test('手动名单在侦察切换中保留，侦察请求保持既有协议字段', async () => {
  const h = await selectedManualFlowHarness()
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.heroes?.applicable, false)
  h.root.toggleMarchHero('manual-two')
  h.root.setMarchPrimaryHero('manual-one')
  assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
  h.root.toggleComposeScout()
  assert.equal(h.lastCompose?.heroes?.applicable, true)
  assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
  h.http.overrides.set('/world/scout', ROUTES['/world/march'])
  h.root.toggleComposeScout()
  await h.root.confirmMarch()
  const sent = h.http.calls.find(call => call.path === '/world/scout')
  assert.ok(sent)
  assert.equal(Object.prototype.hasOwnProperty.call(sent.body, 'heroes'), false)
  assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [])
})

test('名册刷新移除已选者和上限下降时不裁名单，非空草稿禁止提交且仍能移除', async () => {
  const h = await selectedManualFlowHarness()
  h.http.overrides.set('/hero/list', { ...MANUAL_ROOT_HEROES,
    heroes: [MANUAL_ROOT_HEROES.heroes[0]!], marchHeroLimit: 1 })
  await h.root.refresh('hero')
  assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
  assert.equal(h.lastCompose?.compose.canSubmit, false)
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/world/march'), 0)
  h.root.toggleMarchHero('manual-two')
  assert.equal(h.lastCompose?.compose.canSubmit, true)
  await h.root.confirmMarch()
  assert.deepEqual(h.http.calls.find(call => call.path === '/world/march')?.body.heroes, ['manual-one'])
})

test('旧响应无上限时禁止增选，空名单保持出征兼容', async () => {
  const h = await manualFlowDraftHarness()
  h.root.beginMarchCompose('P9')
  h.root.pickMarchUnit('unit_infantry_t1', 30)
  h.root.toggleMarchHero('manual-one')
  assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [])
  assert.equal(h.lastCompose?.heroes?.limit, null)
  await h.root.confirmMarch()
  assert.deepEqual(h.http.calls.find(call => call.path === '/world/march')?.body.heroes, [])
})

test('成功出征快照独立于后续本次草稿，重复确认保留原英雄顺序及新请求键', async () => {
  const h = await selectedManualFlowHarness()
  await h.root.confirmMarch()
  const first = h.http.calls.find(call => call.path === '/world/march')!.body
  h.root.beginMarchCompose('P9')
  h.root.toggleMarchHero('manual-three')
  h.root.setMarchPrimaryHero('manual-three')
  await h.root.repeatLastMarch()
  await h.root.confirmRepeatMarch()
  const second = h.http.calls.filter(call => call.path === '/world/march').at(-1)!.body
  assert.deepEqual(second.heroes, ['manual-two', 'manual-one'])
  assert.deepEqual(second.units, first.units)
  assert.notEqual(second.requestId, first.requestId)
})

for (const command of ['MARCH', 'SCOUT', 'SQUAD', 'ALLIANCE', 'NATION', 'JOIN'] as const) {
  test(`${command} 提交中冻结全部编辑入口，共用 owner 锁阻止新编成发送`, async () => {
    const h = await selectedManualFlowHarness()
    await prepareManualCommand(h, command)
    const path = manualCommandPath(command)
    const release = h.http.hold(path)
    const pending = h.root.confirmMarch()
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      const before = h.lastCompose
      h.root.pickMarchUnit('unit_infantry_t1', 1)
      h.root.toggleMarchHero('manual-one')
      h.root.setMarchPrimaryHero('manual-one')
      h.root.toggleComposeScout()
      await h.root.toggleComposeRally()
      h.root.setComposeRallyScope('NATION')
      h.root.adjustComposeRallyNumber('maxMembers', -1)
      assert.equal(h.lastCompose, before, '提交中本次意图保持冻结')
      h.root.cancelMarchCompose()
      h.root.beginMarchCompose('P9')
      h.root.pickMarchUnit('unit_infantry_t1', 15)
      h.root.toggleMarchHero('manual-three')
      const newDraft = h.lastCompose
      const beforeMarch = h.http.countOf('/world/march')
      await h.root.confirmMarch()
      await h.root.repeatLastMarch()
      assert.equal(h.http.countOf('/world/march'), beforeMarch)
      assert.equal(h.http.countOf(path), 1)
      h.resetHints()
      const reads = h.http.calls.length
      release()
      await pending
      assert.equal(h.lastCompose, newDraft, '旧回执不能清理同账号的新草稿')
      assert.equal(h.hintReceipts.length, 0, '旧回执不能发布新草稿的提示')
      assert.equal(h.http.calls.length, reads, '迟到回执不能刷新新意图')
    } finally { release(); await pending }
  })
}

for (const result of ['biz', 'network', 'duplicated'] as const) {
  test(`加入集结 ${result} 迟到回执不改写同账号新目标及英雄`, async () => {
    const h = await selectedManualFlowHarness()
    await prepareManualCommand(h, 'JOIN')
    const release = h.http.hold('/rally/join')
    const post = h.http.post.bind(h.http)
    h.http.post = async (url, body, headers) => {
      const response = await post(url, body, headers)
      if (new URL(url).pathname !== '/rally/join') return response
      if (result === 'network') throw new Error('owned fixture lost response')
      return { status: 200, bodyText: JSON.stringify({ code: result === 'duplicated' ? 1002 : 6004,
        msg: '暂时不能加入', detail: null, data: null, serverNow: SERVER_NOW }) }
    }
    const pending = h.root.confirmMarch()
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      h.root.cancelMarchCompose()
      h.root.beginMarchCompose('P9')
      h.root.toggleMarchHero('manual-three')
      const before = h.lastCompose
      h.resetHints()
      release()
      await pending
      assert.equal(h.lastCompose, before)
      assert.equal(h.hintReceipts.length, 0)
    } finally { release(); await pending }
  })
}

for (const cancel of ['cancel', 'new-target', 'relogin', 'ended'] as const) {
  test(`慢加入入口遇到 ${cancel} 后不重新打开旧目标`, async () => {
    const h = await manualFlowDraftHarness()
    await h.root.refresh('rallies')
    // 仅制造未就绪读前提，实际入口和传输均走生产代码。
    Object.assign(h.root, { armyResp: null })
    const release = h.http.hold('/army/list')
    const pending = h.root.beginRallyCompose('r-1')
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      if (cancel === 'cancel') h.root.cancelMarchCompose()
      else if (cancel === 'new-target') {
        await h.root.refresh('army')
        h.root.beginMarchCompose('P9')
      } else if (cancel === 'relogin') {
        h.http.overrides.set('/player/init', { ...(ROUTES['/player/init'] as Record<string, unknown>),
          playerId: 'MANUAL_NEW_OWNER' })
        await h.root.start('manual-new-owner', '乙')
      } else {
        h.http.overrides.set('/rally/list', { rallies: [], serverNow: SERVER_NOW })
        await h.root.refresh('rallies')
      }
      const before = h.lastCompose
      release()
      await pending
      assert.equal(h.lastCompose, before)
      assert.notEqual(h.lastCompose?.targetId, 'r-1')
    } finally { release(); await pending }
  })
}

test('登录开始立即清英雄名册和本次名单，旧英雄响应不能填入新登录', async () => {
  const h = await selectedManualFlowHarness()
  const releaseHero = h.http.hold('/hero/list')
  const oldHero = h.root.refresh('hero')
  await new Promise<void>(resolve => setImmediate(resolve))
  const releaseLogin = h.http.hold('/player/init')
  const login = h.root.start('manual-new-login', '乙')
  try {
    assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [])
    assert.equal(h.lastCompose?.heroes?.limit, null)
    releaseHero()
    await oldHero
    assert.equal(h.lastCompose?.heroes?.limit, null)
  } finally { releaseLogin(); releaseHero(); await login; await oldHero }
})


test('资源采集首次及重复均携带实际本次有序名单', async () => {
  const h = await selectedManualFlowHarness()
  initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
  feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
    chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
      id: 'manual-resource', type: 'RESOURCE', x: 17, y: 16, level: null,
      ownerName: null, allianceTag: null, marchStatus: null, resourceType: 'STONE', load: null,
      displayName: null, terrainName: null,
    }] }] })
  try {
    h.root.beginResourceMarchCompose('RESOURCE:manual-resource')
    assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [], '新目标从空名单开始')
    h.root.toggleMarchHero('manual-two')
    h.root.toggleMarchHero('manual-one')
    h.root.pickMarchUnit('unit_infantry_t1', 30)
    await h.root.confirmMarch()
    await h.root.repeatLastMarch()
    await h.root.confirmRepeatMarch()
    const sent = h.http.calls.filter(call => call.path === '/world/march')
    assert.equal(sent.length, 2)
    for (const call of sent) {
      assert.equal(call.body.action, 'GATHER')
      assert.deepEqual(call.body.heroes, ['manual-two', 'manual-one'])
    }
  } finally { resetWorld() }
})

for (const command of ['SCOUT', 'SQUAD', 'ALLIANCE', 'NATION', 'JOIN'] as const) {
  test(`${command} owner 锁跨 A-B-A 重登保留，B 可独立出征且迟到 A 不发布`, async () => {
    const h = await selectedManualFlowHarness()
    await prepareManualCommand(h, command)
    const path = manualCommandPath(command)
    const release = h.http.hold(path)
    const pending = h.root.confirmMarch()
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      const original = ROUTES['/player/init'] as Record<string, unknown>
      h.http.overrides.set('/player/init', { ...original, playerId: 'MANUAL_B_OWNER' })
      await h.root.start('manual-b-owner', '乙')
      await h.root.searchTargets(64)
      h.root.beginMarchCompose('P9')
      h.root.pickMarchUnit('unit_infantry_t1', 10)
      await h.root.confirmMarch()
      assert.equal(h.http.countOf('/world/march'), 1, 'B 使用独立 owner 锁')
      h.http.overrides.set('/player/init', { ...original })
      await h.root.start('manual-a-owner', '甲')
      await h.root.searchTargets(64)
      h.root.beginMarchCompose('P9')
      h.root.pickMarchUnit('unit_infantry_t1', 15)
      h.root.toggleMarchHero('manual-three')
      const draft = h.lastCompose
      await h.root.confirmMarch()
      assert.equal(h.http.countOf('/world/march'), 1, 'A 在途锁不能由重登释放')
      h.resetHints()
      const reads = h.http.calls.length
      release()
      await pending
      assert.equal(h.lastCompose, draft)
      assert.equal(h.hintReceipts.length, 0)
      assert.equal(h.http.calls.length, reads)
      await h.root.confirmMarch()
      assert.equal(h.http.countOf('/world/march'), 2, '原请求 finally 正常释放 A 锁')
    } finally { release(); await pending }
  })
}

for (const command of ['MARCH', 'SCOUT', 'SQUAD', 'ALLIANCE', 'NATION', 'JOIN'] as const) {
  for (const result of ['network', 'duplicated', 'retry-duplicated'] as const) {
    test(`${command} ${result} 结果未知保留名单并只读查回，重复明确确认不换键重发`, async () => {
      const h = await selectedManualFlowHarness()
      await prepareManualCommand(h, command)
      const path = manualCommandPath(command)
      const post = h.http.post.bind(h.http)
      let attempt = 0
      h.http.post = async (url, body, headers) => {
        const response = await post(url, body, headers)
        if (new URL(url).pathname !== path) return response
        attempt++
        if (result === 'network' || (result === 'retry-duplicated' && attempt === 1)) {
          throw new Error('owned fixture lost response')
        }
        return { status: 200, bodyText: JSON.stringify({ code: 1002, msg: '请求重复提交',
          detail: 'manual-private-request-key', data: null, serverNow: SERVER_NOW }) }
      }
      const armyReads = h.http.countOf('/army/list')
      const marchReads = h.http.countOf('/world/marches')
      const rallyReads = h.http.countOf('/rally/list')
      await h.root.confirmMarch()
      const sent = h.http.countOf(path)
      assert.equal(sent, result === 'network' ? 3 : result === 'retry-duplicated' ? 2 : 1)
      const attempts = h.http.calls.filter(call => call.path === path)
      assert.equal(new Set(attempts.map(call => call.body.requestId)).size, 1,
        '真实 NetModule 退避始终重投同一次已冻结请求')
      for (const call of attempts) {
        if (command === 'SCOUT') assert.equal(Object.prototype.hasOwnProperty.call(call.body, 'heroes'), false)
        else assert.deepEqual(call.body.heroes, ['manual-two', 'manual-one'])
      }
      assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
      assert.equal(h.lastCompose?.compose.canSubmit, false)
      assert.ok(h.http.countOf('/army/list') > armyReads)
      assert.ok(h.http.countOf('/world/marches') > marchReads)
      if (command !== 'MARCH' && command !== 'SCOUT') assert.ok(h.http.countOf('/rally/list') > rallyReads)
      h.root.toggleMarchHero('manual-one')
      h.root.pickMarchUnit('unit_infantry_t1', 1)
      h.root.toggleComposeScout()
      await h.root.toggleComposeRally()
      await h.root.confirmMarch()
      assert.equal(h.http.countOf(path), sent)
      assert.deepEqual(h.lastCompose?.heroes?.selectedIds, ['manual-two', 'manual-one'])
      assert.equal(h.hintReceipts.some(text => text.includes('manual-private-request-key')), false)
    })
  }
}

test('repeat 在途时打开新草稿使旧视图失效，完成后不覆盖同账号新草稿', async () => {
  const h = await selectedManualFlowHarness()
  await h.root.confirmMarch()
  await h.root.repeatLastMarch()
  const release = h.http.hold('/world/march')
  const pending = h.root.confirmRepeatMarch()
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    h.root.beginMarchCompose('P9')
    h.root.toggleMarchHero('manual-three')
    const draft = h.lastCompose
    h.resetHints()
    const reads = h.http.calls.length
    release()
    await pending
    assert.equal(h.lastCompose, draft)
    assert.equal(h.hintReceipts.length, 0)
    assert.equal(h.http.calls.length, reads)
  } finally { release(); await pending }
})

test('已失效编成的政策读取不占用新意图，旧 finally 不清新 flight', async () => {
  const h = await selectedManualFlowHarness()
  h.http.overrides.set('/social/permissions', {
    scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
  })
  const releaseOld = h.http.hold('/rally/policy')
  const old = h.root.toggleComposeRally()
  await new Promise<void>(resolve => setImmediate(resolve))
  h.root.cancelMarchCompose()
  h.root.beginMarchCompose('P9')
  const releaseNew = h.http.hold('/rally/policy')
  const pending = h.root.toggleComposeRally()
  await new Promise<void>(resolve => setImmediate(resolve))
  const draft = h.lastCompose
  let shared: Promise<void> = Promise.resolve()
  try {
    assert.equal(h.http.countOf('/rally/policy'), 2, '新意图独立读取政策，不能借用失效 guard 的 flight')
    releaseOld()
    await old
    assert.equal(h.lastCompose, draft, '旧政策不能重画当前编成')
    shared = h.root.loadSocialGates()
    assert.equal(h.http.countOf('/rally/policy'), 2, '旧 finally 不能清掉新 flight，活跃调用继续合并')
    releaseNew()
    await pending
    await shared
    h.root.setComposeRallyScope('ALLIANCE')
    assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => row.value), [12, 30])
  } finally { releaseOld(); releaseNew(); await old; await pending; await shared }
})


for (const exit of ['cancel', 'new-target'] as const) {
  test(`政策共享后首个编成 ${exit} 失效，公共调用仍接收权限与政策`, async () => {
    const h = await selectedManualFlowHarness()
    h.http.overrides.set('/social/permissions', {
      scope: 'ALLIANCE', role: 'LEADER', permissions: ['START_RALLY'], serverNow: SERVER_NOW,
    })
    h.http.overrides.set('/social/createPolicy', createPolicyBody())
    const release = h.http.hold('/rally/policy')
    const compose = h.root.toggleComposeRally()
    await new Promise<void>(resolve => setImmediate(resolve))
    const shared = h.root.loadSocialGates()
    h.root.cancelMarchCompose()
    if (exit === 'new-target') h.root.beginMarchCompose('P9')
    try {
      assert.equal(h.http.countOf('/rally/policy'), 1, '仍有效时加入的公共调用共享同一次读取')
      release()
      await compose
      await shared
      assert.equal(h.lastPermissions?.loaded, true, '存活的公共调用必须收到完整权限')
      assert.equal(h.lastCompose?.targetId, exit === 'cancel' ? '' : 'P9')
      assert.deepEqual(h.lastCompose?.heroes?.selectedIds, [], '迟到政策不恢复旧英雄草稿')
      assert.equal(h.lastCompose?.mode, 'MARCH', '迟到政策不恢复已取消的集结模式')
      if (exit === 'cancel') h.root.beginMarchCompose('P9')
      await h.root.toggleComposeRally()
      h.root.setComposeRallyScope('ALLIANCE')
      assert.deepEqual(h.lastCompose?.rallyNumbers?.map(row => row.value), [12, 30])
      assert.equal(h.http.countOf('/rally/policy'), 1, '公共调用应当已经接收政策，无需重新读取')
    } finally { release(); await compose; await shared }
  })
}

test('共享政策的全部调用者均失效时不发布权限或迟到重画', async () => {
  const h = await selectedManualFlowHarness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  let firstCurrent = true
  let secondCurrent = true
  const release = h.http.hold('/rally/policy')
  const first = h.root.loadSocialGates(() => firstCurrent)
  const second = h.root.loadSocialGates(() => secondCurrent)
  const permissions = h.lastPermissions
  const compose = h.lastCompose
  firstCurrent = false
  secondCurrent = false
  try {
    release()
    await first
    await second
    assert.equal(h.http.countOf('/rally/policy'), 1)
    assert.equal(h.lastPermissions, permissions)
    assert.equal(h.lastCompose, compose)
  } finally { release(); await first; await second }
})

test('旧登录的公共政策 flight 迟到不发布，也不清除新登录的在途 flight', async () => {
  const h = await selectedManualFlowHarness()
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  const releaseOld = h.http.hold('/rally/policy')
  const old = h.root.loadSocialGates()
  await new Promise<void>(resolve => setImmediate(resolve))
  const releaseLogin = h.http.hold('/player/init')
  const login = h.root.start('manual-policy-new-login', '乙')
  let pending: Promise<void> = Promise.resolve()
  let shared: Promise<void> = Promise.resolve()
  let releaseNew = () => {}
  try {
    releaseLogin()
    await login
    releaseNew = h.http.hold('/rally/policy')
    pending = h.root.loadSocialGates()
    await new Promise<void>(resolve => setImmediate(resolve))
    const permissions = h.lastPermissions
    const compose = h.lastCompose
    releaseOld()
    await old
    assert.equal(h.lastPermissions, permissions, '旧会话的公共 guard 也不能发布')
    assert.equal(h.lastCompose, compose)
    const calls = h.http.countOf('/rally/policy')
    shared = h.root.loadSocialGates()
    assert.equal(h.http.countOf('/rally/policy'), calls, '旧 finally 不清新会话的 flight')
    releaseNew()
    await pending
    await shared
    assert.equal(h.lastPermissions?.loaded, true)
  } finally {
    releaseOld(); releaseLogin(); releaseNew()
    await old; await login; await pending; await shared
  }
})

for (const command of ['MARCH', 'SCOUT', 'SQUAD', 'ALLIANCE', 'NATION', 'JOIN'] as const) {
  test(`${command} 真实退避中开始登录，登录未返回时立即停止旧编成重投`, async () => {
    let beginLogin = false
    let login: Promise<boolean> | null = null
    const h = await selectedManualFlowHarness({ delay: async () => {
      if (beginLogin && login === null) login = h.root.start('manual-retry-login', '乙')
    } })
    await prepareManualCommand(h, command)
    const originalPlayer = h.store.getState().playerId
    const path = manualCommandPath(command)
    const post = h.http.post.bind(h.http)
    let attempts = 0
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname === path && ++attempts === 1) {
        throw new Error('manual retry before pending login')
      }
      return post(url, body, headers)
    }
    const releaseLogin = h.http.hold('/player/init')
    beginLogin = true
    const pending = h.root.confirmMarch()
    try {
      await pending
      assert.notEqual(login, null, '必须真实进入 AppRoot.start 并挂起登录响应')
      assert.equal(h.store.getState().playerId, originalPlayer, '登录尚未返回，Store 保留原身份')
      assert.equal(attempts, 1, '登录开始即失效旧绑定请求，无须等待新身份成功写入')
      assert.equal(h.lastCompose?.targetId, '')
    } finally { releaseLogin(); await pending; await login }
  })
}


/** 每份登录按 deviceId 持有自己的响应，释放后也不重新读取共享 overrides。 */
function holdConcurrentLogin(h: Harness, deviceId: string, response: HttpResponse | Error) {
  const post = h.http.post.bind(h.http)
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const waiting = new Promise<void>(resolve => { started = resolve })
  h.http.post = async (url, bodyText, headers = {}) => {
    const parsed = new URL(url)
    const body = JSON.parse(bodyText) as Record<string, unknown>
    if (parsed.pathname !== '/player/init' || body.deviceId !== deviceId) {
      return post(url, bodyText, headers)
    }
    h.http.calls.push({ method: 'POST', path: parsed.pathname, query: parsed.searchParams, body, headers })
    started()
    await gate
    if (response instanceof Error) throw response
    return response
  }
  return { waiting, release }
}

function concurrentLoginReply(kind: 'ok' | 'biz' | 'network', playerId: string,
                              quantity: number): HttpResponse | Error {
  if (kind === 'network') return new Error('concurrent-login-fixture-disconnect')
  const serverNow = SERVER_NOW + quantity
  const data = {
    ...(ROUTES['/player/init'] as Record<string, unknown>),
    playerId, profile: { nickName: playerId }, authToken: `concurrent-ticket-${playerId}`,
    cityLevel: quantity, serverNow,
    resources: { WOOD: { current: quantity, cap: 10000, protectedAmount: 0,
      perHour: 0, lastSettle: serverNow } },
  }
  return { status: 200, bodyText: JSON.stringify({
    code: kind === 'biz' ? 15013 : 0,
    msg: kind === 'biz' ? '并发登录夹具的当前业务拒绝' : '成功',
    detail: null, data: kind === 'biz' ? null : data, serverNow,
  }) }
}

for (const currentKind of ['ok', 'biz', 'network'] as const) {
  for (const obsoleteKind of ['ok', 'biz', 'network'] as const) {
    test(`独立并发登录：B ${currentKind} 先完成，A ${obsoleteKind} 迟到不覆盖身份、在线与首屏`, async () => {
      const signals: string[] = []
      const h = harness({ notifyNetwork: signal => signals.push(signal.kind) })
      const { gameBus } = await import('../assets/scripts/core/EventBus')
      const players: string[] = []
      const offReady = gameBus.on('playerReady', event => players.push(event.playerId))
      const offNetwork = h.session.bindNetworkEvents()
      const previous = holdConcurrentLogin(h, 'concurrent-device-A',
        concurrentLoginReply(obsoleteKind, 'CONCURRENT_A', 101))
      const current = holdConcurrentLogin(h, 'concurrent-device-B',
        concurrentLoginReply(currentKind, 'CONCURRENT_B', 202))
      const bResources = { WOOD: { current: 202, cap: 10000, protectedAmount: 0,
        perHour: 0, lastSettle: SERVER_NOW + 202 } }
      h.http.overrides.set('/city/list', {
        ...(ROUTES['/city/list'] as Record<string, unknown>), resources: bResources,
      })
      const a = h.root.start('concurrent-device-A', '甲')
      await previous.waiting
      const b = h.root.start('concurrent-device-B', '乙')
      await current.waiting
      try {
        assert.deepEqual(h.http.calls.map(call => call.body.deviceId),
          ['concurrent-device-A', 'concurrent-device-B'], '两份 init 必须独立进入真实网络层')
        assert.notEqual(h.http.calls[0]?.body.requestId, h.http.calls[1]?.body.requestId)
        assert.equal(h.store.getState().playerId, null, 'A/B 均挂起时不提前换身份')
        current.release()
        assert.equal(await b, currentKind === 'ok', '仅当前 B 决定本次登录返回值')
        assert.equal(h.store.getState().playerId, currentKind === 'ok' ? 'CONCURRENT_B' : null)
        assert.equal(h.store.getState().online, currentKind !== 'biz', '保留当前登录既有在线语义')
        assert.equal(h.net.isOnline(), currentKind !== 'network')
        assert.deepEqual(players, currentKind === 'ok' ? ['CONCURRENT_B'] : [])
        assert.equal(h.http.countOf('/city/list'), currentKind === 'ok' ? 1 : 0)
        if (currentKind === 'ok') assert.deepEqual(h.store.getState().resources, bResources)
        const state = h.store.getState()
        const online = h.net.isOnline()
        const samples = h.timeSync.acceptedSamples()
        const offset = h.timeSync.offsetMs()
        const calls = h.http.calls.length
        const sockets = [...h.sockets]
        const notices = [...signals]
        const errors = [...h.errors]
        const blocked = [...h.blockedLoginMessages]
        previous.release()
        assert.equal(await a, false, '旧 A 不返回成功，也不进入预取')
        assert.equal(h.store.getState(), state, '迟到结果不能改写 Store 身份、资源、时钟或 online')
        assert.equal(h.net.isOnline(), online, '迟到网错不能把 B 的网络状态设离线')
        assert.equal(h.timeSync.acceptedSamples(), samples, '旧登录不采纳时钟样本')
        assert.equal(h.timeSync.offsetMs(), offset)
        assert.equal(h.http.calls.length, calls, '旧网错不得用 B 的身份重投 init，也不得预取')
        assert.deepEqual(signals, notices, '过期回执不发 recovered/givenUp，不再退避')
        assert.deepEqual(h.sockets, sockets, '旧登录不能创建第二条 socket')
        assert.deepEqual(players, currentKind === 'ok' ? ['CONCURRENT_B'] : [])
        assert.deepEqual(h.errors, errors, '旧拒绝或网错不盖掉当前登录提示')
        assert.deepEqual(h.blockedLoginMessages, blocked)
        for (const socket of h.sockets) {
          const query = new URL(socket.url).searchParams
          assert.equal(query.get('playerId'), 'CONCURRENT_B')
          assert.equal(query.get('token'), 'concurrent-ticket-CONCURRENT_B')
          socket.simulateOpen()
          assert.equal((JSON.parse(socket.sent[0] ?? '{}') as Record<string, unknown>).playerId,
            'CONCURRENT_B', '握手完成后的真实 bind 同样保持 B 身份')
        }
        const requestStart = h.http.calls.length
        await h.root.refresh('army')
        const reads = h.http.calls.slice(requestStart)
        assert.ok(reads.length > 0, '通过生产 refresh 入口读回后续身份头')
        for (const call of reads) {
          assert.equal(call.headers['X-Player-Id'], currentKind === 'ok' ? 'CONCURRENT_B' : undefined)
          assert.equal(call.headers.Authorization,
            currentKind === 'ok' ? 'Bearer concurrent-ticket-CONCURRENT_B' : undefined)
        }
      } finally {
        previous.release()
        current.release()
        await a
        await b
        offNetwork()
        offReady()
      }
    })
  }
}

for (const sameAccount of [false, true]) {
  test(`直接 GameSession ${sameAccount ? '同 UID 同票据' : '不同 UID'} 登录只接收 B，旧 A 返回失效结果`, async () => {
    const h = harness()
    const latestPlayer = sameAccount ? 'SESSION_SHARED' : 'SESSION_B'
    if (sameAccount) {
      const seed = concurrentLoginReply('ok', latestPlayer, 10)
      assert.ok(!(seed instanceof Error))
      h.http.overrides.set('/player/init', (JSON.parse(seed.bodyText) as { data: unknown }).data)
      assert.equal((await h.session.login('session-device-seed', '原账号')).kind, 'ok')
      h.sockets[0]!.simulateOpen()
    }
    const { gameBus } = await import('../assets/scripts/core/EventBus')
    const players: string[] = []
    const offReady = gameBus.on('playerReady', event => players.push(event.playerId))
    const offNetwork = h.session.bindNetworkEvents()
    const previous = holdConcurrentLogin(h, 'session-device-A',
      concurrentLoginReply('ok', sameAccount ? latestPlayer : 'SESSION_A', 101))
    const current = holdConcurrentLogin(h, 'session-device-B', concurrentLoginReply('ok', latestPlayer, 202))
    const a = h.session.login('session-device-A', '甲')
    await previous.waiting
    const b = h.session.login('session-device-B', '乙')
    await current.waiting
    try {
      current.release()
      assert.equal((await b).kind, 'ok')
      const state = h.store.getState()
      const samples = h.timeSync.acceptedSamples()
      previous.release()
      const obsolete = await a
      assert.equal(obsolete.kind, 'network', '直接调用方也不能把过期成功当作当前登录')
      if (obsolete.kind === 'network') assert.equal(obsolete.queued, false)
      assert.equal(h.store.getState(), state)
      assert.equal(h.timeSync.acceptedSamples(), samples)
      assert.equal(h.net.isOnline(), true)
      assert.deepEqual(players, [latestPlayer])
      assert.equal(h.sockets.length, 1)
      assert.equal(new URL(h.sockets[0]!.url).searchParams.get('playerId'), latestPlayer)
      await h.root.refresh('army')
      const read = h.http.calls.at(-1)
      assert.equal(read?.headers['X-Player-Id'], latestPlayer)
      assert.equal(read?.headers.Authorization, `Bearer concurrent-ticket-${latestPlayer}`)
    } finally {
      previous.release()
      current.release()
      await a
      await b
      offNetwork()
      offReady()
    }
  })
}

test('AppRoot 双层登录失效后当前同 UID init 仍按原幂等键重试并正常完成', async () => {
  const h = harness()
  assert.equal(await h.root.start('same-account-seed', '君'), true)
  const post = h.http.post.bind(h.http)
  let attempts = 0
  h.http.post = async (url, bodyText, headers = {}) => {
    const parsed = new URL(url)
    const body = JSON.parse(bodyText) as Record<string, unknown>
    if (parsed.pathname === '/player/init' && body.deviceId === 'same-account-current' && ++attempts === 1) {
      h.http.calls.push({ method: 'POST', path: parsed.pathname, query: parsed.searchParams, body, headers })
      throw new Error('current-login-first-attempt-disconnect')
    }
    return post(url, bodyText, headers)
  }
  assert.equal(await h.root.start('same-account-current', '君'), true)
  const calls = h.http.calls.filter(call => call.path === '/player/init'
    && call.body.deviceId === 'same-account-current')
  assert.equal(calls.length, 2, 'beginSession 与 GameSession 同步失效不取消当前 init 重试')
  assert.equal(calls[0]?.body.requestId, calls[1]?.body.requestId)
  assert.notEqual(calls[0]?.body.requestId, undefined)
  for (const call of calls) {
    assert.equal(call.headers['X-Player-Id'], 'P1')
    assert.equal(call.headers.Authorization, 'Bearer session-token-1')
  }
  assert.equal(h.store.getState().playerId, 'P1')
  assert.equal(h.net.isOnline(), true)
})

test('完整 AppRoot 登录开始仍保留未绑定原始 init 的重试与原幂等键', async () => {
  let currentLogin: Promise<boolean> | null = null
  const h = harness({ delay: async () => {
    if (currentLogin === null) currentLogin = h.root.start('unbound-current-login', '乙')
    await currentLogin
  } })
  const post = h.http.post.bind(h.http)
  let attempts = 0
  h.http.post = async (url, bodyText, headers = {}) => {
    const parsed = new URL(url)
    const body = JSON.parse(bodyText) as Record<string, unknown>
    if (parsed.pathname === '/player/init' && body.deviceId === 'unbound-raw-init' && ++attempts === 1) {
      h.http.calls.push({ method: 'POST', path: parsed.pathname, query: parsed.searchParams, body, headers })
      throw new Error('unbound-init-first-attempt-disconnect')
    }
    return post(url, bodyText, headers)
  }
  const outcome = await h.net.post('/player/init', { deviceId: 'unbound-raw-init' }, { idempotent: true })
  assert.equal(outcome.kind, 'ok', '原始未绑定请求保留既有重试语义')
  assert.equal(await currentLogin, true)
  const calls = h.http.calls.filter(call => call.path === '/player/init'
    && call.body.deviceId === 'unbound-raw-init')
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.body.requestId, calls[1]?.body.requestId)
  assert.notEqual(calls[0]?.body.requestId, undefined)
  assert.equal(h.store.getState().playerId, 'P1')
})


for (const [resourceType, expectedName] of [
  [null, '资源点'], [undefined, '资源点'], ['', '资源点'], ['FUTURE_INTERNAL_RESOURCE', '未知资源'],
] as const) {
  test(`资源名称兼容：采集编成类型${String(resourceType)}使用安全标题并保留派兵请求`, async () => {
    const h = harness()
    await h.root.start('dev-resource-display-fallback', '君')
    h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
    await h.root.refresh('army')
    initializeWorld({ worldSize: 512, chunkSize: 32, maxChunks: 9 }, 0, { x: 16, y: 16 })
    feedViewport({ serverNow: SERVER_NOW, staleChunks: [], exploredChunks: ['0:0'], fogChunks: [],
      chunks: [{ key: '0:0', version: 1, truncated: false, entities: [{
        id: 'resource-internal-fallback', type: 'RESOURCE', x: 17, y: 16, level: null,
        ownerName: null, allianceTag: null, marchStatus: null,
        resourceType: resourceType as string | null, load: null, displayName: null, terrainName: null,
      }] }] })
    try {
      h.root.beginResourceMarchCompose('RESOURCE:resource-internal-fallback')
      assert.equal(h.lastCompose?.targetName, expectedName)
      assert.equal(h.lastCompose?.targetId, 'resource-internal-fallback')
      assert.equal(h.lastCompose?.targetKind, 'RESOURCE')
      assert.doesNotMatch(h.lastCompose?.targetName ?? '', /resource-internal|FUTURE_INTERNAL/)
      assert.equal(h.http.countOf('/world/march'), 0)
      h.root.pickMarchUnit('unit_infantry_t1', 100)
      await h.root.confirmMarch()
      const sent = h.http.calls.filter((call) => call.path === '/world/march')
      assert.equal(sent.length, 1)
      assert.deepEqual([sent[0]?.body.toX, sent[0]?.body.toY, sent[0]?.body.action], [17, 16, 'GATHER'])
      assert.deepEqual(sent[0]?.body.units, [{ unitId: 'unit_infantry_t1', count: 100 }])
    } finally {
      resetWorld()
    }
  })
}

// 背包研究令按服务端 effectKind 处理。研究队列单例，请求始终不带目标。
for (const needsTarget of [false, true]) {
  for (const targetId of [null, 'stale-building-target']) {
    test(`背包研究令：needsTarget=${needsTarget}、targetId=${targetId} 均直接发送空目标并刷新研究产出`, async () => {
      const h = harness()
      h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
      await h.root.start('dev-bag-research', '君')
      const paths = ['/bag/list', '/city/list', '/army/list', '/tech/list', '/resource/detail', '/social/reddot']
      const reads = paths.map(route => h.http.countOf(route))
      assert.equal(h.http.countOf('/tech/list'), 0, '没有打开研究页也能从背包使用研究令')

      await h.root.useItem('item_speedup_research_1h', needsTarget, targetId)

      const calls = h.http.calls.filter(call => call.path === '/item/use')
      assert.equal(calls.length, 1, '旧 needsTarget 也不能把研究令送入建造训练选择器')
      assert.equal(calls[0]?.body.itemId, 'item_speedup_research_1h')
      assert.equal(calls[0]?.body.count, 1)
      assert.equal(calls[0]?.body.targetId, null, '服务端研究加速契约要求空目标')
      assert.ok(typeof calls[0]?.body.requestId === 'string' && calls[0].body.requestId.length > 0)
      assert.deepEqual(h.speedupOptions, [])
      assert.deepEqual(paths.map(route => h.http.countOf(route)), reads.map(count => count + 1))
      assert.deepEqual(h.techReveals, [false], '背包后台回读科技不能打开研究面板')
    })
  }
}

test('背包研究令：服务端拒绝空研究队列时显示原因且不按成功刷新', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
  await h.root.start('dev-bag-research-empty', '君')
  const before = h.http.calls.length
  h.http.bizFailNext = { code: 9999, msg: '当前没有正在研究的项目', detail: '当前没有正在研究的项目' }

  await h.root.useItem('item_speedup_research_1h', true, 'stale-building-target')

  assert.equal(h.http.calls.length, before + 1, '业务失败只保留本次写请求')
  assert.equal(h.http.calls.at(-1)?.path, '/item/use')
  assert.equal(h.http.calls.at(-1)?.body.targetId, null)
  assert.deepEqual(h.speedupOptions, [])
  assert.ok(h.errors.some(error => /当前没有正在研究的项目/.test(error[1])))
})

test('背包资源道具：使用成功后回读资源明细', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', { items: [{
    itemId: 'item_wood_test', name: '木材箱', type: 'RESOURCE', rarity: 'R',
    count: 2, stackMax: 99, sortKey: 1, effectKind: 'GRANT_RESOURCE', effectTarget: 'WOOD',
  }], capacityUsed: 1, capacityMax: 100 })
  await h.root.start('dev-bag-resource', '君')
  const reads = h.http.countOf('/resource/detail')

  await h.root.useItem('item_wood_test', false)

  const calls = h.http.calls.filter(call => call.path === '/item/use')
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.body.targetId, null)
  assert.equal(h.http.countOf('/resource/detail'), reads + 1, '到账必须更新资源面板')
})

for (const entry of [
  { itemId: 'item_speedup_build_1h', targetId: 'b1', route: '/city/list', response: upgradingCity },
  { itemId: 'item_speedup_train_1h', targetId: 'unit_infantry_t1', route: '/army/list', response: TRAINING_FOR_SPEEDUP },
]) {
  test(`背包建造训练令：${entry.itemId} 保留真实目标选择后再发送`, async () => {
    const h = harness()
    h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
    h.http.overrides.set(entry.route, entry.response)
    await h.root.start('dev-bag-targeted', '君')

    await h.root.useItem(entry.itemId, true)

    assert.equal(h.http.countOf('/item/use'), 0)
    assert.deepEqual(h.speedupOptions.map(option => option.targetId), [entry.targetId])
    h.pickSpeedup(entry.targetId)
    await new Promise(resolve => setTimeout(resolve, 0))
    const calls = h.http.calls.filter(call => call.path === '/item/use')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.body.itemId, entry.itemId)
    assert.equal(calls[0]?.body.targetId, entry.targetId)
  })
}

for (const nextPlayer of ['B', 'A']) {
  test('B25 战报退避重登后原请求不得再次发出 ' + nextPlayer, async t => {
    t.mock.method(Date, 'now', () => 1_000)
    let responseLost = false
    let resumed = false
    const h = harness({ delay: async () => {
      if (!responseLost || resumed) return
      resumed = true
      assert.equal(await offlineLogin(h, nextPlayer, nextPlayer === 'A' ? SERVER_NOW - 1 : null, []), true)
    } })
    const get = h.http.get.bind(h.http)
    h.http.get = async (url, headers) => {
      const response = await get(url, headers)
      if (!responseLost && new URL(url).pathname === '/battle/reports') {
        responseLost = true
        throw new Error('战报响应丢失')
      }
      return response
    }
    const obsolete = await offlineLogin(h, 'A', SERVER_NOW - 3_600_000, ['old'], 731)
    assert.equal(resumed, true)
    assert.equal(obsolete, false)
    assert.equal(h.root.playerId, nextPlayer)
    assert.equal(h.store.getState().playerId, nextPlayer)
    assert.equal(h.events.some(e => e.name === 'offline_report'), false)
    assert.equal(h.lastOfflineReport, null)
    assert.deepEqual(h.errors, [])
    const reads = h.http.calls.filter(c => c.path === '/battle/reports')
    assert.deepEqual(reads.map(c => c.headers['X-Player-Id']), ['A'])
  })
}

test('B25 原会话战报首次丢响应，仍能退避重试并交付一次', async t => {
  t.mock.method(Date, 'now', () => 1_000)
  const h = harness()
  const get = h.http.get.bind(h.http)
  h.http.get = async (url, headers) => {
    const response = await get(url, headers)
    if (new URL(url).pathname === '/battle/reports' && h.http.countOf('/battle/reports') === 1) {
      throw new Error('战报响应丢失')
    }
    return response
  }
  assert.equal(await offlineLogin(h, 'A', SERVER_NOW - 3_600_000, ['mine'], 731), true)
  const reads = h.http.calls.filter(c => c.path === '/battle/reports')
  assert.deepEqual(reads.map(c => c.headers['X-Player-Id']), ['A', 'A'])
  assert.equal(h.events.filter(e => e.name === 'offline_report').length, 1)
  assert.deepEqual(h.errors, [])
})

for (const delta of [-1, 0, 1, 599, 600]) {
  test('B25/B16 城市预拉和两次冷启 ' + delta, async t => {
    let clock = 1_000
    t.mock.method(Date, 'now', () => clock)
    const history = buildingStore()
    const finished = SERVER_NOW + delta
    const building = completedBuilding('wood', 2, finished)
    const amounts: number[] = []
    const seen: Array<Array<string | undefined>> = []
    for (let index = 0; index < 3; index++) {
      const h = harness({ history })
      const now = SERVER_NOW + index * 3_600_000
      h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as Record<string, unknown>,
        serverNow: now, playerId: 'A', isNewPlayer: false,
        offlineReport: { previousLoginAt: now - 3_600_000, minIdleMinutes: 10, minItems: 1 } })
      h.http.overrides.set('/city/list', { ...cityWith(building), resources: {}, serverNow: now + 600 })
      h.http.overrides.set('/battle/reports', { reports: [], serverNow: now + 600 })
      h.http.overrides.set('/social/summary', { ...ROUTES['/social/summary'] as Record<string, unknown>, events: [] })
      const release = h.http.hold('/city/list')
      const start = h.root.start('A', '甲')
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(h.http.countOf('/city/list'), 1)
      clock += 600
      release()
      assert.equal(await start, true)
      await h.root.refresh('city')
      amounts.push(buildingEvents(h).length)
      seen.push(h.lastOfflineReport?.items.flatMap(item => item.sourceIds) ?? [])
      assert.deepEqual(h.errors, [])
    }
    assert.deepEqual(amounts, [1, 0, 0])
    const ids = ['wood:' + finished]
    assert.deepEqual(seen, delta > 0 ? [[], ids, []] : [ids, [], []])
  })
}

function levelSnapshot(claimed: boolean) {
  return {
    mainLevel: 3, claimableCount: claimed ? 0 : 1, serverNow: SERVER_NOW + (claimed ? 1 : 0),
    rows: [{ level: 3, name: '主城三级', locked: false, claimed, claimable: !claimed,
      rewards: [{ type: 'RESOURCE', id: 'GOLD', count: 7, name: '金币' }] }],
  }
}

async function levelSetup(h: ReturnType<typeof harness>) {
  const snapshots: [boolean, string | null][] = []
  h.targets.levelReward = data => snapshots.push([data.source.rows[0]!.claimed, data.notice ?? null])
  h.http.overrides.set('/level-reward/list', levelSnapshot(false))
  h.http.overrides.set('/level-reward/claim', {
    level: 3, rewards: levelSnapshot(false).rows[0]!.rewards, claimableCount: 0, serverNow: SERVER_NOW,
  })
  assert.equal(await h.root.start('lvl-first', '甲'), true)
  await h.root.refresh('levelReward')
  assert.deepEqual(snapshots, [[false, null]])
  snapshots.length = 0
  return snapshots
}

async function levelSwitch(h: ReturnType<typeof harness>) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'lvl-second' })
  assert.equal(await h.root.start('lvl-second', '乙'), true)
}

test('等级奖励并发：领取成功后旧列表不能恢复领取资格', async () => {
  const h = harness()
  const snapshots = await levelSetup(h)
  h.http.queueResponses('/level-reward/list', levelSnapshot(false), levelSnapshot(true))
  const release = h.http.hold('/level-reward/list')
  const pending = h.root.refresh('levelReward')
  await h.root.claimLevelReward(3)
  release()
  await pending
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0]![0], true)
  assert.match(snapshots[0]![1]!, /已领取.*金币.*7/)
  await h.root.claimLevelReward(3)
  assert.equal(h.http.calls.filter(c => c.path === '/level-reward/claim').length, 1)
})

test('等级奖励换号：未拉乙的列表不能沿用甲的领取资格', async () => {
  const h = harness()
  const snapshots = await levelSetup(h)
  await levelSwitch(h)
  await h.root.claimLevelReward(3)
  assert.equal(h.http.calls.some(c => c.path === '/level-reward/claim'), false)
  assert.deepEqual(snapshots, [])
  await h.root.refresh('levelReward')
  await h.root.claimLevelReward(3)
  assert.equal(h.http.calls.filter(c => c.path === '/level-reward/claim').length, 1)
})

test('等级奖励换号：新账号拉回列表不展示上个账号的到账提示', async () => {
  const h = harness()
  const snapshots = await levelSetup(h)
  h.http.overrides.set('/level-reward/list', levelSnapshot(true))
  await h.root.claimLevelReward(3)
  assert.match(snapshots[0]![1]!, /已领取/)
  await levelSwitch(h)
  h.http.overrides.set('/level-reward/list', levelSnapshot(false))
  await h.root.refresh('levelReward')
  assert.deepEqual(snapshots[1], [false, null])
})

for (const path of ['/level-reward/list', '/level-reward/claim'] as const) {
  test('等级奖励换号：晚到应答不报错不补拉 ' + path, async () => {
    const h = harness()
    const snapshots = await levelSetup(h)
    const release = h.http.hold(path)
    const pending = path.endsWith('/claim') ? h.root.claimLevelReward(3) : h.root.refresh('levelReward')
    await levelSwitch(h)
    const count = h.http.calls.length
    release()
    await pending
    assert.deepEqual(h.http.calls.slice(count).map(c => c.path), [])
    assert.deepEqual(snapshots, [])
    assert.deepEqual(h.errors, [])
  })

  test('等级奖励换号：503 退避期间登录不以新身份重投 ' + path, async () => {
    let release!: () => void
    let entered!: () => void
    const paused = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const h = harness({ delay: async () => { entered(); await gate } })
    const snapshots = await levelSetup(h)
    const get = h.http.get.bind(h.http)
    const post = h.http.post.bind(h.http)
    let attempts = 0
    const interrupt = (url: string) => new URL(url).pathname === path && ++attempts === 1
    h.http.get = async (url, headers) => interrupt(url) ? { status: 503, bodyText: '' } : get(url, headers)
    h.http.post = async (url, body, headers) => interrupt(url) ? { status: 503, bodyText: '' } : post(url, body, headers)
    const pending = path.endsWith('/claim') ? h.root.claimLevelReward(3) : h.root.refresh('levelReward')
    await paused
    await levelSwitch(h)
    release()
    await pending
    assert.equal(attempts, 1)
    assert.deepEqual(h.errors, [])
    assert.deepEqual(snapshots, [])
  })
}

test('等级奖励弱网：丢包后同键遇重复请求，按服务端状态核对四处且不编造成功回执', async () => {
  const h = harness()
  const snapshots = await levelSetup(h)
  h.attached.length = 0
  const post = h.http.post.bind(h.http)
  const bodies: string[] = []
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname === '/level-reward/claim') {
      bodies.push(body)
      if (bodies.length === 1) throw new Error('连接中断')
    }
    return post(url, body, headers)
  }
  h.http.bizFailNext = { code: 1002, msg: '重复请求', detail: null }
  h.http.overrides.set('/level-reward/list', levelSnapshot(true))
  await h.root.claimLevelReward(3)
  assert.equal(bodies.length, 2)
  assert.ok(JSON.parse(bodies[0]!).requestId)
  assert.equal(bodies[0], bodies[1])
  assert.deepEqual(h.errors.map(([key]) => key), ['levelReward'])
  assert.deepEqual(snapshots, [[true, null]])
  assert.deepEqual(h.attached, ['bag', 'resources', 'reddot'])
})

function inventoryForPick(itemId: string) {
  return { items: [{ itemId, name: '合成经验书', type: 'MATERIAL', rarity: 'R', obtainFrom: '测试',
    count: 4, stackMax: 99, sortKey: 7, effectKind: 'GRANT_HERO_EXP' }] }
}

async function bagRelogin(h: ReturnType<typeof harness>): Promise<void> {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: 'pack-next' })
  assert.equal(await h.root.start('pack-next', '乙'), true)
}

test('背包并发：旧成功不得覆盖新库存或升级弹层候选', async () => {
  const h = harness()
  await h.root.start('pack-first', '甲')
  const attached: string[] = []
  h.targets.bag = r => attached.push(r.items[0]!.itemId)
  h.http.queueResponses('/bag/list', inventoryForPick('former'), inventoryForPick('recent'))
  const release = h.http.hold('/bag/list')
  const early = h.root.refresh('bag')
  await h.root.refresh('bag')
  release()
  await early
  const before = h.http.countOf('/bag/list')
  await h.root.openExpPick('synthetic')
  assert.equal(h.http.countOf('/bag/list'), before)
  assert.deepEqual(h.lastExpPick?.view.rows.map(r => r.itemId), ['recent'])
  assert.deepEqual(attached, ['recent'])
})

test('背包并发：旧拒绝不报告，当前拒绝仍报告', async () => {
  const h = harness()
  await h.root.start('pack-first', '甲')
  const release = h.http.hold('/bag/list')
  const early = h.root.refresh('bag')
  await h.root.refresh('bag')
  h.http.failPaths.add('/bag/list')
  release()
  await early
  assert.equal(h.errors.length, 0)
  await h.root.refresh('bag')
  assert.deepEqual(h.errors.map(([key]) => key), ['bag'])
})

test('背包换号：首屏背包失败后打开升级弹层必须重新读取乙的库存', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', inventoryForPick('old-book'))
  await h.root.start('pack-first', '甲')
  h.http.failPaths.add('/bag/list')
  await bagRelogin(h)
  assert.deepEqual(h.errors.map(([key]) => key), ['bag'])
  h.http.failPaths.delete('/bag/list')
  h.http.overrides.set('/bag/list', inventoryForPick('new-book'))
  const before = h.http.countOf('/bag/list')
  await h.root.openExpPick('synthetic')
  assert.deepEqual(h.lastExpPick?.view.rows.map(r => r.itemId), ['new-book'])
  assert.equal(h.http.countOf('/bag/list'), before + 1)
})

test('背包换号：同款书不能沿用前一账号已选数量发升级', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', inventoryForPick('shared-book'))
  await h.root.start('pack-first', '甲')
  await h.root.openExpPick('synthetic')
  h.root.bumpExpPick('shared-book', 2)
  assert.equal(h.lastExpPick?.view.totalPicked, 2)
  await bagRelogin(h)
  await h.root.confirmExpPick()
  assert.equal(h.http.countOf('/hero/levelUp'), 0)
  await h.root.openExpPick('synthetic')
  h.root.bumpExpPick('shared-book', 1)
  await h.root.confirmExpPick()
  assert.equal(h.http.countOf('/hero/levelUp'), 1)
})

test('背包换号：补读期间切号不再代前任打开升级弹层或提示失效', async () => {
  const h = harness()
  h.http.failPaths.add('/bag/list')
  await h.root.start('pack-first', '甲')
  h.http.failPaths.delete('/bag/list')
  const before = h.errors.length
  const release = h.http.hold('/bag/list')
  const pending = h.root.openExpPick('previous-hero')
  await bagRelogin(h)
  release()
  await pending
  assert.equal(h.lastExpPick, null)
  assert.equal(h.errors.length, before)
})

for (const fault of ['disconnect', '503']) {
  test('背包换号：退避时切号只允许新号首屏读取 ' + fault, async () => {
    let release!: () => void
    let entered!: () => void
    const paused = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    const h = harness({ delay: async () => { entered(); await gate } })
    await h.root.start('pack-first', '甲')
    const get = h.http.get.bind(h.http)
    let reads = 0
    h.http.get = async (url, headers) => {
      if (new URL(url).pathname === '/bag/list' && ++reads === 1) {
        if (fault === 'disconnect') throw new Error('连接中断')
        return { status: 503, bodyText: '' }
      }
      return get(url, headers)
    }
    const pending = h.root.refresh('bag')
    await paused
    await bagRelogin(h)
    release()
    await pending
    assert.equal(reads, 2)
    assert.deepEqual(h.errors, [])
  })
}

test('背包弱网：同号 503 后重试成功，升级弹层使用新候选且不另读', async () => {
  const signalKinds: string[] = []
  const h = harness({ notifyNetwork: s => {
    if (s.path === '/bag/list') signalKinds.push(s.kind)
  } })
  await h.root.start('pack-first', '甲')
  signalKinds.length = 0
  h.http.overrides.set('/bag/list', inventoryForPick('after-retry'))
  const get = h.http.get.bind(h.http)
  let reads = 0
  h.http.get = async (url, headers) => new URL(url).pathname === '/bag/list' && ++reads === 1
    ? { status: 503, bodyText: '' } : get(url, headers)
  await h.root.refresh('bag')
  await h.root.openExpPick('synthetic')
  assert.equal(reads, 2)
  assert.deepEqual(signalKinds, ['retry', 'recovered'])
  assert.deepEqual(h.lastExpPick?.view.rows.map(r => r.itemId), ['after-retry'])
  assert.deepEqual(h.errors, [])
})

// 同款道具和武将在登录前后均存在，验证选择归属，避免依靠缺行碰巧拦下请求。
test('背包联动：同号逐件增减保留其他行，确认只带仍持有的数量', async () => {
  const h = harness()
  const items = ['volume-left', 'volume-right'].flatMap(id => inventoryForPick(id).items)
  h.http.overrides.set('/bag/list', { items })
  await h.root.start('pack-first', '甲')
  await h.root.openExpPick('reader')
  h.root.bumpExpPick('volume-left', 1)
  h.root.bumpExpPick('volume-left', 1)
  h.root.bumpExpPick('volume-right', 3)
  h.root.bumpExpPick('volume-right', -1)
  assert.deepEqual(h.lastExpPick?.view.rows.map(row => row.picked), [2, 2])
  h.http.overrides.set('/bag/list', { items: [{ ...items[0], count: 1 }] })
  await h.root.refresh('bag')
  assert.deepEqual(h.lastExpPick?.view.rows.map(row => row.picked), [1])
  await h.root.confirmExpPick()
  assert.deepEqual(h.http.calls.find(c => c.path === '/hero/levelUp')?.body.expItems,
    [{ itemId: 'volume-left', count: 1 }])
})

test('背包联动：换号清掉觉醒和技能选择，不能确认前一账号的道具', async () => {
  const h = harness()
  h.http.overrides.set('/hero/list', { heroes: [{ heroId: 'learner', name: '习武者',
    awaken: 0, maxAwaken: 3, mainSkillLevel: 1, subSkillLevel: 1, maxSkillLevel: 8 }], lineups: [] })
  h.http.overrides.set('/bag/list', { items: [
    ...(awakenBag().items as object[]), ...(skillBag().items as object[]),
  ] })
  await h.root.start('pack-first', '甲')
  await h.root.openAwakenPick('learner')
  h.root.pickAwakenItem('item_hero_awaken_1')
  await h.root.openSkillPick('learner')
  h.root.pickSkillItem('item_hero_skillbook_main')
  assert.ok(h.lastAwakenPick?.view.canSend && h.lastSkillPick?.view.canSend)
  await bagRelogin(h)
  await h.root.confirmAwakenPick()
  await h.root.confirmSkillPick()
  assert.deepEqual(['/hero/awaken', '/hero/skillUp'].map(path => h.http.countOf(path)), [0, 0])
})

test('背包联动：旧开箱回调在同物品换号后失效', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', { items: [{ ...inventoryForPick('sealed').items[0],
    type: 'CHEST', batchCap: 3 }] })
  await h.root.start('pack-first', '甲')
  await h.root.useItem('sealed', false)
  assert.ok(h.chestOptions.length > 0)
  await bagRelogin(h)
  h.pickChest('all')
  assert.equal(h.http.countOf('/item/openBatch'), 0)
})

for (const refused of [false, true]) {
  test('背包联动：旧升级回执不刷新新号或提示错误 ' + (refused ? '拒绝' : '成功'), async () => {
    const h = harness()
    h.http.overrides.set('/bag/list', inventoryForPick('volume'))
    await h.root.start('pack-first', '甲')
    await h.root.openExpPick('reader')
    h.root.bumpExpPick('volume', 1)
    const release = h.http.hold('/hero/levelUp')
    const pending = h.root.confirmExpPick()
    assert.equal(h.http.countOf('/hero/levelUp'), 1)
    await bagRelogin(h)
    const before = h.http.calls.length
    if (refused) h.http.failPaths.add('/hero/levelUp')
    release()
    await pending
    assert.deepEqual(h.http.calls.slice(before).map(c => c.path), [])
    assert.deepEqual(h.errors, [])
  })
}

for (const switchPlayer of [true, false]) {
  test('背包联动：升级写入遇 503 ' + (switchPlayer ? '换号停止退避' : '同号同键重试回读'), async () => {
    let resume!: () => void
    let entered!: () => void
    const paused = new Promise<void>(resolve => { entered = resolve })
    const gate = new Promise<void>(resolve => { resume = resolve })
    const h = harness({ delay: async () => { entered(); await gate } })
    h.http.overrides.set('/bag/list', inventoryForPick('volume'))
    await h.root.start('pack-first', '甲')
    await h.root.openExpPick('reader')
    h.root.bumpExpPick('volume', 1)
    const post = h.http.post.bind(h.http)
    const bodies: string[] = []
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname === '/hero/levelUp' && bodies.push(body) === 1) {
        return { status: 503, bodyText: '' }
      }
      return post(url, body, headers)
    }
    const pending = h.root.confirmExpPick()
    await paused
    if (switchPlayer) await bagRelogin(h)
    const before = h.http.calls.length
    resume()
    await pending
    assert.ok(JSON.parse(bodies[0]!).requestId)
    assert.deepEqual(bodies, switchPlayer ? [bodies[0]] : [bodies[0], bodies[0]])
    assert.deepEqual(h.http.calls.slice(before).map(c => c.path),
      switchPlayer ? [] : ['/hero/levelUp', '/hero/list', '/bag/list'])
    assert.deepEqual(h.errors, [])
  })
}


for (const treatment of [true, false]) {
  test('背包联动：换号后旧训练令回调失效 ' + (treatment ? '治疗' : '练兵'), async () => {
    const h = harness()
    h.http.overrides.set('/army/list', { ...TRAINING_FOR_SPEEDUP, hospital: { treating: true } })
    h.http.overrides.set('/bag/list', BAG_FOR_TRAIN_SPEEDUP)
    await h.root.start('pack-first', '甲')
    const choose = async () => {
      if (treatment) h.root.requestTreatSpeedUp()
      else await h.root.speedUpTraining('unit_infantry_t1')
    }
    await choose()
    const id = h.armySpeedupOptions[0]?.itemId
    assert.ok(id)
    await bagRelogin(h)
    const path = treatment ? '/army/treatSpeedUp' : '/army/speedUp'
    h.pickArmySpeedup(id)
    assert.equal(h.http.countOf(path), 0)
    await choose()
    h.pickArmySpeedup(id)
    assert.equal(h.http.countOf(path), 1)
  })
}

test('背包联动：登录起点清屏，登录未完成期间拒绝旧选择和读库存', async () => {
  const h = harness()
  h.http.overrides.set('/bag/list', inventoryForPick('held'))
  await h.root.start('pack-first', '甲')
  await h.root.openExpPick('reader')
  h.root.bumpExpPick('held', 2)
  let resets = 0
  h.targets.bagReset = () => { resets++ }
  const release = h.http.hold('/player/init')
  const pending = bagRelogin(h)
  assert.equal(resets, 1)
  const count = h.http.calls.length
  await h.root.confirmExpPick()
  await h.root.refresh('bag')
  await h.root.openExpPick('reader')
  assert.equal(h.http.calls.length, count)
  release()
  await pending
  assert.equal(resets, 1)
})

test('背包联动：取消补读后不再打开弹层，下次主动打开沿用当前库存', async () => {
  const h = harness()
  h.http.failPaths.add('/bag/list')
  await h.root.start('pack-first', '甲')
  h.http.failPaths.delete('/bag/list')
  h.http.overrides.set('/bag/list', inventoryForPick('arrived'))
  const release = h.http.hold('/bag/list')
  const opening = h.root.openExpPick('reader')
  h.root.cancelExpPick()
  release()
  await opening
  assert.equal(h.lastExpPick, null)
  const count = h.http.countOf('/bag/list')
  await h.root.openExpPick('reader')
  const view = (h as ReturnType<typeof harness>).lastExpPick?.view
  assert.deepEqual(view?.rows.map(row => row.itemId), ['arrived'])
  assert.equal(h.http.countOf('/bag/list'), count)
})

// 抽取走真实 GameApi、退避和会话切换，只有传输是合成的。每个场景独立生成玩家和卡池。
function recruitPools(id: string, name = '新池') {
  const row = { name, poolType: 'STANDARD', costCount: 7, lifetimeLimit: 0, lifetimeDraws: 0 }
  return { serverNow: SERVER_NOW, pools: [
    { ...row, poolId: id, costItemId: null, costItemName: null, costResource: 'GOLD' },
    { ...row, poolId: id + '-ticket', name: '招募券池', costItemId: id, costItemName: '招募券', costResource: null },
  ] }
}

function recruitGold(current: number) {
  return { resources: [{ type: 'GOLD', current, protectedAmount: 0, cap: 999,
    perHour: 0, full: false, breakdown: [], lastSettle: 0 }], serverNow: SERVER_NOW }
}

async function recruitSession(h: Harness, id: string) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: id })
  h.http.overrides.set('/gacha/pools', recruitPools(id))
  h.http.overrides.set('/resource/detail', recruitGold(11))
  h.http.overrides.set('/bag/list', { items: [{ ...inventoryForPick(id).items[0], count: 9 }] })
  h.http.overrides.set('/gacha/draw', {
    results: [{ heroId: id, name: '合成武将', rarity: 'R', isNew: true, isPity: false, fragments: 0 }],
    ssrPityCounter: 1, srPityCounter: 1, fragmentsAwarded: 0, costItemId: null, costCount: 7,
    seed: 13, serverNow: SERVER_NOW, costResource: 'GOLD',
  })
  assert.equal(await h.root.start(id, '合成测试'), true)
  await h.root.openGacha()
}

const recruitReads = ['/hero/list', '/bag/list', '/resource/detail', '/social/reddot', '/gacha/pools']

for (const fail of [false, true]) {
  test('招募会话：乱序卡池只交付最新读取，旧失败 ' + fail, async () => {
    const h = harness()
    const id = randomUUID()
    await recruitSession(h, id)
    h.http.queueResponses('/gacha/pools', recruitPools(id, '旧池'), recruitPools(id, '当前池'))
    const release = h.http.hold('/gacha/pools')
    const old = h.root.refresh('gacha')
    await h.root.refresh('gacha')
    if (fail) h.http.failPaths.add('/gacha/pools')
    release()
    await old
    assert.equal(h.lastGacha?.selected?.name, '当前池')
    assert.deepEqual(h.errors, [])
  })

  for (const path of ['/gacha/pools', '/gacha/draw']) {
    test('招募会话：切号后丢弃迟到回执 ' + path + ' 失败 ' + fail, async () => {
      const h = harness()
      const id = randomUUID()
      await recruitSession(h, id)
      h.http.queueResponses('/gacha/pools', recruitPools(id))
      const release = h.http.hold(path)
      const pending = path === '/gacha/draw' ? h.root.drawGacha(1) : h.root.refresh('gacha')
      const next = randomUUID()
      h.http.queueResponses('/gacha/pools', recruitPools(next))
      await recruitSession(h, next)
      await h.root.refresh('gacha')
      const before = h.http.calls.length
      if (fail) h.http.failPaths.add(path)
      release()
      await pending
      assert.deepEqual(h.http.calls.slice(before), [])
      assert.deepEqual(h.errors, [])
      assert.equal(h.lastGacha?.selectedPoolId, next)
      assert.equal(h.lastGacha?.resultTexts, null)
      assert.equal(h.lastGacha?.notice, null)
    })
  }
}

test('招募会话：同键池换号重读并撤销选择、结果和拒绝提示', async () => {
  const h = harness()
  const id = randomUUID()
  await recruitSession(h, id)
  h.root.selectGachaPool(id + '-ticket')
  await h.root.drawGacha(1)
  await h.root.drawGacha(10)
  assert.ok(h.lastGacha?.resultTexts)
  assert.ok(h.lastGacha?.notice)
  const before = h.http.countOf('/gacha/pools')
  const next = randomUUID()
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: next })
  await h.root.start(next, '合成乙')
  await h.root.openGacha()
  assert.equal(h.http.countOf('/gacha/pools'), before + 1)
  assert.equal(h.lastGacha?.selectedPoolId, id)
  assert.equal(h.lastGacha?.notice, null)
  assert.equal(h.lastGacha?.resultTexts, null)
})

for (const change of [false, true]) {
  for (const path of ['/gacha/pools', '/gacha/draw']) {
    test('招募会话：503 退避 ' + path + ' 切号 ' + change, async () => {
      let entered!: () => void
      let released!: () => void
      const wait = new Promise<void>(r => { entered = r })
      const gate = new Promise<void>(r => { released = r })
      const h = harness({ delay: async () => { entered(); await gate } })
      await recruitSession(h, randomUUID())
      const post = h.http.post.bind(h.http)
      const get = h.http.get.bind(h.http)
      const attempts: string[] = []
      h.http.post = async (url, body, headers) => {
        if (new URL(url).pathname === path && attempts.push(body) === 1) return { status: 503, bodyText: '' }
        return post(url, body, headers)
      }
      h.http.get = async (url, headers) => {
        if (new URL(url).pathname === path && attempts.push(url) === 1) return { status: 503, bodyText: '' }
        return get(url, headers)
      }
      const pending = path === '/gacha/draw' ? h.root.drawGacha(1) : h.root.refresh('gacha')
      await wait
      if (change) {
        const next = randomUUID()
        h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: next })
        await h.root.start(next, '合成乙')
      }
      released()
      await pending
      if (path === '/gacha/draw') assert.ok(JSON.parse(attempts[0]!).requestId)
      assert.deepEqual(attempts, change ? [attempts[0]] : [attempts[0], attempts[0]])
      assert.deepEqual(h.errors, [])
      assert.equal(h.http.countOf('/gacha/draw'), !change && path === '/gacha/draw' ? 1 : 0)
    })
  }
}

for (const kind of ['断连', '重复']) {
  test('招募会话：' + kind + ' 不换键重投，清旧结果并核对余额与卡池', async () => {
    const h = harness()
    await recruitSession(h, randomUUID())
    await h.root.drawGacha(1)
    assert.ok(h.lastGacha?.resultTexts)
    const post = h.http.post.bind(h.http)
    const keys: string[] = []
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname === '/gacha/draw') {
        keys.push(JSON.parse(body).requestId)
        if (kind === '断连') throw new Error('synthetic disconnect')
        h.http.bizFailNext = { code: 1002, msg: '请求重复', detail: 'requestId=' + keys[0] }
      }
      return post(url, body, headers)
    }
    h.http.overrides.set('/resource/detail', recruitGold(4))
    const start = h.http.calls.length
    await h.root.drawGacha(1)
    assert.ok(keys[0])
    assert.equal(new Set(keys).size, 1)
    assert.equal(keys.length, kind === '断连' ? 3 : 1)
    assert.deepEqual(h.http.calls.slice(start).filter(c => c.path !== '/gacha/draw').map(c => c.path), recruitReads)
    assert.equal(h.lastGacha?.balanceText, '4 金币')
    assert.equal(h.lastGacha?.resultTexts, null)
    assert.match(h.lastGacha?.notice ?? '', /未确认/)
    assert.ok(!JSON.stringify([h.lastGacha, h.errors]).includes(keys[0]))
  })
}

for (const path of ['/resource/detail', '/bag/list', '/gacha/pools']) {
  test('招募会话：抽后补读失败不得沿用旧额度 ' + path, async () => {
    const h = harness()
    const id = randomUUID()
    await recruitSession(h, id)
    if (path === '/bag/list') h.root.selectGachaPool(id + '-ticket')
    h.http.failPaths.add(path)
    await h.root.drawGacha(1)
    await h.root.drawGacha(1)
    assert.equal(h.http.countOf('/gacha/draw'), 1)
    assert.ok(h.lastGacha?.resultTexts)
    assert.ok(!h.lastGacha?.selected?.canDrawOnce)
    h.http.failPaths.delete(path)
    await h.root.openGacha()
    assert.equal(h.lastGacha?.selected?.canDrawOnce, true)
  })
}

test('招募会话：抽取期间连按只提交一次，余额刷新后才恢复按钮', async () => {
  const h = harness()
  await recruitSession(h, randomUUID())
  const release = h.http.hold('/gacha/draw')
  const pending = h.root.drawGacha(1)
  const again = h.root.drawGacha(1)
  h.http.overrides.set('/resource/detail', recruitGold(4))
  release()
  await Promise.all([pending, again])
  assert.equal(h.http.countOf('/gacha/draw'), 1)
  assert.equal(h.events.filter(e => e.name === 'gacha_draw').length, 1)
  assert.equal(h.lastGacha?.balanceText, '4 金币')
  assert.equal(h.lastGacha?.selected?.canDrawOnce, false)
})

const probabilityPath = '/gacha/probability'

function probabilityReply(poolId: string, disclosureText = '本次公示\n原文  ') {
  return {
    ...recruitPools(poolId).pools[0], disclosureText, items: [], serverNow: SERVER_NOW,
    tierRates: ['SSR', 'SR', 'R', 'N'].map(rarity => ({ rarity, rateFixed: 2500 })),
    pityRule: { ssrPity: 31, srPity: 9 },
  }
}

for (const action of ['同池重开', '换池', '换回原池', '刷新替换默认池', '换号同池']) {
  for (const failure of [false, true]) {
    test('招募公示：' + action + ' 丢弃旧' + (failure ? '错误' : '成功'), async () => {
      const h = harness()
      const id = randomUUID()
      await recruitSession(h, id)
      const other = id + '-ticket'
      h.http.queueResponses(probabilityPath, probabilityReply(id, '旧文'))
      const release = h.http.hold(probabilityPath)
      const old = h.root.openGachaProbability()
      let selected: string = id
      if (action === '换号同池') {
        const next = randomUUID()
        h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId: next })
        assert.equal(await h.root.start(next, '新账号'), true)
        await h.root.openGacha()
      } else if (action === '刷新替换默认池') {
        selected = randomUUID()
        h.http.overrides.set('/gacha/pools', recruitPools(selected))
        await h.root.refresh('gacha')
      } else if (action === '换池' || action === '换回原池') {
        h.root.selectGachaPool(other)
        if (action === '换回原池') h.root.selectGachaPool(id)
        else selected = other
      }
      assert.equal(h.lastGacha?.selectedPoolId, selected)
      const reopen = action === '同池重开' || action === '换号同池'
      if (reopen) {
        h.http.overrides.set(probabilityPath, probabilityReply(selected))
        await h.root.openGachaProbability()
      }
      if (failure) h.http.failPaths.add(probabilityPath)
      release()
      await old
      assert.deepEqual(h.disclosures.map(d => [d.poolId, d.disclosureText]),
        reopen ? [[selected, '本次公示\n原文  ']] : [])
      assert.deepEqual(h.errors, [])
      assert.equal(h.http.countOf(probabilityPath), reopen ? 2 : 1)
    })
  }
}

for (const change of [false, true]) {
  for (const path of [probabilityPath, historyPath]) {
    test('招募公示：503 退避 ' + path + (change ? ' 换号停止' : ' 同号恢复'), async () => {
      let pause!: () => void
      let resume!: () => void
      const paused = new Promise<void>(r => { pause = r })
      const gate = new Promise<void>(r => { resume = r })
      const h = harness({ delay: async () => { pause(); await gate } })
      const id = randomUUID()
      await recruitSession(h, id)
      h.http.overrides.set(probabilityPath, probabilityReply(id))
      h.http.overrides.set(historyPath, { ...historyFixture(0), records: [
        { time: SERVER_NOW, poolId: id, heroId: randomUUID(), isPity: false },
      ] })
      const attempts: string[] = []
      const get = h.http.get.bind(h.http)
      h.http.get = async (url, headers) => {
        if (new URL(url).pathname === path && attempts.push(url) === 1) return { status: 503, bodyText: '' }
        return get(url, headers)
      }
      const pending = path === probabilityPath ? h.root.openGachaProbability() : h.root.openGachaHistory()
      await paused
      if (change) await recruitSession(h, randomUUID())
      resume()
      await pending
      assert.equal(attempts.length, change ? 1 : 2)
      if (!change) assert.equal(attempts[1], attempts[0])
      if (path === probabilityPath) assert.equal(new URL(attempts[0]!).searchParams.get('poolId'), id)
      assert.deepEqual(h.disclosures.map(d => d.poolId), !change && path === probabilityPath ? [id] : [])
      assert.deepEqual(h.historyViews.map(v => v.total), !change && path === historyPath ? [1] : [])
      assert.deepEqual(h.errors, [])
    })
  }
}

for (const invalid of ['池不符', '公示损坏']) {
  test('招募公示：' + invalid + ' 不能展示或向玩家暴露标识，允许重新查', async () => {
    const h = harness()
    const id = randomUUID()
    await recruitSession(h, id)
    const wrong = randomUUID()
    h.http.queueResponses(probabilityPath, invalid === '池不符' ? probabilityReply(wrong)
      : probabilityReply(id, '   '), probabilityReply(id))
    await h.root.openGachaProbability()
    assert.equal(h.disclosures.length, 0)
    assert.equal(h.errors.length, 1)
    const [panel, text] = h.errors[0]!
    assert.equal(panel, 'gacha')
    assert.match(text, /公示/)
    assert.ok(!text.includes(id) && !text.includes(wrong))
    await h.root.openGachaProbability()
    assert.deepEqual(h.disclosures.map(d => d.disclosureText), ['本次公示\n原文  '])
  })
}

for (const action of ['手动关闭', '切池', '切号', '刷新换池']) {
  test('招募公示：' + action + ' 收起已显示的公示并撤销在途读取', async () => {
    const h = harness()
    const id = randomUUID()
    await recruitSession(h, id)
    let closed = 0
    h.targets.gachaDisclosureClosed = () => { closed++ }
    h.http.overrides.set(probabilityPath, probabilityReply(id))
    await h.root.openGachaProbability()
    assert.deepEqual(h.disclosures.map(v => v.poolId), [id])
    const release = h.http.hold(probabilityPath)
    const pending = h.root.openGachaProbability()
    if (action === '手动关闭') h.root.closeGachaProbability()
    if (action === '切池') h.root.selectGachaPool(id + '-ticket')
    if (action === '刷新换池') {
      h.http.overrides.set('/gacha/pools', recruitPools(randomUUID()))
      await h.root.refresh('gacha')
    }
    if (action === '切号') {
      const ready = h.http.hold('/player/init')
      const login = h.root.start(randomUUID(), '登录中')
      assert.equal(closed, 1)
      await h.root.openGachaProbability()
      await h.root.openGachaHistory()
      assert.equal(h.http.countOf(historyPath), 0)
      ready()
      await login
    }
    assert.equal(closed, 1)
    release()
    await pending
    assert.deepEqual(h.disclosures.map(v => v.poolId), [id])
    assert.equal(h.http.countOf(probabilityPath), 2)
    assert.deepEqual(h.errors, [])
  })
}

test('招募公示：同池刷新保留请求，当前失败仍反馈并可重新查', async () => {
  const h = harness()
  const id = randomUUID()
  await recruitSession(h, id)
  const release = h.http.hold(probabilityPath)
  const pending = h.root.openGachaProbability()
  await h.root.refresh('gacha')
  h.root.selectGachaPool(id)
  h.http.failPaths.add(probabilityPath)
  release()
  await pending
  assert.deepEqual(h.errors, [['gacha', '服务繁忙']])
  h.http.failPaths.delete(probabilityPath)
  h.http.overrides.set(probabilityPath, probabilityReply(id))
  await h.root.openGachaProbability()
  assert.deepEqual(h.disclosures.map(v => v.poolId), [id])
})

const passStatusPath = '/battlePass/status'
const passClaimPath = '/battlePass/claim'

function passState(seasonId: string, freeClaimed = false, paidClaimed = false) {
  const reward = { rewardType: 'RESOURCE' as const, rewardId: 'GOLD', name: '金币', count: 13 }
  return {
    seasonId, name: '合成赛季', points: 102, paidUnlocked: true, seasonEndAt: SERVER_NOW + 50000,
    serverNow: SERVER_NOW, tiers: [{
      tier: 1, requiredPoints: 100, reached: true, freeClaimed, paidClaimed,
      freeReward: reward, paidReward: { ...reward, count: 29 },
    }],
  }
}

function passLogin(h: Harness, playerId: string) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId })
  return h.root.start(playerId, '合成玩家')
}

async function passSetup(h: Harness) {
  const owner = randomUUID()
  const season = randomUUID()
  const frames: [boolean, boolean, string | null][] = []
  h.targets.battlePass = ({ source, notice }) => {
    const tier = source.tiers[0]!
    frames.push([tier.freeClaimed, tier.paidClaimed, notice])
  }
  const status = passState(season)
  const free = { tier: 1, track: 'FREE', reward: status.tiers[0]!.freeReward, status: passState(season, true) }
  h.http.overrides.set(passStatusPath, status)
  h.http.overrides.set(passClaimPath, free)
  assert.equal(await passLogin(h, owner), true)
  await h.root.refresh('battlePass')
  assert.deepEqual(frames, [[false, false, null]])
  frames.length = 0
  h.attached.length = 0
  return { owner, season, free, frames }
}

for (const failure of [false, true]) {
  test('战令乱序：领取后忽略在途列表的' + (failure ? '失败' : '成功'), async () => {
    const h = harness()
    const { frames } = await passSetup(h)
    const release = h.http.hold(passStatusPath)
    const pending = h.root.refresh('battlePass')
    await h.root.claimBattlePassTier(1, 'FREE')
    if (failure) h.http.failPaths.add(passStatusPath)
    release()
    await pending
    assert.deepEqual(h.errors, [])
    assert.deepEqual(frames, [[true, false, '已领取 金币 ×13']])
    assert.equal(h.http.countOf(passStatusPath), 2)
    assert.deepEqual(h.attached, ['bag', 'resources'])
    await h.root.claimBattlePassTier(1, 'FREE')
    assert.equal(h.http.countOf(passClaimPath), 1)
  })
}

test('战令乱序：两条线同时领取，后到的旧回执不能撤销已领状态', async () => {
  const h = harness()
  const { season, free, frames } = await passSetup(h)
  const both = passState(season, true, true)
  const paid = { tier: 1, track: 'PAID', reward: both.tiers[0]!.paidReward, status: both }
  h.http.queueResponses(passClaimPath, free, paid)
  const release = h.http.hold(passClaimPath)
  const pending = h.root.claimBattlePassTier(1, 'FREE')
  h.http.overrides.set(passStatusPath, both)
  await h.root.claimBattlePassTier(1, 'PAID')
  assert.deepEqual(frames, [[true, true, '已领取 金币 ×29']])
  release()
  await pending
  assert.ok(frames.every(([a, b]) => a && b))
  assert.equal(frames.at(-1)![2], '已领取 金币 ×29')
  await h.root.claimBattlePassTier(1, 'PAID')
  assert.equal(h.http.countOf(passClaimPath), 2)
})

for (const path of [passStatusPath, passClaimPath]) {
  for (const failure of [false, true]) {
    test('战令会话：换号后丢弃' + path + (failure ? '旧失败' : '旧成功'), async () => {
      const h = harness()
      const { frames } = await passSetup(h)
      const release = h.http.hold(path)
      const pending = path === passStatusPath ? h.root.refresh('battlePass') : h.root.claimBattlePassTier(1, 'FREE')
      assert.equal(await passLogin(h, randomUUID()), true)
      const count = h.http.calls.length
      if (failure) h.http.failPaths.add(path)
      release()
      await pending
      assert.equal(h.http.calls.length, count)
      assert.deepEqual(h.errors, [])
      assert.deepEqual(frames, [])
    })
  }
}

test('战令会话：登录开始就撤回资格，新列表不带原账号提示', async () => {
  const h = harness()
  const { frames } = await passSetup(h)
  await h.root.claimBattlePassTier(1, 'FREE')
  let resets = 0
  h.targets.battlePassReset = () => { resets++ }
  const release = h.http.hold('/player/init')
  const login = passLogin(h, randomUUID())
  assert.equal(resets, 1)
  await h.root.refresh('battlePass')
  await h.root.claimBattlePassTier(1, 'PAID')
  assert.equal(h.http.countOf(passStatusPath), 1)
  assert.equal(h.http.countOf(passClaimPath), 1)
  release()
  assert.equal(await login, true)
  await h.root.refresh('battlePass')
  assert.deepEqual(frames, [[true, false, '已领取 金币 ×13'], [false, false, null]])
})

test('战令会话：后发查询先回，旧查询不能恢复付费线', async () => {
  const h = harness()
  const { season, frames } = await passSetup(h)
  h.http.queueResponses(passStatusPath, passState(season), passState(season, false, true))
  const release = h.http.hold(passStatusPath)
  const old = h.root.refresh('battlePass')
  await h.root.refresh('battlePass')
  release()
  await old
  assert.deepEqual(frames, [[false, true, null]])
  await h.root.claimBattlePassTier(1, 'PAID')
  assert.equal(h.http.countOf(passClaimPath), 0)
})

test('战令会话：先发的领取最后执行，保留包含两条线的回执', async () => {
  const h = harness()
  const { season, free, frames } = await passSetup(h)
  const both = passState(season, true, true)
  const paid = { tier: 1, track: 'PAID', reward: both.tiers[0]!.paidReward, status: both }
  h.http.queueResponses(passClaimPath, paid, free)
  const release = h.http.hold(passClaimPath)
  const pending = h.root.claimBattlePassTier(1, 'PAID')
  await h.root.claimBattlePassTier(1, 'FREE')
  release()
  await pending
  assert.deepEqual(frames, [[true, false, '已领取 金币 ×13'], [true, true, '已领取 金币 ×29']])
  assert.equal(h.http.countOf(passStatusPath), 1)
})

test('战令会话：新赛季已展示，旧赛季回执不覆盖新赛季', async () => {
  const h = harness()
  const { frames } = await passSetup(h)
  const release = h.http.hold(passClaimPath)
  const pending = h.root.claimBattlePassTier(1, 'FREE')
  h.http.overrides.set(passStatusPath, passState(randomUUID()))
  await h.root.refresh('battlePass')
  release()
  await pending
  assert.deepEqual(frames, [[false, false, null]])
  assert.deepEqual(h.attached, ['bag', 'resources'])
})

/** 只打断一次新合成请求，保留每次实际发送时的身份和请求体。 */
function interruptRewardRequest(h: Harness, path: string, disconnect: boolean) {
  const attempts: { body: string, owner: string | undefined }[] = []
  const get = h.http.get.bind(h.http)
  const post = h.http.post.bind(h.http)
  const first = (url: string, body: string, headers: Readonly<Record<string, string>> = {}) => {
    if (new URL(url).pathname !== path) return false
    attempts.push({ body, owner: headers['X-Player-Id'] })
    if (attempts.length > 1) return false
    if (disconnect) throw new Error('合成断连')
    return true
  }
  h.http.get = async (url, headers) => first(url, '', headers) ? { status: 503, bodyText: '' } : get(url, headers)
  h.http.post = async (url, body, headers) => first(url, body, headers)
    ? { status: 503, bodyText: '' } : post(url, body, headers)
  return attempts
}

function pauseRewardRetry() {
  let pause!: () => void
  let resume!: () => void
  const paused = new Promise<void>(r => { pause = r })
  const gate = new Promise<void>(r => { resume = r })
  const h = harness({ delay: async () => { pause(); await gate } })
  return { h, paused, resume }
}

for (const path of [passStatusPath, passClaimPath]) {
  for (const disconnect of [false, true]) {
    for (const change of ['原会话', '换号', '同号重登']) {
      test('战令退避：' + path + (disconnect ? ' 断连' : ' 503') + change, async () => {
        const { h, paused, resume } = pauseRewardRetry()
        const { owner, frames } = await passSetup(h)
        const attempts = interruptRewardRequest(h, path, disconnect)
        const claim = path === passClaimPath
        const pending = claim ? h.root.claimBattlePassTier(1, 'FREE') : h.root.refresh('battlePass')
        await paused
        const unchanged = change === '原会话'
        if (!unchanged) assert.equal(await passLogin(h, change === '换号' ? randomUUID() : owner), true)
        const calls = h.http.calls.length
        resume()
        await pending
        assert.deepEqual(attempts.map(a => a.owner), unchanged ? [owner, owner] : [owner])
        if (claim) {
          assert.ok(JSON.parse(attempts[0]!.body).requestId)
          if (unchanged) assert.equal(attempts[0]!.body, attempts[1]!.body)
        }
        if (!unchanged) assert.equal(h.http.calls.length, calls)
        assert.deepEqual(frames, unchanged ? [[claim, false, claim ? '已领取 金币 ×13' : null]] : [])
        assert.deepEqual(h.errors, [])
        assert.equal(h.net.pendingCount(), 0)
      })
    }
  }
}

test('战令退避：断连耗尽不入离线队列，手动重新查询按服务端状态更新', async () => {
  const h = harness()
  const { season, frames } = await passSetup(h)
  const bodies: string[] = []
  const post = h.http.post.bind(h.http)
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname !== passClaimPath) return post(url, body, headers)
    bodies.push(body)
    throw new Error('合成断连')
  }
  await h.root.claimBattlePassTier(1, 'FREE')
  assert.equal(bodies.length, 3)
  assert.ok(JSON.parse(bodies[0]!).requestId)
  assert.equal(new Set(bodies).size, 1)
  assert.equal(h.net.isOnline(), false)
  assert.equal(h.net.pendingCount(), 0)
  assert.deepEqual(h.errors.map(([panel]) => panel), ['battlePass'])
  assert.deepEqual(frames, [])
  assert.deepEqual(h.attached, [])
  h.http.overrides.set(passStatusPath, passState(season, true))
  await h.root.refresh('battlePass')
  assert.equal(h.net.isOnline(), true)
  assert.deepEqual(frames, [[true, false, null]])
  assert.equal(bodies.length, 3)
})

test('战令退避：当前业务拒绝仅报错一次，不重发、不编造到账', async () => {
  const h = harness()
  const { frames } = await passSetup(h)
  h.http.failPaths.add(passClaimPath)
  await h.root.claimBattlePassTier(1, 'FREE')
  assert.equal(h.http.countOf(passClaimPath), 1)
  assert.deepEqual(h.errors, [['battlePass', '服务繁忙']])
  assert.deepEqual(frames, [])
  assert.deepEqual(h.attached, [])
})

test('战令补验：登录未决期间不透传点击，登录失败也不复活已领提示', async () => {
  const h = harness()
  const { frames } = await passSetup(h)
  await h.root.claimBattlePassTier(1, 'FREE')
  const release = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const login = passLogin(h, randomUUID())
  await h.root.claimBattlePassTier(1, 'PAID')
  assert.equal(h.errors.length, 0)
  release()
  assert.equal(await login, false)
  await h.root.claimBattlePassTier(1, 'FREE')
  assert.equal(h.http.countOf(passClaimPath), 1)
  assert.equal(frames.length, 1)
  assert.deepEqual(h.errors.map(([panel]) => panel), ['session', 'battlePass'])
})

test('战令补验：旧领取在新列表之后返回，不能撤销下一次有效查询', async () => {
  const h = harness()
  const { season, frames } = await passSetup(h)
  const release = h.http.hold(passClaimPath)
  const pending = h.root.claimBattlePassTier(1, 'FREE')
  h.http.overrides.set(passStatusPath, passState(season, true))
  await h.root.refresh('battlePass')
  const resume = h.http.hold(passStatusPath)
  h.http.overrides.set(passStatusPath, passState(season, true, true))
  const next = h.root.refresh('battlePass')
  release()
  await pending
  resume()
  await next
  assert.deepEqual(frames, [[true, false, null], [true, true, null]])
  assert.deepEqual(h.attached, ['bag', 'resources'])
  assert.deepEqual(h.errors, [])
})

const questRewardPath = '/quest/claim'

function questLogin(h: Harness, playerId: string) {
  h.http.overrides.set('/player/init', { ...ROUTES['/player/init'] as object, playerId })
  return h.root.start(playerId, '合成任务')
}

function questRequest(h: Harness) {
  const questId = randomUUID()
  const heroChoice = randomUUID()
  h.http.overrides.set(questRewardPath, {
    questId, rewards: [{ type: 'HERO', id: heroChoice, count: 1, name: '合成武将' }],
    claimableCount: 0, serverNow: SERVER_NOW,
  })
  return h.root.claimQuest(questId, heroChoice)
}

for (const failure of [false, true]) {
  test('任务迟到：跨号后旧领奖' + (failure ? '拒绝' : '成功') + '均不再反馈或补拉', async () => {
    const h = harness()
    assert.equal(await questLogin(h, randomUUID()), true)
    const release = h.http.hold(questRewardPath)
    const pending = questRequest(h)
    assert.equal(await questLogin(h, randomUUID()), true)
    if (failure) h.http.failPaths.add(questRewardPath)
    const calls = h.http.calls.length
    h.attached.length = 0
    release()
    await pending
    assert.deepEqual({
      added: h.http.calls.slice(calls).map(c => c.path), delivered: h.attached, errors: h.errors,
    }, { added: [], delivered: [], errors: [] })
  })
}

for (const path of ['/quest/list', questRewardPath]) {
  for (const disconnect of [false, true]) {
    test('任务迟到：' + path + (disconnect ? ' 断连' : ' 503') + ' 退避换号不重投', async () => {
      const { h, paused, resume } = pauseRewardRetry()
      const owner = randomUUID()
      assert.equal(await questLogin(h, owner), true)
      const attempts = interruptRewardRequest(h, path, disconnect)
      const pending = path === questRewardPath ? questRequest(h) : h.root.refreshQuestScope('ACHIEVEMENT')
      await paused
      const newOwner = randomUUID()
      assert.equal(await questLogin(h, newOwner), true)
      // 登录本来就拉一次 QUEST，而被扣住的是 ACHIEVEMENT。
      const expected = path === questRewardPath ? [owner] : [owner, newOwner]
      assert.deepEqual(attempts.map(a => a.owner), expected)
      h.attached.length = 0
      const calls = h.http.calls.length
      resume()
      await pending
      assert.deepEqual(attempts.map(a => a.owner), expected)
      assert.equal(h.http.calls.length, calls)
      assert.deepEqual(h.attached, [])
      assert.deepEqual(h.errors, [])
      assert.equal(h.net.pendingCount(), 0)
    })
  }
}

test('任务迟到：登录中不接收旧选择，也不按前一玩家身份查首杀', async () => {
  const h = harness()
  assert.equal(await questLogin(h, randomUUID()), true)
  const release = h.http.hold('/player/init')
  const pending = questLogin(h, randomUUID())
  const calls = h.http.calls.length
  const tracks = h.events.length
  await questRequest(h)
  await h.root.refreshQuestScope('FIRST_KILL')
  const extra = h.http.calls.slice(calls).map(c => c.path)
  const emitted = h.events.slice(tracks).map(e => e.name)
  release()
  assert.equal(await pending, true)
  assert.deepEqual(extra, [])
  assert.deepEqual(emitted, [])
})

test('任务迟到：领奖回执已递出，补拉武将时重登不再发旧任务收尾请求', async () => {
  const h = harness()
  assert.equal(await questLogin(h, randomUUID()), true)
  h.attached.length = 0
  const release = h.http.hold('/hero/list')
  const entered = new Promise<void>(resolve => { h.targets.questClaimed = () => resolve() })
  const pending = questRequest(h)
  await entered
  assert.equal(h.http.calls.at(-1)?.path, '/hero/list')
  assert.equal(await questLogin(h, randomUUID()), true)
  const calls = h.http.calls.length
  release()
  await pending
  assert.deepEqual(h.http.calls.slice(calls).map(c => c.path), [])
})

for (const path of ['/quest/list', questRewardPath]) {
  for (const disconnect of [false, true]) {
    for (const relogin of [false, true]) {
      test('任务迟到：' + path + (disconnect ? ' 断连' : ' 503') + (relogin ? '同号重登取消' : '同会话成功'), async () => {
        const { h, paused, resume } = pauseRewardRetry()
        const owner = randomUUID()
        assert.equal(await questLogin(h, owner), true)
        const attempts = interruptRewardRequest(h, path, disconnect)
        const claim = path === questRewardPath
        const pending = claim ? questRequest(h) : h.root.refreshQuestScope('FIRST_KILL')
        await paused
        if (relogin) assert.equal(await questLogin(h, owner), true)
        h.attached.length = 0
        const calls = h.http.calls.length
        resume()
        await pending
        assert.deepEqual(attempts.map(a => a.owner), relogin && claim ? [owner] : [owner, owner])
        if (relogin) assert.equal(h.http.calls.length, calls)
        if (claim) {
          const body = JSON.parse(attempts[0]!.body)
          assert.ok(body.requestId && body.questId && body.heroChoice)
          if (!relogin) assert.equal(attempts[0]!.body, attempts[1]!.body)
        }
        assert.deepEqual(h.attached, relogin ? [] : claim
          ? ['questClaimed', 'hero', 'quest', 'resources', 'reddot'] : ['quest'])
        assert.deepEqual(h.errors, [])
        assert.equal(h.net.pendingCount(), 0)
      })
    }
  }
}

test('任务迟到：重登失败不沿用原登录身份，重新登录成功后允许请求', async () => {
  const h = harness()
  const owner = randomUUID()
  assert.equal(await questLogin(h, owner), true)
  h.http.failPaths.add('/player/init')
  assert.equal(await questLogin(h, randomUUID()), false)
  const before = h.http.calls.length
  await questRequest(h)
  await h.root.refreshQuestScope('FIRST_KILL')
  assert.equal(h.http.calls.length, before)
  h.http.failPaths.delete('/player/init')
  assert.equal(await questLogin(h, owner), true)
  await questRequest(h)
  assert.equal(h.http.countOf(questRewardPath), 1)
})

test('任务迟到：当前领奖被拒只发一次，仍补拉权威三项', async () => {
  const h = harness()
  assert.equal(await questLogin(h, randomUUID()), true)
  h.attached.length = 0
  h.http.failPaths.add(questRewardPath)
  await h.root.claimQuest(randomUUID(), null)
  assert.equal(h.http.countOf(questRewardPath), 1)
  assert.equal(h.http.calls.find(call => call.path === questRewardPath)?.body.heroChoice, null)
  assert.deepEqual(h.attached, ['quest', 'resources', 'reddot'])
  assert.deepEqual(h.errors, [['quest', '服务繁忙']])
})

test('任务迟到：断连耗尽后保留原请求键，不入离线队列，补拉不触发再次领取', async () => {
  const h = harness()
  assert.equal(await questLogin(h, randomUUID()), true)
  const bodies: string[] = []
  h.attached.length = 0
  const post = h.http.post.bind(h.http)
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname !== questRewardPath) return post(url, body, headers)
    bodies.push(body)
    throw new Error('合成离线')
  }
  await questRequest(h)
  assert.equal(bodies.length, 3)
  assert.equal(new Set(bodies).size, 1)
  assert.ok(JSON.parse(bodies[0]!).requestId)
  assert.equal(h.net.pendingCount(), 0)
  assert.deepEqual(h.attached, ['quest', 'resources', 'reddot'])
  assert.deepEqual(h.errors.map(([panel]) => panel), ['quest'])
})

test('常驻任务重登在 init 前撤销界面，失败后禁止签到读写与埋点，成功后恢复按需领取', async () => {
  const h = harness()
  const changes: string[] = []
  h.targets.questReset = () => changes.push('reset')
  h.targets.questReady = () => changes.push('ready')
  const playerId = randomUUID(), activityId = randomUUID()
  const assertBlocked = async () => {
    const calls = h.http.calls.length, events = h.events.length
    await h.root.refresh('activity')
    await h.root.claimActivity(activityId)
    assert.equal(h.http.calls.length, calls)
    assert.equal(h.events.length, events)
  }
  await assertBlocked()
  assert.equal(await questLogin(h, playerId), true)
  const release = h.http.hold('/player/init')
  const pending = questLogin(h, randomUUID())
  try {
    assert.deepEqual(changes, ['reset', 'ready', 'reset'])
    await assertBlocked()
    h.http.failPaths.add('/player/init')
  } finally {
    release()
  }
  assert.equal(await pending, false)
  await assertBlocked()
  assert.deepEqual(changes, ['reset', 'ready', 'reset'])
  h.http.failPaths.delete('/player/init')
  assert.equal(await questLogin(h, playerId), true)
  assert.deepEqual(changes, ['reset', 'ready', 'reset', 'reset', 'ready'])
  assert.equal(h.http.countOf('/activity/list'), 0)
  h.attached.length = 0
  await h.root.claimActivity(activityId)
  assert.equal(h.http.countOf('/activity/claim'), 1)
  assert.deepEqual(h.attached, ['activityClaimed', 'activity', 'resources', 'reddot'])
})

test('常驻任务重登只通知成功的当前会话，迟到的同号登录不能再次恢复面板', async () => {
  const h = harness()
  const playerId = randomUUID()
  const changes: string[] = []
  h.targets.questReset = () => changes.push('reset')
  h.targets.questReady = () => changes.push('ready')
  const release = h.http.hold('/player/init')
  const first = questLogin(h, playerId)
  try {
    assert.equal(await questLogin(h, playerId), true)
  } finally {
    release()
  }
  assert.equal(await first, false)
  assert.deepEqual(changes, ['reset', 'reset', 'ready'])
  assert.equal(h.http.countOf('/activity/list'), 0)
})

// 外观的列表与佩戴回执都含完整快照。扣住单个合成响应，默认时间相同，不能靠比较时间戳蒙混过关。
function frameSnapshot(id: string, worn: boolean, name = '云纹框') {
  return { frames: [{ frameId: id, name, rarity: 'N', placeholderColor: '#457181', owned: true, worn }],
    serverNow: SERVER_NOW }
}

async function frameHarness(delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const id = String(randomUUID())
  const views: AvatarFramesView[] = []
  h.targets.avatarFrames = view => views.push(view)
  assert.equal(await powerSessionLogin(h), true)
  h.http.overrides.set('/player/frames', frameSnapshot(id, false))
  h.http.overrides.set('/player/frame', frameSnapshot(id, true))
  await h.root.refresh('avatarFrames')
  assert.equal(views[views.length - 1]?.rows[0]?.frameId, id)
  h.http.calls.length = 0
  return { h, views, id }
}

test('外观时序：旧列表晚于佩戴成功返回时不能把预览与按钮回滚', async () => {
  const { h, views, id } = await frameHarness()
  const release = h.http.hold('/player/frames')
  const read = h.root.refresh('avatarFrames')
  await h.root.wearFrame(id)
  const applied = views[views.length - 1]
  release()
  await read
  assert.equal(applied?.wornFrameId, id)
  assert.equal(views[views.length - 1], applied)
  assert.equal(views[views.length - 1]?.rows[0]?.action, 'unwear')
  assert.equal(h.http.countOf('/player/frames'), 1)
})

test('外观时序：两次进页先返回的新名单不会被旧名单覆盖', async () => {
  const { h, views, id } = await frameHarness()
  const path = '/player/frames'
  h.http.queueResponses(path, frameSnapshot(id, false), frameSnapshot(id, true))
  const release = h.http.hold(path)
  const old = h.root.refresh('avatarFrames')
  await h.root.refresh('avatarFrames')
  release()
  await old
  assert.equal(views[views.length - 1]?.wornFrameId, id)
})

test('外观时序：迟到的失败不再给新列表报错或记失败事件', async () => {
  const { h } = await frameHarness()
  const release = h.http.hold('/player/frames')
  const old = h.root.refresh('avatarFrames')
  await h.root.refresh('avatarFrames')
  h.http.failPaths.add('/player/frames')
  const before = [h.errors.length, h.events.length]
  release()
  await old
  assert.deepEqual([h.errors.length, h.events.length], before)
})

test('外观时序：佩戴未决时连点只发一次，重进页等待佩戴落定再取新名单', async () => {
  const { h, id, views } = await frameHarness()
  const release = h.http.hold('/player/frame')
  const write = h.root.wearFrame(id)
  const twice = h.root.wearFrame(id)
  const reopen = h.root.refresh('avatarFrames')
  const sent = h.http.calls.map(c => c.path)
  h.http.overrides.set('/player/frames', frameSnapshot(id, true, '新云纹框'))
  release()
  await Promise.all([write, twice, reopen])
  assert.deepEqual(sent, ['/player/frame'])
  assert.deepEqual(h.http.calls.map(c => c.path), ['/player/frame', '/player/frames'])
  assert.equal(views[views.length - 1]?.rows[0]?.name, '新云纹框')
})

test('外观时序：已戴上的旧佩戴意图不能转成卸下', async () => {
  const { h, id } = await frameHarness()
  await h.root.wearFrame(id)
  await h.root.wearFrame(id)
  assert.deepEqual(h.http.calls.map(c => c.body.frameId), [id])
  assert.equal(h.events.filter(e => e.name === 'frame_wear').length, 1)
})

test('外观时序：重登立即清空旧行和佩戴提示，新号加载前不能再卸下旧框', async () => {
  const { h, id, views } = await frameHarness()
  await h.root.wearFrame(id)
  const login = powerSessionLogin(h)
  const reset = views[views.length - 1]
  assert.equal(await login, true)
  await h.root.wearFrame(null)
  h.http.overrides.set('/player/frames', frameSnapshot(randomUUID(), false, '星纹框'))
  await h.root.refresh('avatarFrames')
  assert.deepEqual([reset?.rows.length, reset?.notice, h.http.countOf('/player/frame'),
    views[views.length - 1]?.notice], [0, null, 1, null])
})

test('外观时序：重登未决或失败时不能沿用残留身份读写', async () => {
  const { h, id } = await frameHarness()
  const release = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const login = powerSessionLogin(h)
  await h.root.refresh('avatarFrames')
  await h.root.wearFrame(id)
  release()
  assert.equal(await login, false)
  await h.root.refresh('avatarFrames')
  await h.root.wearFrame(id)
  assert.deepEqual(h.http.calls.map(c => c.path).filter(path => path.startsWith('/player/frame')), [])
})

async function delayedFrameSession(path: '/player/frames' | '/player/frame', same: boolean) {
  const { h, id, views } = await frameHarness()
  const release = h.http.hold(path)
  const pending = path === '/player/frames' ? h.root.refresh('avatarFrames') : h.root.wearFrame(id)
  assert.equal(h.http.countOf(path), 1)
  assert.equal(await powerSessionLogin(h, same ? h.root.playerId! : randomUUID()), true)
  await h.root.refresh('avatarFrames')
  const before = [views.length, h.errors.length, h.events.length]
  release()
  await pending
  assert.deepEqual([views.length, h.errors.length, h.events.length], before)
}

test('外观时序：切号后旧佩戴回执静默失效', () => delayedFrameSession('/player/frame', false))
test('外观时序：同号重登后旧列表回执静默失效', () => delayedFrameSession('/player/frames', true))

async function frameBackoff(path: '/player/frames' | '/player/frame', change: 'other' | 'same' | 'none') {
  let entered!: () => void, resume!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  const { h, id, views } = await frameHarness(async () => { entered(); await gate })
  const get = h.http.get.bind(h.http), post = h.http.post.bind(h.http)
  let attempts = 0
  const keys: unknown[] = []
  h.http.get = async (url, headers) => {
    if (new URL(url).pathname === path && ++attempts === 1) throw new Error('外观列表合成断连')
    return get(url, headers)
  }
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname === path) {
      keys.push((JSON.parse(body) as { requestId: unknown }).requestId)
      if (++attempts === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const pending = path === '/player/frame' ? h.root.wearFrame(id) : h.root.refresh('avatarFrames')
  await waiting
  if (change !== 'none') assert.equal(await powerSessionLogin(h, change === 'same' ? h.root.playerId! : randomUUID()), true)
  const before = [views.length, h.errors.length, h.events.length]
  resume()
  await pending
  if (change !== 'none') {
    assert.deepEqual([attempts, views.length, h.errors.length, h.events.length], [1, ...before])
  } else {
    assert.equal(attempts, 2)
    assert.equal(h.errors.length, 0)
    if (path === '/player/frame') {
      assert.ok(typeof keys[0] === 'string' && keys[0].length > 0 && keys[0] === keys[1])
      assert.equal(views[views.length - 1]?.wornFrameId, id)
    }
  }
}

test('外观时序：列表断连退避中切号不再补发', () => frameBackoff('/player/frames', 'other'))
test('外观时序：佩戴退避中切号不借新号补发', () => frameBackoff('/player/frame', 'other'))
test('外观时序：同号重登也会中止上一轮佩戴重试', () => frameBackoff('/player/frame', 'same'))

test('外观正控：同会话可重试列表', () => frameBackoff('/player/frames', 'none'))
test('外观正控：同会话重试佩戴复用请求号', () => frameBackoff('/player/frame', 'none'))

test('外观正控：正常佩戴和显式卸下只采信两份回执，不额外读列表', async () => {
  const { h, views, id } = await frameHarness()
  await h.root.wearFrame(id)
  assert.equal(views[views.length - 1]?.notice, '已戴上「云纹框」')
  h.http.overrides.set('/player/frame', frameSnapshot(id, false))
  await h.root.wearFrame(null)
  assert.deepEqual(h.http.calls.map(c => [c.path, c.body.frameId]), [
    ['/player/frame', id], ['/player/frame', null],
  ])
  assert.equal(views[views.length - 1]?.notice, '已卸下头像框')
  assert.equal(views[views.length - 1]?.rows[0]?.action, 'wear')
})

test('外观正控：当前佩戴失败保留原画面，等待的两次刷新合成一次，之后能再点', async () => {
  const { h, id, views } = await frameHarness()
  const release = h.http.hold('/player/frame')
  h.http.failPaths.add('/player/frame')
  const first = h.root.wearFrame(id)
  const refresh = [h.root.refresh('avatarFrames'), h.root.refresh('avatarFrames')]
  release()
  await Promise.all([first, ...refresh])
  assert.deepEqual(h.http.calls.map(c => c.path), ['/player/frame', '/player/frames'])
  assert.deepEqual(h.errors.map(([panel]) => panel), ['avatarFrames'])
  assert.equal(views[views.length - 1]?.wornFrameId, null)
  h.http.failPaths.delete('/player/frame')
  await h.root.wearFrame(id)
  assert.equal(views[views.length - 1]?.wornFrameId, id)
})

test('外观正控：旧写结束不放开新写的门，也不补发旧会话等候中的读取', async () => {
  const { h, views, id } = await frameHarness()
  const path = '/player/frame'
  const releaseOld = h.http.hold(path)
  const old = h.root.wearFrame(id)
  const waiting = h.root.refresh('avatarFrames')
  assert.equal(await powerSessionLogin(h), true)
  await h.root.refresh('avatarFrames')
  const releaseNew = h.http.hold(path)
  const current = h.root.wearFrame(id)
  const before = views.length
  releaseOld()
  await Promise.all([old, waiting])
  await h.root.wearFrame(id)
  assert.equal(views.length, before)
  releaseNew()
  await current
  assert.equal(h.http.countOf(path), 2)
  assert.equal(h.http.countOf('/player/frames'), 1)
  assert.equal(views[views.length - 1]?.wornFrameId, id)
})

test('外观正控：首登前不发请求，未拥有或已撤下的行不发佩戴', async () => {
  const before = harness()
  await before.root.refresh('avatarFrames')
  await before.root.wearFrame(null)
  assert.equal(before.http.calls.length, 0)
  const { h, id } = await frameHarness()
  const locked = frameSnapshot(id, false)
  locked.frames[0]!.owned = false
  h.http.overrides.set('/player/frames', locked)
  await h.root.refresh('avatarFrames')
  await h.root.wearFrame(id)
  await h.root.wearFrame(randomUUID())
  assert.equal(h.http.countOf('/player/frame'), 0)
  assert.equal(h.errors.length, 2)
})

test('外观正控：刷新获得不同佩戴状态时清理已失效的提示', async () => {
  const { h, id, views } = await frameHarness()
  await h.root.wearFrame(id)
  await h.root.refresh('avatarFrames')
  assert.deepEqual([views[views.length - 1]?.wornFrameId, views[views.length - 1]?.notice], [null, null])
})

// 执行真实页签、重开回调和场景接线。只替换绘制，网络仍走 GameApi 和 NetModule。
function rallyTab(root: AppRoot) {
  const client = existsSync('client/assets') ? 'client' : '.'
  const scene = (name: string) => readFileSync(path.join(client, 'assets/scripts/scene', name + '.ts'), 'utf8')
  const output = ts.transpileModule(scene('SocialPanelView'), { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
  } }).outputText
  const exported: { SocialPanelView?: { prototype: object } } = {}
  runInNewContext(output, { exports: exported, require: (id: string) => id === 'cc'
    ? { Component: class {}, Color: class {}, _decorator: { ccclass: () => (type: unknown) => type } } : {} })
  assert.ok(exported.SocialPanelView)
  const social = Object.assign(Object.create(exported.SocialPanelView.prototype), {
    tab: 'squad', rowRevision: 0, render: () => undefined,
  }) as { switchTab(tab: 'squad' | 'rally'): void, onDisable(): void, onEnable(): void }
  const binding = /social\.onRallyEnter = [\s\S]*?(?=social\.onRallyJoin =)/.exec(scene('GameBootstrap'))?.[0]
  assert.ok(binding)
  runInNewContext(`(function () { ${binding} }).call(host)`, { social, host: { root } })
  return social
}

for (const entry of ['重选', '重开']) {
  test(`集结首读耗尽后${entry}只补一次，在途及已取得空名单时不重复`, async () => {
    const h = harness(), route = '/rally/list', tab = rallyTab(h.root)
    assert.equal(await powerSessionLogin(h), true)
    const settle = () => new Promise<void>(resolve => setImmediate(resolve))
    const retry = () => {
      if (entry === '重选') tab.switchTab('rally')
      else { tab.onDisable(); tab.onEnable() }
    }
    const get = h.http.get.bind(h.http)
    let attempts = 0
    h.http.get = async (url, headers) => {
      if (new URL(url).pathname === route && ++attempts <= 3) throw new Error('connection reset')
      return get(url, headers)
    }
    tab.switchTab('rally')
    await settle()
    assert.deepEqual([attempts, h.lastRallies], [3, null])
    h.http.overrides.set(route, { rallies: [], serverNow: SERVER_NOW })
    const release = h.http.hold(route)
    retry()
    assert.equal(attempts, 4)
    tab.switchTab('rally')
    tab.onDisable()
    tab.onEnable()
    tab.onDisable()
    assert.equal(attempts, 4)
    release()
    await settle()
    assert.equal(h.lastRallies?.source.rallies.length, 0)
    tab.onEnable()
    tab.switchTab('rally')
    assert.equal(attempts, 4)
    tab.switchTab('squad')
    tab.switchTab('rally')
    await settle()
    assert.equal(attempts, 5)
  })
}

// 进页、写回和编成补读共享一份名单。请求顺序与放行顺序分开控制。
async function rosterFixture(role: 'guest' | 'member' | 'leader' = 'guest', delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const me = String(randomUUID()), id = String(randomUUID())
  assert.equal(await powerSessionLogin(h, me), true)
  const leader = role === 'leader' ? me : String(randomUUID())
  const row = { ...(ROUTES['/rally/list'] as RallyPanelData['source']).rallies[0]!,
    rallyId: id, initiatorId: leader, members: [leader] }
  const joined = { ...row, members: [leader, me], joinedCount: 2, totalTroops: 30 }
  const list = (...rallies: typeof row[]) => ({ rallies, serverNow: SERVER_NOW })
  const path = '/rally/list'
  h.http.overrides.set(path, list(role === 'member' ? joined : row))
  h.http.overrides.set('/rally/join', { rally: joined, serverNow: SERVER_NOW })
  h.http.overrides.set('/rally/quit', { rally: row, serverNow: SERVER_NOW })
  h.http.overrides.set('/rally/cancel', { rally: { ...row, status: 'CANCELLED' }, serverNow: SERVER_NOW })
  h.http.overrides.set('/army/list', ARMY_FOR_MARCH)
  await h.root.refresh('army', 'rallies')
  assert.equal(h.lastRallies?.source.rallies[0]?.rallyId, id)
  h.http.calls.length = 0
  const draft = async () => {
    await h.root.beginRallyCompose(id)
    h.root.pickMarchUnit('unit_infantry_t1', 30)
    assert.equal(h.lastCompose?.targetId, id)
  }
  return { h, id, me, row, joined, path, list, draft }
}

test('集结时序：进页慢名单不能复活新空名单已移除的加入入口', async () => {
  const { h, id, path, list, row } = await rosterFixture()
  h.http.queueResponses(path, list(row), list())
  const release = h.http.hold(path)
  const old = h.root.refresh('rallies')
  await h.root.refresh('rallies')
  release()
  await old
  await h.root.beginRallyCompose(id)
  assert.deepEqual([h.lastRallies?.source.rallies.length, h.lastCompose?.targetId === id], [0, false])
})

test('集结时序：旧进页错误晚于新名单时不提示也不记失败', async () => {
  const { h, path } = await rosterFixture()
  const release = h.http.hold(path)
  const old = h.root.refresh('rallies')
  await h.root.refresh('rallies')
  const before = [h.errors.length, h.events.length]
  h.http.failPaths.add(path)
  release()
  await old
  assert.deepEqual([h.errors.length, h.events.length], before)
})

test('集结时序：加入锁兵后到军队查回前，旧进页名单不能恢复加入按钮', async () => {
  const { h, path, list, row, joined, draft, me } = await rosterFixture()
  await draft()
  h.http.queueResponses(path, list(row), list(joined))
  const oldList = h.http.hold(path)
  const old = h.root.refresh('rallies')
  const resume = h.http.hold('/army/list')
  const joining = h.root.confirmMarch()
  await new Promise<void>(resolve => setImmediate(resolve))
  const applied = h.lastRallies
  oldList()
  await old
  const during = h.lastRallies
  resume()
  await joining
  assert.equal(applied?.source.rallies[0]?.members.includes(me), true)
  assert.equal(during, applied)
  assert.equal(h.http.countOf(path), 2)
})

test('集结时序：加入后编成慢补读不能覆盖后来进页的新空名单', async () => {
  const { h, path, list, joined, draft } = await rosterFixture()
  await draft()
  h.http.queueResponses(path, list(joined), list())
  const resume = h.http.hold(path)
  const joining = h.root.confirmMarch()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf(path), 1)
  await h.root.refresh('rallies')
  resume()
  await joining
  assert.equal(h.lastRallies?.source.rallies.length, 0)
})

test('集结时序：进页慢名单不能覆盖加入后的编成补读及其他新队伍', async () => {
  const { h, path, list, joined, row, draft } = await rosterFixture()
  await draft()
  const next = list(joined, { ...row, rallyId: randomUUID() })
  h.http.queueResponses(path, list(row), next)
  const resume = h.http.hold(path)
  const old = h.root.refresh('rallies')
  await h.root.confirmMarch()
  resume()
  await old
  assert.deepEqual(h.lastRallies?.source, next)
})

test('集结时序：同号重登立刻撤旧行和提示，旧名单不能重绘', async () => {
  const { h, path, me, id } = await rosterFixture('leader')
  await h.root.beginRallyCompose(randomUUID())
  const resume = h.http.hold(path)
  const old = h.root.refresh('rallies')
  const login = powerSessionLogin(h, me)
  const reset = h.lastRallies
  assert.equal(await login, true)
  resume()
  await old
  await h.root.cancelRally(id)
  assert.deepEqual([reset?.source.rallies.length, reset?.notice, h.lastRallies === reset,
    h.http.countOf('/rally/cancel')], [0, null, true, 0])
})

test('集结时序：登录未决及失败不得用旧身份读名单或退出', async () => {
  const { h, id } = await rosterFixture('member')
  const release = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const login = powerSessionLogin(h)
  await h.root.refresh('rallies')
  await h.root.quitRally(id)
  release()
  assert.equal(await login, false)
  await h.root.refresh('rallies')
  await h.root.quitRally(id)
  assert.deepEqual(h.http.calls.filter(c => c.path.startsWith('/rally/')).map(c => c.path), [])
})

test('集结时序：旧号退出成功不应刷新新号或覆盖其名单', async () => {
  const { h, id, path, list } = await rosterFixture('member')
  const resume = h.http.hold('/rally/quit')
  const pending = h.root.quitRally(id)
  assert.equal(await powerSessionLogin(h), true)
  h.http.overrides.set(path, list())
  await h.root.refresh('rallies')
  const before = h.lastRallies
  resume()
  await pending
  assert.equal(h.http.countOf(path), 1)
  assert.equal(h.lastRallies, before)
})

test('集结时序：同号新会话不接收旧取消的失败', async () => {
  const { h, id, me } = await rosterFixture('leader')
  const release = h.http.hold('/rally/cancel')
  const pending = h.root.cancelRally(id)
  assert.equal(await powerSessionLogin(h, me), true)
  const before = [h.errors.length, h.events.length]
  h.http.failPaths.add('/rally/cancel')
  release()
  await pending
  assert.deepEqual([h.errors.length, h.events.length], before)
})

test('集结时序：取消成功后即使补读失败也要撤行，保留其他队伍', async () => {
  const { h, id, row, list, path } = await rosterFixture('leader')
  const other = { ...row, rallyId: randomUUID() }
  h.http.overrides.set(path, list(row, other))
  await h.root.refresh('rallies')
  h.http.failPaths.add(path)
  await h.root.cancelRally(id)
  assert.deepEqual(h.lastRallies?.source.rallies, [other])
  assert.match(h.lastRallies?.notice ?? '', /已取消/)
})

test('集结时序：退出成功后补读失败，不能再显示自己仍在队中', async () => {
  const { h, id, path, row } = await rosterFixture('member')
  h.http.failPaths.add(path)
  await h.root.quitRally(id)
  assert.deepEqual(h.lastRallies?.source.rallies, [row])
  assert.equal(h.lastRallies?.notice, '已退出集结')
})

test('集结时序：惰性结算返回的终态行不保留任何操作', async () => {
  const { h, row, path, list } = await rosterFixture()
  h.http.overrides.set(path, list(row, ...(['CANCELLED', 'DEPARTED', 'ARRIVED'] as const)
    .map(status => ({ ...row, status, rallyId: randomUUID() }))))
  await h.root.refresh('rallies')
  assert.deepEqual(h.lastRallies?.source.rallies, [row])
})

test('集结时序：编成之后新名单已无该队，确认不得发加入或普通出征', async () => {
  const { h, path, list, draft } = await rosterFixture()
  await draft()
  h.http.overrides.set(path, list())
  await h.root.refresh('rallies')
  await h.root.confirmMarch()
  assert.deepEqual(h.http.calls.filter(c => c.method === 'POST').map(c => c.path), [])
})

test('集结时序：加入回执已标明自己在队时，旧加入点击不能重新开编成', async () => {
  const { h, id } = await rosterFixture('member')
  await h.root.beginRallyCompose(id)
  assert.notEqual(h.lastCompose?.targetId, id)
})

async function rosterRetry(action: 'list' | 'quit' | 'cancel', relogin: 'same' | 'other' | 'none') {
  let enter!: () => void, resume!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  const { h, id, me, path, list, row } = await rosterFixture(action === 'cancel' ? 'leader' : 'member',
    async () => { enter(); await gate })
  h.http.overrides.set(path, action === 'cancel' ? list() : list(row))
  const get = h.http.get.bind(h.http), post = h.http.post.bind(h.http)
  const keys: unknown[] = []
  h.http.get = async (url, headers) => {
    if (action === 'list' && new URL(url).pathname === path && keys.push('read') === 1) throw new Error('合成断连')
    return get(url, headers)
  }
  h.http.post = async (url, body, headers) => {
    if (new URL(url).pathname === '/rally/' + action) {
      keys.push((JSON.parse(body) as { requestId: unknown }).requestId)
      if (keys.length === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const pending = action === 'list' ? h.root.refresh('rallies')
    : action === 'quit' ? h.root.quitRally(id) : h.root.cancelRally(id)
  await entered
  if (relogin !== 'none') assert.equal(await powerSessionLogin(h, relogin === 'same' ? me : randomUUID()), true)
  const before = [h.errors.length, h.events.length]
  resume()
  await pending
  if (relogin === 'none') {
    assert.equal(keys.length, 2)
    assert.ok(keys[0])
    assert.equal(keys[0], keys[1])
    assert.equal(h.http.countOf(path), 1)
    assert.deepEqual(h.lastRallies?.source.rallies, action === 'cancel' ? [] : [row])
  } else {
    assert.deepEqual([keys.length, h.errors.length, h.events.length], [1, ...before])
  }
}

test('集结时序：名单退避中同号重登停止重发', () => rosterRetry('list', 'same'))
test('集结时序：退出退避中换号停止重发', () => rosterRetry('quit', 'other'))
test('集结时序：取消退避中同号重登停止重发', () => rosterRetry('cancel', 'same'))


test('集结复核：同会话名单退避允许重读', () => rosterRetry('list', 'none'))
test('集结复核：同会话退出重发沿用幂等键，返回可加入行', () => rosterRetry('quit', 'none'))
test('集结复核：同会话取消重发沿用幂等键，名单为空', () => rosterRetry('cancel', 'none'))

test('集结复核：较新的名单读取失败时只报这一次，旧成功不能覆盖当前行', async () => {
  const { h, path, list } = await rosterFixture()
  const before = h.lastRallies
  const errors = h.errors.length
  h.http.queueResponses(path, list())
  const release = h.http.hold(path)
  const old = h.root.refresh('rallies')
  h.http.failPaths.add(path)
  await h.root.refresh('rallies')
  h.http.failPaths.delete(path)
  release()
  await old
  assert.equal(h.errors.length, errors + 1)
  assert.equal(h.lastRallies, before)
})

test('集结复核：退出单队保留原位且先于补读生效，更早的名单迟回也不能覆盖', async () => {
  const { h, path, list, row, joined, id } = await rosterFixture('member')
  const other = { ...row, rallyId: randomUUID() }
  h.http.queueResponses(path, list(joined, other), list(joined), list(row, other))
  await h.root.refresh('rallies')
  const resumeOld = h.http.hold(path)
  const old = h.root.refresh('rallies')
  const resumeNew = h.http.hold(path)
  const pending = h.root.quitRally(id)
  await new Promise<void>(resolve => setImmediate(resolve))
  resumeOld()
  await old
  const during = h.lastRallies
  resumeNew()
  await pending
  assert.deepEqual(during?.source, list(row, other))
  assert.deepEqual(h.lastRallies?.source, list(row, other))
})

test('集结复核：最新名单满员禁止旧确认，退回一名后可重新编成并加入', async () => {
  const { h, path, list, row, joined, draft } = await rosterFixture()
  await draft()
  h.http.queueResponses(path, list({ ...row, joinedCount: row.maxMembers }), list(row), list(joined))
  await h.root.refresh('rallies')
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/rally/join'), 0)
  h.root.cancelMarchCompose()
  await h.root.refresh('rallies')
  await draft()
  await h.root.confirmMarch()
  assert.equal(h.http.countOf('/rally/join'), 1)
  assert.deepEqual(h.lastRallies?.source, list(joined))
})

async function rosterDoubleTap(action: 'quit' | 'cancel') {
  const { h, id, path, list, row } = await rosterFixture(action === 'quit' ? 'member' : 'leader')
  const route = '/rally/' + action
  h.http.overrides.set(path, action === 'quit' ? list(row) : list())
  const resume = h.http.hold(route)
  const tap = () => action === 'quit' ? h.root.quitRally(id) : h.root.cancelRally(id)
  const first = tap()
  const second = tap()
  const sent = h.http.calls.filter(c => c.path === route)
  resume()
  await Promise.all([first, second])
  assert.equal(sent.length, 1)
  assert.equal(h.http.countOf(path), 1)
  assert.equal(h.lastRallies?.source.rallies.length, action === 'quit' ? 1 : 0)
}

test('集结边界：同一队退出未决时第二次点击不再发新请求', () => rosterDoubleTap('quit'))
test('集结边界：同一队取消未决时第二次点击不再发新请求', () => rosterDoubleTap('cancel'))

test('集结边界：退出被拒后允许重新点击并发起新的操作', async () => {
  const { h, id, path, row, list } = await rosterFixture('member')
  h.http.failPaths.add('/rally/quit')
  const before = h.errors.length
  await h.root.quitRally(id)
  assert.equal(h.errors.length, before + 1)
  assert.equal(h.http.countOf(path), 0)
  h.http.failPaths.delete('/rally/quit')
  h.http.overrides.set(path, list(row))
  await h.root.quitRally(id)
  const keys = h.http.calls.filter(c => c.path === '/rally/quit').map(c => c.body.requestId)
  assert.equal(keys.length, 2)
  assert.ok(keys[0] && keys[1] && keys[0] !== keys[1])
  assert.deepEqual(h.lastRallies?.source, list(row))
})

test('集结边界：同队取消未决不影响另一队退出', async () => {
  const { h, id, me, row, path, list } = await rosterFixture('leader')
  const other = { ...row, initiatorId: String(randomUUID()), rallyId: String(randomUUID()) }
  const member = { ...other, members: [other.initiatorId, me], joinedCount: 2 }
  h.http.queueResponses(path, list(row, member), list(row, other), list(other))
  h.http.overrides.set('/rally/quit', { rally: other, serverNow: SERVER_NOW })
  await h.root.refresh('rallies')
  const resume = h.http.hold('/rally/cancel')
  const first = h.root.cancelRally(id)
  await h.root.quitRally(other.rallyId)
  const during = h.lastRallies
  resume()
  await first
  assert.deepEqual(during?.source, list(row, other))
  assert.deepEqual(h.lastRallies?.source, list(other))
  assert.equal(h.http.countOf('/rally/quit'), 1)
  assert.equal(h.http.countOf('/rally/cancel'), 1)
})

test('集结边界：同号重登可操作原队，旧操作结束不得放开新会话的重入限制', async () => {
  const { h, id, me, path, list } = await rosterFixture('leader')
  const route = '/rally/cancel'
  const resumeOld = h.http.hold(route)
  const old = h.root.cancelRally(id)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.refresh('rallies')
  const resumeNew = h.http.hold(route)
  const current = h.root.cancelRally(id)
  assert.equal(h.http.countOf(route), 2)
  resumeOld()
  await old
  const repeat = h.root.cancelRally(id)
  const count = h.http.countOf(route)
  h.http.overrides.set(path, list())
  resumeNew()
  await Promise.all([current, repeat])
  assert.equal(count, 2)
  assert.equal(h.http.countOf(path), 2)
  assert.equal(h.lastRallies?.source.rallies.length, 0)
})

// 小队发现的入口和社交刷新可以同时等待同一份名单。用传输闸门决定回包次序。
async function squadDiscoveryFixture(delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const id = String(randomUUID()), me = String(randomUUID())
  const path = '/squad/list', join = '/squad/join'
  const summary = { ...summaryBody(), squad: { id, name: '青松队', memberCount: 3 } }
  const list = (full: boolean) => ({
    squads: [{ id, name: '青松队', level: 1, memberCount: full ? 4 : 2, memberCap: 4, full }],
    total: 1, limit: 20, serverNow: SERVER_NOW,
  })
  h.http.overrides.set('/social/summary', summaryBody())
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set(path, list(false))
  h.http.overrides.set(join, summary)
  assert.equal(await powerSessionLogin(h, me), true)
  assert.equal(h.http.countOf(path), 0)
  await h.root.loadSocialDiscovery()
  assert.deepEqual(h.errors, [])
  assert.equal(h.lastSquadDiscovery?.rows[0]?.id, id)
  h.http.calls.length = 0
  const buttons = () => h.lastSquadDiscovery?.rows.map(r => r.actionText)
  return { h, me, id, path, join, summary, list, buttons }
}

test('小队发现：进页慢回不能把社交刷新后的满员队改回可加入', async () => {
  const { h, path, list, id, join, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.overrides.set(path, list(true))
  await h.root.refresh('social')
  assert.deepEqual(buttons(), ['已满'])
  hold.release()
  await old
  const visible = buttons()
  await h.root.joinSquad(id)
  assert.deepEqual([visible, h.http.countOf(join)], [['已满'], 0])
})

test('小队发现：社交刷新先读到的旧行不能覆盖再次进页的满员行', async () => {
  const { h, path, list, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.refresh('social')
  await hold.waiting
  h.http.overrides.set(path, list(true))
  await h.root.loadSocialDiscovery()
  hold.release()
  await old
  assert.deepEqual(buttons(), ['已满'])
})

test('小队发现：旧进页名单晚于已入队摘要时不能重绘或再发加入', async () => {
  const { h, path, summary, id, join, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.overrides.set('/social/summary', summary)
  await h.root.refresh('social')
  assert.deepEqual(buttons(), [])
  hold.release()
  await old
  const visible = buttons()
  await h.root.joinSquad(id)
  assert.deepEqual([visible, h.http.countOf(join), h.http.countOf(path)], [[], 0, 1])
})

test('小队发现：联盟发现仍在等待时已入队，旧流程不得继续发小队查询', async () => {
  const { h, path, summary, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, '/alliance/list')
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.overrides.set('/social/summary', summary)
  await h.root.refresh('social')
  hold.release()
  await old
  assert.deepEqual([buttons(), h.http.countOf(path)], [[], 0])
})

test('小队发现：进页失败晚到不能清除新名单或上报过时错误', async () => {
  const { h, path, list, buttons } = await squadDiscoveryFixture()
  h.http.failPaths.add(path)
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.failPaths.delete(path)
  h.http.overrides.set(path, list(true))
  await h.root.refresh('social')
  const before = [h.errors.length, h.events.length]
  hold.release()
  await old
  assert.deepEqual([buttons(), h.errors.length, h.events.length], [['已满'], ...before])
})

test('小队发现：同号重登后新名单不受旧进页失效回执干扰', async () => {
  const { h, path, me, list, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.overrides.set(path, list(true))
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  const before = [h.errors.length, h.events.length]
  hold.release()
  await old
  assert.deepEqual([buttons(), h.errors.length, h.events.length], [['已满'], ...before])
})

test('小队发现：登录未决和被拒都应撤销旧行及其点击资格', async () => {
  const { h, id, join, buttons } = await squadDiscoveryFixture()
  const next = String(randomUUID())
  const hold = holdConcurrentLogin(h, next, concurrentLoginReply('biz', next, 3))
  const login = powerSessionLogin(h, next)
  await hold.waiting
  const pending = buttons()
  await h.root.joinSquad(id)
  hold.release()
  assert.equal(await login, false)
  await h.root.joinSquad(id)
  assert.deepEqual([pending, buttons(), h.http.countOf(join)], [[], [], 0])
})

test('小队发现：旧账号加入成功迟回不向新账号报错或触发补读', async () => {
  const { h, id, join } = await squadDiscoveryFixture()
  const release = h.http.hold(join)
  const pending = h.root.joinSquad(id)
  assert.equal(h.http.countOf(join), 1)
  assert.equal(await powerSessionLogin(h), true)
  const status = () => [h.http.countOf('/social/summary'), h.errors.length, h.events.length]
  const before = status()
  release()
  await pending
  assert.deepEqual(status(), before)
})

test('小队发现：加入成功后补读摘要失败也不能继续用旧行入队', async () => {
  const { h, id, join, buttons } = await squadDiscoveryFixture()
  h.http.failPaths.add('/social/summary')
  await h.root.joinSquad(id)
  const after = buttons()
  await h.root.loadSocialDiscovery()
  await h.root.joinSquad(id)
  assert.deepEqual([after, buttons(), h.http.countOf(join)], [[], [], 1])
})

test('小队发现：加入未决时连点不能发出两个独立请求', async () => {
  const { h, id, join, summary } = await squadDiscoveryFixture()
  const release = h.http.hold(join)
  const first = h.root.joinSquad(id)
  const second = h.root.joinSquad(id)
  h.http.overrides.set('/social/summary', summary)
  release()
  await Promise.all([first, second])
  assert.equal(h.http.countOf(join), 1)
})

async function squadDiscoveryRetry(action: 'list' | 'join', change: 'same' | 'other' | 'none') {
  let start!: () => void, resume!: () => void
  const paused = new Promise<void>(resolve => { start = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  const { h, id, me, path, join, summary } = await squadDiscoveryFixture(async () => { start(); await gate })
  const get = h.http.get.bind(h.http), post = h.http.post.bind(h.http)
  const owners: Array<string | undefined> = [], keys: string[] = []
  h.http.get = async (url, headers = {}) => {
    if (action === 'list' && new URL(url).pathname === path) {
      owners.push(headers['X-Player-Id'])
      if (owners.length === 1) throw new Error('小队名单合成断连')
    }
    return get(url, headers)
  }
  h.http.post = async (url, body, headers = {}) => {
    if (new URL(url).pathname === join) {
      owners.push(headers['X-Player-Id'])
      keys.push((JSON.parse(body) as { requestId: string }).requestId)
      if (owners.length === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const pending = action === 'list' ? h.root.loadSocialDiscovery() : h.root.joinSquad(id)
  await paused
  // 新会话已有队，预取不发名单。观测到的第二次请求只能是旧操作重试。
  h.http.overrides.set('/social/summary', summary)
  if (change !== 'none') assert.equal(await powerSessionLogin(h, change === 'same' ? me : randomUUID()), true)
  const before = h.errors.length
  resume()
  await pending
  assert.deepEqual(owners, change === 'none' ? [me, me] : [me])
  assert.equal(h.errors.length, before)
  if (action === 'join' && change === 'none') {
    assert.ok(keys[0])
    assert.equal(keys[0], keys[1])
  }
}

test('小队退避：名单断连退避中换号不重发', () => squadDiscoveryRetry('list', 'other'))
test('小队退避：名单断连退避中同号重登不重发', () => squadDiscoveryRetry('list', 'same'))
test('小队退避：加入退避中换号不重发', () => squadDiscoveryRetry('join', 'other'))
test('小队退避：加入退避中同号重登不重发', () => squadDiscoveryRetry('join', 'same'))

test('小队补验：同会话名单断连可按原身份重试', () => squadDiscoveryRetry('list', 'none'))
test('小队补验：同会话加入遇到 503 沿用同一个请求号', () => squadDiscoveryRetry('join', 'none'))

test('小队补验：业务拒绝后显式重试使用新请求号，成功回执先于补读撤行', async () => {
  const { h, id, join, buttons, summary } = await squadDiscoveryFixture()
  h.http.failPaths.add(join)
  await h.root.joinSquad(id)
  assert.equal(h.errors.length, 1)
  h.http.failPaths.delete(join)
  h.http.overrides.set('/social/summary', summary)
  const hold = holdMigrationRead(h.http, '/social/summary')
  const again = h.root.joinSquad(id)
  await hold.waiting
  const pending = buttons()
  hold.release()
  await again
  const keys = h.http.calls.filter(c => c.path === join).map(c => c.body.requestId)
  assert.equal(keys.length, 2)
  assert.notEqual(keys[0], keys[1])
  assert.deepEqual([pending, buttons()], [[], []])
})

test('小队补验：重登可重新加入，旧回执不能解除新操作的连点保护', async () => {
  const { h, id, me, join, summary } = await squadDiscoveryFixture()
  const releaseOld = h.http.hold(join)
  const old = h.root.joinSquad(id)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  const releaseNew = h.http.hold(join)
  const current = h.root.joinSquad(id)
  assert.equal(h.http.countOf(join), 2)
  releaseOld()
  await old
  await h.root.joinSquad(id)
  h.http.overrides.set('/social/summary', summary)
  releaseNew()
  await current
  assert.deepEqual([h.http.countOf(join), h.errors.length], [2, 0])
})

test('小队补验：已入队摘要先到，互助仍未返回时就撤下旧行', async () => {
  const { h, id, join, summary, buttons } = await squadDiscoveryFixture()
  h.http.overrides.set('/social/summary', summary)
  const hold = holdMigrationRead(h.http, '/social/helpRequests')
  const pending = h.root.refresh('social')
  await hold.waiting
  const shown = buttons()
  await h.root.joinSquad(id)
  hold.release()
  await pending
  assert.deepEqual([shown, h.http.countOf(join)], [[], 0])
})

test('小队补验：新名单读取失败时不恢复旧可加入行，重读正常后可加入', async () => {
  const { h, path, join, id, summary, buttons } = await squadDiscoveryFixture()
  const hold = holdMigrationRead(h.http, path)
  const old = h.root.loadSocialDiscovery()
  await hold.waiting
  h.http.failPaths.add(path)
  await h.root.refresh('social')
  hold.release()
  await old
  await h.root.joinSquad(id)
  assert.deepEqual([buttons(), h.lastSquadDiscovery?.notice, h.http.countOf(join), h.errors.length],
    [[], '可加入小队读取中', 0, 1])
  h.http.failPaths.delete(path)
  await h.root.loadSocialDiscovery()
  h.http.overrides.set('/social/summary', summary)
  await h.root.joinSquad(id)
  assert.equal(h.http.countOf(join), 1)
})

// 申请成功不代表入盟。两行分属不同联盟，用来区分目标防重和整页锁定。
async function allianceApplyFixture(delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const me = String(randomUUID()), first = String(randomUUID()), other = String(randomUUID())
  const path = '/alliance/list', apply = '/alliance/apply'
  const list = (applied = false) => ({
    alliances: [first, other].map((id, i) => ({
      id, name: i === 0 ? '松山' : '青峰', tag: i === 0 ? '松' : '峰', level: 1,
      memberCount: 2, memberCap: 20, full: false, applied: i === 0 && applied,
    })),
    total: 2, limit: 20, serverNow: SERVER_NOW,
  })
  const joined = { ...summaryBody(), alliance: { id: other, name: '青峰', tag: '峰', memberCount: 3 } }
  h.http.overrides.set('/social/summary', summaryBody())
  h.http.overrides.set('/social/permissions', permissionBody())
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set(path, list())
  h.http.overrides.set(apply, summaryBody())
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  const buttons = () => h.lastDiscovery?.rows.map(r => r.actionText)
  const sends = () => h.http.calls.filter(c => c.path === apply)
  assert.deepEqual(buttons(), ['申请加入', '申请加入'])
  assert.deepEqual(h.errors, [])
  h.http.calls.length = 0
  return { h, me, first, other, path, apply, joined, list, buttons, sends }
}

test('申请防重：登录等待及失败都撤销可申请行', async () => {
  const { h, first, sends, buttons } = await allianceApplyFixture()
  const next = String(randomUUID())
  const hold = holdConcurrentLogin(h, next, concurrentLoginReply('biz', next, 3))
  const pending = powerSessionLogin(h, next)
  await hold.waiting
  const during = buttons()
  await h.root.applyToAlliance(first)
  hold.release()
  assert.equal(await pending, false)
  await h.root.applyToAlliance(first)
  assert.deepEqual([during, buttons(), sends().length], [[], [], 0])
})

test('申请防重：同盟连点合并，异盟可同时申请', async () => {
  const { h, first, other, apply, sends } = await allianceApplyFixture()
  const release = h.http.hold(apply)
  const requests = [first, first, other].map(id => h.root.applyToAlliance(id))
  const sent = sends().map(call => call.body.allianceId)
  release()
  await Promise.all(requests)
  assert.deepEqual(sent, [first, other])
})

test('申请防重：申请成功但摘要补读失败时只停用目标行', async () => {
  const { h, first, sends, buttons } = await allianceApplyFixture()
  h.http.failPaths.add('/social/summary')
  await h.root.applyToAlliance(first)
  const after = buttons()
  await h.root.applyToAlliance(first)
  assert.deepEqual([after, sends().length], [['已申请', '申请加入'], 1])
})

test('申请防重：申请前已发出的名单迟回不能恢复已申请行', async () => {
  const { h, first, path, sends, buttons } = await allianceApplyFixture()
  const wait = holdMigrationRead(h.http, path)
  const read = h.root.loadSocialDiscovery()
  await wait.waiting
  h.http.failPaths.add('/social/summary')
  await h.root.applyToAlliance(first)
  wait.release()
  await read
  await h.root.applyToAlliance(first)
  assert.deepEqual([buttons(), sends().length], [['已申请', '申请加入'], 1])
})

test('申请复核：已入盟摘要返回后不等成员同步就要撤行', async () => {
  const { h, first, joined, sends, buttons } = await allianceApplyFixture()
  h.http.overrides.set('/social/summary', joined)
  const post = h.http.post.bind(h.http)
  const release = h.http.hold('/alliance/sync')
  let signal!: () => void
  const syncing = new Promise<void>(resolve => { signal = resolve })
  h.http.post = (url, body, headers) => {
    if (new URL(url).pathname === '/alliance/sync') signal()
    return post(url, body, headers)
  }
  const refresh = h.root.refresh('social')
  await syncing
  const shown = buttons()
  const attempt = h.root.applyToAlliance(first)
  release()
  await Promise.all([attempt, refresh])
  assert.deepEqual([shown, buttons(), sends().length], [[], [], 0])
})

test('申请复核：旧申请成功迟回不能给新账号发起补读', async () => {
  const { h, first, apply } = await allianceApplyFixture()
  const release = h.http.hold(apply)
  const old = h.root.applyToAlliance(first)
  assert.equal(await powerSessionLogin(h), true)
  const status = () => [h.http.calls.length, h.errors.length, h.events.length]
  const before = status()
  release()
  await old
  assert.deepEqual(status(), before)
})

async function allianceApplyRefusal(code: number, expected: string[]) {
  const { h, first, buttons, sends } = await allianceApplyFixture()
  h.http.bizFailNext = { code, msg: '申请受限', detail: null }
  await h.root.applyToAlliance(first)
  const after = buttons()
  await h.root.applyToAlliance(first)
  assert.deepEqual([after, sends().length, h.errors.length], [expected, 1, 1])
}

test('申请复核：明确已申请只停用本盟', () => allianceApplyRefusal(10022, ['已申请', '申请加入']))
test('申请复核：明确满员只停用本盟', () => allianceApplyRefusal(10012, ['已满', '申请加入']))
test('申请复核：明确已经入盟撤销全部申请行', () => allianceApplyRefusal(10011, []))

async function allianceApplyBackoff(action: 'list' | 'apply', change: 'same' | 'other' | 'none') {
  let signal!: () => void, resume!: () => void
  const paused = new Promise<void>(resolve => { signal = resolve })
  const gate = new Promise<void>(resolve => { resume = resolve })
  const { h, me, first, path, apply, joined, list } = await allianceApplyFixture(async () => { signal(); await gate })
  const get = h.http.get.bind(h.http), post = h.http.post.bind(h.http)
  const owners: (string | undefined)[] = [], keys: string[] = []
  h.http.get = async (url, headers = {}) => {
    if (action === 'list' && new URL(url).pathname === path) {
      owners.push(headers['X-Player-Id'])
      if (owners.length === 1) throw new Error('合成联盟列表断连')
    }
    return get(url, headers)
  }
  h.http.post = async (url, body, headers = {}) => {
    if (new URL(url).pathname === apply) {
      owners.push(headers['X-Player-Id'])
      keys.push((JSON.parse(body) as { requestId: string }).requestId)
      if (owners.length === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const pending = action === 'list' ? h.root.loadSocialDiscovery() : h.root.applyToAlliance(first)
  await paused
  if (change !== 'none') {
    h.http.overrides.set('/social/summary', joined)
    assert.equal(await powerSessionLogin(h, change === 'same' ? me : randomUUID()), true)
  } else h.http.overrides.set(path, list(true))
  const before = h.errors.length
  resume()
  await pending
  assert.deepEqual(owners, change === 'none' ? [me, me] : [me])
  assert.equal(h.errors.length, before)
  if (change === 'none' && action === 'apply') {
    assert.ok(keys[0])
    assert.equal(keys[0], keys[1])
  }
}

test('申请复核：名单断连同号重登不重发', () => allianceApplyBackoff('list', 'same'))
test('申请复核：名单断连切号不重发', () => allianceApplyBackoff('list', 'other'))
test('申请复核：申请退避同号重登不重发', () => allianceApplyBackoff('apply', 'same'))
test('申请复核：申请退避切号不重发', () => allianceApplyBackoff('apply', 'other'))

test('申请补充：同会话名单断连仍能重试', () => allianceApplyBackoff('list', 'none'))
test('申请补充：同会话申请遇到 503 沿用请求号', () => allianceApplyBackoff('apply', 'none'))

test('申请补充：通用幂等冲突不推断已申请，显式重试换请求号', async () => {
  const { h, first, buttons, sends, path, list } = await allianceApplyFixture()
  h.http.bizFailNext = { code: 1002, msg: '请求重复提交', detail: null }
  await h.root.applyToAlliance(first)
  assert.deepEqual(buttons(), ['申请加入', '申请加入'])
  assert.equal(h.errors.length, 1)
  h.http.overrides.set(path, list(true))
  await h.root.applyToAlliance(first)
  assert.equal(sends().length, 2)
  const [firstRequest, retry] = sends()
  assert.ok(firstRequest && retry)
  assert.notEqual(firstRequest.body.requestId, retry.body.requestId)
  assert.deepEqual(buttons(), ['已申请', '申请加入'])
})

test('申请补充：重登后旧回执不能解锁新申请或触发补读', async () => {
  const { h, me, first, apply, sends, path, list } = await allianceApplyFixture()
  const releaseOld = h.http.hold(apply)
  const old = h.root.applyToAlliance(first)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  const releaseNew = h.http.hold(apply)
  const current = h.root.applyToAlliance(first)
  const before = h.http.countOf('/social/summary')
  releaseOld()
  await old
  const duplicate = h.root.applyToAlliance(first)
  const status = [sends().length, h.http.countOf('/social/summary')]
  h.http.overrides.set(path, list(true))
  releaseNew()
  await Promise.all([current, duplicate])
  assert.deepEqual(status, [2, before])
  assert.equal(h.http.countOf('/social/summary'), before + 1)
})

test('申请补充：已入盟拒绝后旧摘要和进页不能解锁，新摘要可恢复', async () => {
  const { h, first, buttons, path } = await allianceApplyFixture()
  const wait = holdMigrationRead(h.http, '/social/summary')
  const pending = h.root.refresh('social')
  await wait.waiting
  h.http.bizFailNext = { code: 10011, msg: '已经入盟', detail: null }
  await h.root.applyToAlliance(first)
  wait.release()
  await pending
  await h.root.loadSocialDiscovery()
  assert.deepEqual([buttons(), h.http.countOf(path)], [[], 0])
  await h.root.refresh('social')
  assert.deepEqual([buttons(), h.http.countOf(path)], [['申请加入', '申请加入'], 1])
})

test('申请补充：补读列表失败不能重新发单，恢复后按新名单开放', async () => {
  const { h, first, path, buttons, sends } = await allianceApplyFixture()
  h.http.failPaths.add(path)
  await h.root.applyToAlliance(first)
  await h.root.applyToAlliance(first)
  assert.deepEqual([buttons(), sends().length], [[], 1])
  h.http.failPaths.delete(path)
  await h.root.loadSocialDiscovery()
  assert.deepEqual(buttons(), ['申请加入', '申请加入'])
})

test('申请补充：两盟回执逆序并且补读失败时保留两条申请结论', async () => {
  const { h, first, other, apply, buttons, sends } = await allianceApplyFixture()
  h.http.failPaths.add('/social/summary')
  const release = h.http.hold(apply)
  const pending = h.root.applyToAlliance(first)
  await h.root.applyToAlliance(other)
  const during = buttons()
  release()
  await pending
  assert.deepEqual(during, ['申请加入', '已申请'])
  assert.deepEqual(buttons(), ['已申请', '已申请'])
  assert.deepEqual(sends().map(c => c.body.allianceId), [first, other])
})

test('申请补充：旧申请被拒时新账号不报错也不改行', async () => {
  const { h, first, apply, buttons } = await allianceApplyFixture()
  const release = h.http.hold(apply)
  const pending = h.root.applyToAlliance(first)
  assert.equal(await powerSessionLogin(h), true)
  await h.root.loadSocialDiscovery()
  h.http.bizFailNext = { code: 10022, msg: '已申请', detail: null }
  const before = [buttons(), h.errors.length, h.events.length]
  release()
  await pending
  assert.deepEqual([buttons(), h.errors.length, h.events.length], before)
})

async function reviewDecisionFixture(delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const me = String(randomUUID()), applicant = String(randomUUID()), other = String(randomUUID())
  const summary = { ...summaryBody(), alliance: { id: String(randomUUID()), name: '春山', tag: '春', memberCount: 2 } }
  const review = '/alliance/review', path = '/alliance/applications'
  h.http.overrides.set('/social/summary', summary)
  h.http.overrides.set('/social/permissions', { ...permissionBody(), permissions: ['APPROVE_APPLICATION'] })
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set(path, {
    applicants: [applicant, other].map((playerId, index) => ({
      playerId, nickname: index === 0 ? '秋叶' : '霜华', mainCityLevel: 3,
    })), total: 2, limit: 50, serverNow: SERVER_NOW,
  })
  h.http.overrides.set(review, summary)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  assert.deepEqual(h.lastApplications?.rows.map(r => r.id), [applicant, other])
  assert.deepEqual(h.errors, [])
  h.http.calls.length = 0
  const decisions = () => h.http.calls.filter(c => c.path === review).map(c => [c.body.applicantId, c.body.approve])
  return { h, me, applicant, other, review, path, decisions }
}

async function concurrentDecisions(approve: boolean) {
  const { h, applicant, other, review, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const pending = [
    h.root.reviewApplication(applicant, approve), h.root.reviewApplication(applicant, !approve),
    h.root.reviewApplication(applicant, approve), h.root.reviewApplication(other, !approve),
  ]
  const sent = decisions()
  release()
  await Promise.all(pending)
  assert.deepEqual(sent, [[applicant, approve], [other, !approve]])
}

test('入盟决策：批准未决不能再拒绝或重复批准，其他申请人可审', () => concurrentDecisions(true))
test('入盟决策：拒绝未决不能再批准或重复拒绝，其他申请人可审', () => concurrentDecisions(false))

test('入盟决策：同号重登后旧审批回执不补读或解除新审批保护', async () => {
  const { h, me, applicant, review, decisions } = await reviewDecisionFixture()
  const releaseOld = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, true)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialDiscovery()
  const releaseNew = h.http.hold(review)
  const fresh = h.root.reviewApplication(applicant, false)
  const before = h.http.countOf('/social/summary')
  releaseOld()
  await old
  const duplicate = h.root.reviewApplication(applicant, true)
  const seen = [decisions(), h.http.countOf('/social/summary')]
  releaseNew()
  await Promise.all([fresh, duplicate])
  assert.deepEqual(seen, [[[applicant, true], [applicant, false]], before])
  assert.equal(h.http.countOf('/social/summary'), before + 1)
})

async function reviewDecisionRetry(change: 'same' | 'other' | 'none') {
  let begin!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const wait = new Promise<void>(resolve => { release = resolve })
  const { h, me, applicant, review } = await reviewDecisionFixture(async () => { begin(); await wait })
  const post = h.http.post.bind(h.http)
  const attempts: Array<[string | undefined, string]> = []
  h.http.post = async (url, body, headers = {}) => {
    if (new URL(url).pathname === review) {
      attempts.push([headers['X-Player-Id'], body])
      if (attempts.length === 1) return { status: 503, bodyText: '' }
    }
    return post(url, body, headers)
  }
  const decision = h.root.reviewApplication(applicant, false)
  await started
  if (change !== 'none') assert.equal(await powerSessionLogin(h, change === 'same' ? me : randomUUID()), true)
  const before = h.errors.length
  release()
  await decision
  assert.equal(attempts[0]?.[0], me)
  assert.equal(attempts.length, change === 'none' ? 2 : 1)
  if (change === 'none') assert.deepEqual(attempts[0], attempts[1])
  assert.equal(h.errors.length, before)
}

test('入盟决策：拒绝退避时同号重登不重发', () => reviewDecisionRetry('same'))
test('入盟决策：拒绝退避时切换账号不重发', () => reviewDecisionRetry('other'))

test('入盟决策补充：同会话重试保留审核人、申请人、决定和请求号', () => reviewDecisionRetry('none'))

test('入盟决策补充：服务繁忙后可重新选择，显式重试换请求号', async () => {
  const { h, review, applicant, decisions } = await reviewDecisionFixture()
  h.http.failPaths.add(review)
  await h.root.reviewApplication(applicant, false)
  assert.equal(h.errors.length, 1)
  h.http.failPaths.delete(review)
  await h.root.reviewApplication(applicant, true)
  assert.deepEqual(decisions(), [[applicant, false], [applicant, true]])
  const keys = h.http.calls.filter(c => c.path === review).map(c => c.body.requestId)
  assert.notEqual(keys[0], keys[1])
})

async function consumedApplication(approve: boolean, truncated: boolean) {
  const { h, path, applicant, other, decisions } = await reviewDecisionFixture()
  if (truncated) {
    h.http.overrides.set(path, { ...h.http.overrides.get(path) as object, total: 7, limit: 2 })
    await h.root.loadSocialDiscovery()
  }
  const rows = () => h.lastApplications?.rows.map(row => row.id)
  assert.deepEqual(rows(), [applicant, other])
  // 旧 GET 已经在路上，审批成功后的摘要又读不到。既不能恢复旧申请，也不能丢掉另一行。
  const release = h.http.hold(path)
  const before = h.http.countOf(path)
  const stale = h.root.loadSocialDiscovery()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf(path), before + 1)
  h.http.failPaths.add('/social/summary')
  await h.root.reviewApplication(applicant, approve)
  const after = [rows(), h.lastApplications?.notice]
  release()
  await stale
  const restored = rows()
  await h.root.reviewApplication(applicant, !approve)
  await h.root.reviewApplication(other, !approve)
  assert.deepEqual(after, [[other], truncated ? '共 6 条待处理，这里只显示前 1 条' : ''])
  assert.deepEqual(restored, [other])
  assert.deepEqual(decisions(), [[applicant, approve], [other, !approve]])
  assert.deepEqual(rows(), [])
  assert.equal(h.lastApplications?.notice, truncated ? '还有 5 条待处理，请刷新名单' : '暂时没有待处理的申请')
  // 之后的新读取可以确认同一个人重新申请，不能按 ID 永久拉黑。
  await h.root.loadSocialDiscovery()
  assert.deepEqual(rows(), [applicant, other])
}

test('审批名单归属：批准后摘要失败，旧读不回填，保留截断总数', () => consumedApplication(true, true))
test('审批名单归属：拒绝后摘要失败，迟回不能恢复可点击行', () => consumedApplication(false, false))

async function reviewBusinessResult(code: number) {
  const { h, applicant, other, decisions } = await reviewDecisionFixture()
  h.http.bizFailNext = { code, msg: code === 10011 ? '你已经在一个联盟里' : '审批未完成', detail: null }
  await h.root.reviewApplication(applicant, true)
  assert.equal(h.errors.length, 1)
  if (code === 10011) assert.match(h.errors[0]![1], /对方|申请人/)
  const lostAccess = code === 10040 || code === 10010
  assert.deepEqual(h.lastApplications?.rows.map(r => r.id), lostAccess ? [] : [other])
  await h.root.reviewApplication(applicant, false)
  if (lostAccess) await h.root.reviewApplication(other, false)
  assert.deepEqual(decisions(), [[applicant, true]])
  assert.deepEqual(h.hintReceipts, code === 10021 ? ['申请不存在或已处理'] : [])
}

test('入盟审批反馈：拒绝已失效的申请，只提示一次且不暴露详情', async () => {
  const { h, applicant, other, review, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const pending = h.root.reviewApplication(applicant, false)
  await h.root.reviewApplication(applicant, true)
  h.http.bizFailNext = { code: 10021, msg: '申请不存在或已处理', detail: 'applicantId=' + applicant }
  release()
  await pending
  await h.root.reviewApplication(applicant, false)
  assert.deepEqual(decisions(), [[applicant, false]])
  assert.deepEqual(h.lastApplications?.rows.map(row => row.id), [other])
  assert.deepEqual(h.hintReceipts, ['申请不存在或已处理'])
})

test('入盟审批反馈：旧账号迟回 10021 不撤新账号同 ID 申请也不提示', async () => {
  const { h, applicant, review, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, true)
  assert.ok(await powerSessionLogin(h))
  await h.root.loadSocialDiscovery()
  const before = h.lastApplications
  assert.equal(before?.rows[0]?.id, applicant)
  h.http.bizFailNext = { code: 10021, msg: '申请不存在或已处理', detail: null }
  release()
  await old
  assert.deepEqual(decisions(), [[applicant, true]])
  assert.equal(h.lastApplications, before)
  assert.deepEqual(h.hintReceipts, [])
  assert.deepEqual(h.errors, [])
})

test('审批名单归属：已由他人处理只撤对应行', () => reviewBusinessResult(10021))
test('审批名单归属：申请人加入别盟不改变自己归属', () => reviewBusinessResult(10011))
test('审批名单归属：满员前服务端已移除申请', () => reviewBusinessResult(10012))
test('审批名单归属：审批时失权撤掉全表', () => reviewBusinessResult(10040))
test('审批名单归属：审批时联盟不存在撤掉全表', () => reviewBusinessResult(10010))

test('审批名单归属：与进页并发的权限更新先于名单，降权时不借旧权限读取', async () => {
  const { h, applicant, path, decisions } = await reviewDecisionFixture()
  h.http.overrides.set('/social/permissions', permissionBody())
  const release = h.http.hold('/social/permissions')
  const gates = h.root.loadSocialGates()
  const discovery = h.root.loadSocialDiscovery()
  await new Promise<void>(resolve => setImmediate(resolve))
  release()
  await Promise.all([gates, discovery])
  await h.root.reviewApplication(applicant, true)
  assert.deepEqual([h.http.countOf(path), h.lastApplications?.rows, decisions()], [0, [], []])
})

test('审批名单归属：摘要刷新先读新权限，降权不再拉名单', async () => {
  const { h, path, applicant, decisions } = await reviewDecisionFixture()
  h.http.overrides.set('/social/permissions', permissionBody())
  await h.root.refresh('social')
  await h.root.reviewApplication(applicant, false)
  assert.deepEqual([h.http.countOf(path), h.lastApplications?.rows, decisions()], [0, [], []])
})

test('审批名单归属：权限断开后在途名单不能回填，恢复权限可重新读取', async () => {
  const { h, path, applicant, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(path)
  const pending = h.root.loadSocialDiscovery()
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(h.http.countOf(path), 1)
  h.http.failPaths.add('/social/permissions')
  await h.root.loadSocialGates()
  const revoked = h.lastApplications?.rows
  release()
  await pending
  await h.root.reviewApplication(applicant, true)
  assert.deepEqual([revoked, h.lastApplications?.rows, decisions()], [[], [], []])
  h.http.failPaths.clear()
  await h.root.loadSocialDiscovery()
  assert.equal(h.lastApplications?.rows[0]?.id, applicant)
})

test('审批名单归属：换盟摘要到达即撤旧行，新盟同 ID 申请不受前盟审批迟回影响', async () => {
  const { h, review, applicant, decisions } = await reviewDecisionFixture()
  const releaseReview = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, false)
  const summary = { ...summaryBody(), alliance: { id: randomUUID(), name: '青岚', tag: '岚', memberCount: 3 } }
  h.http.overrides.set('/social/summary', summary)
  h.http.overrides.set(review, summary)
  const releaseSync = h.http.hold('/alliance/sync')
  const refresh = h.root.refresh('social')
  await new Promise<void>(resolve => setImmediate(resolve))
  const early = h.lastApplications?.rows
  releaseSync()
  await refresh
  const releaseNew = h.http.hold(review)
  const current = h.root.reviewApplication(applicant, true)
  const before = h.http.countOf('/social/summary')
  releaseReview()
  await old
  const seen = [decisions(), h.http.countOf('/social/summary'), h.lastApplications?.rows[0]?.id]
  releaseNew()
  await current
  assert.equal(h.http.countOf('/alliance/sync') > 0, true)
  assert.deepEqual(early, [])
  assert.deepEqual(seen, [[[applicant, false], [applicant, true]], before, applicant])
})

test('审批名单归属：退盟后即使权限接口仍返回旧许可也不拉名单', async () => {
  const { h, path, applicant, decisions } = await reviewDecisionFixture()
  h.http.overrides.set('/social/summary', summaryBody())
  await h.root.refresh('social')
  await h.root.reviewApplication(applicant, true)
  assert.deepEqual([h.http.countOf(path), h.lastApplications?.rows, decisions()], [0, [], []])
})

test('审批名单归属：已退出联盟但摘要暂时失败，不能再批准', async () => {
  const { h, applicant, decisions } = await reviewDecisionFixture()
  h.http.overrides.set('/alliance/leave', summaryBody())
  h.http.failPaths.add('/social/summary')
  await h.root.requestExit('alliance', 'leave')
  await h.root.requestExit('alliance', 'leave')
  await h.root.loadSocialDiscovery()
  await h.root.reviewApplication(applicant, true)
  assert.equal(h.http.countOf('/alliance/leave'), 1)
  assert.deepEqual([h.lastApplications?.rows, decisions()], [[], []])
})

test('审批名单归属：创建政策未读到，重新登录也必须清空审批权与旧名单', async () => {
  const { h, path, applicant, decisions } = await reviewDecisionFixture()
  h.http.failPaths.add('/social/createPolicy')
  await powerSessionLogin(h)
  await h.root.loadSocialDiscovery()
  assert.equal(h.lastApplications?.rows[0]?.id, applicant)
  h.http.overrides.set('/social/permissions', permissionBody())
  const release = h.http.hold('/player/init')
  const login = powerSessionLogin(h)
  const during = [h.lastApplications?.rows, h.lastPermissions?.loaded]
  const before = h.http.countOf(path)
  release()
  assert.ok(await login)
  await h.root.loadSocialDiscovery()
  await h.root.reviewApplication(applicant, false)
  assert.deepEqual(during, [[], false])
  assert.deepEqual([h.http.countOf(path) - before, h.lastApplications?.rows, decisions()], [0, [], []])
})

test('审批名单归属：未展示的申请不允许直接审批', async () => {
  const { h, decisions } = await reviewDecisionFixture()
  await h.root.reviewApplication(randomUUID(), false)
  assert.deepEqual(decisions(), [])
})

test('审批资格边界：转让成功后补读摘要失败，立即撤掉两键并丢弃旧审批', async () => {
  const { h, applicant, other, review, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, true)
  const target = randomUUID()
  h.http.overrides.set('/alliance/transfer', h.http.overrides.get('/social/summary'))
  h.http.failPaths.add('/social/summary')
  await h.root.requestTransfer('alliance', target)
  await h.root.requestTransfer('alliance', target)
  assert.equal(h.http.countOf('/alliance/transfer'), 1)
  const early = h.lastApplications?.rows
  await h.root.reviewApplication(other, false)
  release()
  await old
  assert.deepEqual([early, decisions(), h.http.countOf('/social/summary')], [[], [[applicant, true]], 1])
})

test('审批资格边界：换盟不能合并旧权限请求，原盟授权迟回也不再放行', async () => {
  const { h, applicant, path, decisions } = await reviewDecisionFixture()
  const perms = '/social/permissions'
  const grant = h.http.overrides.get(perms)
  h.http.queueResponses(perms, grant, grant)
  const release = h.http.hold(perms)
  const old = h.root.loadSocialGates()
  h.http.overrides.set(perms, permissionBody())
  h.http.overrides.set('/social/summary', {
    ...summaryBody(), alliance: { id: randomUUID(), name: '松峰', tag: '松', memberCount: 1 },
  })
  const fresh = h.root.refresh('social')
  await new Promise<void>(resolve => setImmediate(resolve))
  const pulled = h.http.countOf(perms)
  release()
  await Promise.all([old, fresh])
  await h.root.reviewApplication(applicant, false)
  assert.deepEqual([pulled, h.lastPermissions?.alliance, h.http.countOf(path), decisions()], [4, permissionBody().permissions, 0, []])
})

async function rosterAccessDenied(code: number) {
  const { h, applicant, path, review, decisions } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, false)
  const get = h.http.get.bind(h.http)
  h.http.get = (url, headers) => {
    if (new URL(url).pathname === path) h.http.bizFailNext = { code, msg: '名单不可读', detail: null }
    return get(url, headers)
  }
  await h.root.loadSocialDiscovery()
  const state = [h.lastApplications?.notice, h.lastPermissions?.alliance, h.http.countOf(path)]
  release()
  await old
  assert.deepEqual(state, ['', [], 1])
  assert.deepEqual([decisions(), h.http.countOf('/social/summary'), h.lastApplications?.rows], [[[applicant, false]], 0, []])
  assert.equal(h.errors.length, 1)
}

test('审批资格边界：读名单时联盟不存在，先前的拒绝回执不能触发补读', () => rosterAccessDenied(10010))
test('审批资格边界：读名单时已失权，先前的拒绝回执不能触发补读', () => rosterAccessDenied(10040))


test('入盟决策补充：切换账号后旧审批迟回不报错、不记失败、不触发读取', async () => {
  const { h, review, applicant } = await reviewDecisionFixture()
  const release = h.http.hold(review)
  const old = h.root.reviewApplication(applicant, true)
  assert.equal(await powerSessionLogin(h), true)
  const state = () => [h.http.calls.length, h.errors.length, h.events.length]
  const before = state()
  release()
  await old
  assert.deepEqual(state(), before)
})

async function rosterReadBackoff(change: 'relogin' | 'switch' | 'stay') {
  let asleep!: () => void, wake!: () => void
  const delayed = new Promise<void>(resolve => { asleep = resolve })
  const wait = new Promise<void>(resolve => { wake = resolve })
  const { h, path, me } = await reviewDecisionFixture(async () => { asleep(); await wait })
  const get = h.http.get.bind(h.http)
  const attempts: Array<string | undefined> = []
  let duringLogin = false
  h.http.get = async (url, headers = {}) => {
    if (!duringLogin && new URL(url).pathname === path) {
      attempts.push(headers['X-Player-Id'])
      if (attempts.length === 1) return { status: 503, bodyText: '' }
    }
    return get(url, headers)
  }
  const reading = h.root.loadSocialDiscovery()
  await delayed
  if (change !== 'stay') {
    duringLogin = true
    assert.equal(await powerSessionLogin(h, change === 'relogin' ? me : randomUUID()), true)
    duringLogin = false
  }
  const before = h.errors.length
  wake()
  await reading
  assert.deepEqual(attempts, change === 'stay' ? [me, me] : [me])
  assert.equal(h.errors.length, before)
}

test('审批名单退避：同号重登后不再读取旧名单', () => rosterReadBackoff('relogin'))
test('审批名单退避：换号后不借用新身份补发旧读取', () => rosterReadBackoff('switch'))
test('审批名单退避：同一登录可用原身份补读', () => rosterReadBackoff('stay'))

// 这六条写口不带组织 ID。确认和退避都必须只属于发起时的登录及那一次入队、入盟。
type MembershipAction = 'leave' | 'disband' | 'transfer'
async function membershipFixture(scope: ExitKey['scope'], action: MembershipAction, delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const me = String(randomUUID()), member = String(randomUUID())
  const path = '/' + scope + '/' + action
  const summary = {
    ...summaryBody(),
    squad: { id: String(randomUUID()), name: '山泉', leaderId: me, members: [] },
    alliance: { id: String(randomUUID()), name: '江水', tag: '江', memberCount: 2 },
  }
  const grant = { ...permissionBody(), permissions: ['TRANSFER_LEADER', 'DISBAND_ALLIANCE', 'DISBAND_SQUAD'] }
  h.http.overrides.set('/social/summary', summary)
  h.http.overrides.set('/social/permissions', grant)
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set(path, action === 'transfer' ? summary : { ...summary, [scope]: null })
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialGates()
  assert.deepEqual(h.errors, [])
  h.http.calls.length = 0
  const press = () => action === 'transfer'
    ? h.root.requestTransfer(scope, member) : h.root.requestExit(scope, action)
  async function changeOrg(revert = false) {
    h.http.overrides.set('/social/summary', revert ? summary : {
      ...summary, [scope]: { ...summary[scope], id: randomUUID() },
    })
    await h.root.refresh('social')
  }
  const sent = () => h.http.calls.filter(c => c.path === path)
  return { h, me, member, scope, path, press, sent, changeOrg, summary, grant }
}

async function membershipBackoff(scope: ExitKey['scope'], action: MembershipAction,
                                 change: 'login' | 'other' | 'org' | 'none') {
  let begin!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { begin = resolve })
  const delayed = new Promise<void>(resolve => { release = resolve })
  const { h, me, member, path, press, changeOrg } = await membershipFixture(scope, action,
    async () => { begin(); await delayed })
  const post = h.http.post.bind(h.http)
  const attempts: Array<[string | undefined, string]> = []
  h.http.post = async (url, body, headers = {}) => {
    if (new URL(url).pathname === path) {
      attempts.push([headers['X-Player-Id'], body])
      if (attempts.length === 1) {
        if (change === 'login') throw new Error('合成断连')
        return { status: 503, bodyText: '' }
      }
    }
    return post(url, body, headers)
  }
  await press()
  const old = press()
  await waiting
  if (change === 'org') { await changeOrg(); await changeOrg(true) }
  if (change === 'login' || change === 'other') {
    assert.equal(await powerSessionLogin(h, change === 'login' ? me : randomUUID()), true)
  }
  const before = h.http.countOf('/social/summary')
  release()
  await old
  assert.equal(attempts[0]?.[0], me)
  assert.equal(attempts.length, change === 'none' ? 2 : 1)
  if (change === 'none') {
    assert.deepEqual(attempts[0], attempts[1])
    const body = JSON.parse(attempts[0]![1])
    assert.ok(body.requestId)
    assert.equal(body.memberId, action === 'transfer' ? member : undefined)
  }
  assert.equal(h.http.countOf('/social/summary'), before + (change === 'none' ? 1 : 0))
  assert.deepEqual([h.net.pendingCount(), h.errors], [0, []])
}

for (const scope of ['squad', 'alliance'] as const) {
  for (const action of ['leave', 'disband', 'transfer'] as const) {
    const title = '组织二次确认：' + scope + '/' + action
    for (const change of ['login', 'other', 'org'] as const) {
      test(title + ' 首按失效 ' + change, async () => {
        const { h, me, press, sent, changeOrg } = await membershipFixture(scope, action)
        await press()
        if (change === 'org') { await changeOrg(); await changeOrg(true) }
        else assert.equal(await powerSessionLogin(h, change === 'login' ? me : randomUUID()), true)
        await press()
        assert.equal(sent().length, 0)
        await press()
        assert.equal(sent().length, 1)
      })
      test(title + ' 退避失效 ' + change, () => membershipBackoff(scope, action, change))
    }
    test(title + ' 同组织原键重试并刷新', () => membershipBackoff(scope, action, 'none'))
    test(title + ' 换动作必须重按', async () => {
      const { h, member, press, sent } = await membershipFixture(scope, action)
      await press()
      if (action === 'transfer') await h.root.requestExit(scope, 'leave')
      else await h.root.requestTransfer(scope, member)
      await press()
      assert.equal(sent().length, 0)
      await press()
      assert.equal(sent().length, 1)
    })
    test(title + ' 未决只发一次，拒绝后可重新确认', async () => {
      const { h, path, press, sent } = await membershipFixture(scope, action)
      await press()
      const release = h.http.hold(path)
      const old = press()
      await press()
      await press()
      const count = sent().length
      h.http.failPaths.add(path)
      release()
      await old
      assert.deepEqual([count, h.errors.length], [1, 1])
      h.http.failPaths.delete(path)
      await press()
      assert.equal(sent().length, 1)
      await press()
      assert.equal(sent().length, 2)
      assert.notEqual(sent()[0]?.body.requestId, sent()[1]?.body.requestId)
    })
    for (const change of ['org', 'other'] as const) {
      for (const result of ['ok', 'biz', 'disconnect'] as const) {
        test(title + ' 迟回 ' + change + '/' + result, async () => {
          const { h, path, press, changeOrg } = await membershipFixture(scope, action)
          const post = h.http.post.bind(h.http)
          let resume!: () => void, attempts = 0
          const blocked = new Promise<void>(resolve => { resume = resolve })
          h.http.post = async (url, body, headers) => {
            if (new URL(url).pathname === path) {
              attempts++
              await blocked
              if (result === 'disconnect') throw new Error('合成迟到断连')
              if (result === 'biz') h.http.failPaths.add(path)
            }
            return post(url, body, headers)
          }
          await press()
          const old = press()
          assert.equal(attempts, 1)
          if (change === 'org') await changeOrg()
          else assert.equal(await powerSessionLogin(h), true)
          const snapshot = () => [h.http.countOf('/social/summary'), h.http.countOf('/social/reddot'),
            h.errors.length, h.net.isOnline(), h.net.pendingCount(), attempts]
          const before = snapshot()
          resume()
          await old
          assert.deepEqual(snapshot(), before)
        })
      }
    }
  }
}

for (const scope of ['squad', 'alliance'] as const) {
  const title = '组织确认边界：' + scope
  for (const action of ['disband', 'transfer'] as const) {
    test(title + ' 失权再授权不能续按 ' + action, async () => {
      const { h, grant, press, sent } = await membershipFixture(scope, action)
      await press()
      h.http.overrides.set('/social/permissions', permissionBody())
      await h.root.loadSocialGates()
      h.http.overrides.set('/social/permissions', grant)
      await h.root.loadSocialGates()
      await press()
      assert.equal(sent().length, 0)
      await press()
      assert.equal(sent().length, 1)
    })
  }
  for (const action of ['leave', 'disband', 'transfer'] as const) {
    test(title + ' 旧回执不能解开新组织的在途保护 ' + action, async () => {
      const { h, path, press, sent, changeOrg } = await membershipFixture(scope, action)
      const first = h.http.hold(path)
      await press()
      const old = press()
      await changeOrg()
      const second = h.http.hold(path)
      await press()
      const fresh = press()
      const count = sent().length
      first()
      await old
      await press()
      await press()
      second()
      await fresh
      assert.deepEqual([count, sent().length], [2, 2])
    })
    test(title + ' 成功后摘要失败也撤回旧管理权限 ' + action, async () => {
      const { h, path, press } = await membershipFixture(scope, action)
      h.http.failPaths.add('/social/summary')
      await press()
      await press()
      assert.equal(h.http.countOf(path), 1)
      assert.equal(h.http.countOf('/social/summary'), 1)
      assert.equal(h.errors.length, 1)
      assert.deepEqual(h.lastPermissions?.[scope], [])
    })
  }
}

for (const scope of ['squad', 'alliance'] as const) {
  const title = '组织独立校验：' + scope
  for (const action of ['leave', 'disband', 'transfer'] as const) {
    test(title + ' 另一层级更换组织不吞掉当前写入 ' + action, async () => {
      const { h, path, press, sent, summary } = await membershipFixture(scope, action)
      const other = scope === 'squad' ? 'alliance' : 'squad'
      const release = h.http.hold(path)
      await press()
      const old = press()
      h.http.overrides.set('/social/summary', {
        ...summary, [other]: { ...summary[other], id: randomUUID() },
      })
      await h.root.refresh('social')
      const before = h.http.countOf('/social/summary')
      release()
      await old
      assert.deepEqual([sent().length, h.http.countOf('/social/summary') - before, h.errors], [1, 1, []])
    })
    test(title + ' 成功前的旧授权不能覆盖已撤回的管理权限 ' + action, async () => {
      const { h, path, press } = await membershipFixture(scope, action)
      const release = h.http.hold('/social/permissions')
      const old = h.root.loadSocialGates()
      h.http.failPaths.add('/social/summary')
      await press()
      await press()
      release()
      await old
      assert.equal(h.http.countOf(path), 1)
      assert.deepEqual(h.lastPermissions?.[scope], [])
    })
  }
}

for (const scope of ['squad', 'alliance'] as const) {
  const title = '组织目标确认：' + scope
  test(title + ' 连换两次目标只能转给最后一次确认的人', async () => {
    const { h, press, sent, member } = await membershipFixture(scope, 'transfer')
    const other = String(randomUUID())
    await press()
    await h.root.requestTransfer(scope, other)
    await press()
    assert.equal(sent().length, 0)
    await press()
    assert.deepEqual(sent().map(c => c.body.memberId), [member])
  })
  test(title + ' 同一成员在另一层级不能沿用首按', async () => {
    const { h, member, press, sent } = await membershipFixture(scope, 'transfer')
    const other = scope === 'squad' ? 'alliance' : 'squad'
    await press()
    await h.root.requestTransfer(other, member)
    await press()
    assert.equal(h.http.countOf('/' + other + '/transfer'), 0)
    assert.equal(sent().length, 0)
    await press()
    assert.deepEqual(sent().map(c => c.body.memberId), [member])
  })
}

// 同一组织先离开再回来、同一玩家重登，都要让旧的人事操作失效。
type MemberCommand = 'squadKick' | 'allianceKick' | 'setRole'

async function memberCommandFixture(command: MemberCommand, delay?: NetDeps['delay']) {
  const h = harness(delay ? { delay } : {})
  const scope = command === 'squadKick' ? 'squad' : 'alliance'
  const me = String(randomUUID()), member = String(randomUUID())
  const path = command === 'setRole' ? '/alliance/setRole' : '/' + scope + '/kick'
  const summary = {
    ...summaryBody(),
    squad: { id: randomUUID(), name: '春水', leaderId: me, members: [] },
    alliance: { id: randomUUID(), name: '青林', tag: '青', memberCount: 2 },
  }
  h.http.overrides.set('/social/summary', summary)
  h.http.overrides.set('/social/permissions', { ...permissionBody(), permissions: ['KICK_MEMBER', 'SET_ROLE'] })
  h.http.overrides.set('/social/createPolicy', createPolicyBody())
  h.http.overrides.set(path, summary)
  assert.equal(await powerSessionLogin(h, me), true)
  await h.root.loadSocialGates()
  assert.deepEqual(h.errors, [])
  h.http.calls.length = 0
  h.events.length = 0
  const send = () => command === 'setRole'
    ? h.root.setAllianceRole(member, 'OFFICER') : h.root.kick(member, scope)
  async function change(kind: 'same' | 'other' | 'org' | 'back' | 'independent') {
    if (kind === 'same' || kind === 'other') {
      assert.equal(await powerSessionLogin(h, kind === 'same' ? me : randomUUID()), true)
      return
    }
    const key = kind === 'independent' ? (scope === 'squad' ? 'alliance' : 'squad') : scope
    h.http.overrides.set('/social/summary', { ...summary, [key]: { ...summary[key], id: randomUUID() } })
    await h.root.refresh('social')
    if (kind === 'back') {
      h.http.overrides.set('/social/summary', summary)
      await h.root.refresh('social')
    }
  }
  const snapshot = () => [h.http.countOf('/social/summary'), h.http.countOf('/social/reddot'),
    h.errors.length, h.net.isOnline(), h.net.pendingCount()]
  return { h, scope, me, member, summary, path, send, change, snapshot }
}

for (const command of ['squadKick', 'allianceKick', 'setRole'] as const) {
  const title = '成员管理迟回：' + command
  for (const state of ['other', 'same', 'org', 'back'] as const) {
    for (const reply of ['ok', 'biz', 'lost'] as const) {
      test(title + ' 旧响应 ' + state + '/' + reply, async () => {
        const { h, send, change, path, snapshot } = await memberCommandFixture(command)
        const post = h.http.post.bind(h.http)
        let release!: () => void, attempts = 0
        const blocked = new Promise<void>(resolve => { release = resolve })
        h.http.post = async (url, body, headers) => {
          if (new URL(url).pathname === path) {
            attempts++
            await blocked
            if (reply === 'lost') throw new Error('合成迟到断连')
            if (reply === 'biz') h.http.failPaths.add(path)
          }
          return post(url, body, headers)
        }
        const old = send()
        assert.equal(attempts, 1)
        await change(state)
        const before = snapshot()
        release()
        await old
        assert.deepEqual([attempts, ...snapshot()], [1, ...before])
      })
    }
  }
  for (const state of ['other', 'same', 'org', 'back', 'independent', 'steady'] as const) {
    test(title + ' 退避 ' + state, async () => {
      let start!: () => void, release!: () => void
      const waiting = new Promise<void>(resolve => { start = resolve })
      const blocked = new Promise<void>(resolve => { release = resolve })
      const { h, me, member, path, send, change } = await memberCommandFixture(command,
        async () => { start(); await blocked })
      const post = h.http.post.bind(h.http)
      const attempts: Array<[string | undefined, string]> = []
      h.http.post = async (url, body, headers = {}) => {
        if (new URL(url).pathname === path) {
          attempts.push([headers['X-Player-Id'], body])
          if (attempts.length === 1) {
            if (state === 'same' || state === 'steady') throw new Error('合成退避')
            return { status: 503, bodyText: '' }
          }
        }
        return post(url, body, headers)
      }
      const old = send()
      await waiting
      if (state !== 'steady') await change(state)
      const summaries = h.http.countOf('/social/summary'), dots = h.http.countOf('/social/reddot')
      release()
      await old
      const live = state === 'steady' || state === 'independent'
      assert.equal(attempts.length, live ? 2 : 1)
      assert.equal(attempts[0]?.[0], me)
      const body = JSON.parse(attempts[0]![1])
      assert.ok(body.requestId)
      assert.equal(body.memberId, member)
      assert.equal(body.role, command === 'setRole' ? 'OFFICER' : undefined)
      if (live) assert.deepEqual(attempts[1], attempts[0])
      assert.equal(h.http.countOf('/social/summary'), summaries + (live ? 1 : 0))
      assert.equal(h.http.countOf('/social/reddot'), dots + (live && command === 'setRole' ? 1 : 0))
      assert.deepEqual([h.net.pendingCount(), h.errors], [0, []])
    })
  }
  test(title + ' 登录中及失败后禁止沿用身份', async () => {
    const { h, path, send } = await memberCommandFixture(command)
    const release = h.http.hold('/player/init')
    h.http.failPaths.add('/player/init')
    const login = powerSessionLogin(h)
    await send()
    release()
    assert.equal(await login, false)
    await send()
    assert.equal(h.http.countOf(path), 0)
    h.http.failPaths.delete('/player/init')
    assert.equal(await powerSessionLogin(h), true)
    await send()
    assert.equal(h.http.countOf(path), 1)
  })
  test(title + ' 当前拒绝只提示一次，下一次独立发包', async () => {
    const { h, send, path, me, member } = await memberCommandFixture(command)
    h.http.failPaths.add(path)
    await send()
    assert.deepEqual([h.errors.length, h.http.countOf('/social/summary')], [1, 0])
    h.http.failPaths.delete(path)
    await send()
    const sent = h.http.calls.filter(c => c.path === path)
    assert.equal(sent.length, 2)
    assert.notEqual(sent[0]?.body.requestId, sent[1]?.body.requestId)
    assert.deepEqual(sent.map(c => [c.headers['X-Player-Id'], c.body.memberId]), [[me, member], [me, member]])
    assert.equal(h.http.countOf('/social/summary'), 1)
    assert.equal(h.errors.length, 1)
  })
}

// 设职成功后的摘要和红点分两次读取，期间换盟不能把旧操作的后半段带进新组织。
for (const path of ['/social/summary', '/social/reddot'] as const) {
  const title = '设职补读：' + path
  for (const state of ['same', 'other', 'org', 'back', 'independent', 'steady'] as const) {
    for (const outcome of ['ok', 'biz'] as const) {
      test(title + ' ' + state + '/' + outcome, async () => {
        const { h, member, send, change } = await memberCommandFixture('setRole')
        let resume!: () => void, entered!: () => void, deliveries = 0
        const blocked = new Promise<void>(resolve => { resume = resolve })
        const started = new Promise<void>(resolve => { entered = resolve })
        const get = h.http.get.bind(h.http)
        h.http.get = async (url, headers) => {
          if (new URL(url).pathname !== path) return get(url, headers)
          h.http.get = get
          const response = await get(url, headers)
          entered()
          await blocked
          if (outcome === 'ok') return response
          return { status: 200, bodyText: JSON.stringify({
            code: 9999, msg: '合成拒绝', data: null, detail: null, serverNow: SERVER_NOW,
          }) }
        }
        const old = send()
        await started
        assert.deepEqual(h.events, [{ name: 'alliance_set_role', params: { memberId: member, role: 'OFFICER' } }])
        if (state !== 'steady') await change(state)
        h.targets.reddot = () => { deliveries++ }
        const errors = h.errors.length, reads = h.http.countOf('/social/reddot')
        resume()
        await old
        const live = state === 'steady' || state === 'independent'
        const summary = path === '/social/summary'
        assert.equal(h.http.countOf('/social/reddot') - reads, live && summary ? 1 : 0)
        assert.equal(deliveries, live && (summary || outcome === 'ok') ? 1 : 0)
        // 其他层级的独立摘要会替代尚在等待的旧摘要。
        const superseded = summary && state === 'independent'
        assert.equal(h.errors.length - errors, live && !superseded && outcome === 'biz' ? 1 : 0)
      })
    }
  }
}

// 写请求已成功，读回时进入退避。换号或同一层级换组织后不能借新的身份重发旧读。
for (const command of ['squadKick', 'allianceKick', 'setRole'] as const) {
  const title = '成员补读退避：' + command
  for (const path of command === 'setRole' ? ['/social/summary', '/social/reddot'] : ['/social/summary']) {
    for (const state of ['same', 'other', 'org', 'back', 'steady'] as const) {
      test(title + ' ' + path + '/' + state, async () => {
        let resume!: () => void, entered!: () => void
        const blocked = new Promise<void>(resolve => { resume = resolve })
        const started = new Promise<void>(resolve => { entered = resolve })
        const { h, me, member, send, change, scope } = await memberCommandFixture(command,
          async () => { entered(); await blocked })
        const get = h.http.get.bind(h.http)
        let changing = false
        const actors: Array<string | undefined> = []
        h.http.get = async (url, headers = {}) => {
          if (!changing && new URL(url).pathname === path) {
            actors.push(headers['X-Player-Id'])
            if (actors.length === 1) return { status: 503, bodyText: '' }
          }
          return get(url, headers)
        }
        const old = send()
        await started
        if (command !== 'setRole') {
          assert.deepEqual(h.events, [{ name: 'member_kick', params: { memberId: member, from: scope } }])
        }
        changing = true
        if (state !== 'steady') await change(state)
        changing = false
        const dots = h.http.countOf('/social/reddot')
        resume()
        await old
        assert.deepEqual(actors, state === 'steady' ? [me, me] : [me])
        const freshDot = state === 'steady' && command === 'setRole'
        assert.equal(h.http.countOf('/social/reddot') - dots, freshDot ? 1 : 0)
        assert.deepEqual([h.net.isOnline(), h.net.pendingCount(), h.errors], [true, 0, []])
      })
    }
  }
}

/** B22 只用本次登录和新生成的消息标识。跨组织时同一个频道键也不能继承旧历史。 */
function b22Rows(channel: string, count: number, hasMore = false) {
  const senderId = randomUUID()
  const messages = Array.from({ length: count }, (_, i) => ({
    messageId: randomUUID(), channel, senderId, senderName: '渡口', content: '消息' + i, sentAt: SERVER_NOW,
  }))
  return { messages, hasMore, historyCap: 200, serverNow: SERVER_NOW }
}

for (const scope of ['squad', 'alliance'] as const) {
  for (const action of ['list', 'send', 'page'] as const) {
    for (const change of ['back', 'independent', 'same', 'other'] as const) {
      test('B22 当前组织 ' + scope + '/' + action + '/' + change, async () => {
        const f = await memberCommandFixture(scope === 'squad' ? 'squadKick' : 'setRole')
        const { h } = f
        const channel = scope === 'squad' ? 'SQUAD' : 'ALLIANCE'
        h.http.overrides.set('/chat/list', b22Rows(channel, 3, true))
        await h.root.selectChatChannel(channel)
        const later = b22Rows(channel, 1)
        const path = action === 'send' ? '/chat/send' : '/chat/list'
        h.http.overrides.set(path, action === 'send'
          ? { message: later.messages[0], serverNow: SERVER_NOW } : later)
        const release = h.http.hold(path)
        const pending = action === 'list' ? h.root.openChat() : action === 'page'
          ? h.root.turnChatPage(1) : h.root.sendChat('晚潮')
        await f.change(change)
        const before = h.lastChat
        release()
        await pending
        if (change === 'independent') {
          assert.ok(h.lastChat!.totalMessages > 0)
          assert.equal(h.lastChat?.sentSeq, action === 'send' ? 1 : 0)
          assert.ok(h.lastChat!.messages.some(m => m.messageId === later.messages[0]!.messageId))
        } else {
          assert.equal(before?.totalMessages, 0)
          assert.equal(before?.canOlder, false)
          assert.deepEqual(h.lastChat, before)
        }
      })
    }
  }
  test('B22 后台频道换组织 ' + scope, async () => {
    const { h, change } = await memberCommandFixture(scope === 'squad' ? 'squadKick' : 'setRole')
    const channel = scope === 'squad' ? 'SQUAD' : 'ALLIANCE'
    h.http.overrides.set('/chat/list', b22Rows(channel, 7, true))
    await h.root.selectChatChannel(channel)
    h.http.overrides.set('/chat/list', b22Rows('WORLD', 2))
    await h.root.selectChatChannel('WORLD')
    const world = h.lastChat
    await change('back')
    assert.deepEqual(h.lastChat, world)
    const release = h.http.hold('/chat/list')
    h.http.overrides.set('/chat/list', b22Rows(channel, 0))
    const pending = h.root.selectChatChannel(channel)
    const before = h.lastChat
    release()
    await pending
    assert.equal(before?.totalMessages, 0)
    assert.equal(before?.canOlder, false)
    assert.equal(h.lastChat?.totalMessages, 0)
  })
}

test('B22 新游标 136 条同毫秒短包，翻回和再向前不追加请求', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const { messages } = b22Rows('WORLD', 136)
  const packets = []
  let end = messages.length
  while (end > 0) {
    const start = Math.max(0, end - [2, 3, 12, 1, 8, 7][packets.length % 6]!)
    packets.push({ messages: messages.slice(start, end), hasMore: start > 0, historyCap: 200, serverNow: SERVER_NOW })
    end = start
  }
  h.http.queueResponses('/chat/list', ...packets)
  await h.root.openChat()
  const read = () => h.lastChat!.messages.map(m => m.messageId)
  const pages = [read()]
  while (h.lastChat!.canOlder) {
    assert.ok(pages.length < 40)
    await h.root.turnChatPage(1)
    pages.push(read())
  }
  assert.deepEqual([...pages].reverse().flat(), messages.map(m => m.messageId))
  for (let i = pages.length - 2; i >= 0; i--) {
    await h.root.turnChatPage(-1)
    assert.deepEqual(read(), pages[i])
  }
  for (const expected of pages.slice(1)) {
    await h.root.turnChatPage(1)
    assert.deepEqual(read(), expected)
  }
  const cursors = h.http.calls.filter(c => c.path === '/chat/list').map(c => c.body.beforeMessageId)
  assert.deepEqual(cursors, [null, ...packets.slice(0, -1).map(p => p.messages[0]!.messageId)])
})

test('B22 新游标 拦截后全空的刷新不能保留旧内容', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.queueResponses('/chat/list', b22Rows('WORLD', 2, true), b22Rows('WORLD', 0))
  await h.root.openChat()
  await h.root.openChat()
  assert.equal(h.lastChat?.totalMessages, 0)
  assert.equal(h.lastChat?.canOlder, false)
})

for (const state of ['失败', '换号', '重开', '成功'] as const) {
  test('B22 私信消账 ' + state, async () => {
    const h = harness()
    const peer = randomUUID()
    h.http.overrides.set('/social/summary', summaryWithEvents([privateEvent(randomUUID(), peer, SERVER_NOW)]))
    await powerSessionLogin(h)
    h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 1))
    const release = h.http.hold('/chat/list')
    if (state === '失败') h.http.failPaths.add('/chat/list')
    const first = h.root.openConversation(peer)
    if (state === '换号') await powerSessionLogin(h)
    const next = state === '重开' ? h.root.openConversation(peer) : undefined
    release()
    await Promise.all([first, next])
    assert.equal(h.http.countOf('/social/ackEvents'), state === '成功' || state === '重开' ? 1 : 0)
  })
}

test('B22 私信超长业务拒绝保留历史、页码及输入确认序号', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 10))
  await h.root.openConversation(randomUUID())
  await h.root.turnChatPage(1)
  const before = h.lastChat!
  h.http.failPaths.add('/chat/send')
  await h.root.sendChat('长🌊'.repeat(2100))
  assert.equal(h.http.countOf('/chat/send'), 1)
  assert.deepEqual(h.lastChat?.messages, before.messages)
  assert.deepEqual([h.lastChat?.sentSeq, h.lastChat?.page, h.lastChat?.totalMessages], [0, before.page, 10])
  assert.ok(h.lastChat?.hintText)
})

for (const scope of ['squad', 'alliance'] as const) {
  test('B22 合成退避 ' + scope + ' 原组织失效不二次投递', async () => {
    let start!: () => void, release!: () => void
    const waiting = new Promise<void>(resolve => { start = resolve })
    const blocked = new Promise<void>(resolve => { release = resolve })
    const { h, change } = await memberCommandFixture(scope === 'squad' ? 'squadKick' : 'setRole',
      async () => { start(); await blocked })
    const channel = scope === 'squad' ? 'SQUAD' : 'ALLIANCE'
    h.http.overrides.set('/chat/list', b22Rows(channel, 1))
    await h.root.selectChatChannel(channel)
    const post = h.http.post.bind(h.http)
    let attempts = 0
    h.http.post = async (url, body, headers) => {
      if (new URL(url).pathname === '/chat/send') {
        attempts++
        return { status: 503, bodyText: '' }
      }
      return post(url, body, headers)
    }
    const pending = h.root.sendChat('待确认的潮汐')
    await waiting
    await change('back')
    release()
    await pending
    assert.equal(attempts, 1)
    assert.equal(h.lastChat?.totalMessages, 0)
    assert.equal(h.lastChat?.sentSeq, 0)
    assert.equal(h.net.pendingCount(), 0)
  })
}

test('B22 合成私信 10045 拒绝不能清输入或挪动历史页', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 9))
  await h.root.openConversation(randomUUID())
  await h.root.turnChatPage(1)
  const before = h.lastChat!
  h.http.bizFailNext = { code: 10045, msg: '消息内容不合法', detail: null }
  await h.root.sendChat('浪🌊'.repeat(2300))
  assert.deepEqual(h.lastChat?.messages, before.messages)
  assert.equal(h.lastChat?.hintText, '消息内容不合法')
  assert.equal(h.lastChat?.sentSeq, 0)
  assert.equal(h.lastChat?.page, 1)
  assert.equal(h.http.countOf('/chat/send'), 1)
})

test('B22 合成私信 切换对象后迟回不清另一方的输入', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 3))
  await h.root.openConversation(randomUUID())
  h.http.overrides.set('/chat/send', { message: b22Rows('PRIVATE', 1).messages[0], serverNow: SERVER_NOW })
  const release = h.http.hold('/chat/send')
  const pending = h.root.sendChat('第一位收件人')
  h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 1))
  await h.root.openConversation(randomUUID())
  const before = h.lastChat
  release()
  await pending
  assert.deepEqual(h.lastChat, before)
})

test('B22 合成名单 换号期间的拉黑迟回不能清空新号世界历史', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const id = randomUUID()
  h.http.overrides.set('/social/block', { blocked: [{ playerId: id, name: '白帆' }], serverNow: SERVER_NOW })
  const release = h.http.hold('/social/block')
  const pending = h.root.blockPlayer(id)
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('WORLD', 7))
  await h.root.openChat()
  const before = h.lastChat
  release()
  await pending
  assert.deepEqual(h.lastChat, before)
  assert.equal(h.http.countOf('/chat/list'), 1)
})

test('B22 合成短包 136 条跨游标续页，每屏四条且向回不再拉取', async () => {
  const h = harness()
  await powerSessionLogin(h)
  const all = b22Rows('WORLD', 136)
  const packets = []
  let to = all.messages.length
  for (const width of [15, 13, 6, 20, 3, 18, 11, 17, 13, 20]) {
    const start = to - width
    packets.push({ ...all, messages: all.messages.slice(start, to), hasMore: start > 0 })
    to = start
  }
  assert.equal(to, 0)
  h.http.queueResponses('/chat/list', ...packets)
  await h.root.openChat()
  for (let i = 0; i < 34; ++i) {
    if (i) await h.root.turnChatPage(1)
    const end = 136 - 4 * i
    assert.deepEqual(h.lastChat?.messages.map(m => m.messageId),
      all.messages.slice(end - 4, end).map(m => m.messageId))
  }
  assert.equal(h.lastChat?.canOlder, false)
  assert.equal(h.lastChat?.totalMessages, 136)
  for (let i = 0; i < 33; ++i) await h.root.turnChatPage(-1)
  assert.equal(h.lastChat?.page, 0)
  assert.deepEqual(h.http.calls.filter(c => c.path === '/chat/list').map(c => c.body.beforeMessageId),
    [null, ...packets.slice(0, -1).map(p => p.messages[0]!.messageId)])
})

for (const state of ['relogin', 'independent', 'active'] as const) {
  for (const action of ['list', 'send', 'page'] as const) {
    test('B22 最终回执 ' + state + '/' + action, async () => {
      const { h, change } = await memberCommandFixture('squadKick')
      h.http.overrides.set('/chat/list', b22Rows('SQUAD', 4, true))
      await h.root.selectChatChannel('SQUAD')
      const path = action === 'send' ? '/chat/send' : '/chat/list'
      const release = h.http.hold(path)
      const next = b22Rows('SQUAD', 4)
      h.http.queueResponses(path, action === 'send' ? { message: next.messages[0], serverNow: SERVER_NOW } : next)
      const pending = action === 'list' ? h.root.openChat()
        : action === 'send' ? h.root.sendChat('守望') : h.root.turnChatPage(1)
      if (state === 'relogin') {
        await change('same')
        h.http.overrides.set('/chat/list', b22Rows('WORLD', 6))
        await h.root.openChat()
        await h.root.turnChatPage(1)
      } else if (state === 'independent') await change('independent')
      const before = h.lastChat
      release()
      await pending
      if (state === 'relogin') {
        assert.deepEqual(h.lastChat, before)
        assert.equal(h.lastChat?.page, 1)
      } else {
        assert.equal(h.lastChat?.channel, 'SQUAD')
        assert.equal(h.lastChat?.sentSeq, action === 'send' ? 1 : 0)
        assert.equal(h.lastChat?.totalMessages, action === 'list' ? 4 : action === 'send' ? 5 : 8)
        assert.equal(h.lastChat?.page, action === 'page' ? 1 : 0)
        assert.ok(h.lastChat?.messages.some(m => m.messageId === next.messages[0]!.messageId))
      }
    })
  }
}

test('B22 最终回执 登录挂起或失败期间不发出频道操作', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('WORLD', 5, true))
  await h.root.openChat()
  const release = h.http.hold('/player/init')
  h.http.failPaths.add('/player/init')
  const login = powerSessionLogin(h)
  const attempt = async () => {
    await h.root.selectChatChannel('ALLIANCE')
    await h.root.openConversation(randomUUID())
    await h.root.sendChat('冬夜')
    await h.root.turnChatPage(1)
    assert.equal(h.lastChat?.totalMessages, 0)
    assert.equal(h.http.countOf('/chat/send'), 0)
    assert.equal(h.http.countOf('/chat/list'), 1)
  }
  await attempt()
  release()
  assert.equal(await login, false)
  await attempt()
})

test('B22 最终回执 新登录只消本次私信事件', async () => {
  const h = harness()
  const peer = randomUUID()
  const id = randomUUID()
  h.http.overrides.set('/social/summary', summaryWithEvents([
    privateEvent(id, peer, SERVER_NOW), privateEvent(randomUUID(), randomUUID(), SERVER_NOW),
  ]))
  await powerSessionLogin(h)
  h.http.overrides.set('/chat/list', b22Rows('PRIVATE', 4))
  await h.root.openConversation(peer)
  const acks = h.http.calls.filter(c => c.path === '/social/ackEvents')
  assert.deepEqual(acks.map(c => c.body.eventIds), [[id]])
})

test('B22 最终回执 回翻撤销未收齐的旧页，不改变已展示的顺序', async () => {
  const h = harness()
  await powerSessionLogin(h)
  h.http.queueResponses('/chat/list', b22Rows('WORLD', 8, true), b22Rows('WORLD', 1, true))
  await h.root.openChat()
  const first = h.lastChat
  await h.root.turnChatPage(1)
  const release = h.http.hold('/chat/list')
  const pending = h.root.turnChatPage(1)
  await h.root.turnChatPage(-1)
  release()
  await pending
  assert.deepEqual(h.lastChat, first)
  assert.equal(h.http.countOf('/chat/list'), 2)
})

// 面板已收到更新的完整清单时，旧请求还可能在等中间页，或处于同一页的退避期。
for (const interrupted of ['middle', 'retry'] as const) {
  test('联验装备换读 ' + interrupted, async () => {
    let resume!: () => void, paused!: () => void
    const waiting = new Promise<void>(resolve => { paused = resolve })
    const gate = new Promise<void>(resolve => { resume = resolve })
    const h = harness({ delay: async () => { paused(); await gate } })
    assert.equal(await powerSessionLogin(h), true)
    const get = h.http.get.bind(h.http)
    const offsets: string[] = []
    h.http.get = async (url, headers) => {
      const parsed = new URL(url)
      const result = await get(url, headers)
      if (parsed.pathname !== equipPath) return result
      const offset = parsed.searchParams.get('offset') ?? 'first'
      offsets.push(offset)
      if (offset === '1' && offsets.length === 2) {
        if (interrupted === 'retry') return { status: 503, bodyText: '' }
        paused()
        await gate
      }
      return result
    }
    h.http.queueResponses(equipPath, equipPage(0, { totalCount: 3 }), equipPage(1, { totalCount: 3 }))
    const old = h.root.openEquip()
    await waiting
    h.http.queueResponses(equipPath, equipPage(0, { instances: [], totalCount: 0 }))
    await h.root.openEquip()
    resume()
    await old
    assert.deepEqual(offsets, ['first', '1', 'first'])
    assert.deepEqual(h.lastEquip?.rows, [])
    assert.equal(h.attached.filter(v => v === 'equip').length, 1)
    assert.deepEqual(h.errors, [])
  })
}

// 组织变更只撤销原组织的操作。个人数据继续查回，重登则连同旧请求的重试一起撤销。
for (const command of ['squadKick', 'allianceKick', 'setRole'] as const) {
  for (const change of ['org', 'back', 'same', 'other'] as const) {
    test('联验迟回 ' + command + '/' + change, async () => {
      const f = await memberCommandFixture(command)
      const { h } = f
      const channel = f.scope === 'squad' ? 'SQUAD' : 'ALLIANCE'
      h.http.overrides.set('/chat/list', b22Rows(channel, 2, true))
      await h.root.selectChatChannel(channel)
      h.http.overrides.set('/chat/list', b22Rows(channel, 1))
      const releaseChat = h.http.hold('/chat/list')
      const chat = h.root.turnChatPage(1)
      const releaseMember = h.http.hold(f.path)
      const member = f.send()
      assert.equal(h.http.countOf(f.path), 1)
      assert.equal(h.http.countOf('/chat/list'), 2)

      const held = holdEquipTail(h)
      const equip = h.root.openEquip('hero_guanyu')
      await held.waiting
      assert.equal(h.attached.includes('equip'), false)
      const path = '/stage/sweep'
      const releaseSweep = h.http.hold(path)
      const post = h.http.post.bind(h.http)
      h.http.post = async (url, body, headers) => {
        if (new URL(url).pathname !== path) return post(url, body, headers)
        if (h.http.countOf(path) === 0) {
          await post(url, body, headers)
          throw new Error('合成扫荡已送达，响应丢失')
        }
        h.http.bizFailNext = sweepDuplicate
        return post(url, body, headers)
      }
      const sweep = h.root.sweep('s1', 10)
      await h.root.sweep('s1', 10)
      assert.equal(h.http.countOf(path), 1)
      await f.change(change)
      const before = f.snapshot()
      const chatBefore = h.lastChat
      const calls = h.http.calls.length
      releaseChat()
      releaseMember()
      await Promise.all([chat, member])
      assert.deepEqual(f.snapshot(), before)
      assert.deepEqual(h.lastChat, chatBefore)
      assert.equal(h.http.calls.length, calls)

      h.http.overrides.set('/resource/detail', { resources: [{ type: 'GOLD', current: 217 }] })
      h.http.overrides.set('/stamina', { ...ROUTES['/stamina'] as object, current: 63, cap: 121 })
      held.release()
      releaseSweep()
      await Promise.all([sweep, equip])
      const writes = h.http.calls.filter(c => c.path === path)
      assert.equal(new Set(writes.map(c => c.body.requestId)).size, 1)
      assert.ok(writes.every(c => c.body.count === 10 && c.headers['X-Player-Id'] === f.me))
      assert.equal(h.lastSweep, null)
      assert.deepEqual(battleLosses(h), [])
      assert.equal(h.http.countOf(equipPath), 2)
      if (change === 'same' || change === 'other') {
        assert.equal(writes.length, 1)
        assert.deepEqual(h.http.calls.slice(calls), [])
        assert.deepEqual(f.snapshot(), before)
        assert.equal(h.lastEquip, null)
      } else {
        assert.equal(writes.length, 2)
        assert.deepEqual(h.http.calls.slice(calls).map(c => c.path),
          [path, '/resource/detail', '/stamina', '/stage/list', '/army/list'])
        assert.deepEqual(h.lastStamina, { current: 63, cap: 121, gold: 217 })
        assert.deepEqual(h.lastEquip?.rows.map(row => row.uid), ['eq-1', 'eq-2'])
        assert.deepEqual(h.errors.map(e => e[0]), ['stage'])
        assert.match(h.errors[0]![1], /扫荡结果.*确认/)
      }
    })
  }
}
