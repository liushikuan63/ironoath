/**
 * 职责：**整城验收** —— 真养出15类建筑，逐类确认实际正稿与标注，并验实际绘制序下主体遮挡≤20%。
 * 依赖：`client/build/web-mobile` + 一台**本轮自己的** dev 后端（`BACKEND_ORIGIN`）+ Playwright + 现有Python/Pillow。
 *
 * <p>为什么需要它：主城等级是硬门槛（`building.json` 的 `requireMainLevel` 最高到 8），而新号那点资源
 * 只够建 4 类（`verify-city-multi-types.mjs` 的射程）。于是"15 张正稿里有 10 类**从没在场景里出现过**"
 * 一直是审计里挂着的欠账（`内城界面审计` §8.5 第 4 条、§22 的"仍未做"第 1 条）。
 *
 * <p><b>资源从哪来</b>：走仓库**唯一一条"凭空给玩家发奖励"的通路** —— `POST /ops/mail/send`
 * （需 `X-Ops-Token`；它自身受运维令牌、幂等键、审计日志三道闸门约束，见 `OpsMailSendReq` 的描述），
 * 补发 `type=RESOURCE` 的附件再 `claimAll` 领出来。**不新增任何"开发期作弊"代码路径**，
 * 也不动生产逻辑；这只对**本工具自己建的测试账号**生效，且只在 dev 后端上跑得通（令牌默认值为本地开发用）。
 *
 * 可用 FULL_CITY_ROOT 指向独立 web-mobile。报告只证明当前 HTTP 响应与本次 Web 渲染。
 * 用代理或 fixture 回放时属于本地样本，真实后端、持久化与原生流程须另行验收。
 * 退出码：0 全绿；1 判据失败；2 前置不满足（产物缺失 / 后端不答 / 令牌没配）。
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { clickNodeViaCocos } from './lib/cocos-click.mjs'

const ROOT = process.env.FULL_CITY_ROOT ?? 'client/build/web-mobile'
const BACKEND = (process.env.BACKEND_ORIGIN ?? 'http://localhost:8080').replace(/\/+$/, '')
const OPS_TOKEN = process.env.ART_VERIFY_OPS_TOKEN ?? 'art-verify-local'
const PORT = Number(process.env.FULL_CITY_PORT ?? 8296)
const OUT = process.env.FULL_CITY_OUT ?? 'client/build/art-verify'
const SHOT = path.join(OUT, '14-city-full.png')
const WAIT_CAP_MS = Number(process.env.FULL_CITY_WAIT_CAP_MS ?? 180_000)
const LAYOUT = process.env.FULL_CITY_LAYOUT ?? 'default'
/** 城镇网格 6×6；主城固定中心格。 */
const GRID = 6
const MAIN_CITY = { gridX: 3, gridY: 3 }
/** 其余 14 类各给一个不冲突的落点（城墙按 city_rule_wall_edge_only 放边缘格）。 */
const DEFAULT_PLACEMENTS = {
  lumber_camp: [0, 0], quarry: [1, 0], farm: [2, 0], iron_mine: [4, 0], warehouse: [5, 0],
  barracks: [0, 1], stable: [1, 1], archery_range: [4, 1], siege_workshop: [5, 1],
  drill_ground: [0, 2], hospital: [1, 2], academy: [4, 2], embassy: [5, 2], wall: [0, 3],
}
if (!['default', 'crown'].includes(LAYOUT)) {
  console.error('[full-city][前置] FULL_CITY_LAYOUT 只能是 default 或 crown')
  process.exit(2)
}
// crown 是另外一组真实合法存档格的验收账号；不迁移旧号，不以换格替代修正显示布局。
const PLACEMENTS = LAYOUT === 'crown'
  ? { ...DEFAULT_PLACEMENTS, warehouse: [3, 1], barracks: [2, 2] } : DEFAULT_PLACEMENTS

if (!existsSync(path.resolve(process.cwd(), ROOT, 'index.html'))) {
  console.error(`[full-city][前置] 产物不存在（先跑 scripts/build-webmobile.sh）`)
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })

// 将实际纹理绑定到这份产物的原图，再由 Pillow 读取同字节的源码 PNG。
// 动态图集地址会变化，不能靠 frame.name 或打包后的纹理尺寸判定素材。
const intended = { main_city: [MAIN_CITY.gridX, MAIN_CITY.gridY], ...PLACEMENTS }
const towerSpecs = {
  GateTowerWest: { crop: [20, 37, 84, 149], left: 245.32, top: 452.75, ratio: 0.27 },
  GateTowerEast: { crop: [138, 55, 112, 161], left: 374, top: 494.75, ratio: 0.25 },
}
const MIN_ZOOM = 0.6
const near = (value, expected) => Number.isFinite(value) && Math.abs(value - expected) <= 0.001
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const referenceZoom = height => MIN_ZOOM + 0.35 * Math.max(0, Math.min(1, (height - 360) / 180))

