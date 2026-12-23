/** Replay the #2826 paired device counters, fingerprints and visible pixel deltas. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const [full, repeat] = process.argv.slice(2)
assert(full && repeat, 'node audit-ground.mjs <three-height-dir> <short-repeat-dir>')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const samples = []
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] })
try {
  const page = await browser.newPage()
  await page.route('**/*', route => route.abort())
  for (const [index, root] of [full, repeat].entries()) {
    const read = file => JSON.parse(readFileSync(resolve(root, file), 'utf8'))
    const m = read('measurements.json')
    const heights = index ? [360] : [360, 540, 600]
    assert(m.status === 'PASS' && m.cleanup && m.runs.length === heights.length * 4)
    assert.equal(m.fixture, 'f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2')
    assert.equal(m.builds.before.manifest, '6fd5f729b7101b2ffefd94ec685792dbbd023897a2da936fd741497c1736f38b')
    assert.equal(m.builds.after.manifest, '9085e89a2a821edcf0efc92301ed1268828d20a0a2b2a0d8c53eef016ab5a17e')
    for (const height of heights) {
      for (const round of ['AB', 'BA']) {
        const frames = []
        const reports = []
        const images = []
        for (const stage of ['before', 'after']) {
          const name = [round, stage, height].join('-')
          const report = read(name + '/report.json')
          const png = readFileSync(resolve(root, name, 'city.png'))
          assert.equal(sha(png), report.image)
          assert(report.status === 'PASS' && report.cleanup && report.click.verified)
          assert(report.zoomAfter > report.snapshot.zoom && report.errors.length === 0)
          assert.deepEqual(report.snapshot.groundLayers, stage === 'before' ? ['CityPaving', 'EastLane', 'GateShadows'] : ['CityPaving'])
          const data = read(name + '/frames.json')
          assert.equal(sha(JSON.stringify(data)), report.framesHash)
          assert(data.length === report.sample.intervals + 1 && report.sample.elapsed >= 5000)
          for (const [i, row] of data.entries()) {
            assert(row.length === 7 && row.every(Number.isFinite))
            if (i) assert(row[0] === data[i - 1][0] + 1 && row[1] > data[i - 1][1])
            assert.deepEqual(row.slice(2), data[0].slice(2))
          }
          frames.push(data[0])
          images.push(png.toString('base64'))
          reports.push(report)
        }
        const [a, b] = frames
        assert.equal(a[2] - b[2], 2)
        assert.equal(a[5], b[5])
        assert.equal(a[6] - b[6], 4719032)
        assert.deepEqual(reports[0].snapshot.buildings, reports[1].snapshot.buildings)
        const pixels = await page.evaluate(async ({ images, height }) => {
          const canvas = document.createElement('canvas')
          canvas.width = 960
          canvas.height = height
          const ctx = canvas.getContext('2d', { willReadFrequently: true })
          const layers = []
          for (const src of images) {
            const img = new Image()
            img.src = 'data:image/png;base64,' + src
            await img.decode()
            if (img.width !== canvas.width || img.height !== height) throw Error('viewport mismatch')
            ctx.drawImage(img, 0, 0)
            layers.push(ctx.getImageData(0, 0, 960, height).data)
          }
          const [left, right] = layers
          let max = 0, changed = 0, aboveTwo = 0
          const examples = []
          for (let i = 0; i < left.length; i += 4) {
            let gap = 0
            for (let c = i; c < i + 4; c++) gap = Math.max(gap, Math.abs(left[c] - right[c]))
            max = Math.max(max, gap)
            if (gap > 0) changed++
            if (gap > 2) {
              aboveTwo++
              if (examples.length < 5) examples.push([(i / 4) % 960, Math.floor(i / 3840), gap])
            }
          }
          return { count: 960 * height, changed, max, aboveTwo, examples }
        }, { height, images })
        samples.push({ repeat: Boolean(index), height, round, pixels, draws: [a[2], b[2]],
          triangles: [a[4], b[4]], buffers: [a[6], b[6]], fps: reports.map(r => r.sample.fps) })
      }
    }
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify(samples, null, 2))
assert.equal(samples.length, 8)
for (const row of samples) assert.equal(row.pixels.aboveTwo, 0, JSON.stringify(row))
