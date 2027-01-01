import { getApp, getApps, initializeApp } from '@firebase/app'
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  GoogleAuthProvider,
  OAuthProvider,
  GithubAuthProvider,
  type Auth,
  type AuthCredential,
} from '@firebase/auth'

/**
 * Firebase Web Client Configuration for Gemo AI (project: gemo-e647e).
 *
 * Resolution order for apiKey:
 *  1. Runtime override from GET /v1/firebase-config (server env FIREBASE_API_KEY)
 *  2. VITE_FIREBASE_API_KEY build env (if provided)
 *  3. Public Firebase web client apiKey for project gemo-e647e below
 *
 * Firebase web apiKeys are public browser identifiers scoped by authorized
 * domains and Firebase Security Rules — using the project's client config
 * ensures Google, Apple, GitHub, email auth, and account linking always work
 * even when /v1/firebase-config is unreachable or FIREBASE_API_KEY is unset.
 */
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBUVoIyWk4LeDrGy-qsSQgnA2aEpoaW2jk',
  authDomain: 'gemo-e647e.firebaseapp.com',
  projectId: 'gemo-e647e',
  storageBucket: 'gemo-e647e.firebasestorage.app',
  messagingSenderId: '525265592216',
  appId: '1:525265592216:web:fc8cfd2579c5b6156315ed',
  measurementId: 'G-D1130JYY53',
}

const envApiKey =
  typeof import.meta !== 'undefined' &&
  typeof (import.meta as { env?: Record<string, unknown> }).env?.VITE_FIREBASE_API_KEY === 'string'
    ? String((import.meta as { env?: Record<string, unknown> }).env?.VITE_FIREBASE_API_KEY).trim()
    : ''

export const FIREBASE_CONFIG = {
  ...DEFAULT_FIREBASE_CONFIG,
  apiKey: envApiKey || DEFAULT_FIREBASE_CONFIG.apiKey,
}

let configPromise: Promise<void> | null = null
let localGuestMode = false

export const isLocalGuestMode = (): boolean => localGuestMode

/**
 * v3.9 — whether this deployment offers sign-in at all.
 *
 * False only when the Worker explicitly declared local guest mode (no
 * FIREBASE_API_KEY on the server): guests are identified by the Worker, so a
 * sign-in form could never succeed and is never offered. The mode flag decides,
 * not the key — in guest mode the bundled default key is still present.
 *
 * Boot default: until /v1/firebase-config settles the answer is `true`, which
 * is exactly the behaviour before this helper existed. main.tsx awaits the
 * config before the first render, so the first paint already sees the final
 * value; should a render ever run earlier, a Firebase deployment must not
 * flicker its sign-in entry away, and a guest deployment is still protected by
 * the guard on the sign-in dialog itself.
 */
export const signInAvailable = (): boolean => !localGuestMode && Boolean(FIREBASE_CONFIG.apiKey)

/**
 * Optionally refreshes Firebase config from /v1/firebase-config once at boot.
 * Never wipes out the working default project config on network errors or
 * empty server responses so sign-in does not falsely fail with a network error.
 */
export const initFirebaseConfig = (): Promise<void> => {
  if (configPromise) {
    return configPromise
  }
  configPromise = (async () => {
    try {
      const response = await fetch('/v1/firebase-config', {
        headers: { Accept: 'application/json' },
      })
      if (!response.ok) {
        return
      }
      const body = (await response.json()) as {
        apiKey?: unknown
        projectId?: unknown
        authDomain?: unknown
        localGuestMode?: unknown
      }
      // v3.0 — إعلان السيرفر الصريح يسبق كل شيء: عندما يقول الووركر
      // «localGuestMode: true» فهو صاحب قرار النشر بلا مصادقة (لا يوجد
      // FIREBASE_API_KEY على السيرفر) — حتى لو حملت الحزمة مفتاح الويب
      // الافتراضي. لا يُفعَّل إلا بإعلان صريح، فالأوضاع الأخرى تبقى كما
      // كانت (مفتاح من السيرفر أو الافتراضي المدمج = دخول حقيقي).
      if (body.localGuestMode === true) {
        localGuestMode = true
      }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        const nextKey = body.apiKey.trim()
        if (nextKey !== FIREBASE_CONFIG.apiKey) {
          FIREBASE_CONFIG.apiKey = nextKey
          // Reset cached instance only if apiKey changed before first sign-in
          if (!authInstance) {
            persistencePromise = null
          }
        }
        localGuestMode = false
      }
      if (typeof body.projectId === 'string' && body.projectId.trim() && !authInstance) {
        FIREBASE_CONFIG.projectId = body.projectId.trim()
      }
      if (typeof body.authDomain === 'string' && body.authDomain.trim() && !authInstance) {
        FIREBASE_CONFIG.authDomain = body.authDomain.trim()
      }
      // If server returned empty key (and no explicit guest declaration) but we
      // have a valid client config, stay ready for real Firebase Auth rather
      // than locking the user into guest mode.
      if (!localGuestMode && FIREBASE_CONFIG.apiKey) {
        localGuestMode = false
      }
    } catch {
      // Offline shell / unreachable config endpoint: keep valid default config.
      if (!FIREBASE_CONFIG.apiKey) {
        configPromise = null
      }
    }
  })()
  return configPromise
}

