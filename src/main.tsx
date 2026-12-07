import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { AppErrorBoundary } from './app/AppErrorBoundary.js'
import { setupTheme } from './app/theme.js'
import { setupAppearance } from './app/appearance.js'
import { ensureKatex } from './services/markdown/katex.js'
import { warmupPython } from './services/agent/pyodide.js'

import { cognitiveBus } from './services/core/cognitiveBus.js'
// v1.40.0：身份先行 —— 在首次绘制前绑定 Firebase Auth（状态订阅 + token 刷新）。
// Promise 不阻塞渲染（上限 6s 超时），但保证登录态在 UI 可交互前就绪。
// 静态导入：bindAuth 在 render 前同步启动订阅（动态导入曾与首帧竞态）。
import { bindAuth } from './services/auth/store.js'
// v1.24.0 (PHASE 5/10)：生命周期钩子的第一方消费者 —— 真实遥测桥。
// 每轮模型往返时延与失败工具进入诊断窗口（Phase 10 的真实测量：
// 模型时延 / 工具时延分开看），钩子层由此有真实生产消费面而非装饰。
import { runtimeHooks } from './services/core/lifecycleHooks.js'
import { recordDiagnosticEvent } from './services/core/diagnostics.js'
import { getToolEngineDiagnostics, setRegistryCountsProvider } from './services/agent/toolDiagnostics.js'
import { listAllToolDefinitions, isDynamicTool } from './services/agent/toolRegistry.js'
import { mcpDiagnostics } from './services/agent/mcpManager.js'
import './app/theme.css'
import './app/fonts.css'
import './app/global.css'
import './app/motion.css'
// v1.2.0：shadcn/ui AI Elements（base 样式）—— Tailwind v4 工具层
import './styles/tw.css'

ensureKatex()
setupTheme()
setupAppearance()

// v1.40.0：身份先行 —— 在首次绘制前绑定 Firebase Auth（状态订阅 + token 刷新）。
// Promise 不阻塞渲染（上限 6s 超时），但保证登录态在 UI 可交互前就绪。
bindAuth()

// v1.23.0（根修）：预览服务器开机自检 —— 注册 sw.js 并 ping（真实就绪）。
// 不支持/失败（file:// 等）时静默记录，其余预览路径回落 srcdoc（行为保留）。
// 镜像 __gemoPreviewServer（只读诊断/E2E —— 同 __gemoBus / __gemoToolDiagnostics 模式）
void Promise.all([
  import('./services/preview/previewServer.js'),
  import('./services/preview/webPreview.js'),
])
  .then(([server, preview]) => {
    void server.initPreviewServer().catch(() => {})
    if (typeof window !== 'undefined') {
      ;(window as Window & { __gemoPreviewServer?: object }).__gemoPreviewServer = {
        ...server,
        assembleProjectDocument: preview.assembleProjectDocument,
        runPreviewOnce: preview.runPreviewOnce,
        releaseProjectBlobs: preview.releaseProjectBlobs,
      }
    }
  })
  .catch(() => {})

// v1.18.0: ناقل الإدراك للفحص الحي — v1.24.0 (PHASE 5): واجهة تشخيصية للقراءة فقط.
// الوصف القديم كان يقول «قراءة فقط» بينما المفرد الكامل (publish/subscribe/reset)
// مكشوف على window — أي سكربت صفحة يستطيع نشر أحداث زائفة أو مسح السجل. الآن
// الواجهة الحيّة تعرض snapshot/size/subscriberCount حصرًا (نفس العقود التي تفحصها
// أدوات E2E)، والناقل الكامل يبقى داخليًا (يُستهلك عبر الاستيراد في بيئة التطوير).
if (typeof window !== 'undefined') {
  ;(window as Window & { __gemoBus?: object }).__gemoBus = {
    snapshot: cognitiveBus.snapshot,
    size: cognitiveBus.size,
    subscriberCount: cognitiveBus.subscriberCount,
  }
  // v1.24.0 (PHASE 5/10)：钩子 → 诊断桥（第一方订阅者；每轮模型往返与失败工具
  // 进入 120 条诊断窗口 —— 真实测量，不造假时延。观测性注册，无决策钩子）。
  runtimeHooks.registerHook('afterModelResponse', (payload) => {
    recordDiagnosticEvent('modelRoundTrip', 'latency', `round ${payload.round} · ${payload.ms}ms${payload.hasToolCalls ? ' · has tool_calls' : ''}`)
  })
  runtimeHooks.registerHook('afterToolCall', (payload) => {
    if (!payload.ok) {
      recordDiagnosticEvent('hookToolFailed', 'tool.failed', `${payload.tool} (${payload.source}) · ${payload.ms}ms`)
    }
  })
  runtimeHooks.registerHook('onSessionEnd', (payload) => {
    recordDiagnosticEvent('sessionLifecycle', 'session.end', `${payload.mode} · ${payload.status}`)
  })
  // v1.18.2（Phase 13）：工具引擎诊断镜像 —— 只读快照，附 MCP 连接真实状态
  setRegistryCountsProvider(() => ({
    builtin: listAllToolDefinitions().filter((definition) => !isDynamicTool(definition.name)).length,
    dynamic: listAllToolDefinitions().filter((definition) => isDynamicTool(definition.name)).length,
  }))
  ;(window as Window & { __gemoToolDiagnostics?: () => unknown }).__gemoToolDiagnostics = () => ({
    ...getToolEngineDiagnostics(),
    mcp: mcpDiagnostics(),
  })
}

// v1.1.0：空闲预热 Pyodide（多 MB 下载移出首次 python_run 的关键路径 ——
// warmupPython 自 v9.6 起就是死代码，首次调用永远现场等下载）。
// 静默失败（离线 / CDN 不可达时工具照常按 unavailable 报告）。
if (typeof window !== 'undefined') {
  const warmup = () => {
    void warmupPython().catch(() => {
      /* 离线 / CDN 不可达：预热失败不影响后续按需加载 */
    })
  }
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback
  if (typeof idle === 'function') {
    idle(warmup, { timeout: 8000 })
  } else {
    window.setTimeout(warmup, 6000)
  }
}

// v1.57.0：Design Harness（设计验收台）—— 仅 URL 带 #design-harness 时渲染真实
// 组件 + 真实样式的演示态（计划草稿审批 / 命令面板锚定 / @ 面板），用于像素级
// 设计验收；普通入口零影响。主题 / 字体 / 全局样式已由上方 setup* 加载，验收台
// 看到的 token 与生产一致。
if (typeof location !== 'undefined' && location.hash.includes('design-harness')) {
  void import('./app/DesignHarness.js')
} else {
  createRoot(document.getElementById('root') as HTMLElement).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  )
}
