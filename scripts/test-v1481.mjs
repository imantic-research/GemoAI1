#!/usr/bin/env node
/**
 * Gemo v1.48.1 — Visual precision + Context engineering gate (Node, source-level):
 *   1. Tool approvals: Book/Hand/LockOpen icons, neutral/amber/red, zero green
 *   2. Reasoning effort: segmented pills + per-tier icons + plain-text tiers, no slider/chip remnants
 *   3. Account: identity/fields/type cards + dirty-state Save + email/username settings
 *   4. Appearance: Motion clean row, Font Size, conditional volume, Density/Background/Accent
 *   5. General: Dark mode / Follow system / Auto-save / Browser notifications rows
 *   6. Markdown: unclosed fences auto-closed before parse (idempotent, length-matched)
 *   7. Context: window-derived history cap + dynamic max_tokens + rich round summaries
 *      + pinned code context + bounded Auto-Continue
 * Run: node scripts/test-v1481.mjs
 *
 * NOTE (v1.48.2): the user explicitly reversed four v1.48.1 decisions — Full access
 * icon is now the user-supplied ShieldHalf (not LockOpen), Reasoning effort went back
 * to the first-version plain option list (segmented control retired), the local
 * email/username account fields were deleted in favour of the real Firebase account,
 * and the background overlay moved from the whole-app frame into the chat canvas.
 * The authoritative gate for those areas is now scripts/test-v1482.mjs; the effort /
 * approvals / account-field / frame-overlay assertions below are historical.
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

const src = (rel) => readFileSync(resolve(root, rel), 'utf8')

const approvalSrc = src('src/components/chatInput/ApprovalSelector.tsx')
const approvalCss = src('src/components/chatInput/ApprovalSelector.module.css')
const selectorSrc = src('src/components/session/ModelSelectorTop.tsx')
const selectorCss = src('src/components/session/ModelSelectorTop.module.css')
const profileSrc = src('src/components/settings/ProfileCard.tsx')
const profileCss = src('src/components/settings/ProfileCard.module.css')
const appearanceSrc = src('src/components/settings/AppearanceSettings.tsx')
const appearanceCss = src('src/components/settings/AppearanceSettings.module.css')
const settingsDialogSrc = src('src/components/settings/SettingsDialog.tsx')
const settingsCss = src('src/components/settings/Settings.module.css')
const settingsSvcSrc = src('src/services/settings.ts')
const appearanceEngineSrc = src('src/app/appearance.ts')
const themeCss = src('src/app/theme.css')
const appSrc = src('src/app/App.tsx')
const appCss = src('src/app/App.module.css')
const userMsgCss = src('src/components/messages/UserMessage.module.css')
const draftsSrc = src('src/services/chat/drafts.ts')
const notificationsSrc = src('src/services/notifications/store.ts')
const parseSrc = src('src/services/markdown/parse.ts')
const engineSrc = src('src/services/chat/store/engine.ts')
const streamSrc = src('src/services/chat/store/stream.ts')
const enSrc = src('src/i18n/en.ts')
const zhSrc = src('src/i18n/zh.ts')

// ============ 1. Tool approvals — icons + risk colors ============
check('approvals: Read only = BookOpen (كتاب مفتوح)', approvalSrc.includes('BookOpenIcon') && approvalSrc.includes("id: 'readonly'"))
check('approvals: Ask for approval = Hand مرفوعة', /id: 'standard'[\s\S]*?icon: HandIcon/.test(approvalSrc))
check('approvals: Full access = LockOpen (قفل مفتوح)', /id: 'full'[\s\S]*?icon: LockOpenIcon/.test(approvalSrc))
check('approvals: readonly لون محايد رمادي-أزرق', approvalSrc.includes("color: '#7e9cc0'"))
check('approvals: standard كهرماني (حذر)', /id: 'standard'[\s\S]*?color: '#f5a623'/.test(approvalSrc))
check('approvals: full أحمر خطر', /id: 'full'[\s\S]*?color: '#ef4444'/.test(approvalSrc))
check('approvals: الأخضر (#22c55e) أزيل من الجذور', !approvalSrc.includes('#22c55e') && !approvalSrc.includes('ZapIcon'))
check('approvals: العين/الدرع/الصاعقة القديمة أزيلت', !approvalSrc.includes('EyeIcon') && !approvalSrc.includes('ShieldCheckIcon'))
check('approvals: التعليقات الموثقة لا تذكر الأخضر كوضع صلاحية', approvalCss.includes('颜色 = 风险层级'))

// ============ 2. Reasoning effort — segmented control ============
check('effort: Segmented Control (effortSeg + effortPill)', selectorCss.includes('.effortSeg') && selectorCss.includes('.effortPill') && selectorCss.includes('.effortPillActive'))
check('effort: الزر النشط مملوء بلون الدرجة + أبيض نصاً', /effortPillActive[\s\S]*?background: var\(--effort-c/.test(selectorCss) && /effortPillActive \.effortPillLabel[\s\S]*?color: #ffffff/.test(selectorCss))
check('effort: أيقونات كل درجة (Zap/Feather/Leaf/Brain/BrainCog)', selectorSrc.includes('EFFORT_ICON') && selectorSrc.includes('ZapIcon') && selectorSrc.includes('FeatherIcon') && selectorSrc.includes('LeafIcon') && selectorSrc.includes('BrainCogIcon'))
check('effort: كلمة الدرجة نص عادي بلا كبسولة/نقطة', selectorCss.includes('.effortPlainTier') && !selectorCss.includes('.effortChip'))
check('effort: السلايدر القديم أزيل من الجذور', !selectorCss.includes('.effortTrack') && !selectorCss.includes('.effortThumb') && !selectorCss.includes('.effortScale'))
check('effort: وصف ديناميكي لكل درجة (effortHintKey)', selectorSrc.includes('effortHintKey') && enSrc.includes('modelEffortHintHigh') && zhSrc.includes('modelEffortHintHigh'))
check('effort: High ينصح صراحة بوقت أطول', enSrc.includes('The model will take longer for deep thinking') && zhSrc.includes('模型将花更长时间进行深度思考'))
check('effort: إطار يحتضن العنصر (effortPanel بحد)', /effortPanel \{[\s\S]*?border: 1px solid/.test(selectorCss))
check('effort: keyboard ←→ مدعوم على المجموعة', selectorSrc.includes("event.key === 'ArrowRight'") && selectorSrc.includes("event.key === 'ArrowLeft'"))

// ============ 3. Account cards ============
check('account: بطاقة الهوية + بطاقة الحقول + بطاقة النوع', profileCss.includes('.identityCard') && profileCss.includes('.fieldsCard') && profileCss.includes('.typeCard'))
check('account: حد 1px خفيف على البطاقات', /identityCard \{[\s\S]*?border: 1px solid var\(--dsw-alias-border-l2\)/.test(profileCss))
check('account: الصورة يساراً + الاسم عريض + Free account', profileSrc.includes('identityName') && profileSrc.includes('profileFreeAccount') && profileCss.includes('.identityName'))
check('account: طبقة تغيير الصورة عند التمرير', profileCss.includes('.avatarOverlay') && profileSrc.includes('profileChangePhoto'))
check('account: سلة المهملات باقية', profileSrc.includes('IconTrashOutline16') && profileSrc.includes('profileAvatarRemove'))
check('account: أيقونة داخل حقل الاسم/الإيميل/اليوزر', profileSrc.includes('UserRoundIcon') && profileSrc.includes('MailIcon') && profileSrc.includes('AtSignIcon') && profileCss.includes('.inputIcon'))
check('account: حقول Email/Username جديدة', profileSrc.includes('profileEmailLabel') && profileSrc.includes('profileUsernameLabel'))
check('account: نص توضيحي صغير تحت كل حقل', profileSrc.includes('fieldHint') && enSrc.includes('profileEmailHint') && zhSrc.includes('profileEmailHint'))
check('account: Save changes يظهر عند التعديل فقط', profileSrc.includes('dirty') && profileSrc.includes('saveBarDirty') && profileSrc.includes('profileSaveChanges'))
check('account: setters جديدة في settings', settingsSvcSrc.includes('export const setEmail') && settingsSvcSrc.includes('export const setUsername'))
check('account: تباعد 24px بين البطاقات', /stack \{[\s\S]*?gap: 24px/.test(profileCss))

// ============ 4. Appearance ============
check('appearance: Motion صف نظيف بوصف', appearanceSrc.includes('motionStudioDesc') && enSrc.includes('Enable smooth animations across the app') && zhSrc.includes('开启应用内的所有平滑动画'))
check('appearance: سطر Animations on المكسور أزيل', !appearanceSrc.includes('motionStateOn') && !appearanceCss.includes('.motionStatus'))
check('appearance: Switch في أقصى يمين العنوان', appearanceSrc.includes('sectionSwitch') && appearanceSrc.includes('SectionShell'))
check('appearance: Font Size صغير/متوسط/كبير', appearanceSrc.includes('FONT_SIZE_STOPS') && enSrc.includes('fontSizeSmall') && zhSrc.includes('fontSizeSmall'))
check('appearance: مستوى الصوت يُعرض فقط عند التفعيل', /soundEnabled \? \([\s\S]*?soundVolumeRow/.test(appearanceSrc) || /\{soundEnabled \? \(/.test(appearanceSrc))
check('appearance: صندوق معاينة أطول وأغمق', /preview \{[\s\S]*?min-height: 96px[\s\S]*?var\(--dsw-specific-login-input\)/.test(appearanceCss))
check('appearance: Density comfortable/compact', appearanceSrc.includes('setDensity') && appearanceSrc.includes('densityComfortable') && settingsSvcSrc.includes('export const setDensity'))
check('appearance: Background solid/gradient/glow', appearanceSrc.includes('setBackgroundStyle') && appearanceSrc.includes('backgroundGradient') && settingsSvcSrc.includes('export const setBackgroundStyle'))
check('appearance: Accent blue/purple/green/red', appearanceSrc.includes('setAccent') && appearanceSrc.includes('ACCENT_SWATCHES') && settingsSvcSrc.includes('export const setAccent'))
check('appearance: طبقات الثيم تستهلك data-accent', themeCss.includes("body[data-accent='purple']") && themeCss.includes("body[data-accent='green']") && themeCss.includes("body[data-accent='red']"))
check('appearance: طبقات الخلفية على frame', appCss.includes('.frameBgGradient') && appCss.includes('.frameBgGlow') && appSrc.includes('frameBgGradient'))
check('appearance: كثافة الرسائل عبر --gemo-msg-gap', userMsgCss.includes('var(--gemo-msg-gap, 16px)') && themeCss.includes('--gemo-msg-gap') && appearanceEngineSrc.includes('applyDensity'))
check('appearance: body[data-bg] يطبق من appearance.ts', appearanceEngineSrc.includes('applyBackgroundStyle') && appearanceEngineSrc.includes('applyAccent'))

// ============ 5. General rows ============
check('general: Dark mode صف نظيف (أيقونة/عنوان/وصف/مفتاح)', settingsDialogSrc.includes('DarkModeRow') && settingsDialogSrc.includes('darkModeLabel') && settingsCss.includes('.settingRow') && settingsCss.includes('.rowIcon'))
check('general: Follow system صف مستقل', settingsDialogSrc.includes('FollowSystemRow') && enSrc.includes('followSystemLabel') && zhSrc.includes('followSystemLabel'))
check('general: Auto-save صف + تنفيذ حقيقي في drafts', settingsDialogSrc.includes('AutoSaveRow') && draftsSrc.includes('persistDraftText') && draftsSrc.includes('autoSaveEnabled'))
check('general: Auto-save يستعاد بعد التحديث', draftsSrc.includes('readStoredDraftTexts') && draftsSrc.includes('chat-demo:drafts-autosave'))
check('general: Auto-save يُمسح بعد الإرسال', /clearSentDraft[\s\S]*?dropStoredDraftText/.test(draftsSrc))
check('general: Browser notifications صف + طلب إذن', settingsDialogSrc.includes('BrowserNotificationsRow') && settingsDialogSrc.includes('Notification.requestPermission'))
check('general: إشعار نظام حقيقي عند اكتمال المهمة', notificationsSrc.includes('browserNotificationsEnabled') && notificationsSrc.includes('new Notification('))
check('general: منع الإذن يظهر برسالة صادقة', enSrc.includes('browserNotificationsDenied') && zhSrc.includes('浏览器已阻止通知'))

// ============ 6. Markdown fence auto-close ============
check('markdown: ensureClosedFences معرّفة ومصدّرة', parseSrc.includes('export const ensureClosedFences'))
check('markdown: تُطبق قبل التحليل في toMdAst', /toMdAst\(\s*rawInput[\s\S]*?ensureClosedFences\(rawInput\)/.test(parseSrc))
check('markdown: الإغلاق بنفس طول الفاصل (4 反引号规则)', /const closing = opener\b/.test(parseSrc))
check('markdown: idempotent — النص المغلق لا يتغير', parseSrc.includes('if (opener === null)') && parseSrc.includes('return input'))
check('markdown: التطبيق على كل استدعاءات Markdown', src('src/components/markdown/Markdown.tsx').includes('toMdAst('))

// ============ 7. Context & tokens ============
check('context: السقف الثابت (10/24) أزيل من الجذور', !engineSrc.includes('CHAT_FULL_HISTORY_MESSAGES') && !engineSrc.includes('AGENT_TURN_HISTORY_MESSAGES'))
check('context: السقف مشتق من نافذة الموديل (clamp(window/1800,16,200))', /windowHistoryCap = Math\.max\(16, Math\.min\(200, Math\.floor\(contextLength \/ 1800\)\)\)/.test(engineSrc))
check('context: LEAN 闲聊 يبقى 8', /LEAN_HISTORY_MESSAGES = 8/.test(engineSrc))
check('context: max_tokens ديناميكي (25% نافذة، يحترم maxOutputTokens، أرضية 4096)', /MAX_OUTPUT_TOKENS = Math\.max\(\s*4096,\s*Math\.min\(\s*Math\.floor\(contextLength \* 0\.25\),\s*32768,\s*declaredMaxOutput/.test(engineSrc))
check('context: السقف الصلب 8192 أزيل', !/MAX_OUTPUT_TOKENS = 8192/.test(engineSrc))
check('context: ملخصات غنية بكل جولة (نية + مخرجات كود)', engineSrc.includes('summarizeEarlierRounds') && engineSrc.includes('code block(s)'))
check('context: Pinned code context مستخرج ومُحقن', engineSrc.includes('extractPinnedCodeContext') && engineSrc.includes('pinnedCodeContext') && engineSrc.includes('[Pinned code context — current working version]'))
check('context: الرمز المثبّت من الجولات المقصوصة فقط (لا تكرار)', /只从「被裁掉的轮次」提取/.test(engineSrc))
check('context: autoContinueDepth في عقد الطلب', engineSrc.includes('autoContinueDepth?: number'))
check('auto-continue: يُطلق عند max_tokens فقط', /reply\.stopReason === 'max_tokens'[\s\S]*?AUTO_CONTINUE_DELAY_MS/.test(streamSrc))
check('auto-continue: سلسلة محدودة (5 جولات)', /MAX_AUTO_CONTINUE_ROUNDS = 5/.test(streamSrc) && /\(request\.autoContinueDepth \?\? 0\) < MAX_AUTO_CONTINUE_ROUNDS/.test(streamSrc))
check('auto-continue: يدمج في نفس الرسالة (prefix 续写)', /prefix: reply,/.test(streamSrc) && streamSrc.includes('status: \'pending\','))
check('auto-continue: يستثني الصور/الخطط/الاستئناف', /!request\.resume[\s\S]*?request\.plan !== true[\s\S]*?request\.image !== true[\s\S]*?request\.gif !== true[\s\S]*?request\.threeD !== true/.test(streamSrc))
check('auto-continue: يت让位 للمستخدم (توقف/حذف/تدفق جديد)', /deletingSessions\.has\(sessionId\) \|\|\s*get\(\)\.streaming\[sessionId\] !== undefined/.test(streamSrc))
check('auto-continue: canContinueReply حاجز نهائي', streamSrc.includes('canContinueReply({ ...reply, status: \'done\' })'))

// ============ 8. i18n parity (كل مفتاح جديد في اللغتين) ============
const newKeys = [
  'darkModeLabel', 'followSystemLabel', 'autoSaveLabel', 'browserNotificationsLabel',
  'profileFreeAccount', 'profileEmailLabel', 'profileUsernameLabel', 'profileSaveChanges',
  'motionStudioDesc', 'fontSizeSmall', 'densityLabel', 'densityComfortable', 'backgroundLabel', 'accentLabel', 'accentRed',
  'modelEffortHintAuto', 'modelEffortHintLow', 'modelEffortHintHigh',
]
for (const key of newKeys) {
  check(`i18n: ${key} في en+zh`, enSrc.includes(`${key}:`) && zhSrc.includes(`${key}:`))
}
check('i18n: modelEffortSliderHint القديم أزيل', !enSrc.includes('modelEffortSliderHint') && !zhSrc.includes('modelEffortSliderHint'))

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
