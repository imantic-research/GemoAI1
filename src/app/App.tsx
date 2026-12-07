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
// v1.40.0：MyGemo 页面与导航已整体移除（用户命令）—— 不再引入
import { SignInCard } from '../components/auth/SignInCard.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { NotificationCenter } from '../components/notifications/NotificationCenter.js'
import { FilePreviewModal } from '../components/files/FilePreview.js'
import { FilesPanel } from '../components/files/FilesPanel.js'
import { closeFilesPanel } from '../components/files/filesPanelState.js'
// v1.48.7：搜索结果唯一面板 = Qwen 风格 SearchPanel —— 旧 ResearchPanel 已退役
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

/**
 * 桌面侧栏收起/展开动画（v1.22.5 用户规格 «يتسكر مثل الصورة»）：
 * 旧实现收起 = 宽度 261→0 + 内容上浮现两枚悬浮胶囊。现在收起后是一条真实的
 * 图标轨（66px，CollapsedSider）：宽度 261↔66 平滑过渡（0.32s cubic-bezier，
 * Motion System Sidebar 档），展开内容淡出左移，图标轨延迟淡入 —— 一次连续的
 * 变形，不是「消失再出现」。body.motion-off 全局兜底自动退化为瞬切，可达性不变。
 */
const SIDER_RAIL_W = 66

const AnimatedSiderRail = ({ collapsed }: { collapsed: boolean }) => {
  // v1.22.5：纯 CSS 过渡 —— 图标轨常挂（opacity/pointer-events 切换）；
  // 首帧即是收起态时 CSS 不播过渡（元素以终态创建），无闪烁。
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
  // 移动端侧边栏以独立抽屉管理开合状态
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
  // v1.48.1 Background style：画布背景层（Settings → Appearance）
  // v1.48.2（用户命令 «صلح تبع Background صلح و تصير انميشين يعني و صلح طريقه
  // عرض تبع انواع Background في شات بي دقه»）：叠加层从整个 frame（连侧栏一起被
  // 洗色的旧画法）移进聊天画布本体 —— 侧栏保持主题原色不再被罩住，渐变/光晕
  // 在会话里真正可见；两层 span 通过 opacity 交叉淡入淡出 —— 切换即动画。
  const backgroundStyle = useSettings((state) => state.backgroundStyle)
  // v9.0 页面导航：chat（统一会话空间）/ plugins / my-gemo（v1.6.0：3D 并入 @3d）
  const page = usePageNav((state) => state.page)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  // 文件数、存储空间达到上限时，附件上只显示「上传失败」，原因用 toast 说明
  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 搜索结果与 Artifacts 面板只属于当前会话
  useEffect(closeSearchPanel, [activeId])
  useEffect(closeArtifacts, [activeId])
  // v1.0.3：Files 面板同样只属于当前会话
  useEffect(closeFilesPanel, [activeId])
  // 切换会话时停止朗读
  useEffect(stopReadAloud, [activeId])
  // 移动端选中会话、切换布局后收起抽屉
  useEffect(closeMobileSider, [activeId, isMobile])

  useEffect(() => {
    void initChat()
    // v1.0.5：首次打开不再自动弹出设置弹窗（用户反馈「一进站点就弹设置」）——
    // API Key 的引导保留在真正需要它的动作上：发送 / 上传 / 语音时 ensureApiKey
    // 自然打开「服务商」分组，首次体验直达干净的欢迎页。
  }, [])

  return (
    <>
      {/* v1.48.2：frame 只保留主题纯色底 —— 背景叠层移到 main 内的画布层（见下） */}
      <div
        ref={frameRef}
        className={styles.frame}
      >
        {isMobile ? (
          <MobileSider />
        ) : (
          <AnimatedSiderRail collapsed={siderCollapsed} />
        )}
        {/* v1.22.5：收起时主区变成圆角浮动卡片（参考图的「曲线」）——
            与图标轨之间留出空隙，四周内缩，卡片边缘由细环 + 柔影定义 */}
        <main className={clsx(styles.main, siderCollapsed && styles.mainCard)}>
          {/* v1.48.2 Background：聊天画布叠层 —— gradient / glow 两层独立 span，
              激活的那层 opacity→1（0.6s 交叉淡入淡出 = 切换动画本体），solid
              两层全灭 = 主题纯色；pointer-events:none 不吃任何点击。
              v1.48.7：两条波浪层（bgWaveA/B 反相涌动）在 gradient / glow 任一
              非纯色模式下都可见 —— 用户命令 «مافي انميشين تموج … ضيف»。 */}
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
            ) : session ? (
              // v1.43.0: siderCollapsed prop 已随「选择器移至头部左缘」移除 ——
              // 标题不再需要让位逻辑（旧 withCollapsedSider 类退役，CSS 保留兼容）
              <SessionView session={session} streaming={streaming} />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <SearchPanel />
        <ArtifactsPanel />
        {/* v9.7.2 Live Project：多文件 Web 项目的实时预览（文件树 + 沙盒 + console 桥 + 设备视口） */}
        <WebProjectPanel />
        {/* v1.0.3 Files：会话级文件实时追踪面板（新文件/修改/删除 · 点击看代码 · 兄弟文件同预览） */}
        <FilesPanel />
      </div>
      <SettingsDialog />
      {/* v9.7.0 File Preview：任意文件卡的「眼睛」预览（真实内容 · 安全渲染） */}
      <FilePreviewModal />
      <NotificationCenter />
      <CommandPalette />
      {/* v1.0.1：首次打开的 Alpha 欢迎卡（每台设备一次，英文，含正义女神头图） */}
      <AlphaWelcome />
      {/* v1.40.0：登录卡（Google / Apple / 邮箱）—— 未登录槽位与 ensureSignedIn 共用 */}
      <SignInCard />
      <Toast />
    </>
  )
}
