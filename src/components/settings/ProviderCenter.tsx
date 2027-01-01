import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { HeroIcon } from '../base/heroIcons.js'
import {
  IconCheckOutline16,
  IconChevronDownOutline14,
  IconCloseOutline16,
  IconRefreshOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import {
  GEMO_CLOUD_PROVIDER_ID,
  addProvider,
  getProviderContext,
  normalizeBaseUrl,
  refreshProviderModels,
  removeProvider,
  setActiveProvider,
  setProviderDefaultModel,
  setProviderModels,
  updateProviderInput,
  useProviders,
} from '../../services/providers/store.js'
import {
  getModelCapabilities,
  runProviderDiagnostics,
  type ModelCapabilityReport,
  type ProviderDiagnosticsReport,
} from '../../services/providers/capabilityRegistry.js'
import { useAuth } from '../../services/auth/store.js'
import { signInAvailable } from '../../services/auth/firebase.js'
import { isChatCapableModel } from '../../services/providers/modelModality.js'
import { PROVIDER_CATALOG, catalogModel, type ProviderCatalogEntry } from '../../services/providers/catalog.js'
import { providerKindFor } from '../../services/providers/core/protocol.js'
import type { Provider, ProviderKind } from '../../services/providers/types.js'
import { notifyTestResult } from '../../services/notifications/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Select } from '../base/Select.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { ProviderBrandLogo, providerBrandId } from './providerLogos.js'
import settingsStyles from './Settings.module.css'
import styles from './ProviderCenter.module.css'

/* الجولة 9 — لون ثابت لكل اسم (قرص الحرف الأول للمزودين بلا شعار رسمي) */
const AVATAR_HUES = ['#3964fe', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899', '#14b8a6', '#f97316', '#6366f1']
const avatarHue = (name: string): string => {
  let sum = 0
  for (const ch of name) {
    sum += ch.charCodeAt(0)
  }
  return AVATAR_HUES[sum % AVATAR_HUES.length]
}

type Selection = { kind: 'cloud' } | { kind: 'provider'; id: string } | { kind: 'api' }

/** v4 — حالة الصف في القائمة: نقطة ملونة + نص صادق عن الاتصال. */
type RailStatus = 'active' | 'connected' | 'not' | 'none' | 'added'

const providerRailStatus = (provider: Provider, active: boolean): RailStatus =>
  active ? 'active' : provider.apiKey || provider.models.length > 0 ? 'connected' : 'not'

const hostOf = (baseUrl: string): string => {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)) {
    return baseUrl
  }
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

/** فحص عنوان صادق: بروتوكول http(s) ومضيف موجود فقط (يمرّ localhost). */
const isValidHttpUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

const formatContext = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${Math.round(tokens / 1_000_000)}M`
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`
  }
  return String(tokens)
}

/* القائمة المنسدلة للنموذج: مدخل Custom + مزودون مختارون (كما في الصورة:
 * OpenRouter أولاً) + More providers… الذي يفتح الكتالوج الكامل. */
const CURATED_ENTRY_IDS = [
  'openrouter',
  'openai',
  'codex',
  'anthropic',
  'google-gemini',
  'xai',
  'deepseek',
  'zai',
  'mistral',
  'groq',
  'cerebras',
  'together',
  'ollama-local',
  'lmstudio',
] as const

const CUSTOM_ID = 'custom'
const MORE_ID = '__more'

const catalogEntryById = (id: string): ProviderCatalogEntry | null =>
  PROVIDER_CATALOG.find((entry) => entry.id === id) ?? null

/* ---------- منتقي النموذج: قائمة منسدلة حقيقية بدل datalist ----------
 * datalist كان لا يظهر القائمة داخل النموذج (خصوصاً داخل <details> مغلق)،
 * فيبقى المستخدم بلا أي طريقة لاختيار نموذج. هذا combobox حقيقي: يفتح
 * بالقائمة عند التركيز/النقر، يفلتر أثناء الكتابة، يقبل الكتابة اليدوية
 * (معرف نموذج غير مدرج)، ويدعم الأسهم وEnter وEscape والنقر خارجاً. */
