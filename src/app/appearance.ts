import {
  useSettings,
  type CodeFontChoice,
  type FontFamilyChoice,
  type MotionSpeed,
} from '../services/settings.js'

const CN_SANS = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

const FONT_STACKS: Record<FontFamilyChoice, string> = {
  system:
    "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif",
  sans: "'Segoe UI', 'Helvetica Neue', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  serif: "Georgia, 'Times New Roman', 'Noto Serif SC', 'Source Han Serif SC', serif",
  mono: "'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', 'Courier New', monospace",
  geist: `'Geist', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  inter: `'Inter', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  'space-grotesk': `'Space Grotesk', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  satoshi: `'Satoshi', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  manrope: `'Manrope', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  'dm-sans': `'DM Sans', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  newsreader: `'Newsreader', Georgia, 'Times New Roman', 'Noto Serif SC', serif`,
}

const CODE_STACKS: Record<CodeFontChoice, string> = {
  mono: "Menlo, Monaco, Consolas, 'Cascadia Mono', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Liberation Mono', 'JetBrains Mono', 'Fira Code', Cousine, 'Roboto Mono', 'Courier New', Courier, sans-serif, system-ui",
  'jetbrains-mono':
    "'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', 'DejaVu Sans Mono', 'Liberation Mono', monospace",
  'geist-mono':
    "'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', monospace",
}

export const isMotionOff = (): boolean => useSettings.getState().motion === 'off'

const applyMotion = (motion: MotionSpeed) => {
  const body = document.body
  body.classList.toggle('motion-off', motion === 'off')
  body.classList.remove('motion-reduced', 'motion-full')
  body.style.removeProperty('--ds-transition-duration')
  body.style.removeProperty('--ds-transition-duration-slow')
}

const applyDensity = (density: 'comfortable' | 'compact') => {
  document.body.classList.toggle('density-compact', density === 'compact')
  document.body.style.setProperty('--gemo-msg-gap', density === 'compact' ? '8px' : '16px')
}

const applyBackgroundStyle = (backgroundStyle: 'solid' | 'gradient' | 'glow') => {
  const body = document.body
  if (backgroundStyle === 'solid') {
    body.removeAttribute('data-bg')
  } else {
    body.setAttribute('data-bg', backgroundStyle)
  }
}

const applyAccent = (accent: 'blue' | 'purple' | 'green' | 'red') => {
  const body = document.body
  if (accent === 'blue') {
    body.removeAttribute('data-accent')
  } else {
    body.setAttribute('data-accent', accent)
  }
}

const applyTypography = (
  fontFamily: FontFamilyChoice,
  chatFontFamily: FontFamilyChoice | undefined,
  codeFontFamily: CodeFontChoice,
  fontSize: number,
  lineHeight: number
) => {
  const body = document.body
  body.style.setProperty('--dsw-font-family', FONT_STACKS[fontFamily])
  body.style.setProperty('--dsw-font-chat-family', FONT_STACKS[chatFontFamily ?? fontFamily])
  body.style.setProperty('--ds-font-family-code', CODE_STACKS[codeFontFamily])
  const scale = fontSize / 16
  const lh = Math.round(fontSize * lineHeight)
  const font = (size: number, height: number, weight = 400) =>
    `${weight} ${Math.round(size * scale)}px/${Math.round(height * scale)}px var(--dsw-font-chat-family)`
  body.style.setProperty(
    '--dsw-font-markdown-base',
    `400 ${fontSize}px/${lh}px var(--dsw-font-chat-family)`
  )
  body.style.setProperty(
    '--dsw-font-markdown-base-strong',
    `600 ${fontSize}px/${lh}px var(--dsw-font-chat-family)`
  )
  body.style.setProperty('--dsw-font-markdown-h1', font(24, 34, 700))
  body.style.setProperty('--dsw-font-markdown-h2', font(22, 32, 700))
  body.style.setProperty('--dsw-font-markdown-h3', font(20, 30, 700))
  body.style.setProperty('--dsw-font-markdown-h4', font(16, 28, 600))
  body.style.setProperty('--dsw-font-markdown-table', font(15, 25))
  body.style.setProperty('--dsw-font-markdown-table-head', font(15, 25, 500))
  body.style.setProperty('--dsw-font-markdown-small', font(14, 24))
  body.style.setProperty('--dsw-font-markdown-small-strong', font(14, 24, 600))
}

const applyAppearance = () => {
  const {
    motion,
    fontFamily,
    chatFontFamily,
    codeFontFamily,
    fontSize,
    lineHeight,
    density,
    backgroundStyle,
    accent,
  } = useSettings.getState()
  applyMotion(motion)
  applyTypography(fontFamily, chatFontFamily, codeFontFamily, fontSize, lineHeight)
  applyDensity(density)
  applyBackgroundStyle(backgroundStyle)
  applyAccent(accent)
}

export const setupAppearance = () => {
  applyAppearance()
  useSettings.subscribe(applyAppearance)
}
