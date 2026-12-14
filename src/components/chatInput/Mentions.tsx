import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { Camera, FileText, ImagePlus, Telescope, type LucideIcon } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss } from '../base/anchored.js'
import type { ComposerToolId } from '../../services/chat/mentionTypes.js'
import styles from './Mentions.module.css'

export type { ComposerToolId }

export type ComposerTool = {
  id: ComposerToolId
  token: string
  nameKey: TranslationKey
  descKey: TranslationKey
  color: string
  iconBg: string
  sendToken: string | null
  Icon: LucideIcon
}

export const COMPOSER_TOOLS: Record<ComposerToolId, ComposerTool> = {
  image: {
    id: 'image',
    token: 'image',
    nameKey: 'toolNameImage',
    descKey: 'toolDescImage',
    color: '#6558D9',
    iconBg: '#E9E7FF',
    sendToken: '@image',
    Icon: ImagePlus,
  },
  deepresearch: {
    id: 'deepresearch',
    token: 'deepresearch',
    nameKey: 'toolNameDeepResearch',
    descKey: 'toolDescDeepResearch',
    color: '#2789D5',
    iconBg: '#E2F2FF',
    sendToken: '@deepresearch',
    Icon: Telescope,
  },
}

export const COMPOSER_TOOL_LIST: ComposerTool[] = [
  COMPOSER_TOOLS.image,
  COMPOSER_TOOLS.deepresearch,
]

export const ToolGlyph = ({ id, size = 20 }: { id: ComposerToolId; size?: number }) => {
  const Icon = COMPOSER_TOOLS[id].Icon
  return <Icon size={size} strokeWidth={1.6} aria-hidden />
}

/** نوع مرفق قائمة «+» — v2.8 (أمر «رح تصير photo and document and camera»). */
export type AttachKind = 'photo' | 'document' | 'camera'

/**
 * v2.8 (أمر المستخدم: «تبع + لما اضغط عليها … رح تصير photo and document and
 * camera … الصوره تبع جهاز مش يعني يصور … تسهل انه يفتح بي سرعه تبع الصور
 * في الجهاز وبي دقه تصميم») — قائمة «+» صارت ثلاثة مسارات إرفاق واضحة:
 *
 *  - Photos: منتقي صور النظام (accept="image/*" بلا capture) — يفتح معرض
 *    الجهاز مباشرة، أسرع مسار للصور، ويقبل تحديداً متعدداً.
 *  - Documents: منتقي المستندات (كل الامتدادات المدعومة + .zip) — نفس
 *    سلوك الرفع القديم كاملاً.
 *  - Camera: الكاميرا مباشرة (capture="environment") — صورة واحدة تُرفق
 *    لحظة تصويرها.
 *
 * التصميم: نفس لغة الصفوف المرجعية (أيقونة 17px بلا صندوق + اسم + وصف
 * رمادي في نفس السطر)، مع لون مميز لكل مسار (برتقالي/بنفسجي/أزرق) —
 * الطلب «بي دقه تصميم و حسن فيه».
 */
