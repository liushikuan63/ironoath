// Node 20. Run from the checkout containing playwright-core with <review.html> <new-output-dir>.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const groups = ['north', 'starter', 'south', 'mixed']
const areas = ['full', 'gate', 'keep']
const heights = [600, 540, 360]
const desktop = { width: 1120, height: 900 }
const narrow = { width: 390, height: 844 }
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')
const brief = error => String(error?.message ?? error).slice(0, 300)
const round = value => Number(value.toFixed(3))

function dependencies(html) {
  const local = createRequire(import.meta.url)
  const entry = local.resolve('playwright-core', { paths: [process.cwd(), dirname(html), dirname(process.argv[1])] })
  const require = createRequire(entry)
  return {
    chromium: require('playwright-core').chromium,
    version: require('playwright-core/package.json').version,
    decode: require('playwright-core/lib/utilsBundle').PNG.sync.read,
  }
}

// Decode from the input bytes independently of the page's image selection code.
function readFrames(source, decode) {
  const marker = '<script type="application/json" id="captures">'
  const start = source.indexOf(marker)
  assert.ok(start >= 0, 'Missing captures')
  const frames = JSON.parse(source.slice(start + marker.length, source.indexOf('</script>', start)))
  const images = new Set()
  for (const h of heights) {
    const view = frames[h]
    for (const key of ['initial', ...groups]) {
      const frame = view[key]
      const prefix = 'data:image/png;base64,'
      assert.ok(frame.src.startsWith(prefix), 'Expected embedded PNG')
      const png = Buffer.from(frame.src.slice(prefix.length), 'base64')
      images.add(sha256(png))
      frame.pixels = decode(png)
      delete frame.src
      assert.deepEqual([frame.pixels.width, frame.pixels.height], [960, h])
      assert.deepEqual(frame.full, [0, 0, 960, h])
      for (const area of ['gate', 'keep']) {
        const [x, y, w, height] = frame[area]
        assert.ok(frame[area].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && height > 0 &&
          x + w <= 960 && y + height <= h && w < 480, 'Invalid enlargement ' + key + '/' + area)
        assert.deepEqual([w, height], view.north[area].slice(2), 'Inconsistent crop size')
      }
      assert.ok(frame.gate[1] !== frame.keep[1], 'Repeated crop')
    }
  }
  assert.equal(images.size, 15, 'Duplicated embedded screenshot')
  return frames
}

