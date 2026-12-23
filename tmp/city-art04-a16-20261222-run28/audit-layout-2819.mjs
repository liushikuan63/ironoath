// Node 20, repository root. Replay full-size local Cocos captures and the matching HTTP fixtures.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const { PNG } = createRequire(resolve('package.json'))('./node_modules/playwright-core/lib/utilsBundle.js')
const previous = 'tmp/city-art04-a16-20261222-run27'
const current = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const hash = data => createHash('sha256').update(data).digest('hex')
const baseline = read(join(previous, '360-north-art/report.actual.json')).sourceAudit
const textures = new Map()
const roadResults = []
const failures = []
// Independent copy of the surveyed centerlines in the original 1536 by 1024 artwork.
// Measure the painted surface. The renderer reserves one more pixel around each segment.
function roadSegments(radius, points) {
  return points.slice(1).map(([endX, endY], i) => {
    const [x,y] = points[i]
    const dx = endX - x, dy = endY - y
    return { x, y, dx, dy, squared: dx * dx + dy * dy, radius: radius - 1 }
  })
}
const EAST_LANE = [
  [910, 640 + 30 * 39 / 158], [910, 660], [905, 676], [898, 692], [895, 706], [899, 723],
]
const EAST_LANE_HALF_WIDTH = 6

