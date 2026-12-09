import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import type { AgentPhase } from '../../services/agent/types.js'
import { MASCOT_STATUS_PHRASE, type MascotStatusId } from './mascotStatusText.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * الجولة 10 — نظام حالات التميمة: يقرأ طور الوكيل الحقيقي من useAgentRuntime
 * (planning / working / streaming / waiting) ويصيغه بسطر روماني واحد + إيموجي.
 *
 * الجولة 11 (تدقيق دقة): الانتقال بين الحالات crossfade حقيقي، والتفكيك لا
 * يحدث قبل انتهاء أنيميشن الخروج (210ms).
 *
 * الجولة 12 (إعادة تصميم من الجذور — «مثل انت عندك حديث»): كبسولة مدمجة متوسطة
 * فوق صندوق الإرسال بخامة الصندوق نفسها، التميمة بجانب النص (لا في الزاوية
 * البعيدة) ورأسها يطل من خلف الحافة العلوية، وعرض السطر مثبّت على أوسع عبارة
 * عبر حشوة قياس مخفية فلا يقفز العرض عند تبديل الحالات.
 *
 * الجولة 13 (دقة المقاسات — «مقاساتها ماهي دقيق و متكمال الإمتداد… صلح بل
 * امامه»): التاج بنصف قطر نصف الارتفاع بالضبط، وأكتاف اللفص اكتملت بقوسين
 * مقعّرين، والتميمة صارت أمام اللفص ظاهرة كاملة.
 *
 * الجولة 14 (الامتداد الكامل — «يا عم مدده… مش فقط تحطه في وسط… نزل فيه شوي…
 * مدد فيه يعني مثل لي انت عندك»): اللسان لم يبقَ كبسولة ضيقة تتوسط — صار
 * **شريط الحالة بعرض الصندوق كامل**، رأس الصدفة نفسها: زواياه العلوية 24px
 * = زوايا الصندوق، أطرافه = أطراف الصندوق (لا أكتاف عائمة ولا قوسان مقعّران —
 * أُزيلا مع عدم الحاجة)، الارتفاع نزل إلى 30px (هاتف 28px) والتميمة إلى 46px
 * (هاتف 42px)، التميمة عند الطرف البادئ للصندوق نفسه أمام الشريط، والنص
 * يتوسط الشريط بعرضه الكامل.
 */
type MascotStatus = { id: MascotStatusId; key: TranslationKey; emoji: string }

const STATUS_BY_PHASE: Record<'planning' | 'working' | 'streaming' | 'waiting', MascotStatus> = {
  planning: { id: 'analysing', key: 'mascotStatusAnalysing', emoji: '🫧' },
  working: { id: 'creating', key: 'mascotStatusCreating', emoji: '🪄' },
  streaming: { id: 'typing', key: 'mascotStatusTyping', emoji: '💬' },
  waiting: { id: 'waiting', key: 'mascotStatusWaiting', emoji: '🫶' },
}

/* كل الحالات الأربع بالترتيب — تُستخدم لحشوة القياس المخفية التي تثبّت عرض
   السطر على أوسع عبارة (بلا قفز عرض عند تبديل الحالة) */
const ALL_STATUSES: readonly MascotStatus[] = Object.values(STATUS_BY_PHASE)

const statusOfPhase = (phase: AgentPhase | undefined): MascotStatus => {
  if (phase === 'planning' || phase === 'working' || phase === 'waiting') {
    return STATUS_BY_PHASE[phase]
  }
  // كتابة الرد = الحالة الافتراضية أثناء البث (وضع المحادثة الصافي بلا طور وكيل).
  // الأطوار النهائية (done/blocked/idle) لا تُعرض أبدًا كحالة كاذبة — البث نفسه
  // هو ما يُبقي اللسان ظاهرًا، ويتوقف معه فورًا.
  return STATUS_BY_PHASE.streaming
}

/* مدة أنيميشن الخروج بالضبط (مواصفة المستخدم) — التفكيك بعده بإطار واحد
   إضافي حتى يكتمل الانتقال بصريًا قبل إزالة العنصر من الـ DOM. */
