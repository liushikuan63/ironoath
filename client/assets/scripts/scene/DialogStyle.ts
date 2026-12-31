/** 铁誓弹窗共用的材质与净区：内容按需滚动，操作固定，遮罩仍铺满。 */
import { _decorator, Color, Component, Graphics, Label, Mask, Node, ScrollView, Size, Sprite, UITransform, Vec2, Vec3, view } from 'cc'
import { PANEL_IRON_INSET } from '../game/art/ArtFamilies'
import { BRONZE_GOLD, CORNER_RADIUS, IRON_SURFACE, MASK_SCRIM, PANEL_FALLBACK } from '../game/ui/UiTokens'
import { dialogBodyFlow, dialogLayout } from '../game/ui/DialogLayout'
import { applyCommandButton, applyIronButton, applySlicedSprite } from './ArtCatalog'
import type { PanelNav } from './PanelNav'

export const DIALOG_SCRIM = new Color(...MASK_SCRIM)
const FRAME_SIDE = PANEL_IRON_INSET.left + PANEL_IRON_INSET.right
const FRAME_VERTICAL = PANEL_IRON_INSET.top + PANEL_IRON_INSET.bottom

type DialogKey = 'ui.panel.iron' | 'ui.panel.warning' | 'ui.panel.parchment' | 'ui.panel.gilt'

/**
 * 职责：面板样式的统一入口（底板、圆角、字号等）与**尺寸变化观察**。
 * 依赖：`DialogSizeObserver` 监听视口尺寸变化并回调（安全区/刘海屏变了要重排）⇒ 尺寸回调是
 * 「布局跟着视口走」的唯一入口，别处不要另起一套。
 */

@_decorator.ccclass('DialogSizeObserver')
class DialogSizeObserver extends Component {
  onResize: (() => void) | null = null
  private sizeKey = ''
  setCallback(callback: () => void): void {
    this.onResize = callback
    const size = view.getVisibleSize()
    this.sizeKey = `${size.width}:${size.height}`
  }
  override update(): void {
    const size = view.getVisibleSize()
    const key = `${size.width}:${size.height}`
    if (key === this.sizeKey) return
    this.sizeKey = key
    this.onResize?.()
  }
}

export function observeDialogSize(node: Node, callback: () => void): void {
  const observer = node.getComponent(DialogSizeObserver) ?? node.addComponent(DialogSizeObserver)
  observer.setCallback(callback)
}

function resizeScrims(parent: Node): void {
  const size = view.getVisibleSize()
  for (const node of parent.children) {
    if (!['scrim', 'CreditsMask', 'mask', 'Backdrop', 'ChoiceScrim'].includes(node.name)) continue
    node.getComponent(UITransform)?.setContentSize(size.width, size.height)
    node.setPosition(new Vec3(0, -parent.position.y, 0))
    const graphics = node.getComponent(Graphics)
    if (graphics === null) continue
    graphics.clear()
    graphics.rect(-size.width / 2, -size.height / 2, size.width, size.height)
    graphics.fill()
  }
  if (parent.name === 'MarchCompose') {
    parent.getComponent(UITransform)?.setContentSize(size.width, size.height)
    const graphics = parent.getComponent(Graphics)
    if (graphics !== null) {
      graphics.clear()
      graphics.rect(-size.width / 2, -size.height / 2, size.width, size.height)
      graphics.fill()
    }
  }
}

function paintFrame(node: Node, key: DialogKey, width: number, height: number): void {
  node.getComponent(UITransform)!.setContentSize(width, height)
  const vector = node.getChildByName('DialogFrameVector')
  if (vector !== null) vector.active = false
  const target = bitmapTarget(node, 'DialogFrameArt')
  if (applySlicedSprite(target, key, width, height)) return
  const failedSprite = target.getComponent(Sprite)
  if (failedSprite !== null) failedSprite.enabled = false
  const fallback = rendererChild(node, 'DialogFrameVector', width, height)
  const graphics = fallback.getComponent(Graphics) ?? fallback.addComponent(Graphics)
  graphics.enabled = true
  graphics.clear()
  graphics.fillColor = new Color(...PANEL_FALLBACK)
  graphics.strokeColor = new Color(...BRONZE_GOLD)
  graphics.lineWidth = 2
  graphics.roundRect(-width / 2, -height / 2, width, height, 6)
  graphics.fill()
  graphics.stroke()
}

function rendererChild(parent: Node, name: string, width: number, height: number): Node {
  let node = parent.getChildByName(name)
  if (node === null) {
    node = new Node(name)
    parent.addChild(node)
    node.addComponent(UITransform)
  }
  node.layer = parent.layer
  node.getComponent(UITransform)!.setContentSize(width, height)
  node.active = true
  node.setSiblingIndex(0)
  return node
}

