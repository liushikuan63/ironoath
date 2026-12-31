import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = process.cwd()
const rootRel = 'tmp/city-art07-current-camera-20261217'
const root = path.resolve(repo, rootRel)
const expectedHead = 'f11df88e890b1521297df3b49378718ee1788a9a'
assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), expectedHead)
const expectedInputs = {
  'client/assets/scripts/game/city/CitySceneAnchors.ts': '9eae6df0988ae9de5f9c54709b817229390dfa506f1c6e6f33af079d9343be4e',
  'client/assets/scripts/scene/CityPanelView.ts': 'ac74324c74f76ffb6c73041f5c2ccc4eee0b08b2e45353afc4ce6fb98e1d41ea',
  'client/assets/resources/ui/generated/city/city-base-v2.png': '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf',
}
const expectedStates = ['01-build-mode-empty-plot', '02-building-upgrading', '03-building-collectable', '04-building-paused', '05-resource-insufficient']
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const readJson = (relativePath) => JSON.parse(readFileSync(path.resolve(repo, relativePath), 'utf8'))
const walkPngs = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const absolute = path.join(directory, entry.name)
  return entry.isDirectory() ? walkPngs(absolute) : entry.isFile() && entry.name.toLowerCase().endsWith('.png') ? [absolute] : []
})
const normalize = (value) => value.split(path.sep).join('/')
const runs = []
for (const spec of [{ run: 'run06', height: 360, zoom: 0.6 }, { run: 'run02', height: 600, zoom: 0.95 }]) {
  const runRel = rootRel + '/' + spec.run
  const reportRel = runRel + '/runtime/city-art-07-report.actual.json'
  const reportBytes = readFileSync(path.resolve(repo, reportRel))
  const report = JSON.parse(reportBytes.toString('utf8'))
  assert.equal(report.exit, 0)
  assert.equal(readFileSync(path.resolve(repo, runRel + '/node-exit-code.txt'), 'utf8').trim(), '0')
  assert.equal(report.result, 'PASS_CITY_ART_07_CURRENT_CAMERA_REGRESSION')
  assert.equal(report.sourceHead, expectedHead)
  assert.equal(report.checkoutHead, expectedHead)
  assert.equal(report.artifactHead, '2bffb6ba682b64735d616d49b598dbd1a7f70298')
  assert.deepEqual(report.sourceInputs, expectedInputs)
  assert.deepEqual(report.inputsAfter, expectedInputs)
  assert.equal(report.inputDrift, false)
  assert.equal(report.build.wrapperExit, 0)
  assert.equal(report.build.cocosRawExit, 36)
  assert.equal(report.build.missingOrInvalid, 0)
  assert.equal(report.frozenWeb.fileCount, 340)
  assert.equal(report.frozenWeb.manifestSha256, 'af2087d5f7cd9d932665a0d27bc477dd04d4fb0e1822af0bfacb897194d69597')
  assert.equal(report.runtime.node, 'v20.13.0')
  assert.deepEqual(report.viewport, { width: 960, height: spec.height })
  assert.equal(report.cameraDefaultZoom.expected, spec.zoom)
  assert.equal(report.cameraDefaultZoom.actual, spec.zoom)
  assert.equal(report.cameraDefaultZoom.logicalHeight, spec.height)
  assert.deepEqual(report.states.map((state) => state.name), expectedStates)
  assert.equal(report.assertions.states, 5)
  assert.equal(report.assertions.expectedStates, 5)
  assert.equal(report.assertions.ccosClicks, true)
  assert.equal(report.fixture.profile, 'test')
  assert.equal(report.fixture.backingStore, 'in-memory repositories')
  assert.equal(report.fixture.sourceSnapshotSha256, 'eb6f87e4dbd5b549bbe5d66356e51d431621f7e2d06d7c5e75aa76fdf45a5bb5')
  assert.equal(report.fixture.realBackendReached, false)
  assert.equal(report.fixture.realPlayerDatabase, false)
  assert.equal(report.fixture.wechatNative, 'NO_RUN')
  assert.equal(report.fixture.emptyBuildGrid.nodeName, 'Grid-13')
  assert.equal(report.apiRequests.length, 106)
  assert.equal(report.apiRequests.filter((request) => request.path === '/city/list').length, 10)
  const upgradeRequest = report.apiRequests.filter((request) => request.path === '/city/upgrade')
  assert.equal(upgradeRequest.length, 1)
  assert.equal(upgradeRequest[0].method, 'POST')
  assert.deepEqual({ configId: upgradeRequest[0].body.configId, gridX: upgradeRequest[0].body.gridX, gridY: upgradeRequest[0].body.gridY }, { configId: 'stable', gridX: 1, gridY: 2 })
  const upgradeResponse = report.apiResponses.filter((response) => response.path === '/city/upgrade')
  assert.equal(upgradeResponse.length, 1)
  assert.deepEqual({ status: upgradeResponse[0].status, code: upgradeResponse[0].code, message: upgradeResponse[0].message }, { status: 200, code: 19001, message: '木材不足，无法建造马厩' })
  assert.equal(report.states[4].meta.response.code, 19001)
  assert.equal(report.states[4].message, '木材不足')
  for (const field of ['unexpectedApiPaths', 'blockedOrigins', 'failedRequests', 'pageErrors', 'consoleErrors']) assert.equal(report[field].length, 0)
  assert.deepEqual(report.process.cleanup, { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true })
  assert.equal(report.offlineReports.length, 5)
  for (const item of report.offlineReports) {
    assert.equal(item.visibleBefore, true)
    assert.equal(item.visibleAfter, false)
  }
  for (const state of report.states) for (const kind of ['color', 'grayscale']) {
    const screenshot = state.screenshots[kind]
    const screenshotPath = path.resolve(repo, screenshot.path)
    assert(existsSync(screenshotPath), 'missing screenshot: ' + screenshot.path)
    assert.equal(sha256(readFileSync(screenshotPath)), screenshot.sha256)
  }
  const runtimeDir = path.resolve(repo, runRel + '/runtime')
  const screenshots = walkPngs(runtimeDir).map((absolute) => ({ path: normalize(path.relative(repo, absolute)), sha256: sha256(readFileSync(absolute)) })).sort((left, right) => left.path.localeCompare(right.path))
  assert.equal(screenshots.length, 21)
  for (const item of report.offlineReports) for (const filename of [item.screenshotBefore, item.screenshotAfter]) assert(existsSync(path.join(runtimeDir, filename)))
  runs.push({
    run: spec.run,
    report: reportRel,
    reportSha256: sha256(reportBytes),
    exitCode: report.exit,
    viewport: report.viewport,
    cameraDefaultZoom: report.cameraDefaultZoom,
    apiRequestCount: report.apiRequests.length,
    cityListReads: 10,
    upgradeRequest: { method: 'POST', path: '/city/upgrade', body: upgradeRequest[0].body },
    upgradeResponse: { status: 200, code: 19001, message: '木材不足，无法建造马厩' },
    stateNames: report.states.map((state) => state.name),
    errorCounts: { unexpectedApiPaths: 0, blockedOrigins: 0, failedRequests: 0, pageErrors: 0, consoleErrors: 0 },
    cleanup: report.process.cleanup,
    screenshots,
    screenshotManifestSha256: sha256(JSON.stringify(screenshots)),
  })
}
const preflightAttempts = [1, 2, 3].map((attempt) => {
  const relative = rootRel + '/prepare-attempt' + String(attempt).padStart(2, '0') + '.failure.actual.json'
  return { path: relative, ...readJson(relative) }
})
const harnessFailures = [
  { run: 'run01', exitCode: 1, line: 279, error: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal; frozenWeb actual path was tmp/city-art04-hud-20261216-run01/source-worktree/client/build/web-mobile, expected stale path tmp/city-art07-20261212/webbuild2743/frozen-web2743', diagnosis: 'stale expected artifact path; no browser or state screenshots' },
  { run: 'run03', exitCode: 1, line: 357, error: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: false !== true', diagnosis: 'offline-summary overlay blocked the build control; camera zoom was correct; zero states; cleanup succeeded', diagnosticScreenshot: rootRel + '/run03/runtime/failure.png' },
  { run: 'run04', exitCode: 1, line: 398, error: 'page.waitForFunction: Timeout 10000ms exceeded.', diagnosis: 'waitForCity reload reopened the offline-summary overlay; harness later added real Cocos dismissal on every reload' },
  { run: 'run05', exitCode: 1, line: 426, error: 'page.waitForFunction: Timeout 10000ms exceeded.', diagnosis: 'harness clicked occupied Grid-12 while expecting build picker; nearest legal empty cell was derived from fixture as Grid-13' },
].map((failure) => {
  const runRel = rootRel + '/' + failure.run
  const result = { ...failure, runnerLog: runRel + '/runner.log', runtimeReport: runRel + '/runtime/city-art-07-report.actual.json', recordedExitCode: Number(readFileSync(path.resolve(repo, runRel + '/node-exit-code.txt'), 'utf8').trim()) }
  assert.equal(result.recordedExitCode, failure.exitCode)
  if (failure.diagnosticScreenshot) result.diagnosticScreenshotSha256 = sha256(readFileSync(path.resolve(repo, failure.diagnosticScreenshot)))
  return result
})
const evidence = {
  task: '#2776 CITY-ART-07 A19 current-camera grayscale status regression',
  result: 'PASS_CURRENT_CAMERA_SUBCONDITION_ONLY',
  recordedAtUtc: new Date().toISOString(),
  source: { branch: 'codex/actionable-main-20261205', head: expectedHead, productSourceChanged: false },
  reusedBuild: { artifactHead: '2bffb6ba682b64735d616d49b598dbd1a7f70298', wrapperExit: 0, cocosRawExit: 36, missingOrInvalid: 0, fileCount: 340, manifestSha256: 'af2087d5f7cd9d932665a0d27bc477dd04d4fb0e1822af0bfacb897194d69597', inputDrift: false },
  fixture: { profile: 'test', backingStore: 'in-memory repositories', layout: 'partial', buildingCount: 8, sourceSnapshot: 'tmp/city-art02-layouts-20261215-run02/partial.actual.json', sourceSnapshotSha256: 'eb6f87e4dbd5b549bbe5d66356e51d431621f7e2d06d7c5e75aa76fdf45a5bb5', target: { id: 'bld_d347bd68_barracks', grid: 'Grid-12' }, emptyBuildGrid: { nodeName: 'Grid-13', gridX: 1, gridY: 2 }, realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN' },
  runs,
  setupFailures: preflightAttempts,
  preservedHarnessFailures: harnessFailures,
  scope: 'Only the A19 five-state grayscale status regression at 960x360 and 960x600 is accepted here. This does not close overall visual acceptance, CITY-ART-02/03/04, strict gates, runtime gates, native WeChat or production verification.',
}
const visualReview = {
  task: '#2776 manual review of saved Cocos runtime screenshots',
  reviewedAtUtc: new Date().toISOString(),
  method: 'Human visual inspection of all five state screenshots in color and grayscale, plus offline-report overlay before/after dismissal at both viewports.',
  decision: 'PASS_CURRENT_CAMERA_A19_SUBCONDITION_ONLY',
  viewports: [
    { width: 960, height: 360, zoom: 0.6, reviewedRun: 'run06', finding: 'The five status labels, controls, and grayscale treatments remain distinguishable. The scene is compressed at this height; this review does not claim full-scene readability.' },
    { width: 960, height: 600, zoom: 0.95, reviewedRun: 'run02', finding: 'All eight fixture buildings and status controls are visible and readable; the five status labels and grayscale treatments remain distinguishable.' },
  ],
  overlayReview: 'Each run captured the offline-summary modal before dismissal and the Cocos scene after dismissal for all five state transitions; build/status interactions happened only after the blocking overlay was closed.',
  reviewedScreenshots: runs.map((run) => ({ run: run.run, pngCount: run.screenshots.length, screenshotManifestSha256: run.screenshotManifestSha256, files: run.screenshots })),
  limitation: 'Headless Chromium against isolated local HTTP/WebSocket fixtures only. No real backend, player database, native WeChat or physical-device acceptance; A16 composition and overall visual gate remain open.',
}
const currentBlock = [
  '[CURRENT #2777 A16 composition-to-runtime and anchor-map reconciliation]',
  '唯一writer 01a267e7-3609-79f1-bc30-9f79fc27f216；branch codex/actionable-main-20261205；Goal active。起点为已完成的#2776本地收口；本阶段只读复核概念图、锚点方案与运行场景，不重跑旧门、不扫坐标、不直接改产品素材。',
  '用户给出的原始A16 SHA256 aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70；参考图只作空间构图参考，不能替代Cocos运行证据。',
  '检查 art-src/generated/concepts/a16-city-composition/A16_构图与锚点方案.md 与 client/assets/scripts/game/city/CitySceneAnchors.ts 的定义和坐标空间。现有记录指出A16文档将p33标为 civic (560,366)，运行映射则为 crown/main_city (495,270)；先证实是否同一坐标系/同一语义，不得擅自挪格或改点。',
  '将A16中的主堡、环墙/城门、中央轴路、集市/区块与当前 city-base-v2 的实际场景逐项对照；没有产品规格支持时只记录差异与待裁决项。保留CITY-ART-01/02/03/04及整体视觉缺口，不宣称概念图通过运行验收。',
  '不得重查或重跑p54、road-axis、#2743/#2744、旧严格门/预算、#2748/#2749；真实后端/玩家库/微信仍NO_RUN。若该只读复核没有明确可修复合同，则封存差异并转向队列中独立且有明确验收标准的任务。',
]
const completedBlock = [
  '[PRIOR #2776 COMPLETED — CITY-ART-07 A19 current-camera grayscale regression; local closeout]',
  '唯一writer 01a267e7-3609-79f1-bc30-9f79fc27f216；branch codex/actionable-main-20261205；阶段起点HEAD f11df88e890b1521297df3b49378718ee1788a9a；仅验收工具与文档，无产品源码修改、不push。',
  '依据 art-src/内城场景美术_VibeCoding规格.md §A19/CITY-ART-07，复用冻结Cocos web输出 artifact HEAD 2bffb6ba682b64735d616d49b598dbd1a7f70298；wrapper exit0/raw36/missing-invalid0，340文件、manifest SHA256 af2087d5f7cd9d932665a0d27bc477dd04d4fb0e1822af0bfacb897194d69597；三项输入哈希与当前代码一致、无input drift。',
  'test profile/in-memory partial八建筑快照，target兵营bld_d347bd68_barracks/Grid-12，空格Grid-13；run06在960x360/default zoom0.6 exit0，run02在960x600/default zoom0.95 exit0。每视口五态均通过真实Cocos交互并保留彩色/灰度图，21 PNG；人工逐张检查五态及离线汇总弹窗前后。360p压缩但状态文字/控件/灰度可辨，600p八建筑与状态控件可读。',
  '每视口106本地fixture API请求、/city/list 10次、一次POST /city/upgrade configId=stable grid(1,2)，HTTP200/code19001/“木材不足，无法建造马厩”；未预期/阻断/失败请求、页面/console错误均0，page/context/browser/preview清理均true。真实后端/player DB/微信原生均NO_RUN。',
  '保留setup attempt01-03及run01/03/04/05量具首红与输出：prepare缺字段断言/变量作用域；run01冻结产物期望路径过时；run03离线汇总弹窗拦截构建按钮（verify-current-camera.mjs:357）；run04每次waitForCity重载都重新出现弹窗（:398）；run05误点被占用Grid-12等待构建选择器超时（:426），后据夹具占用派生Grid-13。均为量具/准备问题，不冒充产品失败；run03/04/05诊断图保留。',
  '证据 tmp/city-art07-current-camera-20261217/evidence.actual.json 与 visual-review.actual.json；成功运行报告为 tmp/city-art07-current-camera-20261217/run06/runtime/city-art-07-report.actual.json、run02/runtime/city-art-07-report.actual.json。只通过当前短视口A19回归；全局视觉、CITY-ART-02/03/04、strict/runtime及其他未验边界保持开放。下一项#2777复核A16与锚点映射。',
]
const docUpdates = []
for (const relative of ['.qoder-work-queue.md', 'tmp/handoff-after04/HANDOFF.md']) {
  const absolute = path.resolve(repo, relative)
  const original = readFileSync(absolute, 'utf8')
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const hasFinalNewline = original.endsWith('\n')
  const lines = original.split(/\r?\n/)
  assert(lines[0].startsWith('[CURRENT #2776'))
  const markerIndex = lines.findIndex((line, index) => index > 0 && line.startsWith('[PRIOR #2775'))
  assert(markerIndex > 2, 'missing #2775 prior block in ' + relative)
  const output = [...currentBlock, '', ...completedBlock, '', ...lines.slice(markerIndex)].join(eol) + (hasFinalNewline ? eol : '')
  docUpdates.push({ relative, absolute, original, output, beforeSha256: sha256(original), afterSha256: sha256(output) })
}
const ledgerRows = [
  { relative: '待完善收口_VibeCoding开发包.md', prefix: '| #2775 CITY-ART-04', row: '| #2776 CITY-ART-07 当前短视口五态灰度状态回归 | 本地提交（仅本轮短视口子条件） | run06 960x360/default zoom0.6、run02 960x600/default zoom0.95均exit0；每视口五态真实Cocos交互、彩色/灰度截图，21 PNG，106本地API请求、/city/list 10次、一次资源不足POST HTTP200/code19001；API/console错误0且清理成功 | tmp/city-art07-current-camera-20261217/evidence.actual.json、visual-review.actual.json、run06/runtime/city-art-07-report.actual.json、run02/runtime/city-art-07-report.actual.json及各run截图 | 只通过当前镜头A19回归；保留setup/run01/03/04/05量具红；realBackend/playerDatabase/wechatNative=NO_RUN；整体视觉、CITY-ART-02/03/04与其他门仍开放。下一项#2777复核A16构图与锚点映射。 |' },
  { relative: '收口清单.md', prefix: '| 2775 |', row: '| 2776 | CITY-ART-07 短视口五态灰度状态回归 | 960x360 zoom0.6、960x600 zoom0.95 两个当前默认镜头均 exit0；5/5状态、彩色+灰度真实Cocos截图，21 PNG/视口；106本地API/视口，资源不足请求 HTTP200/code19001；错误0、清理全true | tmp/city-art07-current-camera-20261217/evidence.actual.json、visual-review.actual.json、run06与run02运行报告及PNG清单 | 仅当前短视口A19回归通过；保留量具红，真实后端/玩家库/微信NO_RUN，整体视觉及其他门未完成；下一项#2777 A16/锚点审查。 |' },
]
for (const spec of ledgerRows) {
  const absolute = path.resolve(repo, spec.relative)
  const original = readFileSync(absolute, 'utf8')
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const body = original.endsWith(eol) ? original.slice(0, -eol.length) : original
  const lastLine = body.slice(body.lastIndexOf(eol) + eol.length)
  assert(lastLine.startsWith(spec.prefix), 'latest ledger row mismatch in ' + spec.relative + ': ' + lastLine.slice(0, 80))
  const output = body + eol + spec.row + eol
  docUpdates.push({ relative: spec.relative, absolute, original, output, beforeSha256: sha256(original), afterSha256: sha256(output) })
}
const outputPaths = [rootRel + '/evidence.actual.json', rootRel + '/visual-review.actual.json', rootRel + '/closeout-registration.actual.json']
for (const relative of outputPaths) assert(!existsSync(path.resolve(repo, relative)), 'refusing to overwrite existing output: ' + relative)
const registration = { task: '#2776 CITY-ART-07 current-camera closeout', recordedAtUtc: new Date().toISOString(), sourceHead: expectedHead, files: docUpdates.map((item) => ({ path: item.relative, beforeSha256: item.beforeSha256, afterSha256: item.afterSha256 })), addedEvidence: outputPaths.slice(0, 2), changedProductSource: false }
for (const item of docUpdates) writeFileSync(item.absolute, item.output, 'utf8')
writeFileSync(path.resolve(repo, outputPaths[0]), JSON.stringify(evidence, null, 2) + '\n', 'utf8')
writeFileSync(path.resolve(repo, outputPaths[1]), JSON.stringify(visualReview, null, 2) + '\n', 'utf8')
writeFileSync(path.resolve(repo, outputPaths[2]), JSON.stringify(registration, null, 2) + '\n', 'utf8')
console.log(JSON.stringify({ task: evidence.task, result: evidence.result, runCount: runs.length, screenshotCounts: runs.map((run) => ({ run: run.run, count: run.screenshots.length, manifest: run.screenshotManifestSha256 })), changedDocuments: registration.files, outputPaths }, null, 2))
