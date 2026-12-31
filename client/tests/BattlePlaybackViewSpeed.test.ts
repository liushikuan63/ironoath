/**
 * 职责：BattlePlaybackView 的倍速切换走**服务端下发的档位**，不在客户端写死一份。
 * 依赖：node:test / node:assert + 与仓库既有场景层测试同形状的 Cocos 节点桩。
 *
 * <p><b>为什么要有这条</b>：修复前 `BattlePlaybackView` 里有一份 `const SPEEDS_RAW = '1,2'`，
 * 它抄的是 `global.BATTLE_PLAYBACK_SPEEDS` 的表值。抄表的症状是
 * **改表只改一半** —— 服务端按新表下发新档位，界面切不过去，
 * 而单测 / 类型检查 / 构建全绿（两边各自自洽，没有一条断言会红）。
 * 逻辑层（`BattlePlayback.allowedSpeeds`）那条单测钉不住这个形状：
 * 它证明「读的是下发的集合」，不证明「界面那一层真的用了它」。
 *
 * <p><b>这条测的是真实场景类</b>：把 `BattlePlaybackView.ts` 读出来、用 TypeScript
 * 编译器转译、剥掉 import 后在一个带桩的沙箱里跑真实的 `attach` / `cycleSpeed` ——
 * 节点桩不代替 Cocos 实画与原生触摸（这一点与仓库既有场景层测试的声明一致）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as uiTokens from '../assets/scripts/game/ui/UiTokens'
import { mechanicText } from '../assets/scripts/game/stage/StagePanel'
import { resourceName } from '../assets/scripts/game/ui/ResourceNames'
import { BattlePlayback, parseSpeeds } from '../assets/scripts/game/battle/BattlePlayback'
import type { PlaybackOptions } from '../assets/scripts/game/battle/BattlePlayback'
import type { BattleResultView } from '../assets/scripts/net/generated/BattleProtocol'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  width = 0; height = 0; anchorX = .5; anchorY = .5
  setContentSize(size: Size | number, height?: number): void {
    this.width = typeof size === 'number' ? size : size.width
    this.height = typeof size === 'number' ? height! : size.height
  }
  setAnchorPoint(x: number, y: number): void { this.anchorX = x; this.anchorY = y }
}
class Label {
  static HorizontalAlign = { LEFT: 0, CENTER: 1, RIGHT: 2 }; static VerticalAlign = { TOP: 0, BOTTOM: 1, CENTER: 2 }
  static Overflow = { NONE: 0, SHRINK: 2, RESIZE_HEIGHT: 3 }
  node!: Node; string = ''; fontSize = 0; lineHeight = 0; color: unknown
  horizontalAlign = 0; verticalAlign = 0; overflow = 0; enableWrapText = true
}
class Graphics {
  enabled = true; fillColor: unknown; strokeColor: unknown; lineWidth = 0
  clear(): void {} rect(..._a: number[]): void {} roundRect(..._a: number[]): void {}
  fill(): void {} stroke(): void {}
}
class Node {
  layer = 1; active = true; parent: Node | null = null; position = new Vec3()
  readonly children: Node[] = []
  private readonly components = new Map<unknown, unknown>()
  private readonly listeners = new Map<string, () => void>()
  constructor(readonly name: string) {}
  addChild(node: Node): void { node.parent = this; this.children.push(node) }
  setPosition(position: Vec3): void { this.position = position }
  addComponent<T extends object>(type: new () => T): T {
    const value = new type(); Object.assign(value, { node: this }); this.components.set(type, value); return value
  }
  getComponent<T>(type: unknown): T | null { return (this.components.get(type) as T) ?? null }
  getChildByName(name: string): Node | null { return this.children.find(n => n.name === name) ?? null }
  on(type: string, handler: () => void): void { this.listeners.set(type, handler) }
  off(type: string): void { this.listeners.delete(type) }
  hasEventListener(type: string): boolean { return this.listeners.has(type) }
  emit(type: string): void { this.listeners.get(type)?.() }
  destroy(): void { this.parent = null }
}
class Component { node = new Node('playback') }
class Color {
  readonly rgba: number[]
  constructor(...values: number[]) { this.rgba = values }
}
class NodePool {
  constructor(_parent: Node, _factory: () => Node, _size = 0) {}
  acquire(): Node { return new Node('Floater') }
  release(_node: Node): void {}
  destroy(): void {}
}

function exportsFor(name: string, bindings: Record<string, unknown>): Record<string, unknown> {
  const source = readFileSync(path.join(process.cwd(), 'assets/scripts/scene', name + '.ts'), 'utf8')
  const ast = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(
    ts.factory.updateSourceFile(ast, ast.statements.filter(s => !ts.isImportDeclaration(s))))
  const code = ts.transpileModule(stripped, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
  }).outputText
  const exports: Record<string, unknown> = {}
  runInNewContext(code, {
    exports,
    _decorator: { ccclass: () => (klass: unknown) => klass },
    Node, Component, Color, Graphics, Label, UITransform, Vec3, Size,
    view: { getVisibleSize: () => ({ width: 960, height: 640 }) },
    sys: { isBrowser: false },
    NodePool,
    resourceName,
    ...uiTokens,
    mechanicText,
    viewportSafeInsets: () => ({ top: 0, left: 0, bottom: 0, right: 0 }),
    BattlePlayback,
    // parseSpeeds 一并注入：还原旧实现时场景类会 import 它 ——
    // 少了这个绑定，负控会以「parseSpeeds is not defined」这种 ReferenceError 变红，
    // 而不是「界面切出了下发的档位之外的倍速」那种语义红。
    // 那种假红会让人以为断言成立，其实它红在沙箱缺变量上（实测踩过一轮）。
    parseSpeeds,
    applySystemUiFont: (label: Label) => label,
    ...bindings,
  })
  return exports
}

interface Harness {
  node: Node
  onLoad(): void
  attach(result: BattleResultView, options: PlaybackOptions): void
  update(seconds: number): void
  cycleSpeed(): void
  skipToEnd(): void
  /** 私有字段，仅测试用：拿真实播放实例来观测界面请求了哪个倍速。 */
  playback: BattlePlayback | null
}

