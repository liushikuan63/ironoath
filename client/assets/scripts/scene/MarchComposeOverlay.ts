/**
 * 职责：出征**编成**弹层的表现层（B25-S1 首次出征入口）。照 `ChoiceOverlay` 那一套写法：
 * 普通类 + 一个父节点 + Graphics/Label 现画，不依赖编辑器资产。
 *
 * <p><b>本文件不做任何判定</b>：兵种能不能带、数量夹到多少、能不能提交，全部来自编排层下发的
 * {@link MarchComposeView}（它由 `game/world/MarchCompose.ts` 那份纯逻辑算出来）。
 * 这里只做两件表现层的事：把行画出来、把点击意图回抛（`onPick`）。
 *
 * <p><b>刻意不自动勾选全军</b>（裁决④(b)）：每行初始都是 0，玩家自己加。默认倾巢而在打野时
 * 亏掉家底，是"减负"最容易办成的一件事——办成了会比不减负更糟。
 *
 * <p><b>行是"当前选中/可用"两个数并排</b>：只显示"可用"玩家不知道自己已经选了多少；
 * 只显示"选中"又看不出还能加多少。两个数并排，点 ＋ 时玩家眼睛不用来回找。
 */

import { Color, EventTouch, Graphics, Label, Node, Size, UITransform, Vec3, view } from 'cc'
import type { MarchComposeView } from '../game/session/AppRoot'
import type { ComposeHeroOption, RallyField, RallyNumberRow, RallyScope, RallyScopeRow } from '../game/world/MarchCompose'
import { dialogLayout } from '../game/ui/DialogLayout'
import { applySystemUiFont } from './UiFont'
import { applyContainedSprite, applySlicedSprite } from './ArtCatalog'
import { PANEL_IRON_INSET } from '../game/art/ArtFamilies'
import { DIALOG_SCRIM, applyDialogButton, dialogContentRect, fitExistingDialog, observeDialogSize } from './DialogStyle'

const COLOR_MASK = new Color(12, 10, 9, 232)
/** 整屏遮罩色，与 `AwakenPickOverlay` / `ComposePickOverlay` 同一份参数 */
const COLOR_SCRIM = DIALOG_SCRIM
const COLOR_PANEL = new Color(43, 36, 29, 255)
const COLOR_ROW = new Color(59, 48, 38, 255)
const COLOR_TEXT = new Color(226, 214, 190, 255)
const COLOR_DIM = new Color(150, 140, 124, 255)
const COLOR_GOLD = new Color(184, 134, 11, 255)
const COLOR_WARN = new Color(198, 90, 70, 255)

const PANEL_WIDTH = 620
const PANEL_HEIGHT = 460
const ROW_HEIGHT = 44
/** 行条宽（面板左右各内缩 24）：行内四件事的落点全部从它推，不各写一个魔数。 */
/** 行宽 = 面板宽减掉左右两条铜帽带（各 48）：原先只减 48 总量，行两端会压在铜帽上。 */
const ROW_WIDTH = PANEL_WIDTH - PANEL_IRON_INSET.left - PANEL_IRON_INSET.right
/**
 * 兵种名**左对齐**贴行条左内缩。原先它是中心对齐、却放在同一个左内缩点上
 * ⇒ 文字以那个点为中心向两边铺开，条带左边缘挡不住它（master 5b7bc28 同一处，
 * 本地这条线不抬面板，所以只搬落点、不搬 `panelLift`）。
 */
const ROW_NAME_X = -ROW_WIDTH / 2 + 14
/** 两颗步进键挪到行条右侧（原先在左起 190 / 236，正好压在长名字要占的那一段） */
const ROW_PLUS_X = ROW_WIDTH / 2 - 19 - 8
const ROW_MINUS_X = ROW_PLUS_X - 38 - 6
/** 数量右对齐，落在「−」的左边 */
const ROW_COUNT_X = ROW_MINUS_X - 19 - 12
const VISIBLE_ROWS = 5
const HERO_PAGE_SIZE = 3
/** 一次点 ＋/− 走多少：10 是"来回点几下就能调到位"与"点一下不心疼"之间的取中值。 */
const STEP = 10
/**
 * 召集范围的三颗键（V22-b）。顺序就是面板上的顺序，也是量具 `层级-*` 节点名的依据 ——
 * 名字带 scope 而不带下标，所以加一颗不会让后面那行的读数错位。
 */
const BAND_CHIP_SCOPES: readonly RallyScope[] = ['SQUAD', 'ALLIANCE', 'NATION']
/**
 * 三颗键 42 宽、间距 6（第一版按"两行的 62 宽 + 66 距"缩到三颗是 48 + 6，实测压住了「人数」）。
 * 数字是量出来的不是推出来的：band 净宽 572（左右各内缩 24），「人数」那颗表头在 -110、
 * 实测文字盒宽 32 ⇒ 左边缘 -126；第三颗的中心 -161、半宽 21 ⇒ 右边缘 -140，留 16 空。
 * 判据在 `tools/verify-nation-rally-runtime.mjs` 的「盒子互不相交」那一条（台账 #774 同一族）。
 */
const BAND_CHIP_WIDTH = 42
const BAND_CHIP_GAP = 6
/** 第一颗的中心：band 左内缩 8 ⇒ -286 + 8 + 半宽 */
const BAND_CHIP_START_X = -ROW_WIDTH / 2 + 8 + BAND_CHIP_WIDTH / 2
/** 两组「− 数 ＋」的格子宽度：全部从层级键的右边缘往后推，不写死面板坐标。 */
const BAND_STEP_W = 38
const BAND_VALUE_W = 56
const BAND_INNER_GAP = 3
const BAND_GROUP_GAP = 8
/** 三颗层级键占到的右边缘（最后一颗的中心 + 半宽） */
const BAND_CHIP_RIGHT = BAND_CHIP_START_X
  + (BAND_CHIP_SCOPES.length - 1) * (BAND_CHIP_WIDTH + BAND_CHIP_GAP) + BAND_CHIP_WIDTH / 2
