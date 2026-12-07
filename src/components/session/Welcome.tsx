import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
// v1.43.0（用户命令）：起始卡片图标一律取自 lucide-react 图标库 ——
// 绝不手绘/自造 SVG（与 Skills 页同一铁律）。
import { Globe, Presentation, Telescope, Clapperboard, ImagePlus } from 'lucide-react'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import { ModelSelectorTop } from './ModelSelectorTop.js'
import styles from './Welcome.module.css'

/**
 * 新对话页（v1.43.0 从根重建 —— 用户命令：واجهة الترحيب مثل المرجع Manus + عنوان
 * «Welcome to Gemo» + أنيميشن دخول محسّن）：
 * - 桌面端：左上角模型选择器（与 SessionView 头部同一枚）+ 居中大标题
 *   「Welcome to Gemo」+ 一行能力卡片（图标库直取）+ Manus 同构发送框；
 * - 卡片点击即填入新会话草稿（与旧起始提示词同一通道 setDraftText —— 管线不变，
 *   只换展示层，绝不破坏发送链路）；
 * - 入场动画：标题 → 卡片 → 输入框三段错峰（stagger 70ms）淡入上升，
 *   卡片 hover 轻浮起；motion-off / motion-reduced 全部停帧。
 */

const CLOUD_ORANGE = new URL('../../assets/brand/cloud-orange.png', import.meta.url).href
const CLOUD_BLUE = new URL('../../assets/brand/cloud-blue.png', import.meta.url).href

/** 能力卡片：图标来自 lucide-react；提示词与 Gemo 现有能力（网站/幻灯/研究/图像/视频）一一对应 */
const WELCOME_CARDS = [
  {
    id: 'website',
    Icon: Globe,
    tone: '#3b82f6',
    nameKey: 'welcomeCardWebsite' as const,
    draft: 'Build me a modern, responsive landing page website with clean design.',
  },
  {
    id: 'slides',
    Icon: Presentation,
    tone: '#ef4444',
    nameKey: 'welcomeCardSlides' as const,
    draft: 'Create a slide deck introducing my project.',
  },
  {
    id: 'research',
    Icon: Telescope,
    tone: '#22c55e',
    nameKey: 'welcomeCardResearch' as const,
    draft: 'Research this topic deeply and give me a sourced summary: ',
  },
  {
    id: 'image',
    Icon: ImagePlus,
    tone: '#a855f7',
    nameKey: 'welcomeCardImage' as const,
    draft: 'Generate an image of ',
  },
  {
    id: 'video',
    Icon: Clapperboard,
    tone: '#f59e0b',
    nameKey: 'welcomeCardVideo' as const,
    draft: 'Write a short video script about ',
  },
] as const

export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      {/* v1.43.0：模型选择器随用户命令迁到头部对侧（inline-start，紧邻侧栏）——
          与 SessionView 头部同一枚；移动端头部空间留给 MobileHeader */}
      {!isMobile ? (
        <div
          style={{
            position: 'absolute',
            top: 14,
            insetInlineStart: 16,
            zIndex: 30,
          }}
        >
          <ModelSelectorTop />
        </div>
      ) : null}
      <div className={clsx(styles.welcome, 'motion-page')}>
        {/* 云朵吉祥物保留（Gemo 品牌身份）—— 收进标题上方，悬浮呼吸不变 */}
        <div className={clsx(styles.mascot, styles.enterMascot)} aria-hidden>
          <span className={styles.greetingIcon}>
            <img className={styles.iconLight} src={CLOUD_ORANGE} alt="" draggable={false} />
            <img className={styles.iconDark} src={CLOUD_BLUE} alt="" draggable={false} />
            <span className={styles.greetingSparkle}>
              <svg viewBox="0 0 14 14">
                <path
                  d="M7 .8l1.34 3.02L11.4 5.2 8.34 6.6 7 9.6 5.66 6.6 2.6 5.2l3.06-1.38z"
                  fill="currentColor"
                />
              </svg>
            </span>
          </span>
        </div>
        {/* v1.43.0：标题文案按用户命令改为 «Welcome to Gemo» */}
        <h1 className={clsx(styles.title, styles.enterTitle)}>{t('welcomeTitleGemo')}</h1>
        <div className={clsx(styles.cards, styles.enterCards)} role="list">
          {WELCOME_CARDS.map(({ id, Icon, tone, nameKey, draft }) => (
            <button
              key={id}
              type="button"
              role="listitem"
              className={styles.card}
              onClick={() => {
                setDraftText(null, draft)
                document.querySelector<HTMLTextAreaElement>('[data-chat-input]')?.focus()
              }}
            >
              <span className={styles.cardIcon} style={{ color: tone }}>
                <Icon aria-hidden />
              </span>
              <span className={styles.cardName}>{t(nameKey)}</span>
            </button>
          ))}
        </div>
        <div className={clsx(styles.composer, styles.enterComposer)}>
          <ChatInput sessionId={null} />
          {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
        </div>
      </div>
    </div>
  )
}
