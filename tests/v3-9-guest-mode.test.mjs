#!/usr/bin/env node
// v3.9 contract tests — local guest mode never offers sign-in.
//
// A deployment without FIREBASE_API_KEY on the Worker runs in local guest mode:
// guests are identified by the Worker and the app is complete without accounts.
// Before v3.9 the UI still offered "Sign in" (side rails, Settings → profile,
// the "Sign in and retry" card), and every one of them led to a form that could
// never succeed. These tests pin the fix: one pure helper (signInAvailable),
// the rails and the profile gate consult it, and the sign-in dialog itself
// refuses to open where sign-in is not available.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')
const strip = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/* -------------------------------------------------------------------------- */
/* Module loader (copied from tests/v3-8-1-review-fixes.test.mjs)             */
/* -------------------------------------------------------------------------- */

// The graph is bundled into one self-contained data: URL module, so every bare
// specifier (zustand, react, @firebase/*) must be bundled in: external = [].
// One addition to the original helper: a unique trailing comment per load.
// Node caches ES modules by URL, and an identical bundle yields an identical
// URL — without the tag every case would share ONE module instance and inherit
// the boot state of the first case (firebase.ts keeps its mode in module state).
const importBundle = async (options, tag) => {
  const result = await build({
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    ...options,
  })
  const source = `${result.outputFiles[0].text}\n// module instance: ${tag}\n`
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
}

const loadModule = (entry, tag) =>
  importBundle({ entryPoints: [resolve(root, entry)], external: [] }, tag)

// One graph for the dialog state AND firebase.ts: the dialog's guard must read
// the same firebase.ts instance the test boots. A virtual entry re-exports both.
const loadDialogGraph = (tag) =>
  importBundle(
    {
      stdin: {
        contents:
          "export * as dialog from './src/components/auth/signInDialogState.js';" +
          "export * as firebase from './src/services/auth/firebase.js';",
        resolveDir: root,
        loader: 'ts',
      },
      external: [],
    },
    tag
  )

// Minimal browser shims for the bundled graph (the auth SDK probes for them).
const storage = new Map()
const localStorageShim = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => {
    storage.set(String(key), String(value))
  },
  removeItem: (key) => {
    storage.delete(key)
  },
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size
  },
}
if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', { value: localStorageShim, configurable: true, writable: true })
}

/** Stubs GET /v1/firebase-config for the duration of `run`. */
const withConfigResponse = async (respond, run) => {
  const previous = globalThis.fetch
  globalThis.fetch = respond
  try {
    return await run()
  } finally {
    globalThis.fetch = previous
  }
}
const configResponse = (body) => async () => ({ ok: true, json: async () => body })

/* -------------------------------------------------------------------------- */
/* The helper — real unit tests                                               */
/* -------------------------------------------------------------------------- */

test('v3.9 helper: guest mode → false, Firebase configured → true, boot not resolved → the pre-3.9 default (true)', async () => {
  // Boot not resolved: a fresh instance whose config fetch was never started.
  const unresolved = await loadModule('src/services/auth/firebase.ts', 'boot-not-resolved')
  assert.equal(unresolved.isLocalGuestMode(), false)
  assert.equal(unresolved.signInAvailable(), true, 'before the config settles the answer is the old behaviour')

  // Local guest mode: the Worker declares it explicitly and ships no key.
  await withConfigResponse(configResponse({ apiKey: '', localGuestMode: true }), async () => {
    const guest = await loadModule('src/services/auth/firebase.ts', 'guest')
    assert.equal(guest.signInAvailable(), true, 'the default holds until the config settles')
    await guest.initFirebaseConfig()
    assert.equal(guest.isLocalGuestMode(), true)
    assert.ok(guest.FIREBASE_CONFIG.apiKey, 'the bundled default key is still present in guest mode')
    assert.equal(guest.signInAvailable(), false, 'the mode flag decides, not the key')
  })

  // Firebase configured: the Worker ships an API key.
  await withConfigResponse(configResponse({ apiKey: 'server-key-123' }), async () => {
    const firebase = await loadModule('src/services/auth/firebase.ts', 'firebase')
    await firebase.initFirebaseConfig()
    assert.equal(firebase.isLocalGuestMode(), false)
    assert.equal(firebase.FIREBASE_CONFIG.apiKey, 'server-key-123')
    assert.equal(firebase.signInAvailable(), true, 'nothing changes when Firebase is configured')
  })
})

