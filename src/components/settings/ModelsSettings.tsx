import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import {
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react'
import {
  addCustomModel,
  refreshProviderModels,
  removeCustomModel,
  setActiveProvider,
  setModelsEnabledBatch,
  setProviderDefaultModel,
  toggleModelEnabled,
  togglePinnedModel,
  useDisabledModels,
  usePinnedModels,
  useProviders,
} from '../../services/providers/store.js'
import { isChatCapableModel } from '../../services/providers/modelModality.js'
import type { DiscoveredModel, Provider } from '../../services/providers/types.js'
import { ProviderBrandLogo, providerBrandId } from './providerLogos.js'
import styles from './ModelsSettings.module.css'

type FilterTab = 'all' | 'enabled' | 'reasoning' | 'fast' | 'vision'

const formatContext = (tokens: number | null | undefined): string | null => {
  if (!tokens || tokens <= 0) return null
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000
    return `${Number.isInteger(val) ? val : val.toFixed(1)}M context`
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K context`
  }
  return `${tokens} context`
}

const formatPrice = (value: number | null | undefined): string | null => {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return null
  // Convert per-token pricing if tiny (< 0.01) into per-1M pricing, otherwise display directly.
  const perMillion = value > 0 && value < 0.01 ? value * 1_000_000 : value
  return `$${perMillion.toFixed(2)}`
}

const formatPricingLine = (model: DiscoveredModel): string | null => {
  const input = formatPrice(model.pricing?.prompt)
  const output = formatPrice(model.pricing?.completion)
  if (!input && !output) return null
  if (input && output) return `${input} in, ${output} out per 1M`
  return input ? `${input} in per 1M` : `${output} out per 1M`
}

const isVisionModel = (model: DiscoveredModel): boolean =>
  model.inputModalities?.includes('image') || /vision|vl|4o|gemini|claude-3|claude-4|nova\s*3/i.test(model.id + ' ' + model.name)

const isReasoningModel = (model: DiscoveredModel): boolean =>
  model.outputModalities?.includes('reasoning') || /reason|think|r1|o1|o3|o4|pro|max|nova 3|atlas 2(?! fast)/i.test(model.id + ' ' + model.name)

const isFastModel = (model: DiscoveredModel): boolean =>
  /mini|flash|fast|lite|haiku|instant|nano|turbo/i.test(model.id + ' ' + model.name)

export type ModelsPreviewConfig = {
  providers: Provider[]
  activeProviderId: string
  activeModelId: string
  pinnedMap?: Record<string, string[]>
  disabledMap?: Record<string, string[]>
}

type FlatModelEntry = {
  provider: Provider
  model: DiscoveredModel
  key: string
}

export const ModelsSettings = ({ preview }: { preview?: ModelsPreviewConfig } = {}) => {
  const liveProviders = useProviders((state) => state.providers)
  const liveActiveId = useProviders((state) => state.activeId)
  const livePinned = usePinnedModels((state) => state.map)
  const liveDisabled = useDisabledModels((state) => state.map)

  // Local interactive state when rendered inside DesignHarness preview.
  const [previewPinned, setPreviewPinned] = useState<Record<string, string[]>>(preview?.pinnedMap ?? {})
  const [previewDisabled, setPreviewDisabled] = useState<Record<string, string[]>>(preview?.disabledMap ?? {})
  const [previewDefault, setPreviewDefault] = useState<{ providerId: string; modelId: string }>({
    providerId: preview?.activeProviderId ?? '',
    modelId: preview?.activeModelId ?? '',
  })
  const [previewProvidersState, setPreviewProvidersState] = useState<Provider[]>(preview?.providers ?? [])

  const isPreview = Boolean(preview)
  const providers = isPreview ? previewProvidersState : liveProviders
  const activeProviderId = isPreview ? previewDefault.providerId : liveActiveId
  const pinnedMap = isPreview ? previewPinned : livePinned
  const disabledMap = isPreview ? previewDisabled : liveDisabled

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterTab>('all')
  const [refreshing, setRefreshing] = useState(false)
  const [addingOpen, setAddingOpen] = useState(false)
  const [newModelId, setNewModelId] = useState('')
  const [newModelName, setNewModelName] = useState('')
  const [newModelProviderId, setNewModelProviderId] = useState('')
  const [openRowMenuKey, setOpenRowMenuKey] = useState<string | null>(null)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!(target as HTMLElement)?.closest?.('[data-row-menu]')) {
        setOpenRowMenuKey(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  const allEntries = useMemo<FlatModelEntry[]>(() => {
    const list: FlatModelEntry[] = []
    for (const provider of providers) {
      const chatModels = provider.models.filter((m) => isChatCapableModel(m))
      const source = chatModels.length > 0 ? chatModels : provider.models
      for (const model of source) {
        list.push({
          provider,
          model,
          key: `${provider.id}::${model.id}`,
        })
      }
    }
    return list
  }, [providers])

  const defaultProvider =
    providers.find((p) => p.id === activeProviderId) ?? providers[0] ?? null
  const defaultModelId = isPreview
    ? previewDefault.modelId
    : defaultProvider?.defaultModel ?? defaultProvider?.models[0]?.id ?? ''
  const defaultModelEntry =
    allEntries.find((e) => e.provider.id === defaultProvider?.id && e.model.id === defaultModelId) ??
    allEntries[0] ??
    null

  const isEnabled = (providerId: string, modelId: string): boolean =>
    !(disabledMap[providerId] ?? []).includes(modelId)

  const isPinned = (providerId: string, modelId: string): boolean =>
    (pinnedMap[providerId] ?? []).includes(modelId)

  const setDefaultModel = (providerId: string, modelId: string) => {
    if (isPreview) {
      setPreviewDefault({ providerId, modelId })
      setPreviewDisabled((prev) => ({
        ...prev,
        [providerId]: (prev[providerId] ?? []).filter((id) => id !== modelId),
      }))
    } else {
      setActiveProvider(providerId)
      setProviderDefaultModel(providerId, modelId)
      toggleModelEnabled(providerId, modelId, true)
    }
    setOpenRowMenuKey(null)
  }

  const handleToggleEnabled = (providerId: string, modelId: string) => {
    if (isPreview) {
      setPreviewDisabled((prev) => {
        const cur = prev[providerId] ?? []
        const next = cur.includes(modelId) ? cur.filter((id) => id !== modelId) : [...cur, modelId]
        return { ...prev, [providerId]: next }
      })
      return
    }
    toggleModelEnabled(providerId, modelId)
  }

  const handleBatchToggle = (providerId: string, modelIds: string[], enableAll: boolean) => {
    if (isPreview) {
      setPreviewDisabled((prev) => {
        const cur = new Set(prev[providerId] ?? [])
        for (const id of modelIds) {
          if (enableAll) cur.delete(id)
          else cur.add(id)
        }
        return { ...prev, [providerId]: [...cur] }
      })
      return
    }
    setModelsEnabledBatch(providerId, modelIds, enableAll)
  }

  const handleTogglePin = (providerId: string, modelId: string) => {
    if (isPreview) {
      setPreviewPinned((prev) => {
        const cur = prev[providerId] ?? []
        const next = cur.includes(modelId) ? cur.filter((id) => id !== modelId) : [...cur, modelId]
        return { ...prev, [providerId]: next }
      })
    } else {
      togglePinnedModel(providerId, modelId)
    }
    setOpenRowMenuKey(null)
  }

  const handleRefreshAll = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      if (!isPreview) {
        await Promise.allSettled(
          providers
            .filter((p) => p.apiKey || /localhost|127\.0\.0\.1/.test(p.baseUrl))
            .map((p) => refreshProviderModels(p.id))
        )
      } else {
        await new Promise((r) => setTimeout(r, 400))
      }
    } finally {
      setRefreshing(false)
    }
  }

  const handleAddModel = (event: React.FormEvent) => {
    event.preventDefault()
    const cleanId = newModelId.trim()
    if (!cleanId) return
    const targetProviderId = newModelProviderId || defaultProvider?.id || providers[0]?.id
    if (!targetProviderId) return
    const model: DiscoveredModel = {
      id: cleanId,
      name: newModelName.trim() || cleanId,
      ownedBy: null,
      ready: true,
      contextLength: null,
      maxOutputTokens: null,
      inputModalities: ['text'],
      outputModalities: ['text'],
      streaming: true,
      pricing: { prompt: null, cachedPrompt: null, completion: null },
      rateLimitPerMinute: null,
    }
    if (isPreview) {
      setPreviewProvidersState((prev) =>
        prev.map((p) =>
          p.id === targetProviderId && !p.models.some((m) => m.id === cleanId)
            ? { ...p, models: [...p.models, model] }
            : p
        )
      )
    } else {
      addCustomModel(targetProviderId, model)
    }
    setNewModelId('')
    setNewModelName('')
    setAddingOpen(false)
  }

  const handleRemoveModel = (providerId: string, modelId: string) => {
    if (isPreview) {
      setPreviewProvidersState((prev) =>
        prev.map((p) =>
          p.id === providerId ? { ...p, models: p.models.filter((m) => m.id !== modelId) } : p
        )
      )
    } else {
      removeCustomModel(providerId, modelId)
    }
    setOpenRowMenuKey(null)
  }

  const enabledCount = allEntries.filter((e) => isEnabled(e.provider.id, e.model.id)).length
  const needle = query.trim().toLowerCase()

  const matchesFilter = (entry: FlatModelEntry): boolean => {
    if (needle) {
      const hay = `${entry.model.name} ${entry.model.id} ${entry.provider.name}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    switch (filter) {
      case 'enabled':
        return isEnabled(entry.provider.id, entry.model.id)
      case 'reasoning':
        return isReasoningModel(entry.model)
      case 'fast':
        return isFastModel(entry.model)
      case 'vision':
        return isVisionModel(entry.model)
      default:
        return true
    }
  }

  const filteredEntries = allEntries.filter(matchesFilter)
  const pinnedEntries = filteredEntries.filter((e) => isPinned(e.provider.id, e.model.id))

  const providerGroups = providers
    .map((provider) => {
      const groupAll = allEntries.filter((e) => e.provider.id === provider.id)
      const groupVisible = filteredEntries.filter(
        (e) => e.provider.id === provider.id && !isPinned(e.provider.id, e.model.id)
      )
      const groupOnCount = groupAll.filter((e) => isEnabled(e.provider.id, e.model.id)).length
      const groupPinnedCount = groupAll.filter((e) => isPinned(e.provider.id, e.model.id)).length
      const unpinnedIds = groupVisible.map((e) => e.model.id)
      const unpinnedOnCount = groupVisible.filter((e) => isEnabled(e.provider.id, e.model.id)).length
      return {
        provider,
        totalCount: groupAll.length,
        onCount: groupOnCount,
        pinnedCount: groupPinnedCount,
        visible: groupVisible,
        unpinnedIds,
        unpinnedOnCount,
      }
    })
    .filter((group) => group.visible.length > 0)

  const filterTabs: Array<{ id: FilterTab; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'enabled', label: 'Enabled' },
    { id: 'reasoning', label: 'Reasoning' },
    { id: 'fast', label: 'Fast' },
    { id: 'vision', label: 'Vision' },
  ]

  const renderModelRow = (entry: FlatModelEntry) => {
    const enabled = isEnabled(entry.provider.id, entry.model.id)
    const pinned = isPinned(entry.provider.id, entry.model.id)
    const isDefault =
      defaultModelEntry?.provider.id === entry.provider.id &&
      defaultModelEntry?.model.id === entry.model.id
    const metaParts = [
      formatContext(entry.model.contextLength),
      formatPricingLine(entry.model),
      isFastModel(entry.model) ? 'Fast' : null,
      isReasoningModel(entry.model) ? 'Reasoning' : null,
      isVisionModel(entry.model) ? 'Vision' : null,
    ].filter((part): part is string => Boolean(part))

    return (
      <div key={entry.key} className={styles.modelRow}>
        <div className={styles.modelInfo}>
          <div className={styles.modelTitleLine}>
            <span className={styles.modelName}>{entry.model.name || entry.model.id}</span>
            {isDefault ? <span className={styles.defaultBadge}>Default</span> : null}
          </div>
          {metaParts.length > 0 ? (
            <div className={styles.modelMeta}>{metaParts.join(' · ')}</div>
          ) : (
            <div className={styles.modelMeta}>{entry.model.id}</div>
          )}
        </div>

        <div className={styles.modelActions} data-row-menu>
          <button
            type="button"
            className={styles.moreBtn}
            aria-label={`Options for ${entry.model.name || entry.model.id}`}
            onClick={() =>
              setOpenRowMenuKey((prev) => (prev === entry.key ? null : entry.key))
            }
          >
            <MoreHorizontal size={17} strokeWidth={1.8} />
          </button>
          {openRowMenuKey === entry.key ? (
            <div className={styles.rowMenu} role="menu">
              {!isDefault ? (
                <button
                  type="button"
                  role="menuitem"
                  className={styles.rowMenuItem}
                  onClick={() => setDefaultModel(entry.provider.id, entry.model.id)}
                >
                  Set as default
                </button>
              ) : null}
              <button
                type="button"
                role="menuitem"
                className={styles.rowMenuItem}
                onClick={() => handleTogglePin(entry.provider.id, entry.model.id)}
              >
                {pinned ? 'Unpin model' : 'Pin model'}
              </button>
              {!entry.provider.builtIn || isPreview ? (
                <button
                  type="button"
                  role="menuitem"
                  className={clsx(styles.rowMenuItem, styles.rowMenuDanger)}
                  onClick={() => handleRemoveModel(entry.provider.id, entry.model.id)}
                >
                  Remove
                </button>
              ) : null}
            </div>
          ) : null}
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={`Show ${entry.model.name || entry.model.id} in model picker`}
            className={clsx(styles.toggle, enabled && styles.toggleOn)}
            onClick={() => handleToggleEnabled(entry.provider.id, entry.model.id)}
          >
            <span className={styles.toggleThumb} aria-hidden />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <h2 className={styles.title}>Models</h2>
        <p className={styles.subtitle}>
          Choose which models show up when you start a chat.
        </p>
      </header>

      {/* Model picker Card */}
      <div className={styles.groupBlock}>
        <div className={styles.card}>
          <div className={styles.pickerTop}>
            <div className={styles.toolbar}>
              <label className={styles.searchWrap}>
                <Search size={16} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
                <input
                  type="text"
                  className={styles.searchInput}
                  placeholder="Search models"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  spellCheck={false}
                />
              </label>
              <button
                type="button"
                className={styles.squareBtn}
                aria-label="Refresh models"
                onClick={() => void handleRefreshAll()}
              >
                <RefreshCw
                  size={15}
                  strokeWidth={1.85}
                  className={clsx(refreshing && styles.spin)}
                />
              </button>
              <button
                type="button"
                className={styles.addBtn}
                onClick={() => {
                  setNewModelProviderId(defaultProvider?.id ?? providers[0]?.id ?? '')
                  setAddingOpen((prev) => !prev)
                }}
              >
                <Plus size={15} strokeWidth={2} />
                <span>Add model</span>
              </button>
            </div>

            {addingOpen ? (
              <form className={styles.addForm} onSubmit={handleAddModel}>
                <input
                  className={styles.addInput}
                  placeholder="Model ID (e.g. gpt-4o-mini)"
                  value={newModelId}
                  onChange={(e) => setNewModelId(e.target.value)}
                  autoFocus
                />
                <input
                  className={styles.addInput}
                  placeholder="Display name (optional)"
                  value={newModelName}
                  onChange={(e) => setNewModelName(e.target.value)}
                />
                {providers.length > 1 ? (
                  <select
                    className={styles.addSelect}
                    value={newModelProviderId}
                    onChange={(e) => setNewModelProviderId(e.target.value)}
                    aria-label="Provider"
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <button type="submit" className={styles.addSubmit}>
                  Add
                </button>
              </form>
            ) : null}

            <div className={styles.countLine}>
              {enabledCount} of {allEntries.length} models on
            </div>

            <div className={styles.filterRow} role="tablist" aria-label="Filter models">
              {filterTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  className={clsx(styles.filterTab, filter === tab.id && styles.filterTabActive)}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {pinnedEntries.length > 0 ? (
            <div className={styles.sectionBlock}>
              <div className={styles.subGroupHead}>
                <span className={styles.subGroupTitle}>Pinned</span>
              </div>
              <div className={styles.rowsWrap}>
                {pinnedEntries.map((entry) => renderModelRow(entry))}
              </div>
            </div>
          ) : null}

          {providerGroups.map((group) => {
            const brandId = providerBrandId(group.provider)
            const allVisibleOff = group.unpinnedOnCount === 0
            return (
              <div key={group.provider.id} className={styles.sectionBlock}>
                <div className={styles.providerHead}>
                  <span className={styles.providerLeft}>
                    <span className={styles.providerLogo} aria-hidden>
                      {brandId ? (
                        <ProviderBrandLogo id={brandId} size={15} />
                      ) : (
                        <span className={styles.providerDot} />
                      )}
                    </span>
                    <span className={styles.providerName}>{group.provider.name}</span>
                    <span className={styles.providerCount}>
                      {group.onCount} of {group.totalCount} on
                      {group.pinnedCount > 0 ? `, ${group.pinnedCount} pinned` : ''}
                    </span>
                  </span>
                  {group.unpinnedIds.length > 0 ? (
                    <button
                      type="button"
                      className={styles.batchBtn}
                      onClick={() =>
                        handleBatchToggle(group.provider.id, group.unpinnedIds, allVisibleOff)
                      }
                    >
                      {allVisibleOff
                        ? `Turn on ${group.unpinnedIds.length}`
                        : `Turn off ${group.unpinnedOnCount}`}
                    </button>
                  ) : null}
                </div>
                <div className={styles.rowsWrap}>
                  {group.visible.map((entry) => renderModelRow(entry))}
                </div>
              </div>
            )
          })}

          {pinnedEntries.length === 0 && providerGroups.length === 0 ? (
            <div className={styles.emptyState}>No models match your search.</div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
