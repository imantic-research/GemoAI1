import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { AppErrorBoundary } from './app/AppErrorBoundary.js'
import { setupTheme } from './app/theme.js'
import { setupAppearance } from './app/appearance.js'
import { ensureKatex } from './services/markdown/katex.js'
import { warmupPython } from './services/agent/pyodide.js'

import { cognitiveBus } from './services/core/cognitiveBus.js'
import { bindAuth } from './services/auth/store.js'
import { runtimeHooks } from './services/core/lifecycleHooks.js'
import { recordDiagnosticEvent } from './services/core/diagnostics.js'
import { getToolEngineDiagnostics, setRegistryCountsProvider } from './services/agent/toolDiagnostics.js'
import { listAllToolDefinitions, isDynamicTool } from './services/agent/toolRegistry.js'
import { mcpDiagnostics } from './services/agent/mcpManager.js'
import './app/theme.css'
import './app/fonts.css'
import './app/global.css'
import './app/motion.css'
import './styles/tw.css'

ensureKatex()
setupTheme()
setupAppearance()

bindAuth()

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

if (typeof window !== 'undefined') {
  ;(window as Window & { __gemoBus?: object }).__gemoBus = {
    snapshot: cognitiveBus.snapshot,
    size: cognitiveBus.size,
    subscriberCount: cognitiveBus.subscriberCount,
  }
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
  setRegistryCountsProvider(() => ({
    builtin: listAllToolDefinitions().filter((definition) => !isDynamicTool(definition.name)).length,
    dynamic: listAllToolDefinitions().filter((definition) => isDynamicTool(definition.name)).length,
  }))
  ;(window as Window & { __gemoToolDiagnostics?: () => unknown }).__gemoToolDiagnostics = () => ({
    ...getToolEngineDiagnostics(),
    mcp: mcpDiagnostics(),
  })
}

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

if (typeof location !== 'undefined' && location.hash.includes('design-harness')) {
  void import('./app/DesignHarness.js')
} else {
  createRoot(document.getElementById('root') as HTMLElement).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  )
}
