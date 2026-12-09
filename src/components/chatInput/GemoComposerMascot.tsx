import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import type { AgentPhase } from '../../services/tools/types.js'
import { MASCOT_STATUS_PHRASE, type MascotStatusId } from './mascotStatusText.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * v0.7.2 — إرجاع اللسان الكتابي كما كان بالضبط (أمر المستخدم: «رجّعه نفسه،
 * فقط نزّل فيه شوي ويصير خلف صندوق الإرسال»):
 *
 * • التصميم السابق نفسه حرفياً: صف التميمة (40px، التميمة واقفة على الحافة
 *   العلوية للسان) ثم اللسان (40px، حواف علوية 20px، بلا حد سفلي) والنص
 *   الرسماني «Gemo is typing 💬» يتوسّطه بحشوة قياس مخفية تثبّت العرض
 *   وcrossfade بين السطور.
 * • دائم الظهور (أمر قائم): لا mounted/unmount إطلاقاً — في الراحة يعرض
 *   «Gemo» فقط (بلا حالة كاذبة)، وأثناء العمل عبارة الطور الحقيقي + الإيموجي.
 * • «نزّل فيه شوي + خلف الصندوق»: هامش سفلي سالب (-12px، هاتف -10px) يُدخل
 *   أسفل اللسان خلف حافة الصندوق العلوية، والطبقة z1 تحت الصندوق (z2) —
 *   حد الصندوق يُرسم فوق أسفل اللسان فيُقرأ «خلف الصندوق» حرفياً بلا
 *   تموضع مطلق: الترتيب البصري ناتج عن ترتيب الطبقات الطبيعي.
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
  // الأطوار النهائية (done/blocked/idle) لا تُعرض أبدًا كحالة كاذبة.
  return STATUS_BY_PHASE.streaming
}

/* مدة تبادل السطر (crossfade) + مدة النطّة الصغيرة للتميمة عند التغيير */
const LABEL_SWAP_MS = 190
const NUDGE_MS = 420

export const GemoComposerMascot = ({ active, phase }: { active: boolean; phase?: AgentPhase }) => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const busy = Boolean(active)

  const next = statusOfPhase(phase)
  const [shown, setShown] = useState<MascotStatus>(next)
  const [previous, setPrevious] = useState<MascotStatus | null>(null)
  const [nudging, setNudging] = useState(false)
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // crossfade بين السطور: القديم يذوب في مكانه والجديد يظهر فوقه —
  // بلا تغيير في أبعاد اللسان ولا قفزة تخطيط. الجذر ثابت لا يُفكّك أبداً.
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
      for (const timer of [swapTimer, nudgeTimer]) {
        if (timer.current) {
          clearTimeout(timer.current)
          timer.current = null
        }
      }
    },
    []
  )

  // الصينية تبقى على مفاتيح i18n الخاصة بها، وبقية اللغات تستخدم العبارات
  // الأربع المعتمدة حرفيًا (مواصفة المنتج) من mascotStatusText.ts.
  const phraseOf = (status: MascotStatus) =>
    locale === ('zh-CN' as string) ? t(status.key) : MASCOT_STATUS_PHRASE[status.id]

  // الراحة = «Gemo» فقط؛ العمل = الاسم + عبارة الطور الحقيقي + الإيموجي.
  const renderStatus = (status: MascotStatus) => (
    <>
      <b className={styles.name}>Gemo</b>
      <span className={styles.rest}>{busy ? phraseOf(status) : ''}</span>
      <span className={styles.emoji}>{busy ? status.emoji : ''}</span>
    </>
  )

  // جذر واحد في التدفق الطبيعي: صف التميمة (واقفة على حافة اللسان العلوية)
  // ثم اللسان — أسفله مُخفى خلف حافة الصندوق (z1 تحت الصندوق z2).
  return (
    <div className={clsx(styles.flow, styles.enter)} aria-hidden>
      <div className={styles.mascotRow}>
        <img
          src={GEMO_MASCOT_ANIMATED_URL}
          alt=""
          className={clsx(styles.mascot, busy && nudging && styles.mascotNudge)}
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
          {previous && busy ? (
            <span className={clsx(styles.label, styles.labelPrev)}>{renderStatus(previous)}</span>
          ) : null}
          <span key={busy ? shown.id : 'idle'} className={clsx(styles.label, styles.labelSwap)}>
            {renderStatus(shown)}
          </span>
        </span>
      </div>
    </div>
  )
}
