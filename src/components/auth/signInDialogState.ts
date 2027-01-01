import { create } from 'zustand'
import type { TranslationKey } from '../../i18n/index.js'
import { signInAvailable } from '../../services/auth/firebase.js'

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
  // v3.9 — the single guard for the sign-in dialog: a deployment without
  // sign-in (local guest mode) never opens a form that cannot succeed. Every
  // caller — the rails, Settings, ensureSignedIn, openSignInWithFollowUp —
  // reaches the dialog through this action and nothing else sets `open`.
  openSignIn: (mode = 'signin') => {
    if (!signInAvailable()) return
    set({ open: true, mode, formError: null, busy: false, password: '' })
  },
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

/**
 * v0.7.0 (P1.10) — «Sign in and retry»: فعل يُنفَّذ مرة واحدة بعد نجاح الدخول
 * (إعادة إرسال الرسالة المعلّقة). openSignInWithFollowUp يسجّله، ويستهلكه
 * consumeAfterAuth بعد أن يصبح المستخدم داخل الحساب فعلاً.
 */
let afterAuthAction: (() => void) | null = null

export const openSignInWithFollowUp = (action: () => void, mode: 'signin' | 'signup' = 'signin') => {
  // v3.9 — where sign-in is not offered (local guest mode) the follow-up runs
  // at once: the Worker already identifies the guest, so nothing gates it.
  if (!signInAvailable()) {
    action()
    return
  }
  afterAuthAction = action
  useSignInDialog.getState().openSignIn(mode)
}

/** يستهلك الفعل المعلّق إن كان المستخدم داخلاً — يُستدعى عند تغيّر حالة الحساب. */
export const consumeAfterAuth = (signedIn: boolean) => {
  if (!signedIn) {
    return
  }
  const action = afterAuthAction
  afterAuthAction = null
  if (action) {
    action()
  }
}

/** للإلغاء الصريح (إغلاق نافذة الدخول دون دخول يبقي الفعل مسجلاً للمحاولة القادمة). */
export const clearAfterAuth = () => {
  afterAuthAction = null
}
