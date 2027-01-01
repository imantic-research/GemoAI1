import { Globe, Mail } from '../components/base/lucideMood.js'
import { useState, type ReactNode } from 'react'
import { faviconUrlFor, siteNameFromUrl } from './siteName.js'

export type TextChipKind = 'text' | 'mention' | 'url' | 'email'

export type TextChipSegment = {
  kind: TextChipKind
  text: string
}

const CHIP_TOKEN_RE = new RegExp(
  [
    '[^\\s@<>“”«»\\[\\]{}（）《》]+@[^\\s@<>“”«»\\[\\]{}（）《》]+\\.[A-Za-z]{2,}',
    '(?<=^|[\\s（）《》“”«»])@[A-Za-z]+',
    'https?://[^\\s<>“”«»\\[\\]{}（）《》]+|www\\.[^\\s<>“”«»\\[\\]{}（）《》]+',
    '(?:[a-z0-9][a-z0-9-]*\\.)+(?:com|net|org|io|dev|ai|app|co|me|edu|gov|info|xyz|online|site|tech|store|shop|cloud|news|page|art|design|media|blog|us|uk|eg|sa|fm|tv|gg|so|sh)(?:/[^\\s<>“”«»\\[\\]{}（）《》]*)?',
  ].join('|'),
  'gi'
)

const TRAILING_URL_PUNCT_RE = /[.,;:!?)]+$/

export const normalizeUrlToken = (raw: string): string | null => {
  const cleaned = raw.trim().replace(TRAILING_URL_PUNCT_RE, '')
  if (!cleaned) {
    return null
  }
  const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return null
    }
    return candidate
  } catch {
    return null
  }
}

export const parseTextChips = (text: string): TextChipSegment[] => {
  const segments: TextChipSegment[] = []
  let cursor = 0
  let match: RegExpExecArray | null
  CHIP_TOKEN_RE.lastIndex = 0
  while ((match = CHIP_TOKEN_RE.exec(text)) !== null) {
    if (match.index > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, match.index) })
    }
    const raw = match[0]
    let kind: TextChipKind
    let token = raw
    let trailing = ''
    if (raw.startsWith('@') && /^[A-Za-z]+$/.test(raw.slice(1))) {
      kind = 'mention'
    } else if (raw.includes('@')) {
      kind = 'email'
    } else {
      kind = 'url'
      const punct = TRAILING_URL_PUNCT_RE.exec(raw)
      if (punct) {
        trailing = punct[0]
        token = raw.slice(0, raw.length - trailing.length)
      }
    }
    segments.push({ kind, text: token })
    if (trailing) {
      segments.push({ kind: 'text', text: trailing })
    }
    cursor = match.index + raw.length
    if (raw.length === 0) {
      CHIP_TOKEN_RE.lastIndex += 1
    }
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) })
  }
  return segments
}

/**
 * Extracts completed http(s)/www/domain URLs from pasted or typed composer text
 * into clean deduplicated URL strings while leaving non-URL prose intact.
 */
export const extractUrlsFromText = (
  source: string,
  options?: { requireBoundary?: boolean }
): { urls: string[]; rest: string } => {
  const urls: string[] = []
  const seen = new Set<string>()
  const parts: string[] = []
  const segments = parseTextChips(source)
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!
    if (seg.kind === 'url') {
      const next = segments[i + 1]
      const atEnd = i === segments.length - 1
      const hasTrailingSpace = next ? /^\s/.test(next.text) : false
      const normalized =
        !options?.requireBoundary || !atEnd || hasTrailingSpace
          ? normalizeUrlToken(seg.text)
          : null
      if (normalized && (!options?.requireBoundary || !atEnd || hasTrailingSpace)) {
        if (!seen.has(normalized)) {
          seen.add(normalized)
          urls.push(normalized)
        }
        continue
      }
    }
    parts.push(seg.text)
  }
  if (urls.length === 0) {
    return { urls: [], rest: source }
  }
  // Remove orphaned leading/trailing whitespace left behind after extracting URLs,
  // while preserving intentional spaces when typing inline.
  let rest = parts.join('')
  rest = rest.replace(/[ \t]{2,}/g, ' ')
  if (!options?.requireBoundary) {
    rest = rest.trim()
  } else {
    rest = rest.replace(/^[ \t]+/, '')
  }
  return { urls, rest }
}

export const CHIP_COLORS = {
  url: '#2789D5',
  email: '#0891b2',
} as const

/** v2.14 — لون وسم @ النصي أثناء الكتابة (انتقل هنا مع إزالة لوحة الأوسمة
 *  من الجذور): نفس ألوان النواة للنص المعروف — @deepresearch أزرق البحث
 *  العميق و@web/@research أزرق الويب و@tools كهرماني، وغيرها لون النص
 *  الأساسي المعتمد. */
const mentionColorOf = (token: string): string => {
  const textTokens: Record<string, string> = {
    '@deepresearch': '#2789D5',
    '@tools': '#f59e0b',
    '@tool': '#f59e0b',
    '@web': '#2789D5',
    '@research': '#2789D5',
  }
  return textTokens[token.toLowerCase()] ?? '#3964fe'
}

export const chipColorOf = (segment: TextChipSegment): string => {
  if (segment.kind === 'mention') {
    return mentionColorOf(segment.text)
  }
  return segment.kind === 'email' ? CHIP_COLORS.email : CHIP_COLORS.url
}

export const SiteFavicon = ({ url, className, size = 12 }: { url: string; className?: string; size?: number }) => {
  const [failed, setFailed] = useState(false)
  const iconUrl = faviconUrlFor(url)
  if (!iconUrl || failed) {
    return <Globe size={size} strokeWidth={1.85} aria-hidden />
  }
  return (
    <img
      className={className}
      src={iconUrl}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  )
}

export const RichChip = ({
  segment,
  translucent = false,
}: {
  segment: TextChipSegment
  translucent?: boolean
}): ReactNode => {
  const color = chipColorOf(segment)
  if (segment.kind === 'mention') {
    return (
      <span className="rich-chip rich-chip-mention" style={{ color }} data-translucent={translucent}>
        {segment.text}
      </span>
    )
  }
  if (segment.kind === 'url') {
    const href = normalizeUrlToken(segment.text) ?? (segment.text.startsWith('www.') ? `https://${segment.text}` : segment.text)
    const siteName = siteNameFromUrl(href)
    return (
      <a
        className="rich-chip rich-chip-site"
        href={href}
        target="_blank"
        rel="noreferrer"
        title={href}
        aria-label={`${siteName} — ${href}`}
        dir="ltr"
        onClick={(event) => event.stopPropagation()}
      >
        <SiteFavicon url={href} className="rich-chip-site-icon" size={12} />
        <span className="rich-chip-text">{siteName}</span>
      </a>
    )
  }
  const Icon = Mail
  return (
    <span className="rich-chip" style={{ color }} data-translucent={translucent} dir="ltr">
      <Icon size={12} strokeWidth={1.8} aria-hidden />
      <span className="rich-chip-text">{segment.text}</span>
    </span>
  )
}