test('v3.9 helper: a server key overrides a guest declaration; an unreachable config endpoint keeps sign-in', async () => {
  // Existing precedence: an explicit apiKey wins over `localGuestMode: true`.
  await withConfigResponse(configResponse({ apiKey: 'server-key-123', localGuestMode: true }), async () => {
    const keyed = await loadModule('src/services/auth/firebase.ts', 'guest-with-key')
    await keyed.initFirebaseConfig()
    assert.equal(keyed.isLocalGuestMode(), false)
    assert.equal(keyed.signInAvailable(), true)
  })

  // Offline shell: the fetch rejects, the bundled default config stays, and
  // sign-in stays available exactly as before (no false guest mode).
  await withConfigResponse(async () => {
    throw new TypeError('Failed to fetch')
  }, async () => {
    const offline = await loadModule('src/services/auth/firebase.ts', 'offline')
    await offline.initFirebaseConfig()
    assert.equal(offline.isLocalGuestMode(), false)
    assert.equal(offline.signInAvailable(), true)
  })
})

test('v3.9 dialog: openSignIn is a no-op in guest mode, opens as before with Firebase, and a follow-up runs directly', async () => {
  await withConfigResponse(configResponse({ apiKey: '', localGuestMode: true }), async () => {
    const { dialog, firebase } = await loadDialogGraph('dialog-guest')
    await firebase.initFirebaseConfig()
    assert.equal(firebase.signInAvailable(), false)

    dialog.useSignInDialog.getState().openSignIn('signin')
    assert.equal(dialog.useSignInDialog.getState().open, false, 'the dialog never opens in guest mode')
    dialog.openSignIn('signup')
    assert.equal(dialog.useSignInDialog.getState().open, false, 'the standalone wrapper is guarded too')

    let followUps = 0
    dialog.openSignInWithFollowUp(() => {
      followUps += 1
    })
    assert.equal(followUps, 1, 'the "Sign in and retry" follow-up runs at once instead of opening the dialog')
    assert.equal(dialog.useSignInDialog.getState().open, false)
    assert.equal(dialog.useSignInDialog.getState().busy, false, 'the dialog is left untouched')
  })

  await withConfigResponse(configResponse({ apiKey: 'server-key-123' }), async () => {
    const { dialog, firebase } = await loadDialogGraph('dialog-firebase')
    await firebase.initFirebaseConfig()
    assert.equal(firebase.signInAvailable(), true)

    dialog.openSignIn('signup')
    const state = dialog.useSignInDialog.getState()
    assert.equal(state.open, true, 'with Firebase configured the dialog opens exactly as before')
    assert.equal(state.mode, 'signup')
    assert.equal(state.formError, null)

    let followUps = 0
    dialog.openSignInWithFollowUp(() => {
      followUps += 1
    }, 'signin')
    assert.equal(followUps, 0, 'with Firebase the follow-up waits for a successful sign-in')
    assert.equal(dialog.useSignInDialog.getState().open, true)
    dialog.consumeAfterAuth(false)
    assert.equal(followUps, 0, 'still waiting while signed out')
    dialog.consumeAfterAuth(true)
    assert.equal(followUps, 1, 'and it runs once the user is signed in')
  })
})

/* -------------------------------------------------------------------------- */
/* Source contracts                                                           */
/* -------------------------------------------------------------------------- */

