/** 专用于真实军队面板的 NodePool A/B；本模块的规则测试不代替 Cocos 产物实跑。 */
const SHA256 = /^[a-f0-9]{64}$/i
const integer = (value) => Number.isSafeInteger(value) && value >= 0
const same = (a, b) => canonical(a) === canonical(b)
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}

/** 先验归属守卫；JSON 及本机文件哈希本身不证明 JVM 实际加载了这些参数。 */
export function validateNodePoolABOwner({ owner, backend, sessionId }) {
  const require = (ok, message) => { if (!ok) throw new Error(`NodePool A/B 前提不足：${message}`) }
  require(owner && typeof owner === 'object', '缺 NODE_POOL_AB_OWNER 对应的 owner JSON')
  require(typeof sessionId === 'string' && sessionId.length > 0, '缺 NODE_POOL_AB_SESSION_ID')
  require(owner.sessionId === sessionId, 'owner 不属于当前显式 sessionId')
  require((owner.host === 'claude-desktop' && /^local_[a-f0-9-]{36}$/i.test(sessionId))
    || (owner.host === 'codex' && /^[a-f0-9-]{36}$/i.test(sessionId)), 'owner host/sessionId 形状不符')
  let url
  try { url = new URL(backend) } catch { require(false, '缺显式 BACKEND_ORIGIN 或不是 URL') }
  require(url.protocol === 'http:' && url.hostname === '127.0.0.1' && !url.username && !url.password
    && url.pathname === '/' && !url.search && !url.hash, '后端必须是显式 http://127.0.0.1:<port> origin')
  require(integer(owner.pid) && owner.pid > 0 && Number(url.port) === owner.port, 'owner PID/端口不符')
  require(owner.storage === 'memory' && owner.newUidOnly === true, '只允许自有 memory 新 UID 实例')
  require(owner.timeSpeed === 1 && (owner.cityLevel === undefined || owner.cityLevel === 1), '必须是普通 1× 新号实例')
  require(typeof owner.jar === 'string' && owner.jar.length > 0 && SHA256.test(owner.jarSha256), '缺 JAR 路径/SHA256')
  const hashes = owner.configHashes
  require(typeof owner.configDir === 'string' && owner.configDir.length > 0 && hashes
    && !Array.isArray(hashes) && Object.keys(hashes).length > 0, '缺完整配置目录/哈希清单')
  require(Object.entries(hashes).every(([name, hash]) => /^[a-zA-Z0-9_-]+\.json$/.test(name)
    && SHA256.test(hash)), '配置文件名或 SHA256 无效')
  // 不透传 owner 的其他字段，尤其是可能被其他工具加入的票据。
  return { host: owner.host, sessionId, pid: owner.pid, port: owner.port, storage: owner.storage,
    newUidOnly: true, timeSpeed: 1, jar: owner.jar, jarSha256: owner.jarSha256,
    configDir: owner.configDir, configHashes: { ...hashes } }
}

/** 只去掉明确的服务器时刻；不能把训练/医院变化「归一化」成相同。 */
export function stableArmyInput(data) {
  if (!data || !Array.isArray(data.units) || data.units.length === 0) throw new Error('军队真实读口没有兵种')
  if (data.units.some((unit) => !integer(unit.training) || unit.training !== 0 || unit.finishAt != null)
    || !data.hospital || data.hospital.treating !== false || data.autoTrain?.enabled !== false) {
    throw new Error('A/B 要求同一新 UID 的静止军队：不能有训练、治疗或自动续训')
  }
  const strip = (value) => {
    if (Array.isArray(value)) return value.map(strip)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .filter(([key]) => key !== 'serverNow').map(([key, item]) => [key, strip(item)]))
    return value
  }
  return strip(data)
}

