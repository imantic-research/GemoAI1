import {
  useSettings,
  type CodeFontChoice,
  type FontFamilyChoice,
} from '../services/settings.js'

const CN_SANS = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

// الجولة 7 — خط النظام الوحيد: DM Sans (قرار تصميمي: ميزة اختيار الخط حُذفت).
// كل مفاتيح FontFamilyChoice القديمة تُطبَّق DM Sans حتى تبقى التفضيلات المخزنة غير مؤذية.
const DM_SANS_STACK = `'DM Sans', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`
// خط الأكواد الوحيد — monospace وظيفي للكود (DM Sans ليس mono؛ محاذاة الأكواد تتعطل بدونه)
const MONO_STACK =
  "'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', 'DejaVu Sans Mono', monospace"

const FONT_STACKS: Record<FontFamilyChoice, string> = {
  system: DM_SANS_STACK,
  sans: DM_SANS_STACK,
  serif: DM_SANS_STACK,
  mono: DM_SANS_STACK,
  geist: DM_SANS_STACK,
  inter: DM_SANS_STACK,
  'space-grotesk': DM_SANS_STACK,
  satoshi: DM_SANS_STACK,
  manrope: DM_SANS_STACK,
  'dm-sans': DM_SANS_STACK,
  newsreader: DM_SANS_STACK,
}

const CODE_STACKS: Record<CodeFontChoice, string> = {
  mono: MONO_STACK,
  'jetbrains-mono': MONO_STACK,
  'geist-mono': MONO_STACK,
}

/* v0.7.5 — «قفل الحركة من الجذور + ربطها بـ Beta mood UI» (أمر المستخدم):
   مفتاح Motion القديم أُزيل من الجذور تماماً. كل حركات النص (وميض
   TextShimmer، ولادة الكلمات TextGenerateEffect، ذيل البث المتلاشي) مقفلة
   على كل الأجهزة، وتُفتح فقط عند تفعيل Beta mood UI — عبر خاصية واحدة
   على body تقرأها كل أنماط الحركة، فالربط من الجذور وليس شرطاً مشتتاً. */
export const isMotionOff = (): boolean => useSettings.getState().iconMood !== 'beta'

const applyIconMood = (iconMood: 'stable' | 'beta') => {
  const body = document.body
  if (iconMood === 'beta') {
    body.setAttribute('data-icon-mood', 'beta')
  } else {
    body.removeAttribute('data-icon-mood')
  }
  /* تنظيف صنفَي القفل القديمَين إن بقيا من جلسة سابقة (مفتاح Motion مُزيل) */
  body.classList.remove('motion-off', 'motion-reduced', 'motion-full')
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
    fontFamily,
    chatFontFamily,
    codeFontFamily,
    fontSize,
    lineHeight,
    density,
    backgroundStyle,
    accent,
    iconMood,
  } = useSettings.getState()
  applyIconMood(iconMood)
  applyTypography(fontFamily, chatFontFamily, codeFontFamily, fontSize, lineHeight)
  applyDensity(density)
  applyBackgroundStyle(backgroundStyle)
  applyAccent(accent)
}

export const setupAppearance = () => {
  applyAppearance()
  useSettings.subscribe(applyAppearance)
}
