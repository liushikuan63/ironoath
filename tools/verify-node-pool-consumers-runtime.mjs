/**
 * 六池真实产物 A/B；本脚本不会启动/接管后端、重建产物或准备业务数据。
 * 必填 BACKEND_ORIGIN、NODE_POOL_CONSUMERS_OWNER、NODE_POOL_CONSUMERS_SESSION_ID。
 * 可选同前缀 ROOT/OUT/PORT/CYCLES(默认6，至少3)/WARMUP_CYCLES(默认2，至少1)。
 * DEVICE_ID 可显式复用主线在同一普通城1、1×、memory 自有新UID实例准备的设备；不输出原设备/UID/token。
 * 无显式设备时创建新测试设备；缺英雄/背包/任务/活动行或真实关卡分页即 not-verified，不写业务补齐。
 * 只点击真实导航/生产页签/已发现的本地分页；不 mock 读写/时间、不 emit、不调用 attach/render。
 * 0=六池判据全过；1=运行/比较/清理失败；2=前提不足。账号不删除。截图不是自动像素比较。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startPreviewServer } from './lib/preview-server.mjs'
import { clickNodeViaCocos } from './lib/cocos-click.mjs'
import { hideGuideOverlay } from './lib/guide-overlay.mjs'
import { redactEvidence } from './lib/runtime-evidence-redaction.mjs'
import { CONSUMERS, SHARED_PANELS, CONSUMER_RUNS, canonical, validateNodePoolABOwner, consumerOptions, classifyConsumerRequest,
  stableConsumerApi, normalizeConsumerSnapshot, nodePoolConsumersPage, assessNodePoolConsumers, consumerRunOutcome } from './lib/node-pool-consumers.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha = (value) => createHash('sha256').update(value).digest('hex')
const need = (ok, text) => { if (!ok) throw new Error(`not-verified: ${text}`) }
const interaction = (ok, text) => { if (!ok) throw new Error(text) }
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))
const secrets = new Set()
const safe = (value) => {
  const replace = (item) => {
    if (typeof item === 'string') { for (const secret of secrets) item = item.split(secret).join('<redacted>'); return item }
    if (Array.isArray(item)) return item.map(replace)
    if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, v]) => [key, replace(v)]))
    return item
  }
  return redactEvidence(replace(value))
}
function treeManifest(root) {
  const files = []
  const visit = (dir) => {
    need(!lstatSync(dir).isSymbolicLink(), '冻结输入不接受符号链接')
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      need(!lstatSync(full).isSymbolicLink(), '冻结输入不接受符号链接')
      if (entry.isDirectory()) visit(full)
      else { const bytes = readFileSync(full); files.push({ file: path.relative(root, full).split(path.sep).join('/'), bytes: bytes.length, sha256: sha(bytes) }) }
    }
  }
  visit(root)
  return { sha256: sha(canonical(files)), files }
}
function ownerInputs(owner, ownerFile) {
  const jarSha256 = sha(readFileSync(owner.jar))
  need(jarSha256 === owner.jarSha256, 'owner JAR SHA256 不符')
  const names = readdirSync(owner.configDir).filter((name) => name.endsWith('.json')).sort()
  need(canonical(names) === canonical(Object.keys(owner.configHashes).sort()), 'owner 配置 JSON 清单不完整')
  for (const name of names) need(sha(readFileSync(path.join(owner.configDir, name))) === owner.configHashes[name], `owner 配置 SHA 不符: ${name}`)
  return { ownerSha256: sha(readFileSync(ownerFile)), jarSha256, configHashes: owner.configHashes }
}
const frameBoundary = (page) => page.evaluate(() => new Promise((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
const relevant = (panel, pathname) => ({ bag: /^\/(bag|resource)\//, hero: /^\/hero\//,
  quest: /^\/(quest|activity)\//, stage: /^\/(stage\/|stamina$)/,
  social: /^\/(social|squad|alliance|chat|rally)\// })[panel].test(pathname)
const seal = (raw, activityClock) => {
  const snapshot = normalizeConsumerSnapshot(raw, activityClock)
  snapshot.inputHash = sha(canonical(snapshot.models))
  delete snapshot.models; delete snapshot.source
  return snapshot
}

let preview, browser, out, inputs, capture, options, owner, outputReady = false, preflightComplete = false
const report = { schema: 'ironoath-node-pool-consumers-v1', startedAt: new Date().toISOString(), arms: [],
  claims: { heapGcBenefit: false, fpsBenefit: false, scope: '六个生产行池的构造/复用因果证据，不是全局 Node 分配或内存收益' },
  metrics: { construction: '原 factory 调用与 fresh Cocos UUID 双记账；factoryOutputNodes 仅计返回子树',
    rates: '每池、每轮按该臂真实 acquire 归一；不要求自然刷新/响应次数相同',
    visibility: '实际 activeInHierarchy 树的文字/样式/几何；presentedRows 额外与面板/祖先Mask求交' },
  limitations: ['owner/PID/文件 SHA 不独立证明 JVM 已加载参数，主线须另验实际实例归属',
    '当前源码 SHA 不证明冻结产物由当前源码构建；整份产物另做前后 SHA 校验',
    'ActivityPanel.ts:139-158 的倒计时只在 details===null 时排除 Detail 第二行；任务进度、奖励、历史首胜时刻、资源和截止时间不排除',
    'API 只排除 data 根 serverNow；/social/summary 另排除 squad.serverNow/alliance.serverNow（SocialProtocol.ts:181/271/391）；模型另排除 rallyData.source.serverNow（:1070），不递归删时间字段',
    '不导航私聊会话、不点业务行，不覆盖聊天历史 API 分页；社交仅识别生产 drawRows 的本地分页行',
    '截图供复核，不宣称自动像素比对、heap/GC/FPS 或其他池的性能收益'],
  fatal: null, browserClosed: false, previewClosed: false }
try {
  options = consumerOptions(process.env)
  if (options.device) secrets.add(options.device)
  owner = validateNodePoolABOwner({ owner: readJson(options.ownerFile), backend: options.backend, sessionId: options.sessionId })
  options.backend = new URL(options.backend).origin // 严格校验原值后才规范化；保留合法根路径末尾斜杠的归属一致性。
  need(options.port !== owner.port, '预览端口与后端冲突')
  const root = path.resolve(REPO, options.root)
  need(existsSync(path.join(root, 'index.html')), '缺真实 Cocos 最终产物 index.html')
  const runId = `node-pool-consumers-${Date.now()}-${randomUUID().slice(0, 8)}`
  out = path.resolve(REPO, options.out ?? `client/build/node-pool-consumers-verify/${runId}`)
  const relative = path.relative(root, out)
  need(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'OUT 不能位于冻结 ROOT 内')
  need(!existsSync(out) || readdirSync(out).length === 0, 'OUT 必须是新目录或空目录；不覆盖首红证据')
  const sources = ['client/assets/scripts/scene/NodePool.ts', ...[...new Set(CONSUMERS.map((s) => s.component))]
    .map((name) => `client/assets/scripts/scene/${name}.ts`), 'client/assets/scripts/scene/PanelNav.ts',
  'client/assets/scripts/game/activity/ActivityPanel.ts', 'client/assets/scripts/game/quest/QuestPanel.ts',
  'client/assets/scripts/game/ui/PanelPaging.ts', 'tools/verify-node-pool-consumers-runtime.mjs',
  'tools/lib/node-pool-consumers.mjs', 'tools/lib/node-pool-consumers.test.mjs', 'tools/lib/node-pool-ab.mjs',
  'tools/lib/cocos-click.mjs', 'tools/lib/guide-overlay.mjs', 'tools/lib/preview-server.mjs', 'tools/lib/runtime-evidence-redaction.mjs']
  capture = () => ({ artifact: treeManifest(root), backend: ownerInputs(owner, options.ownerFile),
    sources: sources.map((file) => ({ file, sha256: sha(readFileSync(path.join(REPO, file))) })) })
  inputs = capture()
  // signal 0 只读存活性，不启动/停止/接管任何已有进程。
  try { process.kill(owner.pid, 0) } catch { throw new Error('not-verified: owner PID 不存活或不可读') }
  const fingerprints = (input) => ({ artifact: input.artifact.sha256, backend: sha(canonical(input.backend)), sources: sha(canonical(input.sources)) })
  report.inputs = { before: fingerprints(inputs), after: null }
  Object.assign(report, { root, backend: options.backend, owner, artifact: inputs.artifact, sources: inputs.sources,
    workload: { cycles: options.cycles, warmupCycles: options.warmupCycles, viewport: { width: 1280, height: 720 },
      preparation: '同 device/UID；一次真实页签/分页预拉 circuit 后立 baseline，再预热和计量；不写业务准备数据' } })
  mkdirSync(out, { recursive: true }); outputReady = true; preflightComplete = true
  console.log(`NodePool consumers A/B；后端 ${options.backend}；证据 ${out}`)
  preview = await startPreviewServer({ root, backend: options.backend, port: options.port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  const device = options.device ?? `probe-${runId}`
  secrets.add(device); report.deviceHash = sha(device)
  const sharedSessions = new Map()
  for (const { panel, modes } of CONSUMER_RUNS) for (const mode of modes) {
    const specs = CONSUMERS.filter((item) => item.panel === panel), component = specs[0].component
    const arm = { panel, mode, startup: [], navigation: [], warmups: [], cycles: [], apiInputs: [], loginResponses: 0,
      pageErrors: [], apiErrors: [], foreignRequests: [], businessWrites: [], failure: null, cleanup: null, contextClosed: false }
    report.arms.push(arm)
    const reused = mode === 'disabled' ? sharedSessions.get(panel) : null
    const session = reused ?? { id: sha(randomUUID()), responses: new Set(), inflight: new Set(), api: new Map(), activityStarts: new WeakMap(), measuring: false }
    session.arm = arm
    arm.contextId = session.id
    let context = session.context, page = session.page, installed = false, keepSession = false
    const { responses, inflight, api, activityStarts } = session
    const args = { panel, component, specs }
    try {
      if (!reused) {
        context = await browser.newContext({ viewport: report.workload.viewport })
        await context.addInitScript((id) => localStorage.setItem('ironoath.deviceId', id), device)
        const allowed = new Set([options.backend, preview.origin])
        await context.route('**/*', async (route) => {
          const request = route.request(), url = new URL(request.url())
          if (!['http:', 'https:'].includes(url.protocol)) return route.continue()
          if (!allowed.has(url.origin)) {
            session.arm.foreignRequests.push({ origin: url.origin, path: url.pathname }); return route.abort('blockedbyclient')
          }
          if (url.origin === options.backend && classifyConsumerRequest(request.method(), url.pathname, session.measuring) === 'blocked') {
            session.arm.businessWrites.push({ method: request.method(), path: url.pathname }); return route.abort('blockedbyclient')
          }
          return route.continue()
        })
        await context.routeWebSocket('**/*', (socket) => {
          const url = new URL(socket.url())
          if (url.origin !== options.backend.replace(/^http:/, 'ws:')) {
            session.arm.foreignRequests.push({ origin: url.origin, path: url.pathname }); socket.close({ code: 1008, reason: 'unowned origin' }); return
          }
          socket.connectToServer() // 只透传本实例，不伪造数据或时钟。
        })
        page = await context.newPage()
        session.context = context; session.page = page
        page.on('pageerror', (error) => session.arm.pageErrors.push(error.message))
        page.on('console', (message) => { if (message.type() === 'error') session.arm.pageErrors.push(message.text()) })
        page.on('request', (request) => {
          const url = new URL(request.url())
          if (url.origin === options.backend) {
            inflight.add(request)
            if (url.pathname === '/activity/list') activityStarts.set(request, Date.now())
          }
        })
        page.on('requestfinished', (request) => inflight.delete(request))
        page.on('requestfailed', (request) => {
          inflight.delete(request)
          if (new URL(request.url()).origin === options.backend) session.arm.apiErrors.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText })
        })
        page.on('response', (response) => {
          const observedArm = session.arm
          const task = (async () => {
            const url = new URL(response.url()), request = response.request()
            if (url.origin !== options.backend || request.method() === 'OPTIONS') return
            let body
            try { body = await response.json() } catch { observedArm.apiErrors.push({ path: url.pathname, status: response.status(), error: 'non-JSON' }); return }
            const remember = (item) => {
              if (!item || typeof item !== 'object') return
              for (const [key, value] of Object.entries(item)) {
                if (typeof value === 'string' && /token|password|secret/i.test(key) && value.length >= 6) secrets.add(value)
                else if (value && typeof value === 'object') remember(value)
              }
            }
            remember(body)
            if (response.status() !== 200 || body.code !== 0) { observedArm.apiErrors.push({ path: url.pathname, status: response.status(), code: body.code }); return }
            if (url.pathname === '/activity/list') session.activityClock = { data: body.data,
              requestedAtMs: activityStarts.get(request), receivedAtMs: Date.now() }
            if (url.pathname === '/player/init') {
              const uid = body.data?.playerId
              need(typeof uid === 'string' && uid.length > 0, '真实 /player/init 缺 UID')
              secrets.add(uid); observedArm.uidHash = sha(uid); observedArm.loginResponses++
            }
            if (relevant(panel, url.pathname)) {
              const key = sha(canonical({ path: url.pathname, method: request.method(), query: [...url.searchParams].sort(), body: request.postData() }))
              if (!api.has(key)) api.set(key, { key, path: url.pathname, method: request.method(), hashes: new Set(), count: 0 })
              const entry = api.get(key); entry.hashes.add(sha(canonical(stableConsumerApi(body.data, url.pathname)))); entry.count++
            }
          })().catch((error) => observedArm.apiErrors.push({ error: error.message }))
          responses.add(task); task.finally(() => responses.delete(task))
        })
      }
      const drain = async () => {
        const deadline = Date.now() + 25_000
        while (inflight.size > 0 || responses.size > 0) {
          need(Date.now() < deadline, '真实 API 未收敛；不冻结/伪造响应')
          if (responses.size) await Promise.all([...responses])
          else await page.waitForTimeout(20)
        }
      }
      const settle = async () => { await frameBoundary(page); await drain(); await frameBoundary(page); await drain() }
      const snapshot = async () => {
        await settle()
        const value = seal(await page.evaluate(nodePoolConsumersPage, { ...args, op: 'sample' }), session.activityClock)
        if (arm.discovery) need(canonical(value.tabs.map((t) => t.key)) === canonical(arm.discovery.tabs)
          && canonical(value.bagTypes) === canonical(arm.discovery.bagTypes), '真实页签/类别集合漂移')
        return value
      }
      const point = (click) => ({ x: click.x, y: click.y, reason: click.reason })
      const preparePointer = async () => {
        await settle()
        await hideGuideOverlay(page, 0)
        await settle()
        const input = await page.evaluate(nodePoolConsumersPage, { op: 'diagnostics' })
        interaction(!input.activeLayers.some((layer) => /(?:^|\/)Guide(?:\/|$)/.test(layer.path)), '新手引导仍激活，拒绝真实 pointer')
      }
      if (!reused) {
      arm.loginSource = 'network'; arm.navigationSource = 'pointer'
      await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url())
          return url.origin === options.backend && url.pathname === '/player/init' && response.request().method() === 'POST'
        }, { timeout: 60_000 }),
        page.goto(`${preview.origin}/`, { waitUntil: 'load', timeout: 60_000 }),
      ])
      await page.waitForFunction(() => !!window.cc?.director?.getScene(), null, { timeout: 60_000 })
      await page.evaluate(nodePoolConsumersPage, { op: 'observeInput' })
      await hideGuideOverlay(page, 0)
      await settle()
      need(arm.loginResponses > 0, '未观察到真实登录回执')
      for (let attempt = 0; ; attempt++) {
        await preparePointer()
        const modals = await page.evaluate(nodePoolConsumersPage, { op: 'startup' })
        if (modals.length === 0) break
        interaction(attempt < 4, '启动模态连续出现，未完成真实关闭')
        const modal = modals.at(-1)
        interaction(modal.close?.uuid, '启动模态缺少唯一可见关闭按钮')
        const close = await clickNodeViaCocos(page, { uuid: modal.close.uuid, within: modal.name })
        interaction(close.clicked && close.verified, '启动模态关闭 pointer 未命中')
        await settle()
        const after = await page.evaluate(nodePoolConsumersPage, { op: 'startup' })
        const closed = !after.some((item) => item.uuid === modal.uuid)
        arm.startup.push({ modal: modal.name, clicked: close.clicked, verified: close.verified, closed, point: point(close) })
        interaction(closed, '真实 pointer 后启动模态仍激活')
        await hideGuideOverlay(page, 0); await settle()
      }
      const navState = () => page.evaluate(nodePoolConsumersPage, { op: 'navigation', panel })
      await preparePointer()
      let nav = await navState()
      if (!nav.target) {
        interaction(nav.more?.uuid, '真实更多导航不存在')
        const click = await clickNodeViaCocos(page, { uuid: nav.more.uuid })
        interaction(click.clicked && click.verified, '更多导航 pointer 未命中')
        await settle(); nav = await navState()
        arm.navigation.push({ node: click.node, clicked: click.clicked, verified: click.verified, point: point(click), afterVerified: nav.moreOpen })
        interaction(nav.moreOpen, '更多导航实际未展开')
      }
      interaction(nav.target?.uuid, '目标生产导航不存在/未激活')
      const click = await clickNodeViaCocos(page, { uuid: nav.target.uuid })
      interaction(click.clicked && click.verified, '目标导航 pointer 未命中')
      await settle(); nav = await navState()
      arm.navigation.push({ node: click.node, clicked: click.clicked, verified: click.verified, point: point(click), afterVerified: nav.current === panel && nav.active })
      interaction(nav.current === panel && nav.active, '导航后当前生产面板不符')
      await page.waitForFunction(nodePoolConsumersPage, { ...args, op: 'ready' }, { timeout: 30_000 })
      await hideGuideOverlay(page, 0); await settle()
      } else {
        interaction(page && !page.isClosed(), `同页${panel} normal 会话已关闭`)
        const nav = await page.evaluate(nodePoolConsumersPage, { op: 'navigation', panel })
        interaction(nav.current === panel && nav.active, `同页切臂前真实${panel}不再激活`)
        arm.uidHash = reused.firstArm.uidHash; arm.loginResponses = reused.firstArm.loginResponses
        arm.loginSource = 'shared-page'; arm.navigationSource = 'shared-page'
        arm.startup = structuredClone(reused.firstArm.startup); arm.navigation = structuredClone(reused.firstArm.navigation)
        arm.sharedNavigation = { current: nav.current, active: nav.active, sourceMode: 'normal' }
      }
      session.measuring = true; installed = true
      const initial = await page.evaluate(nodePoolConsumersPage, { ...args, op: 'install', mode })
      arm.panelUuid = initial.panelUuid; arm.reusedCache = initial.reusedCache
      arm.poolSourceHash = sha(canonical(initial.source))
      let current = await snapshot()
      arm.discovery = { tabs: current.tabs.map((tab) => tab.key), bagTypes: current.bagTypes }
      if (panel === 'stage') need(current.pager.next?.usable === true, '关卡只有单页或无真实 NextPageButton；分页作用域未验证')
      else need(arm.discovery.tabs.length >= 2, '缺真实页签工作负载')
      const perform = async (kind, key, actions) => {
        await preparePointer()
        current = await snapshot()
        const target = kind === 'tab' ? current.tabs.find((tab) => tab.key === key)
          : kind === 'type' ? current.subtabs.find((tab) => tab.key === key) : current.pager[kind]
        interaction(target?.uuid && target.usable !== false, '生产按钮不存在/不可用')
        const from = current.state
        const clicked = await clickNodeViaCocos(page, { uuid: target.uuid, within: panel })
        interaction(clicked.clicked && clicked.verified, '生产页签/分页 pointer 未命中')
        await page.waitForFunction(nodePoolConsumersPage, { ...args, op: 'ready' }, { timeout: 30_000 })
        current = await snapshot()
        const to = current.state
        const changed = kind === 'tab' ? from.tab !== to.tab && to.tab === target.key && to.page === 0
          : kind === 'type' ? from.subtab !== to.subtab && to.subtab === target.key && to.page === 0
            : to.page === from.page + (kind === 'next' ? 1 : -1) && from.tab === to.tab && from.subtab === to.subtab
        actions.push({ kind, key: target.key ?? null, node: clicked.node, from, to, clicked: clicked.clicked,
          verified: clicked.verified && changed, point: point(clicked), snapshot: current })
        interaction(changed, 'pointer 后没有预期生产状态变化')
      }
      const pages = async (actions) => {
        let steps = 0
        while (current.pager.next?.usable) { need(++steps <= 100, '真实分页超出100页安全边界'); await perform('next', null, actions) }
        while (current.state.page > 0) { need(++steps <= 200, '真实分页未回到起点'); await perform('prev', null, actions) }
      }
      const circuit = async (cycle) => {
        const actions = []
        if (panel === 'stage') await pages(actions)
        else {
          const home = current.state.tab
          const order = [...arm.discovery.tabs.filter((key) => key !== home), home]
          for (const key of order) {
            await perform('tab', key, actions)
            await pages(actions)
            if (panel === 'bag' && key === 'bag' && current.subtabs.length > 1) {
              const start = current.state.subtab
              for (const type of [...arm.discovery.bagTypes.filter((value) => value !== start), start]) {
                await perform('type', type, actions)
                await pages(actions)
              }
            }
          }
        }
        return { cycle, actions, snapshot: current }
      }
      // 真实预拉而不是 attach 注入：加载 scope/chat/rally 缓存后，输入比较才有同一完整边界。
      arm.priming = await circuit(0)
      arm.baseline = current
      for (let i = 1; i <= options.warmupCycles; i++) arm.warmups.push(await circuit(i))
      for (let i = 1; i <= options.cycles; i++) arm.cycles.push(await circuit(i))
      const shot = `${panel}-${mode}.png`
      await page.screenshot({ path: path.join(out, shot), fullPage: true }); arm.screenshot = shot
    } catch (error) {
      arm.failure = safe(error.message); arm.status = /not-verified:/.test(error.message) ? 'not-verified' : 'failed'
      if (page && !page.isClosed()) {
        try {
          arm.failureState = { navigation: await page.evaluate(nodePoolConsumersPage, { op: 'navigation', panel }),
            input: await page.evaluate(nodePoolConsumersPage, { op: 'diagnostics' }) }
        } catch (captureError) { arm.failureStateError = safe(captureError.message) }
        try {
          const shot = `${panel}-${mode}-failure.png`
          await page.screenshot({ path: path.join(out, shot), fullPage: true }); arm.screenshot = shot
        } catch (captureError) { arm.screenshotError = safe(captureError.message) }
      }
    } finally {
      if (page && !page.isClosed()) {
        try { arm.inputEvidence = await page.evaluate(nodePoolConsumersPage, { op: 'diagnostics' }) }
        catch (error) { arm.inputEvidenceError = safe(error.message) }
      }
      if (installed && page && !page.isClosed() && SHARED_PANELS.includes(panel) && mode === 'normal' && !arm.failure) {
        try {
          arm.restoration = await page.evaluate(nodePoolConsumersPage, { ...args, op: 'restore' })
          interaction(arm.restoration.restored === true, `同页${panel} patches 未完整恢复`)
          keepSession = true; session.firstArm = arm; sharedSessions.set(panel, session)
        } catch (error) { arm.failure = safe(error.message); arm.status = 'failed' }
      }
      if (installed && page && !page.isClosed() && !keepSession) {
        try {
          await page.evaluate(nodePoolConsumersPage, { ...args, op: 'cleanup' })
          try { await page.waitForFunction(nodePoolConsumersPage, { op: 'cleanupReady' }, { timeout: 10_000, polling: 'raf' }) }
          catch (error) { arm.cleanupWaitError = safe(error.message) }
          arm.cleanup = await page.evaluate(nodePoolConsumersPage, { op: 'confirmCleanup' })
        } catch (error) { arm.cleanup = { confirmed: false, error: safe(error.message) } }
      }
      if (page && !page.isClosed() && !keepSession) {
        try { arm.inputObserverCleanup = await page.evaluate(nodePoolConsumersPage, { op: 'stopInputObservation' }) }
        catch (error) { arm.inputObserverCleanup = { removed: false, error: safe(error.message) } }
      }
      if (context && !keepSession) { try { await context.close(); arm.contextClosed = true } catch (error) { arm.closeError = safe(error.message) } }
      if (responses.size) await Promise.all([...responses])
      arm.apiInputs = [...api.values()].map((v) => ({ ...v, hashes: [...v.hashes].sort() })).sort((a, b) => a.key.localeCompare(b.key))
      arm.apiRequestCount = arm.apiInputs.reduce((total, input) => total + input.count, 0)
      if (reused && !keepSession) {
        reused.firstArm.cleanup = structuredClone(arm.cleanup)
        reused.firstArm.inputObserverCleanup = structuredClone(arm.inputObserverCleanup ?? null)
        reused.firstArm.contextClosed = arm.contextClosed
        sharedSessions.delete(panel)
      }
    }
  }
} catch (error) {
  report.fatal = safe(error.message)
} finally {
  if (browser) { try { await browser.close(); report.browserClosed = true } catch (error) { report.browserCloseError = safe(error.message) } }
  if (preview) { try { await preview.close(); report.previewClosed = true } catch (error) { report.previewCloseError = safe(error.message) } }
  if (capture && report.inputs) {
    try {
      const after = capture()
      report.inputs.after = { artifact: after.artifact.sha256, backend: sha(canonical(after.backend)), sources: sha(canonical(after.sources)) }
    } catch (error) { report.inputError = safe(error.message) }
  }
}
const verdict = assessNodePoolConsumers(report)
report.verdict = verdict
const outcome = consumerRunOutcome(report, preflightComplete)
report.status = outcome.status
report.finishedAt = new Date().toISOString()
if (outputReady) writeFileSync(path.join(out, 'node-pool-consumers.json'), JSON.stringify(safe(report), null, 2) + '\n')
if (report.fatal) console.error(safe(report.fatal))
console.log(`NodePool consumers: ${report.status}; ${verdict.checks.filter((v) => v.pass).length}/${verdict.checks.length} rules; heap/GC/FPS 未测`)
process.exitCode = outcome.exitCode