/** 独立可失败判据。构造率按真实 acquire 计，不把两页的自然秒刷新次数冒充相同。 */
export function assessNodePoolAB(report) {
  const checks = []
  const check = (name, condition) => checks.push({ name, pass: condition === true })
  const arms = report?.arms ?? []
  const normal = arms.find((arm) => arm.mode === 'normal')
  const disabled = arms.find((arm) => arm.mode === 'disabled')
  const min = report?.workload?.cycles
  const warmup = report?.workload?.warmupCycles
  check('两组真实面板且重复次数充分', arms.length === 2 && !!normal && !!disabled
    && integer(min) && min >= 3 && integer(warmup) && warmup >= 1)
  check('冻结产物/JAR/配置未在运行中改变', report?.inputsUnchanged === true)
  check('同一 UID、真实军队响应及生产池实现', SHA256.test(normal?.uidHash ?? '')
    && normal.uidHash === disabled?.uidHash && SHA256.test(normal?.armyHash ?? '')
    && normal.armyHash === disabled?.armyHash && SHA256.test(normal?.poolSourceHash ?? '')
    && normal.poolSourceHash === disabled?.poolSourceHash)
  const plan = normal?.tabs
  check('生产页签清单相同且非空', Array.isArray(plan) && plan.length >= 2
    && same(plan, disabled?.tabs) && new Set(plan.map((tab) => tab.key)).size === plan.length
    && plan.at(-1)?.key === 'ALL')
  for (const arm of [normal, disabled].filter(Boolean)) {
    const label = arm.mode
    const actions = arm.actions ?? []
    const samples = arm.cycles ?? []
    const snapshots = [arm.baseline, arm.warm, ...samples.map((cycle) => cycle.snapshot)]
    check(`${label} 所有真实点击生效且显示非空`, Array.isArray(plan)
      && actions.length === (min + warmup) * plan.length && actions.every((action, index) => {
        const tab = plan[index % plan.length]
        return action.verified === true && action.clicked === true && action.tab === tab.key
          && Number.isFinite(action.point?.x) && Number.isFinite(action.point?.y)
          && action.point?.reason === null
          && action.snapshot?.filter === tab.key && Array.isArray(action.snapshot?.visible)
          && action.snapshot.visible.some((node) => typeof node.text === 'string' && node.text.length > 0)
          && integer(action.snapshot?.drawn) && action.snapshot.drawn > 0
      }))
    check(`${label} 计数真实且结构完整`, samples.length === min && snapshots.every((snapshot) => snapshot
      && ['created', 'constructedRows', 'factoryOutputNodes', 'acquires', 'releases', 'reused', 'destroyedRows', 'idle', 'live', 'bindingKeys', 'detachedBindingKeys', 'bindingCleanupFailures']
        .every((key) => integer(snapshot.pool?.[key]))
      && snapshot.pool.live === snapshot.drawn && snapshot.pool.bindingCleanupFailures === 0)
      && snapshots.slice(1).every((snapshot, index) => snapshot.pool.created >= snapshots[index]?.pool?.created
        && snapshot.pool.created - arm.baseline.pool.created
          === snapshot.pool.constructedRows - arm.baseline.pool.constructedRows))
    check(`${label} 无脚本/错误响应/越界后端`, arm.pageErrors?.length === 0
      && arm.apiErrors?.length === 0 && arm.foreignRequests?.length === 0)
    check(`${label} 页签未产生业务 API 副作用`, Array.isArray(arm.measuredBusiness)
      && arm.measuredBusiness.length === 0 && arm.armyResponses >= 1 && arm.loginResponses === 1)
    const clean = arm.cleanup
    check(`${label} patch/绑定/节点/页面均清理`, clean?.patchRestored === true
      && clean.bindingKeys === 0 && clean.drawn === 0 && clean.idle === 0 && clean.live === 0
      && clean.panelDetached === true && clean.panelDestroyed === true && clean.confirmed === true
      && arm.contextClosed === true)
  }
  if (normal?.warm && normal.cycles?.length > 0) {
    const begin = normal.warm.pool
    const end = normal.cycles.at(-1).snapshot?.pool
    check('normal 预热后真实构造收敛而 acquire/复用继续', !!end
      && end.created === begin.created && end.constructedRows === begin.constructedRows
      && end.acquires > begin.acquires && end.reused > begin.reused
      && normal.cycles.every(({ snapshot }) => snapshot.pool.created === begin.created))
  } else check('normal 预热后真实构造收敛而 acquire/复用继续', false)
  if (disabled?.warm && disabled.cycles?.length > 0) {
    const snapshots = [disabled.warm, ...disabled.cycles.map((cycle) => cycle.snapshot)]
    check('disabled 每轮均真实构造且没有复用/空闲/悬空绑定', snapshots.slice(1).every((snapshot, index) => {
      const before = snapshots[index].pool
      const after = snapshot.pool
      return after.constructedRows > before.constructedRows && after.factoryOutputNodes > before.factoryOutputNodes
        && after.constructedRows - before.constructedRows === after.acquires - before.acquires
        && after.reused === before.reused && after.destroyedRows > before.destroyedRows
        && after.idle === 0 && after.detachedBindingKeys === 0
    }))
  } else check('disabled 每轮均真实构造且没有复用/空闲/悬空绑定', false)
  check('每次相同 pointer 动作后的可见内容/几何/API 行为一致', !!normal && !!disabled
    && normal.actions?.length > 0 && normal.actions.length === disabled.actions?.length
    && normal.actions.every((action, index) => action.tab === disabled.actions[index].tab
      && same(action.point, disabled.actions[index].point)
      && same(action.snapshot?.visible, disabled.actions[index].snapshot?.visible)
      && action.snapshot?.filter === disabled.actions[index].snapshot?.filter
      && action.snapshot?.page === disabled.actions[index].snapshot?.page)
    && same(normal.measuredBusiness, disabled.measuredBusiness))
  check('未把构造复用证据冒称 heap/GC 因果收益', report?.claims?.heapGcBenefit === false)
  return { pass: checks.every((item) => item.pass), checks }
}

