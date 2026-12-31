/** 二级选择器共用的轻量弹层：分页选项、确认一次、可取消。 */

import { Color, EventTouch, Graphics, Label, Node, Size, UITransform, Vec3 } from 'cc'
import type { ChoiceOption } from '../game/session/Choices'
import { applySystemUiFont, capWidth } from './UiFont'
import { applySlicedSprite } from './ArtCatalog'
import { PANEL_IRON_INSET } from '../game/art/ArtFamilies'
import { DIALOG_SCRIM, applyDialogButton, fitExistingDialog } from './DialogStyle'

const COLOR_MASK = new Color(12, 10, 9, 238)
/**
 * 面板背后的全屏压暗层。
 *
 * <p>为什么要有它：面板自身的底色与城景/列表底一样是暗褐，只靠一块圆角矩形和背景"粘连"在一起，
 * 边界读不出来（审计 §2.5 的视觉评审原话：「面板自身边界非常模糊，与背后同样暗沉的城景严重粘连」）。
 * 压暗层同时把"这一层是模态"讲清楚 —— 它下面的东西这一刻不能点。
 */
const COLOR_SCRIM = DIALOG_SCRIM
const COLOR_PANEL = new Color(43, 36, 29, 255)
const COLOR_ROW = new Color(59, 48, 38, 255)
const COLOR_TEXT = new Color(226, 214, 190, 255)
const COLOR_DIM = new Color(150, 140, 124, 255)
const COLOR_GOLD = new Color(184, 134, 11, 255)
const OPTIONS_PER_PAGE = 4

/**
 * 职责：通用选择覆盖层（一个列表 + 确定/取消）—— 多个玩法共用同一套皮。
 * 依赖：内容由调用方给；这一层**不记状态**，展示什么、点了什么交回调用方。
 */

export class ChoiceOverlay {
  private readonly node: Node
  private readonly titleLabel: Label
  private readonly pageLabel: Label
  private readonly optionNodes: Node[] = []
  private readonly optionTitleLabels: Label[] = []
  private readonly optionDetailLabels: Label[] = []
  private options: ChoiceOption[] = []
  /** 面板宽：行的色带与两个标签都按它排，写死 700 会让窄面板溢出 */
  private readonly width: number
  private page = 0
  private revision = 0
  private onPick: ((id: string) => void) | null = null
  private onHide: (() => void) | null = null
  private readonly layoutDialog: () => void

  constructor(parent: Node, title: string, width = 760) {
    this.width = width
    this.node = new Node('ChoiceOverlay')
    this.node.layer = parent.layer
    parent.addChild(this.node)
    this.node.addComponent(UITransform).setContentSize(new Size(width, 430))
    this.node.on('touch-start', (_event: EventTouch) => {
      // 吞掉遮罩点击，防止透传到下面的网格或列表。
    }, this)

    // 全屏压暗层：作为**第一个子节点**挂进来，于是它画在所有内容之下、
    // 又随 `this.node.active` 一起开关。尺寸给得远大于任何面板，覆盖整个可视区。
    const scrim = new Node('ChoiceScrim')
    scrim.layer = parent.layer
    this.node.addChild(scrim)
    scrim.addComponent(UITransform).setContentSize(new Size(4000, 4000))
    const scrimGraphics = scrim.addComponent(Graphics)
    scrimGraphics.fillColor = COLOR_SCRIM
    scrimGraphics.rect(-2000, -2000, 4000, 4000)
    scrimGraphics.fill()
    scrim.on('touch-start', (_event: EventTouch) => {
      // 压暗层自己也要吞点击：它比 `this.node` 的命中盒大，不吞就会漏到下层
    }, this)

    // 底板换成 V25「铁誓」A 档九宫格。挂在根节点上是安全的：`applySlicedSprite` 只停用
    // **本节点**的 Graphics，标题与选项行都是子节点。尺寸必须先钉住 ——
    // 否则 Sprite 会按引擎默认的 100 宽画（隐藏节点 contentSize 停在默认值那一族，#792）。
    const plateBox = this.node.getComponent(UITransform) ?? this.node.addComponent(UITransform)
    plateBox.setContentSize(new Size(width, 430))
    // 确认/警示语义 ⇒ 暗红绶带那一版底板（规格 §一 映射表）。与 iron 同构图、同 border 80·72，
    // 所以内容坐标不需要重排 —— 换的是号色，不是几何。
    if (!applySlicedSprite(this.node, 'ui.panel.warning', width, 430)) {
      const background = this.node.addComponent(Graphics)
      background.fillColor = COLOR_MASK
      background.roundRect(-width / 2, -215, width, 430, 10)
      background.fill()
    }

    this.titleLabel = this.addLabel(0, 178, 22, COLOR_GOLD)
    this.titleLabel.string = title
    this.pageLabel = this.addLabel(0, 144, 15, COLOR_DIM)

    for (let index = 0; index < OPTIONS_PER_PAGE; index++) {
      const row = this.createRow(index)
      this.optionNodes.push(row.node)
      this.optionTitleLabels.push(row.title)
      this.optionDetailLabels.push(row.detail)
    }

    this.createCommandButton('ChoicePrev', '上一页', -112, -170, () => {
      if (this.page > 0) {
        this.page--
        this.renderPage()
      }
    })
    this.createCommandButton('ChoiceNext', '下一页', 0, -170, () => {
      if (this.page + 1 < this.pageCount()) {
        this.page++
        this.renderPage()
      }
    })
    this.createCommandButton('ChoiceCancel', '取消', 112, -170, () => this.hide())
    const footer = this.node.children.filter(node => ['ChoicePrev', 'ChoiceNext', 'ChoiceCancel'].includes(node.name))
    this.layoutDialog = fitExistingDialog(this.node, this.node,
      [this.titleLabel.node, this.pageLabel.node, ...this.optionNodes], footer, 'ui.panel.warning', width, 430)
    // 行是从 NodePool 里 acquire 出来的：宿主每次渲染都把行重新 addChild 到父节点末尾，
    // 而弹层建得比它们早 —— 于是"后加的压在弹层上面"。抬层不能只靠 `show()`（渲染发生在
    // 它之后，背包实测），也不能靠八个宿主各自记得抬一次（漏一个就是一个玩家可见缺陷）。
    // 谁往父节点后面加东西，就把自己的序号顶回末位；弹层没显示时不动。
    parent.on('child-added', (node: Node) => {
      if (node !== this.node && this.node.active) {
        this.raise()
      }
    }, this)
    this.node.active = false
  }

