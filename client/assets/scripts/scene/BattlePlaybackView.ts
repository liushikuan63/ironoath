/**
 * 职责：战斗回放场景 —— 播放服务端下发的战报快照，提供 1x / 2x / 跳过（B05 §三）。
 * 依赖：cc（渲染）、game/battle/BattlePlayback（时间轴）、scene/NodePool（飘字池化）。
 *
 * <p><b>本场景一行战斗数值都不算</b>（B05 头号禁止项：不要在客户端实现 simulate()）。
 * 客户端算一遍就必然与服务端分叉，而分叉的表现是「我看到的战报和别人的不一样」——
 * 那是不可能靠测试发现的 bug。所以这里只做三件事：按 BattlePlayback 给的时间轴推进、
 * 把 RoundView 里已经算好的数字搬到屏幕上、播完进结算。
 *
 * <p><b>渲染单位是「兵种堆叠」而不是单个士兵</b>：协议下发的 UnitStack 本来就按兵种聚合，
 * 10 万兵力也只有 4 个堆叠。B05 §三 要求「每排最多渲染 12 个单位，超出用 ×N 图标聚合」，
 * 本场景每排只画 1 个色块 + 一个 ×N 文本，天然满足；这是低端机保 60 帧的关键，
 * 绝不要试图把堆叠展开成单个单位。
 *
 * <p><b>跳过不是「把倍速调到很大」</b>：那会让所有回合的动效同时启动，
 * 而 B05 明写每回合必须顺序播放。跳过直接进结算，由 BattlePlayback.skip() 表达。
 *
 * <p><b>必须在 Cocos 编辑器里补的部分</b>：.scene 资产与节点层级、正式美术（兵种图标、
 * 技能特效、飘字动画曲线）。本文件用 Graphics 色块占位，与 MainCity / WorldMap 同一套做法 ——
 * 换美术时只需替换绘制部分，时间轴推进与快照搬运逻辑不用动。
 */

import { _decorator, Color, Component, Graphics, Label, Node, UITransform, Vec3, view } from 'cc'
import { BattlePlayback } from '../game/battle/BattlePlayback'
import type { PlaybackOptions, PlaybackStep } from '../game/battle/BattlePlayback'
import type { BattleResultView, RoundView, SkillTriggerView, UnitStack, UnitType } from '../net/generated/BattleProtocol'
import { NodePool } from './NodePool'
import { applySystemUiFont } from './UiFont'
import { viewportSafeInsets } from './ViewportSafeArea'
import { TEXT_ACCENT, TEXT_PRIMARY, TITLE_FONT_SIZE } from '../game/ui/UiTokens'
import { resourceName } from '../game/ui/ResourceNames'
import { mechanicText } from '../game/stage/StagePanel'

const { ccclass } = _decorator

/** 配色沿用 B00「铜金 + 暗红」的题材调性。美术方向常量，不是游戏数值。 */
const COLOR_BACKGROUND = new Color(18, 15, 13, 255)
const COLOR_PANEL = new Color(38, 31, 26, 255)
const COLOR_ATTACKER = new Color(139, 26, 26, 255)
const COLOR_DEFENDER = new Color(74, 88, 104, 255)
const COLOR_COPPER_GOLD = new Color(184, 134, 11, 255)
const COLOR_TEXT = new Color(...TEXT_PRIMARY)
const COLOR_TEXT_DIM = new Color(150, 140, 124, 255)
const COLOR_LOSS = new Color(200, 60, 40, 255)
const COLOR_SKILL = new Color(196, 168, 92, 255)
const COLOR_WARNING = new Color(244, 181, 135, 255)

/** 对应 BattleSimulator.rowOf 的标准编队。前、中排各占一行，后排分左右两格。 */
const UNIT_ORDER: readonly UnitType[] = ['INFANTRY', 'CAVALRY', 'ARCHER', 'SIEGE']
const UNIT_LABEL: Readonly<Record<UnitType, string>> = {
  INFANTRY: '步兵', CAVALRY: '骑兵', ARCHER: '弓手', SIEGE: '攻城',
}

