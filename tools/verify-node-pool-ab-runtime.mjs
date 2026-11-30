/**
 * 真实 Cocos 产物的生产 ArmyPanelView 行池 A/B（不是 retain 驻留负控）。
 * 必填 BACKEND_ORIGIN=http://127.0.0.1:<port>、NODE_POOL_AB_OWNER、NODE_POOL_AB_SESSION_ID。
 * NODE_POOL_AB_ROOT/OUT/PORT 支持冻结产物、独立证据目录与预览端口，兼容 ROOT/OUT/PORT。
 * 普通 1× 自有 memory 新 UID；两页同设备/UID，按生产 tabButtons 清单重复真实 pointer 点击。
 * normal 预热后构造收敛；disabled 只在测试页面销毁退还节点并删除绑定 Map，必须每轮真构造。
 * 不替换 API、不 emit/调用 render、不设产品开关、不建泄漏数组；不宣称 heap/GC 或帧率收益。
 * 0=全部判据通过，1=运行/因果/清理判据失败，2=前提不足。运行时会创建新测试 UID；不删账号。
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
import { assessNodePoolAB, canonical, nodePoolABPage, stableArmyInput, validateNodePoolABOwner } from './lib/node-pool-ab.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha = (value) => createHash('sha256').update(value).digest('hex')
class Prerequisite extends Error {}
const need = (ok, message) => { if (!ok) throw new Prerequisite(message) }
const requireInteger = (name, fallback, min, max) => {
  const value = Number(process.env[name] ?? fallback)
  need(Number.isSafeInteger(value) && value >= min && value <= max, `${name} 必须在 ${min}..${max}`)
  return value
}
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))
function treeManifest(root) {
  const files = []
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      need(!lstatSync(full).isSymbolicLink(), `冻结产物不接受符号链接：${full}`)
      if (entry.isDirectory()) visit(full)
      else {
        const bytes = readFileSync(full)
        files.push({ file: path.relative(root, full).split(path.sep).join('/'), bytes: bytes.length, sha256: sha(bytes) })
      }
    }
  }
  visit(root)
  return { sha256: sha(canonical(files)), files }
}
function ownerInputs(owner, ownerFile) {
  need(existsSync(owner.jar) && existsSync(owner.configDir), 'owner 记录的 JAR/配置目录不存在')
  const jarSha256 = sha(readFileSync(owner.jar))
  need(jarSha256 === owner.jarSha256, 'owner JAR 当前 SHA256 不符')
  const files = readdirSync(owner.configDir).filter((name) => name.endsWith('.json')).sort()
  const expected = Object.keys(owner.configHashes).sort()
  need(canonical(files) === canonical(expected), '配置 JSON 文件集合与 owner 不符（不接受不完整清单）')
  for (const name of files) need(sha(readFileSync(path.join(owner.configDir, name))) === owner.configHashes[name], `配置 SHA256 不符：${name}`)
  return { ownerFileSha256: sha(readFileSync(ownerFile)), jarSha256,
    configManifestSha256: sha(canonical(owner.configHashes)), configCount: files.length }
}
const frameBoundary = (page) => page.evaluate(() => new Promise((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))

let preview
let browser
let out
let outputReady = false
let exitCode = 1
const report = { schema: 'ironoath-node-pool-ab-v1', startedAt: new Date().toISOString(), arms: [],
  claims: { constructionReuse: 'pending', heapGcBenefit: false, fpsBenefit: false,
    scope: '生产 ArmyPanelView 行池；真实 pointer 筛选；按 acquire 归一化构造计数；不代表地图/整机内存收益' },
  metrics: { constructedRows: '原生产 factory 真调用，须返回未见过 UUID 的真实 Cocos UnitRow；与 createdCount 独立对账',
    factoryOutputNodes: '仅累计 factory 返回子树节点数，不是全局 cc.Node 构造器或分配器计数' },
  limitations: ['owner JSON、PID 存活及文件哈希不是 JVM 已加载配置的独立证明；实例归属由主线程另验',
    '军队的自然每秒重绘保留，两个页面的重绘时相可能不同；不按总构造差值推断堆或 GC 收益',
    '相同可见树/几何与截图供复核，不等同自动像素级截图比较；未覆盖所有生产 NodePool 消费者'],
  fatal: null }
try {
  const backend = process.env.BACKEND_ORIGIN
  const ownerFile = process.env.NODE_POOL_AB_OWNER
  need(typeof backend === 'string' && backend.trim().length > 0, '缺 BACKEND_ORIGIN；不回退 8080')
  need(typeof ownerFile === 'string' && ownerFile.trim().length > 0, '缺 NODE_POOL_AB_OWNER')
  let owner
  try { owner = validateNodePoolABOwner({ owner: readJson(ownerFile), backend, sessionId: process.env.NODE_POOL_AB_SESSION_ID }) }
  catch (error) { throw new Prerequisite(error.message) }
  const root = path.resolve(REPO, process.env.NODE_POOL_AB_ROOT ?? process.env.ROOT ?? 'client/build/web-mobile')
  need(existsSync(path.join(root, 'index.html')), `缺真实 Cocos index.html：${root}`)
  const port = Number(process.env.NODE_POOL_AB_PORT ?? process.env.PORT ?? 8339)
  need(Number.isSafeInteger(port) && port > 0 && port <= 65535 && port !== owner.port, '预览 PORT 无效或与后端冲突')
  const cycles = requireInteger('NODE_POOL_AB_CYCLES', 6, 3, 30)
  const warmupCycles = requireInteger('NODE_POOL_AB_WARMUP_CYCLES', 2, 1, 10)
  const runId = `node-pool-ab-${Date.now()}-${randomUUID().slice(0, 8)}`
  out = path.resolve(REPO, process.env.NODE_POOL_AB_OUT ?? process.env.OUT ?? `client/build/node-pool-ab-verify/${runId}`)
  const relative = path.relative(root, out)
  need(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'OUT 不能放在冻结 ROOT 内')
  need(!existsSync(out) || readdirSync(out).length === 0, 'OUT 必须是新目录或空目录；保留已有首红证据')
  const backendFiles = ownerInputs(owner, ownerFile)
  try { process.kill(owner.pid, 0) } catch { throw new Prerequisite('owner PID 不存活或不可读；不启动/接管服务') }
  const artifact = treeManifest(root)
  const productionSources = ['client/assets/scripts/scene/NodePool.ts', 'client/assets/scripts/scene/ArmyPanelView.ts']
    .map((file) => ({ file, sha256: sha(readFileSync(path.join(REPO, file))) }))
  const instrumentSources = ['tools/verify-node-pool-ab-runtime.mjs', 'tools/lib/node-pool-ab.mjs']
    .map((file) => ({ file, sha256: sha(readFileSync(path.join(REPO, file))) }))
  Object.assign(report, { backend, ownerFile: path.resolve(ownerFile), owner, backendFiles, root, artifact,
    productionSources, productionSourceHashScope: '当前源码指纹；不据此声称它等于冻结产物源码',
    instrumentSources, workload: { cycles, warmupCycles, viewport: { width: 1280, height: 720 },
      actions: '生产 tabButtons 全部兵种后回 ALL；每步同 pointer 点击并跨两个真实动画帧；不点业务按钮' } })
  mkdirSync(out, { recursive: true })
  outputReady = true
  console.log(`=== NodePool A/B：产物 ${root}；后端 ${backend}；owner ${owner.sessionId}；证据 ${out} ===`)
  preview = await startPreviewServer({ root, backend, port, host: '127.0.0.1' })
  preview.assertRewritten()
  browser = await chromium.launch({ headless: true })
  const deviceId = `probe-${runId}`
  report.deviceIdSha256 = sha(deviceId)
  for (const mode of ['normal', 'disabled']) {
    const arm = { mode, tabs: [], actions: [], cycles: [], pageErrors: [], apiErrors: [], foreignRequests: [],
      measuredBusiness: [], loginResponses: 0, armyResponses: 0, contextClosed: false, cleanup: null }
    report.arms.push(arm)
    const context = await browser.newContext({ viewport: report.workload.viewport, deviceScaleFactor: 1,
      serviceWorkers: 'block' })
    await context.addInitScript((id) => localStorage.setItem('ironoath.deviceId', id), deviceId)
    const page = await context.newPage()
    let installed = false
    let measuring = false
    const responseTasks = new Set()
    const backendOrigin = new URL(backend).origin
    const previewOrigin = new URL(preview.origin).origin
    const backendWs = new URL(backend)
    backendWs.protocol = 'ws:'
    const telemetry = new Set(['/ops/track/batch', '/player/heartbeat'])
    const safePosts = new Set(['/player/init', '/ops/app/version', ...telemetry])
    const drainResponses = async () => { while (responseTasks.size > 0) await Promise.all([...responseTasks]) }
    page.on('pageerror', (error) => arm.pageErrors.push(redactEvidence(error.message)))
    page.on('console', (message) => { if (message.type() === 'error') arm.pageErrors.push(redactEvidence(message.text())) })
    page.on('websocket', (socket) => {
      const target = new URL(socket.url())
      if (target.origin !== backendWs.origin) arm.foreignRequests.push({ kind: 'websocket', origin: target.origin, path: target.pathname })
    })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (['http:', 'https:'].includes(target.protocol) && ![backendOrigin, previewOrigin].includes(target.origin)) {
        arm.foreignRequests.push({ method: request.method(), origin: target.origin, path: target.pathname })
        await route.abort('blockedbyclient')
      } else if (target.origin === backendOrigin && !['GET', 'OPTIONS'].includes(request.method())
        && !(request.method() === 'POST' && safePosts.has(target.pathname))) {
        arm.apiErrors.push({ method: request.method(), path: target.pathname, problem: 'unexpected business write blocked before backend' })
        await route.abort('blockedbyclient')
      } else await route.continue()
    })
    page.on('request', (request) => {
      const target = new URL(request.url())
      if (measuring && target.origin === backendOrigin && request.method() !== 'OPTIONS' && !telemetry.has(target.pathname)) {
        arm.measuredBusiness.push({ method: request.method(), path: target.pathname })
      }
    })
    page.on('response', (response) => {
      const target = new URL(response.url())
      if (target.origin !== backendOrigin || response.request().method() === 'OPTIONS') return
      const task = (async () => {
        const status = response.status()
        let body
        try { body = await response.json() }
        catch { arm.apiErrors.push({ path: target.pathname, status, problem: 'non-JSON API response' }); return }
        if (status !== 200 || body.code !== 0) arm.apiErrors.push({ path: target.pathname, status, code: body.code ?? null })
        if (target.pathname === '/player/init' && body.code === 0) {
          arm.loginResponses++
          if (typeof body.data?.playerId !== 'string' || !body.data.playerId) throw new Error('真实登录缺 playerId')
          arm.uidHash = sha(body.data.playerId)
        }
        if (target.pathname === '/army/list' && body.code === 0) {
          arm.armyResponses++
          const hash = sha(canonical(stableArmyInput(body.data)))
          if (arm.armyHash && arm.armyHash !== hash) throw new Error('同组真实军队输入在运行中变化')
          arm.armyHash = hash
        }
        // 丢弃响应体；不保存登录 token、身份头、ws query 或完整个人资料。
      })().catch((error) => arm.apiErrors.push({ path: target.pathname, problem: redactEvidence(error.message) }))
      responseTasks.add(task)
      void task.finally(() => responseTasks.delete(task))
    })
    try {
      await page.goto(`${preview.origin}/?panel=army`, { waitUntil: 'networkidle', timeout: 120_000 })
      await page.waitForFunction(() => {
        const panel = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('army')
        const view = panel?.getComponent('ArmyPanelView')
        return panel?.activeInHierarchy === true && view?.rowPool?.liveCount > 0 && view.drawnRows?.length > 0
      }, null, { timeout: 90_000 })
      await drainResponses()
      need(arm.loginResponses === 1 && arm.armyResponses >= 1 && arm.uidHash && arm.armyHash,
        `${mode} 未取得真实同号登录/静止军队读口`)
      arm.guideOverlaySuppressed = await hideGuideOverlay(page)
      // 对两组同样隐藏非被测新手覆盖层；过滤/重绘仍只能由真实 pointer 驱动。
      const initial = await page.evaluate(nodePoolABPage, { op: 'install', mode })
      installed = true
      arm.poolSourceHash = sha(canonical(initial.source))
      delete initial.source
      arm.baseline = initial
      arm.tabs = initial.tabs
      need(arm.tabs.length >= 2 && arm.tabs.at(-1).key === 'ALL', '无法从生产组件取得完整兵种页签')
      for (let cycle = 0; cycle < warmupCycles + cycles; cycle++) {
        const phase = cycle < warmupCycles ? 'warmup' : 'measure'
        if (phase === 'measure') measuring = true
        for (const tab of arm.tabs) {
          const click = await clickNodeViaCocos(page, { within: 'army', name: tab.name })
          if (click.verified !== true || click.clicked !== true) throw new Error(`真实 pointer 不可信：${tab.name} ${click.reason}`)
          await page.waitForFunction((key) => {
            const army = window.cc.director.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('army')
            return (army?.getComponent('ArmyPanelView')?.filter ?? 'ALL') === key
          }, tab.key, { timeout: 8000 })
          await frameBoundary(page)
          const snapshot = await page.evaluate(nodePoolABPage, { op: 'sample' })
          arm.actions.push({ phase, cycle: cycle < warmupCycles ? cycle + 1 : cycle - warmupCycles + 1,
            tab: tab.key, verified: click.verified, clicked: click.clicked,
            point: { x: click.x, y: click.y, reason: click.reason }, snapshot })
        }
        const snapshot = arm.actions.at(-1).snapshot
        if (phase === 'warmup') arm.warm = snapshot
        else {
          const number = cycle - warmupCycles + 1
          arm.cycles.push({ cycle: number, snapshot })
          console.log(`  ${mode} cycle=${number} created=${snapshot.pool.created} realFactory=${snapshot.pool.constructedRows} acquires=${snapshot.pool.acquires} idle=${snapshot.pool.idle}`)
          if (number === 1 || number === cycles) {
            const file = path.join(out, `${mode}-cycle-${number}.png`)
            await page.screenshot({ path: file })
            ;(arm.screenshots ??= []).push({ file, sha256: sha(readFileSync(file)) })
          }
        }
      }
      measuring = false
      await drainResponses()
    } catch (error) {
      arm.failure = redactEvidence(error.message)
      if (error instanceof Prerequisite) throw error
      throw new Error(`${mode}: ${error.message}`)
    } finally {
      measuring = false
      if (installed) {
        try {
          arm.cleanup = await page.evaluate(nodePoolABPage, { op: 'cleanup' })
          await frameBoundary(page)
          arm.cleanup.confirmed = await page.evaluate(nodePoolABPage, { op: 'confirmCleanup' })
        } catch (error) { arm.cleanupError = redactEvidence(error.message) }
      }
      if (arm.failure) {
        try {
          const file = path.join(out, `${mode}-failure.png`)
          await page.screenshot({ path: file })
          ;(arm.screenshots ??= []).push({ file, sha256: sha(readFileSync(file)) })
        } catch { /* 首红来自页面自身时仍保留 JSON 和清理回执。 */ }
      }
      await drainResponses()
      await context.close()
      arm.contextClosed = true
    }
  }
  const afterBackend = ownerInputs(owner, ownerFile)
  const afterArtifact = treeManifest(root)
  report.inputsUnchanged = canonical(backendFiles) === canonical(afterBackend) && artifact.sha256 === afterArtifact.sha256
  report.artifactAfterSha256 = afterArtifact.sha256
  report.previewRewrites = preview.rewrites()
  const verdict = assessNodePoolAB(report)
  report.verdict = verdict
  report.claims.constructionReuse = verdict.pass ? 'verified-for-ArmyPanelView-only' : 'not-verified'
  for (const check of verdict.checks) console.log(`  ${check.pass ? 'PASS' : 'FAIL'} ${check.name}`)
  exitCode = verdict.pass ? 0 : 1
} catch (error) {
  exitCode = error instanceof Prerequisite ? 2 : 1
  report.fatal = { message: redactEvidence(error.message), exitCode }
  console.error(`[node-pool-ab] ${exitCode === 2 ? '前提不足' : '失败'}：${report.fatal.message}`)
} finally {
  try { await browser?.close(); report.browserClosed = true } catch (error) { report.browserCloseError = redactEvidence(error.message); exitCode = 1 }
  try { await preview?.close(); report.previewClosed = true } catch (error) { report.previewCloseError = redactEvidence(error.message); exitCode = 1 }
  report.finishedAt = new Date().toISOString()
  report.exitCode = exitCode
  if (outputReady) {
    report.verdict ??= assessNodePoolAB(report)
    const file = path.join(out, 'node-pool-ab.json')
    writeFileSync(file, `${JSON.stringify(redactEvidence(report), null, 2)}\n`, 'utf8')
    console.log(`报告：${file}`)
  }
}
process.exitCode = exitCode
