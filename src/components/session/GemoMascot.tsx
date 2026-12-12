import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v2.2.0-update (R6) — تميمة وسط الشات: صورة المستخدم نفسها.
 *
 * «صورة في وسط الشات غيّرها لي هذي بدقة، متحذفها ولا تعمل عليها تصميم،
 * خليها، وكتكامل مع ثيمات التطبيق»: الملف الأصلي منسوخ حرفيًا (بت-بِت،
 * نفس md5) إلى assets/brand/gemo-wizard.png ويُعرض كما هو — لا قصّ، لا
 * فلتر، لا ظل، لا تلوين، لا حركة. التكامل مع الثيمات يأتي من اللوحة
 * التي تحمله فقط (سطح مرتفع + حد من رموز الثيم)، فتظهر الصورة الدائرية
 * بذاتها فوق سطح فاتح في الفاتح وسطح داكن في الداكن.
 */
const WIZARD_IMAGE = new URL('../../assets/brand/gemo-wizard.png', import.meta.url).href

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.plate, className)} data-slot="gemo-mascot" aria-hidden>
    <img className={styles.art} src={WIZARD_IMAGE} alt="" draggable={false} />
  </span>
)
