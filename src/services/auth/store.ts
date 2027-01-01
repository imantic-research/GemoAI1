import { create } from 'zustand'
import {
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithCredential,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  deleteUser,
  linkWithPopup,
  linkWithCredential,
  unlink,
  updateCurrentUser,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type Auth,
  type AuthCredential,
  type AuthProvider,
  type User,
} from '@firebase/auth'
import {
  getGemoAuth,
  ensureAuthPersistence,
  googleProvider,
  appleProvider,
  githubProvider,
  initFirebaseConfig,
  isLocalGuestMode,
  isEmbeddedFrame,
  credentialFromAuthError,
  FIREBASE_CONFIG,
} from './firebase.js'
import {
  emailAuthErrorKey,
  errorCodeOf,
  isValidEmailFormat,
  linkFailureOf,
  popupFailureToastKey,
  type LinkResult,
  type PopupProvider,
} from './authErrors.js'
import { openSignIn, useSignInDialog } from '../../components/auth/signInDialogState.js'
import { showToast } from '../../components/base/toastState.js'
import { setDisplayName as setLocalDisplayName, setAvatar as setLocalAvatar } from '../settings.js'

export type { LinkResult } from './authErrors.js'

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn'

export type GemoUser = {
  uid: string
  email: string | null
  displayName: string | null
  photoURL: string | null
  provider: string | null
  providers: string[]
}

type AuthState = {
  status: AuthStatus
  user: GemoUser | null
  /** Latest valid ID token in memory (read synchronously by request paths) */
  token: string
}

export const useAuth = create<AuthState>(() => ({
  status: 'loading',
  user: null,
  token: '',
}))

const { getState, setState } = useAuth

/**
 * Prevents transient onAuthStateChanged updates from flashing another user's
 * account/token into the UI while inspecting a conflicting credential during
 * account-link takeover flows.
 */
let suppressAuthSync = false
let authUnsubscribe: (() => void) | null = null
let activeVisibilityHandler: (() => void) | null = null
let tokenTimer: ReturnType<typeof setInterval> | null = null
let tokenAt = 0
let redirectChecked = false

const ensureFirebaseAuth = async (): Promise<Auth | null> => {
  try {
    if (!FIREBASE_CONFIG.apiKey) {
      await initFirebaseConfig()
    }
    if (isLocalGuestMode() || !FIREBASE_CONFIG.apiKey) {
      return null
    }
    const auth = getGemoAuth()
    await ensureAuthPersistence(auth)
    return auth
  } catch (error) {
    console.warn('[auth] failed to initialize Firebase Auth:', errorCodeOf(error) || error)
    return null
  }
}

const toGemoUser = (user: User): GemoUser => ({
  uid: user.uid,
  email: user.email,
  displayName: user.displayName,
  photoURL: user.photoURL,
  provider: user.providerData[0]?.providerId ?? null,
  providers: user.providerData.map((entry) => entry.providerId),
})

const detachVisibilityListener = () => {
  if (activeVisibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', activeVisibilityHandler)
    activeVisibilityHandler = null
  }
}

const keepTokenFresh = async (user: User | null) => {
  if (tokenTimer) {
    clearInterval(tokenTimer)
    tokenTimer = null
  }
  detachVisibilityListener()
  if (!user) {
    tokenAt = 0
    setState({ token: '' })
    return
  }
  const refresh = async (force = false) => {
    try {
      const token = await user.getIdToken(force)
      if (token) {
        tokenAt = Date.now()
      } else {
        tokenAt = 0
      }
      setState({ token })
    } catch {
      tokenAt = 0
      setState({ token: '' })
    }
  }
  await refresh(false)
  tokenTimer = setInterval(() => void refresh(true), 45 * 60 * 1000)
  if (typeof document !== 'undefined') {
    activeVisibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        void refresh(false)
      }
    }
    document.addEventListener('visibilitychange', activeVisibilityHandler, { passive: true })
  }
}

