import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const CRLF = String.fromCharCode(13, 10)
const LF = String.fromCharCode(10)
const nl = text => text.includes(CRLF) ? CRLF : LF
function replaceCurrentBlock(file, startPrefix, endMarker, lines) {
  const full = path.join(root, file)
  const text = readFileSync(full, 'utf8')
  const start = text.indexOf(startPrefix)
  const end = text.indexOf(endMarker, start + startPrefix.length)
  assert.ok(start >= 0 && end > start, file + ': expected current block markers')
  const separator = nl(text)
  const replacement = lines.join(separator) + separator + separator
  writeFileSync(full, text.slice(0, start) + replacement + text.slice(end))
}
function replaceAppendedLine(file, prefix, newLine) {
  const full = path.join(root, file)
  const text = readFileSync(full, 'utf8')
  const separator = nl(text)
  const lines = text.split(LF).map(line => line.endsWith(String.fromCharCode(13)) ? line.slice(0, -1) : line)
  const indices = lines.map((line, index) => line.startsWith(prefix) ? index : -1).filter(index => index >= 0)
  assert.equal(indices.length, 1, file + ': expected one new appended row')
  lines[indices[0]] = newLine
  writeFileSync(full, lines.join(separator))
}

const queue = [
  '[CURRENT #2775 CITY-ART-04 高塔命中：按 A16 原图复核，真实主城 p33 没有合法后景基座相交]',
  '唯一writer 01a267e7-3609-79f1-bc30-9f79fc27f216；branch codex/actionable-main-20261205；阶段起点HEAD 59108544c46793d562233b2bbe44c07b9e59aa40；Goal active；无产品源码修改，不push。',
  '用户附件与 art-src/generated/concepts/a16-city-composition/a16-city-composition-v0-raw.png 完全同哈希 aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70（1792x1024）。A16意图为中央高台主堡、环墙/城门、主轴路、市集与周围分区；它是概念稿，不是运行截图。当前 city-base-v2（SHA 2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf）是ground-only，截图未见环墙、城门或集市建筑；整体构图仍未验收。',
  '复用 #2767 normal test-profile/in-memory north HTTP 夹具与 #2774 冻结 Cocos：1440x900/logical960x600/zoom0.95 run04、960x360/logical960x360/zoom0.6 run05、1280x720/logical960x540/zoom0.95 run08 均主城→仓库→主城，exit0，命中/ID/标题/状态读回正确；每次21 loopback/8 fallback、错误0、cleanup全true。run07保留量具首红 540 !== 600（页面已载入，无验收截图；failure-state.png诊断图SHA bd7c84bf64119e377f3a6b2496d1849373d17345937054a01533011794c8e270，清理全true）。',
  '三视口实际主城均为(3,3)，后景4格中心均不在主城Sprite UITransform内；16:9最近p41/(4,1)距离157.404 CSS px。CityPanelViewBuildEntry.test.ts:2770,2829-2832 将main_city注入非p33合成重叠格并直接dispatch图标，仅证一般handler几何，不代表正常服务状态或Cocos顶层事件。#2770已单独实测stable/barracks普通重叠。A16原热区表p33为civic，现CitySceneAnchors.ts:93改为crown；数值锚点需后续对齐。',
  '证据 tmp/city-art04-tall-20261216-run06/{evidence.actual.json,visual-review.actual.json,design-reference-review.actual.json}；16:9运行报告/三截图在run08；首红在run07。CITY-ART-04高塔样例及整体视觉均保持OPEN。候选04 REJECTED_VISUAL、p54 102PASS/1FAIL、strict G01/B09 FAIL、runtime 8完整/2PARTIAL/1SKIP/exit2、研究预算0、#2749 exit1/PARTIAL_NOT_ACCEPTED、旧经济二进制A/B未核实、realBackend/playerDatabase/wechatNative=NO_RUN不变。',
  '下一项 #2776：转规格 CITY-ART-07 的建造/升级中/可收取/暂停/资源不足视觉状态合同，使用正常 test-profile 状态源，不接真实服务；随后 #2777 按A16原图与现ground-only舞台核对静态环墙/城门/集市及p33锚点文档漂移，先做有界合同审查。'
]
replaceCurrentBlock('.qoder-work-queue.md', '[CURRENT #2775', '[PRIOR #2774', queue)