function buildingSources() {
  const config = JSON.parse(readFileSync(path.join(ROOT, 'assets/resources/config.json'), 'utf8'))
  const sources = {}
  for (const configId of Object.keys(intended)) {
    const frameName = 'building-' + configId.replaceAll('_', '-') + '-v1'
    const resource = 'ui/generated/buildings/' + frameName
    const pngPath = 'client/assets/resources/' + resource + '.png'
    const { uuid, subMetas } = JSON.parse(readFileSync(pngPath + '.meta', 'utf8'))
    const compact = uuid.slice(0, 2) + Buffer.from(uuid.replaceAll('-', '').slice(2), 'hex').toString('base64')
    const entry = config.paths[config.uuids.indexOf(compact)]
    const native = path.join(ROOT, 'assets/resources/native', uuid.slice(0, 2), uuid + '.png')
    const bytes = readFileSync(native)
    const data = subMetas.f9941.userData
    if (entry?.[0] !== resource || config.types[entry[1]] !== 'cc.ImageAsset' || !bytes.equals(readFileSync(pngPath))
      || data.rotated !== false || data.rawWidth !== bytes.readUInt32BE(16) || data.rawHeight !== bytes.readUInt32BE(20)) {
      throw new Error(frameName + ' 的资源表、导入或原图与产物不匹配')
    }
    sources[configId] = {
      resource, frameName, pngPath, uuid, compact, sha256: createHash('sha256').update(bytes).digest('hex'),
      size: { width: data.rawWidth, height: data.rawHeight }, offset: [data.offsetX, data.offsetY],
      crop: [data.trimX, data.trimY, data.width, data.height],
    }
  }
  return sources
}
let sources
try {
  sources = buildingSources()
} catch (error) {
  console.error('[full-city][前置] 城建资源与产物核对失败：' + error.message)
  process.exit(2)
}

function cityFailures(city) {
  const issues = []
  const rows = city.buildings
  if (city.gridSize !== GRID || rows.length !== 15 || new Set(rows.map(row => row.id)).size !== 15
    || new Set(rows.map(row => row.configId)).size !== 15) issues.push('须为6×6的主城和14类附属建筑，实例与配置均须唯一')
  for (const row of rows) {
    const coords = intended[row.configId]
    if (!coords || row.gridX !== coords[0] || row.gridY !== coords[1]) {
      issues.push(row.configId + ' 存档格与 ' + LAYOUT + ' 预期不符，请另用该布局的探针账号')
    }
    if (typeof row.id !== 'string' || !row.id.trim() || !/\p{Script=Han}/u.test(row.name) || !Number.isInteger(row.level)
      || row.level < (row.configId === 'main_city' ? 8 : 1)) issues.push(row.configId + ' 实例、中文名或等级无效')
  }
  return issues
}