export const PlusToolsPopover = ({
  anchor,
  positionAnchor,
  closing = false,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>
  /** PromptBox v3: مرساة التموضع (الصندوق كله) — القائمة تطفو فوق
   * الصندوق نفسه بلا تغطية حقل الكتابة (أصل شكوى «تداخل تصميم»). */
  positionAnchor?: React.RefObject<HTMLDivElement | null>
  closing?: boolean
  onPick: (kind: AttachKind) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const [activeIndex, setActiveIndex] = useState(0)
  // v0.6.1 second pass / PromptBox v3: القائمة ترتفع فوق **الصندوق كله**
  // (مرساة التموضع = غلاف الصندوق) لا فوق زر + وحده — فلا تغطي حقل
  // الكتابة أبداً؛ مسافة غير كافية → تُقلب تحت الصندوق تلقائياً.
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(
    true,
    {
      anchor: positionAnchor ?? anchor,
      side: 'top',
      align: 'start',
      offset: 10,
      maxHeight: 380,
      minSpace: 220,
    }
  )
  useDismiss(true, [anchor, floatingRef], onClose, { captureEscape: true })

  const focusOnMount = useRef<() => void>(() => {})
  focusOnMount.current = () => floatingRef.current?.focus({ preventScroll: true })
  useEffect(() => {
    focusOnMount.current()
  }, [])

  const rows = useMemo<{
    id: AttachKind
    name: string
    desc: string
    color: string
    Icon: LucideIcon
  }[]>(
    () => [
      {
        id: 'photo',
        name: t('attachPhoto'),
        desc: t('attachPhotoDesc'),
        color: '#C2410C',
        Icon: ImagePlus,
      },
      {
        id: 'document',
        name: t('attachDocument'),
        desc: t('attachDocumentDesc'),
        color: '#6558D9',
        Icon: FileText,
      },
      {
        id: 'camera',
        name: t('attachCamera'),
        desc: t('attachCameraDesc'),
        color: '#2789D5',
        Icon: Camera,
      },
    ],
    [t]
  )
  const select = (index: number) => {
    const row = rows[index]
    if (!row) {
      return
    }
    onPick(row.id)
    onClose()
  }
  return createPortal(
    <div
      ref={floatingRef as React.RefObject<HTMLDivElement>}
      className={clsx(styles.palette, closing && styles.paletteClosing)}
      style={anchoredFloatingStyle(position)}
      role="listbox"
      aria-label={t('plusToolsLabel')}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex((index) => (index + 1) % rows.length)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex((index) => (index - 1 + rows.length) % rows.length)
        } else if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          select(activeIndex)
        }
      }}
    >
      {rows.map((row, index) => (
        <button
          key={row.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={clsx(styles.toolRow, index === activeIndex && styles.toolRowActive)}
          style={{ animationDelay: `${40 + index * 28}ms` }}
          onMouseEnter={() => setActiveIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => select(index)}
        >
          {}
          <span className={clsx(styles.toolIcon, styles[`ti_${row.id}`])} style={{ color: row.color }}>
            <row.Icon size={20} strokeWidth={1.6} aria-hidden />
          </span>
          <span className={styles.toolText}>
            <span className={styles.toolName}>{row.name}</span>
            <span className={styles.toolDesc}>{row.desc}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body
  )
}

export type MentionState = {
  query: string
  start: number
  end: number
} | null

export const readMentionState = (text: string, caret: number): MentionState => {
  if (caret === 0) {
    return null
  }
  const before = text.slice(0, caret)
  const match = /@([a-zA-Z]*)$/.exec(before)
  if (!match) {
    return null
  }
  return { query: match[1].toLowerCase(), start: caret - match[1].length - 1, end: caret }
}

export const filterTools = (query: string): ComposerTool[] => {
  if (!query) {
    return COMPOSER_TOOL_LIST
  }
  const starts = COMPOSER_TOOL_LIST.filter((tool) => tool.token.startsWith(query))
  const includes = COMPOSER_TOOL_LIST.filter(
    (tool) => !tool.token.startsWith(query) && tool.token.includes(query)
  )
  return [...starts, ...includes]
}

export const mentionColorOf = (token: string): string => {
  const tool = COMPOSER_TOOL_LIST.find((item) => `@${item.token}` === token.toLowerCase())
  if (tool) {
    return tool.color
  }
  const legacy: Record<string, string> = {
    '@plan': '#22c55e',
    '@tools': '#f59e0b',
    '@agent': '#3964fe',
    '@research': '#2789D5',
    '@web': '#2789D5',
    '@img': '#6558D9',
    '@plugin': '#24965C',
  }
  return legacy[token.toLowerCase()] ?? '#3964fe'
}

export const ToolsPalette = ({
  tools,
  activeIndex,
  position,
  closing = false,
  onHover,
  onSelect,
  onClose,
}: {
  tools: ComposerTool[]
  activeIndex: number
  position: { bottom: number; left: number; width?: number } | null
  closing?: boolean
  onHover: (index: number) => void
  onSelect: (tool: ComposerTool) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const paletteRef = useRef<HTMLDivElement>(null)
  useDismiss(true, [paletteRef], onClose, { captureEscape: false })
  if (position === null || tools.length === 0) {
    return null
  }
  return createPortal(
    <div
      ref={paletteRef}
      className={clsx(styles.palette, closing && styles.paletteClosing)}
      style={{ left: position.left, bottom: position.bottom, width: position.width }}
      role="listbox"
      aria-label="@"
    >
      {tools.map((tool, index) => (
        <button
          key={tool.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={clsx(styles.toolRow, index === activeIndex && styles.toolRowActive)}
          style={{ animationDelay: `${40 + index * 28}ms` }}
          onMouseEnter={() => onHover(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(tool)}
        >
          <span className={clsx(styles.toolIcon, styles[`ti_${tool.id}`])} style={{ color: tool.color }}>
            <ToolGlyph id={tool.id} />
          </span>
          <span className={styles.toolText}>
            <span className={styles.toolName}>{t(tool.nameKey)}</span>
            <span className={styles.toolDesc}>{t(tool.descKey)}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body
  )
}

export const useMentionIndex = (toolCount: number): [number, (index: number) => void] => {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    setIndex(0)
  }, [toolCount])
  const clamp = (next: number) => setIndex(Math.max(0, Math.min(toolCount - 1, next)))
  return [Math.min(index, Math.max(0, toolCount - 1)), clamp]
}
