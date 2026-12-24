import test from 'node:test'
import assert from 'node:assert/strict'
import { actionBarFailures } from './city-phone-layout.mjs'

const canvas = { left: 0, top: 0, width: 960, height: 440 }
const build = { name: 'DetailBuildButton', active: true, point: [526, 309],
  bounds: { left: 460, right: 592, top: 292, bottom: 326 } }
const ad = { name: 'DetailSpeedAdButton', active: true, point: [571, 346],
  bounds: { left: 530, right: 612, top: 330, bottom: 362 } }

test('两行动作键只隔 4 CSS px，中心距小于宽键半宽仍不抢点', () => {
  assert.deepEqual(actionBarFailures({ canvas, buttons: [build, ad, { ...ad, active: false }] }), [])
})

test('中心距足够但实框交叠 1 px 也须检出', () => {
  const other = { ...ad, point: [632, 309], bounds: { left: 591, right: 673, top: 293, bottom: 325 } }
  assert.match(actionBarFailures({ canvas, buttons: [build, other] }).join(), /DetailBuildButton.*DetailSpeedAdButton/)
})

test('未采到可用按钮、投影损坏、中心贴边都不能通过', () => {
  for (const buttons of [[], [{ ...build, active: false }], [{ ...ad, bounds: null }],
    [{ ...ad, bounds: { ...ad.bounds, top: NaN } }], [{ ...ad, bounds: { ...ad.bounds, right: 530 } }],
    [{ ...build, point: [3, 309], bounds: { ...build.bounds, left: -63, right: 69 } }]]) {
    assert.ok(actionBarFailures({ canvas, buttons }).length > 0)
  }
})