/** 第 `index` 组「− 数 ＋」的左边缘。 */
function bandGroupLeft(index: number): number {
  const groupW = 2 * BAND_STEP_W + BAND_VALUE_W + 2 * BAND_INNER_GAP
  return BAND_CHIP_RIGHT + 8 + index * (groupW + BAND_GROUP_GAP)
}

/**
 * 职责：行军编成覆盖层（选兵、选将、切换采集/攻击、侦察、选目标范围、调数量）。
 * 依赖：可选的兵与目标由服务端给；确认后由 AppRoot 发起行军 ⇒ 这一层不发请求。
 */

export class MarchComposeOverlay {
  private readonly node: Node
  private readonly crestNode: Node
  private readonly titleLabel: Label
  private readonly coordLabel: Label
  private readonly noticeLabel: Label
  private readonly totalLabel: Label
  private readonly rowNodes: Node[] = []
  private readonly rowNameLabels: Label[] = []
  private readonly rowCountLabels: Label[] = []
  private readonly rowPlusNodes: Node[] = []
  private readonly rowMinusNodes: Node[] = []
  private readonly heroEntry: Node
  private readonly heroEntryLabel: Label
  private readonly heroPicker: Node
  private readonly heroSummary: Label
  private readonly heroNotice: Label
  private readonly heroPageLabel: Label
  private readonly heroPrev: Node
  private readonly heroNext: Node
  private readonly heroPrevLabel: Label
  private readonly heroNextLabel: Label
  private readonly heroRows: {
    node: Node; name: Label; detail: Label; toggle: Node; toggleLabel: Label; primary: Node; primaryLabel: Label
  }[] = []
  private heroPage = 0
  private readonly layoutHeroes: (reset?: boolean) => void
  private readonly confirmNode: Node
  private readonly confirmLabel: Label
  private readonly toggleLabel!: Label
  private readonly scoutLabel!: Label
  /** 集结态下顶替第 5 行的那一条：层级两颗键 + 联盟那两个数的加减（B26 S14） */
  private readonly bandNode: Node
  private readonly bandChips: {
    scope: RallyScope; node: Node; label: Label; paint: (color: Color) => void
  }[] = []
  private readonly bandGroups: { value: Label; minus: Node; plus: Node }[] = []
  /** 两个数组当前各自管的是哪一行数字（渲染时按视图给的顺序贴上去） */
  private bandFields: RallyField[] = []
  private view: MarchComposeView | null = null
  private readonly layoutDialog: () => void

  /** 勾选意图（unitId 与它要变成的数量）；由编排层夹取后再回来重画。 */
  onPick: ((unitId: string, count: number) => void) | null = null
  onConfirm: (() => void) | null = null
  /** 选择顺序与主将身份由编排层维护，弹层只回抛当前名册中的点击意图。 */
  onToggleHero: ((heroId: string) => void) | null = null
  onSetPrimaryHero: ((heroId: string) => void) | null = null
  /** 在出征与发起集结之间来回切（B26 S12）。**换种类不是下命令**，所以它不打埋点 */
  onToggleMode: (() => void) | null = null
  /** 在出征与侦察之间切（同一条理由：换的是命令种类，不是下命令） */
  onScout: (() => void) | null = null
  /** 换召集范围（B26 S14）。与切种类同一条理由：按下这一下还没下命令，不打埋点 */
  onPickScope: ((scope: RallyScope) => void) | null = null
  /** 人数上限 / 等待时长加减一档（direction = ±1）。同样不发请求 */
  onAdjustNumber: ((field: RallyField, direction: number) => void) | null = null
  onCancel: (() => void) | null = null
  /** 实际弹层开关通知宿主让出全局引导；不报告教程进度。 */
  onVisibilityChanged: ((visible: boolean) => void) | null = null