const handlePendingRedirectResult = async (auth: Auth): Promise<void> => {
  if (redirectChecked) return
  redirectChecked = true
  try {
    const result = await getRedirectResult(auth)
    if (result?.user) {
      setState({ status: 'signedIn', user: toGemoUser(result.user) })
      void keepTokenFresh(result.user)
      useSignInDialog.getState().close()
    }
  } catch (error) {
    const code = errorCodeOf(error)
    if (!code) return
    const key = popupFailureToastKey('Google', code)
    if (code.includes('unauthorized-domain') && typeof window !== 'undefined') {
      console.warn('[auth] unauthorized domain for redirect:', window.location.hostname)
    } else if (key) {
      console.warn('[auth] redirect sign-in failed:', code)
    }
    if (key) {
      showToast({ key, type: 'error' })
    }
  }
}

/** Binds Firebase Auth state to the Zustand store (idempotent). */
export const bindAuth = (): Promise<void> =>
  new Promise((resolve) => {
    listenForSignedOut()
    let settled = false
    const settle = () => {
      if (!settled) {
        settled = true
        resolve()
      }
    }
    void ensureFirebaseAuth()
      .then(async (auth) => {
        if (!auth) {
          setState({ status: 'signedOut', user: null, token: '' })
          settle()
          return
        }
        // Check for completed redirect auth first (Safari/iOS/popup-blocked fallback)
        await handlePendingRedirectResult(auth)

        authUnsubscribe?.()
        authUnsubscribe = onAuthStateChanged(
          auth,
          (user) => {
            if (suppressAuthSync) {
              return
            }
            if (user) {
              setState({ status: 'signedIn', user: toGemoUser(user) })
              void keepTokenFresh(user)
            } else {
              void keepTokenFresh(null)
              setState({ status: 'signedOut', user: null, token: '' })
            }
            settle()
          },
          () => {
            if (suppressAuthSync) return
            setState({ status: 'signedOut', user: null, token: '' })
            settle()
          }
        )
      })
      .catch(() => {
        setState({ status: 'signedOut', user: null, token: '' })
        settle()
      })
    setTimeout(() => settle(), 6000)
  })

/** Synchronous in-memory ID token for request paths. */
export const currentToken = (): string => getState().token

export const hasFreshCachedToken = (maxAgeMs = 50 * 60 * 1000): boolean =>
  Boolean(getState().token && tokenAt > 0 && Date.now() - tokenAt < maxAgeMs)

export const ensureFreshToken = async (maxAgeMs = 50 * 60 * 1000): Promise<string> => {
  const cached = getState().token
  if (cached && tokenAt > 0 && Date.now() - tokenAt < maxAgeMs) return cached
  const auth = await ensureFirebaseAuth()
  if (!auth) return ''
  const user = auth.currentUser
  if (!user) return ''
  try {
    const token = await user.getIdToken()
    if (token) {
      setState({ token })
      tokenAt = Date.now()
    }
    return getState().token
  } catch {
    try {
      const token = await user.getIdToken(true)
      setState({ token })
      tokenAt = Date.now()
      return token
    } catch {
      tokenAt = 0
      setState({ token: '' })
      return ''
    }
  }
}

/** Force-refresh token on 401 from backend. */
export const refreshToken = async (): Promise<string> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return ''
  const user = auth.currentUser
  if (!user) return ''
  try {
    const token = await user.getIdToken(true)
    setState({ token })
    tokenAt = Date.now()
    return token
  } catch {
    tokenAt = 0
    setState({ token: '' })
    return ''
  }
}

type AuthAction = () => Promise<void>

const reportPopupFailure = (provider: PopupProvider, error: unknown): void => {
  const code = errorCodeOf(error)
  if (code.includes('unauthorized-domain') && typeof window !== 'undefined') {
    console.warn(
      `[auth] ${provider} popup blocked: hostname "${window.location.hostname}" is not in Firebase Authorized Domains.`
    )
  } else if (code && !code.includes('popup-closed-by-user') && !code.includes('cancelled-popup-request')) {
    console.warn(`[auth] ${provider} popup sign-in failed:`, code)
  }
  const key = popupFailureToastKey(provider, code)
  if (key) {
    showToast({ key, type: 'error' })
    const dialog = useSignInDialog.getState()
    if (dialog.open) {
      dialog.setFormError(key)
    }
  }
}

