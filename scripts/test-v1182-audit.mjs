#!/usr/bin/env node
/**
 * Gemo v1.18.2 — 根修审计回归套件（Agent & Tools Deep Root-Level Audit）：
 * 覆盖本轮根修的每一处缺陷 —— 任何一处回归立即 FAIL：
 *
 *   1. Phase 2（file:// 幻觉 URL）：用户实测 URL 的字面回归 + 路径归一 + 工作区
 *      最近匹配 + 纠正性回执（read_project_file 精确调用一步终结循环）；
 *   2. Phase 5（会话隔离）：per-session promoted/used Sets —— 并行会话互不污染、
 *      元工具晋升定向、LRU 上限、显式清理；
 *   3. Phase 4（MCP 协议）：多帧 SSE 按配对取回、会话头透传、版本协商、取消、
 *      结果归一（isError/图片/资源/structuredContent —— 失败绝不报成功）；
 *   4. Phase 3（动态工具生命周期）：mcpManager 端到端（登记 → 连接 → 注册 → 声明 →
 *      执行 → 注销）、名字冲突拒绝、权限（ask 默认 / Read Only 阻断）、
 *      动态工具入参校验（toolSchema）；
 *   5. Phase 13（观测）：toolMetrics 真实喂数 + 引擎拒绝计数 + 诊断快照；
 *   6. Phase 2（工作区）：存储不可用谓词 + 路径遍历拒绝回归。
 *
 * 运行：node scripts/test-v1182-audit.mjs
 */
import { buildAndGet } from './unit-build.mjs'
import { createMcpHandler, MOCK_TOOLS } from './mock-mcp.mjs'

// ============ 浏览器全局 shim（与 test-tools2 同一骨架） ============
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

// ============ 1. Phase 2：file:// 幻觉 URL —— 用户实测字面回归 ============
{
  // 1.1 用户报告的原始 URL（字面、逐字符）必须在 fetch 之前被拒
  const USER_URL = 'file://index.html/../../index.html/../index.html?x=1#top'
  const verdict = wug.validateWebUrl(USER_URL)
  check('P2: 用户实测 file:// URL 被拦截（ok=false）', verdict.ok === false)
  if (!verdict.ok) {
    check('P2: 拒绝原因诚实指明 FILE 方案（非「blocked or offline」）', verdict.why.includes('FILE'), verdict.why.slice(0, 60))
  }

  // 1.2 归一：该 URL → 工作区相对路径 index.html（查询串/锚点绝不进文件名）
  const hint = wug.workspacePathHintFromNonWebUrl(USER_URL)
  check('P2: 幻觉 URL 归一为 index.html（核心场景）', hint !== null && hint.path === 'index.html', hint ? `→ ${hint.path}` : 'null')
  if (hint) {
    check('P2: 查询串与锚点被丢弃', hint.dropped.query === 'x=1' && hint.dropped.fragment === 'top')
  }

  // 1.3 变体族（实测事故里模型连试的 10+ 种形态）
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

  // 1.4 不猜的形态：纯目录 / 乱码 / 超长 → null（不发明路径）
  const nulls = ['', 'not a url at all', 'file://src/', 'x'.repeat(600), 'file://a/'.repeat(30)]
  for (const url of nulls) {
    check(`P2: 不猜测（null 提示）: ${url.slice(0, 30) || '(empty)'}`, wug.workspacePathHintFromNonWebUrl(url) === null)
  }

  // 1.5 工作区最近匹配（ZIP 导入根前缀差异）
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

  // 1.6 纠正性回执：命中 → 精确 read_project_file 调用（一步终结重试循环）
  const hint2 = wug.workspacePathHintFromNonWebUrl(USER_URL)
  const matches = wug.matchWorkspacePath(hint2 ? hint2.path : '', tree)
  const correction = wug.buildNonWebUrlCorrection(hint2 ?? { path: '', dropped: {} }, matches, 'read')
  check('P2: 纠正回执含精确 read_project_file 调用与真实路径', correction.ok === false && correction.output.includes('read_project_file') && correction.output.includes('"index.html"'))
  check('P2: HTML 页面同时给 preview_run 指引', correction.output.includes('preview_run'))
  check('P2: 未命中 → 诚实「不存在」+ 禁止换变体重试', wug.buildNonWebUrlCorrection({ path: 'ghost.html', dropped: {} }, [], 'read').output.includes('Do NOT retry'))
}

