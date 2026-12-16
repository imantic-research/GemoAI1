# Phase 7 — Final Independent Code Review & Release Verification

التاريخ: 2026-12-16
النطاق: مراجعة مستقلة للحزمة النهائية (المراحل 1–6) قبل الإصدار.
الفرع المحلي: `freebuff/f688457c20e23975ad1af92e`
الالتزام المراجَع: `85f4998 Implement Gemo conversation system audit phases 1-6`

## 1. الخلاصة

- المراجعة اليدوية لا تجد مانعاً للإصدار (No release blocker).
- لا توجد تغييرات كود مطلوبة من هذه المراجعة. لم يُعدَّل أي ملف مصدري.
- `npm run ci` ناجح بالكامل بعد إعادة التشغيل من نسخة نظيفة (`npm ci`).
- نقطتان من خطة الاختبار لم تُنفَّذا لعدم توفر البيئة: متصفح Firefox/Safari،
  واختبار المزوّد الحقيقي (لا يوجد مفتاح في Secrets). تفاصيلهما في القسم 7.

## 2. مراجعة Diff

الحزمة تشمل 40 ملفاً في `src/` و`tests/` و`scripts/` و`docs/` (منها 3 ملفات
جديدة وحذف واحد)، إضافة إلى لقطات `ui-evidence/`. الملفات الجديدة:

| الملف | الغرض | نتيجة المراجعة |
|---|---|---|
| `src/services/tools/approval.ts` | بوابة الموافقة وحالة الانتظار | سليمة؛ تُنظّف الحالة عند الموافقة/الرفض/الإلغاء |
| `src/components/tools/ToolApprovalDialog.tsx` + `.module.css` | نافذة الموافقة | سليمة؛ Escape يرفض الأداة فقط ولا يوقف الرد |
| `src/services/chat/mentions.ts` | محلّل موحّد لرموز `@tools` و`@web` و`@deepresearch` | سليم؛ الرموز غير المعروفة تبقى نصاً |
| `src/services/providers/keyVault.ts` | خزنة مفاتيح المزوّدين | سليمة؛ تفاصيل القسم 5 |
| `tests/conversation-fixes.test.mjs` | اختبارات تراجع للمراحل 1–6 | تغطية جيدة للعقود |

الحذف الوحيد: `src/services/chat/threeD.ts` (إزالة `@3d` من الجذور).

## 3. مراجعة التغييرات الأمنية (يدوياً)

1. **منع تسريب المفتاح عبر `window`**: `__gemoDesignState` أُزيل من
   `src/main.tsx`. المُعرّفات المتبقية في `window` هي `__gemoPreviewServer`
   و`__gemoToolDiagnostics`؛ كلاهما يعرض دوال معاينة أو بيانات وصفية للأدوات
   فقط ولا يصل إلى متجر المزوّدين أو المفاتيح.
2. **الخزنة**: مفتاح جهاز AES-GCM-256 يُولَّد بـ `extractable = false`،
   والحقول المشفّرة فقط تُحفظ في IndexedDB. بعد جاهزية الخزنة يُكتب في
   `localStorage` بدون `apiKey` (`apiKey: null`). عند حذف المزوّد يُحذف السرّ من
   الخزنة. فشل فتح IndexedDB يُعيد ضبط `dbPromise` ويُبلَّغ `onblocked`.
3. **تنقيح Tool Trace**: `redactTraceSummary` يخفي `sk-…` و`Bearer …` وقيم
   `api_key=` / `token=` / `secret=` / `password=`، وبسقف 8 مدخلات و160 حرفاً.
4. **حدود SSRF**: `web_open` و`web_download` و`http_request` تمرّ عبر حارس
   الروابط، و`http_request` يرفض أي طريقة غير GET/POST.
5. **التسريب من أدوات أخرى**: `scrubSecrets` معرّف في
   `src/services/tools/core/security.ts` لكنه غير مستدعى في أي مسار. التنقيح
   الفعلي يحدث في Tool Trace قبل الحفظ والإعادة. أثر ذلك: مخرجات الأدوات التي
   تعود للنموذج داخل نفس الجولة لا تُنقَّح. هذا سلوك مقصود ومحدود، ويُسجَّل
   كمخاطرة متبقية لا كعيب حاجب.

## 4. تغطية Approval Gate

الأدوات المسجّلة 9 فقط. القاعدة: `mayRequestApproval` و`approvalActionFor`
تطلبان موافقة لأي أداة `external-write` أو `external-sensitive`، ولأداة
`http_request` حين تكون الطريقة POST (بغضّ النظر عن حالة الأحرف). أي أداة
تكتب خارجياً يجب أن تحمل تصنيف خطورة صريحاً.

| الأداة | الأثر | الموافقة |
|---|---|---|
| `web_search` | قراءة ويب | لا |
| `web_open` | قراءة ويب | لا |
| `web_download` | تنزيل ملف إلى المحادثة | لا |
| `http_request` GET | قراءة خارجية | لا |
| `http_request` POST | كتابة خارجية | **نعم** |
| `memory_save` / `memory_search` | تخزين محلي | لا |
| `skill_save` / `skill_list` | تخزين محلي | لا |
| `compact_context` | سياق محلي | لا |