const runOAuthPopupSignIn = async (
  providerName: PopupProvider,
  createProvider: () => AuthProvider
): Promise<void> => {
  const dialog = useSignInDialog.getState()
  if (dialog.busy) return
  dialog.setBusy(true)
  dialog.setFormError(null)
  try {
    const auth = await ensureFirebaseAuth()
    if (!auth) {
      dialog.setFormError('authErrNotConfigured')
      showToast({ key: 'authErrNotConfigured', type: 'error' })
      return
    }
    const provider = createProvider()
    try {
      const cred = await signInWithPopup(auth, provider)
      setState({ status: 'signedIn', user: toGemoUser(cred.user) })
      void keepTokenFresh(cred.user)
      dialog.close()
    } catch (error) {
      const code = errorCodeOf(error)
      // Fallback to redirect ONLY when popup is blocked in a top-level browsing context
      if (code.includes('popup-blocked') && !isEmbeddedFrame()) {
        try {
          await signInWithRedirect(auth, provider)
          return
        } catch (redirectError) {
          reportPopupFailure(providerName, redirectError)
          return
        }
      }
      reportPopupFailure(providerName, error)
    }
  } finally {
    dialog.setBusy(false)
  }
}

export const signInWithGoogle: AuthAction = () => runOAuthPopupSignIn('Google', googleProvider)

export const signInWithApple: AuthAction = () => runOAuthPopupSignIn('Apple', appleProvider)

export const signInWithGithub: AuthAction = () => runOAuthPopupSignIn('Github', githubProvider)

const oauthProviderOf = (providerId: string): AuthProvider | null => {
  if (providerId === 'google.com') return googleProvider()
  if (providerId === 'apple.com') return appleProvider()
  if (providerId === 'github.com') return githubProvider()
  return null
}

const restoreSession = async (auth: Auth, current: User): Promise<boolean> => {
  try {
    await updateCurrentUser(auth, current)
    setState({ status: 'signedIn', user: toGemoUser(current) })
    return true
  } catch (restoreError) {
    console.warn('[auth] restore session failed:', errorCodeOf(restoreError))
    void keepTokenFresh(null)
    setState({ status: 'signedOut', user: null, token: '' })
    return false
  }
}

const syncUserFrom = (auth: Auth, linked: User | null) => {
  const live = auth.currentUser ?? linked
  if (live) {
    setState({ status: 'signedIn', user: toGemoUser(live) })
  }
}

let pendingMove: { providerId: string; credential: AuthCredential; uid: string } | null = null

const inspectConflictingIdentity = async (
  auth: Auth,
  current: User,
  providerId: string,
  credential: AuthCredential
): Promise<LinkResult> => {
  suppressAuthSync = true
  try {
    let owner: User
    try {
      const signedIn = await signInWithCredential(auth, credential)
      owner = signedIn.user
    } catch (error) {
      console.warn('[auth] takeover inspect failed:', errorCodeOf(error))
      return 'already-used'
    }
    if (owner.uid === current.uid) {
      try {
        await owner.reload()
      } catch {
        // Ignore transient reload error
      }
      syncUserFrom(auth, owner)
      return 'linked'
    }
    pendingMove = { providerId, credential, uid: current.uid }
    await restoreSession(auth, current)
    return 'conflict'
  } finally {
    if (auth.currentUser?.uid !== current.uid) {
      await restoreSession(auth, current)
    }
    suppressAuthSync = false
  }
}

