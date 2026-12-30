#!/usr/bin/env bash
# B16 验收 3。AppRoot 公开面板动作缺少埋点时阻断构建，字典中尚无调用的事件仅提示。
# Node 20 与根项目锁定的 TypeScript。允许指定 AppRoot.ts、TrackEvents.ts、SocialPanelView.ts、GameBootstrap.ts 做反例。
set -euo pipefail
cd "$(dirname "$0")/.."

node - "$@" <<'JS'
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const scripts = 'client/assets/scripts'
const productionRoot = path.join(scripts, 'game/session/AppRoot.ts')
const rootFile = process.argv[2] || productionRoot
const eventsFile = process.argv[3] || path.join(scripts, 'game/track/TrackEvents.ts')

// 每条豁免都需注明原因。聊天入口目前缺少事件定义（收口清单 #200 ⑥），
// 需先补齐 数据看板需求.md §七 的字典和计数口径，避免伪造或重复上报。
const SKIP = new Set([
  "guideProgress", // GuideView 由 onTrack → trackGuideStep 统一打点，onReport 只提交进度。
  // 集结首读网络耗尽后，重选页签和重开面板共用只读补拉，只调用 refresh('rallies')。
  // 数据看板需求 §七按发起、加入、退出、取消计数，补拉名单不重复记录这些动作。
  "retryRallyList",
  "refresh", // 数据拉取而不是玩家动作（登录与首屏各拉一次）
  // GameBootstrap.update 自动更新社交倒计时，到点只读创建条件。玩家提交由 submitSocialCreate 计一次。
  "tickDisbandProtection",
  "closeTech", // 页面意图失效通知，关闭与视图销毁共用，字典没有关闭事件
  "destroyTechScene", // 场景生命周期清理，由 GameBootstrap.onDestroy 调用
  "bindPush", // 订阅装配：开机接一次，玩家没有对应的按钮
  "afterForeground", // 平台前台回调（wx.onShow），不是按钮
  "showGiftPopup", // 读一次"弹不弹"；真正的展示由 pay_popup_show 记
  "openReport", // 打开回放是读操作，战报的埋点在列表那一侧
  "dismissReport", // 返回列表、切侦察和面板停用共用，仅作废迟到的回执。实际分享由 shareReport 记录。
  "openChat",
  "selectChatChannel",
  "openConversation",
  "sendChat",
  // 只负责"把选择器弹出来"，真正发出分享的那一步在 shareReport 里打点（report_share）——
  // 两处都打会让一次分享在看板上记成两次
  "requestShare",
  // 同上：这两条只是把动作菜单弹出来，真正的动作（举报 / 拉黑）各自在 reportMessage /
  // blockPlayer / unblockPlayer 里打点
  "openChatActions",
  "manageBlocks",
  // 翻页是同一次阅读的延续：
  // 打开榜那一下已经用 rank_view 记了类型，翻页再记会把一次浏览记成多次，而看板上要答的
  // 「哪张榜有人看」已经答了；真要量"翻到第几页就没人翻了"，那是独立一格的埋点设计
  "rankNextPage",
  "rankPrevPage",
  // 面板被打开时重拉"当前页签那一份"（V04-S1）：触发者是平台回调 nav.onShow，不是玩家按钮，
  // 与上面的 refresh 同一类；"看榜/看赛季"那一下已经各自记过（rank_view / season_view），
  // 在这里再记会把一次浏览记成多次
  "reloadRankTab",
  // 任务面板切到「成就 / 首杀图鉴」页签时，按需拉那一族（服务端按族下发是为了守住
  // 响应体预算，见 收口清单 #2264）—— **这是拉数据，不是玩家动作**：
  // 触发者是页签切换（与上面的 refresh / reloadRankTab 同一类），而「看某一族」那一下
  // 若要埋点得先同步 数据看板需求.md §七 的字典表（那是一次独立的埋点批次）——
  // 为让清单变绿而发一个假事件，比少一个事件更糟。
  "refreshQuestScope",
  // 出征的准备步骤：开编成面板 / 改数量 / 取消都不是"出征意图"，
  // 真正发兵那一下在 confirmMarch 里打 march_send —— 三处都打会把一次出征记成多次
  "beginMarchCompose",
  // 野怪点选同样只打开编成；真正确认仍由 confirmMarch 唯一记录 march_send。
  "beginMonsterMarchCompose",
  // 资源点同样只准备编成；取消不发送，确认由 confirmMarch 唯一记录 action=GATHER。
  "beginResourceMarchCompose",
  // 同一条理由（V02-S1 的集结）：`beginRallyCompose` 只是把编成面板弹出来，
  // 真正"把兵压上去"那一下在 `confirmRallyJoin` 里打 `rally_join` ——
  // 两处都打会把一次加入记成两次
  "beginRallyCompose",
  "pickMarchUnit",
  // 随军武将选择与设主将只改本次草稿，派遣事件由 confirmMarch 按命令种类唯一记录。
  "toggleMarchHero",
  "setMarchPrimaryHero",
  "cancelMarchCompose",
  // 补兵开窗和取消只准备确认，不开启策略；唯一请求意图在 confirmAutoRefill 记 auto_train。
  "requestAutoRefill",
  "cancelAutoRefill",
  // 重复出征开窗和取消只准备确认；confirmRepeatMarch 真正派遣时唯一记录 march_send。
  "repeatLastMarch",
  "cancelRepeatMarch",
  // B26 S14 同一条口径：换召集层级与调那两个数都是**在编成面板里做选择**，
  // 真正"把兵压上去"那一下在 confirmAllianceRally / confirmSquadRally 里打 `rally_initiate`
  // （参数带 scope=SQUAD/ALLIANCE，层级本身已经分得开）—— 这里再打会把一次发起记成三四次
  "setComposeRallyScope",
  "adjustComposeRallyNumber",
  // 侦察那颗也是**换命令种类**（B26 S18）：真正"把侦察队发出去"那一下在 confirmScout 里打 `scout_send`
  "toggleComposeScout",
  // 军队行上「队列」（B26 S15）同一条口径：打开菜单只是把候选摆出来，
  // 真正"取消这一口训练"那一下在 cancelTrain 里打 `army_train_cancel` —— 两处都打会把一次取消记成两次
  "openArmyQueue",
  // 研究那一行的「加速」（B20）同一条口径：它只是问"用哪一张"，
  // 真正"吃掉一张推进研究"那一下在 speedUpResearch 里打 `tech_speed_up` —— 两处都打会把一张记成两张
  "requestResearchSpeedUp",
  // 加速治疗同一条口径（V12）：它只是问"用哪一张训练令"，
  // 真正"吃掉一张"那一下在 armyTreatSpeedUp 里打 `speedup_used` —— 两处都打会把一张记成两张
  "requestTreatSpeedUp",
  // 升级弹层的"开弹层"与"加减一件"：真正要量的是"喂下去"那一下（在 confirmExpPick 里打 hero_level_up），
  // 开弹层与步进都还不是意图 —— 与上面的 beginMarchCompose / pickMarchUnit 同一条理由
  "openExpPick",
  "bumpExpPick",
  "cancelExpPick", // 取消 = 关掉弹层、什么都没发生，没有可上报的东西
  // 觉醒弹层同一条口径：意图是"用掉这块石"那一下（confirmAwakenPick 里打 hero_awaken），
  // 开弹层 / 换一块石 / 取消都不是意图
  "openAwakenPick",
  "pickAwakenItem",
  "cancelAwakenPick",
  // 技能弹层同一条口径：意图是"用掉这本书"（confirmSkillPick 里打 hero_skill_up）
  "openSkillPick",
  "pickSkillItem",
  "cancelSkillPick",
  // 合成弹层同一条口径：意图是"花掉这一档碎片换一名武将"（confirmComposePick 里打 hero_compose）。
  // 开弹层只是去看还有谁可合成，换选中是同一意图的中间态，取消=什么都没发生
  "openComposePick",
  "pickComposeHero",
  "cancelComposePick",
  // 抽卡面板同一条口径：意图是"花掉这一档资源/道具换一批武将"（drawGacha 里打 gacha_draw）。
  // 开面板是去看有什么池，换选中是同一意图的中间态（都不花钱、都不改存档）
  "openGacha",
  "selectGachaPool",
  // 概率公示是一次读（B06 §6 的合规屏），不是玩家意图；要量"有没有人看公示"是独立的埋点设计
  "openGachaProbability",
  // 公示关闭还用于换号、切池和离页清理，与记录关闭同口径，不能计成新的抽卡意图。
  "closeGachaProbability",
  // 抽取记录与公示是同一种动作：都是招募面板打开的**一次读**（B15 §三 合规屏，不花钱、不改存档）。
  // 与上面那条同口径 —— 要量"多少玩家核对了自己的记录"是独立的埋点批次，不是在这里补一条
  "openGachaHistory",
  // 登录切换、离页、销毁和手动关闭共用的记录清理。抽卡意图由 drawGacha 单独上报。
  "closeGachaHistory",
  // 翻页不是意图：本仓对翻页的既有口径见 `rank_view`（"打开了一张榜单；翻页不单独上报"）。
  // 每翻一页记一条只会让"打开过记录页"的次数被自己的翻页冲垮
  "turnGachaHistoryPage",
  // 编队编辑器同一条口径：意图是"把这一队提交上去"（saveLineup 里打 hero_lineup_save）。
  // 开编辑器是去看现在怎么排的，点槽位与换选中都是同一次编辑的中间态（什么都没改到存档）
  "openLineupEdit",
  "pickLineupSlot",
  "chooseLineupHero",
  "clearLineupSlot",
  "cancelLineupEdit",
  // 拉权限与创建政策是一次读（进社交页时顺带），不是玩家意图；按钮灰不灰的结论由这份数据决定
  "loadSocialGates",
  // 同上：两份发现型列表（可申请联盟 / 可加入小队）也是"打开社交页"这一动作带出来的读，
  // 玩家意图落在 joinSquad / applyToAlliance 那一枪上。把读也记一条，漏斗第一格就会虚高
  "loadSocialDiscovery",
  // 在出征与发起集结之间来回切是一次选择，不是那一次提交：意图记在 rally_initiate 上，
  // 把切换也记进漏斗会让"看了又放弃"的人被算成发起过
  "toggleComposeRally",
  // 调集结人数/准备时长同样是"还在试数"：真正花代价的是确认键那一下（rally_initiate
  // 已经把最终的 members 与 prepareMinutes 带上了），把每一下加减都记进漏斗会把它冲垮
  "adjustRallyParams",
  // 政策读口是打开编成时的后台补拉，玩家没有做任何动作；它失败也不改变任何意图
  "loadRallyPolicy",
  // 打开创建表单与打字与取消都不是那一次提交：埋点只在 social_create 上记"真的建了一个组织"，
  // 把开合也记进去会让漏斗第一格永远比最后一格大，看不出卡在哪
  "openSocialCreate",
  "typeSocialCreate",
  "cancelSocialCreate",
  // 退出/解散的第一下只是把那一行改成"确认…"，一个字节都没发出去；真发出去那一枪另有 social_leave / social_disband
  "requestExit",
  // 转让同样：第一下只改字，真发那一枪记在 social_transfer 上
  "requestTransfer",
  // 国家面板（V13-S1）是一次读（`GET /nation` + 国库 + 国家榜候选），不是玩家意图 ——
  // 与上面 `openGachaProbability` / `openGachaHistory` / `reloadRankTab` 同一条口径。
  // 真正的意图在建国/入籍/退国/解散/支出那五颗键上（各打一条）；把"打开"也记进去
  // 会让漏斗第一格比最后一格大，看不出卡在"没人点开"还是"点开了没成"
  "openNation",
  // 要一份可收款成员名单同样是一次读，而且**只在玩家点了「发给成员」之后才发**。
  // 名单本身没有可上报的意图，支出那一枪才记在 treasury_spend 上
  "requestNationPayees",
  // 国家面板的四个页签（V13-S2）同样是一次读：切到「科技」才发 `/nation/tech`，
  // 切到「外交」才补一次国家榜（候选目标国）。与 `openNation` / `reloadRankTab` 同一口径 ——
  // 真正的意图在研究、改关系、任命那三枪上（各打一条）
  "selectNationTab",
  // 聊天往前翻（V15 真分页）与榜的翻页同一条口径：翻页是同一次阅读的延续，
  // 打开频道那一下已经由 `chat` 家族的读取记过，翻页再记会把一次浏览记成多次。
  // **注意"往前翻到底会发一次请求"不改变这条**：那是把同一段阅读补齐，不是新的意图
  "turnChatPage",
])

