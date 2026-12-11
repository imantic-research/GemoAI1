# Gemo v2.1 — تقرير الإصلاح الجذري: دورة الأدوات والبث والحالات النهائية

**القاعدة:** `c42d087` (آخر نسخة على GitHub عند بدء العمل — تم التحقق بـ `git fetch --all`: `origin/main = c42d087`، لا فروقات).
**النطاق:** الإصلاحات الثمانية T1 / T2 / T4 / S1 / S2 / C1 / S6 / C2 — من المصدر (المحرك وتدفق البيانات)، لا حلول تجميلية في الواجهة.

---

## 1. السبب الجذري لكل مشكلة (مؤكد من الكود، لا افتراضات)

### T1 — الأداة تظهر بعد انتهاء عملها
**الجذر:** `stream/tools.ts::executeToolCall` كان يستدعي `await runToolCallCycle(...)` (التشغيل الكامل للأداة: تحقق، تنفيذ، سياج مهلة) **قبل** إنشاء بطاقة `agent_step` ومرحلة `tool_execution`. البطاقة كانت تُنشأ بعد النتيجة وتُسوَّى في نفس النبضة — فلا يراها المستخدم أبدًا في حالة running.

### T2 — عنوان الحالة لا يعكس النشاط الفعلي
**الجذر (ثلاثة أجزاء):**
1. جذر T1 نفسه: لا خطوة running ⇒ لا عنصر نشط في `deriveActivityTimeline` ⇒ العنوان يسقط إلى `actGeneratingResponse` («النموذج يكتب»).
2. `setAgentPhase(sessionId,'streaming')` يُضبط قبل `consumeStream` ولا يتحول إلى `working` إلا **بعد** انتهاء كل الأدوات (`runToolBatches` نهايةً).
3. `ChatInput.tsx` يعرض نصًا ثابتًا `actGeneratingResponse` أثناء أي streaming بغض النظر عما يعمل فعلًا.

### T4 — لا مؤشر حي لتوليد الصورة عبر الأداة
**الجذر:** كود حجز الصورة (placeholder بـ `toolRef`) كان موجودًا في `executeToolCall` **لكن بعد** `await runToolCallCycle` — أي بعد اكتمال التوليد نفسه. كود ميت من منظور UX. (مسار `@image` المباشر كان سليمًا لأنه يُنشئ الحجز قبل `generateChatImage`.)

### S1 — Watchdog يقتل الأدوات الطويلة (90s مقابل 135s)
**الجذر (طبقتان):**
1. `stageGate.ts` كان يكتم مرحلة `tool_execution` (`INTERNAL_ORCHESTRATION_STAGES`) فلا تُنشأ كتلة مرحلة إطلاقًا ⇒ نبض `startStageHeartbeat` الموجود أصلًا في الكود كان **لا يعمل قط** (id فارغ ⇒ no-op) ⇒ المراقب يرى صمتًا كاملًا أثناء التنفيذ.
2. `evaluateWatchdogTick` لا يعرف شيئًا عن الأدوات: صمت > 90s بلا مراحل نشطة = `hard-stall` يجهض المتحكم كله — بينما سياج الأداة (`timeoutMs × 1.5` = 135s لـ image_generate) ما زال يعمل. أداة 100s تُقتل عند 90s.

### S2 — يظهر "مكتمل" ثم يستأنف الرد بعد 350ms
**الجذر:** في `finally` للمحرك: الرد يُسوَّى `done` + `playSound('reply')` + إشعار اكتمال + رفع الستريمر من `streaming`، ثم `setTimeout(350ms)` يعيد `streamReply` عند `finish_reason=length`. الواجهة تعرض لحظة اكتمال كاملة (مع صوت) ثم يعود البث.

### C1 — النص السابق للأداة يختفي من الإجابة
**الجذر:** `view.ts::buildReplyView` — `flushPreamble()` يحوّل النص المتراكم قبل الأداة إلى خطوة `type:'text'` (NarrationRow) داخل الـ Timeline، و`answer` لا يُبنى إلا من النص اللاحق للأدوات (`pendingText` المتبقي). مساحة الإجابة تفقد كل ما سبق الاستدعاء.

