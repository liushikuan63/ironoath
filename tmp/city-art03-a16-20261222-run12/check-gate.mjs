import assert from 'node:assert/strict'

const crops = {
  CityWallWest: [0,88,480,222],
  CityWallEast: [304,88,464,222],
  CityWallWestWing: [72,0,240,310],
  CityWallEastWing: [472,0,120,310],
}

function checkPiece(piece, crop, id) {
  assert.ok(piece?.active && piece.enabled && piece.loaded && piece.angle === 0, id)
  assert.deepEqual(piece.crop, crop, id)
  assert.equal(piece.corners.length, 4, id)
  const [[x,y],[r,t],[u,b],[l,v]] = piece.corners
  assert.ok(r > x && b > y && Math.max(Math.abs(x-l), Math.abs(r-u), Math.abs(t-y), Math.abs(b-v)) < .001, id)
  return { x, y, r, b, width:r-x, height:b-y }
}

// Each tower keeps its original foot. Cropping the top 88 rows changes its anchor, not its ground level.
export function checkGate(walls, id) {
  const byName = new Map(walls.map(w => [w.name, w]))
  assert.equal(walls.length, 4, id)
  assert.deepEqual([...byName.keys()].sort(), Object.keys(crops).sort(), id)
  const bounds = new Map()
  for (const wall of walls) {
    const box = checkPiece(wall, crops[wall.name], id + ' ' + wall.name)
    bounds.set(wall.name, box)
    assert.ok(Math.abs(box.width/box.height - wall.crop[2]/wall.crop[3]) < 1e-5, id)
    if (wall.name.endsWith('Wing')) assert.ok(!wall.roof && !wall.jamb && !wall.relief, id)
  }
  const scale = bounds.get('CityWallWestWing').height/41
  const close = (actual, expected, detail) => assert.ok(Math.abs(actual-expected) < .001, id+' '+detail)
  for (const [key, expected, h, offset] of [['CityWallWest',[72,85,220,220],15,19.75],['CityWallEast',[482,85,194,220],17,9]]) {
    const tower = byName.get(key)
    const wing = bounds.get(key+'Wing')
    const body = bounds.get(key)
    assert.ok(tower.relief, id)
    close(wing.height, 41*scale, 'wing scale')
    close(body.b, wing.b, 'wall foot')
    close(body.y-wing.y, 88*41/310*scale, 'cut height')
    close(key==='CityWallWest' ? wing.r : wing.x, key==='CityWallWest' ? body.x : body.r, 'wall seam')
    const roof = checkPiece(tower.roof, [52,26,35,15], id+' '+key+' roof')
    close(roof.width, 23*scale, 'eaves width')
    close(roof.height, 12*scale, 'roof height')
    close(roof.y-wing.y, scale, 'ridge offset')
    close((roof.x+roof.r)/2, body.x+(392-tower.crop[0])*41/310*scale, 'ridge centre')
    assert.ok(roof.x >= body.x && roof.r <= body.r && roof.b-body.y >= scale && roof.b-body.y <= 3*scale, id)
    const face = checkPiece(tower.jamb, expected, id+' '+key+' jamb')
    close(face.width, 15*scale, 'jamb width')
    close(face.height, h*scale, 'jamb height')
    close(face.y-wing.y, offset*scale, 'jamb position')
    assert.ok(face.y >= wing.y && face.b <= body.b && face.b > body.y, id)
    const overlap = key==='CityWallWest' ? body.r-face.x : face.r-body.x
    assert.ok(overlap>0 && overlap<scale/2, id+' '+key+' contact')
  }
  const gap = byName.get('CityWallEast').jamb.corners[0][0] - byName.get('CityWallWest').jamb.corners[2][0]
  close(gap, 80*scale, 'road opening')
}