function fail(message) {
  console.error('[check-track-coverage] 失败：' + message)
  process.exit(1)
}

function parse(file, text = fs.readFileSync(file, 'utf8')) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const error = source.parseDiagnostics[0]
  if (error) {
    const { line } = source.getLineAndCharacterOfPosition(error.start)
    fail(file + ':' + (line + 1) + ' ' + ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  }
  return source
}

function readEvents() {
  // 旧版三态反例使用 TrackEvents，生产字典使用 TRACK_EVENTS。
  const declarations = parse(eventsFile).statements.filter(ts.isVariableStatement)
    .flatMap(statement => statement.declarationList.declarations)
  const dict = declarations.find(d => ['TRACK_EVENTS', 'TrackEvents'].includes(d.name.text))
  const value = dict?.initializer && ts.skipOuterExpressions(dict.initializer)
  if (!value || !ts.isObjectLiteralExpression(value) || !value.properties.length) {
    fail(eventsFile + ' 未找到非空事件字典')
  }
  return value.properties.map(property => {
    if (!ts.isPropertyAssignment(property) || !property.name.text || !ts.isStringLiteral(property.initializer)) {
      fail(eventsFile + ' 事件字典应使用明确的键和字符串事件名')
    }
    return [property.name.text, property.initializer.text]
  })
}