/** Cocos只登记每节点首个UIRenderer；已有Graphics时让位图独占子节点，不能只把旧组件禁用。 */
function bitmapTarget(node: Node, name: string): Node {
  const graphics = node.getComponent(Graphics)
  if (graphics === null) return node
  graphics.clear()
  graphics.enabled = false
  const sprite = node.getComponent(Sprite)
  if (sprite !== null) sprite.enabled = false
  const box = node.getComponent(UITransform)!
  return rendererChild(node, name, box.width, box.height)
}

function inheritDialogLayer(parent: Node): void {
  const inherit = (node: Node): void => { node.layer = parent.layer; node.children.forEach(inherit) }
  parent.children.forEach(inherit)
}

/** 紧凑布局同样使用主题九宫格；尺寸不足时由 Sprite 九宫格守住边角与纹理。 */
export function paintCompactDialogFrame(node: Node, width: number, height: number,
  key: DialogKey = 'ui.panel.iron'): void {
  paintFrame(node, key, width, height)
}

/** 从实际导航读取可用矩形；覆盖层位于同一个 Game 局部坐标系。 */
export function dialogContentRect(node: Node): { x: number; y: number; width: number; height: number } {
  for (let parent: Node | null = node; parent !== null; parent = parent.parent) {
    // type-only 导入避免 PanelNav → 视图 → 本助手的运行期环。
    const nav = parent.getComponent('PanelNav') as PanelNav | null
    const area = nav?.contentRectFor(nav.current()) ?? null
    if (area !== null) return area
  }
  const size = view.getVisibleSize()
  return { x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height }
}

/** C 档主按钮与小 chip 分工；disabled 只改变材质，能否点击仍由业务结论决定。 */
export function applyDialogButton(node: Node, enabled: boolean, width: number, height: number, selected = false): void {
  node.getComponent(UITransform)!.setContentSize(width, height)
  const target = bitmapTarget(node, 'DialogButtonArt')
  const state = enabled ? (selected ? 'hover' : 'normal') : 'disabled'
  const loaded = width >= 100 ? applyIronButton(target, state, width, height)
    : applyCommandButton(target, state, width, height)
  const sprite = target.getComponent(Sprite)
  if (sprite !== null) {
    sprite.enabled = loaded
    // 状态图已包含明暗；每次复位白色，避免派生图被旧池化 tint 二次压暗。
    sprite.color = new Color(255, 255, 255, 255)
  }
  if (target !== node) target.active = loaded
  const previous = node.getChildByName('DialogButtonVector')
  if (previous !== null) previous.active = !loaded
  if (loaded) return
  const fallback = rendererChild(node, 'DialogButtonVector', width, height)
  const graphics = fallback.getComponent(Graphics) ?? fallback.addComponent(Graphics)
  graphics.enabled = true
  graphics.clear()
  graphics.fillColor = new Color(...IRON_SURFACE)
  graphics.strokeColor = new Color(...BRONZE_GOLD)
  graphics.lineWidth = enabled && selected ? 2 : 1
  graphics.roundRect(-width / 2 + 1, -height / 2 + 1, width - 2, height - 2, CORNER_RADIUS)
  graphics.fill()
  graphics.stroke()
}

/** 中心锚点卡片/条行的共用材质。位图、兜底独占子节点，反复渲染不增生节点。 */
export function applyPanelSurface(node: Node, key: 'ui.panel.iron' | 'ui.panel.gilt' | 'ui.plate.band',
                                  width: number, height: number, artName = 'PanelSurface'): void {
  node.getComponent(UITransform)?.setContentSize(width, height)
  const previousGraphics = node.getComponent(Graphics)
  if (previousGraphics !== null) { previousGraphics.clear(); previousGraphics.enabled = false }
  const previousSprite = node.getComponent(Sprite)
  if (previousSprite !== null) previousSprite.enabled = false
  const art = rendererChild(node, artName, width, height)
  const loaded = applySlicedSprite(art, key, width, height)
  art.active = loaded
  const sprite = art.getComponent(Sprite)
  if (sprite !== null) sprite.enabled = loaded
  const fallbackName = `${artName}Fallback`
  const previousFallback = node.getChildByName(fallbackName)
  if (previousFallback !== null) previousFallback.active = !loaded
  if (loaded) return
  const fallback = rendererChild(node, fallbackName, width, height)
  const graphics = fallback.getComponent(Graphics) ?? fallback.addComponent(Graphics)
  graphics.enabled = true
  graphics.clear()
  graphics.fillColor = new Color(...PANEL_FALLBACK)
  graphics.strokeColor = new Color(...BRONZE_GOLD)
  graphics.lineWidth = 1
  graphics.roundRect(-width / 2 + 1, -height / 2 + 1, width - 2, height - 2, CORNER_RADIUS)
  graphics.fill()
  graphics.stroke()
}