export const confirmProviderMove = async (providerId: string): Promise<LinkResult> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return 'failed'
  const current = auth.currentUser
  const pending = pendingMove
  pendingMove = null
  if (!current) return 'failed'
  if (!pending || pending.providerId !== providerId) return 'failed'
  if (pending.uid !== current.uid) return 'requires-reauth'

  const credential = pending.credential
  suppressAuthSync = true
  let owner: User | null = null
  let unlinked = false

  try {
    try {
      const signedIn = await signInWithCredential(auth, credential)
      owner = signedIn.user
    } catch (error) {
      console.warn('[auth] move: credential sign-in failed:', errorCodeOf(error))
      await restoreSession(auth, current)
      return 'already-used'
    }

    if (owner.uid === current.uid) {
      syncUserFrom(auth, owner)
      return 'linked'
    }

    try {
      await unlink(owner, providerId)
      unlinked = true
    } catch (error) {
      const code = errorCodeOf(error)
      console.warn('[auth] move: unlink from previous owner failed:', code)
      await restoreSession(auth, current)
      return code.includes('requires-recent-login') ? 'requires-reauth' : 'already-used'
    }

    const restored = await restoreSession(auth, current)
    if (!restored || auth.currentUser?.uid !== current.uid) {
      return 'requires-reauth'
    }

    try {
      await current.getIdToken(true)
      const linked = await linkWithCredential(current, credential)
      try {
        await linked.user.reload()
      } catch {
        // Ignore transient reload error
      }
      syncUserFrom(auth, linked.user)
      return 'moved'
    } catch (error) {
      const code = errorCodeOf(error)
      if (code.includes('provider-already-linked')) {
        try {
          await current.reload()
        } catch {
          // Ignore transient reload error
        }
        syncUserFrom(auth, current)
        return 'moved'
      }
      console.warn('[auth] move: final link failed:', code)
      if (unlinked && owner) {
        let recovered = true
        try {
          const back = await signInWithCredential(auth, credential)
          if (back.user.uid !== current.uid) {
            await linkWithCredential(back.user, credential).catch(() => undefined)
          }
        } catch (recoverError) {
          recovered = false
          console.warn('[auth] move: recover failed:', errorCodeOf(recoverError))
        }
        await restoreSession(auth, current)
        if (!recovered) {
          showToast({ key: 'linkedMoveRecoverFailed', type: 'error' })
          return 'failed'
        }
      }
      showToast({ key: 'linkedFailed', type: 'error' })
      return code.includes('requires-recent-login') ? 'requires-reauth' : 'failed'
    }
  } finally {
    if (auth.currentUser?.uid !== current.uid) {
      await restoreSession(auth, current)
    }
    suppressAuthSync = false
    if (auth.currentUser) {
      syncUserFrom(auth, auth.currentUser)
      void keepTokenFresh(auth.currentUser)
    }
  }
}

export const linkProvider = async (providerId: string): Promise<LinkResult> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return 'failed'
  const current = auth.currentUser
  const provider = oauthProviderOf(providerId)
  if (!current || !provider) return 'failed'

  try {
    await current.getIdToken(true)
  } catch {
    // Allow linkWithPopup to report requires-reauth explicitly if needed
  }
  if (auth.currentUser?.uid !== current.uid) return 'requires-reauth'

  const attemptLink = async (): Promise<LinkResult> => {
    const cred = await linkWithPopup(current, provider)
    try {
      await cred.user.reload()
    } catch {
      // Ignore transient reload error
    }
    syncUserFrom(auth, cred.user)
    return 'linked'
  }

  try {
    return await attemptLink()
  } catch (error) {
    const code = errorCodeOf(error)
    const first = linkFailureOf(code)
    if (first === 'already-linked') {
      try {
        await current.reload()
      } catch {
        // Ignore
      }
      syncUserFrom(auth, current)
      return 'linked'
    }
    if (first === 'already-used') {
      const credential = credentialFromAuthError(providerId, error)
      if (credential) {
        return await inspectConflictingIdentity(auth, current, providerId, credential)
      }
      return first
    }
    if (first === 'provider-disabled' && code.includes('unauthorized-domain') && typeof window !== 'undefined') {
      console.warn(
        `[auth] link unauthorized domain: add "${window.location.hostname}" in Firebase Authorized Domains.`
      )
      return first
    }
    if (first !== 'requires-reauth') {
      if (first === 'failed') {
        console.warn('[auth] linkWithPopup failed:', code)
      }
      return first
    }

    // One clean token-refresh retry on expired token / recent-login errors
    try {
      await current.getIdToken(true)
      if (auth.currentUser?.uid !== current.uid) return 'requires-reauth'
      return await attemptLink()
    } catch (retryError) {
      const retryCode = errorCodeOf(retryError)
      const result = linkFailureOf(retryCode)
      if (result === 'already-linked') {
        syncUserFrom(auth, current)
        return 'linked'
      }
      if (result === 'already-used') {
        const credential = credentialFromAuthError(providerId, retryError)
        if (credential) {
          return await inspectConflictingIdentity(auth, current, providerId, credential)
        }
      }
      if (result === 'failed') {
        console.warn('[auth] linkWithPopup retry failed:', retryCode)
      }
      return result
    }
  }
}

export type UnlinkResult = 'unlinked' | 'last-provider' | 'requires-reauth' | 'failed'

