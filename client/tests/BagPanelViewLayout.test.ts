/** 运行真实 BagPanelView/UiFont 方法。节点桩只验证自身框和事件映射，实画另由运行时截图验收。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { buildBagPanel } from '../assets/scripts/game/bag/BagPanel'
import type { BagPanelView as BagData } from '../assets/scripts/game/bag/BagPanel'
import type { BagItem, BagListResp } from '../assets/scripts/net/generated/BagProtocol'
import { pageNotice } from '../assets/scripts/game/ui/PanelPaging'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  // Cocos UITransform 的默认 100×100 会暴露只限制父按钮而漏掉 Caption 的回归。
  width = 100
  height = 100
  setContentSize(size: Size): void { this.width = size.width; this.height = size.height }
}
class Graphics {
  fillColor: unknown
  strokeColor: unknown
  lineWidth = 0
  roundRect(..._values: number[]): void {}
  rect(..._values: number[]): void {}
  fill(): void {}
  stroke(): void {}
}
class Label {
  static HorizontalAlign = { CENTER: 1 }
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
  lineHeight = 40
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
  getChildByName(name: string): Node | null { return this.children.find(node => node.name === name) ?? null }
  setPosition(position: Vec3): void { this.position = position }
  on(event: string, listener: () => void, _owner?: unknown): void {
    this.listeners.set(event, [...this.listeners.get(event) ?? [], listener])
  }
  emit(event: string): void { for (const listener of this.listeners.get(event) ?? []) listener() }
  destroy(): void {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
}
class Component { node = new Node('host') }
class Color { constructor(..._values: number[]) {} }

interface Rect { x: number; y: number; width: number; height: number }
interface BagScene {
  node: Node
  bag: BagData | null
  tab: 'resource' | 'bag'
  bagPageType: string | null
  page: number
  receipt: string | null
  buildHeader(height: number): void
  buildBagPages(height: number): void
  renderBagPages(): void
  bagRows(): Array<{ itemId: string; title: string; count: number }>
  paintPager(pages: number, total: number, warning: string, rowY: number): void
}
function exportsFor(name: string, bindings: Record<string, unknown>): Record<string, unknown> {
  const source = readFileSync(path.join(process.cwd(), 'assets/scripts/scene', name + '.ts'), 'utf8')
  const ast = ts.createSourceFile(name + '.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(ts.factory.updateSourceFile(ast,
    ast.statements.filter(statement => !ts.isImportDeclaration(statement))))
  const code = ts.transpileModule(stripped, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
  } }).outputText
  const exports: Record<string, unknown> = {}
  runInNewContext(code, { exports, _decorator: { ccclass: () => (klass: unknown) => klass },
    Node, Component, Color, UITransform, Graphics, Label, Size, Vec3, ...bindings })
  return exports
}
function item(type: string, index: number): BagItem {
  return { itemId: 'server-item-' + index, name: '服务端物品' + index, type, rarity: 'R',
    obtainFrom: null, count: index + 1, stackMax: 100, sortKey: index,
    effectKind: 'NONE', batchCap: 0, effectTarget: null }
}
function response(types: string[]): BagListResp {
  return { items: types.map(item), capacityUsed: types.length, capacityMax: 100 }
}
function setup(themed: boolean, types = ['FUTURE_ITEM_TYPE_0', 'FUTURE_ITEM_TYPE_1']): BagScene {
  const font = exportsFor('UiFont', {})
  const Bag = exportsFor('BagPanelView', { ...font,
    pageNotice,
    applyCommandButton: () => themed,
    applySlicedSprite: () => themed,
    itemArtKeyForConfig: (id: string) => 'item:' + id,
  }).BagPanelView as new () => BagScene
  const scene = new Bag()
  scene.buildHeader(1080)
  scene.buildBagPages(1080)
  scene.bag = buildBagPanel(response(types))
  scene.tab = 'bag'
  scene.renderBagPages()
  return scene
}
function child(node: Node, name: string): Node {
  const found = node.getChildByName(name)
  assert.ok(found, 'Missing production node ' + name)
  return found
}
function caption(node: Node): Label {
  const result = child(node, 'Caption').getComponent(Label)
  assert.ok(result)
  return result
}
function own(node: Node): Rect {
  const box = node.getComponent(UITransform)
  assert.ok(box, node.name + ' must have its own UITransform')
  let x = node.position.x, y = node.position.y
  for (let parent = node.parent; parent; parent = parent.parent) {
    x += parent.position.x
    y += parent.position.y
  }
  // 只读取节点自身几何。父级 getBoundingBoxToWorld 的子节点并集不能证明文字落在按钮内。
  return { x: x - box.width / 2, y: y - box.height / 2, width: box.width, height: box.height }
}
function inside(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x - .001 && inner.y >= outer.y - .001
    && inner.x + inner.width <= outer.x + outer.width + .001
    && inner.y + inner.height <= outer.y + outer.height + .001
}
function overlap(first: Rect, second: Rect): boolean {
  return first.x < second.x + second.width && second.x < first.x + first.width
    && first.y < second.y + second.height && second.y < first.y + first.height
}
function fitted(button: Node): void {
  const label = caption(button)
  const labelBox = own(label.node), buttonBox = own(button)
  assert.ok(inside(labelBox, buttonBox), button.name + ' Caption自身框必须完整落在按钮内')
  assert.equal(labelBox.width, buttonBox.width - 12)
  assert.equal(labelBox.height, 27)
  assert.equal(label.node.position.x, 0)
  assert.equal(label.node.position.y, 0)
  assert.equal(label.overflow, Label.Overflow.SHRINK)
  assert.equal(label.enableWrapText, false)
  assert.equal(label.verticalAlign, Label.VerticalAlign.CENTER)
}

for (const themed of [true, false]) {
  const art = themed ? '主题按钮' : 'Graphics回退按钮'
  test(art + '满仓说明与开箱回执带页码时文字自身框都在提示底板内', () => {
    const scene = setup(themed)
    const plate = child(scene.node, 'WarningPlate')
    const warning = child(scene.node, 'Warning').getComponent(Label)
    assert.ok(warning)
    const texts = [
      '未知资源 已满仓，产出已停止。扩建仓库或消耗掉一部分后才会恢复',
      '背包已满，再获得道具可能无法入包',
      '已开启资源箱，获得服务端资源奖励',
    ]
    for (const text of texts) {
      scene.paintPager(2, 30, text, 100)
      assert.equal(warning.string, text + ' · ' + pageNotice(scene.page, 2))
      assert.ok(inside(own(warning.node), own(plate)), '说明文字自身框超出提示底板')
      assert.equal(own(warning.node).width, own(plate).width - 12)
      assert.equal(own(warning.node).height, own(plate).height)
      assert.equal(warning.fontSize, 15)
      assert.equal(warning.lineHeight, 21)
      assert.equal(warning.enableWrapText, false)
      assert.equal(warning.overflow, Label.Overflow.SHRINK)
    }
  })
  test(art + '两类长中文回退页签自身框在按钮内，且不侵入上方主页签', () => {
    const scene = setup(themed), holder = child(scene.node, 'BagPages')
    assert.equal(holder.active, true)
    assert.deepEqual(own(holder), { x: -320, y: 395, width: 640, height: 30 })
    for (const button of holder.children) {
      fitted(button)
      assert.ok(inside(own(button), own(holder)))
      for (const name of ['Tab_resource', 'Tab_bag']) {
        assert.equal(overlap(own(caption(button).node), own(caption(child(scene.node, name)).node)), false)
      }
    }
  })
  test(art + '资源明细与背包主页签自身框在110×34按钮内', () => {
    const scene = setup(themed)
    for (const name of ['Tab_resource', 'Tab_bag']) {
      const button = child(scene.node, name)
      assert.equal(own(button).width, 110)
      assert.equal(own(button).height, 34)
      fitted(button)
    }
  })
  test(art + '类型增加后按真实动态宽度约束Caption，页签之间无重叠', () => {
    const scene = setup(themed, ['SPEEDUP', 'RESOURCE', 'CHEST', 'MATERIAL', 'BUFF', 'FUTURE_A', 'FUTURE_B'])
    const buttons = child(scene.node, 'BagPages').children
    assert.equal(buttons.length, 7)
    assert.ok(own(buttons[0]!).width < 112)
    buttons.forEach(fitted)
    for (let index = 1; index < buttons.length; index++) {
      assert.equal(overlap(own(buttons[index - 1]!), own(buttons[index]!)), false)
    }
  })
  test(art + '同数量回退文案可相同，真实类型与选中页物品保持独立', () => {
    const scene = setup(themed), holder = child(scene.node, 'BagPages')
    assert.deepEqual(holder.children.map(node => node.name), ['Page_FUTURE_ITEM_TYPE_0', 'Page_FUTURE_ITEM_TYPE_1'])
    assert.deepEqual(holder.children.map(node => caption(node).string), ['未知物品类型 1', '未知物品类型 1'])
    assert.equal(scene.bagRows()[0]?.itemId, 'server-item-0')
    scene.page = 3
    scene.receipt = '旧回执'
    child(holder, 'Page_FUTURE_ITEM_TYPE_1').emit('touch-start')
    assert.equal(scene.bagPageType, 'FUTURE_ITEM_TYPE_1')
    assert.equal(scene.page, 0)
    assert.equal(scene.receipt, null)
    assert.deepEqual(Array.from(scene.bagRows(), row => [row.itemId, row.title, row.count]),
      [['server-item-1', '服务端物品1 ×2', 2]])
  })
  test(art + '切回资源页及空/单类型保持页签条隐藏，重画不留旧页签', () => {
    const scene = setup(themed), holder = child(scene.node, 'BagPages')
    scene.renderBagPages()
    assert.equal(holder.children.length, 2)
    scene.tab = 'resource'
    scene.renderBagPages()
    assert.equal(holder.active, false)
    assert.equal(holder.children.length, 0)
    scene.tab = 'bag'
    for (const types of [[], ['FUTURE_ONLY']]) {
      scene.bag = buildBagPanel(response(types))
      scene.renderBagPages()
      assert.equal(holder.active, false)
      assert.equal(holder.children.length, 0)
    }
  })
}
