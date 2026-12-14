import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, ChevronDownIcon, BrainIcon } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  useProviders,
  setProviderDefaultModel,
  getActiveModelId,
  getActiveModelInfo,
  GEMO_CLOUD_PROVIDER_ID,
} from '../../services/providers/store.js'
import { supportsThinking } from '../../services/providers/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import styles from './ModelPicker.module.css'

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'thinking' }

/**
 * R11 (أمر المستخدم: «تبع اختيار نموذج غير و يصير في تبع صندوق تبع كتابه حطه
 * بي دقه جنب + و حسنه فتحه و فتح و تصميمي») — منتقي النموذج انتقل من رأس
 * الصفحة إلى داخل صندوق الكتابة نفسه، بجوار زر «+» مباشرة: رقاقة هادئة تحمل
 * اسم النموذج الحالي، تفتح قائمة عائمة فوق الصندوق (لا تغطي حقل الكتابة)
 * بنفس لغة لوحة «+» البصرية — صعود ناعم.
 *
 * v2.8 (أمر «المافذه لي تفتح مره مره كبيره صغر فيها و حسن فيها») —
 * القائمة صارت أخف وأصغر: عرض 284px، صفوف 5px، سقف ارتفاع 380px مع تمرير
 * داخلي للقوائم الطويلة — نفس البنية، حجم أقل، تفاصيل أدق.
 *
 * صف التفكير (DeepThink) يبقى ذيل القائمة بأيقونة الدماغ الحقيقية وحالة
 * On/Off — نفس سلوك v2.6 لكن في المكان الجديد الموحّد (مكتبي + جوال).
 */
export const ModelPicker = ({ positionAnchor }: { positionAnchor?: React.RefObject<HTMLDivElement | null> }) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const active = providers.find((item) => item.id === activeId)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  const isCloud = active ? active.id === GEMO_CLOUD_PROVIDER_ID : false
  const models = active
    ? isCloud
      ? [
          {
            id: 'super-gemo',
            name: t('modelGemoMaxName'),
            tag: t('modelGemoMaxTag'),
            desc: t('modelGemoMaxDesc'),
          },
          {
            id: 'gemo-free',
            name: t('modelGemoFlashName'),
            tag: t('modelGemoFlashTag'),
            desc: t('modelGemoFlashDesc'),
          },
          {
            id: 'gemo-lite',
            name: t('modelGemoLiteName'),
            tag: t('modelGemoLiteTag'),
            desc: t('modelGemoLiteDesc'),
          },
        ]
      : active.models
          .filter((model) => model.ready !== false)
          .slice(0, 8)
          .map((model) => ({ id: model.id, name: model.name, tag: '', desc: '' }))
    : []
  const currentId = getActiveModelId()
  const currentModelMeta = active ? (getActiveModelInfo(currentId) ?? undefined) : undefined
  const thinkingSupported = active ? supportsThinking(active, currentModelMeta) : false
  const measureKey = `${thinking}:${open}:${thinkingSupported}:${active?.id ?? ''}:${currentId}`
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: positionAnchor ?? anchorRef,
    side: 'top' as Side,
    align: 'start' as Align,
    offset: 10,
    /* v2.8 — سقف أدنى (380px بدل 460px): قائمة طويلة تمرّر داخلياً بدل
        أن تفتح نافذة ضخمة تملأ الشاشة (أمر «صغر فيها و حسن فيها»). */
    maxHeight: 380,
    minSpace: 220,
    measureKey,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setPendingClose())
  if (!active) return null

  const displayId =
    currentId === 'gemo-max' ? 'super-gemo' : currentId === 'gemo-flash' ? 'gemo-free' : currentId
  const current = models.find((model) => model.id === displayId)

  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    { kind: 'thinking' },
  ]

  const closeMenu = () => {
    setPendingClose()
    anchorRef.current?.focus()
  }

  const setPendingClose = () => {
    if (!open || closing) {
      return
    }
    setClosing(true)
    window.setTimeout(() => {
      setOpen(false)
      setClosing(false)
    }, 110)
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
    } else if (thinkingSupported) {
      setThinking(!thinking)
    }
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + rows.length) % rows.length)
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const row = rows[highlight]
      if (row) {
        activateRow(row)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
    }
  }

  useEffect(() => {
    if (open) {
      setHighlight(0)
    }
  }, [open])

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('modelSelectorLabel')}${current ? `: ${current.name}` : ''}`}
        title={t('modelSelectorLabel')}
        onClick={() => {
          if (open) {
            setPendingClose()
          } else {
            setOpen(true)
          }
        }}
      >
        <span className={styles.triggerLabel}>{current?.name ?? active.name}</span>
        <ChevronDownIcon className={clsx(styles.chevron, open && styles.chevronOpen)} aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={clsx(styles.menu, closing && styles.menuClosing)}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modelSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              <div className={styles.menuSection} aria-hidden>
                {t('modelSectionModels')}
              </div>
              <div className={styles.menuList}>
                {rows.map((row, index) => {
                  if (row.kind === 'model') {
                    const selected = row.id === displayId
                    return (
                      <button
                        key={row.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={clsx(
                          styles.option,
                          selected && styles.optionSelected,
                          index === highlight && !selected && styles.optionHighlight
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activateRow(row)}
                      >
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{row.name}</span>
                            {row.tag ? (
                              <span
                                className={clsx(
                                  styles.optionTag,
                                  (row.id === 'super-gemo' || row.id === 'gemo-max') && styles.optionTagMax,
                                  (row.id === 'gemo-free' || row.id === 'gemo-flash') && styles.optionTagFlash,
                                  row.id === 'gemo-lite' && styles.optionTagLite
                                )}
                              >
                                {row.tag}
                              </span>
                            ) : null}
                          </span>
                          {row.desc ? <span className={styles.optionDesc}>{row.desc}</span> : null}
                        </span>
                        <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                          <CheckIcon className={styles.checkDraw} aria-hidden />
                        </span>
                      </button>
                    )
                  }
                  return (
                    <span key="thinking-sep" className={styles.thinkingWrap}>
                      <span className={styles.menuDivider} aria-hidden />
                      <button
                        type="button"
                        role="option"
                        aria-selected={thinking}
                        aria-disabled={!thinkingSupported}
                        className={clsx(
                          styles.option,
                          styles.optionCompact,
                          index === highlight && styles.optionHighlight
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activateRow(row)}
                      >
                        <span className={clsx(styles.optionGlyph, thinking && thinkingSupported && styles.optionGlyphOn)}>
                          <BrainIcon aria-hidden />
                        </span>
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{t('modelThinkingItem')}</span>
                          </span>
                          {!thinkingSupported ? (
                            <span className={styles.optionDesc}>{t('modelThinkingUnsupported')}</span>
                          ) : null}
                        </span>
                        <span
                          className={clsx(
                            styles.optionState,
                            thinking && thinkingSupported && styles.optionStateOn
                          )}
                        >
                          {!thinkingSupported ? '' : thinking ? t('thinkingStateOn') : t('thinkingStateOff')}
                        </span>
                      </button>
                    </span>
                  )
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