  constructor(parent: Node, width = PANEL_WIDTH) {
    this.node = new Node('MarchCompose')
    this.node.layer = parent.layer
    parent.addChild(this.node)
    const screen = view.getVisibleSize()
    // 命中区域 = **整屏**，与它画出来的范围一致。原先按 `width × PANEL_HEIGHT`（实测 620×460）设，
    // 而遮罩画的是整屏（960×600）⇒ 点暗处会穿透打到底下已经"看不见"的搜索行：整屏压暗却仍可点，
    // 是不一致（master 73de878 同一处；本地这条线不抬面板，所以不需要它那句 `+2 * lift`）。
    this.node.addComponent(UITransform).setContentSize(new Size(screen.width, screen.height))
    // 吞掉遮罩点击：否则点空白处会穿到下面的地图上（等于在地图上乱点）
    this.node.on('touch-start', (_event: EventTouch) => {
      /* 只吞不处理：关闭走「编成取消」那颗键（口径已定，不在遮罩上顺手做关闭） */
    }, this)
    const background = this.node.addComponent(Graphics)
    // 整屏遮罩，与 AwakenPick / ComposePick / Choice 三处同一惯例（COLOR_SCRIM 同色同参）。
    // 缺了它，弹层打开时底下的搜索面板照常亮着：标题「出征：某城」会和「半径 – 搜索」那行
    // 抢同一块像素，两层字叠在一起读不了（12:40 的 `compose-mode-*.png` 两张都拍到了）。
    background.fillColor = COLOR_SCRIM
    background.rect(-screen.width / 2, -screen.height / 2, screen.width, screen.height)
    background.fill()
    // 底板必须与遮罩**分节点**：这两块原先共用同一个 Graphics，而 `applySlicedSprite` 会把它
    // 所挂节点的整张画布清空 ⇒ 直接在原节点上换贴图会连整屏遮罩一起丢掉，
    // 底下搜索面板的字会和标题叠在一起（上面注释记着那次 `compose-mode-*.png` 两张都拍到的事故）。
    const plate = new Node('plate')
    plate.layer = this.node.layer
    plate.addComponent(UITransform).setContentSize(new Size(width, PANEL_HEIGHT))
    // 出征/战斗语义的顶饰（§一 映射表：战斗 → 交叉长枪）。贴在**顶带正中**：
    // 顶带高 PANEL_IRON_INSET.top=72，取 44×50 居中在 230-36=194 ⇒ 上下各留 11px 铜边，
    // 不与净区里的标题（y=136 那一档）相压。
    if (!applySlicedSprite(plate, 'ui.panel.iron', width, PANEL_HEIGHT)) {
      const plateBg = plate.addComponent(Graphics)
      plateBg.fillColor = COLOR_MASK
      plateBg.roundRect(-width / 2, -PANEL_HEIGHT / 2, width, PANEL_HEIGHT, 10)
      plateBg.fill()
    }
    this.node.addChild(plate)

    // 出征/战斗语义顶饰（§一 映射表：战斗 → 交叉长枪），贴在顶带正中、挂在底板之后（否则被底板盖住）。
    // 顶带高 72 ⇒ 取 44×50 居中在 PANEL_HEIGHT/2 - 36，上下各留 11px 铜边；净区里的标题在
    // `top - 24` 那一档，两者不同带、不相压。
    this.crestNode = new Node('crest')
    this.crestNode.layer = this.node.layer
    this.crestNode.addComponent(UITransform).setContentSize(new Size(44, 50))
    this.crestNode.setPosition(new Vec3(0, PANEL_HEIGHT / 2 - PANEL_IRON_INSET.top / 2, 0))
    applyContainedSprite(this.crestNode, 'ui.crest.battle', 44, 50)
    this.node.addChild(this.crestNode)

    // 内容从铜边**内侧**起算（inset 48/36）：原先的 `PANEL_HEIGHT / 2 - 28` 会把标题压进铜帽带。
    const top = PANEL_HEIGHT / 2 - PANEL_IRON_INSET.top
    const bottom = -PANEL_HEIGHT / 2 + PANEL_IRON_INSET.bottom
    this.titleLabel = this.addLabel(0, top - 24, 22, COLOR_GOLD)
    this.titleLabel.node.name = 'title'
    this.coordLabel = this.addLabel(0, top - 50, 15, COLOR_DIM)
    this.totalLabel = this.addLabel(0, bottom + 56, 17, COLOR_TEXT)
    this.noticeLabel = this.addLabel(0, bottom + 30, 15, COLOR_WARN)

    for (let index = 0; index < VISIBLE_ROWS; index++) {
      const row = this.createRow(index)
      this.rowNodes.push(row.node)
      this.rowNameLabels.push(row.name)
      this.rowCountLabels.push(row.count)
      this.rowMinusNodes.push(row.minus)
      this.rowPlusNodes.push(row.plus)
    }

    // 集结那一条挤在最下面一行的位置上：编成面板的总高度与底部三颗键的坐标都不动，
    // 代价是集结态只能一眼看完 4 种兵（画不下的那一行由 totalText 边上那句话说明）。
    this.bandNode = new Node('rallyBand')
    this.node.addChild(this.bandNode)
    const bandY = PANEL_HEIGHT / 2 - 92 - (VISIBLE_ROWS - 1) * (ROW_HEIGHT + 4)
    this.bandNode.setPosition(new Vec3(0, bandY, 0))
    this.bandNode.addComponent(UITransform).setContentSize(new Size(ROW_WIDTH, ROW_HEIGHT))
    this.bandNode.getComponent(UITransform)!.setAnchorPoint(0.5, 1)
    const bandBg = this.bandNode.addComponent(Graphics)
    bandBg.fillColor = COLOR_ROW
    // 行底宽从 inset 推（同台账 #811 ① 那一族）：原先 PANEL_WIDTH - 48 = 572，而 A 档 border 80 之后
    // 净区只有 460 ⇒ 这块 Graphics 行底左右各铺进铜边 56px。
    bandBg.roundRect(-ROW_WIDTH / 2, -ROW_HEIGHT, ROW_WIDTH, ROW_HEIGHT, 6)
    bandBg.fill()
    // 三档层级键一行排开（V22-b 加第三颗）；宽度、间距与起点的算法与"为什么不压住表头"
    // 写在 BAND_CHIP_* 那几条常量上（那里有实测出来的盒子数字）。
    for (let index = 0; index < BAND_CHIP_SCOPES.length; index++) {
      const scope = BAND_CHIP_SCOPES[index] as RallyScope
      const chip = this.bandButton(`层级-${scope}`, '',
        BAND_CHIP_START_X + index * (BAND_CHIP_WIDTH + BAND_CHIP_GAP), -ROW_HEIGHT / 2,
        BAND_CHIP_WIDTH, () => this.onPickScope?.(scope))
      this.bandChips.push({ scope, ...chip })
    }
    // 版式按"整盒不重叠"排（截图抓到的第一版把 Cocos 默认的 label 字样留在了 −/＋ 上，
    // 而那颗字正好压在数字头上）。
    //
    // **两组可调的数不再画表头**（「人数」「等待」）：铁誓底板把净区从 572 收到 460 之后，
    // 三颗层级键 + 两组「表头 −数＋」在这一行里放不下（要 344 而只剩 314），
    // 而第二组按老的写死坐标还会溢出面板右缘。数本身是自描述的（"2/2人"、"30分"），
    // 所以省掉的是表头而不是数。位置全部由 BAND_CHIP_* 与 ROW_WIDTH 推出来，
    // 不再写死数字 —— 台账 #812 那条"面板宽 − 固定数"的连锁就是这么再犯一次的。
    for (let index = 0; index < 2; index++) {
      const left = bandGroupLeft(index)
      const valueX = left + BAND_STEP_W + BAND_INNER_GAP + BAND_VALUE_W / 2
      const plusX = left + BAND_STEP_W + BAND_INNER_GAP + BAND_VALUE_W + BAND_INNER_GAP + BAND_STEP_W / 2
      const value = this.childLabel(this.bandNode, valueX, -ROW_HEIGHT / 2, 16, COLOR_GOLD)
      // 名字给死：量具按下标读会被后加的一行错位（同一族缺陷在 #291 抓到过一次）
      value.node.name = `数-${index}-数`
      const minus = this.bandButton(`数-${index}-减`, '−', left + BAND_STEP_W / 2, -ROW_HEIGHT / 2,
        BAND_STEP_W, () => this.tapNumber(index, -1))
      const plus = this.bandButton(`数-${index}-加`, '＋', plusX, -ROW_HEIGHT / 2, BAND_STEP_W,
        () => this.tapNumber(index, 1))
      this.bandGroups.push({ value, minus: minus.node, plus: plus.node })
    }
    this.bandNode.active = false

    const heroEntry = this.createButton('编成武将', '随军武将', 0, bottom + 90, ROW_WIDTH,
      COLOR_ROW, COLOR_TEXT, () => this.openHeroPicker(), 'touch-end')
    this.heroEntry = heroEntry.node
    this.heroEntryLabel = heroEntry.label
    this.heroEntryLabel.fontSize = 17
    this.heroEntryLabel.lineHeight = 23
    this.heroEntryLabel.node.getComponent(UITransform)!.setContentSize(ROW_WIDTH - 24, 36)
    this.heroEntryLabel.overflow = Label.Overflow.SHRINK
    this.heroEntryLabel.enableWrapText = false
    this.heroEntry.active = false

    // 页脚四颗键各 140 宽、间距 143：面板净宽 572，四颗正好排开且互不重叠。
    // 旧版是三颗 180 宽摆在 -140/0/140 —— 盒子彼此压了 40px（加侦察这颗时才量出来）
    const footY = -PANEL_HEIGHT / 2 + 28
    this.createButton('编成取消', '取消', -214, footY, 140, COLOR_ROW, COLOR_TEXT,
      () => this.onCancel?.())
    const scout = this.createButton('编成侦察', '侦察', -71, footY, 140,
      COLOR_ROW, COLOR_TEXT, () => this.onScout?.())
    this.scoutLabel = scout.label
    // 中间那颗切集结：同一份兵、同一个目标，只是命令种类不同
    const toggle = this.createButton('编成种类', '改成集结', 71, footY, 140,
      COLOR_ROW, COLOR_TEXT, () => this.onToggleMode?.())
    this.toggleLabel = toggle.label
    const confirm = this.createButton('编成出征', '出征', 214, footY, 140,
      COLOR_GOLD, COLOR_MASK, () => { if (this.canConfirm()) this.onConfirm?.() })
    this.confirmNode = confirm.node
    this.confirmLabel = confirm.label

    const footer = this.node.children.filter(node => ['编成取消', '编成侦察', '编成种类', '编成出征'].includes(node.name))
    footer.forEach((node, index) => {
      node.setPosition(new Vec3(-165 + index * 110, node.position.y, 0))
      node.getComponent(UITransform)!.setContentSize(100, 38)
      applyDialogButton(node, true, 100, 38)
      const label = node.children.find(child => child.getComponent(Label) !== null)?.getComponent(Label)
      if (label !== null && label !== undefined) label.color = COLOR_TEXT
    })
    const applyLayout = fitExistingDialog(this.node, plate,
      [this.crestNode, this.titleLabel.node, this.coordLabel.node, ...this.rowNodes, this.bandNode,
        this.heroEntry, this.totalLabel.node, this.noticeLabel.node], footer, 'ui.panel.iron', width, PANEL_HEIGHT,
      { flow: true })
    this.layoutDialog = () => {
      const area = dialogContentRect(this.node)
      const compact = dialogLayout(area,
        width - PANEL_IRON_INSET.left - PANEL_IRON_INSET.right,
        PANEL_HEIGHT - PANEL_IRON_INSET.top - PANEL_IRON_INSET.bottom).compact
      // 矮屏优先保留标题、坐标与兵种行；纹章是装饰，可让出首屏内容空间。
      this.crestNode.active = !compact
      applyLayout(false)
      const title = this.titleForCurrentWidth()
      if (title !== null && this.titleLabel.string !== title) {
        this.titleLabel.string = title
        applyLayout(false)
      }
    }
    observeDialogSize(this.node, () => this.layoutDialog())

    // 选将单独占一层，正文可滚动、分页可达所有名册项，兵种与集结行沿用原来的行池。
    this.heroPicker = new Node('MarchHeroPicker')
    this.heroPicker.layer = this.node.layer
    this.node.addChild(this.heroPicker)
    this.heroPicker.addComponent(UITransform).setContentSize(screen.width, screen.height)
    this.heroPicker.on('touch-start', () => {}, this)
    const scrim = new Node('scrim')
    this.heroPicker.addChild(scrim)
    scrim.addComponent(UITransform).setContentSize(screen.width, screen.height)
    scrim.on('touch-start', () => {}, this)
    const shade = scrim.addComponent(Graphics)
    shade.fillColor = COLOR_SCRIM
    const heroPlate = new Node('plate')
    this.heroPicker.addChild(heroPlate)
    heroPlate.addComponent(UITransform).setContentSize(width, PANEL_HEIGHT)
    const heroTitle = this.childLabel(this.heroPicker, 0, 0, 22, COLOR_GOLD)
    heroTitle.node.name = 'title'
    heroTitle.string = '随军武将'
    this.heroSummary = this.childLabel(this.heroPicker, 0, 0, 17, COLOR_TEXT)
    this.heroSummary.node.name = 'heroSummary'
    this.heroNotice = this.childLabel(this.heroPicker, 0, 0, 15, COLOR_WARN)
    this.heroNotice.node.name = 'heroNotice'
    this.heroPageLabel = this.childLabel(this.heroPicker, 0, 0, 15, COLOR_DIM)
    this.heroPageLabel.node.name = 'heroPage'
    for (let index = 0; index < HERO_PAGE_SIZE; index++) this.heroRows.push(this.createHeroRow(index))
    const previous = this.heroButton(this.heroPicker, '武将上一页', '上一页', -120, 0, 100,
      () => this.turnHeroPage(-1))
    const next = this.heroButton(this.heroPicker, '武将下一页', '下一页', 0, 0, 100,
      () => this.turnHeroPage(1))
    const close = this.heroButton(this.heroPicker, '武将返回', '返回编成', 120, 0, 100,
      () => { this.heroPicker.active = false })
    this.heroPrev = previous.node
    this.heroNext = next.node
    this.heroPrevLabel = previous.label
    this.heroNextLabel = next.label
    this.layoutHeroes = fitExistingDialog(this.heroPicker, heroPlate,
      [heroTitle.node, this.heroSummary.node, this.heroNotice.node, this.heroPageLabel.node,
        ...this.heroRows.map(row => row.node)], [previous.node, next.node, close.node],
      'ui.panel.iron', width, PANEL_HEIGHT, { flow: true })
    observeDialogSize(this.heroPicker, () => this.renderHeroPicker(false))
    this.heroPicker.active = false
    this.node.active = false
  }

