import { create } from 'zustand'
import {
  signInWithPopup,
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
  type User,
} from '@firebase/auth'
import {
  getGemoAuth,
  googleProvider,
  appleProvider,
  githubProvider,
  initFirebaseConfig,
  isLocalGuestMode,
  FIREBASE_CONFIG,
} from './firebase.js'
import { openSignIn, useSignInDialog } from '../../components/auth/signInDialogState.js'
import { showToast } from '../../components/base/toastState.js'
import { setDisplayName as setLocalDisplayName, setAvatar as setLocalAvatar } from '../settings.js'
import type { TranslationKey } from '../../i18n/index.js'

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
  /** آخر ID token صالح في الذاكرة (يُقرأ متزامناً من مسار الطلبات) */
  token: string
}

export const useAuth = create<AuthState>(() => ({
  status: 'loading',
  user: null,
  token: '',
}))

const { getState, setState } = useAuth

/**
 * يحضّر Firebase auth بأمان: إن لم يصل مفتاح الإعداد بعد (Worker كان متوقفاً
 * عند التحميل) يعيد جلبه ثم يبني auth، ويعيد null بدل رمي خطأ يضيع بصمت —
 * كل مسارات الدخول/الربط تستخدمه فتظهر للمستخدم رسالة صادقة بدلاً من لا شيء.
 */
const ensureFirebaseAuth = async (): Promise<Auth | null> => {
  try {
    if (!FIREBASE_CONFIG.apiKey) {
      await initFirebaseConfig()
    }
    if (isLocalGuestMode() || !FIREBASE_CONFIG.apiKey) {
      return null
    }
    return getGemoAuth()
  } catch {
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

let tokenTimer: ReturnType<typeof setInterval> | null = null

const keepTokenFresh = async (user: User | null) => {
  if (tokenTimer) {
    clearInterval(tokenTimer)
    tokenTimer = null
  }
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
  await refresh(true)
  tokenTimer = setInterval(() => void refresh(true), 45 * 60 * 1000)
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') void refresh(false)
    },
    { passive: true },
  )
}

/** ربط Firebase بالمتجر — يُستدعى مرة واحدة من main.tsx قبل أول رسم */
export const bindAuth = (): Promise<void> =>
  new Promise((resolve) => {
    let settled = false
    const settle = () => {
      if (!settled) {
        settled = true
        resolve()
      }
    }
    void ensureFirebaseAuth()
      .then((auth) => {
        if (!auth) {
          setState({ status: 'signedOut', user: null, token: '' })
          settle()
          return
        }
        onAuthStateChanged(
          auth,
          (user) => {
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
            setState({ status: 'signedOut', user: null, token: '' })
            settle()
          },
        )
      })
      .catch(() => {
        setState({ status: 'signedOut', user: null, token: '' })
        settle()
      })
    setTimeout(() => settle(), 6000)
  })

/** توكن متزامن من الذاكرة — مسار الطلبات (getProviderContext) يقرأه مباشرة */
export const currentToken = (): string => getState().token

let tokenAt = 0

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

/** إجبار تحديث التوكن (عند 401 من الـ Worker) */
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
    setState({ token: '' })
    return ''
  }
}

type AuthAction = () => Promise<void>

type PopupProvider = 'Google' | 'Apple' | 'Github'

const popupFailureToastKey = (
  provider: PopupProvider,
  error: unknown,
): TranslationKey | null => {
  const code = errorCodeOf(error)
  if (!code) return `authFailed${provider}`
  if (code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) return null
  if (code.includes('popup-blocked')) return 'authErrPopupBlocked'
  if (code.includes('unauthorized-domain')) return 'authErrUnauthorizedDomain'
  if (code.includes('operation-not-allowed') || code.includes('configuration-not-found')) {
    return 'authErrProviderDisabled'
  }
  if (code.includes('network-request-failed') || code.includes('network')) return 'authErrNetwork'
  console.warn('[auth] popup sign-in failed:', code)
  return `authFailed${provider}`
}

const reportPopupFailure = (provider: PopupProvider, error: unknown): void => {
  const key = popupFailureToastKey(provider, error)
  if (key) showToast({ key, type: 'error' })
}

export const signInWithGoogle: AuthAction = async () => {
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    showToast({ key: 'authErrNetwork', type: 'error' })
    return
  }
  try {
    await signInWithPopup(auth, googleProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Google', error)
  }
}

export const signInWithApple: AuthAction = async () => {
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    showToast({ key: 'authErrNetwork', type: 'error' })
    return
  }
  try {
    await signInWithPopup(auth, appleProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Apple', error)
  }
}

export const signInWithGithub: AuthAction = async () => {
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    showToast({ key: 'authErrNetwork', type: 'error' })
    return
  }
  try {
    await signInWithPopup(auth, githubProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Github', error)
  }
}

const oauthProviderOf = (providerId: string) => {
  if (providerId === 'google.com') return googleProvider()
  if (providerId === 'apple.com') return appleProvider()
  if (providerId === 'github.com') return githubProvider()
  return null
}