const REAR_OFFSET = 60
const FLOAT_TEXT_RISE = 18
const HUD_BUTTON_WIDTH = 96
const HUD_BUTTON_HEIGHT = 44
const HUD_BUTTON_GAP = 12

/** 飘字上升动画的时长（毫秒）。特效时长，不是游戏数值。 */
const FLOAT_TEXT_MS = 700

/**
 * 职责：战报回放这一屏 —— 按段推进、切换倍速、跳到结尾。
 * 依赖：回放数据由 AppRoot 推来；**倍速与段时长随战报一起下发**（字段先到才谈得上用），
 * 这层不自己算节奏。
 */

@ccclass('BattlePlaybackView')
export class BattlePlaybackView extends Component {
  private playback: BattlePlayback | null = null
  private result: BattleResultView | null = null
  private timeline: readonly PlaybackStep[] = []
  private stepIndex = 0
  private elapsedMs = 0
  private finished = false
  /** onLoad 之前就可能被 attach（组件由代码挂上去时），先存着 */
  private pending: { result: BattleResultView; options: PlaybackOptions } | null = null

  private floatPool: NodePool | null = null
  /** 在飞的飘字。y 自己存着：cc 类型桩里 Node 只有 setPosition，没有 position 取值器 */
  private readonly floaters: Array<{ node: Node; age: number; x: number; y: number }> = []

  private titleLabel: Label | null = null
  private roundLabel: Label | null = null
  private attritionLabel: Label | null = null
  private skillLabel: Label | null = null
  private settlementLabel: Label | null = null
  private settlementWarning: Label | null = null
  private speedLabel: Label | null = null
  private readonly playButtons: Node[] = []
  private reviewButtons: { prev: Node; toggle: Node; next: Node } | null = null
  private reviewIndex = -1
  private viewWidth = 0
  private viewHeight = 0
  private top = 0
  private controlsY = 0
  private centerY = 0
  private compact = false
  private columnX = 0
  private readonly stackLabels = new Map<string, Label>()
  private readonly stackBlocks = new Map<string, Graphics>()

  override onLoad(): void {
    this.floatPool = new NodePool(this.node, () => this.createFloater(), 8)
    this.buildBackground()
    this.buildColumns()
    this.buildCenterInfo()
    this.buildControls()
    this.layout()
    if (this.pending !== null) {
      const pending = this.pending
      this.pending = null
      this.attach(pending.result, pending.options)
    }
  }

  override onDestroy(): void {
    this.clearFloaters()
    // 池必须显式销毁：飘字节点是运行时创建的，场景切换后不清就会一直挂在内存里
    this.floatPool?.destroy()
    this.floatPool = null
    this.floaters.length = 0
    this.stackLabels.clear()
    this.stackBlocks.clear()
  }

  /**
   * 装载一份战报并开始播放。
   *
   * @param result  服务端下发的 BattleResultView。<b>客户端不得自己合成它</b>
   * @param options 播放时长参数。来源 global.BATTLE_ROUND_DISPLAY_MS 等，由调用方注入
   */
  attach(result: BattleResultView, options: PlaybackOptions): void {
    if (this.floatPool === null) {
      this.pending = { result, options }
      return
    }
    this.playback = new BattlePlayback(result, options)
    this.result = result
    this.stepIndex = 0
    this.elapsedMs = 0
    this.finished = false
    this.timeline = this.playback.buildTimeline()
    if (this.settlementLabel !== null) {
      this.settlementLabel.node.active = false
    }
    this.clearFloaters()
    this.reviewIndex = -1
    this.showControls()
    this.refreshSpeedLabel()
    this.renderOpening(result)
  }

  override update(deltaTime: number): void {
    this.layout()
    const playback = this.playback
    if (playback === null || this.finished) {
      this.tickFloaters(deltaTime)
      return
    }
    // 游标始终指向屏上正在显示的步骤。等它的时长耗尽，再绘制下一步。
    this.elapsedMs += deltaTime * 1000
    const step = this.timeline[this.stepIndex]
    if (step && this.elapsedMs >= step.durationMs) {
      this.elapsedMs -= step.durationMs
      this.stepIndex++
      const next = this.timeline[this.stepIndex]
      if (next) this.applyStep(next)
      else this.finish()
    }
    this.tickFloaters(deltaTime)
  }