function isAction(member) {
  if (!ts.isMethodDeclaration(member) || !member.body || ts.isPrivateIdentifier(member.name)) return false
  const excluded = ts.ModifierFlags.Private | ts.ModifierFlags.Protected | ts.ModifierFlags.Static
  if (ts.getCombinedModifierFlags(member) & excluded) return false
  if (!member.name.text) fail('AppRoot 公开方法使用了无法核对的计算属性名')
  return !SKIP.has(member.name.text)
}

function isTrackCall(node) {
  return ts.isCallExpression(node) && node.arguments.length > 0
    && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'track'
}

// 礼包和月卡把发点委托给支付流程，回调内通过 this.tracker?.track(name, params) 转发。
function tracksAction(node) {
  if (isTrackCall(node)) {
    const receiver = node.expression.expression
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) return true
    if (ts.isPropertyAccessExpression(receiver) && receiver.expression.kind === ts.SyntaxKind.ThisKeyword
      && receiver.name.text === 'tracker') return true
  }
  return ts.forEachChild(node, tracksAction)
}

const root = parse(rootFile)
const app = root.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AppRoot')
if (!app) fail(rootFile + ' 未找到 AppRoot 类')
const methods = app.members.filter(isAction)
if (!methods.length) fail('AppRoot 未识别到可检查的公开面板动作')
const { checkRallies, checkCleanup } = require('./scripts/lib/track-delegation')
const names = readEvents()
const all = methods.map(method => method.name.text)
const delegates = new Set(['quitRally', 'cancelRally'])
const production = path.resolve(rootFile) === path.resolve(productionRoot)
const panel = path.join(scripts, 'scene/SocialPanelView.ts')
const bootstrap = path.join(scripts, 'scene/GameBootstrap.ts')
const rallies = production || all.some(name => delegates.has(name)) || app.members.some(m => m.name?.text === 'leaveRally')
const social = production || all.includes('cancelSocialConfirmation')
let cleanup
if (rallies || social) {
  const view = parse(process.argv[4] || panel)
  const bindings = parse(process.argv[5] || bootstrap)
  if (rallies) checkRallies(app, all, names, view, bindings, fail)
  if (social) cleanup = checkCleanup(root, view, bindings, fail)
}
const checked = methods.filter(m => !(cleanup && m.name.text === 'cancelSocialConfirmation'))
const actions = checked.map(m => m.name.text)
const missing = checked.filter(m => !delegates.has(m.name.text) && !tracksAction(m.body)).map(m => m.name.text)
if (cleanup) console.log('[check-track-coverage] 已核社交确认清理，未计作独立按钮。')

