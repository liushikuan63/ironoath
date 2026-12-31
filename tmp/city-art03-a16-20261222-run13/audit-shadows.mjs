// From the project root, pass the new capture directory to audit subsequent builds.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const dir = process.argv[2] ?? fileURLToPath(new URL('.', import.meta.url))
const read = (...names) => JSON.parse(readFileSync(join(dir, ...names), 'utf8'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const review = readFileSync(join(dir, 'render-review.mjs'), 'utf8')
const roads = JSON.parse(review.match(/const roads = (\[.*\])/)[1])
assert.equal(roads.length, 8)
const segments = roads.flatMap((road, i) => road.slice(1).map(([x,y], j) => {
  const [x0, y0] = road[j]
  return { x0, y0, dx: x - x0, dy: y - y0, radius: i === 0 ? 32 : 7 }
}))
function roadClearance(x, y) {
  let margin = Infinity
  for (const { x0, y0, dx, dy, radius } of segments) {
    const t = Math.max(0, Math.min(1, ((x-x0)*dx + (y-y0)*dy) / (dx*dx + dy*dy)))
    margin = Math.min(margin, Math.hypot(x-x0-t*dx, y-y0-t*dy) - radius)
  }
  return margin
}
assert.equal(roadClearance(799,644), -32)

async function compare(page, folder, frame, height) {
  const images = ['on','off'].map(key => {
    const png = readFileSync(join(dir, folder, frame.id + '-' + key + '.png'))
    assert.equal(sha(png), frame.hashes[key])
    return png.toString('base64')
  })
  assert.equal(frame.hashes.on, frame.hashes.restored)
  return page.evaluate(async ({ images, height }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 960
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const pixels = []
    for (const data of images) {
      const img = new Image()
      img.src = 'data:image/png;base64,' + data
      await img.decode()
      if (img.width !== 960 || img.height !== height) throw new Error('Unexpected capture size')
      ctx.drawImage(img, 0, 0)
      pixels.push(ctx.getImageData(0, 0, 960, height).data)
    }
    const [on, off] = pixels
    const changed = []
    for (let p = 0; p < on.length; p += 4) {
      const r = off[p] - on[p], g = off[p+1] - on[p+1], b = off[p+2] - on[p+2]
      if (r || g || b) changed.push([(p/4)%960 + .5, Math.floor(p/3840) + .5, r+g+b])
    }
    return changed
  }, { images, height })
}

const output = []
const browser = await chromium.launch({headless:true})
try {
  const page = await browser.newPage()
  for (const height of [360,600]) for (const layout of ['partial','north']) {
    const key = height + '-' + layout
    const folder = key + '-ground'
    const reference = read(key + '-register', 'report.actual.json')
    const receipt = read(folder, 'report.actual.json')
    assert.deepEqual(receipt.sourceAudit, reference.sourceAudit)
    assert.deepEqual(receipt.build, reference.build)
    assert.equal(receipt.exit, 0)
    assert.equal(receipt.fixture.realBackendReached, false)
    assert.deepEqual(receipt.cleanup, {pageClosed:true,contextClosed:true,browserClosed:true,previewClosed:true})
    for (const field of ['deniedWrites','blocked','failed','pageErrors','consoleErrors']) assert.deepEqual(receipt[field], [])
    assert.equal(sha(readFileSync(join(dir,folder,'city.png'))), receipt.screenshot.sha256)
    const frames = read(folder,'shadows.json')
    const initial = frames[0]
    const states = layout === 'partial' ? ['build','closed','started','paused','due','cancelled','rebuilt'] : ['adjacent']
    assert.deepEqual(frames.map(f=>f.id), ['initial', ...states, 'selected','moved','refreshed','home'])
    const get = name => frames.find(f=>f.id === name)
    const g = read(folder,'geometry.json')
    const [[left,top],[right]] = g.terrain
    const ratio = (right-left)/1536
    assert.deepEqual(g.terrain, read(key + '-register','geometry.json').terrain)
    assert.equal(initial.zoom, g.zoom)
    assert.equal(initial.hashes.on, receipt.screenshot.sha256)
    assert.ok(get('selected').tiles.some(t => t.type === 'barracks' && t.selected))
    assert.ok(get('moved').adjusted && get('moved').zoom > initial.zoom)
    assert.ok(get('moved').second < get('refreshed').second)
    assert.deepEqual(get('moved').tiles, get('refreshed').tiles)
    assert.deepEqual(get('moved').hashes, get('refreshed').hashes)
    assert.ok(!get('home').adjusted && get('home').tiles.some(t => t.type === 'main_city' && t.selected))
    if (layout === 'partial') {
      assert.ok(get('build').buildMode && !get('closed').buildMode)
      assert.deepEqual(get('closed').hashes, initial.hashes)
      assert.deepEqual(get('rebuilt').hashes, initial.hashes)
      for (const name of ['started','paused','due','cancelled']) {
        const farm = get(name).tiles.find(t=>t.type === 'farm')
        assert.equal(farm.level, 0)
        assert.equal(farm.active, name !== 'cancelled')
        assert.equal(farm.hit, farm.active)
        assert.equal(farm.paused, name === 'paused')
        assert.equal(farm.due, name === 'due')
        assert.equal(farm.upgrading, name === 'started' || name === 'due')
      }
    }
    for (const frame of frames) {
      const id = key + '/' + frame.id
      assert.ok(frame.enabled && !frame.hasTouch && frame.ground >= 0 && frame.layer > frame.ground)
      assert.equal(new Set(frame.tiles.map(t=>t.key)).size,36)
      assert.ok(frame.tiles.every(t => t.index > frame.layer && t.w > 0 && t.h > 0))
      const icons = frame.tiles.filter(t=>t.active)
      const expected = { adjacent:3, cancelled:7 }[frame.id] ?? (layout === 'partial' ? 8 : 15)
      assert.equal(icons.length, expected)
      const changed = await compare(page,folder,frame,height)
      const counts = Object.fromEntries(icons.map(t=>[t.type,0]))
      let margin = Infinity
      for (const [x,y,delta] of changed) {
        const t = icons.find(tile => Math.abs(x-tile.x) <= tile.w/2 && Math.abs(y-tile.y) <= tile.h/2)
        assert.ok(t, id + ' pixel outside built plot ' + [x,y,delta])
        const base = initial.tiles.find(b=>b.key === t.key)
        const sx = (base.x - left + (x-t.x)*initial.zoom/frame.zoom)/ratio
        const sy = (base.y - top + (y-t.y)*initial.zoom/frame.zoom)/ratio
        margin = Math.min(margin, roadClearance(sx,sy))
        if (delta > 6) counts[t.type]++
      }
      assert.ok(margin > 0 && Object.values(counts).some(n=>n>0), id)
      if (frame.id === 'initial') {
        for (const type of ['main_city','barracks','farm']) assert.ok(counts[type] > 0, id + ' ' + type)
      }
      if (frame.id === 'adjacent' && height === 360) {
        assert.equal(icons.find(t=>t.type==='wall').key, '2,5')
        assert.equal(icons.find(t=>t.type==='academy').key, '0,3')
        assert.ok(!changed.some(([x,y]) => x === 335.5 && y === 229.5), 'adjacent wall got darker')
      }
      output.push({id, zoom:frame.zoom, changed:changed.length, sourceMargin:Number(margin.toFixed(4)), counts})
    }
  }
} finally {
  await browser.close()
}
assert.equal(output.length,36)
writeFileSync(join(dir,'shadow-audit.json'),JSON.stringify(output,null,2)+'\n')
console.log({frames:output.length,changed:output.reduce((n,f)=>n+f.changed,0),minRoadMargin:Math.min(...output.map(f=>f.sourceMargin))})