### S6 — الرد المبتور يُعرض مكتملًا
**الجذر (ثلاثة):**
1. `openai.ts`: `stop_reason: stopReason ?? 'end_turn'` — EOF بلا `finish_reason` وبلا `[DONE]` يتحول إلى **نهاية طبيعية**.
2. `toStopReason` يحوّل `content_filter` إلى `refusal` (فقدان الدلالة المستقلة) وكل قيمة غير معروفة إلى `end_turn`.
3. `stream/index.ts` catch: `error.kind === 'interrupted' && ctx.reply.stopReason` ⇒ `settleReply('done')` — انقطاع يحمل stopReason من جولة سابقة يصبح اكتمالًا. (إضافة: `sse.ts::end()` لم يكن ينفذ قاعدة المواصفة «dispatch one final time» — حدث مكتمل الأسطر بلا سطر فارغ كان يُهمَل.)

### C2 — الرد يستأنف بعد تحديث الصفحة بلا حالة واضحة
**الجذر:** `ensureSessionLoaded` (أي جلسة تُحمَّل) ⇒ `maybeAutoResume` يستأنف تلقائيًا: الرد المستأنف عبر checkpoint يظهر كرسالة جديدة غير مربوطة، بلا وسم دائم يوضح أنه استئناف، وبلا سياسة مقيدة بالجلسة النشطة (كان يمكن أن يستأنف جلسة محمَّلة إلى الكاش لم يفتحها المستخدم).

---

## 2–3. الملفات والدوال المعدّلة ووصف التغيير

