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
  apiKey: '',
  authDomain: 'gemo-e647e.firebaseapp.com',
  projectId: 'gemo-e647e',
  storageBucket: 'gemo-e647e.firebasestorage.app',
  messagingSenderId: '525265592216',
  appId: '1:525265592216:web:fc8cfd2579c5b6156315ed',
  measurementId: 'G-D1130JYY53',
}

let configPromise: Promise<void> | null = null

export const initFirebaseConfig = (): Promise<void> => {
  if (configPromise) {
    return configPromise
  }
  configPromise = (async () => {
    if (FIREBASE_CONFIG.apiKey) {
      return
    }
    try {
      const response = await fetch('/v1/firebase-config', {
        headers: { Accept: 'application/json' },
      })
      if (!response.ok) {
        configPromise = null
        return
      }
      const body = (await response.json()) as { apiKey?: unknown }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) {
        FIREBASE_CONFIG.apiKey = body.apiKey.trim()
      } else {
        configPromise = null
      }
    } catch {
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