const handoff = [
  '[CURRENT #2775 CITY-ART-04 tall main-city rear-base feasibility, reviewed against the original A16 composition]',
  'Sole writer: thread 01a267e7-3609-79f1-bc30-9f79fc27f216; branch codex/actionable-main-20261205; stage-base HEAD 59108544c46793d562233b2bbe44c07b9e59aa40; Goal active. Local exact-path commit only, no push; no product source was changed.',
  'The user attachment is byte-identical to art-src/generated/concepts/a16-city-composition/a16-city-composition-v0-raw.png (1792x1024; SHA256 aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70). A16 depicts a high central keep, ring boundary/gate, an axial road, market/plaza and surrounding districts. The project marks it as a spatial concept, not a runtime screenshot/asset. Current city-base-v2.png is a ground-only 1536x1024 terrain-and-road stage (SHA256 2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf; ArtFamilies.ts:22-24); the inspected Cocos image has no continuous ring wall, gate structure or market buildings, so the broader composition gate stays open.',
  'The companion A16 map has p33 (3,3) in civic at display (560,366) (A16_构图与锚点方案.md:56; make-a16-diagrams.mjs:66). Current client projection instead defines p33 as crown at (495,270), the real main-city base (CitySceneAnchors.ts:93). The concept guides overall composition; exact anchors have evolved and require a later reconciliation, not a pixel coordinate inferred from the concept image.',
  'Reused the #2767 normal test-profile/in-memory north HTTP fixture (15 actual buildings; main_city at (3,3), warehouse at (4,1); SHA f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2) and the #2774 frozen Cocos Creator 3.8.7 bundle (isolated HEAD 2bffb6ba682b64735d616d49b598dbd1a7f70298; CityPanelView SHA ac74324c74f76ffb6c73041f5c2ccc4eee0b08b2e45353afc4ce6fb98e1d41ea). No bundle rebuild or product-source change.',
  'run04 1440x900 (logical 960x600, zoom0.95), run05 960x360 (logical960x360, zoom0.6), and run08 1280x720 (logical960x540, zoom0.95) each performed main_city→warehouse→main_city. All three exited0; each had 21 local requests/8 fixture fallbacks, zero denied/blocked/failed/page/console errors, and page/context/browser/preview cleanup all true. Actual IDs/titles/statuses matched the HTTP fixture. The 16:9 final screenshot SHA256 is 648c0772c78587f7c0da90d0dbdd9191431b9197ff24374a279aa4ec605ad107; all three 16:9 state screenshots are in run08.',
  'run07 is preserved as a harness red: after 21 requests, no page errors, and successful cleanup, the verifier expected logical height600 but Cocos correctly reported540 (exact error: Expected values to be strictly equal: 540 !== 600); it produced no acceptance screenshot; the failure handler saved diagnostic failure-state.png (SHA256 bd7c84bf64119e377f3a6b2496d1849373d17345937054a01533011794c8e270) for visual review. run08 changed only that new-copy viewport expectation and then passed.',
  'In the actual current anchor projection, main_city p33 is at work-view (495,270). Its four rear siblings are (1,0),(0,0),(4,1),(4,0); in the 16:9 report all four centers lie outside the actual main-city icon UITransform rectangle. The nearest is p41/(4,1), 157.404 CSS px outside; the same no-intersection result held at 1440x900 and 960x360. This is bounded evidence for the fixed current projection, not arbitrary future maps. The active main-city size cap is 300 work-view units (CitySceneAnchors.ts:333-350); source projection uses a shared CityStage transform (CitySceneAnchors.ts:270; CityPanelView.ts:866,958).',
  'Important static-test boundary: CityPanelViewBuildEntry.test.ts:2770 excludes p33 while choosing a generic overlapping pair; lines 2778-2785 synthesize rows on those cells; lines 2829-2845 mount main_city on the arbitrary front tile and directly dispatch to the icon. This verifies handler geometry but is not a legal server state with main_city fixed at p33 and does not exercise native Cocos topmost input. The earlier #2770 stable/barracks runtime covers one real non-tower overlap; it cannot be relabeled as the main-city tall sample.',
  'run04/run05/run08 are three bounded real-runtime viewport checks; no legal main-city rear-base sample exists in them. Preserve run01/02/03 earlier harness reds and run07. Do not fabricate a snapshot or move p33. CITY-ART-04, CITY-ART-01/overall visual and project acceptance remain open. Evidence: tmp/city-art04-tall-20261216-run06/evidence.actual.json, visual-review.actual.json, design-reference-review.actual.json; run07 first red and run08 reports/screenshots.',
  'Persistent boundaries: candidate04 REJECTED_VISUAL, p54 102PASS/1FAIL, strict G01/B09 FAIL, runtime 8 complete/2 PARTIAL/1 SKIP/exit2, research budget0, #2749 exit1/PARTIAL_NOT_ACCEPTED, old economic binary A/B unverified, realBackend/playerDatabase/wechatNative=NO_RUN. No sealed gate replay.',
  'Next #2776: CITY-ART-07 normal test-profile status-visual contract. Then #2777: bounded A16 composition vs ground-only current stage review, including the p33 anchor-map divergence; no concept image may substitute for runtime evidence.'
]
replaceCurrentBlock('tmp/handoff-after04/HANDOFF.md', '[CURRENT #2775', '[PRIOR #2774', handoff)

