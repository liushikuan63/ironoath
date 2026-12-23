// Compare registered, unselected Cocos captures of the same city before and after paving.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
const require = createRequire(resolve('package.json'))
const { PNG } = require('./node_modules/playwright-core/lib/utilsBundle.js')
const [baseline, current, ...subset] = process.argv.slice(2)
const lane = [[910, 640 + 30 * 39 / 158], [910, 660], [905, 676], [898, 692], [895, 706], [899, 723]]
function read(root, folder) {
  const data = name => JSON.parse(fs.readFileSync(join(root, folder, name + '.json'), 'utf8'))
  const geo = data('geometry'), report = data('report.actual')
  const png = fs.readFileSync(join(root, folder, 'city.png'))
  assert.equal(createHash('sha256').update(png).digest('hex'), report.screenshot.sha256)
  assert.equal(report.exit, 0)
  const image = PNG.sync.read(png)
  assert.deepEqual([image.width, image.height], geo.viewport)
  assert.equal(geo.viewAdjusted, false)
  assert.equal(geo.dpr, 1)
  return {geo, image, fixture: report.sourceAudit.fixtureSha256}
}
function measure(folder) {
  const before = read(baseline, folder), after = read(current, folder)
  assert.equal(before.fixture, after.fixture)
  const {geo, image} = after
  const geometry = g => [g.workOrigin, g.zoom, g.sceneScale, g.footprintRects, g.walls,
    g.buildings.map(b => [b.id, b.type, b.grid, b.level, b.iconCorners, b.plateCenter, b.plateHit, b.towers])]
  assert.deepEqual(geometry(geo), geometry(before.geo), folder)
  const scale = geo.sceneScale * geo.zoom / 1.536
  const route = lane.map(([x,y]) => [geo.workOrigin[0] + (x-768)*scale, geo.workOrigin[1] + (y-512)*scale])
  const widths = []
  let outside = 0, changed = 0, peakOutside = 0
  for (let y = 0; y < image.height; y++) {
    const middle = y + 0.5
    const index = route.findIndex((p,i) => i > 0 && middle >= route[i-1][1] && middle < p[1])
    let left = Infinity, right = -Infinity
    for (let x = 0; x < image.width; x++) {
      const offset = (y * image.width + x) * 4
      let delta = 0
      for (let i = offset; i < offset + 4; i++) delta = Math.max(delta, Math.abs(image.data[i] - before.image.data[i]))
      if (delta <= 2) continue
      changed++
      const nearest = Math.min(...route.slice(1).map(([x1,y1],i) => {
        const [a,b] = route[i], dx = x1 - a, dy = y1 - b
        const t = Math.max(0, Math.min(1, ((x+.5-a)*dx + (middle-b)*dy) / (dx*dx+dy*dy)))
        return Math.hypot(x+.5-a-t*dx, middle-b-t*dy)
      }))
      if (nearest > 7*scale + Math.SQRT1_2) {
        outside++
        peakOutside = Math.max(peakOutside,delta)
        continue
      }
      left = Math.min(left,x)
      right = Math.max(right,x)
    }
    if (index > 0 && middle > route[0][1]+1 && middle < route.at(-1)[1]-1) {
      const [x0,y0] = route[index-1], [x1,y1] = route[index]
      const normal = (y1-y0)/Math.hypot(x1-x0,y1-y0)
      widths.push(Math.max(0, right-left+1)*normal)
    }
  }
  widths.sort((a,b) => a-b)
  const round = n => Math.round(n*1000)/1000
  return {folder, expected:round(12*scale), median:round(widths[Math.floor(widths.length/2)]), minimum:round(widths[0]), rows:widths.length, breaks:widths.filter(n => !n).length, changed, outside, peakOutside}
}
const folders = subset.length ? subset : [360,540,600].flatMap(h => ['north-art','starter-art','mixed-wing','south-wing'].map(kind => h+'-'+kind))
const results = folders.map(measure)
console.log(JSON.stringify(results,null,2))
for (const r of results) {
  assert.ok(r.changed > 0 && r.outside === 0 && r.rows > 20 && r.breaks === 0 && Math.abs(r.expected-r.median) <= 1, JSON.stringify(r))
}
