/**
 * حالة نافذة تسجيل الدخول (v1.40.0) — Modality واحدة: 'signin' | 'signup'.
 * تُفتح من: زر الشريط الجانبي للمستخدم غير المسجّل، وبوابة ensureSignedIn
 * عند أول إرسال، وقائمة الحساب بعد الخروج.
 */
import { create } from 'zustand'
import type { TranslationKey } from '../../i18n/index.js'

type SignInDialogState = {
  open: boolean
  mode: 'signin' | 'signup'
  name: string
  email: string
  password: string
  busy: boolean
  formError: TranslationKey | null
  openSignIn: (mode?: 'signin' | 'signup') => void
  close: () => void
  setMode: (mode: 'signin' | 'signup') => void
  setName: (name: string) => void
  setEmail: (email: string) => void
  setPassword: (password: string) => void
  setBusy: (busy: boolean) => void
  setFormError: (error: TranslationKey | null) => void
}

export const useSignInDialog = create<SignInDialogState>((set) => ({
  open: false,
  mode: 'signin',
  name: '',
  email: '',
  password: '',
  busy: false,
  formError: null,
  openSignIn: (mode = 'signin') =>
    set({ open: true, mode, formError: null, busy: false, password: '' }),
  close: () => set({ open: false, formError: null }),
  setMode: (mode) => set({ mode, formError: null }),
  setName: (name) => set({ name }),
  setEmail: (email) => set({ email }),
  setPassword: (password) => set({ password }),
  setBusy: (busy) => set({ busy }),
  setFormError: (formError) => set({ formError }),
}))

export const openSignIn = (mode?: 'signin' | 'signup') =>
  useSignInDialog.getState().openSignIn(mode)
