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
import styles from './ModelSelectorTop.module.css'

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'thinking' }

export const ModelSelectorTop = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const active = providers.find((item) => item.id === activeId)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  // الجولة 10 — إصلاح «الشريحة المقصوصة»: عند تفعيل DeepThink والقائمة مفتوحة
  // ينمو المحتوى (~85px شرائح قوة التفكير) لكن القياس القديم يبقى → الشريحة
  // تحت طيّ التمرير. الحسابات الصافية رُفعت فوق الخطافات وmeasureKey يجبر
  // إعادة القياس كلما تغيّر المحتوى الفعلي للقائمة.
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
    anchor: anchorRef,
    side: 'bottom' as Side,
    align: 'start' as Align,
    offset: 6,
    maxHeight: 460,
    measureKey,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))
  if (!active) return null

  const displayId =
    currentId === 'gemo-max' ? 'super-gemo' : currentId === 'gemo-flash' ? 'gemo-free' : currentId
  const current = models.find((model) => model.id === displayId)

  /** صفوف اللوحة المسطّحة للتنقل بلوحة المفاتيح (نماذج + DeepThink) — قوة التفكير
      أصبحت شرائح مدمجة تحتها (الجولة 10، المرجع: منزلق Effort داخل القائمة) */
  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    { kind: 'thinking' },
  ]

  const closeMenu = () => {
    setOpen(false)
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
      anchorRef.current?.focus()
    } else if (thinkingSupported) {
      setThinking(!thinking)
    }
  }

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[highlight]
      if (row) {
        activateRow(row)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
      anchorRef.current?.focus()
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
        onClick={() => setOpen((value) => !value)}
      >
        {}
        <span className={styles.triggerLabel}>{current?.name ?? active.name}</span>
        <ChevronDownIcon className={styles.chevron} aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={styles.menu}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modelSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              {
}
              <div className={styles.menuSection} aria-hidden>{t('modelSectionModels')}</div>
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
                  if (row.kind === 'thinking') {
                    return (
                      <span key="thinking-sep">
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
                          <span className={styles.optionGlyph}>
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
                  }
                  return null
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
