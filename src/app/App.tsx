import clsx from 'clsx'
import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { setSiderCollapsed, useSettings } from '../services/settings.js'
import {
  setVersionCheckStreamProbe,
  setVersionMismatchHandler,
  startVersionChecks,
} from '../services/versionCheck.js'
import {
  flushDeferredUpdate,
  notifyVersionMismatch,
  setPwaStreamProbe,
} from '../services/pwa/updateState.js'
import { AnnouncementBanner } from '../components/base/AnnouncementBanner.js'
import { UpdateBanner } from '../components/base/UpdateBanner.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store/index.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { usePageNav } from '../services/nav.js'
import { chatPathForSession, replacePath, setActiveSessionId } from '../services/nav.js'
import { useAuth } from '../services/auth/store.js'
import { consumeAfterAuth } from '../components/auth/signInDialogState.js'
import { PluginCenter } from '../components/plugins/PluginCenter.js'
import { SkillDetailPage } from '../components/plugins/SkillDetailPage.js'
import { SignInCard } from '../components/auth/SignInCard.js'
import { SettingsPage } from '../components/settings/SettingsDialog.js'
import { HelpPage, PrivacyPage, TermsPage } from '../components/legal/LegalPages.js'
import { NotFoundPage } from '../components/session/NotFoundPage.js'
import { NotificationCenter } from '../components/notifications/NotificationCenter.js'
import { FilePreviewModal } from '../components/files/FilePreview.js'
import { ToolApprovalDialog } from '../components/tools/ToolApprovalDialog.js'
import { CommandPalette } from '../components/palette/CommandPalette.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

const SIDER_RAIL_W = 56