  show(options: readonly ChoiceOption[], onPick: (id: string) => void,
       onHide?: () => void): void {
    // 显示前先抬到父节点最后：弹层在各面板 `onLoad` 就建好了，而列表行是每次渲染才
    // addChild 的 —— 加得晚就压在菜单上面。背包那格实测：道具行（含「使用」键）横盖住
    // 「选择加速目标」的标题，读数全绿而玩家看到的是半截字。放在这里而不是每个调用方
    // 各喊一次，是因为八个使用者都有同一条时序，漏一个就是一个玩家可见缺陷。
    this.raise()
    this.options = Array.from(options)
    this.page = 0
    // 旧触摸可能在取消或重新选人后才到，不能把旧选项交给新回调。
    const pick = (id: string) => {
      if (this.onPick !== pick) return
      this.hide()
      onPick(id)
    }
    this.onPick = pick
    this.onHide = onHide ?? null
    this.node.active = true
    this.layoutDialog()
    this.renderPage()
  }

  /**
   * 抬到父节点最后。两个时机自己会抬：`show()` 打开时，以及父节点后面又长了别的子节点时
   * （见构造函数里那条 `child-added`）—— 宿主不需要记得抬，也不该各自记一次。
   */
  private raise(): void {
    const parent = this.node.parent
    if (parent === null || parent === undefined) {
      return
    }
    // 不能用 `parent.addChild(this.node)`：3.8.7 里"已经是这个父节点的子节点"时它是空操作
    // （实测：父节点 children 为 A,B，再 addChild(A) 仍是 A,B）。只有 setSiblingIndex 真挪位置，
    // 所以这条抬层此前一直静默失效，背包的弹层被道具行压住才把它暴露出来。
    this.node.setSiblingIndex(parent.children.length - 1)
  }

  hide(): void {
    this.node.active = false
    this.options = []
    this.onPick = null
    // `hide` 是唯一的关闭出口（取消、选中、以及面板被拆时都走它），
    // 所以把"关掉了"这件事挂在它上面，调用方不必在每条路径上各恢复一次状态。
    const callback = this.onHide
    this.onHide = null
    callback?.()
  }