  /**
   * 渲染一块编成视图。`targetId` 为空 = 没有在编成 ⇒ 整块收起（而不是画一个空面板：
   * 空面板会让人以为"点了出征但没生效"）。
   */
  render(view: MarchComposeView): void {
    if (view.targetId !== this.view?.targetId) {
      this.heroPage = 0
      this.heroPicker.active = false
    }
    this.view = view
    if (view.targetId.length === 0) {
      this.heroPicker.active = false
      this.node.active = false
      this.onVisibilityChanged?.(false)
      return
    }
    this.node.active = true
    this.onVisibilityChanged?.(true)
    const scopes = view.rallyScopes ?? []
    const numbers = view.rallyNumbers ?? []
    // 那一条只顶替最下面一行：兵力行少一眼能看完一种兵，
    // 但召集范围与那两个数没得选就发不出去 —— 两害相权取能发出去的那一个
    const visibleRows = scopes.length === 0 ? VISIBLE_ROWS : VISIBLE_ROWS - 1
    this.titleLabel.string = `${view.mode === 'SCOUT' ? '侦察' : view.mode === 'RALLY' ? '集结' : '出征'}：${view.targetName}`
    this.coordLabel.string = `坐标 ${view.coordText}`
    const hidden = Math.max(0, view.compose.options.length - visibleRows)
    this.totalLabel.string = `共派 ${view.compose.totalText} 兵`
      + (hidden === 0 ? '' : ` · 另有 ${hidden} 种兵这一屏画不下`)
    this.noticeLabel.string = view.notice ?? view.compose.blockedReason ?? view.heroes?.blockedReason ?? ''
    this.noticeLabel.color = this.noticeLabel.string.length === 0 ? COLOR_DIM : COLOR_WARN
    this.heroEntry.active = view.heroes !== undefined
    this.heroEntryLabel.string = view.heroes === undefined ? '' : `随军武将 · ${view.heroes.summaryText}`

    const options = view.compose.options.slice(0, visibleRows)
    this.rowNodes.forEach((row, index) => {
      const option = options[index]
      row.active = option !== undefined
      if (option === undefined) {
        return
      }
      this.rowNameLabels[index]!.string = option.unlocked
        ? option.name
        : `${option.name}（${option.unlockHint ?? '未解锁'}）`
      this.rowCountLabels[index]!.string = option.unlocked
        ? `${option.selected} / ${option.available}`
        : '不可出征'
      this.rowMinusNodes[index]!.active = option.unlocked && option.selected > 0
      this.rowPlusNodes[index]!.active = option.unlocked && option.selected < option.available
    })
    this.renderBand(scopes, numbers, view)

    // 提交态：确认键灰掉且不吃触摸（双击发两份是最容易被投诉的"自动"类缺陷）
    this.confirmLabel.string = view.submitting
      ? (view.mode === 'RALLY' ? '发起中…' : view.mode === 'SCOUT' ? '侦察中…' : '出征中…')
      : (view.submitLabel ?? '出征')
    // 两颗命令键**永远可点**：被挡住时点它是要看那句原因的，
    // 置灰反而把原因一起藏了（玩家只会以为按钮坏了）。
    // 当前是哪一种命令用字色标出（选中=金色）：不重画底色，免得为一颗键的状态把整块 Graphics 再描一遍
    this.toggleLabel.string = '集结'
    this.toggleLabel.node.parent!.active = view.targetKind === undefined
    this.toggleLabel.color = view.mode === 'RALLY' ? COLOR_GOLD : COLOR_TEXT
    this.scoutLabel.string = '侦察'
    this.scoutLabel.node.parent!.active = view.targetKind === undefined
    this.scoutLabel.color = view.mode === 'SCOUT' ? COLOR_GOLD : COLOR_TEXT
    this.confirmNode.active = true
    const enabled = !view.submitting && view.compose.canSubmit && (view.heroes?.canSubmit ?? true)
    this.confirmLabel.color = enabled ? COLOR_TEXT : COLOR_DIM
    applyDialogButton(this.confirmNode, enabled, 100, 38)
    this.layoutDialog()
    this.renderHeroPicker(false)
  }

