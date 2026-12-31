// Node 20, offline. Usage: node check-water-2829.mjs [C205] <candidate-dir> | --self-test
// Exit 0 passes the pixel controls, 1 is a visual regression, 2 is an invalid capture/input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const baseline = fileURLToPath(new URL('./c205/', import.meta.url));
const R = 'D:/tmp/ironoath-release-20261205/node_modules/playwright-core';
const decoder = join(R, 'lib/utilsBundle.js');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const decoderHash = '2d1ccc01d21b7d54ca99a6305991d7fb6e072ea4e725d7fec5eb6184188c52c9';
const pinned = {
  north: 'ec3153b51598d7a1391f06cb0d8829ad23a9bde7327df0e5850324b3f7625246',
  partial: '238fc066ae66c2432862989a232ca2b3db2a3df5e55b538cddd10a02302a84a0',
};
const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
const round = value => Number(value.toFixed(4));
const offset = (x, y) => 4 * (960 * y + x);
const heights = [540, 600];
const blueLeft = 700, blueRight = 750, span = blueRight - blueLeft + 1;
const firstDry = height => height / 2 + 183;
const extension = 16;

function one(items, predicate, label) {
  const matches = items.filter(predicate);
  assert.equal(matches.length, 1, label);
  return matches[0];
}

function validateReport(report, layout) {
  assert.equal(report.scope, 'LOCAL_FIXTURE_LANDSCAPE_CORNERS');
  assert.equal(report.layout, layout);
  assert.equal(report.status, 'FIXTURE_PASS');
  assert.equal(report.cleanup, true);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.audit.blocked, []);
  assert.equal(report.inputs.files['node_modules/playwright-core/lib/utilsBundle.js'], decoderHash);
  assert.match(report.inputs.files['client/assets/scripts/scene/CityPanelView.ts'], /^[a-f0-9]{64}$/);
}

function readMinimum(report, height, bytes, PNG) {
  const viewport = one(report.viewports, v => v.viewport.height === height, 'viewport');
  assert.equal(viewport.viewport.width, 960);
  const shot = one(viewport.shots, s => s.phase === 'minimum', 'minimum shot');
  const name = '960x' + height + '-minimum.png';
  assert.equal(shot.screenshot, name);
  assert.equal(report.screenshots[name], shot.sha256, 'receipt screenshot table');
  assert.equal(sha(bytes), shot.sha256, 'PNG bytes');
  assert.deepEqual([shot.width, shot.height, shot.zoom, shot.stageX, shot.stageY], [960, height, .6, 0, 0]);
  assert.deepEqual(shot.expected, { height, camera: [.6, 0, 0], selected: null, adjusted: true });
  assert.equal(shot.viewAdjusted, true);
  assert.deepEqual([shot.selection.selectedId, shot.selection.buildMode, shot.selection.backgroundActive], [null, false, false]);
  assert.equal(shot.configuration.length, report.layout === 'north' ? 15 : 8);
  const ref = one(shot.background, layer => layer.name.endsWith('/CityReferenceScene'), 'reference');
  assert(ref.active && ref.spriteEnabled && ref.alpha === 255 && ref.frame === 'city-base-v2');
  assert.deepEqual(ref.crop, [0, 0, 1536, 1024]);
  const box = { left: 192, right: 768, top: height / 2 - 192, bottom: height / 2 + 192 };
  for (const [key, value] of Object.entries(box)) {
    assert(Math.abs(ref.css[key] - value) < .001 && Math.abs(shot.coverage.reference[key] - value) < .001, key);
  }
  assert.equal(bytes.readUInt32BE(16), 960);
  assert.equal(bytes.readUInt32BE(20), height);
  const png = PNG.sync.read(bytes);
  assert.deepEqual([png.width, png.height], [960, height]);
  for (let i = 3; i < png.data.length; i += 4) assert.equal(png.data[i], 255, 'transparent pixel');
  return { shot, data: png.data };
}

