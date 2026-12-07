/**
 * Gemo Auth Store (v1.40.0) — حالة المصادقة للتطبيق كله.
 *
 * - onAuthStateChanged يملك الحقيقة الوحيدة عن تسجيل الدخول؛
 * - ID token محفوظ في الذاكرة ومُحدَّث استباقياً (كل 45 دقيقة + عند العودة
 *   للتبويب) كي يقرأه getProviderContext بشكل متزامن دون تعطيل مسار الإرسال؛
 * - عند 401 من الـ Worker نُجبر التحديث ثم نعيد المحاولة (refreshToken).
 */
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
} from 'firebase/auth'
import { getGemoAuth, googleProvider, appleProvider, githubProvider } from './firebase.js'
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
  /** v1.48.2：登录提供方（google.com / apple.com / github.com / password）——
   *  Account 卡据此显示「通过什么方式登录」，Email 行据此给出诚实的说明 */
  provider: string | null
  /** v1.48.3（用户命令 «ضيف ميزه تبع اني اقدر اضيف حساب ثانوي ربط تبع حساب
   *  بي قيتهوب او ابل مع قوقل»）：全部已关联提供方 —— Account 卡「关联账户」
   *  的唯一真源（Firebase providerData），Link/Unlink 后同步刷新 */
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
    setState({ token: '' })
    return
  }
  const refresh = async (force = false) => {
    try {
      const token = await user.getIdToken(force)
      setState({ token })
    } catch {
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
    try {
      const auth = getGemoAuth()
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
          if (!settled) {
            settled = true
            resolve()
          }
        },
        () => {
          setState({ status: 'signedOut', user: null, token: '' })
          if (!settled) {
            settled = true
            resolve()
          }
        },
      )
    } catch {
      // Firebase غير متاح (شبكة محجوبة مثلاً): التطبيق يعمل بوضع غير مسجّل
      setState({ status: 'signedOut', user: null, token: '' })
      resolve()
    }
    // شبكة بطيئة جداً: لا نحجب الواجهة أكثر من 6 ثوانٍ
    setTimeout(() => {
      if (!settled) {
        settled = true
        resolve()
      }
    }, 6000)
  })

/** توكن متزامن من الذاكرة — مسار الطلبات (getProviderContext) يقرأه مباشرة */
export const currentToken = (): string => getState().token

/** v1.48.4（401 根修 · 前置防线）：内存 token 的最近刷新时刻 ——
 *  ensureFreshToken 据此判定「是否带着陈旧身份上路」。 */
let tokenAt = 0

/**
 * v1.48.4（401 根修 · 前置防线）：发送前主动保证身份新鲜 —— token 为空或
 * 年逾 maxAgeMs（默认 50 分钟，Firebase ID token 寿命 60 分钟）时先刷新再上路。
 * 旧实现只在 45min 定时器 / 标签页回前台时刷新 —— 标签页后台挂几小时后
 * 第一条消息就带着过期 token 出门，Worker 必拒（401），而前端把 401 误报成
 * 「API Key 无效」。现在发送路径 await 本函数：陈旧 token 在出发前就换新。
 */
