#!/usr/bin/env node
// Round 7 contract tests — برومبت أرشق، جلسات حية، خط واحد، إعدادات صفحة كاملة
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const extractBacktick = (src, name) =>
  src.match(new RegExp('const ' + name + ' = `((?:[^`\\\\]|\\\\.)*)`', 'm'))?.[1] ?? ''

test('برومبت: وحدات مستقلة وسقوف حجم — لا نموّ صامت لSystem Prompt', () => {
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  const policy = read('src/services/policy/responsePolicy.ts')
  // v0.9.0 — البرومبت مقسّم إلى 10 وحدات مستقلة، كل مسؤولية في مكان واحد.
  const moduleIds = [
    'CORE_IDENTITY', 'OPERATING_RULES', 'INTENT_UNDERSTANDING', 'RESPONSE_POLICY', 'LANGUAGE_POLICY',
    'TOOL_POLICY', 'MODEL_CAPABILITIES', 'CONTEXT_POLICY', 'SAFETY_POLICY', 'OUTPUT_FORMAT',
  ]
  for (const id of moduleIds) {
    assert.ok(
      modulesSrc.includes(`export const ${id}`) || modulesSrc.includes(`as ${id}`),
      `prompt module missing: ${id}`
    )
  }
  const respPolicy = extractBacktick(policy, 'RESPONSE_POLICY_EN')
  assert.ok(modulesSrc.length <= 22000, `prompt modules regrew: ${modulesSrc.length} (cap 22000)`)
  assert.ok(respPolicy.length <= 1500, `RESPONSE_POLICY regrew: ${respPolicy.length} (cap 1500)`)
  // قواعد الجودة الحاملة يجب ألا تضيع في الضغط
  for (const must of ['Imantic Research', 'gemo-interactive', 'I don', 'certain, likely or uncertain']) {
    assert.ok(modulesSrc.includes(must), `prompt lost rule marker: ${must}`)
  }
})

test('برومبت: توجيه تصميم الملفات — مكون/صفحة لكل ملف (أمر المستخدم)', () => {
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  assert.ok(modulesSrc.includes('ONE component per file and ONE page per file'), 'design file organization rule missing')
  assert.ok(modulesSrc.includes('never pack a component and its page'), 'anti-mega-file rule missing')
})

test('خطوط: خط نظام واحد DM Sans — لا منتقي ولا خطوط قديمة', () => {
  const appearance = read('src/app/appearance.ts')
  assert.equal((appearance.match(/DM_SANS_STACK/g) ?? []).length >= 11, true, 'every font choice must map to DM Sans')
  assert.ok(!appearance.includes("'Geist'") && !appearance.includes("'Inter'"), 'old font stacks still referenced')
  const fontsCss = read('src/app/fonts.css')
  // v-next: Montserrat انضاف خطاً للـ wordmark «Gemo» فقط — خط الواجهة باقي DM Sans وحده
  // v3.7.0: Noto Sans Arabic joins as the script fallback for Arabic text
  // (owner order «استعمل خطاً أفضل ومريحاً للعربي»); Latin UI stays DM Sans only.
  assert.equal((fontsCss.match(/^@font-face/gm) ?? []).length, 4, 'DM Sans + JetBrains Mono + Montserrat (wordmark) + Noto Sans Arabic (Arabic script fallback)')
  assert.ok(fontsCss.includes('DM Sans'), 'DM Sans font-face missing')
  assert.ok(fontsCss.includes("'Noto Sans Arabic'") && fontsCss.includes('unicode-range'), 'Arabic fallback font is declared with a unicode range')
  const themeCss = read('src/app/theme.css')
  assert.ok(themeCss.includes("'DM Sans'"), 'theme.css default stack must be DM Sans')
  const dir = resolve(root, 'src/assets/fonts')
  const files = existsSync(dir) ? readdirSync(dir) : []
  assert.deepEqual(files.sort(), ['dm-sans.woff2', 'jetbrains-mono.woff2', 'montserrat.woff2', 'noto-sans-arabic.woff2'], 'only the fonts in use are shipped')
  const settingsUi = read('src/components/settings/AppearanceSettings.tsx')
  assert.ok(!settingsUi.includes('TEXT_FONTS') && !settingsUi.includes('<Select'), 'font picker must stay deleted')
})