export const unlinkProvider = async (providerId: string): Promise<UnlinkResult> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return 'failed'
  const current = auth.currentUser
  if (!current) return 'failed'
  if (current.providerData.length <= 1) return 'last-provider'
  try {
    const updated = await unlink(current, providerId)
    try {
      await updated.reload()
    } catch {
      // Ignore transient reload error
    }
    syncUserFrom(auth, updated)
    return 'unlinked'
  } catch (error) {
    const code = errorCodeOf(error)
    if (code.includes('cannot-unlink-last-provider')) {
      return 'last-provider'
    }
    if (
      code.includes('requires-recent-login') ||
      code.includes('user-token-expired') ||
      code.includes('invalid-user-token')
    ) {
      return 'requires-reauth'
    }
    if (code) {
      console.warn('[auth] unlink failed:', code)
    }
    return 'failed'
  }
}

export const signInWithEmail: AuthAction = async () => {
  const dialog = useSignInDialog.getState()
  if (dialog.busy) return
  const email = dialog.email.trim()
  const password = dialog.password
  if (!isValidEmailFormat(email) || password.length < 6) {
    dialog.setFormError('authEmailFormInvalid')
    return
  }
  dialog.setBusy(true)
  dialog.setFormError(null)
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    dialog.setBusy(false)
    dialog.setFormError('authErrNotConfigured')
    return
  }
  try {
    if (dialog.mode === 'signup') {
      const credential = await createUserWithEmailAndPassword(auth, email, password)
      const name = dialog.name.trim()
      if (name) {
        try {
          await updateProfile(credential.user, { displayName: name })
          setLocalDisplayName(name)
        } catch {
          // Account creation succeeded; displayName can be edited later in Profile
        }
      }
      setState({ status: 'signedIn', user: toGemoUser(credential.user) })
      void keepTokenFresh(credential.user)
    } else {
      const credential = await signInWithEmailAndPassword(auth, email, password)
      setState({ status: 'signedIn', user: toGemoUser(credential.user) })
      void keepTokenFresh(credential.user)
    }
    dialog.close()
  } catch (error) {
    const code = errorCodeOf(error)
    if (code.includes('unauthorized-domain') && typeof window !== 'undefined') {
      console.warn(`[auth] unauthorized domain: ${window.location.hostname}`)
    }
    dialog.setFormError(emailAuthErrorKey(code))
  } finally {
    dialog.setBusy(false)
  }
}

const SIGN_OUT_SYNC_CHANNEL = 'gemo-auth-sync'
const SIGN_OUT_RELOAD_FALLBACK_MS = 1800
const DB_DELETE_TIMEOUT_MS = 1200

let authSyncChannel: BroadcastChannel | null = null
let authSyncListening = false

const getAuthSyncChannel = (): BroadcastChannel | null => {
  if (typeof BroadcastChannel === 'undefined') return null
  if (!authSyncChannel) {
    try {
      authSyncChannel = new BroadcastChannel(SIGN_OUT_SYNC_CHANNEL)
    } catch {
      return null
    }
  }
  return authSyncChannel
}

/** Tell other Gemo tabs that the account signed out, so they close their
 *  database connections and return to the signed-out app too. */
const announceSignedOut = (): void => {
  const channel = getAuthSyncChannel()
  if (!channel) return
  try {
    channel.postMessage({ type: 'signed-out' })
  } catch {
    // Channel unavailable
  }
}

const listenForSignedOut = (): void => {
  if (authSyncListening) return
  const channel = getAuthSyncChannel()
  if (!channel) return
  authSyncListening = true
  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: unknown } | null
    if (data?.type !== 'signed-out') return
    void (async () => {
      try {
        const { closeChatDB } = await import('../chat/db.js')
        await closeChatDB()
      } catch {
        // Best effort
      }
      if (typeof window !== 'undefined') {
        window.location.replace('/')
      }
    })()
  }
}

/** Best-effort delete that never blocks sign-out: a database held open by an
 *  old tab resolves as "blocked" instead of hanging forever. */