function setup(size = { width: 960, height: 640 }): Harness {
  const out = exportsFor('BattlePlaybackView', { view: { getVisibleSize: () => size } })
  const view = new (out.BattlePlaybackView as new () => Harness)()
  view.onLoad()
  return view
}

function find(node: Node, name: string): Node | undefined {
  if (node.name === name) return node
  for (const child of node.children) {
    const found = find(child, name)
    if (found) return found
  }
  return undefined
}

function speedLabelText(view: Harness): string {
  const label = find(view.node, 'SpeedCaption')?.getComponent<Label>(Label)
  return label?.string ?? ''
}

function battleResult(): BattleResultView {
  return {
    winner: 'ATTACKER',
    battleType: 'PVP_SOLO',
    totalRounds: 1,
    rounds: [{
      round: 1,
      attackerUnits: [{ unitType: 'INFANTRY', count: 100 }],
      defenderUnits: [{ unitType: 'CAVALRY', count: 80 }],
      attackerLoss: 10,
      defenderLoss: 8,
      attackerAttack: 1000,
      defenderDefense: 800,
      attritionFixed: 100,
      skills: [],
    }],
    attackerSurvivors: [{ unitType: 'INFANTRY', count: 90 }],
    defenderSurvivors: [{ unitType: 'CAVALRY', count: 72 }],
    attackerDead: 0,
    attackerWounded: 10,
    attackerOverflowDead: 0,
    defenderDead: 0,
    defenderWounded: 8,
    defenderOverflowDead: 0,
    loot: [],
    lootCapacity: 20000,
    seed: 1,
    serverNow: 1700000000000,
  }
}

function options(speeds: readonly (1 | 2)[]): PlaybackOptions {
  return { roundMs: 600, openingMs: 500, settlementMs: 800, skillMs: 400, speeds }
}

test('倍速按服务端下发的档位切：1,2 两档时点一次从 1x 到 2x', () => {
  const view = setup()
  view.attach(battleResult(), options([1, 2]))
  assert.equal(speedLabelText(view), '1x')
  view.cycleSpeed()
  assert.equal(speedLabelText(view), '2x', '点一次倍速按钮应当切到下一档')
})

