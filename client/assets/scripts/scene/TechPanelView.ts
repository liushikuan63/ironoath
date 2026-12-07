/**
 * 职责：研究页的表现层（V03-a-S1 读侧）。
 * 依赖：cc（渲染）、game/tech/TechPanel（数据组装）。
 *
 * <p>铁律 2：本文件是纯表现层 —— 只读传入的视图，不发请求、不判"能不能研究"。
 * 「可研究 / 为什么不能」两列在编排层（{@code buildTechPanel}）就已经定好了，这里只画。
 *
 * <p><b>锚点显式给</b>：Label 的框按文字长度自己长，默认中心锚点会让左/右对齐的每一行
 * 随句子长短漂（收口清单 #199 与 #262 是同一个根因的两次），所以这里一律先 setAnchorPoint。
 *
 * <p>底板与按钮复用现有铁框主题，分页正文保留短屏的完整访问路径。
 */
import { _decorator, Color, Component, Graphics, Label, Node, Size, UITransform, Vec3, view } from 'cc'
import { techCancelText, techSpeedUpText } from '../game/tech/TechPanel'
import type { TechPanelView as TechViewData, TechRow } from '../game/tech/TechPanel'
import type { TechCancelResp, TechSpeedUpResp } from '../net/generated/TechProtocol'
import type { ResearchSpeedupChoice } from '../game/session/Choices'
import { ChoiceOverlay } from './ChoiceOverlay'
import { applySystemUiFont, capWidth } from './UiFont'
import { clampPage, pageCount, pageNotice, pageWindow } from '../game/ui/PanelPaging'
import { PANEL_IRON_INSET } from '../game/art/ArtFamilies'
import { applyDialogButton, DIALOG_SCRIM, observeDialogSize, paintCompactDialogFrame } from './DialogStyle'

const { ccclass } = _decorator

const COLOR_BACKGROUND = new Color(24, 20, 18, 255)
const COLOR_ROW = new Color(40, 33, 28, 255)
const COLOR_ROW_ALT = new Color(48, 39, 33, 255)
const COLOR_ROW_LOCKED = new Color(32, 29, 26, 255)
const COLOR_BUTTON = new Color(62, 44, 26, 255)
const COLOR_COPPER_GOLD = new Color(184, 134, 11, 255)
const COLOR_TEXT = new Color(226, 214, 190, 255)
const COLOR_TEXT_DIM = new Color(150, 140, 124, 255)
const COLOR_HINT = new Color(120, 168, 196, 255)
const COLOR_GOOD = new Color(120, 176, 96, 255)

const CARD_WIDTH = 620
const CARD_HEIGHT = 600
/** 矮屏优先留出正文，覆盖层可占用原先为底部导航预留的高度。 */
const MIN_CARD_HEIGHT = 300
const CONTENT_WIDTH = CARD_WIDTH - PANEL_IRON_INSET.left - PANEL_IRON_INSET.right
/** 两行正文的高度；完整科技树通过分页可达，不按当前配置行数挤小字体。 */
const ROW_HEIGHT = 40
const GROUP_HEIGHT = 20
const PADDING = 16
/** 页码说明与关闭/翻页按钮各占一行，正文不能覆盖它们。 */
const BOTTOM_RESERVED = 90
const NAV_RESERVED = 68

/**
 * 职责：科技面板 —— 研究、取消研究、加速研究。
 * 依赖：研究状态与消耗由服务端算；加速用的道具选择也在这一层收口。
 */

@ccclass('TechPanelView')
export class TechPanelView extends Component {

  private readonly rows: Node[] = []
  private viewData: TechViewData | null = null
  private page = 0
  private cardHeight = CARD_HEIGHT
  private destroyed = false
  /** 玩家点了某一行的「研究」。发不发、能不能发由外层按服务端那份 `canResearch` 判 */
  onResearch: ((techId: string) => void) | null = null
  /** 玩家点了队列那一行的「取消研究」。返还多少由服务端算，本场景只把回执念出来 */
  onCancelResearch: (() => void) | null = null
  /** 玩家点了队列那一行的「加速」。用哪一张由外层筛（`effectKind`），本场景只回抛一个"我要加速" */
  onSpeedUpResearch: (() => void) | null = null
  /** 玩家关闭研究页时通知编排层，让尚未完成的异步结果失效。 */
  onClose: (() => void) | null = null

