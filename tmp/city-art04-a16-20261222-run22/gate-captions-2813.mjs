// From repo root, use the run16 environment for capture, or --audit <absolute archive>
// for replay. Capture a real dismissal and a restored caption click after cancel.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const source = 'tmp/city-art04-a16-20261222-run16/'
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const runnerHash = '991b5125a3f390f588266637d9758db8c5fb6cfc339c91a35808a17a40f05944'
const auditHash = 'f5bc0c139b86906aedd22aee42b671583111dca06af9bce81a063cd6fe215bd1'
const thisHash = hash(new URL(import.meta.url))
function pinned(name, expected) {
  const file = path.join(source, name)
  assert.equal(hash(file), expected, name)
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}
function replaceOnce(text, old, next) {
  assert.equal(text.split(old).length, 2, old)
  return text.replace(old, () => next)
}
const loadModule = text => import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'))

// Install and remove one event observer in the disposable browser context.
async function capture(page, click, settle, out, height) {
  out = path.join(out, 'captions')
  mkdirSync(out)
  const frames = []
  await page.evaluate(() => {
    const scene = window.cc.director.getScene()
    const find = n => n.name === 'city' ? n : n.children.map(find).find(Boolean)
    const city = find(scene).getComponent('CityPanelView')
    const proto = Object.getPrototypeOf(scene.children[0])
    const dispatch = proto.dispatchEvent
    const trace = window.gateTrace = { city, events: [], restore() { proto.dispatchEvent = dispatch } }
    proto.dispatchEvent = function(event) {
      if (event.type === 'touch-start') {
        const point = event.getUILocation()
        trace.events.push({ target: this.name, at: [point.x, city.contentHeight - point.y] })
      }
      return dispatch.call(this, event)
    }
  })
  async function frame(name, point = null) {
    if (point) await click(point)
    await settle()
    const state = await page.evaluate(() => {
      const { city, events } = window.gateTrace
      const box = node => {
        const ui = node.getComponent('cc.UITransform')
        const corner = (x,y) => ui.convertToWorldSpaceAR(new window.cc.Vec3((x - ui.anchorX) * ui.width, (y - ui.anchorY) * ui.height, 0))
        const a = corner(0,1), b = corner(1,0)
        return [a.x, city.contentHeight - a.y, b.x, city.contentHeight - b.y].map(x => +x.toFixed(4))
      }
      const tiles = city.resp.buildings.map(row => {
        const tile = city.gridTiles.find(t => t.plate.gridX === row.gridX && t.plate.gridY === row.gridY)
        const nodes = [tile.labelAnchor, tile.nameplate, tile.nameLabel.node, tile.levelLabel.node]
        return { id: row.id, type: row.configId, anchor: tile.labelAnchor.name, shown: nodes.map(n => n.activeInHierarchy),
          hit: box(tile.labelAnchor), plate: box(tile.nameplate) }
      })
      const panel = city.selectionBar.getChildByName('SelectionBarBackground')
      return { selected: city.selectedId, tiles, panel: panel.activeInHierarchy ? box(city.selectionBar) : null,
        events: events.splice(0), zoom: city.zoom, adjusted: city.viewAdjusted, y: city.stage.position.y }
    })
    const file = path.join(out, name + '.png')
    await page.screenshot({ path: file })
    frames.push({ name, point, ...state, sha256: fileHash(file) })
    writeFileSync(path.join(out, 'captions.json'), JSON.stringify(frames, null, 2) + '\n')
    return state
  }
  const center = box => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
  const embassy = state => state.tiles.find(t => t.type === 'embassy')
  const cancelled = await frame('refund')
  const tapped = await frame('guard', center(embassy(cancelled).hit))
  const blank = height === 360 ? [214, 145] : [60, 240]
  if (tapped.selected !== null) await frame('dismiss', blank)
  const closed = await frame('overview')
  await frame('reselect', center(embassy(closed).hit))
  await frame('returned', blank)
  await page.evaluate(() => { window.gateTrace.restore(); delete window.gateTrace })
}

