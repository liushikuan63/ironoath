/** 运行真实 BagPanelView/UiFont 方法。节点桩只验证自身框和事件映射，实画另由运行时截图验收。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { buildBagPanel, buildResourcePanel, chestReceiptText } from '../assets/scripts/game/bag/BagPanel'
import type { BagPanelView as BagData } from '../assets/scripts/game/bag/BagPanel'
import type { BagItem, BagListResp, OpenBatchResp, ResourceDetailResp } from '../assets/scripts/net/generated/BagProtocol'
import { clampPage, contentPerPage, pageCount, pageNotice, pageWindow } from '../assets/scripts/game/ui/PanelPaging'
import { resourceName } from '../assets/scripts/game/ui/ResourceNames'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  // Cocos UITransform 的默认 100×100 会暴露只限制父按钮而漏掉 Caption 的回归。
  width = 100
  height = 100
  setContentSize(size: Size): void { this.width = size.width; this.height = size.height }
  anchorX = .5
  anchorY = .5
  setAnchorPoint(x: number, y: number): void { this.anchorX = x; this.anchorY = y }
}
class Graphics {
  fillColor: unknown
  strokeColor: unknown
  lineWidth = 0
  clear(): void {}
  roundRect(..._values: number[]): void {}
  rect(..._values: number[]): void {}
  fill(): void {}
  stroke(): void {}
}
class Label {
  static HorizontalAlign = { LEFT: 0, CENTER: 1, RIGHT: 2 }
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
  commandState = ''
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
  off(event: string): void { this.listeners.delete(event) }
  removeFromParent(): void {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
  destroy(): void {
    if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1)
    this.parent = null
  }
}
class Component { node = new Node('host') }
class Color { constructor(readonly r: number, readonly g: number, readonly b: number, readonly a: number) {} }

interface Rect { x: number; y: number; width: number; height: number }
interface BagScene {
  node: Node
  bag: BagData | null
  tab: 'resource' | 'bag'
  bagPageType: string | null
  page: number
  receipt: string | null
  rowPool: { acquire(): Node; releaseAll(nodes: Iterable<Node>): void } | null
  drawnRows: Node[]
  onUseItem: ((itemId: string, needsTarget: boolean) => void) | null
  onOpenBatch: ((itemId: string, count: number) => void) | null
  attachBag(resp: BagListResp): void
  attachResources(resp: ResourceDetailResp): void
  switchTab(tab: 'resource' | 'bag'): void
  selectBagPage(type: string | null): void
  showBlocked(message: string): void
  clearBlocked(): void
  showChestReceipt(resp: OpenBatchResp): void
  createRow(): Node
  render(): void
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
    clampPage, contentPerPage, pageCount, pageNotice, pageWindow,
    buildBagPanel, buildResourcePanel, chestReceiptText, resourceName,
    view: { getVisibleSize: () => new Size(1920, 1080) },
    applyAnyIconSprite: () => false,
    resourceIconKey: () => null,
    applyCommandButton: (node: Node, state: string) => { node.commandState = state; return themed },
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
/** 执行生产 render / renderRow / NodePool。只有 Cocos 节点与美术加载是桩。 */
function setupRendering(themed: boolean, types = Array.from({ length: 12 }, () => 'CHEST')): BagScene {
  const scene = setup(themed, types)
  const Pool = exportsFor('NodePool', {}).NodePool as new (parent: Node, factory: () => Node) => NonNullable<BagScene['rowPool']>
  scene.rowPool = new Pool(scene.node, () => scene.createRow())
  scene.switchTab('resource')
  scene.switchTab('bag')
  scene.render()
  return scene
}

