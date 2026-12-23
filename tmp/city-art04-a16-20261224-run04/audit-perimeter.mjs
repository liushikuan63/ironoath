// Node 20 from the checkout. Compare the C211 and C214 capture roots.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle')
const [baseline, current] = process.argv.slice(2)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = (root, name) => JSON.parse(readFileSync(join(root, name)))
const expected = json(current, 'bundle.json')
const adapter = sha(readFileSync(join(current, 'capture-perimeter.mjs')))
const manifest = json(baseline, 'acceptance.json').files
const artwork = 'client/assets/resources/ui/generated/city/'
const source = readFileSync(artwork + 'city-wall-band-v1.png')
const wall = PNG.sync.read(source)
const terrain = readFileSync(artwork + 'city-base-v2.png')
assert.equal(sha(terrain), '2acbc87fedbef5bc84c038140b51c341761c70046b3ded9cc28f7aef048bc7bf')
assert.equal(sha(source), '2e30c6e74aef8376d567e48c63b069c0775f7e59ef8a2971c0b5bc0c192337ee')
const base = PNG.sync.read(terrain)
const results = []
const starters = []
const targets = [['west', 3], ['east', 5], ['ridge', 1]]
const readCity = (root, hash) => {
  const bytes = readFileSync(join(root, 'city.png'))
  assert.equal(sha(bytes), hash)
  return PNG.sync.read(bytes)
}
function bounds(points) {
  const xs = points.map(p=>p[0]), ys = points.map(p=>p[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
function nearest(walls, boxes) {
  return Math.min(...walls.flatMap(([l,t,r,b])=>boxes.map(([x,y,u,v])=>Math.max(x-r,y-b,l-u,t-v))))
}
// Cyan around the foot of a wall flags water on the reference image. Use only the two northern ridges.
function waterCount(x, y) {
  let blue = 0
  for (let u = Math.round(x)-3; u <= Math.round(x)+3; ++u) {
    for (let v = Math.round(y)-3; v <= Math.round(y)+3; ++v) {
      const i = 4 * (Math.round(1.536*v+32)*base.width + Math.round(1.536*u))
      const [r,g,b] = base.data.subarray(i,i+3)
      if (b>r+12 && b>g+5 && b>73) blue++
    }
  }
  return blue
}
function coast(geometry) {
  const [ox,oy] = geometry.workOrigin, z = geometry.sceneScale*geometry.zoom
  const local = ([x,y]) => [500+(x-ox)/z, 312.5+(y-oy)/z]
  return geometry.ramparts.slice(0,2).map(course => {
    let samples = 0, wet = 0, peak = 0
    for (const pieces of course) {
      const [x,y] = local(pieces[0].corners[3])
      const [a,b] = local(pieces.at(-1).corners[2])
      // Each course overlaps the next by half a design pixel.
      const length = Math.hypot(a-x,b-y)
      const steps = Math.ceil(length-.5)
      for (let i = 0; i <= steps; ++i) {
        const t = i / steps * (length-.5)/length
        const blues = waterCount(x+t*(a-x), y+t*(b-y))
        samples++
        peak = Math.max(blues, peak)
        if (blues > 49*.18) wet++
      }
    }
    return { samples, wet, peak }
  })
}
function compare(old, image, geometry) {
  const { width, height } = image
  assert.deepEqual([width,height],[old.width,old.height])
  const changed = new Set(), plates = new Set(), seen = new Set()
  for (let p=0; p<width*height; p++) {
    if ([0,1,2].some(c=>Math.abs(old.data[4*p+c]-image.data[4*p+c])>2)) changed.add(p)
  }
  const visit = ([l,t,r,b], margin, points) => {
    for (let y=Math.max(0,Math.floor(t-margin)); y<Math.min(height,Math.ceil(b+margin)); ++y) {
      for (let x=Math.max(0,Math.floor(l-margin)); x<Math.min(width,Math.ceil(r+margin)); ++x) {
        const p = y*width+x
        if (changed.has(p)) points.add(p)
      }
    }
  }
  // Include the 5.5-unit side walk and half a unit of raster margin.
  const courses = geometry.ramparts.map(course=>{
    const hits = new Set()
    for (const stone of course.flat()) visit(bounds(stone.corners), 6*geometry.zoom*geometry.sceneScale, hits)
    for (const p of hits) seen.add(p)
    return hits.size
  })
  for (const {plate:[x,y,w,h]} of geometry.buildings) visit([x,y,x+w,y+h],0,plates)
  assert.ok(courses.every(n=>n>0))
  assert.equal(plates.size,0)
  assert.equal(changed.size,seen.size)
  return { changed:changed.size, courses, outside:changed.size-seen.size, plaques:plates.size }
}
function verifyClick(c, course, before, after) {
  const [x,y] = c.observed
  assert.deepEqual(c.observed,c.point)
  assert.deepEqual([c.ok,c.selected,c.precise,c.isolated,c.routed],[true,true,true,true,true])
  assert.deepEqual([...c.actualDiamonds,...c.actualPlates],[])
  assert.deepEqual(c.event.targets.map(t=>t.node),['CityStage'])
  assert.deepEqual([c.expected,c.after.selectedId,c.after.visible,c.after.buildMode],[null,null,false,false])
  const pixels = []
  for (const {corners:[a,b,,d]} of course.flat()) {
    const u = (x-a[0])/(b[0]-a[0]), v = (y-a[1]-u*(b[1]-a[1]))/(d[1]-a[1])
    if (u>=0 && u<1 && v>=0 && v<1) pixels.push([Math.floor(u*304),88+Math.floor(v*215)])
  }
  assert.equal(pixels.length,1)
  const [u,v] = pixels[0]
  const alpha = wall.data[4*(v*wall.width+u)+3]
  const at = 4*(y*after.width+x)
  const delta = Math.max(...[0,1,2].map(i=>Math.abs(before.data[at+i]-after.data[at+i])))
  assert.ok(alpha>=220 && delta>2)
  return { zone:c.type, point:c.point, pixel:[u,v], alpha, delta, target:c.expectedNode }
}
for (const height of [360,540,600]) {
  const key = height+'-starter-art'
  const starter = json(current,key+'/geometry.json')
  assert.deepEqual(starter.buildings.map(b=>b.type),['main_city'])
  assert.deepEqual(starter.buildings.flatMap(b=>b.towers),[])
  assert.equal(starter.walls.length,4)
  const reference = json(current,'perimeter/'+height+'-north/geometry.json')
  for (const field of ['workOrigin','sceneScale','zoom']) assert.deepEqual(starter[field],reference[field])
  const original = readCity(join(baseline,key),manifest[key+'/city.png'])
  const shot = readCity(join(current,key),json(current,key+'/report.actual.json').screenshot.sha256)
  starters.push({height, ...compare(original,shot,{...starter,ramparts:reference.ramparts})})
  for (const layout of ['north','south','mixed']) {
    const pair = height+'-'+layout
    const name = pair+(layout==='north'?'-art':'-wing')
    const root = join(current,'perimeter',pair)
    const report = json(root,'report.actual.json')
    const defaults = json(current,name+'/report.actual.json')
    const g = json(root,'geometry.json')
    const original = json(baseline,name+'/geometry.json')
    const standard = json(current,name+'/geometry.json')
    for (const field of ['buildings','walls','footprintRects','workOrigin','sceneScale','zoom']) {
      assert.deepEqual(g[field],original[field])
      assert.deepEqual(g[field],standard[field])
    }
    assert.equal(g.buildings.length,15)
    assert.equal(g.footprintRects.length,36)
    assert.equal(g.walls.length,4)
    assert.deepEqual(g.buildings.flatMap(b=>b.towers).map(t=>t.name),['GateTowerWest','GateTowerEast'])
    assert.deepEqual([report.exit,report.error,report.viewport.height],[0,null,height])
    assert.ok(Object.values(report.cleanup).length===4 && Object.values(report.cleanup).every(Boolean))
    for (const field of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.deepEqual(report[field],[])
    const a = report.sourceAudit
    assert.equal(a.runnerSha256,adapter)
    assert.equal(a.currentSourceHead,'6731a71ccb848fbb915d485921d97eedbf48f826')
    assert.equal(a.images.decoration.sha256,sha(source))
    assert.deepEqual(a.bundle,expected)
    for (const field of ['fixtureSha256','primaryCityPanelViewSha256','isolatedCityPanelViewSha256']) {
      assert.equal(a[field],defaults.sourceAudit[field])
    }
    assert.deepEqual(g.ramparts.map(c=>c.length),[5,4,1,4,1,2,4])
    const pieces = g.ramparts.flat(2)
    assert.equal(pieces.length,75)
    for (const stone of pieces) {
      assert.ok(stone.active && stone.opacity>0 && stone.name==='RampartStone')
      assert.deepEqual(stone.events,[])
      assert.deepEqual(stone.rect,[0,88,304,215])
      assert.deepEqual(stone.texture,[768,310])
      const [a,b,c,d] = stone.corners
      assert.ok(Math.abs(a[0]-d[0])<.001 && Math.abs(b[0]-c[0])<.001)
      assert.ok(Math.abs(Math.hypot(b[0]-a[0],b[1]-a[1])/(d[1]-a[1])-304/215)<.001)
    }
    const walls = pieces.map(p=>bounds(p.corners))
    const plotGap = nearest(walls,g.footprintRects.map(p=>bounds(p.corners)))
    const plaqueGap = nearest(walls,g.buildings.map(({plate:[x,y,w,h]})=>[x,y,x+w,y+h]))
    assert.ok(plotGap>=2 && plaqueGap>=2)
    const land = coast(g)
    assert.ok(land.every(s=>s.samples>300 && s.wet===0), JSON.stringify(land))
    const old = readCity(join(baseline,name),manifest[name+'/city.png'])
    const image = readCity(root,report.screenshot.sha256)
    const points = json(root,'clicks.json')
    assert.deepEqual(points.map(c=>c.type),targets.map(t=>t[0]))
    const samples = points.map((c,i)=>verifyClick(c,g.ramparts[targets[i][1]],old,image))
    const diff = compare(old,image,g)
    results.push({pair, pieces:pieces.length, plotGap, plaqueGap, land, samples, diff, fallbacks:report.fallbacks.length})
  }
}
assert.equal(results.length,9)
console.log(JSON.stringify({status:'PASS',passed:results.length, clicks:results.flatMap(r=>r.samples).length,
  plotGap:Math.min(...results.map(r=>r.plotGap)), plaqueGap:Math.min(...results.map(r=>r.plaqueGap)),
  results, starters},null,2))
