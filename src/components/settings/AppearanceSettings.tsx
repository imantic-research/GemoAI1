import clsx from 'clsx'
import { useState } from 'react'
import {
  Monitor,
  Moon,
  Palette,
  Sparkles,
  Sun,
  Type,
  Scaling,
  Image as ImageIcon,
} from 'lucide-react'
import { Select, type SelectOption } from '../base/Select.js'
import { Switch } from '../base/Switch.js'
import { useTranslate } from '../../i18n/index.js'
import {
  setAccent,
  setChatFontFamily,
  setCodeFontFamily,
  setDensity,
  setFontFamily,
  setFontSize,
  setLineHeight,
  setMotion,
  setBackgroundStyle,
  setThemePreference,
  useSettings,
  type AccentColor,
  type BackgroundStyle,
  type CodeFontChoice,
  type Density,
  type FontFamilyChoice,
  type ThemePreference,
} from '../../services/settings.js'
import settingsStyles from './Settings.module.css'
import styles from './AppearanceSettings.module.css'

const CN_SANS = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

const PREVIEW_STACKS: Record<FontFamilyChoice, string> = {
  system: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  sans: "'Segoe UI', 'Helvetica Neue', Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "'Cascadia Mono', Menlo, Consolas, monospace",
  geist: `'Geist', system-ui, ${CN_SANS}`,
  inter: `'Inter', system-ui, ${CN_SANS}`,
  'space-grotesk': `'Space Grotesk', system-ui, ${CN_SANS}`,
  satoshi: `'Satoshi', system-ui, ${CN_SANS}`,
  manrope: `'Manrope', system-ui, ${CN_SANS}`,
  'dm-sans': `'DM Sans', system-ui, ${CN_SANS}`,
  newsreader: `'Newsreader', Georgia, serif`,
}

const TEXT_FONTS: FontFamilyChoice[] = [
  'system',
  'geist',
  'inter',
  'space-grotesk',
  'satoshi',
  'manrope',
  'dm-sans',
  'newsreader',
  'sans',
  'serif',
]

const CODE_FONTS: CodeFontChoice[] = ['mono', 'jetbrains-mono', 'geist-mono']

type FontRole = 'interface' | 'chat' | 'code'

const FONT_SIZE_STOPS = [
  { value: 14, labelKey: 'fontSizeSmall' as const },
  { value: 16, labelKey: 'fontSizeMedium' as const },
  { value: 18, labelKey: 'fontSizeLarge' as const },
]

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

export const AppearanceSettings = () => {
  return (
    <>
      <Motion />
      <Typography />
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

const THEME_OPTIONS: { value: ThemePreference; labelKey: string; Icon: typeof Sun }[] = [
  { value: 'light', labelKey: 'avatarMenuSettingsDialogThemeSelectLightOption', Icon: Sun },
  { value: 'dark', labelKey: 'avatarMenuSettingsDialogThemeSelectDarkOption', Icon: Moon },
  { value: 'system', labelKey: 'avatarMenuSettingsDialogThemeSelectSystemOption', Icon: Monitor },
]

export const Theme = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={clsx(settingsStyles.cell, styles.section)}>
      <div className={styles.sectionHead}>
        <span className={styles.sectionIcon}>
          <Sun size={16} strokeWidth={1.8} />
        </span>
        <div className={styles.sectionText}>
          <div className={settingsStyles.label}>{label}</div>
        </div>
      </div>
      <div role="radiogroup" aria-label={label} className={settingsStyles.themeOptions}>
        {THEME_OPTIONS.map(({ value, labelKey, Icon }) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={themePreference === value}
            className={clsx(settingsStyles.themeOption, themePreference === value && settingsStyles.themeOptionSelected)}
            onClick={() => setThemePreference(value)}
          >
            <Icon size={15} strokeWidth={1.8} aria-hidden />
            {t(labelKey as never)}
          </button>
        ))}
      </div>
    </div>
  )
}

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

