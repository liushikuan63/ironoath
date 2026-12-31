import assert from 'node:assert/strict'

const crops = {
  CityWallWest: [0,0,480,310],
  CityWallEast: [304,0,464,310],
  CityWallWestWing: [72,0,240,310],
  CityWallEastWing: [472,0,120,310],
}

// Screen-space corners run clockwise from the top left. These joins must hold after projection.
export function checkGate(walls, id) {
  const byName = new Map(walls.map(w => [w.name, w]))
  assert.equal(walls.length, 4, id)
  assert.deepEqual([...byName.keys()].sort(), Object.keys(crops).sort(), id)
  for (const wall of walls) {
    assert.ok(wall.active && wall.enabled && wall.loaded, id)
    assert.equal(wall.angle, 0, id)
    assert.deepEqual(wall.crop, crops[wall.name], id)
    assert.equal(wall.corners.length, 4, id)
    const [[x,y],[r,t],[u,b],[l,v]] = wall.corners
    assert.ok(r > x && b > y && Math.abs((r-x)/(b-y) - wall.crop[2]/310) < 1e-5, id)
    assert.ok(Math.max(Math.abs(x-l), Math.abs(r-u), Math.abs(t-y), Math.abs(b-v)) < 0.001, id)
  }
  for (const [left,right] of [['CityWallWestWing','CityWallWest'],['CityWallEast','CityWallEastWing']]) {
    for (const [a,b] of [[1,0],[2,3]]) {
      const [x,y] = byName.get(left).corners[a]
      const [u,v] = byName.get(right).corners[b]
      assert.ok(Math.hypot(x-u,y-v) < 0.001, id + ' gap at ' + left)
    }
  }
}