// 字典只按 track 的第一个参数精确匹配。启动、流失与支付点击在 AppRoot 以外。
const emitted = new Set()
function collectEventArgument(argument) {
  const event = ts.skipOuterExpressions(argument)
  if (ts.isConditionalExpression(event)) {
    // 退出和解散共用同一次调用，两条结果都是事件，条件本身不计。
    collectEventArgument(event.whenTrue)
    collectEventArgument(event.whenFalse)
  } else if (ts.isPropertyAccessExpression(event) && ts.isIdentifier(event.expression)
      && event.expression.text === 'TRACK_EVENTS') {
    emitted.add(event.name.text)
  }
}

function collectEvents(node) {
  if (isTrackCall(node)) collectEventArgument(node.arguments[0])
  ts.forEachChild(node, collectEvents)
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'generated' && entry.name !== 'test') walk(file)
    } else if (entry.name.endsWith('.ts') && file !== productionRoot) {
      const text = fs.readFileSync(file, 'utf8')
      if (cleanup && file !== panel && file !== bootstrap && /onCancelConfirmation|cancelSocialConfirmation/.test(text)
          && cleanup(parse(file, text))) fail(file + ' 新增社交撤销入口，显式按钮没有事件定义')
      if (text.includes('TRACK_EVENTS')) collectEvents(parse(file, text))
    }
  }
}
collectEvents(root)
walk(scripts)

console.log('[check-track-coverage] UI 动作清单（AppRoot 公开动作）：' + actions.length + ' 个')
console.log('   ' + actions.join(', '))
const unemitted = names.filter(([key]) => !emitted.has(key))
if (unemitted.length) {
  console.log('[check-track-coverage] 字典里尚无调用点的事件：')
  for (const [, name] of unemitted) console.log('   - ' + name)
}
if (missing.length) {
  console.error('   请核对埋点调用与 数据看板需求.md §七，新增豁免须在 SKIP 中写明理由。')
  fail(missing.length + ' 个面板动作没有埋点：' + missing.join(', '))
}
console.log('[check-track-coverage] ' + actions.length + ' 个面板动作全部有事件，覆盖率卡口通过。')
JS