  // ---------- 控制 ----------

  /** 切到下一档倍速。档位来自配置（global.BATTLE_PLAYBACK_SPEEDS），不在这里写死。 */
  cycleSpeed(): void {
    const playback = this.playback
    if (playback === null) {
      return
    }
    // 档位取这份战报实际下发的允许集合：写死一份就是「改表只改一半」——
    // 服务器认了新档位而界面切不过去，玩家看到的倍速选项与表不一致。
    const allowed = playback.allowedSpeeds
    const index = allowed.indexOf(playback.currentSpeed)
    const next = allowed[(index + 1) % allowed.length] ?? 1
    const duration = this.timeline[this.stepIndex]?.durationMs ?? 0
    playback.setSpeed(next)
    this.timeline = playback.buildTimeline()
    const newDuration = this.timeline[this.stepIndex]?.durationMs ?? 0
    this.elapsedMs = duration > 0 ? this.elapsedMs * newDuration / duration : 0
    this.refreshSpeedLabel()
  }

  /** 跳过：直接进结算（不是把倍速调大，理由见文件头）。 */
  skipToEnd(): void {
    const playback = this.playback
    if (playback === null) {
      return
    }
    playback.skip()
    this.timeline = playback.buildTimeline()
    this.stepIndex = 0
    this.elapsedMs = 0
    this.finish()
  }

  // ---------- 搭建 ----------

  /** 只重排已有节点，保留播放进度、倍速、明细页和按钮监听。 */
  private layout(): void {
    const { width, height } = view.getVisibleSize()
    const safe = viewportSafeInsets(width, height)
    const top = height / 2 - safe.top
    const controlsY = -height / 2 + safe.bottom + 96
    const columnX = Math.min(350, width / 2 - Math.max(safe.left, safe.right) - 124)
    if (width === this.viewWidth && height === this.viewHeight && top === this.top
        && controlsY === this.controlsY && columnX === this.columnX) return
    this.viewWidth = width
    this.viewHeight = height
    this.top = top
    this.controlsY = controlsY
    this.columnX = columnX
    const available = top - 60 - (controlsY + 32)
    this.compact = available < 160
    this.centerY = controlsY + 32 + available / 2
    this.node.getComponent(UITransform)?.setContentSize(width, height)
    const bg = this.node.getChildByName('Background')
    bg?.getComponent(UITransform)?.setContentSize(width, height)
    const graphics = bg?.getComponent(Graphics)
    if (graphics) {
      graphics.clear()
      graphics.fillColor = COLOR_BACKGROUND
      graphics.rect(-width / 2, -height / 2, width, height)
      graphics.fill()
    }
    // 两翼可用到导航栏上沿，只有中间列需要给播放按钮留位。
    const firstRow = top - 64
    const lastRow = controlsY - 12
    const spacing = this.compact ? (firstRow - lastRow) / 3 : Math.min(64, available / 4)
    const headerY = this.compact ? firstRow : this.centerY + 1.5 * spacing
    for (const side of ['attacker', 'defender'] as const) {
      const center = side === 'attacker' ? -columnX : columnX
      this.node.getChildByName(side + '_header')?.setPosition(new Vec3(center, headerY))
      UNIT_ORDER.forEach((type, index) => {
        const x = center + (type === 'ARCHER' ? -REAR_OFFSET : type === 'SIEGE' ? REAR_OFFSET : 0)
        const pos = new Vec3(x, headerY - (1 + Math.min(index, 2)) * spacing)
        this.stackBlocks.get(side + ':' + type)?.node.setPosition(pos)
        this.stackLabels.get(side + ':' + type)?.node.setPosition(pos)
      })
    }
    this.layoutCenter()
    const review = this.reviewButtons
    if (review) {
      for (const node of [...this.playButtons, review.prev, review.next]) {
        node.setPosition(new Vec3(node.position.x, controlsY))
      }
    }
    this.clearFloaters()
  }

