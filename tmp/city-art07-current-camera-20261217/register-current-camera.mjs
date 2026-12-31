import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const repo = process.cwd()
const root = path.resolve(repo, 'tmp/city-art07-current-camera-20261217')
const head = 'f11df88e890b1521297df3b49378718ee1788a9a'
const actualHead = (await import('node:child_process')).execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
assert.equal(actualHead, head)
const currentQueue = [
  '[CURRENT #2776 CITY-ART-07 current-camera grayscale status regression at short viewports]',
  '唯一writer 01a267e7-3609-79f1-bc30-9f79fc27f216；branch codex/actionable-main-20261205；阶段起点HEAD f11df88e890b1521297df3b49378718ee1788a9a；Goal active；当前仅更新验收夹具，无产品源码修改、不接真实服务、不push。',
  '合同 art-src/内城场景美术_VibeCoding规格.md §A19/CITY-ART-07：空地建造、升级中、可收取、暂停、资源不足五态，转灰度后仍须能由形状/文字辨识。',
  '#2743/#2744 的旧合同结果已通过并封存：旧镜头 1440x900 五态，以及 960x360/600 的20张灰度图；不要重跑原套件。这里只把旧证据作基线。',
  '新增理由：#2760 e78d50154778bdd5ed0385243683cb3bd202c7ba 与 #2761 613e57e1c6c2d22b210ef762bef531d63e237f7b 后，默认镜头变为高<=360时0.6、高<=600时0.95；本轮只检查这两个已改变的视口。',
  '复用 #2775 已验当前 Cocos Creator 3.8.7 web输出：来源 HEAD 2bffb6ba682b64735d616d49b598dbd1a7f70298；三项运行输入与当前源码哈希一致；构建wrapper exit0/raw36/missing-invalid0；不再构建。',
  '用 #2767 的 test profile/in-memory partial 八建筑快照派生状态；浏览器只拦截本地HTTP/WS响应，不启动/访问真实后端或玩家库；target bld_d347bd68_barracks at Grid-12，资源不足请求用stable。',
  '每视口须断言默认缩放0.6/0.95，完成五态实际Cocos点击与彩色/灰度截图；记录API/console/failed/blocked和清理状态并逐张目视。保留旧工具红，不把fixture结果写成真机/生产通过。',
  'p54、road-axis、严格门、旧预算、#2748/#2749 与 candidate04 状态均不重跑、不更改；本阶段后续 #2777 做有界A16构图/锚点文档审查。',
]
const priorCommit = 'f11df88e890b1521297df3b49378718ee1788a9a'
const docs = [
  { path: '.qoder-work-queue.md', marker: '[PRIOR #2774', header: '[PRIOR #2775 COMPLETED — CITY-ART-04 tall main-city evidence; local commit f11df88e]', last: '#2775 completed in local commit f11df88e890b1521297df3b49378718ee1788a9a; #2776 current-camera regression is the new active pointer above; #2777 A16 review follows.' },
  { path: 'tmp/handoff-after04/HANDOFF.md', marker: '[PRIOR #2774', header: '[PRIOR #2775 COMPLETED — CITY-ART-04 tall main-city feasibility, local commit f11df88e890b1521297df3b49378718ee1788a9a]', last: '#2775 closed in local commit f11df88e890b1521297df3b49378718ee1788a9a. Current #2776 is a post-camera-change A19 regression restricted to 960x360 and 960x600; #2777 follows for the bounded A16 composition review.' },
]
const fileReports = []
for (const spec of docs) {
  const original = readFileSync(path.resolve(repo, spec.path), 'utf8')
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const hadFinalNewline = original.endsWith('\n')
  const lines = original.split(/\r?\n/)
  const markerIndex = lines.findIndex((line, index) => index > 0 && line.startsWith(spec.marker))
  assert(markerIndex > 2, 'Could not find prior #2774 block in ' + spec.path)
  const prior = lines.slice(0, markerIndex - 1)
  const priorRest = lines.slice(markerIndex)
  assert(prior[0].startsWith('[CURRENT #2775'))
  prior[0] = spec.header
  prior[1] = prior[1].replace(/阶段起点HEAD 59108544c46793d562233b2bbe44c07b9e59aa40|stage-base HEAD 59108544c46793d562233b2bbe44c07b9e59aa40/, 'closed by local commit ' + priorCommit)
  prior[prior.length - 1] = spec.last
  const outputLines = [...currentQueue, '', ...prior, '', ...priorRest]
  const output = outputLines.join(eol) + (hadFinalNewline ? eol : '')
  const backup = path.join(root, path.basename(spec.path) + '.before-2776.md')
  assert(!existsSync(backup), 'Refusing to overwrite source ledger backup')
  writeFileSync(backup, original, 'utf8')
  writeFileSync(path.resolve(repo, spec.path), output, 'utf8')
  fileReports.push({ path: spec.path, beforeSha256: createHash('sha256').update(original).digest('hex'),
    afterSha256: createHash('sha256').update(output).digest('hex'), currentBlockLines: currentQueue.length })
}
writeFileSync(path.join(root, 'register-current-camera.actual.json'), JSON.stringify({
  updatedAtUtc: new Date().toISOString(), currentHead: actualHead, activeTask: '#2776 CITY-ART-07 A19 current-camera grayscale status regression',
  priorTaskCommit: priorCommit, noSourceChanges: true, noPush: true, documents: fileReports,
}, null, 2) + '\n', 'utf8')
console.log(JSON.stringify(fileReports, null, 2))