export function createDialogScroll(parent: Node, name: string, width: number, height: number,
                                   x: number, top: number): { node: Node; content: Node; scroll: ScrollView } {
  const viewport = new Node(name)
  viewport.layer = parent.layer
  parent.addChild(viewport)
  viewport.addComponent(UITransform).setContentSize(new Size(width, Math.max(1, height)))
  viewport.setPosition(new Vec3(x, top - Math.max(1, height) / 2, 0))
  viewport.addComponent(Mask).type = Mask.Type.GRAPHICS_RECT
  const content = new Node(`${name}Content`)
  content.layer = parent.layer
  viewport.addChild(content)
  content.addComponent(UITransform).setAnchorPoint(0.5, 1)
  content.getComponent(UITransform)!.setContentSize(new Size(width, Math.max(1, height)))
  content.setPosition(new Vec3(0, height / 2, 0))
  const scroll = viewport.addComponent(ScrollView)
  scroll.content = content
  scroll.horizontal = false
  scroll.vertical = true
  scroll.inertia = true
  scroll.elastic = false
  // 滚动内容的动作挂 touch-end：超过引擎拖动阈值会收到取消，放开时不会选择或写入。
  scroll.cancelInnerEvents = true
  return { node: viewport, content, scroll }
}

/** 把旧选择窗的既有内容放进净区，保留节点名/回调；确认取消在下沿固定。 */
export function finishLegacyDialog(parent: Node, nodes: Node[],
                                   key: 'ui.panel.iron' | 'ui.panel.warning' | 'ui.panel.parchment' = 'ui.panel.iron',
                                   options: { readonly flow?: boolean; readonly compactTitleInset?: number } = {}): ((reset?: boolean) => void) | null {
  // 旧代码建节点未继承UI层：有spriteFrame仍可能不在UI相机的可见层，点击也到不了该节点。
  inheritDialogLayer(parent)
  const card = nodes.find(node => node.name === 'card' || node.name === 'CreditsCard')
  const box = card?.getComponent(UITransform)
  if (card === undefined || box === null || box === undefined) return null
  const scrim = nodes.find(node => node.name === 'scrim' || node.name === 'CreditsMask')
  scrim?.on('touch-start', () => {}, parent)
  card.on('touch-start', () => {}, parent)
  const width = box.width + FRAME_SIDE
  const height = box.height + FRAME_VERTICAL
  const footer = nodes.filter(node => ['cancel', 'confirm', 'submit', 'save', 'clearSlot', 'CreditsCloseButton'].includes(node.name))
  const footerNodes = nodes.filter(node => footer.includes(node)
    || (node.getComponent(Label) !== null && footer.some(button =>
      Math.abs(node.position.y - button.position.y) < 1 && Math.abs(node.position.x - button.position.x) < 1)))
  const body = nodes.filter(node => node !== card && !footerNodes.includes(node)
    && !['scrim', 'CreditsMask'].includes(node.name))
  for (const node of footer) {
    const size = node.getComponent(UITransform)!
    // 监听是生产门禁：灰键没有 touch-start，不能因为套皮重新挂上。
    const listener = node as Node & { hasEventListener(type: string): boolean }
    const enabled = listener.hasEventListener('touch-start') || listener.hasEventListener('touch-end')
    applyDialogButton(node, enabled, size.width, size.height)
  }
  const layout = fitExistingDialog(parent, card, body, footerNodes, key, width, height,
    { ...options, registerViewport: viewport => nodes.push(viewport) })
  layout()
  return layout
}