  /** 用哪一张研究加速。选项由外层按 `effectKind` 筛好，本面板只画与回抛整份选项。 */
  showSpeedupPicker(options: readonly ResearchSpeedupChoice[],
                    onPick: (choice: ResearchSpeedupChoice) => void): void {
    if (this.destroyed) return
    // 这一页是按需挂的（没有 onLoad 建节点那一步），所以弹层第一次要用时才建
    if (this.speedupPicker === null) {
      this.speedupPicker = new ChoiceOverlay(this.node, '用哪一张加速', 620)
    }
    const byId = new Map(options.map((option) => [option.id, option]))
    this.speedupPicker.show(options, (id) => {
      const choice = byId.get(id)
      if (choice !== undefined) {
        onPick(choice)
      }
    })
  }

  /** 一次加速的回执：减了多少、还剩多少、有没有因此完成。三个数都照服务端念。 */
  attachTechSpeedUp(resp: TechSpeedUpResp): void {
    if (this.destroyed) return
    this.receipt = techSpeedUpText(resp, this.nameOf(resp.techId))
    this.redraw()
  }

  private nameOf(techId: string): string {
    const name = this.viewData?.rows.find((row) => row.techId === techId)?.name
    return typeof name === 'string' && name.trim() !== '' ? name : '未知科技'
  }
  /** 取消之后那句回执。占的是队列那一行的位置（取消完就没有在研项了），关掉这一页才清 */
  private receipt: string | null = null
  /** 「用哪一张加速」的弹层 */
  private speedupPicker: ChoiceOverlay | null = null

  /** 取消研究的回执。名字从当前那份列表里查（服务端只回 techId，中文名在行的 name 上）。 */
  attachTechCancelled(resp: TechCancelResp): void {
    if (this.destroyed) return
    this.receipt = techCancelText(this.nameOf(resp.techId), resp.refund)
    this.redraw()
  }

  /** 可见时每次重画；后台回读保存新数据，只有显式入口会打开隐藏面板。 */
  render(view: TechViewData, reveal = true): void {
    if (this.destroyed) return
    this.viewData = view
    if (reveal) this.node.active = true
    if (!this.node.active) return
    this.redraw()
  }

  hide(): void {
    if (this.destroyed) return
    const wasVisible = this.node.active
    this.receipt = null
    this.page = 0
    this.speedupPicker?.hide()
    this.node.active = false
    if (wasVisible) this.onClose?.()
  }

  /** 登录切换时移除旧会话的行、回执和加速选项，不触发玩家手动关闭回调。 */
  resetSession(): void {
    if (this.destroyed) return
    this.viewData = null
    this.receipt = null
    this.page = 0
    this.speedupPicker?.hide()
    this.clearRows()
    this.node.active = false
  }

  private redraw(): void {
    // 矮屏缩减导航留白，给队列、回执、失败说明与至少一项科技保留完整空间。
    const height = view.getVisibleSize().height
    const navReserved = Math.min(NAV_RESERVED, Math.max(0, height - PADDING * 2 - MIN_CARD_HEIGHT))
    this.cardHeight = Math.min(CARD_HEIGHT, height - PADDING * 2 - navReserved)
    this.node.setPosition(new Vec3(0, navReserved / 2, 0))
    observeDialogSize(this.node, () => this.redraw())
    this.clearRows()
    this.drawScrim()
    this.drawCard()

    let y = this.cardHeight / 2 - PADDING - 10
    y = this.drawTitle(y)
    y = this.drawQueue(y)
    y = this.drawRows(y)
    this.drawClose()
  }

  /** 遮罩：这一页会盖在内城/地图/战斗回放几种完全不同的场景上，靠背景透出来读不清。 */
  private drawScrim(): void {
    const size = view.getVisibleSize()
    const node = new Node('scrim')
    this.node.addChild(node)
    node.setPosition(new Vec3(0, -this.node.position.y, 0))
    node.addComponent(UITransform).setContentSize(size.width, size.height)
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = DIALOG_SCRIM
    graphics.rect(-size.width / 2, -size.height / 2, size.width, size.height)
    graphics.fill()
    node.on('touch-start', () => {})
    this.rows.push(node)
  }