// Runs inside Chromium. Inspect the visible layers, selected options, labels and the actual crop transform.
async function inspect({ data, viewport, height, group, area, mode }) {
  const el = id => document.getElementById(id)
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const scene = { north: '北城', starter: '初登', south: '南城', mixed: '混合' }[group]
  const title = scene + ' · 960 × ' + height
  check(innerWidth === viewport.width && innerHeight === viewport.height && devicePixelRatio === 1, 'Viewport')
  check(visible(el('title')) && el('title').textContent === title && document.title.includes(title), 'Viewport title')
  const split = mode === 'split'
  const north = group === 'north'
  const stage = el('stage')
  check(stage.dataset.mode === mode && visible(stage), 'Comparison mode')
  const options = { height, group, area }
  if (north) options.mode = mode
  for (const [field, selected] of Object.entries(options)) {
    const pressed = document.querySelectorAll('button[data-key="' + field + '"][aria-pressed="true"]')
    check(pressed.length === 1 && visible(pressed[0]) && pressed[0].value === String(selected), field + ' selection')
  }
  check(visible(el('modes')) === north, 'Version controls')
  check(visible(el('divider')) === split && visible(el('handle')) === split, 'Slider visibility')
  const caption = el('caption').textContent
  check(visible(el('caption')) && caption.includes('初版') === (mode !== 'current') &&
    caption.includes('改后') === (mode !== 'initial'), 'Caption visibility')
  const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth
  check(overflow <= 0 && scrollX === 0, 'Horizontal overflow ' + overflow)
  for (const item of document.querySelectorAll('button, #stage, #title, #caption')) {
    if (!visible(item)) continue
    const rect = item.getBoundingClientRect()
    check(rect.left >= -0.1 && rect.right <= innerWidth + 0.1, 'Outside viewport ' + (item.id || item.value))
    if (item.tagName === 'BUTTON') check(item.scrollWidth <= item.clientWidth + 1, 'Clipped button ' + item.value)
  }
  const box = stage.getBoundingClientRect()
  const [, , w, h] = data[height][group][area]
  check(box.width >= Math.min(innerWidth * 0.88, 940) && Math.abs(box.height - box.width * h / w) < 0.2, 'Stage size')
  const value = Number(el('divider').value)
  if (split) {
    const handle = el('handle').getBoundingClientRect()
    check(Math.abs(handle.left + handle.width / 2 - box.left - box.width * value / 100) < 0.2, 'Handle position')
    check(el('divider').getAttribute('aria-valuetext').includes('初版 ' + value + '%'), 'Slider label')
  }
  for (const [id, key, shown] of [['original', 'initial', mode !== 'current'], ['current', group, mode !== 'initial']]) {
    const image = el(id)
    check(visible(image) === shown, id + ' visibility')
    if (!shown) continue
    await image.decode()
    const frame = data[height][key]
    check(image.complete && image.naturalWidth === 960 && image.naturalHeight === height &&
      image.getAttribute('src') === frame.src && image.alt.includes(title), id + ' wrong source')
    const [left, top, width, cropHeight] = frame[area]
    const rect = image.getBoundingClientRect()
    check(Math.abs(rect.width * width / 960 - box.width) <= 0.2 &&
      Math.abs(rect.height * cropHeight / height - box.height) <= 0.2 &&
      Math.abs(rect.left + left * box.width / width - box.left) <= 0.2 &&
      Math.abs(rect.top + top * box.height / cropHeight - box.top) <= 0.2, id + ' wrong crop')
  }
  return { value, overflow, width: box.width, height: box.height }
}

// Compare local patch averages to allow for Chromium's fractional-pixel image scaling.
function patch(image, left, top, right, bottom) {
  const sum = [0, 0, 0]
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * image.width + x) * 4
      for (let i = 0; i < 3; i++) sum[i] += image.data[offset + i]
    }
  }
  return sum.map(total => total / ((right - left) * (bottom - top)))
}

function checkImage(actual, frame, area) {
  const [x, y, w, h] = frame[area]
  let total = 0
  let samples = 0
  for (let row = 1; row <= 11; row++) {
    for (let col = 1; col <= 17; col++) {
      const cx = Math.round(actual.width * col / 18)
      const cy = Math.round(actual.height * row / 12)
      const rx = Math.max(3, Math.round(6 * actual.width / w))
      const ry = Math.max(3, Math.round(6 * actual.height / h))
      const observed = patch(actual, cx - rx, cy - ry, cx + rx, cy + ry)
      const expected = patch(frame.pixels, x + Math.round((cx - rx) * w / actual.width),
        y + Math.round((cy - ry) * h / actual.height), x + Math.round((cx + rx) * w / actual.width),
        y + Math.round((cy + ry) * h / actual.height))
      for (let i = 0; i < 3; i++) total += Math.abs(observed[i] - expected[i])
      samples += 3
    }
  }
  const error = total / samples
  assert.ok(error <= 10, 'Visible image differs from embedded crop, RGB mean error ' + round(error))
  return error
}