export const ensureFreshToken = async (maxAgeMs = 50 * 60 * 1000): Promise<string> => {
  const auth = getGemoAuth()
  const user = auth.currentUser
  if (!user) return ''
  const cached = getState().token
  if (cached && tokenAt > 0 && Date.now() - tokenAt < maxAgeMs) return cached
  try {
    // getIdToken() 自带「过期即换新」的语义 —— 不强制走网络往返
    const token = await user.getIdToken()
    if (token) {
      setState({ token })
      tokenAt = Date.now()
    }
    return getState().token
  } catch {
    // 保守回退：强制刷新一次，仍失败则如实交空（由 401 恢复分支接手）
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
}

/** إجبار تحديث التوكن (عند 401 من الـ Worker) */
export const refreshToken = async (): Promise<string> => {
  const auth = getGemoAuth()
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

/**
 * v1.57.2（用户实测 «Google sign-in failed. Please try again.» 根修）：弹窗登录
 * 失败不再一律折叠成笼统的 provider 文案。生产实况：CSP 拦下
 * apis.google.com/js/api.js（gapi）时，signInWithPopup 在开窗之前就抛
 * auth/popup-blocked —— 旧代码把它当「用户自己关了窗」静默掉，或与真实失败混成
 * 一句 «failed. Please try again.»，用户重试一百次也不会成功。现在的映射：
 * - popup-closed-by-user / cancelled-popup-request：用户自己关窗/取消 —— 静默；
 * - popup-blocked：弹窗被拦（CSP 或浏览器拦截器）→ 指名道姓的弹窗文案；
 * - unauthorized-domain：当前域名未在 Firebase Authorized domains 授权 → 指路文案；
 * - operation-not-allowed / configuration-not-found：提供方未启用；
 * - network-request-failed / network：网络错误；
 * - 其余未知码：保留原 provider 文案，并把真实错误码打进 console 供诊断。
 * 返回 null = 完全静默（用户主动取消，绝不该打扰）。
 */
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
  try {
    await signInWithPopup(getGemoAuth(), googleProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Google', error)
  }
}

export const signInWithApple: AuthAction = async () => {
  try {
    await signInWithPopup(getGemoAuth(), appleProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Apple', error)
  }
}

/** v1.48.2：GitHub 登录 —— 与 Google/Apple 同一弹窗管线，错误同一诚实文案路径 */
export const signInWithGithub: AuthAction = async () => {
  try {
    await signInWithPopup(getGemoAuth(), githubProvider())
    useSignInDialog.getState().close()
  } catch (error) {
    reportPopupFailure('Github', error)
  }
}

/** OAuth 提供方 id ↔ 弹窗工厂 —— 关联/解关联共用同一管线 */
const oauthProviderOf = (providerId: string) => {
  if (providerId === 'google.com') return googleProvider()
  if (providerId === 'apple.com') return appleProvider()
  if (providerId === 'github.com') return githubProvider()
  return null
}

/**
 * v1.48.3（用户命令 «in settings in account ضيف ميزه تبع اني اقدر اضيف حساب
 * ثانوي ربط تبع حساب بي قيتهوب او ابل مع قوقل»）：关联次要账户 ——
 * Firebase linkWithPopup：把 GitHub / Apple / Google 弹窗登录取到的身份
 * 并入当前 Firebase 账户（同一 uid 多登录方式），不是切换账户。
 *
 * v1.48.4 根修（用户命令 «مشكله ربط حساب بي قيتهوب يشتغل و لكن يقلي Could not
 * update linked accounts … صلح»）：生产实测弹窗走完却落 linkedFailed —— 根因与修复：
 * 1) 陈旧 ID token：登录久了再关联，弹窗认证成功后 Firebase 服务端仍拒
 *    （user-token-expired / requires-recent-login 落进兜底 failed）→ 链接前强制
 *    getIdToken(true) 刷新，服务端拒绝时自动再试一次（重试前再刷新一次）；
 * 2) 错误码映射不全：credential-already-in-use / provider-already-linked /
 *    requires-recent-login 之外的码（popup-blocked / operation-not-allowed /
 *    unauthorized-domain / configuration-not-found / network-request-failed /
 *    popup-closed-by-user）全部如实映射，绝不把可解释的失败摔成笼统 failed；
 * 3) 兜底 failed 现在把真实错误码打进 console，便于诊断残余未知场景。
 */
export type LinkResult =
  | 'linked'
  | /** v1.48.4：身份原本挂在用户「另一个 Gemo 账户」上 —— 已被接管并移到当前账户 */ 'moved'
  | 'already-used'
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

/** v1.48.4：从 credential-already-in-use 错误里取出弹窗换来的 OAuth 凭据 ——
 *  Firebase 官方推荐的账户恢复路径就是用它直接 signInWithCredential。 */
const credentialFromError = (error: unknown): AuthCredential | null => {
  if (typeof error !== 'object' || error === null || !('credential' in error)) return null
  const credential = (error as { credential?: unknown }).credential
  return credential && typeof credential === 'object' ? (credential as AuthCredential) : null
}

/**
 * v1.48.4 根修（用户命令 «كل حساب عنده جلسته في متصفح مش نفس جلسات و لكن حساب
 * مختلف يعني صلح بي دقه» + 实测报错 «That account already belongs to another
 * Gemo account»）：GitHub/Apple/Google 身份已被用户的另一个 Gemo 账户占用 ——
 * Firebase「一个身份只挂一个账户」的模型拒绝二次关联，这不是网络故障，重试永远失败。
 * 真正的解法 = 接管迁移（Firebase 官方 credential-recovery 模式）：
 *   1) 用弹窗刚换来的凭据 signInWithCredential 进入持有该身份的旧账户；
 *   2) unlink 把该身份从旧账户解下；
 *   3) updateCurrentUser 把会话切回当前账户（绝不把用户留在旧账户里）；
 *   4) linkWithCredential 把身份直接挂到当前账户 —— 无需再次弹窗（弹窗授权
 *      在用户手势里已完成），也就没有「二次弹窗被拦」的风险。
 * 任一步失败都先恢复当前账户会话，再如实回报 —— 绝不假装成功，绝不留下错位会话。
 */
const takeoverIdentityFromOtherAccount = async (
  auth: Auth,
  current: User,
  providerId: string,
  credential: AuthCredential,
): Promise<LinkResult> => {
  const restoreSession = async () => {
    try {
      await updateCurrentUser(auth, current)
    } catch (restoreError) {
      console.warn('[auth] takeover: restore session failed:', errorCodeOf(restoreError))
    }
  }
  let owner: User
  try {
    const signedIn = await signInWithCredential(auth, credential)
    owner = signedIn.user
  } catch (error) {
    console.warn('[auth] takeover: credential sign-in failed:', errorCodeOf(error))
    return 'already-used'
  }
  if (owner.uid === current.uid) {
    // 同一账户 —— 理论上 linkWithPopup 本就该成功；按成功处理并刷新资料
    // v1.50.0：用 live currentUser 刷新（旧快照可能缺 providerData → UI 显示
    // 「未链接」的错位对正是从这里开始的）
    syncUserFrom(auth, owner)
    return 'linked'
  }
  try {
    await unlink(owner, providerId)
  } catch (error) {
    console.warn('[auth] takeover: unlink from previous owner failed:', errorCodeOf(error))
    await restoreSession()
    return 'already-used'
  }
  await restoreSession()
  try {
    await current.getIdToken(true)
    await linkWithCredential(current, credential)
    // v1.50.0：live currentUser 刷新（linkWithCredential 后 current 引用可能陈旧）
    syncUserFrom(auth, null)
    return 'moved'
  } catch (error) {
    console.warn('[auth] takeover: final link failed:', errorCodeOf(error))
    await restoreSession()
    return 'already-used'
  }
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

/**
 * v1.50.0（用户实测根修 «لما في حساب اخر اجي اعمل ربط بي قيت هوب يقلي انت ربطت»）：
 * 链接状态唯一真源 = Firebase 当前 User 的 providerData（实时派生，无任何本地缓存）。
 * 旧 bug：linkWithPopup 成功后用「捕获时刻」的旧 User 快照刷新 store —— 该快照
 * 的 providerData 不含新挂上的 GitHub；onAuthStateChanged 若未即时重发，UI 仍显示
 * 「未链接」→ 用户再点一次 → Firebase 抛 provider-already-linked → 被映射成
 * 「已链接」错误 toast（用户看到的假拒绝）。三重根修：
 * ① 永远用「操作返回的新 User」（linkWithPopup/ linkWithCredential 的 resolved
 *   user）+ auth.currentUser 双保险刷新状态；
 * ② provider-already-linked 本质 = 该身份已经挂在本账户上 —— 不再报错：刷新状态
 *   并返回 'linked'（UI 从 toast 错误变成 row 显示已链接）；
 * ③ 同账户接管分支同样用真实 currentUser 刷新。
 */
const syncUserFrom = (auth: Auth, linked: User | null) => {
  const live = auth.currentUser ?? linked
  if (live) {
    setState({ user: toGemoUser(live) })
  }
}

export const linkProvider = async (providerId: string): Promise<LinkResult> => {
  const auth = getGemoAuth()
  const current = auth.currentUser
  const provider = oauthProviderOf(providerId)
  if (!current || !provider) return 'failed'
  // 陈旧 token 是「弹窗成功却关联失败」的头号根因 —— 先强制刷新一次
  try {
    await current.getIdToken(true)
  } catch {
    /* 刷新失败不阻塞 —— 服务端拒绝时走下方重试路径 */
  }
  try {
    const cred = await linkWithPopup(current, provider)
    // v1.50.0：用返回的新 User（含新 providerData）+ live currentUser 刷新
    syncUserFrom(auth, cred.user)
    return 'linked'
  } catch (error) {
    const first = linkFailureOf(errorCodeOf(error))
    // v1.50.0：provider-already-linked = 身份已在本账户上 —— 刷新状态如实返回
    // 成功（旧行为报「已链接」错误 toast，而 row 还显示未链接 —— 状态错位对）。
    if (first === 'already-linked') {
      syncUserFrom(auth, null)
      return 'linked'
    }
    // v1.48.4：身份挂在用户另一个 Gemo 账户上 —— 走接管迁移（见 takeover 注释），
    // 不再把「属于你自己的身份」当成死路报错。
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
    // 服务端拒绝（token 陈旧 / 需要重登）：刷新后自动再试一次 —— 多数立即成功
    try {
      await current.getIdToken(true)
      const retryCred = await linkWithPopup(current, provider)
      syncUserFrom(auth, retryCred.user)
      return 'linked'
    } catch (retryError) {
      const code = errorCodeOf(retryError)
      const result = linkFailureOf(code)
      // v1.50.0：重试路径的 already-linked 同样按成功处理（状态错位修复一致）
      if (result === 'already-linked') {
        syncUserFrom(auth, null)
        return 'linked'
      }
      // v1.48.4：重试路径同样可能撞上「身份已被另一账户占用」—— 同样接管迁移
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

/**
 * v1.48.3：解除关联 —— Firebase unlink；Firebase 要求账户至少保留一种
 * 登录方式：仅剩一种时返回 'last-provider'，UI 给出诚实提示而不假装成功。
 */
export type UnlinkResult = 'unlinked' | 'last-provider' | 'requires-reauth' | 'failed'

export const unlinkProvider = async (providerId: string): Promise<UnlinkResult> => {
  const auth = getGemoAuth()
  const current = auth.currentUser
  if (!current) return 'failed'
  if (current.providerData.length <= 1) return 'last-provider'
  try {
    await unlink(current, providerId)
    // v1.50.0：live currentUser 刷新（与链接路径同一状态真源纪律）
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
  try {
    if (dialog.mode === 'signup') {
      const credential = await createUserWithEmailAndPassword(getGemoAuth(), email, password)
      if (dialog.name.trim()) {
        await updateProfile(credential.user, { displayName: dialog.name.trim() })
      }
    } else {
      await signInWithEmailAndPassword(getGemoAuth(), email, password)
    }
    dialog.close()
  } catch (error) {
    dialog.setFormError(await authErrorKey(error))
  } finally {
    dialog.setBusy(false)
  }
}

export const signOutFromGemo: AuthAction = async () => {
  try {
    await firebaseSignOut(getGemoAuth())
    showToast({ key: 'authSignedOut' })
    // v1.48.5（用户命令 «لما اخرج من حساب اول يحذف اي بينات بقات في متصفح»）：
    // 全量本机身份清理 —— 退出即清空浏览器里这个账号留下的所有数据
    // （Firebase 会话、会话/设置/服务商记录、IndexedDB 数据库、Cache Storage），
    // 然后整页重载。旧缺陷：firebaseSignOut 只清 Firebase 自己的会话，
    // chat-demo:* 的会话/身份镜像与 IndexedDB 里的会话数据原样残留 ——
    // 下一个账号（GitHub 退出 → 新 Gmail 登录）读到旧账号的本地状态就报错。
    // 现在退出 = 一台干净的浏览器，账号切换从零开始。
    await wipeLocalAccountData()
    window.setTimeout(() => window.location.replace('/'), 350)
  } catch {
    showToast({ key: 'authFailedSignOut', type: 'error' })
  }
}

/**
 * v1.48.5 — 全量本机账号数据清理（退出登录 / 删除账号后调用）。
 * 只删 Gemo 自己的键与库 + Firebase 会话库，绝不碰第三方键：
 * - localStorage: chat-demo:*（会话/设置/服务商/模型收藏…）、gemocode:*、firebase:*（会话镜像）
 * - sessionStorage: 全清（草稿等）
 * - IndexedDB: chat-demo（会话 + 记忆）、gemo-preview-server（预览文件）、
 *   firebaseLocalStorageDb（Firebase 会话）及其 lock 库
 * - Cache Storage: 全清（预览桥/静态资产缓存，重载时自动重建）
 * 每一步独立 try/catch —— 单个存储失败绝不阻止其余清理。
 */
export const wipeLocalAccountData = async (): Promise<void> => {
  // 1) localStorage —— Gemo 应用键 + Firebase 会话镜像键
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
    /* 硬化隐私模式：localStorage 属性访问即抛错 —— 跳过，不阻塞其余清理 */
  }

  // 2) sessionStorage —— 草稿与临时状态
  try {
    sessionStorage.clear()
  } catch {
    /* 同上 */
  }

  // 3) IndexedDB —— 应用数据库 + Firebase 会话库
  if (typeof indexedDB !== 'undefined') {
    const databases = ['chat-demo', 'gemo-preview-server', 'firebaseLocalStorageDb', 'firebaseLocalStorageDb-lock']
    for (const name of databases) {
      try {
        await indexedDB.deleteDatabase(name)
      } catch {
        /* 删除失败（库被占用等）—— 其余继续 */
      }
    }
  }

  // 4) Cache Storage —— 预览桥与静态缓存（重载自动重建）
  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys()
      await Promise.all(names.map((name) => caches.delete(name)))
    }
  } catch {
    /* Cache API 不可用（file:// 等）—— 跳过 */
  }
}

/**
 * v1.48.2（用户命令 «اربطه صح بي نضام موجود تبع فاير باس … او تغير اسم حساب
 * هذه لي اريدها»）：改账户名 —— 直写 Firebase profile（updateProfile），
 * 不再是只动本机的假保存：
 * - 成功：store 里的 GemoUser 立即重算（onAuthStateChanged 对纯 profile 变更
 *   不一定重发），同时镜像到本机 displayName（侧栏 / 收起态同帧一致）；
 * - 失败：诚实 toast，不假装保存成功。
 */
export const changeAccountName = async (name: string): Promise<boolean> => {
  const auth = getGemoAuth()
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

/**
 * v1.48.2（用户命令 «او حذف حساب»）：删除账户 —— Firebase deleteUser，
 * onAuthStateChanged 自然翻到 signedOut；本机的名字/头像镜像一并清空，
 * 不留幽灵资料。需要最近登录（requires-recent-login）时返回明确状态，
 * UI 据此给出诚实的指引（退出重登后再删）而不是笼统失败。
 */
export type DeleteAccountResult = 'deleted' | 'requires-reauth' | 'failed'

export const deleteGemoAccount = async (): Promise<DeleteAccountResult> => {
  const auth = getGemoAuth()
  const current = auth.currentUser
  if (!current) return 'failed'
  try {
    await deleteUser(current)
    // 本机镜像清空 —— 头像与名字不残留（设置 store 同源清理）
    setLocalDisplayName(null)
    setLocalAvatar(null)
    // v1.48.5：删除账号 = 退出登录 —— 全量本机数据一并清空（与退出同一契约），
    // 删除后重载，浏览器回到出厂态，绝不留下旧账号的任何残余。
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
  // مزوّد لم يُفعَّل بعد في مشروع Firebase، أو نطاق غير مصرّح: رسالة واضحة
  // بدل الخطأ العام — والمستخدم يبقى قادراً على الدخول بالبريد.
  if (code.includes('operation-not-allowed') || code.includes('unauthorized-domain') || code.includes('configuration-not-found')) return 'authErrProviderDisabled'
  if (code.includes('too-many-requests')) return 'authErrTooManyRequests'
  if (code.includes('network')) return 'authErrNetwork'
  return 'authErrUnknown'
}

/**
 * بوابة المصادقة لكل مسار يستهلك Gemo Cloud (الإرسال، الأدوات، الصوت…):
 * غير مسجّل → فتح نافذة تسجيل الدخول وإرجاع false؛ المسار الحي لا يكمل بصمت.
 */
export const ensureSignedIn = (): boolean => {
  if (getState().status === 'signedIn') return true
  openSignIn('signin')
  return false
}