const ModelCombobox = ({
  value,
  options,
  placeholder,
  onChange,
  onRefresh,
  refreshing,
}: {
  value: string
  options: Array<{ value: string; label: string }>
  placeholder: string
  onChange: (value: string) => void
  onRefresh?: () => void
  refreshing?: boolean
}) => {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const needle = query.trim().toLowerCase()
  const filtered = needle
    ? options.filter(
        (option) =>
          option.value.toLowerCase().includes(needle) || option.label.toLowerCase().includes(needle)
      )
    : options

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const pick = (next: string) => {
    onChange(next)
    setQuery('')
    setOpen(false)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      if (filtered.length === 0) {
        return
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((index) => (index + delta + filtered.length) % filtered.length)
    } else if (event.key === 'Enter') {
      const option = filtered[highlight]
      if (open && option) {
        event.preventDefault()
        pick(option.value)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      setOpen(false)
    }
  }

  return (
    <div ref={rootRef} className={styles.modelCombo}>
      <div className={styles.modelRow}>
        <div className={styles.modelField}>
          <input
            className={clsx(styles.input, styles.modelSelect)}
            role="combobox"
            aria-expanded={open}
            aria-controls="provider-model-listbox"
            aria-autocomplete="list"
            aria-label={t('pcModelLabel')}
            value={value}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
            onFocus={() => {
              setQuery('')
              setHighlight(0)
              setOpen(true)
            }}
            onClick={() => setOpen(true)}
            onChange={(event) => {
              onChange(event.target.value)
              setQuery(event.target.value)
              setHighlight(0)
              setOpen(true)
            }}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            className={styles.modelChevron}
            aria-label={t('pcModelLabel')}
            aria-expanded={open}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery('')
              setOpen((current) => !current)
            }}
          >
            <IconChevronDownOutline14 />
          </button>
        </div>
        {onRefresh ? (
          <IconButton
            icon={refreshing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
            tooltip={t('providerRefreshModels')}
            disabled={refreshing}
            onClick={onRefresh}
          />
        ) : null}
      </div>
      {open ? (
        <div
          id="provider-model-listbox"
          className={styles.modelMenu}
          role="listbox"
          aria-label={t('pcModelLabel')}
        >
          {filtered.length === 0 ? (
            <div className={styles.modelMenuEmpty}>
              {options.length === 0 ? t('pcModelEmpty') : t('pcModelNoMatch')}
            </div>
          ) : (
            filtered.map((option, index) => {
              const selected = option.value === value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={clsx(
                    styles.modelOption,
                    index === highlight && styles.modelOptionActive,
                    selected && styles.modelOptionSelected
                  )}
                  onMouseEnter={() => setHighlight(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option.value)}
                >
                  <span className={styles.modelOptionText}>
                    <span className={styles.modelOptionLabel}>{option.label}</span>
                    {option.label !== option.value ? (
                      <span className={styles.modelOptionId}>{option.value}</span>
                    ) : null}
                  </span>
                  {selected ? (
                    <span className={styles.modelOptionCheck} aria-hidden>
                      <IconCheckOutline16 />
                    </span>
                  ) : null}
                </button>
              )
            })
          )}
        </div>
      ) : null}
    </div>
  )
}

/* Compact verified capabilities strip — only meaningful numeric limits & supported features, zero Unknown/Not-supported clutter. */
const CapabilityGrid = ({ report }: { report: ModelCapabilityReport }) => {
  const t = useTranslate()
  const caps = report.capabilities
  const chips: Array<{ key: string; label: string; kind: 'metric' | 'supported' }> = []

  if (caps.contextWindow !== null) {
    chips.push({
      key: 'ctx',
      label: `${formatContext(caps.contextWindow)} ${t('pcAxisContext').toLowerCase()}`,
      kind: 'metric',
    })
  }
  if (caps.maxOutputTokens !== null) {
    chips.push({
      key: 'out',
      label: `${formatContext(caps.maxOutputTokens)} max output`,
      kind: 'metric',
    })
  }

  const featureAxes: Array<{ key: string; state: string; label: string }> = [
    { key: 'vision', state: caps.vision, label: t('pcAxisVision') },
    { key: 'tools', state: caps.toolCalling, label: t('pcAxisTools') },
    { key: 'reasoning', state: caps.reasoning, label: t('pcAxisReasoning') },
    { key: 'streaming', state: caps.streaming, label: t('pcAxisStreaming') },
    { key: 'structured', state: caps.structuredOutput, label: 'JSON' },
    { key: 'image', state: caps.imageGeneration, label: t('pcAxisImage') },
    { key: 'audio', state: caps.audio, label: t('pcAxisAudio') },
    { key: 'embed', state: caps.embeddings, label: t('pcAxisEmbeddings') },
  ]

  for (const axis of featureAxes) {
    if (axis.state === 'supported') {
      chips.push({ key: axis.key, label: axis.label, kind: 'supported' })
    }
  }

  if (chips.length === 0) {
    return <p className={styles.capabilitiesEmpty}>{t('pcCapabilitiesEmpty')}</p>
  }

  return (
    <div className={styles.capabilities}>
      {chips.map((chip) => (
        <span key={chip.key} className={clsx(styles.capability, styles[`capability-${chip.kind}`])}>
          {chip.kind === 'supported' ? <span className={styles.capabilityDot} aria-hidden /> : null}
          <span>{chip.label}</span>
        </span>
      ))}
    </div>
  )
}