const AnimatedSiderRail = ({
  collapsed,
  onToggle,
}: {
  collapsed: boolean
  onToggle: () => void
}) => {
  const t = useTranslate()
  return (
    <div
      className={clsx(styles.siderRail, collapsed && styles.siderRailClosed)}
      style={{ '--rail-w': `${SIDER_RAIL_W}px` } as React.CSSProperties}
    >
      {/* v3.8.1 — الشريط المخفي كان يبقى قابلاً للتركيز بلوحة المفاتيح (opacity
          وpointer-events فقط): Tab كان يمر على جلسات وأزرار غير مرئية. inert
          يخرجه من الترتيب ومن قارئ الشاشة معاً. */}
      <div
        className={clsx(styles.siderRailInner, collapsed && styles.siderRailInnerClosed)}
        aria-hidden={collapsed}
        inert={collapsed}
      >
        <Sider />
      </div>
      <div
        className={clsx(styles.collapsedRail, collapsed && styles.collapsedRailOpen)}
        aria-hidden={!collapsed}
        inert={!collapsed}
      >
        <CollapsedSider />
      </div>
      <button
        type="button"
        className={styles.railSeamToggle}
        aria-label={t(collapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
        aria-expanded={!collapsed}
        title={t(collapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
        onClick={onToggle}
      >
        <span className={styles.railSeamBar} aria-hidden />
      </button>
    </div>
  )
}

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const page = usePageNav((state) => state.page)
  const detailSkillId = usePageNav((state) => state.detailSkillId)
  const routeSessionId = usePageNav((state) => state.routeSessionId)
  const user = useAuth((state) => state.user)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
  }, [])

  // update-r6 — راصد النسخة: التطبيق يكتشف نشراً جديداً (/version) عند العودة
  // إلى التبويب وكل 30 دقيقة ويُعيد التحميل بأمان (بلا بث جارٍ) — جذر
  // «التصليح لا يظهر على جهازي»: الحزمة القديمة كانت تبقى في الذاكرة أياماً.
  useEffect(() => {
    const probe = () => Object.keys(useChatStore.getState().streaming).length > 0
    setVersionCheckStreamProbe(probe)
    setPwaStreamProbe(probe)
    setVersionMismatchHandler((remote) => notifyVersionMismatch(remote))
    startVersionChecks()
  }, [])

  // Once a streaming reply ends, finish an update the user already accepted.
  useEffect(() => {
    if (!streaming) {
      flushDeferredUpdate()
    }
  }, [streaming])

  // v0.7.0 (P1.11) — مزامنة الجلسة النشطة مع الرابط — فقط داخل مسارات
  // المحادثة نفسها ('/'، '/chat/:id'، '/projects/:id') وعندما لا يوجد طلب
  // جلسة معلّق من رابط مباشر؛ حتى لا يخطف التأثير روابط الصفحات الأخرى
  // (المهارات/الإعدادات/المساعدة) ولا يطمس رابط /chat/:id قبل اختيار جلسته.
  useEffect(() => {
    if (activeId !== null) {
      setActiveSessionId(activeId)
    }
    if (routeSessionId !== null && activeId === null) {
      // رابط مباشر ينتظر تحميل قائمة الجلسات — لا نلمس الرابط
      return
    }
    if (page === 'not-found') {
      // صفحة 404 (مثل رابط محادثة غير موجودة) تبقى كما هي — لا سحب للرئيسية
      return
    }
    const pathname = location.pathname
    const isChatRoute =
      pathname === '/' || pathname.startsWith('/chat/') || pathname.startsWith('/projects/')
    if (!isChatRoute) {
      return
    }
    const target = chatPathForSession(activeId)
    if (pathname !== target) {
      replacePath(target)
    }
  }, [activeId, routeSessionId])

  // v0.7.0 (P1.11) — رابط مباشر /chat/:id (أو /projects/:id): انتظار تحميل
  // قائمة الجلسات ثم فتح الجلسة الصحيحة؛ وإن لم توجد (أو لا وصول) → صفحة 404.
  useEffect(() => {
    if (!ready || routeSessionId === null) {
      return
    }
    if (activeId === routeSessionId) {
      return
    }
    const exists = useChatStore.getState().sessions.some((session) => session.id === routeSessionId)
    if (exists) {
      selectSession(routeSessionId)
    } else {
      usePageNav.setState({ page: 'not-found', routeSessionId: null, notFoundPath: `/chat/${routeSessionId}` })
    }
  }, [ready, routeSessionId, activeId])

  // P0.6 — حصة الصور من السيرفر عند دخول المستخدم (وإلا تُعرض 0/5 افتراضياً)
  // وP1.10 — استهلاك فعل «Sign in and retry» بعد نجاح الدخول
  useEffect(() => {
    consumeAfterAuth(Boolean(user))
  }, [user])

  return (
    <>
      {}
      <div
        ref={frameRef}
        className={styles.frame}
      >
        {isMobile ? (
          <MobileSider />
        ) : (
          <AnimatedSiderRail
            collapsed={siderCollapsed}
            onToggle={() => setSiderCollapsed(!siderCollapsed)}
          />
        )}
        {}
        <main className={clsx(styles.main, siderCollapsed && styles.mainCard)}>
          <UpdateBanner />
          {saveError ? (
            <AnnouncementBanner
              variant="error"
              title={t('sessionSaveFailed')}
              actionLabel={t('retry')}
              actionDisabled={importingHistory}
              onAction={retrySaveSessions}
              role="alert"
            />
          ) : null}
          <div className={styles.content}>
            {!ready || (activeId !== null && !session) || (routeSessionId !== null && activeId === null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span className={styles.loadingLabel}>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : page === 'plugins' ? (
              <PluginCenter />
            ) : page === 'skill-detail' && detailSkillId ? (
              <SkillDetailPage skillId={detailSkillId} />
            ) : page === 'settings' ? (
              <SettingsPage />
            ) : page === 'help' ? (
              <HelpPage />
            ) : page === 'terms' ? (
              <TermsPage />
            ) : page === 'privacy' ? (
              <PrivacyPage />
            ) : page === 'not-found' ? (
              <NotFoundPage />
            ) : session ? (
              <SessionView session={session} streaming={streaming} />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
      </div>
      {}
      {}
      <FilePreviewModal />
      <ToolApprovalDialog />
      <NotificationCenter />
      <CommandPalette />
      {}
      {}
      <SignInCard />
      <Toast />
    </>
  )
}
