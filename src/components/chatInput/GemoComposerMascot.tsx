import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import type { AgentPhase } from '../../services/tools/types.js'
import { MASCOT_STATUS_PHRASE, type MascotStatusId } from './mascotStatusText.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * v0.7.1 — إعادة بناء من الجذر (أمر المستخدم: «صلح تصميمه ومقاسه اعمله مثل
 * اللي عندك، ويصير يظهر دائماً ما يختفي، وحطه وراء الـ composer مش أمامه،
 * ونزّل فيه من فوق»):
 *
 * • طبقة واحدة مضغوطة فوق الصندوق: كبسولة حالة (26px) في المنتصف + التميمة
 *   الحمراء الصغيرة خلف الحافة البادئة. الطبقة تلتصق بالصندوق من الأسفل
 *   بهامش سالب فيغطّي الصندوق (z2) أسفلها (z1) — فتُقرأ «خلف الصندوق» بلا
 *   تموضع مطلق: الترتيب البصري ناتج عن ترتيب الطبقات الطبيعي.
 * • الكبسولة تظهر دائماً ولا تُفكّك أبداً (أمر «يصير يظهر دائماً ما يختفي»):
 *   أثناء البث — أيقونة فقاعة زرقاء بنقاط تتراقص + طور العمل الحالي
 *   (Analysing / Creating / is typing / Waiting for your approval)؛
 *   وفي الراحة — «Gemo» فقط بنقاط ساكنة خافتة (لا حالة كاذبة أبداً).
 * • تبديل السطر crossfade في مكانه بلا قفز تخطيط؛ الأطوار النهائية لا
 *   تُعرض كحالة كاذبة.
 */
type MascotStatus = { id: MascotStatusId }

const STATUS_BY_PHASE: Record<'planning' | 'working' | 'streaming' | 'waiting', MascotStatus> = {
  planning: { id: 'analysing' },
  working: { id: 'creating' },
  streaming: { id: 'typing' },
  waiting: { id: 'waiting' },
}

const statusOfPhase = (phase: AgentPhase | undefined): MascotStatus => {
  if (phase === 'planning' || phase === 'working' || phase === 'waiting') {
    return STATUS_BY_PHASE[phase]
  }
  // كتابة الرد = الحالة الافتراضية أثناء البث؛ الأطوار النهائية
  // (done/blocked/idle) لا تُعرض أبداً كحالة كاذبة.
  return STATUS_BY_PHASE.streaming
}

const LABEL_SWAP_MS = 190

export const GemoComposerMascot = ({ active, phase }: { active: boolean; phase?: AgentPhase }) => {
  const busy = Boolean(active)

  const next = statusOfPhase(phase)
  const [shown, setShown] = useState<MascotStatus>(next)
  const [previous, setPrevious] = useState<MascotStatus | null>(null)
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // crossfade بين السطور: القديم يذوب في مكانه والجديد يظهر فوقه —
  // بلا تغيير في أبعاد الكبسولة ولا قفزة تخطيط.
  useEffect(() => {
    if (shown.id === next.id) {
      return
    }
    setPrevious(shown)
    setShown(next)
    if (swapTimer.current) {
      clearTimeout(swapTimer.current)
    }
    swapTimer.current = setTimeout(() => {
      swapTimer.current = null
      setPrevious(null)
    }, LABEL_SWAP_MS)
  }, [next, shown])

  useEffect(
    () => () => {
      if (swapTimer.current) {
        clearTimeout(swapTimer.current)
        swapTimer.current = null
      }
    },
    []
  )

  const renderLabel = (status: MascotStatus) => (
    <>
      <b className={styles.name}>Gemo</b>
      <span className={styles.rest}>{busy ? MASCOT_STATUS_PHRASE[status.id] : ''}</span>
    </>
  )

  return (
    <div className={styles.layer} aria-hidden>
      {/* التميمة الصغيرة خلف حافة الصندوق البادئة — تطلّ برأسها فوق الحافة */}
      <img
        src={GEMO_MASCOT_ANIMATED_URL}
        alt=""
        className={clsx(styles.mascot, busy && styles.mascotBusy)}
        draggable={false}
      />
      {/* كبسولة الحالة: تظهر دائماً — أثناء العمل نقاط متراقصة + الطور الحالي،
          وفي الراحة «Gemo» فقط بنقاط ساكنة خافتة */}
      <div className={clsx(styles.capsule, busy && styles.capsuleBusy)}>
        <span className={styles.bubble} aria-hidden>
          <svg viewBox="0 0 16 16" width={15} height={15} fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M8 1.75C4.61 1.75 1.9 4.13 1.9 7.04c0 1.63.85 3.09 2.19 4.07-.1.83-.42 1.66-1.06 2.3-.16.16-.04.43.18.4 1.2-.14 2.19-.6 2.94-1.16.55.13 1.2.2 1.85.2 3.39 0 6.1-2.38 6.1-5.28S11.39 1.75 8 1.75Z"
              fill="currentColor"
            />
            <circle className={styles.dot} cx={5.2} cy={7.1} r={0.9} fill="var(--gemo-bubble-dot, #fff)" />
            <circle className={styles.dot} cx={8} cy={7.1} r={0.9} fill="var(--gemo-bubble-dot, #fff)" />
            <circle className={styles.dot} cx={10.8} cy={7.1} r={0.9} fill="var(--gemo-bubble-dot, #fff)" />
          </svg>
        </span>
        <span className={styles.labelWrap}>
          {previous && busy ? (
            <span className={clsx(styles.label, styles.labelPrev)}>{renderLabel(previous)}</span>
          ) : null}
          <span key={busy ? shown.id : 'idle'} className={clsx(styles.label, styles.labelSwap)}>
            {renderLabel(shown)}
          </span>
        </span>
      </div>
    </div>
  )
}
