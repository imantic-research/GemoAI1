import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import type { AgentPhase } from '../../services/agent/types.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * الجولة 10 — نظام حالات التميمة (أمر «ضيف مربوطه بي نظام مش فقط Gemo typing …
 * اسامي سهل قراء مثل Gemo Creating or Gemo Analysing and Gemo 💬»):
 * اللسان يقرأ طور الوكيل الحقيقي من useAgentRuntime ويصيغه بسطر روماني واحد
 * سهل القراءة + إيموجي حديثة مكان النقاط الثلاث القديمة.
 */
type MascotStatus = { key: TranslationKey; emoji: string }

const STATUS_BY_PHASE: Record<'planning' | 'working' | 'streaming' | 'waiting', MascotStatus> = {
  planning: { key: 'mascotStatusAnalysing', emoji: '🫧' },
  working: { key: 'mascotStatusCreating', emoji: '🪄' },
  streaming: { key: 'mascotStatusTyping', emoji: '💬' },
  waiting: { key: 'mascotStatusWaiting', emoji: '🫶' },
}

const statusOfPhase = (phase: AgentPhase | undefined): MascotStatus => {
  if (phase === 'planning' || phase === 'working' || phase === 'waiting') {
    return STATUS_BY_PHASE[phase]
  }
  // كتابة الرد = الحالة الافتراضية أثناء البث (وضع المحادثة الصافي بلا طور وكيل)
  return STATUS_BY_PHASE.streaming
}

const EXIT_MS = 210

export const GemoComposerMascot = ({ active, phase }: { active: boolean; phase?: AgentPhase }) => {
  const t = useTranslate()
  const [mounted, setMounted] = useState(active)
  const [closing, setClosing] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // انتقالات ظهور/اختفاء حقيقية (أمر «ترنسلسسيون تضهر و ترجع») — لا قصّ مفاجئ:
  // الظهور = pop-in، والاختفاء = fade + انزلال للأسفل ثم تفكيك فعلي بعد EXIT_MS.
  useEffect(() => {
    if (active) {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current)
        hideTimer.current = null
      }
      setClosing(false)
      setMounted(true)
      return
    }
    if (!mounted) {
      return
    }
    setClosing(true)
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null
      setMounted(false)
      setClosing(false)
    }, EXIT_MS)
  }, [active, mounted])

  useEffect(
    () => () => {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current)
        hideTimer.current = null
      }
    },
    []
  )

  if (!mounted) {
    return null
  }
  const status = statusOfPhase(phase)
  return (
    <div className={clsx(styles.tab, closing && styles.closing)} aria-hidden>
      <img
        src={GEMO_MASCOT_ANIMATED_URL}
        alt=""
        className={clsx(styles.mascot, !closing && styles.popIn)}
        draggable={false}
      />
      <span className={clsx(styles.label, !closing && styles.popIn)}>
        <b className={styles.name}>Gemo</b>
        <span className={styles.rest}>{t(status.key)}</span>
        <span className={clsx(styles.emoji, !closing && styles.emojiLive)}>{status.emoji}</span>
      </span>
    </div>
  )
}