| الملف | التغيير |
|---|---|
| **`src/services/tools/core/stepLifecycle.ts`** (جديد) | طبقة صرفة لتسوية بلوكات الخطوات: `settleAgentStepBlock` (تحديث نفس البطاقة بالمعرّف المستقر)، `finalizeRunningSteps` (لا أداة تبقى running)، `hasRunningSteps`، `markImagePlaceholderFailed` (حجز الصورة الفاشل يبقى بطاقة قابلة لإعادة المحاولة). |
| **`src/services/chat/store/stream/tools.ts`** (إعادة كتابة executeToolCall) | **T1/T2/T4/S1:** البطاقة + مرحلة `tool_execution` + النبض + حجز الصورة + `setAgentPhase('working',{tool})` تُنشأ **قبل** `runToolCallCycle`؛ التسوية تحدّث نفس البطاقة (نفس id) في كل المسارات (نجاح/رفض إدخال/رفض مستخدم/استثناء/timeout)؛ عدّاد `activeToolRuns` +1/-1 في try/finally؛ `runToolBatches` يضمن تسوية أي running متبقية ويضبط الطور `working` قبل التنفيذ. |
| **`src/services/chat/stageGate.ts`** | **S1 (الجذر المخفي):** إخراج `tool_execution` من `INTERNAL_ORCHESTRATION_STAGES` — المرحلة تُنشأ (تُغذي المراقب والنبض) وتبقى غير معروضة للمستخدم (stageMapping في activity.ts لا يعرضها أصلًا). |
| **`src/services/chat/store/streamPhases.ts`** | **S1:** `WatchdogTickInput.activeToolRuns` — أداة حيّة داخل سياج مهلتها لا تُجهض أبدًا (annotate فقط). **S2:** دالة قرار صرفة `shouldAutoContinue` (length ليس اكتمالًا؛ سقف جولات؛ لا استمرار بعد إلغاء/سماح بحث/resume). |
| **`src/services/chat/store/stream/context.ts`** | حقل `activeToolRuns` في حالة الدورة + تمريره لقرار المراقب. |
| **`src/services/api/streamTermination.ts`** (جديد) | **S6:** سياسة نهاية التدفق الصرفة: `mapFinishReason` (stop/tool_calls/length/content_filter/unknown — لا قيمة افتراضية مخفية)، `deriveStreamTermination` (EOF بلا علامات = interrupted؛ [DONE] علامة مزود صريحة؛ finish_reason موثوقة حتى بلا [DONE])، `STOP_REASON_OF_TERMINATION`، `terminationAllowsToolExecution`. |
| **`src/services/api/types.ts`** | `StopReason` += `'content_filter' | 'interrupted'` — دلالات مستقلة. |
| **`src/services/api/openai.ts`** | **S6:** تتبع `sawDoneMarker` + `finishReason` خام؛ حذف `?? 'end_turn'`؛ القرار من `deriveStreamTermination`؛ `agent_tool_calls` لا تُسلَّم إلا عند `tool_call_round_completed` (معاملات مبتورة لا تُنفَّذ)؛ النص الجزئي (thinkFilter flush) يُنزل دائمًا قبل قرار النهاية فيُحفظ. |
| **`src/services/api/sse.ts`** | **S6-د:** `end()` ينفذ قاعدة المواصفة «dispatch one final time» للحدث المكتمل الأسطر؛ السطر المبتور يُهمَل. |
| **`src/services/chat/store/stream/index.ts`** | **S6:** تسوية `interrupted` إلى error قابل لإعادة المحاولة مع حفظ النص الجزئي، قبل أي معالجة أدوات؛ إصلاح Bug-C (interrupted+stopReason سابق لم يعد done). **S2:** `shouldAutoContinue` قبل التسوية؛ عند الاستمرار: الحالة `streaming + continuing:true`، لا صوت/إشعار/رفع من streaming/إيقاف منتظرين/تسوية طور؛ تسجيل استخدام كل جولة؛ جدولة الجولة بنفس id وإلغاء المستخدم في فجوة الجدولة يُسوّى stopped فورًا. |
| **`src/services/chat/types.ts`** | حقولا `continuing` و`resumedAfterInterruption` على رسالة المساعد. |
| **`src/services/chat/reply.ts`** | `settleReply` يمسح `continuing` عند التسوية النهائية. |
| **`src/services/chat/view.ts`** | **C1:** `answer` يجمع **كل** نصوص المساعد (قبل/بين/بعد الأدوات) بترتيبها؛ لا خطوات نص في الـ Timeline (`flushPreamble` حُذف). |
| **`src/services/chat/describe.ts`** | **S6/S2:** إشعارات مستقلة لـ `content_filter` وللاقتطاع (`replyTruncated` — مع زر Continue القائم). |
| **`src/services/chat/store/autoResume.ts`** | **C2:** سياسة صريحة موثقة: الاستئناف التلقائي للجلسة **النشطة** فقط، مرة واحدة لكل جلسة في حياة الصفحة، لآخر رد مقاطَع فقط؛ إعادة فحص الستريمر داخل المهلة. |
| **`src/services/chat/store/send.ts`** | `resumeAgentTask(sessionId, {source})` — الرد الناتج عن استئناف تلقائي يوسم `resumedAfterInterruption`. |
| **`src/components/chatInput/ChatInput.tsx`** | **T2:** شريط الحالة الحي يُشتق من `useAgentRuntime`: أداة نشطة ⇒ تسمية العملية الفعلية (Searching the web / Creating image / …)، انتظار موافقة ⇒ statusWaitingYou، تخطيط ⇒ statusPlanning، وإلا Generating response. |
| **`src/components/messages/AssistantMessage.tsx`** | **S2/C2:** شارات حالة صغيرة: «Continuing…» أثناء جولة استمرار، «Interrupted — awaiting resume» للرد المقطوع غير المستأنف، «Resuming after interruption…» للرد المستأنف (وسم دائم). |
| **`src/i18n/en.ts`** | مفاتيح جديدة: replyContinuing / replyInterruptedAwaitingResume / replyResumingAfterInterruption / replyTruncated / replyContentFiltered. |
| **`tests/stream-lifecycle.test.mjs`** (جديد، 36 اختبارًا) | تغطية خطة الـ Regression (البنود 1–24). |
| **`tests/round8.test.mjs`** | تحديث اختبار التميمة v0.7.3: النية (لا تميمة) محفوظة؛ أُضيف تأكيد إيجابي أن الحالة الحي مشتقة من المحرك (متطلب T2 الجديد). |
| **`scripts/unit-build.mjs`** | تسجيل الوحدات الجديدة (streamTermination / stepLifecycle / streamPhases) في بناء الاختبارات. |
| **`scripts/stream-live-check.mjs`** (جديد) | تحقق حي عبر محلل التطبيق نفسه (`streamOpenAIMessage`) ضد مزود حقيقي: end_turn للاكتمال، max_tokens للاقتطاع. |
| **`package.json`** | تسجيل `tests/stream-lifecycle.test.mjs` في test:unit. |

