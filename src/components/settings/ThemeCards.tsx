import clsx from 'clsx'
import { Monitor, Moon, Sun, Coffee } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { setThemePreference, useSettings } from '../../services/settings.js'
import styles from './ThemeCards.module.css'

type ThemeOption = {
  value: 'light' | 'dark' | 'soft' | 'system'
  labelKey: string
  Icon: typeof Sun
  /** ألوان المعاينة المصغّرة — كل بطاقة ترسم نفسها بلوحة وضعها الفعلي */
  palette: { bg: string; bar: string; barSoft: string; toggle: string; knob: string }
}

/**
 * الجولة 8 — أربع بطاقات مرجع MiniMax: Light / Dark (لوحة التطبيق الأصلية) /
 * Soft «ناعم» (القاعدة الدافئة المريحة) / System. زر المعاينة الداخلي يتفعّل
 * على البطاقة المختارة كما في المرجع، والثيم المختار يطبّق على الواجهة كاملة.
 */
const OPTIONS: ThemeOption[] = [
  {
    value: 'light',
    labelKey: 'avatarMenuSettingsDialogThemeSelectLightOption',
    Icon: Sun,
    palette: { bg: '#f4f5f7', bar: '#d4d7dd', barSoft: '#e2e5ea', toggle: '#181a20', knob: '#f4f5f7' },
  },
  {
    value: 'dark',
    labelKey: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    Icon: Moon,
    palette: { bg: '#151517', bar: '#4a4a52', barSoft: '#33333a', toggle: '#e3e4e8', knob: '#151517' },
  },
  {
    value: 'soft',
    labelKey: 'avatarMenuSettingsDialogThemeSelectSoftOption',
    Icon: Coffee,
    /* الجولة 9: لوحة Soft أدفأ وأفتح من Dark بدرجة واضحة — القياس البصري أثبت
       أن 151517 مقابل 1a1917 متجاورتان تذوب الحدود بينهما */
    palette: { bg: '#242019', bar: '#6a6154', barSoft: '#4a443a', toggle: '#efe7d8', knob: '#242019' },
  },
  {
    value: 'system',
    labelKey: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    Icon: Monitor,
    /* الجولة 9: تقسيم عمودي حاد 50/50 بدل القطرية المتشعبة التي بدت كخلل بصري */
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
    <div className={clsx(styles.cell)}>
      <div className={styles.head}>
        {OPTIONS.map(({ value, labelKey, Icon, palette }) => {
          const selected = themePreference === value
          const on = selected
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
                  <span
                    className={styles.previewToggle}
                    style={{ background: palette.toggle, borderColor: palette.toggle }}
                  >
                    <span
                      className={clsx(styles.previewToggleKnob, on && styles.previewToggleKnobOn)}
                      style={{ background: palette.knob }}
                    />
                  </span>
                </span>
              </button>
              <span className={clsx(styles.label, selected && styles.labelSelected)}>
                <Icon size={13} strokeWidth={1.8} aria-hidden />
                {t(labelKey as never)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
