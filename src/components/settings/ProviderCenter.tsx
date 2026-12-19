import clsx from 'clsx'
import { useState } from 'react'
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
import { isChatCapableModel } from '../../services/providers/modelModality.js'
import { PROVIDER_CATALOG, catalogModel, type ProviderCatalogEntry } from '../../services/providers/catalog.js'
import type { Provider } from '../../services/providers/types.js'
import { notifyTestResult } from '../../services/notifications/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Select } from '../base/Select.js'
import { Tooltip } from '../base/Tooltip.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { ProviderBrandLogo, providerBrandId } from './providerLogos.js'
import settingsStyles from './Settings.module.css'
import styles from './ProviderCenter.module.css'

/* Provider Center v4 — (أمر «رح نعيد تصميم صفحة provider from 0 مثل صور
 * هذه و متكامل مع نظامنا بدقة تصميم»): إعادة بناء من الصفر على المرجع
 * المُقاس (لقطات Model Providers):
 *
 * 1) البطاقة الكبيرة بلا ارتفاع مقفول — كان height: clamp(420px…) يقصّ
 *    أسفل اللوحة (قدرات مقطوعة عند الحافة في لقطة المستخدم) ويترك فراغاً
 *    عملاقاً تحت قائمة قصيرة. الآن المحتوى يحجز ارتفاعه والصفحة تتمرر
 *    كوحدة واحدة: لا قص، لا فراغ مصطنع.
 * 2) القائمة اليسرى كما في الصورة: قرص هوية 34px → اسم + حالة بنقطة
 *    مربعة صغيرة → سهم للصف المحدد فقط.
 * 3) لوحة «API providers» الفارغة كما في الصورة الأولى: بطاقة داخلية
 *    بحدود، عنوان «No API providers yet» + علامة ؟ + زر «Add provider»
 *    الممتلئ في المنتصف — وبعده يُكشف نموذج الإضافة نفسه.
 * 4) النموذج (لوحة الإضافة/التحرير): ترويسة (قرص + عنوان + ؟) + فاصل +
 *    حقول بدقة 36px وحدود حقل مرئية كما في الصورة الثانية، Advanced سطر
 *    خفيف مكشوف، والقدرات مع زر Check.
 */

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

/* علامة «?» الدائرية الصغيرة مع Tooltip — كما في الصورة بجانب كل حقل. */
const HelpMark = ({ text }: { text: string }) => (
  <Tooltip content={text}>
    <button type="button" className={styles.helpMark} aria-label={text}>
      ?
    </button>
  </Tooltip>
)

