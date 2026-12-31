import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = process.cwd()
const rootRel = 'tmp/city-art07-current-camera-20261217'
const root = path.resolve(repo, rootRel)
const expectedHead = 'f11df88e890b1521297df3b49378718ee1788a9a'
const artifactHead = '2bffb6ba682b64735d616d49b598dbd1a7f70298'
const sourceWorktreeRel = 'tmp/city-art04-hud-20261216-run01/source-worktree'
const sourceWorktree = path.resolve(repo, sourceWorktreeRel)
const webRel = sourceWorktreeRel + '/client/build/web-mobile'
const webRoot = path.resolve(repo, webRel)
const statusProfileRel = 'tmp/city-art02-layouts-20261215-run02/partial.actual.json'
const statusProfilePath = path.resolve(repo, statusProfileRel)
const oldRunnerPath = path.resolve(repo, 'tmp/city-art07-20261212/verify-city-art-07-viewport-matrix.mjs')
const run08Path = path.resolve(repo, 'tmp/city-art04-tall-20261216-run08/runtime/report.actual.json')
const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
const currentBranch = execFileSync('git', ['branch', '--show-current'], { cwd: repo, encoding: 'utf8' }).trim()
assert.equal(currentHead, expectedHead)
assert.equal(currentBranch, 'codex/actionable-main-20261205')
assert(existsSync(path.join(root, 'run01')) && existsSync(path.join(root, 'run02')), 'Prepared run directories are missing')
assert.equal(readdirSync(path.join(root, 'run01')).length, 0)
assert.equal(readdirSync(path.join(root, 'run02')).length, 0)
mkdirSync(path.join(root, 'run01'), { recursive: true })
mkdirSync(path.join(root, 'run02'), { recursive: true })

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const fileHash = (file) => sha256(readFileSync(file))
const listFiles = (directory) => {
  const files = []
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) visit(absolute)
      else files.push(absolute)
    }
  }
  visit(directory)
  return files.sort().map((absolute) => ({
    path: path.relative(directory, absolute).replaceAll(path.sep, '/'),
    bytes: statSync(absolute).size,
    sha256: fileHash(absolute),
  }))
}
const sourceInputs = [
  'client/assets/scripts/game/city/CitySceneAnchors.ts',
  'client/assets/scripts/scene/CityPanelView.ts',
  'client/assets/resources/ui/generated/city/city-base-v2.png',
]
const sourceHashes = Object.fromEntries(sourceInputs.map((relative) => [relative, fileHash(path.resolve(repo, relative))]))
const worktreeHashes = Object.fromEntries(sourceInputs.map((relative) => [relative, fileHash(path.resolve(sourceWorktree, relative))]))
assert.deepEqual(worktreeHashes, sourceHashes, 'Reused build source inputs differ from current HEAD')
const dirtyWorktree = execFileSync('git', ['-C', sourceWorktree, 'status', '--short'], { cwd: repo, encoding: 'utf8' }).trim().split(/\r?\n/)
assert.deepEqual(dirtyWorktree, ['M client/assets/scripts/scene/CityPanelView.ts'], 'Existing isolated worktree contains unexpected edits')
assert.equal(sourceHashes['client/assets/scripts/scene/CityPanelView.ts'], 'ac74324c74f76ffb6c73041f5c2ccc4eee0b08b2e45353afc4ce6fb98e1d41ea')
assert(existsSync(path.join(webRoot, 'index.html')))

const buildEvidence = JSON.parse(readFileSync(run08Path, 'utf8'))
assert.equal(buildEvidence.build?.tool, 'Cocos Creator 3.8.7')
assert.equal(buildEvidence.build?.sourceHead, artifactHead)
assert.equal(buildEvidence.build?.wrapperExitCode, 0)
assert.equal(buildEvidence.build?.cocosRawExitCode, 36)
assert.equal(buildEvidence.build?.missingOrInvalidCount, 0)
const manifest = listFiles(webRoot)
assert(manifest.length > 100, 'Frozen Cocos web output unexpectedly small')
const manifestSha256 = sha256(JSON.stringify(manifest))