const dev = '| #2775 CITY-ART-04 主城高塔/后景基座可用性 | 待本地提交（已验证，无推送） | A16原图逐项复核；三视口正常服务夹具/Cocos主城→仓库→主城，9/9命中读回正确；16:9 1280x720/logical960x540/zoom0.95 exit0，21请求/8 fallback，错误0/cleanup全true；4个后景格中心均在主城图标外，最近p41距离157.404 CSS px | tmp/city-art04-tall-20261216-run06/evidence.actual.json、visual-review.actual.json、design-reference-review.actual.json；run07首红、run08报告与三截图 | 附件与A16原图SHA256 aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70。现runtime底图ground-only，缺环墙/城门/集市；旧#2754静态高塔测试把main_city放到非p33合成格，不是合法状态。CITY-ART-04及总体视觉/项目继续开放。下一项#2776状态视觉，后续#2777对齐A16空间意图与现舞台。 |'
replaceAppendedLine('待完善收口_VibeCoding开发包.md', '| #2775 CITY-ART-04', dev)

const closeout = '| 2775 | CITY-ART-04 主城高塔/后景基座样例可用性 | A16原图核对后，主城真实固定于p33/(3,3)。run04 1440x900、run05 960x360、run08 1280x720均主城→仓库→主城，9/9 Cocos命中及服务ID/标题/状态读回正确，exit0；21本地请求/8 fallback每视口，错误0、cleanup成功。16:9 逻辑960x540，4个实际后景基座均在主城UITransform外，最近p41相距157.404 CSS px。 | tmp/city-art04-tall-20261216-run06/evidence.actual.json、visual-review.actual.json、design-reference-review.actual.json；run07首红、run08报告及PNG | 用户附件与A16原图同哈希 aaabb34cabeb2f4fc6055ad9dc08d8d80186d64609b2a36cffdab7e794fceb70；原图包含主堡、环墙/城门/主轴/集市，现city-base-v2仅地形道路。静态#2754把main_city放在非p33合成重叠格，不可替代真实样例。CITY-ART-04及整体视觉未通过；run01/02/03/07量具红保留。#2776继续CITY-ART-07，后续#2777对齐A16舞台。 |'
replaceAppendedLine('收口清单.md', '| 2775 | CITY-ART-04', closeout)

console.log('Updated only the uncommitted #2775 current blocks and newly appended #2775 rows in four ledgers.')