  private layoutCenter(): void {
    // 矮屏并排显示回合和事件。技能与减员分步出现，可以共用同一块区域。
    const width = 2 * (this.columnX - 128)
    const roundWidth = 112
    const offset = this.compact ? (roundWidth + 8) / 2 : 0
    const roundX = this.compact ? (roundWidth - width) / 2 : 0
    this.roundLabel?.node.setPosition(new Vec3(roundX, this.centerY + (this.compact ? 0 : 54)))
    this.roundLabel?.node.getComponent(UITransform)?.setContentSize(roundWidth, 32)
    this.attritionLabel?.node.setPosition(new Vec3(offset, this.centerY + (this.compact ? 0 : 8)))
    this.skillLabel?.node.setPosition(new Vec3(offset, this.centerY - (this.compact ? 0 : 40)))
    for (const label of [this.skillLabel, this.attritionLabel]) {
      label?.node.getComponent(UITransform)?.setContentSize(width - 2 * offset, 48)
    }
    this.layoutSettlement()
    this.showControls()
  }

  private buildBackground(): void {
    const node = new Node('Background')
    node.layer = this.node.layer
    this.node.addChild(node)
    node.addComponent(UITransform)
    node.addComponent(Graphics)
  }

  /** 同一批节点贯穿开场、回放、明细和结算。 */
  private buildColumns(): void {
    for (const side of ['attacker', 'defender'] as const) {
      this.createLabel(side + '_header', side === 'attacker' ? '攻方' : '守方', 0, 0, COLOR_COPPER_GOLD, 20)
      UNIT_ORDER.forEach((type, index) => {
        const block = new Node(side + '_' + type + '_block')
        block.layer = this.node.layer
        this.node.addChild(block)
        block.addComponent(UITransform)
        this.stackBlocks.set(side + ':' + type, block.addComponent(Graphics))
        const label = this.createLabel(side + '_' + type + '_label', '', 0, 0, COLOR_TEXT, 17)
        label.node.getComponent(UITransform)?.setContentSize(index >= 2 ? 108 : 152, 27)
        label.enableWrapText = false
        label.overflow = Label.Overflow.SHRINK
        this.stackLabels.set(side + ':' + type, label)
      })
    }
  }

  /** 医院警示只在本场确有溢出时占位，回合明细使用完整的中栏。 */
  private layoutSettlement(): void {
    const width = 2 * (this.columnX - 128)
    // 矮屏借用顶部标题行。胜负与明细入口并排，正文和警示仍在按钮上方。
    const extra = this.compact ? 52 : 0
    const center = this.centerY + extra / 2
    const height = Math.min(204, this.top - 60 + extra - (this.controlsY + 32))
    const warning = this.settlementWarning
    const inset = warning?.node.active ? 34 : 0
    if (this.settlementLabel) {
      // 七行明细在 240 高的屏幕上只有 104 的空间，先收紧行距再按内容缩字。
      this.settlementLabel.lineHeight = this.compact ? 20 : 26
      this.settlementLabel.node.setPosition(new Vec3(0, center + inset / 2))
    }
    this.settlementLabel?.node.getComponent(UITransform)?.setContentSize(width, height - inset)
    warning?.node.setPosition(new Vec3(0, center - height / 2 + 15))
    warning?.node.getComponent(UITransform)?.setContentSize(width, 30)
  }

  private buildCenterInfo(): void {
    this.titleLabel = this.createLabel('Title', '', 0, 0, new Color(...TEXT_ACCENT), TITLE_FONT_SIZE)
    this.titleLabel.enableWrapText = false
    this.titleLabel.overflow = Label.Overflow.SHRINK
    this.roundLabel = this.createLabel('Round', '', 0, 0, COLOR_TEXT, 22)
    this.roundLabel.enableWrapText = false
    this.roundLabel.overflow = Label.Overflow.SHRINK
    this.attritionLabel = this.createLabel('Attrition', '', 0, 0, COLOR_TEXT, 16)
    this.skillLabel = this.createLabel('Skill', '', 0, 0, COLOR_SKILL, 16)
    this.settlementLabel = this.createLabel('Settlement', '', 0, 0, COLOR_TEXT, 17)
    this.settlementLabel.node.active = false
    this.settlementWarning = this.createLabel('SettlementWarning', '', 0, 0, COLOR_WARNING, 16)
    this.settlementWarning.node.active = false
    for (const label of [this.skillLabel, this.attritionLabel, this.settlementLabel, this.settlementWarning]) {
      label.overflow = Label.Overflow.SHRINK
      label.enableWrapText = true
    }
  }

