import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckIcon,
  ChevronDownIcon,
  BrainIcon,
  ZapIcon,
  ChevronRightIcon,
} from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import {
  useProviders,
  setProviderDefaultModel,
  setModelEffort,
  useModelEfforts,
  getActiveModelId,
  getActiveModelInfo,
  GEMO_CLOUD_PROVIDER_ID,
} from '../../services/providers/store.js'
import { supportsThinking, getSupportedEfforts, type EffortLevel } from '../../services/providers/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import styles from './ModelSelectorTop.module.css'

const effortLabelKey = (level: EffortLevel) =>
  level === 'minimal'
    ? ('modelEffortMinimal' as const)
    : level === 'low'
      ? ('modelEffortLow' as const)
      : level === 'medium'
        ? ('modelEffortMedium' as const)
        : ('modelEffortHigh' as const)

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'thinking' }
  | { kind: 'effort' }

export const ModelSelectorTop = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const active = providers.find((item) => item.id === activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [effortOpen, setEffortOpen] = useState(false)
  const [effortHighlight, setEffortHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const effortRowRef = useRef<HTMLButtonElement | null>(null)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'bottom' as Side,
    align: 'start' as Align,
    offset: 6,
    maxHeight: 440,
  })
  const {
    floatingRef: effortFloatingRef,
    position: effortPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(effortOpen, {
    anchor: effortRowRef,
    placement: 'right' as const,
    horizontalFrom: floatingRef,
    offset: 6,
  })
  const effortOpenRef = useRef(false)
  effortOpenRef.current = effortOpen
  useDismiss(open, [anchorRef, floatingRef, effortFloatingRef], () => {
    if (effortOpenRef.current) {
      setEffortOpen(false)
      return
    }
    setOpen(false)
  })
  useDismiss(effortOpen, [effortRowRef, effortFloatingRef], () => setEffortOpen(false))
  if (!active) return null

  const isCloud = active.id === GEMO_CLOUD_PROVIDER_ID
  const models = isCloud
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
  const currentId = getActiveModelId()
  const displayId =
    currentId === 'gemo-max' ? 'super-gemo' : currentId === 'gemo-flash' ? 'gemo-free' : currentId
  const current = models.find((model) => model.id === displayId)

  const currentModelMeta = getActiveModelInfo(currentId) ?? undefined
  const thinkingSupported = supportsThinking(active, currentModelMeta)
  const supportedEfforts = active && currentModelMeta ? getSupportedEfforts(active.id, currentModelMeta) : []
  const currentEffort = effortMap[`${active.id}::${currentId}`]
  const activeLevel =
    currentEffort !== undefined && supportedEfforts.includes(currentEffort) ? currentEffort : undefined

  /** صفوف اللوحة المسطّحة للتنقل بلوحة المفاتيح (نماذج + DeepThink + قوة) */
  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    { kind: 'thinking' },
    ...(thinking && thinkingSupported && supportedEfforts.length > 0 ? [{ kind: 'effort' as const }] : []),
  ]

  const closeMenu = () => {
    setOpen(false)
    setEffortOpen(false)
  }

  const effortChoices: (EffortLevel | undefined)[] = [undefined, ...supportedEfforts]

  const selectEffort = (level: EffortLevel | undefined) => {
    setModelEffort(active.id, currentId, level)
    closeMenu()
    anchorRef.current?.focus()
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
      anchorRef.current?.focus()
    } else if (row.kind === 'thinking') {
      if (thinkingSupported) {
        setThinking(!thinking)
      }
    } else {
      setEffortOpen((value) => !value)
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

  const onEffortKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setEffortHighlight((value) => (value + delta + effortChoices.length) % effortChoices.length)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const level = effortChoices[effortHighlight]
      selectEffort(level)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setEffortOpen(false)
      effortRowRef.current?.focus()
    }
  }

  useEffect(() => {
    if (open) {
      setHighlight(0)
      setEffortOpen(false)
    }
  }, [open])

  useEffect(() => {
    if (effortOpen) {
      setEffortHighlight(Math.max(0, effortChoices.indexOf(activeLevel)))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effortOpen])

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
                  return (
                    <span key="effort-wrap">
                      <button
                        type="button"
                        ref={effortRowRef}
                        role="option"
                        aria-expanded={effortOpen}
                        className={clsx(
                          styles.option,
                          styles.optionCompact,
                          index === highlight && styles.optionHighlight,
                          effortOpen && styles.optionEffortOpen
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activateRow(row)}
                      >
                        <span className={styles.optionGlyph}>
                          <ZapIcon aria-hidden />
                        </span>
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{t('modelEffortLabel')}</span>
                          </span>
                        </span>
                        <span className={styles.optionState}>
                          {activeLevel !== undefined ? t(effortLabelKey(activeLevel)) : t('modelEffortAuto')}
                          <ChevronRightIcon className={clsx(styles.effortChevron, effortOpen && styles.effortChevronOpen)} aria-hidden />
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
      {}
      {open && effortOpen && active && currentId
        ? createPortal(
            <div
              ref={(node) => {
                effortFloatingRef.current = node
                if (node && !node.contains(document.activeElement)) {
                  node.focus()
                }
              }}
              className={styles.effortPopover}
              style={anchoredFloatingStyle(effortPosition)}
              role="radiogroup"
              aria-label={t('modelEffortLabel')}
              tabIndex={-1}
              onKeyDown={onEffortKeyDown}
            >
              {effortChoices.map((level, choiceIndex) => (
                <button
                  key={level ?? 'auto'}
                  type="button"
                  role="radio"
                  aria-checked={activeLevel === level}
                  className={clsx(
                    styles.effortOption,
                    activeLevel === level && styles.effortOptionSelected,
                    choiceIndex === effortHighlight && styles.effortOptionHighlight
                  )}
                  onMouseEnter={() => setEffortHighlight(choiceIndex)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectEffort(level)}
                >
                  {level === undefined ? t('modelEffortAuto') : t(effortLabelKey(level))}
                  {activeLevel === level ? <CheckIcon size={14} aria-hidden /> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
