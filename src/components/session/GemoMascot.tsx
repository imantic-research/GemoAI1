import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v2.3 (أمر «في إطار حولها زيله خلي فقط ايقونه دائريه»): أُزيلت اللوحة
 * المربعة (الحد + السطح المرتفع) من الجذور — تبقى الصورة الدائرية وحدها
 * كما هي، حرفياً بلا أي معالجة: لا ظل، لا توهج، لا فلتر، لا حركة.
 */
const WIZARD_IMAGE = new URL('../../assets/brand/gemo-wizard.png', import.meta.url).href

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.mascot, className)} data-slot="gemo-mascot" aria-hidden>
    <img className={styles.art} src={WIZARD_IMAGE} alt="" draggable={false} />
  </span>
)