/** 从生产 AST 读取回调再执行，防止测试自行复制一条永远接通的错误分流。 */
function bootstrapBagCallbacks(scene: BagScene, onDispatch: (action: string) => void): {
  error: (panel: string, message: string) => void
  use: (itemId: string, needsTarget: boolean) => void
  open: (itemId: string, count: number) => void
} {
  const source = readFileSync(path.join(process.cwd(), 'assets/scripts/scene/GameBootstrap.ts'), 'utf8')
  const ast = ts.createSourceFile('GameBootstrap.ts', source, ts.ScriptTarget.ES2020, true)
  const callbacks = new Map<string, string>()
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'error' && ts.isArrowFunction(node.initializer)) {
      callbacks.set('error', node.initializer.getText(ast))
    }
    if (ts.isBinaryExpression(node) && ts.isArrowFunction(node.right)) {
      const name = node.left.getText(ast)
      if (name === 'bag.onUseItem' || name === 'bag.onOpenBatch') callbacks.set(name, node.right.getText(ast))
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  const load = (name: string): unknown => {
    const callback = callbacks.get(name)
    assert.ok(callback, 'Missing production callback ' + name)
    const code = ts.transpileModule('return (' + callback + ')', { compilerOptions: {
      target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None,
    } }).outputText
    return runInNewContext('(function () {' + code + '}).call(host)', {
      bag: scene, city: null, stage: null, console: { warn: () => undefined },
      host: { root: { useItem: () => onDispatch('use'), openChestBatch: () => onDispatch('open') } },
    })
  }
  return { error: load('error'), use: load('bag.onUseItem'), open: load('bag.onOpenBatch') } as {
    error: (panel: string, message: string) => void
    use: (itemId: string, needsTarget: boolean) => void
    open: (itemId: string, count: number) => void
  }
}

