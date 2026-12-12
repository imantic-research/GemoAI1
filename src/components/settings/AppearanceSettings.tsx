import clsx from 'clsx'
import { Scaling, ZapIcon } from '../base/lucideMood.js'
import { Switch } from '../base/Switch.js'
import { useTranslate } from '../../i18n/index.js'
import {
  setDensity,
  setReduceMotion,
  useSettings,
  type Density,
} from '../../services/settings.js'
import settingsStyles from './Settings.module.css'
import styles from './AppearanceSettings.module.css'

/* v2.3 — صفحة المظهر بعد «زيله/زيلهم» من الجذور: قسم الخلفية (solid/
   gradient/glow) وقسم لون التمييز حُذفا بالكامل مع إعدادهما وحالاتهما —
   بقي الكثافة وزر Reduce Motion الوحيد للحركة. */
export const AppearanceSettings = () => {
  return (
    <>
      <Density />
      <Motion />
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
  Icon: typeof Scaling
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
  const reduceMotion = useSettings((state) => state.reduceMotion)
  return (
    <SectionShell
      Icon={ZapIcon}
      title={t('motionLabel')}
      description={t('motionDesc')}
      trailing={
        <Switch checked={reduceMotion} onChange={setReduceMotion} label={t('motionLabel')} />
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
