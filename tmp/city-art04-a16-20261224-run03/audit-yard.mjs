// Run from the checkout with Node 20. Compare the same three saved cities and the empty starter control.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const { PNG } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle')
const [baseline, current] = process.argv.slice(2)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = (root, name) => JSON.parse(readFileSync(join(root, name)))
const parent = 'c5fa6549588229766c477348b7299865fb09944c'
const expected = json(current,'bundle.json')
const adapter = sha(readFileSync(join(current,'capture-yard.mjs')))
const artwork = readFileSync('client/assets/resources/ui/generated/buildings/building-drill-ground-v1.png')
assert.equal(sha(artwork),'f29a89645807d0bc7f662894476682e1cd0d1bd823ef2befa72cb166385dde71')
const art = PNG.sync.read(artwork)
const oldManifest = json(baseline,'acceptance.json').files
const results = []
const empty = []
const target = ['left','right','yard','air']
const drill = row => row.type === 'drill_ground'
const readCity = (root, hash) => {
  const bytes = readFileSync(join(root,'city.png'))
  assert.equal(sha(bytes),hash)
  return PNG.sync.read(bytes)
}
function compare(before, after, bounds, plate) {
  const [l,t,w,h] = bounds
  const red = [0,0]
  let changed = 0, sand = 0, outside = 0, plaque = 0
  assert.deepEqual([after.width,after.height],[before.width,before.height])
  for(let y=Math.floor(t); y<Math.ceil(Math.max(t+h,plate[1]+plate[3])); y++) {
    for(let x=Math.floor(Math.min(l,plate[0])); x<Math.ceil(Math.max(l+w,plate[0]+plate[2])); x++) {
      const u = (x+0.5-l)*256/w, v = (y+0.5-t)*256/h
      const i = (y*after.width+x)*4
      // A one- or two-level interpolation difference can occur with different dynamic atlas UVs.
      if (![0,1,2].some(c => Math.abs(before.data[i+c]-after.data[i+c])>2)) continue
      if(x>=plate[0] && x<plate[0]+plate[2] && y>=plate[1] && y<plate[1]+plate[3]) plaque++
      if (v<136 || v>203 || u<34 || u>222) outside++
      changed++
      const [r,g,b] = after.data.subarray(i,i+3)
      if (r>180 && g>130 && g>b+30) sand++
      if (r>g+55 && g<90 && r>110) red[Number(u>127)]++
    }
  }
  return { changed, sand, red, outside, plaque }
}
for(const height of [360,540,600]) {
  const starter = json(current,height+'-starter-art/geometry.json')
  assert.ok(!starter.buildings.some(b=>drill(b) || b.children.includes('DrillYard')))
  empty.push(height)
  for(const layout of ['north','south','mixed']) {
    const key = height+'-'+layout
    const name = key+(layout==='north'?'-art':'-wing')
    const root = join(current,'yard',key)
    const data = json(root,'report.actual.json')
    const defaults = json(current,name+'/report.actual.json')
    const original = json(baseline,name+'/geometry.json').buildings.find(drill)
    const row = json(root,'geometry.json').buildings.find(drill)
    const standard = json(current,name+'/geometry.json')
    assert.deepEqual(standard.buildings.find(drill),row)
    assert.deepEqual(standard.buildings.filter(b=>b.children.includes('DrillYard')).map(b=>b.id),[row.id])
    for(const field of ['grid','id','icon','plate','plateHit','tile']) assert.deepEqual(row[field],original[field])
    assert.deepEqual([data.exit,data.error,data.viewport.height],[0,null,height])
    assert.ok(Object.values(data.cleanup).length===4 && Object.values(data.cleanup).every(Boolean))
    for(const field of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.deepEqual(data[field],[])
    const a = data.sourceAudit
    assert.equal(a.runnerSha256,adapter)
    assert.equal(a.currentSourceHead,parent)
    assert.equal(a.images.drill_ground.sha256,sha(artwork))
    assert.deepEqual(a.bundle,expected)
    for(const field of ['fixtureSha256','primaryCityPanelViewSha256','isolatedCityPanelViewSha256']) {
      assert.equal(a[field],defaults.sourceAudit[field])
    }
    const points = json(root,'clicks.json')
    assert.deepEqual(points.map(c=>c.part),target)
    const [left,top,w,h] = row.icon
    const samples = points.map((c,index) => {
      const [x,y] = c.observed
      assert.deepEqual(c.observed,c.point)
      assert.deepEqual(c.point,c.sample.point)
      const [u,v] = c.sample.pixel
      assert.ok(Math.abs((x-left)*256/w-u-.5)<=.501 && Math.abs((y-top)*256/h-v-.5)<=.501)
      const alpha = art.data[(v*art.width+u)*4+3]
      assert.equal(c.sample.alpha,alpha)
      assert.deepEqual([c.ok,c.selected,c.precise,c.isolated,c.routed],[true,true,true,true,true])
      assert.deepEqual([...c.actualDiamonds,...c.actualPlates],[])
      assert.deepEqual(c.event.targets.map(t=>t.node),[c.expectedNode])
      const air = index===3
      assert.ok(air ? alpha===0 && c.expectedNode==='CityStage' : alpha>=220 && c.after.title.includes(row.name))
      assert.equal(c.after.selectedId,air ? null : row.id)
      assert.equal(c.after.visible,!air)
      return {part:c.part,point:[x,y],pixel:[u,v],alpha,node:c.expectedNode}
    })
    const old = readCity(join(baseline,name),oldManifest[name+'/city.png'])
    const currentShot = readCity(root,data.screenshot.sha256)
    const diff = compare(old,currentShot,row.icon,row.plate)
    assert.ok(diff.sand && diff.red.every(n=>n>0) && !diff.outside && !diff.plaque,key+' '+JSON.stringify(diff))
    results.push({key,diff,samples,requests:data.requests.length,fallbacks:data.fallbacks.length})
  }
}
console.log(JSON.stringify({status:'PASS',passed:results.length,positive:results.length*3,negative:results.length,empty,results},null,2))
