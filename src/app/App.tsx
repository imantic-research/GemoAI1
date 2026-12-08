import clsx from 'clsx'
import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { useSettings } from '../services/settings.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import {
  bindChatPersistence,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store/index.js'
import { SearchPanel } from '../components/search/SearchPanel.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { ArtifactsPanel } from '../components/artifacts/ArtifactsPanel.js'
import { WebProjectPanel } from '../components/artifacts/WebProjectPanel.js'
import { closeArtifacts } from '../components/artifacts/artifactsPanelState.js'
import { SessionView } from '../components/session/SessionView.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { Welcome } from '../components/session/Welcome.js'
import { AlphaWelcome } from '../components/session/AlphaWelcome.js'
import { usePageNav } from '../services/nav.js'
import { PluginCenter } from '../components/plugins/PluginCenter.js'
import { SkillDetailPage } from '../components/plugins/SkillDetailPage.js'
import { SignInCard } from '../components/auth/SignInCard.js'
import { SettingsPage } from '../components/settings/SettingsDialog.js'
import { NotificationCenter } from '../components/notifications/NotificationCenter.js'
import { FilePreviewModal } from '../components/files/FilePreview.js'
import { FilesPanel } from '../components/files/FilesPanel.js'
import { closeFilesPanel } from '../components/files/filesPanelState.js'
import { TerminalPanel } from '../components/terminal/TerminalPanel.js'
import { closeTerminalPanel } from '../components/terminal/terminalPanelState.js'
import { refreshCloudWorkspaceStatus } from '../services/agent/cloudWorkspace.js'
import { CommandPalette } from '../components/palette/CommandPalette.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { onUploadNotice } from '../services/attachments.js'
import { Button } from '../components/base/Button.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import styles from './App.module.css'

const SIDER_RAIL_W = 66

const AnimatedSiderRail = ({ collapsed }: { collapsed: boolean }) => {
  return (
    <div
      className={clsx(styles.siderRail, collapsed && styles.siderRailClosed)}
      style={{ '--rail-w': `${SIDER_RAIL_W}px` } as React.CSSProperties}
    >
      <div
        className={clsx(styles.siderRailInner, collapsed && styles.siderRailInnerClosed)}
        aria-hidden={collapsed}
      >
        <Sider />
      </div>
      <div
        className={clsx(styles.collapsedRail, collapsed && styles.collapsedRailOpen)}
        aria-hidden={!collapsed}
      >
        <CollapsedSider />
      </div>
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
  const backgroundStyle = useSettings((state) => state.backgroundStyle)
  const page = usePageNav((state) => state.page)
  const detailSkillId = usePageNav((state) => state.detailSkillId)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  useEffect(closeSearchPanel, [activeId])
  useEffect(closeArtifacts, [activeId])
  useEffect(closeFilesPanel, [activeId])
  useEffect(closeTerminalPanel, [activeId])
  useEffect(stopReadAloud, [activeId])
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
  }, [])

  // Probe the cloud workspace once at startup so the agent knows whether the
  // Archil-backed execution tools and the terminal are available.
  useEffect(() => {
    void refreshCloudWorkspaceStatus()
  }, [])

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
          <AnimatedSiderRail collapsed={siderCollapsed} />
        )}
        {}
        <main className={clsx(styles.main, siderCollapsed && styles.mainCard)}>
          {}
          <div className={styles.bgCanvas} aria-hidden>
            <span
              className={clsx(styles.bgLayer, styles.bgLayerGradient, backgroundStyle === 'gradient' && styles.bgLayerOn)}
            />
            <span
              className={clsx(styles.bgLayer, styles.bgLayerGlow, backgroundStyle === 'glow' && styles.bgLayerOn)}
            />
            <span
              className={clsx(
                styles.bgLayer,
                styles.bgLayerWave,
                styles.bgLayerWaveA,
                backgroundStyle !== 'solid' && styles.bgLayerOn
              )}
            />
            <span
              className={clsx(
                styles.bgLayer,
                styles.bgLayerWave,
                styles.bgLayerWaveB,
                backgroundStyle !== 'solid' && styles.bgLayerOn
              )}
            />
          </div>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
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
            ) : session ? (
              <SessionView session={session} streaming={streaming} />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <SearchPanel />
        <ArtifactsPanel />
        {}
        <WebProjectPanel />
        {}
        <FilesPanel />
        {}
        <TerminalPanel />
      </div>
      {}
      {}
      <FilePreviewModal />
      <NotificationCenter />
      <CommandPalette />
      {}
      <AlphaWelcome />
      {}
      <SignInCard />
      <Toast />
    </>
  )
}