export type LinkResult =
  | 'linked'
  | 'moved'
  | 'already-used'
  | 'conflict'
  | 'already-linked'
  | 'requires-reauth'
  | 'popup-blocked'
  | 'provider-disabled'
  | 'network'
  | 'cancelled'
  | 'failed'

const errorCodeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: string }).code)
    : ''

const credentialFromError = (error: unknown): AuthCredential | null => {
  if (typeof error !== 'object' || error === null || !('credential' in error)) return null
  const credential = (error as { credential?: unknown }).credential
  return credential && typeof credential === 'object' ? (credential as AuthCredential) : null
}

const restoreSession = async (auth: Auth, current: User): Promise<void> => {
  try {
    await updateCurrentUser(auth, current)
  } catch (restoreError) {
    console.warn('[auth] takeover: restore session failed:', errorCodeOf(restoreError))
    void keepTokenFresh(null)
    setState({ status: 'signedOut', user: null, token: '' })
  }
}

let pendingMove: { providerId: string; credential: AuthCredential; uid: string } | null = null

const takeoverIdentityFromOtherAccount = async (
  auth: Auth,
  current: User,
  providerId: string,
  credential: AuthCredential,
): Promise<LinkResult> => {
  let owner: User
  try {
    const signedIn = await signInWithCredential(auth, credential)
    owner = signedIn.user
  } catch (error) {
    console.warn('[auth] takeover: credential sign-in failed:', errorCodeOf(error))
    return 'already-used'
  }
  if (owner.uid === current.uid) {
    syncUserFrom(auth, owner)
    return 'linked'
  }
  pendingMove = { providerId, credential, uid: current.uid }
  await restoreSession(auth, current)
  return 'conflict'
}

export const confirmProviderMove = async (providerId: string): Promise<LinkResult> => {
  const auth = await ensureFirebaseAuth()
  if (!auth) return 'failed'
  const current = auth.currentUser
  const pending = pendingMove
  pendingMove = null
  if (!current) return 'failed'
  if (!pending || pending.providerId !== providerId) return 'failed'
  if (pending.uid !== current.uid || auth.currentUser?.uid !== current.uid) return 'requires-reauth'
  const credential = pending.credential
  let owner: User
  try {
    const signedIn = await signInWithCredential(auth, credential)
    owner = signedIn.user
  } catch (error) {
    console.warn('[auth] move: credential sign-in failed:', errorCodeOf(error))
    return 'already-used'
  }
  if (owner.uid === current.uid) {
    syncUserFrom(auth, owner)
    return 'linked'
  }
  try {
    await unlink(owner, providerId)
  } catch (error) {
    console.warn('[auth] move: unlink from previous owner failed:', errorCodeOf(error))
    await restoreSession(auth, current)
    return 'already-used'
  }
  await restoreSession(auth, current)
  let outcome: LinkResult = 'moved'
  if (auth.currentUser?.uid !== current.uid) {
    outcome = 'requires-reauth'
  } else {
    try {
      await current.getIdToken(true)
      await linkWithCredential(current, credential)
      syncUserFrom(auth, null)
    } catch (error) {
      console.warn('[auth] move: final link failed:', errorCodeOf(error))
      outcome = 'failed'
    }
  }
  if (outcome === 'moved') return outcome
  let recovered = true
  try {
    const back = await signInWithCredential(auth, credential)
    await linkWithCredential(back.user, credential)
  } catch (recoverError) {
    recovered = false
    console.warn('[auth] move: recover failed:', errorCodeOf(recoverError))
  }
  await restoreSession(auth, current)
  if (recovered) {
    if (outcome === 'failed') showToast({ key: 'linkedFailed', type: 'error' })
    return outcome
  }
  showToast({ key: 'linkedMoveRecoverFailed', type: 'error' })
  return 'failed'
}

const linkFailureOf = (code: string): LinkResult => {
  if (code.includes('credential-already-in-use') || code.includes('account-exists-with-different-credential')) {
    return 'already-used'
  }
  if (code.includes('provider-already-linked')) return 'already-linked'
  if (code.includes('requires-recent-login')) return 'requires-reauth'
  if (code.includes('user-token-expired') || code.includes('invalid-user-token')) return 'requires-reauth'
  if (code.includes('popup-blocked')) return 'popup-blocked'
  if (code.includes('operation-not-allowed') || code.includes('unauthorized-domain') || code.includes('configuration-not-found')) return 'provider-disabled'
  if (code.includes('network')) return 'network'
  if (code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) return 'cancelled'
  return 'failed'
}

