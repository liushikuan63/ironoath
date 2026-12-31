/** Executes real scene/event methods. Stubs do not prove native drawing or touch. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { CITY_GRID_FALLBACK_SIZE, buildCityGrid, buildCityPanel, cancelMessage } from '../assets/scripts/game/city/CityPanel'
import type { BuildingRow, CityGrid, CityPanelView as CityData } from '../assets/scripts/game/city/CityPanel'
import { buildBuildChoices } from '../assets/scripts/game/session/Choices'
import { GuideDriver } from '../assets/scripts/game/guide/GuideDriver'
import * as anchors from '../assets/scripts/game/city/CitySceneAnchors'
import type { CityHarvestLearningResp, CityListResp } from '../assets/scripts/net/generated/CityProtocol'
import type { GuideScriptResp, GuideStepView } from '../assets/scripts/net/generated/GuideProtocol'
import { PANEL_FRAME_BAND, buildingArtContains, buildingArtFootRatio } from '../assets/scripts/game/art/ArtFamilies'
import { guideBubbleLayout } from '../assets/scripts/game/ui/GuideLayout'
import { dialogLayout } from '../assets/scripts/game/ui/DialogLayout'

class Vec3 { constructor(public x = 0, public y = 0, public z = 0) {} }
class Size { constructor(public width: number, public height: number) {} }
class Vec2 { constructor(public x = 0, public y = 0) {} }
class UITransform {
  node!: Node
  width = 0; height = 0; anchorX = .5; anchorY = .5
  setContentSize(size: Size | number, height?: number): void { this.width = typeof size === 'number' ? size : size.width; this.height = typeof size === 'number' ? height! : size.height }
  setAnchorPoint(x: number, y: number): void { this.anchorX = x; this.anchorY = y }
  convertToWorldSpaceAR(point: Vec3): Vec3 { return transformedPoint(this.node, point, false) }
  convertToNodeSpaceAR(point: Vec3): Vec3 { return transformedPoint(this.node, point, true) }
}
class Label {
  static Overflow = { NONE: 0, SHRINK: 2, RESIZE_HEIGHT: 3 }; static HorizontalAlign = { CENTER: 1, LEFT: 0 }; static VerticalAlign = { CENTER: 1, TOP: 0 }
  node!: Node; string = ''; fontSize = 0; lineHeight = 40; color: unknown; enableWrapText = true
  overflow = 0; horizontalAlign = 0; verticalAlign = 0
  updateRenderData(): void {}
}
class Material {
  settings?: { effectName: string; states: { blendState: { targets: { blendSrc: number; blendDst: number }[] } } }
  destroyed = false
  initialize(options: NonNullable<Material['settings']>): void { this.settings = options }
  destroy(): void { this.destroyed = true }
}
class Graphics {
  static BlendState = { SRC_COLOR: 6, DST_COLOR: 7 }
  customMaterial: Material | null = null
  fillColor: unknown; strokeColor: unknown; lineWidth = 0
  readonly calls: Array<{ name: string; args: number[]; color?: Color }> = []
  clear(): void { this.calls.length = 0 }
  rect(...args: number[]): void { this.calls.push({ name: 'rect', args, color: this.fillColor as Color }) }
  roundRect(...args: number[]): void { this.calls.push({ name: 'roundRect', args }) }
  fill(): void { this.calls.push({ name: 'fill', args: [], color: this.fillColor as Color }) }
  stroke(): void { this.calls.push({ name: 'stroke', args: [] }) }
  ellipse(...args: number[]): void { this.calls.push({ name: 'ellipse', args }) }
  moveTo(...args: number[]): void { this.calls.push({ name: 'moveTo', args }) }
  lineTo(...args: number[]): void { this.calls.push({ name: 'lineTo', args }) }
  close(): void { this.calls.push({ name: 'close', args: [] }) }
  circle(...args: number[]): void { this.calls.push({ name: 'circle', args }) }
}
class LabelOutline { color: unknown; width = 0 }
class Sprite { color = new Color(255, 255, 255, 255) }
class Node {
  active = true; layer = 1; angle = 0; parent: Node | null = null; position = new Vec3(); scale = new Vec3(1, 1, 1); readonly children: Node[] = []
  private readonly components = new Map<unknown, unknown>(); private readonly events = new Map<string, (event?: unknown) => void>()
  constructor(readonly name: string) {}
  get activeInHierarchy(): boolean { return this.active && (this.parent?.activeInHierarchy ?? true) }
  addChild(node: Node): void { node.parent = this; this.children.push(node) }
  setPosition(value: Vec3 | number, y?: number, z?: number): void {
    this.position = typeof value === 'number' ? new Vec3(value, y, z) : value
  }
  setScale(value: Vec3 | number, y?: number, z?: number): void {
    this.scale = typeof value === 'number' ? new Vec3(value, y ?? value, z ?? value) : value
  }
  addComponent<T extends object>(type: new () => T): T { const value = new type(); Object.assign(value, { node: this }); this.components.set(type, value); return value }
  getComponent<T>(type: new () => T): T | null { return this.components.get(type) as T | undefined ?? null }
  getChildByName(name: string): Node | null { return this.children.find(node => node.name === name) ?? null }
  setSiblingIndex(index: number): void {
    if (this.parent === null) return
    const children = this.parent.children
    children.splice(children.indexOf(this), 1); children.splice(index, 0, this)
  }
  on(type: string, handler: (event?: unknown) => void): void { this.events.set(type, handler) }
  off(type: string): void { this.events.delete(type) }
  removeFromParent(): void {
    const parent = this.parent
    if (parent !== null) parent.children.splice(parent.children.indexOf(this), 1)
    this.parent = null
  }
  deferDestroy = false; destroyRequested = false
  destroy(): boolean {
    this.destroyRequested = true
    if (this.deferDestroy) return true
    this.children.slice().forEach(child => child.destroy())
    this.events.clear(); resizeObservers.delete(this); this.removeFromParent()
    this.active = false
    return true
  }
  hasEventListener(type: string): boolean { return this.events.has(type) }
  emit(type: string, event?: unknown): void { this.events.get(type)?.(event) }
}
function transformedPoint(node: Node, point: Vec3, inverse: boolean): Vec3 {
  const chain: Node[] = []
  for (let parent: Node | null = node; parent !== null; parent = parent.parent) chain.push(parent)
  let x = point.x, y = point.y, z = point.z
  const apply = (current: Node): void => {
    if (inverse) {
      x -= current.position.x; y -= current.position.y; z -= current.position.z
      const angle = -current.angle * Math.PI / 180
      const rx = x * Math.cos(angle) - y * Math.sin(angle), ry = x * Math.sin(angle) + y * Math.cos(angle)
      x = rx / current.scale.x; y = ry / current.scale.y; z /= current.scale.z
    } else {
      x *= current.scale.x; y *= current.scale.y; z *= current.scale.z
      const angle = current.angle * Math.PI / 180
      const rx = x * Math.cos(angle) - y * Math.sin(angle), ry = x * Math.sin(angle) + y * Math.cos(angle)
      x = rx + current.position.x; y = ry + current.position.y; z += current.position.z
    }
  }
  if (inverse) chain.reverse().forEach(apply)
  else chain.forEach(apply)
  return new Vec3(x, y, z)
}
const resizeObservers = new Map<Node, () => void>()
const dialogFits = new Map<Node, { body: readonly Node[]; footer: readonly Node[]; key: string; flow: boolean; layouts: number }>()
function dialogStubs(height: number): Record<string, unknown> {
  return {
    DIALOG_SCRIM: new Color(), dialogLayout,
    dialogContentRect: () => ({ x: -480, y: -height / 2, width: 960, height }),
    observeDialogSize: (node: Node, layout: () => void) => { resizeObservers.set(node, layout) },
    paintCompactDialogFrame: () => {},
    applyDialogButton: (node: Node, _enabled: boolean, width: number, h: number) => {
      node.getComponent(UITransform)!.setContentSize(width, h)
    },
    createDialogScroll: (parent: Node, name: string) => {
      const node = new Node(name), content = new Node('content')
      parent.addChild(node); node.addChild(content)
      node.addComponent(UITransform); content.addComponent(UITransform)
      return { node, content, scroll: { getScrollOffset: () => ({ x: 0, y: 0 }), scrollToOffset: () => {} } }
    },
    // This stub checks scene wiring and lifecycle, and does not claim real layout or drawing.
    // Shared dialog geometry is additionally checked by DialogLayout.test.ts.
    fitExistingDialog: (parent: Node, _card: Node, body: readonly Node[], footer: readonly Node[], key: string,
                        _width: number, _height: number, options: { flow?: boolean }) => {
      const fit = { body, footer, key, flow: options.flow === true, layouts: 0 }
      dialogFits.set(parent, fit)
      const layout = () => { fit.layouts++ }
      resizeObservers.set(parent, layout)
      return layout
    },
  }
}
class Component { node = new Node('city'); isValid = true }
class Color { constructor(public r = 0, public g = 0, public b = 0, public a = 0) {} }
class NodePool { destroy(): void {} }
class Picker {
  options: ReturnType<typeof buildBuildChoices> = []; active = false
  private pick: ((id: string) => void) | null = null; private closed: (() => void) | null = null
  show(options: ReturnType<typeof buildBuildChoices>, pick: (id: string) => void, closed: () => void): void { this.options = options; this.pick = pick; this.closed = closed; this.active = true }
  hide(): void { const closed = this.closed; this.closed = null; this.pick = null; this.active = false; closed?.() }
  choose(id: string): void { const pick = this.pick; this.hide(); pick?.(id) } // actual ChoiceOverlay also hides before picking
}
interface CityHarness {
  node: Node; card: Node; panel: CityData; resp: CityListResp; selectedId: string | null; buildMode: boolean
  contentWidth: number; contentHeight: number; safeInsets: { left: number; right: number; top: number; bottom: number }
  zoom: number; focusX: number; focusY: number; resourcesExpanded: boolean
  viewAdjusted: boolean; gridTiles: Array<{ node: Node; icon: Node; plate: anchors.ProjectedPlate }>
  buildPicker: Picker; selectionBar: Node; selectedTitle: Label; selectedStatus: Label
  queueDetails: { node: Node; labels: readonly Label[] } | null
  resourceTutor: Node | null
  onResourceTutorialVisibility: ((visible: boolean) => void) | null
  teardown(): void; onDisable(): void; onDestroy(): void
  defaultGuideLayout(): ReturnType<typeof guideBubbleLayout>
  onUpgrade: ((id: string, x?: number, y?: number) => void) | null
  onCollect: ((id: string | null) => void) | null
  onStamina: (() => void) | null
  attachHarvestLearning(resp: CityHarvestLearningResp): void
  attach(resp: CityListResp, offsetMs: number): void
  openResourceTutorial(): void; showBlocked(message: string): void
  buildActionBar(parent: Node): void; renderSelection(row: BuildingRow | null): void
  buildCard(): void; buildGrid(): void
  renderGrid(grid: CityGrid): void; render(): void; paintTile(): void; syncPreviews(): void
  mainCityFraming(footY: number, preferred: number, footX?: number): { size: number; stageY: number }
  layoutNameplates(mainX: number, mainY: number, stageY: number): void
  guideObstacleNodes(): readonly Node[]
}

interface TerrainCity extends CityHarness {
  stage: Node
  terrainWidth: number; terrainHeight: number
  sceneLayout: anchors.SceneLayout
  setup(width: number, height: number): void
  layoutCard(): void
  setFocus(x: number, y: number): void
  zoomTo(target: number): void
  update(): void
}
type PainterTile = CityHarness['gridTiles'][number] & {
  graphics: Graphics
  labelAnchor: Node
  nameplate: Node
  nameplateGraphics: Graphics
  levelLabel: Label
  nameLabel: Label
}
interface PainterCity extends Omit<CityHarness, 'gridTiles'> { gridTiles: PainterTile[] }
const repo = existsSync(path.resolve(process.cwd(), 'client/assets')) ? process.cwd() : path.resolve(process.cwd(), '..')
const scene = path.join(repo, 'client/assets/scripts/scene')
function exportsFor(file: string, values: Record<string, unknown>, transformSource: (source: string) => string = source => source): Record<string, unknown> {
  const source = transformSource(readFileSync(path.join(scene, file + '.ts'), 'utf8')), ast = ts.createSourceFile(file + '.ts', source, ts.ScriptTarget.ES2020, true)
  const stripped = ts.createPrinter().printFile(ts.factory.updateSourceFile(ast, ast.statements.filter(s => !ts.isImportDeclaration(s))))
  const code = ts.transpileModule(stripped, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true } }).outputText
  const exports: Record<string, unknown> = {}
  runInNewContext(code + (file === 'CityPanelView' ? '\nexports.buildingIconSize = buildingIconSize; exports.nameplateBaseScale = NAMEPLATE_BASE_SCALE;' : ''), { exports, _decorator: { ccclass: () => (klass: unknown) => klass }, Node, Component, Color, Vec2, Vec3, Size, UITransform, Label, LabelOutline, Graphics, Material, Sprite, NodePool, ...values })
  return exports
}
function response(): CityListResp {
  return { buildings: [{ id: 'bld_main_city', configId: 'main_city', name: '主城', level: 3, gridX: 3, gridY: 3, status: 'IDLE',
    finishAt: null, lastFinishedAt: null, remainingSeconds: null, progress: 0, startedAt: 0, totalSeconds: 0, helpCount: 0 }],
    buildOptions: [{ configId: 'barracks', name: '兵营', type: 'MILITARY', requireMainLevel: 2, requireBuilding: null, requireBuildingName: null }],
    queues: { used: 0, available: 2, max: 3 }, resources: {} as CityListResp['resources'],
    // 网格边长由服务端下发（city_rule.city_rule_grid_size）⇒ 夹具必须带它。
    gridSize: 6, serverNow: 1000 }
}
function setup(height = 443.6018957345971, themed = true, transformSource?: (source: string) => string,
               safeInsets = { left: 53.4597156398104, right: 53.4597156398104, top: 58.0473933649289, bottom: 23.8862559241706 }): { city: CityHarness; commands: string[]; view: { getVisibleSize(): { width: number; height: number } }; buildingSize(id: string, width: number, height: number): number } {
  const commands: string[] = [], view = { getVisibleSize: () => ({ width: 960, height }) }
  const font = exportsFor('UiFont', {})
  const applyCommandButton = (node: Node): boolean => { commands.push(node.name); return themed }
  const sceneExports = exportsFor('CityPanelView', { ...anchors, PANEL_FRAME_BAND, buildingArtFootRatio, CITY_GRID_FALLBACK_SIZE, buildCityGrid, buildCityPanel, buildBuildChoices, guideBubbleLayout, ...font, ...dialogStubs(height), view, sys: { now: () => 1000 }, applyCommandButton }, transformSource)
  const City = sceneExports['CityPanelView'] as new () => CityHarness
  const city = new City(); city.contentWidth = 960; city.contentHeight = height; city.card = city.node
  // R8 actual logical viewport/capsule/insets, rather than a zero-inset screen.
  city.safeInsets = safeInsets
  city.resp = response(); city.panel = buildCityPanel(city.resp, 0, 1000); city.selectedId = 'bld_main_city'; city.viewAdjusted = true
  // Asset painting is outside this event regression; real render/grid/selection are still invoked.
  city.paintTile = () => {}; city.syncPreviews = () => {}; city.layoutNameplates = () => {}
  city.gridTiles = anchors.projectSceneLayout(960, height, 0).plates.map(plate => {
    const node = new Node('Grid-' + (plate.gridY * 6 + plate.gridX))
    const icon = new Node('BuildingIcon')
    icon.addComponent(UITransform).setContentSize(new Size(48, 48))
    const nameplate = new Node('Nameplate')
    nameplate.addComponent(UITransform).setContentSize(new Size(96, 22))
    return { node, icon, plate, labelAnchor: new Node('LabelAnchor'), nameplate }
  })
  city.buildGrid = () => {}
  city.buildPicker = new Picker(); city.buildCard(); city.render()
  return { city, commands, view, buildingSize: sceneExports.buildingIconSize as (id: string, width: number, height: number) => number }
}
function setupPainter(height = 600, transformSource?: (source: string) => string,
                      safeInsets = { left: 53.4597156398104, right: 53.4597156398104, top: 58.0473933649289, bottom: 23.8862559241706 },
                      reference = false,
                      view = { getVisibleSize: () => ({ width: 960, height }) },
                      productionHierarchy = false, productionGrid = false, defaultCamera = false,
                      simpleSprite: (node: Node, key: string, width?: number, height?: number,
                                     region?: Readonly<{ x: number; y: number; width: number; height: number }>) => boolean =
                        (_node, key) => key === 'city.scene.reference',
                      iconReady = () => true): PainterCity {
  const font = exportsFor('UiFont', {})
  const sceneExports = exportsFor('CityPanelView', {
    ...anchors, PANEL_FRAME_BAND, buildingArtContains, buildingArtFootRatio, CITY_GRID_FALLBACK_SIZE,
    buildCityGrid, cancelMessage, buildCityPanel, buildBuildChoices, guideBubbleLayout, ...font,
    view, sys: { now: () => 1000 },
    viewportSafeInsets: () => safeInsets, ChoiceOverlay: Picker,
    artFrame: () => ({ originalSize: { width: 1536, height: 1024 } }),
    applySimpleSprite: simpleSprite,
    applyCommandButton: () => true, buildingArtKey: () => 'fixture-art',
    buildingIconKey: () => 'fixture-icon', applyIconSprite: () => false,
    applyFamilySprite: (node: Node, _key: string, width: number, height: number) => {
      node.getComponent(UITransform)!.setContentSize(new Size(width, height)); return iconReady()
    },
    applyAnyIconSprite: (node: Node, _key: string, width: number, height: number) => {
      node.getComponent(UITransform)!.setContentSize(new Size(width, height)); return iconReady()
    },
  }, transformSource)
  const City = sceneExports['CityPanelView'] as new () => CityHarness
  const city = (productionHierarchy ? new Node('city').addComponent(City) : new City()) as unknown as PainterCity
  city.contentWidth = 960; city.contentHeight = height; city.card = city.node
  city.safeInsets = safeInsets
  city.resp = { ...response(), buildings: [] }
  city.panel = buildCityPanel(city.resp, 0, 1000); city.selectedId = null; city.viewAdjusted = !defaultCamera
  city.syncPreviews = () => {}
  const tiles = (plates: readonly anchors.ProjectedPlate[], parent?: Node) => plates.map(plate => {
    const node = new Node('Grid-' + (plate.gridY * 6 + plate.gridX))
    if (productionHierarchy) { parent!.addChild(node); node.setPosition(new Vec3(plate.x, plate.y)) }
    const graphics = node.addComponent(Graphics)
    const icon = new Node('BuildingIcon'); icon.addComponent(UITransform).setContentSize(new Size(48, 48))
    const labelAnchor = new Node('LabelAnchor')
    const hit = labelAnchor.addComponent(UITransform)
    hit.setContentSize(96, 22); hit.setAnchorPoint(.5, .5 + 16 / 22)
    if (productionHierarchy) {
      node.addChild(icon); parent!.addChild(labelAnchor)
    }
    labelAnchor.setPosition(new Vec3(plate.x, plate.y, 0))
    const captionScale = sceneExports.nameplateBaseScale as number
    assert.equal(captionScale, 5 / 6)
    labelAnchor.setScale(new Vec3(captionScale, captionScale, 1))
    const nameplate = new Node('Nameplate'), nameplateGraphics = nameplate.addComponent(Graphics)
    labelAnchor.addChild(nameplate)
    nameplate.setPosition(new Vec3(0, -16, 0))
    nameplate.addComponent(UITransform).setContentSize(new Size(96, 22))
    const levelLabel = new Node('LevelLabel').addComponent(Label), nameLabel = new Node('NameLabel').addComponent(Label)
    labelAnchor.addChild(levelLabel.node); labelAnchor.addChild(nameLabel.node)
    levelLabel.fontSize = 12; nameLabel.fontSize = 14
    levelLabel.node.setPosition(new Vec3(30, -16, 0)); nameLabel.node.setPosition(new Vec3(-17, -16, 0))
    levelLabel.node.addComponent(UITransform).setContentSize(new Size(30, 27))
    nameLabel.node.addComponent(UITransform).setContentSize(new Size(57, 27))
    return { node, icon, plate, graphics, labelAnchor, nameplate, nameplateGraphics, levelLabel, nameLabel }
  })
  if (reference) {
    const terrain = city as unknown as TerrainCity
    if (!productionGrid) city.buildGrid = (parent?: Node) => { city.gridTiles = tiles(terrain.sceneLayout.plates, parent) }
    terrain.setup(960, height)
  } else {
    city.gridTiles = tiles(anchors.projectSceneLayout(960, height, 0).plates)
    city.buildGrid = () => {}
    city.buildPicker = new Picker(); city.buildCard()
  }
  city.render()
  return city
}

test('#2760 960×360 minimum zoom frames all five registered building bases above the bottom navigation', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 360 }) }
  const city = setupPainter(360, undefined, undefined, true, view, true, true, true) as unknown as TerrainCity
  assert.equal(city.zoom, 0.6, 'the minimum supported viewport should open directly in its readable overview')
  assert.ok(city.stage.position.y > 0, 'the initial overview should use bounded upward terrain slack')
  const main = city.sceneLayout.plates.find(plate => plate.gridX === 3 && plate.gridY === 3)!
  city.setFocus(main.x, main.y)
  city.zoomTo(0.3)

  assert.equal(city.zoom, 0.6, 'the minimum zoom must keep building silhouettes large enough to inspect')
  assert.ok(Math.abs(city.stage.position.x) < 1e-7 && city.stage.position.y > 0,
    'the overview must use available terrain slack to lift the outer anchors above the bottom bar')
  const configSlots = [[3, 3], [0, 2], [4, 0], [3, 1], [0, 5]] as const
  const projected = configSlots.map(([gridX, gridY]) => {
    const plate = city.sceneLayout.plates.find(item => item.gridX === gridX && item.gridY === gridY)!
    return { gridX, gridY, screenY: 180 - plate.y * city.zoom - city.stage.position.y }
  })
  assert.ok(projected.every(item => item.screenY >= 98 && item.screenY <= 300),
    `registered building bases must fall between the fixed resource HUD and bottom navigation: ${JSON.stringify(projected)}`)
})

test('#2761 960×600 untouched default camera keeps all five registered building bases inside the HUD-safe scene', () => {
  const height = 600
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const city = setupPainter(height, undefined, undefined, true, view, true, true, true) as unknown as TerrainCity
  assert.equal(city.zoom, 0.95, 'the 960×600 initial overview must maximize readable terrain while preserving bottom clearance')
  const configSlots = [[3, 3], [0, 2], [4, 0], [3, 1], [0, 5]] as const
  const projected = configSlots.map(([gridX, gridY]) => {
    const plate = city.sceneLayout.plates.find(item => item.gridX === gridX && item.gridY === gridY)!
    return { gridX, gridY, screenY: height / 2 - plate.y * city.zoom - city.stage.position.y }
  })
  assert.ok(projected.every(item => item.screenY >= 98 && item.screenY <= 500),
    `registered bases must clear the fixed resource HUD and leave sprite/nameplate room above navigation: ${JSON.stringify(projected)}`)
})

test('#2774 native topmost routing must preserve the north-edge base center under the research control', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true, view, true, true, true) as unknown as PainterCity & TerrainCity
  const base = response()
  const edgeRow = { ...base.buildings[0]!, id: 'bld_d347bd68_siege_workshop', configId: 'siege_workshop',
    name: '攻城工坊', level: 1, gridX: 0, gridY: 3 }
  const resp = { ...base, buildings: [edgeRow] }
  city.resp = resp
  city.panel = buildCityPanel(resp, 0, 1000)
  city.render()
  const edge = city.gridTiles.find(tile => tile.plate.gridX === 0 && tile.plate.gridY === 3)!
  const tech = city.node.children.flatMap(parent => parent.children).find(node => node.name === 'TechOpenButton')
  assert.ok(tech, 'production hierarchy must expose the research control')
  const techBox = worldBounds(tech)
  const workshop = worldBounds(edge.icon)
  assert.ok(workshop.left >= techBox.right + 4 || workshop.bottom >= techBox.top + 4,
    '默认镜头下工坊应与研究按钮相隔至少 4px ' + JSON.stringify({ workshop, techBox }))
  city.zoomTo(1.8)
  city.setFocus(edge.plate.x - (techBox.right - 20) / city.zoom,
    edge.plate.y - (techBox.top + techBox.bottom) / (2 * city.zoom))
  const point = edge.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
  assert.ok(point.x >= techBox.left && point.x <= techBox.right && point.y >= techBox.bottom && point.y <= techBox.top,
    `the native edge sample must reproduce the HUD overlap: ${JSON.stringify({ point, techBox })}`)
  let opened = false
  ;(city as unknown as { onOpenTech: (() => void) | null }).onOpenTech = () => { opened = true }
  tech.emit('touch-start', { getUILocation: () => point })
  assert.equal(opened, false, 'a base-center touch routed through the overlapping research button must not open its panel')
  assert.equal(city.selectedId, edgeRow.id, 'a HUD control must not steal an occupied building base center')
  const freeButtonPoint = new Vec2(techBox.left + 12, (techBox.bottom + techBox.top) / 2)
  tech.emit('touch-start', { getUILocation: () => freeButtonPoint })
  assert.equal(opened, true, 'the research control must still open from its unobstructed area')
})

interface WiredGuide {
  node: Node; bubble: Node; layoutKey: string
  cityObstacleNodes: (() => readonly Node[]) | null
  attach(resp: GuideScriptResp): void; update(): void; onDestroy(): void
  cityObstacleRects(): Array<{ x: number; y: number; width: number; height: number }>
}

/** Runs the real bootstrap method and its real panel lookup, rather than copying its callback. */
function wireCityGuide(city: PainterCity & TerrainCity, view: { getVisibleSize(): { width: number; height: number } }): WiredGuide {
  const font = exportsFor('UiFont', {})
  const Guide = exportsFor('GuideView', { ...font, view, GuideDriver, guideBubbleLayout,
    applySlicedSprite: () => false, applyCommandButton: () => true, DIALOG_SCRIM: new Color() }).GuideView as new () => WiredGuide
  const Bootstrap = exportsFor('GameBootstrap', { GuideView: Guide, CityPanelView: city.constructor }).GameBootstrap as new () => {
    node: Node; nav: { current(): string; contentRectFor(): { x: number; y: number; width: number; height: number } }
    guide: WiredGuide; buildGuideLayer(): void
  }
  const game = new Node('Game'), boot = game.addComponent(Bootstrap)
  game.addChild(city.node)
  boot.nav = { current: () => 'city', contentRectFor: () => {
    const { width, height } = view.getVisibleSize(), safe = city.safeInsets
    const y = -height / 2 + safe.bottom + 60
    return { x: -width / 2 + safe.left, y, width: width - safe.left - safe.right,
      height: height / 2 - safe.top - y }
  } }
  boot.buildGuideLayer()
  const table = JSON.parse(readFileSync(path.join(repo, 'contract/config/guide.json'), 'utf8')) as { version: number; rows: GuideStepView[] }
  boot.guide.attach({ version: String(table.version), applies: true, nextStepIndex: table.rows[0]!.stepIndex,
    steps: table.rows, serverNow: 1000 })
  return boot.guide
}

function worldBounds(node: Node): ReturnType<typeof own> {
  const ui = node.getComponent(UITransform)!
  const points = [-ui.anchorX * ui.width, (1 - ui.anchorX) * ui.width].flatMap(x =>
    [-ui.anchorY * ui.height, (1 - ui.anchorY) * ui.height].map(y => ui.convertToWorldSpaceAR(new Vec3(x, y))))
  return { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
    bottom: Math.min(...points.map(p => p.y)), top: Math.max(...points.map(p => p.y)) }
}
function boxGap(a: ReturnType<typeof own>, b: ReturnType<typeof own>): number {
  return Math.max(a.left - b.right, b.left - a.right, a.bottom - b.top, b.bottom - a.top)
}
function assertGuideClear(guide: WiredGuide, nodes: readonly Node[], context: string): void {
  const bubble = worldBounds(guide.bubble)
  for (const node of nodes) {
    assert.ok(boxGap(bubble, worldBounds(node)) >= -1e-7,
      `${context}: Guide overlaps ${node.name} ${JSON.stringify({ bubble, obstacle: worldBounds(node) })}`)
  }
}

test('#2836 公共结果在详情展开和收起时均避开城内操作、状态、资源和安全区', async () => {
  const short = '升级完成 兵营 Lv2'
  const long = '补结算产出 木材 +123456 · 石料 +123456 · 铁矿 +123456 · 粮草 +123456'
  for (const height of [360, 320, 443.6018957345971, 540, 600]) {
    for (const safe of hud320Insets) {
      const view = { getVisibleSize: () => ({ width: 960, height }) }
      const city = setupPainter(height, undefined, safe, true, view, true, true, true) as PainterCity & TerrainCity
      city.attach(response(), 0)
      const timers: Array<() => void> = []
      const Bootstrap = exportsFor('GameBootstrap', { ...exportsFor('UiFont', {}), view,
        CityPanelView: city.constructor, setTimeout: (callback: () => void) => timers.push(callback),
      }).GameBootstrap as new () => { nav: { current(): string }; paintHint(text: string): Promise<void> }
      const canvas = new Node('Canvas'), game = new Node('Game')
      canvas.addChild(game)
      game.addChild(city.node)
      const boot = game.addComponent(Bootstrap)
      boot.nav = { current: () => 'city' }
      for (const selected of [true, false]) {
        city.selectedId = selected ? 'bld_main_city' : null
        city.render()
        city.showBlocked(short)
        const upgrade = city.selectionBar.getChildByName('DetailUpgradeButton')!
        assert.equal(upgrade.activeInHierarchy, selected)
        const message = city.card.getChildByName('Message')!
        const controls = [...city.card.children.filter(node => /Button$|^(Header|Queue|ResourcePlate|ResourcePlateRight|Message|ResourceOverflow)$/.test(node.name)),
          ...city.selectionBar.children.filter(node => /^(Detail|Selected)/.test(node.name))]
          .filter(node => node.activeInHierarchy && node.getComponent(Label)?.string !== '')
        for (const text of [short, long]) {
          city.showBlocked(text)
          assert.ok(message.activeInHierarchy)
          const pending = boot.paintHint(text)
          const hint = canvas.getChildByName('SettingsHint')!, box = worldBounds(hint)
          const caption = hint.getChildByName('Caption')!.getComponent(Label)!
          const state = JSON.stringify({ height, safe, selected, text, box })
          if (text === short) assert.equal(caption.string, text)
          assert.equal(message.activeInHierarchy, false, '相同回执不能再缩成第二行小字')
          if (selected) assert.ok(boxGap(box, worldBounds(upgrade)) >= 4 - 1e-6, '升级被遮挡 ' + state)
          assert.ok(box.left >= -480 + safe.left && box.right <= 480 - safe.right &&
            box.bottom >= -height / 2 + safe.bottom + 76 && box.top <= height / 2 - safe.top, state)
          for (const node of controls) {
            if (!node.activeInHierarchy) continue
            assert.ok(boxGap(box, worldBounds(node)) >= 4 - 1e-6,
              node.name + ' ' + JSON.stringify(worldBounds(node)) + ' ' + state)
          }
          if (text === long) {
            if (selected && height === 360) {
              assert.ok(box.top <= worldBounds(city.selectionBar).top, '一键收割回执越过操作栏盖住采石场 ' + state)
            }
            assert.deepEqual(caption.string.split('\n'), ['补结算产出', '木材 +123456 · 石料 +123456', '铁矿 +123456 · 粮草 +123456'])
            assert.equal(caption.enableWrapText, true)
            assert.ok(box.top - box.bottom >= 3 * caption.lineHeight && box.right - box.left >= 240, state)
          }
          timers.shift()!()
          await pending
          assert.equal(canvas.getChildByName('SettingsHint'), null)
        }
        city.showBlocked('木材不足')
        const other = boot.paintHint(short)
        assert.ok(message.activeInHierarchy, '独立的资源反馈继续显示')
        assert.ok(boxGap(worldBounds(canvas.getChildByName('SettingsHint')!), worldBounds(message)) >= 4 - 1e-6)
        timers.shift()!()
        await other
        const renamed = boot.paintHint('本次收入 木材 +7 · 石料 +6 · 铁矿 +3 · 粮草 +13')
        const label = canvas.getChildByName('SettingsHint')!.getChildByName('Caption')!.getComponent(Label)!
        assert.equal(label.string, '本次收入\n木材 +7 · 石料 +6\n铁矿 +3 · 粮草 +13', '只按金额分组，不依赖标题用词')
        timers.shift()!()
        await renamed
      }
    }
  }
})

test('#2725生产City→Bootstrap→Guide连续320→360→600保持镜头且避开主城图标/铭牌', () => {
  let height = 320
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const city = setupPainter(height, undefined, hud320Insets[0]!, true, view, true) as PainterCity & TerrainCity
  city.resp = response(); city.panel = buildCityPanel(city.resp, 0, 1000)
  city.viewAdjusted = false; city.render()
  const guide = wireCityGuide(city, view)
  city.card.getChildByName('ZoomInButton')!.emit('touch-start')
  city.card.getChildByName('ZoomOutButton')!.emit('touch-start')
  const camera = () => [city.zoom, city.focusX, city.focusY, city.stage.position.x, city.stage.position.y, city.viewAdjusted]
  const lens = camera()
  assert.equal(city.zoom, 1.5); assert.equal(city.viewAdjusted, true)
  for (const next of [320, 360, 600]) {
    height = next; city.update(); guide.update()
    assert.deepEqual(camera(), lens, 'layout must not rewrite the player lens')
    const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
    assert.ok(tile.icon.activeInHierarchy && tile.labelAnchor.activeInHierarchy)
    assertGuideClear(guide, [tile.icon, tile.labelAnchor], 'continuous ' + height)
  }
  assert.deepEqual(Array.from(guide.cityObstacleNodes!()), Array.from(city.guideObstacleNodes()), 'bootstrap must call current City getter')
  guide.onDestroy()
})

test('#2725生产接线在同尺寸相机改变后重新签名，四角转Guide-local且静止帧不重复重排', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, hud320Insets[0]!, true, view, true) as PainterCity & TerrainCity
  city.resp = response(); city.panel = buildCityPanel(city.resp, 0, 1000)
  city.viewAdjusted = false; city.render()
  // 把主堡移向左侧，先让右上角能放下完整气泡，再移入该槽验证原位切换。
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(115, city.focusY)
  const guide = wireCityGuide(city, view), beforeKey = guide.layoutKey
  const initial = worldBounds(guide.bubble)
  const assertWidths = (width: number, inner: number, button: number): void => {
    const row = guide.bubble.getChildByName('GuideButtons')!
    assert.equal(guide.bubble.getComponent(UITransform)!.width, width)
    assert.equal(guide.bubble.getChildByName('GuideBubblePlate')!.getComponent(UITransform)!.width, width)
    assert.equal(guide.bubble.getChildByName('GuideStepText')!.getComponent(UITransform)!.width, inner)
    assert.equal(row.getComponent(UITransform)!.width, inner)
    for (const name of ['GuideNext', 'GuideSkip']) {
      const target = row.getChildByName(name)!
      assert.equal(target.getComponent(UITransform)!.width, button)
      assert.equal(target.getChildByName('caption')!.getComponent(UITransform)!.width, button - 12)
    }
  }
  assertWidths(420, 388, 150)
  assertGuideClear(guide, city.guideObstacleNodes(), 'initial fixed HUD')
  const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
  city.zoomTo(2.4)
  const icon = worldBounds(tile.icon)
  // 放大后将主堡中心移到中线偏右 120px，左右空间都放不下宽气泡，左侧可放紧凑版。
  city.setFocus(city.focusX + ((icon.left + icon.right) / 2 - 120) / city.zoom,
    city.focusY + (icon.bottom + icon.top) / (2 * city.zoom))
  assert.ok(overlaps(initial, worldBounds(tile.icon)), 'camera must move the main icon into the old Guide slot')
  const camera = [city.zoom, city.focusX, city.focusY, city.stage.position.x, city.stage.position.y]
  guide.update()
  assert.notEqual(guide.layoutKey, beforeKey, 'obstacle geometry must participate in the signature at the same viewport')
  assertGuideClear(guide, city.guideObstacleNodes(), 'same-size lens change')
  assertWidths(324, 300, 144)
  assert.deepEqual([city.zoom, city.focusX, city.focusY, city.stage.position.x, city.stage.position.y], camera)
  guide.node.setPosition(new Vec3(17, -9)); guide.node.setScale(new Vec3(.9, 1.1)); guide.node.angle = 6
  const guideUi = guide.node.getComponent(UITransform)!
  guideUi.setContentSize(960, 600)
  const rects = guide.cityObstacleRects(), nodes = city.guideObstacleNodes()
  assert.equal(rects.length, nodes.length)
  nodes.forEach((node, index) => {
    const ui = node.getComponent(UITransform)!
    const points = [-ui.anchorX * ui.width, (1 - ui.anchorX) * ui.width].flatMap(x =>
      [-ui.anchorY * ui.height, (1 - ui.anchorY) * ui.height].map(y =>
        transformedPoint(guide.node, transformedPoint(node, new Vec3(x, y), false), true)))
    assert.deepEqual({ ...rects[index]! }, { x: Math.min(...points.map(p => p.x)), y: Math.min(...points.map(p => p.y)),
      width: Math.max(...points.map(p => p.x)) - Math.min(...points.map(p => p.x)),
      height: Math.max(...points.map(p => p.y)) - Math.min(...points.map(p => p.y)) })
  })
  guide.node.setPosition(new Vec3()); guide.node.setScale(new Vec3(1, 1, 1)); guide.node.angle = 0
  guide.update()
  const stableKey = guide.layoutKey, stable = guide.bubble.position
  guide.update()
  assert.equal(guide.layoutKey, stableKey); assert.equal(guide.bubble.position, stable, 'unchanged geometry must not repaint')
  city.card.getChildByName('ReturnMainCityButton')!.emit('touch-start', { propagationStopped: false })
  guide.update()
  assertWidths(324, 300, 144)
  assertGuideClear(guide, city.guideObstacleNodes(), 'home lens')
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(115, city.focusY)
  guide.update()
  assertWidths(420, 388, 150)
  assertGuideClear(guide, city.guideObstacleNodes(), 'restored wide slot')
  guide.onDestroy()
})

test('#2725生产障碍含R8非空资源不足/Overflow/选中说明和活动动作，直开600净空至少12px', () => {
  for (const [height, safe] of [[360, hud320Insets[1]!], [600, hud320Insets[0]!]] as const) {
    const view = { getVisibleSize: () => ({ width: 960, height }) }
    const city = setupPainter(height, undefined, safe, true, view, true) as PainterCity & TerrainCity
    city.resp = response(); city.panel = { ...buildCityPanel(city.resp, 0, 1000), resourceLines: sevenResourceLines() }
    city.selectedId = 'bld_main_city'; city.viewAdjusted = false; city.render()
    const guide = wireCityGuide(city, view)
    if (height === 600) {
      const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
      assertGuideClear(guide, city.guideObstacleNodes(), 'direct600 fixed HUD')
      assert.ok(boxGap(worldBounds(guide.bubble), worldBounds(tile.icon)) >= 12 - 1e-7)
    }
    const message = city.card.getChildByName('Message')!, overflow = city.card.getChildByName('ResourceOverflow')!
    assert.equal(city.guideObstacleNodes().includes(message), false, 'empty Message does not reserve space')
    city.showBlocked('资源不足'); guide.update()
    assert.equal(message.getComponent(Label)!.string, '资源不足')
    assert.equal(overflow.getComponent(Label)!.string, '另有 1 项资源未显示')
    const nodes = city.guideObstacleNodes()
    const mainTile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
    for (const node of [message, overflow, city.selectedTitle.node, city.selectedStatus.node,
      mainTile.icon, mainTile.labelAnchor, mainTile.levelLabel.node, mainTile.nameLabel.node,
      ...city.selectionBar.children.filter(node => node.name.startsWith('Detail') && node.activeInHierarchy)]) {
      assert.ok(nodes.includes(node), 'missing live obstacle ' + node.name)
    }
    assert.equal(nodes.includes(city.selectionBar), false)
    assert.ok(city.selectionBar.children.some(node => node.name.startsWith('Detail') && !node.activeInHierarchy && !nodes.includes(node)))
    assertGuideClear(guide, nodes, height + ' text and actions')
    const row = city.panel.rows.find(row => row.id === city.selectedId)!
    city.panel = { ...city.panel, rows: [{ ...row, upgrading: true, statusText: '升级中', countdownText: '01分00秒', progressText: '40%' }] }
    city.render(); guide.update()
    assert.equal(city.selectedStatus.string, city.defaultGuideLayout().inlinePosition
      ? '升级中·40%·01分00秒' : '升级中 · 40% · 01分00秒')
    assertGuideClear(guide, city.guideObstacleNodes(), height + ' four active upgrade actions')
    guide.onDestroy()
  }
})

test('#2822 到点的详情只显示待收割，升级中的进度仍以 99% 封顶', () => {
  for (const height of [360, 540, 600]) {
    const city = setupPainter(height)
    city.attach(response(), 0)
    const row = main(city)
    city.selectedId = row.id
    const atLimit = { ...row, upgrading: true, statusText: '升级中', progressText: '99%', countdownText: '00分01秒' }
    city.panel = { ...city.panel, rows: [atLimit] }
    city.render()
    assert.match(city.selectedStatus.string, /升级中.*99%.*00分01秒/)
    city.panel = { ...city.panel, rows: [{ ...atLimit, collectable: true, statusText: '已完成，待收割', countdownText: '可收割' }] }
    city.render()
    assert.equal(city.selectedStatus.string, '已完成，待收割')
    assert.equal(city.selectionBar.getChildByName('DetailCollectButton')!.active, true)
  }
})

test('生产setup到cover格位和render默认主堡须与实际Guide保持12px净区', () => {
  for (const height of [360, 600, 640, 960]) {
    const view = { getVisibleSize: () => ({ width: 960, height }) }
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      view, true, true, true) as PainterCity & TerrainCity
    city.attach(response(), 0)
    assert.equal(city.sceneLayout.scale, Math.max(960 / 1000, height / 625))
    const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
    const guide = wireCityGuide(city, view)
    const gap = boxGap(worldBounds(guide.bubble), worldBounds(tile.icon))
    assert.ok(gap >= 12 - 1e-7, '生产cover默认主堡与引导框间距不足 height=' + height + ', gap=' + gap)
    assertGuideClear(guide, city.guideObstacleNodes(), 'cover ' + height)
    if (height === 600) {
      const bubble = worldBounds(guide.bubble)
      assert.ok(bubble.top >= height / 2 - 12 - 1e-7, '新号引导须留在上沿，露出主堡长阶和市集')
      assert.ok(bubble.left >= worldBounds(tile.icon).right + 12 - 1e-7, '首屏保留主堡右侧轮廓')
      assert.equal(guide.bubble.getChildByName('GuideStepText')!.getComponent(UITransform)!.height, 62)
    }
    guide.onDestroy()
  }
})

test('生产cover下320/360高默认主城铭牌、资源反馈与操作栏互不遮挡', () => {
  const scenarios = [[320, hud320Insets[0]!], [320, hud320Insets[1]!], [360, hud320Insets[1]!]] as const
  for (const [height, safe] of scenarios) {
    const city = setupPainter(height, undefined, safe, true) as PainterCity & TerrainCity
    city.resp = response()
    city.panel = { ...buildCityPanel(city.resp, 0, 1000), resourceLines: sevenResourceLines() }
    city.selectedId = 'bld_main_city'
    city.viewAdjusted = false
    city.render()
    city.showBlocked('资源不足')

    const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
    assert.ok(tile.labelAnchor.activeInHierarchy)
    assert.equal(tile.nameLabel.string, '主城')
    const caption = projectedNameplate(city, tile)
    const message = city.card.getChildByName('Message')!
    const overflow = city.card.getChildByName('ResourceOverflow')!
    assert.equal(message.getComponent(Label)!.string, '资源不足')
    assert.equal(overflow.getComponent(Label)!.string, '另有 1 项资源未显示')
    const visibleActions = city.selectionBar.children.filter(node => node.name.startsWith('Detail') && node.activeInHierarchy)
    assert.ok(visibleActions.some(node => node.name === 'DetailUpgradeButton'))
    const status = [city.selectedTitle, city.selectedStatus]
    assert.ok(status.every(label => label.node.activeInHierarchy && label.string.length > 0))

    for (const node of [message, overflow]) {
      const box = own(node)
      const scenario = height + ' high, safeTop ' + safe.top
      assert.ok(box.right - box.left >= 120, node.name + ' text too narrow at ' + scenario)
      assert.ok(box.bottom >= -height / 2 + safe.bottom + 76, node.name + ' overlaps navigation at ' + scenario)
      assert.equal(overlaps(box, caption), false, node.name + ' overlaps main nameplate at ' + scenario)
      for (const other of [...status.map(label => label.node), ...visibleActions, node === message ? overflow : message]) {
        assert.equal(overlaps(box, own(other)), false, node.name + ' overlaps ' + other.name + ' at ' + scenario)
      }
    }
  }
})

test('放大后同页调至320高，反馈槽按当前镜头避开主城铭牌', () => {
  let height = 360
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const city = setupPainter(height, undefined, hud320Insets[0]!, true, view) as PainterCity & TerrainCity
  city.resp = response()
  city.panel = buildCityPanel(city.resp, 0, 1000)
  city.viewAdjusted = false
  city.render()

  const camera = () => [city.focusX, city.focusY, city.stage.position.x, city.stage.position.y]
  const oldCard = city.card
  oldCard.getChildByName('ZoomInButton')!.emit('touch-start')
  assert.equal(city.zoom, 1.8)
  assert.equal(city.viewAdjusted, true)
  const zoomedCamera = camera()

  height = 320
  city.update()
  assert.notEqual(city.card, oldCard)
  assert.equal(city.contentHeight, height)
  assert.equal(city.viewAdjusted, true)
  assert.equal(city.zoom, 1.8)
  assert.deepEqual(camera(), zoomedCamera)

  city.panel = { ...buildCityPanel(city.resp, 0, 1000), resourceLines: sevenResourceLines() }
  city.render()
  city.showBlocked('资源不足')
  assert.deepEqual(camera(), zoomedCamera)
  const message = city.card.getChildByName('Message')!
  const overflow = city.card.getChildByName('ResourceOverflow')!
  assert.equal(message.getComponent(Label)!.string, '资源不足')
  assert.equal(overflow.getComponent(Label)!.string, '另有 1 项资源未显示')
  const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
  assert.equal(tile.nameLabel.string, '主城')
  const caption = projectedMainNameplate(city, tile)
  for (const node of [message, overflow]) {
    const box = own(node)
    assert.ok(box.right - box.left >= 120, node.name + ' text too narrow')
    assert.ok(box.bottom >= -height / 2 + 76, node.name + ' overlaps navigation')
    const otherText = [message, overflow].filter(other => other !== node)
    for (const other of [...otherText, city.selectedTitle.node, city.selectedStatus.node]) {
      assert.equal(overlaps(box, own(other)), false, node.name + ' overlaps ' + other.name)
    }
    assert.equal(overlaps(box, caption), false, node.name + ' overlaps live main nameplate '
      + JSON.stringify({ box, caption }))
  }
})

test('320高R8拖动后保留可读资源溢出提示及已亮起的详情动作', () => {
  const safe = hud320Insets[1]!
  const city = setupPainter(320, undefined, safe, true) as PainterCity & TerrainCity
  city.resp = response()
  city.panel = { ...buildCityPanel(city.resp, 0, 1000), resourceLines: sevenResourceLines() }
  city.viewAdjusted = false
  city.render()
  city.showBlocked('资源不足')

  const overflow = city.card.getChildByName('ResourceOverflow')!
  const message = city.card.getChildByName('Message')!
  const oldOverflowSlot = own(overflow)
  const tile = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
  city.card.getChildByName('ZoomInButton')!.emit('touch-start')
  // 从当前投影移到原提示框，地形重新登记后仍须真实触发避让。
  const before = projectedMainNameplate(city, tile)
  assert.equal(overlaps(oldOverflowSlot, before), false)
  const x = (oldOverflowSlot.left + oldOverflowSlot.right - before.left - before.right) / 2
  const y = (oldOverflowSlot.bottom + oldOverflowSlot.top - before.bottom - before.top) / 2
  const start = { ...city.stage.position }
  city.stage.emit('touch-start', { getAllTouches: () => [], getUILocation: () => ({ x: 0, y: 0 }) })
  city.stage.emit('touch-move', { getAllTouches: () => [], getUILocation: () => ({ x, y }) })
  assert.ok(Math.abs(city.stage.position.x - start.x - x) < 1e-7)
  assert.ok(Math.abs(city.stage.position.y - start.y - y) < 1e-7)
  assert.ok(overlaps(oldOverflowSlot, projectedMainNameplate(city, tile)), 'drag must cross the former overflow slot')

  const checkFeedback = () => {
    const caption = projectedMainNameplate(city, tile)
    const details = city.selectionBar.children.filter(node => node.name.startsWith('Detail') && node.activeInHierarchy)
    for (const node of [message, overflow]) {
      const box = own(node)
      assert.ok(box.right - box.left >= 120, node.name + ' text too narrow ' + JSON.stringify(box))
      assert.ok(box.bottom >= -160 + safe.bottom + 76)
      assert.equal(overlaps(box, caption), false, node.name + ' overlaps main nameplate')
      const other = node === message ? overflow : message
      for (const obstacle of [other, city.selectedTitle.node, city.selectedStatus.node, ...details]) {
        assert.equal(overlaps(box, own(obstacle)), false, node.name + ' overlaps ' + obstacle.name)
      }
    }
  }
  assert.equal(message.getComponent(Label)!.string, '资源不足')
  assert.equal(overflow.getComponent(Label)!.string, '另有 1 项资源未显示')
  checkFeedback()
  tile.node.emit('touch-start')
  assert.ok(city.selectionBar.getChildByName('DetailUpgradeButton')!.active)
  checkFeedback()

  const row = city.panel.rows.find(row => row.id === city.selectedId)!
  city.panel = { ...city.panel, rows: [{
    ...row, upgrading: true, statusText: '升级中', countdownText: '01分00秒', progressText: '40%',
  }] }
  city.render()
  assert.equal(city.selectedStatus.string, '升级中·40%·01分00秒')
  for (const name of ['DetailSpeedAdButton', 'DetailSpeedGoldButton', 'DetailPauseButton', 'DetailCancelButton']) {
    assert.ok(city.selectionBar.getChildByName(name)!.active, name)
  }
  checkFeedback()
  assert.ok(Math.abs(city.stage.position.x - start.x - x) < 1e-7)
  assert.ok(Math.abs(city.stage.position.y - start.y - y) < 1e-7)
  for (const node of [message, overflow, city.selectedTitle.node, city.selectedStatus.node]) {
    assert.ok(node.getComponent(UITransform)!.height >= node.getComponent(Label)!.lineHeight + 1, node.name)
  }
})

function terrainCity(frameAvailable: boolean, imageApplied: boolean): TerrainCity {
  const values = exportsFor('CityPanelView', {
    ...anchors, PANEL_FRAME_BAND,
    artFrame: () => frameAvailable ? { originalSize: { width: 1536, height: 1024 } } : null,
    applySimpleSprite: (_node: Node, key: string) => key === 'city.scene.reference' && imageApplied,
    applyTiledSprite: () => false,
    viewportSafeInsets: () => ({ left: 0, right: 0, top: 0, bottom: 0 }),
    ChoiceOverlay: class {},
  })
  const City = values.CityPanelView as new () => TerrainCity
  const city = new City()
  city.buildCard = () => {}; city.layoutCard = () => {}
  city.setup(960, 320)
  return city
}

test('#2726 reference生产地块p55的完整脚印落在东南草地，建造与已有实例共用真实节点和格位', () => {
  // Source-pixel clearing inspected in city-base-v2.png. Recertify it if the terrain changes.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  // This source-pixel rectangle is the uninterrupted grass between the upper road and
  // the foreground rock/tree band, reviewed in tmp/terrain2726/p55-clear-candidates-20261209.png.
  const clearing = { left: 1150, right: 1250, top: 775, bottom: 825 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 5)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const input = city.gridTiles.map(ref => [ref.plate.gridX, ref.plate.gridY])
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 5, 5]], 'display relocation must retain server grid identity')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p55-existing',
      configId: 'lumber_camp', name: '伐木场', gridX: 5, gridY: 5, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    assert.ok(tile.icon.active && tile.nameplate.active && tile.node.hasEventListener('touch-start'))
    assert.deepEqual(city.gridTiles.map(ref => [ref.plate.gridX, ref.plate.gridY]), input)
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      assert.ok(tile.labelAnchor.activeInHierarchy && tile.labelAnchor.hasEventListener('touch-start'),
        '移入视野后楼牌及其点按应一起恢复 ' + JSON.stringify({ height, zoom, focus: city.focusY }))
      const center = reference.convertToNodeSpaceAR(tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
      const sourceX = (center.x / reference.width + .5) * 1536
      const sourceY = (.5 - center.y / reference.height) * 1024
      const rx = tile.plate.width / reference.width * 1536 / 2
      const ry = tile.plate.height / reference.height * 1024 / 2
      const footprint = { left: sourceX - rx, right: sourceX + rx, top: sourceY - ry, bottom: sourceY + ry }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p55 foundation reaches foreground rocks/trees at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      const iconFoot = tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      const tileFoot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      assert.deepEqual(iconFoot, tileFoot, 'painted building and input origin must share the ground contact')
      tile.node.emit('touch-start')
      assert.equal(city.selectedId, 'p55-existing')
      assert.equal(city.selectedTitle.string, '伐木场 Lv1')
    }
  }
})

test('#2727 reference生产地块p45的完整脚印避开东侧斜路与岩树带，保留服务器格位', () => {
  // A16 东营改落在斜路南侧草地，按冻结底图像素核验整块基座。
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 940, right: 1031, top: 738, bottom: 788 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 4)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    assert.deepEqual([tile.plate.gridX, tile.plate.gridY], [5, 4], 'visual relocation must preserve the server slot')
    const slot = anchors.sceneAnchorAt(5, 4)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p45', 'military', 56, 28, '东营道'])
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 5, 4]], 'display relocation must retain the actual build request')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p45-existing',
      configId: 'barracks', name: '兵营', gridX: 5, gridY: 4, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    assert.ok(tile.icon.active && tile.nameplate.active && tile.node.hasEventListener('touch-start'))
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      assert.ok(tile.labelAnchor.activeInHierarchy && tile.labelAnchor.hasEventListener('touch-start'),
        '移入视野后楼牌及其点按应一起恢复 ' + JSON.stringify({ height, zoom, focus: city.focusY }))
      const center = reference.convertToNodeSpaceAR(tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
      const sourceX = (center.x / reference.width + .5) * 1536
      const sourceY = (.5 - center.y / reference.height) * 1024
      const rx = tile.plate.width / reference.width * 1536 / 2
      const ry = tile.plate.height / reference.height * 1024 / 2
      const footprint = { left: sourceX - rx, right: sourceX + rx, top: sourceY - ry, bottom: sourceY + ry }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p45 foundation reaches the east road or rock/tree band at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      const iconFoot = tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      const tileFoot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      assert.deepEqual(iconFoot, tileFoot, 'painted building and input origin must share the ground contact')
      tile.node.emit('touch-start')
      assert.equal(city.selectedId, 'p45-existing')
      assert.equal(city.selectedTitle.string, '兵营 Lv1')
    }
  }
})

test('#2728 reference生产地块p05的完整脚印离开东北岩树，建造和选择保留服务器格位', () => {
  // Source grass bounds reviewed in tmp/terrain2728/p05-candidate-700-490.png.
  // The original northeast slot intersects rocks and roots; do not certify it with only its center.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 1020, right: 1125, top: 755, bottom: 812 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 0)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const slot = anchors.sceneAnchorAt(5, 0)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p05', 'suburb', 56, 28, '东南林缘'])
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 5, 0]], 'display relocation must retain the actual build request')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p05-existing',
      configId: 'barracks', name: '兵营', gridX: 5, gridY: 0, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    assert.ok(tile.icon.active && tile.nameplate.active && tile.node.hasEventListener('touch-start'))
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      assert.ok(tile.labelAnchor.activeInHierarchy && tile.labelAnchor.hasEventListener('touch-start'),
        '移入视野后楼牌及其点按应一起恢复 ' + JSON.stringify({ height, zoom, focus: city.focusY }))
      const center = reference.convertToNodeSpaceAR(tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
      const sourceX = (center.x / reference.width + .5) * 1536
      const sourceY = (.5 - center.y / reference.height) * 1024
      const rx = tile.plate.width / reference.width * 1536 / 2
      const ry = tile.plate.height / reference.height * 1024 / 2
      const footprint = { left: sourceX - rx, right: sourceX + rx, top: sourceY - ry, bottom: sourceY + ry }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p05 foundation reaches rocks/roots outside the reviewed grass at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
        `p05 relocation overlaps another production footprint: ${other.plate.gridX},${other.plate.gridY}`)
      }
      const iconFoot = tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      const tileFoot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      assert.deepEqual(iconFoot, tileFoot, 'painted building and input origin must share the ground contact')
      tile.node.emit('touch-start')
      assert.equal(city.selectedId, 'p05-existing')
      assert.equal(city.selectedTitle.string, '兵营 Lv1')
    }
  }
})

test('#2730 reference生产地块p25完整脚印避开东坡灌木，建造与选择保持服务器格位和玩家镜头', () => {
  // A16 东坡矿口在岔道上方，以下为冻结底图上的草地边界。
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 1166, right: 1262, top: 546, bottom: 596 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 2)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const slot = anchors.sceneAnchorAt(5, 2)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p25', 'suburb', 58, 28, '东坡矿口'])
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const ui = tile.node.getComponent(UITransform)!
      // The tile's UITransform hit target is larger than the foundation. Transform the actual
      // plate corners through the production hierarchy rather than certifying the hit target.
      const source = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...source.map(p => p.x)), right: Math.max(...source.map(p => p.x)),
        top: Math.min(...source.map(p => p.y)), bottom: Math.max(...source.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p25 foundation reaches east-slope shrubs at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
        `p25 relocation overlaps production footprint ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 5, 2]], 'display relocation must retain the actual build request')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p25-existing',
      configId: 'barracks', name: '兵营', gridX: 5, gridY: 2, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p25-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      'painted building and input origin must share ground contact')
  }
})

test('#2731 reference生产地块p03完整脚印离开东北斜路，建造与选择保持服务器格位和玩家镜头', () => {
  // Grass below the existing diagonal road, source pixels x1240..1340/y773..825.
  // Crop reviewed against city-base-v2.png at tmp/terrain2731/p03-final-grass-scale4.png.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 1240, right: 1340, top: 773, bottom: 825 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 3 && ref.plate.gridY === 0)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const slot = anchors.sceneAnchorAt(3, 0)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p03', 'suburb', 56, 28, '东南农田'])
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const ui = tile.node.getComponent(UITransform)!
      const source = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...source.map(p => p.x)), right: Math.max(...source.map(p => p.x)),
        top: Math.min(...source.map(p => p.y)), bottom: Math.max(...source.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p03 foundation reaches the northeast road or woodland at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
        `p03 relocation overlaps production footprint ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 3, 0]], 'visual relocation must retain the actual build request')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p03-existing',
      configId: 'barracks', name: '兵营', gridX: 3, gridY: 0, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p03-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      'painted building and input origin must share ground contact')
  }
})

test('#2733 reference生产地块p02完整脚印避开北坡小径与植被，保留格位和玩家镜头', () => {
  // A16 北坡田埂位于小径上方，保留旧石路样本作反例。
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 359, right: 452, top: 395, bottom: 443 }
  const pathSurface = { left: 498, right: 510, top: 398, bottom: 410 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 2 && ref.plate.gridY === 0)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const slot = anchors.sceneAnchorAt(2, 0)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p02', 'suburb', 56, 28, '北坡田埂'])
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const ui = tile.node.getComponent(UITransform)!
      // Convert the painted foundation corners, not the larger touch-target rectangle.
      const source = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...source.map(p => p.x)), right: Math.max(...source.map(p => p.x)),
        top: Math.min(...source.map(p => p.y)), bottom: Math.max(...source.map(p => p.y)) }
      assert.ok(footprint.right <= pathSurface.left || footprint.left >= pathSurface.right
        || footprint.bottom <= pathSurface.top || footprint.top >= pathSurface.bottom,
      `p02 foundation intersects the reviewed north-slope stone path at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
      `p02 foundation reaches north-slope path/vegetation at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
        `p02 relocation overlaps production footprint ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const sent: unknown[] = []
    city.onUpgrade = (...args) => sent.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(sent, [['barracks', 2, 0]], 'visual relocation must retain the actual build request')
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p02-existing',
      configId: 'barracks', name: '兵营', gridX: 2, gridY: 0, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p02-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      'painted building and input origin must share ground contact')
  }
})

test('#2735 reference生产地块p15完整脚印不得压东岩采石的岩树带，先固定当前生产首红', () => {
  // The current p15 anchor is the registered east quarry slot.  The source crop
  // tmp/terrain2734-p14-source-crop.png is reviewed against this frozen image;
  // the rock/tree band is a visual contract, not an offline work-view guess.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const rockTreeBand = { left: 1290, right: 1410, top: 470, bottom: 560 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 1)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute the production buildGrid hierarchy')
    const slot = anchors.sceneAnchorAt(5, 1)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p15', 'suburb', 58, 28, '东岩采石'])
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const ui = tile.node.getComponent(UITransform)!
      const source = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...source.map(p => p.x)), right: Math.max(...source.map(p => p.x)),
        top: Math.min(...source.map(p => p.y)), bottom: Math.max(...source.map(p => p.y)) }
      assert.ok(footprint.right <= rockTreeBand.left || footprint.left >= rockTreeBand.right
        || footprint.bottom <= rockTreeBand.top || footprint.top >= rockTreeBand.bottom,
      `p15 foundation intersects the east rock/tree band at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
    }
  }
})

test('#2736 p15完整生产脚印落在内侧草地，保留其它格位、建造回调和玩家镜头', () => {
  // The source-pixel crop is reviewed in tmp/terrain2734/p15-inner-grass-candidate-scale4.png.
  // Avoiding the former east band alone cannot prove that the relocated foundation is clear.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 1000, right: 1150, top: 550, bottom: 615 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 1)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    const slot = anchors.sceneAnchorAt(5, 1)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p15', 'suburb', 58, 28, '东岩采石'])
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute production buildGrid under the real stage')
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const transform = tile.node.getComponent(UITransform)!
      const points = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
        top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
        `p15 foundation reaches the inner path or shrubs at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
          `p15 foundation overlaps server slot ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const requests: unknown[] = []
    city.onUpgrade = (...args) => requests.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(requests, [['barracks', 5, 1]])
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p15-existing',
      configId: 'barracks', name: '兵营', gridX: 5, gridY: 1, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p15-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
  }
})

test('#2737 p20完整生产脚印避开西侧树冠和小径，建造与选择保持格位和玩家镜头', () => {
  // A16 西营落在台地西侧，南面紧邻通往王庭的斜径。
  // The old foundation is on trees/path; test the full production plate, not its center or hit box.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 522, right: 621, top: 363, bottom: 414 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 0 && ref.plate.gridY === 2)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    const slot = anchors.sceneAnchorAt(0, 2)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p20', 'military', 60, 30, '西营外场'])
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute production buildGrid under the real stage')
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const transform = tile.node.getComponent(UITransform)!
      const points = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
        top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
        `p20 foundation reaches western trees or path at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
          `p20 foundation overlaps server slot ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const requests: unknown[] = []
    city.onUpgrade = (...args) => requests.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(requests, [['barracks', 0, 2]])
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p20-existing',
      configId: 'barracks', name: '兵营', gridX: 0, gridY: 2, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p20-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
  }
})

test('#2738 p52完整生产脚印避开前景树冠，建造与选择保持服务器格位和玩家镜头', () => {
  // A16 门西营道在西墙上方，左侧避开树冠，南侧避开岩沿。
  // The old foundation is on foreground tree crowns; test the full production plate, not its center or hit box.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 282, right: 369, top: 654, bottom: 701 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 2 && ref.plate.gridY === 5)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    const slot = anchors.sceneAnchorAt(2, 5)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p52', 'military', 54, 28, '门西营道'])
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute production buildGrid under the real stage')
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const transform = tile.node.getComponent(UITransform)!
      const points = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
        top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
        `p52 foundation reaches foreground tree crowns at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
          `p52 foundation overlaps server slot ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const requests: unknown[] = []
    city.onUpgrade = (...args) => requests.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(requests, [['barracks', 2, 5]])
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p52-existing',
      configId: 'barracks', name: '兵营', gridX: 2, gridY: 5, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p52-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
  }
})

test('#2740 p13完整生产脚印离开岩树，保留服务器格位和玩家镜头', () => {
  // A16 王庭东侧草地，原图坐标独立于生产投影。
  // The old foundation is on rocks and tree roots; test the full production plate, not its center or hit box.
  const image = readFileSync(path.join(repo, 'client/assets/resources/ui/generated/city/city-base-v2.png'))
  assert.equal(createHash('sha256').update(image).digest('hex'),
    '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
  const clearing = { left: 1150, right: 1250, top: 411, bottom: 464 }
  for (const height of [600, 360]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    const tile = city.gridTiles.find(ref => ref.plate.gridX === 3 && ref.plate.gridY === 1)!
    const reference = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
    const slot = anchors.sceneAnchorAt(3, 1)!
    assert.deepEqual([slot.anchorId, slot.district, slot.footprintWidth, slot.footprintDepth, slot.road],
      ['p13', 'crown', 60, 30, '王庭内阶'])
    assert.equal(tile.node.parent!.name, 'CityGrid')
    assert.equal(tile.node.parent!.parent, city.stage, 'must execute production buildGrid under the real stage')
    for (const zoom of [1, 1.5, 2.4]) {
      city.zoomTo(zoom)
      city.setFocus(tile.plate.x, tile.plate.y)
      const transform = tile.node.getComponent(UITransform)!
      const points = [-tile.plate.width / 2, tile.plate.width / 2].flatMap(x =>
        [-tile.plate.height / 2, tile.plate.height / 2].map(y => {
          const point = reference.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new Vec3(x, y)))
          return { x: (point.x / reference.width + .5) * 1536,
            y: (.5 - point.y / reference.height) * 1024 }
        }))
      const footprint = { left: Math.min(...points.map(p => p.x)), right: Math.max(...points.map(p => p.x)),
        top: Math.min(...points.map(p => p.y)), bottom: Math.max(...points.map(p => p.y)) }
      assert.ok(footprint.left >= clearing.left && footprint.right <= clearing.right
        && footprint.top >= clearing.top && footprint.bottom <= clearing.bottom,
        `p13 foundation reaches rocks and tree roots at height=${height}, zoom=${zoom}: ${JSON.stringify(footprint)}`)
      for (const other of city.gridTiles) {
        if (other === tile) continue
        assert.ok(Math.abs(tile.plate.x - other.plate.x) >= (tile.plate.width + other.plate.width) / 2
          || Math.abs(tile.plate.y - other.plate.y) >= (tile.plate.height + other.plate.height) / 2,
          `p13 foundation overlaps server slot ${other.plate.gridX},${other.plate.gridY}`)
      }
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    tile.node.emit('touch-start')
    const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
    const requests: unknown[] = []
    city.onUpgrade = (...args) => requests.push(args)
    city.buildPicker.choose('barracks')
    assert.deepEqual(requests, [['barracks', 3, 1]])
    city.resp = { ...city.resp, buildings: [{ ...response().buildings[0]!, id: 'p13-existing',
      configId: 'barracks', name: '兵营', gridX: 3, gridY: 1, level: 1 }] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    tile.node.emit('touch-start')
    assert.equal(city.selectedId, 'p13-existing')
    assert.equal(city.selectedTitle.string, '兵营 Lv1')
    assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)
    assert.deepEqual(tile.icon.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()),
      tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3()))
  }
})

test('#2736 同列上方铭牌不相交时，选中建筑保持layoutNameplates原位', () => {
  const height = 600
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
  city.attach({ ...response(), buildings: [...response().buildings,
    { ...response().buildings[0]!, id: 'p03-clear', configId: 'barracks', name: '兵营', gridX: 3, gridY: 0, level: 1 },
    { ...response().buildings[0]!, id: 'p25-above', configId: 'warehouse', name: '仓库', gridX: 5, gridY: 2, level: 1 },
  ] }, 0)
  city.zoomTo(1.5)
  city.viewAdjusted = true
  city.setFocus(160, -180)
  const tile = city.gridTiles.find(ref => ref.plate.gridX === 3 && ref.plate.gridY === 0)!
  const above = city.gridTiles.find(ref => ref.plate.gridX === 5 && ref.plate.gridY === 2)!
  const message = city.card.getChildByName('Message')!
  assert.equal(message.activeInHierarchy, true, 'keep the production feedback node active')
  assert.equal(message.getComponent(Label)!.string, '', 'an empty feedback slot draws no obstacle')
  const base = { ...tile.labelAnchor.position }, camera = { zoom: city.zoom,
    focusX: city.focusX, focusY: city.focusY, stage: { ...city.stage.position } }
  assert.ok(boxGap(worldBounds(tile.nameplate), worldBounds(city.selectionBar)) >= 12)
  assert.ok(boxGap(worldBounds(tile.nameplate), worldBounds(above.nameplate)) >= 4)
  tile.node.emit('touch-start')
  assert.equal(city.selectedId, 'p03-clear')
  assert.deepEqual({ ...tile.labelAnchor.position }, base,
    'a horizontally aligned caption above the selected building must not trigger a vertical relocation')
  city.render()
  assert.deepEqual({ ...tile.labelAnchor.position }, base, 'repainting a clear selection must not accumulate offsets')
  city.showBlocked('木材不足，无法升级')
  tile.node.emit('touch-start')
  city.render()
  assert.equal(message.getComponent(Label)!.string, '木材不足，无法升级')
  assert.ok(boxGap(worldBounds(tile.nameplate), worldBounds(message)) >= 8 - 1e-6,
    'a nonempty resource warning must still block the selected caption')
  assert.ok(boxGap(worldBounds(tile.nameplate), worldBounds(above.nameplate)) >= 4 - 1e-6,
    'moving away from feedback must not introduce a collision with the upper caption')
  assert.ok(boxGap(worldBounds(tile.nameplate), worldBounds(city.selectionBar)) >= 12 - 1e-6)
  city.showBlocked('')
  tile.node.emit('touch-start')
  city.render()
  assert.deepEqual({ ...tile.labelAnchor.position }, base, 'clearing feedback restores the unchanged base anchor')
  assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY, stage: { ...city.stage.position } }, camera)
})

test('#2733 保留960x360玩家镜头时p03选中铭牌避开活动详情栏', () => {
  const height = 360
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
  city.attach({ ...response(), buildings: [...response().buildings, { ...response().buildings[0]!,
    id: 'p03-existing', configId: 'barracks', name: '兵营', gridX: 3, gridY: 0, level: 1,
    status: 'UPGRADING', startedAt: 1000, totalSeconds: 900, remainingSeconds: 900,
    finishAt: 901000, progress: 0 }] }, 0)
  const tile = city.gridTiles.find(ref => ref.plate.gridX === 3 && ref.plate.gridY === 0)!
  city.zoomTo(1.5)
  city.viewAdjusted = true
  // Reuse the frozen real Chromium camera from #2731; selection must not replace the player's view.
  city.setFocus(160, -(184 - 180 - tile.plate.y * 1.5) / 1.5)
  const baseAnchor = { ...tile.labelAnchor.position }
  const camera = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
    stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }
  tile.node.emit('touch-start')

  const worldBox = (node: Node): ReturnType<typeof own> => {
    const ui = node.getComponent(UITransform)!
    const corners = [-ui.anchorX, 1 - ui.anchorX].flatMap(x =>
      [-ui.anchorY, 1 - ui.anchorY].map(y => ui.convertToWorldSpaceAR(new Vec3(x * ui.width, y * ui.height))))
    return { left: Math.min(...corners.map(point => point.x)), right: Math.max(...corners.map(point => point.x)),
      bottom: Math.min(...corners.map(point => point.y)), top: Math.max(...corners.map(point => point.y)) }
  }
  const caption = worldBox(tile.nameplate), bar = worldBox(city.selectionBar)
  assert.equal(city.selectedId, 'p03-existing')
  assert.equal(city.selectedTitle.string, '兵营 Lv1')
  assert.match(city.selectedStatus.string, /升级中/)
  assert.equal(city.selectionBar.active, true)
  const activeDetailButtons = city.selectionBar.children.filter(node => node.name.startsWith('Detail') && node.active)
  assert.ok(activeDetailButtons.length > 0, 'an active detail action must remain visible for the selected upgrading building')
  assert.ok(caption.bottom - bar.top >= 12 - 1e-6,
    'p03 production nameplate must not overlap the active SelectionBar in the preserved 960x360 camera: '
      + JSON.stringify({ caption, bar, zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
        stage: city.stage.position, viewAdjusted: city.viewAdjusted, title: city.selectedTitle.string,
        status: city.selectedStatus.string }))
  assert.notDeepEqual(tile.labelAnchor.position, baseAnchor,
    'the selected caption should move only because the live SelectionBar obscures its base position')
  assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
    stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, camera)

  const stageBeforePan = { ...city.stage.position }
  const startFocusY = city.focusY
  const overlapsWithGap = (a: ReturnType<typeof own>, b: ReturnType<typeof own>, gap: number): boolean =>
    a.left < b.right + gap && a.right > b.left - gap
    && a.bottom < b.top + gap && a.top > b.bottom - gap
  for (let panPixels = 0; panPixels <= 480; panPixels += 4) {
    city.setFocus(city.focusX, startFocusY + panPixels / city.zoom)
    const pannedCaption = worldBox(tile.nameplate)
    assert.ok(!overlapsWithGap(pannedCaption, bar, 12 - 1e-6),
      'the selected nameplate must retain 12 UI pixels around the active detail bar throughout same-size camera moves: '
        + JSON.stringify({ panPixels, pannedCaption, bar, stage: city.stage.position,
          focusX: city.focusX, focusY: city.focusY, zoom: city.zoom }))
  }
  assert.notDeepEqual({ ...city.stage.position }, stageBeforePan,
    'the same viewport must accept a real camera movement after selection')
  const cameraAfterPan = { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
    stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }

  const clearTile = city.gridTiles.find(other => other !== tile && other.nameplate.active
    && !overlaps(worldBox(other.nameplate), bar))
  assert.ok(clearTile, 'the same player camera must contain a non-overlapping building caption control')
  const clearBase = { ...clearTile!.labelAnchor.position }
  clearTile!.node.emit('touch-start')
  assert.deepEqual({ ...clearTile!.labelAnchor.position }, clearBase,
    'selecting a caption with no HUD collision must preserve the layoutNameplates anchor')
  assert.deepEqual({ ...tile.labelAnchor.position }, baseAnchor,
    'leaving p03 selection must restore its layoutNameplates anchor without accumulating offsets')
  assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
    stage: { ...city.stage.position }, viewAdjusted: city.viewAdjusted }, cameraAfterPan)
})

test('#2732 reference地形拖出默认裁口后，可见草地仍在生产舞台触摸框内并能继续拖出完整铭牌', () => {
  const height = 360
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
  city.attach({ ...response(), buildings: [...response().buildings, { ...response().buildings[0]!,
    id: 'p03-existing', configId: 'barracks', name: '兵营', gridX: 3, gridY: 0, level: 1,
    status: 'UPGRADING', startedAt: 1000, totalSeconds: 900, remainingSeconds: 900,
    finishAt: 901000, progress: 0 }] }, 0)
  const tile = city.gridTiles.find(ref => ref.plate.gridX === 3 && ref.plate.gridY === 0)!
  city.zoomTo(1.5)
  city.viewAdjusted = true
  // Frozen #2731 browser: CSS foot (729.6,176), Canvas origin (480,180), stage (-240,274).
  city.setFocus(160, -(184 - 180 - tile.plate.y * 1.5) / 1.5)
  const layoutAnchor = { ...tile.labelAnchor.position }
  tile.node.emit('touch-start')
  const stageBox = city.stage.getComponent(UITransform)!
  const containsWorld = (point: Vec3): boolean => {
    const local = stageBox.convertToNodeSpaceAR(point), epsilon = 1e-7
    return local.x >= -stageBox.anchorX * stageBox.width - epsilon
      && local.x <= (1 - stageBox.anchorX) * stageBox.width + epsilon
      && local.y >= -stageBox.anchorY * stageBox.height - epsilon
      && local.y <= (1 - stageBox.anchorY) * stageBox.height + epsilon
  }
  const worldBox = (node: Node): ReturnType<typeof own> => {
    const ui = node.getComponent(UITransform)!
    const corners = [-ui.anchorX, 1 - ui.anchorX].flatMap(x =>
      [-ui.anchorY, 1 - ui.anchorY].map(y => ui.convertToWorldSpaceAR(new Vec3(x * ui.width, y * ui.height))))
    return { left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)),
      bottom: Math.min(...corners.map(p => p.y)), top: Math.max(...corners.map(p => p.y)) }
  }
  assert.ok(!overlaps(worldBox(tile.nameplate), worldBox(city.selectionBar)),
    'the selected caption must clear its active detail bar before the player continues the drag')
  assert.notDeepEqual({ ...tile.labelAnchor.position }, layoutAnchor,
    'only the live selection collision may temporarily move this caption from its layoutNameplates anchor')
  // The real mouse starts at CSS (595.2,180), so this is (115.2,0) in the centered Card.
  const start = new Vec3(115.2, 0)
  assert.ok(containsWorld(start), 'visible grass at the frozen p03 drag start is outside the production CityStage UITransform: '
    + JSON.stringify({ stage: city.stage.position, stageWidth: stageBox.width, stageHeight: stageBox.height, start }))
  const touch = (y: number) => ({ getAllTouches: () => [{ getUILocation: () => ({ x: start.x, y }) }],
    getUILocation: () => ({ x: start.x, y }) })
  city.stage.emit('touch-start', touch(start.y))
  city.stage.emit('touch-move', touch(start.y + 26))
  assert.equal(overlaps(worldBox(tile.nameplate), worldBox(city.selectionBar)), false,
    'actual single-pointer continuation must bring the complete caption above SelectionBar')
  assert.ok(Math.abs(tile.labelAnchor.position.x - layoutAnchor.x) < 1e-7,
    'selection clearance must not shift the caption horizontally from its layoutNameplates anchor')
  assert.equal(city.selectedId, 'p03-existing')
  assert.equal(city.selectedTitle.string, '兵营 Lv1')
  assert.equal(city.zoom, 1.5)
  assert.equal(city.viewAdjusted, true)
  assert.ok(Math.abs(city.stage.position.y - 300) < 1e-7)
  for (const zoom of [1, 1.5, 2.4]) {
    city.zoomTo(zoom)
    for (const sign of [-1, 1]) {
      city.setFocus(sign * 100000, sign * 100000)
      for (const x of [-480, 0, 480]) for (const y of [-height / 2, 0, height / 2]) {
        assert.ok(containsWorld(new Vec3(x, y)), `visible map must remain draggable at zoom=${zoom}, sign=${sign}, x=${x}, y=${y}`)
      }
    }
  }
})

test('reference真实setup让地形与格位共用登记比例，zoom1可以拖入裁口外但不露底', () => {
  const city = terrainCity(true, true)
  const image = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
  assert.equal(city.sceneLayout.scale, 0.96, '不能继续用320高contain比例缩小锚点')
  assert.equal(image.width, 960)
  assert.ok(Math.abs(image.height - 640) < 1e-7)
  city.zoom = 1
  city.setFocus(100000, -100000)
  assert.equal(Math.abs(city.stage.position.x), 0)
  assert.ok(Math.abs(city.stage.position.y - 160) < 1e-7, '原图裁口之外的160px地形必须可拖入')
  assert.ok(city.stage.position.y - image.height / 2 <= -160 + 1e-7)
  assert.ok(city.stage.position.y + image.height / 2 >= 160 - 1e-7)
  city.setFocus(-100000, 100000)
  assert.ok(Math.abs(city.stage.position.y + 160) < 1e-7)
  assert.ok(Math.abs(city.focusY - 160) < 1e-7, 'focus和舞台必须使用同一地形边界')
})

test('reference frame缺失或贴图失败都回落contain与视口夹取，不沿用失败前的地形尺寸', () => {
  for (const frameAvailable of [false, true]) {
    const city = terrainCity(frameAvailable, false)
    assert.equal(city.sceneLayout.scale, 320 / 625)
    city.zoom = 1
    city.setFocus(100000, -100000)
    assert.equal(Math.abs(city.stage.position.x), 0)
    assert.equal(Math.abs(city.stage.position.y), 0)
  }
})

test('生产setFocus夹取遵守真实地形四边，显式夹取回1后清除不可见空拖累计', () => {
  const city = terrainCity(true, true)
  for (const zoom of [1, 1.3, 1.6, 1.9, 2.2, 2.4]) {
    city.zoom = zoom
    for (const sign of [-1, 1]) {
      city.setFocus(sign * 100000, sign * 100000)
      const image = city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!
      const left = city.stage.position.x - image.width * zoom / 2
      const right = city.stage.position.x + image.width * zoom / 2
      const bottom = city.stage.position.y - image.height * zoom / 2
      const top = city.stage.position.y + image.height * zoom / 2
      assert.ok(left <= -480 + 1e-7 && right >= 480 - 1e-7)
      assert.ok(bottom <= -160 + 1e-7 && top >= 160 - 1e-7)
      assert.ok(Math.abs(bottom + 160) < 1e-7 || Math.abs(top - 160) < 1e-7,
        '极限拖动应能贴到真实原图边缘，不能提前夹在视口尺寸')
    }
  }
  city.zoom = 1
  city.setFocus(city.focusX, city.focusY)
  assert.equal(Math.abs(city.focusX), 0)
  assert.ok(Math.abs(Math.abs(city.focusY) - 160) < 1e-7)
})

test('生产zoomTo放大拖边后缩回1，小拖立即移动，再放大不恢复隐藏focus', () => {
  for (const sign of [-1, 1]) {
    const city = terrainCity(true, true)
    city.zoomTo(2.4)
    city.setFocus(sign * 100000, sign * 100000)
    city.zoomTo(1)
    const visibleY = city.stage.position.y
    // 与生产拖动一致：基于当前focus加一个设计像素，不能先手动setFocus替zoomTo夹取。
    city.setFocus(city.focusX - sign, city.focusY - sign)
    assert.ok(Math.abs(city.stage.position.y - (visibleY + sign)) < 1e-7,
      '缩小后第一像素小拖必须立即生效，不能先消耗隐藏focus')
    const draggedY = city.stage.position.y
    city.zoomTo(2.4)
    assert.ok(Math.abs(city.stage.position.y / city.zoom - draggedY) < 1e-7,
      '再放大应保持小拖后的地形焦点')
    assert.ok(Math.abs(city.focusX) < 1e-7, '缩到1时横向隐藏focus必须清零')
  }
})
function action(city: CityHarness, name: string): Node { const node = city.selectionBar.getChildByName(name); assert.ok(node); return node }
test('收割入口在无权威回执或未解锁时只打开资源教学，服务端开启后才发送批量请求', () => {
  const { city } = setup()
  let tutorials = 0
  const requests: Array<string | null> = []
  city.openResourceTutorial = () => { tutorials++ }
  city.onCollect = id => requests.push(id)
  const button = city.node.getChildByName('CollectAllButton')!
  assert.ok(button)
  button.emit('touch-start'); assert.equal(tutorials, 1); assert.deepEqual(requests, [])
  city.attachHarvestLearning({ resources: [], collectAllUnlocked: false,
    unlockReason: '请先逐种手动采集木材、石料、铁矿、粮草。', requiredMainLevel: 5, serverNow: 1000 })
  assert.equal(button.getChildByName('Caption')!.getComponent(Label)!.string, '资源教学')
  button.emit('touch-start'); assert.equal(tutorials, 2); assert.deepEqual(requests, [])
  // 用不同阈值反证客户端没有硬编码等级：只消费服务端最终结论。
  city.attachHarvestLearning({ resources: [], collectAllUnlocked: true,
    unlockReason: '资源教学完成，一键收割已开启。', requiredMainLevel: 99, serverNow: 1000 })
  assert.equal(button.getChildByName('Caption')!.getComponent(Label)!.string, '一键收割')
  button.emit('touch-start'); assert.deepEqual(requests, [null]); assert.equal(tutorials, 2)
})

test('建筑已空闲时也根据服务端的待确认产出显示手动收割键，不以本地计时冒充学习状态', () => {
  const { city } = setup()
  city.attachHarvestLearning({ resources: [{ type: 'WOOD', name: '木材', description: '测试服务端说明',
    manualRequired: true, manuallyCollected: false, collectableBuildingId: 'bld_main_city' }],
    collectAllUnlocked: false, unlockReason: '手动教学未完成', requiredMainLevel: 5, serverNow: 1000 })
  assert.equal(action(city, 'DetailCollectButton').active, true)
  const sent: Array<string | null> = []; city.onCollect = id => sent.push(id)
  action(city, 'DetailCollectButton').emit('touch-start'); assert.deepEqual(sent, ['bld_main_city'])
  city.attachHarvestLearning({ resources: [], collectAllUnlocked: false,
    unlockReason: '暂无可确认产出', requiredMainLevel: 5, serverNow: 1000 })
  assert.equal(action(city, 'DetailCollectButton').active, false)
})
function main(city: CityHarness): BuildingRow { const row = city.panel.rows.find(row => row.id === 'bld_main_city'); assert.ok(row); return row }
function empty(city: CityHarness): Node { const node = city.gridTiles.find(tile => tile.plate.gridX === 1 && tile.plate.gridY === 2)?.node; assert.ok(node); return node }
const buildMarkerCommands = ['ellipse', 'fill', 'ellipse', 'stroke', 'moveTo', 'lineTo', 'moveTo', 'lineTo', 'stroke']
function assertPainted(city: PainterCity, painted: boolean): void {
  for (const tile of city.gridTiles) {
    assert.deepEqual(tile.graphics.calls.map(call => call.name), painted ? buildMarkerCommands : [], tile.node.name)
    assert.equal(tile.node.hasEventListener('touch-start'), painted)
  }
}
function replaceExactlyOnce(source: string, before: string, after: string, label: string): string {
  const count = source.split(before).length - 1
  assert.equal(count, 1, `${label} mutation anchor must match once`)
  return source.replace(before, after)
}
function own(node: Node): { left: number; right: number; bottom: number; top: number } { const ui = node.getComponent(UITransform)!; let x = node.position.x, y = node.position.y; for (let p = node.parent; p; p = p.parent) { x += p.position.x; y += p.position.y } return { left: x - ui.anchorX * ui.width, right: x + (1 - ui.anchorX) * ui.width, bottom: y - ui.anchorY * ui.height, top: y + (1 - ui.anchorY) * ui.height } }
function overlaps(a: ReturnType<typeof own>, b: ReturnType<typeof own>): boolean { return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom }
function productionOpenCity(nav: { show(key: string): void }): () => void {
  const source = readFileSync(path.join(scene, 'GameBootstrap.ts'), 'utf8'), ast = ts.createSourceFile('GameBootstrap.ts', source, ts.ScriptTarget.ES2020, true)
  let callback: ts.Expression | undefined
  const scan = (node: ts.Node): void => { if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.expression.getText(ast) === 'army' && node.left.name.text === 'onOpenCity') callback = node.right; ts.forEachChild(node, scan) }
  scan(ast); assert.ok(callback, 'production army.onOpenCity is required')
  const code = ts.transpileModule('exports.callback = (function () { return (' + callback.getText(ast) + ') }).call(host)', { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, exports: Record<string, unknown> = {}
  runInNewContext(code, { exports, host: { nav } }); return exports.callback as () => void
}
test('Guide1主城3遗留选中仍有真实建造事件，原升级继续可用', () => {
  const { city } = setup(); assert.equal(city.selectedId, 'bld_main_city'); assert.equal(main(city).level, 3)
  assert.equal(action(city, 'DetailBuildButton').active, true); assert.equal(action(city, 'DetailBuildButton').hasEventListener('touch-start'), true)
  const upgrades: string[] = []; city.onUpgrade = id => upgrades.push(id); action(city, 'DetailUpgradeButton').emit('touch-start'); assert.deepEqual(upgrades, ['main_city'])
})
test('真实Army生产导航回城保留主3，Army服务端步骤自然隐藏且建造可达', () => {
  const { city, view } = setup(), font = exportsFor('UiFont', {})
  const Army = exportsFor('ArmyPanelView', { ...font, view, sys: { isBrowser: false }, applyCommandButton: () => true })['ArmyPanelView'] as new () => { node: Node; onLoad(): void; onOpenCity: (() => void) | null }
  const army = new Army(); army.onLoad()
  const table = JSON.parse(readFileSync(path.join(repo, 'contract/config/guide.json'), 'utf8')) as { version: number; rows: GuideStepView[] }, step = table.rows.find(row => row.panelKey === 'army'); assert.ok(step)
  const driver = GuideDriver.from({ version: String(table.version), applies: true, nextStepIndex: step.stepIndex, steps: [step], serverNow: 0 }); assert.ok(driver)
  let current = 'army'; army.onOpenCity = productionOpenCity({ show: key => { current = key; city.render() } })
  army.node.getChildByName('OpenCityButton')!.emit('touch-start')
  assert.equal(current, 'city'); assert.equal(driver.frameFor(current), null); assert.equal(driver.finished, false)
  assert.equal(city.selectedId, 'bld_main_city'); assert.equal(action(city, 'DetailBuildButton').active, true)
})
test('真实buildMode挂空地事件，服务端兵营候选只走既有placement回调', () => {
  const { city } = setup(), calls: Array<{ id: string; x: number | undefined; y: number | undefined }> = []; city.onUpgrade = (id, x, y) => calls.push({ id, x, y })
  action(city, 'DetailBuildButton').emit('touch-start'); assert.equal(city.buildMode, true)
  assert.equal(empty(city).hasEventListener('touch-start'), true); empty(city).emit('touch-start')
  assert.equal(city.selectionBar.active, false); assert.equal(city.buildPicker.active, true); assert.equal(city.buildPicker.options[0]?.label, '兵营')
  city.buildPicker.choose(city.buildPicker.options[0]!.id)
  assert.deepEqual(calls, [{ id: 'barracks', x: 1, y: 2 }]); assert.equal(city.buildMode, false)
})
test('选择器取消恢复原主3/升级/建造，退出后的空地不继续建造', () => {
  const { city } = setup(); let writes = 0; city.onUpgrade = () => writes++
  action(city, 'DetailBuildButton').emit('touch-start'); empty(city).emit('touch-start'); city.buildPicker.hide()
  assert.equal(city.buildMode, false); assert.equal(city.selectedId, 'bld_main_city'); assert.equal(city.selectedTitle.string, '主城 Lv3')
  assert.equal(action(city, 'DetailUpgradeButton').active, true); assert.equal(action(city, 'DetailBuildButton').active, true)
  assert.equal(empty(city).hasEventListener('touch-start'), false); empty(city).emit('touch-start'); assert.equal(writes, 0)
})
test('#2729选地提示只在选地阶段显示，确认取消回建筑和数据刷新均清理且不改玩家镜头', () => {
  for (const exit of ['confirm', 'cancel', 'picker-close', 'select-building', 'attach'] as const) {
    const { city } = setup(600)
    const message = city.node.getChildByName('Message')!.getComponent(Label)!
    const camera = [city.zoom, city.focusX, city.focusY, city.viewAdjusted]
    const writes: unknown[] = []
    city.onUpgrade = (...args) => writes.push(args)
    action(city, 'DetailBuildButton').emit('touch-start')
    assert.equal(message.string, '请选择一块空地', exit)
    assert.equal(city.buildMode, true)
    if (exit === 'confirm' || exit === 'picker-close') {
      empty(city).emit('touch-start')
      assert.equal(city.buildPicker.active, true)
      assert.equal(message.string, '', 'after a plot is chosen the instruction must yield to the picker')
      if (exit === 'confirm') city.buildPicker.choose('barracks')
      else city.buildPicker.hide()
    } else if (exit === 'cancel') action(city, 'DetailBuildButton').emit('touch-start')
    else if (exit === 'attach') city.attach(response(), 0)
    else city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!.node.emit('touch-start')
    assert.equal(message.string, '', exit + ' must not leave the obsolete gold instruction')
    assert.equal(city.buildMode, false, exit)
    assert.deepEqual([city.zoom, city.focusX, city.focusY, city.viewAdjusted], camera, exit)
    assert.deepEqual(writes, exit === 'confirm' ? [['barracks', 1, 2]] : [], exit)
  }
})
test('#2729退出选地不清掉真实资源不足反馈，包括与提示相同文本的外部反馈', () => {
  for (const text of ['资源不足', '请选择一块空地']) {
    for (const exit of ['cancel', 'picker-close', 'select-building', 'attach'] as const) {
      const { city } = setup(360)
      const message = city.node.getChildByName('Message')!.getComponent(Label)!
      action(city, 'DetailBuildButton').emit('touch-start')
      city.showBlocked(text)
      const warning = message.color
      if (exit === 'picker-close') {
        empty(city).emit('touch-start')
        assert.equal(message.string, text, 'picker must retain feedback from the common error channel')
        city.buildPicker.hide()
      } else if (exit === 'cancel') action(city, 'DetailBuildButton').emit('touch-start')
      else if (exit === 'attach') city.attach(response(), 0)
      else city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!.node.emit('touch-start')
      assert.equal(message.string, text, exit)
      assert.equal(message.color, warning, exit)
      assert.equal(city.buildMode, false, exit)
    }
  }
})
test('负控：删除建造模式标记后现有绘制判据必须变红', () => {
  const city = setupPainter(600, source => replaceExactlyOnce(source,
    'if (this.buildMode) {\n        graphics.fillColor =',
    'if (false && this.buildMode) {\n        graphics.fillColor =',
    'build marker'))
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, true)
  assert.throws(() => assertPainted(city, true), error => error instanceof assert.AssertionError,
    'the positive draw assertion must detect the removed build marker')
})
test('负控：退出建造模式漏清理后现有清理判据必须变红', () => {
  const city = setupPainter(600, source => replaceExactlyOnce(source,
    'const graphics = tile.graphics\n    graphics.clear()',
    'const graphics = tile.graphics\n    if (row !== null || this.buildMode) graphics.clear()',
    'build cleanup'))
  action(city, 'DetailBuildButton').emit('touch-start')
  assertPainted(city, true)
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, false)
  assert.throws(() => assertPainted(city, false), error => error instanceof assert.AssertionError,
    'the teardown assertion must detect the stale build marker')
})
test('生产空地绘制只在建造模式出现，重复重绘不累积且确认/取消/关闭都会清理并解绑', () => {
  const chosen = setupPainter(), tile = chosen.gridTiles.find(ref => ref.plate.gridX === 1 && ref.plate.gridY === 2)!
  assertPainted(chosen, false)
  action(chosen, 'DetailBuildButton').emit('touch-start')
  assert.equal(chosen.buildMode, true); assertPainted(chosen, true)
  assert.deepEqual(tile.graphics.calls, [
    { name: 'ellipse', args: [0, 0, 24, 11] },
    { name: 'fill', args: [], color: new Color(41, 32, 20, 176) },
    { name: 'ellipse', args: [0, 0, 24, 11] },
    { name: 'stroke', args: [] },
    { name: 'moveTo', args: [-7, 0] },
    { name: 'lineTo', args: [7, 0] },
    { name: 'moveTo', args: [0, -7] },
    { name: 'lineTo', args: [0, 7] },
    { name: 'stroke', args: [] },
  ])
  const once = chosen.gridTiles.map(ref => ref.graphics.calls.map(call => ({ ...call, args: [...call.args] })))
  chosen.render(); chosen.render()
  assert.deepEqual(chosen.gridTiles.map(ref => ref.graphics.calls), once)
  tile.node.emit('touch-start'); assert.equal(chosen.buildPicker.active, true)
  const placements: Array<{ id: string; x: number | undefined; y: number | undefined }> = []
  chosen.onUpgrade = (id, x, y) => placements.push({ id, x, y })
  chosen.buildPicker.choose(chosen.buildPicker.options[0]!.id)
  assert.deepEqual(placements, [{ id: 'barracks', x: 1, y: 2 }])
  assert.equal(chosen.buildMode, false); assertPainted(chosen, false)

  const cancelled = setupPainter()
  action(cancelled, 'DetailBuildButton').emit('touch-start'); assertPainted(cancelled, true)
  action(cancelled, 'DetailBuildButton').emit('touch-start')
  assert.equal(cancelled.buildMode, false); assertPainted(cancelled, false)

  const hidden = setupPainter()
  action(hidden, 'DetailBuildButton').emit('touch-start'); empty(hidden).emit('touch-start')
  assertPainted(hidden, true)
  hidden.buildPicker.hide()
  assert.equal(hidden.buildMode, false); assertPainted(hidden, false)
})
test('选地可取消恢复原选择，秒级render不丢目标或发请求', () => {
  const { city } = setup(); let writes = 0; city.onUpgrade = () => writes++
  action(city, 'DetailBuildButton').emit('touch-start'); city.render(); city.render()
  assert.equal(action(city, 'DetailBuildButton').getChildByName('Caption')?.getComponent(Label)?.string, '取消建造')
  action(city, 'DetailBuildButton').emit('touch-start'); assert.equal(city.buildMode, false); assert.equal(city.selectedId, 'bld_main_city'); assert.equal(writes, 0)
})
test('无服务端buildOptions不造候选，存量升级仍可用', () => {
  const { city } = setup(); city.resp.buildOptions = []; city.panel = buildCityPanel(city.resp, 0, 1000); city.render()
  assert.equal(action(city, 'DetailBuildButton').active, false); assert.equal(action(city, 'DetailBuildButton').hasEventListener('touch-start'), false)
  assert.equal(action(city, 'DetailUpgradeButton').active, true); assert.equal(city.selectedId, 'bld_main_city')
})
test('短屏/常规屏入口自身盒在净区并避开研究/升级，主题child文字完整容纳', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city, commands } = setup(height), build = action(city, 'DetailBuildButton'), box = own(build), tech = city.node.getChildByName('TechOpenButton')!
    assert.ok(commands.includes('DetailBuildButton'))
    assert.ok(box.left >= -480 + city.safeInsets.left && box.right <= 480 - city.safeInsets.right && box.bottom >= -height / 2 + city.safeInsets.bottom + 76 && box.top <= height / 2 - city.safeInsets.top)
    assert.equal(overlaps(box, own(tech)), false); assert.equal(overlaps(box, own(action(city, 'DetailUpgradeButton'))), false)
    const caption = build.getChildByName('Caption')!, label = caption.getComponent(Label)!, text = own(caption)
    assert.equal(caption.parent, build); assert.equal(label.string, '建造'); assert.equal(label.enableWrapText, false); assert.ok(label.lineHeight < 40)
    assert.ok(text.left >= box.left && text.right <= box.right && text.bottom >= box.bottom && text.top <= box.top)
  }
})
test('详情动作完整盒与固定缩放键留有净隙，标题状态不侵入最左动作', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height)
    const zoomKeys = ['ZoomInButton', 'ZoomOutButton'].map(name => city.node.getChildByName(name)!)
    const names = ['DetailUpgradeButton', 'DetailCollectButton', 'DetailSpeedAdButton',
      'DetailSpeedGoldButton', 'DetailPauseButton', 'DetailResumeButton', 'DetailCancelButton']
    for (const name of names) {
      const box = own(action(city, name))
      assert.ok(box.left >= -480 + city.safeInsets.left, name + ' exceeds safe left edge')
      for (const key of zoomKeys) {
        assert.ok(own(key).left - box.right >= 8, name + ' needs a full-box gap before ' + key.name)
      }
    }
    const first = own(action(city, 'DetailUpgradeButton'))
    for (const text of [city.selectedTitle.node, city.selectedStatus.node]) {
      assert.ok(first.left - own(text).right >= 8, text.name + ' extends into the first action')
    }
  }
})
test('缺主题仍有Graphics同入口，选中升级状态也不丢建造/取消', () => {
  const { city } = setup(443.6018957345971, false), button = action(city, 'DetailBuildButton'); assert.ok(button.getComponent(Graphics))
  const upgrading = { ...main(city), upgrading: true, countdownText: '01:00', progressText: '0%' }; city.panel = { ...city.panel, rows: [upgrading] }; city.selectedId = upgrading.id; city.render()
  assert.equal(button.active, true); button.emit('touch-start'); assert.equal(city.buildMode, true); button.emit('touch-start'); assert.equal(city.selectedId, upgrading.id)
})
test('真实City标签不继承40行高：限宽标题/状态/队列/资源保持字号，caption自身盒在按钮内', () => {
  const { city } = setup(), labels: Label[] = []
  const scan = (node: Node): void => { const label = node.getComponent(Label); if (label !== null) labels.push(label); node.children.forEach(scan) }; scan(city.node)
  for (const label of labels) {
    const box = label.node.getComponent(UITransform)!
    assert.equal(label.lineHeight, label.fontSize + 6, label.node.name + ' inherits the engine default 40')
    assert.ok(box.height >= label.lineHeight, label.node.name + ' box must hold its configured line height')
    if (label.overflow === Label.Overflow.SHRINK) {
      const scale = 2.6375, raw = Math.floor(label.fontSize * scale * Math.min(1, box.height / label.lineHeight))
      assert.equal(raw, Math.floor(label.fontSize * scale), 'Synthetic line-height-only SHRINK model must preserve target size; actual native fonts remain separate')
    }
    if (label.node.name === 'Caption') {
      const button = label.node.parent!; assert.equal(label.enableWrapText, false)
      assert.ok(box.width > 0 && box.width <= button.getComponent(UITransform)!.width)
      assert.ok(box.height <= button.getComponent(UITransform)!.height)
    }
  }
})
test('字号恢复后normal-short Header/Queue/资源自身盒分开，消息避研究/建造并完整在净区', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height), header = city.node.getChildByName('Header')!, queue = city.node.getChildByName('Queue')!, collect = city.node.getChildByName('CollectAllButton')!
    assert.equal(overlaps(own(header), own(queue)), false); assert.equal(overlaps(own(header), own(collect)), false); assert.equal(overlaps(own(queue), own(collect)), false)
    const plate = own(city.node.getChildByName('ResourcePlate')!), first = city.node.getChildByName('Resource-0-0')!
    assert.ok(own(queue).bottom - own(first).top >= 4)
    const resources = city.node.children.filter(node => node.name.startsWith('Resource-'))
    assert.equal(resources.length, 6)
    for (const [index, node] of resources.entries()) {
      const box = own(node)
      assert.ok(box.left >= plate.left && box.right <= plate.right && box.top <= plate.top && box.bottom >= plate.bottom)
      for (const previous of resources.slice(0, index)) assert.equal(overlaps(box, own(previous)), false)
    }
    const message = own(city.node.getChildByName('Message')!)
    assert.equal(overlaps(message, own(action(city, 'DetailBuildButton'))), false); assert.equal(overlaps(message, own(city.node.getChildByName('TechOpenButton')!)), false)
    assert.ok(message.left >= -480 + city.safeInsets.left && message.right <= 480 - city.safeInsets.right && message.bottom >= -height / 2 + city.safeInsets.bottom + 76 && message.top <= height / 2 - city.safeInsets.top)
    assert.equal(overlaps(own(city.node.getChildByName('ResourcePlate')!), own(action(city, 'DetailBuildButton'))), false)
    assert.equal(overlaps(own(city.node.getChildByName('ResourcePlate')!), own(city.node.getChildByName('TechOpenButton')!)), false)
    const title = own(city.selectionBar.getChildByName('SelectedTitle')!), status = own(city.selectionBar.getChildByName('SelectedStatus')!), bar = own(city.selectionBar)
    assert.ok(title.bottom - status.top >= 4, 'Selected title and status require an own-box gap')
    assert.ok(title.top <= bar.top && status.bottom >= bar.bottom)
  }
})

test('城市顶栏合并标题与队列，六资源保列宽且消息宽度不依赖资源板', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height)
    const top = height / 2 - city.safeInsets.top
    const header = own(city.node.getChildByName('Header')!)
    const queue = own(city.node.getChildByName('Queue')!)
    const plate = own(city.node.getChildByName('ResourcePlate')!)
    assert.equal((header.top + header.bottom) / 2, (queue.top + queue.bottom) / 2,
      'Header and queue must share the first row above the building captions')
    assert.ok(plate.bottom >= top - 98 - 1e-7,
      'Expanded resources must stay in the compact two-row header')
    const resources = city.node.children.filter(node => node.name.startsWith('Resource-'))
    assert.equal(resources.length, 6)
    assert.equal(new Set(resources.map(node => own(node).top)).size, 2)
    assert.ok(resources.every(node => own(node).right - own(node).left >= 100),
      'Resource text boxes must retain at least the previous 110px column minus its 10px gutter')
    const bottom = -height / 2 + city.safeInsets.bottom + 76
    const guide = guideBubbleLayout({ x: -480 + city.safeInsets.left, y: bottom,
      width: 960 - city.safeInsets.left - city.safeInsets.right,
      height: top - bottom }, 960, height, 'city',
    { width: 420, height: 150, margin: 24, buttonWidth: 150 })
    assert.ok(plate.right <= guide.x - guide.width / 2 - 8)
    for (const name of ['Message', 'ResourceOverflow']) {
      assert.ok(own(city.node.getChildByName(name)!).right - own(city.node.getChildByName(name)!).left >= 160,
        name + ' must retain a usable lower slot independently of the six resource columns')
    }
  }
})

function fifteenBuildings(): CityListResp {
  const rows: Array<[string, string, number, number]> = [
    ['main_city', '主城', 3, 3], ['lumber_camp', '伐木场', 0, 0], ['quarry', '采石场', 1, 0],
    ['iron_mine', '铁矿场', 4, 0], ['farm', '农田', 2, 0], ['barracks', '兵营', 0, 1],
    ['warehouse', '仓库', 5, 0], ['stable', '马厩', 1, 1], ['archery_range', '箭场', 4, 1],
    ['drill_ground', '校场', 0, 2], ['siege_workshop', '攻城工坊', 5, 1], ['hospital', '医院', 1, 2],
    ['academy', '学院', 4, 2], ['embassy', '使馆', 5, 2], ['wall', '城墙', 0, 3],
  ]
  return { ...response(), buildings: rows.map(([configId, name, gridX, gridY]) => ({
    ...response().buildings[0]!, id: 'fixture_' + configId, configId, name, gridX, gridY,
    level: configId === 'main_city' ? 16 : 1,
  })) }
}

// 覆盖最矮屏、手机折算高度、字号与资源栏换档两侧，以及原来 640 以上的放大跳变。
const overviewHeights = [360, 361, 390, 443.6018957345971, 444, 462, 463, 479, 480, 483, 484, 512, 539, 540, 600, 640, 641]

for (const [side, farmX, barracksX, barracksY] of [['西', 1, 2, 5], ['东', 3, 4, 4]] as const) {
  for (const height of overviewHeights) {
    test('#2846 ' + side + '侧相邻农田和兵营在总览与详情间可以直接换选 ' + height, () => {
      const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
        { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
      const base = fifteenBuildings()
      const buildings = base.buildings.filter(row => ['main_city', 'farm', 'barracks'].includes(row.configId))
        .map(row => row.configId === 'farm' ? { ...row, gridX: farmX, gridY: 4 }
          : row.configId === 'barracks' ? { ...row, gridX: barracksX, gridY: barracksY } : row)
      city.attach({ ...base, buildings }, 0)
      const farm = city.gridTiles.find(tile => tile.nameLabel.string === '农田')!
      const barracks = city.gridTiles.find(tile => tile.nameLabel.string === '兵营')!
      const build = action(city, 'DetailBuildButton')
      const background = city.selectionBar.getChildByName('SelectionBarBackground')!
      const pickBase = (tile: PainterTile, type: string) => {
        const point = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
        assertRoundedFootClear(tile, height)
        for (const node of [background, build, city.card.getChildByName('TechOpenButton')!]) {
          if (!node.activeInHierarchy) continue
          const box = worldBounds(node)
          assert.ok(point.y > box.top || point.y < box.bottom || point.x < box.left || point.x > box.right,
            node.name + ' 截获 ' + type + ' ' + JSON.stringify({ point, box }))
        }
        tile.node.emit('touch-start', { getUILocation: () => point })
        assert.equal(city.selectedId, 'fixture_' + type)
        assert.equal(city.buildMode, false)
      }
      if (height === 360 || height === 390) {
        const overview = city.zoom
        city.card.getChildByName('ZoomInButton')!.emit('touch-start')
        assert.ok(city.zoom > overview)
        city.card.getChildByName('ZoomOutButton')!.emit('touch-start')
        assert.ok(Math.abs(city.zoom - overview) < 1e-6)
      }
      for (const tile of [farm, barracks, farm]) {
        assert.ok(tile.labelAnchor.activeInHierarchy, tile.nameLabel.string + ' 换选前铭牌被隐藏')
        tile.labelAnchor.emit('touch-start')
        assert.equal(city.selectedId, tile === farm ? 'fixture_farm' : 'fixture_barracks')
        for (const other of city.gridTiles.filter(item => item.icon.active)) {
          assert.ok(other.labelAnchor.activeInHierarchy, other.nameLabel.string + ' 换选后铭牌被隐藏')
          assert.ok(!overlaps(worldBounds(other.nameplate), worldBounds(background)), other.nameLabel.string)
        }
      }
      const blank = { target: city.stage, getAllTouches: () => [], getUILocation: () => ({ x: -260, y: 40 }) }
      city.stage.emit('touch-start', blank)
      city.stage.emit('touch-end', blank)
      assert.equal(city.selectedId, null)
      pickBase(farm, 'farm')
      city.render()
      pickBase(barracks, 'barracks')
      pickBase(farm, 'farm')
      assert.ok(build.activeInHierarchy && !overlaps(worldBounds(build), worldBounds(city.selectedTitle.node)))
      build.emit('touch-start')
      assert.equal(city.buildMode, true)
      build.emit('touch-start')
      assert.equal(city.selectedId, 'fixture_farm')
      const icon = worldBounds(barracks.icon)
      const foot = farm.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      assert.equal(buildingArtContains('barracks', (foot.x - icon.left) / (icon.right - icon.left),
        (icon.top - foot.y) / (icon.top - icon.bottom)), false, '兵营实色盖住农田基座')
    })
  }
}

test('#2838 满城东田埂在默认镜头和总览下，后绘楼体遮住的实色面积不超过 20%', () => {
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true) as PainterCity & TerrainCity
  const resp = fifteenBuildings()
  city.attach(resp, 0)
  const grid = city.stage.getChildByName('CityGrid')!
  for (const zoom of [city.zoom, 0.6]) {
    city.zoomTo(zoom)
    // 按实际脚点、道路限幅后的绘制尺寸和兄弟顺序取并集。城门是独立裁片，另由全城 PNG 探针复核。
    const art = resp.buildings.filter(row => row.configId !== 'wall').map(row => {
      const tile = city.gridTiles.find(t => t.plate.gridX === row.gridX && t.plate.gridY === row.gridY)!
      const order = grid.children.indexOf(tile.node)
      assert.ok(order >= 0 && tile.icon.activeInHierarchy, row.name)
      const { left, right, top, bottom } = worldBounds(tile.icon)
      return { id: row.configId, order, left, right, top, bottom,
        contains: (x: number, y: number) => buildingArtContains(row.configId,
          (x - left) / (right - left), (top - y) / (top - bottom)) }
    })
    const mine = art.find(a => a.id === 'iron_mine')!
    const front = art.filter(a => a.order > mine.order)
    // 与 1440×900 Web 采样一致，每个设计单位 1.5 个屏幕像素，取像素中心。
    let total = 0, blocked = 0
    for (let x = Math.floor(mine.left * 1.5) + .5; x < mine.right * 1.5; x++) {
      for (let y = Math.floor(mine.bottom * 1.5) + .5; y < mine.top * 1.5; y++) {
        if (!mine.contains(x / 1.5, y / 1.5)) continue
        total++
        if (front.some(a => a.contains(x / 1.5, y / 1.5))) blocked++
      }
    }
    assert.ok(total > 0 && blocked * 5 <= total, '铁矿场 zoom=' + zoom + ' 遮挡 ' + blocked + '/' + total)
  }
})

function assertNameplateLayout(city: PainterCity & TerrainCity): void {
  const zoom = city.stage.scale.x, stageX = city.stage.position.x, stageY = city.stage.position.y
  const screen = (tile: PainterTile, original = false): ReturnType<typeof own> => {
    const position = original ? tile.plate : tile.labelAnchor.position
    const scale = tile.labelAnchor.scale.x
    const halfWidth = tile.nameplate.getComponent(UITransform)!.width / 2
    return { left: (position.x - (halfWidth + 8) * scale) * zoom + stageX, right: (position.x + halfWidth * scale) * zoom + stageX,
      bottom: (position.y - 31 * scale) * zoom + stageY, top: (position.y - 2.5 * scale) * zoom + stageY }
  }
  const expanded = city.selectionBar.getChildByName('SelectionBarBackground')!.active
  const bar = own(city.selectionBar)
  const viewport = { left: -480 + 4, right: 480 - 4,
    bottom: (expanded ? bar.top : bar.bottom) + 4,
    top: city.contentHeight / 2 - city.safeInsets.top }
  const hud = ['ResourcePlate', 'Header', 'Queue', 'ResourceToggleButton', 'ReturnMainCityButton',
    'CollectAllButton', 'TechOpenButton'].map(name => own(city.card.getChildByName(name)!))
  if (expanded) hud.push(bar)
  const area = (box: ReturnType<typeof own>): number => Math.max(0, Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left))
    * Math.max(0, Math.min(box.top, viewport.top) - Math.max(box.bottom, viewport.bottom))
  const active = city.gridTiles.filter(tile => tile.labelAnchor.active)
  const visible = active.filter(tile => overlaps(screen(tile, true), viewport))
  assert.ok(visible.length >= 6, 'The real fifteen-building fixture must exercise multiple visible captions')
  for (const tile of visible) {
    const box = screen(tile), label = tile.nameLabel.string + ' at height ' + city.contentHeight
    assert.ok(area(box) + 1e-7 >= area(screen(tile, true)), label + ' must retain its originally visible area')
    assert.ok(hud.every(obstacle => !overlaps(box, obstacle)), label + ' overlaps a HUD box '
      + JSON.stringify({ box, obstacles: hud.filter(obstacle => overlaps(box, obstacle)),
        captions: visible.map(other => ({ name: other.nameLabel.string, original: screen(other, true), placed: screen(other) })) }))
    assert.ok(Math.abs(tile.labelAnchor.position.x - tile.plate.x) <= 96
      && Math.abs(tile.labelAnchor.position.y - tile.plate.y) <= 96, label + ' must stay close to its own building')
  }
  for (const [index, tile] of active.entries()) {
    for (const other of active.slice(0, index)) assert.equal(overlaps(screen(tile), screen(other)), false,
      tile.nameLabel.string + ' overlaps ' + other.nameLabel.string + ' at height ' + city.contentHeight)
  }
}

// 原图路段内插取样，验证实际绘制出的牌面，包含高于屋顶的资源楼铭牌。
function checkPlaqueRoads(city: PainterCity & TerrainCity): void {
  const samples = [
    [880, 342, 916, 391, 32], [949, 495, 870, 537, 32], [796, 607, 799, 644, 32], [696, 702, 542, 770, 32],
    [348, 337, 429, 354, 7], [484, 382, 531, 429, 7], [254, 511, 354, 473, 7], [354, 473, 530, 430, 7],
    [880, 640, 1038, 679, 7], [1131, 685, 1233, 715, 7], [1233, 715, 1390, 759, 7],
    [984, 454, 1130, 469, 7], [1130, 469, 1323, 501, 7],
  ] as const
  const origin = city.stage.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
  const scale = city.sceneLayout.scale * city.stage.scale.x / 1.536
  const blocked = city.gridTiles.filter(tile => {
    if (!tile.nameplate.activeInHierarchy) return false
    const plaque = worldBounds(tile.nameplate)
    return samples.some(([x0, y0, x1, y1, halfWidth]) => {
      const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
      for (let i = 0; i <= steps; i++) {
        const x = origin.x + (x0 - 768 + (x1 - x0) * i / steps) * scale
        const y = origin.y + (512 - y0 - (y1 - y0) * i / steps) * scale
        const dx = Math.max(0, plaque.left - x, x - plaque.right)
        const dy = Math.max(0, plaque.bottom - y, y - plaque.top)
        if (Math.hypot(dx, dy) < halfWidth * scale) return true
      }
      return false
    })
  })
  assert.equal(blocked.length, 0, '铭牌占路 ' + blocked.map(tile => tile.nameLabel.string).join('、'))
}

function buildingParts(tile: PainterTile): Node[] {
  return tile.icon.activeInHierarchy ? [tile.icon] : tile.node.children.filter(child =>
    child.activeInHierarchy && (child.name === 'GateTowerWest' || child.name === 'GateTowerEast'))
}

function assertCityControlsClear(city: PainterCity): void {
  const controls = ['CollectAllButton', 'TechOpenButton', 'ResourcePlate', 'ResourcePlateRight',
    'ResourceToggleButton', 'ReturnMainCityButton', 'ZoomInButton', 'ZoomOutButton']
  const blocked: string[] = []
  for (const name of controls) {
    const button = city.card.getChildByName(name)
    if (!button?.activeInHierarchy) continue
    const box = worldBounds(button)
    for (const tile of city.gridTiles) {
      for (const part of buildingParts(tile)) {
        if (overlaps(box, worldBounds(part))) blocked.push(name + ' 遮挡' + tile.nameLabel.string)
      }
      if (tile.nameplate.activeInHierarchy && overlaps(box, worldBounds(tile.nameplate))) {
        blocked.push(name + ' 遮挡' + tile.nameLabel.string + '铭牌')
      }
    }
  }
  assert.deepEqual(blocked, [], '默认镜头 ' + city.contentHeight + ' 高 ' + blocked.join('、'))
}

const gateNames = ['CityWallEast', 'CityWallEastWing', 'CityWallWest', 'CityWallWestWing']
test('A16 外围城郭沿北坡和东西林缘布置，墙柱竖直且不占地块或道路', () => {
  const crops = new Map<Node, { x: number; y: number; width: number; height: number }>()
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true,
    (node, key, w, h, region) => {
      if (key === 'city.scene.reference') return true
      if (key !== 'city.wall' || !region || !w || !h) return false
      node.addComponent(UITransform).setContentSize(w, h)
      crops.set(node, region)
      return true
    }) as PainterCity & TerrainCity
  city.attach(response(), 0)
  const ground = city.stage.getChildByName('CityGrid')!.getChildByName('Ground')!
  const perimeter = ground.getChildByName('CityPerimeter')
  assert.ok(perimeter?.activeInHierarchy, '城墙只剩西南门两翼，缺少外围城郭')
  assert.deepEqual(perimeter.children.map(course => course.children.length), [5, 4, 1, 4, 1, 2, 4],
    '北垣、东西墙根和崖脚各段均需保留')
  const stage = city.stage.getComponent(UITransform)!
  const scale = city.sceneLayout.scale
  const samples: { point: Vec3; course: number }[] = []
  const visit = (node: Node, course = -1): void => {
    if (node.name === 'RampartCourse') course = perimeter.children.indexOf(node)
    assert.ok(!node.hasEventListener('touch-start') && !node.hasEventListener('touch-end'), '装饰墙不可抢点')
    node.children.forEach(child => visit(child, course))
    const crop = crops.get(node)
    if (!crop) return
    assert.ok(crop.x + crop.width <= 312 || crop.x >= 472, '装饰墙不可画出旗塔')
    const ui = node.getComponent(UITransform)!
    const local = (u: number, v: number) => stage.convertToNodeSpaceAR(ui.convertToWorldSpaceAR(
      new Vec3((u - ui.anchorX) * ui.width, (v - ui.anchorY) * ui.height)))
    const a = local(0, 0), b = local(1, 0), c = local(0, 1)
    assert.ok(Math.abs(a.x - c.x) < 1e-5 && c.y > a.y, '斜坡上的墙柱应保持直立')
    const ratio = Math.hypot(b.x - a.x, b.y - a.y) / (c.y - a.y)
    assert.ok(Math.abs(ratio - crop.width / crop.height) < 0.02, '墙砖拉伸')
    for (let i = 0; i <= Math.ceil(ui.width); ++i) {
      const p = local(i / Math.ceil(ui.width), 0)
      assert.equal(anchors.coversReferenceRoad(p.x, p.y + (c.y - a.y) / 2, 2, c.y - a.y, scale), false,
        '城墙压住道路 ' + [p.x, p.y])
      samples.push({ point: p, course })
    }
    const bounds = worldBounds(node)
    for (const tile of city.gridTiles) {
      const plate = tile.plate
      const pos = stage.convertToWorldSpaceAR(new Vec3(plate.x, plate.y))
      const dx = plate.width * city.zoom / 2, dy = plate.height * city.zoom / 2
      assert.ok(boxGap(bounds, { left: pos.x - dx, right: pos.x + dx, top: pos.y + dy, bottom: pos.y - dy }) >= 2,
        '城郭压住基座 ' + [plate.gridX, plate.gridY])
    }
  }
  visit(perimeter)
  // city-base-v2 原图的瀑布与湖岸。折回山脊的墙脚不可从水面横穿。
  for (const { point, course } of samples) {
    const x = 500 + point.x / scale, y = 312.5 - point.y / scale
    if (course === 0 && x >= 78 && x <= 121) assert.ok(y >= 154, '西墙横穿瀑布 ' + [x, y])
    if (course === 1) assert.ok(y >= 120 + (x - 642) * 0.26, '东北墙横穿湖面 ' + [x, y])
  }
  for (const [course, x, y] of [[0, 150, 130], [0, 360, 80], [1, 655, 130], [1, 852, 180],
    [2, 45, 240], [3, 45, 385], [4, 954, 250], [5, 954, 385], [6, 848, 555], [6, 635, 569]] as const) {
    assert.ok(samples.some(({ point, course: actual }) => actual === course
      && Math.hypot(500 + point.x / scale - x, 312.5 - point.y / scale - y) <= 42),
      '对应外围墙线缺失 ' + [course, x, y])
  }
  // 侧墙接近纵向时，直立墙身在屏幕上会投影成细线。垛道应在墙身两侧留出石沿。
  const paving = ground.getChildByName('CityPaving')!
  const marks = paving.getComponent(Graphics)!.calls.filter(mark => mark.name === 'moveTo' || mark.name === 'lineTo')
  const edges = marks.map(({ args }) => stage.convertToNodeSpaceAR(paving.getComponent(UITransform)!
    .convertToWorldSpaceAR(new Vec3(args[0]!, args[1]!))))
  for (const [x, y] of [[7, 288], [991, 291]] as const) {
    const nearby = edges.filter(p => Math.abs(312.5 - p.y / scale - y) < 4).map(p => 500 + p.x / scale)
    assert.ok(nearby.some(u => u >= x - 7 && u <= x - 4) && nearby.some(u => u >= x + 4 && u <= x + 7),
      '侧墙垛道缺少石沿 ' + [x, y])
  }
})

// 对照三份存档，坐标按服务端 gridX、gridY 顺序登记。
const northCells = ['33','20','40','21','01','02','41','22','42','23','03','43','04','24','00']
const mixedCells = ['33','30','50','05','44','45','25','11','31','32','12','13','43','24','10']
const southCells = ['33','35','15','34','54','53','14','13','52','12','32','51','31','11','55']
for (const height of overviewHeights) for (const { layout, cells, targets } of [
  { layout: '北侧', cells: northCells,
    targets: ['马厩', '铁矿场', '采石场', '学院', '校场'] },
  { layout: '混合', cells: mixedCells,
    targets: ['铁矿场', '马厩', '箭场', '攻城工坊', '医院', '仓库', '农田', '城墙'] },
  { layout: '南侧', cells: southCells, targets: ['箭场', '医院', '铁矿场'] },
]) {
  test('A16 ' + layout + '铭牌紧邻自家基座并留出楼体 ' + height, () => {
    const walls = new Map<Node, { x: number; y: number; width: number; height: number }>()
    const ramparts: Node[] = []
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, w, h, region) => {
        if (key === 'city.scene.reference') return true
        if (key !== 'city.wall' || !region || !w || !h) return false
        const ui = node.getComponent(UITransform) ?? node.addComponent(UITransform)
        ui.setContentSize(new Size(w, h))
        if (node.parent?.parent?.name === 'RampartCourse') ramparts.push(node)
        else walls.set(node, region)
        return true
      }) as PainterCity & TerrainCity
    const resp = fifteenBuildings()
    const buildings = resp.buildings.map((row, i) => ({ ...row,
      gridX: Number(cells[i]![0]), gridY: Number(cells[i]![1]) }))
    city.attach({ ...resp, buildings, buildOptions: [] }, 0)
    const occupied = city.gridTiles.filter(tile => tile.labelAnchor.active && buildingParts(tile).length > 0)
    assert.equal(occupied.length, 15)
    const gate = occupied.find(tile => tile.nameLabel.string === '城墙')!
    const towers = buildingParts(gate)
    assert.deepEqual(towers.map(node => node.name), ['GateTowerWest', 'GateTowerEast'])
    // PanelNav 的底距 8、高 52。操作栏预留的额外间距不属于空闲时的遮挡。
    const navigationTop = -height / 2 + city.safeInsets.bottom + 8 + 52
    const expectedZoom = Math.min(0.95, 0.6 + (height - 360) * 7 / 3600)
    assert.ok(Math.abs(city.zoom - expectedZoom) < 1e-6, '默认镜头应随可用高度连续取景')
    if (height === 483 || height === 484) {
      const plate = worldBounds(city.card.getChildByName('ResourcePlate')!)
      assert.equal(plate.right - plate.left < 160, height === 483, '西侧资源栏换列')
    }
    // 只有门楼和它的外翼需要完整露出在底栏之上。林缘城郭和地形一起延伸到镜头外。
    const rim = ramparts.map(worldBounds)
    assert.ok(rim.length > 0, '外围城郭没有参与铭牌避让复核')
    for (const tile of occupied) {
      const plaque = worldBounds(tile.nameplate)
      const gap = Math.min(...rim.map(bounds => boxGap(bounds, plaque)))
      assert.ok(gap >= 2, tile.nameLabel.string + '铭牌与外围城郭净距 ' + gap)
    }
    for (const wall of walls.keys()) {
      const gap = worldBounds(wall).bottom - navigationTop
      assert.ok(gap >= 3, wall.name + ' 与底栏净距 ' + gap)
    }
    for (const tile of occupied) {
      assert.ok(tile.nameLabel.fontSize * tile.labelAnchor.scale.x * city.zoom >= 9, '楼名不能随镜头缩得过小')
      assert.ok(tile.levelLabel.fontSize * tile.labelAnchor.scale.x * city.zoom >= 8, '等级不能随镜头缩得过小')
      const gap = Math.min(...buildingParts(tile).map(node => worldBounds(node).bottom),
        worldBounds(tile.nameplate).bottom) - navigationTop
      assert.ok(gap >= 2, tile.nameLabel.string + ' 与底栏净距 ' + gap)
    }
    assertCityControlsClear(city)
    checkPlaqueRoads(city)
    const building = (name: string) => occupied.find(tile => tile.nameLabel.string === name)!
    if (layout === '混合') {
      // 铁矿场 256 方图的最右实色列是 245。马厩牌不能贴在矿场屋檐上。
      const mine = worldBounds(building('铁矿场').icon)
      const roofEdge = mine.left + (mine.right - mine.left) * 246 / 256
      const gap = worldBounds(building('马厩').nameplate).left - roofEdge
      assert.ok(gap >= 2, '马厩铭牌与铁矿场净距 ' + gap)
    }
    if (height === 360) {
      // 取母版 alpha >= 128 的列跨度，在最小总览中量主体，扣除透明留白。
      const visibleWidth = (name: string, span: number) => {
        const icon = worldBounds(building(name).icon)
        return (icon.right - icon.left) * span / 256
      }
      if (layout === '北侧') {
        // 学院在两条支路之间，放至 43px 时屋脊进入上方小径。
        assert.ok(visibleWidth('学院', 223) >= 41, '北侧学院主体过小')
        assert.ok(visibleWidth('仓库', 221) >= 39, '北侧仓库主体过小')
      } else {
        assert.ok(visibleWidth('兵营', 214) >= 44, '东营兵营主体过小')
      }
    }
    assert.deepEqual(Array.from(walls.keys(), wall => wall.name).sort(), [...gateNames, 'GateJamb', 'GateJamb'])
    for (const [wall, crop] of walls) {
      const ui = wall.getComponent(UITransform)!
      // city-wall-band-v1 原图 768×310，上方 89 行只有中间的旗塔可见。
      const parts: [number, number, number][] = [[crop.x, crop.x + crop.width, Math.max(89, crop.y)]]
      if (wall.name.endsWith('Wing') || wall.name === 'GateJamb') {
        assert.ok(crop.x + crop.width <= 312 || crop.x >= 472, wall.name + ' 多出旗塔')
      } else {
        assert.ok(crop.x <= 312 && crop.x + crop.width >= 472, wall.name + ' 裁掉了旗塔')
        parts.push([312, 472, 0])
      }
      assert.ok(Math.abs(ui.width / ui.height - crop.width / crop.height) < 0.02, wall.name + ' 拉伸了墙砖')
      for (const [start, end, top] of parts) {
        const corners = [start, end].flatMap(x => [top, crop.y + crop.height].map(y => ui.convertToWorldSpaceAR(new Vec3(
          ((x - crop.x) / crop.width - ui.anchorX) * ui.width,
          (1 - ui.anchorY - (y - crop.y) / crop.height) * ui.height))))
        const bounds = { left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)),
          bottom: Math.min(...corners.map(p => p.y)), top: Math.max(...corners.map(p => p.y)) }
        for (const tile of occupied) {
          const gap = boxGap(bounds, worldBounds(tile.nameplate))
          assert.ok(gap >= 2, wall.name + ' 与' + tile.nameLabel.string + '铭牌净距 ' + gap)
        }
      }
    }
    const [west, east] = towers.map(worldBounds)
    const caption = worldBounds(gate.nameplate)
    const labelX = (caption.left + caption.right) / 2
    assert.ok(labelX >= west!.right && labelX <= east!.left, '城墙牌应在两门楼之间')
    // 西塔前的工坊与城门只有一行字的间距。用工坊 256 方图的实际导入裁框核对归属。
    const workshop = building('攻城工坊')
    for (const tile of [gate, workshop]) {
      const scale = tile.labelAnchor.scale.x
      const anchor = tile.labelAnchor.position
      const width = tile.nameplate.getComponent(UITransform)!.width
      assert.equal(anchors.coversReferenceRoad(anchor.x, anchor.y - 29 * scale,
        60 * scale, 4 * scale, city.sceneLayout.scale), false, tile.nameLabel.string + ' 升级条压路')
      assert.equal(anchors.coversReferenceRoad(anchor.x - (width / 2 + 5) * scale, anchor.y - 16 * scale,
        6 * scale, 6 * scale, city.sceneLayout.scale), false, tile.nameLabel.string + ' 暂停点压路')
    }
    const icon = worldBounds(workshop.icon)
    const side = icon.right - icon.left
    const facade = { left: icon.left + side * 10 / 256, right: icon.right - side * 5 / 256,
      top: icon.top - side * 38 / 256, bottom: icon.bottom + side * 33 / 256 }
    const sign = worldBounds(workshop.nameplate)
    const gateGap = Math.min(boxGap(caption, west!), boxGap(caption, east!))
    assert.ok(gateGap < boxGap(caption, facade), '城墙牌比门楼更靠近工坊 ' + height)
    assert.ok(boxGap(sign, facade) < Math.min(boxGap(sign, west!), boxGap(sign, east!)),
      '工坊牌比本楼更靠近门楼 ' + height)
    if (layout === '北侧') {
      const pauseWidth = 8 * workshop.labelAnchor.scale.x * city.zoom
      assert.ok(caption.left - pauseWidth >= west!.right, '城墙暂停点压住西塔')
      assert.ok(sign.left - pauseWidth >= facade.right, '工坊暂停点压住楼体')
      assert.ok(sign.bottom < facade.top && sign.top > facade.bottom, '门前工坊牌应与自家楼体并排')
    }
    // 装饰墙的屋脊比旗塔高半个设计单位，真实牌面距最高处至少 2px。
    assert.ok(caption.top >= east!.bottom - 3 && caption.bottom <= west!.top + 3, '城墙牌应紧邻门楼')
    for (const tower of [west!, east!]) {
      for (const tile of occupied) assert.ok(boxGap(tower, worldBounds(tile.nameplate)) >= 2 - 1e-6,
        '城门与' + tile.nameLabel.string + '牌相叠')
    }
    for (const name of targets) {
      if (name === '城墙') continue
      const tile = building(name)
      const plaque = worldBounds(tile.nameplate)
      const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
      const width = plaque.right - plaque.left, line = plaque.top - plaque.bottom
      const centered = Math.abs((plaque.left + plaque.right) / 2 - foot.x) < width / 3
      const byFoot = plaque.top <= foot.y && foot.y - plaque.top <= line
      const icon = worldBounds(tile.icon)
      // 按各母版不透明像素的首行核对实际屋顶，透明留白不能当作建筑。
      const topRows: Record<string, number> = { 仓库: 41, 铁矿场: 45, 采石场: 70,
        学院: 14, 校场: 43, 农田: 37, 医院: 28, 箭场: 52 }
      const topRow = topRows[name]
      const roofGap = plaque.bottom - (icon.top - (icon.top - icon.bottom) * (topRow ?? 0) / 256)
      const byRoof = topRow !== undefined && roofGap >= 0 && roofGap <= line
      assert.ok(centered && (byFoot || byRoof), name + '铭牌偏离本楼 ' + JSON.stringify({ foot, plaque }))
      for (const other of occupied) {
        if (tile === other || other === gate) continue
        const icon = worldBounds(other.icon)
        const inset = (icon.right - icon.left) / 5
        if (byRoof && foot.x >= icon.left && foot.x <= icon.right) {
          const above = other.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
          if (above.y >= plaque.top) assert.ok(above.y - plaque.top > roofGap,
            name + '的高牌贴在了' + other.nameLabel.string + '脚下')
        }
        assert.equal(overlaps(plaque, { left: icon.left + inset, right: icon.right - inset,
          bottom: icon.bottom + inset, top: icon.top - inset }), false, name + '铭牌遮挡' + other.nameLabel.string)
      }
    }
  })
}

for (const height of [360, 540, 600]) {
  test('#2841 满城农田牌贴在北坡本楼脚下，保留与马厩的选中边界 ' + height, () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    city.attach(fifteenBuildings(), 0)
    const farm = city.gridTiles.find(t => t.plate.gridX === 2 && t.plate.gridY === 0)!
    assert.equal(farm.nameLabel.string, '农田')
    assert.ok(farm.icon.activeInHierarchy && farm.labelAnchor.activeInHierarchy && farm.nameplate.activeInHierarchy)
    assertCityControlsClear(city)
    assertNeighborBasesClear(city)
    checkPlaqueRoads(city)
    // 只查牌面不压路，会放过跨到支路另一侧、靠近伐木场的旧位置。
    const foot = farm.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
    const sign = worldBounds(farm.nameplate)
    const gap = foot.y - sign.top
    assert.ok(gap >= 0 && gap <= sign.top - sign.bottom, '农田牌距楼脚 ' + gap)
    assert.ok(Math.abs((sign.left + sign.right) / 2 - foot.x) < (sign.right - sign.left) / 3)
    // 相邻牌可能落在同一张透明方图里。用马厩的实色轮廓核对两侧，防止让开农田却遮住兵营牌。
    const stable = city.gridTiles.find(t => t.plate.gridX === 1 && t.plate.gridY === 1)!
    const barracks = city.gridTiles.find(t => t.plate.gridX === 0 && t.plate.gridY === 1)!
    assert.equal(stable.nameLabel.string, '马厩')
    assert.equal(barracks.nameLabel.string, '兵营')
    const icon = worldBounds(stable.icon)
    for (const tile of [farm, barracks]) {
      assert.ok(tile.nameplate.activeInHierarchy && stable.icon.activeInHierarchy)
      const plaque = worldBounds(tile.nameplate)
      for (let x = 0; x < 256; x++) {
        const u = (x + 0.5) / 256
        const px = icon.left + u * (icon.right - icon.left)
        if (px < plaque.left || px > plaque.right) continue
        for (let y = 0; y < 256; y++) {
          const v = (y + 0.5) / 256
          const py = icon.top - v * (icon.top - icon.bottom)
          if (py < plaque.bottom || py > plaque.top) continue
          assert.equal(buildingArtContains('stable', u, v), false, tile.nameLabel.string + '牌盖住马厩')
        }
      }
    }
  })
}

for (const height of [360, 390, 443.6018957345971, 462, 483, 484, 512, 540, 600, 640]) {
  test('#2840 五楼引导切换时兵营、农田和仓库的铭牌紧邻本楼 ' + height, () => {
    const view = { getVisibleSize: () => ({ width: 960, height }) }
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      view, true, true, true) as PainterCity & TerrainCity & { setCityGuideVisible(visible: boolean): void }
    // verify-city-multi-types 的真实落格。兵营与农田虽隔四行，在舞台上却是近邻。
    const cells = new Map<string, [number, number]>([
      ['main_city', [3, 3]], ['barracks', [1, 5]], ['farm', [1, 1]], ['warehouse', [5, 1]], ['iron_mine', [5, 5]],
    ])
    const buildings = fifteenBuildings().buildings.filter(row => cells.has(row.configId)).map(row => {
      const [gridX, gridY] = cells.get(row.configId)!
      return { ...row, gridX, gridY, level: row.configId === 'main_city' ? 3 : 1 }
    })
    const resp = response()
    const five = { ...resp, buildings, buildOptions: [{ ...resp.buildOptions[0]!, configId: 'stable', name: '马厩' }] }
    city.attach(five, 0)
    const occupied = city.gridTiles.filter(tile => tile.nameplate.activeInHierarchy)
    assert.equal(occupied.length, 5)
    const initial = occupied.map(tile => worldBounds(tile.nameplate))
    const readings = city.card.children.filter(node => node.name.startsWith('Resource-'))
    assert.equal(readings.length, 6)
    const initialReadings = readings.map(worldBounds)
    for (const guide of [false, true, false]) {
      city.setCityGuideVisible(guide)
      assertCityControlsClear(city)
      checkPlaqueRoads(city)
      if (!guide) assert.deepEqual(readings.map(worldBounds), initialReadings)
      for (const tile of occupied) {
        const name = tile.nameLabel.string
        if (name === '主城') continue
        const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
        const sign = worldBounds(tile.nameplate), icon = worldBounds(tile.icon)
        const line = sign.top - sign.bottom, centerX = (sign.left + sign.right) / 2
        const atFoot = Math.abs(centerX - foot.x) < (sign.right - sign.left) / 3
          && sign.top <= foot.y && foot.y - sign.top <= line
        const gap = Math.max(sign.left - icon.right, icon.left - sign.right)
        const beside = gap >= 2 - 1e-6 && gap <= line && sign.top > foot.y && sign.bottom < icon.top
        assert.ok(atFoot || beside, name + '铭牌远离本楼 ' + JSON.stringify({ guide, foot, sign, icon }))
        for (const other of occupied) {
          if (tile === other) continue
          assert.ok(boxGap(sign, worldBounds(other.nameplate)) >= 4 - 1e-6, name + '挤占邻牌')
          assert.ok(boxGap(sign, icon) < boxGap(sign, worldBounds(other.icon)), name + '铭牌更近邻楼')
        }
      }
      if (!guide) assert.deepEqual(occupied.map(tile => worldBounds(tile.nameplate)), initial)
    }
    if (height <= 390) {
      // 建楼或重新进城时，引导比五楼列表先到也应重新评估两栏净空。
      city.attach(resp, 0)
      city.setCityGuideVisible(true)
      city.attach(five, 0)
      assertCityControlsClear(city)
      const rows = readings.map(worldBounds)
      assert.equal(new Set(rows.map(box => box.top)).size, 2)
      for (const [i, box] of rows.entries()) {
        assert.ok(rows.slice(0, i).every(other => !overlaps(box, other)), '资源数值重叠')
      }
    }
  })
}

for (const height of [360, 540, 600]) {
  test('A16 门东伐木场让开入城弯道并在选中后露出楼体 ' + height, () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    const resp = fifteenBuildings()
    const buildings = resp.buildings.map((row, i) => ({ ...row,
      gridX: Number(southCells[i]![0]), gridY: Number(southCells[i]![1]) }))
    city.attach({ ...resp, buildings, buildOptions: [] }, 0)
    assertCityControlsClear(city)
    checkPlaqueRoads(city)
    const lumber = city.gridTiles.find(tile => tile.nameLabel.string === '伐木场')!
    const plaque = worldBounds(lumber.nameplate)
    const origin = city.stage.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
    // city-base-v2 原图在门东第一道弯处的中心线与石路半宽。
    const scale = city.sceneLayout.scale * city.stage.scale.x / 1.536
    for (const [x, y] of [[799, 644], [778, 667], [696, 702]] as const) {
      const roadX = origin.x + (x - 768) * scale, roadY = origin.y + (512 - y) * scale
      const dx = Math.max(0, plaque.left - roadX, roadX - plaque.right)
      const dy = Math.max(0, plaque.bottom - roadY, roadY - plaque.top)
      assert.ok(Math.hypot(dx, dy) >= 32 * scale, '铭牌占用通路 ' + JSON.stringify({ plaque, roadX, roadY }))
    }
    lumber.labelAnchor.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_lumber_camp')
    const foot = lumber.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
    assert.ok(foot.y >= worldBounds(city.selectionBar).top + 4, '详情栏挡住了选中建筑的基座 ' + foot.y)
    const selectedY = city.stage.position.y
    const main = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
    main.labelAnchor.emit('touch-start')
    assert.equal(city.stage.position.y, origin.y, '切回主堡后应恢复原总览')
    lumber.labelAnchor.emit('touch-start')
    assert.equal(city.stage.position.y, selectedY, '重复点选应恢复同一构图')
    const touch = (y: number) => ({ getAllTouches: () => [], getUILocation: () => ({ x: 480, y }) })
    city.stage.emit('touch-start', touch(128))
    city.stage.emit('touch-move', touch(124))
    assert.ok(Math.abs(city.stage.position.y - selectedY + 4) < 1e-6,
      '首次拖动 4px 不应跳回旧焦点 ' + JSON.stringify({ selectedY, actual: city.stage.position.y }))
  })
}

test('A16 总览两翼连续铺到屏幕边缘，主图单独承担拖动和地块投影', () => {
  for (const height of [360, 540, 600]) {
    const crops = new Map<Node, readonly [number, number, number, number]>()
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, _width, _height, region) => {
        if (region) {
          node.addComponent(Sprite)
          crops.set(node, [region.x, region.y, region.width, region.height])
        }
        return key === 'city.scene.reference'
      }) as PainterCity & TerrainCity
    city.attach(response(), 0)
    const scene = worldBounds(city.stage.getChildByName('CityReferenceScene')!)
    const west = city.stage.getChildByName('CityLandscapeWest')
    const east = city.stage.getChildByName('CityLandscapeEast')
    assert.ok(west && east, '总览两侧缺少地形')
    assert.ok(worldBounds(west).right >= scene.left && worldBounds(east).left <= scene.right)
    assert.ok(worldBounds(west).left <= -480 && worldBounds(east).right >= 480)
    for (const wing of [west, east]) {
      assert.ok(wing.scale.x > 0, '两翼不能镜像复制主图中的河道和石路')
      const originalPixel = (scene.right - scene.left) / 1536
      const layers: readonly Node[] = [wing, ...wing.children].filter(part => crops.has(part))
      const landscape = layers.filter(part => !part.name.startsWith('LandscapeBlend-'))
      let last = scene.top
      let opaque = 0
      let fades = 0
      for (const part of landscape) {
        const [x, y, width, height] = crops.get(part)!
        const box = worldBounds(part)
        assert.ok((box.right - box.left) / width < 2 * originalPixel
          && (box.top - box.bottom) / height < 2 * originalPixel, '外景林木放大到主图两倍以上')
        assert.ok(part.scale.x > 0 && part.scale.y > 0)
        assert.ok(!part.hasEventListener('touch-start') && !part.hasEventListener('mouse-wheel'))
        assert.ok(x >= 0 && y >= 0 && x + width <= 1536 && y + height <= 1024)
        const px = anchors.SCENE_VIEW_WIDTH / 1536
        assert.equal(anchors.coversReferenceRoad((x + width / 2 - 768) * px, (512 - y - height / 2) * px,
          width * px, height * px, 1), false, '外景裁片不能复制车道或广场')
        if (part.getComponent(Sprite)!.color.a !== 255) {
          fades++
          continue
        }
        opaque++
        assert.ok(Math.abs(box.top - last) < 1e-6, '实色层未接上上一段地形')
        assert.ok(Math.abs(worldBounds(wing).left - box.left) < 1e-6
          && Math.abs(worldBounds(wing).right - box.right) < 1e-6)
        last = box.bottom
      }
      assert.equal(opaque, 3, '山林、草地和近岸各一段')
      assert.ok(fades >= 2 && Math.abs(last - scene.bottom) < 1e-6, '草坡两端应渐变衔接，近岸铺到底部')
      let alpha: number = 256
      let edge = wing === west ? scene.left : scene.right
      const bands = layers.filter(part => part.name.startsWith('LandscapeBlend-'))
      assert.ok(bands.length > 1, '主图与外景之间需要渐变过渡')
      for (const band of bands) {
        assert.ok(band.scale.x > 0, '倒映的树冠与真实树林相撞')
        const opacity: number = band.getComponent(Sprite)!.color.a
        assert.ok(opacity < alpha && opacity > 0, '从内到外平滑减弱边缘取样')
        if (alpha === 256) assert.equal(opacity, 255)
        alpha = opacity
        const box = worldBounds(band)
        const near = wing === west ? box.right : box.left
        assert.ok(Math.abs(near - edge) < 1e-6, '过渡条须紧贴底图与上一条')
        edge = wing === west ? box.left : box.right
      }
      assert.ok(alpha < 20)
      assert.ok(Math.abs(edge - (wing === west ? scene.left : scene.right)) <= originalPixel * 48 + 1e-6)
    }
    assert.equal(crops.has(city.stage.getChildByName('CityReferenceScene')!), false)
    assert.equal(city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!.width, city.terrainWidth)
    const hit = worldBounds(city.stage)
    assert.ok(hit.left <= -480 && hit.right >= 480, '两翼可见空地都能接收触摸')
    assert.equal(city.gridTiles.length, 36)
  }
})

test('A16 缩小与前排选中时远天、近岸接住上下边界和四角', () => {
  for (const height of [360, 444, 540, 600, 640]) {
    const crops = new Map<Node, readonly number[]>()
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, _width, _height, region) => {
        if (region) {
          node.addComponent(Sprite)
          crops.set(node, [region.x, region.y, region.width, region.height])
        }
        return key === 'city.scene.reference' || key === 'city.ridge'
      }) as PainterCity & TerrainCity
    city.attach(fifteenBuildings(), 0)
    const reference = city.stage.getChildByName('CityReferenceScene')!
    const check = () => {
      const terrain = worldBounds(reference)
      for (const sky of [true, false]) {
        const edge = sky ? terrain.top : -terrain.bottom
        if (edge >= height / 2 - 1e-6) continue
        const extension = city.stage.getChildByName(sky ? 'CityLandscapeNorth' : 'CityLandscapeSouth')
        assert.ok(extension?.activeInHierarchy && crops.has(extension), height + ' 高缺少' + (sky ? '远天' : '近岸'))
        const box = worldBounds(extension)
        assert.ok(box.left <= -480 && box.right >= 480, '上下两端要覆盖侧翼外角')
        assert.ok((sky ? box.top : -box.bottom) >= height / 2, '缩小和详情抬升后仍须铺满视口')
        assert.ok((sky ? box.bottom : -box.top) <= edge, '外景与地表之间不能漏底')
        assert.ok(extension.children.length > 1, '避免地表上下端出现硬切边')
        const region = crops.get(extension)!
        const sourceStep = (box.top - box.bottom) / region[3]!
        let opacity = 256
        for (const part of [extension, ...extension.children]) {
          assert.ok(!part.hasEventListener('touch-start') && !part.hasEventListener('mouse-wheel'))
          if (part === extension) continue
          const blend = worldBounds(part)
          const projectedStep = (blend.top - blend.bottom) / crops.get(part)![3]!
          if (!sky) {
            assert.ok(projectedStep >= sourceStep * 0.8, '近景树梢不能在衔接处被压成一条横线')
            const roadEnd = terrain.bottom + (1024 - 948 - 33) * (terrain.top - terrain.bottom) / 1024
            assert.ok(blend.top <= roadEnd, '近岸过渡不能遮住西南石路出口')
          }
          const alpha = part.getComponent(Sprite)!.color.a
          assert.ok(alpha < opacity && alpha > 0)
          opacity = alpha
        }
        assert.ok(opacity < 20)
      }
      assert.equal(city.stage.getChildByName('CityReferenceScene')!.getComponent(UITransform)!.width, city.terrainWidth)
      const hit = worldBounds(city.stage)
      assert.ok(hit.left <= -480 && hit.right >= 480, '缩小和选中后视口两端仍能起手拖动')
      assert.equal(city.gridTiles.length, 36)
    }
    for (const zoom of [0.65, 0.6]) {
      city.zoomTo(zoom)
      check()
    }
    city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!.labelAnchor.emit('touch-start')
    assert.ok(city.selectedId)
    check()
  }
})

test('A16 缩到近岸时西南路和东岸沿原图方向接出视口，回到城内后退场', () => {
  for (const height of [360, 540, 600]) {
    const crops = new Map<Node, readonly number[]>()
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, _width, _height, region) => {
        if (region) {
          node.addComponent(Sprite)
          crops.set(node, [region.x, region.y, region.width, region.height])
        }
        return key === 'city.scene.reference' || key === 'city.ridge'
      }) as PainterCity & TerrainCity
    city.attach(fifteenBuildings(), 0)
    const shore = city.stage.getChildByName('CityNearShore')
    if (height === 360) {
      assert.ok(!shore?.activeInHierarchy, '短屏默认首帧不重复铺设近景')
      continue
    }
    assert.ok(shore && !shore.activeInHierarchy, '近岸应在主图下方，默认镜头不绘制')
    assert.equal(shore.children.length, 0, '初始镜头不创建视口外的近岸裁片')
    assert.ok(city.stage.children.indexOf(shore) < city.stage.children.indexOf(city.stage.getChildByName('CityGrid')!))
    for (const zoom of [0.65, 0.6]) {
      city.zoomTo(zoom)
      assert.ok(shore.activeInHierarchy, '南沿进入视口时要续接石路和水面')
      const ref = worldBounds(city.stage.getChildByName('CityReferenceScene')!)
      const pixel = (ref.top - ref.bottom) / 1024
      // 南溪在主图边界前就会被放大的前景遮住。核对水道和两旁林地的实际取样及投影。
      const grove = shore.children.filter(part => part.name.startsWith('Grove-'))
      assert.ok(grove.length, '南溪在前景林带入口横断')
      const sampleGrove = (x: number, y: number) => {
        const wx = ref.left + x * pixel, wy = ref.top - y * pixel
        const parts = grove.filter(part => {
          const box = worldBounds(part)
          return wx >= box.left && wx < box.right && wy <= box.top && wy > box.bottom
        })
        assert.equal(parts.length, 1, '前景裁片应连续且不重叠')
        const part = parts[0]!, box = worldBounds(part)
        const [sx, sy, w, h] = crops.get(part)!
        const dx = (box.right - box.left) / (w! * pixel), dy = (box.top - box.bottom) / (h! * pixel)
        assert.ok(dx > 0 && dx < 2 && dy > 0 && dy < 2, '保留林地纹理密度')
        assert.ok(!part.hasEventListener('touch-start') && part.scale.x > 0 && part.scale.y > 0)
        return { u: sx! + (wx - box.left) / (dx * pixel), v: sy! + (box.top - wy) / (dy * pixel),
          alpha: part.getComponent(Sprite)!.color.a }
      }
      for (const x of [314, 434, 694, 980]) {
        const crown = sampleGrove(x, 988), bank = sampleGrove(x, 1024), foot = sampleGrove(x, 1140)
        assert.ok(crown.alpha > 0 && crown.alpha < bank.alpha && bank.alpha >= 220 && foot.alpha >= 200)
        assert.ok(crown.v < bank.v && bank.v < foot.v && foot.v <= 1024, '林地从上往下连续取样')
        assert.ok(Math.abs(crown.u - foot.u) < 1e-6)
        if (x === 434) assert.ok(bank.u >= 320 && bank.u <= 364 && bank.v >= 928 && bank.v <= 958,
          '南溪出口须接入原图溪水，不能被草地封住')
      }
      for (const name of ['Road', 'Water']) {
        const parts: Node[] = shore.children.filter(n => n.name.startsWith(name + '-') && !n.name.includes('-bank-'))
        assert.ok(parts.length > 1, name + ' 需要过渡')
        let edge = worldBounds(parts[0]!).top
        assert.ok(edge > ref.bottom && edge <= ref.bottom + 65 * pixel, '限定在城门外')
        let opacity = 0
        for (const part of parts) {
          const [x, y, w, h] = crops.get(part)!
          assert.ok(x! >= 0 && y! >= 0 && x! + w! <= 1536 && y! + h! <= 1024)
          assert.ok(part.scale.x > 0 && part.scale.y > 0 && !part.hasEventListener('touch-start'))
          const box = worldBounds(part)
          assert.ok(Math.abs(box.top - edge) < 1e-6, name + ' 各段要连续')
          const alpha = part.getComponent(Sprite)!.color.a
          if (edge >= ref.bottom) assert.ok(alpha >= opacity, '与底图渐入')
          opacity = alpha
          edge = box.bottom
        }
        assert.ok(edge <= -height / 2 + 60, name + ' 应延伸至导航下方')
        const first = worldBounds(parts[0]!), last = worldBounds(parts.at(-1)!)
        if (name === 'Road') {
          assert.ok(first.left <= ref.left + 108 * pixel && first.right >= ref.left + 108 * pixel)
          assert.ok(last.right < ref.left, '向西南继续出城')
        } else {
          assert.ok(last.left < ref.right - 240 * pixel && last.right >= 480, '岸石和水面须连续跨过外景接缝')
          for (const part of parts) {
            const crop = crops.get(part)!
            const box = worldBounds(part)
            const ratio = (box.right - box.left) * crop[3]! / ((box.top - box.bottom) * crop[2]!)
            assert.ok(ratio > 0.7 && ratio < 1.4, '水纹保持横向，不能拉成瀑布')
            const bank: Node[] = shore.children.filter(n => n.name.startsWith(part.name + '-bank-'))
            assert.ok(bank.length >= 2, '水面西侧应沿岩岸渐入林地，不能留下矩形直边')
            let left = box.left, sourceX = crop[0]!, alpha = part.getComponent(Sprite)!.color.a
            for (const strip of bank) {
              const slice = crops.get(strip)!, bounds = worldBounds(strip)
              assert.ok(Math.abs(bounds.right - left) < 1e-6 && Math.abs(bounds.top - box.top) < 1e-6
                && Math.abs(bounds.bottom - box.bottom) < 1e-6, '同一段水岸的外景要对齐')
              assert.ok(slice[0]! >= 0 && Math.abs(slice[0]! + slice[2]! - sourceX) < 1e-6)
              assert.equal(slice[1], crop[1])
              assert.equal(slice[3], crop[3])
              const opacity = strip.getComponent(Sprite)!.color.a
              assert.ok(opacity > 0 && opacity < alpha, '岩岸向西融入林带')
              left = bounds.left
              sourceX = slice[0]!
              alpha = opacity
            }
            assert.ok(alpha < part.getComponent(Sprite)!.color.a / 4, '林带边缘仅保留轻微过渡')
          }
        }
      }
    }
    const firstPass = [...shore.children]
    city.zoomTo(0.95)
    assert.ok(!shore.activeInHierarchy)
    city.zoomTo(0.6)
    assert.ok(shore.activeInHierarchy)
    assert.equal(shore.children.length, firstPass.length)
    assert.ok(shore.children.every((part, index) => part === firstPass[index]), '再次入镜复用近岸裁片')
    assert.equal(city.gridTiles.length, 36)
  }
})

test('A16 总览铭牌为建筑名称和等级分别保留可读行高', () => {
  const city = setupPainter(360, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 360 }) }, true, true, true) as PainterCity & TerrainCity
  city.attach(fifteenBuildings(), 0)
  const workshop = city.gridTiles.find(tile => tile.nameLabel.string === '攻城工坊')!
  const gate = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
  const keep = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
  assert.equal(keep.levelLabel.string, '16级')
  const wide = workshop.nameplate.getComponent(UITransform)!.width
  assert.ok(gate.nameplate.getComponent(UITransform)!.width < wide, '两字楼名应让出两侧空白')
  for (const tile of [gate, workshop, keep]) {
    const hit = worldBounds(tile.labelAnchor)
    const plate = worldBounds(tile.nameplate)
    for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
      assert.ok(Math.abs(plate[edge] - hit[edge]) < 1e-6, '点击范围必须与牌面一致')
    }
    const name = worldBounds(tile.nameLabel.node)
    const level = worldBounds(tile.levelLabel.node)
    const nameWidth = tile.nameLabel.node.getComponent(UITransform)!.width
    assert.ok(nameWidth >= tile.nameLabel.fontSize * tile.nameLabel.string.length + 2,
      '楼名左右各有 1 像素描边，SHRINK 不能侵占字形')
    assert.ok(plate.left <= name.left && name.right < level.left && level.right <= plate.right,
      '名称和等级各自保留牌内空间')
  }
  const scale = workshop.labelAnchor.scale.x * city.stage.scale.x
  assert.ok(workshop.nameLabel.fontSize * scale >= 9, '四字楼名在矮屏下过小')
  assert.ok(workshop.levelLabel.fontSize * scale >= 8, '等级在矮屏下过小')
  const levelWidth = keep.levelLabel.node.getComponent(UITransform)!.width
  assert.ok(levelWidth >= keep.levelLabel.fontSize * 2.25, '两位数字和级字都要放进等级槽')
  for (const label of [workshop.nameLabel, workshop.levelLabel]) {
    const box = label.node.getComponent(UITransform)!
    assert.ok(box.height >= label.lineHeight)
    assert.ok(box.width >= label.string.length * label.fontSize)
  }
})

test('A16 可选地块按楼体轮廓给主路和支路留出净空', () => {
  // 记录 256×256 正稿上侵入最深的实色像素，按实际 Sprite 锚点投回地形原图。
  const samples = [
    ['embassy', 2, 1, 194, 76, 254, 511, 311, 545, 7],
    ['barracks', 4, 3, 56, 45, 949, 495, 870, 537, 32],
    ['academy', 2, 0, 175, 69, 348, 337, 429, 354, 7],
    ['warehouse', 0, 1, 208, 97, 225, 331, 348, 337, 7],
    ['wall', 3, 0, 184, 59, 542, 770, 439, 817, 32],
    ['archery_range', 4, 1, 56, 77, 1143, 370, 1199, 325, 7],
  ] as const
  const resp = fifteenBuildings()
  const buildings = [resp.buildings[0]!, ...samples.map(([configId, gridX, gridY]) => ({
    ...resp.buildings.find(row => row.configId === configId)!, gridX, gridY,
  }))]
  const blocked: string[] = []
  for (const height of [360, 600, 641]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    city.attach({ ...resp, buildings, buildOptions: [] }, 0)
    const pixels = 1.536 / city.sceneLayout.scale
    for (const [type, gx, gy, u, v, x0, y0, x1, y1, halfWidth] of samples) {
      const tile = city.gridTiles.find(t => t.plate.gridX === gx && t.plate.gridY === gy)!
      const tower = type === 'wall' ? tile.node.getChildByName('GateTowerEast') : null
      const part = tower ?? tile.icon
      const box = part.getComponent(UITransform)!
      assert.ok(part.activeInHierarchy && box.width > 0, type)
      if (type !== 'wall') {
        assert.equal(box.width, box.height)
        assert.equal(box.anchorY, buildingArtFootRatio(type))
      } else {
        assert.equal(part.name, 'GateTowerEast')
        assert.equal(tile.icon.active, false)
      }
      const px = tower ? (u + 0.5 - 138) / 112 : (u + 0.5) / 256
      const py = tower ? (v + 0.5 - 55) / 161 : (v + 0.5) / 256
      const world = box.convertToWorldSpaceAR(new Vec3((px - box.anchorX) * box.width, (1 - box.anchorY - py) * box.height))
      const point = city.stage.getComponent(UITransform)!.convertToNodeSpaceAR(world)
      const x = 768 + point.x * pixels, y = 512 - point.y * pixels
      const dx = x1 - x0, dy = y1 - y0
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy)))
      const gap = Math.hypot(x - x0 - t * dx, y - y0 - t * dy) - halfWidth
      if (gap < 0) blocked.push(height + ' ' + type + ' p' + gy + gx + ' ' + gap.toFixed(2))
    }
  }
  assert.deepEqual(blocked, [], '可选地块的实色像素侵入道路，单位为原图像素')
})

function assertNeighborBasesClear(city: PainterCity & TerrainCity): void {
  for (const tile of city.gridTiles.filter(tile => tile.nameplate.activeInHierarchy)) {
    // 用真实 LabelAnchor 的触摸边界与其他楼的菱形相交，中心命中不足以排除边缘误选。
    const hit = worldBounds(tile.labelAnchor)
    for (const other of city.gridTiles) {
      if (other === tile || !other.nameplate.active) continue
      const transform = other.node.getComponent(UITransform)!
      const foot = transform.convertToWorldSpaceAR(new Vec3())
      const dx = Math.max(hit.left - foot.x, foot.x - hit.right, 0)
      const dy = Math.max(hit.bottom - foot.y, foot.y - hit.top, 0)
      const distance = dx / (other.plate.width * city.stage.scale.x / 2)
        + dy / (other.plate.height * city.stage.scale.y / 2)
      assert.ok(distance > 1, tile.nameLabel.string + '铭牌侵入' + other.nameLabel.string + '基座 ' + distance)
    }
  }
}

function fullCityCamera(height: number, cells: readonly string[]): PainterCity & TerrainCity {
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
  const resp = fifteenBuildings()
  const buildings = resp.buildings.map((row, i) => ({ ...row,
    gridX: Number(cells[i]![0]), gridY: Number(cells[i]![1]) }))
  city.attach({ ...resp, buildings, buildOptions: [] }, 0)
  return city
}

function southCamera(height: number): PainterCity & TerrainCity {
  return fullCityCamera(height, southCells)
}

// 直接 emit 到 Grid 会绕过铭牌拦截。先按浏览器的屏幕坐标取整，再检查真正的触摸盒。
function assertRoundedFootClear(tile: PainterTile, height: number): void {
  const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
  const x = Math.round(480 + foot.x) - 480
  const y = height / 2 - Math.round(height / 2 - foot.y)
  const hit = worldBounds(tile.labelAnchor)
  assert.ok(tile.labelAnchor.activeInHierarchy)
  assert.deepEqual(hit, worldBounds(tile.nameplate))
  assert.ok(x < hit.left || x > hit.right || y < hit.bottom || y > hit.top,
    tile.nameLabel.string + ' 铭牌截获取整楼脚 ' + JSON.stringify({ x, y, hit }))
}

for (const height of [540, 600]) {
  test('#2846 学院楼脚取整后与同楼铭牌分开 ' + height, () => {
    const city = southCamera(height)
    const academy = city.gridTiles.find(tile => tile.nameLabel.string === '学院')!
    assertRoundedFootClear(academy, height)
    academy.labelAnchor.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_academy')
  })
}

function checkCameraCaption(city: PainterCity & TerrainCity, name: string): void {
  const tile = city.gridTiles.find(t => t.nameLabel.string === name)!
  const nodes = [tile.labelAnchor, tile.nameplate, tile.nameLabel.node, tile.levelLabel.node]
  assert.ok(nodes.every(node => node.activeInHierarchy), name + ' 的可见楼牌和热区须完整保留')
  assert.deepEqual(worldBounds(tile.labelAnchor), worldBounds(tile.nameplate))
  for (const node of nodes) {
    const box = worldBounds(node)
    assert.ok(box.bottom >= worldBounds(city.selectionBar).top, name + ' 被详情栏截断')
    for (const key of ['TechOpenButton', 'ResourcePlate', 'ResourcePlateRight', 'CollectAllButton']) {
      const control = city.card.getChildByName(key)
      if (control?.activeInHierarchy) assert.ok(!overlaps(box, worldBounds(control)), name + ' 被 ' + key + ' 遮挡')
    }
  }
}

function checkHiddenCaption(city: PainterCity & TerrainCity, name: string): void {
  const tile = city.gridTiles.find(t => t.nameLabel.string === name)!
  assert.ok(tile.node.activeInHierarchy && tile.icon.activeInHierarchy && tile.nameplate.active)
  for (const node of [tile.labelAnchor, tile.nameplate, tile.nameLabel.node, tile.levelLabel.node]) {
    assert.equal(node.activeInHierarchy, false, name + ' 的残片和隐形热区应一同收起')
  }
}

for (const { layout, cells, covered } of [
  { layout: '北侧', cells: northCells, covered: '箭场' },
  { layout: '混合', cells: mixedCells, covered: '铁矿场' },
]) test('#2808 ' + layout + '选中城门自动抬起镜头时隐藏顶栏残牌和热区，换楼和回城复原', () => {
  const city = fullCityCamera(360, cells) as PainterCity & TerrainCity & { lastRenderedSecond: number }
  const building = (name: string) => city.gridTiles.find(tile => tile.nameLabel.string === name)!
  const overviewY = city.stage.position.y
  const home = () => {
    assert.equal(city.stage.position.y, overviewY)
    checkCameraCaption(city, '主城')
    checkCameraCaption(city, covered)
  }
  const wall = () => {
    assert.equal(city.selectedId, 'fixture_wall')
    assert.equal(city.viewAdjusted, false)
    assert.ok(city.stage.position.y > overviewY + 80, '自动抬镜头必须真正触发')
    checkHiddenCaption(city, '主城')
    checkHiddenCaption(city, covered)
    checkCameraCaption(city, '城墙')
    checkCameraCaption(city, '医院')
    for (const tile of city.gridTiles.filter(t => t.labelAnchor.activeInHierarchy)) {
      assert.ok(worldBounds(tile.nameLabel.node).top <= city.contentHeight / 2 - 36,
        tile.nameLabel.string + ' 在顶栏渐变下残留')
    }
  }
  building('城墙').labelAnchor.emit('touch-start')
  wall()
  city.lastRenderedSecond = 0
  city.update()
  wall()
  const wallY = city.stage.position.y
  building('医院').labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_hospital')
  assert.ok(city.stage.position.y >= overviewY && city.stage.position.y < wallY, '换楼按新楼脚让出详情栏')
  checkCameraCaption(city, '主城')
  checkCameraCaption(city, covered)
  const touch = (y: number) => ({ target: city.stage, getAllTouches: () => [], getUILocation: () => ({ x: -260, y }) })
  city.stage.emit('touch-start', touch(40))
  city.stage.emit('touch-cancel', touch(40))
  assert.equal(city.selectedId, 'fixture_hospital', '取消手势不能收起医院详情')
  city.stage.emit('touch-start', touch(40))
  city.stage.emit('touch-end', touch(40))
  assert.equal(city.selectedId, null, '轻点空白收起详情，才能点到西南城门')
  assert.equal(city.selectionBar.getChildByName('SelectionBarBackground')!.activeInHierarchy, false)
  assert.equal(city.stage.position.y, overviewY)
  const gate = building('城墙')
  const point = gate.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
  assert.ok(gate.labelAnchor.activeInHierarchy && point.y > -city.contentHeight / 2 + 76)
  gate.node.emit('touch-start', { getUILocation: () => point })
  wall()
  city.stage.emit('touch-start', touch(128))
  city.stage.emit('touch-move', touch(124))
  city.stage.emit('touch-end', touch(124))
  assert.equal(city.viewAdjusted, true)
  assert.equal(city.selectedId, 'fixture_wall', '拖动空白区域保留当前选择')
  assert.ok(Math.abs(city.stage.position.y - wallY + 4) < 1e-6)
  checkHiddenCaption(city, '主城')
  checkCameraCaption(city, '城墙')
  city.card.getChildByName('ReturnMainCityButton')!.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_main_city')
  home()
  building(covered).labelAnchor.emit('touch-start')
  assert.equal(city.selectedTitle.string, covered + ' Lv1')
})

for (const height of [540, 600]) test('#2808 详情展开但镜头没有上移时，收起栏下热区并保留上方门牌 ' + height, () => {
  const city = southCamera(height)
  const hospital = city.gridTiles.find(tile => tile.nameLabel.string === '医院')!
  const gate = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
  const farm = city.gridTiles.find(tile => tile.nameLabel.string === '农田')!
  const overview = city.stage.position.y
  const caption = worldBounds(gate.labelAnchor)
  const bar = worldBounds(city.selectionBar)
  // 门牌挪到西塔后，540 高仍压在栏边，600 高有完整空隙。农田在两档都位于栏下。
  assert.ok(farm.labelAnchor.activeInHierarchy && overlaps(worldBounds(farm.labelAnchor), bar))
  assert.ok(gate.labelAnchor.activeInHierarchy)
  assert.equal(overlaps(caption, bar), height === 540)
  hospital.labelAnchor.emit('touch-start')
  assert.equal(city.stage.position.y, overview)
  assert.equal(city.selectedId, 'fixture_hospital')
  const checkDetails = () => {
    checkHiddenCaption(city, '农田')
    if (height === 540) {
      assert.equal(gate.labelAnchor.activeInHierarchy, false, '详情栏下的门牌仍可响应')
    } else {
      checkCameraCaption(city, '城墙')
    }
  }
  checkDetails()
  city.render()
  checkDetails()
  const touch = { target: city.stage, getAllTouches: () => [], getUILocation: () => ({ x: -320, y: -10 }) }
  city.stage.emit('touch-start', touch)
  city.stage.emit('touch-end', touch)
  assert.equal(city.selectedId, null)
  assert.ok(farm.labelAnchor.activeInHierarchy && gate.labelAnchor.activeInHierarchy)
  assert.deepEqual(worldBounds(gate.labelAnchor), caption)
})

test('A16 接地影在全部实体下方，选中、拖缩和秒刷新都保留同一楼脚', () => {
  const city = southCamera(360)
  const grid = city.stage.getChildByName('CityGrid')!
  const shadow = grid.getChildByName('BuildingShadows')
  assert.ok(shadow?.activeInHierarchy, '缺少地面与所有建筑之间的接地影')
  assert.ok(!shadow.hasEventListener('touch-start'))
  const layer = grid.children.indexOf(shadow)
  assert.ok(grid.children.indexOf(grid.getChildByName('Ground')!) < layer)
  assert.ok(city.gridTiles.every(tile => layer < grid.children.indexOf(tile.node)), '前楼阴影不能压暗后楼')
  const { calls } = shadow.getComponent(Graphics)!
  const tiles = city.gridTiles.filter(tile => buildingParts(tile).length > 0)
  assert.equal(tiles.length, 15)
  assert.equal(calls.length, tiles.length * 4)
  for (const [index, tile] of tiles.entries()) {
    const { plate } = tile
    const [outer, soft, inner, dark] = calls.slice(index * 4, index * 4 + 4)
    if (tile.nameLabel.string === '城墙') {
      const towers = buildingParts(tile)
      assert.equal(towers.length, 2)
      for (const [i, mark] of [outer!, inner!].entries()) {
        const tower = towers[i]!
        assert.equal(mark.name, 'ellipse')
        assert.ok(Math.abs(mark.args[0]! - plate.x - tower.position.x) < 1e-6)
        assert.ok(Math.abs(mark.args[0]! - plate.x) > mark.args[2]!, '塔影不能延伸到路心')
      }
      continue
    }
    assert.deepEqual([outer!.name, soft!.name, inner!.name, dark!.name], ['ellipse', 'fill', 'ellipse', 'fill'])
    assert.ok(soft!.color!.a > 0 && dark!.color!.a > soft!.color!.a && dark!.color!.a < 128)
    for (const mark of [outer!, inner!]) {
      const [x, y, rx, ry] = mark.args as [number, number, number, number]
      assert.ok(x > plate.x && y < plate.y, '左上主光应向右下投影')
      assert.ok(x - rx < plate.x && y + ry > plate.y, '接地影须覆盖实体脚点')
      assert.ok(x + rx < plate.x + plate.width / 2 && y - ry > plate.y - plate.height / 2,
        '阴影必须收进地皮，不能用触摸盒或建筑贴图的透明边界')
    }
    assert.ok(outer!.args[2]! > inner!.args[2]! && outer!.args[3]! > inner!.args[3]!)
  }
  const initial = calls.slice()
  city.viewAdjusted = true
  city.zoomTo(2.4)
  city.setFocus(20, -15)
  city.gridTiles.find(tile => tile.nameLabel.string === '兵营')!.node.emit('touch-start')
  city.gridTiles.find(tile => tile.nameLabel.string === '农田')!.node.emit('touch-start')
  city.render()
  assert.deepEqual(calls, initial)
  const farm = city.gridTiles.find(tile => tile.nameLabel.string === '农田')!
  city.panel = { ...city.panel, rows: city.panel.rows.map(row => ({ ...row, collectable: row.configId === 'farm' })) }
  city.render()
  assert.deepEqual(farm.graphics.calls.find(call => call.name === 'fill')?.color, new Color(120, 176, 96, 58))
  assert.deepEqual(calls, initial)
})

test('A16 接地影只跟随可见实体，取消放置、缺图与数据清空都清理阴影', () => {
  let ready = true
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true, undefined, () => ready) as PainterCity & TerrainCity
  const shadow = city.stage.getChildByName('CityGrid')!.getChildByName('BuildingShadows')
  assert.ok(shadow, '缺少接地影图层')
  const { calls } = shadow.getComponent(Graphics)!
  const count = () => calls.filter(mark => mark.name === 'ellipse').length
  assert.equal(count(), 0)
  city.attach(response(), 0)
  assert.equal(count(), 2)
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, true)
  assert.equal(count(), 2, '可建空地不投影')
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, false)
  assert.equal(count(), 2)
  ready = false
  city.render()
  assert.equal(count(), 0, '正稿、回退均不可用时不留投影')
  ready = true
  city.render()
  assert.equal(count(), 2)
  const row = { ...city.panel.rows[0]!, level: 0 }
  for (const state of [{ upgrading: true }, { paused: true }, { collectable: true }, {}]) {
    city.panel = { ...city.panel, rows: [{ ...row, ...state }] }
    city.render()
    assert.equal(count(), Object.keys(state).length ? 2 : 0, '取消首建后的空闲零级不投影')
  }
  city.attach(fifteenBuildings(), 0)
  assert.equal(count(), 30)
  city.renderGrid(buildCityGrid([]))
  assert.equal(count(), 0)
})

test('A16 连续切换楼牌后高亮、详情和升级都属于刚点的建筑', () => {
  const city = southCamera(600)
  const stable = city.gridTiles.find(tile => tile.nameLabel.string === '马厩')!
  const hospital = city.gridTiles.find(tile => tile.nameLabel.string === '医院')!
  const activeBase = (tile: PainterTile) => tile.graphics.calls.find(call => call.name === 'fill')?.color
  const upgraded: string[] = []
  city.onUpgrade = id => upgraded.push(id)
  stable.labelAnchor.emit('touch-start')
  assert.deepEqual(activeBase(stable), new Color(184, 134, 11, 48))
  hospital.labelAnchor.emit('touch-start')
  assert.equal(city.selectedTitle.string, '医院 Lv1')
  action(city, 'DetailUpgradeButton').emit('touch-start')
  assert.deepEqual(upgraded, ['hospital'])
  assert.deepEqual(activeBase(stable), new Color(214, 186, 132, 26), '切楼时上一栋仍显示选中光环')
  assert.deepEqual(activeBase(hospital), new Color(184, 134, 11, 48))
  city.render()
  assert.deepEqual(activeBase(hospital), new Color(184, 134, 11, 48))
})

test('A16 跨秒首开详情不消耗下一次进度刷新', () => {
  const city = southCamera(600) as PainterCity & TerrainCity & { lastRenderedSecond: number }
  city.lastRenderedSecond = 0
  city.gridTiles.find(tile => tile.nameLabel.string === '马厩')!.labelAnchor.emit('touch-start')
  assert.equal(city.lastRenderedSecond, 0, '选中时尚未用新时刻重建 panel')
  city.update()
  assert.equal(city.lastRenderedSecond, 1)
})

test('A16 手动镜头收起资源时原板内的铭牌恢复，重开后让出热区', () => {
  const city = southCamera(600)
  const plate = city.card.getChildByName('ResourcePlate')!
  const toggle = city.card.getChildByName('ResourceToggleButton')!
  const embassy = city.gridTiles.find(tile => tile.nameLabel.string === '使馆')!
  const base = { ...embassy.labelAnchor.position }
  const area = worldBounds(plate)
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(base.x - (area.left + area.right) / (2 * city.zoom),
    base.y - 16 * embassy.labelAnchor.scale.y - (area.top + area.bottom) / (2 * city.zoom))
  assert.ok(!embassy.labelAnchor.active || !overlaps(worldBounds(embassy.nameplate), area))
  toggle.emit('touch-start')
  assert.equal(plate.active, false)
  const verify = () => {
    assert.ok(embassy.labelAnchor.activeInHierarchy && overlaps(worldBounds(embassy.nameplate), area),
      '收起资源后仍在避让隐藏的板 ' + JSON.stringify({ area, box: worldBounds(embassy.nameplate), focus: [city.focusX, city.focusY] }))
    assert.deepEqual(worldBounds(embassy.labelAnchor), worldBounds(embassy.nameplate))
  }
  verify()
  city.render()
  verify()
  toggle.emit('touch-start')
  assert.ok(!embassy.labelAnchor.active || !overlaps(worldBounds(embassy.nameplate), area))
  toggle.emit('touch-start')
  verify()
  embassy.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_embassy')
})

test('A16 手动镜头拖过详情栏时，在楼脚附近显示可见铭牌并收起导航下的残片', () => {
  const city = southCamera(360)
  const keep = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
  keep.labelAnchor.emit('touch-start')
  const initial = city.gridTiles.map(tile => [tile.labelAnchor.active, { ...tile.labelAnchor.position }])
  city.viewAdjusted = true
  city.zoomTo(1.8)
  city.setFocus(150, 65)
  // Web Mobile 从 (351,184) 拖到 (526,18)，横向 +175，纵向 +166（引擎坐标）。
  city.setFocus(150 - 175 / 1.8, 65 - 166 / 1.8)
  const verify = () => {
    for (const name of ['马厩', '攻城工坊', '箭场', '医院']) {
      checkCameraCaption(city, name)
      const tile = city.gridTiles.find(t => t.nameLabel.string === name)!
      const plate = worldBounds(tile.nameplate)
      const icon = worldBounds(tile.icon)
      const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      // 只留最下方的台座可与牌面相接，近景要看得清立面和屋顶。
      const front = { ...icon, bottom: foot.y + (icon.top - foot.y) / 6 }
      assert.ok(!overlaps(plate, front), name + ' 铭牌压住正立面 ' + JSON.stringify({ plate, front }))
      const scale = tile.labelAnchor.scale.x * city.zoom
      assert.ok(tile.nameLabel.fontSize * scale <= 18 && tile.levelLabel.fontSize * scale >= 12,
        name + ' 的短屏近景铭牌应与操作栏文字相称')
    }
    checkHiddenCaption(city, '校场')
    assertNeighborBasesClear(city)
    return city.gridTiles.map(tile => [tile.labelAnchor.active, { ...tile.labelAnchor.position }])
  }
  const moved = verify()
  city.render()
  assert.deepEqual(verify(), moved, '秒刷新不能累积临时避让')
  const stable = city.gridTiles.find(tile => tile.nameLabel.string === '马厩')!
  stable.node.emit('touch-start', { getUILocation: () => new Vec3(271 - 480, 0) })
  assert.equal(city.selectedId, 'fixture_stable')
  verify()
  city.card.getChildByName('ReturnMainCityButton')!.emit('touch-start')
  assert.deepEqual(city.gridTiles.map(tile => [tile.labelAnchor.active, { ...tile.labelAnchor.position }]), initial)
})

test('A16 校场屋顶完全移入详情栏后收起楼牌和热区，拖回时恢复同一栋楼', () => {
  const city = southCamera(600)
  const drill = city.gridTiles.find(tile => tile.nameLabel.string === '校场')!
  const workshop = city.gridTiles.find(tile => tile.nameLabel.string === '攻城工坊')!
  drill.labelAnchor.emit('touch-start')
  city.viewAdjusted = true
  city.zoomTo(1.5)
  // 校场与攻城工坊须同时在画面内，沿两座建筑之间的竖线拖动。
  const focusX = (drill.plate.x + workshop.plate.x) / 2
  city.setFocus(focusX, drill.plate.y)
  checkCameraCaption(city, '校场')
  checkCameraCaption(city, '攻城工坊')
  const anchor = worldBounds(drill.labelAnchor)
  const verify = () => {
    const icon = worldBounds(drill.icon)
    // 校场母版第 43 行才出现实色，透明留白仍在视口内时也要收起悬空的铭牌。
    assert.ok(icon.top > worldBounds(city.selectionBar).top)
    assert.ok(icon.top - (icon.top - icon.bottom) * 43 / 256 < worldBounds(city.selectionBar).top)
    checkHiddenCaption(city, '校场')
    assert.ok(worldBounds(workshop.nameplate).top < worldBounds(city.selectionBar).top)
    checkHiddenCaption(city, '攻城工坊')
    checkCameraCaption(city, '使馆')
    assert.equal(city.selectedId, 'fixture_drill_ground')
    assert.match(city.selectedTitle.string, /^校场 /)
    assert.ok(workshop.node.hasEventListener('touch-start'))
  }
  const bounds = worldBounds(drill.icon)
  const halfMargin = (bounds.top - bounds.bottom) * 43 / 512
  const boundary = worldBounds(city.selectionBar).top + halfMargin
  city.setFocus(focusX, drill.plate.y + (bounds.top - boundary) / city.zoom)
  verify()
  city.render()
  verify()
  city.setFocus(focusX, drill.plate.y)
  checkCameraCaption(city, '校场')
  assert.deepEqual(worldBounds(drill.labelAnchor), anchor)
  checkCameraCaption(city, '攻城工坊')
  workshop.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_siege_workshop')
  drill.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_drill_ground')
})

test('A16 放大选工坊前后医院牌完整，离开校场后收起双栏之间的残片', () => {
  const city = southCamera(600)
  const drill = city.gridTiles.find(tile => tile.nameLabel.string === '校场')!
  drill.labelAnchor.emit('touch-start')
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(0, 36)
  checkCameraCaption(city, '医院')
  const workshop = city.gridTiles.find(tile => tile.nameLabel.string === '攻城工坊')!
  workshop.node.emit('touch-start', { getUILocation: () => new Vec3(261 - 480, 300 - 390) })
  assert.equal(city.selectedId, 'fixture_siege_workshop')
  for (const name of ['医院', '攻城工坊']) checkCameraCaption(city, name)
  checkHiddenCaption(city, '校场')
  assertNeighborBasesClear(city)
})

test('A16 主堡铭牌夹在资源板与研究入口之间时，向城堡内侧让位并在回城时复原', () => {
  const city = southCamera(360)
  const keep = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
  keep.labelAnchor.emit('touch-start')
  const homeCaption = worldBounds(keep.labelAnchor)
  const homeX = keep.labelAnchor.position.x
  city.viewAdjusted = true
  city.zoomTo(1.8)
  city.setFocus(150, 65)
  const verify = () => {
    const caption = worldBounds(keep.nameplate)
    const resources = worldBounds(city.card.getChildByName('ResourcePlate')!)
    const tech = worldBounds(city.card.getChildByName('TechOpenButton')!)
    const base = worldBounds(keep.node)
    const width = city.contentWidth
    const height = city.contentHeight
    assert.ok(caption.left >= -width / 2 + city.safeInsets.left + 4 - 1e-6,
      '铭牌左侧超出安全视区 ' + JSON.stringify(caption))
    assert.ok(caption.right <= width / 2 - city.safeInsets.right - 4 + 1e-6,
      '铭牌右侧超出安全视区 ' + JSON.stringify(caption))
    assert.ok(caption.bottom >= -height / 2 + city.safeInsets.bottom + 4 - 1e-6,
      '铭牌底部超出安全视区 ' + JSON.stringify(caption))
    assert.ok(caption.top <= height / 2 - city.safeInsets.top - 4 + 1e-6,
      '铭牌顶部超出安全视区 ' + JSON.stringify(caption))
    for (const node of [keep.nameplate, keep.nameLabel.node, keep.levelLabel.node]) {
      assert.ok(boxGap(worldBounds(node), resources) >= 8 - 1e-6, '主堡文字或牌面压住资源板')
    }
    assert.ok(caption.bottom >= tech.top + 8 - 1e-6, '主堡牌下沿压住研究入口')
    assert.ok(caption.left < (base.left + base.right) / 2, '主堡牌横移过远')
    assert.deepEqual(worldBounds(keep.labelAnchor), caption, '热区与整块铭牌一起让位')
    assertNeighborBasesClear(city)
    return caption
  }
  const below = verify()
  const base = worldBounds(keep.node)
  assert.ok(below.right > (base.left + base.right) / 2, '让开阶口后铭牌仍应跨过主堡中线')
  assert.ok(Math.abs(keep.labelAnchor.position.x - homeX) < 1e-6, '纵向可避让时保留阶口左侧的原始横坐标')
  city.render()
  assert.deepEqual(verify(), below)
  // 复现研究入口位于详情栏上沿的旧布局，纵向通道关闭后必须横移，完整保留实测反例。
  const tech = city.card.getChildByName('TechOpenButton')!
  const docked = new Vec3(tech.position.x, tech.position.y, 0)
  tech.setPosition(new Vec3(-380, worldBounds(city.selectionBar).top + 17, 0))
  city.setFocus(150, 65)
  const shifted = verify()
  assert.ok(shifted.left >= worldBounds(city.card.getChildByName('ResourcePlate')!).right + 8 - 1e-6)
  tech.setPosition(docked)
  city.setFocus(150, 65)
  assert.deepEqual(verify(), below)
  city.card.getChildByName('ReturnMainCityButton')!.emit('touch-start')
  assert.deepEqual(worldBounds(keep.labelAnchor), homeCaption)
})

test('A16 矮屏近景的兵营及学院铭牌避开顶栏暗部，移出后清理热区', () => {
  const city = southCamera(360)
  city.gridTiles.find(tile => tile.nameLabel.string === '主城')!.labelAnchor.emit('touch-start')
  city.viewAdjusted = true
  city.zoomTo(1.8)
  const verify = (name: string) => {
    const tile = city.gridTiles.find(t => t.nameLabel.string === name)!
    checkCameraCaption(city, name)
    for (const node of [tile.nameLabel.node, tile.levelLabel.node, tile.labelAnchor]) {
      assert.ok(worldBounds(node).top <= city.contentHeight / 2 - city.safeInsets.top - 36,
        name + ' 的可见文字压在顶栏暗部')
    }
  }
  city.setFocus(150, 65)
  verify('兵营')
  verify('学院')
  const barracks = city.gridTiles.find(tile => tile.nameLabel.string === '兵营')!
  const academy = city.gridTiles.find(tile => tile.nameLabel.string === '学院')!
  const initial = worldBounds(barracks.nameplate)
  const tower = worldBounds(barracks.icon)
  const center = (initial.left + initial.right) / 2
  assert.ok(center >= tower.left && center <= tower.right, '兵营牌的中心应在自身楼宽以内')
  assert.ok(initial.bottom >= tower.top - (tower.top - tower.bottom) * 0.15, '兵营牌应在实色屋顶以上')
  assert.ok(!overlaps(initial, worldBounds(academy.icon)), '兵营牌不能错放在学院楼上')
  assertNeighborBasesClear(city)
  city.render()
  verify('兵营')
  assert.deepEqual(worldBounds(barracks.nameplate), initial)
  city.setFocus(150 - 175 / 1.8, 65 - 166 / 1.8)
  const edge = worldBounds(academy.icon)
  const header = city.contentHeight / 2 - city.safeInsets.top - 36
  assert.ok(edge.top > header && edge.bottom < header, '学院在顶栏下只剩楼脚')
  checkHiddenCaption(city, '学院')
  checkHiddenCaption(city, '兵营')
  const stable = city.gridTiles.find(tile => tile.nameLabel.string === '马厩')!
  stable.labelAnchor.emit('touch-start')
  city.render()
  assert.equal(city.selectedId, 'fixture_stable')
  checkHiddenCaption(city, '学院')
  city.setFocus(150, 65)
  verify('兵营')
  verify('学院')
  assert.deepEqual(worldBounds(barracks.nameplate), initial)
  academy.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_academy')
  barracks.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'fixture_barracks')
  verify('兵营')
})

test('A16 矮屏拖动后主堡铭牌避开马厩基座', () => {
  const city = southCamera(360)
  const keep = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
  keep.labelAnchor.emit('touch-start', { propagationStopped: false })
  assert.equal(city.selectedId, 'fixture_main_city')
  city.viewAdjusted = true
  city.zoomTo(1.8)
  city.setFocus(150, 65)
  assertNeighborBasesClear(city)
})

test('A16 临时抬起的校场铭牌要让出攻城工坊基座，刷新和回主堡后仍可点选', () => {
  const height = 600
  const city = southCamera(height)
  const drill = city.gridTiles.find(tile => tile.nameLabel.string === '校场')!
  const workshop = city.gridTiles.find(tile => tile.nameLabel.string === '攻城工坊')!
  drill.labelAnchor.emit('touch-start', { propagationStopped: false })
  assert.equal(city.selectedId, 'fixture_drill_ground')
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(0, 36)
  const point = new Vec3(261 - 480, height / 2 - 390)
  const local = workshop.node.getComponent(UITransform)!.convertToNodeSpaceAR(point)
  assert.ok(anchors.scenePointInFootprint(local.x, local.y, workshop.plate.width, workshop.plate.height))
  assertNeighborBasesClear(city)
  city.render()
  assertNeighborBasesClear(city)
  workshop.node.emit('touch-start', { getUILocation: () => point })
  assert.equal(city.selectedId, 'fixture_siege_workshop')
  city.card.getChildByName('ReturnMainCityButton')!.emit('touch-start', { propagationStopped: false })
  assert.equal(city.selectedId, 'fixture_main_city')
  assertNeighborBasesClear(city)
})

// 轮换各可建楼型时，山口的高牌会落在主路，南场的低牌会进入底栏。
// 坐标顺序与 fifteenBuildings 一致，内侧地块不放功能墙。
for (const [height, cells] of [
  // #2799 工坊、马厩互相拦截楼脚点按，箭场牌曾压到相邻的功能城墙。
  [360, ['33','11','43','40','24','01','14','52','54','04','31','35','00','45','50']],
  [600, ['33','20','34','11','50','24','43','40','14','52','01','54','31','04','25']],
  // #2798 门西三块相邻地皮的攻城工坊和伐木场，矮屏下的铭牌曾盖住旗塔。
  [360, ['33','25','20','50','34','43','11','24','40','01','14','32','54','31']],
  [360, ['33','03','53','55','51','23','42','10','22','20','25','34','50','11']],
  [360, ['33','12','15','30','21','44','05','02','13','53','03','51','55','42','52']],
  [444, ['33','03','53','55','51','23','42','10','22','20','25','34','50','11']],
  [360, ['33','11','43','40','24','01','14','32','54','04','31','35','00','45','50']],
  [444, ['33','50','11','24','43','14','40','01','32','31','54','04','35','00']],
  [444, ['33','55','42','10','23','25','22','20','34','11','50','43','24','40','51']],
  [444, ['33','10','22','20','25','50','34','11','43','40','24','14','01','32']],
  [483, ['33','24','40','01','14','54','32','31','04','00','35','45','41','52']],
  [540, ['33','30','05','02','44','03','13','53','51','42','55','23','10','22']],
] as const) {
  test('A16 轮换楼型仍避让主路和上下栏 ' + height + ' ' + cells.join('-'), () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, width, h) => {
        if (key === 'city.scene.reference') return true
        if (key !== 'city.wall' || !width || !h) return false
        const ui = node.getComponent(UITransform) ?? node.addComponent(UITransform)
        ui.setContentSize(new Size(width, h))
        return true
      }) as PainterCity & TerrainCity
    const resp = fifteenBuildings()
    const buildings = cells.map((cell, i) => ({ ...resp.buildings[i]!,
      gridX: Number(cell[0]), gridY: Number(cell[1]), level: i === 0 ? 8 : 1 }))
    city.attach({ ...resp, buildings, buildOptions: [] }, 0)
    checkPlaqueRoads(city)
    assertCityControlsClear(city)
    const grid = city.stage.getChildByName('CityGrid')!
    const walls = gateNames.flatMap(name => {
      const wall = grid.getChildByName(name)
      assert.ok(wall?.activeInHierarchy, name + ' 应随城门显示')
      if (name.endsWith('Wing')) return [worldBounds(wall)]
      const jamb = wall.getChildByName('GateJamb')
      assert.ok(jamb?.activeInHierarchy, name + ' 缺少低墙垛')
      return [worldBounds(wall), worldBounds(jamb)]
    })
    assertNeighborBasesClear(city)
    for (const tile of city.gridTiles.filter(tile => tile.nameplate.activeInHierarchy)) {
      const plaque = worldBounds(tile.nameplate)
      const wallGap = Math.min(...walls.map(wall => boxGap(wall, plaque)))
      assert.ok(wallGap >= 2, tile.nameLabel.string + ' 铭牌到城门净距 ' + wallGap)
      const gap = plaque.bottom + height / 2 - 60
      assert.ok(gap >= 2, tile.nameLabel.string + ' 铭牌到导航净距 ' + gap)
    }
  })
}

test('A16 偏移铭牌按本楼选中，同格换楼和清空后不保留旧处理器', () => {
  const height = 600
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
  const resp = response()
  const keep = resp.buildings[0]!
  const tile = city.gridTiles.find(item => item.plate.gridX === 2 && item.plate.gridY === 0)!
  for (const [configId, name] of [['lumber_camp', '伐木场'], ['warehouse', '仓库']] as const) {
    const row = { ...keep, id: 'fixture_' + configId, configId, name, gridX: 2, gridY: 0 }
    city.attach({ ...resp, buildings: [keep, row], buildOptions: [] }, 0)
    assert.equal(city.selectedId, null)
    const plaque = worldBounds(tile.nameplate)
    const point = new Vec3((plaque.left + plaque.right) / 2, (plaque.top + plaque.bottom) / 2)
    const local = tile.node.getComponent(UITransform)!.convertToNodeSpaceAR(point)
    if (configId === 'lumber_camp') {
      // p02 两侧都有支路。牌面应贴住楼脚并覆盖本楼中线，不能越过北面的支路。
      const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      assert.ok(plaque.left < foot.x && foot.x < plaque.right)
      assert.ok(plaque.top <= foot.y && foot.y - plaque.top <= 4 * city.stage.scale.y)
      checkPlaqueRoads(city)
      assert.equal(anchors.scenePointInFootprint(local.x, local.y, tile.plate.width, tile.plate.height), false)
      tile.node.emit('touch-start', { getUILocation: () => point })
      assert.equal(city.selectedId, null, '地面仍按实际菱形基座命中')
    }
    const event = { getUILocation: () => point, propagationStopped: false }
    tile.labelAnchor.emit('touch-start', event)
    assert.equal(city.selectedId, row.id, name + '铭牌应选中当前格实例')
    assert.equal(event.propagationStopped, false, '铭牌应允许向舞台冒泡')
  }
  city.attach(resp, 0)
  assert.equal(tile.labelAnchor.active, false)
  assert.equal(tile.labelAnchor.hasEventListener('touch-start'), false)
})

for (const height of [360, 540, 600]) {
  test('#2807 主堡正门两侧短阶接入长阶，铭牌退到台阶左边 ' + height, () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    city.attach(response(), 0)
    const keep = city.gridTiles.find(tile => tile.nameLabel.string === '主城')!
    const box = keep.icon.getComponent(UITransform)!
    assert.equal(keep.icon.scale.x, -1, '只翻转主堡贴图，短阶应朝东南')
    assert.equal(keep.node.scale.x, 1)
    assert.equal(keep.nameplate.scale.x, 1)
    const terrain = city.stage.getComponent(UITransform)!
    const toSource = (u: number, v: number) => {
      const point = box.convertToWorldSpaceAR(new Vec3((u / 512 - box.anchorX) * box.width,
        (1 - box.anchorY - v / 512) * box.height))
      const local = terrain.convertToNodeSpaceAR(point)
      return { x: 768 + local.x * 1.536 / city.sceneLayout.scale, y: 512 - local.y * 1.536 / city.sceneLayout.scale }
    }
    // 独立以母版门槛和短阶下沿延长线，量其与长阶第一条石沿 (844,346) → (907,335) 的交点。
    const door = toSource(195, 397), lip = toSource(144, 456.5)
    const dx = lip.x - door.x, dy = lip.y - door.y
    assert.ok(dx > 0 && dy > 0)
    for (const point of [toSource(180, 471), lip, toSource(108, 442)]) {
      const u = ((point.x - 844) * dy - (point.y - 346) * dx) / (63 * dy + 11 * dx)
      assert.ok(u >= 0 && u <= 1, '短阶越过长阶侧沿 ' + u)
    }
    const stepLeft = terrain.convertToWorldSpaceAR(new Vec3((818 - 768) * city.sceneLayout.scale / 1.536, 0))
    assert.ok(worldBounds(keep.labelAnchor).right < stepLeft.x, '主堡铭牌盖住阶口')
    assert.ok(box.width * city.zoom >= 64, '不能靠缩成小图标来给石阶让路')
  })
}

for (const [kind, detailName, failure] of [
  ['barracks', 'BarracksShields', '短屏盾牌缩成零散暗点'],
  ['farm', 'FarmRows', '短屏田垄与草地混色'],
  ['drill_ground', 'DrillYard', '短屏校场训练区与木人缩成暗点'],
] as const) {
  test('#2818 总览细节只在对应楼体内部，换楼和空地复用时消失 ' + kind, () => {
    const city = setupPainter(360, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height: 360 }) }, true, true, true) as PainterCity & TerrainCity
    const base = response()
    const row = fifteenBuildings().buildings.find(b => b.configId === kind)!
    const plot = { ...row, gridX: 0, gridY: 2 }
    const attach = (configId: string) => city.attach({ ...base, buildings: [...base.buildings, { ...plot, configId }] }, 0)
    attach(kind)
    const tile = city.gridTiles.find(t => t.plate.gridX === 0 && t.plate.gridY === 2)!
    const detail = tile.icon.getChildByName(detailName)
    assert.ok(detail?.activeInHierarchy, failure)
    assert.ok(!detail.hasEventListener('touch-start'))
    const icon = tile.icon.getComponent(UITransform)!
    const paint = detail.getComponent(Graphics)!
    const vertices = paint.calls.filter(c => c.name === 'moveTo' || c.name === 'lineTo')
    assert.ok(vertices.length > 0)
    if (kind === 'drill_ground') {
      const points = vertices.map(({ args }) => [args[0]! + 128, 207 - args[1]!] as const)
      for (const [x, y] of [[108, 154], [146, 167]] as const) {
        for (const side of [-1, 1]) {
          assert.ok(points.some(([u, v]) => Math.abs(v - y) <= 7 && Math.abs(u - x - 20 * side) <= 4),
            '训练木人应有横臂 ' + [x, y, side])
        }
      }
      assert.ok(points.some(([x, y]) => x < 60 && y > 140), '缺校场左围栏')
      assert.ok(points.some(([x, y]) => x > 190 && y > 158), '缺校场右围栏')
    }
    for (const { args } of vertices) {
      const u = icon.anchorX + args[0]! * detail.scale.x / icon.width
      const v = 1 - icon.anchorY - args[1]! * detail.scale.y / icon.height
      for (const dx of [-4, 0, 4]) for (const dy of [-4, 0, 4]) {
        assert.ok(buildingArtContains(kind, u + dx / 256, v + dy / 256),
          '细节越出建筑实色轮廓 ' + [kind, u * 256, v * 256, dx, dy])
      }
    }
    const count = paint.calls.length
    city.zoomTo(1.5)
    city.render()
    assert.equal(paint.calls.length, count)
    attach(kind === 'barracks' ? 'farm' : 'barracks')
    assert.equal(detail.activeInHierarchy, false)
    city.attach(base, 0)
    assert.equal(detail.activeInHierarchy, false)
    attach(kind)
    assert.ok(detail.activeInHierarchy)
    assert.equal(paint.calls.length, count)
  })
}

test('#2816 仅主堡正稿的石面随图受光，缩放、换楼和回收不留下亮块', () => {
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true) as PainterCity & TerrainCity
  const resp = response()
  city.attach(resp, 0)
  const tile = city.gridTiles.find(t => t.nameLabel.string === '主城')!
  const light = tile.icon.getChildByName('KeepLighting')
  assert.ok(light?.activeInHierarchy, '翻面后主堡左侧仍为暗面')
  const graphics = light.getComponent(Graphics)!
  const material = graphics.customMaterial!
  assert.equal(material.settings!.effectName, 'internal/builtin-graphics')
  const blend = material.settings!.states.blendState.targets[0]!
  assert.equal(blend.blendSrc, Graphics.BlendState.DST_COLOR)
  assert.equal(blend.blendDst, Graphics.BlendState.SRC_COLOR)
  const snapshot = graphics.calls.slice()
  const box = tile.icon.getComponent(UITransform)!
  assert.equal(light.scale.x * 512, box.width)
  assert.equal(light.scale.y * 512, box.height)
  const vertices = snapshot.filter(c => c.name === 'moveTo' || c.name === 'lineTo')
  assert.ok(vertices.length > 0)
  for (const { args } of vertices) {
    const u = args[0]! / 512 + box.anchorX, v = 1 - box.anchorY - args[1]! / 512
    // 最小总览下半个屏幕像素约占 3.3 个母版像素，保留整四像素的边缘采样余量。
    for (const dx of [-4, 0, 4]) for (const dy of [-4, 0, 4]) {
      assert.ok(buildingArtContains('main_city', u + dx / 512, v + dy / 512),
        '受光区域越出主堡轮廓 ' + [u * 512, v * 512, dx, dy])
    }
  }
  city.zoomTo(1.5)
  city.render()
  assert.deepEqual(graphics.calls, snapshot)
  assert.equal(tile.icon.getChildByName('KeepLighting'), light)
  const barracks = fifteenBuildings().buildings.find(b => b.configId === 'barracks')!
  city.attach({ ...resp, buildings: [{ ...barracks, gridX: 3, gridY: 3 }] }, 0)
  assert.equal(tile.icon.scale.x, 1)
  assert.equal(light.activeInHierarchy, false, '旧地皮复用时只有主堡层可以受光')
  city.attach(resp, 0)
  assert.equal(light.activeInHierarchy, true)
  assert.equal(graphics.customMaterial, material)
  city.onDestroy()
  assert.equal(material.destroyed, true)
})

test('#2807 不同旧档城墙归位西南门，取消后还原原址与绘制次序', () => {
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true) as PainterCity & TerrainCity
  const base = response(), wall = fifteenBuildings().buildings.find(row => row.configId === 'wall')!
  const grid = city.stage.getChildByName('CityGrid')!
  const order = () => {
    assert.deepEqual(grid.children.filter(child => child.name.startsWith('Grid-')).map(child => child.name),
      Array.from(anchors.scenePlatesBackToFront(city.gridTiles.map(tile => tile.plate)), p => 'Grid-' + (6 * p.gridY + p.gridX)))
    assert.equal(grid.children[grid.children.length - 1]!.name, 'CityNameplates')
  }
  for (const [gridX, gridY] of [[0, 0], [1, 0], [5, 5], [0, 2]] as const) {
    const tile = city.gridTiles.find(t => t.plate.gridX === gridX && t.plate.gridY === gridY)!
    const original = tile.plate
    city.attach({ ...base, buildings: [...base.buildings, { ...wall, gridX, gridY }] }, 0)
    assert.equal(tile.plate.depth, 495.5, '功能墙仍在旧地块')
    assert.ok(Math.abs(tile.node.position.x / city.sceneLayout.scale + 179) < 1e-6)
    assert.equal(tile.node.position.y, tile.plate.y)
    assert.equal(tile.icon.active, false, '整幅城墙会封住门洞')
    assert.equal(tile.nameLabel.string, '城墙')
    const towers = tile.node.children.filter(child => child.name.startsWith('GateTower'))
    assert.equal(towers.length, 2)
    for (const tower of towers) {
      assert.ok(tower.activeInHierarchy && !tower.hasEventListener('touch-start'))
      const point = tower.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
      city.selectedId = null
      city.stage.emit('touch-start', { target: city.stage, getAllTouches: () => [], getUILocation: () => point })
      assert.equal(city.selectedId, wall.id, '两侧门楼都应打开同一城墙实例')
    }
    order()
    city.attach(base, 0)
    assert.deepEqual(tile.plate, original)
    assert.equal(tile.node.position.x, original.x)
    assert.equal(tile.node.position.y, original.y)
    assert.equal(tile.labelAnchor.active, false)
    assert.ok(towers.every(node => !node.activeInHierarchy))
    order()
  }
})

for (const height of [360, 540, 600]) {
  test('#2820 选中城墙后两座门塔的塔脚均留在详情栏上方 ' + height, () => {
    const city = northAfterCancellation(height)
    const gate = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
    gate.labelAnchor.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_wall')
    const bar = worldBounds(city.selectionBar.getChildByName('SelectionBarBackground')!)
    for (const part of ['GateTowerWest', 'GateTowerEast']) {
      const tower = worldBounds(gate.node.getChildByName(part)!)
      assert.ok(tower.bottom - bar.top >= 4 - 1e-6, part + ' 距详情栏 ' + (tower.bottom - bar.top))
    }
  })
}

test('#2820 短屏两翼空地收到轻点后收起详情并恢复总览', () => {
  const city = northAfterCancellation(360)
  const gate = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
  const homeY = city.stage.position.y
  for (const x of [295, -295]) {
    gate.labelAnchor.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_wall')
    const point = new Vec3(x, 71, 0)
    const hit = worldBounds(city.stage)
    assert.ok(hit.left <= x && x <= hit.right && hit.bottom <= point.y && point.y <= hit.top,
      '两翼空地超出触摸框 ' + JSON.stringify({ x, hit }))
    const event = { target: city.stage, getAllTouches: () => [], getUILocation: () => point }
    city.stage.emit('touch-start', event)
    city.stage.emit('touch-end', event)
    assert.equal(city.selectedId, null)
    assert.equal(city.stage.position.y, homeY)
  }
})

for (const height of [360, 540, 600]) {
  test('#2820 中期城墙铭牌与建造入口的点击区域分开 ' + height, () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    const base = fifteenBuildings()
    const buildings = base.buildings.map((row, i) => ({ ...row,
      gridX: Number(northCells[i]![0]), gridY: Number(northCells[i]![1]),
    })).filter((_, i) => i < 7 || i === 14)
    city.attach({ ...base, buildings, buildOptions: response().buildOptions }, 0)
    const gate = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
    const button = action(city, 'DetailBuildButton')
    gate.labelAnchor.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_wall')
    assert.ok(button.activeInHierarchy && gate.labelAnchor.activeInHierarchy)
    const gap = boxGap(worldBounds(button), worldBounds(gate.labelAnchor))
    assert.ok(gap >= 8 - 1e-6, '城墙铭牌和建造按钮间距 ' + gap)
  })
}

function northAfterCancellation(height: number): PainterCity & TerrainCity {
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
  const base = fifteenBuildings()
  const buildings = base.buildings.map((row, i) => ({ ...row,
    gridX: Number(northCells[i]![0]), gridY: Number(northCells[i]![1]),
  })).filter(row => row.configId !== 'lumber_camp')
  city.attach({ ...base, buildings, buildOptions: [{ ...response().buildOptions[0]!, configId: 'lumber_camp', name: '伐木场' }] }, 0)
  return city
}

for (const height of [360, 540, 600]) {
  test('#2806 选址时铭牌让出释放地块和全部金色落点，关闭后还原 ' + height, () => {
    const city = northAfterCancellation(height)
    const button = action(city, 'DetailBuildButton')
    const plots = city.gridTiles.filter(tile => !tile.nameplate.active)
    const stable = city.gridTiles.find(tile => tile.nameLabel.string === '马厩')!
    const initial = worldBounds(stable.labelAnchor)
    const assertOpen = () => {
      assert.equal(city.buildMode, true)
      assert.equal(plots.length, 22)
      const covered: string[] = []
      for (const tile of city.gridTiles) {
        if (!tile.nameplate.activeInHierarchy) continue
        const hit = worldBounds(tile.labelAnchor)
        for (const plot of plots) {
          const center = plot.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0))
          const dx = Math.max(hit.left - center.x, center.x - hit.right, 0) / city.stage.scale.x
          const dy = Math.max(hit.bottom - center.y, center.y - hit.top, 0) / city.stage.scale.y
          if (dx < 8 && dy < 8) covered.push(tile.nameLabel.string + ' 压住 ' + plot.plate.gridX + ',' + plot.plate.gridY)
        }
      }
      assert.deepEqual(covered, [], '金色十字和选地热区须露出')
      assert.equal(city.card.getChildByName('Message')!.getComponent(Label)!.string, '', '建造状态栏已说明选址，场内不重复叠字')
      assert.match(city.selectedStatus.string, /金色落点/)
    }
    button.emit('touch-start')
    assertOpen()
    city.render()
    assertOpen()
    button.emit('touch-start')
    assert.equal(city.buildMode, false)
    assert.equal(stable.nameplate.activeInHierarchy, true)
    assert.deepEqual(worldBounds(stable.labelAnchor), initial)
  })

  test('#2806 选址金圈被前景热区截获时仍提交所见的格位 ' + height, () => {
    const city = northAfterCancellation(height)
    const calls: unknown[][] = []
    city.onUpgrade = (id, x, y) => calls.push([id, x, y])
    // 东西侧农田错开后，前两个落点由本格接收。保留这两处选址，并在另外四处验证邻格截获。
    for (const [x, y, offsetX, intercepted] of [
      [3, 4, 0, false], [1, 4, 0, false], [5, 2, 0, true], [1, 3, 0, true], [5, 1, 5, true], [5, 3, 0, true],
    ] as const) {
      action(city, 'DetailBuildButton').emit('touch-start')
      const plot = city.gridTiles.find(tile => tile.plate.gridX === x && tile.plate.gridY === y)!
      assert.equal(plot.nameplate.active, false)
      const point = plot.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(offsetX, -10, 0))
      const target = city.gridTiles.slice().reverse().find(tile => {
        const box = worldBounds(tile.node)
        return box.left <= point.x && point.x <= box.right && box.bottom <= point.y && point.y <= box.top
      })!
      assert.equal(target !== plot, intercepted, '金圈真实接收格与预期不符 ' + plot.node.name)
      target.node.emit('touch-start', { target: target.node, getUILocation: () => point })
      assert.equal(city.buildPicker.active, true, '邻楼不能截走金圈 ' + plot.node.name)
      city.buildPicker.choose('lumber_camp')
      assert.deepEqual(calls.splice(0), [['lumber_camp', x, y]], '选址只能回传金圈所属格')
      assert.equal(city.buildMode, false)
    }
  })
}

for (const height of [360, 540, 600]) {
  test('#2822 建造时上拖能把最南端的空地金圈完整移出详情栏 ' + height, () => {
    const city = northAfterCancellation(height)
    action(city, 'DetailBuildButton').emit('touch-start')
    const plots = city.gridTiles.filter(tile => !tile.nameplate.active)
    assert.ok(plots.length > 0)
    const start = new Vec3(100, 0, 0)
    const end = new Vec3(100, 140, 0)
    const event = (point: Vec3) => ({ target: city.stage, getAllTouches: () => [], getUILocation: () => point })
    city.stage.emit('touch-start', event(start))
    city.stage.emit('touch-move', event(end))
    city.stage.emit('touch-end', event(end))
    city.render()
    const bar = worldBounds(city.selectionBar)
    for (const plot of plots) {
      const bottom = plot.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, -12, 0)).y
      assert.ok(bottom >= bar.top + 4 - 1e-6, plot.node.name + ' 金圈距选址栏 ' + (bottom - bar.top))
    }
    action(city, 'DetailBuildButton').emit('touch-start')
    assert.ok(Math.abs(city.stage.position.y) <= anchors.scenePanLimit(height, city.terrainHeight, city.stage.scale.y) + 1e-6,
      '退出选址后收回建造专用拖动余量')
  })
}

test('#2806 选址栏背景阻断其下方的空地，收起时让出城景', () => {
  const city = northAfterCancellation(600)
  const background = city.selectionBar.getChildByName('SelectionBarBackground')!
  assert.equal(background.activeInHierarchy, false)
  action(city, 'DetailBuildButton').emit('touch-start')
  const plot = city.gridTiles.find(tile => tile.plate.gridX === 5 && tile.plate.gridY === 0)!
  const point = plot.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
  const box = worldBounds(background)
  assert.ok(box.left < point.x && point.x < box.right && box.bottom < point.y && point.y < box.top)
  assert.equal(background.activeInHierarchy, true)
  const target = background.hasEventListener('touch-start') ? background : plot.node
  target.emit('touch-start', { target, getUILocation: () => point })
  assert.equal(city.buildPicker.active, false, '详情栏空白不能打开建造选择器')
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(background.activeInHierarchy, false)
})

test('A16 空闲建造入口让出西营，两次取消分别恢复空闲和选中布局', () => {
  for (const height of [360, 540, 600]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    const resp = fifteenBuildings()
    const buildings = resp.buildings.filter(row => ['main_city', 'wall', 'barracks'].includes(row.configId))
      .map(row => row.configId === 'main_city' ? row : { ...row, gridX: 0, gridY: row.configId === 'wall' ? 0 : 2 })
    city.attach({ ...resp, buildings }, 0)
    const build = action(city, 'DetailBuildButton')
    const tech = city.card.getChildByName('TechOpenButton')!
    const idle = worldBounds(build)
    assert.ok(idle.top + 4 <= worldBounds(tech).bottom && idle.bottom >= -height / 2 + 76, JSON.stringify({ height, idle }))
    for (const tile of city.gridTiles.filter(tile => tile.icon.active)) {
      assert.equal(overlaps(idle, worldBounds(tile.icon)), false, tile.nameLabel.string)
      assert.equal(overlaps(idle, worldBounds(tile.nameplate)), false, tile.nameLabel.string)
    }
    build.emit('touch-start')
    assert.equal(city.buildMode, true)
    assert.equal(overlaps(worldBounds(build), worldBounds(city.selectedTitle.node)), false)
    build.emit('touch-start')
    assert.equal(city.buildMode, false)
    assert.deepEqual(worldBounds(build), idle)
    const wall = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
    wall.node.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_wall')
    const selected = worldBounds(build)
    assert.equal(overlaps(selected, worldBounds(city.selectedTitle.node)), false)
    assert.equal(overlaps(selected, worldBounds(tech)), false)
    build.emit('touch-start')
    build.emit('touch-start')
    assert.equal(city.selectedId, 'fixture_wall')
    assert.deepEqual(worldBounds(build), selected)
  }
})

for (const height of [360, 540]) test('A16 引导退出恢复资源两翼并保留手动收展 ' + height, () => {
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const city = setupPainter(height, undefined, undefined, true, view, true, true, true) as PainterCity & TerrainCity
  city.attach(response(), 0)
  const left = city.card.getChildByName('ResourcePlate')!
  const right = city.card.getChildByName('ResourcePlateRight')!
  const toggle = city.card.getChildByName('ResourceToggleButton')!
  const teach = city.card.getChildByName('CollectAllButton')!
  const idleTeaching = worldBounds(teach)
  const shade = city.card.getChildByName('TopShade')!
  assert.ok(shade && city.card.children.indexOf(shade) < city.card.children.indexOf(teach),
    '顶部渐变应在教学入口下层，避免压暗文字')
  assert.ok(idleTeaching.bottom >= worldBounds(right).top - 1e-7, '资源入口应归入顶栏')
  assert.equal(overlaps(idleTeaching, worldBounds(toggle)), false)
  const resources = city.card.children.filter(node => node.name.startsWith('Resource-'))
  const initial = resources.map(node => worldBounds(node))
  assert.equal(resources.length, 6)
  const checkReadings = () => {
    const boxes = resources.map(node => worldBounds(node))
    for (const [index, box] of boxes.entries()) {
      const plate = worldBounds(index < 3 ? left : right)
      assert.ok(box.left >= plate.left - 1e-7 && box.right <= plate.right + 1e-7
        && box.bottom >= plate.bottom - 1e-7 && box.top <= plate.top + 1e-7, '读数越出资源板 ' + index)
      assert.ok(box.right - box.left >= 100 - 1e-7)
      assert.ok(boxes.slice(0, index).every(other => !overlaps(box, other)))
    }
  }
  checkReadings()
  for (const expanded of [true, false]) {
    const guide = wireCityGuide(city, view)
    guide.update()
    if (expanded) checkReadings()
    assertGuideClear(guide, city.guideObstacleNodes(), '城内教学与资源板')
    assert.equal(overlaps(worldBounds(teach), worldBounds(guide.bubble)), false)
    for (const node of resources) {
      assert.equal(node.activeInHierarchy, expanded)
      if (expanded) assert.equal(overlaps(worldBounds(node), worldBounds(guide.bubble)), false)
    }
    guide.onDestroy()
    assert.equal(right.activeInHierarchy, expanded)
    assert.deepEqual(worldBounds(teach), idleTeaching)
    assert.deepEqual(resources.map(node => worldBounds(node)), initial)
    toggle.emit('touch-start')
  }
})

test('A16 矮屏展开六资源时，左翼建筑图标与资源板各自可见', () => {
  const city = setupPainter(360, undefined, undefined, true,
    { getVisibleSize: () => ({ width: 960, height: 360 }) }, true, true, true) as PainterCity & TerrainCity
  city.attach(fifteenBuildings(), 0)
  const plate = city.card.getChildByName('ResourcePlate')!
  const resources = city.card.children.filter(node => node.name.startsWith('Resource-'))
  assert.equal(resources.length, 6)
  for (const [index, node] of resources.entries()) {
    const box = worldBounds(node)
    assert.ok(box.right - box.left >= 100)
    assert.ok(resources.slice(0, index).every(other => !overlaps(box, worldBounds(other))))
  }
  const blocked = city.gridTiles.filter(tile => tile.icon.active && overlaps(worldBounds(tile.icon), worldBounds(plate)))
  assert.equal(blocked.length, 0, blocked.map(tile => tile.nameLabel.string).join('、'))
  const tech = city.card.getChildByName('TechOpenButton')!
  assert.equal(overlaps(worldBounds(plate), worldBounds(tech)), false, '研究入口不能压住资源')
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, true)
  assert.equal(overlaps(worldBounds(plate), worldBounds(city.selectionBar)), false, '建造操作栏不能遮住资源')
})

test('十五栋真实坐标的默认铭牌避开资源板及相邻文字，移除生产避让会被判红', () => {
  const prepare = (height: number, transformSource?: (source: string) => string): PainterCity & TerrainCity => {
    const city = setupPainter(height, transformSource, undefined, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    city.attach(fifteenBuildings(), 0)
    return city
  }
  for (const height of [360, 443.6018957345971, 540, 600, 640]) {
    const city = prepare(height)
    if (height === 360) assert.equal(city.zoom, 0.6)
    else if (height >= 540) assert.equal(city.zoom, 0.95)
    else assert.ok(city.zoom > 0.6 && city.zoom < 0.95, '相邻横屏应保留前庭')
    const background = city.selectionBar.getChildByName('SelectionBarBackground')!
    const build = city.selectionBar.getChildByName('DetailBuildButton')!
    assert.equal(background.active, false, '空闲城景只保留建造入口')
    assert.equal(build.active, true)
    assertNameplateLayout(city)
    build.emit('touch-start')
    assert.equal(city.buildMode, true)
    assert.equal(background.active, true)
    assertNameplateLayout(city)
    build.emit('touch-start')
    assert.equal(city.buildMode, false)
    assert.equal(background.active, false)
    assertNameplateLayout(city)
    city.attach({ ...fifteenBuildings(), buildOptions: [] }, 0)
    assert.equal(background.active, false)
    assert.equal(build.active, false)
    assertNameplateLayout(city)
  }
  const removed = prepare(443.6018957345971, source => replaceExactlyOnce(source,
    'this.layoutNameplates(x, y, stageY, geometry)', 'void stageY', 'nameplate collision layout'))
  assert.throws(() => assertNameplateLayout(removed), /overlaps|visible area/,
    'The real fixture must fail when the production collision pass is removed')
})

test('#2795 静止刷新和手动拖缩复用楼牌，牌宽与教学位置变化重新排布', () => {
  let height = 360
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const city = setupPainter(360, undefined, undefined, true, view, true, true, true) as PainterCity & TerrainCity
    & { lastRenderedSecond: number; setCityGuideVisible(visible: boolean): void }
  // setupPainter 直接调用 setup，先让 update 补上 onLoad 记录的初始尺寸。
  city.update()
  const solve = city.layoutNameplates.bind(city)
  let solves = 0
  city.layoutNameplates = (...args) => {
    solves++
    solve(...args)
  }
  const resp = fifteenBuildings()
  const farmAt = (id: string, level: number): CityListResp => ({ ...resp,
    buildings: resp.buildings.map(row => row.configId === 'farm' ? { ...row, id, level } : row),
  })
  city.attach(farmAt('oldFarm', 8), 0)
  const farm = city.gridTiles.find(tile => tile.nameLabel.string === '农田')!
  const width = farm.nameplate.getComponent(UITransform)!.width
  const initial = worldBounds(farm.nameplate)
  assert.equal(solves, 1)
  city.lastRenderedSecond = 0
  city.update()
  assert.equal(city.lastRenderedSecond, 1)
  assert.equal(solves, 1, '秒级更新重复求解整城铭牌')
  city.attach(farmAt('newFarm', 9), 0)
  assert.equal(solves, 1, '同格同宽楼牌应沿用原位')
  assert.equal(farm.levelLabel.string, '9级')
  assert.deepEqual(worldBounds(farm.nameplate), initial)
  city.attach(farmAt('newFarm', 10), 0)
  assert.equal(solves, 2, '两位数等级改变了短屏牌宽')
  assert.ok(farm.nameplate.getComponent(UITransform)!.width > width)
  city.setCityGuideVisible(true)
  assert.equal(solves, 3, '教学入口挪动后应更新整城避让')
  city.setCityGuideVisible(false)
  assert.equal(solves, 4)
  city.viewAdjusted = true
  city.zoomTo(1.5)
  city.setFocus(20, -10)
  const camera = [city.zoom, city.focusX, city.focusY]
  city.render()
  assert.deepEqual([city.zoom, city.focusX, city.focusY], camera)
  assert.equal(solves, 4, '手动镜头只改变临时避让')
  city.attach(farmAt('finalFarm', 11), 0)
  assert.equal(solves, 4)
  farm.labelAnchor.emit('touch-start')
  assert.equal(city.selectedId, 'finalFarm', '沿用坐标也要换成本次响应的点按对象')
  city.render()
  assert.equal(solves, 5, '展开操作栏后更新默认楼牌位置')
  const selected = worldBounds(farm.nameplate)
  city.render()
  assert.deepEqual(worldBounds(farm.nameplate), selected, '重复刷新不能积累选中偏移')
  assert.equal(solves, 5)
  height = 540
  city.update()
  assert.equal(solves, 6, '视口重建后应给新节点重新排位')
  const rebuilt = city.gridTiles.find(tile => tile.nameLabel.string === '农田')!
  assert.notEqual(rebuilt.labelAnchor, farm.labelAnchor)
  assert.equal(rebuilt.levelLabel.string, '11级')
  assert.equal(city.selectedId, 'finalFarm')
})

test('铭牌偏移在拖缩刷新与新增建筑后保持确定，暂停点和进度与铭牌共用绘制锚点', () => {
  const city = setupPainter(443.6018957345971)
  city.resp = fifteenBuildings(); city.panel = buildCityPanel(city.resp, 0, 1000)
  city.panel = { ...city.panel, rows: city.panel.rows.map(row => ({ ...row,
    paused: row.configId === 'wall', upgrading: row.configId === 'siege_workshop', progressText: '50%',
  })) }
  city.viewAdjusted = false; city.render()
  const positions = (): number[][] => city.gridTiles.map(tile => [tile.labelAnchor.position.x, tile.labelAnchor.position.y])
  const initial = positions()
  city.zoom = 2.4; city.focusX = 35; city.focusY = -25; city.viewAdjusted = true
  city.render(); city.render()
  assert.deepEqual(positions(), initial, 'Refresh must use stable stage-local offsets independently of the user camera')
  assert.equal(city.zoom, 2.4); assert.equal(city.focusX, 35); assert.equal(city.focusY, -25)
  const wall = city.gridTiles.find(tile => tile.nameLabel.string === '城墙')!
  const workshop = city.gridTiles.find(tile => tile.nameLabel.string === '攻城工坊')!
  const left = -wall.nameplate.getComponent(UITransform)!.width / 2
  assert.ok(wall.nameplateGraphics.calls.some(call => call.name === 'circle'
    && call.args.join(',') === [left - 5, 0, 3].join(',')), '暂停点应在牌左缘外 5px')
  const bars = workshop.nameplateGraphics.calls.filter(call => call.name === 'rect')
  assert.ok(bars.some(call => call.args.join(',') === '-30,-15,60,4'), '四字楼名的底槽也只取 60 宽，给支路留空')
  assert.ok(bars.some(call => call.args.join(',') === '-30,-15,30,4'),
    '50% 进度应止于牌中线，并在 0.6 倍总览下保留两像素高度')
  assert.ok([wall, workshop].every(tile => tile.graphics.calls.every(call => call.name !== 'rect' && call.name !== 'circle')),
    'Status paint must move with the caption instead of staying at the building foot')
  const full = city.panel
  city.panel = { ...full, rows: full.rows.filter(row => row.configId !== 'wall') }; city.render()
  assert.equal(wall.labelAnchor.active, false)
  city.panel = full; city.render()
  assert.deepEqual(positions(), initial, 'Newly restored building nodes must receive the same deterministic layout')
})

test('首次默认Guide真实placeBubble不覆盖完整City Header/Queue及资源教学入口自身盒', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height)
    const Guide = exportsFor('GuideView', { guideBubbleLayout, applySlicedSprite: () => false, DIALOG_SCRIM: new Color() })['GuideView'] as new () => {
      node: Node; bubble: Node; openPanelKey: () => string
      placeBubble(width: number, height: number, hole: { x: number; y: number; width: number; height: number }): void
    }
    const guide = new Guide(); guide.bubble = new Node('GuideBubble'); guide.bubble.addComponent(UITransform); guide.bubble.addComponent(Graphics); guide.node.addChild(guide.bubble); guide.openPanelKey = () => 'city'
    const plate = new Node('GuideBubblePlate'); plate.addComponent(UITransform); guide.bubble.addChild(plate)
    const safe = city.safeInsets
    guide.placeBubble(960, height, { x: -480 + safe.left, y: -height / 2 + safe.bottom + 60,
      width: 960 - safe.left - safe.right, height: height - safe.top - safe.bottom - 60 })
    for (const name of ['Header', 'Queue', 'CollectAllButton']) assert.equal(overlaps(own(city.node.getChildByName(name)!), own(guide.bubble)), false, name + ' full own-box is hidden by the first Guide')
    const collect = own(city.node.getChildByName('CollectAllButton')!)
    assert.ok(own(guide.bubble).bottom - collect.top >= 8 - 1e-7, 'Resource teaching needs an actual gap below the Guide')
    assert.ok(collect.bottom >= -height / 2 + safe.bottom + 60, 'Resource teaching must stay above navigation')
    for (const node of [city.node.getChildByName('ResourcePlate')!, city.node.getChildByName('Message')!, city.node.getChildByName('TechOpenButton')!, action(city, 'DetailBuildButton')]) {
      assert.equal(overlaps(collect, own(node)), false, 'Resource teaching overlaps ' + node.name + ' ' + JSON.stringify({ height, collect, other: own(node) }))
    }
  }
})

test('HUD重排后的真实default mainCityFraming保铭牌4px净区，各档主堡与Guide二维相隔12px', () => {
  for (const height of [360, 443.6018957345971, 540, 600, 640]) {
    const view = { getVisibleSize: () => ({ width: 960, height }) }
    const city = setupPainter(height, undefined, undefined, true, view, true, true, true) as PainterCity & TerrainCity
    city.attach(response(), 0)
    const row = city.resp.buildings[0]!
    const tile = city.gridTiles.find(tile => tile.plate.gridX === row.gridX && tile.plate.gridY === row.gridY)!
    const guide = wireCityGuide(city, view)
    const castle = worldBounds(tile.icon)
    const caption = projectedMainNameplate(city, tile)
    const lower = worldBounds(city.selectionBar).top
    const upper = height / 2 - city.safeInsets.top
    const gap = boxGap(castle, worldBounds(guide.bubble))
    const evidence = JSON.stringify({ height, zoom: city.zoom, castle, caption, gap, lower, upper, bubble: worldBounds(guide.bubble) })
    assert.ok(castle.right - castle.left >= tile.plate.width * city.zoom / 2, '主堡缩成小点 ' + evidence)
    assert.ok(Math.min(castle.bottom, caption.bottom) >= lower + 4 - 1e-7, evidence)
    assert.ok(Math.max(castle.top, caption.top) <= upper - 4 + 1e-7, evidence)
    assert.ok(gap >= 12 - 1e-7, '主堡与实际引导框净空不足 ' + evidence)
    assertGuideClear(guide, city.guideObstacleNodes(), evidence)
    for (const name of ['ResourcePlate', 'Header', 'Queue', 'ReturnMainCityButton', 'ResourceToggleButton', 'CollectAllButton', 'TechOpenButton']) {
      const box = worldBounds(city.card.getChildByName(name)!)
      assert.equal(overlaps(castle, box), false, name + ' 压主堡 ' + evidence)
      assert.equal(overlaps(caption, box), false, name + ' 压铭牌 ' + evidence)
      assert.equal(overlaps(worldBounds(guide.bubble), box), false, name + ' 压引导框 ' + evidence)
    }
    guide.onDestroy()
  }
})

test('服务端展示行超过现有六槽时原提示仍完整显示，自己的盒不占消息/详情/建造/研究/缩放键', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height)
    city.panel = { ...city.panel, resourceLines: Array.from({ length: 7 }, (_, i) => ({ text: 'unit display line ' + i, type: 'WOOD' as const })) }; city.render()
    const warning = city.node.getChildByName('ResourceOverflow')!, box = own(warning)
    assert.equal(warning.getComponent(Label)?.string, '另有 1 项资源未显示')
    const avoid = [action(city, 'DetailBuildButton'), action(city, 'DetailUpgradeButton'), city.node.getChildByName('TechOpenButton')!,
      city.node.getChildByName('Message')!, city.node.getChildByName('ZoomInButton')!, city.node.getChildByName('ZoomOutButton')!,
      city.selectionBar.getChildByName('SelectedTitle')!, city.selectionBar.getChildByName('SelectedStatus')!]
    for (const node of avoid) assert.equal(overlaps(box, own(node)), false, 'ResourceOverflow own box overlaps ' + node.name)
  }
})

// ---------- 资源条按「种类」认，不按中文名前缀（#2207） ----------

test('体力那一行按资源种类（STAMINA）认，不按中文名前缀：中文名改了也不影响可点性', () => {
  const { city } = setup()
  let opened = 0
  city.onStamina = () => { opened++ }
  // 故意把显示文本换成**不是中文名**的内容：界面若还按前缀认「体力」，
  // 这一行就点不动 —— 而那正是旧实现的形状（`line.startsWith('体力')`）。
  city.panel = {
    ...city.panel,
    resourceLines: [
      { text: '任意一行显示文本 1/2', type: 'WOOD' },
      { text: '任意一行显示文本 3/4', type: 'STAMINA' },
    ],
  }
  city.render()

  const staminaRow = city.node.children.find(node =>
    node.name.startsWith('Resource-') && node.getComponent(Label)?.string === '任意一行显示文本 3/4')
  assert.ok(staminaRow, '第二行应当被画出来')
  assert.ok(staminaRow!.hasEventListener('touch-start'), 'STAMINA 那一行必须可点')
  staminaRow!.emit('touch-start')
  assert.equal(opened, 1, '点 STAMINA 那一行必须打开体力详情')
  city.panel = { ...city.panel, resourceLines: city.panel.resourceLines.slice(0, 1) }
  city.render()
  assert.equal(staminaRow.getComponent(Label)?.string, '')
  assert.equal(staminaRow.hasEventListener('touch-start'), false, '尾部空槽仍拦截城内点击')
})

test('非 STAMINA 的行不可点：按种类认，不会把别的资源误当成体力', () => {
  const { city } = setup()
  let opened = 0
  city.onStamina = () => { opened++ }
  city.panel = {
    ...city.panel,
    resourceLines: [
      { text: '木材 12000/12000', type: 'WOOD' },
      { text: '金币 300/12000', type: 'GOLD' },
    ],
  }
  city.render()

  for (const node of city.node.children.filter(node => node.name.startsWith('Resource-'))) {
    assert.equal(node.hasEventListener('touch-start'), false,
      '非 STAMINA 的资源行不应绑体力入口：' + node.name)
  }
  assert.equal(opened, 0)
})


test('资源板显式收展保留服务端文本，刷新不重新展开，按钮及实底阻断地图误触', () => {
  const { city } = setup()
  city.panel = { ...city.panel, resourceLines: Array.from({ length: 6 }, (_, index) => ({
    text: '服务端资源 ' + index + '/10000', type: index === 5 ? 'STAMINA' as const : 'WOOD' as const,
  })) }
  city.render()
  const toggle = city.node.getChildByName('ResourceToggleButton')
  const plate = city.node.getChildByName('ResourcePlate')!
  assert.ok(toggle, '必须提供玩家可点击的资源收展出口')
  const resources = city.node.children.filter(node => node.name.startsWith('Resource-'))
  const before = resources.map(node => node.getComponent(Label)!.string)
  assert.equal(resources.length, 6)
  assert.ok(resources.every(node => node.active))
  const plateTouch = { propagationStopped: false }
  plate.emit('touch-start', plateTouch)
  assert.equal(plateTouch.propagationStopped, true)
  const toggleTouch = { propagationStopped: false }
  toggle.emit('touch-start', toggleTouch)
  assert.equal(toggleTouch.propagationStopped, true)
  assert.equal(city.resourcesExpanded, false)
  assert.equal(plate.active, false)
  assert.ok(resources.every(node => !node.active))
  assert.equal(toggle.getChildByName('Caption')!.getComponent(Label)!.string, '查看资源')
  city.render()
  assert.equal(plate.active, false, '秒级刷新应尊重玩家的收起选择')
  assert.deepEqual(resources.map(node => node.getComponent(Label)!.string), before)
  toggle.emit('touch-start')
  assert.equal(city.resourcesExpanded, true)
  assert.equal(plate.active, true)
  assert.ok(resources.every(node => node.active))
  assert.deepEqual(resources.map(node => node.getComponent(Label)!.string), before)
  assert.equal(toggle.getChildByName('Caption')!.getComponent(Label)!.string, '收起资源')
  let staminaOpens = 0
  city.onStamina = () => { staminaOpens++ }
  resources[5]!.emit('touch-start')
  assert.equal(staminaOpens, 1, '恢复后原体力详情入口仍可用')
})

test('回主堡防御性处理器关闭建造选择器并恢复默认焦点，主动拖缩后刷新保留焦点', () => {
  const { city: defaultCity } = setup()
  defaultCity.viewAdjusted = false; defaultCity.zoom = 0.95; defaultCity.focusX = 0; defaultCity.focusY = 0
  defaultCity.render()
  const defaultFocus = { x: defaultCity.focusX, y: defaultCity.focusY }
  assert.notDeepEqual(defaultFocus, { x: 100, y: -40 }, '参考默认焦点必须与本例拖动焦点不同')
  const { city } = setup()
  const button = city.node.getChildByName('ReturnMainCityButton')
  assert.ok(button, '支持拖缩的城景必须有回主堡入口')
  action(city, 'DetailBuildButton').emit('touch-start')
  empty(city).emit('touch-start')
  assert.equal(city.buildPicker.active, true)
  city.zoom = 2.4
  city.focusX = 100
  city.focusY = -40
  city.viewAdjusted = true
  const touch = { propagationStopped: false }
  // 直接 emit 验证防御性处理器。真实 HUD 命中由关闭建造选择器后的 zoom 探针验证。
  button.emit('touch-start', touch)
  assert.equal(touch.propagationStopped, true)
  assert.equal(city.buildPicker.active, false)
  assert.equal(city.buildMode, false)
  assert.equal(city.selectedId, 'bld_main_city')
  assert.equal(city.zoom, 0.95)
  assert.equal(city.focusX, defaultFocus.x, '回主堡应恢复同输入的默认横向焦点')
  assert.equal(city.focusY, defaultFocus.y, '回主堡应恢复同输入的默认纵向焦点')
  assert.equal(city.viewAdjusted, false)
  assert.equal(city.selectionBar.active, true)
  assert.equal(city.selectedTitle.string, '主城 Lv3')
  city.focusX = 20
  city.focusY = 30
  city.viewAdjusted = true
  city.render()
  assert.equal(city.focusX, 20)
  assert.equal(city.focusY, 30)
})

test('资源与回主堡两个入口在长短横屏标题净区内，不压标题、队列或资源实底', () => {
  for (const height of [443.6018957345971, 600, 640]) {
    const { city } = setup(height)
    const buttons = ['ResourceToggleButton', 'ReturnMainCityButton'].map(name => city.node.getChildByName(name))
    assert.ok(buttons.every(Boolean), '标题行两个动作都应存在')
    const avoid = ['Header', 'Queue', 'ResourcePlate'].map(name => city.node.getChildByName(name)!)
    for (const button of buttons) {
      assert.ok(button)
      const box = own(button)
      assert.ok(box.left >= -480 + city.safeInsets.left)
      assert.ok(box.right <= 480 - city.safeInsets.right)
      assert.ok(box.top <= height / 2 - city.safeInsets.top + 1e-7)
      for (const node of avoid) assert.equal(overlaps(box, own(node)), false, button.name + ' overlaps ' + node.name)
    }
    assert.equal(overlaps(own(buttons[0]!), own(buttons[1]!)), false)
  }
})


function queueEntry(city: CityHarness): Node {
  const queue = city.node.getChildByName('Queue')
  assert.ok(queue)
  return queue
}
function openQueue(city: CityHarness): NonNullable<CityHarness['queueDetails']> {
  const queue = queueEntry(city), touch = { propagationStopped: false }
  assert.equal(queue.hasEventListener('touch-start'), true, '队列摘要必须有真实查看入口')
  queue.emit('touch-start', touch)
  assert.equal(touch.propagationStopped, true, '查看队列不得透传给城景')
  assert.ok(city.queueDetails, '点摘要后必须建立队列详情')
  return city.queueDetails
}
function teachResource(city: CityHarness): Node {
  city.attachHarvestLearning({ resources: [{ type: 'WOOD', name: '木材', description: '服务端资源说明',
    manualRequired: true, manuallyCollected: false, collectableBuildingId: 'bld_main_city' }],
    collectAllUnlocked: false, unlockReason: '先完成手动采集', requiredMainLevel: 5, serverNow: 1000 })
  city.openResourceTutorial()
  assert.ok(city.resourceTutor)
  return city.resourceTutor
}
function closeQueue(city: CityHarness): void {
  const details = city.queueDetails
  assert.ok(details)
  const close = details.node.getChildByName('QueueDetailsClose')
  assert.ok(close)
  const touch = { propagationStopped: false }
  close.emit('touch-start', touch)
  assert.equal(touch.propagationStopped, true)
  assert.equal(city.queueDetails, null)
}

test('A16 待收割标题保留完成数量，队列详情承接完整结算说明并随状态恢复', () => {
  for (const height of [360, 600]) {
    const { city } = setup(height)
    const header = city.node.getChildByName('Header')!.getComponent(Label)!
    const normal = header.string
    const details = openQueue(city)
    const due = { ...response().buildings[0]!, status: 'UPGRADING' as const, finishAt: 500 }
    city.resp = { ...response(), buildings: [due] }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    assert.equal(header.string, '1 个建筑已升级完成', '待收割长文挤进标题会缩成小字')
    const instruction = details.labels.find(item => item.node.name === 'QueueCollectHint')!
    assert.ok(instruction.node.active)
    assert.equal(instruction.string, '1 个建筑已升级完成。返回城内，选中等级为绿色的建筑，点击「收割」同时结算离线产出。')
    assert.equal(city.queueDetails, details, '到点后沿用已经打开的队列弹窗')
    city.resp = response()
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.render()
    assert.equal(header.string, normal)
    assert.equal(instruction.node.active, false)
    assert.equal(details.labels.some(item => item.string.includes('收割')), false)
    closeQueue(city)
  }
})

test('队列摘要在四档逻辑高度保留原字号与槽位，完整说明由可点击详情承接', () => {
  for (const height of [443.6018957345971, 540, 600, 640]) {
    const { city } = setup(height), queue = queueEntry(city), label = queue.getComponent(Label)!
    assert.equal(label.string, '队列0/2 详情')
    assert.equal(label.fontSize, 16)
    const box = own(queue), header = own(city.node.getChildByName('Header')!)
    assert.equal((box.top + box.bottom) / 2, (header.top + header.bottom) / 2)
    assert.equal(overlaps(box, header), false)
    for (const name of ['ResourcePlate', 'ResourceToggleButton', 'ReturnMainCityButton']) {
      assert.equal(overlaps(box, own(city.node.getChildByName(name)!)), false)
    }
    const top = height / 2 - city.safeInsets.top
    const bottom = -height / 2 + city.safeInsets.bottom + 76
    const guide = guideBubbleLayout({ x: -480 + city.safeInsets.left, y: bottom,
      width: 960 - city.safeInsets.left - city.safeInsets.right, height: top - bottom },
      960, height, 'city', { width: 420, height: 150, margin: 24, buttonWidth: 150 })
    assert.ok(box.right <= guide.x - guide.width / 2 - 8)
    const details = openQueue(city), fit = dialogFits.get(details.node)
    assert.deepEqual(Array.from(details.labels, item => item.string),
      ['建造队列 0/2', '可开启第 3 条队列（上限 3）', '总上限 3 条', '', ''])
    assert.ok(fit)
    assert.equal(fit.key, 'ui.panel.iron')
    assert.equal(fit.flow, true, '详情通过共用正文流排保留滚动可达性')
    assert.equal(fit.footer.length, 1)
    assert.equal(details.node.getChildByName('scrim')!.hasEventListener('touch-start'), true)
    closeQueue(city)
  }
})

test('队列详情从结构化服务器数值取新数据，保留下一条、上限与完整未落位警示', () => {
  const { city } = setup(600)
  city.resp = { ...response(), queues: { used: 7, available: 9, max: 12 }, buildings: [
    ...response().buildings, { ...response().buildings[0]!, id: 'unplaced1', gridX: 99 },
  ] }
  city.panel = buildCityPanel(city.resp, 0, 1000)
  city.render()
  assert.equal(queueEntry(city).getComponent(Label)!.string, '队列7/9 异常')
  const details = openQueue(city)
  assert.deepEqual(Array.from(details.labels, label => label.string),
    ['建造队列 7/9', '可开启第 10 条队列（上限 12）', '总上限 12 条', '1 栋坐标异常', ''])
  const callbacks: boolean[] = []
  city.onResourceTutorialVisibility = visible => callbacks.push(visible)
  city.resp = { ...city.resp, queues: { used: 4, available: 4, max: 4 }, buildings: [
    ...city.resp.buildings, { ...response().buildings[0]!, id: 'unplaced2', gridY: -1 },
  ] }
  city.panel = buildCityPanel(city.resp, 0, 1000)
  city.render()
  assert.equal(city.queueDetails?.node, details.node, '后台刷新应更新当前详情')
  assert.equal(queueEntry(city).getComponent(Label)!.string, '队列4/4 异常')
  assert.deepEqual(Array.from(details.labels, label => label.string),
    ['建造队列 4/4', '', '总上限 4 条', '2 栋坐标异常', ''])
  assert.equal(details.labels[1]!.node.active, false)
  assert.ok(dialogFits.get(details.node)!.layouts >= 2)
  assert.deepEqual(callbacks, [], '刷新不得先关闭再重开模态')
  closeQueue(city)
  const reopened = openQueue(city)
  assert.equal(reopened.labels[2]!.string, '总上限 4 条')
})

test('资源教学和队列详情可见性按并集汇报，任一关闭都不提前恢复Guide', () => {
  for (const first of ['queue', 'resource'] as const) {
    for (const closeFirst of ['queue', 'resource'] as const) {
      const { city } = setup(600), visible: boolean[] = []
      city.onResourceTutorialVisibility = value => visible.push(value)
      let tutor: Node
      if (first === 'queue') { openQueue(city); tutor = teachResource(city) }
      else { tutor = teachResource(city); openQueue(city) }
      assert.equal(visible.at(-1), true)
      if (closeFirst === 'queue') {
        closeQueue(city)
        assert.equal(visible.at(-1), true, '资源教学仍打开时Guide应继续受抑制')
        tutor.getChildByName('ResourceTutorialClose')!.emit('touch-end')
      } else {
        tutor.getChildByName('ResourceTutorialClose')!.emit('touch-end')
        assert.equal(visible.at(-1), true, '队列详情仍打开时Guide应继续受抑制')
        closeQueue(city)
      }
      assert.equal(visible.at(-1), false)
      assert.equal(city.resourceTutor, null)
      assert.equal(city.queueDetails, null)
    }
  }
})

test('队列详情重复打开不叠监听，关闭、resize teardown与dispose均释放自有模态', () => {
  for (const finish of ['close', 'resize', 'dispose'] as const) {
    const { city } = setup(600), visible: boolean[] = []
    city.onResourceTutorialVisibility = value => visible.push(value)
    const details = openQueue(city)
    queueEntry(city).emit('touch-start')
    assert.equal(city.queueDetails?.node, details.node)
    assert.equal(visible.filter(Boolean).length, 1)
    assert.equal(resizeObservers.has(details.node), true)
    const close = details.node.getChildByName('QueueDetailsClose')!
    if (finish === 'close') closeQueue(city)
    if (finish === 'resize') city.teardown()
    if (finish === 'dispose') city.onDestroy()
    assert.equal(city.queueDetails, null)
    assert.equal(resizeObservers.has(details.node), false)
    assert.equal(close.hasEventListener('touch-start'), false)
    assert.equal(details.node.active, false)
    assert.equal(visible.at(-1), false)
  }
})

test('摘要不解析展示文案且零队列仍为服务端的0/0，满额详情始终保留总上限0', () => {
  const { city } = setup(600)
  city.resp = { ...response(), queues: { used: 0, available: 0, max: 0 } }
  city.panel = { ...buildCityPanel(city.resp, 0, 1000), queueText: '本地化后的完整占用说明' }
  city.render()
  assert.equal(queueEntry(city).getComponent(Label)!.string, '队列0/0 详情')
  const details = openQueue(city)
  assert.equal(details.labels[0]!.string, '本地化后的完整占用说明')
  assert.equal(details.labels[1]!.node.active, false)
  assert.equal(details.labels[2]!.string, '总上限 0 条')
  assert.equal(details.labels[3]!.node.active, false)
})

test('resize清理城市自有队列详情，独立资源教学继续抑制Guide，dispose随后全部释放', () => {
  const { city } = setup(600), visible: boolean[] = []
  // Keep a separate Card to exercise teardown independently from the city-owned tutorial.
  city.card = new Node('ResizeCard')
  city.node.addChild(city.card)
  city.onResourceTutorialVisibility = value => visible.push(value)
  const details = openQueue(city), tutor = teachResource(city)
  city.teardown()
  assert.equal(city.queueDetails, null)
  assert.equal(resizeObservers.has(details.node), false)
  assert.equal(city.resourceTutor, tutor)
  assert.equal(tutor.active, true)
  assert.equal(visible.at(-1), true)
  city.onDestroy()
  assert.equal(city.resourceTutor, null)
  assert.equal(tutor.active, false)
  assert.equal(resizeObservers.has(tutor), false)
  assert.equal(visible.at(-1), false)
  assert.equal(city.onResourceTutorialVisibility, null)
})

test('负控：丢队列扩展说明、丢上限、漏刷新或提前恢复Guide均被同一断言拒绝', () => {
  for (const mutation of [
    { before: "panel.queueExpandText ?? ''", after: "''", index: 1, expected: '可开启第 3 条队列（上限 3）' },
    { before: '`总上限 ${resp.queues.max} 条`', after: "''", index: 2, expected: '总上限 3 条' },
  ]) {
    const { city } = setup(600, true, source => replaceExactlyOnce(source,
      mutation.before, mutation.after, 'queue detail information'))
    const details = openQueue(city)
    assert.throws(() => assert.equal(details.labels[mutation.index]!.string, mutation.expected),
      { code: 'ERR_ASSERTION' })
  }
  const { city: stale } = setup(600, true, source => replaceExactlyOnce(source,
    '    this.renderQueueDetails(grid)\n', '', 'open queue refresh'))
  const details = openQueue(stale)
  stale.resp = { ...response(), queues: { used: 4, available: 4, max: 4 } }
  stale.panel = buildCityPanel(stale.resp, 0, 1000)
  stale.render()
  assert.throws(() => assert.equal(details.labels[2]!.string, '总上限 4 条'), { code: 'ERR_ASSERTION' })
  const { city: early } = setup(600, true, source => replaceExactlyOnce(source,
    'this.resourceTutor !== null || this.queueDetails !== null', 'this.resourceTutor !== null',
    'city modal visibility union'))
  const visible: boolean[] = []
  early.onResourceTutorialVisibility = value => visible.push(value)
  openQueue(early)
  const tutor = teachResource(early)
  tutor.getChildByName('ResourceTutorialClose')!.emit('touch-end')
  assert.throws(() => assert.equal(visible.at(-1), true), { code: 'ERR_ASSERTION' })
})

function projectedNameplate(city: PainterCity, tile: PainterTile): ReturnType<typeof own> {
  const parts = [tile.nameplate, tile.nameLabel.node, tile.levelLabel.node].map(node => {
    const ui = node.getComponent(UITransform)!
    return { left: node.position.x - ui.anchorX * ui.width,
      right: node.position.x + (1 - ui.anchorX) * ui.width,
      bottom: node.position.y - ui.anchorY * ui.height,
      top: node.position.y + (1 - ui.anchorY) * ui.height }
  })
  const local = { left: Math.min(...parts.map(box => box.left)), right: Math.max(...parts.map(box => box.right)),
    bottom: Math.min(...parts.map(box => box.bottom)), top: Math.max(...parts.map(box => box.top)) }
  const stage = (city as Partial<TerrainCity>).stage
  const maxX = Math.max(0, city.contentWidth * (city.zoom - 1) / 2)
  const maxY = Math.max(0, city.contentHeight * (city.zoom - 1) / 2)
  const stageX = stage?.position.x ?? Math.max(-maxX, Math.min(maxX, -city.focusX * city.zoom))
  const stageY = stage?.position.y ?? Math.max(-maxY, Math.min(maxY, -city.focusY * city.zoom))
  const anchor = tile.labelAnchor.position, scale = tile.labelAnchor.scale
  return { left: (anchor.x + local.left * scale.x) * city.zoom + stageX,
    right: (anchor.x + local.right * scale.x) * city.zoom + stageX,
    bottom: (anchor.y + local.bottom * scale.y) * city.zoom + stageY,
    top: (anchor.y + local.top * scale.y) * city.zoom + stageY }
}

function projectedMainNameplate(city: PainterCity & TerrainCity, tile: PainterTile): ReturnType<typeof own> {
  const nameplate = tile.nameplate.position
  const anchor = tile.labelAnchor
  const scale = anchor.scale.x * city.zoom
  const x = anchor.position.x * city.zoom + city.stage.position.x
  const y = anchor.position.y * city.zoom + city.stage.position.y
  const text = projectedNameplate(city, tile)
  // 浏览器也保留铭牌左侧暂停点和下方进度条的位置。
  return {
    left: Math.min(text.left, x + (nameplate.x - 56) * scale),
    right: Math.max(text.right, x + (nameplate.x + 48) * scale),
    bottom: Math.min(text.bottom, y + (nameplate.y - 15) * scale),
    top: Math.max(text.top, y + (nameplate.y + 13.5) * scale),
  }
}

function assertHarvestClearAtEveryZoom(city: PainterCity): void {
  const button = own(city.node.getChildByName('CollectAllButton')!)
  const anchors = city.gridTiles.map(tile => ({ x: tile.labelAnchor.position.x, y: tile.labelAnchor.position.y }))
  for (let step = 0; step <= 280; step++) {
    const zoom = 1 + step / 200
    city.zoom = zoom; city.viewAdjusted = true; city.render()
    for (const [index, tile] of city.gridTiles.entries()) {
      assert.deepEqual({ x: tile.labelAnchor.position.x, y: tile.labelAnchor.position.y }, anchors[index],
        `Stable local nameplate anchor at ${zoom} zoom`)
    }
    for (const tile of city.gridTiles.filter(tile => tile.labelAnchor.active)) {
      const plaque = projectedNameplate(city, tile)
      const placement = city.resp.buildings.find(building => building.gridX === tile.plate.gridX
        && building.gridY === tile.plate.gridY)
      assert.equal(overlaps(plaque, button), false,
        tile.nameLabel.string + ' overlaps resource teaching at ' + city.contentHeight + ' high and ' + zoom + ' zoom; '
        + JSON.stringify({ configId: placement?.configId, gridX: tile.plate.gridX, gridY: tile.plate.gridY,
          plaque, button, anchor: tile.labelAnchor.position, focus: { x: city.focusX, y: city.focusY },
          projectedStage: { x: -city.focusX * zoom, y: -city.focusY * zoom }, safeInsets: city.safeInsets }))
    }
  }
}

test('资源教学四宽及两种inset覆盖1至2.4连续缩放，铭牌避让且本地锚点稳定', () => {
  for (const [width, height] of [[1440, 480], [1440, 540], [1440, 900], [1688, 780], [960, 640], [960, 600]]) {
    for (const safeInsets of [undefined, { left: 0, right: 0, top: 0, bottom: 0 }]) {
    const city = setupPainter(height! * 960 / width!, undefined, safeInsets)
    // Crown snapshot uses the production auto-placement after relocating the barracks/warehouse.
    city.resp = { ...fifteenBuildings(), buildings: fifteenBuildings().buildings.map(row => ({ ...row,
      ...(row.configId === 'barracks' ? { gridX: 2, gridY: 2 } : {}),
      ...(row.configId === 'warehouse' ? { gridX: 3, gridY: 1 } : {}),
    })) }
    city.panel = buildCityPanel(city.resp, 0, 1000)
    city.viewAdjusted = false; city.render()
    assertHarvestClearAtEveryZoom(city)
    }
  }
})

test('资源教学入口避开Guide及其余控件，点击仍开五按钮教学并恢复Guide', () => {
  for (const height of [900 * 960 / 1440, 780 * 960 / 1688, 640, 600]) {
    const { city } = setup(height)
    const button = city.node.getChildByName('CollectAllButton')!, box = own(button)
    const safe = city.safeInsets
    const guide = guideBubbleLayout({ x: -480 + safe.left, y: -height / 2 + safe.bottom + 60,
      width: 960 - safe.left - safe.right, height: height - safe.top - safe.bottom - 60 },
      960, height, 'city', { width: 420, height: 150, margin: 24, buttonWidth: 150 })
    assert.ok(guide.y - guide.height / 2 - box.top >= 8 - 1e-7, '教学入口与Guide下缘保持8px净隙')
    for (const node of city.node.children.filter(node => ['Header', 'Queue', 'ResourceToggleButton',
      'ReturnMainCityButton', 'ResourcePlate', 'SelectionBar', 'TechOpenButton', 'Message',
      'ResourceOverflow', 'ZoomInButton', 'ZoomOutButton'].includes(node.name))) {
      assert.equal(overlaps(box, own(node)), false, '教学入口压住 ' + node.name + JSON.stringify({ height, box, other: own(node) }))
    }
    const visible: boolean[] = []
    city.onResourceTutorialVisibility = value => visible.push(value)
    city.attachHarvestLearning({ resources: [{ type: 'WOOD', name: '木材', description: '服务端教学全文',
      manualRequired: true, manuallyCollected: false, collectableBuildingId: 'bld_main_city' }],
      collectAllUnlocked: false, unlockReason: '服务端学习条件', requiredMainLevel: 5, serverNow: 1000 })
    button.emit('touch-start')
    const tutor = city.resourceTutor
    assert.ok(tutor)
    assert.equal(visible.at(-1), true)
    assert.equal(tutor.getChildByName('ResourceTutorialTitle')!.getComponent(Label)!.string, '木材 · 1/1')
    const names = ['ResourceTutorialPrev', 'ResourceTutorialCollect', 'ResourceTutorialNext',
      'ResourceTutorialQuest', 'ResourceTutorialClose']
    const buttons = names.map(name => tutor.getChildByName(name)!)
    assert.ok(buttons.every(node => node !== null && own(node).right > own(node).left))
    for (const [index, node] of buttons.entries()) {
      for (const previous of buttons.slice(0, index)) assert.equal(overlaps(own(node), own(previous)), false)
    }
    tutor.getChildByName('ResourceTutorialClose')!.emit('touch-end')
    assert.equal(city.resourceTutor, null); assert.equal(visible.at(-1), false)
    assert.deepEqual(own(button), box, '关闭教学后入口保留同一位置')
  }
})


test('移除缩小档教学避让会被同一真实铭牌投影判红', () => {
  const city = setupPainter(600, source => replaceExactlyOnce(source,
    '!teachingClear(x, y)', 'false', 'zoom-out teaching reservation'))
  city.resp = { ...fifteenBuildings(), buildings: fifteenBuildings().buildings.map(row => ({ ...row,
    ...(row.configId === 'barracks' ? { gridX: 2, gridY: 2 } : {}),
    ...(row.configId === 'warehouse' ? { gridX: 3, gridY: 1 } : {}),
  })) }
  city.panel = buildCityPanel(city.resp, 0, 1000)
  city.viewAdjusted = false; city.render()
  assert.throws(() => assertHarvestClearAtEveryZoom(city), /overlaps resource teaching/)
})


const hud320Insets = [
  { left: 0, right: 0, top: 0, bottom: 0 },
  { left: 53.4597156398104, right: 53.4597156398104, top: 58.0473933649289, bottom: 23.8862559241706 },
]
function assertTeachingHudClear(city: CityHarness): void {
  const button = city.node.getChildByName('CollectAllButton')!, box = own(button)
  const guide = city.defaultGuideLayout()
  assert.equal(overlaps(box, { left: guide.x - guide.width / 2, right: guide.x + guide.width / 2,
    bottom: guide.y - guide.height / 2, top: guide.y + guide.height / 2 }), false, '教学入口不能盖Guide')
  assert.ok(box.left >= -city.contentWidth / 2 + city.safeInsets.left)
  assert.ok(box.right <= city.contentWidth / 2 - city.safeInsets.right)
  assert.ok(box.bottom >= -city.contentHeight / 2 + city.safeInsets.bottom + 76,
    '教学入口不能进入实际导航条带')
  assert.ok(box.top <= city.contentHeight / 2 - city.safeInsets.top)
  const controls = city.node.children.filter(node => ['Header', 'Queue', 'ResourceToggleButton',
    'ReturnMainCityButton', 'ResourcePlate', 'TechOpenButton', 'ZoomInButton', 'ZoomOutButton'].includes(node.name))
  controls.push(...city.selectionBar.children.filter(node => node.name.startsWith('Detail')
    || ['SelectedTitle', 'SelectedStatus'].includes(node.name)))
  for (const node of controls) assert.equal(overlaps(box, own(node)), false,
    `教学入口压住 ${node.name} at ${city.contentHeight} with ${JSON.stringify(city.safeInsets)}`)
}

test('320/360/600及中间高度的教学入口避开缩放、队列、Guide和操作栏控件，保留按钮动作', () => {
  for (const height of [320, 330, 340, 350, 360, 443.6018957345971, 600]) {
    for (const safe of hud320Insets) {
      const { city } = setup(height, true, undefined, safe)
      assertTeachingHudClear(city)
      const zoom = city.zoom
      city.node.getChildByName('ZoomInButton')!.emit('touch-start')
      assert.ok(city.zoom > zoom, '放大入口仍执行生产缩放')
      const queue = openQueue(city)
      assert.ok(queue.node.active)
      closeQueue(city)
      let tutorials = 0
      city.openResourceTutorial = () => { tutorials++ }
      city.node.getChildByName('CollectAllButton')!.emit('touch-start')
      assert.equal(tutorials, 1, '教学入口仍执行原处理器')
    }
  }
})

function sevenResourceLines(): CityData['resourceLines'] {
  return Array.from({ length: 7 }, (_, index) => ({ text: '服务端资源 ' + index, type: 'WOOD' }))
}

test('320/360/600与安全区下Guide、资源提示、三个入口及潜在操作槽使用同一投影且互不相挡', () => {
  for (const height of [320, 330, 340, 350, 360, 400, 443.6018957345971, 600]) {
    for (const safe of hud320Insets) {
      const { city } = setup(height, true, undefined, safe)
      city.panel = { ...city.panel, resourceLines: sevenResourceLines() }
      city.render()
      city.showBlocked('资源不足')
      assert.equal(city.node.getChildByName('Message')!.getComponent(Label)!.string, '资源不足')
      const Guide = exportsFor('GuideView', { guideBubbleLayout, applySlicedSprite: () => false,
        DIALOG_SCRIM: new Color() })['GuideView'] as new () => {
        node: Node; bubble: Node; openPanelKey: () => string
        placeBubble(width: number, height: number, hole: { x: number; y: number; width: number; height: number }): void
      }
      const guide = new Guide(); guide.bubble = new Node('GuideBubble')
      guide.bubble.addComponent(UITransform); guide.bubble.addComponent(Graphics); guide.node.addChild(guide.bubble)
      guide.openPanelKey = () => 'city'
      const plate = new Node('GuideBubblePlate'); plate.addComponent(UITransform); guide.bubble.addChild(plate)
      guide.placeBubble(960, height, { x: -480 + safe.left, y: -height / 2 + safe.bottom + 60,
        width: 960 - safe.left - safe.right, height: height - safe.top - safe.bottom - 60 })
      const expected = city.defaultGuideLayout(), guideBox = own(guide.bubble)
      const expectedBox = { left: expected.x - expected.width / 2, right: expected.x + expected.width / 2,
        bottom: expected.y - expected.height / 2, top: expected.y + expected.height / 2 }
      for (const edge of ['left', 'right', 'bottom', 'top'] as const) {
        assert.ok(Math.abs(guideBox[edge] - expectedBox[edge]) <= 1e-7,
          `City预测与Guide真实placeBubble必须同一投影，${edge} at ${height}`)
      }
      const controls = city.node.children.filter(node => ['Header', 'Queue', 'ResourceToggleButton',
        'ReturnMainCityButton', 'ResourcePlate', 'CollectAllButton', 'TechOpenButton', 'Message',
        'ResourceOverflow', 'ZoomInButton', 'ZoomOutButton'].includes(node.name))
      controls.push(...city.selectionBar.children.filter(node => node.name.startsWith('Detail')
        || ['SelectedTitle', 'SelectedStatus'].includes(node.name)))
      for (const [index, node] of controls.entries()) {
        const box = own(node)
        assert.equal(overlaps(box, guideBox), false, `${node.name} overlaps actual Guide at ${height}`)
        for (const previous of controls.slice(0, index)) {
          const exclusive = [previous.name, node.name].sort().join(',')
          if (['DetailCollectButton,DetailUpgradeButton', 'DetailPauseButton,DetailResumeButton'].includes(exclusive)) continue
          assert.equal(overlaps(box, own(previous)), false,
            `${node.name} overlaps ${previous.name} at ${height} ${JSON.stringify({safe, box, other: own(previous), guide: expected, controls: controls.map(control => [control.name, own(control)])})}`)
        }
      }
      assert.equal(city.node.getChildByName('ResourceOverflow')!.getComponent(Label)!.string, '另有 1 项资源未显示')
      const message = own(city.node.getChildByName('Message')!)
      assert.ok(message.right - message.left >= 120,
        '消息保留可读宽度 ' + JSON.stringify({ height, safe, message, guide: expected, controls: controls.map(control => [control.name, own(control)]) }))
      const overflow = own(city.node.getChildByName('ResourceOverflow')!)
      assert.ok(overflow.right - overflow.left >= 120,
        '第七项资源提示保留可读的自身盒 ' + JSON.stringify({ height, safe, overflow, message }))
      for (const name of ['TechOpenButton', 'CollectAllButton']) {
        const label = city.node.getChildByName(name)!.getChildByName('Caption')!.getComponent(Label)!
        assert.equal(label.fontSize, 15, name + '保留原目标字号')
      }
    }
  }
})

test('消息净宽正值、零与负值保留至少1px且中心不会反向越过左边界', () => {
  for (const height of [320, 360, 600]) {
    for (const safe of hud320Insets) {
      const { city: reference } = setup(height, true, undefined, safe)
      const initial = own(reference.node.getChildByName('Message')!)
      for (const netWidth of [3, 0, -3]) {
        // 注入净区边界，保留生产夹取、anchor与定位。改变safe right会同时改变Guide宽度，不能充当固定净宽反例。
        const { city } = setup(height, true, source => replaceExactlyOnce(source,
          'const nextWidth = Math.max(1, width(slot))',
          `const nextWidth = label === message ? Math.max(1, ${netWidth}) : Math.max(1, width(slot))`,
          'fixed message net width'), safe)
        const message = own(city.node.getChildByName('Message')!)
        assert.equal(message.right - message.left, Math.max(1, netWidth))
        assert.equal(message.left, initial.left, '净宽夹取后仍从消息左边界排版')
      }
    }
  }
})

function queueGame(city: CityHarness): { game: Node; nav: Node; tech: Node } {
  const game = new Node('Game'), nav = new Node('NavBar'), tech = new Node('techPanel')
  game.addChild(city.node); game.addChild(nav); game.addChild(tech)
  return { game, nav, tech }
}
function assertQueueAboveNav(city: CityHarness, game: Node, nav: Node): void {
  const details = city.queueDetails
  assert.ok(details)
  assert.equal(details.node.parent, game, 'Queue必须与Tech使用同一Game宿主')
  assert.ok(game.children.indexOf(details.node) > game.children.indexOf(nav), 'Queue遮罩必须在导航之后')
  assert.equal(game.children.filter(node => node.name === 'QueueDetailsPanel' && node.active).length, 1)
  const event = { propagationStopped: false }
  details.node.getChildByName('scrim')!.emit('touch-start', event)
  assert.equal(event.propagationStopped, true, '遮罩处理器必须阻断背景触摸传播')
}

test('Queue与Tech同Game层且在导航后，关闭和重新打开只保留一个活动模态', () => {
  for (const deferred of [false, true]) {
    const { city } = setup(320), { game, nav, tech } = queueGame(city), visibility: boolean[] = []
    city.onResourceTutorialVisibility = visible => visibility.push(visible)
    const first = openQueue(city)
    assert.equal(first.node.parent, tech.parent)
    assertQueueAboveNav(city, game, nav)
    first.node.deferDestroy = deferred
    closeQueue(city)
    assert.equal(first.node.active, false, '延迟destroy期间关闭的Game层遮罩也必须立即停用')
    assert.equal(first.node.destroyRequested, true)
    openQueue(city)
    assertQueueAboveNav(city, game, nav)
    assert.deepEqual(visibility, [true, false, true])
    closeQueue(city)
  }
})

test('Queue移至Game后onDisable仍释放自有模态和Guide抑制，延迟销毁可同帧重开', () => {
  const { city } = setup(360), { game, nav } = queueGame(city), visibility: boolean[] = []
  city.onResourceTutorialVisibility = visible => visibility.push(visible)
  const first = openQueue(city)
  first.node.deferDestroy = true
  city.node.active = false
  city.onDisable()
  assert.equal(city.queueDetails, null)
  assert.equal(first.node.active, false)
  assert.equal(visibility.at(-1), false)
  city.node.active = true
  openQueue(city)
  assertQueueAboveNav(city, game, nav)
  city.onDestroy()
  assert.equal(game.children.some(node => node.name === 'QueueDetailsPanel' && node.active), false)
  assert.equal(visibility.at(-1), false)
})

test('教学压缩放、Card内Queue层序和仅依赖destroy停用均由同一断言拒绝', () => {
  const { city: oldTeaching } = setup(320, true, source => replaceExactlyOnce(source,
    '    this.layoutHarvestButton(card)\n',
    '    this.collectAllButton!.setPosition(new Vec3(this.card!.getChildByName("ZoomInButton")!.position.x, this.card!.getChildByName("ZoomInButton")!.position.y, 0))\n', 'teaching overlaps zoom'), hud320Insets[0])
  assert.throws(() => assertTeachingHudClear(oldTeaching), /教学入口压住 Zoom(?:In|Out)Button/)
  const { city: oldLayer } = setup(360, true, source => replaceExactlyOnce(source,
    '    ;(this.node.parent ?? this.node).addChild(dialog)\n',
    '    card.addChild(dialog)\n', 'old queue parent'))
  const { game, nav } = queueGame(oldLayer)
  openQueue(oldLayer)
  assert.throws(() => assertQueueAboveNav(oldLayer, game, nav), /Queue必须与Tech使用同一Game宿主/)
  const { city: delayed } = setup(320, true, source => replaceExactlyOnce(source,
    '    details.node.active = false\n', '', 'delayed destroy activity'))
  const details = openQueue(delayed)
  details.node.deferDestroy = true
  closeQueue(delayed)
  assert.throws(() => assert.equal(details.node.active, false), { code: 'ERR_ASSERTION' })
})

test('#2742 production UITransform main-city caption remains clear of ResourcePlate after player camera drag', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true, view, true, true) as PainterCity & TerrainCity
  const initial = response()
  const mainCity = initial.buildings[0]!
  const barracks = { ...mainCity, id: 'fixture-barracks-p13', configId: 'barracks', name: '兵营', level: 1, gridX: 3, gridY: 1 }
  city.resp = { ...initial, buildings: [mainCity, barracks] }
  city.panel = { ...buildCityPanel(city.resp, 0, 1000), resourceLines: sevenResourceLines().slice(0, 6) }
  city.selectedId = barracks.id
  city.viewAdjusted = true
  city.setFocus(160, -108)
  city.render()

  const main = city.gridTiles.find(tile => tile.plate.gridX === 3 && tile.plate.gridY === 3)!
  const resourcePlate = city.card.getChildByName('ResourcePlate')!
  const cardTransform = city.card.getComponent(UITransform) ?? city.card.addComponent(UITransform)
  const boundsInCard = (node: Node) => {
    const transform = node.getComponent(UITransform)!
    const corners = [-transform.anchorX * transform.width, (1 - transform.anchorX) * transform.width]
      .flatMap(x => [-transform.anchorY * transform.height, (1 - transform.anchorY) * transform.height]
        .map(y => cardTransform.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(new Vec3(x, y, 0)))))
    return { left: Math.min(...corners.map(point => point.x)), right: Math.max(...corners.map(point => point.x)),
      bottom: Math.min(...corners.map(point => point.y)), top: Math.max(...corners.map(point => point.y)) }
  }
  const captionParts = [main.nameplate, main.nameLabel.node, main.levelLabel.node]
    .filter(node => node.activeInHierarchy).map(boundsInCard)
  const caption = {
    left: Math.min(...captionParts.map(box => box.left)), right: Math.max(...captionParts.map(box => box.right)),
    bottom: Math.min(...captionParts.map(box => box.bottom)), top: Math.max(...captionParts.map(box => box.top)),
  }
  const plate = boundsInCard(resourcePlate)
  console.log(JSON.stringify({ scope: 'production CityPanel UITransform after observed camera drag',
    camera: { zoom: city.zoom, focusX: city.focusX, focusY: city.focusY,
      stageX: city.stage.position.x, stageY: city.stage.position.y },
    mainCaption: caption, resourcePlate: plate, mainName: main.nameLabel.string,
    selectedId: city.selectedId, resourcesExpanded: city.resourcesExpanded }))
  assert.equal(main.nameLabel.string, '主城')
  assert.equal(resourcePlate.activeInHierarchy, true)
  assert.equal(city.selectedId, barracks.id)
  assert.deepEqual({ zoom: city.zoom, focusX: city.focusX, focusY: city.focusY },
    { zoom: 1.5, focusX: 160, focusY: -108 }, "caption avoidance must not change the player's camera")
  assert.ok(Math.abs(city.stage.position.x + 240) < 1e-7 && Math.abs(city.stage.position.y - 162) < 1e-7,
    'fixture camera must match browser02 cameraAfterDrag')
  assert.notEqual(main.labelAnchor.position.y, main.plate.y,
    'the main-city caption should use a temporary offset only while this camera overlaps the resource plate')
  assert.equal(overlaps(caption, plate), false,
    'main-city name/level caption must remain readable when a different building is selected')
  assert.ok(plate.bottom - caption.top >= 8 - 1e-7,
    'the full name, level, and nameplate boxes must retain 8 UI pixels below the resource plate')

  city.viewAdjusted = false
  city.setFocus(main.plate.x, 0)
  assert.deepEqual({ x: main.labelAnchor.position.x, y: main.labelAnchor.position.y },
    { x: main.plate.x - 30, y: main.plate.y }, 'a clear default-camera caption must restore its original layoutNameplates anchor')
})


function grayscale(color: Color): number {
  return .2126 * color.r + .7152 * color.g + .0722 * color.b
}

test('#2822 短屏灰度选址保留深底和清晰的金色十字', () => {
  const city = northAfterCancellation(360)
  action(city, 'DetailBuildButton').emit('touch-start')
  const plot = city.gridTiles.find(tile => !tile.nameplate.active)!
  const graphics = plot.node.getComponent(Graphics)!
  const ground = graphics.calls.find(call => call.name === 'fill')!.color!
  const cross = graphics.strokeColor as Color
  assert.ok(ground.a >= 160 && grayscale(ground) < 65, '亮草地会淹没半透明落点')
  assert.ok(cross.a >= 240 && grayscale(cross) - grayscale(ground) >= 150, '十字与地面须有明暗差')
  assert.ok(graphics.lineWidth * city.stage.scale.x >= 1.5, '缩小后十字至少覆盖一个完整像素')
})

for (const height of [360, 540, 600]) {
  test('#2823 退款文字避开道路、建筑及铭牌，换回短提示时复位 ' + height, () => {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity & {
        attachCancel(resp: Parameters<typeof cancelMessage>[0]): void
      }
    const data = fifteenBuildings()
    const plots = [['main_city', 3, 3], ['wall', 0, 0], ['lumber_camp', 2, 0], ['quarry', 4, 0],
      ['farm', 0, 1], ['iron_mine', 2, 1], ['warehouse', 4, 1], ['barracks', 0, 2]] as const
    city.attach({ ...data, buildings: plots.map(([configId, gridX, gridY]) => ({
      ...data.buildings.find(row => row.configId === configId)!, gridX, gridY,
    })) }, 0)
    const message = city.card.getChildByName('Message')!
    const label = message.getComponent(Label)!
    const short = worldBounds(message)
    const refund = [{ type: 'WOOD', amount: 420 }, { type: 'STONE', amount: 180 },
      { type: 'IRON', amount: 180 }, { type: 'GRAIN', amount: 120 }] as const
    const check = () => {
      const box = worldBounds(message)
      const stage = city.stage.position
      const lines = label.string.split('\n')
      assert.deepEqual(lines, ['已取消建造 · 退回', '木材 +420 · 石料 +180', '铁矿 +180 · 粮草 +120'])
      assert.ok(box.top - box.bottom >= lines.length * label.lineHeight)
      assert.ok(box.right - box.left >= 12 * label.fontSize, '每行保留两组资源名和金额的宽度')
      assert.ok(!anchors.coversReferenceRoad(((box.left + box.right) / 2 - stage.x) / city.zoom,
        ((box.top + box.bottom) / 2 - stage.y) / city.zoom, (box.right - box.left) / city.zoom,
        (box.top - box.bottom) / city.zoom, city.sceneLayout.scale), '退款文字压住通路')
      for (const tile of city.gridTiles) {
        for (const node of [tile.icon, tile.nameplate]) {
          if (node.activeInHierarchy) assert.ok(boxGap(box, worldBounds(node)) >= 2, '退款遮挡 ' + tile.node.name)
        }
      }
    }
    city.attachCancel({ buildingId: 'stable', refund: [...refund] })
    for (const amount of ['木材 +420', '石料 +180', '铁矿 +180', '粮草 +120']) assert.ok(label.string.includes(amount))
    check()
    city.viewAdjusted = true
    city.setFocus(0, -138 / city.zoom)
    check()
    city.card.getChildByName('ResourceToggleButton')!.emit('touch-start')
    check()
    city.showBlocked('木材不足')
    assert.equal(label.string, '木材不足')
    const restored = worldBounds(message)
    assert.equal(restored.top - restored.bottom, short.top - short.bottom)
  })
}

test('#2743 城景资源不足反馈须有独立暗描边并保持原文字槽', () => {
  for (const height of [320, 360, 600]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true) as PainterCity & TerrainCity
    city.attach(response(), 0)
    const message = city.card.getChildByName('Message')!
    const label = message.getComponent(Label)!
    city.showBlocked('木材不足')
    assert.equal(label.string, '木材不足')
    const outline = message.getComponent(LabelOutline)
    assert.ok(outline !== null && outline.width >= 1,
      `${height}: terrain feedback needs a dark glyph edge to remain distinguishable in grayscale`)
    const edge = outline.color as Color
    assert.ok(grayscale(label.color as Color) - grayscale(edge) >= 165, '资源不足文字须与暗描边分离')
    assert.ok(Math.max(edge.r, edge.g, edge.b) <= 16 && edge.a >= 180,
      'the glyph edge must stay visibly dark after grayscale conversion')
    const activeSlot = worldBounds(message)
    assert.ok(activeSlot.right - activeSlot.left >= 120, 'the existing minimum message width remains available')
    city.render()
    assert.equal(label.string, '木材不足', 'the real feedback survives a scene repaint')
    assert.equal(message.getComponent(LabelOutline), outline, 'repainting must not stack outline components')
    assert.deepEqual(worldBounds(message), activeSlot, 'feedback rendering preserves the active HUD slot')
    city.showBlocked('')
    assert.equal(label.string, '', 'clearing feedback leaves no visible message')
  }
})


test('#2806 旧档待建地块可用原配置续建，取消后格位不再响应', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true, true) as PainterCity & TerrainCity
  const base = response()
  const tile = city.gridTiles.find(t => t.plate.gridX === 2 && t.plate.gridY === 0)!
  const tap = (target: Node) => target.emit('touch-start', { target, getAllTouches: () => [],
    getUILocation: () => tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3(0, 0, 0)) })
  // 历史快照仍占着原格，服务端不会把同一配置再列为待建选项。
  const legacy = { ...base.buildings[0]!, configId: 'lumber_camp', id: 'legacy-site',
    gridX: 2, gridY: 0, name: '伐木场', level: 0 }
  const upgrades: unknown[][] = []
  city.onUpgrade = (...args) => upgrades.push(args)
  city.attach({ ...base, buildings: [...base.buildings, legacy] }, 0)
  assert.equal(tile.icon.active, false, '未建成的地块不能画成成品楼')
  assert.equal(tile.nameplate.activeInHierarchy, true, '旧档零级地块须保留可见入口')
  assert.equal(tile.levelLabel.string, '待建')
  assert.equal(tile.nameLabel.string, '伐木场')
  tap(tile.node)
  assert.equal(city.selectedId, legacy.id)
  assert.equal(city.selectedStatus.string, '原址待建')
  const upgrade = action(city, 'DetailUpgradeButton')
  const caption = upgrade.getChildByName('Caption')!.getComponent(Label)!
  assert.equal(upgrade.activeInHierarchy, true)
  assert.equal(caption.string, '续建')
  assert.deepEqual(upgrades, [], '选择地块不能消耗资源')
  upgrade.emit('touch-start')
  assert.deepEqual(upgrades, [['lumber_camp']], '续建已存在的实例不能重新传落点')
  city.attach({ ...base, buildings: [...base.buildings, { ...legacy, status: 'UPGRADING', finishAt: 60000 }] }, 0)
  assert.equal(tile.icon.active, true)
  assert.equal(tile.levelLabel.string, '0级')
  assert.equal(upgrade.active, false)
  city.attach({ ...base, buildings: [...base.buildings, { ...legacy, level: 1 }] }, 0)
  assert.equal(caption.string, '升级', '正常楼的按钮要恢复')

  // 现行取消首建直接删除实例，原格的铭牌和点按须一并清空。
  city.attach(base, 0)
  assert.equal(tile.nameplate.activeInHierarchy, false)
  tap(city.stage)
  tap(tile.node)
  assert.equal(city.selectedId, null)
  assert.equal(upgrade.active, false)
  assert.deepEqual(upgrades, [['lumber_camp']])
})

test('#2754 SC3 transparent, adjacent, overlapping, tall, wall and edge hit samples respect registered bases', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true) as PainterCity & TerrainCity
  const skip = (p: anchors.ProjectedPlate) => (p.gridX === 4 && p.gridY === 5) || (p.gridX === 3 && p.gridY === 3)
  const pair = city.gridTiles.flatMap(front => city.gridTiles.map(rear => {
    const dx = rear.plate.x - front.plate.x, dy = rear.plate.y - front.plate.y
    const covers = Math.abs(dx) < front.plate.width / 2 && dy > front.plate.height / 2 && dy < front.plate.width
    const onFrontBase = Math.abs(dx) / (front.plate.width / 2) + Math.abs(dy) / (front.plate.height / 2) <= 1
    return front !== rear && !skip(front.plate) && !skip(rear.plate) && front.plate.depth > rear.plate.depth
      && covers && !onFrontBase ? { front, rear } : null
  })).find(value => value !== null)
  assert.ok(pair, 'use an overlapping case from registered plate geometry, excluding sealed p54/p33')
  const base = response(), template = base.buildings[0]!
  const makeRow = (id: string, configId: string, tile: PainterTile) => ({ ...template, id, configId,
    gridX: tile.plate.gridX, gridY: tile.plate.gridY })
  const mount = (target: PainterCity & TerrainCity, frontConfig: string, rearConfig = 'quarry') => {
    const front = makeRow('fixture-front', frontConfig, pair.front)
    const rear = makeRow('fixture-rear', rearConfig, pair.rear)
    target.attach({ ...base, buildings: [front, rear] }, 0)
    target.selectedId = null
    return { front, rear }
  }
  const dispatch = (origin: Node, point: Vec3) => {
    const event = { target: origin, getAllTouches: () => [], getUILocation: () => point, propagationStopped: false }
    for (let node: Node | null = origin; node !== null; node = node.parent) {
      node.emit('touch-start', event)
      if (event.propagationStopped) break
    }
  }
  const center = (tile: PainterTile) => tile.node.getComponent(UITransform)!
    .convertToWorldSpaceAR(new Vec3(0, 0, 0))
  const samePlate = (target: PainterCity & TerrainCity, source: PainterTile) => target.gridTiles.find(tile =>
    tile.plate.gridX === source.plate.gridX && tile.plate.gridY === source.plate.gridY)!

  // Adjacent samples: each registered base center selects its own building.
  const adjacent = mount(city, 'lumber_camp')
  const adjacentSelections: Array<string | null> = []
  dispatch(pair.front.node, center(pair.front))
  assert.equal(city.selectedId, adjacent.front.id, 'front base center selects itself')
  adjacentSelections.push(city.selectedId)
  city.selectedId = null
  dispatch(pair.rear.node, center(pair.rear))
  assert.equal(city.selectedId, adjacent.rear.id, 'rear base center selects itself')
  adjacentSelections.push(city.selectedId)


  // An overlapping full Sprite rectangle targets the later-drawn front node, but the rear base polygon wins.
  const overlapCity = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true) as PainterCity & TerrainCity
  const overlap = mount(overlapCity, 'lumber_camp')
  const overlapFront = samePlate(overlapCity, pair.front), overlapRear = samePlate(overlapCity, pair.rear)
  const rearPoint = center(overlapRear)
  const frontLocal = overlapFront.node.getComponent(UITransform)!.convertToNodeSpaceAR(rearPoint)
  const overlapBox = overlapFront.icon.getComponent(UITransform)!
  assert.ok(Math.abs(frontLocal.x) <= overlapBox.width / 2
    && frontLocal.y > 0 && frontLocal.y < overlapBox.height * (1 - buildingArtFootRatio('lumber_camp')),
  'rear base center must be inside the front Sprite rectangle')
  assert.ok(Math.abs(frontLocal.x) > overlapFront.plate.width / 2
    || Math.abs(frontLocal.y) > overlapFront.plate.height / 2, 'overlap sample is outside the front base rectangle')
  dispatch(overlapFront.icon, rearPoint)
  assert.equal(overlapCity.selectedId, overlap.rear.id,
    'a front Sprite hit must resolve against the rear diamond rather than its rectangular bounds')

  // 塔间空隙已朝右。取 p30 前、p22 后，既让采石场露出，又让两处实点都避开基座。
  const tallCity = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true) as PainterCity & TerrainCity
  const tallFront = tallCity.gridTiles.find(tile => tile.plate.gridX === 0 && tile.plate.gridY === 3)!
  const tallRear = tallCity.gridTiles.find(tile => tile.plate.gridX === 2 && tile.plate.gridY === 2)!
  const tall = { front: makeRow('fixture-front', 'main_city', tallFront), rear: makeRow('fixture-rear', 'quarry', tallRear) }
  const both = { ...base, buildings: [tall.front, tall.rear] }
  tallCity.attach(both, 0)
  const tallLocal = tallFront.node.getComponent(UITransform)!.convertToNodeSpaceAR(center(tallRear))
  const tallBox = tallFront.icon.getComponent(UITransform)!
  assert.ok(Math.abs(tallLocal.x) < tallBox.width / 2 && tallLocal.y > 0
    && tallLocal.y < tallBox.height * (1 - buildingArtFootRatio('main_city')),
    'rear base center must lie in the main-city tall Sprite while remaining outside its foundation')
  // 同一张 512px 主堡母版。正墙 (256,146) 的 alpha 为 252，塔间 (153,115) 为 0。
  const fromCanvas = (x: number, y: number) => tallBox.convertToWorldSpaceAR(new Vec3(
    ((x + 0.5) / 512 - tallBox.anchorX) * tallBox.width,
    (1 - (y + 0.5) / 512 - tallBox.anchorY) * tallBox.height, 0))
  const transparentPoint = fromCanvas(153, 115)
  const solidPoint = fromCanvas(256, 146)
  for (const tile of [tallFront, tallRear]) {
    for (const point of [transparentPoint, solidPoint]) {
      const local = tile.node.getComponent(UITransform)!.convertToNodeSpaceAR(point)
      assert.equal(anchors.scenePointInFootprint(local.x, local.y, tile.plate.width, tile.plate.height),
        false, '两处样本都在前后两栋楼的基座以外')
    }
  }
  // 透过塔间空隙，先验证背后可见的采石场，再移走它验证空地。
  dispatch(tallCity.stage, transparentPoint)
  assert.equal(tallCity.selectedId, tall.rear.id, '主堡透明处应能点到后方采石场')
  tallCity.attach({ ...base, buildings: [tall.front] }, 0)
  tallCity.selectedId = null
  dispatch(tallCity.stage, fromCanvas(153, 115))
  const transparentSelection = tallCity.selectedId
  assert.equal(transparentSelection, null, '空地上的透明处不可选中主堡或已移走的楼')
  tallCity.attach(both, 0)
  dispatch(tallCity.stage, solidPoint)
  assert.equal(tallCity.selectedId, tall.front.id, '主堡正墙位于基座之外，点击仍要选中主堡')
  tallCity.selectedId = null
  dispatch(tallFront.icon, center(tallRear))
  assert.equal(tallCity.selectedId, tall.rear.id, 'tall transparent Sprite area cannot steal the neighboring base')

  // 参考地形上的功能墙在门洞。原地块附近的建筑依旧可以点中。
  const wallCity = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true) as PainterCity & TerrainCity
  const wall = mount(wallCity, 'wall')
  const wallFront = samePlate(wallCity, pair.front), wallRear = samePlate(wallCity, pair.rear)
  assert.equal(wallFront.icon.active, false)
  assert.equal(buildingParts(wallFront).length, 2)
  dispatch(wallCity.stage, center(wallRear))
  assert.equal(wallCity.selectedId, wall.rear.id, '门楼不能抢占原址附近建筑的点击')

  // Edge sample: use the leftmost registered production plate, not a fabricated coordinate.
  const edgeCity = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true) as PainterCity & TerrainCity
  const edge = edgeCity.gridTiles.filter(tile => !skip(tile.plate)).reduce((left, right) =>
    right.plate.x < left.plate.x ? right : left)
  const edgeRow = makeRow('fixture-edge', 'farm', edge)
  edgeCity.attach({ ...base, buildings: [edgeRow] }, 0); edgeCity.selectedId = null
  dispatch(edge.node, center(edge))
  console.log(JSON.stringify({ scope: 'production CityPanelView coordinate hit matrix',
    adjacent: [[adjacent.front.gridX, adjacent.front.gridY], [adjacent.rear.gridX, adjacent.rear.gridY]],
    overlap: [[overlap.front.gridX, overlap.front.gridY], [overlap.rear.gridX, overlap.rear.gridY]],
    tallConfig: 'main_city', transparent: transparentSelection, wallConfig: 'wall', edge: [edgeRow.gridX, edgeRow.gridY],
    selected: { adjacent: adjacentSelections, overlap: overlapCity.selectedId,
      tall: tallCity.selectedId, wall: wallCity.selectedId, edge: edgeCity.selectedId } }))
  assert.equal(edgeCity.selectedId, edgeRow.id, 'left-edge base center must remain hittable')
})

test('#2817 东街接到柏树东侧的院前，铭牌留出路面，旧档兵营可按原比例显示', () => {
  const occupied = (x: number, y: number) => anchors.coversReferenceRoad(x - 768, 512 - y, 1, 1, 1.536)
  for (const [x, y] of [[910, 648], [910, 660], [903, 681], [896, 702], [899, 723]] as const) {
    assert.ok(occupied(x, y), '支巷未登记 ' + [x, y])
  }
  assert.equal(occupied(881, 705), false, '柏树仍在路外')
  assert.equal(occupied(899, 734), false, '院前须保留旧档建筑的屋顶净空')
  const layout = anchors.projectSceneLayout(960, 360, 0, 'cover')
  const plot = layout.plates.find(p => p.gridX === 2 && p.gridY === 4)!
  const side = anchors.buildingIconSize('barracks', plot.width, 360, plot.artScale)
  assert.ok(anchors.fitBuildingToRoads('barracks', plot, layout.scale, side) >= 84.63, '巷尾挤小了旧档兵营')
})

test('#2830 东岩台从东街接到兵营前，支路让开屋脚和铭牌', () => {
  const onRoad = (x: number, y: number) => anchors.coversReferenceRoad(x - 768, 512 - y, 1, 1, 1.536)
  for (const [x, y] of [[1281, 494], [1288, 483], [1296, 477], [1300, 470]] as const) {
    assert.ok(onRoad(x, y), '东岩台支路未登记 ' + [x, y])
  }
  assert.equal(onRoad(1300, 459), false, '兵营门前留出铭牌和升级条的位置')
  assert.equal(onRoad(1311, 471), false, '支路东侧保留林缘')
  for (const height of [360, 540, 600]) {
    const layout = anchors.projectSceneLayout(960, height, 0, 'cover')
    const plot = layout.plates.find(p => p.gridX === 5 && p.gridY === 3)!
    const side = anchors.buildingIconSize('barracks', plot.width, height, plot.artScale)
    assert.ok(Math.abs(anchors.fitBuildingToRoads('barracks', plot, layout.scale, side) - side) < 1e-6)
  }
})

test('#2817 使馆石巷与 #2830 东岩台支路随地面拖缩，接缝和院前均有铺石', () => {
  const city = setupPainter(360, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 360 }) }, true, true, true) as PainterCity & TerrainCity
  const paving = city.stage.getChildByName('CityGrid')!.getChildByName('Ground')!.getChildByName('CityPaving')!
  assert.ok(paving.activeInHierarchy && !paving.hasEventListener('touch-start'))
  const marks = paving.getComponent(Graphics)!.calls.filter(m => m.name === 'moveTo' || m.name === 'lineTo')
  city.stage.setPosition(new Vec3(72, -33, 0))
  city.stage.setScale(new Vec3(1.5, 1.5, 1))
  const ground = paving.getComponent(UITransform)!, stage = city.stage.getComponent(UITransform)!
  const points = marks.map(({ args }) => {
    const world = ground.convertToWorldSpaceAR(new Vec3(args[0]!, args[1]!, 0))
    const local = stage.convertToNodeSpaceAR(world)
    const scale = city.sceneLayout.scale / 1.536
    return { x: local.x / scale + 768, y: local.y / scale - 512 }
  })
  for (const [x, y] of [[910, 648], [905, 676], [895, 706], [899, 723]] as const) {
    for (const edge of [-6, 6]) {
      assert.ok(points.some(p => Math.hypot(p.x - x - edge, p.y + y) < 3), '巷边断开 ' + [x, y, edge])
    }
  }
  for (const [x, y] of [[1281, 494], [1288, 483], [1296, 477], [1300, 470]] as const) {
    const nearby = points.filter(p => Math.hypot(p.x - x, p.y + y) < 7)
    assert.ok(nearby.some(p => p.x < x - 3) && nearby.some(p => p.x > x + 3), '东岩台缺少两侧铺石 ' + [x, y])
  }
})

test('A16 广场石沿也要让开铭牌，保留学院下方的空地', () => {
  const occupied = (x: number, y: number, w: number, h: number) =>
    anchors.coversReferenceRoad(x - 768, 512 - y, w, h, 1.536)
  assert.equal(occupied(872, 622, 8, 4), true, '主路和东支路之间仍是广场')
  assert.equal(occupied(708.5, 612.5, 103, 29), false, '短屏学院铭牌应在广场外')
  assert.equal(occupied(884, 606, 4, 4), false, '外接矩形右上角是草地')
})

test('A16 顶栏保留标题衬底，在主堡旗帜处淡出，安全区只下移一次', () => {
  for (const [height, inset] of [[360, 0], [390, 22.5], [540, 0], [600, 0], [641, 48]] as const) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: inset, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true) as PainterCity & TerrainCity
    city.attach(response(), 0)
    const shade = city.card.getChildByName('TopShade')!.getComponent(Graphics)!
    const bands = shade.calls.filter(c => c.name === 'rect')
    const opacity = (depth: number) => {
      // 取像素中心，避免把最上沿当成屏外。
      const y = height / 2 - inset - depth - 0.5
      const hits = bands.filter(({ args }) => args[1]! <= y && y < args[1]! + args[3]!)
      assert.ok(hits.length <= 1, '渐变接缝重叠成横纹，距安全区 ' + depth)
      return hits[0]?.color?.a ?? 0
    }
    assert.ok(opacity(18) >= 170, '标题与队列缺少深色底板')
    assert.ok(opacity(36) <= 64, '主堡旗帜被顶栏压暗')
    assert.equal(opacity(48), 0, '不要把渐变延伸到城堡屋脊')
    for (let y = 1; y <= 104; y++) assert.ok(opacity(y) <= opacity(y - 1), '衬底向下应逐渐变淡')
  }
})

test('A16 门楼和外翼的接地影收在各自墙脚内，缺图时清空', () => {
  const height = 360
  for (const loaded of [true, false]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, width, h) => {
        if (key === 'city.scene.reference') return true
        if (!loaded || key !== 'city.wall') return false
        node.addComponent(UITransform).setContentSize(width!, h!)
        return true
      }) as PainterCity & TerrainCity
    const grid = city.stage.getChildByName('CityGrid')!
    const ground = grid.getChildByName('Ground')!
    const paving = ground.getChildByName('CityPaving')!
    const layers = (node: Node): Node[] => [node, ...node.children.flatMap(layers)]
    const groundLayers = layers(ground).filter(node => node.getComponent(Graphics))
    assert.equal(groundLayers.length, 1, '静态铺石、东巷和门墙接地影应共用一份绘图缓冲')
    assert.equal(groundLayers[0], paving)
    assert.ok(!paving.hasEventListener('touch-start'))
    const calls = paving.getComponent(Graphics)!.calls
    const marks = calls.filter(mark => mark.name === 'ellipse')
    if (loaded) assert.ok(calls.slice(calls.indexOf(marks[0]!)).every(mark => mark.name !== 'lineTo'))
    assert.equal(marks.length, loaded ? 4 : 0, '两座旗塔与两段外翼需要各自的墙脚暗影')
    for (const name of gateNames) {
      const wall = grid.getChildByName(name)!
      assert.ok(grid.children.indexOf(ground) < grid.children.indexOf(wall))
      if (!loaded) continue
      const size = wall.getComponent(UITransform)!
      const foot = wall.position.y - size.height / 2
      assert.ok(marks.some(({ args }) => {
        const [px, py, radiusX, radiusY] = args as [number, number, number, number]
        const x = paving.position.x + px * paving.scale.x, y = paving.position.y + py * paving.scale.y
        const rx = radiusX * paving.scale.x, ry = radiusY * paving.scale.y
        return Math.abs(x - wall.position.x) + rx <= size.width / 2 + 1e-6
          && rx >= size.width * 0.4 && ry > 0 && y - ry >= foot - 1e-6 && y + ry <= foot + size.height / 4
      }), name + ' 贴地影不得伸进门洞或导航栏')
    }
  }
})

test('A16 斜顶覆盖两座旗塔的平顶，保留外翼接缝和装饰穿透', () => {
  const height = 360
  for (const [wallLoaded, roofLoaded] of [[true, true], [true, false], [false, true]] as const) {
    const crops = new Map<Node, readonly number[]>()
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, width, h, region) => {
        if (key === 'city.scene.reference') return true
        if (!region || !width || !h) return false
        if (key === 'map.entity.allianceBuilding' ? !roofLoaded : key !== 'city.wall' || !wallLoaded) return false
        const ui = node.getComponent(UITransform) ?? node.addComponent(UITransform)
        ui.setContentSize(new Size(width, h))
        crops.set(node, [region.x, region.y, region.width, region.height])
        return true
      }) as PainterCity & TerrainCity
    const grid = city.stage.getChildByName('CityGrid')!
    const scale = city.sceneLayout.scale * city.stage.scale.y
    for (const name of ['CityWallWest', 'CityWallEast']) {
      const wall = grid.getChildByName(name)!
      const wing = grid.getChildByName(name + 'Wing')!
      const roof = wall.getChildByName('GateRoof')
      assert.equal(wing.getChildByName('GateRoof'), null)
      if (!wallLoaded || !roofLoaded) {
        assert.ok(!roof?.activeInHierarchy, '缺图时不得留下悬空的屋顶')
        if (wallLoaded) assert.equal(crops.get(wall)![1], 0, '缺少斜顶时保留完整塔冠')
        continue
      }
      assert.ok(roof?.activeInHierarchy, name + ' 缺少斜顶')
      assert.deepEqual(crops.get(roof), [52, 26, 35, 15])
      const [x, y, w, h] = crops.get(wall)!
      assert.equal(y, 88)
      assert.equal(h, 222)
      const body = worldBounds(wall), flank = worldBounds(wing), cap = worldBounds(roof)
      const center = body.left + (392 - x!) / w! * (body.right - body.left)
      assert.ok(Math.abs(body.bottom - flank.bottom) < 1e-6, '裁去平顶后墙脚仍要对齐外翼')
      assert.ok(Math.abs((cap.left + cap.right) / 2 - center) < 1e-6)
      assert.ok(cap.left >= body.left && cap.right <= body.right, '屋檐不得伸入门洞')
      assert.ok(Math.abs(cap.top - flank.top) < 1e-6, '屋脊要用足原旗塔包络且不得越界')
      assert.ok(Math.abs(cap.bottom - (flank.top - 13 * scale)) < 1e-6, '抬高屋脊时檐底不得上移')
      assert.ok(body.top - cap.bottom >= scale && body.top - cap.bottom <= 3 * scale, '屋檐与塔身需搭接')
      assert.ok(!roof.hasEventListener('touch-start'))
      for (const op of wall.getChildByName('GateRelief')!.getComponent(Graphics)!.calls) {
        if (op.name === 'rect') assert.ok(op.args[1]! + op.args[3]! <= -88, '塔冠高光露出斜檐')
      }
    }
  }
})

test('A16 塔顶受光、旗面和墙脚跟随原图，两翼与缺失贴图处不重复绘制', () => {
  const height = 360
  for (const loaded of [true, false]) {
    const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height }) }, true, true, true,
      (node, key, width, h) => {
        if (key === 'city.scene.reference') return true
        if (key !== 'city.wall' || !loaded) return false
        node.addComponent(UITransform).setContentSize(width!, h!)
        return true
      }) as PainterCity & TerrainCity
    const grid = city.stage.getChildByName('CityGrid')!
    for (const name of gateNames) {
      const wall = grid.getChildByName(name)!
      const light = wall.getChildByName('GateRelief')
      if (!loaded || name.endsWith('Wing')) {
        assert.equal(wall.getChildByName('GateJamb'), null)
        assert.equal(light, null)
        continue
      }
      assert.ok(light, name + ' 缺少旗塔受光层')
      const pixel = city.sceneLayout.scale * 41 / 310
      const center = name === 'CityWallWest' ? 392 - 240 : 392 - 536
      assert.ok(Math.abs(light.position.x - center * pixel) < 1e-6)
      assert.ok(Math.abs(light.position.y - 155 * pixel) < 1e-6)
      assert.ok(Math.abs(light.scale.x - pixel) < 1e-6 && Math.abs(light.scale.y - pixel) < 1e-6)
      const calls = light.getComponent(Graphics)!.calls
      const rects = calls.filter(c => c.name === 'rect')
      assert.ok(rects.some(c => c.args[1]! >= -60 && c.color!.r > 210), '塔冠亮面')
      assert.ok(rects.some(c => c.args[1]! <= -280 && c.color!.r < 50), '墙脚暗面')
      assert.ok(calls.some(c => c.name === 'fill' && c.color!.r >= 160 && c.color!.g < 70), '绛红旗面')
      const flag = calls.filter(c => c.name === 'moveTo' || c.name === 'lineTo')
      const xs = flag.map(point => point.args[0]!), ys = flag.map(point => point.args[1]!)
      const scale = pixel * city.stage.scale.x
      assert.ok((Math.max(...xs) - Math.min(...xs)) * scale >= 6, '短屏塔旗至少宽 6 像素')
      assert.ok((Math.max(...ys) - Math.min(...ys)) * scale >= 10, '短屏塔旗至少高 10 像素')
      assert.ok(rects.some(c => c.args[1]! <= -120 && c.args[1]! >= -150 && c.color!.r >= 200
        && c.args[2]! > Math.max(...xs) - Math.min(...xs)), '旗杆横梁应略宽于旗面')
      for (const { name, args } of calls) {
        if (name !== 'rect' && name !== 'moveTo' && name !== 'lineTo') continue
        assert.ok(args[0]! >= -80 && args[0]! + (args[2] ?? 0) <= 80, '装饰越过塔身左右缘')
        assert.ok(args[1]! >= -305 && args[1]! + (args[3] ?? 0) <= 0, '装饰越过塔身上下缘')
      }
    }
  }
})

test('A16 短屏东街两座摊棚的篷面和木架各自清晰可辨，点击落回城景', () => {
  const city = southCamera(360)
  const grid = city.stage.getChildByName('CityGrid')!
  const paving = grid.getChildByName('Ground')!.getChildByName('CityPaving')!
  assert.ok(!paving.hasEventListener('touch-start'))
  const transform = paving.getComponent(UITransform)!
  const north: Vec3[] = [], south: Vec3[] = []
  let polygon: Vec3[] = []
  for (const mark of paving.getComponent(Graphics)!.calls) {
    if (mark.name === 'moveTo') polygon = []
    if (mark.name === 'moveTo' || mark.name === 'lineTo') {
      polygon.push(new Vec3(mark.args[0]!, mark.args[1]!, 0))
    }
    // 棚面和木构近于不透明，排除下方半透明石缝、路缘和投影。
    if (mark.name !== 'fill' || mark.color!.a < 230 || -polygon[0]!.y < 500) continue
    const stall = -polygon[0]!.y < 639 ? north : south
    for (const point of polygon) stall.push(transform.convertToWorldSpaceAR(point))
  }
  for (const [name, points] of [['北棚', north], ['南棚', south]] as const) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y)
    assert.ok(Math.max(...xs) - Math.min(...xs) >= 15, name + ' 短屏宽度不足')
    assert.ok(Math.max(...ys) - Math.min(...ys) >= 7, name + ' 短屏高度不足')
  }
})

test('A16 王庭石阶与广场在拖缩后仍对齐舞台上的主路', () => {
  const city = setupPainter(540, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    { getVisibleSize: () => ({ width: 960, height: 540 }) }, true, true, true) as PainterCity & TerrainCity
  city.attach(response(), 0)
  const grid = city.stage.getChildByName('CityGrid')!
  const paving = grid.getChildByName('Ground')!.getChildByName('CityPaving')
  assert.ok(paving?.activeInHierarchy, '参考地形缺少王庭到广场的铺装')
  // 从支巷第一块铺石的西北角起，后续图元用于接通东街，另由支巷和墙影用例核对。
  const calls = paving.getComponent(Graphics)!.calls
  const [laneX, laneY] = anchors.EAST_LANE[0]
  const laneStart = calls.findIndex(c => c.name === 'moveTo'
    && c.args[0] === laneX - anchors.EAST_LANE_HALF_WIDTH && c.args[1] === -laneY)
  assert.ok(laneStart > 0, '东巷应接在广场铺石之后')
  const marks = calls.slice(0, laneStart)
  const edges = marks.filter(c => c.name === 'moveTo' || c.name === 'lineTo')
  const plaza = edges.filter(c => -c.args[1]! > 500)
  assert.ok(!marks.some(c => c.name === 'ellipse' && -c.args[1]! > 500), '整圈石沿会封住街口')
  const outerArcFills = marks.slice(marks.indexOf(plaza[0]!)).filter(mark => mark.name === 'fill')
  assert.ok(outerArcFills.some(mark => mark.color!.r < 110 && mark.color!.a >= 160), '广场外沿缺少石缝暗面')
  assert.ok(outerArcFills.some(mark => mark.color!.r > 230 && mark.color!.a >= 160), '广场外沿缺少向阳收边')
  // 两顶暖色摊篷要分列东街上下，不能连成一排堵住路口。下方按原图路宽量全部多边形。
  const awningHeights: number[] = []
  let startY = 0
  for (const mark of marks) {
    if (mark.name === 'moveTo') startY = -mark.args[1]!
    if (mark.name === 'fill' && startY > 500 && mark.color!.r >= 135 && mark.color!.g < 100) {
      awningHeights.push(startY)
    }
  }
  assert.ok(awningHeights.some(y => y < 630), '广场北侧缺少摊篷')
  assert.ok(awningHeights.some(y => y > 645), '广场南侧缺少摊篷')
  // 在原图街口独立量主路和东街。每块铺石连边也不得穿过中间的路面。
  const roads = [
    [813, 575, 796, 607, 32], [796, 607, 799, 644, 32], [799, 644, 778, 667, 32],
    [778, 667, 696, 702, 32], [801, 625, 880, 640, 7], [880, 640, 1038, 679, 7],
  ] as const
  let first: number[] = [], prev: number[] = []
  for (const mark of [...plaza, { name: 'moveTo', args: [] }]) {
    const next = mark.name === 'moveTo' ? first : mark.args
    if (prev.length) {
      const dx = next[0]! - prev[0]!, dy = next[1]! - prev[1]!
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) * 2))
      for (let i = 0; i <= steps; i++) {
        const x = prev[0]! + dx * i / steps, y = -prev[1]! - dy * i / steps
        for (const [x0, y0, x1, y1, radius] of roads) {
          const u = x1 - x0, v = y1 - y0
          const t = Math.min(1, Math.max(0, ((x - x0) * u + (y - y0) * v) / (u * u + v * v)))
          assert.ok(Math.hypot(x - x0 - t * u, y - y0 - t * v) >= radius + 0.25,
            '广场铺石压住原图道路 ' + [x, y])
        }
      }
    }
    if (mark.name === 'moveTo') first = mark.args
    prev = mark.args
  }
  const ground = paving.getComponent(UITransform)!
  const stage = city.stage.getComponent(UITransform)!
  const scale = city.sceneLayout.scale / 1.536
  const distance = (point: number[], x: number, y: number) => {
    const world = ground.convertToWorldSpaceAR(new Vec3(point[0]!, point[1]!, 0))
    const local = stage.convertToNodeSpaceAR(world)
    return Math.hypot(local.x / scale + 768 - x, 512 - local.y / scale - y)
  }
  for (const zoom of [0.95, 1.5]) {
    city.stage.setScale(new Vec3(zoom, zoom, 1))
    city.stage.setPosition(new Vec3(113, -48, 0))
    for (const [x, y] of [[840, 604], [887, 630], [884, 652], [825, 675]] as const) {
      assert.ok(plaza.some(edge => distance(edge.args, x, y) <= 8), '东街两侧的广场应接到路缘 ' + [x, y])
    }
    for (const [x, y] of [[818, 320], [886, 293], [846, 349], [909, 338], [844, 346], [887, 398], [943, 388]] as const) {
      assert.ok(edges.some(edge => distance(edge.args, x, y) <= 12), '石台或坡道断开 ' + [x, y])
    }
  }
})

test('#2778 the 16:9 city entrance leaves an open road-width gap above the fixed action bar', () => {
  const height = 540
  const view = { getVisibleSize: () => ({ width: 960, height }) }
  const crops = new Map<Node, { x: number; width: number }>()
  const simpleSprite = (node: Node, key: string, width?: number, spriteHeight?: number,
                        crop?: Readonly<{ x: number; width: number }>): boolean => {
    if (key === 'city.scene.reference') return true
    if (key !== 'city.wall' || width === undefined || spriteHeight === undefined) return false
    const transform = node.getComponent(UITransform) ?? node.addComponent(UITransform)
    transform.setContentSize(new Size(width, spriteHeight))
    if (crop) crops.set(node, crop)
    return true
  }
  type GateCity = PainterCity & TerrainCity & {
    referenceStage: boolean; decorScale: number; buildGround(grid: Node): void; layoutGateWalls(): void
  }
  const city = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true, true, simpleSprite) as unknown as GateCity
  city.referenceStage = false
  const grid = new Node('CityGrid')
  city.stage.addChild(grid)
  city.buildGround(grid)

  const gate = grid.getChildByName('CityGateWall')
  assert.equal(gate, null, 'the central wall sprite must leave the main-road entrance open')
  const west = grid.getChildByName('CityWallWest')!
  const east = grid.getChildByName('CityWallEast')!
  const westTransform = west.getComponent(UITransform)!
  const eastTransform = east.getComponent(UITransform)!
  assert.ok(westTransform.width <= 140 * city.decorScale && eastTransform.width <= 140 * city.decorScale,
    'gate flanks stay short so they do not form a wall across the foreground buildings')
  assert.ok(west.position.x <= -320 * city.decorScale && east.position.x >= 320 * city.decorScale,
    'gate flanks stay toward the city edges around the central approach')
  const westAngle = Math.abs(west.angle) * Math.PI / 180
  const eastAngle = Math.abs(east.angle) * Math.PI / 180
  const openingLeft = west.position.x + westTransform.width / 2 * Math.cos(westAngle)
    + westTransform.height / 2 * Math.sin(westAngle)
  const openingRight = east.position.x - eastTransform.width / 2 * Math.cos(eastAngle)
    - eastTransform.height / 2 * Math.sin(eastAngle)
  assert.ok(openingLeft < 0 && openingRight > 0 && openingRight - openingLeft >= 100,
    'flanking walls leave a central opening: ' + openingLeft + '..' + openingRight)

  const barTransform = city.selectionBar.getComponent(UITransform)!
  const actionBarTop = city.selectionBar.position.y + barTransform.height / 2
  const stageScale = city.stage.scale.y
  const wallBottom = (wall: Node, transform: UITransform): number => {
    const angle = Math.abs(wall.angle) * Math.PI / 180
    const halfHeight = transform.width / 2 * Math.sin(angle) + transform.height / 2 * Math.cos(angle)
    return city.stage.position.y + stageScale * (wall.position.y - halfHeight)
  }
  assert.ok(wallBottom(west, westTransform) >= actionBarTop + 4,
    'west wall clears action bar: bottom=' + wallBottom(west, westTransform) + ', top=' + actionBarTop)
  assert.ok(wallBottom(east, eastTransform) >= actionBarTop + 4,
    'east wall clears action bar: bottom=' + wallBottom(east, eastTransform) + ', top=' + actionBarTop)

  const groundGraphics = grid.getChildByName('Ground')!.getComponent(Graphics)!
  const calls = groundGraphics.calls
  const roadStart = calls.findIndex(call => call.name === 'moveTo' && call.args[0] === -18 && call.args[1] === 196)
  assert.ok(roadStart >= 0, 'production ground draws the central road')
  const roadEnd = calls.slice(roadStart + 1).find(call => call.name === 'stroke')
  if (roadEnd === undefined) throw new Error('the central road finishes its path')
  const endIndex = calls.indexOf(roadEnd)
  const lineTos = calls.slice(roadStart + 1, endIndex).filter(call => call.name === 'lineTo')
  const lastRoadPoint = lineTos[lineTos.length - 1]
  if (lastRoadPoint === undefined) throw new Error('the central road has an endpoint')
  const roadX = lastRoadPoint.args[0], roadY = lastRoadPoint.args[1]
  if (roadX === undefined || roadY === undefined) throw new Error('the road endpoint has two coordinates')
  assert.ok(Math.abs(roadX * city.decorScale) <= 1,
    'the main-road endpoint lies inside the gate opening')
  assert.ok(Math.abs(roadY * city.decorScale - west.position.y) <= 2,
    'the main-road endpoint meets the flanking-wall line')

  // 参考图的斜坡在左下，读取生产层级生成的墙，不能另造一个同名网格。
  const referenceCity = setupPainter(height, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
    view, true, true, true, simpleSprite) as unknown as GateCity
  const referenceGrid = referenceCity.stage.getChildByName('CityGrid')!
  referenceCity.attach(response(), 0)
  const referenceWest = referenceGrid.getChildByName('CityWallWest')!
  const referenceEast = referenceGrid.getChildByName('CityWallEast')!
  assert.ok(referenceWest && referenceEast, 'reference-stage art must retain the gate flanks')
  assert.equal(referenceGrid.getChildByName('Ground')?.getComponent(Graphics), null,
    'reference-stage terrain must not draw a duplicate fallback ground')
  const scale = referenceCity.sceneLayout.scale
  const span = (wall: Node) => {
    const transform = wall.getComponent(UITransform)!
    const angle = Math.abs(wall.angle) * Math.PI / 180
    const halfWidth = (transform.width * Math.cos(angle) + transform.height * Math.sin(angle)) / (2 * scale)
    const x = wall.position.x / scale + 500
    const y = 312.5 - wall.position.y / scale
    return { left: x - halfWidth, right: x + halfWidth, y }
  }
  const left = span(referenceWest), right = span(referenceEast)
  const westWing = referenceGrid.getChildByName('CityWallWestWing')
  const eastWing = referenceGrid.getChildByName('CityWallEastWing')
  assert.ok(westWing && eastWing, '双塔外侧缺少接续的城墙')
  // 原图第 96 行的两块垛口占 571..603、624..650，下一块自 671 起。旧裁口在 591 截断了垛口。
  const wingCrop = crops.get(eastWing)!
  assert.equal(wingCrop.x + wingCrop.width, 671, '东翼应以外沿立柱收尾，保留两块完整垛口')
  assert.equal(wingCrop.width, 120, '加宽东翼会挤占伐木场前的空隙')
  const outerWest = span(westWing), outerEast = span(eastWing)
  assert.ok(Math.abs(outerWest.right - left.left) < 0.01 && Math.abs(outerEast.left - right.right) < 0.01,
    '外翼与门塔应无缝拼接')
  assert.ok(outerWest.right - outerWest.left >= 30 && outerEast.right - outerEast.left >= 15,
    '外翼需延伸至西面溪岸和东面林缘')
  for (const [wing, tower] of [[westWing, referenceWest], [eastWing, referenceEast]] as const) {
    const crop = crops.get(wing)!
    assert.ok(crop.x + crop.width <= 312 || crop.x >= 472, '外翼不得重复旗塔')
    assert.equal(wing.position.y, tower.position.y)
    const rect = wing.getComponent(UITransform)!
    assert.equal(rect.height, tower.getComponent(UITransform)!.height)
    assert.ok(Math.abs(rect.width / rect.height - crop.width / 310) < 1e-6, '外翼应保持墙片比例')
  }
  const westReturn = referenceWest.getChildByName('GateJamb')
  const eastReturn = referenceEast.getChildByName('GateJamb')
  assert.ok(westReturn && eastReturn, '斜坡入口缺少内侧低墙垛')
  for (const [jamb, tower] of [[westReturn, referenceWest], [eastReturn, referenceEast]] as const) {
    const crop = crops.get(jamb)!
    assert.ok(crop.x + crop.width <= 312 || crop.x >= 472, '低墙不得复制门塔或绛旗')
    const rect = jamb.getComponent(UITransform)!
    assert.ok(rect.height / scale >= 14 && rect.height / scale <= 20, '低墙要比塔身矮')
    assert.ok(overlaps(worldBounds(jamb), worldBounds(tower)), '低墙应咬住塔脚')
  }
  const gap = worldBounds(eastReturn).left - worldBounds(westReturn).right
  assert.ok(gap / (referenceCity.stage.scale.x * scale) >= 78 && gap / (referenceCity.stage.scale.x * scale) <= 82,
    '内缘应延伸到路肩，保留斜向石路宽度')
  const gatePieces = [referenceWest, referenceEast, westWing, eastWing, westReturn, eastReturn]
  const westCrop = crops.get(referenceWest)!, eastCrop = crops.get(referenceEast)!
  // 768 像素墙片的旗塔占 [312,472)，内侧各留不到一块垛口的余边。
  const westLip = westCrop.x + westCrop.width - 472, eastLip = 312 - eastCrop.x
  assert.ok(westLip >= 0 && westLip <= 16 && eastLip >= 0 && eastLip <= 16,
    '旗塔应立在城门内缘，向路口多出的墙身 ' + [westLip, eastLip])
  for (const wall of [referenceWest, referenceEast]) {
    const towerHeight = wall.getComponent(UITransform)!.height / scale
    assert.ok(towerHeight >= 40, wall.name + ' 门塔在最小总览中矮于近景小楼 ' + towerHeight)
  }
  assert.ok(right.left - left.right <= 110, '门塔需收拢到斜坡两边 ' + JSON.stringify({ left, right }))
  // 将原图石路中心线投回墙段，检查整段路宽，避免只测门洞中点。
  const approach = [[696, 702], [542, 770], [439, 817], [304, 852]] as const
  const origin = referenceCity.stage.getComponent(UITransform)!
  for (const wall of gatePieces) {
    const transform = wall.getComponent(UITransform)!
    let clearance = Infinity
    for (let i = 1; i < approach.length; i++) {
      const [x0, y0] = approach[i - 1]!
      const [x1, y1] = approach[i]!
      const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0))
      for (let step = 0; step <= steps; step++) {
        const x = x0 + (x1 - x0) * step / steps - 768
        const y = 512 - y0 - (y1 - y0) * step / steps
        const world = origin.convertToWorldSpaceAR(new Vec3(x * scale / 1.536, y * scale / 1.536))
        const local = transform.convertToNodeSpaceAR(world)
        const dx = Math.max(0, Math.abs(local.x) - transform.width / 2)
        const dy = Math.max(0, Math.abs(local.y) - transform.height / 2)
        clearance = Math.min(clearance, Math.hypot(dx, dy) * 1.536 / scale)
      }
    }
    const minClearance = wall.name === 'GateJamb' ? 36 : 32.5
    assert.ok(clearance >= minClearance, wall.name + ' 侵入石路，距中心线 ' + clearance + ' 原图像素')
  }
  // 南侧存档的伐木场紧邻门东，取墙角投影外沿验算。
  const south = fifteenBuildings()
  const buildings = south.buildings.filter(row => row.configId === 'main_city' || row.configId === 'lumber_camp')
    .map(row => row.configId === 'lumber_camp' ? { ...row, gridX: 3, gridY: 5 } : row)
  referenceCity.attach({ ...south, buildings, buildOptions: [] }, 0)
  const lumber = referenceCity.gridTiles.find(tile => tile.nameLabel.string === '伐木场')!
  const lumberLeft = (lumber.plate.x - lumber.icon.getComponent(UITransform)!.width / 2) / scale + 500
  assert.ok(outerEast.right + 4 <= lumberLeft, '东墙角应让开伐木场 ' + JSON.stringify({ outerEast, lumberLeft }))
  // 石路在原图 (485,797) 处进入城门。两侧的塔要夹住路口，同时让开门东营道。
  assert.ok(left.right < 290 && right.left > 342 && right.left - left.right >= 100, JSON.stringify({ left, right }))
  assert.ok(left.right > 220 && right.left < 400 && left.y >= 450 && right.y > left.y && right.y < 540,
    '城墙应夹住斜坡而非贴在屏幕两端 ' + JSON.stringify({ left, right }))
  const bar = referenceCity.selectionBar
  const expanded = bar.getChildByName('SelectionBarBackground')!.active
  const barTop = expanded ? worldBounds(bar).top : worldBounds(bar).bottom
  for (const wall of gatePieces) {
    assert.ok(worldBounds(wall).bottom >= barTop + 4, '默认城门应完整露出 ' + JSON.stringify({ wall: worldBounds(wall), barTop }))
  }
  referenceCity.zoomTo(1.8)
  referenceCity.setFocus(-100, -80)
  assert.deepEqual(span(referenceWest), left)
  assert.deepEqual(span(referenceEast), right)
  assert.deepEqual(span(westWing), outerWest)
  assert.deepEqual(span(eastWing), outerEast)
})

test('#2779 moves the lumber-camp label above its roof without changing the building cell', () => {
  const layout = (configId: string, gridX: number) => {
    const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true,
      { getVisibleSize: () => ({ width: 960, height: 600 }) }, true, true, true) as PainterCity & TerrainCity
    const resp = response()
    const row = { ...resp.buildings[0]!, id: 'bld_fixture', configId,
      name: configId === 'quarry' ? '采石场' : '伐木场', gridX, gridY: 1 }
    city.attach({ ...resp, buildings: [...resp.buildings, row], buildOptions: [] }, 0)
    const tile = city.gridTiles.find(candidate => candidate.plate.gridX === gridX && candidate.plate.gridY === 1)
    assert.ok(tile?.icon.active && tile.labelAnchor.active && tile.nameplate.active)
    checkPlaqueRoads(city)
    return { city, tile }
  }
  // p11 的屋顶紧邻支路，两种楼都应把牌留在基座旁。
  for (const configId of ['quarry', 'lumber_camp']) {
    const { tile } = layout(configId, 1)
    const plaque = worldBounds(tile.nameplate)
    const foot = tile.node.getComponent(UITransform)!.convertToWorldSpaceAR(new Vec3())
    assert.ok(plaque.left < foot.x && foot.x < plaque.right)
    assert.ok(plaque.top <= foot.y && foot.y - plaque.top < plaque.top - plaque.bottom)
  }
  // 同一行 p10 的伐木场有屋顶净空，采石场保留楼脚铭牌。
  const ordinary = layout('quarry', 0)
  const lumber = layout('lumber_camp', 0)
  assert.equal(lumber.tile.node.position.x, ordinary.tile.node.position.x, 'service grid x remains fixed')
  assert.equal(lumber.tile.node.position.y, ordinary.tile.node.position.y, 'service grid y remains fixed')
  assert.equal(lumber.tile.icon.position.y, ordinary.tile.icon.position.y, 'building artwork anchor remains fixed')
  assert.ok(lumber.tile.labelAnchor.position.y - ordinary.tile.labelAnchor.position.y >= 3.5,
    'lumber-camp plaque and touch area must move at least four logical units above its roof')
  const icon = worldBounds(lumber.tile.icon)
  const roof = icon.top - (icon.top - icon.bottom) * 62 / 256
  for (const node of [lumber.tile.labelAnchor, lumber.tile.nameplate]) {
    const gap = (worldBounds(node).bottom - roof) / lumber.city.stage.scale.y
    assert.ok(gap >= 3 && gap <= 6, '伐木场牌面与热区须紧贴实色屋顶 ' + gap)
  }
})

test('#2780 projects the nested build button into nameplate coordinates', () => {
  const city = setupPainter(600)
  city.card.addComponent(UITransform)
  action(city, 'DetailBuildButton').emit('touch-start')
  assert.equal(city.buildMode, true)
  assert.equal(city.selectionBar.getChildByName('SelectionBarBackground')!.active, true)
  const tile = city.gridTiles.find(candidate => candidate.plate.gridX === 0 && candidate.plate.gridY === 2)
  assert.ok(tile)
  const row = { ...city.resp.buildings[0]!, id: 'bld_partial_barracks', configId: 'barracks',
    name: '兵营', gridX: 0, gridY: 2 }
  city.resp = { ...city.resp, buildings: [row] }
  for (const candidate of city.gridTiles) candidate.labelAnchor.active = candidate === tile
  tile.labelAnchor.active = true
  tile.nameplate.active = true
  const button = action(city, 'DetailBuildButton')
  const buttonTransform = button.getComponent(UITransform)!
  const cardTransform = city.card.getComponent(UITransform)!
  const buttonCenter = cardTransform.convertToNodeSpaceAR(buttonTransform.convertToWorldSpaceAR(new Vec3(0, 0, 0)))
  const mainTile = city.gridTiles.find(candidate => candidate.plate.gridX === 3 && candidate.plate.gridY === 3)
  assert.ok(mainTile)
  const mainSize = mainTile.icon.getComponent(UITransform)!.height
  const framing = city.mainCityFraming(mainTile.plate.y, mainSize, mainTile.plate.x)
  // 备用场景与视口等宽高，0.95 总览把两个方向的焦点都夹回中心，放大沿用该焦点。
  assert.equal(framing.stageY, 0)
  const plaqueBox = (x: number, y: number, zoom: number) => {
    return {
      left: (x - 56 * (5 / 6)) * zoom,
      right: (x + 48 * (5 / 6)) * zoom,
      bottom: (y + (-16 - 15) * (5 / 6)) * zoom,
      top: (y + (-16 + 13.5) * (5 / 6)) * zoom,
    }
  }
  const selectionBarTransform = city.selectionBar.getComponent(UITransform)!
  const viewport = { left: -city.contentWidth / 2 + 4, right: city.contentWidth / 2 - 4,
    bottom: city.selectionBar.position.y + (1 - selectionBarTransform.anchorY) * selectionBarTransform.height + 4,
    top: city.contentHeight / 2 - city.safeInsets.top }
  const viewportArea = (box: ReturnType<typeof plaqueBox>) =>
    Math.max(0, Math.min(box.right, viewport.right) - Math.max(box.left, viewport.left))
    * Math.max(0, Math.min(box.top, viewport.top) - Math.max(box.bottom, viewport.bottom))
  const originalBox = plaqueBox(tile.labelAnchor.position.x, tile.labelAnchor.position.y, 0.95)
  // 建造入口在操作栏内，按当前镜头投影到铭牌中心，保证真实复现父子坐标偏移。
  button.setPosition(new Vec3(button.position.x + (originalBox.left + originalBox.right) / 2 - buttonCenter.x,
    button.position.y + (originalBox.bottom + originalBox.top) / 2 - buttonCenter.y, button.position.z))
  const bounds = (city as unknown as { buildButtonBoundsInCard(): { left: number; right: number; bottom: number; top: number } | null })
    .buildButtonBoundsInCard()
  assert.ok(bounds)
  assert.ok(originalBox.left < bounds.right && originalBox.right > bounds.left,
    'the transformed build-entry button must overlap the barracks plaque horizontally')
  assert.ok(originalBox.bottom < bounds.top && originalBox.top > bounds.bottom,
    'the transformed build-entry button must overlap the barracks plaque vertically')
  city.layoutNameplates(mainTile.plate.x, mainTile.plate.y, framing.stageY)
  assert.notDeepEqual({ x: tile.labelAnchor.position.x, y: tile.labelAnchor.position.y },
    { x: tile.plate.x, y: tile.plate.y }, 'the obscured barracks plaque must move to a clear stable slot')
  const obstacles = ['ResourcePlate','Header','Queue','ResourceToggleButton','ReturnMainCityButton',
    'CollectAllButton','TechOpenButton','SelectionBar'].flatMap(name => {
    const node = city.card.getChildByName(name), transform = node?.getComponent(UITransform)
    if (!node || !transform) return []
    return [{ name, left: node.position.x - transform.anchorX * transform.width,
      right: node.position.x + (1 - transform.anchorX) * transform.width,
      bottom: node.position.y - transform.anchorY * transform.height,
      top: node.position.y + (1 - transform.anchorY) * transform.height }]
  })
  for (const zoom of [0.95, 1.5]) {
    const finalBox = plaqueBox(tile.labelAnchor.position.x, tile.labelAnchor.position.y, zoom)
    if (viewportArea(finalBox) === 0) continue
    assert.ok(!obstacles.some(box => finalBox.left < box.right + 4 && finalBox.right > box.left - 4
        && finalBox.bottom < box.top + 4 && finalBox.top > box.bottom - 4),
      'the relocated barracks plaque must clear every sibling HUD control at zoom ' + zoom)
    assert.ok(!(finalBox.left < bounds.right + 4 && finalBox.right > bounds.left - 4
        && finalBox.bottom < bounds.top + 4 && finalBox.top > bounds.bottom - 4),
      'the relocated barracks plaque must clear the transformed nested build-entry at zoom ' + zoom)
  }
})

test('#2782 keeps the north-layout siege-workshop plaque clear of the research control', () => {
  const view = { getVisibleSize: () => ({ width: 960, height: 600 }) }
  const city = setupPainter(600, undefined, { left: 0, right: 0, top: 0, bottom: 0 }, true, view, true, true, true) as unknown as PainterCity & TerrainCity
  const positions: Array<[string, number, number]> = [
    ['main_city', 3, 3], ['wall', 0, 0], ['lumber_camp', 2, 0], ['quarry', 4, 0],
    ['farm', 0, 1], ['iron_mine', 2, 1], ['warehouse', 4, 1], ['barracks', 0, 2],
    ['stable', 2, 2], ['archery_range', 4, 2], ['siege_workshop', 0, 3],
    ['drill_ground', 2, 3], ['hospital', 4, 3], ['academy', 0, 4], ['embassy', 2, 4],
  ]
  const template = city.resp!.buildings[0]!
  const buildings = positions.map(([configId, gridX, gridY], index) => ({
    ...template, id: 'bld_north_' + index, configId,
    name: configId === 'siege_workshop' ? '攻城工坊' : configId,
    gridX, gridY, level: 1,
  }))
  city.resp = { ...city.resp!, buildings }
  city.panel = buildCityPanel(city.resp, 0, 1000)
  city.selectedId = null
  city.viewAdjusted = false
  city.render()

  const tile = city.gridTiles.find(candidate => candidate.plate.gridX === 0 && candidate.plate.gridY === 3)
  assert.ok(tile?.labelAnchor.active, 'the north-layout siege-workshop nameplate should be rendered')
  const tech = city.node.children.flatMap(parent => parent.children).find(node => node.name === 'TechOpenButton')
  assert.ok(tech)
  const cardTransform = city.card!.getComponent(UITransform)!
  const cardRect = (node: Node, localCorners: Vec3[]): { left: number; right: number; bottom: number; top: number } => {
    const transform = node.getComponent(UITransform)!
    const points = localCorners.map(point => cardTransform.convertToNodeSpaceAR(transform.convertToWorldSpaceAR(point)))
    return { left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
      bottom: Math.min(...points.map(point => point.y)), top: Math.max(...points.map(point => point.y)) }
  }
  const techTransform = tech.getComponent(UITransform)!
  const techBox = cardRect(tech, [
    new Vec3(-techTransform.anchorX * techTransform.width, -techTransform.anchorY * techTransform.height),
    new Vec3((1 - techTransform.anchorX) * techTransform.width, (1 - techTransform.anchorY) * techTransform.height),
  ])
  const scale = 5 / 6
  const plaque = cardRect(tile.labelAnchor, [
    new Vec3(-56 * scale, (-16 - 15) * scale), new Vec3(48 * scale, (-16 + 13.5) * scale),
  ])
  const overlaps = plaque.left < techBox.right && plaque.right > techBox.left
    && plaque.bottom < techBox.top && plaque.top > techBox.bottom
  assert.equal(overlaps, false, 'north siege-workshop plaque must not overlap TechOpenButton: '
    + JSON.stringify({ plaque, techBox }))
})
