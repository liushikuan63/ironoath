import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from 'playwright'
import { clickNodeViaCocos, resolveCocosClickPoint } from './lib/cocos-click.mjs'
import { localHttpLoopbackOrigin } from './lib/capital-ui-origin.mjs'
import { capitalUiRequestViolation, capitalUiWebSocketAllowed, forwardCapitalUiRoute } from './lib/capital-ui-request-policy.mjs'

const BACKEND = localHttpLoopbackOrigin(process.env.BACKEND_ORIGIN)
const PORT = Number(process.env.CAPITAL_UI_PORT ?? 18824)
const RAW_PREVIEW = process.env.CAPITAL_UI_ORIGIN
const EXISTING_PREVIEW = RAW_PREVIEW ? localHttpLoopbackOrigin(RAW_PREVIEW) : undefined
const OUT = process.env.CAPITAL_UI_OUT ?? path.join('tmp', 'nation-capital-ui', randomUUID())
const NEGCTL = process.env.CAPITAL_UI_NEGCTL ?? ''
if (!BACKEND || (RAW_PREVIEW && !EXISTING_PREVIEW) || !['', 'skip-migrate'].includes(NEGCTL)) {
  console.error('[capital-ui] 仅允许显式指定自有回环 HTTP origin；负控只接受 skip-migrate')
  process.exit(2)
}
mkdirSync(OUT, { recursive: true })
if (readdirSync(OUT).length !== 0) {
  console.error('[capital-ui] 输出目录必须为空，请为本轮选择新的 CAPITAL_UI_OUT')
  process.exit(2)
}
const JOURNAL = path.join(OUT, 'http-journal.jsonl')
writeFileSync(JOURNAL, '', { flag: 'wx' })
let journalSequence = 0
const digest = value => value == null ? null : createHash('sha256').update(value).digest('hex')
const journal = event => {
  const sequence = ++journalSequence
  appendFileSync(JOURNAL, JSON.stringify({ sequence, ...event }) + '\n')
  return sequence
}
let journalError = null
let passed = 0, failed = 0
const failures = []
const check = (name, actual, expected) => {
  if (isDeepStrictEqual(actual, expected)) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.error(`FAIL ${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
  }
}
const requestId = () => randomUUID()
async function call(method, route, body, player) {
  const headers = { 'content-type': 'application/json' }
  if (player) {
    headers['X-Player-Id'] = player.playerId
    if (player.authToken) headers.authorization = `Bearer ${player.authToken}`
  }
  const requestSequence = journal({ type: 'request-intent', transport: 'node-fetch', origin: BACKEND,
    method, path: route, requestId: body?.requestId ?? null,
    bodySha256: digest(body === undefined ? null : JSON.stringify(body)) })
  requestSequences.add(requestSequence)
  const mutation = method !== 'GET' && method !== 'HEAD'
  if (mutation && fixture) {
    fixture.intents.push({ requestSequence, path: route, requestId: body?.requestId ?? null, level: body?.level })
    saveFixture()
  }
  try {
    const response = await fetch(BACKEND + route, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000), redirect: 'error',
    })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch { json = null }
    journal({ type: 'response', requestSequence, status: response.status, bodySha256: digest(text),
      businessCode: Number.isInteger(json?.code) ? json.code : null })
    settledSequences.add(requestSequence)
    if (mutation && (response.status !== 200 || !Number.isInteger(json?.code))) unknownWriteSequences.add(requestSequence)
    return { status: response.status, json, requestSequence, mutation }
  } catch (error) {
    journal({ type: 'transport-error', requestSequence, name: error?.name ?? 'Error',
      code: error?.cause?.code ?? null })
    settledSequences.add(requestSequence)
    if (mutation) unknownWriteSequences.add(requestSequence)
    throw error
  }
}
function setupData(result, label, valid = data => data !== null && typeof data === 'object') {
  if (result.status !== 200 || result.json?.code !== 0) {
    const code = result.json?.code
    if ([10013, 10014].includes(code)) {
      throw new Error(`[PREREQ] ${label}未满足服务端等级或金币门槛：${code}`)
    }
    throw new Error(`${label}: HTTP ${result.status}, code=${code}`)
  }
  if (!valid(result.json.data)) {
    if (result.mutation) unknownWriteSequences.add(result.requestSequence)
    throw new Error(`${label}: 成功回执缺少可核对数据`)
  }
  return result.json.data
}
function panelTexts() {
  const panel = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
    ?.getChildByName('nation')
  if (!panel?.activeInHierarchy) return []
  return panel.getComponentsInChildren('cc.Label')
    .filter(label => label.node.activeInHierarchy && label.string).map(label => label.string)
}
function activeNode(name, within = 'nation') {
  const root = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
    ?.getChildByName(within)
  const find = node => {
    if (!node?.activeInHierarchy) return null
    if (node.name === name) return node
    for (const child of node.children) { const hit = find(child); if (hit) return hit }
    return null
  }
  return find(root)
}

let preview, browser, page, fixture, negativeControlReceipt, caughtExitCode = null
const requestSequences = new Set(), settledSequences = new Set(), unknownWriteSequences = new Set()
const browserRequestSequences = new Map(), browserJournalTasks = new Set()
const browserFailedRequests = [], expectedBrowserFailures = [], observedExpectedBrowserFailures = []
const unexpectedBrowserFailures = [], suppressedTelemetryRequests = [], observedSuppressedTelemetryFailures = []
const blockedBrowserRequests = new WeakSet(), browserReadRequests = new WeakSet(), suppressedTelemetry = new WeakSet()
const browserPostReadResponses = []
const unexpectedOrigins = [], unexpectedBrowserMutations = [], unexpectedWebSockets = [], unexpectedRedirects = []
const browserLoginPlayerIds = []
function saveFixture() {
  try {
    const { player, ...publicFixture } = fixture
    writeFileSync(path.join(OUT, 'fixture.json'), JSON.stringify({ ...publicFixture,
      playerId: player?.playerId ?? null, retainedPlayer: Boolean(player) }, null, 2) + '\n')
  } catch (error) {
    if (!fixture.cleaning) throw error
    journalError ??= error.message
  }
}
function reconcileWrite(route, evidence, level) {
  for (const intent of fixture.intents) {
    if (intent.path !== route || (level !== undefined && intent.level !== level)) continue
    if (unknownWriteSequences.delete(intent.requestSequence)) {
      journal({ type: 'write-reconciled', requestSequence: intent.requestSequence, evidence })
    }
  }
}
async function fundAlliance(player) {
  let policy = setupData(await call('GET', '/social/createPolicy', undefined, player), '创建政策').alliance
  let gold = player.resources?.[policy?.costResource]?.current
  if (!Number.isSafeInteger(gold) || !Number.isSafeInteger(policy?.costGold)) {
    throw new Error('创建政策缺少可核对的金币与消耗')
  }
  if (gold < policy.costGold) {
    const rewards = setupData(await call('GET', '/level-reward/list', undefined, player), '等级奖励列表')
    for (const row of rewards.rows.filter(row => row.claimable).sort((a, b) => a.level - b.level)) {
      if (gold >= policy.costGold) break
      if (!row.rewards.some(item => item.type === 'RESOURCE' && item.id === policy.costResource && item.count > 0)) continue
      const claimed = setupData(await call('POST', '/level-reward/claim', {
        requestId: requestId(), level: row.level,
      }, player), '领取已达等级奖励', data => data?.level === row.level && Array.isArray(data.rewards))
      gold += claimed.rewards.filter(item => item.type === 'RESOURCE' && item.id === policy.costResource)
        .reduce((sum, item) => sum + item.count, 0)
      fixture.claimedLevels.push(row.level)
      saveFixture()
    }
    policy = setupData(await call('GET', '/social/createPolicy', undefined, player), '领奖后创建政策').alliance
  }
  if (!policy.canCreate || gold < policy.costGold) throw new Error(`[PREREQ] 建盟前置未满足：${policy.reason}`)
}
async function cleanupFixture() {
  if (!fixture) return
  fixture.cleaning = true
  if (!fixture.player) {
    fixture.cleanup = unknownWriteSequences.size ? 'unknown-player-write' : 'no-known-player'
    saveFixture()
    return
  }
  const player = fixture.player
  const summary = async () => setupData(await call('GET', '/social/summary', undefined, player), '清理核对社交归属')
  const ownAlliance = alliance => alliance && alliance.name === fixture.allianceName
    && alliance.leaderId === player.playerId && alliance.memberCount === 1
    && (!fixture.allianceId || alliance.id === fixture.allianceId)
  let social = await summary()
  if (social.alliance && !ownAlliance(social.alliance)) throw new Error('本轮联盟归属发生变化，不执行解散')
  const nation = await call('GET', '/nation', undefined, player)
  if (nation.status === 200 && nation.json?.code === 0) {
    const current = setupData(nation, '清理核对国家').nation
    if (!fixture.intents.some(intent => intent.path === '/nation/found') || !ownAlliance(social.alliance)
      || current?.kingId !== player.playerId || current.name !== fixture.nationName || current.allianceCount !== 1
      || (fixture.nationId && current.nationId !== fixture.nationId)) {
      throw new Error('本轮国家归属发生变化，不执行解散')
    }
    fixture.nationId = current.nationId
    reconcileWrite('/nation/found', 'owned-nation-readback')
    try {
      const disbanded = setupData(await call('POST', '/nation/disband', { requestId: requestId() }, player), '清理本轮临时国家')
      if (disbanded.nationId !== fixture.nationId) throw new Error('解散回执国家不符')
    } catch (error) {
      console.error(`国家清理回执待只读核对: ${error.message}`)
    }
    const absent = await call('GET', '/nation', undefined, player)
    if (absent.status !== 200 || absent.json?.code !== 13000) throw new Error('清理后国家仍存在或结果未知')
    reconcileWrite('/nation/disband', 'owned-nation-absent-after-disband')
    check('清理后本轮国家不再占名额', [absent.status, absent.json.code], [200, 13000])
  } else if (nation.status !== 200 || nation.json?.code !== 13000) {
    throw new Error('无法确定国家归属，不执行解散')
  }
  social = await summary()
  if (social.nationId) throw new Error('清理后仍有国家归属，不解散联盟')
  if (social.alliance) {
    if (!ownAlliance(social.alliance) || !fixture.intents.some(intent => intent.path === '/alliance/create')) {
      throw new Error('本轮联盟归属发生变化，不执行解散')
    }
    fixture.allianceId = social.alliance.id
    reconcileWrite('/alliance/create', 'owned-alliance-readback')
    try {
      setupData(await call('POST', '/alliance/disband', { requestId: requestId() }, player), '清理本轮临时联盟')
    } catch (error) {
      console.error(`联盟清理回执待只读核对: ${error.message}`)
    }
    social = await summary()
  }
  if (social.alliance || social.nationId) throw new Error('清理后联盟或国家仍存在')
  reconcileWrite('/alliance/disband', 'owned-alliance-absent-after-disband')
  const uncertainClaims = fixture.intents.filter(intent => intent.path === '/level-reward/claim'
    && unknownWriteSequences.has(intent.requestSequence))
  if (uncertainClaims.length) {
    const list = setupData(await call('GET', '/level-reward/list', undefined, player), '领奖只读对账')
    for (const intent of uncertainClaims) {
      if (list.rows.some(row => row.level === intent.level && row.claimed)) {
        reconcileWrite('/level-reward/claim', 'owned-level-reward-claimed', intent.level)
      }
    }
  }
  fixture.cleanup = 'owned-nation-and-alliance-absent'
  saveFixture()
  check('本轮临时联盟与国家均无归属残留', [social.alliance, social.nationId], [null, null])
}
const flushBrowserJournal = async () => {
  while (browserJournalTasks.size) await Promise.all([...browserJournalTasks])
}
try {
  const tag = randomUUID().slice(0, 8)
  const deviceId = `capital-ui-${tag}`
  fixture = { backend: BACKEND, deviceId, allianceName: `迁都验收盟${tag}`, nationName: `迁都验收国${tag}`,
    stage: 'planned', intents: [], claimedLevels: [], cleanup: 'pending' }
  saveFixture()
  const player = setupData(await call('POST', '/player/init', {
    requestId: requestId(), deviceId, nickName: '迁都界面验收', avatarId: 1, clientTime: Date.now(),
  }), '建号', data => typeof data?.playerId === 'string' && data.playerId.length > 0)
  fixture.player = player
  fixture.stage = 'player-created'
  saveFixture()
  await fundAlliance(player)
  const alliance = setupData(await call('POST', '/alliance/create', {
    requestId: requestId(), name: fixture.allianceName, tag: `M${tag.slice(0, 4)}`,
  }, player), '建盟', data => typeof data?.alliance?.id === 'string')
  fixture.allianceId = alliance.alliance.id
  fixture.stage = 'alliance-created'
  saveFixture()
  const founded = setupData(await call('POST', '/nation/found', {
    requestId: requestId(), name: fixture.nationName, capitalX: 144, capitalY: 82,
  }, player), '建国', data => typeof data?.nation?.nationId === 'string')
  const nationName = fixture.nationName
  fixture.nationId = founded.nation.nationId
  fixture.stage = 'nation-founded'
  saveFixture()
  const authoritative = async () => setupData(await call('GET', '/nation', undefined, player), '国家回读')
  const coord = view => [view.nation.capitalX, view.nation.capitalY]
  const original = coord(await authoritative())
  if (!EXISTING_PREVIEW) {
    const { startPreviewServer } = await import('./lib/preview-server.mjs')
    preview = await startPreviewServer({ root: 'client/build/web-mobile', backend: BACKEND, port: PORT })
  }
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
  await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), deviceId)
  const pageErrors = [], writes = [], responses = []
  const previewOrigin = new URL(EXISTING_PREVIEW ?? preview.origin).origin
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    const allowed = capitalUiWebSocketAllowed(socket.url(), { backend: BACKEND, playerId: player.playerId })
    journal({ type: 'websocket-route', origin: url.origin, path: url.pathname, allowed })
    if (!allowed) {
      unexpectedWebSockets.push({ origin: url.origin, path: url.pathname })
      socket.close({ code: 1008, reason: 'Unexpected backend or player' })
      return
    }
    socket.connectToServer()
  })
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    let body
    try { body = request.postDataJSON() } catch {}
    const violation = capitalUiRequestViolation({ origin: url.origin, method: request.method(), path: url.pathname,
      search: url.search, body, headers: request.headers() },
    { backend: BACKEND, preview: previewOrigin, deviceId, playerId: player.playerId })
    if (violation === 'origin') unexpectedOrigins.push(url.origin)
    if (violation === 'mutation') unexpectedBrowserMutations.push({ method: request.method(), path: url.pathname })
    if (violation) {
      blockedBrowserRequests.add(request)
      if (violation === 'telemetry') {
        suppressedTelemetry.add(request)
        suppressedTelemetryRequests.push({ method: request.method(), path: url.pathname })
      }
      journal({ type: 'request-blocked', transport: 'browser', requestSequence: browserRequestSequences.get(request),
        reason: violation, forwarded: false })
      await route.abort('blockedbyclient')
      return
    }
    const read = request.method() === 'GET' || ['/ops/app/version', '/alliance/sync'].includes(url.pathname)
    if (read) browserReadRequests.add(request)
    journal({ type: 'request-forwarded', transport: 'browser', requestSequence: browserRequestSequences.get(request),
      effect: read ? 'read' : 'write' })
    const redirectStatus = await forwardCapitalUiRoute(route)
    if (redirectStatus !== null) {
      unexpectedRedirects.push({ method: request.method(), path: url.pathname, status: redirectStatus })
      journal({ type: 'redirect-denied', method: request.method(), path: url.pathname, status: redirectStatus })
    }
  })
  page = await context.newPage()
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('request', request => {
    try {
      const url = new URL(request.url())
      const sequence = journal({ type: 'request-intent', transport: 'browser', origin: url.origin,
        method: request.method(), path: url.pathname, bodySha256: digest(request.postDataBuffer()) })
      requestSequences.add(sequence)
      browserRequestSequences.set(request, sequence)
      if (url.pathname === '/nation/capital/migrate' && request.method() === 'POST') writes.push(request.postDataJSON())
      if (url.pathname === '/nation' && request.method() === 'GET') nationReads += 1
    } catch (error) {
      journalError ??= error?.message ?? String(error)
    }
  })
  page.on('response', response => {
    const request = response.request()
    const requestSequence = browserRequestSequences.get(request)
    const route = new URL(response.url()).pathname
    const task = response.body().then(body => {
      let json = null
      try { json = JSON.parse(body.toString('utf8')) } catch {}
      journal({ type: 'response', transport: 'browser', requestSequence, status: response.status(),
        bodySha256: digest(body), businessCode: Number.isInteger(json?.code) ? json.code : null })
      settledSequences.add(requestSequence)
      if (request.method() === 'POST' && browserReadRequests.has(request)) {
        browserPostReadResponses.push({ path: route, status: response.status(), businessCode: json?.code ?? null })
      }
      if (!['GET', 'HEAD'].includes(request.method()) && !browserReadRequests.has(request)
        && (response.status() !== 200 || !Number.isInteger(json?.code)
          || (json.code === 0 && (!json.data || typeof json.data !== 'object')))) {
        unknownWriteSequences.add(requestSequence)
      }
      if (route === '/player/init') {
        browserLoginPlayerIds.push(json?.data?.playerId ?? null)
        if (json?.data?.playerId !== player.playerId) unknownWriteSequences.add(requestSequence)
      }
      if (route === '/nation/capital/migrate') responses.push({ status: response.status(), body: json })
    }).catch(error => {
      journalError ??= error?.message ?? String(error)
    }).finally(() => browserJournalTasks.delete(task))
    browserJournalTasks.add(task)
  })
  page.on('requestfailed', request => {
    const requestSequence = browserRequestSequences.get(request)
    try {
      const url = new URL(request.url())
      const failure = { method: request.method(), path: url.pathname }
      browserFailedRequests.push(failure)
      const expected = expectedBrowserFailures.some(item => item.method === failure.method && item.path === failure.path)
      if (expected) observedExpectedBrowserFailures.push(failure)
      else if (suppressedTelemetry.has(request)) observedSuppressedTelemetryFailures.push(failure)
      else {
        unexpectedBrowserFailures.push(failure)
        if (!blockedBrowserRequests.has(request) && !browserReadRequests.has(request)
          && !['GET', 'HEAD'].includes(request.method())) unknownWriteSequences.add(requestSequence)
      }
      journal({ type: 'request-failed', transport: 'browser', requestSequence,
        method: request.method(), path: url.pathname, blockedBeforeForward: blockedBrowserRequests.has(request) })
      settledSequences.add(requestSequence)
    } catch (error) {
      journalError ??= error?.message ?? String(error)
    }
  })
  let nationReads = 0
  const rendered = async () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const click = async (name, within = 'nation') => {
    await rendered()
    const uuid = await page.evaluate(({ name, within, source }) => {
      const find = new Function(`return (${source})`)()
      return find(name, within)?.uuid
    }, { name, within, source: activeNode.toString() })
    if (!uuid) throw new Error(`当前面板没有可见节点 ${name}`)
    const result = await clickNodeViaCocos(page, { uuid, within })
    if (!result.clicked) throw new Error(`真实点击未命中 ${name}: ${result.reason}`)
  }
  const fill = async (name, value) => {
    await click(name)
    const input = page.locator('input:visible, textarea:visible').last()
    await input.waitFor({ state: 'visible' })
    await input.fill(value)
    await input.press('Tab')
    const actual = await page.evaluate(({ name, source }) => {
      const find = new Function(`return (${source})`)()
      return find(name)?.getComponent('cc.EditBox')?.string
    }, { name, source: activeNode.toString() })
    check(`${name} 真输入回显`, actual, value)
  }
  const waitText = async text => page.waitForFunction(({ text, source }) => {
    const read = new Function(`return (${source})`)()
    return read().some(value => value.includes(text))
  }, { text, source: panelTexts.toString() }, { timeout: 20000 })
  const shot = async name => {
    await rendered()
    const file = path.join(OUT, name)
    await page.screenshot({ path: file })
    console.log(`SCREENSHOT ${file}`)
  }
  await page.goto(`${EXISTING_PREVIEW ?? preview.origin}/index.html?panel=social`, { waitUntil: 'load' })
  preview?.assertRewritten()
  await page.waitForFunction(() => window.cc?.director?.getScene()?.getChildByName('Canvas')
    ?.getChildByName('Game')?.getChildByName('social')?.activeInHierarchy, null, { timeout: 60000 })
  await click('Tab_alliance', 'social')
  await page.waitForFunction(() => {
    const panel = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')
      ?.getChildByName('social')
    return panel?.getComponentsInChildren('cc.Label').some(label =>
      label.node.activeInHierarchy && label.string === '国家')
  }, null, { timeout: 30000 })
  await page.waitForLoadState('networkidle')
  await rendered()
  await shot('00-nation-entry.png')
  const opened = await page.evaluate(({ source }) => {
    const panel = cc.director.getScene().getChildByName('Canvas').getChildByName('Game').getChildByName('social')
    const labels = panel.getComponentsInChildren('cc.Label').filter(label =>
      label.node.activeInHierarchy && label.node.name === 'Caption' && label.string === '国家'
      && /^ActionButton\d*$/.test(label.node.parent?.name ?? ''))
    if (labels.length !== 1) return { verified: false, reason: `国家入口数量=${labels.length}` }
    const node = labels[0].node.parent
    const resolve = new Function(`return (${source})`)()
    return { ...resolve({ uuid: node.uuid, within: 'social' }), uuid: node.uuid, caption: labels[0].string }
  }, { source: resolveCocosClickPoint.toString() })
  if (opened.verified !== true) throw new Error(`国家入口点击坐标不可信: ${opened.reason}`)
  await page.mouse.click(opened.x, opened.y)
  console.log(`NAVIGATION ${JSON.stringify({ uuid: opened.uuid, caption: opened.caption, node: opened.node,
    x: opened.x, y: opened.y, nationReads })}`)
  await waitText(nationName)
  await click('Tab_CAPITAL')
  await waitText(`当前都城：${original[0]}, ${original[1]}`)
  check('国家名称来自本次真实账号', (await page.evaluate(panelTexts)).join(' ').includes(nationName), true)
  await shot('01-capital-before.png')

  await fill('MigrationXInput', '145')
  await fill('MigrationYInput', '83')
  await rendered()
  const fields = await page.evaluate(({ source }) => {
    const find = new Function(`return (${source})`)()
    return ['MigrationXInput', 'MigrationYInput'].map(name => {
      const node = find(name)
      const label = node?.getComponent('cc.EditBox')?.textLabel
      const field = node?.getComponent('cc.UITransform')?.getBoundingBoxToWorld()
      const text = label?.getComponent('cc.UITransform')?.getBoundingBoxToWorld()
      return { name, field, text, fontSize: label?.fontSize, lineHeight: label?.lineHeight,
        verticalAlign: label?.verticalAlign, anchor: label?.getComponent('cc.UITransform')?.anchorPoint }
    })
  }, { source: activeNode.toString() })
  console.log(`GEOMETRY ${JSON.stringify(fields)}`)
  for (const { name, field, text } of fields) {
    const inside = field && text && text.x >= field.x - 0.5 && text.y >= field.y - 0.5
      && text.x + text.width <= field.x + field.width + 0.5
      && text.y + text.height <= field.y + field.height + 0.5
    check(`${name} 文字留在输入框内`, Boolean(inside), true)
    if (!inside) console.error(`GEOMETRY ${name}: ${JSON.stringify({ field, text })}`)
  }
  await click('MigrateCapitalButton')
  await waitText('再次确认迁都')
  check('第一次点击不写入', writes.length, 0)
  check('第一次点击服务端都城不变', coord(await authoritative()), original)
  await shot('02-capital-confirm.png')
  await fill('MigrationYInput', '84')
  check('改坐标撤销确认', (await page.evaluate(panelTexts)).includes('再次确认迁都'), false)
  await click('MigrateCapitalButton')
  await waitText('再次确认迁都')
  check('改坐标后第一次点击仍不写入', writes.length, 0)
  const readsBefore = nationReads
  if (NEGCTL === 'skip-migrate') {
    check('负控未发送迁都请求', writes.length, 0)
    check('负控未收到迁都响应', responses.length, 0)
    check('负控保留服务端原都城', coord(await authoritative()), original)
    check('负控面板仍显示原都城', (await page.evaluate(panelTexts))
      .includes(`当前都城：${original[0]}, ${original[1]}`), true)
    check('负控保持二次确认状态', (await page.evaluate(panelTexts)).includes('再次确认迁都'), true)
    check('负控无页面脚本错误', pageErrors, [])
    negativeControlReceipt = { writes: writes.length, responses: responses.length,
      coordinate: coord(await authoritative()), originalCoordinate: original, targetCoordinate: [145, 84] }
    await shot('03-capital-not-migrated-negative.png')
    check('负控预期首红：迁都未提交', negativeControlReceipt.coordinate, negativeControlReceipt.targetCoordinate)
  } else {
    await click('MigrateCapitalButton')
    await waitText('迁都已完成')
    check('确认只发一个迁都请求', writes.length, 1)
    check('只提交最后确认坐标', writes.at(-1) && [writes.at(-1).x, writes.at(-1).y], [145, 84])
    check('成功后追加权威国家读取', nationReads > readsBefore, true)
    check('迁都真实写入', coord(await authoritative()), [145, 84])
    check('真实坐标显示在面板', (await page.evaluate(panelTexts)).includes('当前都城：145, 84'), true)
    await shot('03-capital-migrated.png')
  }
  if (NEGCTL !== 'skip-migrate') {
    await fill('MigrationXInput', '-1')
    await click('MigrateCapitalButton')
    await waitText('再次确认迁都')
    const rejection = page.waitForResponse(response => new URL(response.url()).pathname === '/nation/capital/migrate')
    await click('MigrateCapitalButton')
    const rejected = await rejection
    check('非法坐标仍由服务端裁决 HTTP', rejected.status(), 200)
    check('非法坐标精确业务码', (await rejected.json()).code, 6009)
    await rendered()
    check('业务拒绝不更改真实都城', coord(await authoritative()), [145, 84])
    await shot('04-capital-rejected.png')

    await fill('MigrationXInput', '146')
    await fill('MigrationYInput', '85')
    let lost = false
    await page.route('**/nation/capital/migrate', async route => {
      const request = route.request()
      const requestUrl = new URL(request.url())
      const violation = capitalUiRequestViolation({ origin: requestUrl.origin, method: request.method(),
        path: requestUrl.pathname, search: requestUrl.search }, { backend: BACKEND, preview: previewOrigin })
      if (violation === 'origin') unexpectedOrigins.push(requestUrl.origin)
      if (violation === 'mutation') unexpectedBrowserMutations.push({ method: request.method(), path: requestUrl.pathname })
      if (violation) {
        await route.abort('blockedbyclient')
        return
      }
      if (request.method() !== 'POST') {
        await route.fallback()
        return
      }
      const routeFetchSequence = journal({ type: 'request-intent', transport: 'route-fetch', origin: requestUrl.origin,
        method: request.method(), path: requestUrl.pathname,
        bodySha256: digest(request.postDataBuffer()) })
      requestSequences.add(routeFetchSequence)
      let response, responseBody
      try {
        response = await route.fetch({ maxRedirects: 0 })
        responseBody = await response.body()
      } catch (error) {
        journal({ type: 'transport-error', transport: 'route-fetch', requestSequence: routeFetchSequence,
          name: error?.name ?? 'Error', code: error?.cause?.code ?? null })
        settledSequences.add(routeFetchSequence)
        unknownWriteSequences.add(routeFetchSequence)
        throw error
      }
      let body = null
      try { body = JSON.parse(responseBody.toString('utf8')) } catch {}
      journal({ type: 'response', transport: 'route-fetch', requestSequence: routeFetchSequence,
        status: response.status(), bodySha256: digest(responseBody),
        businessCode: Number.isInteger(body?.code) ? body.code : null })
      settledSequences.add(routeFetchSequence)
      if (response.status() >= 300 && response.status() < 400) {
        unknownWriteSequences.add(routeFetchSequence)
        await route.abort('failed')
        return
      }
      if (!lost && body?.code === 0) {
        lost = true
        expectedBrowserFailures.push({ method: request.method(), path: new URL(request.url()).pathname })
        await route.abort('failed')
      } else {
        await route.fulfill({ response })
      }
    })
    const recoveryStart = writes.length, recoveryReads = nationReads
    await click('MigrateCapitalButton')
    await waitText('再次确认迁都')
    await click('MigrateCapitalButton')
    await waitText('迁都结果未确认，已刷新国家状态')
    await flushBrowserJournal()
    const retries = writes.slice(recoveryStart)
    check('首写生效后确实丢失回执', lost, true)
    check('重试同一个幂等键', new Set(retries.map(write => write.requestId)).size, 1)
    check('丢回执走了同键重试', retries.length >= 2, true)
    check('同键请求恰好两次', retries.length, 2)
    check('迁都写入没有未知回执', unknownWriteSequences.size, 0)
    check('没有丢回执与埋点阻断之外的浏览器请求失败', unexpectedBrowserFailures, [])
    check('预期浏览器失败与注入请求一致', observedExpectedBrowserFailures, expectedBrowserFailures)
    check('重试收到精确重复码', responses.some(response => response.status === 200 && response.body?.code === 1002), true)
    check('未知结果追加只读核实', nationReads > recoveryReads, true)
    check('未知结果回读真实都城', coord(await authoritative()), [146, 85])
    const finalText = (await page.evaluate(panelTexts)).join(' ')
    check('未知结果仍显示真实坐标', finalText.includes('当前都城：146, 85'), true)
    check('未知提示不泄露内部键', /requestId=|nation_|req-/.test(finalText), false)
    await shot('05-capital-recovered.png')
    await page.unroute('**/nation/capital/migrate')
    await page.setViewportSize({ width: 375, height: 812 })
    await rendered()
    const narrowNotice = page.getByText('窗口太窄，画面会小到看不清', { exact: true })
    await narrowNotice.waitFor({ state: 'visible' })
    check('窄屏显示真实横屏保护提示', await narrowNotice.isVisible(), true)
    check('窄屏提供全屏入口', await page.getByRole('button', { name: '进入全屏', exact: true }).isVisible(), true)
    await shot('06-capital-narrow.png')
    await page.setViewportSize({ width: 1280, height: 720 })
    await narrowNotice.waitFor({ state: 'hidden' })
    await rendered()
    check('恢复横屏后保护层自动关闭', await narrowNotice.isVisible(), false)
    await click('Tab_CAPITAL')
    check('恢复横屏后迁都页保留真实坐标', (await page.evaluate(panelTexts)).includes('当前都城：146, 85'), true)
    await shot('07-capital-restored.png')
    check('无页面脚本错误', pageErrors, [])
  }
  check('不存在的路由为负向对照', (await call('GET', '/__verify_nation_capital_missing__', undefined, player)).status, 404)
} catch (error) {
  console.error(error.stack ?? error.message)
  if (page) await page.screenshot({ path: path.join(OUT, 'failed.png') }).catch(() => {})
  process.exitCode = String(error.message).startsWith('[PREREQ]') ? 2 : 1
  caughtExitCode = process.exitCode
} finally {
  try {
    await browser?.close()
    if (fixture) fixture.browserClosed = true
  } catch (error) {
    failed += 1
    console.error(`FAIL 浏览器关闭: ${error.message}`)
  }
  await flushBrowserJournal()
  try {
    await cleanupFixture()
  } catch (error) {
    failed += 1
    if (fixture) fixture.cleanup = 'failed-or-unknown'
    console.error(`FAIL 本轮临时归属清理: ${error.message}`)
  }
  try {
    await preview?.close()
  } catch (error) {
    failed += 1
    console.error(`FAIL 量具自有预览关闭: ${error.message}`)
  }
  if (fixture) {
    fixture.unknownWriteSequences = [...unknownWriteSequences]
    fixture.browserPostReadResponses = browserPostReadResponses
    fixture.suppressedTelemetryRequests = suppressedTelemetryRequests.length
    fixture.observedSuppressedTelemetryFailures = observedSuppressedTelemetryFailures.length
    saveFixture()
  }
}
await flushBrowserJournal()
check('所有HTTP请求均有可核对终态', [...requestSequences].filter(sequence => !settledSequences.has(sequence)).length, 0)
check('不存在未知写入回执', unknownWriteSequences.size, 0)
check('浏览器请求失败均为注入丢回执或首跳前阻断埋点', unexpectedBrowserFailures, [])
check('全部埋点请求确实被首跳前阻断', observedSuppressedTelemetryFailures, suppressedTelemetryRequests)
check('浏览器失败总数与两类已知失败配对', browserFailedRequests.length,
  observedExpectedBrowserFailures.length + observedSuppressedTelemetryFailures.length)
for (const route of ['/ops/app/version', '/alliance/sync']) {
  const responses = browserPostReadResponses.filter(response => response.path === route)
  check(`${route}真实只读回执均成功`, responses.length > 0
    && responses.every(response => response.status === 200 && response.businessCode === 0), true)
}
check('所有注入丢回执均被浏览器观察到', observedExpectedBrowserFailures, expectedBrowserFailures)
check('浏览器写请求仅命中迁都与本轮登录白名单', unexpectedBrowserMutations, [])
check('所有浏览器HTTP重定向均被禁止', unexpectedRedirects, [])
check('浏览器登录仅复用本轮账号', browserLoginPlayerIds, fixture?.player ? [fixture.player.playerId] : [])
check('WebSocket只连接本轮后端与账号', unexpectedWebSockets, [])
check('未访问非允许来源', unexpectedOrigins.length, 0)
check('请求日志无写入错误', journalError, null)
console.log(`[capital-ui] ${passed} 通过 / ${failed} 失败`)
if (NEGCTL === 'skip-migrate') {
  const verified = caughtExitCode === null && negativeControlReceipt?.writes === 0 && negativeControlReceipt?.responses === 0
    && isDeepStrictEqual(negativeControlReceipt.coordinate, negativeControlReceipt.originalCoordinate)
    && !isDeepStrictEqual(negativeControlReceipt.coordinate, negativeControlReceipt.targetCoordinate)
    && failed === 1 && failures[0] === '负控预期首红：迁都未提交'
  console.log(`CAPITAL_UI_NEGATIVE_RESULT ${JSON.stringify({ verified, writes: negativeControlReceipt?.writes ?? null,
    responses: negativeControlReceipt?.responses ?? null, failures })}`)
  process.exitCode = verified ? 1 : 2
} else {
  process.exitCode = caughtExitCode ?? (failed ? 1 : 0)
}
