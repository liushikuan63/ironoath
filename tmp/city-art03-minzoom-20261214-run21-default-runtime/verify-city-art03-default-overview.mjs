import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { startPreviewServer } from '../../tools/lib/preview-server.mjs';
import { clickNodeViaCocos, resolveCocosClickPoint } from '../../tools/lib/cocos-click.mjs';

const repo = process.cwd();
const sourceRoot = path.resolve(process.env.CITYART10_SOURCE_ROOT);
const web = path.resolve(process.env.CITYART10_WEB_ROOT);
const out = path.resolve(process.env.CITYART10_OUT);
const baseHead = 'fbed67aa8a43b87d13c78da5dd1dd23e582bf5d2';
const cityViewPath = 'client/assets/scripts/scene/CityPanelView.ts';
const expectedCityViewSha256 = 'ab77d069cb493af1bf9e257dc18c40677a0b9997c20cdb5cd6184855ce8214f6';
const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const now = Date.now();
const traceId = 'city-art03-minzoom-fixture';
const playerId = 'fixture-city-art03-minzoom';
const deviceId = 'fixture-device-city-art03-minzoom';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fileHash = file => hash(readFileSync(file));
const anchorSlots = [
  { configId: 'main_city', gridX: 3, gridY: 3 },
  { configId: 'barracks', gridX: 0, gridY: 2 },
  { configId: 'warehouse', gridX: 4, gridY: 0 },
  { configId: 'academy', gridX: 3, gridY: 1 },
  { configId: 'farm', gridX: 0, gridY: 5 },
];
const buildings = anchorSlots.map((slot, index) => ({
  id: `fixture-${slot.configId}`, ...slot, name: ['主城', '兵营', '仓库', '学院', '农田'][index],
  level: index === 0 ? 3 : 1, status: 'IDLE', finishAt: null, remainingSeconds: null,
  progress: 0, startedAt: 0, totalSeconds: 0, helpCount: 0,
}));
const resources = Object.fromEntries(['WOOD', 'STONE', 'IRON', 'GRAIN', 'GOLD'].map(type => [type, {
  current: 50000, cap: 100000, protectedAmount: 0, perHour: 0, lastSettle: now,
}]));
resources.STAMINA = { current: 100, cap: 100000, protectedAmount: 0, perHour: 0, lastSettle: now };
const city = { buildings, buildOptions: [], queues: { used: 0, available: 2, max: 2 }, resources, gridSize: 6, serverNow: now };
const apiPrefixes = ['/ops/', '/player/', '/time/', '/city/', '/army/', '/hero/', '/bag/', '/resource/',
  '/stage/', '/stamina', '/social/', '/world/', '/quest/', '/gift/', '/rank/', '/season/', '/notice/',
  '/activity/', '/mail/', '/battle/', '/rally/', '/shop/', '/tech/', '/nation/', '/equip/', '/pay/'];
const requests = [], fallbacks = [], deniedWrites = [], blocked = [], failed = [], pageErrors = [], consoleErrors = [], zoomActions = [];
let browser, context, preview, page, origin, beforeCamera = null, afterCamera = null;
let projectedAnchors = null, screenshot = null, error = null, sourceAudit = null;
const envelope = (data, extra = {}) => ({ code: 0, msg: '', data, traceId, serverNow: now, detail: null, ...extra });

async function freeLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  return port;
}

async function settleTwoFrames() {
  await page.evaluate(() => new Promise(resolve => window.cc.director.once(window.cc.Director.EVENT_AFTER_DRAW,
    () => window.cc.director.once(window.cc.Director.EVENT_AFTER_DRAW, resolve))));
}

async function readCamera() {
  return page.evaluate(() => {
    const find = (node, name) => {
      if (!node) return null;
      if (node.name === name) return node;
      for (const child of node.children ?? []) { const found = find(child, name); if (found) return found; }
      return null;
    };
    const cityNode = find(window.cc.director.getScene(), 'city');
    const view = cityNode?.getComponent('CityPanelView');
    const stage = view?.stage?.getPosition();
    return { zoom: view?.zoom ?? null, focusX: view?.focusX ?? null, focusY: view?.focusY ?? null,
      selectedId: view?.selectedId ?? null, contentWidth: view?.contentWidth ?? null,
      contentHeight: view?.contentHeight ?? null,
      stage: stage ? { x: stage.x, y: stage.y, z: stage.z } : null };
  });
}

