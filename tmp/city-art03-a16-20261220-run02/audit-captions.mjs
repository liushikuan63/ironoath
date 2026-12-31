// 在项目根目录执行 node <本文件> <证据目录>，输入来自 Cocos 3.8.7 Web Mobile 的真实节点和截图。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const root = process.argv[2]
const read = (...parts) => JSON.parse(readFileSync(join(root, ...parts), 'utf8'))
const digest = (...parts) => createHash('sha256').update(readFileSync(join(root, ...parts))).digest('hex')
const inputs = read('inputs.json')
const fields = ['anchorsSha256', 'primaryCityPanelViewSha256', 'guideSha256', 'bootstrapSha256', 'guideLayoutSha256', 'catalogSha256']
assert.equal(inputs.length, fields.length)
assert.equal(read('wrapper.exit'), 0)
let captions = 0
let bands = 0
let homes = 0
for (const height of [360, 540, 600]) {
  let minName = Infinity
  let minLevel = Infinity
  for (const layout of ['north', 'mixed', 'south', 'partial']) {
    const id = height + '-' + layout
    const folder = id + '-register'
    const g = read(folder, 'geometry.json')
    assert.deepEqual(g.canvas, [960, height])
    assert.equal(g.zoom, height === 360 ? 0.6 : 0.95)
    assert.equal(g.viewAdjusted, false)
    assert.equal(g.captions.length, layout === 'partial' ? 8 : 15)
    assert.equal(g.captions.length, g.buildings.length)
    for (const c of g.captions) {
      const b = g.buildings.find(b => b.plate.every((x, k) => x === c.plate[k]))
      assert.ok(b, id + ' ' + c.name.text)
      assert.deepEqual([c.name.text, c.level.text], [b.name, b.level])
      assert.deepEqual(c.hit, c.plate)
      for (const font of [c.name, c.level]) {
        assert.equal(font.size, font.actual, id + ' SHRINK ' + font.text)
        assert.ok(Math.abs(font.pixels - font.actual * font.scale) < 1e-6)
        assert.ok(font.box[0] >= c.plate[0] - .002 && font.box[0] + font.box[2] <= c.plate[0] + c.plate[2] + .002)
      }
      assert.ok(c.name.box[0] + c.name.box[2] <= c.level.box[0])
      minName = Math.min(minName, c.name.pixels)
      minLevel = Math.min(minLevel, c.level.pixels)
      captions++
    }
    assert.deepEqual(g.wings.map(w => w.side), ['West', 'East'])
    for (const wing of g.wings) {
      const west = wing.side === 'West'
      assert.ok(wing.active && wing.loaded)
      assert.deepEqual(wing.crop, west ? [208, 0, 208, 416] : [1296, 0, 240, 480])
      const [x, y, w, h] = wing.bounds
      assert.ok(y <= 0 && y + h >= height - .002)
      let edge = g.terrain[west ? 0 : 1][0]
      assert.ok(west ? x <= 0 && x + w >= edge : x <= edge && x + w >= 960)
      let last = 256
      assert.equal(wing.bands.length, 8)
      assert.equal(wing.bands[0].alpha, 255)
      for (const band of wing.bands) {
        const xs = band.corners.map(p => p[0])
        const near = west ? Math.max(...xs) : Math.min(...xs)
        assert.ok(band.mirrored && band.active && band.loaded && band.alpha < last && band.alpha > 0)
        assert.ok(Math.abs(edge - near) < .002)
        edge = west ? Math.min(...xs) : Math.max(...xs)
        last = band.alpha
        bands++
      }
      assert.ok(last <= 16)
    }
    for (const kind of layout === 'south' ? ['register', 'matrix', 'home'] : ['register', 'matrix']) {
      const receipt = read(id + '-' + kind, 'report.actual.json')
      assert.equal(receipt.exit, 0)
      assert.equal(receipt.build.wrapperExitCode, 0)
      assert.equal(receipt.build.missingOrInvalidCount, 0)
      assert.equal(receipt.build.profilerDisabled, true)
      assert.equal(receipt.fixture.realBackendReached, false)
      assert.deepEqual(receipt.cleanup, { pageClosed: true, contextClosed: true, browserClosed: true, previewClosed: true })
      for (const key of ['deniedWrites', 'blocked', 'failed', 'pageErrors', 'consoleErrors']) assert.deepEqual(receipt[key], [])
      fields.forEach((field, index) => assert.equal(receipt.sourceAudit[field], inputs[index].Hash.toLowerCase()))
      if (kind === 'register') assert.equal(digest(folder, 'city.png'), receipt.screenshot.sha256)
    }
    if (layout === 'south') {
      const steps = read(id + '-home', 'gesture.json')
      assert.deepEqual(steps.map(s => s.phase), ['selected', 'drag', 'refresh', 'zoomed', 'home'])
      const keep = g.buildings.find(b => b.type === 'main_city')
      const mill = g.buildings.find(b => b.type === 'lumber_camp')
      for (const step of steps.slice(0, -1)) assert.equal(step.id, mill.id)
      assert.ok(steps[1].adjusted && steps[2].adjusted && steps[3].zoom > g.zoom)
      const home = steps.at(-1)
      assert.equal(home.id, keep.id)
      assert.equal(home.zoom, g.zoom)
      assert.equal(home.adjusted, false)
      assert.deepEqual(home.label, [keep.name, keep.level])
      const { x, y, r, b } = home.icon
      assert.ok([x, y, r-x, b-y].every((v, i) => Math.abs(v - keep.icon[i]) < .01))
      homes++
    }
  }
  assert.ok(minName >= (height === 360 ? 9 : 11))
  assert.ok(minLevel >= (height === 360 ? 8 : 9.5))
  console.log(height, { minName, minLevel })
}
assert.deepEqual([captions, bands, homes], [159, 192, 3])
console.log({ captions, bands, homes })
