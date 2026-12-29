// B16 #3. These are the only public wrappers allowed to delegate rally tracking.
// Compare token boundaries on parsed statements. Comments or dead nested calls do not count.
const ts = require('typescript')

function tokens(node) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, node.getText())
  const parts = []
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    if (scanner.getToken() === ts.SyntaxKind.StringLiteral) parts.push(JSON.stringify(scanner.getTokenValue()))
    else if (scanner.getToken() !== ts.SyntaxKind.SemicolonToken) parts.push(scanner.getTokenText())
  }
  return parts.join(' ')
}

function matches(node, code) {
  return !!node && tokens(node) === tokens(ts.createSourceFile('expected.ts', code, ts.ScriptTarget.Latest))
}

function count(node, predicate) {
  let n = 0
  function visit(child) {
    if (predicate(child)) n++
    ts.forEachChild(child, visit)
  }
  visit(node)
  return n
}

function checkRallies(app, actions, names, panel, bootstrap, fail) {
  const get = name => app.members.find(m => ts.isMethodDeclaration(m) && m.name.text === name)
  const helper = get('leaveRally')
  const dict = new Map(names)
  for (const action of ['quit', 'cancel']) {
    const name = action + 'Rally'
    const wrapper = get(name)
    const key = action === 'quit' ? 'rallyQuit' : 'rallyCancel'
    const callback = action === 'quit' ? 'onRallyQuit' : 'onRallyCancel'
    const binding = `social.${callback} = rallyId => { void this.root?.${name}(rallyId) }`
    const dispatch = `if (kind === '${key}') { this.${callback}?.(id); return }`
    if (count(panel, n => ts.isIfStatement(n) && matches(n, dispatch)) !== 1
        || count(bootstrap, n => ts.isBinaryExpression(n) && matches(n, binding)) !== 1) {
      fail(name + ' 必须接到对应的集结行按钮')
    }
    if (!actions.includes(name) || wrapper?.parameters[0]?.name.text !== 'rallyId'
        || wrapper.body?.statements.length !== 1 || !ts.isReturnStatement(wrapper.body.statements[0])
        || !matches(wrapper.body, "{ return this.leaveRally(rallyId, '" + action + "') }")
        || dict.get(key) !== 'rally_' + action) {
      fail(name + ' 必须按原 rallyId 和动作委托给 leaveRally，并匹配事件字典')
    }
  }
  const body = helper?.body
  const block = body?.statements.find(ts.isTryStatement)
  const steps = block?.tryBlock.statements
  const statement = steps?.[3]
  const awaited = statement && ts.isExpressionStatement(statement) && statement.expression
  const write = awaited && ts.isAwaitExpression(awaited) && awaited.expression
  // Intent is recorded after both guards and before creating the request, even on rejection.
  if (helper?.parameters.map(p => p.name.text).join() !== 'rallyId,action'
      || !body || !steps || body.statements.indexOf(block) !== 4
      || !matches(body.statements[0], 'if (!this.rallyReady() || !this.rallyResp?.rallies.some(it => it.rallyId === rallyId)) return')
      || !matches(body.statements[1], 'const session = this.refillSession')
      || !matches(body.statements[2], 'if (this.leavingRallies.has(rallyId)) return')
      || !matches(body.statements[3], 'this.leavingRallies.add(rallyId)')
      || !matches(steps[0], "const cancel = action === 'cancel'")
      || !matches(steps[1], 'this.track(cancel ? TRACK_EVENTS.rallyCancel : TRACK_EVENTS.rallyQuit, { rallyId })')
      || !matches(steps[2], 'const request = cancel ? this.api.rallyCancel({ rallyId }) : this.api.rallyQuit({ rallyId, troops: [], heroes: null })')
      || !write || !ts.isCallExpression(write) || !matches(write.expression, 'this.write')
      || !matches(write.arguments[0], "'rallies'") || !matches(write.arguments[1], 'request')
      || count(body, n => ts.isCallExpression(n) && n.expression.name?.text === 'track') !== 1) {
    fail('leaveRally 必须在守卫之后、请求之前按动作唯一上报 rally_cancel 或 rally_quit 和原 rallyId')
  }
}

// Only the reviewed cleanup sites qualify. Aliases, new buttons and other references
// need review against the dictionary. Never turn all calls to this method into a SKIP.
function checkCleanup(root, panel, bootstrap, fail) {
  const invalid = () => fail('cancelSocialConfirmation 存在未核实的入口或副作用，显式按钮没有事件定义，需核对字典')
  const refs = node => count(node, n => (ts.isIdentifier(n) || ts.isStringLiteral(n))
    && ['onCancelConfirmation', 'cancelSocialConfirmation'].includes(n.text))
  const methods = source => source.statements.filter(ts.isClassDeclaration)
    .flatMap(c => c.members.filter(ts.isMethodDeclaration))
  const clear = methods(root).find(m => m.name.text === 'cancelSocialConfirmation')
  if (!matches(clear?.body, `{
    if (this.armedExit !== null) { this.armedExit = null; this.targets.socialExit?.(null) }
    if (this.armedTransfer !== null) { this.armedTransfer = null; this.targets.socialTransfer?.(null) }
  }`)) invalid()
  const callers = {pullSocialGates: 1, resetMembership: 1, requestExit: 2, requestTransfer: 2}
  for (const [name, expected] of Object.entries(callers)) {
    const method = methods(root).find(m => m.name.text === name)
    if (!method || count(method, n => ts.isExpressionStatement(n)
        && matches(n, 'this.cancelSocialConfirmation()')) !== expected) invalid()
  }
  if (refs(root) !== 7 || refs(bootstrap) !== 2 || count(bootstrap, n => ts.isBinaryExpression(n)
      && matches(n, 'social.onCancelConfirmation = () => this.root?.cancelSocialConfirmation()')) !== 1) invalid()
  const site = name => methods(panel).find(m => m.name.text === name)?.body?.statements
  const page = site('dispatchRow')?.find(s => ts.isIfStatement(s)
    && matches(s.expression, "kind === 'pagePrev' || kind === 'pageNext'"))
  const cleanup = s => matches(s, 'this.onCancelConfirmation?.()')
  if (refs(panel) !== 5 || !cleanup(site('onDisable')?.[0]) || !cleanup(site('switchTab')?.[2])
      || !cleanup(page?.thenStatement.statements?.[0])
      || count(panel, n => ts.isPropertyDeclaration(n) && n.name.text === 'onCancelConfirmation') !== 1
      || count(panel, n => ts.isBinaryExpression(n) && matches(n, 'this.onCancelConfirmation = null')) !== 1) invalid()
  return refs
}

module.exports = { checkRallies, checkCleanup }