test('v3.9 rails: both side rails gate the sign-in entry on signInAvailable() and keep Settings, with Notifications in AccountMenu', () => {
  for (const rel of ['src/components/sider/Sider.tsx', 'src/components/sider/CollapsedSider.tsx']) {
    const source = strip(read(rel))
    assert.ok(
      source.includes("import { signInAvailable } from '../../services/auth/firebase.js'"),
      `${rel}: reads the helper next to isLocalGuestMode`
    )
    assert.ok(source.includes("openSettings('general')"), `${rel}: keeps the Settings entry`)
    assert.ok(source.includes("authStatus === 'signedIn' ? ("), `${rel}: a signed-in user sees the account entry as before`)

    // The signed-out branch is `: signInAvailable() ? (<sign-in entry>) : null`.
    const gate = source.indexOf(': signInAvailable() ? (')
    const openCall = source.indexOf("openSignIn('signin')")
    assert.ok(gate > 0, `${rel}: the signed-out branch is gated`)
    assert.ok(openCall > gate, `${rel}: the sign-in entry sits inside the gated branch`)
    assert.ok(openCall - gate < 400, `${rel}: nothing but the sign-in entry sits between the gate and the call`)
    assert.ok(source.includes(') : null}'), `${rel}: nothing renders when sign-in is unavailable`)
    assert.equal(source.match(/openSignIn\(/g)?.length, 1, `${rel}: exactly one sign-in entry, and it is the gated one`)
  }
  const accountMenu = strip(read('src/components/auth/AccountMenu.tsx'))
  assert.ok(accountMenu.includes('openNotifications('), 'AccountMenu keeps Notifications entry')
})

test('v3.9 settings: the profile gate becomes an honest guest card with no sign-in button where sign-in is unavailable', () => {
  const source = strip(read('src/components/settings/SettingsDialog.tsx'))
  assert.ok(source.includes("import { signInAvailable } from '../../services/auth/firebase.js'"), 'reads the helper')

  const gate = source.indexOf(': signInAvailable() ? (')
  const signInButton = source.indexOf("onClick={() => openSignIn('signin')}")
  const guestTitle = source.indexOf("t('guestCardTitle')")
  assert.ok(gate > 0, 'the account gate is gated on signInAvailable()')
  assert.ok(gate < signInButton && signInButton < guestTitle, 'order: user → sign-in gate (only when available) → guest card')

  // The guest card is the final branch: one accountGate block, title + body only.
  const cardStart = source.lastIndexOf('<div className={styles.accountGate}>', guestTitle)
  const cardEnd = source.indexOf('</div>', source.indexOf("t('guestCardBody')")) + '</div>'.length
  const guestCard = source.slice(cardStart, cardEnd)
  assert.ok(cardStart > signInButton, 'the guest card is a separate branch after the sign-in gate')
  assert.ok(guestCard.includes("t('guestCardTitle')") && guestCard.includes("t('guestCardBody')"), 'title and one paragraph')
  assert.equal(guestCard.includes('openSignIn'), false, 'the guest card offers no sign-in')
  assert.equal(guestCard.includes('<Button'), false, 'the guest card has no button at all')
  assert.equal(guestCard.includes('authSignInAction'), false)
  assert.equal(source.match(/openSignIn\(/g)?.length, 1, 'the only openSignIn call in Settings is the gated one')
})

test('v3.9 copy: the guest card says the deployment runs without accounts and keeps data on the device', () => {
  const en = read('src/i18n/en.ts')
  const title = en.match(/^\s*guestCardTitle:\s*'(.*)',?$/m)?.[1]
  const body = en.match(/guestCardBody:\s*\n\s*'(.*)',?/)?.[1]
  assert.ok(title, 'guestCardTitle exists')
  assert.ok(body, 'guestCardBody exists')
  assert.match(body, /without accounts/)
  assert.match(body, /chats, settings and memory stay on this device/)
  assert.doesNotMatch(`${title} ${body}`, /sign in/i, 'the guest card never invites a sign-in')
  // The defensive error copy is kept: the store still sets it as a fallback.
  assert.ok(en.includes('authErrNotConfigured:'), 'authErrNotConfigured stays in the catalogue')
})

test('v3.9 dialog: the open path is guarded at the single store action and nothing else opens the dialog', () => {
  const source = strip(read('src/components/auth/signInDialogState.ts'))
  assert.ok(source.includes("import { signInAvailable } from '../../services/auth/firebase.js'"), 'reads the helper')

  // Anchor on the implementation (`mode = 'signin'`), not the type declaration.
  const actionStart = source.indexOf("openSignIn: (mode = 'signin')")
  assert.ok(actionStart > 0, 'the store action exists')
  const action = source.slice(actionStart, source.indexOf('close: () =>', actionStart))
  assert.ok(action.includes('if (!signInAvailable()) return'), 'the store action returns before opening')
  assert.ok(action.indexOf('if (!signInAvailable()) return') < action.indexOf('set({ open: true'), 'the guard precedes the open')
  assert.equal((source.match(/open: true/g) ?? []).length, 1, 'the guarded action is the only place that opens the dialog')

  const followUp = source.slice(source.indexOf('export const openSignInWithFollowUp'))
  assert.ok(followUp.includes('if (!signInAvailable()) {') && followUp.includes('action()'), 'the follow-up runs directly')
  assert.ok(followUp.indexOf('if (!signInAvailable())') < followUp.indexOf('afterAuthAction = action'), 'before registering a pending action')

  // No file may open the dialog behind the guard's back.
  const offenders = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (/\.tsx?$/.test(entry.name) && !full.endsWith('signInDialogState.ts')) {
        if (/useSignInDialog\.setState\(/.test(readFileSync(full, 'utf8'))) offenders.push(full)
      }
    }
  }
  walk(resolve(root, 'src'))
  assert.deepEqual(offenders, [], 'only signInDialogState.ts may set the dialog state directly')

  // The card mounts only while `open`, so a guarded store means no dialog.
  const card = strip(read('src/components/auth/SignInCard.tsx'))
  assert.ok(card.includes("if (!open || authStatus === 'signedIn') return null"), 'SignInCard renders nothing unless the store opened it')

  // ensureSignedIn already lets a guest through without touching the dialog.
  const store = strip(read('src/services/auth/store.ts'))
  assert.ok(
    store.includes("if (getState().status === 'signedIn' || isLocalGuestMode()) return true"),
    'ensureSignedIn passes in guest mode'
  )
})