const Typography = () => {
  const t = useTranslate()
  const [role, setRole] = useState<FontRole>('interface')
  const fontFamily = useSettings((state) => state.fontFamily)
  const chatFontFamily = useSettings((state) => state.chatFontFamily)
  const codeFontFamily = useSettings((state) => state.codeFontFamily)
  const fontSize = useSettings((state) => state.fontSize)
  const lineHeight = useSettings((state) => state.lineHeight)

  const textFontOptions: SelectOption<FontFamilyChoice>[] = TEXT_FONTS.map((value) => ({
    value,
    label: t(`fontOption_${value}`),
  }))
  type ChatFontChoice = FontFamilyChoice | '__follow__'
  const chatFontOptions: SelectOption<ChatFontChoice>[] = [
    { value: '__follow__', label: t('typographyFollowInterface') },
    ...textFontOptions,
  ]
  const codeFontOptions: SelectOption<CodeFontChoice>[] = CODE_FONTS.map((value) => ({
    value,
    label: t(`codeFontOption_${value}`),
  }))

  return (
    <div className={clsx(settingsStyles.cell, styles.section)}>
      <div className={styles.sectionHead}>
        <span className={styles.sectionIcon}>
          <Type size={16} strokeWidth={1.8} />
        </span>
        <div className={styles.sectionText}>
          <div className={settingsStyles.label}>{t('typographyStudioTitle')}</div>
        </div>
      </div>
      <div className={styles.segGroup} role="tablist" aria-label={t('typographyStudioTitle')}>
        {(
          [
            ['interface', 'typographyRoleInterface'],
            ['chat', 'typographyRoleChat'],
            ['code', 'typographyRoleCode'],
          ] as const
        ).map(([value, labelKey]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={role === value}
            className={clsx(styles.seg, role === value && styles.segActive)}
            onClick={() => setRole(value)}
          >
            {t(labelKey)}
          </button>
        ))}
      </div>
      {role === 'interface' ? (
        <label className={styles.typeRow}>
          <span className={styles.typeLabel}>{t('typographyFontFamily')}</span>
          <Select
            value={fontFamily}
            options={textFontOptions}
            onChange={(value) => setFontFamily(value)}
            ariaLabel={t('typographyFontFamily')}
          />
        </label>
      ) : null}
      {role === 'chat' ? (
        <>
          <label className={styles.typeRow}>
            <span className={styles.typeLabel}>{t('typographyFontFamily')}</span>
            <Select<ChatFontChoice>
              value={chatFontFamily ?? '__follow__'}
              options={chatFontOptions}
              onChange={(value) =>
                setChatFontFamily(value === '__follow__' ? undefined : (value as FontFamilyChoice))
              }
              ariaLabel={t('typographyFontFamily')}
            />
          </label>
          <div className={styles.typeRow}>
            <span className={styles.typeLabel}>{t('typographyFontSize')}</span>
            <div className={styles.segGroup} role="radiogroup" aria-label={t('typographyFontSize')}>
              {FONT_SIZE_STOPS.map((stop) => (
                <button
                  key={stop.value}
                  type="button"
                  role="radio"
                  aria-checked={fontSize === stop.value}
                  className={clsx(styles.seg, fontSize === stop.value && styles.segActive)}
                  onClick={() => setFontSize(stop.value)}
                >
                  {t(stop.labelKey)}
                </button>
              ))}
            </div>
          </div>
          <label className={styles.typeRow}>
            <span className={styles.typeLabel}>{t('typographyLineHeight')}</span>
            <span className={styles.sliderRow}>
              <input
                type="range"
                className={styles.slider}
                min={1.4}
                max={2}
                step={0.05}
                value={lineHeight}
                onChange={(event) => setLineHeight(Number(event.target.value))}
              />
              <span className={styles.sliderValue}>{lineHeight.toFixed(2)}</span>
            </span>
          </label>
        </>
      ) : null}
      {role === 'code' ? (
        <label className={styles.typeRow}>
          <span className={styles.typeLabel}>{t('typographyFontFamily')}</span>
          <Select
            value={codeFontFamily}
            options={codeFontOptions}
            onChange={(value) => setCodeFontFamily(value)}
            ariaLabel={t('typographyFontFamily')}
          />
        </label>
      ) : null}
      <div className={styles.preview}>
        <div className={styles.previewTitle}>{t('typographyPreviewTitle')}</div>
        <div
          className={styles.previewBody}
          style={{
            fontSize: `${fontSize}px`,
            lineHeight: String(lineHeight),
            fontFamily: PREVIEW_STACKS[chatFontFamily ?? fontFamily],
          }}
        >
          {t('typographyPreviewBody')}
        </div>
      </div>
    </div>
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
