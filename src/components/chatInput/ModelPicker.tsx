import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, ChevronRightIcon } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  useProviders,
  refreshProviderModels,
  setProviderDefaultModel,
  getActiveModelId,
  getActiveModelInfo,
  useDisabledModels,
  useModelEfforts,
  GEMO_CLOUD_PROVIDER_ID,
} from '../../services/providers/store.js'
import { isChatCapableModel } from '../../services/providers/modelModality.js'
import {
  EFFORT_LEVEL_KEYS,
  canDisableThinking,
  getSupportedEfforts,
  supportsThinking,
} from '../../services/reasoning/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  closeComposerPanel,
  setComposerPanel,
  toggleComposerPanel,
  useComposerPanel,
} from './composerPanelState.js'
import styles from './ModelPicker.module.css'

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'effort' }
  | { kind: 'thinking' }

/**
 * v-next — منتقي النموذج صار لوحة داخلية داخل الـ composer:
 * زر الاسم يفتح/يقفل لوحة تتمدد داخل الصندوق بحركة سلايد (grid 0fr → 1fr)،
 * بلا نافذة عائمة على document.body وبلا إطار منفصل — المحتوى ينزلق داخل
 * بطاقة الإدخال نفسها. صف «Effort ›» يبدّل اللوحة الداخلية إلى لوحة الجهد،
 * وصف Thinking بمفتاح تبديل حقيقي كما كان.
 */
