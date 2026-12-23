import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// node capture-yard.mjs <candidate> <fresh output> [height-layout ...]
const [, , candidate, destination, ...pairs] = process.argv
const root = resolve(candidate)
const dest = resolve(destination)
const input = JSON.parse(readFileSync(join(root,'inputs.json'), 'utf8'))
assert.equal(input.length, 8)
const sha = data => createHash('sha256').update(data).digest('hex')
const fields = { CitySceneAnchors:'ANCHOR', CityPanelView:'VIEW', GuideView:'GUIDE', GameBootstrap:'BOOTSTRAP',
  GuideLayout:'LAYOUT', ArtCatalog:'CATALOG', CityPanel:'PANEL', ArtFamilies:'ART' }
const source = resolve(root, '../build-a16')
const env = { ...process.env, CITYART02_SOURCE_ROOT:source, CITYART02_WEB_ROOT:join(source,'client/build/web-mobile'),
  CITY_WRAPPER_EXIT:readFileSync(join(root,'wrapper.exit'),'utf8').trim(),
  CITY_COCOS_EXIT:readFileSync(join(root,'wrapper.log'),'utf8').match(/CocosCreator 退出码=(0|36)\b/)[1], GIT_OPTIONAL_LOCKS:'0' }
assert.equal(env.CITY_WRAPPER_EXIT,'0')
for (const row of input) {
  const relative = row.Path.replaceAll('\\','/').split('/client/assets/scripts/')[1]
  const key = fields[relative.split('/').at(-1).replace('.ts','')]
  assert.ok(key)
  const hash = row.Hash.toLowerCase()
  assert.equal(sha(readFileSync(row.Path)), hash)
  assert.equal(sha(readFileSync(join('client/assets/scripts',relative))), hash)
  env['CITY_'+key+'_SHA'] = hash
}
assert.ok(!existsSync(dest))
mkdirSync(dest)
copyFileSync(join(root,'bundle.json'),join(dest,'bundle.json'))
const targets = pairs.length ? pairs : [360,540,600].flatMap(h => ['north','south','mixed'].map(layout => h+'-'+layout))
const probe = [
  '  cases.length = 0',
  "  const drill = geometry.buildings.find(row => row.type === 'drill_ground')",
  '  assert.equal(drill.iconFrame.angle,0)',
  '  const targets = [["left",108,152,false],["right",148,156,false],["yard",75,172,false],["air",38,65,true]]',
  '  const points = targets.map(([part,x,y,clear]) => [part,x/256,y/256,clear])',
  '  const items = await sampleFrame(drill.type,drill.iconFrame,points,true)',
  '  for (const [index,item] of items.entries()) {',
  '    const [part,x,y,clear] = targets[index]',
  '    assert.equal(item.part,part)',
  '    assert.ok(Math.hypot(item.pixel[0]-x,item.pixel[1]-y) <= 6, JSON.stringify(item))',
  '    assert.ok(diamond(drill,...item.point)>1.02)',
  '    plan(drill.type,part,item.point,clear ? null : drill,item)',
  '  }',
].join('\n')
for (const pair of targets) {
  assert.match(pair,/^(360|540|600)-(north|south|mixed)$/)
  const [height,layout] = pair.split('-')
  const north = layout === 'north'
  const runner = fileURLToPath(new URL('../city-art04-a16-20261223-run02/' + (north ? 'a16-opaque136.mjs' : 'a16-wing137.mjs'),import.meta.url))
  const original = readFileSync(runner,'utf8').replaceAll('\r\n','\n')
  assert.equal(sha(original),north ? '0fbc8b610dc793e4c931e3444da1f33324cf6e4130e3bb131c51bc44dd2b0cdc' : 'd9bcf2d416b80721db96e55013e0943dc20c6c3a07a1aad26cf7835aea979f67')
  const a = original.indexOf('\n  }\n',original.indexOf('  async function sampleFrame(')) + 5
  const b = original.indexOf('  function dispatchTarget(')
  const c = original.indexOf(north ? '  // Four probes per building' : '  // 15 bases (')
  const d = original.indexOf('  assert.deepEqual(clicks.filter(row => !row.ok)')
  assert.ok(a>5 && b>a && c>b && d>c)
  // Retain scene startup, original PNG/mask checks, real dispatch and cleanup. Only replace the case list and its counts.
  const program = [original.slice(0,a), probe, original.slice(b,c),
    '  assert.equal(clicks.length,4)', '  assert.equal(clicks.filter(c => c.expected).length,3)',original.slice(d)].join('\n')
    .replace('new URL(import.meta.url)', JSON.stringify(fileURLToPath(import.meta.url)))
    .replace('const crop = frame.crop','const crop = [0,0,...sourceAudit.images[key].size]')
    .replace('Number(a.onGrid)-Number(b.onGrid) || a.d-b.d','a.d-b.d')
    .replace("if (!ok || type === 'main_city'", "if (part === 'left' || !ok || type === 'main_city'")
    .replace(/task: 'CITY-ART-04 A16 [^']+'/,"task: 'CITY-ART-04 A16 #2831 training yard pixel dispatch'")
  env.CITYART02_OUT = join(dest,pair)
  env.CITYART02_FIXTURE_PATH = resolve('tmp/city-art02-layouts-20261215-run02',layout+'.actual.json')
  env.CITY_H = height
  const result = spawnSync(process.execPath,['--input-type=module','-'],{input:program,env,encoding:'utf8'})
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(pair+' '+(result.stderr+result.stdout).slice(-1600))
  const report = JSON.parse(readFileSync(join(env.CITYART02_OUT,'report.actual.json'),'utf8'))
  assert.equal(report.exit,0)
  assert.equal(report.sourceAudit.runnerSha256,sha(readFileSync(fileURLToPath(import.meta.url))))
  console.log(pair,'PASS 3/3 drill, 1/1 air',report.requests.length,'requests')
}
