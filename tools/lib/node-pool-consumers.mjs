/** 六个生产行池的可失败规则与测试页干预；不代表 heap/GC/FPS 测量。 */
import { canonical, validateNodePoolABOwner } from './node-pool-ab.mjs'
export { canonical, validateNodePoolABOwner }

export const CONSUMERS = Object.freeze([
  { id: 'bag.rows', panel: 'bag', component: 'BagPanelView', pool: 'rowPool', drawn: 'drawnRows', root: 'Row', maps: [] },
  { id: 'hero.rows', panel: 'hero', component: 'HeroPanelView', pool: 'rowPool', drawn: 'drawnRows', root: 'HeroRow', maps: ['rowHeroes'] },
  { id: 'quest.rows', panel: 'quest', component: 'QuestPanelView', pool: 'rowPool', drawn: 'drawnRows', root: 'QuestRow', maps: ['rowQuestIds'] },
  { id: 'quest.activities', panel: 'quest', component: 'QuestPanelView', pool: 'activityPool', drawn: 'drawnActivity', root: 'ActivityRow', maps: [] },
  { id: 'stage.rows', panel: 'stage', component: 'StagePanelView', pool: 'rowPool', drawn: 'drawnRows', root: 'StageRow', maps: ['buttonKinds'] },
  { id: 'social.rows', panel: 'social', component: 'SocialPanelView', pool: 'rowPool', drawn: 'drawnRows', root: 'SocialRow', maps: ['rowActionIds'] },
].map((spec) => Object.freeze({ ...spec, maps: Object.freeze(spec.maps) })))
export const PANELS = [...new Set(CONSUMERS.map((spec) => spec.panel))]
export const SHARED_PANELS = ['bag', 'stage']
export const CONSUMER_RUNS = PANELS.flatMap((panel) => SHARED_PANELS.includes(panel)
  ? [{ panel, modes: ['normal', 'disabled'] }]
  : ['normal', 'disabled'].map((mode) => ({ panel, modes: [mode] })))
const HASH = /^[a-f\d]{64}$/i
const same = (a, b) => canonical(a) === canonical(b)
const integer = (n) => Number.isSafeInteger(n) && n >= 0
const must = (ok, text) => { if (!ok) throw new Error(`not-verified: ${text}`) }

/** 不接受 NODE_POOL_AB_*、ROOT、PORT 或 localhost 隐式后备。文件读取由入口负责。 */
export function consumerOptions(env) {
  for (const key of ['BACKEND_ORIGIN', 'NODE_POOL_CONSUMERS_OWNER', 'NODE_POOL_CONSUMERS_SESSION_ID']) {
    must(typeof env[key] === 'string' && env[key].trim().length > 0, `缺显式 ${key}`)
  }
  const number = (key, fallback, min, max) => {
    const value = Number(env[key] ?? fallback)
    must(Number.isSafeInteger(value) && value >= min && value <= max, `${key} 必须在 ${min}..${max}`)
    return value
  }
  const device = env.NODE_POOL_CONSUMERS_DEVICE_ID
  must(device === undefined || (typeof device === 'string' && device.length >= 8 && device.length <= 200
    && /^[\w.:-]+$/.test(device)), '显式 deviceId 形状无效（不会输出原值）')
  return { backend: env.BACKEND_ORIGIN, ownerFile: env.NODE_POOL_CONSUMERS_OWNER,
    sessionId: env.NODE_POOL_CONSUMERS_SESSION_ID, device,
    cycles: number('NODE_POOL_CONSUMERS_CYCLES', 6, 3, 30),
    warmupCycles: number('NODE_POOL_CONSUMERS_WARMUP_CYCLES', 2, 1, 10),
    port: number('NODE_POOL_CONSUMERS_PORT', 8341, 1, 65535),
    root: env.NODE_POOL_CONSUMERS_ROOT ?? 'client/build/web-mobile', out: env.NODE_POOL_CONSUMERS_OUT }
}

export function classifyConsumerRequest(method, pathname, measuring) {
  if (method === 'GET' || method === 'HEAD') return 'read'
  if (method === 'OPTIONS') return 'preflight'
  if (method === 'POST' && ['/chat/list', '/alliance/sync'].includes(pathname)) return 'read' // GameApi.postRead，不是发送/消账/业务写。
  if (method === 'POST' && ['/ops/track/batch', '/player/heartbeat'].includes(pathname)) return 'telemetry'
  if (!measuring && method === 'POST' && ['/player/init', '/ops/app/version'].includes(pathname)) return 'bootstrap'
  return 'blocked'
}

