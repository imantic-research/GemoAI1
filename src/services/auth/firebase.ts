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

export const githubProvider = (): GithubAuthProvider => {
  const provider = new GithubAuthProvider()
  provider.setCustomParameters({ allow_signup: 'true' })
  return provider
}
