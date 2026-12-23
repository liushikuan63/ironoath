import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Read one unmodified Cocos update and its actual framebuffer. The view offset
// was bound by AppRoot before cityList, not at the later global time-sync read.
async function sampleInGame({ id, label, minSecond }) {
  const cc = window.cc
  const scene = cc.director.getScene()
  const city = scene.getChildByName('Canvas').getChildByName('Game').getChildByName('city').getComponent('CityPanelView')
  const findBootstrap = node => node.getComponent('GameBootstrap') || node.children.map(findBootstrap).find(Boolean)
  const sync = findBootstrap(scene).timeSync
  const before = cc.sys.now()
  const response = await fetch('/city/list', { headers: { 'x-city-art-clock-sample': label } })
  const api = await response.json()
  const after = cc.sys.now()
  const earliest = Math.max(city.lastRenderedSecond + 1, minSecond)
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cc.director.off(cc.Director.EVENT_BEFORE_UPDATE, onUpdate)
      reject(Error('Cocos 未自然推进到下一秒 ' + label))
    }, 7500)
    function onUpdate() {
      const begin = cc.sys.now()
      if (Math.floor(begin / 1000) < earliest) return
      cc.director.off(cc.Director.EVENT_BEFORE_UPDATE, onUpdate)
      const previous = city.lastRenderedSecond
      cc.director.once(cc.Director.EVENT_AFTER_DRAW, () => {
        try {
          const end = cc.sys.now()
          const row = city.panel.rows.find(b => b.id === id)
          const canvas = document.getElementById('GameCanvas')
          const data = canvas.toDataURL('image/png')
          resolve({ label, id, http: response.status, code: api.code, serverNow: api.serverNow,
            cityNow: api.data.serverNow, api: api.data.buildings.find(b => b.id === id),
            queues: api.data.queues, resources: api.data.resources,
            before, after, previous, begin, end, frame: cc.director.getTotalFrames(),
            offsetMs: city.offsetMs, lastRenderedSecond: city.lastRenderedSecond,
            global: { calibrated: sync.isCalibrated(), offsetMs: sync.offsetMs(), bestRtt: sync.bestRttMs(),
              accepted: sync.acceptedSamples(), rejected: sync.rejectedSamples() },
            loaded: city.resp.buildings.find(b => b.id === id), selectedId: city.selectedId,
            title: city.selectedTitle.string, status: city.selectedStatus.string,
            visible: city.selectedStatus.node.activeInHierarchy, queue: city.queueLabel.string,
            ui: { countdown: row.countdownText, progress: row.progressText, status: row.statusText,
              title: row.title, upgrading: row.upgrading, collectable: row.collectable }, data })
          clearTimeout(timeout)
        } catch (error) { clearTimeout(timeout); reject(error) }
      })
    }
    cc.director.on(cc.Director.EVENT_BEFORE_UPDATE, onUpdate)
  })
}

