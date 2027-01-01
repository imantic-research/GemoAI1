#!/usr/bin/env node
// v3.9 contract tests — the guest device credential (اعتماد جهاز الضيف).
//
// Owner review («هوية الضيف بالـWorker مربوطة بالـIP وUser-Agent، فيمكن
// تجاوز الحصة اليومية»): the root fix is a signed credential the Worker
// issues once per device. These tests pin every guarantee the design relies on:
//   1. a verified credential is the guest identity and is stable across calls;
//   2. tampered, expired, foreign-signed or malformed credentials never become
//      an identity — the caller falls back to the legacy network identity;
//   3. the legacy fallback ignores the User-Agent (the old bypass is closed);
//   4. issuance is rate-limited per network and the validate-only path is free;
//   5. the SPA only sends the credential to Gemo Cloud, never to third parties.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const credential = await loadUnit('worker/src/guestCredential')
const auth = await loadUnit('worker/src/auth')
const rateLimit = await loadUnit('worker/src/rateLimit')
const guestRoute = await loadUnit('worker/src/routes/guest')

const request = (ip, headers = {}) =>
  new Request('https://gemo.example/v1/chat/completions', {
    headers: { 'CF-Connecting-IP': ip, 'User-Agent': 'Mozilla/5.0 (test)', ...headers },
  })

const env = (overrides = {}) => ({
  DB: undefined,
  FIREBASE_API_KEY: '',
  FIREBASE_PROJECT_ID: '',
  GEMO_BASE_URL: 'https://upstream.example/v1',
  GEMO_API_KEY: 'provider-key-for-tests',
  GEMO_SCOPE_BASE_URL: '',
  GEMO_SCOPE_KEY: '',
  ...overrides,
})

test('v3.9 guest credential: a verified credential is a stable identity, distinct from the network identity', async () => {
  const issued = await credential.issueGuestCredential(env())
  assert.ok(issued, 'a signing key exists, so a credential is issued')
  assert.ok(issued.credential.startsWith('gguest1.'), 'versioned prefix')

  const verdict = await credential.verifyGuestCredential(env(), issued.credential)
  assert.equal(verdict.ok, true)
  assert.equal(verdict.claims.v, 1)
  assert.equal(verdict.claims.exp - verdict.claims.iat, credential.GUEST_CREDENTIAL_TTL_MS)
  assert.deepEqual(Object.keys(verdict.claims).sort(), ['exp', 'iat', 'jti', 'v'], 'no device data in the payload')
  assert.equal(issued.renewAfter - issued.claims.iat, credential.GUEST_CREDENTIAL_RENEW_AFTER_MS)

  const header = { [credential.GUEST_CREDENTIAL_HEADER]: issued.credential }
  const a = await auth.guestUserFor(request('203.0.113.7', header), env())
  const b = await auth.guestUserFor(request('203.0.113.7', header), env())
  const moved = await auth.guestUserFor(request('198.51.100.9', header), env())
  assert.equal(a.uid, b.uid, 'stable across calls')
  assert.equal(a.uid, moved.uid, 'the device keeps its identity when the network changes')
  assert.ok(a.uid.startsWith('guest:'))
  const networkOnly = await auth.guestUserFor(request('203.0.113.7'), env())
  assert.notEqual(a.uid, networkOnly.uid, 'a device identity is not the shared network identity')
})

test('v3.9 guest credential: tampering, forgery and expiry never mint an identity', async () => {
  const issued = await credential.issueGuestCredential(env())
  const [prefix, payload, signature] = issued.credential.split('.')

  const flippedSignature = `${prefix}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`
  assert.equal((await credential.verifyGuestCredential(env(), flippedSignature)).ok, false, 'a flipped signature byte is rejected')
  const tamperedHeader = await auth.guestUserFor(request('203.0.113.7', { 'X-Gemo-Device': flippedSignature }), env())
  const honest = await auth.guestUserFor(request('203.0.113.7'), env())
  assert.equal(tamperedHeader.uid, honest.uid, 'a tampered credential degrades to the network identity')

  // Re-sign a payload with a different jti but a valid structure: the signature no longer matches.
  const forgedClaims = { v: 1, iat: Date.now(), exp: Date.now() + 1000, jti: 'AAAAAAAAAAAAAAAAAAAAAA' }
  const forgedPayload = Buffer.from(JSON.stringify(forgedClaims)).toString('base64url')
  const forged = await credential.verifyGuestCredential(env(), `gguest1.${forgedPayload}.${signature}`)
  assert.equal(forged.ok, false, 'a self-made payload with a reused signature is rejected')

  // At the instant after exp the same credential is expired.
  const fresh = await credential.issueGuestCredential(env())
  const futureVerdict = await credential.verifyGuestCredential(env(), fresh.credential, fresh.claims.exp + 1)
  assert.equal(futureVerdict.ok, false)
  assert.equal(futureVerdict.reason, 'expired')
  // A credential whose life is over at real time degrades to the network identity.
  const stale = await credential.issueGuestCredential(env(), Date.now() - credential.GUEST_CREDENTIAL_TTL_MS - 60_000)
  assert.equal((await credential.verifyGuestCredential(env(), stale.credential)).reason, 'expired')
  const expired = await auth.guestUserFor(request('203.0.113.7', { 'X-Gemo-Device': stale.credential }), env())
  assert.equal(expired.uid, honest.uid, 'an expired credential degrades to the network identity')

  for (const malformed of ['', 'gguest1', 'gguest1.a', 'gguest1...--', 'x'.repeat(600), 'gguest1.!!!.###']) {
    const verdict = await credential.verifyGuestCredential(env(), malformed)
    assert.equal(verdict.ok, false, `malformed input rejected: ${malformed.slice(0, 20)}`)
  }
  const notYetIssued = await credential.verifyGuestCredential(
    env(),
    (
      await credential.issueGuestCredential(env(), Date.now() + 10 * 60 * 1000)
    ).credential,
    Date.now(),
  )
  assert.equal(notYetIssued.ok, false)
  assert.equal(notYetIssued.reason, 'not_yet_valid')
})