const EXIT_MS = 210
const UNMOUNT_MS = EXIT_MS + 20
/* مدة تبادل السطر (crossfade) + مدة النطّة الصغيرة للتميمة عند التغيير */
const LABEL_SWAP_MS = 190
const NUDGE_MS = 420

export const GemoComposerMascot = ({ active, phase }: { active: boolean; phase?: AgentPhase }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const [mounted, setMounted] = useState(active)
  const [closing, setClosing] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const next = statusOfPhase(phase)
  const [shown, setShown] = useState<MascotStatus>(next)
  const [previous, setPrevious] = useState<MascotStatus | null>(null)
  const [nudging, setNudging] = useState(false)

  // انتقالات ظهور/اختفاء حقيقية — لا قصّ مفاجئ:
  // الظهور = pop-in، والاختفاء = fade + انزلال للأسفل ثم تفكيك فعلي بعد الخروج.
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
    }, UNMOUNT_MS)
  }, [active, mounted])

  // crossfade بين السطور: القديم يذوب في مكانه والجديد يظهر فوقه —
  // بلا تغيير في أبعاد اللسان ولا قفزة تخطيط.
  useEffect(() => {
    if (shown.id === next.id) {
      return
    }
    setPrevious(shown)
    setShown(next)
    setNudging(true)
    if (swapTimer.current) {
      clearTimeout(swapTimer.current)
    }
    swapTimer.current = setTimeout(() => {
      swapTimer.current = null
      setPrevious(null)
    }, LABEL_SWAP_MS)
    if (nudgeTimer.current) {
      clearTimeout(nudgeTimer.current)
    }
    nudgeTimer.current = setTimeout(() => {
      nudgeTimer.current = null
      setNudging(false)
    }, NUDGE_MS)
  }, [next, shown])

  useEffect(
    () => () => {
      for (const timer of [hideTimer, swapTimer, nudgeTimer]) {
        if (timer.current) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }
    },
    []
  )

  if (!mounted) {
    return null
  }

  // الصينية تبقى على مفاتيح i18n الخاصة بها، وبقية اللغات تستخدم العبارات
  // الأربع المعتمدة حرفيًا (مواصفة المنتج) من mascotStatusText.ts.
  const phraseOf = (status: MascotStatus) =>
    locale === 'zh-CN' ? t(status.key) : MASCOT_STATUS_PHRASE[status.id]

  const renderStatus = (status: MascotStatus) => (
    <>
      <b className={styles.name}>Gemo</b>
      <span className={styles.rest}>{phraseOf(status)}</span>
      <span className={styles.emoji}>{status.emoji}</span>
    </>
  )

  return (
    <div className={clsx(styles.tab, closing ? styles.closing : styles.enter)} aria-hidden>
      <div className={styles.capsule}>
        {/* الجولة 14 — الشريط بعرض الصندوق كامل: لا أكتاف ولا قوسان مقعّران
            (أزيلت فلترة الجولة 13) — أطراف الشريط هي أطراف الصندوق نفسها */}
        <span className={styles.mascotWrap}>
          <img
            src={GEMO_MASCOT_ANIMATED_URL}
            alt=""
            className={clsx(styles.mascot, nudging && styles.mascotNudge)}
            draggable={false}
          />
        </span>
        <span className={styles.labelWrap}>
          {/* حشوة القياس: الصفحات الأربع مخفية — أوسعها يثبّت عرض السطر فلا
              يقفز عرض الكبسولة عند تبديل الحالة (crossfade يبقى في مكانه) */}
          <span className={styles.sizer}>
            {ALL_STATUSES.map((status) => (
              <span key={status.id} className={styles.sizerRow}>
                {renderStatus(status)}
              </span>
            ))}
          </span>
          {previous ? (
            <span className={clsx(styles.label, styles.labelPrev)}>{renderStatus(previous)}</span>
          ) : null}
          <span key={shown.id} className={clsx(styles.label, styles.labelSwap)}>
            {renderStatus(shown)}
          </span>
        </span>
      </div>
    </div>
  )
}