  private canConfirm(): boolean {
    const current = this.view
    return this.node.active && !this.heroPicker.active && current !== null && current.targetId.length > 0
      && !current.submitting && current.compose.canSubmit && (current.heroes?.canSubmit ?? true)
  }

  private openHeroPicker(): void {
    if (!this.node.active || this.view?.heroes === undefined || this.view.targetId.length === 0) return
    this.heroPicker.active = true
    this.heroPicker.setSiblingIndex(this.node.children.length - 1)
    this.renderHeroPicker(false)
  }

  private turnHeroPage(direction: number): void {
    const heroes = this.view?.heroes
    if (!this.node.active || !this.heroPicker.active || heroes === undefined) return
    const lastPage = Math.max(0, Math.ceil(heroes.options.length / HERO_PAGE_SIZE) - 1)
    const nextPage = Math.max(0, Math.min(lastPage, this.heroPage + direction))
    if (nextPage === this.heroPage) return
    this.heroPage = nextPage
    this.renderHeroPicker(true)
  }

  /** 每次触摸再读最新视图，异步重拉与处理中禁止动作的结论不缓存到旧闭包。 */
  private tapHero(index: number, primary: boolean): void {
    const current = this.view
    if (!this.node.active || !this.heroPicker.active || current === null || current.submitting) return
    const hero = current.heroes?.options[this.heroPage * HERO_PAGE_SIZE + index]
    if (hero === undefined) return
    if (primary) {
      if (hero.canSetPrimary) this.onSetPrimaryHero?.(hero.heroId)
    } else if (hero.canToggle) this.onToggleHero?.(hero.heroId)
  }