export const ProviderCenter = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const user = useAuth((state) => state.user)
  const [selection, setSelection] = useState<Selection>(() =>
    activeId !== GEMO_CLOUD_PROVIDER_ID && providers.some((item) => item.id === activeId)
      ? { kind: 'provider', id: activeId }
      : { kind: 'cloud' }
  )
  /* v4 — زر «Add provider» يكشف نموذج الإضافة من حالة الفراغ (كما في الصورة) */
  const [revealingForm, setRevealingForm] = useState(false)

  const customProviders = providers.filter((item) => !item.builtIn)
  const selectedProvider =
    selection.kind === 'provider' ? providers.find((item) => item.id === selection.id) : undefined

  const statusText = (status: RailStatus, count: number): string => {
    switch (status) {
      case 'active':
        return t('pcStatusActive')
      case 'connected':
        return t('pcStatusConnected')
      case 'not':
        return t('pcStatusNotConnected')
      case 'none':
        return t('pcStatusNoneAdded')
      case 'added':
        return t('pcStatusAdded', { count })
    }
  }

  /* api panel: نموذج مباشرة إذا وُجد مزودون (لوحة الإضافة المعتادة)، أو
   * حالة الفراغ + زر «Add provider» عندما لا يوجد أي مزود — كما في الصورة. */
  const apiFormOpen = customProviders.length > 0 || revealingForm

  return (
    <div className={styles.shell}>
      <div className={styles.rail} role="list" aria-label={t('pcRailLabel')}>
        <RailItem
          tile={
            <span className={clsx(styles.tile, styles.tileCloud)} aria-hidden>
              <HeroIcon name="cloud" size={17} />
            </span>
          }
          name={t('pcCloudName')}
          status={statusText(activeId === GEMO_CLOUD_PROVIDER_ID ? 'active' : user ? 'connected' : 'not', 0)}
          statusClass={activeId === GEMO_CLOUD_PROVIDER_ID ? 'active' : user ? 'connected' : 'not'}
          selected={selection.kind === 'cloud'}
          onClick={() => setSelection({ kind: 'cloud' })}
        />
        {customProviders.map((provider) => {
          const active = provider.id === activeId
          const status = providerRailStatus(provider, active)
          return (
            <RailItem
              key={provider.id}
              tile={<ProviderIdentityTile provider={provider} />}
              name={provider.name}
              status={statusText(status, 0)}
              statusClass={status}
              selected={selection.kind === 'provider' && selection.id === provider.id}
              onClick={() => setSelection({ kind: 'provider', id: provider.id })}
            />
          )
        })}
        <RailItem
          tile={
            <span className={clsx(styles.tile, styles.tileApi)} aria-hidden>
              <HeroIcon name="plug" size={17} />
            </span>
          }
          name={t('pcApiProviders')}
          status={statusText(customProviders.length > 0 ? 'added' : 'none', customProviders.length)}
          statusClass={customProviders.length > 0 ? 'added' : 'none'}
          selected={selection.kind === 'api'}
          onClick={() => setSelection({ kind: 'api' })}
        />
      </div>
      {selection.kind === 'cloud' ? (
        <CloudPanel key="cloud" />
      ) : selection.kind === 'api' ? (
        apiFormOpen ? (
          <ProviderFormPanel
            key="api-new"
            provider={null}
            onSelectProvider={(id) => setSelection({ kind: 'provider', id })}
            onSelectCloud={() => setSelection({ kind: 'cloud' })}
          />
        ) : (
          <ApiProvidersEmptyPanel key="api-empty" onAdd={() => setRevealingForm(true)} />
        )
      ) : selectedProvider ? (
        <ProviderFormPanel
          key={selectedProvider.id}
          provider={selectedProvider}
          onSelectProvider={(id) => setSelection({ kind: 'provider', id })}
          onSelectCloud={() => setSelection({ kind: 'cloud' })}
        />
      ) : (
        /* مزود محدد حُذف للتو — لوحة السحابة مرجع آمن */
        <CloudPanel key="cloud-fallback" />
      )}
    </div>
  )
}

/* ---------- حالة فراغ «API providers» — كما في الصورة الأولى ---------- */