  private buildControls(): void {
    const make = (name: string, caption: string, index: number, onTap: () => void): Node => {
      const node = new Node(name)
      node.layer = this.node.layer
      this.node.addChild(node)
      node.setPosition(new Vec3(index * (HUD_BUTTON_WIDTH + HUD_BUTTON_GAP), 0, 0))
      node.addComponent(UITransform).setContentSize(HUD_BUTTON_WIDTH, HUD_BUTTON_HEIGHT)
      const graphics = node.addComponent(Graphics)
      graphics.fillColor = COLOR_PANEL
      graphics.strokeColor = COLOR_COPPER_GOLD
      graphics.lineWidth = 2
      graphics.roundRect(-HUD_BUTTON_WIDTH / 2, -HUD_BUTTON_HEIGHT / 2, HUD_BUTTON_WIDTH, HUD_BUTTON_HEIGHT, 6)
      graphics.fill()
      graphics.stroke()
      node.on('touch-start', onTap, this)
      const label = this.createLabel(name.replace('Button', 'Caption'), caption, 0, 0, COLOR_TEXT, 17, node)
      if (name === 'SpeedButton') this.speedLabel = label
      return node
    }
    this.playButtons.push(make('SpeedButton', '', -0.5, () => this.cycleSpeed()),
      make('SkipButton', '跳过', 0.5, () => this.skipToEnd()))
    this.reviewButtons = {
      prev: make('PrevRoundButton', '上一回合', -1, () => this.reviewRound(this.reviewIndex - 1)),
      toggle: make('RoundDetailButton', '回合明细', 0, () => this.reviewRound(this.reviewIndex < 0 ? 0 : -1)),
      next: make('NextRoundButton', '下一回合', 1, () => this.reviewRound(this.reviewIndex + 1)),
    }
    this.showControls()
  }

  private showControls(): void {
    for (const node of this.playButtons) node.active = !this.finished
    if (this.reviewButtons === null) return
    const { prev, toggle, next } = this.reviewButtons
    const count = this.result?.rounds.length ?? 0
    prev.active = this.finished && this.reviewIndex > 0
    next.active = this.finished && this.reviewIndex >= 0 && this.reviewIndex + 1 < count
    toggle.active = this.finished && count > 0
    const inline = this.compact && this.finished && this.reviewIndex < 0
    const width = 2 * (this.columnX - 128)
    const reserved = inline && toggle.active ? HUD_BUTTON_WIDTH + HUD_BUTTON_GAP : 0
    toggle.setPosition(new Vec3(inline ? (width - HUD_BUTTON_WIDTH) / 2 : 0, this.controlsY))
    if (this.titleLabel) {
      const title = this.titleLabel.node
      title.active = !this.compact || !this.finished || inline
      title.setPosition(new Vec3(-reserved / 2, inline ? this.controlsY : this.top - 32))
      title.getComponent(UITransform)?.setContentSize(width - reserved, HUD_BUTTON_HEIGHT)
    }
    const label = toggle.getChildByName('RoundDetailCaption')?.getComponent(Label)
    if (label) label.string = this.reviewIndex < 0 ? '回合明细' : '返回结算'
  }

  private createFloater(): Node {
    const node = new Node('Floater')
    node.layer = this.node.layer
    node.addComponent(UITransform)
    node.addComponent(Graphics)
    const caption = new Node('Caption')
    caption.layer = node.layer
    node.addChild(caption)
    caption.addComponent(UITransform)
    const label = applySystemUiFont(caption.addComponent(Label))
    label.fontSize = 20
    label.lineHeight = 26
    label.color = COLOR_LOSS
    label.horizontalAlign = Label.HorizontalAlign.CENTER
    label.verticalAlign = Label.VerticalAlign.CENTER
    return node
  }