/** ActivityPanel.ts:139-158 的唯一递减文本；不含已结束、长期开放、历史首胜时刻。 */
const REMAINING = /^剩余 (?:[1-9]\d* 天(?: (?:[1-9]|1\d|2[0-3]) 小时)?|(?:[1-9]|1\d|2[0-3]) 小时(?: (?:[1-9]|[1-5]\d) 分)?|(?:[1-9]|[1-5]\d) 分)$/
export function stableConsumerApi(data, apiPath) {
  // 不递归删同名字段。只排除 response 根 serverNow 和有契约证明的组织视图采样时刻。
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return data
  const result = Object.fromEntries(Object.entries(data).filter(([key, value]) => key !== 'serverNow' || typeof value !== 'number'))
  if (apiPath === '/social/summary') for (const key of ['squad', 'alliance']) {
    // SocialProtocol.ts:181,271,391；进度、资源、lastActiveAt、departAt 等全部保留。
    if (result[key] && typeof result[key] === 'object') result[key] = Object.fromEntries(Object.entries(result[key])
      .filter(([field, value]) => field !== 'serverNow' || typeof value !== 'number'))
  }
  return result
}
export function normalizeConsumerSnapshot(raw, activityClock) {
  const value = structuredClone(raw)
  value.timeExclusions = []
  if (value.models?.lastResp) {
    const rawSummary = value.models.lastResp
    for (const [scope, object] of [['lastResp', rawSummary], ['lastResp.squad', rawSummary.squad], ['lastResp.alliance', rawSummary.alliance]]) {
      if (typeof object?.serverNow === 'number') value.timeExclusions.push({ field: `${scope}.serverNow`, excluded: object.serverNow,
        boundary: 'SocialProtocol.ts:181/271/391 明确服务器采样时刻；成员活跃时间/任务/贡献/资源均保留' })
    }
    value.models.lastResp = stableConsumerApi(rawSummary, '/social/summary')
  }
  if (typeof value.models?.rallyData?.source?.serverNow === 'number') {
    value.timeExclusions.push({ field: 'rallyData.source.serverNow', excluded: value.models.rallyData.source.serverNow,
      boundary: 'SocialProtocol.ts:1066-1070 服务器采样时刻；集结名单/状态/departAt/可见倒计时仍精确比较' })
    value.models.rallyData.source = stableConsumerApi(value.models.rallyData.source)
  }
  const rows = value.models?.activity?.rows ?? []
  const activityWindows = []
  for (const row of rows) {
    if (!REMAINING.test(row.remainingText)) continue
    const { data, requestedAtMs, receivedAtMs } = activityClock ?? {}
    must(Number.isSafeInteger(data?.serverNow) && Number.isSafeInteger(requestedAtMs)
      && Number.isSafeInteger(receivedAtMs) && requestedAtMs <= data.serverNow && data.serverNow <= receivedAtMs,
    '活动倒计时缺真实本地 1× 请求时段内的 serverNow')
    const matches = data.activities?.filter((item) => item.id === row.activityId) ?? []
    const source = matches[0]
    must(matches.length === 1 && source.name === row.name && Number.isSafeInteger(source.windowEndAt)
      && source.windowEndAt > data.serverNow, '活动倒计时缺同一真实 API 活动与结束时刻')
    const [first, second = 0] = row.remainingText.match(/\d+/g).map(Number)
    const days = row.remainingText.includes('天'), hours = row.remainingText.includes('小时')
    must(days ? second < 24 : hours ? first < 24 && second < 60 : first < 60, '活动倒计时没有使用生产展示粒度')
    const lower = days ? first * 86400 + second * 3600 : hours ? first * 3600 + second * 60 : first === 1 ? 0 : first * 60
    const upper = days ? lower + 3600 : hours ? lower + 60 : first === 1 ? 120 : lower + 60
    const seconds = Math.floor((source.windowEndAt - data.serverNow) / 1000)
    must(seconds >= lower && seconds < upper, '活动倒计时与真实 API windowEndAt/serverNow 不符')
    activityWindows.push({ activityId: row.activityId, windowEndAt: source.windowEndAt })
  }
  if (activityWindows.length > 0) value.models.activityWindows = activityWindows
  const mappedRows = new Set(), mappedPaths = new Set()
  for (const proof of value.activityLabels ?? []) {
    must(Number.isInteger(proof.index) && proof.index >= 0 && typeof proof.path === 'string'
      && !mappedRows.has(proof.index) && !mappedPaths.has(proof.path), '活动倒计时标签与模型必须一一对应')
    const row = rows[proof.index]
    const labels = value.visible.filter((item) => item.path === proof.path)
    const label = labels[0]
    must(labels.length === 1 && row && row.details === null && REMAINING.test(row.remainingText)
      && /\/ActivityRow\[\d+\]\/Detail\[0\]$/.test(proof.path)
      && label?.text === `${row.progressText}${row.rewardText ? ` · ${row.rewardText}` : ''}\n${row.remainingText}`,
    '活动时刻排除没有精确生产字段/第二行证明')
    mappedRows.add(proof.index); mappedPaths.add(proof.path)
    label.text = `${row.progressText}${row.rewardText ? ` · ${row.rewardText}` : ''}\n<activity.remainingText>`
    value.timeExclusions.push({ path: proof.path, field: `activity.rows[${proof.index}].remainingText`,
      excluded: row.remainingText, boundary: '仅 details===null 时 Detail 第二行；进度/奖励/状态/几何/窗口时间仍精确比较' })
  }
  rows.forEach((row, index) => {
    if (REMAINING.test(row.remainingText)) {
      value.timeExclusions.push({ field: `activity.rows[${index}].remainingText`, excluded: row.remainingText,
        serverNow: activityClock.data.serverNow, requestedAtMs: activityClock.requestedAtMs, receivedAtMs: activityClock.receivedAtMs,
        boundary: '真实 API 结束时刻和本地 1× 请求时段验证文案；结束时刻保留在 activityWindows 精确比较' })
      row.remainingText = '<activity.remainingText>'
    }
  })
  delete value.activityLabels
  return value
}

const semantic = (snapshot) => ({ state: snapshot?.state, visible: snapshot?.visible,
  inputHash: snapshot?.inputHash, rows: Object.fromEntries(Object.entries(snapshot?.pools ?? {})
    .map(([id, pool]) => [id, [pool.drawn, pool.presentedRows]])) })
const actionShape = (actions) => actions?.map((a) => ({ kind: a.kind, key: a.key, node: a.node,
  from: a.from, to: a.to, point: a.point, semantic: semantic(a.snapshot) }))
const apiShape = (arm) => arm?.apiInputs?.map(({ key, path, method, hashes }) => ({ key, path, method, hashes })).sort((a, b) => a.key.localeCompare(b.key))