  private drawCard(): void {
    const node = new Node('card')
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(CARD_WIDTH, this.cardHeight)
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BACKGROUND
    graphics.rect(-CARD_WIDTH / 2, -this.cardHeight / 2, CARD_WIDTH, this.cardHeight)
    graphics.fill()
    paintCompactDialogFrame(node, CARD_WIDTH, this.cardHeight)
    node.on('touch-start', () => {})
    this.rows.push(node)
  }

  private drawTitle(y: number): number {
    const view = this.viewData
    this.label('研 究', COLOR_COPPER_GOLD, 26, -CONTENT_WIDTH / 2 + PADDING, y - 12, 'left')
    if (view !== null && view.academyText !== '') {
      this.label(view.academyText, COLOR_TEXT_DIM, 18, CONTENT_WIDTH / 2 - PADDING, y - 12, 'right')
    }
    return y - 34
  }

  /** 队列行：正在研究哪一项、还剩多久。没有在研项时**不占这一行**（留白比一句"空闲"省地方）。 */
  private drawQueue(y: number): number {
    const text = this.viewData?.queueText ?? null
    if (text === null) {
      // 没有在研项时这一行留给"刚刚取消了什么、退回多少"—— 那是玩家按完最需要立刻看到的一句
      if (this.receipt !== null) {
        capWidth(this.label(this.receipt, COLOR_GOOD, 16, -CONTENT_WIDTH / 2 + PADDING, y - 10, 'left'),
          CONTENT_WIDTH - PADDING * 2)
        return y - 26
      }
      return y
    }
    // 单队列与动作共用一行，长科技名按真实按钮边界限宽，短屏仍留出至少一项科技。
    const queueLabel = capWidth(this.label(text, COLOR_HINT, 18, -CONTENT_WIDTH / 2 + PADDING, y - 10, 'left'),
      CONTENT_WIDTH - PADDING * 2 - 208 - 12)
    queueLabel.enableWrapText = false
    // 队列还在跑时回执画在它**下面一行** —— 抢掉队列那一行会让"还剩多久"看不见，
    // 而玩家刚用完一张加速，两件事都要看（清空只在 hide 时做）
    let consumed = 26
    if (this.receipt !== null) {
      capWidth(this.label(this.receipt, COLOR_GOOD, 15, -CONTENT_WIDTH / 2 + PADDING, y - 30, 'left'),
        CONTENT_WIDTH - PADDING * 2)
      // 多占一行：回执下面紧接着是学派分组标题，不挪的话两者叠在同一处（截图抓到）
      consumed = 46
    }
    // 「取消研究」左边再一颗「加速」：队列这一行说的两件事（反悔 / 提前）都该在这儿办完
    const speed = new Node('SpeedUpResearchButton')
    this.node.addChild(speed)
    speed.addComponent(UITransform).setContentSize(new Size(96, 26))
    speed.setPosition(new Vec3(CONTENT_WIDTH / 2 - PADDING - 152, y - 10, 0))
    const speedGraphics = speed.addComponent(Graphics)
    speedGraphics.fillColor = COLOR_BUTTON
    speedGraphics.rect(-48, -13, 96, 26)
    speedGraphics.fill()
    applyDialogButton(speed, true, 96, 26)
    speed.on('touch-start', () => this.onSpeedUpResearch?.())
    this.rows.push(speed)
    this.label('加速', COLOR_TEXT, 14, CONTENT_WIDTH / 2 - PADDING - 152, y - 10, 'center')
    // 队列一占就再也动不了是这一页原来最大的坑（服务端有 `/tech/cancel`，客户端连方法都没有）。
    // 键放在队列那一行右侧：它取消的就是这一行说的那件事，位置要跟着那行出现与消失
    const button = new Node('CancelResearchButton')
    this.node.addChild(button)
    button.addComponent(UITransform).setContentSize(new Size(96, 26))
    button.setPosition(new Vec3(CONTENT_WIDTH / 2 - PADDING - 48, y - 10, 0))
    const graphics = button.addComponent(Graphics)
    graphics.fillColor = COLOR_BUTTON
    graphics.rect(-48, -13, 96, 26)
    graphics.fill()
    applyDialogButton(button, true, 96, 26)
    button.on('touch-start', () => this.onCancelResearch?.())
    this.rows.push(button)
    this.label('取消研究', COLOR_TEXT, 14, CONTENT_WIDTH / 2 - PADDING - 48, y - 10, 'center')
    return y - consumed
  }

