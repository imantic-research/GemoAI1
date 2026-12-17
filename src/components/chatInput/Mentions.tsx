import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { Camera, FileText, ImagePlus, type LucideIcon } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss } from '../base/anchored.js'
import styles from './Mentions.module.css'

/**
 * Mentions.tsx — v2.14 (root cleanup, user order: «لما اعمل تبع @ وتفتح
 * deepResearch … حذف نضام و تصميم قديم»).
 *
 * The @-mention tools palette is RETIRED FROM THE ROOTS. Deep Research is not
 * a composer pick any more: the one switch is Settings → General → Web search
 * (Claude-style), plus explicit natural-language requests («ابحث» / «search» /
 * «deep research») which mentions.ts parses as text. What survives in this
 * file is exactly one thing: the «+» attachment menu (photo / document /
 * camera) that is unrelated to the palette being removed.
 */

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