const profile = JSON.parse(readFileSync(statusProfilePath, 'utf8'))
assert.equal(profile.profile, 'test')
assert.equal(profile.backingStore, 'in-memory repositories')
assert.equal(profile.layout, 'partial')
assert.equal(profile.cityListResponse?.data?.buildings?.length, 8)
assert(profile.cityListResponse.data.buildings.some((row) => row.id === 'bld_main_city'))
assert(profile.cityListResponse.data.buildings.some((row) => row.id === 'bld_d347bd68_barracks'))
assert(profile.cityListResponse.data.buildOptions.some((row) => row.configId === 'stable'))

const build = {
  startedAtUtc: buildEvidence.startedAtUtc ?? null,
  sourceHead: artifactHead,
  wrapperExit: 0,
  cocosRawExit: 36,
  missingOrInvalid: 0,
  inputDrift: false,
  reusedFrom: path.relative(repo, run08Path).replaceAll(path.sep, '/'),
  runtimeSourceHashes: sourceHashes,
}
const freeze = {
  startedAtUtc: new Date().toISOString(),
  sourceHead: artifactHead,
  sourceInputs: sourceHashes,
  build: { receipt: path.relative(repo, run08Path).replaceAll(path.sep, '/'), wrapperExit: 0,
    cocosRawExit: 36, missingOrInvalid: 0, inputDrift: false },
  web: { root: webRel, fileCount: manifest.length, manifestSha256 },
  sourceWorkspaceState: 'isolated build worktree at 2bffb6ba with one dirty CityPanelView file; all three scoped runtime input hashes match current HEAD',
}
writeFileSync(path.join(root, 'build.actual.json'), JSON.stringify(build, null, 2) + '\n', 'utf8')
writeFileSync(path.join(root, 'freeze.actual.json'), JSON.stringify(freeze, null, 2) + '\n', 'utf8')
writeFileSync(path.join(root, 'web-manifest.actual.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
writeFileSync(path.join(root, 'status-profile-source.actual.json'), JSON.stringify({
  path: statusProfileRel,
  sha256: fileHash(statusProfilePath),
  profile: profile.profile,
  backingStore: profile.backingStore,
  layout: profile.layout,
  playerId: profile.playerId,
  deviceId: profile.deviceId,
  buildingCount: profile.cityListResponse.data.buildings.length,
  target: profile.cityListResponse.data.buildings.find((row) => row.configId === 'barracks'),
  buildOptions: profile.cityListResponse.data.buildOptions,
}, null, 2) + '\n', 'utf8')

let source = readFileSync(oldRunnerPath, 'utf8').replace(/\r\n/g, '\n')
const regionStart = source.indexOf('const artifactHead =')
const regionEnd = source.indexOf('const apiPrefixes =', regionStart)
assert(regionStart >= 0 && regionEnd > regionStart)
const preamble = [
  "const artifactHead = '" + artifactHead + "'",
  "const webRoot = path.resolve('" + webRel + "')",
  "const freeze = JSON.parse(readFileSync('" + rootRel + "/freeze.actual.json', 'utf8'))",
  "const build = JSON.parse(readFileSync('" + rootRel + "/build.actual.json', 'utf8'))",
  "const out = path.resolve(process.env.CITY_ART07_OUT ?? '" + rootRel + "/run01')",
  "const reportPath = path.join(out, 'city-art-07-report.actual.json')",
  "const viewport = { width: Number(process.env.CITY_ART07_WIDTH ?? 960), height: Number(process.env.CITY_ART07_HEIGHT ?? 360) }",
  "const statusProfilePath = path.resolve('" + statusProfileRel + "')",
  "const statusProfile = JSON.parse(readFileSync(statusProfilePath, 'utf8'))",
  "const statusProfileSha256 = createHash('sha256').update(readFileSync(statusProfilePath)).digest('hex')",
  'const baseCityData = structuredClone(statusProfile.cityListResponse.data)',
  'const basePlayerInit = structuredClone(statusProfile.playerInitResponse.data)',
  'delete basePlayerInit.authToken',
  "const targetBuilding = baseCityData.buildings.find((row) => row.configId === 'barracks')",
  "assert(targetBuilding, 'Test-profile snapshot has no barracks instance')",
  'const targetId = targetBuilding.id',
  "const targetGridNode = 'Grid-' + (targetBuilding.gridY * 6 + targetBuilding.gridX)",
  "const playerId = statusProfile.playerId",
  "const deviceId = statusProfile.deviceId",
  'const serverNow = statusProfile.fixedClockEpochMs',
  'const sourceInputs = Object.keys(freeze.sourceInputs)',
  "const sourceHash = (relative) => createHash('sha256').update(readFileSync(path.resolve(repo, relative))).digest('hex')",
  "const fileHash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')",
].join('\n') + '\n'
source = source.slice(0, regionStart) + preamble + source.slice(regionEnd)
const statusStart = source.indexOf("function building(status = 'IDLE') {")
const statusEnd = source.indexOf('function apiData(pathname, body) {', statusStart)
assert(statusStart >= 0 && statusEnd > statusStart)
const statusFunctions = [
  'function makeCityState(kind) {',
  '  const state = structuredClone(baseCityData)',
  '  const target = state.buildings.find((row) => row.id === targetId)',
  "  assert(target, 'Test-profile status target disappeared')",
  "  if (['upgrading', 'collectable', 'paused'].includes(kind)) {",
  "    const elapsed = kind === 'collectable' ? 900001 : 360000",
  "    target.status = kind === 'paused' ? 'PAUSED' : 'UPGRADING'",
  "    target.finishAt = kind === 'collectable' ? serverNow - 1 : serverNow + 900000 - elapsed",
  "    target.remainingSeconds = kind === 'paused' ? 0 : Math.max(0, Math.ceil((target.finishAt - serverNow) / 1000))",
  '    target.progress = 4000',
  '    target.startedAt = serverNow - elapsed',
  '    target.totalSeconds = 900',
  '    target.helpCount = 0',
  '    state.queues.used = 1',
  '  } else {',
  '    state.queues.used = 0',
  '  }',
  "  if (kind === 'shortage') state.resources.WOOD.current = 20",
  '  state.serverNow = serverNow',
  '  return state',
  '}',
].join('\n') + '\n'
source = source.slice(0, statusStart) + statusFunctions + source.slice(statusEnd)
source = source.replaceAll("'fixture-main-city'", "'bld_main_city'")
source = source.replaceAll("'fixture-barracks-art07'", "'bld_d347bd68_barracks'")
source = source.replaceAll('Grid-9', 'Grid-12')
source = source.replaceAll("row.id === 'barracks'", "row.id === 'stable'")
source = source.replaceAll("'兵营'", "'马厩'")
source = source.replaceAll('无法建造兵营', '无法建造马厩')
source = source.replaceAll('fixture-city-art07', 'city-art07-current-camera')
source = source.replaceAll('fixture-device-city-art07', 'city-art07-current-device')
const playerInitStart = source.indexOf("    case '/player/init': return {")
const playerInitEnd = source.indexOf("\n    case '/time/sync':", playerInitStart)
assert(playerInitStart >= 0 && playerInitEnd > playerInitStart)
source = source.slice(0, playerInitStart) +
  "    case '/player/init': return { ...basePlayerInit, serverNow, resources: cityState.resources }" +
  source.slice(playerInitEnd)
source = source.replace("report.result = 'PASS_CITY_ART_07_GRAY_BROWSER_FIXTURE'", "report.result = 'PASS_CITY_ART_07_CURRENT_CAMERA_REGRESSION'")
source = source.replace('report.inputDrift = false', 'report.inputDrift = false\n  report.cameraDefaultZoom = cameraDefaultZoom')
source = source.replace('unexpectedApiPaths: unexpectedApiPaths.length }', 'unexpectedApiPaths: unexpectedApiPaths.length, defaultCameraZoom: cameraDefaultZoom }')
source = source.replace('let exitCode = 0', 'let cameraDefaultZoom = null\nlet exitCode = 0')
const cameraAnchor = "  }, null, { timeout: 30000 })\n\n  await settleDraw()\n  await bringTargetIntoView()"
assert(source.includes(cameraAnchor), 'Could not place current-camera scale assertion')
const cameraInserted = [
  '  }, null, { timeout: 30000 })',
  '',
  '  const camera = await page.evaluate(() => {',
  "    const city = window.cc?.director?.getScene()?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('city')?.getComponent('CityPanelView')",
  '    return { zoom: city?.zoom ?? null, logicalHeight: window.cc?.view?.getVisibleSize?.()?.height ?? null }',
  '  })',
  '  const expectedZoom = viewport.height <= 360 ? 0.6 : 0.95',
  "  assert.equal(Number(camera.zoom), expectedZoom, '默认镜头缩放没有匹配当前短视口合同')",
  '  cameraDefaultZoom = { expected: expectedZoom, actual: Number(camera.zoom), logicalHeight: camera.logicalHeight, viewport }',
  '  report.cameraDefaultZoom = cameraDefaultZoom',
  '',
  '  await settleDraw()',
  '  await bringTargetIntoView()',
].join('\n')
source = source.replace(cameraAnchor, cameraInserted)
const fixtureStart = source.indexOf('  viewport, fixture: { playerId, deviceId, backend:')
const apiStart = source.indexOf('\n  apiRequests', fixtureStart)
assert(fixtureStart >= 0 && apiStart > fixtureStart)
const reportFixture = [
  '  viewport, cameraDefaultZoom: null,',
  '  fixture: { playerId, deviceId, profile: statusProfile.profile, backingStore: statusProfile.backingStore,',
  '    layout: statusProfile.layout, sourceSnapshot: path.relative(repo, statusProfilePath), sourceSnapshotSha256: statusProfileSha256,',
  "    backend: 'isolated local HTTP/WebSocket response fixture derived from test-profile in-memory snapshot',",
  "    realBackendReached: false, realPlayerDatabase: false, wechatNative: 'NO_RUN' },",
].join('\n')
source = source.slice(0, fixtureStart) + reportFixture + source.slice(apiStart)
assert(source.includes("row.id === 'stable'"))
assert(source.includes("item.id === 'bld_d347bd68_barracks'"))
assert(source.includes("row.id === 'bld_main_city'"))
assert(source.includes('Grid-12'))
writeFileSync(path.join(root, 'verify-current-camera.mjs'), source, 'utf8')

const runner = [
  "param([Parameter(Mandatory=$true)][ValidateSet('run01','run02')][string]$RunDirectory,[Parameter(Mandatory=$true)][ValidateSet(360,600)][int]$Height)",
  "$ErrorActionPreference = 'Stop'",
  "$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\\..')).Path",
  'Set-Location -LiteralPath $repo',
  '$run = Join-Path $PSScriptRoot $RunDirectory',
  "if ((Get-ChildItem -LiteralPath $run -Force).Count -ne 0) { throw 'Refusing to overwrite existing runtime evidence.' }",
  '$env:CITY_ART07_OUT = Join-Path $PSScriptRoot $RunDirectory',
  "$env:CITY_ART07_WIDTH = '960'",
  '$env:CITY_ART07_HEIGHT = [string]$Height',
  "& 'D:\\Java\\nodejs\\node20.13.0\\node.exe' --version | Set-Content -LiteralPath (Join-Path $run 'node-version.txt') -Encoding ascii",
  "& 'D:\\Java\\nodejs\\node20.13.0\\node.exe' (Join-Path $PSScriptRoot 'verify-current-camera.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $run 'runner.log')",
  '$nodeExit = $LASTEXITCODE',
  "$nodeExit | Set-Content -LiteralPath (Join-Path $run 'node-exit-code.txt') -Encoding ascii",
  'exit $nodeExit',
].join('\n') + '\n'
writeFileSync(path.join(root, 'runner.ps1'), runner, 'utf8')
console.log(JSON.stringify({ prepared: true, currentHead, artifactHead, webFileCount: manifest.length,
  manifestSha256, sourceInputs, testProfile: { playerId: profile.playerId, layout: profile.layout,
    buildings: profile.cityListResponse.data.buildings.length, targetId: profile.cityListResponse.data.buildings.find((row) => row.configId === 'barracks').id,
    targetGridNode: 'Grid-' + (targetBuilding.gridY * 6 + targetBuilding.gridX), buildOption: 'stable' },
  directory: rootRel }, null, 2))
