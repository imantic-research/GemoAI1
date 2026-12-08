import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import styles from './GemoComposerMascot.module.css'

const GEMO_MASCOT_ANIMATED_URL = new URL('../../assets/brand/gemo-mascot-animated.webp', import.meta.url).href

/**
 * الجولة 9 — تميمة Gemo بتصميم «Monty typing tab» المرجعي (صورة town-monty-poster):
 * لسان دافئ اللون ملصوق تماماً بأعلى صندوق الإرسال (بلا أي فجوة)، والتميمة تطل
 * برأسها من خلف الحافة العلوية اللسان، وبجانبها نص الحالة «GEMO is typing…»
 * بنقط متحركة. تظهر فقط أثناء عمل الوكيل وتُرفع كلياً عند الانتهاء (لا حالة
 * عالقة — المكوّن نفسه يُفكك عند انتهاء البث). pointer-events:none فلا تحجب
 * أي إدخال، وmotion-off يوقف كل الحركة.
 */
export const GemoComposerMascot = ({ active }: { active: boolean }) => {
  const t = useTranslate()
  if (!active) {
    return null
  }
  return (
    <div className={styles.tab} aria-hidden>
      <img src={GEMO_MASCOT_ANIMATED_URL} alt="" className={clsx(styles.mascot, styles.popIn)} draggable={false} />
      <span className={clsx(styles.label, styles.popIn)}>
        <b className={styles.name}>GEMO</b>
        <span className={styles.rest}>{t('mascotTypingLabel')}</span>
        <span className={styles.dots}>
          <i>.</i>
          <i>.</i>
          <i>.</i>
        </span>
      </span>
    </div>
  )
}
