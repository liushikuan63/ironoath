import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

const root = process.argv[2]
const paths = [[[880,342],[916,391],[969,438],[978,462],[949,495],[870,537],[813,575],[796,607],[799,644],[778,667],[696,702],[542,770],[439,817],[304,852],[171,900],[95,948]],[[225,331],[348,337],[429,354],[484,382],[531,429],[587,451],[773,494],[900,510]],[[103,535],[254,511],[354,473],[530,430]],[[254,511],[311,545],[401,585],[525,623],[639,632],[747,667]],[[801,625],[880,640],[1038,679],[1131,685],[1233,715],[1390,759]],[[947,413],[1031,389],[1143,370],[1199,325]],[[984,454],[1130,469],[1323,501],[1392,515]],[[430,354],[482,334],[547,301]]]
const cases = [540,600,360].flatMap(h => ['north','south','mixed','partial'].map(layout => h + '-' + layout))
const read = (id,file) => JSON.parse(readFileSync(path.join(root,id,file),'utf8'))
const sha = (id,file) => createHash('sha256').update(readFileSync(path.join(root,id,file))).digest('hex')
const round = x => Number(x.toFixed(4))

// Sample in source space, never more than 0.25 px between samples. Rotate the segment into each wall's frame.
function nearest([cx,cy,width,height], degrees = 0) {
  const angle = degrees*Math.PI/180, c = Math.cos(angle), s = Math.sin(angle)
  let best = { margin: Infinity }
  paths.forEach((line, index) => {
    const radius = index === 0 ? 32 : 7
    for (let j = 1; j < line.length; j++) {
      const [x,y] = line[j-1], dx = line[j][0]-x, dy = line[j][1]-y
      const n = Math.ceil(Math.hypot(dx,dy)*4)
      for (let k = 0; k <= n; k++) {
        const u=x+dx*k/n-cx, v=y+dy*k/n-cy
        const mx=Math.max(0,Math.abs(c*u+s*v)-width/2)
        const my=Math.max(0,Math.abs(c*v-s*u)-height/2)
        const margin = Math.hypot(mx,my)-radius
        if (margin < best.margin) best={margin,road:index,at:[round(u+cx),round(v+cy)]}
      }
    }
  })
  return {...best,margin:round(best.margin)}
}
const old = nearest([429*1.536,492*1.536+32,56*1.536,28*1.536])
assert.ok(old.margin<0)
const oldKeep = nearest([508*1.536,201*1.536+32,138*1.536,52*1.536])
const oldWall = nearest([413*1.536,496*1.536+32,80*1.536,32*1.536],8)
assert.ok(oldKeep.margin<0 && oldWall.margin<0)
const reference = read('600-north-register','report.actual.json')
const summaries=[]
const warnings=[]
for (const id of cases) {
  const sample = id + '-register'
  const g = read(sample,'geometry.json'), report = read(sample,'report.actual.json')
  const matrix = read(id+'-matrix','report.actual.json'), clicks = read(id+'-matrix','clicks.json')
  for (const receipt of [report,matrix]) {
    assert.equal(receipt.exit,0)
    assert.deepEqual(receipt.cleanup,{pageClosed:true,contextClosed:true,browserClosed:true,previewClosed:true})
    for (const field of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.deepEqual(receipt[field],[],id+' '+field)
    for (const field of ['anchorsSha256','primaryCityPanelViewSha256','guideSha256','bootstrapSha256','guideLayoutSha256','buildIndexSha256','buildApplicationSha256']) {
      assert.match(receipt.sourceAudit[field],/^[0-9a-f]{64}$/)
      assert.equal(receipt.sourceAudit[field],reference.sourceAudit[field])
    }
    assert.equal(receipt.sourceAudit.isolatedCityPanelViewSha256,receipt.sourceAudit.primaryCityPanelViewSha256)
    assert.equal(receipt.sourceAudit.fixtureSha256, report.sourceAudit.fixtureSha256)
    assert.equal(receipt.fixture.buildings.length,id.endsWith('-partial') ? 8 : 15)
    assert.equal(receipt.state.buildMode,false)
    assert.equal(receipt.state.zoom,g.zoom)
    assert.equal(receipt.state.referenceStage,true)
    assert.deepEqual(receipt.viewport,{width:960,height:Number(id.split('-')[0]),deviceScaleFactor:1})
    assert.equal(receipt.fixture.realBackendReached,false)
    assert.equal(receipt.state.selectedId,null)
  }
  assert.equal(sha(sample,'city.png'),report.screenshot.sha256)
  assert.deepEqual(g.canvas,[960,report.viewport.height])
  assert.deepEqual(g.content,g.canvas)
  assert.equal(g.dpr,1)
  assert.equal(g.buildings.length,report.fixture.buildings.length)
  assert.equal(new Set(g.buildings.map(b=>b.id)).size,g.buildings.length)
  assert.equal(g.viewAdjusted,false)
  assert.equal(g.zoom, id.startsWith('360') ? .6 : .95)
  assert.equal(clicks.length,g.buildings.length*2)
  const [[x,y],[right,top],[end,bottom],[left,last]] = g.terrain
  const scale = (right-x)/1536
  assert.ok(scale>0 && Math.abs((bottom-y)/1024-scale)<1e-6)
  assert.ok(Math.abs(top-y)+Math.abs(last-bottom)+Math.abs(left-x)+Math.abs(end-right)<1e-5)
  const toRect = corners => {
    const points = corners.map(([u,v])=>[(u-x)/scale,(v-y)/scale])
    const [[ax,ay],[bx,by],[cx,cy],[dx,dy]] = points
    const w=Math.hypot(bx-ax,by-ay), h=Math.hypot(dx-ax,dy-ay)
    assert.ok(w>0 && h>0 && Math.abs(ax+cx-bx-dx)+Math.abs(ay+cy-by-dy)<1e-5)
    assert.ok(Math.abs((bx-ax)*(dx-ax)+(by-ay)*(dy-ay))<1e-5)
    return [[(ax+cx)/2,(ay+cy)/2,w,h], Math.atan2(by-ay,bx-ax)*180/Math.PI]
  }
  const toSource = ([l,t,b,d])=>[(l+b/2-x)/scale,(t+d/2-y)/scale,b/scale,d/scale]
  const metrics = {foot:[],plate:[],wall:[]}
  const controls = g.hud.filter(([name,box])=>box && /Button$|^ResourcePlate|^NavBar$/.test(name))
  for(const key of ['ReturnMainCityButton','ResourceToggleButton','CollectAllButton','TechOpenButton','NavBar']) {
    assert.ok(controls.some(([name])=>name===key),id+' missing '+key)
  }
  for (const building of g.buildings) {
    const row = report.fixture.buildings.find(b=>b.id===building.id)
    assert.deepEqual(building.grid,[row.gridX,row.gridY])
    assert.equal(building.type,row.configId)
    assert.equal(building.name,row.name)
    assert.equal(building.level,row.level+'级')
    for(const kind of ['plate','icon']) {
      const [l,t,w,h]=building[kind]
      if(!(l>=0 && t>=0 && w>0 && h>0 && l+w<=960 && t+h<=g.canvas[1])) warnings.push({id,kind,building:building.type,offscreen:true})
      for(const [name,[u,v,a,b]] of controls) {
        const overlap=[Math.min(l+w,u+a)-Math.max(l,u),Math.min(t+h,v+b)-Math.max(t,v)]
        if (overlap.every(n=>n>0)) warnings.push({id,kind,building:building.type,name,overlap})
      }
    }
    for (const part of ['base','plate']) {
      const matches = clicks.filter(c=>c.expected===building.id && c.part===part)
      assert.equal(matches.length,1)
      const [click]=matches
      assert.equal(click.after.title,row.name+' Lv'+row.level)
      assert.equal(click.after.visible,true)
      assert.equal(click.after.buildMode,false)
      assert.equal(click.after.viewAdjusted,false)
      assert.equal(click.after.zoom,g.zoom)
      assert.equal(click.zoom,g.zoom)
      assert.deepEqual(click.grid,building.grid)
      const [l,t,w,h] = building.plate
      const [px,py] = part==='plate' ? [l+w/2,t+h/2] : [building.world[0],g.canvas[1]-building.world[1]]
      assert.ok(Math.hypot(click.actual[0]-px,click.actual[1]-py)<.002,id+' '+building.name+' '+part)
      assert.ok(click.ok && click.before===null && click.after.selectedId===building.id && click.after.title.includes(building.name))
    }
    assert.ok(building.active && building.texture)
    const metric={name:building.type,xy:building.grid,...nearest(toSource(building.plate))}
    metrics.plate.push(metric)
    if(metric.margin<.13) warnings.push({id,kind:'plate',...metric})
  }
  assert.equal(g.footprintRects.length,36)
  assert.equal(new Set(g.footprintRects.map(f=>f.grid.join(','))).size,36)
  assert.deepEqual(g.walls.map(w=>w.name).sort(),['CityWallEast','CityWallWest'])
  for (const [kind, objects] of [['foot',g.footprintRects],['wall',g.walls]]) {
    for (const object of objects) {
      const [rect,angle]=toRect(object.corners)
      const name = object.name ?? 'p'+object.grid[1]+object.grid[0]
      const metric={name,rect:rect.map(round),angle:round(angle),...nearest(rect,angle)}
      metrics[kind].push(metric)
      if(metric.margin<.13) warnings.push({id,kind,...metric})
    }
  }
  const nearestByKind = Object.fromEntries(Object.entries(metrics).map(([key,values])=>[key,values.sort((a,b)=>a.margin-b.margin)[0]]))
  summaries.push({id,zoom:g.zoom,buildings:g.buildings.length,clicks:clicks.length,requests:report.requests.length,fallbacks:report.fallbacks.length,sha256:report.screenshot.sha256,nearestByKind})
  console.log(id,clicks.length,...Object.values(nearestByKind).map(m=>m.name+' '+m.margin))
}
const result = {source:'city-base-v2.png, 1536x1024', units:'source pixels, excluding lane half-width', radii:[32,7],maxSamplingError:0.125,negativeControls:{academy:old,keep:oldKeep,eastWall:oldWall},clicks:summaries.reduce((n,r)=>n+r.clicks,0),summaries,warnings}
assert.equal(result.clicks,318)
console.log('Control/total/flags',old,result.clicks,warnings.length,warnings.slice(0,10))
writeFileSync(path.join(root,'registered-audit.json'), JSON.stringify(result,null,2)+'\n')
process.exitCode = warnings.length ? 1 : 0