export const ModelPicker = ({ positionAnchor }: { positionAnchor?: React.RefObject<HTMLDivElement | null> }) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const disabledMap = useDisabledModels((state) => state.map)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const panel = useComposerPanel((state) => state.panel)
  const panelOpen = useComposerPanel((state) => state.open)
  const slot = useComposerPanel((state) => state.slot)
  const open = panelOpen && panel === 'model'
  const [highlight, setHighlight] = useState(0)
  /* v3.8.0 — موجة دخول الصفوف تعمل في أول لحظة من الفتح فقط (menuEntering)،
     ثم يُرفع الصنف كي لا تعيد كل صف حركته عند كل حرف في البحث. */
  const [entering, setEntering] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  const active = providers.find((item) => item.id === activeId)
  const isCloud = active ? active.id === GEMO_CLOUD_PROVIDER_ID : false
  const currentId = getActiveModelId()
  const currentModelMeta = active ? (getActiveModelInfo(currentId) ?? undefined) : undefined
  const models = active
    ? (() => {
        /* v3.0 — نفس المسار لكل المزوّدين بما فيهم Gemo Cloud: النماذج
           المكتشفة الحية (الثلاثة من الووركر) مع وسم الرؤية لمن يدعمها.
           النماذج غير الصالحة للمحادثة تُستبعد إن وُجد بديل. */
        const disabledSet = new Set(disabledMap[active.id] ?? [])
        const ready = active.models.filter(
          (model) => model.ready !== false && (!disabledSet.has(model.id) || model.id === currentId)
        )
        const chat = ready.filter((model) => isChatCapableModel(model))
        const pool = chat.length > 0 ? chat : ready
        const list = pool.map((model) => ({
          id: model.id,
          name: model.name || model.id,
          tag: model.inputModalities?.includes('image') ? t('modelTagVision') : '',
          desc: '',
        }))
        if (currentId && !list.some((model) => model.id === currentId)) {
          list.unshift({
            id: currentId,
            name: currentModelMeta?.name || currentId,
            tag: '',
            desc: '',
          })
        }
        return list
      })()
    : []
  const capabilityContext = active
    ? { providerKind: active.kind, baseUrl: active.baseUrl }
    : undefined
  const thinkingSupported = active ? supportsThinking(active, currentModelMeta) : false
  const thinkingCanDisable =
    active && currentModelMeta
      ? canDisableThinking(active.id, currentModelMeta, capabilityContext)
      : true
  /* Effective state: a model with no off switch keeps reasoning on even when
     the user switch is off. The UI never claims thinking is off in that case. */
  const effectiveThinking = thinkingSupported && (thinking || !thinkingCanDisable)
  const supportedEfforts =
    active && currentModelMeta
      ? getSupportedEfforts(active.id, currentModelMeta, capabilityContext)
      : []
  const currentEffort = active && currentId ? effortMap[`${active.id}::${currentId}`] : undefined
  const activeEffort =
    currentEffort !== undefined && supportedEfforts.includes(currentEffort)
      ? currentEffort
      : undefined
  /* الجهد تابع للتفكير: بلا تفكير مفعّل لا يظهر صف Effort. */
  const effortAvailable = effectiveThinking && supportedEfforts.length > 0
  const effortLabel = activeEffort
    ? t(EFFORT_LEVEL_KEYS[activeEffort] as TranslationKey)
    : t('modelEffortAuto')
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const autoRefreshRef = useRef<string | null>(null)
  const showSearch = models.length > 8
  const needle = query.trim().toLowerCase()
  const visibleModels =
    needle && showSearch
      ? models.filter(
          (model) =>
            model.name.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle)
        )
      : models

  /* مزوّد بلا نماذج بعد: عند فتح القائمة نجلبها مرة واحدة تلقائياً
     بدل إظهار قائمة فارغة بلا سبب مفهوم. */
  useEffect(() => {
    if (!open || !active || isCloud || models.length > 0 || !active.apiKey) {
      return
    }
    if (autoRefreshRef.current === active.id) {
      return
    }
    autoRefreshRef.current = active.id
    setRefreshing(true)
    void refreshProviderModels(active.id)
      .catch(() => undefined)
      .finally(() => setRefreshing(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active, isCloud, models.length])

  /* الإغلاق بأي نقر خارج الصندوق — اللوحة داخلية فال.dismiss خارج composerRef. */
  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      const root = positionAnchor?.current
      if (root && !root.contains(event.target as Node)) {
        closeComposerPanel()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, positionAnchor])

  if (!active) return null

  // v3.0 — معرف العرض هو النموذج المختار نفسه (متعدد النماذج على السحابة).
  const displayId = currentId
  const selectedModelIndex = Math.max(0, visibleModels.findIndex((model) => model.id === displayId))
  const current = models.find((model) => model.id === displayId)

  const rows: MenuRow[] = [
    ...visibleModels.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    ...(effortAvailable ? [{ kind: 'effort' as const }] : []),
    { kind: 'thinking' },
  ]

  const closeMenu = () => {
    closeComposerPanel()
    anchorRef.current?.focus()
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
    } else if (row.kind === 'effort') {
      /* لوحة الجهد تحل محل لوحة النموذج داخل الصندوق فوراً (نفس الـ slot). */
      setComposerPanel('effort')
    } else if (thinkingSupported && thinkingCanDisable) {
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
      /* نبدأ التمييز من النموذج المختار حالياً بدل أول صف. */
      setQuery('')
      setHighlight(Math.max(0, selectedModelIndex))
      setEntering(true)
      const timer = window.setTimeout(() => setEntering(false), 420)
      return () => window.clearTimeout(timer)
    }
    setEntering(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  /** ترتيب الموجة: حتى 8 خطوات فقط كي لا تنتظر القوائم الطويلة. */
  const wave = (index: number) => ({ ['--row-index' as string]: Math.min(index, 8) }) as React.CSSProperties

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
        onClick={() => toggleComposerPanel('model')}
      >
        <span className={styles.triggerLabel}>{current?.name ?? active.name}</span>
      </button>
      {panel === 'model' && slot
        ? createPortal(
            <div
              className={clsx(styles.menu, entering && styles.menuEntering)}
              role="listbox"
              aria-label={t('modelSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              <div className={styles.menuSection} style={wave(0)} aria-hidden>
                {t('modelSectionModels')}
              </div>
              {showSearch ? (
                <div className={styles.searchWrap} style={wave(1)}>
                  <input
                    className={styles.searchInput}
                    type="text"
                    value={query}
                    placeholder={t('modelPickerSearch')}
                    aria-label={t('modelPickerSearch')}
                    autoComplete="off"
                    spellCheck={false}
                    onMouseDown={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      setQuery(event.target.value)
                      setHighlight(0)
                    }}
                  />
                </div>
              ) : null}
              <div className={styles.menuList}>
                {visibleModels.length === 0 ? (
                  <div className={styles.emptyRow}>
                    {refreshing ? t('modelPickerLoading') : t('modelPickerEmpty')}
                  </div>
                ) : null}
                {rows.map((row, index) => {
                  if (row.kind !== 'model') {
                    return null
                  }
                  const selected = row.id === displayId
                  return (
                    <button
                      key={row.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      style={wave(index + 1)}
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
                            <span className={styles.optionTag}>{row.tag}</span>
                          ) : null}
                        </span>
                        {row.desc ? <span className={styles.optionDesc}>{row.desc}</span> : null}
                      </span>
                      <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                        <CheckIcon className={styles.checkDraw} aria-hidden />
                      </span>
                    </button>
                  )
                })}
              </div>
              {/* v-next — صفّا Effort وThinking ثابتان أسفل اللوحة: خارج قائمة
                  النماذج القابلة للتمرير، فلا يتحركان ولا ينزلان للأسفل عند
                  تمرير النماذج أو البحث. */}
              <div className={styles.menuFooter}>
                {rows.map((row, index) => {
                  if (row.kind === 'effort') {
                    return (
                      <span key="effort-sep" className={styles.rowWrap} style={wave(8)}>
                        <span className={styles.menuDivider} aria-hidden />
                        <button
                          type="button"
                          role="option"
                          aria-selected={false}
                          aria-haspopup="listbox"
                          className={clsx(
                            styles.option,
                            styles.optionCompact,
                            index === highlight && styles.optionHighlight
                          )}
                          onMouseEnter={() => setHighlight(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => activateRow(row)}
                        >
                          <span className={styles.optionText}>
                            <span className={styles.optionHead}>
                              <span className={styles.optionName}>{t('effortMenuTitle')}</span>
                            </span>
                          </span>
                          <span className={styles.effortValue}>{effortLabel}</span>
                          <ChevronRightIcon className={styles.rowChevron} aria-hidden />
                        </button>
                      </span>
                    )
                  }
                  if (row.kind === 'thinking') {
                    return (
                      <span key="thinking-sep" className={styles.rowWrap} style={wave(9)}>
                        <span className={styles.menuDivider} aria-hidden />
                        <button
                          type="button"
                          role="option"
                          aria-selected={effectiveThinking}
                          aria-disabled={!thinkingSupported || !thinkingCanDisable}
                          className={clsx(
                            styles.option,
                            styles.optionCompact,
                            index === highlight && styles.optionHighlight
                          )}
                          onMouseEnter={() => setHighlight(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => activateRow(row)}
                        >
                          <span className={styles.optionText}>
                            <span className={styles.optionHead}>
                              <span className={styles.optionName}>{t('modelThinkingItem')}</span>
                            </span>
                            {/* v-next — كلام أقل: تلميح «يمكن يفكر للمهام الأصعب» أُزيل؛
                                تبقى الملاحظات الوظيفية فقط (غير مدعوم / دايماً مفعّل). */}
                            {!thinkingSupported || !thinkingCanDisable ? (
                              <span className={styles.optionDesc}>
                                {!thinkingSupported
                                  ? t('modelThinkingUnsupported')
                                  : t('thinkingAlwaysOnNote')}
                              </span>
                            ) : null}
                          </span>
                          <span
                            className={clsx(
                              styles.switch,
                              effectiveThinking && styles.switchOn,
                              (!thinkingSupported || !thinkingCanDisable) && styles.switchDisabled
                            )}
                            aria-hidden
                          >
                            <span className={styles.switchKnob} />
                          </span>
                        </button>
                      </span>
                    )
                  }
                  return null
                })}
              </div>
            </div>,
            slot,
          )
        : null}
    </>
  )
}