const deleteDatabaseSafely = (name: string): Promise<'deleted' | 'blocked' | 'failed'> =>
  new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve('failed')
      return
    }
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: 'deleted' | 'blocked' | 'failed') => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(result)
    }
    try {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => finish('deleted')
      request.onerror = () => finish('failed')
      request.onblocked = () => finish('blocked')
    } catch {
      finish('failed')
      return
    }
    timer = setTimeout(() => finish('blocked'), DB_DELETE_TIMEOUT_MS)
  })

export const signOutFromGemo: AuthAction = async () => {
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    showToast({ key: 'authFailedSignOut', type: 'error' })
    return
  }
  try {
    await firebaseSignOut(auth)
  } catch {
    showToast({ key: 'authFailedSignOut', type: 'error' })
    return
  }
  void keepTokenFresh(null)
  setState({ status: 'signedOut', user: null, token: '' })
  showToast({ key: 'authSignedOut' })
  announceSignedOut()
  // Local cleanup must never keep the user on a loading screen. Return to
  // the app at once, with a hard fallback if cleanup stalls.
  const fallback = window.setTimeout(
    () => window.location.replace('/'),
    SIGN_OUT_RELOAD_FALLBACK_MS
  )
  try {
    await clearLocalAuthState()
  } catch {
    // Ignore — the reload below still clears the signed-in UI.
  }
  window.clearTimeout(fallback)
  window.location.replace('/')
}

/**
 * v3.8.1 (مراجعة «قدراته قوية لكن انحُدّت وانخربت»): مسح حالة الدخول فقط.
 *
 * الجذر: كانت هذه الدالة (اسمها السابق wipeLocalAccountData) تحذف قاعدة
 * المحادثات كاملة (IndexedDB «chat-demo») وكل مفاتيح chat-demo:* وgemocode:*
 * — الإعدادات والتعليمات والذاكرة والمهارات ومكتبة التدفعات — والذاكرة
 * المؤقتة وكل الكاشات. والمحادثات محلية فقط بلا مزامنة سحابية، فكان
 * «Sign out» يمسح كل تاريخ المستخدم بلا تأكيد ولا رجعة، بينما نص الواجهة
 * (profileDeleteDesc) يقول «Your chat history stays on this device».
 *
 * الآن: تُمسح مفاتيح firebase:* وقاعدة persistence الخاصة بـ Firebase فقط،
 * فيخرج المستخدم فعلاً من حسابه وتبقى محادثاته وإعداداته وذاكرته على جهازه.
 */
export const clearLocalAuthState = async (): Promise<void> => {
  try {
    const doomed: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && key.startsWith('firebase:')) {
        doomed.push(key)
      }
    }
    for (const key of doomed) {
      localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage access restrictions
  }

  // Firebase Auth's own persistence lives in IndexedDB on current SDKs.
  if (typeof indexedDB !== 'undefined') {
    const databases = ['firebaseLocalStorageDb', 'firebaseLocalStorageDb-lock']
    await Promise.all(databases.map((name) => deleteDatabaseSafely(name)))
  }
}

export const changeAccountName = async (name: string): Promise<boolean> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return false
  const current = auth.currentUser
  if (!current) return false
  const trimmed = name.trim()
  try {
    await updateProfile(current, { displayName: trimmed || null })
    setState({ user: toGemoUser(current) })
    setLocalDisplayName(trimmed || null)
    showToast({ key: 'profileChangesSaved' })
    return true
  } catch {
    showToast({ key: 'authErrUnknown', type: 'error' })
    return false
  }
}

export type DeleteAccountResult = 'deleted' | 'requires-reauth' | 'failed'

export const deleteGemoAccount = async (): Promise<DeleteAccountResult> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return 'failed'
  const current = auth.currentUser
  if (!current) return 'failed'
  try {
    await deleteUser(current)
    void keepTokenFresh(null)
    setLocalDisplayName(null)
    setLocalAvatar(null)
    // The account is gone; its chats stay on this device (profileDeleteDesc).
    await clearLocalAuthState()
    window.setTimeout(() => window.location.replace('/'), 350)
    return 'deleted'
  } catch (error) {
    const code = errorCodeOf(error)
    if (code.includes('requires-recent-login')) return 'requires-reauth'
    return 'failed'
  }
}

export const ensureSignedIn = (): boolean => {
  if (getState().status === 'signedIn' || isLocalGuestMode()) return true
  openSignIn('signin')
  return false
}
