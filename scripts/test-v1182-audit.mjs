#!/usr/bin/env node
import { buildAndGet } from './unit-build.mjs'
import { createMcpHandler, MOCK_TOOLS } from './mock-mcp.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const {
  webUrlGuard: wug,
  toolDiscovery: td,
  mcpClient: mcp,
  mcpManager: mgr,
  toolSchema: ts,
  toolMetrics: tm,
  toolDiagnostics: diag,
  permissions: perms,
  workspaceFsTools: wfs,
  toolRegistry: tr,
  integrationsStore: integrations,
} = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

{
  const USER_URL = 'file://index.html/../../index.html/../index.html?x=1#top'
  const verdict = wug.validateWebUrl(USER_URL)
  check('P2: 用户实测 file:// URL 被拦截（ok=false）', verdict.ok === false)
  if (!verdict.ok) {
    check('P2: 拒绝原因诚实指明 FILE 方案（非「blocked or offline」）', verdict.why.includes('FILE'), verdict.why.slice(0, 60))
  }

  const hint = wug.workspacePathHintFromNonWebUrl(USER_URL)
  check('P2: 幻觉 URL 归一为 index.html（核心场景）', hint !== null && hint.path === 'index.html', hint ? `→ ${hint.path}` : 'null')
  if (hint) {
    check('P2: 查询串与锚点被丢弃', hint.dropped.query === 'x=1' && hint.dropped.fragment === 'top')
  }

  const variants = [
    ['file:///index.html/../../index.html/../index.html?x=1#top', 'index.html'],
    ['file:///./index.html', 'index.html'],
    ['file:/index.html', 'index.html'],
    ['file://localhost/index.html', 'index.html'],
    ['http://localhost:3000/foo/bar.html?x=1', 'foo/bar.html'],
    ['http://127.0.0.1:8080/docs/readme.md?x=1#top', 'docs/readme.md'],
    ['index.html?x=1#top', 'index.html'],
    ['./src/app/App.tsx', 'src/app/App.tsx'],
    ['../../index.html', 'index.html'],
    ['file://host/assets/logo.png?v=2', 'assets/logo.png'],
  ]
  for (const [url, expected] of variants) {
    const h = wug.workspacePathHintFromNonWebUrl(url)
    check(`P2: 归一 ${url.slice(0, 44)} → ${expected}`, h !== null && h.path === expected, h ? `→ ${h.path}` : 'null')
  }

  const nulls = ['', 'not a url at all', 'file://src/', 'x'.repeat(600), 'file://a/'.repeat(30)]
  for (const url of nulls) {
    check(`P2: 不猜测（null 提示）: ${url.slice(0, 30) || '(empty)'}`, wug.workspacePathHintFromNonWebUrl(url) === null)
  }

  const tree = [
    { path: 'index.html' },
    { path: 'gemo-v1.18/package.json' },
    { path: 'gemo-v1.18/src/app.tsx' },
    { path: 'gemo-v1.18/src/components/Header.tsx' },
  ]
  check('P2: 精确命中 index.html', wug.matchWorkspacePath('index.html', tree)[0] === 'index.html')
  check('P2: ZIP 前缀差异命中（src/app.tsx → gemo-v1.18/src/app.tsx）', wug.matchWorkspacePath('src/app.tsx', tree)[0] === 'gemo-v1.18/src/app.tsx')
  check('P2: 末段同名命中（package.json）', wug.matchWorkspacePath('package.json', tree)[0] === 'gemo-v1.18/package.json')
  check('P2: 无命中 → 空（不编造）', wug.matchWorkspacePath('missing.tsx', tree).length === 0)

  const hint2 = wug.workspacePathHintFromNonWebUrl(USER_URL)
  const matches = wug.matchWorkspacePath(hint2 ? hint2.path : '', tree)
  const correction = wug.buildNonWebUrlCorrection(hint2 ?? { path: '', dropped: {} }, matches, 'read')
  check('P2: 纠正回执含精确 read_project_file 调用与真实路径', correction.ok === false && correction.output.includes('read_project_file') && correction.output.includes('"index.html"'))
  check('P2: HTML 页面同时给 preview_run 指引', correction.output.includes('preview_run'))
  check('P2: 未命中 → 诚实「不存在」+ 禁止换变体重试', wug.buildNonWebUrlCorrection({ path: 'ghost.html', dropped: {} }, [], 'read').output.includes('Do NOT retry'))
}