const ApiProvidersEmptyPanel = ({ onAdd }: { onAdd: () => void }) => {
  const t = useTranslate()
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <span className={clsx(styles.panelTile, styles.tileApi)} aria-hidden>
          <HeroIcon name="plug" size={20} />
        </span>
        <div className={styles.panelTitleWrap}>
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{t('pcApiProviders')}</span>
          </div>
        </div>
      </div>
      <div className={styles.panelDivider} />
      <div className={styles.emptyState}>
        <div className={styles.emptyTitleRow}>
          <span className={styles.emptyTitle}>{t('pcNoProvidersYet')}</span>
        </div>
        <Button variant="primary" size="m" className={styles.emptyAdd} onClick={onAdd}>
          {t('pcAddProvider')}
        </Button>
      </div>
    </div>
  )
}

/* ---------- قرص هوية المزود: الشعار الرسمي أو حرف أول محايد ---------- */

const ProviderIdentityTile = ({
  provider,
  big = false,
}: {
  provider: { name: string; baseUrl: string }
  big?: boolean
}) => {
  const brandId = providerBrandId(provider)
  if (brandId) {
    return (
      <span className={clsx(big ? styles.panelTile : styles.tile, styles.tileBrand)} aria-hidden>
        <ProviderBrandLogo id={brandId} size={big ? 20 : 17} />
      </span>
    )
  }
  const letter = provider.name.trim().charAt(0).toUpperCase() || '?'
  return (
    <span
      className={clsx(big ? styles.panelTile : styles.tile)}
      style={{ '--tile-c': avatarHue(provider.name) } as React.CSSProperties}
      aria-hidden
    >
      <span className={clsx(big ? styles.monogramBig : styles.monogram)}>{letter}</span>
    </span>
  )
}

/* ---------- القائمة اليسرى (rail) ---------- */

const RailItem = ({
  tile,
  name,
  status,
  statusClass,
  selected,
  onClick,
}: {
  tile: React.ReactNode
  name: string
  status: string
  statusClass: RailStatus
  selected: boolean
  onClick: () => void
}) => (
  <button
    type="button"
    role="listitem"
    aria-current={selected}
    className={clsx(styles.item, selected && styles.itemActive)}
    onClick={onClick}
  >
    {tile}
    <span className={styles.itemText}>
      <span className={styles.itemName}>{name}</span>
      <span className={clsx(styles.status, styles[`status-${statusClass}`])}>
        <span className={styles.statusDot} aria-hidden />
        {status}
      </span>
    </span>
    {selected ? (
      <span className={styles.itemChevron} aria-hidden>
        <HeroIcon name="chevron-right" size={14} />
      </span>
    ) : null}
  </button>
)

/* ---------- لوحة Gemo Cloud (AUTHENTICATION + MODEL كما في الصورة) ---------- */

const CloudPanel = () => {
  const t = useTranslate()
  const user = useAuth((state) => state.user)
  const cloud = useProviders((state) =>
    state.providers.find((item) => item.id === GEMO_CLOUD_PROVIDER_ID)
  )
  const active = useProviders((state) => state.activeId) === GEMO_CLOUD_PROVIDER_ID
  const model = cloud?.models[0] ?? null
  const capabilityReport = model
    ? getModelCapabilities({ id: GEMO_CLOUD_PROVIDER_ID, kind: 'openai', baseUrl: '/v1' }, model)
    : null

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <span className={clsx(styles.panelTile, styles.tileCloud)} aria-hidden>
          <HeroIcon name="cloud" size={20} />
        </span>
        <div className={styles.panelTitleWrap}>
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{t('pcCloudName')}</span>
          </div>
        </div>
        <div className={styles.panelHeadRight}>
          {active ? (
            <span className={clsx(styles.pill, styles.pillActive)}>
              <HeroIcon name="check" size={12} />
              {t('pcStatusActive')}
            </span>
          ) : (
            <Button variant="primary" size="s" onClick={() => setActiveProvider(GEMO_CLOUD_PROVIDER_ID)}>
              {t('pcUseProvider')}
            </Button>
          )}
        </div>
      </div>
      <div className={styles.panelDivider} />
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <span className={styles.sectionLabel}>{t('pcSectionAuthentication')}</span>
        </div>
        {user ? (
          <div className={styles.authConnected}>
            <span className={styles.authCheckCircle} aria-hidden>
              <IconCheckOutline16 />
            </span>
            <span className={styles.authConnectedText}>{t('pcCloudConnectedAs', { email: user.email ?? '' })}</span>
          </div>
        ) : signInAvailable() ? (
          <div>
            <Button variant="primary" size="m" onClick={() => openSignIn('signin')}>
              {t('authSignInAction')}
            </Button>
          </div>
        ) : (
          // v3.9 — في وضع الضيف لا يُعرض زر دخول لا يمكن أن ينجح؛ الحقيقة كما هي.
          <div className={styles.authConnected}>
            <span className={styles.authCheckCircle} aria-hidden>
              <IconCheckOutline16 />
            </span>
            <span className={styles.authConnectedText}>{t('guestCloudConnected')}</span>
          </div>
        )}
      </section>
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <span className={styles.sectionLabel}>{t('pcSectionModel')}</span>
        </div>
        {model ? (
          <div className={styles.modelInfo}>
            <span className={styles.modelInfoName}>{model.name}</span>
            {model.contextLength ? (
              <span className={styles.modelChip}>
                {t('pcCloudModelContext', { size: formatContext(model.contextLength) })}
              </span>
            ) : null}
          </div>
        ) : null}
        {capabilityReport ? <CapabilityGrid report={capabilityReport} /> : null}
      </section>
    </div>
  )
}

