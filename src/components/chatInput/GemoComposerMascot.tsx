import clsx from 'clsx'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * الجولة 8 — ميزة المستخدم: تميمة Gemo المتحركة تظهر فوق صندوق الإرسال أثناء
 * عمل الوكيل (البث النشط) وتختفي عند الانتهاء — نفس حلقة webp المتحركة من
 * شاشة الترحيب، بحجم شارة صغيرة وحركة دخول/خروج ناعمة (motion-off يوقفها).
 */
export const GemoComposerMascot = ({ active }: { active: boolean }) => {
  if (!active) {
    return null
  }
  return (
    <div className={styles.stage} aria-hidden>
      <img src={GEMO_MASCOT_ANIMATED_URL} alt="" className={clsx(styles.mascot, styles.popIn)} draggable={false} />
    </div>
  )
}