function receiptResponse(): OpenBatchResp {
  return { consumed: 1, results: [{ type: 'RESOURCE', id: 'WOOD', count: 1000, name: '木材' }],
    overflow: [], mailId: null, seed: 1, serverNow: 1000 }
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
  return { x: x - box.width * box.anchorX, y: y - box.height * box.anchorY, width: box.width, height: box.height }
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
  test(art + '初进、切类与库存刷新时，唯一高亮跟随实际显示的分类', () => {
    const many = Array<string>(12).fill('SPEEDUP')
    const types = [...many, ...Array<string>(12).fill('CHEST'), 'RESOURCE']
    const scene = setupRendering(themed, types)
    const holder = child(scene.node, 'BagPages')
    const selected = (type: string, first: number) => {
      assert.equal(holder.active, true)
      assert.equal(child(scene.drawnRows[0]!, 'Title').getComponent(Label)?.string,
        '服务端物品' + first + ' ×' + (first + 1))
      assert.deepEqual(holder.children.filter(n => n.commandState === 'hover').map(n => n.name), ['Page_' + type])
      for (const button of holder.children) {
        assert.deepEqual(caption(button).color, button.name === 'Page_' + type
          ? new Color(184, 134, 11, 255) : new Color(150, 140, 124, 255))
      }
    }
    selected('SPEEDUP', 0)
    child(scene.node, 'NextPageButton').emit('touch-start')
    selected('SPEEDUP', 6)
    child(holder, 'Page_CHEST').emit('touch-start')
    selected('CHEST', 12)
    child(scene.node, 'NextPageButton').emit('touch-start')
    scene.attachBag(response(types))
    selected('CHEST', 18)
    scene.attachBag(response([...many, 'RESOURCE']))
    assert.equal(scene.page, 0)
    selected('SPEEDUP', 0)
    scene.attachBag(response(['RESOURCE', ...many]))
    selected('RESOURCE', 0)
  })
  test(art + '宝箱品质避开全开，行复用后普通物品及零库存复原，点击只发当前行一次', () => {
    const scene = setupRendering(themed, ['CHEST', 'SPEEDUP'])
    const row = scene.drawnRows[0]!
    const value = child(row, 'Value'), open = child(row, 'OpenBatchButton'), use = child(row, 'UseButton')
    const calls: unknown[] = []
    scene.onUseItem = (id, target) => calls.push(['use', id, target])
    scene.onOpenBatch = (id, count) => calls.push(['open', id, count])
    for (const rarity of ['N', 'R', 'SR', 'SSR'] as const) {
      const data = response(['CHEST', 'SPEEDUP'])
      scene.attachBag({ ...data, items: [{ ...data.items[0]!, rarity, count: 3 }, data.items[1]!] })
      assert.equal(scene.drawnRows[0], row)
      assert.equal(value.getComponent(Label)?.string, rarity)
      assert.ok(open.active && use.active)
      assert.ok(own(value).x + own(value).width < own(open).x, '品质右边缘必须在全开左侧')
      assert.ok(!overlap(own(value), own(child(row, 'Title'))))
      assert.ok(!overlap(own(open), own(use)))
    }
    open.emit('touch-start')
    child(child(scene.node, 'BagPages'), 'Page_SPEEDUP').emit('touch-start')
    assert.equal(scene.drawnRows[0], row)
    assert.equal(value.position.x, 220)
    assert.ok(!open.active && use.active)
    open.emit('touch-start')
    use.emit('touch-start')
    child(child(scene.node, 'BagPages'), 'Page_CHEST').emit('touch-start')
    assert.ok(own(value).x + own(value).width < own(open).x)
    scene.attachBag({ ...response(['CHEST']), items: [{ ...item('CHEST', 0), count: 0 }] })
    assert.equal(open.active, false)
    assert.equal(value.position.x, 220)
    open.emit('touch-start')
    assert.deepEqual(calls, [['open', 'server-item-0', 3], ['use', 'server-item-1', true]])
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
  test(art + '生产报错回调把背包失败替换到真实提示Label，不沿用上一条开箱成功', () => {
    const scene = setupRendering(themed, ['CHEST'])
    const warning = child(scene.node, 'Warning').getComponent(Label)!
    scene.showChestReceipt(receiptResponse())
    const previous = warning.string
    assert.match(previous, /开了 1 个/)
    bootstrapBagCallbacks(scene, () => undefined).error('bag', '该道具暂不能使用')
    assert.notEqual(warning.string, previous)
    assert.equal(warning.string, '该道具暂不能使用')
    assert.equal(scene.receipt, null)
    assert.deepEqual(warning.color, new Color(200, 96, 64, 255))
    assert.ok(inside(own(warning.node), own(child(scene.node, 'WarningPlate'))))
  })
  test(art + '失败原因经真实attach与翻页保持，切换主或类型页签才清除', () => {
    const scene = setupRendering(themed)
    const warning = child(scene.node, 'Warning').getComponent(Label)!
    scene.showBlocked('本次操作暂不可用')
    scene.attachBag(response(Array.from({ length: 12 }, () => 'CHEST')))
    scene.attachResources({ resources: [], serverNow: 1000 })
    assert.equal(scene.tab, 'bag')
    assert.equal(warning.string, '本次操作暂不可用 · ' + pageNotice(0, 2))
    child(scene.node, 'NextPageButton').emit('touch-start')
    assert.equal(scene.page, 1)
    assert.equal(warning.string, '本次操作暂不可用 · ' + pageNotice(1, 2))
    scene.selectBagPage('CHEST')
    assert.equal(scene.page, 0)
    assert.equal(warning.string.includes('本次操作暂不可用'), false)
    scene.showBlocked('第二次操作暂不可用')
    scene.switchTab('resource')
    assert.equal(warning.string, '')
  })
  test(art + '真实使用与全开按钮进入生产动作回调时清除上一条失败', () => {
    const scene = setupRendering(themed, ['CHEST'])
    const warning = child(scene.node, 'Warning').getComponent(Label)!
    const dispatched: string[] = []
    const callbacks = bootstrapBagCallbacks(scene, action => dispatched.push(action + ':' + warning.string))
    scene.onUseItem = callbacks.use
    scene.onOpenBatch = callbacks.open
    scene.showBlocked('上一次使用失败')
    child(scene.drawnRows[0]!, 'UseButton').emit('touch-start')
    assert.deepEqual(dispatched, ['use:'])
    scene.showBlocked('上一次全开失败')
    child(scene.drawnRows[0]!, 'OpenBatchButton').emit('touch-start')
    assert.deepEqual(dispatched, ['use:', 'open:'])
  })
  test(art + '失败后的成功开箱恢复绿色回执，后续attach保留并在切页后恢复警示色', () => {
    const scene = setupRendering(themed, ['CHEST'])
    const warning = child(scene.node, 'Warning').getComponent(Label)!
    scene.showBlocked('旧失败')
    scene.showChestReceipt(receiptResponse())
    const text = warning.string
    assert.match(text, /开了 1 个/)
    assert.deepEqual(warning.color, new Color(120, 176, 96, 255))
    scene.attachBag(response(['CHEST']))
    scene.attachResources({ resources: [], serverNow: 1000 })
    assert.equal(warning.string, text)
    scene.switchTab('resource')
    assert.equal(warning.string, '')
    assert.deepEqual(warning.color, new Color(200, 96, 64, 255))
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
