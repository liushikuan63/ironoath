#!/usr/bin/env node
/** Actual Cocos pointer acceptance of ordered manual heroes on owned dev/ops fixtures. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { retainResponseWait } from './lib/runtime-response-wait.mjs';
import { armyCounts, subtractUnits, hasExactMarchUnits, isSameRepeat } from './lib/march-evidence.mjs';
import { startPreviewServer } from './lib/preview-server.mjs';
import { hideGuideBoard } from './lib/guide-overlay.mjs';
import { clickNodeViaCocos, resolveCocosClickPoint } from './lib/cocos-click.mjs';
import { redactEvidence } from './lib/runtime-evidence-redaction.mjs';

const backend = process.env.MANUAL_HEROES_BACKEND;
const token = process.env.MANUAL_HEROES_OPS_TOKEN;
const out = process.env.MANUAL_HEROES_OUT;
const ownerPath = process.env.MANUAL_HEROES_OWNER;
const config = process.env.MANUAL_HEROES_CONFIG;
const webRoot = process.env.MANUAL_HEROES_ROOT;
const previewPort = Number(process.env.MANUAL_HEROES_PORT);
if (!backend || !token || !out || !ownerPath || !config || !webRoot || !process.env.CODEX_THREAD_ID) process.exit(2);
try {
  const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  const origin = new URL(backend);
  if (origin.origin !== backend || origin.hostname !== '127.0.0.1'
      || Number(origin.port) !== owner.port || owner.storage !== 'memory'
      || owner.newUidOnly !== true || owner.threadId !== process.env.CODEX_THREAD_ID
      || owner.cityLevel !== 16 || owner.timeSpeed !== 100
      || !Number.isSafeInteger(previewPort) || previewPort !== owner.previewPort
      || path.resolve(config) !== path.resolve(owner.candidate, 'config')
      || path.resolve(webRoot) !== path.resolve(owner.repo, 'client/build/web-mobile')
      || path.dirname(path.resolve(ownerPath)) !== path.resolve(out)
      || !fs.statSync(out).isDirectory() || !fs.statSync(path.join(config, 'hero.json')).isFile()
      || !fs.statSync(path.join(webRoot, 'index.html')).isFile()
      || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw Error('Owned fixture mismatch');
  process.kill(owner.pid, 0);
} catch {
  console.error('Missing current owned memory fixture receipt; no network action');
  process.exit(2);
}

const checks = [];
const requests = [];
const inventorySnapshots = [];
const snapshots = [];
const emittedDispatches = [];
const cleanupErrors = [];
let uid, browser, preview, page, failure, baseline, expectedUnits, expectedHeroes;
let exit = 1;
let browserClosed = false;
let previewClosed = false;

function check(label, passed) {
  checks.push({ label, passed: Boolean(passed) });
  console.log((passed ? 'PASS ' : 'FAIL ') + label);
  if (!passed) throw Error(label);
}

function responseWait(route) {
  return retainResponseWait(page.waitForResponse(response =>
    response.url() === backend + route && response.request().method() === 'POST'));
}

async function api(method, route, body, ops = false) {
  const response = await fetch(backend + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(uid && !ops ? { 'X-Player-Id': uid } : {}),
      ...(ops ? { 'X-Ops-Token': token } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  const reply = await response.json();
  requests.push(redactEvidence({ method, route, body, reply }));
  check(method + ' ' + route, reply.code === 0);
  return reply.data;
}

async function wait(label, read, accept, limit = 60000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) {
      check(label, true);
      return value;
    }
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  check(label, false);
}

/** Read production state and current pooled node identities without mutating it. */
function readScene() {
  const cc = window.cc;
  const game = cc.director.getScene().getChildByName('Canvas').getChildByName('Game');
  const bootstrap = game.getComponent('GameBootstrap');
  const overlay = bootstrap.marchCompose;
  const world = game.getChildByName('world').getComponent('WorldMap');
  const nodes = [];
  const walk = (node, ancestors) => {
    if (!node.activeInHierarchy) return;
    nodes.push({
      name: node.name, uuid: node.uuid, parent: node.parent?.name,
      ancestors, text: node.getComponent('cc.Label')?.string ?? '',
    });
    node.children.forEach(child => walk(child, [...ancestors, node.name]));
  };
  walk(game.parent, []);
  const center = world.node.worldPosition;
  const resources = [...world.drawnEntities]
    .filter(([key, node]) => key.startsWith('RESOURCE:') && node.activeInHierarchy)
    .map(([key, node]) => {
      const refs = world.refs.get(node);
      const target = refs?.spriteNode.activeInHierarchy ? refs.spriteNode : node;
      return { key, uuid: target.uuid,
        distance: Math.hypot(target.worldPosition.x - center.x, target.worldPosition.y - center.y) };
    }).sort((left, right) => left.distance - right.distance);
  const home = [...world.drawnEntities]
    .filter(([key, node]) => key.startsWith('CITY:') && node.activeInHierarchy)
    .map(([key, node]) => ({ key, uuid: node.uuid }));
  return {
    nodes, resources, home, selectedKey: world.selectedKey,
    worldSession: { ready: bootstrap.root.api.worldReady,
      generation: bootstrap.root.api.worldGeneration, navKey: bootstrap.nav.current() },
    view: overlay?.view ?? null, heroPage: overlay?.heroPage ?? null,
    lastMarch: bootstrap.root.lastMarch,
  };
}