  private createRow(index: number): { node: Node, title: Label, detail: Label } {
    const node = new Node(`Choice-${index}`)
    node.layer = this.node.layer
    this.node.addChild(node)
    node.setPosition(new Vec3(0, 92 - index * 60, 0))
    // 同族第四处：原先按 `面板宽 - 40` 算行底，而 A 档 border 抬到 80 之后净宽是 `宽 - 160` ⇒
    // 行底左右各铺进铜边 60px。改成从 inset 推。
    const bandWidth = this.width - PANEL_IRON_INSET.left - PANEL_IRON_INSET.right
    node.addComponent(UITransform).setContentSize(new Size(bandWidth, 56))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_ROW
    graphics.roundRect(-bandWidth / 2, -28, bandWidth, 56, 6)
    graphics.fill()
    const title = this.addLabelTo(node, 0, 14, 17, COLOR_TEXT)
    const detail = this.addLabelTo(node, 0, -14, 13, COLOR_DIM)
    // 标签要自己有宽度：addLabelTo 挂的 UITransform 是默认的 100×100，而 overflow=SHRINK
    // 是按盒子排的 —— 不设就会把一句 17 号的标题挤成两三行（军队那格实测：
    // 「取消这一口训练」被拆成两行，与下面那条的说明叠在一起）
    // 两个27高的单行槽留1px间隔；旧24/18高盒会把短文也压小。
    capWidth(title, bandWidth - 24)
    capWidth(detail, bandWidth - 24)
    return { node, title, detail }
  }

  private createCommandButton(name: string, text: string, x: number, y: number,
                              onTap: () => void): void {
    const node = new Node(name)
    node.layer = this.node.layer
    this.node.addChild(node)
    node.setPosition(new Vec3(x, y, 0))
    node.addComponent(UITransform).setContentSize(new Size(100, 38))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_PANEL
    graphics.strokeColor = COLOR_GOLD
    graphics.lineWidth = 1
    graphics.roundRect(-50, -19, 100, 38, 6)
    graphics.fill()
    graphics.stroke()
    applyDialogButton(node, true, 100, 38)
    const label = this.addLabelTo(node, 0, 0, 15, COLOR_TEXT)
    label.string = text
    node.on('touch-start', (_event: EventTouch) => onTap(), this)
  }

  private renderPage(): void {
    const revision = ++this.revision
    const pages = this.pageCount()
    this.updatePager('ChoicePrev', this.page > 0, () => { this.page--; this.renderPage() })
    this.updatePager('ChoiceNext', this.page + 1 < pages, () => { this.page++; this.renderPage() })
    // 措辞要中立：这一层共用八个地方，"可选目标"对加速目标是通的，对「开几个」那种档位就是错的
    this.pageLabel.string = pages <= 1 ? `${this.options.length} 个可选项` : `第 ${this.page + 1}/${pages} 页`
    const pageOptions = this.options.slice(
      this.page * OPTIONS_PER_PAGE, (this.page + 1) * OPTIONS_PER_PAGE)
    for (let index = 0; index < OPTIONS_PER_PAGE; index++) {
      const row = this.optionNodes[index]
      const option = pageOptions[index]
      if (row === undefined) {
        continue
      }
      row.active = option !== undefined
      row.off('touch-start')
      row.off('touch-end')
      if (option === undefined) {
        continue
      }
      const title = this.optionTitleLabels[index]
      const detail = this.optionDetailLabels[index]
      if (title !== undefined) {
        title.string = option.label
      }
      if (detail !== undefined) {
        detail.string = option.detail
      }
      row.on('touch-end', (_event: EventTouch) => {
        if (revision === this.revision) this.onPick?.(option.id)
      }, this)
    }
  }

  private pageCount(): number {
    return Math.max(1, Math.ceil(this.options.length / OPTIONS_PER_PAGE))
  }

  private updatePager(name: string, enabled: boolean, onTap: () => void): void {
    const node = this.node.getChildByName(name)
    if (node === null) return
    node.off('touch-start')
    if (enabled) node.on('touch-start', onTap, this)
    applyDialogButton(node, enabled, 100, 38)
    const label = node.getChildByName('Label')?.getComponent(Label)
    if (label !== null && label !== undefined) label.color = enabled ? COLOR_TEXT : COLOR_DIM
  }

  private addLabel(x: number, y: number, size: number, color: Color): Label {
    return this.addLabelTo(this.node, x, y, size, color)
  }

  private addLabelTo(parent: Node, x: number, y: number, size: number, color: Color): Label {
    const node = new Node('Label')
    node.layer = parent.layer
    parent.addChild(node)
    node.setPosition(new Vec3(x, y, 0))
    node.addComponent(UITransform)
    const label = applySystemUiFont(node.addComponent(Label))
    label.color = color
    label.fontSize = size
    label.horizontalAlign = Label.HorizontalAlign.CENTER
    label.verticalAlign = Label.VerticalAlign.CENTER
    return label
  }
}