let authInstance: Auth | null = null
let persistencePromise: Promise<void> | null = null

export const getGemoAuth = (): Auth => {
  if (!authInstance) {
    const app = getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG)
    authInstance = getAuth(app)
  }
  return authInstance
}

/**
 * Ensures Firebase Auth persistence is initialized before opening popups or
 * redirects, gracefully falling back in restricted storage / private browsing.
 */
export const ensureAuthPersistence = async (auth: Auth): Promise<void> => {
  if (persistencePromise) {
    return persistencePromise
  }
  persistencePromise = (async () => {
    try {
      await setPersistence(auth, browserLocalPersistence)
    } catch {
      try {
        await setPersistence(auth, browserSessionPersistence)
      } catch {
        try {
          await setPersistence(auth, inMemoryPersistence)
        } catch {
          // Keep Firebase default persistence
        }
      }
    }
  })()
  return persistencePromise
}

export const googleProvider = (): GoogleAuthProvider => {
  const provider = new GoogleAuthProvider()
  provider.addScope('profile')
  provider.addScope('email')
  provider.setCustomParameters({ prompt: 'select_account' })
  return provider
}

export const appleProvider = (): OAuthProvider => {
  const provider = new OAuthProvider('apple.com')
  provider.addScope('email')
  provider.addScope('name')
  return provider
}

export const githubProvider = (): GithubAuthProvider => {
  const provider = new GithubAuthProvider()
  provider.addScope('read:user')
  provider.addScope('user:email')
  provider.setCustomParameters({ allow_signup: 'true' })
  return provider
}

/**
 * Modular SDK v9+ credential extraction from FirebaseError.
 * In modular Firebase Auth, `error.credential` is frequently undefined —
 * provider-specific `credentialFromError` extracts the real AuthCredential.
 */
export const credentialFromAuthError = (
  providerId: string | null,
  error: unknown
): AuthCredential | null => {
  if (typeof error !== 'object' || error === null) return null
  const firebaseErr = error as Parameters<typeof GoogleAuthProvider.credentialFromError>[0]
  try {
    if (providerId === 'google.com') {
      const cred = GoogleAuthProvider.credentialFromError(firebaseErr)
      if (cred) return cred
    } else if (providerId === 'apple.com') {
      const cred = OAuthProvider.credentialFromError(firebaseErr)
      if (cred) return cred
    } else if (providerId === 'github.com') {
      const cred = GithubAuthProvider.credentialFromError(firebaseErr)
      if (cred) return cred
    }
  } catch {
    // Fall through to generic extraction
  }
  if ('credential' in error) {
    const credential = (error as { credential?: unknown }).credential
    if (credential && typeof credential === 'object') {
      return credential as AuthCredential
    }
  }
  return null
}

/** Pure helper: determines whether an Auth error code requires user feedback. */
export const isCancelledPopupError = (code: string): boolean =>
  code.includes('popup-closed-by-user') ||
  code.includes('cancelled-popup-request') ||
  code.includes('user-cancelled')

/** Pure helper: detects restricted iframe / embedded contexts where redirect fails. */
export const isEmbeddedFrame = (): boolean => {
  if (typeof window === 'undefined') return false
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}
