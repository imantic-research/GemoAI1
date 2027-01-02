import clsx from 'clsx'
import { useEffect, useRef } from 'react'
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
import {
  RAIL_COLLAPSED_W,
  RAIL_DRAG_SLOP_PX,
  computeDraggedRailWidth,
  computeExpandedRailWidth,
  computeRailLayerMix,
  computeRailProgress,
  computeRailSettleMs,
  computeRailVelocity,
  resolveRailRelease,
  type RailVelocitySample,
} from '../components/sider/railGesture.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

const SIDER_RAIL_W = RAIL_COLLAPSED_W
const RAIL_OPEN_EASE = 'cubic-bezier(0.22, 1.18, 0.36, 1)'
const RAIL_CLOSE_EASE = 'cubic-bezier(0.3, 0, 0.22, 1)'
const RAIL_CARD_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

const isDocumentRtl = (): boolean =>
  typeof document !== 'undefined' &&
  (document.documentElement.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl')

const isMotionReduced = (): boolean =>
  typeof document !== 'undefined' &&
  (document.body.classList.contains('motion-off') ||
    document.body.classList.contains('motion-reduced'))

interface ActiveRailDrag {
  pointerId: number
  startX: number
  startWidth: number
  currentWidth: number
  startCollapsed: boolean
  expandedW: number
  isRtl: boolean
  active: boolean
  samples: RailVelocitySample[]
}

const AnimatedSiderRail = ({
  collapsed,
  mainRef,
  onToggle,
  onSetCollapsed,
}: {
  collapsed: boolean
  mainRef: React.RefObject<HTMLElement | null>
  onToggle: () => void
  onSetCollapsed: (next: boolean) => void
}) => {
  const t = useTranslate()
  const railRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const collapsedRef = useRef<HTMLDivElement | null>(null)
  const seamRef = useRef<HTMLButtonElement | null>(null)
  const dragRef = useRef<ActiveRailDrag | null>(null)
  const settleTimerRef = useRef<number | null>(null)
  const suppressClickRef = useRef(false)
  const pendingCollapsedRef = useRef<boolean | null>(null)
  const collapsedRefVal = useRef(collapsed)
  collapsedRefVal.current = collapsed

  useEffect(() => {
    if (pendingCollapsedRef.current === collapsed) {
      pendingCollapsedRef.current = null
      return
    }
    if (!dragRef.current) {
      clearSettleTimer()
      clearInlineStyles()
    }
  }, [collapsed])

  const clearSettleTimer = () => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
  }

  const clearInlineStyles = () => {
    const rail = railRef.current
    const inner = innerRef.current
    const collapsedEl = collapsedRef.current
    const main = mainRef.current
    if (rail) {
      rail.style.removeProperty('width')
      rail.style.removeProperty('transition')
      rail.removeAttribute('data-dragging')
    }
    if (inner) {
      inner.style.removeProperty('opacity')
      inner.style.removeProperty('transform')
      inner.style.removeProperty('transition')
      inner.style.removeProperty('pointer-events')
    }
    if (collapsedEl) {
      collapsedEl.style.removeProperty('opacity')
      collapsedEl.style.removeProperty('transform')
      collapsedEl.style.removeProperty('transition')
      collapsedEl.style.removeProperty('pointer-events')
    }
    if (main) {
      main.style.removeProperty('margin')
      main.style.removeProperty('border-radius')
      main.style.removeProperty('box-shadow')
      main.style.removeProperty('transition')
    }
    if (seamRef.current) {
      seamRef.current.removeAttribute('data-dragging')
    }
    document.body.removeAttribute('data-rail-dragging')
  }

  const applyFrame = (width: number, expandedW: number, isRtl: boolean) => {
    const rail = railRef.current
    const inner = innerRef.current
    const collapsedEl = collapsedRef.current
    const main = mainRef.current
    const progress = computeRailProgress(width, SIDER_RAIL_W, expandedW)
    const mix = computeRailLayerMix(progress, isRtl)

    if (rail) {
      rail.style.transition = 'none'
      rail.style.width = `${width.toFixed(2)}px`
    }
    if (inner) {
      inner.style.transition = 'none'
      inner.style.opacity = mix.innerOpacity.toFixed(3)
      inner.style.transform = `translate3d(${mix.innerShiftPx.toFixed(2)}px, 0, 0)`
      inner.style.pointerEvents = 'none'
    }
    if (collapsedEl) {
      collapsedEl.style.transition = 'none'
      collapsedEl.style.opacity = mix.collapsedOpacity.toFixed(3)
      collapsedEl.style.transform = `translate3d(${mix.collapsedShiftPx.toFixed(2)}px, 0, 0)`
      collapsedEl.style.pointerEvents = 'none'
    }
    if (main) {
      const m = (mix.cardFactor * 8).toFixed(2)
      const r = (mix.cardFactor * 16).toFixed(2)
      const ringAlpha = mix.cardFactor.toFixed(3)
      const dropAlpha = (mix.cardFactor * 0.28).toFixed(3)
      main.style.transition = 'none'
      main.style.margin = isRtl ? `${m}px 0 ${m}px ${m}px` : `${m}px ${m}px ${m}px 0`
      main.style.borderRadius = `${r}px`
      main.style.boxShadow =
        mix.cardFactor > 0.01
          ? `inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-border-l1) ${Math.round(mix.cardFactor * 100)}%, transparent), 0 10px 30px -20px rgba(15, 18, 25, ${dropAlpha})`
          : `inset 0 0 0 0 rgba(0, 0, 0, ${ringAlpha}), 0 0 0 0 transparent`
    }
  }

  const settleTo = (targetCollapsed: boolean, fromWidth: number, expandedW: number, isRtl: boolean) => {
    clearSettleTimer()
    const rail = railRef.current
    const inner = innerRef.current
    const collapsedEl = collapsedRef.current
    const main = mainRef.current

    const progress = computeRailProgress(fromWidth, SIDER_RAIL_W, expandedW)
    const reduced = isMotionReduced()
    const durationMs = reduced ? 0 : computeRailSettleMs(progress, targetCollapsed)
    const easing = targetCollapsed ? RAIL_CLOSE_EASE : RAIL_OPEN_EASE

    if (seamRef.current) {
      seamRef.current.removeAttribute('data-dragging')
    }
    if (rail) {
      rail.removeAttribute('data-dragging')
    }
    document.body.removeAttribute('data-rail-dragging')

    if (durationMs === 0 || !rail) {
      clearInlineStyles()
      if (collapsedRefVal.current !== targetCollapsed) {
        onSetCollapsed(targetCollapsed)
      }
      return
    }

    const targetWidth = targetCollapsed ? SIDER_RAIL_W : expandedW
    const targetMix = computeRailLayerMix(targetCollapsed ? 0 : 1, isRtl)

    rail.style.transition = `width ${durationMs}ms ${easing}`
    rail.style.width = `${targetWidth}px`

    if (inner) {
      inner.style.transition = targetCollapsed
        ? `opacity ${Math.round(durationMs * 0.4)}ms ${RAIL_CARD_EASE}, transform ${durationMs}ms ${easing}`
        : `opacity ${Math.round(durationMs * 0.65)}ms ${RAIL_CARD_EASE} ${Math.round(durationMs * 0.14)}ms, transform ${durationMs}ms ${easing}`
      inner.style.opacity = String(targetMix.innerOpacity)
      inner.style.transform = `translate3d(${targetMix.innerShiftPx}px, 0, 0)`
      inner.style.pointerEvents = targetCollapsed ? 'none' : 'auto'
    }

    if (collapsedEl) {
      collapsedEl.style.transition = targetCollapsed
        ? `opacity ${Math.round(durationMs * 0.62)}ms ${RAIL_CARD_EASE} ${Math.round(durationMs * 0.2)}ms, transform ${durationMs}ms ${easing}`
        : `opacity ${Math.round(durationMs * 0.32)}ms ${RAIL_CARD_EASE}, transform ${durationMs}ms ${easing}`
      collapsedEl.style.opacity = String(targetMix.collapsedOpacity)
      collapsedEl.style.transform = `translate3d(${targetMix.collapsedShiftPx}px, 0, 0)`
      collapsedEl.style.pointerEvents = targetCollapsed ? 'auto' : 'none'
    }

    if (main) {
      main.style.transition = `margin ${durationMs}ms ${RAIL_CARD_EASE}, border-radius ${durationMs}ms ${RAIL_CARD_EASE}, box-shadow ${durationMs}ms ${RAIL_CARD_EASE}`
      if (targetCollapsed) {
        main.style.margin = isRtl ? '8px 0 8px 8px' : '8px 8px 8px 0'
        main.style.borderRadius = '16px'
        main.style.boxShadow =
          'inset 0 0 0 1px var(--dsw-alias-border-l1), 0 10px 30px -20px rgba(15, 18, 25, 0.28)'
      } else {
        main.style.margin = '0px'
        main.style.borderRadius = '0px'
        main.style.boxShadow = 'inset 0 0 0 0 transparent, 0 0 0 0 transparent'
      }
    }

    if (collapsedRefVal.current !== targetCollapsed) {
      pendingCollapsedRef.current = targetCollapsed
      onSetCollapsed(targetCollapsed)
    }

    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      pendingCollapsedRef.current = null
      clearInlineStyles()
    }, durationMs + 24)
  }

  // Keep --rail-open-w synced smoothly with viewport width (256px on narrow
  // tablets 768–899px, 272px on wider tablets/desktops >= 900px).
  useEffect(() => {
    const syncWidth = () => {
      const w = computeExpandedRailWidth(window.innerWidth || document.documentElement.clientWidth || 1280)
      document.documentElement.style.setProperty('--rail-open-w', `${w}px`)
      if (railRef.current) {
        railRef.current.style.setProperty('--rail-open-w', `${w}px`)
      }
    }
    syncWidth()
    window.addEventListener('resize', syncWidth, { passive: true })
    return () => {
      window.removeEventListener('resize', syncWidth)
    }
  }, [])

  // Prevent touch scrolling / Android pull-to-refresh when dragging the seam handle.
  useEffect(() => {
    const seam = seamRef.current
    if (!seam) return
    const onTouchMove = (event: TouchEvent) => {
      if (event.cancelable) {
        event.preventDefault()
      }
    }
    seam.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => {
      seam.removeEventListener('touchmove', onTouchMove)
      clearSettleTimer()
      document.body.removeAttribute('data-rail-dragging')
    }
  }, [])

  const finishDrag = (pointerId: number, cancelled: boolean) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== pointerId) return
    dragRef.current = null
    if (seamRef.current?.hasPointerCapture(pointerId)) {
      try {
        seamRef.current.releasePointerCapture(pointerId)
      } catch {
        // Ignore if capture was already released by the browser.
      }
    }
    if (!drag.active) {
      return
    }
    suppressClickRef.current = true
    window.setTimeout(() => {
      suppressClickRef.current = false
    }, 320)

    if (cancelled) {
      settleTo(drag.startCollapsed, drag.currentWidth, drag.expandedW, drag.isRtl)
      return
    }
    const velocity = computeRailVelocity(drag.samples, performance.now())
    const progress = computeRailProgress(drag.currentWidth, SIDER_RAIL_W, drag.expandedW)
    const targetCollapsed = resolveRailRelease({
      progress,
      velocityPxPerMs: velocity,
      startCollapsed: drag.startCollapsed,
    })
    settleTo(targetCollapsed, drag.currentWidth, drag.expandedW, drag.isRtl)
  }

  return (
    <div
      ref={railRef}
      className={clsx(styles.siderRail, collapsed && styles.siderRailClosed)}
      style={{ '--rail-w': `${SIDER_RAIL_W}px` } as React.CSSProperties}
    >
      <div className={styles.siderRailClip}>
        {/* v3.8.1 — keep hidden rail non-focusable and excluded from screen readers. */}
        <div
          ref={innerRef}
          className={clsx(styles.siderRailInner, collapsed && styles.siderRailInnerClosed)}
          aria-hidden={collapsed}
          inert={collapsed}
        >
          <Sider />
        </div>
        <div
          ref={collapsedRef}
          className={clsx(styles.collapsedRail, collapsed && styles.collapsedRailOpen)}
          aria-hidden={!collapsed}
          inert={!collapsed}
        >
          <CollapsedSider />
        </div>
      </div>
      <span className={styles.railSeamLine} aria-hidden />
      <button
        ref={seamRef}
        type="button"
        className={styles.railSeamToggle}
        aria-label={t(collapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
        aria-expanded={!collapsed}
        title={t(collapsed ? 'expandSiderbarButton' : 'collapseSiderbarButton')}
        onPointerDown={(event) => {
          if (event.button !== 0 || !railRef.current) return
          clearSettleTimer()
          const expandedW = computeExpandedRailWidth(
            window.innerWidth || document.documentElement.clientWidth || 1280
          )
          const rect = railRef.current.getBoundingClientRect()
          const liveWidth = rect.width || (collapsedRefVal.current ? SIDER_RAIL_W : expandedW)
          dragRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: liveWidth,
            currentWidth: liveWidth,
            startCollapsed: collapsedRefVal.current,
            expandedW,
            isRtl: isDocumentRtl(),
            active: false,
            samples: [{ x: 0, t: performance.now() }],
          }
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            // Fallback gracefully on browsers without pointer capture support.
          }
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current
          if (!drag || drag.pointerId !== event.pointerId) return
          const dx = event.clientX - drag.startX
          if (!drag.active) {
            if (Math.abs(dx) <= RAIL_DRAG_SLOP_PX) {
              return
            }
            drag.active = true
            window.getSelection()?.removeAllRanges()
            railRef.current?.setAttribute('data-dragging', 'true')
            event.currentTarget.setAttribute('data-dragging', 'true')
            document.body.setAttribute('data-rail-dragging', 'true')
          }
          event.preventDefault()
          const nextWidth = computeDraggedRailWidth({
            clientX: event.clientX,
            startX: drag.startX,
            startWidth: drag.startWidth,
            isRtl: drag.isRtl,
            collapsedW: SIDER_RAIL_W,
            expandedW: drag.expandedW,
          })
          drag.currentWidth = nextWidth
          const expandDelta = drag.isRtl ? -dx : dx
          drag.samples.push({ x: expandDelta, t: performance.now() })
          if (drag.samples.length > 8) {
            drag.samples.shift()
          }
          applyFrame(nextWidth, drag.expandedW, drag.isRtl)
        }}
        onPointerUp={(event) => finishDrag(event.pointerId, false)}
        onPointerCancel={(event) => finishDrag(event.pointerId, true)}
        onLostPointerCapture={(event) => finishDrag(event.pointerId, false)}
        onClick={(event) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            event.preventDefault()
            event.stopPropagation()
            return
          }
          event.currentTarget.blur()
          const expandedW = computeExpandedRailWidth(
            window.innerWidth || document.documentElement.clientWidth || 1280
          )
          const liveWidth =
            railRef.current?.getBoundingClientRect().width ||
            (collapsedRefVal.current ? SIDER_RAIL_W : expandedW)
          settleTo(!collapsedRefVal.current, liveWidth, expandedW, isDocumentRtl())
          void onToggle
        }}
        onKeyDown={(event) => {
          const isRtl = isDocumentRtl()
          const collapseKey = isRtl ? 'ArrowRight' : 'ArrowLeft'
          const expandKey = isRtl ? 'ArrowLeft' : 'ArrowRight'
          const expandedW = computeExpandedRailWidth(
            window.innerWidth || document.documentElement.clientWidth || 1280
          )
          const liveWidth =
            railRef.current?.getBoundingClientRect().width ||
            (collapsedRefVal.current ? SIDER_RAIL_W : expandedW)
          if (event.key === collapseKey && !collapsedRefVal.current) {
            event.preventDefault()
            settleTo(true, liveWidth, expandedW, isRtl)
          } else if (event.key === expandKey && collapsedRefVal.current) {
            event.preventDefault()
            settleTo(false, liveWidth, expandedW, isRtl)
          }
        }}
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
  const mainRef = useRef<HTMLElement | null>(null)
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
            mainRef={mainRef}
            onToggle={() => setSiderCollapsed(!siderCollapsed)}
            onSetCollapsed={(next) => setSiderCollapsed(next)}
          />
        )}
        {}
        <main ref={mainRef} className={clsx(styles.main, siderCollapsed && styles.mainCard)}>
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