---

## 4. الاختبارات المُجراة ونتائجها (كلها شُغّلت فعليًا)

| الاختبار | النتيجة |
|---|---|
| `npm run type` (tsc) | ✅ 0 أخطاء |
| `npm run lint` (oxlint) | ✅ 0 أخطاء — 6 تحذيرات كلها موجودة مسبقًا في HEAD (تم التحقق بـ stash/pop)؛ صافي تحذيرات جديدة: **0** |
| `npm run audit:icons` | ✅ PASS (79 غلافًا، 302 مسار خط) |
| `npm run test:unit` | ✅ **190/190** (منها 36 اختبار regression جديدة في stream-lifecycle.test.mjs) |
| `npm run test:e2e` | ✅ 3/3 (خادم SSE وهمي حقيقي: دورة أدوات كاملة + abort منتصف البث) |
| `npm run build` (rspack production) | ✅ compiled successfully (~4.1s) |
| `scripts/coarena-smoke.mjs` (مزود حقيقي، مفتاح المستخدم) | ✅ **ALL GATES PASSED** (T1–T6، ~$0.0014). ملاحظة: تشغيلة أولى فشلت عند T6 «final answer produced» — المزود أعاد جولة أدوات إضافية بدل الإجابة؛ إعادة التشغيل نجحت كاملة. السكربت يستخدم fetch خامًا ولا يمر عبر كود التطبيق إطلاقًا — الفشل تذبذب مزود لا صلة له بالتعديلات. |
| `scripts/stream-live-check.mjs` (جديد — عبر محلل التطبيق نفسه ضد CoArena الحقيقي) | ✅ L1: اكتمال طبيعي ⇒ end_turn. L2: max_tokens مفروض ⇒ اقتطاع مكتشف (max_tokens) لا اكتمالًا مزيفًا. |

