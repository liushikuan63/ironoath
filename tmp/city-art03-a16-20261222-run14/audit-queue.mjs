import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { queueDetailsFailures } from '../../tools/lib/city-queue-runtime-evidence.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const read = (...parts) => JSON.parse(readFileSync(join(root, ...parts), 'utf8'))
const phases = ['upgrading','open','due','bottom','ready','selected','settled','reopened']
const expectedHint = '1 个建筑已升级完成。返回城内，选中等级为绿色的建筑，点击「收割」同时结算离线产出。'
const results = []
for (const height of [360, 540, 600]) {
  const folder = height + '-north-hint'
  const base = read(height + '-north-register','report.actual.json')
  const report = read(folder,'report.actual.json')
  const records = read(folder,'queue.json')
  assert.equal(report.exit, 0)
  assert.equal(report.fixture.realBackendReached, false)
  assert.deepEqual(report.sourceAudit, base.sourceAudit)
  assert.deepEqual(report.viewport, base.viewport)
  assert.deepEqual(report.build, base.build)
  assert.deepEqual(records, report.records)
  assert.deepEqual(records.map(r => r.name), phases)
  assert.ok(['pageClosed','contextClosed','browserClosed','previewClosed'].every(k=>report.cleanup[k]))
  for (const key of ['failed','deniedWrites','blocked','pageErrors','consoleErrors']) assert.deepEqual(report[key], [])
  const [start, open, due, bottom, ready, selected, settled, reopened] = records
  const id = start.card.row.id
  assert.equal(start.card.row.configId, 'lumber_camp')
  assert.deepEqual(report.collections, [{ buildingId:id, method:'POST', path:'/city/collect' }])
  const capacity = open.data.expected.queues.available
  assert.ok(Number.isInteger(capacity) && capacity > 0)
  for (const [i, {name, card, data, sha256}] of records.entries()) {
    const png = readFileSync(join(root, folder, name + '.png'))
    assert.equal(png.readUInt32BE(16), 960)
    assert.equal(png.readUInt32BE(20), height)
    assert.equal(createHash('sha256').update(png).digest('hex'), sha256)
    const finished = i >= 2 && i < 6
    assert.equal(card.ready, Number(finished))
    assert.equal(card.row.id, id)
    assert.ok(card.header.active && card.header.size >= 12 && card.queue.active && card.queue.size >= 12)
    assert.equal(card.header.text, finished ? '1 个建筑已升级完成' : '内城 · 建筑 15/36')
    assert.equal(card.queue.text, '队列' + (i < 6 ? 1 : 0) + '/' + capacity + ' 详情')
    if (finished) assert.deepEqual(card.level.color, [120,176,96])
    if (['open','due','bottom','reopened'].includes(name)) {
      assert.deepEqual(queueDetailsFailures(data), [])
      assert.equal(data.rows.length, 5)
      const row = data.rows[4]
      assert.equal(row.active, finished)
      assert.equal(row.text, finished ? expectedHint : '')
    }
  }
  assert.equal(open.data.dialog.uuid, due.data.dialog.uuid)
  assert.equal(open.data.dialog.uuid, bottom.data.dialog.uuid)
  const {offsetY,maxY,viewport} = bottom.data.scroll
  assert.ok(Math.abs(maxY-offsetY) <= 1)
  if (height === 360) assert.ok(maxY > 1 && offsetY > due.data.scroll.offsetY)
  const box = bottom.data.rows[4].box
  for (const [axis, size] of [['x','width'],['y','height']]) {
    assert.ok(Math.abs(box[axis]-viewport[axis]) + box[size]/2 <= viewport[size]/2 + 0.01)
  }
  assert.equal(ready.card.selected, null)
  assert.equal(selected.card.selected, id)
  assert.ok(selected.card.collect.active && !settled.card.collect.active)
  assert.equal(reopened.data.scroll.offsetY, 0)
  const faults = [structuredClone(bottom.data), structuredClone(due.data), structuredClone(reopened.data)]
  faults[0].rows.pop()
  faults[1].rows[4].text = '1 个建筑已升级完成'
  faults[2].rows[4].text = expectedHint
  for (const fault of faults) assert.ok(queueDetailsFailures(fault).length > 0)
  results.push({height, folder, maxY, header:due.card.header.size, queue:due.card.queue.size,
    id, collectRequests:report.collections.length, rejected:faults.length,
    frames:records.map(({name,sha256})=>({name,sha256}))})
}
writeFileSync(join(root,'queue-audit.json'), JSON.stringify(results,null,2)+'\n')
console.log(results.map(({height,maxY,header,queue,collectRequests,rejected})=>({height,maxY,header,queue,collectRequests,rejected})))
