import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { AppErrorBoundary } from './app/AppErrorBoundary.js'
import { setupTheme } from './app/theme.js'
import { setupAppearance } from './app/appearance.js'

import { bindAuth, currentToken } from './services/auth/store.js'
import { hydrateProviderSecrets } from './services/providers/store.js'
import { initFirebaseConfig, isLocalGuestMode } from './services/auth/firebase.js'
import { ensureDeviceCredential, setAuthTokenProvider, syncGuestIdentity } from './services/auth/deviceCredential.js'
import { startRemoteFlags } from './services/flags/remoteFlags.js'
import { initRouter } from './services/nav.js'
import { purgeAgentLegacyStorage } from './services/tools/legacyCleanup.js'
import { applySettingsSection } from './components/settings/settingsDialogState.js'
import { getToolEngineDiagnostics, setRegistryCountsProvider } from './services/tools/toolDiagnostics.js'
import { listTools } from './services/tools/core/registry.js'
import { showToast } from './components/base/toastState.js'
import { translate } from './i18n/index.js'
import './app/theme.css'
import './app/fonts.css'
import './app/global.css'
import './app/motion.css'
import './styles/tw.css'

// v2.9 — الإقلاع صار async من الجذر: مفتاح Firebase يُجلب من الـWorker
// (GET /v1/firebase-config — سرّ في Cloudflare) قبل أي استخدام للـAuth،
// فلا يوجد مفتاح في الكود ولا في الحزمة (إصلاح تحذير GitHub من الجذر).
const boot = async (): Promise<void> => {
  // v3.9 — the guest credential / remote flags read the session token through
  // this injection instead of importing the auth store (keeps the provider
  // request path free of the Firebase dependency graph).
  setAuthTokenProvider(() => currentToken())
  // v3 (إزالة نظام الوكيل) — تنظيف بقايا التخزين القديم مرة واحدة عند الإقلاع:
  // نقاط استئناف مهام الوكيل (gemocode:agent-checkpoints) ومفتاح إعدادات
  // المحرك القديم بعد ترحيله إلى gemocode:chat-runtime.
  purgeAgentLegacyStorage()
  await initFirebaseConfig()
  // v3.9 — guest device credential: issued by the Worker in the background once
  // the deployment mode is known; never blocks the first paint (see
  // services/auth/deviceCredential.ts).
  // Firebase deployments answer 403 for guest credentials; only guest mode asks.
  if (isLocalGuestMode()) {
    void ensureDeviceCredential().then(syncGuestIdentity)
  }
  // v3.9 — server feature flags (kill switches / rollouts) load in the
  // background and bound the local feature switches; see services/flags/remoteFlags.ts.
  startRemoteFlags()
  // Unlock the device vault and migrate any legacy plaintext provider keys
  // before the first render reads a provider.
  await hydrateProviderSecrets()
  // KaTeX, Mermaid and Prism are lazy: they load only when a message needs them.
  setupTheme()
  setupAppearance()

// v2.7 — PWA (أمر «تحديث PWA بي اعلي جوده»): مؤشر حالة الاتصال — تنويه
// واحد هادئ عند فقد الاتصال (الشات مخزن محلياً — القشرة تعمل بلا شبكة)
// وتنويه عند العودة، حتى لا يكتب المستخدم رسالة ثم يكتشف الفشل.
if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'onLine' in navigator) {
  const notifyConnection = (online: boolean) => {
    showToast(translate(online ? 'connectionBackToast' : 'connectionOfflineToast'))
  }
  window.addEventListener('offline', () => notifyConnection(false))
  window.addEventListener('online', () => notifyConnection(true))
  if (!navigator.onLine) {
    notifyConnection(false)
  }
}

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
    builtin: listTools().length,
    dynamic: 0,
  }))
  ;(window as Window & { __gemoToolDiagnostics?: () => unknown }).__gemoToolDiagnostics = () => ({
    ...getToolEngineDiagnostics(),
    tools: listTools().map((tool) => ({ name: tool.name, category: tool.category, risk: tool.risk })),
  })
  // Provider secrets stay out of window globals: an injected script must not be
  // able to read them from a debug handle.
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
}

void boot()