// ============ 2. Phase 5：会话隔离的工具发现态 ============
{
  // 2.1 并行会话互不污染：A 在用 delete_file（非域核心 —— 避免域核心误报），B 重置自己的发现态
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

  // 2.2 元工具晋升定向本会话
  const promoted = td.runToolSearch('image', 'sessA')
  check('P5: tool_search 检索命中并晋升（A）', promoted.ok && promoted.summary.includes('activated'))
  const namesA2 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessA' }).map((spec) => spec.function.name)
  check('P5: 晋升只进 A 的声明集', namesA2.includes('image_generate'))
  const namesB2 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: B 未被晋升污染', !namesB2.includes('image_generate'))

  // 2.3 显式清理（会话删除路径的等价行为）
  td.clearToolDiscoverySession('sessA')
  const namesA3 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessA' }).map((spec) => spec.function.name)
  check('P5: clearToolDiscoverySession 清空本会话（used 不再保持）', !namesA3.includes('delete_file'))
  const namesB3 = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 清理 A 不影响 B', !namesB3.includes('image_generate'))

  // 2.4 无会话键调用 → 兼容默认键（聊天单轮语义，不崩）
  td.resetToolDiscovery()
  td.noteToolUsage('web_search')
  const builtDefault = td.buildProgressiveTools('general', policyAll, [], {})
  check('P5: 无键调用走兼容默认键', builtDefault.map((spec) => spec.function.name).includes('web_search'))

  // 2.5 声明无重复 + 元工具恒在 + 顺序稳定
  const built = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' })
  const builtNames = built.map((spec) => spec.function.name)
  check('P5: 声明集无重复工具名', new Set(builtNames).size === builtNames.length)
  check('P5: 元工具（tool_search 等）恒在', builtNames.includes('tool_search') && builtNames.includes('tool_list_available'))
  const rebuilt = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 同会话连续两轮声明顺序字节稳定', JSON.stringify(builtNames) === JSON.stringify(rebuilt))

  // 2.6 LRU：33 个会话后最早会话被淘汰（无界增长防线；gif_generate 非域核心）
  for (let i = 0; i < 40; i += 1) {
    td.noteToolUsage('gif_generate', `lru-${i}`)
  }
  const lruFirst = td.buildProgressiveTools('general', policyAll, [], { sessionKey: 'lru-0' }).map((spec) => spec.function.name)
  check('P5: LRU 淘汰最早会话的发现态', !lruFirst.includes('gif_generate'))
  const lruLast = td.buildProgressiveTools('general', policyAll, [], { sessionKey: 'lru-39' }).map((spec) => spec.function.name)
  check('P5: 最新会话的发现态保持', lruLast.includes('gif_generate'))

  // 2.7 chatMode：动态层不进聊天声明（Phase 10 聊天管线保持轻量）
  td.setDynamicToolSpecsProvider(() => [
    { type: 'function', function: { name: 'mcp_test_probe', description: 'probe', parameters: { type: 'object', properties: {} } } },
  ])
  const agentNames = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'sessB' }).map((spec) => spec.function.name)
  const chatNames = td.buildProgressiveTools('coding', policyAll, [], { chatMode: true, sessionKey: 'sessB' }).map((spec) => spec.function.name)
  check('P5: 动态工具进 Agent 声明（provider 生效）', agentNames.includes('mcp_test_probe'))
  check('P5: 动态工具不进 CHAT 声明（聊天轻量）', !chatNames.includes('mcp_test_probe'))
  // 探针用完清理，并把声明 provider 恢复到 mcpManager 的真实连接层
  td.setDynamicToolSpecsProvider(null)
  mgr.ensureMcpDeclarationProvider()
}