`http_request` هي الأداة الوحيدة ذات `parallelSafe: false`، فتبقى تتابعية؛
بوابة الموافقة تنفَّذ قبل `runToolCallCycle`، ومهلة تنفيذ الأداة تبدأ بعد
السماح فقط (مهلة انتظار بشرية 5 دقائق منفصلة في `engineStream.ts`).
اختبار `tests/conversation-fixes.test.mjs` يثبّت القائمة والتصنيفات.

## 5. XSS وCSP وحماية المفاتيح

- **Markdown**: عُقد HTML تُعرض كنص عبر `<span className="ds-markdown-html">`؛
  لا يوجد `innerHTML` لمحتوى المستخدم أو النموذج.
- **الروابط**: `sanitizeUrl` يسمح فقط ببروتوكولات `http:` و`https:` و`mailto:`،
  ويرفض `javascript:` وأي بروتوكول آخر.
- **الرياضيات**: KaTeX يستخدم `trust: false` و`maxExpand: 1000`.
- **Mermaid**: `securityLevel: 'strict'` مع تنقية وسوم `<img>`/`<image>`.
- **تظليل الكود**: `Prism.highlight` يهرّب النص.
- **معاينة HTML**: `<iframe sandbox="allow-scripts allow-popups">` بدون
  `allow-same-origin`، فلا تصل سكربتات المعاينة إلى أصل التطبيق.
- **CSP**: اختبارات `tests/security.test.mjs` تمرّ وتؤكد `default-src 'self'`،
  و`object-src 'none'`، و`base-uri 'self'`، ومنع `*` في التوجيهات الحسّاسة.
- **مخاطرة متبقية**: CSP الحالي يسمح بـ `'unsafe-inline'` و`'unsafe-eval'` في
  `script-src` وبـ `https:` في `connect-src` و`frame-src`. هذا سلوك سابق
  للحزمة وتحتاجه المعاينة وPyodide/Firebase. لم أغيّره في هذه المرحلة لأن
  تضييقه يحتاج اختبار متصفح كامل لكل مسارات المعاينة.
- **حدود الخزنة**: لا يوجد مسار يكتب `apiKey` في `localStorage` بعد جاهزية
  الخزنة. عند فشل IndexedDB/Dexie يبقى المفتاح في الذاكرة أو في التخزين القديم
  كسلوك احتياطي معلن.

## 6. الاختبارات

| الأمر | النتيجة |
|---|---|
| `npm ci` | ناجح |
| `npm run type` | ناجح |
| `npm run lint` | 0 أخطاء |
| `npm run audit:icons` | ناجح |
| `npm run test:unit` | 345 اختباراً، 345 ناجحاً، 0 فاشل |
| `npm run test:engine` | 22 اختباراً، 22 ناجحاً، 0 فاشل |
| `npm run test:integration` | 7 اختبارات، 7 ناجحة، 0 فاشل |
| `npm run build` | ناجح |

## 7. بنود لم تُنفَّذ وحدود صريحة

1. **Firefox وSafari**: لا يوجد أي متصفح مثبّت في بيئة التحقق (لا Chromium ولا
   Firefox ولا WebKit). لم يُختبر التطبيق عليهما. المطلوب اختبارهما يدوياً أو
   عبر CI بمتصفحات Playwright الثلاثة.
2. **المزوّد الحقيقي**: لم يُشغَّل `scripts/live-smoke.mjs` ولا
   `scripts/live-provider-test.mjs` لأن `GEMO_API_KEY` و`GEMO_LIVE_KEY` غير
   موجودين في بيئة التنفيذ. خطوات التشغيل:
   - احفظ `GEMO_API_KEY` في Freebuff عبر Settings → Project settings → Secrets.
   - لاختبار `live-provider-test.mjs` احفظ أيضاً `GEMO_LIVE_KEY` و
     `GEMO_LIVE_BASE=https://discovery-api.intern-ai.org.cn/v1` و
     `GEMO_LIVE_MODEL=deepseek-v4.1-flash-1017`.
   - ثم شغّل `npm run test:live:provider` و`node scripts/live-provider-test.mjs`.
3. **اختبار المتصفح في هذه الجولة**: اختبارات المتصفح التفاعلية (نافذة
   الموافقة، الأدوات التسع، Deep Research، الخزنة) أُجريت في المرحلة 6 على
   Chromium وتوثيقها في `ui-evidence/phase6-*.png`. هذه المرحلة أضافت مراجعة
   كود واختبارات آلية، ولم تُعِد تشغيل سيناريوهات المتصفح.

## 8. حالة Git

- `85f4998` موجود على `origin/main` (التحقق عبر `cloud_git fetch`:
  `FETCH_HEAD == HEAD`).
- هذا التقرير هو التغيير الوحيد في الالتزام التالي.

## 9. قرار القبول

**مقبول للإصدار** مع تسجيل البنود غير المنفَّذة في القسم 7. لا توجد ثغرة
حاجبة معروفة في التغييرات المراجَعة.
