/**
 * v1.45.0 · Text Chips（用户规格 «مثل صوره هذه هيك تضهر بي لون و دقيق»）：
 * 文本内联芯片的分词与渲染 —— 一套分词器，两处消费：
 * - Composer 镜像层（ChatInput）：零位移着色（无 padding —— textarea 原生光标
 *   与镜像层逐字符对齐，绝不能加内边距）；
 * - 已发送用户消息气泡（UserMessage）：富芯片（图标 + 底色 + 描边，半透明
 *   —— 用户一眼认出「这条已发送」）。
 * 分词优先级：email（含 @ 的完整地址）> mention（独立 @token，前邻必须是
 * 行首/空白，绝不吞 email）> URL（协议 / www / 保守 TLD 白名单）。
 * 不做任何「自绘图标」—— 图标一律 lucide-react。
 *
 * v1.46.0（用户规格 «لازم تضهر فقط ايقون موقع و اسمه مش لينك و كمان اسمه بي ازرق»）：
 * URL 富芯片不再显示蓝色原始链接 —— 换成站点身份芯片：favicon + 站点名
 * （siteNameFromUrl），中性色（继承气泡文字色），点击仍打开原链接；
 * 原始 URL 保留在 title/aria。email 芯片保留品牌色（收件人身份无「蓝色链接」歧义）。
 */
import { Globe, Mail } from 'lucide-react'
import type { ReactNode } from 'react'
import { mentionColorOf } from '../components/chatInput/Mentions.js'
import { faviconUrlFor, siteNameFromUrl } from './siteName.js'

export type TextChipKind = 'text' | 'mention' | 'url' | 'email'

export type TextChipSegment = {
  kind: TextChipKind
  text: string
}

const CHIP_TOKEN_RE = new RegExp(
  [
    // email：user@host.tld（@ 两侧无空白）
    '[^\\s@<>“”«»\\[\\]{}（）《》]+@[^\\s@<>“”«»\\[\\]{}（）《》]+\\.[A-Za-z]{2,}',
    // mention：独立 @token（前邻必须是行首或空白 —— 绝不命中 email 的 @ 段）
    '(?<=^|[\\s（）《》“”«»])@[A-Za-z]+',
    // URL：协议或 www
    'https?://[^\\s<>“”«»\\[\\]{}（）《》]+|www\\.[^\\s<>“”«»\\[\\]{}（）《》]+',
    // URL：保守 TLD 白名单（裸域名 —— 永不误伤 readme.md / app.tsx 这类文件名）
    '(?:[a-z0-9][a-z0-9-]*\\.)+(?:com|net|org|io|dev|ai|app|co|me|edu|gov|info|xyz|online|site|tech|store|shop|cloud|news|page|art|design|media|blog|us|uk|eg|sa|fm|tv|gg|so|sh)(?:/[^\\s<>“”«»\\[\\]{}（）《》]*)?',
  ].join('|'),
  'gi'
)

/** 把文本切成 普通段 / mention / url / email（保持索引不漂移，镜像层直接可用） */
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
      // 防御：空匹配会让 exec 原地打转
      CHIP_TOKEN_RE.lastIndex += 1
    }
  }
  if (cursor < text.length) {
    segments.push({ kind: 'text', text: text.slice(cursor) })
  }
  return segments
}

/** Composer 使用的链接 / 邮箱品牌色（mention 色沿用 Mentions.mentionColorOf） */
export const CHIP_COLORS = {
  url: '#2789D5',
  email: '#0891b2',
} as const

/** 镜像层着色色值：mention 走 Mentions 映射，url / email 固定品牌色 */
export const chipColorOf = (segment: TextChipSegment): string => {
  if (segment.kind === 'mention') {
    return mentionColorOf(segment.text)
  }
  return segment.kind === 'email' ? CHIP_COLORS.email : CHIP_COLORS.url
}

/** 富芯片（已发送气泡 / 只读文本用）：图标 + 底色 + 描边；translucent 传 true = 已发送半透明态。
 *  v1.46.0：URL 芯片 = favicon + 站点名（中性色，非蓝色链接）；网络失败回落 Globe 图标。 */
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