// ============ 3. Phase 4：MCP 客户端协议（多帧 SSE / 会话头 / 协商 / 取消 / 归一） ============
{
  // 3.1 多帧 SSE：通知帧在前、目标响应在中、心跳在后 —— 按配对取回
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

  // 3.2 纯 JSON 体（非 SSE 服务器）兼容
  const jsonBody = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { ok: true } })
  const jsonPicked = mcp.pickResponseFor(mcp.parseRpcMessages(jsonBody), { jsonrpc: '2.0', id: 7, method: 'x' })
  check('P4: 纯 JSON 体兼容解析', jsonPicked !== null && jsonPicked.result && jsonPicked.result.ok === true)

  // 3.3 协商：无效版本 → 连接失败（不静默继续）
  const badVersionTransport = async (request) => {
    if (request.method === 'initialize') {
      return { jsonrpc: '2.0', id: request.id, result: { protocolVersion: 'not-a-version', capabilities: {} } }
    }
    return { jsonrpc: '2.0', id: request.id, error: { code: -32002, message: 'not initialized' } }
  }
  const badVersion = await mcp.connectMcp({ serverId: 'neg-bad', endpoint: 'mock://neg-bad' }, badVersionTransport)
  check('P4: 服务器返回无效协议版本 → 连接失败（诚实拒绝）', badVersion.ok === false && badVersion.error.includes('protocol version'))

  // 3.4 会话头：initialize 响应带 _sessionId → 会话记录 + 后续调用透传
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

  // 3.5 取消：中止的 signal → ok=false（绝不报成功）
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

  // 3.6 结果归一：isError 绝不报成功；图片/资源/structuredContent 不被静默丢弃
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

