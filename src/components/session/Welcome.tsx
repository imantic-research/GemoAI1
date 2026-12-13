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
import { useSettings } from '../../services/settings.js'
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

export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const user = useAuth((state) => state.user)
  const authStatus = useAuth((state) => state.status)
  const localName = useSettings((state) => state.displayName)
  // v2.5 — التحية تقرأ الاسم من الحساب أولاً ثم من الملف المحلي، ولا تعرض
  // تحية «زائر» أثناء تحميل الجلسة. حساب مسجّل بلا اسم = «Welcome back».
  const name = user?.displayName?.trim() || localName?.trim() || ''
  const heading =
    authStatus === 'loading'
      ? ' '
      : name
        ? t('greetingWithName', { greeting: t(greetingForTime()), name: name.split(/\s+/)[0] })
        : user
          ? t('welcomeMessageChat250808')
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
        {/* v0.8.2 — «خلي هذه فقط»: تميمة واحدة بقبعة الساحر دائماً، بلا
            نسخة نهار/ليل، وبلا أي تأثير. */}
        <div className={clsx(styles.mascot, styles.enterMascot)}>
          <GemoMascot />
        </div>
        {/* v2.6 — فكرة المرجع الذي أرسله المستخدم (الإطار الأحمر): خط يد مرسوم
            تحت التحية نفسها. هنا يُرسم مرة واحدة مع الدخول، دافئ وخافت، وليس
            زخرفة ثابتة تزاحم النص. */}
        <div className={clsx(styles.titleBlock, styles.enterTitle)}>
          <h1 className={styles.title}>{heading}</h1>
          {heading.trim() ? (
            <svg className={styles.flourish} viewBox="0 0 148 14" fill="none" aria-hidden>
              <path
                className={styles.flourishLine}
                d="M3 9.2C28 4.6 64 3.1 96 4.4c17 .7 33 2 49 4.2"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                className={styles.flourishTail}
                d="M92 11.6c14 .4 27 1.1 37 2"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          ) : null}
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