  private createLabel(name: string, text: string, x: number, y: number, color: Color, fontSize: number, parent = this.node): Label {
    const node = new Node(name)
    node.layer = this.node.layer
    parent.addChild(node)
    node.addComponent(UITransform)
    node.setPosition(new Vec3(x, y, 0))
    const label = applySystemUiFont(node.addComponent(Label))
    label.string = text
    label.color = color
    label.fontSize = fontSize
    label.lineHeight = fontSize + 6
    label.horizontalAlign = Label.HorizontalAlign.CENTER
    label.verticalAlign = Label.VerticalAlign.CENTER
    return label
  }

  // ---------- 播放 ----------

  private setHeading(result: BattleResultView, title: string, warning = ''): void {
    if (this.titleLabel) {
      this.titleLabel.string = `${title} · ${battleTypeText(result.battleType)} · 共 ${result.totalRounds} 回合`
    }
    if (this.settlementWarning) {
      this.settlementWarning.string = warning
      this.settlementWarning.node.active = warning.length > 0
    }
    this.layoutSettlement()
  }

  private renderOpening(result: BattleResultView): void {
    this.setHeading(result, '战斗回放')
    // 首份快照已经发生减员和治疗。开场只展示阵位，不能从总损失反推各兵种人数。
    this.renderStacks('attacker')
    this.renderStacks('defender')
    if (this.roundLabel !== null) {
      this.roundLabel.string = ''
    }
    if (this.skillLabel !== null) {
      this.skillLabel.string = ''
    }
    if (this.attritionLabel !== null) {
      this.attritionLabel.string = '双方布阵'
    }
  }

  private applyStep(step: PlaybackStep): void {
    switch (step.kind) {
      case 'opening':
        return
      case 'skill':
        if (step.trigger) this.renderSkillStep(step.round, step.trigger)
        return
      case 'round':
        if (step.snapshot !== undefined) {
          this.renderRound(step.snapshot)
        }
        return
      case 'settlement':
        this.finish()
        return
    }
  }

  private renderRound(round: RoundView): void {
    this.clearFloaters()
    if (this.roundLabel) this.roundLabel.string = `第 ${round.round} 回合`
    if (this.attritionLabel) {
      this.attritionLabel.string = roundPower(round) + '\n'
        + `减员系数 ${formatFixed(round.attritionFixed)}`
    }
    if (this.skillLabel) this.skillLabel.string = ''
    this.renderStacks('attacker', round.attackerUnits)
    this.renderStacks('defender', round.defenderUnits)
    this.spawnFloater(-this.columnX / 2, `攻方 −${round.attackerLoss}`)
    this.spawnFloater(this.columnX / 2, `守方 −${round.defenderLoss}`)
  }

  private renderSkillStep(round: number, trigger: SkillTriggerView): void {
    this.clearFloaters()
    if (this.roundLabel) this.roundLabel.string = `第 ${round} 回合`
    if (this.attritionLabel) this.attritionLabel.string = ''
    if (this.skillLabel) this.skillLabel.string = skillText(trigger)
  }

  /** 只取原快照。翻页不推进时间轴，也不重新触发飘字或服务端战斗。 */
  private reviewRound(index: number): void {
    const result = this.result
    const label = this.settlementLabel
    if (!result || !label || !this.finished) return
    const round = result.rounds[index]
    if (index === -1) {
      this.renderSettlement(result)
    } else if (round) {
      this.setHeading(result, '回合明细')
      this.renderStacks('attacker', round.attackerUnits)
      this.renderStacks('defender', round.defenderUnits)
      label.string = [
        `第 ${round.round} 回合 · 回合末兵力`,
        `攻方损失 ${round.attackerLoss} · 守方损失 ${round.defenderLoss}`,
        roundPower(round),
        `减员系数 ${formatFixed(round.attritionFixed)}`,
        ...round.skills.map(skillText),
      ].join('\n')
    } else {
      return
    }
    this.reviewIndex = index
    this.showControls()
  }