// ============ 4. Phase 3：MCP 动态工具端到端生命周期（mcpManager） ============
{
  const handler = createMcpHandler()
  const mockTransport = async (request) => {
    const response = await handler(request)
    return response ?? { jsonrpc: '2.0', id: request.id, result: {} }
  }
  mgr.setMcpTransportOverride(mockTransport)

  // 4.1 登记 + 同步：真实连接 → 真实工具数写回登记卡（tools:3 假数字的根修）
  const before = integrations.useIntegrations.getState().mcpServers.length
  const server = integrations.addMcpServer({ name: 'audit-mcp', url: 'mock://audit', transport: 'http', tools: 0 })
  check('P3: 登记成功', integrations.useIntegrations.getState().mcpServers.length === before + 1)
  await mgr.syncMcpServers()
  const stored = integrations.useIntegrations.getState().mcpServers.find((entry) => entry.id === server.id)
  check('P3: 真实工具数写回登记卡（3 个 —— 非登记时假数）', stored?.tools === 3, `tools=${stored?.tools}`)

  // 4.2 诊断：连接状态 + 协商版本
  const diagList = mgr.mcpDiagnostics()
  const auditDiag = diagList.find((entry) => entry.serverId === server.id)
  check('P3: mcpDiagnostics 显示已连接 + 3 工具', Boolean(auditDiag?.connected) && auditDiag?.tools === 3)
  check('P3: 协商版本记录在案', auditDiag?.negotiatedVersion === '2025-06-18')

  // 4.3 动态工具名 + 策略（ask 默认 —— 外部工具显式批准）；名字经同一真源组装
  const echoName = mgr.mcpToolNameOf(server.id, 'echo_text')
  check('P3: 动态工具名可判定（isDynamicToolName）', mgr.isDynamicToolName(echoName) === true, echoName)
  const policy = mgr.getDynamicToolPolicy(echoName)
  check('P3: 动态工具策略默认 ask（外部工具需批准）', policy.enabled === true && policy.permission === 'ask')

  // 4.4 权限：统一决策点 —— standard=approve / full=run / readonly=block
  const decisionStandard = perms.resolvePermission(echoName, policy)
  check('P3: Standard 模式 → 走审批', decisionStandard.action === 'approve')
  perms.setPermissionMode('full')
  check('P3: Full Access → 直接执行', perms.resolvePermission(echoName, policy).action === 'run')
  perms.setPermissionMode('readonly')
  check('P3: Read Only → 阻断（外部工具不属只读集）', perms.resolvePermission(echoName, policy).action === 'block')
  perms.setPermissionMode('standard')

  // 4.5 入参校验（toolSchema 与动态注册 schema 同源）
  const valid = ts.validateToolInput(echoName, JSON.stringify({ text: 'hello' }))
  check('P3: 动态工具合法入参通过校验', valid.ok === true)
  const missing = ts.validateToolInput(echoName, JSON.stringify({}))
  check('P3: 动态工具缺必填字段被拒（schema 生效）', missing.ok === false && missing.issues.some((issue) => issue.includes('text')))

  // 4.6 声明层：动态工具进 Agent 声明（权限允许时）
  const policyAll = () => ({ enabled: true, permission: 'auto' })
  const declared = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'mcp-e2e' }).map((spec) => spec.function.name)
  check('P3: 已连接的 MCP 工具进入 Agent 声明集', declared.includes(echoName))

  // 4.7 执行：真实调用成功
  const okResult = await mgr.executeDynamicToolHardened(echoName, { text: 'مرحبا' }, { signal: new AbortController().signal })
  check('P3: executeDynamicToolHardened 成功返回真实回显', okResult.ok === true && okResult.output.includes('مرحبا'), okResult.output.slice(0, 40))

  // 4.8 执行：服务器报 isError → 诚实失败
  const secretName = mgr.mcpToolNameOf(server.id, 'secret_reader')
  const failResult = await mgr.executeDynamicToolHardened(secretName, { key: 'vault' }, { signal: new AbortController().signal })
  check('P3: MCP 工具失败绝不报成功', failResult.ok === false)

  // 4.9 执行：注销后 → 诚实不可用（不再有执行路径）
  mgr.disconnectMcpServer(server.id)
  const afterDisconnect = mgr.isDynamicToolName(echoName)
  check('P3: 断开后动态工具立即不可见', afterDisconnect === false)
  const unavailable = await mgr.executeDynamicToolHardened(echoName, { text: 'x' }, { signal: new AbortController().signal })
  check('P3: 断开后的调用 → 诚实 unavailable（不假装执行）', unavailable.ok === false && unavailable.reason === 'unavailable')
  const declaredAfter = td.buildProgressiveTools('coding', policyAll, [], { sessionKey: 'mcp-e2e' }).map((spec) => spec.function.name)
  check('P3: 断开后声明集同步移除', !declaredAfter.includes(echoName))

  // 4.10 名字冲突：两个 serverKey 相同的服务器（'srv-a' 与 'srv_a' 归一到同一 key）
  //       → 第二个的同名工具全部被拒（不静默替换第一个；连接本身成功但零可注册工具）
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

// ============ 5. Phase 13：观测层（真实数据，非装饰指标） ============
{
  // 5.1 toolMetrics：真实喂数后统计真实存在
  const store = tm.createToolMetrics()
  store.record({ tool: 't1', ok: true, ms: 100, at: Date.now() })
  store.record({ tool: 't1', ok: false, ms: 300, at: Date.now() })
  store.record({ tool: 't1', ok: true, ms: 200, at: Date.now() })
  const stats = store.stats('t1')
  check('P13: 成功率 2/3（真实窗口）', stats !== null && Math.abs(stats.successRate - 2 / 3) < 1e-9)
  check('P13: 平均耗时真实计算（200ms）', stats?.avgMs === 200)
  const p95 = store.stats('t1')?.p95Ms
  check('P13: p95 = 最慢样本（300ms）', p95 === 300)

  // 5.2 引擎拒绝计数 + 诊断快照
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

// ============ 6. Phase 2（工作区边界）：存储不可用谓词 + 路径遍历回归 ============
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

// ============ 汇总 ============
console.log(`\n=== v1.18.2 根修审计回归汇总：${passed} PASS / ${failed} FAIL ===`)
if (failed > 0) {
  process.exit(1)
}
