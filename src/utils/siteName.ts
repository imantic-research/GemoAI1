/**
 * v1.46.0 · Site Identity（用户规格 «لازم تضهر فقط ايقون موقع و اسمه مش لينك»）：
 * من رابط خام إلى هوية موقع مقروءة — اسم ودّي (Firebase Console / GitHub / YouTube…)
 * + أيقونة favicon. الوظائف نقية (Node قابلة للاختبار) بلا أي شبكة هنا؛
 * جلب الأيقونة يحدث في الطبقة المرئية (SiteChip) عبر FallbackImage.
 */

const FAVICON_ENDPOINT = 'https://www.google.com/s2/favicons?sz=64&domain='

/** خريطة مضيفات معروفة → اسم عرض ودّي (الأدق يغلب العام؛ المطابقة على المضيف كاملاً ثم اللاحقة) */
const HOST_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^console\.firebase\.google\.com$/i, 'Firebase Console'],
  [/^console\.cloud\.google\.com$/i, 'Google Cloud Console'],
  [/^(?:drive|docs|sheets|slides)\.google\.com$/i, 'Google Workspace'],
  [/^mail\.google\.com$/i, 'Gmail'],
  [/^(?:my\.)?account\.google\.com$/i, 'Google Account'],
  [/^(?:www\.)?google\.([a-z.]{2,7})$/i, 'Google'],
  [/^(?:www\.)?github\.com$/i, 'GitHub'],
  [/^gist\.github(?:usercontent)?\.com$/i, 'GitHub Gist'],
  [/^(?:www\.|m\.)?youtube\.com$/i, 'YouTube'],
  [/^youtu\.be$/i, 'YouTube'],
  [/^(?:www\.)?x\.com$/i, 'X'],
  [/^(?:www\.)?twitter\.com$/i, 'X (Twitter)'],
  [/^(?:www\.)?facebook\.com$/i, 'Facebook'],
  [/^(?:www\.)?instagram\.com$/i, 'Instagram'],
  [/^(?:www\.)?linkedin\.com$/i, 'LinkedIn'],
  [/^(?:www\.)?reddit\.com$/i, 'Reddit'],
  [/^(?:www\.)?medium\.com$/i, 'Medium'],
  [/^(?:www\.)?stackoverflow\.com$/i, 'Stack Overflow'],
  [/^(?:www\.)?developer\.mozilla\.org$/i, 'MDN Web Docs'],
  [/^(?:www\.)?wikipedia\.org$/i, 'Wikipedia'],
  [/^(?:www\.)?anthropic\.com$/i, 'Anthropic'],
  [/^(?:www\.)?claude\.ai$/i, 'Claude'],
  [/^console\.anthropic\.com$/i, 'Anthropic Console'],
  [/^platform\.openai\.com$/i, 'OpenAI Platform'],
  [/^(?:www\.)?openai\.com$/i, 'OpenAI'],
  [/^(?:www\.)?notion\.(?:so|site)$/i, 'Notion'],
  [/^(?:www\.)?figma\.com$/i, 'Figma'],
  [/^(?:www\.)?vercel\.com$/i, 'Vercel'],
  [/^(?:www\.)?netlify\.com$/i, 'Netlify'],
  [/^(?:www\.)?cloudflare\.com$/i, 'Cloudflare'],
  [/^workers\.dev$/i, 'Cloudflare Workers'],
  [/^(?:www\.)?firebase\.google\.com$/i, 'Firebase'],
  [/^(?:www\.)?npmjs\.com$/i, 'npm'],
  [/^(?:www\.)?microsoft\.com$/i, 'Microsoft'],
  [/^(?:login|outlook|live)\.microsoftonline?\.(?:com|com\.[a-z]{2,3})$/i, 'Microsoft'],
]

/** جزء مرئي ودّي من اسم نطاق مجرد (سطر وحرف أول كبير) */
const prettifyDomain = (brand: string): string =>
  brand
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

/**
 * اسم الموقع من رابط: خريطة المضيفين المعروفين أولاً، ثم اسم العلامة (SLD)
 * منسّق. لا يرمي — رابط غير قابل للتحليل يعيد نص الإدخال مقصوصاً.
 */
export const siteNameFromUrl = (raw: string): string => {
  const text = (raw ?? '').trim()
  let host = ''
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`)
    host = url.hostname.toLowerCase()
  } catch {
    return text.slice(0, 42) || text
  }
  for (const [pattern, name] of HOST_NAMES) {
    if (pattern.test(host)) {
      return name
    }
  }
  const parts = host.replace(/^www\./i, '').split('.').filter(Boolean)
  // نطاق بسيط a.tld → العلامة؛ نطاق مركب → آخر جزءين (brand.tld) مع تجاهل TLDs الحكومية المركبة
  const twoLevelTld = /^(?:com|net|org|gov|edu|co)\.[a-z]{2}$/i
  let brandIndex = parts.length >= 3 && twoLevelTld.test(parts.slice(-2).join('.')) ? parts.length - 3 : parts.length - 2
  if (brandIndex < 0) {
    brandIndex = 0
  }
  return prettifyDomain(parts[brandIndex] ?? host)
}

/** رابط أيقونة الموقع (favicon 64px) — الطبقة المرئية تتعامل مع فشل الشبكة بنفسها */
export const faviconUrlFor = (raw: string): string => {
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`)
    return `${FAVICON_ENDPOINT}${encodeURIComponent(url.hostname)}`
  } catch {
    return ''
  }
}