### اختبارات Regression الجديدة (36) — تغطية البنود المطلوبة
1. بطاقة الأداة قبل انتهاء التنفيذ (running ظاهرة في الـ Timeline) — ✔
2. queued→running→completed بمعرّف واحد وبطاقة واحدة — ✔
3. failed عند الاستثناء — ✔
4. تسوية timeout/الإلغاء (finalizeRunningSteps + سياج timed_out) — ✔
5. أداتان متوازيتان بترتيب الإعلان مهما عكس الاكتمال — ✔
6. عنوان الحالة بين Thinking/Running tool/Generating image (deriveActivityTimeline + ChatInput من المحرك) — ✔
7. Placeholder قبل اكتمال image_generate + الاستبدال في الموضع + بطاقة فشل قابلة للمحاولة — ✔
8. أداة > 90s داخل مهلتها لا تُجهض (قرار المراقب annotate) + سياج 135s يقبل أداة 100s (مُختبر بمقياس مصغّر 400/220ms) — ✔
9. تجاوز الحد النهائي ⇒ timed_out (سياج فعلي بأداة لا تنتهي) — ✔
10. الاستمرار بعد length دون إعلان done مبكرًا — ✔
11. دمج النص قبل/بعد الأداة دون تكرار (إجابة واحدة متصلة، لا نص في الـ Timeline) — ✔
12. EOF بلا finish_reason/علامة ⇒ interrupted — ✔
13. نهاية صحيحة بـ stop ⇒ end_turn — ✔
14. tool_calls صحيحة ⇒ تنفيذ ثم استكمال (stop_reason tool_use) — ✔
15. length لا يُعامل اكتمالًا (max_tokens + زر Continue متاح) — ✔
16. content_filter يحافظ على دلالته (لا refusal) — ✔
17. [DONE] وفق سياسة المزود (بلا finish_reason ⇒ نهاية نظيفة/جولة أدوات) — ✔
18. EOF بعد جزء جملة: النص الجزئي محفوظ ولا اكتمال — ✔ (عبر خادم SSE وهمي حقيقي)
19. خطأ شبكة بعد نص جزئي: ما وصل محفوظ ولا ادعاء اكتمال — ✔ (قطع مقبس فعلي)
20. JSON غير مكتمل لاستدعاء أداة ⇒ عدم التنفيذ (بوابة المخطط + interrupted لا يسلّم أدوات) — ✔
21. تحديث الصفحة أثناء البث ⇒ الأقرب القابل للاختبار في Node: تسوية streaming→stopped تحفظ النص وتوسم autoResume (سلوك settleInterrupted) — ✔ (إعادة التحميل الفعلية تتطلب متصفحًا — غير منفذ آليًا، انظر §5)
22. استئناف دون تكرار النص (حارس applyEvent على الرد المسوَّى + نفس id) — ✔
23. استئناف دون إعادة تنفيذ أداة ناجحة (الـ trail يحفظ نتائج role:tool مقترنة بمعرفاتها) — ✔
24. EOF مع حدث SSE غير مكتمل: لا إصدار حدث مخالف للمواصفة (fragment مبتور يُهمَل؛ المكتمل يُرسل «مرة أخيرة») — ✔

## 5. اختبارات لم تُنفَّذ آليًا وسببها
- **إعادة تحميل الصفحة فعليًا أثناء البث (21) وسياسة الاستئناف داخل متصفح حقيقي:** تتطلب DOM/IndexedDB/تبويب حي — غُطيت أقرب تغطية Node ممكنة (تسوية interrupted + وسم autoResume + استمرارية المعرفات) وتبقى الجولة الحية في المتصفح خطوة تحقق يدوي مقترحة (افتح شات، أرسل طلبًا طويلًا، حدّث الصفحة: تظهر «Interrupted — awaiting resume»/«Resuming…» بلا تكرار).
- **دورة SSE كاملة عبر مستعرض حقيقي (Keep-alive/backpressure):** غُطيت بمستوى البروتوكول (sse.ts) والخط الحي (خوادم SSE وهمية + CoArena الحقيقي)؛ لا محرك متصفح في بيئة الاختبار الحالية.

## 6. مخاطر وحالات غير محسومة
1. **سياسة «[DONE] بلا finish_reason»** موثقة ومختبرة؛ لو ظهر مزود يرسل [DONE] مع اقتطاع فعلي بلا finish_reason فسيُعامل كنهاية نظيفة — القيم الخام مسجلة في الأحداث ويمكن تشديد السياسة لاحقًا حسب مزود معين دون تغيير البنية.
2. **اختبار التميمة round8 حُدّث** (النية محفوظة + تأكيد إيجابي جديد لمتطلب T2) — قرار موثق، ليس إخفاء فشل.
3. **نبض المرحلة** يحدّث تفاصيل مرحلة مخفية كل 2s أثناء الأدوات الطويلة (flush للمخزن) — نفس نمط التصميم القائم للمراحل؛ لا بيانات تقدم مزيفة.
4. **أداة تتجاهل AbortSignal تمامًا** بعد فوز السياج: وعدها يبقى معلقًا في الخلفية لكن النتيجة تُسوَّى timed_out ولا يعلق المسار (مُختبر)؛ التنظيف الحقيقي يبقى على أمان الأداة نفسها.
5. **تذبذب مزود CoArena** في بوابات التدخين (جولة أدوات إضافية بدل الإجابة) — خارج نطاق الكود، والتحقق الحي عبر محلل التطبيق نفسه ناجح.

