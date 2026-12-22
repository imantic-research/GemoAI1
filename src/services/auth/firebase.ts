import { initializeApp } from '@firebase/app'
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  GoogleAuthProvider,
  OAuthProvider,
  GithubAuthProvider,
  type Auth,
} from '@firebase/auth'

/**
 * v2.9 (أمر «صلح wrangler.jsonc كيف مخلي مفتاح في ملف هيك» + تحذير GitHub
 * secret-scanning) — المفتاح ما عاد يُكتب في أي ملف إطلاقاً:
 *
 *  - apiKey يُجلب وقت التشغيل من الـWorker عبر GET /v1/firebase-config
 *    (القيمة تعيش في سرّ Cloudflare حصراً — انظر wrangler.jsonc).
 *  - باقي الحقول معرّفات عامة بتصميم Firebase نفسه (كل تطبيق ويب يعرضها)،
 *    وهي التي تربط الجلسة بمشروع gemo-e647e — لا تحذير أمني عليها.
 *  - main.tsx يستدعي initFirebaseConfig() قبل أول رسم، فلا مسار يستدعي
 *    getGemoAuth() قبل جهوزية المفتاح.
 */

export const FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: 'gemo-e647e.firebaseapp.com',
  projectId: 'gemo-e647e',
  storageBucket: 'gemo-e647e.firebasestorage.app',
  messagingSenderId: '525265592216',
  appId: '1:525265592216:web:fc8cfd2579c5b6156315ed',
  measurementId: 'G-D1130JYY53',
}

let configPromise: Promise<void> | null = null
let localGuestMode = false

export const isLocalGuestMode = (): boolean => localGuestMode

/** يجلب مفتاح Firebase من الـWorker مرة واحدة قبل أول رسم (idempotent). */
export const initFirebaseConfig = (): Promise<void> => {
  if (configPromise) {
    return configPromise
  }
  configPromise = (async () => {
    if (FIREBASE_CONFIG.apiKey) {
      localGuestMode = false
      return
    }
    try {
      const response = await fetch('/v1/firebase-config', {
        headers: { Accept: 'application/json' },
      })
      if (!response.ok) {
        // فشل مؤقت (مثلاً Worker 502) — لا تُخزّن الفشل: المحاولة القادمة تعيد الجلب
        configPromise = null
        return
      }
      const body = (await response.json()) as { apiKey?: unknown; localGuestMode?: unknown }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        FIREBASE_CONFIG.apiKey = body.apiKey.trim()
        localGuestMode = false
      } else if (body.localGuestMode === true) {
        localGuestMode = true
      } else {
        localGuestMode = true
      }
    } catch {
      // أول تحميل بلا شبكة (PWA shell) — اسمح بإعادة المحاولة لاحقاً
      configPromise = null
    }
  })()
  return configPromise
}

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

export const githubProvider = (): GithubAuthProvider => {
  const provider = new GithubAuthProvider()
  provider.setCustomParameters({ allow_signup: 'true' })
  return provider
}