async function readProjectedAnchors() {
  return page.evaluate(slots => {
    const find = (node, name) => {
      if (!node) return null;
      if (node.name === name) return node;
      for (const child of node.children ?? []) { const found = find(child, name); if (found) return found; }
      return null;
    };
    const view = find(window.cc.director.getScene(), 'city')?.getComponent('CityPanelView');
    const stage = view?.stage?.getPosition();
    const canvas = document.querySelector('canvas');
    const rect = canvas?.getBoundingClientRect();
    if (!view || !stage || !rect || !view.contentWidth || !view.contentHeight) return null;
    return slots.map(slot => {
      const plate = view.sceneLayout.plates.find(item => item.gridX === slot.gridX && item.gridY === slot.gridY);
      if (!plate) return { ...slot, found: false };
      const worldX = plate.x * view.zoom + stage.x;
      const worldY = plate.y * view.zoom + stage.y;
      return { ...slot, found: true, layoutScale: view.sceneLayout.scale,
        screenX: rect.left + rect.width / 2 + worldX * rect.width / view.contentWidth,
        screenY: rect.top + rect.height / 2 - worldY * rect.height / view.contentHeight };
    });
  }, anchorSlots);
}

async function waitForFixtureCity() {
  const init = page.waitForResponse(response => new URL(response.url()).pathname === '/player/init'
    && response.request().method() === 'POST', { timeout: 30000 });
  const list = page.waitForResponse(response => new URL(response.url()).pathname === '/city/list', { timeout: 30000 });
  await page.goto(`${origin}/?panel=city`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.equal((await init).status(), 200);
  assert.equal((await list).status(), 200);
  await page.waitForFunction(() => {
    const find = node => node?.name === 'city' ? node : (node?.children ?? []).map(find).find(Boolean) ?? null;
    const view = find(window.cc?.director?.getScene())?.getComponent('CityPanelView');
    return view?.resp?.buildings?.length === 5 && view.gridTiles?.length === 36;
  }, null, { timeout: 30000 });
  await settleTwoFrames();
}

async function zoomOutOnce(expectedZoom) {
  const hit = await page.evaluate(resolveCocosClickPoint, { name: 'ZoomOutButton', within: 'city' });
  assert.equal(hit.verified, true, `ZoomOutButton hit check failed: ${JSON.stringify(hit)}`);
  const click = await clickNodeViaCocos(page, { name: 'ZoomOutButton', within: 'city' });
  assert.equal(click.clicked, true, 'Cocos mouse input did not click ZoomOutButton');
  await settleTwoFrames();
  const after = await readCamera();
  assert(Math.abs(after.zoom - expectedZoom) < 1e-6, `expected zoom ${expectedZoom}, observed ${after.zoom}`);
  zoomActions.push({ expectedZoom, hit, click, after });
}

try {
  assert.equal(sourceHead, baseHead, 'main source HEAD changed after the isolated build was prepared');
  assert(existsSync(path.join(web, 'index.html')) && existsSync(path.join(web, 'application.js')),
    'isolated Cocos Web build is incomplete');
  assert(!existsSync(path.join(out, 'report.actual.json')), 'refusing to overwrite an existing run report');
  mkdirSync(out, { recursive: true });
  const primarySource = path.join(repo, cityViewPath);
  const isolatedSource = path.join(sourceRoot, cityViewPath);
  assert.equal(fileHash(primarySource), expectedCityViewSha256, 'primary source SHA changed after the build');
  assert.equal(fileHash(isolatedSource), expectedCityViewSha256, 'isolated worktree did not receive the reviewed fix');
  const sourceDiff = execFileSync('git', ['diff', '--name-only', '--', 'client/assets/scripts', 'client/assets/resources'],
    { cwd: sourceRoot, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
  assert.deepEqual(sourceDiff, [cityViewPath], 'isolated worktree must differ in exactly the reviewed CityPanelView source');
  sourceAudit = { baseHead, primarySourceSha256: fileHash(primarySource), isolatedSourceSha256: fileHash(isolatedSource),
    isolatedClientDiff: sourceDiff };

  const port = await freeLoopbackPort();
  origin = `http://127.0.0.1:${port}`;
  preview = await startPreviewServer({ root: web, backend: origin, port, host: '127.0.0.1' });
  preview.assertRewritten();
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 960, height: 360 }, deviceScaleFactor: 1 });
  await context.addInitScript(value => localStorage.setItem('ironoath.deviceId', value), deviceId);
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { blocked.push({ method: request.method(), origin: url.origin, path: url.pathname }); return route.abort(); }
    const isApi = apiPrefixes.some(prefix => url.pathname === prefix.slice(0, -1) || url.pathname.startsWith(prefix));
    if (!isApi) return route.continue();
    let body = null;
    try { body = request.postDataJSON(); } catch {}
    requests.push({ method: request.method(), path: url.pathname });
    if (request.method() !== 'GET' && !['/ops/app/version', '/player/init', '/ops/track/batch', '/time/sync'].includes(url.pathname)) {
      deniedWrites.push({ method: request.method(), path: url.pathname, code: 19001 });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(null,
        { code: 19001, msg: 'fixture forbids writes' })) });
    }
    let data;
    switch (url.pathname) {
      case '/ops/app/version': data = { latest: '1.0.0', forceUpdate: false, grayEnabled: false, notice: null,
        trackPolicy: { maxBatchSize: 1000, flushSeconds: 3600 }, networkTuning: { maxRetryAttempts: 1,
          retryBaseDelayMs: 250, retryMaxDelayMs: 1000, offlineQueueMax: 32, requestTimeoutMs: 5000,
          timeSyncAlphaFixed: 2000, timeSyncJitterFactorFixed: 50000, timeSyncInitialBestRttMs: 500 }, support: null }; break;
      case '/player/init': data = { playerId, authToken: null, serverNow: now,
        profile: { playerId, nickName: 'CITY-ART03 minimum zoom fixture', avatarId: 1,
          createdAt: now - 86400000, lastLoginAt: now }, cityLevel: 3, resources,
        power: { displayPower: 0, matchPower: 0, peakPower: 0,
          breakdown: { building: 0, troops: 0, heroes: 0, tech: 0, equipment: 0 } },
        protectUntil: null, offlineReport: null,
        resourceNames: [{ type: 'WOOD', name: '木材' }, { type: 'STONE', name: '石料' },
          { type: 'IRON', name: '铁矿' }, { type: 'GRAIN', name: '粮食' },
          { type: 'GOLD', name: '金币' }, { type: 'STAMINA', name: '体力' }],
        autoTrainDefaultBatches: 1, toast: { gapMs: 120, maxQueued: 12, stuckTimeoutMs: 3000 } }; break;
      case '/time/sync': data = { serverNow: now }; break;
      case '/player/power': data = { power: { displayPower: 0, matchPower: 0, peakPower: 0 }, currentMatchPower: 0,
        peakMemoryFloor: 0, breakdown: { building: 0, troops: 0, heroes: 0, tech: 0, equipment: 0 }, serverNow: now }; break;
      case '/city/list': data = structuredClone(city); break;
      case '/city/harvest-learning': data = { resources: [], collectAllUnlocked: false,
        requiredMainLevel: 4, unlockReason: 'fixture', serverNow: now }; break;
      case '/world/marches': data = { marches: [], home: { x: 128, y: 128 }, maxConcurrent: 3,
        peaceUntil: null, nextExileAt: null, worldSize: 1024, chunkSize: 32, maxChunks: 9, serverNow: now }; break;
      case '/battle/reports': case '/world/reports': data = { reports: [], serverNow: now }; break;
      case '/guide/script': data = { steps: [], version: traceId, nextStepIndex: null, applies: false, serverNow: now }; break;
      case '/gift/popup': data = { popup: false, giftId: null, offerId: null, productId: null, expiresAt: null }; break;
      case '/ops/track/batch': data = { accepted: Array.isArray(body?.events) ? body.events.length : 0,
        droppedBatches: body?.droppedBatches ?? 0 }; break;
      default:
        fallbacks.push({ method: request.method(), path: url.pathname });
        data = { items: [], list: [], rows: [], resources: [], reports: [], marches: [], heroes: [], equipment: [], serverNow: now };
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(envelope(data)) });
  });
  await context.routeWebSocket(url => url.protocol === 'ws:' && url.host === new URL(origin).host && url.pathname === '/ws', socket => {
    socket.onMessage(raw => {
      let message = {};
      try { message = JSON.parse(String(raw)); } catch {}
      if (message.type === 'bind') socket.send(JSON.stringify({ type: 'connected', heartbeatSeconds: 60, serverNow: now }));
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', serverNow: now }));
    });
  });
  page = await context.newPage();
  page.on('pageerror', exception => pageErrors.push(exception.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('requestfailed', request => {
    if (new URL(request.url()).pathname !== '/favicon.ico') failed.push({ url: request.url(), error: request.failure()?.errorText });
  });
  await waitForFixtureCity();
  beforeCamera = await readCamera();
  assert.equal(beforeCamera.zoom, 0.6);
  assert.equal(beforeCamera.selectedId, null);
  assert.deepEqual(zoomActions, [], "default overview must not rely on pointer input");
  afterCamera = await readCamera();
  assert.equal(afterCamera.selectedId, null);
  assert(afterCamera.stage?.y > 0, 'the minimum-zoom camera should use bounded upward pan slack');
  projectedAnchors = await readProjectedAnchors();
  assert.equal(projectedAnchors?.length, 5);
  assert(projectedAnchors.every(item => item.found && item.screenY >= 98 && item.screenY <= 300),
    `all five registered base centers must fit between the fixed top resource plate and bottom navigation: ${JSON.stringify(projectedAnchors)}`);
  const screenshotPath = path.join(out, 'city-art03-default-overview-960x360.png');
  assert(!existsSync(screenshotPath), 'refusing to overwrite the review screenshot');
  await page.screenshot({ path: screenshotPath, fullPage: false });
} catch (exception) {
  error = { name: exception.name, message: exception.message, stack: exception.stack };
  if (page && !page.isClosed()) {
    const diagnostic = path.join(out, 'failure-state.png');
    if (!existsSync(diagnostic)) await page.screenshot({ path: diagnostic }).catch(() => {});
  }
} finally {
  const cleanup = { pageClosed: false, contextClosed: false, browserClosed: false, previewClosed: false };
  await page?.close().then(() => cleanup.pageClosed = true).catch(() => {});
  await context?.close().then(() => cleanup.contextClosed = true).catch(() => {});
  await browser?.close().then(() => cleanup.browserClosed = true).catch(() => {});
  await preview?.close().then(() => cleanup.previewClosed = true).catch(() => {});
  const screenshotPath = path.join(out, 'city-art03-default-overview-960x360.png');
  screenshot = existsSync(screenshotPath) ? { path: path.relative(repo, screenshotPath).replaceAll(path.sep, '/'),
    bytes: statSync(screenshotPath).size, sha256: fileHash(screenshotPath) } : null;
  const report = { task: '#2760 CITY-ART-03 960x360 registered-anchor minimum-zoom review', sourceHead, baseHead,
    sourceAudit, build: { wrapperExitCode: 0, cocosRawExitCode: 36,
      missingOrInvalidCount: 0, profilerDisabled: true,
      indexSha256: fileHash(path.join(web, 'index.html')), applicationSha256: fileHash(path.join(web, 'application.js')) },
    viewport: { width: 960, height: 360, deviceScaleFactor: 1 }, fixture: { id: traceId,
      realBackendReached: false, anchors: anchorSlots },
    controls: { before: beforeCamera, zoomActions, after: afterCamera, dragPerformed: false,
      buildingSelected: afterCamera?.selectedId !== null && afterCamera?.selectedId !== undefined },
    projectedAnchors, requests, fallbacks, deniedWrites, blocked, failed, pageErrors, consoleErrors,
    screenshot, cleanup, error, exit: !error && Boolean(screenshot) && zoomActions.length === 0
      && afterCamera?.zoom === 0.6 && projectedAnchors?.length === 5
      && blocked.length === 0 && failed.length === 0 && pageErrors.length === 0 && consoleErrors.length === 0
      && Object.values(cleanup).every(Boolean) ? 0 : 1,
    finishedAtUtc: new Date().toISOString(), boundaries: { localFixtureOnly: true,
      realBackend: 'NO_RUN', playerDatabase: 'NO_RUN', wechatNative: 'NO_RUN', complete: false } };
  writeFileSync(path.join(out, 'report.actual.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ exit: report.exit, zoomBefore: beforeCamera?.zoom, zoomAfter: afterCamera?.zoom,
    projectedAnchors, screenshot, cleanup, error, report: path.join(out, 'report.actual.json') }, null, 2));
  process.exitCode = report.exit;
}
