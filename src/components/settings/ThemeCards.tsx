import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setThemePreference, useSettings, type ThemePreference } from '../../services/settings.js'
import styles from './ThemeCards.module.css'

type ThemeOption = {
  value: ThemePreference
  labelKey: TranslationKey
  palette: { bg: string; bar: string; barSoft: string; toggle: string; knob: string }
}

const OPTIONS: ThemeOption[] = [
  {
    value: 'light',
    labelKey: 'avatarMenuSettingsDialogThemeSelectLightOption',
    palette: { bg: '#f4f5f7', bar: '#d4d7dd', barSoft: '#e2e5ea', toggle: '#181a20', knob: '#f4f5f7' },
  },
  {
    value: 'dark',
    labelKey: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    palette: { bg: '#151517', bar: '#4a4a52', barSoft: '#33333a', toggle: '#e3e4e8', knob: '#151517' },
  },
  {
    value: 'soft',
    labelKey: 'avatarMenuSettingsDialogThemeSelectSoftOption',
    palette: { bg: '#242019', bar: '#6a6154', barSoft: '#4a443a', toggle: '#efe7d8', knob: '#242019' },
  },
  {
    value: 'system',
    labelKey: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    palette: {
      bg: 'linear-gradient(90deg, #f4f5f7 50%, #151517 50%)',
      bar: '#9a9ba3',
      barSoft: '#c4c6cc',
      toggle: '#3d3e45',
      knob: '#f4f5f7',
    },
  },
]

export const ThemeCards = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)

  return (
    <div className={styles.cell}>
      <div
        className={styles.head}
        role="radiogroup"
        aria-label={t('avatarMenuSettingsDialogThemeItemLabel')}
      >
        {OPTIONS.map(({ value, labelKey, palette }) => {
          const selected = themePreference === value
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={selected}
              className={clsx(styles.card, selected && styles.cardSelected)}
              onClick={() => setThemePreference(value)}
            >
              <span className={styles.preview} style={{ background: palette.bg }} aria-hidden="true">
                <span className={styles.previewBars}>
                  <span className={styles.previewBar} style={{ background: palette.bar, width: '72%' }} />
                  <span className={styles.previewBar} style={{ background: palette.barSoft, width: '88%' }} />
                  <span className={styles.previewBar} style={{ background: palette.barSoft, width: '56%' }} />
                </span>
                <span
                  className={styles.previewToggle}
                  style={{ background: palette.toggle, borderColor: palette.toggle }}
                >
                  <span
                    className={clsx(styles.previewToggleKnob, selected && styles.previewToggleKnobOn)}
                    style={{ background: palette.knob }}
                  />
                </span>
              </span>
              <span className={clsx(styles.label, selected && styles.labelSelected)}>
                {t(labelKey)}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
