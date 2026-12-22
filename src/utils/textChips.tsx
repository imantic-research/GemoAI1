import { Globe, Mail } from '../components/base/lucideMood.js'
import type { ReactNode } from 'react'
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
    if (raw.startsWith('@') && /^[A-Za-z]+$/.test(raw.slice(1))) {
      kind = 'mention'
    } else if (raw.includes('@')) {
      kind = 'email'
    } else {
      kind = 'url'
    }
    segments.push({ kind, text: raw })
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
    const siteName = siteNameFromUrl(segment.text)
    const iconUrl = faviconUrlFor(segment.text)
    return (
      <a
        className="rich-chip rich-chip-site"
        href={segment.text.startsWith('www.') ? `https://${segment.text}` : segment.text}
        target="_blank"
        rel="noreferrer"
        title={segment.text}
        aria-label={`${siteName} — ${segment.text}`}
        dir="ltr"
        onClick={(event) => event.stopPropagation()}
      >
        {iconUrl ? (
          <img className="rich-chip-site-icon" src={iconUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.style.display = 'none' }} />
        ) : (
          <Globe size={12} strokeWidth={1.8} aria-hidden />
        )}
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
