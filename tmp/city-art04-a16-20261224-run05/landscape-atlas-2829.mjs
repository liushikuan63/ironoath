// Compare with C205 under the same pre-zoom dynamic-atlas placement. Do not inspect target pixels here.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const original = new URL('./landscape-corners-2828.mjs', import.meta.url)
const source = readFileSync(original, 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(source).digest('hex'), '5fcde4b003d86454d38d5d4174db5a6c0f9e59773fcecbf195ab430f94608371')

async function openAtBaseline(page, runtime, row, data, height, settle, assert) {
  row.atlasLoads = []
  for (let attempt = 1; attempt <= 6; attempt++) {
    await runtime.openCity()
    await settle(page)
    const sample = await page.evaluate(() => {
      const cc = window.cc
      const panel = cc.director.getScene().getComponentInChildren('CityPanelView')
      const frame = panel.mainCityIcon.getComponent(cc.Sprite).spriteFrame
      return { name: frame.name, width: frame.texture.width, height: frame.texture.height,
        x: frame.rect.x, y: frame.rect.y, zoom: panel.zoom }
    })
    row.atlasLoads.push(sample)
    assert.equal(sample.name, 'building-main-city-v1')
    assert.equal(data.audit.blocked.length + runtime.errors.length, 0)
    if (height === 360 || (sample.width === 2048 && sample.height === 2048 && sample.x === 1313 && sample.y === 5)) return
  }
  throw Error('pre-zoom atlas unavailable for ' + height)
}
const open = '  await runtime.openCity()'
const popups = 'assert.equal(data.modalExitEvidence.length, heights.length)'
assert.equal(source.split(open).length, 2)
assert.equal(source.split(popups).length, 2)
const code = source.replace('fileURLToPath(import.meta.url)', () => JSON.stringify(fileURLToPath(import.meta.url)))
  .replace(open, () => '  await (' + openAtBaseline.toString() + ')(page,runtime,row,data,height,settle,assert)')
  .replace(popups, 'assert.equal(data.modalExitEvidence.length, data.viewports.reduce((n,v) => n + v.atlasLoads.length, 0))')
await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
