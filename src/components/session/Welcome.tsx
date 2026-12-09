import clsx from 'clsx'
import { useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { Globe, Presentation, Telescope, Clapperboard, ImagePlus } from 'lucide-react'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MobileHeader } from './MobileHeader.js'
import { ModelSelectorTop } from './ModelSelectorTop.js'
import { useAuth } from '../../services/auth/store.js'
import { openPage } from '../../services/nav.js'
import type { TranslationKey } from '../../i18n/index.js'
import styles from './Welcome.module.css'

const GEMO_MASCOT = new URL('../../assets/brand/gemo-mascot.png', import.meta.url).href
const GEMO_MASCOT_ANIMATED = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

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

/** P1.13 — تحية حسب حالة الحساب والوقت: داخل الحساب → «صباح الخير يا فلان»،
 *  داخل بلا اسم → «مساء الخير!»، خارج الحساب → «مرحباً بك في Gemo AI» */
const greetingForTime = (): TranslationKey => {
  const hour = new Date().getHours()
  if (hour < 12) {
    return 'greetingMorning'
  }
  if (hour < 18) {
    return 'greetingAfternoon'
  }
  return 'greetingEvening'
}

export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const user = useAuth((state) => state.user)
  // Gemo mascot identity: default static cutout; click toggles the real animated loop.
  const [mascotAlive, setMascotAlive] = useState(false)
  const heading = user
    ? user.displayName?.trim()
      ? t('greetingWithName', {
          greeting: t(greetingForTime()),
          name: user.displayName.trim().split(/\s+/)[0],
        })
      : t(greetingForTime())
    : t('welcomeTitleGemo')
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      {}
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
        {}
        {/* Gemo mascot identity (v0.6.1 second pass): default = static cutout in the center;
            «إذا ضغط علي ايقونه gemo شخصيه تلك يصير يتحرك» — clicking wakes it up into the
            real animation loop (transparent animated WebP), clicking again puts it back. */}
        <div className={clsx(styles.mascot, styles.enterMascot)}>
          <button
            type="button"
            className={clsx(styles.mascotToggle, mascotAlive && styles.mascotAlive)}
            aria-pressed={mascotAlive}
            aria-label={t('mascotAnimate')}
            title={t('mascotAnimate')}
            onClick={() => setMascotAlive((alive) => !alive)}
          >
            <span className={styles.greetingIcon}>
              {mascotAlive ? (
                <img className={styles.mascotAnimated} src={GEMO_MASCOT_ANIMATED} alt="" draggable={false} />
              ) : (
                <img className={styles.mascotStatic} src={GEMO_MASCOT} alt="" draggable={false} />
              )}
              <span className={clsx(styles.greetingSparkle, mascotAlive && styles.sparkleHidden)}>
                <svg viewBox="0 0 14 14">
                  <path
                    d="M7 .8l1.34 3.02L11.4 5.2 8.34 6.6 7 9.6 5.66 6.6 2.6 5.2l3.06-1.38z"
                    fill="currentColor"
                  />
                </svg>
              </span>
            </span>
          </button>
        </div>
        {}
        <h1 className={clsx(styles.title, styles.enterTitle)}>{heading}</h1>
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

        {/* v0.7.0 (P0.7) — روابط المساعدة/الشروط/الخصوصية من شاشة الترحيب */}
        <div className={styles.footer}>
          <button type="button" className={styles.footerLink} onClick={() => openPage('help')}>
            {t('welcomeFooterHelp')}
          </button>
          <span className={styles.footerDot} aria-hidden>·</span>
          <button type="button" className={styles.footerLink} onClick={() => openPage('terms')}>
            {t('welcomeFooterTerms')}
          </button>
          <span className={styles.footerDot} aria-hidden>·</span>
          <button type="button" className={styles.footerLink} onClick={() => openPage('privacy')}>
            {t('welcomeFooterPrivacy')}
          </button>
        </div>
      </div>
    </div>
  )
}