{
  td.resetToolDiscovery('sessA')
  td.resetToolDiscovery('sessB')
  td.noteToolUsage('delete_file', 'sessA')
  td.noteToolUsage('apply_patch', 'sessA')
  td.resetToolDiscovery('sessB')
  const policyAll = () => ({ enabled: true, permission: 'auto' })
  const builtA = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessA' })
  const namesA = builtA.map((spec) => spec.function.name)
  check('P5: A 的已用工具保持声明（delete_file / apply_patch）', namesA.includes('delete_file') && namesA.includes('apply_patch'))
  const builtB = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' })
  const namesB = builtB.map((spec) => spec.function.name)
  check('P5: B 的声明不含 A 的已用工具（无跨会话泄漏）', !namesB.includes('apply_patch'))

  const promoted = td.runToolSearch('image', 'sessA')
  check('P5: tool_search 检索命中并晋升（A）', promoted.ok && promoted.summary.includes('activated'))
  const namesA2 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessA' }).map((spec) => spec.function.name)
  check('P5: 晋升只进 A 的声明集', namesA2.includes('image_generate'))
  const namesB2 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: B 未被晋升污染', !namesB2.includes('image_generate'))

  td.clearToolDiscoverySession('sessA')
  const namesA3 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessA' }).map((spec) => spec.function.name)
  check('P5: clearToolDiscoverySession 清空本会话（used 不再保持）', !namesA3.includes('delete_file'))
  const namesB3 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 清理 A 不影响 B', !namesB3.includes('image_generate'))

  td.resetToolDiscovery()
  td.noteToolUsage('web_search')
  const builtDefault = td.buildProgressiveTools('general', policyAll, [], {})
  check('P5: 无键调用走兼容默认键', builtDefault.map((spec) => spec.function.name).includes('web_search'))

  const built = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' })
  const builtNames = built.map((spec) => spec.function.name)
  check('P5: 声明集无重复工具名', new Set(builtNames).size === builtNames.length)
  check('P5: 元工具（tool_search 等）恒在', builtNames.includes('tool_search') && builtNames.includes('tool_list_available'))
  const rebuilt = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 同会话连续两轮声明顺序字节稳定', JSON.stringify(builtNames) === JSON.stringify(rebuilt))

  for (let i = 0; i < 40; i += 1) {
    td.noteToolUsage('gif_generate', `lru-${i}`)
  }
  const lruFirst = td.buildProgressiveTools('general', policyAll, [], { sessionKey: 'lru-0' }).map((spec) => spec.function.name)
  check('P5: LRU 淘汰最早会话的发现态', !lruFirst.includes('gif_generate'))
  const lruLast = td.buildProgressiveTools('general', policyAll, [], { sessionKey: 'lru-39' }).map((spec) => spec.function.name)
  check('P5: 最新会话的发现态保持', lruLast.includes('gif_generate'))

  td.setDynamicToolSpecsProvider(() => [
    { type: 'function', function: { name: 'mcp_test_probe', description: 'probe', parameters: { type: 'object', properties: {} } } },
  ])
  const agentNames = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  const chatNames = td.buildProgressiveTools('coding', policyAll, [], { chatMode: true, sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 动态工具进 Agent 声明（provider 生效）', agentNames.includes('mcp_test_probe'))
  check('P5: 动态工具不进 CHAT 声明（聊天轻量）', !chatNames.includes('mcp_test_probe'))
  td.setDynamicToolSpecsProvider(null)
  mgr.ensureMcpDeclarationProvider()
}

{
  const targetId = 42
  const sseBody = [
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
    '',
    `data: {"jsonrpc":"2.0","id":${targetId},"result":{"content":[{"type":"text","text":"real answer"}]}}`,
    '',
    'data: {"jsonrpc":"2.0","method":"notifications/heartbeat"}',
    '',
  ].join('\n')
  const messages = mcp.parseRpcMessages(sseBody)
  const picked = mcp.pickResponseFor(messages, { jsonrpc: '2.0', id: targetId, method: 'tools/call' })
  check(
    'P4: 多帧 SSE 按配对 id 取回真实响应（不被首/末帧劫持）',
    picked !== null && picked.result && picked.result.content && picked.result.content[0] && picked.result.content[0].text === 'real answer'
  )
  check('P4: 无配对响应时如实为空（不取末帧冒充）', mcp.pickResponseFor(messages, { jsonrpc: '2.0', id: 999, method: 'x' }) === null)

  const jsonBody = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { ok: true } })
  const jsonPicked = mcp.pickResponseFor(mcp.parseRpcMessages(jsonBody), { jsonrpc: '2.0', id: 7, method: 'x' })
  check('P4: 纯 JSON 体兼容解析', jsonPicked !== null && jsonPicked.result && jsonPicked.result.ok === true)

  const badVersionTransport = async (request) => {
    if (request.method === 'initialize') {
      return { jsonrpc: '2.0', id: request.id, result: { protocolVersion: 'not-a-version', capabilities: {} } }
    }
    return { jsonrpc: '2.0', id: request.id, error: { code: -32002, message: 'not initialized' } }
  }
  const badVersion = await mcp.connectMcp({ serverId: 'neg-bad', endpoint: 'mock://neg-bad' }, badVersionTransport)
  check('P4: 服务器返回无效协议版本 → 连接失败（诚实拒绝）', badVersion.ok === false && badVersion.error.includes('protocol version'))

  let capturedSessionId = ''
  const sessionTransport = async (request, _server, options) => {
    if (request.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: request.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } },
        _sessionId: 'sess-abc-123',
      }
    }
    if (request.method === 'tools/list') {
      capturedSessionId = options?.sessionId ?? ''
      return { jsonrpc: '2.0', id: request.id, result: { tools: [MOCK_TOOLS[0]] } }
    }
    return { jsonrpc: '2.0', id: request.id, result: {} }
  }
  const sessionConn = await mcp.connectMcp({ serverId: 'sess-hdr', endpoint: 'mock://sess-hdr' }, sessionTransport)
  check('P4: 握手捕获 Mcp-Session-Id', sessionConn.ok && sessionConn.session.sessionId === 'sess-abc-123')
  if (sessionConn.ok) {
    await sessionConn.session.call('echo_text', { text: 'x' })
    check('P4: 后续调用透传会话头（Mcp-Session-Id）', capturedSessionId === 'sess-abc-123', `got "${capturedSessionId}"`)
  }

  const slowTransport = async (request, _server, options) => {
    if (request.method === 'initialize') {
      return { jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }
    }
    if (String(request.method).startsWith('notifications/')) {
      return null
    }
    if (request.method === 'tools/list') {
      return { jsonrpc: '2.0', id: request.id, result: { tools: [MOCK_TOOLS[0]] } }
    }
    return await new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })
  }
  const slowConn = await mcp.connectMcp({ serverId: 'slow', endpoint: 'mock://slow' }, slowTransport)
  if (slowConn.ok) {
    const cancelController = new AbortController()
    cancelController.abort()
    const cancelled = await slowConn.session.call('echo_text', {}, cancelController.signal)
    check('P4: 已取消的调用 → ok=false（真实取消路径）', cancelled.ok === false)
  } else {
    check('P4: 已取消的调用 → ok=false（真实取消路径）', false, 'connection failed')
  }

  const isError = mcp.normalizeMcpCallResult({ content: [{ type: 'text', text: 'denied' }], isError: true })
  check('P4: isError=true → ok=false', isError.ok === false && isError.text === 'denied')
  const withImage = mcp.normalizeMcpCallResult({
    content: [
      { type: 'text', text: 'chart ready' },
      { type: 'image', mimeType: 'image/png', data: 'aGk=' },
      { type: 'resource_link', uri: 'file:///report.md', name: 'report' },
    ],
  })
  check('P4: 图片内容归一为 images + 内联标注', withImage.ok === true && withImage.images?.[0]?.mimeType === 'image/png' && withImage.text.includes('image received'))
  check('P4: resource_link 不被静默丢弃', withImage.text.includes('resource'))
  const structured = mcp.normalizeMcpCallResult({ content: [], structuredContent: { rows: 3 } })
  check('P4: structuredContent 以 JSON 呈现', structured.text.includes('"rows": 3'))
  const empty = mcp.normalizeMcpCallResult({ content: [] })
  check('P4: 空内容 + 无错误 → ok=true 且如实为空（不伪造失败也不编造内容）', empty.ok === true && empty.text === '')
}