// Compare the rendered split against separately rendered single versions. Ignore the handle and corners.
function checkSplit(actual, initial, current, value) {
  for (const image of [initial, current]) {
    assert.deepEqual([image.width, image.height], [actual.width, actual.height], 'Split dimensions changed')
  }
  const cut = Math.round(actual.width * value / 100)
  const sides = [[5, cut - 29, initial], [cut + 29, actual.width - 5, current]]
  let checked = 0
  let worst = 0
  for (const [start, end, expected] of sides) {
    if (end <= start) continue
    let changed = 0
    let mismatch = 0
    let count = 0
    for (let y = 5; y < actual.height - 5; y += 2) {
      for (let x = start; x < end; x += 2) {
        const offset = (y * actual.width + x) * 4
        for (let i = offset; i < offset + 3; i++) {
          if (Math.abs(initial.data[i] - current.data[i]) > 16) changed++
          if (Math.abs(actual.data[i] - expected.data[i]) > 4) mismatch++
          count++
        }
      }
    }
    assert.ok(changed / count >= 0.02, 'Versions indistinguishable on one side')
    const ratio = mismatch / count
    assert.ok(ratio <= 0.01, 'Wrong ' + (expected === initial ? 'initial' : 'current') + ' split pixels ' + round(ratio))
    worst = Math.max(worst, ratio)
    checked++
  }
  assert.equal(checked, value === 0 || value === 100 ? 1 : 2, 'Missing split sample')
  return worst
}

function saveExample(report, out, file, png) {
  assert.ok(report.screenshots.length < 3)
  writeFileSync(join(out, file), png, { flag: 'wx' })
  report.screenshots.push({ file, sha256: sha256(png) })
}

async function interact(page, stats, verify) {
  const slider = page.getByRole('slider')
  const box = await slider.boundingBox()
  const y = box.y + box.height / 2
  let value = Number(await slider.inputValue())
  for (const target of [23, 77, 42]) {
    await page.mouse.move(box.x + value * box.width / 100, y)
    await page.mouse.down()
    try {
      await page.mouse.move(box.x + target * box.width / 100, y, { steps: 12 })
    } finally {
      await page.mouse.up()
    }
    value = await verify()
    assert.ok(Math.abs(value - target) <= 1, 'Drag target ' + target + ' reached ' + value)
    stats.drag.push(value)
  }
  await slider.focus()
  for (const [key, expected] of [['ArrowRight', value + 1], ['ArrowLeft', value], ['Home', 0], ['End', 100]]) {
    await page.keyboard.press(key)
    const observed = await verify()
    assert.equal(observed, expected, key)
    stats.keys[key] = observed
  }
  // The public split button recenters a slider parked at an endpoint.
  await page.locator('button[value="split"]').click()
  assert.equal(await verify(), 50, 'Recenter split')
}

async function exercise(page, viewport, frames, decode, report, out) {
  const stats = {
    viewport, states: 0, crops: 0, splits: 0, maxOverflow: 0, maxMeanRgbError: 0,
    maxSplitMismatch: 0, drag: [], keys: {},
  }
  report.views.push(stats)
  const data = await page.evaluateHandle(() => JSON.parse(document.getElementById('captures').textContent))
  const stage = page.locator('#stage')
  const click = (key, value) => page.locator('button[data-key="' + key + '"][value="' + value + '"]').click()
  const capture = async state => {
    report.at = [viewport.width, state.height, state.group, state.area, state.mode].join('/')
    const info = await page.evaluate(inspect, { data, viewport, ...state })
    const pixels = decode(await stage.screenshot({ scale: 'css' }))
    assert.ok(Math.abs(pixels.width - info.width) <= 1 && Math.abs(pixels.height - info.height) <= 2, 'Stage capture size')
    stats.maxOverflow = Math.max(stats.maxOverflow, info.overflow)
    return { pixels, value: info.value }
  }
  const initialState = { height: 600, group: 'north', area: 'full', mode: 'split' }
  const first = await capture(initialState)
  assert.equal(first.value, 42, 'Initial slider value')
  for (const height of heights) {
    await click('height', height)
    for (const group of groups) {
      await click('group', group)
      for (const area of areas) {
        await click('area', area)
        const state = { height, group, area }
        const reference = {}
        const versions = group === 'north' ? ['initial', 'current'] : ['current']
        for (const mode of versions) {
          if (group === 'north') await click('mode', mode)
          const { pixels } = await capture({ ...state, mode })
          const frame = frames[height][mode === 'initial' ? 'initial' : group]
          const error = checkImage(pixels, frame, area)
          stats.maxMeanRgbError = Math.max(stats.maxMeanRgbError, round(error))
          reference[mode] = pixels
          stats.states++
          if (area !== 'full') stats.crops++
        }
        if (group !== 'north') continue
        await click('mode', 'split')
        const verify = async (shot = null) => {
          const { pixels, value } = shot ?? await capture({ ...state, mode: 'split' })
          const mismatch = checkSplit(pixels, reference.initial, reference.current, value)
          stats.maxSplitMismatch = Math.max(stats.maxSplitMismatch, round(mismatch))
          stats.splits++
          return value
        }
        await verify()
        stats.states++
        if (height === 600 && area === 'full') {
          await verify(first)
          await interact(page, stats, verify)
        }
        const example = viewport.width === desktop.width
          ? height === 600 && area === 'full'
          : (height === 540 && area === 'keep') || (height === 360 && area === 'gate')
        if (example) {
          const file = [viewport.width, height, area, 'split.png'].join('-')
          saveExample(report, out, file, await page.screenshot({ fullPage: true, scale: 'css' }))
        }
      }
    }
  }
  await data.dispose()
  assert.deepEqual([stats.states, stats.crops, stats.splits], [54, 30, 18], 'Coverage')
  delete report.at
}