test('v3.9 guest credential: the legacy fallback ignores the User-Agent — the old bypass is closed', async () => {
  const chrome = await auth.guestUserFor(request('203.0.113.7', { 'User-Agent': 'Mozilla/5.0 Chrome/130' }), env())
  const safari = await auth.guestUserFor(request('203.0.113.7', { 'User-Agent': 'Mozilla/5.0 Safari/18' }), env())
  const empty = await auth.guestUserFor(request('203.0.113.7', { 'User-Agent': '' }), env())
  assert.equal(chrome.uid, safari.uid, 'changing the User-Agent no longer mints a new identity')
  assert.equal(chrome.uid, empty.uid)
  const elsewhere = await auth.guestUserFor(request('198.51.100.9'), env())
  assert.notEqual(chrome.uid, elsewhere.uid, 'different networks still have different fallback identities')
  // Without env (old callers) the fallback is identical.
  const legacy = await auth.guestUserFor(request('203.0.113.7', { 'User-Agent': 'anything' }))
  assert.equal(legacy.uid, chrome.uid)
})

test('v3.9 guest credential: the dedicated secret wins and a rotated secret invalidates old credentials', async () => {
  const dedicated = env({ GUEST_CREDENTIAL_SECRET: 'guest-signing-secret-a' })
  const issued = await credential.issueGuestCredential(dedicated)
  assert.equal((await credential.verifyGuestCredential(dedicated, issued.credential)).ok, true)
  const derivedOnly = env()
  assert.equal((await credential.verifyGuestCredential(derivedOnly, issued.credential)).ok, false, 'a credential signed with the dedicated secret does not verify under the derived key')
  const rotated = env({ GUEST_CREDENTIAL_SECRET: 'guest-signing-secret-b' })
  const rotatedVerdict = await credential.verifyGuestCredential(rotated, issued.credential)
  assert.equal(rotatedVerdict.ok, false)
  assert.equal(rotatedVerdict.reason, 'bad_signature')
  const afterRotation = await auth.guestUserFor(request('203.0.113.7', { 'X-Gemo-Device': issued.credential }), rotated)
  const network = await auth.guestUserFor(request('203.0.113.7'), rotated)
  assert.equal(afterRotation.uid, network.uid, 'after a rotation guests fall back to the network identity until they renew')

  const unsigned = env({ GEMO_API_KEY: '', GUEST_CREDENTIAL_SECRET: '' })
  assert.equal(credential.guestCredentialAvailable(unsigned), false)
  assert.equal(await credential.issueGuestCredential(unsigned), null, 'no signing key → nothing is issued')
  const noKey = await auth.guestUserFor(request('203.0.113.7', { 'X-Gemo-Device': issued.credential }), unsigned)
  assert.equal(noKey.uid, network.uid, 'without a signing key nothing is trusted')
})