function checkCaptions(folder, height) {
  const frames = JSON.parse(readFileSync(path.join(folder, 'captions.json')))
  const [refund, guard] = frames
  const [overview, reselect, returned] = frames.slice(-3)
  const wall = refund.tiles.find(t => t.type === 'wall')
  const embassy = refund.tiles.find(t => t.type === 'embassy')
  assert.deepEqual(frames.map(f => f.name), ['refund', 'guard', ...(guard.selected ? ['dismiss'] : []), 'overview', 'reselect', 'returned'])
  assert.equal(refund.selected, wall.id)
  assert.ok(refund.panel && wall.shown.every(Boolean))
  assert.ok(embassy.shown.every(visible => !visible))
  assert.ok([null, wall.id].includes(guard.selected))
  assert.equal(guard.events.length, 1)
  assert.notEqual(guard.events[0].target, embassy.anchor)
  assert.equal(overview.selected, null)
  assert.equal(reselect.selected, embassy.id)
  assert.equal(reselect.events[0].target, embassy.anchor)
  assert.equal(returned.selected, null)
  assert.deepEqual(returned.tiles, overview.tiles)
  for (const f of frames) {
    assert.equal(hash(path.join(folder, f.name + '.png')), f.sha256)
    assert.equal(f.tiles.length, 15)
    assert.equal(new Set(f.tiles.map(t => t.id)).size, 15)
    assert.equal(f.adjusted, false)
    assert.equal(f.zoom, height === 360 ? .6 : .95)
    assert.equal(f.events.length, f.point ? 1 : 0)
    if (f.point) assert.ok(Math.hypot(...f.point.map((v,i) => v - f.events[0].at[i])) < 1.5)
    if (f.name === 'dismiss' || f.name === 'returned') assert.equal(f.events[0].target, 'CityStage')
    if (!f.selected) assert.equal(f.panel, null)
    for (const t of f.tiles) {
      assert.deepEqual(t.hit, t.plate)
      assert.ok(t.shown.every(v => v === t.shown[0]))
      if (!f.selected) assert.ok(t.shown[0], f.name + ' ' + t.type)
      if (t.shown[0] && f.panel) assert.ok(t.hit[3] <= f.panel[1] - 1.99, f.name + ' ' + t.type)
    }
  }
  return { height, hidden: refund.tiles.filter(t => !t.shown[0]).map(t => t.type), receiver: guard.events[0].target,
    restored: overview.tiles.length, reselected: reselect.selected, count: frames.length }
}

if (process.argv[2] === '--audit') {
  const root = process.argv[3]
  assert.ok(path.isAbsolute(root))
  let audit = pinned('audit-gateflow136.mjs', auditHash)
  audit = replaceOnce(audit, runnerHash, thisHash)
  audit = replaceOnce(audit, "new URL('./a16-gateflow136.mjs', import.meta.url)", JSON.stringify(process.argv[1]))
  // All 36 original final grid checks run after closing the details. The cancelled
  // phase still requires the active wall, its title, buttons and the exact refund.
  audit = replaceOnce(audit, 'selectedId: spec.first ? null : spec.id', 'selectedId: null')
  const { run } = await loadModule(audit + '\nexport { run }')
  const result = run(root)
  result.captions = [360, 540, 600].map(h => checkCaptions(path.join(root, h + '-built', 'captions'), h))
  console.log(JSON.stringify(result, null, 2))
  assert.equal(result.status, 'PASS')
} else {
  let runner = pinned('a16-gateflow136.mjs', runnerHash)
  runner = replaceOnce(runner, 'fileHash(new URL(import.meta.url))', JSON.stringify(thisHash))
  const hook = '    assert.deepEqual(cancelled.wallRow, original)'
  runner = replaceOnce(runner, hook, hook + '\n    await capture(page, click, settleTwoFrames, out, height)')
  await loadModule(runner + '\n' + capture.toString())
}