  /**
   * 科技行。按学派的**顺序变化**插一条分组标题（不重排行 —— 顺序是服务端给的）。
   *
   * 分页容量按每项最多一条学派标题计算，跨页也保留分组语义，不丢弃后面的科技。
   */
  private drawRows(startY: number): number {
    const view = this.viewData
    if (view === null || view.rows.length === 0) {
      this.label(view?.noticeText ?? '正在载入…', COLOR_HINT, 18, 0, startY - 12, 'center')
      return startY - 30
    }
    const footerTop = -this.cardHeight / 2 + BOTTOM_RESERVED
    // 失败说明独占正文下方一行，不能覆盖最后一项的效果与耗时。
    const floor = footerTop + (view.noticeText === null ? 0 : 32)
    const perPage = Math.max(1, Math.floor((startY - floor) / (ROW_HEIGHT + GROUP_HEIGHT)))
    this.page = clampPage(this.page, view.rows.length, perPage)
    const pages = pageCount(view.rows.length, perPage)
    const window = pageWindow(view.rows.length, this.page, perPage)
    let y = startY
    let school = ''
    let drawn = 0
    for (const row of view.rows.slice(window.start, window.end)) {
      const needsGroup = row.schoolText !== school
      const height = ROW_HEIGHT + (needsGroup ? GROUP_HEIGHT : 0)
      if (y - height < floor) {
        break
      }
      if (needsGroup) {
        school = row.schoolText
        this.label(school, COLOR_COPPER_GOLD, 16, -CONTENT_WIDTH / 2 + PADDING, y - 8, 'left')
        y -= GROUP_HEIGHT
      }
      this.drawRow(row, y, drawn)
      y -= ROW_HEIGHT
      drawn += 1
    }
    this.label(pageNotice(this.page, pages), COLOR_TEXT_DIM, 15, 0, footerTop - 10, 'center')
    if (this.page > 0) this.drawPageButton('TechPrevPageButton', '上一页', -188, -1)
    if (this.page < pages - 1) this.drawPageButton('TechNextPageButton', '下一页', 188, 1)
    if (view.noticeText !== null && drawn > 0) {
      capWidth(this.label(view.noticeText, COLOR_HINT, 15, -CONTENT_WIDTH / 2 + PADDING, footerTop + 14, 'left'),
        CONTENT_WIDTH - PADDING * 2)
    }
    return y
  }

  private drawRow(row: TechRow, y: number, index: number): void {
    const usable = CONTENT_WIDTH - PADDING * 2
    const node = new Node(`tech-${row.techId}`)
    this.node.addChild(node)
    const transform = node.addComponent(UITransform)
    transform.setContentSize(usable, ROW_HEIGHT - 4)
    node.setPosition(new Vec3(0, y, 0))

    const graphics = node.addComponent(Graphics)
    graphics.fillColor = row.canResearch ? (index % 2 === 0 ? COLOR_ROW : COLOR_ROW_ALT) : COLOR_ROW_LOCKED
    graphics.rect(-usable / 2, -ROW_HEIGHT + 2, usable, ROW_HEIGHT - 4)
    graphics.fill()
    this.rows.push(node)

    const left = -usable / 2 + 10
    const right = usable / 2 - 10
    // 可研究那一行的成本要让开键位（键占右边 76 宽）：写在同一头会把"木材 600"压掉半截
    const costRight = row.canResearch ? right - 84 : right
    this.label(row.name, row.canResearch ? COLOR_TEXT : COLOR_TEXT_DIM, 18, left, y - 10, 'left')
    this.label(row.levelText, COLOR_TEXT_DIM, 14, left + 150, y - 10, 'left')
    this.label(row.costText, COLOR_TEXT_DIM, 14, costRight, y - 10, 'right')
    const second = row.effectText === null
      ? (row.timeText === null ? '' : `耗时 ${row.timeText}`)
      : `${row.effectText}${row.timeText === null ? '' : ` · 耗时 ${row.timeText}`}`
    this.label(second, COLOR_TEXT_DIM, 14, left, y - 28, 'left')
    if (row.canResearch) {
      // 「可研究」以前只是一句字 —— 玩家看得见这一行能做，但点下去什么都没有发生。
      // 现在它是一颗键，按下去发 POST /tech/research
      this.drawResearch(row.techId, right, y - 10)
    } else if (row.reasonText !== null) {
      this.label(row.reasonText, COLOR_TEXT_DIM, 15, right, y - 28, 'right')
    }
  }

