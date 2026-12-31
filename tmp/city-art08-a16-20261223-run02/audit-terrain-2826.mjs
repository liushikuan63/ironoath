// Node 20: node audit-terrain-2826.mjs gate|stairs <absolute capture directory>
// Since #2820 the input plane extends across the scenery beyond the terrain.
// Load the pinned wall / stair evaluators and change only the source of their map rectangle.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

function terrain(g) {
  const [width, height] = g.viewport
  assert.equal(width, 960)
  assert.ok([360, 540, 600].includes(height))
  assert.equal(g.viewAdjusted, false)
  assert.equal(g.zoom, height === 360 ? 0.6 : 0.95)
  const stages = g.hud.filter(([name]) => name === 'CityStage')
  assert.equal(stages.length, 1)
  const [left, top, hitWidth, hitHeight] = stages[0][1]
  const [cx, cy] = g.workOrigin
  const scale = g.sceneScale * g.zoom
  const pixel = scale / 1.536
  const close = (a, b) => Math.abs(a - b) < 0.001
  assert.ok(close(g.sceneScale, 0.96) && close(cx, width / 2), 'Unexpected terrain scale or horizontal center')
  assert.ok(close(left, 0) && close(hitWidth, width) && close(top + hitHeight / 2, cy), 'Invalid input coverage')
  assert.ok(close(hitHeight, 1024 * pixel), 'Height differs from the terrain')
  const keep = g.footprintRects.filter(p => p.grid[0] === 3 && p.grid[1] === 3)
  assert.equal(keep.length, 1)
  assert.equal(keep[0].corners.length, 4)
  // The 60 x 30 castle footprint is centered at (520, 193) on the 1000 x 625 work canvas.
  for (const [i, [x, y]] of [[490, 178], [550, 178], [550, 208], [490, 208]].entries()) {
    const [actualX, actualY] = keep[0].corners[i]
    assert.ok(close(actualX, cx + (x - 500) * scale) && close(actualY, cy + (y - 312.5) * scale), 'p33 corner ' + i)
  }
  return [cx - 768 * pixel, cy - 512 * pixel, 1536 * pixel, 1024 * pixel]
}

const [mode, root] = process.argv.slice(2)
assert.ok((mode === 'gate' || mode === 'stairs') && path.isAbsolute(root))
const script = new URL('../city-art04-a16-20261222-run16/audit-' + mode + '135.mjs', import.meta.url)
const original = readFileSync(script, 'utf8').replaceAll('\r\n', '\n')
const digests = {
  gate: '78a46f087004abfb5a45957e02c55eb1b743fe8cc57709c395a87c9903160d5d',
  stairs: '7ddc59d07bc14093d52646cdc2345e37b796efee385f0579b799672a3b95e38d',
}
assert.equal(createHash('sha256').update(original).digest('hex'), digests[mode])
for (const h of [360, 540, 600]) {
  for (const kind of ['north-art', 'starter-art']) {
    const g = JSON.parse(readFileSync(path.join(root, h + '-' + kind, 'geometry.json'), 'utf8'))
    assert.equal(g.viewport[1], h)
    terrain(g)
    const shifted = structuredClone(g)
    shifted.footprintRects.find(p => p.grid.join() === '3,3').corners[0][0] += 1
    assert.throws(() => terrain(shifted), /p33 corner 0/)
    const clipped = structuredClone(g)
    clipped.hud.find(([name]) => name === 'CityStage')[1][2] -= 2
    assert.throws(() => terrain(clipped), /Invalid input coverage/)
  }
}
const adapted = mode === 'gate'
  ? original.replace('heightPx] = stages[0][1]', 'heightPx] = terrain(g)')
  : original.replace('const stage = stages[0][1]', 'const stage = terrain(data)')
    .replace('icon corners and CityStage', 'icon corners, terrain projection and p33 corners')
assert.notEqual(adapted, original)
const code = ["import assert from 'node:assert/strict'", terrain.toString(),
  adapted.replaceAll('import.meta.url', JSON.stringify(script.href))].join('\n')
process.argv.splice(2, 1)
await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
