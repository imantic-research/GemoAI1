import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * R11 (أمر «في وسط شات صوره غيررها بي هذذه بي دقه نفسها» + «تدقيق مع
 * ثيمات بي دقه»): التميمة الجديدة — نفس الشخصية (قبعة الساحر الزرقاء
 * بالنجوم والهلال) بنسختين متطابقتين التكوين من ملفات المستخدم:
 *
 *  - الفاتح: القصّة الداكنة (Photoroom) — قبعة زرقاء بحدود سوداء ووجه
 *    داكن يظهر بوضوح فوق خلفية فاتحة.
 *  - الداكن: الخطوط البيضاء على شفافية (بعد نزع خلفيتها السوداء) —
 *    تلمع فوق الوضع الداكن.
 *
 * تُختار النسخة بـCSS حسب ثيم الجذر (data-ds-dark-theme) — لا أي تأثير
 * ولا حركة ولا إطار: نفس قاعدة v2.3 («أيقونة دائرية فقط، حرفياً بلا أي
 * معالجة»).
 */
const LIGHT_ART = new URL('../../assets/brand/gemo-wizard-light.png', import.meta.url).href
const DARK_ART = new URL('../../assets/brand/gemo-wizard-dark.png', import.meta.url).href

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.mascot, className)} data-slot="gemo-mascot" aria-hidden>
    <img className={clsx(styles.art, styles.artLight)} src={LIGHT_ART} alt="" draggable={false} />
    <img className={clsx(styles.art, styles.artDark)} src={DARK_ART} alt="" draggable={false} />
  </span>
)