  /** 行上的「研究」键。命名带 techId，运行时探针才按得到具体那一行。 */
  private drawResearch(techId: string, right: number, y: number): void {
    const node = new Node(`research-${techId}`)
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(76, 24)
    node.setPosition(new Vec3(right - 38, y, 0))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BUTTON
    graphics.rect(-38, -12, 76, 24)
    graphics.fill()
    applyDialogButton(node, true, 76, 24)
    node.on('touch-start', () => this.onResearch?.(techId))
    this.rows.push(node)
    this.label('研究', COLOR_COPPER_GOLD, 15, right - 38, y, 'center')
  }

  private drawClose(): void {
    const bottom = -this.cardHeight / 2 + PANEL_IRON_INSET.bottom + 18
    const node = new Node('close')
    this.node.addChild(node)
    const transform = node.addComponent(UITransform)
    transform.setContentSize(160, 36)
    node.setPosition(new Vec3(0, bottom, 0))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BUTTON
    graphics.rect(-80, -18, 160, 36)
    graphics.fill()
    applyDialogButton(node, true, 160, 36)
    node.on('touch-start', () => this.hide())
    this.rows.push(node)
    this.label('关闭', COLOR_COPPER_GOLD, 18, 0, bottom, 'center')
  }

  private drawPageButton(name: string, text: string, x: number, delta: number): void {
    const y = -this.cardHeight / 2 + PANEL_IRON_INSET.bottom + 18
    const node = new Node(name)
    this.node.addChild(node)
    node.addComponent(UITransform).setContentSize(120, 36)
    node.setPosition(new Vec3(x, y, 0))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_BUTTON
    graphics.rect(-60, -18, 120, 36)
    graphics.fill()
    applyDialogButton(node, true, 120, 36)
    node.on('touch-start', () => { this.page += delta; this.redraw() })
    this.rows.push(node)
    this.label(text, COLOR_COPPER_GOLD, 18, x, y, 'center')
  }

  /** 造一个左右对齐靠得住的 Label：**锚点先按对齐方式定**，再摆位置。 */
  private label(text: string, color: Color, size: number, x: number, y: number,
    align: 'left' | 'right' | 'center'): Label {
    const node = new Node('label')
    this.node.addChild(node)
    node.addComponent(UITransform).setAnchorPoint(
      align === 'left' ? 0 : align === 'right' ? 1 : 0.5, 0.5)
    const label = applySystemUiFont(node.addComponent(Label))
    label.string = text
    label.color = color
    label.fontSize = size
    label.lineHeight = size + 6
    label.horizontalAlign = align === 'left'
      ? Label.HorizontalAlign.LEFT
      : align === 'right' ? Label.HorizontalAlign.RIGHT : Label.HorizontalAlign.CENTER
    node.setPosition(new Vec3(x, y, 0))
    this.rows.push(node)
    return label
  }

  private clearRows(): void {
    for (const row of this.rows) {
      row.destroy()
    }
    this.rows.length = 0
  }

  override onDestroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.node.active = false
    // 根组件可能先于本组件被销毁，此回调让独立存活的编排层也丢弃页面意图。
    this.onClose?.()
    this.clearRows()
    this.speedupPicker?.hide()
    this.speedupPicker = null
    this.onResearch = null
    this.onCancelResearch = null
    this.onSpeedUpResearch = null
    this.onClose = null
  }
}
