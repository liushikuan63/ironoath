/** 运行真实StagePanelView/DialogStyle/NodePool；节点桩不代替Cocos实画或原生触摸。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as paging from '../assets/scripts/game/ui/PanelPaging'
import * as stages from '../assets/scripts/game/stage/StagePanel'
import { buildStaminaBoard } from '../assets/scripts/game/stage/StaminaBoard'
import { dialogLayout, dialogBodyFlow } from '../assets/scripts/game/ui/DialogLayout'
import { PANEL_IRON_INSET } from '../assets/scripts/game/art/ArtFamilies'
import * as uiTokens from '../assets/scripts/game/ui/UiTokens'
import type { ChallengeStageResp, StageListResp, SweepResp } from '../assets/scripts/net/generated/StageProtocol'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Vec2 { constructor(public x = 0, public y = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  width = 0; height = 0; anchorX = .5; anchorY = .5
  setAnchorPoint(x: number, y: number): void { this.anchorX = x; this.anchorY = y }
  setContentSize(size: Size | number, height?: number): void {
    this.width = typeof size === 'number' ? size : size.width
    this.height = typeof size === 'number' ? height! : size.height
  }
}
class Graphics {
  enabled = true; fillColor: unknown; strokeColor: unknown; lineWidth = 0
  clear(): void {} rect(): void {} roundRect(): void {} fill(): void {} stroke(): void {}
  moveTo(): void {} lineTo(): void {} close(): void {}
}
class Label {
  static HorizontalAlign = { LEFT: 0, CENTER: 1, RIGHT: 2 }; static VerticalAlign = { TOP: 0, CENTER: 1 }
  static Overflow = { NONE: 0, SHRINK: 2, RESIZE_HEIGHT: 3 }
  node!: Node; string = ''; fontSize = 0; lineHeight = 0; color: unknown
  horizontalAlign = 0; verticalAlign = 0; overflow = 0; enableWrapText = true
  updateRenderData(): void {
    const box = this.node.getComponent(UITransform)!
    if (this.overflow === Label.Overflow.RESIZE_HEIGHT) {
      const lines = this.string.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length * this.fontSize / Math.max(1, box.width))), 0)
      box.setContentSize(box.width, lines * this.lineHeight)
    }
  }
}
class Sprite { enabled = true; spriteFrame: { name: string } | null = null }
class Mask { static Type = { GRAPHICS_RECT: 0 }; type = 0 }
class Node {
  parent: Node | null = null; position = new Vec3(); layer = 1; active = true
  readonly children: Node[] = []; private components = new Map<unknown, unknown>()
  private listeners = new Map<string, () => void>()
  constructor(readonly name: string) {}
  addChild(n: Node): void { n.removeFromParent(); n.parent = this; this.children.push(n) }
  addComponent<T extends object>(type: new () => T): T { const c = new type(); Object.assign(c, { node: this }); this.components.set(type, c); return c }
  getComponent<T>(type: new () => T | string): T | null { return this.components.get(type) as T ?? null }
  getChildByName(name: string): Node | null { return this.children.find(n => n.name === name) ?? null }
  setPosition(p: Vec3): void { this.position = p }
  setSiblingIndex(index: number): void { const rows = this.parent?.children; if (rows) { rows.splice(rows.indexOf(this), 1); rows.splice(index, 0, this) } }
  on(event: string, fn: () => void): void { this.listeners.set(event, fn) }
  off(event: string): void { this.listeners.delete(event) }
  hasEventListener(event: string): boolean { return this.listeners.has(event) }
  emit(event: string): void { this.listeners.get(event)?.() }
  removeFromParent(): void { const rows = this.parent?.children; if (rows) rows.splice(rows.indexOf(this), 1); this.parent = null }
  destroy(): void { this.removeFromParent() }
}
class ScrollView {
  node!: Node; content: Node | null = null; horizontal = false; vertical = true
  inertia = false; elastic = false; cancelInnerEvents = false; offset = new Vec2()
  scrollToTop(): void { this.scrollToOffset(new Vec2()) }
  scrollToOffset(offset: Vec2): void { this.offset = offset; this.content?.setPosition(new Vec3(0, this.node.getComponent(UITransform)!.height / 2 + offset.y, 0)) }
  getScrollOffset(): Vec2 { return this.offset }
  scrollToBottom(): void { this.scrollToOffset(new Vec2(0, this.content!.getComponent(UITransform)!.height - this.node.getComponent(UITransform)!.height)) }
}
class Component { node = new Node('stage') }
class Color {
  readonly rgba: number[]
  constructor(...values: number[]) { this.rgba = values }
}
function exportsFor(name: string, bindings: Record<string, unknown>): Record<string, unknown> {
  const source = fs.readFileSync(path.join(process.cwd(), 'assets/scripts/scene', name + '.ts'), 'utf8')
  const ast = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(ts.factory.updateSourceFile(ast, ast.statements.filter(s => !ts.isImportDeclaration(s))))
  const code = ts.transpileModule(stripped, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true } }).outputText
  const exports: Record<string, unknown> = {}
  runInNewContext(code, { exports, _decorator: { ccclass: () => (klass: unknown) => klass },
    Node, Component, Color, Graphics, Label, UITransform, Vec2, Vec3, Size, Sprite, Mask, ScrollView, ...bindings })
  return exports
}
interface Harness {
  attachStamina(resp: Parameters<typeof buildStaminaBoard>[0], gold: number | null): void
  showStaminaStatus(status: 'refreshing' | 'failed'): void
  node: Node
  onLoad(): void
  attach(data: StageListResp): void
  attachChallenge(data: ChallengeStageResp): void
  attachSweep(data: SweepResp, requested: number): void
  showBlocked(text: string): void
}
function setup(height: number): Harness {
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const art = (n: Node, _key: string, w: number, h: number): boolean => { n.getComponent(UITransform)!.setContentSize(w, h); return false }
  const dialog = exportsFor('DialogStyle', { view, PANEL_IRON_INSET, ...uiTokens, dialogLayout, dialogBodyFlow,
    applySlicedSprite: art, applyIronButton: art, applyCommandButton: art })
  const pool = exportsFor('NodePool', {})
  const out = exportsFor('StagePanelView', { view, ...uiTokens, ...paging, ...stages, ...dialog, NodePool: pool.NodePool,
    ChoiceOverlay: class { hide(): void {} }, applySystemUiFont: (l: Label) => l,
    oneLineFloorHeight: () => 26, buildStaminaBoard })
  const stage = new (out.StagePanelView as new () => Harness)(); stage.onLoad()
  stage.attach({ stamina: 110, serverNow: 1, stages: Array.from({ length: 10 }, (_, i) => ({
    stageId: 'stage_' + i, chapterId: 'chapter_01', stageNo: i + 1, name: '边境哨站' + i,
    staminaCost: 1, roundLimit: 6, unitRestriction: 'NONE', bossMechanic: 'NONE', unlocked: true,
    lockedReason: null, attempted: false, progress: { stageId: 'stage_' + i, stars: 0,
      cleared: false, noLoss: false, withinRounds: false, bestRounds: 0, clearedAt: 0, sweepCount: 0 },
  })) })
  return stage
}
function find(node: Node, name: string): Node | undefined {
  if (node.name === name) return node
  for (const child of node.children) { const found = find(child, name); if (found) return found }
  return undefined
}
for (const height of [360, 443.6018957345971, 640]) {
  test(`结算${height}高：关卡行不叠摘要，正文可滚动，返回保留页码`, () => {
    const stage = setup(height), next = find(stage.node, 'NextPageButton')!
    next.emit('touch-start')
    const pageBefore = stage.node.children.filter(n => n.getComponent(Label)?.string.includes('页')).map(n => n.getComponent(Label)!.string).join(',')
    const text = Array.from({ length: 20 }, (_, i) => `结算第${i + 1}行：实际获得金币与损失兵力`).join('\n')
    stage.showBlocked(text)
    assert.equal(stage.node.children.filter(n => n.name === 'StageRow' && n.active).length, 0, '关卡行不能覆盖结算正文')
    assert.equal(next.active, false, '翻页动作不能覆盖结算')
    const close = find(stage.node, 'SummaryCloseButton')!
    assert.ok(close?.hasEventListener('touch-start'), '结算必须有正常返回动作')
    const mask = find(stage.node, 'DialogContent')!, scroll = mask.getComponent(ScrollView)!
    assert.ok(scroll.content!.getComponent(UITransform)!.height > mask.getComponent(UITransform)!.height)
    assert.equal(find(stage.node, 'SummaryText')!.getComponent(Label)!.string, text)
    const footerY = close.position.y; scroll.scrollToBottom(); assert.equal(close.position.y, footerY)
    close.emit('touch-start')
    assert.equal(find(stage.node, 'SummaryPanel')!.active, false)
    assert.ok(stage.node.children.some(n => n.name === 'StageRow' && n.active))
    assert.equal(stage.node.children.filter(n => n.getComponent(Label)?.string.includes('页')).map(n => n.getComponent(Label)!.string).join(','), pageBefore)
  })
}

for (const result of [
  { name: '失败零星', currentStars: 0, historyStars: 0, earned: 0, newBest: false,
    firstLine: '0 星（历史最好） · 本次未得新星' },
  { name: '历史三星后的低星结算', currentStars: 1, historyStars: 3, earned: 0, newBest: false,
    firstLine: '3 星（历史最好） · 本次未得新星' },
  { name: '刷新历史新纪录', currentStars: 3, historyStars: 3, earned: 1, newBest: true,
    firstLine: '3 星（历史最好） · 本次新得 1 星' },
]) {
  test(`挑战结算首行只展示一次历史最好：${result.name}`, () => {
    const stage = setup(640)
    stage.attachChallenge({
      reportId: 'fixture-stage-report',
      defeated: null,
      stars: { cleared: result.currentStars > 0, noLoss: result.currentStars >= 2,
        withinRounds: result.currentStars >= 3, total: result.currentStars },
      starsEarned: result.earned,
      newBest: result.newBest,
      rewards: [], losses: [], staminaCost: 6,
      staminaCharged: result.currentStars > 0 ? 6 : 0,
      progress: { stageId: 'stage_0', stars: result.historyStars,
        cleared: result.historyStars > 0, noLoss: result.historyStars >= 2,
        withinRounds: result.historyStars >= 3,
        bestRounds: result.historyStars > 0 ? 1 : 0,
        clearedAt: result.historyStars > 0 ? 1 : 0, sweepCount: 0 },
      serverNow: 1,
    })
    const summary = find(stage.node, 'SummaryText')!.getComponent(Label)!
    assert.equal(find(stage.node, 'SummaryPanel')!.active, true, '真实结算摘要必须可见')
    assert.equal(summary.string.split('\n')[0], result.firstLine)
    assert.equal(summary.string.includes('★ 新纪录'), result.newBest)
    assert.equal(summary.string.includes('本次未通关，体力已退回'), result.currentStars === 0)
  })
}

test('扫荡足次仅全胜显示成功色，平败和混合战果显示本次胜数，关闭后可继续操作', () => {
  const stage = setup(360)
  for (const victories of [0, 1, 2]) {
    stage.attachSweep({
      results: [0, 1].map(index => ({
        defeated: null, reportId: 'battle_internal_' + index, rewards: [],
        stars: { cleared: index < victories, noLoss: false, withinRounds: false, total: index < victories ? 1 : 0 },
      })),
      totalRewards: [], staminaCost: 2, staminaCharged: 2, executed: 2, stopReason: null,
      progress: { stageId: 'stage_0', stars: 3, cleared: true, noLoss: true, withinRounds: true,
        bestRounds: 1, clearedAt: 1, sweepCount: 2 },
      serverNow: 1,
    }, 2)
    const label = find(stage.node, 'SummaryText')!.getComponent(Label)!
    assert.equal(find(stage.node, 'SummaryPanel')!.active, true)
    assert.ok(label.string.includes('胜利 ' + victories + ' 次'))
    assert.doesNotMatch(label.string, /battle_internal|合计|少扫/)
    assert.deepEqual((label.color as Color).rgba, uiTokens.TEXT_PRIMARY)
    const heading = find(stage.node, 'SummaryTitle')!.getComponent(Label)!
    assert.equal(heading.string, victories === 2 ? '扫荡全胜' : '扫荡战果')
    assert.ok(heading.fontSize > label.fontSize && label.lineHeight >= label.fontSize + 8)
    assert.deepEqual((heading.color as Color).rgba, victories === 2 ? [171, 218, 164, 255] : uiTokens.TEXT_ACCENT)
    assert.ok(find(stage.node, 'SummaryLining')?.getComponent(Graphics))
    const note = find(stage.node, 'SummaryNote')!.getComponent(Label)!
    assert.equal(note.string, '战报 2 份 · 每场独立结算')
    assert.deepEqual((note.color as Color).rgba, uiTokens.TEXT_SECONDARY)
    find(stage.node, 'SummaryCloseButton')!.emit('touch-start')
    assert.ok(stage.node.children.some(n => n.name === 'StageRow' && n.active))
  }
})

test('结算复用时，缺体力、领奖和受阻各自只保留本次标题与明细', () => {
  const stage = setup(360)
  const text = (key: string) => find(stage.node, key)!.getComponent(Label)!
  const progress = { stageId: 'stage_0', stars: 3, cleared: true, noLoss: true, withinRounds: true,
    bestRounds: 1, clearedAt: 1, sweepCount: 1 }
  stage.attachSweep({ results: [], executed: 0, totalRewards: [], progress, serverNow: 1,
    staminaCost: 0, staminaCharged: 0, stopReason: 'INSUFFICIENT_STAMINA' }, 10)
  assert.equal(text('SummaryTitle').string, '扫荡未开始')
  assert.match(text('SummaryText').string, /少扫 10 次：体力不足/)
  assert.deepEqual((text('SummaryText').color as Color).rgba, uiTokens.TEXT_PRIMARY)
  assert.equal(text('SummaryReward').string, '')
  assert.equal(text('SummaryNote').string, '战报 0 份')
  stage.attachSweep({ results: [{ defeated: null, reportId: 'battle_1', rewards: [],
    stars: { cleared: true, noLoss: true, withinRounds: true, total: 3 } }], executed: 1,
    totalRewards: [{ type: 'RESOURCE', id: 'GOLD', name: '金币', count: 4 }], progress, serverNow: 2,
    staminaCost: 1, staminaCharged: 1, stopReason: null }, 1)
  assert.equal(text('SummaryReward').string, '合计 金币 ×4')
  assert.deepEqual((text('SummaryReward').color as Color).rgba, uiTokens.TEXT_ACCENT)
  stage.showBlocked('没有可出战兵力')
  assert.equal(text('SummaryTitle').string, '暂时无法操作')
  assert.equal(text('SummaryText').string, '没有可出战兵力')
  assert.equal(text('SummaryReward').string, '')
  assert.equal(text('SummaryNote').string, '')
})

for (const viewport of [184, 211, 212]) {
  test(`矮屏净区 ${viewport} 时保留字号，十连战报在返回键上方完整显示`, () => {
    const stage = setup(viewport + 116)
    const stars = { cleared: true, noLoss: true, withinRounds: true, total: 3 }
    const reward = { type: 'RESOURCE', id: 'GOLD', name: '金币', count: 4 }
    stage.attachSweep({ results: Array.from({ length: 10 }, (_, i) => ({ defeated: null, reportId: 'r' + i, stars, rewards: [reward] })),
      executed: 10, stopReason: null, staminaCost: 10, staminaCharged: 10, totalRewards: [{ ...reward, count: 40 }],
      progress: { stageId: 'stage_0', stars: 3, cleared: true, noLoss: true, withinRounds: true,
        bestRounds: 1, clearedAt: 1, sweepCount: 10 }, serverNow: 1 }, 10)
    const mask = find(stage.node, 'DialogContent')!
    const height = mask.getComponent(UITransform)!.height
    const text = find(stage.node, 'SummaryText')!.getComponent(Label)!
    assert.equal(height, viewport)
    assert.equal(text.fontSize, 18)
    assert.equal(text.lineHeight, viewport < 212 ? 22 : 27)
    const content = mask.getComponent(ScrollView)!.content!
    assert.equal(content.getComponent(UITransform)!.height, height)
    const note = find(stage.node, 'SummaryNote')!
    assert.ok(note.position.y - note.getComponent(UITransform)!.height / 2 >= -height)
  })
}
test('立即关窗不重现过期余额，体力刷新失败时仍可辨识状态', () => {
  const stage = setup(360)
  const label = (name: string) => find(stage.node, name)!.getComponent(Label)!.string
  const resp = { current: 84, cap: 120, nextPointAt: 4000, boughtToday: 1, recoverPerHour: 5, buyCostGold: 20, serverNow: 1 }
  stage.attachStamina(resp, 200)
  stage.showStaminaStatus('refreshing')
  stage.showBlocked('没有可出战兵力')
  find(stage.node, 'SummaryCloseButton')!.emit('touch-start')
  assert.match(label('StaminaText'), /更新中/)
  assert.doesNotMatch(label('Header') + label('BuyText'), /体力 110|金币 200/)
  stage.showStaminaStatus('failed')
  assert.match(label('StaminaText'), /刷新失败/)
  stage.attachStamina({ ...resp, current: 78 }, 203)
  assert.match(label('StaminaText'), /体力 78[/]120/)
  assert.match(label('BuyText'), /金币 203/)
})