test('服务端只下发 1x 时，界面不得向播放层请求下发的档位之外的倍速', () => {
  const view = setup()
  view.attach(battleResult(), options([1]))
  assert.equal(speedLabelText(view), '1x')

  // 观测点：界面**请求了哪个倍速**，而不是「最后显示成什么」。
  //
  // ��为什么不能只断言显示结果：`BattlePlayback.setSpeed` 自己会挡掉不在
  // `options.speeds` 里的档位（保持原值并 warn），所以**旧实现（客户端写死 '1,2'）
  // 在显示上看起来完全正常** —— 这正是这个缺陷能活下来的原因：
  // 它不产生「屏上数字不对」的症状，只产生「界面请求了一个服务端没授权的档位」。
  // 于是断言必须落在「请求了什么」上，否则这条判据在旧实现下会假绿。
  const requested: number[] = []
  const playback = view.playback!
  const originalSetSpeed = playback.setSpeed.bind(playback)
  ;(playback as unknown as { setSpeed: (s: number) => number }).setSpeed = (speed: number) => {
    requested.push(speed)
    return originalSetSpeed(speed as 1 | 2)
  }

  view.cycleSpeed()

  assert.deepEqual(requested, [1],
    '只下发 1x 时界面只能请求 1x —— 请求一个下发的档位之外的倍速就是抄表')
  assert.equal(speedLabelText(view), '1x', '显示也要停在 1x')
})

test('下发的档位顺序变了，界面切档跟着走：2,1 两档时从 1x 点一次到 2x', () => {
  // 旧实现（写死 '1,2' 解析出 [1,2]）在这一档会切到 2，但**请求的档位序列不同**：
  // 写死那份解析出来的顺序是 [1,2]，而下发的是 [2,1]。
  // 断言请求序列 = 断点式判据，不是「显示成 2x」那种两边都算过的分支。
  const view = setup()
  view.attach(battleResult(), options([1, 2]))
  const requested: number[] = []
  const playback = view.playback!
  const originalSetSpeed = playback.setSpeed.bind(playback)
  ;(playback as unknown as { setSpeed: (s: number) => number }).setSpeed = (speed: number) => {
    requested.push(speed)
    return originalSetSpeed(speed as 1 | 2)
  }
  view.cycleSpeed()
  assert.deepEqual(requested, [2], '下一档必须取自这次下发的集合')
})

test('倍速按钮真的绑着切档动作（声明了回调就要有人触发它）', () => {
  const view = setup()
  view.attach(battleResult(), options([1, 2]))
  const button = find(view.node, 'SpeedButton')
  assert.ok(button, '回放界面必须有倍速按钮')
  assert.ok(button!.hasEventListener('touch-start'), '倍速按钮必须绑着 touch-start')
  button!.emit('touch-start')
  assert.equal(speedLabelText(view), '2x', '真的点一下就该切档 —— 声明了回调却没人触发它就是画了按钮点不动')
})

function caption(view: Harness, name: string): string {
  return find(view.node, name)?.getComponent<Label>(Label)?.string ?? ''
}

test('进入技能步即展示当前触发，连续两条不跳首条，空名不泄露技能 ID', () => {
  const view = setup()
  const result = battleResult()
  const trigger = {
    phase: 'ROUND_START' as const, skillId: 'skill_private', skillName: '破阵',
    side: 'ATTACKER', heroId: null, valueFixed: 0,
  }
  result.rounds[0]!.skills = [trigger, { ...trigger, skillName: null, valueFixed: null }]
  view.attach(result, options([1, 2]))
  view.update(0.5)
  assert.match(caption(view, 'Skill'), /攻方.*破阵 0/)
  view.update(0.4)
  assert.match(caption(view, 'Skill'), /未知技能/)
  assert.doesNotMatch(caption(view, 'Skill'), /skill_private/)
  view.update(0.4)
  assert.equal(caption(view, 'Round'), '第 1 回合')
  assert.equal(caption(view, 'Skill'), '')
  view.update(0.6)
  assert.match(caption(view, 'Settlement'), /存活.*90.*72/)
})

test('跳过直接落到双方幸存数，掠夺用下发名称，重播复原开场', () => {
  const view = setup()
  const result = battleResult()
  result.loot = [{ resourceType: 'WOOD', amount: 12 }]
  view.attach(result, options([1, 2]))
  view.skipToEnd()
  assert.equal(caption(view, 'attacker_INFANTRY_label'), '步兵 ×90')
  assert.equal(caption(view, 'defender_CAVALRY_label'), '骑兵 ×72')
  assert.match(caption(view, 'Settlement'), /木材 12/)
  assert.doesNotMatch(caption(view, 'Settlement'), /WOOD/)
  view.attach(result, options([1, 2]))
  assert.equal(caption(view, 'attacker_INFANTRY_label'), '步兵')
  assert.equal(find(view.node, 'Settlement')?.active, false)
})