/** 所有池、每个循环都须有证据；时间刷新次数可以不同，构造率除以各自的真实 acquire。 */
export function assessNodePoolConsumers(report) {
  const checks = []
  let failed = false
  const check = (name, condition, observed = true) => {
    checks.push({ name, pass: condition === true })
    failed ||= observed && condition !== true
  }
  const arms = Array.isArray(report?.arms) ? report.arms : []
  const missingPrerequisite = arms.some((arm) => arm.status === 'not-verified')
  const cycles = report?.workload?.cycles, warmups = report?.workload?.warmupCycles
  check('至少三轮加预热，五组双臂覆盖六池', integer(cycles) && cycles >= 3 && integer(warmups) && warmups >= 1
    && arms.length === PANELS.length * 2 && PANELS.every((panel) => ['normal', 'disabled']
      .every((mode) => arms.filter((arm) => arm.panel === panel && arm.mode === mode).length === 1)), arms.length > 0 && !missingPrerequisite)
  check('冻结输入 SHA 未漂移', ['artifact', 'sources', 'backend'].every((key) => HASH.test(report?.inputs?.before?.[key])
    && report.inputs.before[key] === report?.inputs?.after?.[key]), report?.inputs?.before != null && report?.inputs?.after != null)
  check('browser 与自有 preview 均关闭', report?.browserClosed === true && report?.previewClosed === true, report?.inputs?.before != null)
  check('不声称 heap/GC/FPS 收益', report?.claims?.heapGcBenefit === false && report?.claims?.fpsBenefit === false, report?.claims != null)
  const knownUids = new Set(arms.filter((arm) => HASH.test(arm.uidHash) && arm.loginResponses > 0).map((arm) => arm.uidHash))
  check('同一 UID 且真实登录', arms.length > 0 && HASH.test(arms[0]?.uidHash)
    && arms.every((arm) => arm.uidHash === arms[0].uidHash && arm.loginResponses > 0), (arms.length > 0 && !missingPrerequisite) || knownUids.size > 1)
  const requiredApis = { bag: ['/bag/list', '/resource/detail'], hero: ['/hero/list'],
    quest: ['/quest/list', '/activity/list'], stage: ['/stage/list', '/stamina'], social: ['/social/summary', '/chat/list', '/rally/list'] }
  for (const panel of PANELS) {
    const a = arms.find((arm) => arm.panel === panel && arm.mode === 'normal')
    const b = arms.find((arm) => arm.panel === panel && arm.mode === 'disabled')
    const paired = !!a && !!b && a.status !== 'not-verified' && b.status !== 'not-verified'
    const checkPair = (name, condition, contradicted = false) => check(name, condition, paired || contradicted)
    checkPair(`${panel}: 生产实现与发现工作负载一致`, !!a && !!b && HASH.test(a.poolSourceHash)
      && a.poolSourceHash === b.poolSourceHash && same(a.discovery, b.discovery), !!a && !!b
      && ((HASH.test(a.poolSourceHash) && HASH.test(b.poolSourceHash) && a.poolSourceHash !== b.poolSourceHash)
        || (a.discovery != null && b.discovery != null && !same(a.discovery, b.discovery))))
    const commonInputs = (a?.apiInputs ?? []).flatMap((input) => {
      const other = b?.apiInputs?.find((value) => value.key === input.key)
      return other ? [[input, other]] : []
    })
    const validApiInput = (v) => HASH.test(v.key) && integer(v.count) && v.count > 0
      && Array.isArray(v.hashes) && v.hashes.length === 1 && HASH.test(v.hashes[0])
    checkPair(`${panel}: API 数据一致（不比较自然请求次数）`, !!a && !!b && same(apiShape(a), apiShape(b))
      && [a, b].every((arm) => Array.isArray(arm.apiInputs) && arm.apiInputs.length > 0
        && requiredApis[panel].every((path) => arm.apiInputs.some((v) => v.path === path))
        && arm.apiInputs.every(validApiInput)), [a, b].filter(Boolean).some((arm) => arm.apiInputs?.some((v) => !validApiInput(v)))
      || commonInputs.some(([left, right]) => !same([left.path, left.method, left.hashes], [right.path, right.method, right.hashes])))
    if (SHARED_PANELS.includes(panel)) {
      const sharedEvidence = [[a?.contextId, b?.contextId], [a?.panelUuid, b?.panelUuid],
        [a?.reusedCache, false], [b?.reusedCache, true], [a?.loginSource, 'network'], [b?.loginSource, 'shared-page'],
        [a?.navigationSource, 'pointer'], [b?.navigationSource, 'shared-page'],
        [b?.sharedNavigation?.current, panel], [b?.sharedNavigation?.active, true], [b?.sharedNavigation?.sourceMode, 'normal'],
        [a?.restoration?.restored, true], [a?.restoration?.pools?.[`${panel}.rows`]?.patchRestored, true],
        [a?.apiRequestCount, b?.apiRequestCount]]
      checkPair(`${panel}: 同页缓存切臂、恢复 patches 且无新增数据请求`, !!a && !!b
        && HASH.test(a.contextId) && a.contextId === b.contextId && typeof a.panelUuid === 'string' && a.panelUuid.length > 0
        && a.panelUuid === b.panelUuid && a.reusedCache === false && b.reusedCache === true
        && a.loginSource === 'network' && b.loginSource === 'shared-page'
        && a.navigationSource === 'pointer' && b.navigationSource === 'shared-page'
        && b.sharedNavigation?.current === panel && b.sharedNavigation.active === true && b.sharedNavigation.sourceMode === 'normal'
        && a.restoration?.restored === true && a.restoration.pools?.[`${panel}.rows`]?.patchRestored === true
        && integer(a.apiRequestCount) && a.apiRequestCount > 0 && a.apiRequestCount === b.apiRequestCount
        && [a, b].every((arm) => Array.isArray(arm.apiInputs) && arm.apiInputs.every((input) => integer(input.count))
          && arm.apiRequestCount === arm.apiInputs.reduce((total, input) => total + input.count, 0))
        && same(a.apiInputs, b.apiInputs), (a?.restoration != null && (sharedEvidence.some(([value, expected]) => value != null && expected != null && !same(value, expected))
          || commonInputs.some(([left, right]) => left.count != null && right.count != null && left.count !== right.count)))
        || [a, b].filter(Boolean).some((arm) => integer(arm.apiRequestCount) && Array.isArray(arm.apiInputs)
          && arm.apiInputs.every((input) => integer(input.count))
          && arm.apiRequestCount !== arm.apiInputs.reduce((total, input) => total + input.count, 0)))
    }
    const commonPhases = ['warmups', 'cycles'].flatMap((kind) => (a?.[kind] ?? []).flatMap((phase) => {
      const other = b?.[kind]?.find((value) => value.cycle === phase.cycle)
      return other ? [[phase, other]] : []
    }))
    if (a && b) checkPair(`${panel}: 可见内容/几何/行数/模型与 pointer 一致`, Array.isArray(a.cycles) && a.cycles.length === cycles
      && Array.isArray(b.cycles) && b.cycles.length === cycles
      && a.cycles.every((cycle, i) => same(actionShape(cycle.actions), actionShape(b.cycles[i]?.actions))),
    commonPhases.some(([left, right]) => !same(actionShape(left.actions), actionShape(right.actions))))
    for (const arm of [a, b].filter(Boolean)) {
      const prefix = `${panel}/${arm.mode}`
      const checkArm = (name, condition, contradicted = false) => check(name, condition, arm.status !== 'not-verified' || contradicted)
      const errorKeys = ['pageErrors', 'apiErrors', 'foreignRequests', 'businessWrites']
      checkArm(`${prefix}: 无页面/接口/越界/业务写错误`, arm.failure == null
        && errorKeys.every((key) => Array.isArray(arm[key]) && arm[key].length === 0),
      errorKeys.some((key) => arm[key]?.length > 0))
      const navigationValid = (arm.navigation ?? []).every((n) => n.clicked === true && n.verified === true && n.afterVerified === true
        && Number.isFinite(n.point?.x) && Number.isFinite(n.point?.y))
      checkArm(`${prefix}: 真实导航命中且进入面板`, Array.isArray(arm.navigation) && arm.navigation.length > 0
        && navigationValid, !navigationValid)
      const warm = arm.warmups?.at(-1)?.snapshot
      const phases = [...(arm.warmups ?? []), ...(arm.cycles ?? [])]
      const template = arm.warmups?.at(-1)?.actions
      const phaseOrderValid = ['warmups', 'cycles'].every((kind) => (arm[kind] ?? []).every((phase, i) => phase.cycle === i + 1))
      const complete = arm.warmups?.length === warmups && arm.cycles?.length === cycles && phaseOrderValid
      const workloadValid = phaseOrderValid && phases.every((phase) => {
        if (!Array.isArray(phase.actions) || phase.actions.length === 0) return false
        const tabs = arm.discovery?.tabs ?? []
        if (panel !== 'stage' && (tabs.length < 2 || !tabs.every((key) => phase.actions.some((v) => v.kind === 'tab' && v.key === key)))) return false
        if (panel === 'stage' && !phase.actions.some((v) => v.kind === 'next')) return false
        if (panel === 'bag' && (!(arm.discovery?.bagTypes?.length > 0)
          || (arm.discovery.bagTypes.length > 1 && !arm.discovery.bagTypes.every((key) => phase.actions.some((v) => v.kind === 'type' && v.key === key))))) return false
        return same(actionShape(phase.actions), actionShape(template))
          && same(semantic(phase.snapshot), semantic(phase.actions.at(-1).snapshot))
      })
      checkArm(`${prefix}: 循环完整且每轮同一真实工作负载`, complete && workloadValid, !workloadValid)
      let previous = arm.baseline
      let pointerValid = true
      for (const phase of phases) {
        for (const action of phase.actions ?? []) {
          const from = previous?.state, to = action.snapshot?.state
          let transition = false
          if (action.kind === 'tab') transition = from?.tab !== to?.tab && to?.tab === action.key && to?.page === 0
          if (action.kind === 'type') transition = from?.tab === 'bag' && to?.tab === 'bag'
            && from?.subtab !== to?.subtab && to?.subtab === action.key && to?.page === 0
          if (['next', 'prev'].includes(action.kind)) transition = from?.tab === to?.tab && from?.subtab === to?.subtab
            && to?.page === from?.page + (action.kind === 'next' ? 1 : -1)
            && previous?.pager?.[action.kind]?.usable === true
            && action.node === previous.pager[action.kind].name
          pointerValid &&= action.clicked === true && action.verified === true && action.point?.reason === null
            && Number.isFinite(action.point?.x) && Number.isFinite(action.point?.y) && transition
            && same(action.from, from) && same(action.to, to) && HASH.test(action.snapshot?.inputHash)
            && Array.isArray(action.snapshot?.visible) && action.snapshot.visible.length > 0
          previous = action.snapshot
        }
        pointerValid &&= same(phase.snapshot?.state, arm.baseline?.state)
      }
      checkArm(`${prefix}: 每次真实点击有状态变化证明`, complete && pointerValid, !pointerValid)
      for (const spec of CONSUMERS.filter((item) => item.panel === panel)) {
        const snapshots = [arm.baseline, ...phases.flatMap((phase) => [...(phase.actions ?? []).map((v) => v.snapshot), phase.snapshot])]
        const validPool = (snap) => {
          const pool = snap?.pools?.[spec.id]
          return !!pool && ['created', 'initialCreated', 'constructedRows', 'factoryOutputNodes', 'acquires', 'releases', 'reused',
            'destroyedRows', 'destroyConfirmed', 'pendingDestroy', 'idle', 'live', 'drawn', 'presentedRows', 'bindingKeys',
            'detachedBindingKeys', 'danglingBindingKeys', 'bindingCleanupFailures', 'peakLive'].every((key) => integer(pool[key]))
            && pool.created === pool.initialCreated + pool.constructedRows && pool.live === pool.drawn
            && pool.factoryOutputNodes >= pool.constructedRows && pool.presentedRows <= pool.drawn
            && (pool.drawn === 0 || pool.presentedRows > 0) && pool.danglingBindingKeys === 0
            && pool.pendingDestroy === 0 && pool.destroyConfirmed === pool.destroyedRows
        }
        const validCounts = snapshots.length > 1 && snapshots.every(validPool)
        checkArm(`${prefix}/${spec.id}: 独立 factory/UUID 计数真实且已销毁`, validCounts,
          snapshots.some((snap) => snap != null && !validPool(snap)))
        const rowsPresented = phases.every((phase) => (phase.actions ?? []).some((action) => {
          const p = action.snapshot?.pools?.[spec.id]; return p?.drawn > 0 && p.presentedRows > 0
        }))
        checkArm(`${prefix}/${spec.id}: 每轮非空行实际展示`, complete && rowsPresented, !rowsPresented)
        let prev = arm.baseline?.pools?.[spec.id]
        const deltas = []
        for (const phase of phases) {
          const now = phase.snapshot?.pools?.[spec.id]
          const ok = prev && now && ['acquires', 'releases', 'reused', 'constructedRows', 'factoryOutputNodes', 'created', 'destroyedRows']
            .every((key) => now[key] >= prev[key]) && now.acquires > prev.acquires
          deltas.push(ok)
          prev = now
        }
        checkArm(`${prefix}/${spec.id}: 每轮 acquire 大于零`, complete && deltas.length === warmups + cycles && deltas.every(Boolean),
          !deltas.every(Boolean))
        const steady = arm.cycles ?? []
        if (arm.mode === 'normal') {
          let prevPool = warm?.pools?.[spec.id]
          const reuseValid = steady.every((phase) => {
            const now = phase.snapshot?.pools?.[spec.id], before = prevPool; prevPool = now
            return now && before && now.created === before.created && now.constructedRows === before.constructedRows
              && now.peakLive === before.peakLive && now.reused - before.reused === now.acquires - before.acquires
              && now.acquires > before.acquires
          })
          checkArm(`${prefix}/${spec.id}: normal 峰值收敛并真正复用`, complete && !!warm?.pools?.[spec.id] && reuseValid, !reuseValid)
        } else {
          let prevPool = arm.baseline?.pools?.[spec.id]
          const constructionValid = phases.every((phase) => {
            const now = phase.snapshot?.pools?.[spec.id], before = prevPool; prevPool = now
            return now && before && now.constructedRows - before.constructedRows === now.acquires - before.acquires
              && now.acquires > before.acquires
          })
          const bindingsCleared = (snap) => { const p = snap?.pools?.[spec.id]; return p && p.reused === 0 && p.idle === 0
            && p.detachedBindingKeys === 0 && p.bindingCleanupFailures === 0 }
          checkArm(`${prefix}/${spec.id}: disabled 构造率匹配 acquire 且无复用/idle/留存Map`, validCounts && constructionValid
            && snapshots.every(bindingsCleared), !constructionValid || snapshots.some((snap) => snap != null && !bindingsCleared(snap)))
        }
      }
      const cleanup = arm.cleanup
      check(`${prefix}: restore/destroy/Map/context 全清理`, arm.contextClosed === true && arm.inputObserverCleanup?.removed === true
        && cleanup?.confirmed === true
        && integer(cleanup.engineFrames) && cleanup.engineFrames >= 2 && cleanup.productionCleanup?.calls === 1
        && cleanup.productionCleanup.poolsCleared === true && cleanup.productionCleanup.mapsCleared === true
        && cleanup.productionCleanup.callbacksCleared === true
        && cleanup.panelDetached === true && cleanup.panelDestroyed === true && cleanup.mapsCleared === true
        && CONSUMERS.filter((spec) => spec.panel === panel).every((spec) => {
          const p = cleanup.pools?.[spec.id]
          return p?.patchRestored === true && ['bindingKeys', 'drawn', 'idle', 'live', 'pendingDestroy'].every((key) => p[key] === 0)
        }), cleanup != null)
    }
  }
  return { pass: checks.length > 0 && checks.every((value) => value.pass), failed, checks }
}

