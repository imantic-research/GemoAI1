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
