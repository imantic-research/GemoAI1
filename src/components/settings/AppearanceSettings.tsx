import clsx from 'clsx'
import { Palette, Sparkles, Scaling, Image as ImageIcon } from '../base/lucideMood.js'
import { Switch } from '../base/Switch.js'
import { useTranslate } from '../../i18n/index.js'
import {
  setAccent,
  setDensity,
  setMotion,
  setBackgroundStyle,
  useSettings,
  type AccentColor,
  type BackgroundStyle,
  type Density,
} from '../../services/settings.js'
import settingsStyles from './Settings.module.css'
import styles from './AppearanceSettings.module.css'

const ACCENT_SWATCHES: { value: AccentColor; color: string; labelKey: 'accentBlue' | 'accentPurple' | 'accentGreen' | 'accentRed' }[] = [
  { value: 'blue', color: '#3964fe', labelKey: 'accentBlue' },
  { value: 'purple', color: '#8b5cf6', labelKey: 'accentPurple' },
  { value: 'green', color: '#10b981', labelKey: 'accentGreen' },
  { value: 'red', color: '#ef4444', labelKey: 'accentRed' },
]

const BACKGROUND_OPTIONS: { value: BackgroundStyle; labelKey: 'backgroundSolid' | 'backgroundGradient' | 'backgroundGlow' }[] = [
  { value: 'solid', labelKey: 'backgroundSolid' },
  { value: 'gradient', labelKey: 'backgroundGradient' },
  { value: 'glow', labelKey: 'backgroundGlow' },
]

// الجولة 9 — إعادة ترتيب صفحة المظهر (طلب «زيلها Typography ونظّم الصفحة»):
// حُذف قسم Typography بالكامل (الخط وحيد منذ الجولة 7 والمقاس يتكيف تلقائياً)
// والصفحة أربعة أقسام نظيفة: الحركة → الكثافة → الخلفية → لون العلامة.
export const AppearanceSettings = () => {
  return (
    <>
      <Motion />
      <Density />
      <Background />
      <AccentColor />
    </>
  )
}

const SectionShell = ({
  Icon,
  title,
  description,
  trailing,
  children,
}: {
  Icon: typeof Sparkles
  title: string
  description?: string
  trailing?: React.ReactNode
  children?: React.ReactNode
}) => (
  <div className={clsx(settingsStyles.cell, styles.section)}>
    <div className={styles.sectionHead}>
      <span className={styles.sectionIcon}>
        <Icon size={16} strokeWidth={1.8} />
      </span>
      <div className={styles.sectionText}>
        <div className={settingsStyles.label}>{title}</div>
        {description ? <div className={styles.sectionDesc}>{description}</div> : null}
      </div>
      {trailing}
    </div>
    {children}
  </div>
)

const Motion = () => {
  const t = useTranslate()
  const motion = useSettings((state) => state.motion)
  return (
    <SectionShell
      Icon={Sparkles}
      title={t('motionStudioTitle')}
      description={t('motionStudioDesc')}
      trailing={
        <span className={styles.sectionSwitch}>
          <Switch
            checked={motion === 'on'}
            onChange={(value) => setMotion(value ? 'on' : 'off')}
            label={t('motionStudioTitle')}
          />
        </span>
      }
    />
  )
}

const Density = () => {
  const t = useTranslate()
  const density = useSettings((state) => state.density)
  const options: { value: Density; labelKey: 'densityComfortable' | 'densityCompact' }[] = [
    { value: 'comfortable', labelKey: 'densityComfortable' },
    { value: 'compact', labelKey: 'densityCompact' },
  ]
  return (
    <SectionShell
      Icon={Scaling}
      title={t('densityLabel')}
      description={t('densityDesc')}
      trailing={
        <div className={styles.inlineSeg} role="radiogroup" aria-label={t('densityLabel')}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={density === option.value}
              className={clsx(styles.seg, density === option.value && styles.segActive)}
              onClick={() => setDensity(option.value)}
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
      }
    />
  )
}

const Background = () => {
  const t = useTranslate()
  const backgroundStyle = useSettings((state) => state.backgroundStyle)
  return (
    <SectionShell
      Icon={ImageIcon}
      title={t('backgroundLabel')}
      description={t('backgroundDesc')}
    >
      <div className={styles.bgRow} role="radiogroup" aria-label={t('backgroundLabel')}>
        {BACKGROUND_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={backgroundStyle === option.value}
            className={clsx(
              styles.bgOption,
              backgroundStyle === option.value && styles.bgOptionSelected
            )}
            onClick={() => setBackgroundStyle(option.value)}
          >
            <span className={clsx(styles.bgSwatch, styles[`bgSwatch_${option.value}`])} aria-hidden />
            <span className={styles.bgOptionLabel}>{t(option.labelKey)}</span>
          </button>
        ))}
      </div>
    </SectionShell>
  )
}

const AccentColor = () => {
  const t = useTranslate()
  const accent = useSettings((state) => state.accent)
  return (
    <SectionShell Icon={Palette} title={t('accentLabel')} description={t('accentDesc')}>
      <div className={styles.accentRow} role="radiogroup" aria-label={t('accentLabel')}>
        {ACCENT_SWATCHES.map((swatch) => (
          <button
            key={swatch.value}
            type="button"
            role="radio"
            aria-checked={accent === swatch.value}
            aria-label={t(swatch.labelKey)}
            title={t(swatch.labelKey)}
            className={clsx(styles.accentDot, accent === swatch.value && styles.accentDotSelected)}
            style={{ '--swatch-c': swatch.color } as React.CSSProperties}
            onClick={() => setAccent(swatch.value)}
          >
            <span className={styles.accentDotInner} aria-hidden />
          </button>
        ))}
      </div>
    </SectionShell>
  )
}