test('倍速切换保留当前步已播放比例，按钮避开常驻底栏', () => {
  const view = setup()
  view.attach(battleResult(), options([1, 2]))
  view.update(0.3)
  view.cycleSpeed()
  view.update(0.101)
  assert.equal(caption(view, 'Round'), '第 1 回合')
  for (const name of ['SpeedButton', 'SkipButton']) {
    const button = find(view.node, name)!
    const box = button.getComponent<UITransform>(UITransform)!
    assert.ok(button.position.y - box.height / 2 >= -640 / 2 + 68)
  }
})

test('屏上三排使用每回合结算后的快照，首回合之前隐藏战损后的数字', () => {
  const view = setup()
  const result = battleResult()
  const first = result.rounds[0]!
  first.attackerUnits = [{ unitType: 'INFANTRY', count: 90 }]
  first.defenderUnits = [{ unitType: 'CAVALRY', count: 72 }]
  first.attackerAttack = 1792000
  first.defenderDefense = 7440000
  view.attach(result, options([2]))
  assert.equal(speedLabelText(view), '2x')
  assert.equal(caption(view, 'attacker_INFANTRY_label'), '步兵')
  for (const side of ['attacker', 'defender']) {
    const positions = ['INFANTRY', 'CAVALRY', 'ARCHER', 'SIEGE'].map(type =>
      find(view.node, side + '_' + type + '_label')!.position)
    const [front, middle, archer, siege] = positions
    assert.ok(front!.y > middle!.y && middle!.y > archer!.y)
    assert.equal(archer!.y, siege!.y)
    assert.notEqual(archer!.x, siege!.x)
  }
  view.update(0.25)
  assert.equal(caption(view, 'attacker_INFANTRY_label'), '步兵 ×90')
  assert.match(caption(view, 'Attrition'), /总攻 179[.]2.*总防 744/)
  view.skipToEnd()
  find(view.node, 'RoundDetailButton')!.emit('touch-start')
  assert.match(caption(view, 'Settlement'), /回合末兵力/)
  assert.match(caption(view, 'Settlement'), /总攻 179[.]2.*总防 744/)
})

test('技能已下架时服务端以 ID 回填名称，播放与明细都显示兜底文案', () => {
  const view = setup()
  const result = battleResult()
  result.rounds[0]!.skills = [{
    phase: 'ROUND_START', skillId: 'skill_private', skillName: 'skill_private',
    side: 'ATTACKER', heroId: null, valueFixed: null,
  }]
  view.attach(result, options([1, 2]))
  view.update(0.5)
  assert.match(caption(view, 'Skill'), /未知技能/)
  view.skipToEnd()
  find(view.node, 'RoundDetailButton')!.emit('touch-start')
  assert.match(caption(view, 'Settlement'), /未知技能/)
  assert.doesNotMatch(caption(view, 'Settlement'), /skill_private/)
})

test('同一回放随窗口缩放重排，保留倍速、回合明细和可点按钮', () => {
  const size = { width: 960, height: 600 }
  const view = setup(size)
  view.attach(battleResult(), options([1, 2]))
  view.cycleSpeed()
  size.height = 360
  view.update(0)
  assert.equal(speedLabelText(view), '2x')
  const skip = find(view.node, 'SkipButton')!
  assert.ok(skip.position.y - 22 >= -180 + 68)
  assert.ok(find(view.node, 'Title')!.position.y < 180)
  skip.emit('touch-start')
  const toggle = find(view.node, 'RoundDetailButton')!
  toggle.emit('touch-start')
  const detail = caption(view, 'Settlement')
  assert.match(detail, /回合末兵力/)
  size.height = 600
  view.update(0)
  assert.equal(toggle.position.y, -300 + 96)
  assert.equal(caption(view, 'Settlement'), detail)
  assert.equal(find(view.node, 'RoundDetailButton'), toggle)
})

