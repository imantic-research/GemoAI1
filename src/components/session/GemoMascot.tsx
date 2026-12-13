import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v2.7 (user order: «رح نحدث تبع الصوره او ايقونه لي تضهر في شات … صوره جديد
 * و نزيل قديمات كلهم») — the chat mascot is the new sora cloud. The pair is
 * assigned by ART COLOR so each pops on its surface (VLM-verified pairing):
 *
 *  - Light theme → sora-black (black cloud silhouette: crisp on light
 *    surfaces; the white art would camouflage there).
 *  - Dark theme → sora-white (white cloud, same starry eyes: pops on dark;
 *    the black art was invisible there — fixed at the roots).
 *
 * The version is picked purely by CSS on the root theme
 * (data-ds-dark-theme) — no effects, no motion, circular icon only, exactly
 * like the v2.3 rule the user set («أيقونة دائرية فقط، بلا أي معالجة»).
 */
const LIGHT_ART = new URL('../../assets/brand/sora-black.png', import.meta.url).href
const DARK_ART = new URL('../../assets/brand/sora-white.png', import.meta.url).href

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.mascot, className)} data-slot="gemo-mascot" aria-hidden>
    <img className={clsx(styles.art, styles.artLight)} src={LIGHT_ART} alt="" draggable={false} />
    <img className={clsx(styles.art, styles.artDark)} src={DARK_ART} alt="" draggable={false} />
  </span>
)