const REFERENCE_ROADS = [
  ...roadSegments(33, [[880, 342], [916, 391], [969, 438], [978, 462], [949, 495], [870, 537],
    [813, 575], [796, 607], [799, 644], [778, 667], [696, 702], [542, 770], [439, 817],
    [304, 852], [171, 900], [95, 948]]),
  ...roadSegments(8, [[225, 331], [348, 337], [429, 354], [484, 382], [531, 429], [587, 451], [773, 494], [900, 510]]),
  ...roadSegments(8, [[103, 535], [254, 511], [354, 473], [530, 430]]),
  ...roadSegments(8, [[254, 511], [311, 545], [401, 585], [525, 623], [639, 632], [747, 667]]),
  ...roadSegments(8, [[801, 625], [880, 640], [1038, 679], [1131, 685], [1233, 715], [1390, 759]]),
  ...roadSegments(8, [[947, 413], [1031, 389], [1143, 370], [1199, 325]]),
  ...roadSegments(8, [[984, 454], [1130, 469], [1323, 501], [1392, 515]]),
  ...roadSegments(8, [[430, 354], [482, 334], [547, 301]]),
  ...roadSegments(EAST_LANE_HALF_WIDTH + 1, EAST_LANE),
]
assert.equal(REFERENCE_ROADS.length, 48)
function distance(x, y, line) {
  const u = x - line.x, v = y - line.y
  const t = Math.min(1, Math.max(0, (u * line.dx + v * line.dy) / line.squared))
  const rx = u - line.dx * t, ry = v - line.dy * t
  return Math.sqrt(rx * rx + ry * ry) - line.radius
}
function texture(key) {
  if (textures.has(key)) return textures.get(key)
  const file = key === 'roof' ? 'map/map-alliance-building-v1' : key === 'decoration' ? 'city/city-wall-band-v1'
    : 'buildings/building-' + key.replaceAll('_', '-') + '-v1'
  const path = 'client/assets/resources/ui/generated/' + file + '.png'
  const bytes = readFileSync(path)
  const image = PNG.sync.read(bytes)
  const item = { image, uuid: read(path + '.meta').uuid, sha256: hash(bytes) }
  textures.set(key, item)
  return item
}
function measure(folder, g, audit) {
  const scale = 1.536 / (g.sceneScale * g.zoom)
  const project = ([x,y]) => [768 + (x - g.workOrigin[0]) * scale, 512 + (y - g.workOrigin[1]) * scale]
  function record(kind, name, sample) {
    let min = Infinity, index = -1, point = null, count = 0
    sample((x,y) => {
      count++
      for (let i = 0; i < REFERENCE_ROADS.length; i++) {
        const gap = distance(x,y,REFERENCE_ROADS[i])
        if (gap < min) { min = gap; index = i; point = [x,y] }
      }
    })
    assert.ok(count && Number.isFinite(min), name)
    const result = { folder, kind, name, gap: +min.toFixed(5), segment: index, point: point.map(v=>+v.toFixed(3)), count }
    roadResults.push(result)
    if (min < -0.001) failures.push(result)
  }
  function sprite(frame, key, kind, name) {
    assert.ok(frame.active && frame.loaded && frame.enabled && !frame.rotated && frame.opacity > 0, name)
    const { image, uuid, sha256 } = texture(key)
    assert.equal(frame.imageId, uuid, name)
    if (key !== 'roof') assert.equal(audit.images[key].sha256, sha256)
    const [x,y,w,h] = frame.trim ? frame.crop : [0,0,image.width,image.height]
    assert.ok(x>=0 && y>=0 && w>0 && h>0 && x+w<=image.width && y+h<=image.height)
    const [tl,tr,,bl] = frame.corners.map(project)
    const xx=(tr[0]-tl[0])/w, xy=(tr[1]-tl[1])/w, yx=(bl[0]-tl[0])/h, yy=(bl[1]-tl[1])/h
    record(kind,name,visit=>{
      for(let j=0;j<h;j++) for(let i=0;i<w;i++) {
        if(image.data[4*((j+y)*image.width+i+x)+3]<128) continue
        visit(tl[0]+xx*(i+.5)+yx*(j+.5),tl[1]+xy*(i+.5)+yy*(j+.5))
      }
    })
  }
  function boundary(kind,name,corners) {
    const points = corners.map(project)
    record(kind,name,visit=>{
      for (const [i,[x,y]] of points.entries()) {
        const [nx,ny] = points[(i+1)%points.length]
        const steps = Math.ceil(Math.hypot(nx-x,ny-y)*4)
        for (let s=0;s<steps;s++) visit(x+(nx-x)*s/steps,y+(ny-y)*s/steps)
      }
    })
  }
  for (const b of g.buildings) {
    const [x,y,w,h] = b.plate
    boundary('caption', b.type, [[x,y],[x+w,y],[x+w,y+h],[x,y+h]])
    if (b.type === 'wall') {
      assert.deepEqual(b.towers.map(t=>t.name).sort(),['GateTowerEast','GateTowerWest'])
      for (const t of b.towers) sprite(t,'wall','tower',t.name)
    } else sprite(b.iconFrame,b.type,'building',b.type)
  }
  for (const wall of g.walls) {
    sprite(wall,'decoration','wall',wall.name)
    if (wall.jamb) sprite(wall.jamb,'decoration','jamb',wall.name)
    if (wall.roof) sprite(wall.roof,'roof','roof',wall.name)
  }
  const gate = g.buildings.find(b=>b.type==='wall')
  for(const f of g.footprintRects) {
    // The wall's service plot is projected onto the open gateway. Only its two towers have pixels.
    if (gate && f.grid.join() === gate.grid.join()) continue
    boundary('foundation',f.grid.join(),f.corners)
  }
}
const reports = []
const coverage = {}
for (const h of [360,540,600]) {
  const occupied = new Set()
  for (const [layout,n,clickCount] of [['starter-art',1,15],['partial-art',8,46],['north-art',15,74],['mixed-wing',15,40],['south-wing',15,40]]) {
    const folder = h + '-' + layout
    const path = join(layout === 'partial-art' ? current : previous, folder)
    const r = read(join(path,'report.actual.json')), g = read(join(path,'geometry.json')), cs = read(join(path,'clicks.json'))
    const audit = r.sourceAudit
    assert.equal(r.exit,0,folder)
    assert.deepEqual(audit.bundle,baseline.bundle)
    for(const key of ['artSha256','panelSha256','catalogSha256','guideLayoutSha256','bootstrapSha256','guideSha256','anchorsSha256','isolatedCityPanelViewSha256','primaryCityPanelViewSha256']) assert.equal(audit[key],baseline[key],key)
    assert.deepEqual([g.viewport,g.dpr,g.viewAdjusted,g.zoom],[[960,h],1,false,h===360?.6:.95])
    assert.ok(Object.values(r.cleanup).every(Boolean) && !r.fixture.realBackendReached)
    for (const key of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.deepEqual(r[key],[])
    assert.equal(hash(readFileSync(join(path,'city.png'))),r.screenshot.sha256)
    const fixture = read(audit.fixturePath).cityListResponse.data
    assert.deepEqual(fixture.buildings,r.fixture.buildings)
    assert.deepEqual([fixture.buildings.length,fixture.buildOptions.length,g.buildings.length,g.footprintRects.length,r.state.tiles.length,cs.length],[n,15-n,n,36,36,clickCount])
    const unique = new Set(r.state.tiles.map(t=>t.gridY*6+t.gridX))
    assert.equal(unique.size,36)
    for (const tile of r.state.tiles) {
      const row = fixture.buildings.find(b=>b.gridX===tile.gridX && b.gridY===tile.gridY)
      const gate = row?.configId==='wall'
      assert.deepEqual([tile.icon,tile.labelAnchor,tile.nameplate,tile.levelLabel,tile.nameLabel,tile.towers.length], [!!row&&!gate,!!row,!!row,!!row,!!row,gate?2:0])
    }
    const buildings = []
    for (const row of fixture.buildings) {
      const grid = row.gridY*6+row.gridX
      const b = g.buildings.find(item=>item.id===row.id)
      assert.deepEqual([b.type,b.grid,b.active,b.name,b.level,b.node],[row.configId,[row.gridX,row.gridY],true,row.name,row.level+'级','Grid-'+grid])
      if (n===15) occupied.add(grid)
      for(const part of ['base','plate']) {
        const c = cs.find(c=>c.type===row.configId && c.part===part)
        assert.deepEqual([c.event.targets[0].node,c.after.selectedId,c.after.title],[(part==='base'?'Grid-':'LabelAnchor-')+grid,row.id,row.name+' Lv'+row.level])
      }
      if(row.configId==='wall') for(const part of ['west-face','east-face','west-air','east-air','old-site']) {
        const c=cs.find(item=>item.type==='wall'&&item.part===part)
        assert.equal(c.after.selectedId,part.endsWith('face')?row.id:null)
      }
      buildings.push({ grid:b.grid, name:b.name, id:b.id, level:b.level, center:b.plateCenter, plate:b.plate })
    }
    assert.ok(cs.every(c=>c.ok && c.expected===c.after.selectedId))
    measure(folder,g,audit)
    reports.push({folder, buildings, positive:cs.filter(c=>c.expected).length, negative:cs.filter(c=>!c.expected).length})
  }
  coverage[h] = [...occupied].sort((a,b)=>a-b)
  assert.deepEqual(coverage[h], Array.from({length:36},(_,i)=>i))
}
const minimum = {}
for(const item of roadResults) if(!minimum[item.kind]||minimum[item.kind].gap>item.gap)minimum[item.kind]=item
console.log(JSON.stringify({coverage, frames:reports.length, instances:reports.reduce((s,r)=>s+r.buildings.length,0), positive:reports.reduce((s,r)=>s+r.positive,0),negative:reports.reduce((s,r)=>s+r.negative,0),minimum, failures, reports, roadResults},null,2))
if (failures.length) process.exitCode=1