function readRun(dir, PNG, isBaseline = false) {
  const reports = {}, frames = [], hashes = {};
  for (const layout of Object.keys(pinned)) {
    const folder = join(dir, 'corners-' + layout);
    const receipt = readFileSync(join(folder, 'landscape-corners-audit.json'));
    hashes[layout] = sha(receipt);
    if (isBaseline) assert.equal(hashes[layout], pinned[layout], 'C205 receipt');
    const report = JSON.parse(receipt);
    validateReport(report, layout);
    reports[layout] = report;
    for (const height of heights) {
      const bytes = readFileSync(join(folder, '960x' + height + '-minimum.png'));
      frames.push({ layout, height, ...readMinimum(report, height, bytes, PNG) });
    }
  }
  assert.deepEqual(reports.north.inputs.files, reports.partial.inputs.files, 'mixed source inputs');
  for (const name of ['index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
                      'assets/resources/config.json', 'assets/internal/config.json']) {
    assert.match(reports.north.audit.files[name], /^[a-f0-9]{64}$/);
    assert.equal(reports.north.audit.files[name], reports.partial.audit.files[name], 'mixed bundle ' + name);
  }
  return { reports, frames, hashes };
}

// The old straight cut is the first blue-free row, nine pixels above the reference bottom.
// Follow an 8-connected patch so a detached blue stripe at +16 cannot count as an extension.
function water(data, height) {
  const edge = firstDry(height);
  const rows = new Map();
  let previous, textureX = 0, textureY = 0;
  for (let dy = -10; dy <= height - 62 - edge; dy++) {
    const connected = new Uint8Array(span), mask = new Uint8Array(span);
    for (let k = 0; k < span; k++) {
      const p = offset(blueLeft + k, edge + dy);
      const r = data[p], g = data[p + 1], b = data[p + 2];
      mask[k] = Number(b >= r + 12 && b >= g + 2);
      if (dy >= 0 && dy <= extension) {
        if (k > 0) textureX += Math.abs(b - data[p + 2 - 4]);
        if (dy > 0) textureY += Math.abs(b - data[p + 2 - 4 * 960]);
      }
    }
    // Flood each horizontal run only if it touches the previous row's component.
    for (let k = 0; k < span;) {
      if (!mask[k]) { k++; continue; }
      const start = k;
      while (k < span && mask[k]) k++;
      if (!previous || previous.subarray(Math.max(0, start - 1), k + 1).includes(1)) connected.fill(1, start, k);
    }
    previous = connected;
    rows.set(dy, { blue: mean(mask), connected: mean(connected) });
  }
  const three = dy => mean([rows.get(dy).blue, rows.get(dy + 1).blue, rows.get(dy + 2).blue]);
  let maxDrop = 0, dropY = null;
  for (let dy = -10; rows.has(dy + 5); dy++) {
    const drop = three(dy) - three(dy + 3);
    if (drop > maxDrop) { maxDrop = drop; dropY = edge + dy + 3; }
  }
  return {
    firstDryY: edge, targetY: edge + extension,
    before: round(three(-6)), edge: round(rows.get(0).blue), target: round(rows.get(extension).blue),
    targetBand: round(three(extension - 1)), connected: round(rows.get(extension).connected),
    maxDrop: round(maxDrop), dropY,
    textureX: round(textureX / ((span - 1) * (extension + 1))), textureY: round(textureY / (span * extension)),
  };
}

// Protect both gate posts, the outbound stone road, the main keep and an inland water sample.
// Coordinates are at 960 design width, with y measured from the centre of the viewport.
const controls = {
  gate: [278, 76, 465, 133], road: [220, 134, 310, 166],
  keep: [438, -164, 552, -56], shore: [710, 152, 758, 166],
};
function compare(old, current) {
  const height = old.height;
  const base = water(old.data, height), measured = water(current, height);
  assert(base.edge === 0 && base.before > .9 && base.target === 0 && base.maxDrop > .85, 'C205 water calibration');
  const failures = [], changes = {};
  for (const [name, [left, top, right, bottom]] of Object.entries(controls)) {
    let different = 0;
    for (let y = top + height / 2; y <= bottom + height / 2; y++) {
      for (let x = left; x <= right; x++) {
        const p = offset(x, y);
        if (old.data.readUInt32LE(p) !== current.readUInt32LE(p)) different++;
      }
    }
    changes[name] = different;
    if (different) failures.push(name);
  }
  if (measured.before < .6) failures.push('inlet');
  if (measured.target < .25 || measured.targetBand < .25) failures.push('extent');
  if (measured.connected < .15) failures.push('disconnected');
  if (measured.maxDrop > .8 * base.maxDrop) failures.push('abrupt');
  if (measured.textureX < 1.5 || measured.textureY < 1.5) failures.push('flat');
  return { layout: old.layout, height, base, measured, changes, failures };
}