export function consumerRunOutcome(report, preflightComplete) {
  const missingPrerequisite = !preflightComplete && typeof report?.fatal === 'string'
    && /^(not-verified:|NodePool A\/B 前提不足：)/.test(report.fatal)
  const failed = (report?.fatal != null && !missingPrerequisite) || report?.verdict?.failed === true
    || report?.inputError != null || report?.browserCloseError != null
    || report?.previewCloseError != null || report?.arms?.some((arm) => arm.status === 'failed'
      || (arm.status !== 'not-verified' && arm.failure != null) || arm.cleanup?.confirmed === false || arm.closeError != null
      || arm.pageErrors?.length > 0 || arm.apiErrors?.length > 0 || arm.foreignRequests?.length > 0
      || arm.businessWrites?.length > 0)
  if (failed) return { status: 'failed', exitCode: 1 }
  if (report?.verdict?.pass === true) return { status: 'verified', exitCode: 0 }
  if (!preflightComplete || report?.arms?.some((arm) => arm.status === 'not-verified')) return { status: 'not-verified', exitCode: 2 }
  return { status: 'failed', exitCode: 1 }
}

/** page.evaluate 的唯一实现；specs 必须显式传入安装，不引用模块绑定，不调用生产 render/attach/按钮回调。 */
export function nodePoolConsumersPage({ op, panel, component, specs, mode } = {}) {
  const KEY = '__ironoathNodePoolConsumers', CLEAN = '__ironoathNodePoolConsumersCleanup', TRACE = '__ironoathNodePoolConsumersInput'
  const cc = window.cc
  const assert = (ok, message) => { if (!ok) throw new Error(`not-verified: ${message}`) }
  const invariant = (ok, message) => { if (!ok) throw new Error(message) }
  const walk = (node, fn, depth = 0) => { if (!node || depth > 64) return; fn(node); for (const child of node.children ?? []) walk(child, fn, depth + 1) }
  const scene = cc?.director?.getScene()
  const findComponent = (name) => { const found = []; walk(scene, (node) => { const c = node.getComponent?.(name); if (c) found.push(c) }); assert(found.length === 1, `需要唯一 ${name}`); return found[0] }
  const descendants = (root) => { const nodes = new Set(); walk(root, (node) => nodes.add(node)); return nodes }
  const labelText = (node, name) => node?.getChildByName(name)?.getComponent('cc.Label')?.string ?? null
  const control = (node, usable = true) => node && node.activeInHierarchy === true
    ? { name: node.name, uuid: node.uuid, usable: usable === true } : null
  const nodePath = (node) => { const parts = []; for (let n = node; n; n = n.parent) parts.unshift(n.name); return parts.join('/') }
  if (op === 'observeInput') {
    assert(scene && !window[TRACE], '输入观察器已安装或场景未就绪')
    const hosts = []
    walk(scene, (node) => { if (node.name === 'Game') hosts.push(node) })
    const host = hosts[0]
    assert(hosts.length === 1 && host.activeInHierarchy && host.getComponent?.('cc.UITransform'), '输入观察器需要唯一且激活的 Game UITransform 宿主')
    const trace = { host, events: [] }
    trace.listener = (event) => {
      trace.events.push({ type: event.type, target: nodePath(event.target), uuid: event.target?.uuid ?? null })
      if (trace.events.length > 50) trace.events.shift()
    }
    host.on('touch-start', trace.listener, undefined, true)
    window[TRACE] = trace
    return { installed: true, host: nodePath(host) }
  }
  if (op === 'stopInputObservation') {
    const trace = window[TRACE]
    if (trace) trace.host.off('touch-start', trace.listener, undefined, true)
    delete window[TRACE]
    return { removed: !window[TRACE] }
  }
  if (op === 'startup') {
    const modals = []
    walk(scene, (node) => {
      if (!node.activeInHierarchy || !['OfflineReport', 'giftPopup'].includes(node.name)) return
      const buttons = []
      walk(node, (child) => { if (child.activeInHierarchy && child.name === (node.name === 'OfflineReport' ? '离线汇总知道了' : 'close')) buttons.push(child) })
      modals.push({ name: node.name, uuid: node.uuid, close: buttons.length === 1 ? control(buttons[0]) : null })
    })
    return modals
  }
  if (op === 'diagnostics') {
    const activeLayers = []
    walk(scene, (node) => {
      if (node.activeInHierarchy && /OfflineReport|giftPopup|Guide|mask|scrim|Dialog|More|Popup/i.test(node.name)) {
        activeLayers.push({ name: node.name, uuid: node.uuid, path: nodePath(node), layer: node.layer ?? null })
      }
    })
    return { activeLayers, receivedTouches: window[TRACE]?.events ?? [] }
  }
  if (op === 'navigation') {
    const nav = findComponent('PanelNav')
    return { current: nav.current(), active: nav.panelNodes?.get(panel)?.activeInHierarchy === true,
      moreOpen: nav.moreOpen === true, target: control(nav.buttonNodes?.get(panel)), more: control(nav.buttonNodes?.get('more')) }
  }
  if (op === 'cleanupReady' || op === 'confirmCleanup') {
    const token = window[CLEAN]
    if (!token) return op === 'cleanupReady' ? false : { confirmed: false }
    const node = token.panel.deref()
    const pending = token.pending.filter((ref) => { const n = ref.deref(); return n && cc.isValid(n) })
    const pools = Object.fromEntries(token.pools.map(({ id, pool, drawn, maps, patchRestored }) => [id, {
      patchRestored, bindingKeys: maps.reduce((n, map) => n + map.size, 0), drawn: drawn.length,
      idle: pool.idleCount, live: pool.liveCount, pendingDestroy: pending.length,
    }]))
    const productionCleanup = token.exit
    const mapsCleared = token.maps.every((map) => map.size === 0)
    const result = { pools, panelDetached: !node || node.parent === null, panelDestroyed: !node || !cc.isValid(node),
      mapsCleared, engineFrames: token.frames, productionCleanup }
    result.confirmed = token.frames >= 2 && token.calls === 1 && token.error === null
      && productionCleanup?.poolsCleared === true && productionCleanup.mapsCleared && productionCleanup.callbacksCleared
      && result.panelDetached && result.panelDestroyed && mapsCleared && pending.length === 0
      && Object.values(pools).every((pool) => pool.patchRestored && pool.drawn === 0 && pool.idle === 0 && pool.live === 0 && pool.bindingKeys === 0)
    if (op === 'cleanupReady') return result.confirmed
    cc.director.off(token.frameEvent, token.onFrame)
    token.restoreObserver()
    delete window[CLEAN]
    return result
  }
  const saved = window[KEY]
  const view = saved?.view ?? findComponent(component)
  const activePanel = saved?.panel ?? panel
  const activeSpecs = saved?.specs ?? specs
  const getTabs = () => [...(view.tabButtons ?? view.tabNodes ?? new Map())].map(([a, b]) =>
    typeof a === 'string' ? { key: a, node: b } : { key: b, node: a })
  const ready = () => {
    if (!view.node.activeInHierarchy) return false
    if (activePanel === 'bag') {
      if (view.resources === null || view.bag === null) return false
      assert(view.bag.pages.some((page) => page.items.length > 0), '背包已加载但缺非空物品页；同号合法物品前提不足')
      return true
    }
    if (activePanel === 'hero') return view.panel?.heroes?.length > 0
    if (activePanel === 'stage') return view.list?.rows?.length > 0
    if (activePanel === 'social') return view.data != null && (view.tab !== 'chat' || view.chatData != null) && (view.tab !== 'rally' || view.rallyData != null)
    if (activePanel === 'quest') return ['signin', 'activity'].includes(view.tab) ? view.activity != null
      : view.listsByScope?.has(({ quest: 'QUEST', achievement: 'ACHIEVEMENT', firstkill: 'FIRST_KILL' })[view.tab]) === true
    return false
  }
  const cacheKeys = activePanel === 'bag' ? ['bag', 'resources'] : ['list', 'stamina']
  const cacheValue = () => Object.fromEntries(cacheKeys.map((key) => [key, view[key]]))
  if (op === 'ready') return ready()
  if (op === 'install') {
    assert((!saved || saved.restored) && !window[CLEAN] && ['normal', 'disabled'].includes(mode), '重复安装或非法 mode')
    const reusedCache = saved?.restored === true
    if (reusedCache) {
      assert(['bag', 'stage'].includes(panel) && saved.panel === panel && saved.mode === 'normal' && mode === 'disabled', '仅背包或关卡允许同页顺序切臂')
      assert(cacheKeys.every((key) => view[key] === saved.cache.values[key])
        && JSON.stringify(cacheValue()) === saved.cache.json, `同页${panel}缓存发生变化，拒绝跨输入切臂`)
    }
    assert(Array.isArray(specs) && specs.length > 0, '缺生产池清单')
    const state = { view, panel, specs, mode, reusedCache, pools: [] }
    window[KEY] = state // 半途安装失败仍有可恢复的清理句柄。
    for (const spec of specs) {
      const pool = view[spec.pool]
      assert(pool && Array.isArray(pool.free) && Array.isArray(view[spec.drawn]), `${spec.id} 池/行字段不符`)
      assert(spec.maps.every((key) => view[key] instanceof Map), `${spec.id} 绑定Map不符`)
      const original = Object.fromEntries(['factory', 'acquire', 'release'].map((key) => [key, pool[key]]))
      const descriptors = Object.fromEntries(Object.keys(original).map((key) => [key, Object.getOwnPropertyDescriptor(pool, key)]))
      const allIds = new Set(), acquiredIds = new Set()
      for (const root of [...pool.free, ...view[spec.drawn]]) {
        acquiredIds.add(root.uuid); walk(root, (node) => allIds.add(node.uuid))
      }
      const s = { spec, pool, original, descriptors, initialCreated: pool.createdCount, constructedRows: 0, factoryOutputNodes: 0,
        acquires: 0, releases: 0, reused: 0, destroyedRows: 0, destroyConfirmed: 0, pending: [], bindingCleanupFailures: 0,
        peakLive: pool.liveCount, source: ['constructor', 'acquire', 'release', 'releaseAll', 'destroy', 'newNode', 'factory']
          .map((key) => [key, String(pool[key])]), wrappers: {} }
      s.dispose = (root) => {
        const subtree = descendants(root)
        for (const key of spec.maps) for (const [k, v] of view[key]) if (subtree.has(k) || subtree.has(v)) view[key].delete(k)
        for (const key of spec.maps) for (const [k, v] of view[key]) if (subtree.has(k) || subtree.has(v)) s.bindingCleanupFailures++
        root.removeFromParent(); root.destroy()
        assert(root.parent === null && !cc.isValid(root, true), '归还行未 detach/请求销毁')
        s.destroyedRows++; s.pending.push(new WeakRef(root)) // 弱引用确认，不用数组强留已销毁节点。
      }
      s.wrappers.factory = function () {
        const root = original.factory.call(this)
        assert(root instanceof cc.Node && root.name === spec.root && cc.isValid(root, true), `factory 必须返回 fresh real Cocos ${spec.root}`)
        const nodes = descendants(root)
        for (const node of nodes) assert(typeof node.uuid === 'string' && !allIds.has(node.uuid), `factory 复用已有 UUID: ${spec.root}`)
        for (const node of nodes) allIds.add(node.uuid)
        s.constructedRows++; s.factoryOutputNodes += nodes.size
        return root
      }
      s.wrappers.acquire = function () {
        const root = original.acquire.call(this)
        assert(root.name === spec.root, 'acquire 返回错误行')
        s.acquires++; if (acquiredIds.has(root.uuid)) s.reused++; acquiredIds.add(root.uuid)
        s.peakLive = Math.max(s.peakLive, pool.liveCount)
        return root
      }
      s.wrappers.release = function (root) {
        original.release.call(this, root); s.releases++
        if (mode === 'disabled') {
          const index = pool.free.indexOf(root)
          assert(index >= 0, '生产 release 没归还到 idle；不能假装禁复用有效')
          pool.free.splice(index, 1); s.dispose(root)
        }
      }
      state.pools.push(s)
      for (const key of Object.keys(original)) Object.defineProperty(pool, key, { configurable: true, writable: true, value: s.wrappers[key] })
      if (mode === 'disabled') for (const root of pool.free.splice(0)) s.dispose(root)
    }
  }
  const state = window[KEY]
  assert(state, '未安装六池量具')
  const restorePatches = () => Object.fromEntries(state.pools.map((s) => {
    for (const key of Object.keys(s.original)) {
      if (s.descriptors[key]) Object.defineProperty(s.pool, key, s.descriptors[key]); else delete s.pool[key]
    }
    return [s.spec.id, { patchRestored: Object.keys(s.original).every((key) => s.pool[key] === s.original[key]) }]
  }))
  if (op === 'restore') {
    assert(['bag', 'stage'].includes(activePanel) && state.mode === 'normal' && !state.restored, '仅背包或关卡 normal 臂允许保留缓存恢复')
    for (const s of state.pools) for (const key of Object.keys(s.original)) assert(s.pool[key] === s.wrappers[key], 'pool patch unexpectedly replaced')
    const pools = restorePatches()
    state.restored = true
    state.cache = { values: cacheValue(), json: JSON.stringify(cacheValue()) }
    return { restored: Object.values(pools).every((pool) => pool.patchRestored), pools }
  }
  if (op === 'cleanup') {
    const patches = restorePatches()
    const originalDestroy = view.onDestroy, descriptor = Object.getOwnPropertyDescriptor(view, 'onDestroy')
    assert(typeof originalDestroy === 'function', '生产组件缺 onDestroy，无法观察销毁出口')
    const token = { panel: new WeakRef(view.node), pending: [], pools: [],
      maps: Object.entries(view).filter(([key, value]) => value instanceof Map && key !== 'listsByScope').map(([, value]) => value),
      callbacks: ({ bag: ['onUseItem', 'onOpenBatch'], hero: ['onHeroAction', 'onLineupEdit', 'onCompose'],
        quest: ['onClaim', 'onClaimActivity', 'onActivityOpened', 'onScopeRequested', 'onPromptVisibility'],
        stage: ['onChallenge', 'onSweep', 'onBuyStamina', 'onRetryStamina'],
        social: ['onRowAction', 'onHelpAll', 'onDonate', 'onSocialCreate', 'onCancelConfirmation', 'onSocialExit',
          'onSocialTransfer', 'onSocialExpand',
          'onSocialApply', 'onSocialJoin', 'onSocialReview', 'onSocialSetRole', 'onNation', 'onSocialResearch', 'onChatEnter',
          'onRallyEnter', 'onRallyRetry', 'onRallyJoin', 'onRallyQuit', 'onRallyCancel', 'onChatChannel', 'onChatOpenPeer', 'onChatSend',
          'onChatOpenReport', 'onChatAction', 'onChatManageBlocks', 'onChatTurnPage'] })[activePanel],
      calls: 0, error: null, exit: null, frames: 0, frameEvent: cc.Director.EVENT_END_FRAME }
    for (const s of state.pools) {
      for (const root of new Set([...view[s.spec.drawn], ...s.pool.free])) token.pending.push(new WeakRef(root))
      token.pending.push(...s.pending)
      token.pools.push({ id: s.spec.id, pool: s.pool, drawn: view[s.spec.drawn],
        maps: s.spec.maps.map((key) => view[key]), patchRestored: patches[s.spec.id].patchRestored })
    }
    let restored = false
    token.restoreObserver = () => {
      if (restored) return
      if (descriptor) Object.defineProperty(view, 'onDestroy', descriptor); else delete view.onDestroy
      restored = true
    }
    Object.defineProperty(view, 'onDestroy', { configurable: true, writable: true, value: function () {
      token.calls++
      try { return originalDestroy.call(this) }
      catch (error) { token.error = String(error); throw error }
      finally {
        token.exit = { calls: token.calls, poolsCleared: token.pools.every((item, index) => item.drawn.length === 0
          && item.pool.idleCount === 0 && item.pool.liveCount === 0 && view[state.pools[index].spec.pool] === null),
        mapsCleared: token.maps.every((map) => map.size === 0), callbacksCleared: token.callbacks.every((key) => view[key] === null) }
        token.restoreObserver()
      }
    } })
    token.onFrame = () => { token.frames++ }
    cc.director.on(token.frameEvent, token.onFrame)
    window[CLEAN] = token
    view.node.removeFromParent(); view.node.destroy()
    delete window[KEY]
    return { requested: true }
  }
  assert(ready(), `${activePanel} 当前状态/真实数据不足`)
  for (const s of state.pools) for (const key of Object.keys(s.original)) assert(s.pool[key] === s.wrappers[key], 'pool patch unexpectedly replaced')
  const visible = [], paths = new Map()
  const round = (n) => Math.round(n * 1000) / 1000
  const ownBox = (node) => {
    const transform = node.getComponent('cc.UITransform')
    if (!transform) return null
    const { width, height, anchorX, anchorY } = transform
    const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) =>
      transform.convertToWorldSpaceAR({ x: x - anchorX * width, y: y - anchorY * height, z: 0 }))
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y)
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
  }
  const color = (value) => value ? [value.r, value.g, value.b, value.a] : null
  const visit = (node, parentPath = '') => {
    if (!node.activeInHierarchy) return
    const index = node.parent ? node.parent.children.filter((n) => n.name === node.name).indexOf(node) : 0
    const path = `${parentPath}/${node.name}[${index}]`
    paths.set(node, path)
    const transform = node.getComponent('cc.UITransform'), label = node.getComponent('cc.Label'), sprite = node.getComponent('cc.Sprite')
    const graphics = node.getComponent('cc.Graphics'), mask = node.getComponent('cc.Mask'), box = ownBox(node)
    visible.push({ path, text: label?.string ?? null, fontSize: label?.fontSize ?? null, lineHeight: label?.lineHeight ?? null,
      color: color(label?.color), labelEnabled: label ? label.enabled !== false : null,
      graphics: graphics ? { enabled: graphics.enabled !== false, fillColor: color(graphics.fillColor),
        strokeColor: color(graphics.strokeColor), lineWidth: graphics.lineWidth } : null,
      box: box ? [box.x, box.y, box.width, box.height].map(round) : null,
      size: transform ? [transform.width, transform.height].map(round) : null,
      position: [node.position.x, node.position.y, node.position.z].map(round),
      sprite: sprite?.spriteFrame?.name ?? null, spriteEnabled: sprite ? sprite.enabled !== false : null,
      spriteColor: color(sprite?.color), mask: mask ? mask.enabled !== false : false })
    for (const child of node.children) visit(child, path)
  }
  visit(view.node)
  const presented = (node) => {
    if (!node.activeInHierarchy) return false
    const box = ownBox(node)
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0) return false
    let left = box.x, bottom = box.y, right = box.x + box.width, top = box.y + box.height
    for (let parent = node.parent; parent; parent = parent.parent) {
      const mask = parent.getComponent('cc.Mask')
      if (parent === view.node || (mask && mask.enabled !== false)) {
        const clip = ownBox(parent)
        if (clip) { left = Math.max(left, clip.x); bottom = Math.max(bottom, clip.y); right = Math.min(right, clip.x + clip.width); top = Math.min(top, clip.y + clip.height) }
      }
      if (parent === view.node) break
    }
    return right > left && top > bottom
  }
  const pools = Object.fromEntries(state.pools.map((s) => {
    s.pending = s.pending.filter((ref) => { const node = ref.deref(); if (!node || !cc.isValid(node)) { s.destroyConfirmed++; return false }; return true })
    const drawnNodes = new Set(), freeNodes = new Set()
    for (const root of view[s.spec.drawn]) walk(root, (node) => drawnNodes.add(node))
    for (const root of s.pool.free) walk(root, (node) => freeNodes.add(node))
    const keys = s.spec.maps.flatMap((key) => [...view[key].keys()])
    return [s.spec.id, { initialCreated: s.initialCreated, created: s.pool.createdCount, constructedRows: s.constructedRows,
      factoryOutputNodes: s.factoryOutputNodes, acquires: s.acquires, releases: s.releases, reused: s.reused,
      destroyedRows: s.destroyedRows, destroyConfirmed: s.destroyConfirmed, pendingDestroy: s.pending.length,
      idle: s.pool.idleCount, live: s.pool.liveCount, drawn: view[s.spec.drawn].length,
      presentedRows: view[s.spec.drawn].filter(presented).length, peakLive: s.peakLive, bindingKeys: keys.length,
      detachedBindingKeys: keys.filter((key) => !drawnNodes.has(key)).length,
      danglingBindingKeys: keys.filter((key) => !drawnNodes.has(key) && !freeNodes.has(key)).length,
      bindingCleanupFailures: s.bindingCleanupFailures }]
  }))
  let pager = { next: control(view.nextPageButton, view.canNext), prev: control(view.prevPageButton, view.canPrev) }
  if (activePanel === 'social') {
    // 只识别 drawRows 的本地分页行；不点聊天历史/API 分页或任何业务行。
    const candidates = view.drawnRows.filter((row) => /^第 \d+\/\d+ 页$/.test(labelText(row, 'Title') ?? '')
      && labelText(row.getChildByName('ActionButton'), 'Caption') === '上一页'
      && labelText(row.getChildByName('ActionButton2'), 'Caption') === '下一页')
    assert(candidates.length <= 1, '社交分页行歧义')
    if (candidates.length) {
      const row = candidates[0], [, current, total] = /^第 (\d+)\/(\d+) 页$/.exec(labelText(row, 'Title'))
      assert(Number(current) === view.page + 1 && Number(total) > 1, '社交分页状态与页码不符')
      pager = { prev: control(row.getChildByName('ActionButton'), Number(current) > 1),
        next: control(row.getChildByName('ActionButton2'), Number(current) < Number(total)) }
    }
  }
  const modelKeys = { bag: ['bag', 'resources'], hero: ['panel'], quest: ['activity'], stage: ['list', 'stamina'],
    social: ['data', 'lastResp', 'lastHelps', 'allianceMembers', 'chatData', 'rallyData', 'discovery', 'squadDiscovery', 'applications', 'reddot'] }
  const models = Object.fromEntries(modelKeys[activePanel].map((key) => [key, view[key] ?? null]))
  models.liveBindings = Object.fromEntries(state.pools.flatMap((s) => s.spec.maps.map((key) => [key,
    [...view[key]].filter(([node]) => paths.has(node)).map(([node, value]) => [paths.get(node), value])
      .sort(([a], [b]) => a.localeCompare(b))])))
  if (activePanel === 'quest') models.listsByScope = [...view.listsByScope].sort(([a], [b]) => a.localeCompare(b))
  const activityLabels = []
  if (activePanel === 'quest' && ['signin', 'activity'].includes(view.tab)) {
    const rows = (view.activity?.rows ?? []).map((row, index) => ({ row, index }))
      .filter(({ row }) => view.tab === 'signin' ? row.category === 'SIGN_IN' : row.category !== 'SIGN_IN')
    const nodes = view.drawnActivity, count = nodes.length
    invariant(count > 0 || rows.length === 0, '活动模型非空却没有生产行')
    if (count > 0) {
      // 末页可能不足整页；真实页码、行数和 canNext 仍唯一确定生产分页窗口。
      const perPage = view.page === 0 || view.canNext === true ? count : (rows.length - count) / view.page
      const start = view.page * perPage
      invariant(Number.isSafeInteger(view.page) && view.page >= 0 && Number.isSafeInteger(perPage) && perPage >= count
        && start >= 0 && start < rows.length && count === Math.min(perPage, rows.length - start)
        && view.canNext === (start + count < rows.length), '活动分页状态与生产行数不符')
      nodes.forEach((rowNode, offset) => {
        const { row, index } = rows[start + offset], detail = rowNode.getChildByName('Detail'), path = paths.get(detail)
        invariant(typeof path === 'string' && row.name === labelText(rowNode, 'Title') && row.statusText === labelText(rowNode, 'Status')
          && labelText(rowNode, 'Detail') === `${row.progressText}${row.rewardText ? ` · ${row.rewardText}` : ''}\n${row.details ?? row.remainingText}`,
        '活动行与生产分页模型文案不符')
        if (row.details === null && /^剩余 /.test(row.remainingText)) activityLabels.push({ index, path })
      })
    }
  }
  const tabs = getTabs().map(({ key, node }) => ({ key, ...control(node) }))
  const types = view.bag?.pages?.map((page) => page.type) ?? []
  const subtabs = activePanel === 'bag' && view.tab === 'bag' && view.pageHolder?.activeInHierarchy
    ? types.map((key) => ({ key, ...control(view.pageHolder.getChildByName(`Page_${key}`)) })) : []
  return { panelUuid: view.node.uuid, reusedCache: state.reusedCache, state: { tab: view.tab ?? null, page: view.page ?? 0,
    subtab: activePanel === 'bag' && view.tab === 'bag' ? (view.bagPageType ?? types[0] ?? null) : null },
    tabs, bagTypes: types, subtabs, pager, pools, models: JSON.parse(JSON.stringify(models)), activityLabels,
    visible: visible.sort((a, b) => a.path.localeCompare(b.path)),
    source: op === 'install' ? state.pools.map((s) => ({ id: s.spec.id, methods: s.source })) : undefined }
}
