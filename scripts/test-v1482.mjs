#!/usr/bin/env node
/**
 * Gemo v1.48.2 — Firebase-bound Account + visual precision gate (Node, source-level):
 *   1. Tool approvals: Full access = user-supplied ShieldHalf icon (verbatim path) in danger red
 *   2. Reasoning effort: reverted to the FIRST-version plain option list + checkmark
 *      (no segmented pills, no per-tier icons, no dynamic hint line)
 *   3. Account bound to Firebase: read-only real email, no username field,
 *      display name → updateProfile, delete-account flow with reauth guidance
 *   4. Auth: GitHub sign-in added next to Google/Apple; provider badge on GemoUser
 *   5. Background: chat-canvas overlay with animated crossfade layers; frame-wide
 *      overlay + theme.css body[data-bg] rules removed; SessionView transparent rows
 *   6. Voice recorder: DeepSeek-style gradient panel + hint captions (i18n keys)
 *   7. Sidebar account menu: lucide-react icons, hand-drawn SVGs gone
 *   8. General: clean Dark mode / Follow system / Auto-save / Browser notifications rows kept
 * Run: node scripts/test-v1482.mjs
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
const read = (p) => readFileSync(resolve(root, p), 'utf8')

// ---------- 0. version ----------
const pkg = JSON.parse(read('package.json'))
check('package version is 1.48.2', pkg.version === '1.48.2', pkg.version)

// ---------- 1. Tool approvals: ShieldHalf ----------
const approval = read('src/components/chatInput/ApprovalSelector.tsx')
const shieldPath = 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1zm-8 9V2'
check('ShieldHalf icon uses the user-supplied verbatim path', approval.includes(shieldPath))
check('ShieldHalfIcon component defined', approval.includes('const ShieldHalfIcon'))
check('Full access icon = ShieldHalfIcon', /id:\s*'full'[\s\S]{0,420}icon:\s*ShieldHalfIcon/.test(approval))
check('LockOpenIcon removed from approvals', !approval.includes('LockOpenIcon'))
check('Full access stays danger red #ef4444', approval.includes("color: '#ef4444'"))
check('Readonly stays neutral #7e9cc0 + BookOpen', approval.includes("color: '#7e9cc0'") && approval.includes('BookOpenIcon'))
check('Standard stays amber #f5a623 + Hand', approval.includes("color: '#f5a623'") && approval.includes('HandIcon'))

// ---------- 2. Reasoning effort: first-version list ----------
const selector = read('src/components/session/ModelSelectorTop.tsx')
const selectorCss = read('src/components/session/ModelSelectorTop.module.css')
check('effort trigger shows plain current tier + chevron', selector.includes("activeLevel !== undefined ? t(effortLabelKey(activeLevel)) : t('modelEffortAuto')"))
check('effort panel renders Auto option', selector.includes("{t('modelEffortAuto')}"))
check('effort options commit setModelEffort and close menu', /setModelEffort\(active\.id, currentId, undefined\)[\s\S]{0,120}closeMenu\(\)/.test(selector))
check('selected effort option shows CheckIcon', /activeLevel === level \? <CheckIcon size=\{14\}/.test(selector))
for (const gone of ['effortStops', 'effortColor', 'EFFORT_COLOR', 'EFFORT_ICON', 'effortHintKey', 'effortPill', 'effortSeg', 'effortPlainTier']) {
  check(`segmented-control remnant "${gone}" gone`, !selector.includes(gone) && !selectorCss.includes(gone))
}
check('effort CSS restored: bordered inner panel + option rows', selectorCss.includes('.effortPanel') && selectorCss.includes('.effortOptionSelected'))
check('feather/leaf/braincog tier icons removed', !selector.includes('FeatherIcon') && !selector.includes('LeafIcon') && !selector.includes('BrainCogIcon'))

// ---------- 3. Account ↔ Firebase ----------
const profile = read('src/components/settings/ProfileCard.tsx')
check('ProfileCard imports changeAccountName + deleteGemoAccount', profile.includes('changeAccountName') && profile.includes('deleteGemoAccount'))
check('ProfileCard email row is read-only real account email', profile.includes('inputReadonly') && profile.includes('user?.email'))
check('username field deleted from UI', !/state\.username|profileUsernameLabel|id:\s*'username'|rowOf\('username'\)/.test(profile))
check('delete-account confirm dialog present', profile.includes('AlertDialog') && profile.includes('profileDeleteConfirmTitle'))
check('provider badge rendered', profile.includes('profileSignedInWith'))
check('signed-out honest state (no fake email)', profile.includes("t('profileEmailNone')") && profile.includes('profileLocalBadge'))

const authStore = read('src/services/auth/store.ts')
check('signInWithGithub action exists', authStore.includes('export const signInWithGithub'))
check('changeAccountName uses updateProfile', /changeAccountName[\s\S]{0,900}updateProfile\(/.test(authStore))
check('deleteGemoAccount uses deleteUser + requires-reauth', authStore.includes('deleteUser') && authStore.includes('requires-recent-login'))
check('GemoUser carries provider', authStore.includes('provider: user.providerData[0]?.providerId ?? null'))
check('local email/username setters deleted', !/export const setUsername|export const setEmail|useSettings\.setState\(\{ username/.test(read('src/services/settings.ts')))

const firebase = read('src/services/auth/firebase.ts')
check('firebase.ts exports githubProvider', firebase.includes('export const githubProvider') && firebase.includes('GithubAuthProvider'))

const signIn = read('src/components/auth/SignInCard.tsx')
check('sign-in card has GitHub button', signIn.includes('signInWithGithub') && signIn.includes('GithubMark'))

// ---------- 4. Background: chat-canvas animated overlay ----------
const appTsx = read('src/app/App.tsx')
const appCss = read('src/app/App.module.css')
const themeCss = read('src/app/theme.css')
const sessionCss = read('src/components/session/SessionView.module.css')
check('App renders bgCanvas overlay with two layers', appTsx.includes('styles.bgCanvas') && appTsx.includes('bgLayerGradient') && appTsx.includes('bgLayerGlow'))
check('activation = bgLayerOn opacity crossfade', appTsx.includes('styles.bgLayerOn'))
check('frame-wide frameBg* classes removed', !appCss.includes('frameBgGradient') && !appCss.includes('frameBgGlow'))
check('bgLayer transition animates opacity (0.6s)', /bgLayer\s*\{[\s\S]{0,240}transition:\s*opacity 0\.6s/.test(appCss.replace(/\n\s*/g, ' ')))
check('theme.css body[data-bg] rules removed', !themeCss.includes("body[data-bg='gradient']") && !themeCss.includes("body[data-bg='glow']"))
check('SessionView header transparent (bg visible in chat)', sessionCss.includes('background: transparent;'))
check('SessionView input container transparent', /\.inputContainer\s*\{[\s\S]{0,420}background:\s*transparent;/.test(sessionCss.replace(/\n\s*/g, ' ')))
check('content sits above the canvas (z-index 1)', /\.content\s*\{[^}]*z-index:\s*1/.test(appCss.replace(/\n\s*/g, ' ')))

// ---------- 5. Voice recorder: DeepSeek style ----------
const voice = read('src/components/chatInput/VoiceRecorder.tsx')
const voiceCss = read('src/components/chatInput/VoiceRecorder.module.css')
check('voice panel uses brand diagonal gradient', voiceCss.includes('linear-gradient(') && voiceCss.includes('--dsw-alias-brand-primary'))
check('white waveform bars on gradient', voiceCss.includes('rgba(255, 255, 255, 0.92)'))
check('dual hint captions row', voiceCss.includes('.hintsRow') && voice.includes('voiceRecorderCancelHint') && voice.includes('voiceRecorderSendHint'))
check('36-bar taller wave', voice.includes('BAR_COUNT = 36'))

// ---------- 6. Account menu: lucide icons ----------
const menu = read('src/components/auth/AccountMenu.tsx')
check('account menu uses lucide rows', menu.includes('UserRound') && menu.includes('CircleHelp') && menu.includes('LogOut'))
check('hand-drawn row icons removed', !menu.includes('UserCircleIcon') && !menu.includes('GearIcon'))

// ---------- 7. General tab keeps the new design ----------
const dialog = read('src/components/settings/SettingsDialog.tsx')
check('General keeps DarkModeRow / FollowSystemRow / AutoSaveRow / BrowserNotificationsRow',
  ['DarkModeRow', 'FollowSystemRow', 'AutoSaveRow', 'BrowserNotificationsRow'].every((row) => dialog.includes(`<${row} />`)))

// ---------- 8. i18n integrity ----------
const en = read('src/i18n/en.ts')
const zh = read('src/i18n/zh.ts')
const newKeys = ['voiceRecorderSendHint', 'voiceRecorderCancelHint', 'profileSignedInWith', 'profileEmailNone',
  'profileEmailHintAccount', 'profileDeleteConfirmTitle', 'profileDeleteRequiresReauth', 'profileSigninDesc',
  'profileProviderGithub', 'authContinueGithub', 'authFailedGithub']
for (const key of newKeys) {
  check(`i18n key ${key} in en + zh`, en.includes(`${key}:`) && zh.includes(`${key}:`))
}
for (const gone of ['profileUsernameLabel', 'profileEmailPlaceholder', 'modelEffortHintAuto']) {
  check(`stale i18n key ${gone} removed from both locales`, !en.includes(`${gone}:`) && !zh.includes(`${gone}:`))
}

// ---------- 9. settings store: fake identity fields purged ----------
const settings = read('src/services/settings.ts')
check('settings type has no email/username state', !/^\s*email: string \| null/m.test(settings) && !/^\s*username: string \| null/m.test(settings))
check("stale chat-demo:email / chat-demo:username keys purged at boot", settings.includes("localStorage.removeItem('chat-demo:email')") && settings.includes("localStorage.removeItem('chat-demo:username')"))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