{
  const handler = createMcpHandler()
  const mockTransport = async (request) => {
    const response = await handler(request)
    return response ?? { jsonrpc: '2.0', id: request.id, result: {} }
  }
  mgr.setMcpTransportOverride(mockTransport)

  const before = integrations.useIntegrations.getState().mcpServers.length
  const server = integrations.addMcpServer({ name: 'audit-mcp', url: 'mock://audit', transport: 'http', tools: 0 })
  check('P3: 登记成功', integrations.useIntegrations.getState().mcpServers.length === before + 1)
  await mgr.syncMcpServers()
  const stored = integrations.useIntegrations.getState().mcpServers.find((entry) => entry.id === server.id)
  check('P3: 真实工具数写回登记卡（3 个 —— 非登记时假数）', stored?.tools === 3, `tools=${stored?.tools}`)

  const diagList = mgr.mcpDiagnostics()
  const auditDiag = diagList.find((entry) => entry.serverId === server.id)
  check('P3: mcpDiagnostics 显示已连接 + 3 工具', Boolean(auditDiag?.connected) && auditDiag?.tools === 3)
  check('P3: 协商版本记录在案', auditDiag?.negotiatedVersion === '2025-06-18')

  const echoName = mgr.mcpToolNameOf(server.id, 'echo_text')
  check('P3: 动态工具名可判定（isDynamicToolName）', mgr.isDynamicToolName(echoName) === true, echoName)
  const policy = mgr.getDynamicToolPolicy(echoName)
  check('P3: 动态工具策略默认 ask（外部工具需批准）', policy.enabled === true && policy.permission === 'ask')

  const decisionStandard = perms.resolvePermission(echoName, policy)
  check('P3: Standard 模式 → 走审批', decisionStandard.action === 'approve')
  perms.setPermissionMode('full')
  check('P3: Full Access → 直接执行', perms.resolvePermission(echoName, policy).action === 'run')
  perms.setPermissionMode('readonly')
  check('P3: Read Only → 阻断（外部工具不属只读集）', perms.resolvePermission(echoName, policy).action === 'block')
  perms.setPermissionMode('standard')

  const valid = ts.validateToolInput(echoName, JSON.stringify({ text: 'hello' }))
  check('P3: 动态工具合法入参通过校验', valid.ok === true)
  const missing = ts.validateToolInput(echoName, JSON.stringify({}))
  check('P3: 动态工具缺必填字段被拒（schema 生效）', missing.ok === false && missing.issues.some((issue) => issue.includes('text')))

  const policyAll = () => ({ enabled: true, permission: 'auto' })
  const declared = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'mcp-e2e' }).map((spec) => spec.function.name)
  check('P3: 已连接的 MCP 工具进入 Agent 声明集', declared.includes(echoName))

  const okResult = await mgr.executeDynamicToolHardened(echoName, { text: 'مرحبا' }, { signal: new AbortController().signal })
  check('P3: executeDynamicToolHardened 成功返回真实回显', okResult.ok === true && okResult.output.includes('مرحبا'), okResult.output.slice(0, 40))

  const secretName = mgr.mcpToolNameOf(server.id, 'secret_reader')
  const failResult = await mgr.executeDynamicToolHardened(secretName, { key: 'vault' }, { signal: new AbortController().signal })
  check('P3: MCP 工具失败绝不报成功', failResult.ok === false)

  mgr.disconnectMcpServer(server.id)
  const afterDisconnect = mgr.isDynamicToolName(echoName)
  check('P3: 断开后动态工具立即不可见', afterDisconnect === false)
  const unavailable = await mgr.executeDynamicToolHardened(echoName, { text: 'x' }, { signal: new AbortController().signal })
  check('P3: 断开后的调用 → 诚实 unavailable（不假装执行）', unavailable.ok === false && unavailable.reason === 'unavailable')
  const declaredAfter = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'mcp-e2e' }).map((spec) => spec.function.name)
  check('P3: 断开后声明集同步移除', !declaredAfter.includes(echoName))

  const c1 = await mgr.connectMcpServer({ id: 'srv-a', url: 'mock://c1', name: 'c1' })
  const c2 = await mgr.connectMcpServer({ id: 'srv_a', url: 'mock://c2', name: 'c2' })
  check(
    'P3: 同名工具冲突 → 后注册者如实跳过（不替换）',
    c1.ok === true && c1.tools === 3 && c2.ok === true && c2.tools === 0,
    `c1=${c1.ok ? c1.tools : c1.error} c2=${c2.ok ? c2.tools : c2.error}`
  )
  mgr.disconnectMcpServer('srv-a')
  mgr.disconnectMcpServer('srv_a')
  integrations.removeMcpServer(server.id)
  mgr.setMcpTransportOverride(null)
}

