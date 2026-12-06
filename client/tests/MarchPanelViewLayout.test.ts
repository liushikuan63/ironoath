/** 运行真实行军场景类检查节点自身框，实际Cocos字形和指针另验。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { PANEL_FRAME_BAND } from '../assets/scripts/game/art/ArtFamilies'
import type { MarchPanelRow } from '../assets/scripts/game/world/MarchPanel'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  width = 100
  height = 100
  anchorX = .5
  anchorY = .5
  setContentSize(size: Size): void { this.width = size.width; this.height = size.height }
  setAnchorPoint(x: number, y: number): void { this.anchorX = x; this.anchorY = y }
}
class Graphics {
  fillColor: unknown
  strokeColor: unknown
  lineWidth = 0
  rect(..._values: number[]): void {}
  roundRect(..._values: number[]): void {}
  fill(): void {}
  stroke(): void {}
  clear(): void {}
}
class Label {
  static HorizontalAlign = { LEFT: 0, CENTER: 1 }
  static VerticalAlign = { CENTER: 1 }
  static Overflow = { NONE: 0, SHRINK: 2 }
  node!: Node
  string = ''
  fontSize = 0
  color: unknown
  horizontalAlign = 0
  verticalAlign = 0
  overflow = 0
  enableWrapText = true
  useSystemFont = false
  fontFamily = ''
}
class Node {
  parent: Node | null = null
  position = new Vec3()
  layer = 1
  active = true
  readonly children: Node[] = []
  private readonly components = new Map<unknown, unknown>()
  private readonly listeners = new Map<string, Array<() => void>>()
  constructor(readonly name: string) {}
  addChild(node: Node): void { node.parent = this; this.children.push(node) }
  addComponent<T extends object>(type: new () => T): T {
    const component = new type()
    Object.assign(component, { node: this })
    this.components.set(type, component)
    return component
  }
  getComponent<T>(type: new () => T): T | null { return this.components.get(type) as T | undefined ?? null }
  getChildByName(name: string): Node | null { return this.children.find(child => child.name === name) ?? null }
  setPosition(value: Vec3): void { this.position = value }
  on(event: string, listener: () => void, _owner?: unknown): void {
    this.listeners.set(event, [...this.listeners.get(event) ?? [], listener])
  }
  off(event: string): void { this.listeners.delete(event) }
  emit(event: string): void { for (const listener of this.listeners.get(event) ?? []) listener() }
  destroy(): void {}
}
class Color { constructor(..._values: number[]) {} }
interface MarchScene {
  onAction: ((action: string, marchId: string) => void) | null
  render(rows: readonly MarchPanelRow[], requesting: ReadonlySet<string>): void
}
interface Rect { left: number; right: number; top: number; bottom: number }
function load(name: string, bindings: Record<string, unknown>): Record<string, unknown> {
  const source = readFileSync(path.join(process.cwd(), 'assets/scripts/scene', name + '.ts'), 'utf8')
  const ast = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(ts.factory.updateSourceFile(ast,
    ast.statements.filter(statement => !ts.isImportDeclaration(statement))))
  const code = ts.transpileModule(stripped, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
  } }).outputText
  const exports: Record<string, unknown> = {}
  runInNewContext(code, { exports, Node, Label, UITransform, Size, Vec3, Color, Graphics, ...bindings })
  return exports
}
function setup(themed: boolean): { root: Node; scene: MarchScene } {
  const font = load('UiFont', {})
  const March = load('MarchPanelView', { ...font, PANEL_FRAME_BAND,
    hasArt: () => themed, applySlicedSprite: () => themed, applyCommandButton: () => themed,
  }).MarchPanelView as new (parent: Node, width: number, height: number) => MarchScene
  const root = new Node('Canvas')
  return { root, scene: new March(root, 960, 540) }
}
function child(parent: Node, name: string): Node {
  const node = parent.getChildByName(name)
  assert.ok(node, 'Missing production node ' + name)
  return node
}
function rect(node: Node): Rect {
  const box = node.getComponent(UITransform)
  assert.ok(box)
  return { left: node.position.x - box.width * box.anchorX,
    right: node.position.x + box.width * (1 - box.anchorX),
    top: node.position.y + box.height * (1 - box.anchorY),
    bottom: node.position.y - box.height * box.anchorY }
}
function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom
}
function row(overrides: Partial<MarchPanelRow> = {}): MarchPanelRow {
  return { marchId: 'original-march-id', title: '未知行军动作 · 目标 (291, 159)',
    detail: '行军中 · 当前 (290, 157) · 载重 7/99', remainingText: '9分59秒后到达',
    action: 'recall', actionText: '召回', ...overrides }
}
for (const themed of [true, false]) {
  const style = themed ? '主题按钮' : 'Graphics回退'
  test(style + '倒计时与动作按钮留12px并保完整单行文本', () => {
    const { root, scene } = setup(themed)
    const first = child(child(root, 'MarchPanel'), 'MarchRow-0')
    const remaining = child(first, 'Remaining').getComponent(Label)!
    for (const text of ['9分59秒后到达', '999时59分59秒后到达', '已到达']) {
      scene.render([row({ remainingText: text })], new Set())
      assert.equal(remaining.string, text)
      assert.equal(remaining.fontSize, 13)
      assert.equal(remaining.enableWrapText, false)
      assert.equal(remaining.overflow, Label.Overflow.SHRINK)
      assert.equal(rect(child(first, 'Action')).left - rect(remaining.node).right, 12)
      for (const name of ['Title', 'Detail', 'Action']) {
        assert.equal(overlaps(rect(remaining.node), rect(child(first, name))), false, name)
      }
    }
  })
  test(style + 'pending与未知状态刷新保留原动作映射且清理旧监听', () => {
    const { root, scene } = setup(themed)
    const first = child(child(root, 'MarchPanel'), 'MarchRow-0')
    const action = child(first, 'Action')
    const remaining = child(first, 'Remaining').getComponent(Label)!
    const received: string[] = []
    scene.onAction = (kind, id) => received.push(kind + '/' + id)
    scene.render([row()], new Set())
    action.emit('touch-start')
    assert.deepEqual(received, ['recall/original-march-id'])
    scene.render([row()], new Set(['original-march-id']))
    assert.equal(remaining.string, '处理中…')
    assert.equal(rect(action).left - rect(remaining.node).right, 12)
    action.emit('touch-start')
    assert.equal(received.length, 1)
    scene.render([row({ action: null, actionText: null, remainingText: '' })], new Set())
    assert.equal(action.active, false)
    action.emit('touch-start')
    assert.equal(received.length, 1)
    scene.render([row({ marchId: 'collect-id', action: 'collect', actionText: '收取' })], new Set())
    action.emit('touch-start')
    assert.deepEqual(received, ['recall/original-march-id', 'collect/collect-id'])
    scene.render([], new Set())
    assert.equal(first.active, false)
    action.emit('touch-start')
    assert.equal(received.length, 2)
  })
}