test('جلسات: الملخص حي والاستعادة بلا فقدان تحديث (خلل تحديث الجلسات)', () => {
  const core = read('src/services/chat/store/core.ts')
  assert.ok(core.includes('LIVE_UPDATED_AT_INTERVAL_MS'), 'updateReply must throttle live updatedAt bumps (no per-token sidebar rebuild)')
  assert.ok(core.includes('updatedAt: bump ? now : session.updatedAt'), 'updateReply must still bump updatedAt (live sidebar)')
  assert.ok(!core.includes('a.plan === b.plan') && !core.includes('a.agentId === b.agentId'), 'sameSummary no longer compares removed agent-mode fields (v3 agent legacy removal)')
  const sessions = read('src/services/chat/store/sessions.ts')
  assert.ok(sessions.includes('fresherMeta'), 'restore must use fresher-wins meta merge')
  assert.ok(!sessions.includes('{ ...settled, ...summary }'), 'old lossy restore merge still present')
})

test('إعدادات: صفحة كاملة لا نافذة منبثقة + بطاقات المظهر الثلاث', () => {
  const state = read('src/components/settings/settingsDialogState.ts')
  assert.ok(state.includes("openPage('settings')"), 'openSettings must navigate to the settings page')
  const dialog = read('src/components/settings/SettingsDialog.tsx')
  assert.ok(dialog.includes('export const SettingsPage'), 'SettingsPage export missing')
  assert.ok(dialog.includes("page === 'settings'"), 'page gating missing')
  assert.ok(!dialog.includes('<ThemeCards />'), 'General must not render ThemeCards')
  const appearance = read('src/components/settings/AppearanceSettings.tsx')
  assert.ok(appearance.includes('<ThemeCards />'), 'Appearance must render ThemeCards')
  assert.ok(!dialog.includes('DarkModeRow') && !dialog.includes('FollowSystemRow'), 'old dark/system rows still present')
  const nav = read('src/services/nav.ts')
  assert.ok(nav.includes("'settings'"), 'settings must be an AppPage')
  const app = read('src/app/App.tsx')
  assert.ok(app.includes('<SettingsPage />') && !app.includes('<SettingsDialog />'), 'App must render the settings page in its switch')
  assert.ok(read('src/components/settings/ThemeCards.tsx').includes('system'), 'three theme cards required')
})

test('composer: مقايس DeepSeek 2026 (سطر واحد مركّز)', () => {
  const css = read('src/components/chatInput/ChatInput.module.css')
  // PromptBox v3: سقف النمو 200px (~8 أسطر) — متطابق مع سقف TSX.
  assert.ok(css.includes('max-height: 200px'), 'mirror growth cap missing')
  // v0.7.2 — أمر المستخدم: نفس مقايس DeepSeek 2026 app + web — سطر واحد
  // عند البداية («Ask anything») يبدأ منه النمو، بلا حجز 1.5 سطر.
  assert.ok(
    css.includes('calc(var(--line-height) + var(--input-padding-top))'),
    'single-line DeepSeek 2026 start missing'
  )
  assert.ok(!css.includes('* 1.5 +'), 'old 1.5-line start still present')
  assert.ok(!css.includes('* 1.25 +'), 'old 1.25-line mobile start still present')
  // PromptBox v3 (ChatGPT 2026): زاوية الصندوق 24px بدل 16px.
  assert.ok(
    css.includes('--gemo-composer-radius: 24px') && css.includes('border-radius: var(--gemo-composer-radius)'),
    'PromptBox v3 24px shell radius'
  )
  assert.ok(!css.includes('min-height: 130px'), 'fixed 130px shell height still present')
})

test('usage: تفصيل الجلسات مرئي', () => {
  const usage = read('src/components/settings/UsageIntelligence.tsx')
  assert.ok(usage.includes('sessionRows'), 'session breakdown missing')
  assert.ok(usage.includes('useChatStore'), 'session titles must come from chat store')
})