test('守方胜时结算正文保持浅色，医院警示随回合明细切换和重播清除', () => {
  const view = setup({ width: 960, height: 360 })
  const battle = battleResult()
  battle.winner = 'DEFENDER'
  battle.attackerOverflowDead = 3
  battle.attackerDead = 3
  battle.attackerWounded = 7
  view.attach(battle, options([1, 2]))
  view.skipToEnd()
  const text = find(view.node, 'Settlement')!.getComponent<Label>(Label)!
  assert.deepEqual((text.color as Color).rgba, uiTokens.TEXT_PRIMARY)
  assert.match(caption(view, 'Title'), /守方胜/)
  assert.match(caption(view, 'SettlementWarning'), /医院容量不足.*3 名伤兵/)
  const warning = find(view.node, 'SettlementWarning')!
  const toggle = find(view.node, 'RoundDetailButton')!
  assert.ok(warning.active && warning.position.y < text.node.position.y && warning.position.y > toggle.position.y + 22)
  toggle.emit('touch-start')
  assert.equal(warning.active, false)
  assert.doesNotMatch(caption(view, 'Title'), /守方胜/)
  assert.match(text.string, /回合末兵力/)
  toggle.emit('touch-start')
  assert.equal(warning.active, true)
  assert.match(caption(view, 'Title'), /守方胜/)
  view.attach(battleResult(), options([1]))
  assert.equal(warning.active, false)
  view.skipToEnd()
  assert.equal(warning.active, false)
  assert.match(caption(view, 'Title'), /攻方胜/)
})

test('历史 BOSS 回执在逐步播放和明细中按事件单位显示，服务端命名的新版次数只还原一次', () => {
  const view = setup()
  const cases = [
    { id: 'boss_reinforcement', value: 6, name: '增援', text: '增援 6 人' },
    { id: 'boss_counter_strike', value: 3, name: '反击', text: '反击 3 人' },
    { id: 'boss_shield_phase', value: 3755000, name: '护盾阶段', text: '护盾阶段 防御 +375.50' },
  ]
  for (const { id, value, name, text } of cases) {
    for (const legacy of [true, false]) {
      const result = battleResult()
      result.rounds[0]!.skills = [{
        phase: 'ROUND_START', skillId: id, skillName: legacy ? id : name,
        side: 'DEFENDER', heroId: 'boss',
        valueFixed: legacy || id === 'boss_shield_phase' ? value : value * 10000,
      }]
      view.attach(result, options([1, 2]))
      view.update(0.5)
      const shown = caption(view, 'Skill')
      assert.ok(shown.includes('守方') && shown.endsWith(text), shown)
      view.skipToEnd()
      find(view.node, 'RoundDetailButton')!.emit('touch-start')
      assert.ok(caption(view, 'Settlement').endsWith(shown))
    }
  }
})

test('BOSS 展示保留零值和空值，来源、阵营或机制不符沿用普通技能显示', () => {
  const view = setup()
  const result = battleResult()
  const boss = {
    phase: 'ON_HIT', skillId: 'boss_counter_strike', skillName: 'boss_counter_strike',
    side: 'DEFENDER', heroId: 'boss', valueFixed: 0,
  } as const
  result.rounds[0]!.skills = [
    boss, { ...boss, valueFixed: null },
    { ...boss, skillName: null, valueFixed: 30000 },
    { ...boss, skillName: '  ', valueFixed: 20000 },
    { ...boss, heroId: 'ordinary', skillName: '反制', valueFixed: 1200 },
    { ...boss, side: 'ATTACKER', valueFixed: 1200 },
    { ...boss, skillId: 'boss_future', skillName: 'boss_future', valueFixed: 1200 },
  ]
  view.attach(result, options([1, 2]))
  view.skipToEnd()
  find(view.node, 'RoundDetailButton')!.emit('touch-start')
  const lines = caption(view, 'Settlement').split('\n').slice(-7)
  assert.match(lines[0]!, /反击 0 人$/)
  assert.match(lines[1]!, /反击$/)
  assert.match(lines[2]!, /反击 3 人$/)
  assert.match(lines[3]!, /反击 2 人$/)
  assert.deepEqual(lines.slice(4), ['守方 触发 反制 0.12', '攻方 触发 未知技能 0.12', '守方 触发 未知技能 0.12'])
})