  private renderStacks(side: 'attacker' | 'defender', stacks?: readonly UnitStack[]): void {
    const byType = new Map<UnitType, number>()
    for (const stack of stacks ?? []) {
      byType.set(stack.unitType, stack.count)
    }
    for (const type of UNIT_ORDER) {
      const count = byType.get(type) ?? 0
      const label = this.stackLabels.get(`${side}:${type}`)
      if (label !== undefined) {
        const amount = count === 0 ? ' —' : ' ×' + count
        label.string = UNIT_LABEL[type] + (stacks ? amount : '')
        label.color = count === 0 ? COLOR_TEXT_DIM : COLOR_TEXT
      }
      const graphics = this.stackBlocks.get(`${side}:${type}`)
      if (graphics !== undefined) {
        const width = type === 'ARCHER' || type === 'SIEGE' ? 112 : 156
        graphics.clear()
        graphics.fillColor = count === 0 ? COLOR_PANEL : (side === 'attacker' ? COLOR_ATTACKER : COLOR_DEFENDER)
        graphics.roundRect(-width / 2, -14, width, 28, 6)
        graphics.fill()
      }
    }
  }

  private finish(): void {
    if (this.finished) {
      return
    }
    this.finished = true
    const result = this.result
    if (result === null) {
      return
    }
    this.clearFloaters()
    if (this.roundLabel) this.roundLabel.string = ''
    if (this.attritionLabel) this.attritionLabel.string = ''
    if (this.skillLabel) this.skillLabel.string = ''
    this.renderSettlement(result)
    this.showControls()
  }

  private renderSettlement(result: BattleResultView): void {
    if (!this.playback || !this.settlementLabel) return
    // 零回合、跳过和自然收尾统一使用服务端最终幸存名单。
    this.renderStacks('attacker', result.attackerSurvivors)
    this.renderStacks('defender', result.defenderSurvivors)
    const overflow = this.playback.overflowDead()
    const warning = overflow.total > 0 ? `医院容量不足，双方共 ${overflow.total} 名伤兵未能救治而死` : ''
    this.setHeading(result, winnerText(result.winner), warning)
    const lines: string[] = [
      `攻方 阵亡 ${result.attackerDead} / 伤兵 ${result.attackerWounded}`
        + ` / 医院溢出死 ${result.attackerOverflowDead}`,
      `守方 阵亡 ${result.defenderDead} / 伤兵 ${result.defenderWounded}`
        + ` / 医院溢出死 ${result.defenderOverflowDead}`,
    ]
    if (result.loot.length > 0) {
      const loot = result.loot.map((entry) => `${resourceName(entry.resourceType)} ${entry.amount}`).join(' · ')
      lines.push(`掠夺 ${loot}（负重上限 ${result.lootCapacity}）`)
    }
    lines.push(`存活 攻方 ${totalOf(result.attackerSurvivors)} / 守方 ${totalOf(result.defenderSurvivors)}`)
    this.settlementLabel.string = lines.join('\n')
    this.settlementLabel.node.active = true
  }

  private clearFloaters(): void {
    for (const floater of this.floaters) this.floatPool?.release(floater.node)
    this.floaters.length = 0
  }

  private spawnFloater(x: number, text: string): void {
    const pool = this.floatPool
    if (pool === null) {
      return
    }
    const node = pool.acquire()
    // 矮屏在两个按钮外侧飘字，避免上升路径盖住减员信息。
    const y = this.compact ? this.controlsY - 10 : this.centerY - 62
    node.setPosition(new Vec3(x, y, 0))
    const label = node.getChildByName('Caption')?.getComponent(Label)
    if (label !== undefined && label !== null) {
      label.string = text
    }
    this.floaters.push({ node, age: 0, x, y })
  }