/** 已接 A 档的短弹窗沿用其外框大小；矮屏只缩内容窗口，操作仍在净区内。 */
export function fitExistingDialog(parent: Node, card: Node, body: readonly Node[], footer: readonly Node[],
                                  key: DialogKey, width: number, height: number,
                                  options: { readonly registerViewport?: (node: Node) => void;
                                    readonly flow?: boolean | 'center';
                                    readonly prepareBody?: (viewportHeight: number) => void;
                                    readonly compactTitleInset?: number } = {}): (reset?: boolean) => void {
  // Gift等旧弹层的遮罩/装饰也在此首次装配，必须与宿主处在同一UI相机层。
  inheritDialogLayer(parent)
  const originalY = body.map(node => node.position.y)
  const wrapped = createDialogScroll(parent, 'DialogContent', width - FRAME_SIDE, 1, 0, 0)
  // Node.destroy延迟到帧尾；登记创建出的引用，不能同名查询拿到尚未移除的旧Mask。
  options.registerViewport?.(wrapped.node)
  for (const node of body) {
    node.removeFromParent()
    wrapped.content.addChild(node)
  }
  const applyLayout = (reset = true): void => {
    const offset = wrapped.scroll.getScrollOffset().y
    const layout = dialogLayout(dialogContentRect(parent), width - FRAME_SIDE, height - FRAME_VERTICAL)
    options.prepareBody?.(layout.viewportHeight)
    if (options.flow) {
      // 仅显式顺序正文使用流排；标题与说明按当前真实内宽换行，再量自身高度。
      for (const node of body) {
        const label = node.getComponent(Label)
        if (label === null) continue
        const box = node.getComponent(UITransform)!
        if (node.name === 'title') {
          // 标题是固定的首屏身份信息，不能像列表正文一样滚到 Mask 外再被裁掉。
          // 长标题由调用方按当前净宽省略，余下标题保持单行。
          box.setContentSize(layout.innerWidth, Math.max(1, label.lineHeight))
          label.overflow = Label.Overflow.SHRINK
          label.enableWrapText = false
        } else {
          box.setContentSize(layout.innerWidth, box.height)
          label.overflow = Label.Overflow.RESIZE_HEIGHT
          label.enableWrapText = true
        }
      }
    }
    // RESIZE_HEIGHT 的文案在 attach/render 后才有实际高度，每次布局按当前字串量取。
    const boxes = body.map(node => {
      node.getComponent(Label)?.updateRenderData(true)
      const box = node.getComponent(UITransform)!
      const label = node.getComponent(Label)
      return { height: box.height, anchorY: box.anchorY,
        visible: node.active && (label === null || label.string.length > 0) }
    })
    const flow = options.flow ? dialogBodyFlow(boxes) : null
    const positions = flow?.positions ?? originalY
    // 短结算在正文净区内居中，长内容仍从顶部开始滚动。
    const insetY = options.flow === 'center' && flow ? Math.max(0, (layout.viewportHeight - flow.height) / 2) : 0
    const bodyBounds = boxes.map((box, index) => ({
      top: positions[index]! + box.height * (1 - box.anchorY),
      bottom: positions[index]! - box.height * box.anchorY,
    }))
    const naturalTop = flow === null ? Math.max(0, ...bodyBounds.map(box => box.top)) : 0
    const naturalBottom = flow === null ? Math.min(0, ...bodyBounds.map(box => box.bottom)) : -flow.height
    const compactTitleInset = layout.compact ? Math.max(0, options.compactTitleInset ?? 0) : 0
    body.forEach((node, index) => node.setPosition(new Vec3(node.position.x,
      positions[index]! - naturalTop - insetY - (node.name === 'title' ? compactTitleInset : 0), 0)))
    const localCenter = card === parent ? layout.centerY : 0
    card.setPosition(new Vec3(0, layout.centerY, 0))
    if (layout.compact) paintCompactDialogFrame(card, layout.width, layout.height, key)
    else paintFrame(card, key, layout.width, layout.height)
    if (key === 'ui.panel.parchment') {
      // 语义键沿用，但统一v3的纸面键已换成同一张暗铁框，正文须用现有浅字色。
      const ink = new Color(226, 214, 190, 255)
      for (const node of body) {
        const label = node.getComponent(Label)
        if (label !== null) label.color = ink
      }
    }
    resizeScrims(parent)
    wrapped.node.getComponent(UITransform)!.setContentSize(layout.innerWidth, layout.viewportHeight)
    wrapped.node.setPosition(new Vec3(0, layout.innerTop - localCenter - layout.viewportHeight / 2, 0))
    wrapped.content.getComponent(UITransform)!.setContentSize(layout.innerWidth,
      Math.max(layout.viewportHeight, naturalTop - naturalBottom))
    wrapped.content.setPosition(new Vec3(0, layout.viewportHeight / 2, 0))
    for (const node of footer) node.setPosition(new Vec3(node.position.x,
      layout.footerY - (node.parent === card ? layout.centerY : localCenter), 0))
    if (reset) wrapped.scroll.scrollToTop()
    else wrapped.scroll.scrollToOffset(new Vec2(0,
      Math.min(Math.max(0, offset), Math.max(0, naturalTop - naturalBottom - layout.viewportHeight))))
  }
  observeDialogSize(parent, () => applyLayout(false))
  return applyLayout
}

/** 降低九宫格底纹对文字的干扰，沿内边保留铜框。 */
export function addDialogLining(card: Node, name: string): void {
  const lining = new Node(name)
  lining.layer = card.layer
  card.addChild(lining)
  const inset = lining.addComponent(UITransform)
  const g = lining.addComponent(Graphics)
  const box = card.getComponent(UITransform)!
  const paint = () => {
    const w = box.width - 24
    const h = box.height - 24
    inset.setContentSize(w, h)
    g.clear()
    g.fillColor = new Color(17, 17, 19, 196)
    g.roundRect(-w / 2, -h / 2, w, h, 6)
    g.fill()
    g.strokeColor = new Color(218, 179, 107, 75)
    g.lineWidth = 1
    g.stroke()
  }
  card.on('size-changed', paint, card)
  paint()
}
