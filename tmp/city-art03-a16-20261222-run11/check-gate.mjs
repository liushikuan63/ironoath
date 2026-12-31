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
  const scale = (byName.get('CityWallWest').corners[2][1] - byName.get('CityWallWest').corners[0][1])/41
  for (const [key, expected, h, offset] of [['CityWallWest',[72,85,220,220],15,19.75],['CityWallEast',[482,85,194,220],17,9]]) {
    const tower = byName.get(key)
    const face = tower.jamb
    assert.ok(face && face.active && face.enabled && face.loaded && face.angle === 0, id+' '+key)
    assert.deepEqual(face.crop, expected)
    const [[x,y],[r,t],[u,b],[l,v]] = face.corners
    assert.ok(Math.max(Math.abs(x-l), Math.abs(r-u), Math.abs(t-y), Math.abs(b-v)) < 0.001, id)
    assert.ok(Math.abs(r-x-15*scale) < .001 && Math.abs(b-y-h*scale) < .001, id)
    const [[tx,ty],,[tr,tb]] = tower.corners
    assert.ok(y>=ty && b<=tb && Math.abs(y-ty-offset*scale)<.001, id+' '+key+' vertical')
    const overlap = key==='CityWallWest' ? tr-x : r-tx
    assert.ok(overlap>0 && overlap<scale/2, id+' '+key+' contact')
  }
  const gap = byName.get('CityWallEast').jamb.corners[0][0] - byName.get('CityWallWest').jamb.corners[2][0]
  assert.ok(Math.abs(gap-80*scale)<.001, id+' road opening')
  for (const [left,right] of [['CityWallWestWing','CityWallWest'],['CityWallEast','CityWallEastWing']]) {
    for (const [a,b] of [[1,0],[2,3]]) {
      const [x,y] = byName.get(left).corners[a]
      const [u,v] = byName.get(right).corners[b]
      assert.ok(Math.hypot(x-u,y-v) < 0.001, id + ' gap at ' + left)
    }
  }
}
