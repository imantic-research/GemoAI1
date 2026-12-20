import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v-next (أمر «حدّث الأيقونة في وسط الشات وفي كل مكان») — علامة Gemo الجديدة
 * من مرجع المستخدم: سكوائر بملامح السحابة (عينان بنجمة ولمعة).
 * الزوج يُعيَّن بلون الفن نفسه فكل نسخة تبرز على سطحها (نفس قاعدة الترذيط
 * السابقة، VLM-verified):
 *
 *  - Light theme → mark-dark (سكوائر داكنة بوجه فاتح: حادة على الخلفيات
 *    الفاتحة؛ النسخة الفاتحة كانت ستختفي فيها).
 *  - Dark theme → mark-light (سكوائر فاتحة بوجه داكن: تبرز على الداكن).
 *
 * التبديل بـCSS على جذر الثيم (data-ds-dark-theme) — بلا مؤثرات، بلا ظل،
 * بلا حركة، كما في قاعدة v2.3 («بلا أي معالجة»).
 */
const LIGHT_ART = new URL('../../assets/brand/mark-dark.png', import.meta.url).href
const DARK_ART = new URL('../../assets/brand/mark-light.png', import.meta.url).href

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.mascot, className)} data-slot="gemo-mascot" aria-hidden>
    <img className={clsx(styles.art, styles.artLight)} src={LIGHT_ART} alt="" draggable={false} />
    <img className={clsx(styles.art, styles.artDark)} src={DARK_ART} alt="" draggable={false} />
  </span>
)