/** Observe a fresh component update after world initialization without mutating the scene. */
function waitWorldUpdate() {
  return new Promise(resolve => {
    const cc = window.cc;
    const director = cc?.director;
    const event = cc?.Director?.EVENT_AFTER_UPDATE;
    const baselineFrame = director?.getTotalFrames?.();
    if (!director || !event || !Number.isFinite(baselineFrame)) {
      resolve({ accepted: false, reason: 'after-update-unavailable', baselineFrame, frames: [] });
      return;
    }
    const frames = [];
    const finish = reason => {
      clearTimeout(timer);
      director.off(event, tick);
      resolve({ accepted: frames.length > 0, reason, baselineFrame, frames });
    };
    const tick = () => {
      const frame = director.getTotalFrames();
      if (Number.isFinite(frame) && frame > baselineFrame) {
        frames.push(frame);
        finish(null);
      }
    };
    const timer = setTimeout(() => finish('after-update-timeout'), 2000);
    director.on(event, tick);
  });
}

async function scene() { return page.evaluate(readScene); }

async function saveSnapshot(phase, screenshot) {
  const state = await scene();
  snapshots.push({ phase, viewport: page.viewportSize(), view: state.view,
    heroPage: state.heroPage, nodes: state.nodes });
  if (screenshot) await page.screenshot({ path: path.join(out, screenshot) });
  return state;
}

/** Read the target and its real ScrollView viewport through the validated UI camera. */
function readVisibility({ uuid, cameraName }) {
  const cc = window.cc;
  const root = cc.director.getScene();
  let target, camera;
  const find = node => {
    if (node.uuid === uuid) target = node;
    if (node.name === cameraName && node.getComponent('cc.Camera')) camera = node.getComponent('cc.Camera');
    node.children.forEach(find);
  };
  find(root);
  if (!target || !camera) return null;
  const canvas = document.querySelector('canvas').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const rectangle = node => {
    const box = node.getComponent('cc.UITransform');
    const size = box.contentSize;
    const anchor = box.anchorPoint;
    const corners = [[-anchor.x, -anchor.y], [1 - anchor.x, 1 - anchor.y]].map(([x, y]) => {
      const world = box.convertToWorldSpaceAR(new cc.Vec3(x * size.width, y * size.height, 0));
      const screen = camera.worldToScreen(new cc.Vec3(world.x, world.y, world.z));
      return { x: canvas.left + screen.x / dpr, y: canvas.top + canvas.height - screen.y / dpr };
    });
    return { left: Math.min(...corners.map(point => point.x)), right: Math.max(...corners.map(point => point.x)),
      top: Math.min(...corners.map(point => point.y)), bottom: Math.max(...corners.map(point => point.y)) };
  };
  let viewport = target.parent;
  while (viewport && !viewport.getComponent('cc.ScrollView')) viewport = viewport.parent;
  const scroll = viewport?.getComponent('cc.ScrollView');
  return { target: rectangle(target), viewport: viewport ? rectangle(viewport) : null,
    viewportUuid: viewport?.uuid, offset: scroll?.getScrollOffset().y,
    maxOffset: scroll?.getMaxScrollOffset().y };
}

async function nodeGeometry(uuid) {
  const state = await scene();
  const target = state.nodes.find(node => node.uuid === uuid);
  check('当前交互目标仍在活动场景树', Boolean(target));
  const hostName = target.ancestors.includes('MarchHeroPicker') ? 'MarchHeroPicker' : 'MarchCompose';
  const host = state.nodes.find(node => node.name === 'DialogContent' && node.parent === hostName);
  if (!host) return null;
  const point = await page.evaluate(resolveCocosClickPoint, { uuid: host.uuid });
  check('滚动窗口坐标通过引擎自检', point.verified);
  return page.evaluate(readVisibility, { uuid, cameraName: point.camera });
}

function fullyVisibleInScroll(geometry) {
  const target = geometry?.target;
  const viewport = geometry?.viewport;
  return Boolean(target && viewport && target.left >= viewport.left + 1
    && target.right <= viewport.right - 1 && target.top >= viewport.top + 1
    && target.bottom <= viewport.bottom - 1);
}