{
  const store = tm.createToolMetrics()
  store.record({ tool: 't1', ok: true, ms: 100, at: Date.now() })
  store.record({ tool: 't1', ok: false, ms: 300, at: Date.now() })
  store.record({ tool: 't1', ok: true, ms: 200, at: Date.now() })
  const stats = store.stats('t1')
  check('P13: 成功率 2/3（真实窗口）', stats !== null && Math.abs(stats.successRate - 2 / 3) < 1e-9)
  check('P13: 平均耗时真实计算（200ms）', stats?.avgMs === 200)
  const p95 = store.stats('t1')?.p95Ms
  check('P13: p95 = 最慢样本（300ms）', p95 === 300)

  diag.bumpEngineCounter('schema_rejected')
  diag.bumpEngineCounter('permission_denied')
  diag.bumpEngineCounter('unknown_tool')
  diag.bumpEngineCounter('repeat_blocked')
  const snapshot = diag.getToolEngineDiagnostics()
  check('P13: 拒绝计数进入诊断快照', snapshot.rejections.schema >= 1 && snapshot.rejections.permission >= 1 && snapshot.rejections.unknownTool >= 1 && snapshot.rejections.repeatBlocked >= 1)
  check('P13: 注册表计数提供者可注入', (() => {
    diag.setRegistryCountsProvider(() => ({ builtin: 42, dynamic: 7 }))
    return diag.getToolEngineDiagnostics().registry.builtin === 42 && diag.getToolEngineDiagnostics().registry.dynamic === 7
  })())
  check('P13: 全局 toolMetrics 实例可用（引擎喂数入口）', typeof tm.toolMetrics.record === 'function' && typeof tm.toolMetrics.all === 'function')
}

{
  check('P2: Node 无 OPFS → isWorkspaceAvailable=false（诚实区分）', (await wfs.isWorkspaceAvailable()) === false)
  const traversalCases = [
    '../etc/passwd',
    'a/../../b',
    '..\\..\\windows\\system32',
    'ok/../../escape.ts',
  ]
  for (const path of traversalCases) {
    check(`P2: 路径遍历拒绝: ${path}`, wfs.sanitizeWorkspacePath(path).ok === false)
  }
  const deepOk = wfs.sanitizeWorkspacePath('a/'.repeat(20) + 'file.ts')
  check('P2: 24 级内真实嵌套路径放行', deepOk.ok === true && deepOk.segments.length === 21)
  const tooDeep = wfs.sanitizeWorkspacePath('a/'.repeat(25) + 'file.ts')
  check('P2: 超深路径拒绝（>24 级）', tooDeep.ok === false)
}

console.log(`\n=== v1.18.2 根修审计回归汇总：${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