  private renderHeroPicker(reset: boolean): void {
    const current = this.view
    const heroes = current?.heroes
    if (heroes === undefined || current === null || current.targetId.length === 0) {
      this.heroPicker.active = false
      return
    }
    if (!this.heroPicker.active) return
    const pages = Math.max(1, Math.ceil(heroes.options.length / HERO_PAGE_SIZE))
    this.heroPage = Math.min(this.heroPage, pages - 1)
    const ordered = heroes.options.filter(hero => hero.selected).slice().sort((a, b) => a.order - b.order)
    const names = ordered.map(hero => `${hero.primary ? '主将' : '副将'} ${this.heroName(hero)}`)
    this.heroSummary.string = `${heroes.summaryText}\n${names.length > 0 ? names.join('、') : '当前不带武将'}`
    const notices = [current.notice, heroes.notice, heroes.blockedReason]
      .filter((text): text is string => text !== null && text !== undefined && text.length > 0)
    if (current.submitting) notices.unshift('请求处理中，请稍候再编辑随军武将')
    if (heroes.options.length === 0) notices.push('暂无可选武将，可不带武将出征')
    this.heroNotice.string = Array.from(new Set(notices)).join('\n')
    this.heroPageLabel.string = `第 ${this.heroPage + 1} / ${pages} 页`
    const area = dialogContentRect(this.heroPicker)
    const rowWidth = Math.min(ROW_WIDTH, dialogLayout(area, ROW_WIDTH,
      PANEL_HEIGHT - PANEL_IRON_INSET.top - PANEL_IRON_INSET.bottom).innerWidth)
    this.heroRows.forEach((row, index) => {
      const hero = heroes.options[this.heroPage * HERO_PAGE_SIZE + index]
      row.node.active = hero !== undefined
      if (hero === undefined) return
      row.name.string = this.heroName(hero)
      const selected = hero.selected ? `${hero.primary ? '主将' : '副将'} · 第 ${hero.order} 位` : '未选择'
      row.detail.string = hero.blockedReason === null ? selected : `${selected} · ${hero.blockedReason}`
      const textWidth = rowWidth - 24
      for (const label of [row.name, row.detail]) {
        label.node.getComponent(UITransform)!.setContentSize(textWidth, label.lineHeight)
        label.node.setPosition(new Vec3(-rowWidth / 2 + 12, 0, 0))
        label.overflow = Label.Overflow.RESIZE_HEIGHT
        label.enableWrapText = true
        label.updateRenderData(true)
      }
      const nameHeight = row.name.node.getComponent(UITransform)!.height
      const detailHeight = row.detail.node.getComponent(UITransform)!.height
      const height = 12 + nameHeight + 4 + detailHeight + 8 + 36 + 10
      row.node.getComponent(UITransform)!.setContentSize(rowWidth, height)
      row.name.node.setPosition(new Vec3(-rowWidth / 2 + 12, height / 2 - 12 - nameHeight / 2, 0))
      row.detail.node.setPosition(new Vec3(-rowWidth / 2 + 12,
        height / 2 - 12 - nameHeight - 4 - detailHeight / 2, 0))
      row.toggle.setPosition(new Vec3(-78, -height / 2 + 28, 0))
      row.primary.setPosition(new Vec3(78, -height / 2 + 28, 0))
      row.toggleLabel.string = hero.selected ? '移除' : '选择'
      row.toggleLabel.color = !current.submitting && hero.canToggle ? COLOR_TEXT : COLOR_DIM
      row.primaryLabel.color = !current.submitting && hero.canSetPrimary ? COLOR_TEXT : COLOR_DIM
      applyDialogButton(row.toggle, !current.submitting && hero.canToggle, 140, 36, hero.selected)
      applyDialogButton(row.primary, !current.submitting && hero.canSetPrimary, 140, 36)
      const graphics = row.node.getComponent(Graphics)!
      graphics.clear()
      graphics.fillColor = COLOR_ROW
      graphics.roundRect(-rowWidth / 2, -height / 2, rowWidth, height, 6)
      graphics.fill()
    })
    applyDialogButton(this.heroPrev, this.heroPage > 0, 100, 36)
    applyDialogButton(this.heroNext, this.heroPage + 1 < pages, 100, 36)
    this.heroPrevLabel.color = this.heroPage > 0 ? COLOR_TEXT : COLOR_DIM
    this.heroNextLabel.color = this.heroPage + 1 < pages ? COLOR_TEXT : COLOR_DIM
    const size = view.getVisibleSize()
    this.heroPicker.getComponent(UITransform)!.setContentSize(size.width, size.height)
    this.layoutHeroes(reset)
  }