/* ---------- لوحة النموذج (API providers: إضافة + تحرير) ---------- */

const ProviderFormPanel = ({
  provider,
  onSelectProvider,
  onSelectCloud,
}: {
  provider: Provider | null
  onSelectProvider: (id: string) => void
  onSelectCloud: () => void
}) => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const live = useProviders((state) =>
    provider ? state.providers.find((item) => item.id === provider.id) : undefined
  )
  const activeId = useProviders((state) => state.activeId)
  const saved = live ?? provider
  const editing = saved !== null

  const initialEntry = saved
    ? catalogEntryById(
        PROVIDER_CATALOG.find((entry) => entry.baseUrl === normalizeBaseUrl(saved.baseUrl))?.id ?? CUSTOM_ID
      )
    : null
  const initialEntryId = initialEntry ? initialEntry.id : CUSTOM_ID
  const [entryId, setEntryId] = useState<string>(initialEntryId)
  const [name, setName] = useState(saved?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? '')
  const [protocolChoice, setProtocolChoice] = useState<'auto' | ProviderKind>(saved?.kind ?? 'auto')
  const [modelId, setModelId] = useState(saved?.defaultModel ?? '')
  const [showKey, setShowKey] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [checking, setChecking] = useState(false)
  const [diagnostics, setDiagnostics] = useState<ProviderDiagnosticsReport | null>(null)

  const entry = entryId === CUSTOM_ID || entryId === MORE_ID ? null : catalogEntryById(entryId)
  const browsing = entryId === MORE_ID

  const applyEntry = (picked: ProviderCatalogEntry) => {
    setName(picked.name)
    setBaseUrl(picked.baseUrl)
    setProtocolChoice(providerKindFor(picked.baseUrl, null))
    setModelId(picked.models[0]?.id ?? '')
    setError(null)
  }

  const onEntryChange = (value: string) => {
    setEntryId(value)
    setError(null)
    if (value === MORE_ID) {
      return
    }
    if (value === CUSTOM_ID) {
      setName(editing ? hostOf(normalizeBaseUrl(baseUrl)) || saved?.name || '' : '')
      setBaseUrl(editing ? baseUrl : '')
      setModelId('')
      return
    }
    const picked = catalogEntryById(value)
    if (picked) {
      applyEntry(picked)
    }
  }

  const onBaseUrlChange = (value: string) => {
    const previous = normalizeBaseUrl(baseUrl)
    const next = normalizeBaseUrl(value)
    setBaseUrl(value)
    setError(null)
    if (next === previous) {
      return
    }
    setModelId('')
    if (!editing || name === initialEntry?.name) {
      setName(hostOf(next))
    }
    if (entry && next !== normalizeBaseUrl(entry.baseUrl)) {
      setEntryId(CUSTOM_ID)
    }
  }

  /* النماذج المعروضة في القائمة: من الكتالوج (إضافة) أو من المزود المحفوظ
   * الحي (تحرير) — وقيمة الموديل الحالية تُلحق إن لم تكن ضمنها. */
  const modelOptions = (() => {
    const source =
      entry && !editing
        ? entry.models.map((model) => ({ value: model.id, label: model.name }))
        : (saved?.models ?? [])
            .filter((model) => isChatCapableModel(model))
            .map((model) => ({ value: model.id, label: model.name }))
    const options = [...source]
    if (modelId && !options.some((option) => option.value === modelId)) {
      options.push({ value: modelId, label: modelId })
    }
    return options
  })()

  const chosenModel = modelId.trim()
  const capabilityModel = saved?.models.find((item) => item.id === chosenModel)
  const capabilityReport =
    saved && capabilityModel
      ? getModelCapabilities({ id: saved.id, kind: saved.kind, baseUrl: saved.baseUrl }, capabilityModel)
      : null

  const entryChanged =
    editing &&
    entry !== null &&
    initialEntry?.id !== entry.id

  const save = () => {
    const normalized = normalizeBaseUrl(baseUrl)
    const unchangedUrl = editing && normalized === normalizeBaseUrl(saved!.baseUrl)
    if (!unchangedUrl && !isValidHttpUrl(normalized)) {
      setError(t('providerErrorUrl'))
      return
    }
    /* v3.1 — إصلاح «تتعاد مرتين تبع claude» من الجذور: لا مزودان بنفس
     * العنوان أبداً — رسالة خطأ واضحة بدل صفّين متطابقين في القائمة. */
    if (!unchangedUrl) {
      const clash = providers.find(
        (item) => item.id !== saved?.id && normalizeBaseUrl(item.baseUrl) === normalized
      )
      if (clash) {
        setError(t('pcDuplicateUrl', { name: clash.name }))
        return
      }
    }
    const key = apiKey.trim() || null
    const resolvedKind = providerKindFor(normalized, protocolChoice === 'auto' ? undefined : protocolChoice)
    if (editing) {
      try {
        updateProviderInput(saved!.id, {
          name,
          baseUrl: normalized,
          apiKey: key,
          kind: resolvedKind,
        })
        if (entryChanged && entry) {
          setProviderModels(saved!.id, entry.models.map(catalogModel))
        }
        if (chosenModel && chosenModel !== saved!.defaultModel) {
          setProviderDefaultModel(saved!.id, chosenModel)
        }
      } catch (updateError) {
        setError(updateError instanceof Error ? updateError.message : String(updateError))
        return
      }
    } else {
      const models = entry ? entry.models.map(catalogModel) : []
      if (chosenModel && !models.some((model) => model.id === chosenModel)) {
        models.push(catalogModel({ id: chosenModel, name: chosenModel }))
      }
      const created = addProvider({
        name: entry?.name ?? (hostOf(normalized) || normalized),
        baseUrl: normalized,
        kind: resolvedKind,
        apiKey: key,
        models,
        defaultModel: chosenModel || models[0]?.id || null,
      })
      setActiveProvider(created.id)
      onSelectProvider(created.id)
    }
    setError(null)
  }

  const back = () => {
    if (editing && saved) {
      setName(saved.name)
      setBaseUrl(saved.baseUrl)
      setApiKey(saved.apiKey ?? '')
      setProtocolChoice(saved.kind)
      setModelId(saved.defaultModel ?? '')
      setEntryId(initialEntryId)
      setError(null)
    } else {
      onSelectCloud()
    }
  }

  const refresh = async () => {
    if (refreshing || !editing || !saved) {
      return
    }
    setRefreshing(true)
    try {
      const refreshed = await refreshProviderModels(saved.id)
      notifyTestResult(
        refreshed.error ? 'error' : 'success',
        {
          key: refreshed.error ? 'notificationTestFailed' : 'notificationModelsDiscovered',
          params: refreshed.error ? { name: saved.name } : { count: refreshed.models.length },
        },
        refreshed.error
          ? { key: 'notificationProviderErrorBody', params: { message: refreshed.error.message } }
          : null
      )
      if (!refreshed.error && !modelId) {
        setModelId(refreshed.models.find((model) => isChatCapableModel(model))?.id ?? '')
      }
    } finally {
      setRefreshing(false)
    }
  }

  /* مزوّد محفوظ بلا نماذج بعد (أُضيف يدوياً): اجلب القائمة تلقائياً مرة واحدة
   * كي تظهر في قائمة الاختيار بلا انتظار نقر المستخدم على «تحديث». */
  const autoRefreshRef = useRef<string | null>(null)
  useEffect(() => {
    const isLocal = (() => {
      try {
        const host = saved ? new URL(normalizeBaseUrl(saved.baseUrl)).hostname.toLowerCase() : ''
        return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')
      } catch {
        return false
      }
    })()
    if (!editing || !saved || (!saved.apiKey && !isLocal) || saved.models.length > 0) {
      return
    }
    if (autoRefreshRef.current === saved.id) {
      return
    }
    autoRefreshRef.current = saved.id
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, saved?.id, saved?.apiKey, saved?.baseUrl, saved?.models.length])

  const checkProvider = async () => {
    if (!saved || checking) {
      return
    }
    setChecking(true)
    try {
      const report = await runProviderDiagnostics({
        ...getProviderContext(saved),
        models: saved.models,
        defaultModel: chosenModel || saved.defaultModel,
      })
      setDiagnostics(report)
    } finally {
      setChecking(false)
    }
  }

  const remove = () => {
    setConfirming(false)
    if (editing && saved && removeProvider(saved.id)) {
      notifyTestResult(
        'success',
        { key: 'notificationProviderRemoved', params: { name: saved.name } },
        null
      )
    }
    onSelectCloud()
  }

  const active = editing && activeId === saved!.id

  const providerOptions = (() => {
    const curated = CURATED_ENTRY_IDS.map((id) => catalogEntryById(id)).filter(
      (item): item is ProviderCatalogEntry => item !== null
    )
    const extra = entry && !curated.some((item) => item.id === entry.id) ? [entry] : []
    return [
      { value: CUSTOM_ID, label: t('pcProviderCustom') },
      ...[...curated, ...extra].map((item) => ({ value: item.id, label: item.name })),
      { value: MORE_ID, label: t('pcProviderMore') },
    ]
  })()

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        {editing ? (
          <ProviderIdentityTile provider={saved!} big />
        ) : (
          <span className={clsx(styles.panelTile, styles.tileApi)} aria-hidden>
            <HeroIcon name="plug" size={20} />
          </span>
        )}
        <div className={styles.panelTitleWrap}>
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{editing ? name || saved!.name : t('pcApiProviders')}</span>
            {editing && active ? (
              <span className={clsx(styles.pill, styles.pillActive)}>
                <HeroIcon name="check" size={12} />
                {t('pcStatusActive')}
              </span>
            ) : null}
          </div>
        </div>
        {editing && !active ? (
          <div className={styles.panelHeadRight}>
            <Button variant="primary" size="s" onClick={() => setActiveProvider(saved!.id)}>
              {t('pcUseProvider')}
            </Button>
          </div>
        ) : null}
      </div>
      <div className={styles.panelDivider} />
      <div className={styles.form}>
        <div className={styles.field}>
          <span className={styles.fieldLabelRow}>
            <span className={styles.fieldLabel}>{t('pcSetupLabel')}</span>
          </span>
          <Select
            ariaLabel={t('pcSetupLabel')}
            className={styles.providerSelect}
            value={entryId}
            options={providerOptions}
            onChange={onEntryChange}
          />
        </div>
        {browsing ? (
          <CatalogBrowser
            onPick={(picked) => {
              setEntryId(picked.id)
              applyEntry(picked)
            }}
          />
        ) : (
          <>
            <div className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('pcApiKeyLabel')}</span>
              </span>
              <span className={styles.keyRow}>
                <input
                  className={clsx(styles.input, styles.keyInput)}
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  placeholder={t('pcApiKeyPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setApiKey(event.target.value)
                    setError(null)
                  }}
                />
                <button
                  type="button"
                  className={styles.keyToggle}
                  aria-label={t(showKey ? 'pcHideKey' : 'pcShowKey')}
                  onClick={() => setShowKey((value) => !value)}
                >
                  <HeroIcon name={showKey ? 'eye-off' : 'eye'} size={15} />
                </button>
              </span>
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('pcUrlLabel')}</span>
              </span>
              <input
                className={styles.input}
                value={baseUrl}
                placeholder={t('pcUrlHint')}
                spellCheck={false}
                onChange={(event) => onBaseUrlChange(event.target.value)}
              />
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('pcProtocolLabel')}</span>
              </span>
              <Select
                ariaLabel={t('pcProtocolLabel')}
                className={styles.providerSelect}
                value={protocolChoice}
                options={[
                  { value: 'auto', label: t('pcProtocolAuto') },
                  { value: 'openai', label: t('pcProtocolOpenAI') },
                  { value: 'openai-responses', label: t('pcProtocolResponses') },
                  { value: 'anthropic', label: t('pcProtocolAnthropic') },
                  { value: 'gemini', label: t('pcProtocolGemini') },
                ]}
                onChange={(value) => {
                  setProtocolChoice(value as 'auto' | ProviderKind)
                  setError(null)
                }}
              />
            </div>
            <div className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('pcAdvanced')}</span>
              </span>
              <div className={styles.modelRowBlock}>
                <span className={styles.fieldLabelSubtle}>{t('pcModelLabel')}</span>
                <ModelCombobox
                  value={modelId}
                  options={modelOptions}
                  placeholder={t(modelOptions.length > 0 ? 'pcModelListDefault' : 'pcModelPlaceholder')}
                  onChange={(next) => {
                    setModelId(next)
                    setError(null)
                  }}
                  onRefresh={editing ? () => void refresh() : undefined}
                  refreshing={refreshing}
                />
              </div>
            </div>
          </>
        )}
        {editing ? (
          <div className={styles.diagnostics}>
            <div className={styles.sectionHead}>
              <span className={styles.sectionLabel}>{t('pcCapabilitiesLabel')}</span>
              <Button variant="text" size="s" disabled={checking} onClick={() => void checkProvider()}>
                {t(checking ? 'pcDiagnosticsChecking' : 'pcCheckProvider')}
              </Button>
            </div>
            {capabilityReport ? <CapabilityGrid report={capabilityReport} /> : null}
            {diagnostics ? (
              <div className={styles.diagnosticChecks}>
                <span className={clsx(styles.diagnosticOverall, styles[`diagnostic-${diagnostics.overall}`])}>
                  {t(
                    diagnostics.overall === 'ok'
                      ? 'pcDiagnosticsOk'
                      : diagnostics.overall === 'degraded'
                        ? 'pcDiagnosticsDegraded'
                        : 'pcDiagnosticsError'
                  )}
                </span>
                {diagnostics.checks.map((check) => (
                  <span key={check.name} className={styles.diagnosticRow}>
                    <span
                      className={clsx(
                        styles.diagnosticDot,
                        check.ok ? styles.diagnosticDotOk : styles.diagnosticDotFail
                      )}
                      aria-hidden
                    />
                    <span>
                      {check.name}: {check.detail}
                    </span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? <div className={settingsStyles.error}>{error}</div> : null}
      </div>
      <div className={styles.footer}>
        <div className={styles.footerLead}>
          {editing ? (
            confirming ? (
              <>
                <span className={styles.confirmText}>{t('pcDeleteAsk')}</span>
                <IconButton
                  className={styles.danger}
                  icon={<IconTrashOutline16 />}
                  tooltip={t('delete')}
                  onClick={remove}
                />
                <IconButton
                  icon={<IconCloseOutline16 />}
                  tooltip={t('cancel')}
                  onClick={() => setConfirming(false)}
                />
              </>
            ) : (
              <button type="button" className={styles.deleteBtn} onClick={() => setConfirming(true)}>
                {t('providerDelete')}
              </button>
            )
          ) : null}
          <span className={styles.footerNote}>{t('pcSecurityNote')}</span>
        </div>
        <div className={styles.footerActions}>
          <Button variant="text" size="m" onClick={back}>
            {t('pcBack')}
          </Button>
          <Button variant="primary" size="m" onClick={save}>
            {t('pcSaveProvider')}
          </Button>
        </div>
      </div>
    </div>
  )
}

/* ---------- متصفح الكتالوج (More providers…) ---------- */

const CatalogBrowser = ({ onPick }: { onPick: (entry: ProviderCatalogEntry) => void }) => {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local'>('all')

  const search = query.trim().toLowerCase()
  const items = PROVIDER_CATALOG.filter((entry) => {
    if (category !== 'all' && entry.category !== category) {
      return false
    }
    if (!search) {
      return true
    }
    return (
      entry.name.toLowerCase().includes(search) || entry.baseUrl.toLowerCase().includes(search)
    )
  }).sort((a, b) => a.name.localeCompare(b.name))

  const categories: Array<{ id: typeof category; label: string }> = [
    { id: 'all', label: t('pcCatalogAll') },
    { id: 'labs', label: t('pcCatalogLabs') },
    { id: 'aggregator', label: t('pcCatalogAggregators') },
    { id: 'cloud', label: t('pcCatalogCloud') },
    { id: 'regional', label: t('pcCatalogRegional') },
    { id: 'local', label: t('pcCatalogLocal') },
  ]

  return (
    <div className={styles.catalog}>
      <div className={styles.catalogHeader}>
        <span className={styles.catalogTitle}>{t('pcCatalogTitle')}</span>
        <input
          className={styles.catalogSearch}
          value={query}
          placeholder={t('pcCatalogSearch')}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className={styles.catalogChips}>
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            className={clsx(styles.catalogChip, category === item.id && styles.catalogChipActive)}
            onClick={() => setCategory(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.catalogList} role="listbox" aria-label={t('pcCatalogTitle')}>
        {items.length === 0 ? (
          <div className={styles.catalogEmpty}>{t('pcCatalogEmpty')}</div>
        ) : (
          items.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={false}
              className={styles.catalogItem}
              title={entry.baseUrl}
              onClick={() => onPick(entry)}
            >
              <span className={styles.catalogItemName}>{entry.name}</span>
              <span className={styles.catalogItemHost}>{hostOf(entry.baseUrl)}</span>
              <span className={styles.catalogItemRegion}>{entry.region}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
