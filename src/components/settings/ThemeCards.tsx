import clsx from 'clsx'
import { Monitor, Moon, Sun } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { setThemePreference, useSettings } from '../../services/settings.js'
import styles from './ThemeCards.module.css'

type ThemeOption = {
  value: 'light' | 'dark' | 'system'
  labelKey: string
  Icon: typeof Sun
  /** ألوان المعاينة المصغّرة — كل بطاقة ترسم نفسها بلوحة وضعها */
  palette: { bg: string; bar: string; barSoft: string; toggle: string }
}

const OPTIONS: ThemeOption[] = [
  {
    value: 'light',
    labelKey: 'avatarMenuSettingsDialogThemeSelectLightOption',
    Icon: Sun,
    palette: { bg: '#f4f2ee', bar: '#d9d6cf', barSoft: '#e6e3dc', toggle: '#181715' },
  },
  {
    value: 'dark',
    labelKey: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    Icon: Moon,
    palette: { bg: '#26251f', bar: '#4d4b44', barSoft: '#3a3932', toggle: '#e6e3dc' },
  },
  {
    value: 'system',
    labelKey: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    Icon: Monitor,
    palette: { bg: 'linear-gradient(100deg, #f4f2ee 50%, #26251f 50%)', bar: '#8d8b85', barSoft: '#b5b3ac', toggle: '#181715' },
  },
]

/**
 * الجولة 7 — بطاقات المظهر الثلاث (مرجع لقطة MiniMax المحاطة بالأحمر: بطاقة معاينة
 * مصغّرة لكل وضع + حد أزرق للمختار + أيقونة/تسمية أسفلها). تحل محل صفّي
 * Dark mode / Follow system في قسم general.
 */
export const ThemeCards = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)

  return (
    <div className={clsx(styles.cell)}>
      <div className={styles.head}>
        {OPTIONS.map(({ value, labelKey, Icon, palette }) => {
          const selected = themePreference === value
          const active = value === 'system' ? true : themePreference === value
          return (
            <div key={value} className={styles.item}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={t(labelKey as never)}
                title={t(labelKey as never)}
                className={clsx(styles.card, selected && styles.cardSelected)}
                onClick={() => setThemePreference(value)}
              >
                <span className={styles.preview} style={{ background: palette.bg }}>
                  <span className={styles.previewBars}>
                    <span className={styles.previewBar} style={{ background: palette.bar, width: '72%' }} />
                    <span className={styles.previewBar} style={{ background: palette.barSoft, width: '88%' }} />
                    <span className={styles.previewBar} style={{ background: palette.barSoft, width: '56%' }} />
                  </span>
                  <span className={styles.previewToggle} style={{ background: active ? palette.toggle : 'transparent', borderColor: palette.toggle }}>
                    <span className={clsx(styles.previewToggleKnob, active && styles.previewToggleKnobOn)} style={{ background: active ? palette.bg : palette.toggle }} />
                  </span>
                </span>
              </button>
              <span className={clsx(styles.label, selected && styles.labelSelected)}>
                <Icon size={14} strokeWidth={1.8} aria-hidden />
                {t(labelKey as never)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
