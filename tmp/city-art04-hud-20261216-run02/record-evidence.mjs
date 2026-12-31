import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = process.cwd()
const run01 = path.join(repo, 'tmp/city-art04-hud-20261216-run01')
const run02 = path.join(repo, 'tmp/city-art04-hud-20261216-run02')
const text = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(text(file))
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const exit = file => Number(text(file).trim())
const number = (log, pattern) => Number(text(log).match(pattern)?.[1])
const runtime = json(path.join(run02, 'runtime/report.actual.json'))
const failedSetup = json(path.join(run01, 'runtime/report.actual.json'))
const testLog = path.join(run02, 'recompiled-tests.tap')
const testSource = path.join(repo, 'client/tests/CityPanelViewBuildEntry.test.ts')
const compiledTest = path.join(repo, 'client/build-test/tests/CityPanelViewBuildEntry.test.js')
assert.equal(sha(testLog), '6e132ad38313207b292fa9109bdfeadde05c257e06a60523e5204b2c58f0b35f')
assert.equal(sha(compiledTest), '2d7690467981cefbbd3d58cf3187e0f3cd3d6d326f51554c31ce3356c6331904')
assert.equal(sha(testSource), '1c360da6180e9b0f1e967ee04ea9d3dbf7fe07f5cb292854284786a10dd55fac')
assert.match(text(compiledTest), /the research control must still open from its unobstructed area/)
assert.match(text(testLog), /^ok \d+ - .*2774 native topmost routing .*research control\r?$/m)
const focusedLog = path.join(run02, 'focused-final.log')
const tests = {
  cwd: 'client',
  compile: 'D:/Java/nodejs/node20.13.0/node.exe ./node_modules/typescript/bin/tsc -p tsconfig.test.json',
  compileExitCode: 0, testSourceSha256: sha(testSource), emittedTestSha256: sha(compiledTest),
  command: 'D:/Java/nodejs/node20.13.0/node.exe --test --test-reporter=tap --test-reporter-destination=../tmp/city-art04-hud-20261216-run02/recompiled-tests.tap --import ./build-test/tests/_resourceNamesSetup.js build-test/tests/CityPanelViewBuildEntry.test.js build-test/tests/CityPanel.test.js',
  log: 'recompiled-tests.tap', logSha256: sha(testLog), exitCode: exit(path.join(run02, 'recompiled-tests.exit-code.txt')),
  total: number(testLog, /# tests (\d+)/), pass: number(testLog, /# pass (\d+)/),
  fail: number(testLog, /# fail (\d+)/), skipped: number(testLog, /# skipped (\d+)/),
  durationMs: number(testLog, /# duration_ms ([\d.]+)/),
  earlierFocused: {
    command: "D:/Java/nodejs/node20.13.0/node.exe --test --test-name-pattern='2774 native topmost' --import ./build-test/tests/_resourceNamesSetup.js build-test/tests/CityPanelViewBuildEntry.test.js",
    exitCode: exit(path.join(run02, 'focused-final.exit-code.txt')),
    total: number(focusedLog, /# tests (\d+)/), pass: number(focusedLog, /# pass (\d+)/),
    fail: number(focusedLog, /# fail (\d+)/), skipped: number(focusedLog, /# skipped (\d+)/),
  },
  headlessTypecheckExitCode: exit(path.join(run02, 'headless-typecheck.exit-code.txt')),
  testcheckAfterFinalEditExitCode: exit(path.join(run02, 'testcheck-after-name-fix.exit-code.txt')),
}
const indexPath = path.join(run01, 'source-worktree/client/build/web-mobile/index.html')
const appPath = path.join(run01, 'source-worktree/client/build/web-mobile/application.js')
const cocosStdoutPath = path.join(run01, 'cocos.stdout.log')
const cocosStderrPath = path.join(run01, 'cocos.stderr.log')
const cocosStdoutArchivePath = path.join(run01, 'cocos.stdout.log.zip')
const screenshotPath = path.join(run02, 'runtime/city-art04-hud-interception-regression-1440x900.png')
const sourcePath = path.join(repo, 'client/assets/scripts/scene/CityPanelView.ts')
const fixture = path.join(repo, runtime.sourceAudit.fixturePath)
const screenshotSha = sha(screenshotPath)
const citySourceSha = sha(sourcePath)
const target = runtime.interaction.target
const click = runtime.interaction.click
assert.equal(runtime.exit, 0)
assert.equal(target.id, 'bld_d347bd68_siege_workshop')
assert.equal(click.verified, true)
assert.equal(click.attempts[0].hitTest, true)
assert.ok(click.attempts[0].roundTripDrift < 0.0001)
assert.equal(runtime.interaction.hudHit.containsBase, true)
assert.equal(runtime.interaction.after.selectedId, target.id)
assert.equal(runtime.interaction.after.selectedTitle, '攻城工坊 Lv1')
assert.equal(runtime.interaction.after.selectedStatus, '空闲')
assert.equal(runtime.interaction.techListRequestCount, 0)
assert.equal(runtime.interaction.afterTechPanel.panelActive, false)
assert.equal(runtime.deniedWrites.length + runtime.blocked.length + runtime.failed.length + runtime.pageErrors.length + runtime.consoleErrors.length, 0)
assert.ok(Object.values(runtime.cleanup).every(Boolean))
assert.equal(screenshotSha, runtime.screenshot.sha256)
assert.equal(citySourceSha, runtime.sourceAudit.primaryCityPanelViewSha256)
assert.equal(runtime.sourceAudit.primaryCityPanelViewSha256, runtime.sourceAudit.isolatedCityPanelViewSha256)
assert.equal(tests.exitCode, 0)
assert.equal(tests.total, 102)
assert.equal(tests.pass, 102)
assert.equal(tests.fail, 0)
assert.equal(tests.skipped, 0)
assert.equal(tests.earlierFocused.exitCode, 0)
assert.equal(tests.earlierFocused.pass, 1)
assert.equal(tests.earlierFocused.fail, 0)
assert.equal(tests.earlierFocused.skipped, 75)
assert.equal(tests.headlessTypecheckExitCode, 0)
assert.equal(tests.testcheckAfterFinalEditExitCode, 0)

const evidence = {
  task: '#2774 CITY-ART-04 north-edge base hit precedence over Research HUD',
  recordedAtUtc: new Date().toISOString(),
  contract: { path: 'art-src/内城场景美术_VibeCoding规格.md', lines: '186',
    requirement: '每栋基座中心命中自身；透明区域/遮挡墙不抢点；至少覆盖相邻、重叠、高塔、边缘4类点击样例' },
  scope: 'one registered north-edge siege_workshop base center under the active TechOpenButton, plus its unobstructed button area in the headless regression',
  sourceChange: { path: 'client/assets/scripts/scene/CityPanelView.ts', sha256: citySourceSha,
    behavior: 'TechOpenButton touch routes the UI location through registered base selection first; opens Research only when no occupied base was hit; selectBuildingAt now returns a boolean.' },
  testChange: { path: 'client/tests/CityPanelViewBuildEntry.test.ts',
    testName: '#2774 native topmost routing must preserve the north-edge base center under the research control',
    verifies: ['the real production hierarchy places the target base center inside TechOpenButton bounds', 'base-center touch selects the instance and does not open Research', 'an unobstructed part of the same button still opens Research'] },
  red: { phase: 'pre-fix focused regression', exitCode: 1, fail: 1, pass: 0,
    assertion: 'a base-center touch routed through the overlapping research button must not open its panel',
    expected: false, actual: true,
    capture: 'observed before the production fix; original output was in the native execution stream, not separately persisted as a raw log' },
  setupFailure: { run: 'tmp/city-art04-hud-20261216-run01', exitCode: failedSetup.exit,
    phase: 'browser verifier preflight, before Chromium launch',
    exactError: failedSetup.error.message,
    classification: 'harness-only whitespace expectation: .trim() yielded M client/assets/scripts/scene/CityPanelView.ts; expected a leading-space porcelain form; browser was never launched' },
  build: { creator: 'Cocos Creator 3.8.7', sourceHead: runtime.sourceAudit.isolatedBuildHead,
    patchedSourceSha256: runtime.sourceAudit.isolatedCityPanelViewSha256,
    processExitCode: Number(text(path.join(run01, 'cocos.exit-code.txt')).trim()),
    outputPostconditions: runtime.build, stdoutPath: 'tmp/city-art04-hud-20261216-run01/cocos.stdout.log',
    stdoutSha256: sha(cocosStdoutPath), stdoutBytes: readFileSync(cocosStdoutPath).length,
    stdoutArchivePath: 'tmp/city-art04-hud-20261216-run01/cocos.stdout.log.zip',
    stdoutArchiveSha256: sha(cocosStdoutArchivePath), stdoutArchiveBytes: readFileSync(cocosStdoutArchivePath).length,
    stderrPath: 'tmp/city-art04-hud-20261216-run01/cocos.stderr.log',
    terminalEvidence: 'Cocos stdout records build task(web-mobile) Finished in (19 s)ms; index.html and application.js exist and were used by the browser verifier',
    indexSha256: sha(indexPath), applicationSha256: sha(appPath),
    stderr: text(path.join(run01, 'cocos.stderr.log')).trim().split(/\r?\n/),
    profilerDisabled: true },
  sourceAndFixture: { sourceHead: runtime.sourceAudit.currentSourceHead,
    buildHead: runtime.sourceAudit.isolatedBuildHead, fixture: runtime.sourceAudit.fixturePath,
    fixtureSha256: sha(fixture), fixtureSource: 'test-profile/in-memory north city; no auth token persisted' },
  runtime: { path: 'tmp/city-art04-hud-20261216-run02/runtime/report.actual.json',
    exitCode: runtime.exit, viewport: runtime.viewport, logicalViewport: '960x600', layout: runtime.fixture.layout,
    rows: runtime.fixture.buildings.length, requests: runtime.requests.length, fallbacks: runtime.fallbacks.length,
    deniedWrites: runtime.deniedWrites, blocked: runtime.blocked, failed: runtime.failed, pageErrors: runtime.pageErrors, consoleErrors: runtime.consoleErrors, cleanup: runtime.cleanup,
    target: runtime.interaction.target, click: runtime.interaction.click, hudHit: runtime.interaction.hudHit,
    selected: runtime.interaction.after, techRequestsBefore: runtime.interaction.beforeTechListRequestCount,
    techRequestsAfter: runtime.interaction.techListRequestCount, researchPanelActiveAfterClick: runtime.interaction.afterTechPanel.panelActive },
  validation: tests,
  testRunOrdering: 'client-tests.log and both earlier focused logs used the old JavaScript without the free-button assertion. After emitting the final TypeScript with tsconfig.test.json, recompiled-tests.tap records both branches in #2774, test 29 of 102.',
  toolingAttempts: 'tmp/city-art04-hud-20261216-run02/tooling-attempts.actual.json',
  screenshot: { path: path.relative(repo, screenshotPath).replaceAll(path.sep, '/'),
    bytes: runtime.screenshot.bytes, sha256: screenshotSha, manualReview: 'correct siege_workshop detail/status visible; Research modal remained closed' },
  limits: { verdict: 'PASS_EDGE_BASE_HIT_ONLY', cityArt04Complete: false, overallVisualAcceptance: false,
    visibleIssue: 'the fixed bottom detail panel continues to cover lower building plaques',
    realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN',
    projectComplete: false, push: false }
}
writeFileSync(path.join(run02, 'evidence.actual.json'), JSON.stringify(evidence, null, 2) + '\n')
const buildLines = text(cocosStdoutPath).trimEnd().split(/\r?\n/)
const buildSummary = {
  task: '#2774 isolated Cocos Creator build summary',
  tool: 'Cocos Creator 3.8.7',
  command: runtime.build.command,
  sourceHead: runtime.build.sourceHead,
  patchedCityPanelViewSha256: runtime.sourceAudit.isolatedCityPanelViewSha256,
  processExitCode: Number(text(path.join(run01, 'cocos.exit-code.txt')).trim()),
  terminalLines: buildLines.filter(line => /build task\s*\(web-mobile\) (in|Finished)/i.test(line)),
  stderr: text(cocosStderrPath).trim().split(/\r?\n/),
  artifacts: { indexHtml: { sha256: sha(indexPath), bytes: readFileSync(indexPath).length },
    applicationJs: { sha256: sha(appPath), bytes: readFileSync(appPath).length } },
  validation: runtime.build,
  rawLogs: { stdoutPath: 'tmp/city-art04-hud-20261216-run01/cocos.stdout.log',
    stdoutSha256: sha(cocosStdoutPath), stdoutBytes: readFileSync(cocosStdoutPath).length,
    stdoutArchivePath: 'tmp/city-art04-hud-20261216-run01/cocos.stdout.log.zip',
    stdoutArchiveSha256: sha(cocosStdoutArchivePath), stdoutArchiveBytes: readFileSync(cocosStdoutArchivePath).length,
    stderrPath: 'tmp/city-art04-hud-20261216-run01/cocos.stderr.log',
    stderrSha256: sha(cocosStderrPath), stderrBytes: readFileSync(cocosStderrPath).length }
}
writeFileSync(path.join(run01, 'cocos-build-summary.actual.json'), JSON.stringify(buildSummary, null, 2) + '\n')
writeFileSync(path.join(run02, 'visual-review.actual.json'), JSON.stringify({
  task: evidence.task, screenshot: evidence.screenshot,
  observed: ['the leftmost siege_workshop is selected and its title/status are visible in the detail panel', 'the Research overlay stays closed after the base-center click'],
  remainingVisualIssue: 'the fixed bottom detail panel obscures lower-city plaques in this viewport; this is outside the bounded hit-routing subcondition and remains open elsewhere',
  verdict: 'bounded interaction visually confirmed; no overall city-art acceptance'
}, null, 2) + '\n')
console.log(JSON.stringify({ verdict: evidence.limits.verdict, screenshotSha, tests: tests.total, runtimeExit: runtime.exit }, null, 2))
