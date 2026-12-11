# Gemo Tools v1.0 — إعادة البناء الكامل (مستوحاة من معمارية MiniMax AI)

> تقرير معماري موجز. المرجع: الأنماط الموثقة علنًا لدى MiniMax AI (وثائق المنصة
> الرسمية + أدلة استدعاء الأدوات المنشورة للموديلات M1/M2.5/M4). لا يدّعي هذا
> العمل الوصول إلى الشيفرة الداخلية غير المنشورة لـ MiniMax.

## 1. ماذا وثّقنا عن MiniMax AI (المصادر العامة)

| الجانب | النمط الموثق | المصدر |
| --- | --- | --- |
| تعريف الأداة | `tools: [{type:'function', function:{name, description, parameters: JSON Schema}}]` في طلب chatcompletion_v2 | وثائق منصة MiniMax API (Text Generation / Tool Use) |
| الاستدعاء | `tool_calls: [{id, type:'function', function:{name, arguments:"JSON string"}}]` مع finish_reason = tool_calls | وثائق المنصة + أدلة M1/M2.5 |
| النتيجة | رسائل `role:'tool'` تحمل `tool_call_id` + `content` | وثائق المنصة |
| الحفاظ على السياق | رسالة الـ assistant الكاملة (بما فيها tool_calls) تُعاد إلى سجل المحادثة كما هي — موثقة حرفيًا: "must be appended to the conversation history" | دليل Tool Use للمنصة |
| الاستدعاءات المتعددة | عدة invokes داخل نفس الرد (نمط XML الداخلي `<minimax:tool_call>` يسمح بتعدد الاستدعاءات، ويظهر في الـ API كعدة tool_calls) | دليل MiniMax-M2.5 Tool Calling |
| تفكير متداخل | reasoning_content + tool_calls في نفس الدورة (M4/M3) | وثائق Tool Use & Interleaved Thinking |
| الأخطاء | نتيجة الأداة (بما فيها الفشل) تعود للنموذج كي يبني عليها رده — لا فشل صامت | نمط الأمثلة الموثقة (execute_function_call يبني role:'tool') |

## 2. المقارنة المعمارية: MiniMax → Gemo v1.0

| المحور | كيف ينظم MiniMax أدواته | ما اعتمدناه في Gemo v1.0 | ما لم نحتجه في Gemo |
| --- | --- | --- | --- |
| التنظيم | إعلان `tools` لكل طلب، JSON Schema واحد | سجل مركزي واحد `tools/core/registry.ts` يولّد إعلان كل طلب | — |
| تمثيل الاستدعاء | tool_calls بمعرّف فريد + arguments نص JSON | نفس الصيغة حرفيًا (نفس عميل MiniMax الموجود في المشروع عبر chatcompletion_v2) | بروتوكول الاستدعاء النصي القديم (textToolCall fences) — أُزيل |
| التنفيذ | خارج النموذج؛ المستخدم ينفّذ ويعيد النتيجة | دورة موحدة `runToolCallCycle`: تحليل → تحقق مخطط → تحديد أداة مسجلة → حدود استخدام → تأكيد عند الحساسية → سياج مهلة → نتيجة موحدة | أنظمة التوجيه المتعددة القديمة (toolExecution + executors + pluginTools) |
| عودة النتائج | رسالة role:'tool' مرتبطة بـ tool_call_id | نفس النمط + مظروف موحد `[tool:name status:…]` | أسطر نتائج خام بلا عقد |
| التوازي | عدة invokes في رد واحد | `partitionBatch` + `runParallel` (سقف 4) للأدوات القرائية؛ الأفعال الخارجية الحساسة تتابعية | — |
| الخدمات المتصلة | — (MiniMax يعرض إضافات منصة داخلية فقط) | أفعال موحدة (search/read/list/create/update/delete/upload/send_message) بمعامل `source` يُولَّد لحظة الطلب من المصادر المتصلة فعليًا | أدوات منفصلة لكل مزود (github_search, gmail_read…) — أُزيلت |
| الاكتشاف | الإعلان الكامل مقدمًا لكل طلب | نفس النمط: قائمة الأدوات الكاملة المتاحة تُعلن لكل طلب | الاكتشاف التدريجي القديم (tool_search/tool_describe/tool_list_available + promotion) — أُزيل |
| الموافقات | — | أُزيل نظام الموافقات العام (readonly/standard/full)؛ بقي تأكيد المستخدم فقط للأفعال الخارجية الحساسة (إرسال/إنشاء/تحديث/حذف + POST) | مركز اعتماد لكل استدعاء قراءة |
| MCP | — | أُزيل تكامل MCP بالكامل | mcpClient/mcpManager |

الفرق الجوهري عن MiniMax نفسه: MiniMax نموذج/منصة؛ Gemo تطبيق chat-first.
لذلك التزمنا بالصيغة السلكية الموثقة (تعريف/استدعاء/نتيجة/توازي/سياق) وأبقينا
الحلقة داخل مسار المحادثة — دون تحويل التطبيق إلى إطار Agent متكامل.

## 3. البنية الجديدة