async function checkViewport(browser, viewport, url, frames, decode, report, out) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, offline: true, serviceWorkers: 'block' })
  const fail = (kind, detail) => {
    report.issues.push({ width: viewport.width, kind, detail: brief(detail) })
  }
  try {
    await context.route('**/*', route => {
      if (route.request().url() === url) return route.continue()
      fail('blocked request', route.request().resourceType())
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => {
      fail('blocked websocket', 'Unexpected socket')
      return socket.close()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('console', message => {
      if (['error', 'warning'].includes(message.type())) fail('console ' + message.type(), message.text())
    })
    page.on('pageerror', error => fail('pageerror', error))
    page.on('requestfailed', request => fail('requestfailed', request.failure()?.errorText))
    page.on('crash', () => fail('crash', 'Page crashed'))
    page.on('popup', popup => {
      fail('popup', 'Unexpected page')
      void popup.close().catch(error => fail('popup close', error))
    })
    await page.goto(url, { waitUntil: 'load', timeout: 30000 })
    assert.equal(page.url(), url)
    await exercise(page, viewport, frames, decode, report, out)
    assert.equal(page.url(), url)
  } finally {
    await context.close()
  }
}

async function main(args) {
  assert.equal(args.length, 2, 'Usage: node check-city-review-2828.mjs <review.html> <new-output-dir>')
  const html = realpathSync(args[0])
  assert.ok(['.html', '.htm'].includes(extname(html).toLowerCase()), 'Expected local HTML')
  const out = resolve(args[1])
  const source = readFileSync(html)
  const report = { exit: 1, file: basename(html), sha256: sha256(source), views: [], screenshots: [], issues: [] }
  mkdirSync(out)
  let browser
  try {
    const { chromium, version, decode } = dependencies(html)
    report.playwright = version
    const frames = readFrames(source.toString('utf8'), decode)
    report.images = 15
    browser = await chromium.launch({ headless: true })
    report.chromium = browser.version()
    const url = pathToFileURL(html).href
    for (const viewport of [desktop, narrow]) {
      await checkViewport(browser, viewport, url, frames, decode, report, out)
    }
    assert.equal(sha256(readFileSync(html)), report.sha256, 'HTML changed during check')
    assert.equal(report.screenshots.length, 3)
    if (!report.issues.length) report.exit = 0
  } catch (error) {
    report.issues.push({ kind: 'check', detail: brief(error) })
  } finally {
    if (browser) {
      try {
        await browser.close()
      } catch (error) {
        report.issues.push({ kind: 'browser close', detail: brief(error) })
        report.exit = 1
      }
    }
  }
  writeFileSync(join(out, 'review-check.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log(JSON.stringify(report))
  process.exitCode = report.exit
}

main(process.argv.slice(2)).catch(error => {
  console.error(brief(error))
  process.exitCode = 2
})