test('v3.9 guest credential route: issuance is rate-limited per network; the validate-only path is free', async () => {
  rateLimit.resetRateLimitMemory()
  const ip = { 'CF-Connecting-IP': '203.0.113.7' }

  const first = await guestRoute.handleGuestCredential(new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: ip }), env())
  assert.equal(first.status, 200)
  const body = await first.json()
  assert.equal(body.valid, true)
  assert.ok(typeof body.credential === 'string' && body.credential.startsWith('gguest1.'))
  assert.equal(body.renewAfter, body.expiresAt - (credential.GUEST_CREDENTIAL_TTL_MS - credential.GUEST_CREDENTIAL_RENEW_AFTER_MS))

  // Presenting the fresh credential again confirms it without a new issuance.
  const confirmed = await guestRoute.handleGuestCredential(
    new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: { ...ip, 'X-Gemo-Device': body.credential } }),
    env(),
  )
  assert.equal(confirmed.status, 200)
  assert.equal((await confirmed.json()).credential, body.credential, 'validate-only returns the same credential')

  // A new device on the same network can still issue up to the burst limit
  // (the first issuance above already used one of the ten slots this minute).
  let last = null
  for (let index = 0; index < 9; index += 1) {
    last = await guestRoute.handleGuestCredential(new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: ip }), env())
  }
  assert.equal(last.status, 200, 'the tenth issuance in the minute is allowed')
  const limited = await guestRoute.handleGuestCredential(new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: ip }), env())
  assert.equal(limited.status, 429, 'the eleventh new device in the same minute is limited')
  assert.ok(Number(limited.headers.get('Retry-After')) >= 1)
  assert.equal((await limited.json()).error.type, 'rate_limited')

  const otherNetwork = await guestRoute.handleGuestCredential(
    new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.9' } }),
    env(),
  )
  assert.equal(otherNetwork.status, 200, 'another network has its own budget')

  // An invalid credential presented by a new device does not shorten anything: it is simply re-issued.
  const reissued = await guestRoute.handleGuestCredential(
    new Request('https://gemo.example/v1/guest-credential', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.9', 'X-Gemo-Device': 'gguest1.bogus.bogus' } }),
    env(),
  )
  assert.equal(reissued.status, 200)
})

test('v3.9 guest credential route: Firebase deployments and keyless deployments answer honestly', async () => {
  const firebase = await guestRoute.handleGuestCredential(
    new Request('https://gemo.example/v1/guest-credential', { method: 'POST' }),
    env({ FIREBASE_API_KEY: 'firebase-key' }),
  )
  assert.equal(firebase.status, 403)
  assert.equal((await firebase.json()).error.type, 'guest_mode_disabled')

  const keyless = await guestRoute.handleGuestCredential(
    new Request('https://gemo.example/v1/guest-credential', { method: 'POST' }),
    env({ GEMO_API_KEY: '', GUEST_CREDENTIAL_SECRET: '' }),
  )
  assert.equal(keyless.status, 503)
  assert.equal((await keyless.json()).error.type, 'guest_credential_unavailable')

  // The chat path in guest mode still admits a guest with no credential at all.
  const http = await loadUnit('worker/src/http')
  const guest = await http.requireAuth(request('203.0.113.7'), env())
  assert.ok(guest.uid.startsWith('guest:'))
})

test('v3.9 guest credential: the SPA sends the credential only to Gemo Cloud', async () => {
  const { build } = await import('esbuild')
  const protocolPath = new URL('../src/services/providers/core/protocol.ts', import.meta.url).pathname
  const devicePath = new URL('../src/services/auth/deviceCredential.ts', import.meta.url).pathname
  // One bundle from one entry so both modules share the same credential state.
  const result = await build({
    stdin: {
      contents: `export * from '${protocolPath}'; export * from '${devicePath}'`,
      resolveDir: new URL('..', import.meta.url).pathname,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  })
  const spa = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
  const stored = { credential: 'gguest1.test.test', expiresAt: Date.now() + 1000, renewAfter: Date.now() + 500 }
  spa.resetDeviceCredentialForTests(stored)

  assert.deepEqual(spa.deviceHeaders(), { 'X-Gemo-Device': 'gguest1.test.test' })
  const guest = spa.providerAuthHeaders('openai-chat', '', '/v1')
  assert.deepEqual(guest, { 'X-Gemo-Device': 'gguest1.test.test' }, 'guest Gemo Cloud requests carry the credential')
  const signedIn = spa.providerAuthHeaders('openai-chat', 'firebase-token', '/v1')
  assert.equal(signedIn.Authorization, 'Bearer firebase-token')
  assert.equal(signedIn['X-Gemo-Device'], 'gguest1.test.test')
  for (const baseUrl of ['https://api.openai.com/v1', 'https://api.anthropic.com', 'http://localhost:11434/v1']) {
    const headers = spa.providerAuthHeaders('openai-chat', 'key', baseUrl)
    assert.equal('X-Gemo-Device' in headers, false, `${baseUrl} never receives the device credential`)
  }
  spa.resetDeviceCredentialForTests(null)
  assert.deepEqual(spa.providerAuthHeaders('openai-chat', '', '/v1'), {}, 'no credential → no header')
  // An expired credential is never sent.
  spa.resetDeviceCredentialForTests({ ...stored, expiresAt: Date.now() - 1 })
  assert.deepEqual(spa.deviceHeaders(), {})
})