/* المحاور العشرة الرسمية للقدرات — من محرك القدرات نفسه (بلا افتراضات). */
const CapabilityGrid = ({ report }: { report: ModelCapabilityReport }) => {
  const t = useTranslate()
  const caps = report.capabilities
  const label = (state: string): string =>
    state === 'supported'
      ? t('pcCapabilitySupported')
      : state === 'unsupported'
        ? t('pcCapabilityUnsupported')
        : t('pcCapabilityUnknown')
  const numberLabel = (value: number | null): string =>
    value === null ? t('pcCapabilityUnknown') : formatContext(value)
  const rows: Array<{ label: string; value: string; state: string }> = [
    { label: t('pcAxisContext'), value: numberLabel(caps.contextWindow), state: caps.contextWindow === null ? 'unknown' : 'supported' },
    { label: t('pcAxisMaxOutput'), value: numberLabel(caps.maxOutputTokens), state: caps.maxOutputTokens === null ? 'unknown' : 'supported' },
    { label: t('pcAxisVision'), value: label(caps.vision), state: caps.vision },
    { label: t('pcAxisTools'), value: label(caps.toolCalling), state: caps.toolCalling },
    { label: t('pcAxisReasoning'), value: label(caps.reasoning), state: caps.reasoning },
    { label: t('pcAxisStreaming'), value: label(caps.streaming), state: caps.streaming },
    { label: t('pcAxisStructured'), value: label(caps.structuredOutput), state: caps.structuredOutput },
    { label: t('pcAxisImage'), value: label(caps.imageGeneration), state: caps.imageGeneration },
    { label: t('pcAxisAudio'), value: label(caps.audio), state: caps.audio },
    { label: t('pcAxisEmbeddings'), value: label(caps.embeddings), state: caps.embeddings },
  ]
  return (
    <div className={styles.capabilities}>
      {rows.map((row) => (
        <span key={row.label} className={clsx(styles.capability, styles[`capability-${row.state}`])}>
          <span className={styles.capabilityLabel}>{row.label}</span>
          <span className={styles.capabilityValue}>{row.value}</span>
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
        <CloudPanel />
      ) : selection.kind === 'api' ? (
        apiFormOpen ? (
          <ProviderFormPanel
            provider={null}
            onSelectProvider={(id) => setSelection({ kind: 'provider', id })}
            onSelectCloud={() => setSelection({ kind: 'cloud' })}
          />
        ) : (
          <ApiProvidersEmptyPanel onAdd={() => setRevealingForm(true)} />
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
        <CloudPanel />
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
            <HelpMark text={t('pcApiHelp')} />
          </div>
        </div>
      </div>
      <div className={styles.panelDivider} />
      <div className={styles.emptyState}>
        <div className={styles.emptyTitleRow}>
          <span className={styles.emptyTitle}>{t('pcNoProvidersYet')}</span>
          <HelpMark text={t('pcApiHelp')} />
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
              <HeroIcon name="check" size={10} />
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
          <HelpMark text={t('pcCloudHelp')} />
        </div>
        {user ? (
          <div className={styles.authConnected}>
            <span className={styles.authCheckCircle} aria-hidden>
              <IconCheckOutline16 />
            </span>
            <span className={styles.authConnectedText}>{t('pcCloudConnectedAs', { email: user.email ?? '' })}</span>
          </div>
        ) : (
          <div>
            <Button variant="primary" size="m" onClick={() => openSignIn('signin')}>
              {t('authSignInAction')}
            </Button>
          </div>
        )}
      </section>
      <section className={styles.section}>
        <div className={styles.sectionHead}>
          <span className={styles.sectionLabel}>{t('pcSectionModel')}</span>
          <HelpMark text={t('pcAdvancedModelHint')} />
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

  const initialEntry = saved ? catalogEntryById(PROVIDER_CATALOG.find((entry) => entry.baseUrl === normalizeBaseUrl(saved.baseUrl))?.id ?? CUSTOM_ID) : null
  const initialEntryId = initialEntry ? initialEntry.id : editing ? CUSTOM_ID : 'openrouter'
  const initialPreset = initialEntry ?? (editing ? null : catalogEntryById('openrouter'))
  const [entryId, setEntryId] = useState<string>(initialEntryId)
  const [name, setName] = useState(saved?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(
    saved?.baseUrl ?? initialPreset?.baseUrl ?? ''
  )
  const [apiKey, setApiKey] = useState(saved?.apiKey ?? '')
  const [modelId, setModelId] = useState(
    saved?.defaultModel ?? initialPreset?.models[0]?.id ?? ''
  )
  const [customModel, setCustomModel] = useState('')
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
    setModelId(picked.models[0]?.id ?? '')
    setCustomModel('')
    setError(null)
  }

  const onEntryChange = (value: string) => {
    setEntryId(value)
    setError(null)
    if (value === CUSTOM_ID || value === MORE_ID) {
      return
    }
    const picked = catalogEntryById(value)
    if (picked) {
      applyEntry(picked)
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

  const chosenModel = customModel.trim() || modelId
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
    if (editing) {
      try {
        updateProviderInput(saved!.id, { name, baseUrl: normalized, apiKey: key })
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
        name: entry?.name ?? hostOf(normalized),
        baseUrl: normalized,
        kind: 'openai',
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
      setModelId(saved.defaultModel ?? '')
      setCustomModel('')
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
                <HeroIcon name="check" size={10} />
                {t('pcStatusActive')}
              </span>
            ) : null}
            <HelpMark text={t('pcApiHelp')} />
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
            <HelpMark text={t('pcSetupHint')} />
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
                <HelpMark text={t('pcApiKeyHint')} />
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
                <HelpMark text={t('pcUrlHelp')} />
              </span>
              <input
                className={styles.input}
                value={baseUrl}
                placeholder={t('pcUrlHint')}
                spellCheck={false}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setError(null)
                }}
              />
            </div>
            <details className={styles.advanced} open={editing && (saved?.models.length ?? 0) === 0}>
              <summary className={styles.advancedSummary}>
                <span className={styles.advancedChevron} aria-hidden>
                  <IconChevronDownOutline14 />
                </span>
                <span className={styles.advancedLabel}>{t('pcAdvanced')}</span>
              </summary>
              <div className={styles.advancedBody}>
                <div className={styles.field}>
                  <span className={styles.fieldLabelRow}>
                    <span className={styles.fieldLabel}>{t('pcModelLabel')}</span>
                    <HelpMark text={t('pcAdvancedModelHint')} />
                  </span>
                  <div className={styles.modelRow}>
                    <Select
                      ariaLabel={t('pcModelLabel')}
                      className={styles.modelSelect}
                      value={modelId}
                      placeholder={t(modelOptions.length > 0 ? 'pcModelListDefault' : 'pcModelPlaceholder')}
                      options={modelOptions}
                      disabled={modelOptions.length === 0}
                      onChange={(value) => {
                        setModelId(value)
                        setError(null)
                      }}
                    />
                    {editing ? (
                      <IconButton
                        icon={refreshing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
                        tooltip={t('providerRefreshModels')}
                        disabled={refreshing}
                        onClick={() => void refresh()}
                      />
                    ) : null}
                  </div>
                </div>
                <div className={styles.field}>
                  <span className={styles.fieldLabelRow}>
                    <span className={styles.fieldLabel}>{t('pcCustomModelLabel')}</span>
                    <HelpMark text={t('pcCustomModelHint')} />
                  </span>
                  <input
                    className={styles.input}
                    value={customModel}
                    placeholder="gpt-4.1 / claude-sonnet-4 / deepseek-chat …"
                    spellCheck={false}
                    onChange={(event) => {
                      setCustomModel(event.target.value)
                      setError(null)
                    }}
                  />
                </div>
              </div>
            </details>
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
