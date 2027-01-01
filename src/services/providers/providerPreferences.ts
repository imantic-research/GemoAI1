/**
 * Provider preferences — UI state only (pinned models, per-model effort).
 *
 * These Zustand slices back interface choices. Provider protocol, capability
 * and diagnostic logic never reads them.
 */

import { create } from 'zustand'
import { getValidEffort, type EffortLevel } from '../reasoning/capabilities.js'
import { LEGACY_PROVIDER_KEYS, PROVIDER_KEYS, readStorageWithLegacy } from './storageKeys.js'

type PinnedModelsState = {
  map: Record<string, string[]>
}

const readPinned = (): Record<string, string[]> => {
  try {
    const raw = readStorageWithLegacy(PROVIDER_KEYS.pinnedModels, LEGACY_PROVIDER_KEYS.pinnedModels)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const map: Record<string, string[]> = {}
    for (const [providerId, ids] of Object.entries(value)) {
      if (Array.isArray(ids)) {
        const valid = ids.filter((item): item is string => typeof item === 'string')
        if (valid.length > 0) {
          map[providerId] = valid
        }
      }
    }
    return map
  } catch {
    return {}
  }
}

const writePinned = (map: Record<string, string[]>) => {
  try {
    localStorage.setItem(PROVIDER_KEYS.pinnedModels, JSON.stringify(map))
  } catch {
  }
}

export const usePinnedModels = create<PinnedModelsState>(() => ({ map: readPinned() }))

export const togglePinnedModel = (providerId: string, modelId: string) => {
  usePinnedModels.setState((state) => {
    const current = state.map[providerId] ?? []
    const next = current.includes(modelId)
      ? current.filter((item) => item !== modelId)
      : [...current, modelId]
    const map = { ...state.map }
    let nextMap: Record<string, string[]>
    if (next.length > 0) {
      map[providerId] = next
      nextMap = map
    } else {
      const { [providerId]: _removed, ...rest } = map
      void _removed
      nextMap = rest
    }
    writePinned(nextMap)
    return { map: nextMap }
  })
}

export const isModelPinned = (providerId: string, modelId: string): boolean =>
  (usePinnedModels.getState().map[providerId] ?? []).includes(modelId)

export type ModelEffort = EffortLevel

type ModelEffortState = {
  map: Record<string, ModelEffort>
}

const effortId = (providerId: string, modelId: string) => `${providerId}::${modelId}`

const readEfforts = (): Record<string, ModelEffort> => {
  try {
    const raw = readStorageWithLegacy(PROVIDER_KEYS.modelEfforts, LEGACY_PROVIDER_KEYS.modelEfforts)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const map: Record<string, ModelEffort> = {}
    for (const [key, effort] of Object.entries(value)) {
      if (
        effort === 'minimal' ||
        effort === 'low' ||
        effort === 'medium' ||
        effort === 'high' ||
        effort === 'xhigh' ||
        effort === 'max'
      ) {
        map[key] = effort
      }
    }
    return map
  } catch {
    return {}
  }
}

const writeEfforts = (map: Record<string, ModelEffort>) => {
  try {
    localStorage.setItem(PROVIDER_KEYS.modelEfforts, JSON.stringify(map))
  } catch {
  }
}

export const useModelEfforts = create<ModelEffortState>(() => ({ map: readEfforts() }))

export const setModelEffort = (
  providerId: string,
  modelId: string,
  effort: ModelEffort | undefined
) => {
  useModelEfforts.setState((state) => {
    const map = { ...state.map }
    const key = effortId(providerId, modelId)
    if (effort === undefined) {
      const { [key]: _removed, ...rest } = map
      void _removed
      writeEfforts(rest)
      return { map: rest }
    }
    map[key] = effort
    writeEfforts(map)
    return { map }
  })
}

export const getModelEffort = (providerId: string, modelId: string): ModelEffort | undefined =>
  useModelEfforts.getState().map[effortId(providerId, modelId)]

/** Resolve the saved effort for a model record through the Thinking Engine rules. */
export const resolveSavedModelEffort = (
  providerId: string,
  model: { id: string; outputModalities?: string[] } | undefined,
  modelId: string
): ModelEffort | undefined => {
  const saved = getModelEffort(providerId, modelId)
  if (saved === undefined) {
    return undefined
  }
  return getValidEffort(providerId, model ?? { id: modelId, outputModalities: [] }, saved)
}

/* ---------- Disabled models (Settings → Models visibility toggles) ---------- */

type DisabledModelsState = {
  map: Record<string, string[]>
}

const readDisabled = (): Record<string, string[]> => {
  try {
    if (typeof localStorage === 'undefined') {
      return {}
    }
    const raw = localStorage.getItem(PROVIDER_KEYS.disabledModels)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, unknown>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const map: Record<string, string[]> = {}
    for (const [providerId, ids] of Object.entries(value)) {
      if (Array.isArray(ids)) {
        const valid = ids.filter((item): item is string => typeof item === 'string')
        if (valid.length > 0) {
          map[providerId] = valid
        }
      }
    }
    return map
  } catch {
    return {}
  }
}

const writeDisabled = (map: Record<string, string[]>) => {
  try {
    localStorage.setItem(PROVIDER_KEYS.disabledModels, JSON.stringify(map))
  } catch {
  }
}

export const useDisabledModels = create<DisabledModelsState>(() => ({ map: readDisabled() }))

export const isModelEnabled = (providerId: string, modelId: string): boolean =>
  !(useDisabledModels.getState().map[providerId] ?? []).includes(modelId)

export const toggleModelEnabled = (providerId: string, modelId: string, enabled?: boolean) => {
  useDisabledModels.setState((state) => {
    const current = state.map[providerId] ?? []
    const isCurrentlyDisabled = current.includes(modelId)
    const nextEnabled = enabled ?? isCurrentlyDisabled
    const next = nextEnabled
      ? current.filter((item) => item !== modelId)
      : isCurrentlyDisabled
        ? current
        : [...current, modelId]
    const map = { ...state.map }
    let nextMap: Record<string, string[]>
    if (next.length > 0) {
      map[providerId] = next
      nextMap = map
    } else {
      const { [providerId]: _removed, ...rest } = map
      void _removed
      nextMap = rest
    }
    writeDisabled(nextMap)
    return { map: nextMap }
  })
}

export const setModelsEnabledBatch = (providerId: string, modelIds: string[], enabled: boolean) => {
  if (modelIds.length === 0) return
  useDisabledModels.setState((state) => {
    const current = new Set(state.map[providerId] ?? [])
    for (const id of modelIds) {
      if (enabled) {
        current.delete(id)
      } else {
        current.add(id)
      }
    }
    const next = [...current]
    const map = { ...state.map }
    let nextMap: Record<string, string[]>
    if (next.length > 0) {
      map[providerId] = next
      nextMap = map
    } else {
      const { [providerId]: _removed, ...rest } = map
      void _removed
      nextMap = rest
    }
    writeDisabled(nextMap)
    return { map: nextMap }
  })
}

