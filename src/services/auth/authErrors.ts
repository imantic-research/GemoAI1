import type { TranslationKey } from '../../i18n/index.js'

export type PopupProvider = 'Google' | 'Apple' | 'Github'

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

export const errorCodeOf = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '').toLowerCase()
    : ''

export const isCancelledAuthCode = (code: string): boolean => {
  const c = code.toLowerCase()
  return (
    c.includes('popup-closed-by-user') ||
    c.includes('cancelled-popup-request') ||
    c.includes('user-cancelled')
  )
}

export const popupFailureToastKey = (
  provider: PopupProvider,
  code: string
): TranslationKey | null => {
  const c = code.toLowerCase()
  if (!c) return `authFailed${provider}`
  if (isCancelledAuthCode(c)) return null
  if (c.includes('popup-blocked')) return 'authErrPopupBlocked'
  if (c.includes('unauthorized-domain')) return 'authErrUnauthorizedDomain'
  if (c.includes('account-exists-with-different-credential')) {
    return 'authErrAccountExistsDifferentProvider'
  }
  if (c.includes('invalid-api-key') || c.includes('api-key-not-valid')) {
    return 'authErrInvalidApiKey'
  }
  if (c.includes('user-disabled')) return 'authErrUserDisabled'
  if (c.includes('operation-not-allowed') || c.includes('configuration-not-found')) {
    return 'authErrProviderDisabled'
  }
  if (c.includes('too-many-requests')) return 'authErrTooManyRequests'
  if (c.includes('network-request-failed') || c.includes('network')) return 'authErrNetwork'
  return `authFailed${provider}`
}

export const emailAuthErrorKey = (code: string): TranslationKey => {
  const c = code.toLowerCase()
  if (c.includes('invalid-email') || c.includes('missing-email')) return 'authErrInvalidEmail'
  if (c.includes('weak-password')) return 'authErrWeakPassword'
  if (c.includes('email-already-in-use')) return 'authErrEmailInUse'
  if (c.includes('account-exists-with-different-credential')) {
    return 'authErrAccountExistsDifferentProvider'
  }
  if (
    c.includes('invalid-credential') ||
    c.includes('wrong-password') ||
    c.includes('user-not-found')
  ) {
    return 'authErrInvalidCredentials'
  }
  if (c.includes('user-disabled')) return 'authErrUserDisabled'
  if (c.includes('invalid-api-key') || c.includes('api-key-not-valid')) {
    return 'authErrInvalidApiKey'
  }
  if (c.includes('unauthorized-domain')) return 'authErrUnauthorizedDomain'
  if (c.includes('operation-not-allowed') || c.includes('configuration-not-found')) {
    return 'authErrProviderDisabled'
  }
  if (c.includes('too-many-requests')) return 'authErrTooManyRequests'
  if (c.includes('network-request-failed') || c.includes('network')) return 'authErrNetwork'
  return 'authErrUnknown'
}

export const linkFailureOf = (code: string): LinkResult => {
  const c = code.toLowerCase()
  if (
    c.includes('credential-already-in-use') ||
    c.includes('account-exists-with-different-credential')
  ) {
    return 'already-used'
  }
  if (c.includes('provider-already-linked')) return 'already-linked'
  if (
    c.includes('requires-recent-login') ||
    c.includes('user-token-expired') ||
    c.includes('invalid-user-token')
  ) {
    return 'requires-reauth'
  }
  if (c.includes('popup-blocked')) return 'popup-blocked'
  if (
    c.includes('operation-not-allowed') ||
    c.includes('unauthorized-domain') ||
    c.includes('configuration-not-found')
  ) {
    return 'provider-disabled'
  }
  if (c.includes('network-request-failed') || c.includes('network')) return 'network'
  if (isCancelledAuthCode(c)) return 'cancelled'
  return 'failed'
}

export const isValidEmailFormat = (raw: string): boolean => {
  const email = raw.trim()
  return email.length >= 5 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)
}
