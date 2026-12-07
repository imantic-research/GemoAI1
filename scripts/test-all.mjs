#!/usr/bin/env node
/**
 * test-all.mjs（v1.18.0 · بوابة القبول الموحدة）:
 * يشغل الأجنحة العشرة كاملة بالترتيب التعاقدي (خط أساس v1.17 أولًا ثم أجنحة
 * v1.18.0 الستة) ويوقف عند أول فشل مع تقرير نهائي واحد — بوابة الدمج لكل مرحلة.
 * 运行：npm run test:all
 */
import { execFileSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const suites = [
  ['test:v157-contract', 'scripts/test-v157-tool-contract.mjs'],
  ['test:v157-phases', 'scripts/test-v157-stream-phases.mjs'],
  ['test:tools', 'scripts/test-tools.mjs'],
  ['test:prompts', 'scripts/test-prompts.mjs'],
  ['test:policy', 'scripts/test-policy.mjs'],
  ['test:memory', 'scripts/test-memory.mjs'],
  ['test:core', 'scripts/test-core.mjs'],
  ['test:memory2', 'scripts/test-memory2.mjs'],
  ['test:chat-intel', 'scripts/test-chat-intel.mjs'],
  ['test:agent2', 'scripts/test-agent2.mjs'],
  ['test:tools2', 'scripts/test-tools2.mjs'],
  ['test:evolution', 'scripts/test-evolution.mjs'],
  // ---------- v1.18.0 التوصيل الحي: بوابة الآثار الذهبية ثم بوابة تخزين IdbAdapter ----------
  ['test:golden', 'scripts/test-golden-traces.mjs'],
  ['test:idb', 'scripts/test-idb.mjs'],
  // ---------- v1.18.2: بوابة جذر التدقيق (file:// / عزل الجلسات / MCP / القياسات) ----------
  ['test:audit', 'scripts/test-v1182-audit.mjs'],
  // ---------- v1.18.3: بوابة إطفاء التفكير الجذرية (طلب / استجابة / عرض / تخزين) ----------
  ['test:thinking', 'scripts/test-v1183-thinking.mjs'],
  // ---------- v1.18.4 PHASE A: بوابة سلامة الطلب (Request Snapshot / Resume / Legacy) ----------
  ['test:v1184-request', 'scripts/test-v1184-request.mjs'],
  // ---------- v1.18.4 PHASE B: بوابة ذكاء المزوّدين (Capability Registry / Dialects / Diagnostics) ----------
  ['test:v1184-providers', 'scripts/test-v1184-providers.mjs'],
  // ---------- v1.18.4 PHASE C: بوابة موثوقية البث (SSE / Metrics / Retry Policy / Stress) ----------
  ['test:v1184-streaming', 'scripts/test-v1184-streaming.mjs'],
  // ---------- v1.18.4 PHASE D: بوابة أساس التنفيذ السحابي (Executors / Jobs / Events / Security) ----------
  ['test:v1184-cloudexec', 'scripts/test-v1184-cloudexec.mjs'],
  // ---------- v1.18.4 PHASE E: بوابة الذاكرة وذكاء الوكيل (Evaluation / Budget / Recovery) ----------
  ['test:v1184-memory', 'scripts/test-v1184-memory-agent.mjs'],
  // ---------- v1.18.4 Stage 6: بوابة التكامل (الصلاحيات الموحّدة / التشخيص / التوافق) ----------
  ['test:v1184-integration', 'scripts/test-v1184-integration.mjs'],
  // ---------- v1.18.4.1 (P0): بوابة الأمان — أذونات بمستوى الآثار الفعلية ----------
  ['test:security', 'scripts/test-security-permissions.mjs'],
  // ---------- v1.18.4.1: بوابة إصلاحات الجذر (جهد / نطاق الذاكرة / GitHub الموثّق / المهام الدائمة) ----------
  ['test:rootfix', 'scripts/test-v1184x-rootfix.mjs'],
  // ---------- v1.19.0: بوابة الذكاء الهندسي للمشروع (P0 رسم الاعتماديات / P1 سياق المهمة / P2 أثر التغيير / منع التنفيذ المزدوج / حل المزوّد / توصيل الوحدات) ----------
  ['test:project', 'scripts/test-v1190-project.mjs'],
  // ---------- v1.19.0: بوابة الباكند المحلي الحي (عمليات حقيقية: exec/spawn/تدفق/قتل/مهلة/حدود/أسرار) ----------
  ['test:local-backend', 'scripts/test-local-backend-live.mjs'],
  // ---------- v1.19.0.1: بوابة توجيه الصور (جذر: فصل تكوين الصورة عن الدردشة / نوع العملية / التشخيص) ----------
  ['test:image-router', 'scripts/test-v1190-image-router.mjs'],
  // ---------- v1.19.0.1 Capability Intelligence: بوابة قدرات العمليات الديناميكية (A–J) ----------
  ['test:capability', 'scripts/test-v11901-capability-intelligence.mjs'],
  // ---------- v1.20.0: بوابة سلامة تنفيذ الوكيل (تكرار الأدوات / الاكتشاف مقابل التنفيذ / الإنهاء الصارم / آلة الحالة) ----------
  ['test:execution-integrity', 'scripts/test-v1200-execution-integrity.mjs'],
  // ---------- v1.20.1: بوابة القدرات والتوجيه (تصنيف النماذج / فلترة المحددات / الفحص المسبق / منطقة MiMo) ----------
  ['test:v1201-capability', 'scripts/test-v1201-capability-routing.mjs'],
  // ---------- v1.20.1: بوابة موثوقية الدردشة (الرد الفارغ المرئي / SSE / المهلات) ----------
  ['test:v1201-chat', 'scripts/test-v1201-chat-reliability.mjs'],
  // ---------- v1.20.1: بوابة سلامة الوكيل (الاسترداد التكيفي / النوايا / التحقق المستقل / نزاهة الإصدار) ----------
  ['test:v1201-agent', 'scripts/test-v1201-agent-integrity.mjs'],
  // ---------- v1.21.0: بوابة العقد النشط للخط الزمني (activity contract) ----------
  ['test:activity', 'scripts/test-v1210-activity.mjs'],
  // ---------- v1.22.0: بوابة إصلاحات الجذر من الجلسة الحية ----------
  ['test:v1220', 'scripts/test-v1220-root-repairs.mjs'],
  // ---------- v1.22.1: بوابة جدار المخاطر العالية (رفض المحتوى من المزوّد) ----------
  ['test:v1221', 'scripts/test-v1221-risk-rejection.mjs'],
  // ---------- v1.22.2: بوابة شلال أدلة الرؤية + مبدّل الأوضاع (ChatGPT 同款) ----------
  ['test:v1222', 'scripts/test-v1222-vision-mode.mjs'],
  // ---------- v1.22.3: بوابة المبدّل في الشريط الجانبي + طبقات بلا ضباب + تثبيت المراسي ----------
  ['test:v1223', 'scripts/test-v1223-sidebar-mode.mjs'],
  ['test:v1224', 'scripts/test-v1224-restore-nav.mjs'],
  // ---------- v1.23.0: بوابة المعاينة الحقيقية + تنسيق التفويض + تطور الوكيل ----------
  ['test:v1230-preview', 'scripts/test-v1230-preview.mjs'],
  ['test:v1230-orchestration', 'scripts/test-v1230-orchestration.mjs'],
  ['test:v1230-evolution', 'scripts/test-v1230-evolution.mjs'],
  // ---------- v1.24.0: بوابة الحوكمة والأمن (تصنيف الإضافات / إعادة التحقق بعد الموافقة / الخطافات / النية / عزل البرومبت) ----------
  ['test:v1240-governance', 'scripts/test-v1240-governance.mjs'],
  // ---------- v1.24.1: بوابة موثوقية الجذر (اقتطاع trail الآمن / ملخص رفض الأدوات / نافذة 131K / tool_calls بلا index / تصنيف تجاوز السياق / صلاحيات الإعلان) ----------
  ['test:v1241-reliability', 'scripts/test-v1241-reliability.mjs'],
  // ---------- v1.25.0: بوابة الاستقلالية (ميزانية بلا سقف ثابت / Full Access بأرضية صلبة / توفر الإعلان / بدائل الفشل / استئناف دائم) ----------
  ['test:v1250-autonomy', 'scripts/test-v1250-autonomy.mjs'],
  // ---------- v1.26.0: بوابة جودة الوسائط والدقة (مسار /images الرسمي لـOpenRouter / اكتشاف modalities / Pyodide يحمّل الحزم / JS بلا DOM / كتالوج حي / عقد الدقة) ----------
  ['test:v1260-media', 'scripts/test-v1260-media-quality.mjs'],
  // ---------- v1.42.0: بوابة اقتصاد التوكن وجودة الردود (LEAN < 400 / سقف 8 رسائل / max_tokens 8192 / صور Workers AI) ----------
  ['test:v142-tokens', 'scripts/test-v142-tokens.mjs'],
  // ---------- v1.43.0: بوابة التوكنز المحدثة + توحيد الواجهة (Manus reference) ----------
  ['test:v143', 'scripts/test-v143.mjs'],
  // ---------- v1.45.0: بوابة هذه الجلسة (Theme→General / ChatGPT Images / نية الصور / ذيل البث / بطاقات Claude / Text Chips) ----------
  ['test:v145', 'scripts/test-v145.mjs'],
  // ---------- v1.46.0: بوابة هوية المواقع + برومبت الصور + الخلط اللغوي + سكيلتون المعاينة + سلايدر البحث + مقياس الاستهلاك ----------
  ['test:v146', 'scripts/test-v146.mjs'],
  ['test:v147', 'scripts/test-v147.mjs'],
  // ---------- v1.49.0: quality pass (slider / approvals / voice / image / research panel / Geist) ----------
  ['test:v149', 'scripts/test-v149.mjs'],
]

console.log('=== Gemo v1.22.3 acceptance gate — full suite run ===\n')
const failed = []
for (const [name, script] of suites) {
  process.stdout.write(`▶ ${name.padEnd(16)}`)
  try {
    const out = execFileSync('node', [resolve(root, script)], { cwd: root, encoding: 'utf8', timeout: 300_000 })
    const summary = out.split('\n').filter((l) => /PASS\s*\/|PASS \//.test(l) && /===/.test(l)).pop() ?? 'ok'
    console.log(`OK  ${summary.trim()}`)
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`
    console.log('FAILED')
    console.log(out.split('\n').filter((l) => l.startsWith('FAIL')).slice(0, 5).join('\n'))
    failed.push(name)
  }
}

console.log('\n=== GATE RESULT ===')
if (failed.length > 0) {
  console.log(`FAILED suites: ${failed.join(', ')}`)
  process.exit(1)
}
console.log(`ALL ${suites.length} SUITES GREEN — baseline 221 + v1.18.0 suites + golden traces + idb store + v1.18.2 root audit + v1.18.3 thinking enforcement + v1.18.4 request integrity + provider intelligence + streaming reliability + cloud execution foundation + memory & agent intelligence + integration + v1.18.4.1 permission security + root fixes + v1.19.0 project intelligence & dev loop + live local process backend + v1.19.0.1 image router + v1.19.0.1 capability intelligence`)