const deviceId = process.env.FULL_CITY_DEVICE ?? `full-city-${Date.now()}`
const post = async (url, body, headers = {}) => {
  const response = await fetch(`${BACKEND}${url}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return response.json()
}
const get = async (url, headers = {}) => {
  const response = await fetch(`${BACKEND}${url}`, { headers })
  return response.json()
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const init = await post('/player/init', {
  requestId: `full-init-${Date.now()}`, deviceId, nickName: '整城验收',
  clientTime: Date.now(), wxCode: '',
})
if (init.code !== 0) {
  console.error(`[full-city][前置] 建号失败（后端在跑吗？）：${JSON.stringify(init)}`)
  process.exit(2)
}
const playerId = init.data.playerId
const HEAD = { 'X-Player-Id': playerId }
console.log(`[full-city] 设备号=${deviceId}（想复跑同一座城时用 FULL_CITY_DEVICE=${deviceId}，可跳过养城阶段）`)
console.log(`[full-city] 后端 ${BACKEND}，布局 ${LAYOUT}，证据目录 ${OUT}`)

// ---- 资源：走运维补发（唯一那条通路），只在必要时发 ----
const cityOf = async () => {
  const resp = await get('/city/list', HEAD)
  if (resp.code !== 0) {
    console.error(`[full-city][前置] 读城建失败：${JSON.stringify(resp)}`)
    process.exit(2)
  }
  return resp.data
}
let city = await cityOf()
// 复跑旧号先识别布局。已有不同存档时在任何补发和施工之前停止。
for (const row of city.buildings) {
  const coords = intended[row.configId]
  if (!coords || row.gridX !== coords[0] || row.gridY !== coords[1]) {
    console.error('[full-city] ' + row.configId + ' 与 ' + LAYOUT + ' 存档格不符，请使用该布局的探针账号')
    process.exit(1)
  }
}
const need = { WOOD: 60_000, STONE: 60_000, IRON: 20_000, GRAIN: 10_000 }
const short = Object.entries(need)
  .filter(([type, want]) => (city.resources[type]?.current ?? 0) < want)
if (short.length > 0 && cityFailures(city).length > 0) {
  const mail = await post('/ops/mail/send', {
    requestId: `full-fund-${Date.now()}`, playerId,
    title: '整城验收用资源', text: '自动化量具建号后的补发（dev 后端限定）', actor: 'tools/verify-city-full-city',
    rewards: short.map(([type, want]) => ({
      type: 'RESOURCE', id: type, count: want, name: type,
    })),
  }, { 'X-Ops-Token': OPS_TOKEN })
  if (mail.code !== 0) {
    console.error(`[full-city][前置] 运维补发被拒（令牌没配？）：${JSON.stringify(mail)}`)
    process.exit(2)
  }
  const claim = await post('/mail/claimAll', { requestId: `full-claim-${Date.now()}` }, HEAD)
  if (claim.code !== 0) {
    console.error(`[full-city][前置] 领取补发邮件失败：${JSON.stringify(claim)}`)
    process.exit(2)
  }
  city = await cityOf()
  const after = Object.entries(need).map(([type]) => `${type}=${city.resources[type]?.current ?? 0}`)
  console.log(`[full-city] 运维补发 ${short.map(([t, w]) => `${t}:${w}`).join('、')} → ${after.join(' ')}`)
}

/**
 * 把四种资源补到接近上限。
 *
 * <p><b>为什么要"边建边补"而不是一次发够</b>：资源有仓容上限（wood/stone 2 万、iron 1 万），
 * 一次发 6 万 **只有 2 万能落袋**，其余在入库时就被截掉 —— 第一版就是这么把后续两栋建崩的
 * （`3006 资源不足 需要 WOOD 400，当前 WOOD 399`）。所以按"目标值 − 当前值"分批发、发完就领，
 * 目标值留在上限之下一点。每次补发都走同一道运维闸门（令牌 + 幂等 + 审计日志）。
 */
const topUp = async () => {
  const city = await cityOf()
  const targets = [['WOOD', 19_000], ['STONE', 19_000], ['IRON', 9_000], ['GRAIN', 25_000]]
  const rewards = targets
    .map(([type, target]) => ({ type, count: target - (city.resources[type]?.current ?? 0) }))
    .filter((entry) => entry.count > 500)
    .map((entry) => ({ type: 'RESOURCE', id: entry.type, count: entry.count, name: entry.type }))
  if (rewards.length === 0) {
    return
  }
  const mail = await post('/ops/mail/send', {
    requestId: `full-fund-${Date.now()}`, playerId,
    title: '整城验收用资源', text: '自动化量具建号后的补发（dev 后端限定）', actor: 'tools/verify-city-full-city',
    rewards,
  }, { 'X-Ops-Token': OPS_TOKEN })
  if (mail.code !== 0) {
    console.error(`[full-city][前置] 运维补发被拒（令牌没配？）：${JSON.stringify(mail)}`)
    process.exit(2)
  }
  const claim = await post('/mail/claimAll', { requestId: `full-claim-${Date.now()}` }, HEAD)
  if (claim.code !== 0) {
    console.error(`[full-city][前置] 领取补发邮件失败：${JSON.stringify(claim)}`)
    process.exit(2)
  }
  console.log(`[full-city] 补发 ${rewards.map((r) => `${r.id}:${r.count}`).join('、')}`)
}

const upgrade = async (configId, coords) => {
  const body = { requestId: `full-${configId}-${Date.now()}`, configId, ...(coords ? { gridX: coords[0], gridY: coords[1] } : {}) }
  const resp = await post('/city/upgrade', body, HEAD)
  if (resp.code !== 0) {
    return { ok: false, message: `${configId}` + (coords ? `@${coords}` : '') + ` 被拒：${resp.code} ${resp.msg} ${resp.detail ?? ''}` }
  }
  const waitMs = Math.max(0, resp.data.finishAt - resp.serverNow)
  await sleep(Math.min(waitMs + 1500, WAIT_CAP_MS))
  return { ok: true, waitMs }
}

// ---- 养城：已经有 15 栋就直接进场景验收（复跑同一座城时省掉十来分钟）----
const failures = []
const alreadyBuilt = new Set((await cityOf()).buildings.map((b) => b.configId))
const needBuild = Object.keys(PLACEMENTS).filter((configId) => !alreadyBuilt.has(configId))
if (needBuild.length === 0 && alreadyBuilt.has('main_city')
    && (await cityOf()).buildings.find((b) => b.configId === 'main_city')?.level >= 8) {
  console.log('[full-city] 这座城已经养好了（主城 ≥8 级 + 14 类齐）——跳过养城，直接验收')
} else {
  // ---- 主城升到 8 级 ----
  const city0 = await cityOf()
  const mainLevel = city0.buildings.find((b) => b.configId === 'main_city')?.level ?? 1
  for (let level = Math.max(2, mainLevel + 1); level <= 8; level++) {
    await topUp()
    const result = await upgrade('main_city')
    if (!result.ok) {
      console.error(`[full-city][前置] 主城升到 ${level} 级失败：${result.message}`)
      process.exit(2)
    }
    console.log(`[full-city] 主城 → ${level} 级（${result.waitMs}ms）`)
  }

  // ---- 缺哪类建哪类（两个队列并行：成对发起、等最慢的那个）----
  const entries = Object.entries(PLACEMENTS).filter(([configId]) => !alreadyBuilt.has(configId))
  for (let i = 0; i < entries.length; i += 2) {
    const pair = entries.slice(i, i + 2)
    await topUp()
    const results = await Promise.all(pair.map(([configId, coords]) => upgrade(configId, coords)))
    results.forEach((result, index) => {
      const [configId] = pair[index]
      if (result.ok) {
        console.log(`[full-city] 建 ${configId} @${pair[index][1]}（${result.waitMs}ms）`)
      } else {
        console.error(`[full-city][判据失败] ${result.message}`)
        failures.push(result.message)
      }
    })
    await sleep(1500)
  }
}

// 只取真实场景数据。判据在 Node 侧执行，便于用同一函数回放快照。
function readFrame() {
  const cc = window.cc
  const scene = cc.director.getScene()
  const view = scene.getComponentInChildren('CityPanelView')
  const stage = view.stage
  const grid = stage.getChildByName('CityGrid')
  const reference = stage.getChildByName('CityReferenceScene')
  const artEntry = Array.from(window.System?.entries?.() ?? [])
    .find(([key, module]) => /(?:^|\/)ArtFamilies\.ts(?:$|\?)/.test(key) && module?.FAMILY_ASSETS?.building)
  const art = artEntry?.[1]?.FAMILY_ASSETS?.building
  const cameras = scene.getComponentsInChildren('cc.Camera')
  const rect = cc.game.canvas.getBoundingClientRect()
  const dpr = window.devicePixelRatio || 1
  const geometryErrors = []
  const cameraFor = node => cameras.find(camera => camera.enabled && camera.node.activeInHierarchy
    && (camera.visibility & node.layer) !== 0)
  const visible = node => {
    if (!node?.activeInHierarchy || !cameraFor(node)) return false
    for (let ancestor = node; ancestor; ancestor = ancestor.parent) {
      if ((ancestor.getComponent('cc.UIOpacity')?.opacity ?? 255) !== 255) return false
    }
    return true
  }
  const project = node => {
    const box = node?.getComponent('cc.UITransform')
    const camera = node && cameraFor(node)
    if (!box || !camera || box.width <= 0 || box.height <= 0) return null
    // 保持源图 TL/TR/BR/BL 的次序，主堡镜像后左上角实际在屏幕右侧。
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
      const world = box.convertToWorldSpaceAR(new cc.Vec3((u - box.anchorX) * box.width, (1 - v - box.anchorY) * box.height, 0))
      const screen = camera.worldToScreen(world.clone())
      const back = camera.screenToWorld(screen.clone())
      return { x: rect.left + screen.x / dpr, y: rect.bottom - screen.y / dpr,
        roundTripDrift: Math.max(Math.abs(back.x - world.x), Math.abs(back.y - world.y)) }
    })
  }
  const spriteReady = node => {
    const sprite = node?.getComponent('cc.Sprite')
    return visible(node) && !!sprite?.enabledInHierarchy && !!sprite.spriteFrame?.texture
      && node._uiProps?.uiComp === sprite && node.layer === node.parent.layer && sprite.color.a === 255
  }
  const spriteInfo = node => {
    const sprite = node.getComponent('cc.Sprite')
    const frame = sprite?.spriteFrame
    const draw = frame?.texture
    const box = node.getComponent('cc.UITransform')
    const rect = frame?.rect
    // 3.8.7 动态图集只备份原纹理及左上角，实际子帧宽高与 offset 仍在当前帧上。
    const original = frame?.original ?? frame?._original
    const texture = original ? original._texture : draw
    if (!texture || !draw || !rect || !box) {
      geometryErrors.push(node.parent.name + '/' + node.name + ' 缺失实际纹理、子帧或投影盒')
      return { name: node.name, drawable: false }
    }
    const x = original ? original._x : rect.x
    const y = original ? original._y : rect.y
    return {
      name: node.name, drawable: spriteReady(node), actualFrameName: frame.name,
      imageId: texture.image?.uuid || texture.image?._uuid || null, textureId: texture.uuid || texture._uuid || null,
      textureSize: { width: texture.width, height: texture.height }, packed: !!original,
      atlasOffset: [rect.x - x, rect.y - y], drawSize: [draw.width, draw.height],
      trim: sprite.trim, spriteType: sprite.type, spriteAlpha: sprite.color.a, rotated: frame.rotated,
      originalSize: { width: frame.originalSize.width, height: frame.originalSize.height },
      frameRect: { x, y, width: rect.width, height: rect.height }, offset: [frame.offset.x, frame.offset.y],
      contentSize: { width: box.width, height: box.height, anchorX: box.anchorX, anchorY: box.anchorY },
      local: [node.position.x, node.position.y], screenCorners: project(node), scale: [node.scale.x, node.scale.y],
      order: [node.parent.getSiblingIndex(), node.getSiblingIndex()],
    }
  }
  const rows = view.panel.rows
  const tiles = []
  const towers = []
  const visit = node => {
    if (!node.activeInHierarchy) return
    if (/^GateTower/.test(node.name)) towers.push(node)
    if (/^Grid-\d+$/.test(node.name)) {
      const ref = view.gridTiles.find(t => t.node === node)
      if (!ref || node.parent !== grid || node.getChildByName('BuildingIcon') !== ref.icon) {
        geometryErrors.push(node.name + ' 未绑定 CityGrid 的真实格子和图标')
      } else {
        const { plate, gate, icon, labelAnchor, nameplate, nameLabel, levelLabel } = ref
        const row = rows.find(r => r.gridX === plate.gridX && r.gridY === plate.gridY)
        const source = row && art?.[row.configId]
        if (labelAnchor.name !== node.name.replace('Grid-', 'LabelAnchor-')
          || labelAnchor.parent !== grid.getChildByName('CityNameplates')
          || labelAnchor.parent.getSiblingIndex() <= node.getSiblingIndex()) {
          geometryErrors.push(node.name + ' 独立铭牌层未绑定格子或被楼体盖住')
        }
        const children = node.children.filter(n => n.activeInHierarchy && n.name.startsWith('GateTower'))
        const parts = children.map(spriteInfo)
        const image = icon.activeInHierarchy ? spriteInfo(icon) : null
        const labels = [nameLabel, levelLabel]
        const content = {
          tile: node.name, gridX: plate.gridX, gridY: plate.gridY, configId: row?.configId ?? null, id: row?.id ?? null,
          name: nameLabel.string, level: levelLabel.string, texts: [levelLabel.string, nameLabel.string].filter(Boolean),
          labelActive: [labelAnchor, nameplate, ...labels.map(l => l.node)].map(n => n.activeInHierarchy),
          labelsVisible: visible(nameplate) && nameplate.parent === labelAnchor
            && labels.every(l => visible(l.node) && l.enabledInHierarchy && l.node.parent === labelAnchor && l.color.a > 0),
          labelCorners: [nameplate, ...labels.map(l => l.node)].map(project),
          expectedFrame: source?.split('/').at(-1) ?? null, pngPath: source ? 'client/assets/resources/' + source + '.png' : null,
          iconActive: icon.activeInHierarchy, hasGate: !!gate,
          depth: plate.depth, plate: { x: plate.x, y: plate.y, depth: plate.depth },
          actualPosition: { x: node.position.x, y: node.position.y }, order: [node.getSiblingIndex(), icon.getSiblingIndex()],
          drawable: false, frameName: null,
        }
        if (gate) {
          if (gate.plot.gridX !== plate.gridX || gate.plot.gridY !== plate.gridY || gate.towers.length !== 2
            || !children.every(child => gate.towers.some(t => t.node === child && t.part.name === child.name))) {
            geometryErrors.push(node.name + ' 两塔与存档原格的实例绑定不完整')
          }
          Object.assign(content, { parts, frameName: content.expectedFrame, originalSize: parts[0]?.textureSize,
            drawable: parts.length === 2 && parts.every(p => p.drawable), order: parts[0]?.order ?? content.order })
        } else if (image) {
          const { name, ...sprite } = image
          Object.assign(content, sprite, { frameName: sprite.actualFrameName })
        }
        tiles.push(content)
      }
    }
    for (const child of node.children) visit(child)
  }
  visit(scene)
  if (!art || view.gridTiles.length !== 36 || rows.length !== 15 || view.panel.gridSize !== 6) {
    geometryErrors.push('ArtFamilies、36格和15栋生产行未齐')
  }
  if (towers.length !== 2 || towers.some(node => !view.gridTiles.some(t => t.gate?.towers.some(p => p.node === node)))) {
    geometryErrors.push('场景应仅有同一城墙实例上的两座可见门塔')
  }
  return { tiles, geometryErrors, artSource: artEntry?.[0] ?? null,
    zoom: stage.scale.x, zoomY: stage.scale.y, viewAdjusted: view.viewAdjusted,
    referenceStage: view.referenceStage && spriteReady(reference), stagePosition: [stage.position.x, stage.position.y],
    terrain: [view.terrainWidth, view.terrainHeight], sceneScale: view.sceneLayout.scale,
    content: { width: view.contentWidth, height: view.contentHeight },
    canvas: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } }
}

function visibleQuad(points, canvas, mirror = false) {
  if (points?.length !== 4 || !points.every(p => Number.isFinite(p?.roundTripDrift) && p.roundTripDrift >= 0
    && p.roundTripDrift <= 0.5 && p.x >= canvas.left - 0.5 && p.x <= canvas.left + canvas.width + 0.5
    && p.y >= canvas.top - 0.5 && p.y <= canvas.top + canvas.height + 0.5)) return false
  const [tl, tr, br, bl] = points
  return (mirror ? tl.x - tr.x : tr.x - tl.x) >= 1 && bl.y - tl.y >= 1
    && near(tl.x, bl.x) && near(tr.x, br.x) && near(tl.y, tr.y) && near(bl.y, br.y)
}

function matchesSource(sprite, source, canvas, tower, mirror) {
  if (!sprite.drawable || sprite.trim !== tower || sprite.rotated !== false || sprite.spriteType !== 0
    || sprite.spriteAlpha !== 255 || !same(sprite.scale, [mirror ? -1 : 1, 1])
    || !visibleQuad(sprite.screenCorners, canvas, mirror)) return false
  const crop = tower ? towerSpecs[sprite.name].crop : source.crop
  const rect = sprite.frameRect
  const [dx, dy] = sprite.atlasOffset
  const [width, height] = sprite.drawSize
  const size = tower ? { width: crop[2], height: crop[3] } : source.size
  return [source.uuid, source.compact].some(id => sprite.imageId === id && sprite.textureId === id + '@6c48a')
    && same(sprite.textureSize, source.size) && same(sprite.originalSize, size)
    && same([rect.x, rect.y, rect.width, rect.height], crop) && same(sprite.offset, tower ? [0, 0] : source.offset)
    && [dx, dy, width, height].every(Number.isInteger)
    && (sprite.packed ? !tower && dx >= 2 && dy >= 2 && width === 2048 && height === 2048
      : dx === 0 && dy === 0 && width === source.size.width && height === source.size.height)
    && dx + source.size.width <= width && dy + source.size.height <= height
}

function towerPlaced(sprite, snapshot) {
  const { canvas, content, sceneScale: scale, zoom, stagePosition } = snapshot
  const spec = towerSpecs[sprite.name]
  if (!spec || !sprite.contentSize) return false
  const width = spec.crop[2] * spec.ratio
  const height = spec.crop[3] * spec.ratio
  const box = sprite.contentSize
  // 独立从底图登记点和镜头复算屏幕四角，同时检查父格和塔身的变换。
  const sx = canvas.width / content.width
  const sy = canvas.height / content.height
  const left = canvas.left + canvas.width / 2 + (stagePosition[0] + (spec.left - 500) * scale * zoom) * sx
  const top = canvas.top + canvas.height / 2 - (stagePosition[1] + (312.5 - spec.top) * scale * zoom) * sy
  const right = left + width * scale * zoom * sx
  const bottom = top + height * scale * zoom * sy
  const corners = [[left, top], [right, top], [right, bottom], [left, bottom]]
  return corners.every(([x, y], index) => near(sprite.screenCorners?.[index]?.x, x) && near(sprite.screenCorners?.[index]?.y, y))
    && near(box.width, width * scale) && near(box.height, height * scale)
    && near(box.anchorX, 0.5) && near(box.anchorY, 0.5)
    && near(sprite.local[0], (spec.left + width / 2 - 321) * scale)
    && near(sprite.local[1], (495.5 - spec.top - height / 2) * scale)
}

function snapshotFailures(snapshot, built, phase) {
  const { tiles, canvas, content, terrain, stagePosition, zoom, sceneScale } = snapshot
  const issues = [...snapshot.geometryErrors]
  const initial = phase === 'initial'
  const expectedZoom = initial ? referenceZoom(content.height) : MIN_ZOOM
  const maxX = Math.max(0, (terrain[0] * expectedZoom - content.width) / 2)
  const maxY = Math.max(0, (terrain[1] * expectedZoom - content.height) / 2)
  if (!snapshot.referenceStage || snapshot.viewAdjusted !== !initial || !near(zoom, expectedZoom)
    || !near(snapshot.zoomY, zoom) || !(sceneScale > 0) || !(content.height > 0 && content.width > 0)
    || !near(sceneScale, Math.max(content.width / 1000, content.height / 625))
    || !near(terrain[0], sceneScale * 1000) || !near(terrain[1], sceneScale * 1000 * 2 / 3)
    || !(Math.abs(stagePosition[0]) <= maxX + 0.001 && Math.abs(stagePosition[1]) <= maxY + 0.001)
    || (!initial && (!near(stagePosition[0], 0) || !near(stagePosition[1], maxY)))) {
    issues.push(phase + ' 参考镜头未就绪或缩放、边界夹取不符，zoom=' + zoom + ' 预期=' + expectedZoom)
  }
  const cellCount = GRID * GRID
  if (tiles.length !== cellCount || new Set(tiles.map(t => t.tile)).size !== cellCount
    || new Set(tiles.map(t => t.order[0])).size !== cellCount || tiles.filter(t => t.drawable).length !== 15) {
    issues.push('实际绘制须为36格、15栋且格名和绘序唯一')
  }
  const main = tiles.find(t => t.configId === 'main_city')
  // 学院反例只移动节点并重排，保留存档格和原始 plate。
  const expectedOrder = tiles.map(tile => {
    const behindMain = phase === 'negative-academy' && tile.configId === 'academy' && main
    return { index: tile.gridY * GRID + tile.gridX, order: tile.order[0],
      depth: behindMain ? main.plate.depth - 1 : tile.plate.depth,
      x: behindMain ? main.plate.x : tile.plate.x }
  }).sort((a, b) => a.depth - b.depth || a.x - b.x || a.index - b.index)
  if (expectedOrder.some((cell, i) => !Number.isFinite(cell.depth) || !Number.isInteger(cell.order)
    || cell.order < 0 || (i > 0 && cell.order <= expectedOrder[i - 1].order))) {
    issues.push('36格实际绘序与落地深度、横坐标或格序不符')
  }
  for (const tile of tiles) {
    const { gridX, gridY, plate, actualPosition, configId } = tile
    const misplaced = phase === 'negative-academy' && configId === 'academy'
    const position = misplaced ? main?.plate : plate
    if (![gridX, gridY].every(n => Number.isInteger(n) && n >= 0 && n < GRID)
      || tile.tile !== 'Grid-' + (gridY * GRID + gridX) || !position
      || !near(actualPosition.x, position.x) || !near(actualPosition.y, position.y)) {
      issues.push(tile.tile + ' 格位或实际节点偏离预期落点')
    }
    const row = built.find(b => b.gridX === gridX && b.gridY === gridY)
    if (!row) {
      if (tile.id !== null || configId !== null || tile.drawable || tile.iconActive || tile.hasGate
        || tile.labelActive.some(Boolean) || tile.texts.length) issues.push(tile.tile + ' 空地出现楼体或铭牌')
      continue
    }
    const source = sources[row.configId]
    const tower = row.configId === 'wall'
    if (!source || configId !== row.configId || tile.id !== row.id || tile.name !== row.name
      || tile.level !== row.level + '级' || !tile.drawable || tile.iconActive !== !tower || tile.hasGate !== tower
      || !tile.labelsVisible || !tile.labelActive.every(Boolean) || !tile.labelCorners.every(q => visibleQuad(q, canvas))
      || tile.expectedFrame !== source.frameName || tile.frameName !== source.frameName || tile.pngPath !== source.pngPath) {
      issues.push(tile.tile + ' ' + row.configId + ' 的实例、原画、名称、等级或标签可见性与本轮API不符')
      continue
    }
    if (tower && (!near(plate.x, -179 * sceneScale) || !near(plate.y, -183 * sceneScale)
      || !near(plate.depth, 495.5) || !same(tile.originalSize, source.size) || tile.parts?.length !== 2
      || !Object.keys(towerSpecs).every(name => tile.parts.some(p => p.name === name && towerPlaced(p, snapshot))))) {
      issues.push(tile.tile + ' 真实城墙未成对投影到门口')
      continue
    }
    const sprites = tower ? tile.parts : [tile]
    if (!sprites.every(sprite => matchesSource(sprite, source, canvas, tower, configId === 'main_city'))) {
      issues.push(tile.tile + ' ' + configId + ' 源纹理、裁口、镜像或投影可见性不符')
    }
  }
  return issues
}

// ---- 场景验收 ----
const ready = await cityOf()
const built = ready.buildings
failures.push(...cityFailures(ready))
if (failures.length) {
  console.error('[full-city] 养城结果不符：' + failures.join('；'))
  process.exit(1)
}
const errors = []
async function verifyScene(preview, browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript((value) => localStorage.setItem('ironoath.deviceId', value), deviceId)
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`) })

  const url = new URL(`${preview.origin}/`)
  url.searchParams.set('panel', 'city')
  const playerRequest = page.waitForResponse(response => response.url() === BACKEND + '/player/init'
    && response.request().method() === 'POST')
  const listRequest = page.waitForResponse(response => response.url() === BACKEND + '/city/list'
    && response.request().method() === 'GET')
  const [login, list] = await Promise.all([playerRequest, listRequest, page.goto(url.toString(), { waitUntil: 'networkidle' })])
  const player = await login.json()
  const city = await list.json()
  if (login.status() !== 200 || list.status() !== 200 || player.code !== 0 || player.data.playerId !== playerId
    || city.code !== 0 || list.request().headers()['x-player-id'] !== String(playerId)
    || cityFailures(city.data).length || built.some(b => !city.data.buildings.some(row => row.id === b.id
      && row.configId === b.configId && row.name === b.name && row.level === b.level && row.status === b.status))) {
    throw new Error('Web登录、城建请求与本次探针的后端账号或15栋记录不一致')
  }
  await page.waitForFunction(() => {
    if (window.cc === undefined || window.cc.director === undefined) return false
    const scene = window.cc.director.getScene()
    if (scene === null) return false
    const nav = scene.getComponentInChildren('PanelNav')
    const view = scene.getComponentInChildren('CityPanelView')
    return nav?.currentKey === 'city' && view?.panel?.rows.length === 15 && view.gridTiles.length === 36
  }, null, { timeout: 25_000 })
  await page.waitForTimeout(2500)
  // 收掉引导层与落成贺礼弹窗（都挡城景）
  await page.evaluate((source) => {
    const re = new RegExp(source)
    const scene = window.cc.director.getScene()
    const visit = (node) => {
      const label = node.getComponent && node.getComponent('cc.Label')
      if (/Guide/i.test(node.name) || (label !== null && label !== undefined && re.test(label.string ?? ''))) {
        const view = node.getComponent('GuideView')
        if (view !== null && view !== undefined) view.enabled = false
        node.removeFromParent()
        return
      }
      for (const child of node.children) visit(child)
    }
    visit(scene)
    const popup = (() => {
      let hit = null
      const walk = (n) => { if (hit !== null) return; if (n.name === 'giftPopup') { hit = n; return } for (const c of n.children) walk(c) }
      walk(scene)
      return hit
    })()
    if (popup !== null && popup.activeInHierarchy === true) {
      const view = popup.getComponent('GiftPopupView')
      if (view !== null && view !== undefined) view.hide()
    }
    // 「自上次登录以来」那一屏（B25-S3）：本工具建了 15 栋楼、中间隔了十几分钟，
    // 首登必然弹它，而它正好盖住城景中心（第一版截图就是这么被挡的）。
    // 它是 `new Node('OfflineReport')` 建出来的宿主（OfflineReportOverlay 只是包着节点的普通类，
    // 不是 Component）——所以按**节点名**整棵摘掉；第一版按组件找、结果只摘掉了那行标题。
    const offline = (() => {
      let hit = null
      const walk = (n) => { if (hit !== null) return; if (n.name === 'OfflineReport') { hit = n; return } for (const c of n.children) walk(c) }
      walk(scene)
      return hit
    })()
    if (offline !== null) {
      offline.active = false
    }
  }, /第\s*\d+\s*\/\s*\d+\s*步|我完成了|升级主城：/.source)

  const collectFrame = () => page.evaluate(readFrame)
  await page.waitForTimeout(200)
  const frame = await collectFrame()
  await page.screenshot({ path: SHOT })
  const arts = frame.tiles.filter(tile => tile.drawable)
  console.log('[full-city] 初始参考镜头', frame.zoom, '实际建筑', arts.length, '截图', SHOT)
  for (const tile of arts) console.log('   ', tile.tile, tile.texts.join(' '), tile.frameName)
  const steps = []
  const analyze = (snapshot, phase) => {
    const input = path.join(OUT, 'city-occlusion-' + phase + '-snapshot.json')
    const output = path.join(OUT, 'city-occlusion-' + phase + '.json')
    const issues = snapshotFailures(snapshot, built, phase)
    if (existsSync(output)) unlinkSync(output)
    const metadata = { layout: LAYOUT, backend: BACKEND, deviceId, playerId, zoom: snapshot.zoom,
      artSource: snapshot.artSource, input, steps, bundleRoot: path.resolve(ROOT),
      scope: '本轮 Web 预览与配置的 HTTP 响应，后端实现和存档持久化需另证' }
    writeFileSync(input, JSON.stringify({ ...snapshot, phase, layout: LAYOUT, backend: BACKEND, deviceId, built,
      buildings: snapshot.tiles.filter(tile => tile.drawable), identityErrors: issues, metadata }, null, 2))
    const command = process.platform === 'win32' ? 'python' : 'python3'
    const result = spawnSync(command, ['-B', 'tools/lib/city-occlusion.py', input, output], {
      encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, maxBuffer: 2 * 1024 * 1024,
    })
    if (result.error || !existsSync(output)) {
      return { ok: false, errors: [...issues, command + '/Pillow主体mask量具未完成：'
        + (result.error?.message ?? result.stderr?.trim() ?? result.status)], buildings: [] }
    }
    const measured = JSON.parse(readFileSync(output, 'utf8'))
    measured.exitCode = result.status
    if (measured.buildings.length !== 15 || measured.buildings.some(row => !Number.isFinite(row.occludedRatio)
      || row.sourcePngSha256 !== sources[row.configId]?.sha256)) measured.errors.push('15栋主体遮挡数据或原图SHA不完整')
    if (result.status !== 0 && !measured.errors.length) measured.errors.push('主体mask量具退出码=' + result.status)
    measured.ok = result.status === 0 && measured.ok === true && !issues.length && !measured.errors.length
    if (!measured.ok && !measured.errors.length) measured.errors.push(...issues, '主体mask未通过')
    writeFileSync(output, JSON.stringify(measured, null, 2))
    for (const building of measured.buildings) {
      if (Number.isFinite(building.occludedRatio)) {
        console.log('[full-city][' + phase + ']', building.name, building.frameName, '主体遮挡=' + (building.occludedRatio * 100).toFixed(2) + '%')
      }
    }
    return measured
  }

  const initial = analyze(frame, 'initial')
  if (!initial.ok) failures.push(...initial.errors)
  // 实点三次，最后一步须命中同一个缩小键并保持最小倍率。
  let expected = referenceZoom(frame.content.height)
  for (let i = 0; i < 3; i++) {
    const point = await clickNodeViaCocos(page, { name: 'ZoomOutButton', within: 'city' })
    if (!point.clicked) throw new Error('缩小键第' + (i + 1) + '次相机往返/引擎命中失败：' + point.reason)
    await page.waitForTimeout(240)
    const observed = await page.evaluate(() => window.cc.director.getScene().getComponentInChildren('CityPanelView').stage.scale.x)
    expected = Math.max(MIN_ZOOM, expected - 0.3)
    steps.push({ x: point.x, y: point.y, expected, observed })
    if (!near(observed, expected)) failures.push('缩小键第' + (i + 1) + '次实测=' + observed + ' 预期=' + expected)
  }
  const overview = await collectFrame()
  await page.screenshot({ path: path.join(OUT, '14-city-full-overview.png') })
  const normalOcclusion = analyze(overview, 'overview')
  if (!normalOcclusion.ok) failures.push(...normalOcclusion.errors)

  // 同一页面把学院实际节点放到当前主堡背后。主堡会按HUD净空缩放，历史固定坐标不再保证遮挡。
  // 负控沿本轮真实主堡的位置和绘制深度，仍只改显示节点，绝不写城建API或存档。
  const negativeReady = await page.evaluate(() => {
    const scene = window.cc.director.getScene()
    const cityView = scene.getComponentInChildren('CityPanelView')
    const entry = typeof window.System?.entries === 'function' ? Array.from(window.System.entries())
      .find(([key, module]) => /(?:^|\/)CitySceneAnchors\.ts(?:$|\?)/.test(key)
        && typeof module?.scenePlatesBackToFront === 'function') : null
    const layout = entry?.[1]
    const rows = cityView?.panel?.rows ?? []
    const academyRow = rows.find(row => row.configId === 'academy')
    const academy = academyRow ? cityView.gridTiles.find(tile => tile.plate.gridX === academyRow.gridX && tile.plate.gridY === academyRow.gridY) : null
    const mainRow = rows.find(row => row.configId === 'main_city')
    const main = mainRow ? cityView.gridTiles.find(tile => tile.plate.gridX === mainRow.gridX && tile.plate.gridY === mainRow.gridY) : null
    const scale = cityView?.sceneLayout?.scale
    if (!academy || !main || !layout || !Number.isFinite(scale) || scale <= 0
      || !academy.node.parent || academy.node.parent !== main.node.parent || !Number.isFinite(main.plate.depth)) return false
    const grid = academy.node.parent
    globalThis.__fullCityOcclusionRestore = { node: academy.node, position: academy.node.position.clone(), order: [...grid.children] }
    academy.node.setPosition(main.node.position.clone())
    const ordered = layout.scenePlatesBackToFront(cityView.gridTiles.map(tile => ({ ...tile.plate,
      depth: tile === academy ? main.plate.depth - 1 : tile.plate.depth,
      x: tile === academy ? academy.node.position.x : tile.plate.x })))
    const first = Math.min(...cityView.gridTiles.map(tile => tile.node.getSiblingIndex()))
    ordered.forEach((plate, index) => cityView.gridTiles.find(tile => tile.plate.gridX === plate.gridX
      && tile.plate.gridY === plate.gridY)?.node.setSiblingIndex(first + index))
    return true
  })
  if (!negativeReady) failures.push('学院实画遮挡负控前提缺失：学院/主堡同父节点、投影模块或真实绘制序不可读')
  if (negativeReady) {
    try {
      await page.waitForTimeout(180)
      const negative = await collectFrame()
      const negativeIssues = snapshotFailures(negative, built, 'negative-academy')
      const negativeAcademy = negative.tiles.find(tile => tile.configId === 'academy')
      const negativeMain = negative.tiles.find(tile => tile.configId === 'main_city')
      if (!negativeAcademy || !negativeMain
        || JSON.stringify(negativeAcademy.actualPosition) !== JSON.stringify(negativeMain.actualPosition)
        || !(negativeAcademy.order[0] < negativeMain.order[0])) {
        negativeIssues.push('学院负控未实际处于本轮主堡同位置且绘制在主堡后方')
      }
      if (negativeIssues.length) failures.push(...negativeIssues)
      await page.screenshot({ path: path.join(OUT, '14-city-full-negative-academy.png') })
      const result = analyze(negative, 'negative-academy')
      const academy = result.buildings.find(building => building.configId === 'academy')
      if (negativeIssues.length || result.ok || result.exitCode !== 1 || result.errors.length !== 1
        || !(academy?.occludedRatio > 0.20) || academy.ok !== false
        || !academy.occluders.some(b => b.configId === 'main_city' && b.overlapRatio > 0.20)) {
        failures.push('学院真实节点/绘制序负控没有让同一主体遮挡门因学院遮挡>20%翻红')
      } else {
        console.log(`[full-city] PASS 学院真实负控被同门抓到：主体遮挡 ${(academy.occludedRatio * 100).toFixed(2)}%`)
      }
    } finally {
      await page.evaluate(() => {
        const restore = globalThis.__fullCityOcclusionRestore
        restore.node.setPosition(restore.position)
        restore.order.forEach((node, index) => node.setSiblingIndex(index))
        delete globalThis.__fullCityOcclusionRestore
      })
    }
    await page.waitForTimeout(180)
    const restored = await collectFrame()
    await page.screenshot({ path: path.join(OUT, '14-city-full-restored-overview.png') })
    const restoredResult = analyze(restored, 'restored')
    if (!restoredResult.ok) failures.push(...restoredResult.errors)
    const positions = snapshot => snapshot.tiles.map(tile => [tile.tile, tile.actualPosition, tile.order,
      tile.parts?.map(part => [part.order, part.screenCorners]) ?? tile.screenCorners])
    if (!same(positions(restored), positions(overview))) {
      failures.push('实体遮挡负控还原后实际位置/绘制序未恢复原快照')
    }
  }
}
const preview = await startPreviewServer({ root: ROOT, backend: BACKEND, port: PORT })
try {
  preview.assertRewritten()
  const browser = await chromium.launch({ headless: true })
  try {
    await verifyScene(preview, browser)
  } finally {
    await browser.close()
  }
} finally {
  await preview.close()
}
console.log(`[full-city] 页面与控制台报错 ${errors.length} 条${errors.length ? '：' + errors[0] : ''}`)
if (errors.length > 0) {
  failures.push(`页面报错 ${errors.length} 条：${errors[0]}`)
}
if (failures.length > 0) {
  console.error(`[full-city] 判据失败：${failures.join('；')}`)
  process.exit(1)
}
console.log('[full-city] Web 验收通过：36格与API 15栋对应，参考镜头、镜像主堡、双塔城墙和主体遮挡≤20%，学院节点负控红→还原绿')
