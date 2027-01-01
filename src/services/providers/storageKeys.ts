/**
 * Provider-owned storage keys — one namespace (`gemo:provider:*`).
 *
 * Legacy keys are kept only for best-effort read migration so existing users
 * keep their providers, active selection, pinned models and receipts. Writes
 * always go to the new keys.
 */

export const PROVIDER_KEYS = {
  providers: 'gemo:provider:list',
  activeProvider: 'gemo:provider:active',
  pinnedModels: 'gemo:provider:pinned-models',
  disabledModels: 'gemo:provider:disabled-models',
  modelEfforts: 'gemo:provider:model-efforts',
  operationCapabilities: 'gemo:provider:operation-capabilities',
  capabilityCache: (schemaVersion: number) => `gemo:provider:capability-cache:v${schemaVersion}`,
  visionProbe: 'gemo:provider:vision-probe',
} as const

export const LEGACY_PROVIDER_KEYS = {
  providers: 'chat-demo:providers',
  activeProvider: 'chat-demo:active-provider',
  pinnedModels: 'chat-demo:pinned-models',
  modelEfforts: 'chat-demo:model-efforts',
  operationCapabilities: 'chat-demo:operation-capabilities',
  capabilityCache: (schemaVersion: number) => `gemo:capability-cache:v${schemaVersion}`,
  visionProbe: 'gemo.visionProbe.v1',
} as const

/** Read the new key, falling back to the legacy key when the new one is missing. */
export const readStorageWithLegacy = (
  key: string,
  legacyKey: string
): string | null => {
  try {
    if (typeof localStorage === 'undefined') {
      return null
    }
    return localStorage.getItem(key) ?? localStorage.getItem(legacyKey)
  } catch {
    return null
  }
}