async function drag(uuid, upward, fromButton = false) {
  const geometry = await nodeGeometry(uuid);
  check('真实滚动目标具有ScrollView窗口', Boolean(geometry?.viewport));
  const rectangle = geometry.viewport;
  const point = fromButton ? await page.evaluate(resolveCocosClickPoint, { uuid }) : null;
  const margin = fromButton ? 2 : Math.min(30, (rectangle.bottom - rectangle.top) / 5);
  const top = rectangle.top + margin;
  const bottom = rectangle.bottom - margin;
  const start = point ? { x: point.x, y: point.y }
    : { x: (rectangle.left + rectangle.right) / 2, y: upward ? bottom : top };
  const end = { x: start.x, y: upward ? top : bottom };
  const selectedBefore = fromButton ? (await scene()).view.heroes.selectedIds : null;
  if (fromButton) {
    requests.push({ kind: 'button-scroll-start', uuid, point, geometry, start, end, selectedBefore });
    check('短屏拖动起点位于真实按钮与ScrollView净区', point.verified && point.node === '武将选择'
      && fullyVisibleInScroll(geometry)
      && start.x > geometry.target.left + 1 && start.x < geometry.target.right - 1
      && start.y > geometry.target.top + 1 && start.y < geometry.target.bottom - 1
      && start.x > rectangle.left + 1 && start.x < rectangle.right - 1
      && start.y > rectangle.top + 1 && start.y < rectangle.bottom - 1);
  }
  // Observe the engine's actual pointer dispatch without calling a UI action or changing its gates.
  const observer = fromButton ? await page.evaluateHandle(uuid => {
    const pending = [window.cc.director.getScene()];
    let node;
    while (pending.length > 0) {
      const current = pending.pop();
      if (current.uuid === uuid) { node = current; break; }
      pending.push(...current.children);
    }
    if (!node?.activeInHierarchy) throw Error('The drag button is no longer active');
    const events = [];
    const record = event => events.push({ type: event.type,
      target: { name: event.target?.name, uuid: event.target?.uuid },
      currentTarget: { name: event.currentTarget?.name, uuid: event.currentTarget?.uuid } });
    const types = ['touch-start', 'touch-cancel', 'touch-end'];
    types.forEach(type => node.on(type, record));
    return { node, record, types, events };
  }, uuid) : null;
  let pointerEvents = [];
  try {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 16 });
    await page.mouse.up();
    await page.waitForTimeout(350);
  } finally {
    if (observer) {
      try {
        pointerEvents = await observer.evaluate(observation => {
          observation.types.forEach(type => observation.node.off(type, observation.record));
          return observation.events;
        });
      } finally { await observer.dispose(); }
    }
  }
  const after = await nodeGeometry(uuid);
  requests.push({ kind: 'real-scroll', upward, fromButton,
    before: geometry, after, ...(fromButton ? { uuid, point, start, end, pointerEvents,
      selectedBefore, selectedAfter: (await scene()).view.heroes.selectedIds } : {}) });
  if (fromButton) {
    check('短屏真实按钮收到拖动起始触摸', pointerEvents.some(event => event.type === 'touch-start'
      && event.target.uuid === uuid && event.currentTarget.uuid === uuid));
    check('短屏拖动由ScrollView取消按钮点击', pointerEvents.some(event => event.type === 'touch-cancel'
      && event.target.uuid === uuid) && !pointerEvents.some(event => event.type === 'touch-end'));
  }
  return { before: geometry, after };
}

async function reveal(uuid) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const geometry = await nodeGeometry(uuid);
    if (!geometry?.viewport) return;
    const target = geometry.target;
    const viewport = geometry.viewport;
    if (target.top >= viewport.top + 1 && target.bottom <= viewport.bottom - 1) return;
    const upward = target.bottom > viewport.bottom;
    const moved = await drag(uuid, upward);
    check('真实滚动使目标继续接近可见净区', Math.abs(moved.after.offset - moved.before.offset) > 0.5);
  }
  throw Error('The actual pointer scroll did not reveal its target');
}

async function tap(options, revealTarget = true) {
  let target = options;
  if (options.name?.startsWith('Nav-')) {
    const mapped = await page.evaluate(name => {
      const game = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game');
      const node = game.getComponent('PanelNav').buttonNodes.get(name.slice(4));
      return { uuid: node?.uuid, valid: node && window.cc.isValid(node, true),
        active: node?.activeInHierarchy,
        listening: node?.hasEventListener('touch-start') };
    }, options.name);
    check('导航使用当前有效按钮映射', mapped.valid && mapped.active && mapped.listening);
    target = { uuid: mapped.uuid };
  } else {
    const state = await scene();
    const node = state.nodes.find(node => (options.uuid ? node.uuid === options.uuid : node.name === options.name)
      && (!options.within || node.ancestors.includes(options.within)));
    check('真实点击目标存在于当前可见层', Boolean(node));
    target = { uuid: node.uuid };
    if (revealTarget && node.ancestors.includes('MarchCompose')) await reveal(node.uuid);
  }
  const observer = options.observeTouchStart ? await page.evaluateHandle(uuid => {
    const pending = [window.cc.director.getScene()];
    let node;
    while (pending.length > 0) {
      const current = pending.pop();
      if (current.uuid === uuid) { node = current; break; }
      pending.push(...current.children);
    }
    if (!node?.activeInHierarchy || !window.cc.isValid(node, true)) {
      throw Error('The observed tap target is no longer active');
    }
    // Require an existing production touch receiver before adding an observer.
    if (!node.hasEventListener('touch-end')) throw Error('The observed button has no production touch-end listener');
    const events = [];
    const record = event => events.push({ type: event.type, phase: event.eventPhase,
      target: { name: event.target?.name, uuid: event.target?.uuid },
      currentTarget: { name: event.currentTarget?.name, uuid: event.currentTarget?.uuid } });
    // Target capture runs before a production listener can close or destroy the node.
    node.on('touch-start', record, undefined, true);
    return { node, record, events };
  }, target.uuid) : null;
  let point = null;
  let pointerEvents = null;
  try {
    point = await clickNodeViaCocos(page, target);
  } finally {
    try {
      if (observer) pointerEvents = await observer.evaluate(observation => {
        observation.node.off('touch-start', observation.record, undefined, true);
        return observation.events;
      });
    } finally {
      requests.push({ kind: 'click', options, target, point, pointerEvents });
      if (observer) await observer.dispose();
    }
  }
  check('真实引擎鼠标点击已执行' + (options.name ?? options.uuid), point.clicked);
  if (options.observeTouchStart) {
    check('SCOUT禁编辑按钮收到真实触摸起始', pointerEvents.some(event => event.type === 'touch-start'
      && event.target.uuid === target.uuid && event.currentTarget.uuid === target.uuid));
  }
}