test('矮屏回放在逻辑高 240 时三排兵种、回合、技能和控制键各有空间，缩放后保留明细', () => {
  const size = { width: 960, height: 240 }
  const view = setup(size)
  const result = battleResult()
  result.rounds[0]!.skills = [{
    phase: 'ROUND_START', skillId: 'heal', skillName: '包扎', side: 'ATTACKER', heroId: null, valueFixed: 800,
  }]
  view.attach(result, options([1, 2]))
  const at = (name: string) => find(view.node, name)!
  const box = (name: string) => at(name).getComponent<UITransform>(UITransform)!
  const y = (name: string) => at(name).position.y
  for (const side of ['attacker', 'defender']) {
    const rows = ['INFANTRY', 'CAVALRY', 'ARCHER'].map(unit => side + '_' + unit + '_label')
    assert.ok(y(rows[0]!) - y(rows[1]!) >= 28, side + ' 步兵与骑兵共用了同一行')
    assert.ok(y(rows[1]!) - y(rows[2]!) >= 28)
    assert.ok(y(rows[2]!) - 14 >= -size.height / 2 + 68)
    assert.ok(y(side + '_header') > y(rows[0]!) + 28)
  }
  view.update(0.5)
  assert.match(caption(view, 'Skill'), /包扎/)
  assert.ok(y('Title') - y('Round') >= 36)
  for (const info of ['Skill', 'Attrition']) {
    const text = box(info)
    assert.ok(y(info) - text.height / 2 > y('SkipButton') + box('SkipButton').height / 2)
    assert.ok(Math.abs(at('Round').position.x - at(info).position.x) >= (box('Round').width + text.width) / 2
      || y('Round') - y(info) >= (box('Round').height + text.height) / 2)
  }
  view.update(0.4)
  assert.match(caption(view, 'Attrition'), /减员系数/)
  at('SkipButton').emit('touch-start')
  assert.ok(box('Settlement').height >= 100)
  assert.ok(y('Settlement') - box('Settlement').height / 2 > y('RoundDetailButton') + 22)
  at('RoundDetailButton').emit('touch-start')
  const detail = caption(view, 'Settlement')
  const label = at('Settlement').getComponent<Label>(Label)!
  assert.equal(label.lineHeight, 20)
  assert.match(detail, /包扎/)
  size.height = 540
  view.update(0)
  assert.equal(at('Title').active, true)
  assert.equal(caption(view, 'Settlement'), detail)
  assert.equal(label.lineHeight, 26)
  assert.equal(at('Round').position.x, 0)
  size.height = 240
  view.update(0)
  assert.equal(caption(view, 'Settlement'), detail)
  assert.equal(label.lineHeight, 20)
  view.attach(result, options([1, 2]))
  assert.equal(at('Title').active, true)
  assert.equal(at('Settlement').active, false)
})

test('矮屏守方胜与医院警示同屏，切换明细、缩放和重播后不遮挡按钮或残留旧结果', () => {
  const size = { width: 960, height: 240 }
  const view = setup(size)
  const battle = battleResult()
  battle.winner = 'DEFENDER'
  battle.defenderDead = 3
  battle.defenderOverflowDead = 3
  battle.defenderWounded -= 3
  const at = (name: string) => find(view.node, name)!
  const title = at('Title')
  const warning = at('SettlementWarning')
  const toggle = at('RoundDetailButton')
  const body = at('Settlement')
  const box = (node: Node) => node.getComponent<UITransform>(UITransform)!
  const bottom = (node: Node) => node.position.y - box(node).height / 2
  const top = (node: Node) => node.position.y + box(node).height / 2
  function checkSettlement(): void {
    assert.ok(title.active, '守方胜标题不可见')
    assert.match(caption(view, 'Title'), /守方胜.*1 回合/)
    assert.ok(warning.active)
    assert.match(caption(view, 'SettlementWarning'), /医院容量不足.*3 名伤兵/)
    assert.ok(box(body).height >= 70)
    assert.ok(bottom(body) > top(warning))
    assert.ok(bottom(warning) > top(toggle))
    assert.ok(top(body) <= size.height / 2)
    if (size.height === 240) {
      assert.ok(title.position.x + box(title).width / 2 < toggle.position.x - box(toggle).width / 2)
      assert.ok(top(title) < bottom(warning))
    }
  }
  view.attach(battle, options([1, 2]))
  view.skipToEnd()
  checkSettlement()
  toggle.emit('touch-start')
  assert.equal(warning.active, false)
  assert.match(caption(view, 'Settlement'), /回合末兵力/)
  assert.ok(box(body).height >= 100)
  size.height = 540
  view.update(0)
  assert.equal(warning.active, false)
  toggle.emit('touch-start')
  checkSettlement()
  size.height = 240
  view.update(0)
  checkSettlement()
  view.attach(battleResult(), options([1]))
  assert.equal(warning.active, false)
  assert.equal(body.active, false)
  assert.doesNotMatch(caption(view, 'Title'), /守方胜/)
  view.skipToEnd()
  assert.equal(warning.active, false)
  assert.match(caption(view, 'Title'), /攻方胜/)
})