function selfTest(original, PNG) {
  let positives = 0, negatives = 0;
  for (const old of original.frames) {
    const { layout, height } = old;
    const edge = firstDry(height);
    const synthetic = Buffer.from(old.data);
    function paint(pixels, row, cutoff, flat = false) {
      for (let k = 0; k < span; k++) {
        const p = offset(blueLeft + k, edge + row);
        const light = flat ? 0 : (row + k) % 2 * 9;
        const rgb = k < cutoff ? [64, 81, 95] : [86, 78, 52];
        for (let c = 0; c < 3; c++) pixels[p + c] = rgb[c] + light;
      }
    }
    for (let i = -1; i <= 25; i++) paint(synthetic, i, Math.min(span, 75 - i * 3));
    assert.deepEqual(compare(old, synthetic).failures, []);
    positives++;
    function reject(reason, mutate) {
      const data = Buffer.from(synthetic);
      mutate(data);
      assert(compare(old, data).failures.includes(reason), 'accepted ' + reason);
      negatives++;
    }
    reject('extent', pixels => old.data.copy(pixels));
    reject('disconnected', pixels => paint(pixels, 7, 0));
    reject('abrupt', pixels => {
      for (let i = 0; i <= 22; i++) paint(pixels, i, i < 18 ? span : 0);
    });
    reject('flat', pixels => {
      for (let i = 0; i <= 18; i++) paint(pixels, i, span, true);
    });
    for (const [key, [x, y]] of Object.entries(controls)) reject(key, pixels => { pixels[offset(x, height / 2 + y)] ^= 1; });
    const bytes = readFileSync(join(original.dir, 'corners-' + layout, old.shot.screenshot));
    function invalid(mutate) {
      const report = structuredClone(original.reports[layout]);
      const slot = report.viewports.find(v => v.viewport.height === height);
      const shot = slot.shots.find(s => s.phase === 'minimum');
      const png = Buffer.from(bytes);
      mutate(report, shot, png);
      assert.throws(() => { validateReport(report, layout); readMinimum(report, height, png, PNG); });
      negatives++;
    }
    invalid(report => { report.cleanup = false; });
    invalid(report => { report.audit.blocked.push('blocked'); });
    invalid((_, shot) => { shot.stageY = 1; });
    invalid((_, shot) => { shot.coverage.reference.bottom--; });
    invalid((report, shot) => { report.screenshots[shot.screenshot] = 'bad'; });
    invalid((_, shot, png) => { png[png.length - 1] ^= 1; });
  }
  console.log(JSON.stringify({ status: 'SELF_TEST_PASS', positives, negatives, synthetic: true }));
}

function main(args) {
  assert(args.length === 1 || args.length === 2, 'Usage: node check-water-2829.mjs [C205] <candidate-dir> | --self-test');
  assert.equal(sha(readFileSync(decoder)), decoderHash, 'PNG decoder');
  const { PNG } = createRequire(import.meta.url)(decoder);
  const dir = args.length === 2 ? resolve(args[0]) : baseline;
  const original = readRun(dir, PNG, true);
  if (args.at(-1) === '--self-test') return selfTest({ ...original, dir }, PNG);
  const candidate = readRun(resolve(args.at(-1)), PNG);
  const results = candidate.frames.map((frame, i) => {
    const old = original.frames[i];
    assert.equal(candidate.reports[frame.layout].inputs.fixture, original.reports[frame.layout].inputs.fixture, 'fixture');
    for (const key of ['configuration', 'buildOptions', 'bases', 'keep']) {
      assert.deepEqual(frame.shot[key], old.shot[key], key);
    }
    return { ...compare(old, frame.data), sha256: frame.shot.sha256 };
  });
  const passed = results.every(result => !result.failures.length);
  console.log(JSON.stringify({ status: passed ? 'WATER_PASS' : 'WATER_FAIL', baseline: original.hashes,
    candidate: candidate.hashes, results }, null, 2));
  if (!passed) process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error('INVALID_WATER_EVIDENCE', error.message);
  process.exitCode = 2;
}