/**
 * 序列化到测试页面的唯一干预实现；不 emit、不触发 render、不替换服务响应。
 * install 仅改被测 rowPool 实例，normal 同样计数；disabled 真销毁退还节点且删 Map 引用。
 * 所有节点引用仅存在于当前页面的干预闭包，cleanup 删除闭包后关闭页面。
 */
export function nodePoolABPage({ op, mode } = {}) {
  const key = '__ironoathNodePoolAB'
  const cleanupKey = `${key}Cleanup`
  const require = (ok, message) => { if (!ok) throw new Error(`NodePool A/B: ${message}`) }
  const cc = window.cc
  const scene = cc?.director?.getScene()
  const army = scene?.getChildByName('Canvas')?.getChildByName('Game')?.getChildByName('army')
  if (op === 'confirmCleanup') {
    const reference = window[cleanupKey]
    const node = reference?.deref()
    const confirmed = reference !== undefined && window[key] === undefined && army == null
      && (node === undefined || !cc.isValid(node))
    delete window[cleanupKey]
    return confirmed
  }
  if (op === 'install') {
    require(window[key] === undefined && window[cleanupKey] === undefined, 'patch/cleanup already installed')
    require(typeof WeakRef === 'function', 'WeakRef unavailable for non-retaining cleanup verification')
    require(mode === 'normal' || mode === 'disabled', 'unknown arm')
    const view = army?.getComponent('ArmyPanelView')
    const pool = view?.rowPool
    require(army?.activeInHierarchy === true && view && pool && cc.Node, 'production army panel not ready')
    const mapNames = ['trainButtons', 'speedButtons', 'cancelButtons']
    require(mapNames.every((name) => view[name] instanceof Map) && view.tabButtons instanceof Map
      && Array.isArray(view.drawnRows) && Array.isArray(pool.free), 'production bindings/pool shape changed')
    require(['acquire', 'release', 'releaseAll', 'destroy', 'newNode', 'factory'].every((name) => typeof pool[name] === 'function')
      && Number.isSafeInteger(pool.createdCount) && pool.liveCount === view.drawnRows.length
      && pool.idleCount === pool.free.length && view.drawnRows.length > 0, 'production pool contract changed/empty')
    const descriptors = Object.fromEntries(['factory', 'acquire', 'release']
      .map((name) => [name, Object.getOwnPropertyDescriptor(pool, name)]))
    const original = { factory: pool.factory, acquire: pool.acquire, release: pool.release, destroy: pool.destroy }
    const source = { constructor: pool.constructor.toString(), acquire: pool.acquire.toString(),
      release: pool.release.toString(), newNode: pool.newNode.toString(), factory: pool.factory.toString() }
    const counters = { constructedRows: 0, factoryOutputNodes: 0, acquires: 0, releases: 0,
      reused: 0, destroyedRows: 0, removedBindings: 0, bindingCleanupFailures: 0, initialDiscarded: 0 }
    // Set 只存 UUID 字符串，不把退还/销毁的 Node 留在观测器里。
    const seen = new Set(view.drawnRows.map((node) => node.uuid))
    const subtree = (node) => {
      const nodes = new Set()
      const visit = (value) => { nodes.add(value); for (const child of value.children) visit(child) }
      visit(node)
      return nodes
    }
    const dispose = (node) => {
      const nodes = subtree(node)
      for (const name of mapNames) {
        for (const binding of view[name].keys()) {
          if (nodes.has(binding)) { view[name].delete(binding); counters.removedBindings++ }
        }
        for (const binding of view[name].keys()) if (nodes.has(binding)) counters.bindingCleanupFailures++
      }
      node.active = false
      node.removeFromParent()
      node.destroy()
      counters.destroyedRows++
    }
    const wrappedFactory = function () {
      const node = original.factory.call(this)
      require(node instanceof cc.Node && node.name === 'UnitRow' && !seen.has(node.uuid),
        'factory did not create a fresh real Cocos UnitRow')
      counters.constructedRows++
      counters.factoryOutputNodes += subtree(node).size
      return node
    }
    const wrappedAcquire = function () {
      const node = original.acquire.call(this)
      counters.acquires++
      if (seen.has(node.uuid)) counters.reused++
      seen.add(node.uuid)
      return node
    }
    const wrappedRelease = function (node) {
      require(node.parent === pool.parent, 'unexpected foreign/double release')
      original.release.call(this, node)
      counters.releases++
      if (mode === 'disabled') {
        const index = pool.free.indexOf(node)
        require(index >= 0, 'original release did not return node')
        pool.free.splice(index, 1)
        dispose(node)
      }
    }
    pool.factory = wrappedFactory
    pool.acquire = wrappedAcquire
    pool.release = wrappedRelease
    window[key] = { mode, view, pool, source, counters, seen, descriptors, original, dispose,
      wrappers: { factory: wrappedFactory, acquire: wrappedAcquire, release: wrappedRelease } }
    if (mode === 'disabled') {
      const idle = pool.free.splice(0)
      counters.initialDiscarded = idle.length
      for (const node of idle) dispose(node)
    }
  }
  const state = window[key]
  require(state, 'patch not installed')
  const { view, pool, counters } = state
  if (op === 'cleanup') {
    view.enabled = false
    for (const name of ['factory', 'acquire', 'release']) {
      if (state.descriptors[name]) Object.defineProperty(pool, name, state.descriptors[name])
      else delete pool[name]
    }
    const patchRestored = pool.factory === state.original.factory && pool.acquire === state.original.acquire
      && pool.release === state.original.release
    for (const node of new Set([...view.drawnRows, ...pool.free])) state.dispose(node)
    view.drawnRows.length = 0
    pool.free.length = 0
    state.original.destroy.call(pool)
    for (const name of ['trainButtons', 'speedButtons', 'cancelButtons', 'tabButtons']) view[name].clear()
    const result = { patchRestored, bindingKeys: view.trainButtons.size + view.speedButtons.size + view.cancelButtons.size,
      drawn: view.drawnRows.length, idle: pool.idleCount, live: pool.liveCount }
    army.removeFromParent()
    army.destroy()
    result.panelDetached = army.parent === null
    result.panelDestroyed = !cc.isValid(army, true)
    // strict=true 只代表请求销毁；两个真实帧后还要核对非 strict 无效，且不强持有节点。
    window[cleanupKey] = new WeakRef(army)
    state.seen.clear()
    delete window[key]
    return result
  }
  require(['factory', 'acquire', 'release'].every((name) => pool[name] === state.wrappers[name]), 'patch unexpectedly replaced')
  const rows = new Set(view.drawnRows)
  let bindingKeys = 0
  let detachedBindingKeys = 0
  for (const name of ['trainButtons', 'speedButtons', 'cancelButtons']) {
    for (const node of view[name].keys()) {
      bindingKeys++
      let root = node
      while (root?.parent && root.parent !== view.node) root = root.parent
      if (!rows.has(root)) detachedBindingKeys++
    }
  }
  const visible = []
  const walk = (node, prefix) => {
    if (node.activeInHierarchy !== true) return
    const current = `${prefix}/${node.name}`
    const label = node.getComponent('cc.Label')
    const box = node.getComponent('cc.UITransform')
    const sprite = node.getComponent('cc.Sprite')
    const graphics = node.getComponent('cc.Graphics')
    const color = label?.color ?? graphics?.fillColor
    visible.push({ path: current, text: label?.string ?? null, fontSize: label?.fontSize ?? null,
      box: box ? [box.width, box.height, box.anchorX, box.anchorY] : null,
      position: [node.position.x, node.position.y, node.position.z],
      color: color ? [color.r, color.g, color.b, color.a] : null, sprite: sprite?.spriteFrame?.name ?? null })
    for (const child of node.children) walk(child, current)
  }
  walk(view.node, '')
  const tabs = [...view.tabButtons].map(([tab, node]) => ({ key: tab, name: node.name }))
  tabs.sort((a, b) => a.key === 'ALL' ? 1 : b.key === 'ALL' ? -1 : a.key.localeCompare(b.key))
  return { mode: state.mode, source: op === 'install' ? state.source : undefined, tabs,
    filter: view.filter ?? 'ALL', page: view.page, drawn: view.drawnRows.length, visible,
    pool: { created: pool.createdCount, idle: pool.idleCount, live: pool.liveCount,
      ...counters, bindingKeys, detachedBindingKeys } }
}