async function heroButton(index, primary = false, { observeTouchStart = false } = {}) {
  const state = await scene();
  const name = primary ? '武将设主将' : '武将选择';
  const node = state.nodes.find(node => node.name === name && node.parent === 'heroOption' + index
    && node.ancestors.includes('MarchHeroPicker'));
  check('当前分页武将按钮存在', Boolean(node));
  await tap({ uuid: node.uuid, observeTouchStart });
}

async function selectedEquals(label, ids) {
  return wait(label, scene, state => isDeepStrictEqual(state.view?.heroes?.selectedIds, ids), 10000);
}

async function openPicker() {
  await tap({ name: '编成武将', within: 'MarchCompose' });
  await wait('真实打开随军武将名单层', scene,
    state => state.nodes.some(node => node.name === 'MarchHeroPicker'), 10000);
}

async function chooseThree(prefix, testRemove) {
  await openPicker();
  const first = await scene();
  const options = first.view.heroes.options;
  check(prefix + '真实名册7人且服务端上限至少3', options.length === 7 && first.view.heroes.limit >= 3);
  check(prefix + '名册中文名均来自响应且没有裸id', options.every(hero => hero.name && hero.name !== hero.heroId));
  const ids = [options[0].heroId, options[3].heroId, options[6].heroId];
  await heroButton(0);
  await selectedEquals(prefix + '第一页真实选择首名', ids.slice(0, 1));
  await tap({ name: '武将下一页', within: 'MarchHeroPicker' });
  await wait(prefix + '真实切到第2页', scene, state => state.heroPage === 1, 10000);
  await heroButton(0);
  await selectedEquals(prefix + '第二页追加顺序正确', ids.slice(0, 2));
  await tap({ name: '武将下一页', within: 'MarchHeroPicker' });
  await wait(prefix + '真实切到第3页且末项可见', scene,
    state => state.heroPage === 2 && state.nodes.some(node => node.name === 'heroName'
      && node.parent === 'heroOption0' && node.text === options[6].name), 10000);
  await heroButton(0);
  await selectedEquals(prefix + '第7名真实追加且保留点击顺序', ids);
  await heroButton(0, true);
  const ordered = [ids[2], ids[0], ids[1]];
  await selectedEquals(prefix + '第7名真实设为主将且其余顺序保持', ordered);
  if (testRemove) {
    await tap({ name: '武将上一页', within: 'MarchHeroPicker' });
    await wait(prefix + '返回第2页', scene, state => state.heroPage === 1, 10000);
    await heroButton(0);
    await selectedEquals(prefix + '移除副将保持其余顺序', ordered.slice(0, 2));
    await heroButton(0);
    await selectedEquals(prefix + '重新选择追加尾部', ordered);
  }
  return ordered;
}

async function inventory(phase) {
  const counts = armyCounts(await api('GET', '/army/list'));
  inventorySnapshots.push({ phase, counts });
  return counts;
}

async function finishGather(receipt, prefix) {
  await wait(prefix + '真实行军抵达采集', () => api('GET', '/world/marches'),
    value => value.marches.some(march => march.marchId === receipt.data.march.marchId
      && march.status === 'GATHERING' && isDeepStrictEqual(march.units, expectedUnits)));
  await api('POST', '/world/collectGather', { requestId: randomUUID(), marchId: receipt.data.march.marchId });
  await wait(prefix + '真实返城且队伍清空', () => api('GET', '/world/marches'), value => value.marches.length === 0);
}