export function auditSample(s, target, resources, queues) {
  assert.equal(s.http, 200)
  assert.equal(s.code, 0)
  assert.equal(s.serverNow, s.cityNow)
  assert.ok(s.before <= s.serverNow && s.serverNow <= s.after)
  assert.ok(s.after <= s.begin && s.begin <= s.end && s.end - s.begin < 1000)
  assert.ok(s.previous < s.lastRenderedSecond && s.lastRenderedSecond === Math.floor(s.begin / 1000))
  assert.ok(s.global.calibrated && s.global.accepted > 0 && s.global.bestRtt > 0)
  assert.ok(Number.isFinite(s.offsetMs) && Number.isFinite(s.global.offsetMs))
  assert.deepEqual(s.queues, queues)
  assert.deepEqual(s.resources, resources)
  assert.equal(s.queue, '队列1/1 详情')
  for (const key of ['id', 'configId', 'level', 'status', 'gridX', 'gridY', 'startedAt', 'finishAt', 'totalSeconds']) {
    assert.equal(s.api[key], target[key], key)
    assert.equal(s.loaded[key], target[key], key)
  }
  assert.equal(s.api.status, 'UPGRADING')
  assert.equal(s.selectedId, target.id)
  assert.equal(s.title, target.name + ' Lv' + target.level)
  assert.equal(s.ui.title, s.title)
  assert.ok(s.visible && s.ui.upgrading && !s.ui.collectable)
  assert.equal(s.ui.status, '升级中')
  for (const field of [s.ui.countdown, s.ui.progress, s.ui.status]) assert.ok(s.status.includes(field), s.status)
  const match = /^(\d+)分(\d{2})秒$/.exec(s.ui.countdown)
  assert.ok(match, s.ui.countdown)
  const shown = Number(match[1]) * 60 + Number(match[2])
  const duration = target.totalSeconds * 1000
  assert.equal(target.finishAt - target.startedAt, duration)
  const remaining = target.finishAt - s.serverNow
  assert.ok(remaining > 0)
  assert.equal(s.api.remainingSeconds, Math.ceil(remaining / 1000))
  const floor = time => Math.floor(Math.max(0, target.finishAt - time) / 1000)
  const progress = time => Math.min(99, Math.floor(Math.max(0, time - target.startedAt) * 100 / duration))
  const observed = [s.begin + s.offsetMs, s.end + s.offsetMs]
  const displayRange = [floor(observed[1]), floor(observed[0])]
  const progressRange = [progress(observed[0]), progress(observed[1])]
  assert.ok(shown >= displayRange[0] && shown <= displayRange[1], 'countdown outside the measured draw')
  const pct = Number(s.ui.progress.replace(/%$/, ''))
  assert.ok(pct >= progressRange[0] && pct <= progressRange[1], 'progress outside the measured draw')
  // Independently bound client wall time using the measured request interval.
  const halfRtt = Math.ceil(s.global.bestRtt / 2)
  const networkRange = [floor(s.serverNow + s.end - s.before + halfRtt), floor(s.serverNow + s.begin - s.after - halfRtt)]
  assert.ok(shown >= networkRange[0] && shown <= networkRange[1], 'countdown outside this request and draw')
  return { shown, pct, remaining, displayRange, networkRange, progressRange,
    viewMinusLaterGlobalMs: s.offsetMs - s.global.offsetMs, requestMs: s.after - s.before,
    drawMs: s.end - s.begin, uiFloor: shown, apiCeil: s.api.remainingSeconds }
}

export async function observeClock(page, out, report, state, id) {
  const target = state.buildings.find(b => b.id === id)
  const label = target.configId
  const previousWrites = report.writes.length
  const samples = []
  for (const suffix of ['first', 'second']) {
    const args = { id, label: label + '-' + suffix, minSecond: samples.length ? samples[0].lastRenderedSecond + 2 : 0 }
    if (samples.length) {
      await page.waitForFunction(second => window.cc.director.getScene().getChildByName('Canvas')
        .getChildByName('Game').getChildByName('city').getComponent('CityPanelView').lastRenderedSecond > second,
      samples[0].lastRenderedSecond, { timeout: 5000 })
    }
    const { data, ...sample } = await page.evaluate(sampleInGame, args)
    assert.ok(data.startsWith('data:image/png;base64,'))
    const bytes = Buffer.from(data.split(',')[1], 'base64')
    sample.screenshot = 'clock-' + args.label + '.png'
    sample.sha256 = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(join(out, sample.screenshot), bytes, { flag: 'wx' })
    report.samples.push(sample)
    sample.comparison = auditSample(sample, target, state.resources, state.queues)
    samples.push(sample)
  }
  const [a, b] = samples
  assert.ok(b.frame > a.frame && b.lastRenderedSecond >= a.lastRenderedSecond + 2)
  assert.ok(b.serverNow > a.serverNow && b.api.remainingSeconds < a.api.remainingSeconds)
  assert.ok(b.comparison.shown < a.comparison.shown && b.comparison.pct > a.comparison.pct)
  assert.notEqual(b.sha256, a.sha256)
  assert.equal(report.writes.length, previousWrites)
}