const syncUserFrom = (auth: Auth, linked: User | null) => {
  const live = auth.currentUser ?? linked
  if (live) {
    setState({ user: toGemoUser(live) })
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
  }
  if (auth.currentUser?.uid !== current.uid) return 'requires-reauth'
  try {
    const cred = await linkWithPopup(current, provider)
    syncUserFrom(auth, cred.user)
    return 'linked'
  } catch (error) {
    const first = linkFailureOf(errorCodeOf(error))
    if (first === 'already-linked') {
      syncUserFrom(auth, null)
      return 'linked'
    }
    if (first === 'already-used') {
      const credential = credentialFromError(error)
      if (credential) {
        return await takeoverIdentityFromOtherAccount(auth, current, providerId, credential)
      }
      return first
    }
    if (first !== 'requires-reauth') {
      if (first === 'failed') {
        console.warn('[auth] linkWithPopup failed:', errorCodeOf(error))
      }
      return first
    }
    try {
      await current.getIdToken(true)
      if (auth.currentUser?.uid !== current.uid) return 'requires-reauth'
      const retryCred = await linkWithPopup(current, provider)
      syncUserFrom(auth, retryCred.user)
      return 'linked'
    } catch (retryError) {
      const code = errorCodeOf(retryError)
      const result = linkFailureOf(code)
      if (result === 'already-linked') {
        syncUserFrom(auth, null)
        return 'linked'
      }
      if (result === 'already-used') {
        const credential = credentialFromError(retryError)
        if (credential) {
          return await takeoverIdentityFromOtherAccount(auth, current, providerId, credential)
        }
      }
      if (result === 'failed') {
        console.warn('[auth] linkWithPopup retry failed:', code)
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
    await unlink(current, providerId)
    syncUserFrom(auth, null)
    return 'unlinked'
  } catch (error) {
    const code = errorCodeOf(error)
    if (code.includes('requires-recent-login') || code.includes('user-token-expired') || code.includes('invalid-user-token')) {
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
  const email = dialog.email.trim()
  const password = dialog.password
  if (!email || !password || password.length < 6) {
    dialog.setFormError('authEmailFormInvalid')
    return
  }
  dialog.setBusy(true)
  dialog.setFormError(null)
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    dialog.setBusy(false)
    dialog.setFormError('authErrNetwork')
    return
  }
  try {
    if (dialog.mode === 'signup') {
      const credential = await createUserWithEmailAndPassword(auth, email, password)
      const name = dialog.name.trim()
      if (name) {
        await updateProfile(credential.user, { displayName: name })
        setLocalDisplayName(name)
      }
      setState({ status: 'signedIn', user: toGemoUser(credential.user) })
    } else {
      await signInWithEmailAndPassword(auth, email, password)
    }
    dialog.close()
  } catch (error) {
    dialog.setFormError(await authErrorKey(error))
  } finally {
    dialog.setBusy(false)
  }
}

export const signOutFromGemo: AuthAction = async () => {
  const auth = await ensureFirebaseAuth()
  if (!auth) {
    showToast({ key: 'authFailedSignOut', type: 'error' })
    return
  }
  try {
    await firebaseSignOut(auth)
    showToast({ key: 'authSignedOut' })
    await wipeLocalAccountData()
    window.setTimeout(() => window.location.replace('/'), 350)
  } catch {
    showToast({ key: 'authFailedSignOut', type: 'error' })
  }
}

export const wipeLocalAccountData = async (): Promise<void> => {
  try {
    const doomed: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (
        key &&
        (key.startsWith('chat-demo:') || key.startsWith('gemocode:') || key.startsWith('firebase:'))
      ) {
        doomed.push(key)
      }
    }
    for (const key of doomed) {
      localStorage.removeItem(key)
    }
  } catch {
  }

  try {
    sessionStorage.clear()
  } catch {
  }

  if (typeof indexedDB !== 'undefined') {
    const databases = ['chat-demo', 'gemo-preview-server', 'firebaseLocalStorageDb', 'firebaseLocalStorageDb-lock']
    for (const name of databases) {
      try {
        await indexedDB.deleteDatabase(name)
      } catch {
      }
    }
  }

  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys()
      await Promise.all(names.map((name) => caches.delete(name)))
    }
  } catch {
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
    setLocalDisplayName(null)
    setLocalAvatar(null)
    await wipeLocalAccountData()
    window.setTimeout(() => window.location.replace('/'), 350)
    return 'deleted'
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: string }).code)
      : ''
    if (code.includes('requires-recent-login')) return 'requires-reauth'
    return 'failed'
  }
}

const authErrorKey = async (error: unknown): Promise<TranslationKey> => {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: string }).code)
    : ''
  if (code.includes('invalid-email') || code.includes('missing-email')) return 'authErrInvalidEmail'
  if (code.includes('weak-password')) return 'authErrWeakPassword'
  if (code.includes('email-already-in-use')) return 'authErrEmailInUse'
  if (code.includes('invalid-credential') || code.includes('wrong-password') || code.includes('user-not-found')) return 'authErrInvalidCredentials'
  if (code.includes('operation-not-allowed') || code.includes('unauthorized-domain') || code.includes('configuration-not-found')) return 'authErrProviderDisabled'
  if (code.includes('too-many-requests')) return 'authErrTooManyRequests'
  if (code.includes('network')) return 'authErrNetwork'
  return 'authErrUnknown'
}

export const ensureSignedIn = (): boolean => {
  if (getState().status === 'signedIn' || isLocalGuestMode()) return true
  openSignIn('signin')
  return false
}
