/** 运行真实科技View绘制和分页方法；节点桩不代替Cocos实图/原生触摸。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as paging from '../assets/scripts/game/ui/PanelPaging'
import { PANEL_IRON_INSET } from '../assets/scripts/game/art/ArtFamilies'
import { techSpeedUpText } from '../assets/scripts/game/tech/TechPanel'
import type { TechPanelView as TechData } from '../assets/scripts/game/tech/TechPanel'
import type { TechSpeedUpResp } from '../assets/scripts/net/generated/TechProtocol'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class UITransform {
  width = 0; height = 0
  setAnchorPoint(): void {}
  setContentSize(size: Size | number, height?: number): void {
    this.width = typeof size === 'number' ? size : size.width
    this.height = typeof size === 'number' ? height! : size.height
  }
}
class Graphics {
  fillColor: unknown
  rectangle: readonly number[] = []
  rect(x: number, y: number, width: number, height: number): void {
    this.rectangle = [x, y, width, height]
  }
  fill(): void {}
}
class Label {
  static HorizontalAlign = { LEFT: 0, CENTER: 1, RIGHT: 2 }
  node!: Node
  string = ''; color: unknown; fontSize = 0; lineHeight = 0; horizontalAlign = 0
  enableWrapText = true
}
class Node {
  parent: Node | null = null; active = true; position = new Vec3()
  readonly children: Node[] = []; private components = new Map<unknown, unknown>()
  private listeners = new Map<string, () => void>()
  constructor(readonly name: string) {}
  addChild(n: Node): void { n.parent = this; this.children.push(n) }
  addComponent<T extends object>(type: new () => T): T {
    const c = new type()
    if (c instanceof Label) c.node = this
    this.components.set(type, c)
    return c
  }
  getComponent<T>(type: new () => T): T | null { return this.components.get(type) as T ?? null }
  setPosition(p: Vec3): void { this.position = p }
  on(event: string, fn: () => void): void { this.listeners.set(event, fn) }
  emit(event: string): void { this.listeners.get(event)?.() }
  destroy(): void { const siblings = this.parent?.children; if (siblings) siblings.splice(siblings.indexOf(this), 1) }
}
class Component { node = new Node('techPanel') }
class Color { constructor(..._args: number[]) {} }
interface TechHarness {
  node: Node
  onClose: (() => void) | null
  resetSession?: () => void
  render(data: TechData, reveal?: boolean): void
  attachTechSpeedUp(resp: TechSpeedUpResp): void
  hide(): void
  onDestroy(): void
}
function setup(height: number): { tech: TechHarness; size: { width: number; height: number } } {
  const source = readFileSync(path.join(process.cwd(), 'assets/scripts/scene/TechPanelView.ts'), 'utf8')
  const ast = ts.createSourceFile('view.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(ts.factory.updateSourceFile(ast, ast.statements.filter(s => !ts.isImportDeclaration(s))))
  const code = ts.transpileModule(stripped, { compilerOptions: { target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS, experimentalDecorators: true } }).outputText
  const exports: Record<string, unknown> = {}, size = { width: 960, height }
  runInNewContext(code, { exports, _decorator: { ccclass: () => (klass: unknown) => klass },
    Node, Component, Color, Graphics, Label, UITransform, Vec3, Size, ...paging,
    PANEL_IRON_INSET, techSpeedUpText, DIALOG_SCRIM: new Color(0, 0, 0, 170),
    applyDialogButton: () => {}, paintCompactDialogFrame: () => {}, observeDialogSize: () => {},
    capWidth: (label: Label, width: number) => {
      label.node.getComponent(UITransform)!.setContentSize(width, 27)
      return label
    },
    view: { getVisibleSize: () => size }, applySystemUiFont: (label: Label) => label })
  return { tech: new (exports.TechPanelView as new () => TechHarness)(), size }
}
function data(queueText: string | null = null): TechData {
  return { academyText: '学院 Lv1', queueText, noticeText: null, rows: Array.from({ length: 11 }, (_, i) => ({
    techId: 'tech_' + i, name: '研究项目' + i, schoolText: ['农政', '军事', '商贸', '城防'][Math.floor(i / 3)]!,
    levelText: '0 / 30 级', effectText: '木材产量 +4%/级', costText: '木材 600 · 石料 200',
    timeText: '13 分', canResearch: true, reasonText: null,
  })) }
}
function button(tech: TechHarness, name: string): Node | undefined { return tech.node.children.find(n => n.name === name) }
function inside(node: Node, height: number): void {
  const box = node.getComponent(UITransform)!
  let y = node.position.y
  for (let parent = node.parent; parent !== null; parent = parent.parent) y += parent.position.y
  assert.ok(y - box.height / 2 >= -height / 2, node.name + ' below viewport')
  assert.ok(y + box.height / 2 <= height / 2, node.name + ' above viewport')
}
for (const height of [443.6018957345971, 360, 640]) {
  test(`科技${height}高：关闭/翻页/研究可见且全部11项可达`, () => {
    const { tech } = setup(height), visited = new Set<string>(); tech.render(data())
    for (let page = 0; page < 20; page++) {
      inside(button(tech, 'close')!, height)
      for (const node of tech.node.children.filter(n => n.name.startsWith('research-'))) {
        inside(node, height); visited.add(node.name)
        assert.ok(node.position.y - node.getComponent(UITransform)!.height / 2 > button(tech, 'close')!.position.y + 18)
      }
      const next = button(tech, 'TechNextPageButton'); if (!next) break
      inside(next, height); next.emit('touch-start')
    }
    assert.equal(visited.size, 11, 'every server row must remain reachable')
    button(tech, 'close')!.emit('touch-start'); assert.equal(tech.node.active, false)
  })
}
test('科技队列占位后所有项目仍可翻到，缩短列表会夹回有效页', () => {
  const { tech } = setup(443.6018957345971); tech.render(data('正在研究 · 还剩 10 秒'))
  const visited = new Set<string>()
  for (let i = 0; i < 20; i++) {
    for (const node of tech.node.children.filter(n => n.name.startsWith('research-'))) visited.add(node.name)
    const next = button(tech, 'TechNextPageButton'); if (!next) break; next.emit('touch-start')
  }
  assert.equal(visited.size, 11)
  const shorter = data(); tech.render({ ...shorter, rows: shorter.rows.slice(0, 1) })
  assert.ok(button(tech, 'research-tech_0'))
  assert.equal(button(tech, 'TechNextPageButton'), undefined)
})

test('隐藏研究页接收后台刷新后保持关闭，显式打开才显示', () => {
  const { tech } = setup(443.6018957345971)
  tech.hide()
  tech.render(data('正在研究 · 还剩 10 秒'), false)
  assert.equal(tech.node.active, false, '背包研究令刷新不能遮住当前页面')
  assert.equal(tech.node.children.length, 0, '隐藏更新只保存数据')

  tech.render(data('正在研究 · 还剩 9 秒'), true)
  assert.equal(tech.node.active, true)
  assert.ok(button(tech, 'SpeedUpResearchButton'))
})

test('已打开研究页后台刷新会重绘，关闭后再次刷新保持隐藏', () => {
  const { tech } = setup(443.6018957345971)
  tech.render(data('正在研究 · 还剩 10 秒'))
  tech.render(data(), false)
  assert.equal(tech.node.active, true)
  assert.equal(button(tech, 'SpeedUpResearchButton'), undefined, '研究完成后队列按钮应消失')
  assert.ok(button(tech, 'research-tech_0'))

  tech.hide()
  tech.render(data('正在研究 · 还剩 9 秒'), false)
  assert.equal(tech.node.active, false)
})

test('关闭研究面板时只通知一次编排层', () => {
  const { tech } = setup(443.6018957345971)
  let closeCount = 0
  tech.onClose = () => { closeCount++ }
  tech.render(data())

  button(tech, 'close')!.emit('touch-start')

  assert.equal(tech.node.active, false)
  assert.equal(closeCount, 1)
})

test('销毁研究面板使迟到刷新失效并通知编排层', () => {
  const { tech } = setup(443.6018957345971)
  const receipt: TechSpeedUpResp = {
    techId: 'tech_0', reducedSeconds: 60, remainingSeconds: 500, finished: false,
  }
  let closeCount = 0
  tech.onClose = () => { closeCount++ }
  tech.render(data())

  tech.onDestroy()

  assert.equal(tech.node.active, false)
  assert.equal(tech.node.children.length, 0)
  assert.equal(closeCount, 1)

  tech.render(data(), true)
  tech.attachTechSpeedUp(receipt)
  tech.onDestroy()

  assert.equal(tech.node.active, false, '已销毁面板不能被迟到刷新重新显示')
  assert.equal(tech.node.children.length, 0, '已销毁面板不再创建视图节点')
  assert.equal(closeCount, 1, '销毁回调只执行一次')
})

test('切换登录会话清除旧科技行、回执并关闭面板', () => {
  const { tech } = setup(443.6018957345971)
  const response: TechSpeedUpResp = {
    techId: 'tech_0', reducedSeconds: 60, remainingSeconds: 500, finished: false,
  }
  const receipt = techSpeedUpText(response, '研究项目0')
  let closeCount = 0
  tech.onClose = () => { closeCount++ }
  tech.render(data())
  tech.attachTechSpeedUp(response)
  assert.ok(tech.node.children.some(n => n.getComponent(Label)?.string === receipt))

  assert.equal(typeof tech.resetSession, 'function', '切账号需要实际视图清理入口')
  tech.resetSession?.()

  assert.equal(tech.node.active, false)
  assert.equal(tech.node.children.length, 0, '旧账号的行和回执节点都要销毁')
  assert.equal(closeCount, 0, '会话重置由编排层发起，不重复发送手动关闭事件')
  tech.render(data(), true)
  assert.equal(tech.node.children.some(n => n.getComponent(Label)?.string === receipt), false,
    '新会话第一次渲染不能重用旧操作回执')
})

test('360高队列与加速回执同时存在时，每项可翻到且长队列让开按钮', () => {
  const { tech } = setup(360)
  const queue = '正在研究 一项名称很长的研究项目 · 12 小时 34 分'
  tech.render(data(queue))
  tech.attachTechSpeedUp({ techId: 'tech_0', reducedSeconds: 3600,
    remainingSeconds: 500, finished: false })
  const visited = new Set<string>()
  for (let page = 0; page < 20; page++) {
    const close = button(tech, 'close')!
    const card = button(tech, 'card')!
    assert.ok(close.position.y - 18 >= -card.getComponent(UITransform)!.height / 2 + PANEL_IRON_INSET.bottom)
    const labelNode = tech.node.children.find(n => n.getComponent(Label)?.string === queue)!
    assert.equal(labelNode.getComponent(Label)!.enableWrapText, false, '长队列在限宽后仍须保持单行')
    const speed = button(tech, 'SpeedUpResearchButton')!
    assert.ok(labelNode.position.x + labelNode.getComponent(UITransform)!.width + 12 <= speed.position.x - 48)
    for (const node of tech.node.children.filter(n => n.name.startsWith('research-'))) {
      inside(node, 360)
      visited.add(node.name)
      assert.ok(node.position.y - 12 > close.position.y + 18)
    }
    const next = button(tech, 'TechNextPageButton')
    if (!next) break
    next.emit('touch-start')
  }
  assert.equal(visited.size, 11)
})

for (const height of [320, 360, 640]) {
  test(`${height}高研究遮罩的绘制与触摸范围均覆盖完整视口`, () => {
    const { tech } = setup(height)
    tech.render(data())
    const scrim = button(tech, 'scrim')!
    const box = scrim.getComponent(UITransform)!
    const centerY = tech.node.position.y + scrim.position.y
    assert.equal(centerY - box.height / 2, -height / 2)
    assert.equal(centerY + box.height / 2, height / 2)
    assert.deepEqual(scrim.getComponent(Graphics)!.rectangle, [-480, -height / 2, 960, height])
  })
}

for (const height of [320, 360]) {
  test(`${height}高研究队列、回执和失败说明同时显示，科技逐页可达且文字不相叠`, () => {
    const { tech } = setup(height)
    const noticeText = '暂时无法刷新，请稍后再试'
    tech.render({ ...data('正在研究 · 还剩 10 分'), noticeText })
    tech.attachTechSpeedUp({ techId: 'tech_0', reducedSeconds: 60,
      remainingSeconds: 500, finished: false })
    const visited = new Set<string>()
    for (let page = 0; page < 20; page++) {
      const actions = tech.node.children.filter(n => n.name.startsWith('research-'))
      assert.ok(actions.length > 0, '每页必须实际画出科技')
      const notice = tech.node.children.find(n => n.getComponent(Label)?.string === noticeText)!
      const secondLines = tech.node.children.filter(n => n.getComponent(Label)?.string.startsWith('木材产量'))
      for (const line of secondLines) {
        assert.ok(notice.position.y + notice.getComponent(Label)!.lineHeight / 2 + 4
          <= line.position.y - line.getComponent(Label)!.lineHeight / 2, '失败说明不能覆盖科技效果和耗时')
      }
      for (const action of actions) {
        inside(action, height)
        visited.add(action.name)
      }
      inside(button(tech, 'close')!, height)
      const next = button(tech, 'TechNextPageButton')
      if (!next) break
      inside(next, height)
      next.emit('touch-start')
    }
    assert.equal(visited.size, 11)
  })
}

test('未知科技的完成回执使用中文回退名', () => {
  const { tech } = setup(360)
  tech.render(data())
  tech.attachTechSpeedUp({ techId: 'unknown_internal_tech', reducedSeconds: 60,
    remainingSeconds: 0, finished: true })
  const labels = tech.node.children.map(n => n.getComponent(Label)?.string ?? '')
  assert.ok(labels.includes('已减 60 秒 · 「未知科技」研究完成'))
  assert.equal(labels.some(text => text.includes('unknown_internal_tech')), false)
})