try {
  const device = 'manual-heroes-browser-' + randomUUID();
  const init = await api('POST', '/player/init', {
    requestId: randomUUID(), deviceId: device, nickName: '手动选将验收', clientTime: Date.now(),
  });
  uid = init.playerId;
  check('自有提速新号主城16', init.cityLevel === 16);
  const heroRows = JSON.parse(fs.readFileSync(path.join(config, 'hero.json'), 'utf8')).rows;
  const heroes = heroRows.filter((hero, index, rows) => rows.findIndex(row => row.id === hero.id) === index).slice(0, 7);
  check('7名英雄夹具来自冻结配置且均有中文名', heroes.length === 7 && heroes.every(hero => hero.name && hero.name !== hero.id));
  await api('POST', '/ops/mail/send', {
    requestId: randomUUID(), playerId: uid, title: '手动选将验收夹具',
    text: '仅本次自有内存新号的7名英雄输入，用于手动选将真实交互验收', actor: 'manual-heroes-acceptance',
    rewards: heroes.map(hero => ({ type: 'HERO', id: hero.id, count: 1, name: hero.name })),
  }, true);
  const claim = await api('POST', '/mail/claimAll', { requestId: randomUUID() });
  const roster = await api('GET', '/hero/list');
  const rosterIds = roster.heroes.map(hero => hero.heroId);
  check('真实领取7名不同英雄且无失败邮件', claim.failed.length === 0 && rosterIds.length === 7
    && new Set(rosterIds).size === 7 && heroes.every(hero => rosterIds.includes(hero.id)));
  const lineup = await api('POST', '/hero/lineup', {
    requestId: randomUUID(), presetIndex: 0, main: heroes[0].id, sub1: null, sub2: null,
  });
  check('真实上阵带兵上限至少20', lineup.troopCap >= 20);
  await api('POST', '/city/upgrade', { requestId: randomUUID(), configId: 'barracks', gridX: 4, gridY: 4 });
  const army = await wait('真实兵营完成解锁', () => api('GET', '/army/list'), value => value.units.some(unit => unit.unlocked));
  const unit = army.units.find(unit => unit.unlocked);
  expectedUnits = [{ unitId: unit.unitId, count: 10 }];
  await api('POST', '/army/train', { requestId: randomUUID(), unitId: unit.unitId, count: 20 });
  await wait('真实训练20兵完成', () => api('GET', '/army/list'),
    value => (value.units.find(row => row.unitId === unit.unitId)?.count ?? 0) >= 20);
  baseline = await inventory('baseline');

  preview = await startPreviewServer({ root: webRoot, backend, host: '127.0.0.1', port: previewPort });
  preview.assertRewritten();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(deviceId => localStorage.setItem('ironoath.deviceId', deviceId), device);
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('request', request => {
    if (request.method() === 'POST' && ['/world/march', '/world/scout']
      .some(route => request.url() === backend + route)) {
      emittedDispatches.push({ url: request.url(), body: request.postDataJSON() });
    }
  });
  page.on('pageerror', error => requests.push(redactEvidence({ kind: 'pageerror', message: error.message })));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) requests.push(redactEvidence({
      kind: 'console', level: message.type(), message: message.text(),
    }));
  });
  const initialized = responseWait('/player/init');
  await page.goto(preview.origin, { waitUntil: 'domcontentloaded' });
  check('浏览器登录同一自有备兵UID', (await (await initialized).json()).data.playerId === uid);
  await page.waitForFunction(() => Boolean(window.cc?.director?.getScene()));
  await page.waitForTimeout(1000);
  await page.evaluate(hideGuideBoard);
  if ((await scene()).nodes.some(node => node.name === '离线汇总知道了')) {
    await tap({ name: '离线汇总知道了' });
    await wait('真实关闭离线汇总', scene, state => !state.nodes.some(node => node.name === '离线汇总知道了'));
  }
  const suppressed = await page.evaluate(() => {
    const guide = window.cc.director.getScene().getChildByName('Canvas').getChildByName('Game')
      .getChildByName('Guide')?.getComponent('GuideView');
    if (!guide || typeof guide.setOverlaySuppressed !== 'function') return false;
    guide.setOverlaySuppressed('manual-heroes-acceptance-fixture', true);
    return !guide.node.activeInHierarchy;
  });
  check('显式抑制本次验收引导遮罩', suppressed);
  if ((await scene()).nodes.some(node => node.name === 'giftPopup')) {
    await tap({ name: 'close', within: 'giftPopup' });
    await wait('真实关闭备兵礼包遮罩', scene, state => !state.nodes.some(node => node.name === 'giftPopup'));
  }
  await tap({ name: 'Nav-world' });
  await wait('真实地图资源绘出', scene, state => state.resources.length > 0);
  await saveSnapshot('map-prepared', 'map-prepared.png');

  await tap({ name: 'Nav-more' });
  await wait('真实展开更多后搜索入口可见', scene,
    state => state.nodes.some(node => node.name === 'Nav-targets'));
  await tap({ name: 'Nav-targets' });
  const searchResponse = responseWait('/world/searchTargets');
  await tap({ name: 'SearchButton', within: 'targets' });
  const actualSearch = await searchResponse;
  const searchReply = await actualSearch.json();
  requests.push({ kind: 'actual-target-search', body: actualSearch.request().postDataJSON(), reply: searchReply });
  check('真实搜索返回可打开玩家城', searchReply.code === 0 && searchReply.data.targets.length > 0);
  const targetState = await wait('真实目标行已绘出', scene,
    state => state.nodes.some(node => node.name === 'TargetRow' && node.ancestors.includes('targets')));
  const row = targetState.nodes.find(node => node.name === 'TargetRow' && node.ancestors.includes('targets'));
  await tap({ uuid: row.uuid });
  await wait('真实玩家城编成层出现侦察入口', scene, state => state.view?.targetId
    && state.nodes.some(node => node.name === '编成侦察'), 10000);
  const scoutHeroes = await chooseThree('玩家城', true);
  await saveSnapshot('player-selected', 'player-heroes-selected.png');
  await tap({ name: '武将返回', within: 'MarchHeroPicker' });
  await tap({ name: '编成侦察', within: 'MarchCompose' });
  const scoutState = await wait('SCOUT真实切换并保留有序草稿', scene, state => state.view?.mode === 'SCOUT'
    && state.view.heroes.applicable === false && isDeepStrictEqual(state.view.heroes.selectedIds, scoutHeroes), 10000);
  check('SCOUT名册明确禁编辑', scoutState.view.heroes.options.every(hero => !hero.canToggle && !hero.canSetPrimary));
  await openPicker();
  await saveSnapshot('scout-retained', 'scout-heroes-retained.png');
  await heroButton(0, false, { observeTouchStart: true });
  await selectedEquals('SCOUT真实点击禁用选择仍保留草稿', scoutHeroes);
  await tap({ name: '武将返回', within: 'MarchHeroPicker' });
  await tap({ name: '编成侦察', within: 'MarchCompose' });
  await wait('回切出征恢复同一有序名单', scene, state => state.view?.mode === 'MARCH'
    && state.view.heroes.applicable && isDeepStrictEqual(state.view.heroes.selectedIds, scoutHeroes), 10000);
  await tap({ name: '编成取消', within: 'MarchCompose' });
  await wait('取消真实关闭玩家城编成', scene, state => !state.nodes.some(node => node.name === 'MarchCompose'));
  check('SCOUT切换与取消均没有派遣', emittedDispatches.length === 0
    && (await api('GET', '/world/marches')).marches.length === 0);
  check('SCOUT切换取消后逐兵种库存不变', isDeepStrictEqual(await inventory('after-scout-cancel'), baseline));

  const beforeGatherWorld = (await scene()).worldSession;
  check('采集前已离开世界且保留真实generation', beforeGatherWorld.ready === false
    && beforeGatherWorld.navKey === 'targets' && Number.isSafeInteger(beforeGatherWorld.generation));
  const gatherGeneration = beforeGatherWorld.generation;
  const viewportRequestWait = retainResponseWait(page.waitForRequest(request =>
    request.url() === backend + '/world/viewport' && request.method() === 'POST', { timeout: 15000 }));
  await tap({ name: 'Nav-world' });
  const readyGatherWorld = await wait('采集重入同一generation世界已初始化', scene, state =>
    state.worldSession.ready === true && state.worldSession.navKey === 'world'
      && state.worldSession.generation === gatherGeneration, 15000);
  const viewportRequest = await viewportRequestWait;
  const viewportResponse = await viewportRequest.response();
  check('采集重入新发出的viewport有真实响应', viewportResponse !== null);
  const viewportReply = await viewportResponse.json();
  requests.push({ kind: 'actual-world-viewport-after-reentry', method: viewportRequest.method(),
    url: viewportRequest.url(), body: viewportRequest.postDataJSON(),
    status: viewportResponse.status(), reply: viewportReply });
  check('采集重入viewport真实响应成功', viewportResponse.ok() && viewportReply.code === 0);
  const gatherWorldUpdate = await page.evaluate(waitWorldUpdate);
  requests.push({ kind: 'world-reentry-update', before: beforeGatherWorld,
    ready: readyGatherWorld.worldSession, update: gatherWorldUpdate });
  check('新世界初始化后真实组件更新帧通过', gatherWorldUpdate.accepted);
  const map = await wait('采集前新世界真实地图资源可选', scene, state =>
    state.worldSession.ready === true && state.worldSession.navKey === 'world'
      && state.worldSession.generation === gatherGeneration && state.resources.length > 0);
  const resource = map.resources[0];
  let resourcePoint;
  // Map refreshes recycle marker nodes. Re-resolve the same business target only before any input.
  for (let attempt = 0; attempt < 3; attempt++) {
    const currentMap = await wait('同一采集资源仍在真实地图', scene,
      state => state.resources.some(candidate => candidate.key === resource.key), 10000);
    const currentResource = currentMap.resources.find(candidate => candidate.key === resource.key);
    resourcePoint = await clickNodeViaCocos(page, { uuid: currentResource.uuid });
    requests.push({ kind: 'resource-pointer-attempt', key: resource.key,
      uuid: currentResource.uuid, attempt, point: resourcePoint });
    if (resourcePoint.clicked) break;
    check('资源重解析仅允许尚未输入的失效节点', resourcePoint.clicked === false
      && ['node-not-found', 'node-inactive'].includes(resourcePoint.reason));
  }
  check('同一资源通过真实引擎鼠标输入选择', resourcePoint?.clicked === true);
  await wait('真实选中资源目标', scene, state => state.selectedKey === resource.key, 10000);
  await tap({ name: 'MarchButton' });
  await wait('采集新草稿为空名单', scene, state => state.view?.targetKind === 'RESOURCE'
    && state.view.heroes.selectedIds.length === 0, 10000);
  await tap({ name: 'row-＋', within: 'composeRow0' });
  expectedHeroes = await chooseThree('采集', false);
  const namesById = new Map((await scene()).view.heroes.options.map(hero => [hero.heroId, hero.name]));
  const expectedNames = expectedHeroes.map(id => namesById.get(id));
  await saveSnapshot('gather-selected', 'gather-heroes-selected.png');

  await page.setViewportSize({ width: 1440, height: 666 });
  await page.waitForTimeout(600);
  await tap({ name: '武将上一页', within: 'MarchHeroPicker' });
  await wait('短屏真实返回第2页', scene, state => state.heroPage === 1, 10000);
  await tap({ name: '武将上一页', within: 'MarchHeroPicker' });
  const shortState = await wait('短屏真实返回第一页', scene, state => state.heroPage === 0, 10000);
  const shortButton = shortState.nodes.find(node => node.name === '武将选择' && node.parent === 'heroOption0'
    && node.ancestors.includes('MarchHeroPicker'));
  await reveal(shortButton.uuid);
  const beforeScroll = await nodeGeometry(shortButton.uuid);
  check('短屏名册确有可滚动正文', beforeScroll.maxOffset > 5);
  const scroll = await drag(shortButton.uuid, true, true);
  check('短屏真实拖动确实改变滚动偏移', scroll.after.offset > scroll.before.offset + 1);
  await selectedEquals('短屏拖动后没有误选或改变名单顺序', expectedHeroes);
  await saveSnapshot('short-scrolled', 'short-heroes-scrolled.png');
  await tap({ name: '武将下一页', within: 'MarchHeroPicker' });
  await tap({ name: '武将下一页', within: 'MarchHeroPicker' });
  const shortLast = await wait('短屏真实到达第7名所在末页', scene, state => state.heroPage === 2
    && state.nodes.some(node => node.name === 'heroName' && node.parent === 'heroOption0'
      && node.text === namesById.get(expectedHeroes[0])), 10000);
  const lastName = shortLast.nodes.find(node => node.name === 'heroName' && node.parent === 'heroOption0'
    && node.ancestors.includes('MarchHeroPicker'));
  const lastButton = shortLast.nodes.find(node => node.name === '武将选择' && node.parent === 'heroOption0'
    && node.ancestors.includes('MarchHeroPicker'));
  const lastPrimary = shortLast.nodes.find(node => node.name === '武将设主将' && node.parent === 'heroOption0'
    && node.ancestors.includes('MarchHeroPicker'));
  check('短屏末页姓名与两个真实动作节点均存在', Boolean(lastName && lastButton && lastPrimary));
  const reachability = { kind: 'short-last-page-reachability', heroId: expectedHeroes[0],
    heroName: namesById.get(expectedHeroes[0]), selectedBefore: shortLast.view.heroes.selectedIds };
  requests.push(reachability);
  await reveal(lastName.uuid);
  reachability.nameGeometry = await nodeGeometry(lastName.uuid);
  check('短屏末页第7名姓名完整显示于滚动净区', fullyVisibleInScroll(reachability.nameGeometry));
  await reveal(lastButton.uuid);
  reachability.buttonGeometry = await nodeGeometry(lastButton.uuid);
  check('短屏末页第7名选择按钮完整显示于滚动净区', fullyVisibleInScroll(reachability.buttonGeometry));
  await heroButton(0);
  reachability.selectedAfterRemove = (await selectedEquals('短屏末页真实移除第7名',
    expectedHeroes.slice(1))).view.heroes.selectedIds;
  await heroButton(0);
  reachability.selectedAfterReselect = (await selectedEquals('短屏末页真实重选第7名追加尾部',
    [...expectedHeroes.slice(1), expectedHeroes[0]])).view.heroes.selectedIds;
  await reveal(lastPrimary.uuid);
  reachability.primaryGeometry = await nodeGeometry(lastPrimary.uuid);
  check('短屏末页第7名主将按钮完整显示于滚动净区', fullyVisibleInScroll(reachability.primaryGeometry));
  await heroButton(0, true);
  reachability.selectedAfterRestore = (await wait('短屏末页第7名仍可达', scene,
    state => state.heroPage === 2 && isDeepStrictEqual(state.view?.heroes?.selectedIds, expectedHeroes)
      && state.nodes.some(node => node.uuid === lastName.uuid
        && node.text === namesById.get(expectedHeroes[0])), 10000)).view.heroes.selectedIds;
  await reveal(lastButton.uuid);
  reachability.finalButtonGeometry = await nodeGeometry(lastButton.uuid);
  check('短屏末页恢复原名单后选择入口仍完整可见', fullyVisibleInScroll(reachability.finalButtonGeometry));
  await saveSnapshot('short-last-page', 'short-heroes-last-page.png');
  await tap({ name: '武将返回', within: 'MarchHeroPicker' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(600);
  await selectedEquals('短屏恢复后编成保留完整有序武将', expectedHeroes);
  await saveSnapshot('first-compose', 'first-compose.png');

  const firstResponseWait = responseWait('/world/march');
  await tap({ name: '编成出征', within: 'MarchCompose' });
  const firstResponse = await firstResponseWait;
  const firstBody = firstResponse.request().postDataJSON();
  const firstReply = await firstResponse.json();
  requests.push({ kind: 'first-march', body: firstBody, reply: firstReply });
  check('首次真实采集携带10兵及非空有序武将', firstBody.action === 'GATHER'
    && hasExactMarchUnits(firstBody, firstReply, expectedUnits)
    && isDeepStrictEqual(firstBody.heroes, expectedHeroes));
  await wait('首次成功缓存完整手动名单', scene, state => isDeepStrictEqual(state.lastMarch?.heroes, expectedHeroes));
  check('首次真实按兵种扣除10兵', isDeepStrictEqual(await inventory('first-deducted'), subtractUnits(baseline, expectedUnits)));
  await finishGather(firstReply, '首次');
  check('首次返还后逐兵种库存完整', isDeepStrictEqual(await inventory('first-returned'), baseline));
  check('首次完整往返全程恰有一次派遣', emittedDispatches.length === 1
    && emittedDispatches[0].url === backend + '/world/march'
    && isDeepStrictEqual(emittedDispatches[0].body, firstBody));
  const returningMap = await scene();
  const home = returningMap.home.find(city => city.key === 'CITY:' + uid);
  check('自身城真实图标可选', Boolean(home));
  await tap({ uuid: home.uuid });
  await wait('真实选中自身城', scene, state => state.selectedKey === home.key, 10000);
  await tap({ name: 'MarchButton' });
  await wait('无在外队伍时真实再次出征入口可见', scene, state => state.nodes.some(node => node.name === 'RepeatLast'));
  const repeatRequests = [];
  const capture = request => {
    if (request.url() === backend + '/world/march' && request.method() === 'POST') repeatRequests.push(request.postDataJSON());
  };
  page.on('request', capture);
  await tap({ name: 'RepeatLast' });
  await wait('真实再次出征确认层打开', scene, state => state.nodes.some(node => node.name === 'RepeatMarchOverlay'));
  const summary = await page.getByRole('dialog', { name: '确认再次出征' }).textContent();
  const indices = expectedNames.map(name => summary.indexOf(name));
  check('再次确认中文武将与主副顺序完整', indices.every(index => index >= 0)
    && indices.every((index, position) => position === 0 || index > indices[position - 1])
    && expectedHeroes.every(id => !summary.includes(id)));
  await page.waitForTimeout(350);
  check('再次确认打开时零派遣', repeatRequests.length === 0);
  await saveSnapshot('repeat-confirm', 'repeat-heroes-confirm.png');
  const secondResponseWait = responseWait('/world/march');
  await tap({ name: 'confirm', within: 'RepeatMarchOverlay' });
  const secondResponse = await secondResponseWait;
  const secondBody = secondResponse.request().postDataJSON();
  const secondReply = await secondResponse.json();
  page.off('request', capture);
  requests.push({ kind: 'repeat-march', body: secondBody, reply: secondReply });
  check('一次明确确认仅有一次派遣', repeatRequests.length === 1);
  check('再次真实出征保持英雄顺序且请求与行军ID各不同', isSameRepeat(firstBody, secondBody,
    firstReply, secondReply, expectedUnits) && isDeepStrictEqual(secondBody.heroes, expectedHeroes));
  await wait('再次成功提示真实可见', scene, state => state.nodes.some(node => node.text.startsWith('已再次出征：')));
  await saveSnapshot('repeat-sent', 'repeat-heroes-sent.png');
  check('再次真实按兵种扣除相同10兵', isDeepStrictEqual(await inventory('repeat-deducted'), subtractUnits(baseline, expectedUnits)));
  await finishGather(secondReply, '再次');
  check('再次返还后逐兵种库存完整', isDeepStrictEqual(await inventory('repeat-returned'), baseline));
  check('两次完整往返全程恰有两次出征且无侦察发送', emittedDispatches.length === 2
    && emittedDispatches.every(item => item.url === backend + '/world/march')
    && isDeepStrictEqual(emittedDispatches[1].body, secondBody));
  check('所有浏览器轮次无脚本和控制台错误', !requests.some(request => request.kind === 'pageerror'
    || request.kind === 'console' && request.level === 'error'));
  exit = 0;
} catch (error) {
  failure = redactEvidence({ name: error.name, message: error.message, stack: error.stack });
  console.error(failure);
  if (page) {
    await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
    const diagnosis = await scene().catch(() => null);
    fs.writeFileSync(path.join(out, 'failure-scene.actual.json'), JSON.stringify(redactEvidence(diagnosis), null, 2));
  }
} finally {
  if (browser) {
    try { await browser.close(); browserClosed = true; }
    catch (error) { exit = 1; cleanupErrors.push({ stage: 'browser-close', message: error.message }); }
  }
  if (preview) {
    try { await preview.close(); previewClosed = true; }
    catch (error) { exit = 1; cleanupErrors.push({ stage: 'preview-close', message: error.message }); }
  }
  fs.writeFileSync(path.join(out, 'result.actual.json'), JSON.stringify(redactEvidence({
    exit, checks, requests, emittedDispatches, inventorySnapshots, snapshots, uid, failure,
    baseline, expectedUnits, expectedHeroes,
    cleanup: { browserClosed, previewClosed, errors: cleanupErrors },
    boundary: 'Owned new memory city16/start2M/time100 UID. Seven heroes are explicit configured dev/ops-mail fixtures. Real Cocos pointers, actual HTTP first/repeat GATHER, per-unit deduction/return, paginated hero ordering and SCOUT mode round-trip. Native WeChat, ordinary1x hero acquisition, real battle losses and actual SCOUT dispatch remain unexercised.',
  }), null, 2));
  console.log(JSON.stringify({ exit, passed: checks.filter(item => item.passed).length,
    failed: checks.filter(item => !item.passed).length, failure }));
}
process.exit(exit);
