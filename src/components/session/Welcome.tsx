import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { Globe, Presentation, Telescope, Clapperboard, ImagePlus } from '../base/lucideMood.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { DottedBackground } from './DottedBackground.js'
import { GemoMascot } from './GemoMascot.js'
import { MobileHeader } from './MobileHeader.js'
import { ModelSelectorTop } from './ModelSelectorTop.js'
import { useAuth } from '../../services/auth/store.js'
import type { TranslationKey } from '../../i18n/index.js'
import styles from './Welcome.module.css'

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

/** v0.8.0 — الليل = 18:00 حتى 06:00: التميمة تلبس قبعة الساحر. */
const isNightHour = (): boolean => {
  const hour = new Date().getHours()
  return hour >= 18 || hour < 6
}

export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const user = useAuth((state) => state.user)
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
      {/* v0.8.0 — خلفية منقطة تعمل فقط في Beta mood UI، خلف المحتوى */}
      <DottedBackground />
      {isMobile ? <MobileHeader /> : null}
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
        {/* v0.8.0 — تميمة Gemo: رسم خطي واحد، نهاراً بلا قبعة وليلاً بقبعة
            الساحر. بلا أي تأثير (لا طفو، لا وميض، لا تبديل عند الضغط). */}
        <div className={clsx(styles.mascot, styles.enterMascot)}>
          <GemoMascot night={isNightHour()} />
        </div>
        <div className={clsx(styles.titleBlock, styles.enterTitle)}>
          <h1 className={styles.title}>{heading}</h1>
          {/* علامة صغيرة مرسومة بنفس وجه Gemo تحت الاسم — زخرفة هادئة */}
          <span className={styles.titleMark} aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round">
              <path d="M12 3.6c4.9 0 8.4 3.3 8.4 7.9s-3.5 8-8.4 8c-3.2 0-6-1.7-7.4-4.4" />
              <path d="M9 10.2v2" />
              <path d="M15 10.2v2" />
              <circle cx="12" cy="15" r="2.2" />
              <path d="M14.2 15c0 2.2-1 3.8-2.4 5" />
            </svg>
          </span>
        </div>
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
        </div>

        {/* v0.7.1 (user: «Help/Terms/Privacy — زيلهم من تبع الشات») — روابط
            المساعدة/الشروط/الخصوصية خرجت من شاشة الشات كلياً؛ تبقى في قائمة
            الحساب (Help) وصفحة Data في الإعدادات، ومحلّها هنا صار نظيفاً. */}
      </div>
    </div>
  )
}
