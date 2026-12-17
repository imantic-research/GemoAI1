import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, BrainIcon, ChevronRightIcon } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import {
  useProviders,
  setProviderDefaultModel,
  getActiveModelId,
  getActiveModelInfo,
  useModelEfforts,
  GEMO_CLOUD_PROVIDER_ID,
  GEMO_MODEL_ID,
} from '../../services/providers/store.js'
import {
  EFFORT_LEVEL_KEYS,
  canDisableThinking,
  getSupportedEfforts,
  supportsThinking,
} from '../../services/reasoning/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import { openEffortMenu } from './effortMenuState.js'
import styles from './ModelPicker.module.css'

type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'effort' }
  | { kind: 'thinking' }

/**
 * v3.5 — نافذة النموذج (مرجع كلود، الصورة الأولى):
 * قائمة النماذج + صف «Effort ›» يفتح لوحة الجهد المنبثقة (Claude-style)
 * عند تفعيل التفكير فقط + صف Thinking بمفتاح تبديل حقيقي (نفس مفتاح لوحة
 * الجهد: مسار رمادي + مقبض أبيض، أزرق عند التشغيل) بدل حبة On/Off.
 * لا رقاقة جهد مستقلة في صندوق الإرسال — كل شيء من هنا.
 *
 * v2.10 — السحابة صارت متعددة النماذج: Gemo-2.7 + قناة Jarvis (GPT-6).
 * القائمة تأتي من سجل المزود نفسه، والأسماء والأوصاف من مفاتيح الترجمة
 * لكل نموذج مسجّل — لا قائمة مختلقة هنا.
 */
type CloudModelMeta = { nameKey: TranslationKey; tagKey: TranslationKey; descKey: TranslationKey }

const CLOUD_MODEL_META: Record<string, CloudModelMeta> = {
  [GEMO_MODEL_ID]: {
    nameKey: 'modelGemo27Name',
    tagKey: 'modelGemo27Tag',
    descKey: 'modelGemo27Desc',
  },
  'gpt-6.1-sol': {
    nameKey: 'modelGpt61SolName',
    tagKey: 'modelGpt61SolTag',
    descKey: 'modelGpt61SolDesc',
  },
  'gpt-6-astra': {
    nameKey: 'modelGpt6AstraName',
    tagKey: 'modelGpt6AstraTag',
    descKey: 'modelGpt6AstraDesc',
  },
  'gpt-6.3-astra': {
    nameKey: 'modelGpt63AstraName',
    tagKey: 'modelGpt63AstraTag',
    descKey: 'modelGpt63AstraDesc',
  },
}

export const ModelPicker = ({ positionAnchor }: { positionAnchor?: React.RefObject<HTMLDivElement | null> }) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const active = providers.find((item) => item.id === activeId)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  const isCloud = active ? active.id === GEMO_CLOUD_PROVIDER_ID : false
  const models = active
    ? isCloud
      ? active.models
          .filter((model) => model.ready !== false)
          .map((model) => {
            const meta = CLOUD_MODEL_META[model.id]
            return {
              id: model.id,
              name: meta ? t(meta.nameKey) : model.name,
              tag: meta ? t(meta.tagKey) : '',
              desc: meta ? t(meta.descKey) : '',
            }
          })
      : active.models
          .filter((model) => model.ready !== false)
          .slice(0, 8)
          .map((model) => ({ id: model.id, name: model.name, tag: '', desc: '' }))
    : []
  const currentId = getActiveModelId()
  const currentModelMeta = active ? (getActiveModelInfo(currentId) ?? undefined) : undefined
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
  const measureKey = `${effectiveThinking}:${open}:${thinkingSupported}:${supportedEfforts.length}:${effortLabel}:${active?.id ?? ''}:${currentId}`
  /* سقف ارتفاع القائمة: 75% من ارتفاع الشاشة مع تمرير داخلي. */
  const menuMaxHeight = typeof window === 'undefined' ? 460 : Math.round(window.innerHeight * 0.75)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: positionAnchor ?? anchorRef,
    side: 'top' as Side,
    align: 'start' as Align,
    offset: 10,
    maxHeight: menuMaxHeight,
    minSpace: 200,
    measureKey,
  })
  useDismiss(open, [anchorRef, floatingRef], () => setPendingClose())
  if (!active) return null

  // معرّف النموذج الحقيقي المختار — السحابة الآن متعددة النماذج فيختار
  // المستخدم من نفس القائمة (gemo-2.7 يبقى الافتراضي الأول).
  const displayId = currentId
  const selectedModelIndex = Math.max(0, models.findIndex((model) => model.id === displayId))
  const current = models.find((model) => model.id === displayId)

  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    ...(effortAvailable ? [{ kind: 'effort' as const }] : []),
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
    } else if (row.kind === 'effort') {
      /* لوحة الجهد تحل مكان نافذة النموذج فوراً (بلا فترة اثنتين مفتوحتين)،
         وتُثبَّت فوق زر النموذج وعلى نفس جهته. */
      setOpen(false)
      setClosing(false)
      openEffortMenu(anchorRef.current)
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
      setHighlight(Math.max(0, selectedModelIndex))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
                  }
                  if (row.kind === 'effort') {
                    return (
                      <span key="effort-sep" className={styles.rowWrap}>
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
                  return (
                    <span key="thinking-sep" className={styles.rowWrap}>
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
                        <span className={clsx(styles.optionGlyph, effectiveThinking && styles.optionGlyphOn)}>
                          <BrainIcon aria-hidden />
                        </span>
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{t('modelThinkingItem')}</span>
                          </span>
                          <span className={styles.optionDesc}>
                            {!thinkingSupported
                              ? t('modelThinkingUnsupported')
                              : !thinkingCanDisable
                                ? t('thinkingAlwaysOnNote')
                                : t('thinkingMenuHint')}
                          </span>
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
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
