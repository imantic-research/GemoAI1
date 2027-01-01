/**
 * v3.9 — Guest device credential (client side).
 *
 * Root problem this closes (owner review: «هوية الضيف بالـWorker مربوطة بالـIP
 * وUser-Agent، فيمكن تجاوز الحصة اليومية»): the Worker derived a guest's
 * identity from IP + User-Agent, so changing one header minted a new identity
 * and a new daily token budget.
 *
 * Now the Worker issues this device a signed credential once
 * (POST /v1/guest-credential — HMAC, no account, no device data), and every
 * Gemo Cloud request presents it as `X-Gemo-Device`. The Worker recognises the
 * device from the signature alone; the legacy IP-only identity remains the
 * fallback, so the app keeps working offline, on old clients and whenever
 * issuance is rate-limited.
 *
 * Guarantees:
 *  - Never throws and never blocks the first paint: issuance runs in the
 *    background after the Firebase config is known.
 *  - A stored credential that is still inside its renewal window is reused
 *    without any network call at boot (offline-friendly).
 *  - Nothing here is a secret: the credential only identifies the device.
 */

const STORAGE_KEY = 'chat-demo:device-credential'
const FETCH_TIMEOUT_MS = 8_000

export type StoredDeviceCredential = {
  credential: string
  expiresAt: number
  /** After this instant the client asks the Worker for a fresh credential. */
  renewAfter: number
}

type CredentialBody = Partial<StoredDeviceCredential> & { valid?: unknown }

let current: StoredDeviceCredential | null = readStored()
let bootstrapping: Promise<void> | null = null

const isValidShape = (value: unknown): value is StoredDeviceCredential =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as StoredDeviceCredential).credential === 'string' &&
  (value as StoredDeviceCredential).credential.length > 0 &&
  typeof (value as StoredDeviceCredential).expiresAt === 'number' &&
  typeof (value as StoredDeviceCredential).renewAfter === 'number'

function readStored(): StoredDeviceCredential | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!isValidShape(parsed)) return null
    return parsed.expiresAt > Date.now() ? parsed : null
  } catch {
    return null
  }
}

const persist = (value: StoredDeviceCredential | null): void => {
  current = value
  try {
    if (value) localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage unavailable (private mode quota): the credential lives for this session only.
  }
}

/** The current credential, or null when this device has none yet. */
export const currentDeviceCredential = (): StoredDeviceCredential | null => current

/**
 * Request headers that identify this device to the Worker. Empty when no
 * credential is available — the Worker then falls back to its network identity.
 */
export const deviceHeaders = (): Record<string, string> =>
  current && current.expiresAt > Date.now() ? { 'X-Gemo-Device': current.credential } : {}

/**
 * Makes sure this device holds a fresh credential. Idempotent; concurrent calls
 * share one request. Resolves even when the Worker is unreachable or declines.
 */
export const ensureDeviceCredential = (): Promise<void> => {
  if (bootstrapping) return bootstrapping
  bootstrapping = (async () => {
    const now = Date.now()
    if (current && now < current.renewAfter && now < current.expiresAt) return
    try {
      const response = await fetch('/v1/guest-credential', {
        method: 'POST',
        headers: { ...deviceHeaders(), Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!response.ok) return
      const body = (await response.json()) as CredentialBody
      if (typeof body.credential === 'string' && body.credential && typeof body.expiresAt === 'number') {
        persist({
          credential: body.credential,
          expiresAt: body.expiresAt,
          renewAfter: typeof body.renewAfter === 'number' ? body.renewAfter : body.expiresAt,
        })
      }
    } catch {
      // Offline or timed out: keep whatever the device already has and retry on the next boot.
    }
  })()
  bootstrapping.finally(() => {
    bootstrapping = null
  })
  return bootstrapping
}

/**
 * Supplies the Firebase session token (null for guests). Injected from the app
 * entry (main.tsx) so this module — reached by every provider request — never
 * imports the auth store and its Firebase dependency graph.
 */
let authTokenProvider: (() => string | null) | null = null

export const setAuthTokenProvider = (provider: (() => string | null) | null): void => {
  authTokenProvider = provider
}

/** The Firebase session token when signed in, else null (guest). */
export const sessionToken = (): string | null => {
  try {
    return authTokenProvider?.() ?? null
  } catch {
    return null
  }
}

/**
 * v3.9 — one identity sync per boot (POST /v1/me): the Worker records the
 * device (or the signed-in account) in its `users` table and answers with the
 * quota snapshot. Runs after the credential is ensured so the recorded uid is
 * the device's own. Never throws; the result is not needed on the client.
 */
export const syncGuestIdentity = async (): Promise<void> => {
  try {
    const token = sessionToken()
    const response = await fetch('/v1/me', {
      method: 'POST',
      headers: { ...deviceHeaders(), Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    // Drain the body so the connection returns to the pool.
    await response.arrayBuffer().catch(() => undefined)
  } catch {
    // Offline or unavailable: identity is still derived per request by the Worker.
  }
}

/** Drops the stored credential (sign-in with a real account, tests). */
export const clearDeviceCredential = (): void => persist(null)

/** Test hook: restores the module to a known state. */
export const resetDeviceCredentialForTests = (value: StoredDeviceCredential | null): void => {
  current = value
  bootstrapping = null
}
