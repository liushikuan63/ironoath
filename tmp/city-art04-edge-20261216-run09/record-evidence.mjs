import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const dir = 'tmp/city-art04-edge-20261216-run09/north'
const report = JSON.parse(readFileSync(dir + '/report.actual.json', 'utf8'))
const png = dir + '/city-art04-edge-hit-1440x900.png'
const sha = createHash('sha256').update(readFileSync(png)).digest('hex')
const evidence = {
  task: '#2773 CITY-ART-04 registered edge base hit',
  contract: { source: 'art-src/内城场景美术_VibeCoding规格.md:186', requirement: 'each base center selects its own building; edge sample uses the leftmost registered production plate', target: { configId: report.interaction.target.configId, id: report.interaction.target.id, gridX: report.interaction.target.gridX, gridY: report.interaction.target.gridY, hitNode: report.interaction.target.hitNode } },
  provenance: { fixture: report.fixture, isolatedBuild: report.build, sourceAudit: report.sourceAudit },
  measurement: { click: report.interaction.click, hud: report.interaction.hudHit, targetBase: report.interaction.target.base },
  outcome: { selectedId: report.interaction.after.selectedId, selectedTitle: report.interaction.after.selectedTitle, techListRequestCount: report.interaction.techListRequestCount, techPanelActiveAfterClick: report.interaction.afterTechPanel.panelActive, researchLabelsAfterClick: report.interaction.afterTechPanel.labels },
  runtime: { requests: report.requests.length, fallbacks: report.fallbacks.length, deniedWrites: report.deniedWrites, blocked: report.blocked, failed: report.failed, pageErrors: report.pageErrors, consoleErrors: report.consoleErrors, cleanup: report.cleanup, runnerExitCode: 1, reportExitCode: report.exit },
  screenshot: { path: png, sha256: sha, humanReview: '研究面板覆盖主城场景；边缘工坊未进入选中详情。' },
  verdict: 'EDGE_BLOCKED_BY_HUD',
  limitations: ['Cocos hitTest and camera roundtrip pass for Grid-18.', 'TechOpenButton contains the registered edge base center and receives the click, opening research.', 'This does not prove CITY-ART-04 edge acceptance; no product source changed.', 'local fixture only; realBackend/playerDatabase/wechatNative=NO_RUN']
}
const nl = String.fromCharCode(10)
writeFileSync('tmp/city-art04-edge-20261216-run09/evidence.actual.json', JSON.stringify(evidence, null, 2) + nl)
writeFileSync('tmp/city-art04-edge-20261216-run09/visual-review.actual.json', JSON.stringify({ task: evidence.task, screenshot: evidence.screenshot, observations: ['Research modal visibly covers the city after the edge-center click.', 'Underlying siege-workshop label is visible behind the modal but no building detail selection is shown.', 'HUD overlap is a functional edge-routing failure, not a screenshot-only readability claim.'], verdict: evidence.verdict, overallAccepted: false }, null, 2) + nl)
