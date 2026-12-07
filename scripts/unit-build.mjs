#!/usr/bin/env node
/**
 * 单元测试辅助：用项目的 tsc 把纯函数模块转译到 /tmp/gemo-unit，再以 ESM 加载。
 * （gifEngine / planCore / workspaceFsTools 无浏览器副作用，Node 可直接跑；
 *  v9.7.1 加入 permissions / memory / extract —— 这些模块依赖 zustand（裸导入），
 *  通过 node_modules 符号链接解决解析；浏览器全局（localStorage 等）由测试文件前置 shim。）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = '/tmp/gemo-unit'

const build = async () => {
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true })
  }
  const sources = [
    // 环境声明（__API_ORIGIN__ 等 ambient 声明 —— api/client.ts 依赖）
    'src/env.d.ts',
    'src/services/agent/gifEngine.ts',
    'src/services/agent/planCore.ts',
    'src/services/agent/workspaceFsTools.ts',
    'src/services/agent/workspaceFs.ts',
    // ---------- v9.7.1：统一权限 / 语义记忆 / Mem0 式事实提取 ----------
    'src/services/agent/permissions.ts',
    'src/services/memory/store.ts',
    'src/services/memory/extract.ts',
    // ---------- v9.7.2：语义代码索引 / Web 预览组装 ----------
    'src/services/agent/semanticIndex.ts',
    'src/services/preview/webPreview.ts',
    // ---------- v1.23.0：محرك تشغيل المشاريع (حل مسارات + مجمِّع وحدات + MIME) ----------
    'src/services/preview/bridgeSource.ts',
    'src/services/preview/previewMime.ts',
    'src/services/preview/moduleBundler.ts',
    'src/services/preview/projectRuntime.ts',
    'src/services/preview/previewServer.ts',
    'src/services/evolution/benchmarks.ts',
    'src/services/evolution/releaseMetrics.ts',
    // ---------- v1.0.1：Imantic Prompt System（人设纯函数层） ----------
    'src/services/agent/personas.ts',
    // ---------- v1.1.0：上下文引擎纯函数层（估算器 / 压缩 / 恢复清洗） ----------
    'src/services/agent/tokenEstimate.ts',
    'src/services/agent/contextCompact.ts',
    // ---------- v1.2.6：工具超时围栏纯函数层（孤儿拒绝隔离） ----------
    'src/services/chat/store/toolFence.ts',
    // ---------- v1.12.0：图像路由器纯函数层（Gemini 原生端点推导 / 模型识别 / 错误分类） ----------
    'src/services/api/imageGen.ts',
    // ---------- v1.19.0.1：图像目标权威解析层（操作类型 / 分层 / 依据 —— 根因修复） ----------
    'src/services/providers/imageRouter.ts',
    // ---------- v1.19.0.1 Capability Intelligence：操作能力注册表（证据分层 / TTL / 失效） ----------
    'src/services/providers/operationRegistry.ts',
    // ---------- v1.20.1（用户规格 1/2/5）：结构化模态分类 + 操作预检 + MiMo Token Plan ----------
    'src/services/providers/modelModality.ts',
    // ---------- v1.20.1（用户规格 3/4）：独立验证层（与模型/Judge 无关的确定性验证） ----------
    'src/services/agent/verificationLayer.ts',
    // ---------- v1.19.0.1：Chat/Agent 活动呈现分离闸门（纯函数） ----------
    'src/services/chat/stageGate.ts',
    // ---------- v1.53.0：محرك واحد — تصنيف الطلب (chat/agent) بلا زر وضع ----------
    'src/services/chat/engineRouting.ts',
  // ---------- v1.57.0：streamPhases 纯函数层（watchdog / step budget — Node 可测） ----------
    'src/services/chat/store/streamPhases.ts',
    // ---------- v1.22.0：排队发送 + Live Project 实时同步 ----------
    'src/services/chat/store/sendQueue.ts',
    // ---------- v1.22.0：i18n 插值回归（{count} 单括号契约） ----------
    'src/i18n/index.ts',
    'src/services/preview/webProjectState.ts',
    // ---------- v1.21.0：GemoActivityTimeline 活动契约（事件归一 / 映射 / 分组，纯函数） ----------
    'src/services/chat/activity.ts',
    // ---------- v1.15.1：Response Policy Layer（机制沉默筛查纯函数层） ----------
    'src/services/policy/responsePolicy.ts',
    // ---------- v1.17.0：反幻觉（声称路径核查纯函数层）+ 环境画像 + 改进建议 ----------
    'src/services/agent/pathVerify.ts',
    'src/services/agent/workspaceImport.ts',
    'src/services/agent/improvements.ts',
    // ---------- v1.23.0：تطور الوكيل (مهارات + مقاييس أدوات + سجل الأدلة) ----------
    'src/services/agent/skills.ts',
    'src/services/agent/toolMetrics.ts',
    'src/services/evolution/agentEvolution.ts',
    // ---------- v1.18.0：Super Intelligence Core（نواة الذكاء الموحدة）----------
    'src/services/core/cognitiveBus.ts',
    // ---------- v1.18.0：بناة آثار الناقل（النقاط الخمس — مصدر حقيقة واحد للإنتاج والذهبي） ----------
    'src/services/core/busEvents.ts',
    'src/services/core/taskGraph.ts',
    'src/services/core/modelRouter.ts',
    'src/services/core/orchestrator.ts',
    'src/services/core/policyKeeper.ts',
    // ---------- v1.24.0：طبقة خطافات دورة الحياة + إعدادات المحرك (بوابة الحوكمة الجديدة) ----------
    'src/services/core/lifecycleHooks.ts',
    'src/services/agent/engineSettings.ts',
    // ---------- v1.18.0：ذاكرة فوقية (adapters / vectors / knowledge / contradictions / IO) ----------
    'src/services/memory/adapters/storageAdapter.ts',
    'src/services/memory/vectors.ts',
    'src/services/memory/knowledge.ts',
    'src/services/memory/contradictions.ts',
    'src/services/memory/memoryIO.ts',
    // ---------- v1.18.0：chat intelligence (intent / clarify / reflect) ----------
    'src/services/chat/intentClassifier.ts',
    'src/services/chat/clarify.ts',
    'src/services/chat/reflect.ts',
    // ---------- v1.18.0：agent (background / hierarchy / toolHarness / toolMetrics / mcpClient) ----------
    'src/services/agent/background.ts',
    'src/services/agent/hierarchy.ts',
    'src/services/agent/toolHarness.ts',
    'src/services/agent/toolMetrics.ts',
    'src/services/agent/mcpClient.ts',
    // ---------- v1.20.0：Agent Execution Integrity（工具契约 / 执行状态机 / 运行时守卫） ----------
    'src/services/agent/toolContract.ts',
    // ---------- v1.57.0：عقد نتيجة الأداة الموحّد v2 (envelope لكل الأدوات) ----------
    'src/services/agent/toolResult.ts',
    'src/services/agent/executionState.ts',
    'src/services/agent/runtime.ts',
    // ---------- v1.18.2：根修审计新增 —— 会话隔离的发现层 / MCP 生命周期 / 动态入参校验 / 诊断层 ----------
    'src/services/agent/toolDiscovery.ts',
    'src/services/agent/mcpManager.ts',
    'src/services/agent/toolSchema.ts',
    'src/services/agent/toolDiagnostics.ts',
    'src/services/integrations/store.ts',
    'src/services/integrations/appConnections.ts',
    // ---------- v1.18.0：التسجيل الحي في toolRegistry (سلسلة tools.ts تترجم نظيفة في Node) ----------
    'src/services/agent/toolRegistry.ts',
    // ---------- v1.18.1：حارس URL الصادق (hallucinated file:// / localhost → رفض إرشادي) ----------
    'src/services/agent/webUrlGuard.ts',
    // ---------- v1.18.0：evolution (experiments / promotion / benchmarks) ----------
    'src/services/evolution/experiments.ts',
    'src/services/evolution/promotion.ts',
    'src/services/evolution/benchmarks.ts',
    // ---------- v1.18.3：Thinking OFF 执行链（thinkFilter 纯函数 + openai 流式适配器） ----------
    'src/services/api/thinkFilter.ts',
    'src/services/api/sse.ts',
    'src/services/api/client.ts',
    'src/services/api/openai.ts',
    // ---------- v1.20.1：错误分类 / 恢复（超时种类 / 断线恢复回归） ----------
    'src/services/api/errors.ts',
    // ---------- v1.22.1：服务商内容风控拒绝分类（高风险墙根修） ----------
    'src/services/api/riskRejection.ts',
    // ---------- v1.22.2：vision 证据瀑布（元数据 → 官方家族 → live-probe 回执） ----------
    'src/services/providers/visionProbe.ts',
    'src/services/agent/recovery.ts',
    // ---------- v1.20.1：语音模型发现（speech selector 结构化判定） ----------
    'src/services/api/speech.ts',
    'src/services/api/voices.ts',
    // ---------- v1.18.3：回复块应用 / 视图推导（applyEvent + buildReplyView） ----------
    'src/services/chat/reply.ts',
    'src/services/chat/view.ts',
    // ---------- v1.24.1：窗口真源 + 历史预算（contextBudgetFor / UNKNOWN_CONTEXT_WINDOW_TOKENS） ----------
    'src/services/chat/openaiRequest.ts',
    // ---------- v1.20.1：诚实报错兜底（空文案种类分流 / 归档空回复说明） ----------
    'src/services/chat/describe.ts',
    // ---------- v1.18.4 PHASE A：Request Snapshot（عقد الطلب الموحّد） ----------
    'src/services/chat/requestSnapshot.ts',
    'src/services/agent/checkpoints.ts',
    // ---------- v1.18.4 PHASE B：سجل القدرات الموحّد + اللهجات + التشخيص ----------
    'src/services/providers/capabilityRegistry.ts',
    // ---------- v1.18.4 PHASE C：مقاييس البث (StreamingTracker / Retry Policy) ----------
    'src/services/agent/streamingMetrics.ts',
    // ---------- v1.18.4 PHASE D：واجهة التنفيذ الموحّدة + سجل المهام الدائم ----------
    'src/services/agent/execution/executors.ts',
    'src/services/agent/execution/jobStore.ts',
    // ---------- v1.19.0：Project Intelligence & Real Dev Loop ----------
    'src/services/agent/projectGraph.ts',
    'src/services/agent/taskContext.ts',
    'src/services/agent/changeImpact.ts',
    'src/services/agent/projectGraphService.ts',
    'src/services/agent/workspaceState.ts',
    'src/services/agent/browserProbe.ts',
    'src/services/localBackend/processClient.ts',
    // ---------- v1.18.4 PHASE E：تقييم الذاكرة + مدير سياق الميزانية ----------
    'src/services/memory/evaluation.ts',
    'src/services/agent/contextBudget.ts',
    // ---------- v1.18.4 Stage 6: التشخيص الموحّد ----------
    'src/services/core/diagnostics.ts',
    // ---------- v1.18.4.1: أدوات المكونات الإضافية والمُنفّذ الموسّع + لصائق الخطوات ----------
    'src/services/agent/tools.ts',
    'src/services/agent/pluginTools.ts',
    'src/services/agent/toolExecutors.ts',
    // ---------- v1.25.0: الاستقلالية — محرك الميزانية + ميزانية المخرجات/المهارات من الإعدادات ----------
    'src/services/agent/budgetEngine.ts',
    'src/services/agent/engineSettings.ts',
    'src/services/agent/toolResult.ts',
    'src/services/agent/toolAliases.ts',
  ]
  execFileSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '--ignoreConfig', ...sources, '--outDir', outDir, '--module', 'esnext', '--target', 'es2022', '--skipLibCheck'],
    { cwd: root, stdio: 'pipe' }
  )
  // 裸导入（zustand）解析：软链项目的 node_modules 进转译目录
  const link = resolve(outDir, 'node_modules')
  if (!existsSync(link)) {
    try {
      symlinkSync(resolve(root, 'node_modules'), link, 'dir')
    } catch {
      rmSync(link, { force: true })
    }
  }
  return outDir
}

const load = (name) => import(`file://${resolve(outDir, `${name}.js`)}`)

export const buildAndGet = async () => {
  await build()
  return {
    // env.d.ts 使公共根变为 src/ —— 转译产物按 services/agent、services/memory 落盘
    gifEngine: await load('services/agent/gifEngine'),
    planCore: await load('services/agent/planCore'),
    workspaceFsTools: await load('services/agent/workspaceFsTools'),
    // v9.7.1 新层
    permissions: await load('services/agent/permissions'),
    memoryStore: await load('services/memory/store'),
    memoryExtract: await load('services/memory/extract'),
    // v9.7.2 新层
    semanticIndex: await load('services/agent/semanticIndex'),
    // v1.1.0 上下文引擎
    tokenEstimate: await load('services/agent/tokenEstimate'),
    contextCompact: await load('services/agent/contextCompact'),
    // v1.2.6 工具超时围栏
    toolFence: await load('services/chat/store/toolFence'),
    // v1.12.0 图像路由器
    imageGen: await load('services/api/imageGen'),
    // v1.19.0.1 图像目标权威解析层
    imageRouter: await load('services/providers/imageRouter'),
    // v1.19.0.1 Capability Intelligence：操作能力注册表 + 阶段闸门
    operationRegistry: await load('services/providers/operationRegistry'),
    // v1.20.1：SSE 解码器（分帧 / 跨分片回归）
    sse: await load('services/api/sse'),
    // v1.20.1：错误分类 / API 客户端
    errors: await load('services/api/errors'),
    // v1.22.1：内容风控拒绝分类
    riskRejection: await load('services/api/riskRejection'),
    // v1.22.2：vision 探测（证据瀑布第三层）
    visionProbe: await load('services/providers/visionProbe'),
    client: await load('services/api/client'),
    // v1.20.1：回复层（hasRenderableContent / applyEvent / settleReply）
    reply: await load('services/chat/reply'),
    view: await load('services/chat/view'),
    describe: await load('services/chat/describe'),
    // v1.20.1：OpenAI 流式适配器（真实 mock fetch 驱动）
    openai: await load('services/api/openai'),
    // v1.20.1（用户规格 1/2/5）：结构化模态分类 + 操作预检 + MiMo Token Plan
    modelModality: await load('services/providers/modelModality'),
    // v1.20.1（用户规格 3/4）：独立验证层
    verificationLayer: await load('services/agent/verificationLayer'),
    stageGate: await load('services/chat/stageGate'),
    // v1.21.0：活动契约（真实事件 → 时间线模型）
    activity: await load('services/chat/activity'),
    sendQueue: await load('services/chat/store/sendQueue'),
    i18n: await load('i18n/index'),
    webProjectState: await load('services/preview/webProjectState'),
    webPreview: await load('services/preview/webPreview'),
    // v1.23.0：محرك تشغيل المشاريع + المجمِّع + الخادم + بوابة القياس
    projectRuntime: await load('services/preview/projectRuntime'),
    moduleBundler: await load('services/preview/moduleBundler'),
    previewMime: await load('services/preview/previewMime'),
    previewServer: await load('services/preview/previewServer'),
    benchmarks: await load('services/evolution/benchmarks'),
    skills: await load('services/agent/skills'),
    toolMetrics: await load('services/agent/toolMetrics'),
    agentEvolution: await load('services/evolution/agentEvolution'),
    releaseMetrics: await load('services/evolution/releaseMetrics'),
    // v1.23.0：تنسيق التفويض الموحد
    hierarchy: await load('services/agent/hierarchy'),
    // v1.15.1 Response Policy Layer
    policy: await load('services/policy/responsePolicy'),
    // v1.17.0 反幻觉 / 环境画像 / 改进建议
    pathVerify: await load('services/agent/pathVerify'),
    workspaceImport: await load('services/agent/workspaceImport'),
    improvements: await load('services/agent/improvements'),
    // v1.0.1 Imantic Prompt System
    personas: await load('services/agent/personas'),
    // ---------- v1.18.0：Super Intelligence Core + 各新层 ----------
    cognitiveBus: await load('services/core/cognitiveBus'),
    busEvents: await load('services/core/busEvents'),
    taskGraph: await load('services/core/taskGraph'),
    modelRouter: await load('services/core/modelRouter'),
    orchestrator: await load('services/core/orchestrator'),
    policyKeeper: await load('services/core/policyKeeper'),
    // ---------- v1.24.0：خطافات دورة الحياة + إعدادات المحرك ----------
    lifecycleHooks: await load('services/core/lifecycleHooks'),
    engineSettings: await load('services/agent/engineSettings'),
    memoryAdapters: await load('services/memory/adapters/storageAdapter'),
    memoryVectors: await load('services/memory/vectors'),
    memoryKnowledge: await load('services/memory/knowledge'),
    memoryContradictions: await load('services/memory/contradictions'),
    memoryIO: await load('services/memory/memoryIO'),
    intentClassifier: await load('services/chat/intentClassifier'),
    clarify: await load('services/chat/clarify'),
    reflect: await load('services/chat/reflect'),
    background: await load('services/agent/background'),
    // v1.19.0
    projectGraph: await load('services/agent/projectGraph'),
    taskContext: await load('services/agent/taskContext'),
    changeImpact: await load('services/agent/changeImpact'),
    projectGraphService: await load('services/agent/projectGraphService'),
    workspaceState: await load('services/agent/workspaceState'),
    browserProbe: await load('services/agent/browserProbe'),
    processClient: await load('services/localBackend/processClient'),
    hierarchy: await load('services/agent/hierarchy'),
    toolHarness: await load('services/agent/toolHarness'),
    toolMetrics: await load('services/agent/toolMetrics'),
    toolRegistry: await load('services/agent/toolRegistry'),
    // ---------- v1.20.0：Agent Execution Integrity ----------
    toolContract: await load('services/agent/toolContract'),
    executionState: await load('services/agent/executionState'),
    agentRuntime: await load('services/agent/runtime'),
    webUrlGuard: await load('services/agent/webUrlGuard'),
    mcpClient: await load('services/agent/mcpClient'),
    // ---------- v1.18.2：根修审计新增 ----------
    toolDiscovery: await load('services/agent/toolDiscovery'),
    mcpManager: await load('services/agent/mcpManager'),
    toolSchema: await load('services/agent/toolSchema'),
    toolDiagnostics: await load('services/agent/toolDiagnostics'),
    integrationsStore: await load('services/integrations/store'),
    evolutionExperiments: await load('services/evolution/experiments'),
    evolutionPromotion: await load('services/evolution/promotion'),
    evolutionBenchmarks: await load('services/evolution/benchmarks'),
    // ---------- v1.18.3：Thinking OFF 执行链 ----------
    thinkFilter: await load('services/api/thinkFilter'),
    openai: await load('services/api/openai'),
    reply: await load('services/chat/reply'),
    view: await load('services/chat/view'),
    requestSnapshot: await load('services/chat/requestSnapshot'),
    capabilityRegistry: await load('services/providers/capabilityRegistry'),
    streamingMetrics: await load('services/agent/streamingMetrics'),
    executors: await load('services/agent/execution/executors'),
    jobStore: await load('services/agent/execution/jobStore'),
    memoryEvaluation: await load('services/memory/evaluation'),
    contextBudget: await load('services/agent/contextBudget'),
    diagnostics: await load('services/core/diagnostics'),
    // ---------- v1.18.4.1：root-fix regression modules ----------
    tools: await load('services/agent/tools'),
    pluginTools: await load('services/agent/pluginTools'),
    toolExecutors: await load('services/agent/toolExecutors'),
    // ---------- v1.24.1：窗口真源 + 检查点（安全修剪 / 工具缺失摘要） ----------
    openaiRequest: await load('services/chat/openaiRequest'),
    checkpoints: await load('services/agent/checkpoints'),
    // ---------- v1.25.0: الاستقلالية ----------
    budgetEngine: await load('services/agent/budgetEngine'),
    engineSettings: await load('services/agent/engineSettings'),
    toolResult: await load('services/agent/toolResult'),
    toolAliases: await load('services/agent/toolAliases'),
  }
}

export { build, outDir }