  private heroName(hero: ComposeHeroOption): string {
    const name = hero.name.trim()
    return name.length > 0 && name !== hero.heroId ? name : '未知武将'
  }

  private createHeroRow(index: number): {
    node: Node; name: Label; detail: Label; toggle: Node; toggleLabel: Label; primary: Node; primaryLabel: Label
  } {
    const node = new Node(`heroOption${index}`)
    this.heroPicker.addChild(node)
    node.addComponent(UITransform).setContentSize(ROW_WIDTH, 120)
    node.addComponent(Graphics)
    const name = this.childLabel(node, 0, 0, 18, COLOR_TEXT, 0)
    name.node.name = 'heroName'
    const detail = this.childLabel(node, 0, 0, 15, COLOR_DIM, 0)
    detail.node.name = 'heroDetail'
    const toggle = this.heroButton(node, '武将选择', '选择', -78, 0, 140,
      () => this.tapHero(index, false))
    const primary = this.heroButton(node, '武将设主将', '设为主将', 78, 0, 140,
      () => this.tapHero(index, true))
    return { node, name, detail, toggle: toggle.node, toggleLabel: toggle.label,
      primary: primary.node, primaryLabel: primary.label }
  }

  /** 滚动中的动作在touch-end执行，ScrollView取消拖动时不会顺手改名单。 */
  private heroButton(parent: Node, name: string, text: string, x: number, y: number, width: number,
                     onTap: () => void): { node: Node; label: Label } {
    const node = new Node(name)
    parent.addChild(node)
    node.addComponent(UITransform).setContentSize(width, 36)
    node.setPosition(new Vec3(x, y, 0))
    const label = this.childLabel(node, 0, 0, 17, COLOR_TEXT)
    label.node.name = 'Caption'
    label.node.getComponent(UITransform)!.setContentSize(width - 12, 36)
    label.overflow = Label.Overflow.SHRINK
    label.enableWrapText = false
    label.string = text
    applyDialogButton(node, true, width, 36)
    node.on('touch-end', () => onTap(), this)
    return { node, label }
  }

  /** 标题固定在首屏；目标名过长时由省略号明确提示，避免标题被正文滚动窗裁掉。 */
  private titleForCurrentWidth(): string | null {
    const view = this.view
    if (view === null) return null
    const prefix = `${view.mode === 'SCOUT' ? '侦察' : view.mode === 'RALLY' ? '集结' : '出征'}：`
    const width = this.titleLabel.node.getComponent(UITransform)?.width ?? PANEL_WIDTH
    const maxUnits = Math.max(Array.from(prefix).length + 1,
      Math.floor(width / (this.titleLabel.fontSize * 1.1)))
    const name = Array.from(view.targetName)
    if (Array.from(prefix).length + name.length <= maxUnits) return prefix + view.targetName
    const keep = Math.max(1, maxUnits - Array.from(prefix).length - 1)
    return prefix + name.slice(0, keep).join('') + '…'
  }


  /**
   * 画集结那一条：两颗层级键 + （只在联盟层）两个可调的数。
   * 出征态或「为加入集结编队」时整条收起 —— 加入别人的集结没有可设的范围。
   */
  private renderBand(scopes: readonly RallyScopeRow[], numbers: readonly RallyNumberRow[],
                     view: MarchComposeView): void {
    this.bandNode.active = scopes.length > 0
    if (scopes.length === 0) {
      return
    }
    for (const chip of this.bandChips) {
      const row = scopes.find(scope => scope.scope === chip.scope)
      chip.node.active = row !== undefined
      if (row === undefined) {
        continue
      }
      const selected = view.rallyScope === row.scope
      chip.label.string = row.label
      chip.label.color = selected ? COLOR_MASK : COLOR_TEXT
      chip.paint(selected ? COLOR_GOLD : COLOR_ROW)
    }
    this.bandFields = numbers.map(row => row.field)
    for (let index = 0; index < this.bandGroups.length; index++) {
      const group = this.bandGroups[index]!
      const row = numbers[index]
      const shown = row !== undefined
      group.value.node.active = shown
      group.minus.active = shown && row.value > row.min
      group.plus.active = shown && row.value < row.max
      if (row !== undefined) {
        group.value.string = row.text
      }
    }
  }

