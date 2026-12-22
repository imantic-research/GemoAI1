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

/* v0.7.8 — عقد حركة واحد: مفتاح Reduce Motion في الإعدادات فقط.
   سبب الجذر: v0.7.7 كان هذا الدال يقرأ prefers-reduced-motion من النظام أيضاً،
   و26 كتلة @media في ملفات CSS كانت توقف الحركة بنفسها. على جهاز فيه
   «تقليل الحركة» مفعّل ماتت كل الحركات والزر في التطبيق مطفأ — عقدان متعارضان.
   الكتل أُزيلت، وهذا الدال يقرأ المفتاح وحده. */
export const isMotionOff = (): boolean =>
  typeof document !== 'undefined' &&
  (useSettings.getState().reduceMotion || document.body.classList.contains('motion-off'))

/* v2.3 — منظومة الأيقونات الواحدة من الجذور: سمة data-icon-mood أُزالت مع
   مفتاحها — أيقونات Streamline Freehand Duotone صارت دائمة في كل الصفحات
   بلا أي تفعيل، والخلفية المنقطة تعمل دائماً. */

/* v0.7.8 — Switch واحد يوقف كل الحركات: body.motion-off يغطي كل ملفات CSS
   عبر القاعدة الشاملة في motion.css، ومعه تعمل e.g. TextShimmer/TextGenerateEffect
   بنص ثابت مقروء. الأصناف القديمة motion-reduced/motion-full تُنظَّف عند الإقلاع. */
const applyMotion = (reduceMotion: boolean) => {
  document.body.classList.toggle('motion-off', reduceMotion)
  document.body.classList.remove('motion-reduced', 'motion-full')
}

const applyDensity = (density: 'comfortable' | 'compact') => {
  document.body.classList.toggle('density-compact', density === 'compact')
  document.body.style.setProperty('--gemo-msg-gap', density === 'compact' ? '8px' : '16px')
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

/* v2.3 — سمات data-bg و data-accent أُزيلت من الجذور مع إعدادهما في صفحة
   المظهر (أمر «زيله/زيلهم»): خلفية التطبيق ثابتة ولون العلامة التجارية هو
   أزرق Gemo الافتراضي دائماً. أي سمة قديمة محفوظة على الوسم تُنظّف. */
const applyAppearance = () => {
  const {
    fontFamily,
    chatFontFamily,
    codeFontFamily,
    fontSize,
    lineHeight,
    density,
    reduceMotion,
  } = useSettings.getState()
  applyMotion(reduceMotion)
  applyTypography(fontFamily, chatFontFamily, codeFontFamily, fontSize, lineHeight)
  applyDensity(density)
  document.body.removeAttribute('data-icon-mood')
  document.body.removeAttribute('data-bg')
  document.body.removeAttribute('data-accent')
}

export const setupAppearance = () => {
  applyAppearance()
  useSettings.subscribe(applyAppearance)
}
