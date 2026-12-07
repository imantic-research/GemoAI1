/**
 * Gemo Cloud Auth — Firebase (v1.40.0).
 *
 * مشروع Gemo يسجّل الدخول عبر Firebase Authentication: نافذة منبثقة لـ Google
 * و Apple، وبريد/كلمة مرور للتسجيل اليدوي. ملف تعريف الهوية العام للويب فقط
 * (لا سر في هذه القيم — نفس ما تُصدره Firebase لأي تطبيق ويب).
 *
 * التوكن (ID token) يُجلب ويُحدَّث هنا ويُتاح للـ API layer عبر authStore —
 * نفس النمط الذي تستخدمه نسخة الإنتاج (gemo-cloud provider ← نفس المصدر).
 */
import { initializeApp } from 'firebase/app'
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  GoogleAuthProvider,
  OAuthProvider,
  GithubAuthProvider,
  type Auth,
} from 'firebase/auth'

export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBUVoIyWk4LeDrGy-qsSQgnA2aEpoaW2jk',
  authDomain: 'gemo-e647e.firebaseapp.com',
  projectId: 'gemo-e647e',
  storageBucket: 'gemo-e647e.firebasestorage.app',
  messagingSenderId: '525265592216',
  appId: '1:525265592216:web:fc8cfd2579c5b6156315ed',
  measurementId: 'G-D1130JYY53',
} as const

let authInstance: Auth | null = null

export const getGemoAuth = (): Auth => {
  if (!authInstance) {
    const app = initializeApp(FIREBASE_CONFIG)
    authInstance = getAuth(app)
    void setPersistence(authInstance, browserLocalPersistence).catch(() => undefined)
  }
  return authInstance
}

export const googleProvider = (): GoogleAuthProvider => {
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  return provider
}

export const appleProvider = (): OAuthProvider => new OAuthProvider('apple.com')

/**
 * v1.48.2（用户命令 «ضيف ميزه انه يضيف تسجيل بي GitHub or apple»）：
 * GitHub 登录提供方 —— 与 Google/Apple 同一弹窗管线（signInWithPopup）。
 * 提示用户先允许弹窗；若项目侧尚未启用该提供方，store 层给出诚实的
 * authErrProviderDisabled 提示（与 Apple 未启用时同一文案路径）。
 */
export const githubProvider = (): GithubAuthProvider => {
  const provider = new GithubAuthProvider()
  provider.setCustomParameters({ allow_signup: 'true' })
  return provider
}