  /** 飘字上升，到时长后归还池子（B07 §4：飘字必须池化）。 */
  private tickFloaters(deltaTime: number): void {
    const pool = this.floatPool
    if (pool === null || this.floaters.length === 0) {
      return
    }
    const step = deltaTime * 1000
    for (const floater of [...this.floaters]) {
      floater.age += step
      floater.y += FLOAT_TEXT_RISE * (step / FLOAT_TEXT_MS)
      floater.node.setPosition(new Vec3(floater.x, floater.y, 0))
      if (floater.age >= FLOAT_TEXT_MS) {
        pool.release(floater.node)
        const index = this.floaters.indexOf(floater)
        if (index >= 0) {
          this.floaters.splice(index, 1)
        }
      }
    }
  }

  private refreshSpeedLabel(): void {
    if (this.speedLabel !== null && this.playback !== null) {
      this.speedLabel.string = `${this.playback.currentSpeed}x`
    }
  }
}

function roundPower(round: RoundView): string {
  return '攻方总攻 ' + formatFixed(round.attackerAttack) + ' · 守方总防 ' + formatFixed(round.defenderDefense)
}

function skillText(trigger: SkillTriggerView): string {
  const side = trigger.side === 'ATTACKER' ? '攻方' : '守方'
  const name = trigger.skillName?.trim()
  if (trigger.side === 'DEFENDER' && trigger.heroId === 'boss') {
    const mechanic = bossMechanic(trigger.skillId)
    if (mechanic) {
      // 仅旧服用机制 ID 回填名称时，增援和反击的值才是整人数。空名仍按协议读定点数。
      const legacy = name === trigger.skillId
      const title = side + ' ' + (name && !legacy ? 'BOSS 机制：' + name : mechanicText(mechanic))
      if (trigger.valueFixed === null) return title
      if (mechanic === 'SHIELD_PHASE') return title + ' 防御 +' + formatFixed(trigger.valueFixed)
      const count = legacy ? trigger.valueFixed : formatFixed(trigger.valueFixed)
      return title + ' ' + count + ' 人'
    }
  }
  const value = trigger.valueFixed === null ? '' : ' ' + formatFixed(trigger.valueFixed)
  // 历史技能从配置移除后，服务端用原 ID 回填名称。
  const displayName = name && name !== trigger.skillId ? name : '未知技能'
  return `${side} 触发 ${displayName}${value}`
}

function bossMechanic(skillId: string) {
  switch (skillId) {
    case 'boss_reinforcement': return 'REINFORCEMENT'
    case 'boss_shield_phase': return 'SHIELD_PHASE'
    case 'boss_counter_strike': return 'COUNTER_STRIKE'
    default: return null
  }
}

function totalOf(stacks: readonly UnitStack[]): number {
  let total = 0
  for (const stack of stacks) {
    total += stack.count
  }
  return total
}

function battleTypeText(type: BattleResultView['battleType']): string {
  switch (type) {
    case 'PVE': return '讨伐野怪'
    case 'PVP_SOLO': return '单人攻城'
    case 'PVP_RALLY': return '集结攻城'
    case 'SIEGE': return '要塞战'
    default: return '战斗'
  }
}

function winnerText(winner: BattleResultView['winner']): string {
  switch (winner) {
    case 'ATTACKER': return '攻方胜'
    case 'DEFENDER': return '守方胜'
    case 'DRAW': return '平局'
    default: return '战果未知'
  }
}

/**
 * 定点数（×10000）按下发精度格式化，保留非零的第三、四位。
 *
 * <p>全程整数运算，不还原成 double：用 double 会在 0.02 这种值上得到 0.019999…，
 * 而战报里公示的减员系数是玩家要拿去对表的数字，差一位就会被当成数值造假。
 * 整数不带小数点，有小数时显示两位或四位，保留前导零。
 */
function formatFixed(value: number): string {
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  const whole = Math.floor(abs / 10000)
  const fraction = abs % 10000
  if (fraction === 0) {
    return `${sign}${whole}`
  }
  const twoDigits = Math.floor(fraction / 100)
  const rest = fraction % 100
  const text = rest === 0
    ? `${whole}.${String(twoDigits).padStart(2, '0')}`
    : `${whole}.${String(twoDigits).padStart(2, '0')}${String(Math.floor(rest / 10))}${rest % 10}`
  return `${sign}${text}`
}
