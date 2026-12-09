import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { AppErrorBoundary } from './app/AppErrorBoundary.js'
import { setupTheme } from './app/theme.js'
import { setupAppearance } from './app/appearance.js'
import { ensureKatex } from './services/markdown/katex.js'

import { bindAuth } from './services/auth/store.js'
import { initRouter } from './services/nav.js'
import { applySettingsSection } from './components/settings/settingsDialogState.js'
import { getToolEngineDiagnostics, setRegistryCountsProvider } from './services/tools/toolDiagnostics.js'
import { listAllToolDefinitions, isDynamicTool } from './services/tools/toolRegistry.js'
import { mcpDiagnostics } from './services/tools/mcpManager.js'
import './app/theme.css'
import './app/fonts.css'
import './app/global.css'
import './app/motion.css'
import './styles/tw.css'

ensureKatex()
setupTheme()
setupAppearance()

bindAuth()

// v0.7.0 (P1.11) — نظام الروابط: يُقرأ الرابط الأول قبل العرض حتى لا تومض الصفحة
// الرئيسية قبل صفحة الإعدادات/المهارة عند فتح رابط مباشرة أو تحديث الصفحة.
initRouter(applySettingsSection)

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
  setRegistryCountsProvider(() => ({
    builtin: listAllToolDefinitions().filter((definition) => !isDynamicTool(definition.name)).length,
    dynamic: listAllToolDefinitions().filter((definition) => isDynamicTool(definition.name)).length,
  }))
  ;(window as Window & { __gemoToolDiagnostics?: () => unknown }).__gemoToolDiagnostics = () => ({
    ...getToolEngineDiagnostics(),
    mcp: mcpDiagnostics(),
  })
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