## 7. Git diff summary
24 ملفًا: **+1639 / −241**. ملفان جديدان بالمصدر (`streamTermination.ts` 110 سطرًا، `stepLifecycle.ts` 70)، اختبار regression جديد (809 أسطر، 36 اختبارًا)، سكربت تحقق حي (117)، و18 ملفًا معدلًا (أكبرها `stream/tools.ts` و`stream/index.ts` و`view.ts`).

## 8. تأكيد: النص الجزئي لا يُفقد عند الانقطاع
- `streamOpenAIMessage` يُنزل كل النص المتراكم (thinkFilter flush) **قبل** قرار النهاية، ثم يُصدر `message_delta` بـ `interrupted`.
- المحرك يسوّي error(interrupted) **دون** حذف البلوكات؛ اختبار «EOF mid-sentence» يثبت بقاء النص مطويًّا في الرد، واختبار «transport failure» يثبت حفظ ما وصل قبل القطع.
- خطأ النقل (استثناء) لا يُسقط النص: `settleReply('error')` يحافظ على البلوكات (مغطى باختبار C2 settle).

## 9. تأكيد: الأدوات لا تُنفَّذ مرتين بسبب الاستئناف
- مسار checkpoint: نتائج الأدوات الناجحة داخل `agentTrail` كرسائل `role:"tool"` مقترنة بمعرف استدعائها + تعليمة صريحة «لا تكررها» (مُثبت باختبار).
- مسار الاستمرار بالنص: نفس الرسالة (نفس id) — `canContinueReply` يستبعد أصلًا أي رد فيه agent_step فلا مسار أدوات عبره.
- `applyEvent` يتجاهل أي أحداث على رد مسوَّى (حارس الحالة) — لا دلتا مكررة (مُثبت).
- الأدوات لا تُنفَّذ إطلاقًا عند تدفق مبتور (لا تسليم agent_tool_calls إلا لجولة أدوات مكتملة دلاليًا).

## 10. تأكيد: حالات النهاية منفصلة الدلالة
| الحالة | القيمة | السلوك |
|---|---|---|
| اكتمال دور المساعد | `stop` → `end_turn` | done + صوت + إشعار |
| نهاية جولة أدوات (ليست نهاية الدور) | `tool_calls` → `tool_use` | تنفيذ الأدوات ثم استكمال الدور |
| اقتطاع بحد التوكنات | `length` → `max_tokens` | استمرار تلقائي داخلي (continuing) بلا صوت/إشعار؛ عند التعذر: إشعار اقتطاع صريح + Continue |
| فلترة محتوى | `content_filter` | إشعار مستقل، لا يُخلط بـ refusal |
| انقطاع التدفق | EOF بلا علامة → `interrupted` | error قابل لإعادة المحاولة + النص الجزئي محفوظ |
| إلغاء المستخدم | abort → `stopped` (+ checkpoint قابل للاستئناف) | «Interrupted — awaiting resume» |

---

## مراحل التنفيذ المنفذة (كما طُلب)
1. **المرحلة 1 (T1/T2/T4):** stream/tools.ts + stepLifecycle.ts + ChatInput + stageGate (الجذر) — بطاقة قبل التنفيذ، عنوان من المحرك، حجز صورة حي.
2. **المرحلة 2 (S1):** streamPhases (activeToolRuns) + context + النبض يعمل فعلًا.
3. **المرحلة 3 (S6/S2):** streamTermination + openai + sse + تسوية interrupted + حالة continuing.
4. **المرحلة 4 (C1):** view.ts — إجابة متصلة، Timeline للأدوات.
5. **المرحلة 5 (C2):** سياسة الاستئناف + وسم دائم + قيد الجلسة النشطة.
بعد كل مرحلة: type/unit/e2e — وكلها خضراء في النهاية.
