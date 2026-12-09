import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import type { AgentPhase } from '../../services/tools/types.js'
import { MASCOT_STATUS_PHRASE, type MascotStatusId } from './mascotStatusText.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * الجولة 16 — إعادة بناء من الجذر: كل العناصر في التدفق الطبيعي للواجهة
 * (لا عنصر عائم إطلاقاً) بترتيب بصري واحد:
 *
 * • المكوّن يعيد جذر .flow واحداً (flex عمودي) يوضع كأول ابن في مضيف المرسل
 *   قبل الصندوق: صف التميمة (40px) ثم اللسان (40px). ارتفاع التجمّعة الحقيقي
 *   80px محجوز في التخطيط — لا يغطي «Generating response» ولا أي محتوى آخر،
 *   ودفع المحادثة عند ظهوره/اختفائه حقيقي لا وهمي.
 * • اللسان .tab: هامش 16px من كل طرف (هاتف 12px)، ارتفاع 40px، زوايا علوية
 *   20px، بلا حد سفلي — يلتصق بحافة الصندوق العلوية تماماً (margin-bottom: 0)
 *   وحد الصندوق 1px هو خط الالتقاء: نفس الهوية البصرية «خلف الصندوق»
 *   بلا أي تموضع مطلق ولا z-index ولا ظلال.
 * • التميمة .mascot داخل صفها في التدفق: واقفة على الحافة العلوية لللسان
 *   (أسفل الصف = أعلى اللسان)، 20px من طرفه البادئ، 34×40px.
 * • النص «Gemo is typing 💬» يتوسط اللسان أفقياً ورأسياً (40px)، حجم 15px،
 *   وعرض السطر مثبت عبر الحشوة المخفية بلا قفز.
 * • الظهور: translateY(24px)→0 + opacity 0→1 خلال 250ms ease-out على الجذر؛
 *   الاختفاء عكسه ثم التفكيك. المسافة إلى المرسل مضبوطة بالضبط: 0px (التصاق).
 *
 * الحالات: تقرأ طور الوكيل الحقيقي (planning/working/streaming/waiting) —
 * الأطوار النهائية لا تُعرض كحالة كاذبة؛ البث نفسه يُبقي اللسان ظاهراً.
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

/* مدة أنيميشن الظهور/الاختفاء بالضبط (مواصفة المستخدم: 250ms ease-out) —
   التفكيك بعدها بإطار إضافي حتى يكتمل الانتقال بصريًا قبل الإزالة من DOM. */
const EXIT_MS = 250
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
  // الظهور = انزلاق من خلف الصندوق، والاختفاء عكسه ثم تفكيك فعلي بعد الخروج.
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
    locale === ('zh-CN' as string) ? t(status.key) : MASCOT_STATUS_PHRASE[status.id]

  const renderStatus = (status: MascotStatus) => (
    <>
      <b className={styles.name}>Gemo</b>
      <span className={styles.rest}>{phraseOf(status)}</span>
      <span className={styles.emoji}>{status.emoji}</span>
    </>
  )

  const motion = clsx(closing ? styles.closing : styles.enter)

  // جذر واحد في التدفق الطبيعي: صف التميمة (واقفة على حافة اللسان العلوية)
  // ثم اللسان الملتصق بحافة الصندوق العلوية — لا مطلق ولا z-index ولا تغطية.
  return (
    <div className={clsx(styles.flow, motion)} aria-hidden>
      <div className={styles.mascotRow}>
        <img
          src={GEMO_MASCOT_ANIMATED_URL}
          alt=""
          className={clsx(styles.mascot, nudging && styles.mascotNudge)}
          draggable={false}
        />
      </div>
      <div className={styles.tab}>
        <span className={styles.labelWrap}>
          {/* حشوة القياس: الصفحات الأربع مخفية — أوسعها يثبّت عرض السطر فلا
              يقفز عرض اللسان عند تبديل الحالة (crossfade يبقى في مكانه) */}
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
