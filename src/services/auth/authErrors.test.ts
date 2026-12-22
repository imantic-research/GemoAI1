import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emailAuthErrorKey,
  errorCodeOf,
  isCancelledAuthCode,
  isValidEmailFormat,
  linkFailureOf,
  popupFailureToastKey,
} from './authErrors'

test('errorCodeOf extracts normalized lowercase Firebase error codes', () => {
  assert.equal(errorCodeOf({ code: 'auth/Popup-Blocked' }), 'auth/popup-blocked')
  assert.equal(errorCodeOf(new Error('nope')), '')
  assert.equal(errorCodeOf(null), '')
})

test('popupFailureToastKey handles Google/Apple/GitHub error codes accurately', () => {
  assert.equal(popupFailureToastKey('Google', 'auth/popup-closed-by-user'), null)
  assert.equal(popupFailureToastKey('Google', 'auth/cancelled-popup-request'), null)
  assert.equal(popupFailureToastKey('Google', 'auth/popup-blocked'), 'authErrPopupBlocked')
  assert.equal(popupFailureToastKey('Google', 'auth/unauthorized-domain'), 'authErrUnauthorizedDomain')
  assert.equal(
    popupFailureToastKey('Google', 'auth/account-exists-with-different-credential'),
    'authErrAccountExistsDifferentProvider'
  )
  assert.equal(popupFailureToastKey('Google', 'auth/invalid-api-key'), 'authErrInvalidApiKey')
  assert.equal(popupFailureToastKey('Google', 'auth/network-request-failed'), 'authErrNetwork')
  assert.equal(popupFailureToastKey('Apple', 'auth/operation-not-allowed'), 'authErrProviderDisabled')
  assert.equal(popupFailureToastKey('Github', ''), 'authFailedGithub')
})

test('emailAuthErrorKey distinguishes credential, config, and network errors', () => {
  assert.equal(emailAuthErrorKey('auth/invalid-email'), 'authErrInvalidEmail')
  assert.equal(emailAuthErrorKey('auth/weak-password'), 'authErrWeakPassword')
  assert.equal(emailAuthErrorKey('auth/email-already-in-use'), 'authErrEmailInUse')
  assert.equal(emailAuthErrorKey('auth/invalid-credential'), 'authErrInvalidCredentials')
  assert.equal(emailAuthErrorKey('auth/user-disabled'), 'authErrUserDisabled')
  assert.equal(emailAuthErrorKey('auth/invalid-api-key'), 'authErrInvalidApiKey')
  assert.equal(emailAuthErrorKey('auth/unauthorized-domain'), 'authErrUnauthorizedDomain')
  assert.equal(emailAuthErrorKey('auth/too-many-requests'), 'authErrTooManyRequests')
  assert.equal(emailAuthErrorKey('auth/network-request-failed'), 'authErrNetwork')
})

test('linkFailureOf classifies linking conflicts and cancellation accurately', () => {
  assert.equal(linkFailureOf('auth/credential-already-in-use'), 'already-used')
  assert.equal(linkFailureOf('auth/account-exists-with-different-credential'), 'already-used')
  assert.equal(linkFailureOf('auth/provider-already-linked'), 'already-linked')
  assert.equal(linkFailureOf('auth/requires-recent-login'), 'requires-reauth')
  assert.equal(linkFailureOf('auth/user-token-expired'), 'requires-reauth')
  assert.equal(linkFailureOf('auth/popup-blocked'), 'popup-blocked')
  assert.equal(linkFailureOf('auth/unauthorized-domain'), 'provider-disabled')
  assert.equal(linkFailureOf('auth/network-request-failed'), 'network')
  assert.equal(linkFailureOf('auth/popup-closed-by-user'), 'cancelled')
  assert.equal(isCancelledAuthCode('auth/user-cancelled'), true)
})

test('isValidEmailFormat rejects malformed emails and accepts valid ones', () => {
  assert.equal(isValidEmailFormat('user@example.com'), true)
  assert.equal(isValidEmailFormat('  a@b.co  '), true)
  assert.equal(isValidEmailFormat(''), false)
  assert.equal(isValidEmailFormat('not-an-email'), false)
  assert.equal(isValidEmailFormat('user@domain'), false)
})