```
src/services/tools/
  core/
    types.ts         تعريف الأداة الموحد (name/category/schema/execute/risk/timeout/parallelSafe/maxCalls)
    registry.ts      السجل المركزي — المصدر الوحيد؛ يولّد إعلان tools لكل طلب
    executor.ts      دورة التنفيذ الموحدة + تقسيم الدفعة (توازٍ/تسلسل) + سقف استدعاءات
    validation.ts    تحليل arguments (مع إصلاح JSON خفيف) + تحقق المخطط
    security.ts      SSRF + تعقيم الأسرار + سياسة التأكيد + حدود الاستخدام + غلاف المحتوى غير الموثوق
    result.ts        العقد الموحد للنتائج + التسلسل للنموذج + سقف الحجم
    prompt.ts        تعليمات استخدام الأدوات (تُبنى من السجل فقط)
    imagePipeline.ts مسار توليد الصور الوحيد في التطبيق كله
    stepFactory.ts   خطوات الواجهة (الخط الزمني)
  catalog/
    web.ts           web_search · web_open · web_download · http_request
    image.ts         image_generate · image_edit · image_analyze · image_upscale · image_variation · image_export
    services.ts      search · read · list · create · update · delete · upload · send_message (بمعامل source)
    serviceAdapters  محولات فعلية لكل مصدر متصل (gmail/gdrive/github/notion/onedrive/slack)
    memory.ts        memory_save · memory_search
    skills.ts        skill_save · skill_list
    compact.ts       compact_context
```

## 4. دورة التنفيذ (كما في المتطلب)

استدعاء من النموذج ← تحليل JSON (مع إصلاح) ← تحقق المخطط ← تحديد الأداة المسجلة
← بوابة التوفّر ← حد الاستخدام لكل أداة ← تأكيد المستخدم (الأفعال الخارجية
الحساسة فقط) ← تنفيذ داخل سياج مهلة مع إلغاء حقيقي عبر AbortSignal ← توحيد
النتيجة ← رسالة role:"tool" مرتبطة بـ tool_call_id ← استكمال المحادثة.

## 5. الأمان

- إزالة نظام الموافقات العام (الأنماط الثلاثة ومنتقي الإعدادات).
- توليد الصور ينفَّذ مباشرة عند طلب المستخدم دون أي موافقة إضافية.
- يبقى: تحقق المدخلات والمخطط، بوابة اتصال الحسابات (authRequest)، حماية
  التوكنات (لا تُمرر للنموذج وتُعقَّم من النتائج)، حماية SSRF، مهلات صلبة،
  سقف استدعاءات لكل أداة، وإلغاء فعلي يسري على الأدوات ونوافذ التأكيد.

---

## ملحق v1.0.1 — التحقق الحي على مزوّد حقيقي (2026-12-11)

النتائج الفعلية لكل بوابات CI على استنساخ نظيف (نفس ما يشغّله GitHub Actions):

| البوابة | النتيجة |
| --- | --- |
| Typecheck (`tsc -p tsconfig.json`) | ✅ صفر أخطاء |
| Lint (`oxlint`) | ✅ صفر أخطاء (7 تحذيرات غير حاجبة) |
| Unit + security | ✅ 154/154 (منها 3 جديدة لبوابة الكتالوج) |
| E2E pipeline (chat → stream → tool → answer) | ✅ 3/3 |
| Production build (`rspack`) | ✅ 4.2s |

التحقق الحي لدورة الأدوات كاملة على السلك (`npm run test:live`) ضد
`deepseek-v4-1-flash-1017` عبر Coarena — بصيغة Gemo نفسها دون أي تعديل:

| البوابة | ما تحقّق | النتيجة |
| --- | --- | --- |
| T1 | محادثة عادية بلا استدعاءات وهمية | ✅ |
| T2 | استدعاء سليم: id فريد + اسم صحيح + arguments بـ JSON صالح + finish_reason = tool_calls | ✅ |
| T3 | الحلقة الكاملة متعددة الجولات: النتيجة تعود برسالة role:"tool" مربوطة بـ tool_call_id والجواب النهائي يستشهد بالنتيجة | ✅ |
| T4 | استدعاءان متوازيان في رد واحد بمعرفات فريدة واستعلامات مستقلة | ✅ |
| T5 | البث: تجميع تدفقات SSE الدلتا إلى نفس الاستدعاءات (id + name + arguments) | ✅ |
| T6 | نتيجتان مربوطتان بمعرفيهما في نفس الرد التالي، والنموذج يستهلكهما معاً | ✅ |

التكلفة الفعلية: **$0.0015** فقط. حقائق صيغة السلك المكتسبة (مشفّرة في
الاختبار): كل tool_call يجب أن يقابله رسالة نتيجة (استدعاء واحد غير مربوط
يرجّع HTTP 400)، ودلتا reasoning_content عند DeepSeek يعرضها محلّل بث Gemo
كتفكير — تحقّق أن كلتا الحالتين مغطاتان أصلاً في خطّ التطبيق.

### سبب فشل CI في v1.0.0 (من الجذر)

نمط `core` المجرد في `.gitignore` (لملفات core dumps) طابق أي مجلد اسمه
core على أي عمق — فحُجب مجلد `src/services/tools/core/` بالكامل (9 ملفات،
1077 سطراً) ولم يُرفع مع v1.0.0 إطلاقاً؛ فاستنسخ CI شجرة ناقصة وفشل
Typecheck بأخطاء TS2307 (تعذّر إيجاد الوحدات) وTS7006 المتتالية عليها.
الإصلاح: تثبيت النمط على جذر المستودع `/core` فقط — فلا يمكن أن يحجب
مجلدات المصدر مجدداً أبداً.
