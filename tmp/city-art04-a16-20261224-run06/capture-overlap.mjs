import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, copyFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// node capture-overlap.mjs <candidate> <fresh output> [height ...]
const [, , candidate, destination, ...heights] = process.argv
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
const targets = heights.length ? heights : ['360','540','600']
const probe = `  const mill = geometry.buildings.find(b => b.type === 'lumber_camp')
  const stable = geometry.buildings.find(b => b.type === 'stable')
  // One integral row crosses both transparent icon margins, the label edge and the tile edge.
  const y = Math.ceil(stable.icon[1])
  const right = box => Math.floor(box[0] + box[2])
  const lastLabel = right(mill.plateHit)
  const lastGrid = right(mill.tile)
  assert.ok(lastLabel + 1 < lastGrid)
  const rows = [
    ['plate', lastLabel, mill, mill.node.replace('Grid-', 'LabelAnchor-')],
    ['outside-plate', lastLabel + 1, null, mill.node],
    ['last-grid', lastGrid, null, mill.node],
    ['stage', lastGrid + 1, null, 'CityStage'],
  ]
  for (const [part, x, selected, route] of rows) {
    const point = [x, y]
    assert.ok(geometry.buildings.every(b => diamond(b, x, y) > 1))
    assert.equal(inside(point, mill.plateHit), Boolean(selected))
    assert.equal(inside(point, mill.tile), route !== 'CityStage')
    const pixels = []
    for (const row of [mill, stable]) {
      const frame = row.iconFrame
      assert.equal(frame.trim, false)
      assert.equal(row.iconScaleX, 1)
      assert.ok(inside(point, row.icon))
      const [l,t,w,h] = row.icon
      const [width,height] = sourceAudit.images[row.type].size
      const pixel = [Math.floor((x-l)*width/w), Math.floor((y-t)*height/h)]
      const alpha = await page.evaluate(async ({ url, pixel }) => {
        const image = new Image()
        image.src = url
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0)
        return context.getImageData(pixel[0], pixel[1], 1, 1).data[3]
      }, { url: images.get(row.type), pixel })
      assert.equal(alpha, 0, part + ' ' + row.type)
      checkMask(row.type, {pixel, alpha})
      pixels.push({type:row.type, pixel, alpha})
    }
    plan(mill.type, part, point, selected, {pixels, route})
  }
  // Positive controls on each silhouette prevent two empty or disabled sprites from passing.
  for (const row of [mill, stable]) {
    const [sample] = await sampleFrame(row.type, row.iconFrame, [['face', ...spots[row.type], false]], true)
    plan(row.type, 'face', sample.point, row, sample)
  }`
const runner = fileURLToPath(new URL('../city-art04-a16-20261224-run05/a16-opaque136.mjs',import.meta.url))
const original = readFileSync(runner,'utf8').replaceAll('\r\n','\n')
assert.equal(sha(original),'0fbc8b610dc793e4c931e3444da1f33324cf6e4130e3bb131c51bc44dd2b0cdc')
const a = original.indexOf('\n  }\n',original.indexOf('  async function sampleFrame(')) + 5
const b = original.indexOf('  function dispatchTarget(')
const c = original.indexOf('  // Four probes per building')
const d = original.indexOf('  assert.deepEqual(clicks.filter(row => !row.ok)')
assert.ok(a>5 && b>a && c>b && d>c)
// Only adjust the case list, the screenshot selection and expected counts. Retain all dispatch checks.
const program = [original.slice(0,a), probe, original.slice(b,c),
  '  assert.equal(clicks.length,6)',
  '  assert.equal(clicks.filter(c => c.expected).length,3)',
  '  for (const c of clicks.slice(0,4)) assert.equal(c.event.targets[0].node,c.sample.route)',
  original.slice(d)].join('\n')
  .replace('new URL(import.meta.url)', JSON.stringify(fileURLToPath(import.meta.url)))
  .replace(/if \(!ok \|\| type === 'main_city'[\s\S]*?\) \{\n      await page.screenshot/, '{\n      await page.screenshot')
  .replace(/task: 'CITY-ART-04 A16 [^']+'/ ,"task: 'CITY-ART-04 A16 #2834 overlap and label edges'")
assert.ok(program.includes('const lastLabel') && !program.includes('if (!ok || type'))
for (const height of targets) {
  assert.match(height,/^(360|540|600)$/)
  env.CITYART02_OUT = join(dest,height)
  env.CITYART02_FIXTURE_PATH = resolve('tmp/city-art02-layouts-20261215-run02/north.actual.json')
  env.CITY_H = height
  const result = spawnSync(process.execPath,['--input-type=module','-'],{input:program,env,encoding:'utf8'})
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(height+' '+(result.stderr+result.stdout).slice(-1600))
  const report = JSON.parse(readFileSync(join(env.CITYART02_OUT,'report.actual.json'),'utf8'))
  assert.equal(report.exit,0)
  assert.equal(report.sourceAudit.runnerSha256,sha(readFileSync(fileURLToPath(import.meta.url))))
  console.log(height, 'PASS 6/6 overlap', report.requests.length,'requests')
}