  /** 加减一档：把这一格当前管的是哪个字段交给编排层，表现层不认字段名以外的规则。 */
  private tapNumber(index: number, direction: number): void {
    const field = this.bandFields[index]
    if (field !== undefined) {
      this.onAdjustNumber?.(field, direction)
    }
  }

  /** 那一条上的小键：比页脚的键窄，选中态要能重画，所以把画笔一起交回去。 */
  private bandButton(name: string, text: string, x: number, y: number, width: number,
                     onTap: () => void): { node: Node; label: Label; paint: (color: Color) => void } {
    const node = new Node(name)
    this.bandNode.addChild(node)
    node.setPosition(new Vec3(x, y, 0))
    node.addComponent(UITransform).setContentSize(new Size(width, 30))
    const graphics = node.addComponent(Graphics)
    const label = this.childLabel(node, 0, 0, 16, COLOR_TEXT)
    // 必须显式给字：Label 组件的默认串是引擎写的 "label"，不给就会印在玩家屏幕上
    label.string = text
    const paint = (color: Color): void => {
      graphics.clear()
      graphics.fillColor = color
      graphics.roundRect(-width / 2, -15, width, 30, 5)
      graphics.fill()
    }
    paint(COLOR_PANEL)
    node.on('touch-end', (_event: EventTouch) => onTap(), this)
    return { node, label, paint }
  }

  private createRow(index: number): { node: Node; name: Label; count: Label; plus: Node; minus: Node } {
    const node = new Node(`composeRow${index}`)
    this.node.addChild(node)
    const y = PANEL_HEIGHT / 2 - 92 - index * (ROW_HEIGHT + 4)
    node.setPosition(new Vec3(0, y, 0))
    node.addComponent(UITransform).setContentSize(new Size(ROW_WIDTH, ROW_HEIGHT))
    // Graphics从行上沿往下画44；真实自身框与命中区也用上锚，不能向上多占半行。
    node.getComponent(UITransform)!.setAnchorPoint(0.5, 1)
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_ROW
    graphics.roundRect(-ROW_WIDTH / 2, -ROW_HEIGHT, ROW_WIDTH, ROW_HEIGHT, 6)
    graphics.fill()

    const name = this.childLabel(node, ROW_NAME_X, -ROW_HEIGHT / 2, 17, COLOR_TEXT, 0)
    const count = this.childLabel(node, ROW_COUNT_X, -ROW_HEIGHT / 2, 17, COLOR_GOLD, 1)
    const minus = this.rowButton(node, ROW_MINUS_X, -ROW_HEIGHT / 2, '−', () => {
      const option = this.view?.compose.options[index]
      if (option !== undefined) {
        this.onPick?.(option.unitId, option.selected - STEP)
      }
    })
    const plus = this.rowButton(node, ROW_PLUS_X, -ROW_HEIGHT / 2, '＋', () => {
      const option = this.view?.compose.options[index]
      if (option !== undefined) {
        this.onPick?.(option.unitId, option.selected + STEP)
      }
    })
    return { node, name, count, plus, minus }
  }

  private addLabel(x: number, y: number, fontSize: number, color: Color): Label {
    return this.childLabel(this.node, x, y, fontSize, color)
  }

  private childLabel(parent: Node, x: number, y: number, fontSize: number, color: Color,
    anchorX = 0.5): Label {
    const node = new Node('label')
    parent.addChild(node)
    // 锚点必须跟着改：只挪 x 不设 anchorX，文字盒仍以节点为中心再推出去半个宽度
    node.addComponent(UITransform).setAnchorPoint(anchorX, 0.5)
    node.setPosition(new Vec3(x, y, 0))
    const label = applySystemUiFont(node.addComponent(Label))
    label.color = color
    label.fontSize = fontSize
    label.lineHeight = fontSize + 6
    label.horizontalAlign = anchorX === 0 ? Label.HorizontalAlign.LEFT
      : anchorX === 1 ? Label.HorizontalAlign.RIGHT : Label.HorizontalAlign.CENTER
    return label
  }

  private rowButton(parent: Node, x: number, y: number, text: string, onTap: () => void): Node {
    const node = new Node(`row-${text}`)
    parent.addChild(node)
    node.setPosition(new Vec3(x, y, 0))
    node.addComponent(UITransform).setContentSize(new Size(38, 30))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = COLOR_PANEL
    graphics.roundRect(-19, -15, 38, 30, 5)
    graphics.fill()
    const label = this.childLabel(node, 0, 0, 18, COLOR_TEXT)
    label.string = text
    node.on('touch-end', (_event: EventTouch) => onTap(), this)
    return node
  }

  private createButton(name: string, text: string, x: number, y: number, width: number,
    background: Color,
    foreground: Color, onTap: () => void, touchEvent: 'touch-start' | 'touch-end' = 'touch-start'): { node: Node; label: Label } {
    const node = new Node(name)
    this.node.addChild(node)
    node.setPosition(new Vec3(x, y, 0))
    node.addComponent(UITransform).setContentSize(new Size(width, 40))
    const graphics = node.addComponent(Graphics)
    graphics.fillColor = background
    graphics.roundRect(-width / 2, -20, width, 40, 8)
    graphics.fill()
    const label = this.childLabel(node, 0, 0, 19, foreground)
    label.string = text
    node.on(touchEvent, (_event: EventTouch) => onTap(), this)
    return { node, label }
  }
}
