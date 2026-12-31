import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// node capture-perimeter.mjs <candidate> <fresh output> [height-layout ...]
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
const wallGeometry =
  "const perimeter = grid.getChildByName('Ground').getChildByName('CityPerimeter')\n" +
  "      const ramparts = perimeter.children.map(course => course.children.map(slope => slope.children.map(stone => {\n" +
  "        const sprite = stone.getComponent('cc.Sprite'), sf = sprite.spriteFrame, rect = sf.rect\n" +
  "        const events = ['touch-start', 'touch-end', 'touch-move'].filter(name =>\n" +
  "          [stone,slope,course,perimeter].some(node => node.hasEventListener(name)))\n" +
  "        return {corners:corners(stone), name:stone.name, rect:[rect.x,rect.y,rect.width,rect.height],\n" +
  "          active:stone.activeInHierarchy && sprite.enabledInHierarchy, opacity:sprite.color.a, events,\n" +
  "          texture:[sf.texture.width,sf.texture.height]}\n" +
  "      })))\n"
const probe = [
  '  cases.length = 0',
  '  assert.deepEqual(geometry.ramparts.map(course => course.length),[5,4,1,4,1,2,4])',
  '  const stones = geometry.ramparts.flat(2)',
  '  assert.ok(stones.length > 0)',
  '  for (const stone of stones) {',
  '    assert.ok(stone.active && stone.opacity > 0)',
  '    assert.equal(stone.name,"RampartStone")',
  '    assert.deepEqual(stone.events,[])',
  '    assert.deepEqual(stone.texture,[768,310])',
  '    assert.ok(stone.rect[0] + stone.rect[2] <= 312 || stone.rect[0] >= 472)',
  '  }',
  '  for (const [zone,course,x,y] of [["west",3,15,324],["east",5,982,319],["ridge",1,819,170]]) {',
  '    const [tx,ty] = workPoint(x,y)',
  '    const points = geometry.ramparts[course].flat().map(({corners:[a,b,c,d]}) => [(a[0]+c[0])/2,(a[1]+c[1])/2])',
  '      .filter(point => !blockedPoint(point) && inside(point,[0,0,...geometry.content],-3))',
  '      .map(([u,v])=>({point:[Math.round(u),Math.round(v)],d:Math.hypot(u-tx,v-ty)}))',
  '      .sort((a,b)=>a.d-b.d)',
  '    assert.ok(points.length && points[0].d < 30 * geometry.sceneScale * geometry.zoom, zone)',
  '    plan(zone,"decoration",points[0].point,null)',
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
    '  assert.equal(clicks.length,3)', '  assert.equal(clicks.filter(c => c.expected).length,0)',original.slice(d)].join('\n')
    .replace('new URL(import.meta.url)', JSON.stringify(fileURLToPath(import.meta.url)))
    .replace('const drawFrames = []',wallGeometry+'      const drawFrames = []')
    .replace('return {viewport:[innerWidth, innerHeight]', 'return {ramparts,viewport:[innerWidth, innerHeight]')
    .replace('assert.deepEqual(fresh.walls, geometry.walls)', 'assert.deepEqual(fresh.walls, geometry.walls)\n    assert.deepEqual(fresh.ramparts, geometry.ramparts)')
    .replace(/task: 'CITY-ART-04 A16 [^']+'/,"task: 'CITY-ART-04 A16 #2832 perimeter dispatch'")
  env.CITYART02_OUT = join(dest,pair)
  env.CITYART02_FIXTURE_PATH = resolve('tmp/city-art02-layouts-20261215-run02',layout+'.actual.json')
  env.CITY_H = height
  const result = spawnSync(process.execPath,['--input-type=module','-'],{input:program,env,encoding:'utf8'})
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(pair+' '+(result.stderr+result.stdout).slice(-1600))
  const report = JSON.parse(readFileSync(join(env.CITYART02_OUT,'report.actual.json'),'utf8'))
  assert.equal(report.exit,0)
  assert.equal(report.sourceAudit.runnerSha256,sha(readFileSync(fileURLToPath(import.meta.url))))
  console.log(pair,'PASS 3/3 perimeter',report.requests.length,'requests')
}
