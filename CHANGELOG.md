# Changelog

## 2.9.1 — إصلاح جذر البث: تكرار النص المتداخل + [DONE] المصنَّع + انقطاع «connection interrupted»

_2026-12-14 (بطلب المستخدم: «مشاكل دقيق مره … شوف كيف نموذج يرد تبع gemo-2.7 … هلا فيهلا فيك! كيفك! كيف أق أقدر أساعدك اليومدر أساعدك اليوم؟؟ … The response stream was cut off … حللل مشكله في جذور اي تعارض اي ملفات قديمه راجع و شوف المشكله بي اعلي جوده عاليه»)_

1. **الجذر الأول (P0) — كل إطار SSE كان يُكتب للعميل مرتين.** `proxyGemoStream`
   في `worker/src/index.ts` كان يمرّر بايتات المزوّد خامًا
   (`await writer.write(value)`) ثم يعيد كتابة نفس إطار البيانات بعد
   تحليله (`data: {translated}\n\n`) — فكانت كل دلتا نصية تصل مكررة
   متداخلة («هلا فيهلا فيك! كيفك! كيف أق أقدر أساعدك اليومدر أساعدك اليوم؟؟»)،
   وتتشوه كتل الكود بصياغة غير صالحة (نقطة الخطأ الحمراء في محرر الكود)،
   ويتضاعف الإطار الأخير و[usage]. المزوّد نفسه بريء (تأكيد مباشر بـcurl
   على `discovery-api.intern-ai.org.cn`: بث نظيف بدون أي تكرار). **الإصلاح
   من الجذور:** وحدة صرفة جديدة `worker/src/sseReframe.ts` (معيد تأطير SSE
   حسب المواصفة: أسطر ناقصة تُحمل عبر حدود الشنكات، فاصلات `\r\n`/`\n`/`\r`،
   أسطر `data:` متعددة لحدث واحد تُجمع بـ`\n`، EOF يُرسل الحدث المعلق مرة
   أخيرة) وكل حدث يُكتب للعميل **مرة واحدة فقط** — بلا أي كتابة خام
   موازية. الترجمة (اسم النموذج المعروض دائمًا `gemo-2.7`) والاستخراج
   الإحصائي للـusage يعملان على الحدث المفرد نفسه.
2. **الجذر الثاني (P0) — `[DONE]` كانت تُصنَّع في `finally` دائماً.** حتى
   لو انقطع اتصال المزوّد في منتصف الرد، كان الـWorker يختم بـ`data:
   [DONE]\n\n` فيخدع سياسة S6 عند العميل (`streamTermination.ts`):
   رد مبتور يُسوَّى «مكتملًا» بلا إنذار، أو بث فارغ ينتهي بشارة
   «The response stream was cut off before the answer finished
   (connection interrupted mid-stream)» بلا سبب مفهوم. **الإصلاح:** `[DONE]`
   تُمرَّر فقط إن أرسلها المزوّد فعلاً؛ انقطاعه الحقيقي يمر EOF نظيفًا بلا
   علامة اكتمال، وما اكتمل من أسطره يُسلَّم (النص الجزئي محفوظ عند العميل
   مع «إعادة المحاولة») — وسياسة S6 هي التي تحكم بصدق.
3. **الجذر الثالث (P1) — أخطاء البوابة بحالة 200 كانت تتنكر كبث فارغ.**
   `discovery-api` يعيد بعض أخطاء القناة (مثل «Channel rate limit reached
   for model») بجسم JSON لا بث SSE. تمريره كبث كان يجوّع العميل من
   الأحداث فينتهي بـ«connection interrupted» بلا سرده الحقيقي. **الإصلاح:**
   بوابة نوع المحتوى في `handleChatCompletions`: إن لم يكن الرد
   `text/event-stream` يُصنَّف خطأً صادقًا (مع استخراج الحالة الدلالية من
   `error.type` — `rate_limit_exceeded` → 429 مع انتظار إعادة المحاولة
   الحقيقي عند العميل بدل اتهام الاتصال).
4. **اختبارات انحدار من الجذور: `tests/worker-stream.test.mjs` (13 اختبار).**
   تجزيئات شنكات عدائية (حجم 1..1000 بايت، حدود منتصف الإطار وCRLF
   المشطور) تثبت أن كل دلتا تخرج مرة واحدة فقط والنص المُجمَّع يساوي
   الأصل حرفيًا؛ قراءة المصدر تثبت زوال الكتابة الخام وزوال `[DONE]`
   المصنَّعة ووجود بوابة نوع المحتوى. أُضيفت إلى `npm run test:unit`
   وإلى `tests/unit-build.mjs`. المجموعة كاملة: **328 اختبارًا ناجحًا** +
   e2e + typecheck + lint + production build ناجحة محليًا.
5. **ملاحظة نشر:** سير `deploy` في GitHub Actions (بديل v2.9 عن Workers
   Builds الميت بـbuild token الملفوف) صار المسار الحي للنشر — آخر تشغيل
   ناجح 09:27 UTC اليوم — وهذا الدفع ينشر v2.9.1 عبره تلقائيًا. مسار
   Workers Builds في لوحة Cloudflare يظل يفشل بـ«build token … deleted or
   rolled» حتى يُحدَّث التوكِن من إعدادات Builds (أو يُفصل الربط نهائيًا
   لأن GitHub Actions يقوم بالمهمة).

## 2.9.0 — v2.9 — Gemo-2.7 نموذج واحد من الجذور، نافذة 5 ساعات يوميًا، حذف ميزة توليد الصور، إصلاح GitHub من الجذور، CI نشر بديل عن الـBuilds المكسور

_2026-12-14 (بطلب المستخدم: «زيل من جذور تبع free gemo and lite and super gemo و غيرهم بي Gemo-2.7 … نمذ رح نستعملوا deepseek-v4.1-flash-1017 … استعمال 5 ساعات يومي … غيره تضهر بي ساعات 5 و تمشي و تنزل … تبع صوره نضام كامل … اقصد زيلها و ماتخلي فيه حد الإستعمال … صلح مشكله بي دقه و غير في كلاود فلار رح يصير هذه هوا تبع sk-… و https://discovery-api.intern-ai.org.cn/v1 … صلح wrangler.jsonc كيف مخلي مفتاح في ملف هيك … صلح في قيتهوب مشكله تبع … دقيق في تبع لما اضغط علي اسم حساب تطلع نافذه منبثقه تلك صلح ايقونه memory غالطه فيه … زيل كل مزودين في سيكرت»)_

1. **نموذج واحد فقط: Gemo-2.7 = deepseek-v4.1-flash-1017 (من الجذور).**
   كل المستويات القديمة أُزيلت نهائيًا من الكاتالوج العام ومن العميل: `gemo-free`
   / `super-gemo` / `gemo-lite` وسلاسل OpenRouter المجانية ومسار MiMo الاحتياطي
   والربط `AI` (Workers AI) ومنطق تبريد السلاسل — لم يعد هناك سلسلة ولا
   مزوّد ثانٍ. المزوّد الوحيد: `GEMO_BASE_URL = https://discovery-api.intern-ai.org.cn/v1`
   عبر سرّ `GEMO_API_KEY` حصرًا (متغير عام في `wrangler.jsonc`، المفتاح في سرّ
   Worker — لا مفتاح في أي ملف). الموديل مؤكد حيًا: `GET /v1/models` يعرضه
   بسياق 1,048,576 توكن وإدخال نص+صور، وطلب حقيقي رد 200 مع `reasoning_content`
   (نموذج مفكر — قناة Thinking تعمل كما هي). كل المعرفات المتقاعدة
   (`gemo-flash`, `gemo-max`, `mimo-*` حتى موديلات الصور) تُوجَّه للنموذج
   الوحيد فلا تنكسر جلسة قديمة، والعرض يُوحَّد دائمًا على «Gemo-2.7»
   (اسم المزوّد العلوي مخفي في أطر SSE وأجسام الرد).
2. **نافذة الاستخدام: 5 ساعات يوميًا بدل النسبة (بأسلوب Claude).** جدول
   `usage_windows` جديد في D1 (`migrations/0002`) يسجّل زمن التوليد الفعلي
   لكل مستخدم لكل يوم (بسقف 10 دقائق للطلب الواحد). `/v1/quota` و`/v1/me`
   يعيدان `window: { usedSeconds, limitSeconds, remainingSeconds }` +
   `resetsInSeconds`، ونافذة الحساب تعرض «4h 12m left» مع شريط ينزل مع
   الاستخدام وسطر «Renews in …» يعدّ تنازليًا حتى 00:00 UTC ويتجدد اليومي.
   **لا يوجد أي حد يُفرض**: حصة الصور (5/يوم) وسقف التوكنات اليومي
   (`DAILY_TOKEN_LIMIT` = 1M مع `QuotaExceededError` و`token_limit_tier`)
   أُزيلتا من الجذور — النظام كله عرض صادق فقط، لا شيء يُحظر.
3. **ميزة توليد الصور حُذفت من الجذور.** الأدوات (`image_generate`) ومسار
   `imagePipeline` و`imageRegen` و`imageRouter` و`imageQuota` و`imageGen`
   و`imageOps` و`imagePromptEnhance` و`imagePromptClean` ونصوص البرومبت
   والنية `@image` وبطاقتا «Make an image»/«Make a video» وقسم Image Model
   في إعدادات المزودين — كلها أُزيلت (9 ملفات محذوفة + 30+ موضع قص، بلا
   أي كود ميت). الصور القديمة في المحادثات السابقة تعرض كما هي وتُحمّل
   (العرض التاريخي باقٍ)، وإدخال الصور (photo/camera) يعمل لأن الموديل
   الجديد يفهم الصور.
4. **مفتاح Firebase من الجذور — إصلاح تحذير GitHub secret-scanning.** المفتاح
   `AIzaSy…W2jk` كان مكشوفًا حرفيًا في `src/services/auth/firebase.ts` (هو سبب
   تحذير «google_api_key» المفتوح مع وسم Multi-repository). الآن: المفتاح
   يعيش في سرّ Worker وحده (`FIREBASE_API_KEY`)، والواجهة تجلبه وقت التشغيل
   عبر مسار عام جديد `GET /v1/firebase-config` قبل أول رسم (main.tsx صار
   boot async)، فلا مفتاح في أي ملف ولا في حزمة الإنتاج (تحقق آلي: مسح
   dist نظيف). `wrangler.jsonc` نفسه صار بلا أي مفتاح نهائيًا.
5. **إصلاح مشكلة GitHub بدقة: ثلاث جذور.** (أ) تحذير المفتاح أعلاه — سيُنظف
   المفتاح من تاريخ git كاملًا (git filter-repo) ويُغلق التحذير؛ (ب) سطر
   `branches: ain]` المكسور في `.github/workflows/ci.yml` — كان يعطل تشغيل
   CI على push لـ main تمامًا (جذر «ادعاء CI» الكاذب في 2.8) — صار
   `[main]`؛ (ج) النشر: خط Worker Builds مات مع build token المحذوف
   («The build token … has been deleted or rolled») — استُبدل بسير عمل
   `deploy.yml` جديد: كل push لـ main يبني ويطبق ترحيلات D1 وينشر مباشرة
   بـ wrangler عبر سرّ GitHub `CLOUDFLARE_API_TOKEN`.
6. **إصلاح أيقونة Memory في نافذة الحساب (من الجذور).** أيقونة الذاكرة كانت
   تُرسم كـ academic-cap (قبعة تخرج!) لأن `Brain` في نظام Heroicons يقابلها؛
   صارت `cpu-chip` الرسمية (`MemoryChip`) في نافذة الحساب وفي شريط الإعدادات
   — الرمز الصحيح للذاكرة في كل مكان (أمر «انا قتلك حدث في كل مكان»).
7. **إصلاح متحكم الجهد من الجذور (كلمة «High» المقطوعة).** حذف أي سقف قص
   على تسمية الرقاقة نهائيًا (كان 96px ثم 38vw — كلاهما حذف) فالكلمة كاملة
   دائمًا مهما كان تكبير الخط، وأيقونة العدّاد صارت 4 أعمدة دائمة يضيء منها
   العدد النسبي للمستوى (Low = نصف، High = كامل) — لا يعد عمودان صغيران
   يبدوان مكسورين عندما يدعم الموديل مستويين (Gemo-2.7 يدعم Low/High
   فعليًا عند المزوّد).
8. **تنظيف بيئة العمل من الجذور.** حذف `MIMO_API_KEY`/`OPENROUTER_API_KEY`
   من .env.example وREADME وSECURITY وdeploy-prod (كان يحقن ربط `ai` خفيةً
   عند النشر!)؛ `npm ci` يعمل؛ الاختبارات كلها خضراء: 315 وحدة + 3 e2e +
   typecheck + lint + build (5.3s) — وكل اختبارات الصور القديمة أعيدت
   لتثبت التقاعد (الأداة غير معلنة أبدًا) بدل اختبار مسار محذوف.

**الترقية على السيرفر (gemo-chat.imanticresearch.workers.dev):** `wrangler
secret put GEMO_API_KEY` (المفتاح الجديد من المستخدم) + نشر `deploy.yml`
أو `npm run deploy` — والتحقق بـ `/version` = 2.9.0.

## 2.8.0 — v2.8 — welcome de-clutter, compact model menu, flat send button, photo/document/camera attach menu, Firebase key secret migration

_2026-12-14 (بطلب المستخدم: «زيلها مانريد صوره في وسط … المافذه لي تفتح مره مره كبيره صغر فيها و حسن فيها … كلمه high مقطوعه او مدري … زيل منها الشادو المحيط بيها خليها نضيفه مع صندوق الإدخال … رح تصير photo and document and camera … الصوره تبع جهاز مش يعني يصور … بي دقه تصميم اعمله ووحسن فيه و صلح … تدقيق و إصلاح اي عطب قديم»)_

1. **No image in the middle of the chat (order «زيلها مانريد صوره في وسط»).**
   The sora mascot was removed from the welcome screen from the roots —
   desktop and mobile: the chat center is now greeting → capability pills →
   composer, nothing else. The mascot component and the sora art stay on
   disk for the sign-in hero (SignInCard) which the order does not cover;
   the Welcome entrance stagger lost its mascot phase (title → cards →
   composer) and the dead `.mascot` / `enterMascot` rules were deleted.
   Round-13's mascot contract tests still pass — they pin the component,
   not its presence on the chat screen.
2. **The model menu is smaller and sharper (order «المافذه لي تفتح مره مره
   كبيره صغر فيها و حسن فيها»).** Width 328px → **284px**, corner 16px →
   14px, single soft shadow, row padding 7px → 5px, name 13.5px → 13px,
   desc 12px → 11.5px, tags/checkmark/glyph boxes all tightened, and the
   floating panel height cap 460px → **380px** with internal scrolling for
   long lists. Same structure, same anchoring rules (never covers the text
   field) — just lighter and precise.
3. **"High" no longer looks cut off (order «كلمه high مقطوعه او مدري»).**
   VLM review of the user's screenshot confirmed the effort chip was
   horizontally starved: the 64px hard clip on the label, a 5px icon gap
   and a 6px gap to the send button made the word feel amputated at larger
   system font scales. Fixed at the roots: the label is `flex: none` with a
   generous bounded width (96px desktop / 38vw mobile, still ellipsized as
   a last resort for absurd scales), the icon gap is 7px, the right padding
   is 12px on mobile, the chip is `white-space: nowrap` end-to-end, and the
   right cluster gap is 8px so the chip breathes away from the send button.
4. **The send button is a clean flat circle (order «زيل منها الشادو المحيط
   بيها خليها نضيفه مع صندوق الإدخال»).** The whole liquid-glass family —
   specular rim, inner bottom shadow and the external drop shadow in every
   state and both themes — was removed from the roots on the send button
   **and** the stop button that swaps into the same 34px slot. What remains
   is a solid flat circle that blends with the input box: hover = color
   change + 1px lift, press = 0.96 scale. The old round-10 test that pinned
   the glass rim was rewritten to pin the new flat contract instead.
5. **The + menu became Photo / Document / Camera (order «رح تصير photo and
   document and camera … الصوره تبع جهاز مش يعني يصور … تسهل انه يفتح بي
   سرعه تبع الصور في الجاهز وبي دقه تصميم»).** Three explicit attach
   paths, each opening the exact system picker the user meant:
   - **Photos** — `accept="image/*"` without `capture`, multiple: opens the
     device gallery/photo picker directly (the fastest path), no camera
     detour.
   - **Documents** — the full accepted extension set + `.zip`, multiple:
     byte-identical behavior with the old upload row.
   - **Camera** — `accept="image/*" capture="environment"`: opens the rear
     lens immediately, one shot attached as soon as it is taken.
   All three flow through the same `acceptFiles` pipeline (size/count
   guards, draft chips, error toasts). The rows keep the reference pill
   design (17px icon, no box, name + grey description on one line) with one
   accent color per path (orange/violet/blue), a new official Heroicons
   `Camera` export was added, and `@image` / `@deepresearch` remain
   reachable through the @ palette exactly as before.
6. **Security: the Firebase API key left `wrangler.jsonc` (GitHub secret
   alert, «صلح مشكله بي دقه»).** The key that GitHub's secret scanning
   flagged now lives as a Worker secret on Cloudflare — converted
   atomically (settings PATCH, var → `secret_text`) on both `gemo-chat`
   and `gemo-ai` with zero downtime before this deploy, and the same
   file-level removal was committed to the `GemoAi` and `Gemo-Chat` repos.
   Note: the key is also hardcoded in `src/services/auth/firebase.ts`,
   where Firebase requires it at bootstrap (a Firebase Web API key is
   public by design and ships in every client bundle) — the durable fix is
   rotating + HTTP-referrer/API restrictions in Google Cloud Console, then
   closing the two open alerts (GemoAI1 #1, GemoAi #1) as revoked.
   Audit note: an earlier draft of this entry claimed the sibling repos'
   CI push trigger was corrupted (`branches: ain]`) — that was a display
   artifact of a terminal pipe, not a real defect; all three repos carry
   `branches: [main]` (verified byte-for-byte via the API).

## v2.7 — sora brand system from the user's files, PWA offline shell, red error cards, composer breathing room, flourish under the name, search cache

_2026-12-14 (بطلب المستخدم: «رح نحدث تبع الصوره او ايقونه لي تضهر في شات … صوره جديد و نزيل قديمات كلهم … تحديث PWA بي اعلي جوده … الخط الاحترافي بي دقه تحت الاسم مش متوسط … تحسه من اسفل تكسر … يظهر بي احمر بي دقه و بدمج مع الشات … تبع effort بي دقه … بي اعلي جوده و احدث معماريات»)_

1. **The sora brand system replaces every old image (order «صوره جديد و
   نزيل قديمات كلهم»).** 29 legacy assets deleted from the roots — 10 agent
   avatars, the 7 old brand pieces (wizard pair, mascot, signin garden,
   welcome estate, alpha-themis, cloud pair) and the 12 wallpapers; zero
   dangling references remain (audited). From the user's four sora files a
   clean set was derived: `sora-white.png` / `sora-black.png` (640×640
   transparent pairs), `sora-art.webp` (1024×1024 stage art for the sign-in
   hero) and a full icon family — favicon 32, rail 64, appicon 192/512,
   **maskable 512** and **apple-touch 180** — all the same cloud character
   on the blue gradient. The chat mascot, sign-in hero and every icon in the
   tab/rail/install surfaces now come from one character system.
2. **Mascot theme pairing fixed at the roots (VLM-verified).** The pair is
   assigned by **art color**, not by theme name: light theme renders the
   black cloud (crisp on light surfaces), dark theme the white cloud (pops
   on dark). The first pass had them inverted — the mascot was literally
   invisible in dark mode; a 2×2 theme matrix audit proved the pairing and
   the files were renamed (`sora-white`/`sora-black`) so the mapping can
   never be misread again.
3. **PWA upgraded to a true offline app (order «تحديث PWA بي اعلي جوده»).**
   - *Manifest:* `id`, `lang`, `dir: auto`, `orientation`, `categories`,
     maskable 512 icon.
   - *Root fix:* the shell links (`favicon.png`, `apple-touch-icon.png`,
     `manifest.webmanifest`) were **relative** — on SPA deep routes
     (`/chat/<id>`) they resolved to `/chat/favicon.png` and broke. All
     shell links are now absolute and work from every route.
   - *Service worker:* the preview server behavior is untouched, and the
     worker now also runs a real offline shell — precached `/` + icons +
     manifest on install (`cache: 'reload'`), network-first navigations
     that refresh the cached shell on every load, cache-first for
     content-hashed `/static/*` chunks (capped runtime cache, oldest
     trimmed), stale-while-revalidate for icons/manifest, an inline
     offline fallback page — and the `/v1/*` API is **never** intercepted
     (chat, auth and quota stay live-only). Verified offline at a deep
     URL: full shell, messages, fonts and icons render with the network
     cut (`offline shell rendered root content: true`, zero page errors).
   - *Connection indicator:* quiet toasts — "You're offline — chats stay
     saved on this device." / "Back online." — so nobody types a message
     only to discover the network is gone.
4. **The flourish sits precisely under the name (order «تحت الاسم بي دقه
   مش متوسط»).** The hand-drawn stroke is no longer a centered decoration
   under the whole greeting: the first name renders inside a shrink-wrapped
   span and the stroke stretches to the name's exact width
   (`preserveAspectRatio="none"`), with the pen width measured live
   (`ResizeObserver`) and compensated (`2.4 × 148/nameWidth`, clamped) so
   short names keep a full-weight stroke instead of a hairline. Without a
   name the stroke keeps its old centered place under the greeting.
5. **Chat errors are red and fully integrated (order «يظهر بي احمر بي دقه
   و بدمج مع الشات»).** `Notice` now carries a `tone` — every failure
   (provider errors, refusals, empty responses) renders as a rounded red
   card inside the message flow: red-tinted surface + hairline red border,
   warning icon, red text, **red** action links (Retry / Change API key /
   Top up / Switch model) and the provider detail box nested one shade
   deeper. Only the max_tokens truncation warning stays a quiet soft line.
   VLM-verified: reads unmistakably as an error, inline, not a modal.
6. **The composer's bottom "break" fixed at the root (order «تحسه من اسفل
   تكسر»).** Desktop had **zero** bottom padding — the card touched the
   viewport edge and its ambient shadow was clipped, which read as a crack
   at the bottom of the screen. The composer now floats with an 18px
   breathing gap (mobile keeps `6px + safe-area`), shadow fully visible on
   all sides — VLM-verified against the reference ChatGPT feel.
7. **Reasoning effort menu refined (order «بي دقه … انظف»).** Same bars
   glyph, cleaner type: every description rewritten to a single line that
   never truncates («Fastest replies, least thinking.» … «Deepest thinking,
   most thorough.»), the hint is one short line («How deeply the model
   thinks.»), a hairline divider now separates the header zone, rows are
   family-aligned with the model picker (13.5px names, 12px descriptions,
   uniform 38px height), and the redundant footer (which repeated the hint
   and the Auto row copy a third time) is removed entirely.
8. **Search upgraded (order «طور البحث»).** `searchWeb` gained a 90-second
   result memory and **in-flight coalescing** — the same query fired from
   several paths during one research turn now costs one real network pass
   across the 11 pools instead of 11×N fetches; empty results are never
   cached (an aborted search can't poison the cache) and the store trims to
   40 queries.
9. **Verified:** typecheck clean, oxlint clean, **315/315 unit tests**,
   production build, live mock-provider chat + error + offline capture run
   (`scripts/v27-capture.mjs`) with zero page errors; VLM pass on all seven
   captures (dark/light welcome with the name flourish, live-chat bottom,
   red error card, effort menu, offline shell). **Version stays 2.6.0.**

## R11 — model picker into the composer, effort gated on thinking, 3D removed, provider-busy root fix, new mascot

_2026-12-13 (R11 — بطلب المستخدم: «حطه بي دقه جنب + … تبع effort غير تصميم من جذور … رغم انه تبع thinking مسكر … زيل تبع 3D … مشكله provider is busy تضخر صلح من عروق … صوره غيررها بي هذذه بي دقه نفسها»)_

1. **Model selector moved INTO the composer, beside the `+` button (order
   «حطه بي دقه جنب +»).** New `src/components/chatInput/ModelPicker.tsx` from
   scratch: a quiet pill carrying the active model name + chevron, rendered
   directly after the `+` button in the toolbar row on desktop **and** mobile —
   one unified place instead of three different headers. Its menu is a floating
   328px/16px panel in the exact visual language of the `+` popover (same
   border, radius, single quiet shadow, same 160ms pop-in, same `motion-off` /
   `motion-reduced` gates), anchored to the composer shell like the `+`
   popover, so it never covers the typing area (the project rule born from the
   «تداخل تصميم» complaint). Rows: model name + tag + description with a
   checkmark for the current one, full keyboard navigation (arrows / Enter /
   Tab / Escape), live highlight, `measureKey` re-measure when the thinking row
   grows. The old `ModelSelectorTop` was deleted from the roots — unmounted
   from `SessionView`, `Welcome` and `MobileHeader`, files removed.
2. **Effort redesigned from the roots AND logically gated on thinking (the
   «تعارض عملاق» fix).** `EffortControl` was rebuilt completely: the old
   centered dialog with the draggable slider/lattice is gone; it is now a
   compact 4-bar chip beside the send button that opens a floating options
   list (Auto + the levels the model actually supports from `capabilities`),
   each row with expressive bar-icon + name + description + checkmark — same
   anchored-panel language as the model menu, same keyboard model. The root
   conflict fix: the control renders **only while DeepThink is enabled** —
   closing thinking hides it entirely, exactly matching what the engine
   already does on the wire (`requestThinking=false` ⇒ no `reasoning_effort`
   is ever sent), so the UI can no longer promise something the request
   ignores.
3. **The thinking icon is now a real brain, everywhere.** `BrainIcon` was
   mapped to `academic-cap` (a graduation cap — expressive of a school, not
   of thinking); it now resolves to the official Lucide `Brain` through
   `HERO_REGISTRY`, fixing the model-menu thinking row, and the timeline's
   `OP_ICONS.thinking` (was an hourglass) uses the same brain so thinking
   rows read as thinking everywhere they appear.
4. **3D removed from the design completely (order «زيله من تصميم و نشام
   تمام و حتا من تبع +»).** The `'3d'` composer tool is deleted from the
   roots: gone from `ComposerToolId`, the `+` popover, the `@` mention
   palette and the `COMPOSER_TOOL_LIST`; the `THREE_D_TEMPLATES` toolbar row
   inside the composer and its CSS are removed; the send path no longer
   stamps a `@3d` token or `threeD` intent. Legacy session payloads with
   `threeD:true` still render (the stream plumbing stays), but nothing in
   the UI can create a new 3D turn.
5. **"Provider is busy" fixed from the roots, worker + SPA.**
   - *Worker:* a per-isolate **chain-model cooldown memory** — a model that
     answers 429 is demoted to the tail of its OpenRouter chain for
     subsequent requests (honoring the upstream `Retry-After` when present,
     90s default, 10min cap), so the same busy model is no longer knocked
     first on every turn; when all models are cooling, the one expiring
     soonest leads. 429 responses now carry the real upstream window back
     to the SPA (`Retry-After` header + `error.retry_after`), so the client
     waits the true burst window instead of an exponential overshoot.
   - *SPA:* the retry loop no longer stacks one "Provider is busy" timeline
     row per attempt — the whole rate-limit episode is **one live row**
     (`ctx.rateLimitStageId`) that updates in place per retry
     (`updateStageDetail`), settles `done` on the first real content
     ("resumed after waiting out the rate limit"), and `failed` on abort or
     exhaustion; the end-of-turn sweep still force-settles anything active.
6. **New mascot from the user's uploads, theme-precise (order «غيررها بي
   هذذه بي دقه نفسها» + «تدقيق مع ثيمات بي دقه»).** The same wizard
   character now ships as two 1600×1600 transparent renders: the Photoroom
   cutout (blue hat, dark outlines) for the light theme, and the white line
   art with its black background stripped (processed at full resolution) for
   the dark theme; `GemoMascot` renders both `<img>`s and CSS switches them
   on `body[data-ds-dark-theme]` — no effects, no frame, v2.3 rules intact.
7. **Composer writing + icons precision.** `dir="auto"` on the textarea and
   its highlight mirror — Arabic text settles right, English left, no
   reversed punctuation (root of the «مشاكل كتابه» report). The right-slot
   family is one integrated size set: send/stop/mic share a 34px slot with
   20px artwork (arrow stroke 2.4, stop square and mic optically matched,
   `+` stays 28px desktop / 36px touch).
8. **Verification.** `scripts/r11-verify.mjs` drives the real built bundle
   with a mock provider and asserts 23 DOM-precise facts (chip adjacent to
   `+`, menus above the input, brain row, 5 effort rows, thinking-off ⇒
   effort count 0, RTL, 34px slot, mascot pair per theme) — all 23 pass, and
   a VLM pass over the captures confirmed clean rendering in both themes.
   Round tests updated to the new contracts; version stays **2.6.0**.

## R10 — provider tests for everyone (CORS root fix), PromptBox v3 composer

_2026-12-13 (R10 — بطلب المستخدم: «صلح كل مشاكل تبع provider … و صندوق الإدخال … تصميم جديد دقيق متكامل مع نظامنا»)_

1. **Provider tests no longer require a session (the CORS report, root fix).**
   The user's report — "The provider blocked the request before it left the
   browser (CORS) — the provider itself may be perfectly online" — traced to
   `/v1/provider-test`: it was hard-gated behind a signed-in Gemo session, so
   signed-out users were silently downgraded to a direct browser→provider
   fetch, which most providers reject at the preflight. The server-side proxy
   (where CORS never applies) is now the default path for everyone: the worker
   verifies the token only when one is present (an invalid token still fails
   hard — no anonymous downgrade), and anonymous POSTs stay behind the
   existing edge burst guard (per-IP, non-GET `/v1/`). The SPA's
   `providerProxyCall` calls the proxy unconditionally and attaches the bearer
   token opportunistically. The stale "Sign in to Gemo Cloud" advice was
   removed from the CORS message; the direct-fetch fallback remains only as a
   last resort when the worker itself is unreachable.
   **Deeper root found while deploying: the route 500'd for everyone** — it
   called `handleProviderTest()` without ever importing it (esbuild treats the
   unknown identifier as a global, so the bundle built green and the route
   threw at runtime; the SPA swallowed the 500 and downgraded to the
   CORS-blocked browser call). The import is fixed, and a new guard test
   refuses any `handleX()` route handler that is neither imported nor declared
   in `worker/src/index.ts`, so this class of bug cannot ship silently again.
2. **PromptBox v3 — the composer redesigned on the user's ChatGPT-style
   reference.** New `ChatInput.module.css` from scratch: 24px outer radius,
   one quiet ambient shadow, focus ring via a brand-tinted border + 3px halo,
   and a single unified inner grid (`--gemo-pad-x`) so attachments, chips,
   3D templates, queued and recommendation rows all align on the same 14px
   edges. Growth cap raised 168→200px (~8 lines, TSX and CSS pinned to the
   same number), toolbar is a strict single row (`nowrap`): `+` left, effort
   + send right — the clusters can never crowd each other. All existing
   behaviours are untouched: tools/skills chips, attachments with retry,
   voice recorder + glow, queued sends, palettes, recommendation row,
   Esc-to-stop.
3. **Plus-menu overlap fixed at the root.** The popover was anchored to the `+`
   button, so it opened *over* the typing area (one of the "تداخل تصميم"
   reports). It now anchors to the composer shell: it floats fully above the
   box (10px gap, 0 overlap), flips under it only when there is no room, is
   328px wide so descriptions stop truncating, and still dismisses on `+`.
4. **Right-slot geometry unified.** Send, stop and mic all share the same
   32px diameter on desktop (the swap between them no longer jumps in width);
   on phones `+` and mic grow to 36px for comfortable touch.
5. **Tests:** new `tests/provider-proxy.test.mjs` (10 tests: route contract —
   auth optional-but-verified, burst-guard ordering; SPA proxy-first wiring;
   SSRF guard; payload validation; key never echoed back). `unit-build.mjs`
   now compiles `worker/src/providerTest.ts` and rewrites extensionless
   worker-style imports for the Node ESM runtime. Gates: typecheck 0, lint 0,
   314 unit tests, E2E 3/3, build, release integrity 108/108 (version stays
   2.6.0 — no bump).

## R9 — effort control, phone sizing, research skills, recorder, welcome mark

_2026-12-13 (R9 — تصميم من الجذور بطلب المستخدم)_

1. **Effort moved to the composer.** New `src/components/session/EffortControl.tsx`
   sits next to the send button and opens a dialog with the project's real
   levels (from `capabilities.ts`, never invented), a dotted slider with a
   moving thumb, a rolling level name, drag + keyboard + touch support, an
   `Auto` reset, and a phone bottom sheet with safe-area padding. The old
   inline effort track was removed from the model menu.
2. **Model menu smaller.** Tighter paddings, smaller type, a `dvh`-bounded
   height on phones and safe-area padding, so it never runs off screen.
3. **Skills page on phones (root fix).** `.page` was content-box: 100% plus
   28px padding overflowed the viewport and clipped the switches. Now
   `border-box`; rows use 34px icons, 44px+ tap areas, the icon is inside the
   open button, tabs scroll without wrapping, and the detail page has
   46px action buttons with safe-area padding.
4. **Three research skills** for research work: `Research brief`,
   `Source verification`, `Literature review` (evidence tables, source
   grading, gaps). Library now 19 built-in skills; the registry test follows.
5. **Voice recorder rebuilt** on the reference geometry: one dark card in
   both themes, live transcript on the left, a thin bar wave, and a white
   circular stop button with a dark square. Cancel stays available. Motion
   switches are respected.
6. **Welcome mark.** A hand-drawn warm underline is drawn once under the
   greeting (the idea from the user's reference), then stays quiet.
7. **Memory icon fixed.** The command palette used the sparkles icon for
   Memory; it now uses the brain icon, the same as Settings and the account
   menu.

## R8 — send-path guard wired, politeness boundary

_2026-12-13 (R8 — إغلاق الفجوتين المتبقيتين من R7)_

1. **`ConcurrentUsageManager` is now on the send path.** New
   `src/services/tokens/requestGuard.ts` reserves one turn per session before
   the provider call, reuses the reservation on a retry/resume, settles the
   real usage once, and releases it when the turn is cancelled or fails. The
   user id comes from the signed-in account, or `local` when signed out. A
   quota applies only when a caller passes one; no number is invented.
2. **Politeness boundary.** New `src/services/policy/politeness.ts`: an insult
   aimed at the assistant is not sent to the model. The user gets a firm reply
   that says why, and after three insults inside ten minutes sending pauses
   for five minutes for that user. Ordinary complaints pass through
   untouched, and another user is never affected. The reply is firm, not
   abusive: the assistant does not insult back.
3. **Wiring:** `sendMessage` and `sendPlainMessage` run the politeness check
   and the turn reservation before dispatch; the stream's settlement block
   settles or releases the reservation after the reply settles. Streaming,
   recovery, policies and the UI are unchanged.
4. **Tests:** `tests/r8-guard.test.mjs` — 9 tests (reserve/retry, settle once,
   release, two users, in-flight limit, stated quota, normal text, insults in
   Arabic/Darija/English, three strikes then pause, per-user isolation).
   Gates: typecheck 0 errors, lint 0 errors (297 files), 303 unit tests, build
   and E2E.

## R7 — provider-agnostic token management (no global Max Tokens)

_2026-12-13 (R7 — «لا يوجد حد Max Tokens عالمي مفروض على جميع النماذج»)_

1. **Root cause removed.** `buildOpenAIRequest` computed
   `Math.max(4096, Math.min(context * 0.25, 32768, declaredCap))`. The
   `Math.max(4096, …)` *raised* the cap above the model's declared limit
   whenever that limit was below 4096 (a 2048 model received 4096), so the
   provider answered 400 and the UI opened a "Recovering from an error" cycle
   on the first message. The constant is gone.
2. **New modules under `src/services/tokens/`:** `registry.ts`
   (ModelCapabilityRegistry: provider, model, context window, max output,
   tokenizer, reasoning/cache support, accepted parameters; provider-declared
   limits win, published limits are a short documented table, everything else
   is `unknown`), `adaptiveBudget.ts` (cap from the real limits, remaining
   context, reasoning reserve and the user request), `requestParams.ts`
   (correct field name per dialect, no field when no limit is known),
   `usageTracker.ts` (provider usage first, local estimate marked
   `estimated`, retries counted once), `contextWindow.ts` (pinned system
   prompt and question, output reserved before history) and `concurrency.ts`
   (per-user ledgers, in-flight reservations, idempotent retries).
3. **Prompt budget follows the model window** (`promptBudgetForContext`):
   2% of the context window, floor 2000 (measured essential modules = 1970),
   cap 16000. The 4800 default remains only as a fallback for an unknown
   window.
4. **Recovery now learns the real limit.** A `max_tokens` rejection is parsed
   (`parseStatedOutputLimit`) and stored per provider+model, so a stated limit
   is never exceeded again, even after a reload.
5. **Tests:** `tests/r7-tokens.test.mjs` — 18 tests covering 2048/4096/16384
   caps, differing context windows, overflow, missing capability data,
   dialect differences, concurrency per user, retries, missing usage data and
   an exhaustive never-exceed property. Gates: typecheck, lint, 294 unit
   tests, production build and 3 E2E tests pass.

## 2.6.0 — R5: TTFT from the roots (parallel pre-flight, stable prompt prefix), background auto-compact, seamless continuation

_2026-12-13 (v2.6.0 — per user order: «تقليل زمن أول كلمة (TTFT) بالتوازي والضغط» + «زر تابع ذكي + autoContinue محسّن للردود الطويلة دون قطع» + «ضغط سياق المحادثات تلقائياً دون فقد المعلومات المهمة» + «التوليد المتوازي»)_

1. **TTFT from the roots — the pre-flight is parallel now, not a queue.**
   `buildOpenAIRequest` ran its heavy steps serially before the stream could
   start: vision probe → context planning → auto-compact summary (a full
   blocking model call) → image loads → text loads. Now the vision probe is
   kicked immediately and overlaps planning; the compact summary is started
   before the probe is awaited; images and text attachments load together
   via `Promise.all` (each loader is itself parallel per file, with an
   injectable loader for strict tests). The hot path pays `max()` instead of
   `sum()` of those latencies.

2. **Auto-compact generation no longer holds the first token hostage.**
   The summary call had no wait bound: a long session could spend seconds
   blocking before the first streamed word. Now the live request waits at
   most `AUTO_COMPACT_MAX_WAIT_MS = 1500ms`; on timeout it falls back to the
   local digest for one turn while the generation *continues in the
   background* and lands in the cache for the next turn. Concurrent
   callers with the same key share one in-flight generation (dedup), and
   failures never pollute the cache.

3. **Background compact prefetch — the summary exists before the next
   request needs it.** After every settled reply, a pure predictor
   (`autoCompactPrefetch.ts`, mirrors the engine's exact omission formula
   message-cap included) computes which rounds the next request will omit
   and generates that summary in the background (`maxWaitMs: 0`). The next
   request finds it cached — zero hot-path cost, same information-preserving
   handover (goals, decisions, state, open threads).

4. **Stable prompt prefix for provider-side caching.** `compose.ts` now
   emits every static module first (byte-identical across turns) and pushes
   all per-turn dynamic facts (tool belt, model facts, context facts,
   response shape) to the tail. Providers with prompt prefix caching can
   reuse the KV of the static block across turns — less prefill, lower TTFT
   and lower input cost. Content and drop policy are unchanged; only the
   join order moved. A live probe on the Discovery API (glm-5.3, 18.3k-char
   prompt) measured warm-prefix TTFT ~24% faster in one batch and within
   noise in another — the endpoint's variance dominates at ~600–900ms; the
   reordering is an enablement, not a guarantee.

5. **Continuations join seamlessly — no duplicated seam text.** When a
   reply is resumed (Continue button or autoContinue after the token
   limit), models often re-emit the tail of the previous part before
   continuing, showing a repeated sentence fragment at the join. The new
   continuation seam (`continuationSeam.ts`) strips the longest verbatim
   overlap at the join on the fly (replace semantics, self-correcting as
   deltas arrive, with a hold window so partial matches never flash).
   Legitimate mid-word completions (`comp` + `uter`) pass untouched;
   re-emitted words (`comp` + `computer`) are stripped to one occurrence.
   The seam applies to the first text block of every continuation request,
   across tool rounds.

6. **Strict test coverage.** `tests/update-r5-ttft.test.mjs` (33 tests):
   seam stripping/adapters/pending-hold, prefetch prediction matching the
   engine formula (message-based caps, growth, key parity), auto-compact
   cap/background/dedup/failure behavior, compose static-prefix byte
   stability and tail placement, and parallel attachment loading with
   injected loaders. Full suite: 276/276, typecheck and lint clean.
   `scripts/ttft_probe.mjs` measures live cold-vs-warm TTFT through the
   real composed prompt (key from env only).

## 2.5.0 — Lucide icons from the roots, read-aloud removed, first-message recovery root, greeting and Intern AI Discovery

_2026-12-12 (v2.5.0 — per user order: «نضام ايقونات… Lucide Icons for React» + «زيل تمامل Read replies aloud automatically و كمان تبع Read-aloud voice» + «مشكله recovery… من أول سؤال» + «حساب مسجل» + «https://discovery-api.intern-ai.org.cn/v1»)_

1. **The icon system is Lucide Icons for React — from the roots.**
   `heroIcons.tsx` now resolves every icon to a real component exported by the
   installed `lucide-react` package (ISC). There is no hand-drawn path data and
   no second icon set: the registry only names the official component for each
   internal name, with a visible Lucide fallback for an unknown name. The
   legacy `HeroIcon` export and the wrapper files stay only as call-site
   aliases, so every page renders Lucide without touching component code.
   `scripts/audit-hero-icons.mjs` now fails CI if a name does not resolve to a
   real `lucide-react` export or if a `<path>` appears in the core.

2. **Read-aloud is deleted from the roots.** «Read replies aloud
   automatically», «Read-aloud voice», its Preview button and the in-message
   Read aloud button are gone: `readAloud.ts`, `ReadAloudButton.tsx`, the
   `plugin-read-aloud` entry, the `ttsVoice`/`autoReadAloud` settings state,
   the speech card CSS and all related strings are removed. Voice input
   (microphone dictation) stays.

3. **«Recovering from an error» on the first message — root removed.**
   `reasoning_effort: 'none'` is no longer put on the request at all when
   Thinking is off. `none` is not part of any provider's official effort set,
   and providers rejected it with 400/422, which opened a visible recovery
   cycle on first messages. Omitting the field is the official, accepted shape
   for every OpenAI-compatible provider.

4. **Provider busy / 429 waits longer instead of failing.** The default
   rate-limit retry budget rises from 3 to 5 (still capped at 8), with the
   existing `Retry-After` handling and provider fallback unchanged.

5. **Intern AI Discovery is a first-class provider preset.** Add Provider now
   lists `https://discovery-api.intern-ai.org.cn/v1` directly, next to the
   existing InternLM endpoint.

6. **The old welcome popup is deleted.** The `AlphaWelcome` modal that opened
   by itself on first visit is removed from the app shell.

7. **The welcome greeting reads the real account name.** The heading uses the
   account display name first, then the local profile name; a signed-in
   account without a name gets «Welcome back» instead of the guest title, and
   nothing is rendered while the auth session is still loading.

## 2.4.0 — Icon system from the roots on official Heroicons, Question UI rebuilt (BoardUI + MiniMax ask_user), recovery-from-first-message root fix, voice & speech in the Cloud 2026 language

_2026-12-12 (v2.4.0 — per user order: «نضام ايقونات رح نعيده من جذور بي دقه بي هذه Heroicons» + «Question ui… نزيلها من جذور و نعيدها… نفس نضامها من minimax docs ai» + «مشكله recovery… error دائما تضهر لما ارسل اول سؤال… كان تحقق احس مزال في نضام اجينت»)_

**The six orders of this update:**

1. **The icon system is the official Heroicons set — byte-exact, from the roots.**
   `src/components/base/heroIcons.tsx` is a registry of 103 icons whose path data
   is copied literally from the published `heroicons@2.2.0` npm package (Tailwind
   Labs, MIT — the same set shown on shadcn.io/icons/heroicons): the 24/outline
   stroke-1.5 set plus 24/solid for filled accents. No traced, redrawn or
   approximated artwork remains anywhere. `scripts/audit-hero-icons.mjs` verifies
   in CI that every registry entry matches the vendored official package
   pixel-for-pixel (`scripts/heroicons-official.json`), that every legacy
   duotone/lucide alias resolves, and that unknown names fall back to a visible
   icon. `duotoneIcons.tsx` (the hand-drawn set) is deleted; `lucideMood.tsx`,
   `iconMood.tsx`, `icons.tsx`, ProviderCenter and CustomInstructions all render
   official Heroicons with the same call contracts.

2. **Question UI rebuilt from the roots — BoardUI Questionnaire + the documented
   MiniMax ask_user contract.**
   The card in the chat thread now follows the reference design exactly: one
   question per step with the prompt across the top, answers as full-width
   bordered rows led by a number key (single select) or a checkbox (multiple),
   an optional free-text Other row, and a footer with a pill per step next to
   Previous / Next (the last Next sends). Questions slide in the direction of
   travel (RTL-aware) while the card animates to the next step's height
   (ResizeObserver-driven stage). The model-facing prompt now documents the
   steps contract (`steps: [{id, question, select, options, other}]` — the
   documented shape of an agent asking before committing to a plan), legacy
   `questions` cards render as free-text steps, and per-step selections persist.
   Old saved cards keep working.

3. **«Recovering from an error» on the first message — fixed from the roots.**
   Two independent root causes were removed:
   - **The silent agent injection is gone.** `adaptiveChatTools` (default ON)
     ran regex heuristics (`classifyArtifactIntent` / `classifyChatIntent`)
     over every plain chat message and silently injected tool declarations;
     providers that reject tool params answered 400 → a visible
     error_recovery cycle on first messages and on oddly-phrased questions.
     Chat is now pure chat: tools activate only on an explicit request
     (@tools, the tools button, @image, @deepresearch, @3d). The
     `adaptiveChatTools` setting and the intent wiring are deleted from the
     roots; the classifiers themselves remain for other callers.
   - **`reasoning_effort: 'none'` is never sent speculatively.** With Thinking
     off (the default), every first message carried 'none' — a value outside
     every official effort set that many providers reject with 400/422
     («unknown variant `none`»). It is now stripped *before* the first send
     unless there is positive learned evidence it works for that exact
     provider+model, and the positive-learning gate ignores precaution-stripped
     rounds. First-message recovery cycles are gone.

4. **The voice panel speaks the Cloud 2026 design language.**
   The rotating gradient blobs and loud glow are removed. The recorder is now a
   quiet elevated card in the Cloud-page language: a 32px identity disc with the
   official solid Heroicons microphone, a precise status row with a 3px level
   meter, tabular timer, and thin brand waveform bars — all still breathing with
   the real analyser RMS (`--voice-level`), motion-off safe. The composer mic
   button is a quiet brand identity disc instead of the sonar halo system.

5. **Speech settings are one unified system with a live voice preview.**
   «Read replies aloud automatically», «Read-aloud voice» and the voice-input
   language now live in one Speech card (Cloud-page identity disc + hairline
   rows), and the Read-aloud voice row has a real **Preview** button that plays
   a sample through the actual TTS pipeline (browser-voice fallback included).

6. **Crash/quality audit (all pages, live in a real browser).**
   Welcome, all seven settings tabs, Skills and Help load with zero console
   errors; all rendered icon paths verified against the official set; the
   dotted background stays unconditional; Appearance still has no Background /
   Accent options; Memory has no red borders. The welcome card row no longer
   truncates «Research a topic» (cards now take their natural width). 235 unit
   and contract tests pass, typecheck, lint, the new icon audit and the
   production build are green.

## 2.3.0 — Real Streamline Freehand Duotone icons always on, voice system rebuilt, Appearance/Memory root cleanup

_2026-12-12 (v2.3.0 — per user order: «جيبها بي دقه و بي اعلي جوده ممكنه» / «من الجذور»)_

**The five user orders of this update:**

1. **«Beta mood UI» is now the only icon system — always on, no activation.**
   The Stable/Beta toggle, its settings state (`iconMood`), and the
   `data-icon-mood` body attribute are deleted from the roots (legacy
   `chat-demo:icon-mood` keys are purged). Every wrapper
   (`makeMoodIcon` / `makeMoodPropsIcon` / `makeLucideMood`) renders the
   Freehand Duotone icon directly with no state read; the dotted halftone
   welcome layer renders unconditionally.

2. **The icons are the real Streamline Freehand Duotone files.**
   The hand-drawn approximations are replaced with the official SVG paths of
   the set (streamlinehq.com/icons/streamline-freehand-duotone): the main
   ink layer renders in `currentColor` and the duotone accent layer in the
   theme brand color (`--dsw-alias-brand-primary`) — the exact two-tone look
   of the official set, following every light/dark theme. Directional
   variants (chevron left/down) are geometric transforms of the same
   official artwork. `scripts/audit-duotone-icons.mjs` now validates the
   official path data (including its intentional hand-drawn overshoot of the
   24px grid).

3. **Voice capture & dictation rebuilt.**
   - Capture: `AudioWorklet` (with a ScriptProcessor fallback) instead of the
     deprecated `onaudioprocess`; explicit mic constraints
     (`echoCancellation`, `noiseSuppression`, `autoGainControl`); the proven
     VAD trim + DC removal + peak-normalize + WAV pipeline is kept.
   - Dictation: the live browser engine (interim text word-by-word in the
     composer) is now first; if it fails at runtime and the provider has ASR,
     the session falls back to record + transcribe **silently**. Network
     hiccups of the live engine retry before giving up.
   - Recording UI redesigned from the roots: three intertwined gradient
     blobs rotating in opposite directions + a soft glow that breathes with
     the actual voice level — one rAF loop writes the analyser RMS into
     `--voice-level` (no React re-renders), so the background visibly reacts
     to speech. Waveform bars, live text, and the transcribing calm state are
     all driven by the same variable; `body.motion-off` freezes everything.

4. **Appearance page: Background + Accent color deleted from the roots**
   («زيله… زيلهم») — settings state, setters, appliers, body attributes,
   background layers in the app frame, and their CSS blocks are all removed;
   the app keeps a single fixed canvas and the Gemo brand blue. Density and
   the single Reduce Motion switch remain.

5. **Memory page: the manual management block circled in red by the user is
   deleted** (add-memory row, search, filter chips, cards list, clear-all).
   The page keeps the master switch, stats line, and the live activity log —
   memory itself still works from chats automatically.

Plus: the chat mascot's square plate is removed (the circular wizard icon
stands alone, byte-identical image, no effects), and the Providers and
Personality pages get cloud-page-quality detail — per-provider Freehand
identity tiles with a stable hue, host + model-count detail lines, section
icon badges, icon-badged field heads, reply-style option icons, and a check
chip on the active personality card.

All contracts are locked by `tests/update-r3-voice-icons.test.mjs`; the
obsolete v0.7.9/v0.8.x contracts (icon-mood toggle, dotted-layer gate,
line-only icons, mascot plate, fake stroke weights) were updated to the new
root behavior. CI: type + lint + icon audit + 227 tests + build, all green.

## 2.2.0 — Update 2 — Network-Error root fix (rate limit → dead fallback), CI parallel-race root fix, chat table redesign, wizard mascot

_2026-12-12 (same 2.2.0 version, additive update per user order)_

**«Network Error. Please check your network status» while the model works — fixed from the roots.**

The user-reported chain («it works, but it rate-limits and then the problem
changes»): provider answers normally → a 429 arrives → the engine switched the
live turn to the *first* alternative provider that merely "has an API key",
with **zero verification that this browser can reach it at all** → a
CORS-blocked/refused endpoint fails instantly with `TypeError: Failed to
fetch` → the network-retry loop kept hammering the **same dead endpoint**
because `ctx.fallbackContext` was never reverted → the turn ended as a
generic «Network Error. Please check your network status.» while the original
provider was perfectly healthy and only needed a rate-limit wait.

The root fix (R4) — three layers in `services/providers/reachability.ts` +
`stream/index.ts`:

- **Verify before switching**: every fallback candidate must now prove that
  *this browser* can complete a `chat/completions` request to it (a real
  minimal probe, `max_tokens: 1`, cached 10 min; any HTTP status —
  200/401/404/429 — proves reachability, only a fetch rejection disproves
  it). Unreachable candidates are skipped honestly (≤ 3 probes per decision,
  bounded spend); with no reachable alternative the engine **stays on the
  original provider** and waits out the rate limit instead of converting a
  transient 429 into a permanent network error.
- **Escape the dead end**: if a switched-to fallback still fails with a
  network error, its context is now **reverted to the original provider**
  (previously never undone), the failed endpoint is negatively cached, and
  the turn continues on the provider that actually works.
- **Honest final message**: the settled network error now tells the true
  story — either the fallback chain («switched to X after a rate limit, X is
  not reachable from this browser, returned to the original provider») or,
  when the provider itself answered this model earlier (operation-registry
  evidence) and the device is online, the honest hint that a blocked/
  unreadable response (often an edge rate limit) is far more likely than a
  true network outage.
- Bonus root fixes found on the way: candidate `health` was hardcoded
  `'healthy'` (cooldown/health was never consulted — now wired to the
  reachability memory), and the capabilities mapping wrote `toolCalling`
  while the selection contract reads `toolCalls`, so the tool-requirements
  gate **never worked** — fixed.
- 9 new regression tests (`tests/update-r2-network.test.mjs`) including real
  local-server probes (an answering endpoint = reachable, a
  connection-killing endpoint = the old silent death).

**CI green again — the intermittent «# tests 183, # fail 1» race, fixed from
the roots (R3).** `node --test` runs the 16 test files **in parallel**, and
each file re-ran `tsc` into the **shared** `/tmp/gemo-unit` (and
`/tmp/gemo-unit-tests`) directories. One process could import a module the
instant another process's `tsc` truncated it for rewriting — an empty file
is a valid ES module with no exports, hence the CI-only
«does not provide an export named 'classifyRiskMessage'» (stream-lifecycle
crash; locally it passed by timing luck). Both build scripts now compile
into **per-process directories** (`/tmp/gemo-unit-<pid>`) with exit cleanup —
no shared mutable state, no race, and one build per process instead of one
per `buildAndGet()` call.

**Chat markdown tables redesigned (R5).** Tables now render as first-class
cards: rounded 14px bordered wrapper on the elevated theme surface, an
accent-tinted header row that follows the user's Accent color, subtle zebra
striping, clearer row hover, thin contained scrollbar, RTL-safe logical
properties, and empty padding cells collapse instead of stretching the
table — all through theme tokens only (light/dark/accent integrated).

**Center-of-chat mascot (R6).** Replaced with the user's own circular wizard
artwork (`src/assets/brand/gemo-wizard.png`), copied **byte-identical**
(md5 pinned by a contract test) and rendered as-is — no crop, no filter, no
shadow, no animation. Theme integration comes from the themed plate that
carries it (light/dark surfaces). The three v0.8.x mascot contract tests were
updated to guard the new requirement.

## 2.2.0 — Update 1 — Send-system root fix (recovery from first message) + reply styles, auto-compact, model recommendation

_2026-12-12 (same 2.2.0 version, additive update per user order)_

**«Recovering from an error» from the first message although the model works — fixed from the roots.**

Live reproduction against the real Custom Provider (discovery-api) proved the
chain with hard evidence (`scripts/repro-recovery.mjs`):

- With thinking OFF (the default), every request carried
  `reasoning_effort: 'none'` unconditionally, ignoring learned capability.
  Strict-JSON providers reject it: `Sage-S2.1-Flash` with **400** and `intern-s2`
  with **422** («unknown variant `none`, expected one of low/medium/high»),
  `Sage-A1.5-Taiyi` rejects the whole parameter.
- `isEffortRejected` accepted **400 only**, so the 422 case surfaced a raw
  error with no recovery at all; the 400 case recovered but **re-sent `'none'`
  on every following message** — the coarse `markEffortUnsupported` mark was
  never consulted by the thinking-OFF path → the "Recovering from an error"
  row on every message, from the very first one, while the model itself was
  perfectly fine (retry without the param always succeeded).
- The coarse mark also poisoned `getSupportedEfforts` → the DeepThink toggle
  disappeared for models that do support low/medium/high.

The root fix (R1):

- **Value-level effort capability learning** (`capabilities.ts`):
  `markEffortValueSupported/Unsupported` + `isEffortValueSupported` per
  provider+model+value (30-day TTL via the capability cache), separate from
  whole-parameter support; `markEffortParamSupported` **repairs the poisoned
  coarse mark** so the Thinking toggle comes back.
- **Stream-layer capability gate** (`stream/index.ts`): the final request
  (after fallback model override) strips `reasoning_effort` when the parameter
  is known-unsupported, and strips the value `'none'` when that value is
  known-rejected. One learning request per model at most, then zero 400/422 —
  zero recovery rows — from the first message of every session.
- **Positive learning**: a successful round that carried `reasoning_effort`
  marks the parameter (and the value) supported, so providers that do accept
  `'none'` (glm-5.3, Agents-A1, Atria-Dawn, kimi-k3.1-pro — verified live)
  keep the previous behavior.
- **Precise rejection classification** in the recovery path: «unknown variant
  `none`» → value-level mark + param repair; «Unsupported chat parameter» →
  whole-param mark as before. `isEffortRejected`/`isMaxTokensRejected` now
  accept 422 as well as 400.

Honest recovery labels (R2): a live recovery row now says what is actually
happening — «Provider is busy — waiting to retry» for rate-limit backoff and
«Connection lost — reconnecting» for network recovery — instead of the generic
«Recovering from an error» that read like a broken model. Verified by unit
tests over `deriveActivityTimeline`.

New features:

- **Reply styles (#16)**: Balanced / Concise / Detailed / Code-first personal
  preference in Settings → Personality, injected as one crisp directive into
  every request in every mode (`services/chat/replyStyle.ts`); Balanced
  injects nothing. Verified live: a plain question returns a one-line answer
  under Concise.
- **Auto-compact (#17)**: when older rounds no longer fit the context window,
  a real model-generated handover summary (generated once, cached per
  omitted-set key, capped input excerpts + `max_tokens` 700) replaces the old
  lossy first-72-chars digest. Any failure falls back to the local digest —
  compaction is an enhancement, never a new failure point in the send path.
  Toggle `autoCompact` in engine settings (default on).
- **Model recommendation (#29)**: honest, metadata-only suggestions — image
  attachments with a non-vision current model → the vision-capable model;
  estimated prompt+history tokens near the current window → the largest
  declared window that actually fits. No invented quality opinions; unknown
  capabilities never trigger a suggestion. A dismissible chip above the
  composer (debounced 600ms, no per-keystroke work, no subscription to the
  streaming session object).

Fixes from the improvement table:

- **#1 RTL**: remaining physical properties in `AssistantMessage.module.css`
  (`left: -6px`, `margin-left: auto`, physical pill padding/margins) converted
  to logical (`inset-inline-start`, `margin-inline-start`, `padding-inline`) —
  they mirrored wrongly in the Arabic UI.
- **#2 RTL**: inline `code` inside Arabic text is now a direction-isolated LTR
  unit (`unicode-bidi: isolate; direction: ltr`) so snippets like `a.z` no
  longer scramble and punctuation stops jumping around them.
- **#12 Contrast (WCAG AA)**: measured every secondary label pair — the dark
  theme already passes (4.64–12.11:1); the **light** theme failed
  (`label-caption` 2.13:1, `label-tertiary` 3.71:1 on white). Added neutral
  steps 650/675 and re-bound the light aliases: caption 4.98:1, tertiary
  5.38:1, keeping the visual hierarchy secondary(5.80) > tertiary > caption.

Tests: `tests/update-r1-features.test.mjs` (19 tests: R1 capability learning +
poison repair, R2 honest labels, #16 directives, #17 cache/fallback/caps,
#29 recommendation honesty). Full suite: 218 pass, 0 fail; typecheck clean;
oxlint 0 new warnings; production build green. Live verification against the
real provider: intern-s2 thinking-OFF first message → one silent learning
request (single 422, instant resend 200) → subsequent messages zero rejections,
zero recovery rows.

## 2.2.0 — Streaming v2.2 — OpenCode-paced text reveal, rebuilt TextShimmer, RTL and thinking-timeline precision

_2026-12-12_

**Precision audit & refinement of the streaming system (user order: improve, do not rebuild).**
Full audit with evidence and severity: `docs/STREAMING_AUDIT_V2.2.md`.

- **Text generation effect rebuilt from the roots on OpenCode** (user order
  «غيّره بأحدث واحد موجود في OpenCode»): the per-word "birth" animation
  (opacity + `blur(3px)` + rise on every word) is deleted entirely. Streaming
  text now reveals through the paced-text-machine ported from
  `anomalyco/opencode` (`services/chat/pacedText.ts` + `usePacedText`):
  deltas ≤ 512 chars render in the same frame (no typewriter, no artificial
  delay), larger backlogs (tool continuation, refresh resume, bursts) reveal in
  word-snapped 24ms slices so parse/layout cost never lands in one spike.
  Word spans are gone → identical layout while streaming and after completion,
  and Arabic punctuation no longer flips sides (per-word bidi isolation bug).
- **TextShimmer rebuilt on OpenCode's latest `typography/text-shimmer`**: a
  per-char two-layer sweep (45ms char stagger, 1200ms cycle, 220ms settle
  cross-fade, compositor transforms only, mask window). Arabic/RTL labels
  render as a single sweep unit so letter joining is preserved. Settled labels
  stop all animation (zero ongoing cost).
- **Composer "Generating response…" duplication removed from the roots** (user
  order: it appeared twice). The live status has one source now — the reply
  area (timeline header / thinking row); the composer keeps only the stop
  button.
- **Thinking timeline fixes**: per-row stagger replay on every open removed
  (rows no longer re-animate as if re-running); the live header stays mounted
  across the Working→Worked transition and settles with the 220ms cross-fade;
  **a cancelled reply cut before its first timestamped step no longer shows a
  false "Completed" header** — it shows "Cancelled" (acceptance criterion:
  never show completion for an interrupted reply).
- **RTL**: user message bubbles are `dir="auto"` (Arabic user messages were
  laid out LTR); assistant text keeps `dir="auto"` with plain text nodes.
- **Blur reduced across the motion system**: word blur deleted; `motion-pop`
  and Modal entrances are opacity+transform only; artifacts reveals halved;
  image reveal 6px→3px. Visual identity (colors, type, layout) unchanged.
- **Dead/conflicting systems removed** (verified no static or dynamic imports):
  `useSmoothStream` (no-op vestige), `useThrottleMarkdownRender` (replaced by
  the paced machine), `ui/loader.tsx` + `Loader.module.css` (unused), and the
  zero-usage `.text-shine` / `.text-sweep` classes in `motion.css`.
- **Tests**: 199 unit tests (8 new for the paced machine + header outcome,
  existing suites updated to the v2.2 contracts). Live streaming audit through
  the app's real pipeline against a real custom provider: **13/13 passed**
  (`scripts/live-stream-audit.mjs` — long Arabic, long Markdown, chunk
  cadence, first-token, thinking→writing order, live tool-call aggregation,
  mid-stream abort, dead-provider classification, natural completion, 3
  consecutive replies; ~13k tokens of the 1M budget). Browser-verified: no
  duplicated status, clean cancellation, 9.5k-char Arabic reply streamed
  without errors. UI perf on a deterministic 4k-char stream: long tasks
  1 (107ms) → **0**, frame drops 0 → 0, identical final content.

_2026-12-11_

## 2.1.0 — Root-cause fixes: tool lifecycle, streaming termination, resume policy

_2026-12-11_

**The eight confirmed defects, fixed at the engine/protocol layer (no cosmetic UI patches).**
Full root-cause analysis, per-file change log and the 36-test regression matrix:
`docs/STREAM_TOOL_LIFECYCLE_FIX.md`.

- **T1 tool card appears only after execution** — `executeToolCall` created the
  `agent_step` block *after* `await runToolCallCycle`. The card, the
  `tool_execution` stage, its heartbeat, the image placeholder and the engine
  phase are now created **before** `tool.execute`; every terminal path
  (success / input-rejected / user-declined / crash / timeout / abort) settles
  the *same* card by its stable id (`tools/core/stepLifecycle.ts`).
- **T2 misleading status title** — the chat-input live row said "Generating
  response…" while a tool was actually running. It now derives from the real
  engine phase: the running tool's own label (Searching / Creating image / …),
  "Awaiting your approval" during permission waits, "Planning" while planning.
- **T4 no live image placeholder** — the placeholder code existed but ran after
  the tool finished (dead code for UX). It now renders before generation
  starts, is replaced in place on success, and turns into a retryable failed
  card on error.
- **S1 watchdog kills long tools (90s vs 135s fence)** — two root causes: the
  `tool_execution` stage was suppressed by `stageGate` (so its heartbeat never
  ran at all), and the watchdog knew nothing about running tools. The stage is
  emitted again (still hidden from display), the heartbeat now actually beats
  (liveness only — real seconds, no fake progress), and `activeToolRuns`
  shields any tool inside its own fence; the independent executor fence
  (`timeoutMs × 1.5`) is the only entity that ends a tool as `timed_out`.
- **S2 premature "done" at max_tokens** — the reply was settled `done` with
  the completion sound, then auto-resumed 350ms later. Continuation rounds now
  keep the reply in an internal `continuing` state (status streaming, no sound,
  no notification, controller stays registered); the decision lives in the
  pure `shouldAutoContinue` (round budget, no continuation after abort/resume);
  when continuation is impossible the reply is explicitly marked truncated.
- **C1 pre-tool text vanished from the answer** — `buildReplyView` moved
  pre-tool text into the timeline and built the answer only from trailing
  text. The answer now joins **all** assistant text (before / between / after
  tools) in chronological order; the timeline keeps tool details only.
- **S6 truncated reply shown as complete** — `stop_reason: stopReason ??
  'end_turn'` turned EOF-without-`finish_reason` into a natural end. New pure
  policy module `api/streamTermination.ts`: `stop` → turn completed;
  `tool_calls` → tool round (tools execute, turn continues); `length` →
  truncated (continuation policy); `content_filter` → its own semantics (no
  longer folded into refusal); EOF without `[DONE]` and without
  `finish_reason` → `interrupted` (retryable error, partial text preserved,
  tool calls with possibly-truncated JSON never execute). The SSE decoder now
  applies the spec's "dispatch one final time" rule at EOF while dropping
  mid-line fragments. A follow-up engine path that turned an interrupted
  stream into `done` was fixed.
- **C2 opaque auto-resume after refresh** — auto-resume is now an explicit
  policy: active session only, once per session per page life, only for the
  last reply actually cut off by the reload (or a network error with a saved
  checkpoint), never re-executing successful tools (checkpoint trail carries
  their results), never duplicating text (same message id for continuation),
  with a persistent, honest status chip ("Interrupted — awaiting resume" /
  "Resuming after interruption…").

**Validation.** typecheck ✅, oxlint ✅ (0 new warnings vs HEAD), icons ✅,
**190/190 unit** (incl. 36 new regression tests covering the 24-item plan),
3/3 e2e, production build ✅. Live CoArena smoke T1–T6 ✅ ($0.0014) and a new
`scripts/stream-live-check.mjs` that runs the app's own SSE parser against the
real provider (natural completion → `end_turn`; forced max_tokens → detected
truncation, never a fake completion).

## 1.0.1 — CI root fix + Coarena integration + live tool-cycle validation

_2026-12-11_

**Why v1.0.0 failed CI (root cause).** The bare `core` pattern in `.gitignore`
(there for Linux core dumps) matched *any* directory named `core` at any depth —
so the entire `src/services/tools/core/` module of v1.0.0 (registry, executor,
imagePipeline, result, security, prompt, stepFactory, types, validation —
1077 lines) was **never committed**. CI checked out a tree without them and
`tsc` failed with TS2307 (cannot find module `tools/core/registry.js`, …) plus
cascading TS7006 implicit-any errors. Fix: root-anchor the pattern to `/core`.
All five CI gates now pass on a fresh clone (typecheck, lint, 154 unit +
security tests, 3 e2e pipeline tests, production build).

**Live tool-cycle validation on a real OpenAI-compatible provider.** New
`scripts/coarena-smoke.mjs` (`npm run test:live`, key via `COARENA_API_KEY` env
only — never committed) drives Gemo's exact wire format against Coarena's
`deepseek-v4-1-flash-1017`. Six gates, all green, total spend **$0.0015**:

- T1 plain chat (no phantom tool calls);
- T2 well-formed `tool_calls` (unique id, correct name, valid JSON arguments,
  `finish_reason: tool_calls`);
- T3 the full multi-round loop — tool results returned as `role:'tool'` paired
  by `tool_call_id`, model's final answer cites the searched fact;
- T4 two parallel tool calls in one response (unique ids, per-call queries);
- T5 streaming — SSE deltas reassembled into the same tool_calls;
- T6 two tool results in one follow-up, both consumed by `tool_call_id`.

Two wire-format facts learned and encoded in the test (and verified already
handled by Gemo's own client): every `tool_call` must be paired with a tool
result message (one unpaired call → HTTP 400), and `reasoning_content` deltas
(deepseek) are already rendered by Gemo's stream parser as thinking.

**New integration — Coarena aggregator** in the provider catalog
(`src/services/providers/catalog.ts`): 13 curated models (DeepSeek V4.1 Flash,
GPT-6.2, Gemini 4, Grok 4.7, Kimi K3.1, Mistral Large 3, MiMo, Nova…), base
URL and key page verified live against `GET /models` — every listed model
advertises `tools` + `parallel_tool_calls`.

**New quality gate** — `tests/catalog.test.mjs` (3 tests, in `test:unit`):
provider-catalog contract (unique ids, absolute base URLs per category,
complete entry shape) plus a Coarena liveness contract, so catalog regressions
fail fast. Unit count: 151 → **154**.

---

## v1.0.0 — Gemo Tools v1.0: rebuild inspired by the documented MiniMax AI tool architecture

**Tools system rebuilt from scratch** (same MiniMax chat provider and API client — no second connection):

- **One central registry** (`tools/core/registry.ts`): the single source of truth for definitions, JSON Schemas, executors, availability, supported sources and result contracts. Everything declared to the model is generated from it — a tool without a real executor or availability is never declared.
- **Unified tool set** — Web: `web_search`, `web_open`, `web_download`, `http_request`. Images: `image_generate`, `image_edit`, `image_analyze`, `image_upscale`, `image_variation`, `image_export`. Memory: `memory_save`, `memory_search`. Skills/context kept: `skill_save`, `skill_list`, `compact_context` (real app features).
- **Unified connected-service verbs with a `source` parameter**: `search`, `read`, `list`, `create`, `update`, `delete`, `upload`, `send_message` — with real adapters for Gmail, Google Drive, GitHub, Notion, OneDrive and Slack; the `source` enum is generated per request from the actually-connected accounts.
- **Unified execution cycle** (`tools/core/executor.ts`): parse → schema-validate → resolve → availability → per-tool usage caps → user confirmation only for sensitive external actions → timeout fence with real cancellation → unified result paired to its `tool_call_id`.
- **Parallel tool execution**: independent readonly calls run concurrently (max 4 lanes) — the MiniMax documented multi-invoke pattern; sensitive external actions stay ordered.
- **One image pipeline** (`tools/core/imagePipeline.ts`): generation runs directly on request through a single path (tool, direct composer request, and regeneration all share it).
- **Security simplified**: the general agent approval system (readonly/standard/full modes + per-tool ask policies) is removed; kept: schema validation, connection gating, SSRF guard, secret scrubbing, timeouts, usage caps and real cancellation.
- **Removed**: MCP integration, per-provider plugin tools, progressive tool discovery + meta tools, the text tool-call fallback protocol, the old registries/routers/validators, duplicate image paths and unused scripts/tests.
- Prompt modules rebuilt to match the actually-registered tools (multi-call guidance, source selection, no-success-before-result rule).
- Tests: v2 registry/validation/security/executor/parallel/pairing/cancellation/service adapters (unit + integration + e2e), 151 passing; typecheck, lint and production build clean.

Full architecture note: `docs/TOOLS_REBUILD.md`.

---

## 0.9.0 — Modular prompt system, context planning, response shape

_2026-12-11_

### نظام التعليمات
- **عشر وحدات مستقلة** في `src/services/policy/prompt/modules.ts`:
  CORE_IDENTITY، OPERATING_RULES، INTENT_UNDERSTANDING، RESPONSE_POLICY،
  LANGUAGE_POLICY، TOOL_POLICY، MODEL_CAPABILITIES، CONTEXT_POLICY،
  SAFETY_POLICY، OUTPUT_FORMAT. كل قاعدة مكتوبة مرة واحدة في مكانها.
- **إزالة التكرار والتعارض**: قواعد اللغة والتسليم والبطاقات كانت مكرّرة في
  ثلاث نسخ من البرومبت؛ صارت وحدة واحدة لكل مسؤولية، وصار "اسأل سؤالاً"
  محكوماً بقاعدة واحدة (بطاقة `gemo-interactive`).
- **ميزانية قابلة للتعديل**: 4000 توكن افتراضياً (`getPromptBudgetTokens` /
  `setPromptBudgetTokens`)، والوحدات الأساسية لا تُحذف أبداً؛ الوحدات
  الاختيارية تُسقط من الأقل قيمة وتُدرج في تقرير `getPromptReport()`.
- **مؤسس الشركة**: Gemo من تأسيس M.r K، مالك Imantic Research ومطوّره الحالي.
  يُذكر فقط عند السؤال عن المؤسس أو المالك أو المطوّر.
- **ربط بالتنفيذ لا نصوص فقط**: قدرات النموذج (نافذة السياق، حد المخرجات،
  دعم الصور) تأتي من بيانات المزوّد المتحقق منها، وحزمة الأدوات من الأدوات
  المعلنة فعلاً في الجولة.

### إدارة السياق
- **دور كبير لا يُسقط كاملاً**: الدور الأخير الأكبر من الميزانية يُرسل بذيل
  مقصوص مع علامة واضحة بدل إسقاطه، فلا تنشأ فجوة بين التاريخ القديم والسؤال
  الحالي. المنطق انتقل إلى `src/services/chat/contextPlan.ts` (نقي وقابل للاختبار).
- **تقدير التوكنات**: أُضيفت أسعار غلاف الرسائل والصور لكل دور، وصار فحص
  الميزانية يُقرأ من خطة واحدة يستخدمها الاختيار والإرسال معاً.

### تصنيف نوع الإجابة
- `detectResponseShape` يقرأ الطلب لا الطول: كلمات تقنية عربية
  (صلح، كود، خطأ، سكربت) تُنتج إجابة تقنية، وأسئلة الشرح تُنتج تفصيلية،
  والتحيات تبقى قصيرة. انتقل إلى `prompt/responseShape.ts` كدالة نقية.

### الإصدارات
- `scripts/bump.mjs` يحدّث الآن سطر الإصدار في README و`DesignHarness.tsx`
  مع `package.json` و`package-lock.json` و`CHANGELOG` والوسم، فلا يبقى رقم قديم.
- README كان يعلن 0.7.4 بينما الحزمة 0.8.2 — صار يطابق الحزمة تلقائياً.

## 0.8.2 — تميمة واحدة بقبعة الساحر في لوحة ثيم، Providers أهدأ وأقصر، أيقونات Beta بوزن ومقاس موحّدين

_2026-12-11_

### التميمة
- **صورة واحدة فقط**: نسخة النهار/الليل أُزيلت؛ قبعة الساحر الزرقاء بالنجوم
  والهلال تظهر دائماً — «زيل كل صوره و خلي هذه فقط».
- **بلا قصّ دائري**: الرسم داخل لوحة مربعة مستديرة (112px، و88px على الهاتف)
  بلون سطح الثيم، فتبقى خلفيتها محفوظة وتتكامل مع الفاتح والداكن.
- **بلا تأثير**: لا ظل، لا توهج، لا فلتر، لا حركة على التميمة، ولا تبديل
  عند الضغط. الوجه يتبع لون النص في الثيمين.

### Providers
- **أهدأ وأدق**: رأس مسطّح بلا تدرّج أو ظل، أيقونة بمسحة علامة فقط، صفوف
  بارتفاع أقل، وحدود بلا قفز عند المرور.
- **أقل كلام**: سطر فرعي من ثلاث كلمات، وملاحظة خصوصية من ثلاث كلمات،
  وتلميحات أقصر في النافذة، وشارة واحدة للمزوّد بدل شارتين.

### أيقونات Beta mood
- **وزن ومقاس واحد**: أُزيل التكبير البصري ×1.15 الذي كان يزيح الأيقونة
  داخل مربعها، وأصبح وزن الخط ثابتاً في كل الأيقونات مهما مرّر النداء من
  `strokeWidth`، فلا تتباين الأوزان بين الصفحات والأزرار والنوافذ.

## 0.8.1 — أيقونات بلا خلفية، النقاط محصورة، صندوق كود بمقاس ثابت، عرض كامل بلا نافذة منبثقة

_2026-12-11_

### الأيقونات
- **إزالة الخلفية من أيقونات Beta mood**: طبقة التعبئة (fill بشفافية 22%)
  داخل كل أيقونة كانت تُقرأ كخلفية. أُزيلت من الجذور في `DuotoneIcon`:
  الأيقونات الآن خطوط حرة فقط بنفس الرسم، فحجمها ووزنها متساوٍ في الشات
  والسايدبار وكل الصفحات.

### خلفية الشات المنقطة
- **النقاط ما عادت تخرج إلى السايدبار**: الطبقة كانت بعرض الشاشة كاملاً
  وموسّطة بـ`translateX(-50%)`، فتتسرّب فوق عمود الشات والتمرير. الآن
  عرضها `100%` من عمود الشات وحده، وحاوية الشات تقصّ أي فائض
  (`overflow: hidden`) — لا تسرّب ولا تمرير أفقي.

### تميمة Gemo
- **إعادة رسم الوجه**: رأس بيضاوي عريض مفتوح من أسفل اليسار، عينان
  قصيرتان سميكتان، وفم بشكل حلقة بذيل نازل — مطابق للصورتين الأصليتين.
  القبعة أكبر وتجلس فوق الرأس لا داخله، ونجومها وهلالها في مكانهما.
  الرسم شفاف تماماً (بلا خلفية) وبلا أي تأثير.
- **العلامة الصغيرة تحت التحية أُزيلت**: كانت تبدو بقعة غريبة تحت الاسم؛
  بقيت التحية وحدها.

### صندوق الكود
- **حجم ثابت كالمعاينة**: جسم الصندوق صار بارتفاع 380px (320px على الهاتف)
  — نفس ارتفاع المعاينة بالضبط. الصندوق لا يغيّر مقاسه مهما طال الكود أو
  تسارع البث، والكود الأطول يمرّر داخلياً.
- **إزالة حركة التمطّط**: حركة الظهور صارت تعتيماً خالصاً بلا `translateY`
  ولا تحجيم — لا اهتزاز ولا تمدّد أثناء البث.

### العرض الكامل
- **نافذة كاملة لا منبثقة**: زر التكبير يفتح الصندوق على الشاشة كلها —
  بلا طبقة معتمة حول نافذة صغيرة، بلا حواف مستديرة وبلا سطح 86vh. الرأس
  ثابت أعلى الشاشة (تبويبات في الوسط وأزرار يميناً) والجسم يأخذ الباقي،
  والمعاينة تملأ الارتفاع كاملاً.

### الفحوصات
- اختبارات عقدية جديدة: `tests/round12.test.mjs` (5 اختبارات) — لا خلفية
  مملوءة في الأيقونات، لا عرض شاشة كامل للنقاط، حجم ثابت لصندوق الكود،
  عرض كامل حقيقي، وتميمة شفافة بلا علامة تحت التحية.

## 0.8.0 — خلفية منقطة في Beta mood، تميمة نهار/ليل، مصدر واحد للمدة، وأنيميشن صندوق الكود

### شاشة الترحيب
- **خلفية منقطة (Halftone)** من كود التصميم الذي أرسله المستخدم، محوّلة إلى
  مكوّن React + CSS Module (`DottedBackground`): نقاط 1.5px كل 12px، ارتفاع
  450px مرفوع 80px وموسّط، وتلاشٍ تدريجي نحو الأسفل عبر `mask-image`.
  **تعمل فقط في وضع Beta mood UI** — في الوضع المستقر لا تُرسم إطلاقاً.
  لون النقاط من رمز الثيم `--dsw-alias-label-primary` بشفافية، فتظهر رمادية
  باهتة على الداكن وهادئة على الفاتح: متكاملة مع كل الثيمات لا لون ثابت.
- **تميمة Gemo** صارت رسماً خطياً واحداً بلغة المشروع (SVG) بنسختين فقط:
  النهار بلا قبعة، والليل (18:00–06:00) بقبعة ساحر بنجوم وهلال. حُذفت كل
  التأثيرات: الطفو، الوميض، التوهج، الظل، والتبديل عند الضغط — الرسم ثابت
  ولونه من الثيم.
- **التحية** أكبر وأهدأ (30px/600، تتبّع أضيق) مع علامة وجه صغيرة مرسومة
  تحت الاسم، ومقاسات الهاتف مضبوطة معها.

### الخط الزمني
- **مصدر واحد لمدة التفكير**: `thinkingSpanMs` في `activity.ts` يحسب من أول
  بداية إلى آخر نهاية (أو الآن أثناء البث). صف التفكير ورأس الجدول يقرآن
  الرقم نفسه، فلا يختلفان. `formatDuration` في `shared.tsx` صار يمرّر إلى
  `formatDurationMs` بدل نسخة ثانية من الحساب.
- **أسماء المخرجات موحّدة**: `executionOutputs` في `view.ts` يعيد
  `output` / `errorOutput`، والواجهة تقرأ الاسمين فقط، والتسميات صارت
  «Output:» و«Error:» بدل stdout/stderr.

### صندوق الكود
- **أنيميشن ظهور** مرة واحدة عند ولادة الصندوق أثناء البث: تعتيم + صعود
  4px في 0.22s. الصندوق يبقى مركّباً بمفتاح ثابت، فلا تتكرر الحركة مع كل
  حرف ولا يهتز الكود. يوقفه `body.motion-off` وحده.
- **اختبار انحدار** في `tests/round11.test.mjs` يثبّت: مفتاحاً ثابتاً لكل
  كتلة، `memo` على `CodeBlock`، تمرير `loading`، ووجود الأنيميشن ومفتاح
  الإيقاف.

### أدوات
- **`scripts/bump.mjs`** (`npm run bump`): يحدّث `package.json` و
  `package-lock.json` و`CHANGELOG.md` وينشئ وسم git في خطوة واحدة.
- لا `console.log` في الخدمات (الفحص آلي في الاختبار).

### الفحوصات
- `npm run type` = 0 — `npm run lint` = 0 أخطاء — `npm run audit:icons` = PASS —
  `npm run test:unit` = نجاح — `npm run build` نجح.

## 0.7.9 — أيقونات Freehand Duotone مدقّقة، زر واحد، نص أسرع، وطيّ Notion

### أيقونات Beta mood UI
- **تدقيق كامل من الجذور**: `scripts/audit-duotone-icons.mjs` يقرأ سجل
  `DUOTONE_REGISTRY` ويفكّ أوامر SVG (المطلقة والنسبية) ويحسب الصندوق
  المحيط لكل مسار. النتيجة: **102 أيقونة، 302 مسار خط، 93 مسار تعبئة، 0
  مشكلة** — لا مسار فارغ، لا أمر فاسد، لا رسم يخرج من مربع 24.
- **79 غلاف lucide** مرتبط بالسجل، وكل الأسماء موجودة (0 ناقص). كان الاسم
  الناقص يُرجع `null` (فجوة صامتة في الواجهة)؛ الآن يسقط إلى دائرة مرئية.
- الفحص أُضيف إلى `npm run audit:icons` وداخل `npm run ci` فيمنع أي أيقونة
  مخربة من الدخول مستقبلاً.
- **ملاحظة صريحة**: مجموعة Streamline Freehand Duotone على موقع streamlinehq
  منتج مرخّص (تنزيله لا يتم من هذا المستودع). الأيقونات هنا مرسومة داخل
  المشروع بنفس الطراز (خط مستدير + طبقة ثنائية 22%)، والتدقيق يغطي جودتها
  الهندسية، لا يطابق ملفات الموقع حرفياً.

### زر Icon mood
- صار **زراً واحداً** (`role="switch"`) في General: ضغطة واحدة تبدّل كل أيقونات
  التطبيق إلى Freehand Duotone أو تعيدها، مع معاينة الرسم على الزر نفسه
  ونص On/Off ومقبض متحرك. التبديل فوري (متجر الإعدادات) في كل الصفحات.

### Text generation effect
- **أسرع**: مدة الكلمة 0.4s → 0.28s (الرسم نفسه: ضبابية 3px وصعود 3px).
- **بلا مؤقّت**: `useSmoothStream` كان يؤخر النص بمؤقّت 33ms ودُفعات حروف.
  أُزيل من الجذور — النص يتبع مخرجات النموذج في نفس الإطار، وحركة الكلمات
  تبقى كما هي، فلا تتكسر مع الشبكة البطيئة.

### الخط الزمني (Activity timeline)
- **طيّ بأسلوب Notion**: القائمة تبقى مركّبة، والارتفاع ينساب عبر
  `grid-template-rows: 0fr → 1fr` (0.26s) بلا قفزة، والصفوف تهبط 5px بتتابع
  خفيف عند كل فتح. كانت الحركة تلاشياً 3px صاعداً فقط.
- حُذف آخر أثر للعقد الميت `body.motion-reduced` من CSS الخط الزمني.

### الفحوصات
- `npm run audit:icons` = PASS (102/102) — `npm run type` = 0 —
  `npm run lint` = 0 أخطاء — `npm run test:unit` = 121 نجاح / 0 فشل —
  `npm run build` نجح.

## 0.7.8 — عقد حركة واحد: حذف قفل نظام التشغيل من الجذور

### السبب الجذري (لماذا بدت الحركات غير مطبقة)
- كان في المشروع **عقدان متعارضان** للحركة: عقد `body.motion-off` الجديد في
  `motion.css`، وعقد قديم باقٍ في **26 كتلة** `@media (prefers-reduced-motion:
  reduce)` داخل ملفات المكوّنات. الكتل القديمة توقف الحركة بنفسها.
- النتيجة على أي جهاز فيه «تقليل الحركة» مفعّل (هاتف أندرويد/Galaxy، آيفون
  Reduce Motion، ويندوز «إظهار الحركات»، macOS تقليل الحركة): تموت كل الحركات —
  ولادة الكلمات، TextShimmer في «Generating response…»، حركات الخط الزمني،
  دخول الرسائل، الخلفية — **بينما الزر في الإعدادات مطفأ**. حالة متناقضة.
- التحقق: بمحاكاة `prefers-reduced-motion: reduce` في متصفح حقيقي بقي
  **1** animation فقط في الصفحة (كان 20).

### الإصلاح من الجذور
- حُذفت كل كتل `@media (prefers-reduced-motion: reduce)` من 23 ملف CSS.
  المفتاح الوحيد الآن هو `Reduce Motion` في الإعدادات → `body.motion-off`.
- `isMotionOff()` لم يعد يقرأ `matchMedia`؛ يقرأ المفتاح فقط.
- `ReadingBars` (أشرطة قراءة النص) يتبع `body.motion-off` لا استعلام النظام.
- حُذف العقد الميت `body.motion-reduced` من `motion.css` (لم يكن يُضاف أبداً)،
  فبقي عقد واحد فقط: `body.motion-off`.
- اختبار v0.7.8 يمنع رجوع القفل: لا كتلة media في أي ملف، ولا `matchMedia`
  في مسار الحركة.

## 0.7.7 — زر Reduce Motion + صندوق كود كالمرجع + نمو صندوق الإدخال

### Reduce Motion — زر واحد لكل الحركات
- مفتاح جديد في Appearance: `Reduce Motion` يضبط `body.motion-off`، فتنطفئ
  كل الحركات في كل الأجهزة عبر القاعدة الشاملة في `motion.css` (لا قفل مخفي
  لمود الأيقونات ولا للهاتف).
- `isMotionOff()` يقرأ المفتاح أو `prefers-reduced-motion`.
- TextShimmer وTextGenerateEffect يبقيان مقروءين عند الإطفاء (نص ثابت).

### صندوق الإدخال ينمو مع الكتابة
- السبب: `textarea` كان `position:absolute; height:100%` داخل حاوية يقيسها
  طبقة mirror بسقف ثابت، فبقي الصندوق بمقاس واحد لا ينمو.
- الآن `textarea` في التدفّق، ويقاس ارتفاعه من `scrollHeight` حتى 168px ثم
  يمرّر داخلياً؛ الـ mirror طبقة خلفية مطلقة للحركة اللونية.

### صندوق الكود كالمرجع
- حُذف اسم الملف من الرأس: التبويبات (Code|Preview) يساراً والأزرار يميناً،
  ولسان «Code» ثابت للكتل بلا معاينة.

### التفكير والخط الزمني ونموذج الاختيار
- صندوق التفكير بخط واحد ثابت (14px/1.6) — Markdown يرثه بدل 16px،
  وهوامش الفقرات مضبوطة بلا فراغات ملوثة.
- الخط الزمني: ظهور هادئ للقائمة وصفوفها عند الفتح والتحديث (transform/opacity).
- قائمة النموذج: بلا إطار عند الفتح أو على الصف المختار، بلون خلفية هادئ،
  وشرائح Effort بمقاس أدق.

## 0.7.6 — إصلاح حركة النص من الجذور (أمر 2026-12-10)

### why Text Shimmer / Text Generate Effect لم يعملوا — من الجذور
- **السبب الحقيقي**: v0.7.5 ربط كل حركات النص بمفتاح Beta mood UI
  (`body[data-icon-mood='beta']`). هذا المفتاح لا يُفعّل على أي جهاز
  بالإعداد الافتراضي (الأيقونات المستقرة)، لذلك ظهر Text Shimmer كنص ثابت
  وظهرت الكلمات فوراً بلا حركة — المكوّنان سليمان، والقفل هو ما كان يخنقهما.
- **الإصلاح**: القفل أُزيل من الجذور في `TextShimmer.module.css`،
  و`text-generate-effect.module.css`، و`useSmoothStream.ts`،
  و`appearance.ts` (`isMotionOff`)، و`ReadingBars.tsx`. الحركة تعمل دائماً
  والقفل الوحيد الباقي هو `prefers-reduced-motion` (إتاحة) — لا تعليم
  بمود الأيقونات في أي نمط حركة نص.

### الظل الأسود الضبابي تحت آخر سطر في صندوق التفكير — حُذف
- كان `ds-streaming-tail` يضع طبقة `::before` بـ `backdrop-filter: blur(2.6px)`
  وmask متدرّج على آخر عنصر في كل رسالة/تفكير، فتُقرأ ظلاً أسود متلاشياً
  تحت الجملة الأخيرة.
- حُذف البند كاملاً من `markdown.css` ومن استعمالاته في `ReasoningContent`
  و`NarrationRow`. لا mask ولا backdrop-filter على نص الشات أو التفكير.
- `ds-block-in` (انزياح الفقرة كاملة) أُزيل أيضاً: الحركة الوحيدة الآن هي
  ولادة الكلمة — Text Generate Effect وحده على كل كلام الشات والتفكير
  (0.4s، ضبابية 3px، صعود 3px، تتابع 0 أثناء البث).

### صندوق الإدخال
- شريط حالة حي داخل الصندوق أثناء التوليد بالنص المتلألئ نفسه (`liveRow`).

### فحوصات
- `npm run type` و`npm run lint` (0 أخطاء) و`npm run test:unit` (118 اختباراً) و`npm run build` — كلها خضراء.

## 0.7.5 — قفل الحركة من الجذور + جودة صندوق الكود (أوامر 2026-12-10)

### الحركة مقفلة من الجذور ومرتبطة بـ Beta mood UI فقط
- مفتاح Motion القديم حُذف من الجذور: الحقل والتخزين وsetMotion وقسم المظهر
  — لا قفل مستقل بعد اليوم (والقديم المحفوظ يُنظّف من التخزين عند الإقلاع).
- كل حركات النص مقفلة على كل الأجهزة افتراضياً، وتُفتح فقط عند تفعيل
  Beta mood UI: `body[data-icon-mood="beta"]` تضبطها appearance.ts من
  iconMood — TextShimmer (وميض ShiningText بألوان رموز الثيم)، ولادة
  الكلمات TextGenerateEffect (0.4s / تتابع 0.04s / ضبابية 3px / صعود 3px)،
  وولادة الكتل أثناء البث، وذيل البث المتلاشي، وتمهيد البث، وأشرطة القراءة.
- الربط بالثيمات موحّد: كل ألوان الحركات من رموز الثيم نفسه (secondary →
  primary) فتعمل مع فاتح/داكن/ناعم بلا ألوان ثابتة.

### صندوق الكود — إصلاح الجودة من الجذور (الصورة 1 + المرجع)
- البطاقة الرمادية الداخلية والفراغ العملاق يمين الكود حُذفا من الجذر:
  `data-slot="code-block"` على الجذر يحمي الكود من أنماط code الخطية
  (inline-flex بحجم المحتوى + خلفية رمادية) — الكود الآن يخرج مرتباً
  بعرض الصندوق كاملاً كالمرجع تماماً.
- شفافية ذيل البث (mask + ضبابية backdrop) لم تعد تلمس صناديق الكود
  نهائياً — على أي مود وعلى أي جهاز: لا تلاشٍ ولا ضبابية فوق الكود.
- الرأس مسطح كالمرجع (بلا خط فاصل)، والتبويب النشط حبة نظيفة بلا حد
  داخلي، وحشو الكود 16/20 بارتفاع سطر 1.7 مريح، وتمرير لمسي ناعم.
- ملء الشاشة يتحسم على المحتوى (height: auto) حتى سقف 86vh — كود قصير =
  صندوق مرتب صغير، وكود طويل = تمرير داخلي — لا تمطّط فارغاً.

# 0.7.4 — ShiningText/TextGenerateEffect من الجذور متكاملة مع الثيمات، صندوق كود جديد بتبويبات Code|Preview، ولوحة «/» للمهارات

**التاريخ:** 2026-12-10

كل بنود هذه الجولة أوامر مباشرة من المستخدم («بي دقه و جوده و علي اخر نسخه»)، منفذة من الجذور:

## Text Shimmer — إعادة بناء من الجذور (ShiningText) متكاملة مع الثيمات
- **سبب الجذر**: نسخة prompt-kit الأخيرة كانت تعتمد `--muted-foreground`/`--foreground` من غلاف tailwind — وهي منكسرة مع ثيمات التطبيق، فبدا الوميض ميتاً. النسخة الجديدة تقرأ رموز الثيم مباشرة: الخافت `--dsw-alias-label-secondary` واللامع `--dsw-alias-label-primary` — فتتكامل تلقائياً مع كل ثيم (فاتح/داكن/ملوّن).
- **حرفية ShiningText**: تدرّج `110deg` بتوقفات 35%/50%/75%/100%، خلفية `200%×100%` مقصوصة على الحروف، ومسحة `background-position: 200% 0 → -200% 0` خطية تامة بمدة 2s (نفس transition الكود المرفق من المستخدم) — **مع التكرار اللانهائي للخلفية** (لا no-repeat: هو ما يبقي النص مغطى بينما تمرّ المسحة).
- تحليل البكسل على لقطات فاتحة وداكنة أثبت المسحة: منطقة primary أدكن تمرّ في الفاتح، وأفتح تمرّ في الداكن. احترام `prefers-reduced-motion` و`motion-off/reduced` بلون ثانوي ثابت.

## Text Generate Effect — مكوّن جديد من الجذور بالمعايير المضبوطة
- `src/components/ui/text-generate-effect.tsx`: نص يظهر كلمةً كلمة — شفافية 0→1، ضبابية **3px**→0، صعود **3px**→0، مدة **0.4s**، تتابع **0.04s** بين الكلمات (سرعة كتابة النماذج اللغوية). واجهة الديمو نفسها (`as`/className) بـ CSS خالص بلا framer-motion، ألوان وراثية من الثيم.
- **تطبيق البث الحي**: `TextContent` في عارض Markdown يغلّف كل كلمة بوسم مستقل بصنف الحركة نفسه أثناء البث فقط (تتابع 0) — الكلمة الجديدة تنبثق لحظة وصولها بلا إعادة تشغيل ما ظهر، وبعد البث يرجع العرض السطري الكامل. `ds-block-in` أعيدت معاييره لنفس العائلة (0.4s، صعود 3px) والضبابية انتقلت لمستوى الكلمة.

## صندوق الكود ومعاينته — تصميم من الجذور كما في الصورة
- **بنية موحّدة**: رأس فيه أيقونة ملف + اسم الملف يساراً، ثم **تبويبات Code | Preview** (متحكم مقسّم)، ويمين الرأس زرّا **النسخ** و**ملء الشاشة** — لا ظلال ولا زخارف إضافية.
- **المعاينة القديمة أُزيلت من الجذور**: زر التشغيل وفتح لوحة artifacts وopenLiveArtifact/settleLiveArtifact حُذفت من صندوق الكود، وحُذف الملف الميت `ui/code-block.tsx` كاملاً.
- **المعاينة الجديدة داخلية**: تبويب Preview يعرض HTML في إطار `sandbox` (سكربتات بلا أصل) أو SVG كصورة بيانات أو Markdown مرسوماً بمحرّك المحادثة.
- **ملء الشاشة**: طبقة كاملة (Esc/نقرة خارجية تغلقها) بنفس الرأس والتبويبات — الكود يتمدد والمعاينة تملأ.
- الميريمايد وُحّد لغةً: تبويبات Diagram | Code بنفس التصميم، وdiff يبقى عرضاً خاصاً بإحصاءاته. Prism والتحميل عند الطلب كما هما.

## لوحة «/» — المهارات المفعّلة في صندوق الإرسال
- **أمر المستخدم**: «ادعم تيع اني اعمل / في صندوق إرسال و تضهر السكيلز المفعله و اختار منههم».
- `SkillSlash.tsx`: كتابة «/» في بداية كلمة (بداية النص أو بعد فراغ) تفتح لوحة بالمهارات **المفعّلة فقط** — فلترة حية بالاسم، تنقّل أسهم مع التفاف، Enter/Tab تثبّت، Esc تغلق. روابط (https://) وكسور (3/4) لا تفتحها إطلاقاً.
- **التثبيت حقيقي**: اختيار مهارة يزيل نص «/…» ويثبّت شريحة المهارة (نفس مسار «Try skill»)، وعند الإرسال تسجل مع الرسالة (`message.skill`) ويُرسل للنموذج توجيه أولوية `ACTIVE SKILL` لتلك الجولة.

## الأدوات والمهارات في المحادثة — حاوية خفيفة
- **أمر المستخدم**: «لما اختار تولز لازم تضهر في شات و لكن عليها حاويه او إطار خفيف... مهم ازرق او رمادي».
- شرائح الأدوات المرسلة: حبّة **زرقاء خفيفة موحّدة** (حد 24% + خلفية 8% من لون العلامة) بلا قوس قزح لكل أداة، والمهارة المثبّتة: حبّة **رمادية خفيفة** بنفس الهندسة — وفي فقاعة الوكيل الداكنة تتحول لدرجات بيضاء شفافة كي تبقى مرئية.

## فحوصات الجودة
- `npm run type` + `npm run lint` (0 أخطاء) + `npm run test:unit` (**116 اختباراً**) + `npm run build` — كلها خضراء.
- تحقق وظيفي بـ Playwright على الـ harness: **22/22** (تبويبات، معاينة، ملء شاشة، وميض، كلمات، لوحة، شرائح).
- تحقق e2e على صندوق الإرسال الحقيقي: **14/14** (فتح على «/»، المفعّلة فقط، فلترة، التفاف الأسهم، إزالة النص، تثبيت الشريحة، Esc، لا فتح في الروابط/الكسور).
- تحقق بصري بنموذج رؤية على الوضعين الفاتح والداكن: لا عيوب متبقية.

---

# 0.7.3 — إزالة التميمة فوق الإرسال، Reasoning/Source/TextShimmer من جذور prompt-kit

**التاريخ:** 2026-12-10

كل بنود هذه الجولة أوامر مباشرة من المستخدم، منفذة بدقة عالية:

## التميمة ونص «Gemo» — أُزيلت تماماً من فوق صندوق الإرسال
- **أمر المستخدم**: «زيلهن من هناك تمام — الزوز لي بي اطار تبع gemo in text and gemo gif»: صف التميمة المتحركة (gemo-mascot-animated.webp) ولسان «Gemo is typing 💬» أُزيلا من الجذر — لا أثر بصري فوق الصندوق إطلاقاً.
- **حذف كامل من الجذور**: ملفات `GemoComposerMascot.tsx` + `GemoComposerMascot.module.css` + `mascotStatusText.ts` محذوفة، وتغذية `runtimePhase` ومفاتيح i18n (`mascotStatus*`) أُزيلت معها — نظيف بلا كود ميت.

## تصميم التفكير (Thinking/Reasoning) — من الجذور بأسلوب prompt-kit
- **المصدر**: https://www.prompt-kit.com/docs/reasoning (آخر نسخة، الكود من سجل shadcn الرسمي `prompt-kit.com/c/reasoning.json`).
- **بنية ثلاثية جديدة** `Reasoning` / `ReasoningTrigger` / `ReasoningContent` في `src/components/messages/timeline/Reasoning.tsx`: سياق React (مفتوح/مغلق) + سلوك prompt-kit حرفياً — **يُفتح تلقائياً أثناء بثّ التفكير ويُطوى تلقائياً عند اكتماله** (isStreaming + wasAutoOpened)، مع تحكم يدوي كامل.
- **التفعيل**: زر نصي بلون primary + chevron يدور 180° بانتقال، والمحتوى طيّ `max-height` متحرّك (150ms ease-out) عبر **ResizeObserver** — نفس المنطق حرفياً.
- **التسمية**: أثناء العمل «Thinking» بنص متلألئ (TextShimmer)، وبعد الاكتمال «Thought for Xs» (مدة حقيقية من طوابع الكتل) مع سبب/جهد التفكير بلون خافت.
- تقاعد التصميم القديم: أيقونة الساعة الرملية، سقف المعاينة 340px وزرا «عرض المزيد/أقل».

## اقتباسات المصادر (بحث) — من الجذور بأسلوب prompt-kit
- **المصدر**: https://www.prompt-kit.com/docs/source (آخر نسخة، من `prompt-kit.com/c/source.json`).
- **ثلاثية جديدة** `Source` / `SourceTrigger` / `SourceContent` في `src/components/search/Source.tsx`: سياق (href/domain/icon) + بطاقة تعويم.
- **قرص الاقتباس الجديد داخل نص الرد**: h-5، rounded-full، خلفية muted، **فافيكون 14px + رقم المصدر** — بدل شارة 9px القديمة (ds-markdown-cite).
- **بطاقة التعويم**: w-80 (320px) — فافيكون 16px + النطاق ثم العنوان ثم الوصف (line-clamp-2) — نفس لغة prompt-kit.
- **بطاقة المصدر في لوحة البحث** (`SourceCard`) أُعيدت من الجذور بنفس اللغة: صف نطاق (فافيكون + نطاق + تاريخ خافت) ثم عنوان ثم وصف. الفافيكون يسقط إلى favicon google s2 ثم أيقونة رابط عند الفشل.

## Text Shimmer — آخر نسخة prompt-kit
- **المصدر**: https://www.prompt-kit.com/docs/text-shimmer (من `prompt-kit.com/c/text-shimmer.json`).
- مكوّن جديد `src/components/ui/TextShimmer.tsx` بنفس واجهة prompt-kit: `as` / `duration` (ثوانٍ، افتراضي 4) / `spread` (5–45%، افتراضي 20) — تدرّج بعرض 200% مقصوص على الحروف (background-clip: text) يمسح خطياً بين muted-foreground واللون الأمامي، مع احترام prefers-reduced-motion.
- حل محل `ShineText` القديم في كل مواضعه: رأس الخط الزمني («Working for Xs»)، سطر الحالة الحي في الرد، وضع الكلام، وMemory Studio.

## فحوصات الجودة
- `npm run type` + `npm run lint` + `npm run test:unit` (115 اختبار) + `npm run build` — كلها خضراء.
- اختبارات الجولات 8 و10 حُدّثت لمواصفة 0.7.3 الجديدة (إزالة التميمة + بنية prompt-kit الثلاثية).

---

# 0.7.2 — إرجاع لسان الحالة كما كان خلف الصندوق، مقايس DeepSeek 2026 للإرسال، وأيقونات Beta أكبر

**التاريخ:** 2026-12-10

كل بنود هذه الجولة أوامر مباشرة من المستخدم، منفذة بدقة:

## لسان «Gemo is typing» — رُجع كما كان بالضبط
- **التصميم السابق نفسه حرفياً** (الذي خلعته كبسولة 0.7.1): صف التميمة 40px (التميمة 34×40 واقفة على حافة اللسان) ثم لسان 40px بحواف علوية 20px بلا حد سفلي، والنص الرسماني 15px يتوسطه مع حشوة القياس المخفية (عرض ثابت بلا قفز) وcrossfade بين السطور.
- **دائم كما هو**: يبقى دائماً ولا يُفكّك — في الراحة «Gemo» فقط (بلا حالة كاذبة)، وأثناء العمل عبارة الطور الحقيقي + الإيموجي (Analysing 🫧 / Creating 🪄 / is typing 💬 / Waiting 🫶).
- **«نزّل فيه شوي + خلف صندوق الإرسال»**: هامش سفلي سالب (‎-12px، هاتف ‎-10px) يُدخل أسفل اللسان خلف حافة الصندوق، والطبقة z1 تحت الصندوق (z2) — حد الصندوق يُرسم فوق أسفل اللسان فيُقرأ «خلف الصندوق» حرفياً.

## صندوق الإرسال — مقايس DeepSeek 2026 (app + web)
- **زوايا 16px** بدل 24، **سطر واحد مركّز** يبدأ منه النمو («Ask anything» كـDeepSeek) بدل حجز 1.5 سطر — الصندوق المركّز ~80px بدل 130px.
- **حشوات أضيق**: نص 12px علوي / 14px جانبي؛ صف الأزرار 8/12/10 بدل 10/14/14؛ ارتفاع السطر 24px بدل 25px.
- **الأزرار**: إرسال 32px بدل 34، ‎+‎ 28px (أيقونة 18px) بدل 32 (20)، الميكروفون 32px مطابقة للإرسال.

## معالجة Liquid Glass (نمط 21st.dev) على زر الإرسال والإيقاف
- حافة علوية لامعة (specular rim `inset 0 1px 0`) + ظل داخلي سفلي + رفع ناعم خارجي — زر حقيقي الملمس بدل دائرة مسطحة، مع ضغط فيزيائي `scale(0.96)` عند اللمس، وحالتا هوفِر/لمس مضبوطتان للثيمين الفاتح والداكن.

## أيقونات Beta mood أكبر
- **تعويض بصري ×1.15 من الجذر** (أمر «ليش تحسّها صغيرة تبع مود beta»): رسم Freehand اليدوي أرفع من هندسة lucide الصارمة، فيُعرض بحجم أكبر 15% ليعيد الوزن البصري المتكافئ — يشمل كل الأيقونات الـ62 المدمجة وكل أغلفة lucide في التطبيق (16→18.4px، 24→27.6px…)، وثخانة الخط رُفعت 1.7→1.8.

---

# 0.7.1 — كبسولة الحالة الدائمة، مركز مهارات جديد بالكامل، منظومة أيقونات مزاجية، وبحث المحادثات

**التاريخ:** 2026-12-10

هذه الجولة بنيت فوق عمل 0.7.0 كما هو (لا ميزة أُزيلت) — كلها أوامر المستخدم المباشرة:

## الشات
- **الضوء الخافت الأزرق أعلى الشات أُزيل من الجذر**: ستارة topFade (blur + غسلة زرقاء 8%) حُذفت كلياً — المحتوى يغادر الحافة العلوية نظيفاً.
- **كبسولة «Gemo is typing» أعيد بناؤها من الجذر** (كانت لسان 80px يظهر أثناء البث فقط):
  - كبسولة مضغوطة 28px بطراز مرجعي: فقاعة محادثة زرقاء بنقاط متراقصة أثناء العمل + سطر الحالة (Analysing / Creating / is typing / Waiting for your approval).
  - **تظهر دائماً ولا تختفي أبداً**: في الراحة تعرض «Gemo» بنقاط ساكنة خافتة — لا حالة كاذبة.
  - **خلف الصندوق**: تنزلق أسفلها خلف حافة الصندوق العلوية (طبقة z1 تحت الصندوق z2) — لا أمامه.
  - منخفضة من فوق: 24px فقط فوق الصندوق بدل 80px، مع التميمة الحمراء الصغيرة تطلّ خلف الحافة البادئة.
- **«AI-generated, for reference only» حُذف** من شاشة المحادثة ومن شاشة الترحيب.
- **روابط Help/Terms/Privacy خرجت من الشات**: انتقلت إلى أسفل صفحة Data في الإعدادات (وتبقى Help في قائمة الحساب).

## صفحة Data (الإعدادات)
- **بحث حقيقي في المحادثات**: عناوين فورية من المتجر + نصوص الرسائل بتحميل كسول من IndexedDB مع debounce؛ النتيجة: عنوان + مقتطف بتمييز الكلمة + التاريخ، والضغط يفتح المحادثة مباشرة.

## مركز المهارات — تصميم من الجذر مطابق للمرجع 100%
- سهم رجوع حقيقي أول الصفحة + عنوان «Skills» + بحث دائري.
- تبويبات: All / Personal / Bank / Built-in برقاقات مرجعية.
- الصفوف: قارورة 36px · الاسم · وصف سطرين (شرط التفعيل + الغرض) · **مفتاح أخضر** في الطرف (مثل المرجع) — بلا خطوط فاصلة بين الصفوف.
- **16 مهارة مدمجة**: 7 Gemo + 9 مشهورة تستعملها كل التطبيقات (Deep Research، Challenge my thinking، Doc co-authoring، Document review، Internal comms، Meeting prep، Refine my writing، Web developer، Create a presentation) — كلها شات خالص بلا أدوات ملفات.
- **كيف يقرأها النموذج (تحسين الجذر)**: كل مهارة تحمل وصفاً رسمياً يُعرض على النموذج في ترويسة مهيكلة (الاسم — الوصف — الجسد) مع عقد تطبيق واحد: طبّق الأنسب، المهارة تُحسن طريقة العمل ولا تبيح ادعاءات غير مثبتة، ولا تُذكر للمستخدم.

## Icon mood UI — زر تبديل منظومة الأيقونات كاملة (General)
- **Stable mood UI**: الأيقونات الحالية كما هي حرفياً.
- **Beta mood UI**: مجموعة Streamline Freehand Duotone مرسومة باليد (خط مستدير + طبقة ثنائية اللون 22%) — تغطي الشات وأزرار الإدخال والسايدبار والمهارات والإعدادات وكل صفحة (62 أيقونة مدمجة + كل أيقونات lucide المستخدمة عبر غلاف موحد).

## حصة الصور
- **«Renews in 4h 12m»**: العدّ التنازلي الحي حتى إعادة تعيين حصة الصور داخل البطاقة (قائمة الحساب وصفحة الاستخدام) — الـWorker يعيد resetsInSeconds أصلاً ويُخزَّن كطابع مطلق يتحدث كل 30 ثانية بلا طلب شبكة.

---

# 0.7.0 — الثقة والمصداقية: Gemo AI، حصة صور على السيرفر، نظام مهارات واحد، روابط حقيقية لكل صفحة

**التاريخ:** 2026-12-10
**الأساس:** chat-only restructure — إصلاحات P0 (الثقة) وP1 (الواجهة) وبند جودة الإخراج من P2.

## 1) الثقة والمصداقية (P0)

- **الاسم**: التطبيق هو **Gemo AI** في كل مكان (index.html، manifest)، ومزوّد
  السحابة الافتراضي أعيدت تسميته من «Claude Gemo IA» إلى **Gemo Cloud** — اسم
  محايد بلا أي علامة مزوّد خارجي.
- **المهارات**: الـ29 مهارة Claude/Superpowers خرجت من الواجهة نهائياً (مع
  تنظيف مخزن المستخدم مرة واحدة)، وحلّت محلها **7 مهارات Gemo خاصة** بصيغة
  شات بلا أي أدوات ملفات: Writer، Summarizer، Translator، Researcher،
  Brainstormer، Tutor، Code Helper. الأجسام صغيرة فتُشحن مع البذور مباشرة — لا
  ملف أجسام مؤجل (−300KB من بنية التحميل).
- **توحيد النظام**: مركز المهارات صار نظاماً واحداً ظاهراً مع تبويب **Bank**
  يعرض ما تعلّمه التطبيق تلقائياً من المحادثات (مع حذف فردي)، وصفحة تفاصيل
  موحدة تعرض خطة الـBank بخطواتها.
- **لغة صادقة**: «Skill Evolution» صارت **Auto-learn from chats** و«memory
  agent» صار وصفاً صريحاً لما يُحفظ فعلاً — بلا مبالغات.
- **النسخة**: 0.7.0 في package.json وpackage-lock وCHANGELOG وREADME، مع
  سكربت تحقق `npm run verify:release`، وحذف `docs/releases/README-v1.50.0.md`.
- **حصة الصور على السيرفر (D1)**: جدول `images_daily` في D1 يفرض 5 صور/يوم
  لكل مستخدم من الـWorker نفسه (`/v1/images/generations` يرفض بالتجاوز)،
  والعداد المعروض «X / 5 اليوم» يأتي من السيرفر عبر `/v1/images/quota`
  و`/v1/quota` — لا localStorage. اسم الـWorker في wrangler.jsonc صار
  `gemo-chat` ليطابق النشر الحي.
- **صفحات قانونية حقيقية**: `/terms` و`/privacy` و`/help` بنصوص فعلية،
  مربوطة من قائمة الحساب وشاشة الترحيب وصفحة المساعدة.

## 2) إصلاحات الواجهة (P1)

- **صفحة المهارة**: عمود يساري بعرض 65ch (لا توسيط)، وشريط الإجراءات السفلي
  غير شفاف تماماً (خلفية صلبة بلا backdrop-filter) مع padding سفلي يشمل
  المساحة الآمنة.
- **Try skill يبدأ فوراً**: يفعّل المهارة، يفتح جلسة جديدة، يثبّت شريحة
  المهارة، ويكتب نصاً افتتاحياً جاهزاً مع تركيز صندوق الإرسال — لا يدوّر
  المستخدم على شيء. ومهارات الـBank لها «Use in chat» بنفس السلوك.
- **رسالة معلّقة بدون دخول**: بطاقة خطأ واضحة مع زر **Sign in and retry**
  يحفظ النص ويعيد الإرسال تلقائياً بعد نجاح الدخول.
- **روابط حقيقية لكل صفحة (URL Routing)**: History API خفيفة — `/`،
  `/chat/:id`، `/settings/:section` (providers/appearance/account/usage/…)،
  `/skills`، `/skills/:id`، `/projects/:id`، `/help`، `/terms`، `/privacy`،
  وصفحة 404 للروابط غير الموجودة. أزرار المتصفح الأمامية/الخلفية تعمل،
  والتحديث يبقيك في نفس الصفحة، والروابط المحمية (إعدادات الحساب) تطلب
  الدخول، والخادم يرجّع index.html لكل مسارات التطبيق.
- **768px والموبايل**: إعدادات الدخول/الإعدادات لم تعد تُقص عند 768px،
  الشاشة الرئيسية على الهاتف أضيق فراغاً، **والماسكوت ظاهر** بحجم مضغوط.
- **تحية حسب الحالة**: «صباح الخير يا فلان» للحساب المسمّى، تحية الوقت لمن
  داخل بلا اسم، و«Welcome to Gemo AI» للزائر.

## 3) جودة الإخراج (P2 — البند المطلوب)

- **قائمة verify-before-send** داخل برومبت النظام: كل رد يمر بصمت على بوابة
  تحقق — الملفات المدّعاة موجودة كاملة بالفعل، الروابط حقيقية أو مصرّح بها
  كغير متحققة، الأرقام محسوبة أو موسومة كتقديرات، والأفعال لم تحدث إلا إن
  حدثت فعلاً.
- **كاشف الادعاءات الكاذبة**: بعد اكتمال الرد يُقارن النص بما نُفّذ فعلاً
  في الجولة (الأدوات التي اشتغلت) وتظهر تحذيرات صادقة تحت الرد عند ادعاءات
  أفعال/ملفات/روابط غير مثبتة — دون تعديل نص الرد.

**الجودة:** type وlint وunit tests والبناء الإنتاجي خضراء.

# 0.6.1 — حزمة تنضيف شامل: تسمية النسخة 0.6.1 في كل الملفات، إزالة تعليقات الترخيص القديمة والنسخ الغلط والنصوص الأجنبية، وتقسيم stream.ts إلى أربعة ملفات

**التاريخ:** 2026-12-07
**الأساس:** 0.6.0 — لا ميزات جديدة؛ تنضيف وتنظيم فقط.
type check خالٍ من الأخطاء، والاختبارات 68/68 خضراء، وlint 0/0، والبناء الإنتاجي أخضر.

## 1) تسمية النسخة

- `package.json` و`package-lock.json`: النسخة الرسمية أصبحت **0.6.1**.
- كل أرقام النسخ القديمة في التعليقات (v1.18 … v1.58) حُذفت من جميع ملفات `src/` و`worker/src/` والإعدادات.
- حتى نصوص الـ prompts التي كانت تحمل وسم نسخة قديم نُظّفت.

## 2) تنضيف التعليقات في كل الملفات والمجلدات

- **4,476 تعليقاً** حُذف من **452 ملفاً** (−11,691 سطراً): لافتات وصف الملفات الطويلة، تعليقات
  الأنسخة الغلط، التعليقات الصينية، وفواصل `// ----` الزخرفية.
- ما بقي من نصوص صينية هو **داتا وظيفية فقط**: كلمات مفتاحية للمستخدم الصيني، قوالب
  personas، أسماء مدن، وتسميات اختبارات — لا تُلمس وإلا انكسرت الوظيفة.
- ملفات `backend/*.py` نُظّفت يدوياً (دوسترنغ موجزة بالإنجليزية بدل الفقرات الصينية الموسومة بنسخ قديم).

## 3) تقسيم stream.ts (3,400 سطر) إلى أربعة ملفات

`src/services/chat/store/stream.ts` أصبح مجلد `src/services/chat/store/stream/`:

- **context.ts** (523 سطراً) — `TurnState` (نوع حالة الجولة المستدَل من `createState`) +
  `createTurnContext` + مساعدات الجولة المشتركة: `flush`، `emitStage`، `settleStage`،
  `startStageHeartbeat`، `pushTrail`، `resetTrail`، `clampEffortToModel`،
  `computeStepBudget`، `isKnownTool`، `saveLoopCheckpoint`، `noteRouteSuggestion`،
  `rememberTraced`.
- **research.ts** (237 سطراً) — `runResearchPhase`: مرحلة البحث والبحث العميق قبل الحلقة.
- **tools.ts** (875 سطراً) — `executeToolCall` + `runToolBatches`: خط تنفيذ الأدوات
  (الموافقات، النتائج، الـ subagents، الدفعات المتوازية).
- **index.ts** (1,888 سطراً) — `streamReply`: المُنسّق — حلقة المحاولات، صورة/خطة، جولات
  الوكيل، تعافي 429/الشبكة، والتسوية النهائية.

المسار العام لم يتغير سلوكياً: `send.ts` يستورد `streamReply` من `./stream/index.js`.
كل المسارات والاستيرادات حُدّثت، وحالة الجولة تنتقل عبر كائن `ctx` واحد بدل الـ closure العملاق.

## 4) التحقق

- `npm run type` → 0 أخطاء.
- `npm run test:unit` → 68/68.
- `npm run lint` → 0/0.
- `npm run build` → أخضر.

# 0.6.0 (حزمة 0.6.0 — استمرار ترقيم 0.x الجديد) — جذر ستة أعطال مبلّغ عنها: pairing آمن في كل مسار، بطاقات الأدوات والملفات في الشات، 429 يُعاد محاولته فعلًا، وبثّ بلا علق

**التاريخ:** 2026-12-07
**الأساس:** v1.58.0 — لا ميزات جديدة؛ إصلاح جذري للمشاكل الست المبلّغ عنها فقط.
type check خالٍ من الأخطاء، والاختبارات 68/68 خضراء (منها 7 جديدة لهذه الإصلاحات)،
والتحقق حي في المتصفح (mock OpenAI provider).

## 1) tool_call_id mismatch (OpenAI 400 «answers tool call … assistant did not make»)
- **الجذر المتبقي:** المسار الوحيد غير المغطّى بـ sanitizeTrailForResume كان
  الطلب الصادر عن **الوكيل الفرعي** (subagent.ts) — الكمّ/الاقتطاع/الإلغاء قد
  يتركان `role:'tool'` يتيمًا أو `tool_calls` بلا نتيجة.
- الآن: كل طلب صادر عن runSubagent يمرّ عبر sanitizeTrailForResume قبل
  streamOpenAIMessage (الوكيل الفرعي بعمق 1 و2 نفس النقطة). المسارات الأخرى
  كانت مغطّاة سلفًا وتحقّق منها سطرًا سطرًا: البناء الرئيسي 1890، resume 1141،
  checkpoint 784، fallback (digest بلا أدوات)، compaction (compactAgentTrail
  يحفظ الاقتران ثم sanitize يمرّ بعده).
- اختبارات جديدة: يتيم يُحذف، ناقص يُملأ placeholder، مقترن سليم يمر كما هو.

## 2) بطاقات الأدوات لا تظهر في Chat mode أثناء التنفيذ
- تحقق حي: createAgentStep يُستدعى في الشات وflush يصل الـ store خلال التنفيذ
  (رصد مباشر: بطاقة «Searching the web · 1s→2s→3s» ظاهرة بينما answerLen=0).
- **الجذر الحقيقي** كان أعلى السلسلة: بوابة نية الشات (classifyChatIntent) لا
  تعرف طلبات الإنشاء («create a 3D ocean scene») → toolsEnabled=false → لا
  حلقة أدوات أصلًا → لا بطاقات ولا ملف (المشكلتان 2 و3 معًا).
- الآن: نية الإنشاء (classifyArtifactIntent) تفتح الحلقة الصامتة كبقية النوايا،
  والعقد الخفيف (LIGHT TOOL CONTRACT) يصف الأدوات المُعلنة فعلًا ديناميكيًا.

## 3) «كود في الشات ولا ملف» (No file created)
- **الجذر المزدوج:** (أ) الشات لم يُعلن write_file إطلاقًا (CHAT_CORE_TOOLS
  قراءة/حساب فقط) — المستحيل على النموذج أن يسلّم ملفًا؛ (ب) مصنّف نية
  الإنجاز لم يلتقط «scene/3d/animation» → 0.20 < عتبة 0.5.
- الآن: عند نية إنشاء في الشات تُعلن مجموعة التسليم الدنيا
  (write_file/edit_file/read_project_file — toolDiscovery.ts
  CHAT_DELIVERY_TOOLS) مع سطر FILE DELIVERY في العقد، وأسماء
  scene/3d/animation/مشهد/场景 في ARTIFACT_NOUNS (الأسئلة المعرفية ما زالت
  مضبوطة — «what is 3d printing» يبقى false).
- سلسلة التسليم بعدها تعمل كما هي: بطاقة التسليم + ProjectFiles + Live Preview.
- تحقق حي: «create a 3D ocean scene» في شات عادي → «Created ocean-scene.html»
  أثناء البث، بطاقة تسليم (HTML · 898 B)، والمعاينة تعرض المشهد المرسوم.

## 4) «Too many requests» (429) بلا إعادة محاولة
- **الجذر:** حارس إعادة المحاولة في stream.ts كان يشترط
  `error instanceof ApiError` — أي أن الأخطاء العامة التي يقرر
  isRecoverableRateLimit أنها قابلة للاسترجاع (نص «Too many requests. Please
  try again later.» بلا غلاف ApiError) كانت تُرفض عند الباب وتُعرض كخطأ.
- الآن: الحارس يعتمد isRecoverableRateLimit وحدها (نفس معيار الحكم والتنفيذ)،
  وreadRateLimitInfo قرأتها موسّعة من ApiError إلى أي خطأ (قراءة بنيوية
  لretryAfterMs) — فيستفيد الخطأ العام من Retry-After/النص أيضًا.
- تعديل واحد مضبوط: computeBackoff يقرأ retryAfterMs من readRateLimitInfo
  بدل `error.retryAfterMs ?? …` (القراءة الآن داخل المُحلِّل الموحّد).
- تحقق حي: mock يعيد 429 + Retry-After: 1 مرتين → إعادة المحاولة تشتغل ويصل
  الرد النهائي بلا أي رسالة خطأ للمستخدم.
- من قائمة المطلوب لم يُنجَز: عزل «المسار الأكثر إطلاقًا للـ429» بالشبكة
  (يتطلب لقطات إنتاج/network tab حقيقية) — التحليل الثابت: الفحوصات
  (vision/capability) مفردة ومُخزّنة، لا انفجار موازٍ في الكود.

## 5) الميزات فوق بعضها (تعارض العقود مع الأدوات المُعلنة)
- تعارض حقيقي مُصلَح: عقد الشات كان يكتب حرفيًا «للأعمال الثقيلة استخدم
  Agent» بينما نفس الطلب يُعلن write_file الآن → النموذج يرفض التنفيذ ويقترح
  التبديل. العقد أصبح متسقًا مع مجموعة الأدوات المُعلنة في نفس الطلب.
- بقية الحواجز تحقّق منها كما هي: clarify لا يلمس ما فيه أسوار،
  fenceTools تتبع الأدوات المعروضة، dedupeToolSpecs قبل الإرسال،
  stripDuplicateDeliveries للوكيل فقط، وصورة/بحث/أدوات مسارات منفصلة بلوكاتها.

## 6) «يكتب، يعلق، يعاود يكتب» (Stuttering أثناء البث)
- **الجذر (طبقة الكشف الناعم useSmoothStream):** معادلة الخروج ذات الطبقتين
  (3–10 حرف/إطار حتى backlog 360 ثم قفزة إلى backlog/14) تصنع سنًّا مسننًا
  مع المزوّدات الدفعية: سرعة الصرف 300 حرف/ث < تدفق الدفعات → تكدّس صامت حتى
  360 → قفزة سريعة → صمت تام حتى الدفعة التالية — بالضبط ما يصفه المستخدم.
- الآن: معادلة واحدة backlog/45 (نافذة تأخر ≈1.5s): سرعة الصرف متصلة
  ومع الدفع تختصر الدفعة بالتساوي بلا توقفات ولا قفزة نهاية كبيرة.
- تحقق حي: دفعات 320 حرف كل 600ms → نمو مستمر 79→243→457→…→2173 بلا أي
  توقف صفري، وبطاقات الأدوات والنبضة (1s→2s→3s) تتحرك خلال تنفيذ الأدوات.
- flush نفسها كانت سليمة (rAF + fallback 200ms + watchdog) ولم تُمسّ.

## الاختبارات
- 7 اختبارات وحدة جديدة (sanitizeTrailForResume ×3، classifyArtifactIntent ×4)
  في tests/unit.test.mjs عبر unit-build (contextCompact + toolContract).
- npm run type: 0 أخطاء · npm run test:unit: 68/68 · npm run lint: 0/0.

# 1.58.0 — جذر تسرب أدوات النصّ في الشات: أسوار `‎`write_file` و`gemodoc` تصبح تنفيذًا حقيقيًا، وسؤال يخرج بطاقة لا JSON، وسكوت ميكانيكي يُحذف، وCodeBlock/Preview بهوية ChatGPT 2026

**التاريخ:** 2026-12-07
**الأساس:** v1.57.3 — لا تغيير في عقود الأدوات ولا المزوّدين. هذا الإصدار يصلح
من الجذر ما أرسله المستخدم بلقطات محاطة بالأحمر (2026-12-07 10:54–10:57):
«سور write_file مقطوع عند صندوق الإرسال … ايقونه صوت رجعها زر تفعيل في general …
ما تعمل تسميه ابدا نحيه في preview … غير ايقون ملف لابي ايقونه عين … تبع قلم زيلها …
خلي تبع تشغيل و نسخ فقط … لما يسأل مايخرج Question ui بل مخرجات JSON … لما قله
اعمل ملف md يكتبو في شات عادي … plan ليش اختفت من @».

## 1) الجذر: صيغ أسوار الأدوات D/E/F في محلّل النص (textToolCall.ts)
- لقطة الإنتاج: النموذج يكتب الاستدعاء **سورًا مُعلَّمًا** — `‎``write_file` بلغة
  السور و`path:`/`content:` YAML-ish، أو `‎``gemodoc` بترويسة `filename:
  نيموترون.md`، أو `‎``text`/`‎``json` بظرف `{"name","arguments"}`. المحلّل القديم
  كان يعتبر كل سور مُعلَّم «توثيق محصَّن» → الاستدعاء يظهر خامًا في الشات
  (صناديق path:/content: الخام)، وحلقة delivery rescue تتكرر بلا نتيجة لأن صفر
  استدعاء يُنفَّذ، وملف .md «يُكتب في الشات عادي» بدل أن يُسلَّم ملفًا حقيقيًا.
- الآن: **صيغة D** (لغة السور اسم أداة snake_case → وسائط YAML-ish متسامحة:
  اقتباس يمتد سطورًا مع تهريب JSON، JSON مضمّن، block scalar)، **صيغة E**
  (text/json/tool/function بظرف استدعاء)، **صيغة F** (أي سور سطره الأول
  `filename:`/`file:` بعنوان ملف حقيقي — يقبل العربية — → write_file حقيقي).
  سور لا يتحوّل إلى استدعاء يبقى محصَّنًا كما هو (html/md/diff لم تُمس).
- `fenceTools` تتبع الأدوات المعروضة فعليًا: شات بلا أدوات لا يلمس الأسوار
  إطلاقًا — لا تحويل ولا إزالة محتوى المستخدم.
- النتيجة: write_file يُنفَّذ فعلًا → بطاقة تسليم + Files + Preview يفتح من أول
  كتابة، و«يكتبه في الشات» يصير «يسلّم ملفًا يُفتح في المعاينة».

## 2) Question UI يخرج بطاقة لا JSON خام (interactive.ts + MarkdownAstRenderer)
- `parseInteractiveSpec` يتسامح الآن مع JSON بنمط النموذج عبر repairModelJson،
  و`kind` غير معروف يُطبَّع إلى أقرب بطاقة سليمة (questions→clarify،
  multi→feature، options→choice) بدل موت البطاقة وارتداد JSON خامًا.
- بطاقة سليمة داخل أي سور (`gemo-interactive` / `gemo_interactive` / `json` /
  `text` / عاري) تخرج بطاقة تفاعلية أصلية — المسار الفعلي في الإنتاج كان
  `‎``json` بJSON سليم → كود-بلوك عادي.

## 3) السكوت الميكانيكي: صفوف الاسترجاع وملخص «Completed» من الجذور
- صفوف «Recovering from an error … delivery rescue…» تظهر **فقط أثناء نشاطها
  الحيّ** وتختفي عند الاستقرار (done/failed) — هي آليات محرك لا خطوات عمل —
  ولا تعرض وصفها الإنجليزي الخام إطلاقًا (التسمية المترجمة وحدها).
- صف ملخص «Completed · N actions · Xs» أُزيل من الجذور (محاط بالأحمر في اللقطة) —
  العمل الحقيقي يظهر في صفوف الخط وبطاقات التسليم نفسها.
- الأسطر النثرية الشاردة («*» معلقة بلا محتوى) تُنظَّف بعد تنظيف الأسوار.

## 4) CodeBlock بهوية ChatGPT 2026 (تشغيل + نسخ فقط، وLTR لا يقصّ)
- رأس الكود من 5 أزرار إلى **اثنين: Run + Copy** (أمر المستخدم «خلي تبع تشغيل و
  نسخ فقط») — AI 编辑/تحميل/التفاف من الجذور، والتعديل يبقى مسار الوكيل
  (edit_file / apply_patch) لا زرًا ثانيًا.
- العنوان = اسم الملف إن وُجد في معلّم السور وإلا اسم اللغة.
- **جذر «صندوق كود مقطوع»**: الكود-بلوك صار LTR box — في صفحة RTL كانت
  المحاذاة والتمرير يرسمون من اليمين فيُقص بداية السطر يسارًا؛ وكشف تعارض
  `pre-wrap + break-all` مع `overflow-auto` (مزيج «يبدو مقصوصًا» الحقيقي).

## 5) Preview (Artifacts) بعين ChatGPT Canvas وعنوان نظيف
- علامة المعاينة: أيقونة **عين** (Eye) بدل المجلد (أمر المستخدم «ابي ايقونه عين»).
- **زر القلم (Edit) من الجذور من الرأس** — التعديل عبر الحوار نفسه؛ الرأس =
  [عين][كود] + اسم الملف + (⋯ · ✕).
- **العنوان لا يعرض كودًا أبدًا**: `deriveArtifactTitle` — entry باسم ملف حقيقي →
  وإلا `<title>` من المستند → وإلا `preview.<ext>`؛ أي ناتج فيه `<` `>` يُعتبر
  فشلًا ويرتد. لقطة المستخدم «live-html-<!DOCTYPE html>…» مستحيلة الآن.
- مسار `tracker-<session>/<name>` (فاصل `/`) فيصلو العنوان إلى اسم الملف الصحيح
  بدل وصفة session طويلة؛ اسم التحميل يتبع العنوان النظيف.

## 6) زر الصوت: من صندوق الإرسال إلى الإعدادات العامة
- إدخال الصوت (Volume2/VolumeX) انتقل من صف الإدخال إلى **Settings → General →
  Sound** — صف نظيف بنفس هوية Dark mode / Auto-save (أيقونة + عنوان + وصف +
  Switch على اليمين). صندوق الإرسال أزراره: + · الموافقات · ميك · إرسال/إيقاف.

## 7) Plan عاد إلى قائمة @ (أمر المستخدم «ليش اختفت»)
- @ panel / + popover فيها **Plan** (أيقونة ListChecks، أخضر، `@plan`) —
  toolToken يُقحمه قبل التحليل، badge ورد في فقاعة الرسالة، و`request.plan` /
  session.plan → agentPipeline + بطاقة خطة مربّعات تعمل كما في v1.57.0.

## 8) جذر «سوده» في الخلفية (Background) بالوضع الداكن — لقطة المستخدم الحية
- الطبقات القديمة كانت تغطي **الشريط العلوي 0–58% + انعكاس سفلي 42%** فقط —
  وسط اللوحة يرجع شفافًا إلى bluish-950 شبه الأسود، فأي تفْعيل Gradient/Glow
  في الوضع الداكن يقرأ «لوحة سوداء» (أمر المستخدم: «شوف كيف تبع سوده تلك»).
- الآن: تدرّج **مستمر من أول اللوحة إلى آخرها** (أربع محطات بلا فجوة)، وشدّة
  الوضع الداكن رُفّعت 30/34% → **38/42%** — اللوحة الداكنة تقرأ كحليًا غنيًا
  متصلًا مع تمايل الطبقات الحي، والفاتح يبقى بشدة 22/26% كما هو.
- التحقق الحي (wrangler dev + لقطات): gradient/glow فاتح + داكن — لا سوداء،
  والنصوص والكود-بلوك بتباين كامل.

## 9) ملف .md المُسلَّم يفتح المعاينة تلقائيًا مثل html/svg
- المسار الحي (write_file بعد صيغة F): `نيموترون.md` كان يصل لوحة Files وبطاقة
  تسليم لكن **المعاينة لا تُفتح تلقائيًا** (openLiveArtifact كان يقتصر على
  html/svg). الآن markdown دخلت نفس الترف اللحظي — اللوحة تفتح من أول كتابة
  وتعرض **الوثيقة مُصيَّرة** (عارض Markdown الداخلي) لا الشيفرة الخام.

## الاختبارات والبوابات
- test:unit **28/28** (منها 6 جديدة: D/E/F + الحصانة + fenceTools=false + قيمة
  متعددة الأسطر) — تُثبت أن سور write_file يصير استدعاءً حقيقيًا وأن html/md/diff
  لم تُمس. lint 0 · tsc 0 · build ✓.

## ما لم يتغيّر
- عقود الأدوات والمزوّدين والمسار الواحد (engineRouting) · ثيمات المشروع ومتغيراتها
  · نظام الموافقات · CSP و Firestore rules.

---

# 1.57.3 — جذر المشكلتين المبلَّغَيْن: وضع Chat يتجاهَل (المصنّف يفتح الوكيل)، والستريم يُقتَل عند 25s بينما البايتات حيّة

**التاريخ:** 2026-12-07
**الأساس:** v1.57.2 — لا تغيير في عقود الأدوات ولا المزوّدين ولا الواجهة.
أمر المستخدم: «أول مشكلة بالرغم أني اخترت وضع الشات استخدم حركة متاع الأجينت
متاع الورك… ثاني مشكلة الستريم صلحوه اختبروه… خربتولي التطبيق واشتغل على أحدث
نسخه وصلحوه من جذور» — لقطة المستخدم: «Stream hung… event-stall timeout…
nothing actionable for 25s» مع Retry وResume task.

## 1) المشكلة الأولى — اختيار Chat كان يُقرأ ثم يُتجاهَل (مسار قرار واحد صار يطيع الزر)
- **الجذر أ (جلسة قائمة):** `resolveEngineForTurn` في v1.53.0 كان يعيد تصنيف نص
  الطلب فوق وضع الجلسة 'chat' عمدًا («legacy chat يُصنَّف مثل auto») — فالزر
  يقول Chat بينما المصنّف الحتمي يفتح خطّ الوكيل لأي طلب فيه فعل
  («Build me a landing page website» = ‏action-verb +2 + action-object +2 →
  agent). المسار الواحد كان موجودًا لكنه لا يطيع الاختيار.
- **الجذر ب (محادثة جديدة):** `storeNewChatAgent` يخزّن الاختيار كاملًا
  ('agent'|'chat') لكن `readStoredNewChatAgent` كان يطوي 'chat' إلى false →
  أول إرسال يُنشئ الجلسة بوضع 'auto' ويُترك للمصنّف — اختيار Chat يتبخّر عند
  أول رسالة حرفيًا.
- **الإصلاح (نقطة القرار نفسها، بلا مسار ثانٍ):** ترتيب أولويات صريح في
  `resolveEngineForTurn`: override الجولة → أمر @agent المكتوب نصًّا (فعل هذه
  الجولة) → جلسة 'agent' → **جلسة 'chat' تُحترم حرفيًا (جديد)** → المصنّف فقط
  لمن لم يختر ('auto'/بلا وضع). وفي `send.ts` الجلسة الجديدة تأخذ الاختيار
  المخزَّن بكامل قيمته عبر `readStoredNewChatEngine()` الجديدة. الكبسولة في
  الواجهة تقرأ نفس session.mode — الواجهة والمحرك يطيعان الاختيار نفسه.
- @agent المكتوب في رسالة داخل جلسة Chat ما زال يفوز (فعل صريح للجولة).

## 2) المشكلة الثانية — «Stream hung … 25s»: تفكير صحي كان يُحسب جمودًا
- **الجذر:** v1.57.0 قَيَّدَ نافذة «أول حدث حقيقي» بسقف أول بايت
  (min(45s, 25s) = 25s). لكن «keep-alive يتدفق + لا أول token بعد» هو الحالة
  الصحية الأعتيادية للنماذج التأمّلية/الوكلاء البطيئين (MiMo بارد، تفكير عميق،
  سياق طويل) — القص عند 25s = «الستريم يقص» كما في اللقطة. الحكم الأصلي
  («البايتات وحدها لا تُنشّط البثّ») صحيح للنقل، وليس صحيحًا للتفكير.
- **الإصلاح — ثلاث طبقات كل واحدة حقيقة تخصها (`sse.ts`):**
  1. طبقة النقل (كما هي): لا أول بايت 25s / لا بايتات 45s → قناة ميتة → تلقائي
     بالإعادة؛
  2. **قبل أول حدث** (بايتات حيّة، نموذج يفكّر): نافذة مخصّصة جديدة
     `DEFAULT_SSE_FIRST_EVENT_TIMEOUT_MS = 120s` — دقيقة كاملة من التفكير
     الصحية لا تُقص، وتتجاوزها فقط إن كان الجمود حقيقيًا (إعادة إرسال تلقائية)؛
  3. **بعد أول حدث** (التوليد بدأ): 45s بلا حدث حقيقي = جمود توليد فعلي →
     يُحكم فورًا كما كان.
- مراقب الجولة والمراحل (90s hard-stall / 12s annotate) لم يُمَسّا: نبضات
  القلب تُحدّث عدّاد صمتهما فلا يتنافسان مع التفكير الصحي.

## 3) الاختبارات (كلها على أحدث شجرة)
- `tests/unit.test.mjs`: تأكيد «legacy chat يُعاد تصنيفه» القديم انقلب — الآن
  الجلسة المثبّتة Chat تبقى Chat حتى لـ«build me a landing page website»، و
  @agent المكتوب يفوز فوقها، وauto يبقى موحّدًا.
- `scripts/test-v1570-hang-roots.mjs`: H1 تحدّث للمعامل السادس الجديد + H5 جديد:
  تيار pings كثيف يسبق أول حدث حقيقي يمرّ سالمًا تحت النافذة 120s (السيناريو
  الحرفي للقطة المستخدم)، وتأكيد الثوابت (120s/45s). mock-provider: محاكي
  `MOCK_SLOW_FIRST=1` (pings بلا أحداث 28s) لإعادة إنتاج لقطة المستخدم حيًّا.

## 4) البوابات
`npm run type` ✓ · `npm run lint` ✓ · `npm run test:unit` ✓ · hang-roots ✓ ·
`npm run build` ✓ — وإثبات متصفحي حيّ على أحدث شجرة: Chat مختار → «Build me a
modern responsive landing page website» تبقى محادثة نظيفة (طلب بلا أدوات في سجل
الطليعة) والستريم يكتمل؛ Work → حلقة الأدوات تعمل؛ أول توكن متأخّر 28s مع
pings → لا بطاقة «Stream hung» والإكمال طبيعي.

# 1.57.2 — إصلاح جذر «Google sign-in failed»: سماح CSP لمحمّل gapi، خريطة أخطاء النافذة الصادقة، وقواعد Firestore الرسمية

**التاريخ:** 2026-12-07
**الأساس:** v1.57.1 — لا تغيير في حلقة الوكيل ولا البثّ ولا الأدوات ولا الواجهة.
هذا الإصدار يعالج بالدليل القاطع فشل زر «Continue with Google» على
`gemo-ai.imanticresearch.workers.dev` (لقطات المستخدم: «Google sign-in failed.
Please try again.» دون أن تُفتح أي نافذة).

## 1) الجذر المُثبَت: CSP يخنق محمّل gapi قبل أن تُفتح النافذة أصلاً
- عند الضغط على الزر يستدعي `signInWithPopup` سكربت
  `https://apis.google.com/js/api.js` (gapi) **قبل** فتح نافذة تسجيل الدخول —
  و`script-src` في `public/_headers` لم يسمح له، فقتل المتصفح الطلب
  («violates ... script-src») فلا تُفتح نافذة إطلاقاً ويُرمى خطأ عام.
- الإصلاح في `script-src` فقط: أُضيف `https://apis.google.com` و
  `https://www.gstatic.com` — بقي كل ما سواه كما هو، دون `https:` ودون `*`،
  و`connect-src`/`frame-src` لم تُمَسّ (كانت تسمح بـ https: أصلاً).
- اختبار انحدار في `tests/security.test.mjs`: حذف أي من الأصلين يعثر
  `npm run test:unit` بدل الإنتاج.

## 2) الصدق عند فشل النافذة: كل رمز خطأ له رسالته
- مساعد جديد في `auth/store.ts` (`popupFailureToastKey`) يستخدمه
  Google/Apple/GitHub معاً:
  `popup-closed-by-user` / `cancelled-popup-request` → صمت تام (المستخدم ألغى)؛
  `popup-blocked` → «المتصفح اعترض نافذة تسجيل الدخول…»؛
  `unauthorized-domain` → «هذا النطاق غير مصرّح — أضفه في Firebase →
  Authentication → Settings → Authorized domains»؛
  `operation-not-allowed` / `configuration-not-found` → المزوّد غير مُفعّل؛
  `network-request-failed` / `network` → خطأ شبكة؛ ما عدا ذلك → رسالة المزوّد
  الأصلية + `console.warn('[auth] popup sign-in failed:', code)` بالرمز الحقيقي.
- حُذف مساعد `isDismissed()` القديم الذي كان يعامل `popup-blocked` كأنه
  «إلغاء من المستخدم» ويكتمه — الآن كتمٌ فقط للإلغاء الفعلي.
- مفتاحان لغويان جديدان في en/zh: `authErrPopupBlocked` و
  `authErrUnauthorizedDomain` بجوار `authErrProviderDisabled`.

## 3) قواعد Firestore الرسمية: `firebase/firestore.rules` (ملف جديد)
- المصدر الرسمي الذي يَنشره صاحب المشروع في الكونسول: المستخدم يقرأ ملفه فقط
  (وقائمة المجموعة ممنوعة دائماً)، `role` يُثبَّت على 'user' عند الإنشاء ولا
  يستطيع أي عميل تغيير `role`/`createdAt`/`email`، أرصدة الـ credits تُقرأ
  للمالك فقط وتُكتب من الـWorker عبر Admin SDK فقط (`/private` ممنوع تماماً)،
  سجل `/usage` يقرؤه المالك ويكتبه الـWorker، وكل ما سواه مرفوض افتراضياً.
- التطبيق نفسه لا يستخدم Firestore ولا يضيف أي SDK له — القواعد حماية
  للمشروع في الكونسول وحدها.

## 4) ما لا يصلحه الكود (على صاحب المشروع في الكونسول، ولا يُزيَّف):
1. Firebase → Authentication → Settings → Authorized domains: إضافة
   `gemo-ai.imanticresearch.workers.dev` — بدونها الخطأ التالي هو
   `auth/unauthorized-domain` (وله الآن رسالة صادقة تشرح نفسها).
2. مزوّد Apple غير مُفعّل (الـAPI يرجع «OPERATION_NOT_ALLOWED : Code flow is
   not enabled for Apple») — إما تفعيله في الكونسول أو إخفاء الزر حتى يُفعَّل.
3. نشر `firebase/firestore.rules` من هذه الشجرة في الكونسول
   (أو `firebase deploy --only firestore:rules`).

## 5) البوابات
`npm run type` ✓ · `npm run lint` ✓ · `npm run test:unit` ✓ · `npm run build` ✓ —
وإثبات حيّ: dev server على 3000 + متصفح فعلي يضغط «Continue with Google» فيُحمَّل
`apis.google.com/js/api.js` بـ 200 بلا أي مخالفة CSP وتُفتح نافذة Google.

# 1.57.1 — دمج الخط المتوازي في الشجرة الأحدث: event-stall، المعاينة اللحظية، رأس المعاينة المرجعي، تبويب Created، وعدّادات الصمت الصادقة

**التاريخ:** 2026-12-07
**الأساس:** v1.57.0 — لا تغيير في العقود ولا في المزوّدين. هذا الإصدار يجمع إصلاحَي
الخطّين المتوازيين في **شجرة واحدة مُتحقَّقة**: شجرة هنا (rAF + مراقب الجولة + تفكيك
stream.ts + الخطة بالمربعات + اللوحة الملتصقة) وشجرة مستودع GitHub (event-stall +
المعاينة اللحظية + رأس المعاينة المرجعي + تبويب Skills Created) — بأمر المستخدم
«تعملهم على أحدث نسخة بجودة أعلى»، بعد أن نُشرت الشجرة الأحدث على
`gemo-ai.imanticresearch.workers.dev` أولاً (ديبلوي مباشر عبر توكن صاحب الحساب).

## 1) طبقة الحدث (من خط GitHub): مؤقّت الجدول الحقيقي في `sse.ts`
- حصة الجذر الثالث من الخط الآخر: البايتات وحدها لا تُنشّط البث — تعليقات
  `: ping` من الـWorker تُعيد ضبط مؤقّت الخمول البايتي إلى ما لا نهاية بينما الموديل
  لا يُنتج **أي حدث SSE حقيقي**. الآن مؤقّت ثانٍ على مستوى الأحداث: 25s قبل أول حدث
  و45s بعده، والتعليقات/الأسطر الفارغة لا تُسليحه — تجاوزه = خطأ timeout قابل
  للاسترجاع (إعادة إرسال تلقائية). تصنيف الخطأ أُدخل في `openai.ts` و`client.ts`
  (مسار DeepSeek) بنفس دلالة الاسترجاع.

## 2) الصدق عند الختوم (من خط GitHub): المرحلة الحية = عمل مُقاطَع
- شبكة الأمان في `stream.ts` كانت تُدخِل المراحل `active` العالقة إلى `done` حين
  تكون حالة الرد `done` — الجذر المباشر لـ«يعلق ثم يقول Done». الآن المرحلة الحية
  لحظة الختوم = `failed` دائماً مع تفصيل صادق (`cancelled by user` / `interrupted`)
  بغضّ النظر عن حالة الرد — والمراقب (من الشجرة هنا) يصنّف الجمود الحقيقي >90s
  كخطأ timeout قابل لإعادة المحاولة، لا «أوقف المستخدم».

## 3) المعاينة اللحظية (من خط GitHub): الفتح من أول كتابة ويب موثّقة
- أول كتابة `html`/`htm`/`svg` على القرص تفتح لوحة المعاينة تلقائياً
  (`openLiveArtifact`) وتستمر بالتحديث مع كل كتابة (`syncArtifactFileVersion`) —
  ما عاد ينتظر `preview_run` (~18s) ليرى المستخدم الصفحة وهي تُبنى.

## 4) رأس المعاينة على المرجع (من خط GitHub): نهاية كدسة الأيقونات
- اليسار: مجموعة تبويبات `[folder][code]` بحافظة مقارَبة، ثم اسم الملف القابل
  للقصّ؛ اليمين: تحرير + قائمة ⋯ واحدة (طباعة/PDF · نافذة جديدة · تحديث · تنزيل ·
  نسخ) + إغلاق — كل الأفعال باقية داخل القائمة بدل 7-8 أيقونات تتكدّس على الشاشات الضيقة.

## 5) صفحة Skills: تبويب «Created» (من خط GitHub)
- فلترة المهارات المُنشأة فعلاً في مساحتها (skill_save + createdAt > 0 + غير مدمجة)،
  مع فراغ صادق لا يُملّأ بمهارات مدمجة — والمفتاح اللغوي `skillsTabCreated`.

## 6) عدّادات الصمت (من خط GitHub، بخطأ مُصحَّح)
- رأس الخط الزمني يحمل عدّاداً حقيقياً «منذ آخر حدث» في نافذة التوليد الصامتة،
  وصف التفكير يحمل عدّاد «Generating response… · Ns» — مع إصلاح خطأ مصدرية ورد
  في الخط الآخر (`odel.items` → `model.items`) قبل الجمع. عدّاد زر الإيقاف
  («Working · quiet Ns» من الشجرة هنا) يبقى مكتملاً بجانبها.

## 7) البوابات (كلها خضراء على الشجرة المدموجة)
typecheck ✓ · lint 0/0 ✓ · unit 21/21 ✓ · golden 22/22 ✓ · contract v2 7/7 ✓ ·
phases 9/9 ✓ · **hang-roots 9/9** (بوابة الخط الآخر، منقولة ومُعدّاة) ✓ ·
tools 71/71 ✓ · activity 79/79 ✓ · release integrity 135/135 ✓ · build ✓.

# 1.57.0 — مصدر التعليق الحقيقي (rAF)، مراقب الجولة، تفكيك stream.ts مرحلة أولى، أمر Pinned على صندوق الإرسال، واعتماد الخطة بالمربعات

**التاريخ:** 2026-12-07
**الأساس:** v1.56.0 — لا تغيير في عقود الأدوات القائمة ولا في مزوّدي الموديلات.

## 1) «يعلق… ثم يوريك أنه كمل» — الجذر الثالث المكتشف (rAF المُجاعَد)
- v1.55/1.56 عالجتا صمت الأدوات والشبكة. الجذر الباقي كان في **جدولة الرسم**: تحديثات
  البث تُسقَط عبر `requestAnimationFrame` فقط — في **وضع تقسيم الشاشة** (لقطات المستخدم
  على التابلت كلها مقسومة!) وبعض WebViews يظل `visibilityState = 'visible'` بينما rAF
  متوقف/مخنوق إلى 0-1fps → الواجهة تتجمد طوال الجولة ثم ترسم كل شيء دفعة واحدة عند
  الاستقرار — بالضبط الشكوى «يعلق ثم يقول كمل». الفرع القديم عالج hidden فقط.
- **الإصلاح**: flush بزمن احتياطي — يُرسل rAF، وإن لم يُستدعَ خلال 200ms يسقط إلى
  setTimeout مباشرة (rAF السليم يلغي الاحتياطي — صفر كلفة إضافية).
- **مراقب الجولة (Turn Watchdog)** كل ثانية، بقرار خالص مُختبر في Node:
  1. إطار معلّق + rAF مُجاعَد → دفع فوري؛
  2. صمت >12s مع مراحل نشطة → كتابة الثواني الحقيقية في الصف («name · waiting 27s»)
     بلا خطوات وهمية وبلا تقدّم مزيّف (بمُقيّد 10s ليكبر العدّاد بصدق)؛
  3. صمت كامل >90s بلا أي نبضة (بايت/قلب/مرحلة) = جمود حقيقي → إحباط بـ **timeout
     قابل لإعادة المحاولة** بدل التوقف الأبدي — ويُميَّز عن «أوقف المستخدم» (stopped)،
     فيرى المستخدم شرحًا صادقًا وزر إعادة المحاولة (`errorStalledEngine`).

## 2) تفكيك stream.ts — مرحلة أولى (بلا تغيير سلوك)
- `streamPhases.ts` جديد: الطبقات الخالصة القابلة للاختبار خارج الصندوق الضخم —
  `deriveStepBudget` (نفس الأوزان حرفيًا) + `evaluateWatchdogTick`/`annotateStalledStages`
  (قرار النبضة) + ثوابت Auto-Continue مصدرًا واحدًا.
- خمسة فواصل معلَّمة داخل streamReply: تجميع الطلب / تحليل البثّ / حلقة الأدوات /
  ما بعد المعالجة / الحفظ — الجانب ذو الأثر الجانبي صار طبقة تنفيذ رقيقة فوق قرارات خالصة.
- اختبارات: `test:v157-phases` (9 فحوص node:test) عبر tests/unit-build.

## 3) عقد نتيجة الأداة v2 — مُتحقَّق على **كل** الأدوات الـ57
- الاختبار الرسمي `test:v157-contract` يبني TOOL_SPECS الحقيقي ويُثبت أن **كل اسم من
  الـ57** يُنتج مظروفًا `{ok, summary, artifact, ms, tokens}` صالحًا في النجاح والفشل
  عبر القمع الوحيد (`capToolOutput(name, serializeForModel(unified))`)، وأن `ms` من
  زمن التنفيذ الحقيقي و`artifact` يلتقط الملف المُسلَّم — 7/7 PASS.

## 4) قوة الأدوات الأساسية (ساعات السور = لا فشل زائف = لا «كأنه معلّق»)
- remote_terminal/remote_python/remote_node من 15s إلى 60s، `git_command` إلى 30s،
  `browser_verify` إلى 45s، `start_app` إلى 30s، والأدوات الميتية
  (tool_search/describe/list_available) إلى 3s فشل سريع. الأداة التي كانت تُقتل
  زمنيًا زورًا كانت تولّد حلقة إعادة محاولة تبدو تعليقًا.

## 5) لوحة الأوامر على صندوق الإرسال (نفس مقاس الصندوق — دقة)
- Ctrl/⌘+K لم يعد منبثقًا عائمًا في وسط الشاشة: يُفتح **ملتصقًا بصندوق الإرسال — نفس
  العرض ونفس الحافتين، ملاصقًا لحدّه العلوي** (نفس لغة @ panel في v1.55). المقاس من
  مستطيل Composer الحقيقي عبر `composerAnchor.ts`، مُقيَّد بالشاشة، مع رجوع تلقائي
  إلى التوسيط في الواجهات بلا صندوق إرسال (صفر كسر).
- قياس فعلي: اللوحة left=482.5/width=736 مقابل الصندوق left=483/width=736، وأسفلها
  فوق حدّه بـ8px — تطابق حرفي.

## 6) اعتماد الخطة بالمربعات (نفس لقطة ChatGPT) + موافقة النظام
- بطاقة الخطة في حالة draft أعيد بناؤها على المرجع: **مربعات اختيار لكل خطوة**
  (النقر على الصف يبدّل)، «Unselect all / Select all»، عدّاد «7/7 selected»، وزر
  **Done** أسود (يتعطّل عند صفر اختيار) — والخطوات غير المحدّدة لا تُنفَّذ أبدًا
  (نفس عقد `approvePlan(editedItems)` بلا أي تغيير في التنفيذ).
- «Done» يسجّل **موافقة نظام** في مركز الإشعارات (نفس بنية موافقات الأدوات) —
  خطوة قابلة للتدقيق في الوقت الحقيقي، بلا حظر ولا تزييف.

## 7) إضافات المطور
- `DesignHarness` (مدخل `#design-harness` فقط): يعرض المكوّنات الحقيقية ببيانات
  عرض للقبول البصري البكسلي — بطاقة الخطة (draft/running)، لوحة الأوامر الملتصقة،
  @ panel، ولوحة المعاينة البيضاء. صفر تأثير على المستخدم العادي.

## الاختبارات
- typecheck ✓ · oxlint ✓ · unit 21/21 ✓ · tools 103/103 (أُصلح تأكيدان قديمان
  كانت تتعارض مع تنفيذ v1.49.0 وتعارض أسماءها) ✓ · v157-contract 7/7 ✓ ·
  v157-phases 9/9 ✓ · release-integrity 134/134 ✓ · build ✓

# 1.56.0 — ستريم صادق بلا تعليق، سطح معاينة واحد، رجوع Chat/Work، وصفحة Skills الجديدة

**التاريخ:** 2026-12-07
**الأساس:** v1.55.0 — لا تغيير في مزوّدي الموديلات ولا في عقود الأدوات.

## 1) «يعلق ثم يقفز كل شي» — جذور التعليق الحقيقية
- **جذر الشبكة**: الـWorker كان يمرّر بث المزوّد بدون أي بايت أثناء صمت موديل التفكير — المتصفح
  يرى اتصالًا ميتًا حتى يضرب مؤقّت الخمول (60s) فينهار الطلب أو يبدو معلّقًا. الآن يُرسل تعليق
  SSE حقيقي `: ping` كل 12 ثانية على المسارات الثلاثة (OpenRouter / Workers AI / proxy) —
  الاتصال يبقى حيًّا فعلًا، ويُوقف المؤقّت عند انتهاء البث.
- **جذر العميل**: مؤقّت الخمول صار مرحلتين — **25s لأول بايت** و**45s أثناء البث** (بدل 60s
  موحّدة)، ورسالة الخطأ تذكر الثواني الحقيقية (first byte / idle) بدل رسالة عامة.
- **نبضة حقيقية في الواجهة**: كل كتابة فعلية للرد تسجّل `streamPulses` (مُهذَّبة 400ms)، وزر
  الإيقاف يعرض الآن «{الوقت} + صامت Ns» من الزمن الحقيقي لآخر حدث — **لا مؤقّت وهمي، لا تقدّم
  مزيّف**، وتُصفَّر النبضة عند نهاية الجولة.

## 2) سطح معاينة واحد في كل المسارات (PreviewSurface)
- لوحتا المعاينة (Artifact و WebProject) كانتا تكرّران منطق التحميل والسكيلتون والشاشة البيضاء
  كلٌّ بطريقته — الآن مكوّن واحد `PreviewSurface` يملك الـiframe، والتحميل الحقيقي (onLoad)،
  والسكيلتون أثناء التحميل فقط، وحالة فشل صريحة بزر «افتح في تبويب جديد» بدل مستطيل أبيض صامت.

## 3) رجوع Chat / Work كقائمة اختيار (مرجع الصورة 3)
- `ModeSelector` جديد في صف أدوات صندوق الإرسال: كبسولة «Gemo Work/Chat ▾» تفتح قائمة فيها
  **Work — For getting work done** و**Chat**، بعنوان ملوّن ووصف رمادي وعلامة ✓ على الصف النشط.
- الحالة الحقيقية من سجل الجلسة (`session.mode`) عبر `setSessionEngineMode`، وللجلسة الجديدة
  تُكتب في المسودّة وتُنقل عند أول إرسال — لا حالة وهمية في الواجهة.

## 4) صفحة Skills بإعادة بناء على المرجع (صورة 2)
- عنوان مركزي + زر بحث دائري يتوسّع إلى حقل، شريط تبويبات (All / Personal / Built-in)، ثم قائمة
  صفوف مسطّحة: أيقونة + اسم + وصف سطر واحد + مفتاح تشغيل على الطرف — بدل شبكة الكروت.
- لم يُضَف تبويبا «Shared with me» و«Workspace» لأن لا مصدر بيانات لهما في المشروع بعد (لا واجهة
  فارغة مزيّفة).

# 1.55.0 — نبضة حياة التنفيذ، لوحة المعاينة الجديدة، فتح + و@ بمقاس صندوق الإرسال، وعقد الأداة v2

**التاريخ:** 2026-12-07
**الأساس:** v1.54.0 — لا تغيير في الـ Worker ولا في مزوّدي الموديلات.

## 1) «يعلّق ثم يقول كمل» — إصلاح من الجذر
- **الجذر**: الأداة الطويلة (`preview_run` حتى 56s، `python_run`، `delegate_task`، `api_request`) كانت
  تكتب صفّها مرة واحدة عند البدء ثم تترك الواجهة بلا أي حدث — العنوان يبقى «Generating response…»
  ثابتًا دقيقة ونصف، ثم تظهر كل النتائج دفعة واحدة.
- **الإصلاح**: مرحلة `tool_execution` تحمل الآن **نبضة حياة** كل ثانيتين بالزمن المنقضي الحقيقي
  (لا تقدّم مزيّف ولا خطوات وهمية)، وتُوقف عند أول حالة نهائية (نجاح/فشل/استثناء/إلغاء).
  الواجهة تبقى حيّة وتُظهر أن العمل مستمر بدل أن تبدو متجمّدة.

## 2) لوحة المعاينة (المرجع الأبيض)
- ثلاث تبويبات (Preview / Edit / Code) أُزيلت من الرأس: صف واحد فيه **اسم الملف** ثم أيقونات فقط —
  تعديل، تبديل الكود `<>`، طباعة، فتح، تحديث، تنزيل، نسخ، إغلاق (بلا تكرار ولا تجميع مزدحم).

## 3) منيو «+» و لوحة @
- كلاهما يفتح الآن **بمقاس صندوق الإرسال نفسه وبمحاذاة حافّته اليسرى**، ملتصقًا بحافّته العلوية
  (8px) — بدل لوحة 300/320px عائمة في مكان مستقل.
- أُضيفت إمكانية `matchAnchorWidth` / `widthFrom` في `useAnchoredPosition`، وتُقاس لوحة @ من
  مستطيل صندوق الإرسال الحقيقي (أُزيل حدّ 260px الأدنى الذي كان يرفعها بعيدًا ويركب على النص).

## 4) عقد نتيجة الأداة الموحّد v2
- كل أداة تُرجع الآن مظروفًا واحدًا `{ok, summary, artifact, ms, tokens}` كسطر JSON قبل نصّها،
  مع الحفاظ على رأس `[tool:… status:…]` (كل المستهلكين الحاليين وضغط السياق بلا تغيير).
- `durationMs` الحقيقي يُمرَّر من المحرك إلى المظروف، و`tokens` بتقدير السياق نفسه.

# 1.54.0 — سايد بار ومنيو الأدوات وكرت الخطة وملفات التسليم بنمط 2026 + إصلاح شريط الخلفية

**التاريخ:** 2026-12-06
**الأساس:** v1.53.0 — لا تغيير في الـ Worker ولا في عقود الأدوات ولا في مزوّدي الموديلات.

## 1) الشريط الجانبي (مرجع ChatGPT)
- «New chat» صار **صفًّا هادئًا** (أيقونة + على اليسار، شفاف، hover فقط) بدل الكبسولة الممتلئة.
- **Recents** عنوان قسم واحد فوق القائمة (المجموعات الزمنية تُرتَّب داخله، بلا عناوين يومية متكررة).
- **أيقونة بحث** في الصف العلوي تفتح لوحة الأوامر مباشرة (⌘K نفس المسار).
- أُضيف مفتاحا i18n: `siderSearch`, `siderRecents` (en + zh).

## 2) منيو «+» (مرجع ChatGPT 2026)
- كل صف: أيقونة **18px بلا صندوق ملوّن** + الاسم بخط عريض + الوصف الرمادي **على نفس السطر**؛
  اللوحة 300px/16px — بدل صفوف بأيقونات 42px ونصّين متراكمين.
- صفر تغيير في السلوك: نفس الأدوات (Upload / Image / GIF / Deep Research / 3D) ونفس لوحة المفاتيح.

## 3) كرت الخطة (Plan)
- من سطر داخل الخط الزمني إلى **بطاقة مستقلة**: اسم الخطة + «n of m complete» + سهم فتح/إغلاق،
  شريط تقدّم رقيق، وقائمة خطوات بدوائر (مفرّغة / حلقة دوّارة / ✓ / ✗) مع وسم الأدوات.
- كل منطق v1.3.0 محفوظ حرفيًّا: Confirmation للموافقة، التعديل، الإلغاء، طيّ المنجز، وعدّاد الإعادة.
- ملف CSS جديد `AgentTracePlan.module.css` — ألوان من توكنات المشروع فقط (لا لون جديد).

## 4) إصلاح «الصندوق الأسود» فوق صندوق الإرسال (جذر)
- حُذفت طبقة `inputContainer::before` بالكامل: كانت مستطيل 56px ينتهي بـ bg-base بنسبة 94% —
  غير مرئي على خلفية مسطّحة، لكنه يصبح **بلوكًا داكنًا بحافة مستقيمة** بمجرد تشغيل Background
  (gradient/glow). صندوق الإرسال نفسه بطاقة معتمة مستقلة، فلا حاجة لأي ستارة.

## 5) كرت ملفات التسليم (مرجع 2026)
- كل ملف صار **بطاقة بذاته**: أيقونة 36px + اسم 14.5px + «النوع · الحجم» + زر **Open** ظاهر دائمًا
  (بدل أيقونات تظهر عند hover فقط)، مع تنزيل بجانبه.
- نفس منطق الفتح: يقرأ أحدث نسخة من مساحة العمل أولًا ثم يرجع لنسخة التسليم.

## 6) توحيد سطح المعاينة
- لوحة المعاينة (Artifacts) ولوحة المشروع الحيّ: **سطح أبيض واحد** بزوايا 10px وظل خفيف داخل حافة رمادية 10px
  (كانت اللوحة الأولى بيضاء والثانية بشبكة خطوط — نمطان لشيء واحد).
- اسم الملف ظهر في رأس اللوحة، وأُضيف زر **الكود `<>`** لتبديل المعاينة/الكود من الرأس.

## التحقق
- `npm run type` نظيف · `npm run lint` 0/0 (321 ملفًا) · `npm run test:unit` 21/21 · `npm run test:e2e` 3/3 · `npm run build` ناجح.
- لقطتا شاشة من خادم التطوير: السايد بار الجديد + منيو «+» الجديد (الثيمين الفاتح والداكن).
- لم يُختبر تفاعليًّا: كرت الخطة وكرت ملفات التسليم (يحتاجان جولة وكيل بحساب مسجّل) — التصميم مطبَّق، والتحقق البصري لهما يحتاج تسجيل دخول.

# 1.53.0 — محرك واحد (الشات والوكيل في محادثة واحدة) + موافقات موحّدة + إعادة تصميم الذاكرة والبحث

**التاريخ:** 2026-12-06
**الأساس:** v1.52.1 — لا تغيير في الـ Worker ولا في عقود الأدوات ولا في مزوّدي الموديلات.

## 1) محرك واحد: القرار من الطلب، بلا اختيار مسبق (بند 13)
- **حُذف مبدّل Chat/Work من الشريط الجانبي نهائيًّا** (`SiderModeMenu` + CSS الخاص به): أمر المستخدم «شات وأجنت في محادثة واحدة بلا اختيار مسبق — القرار من الطلب» و«في السلايدر تزيل تبع اختيار بين Work and Chat». الشعار (`Gemo`) بقي كما هو.
- `engineRouting.ts` أعيد بناؤه: `classifyEngineIntent` تصنيف **حتمي متعدد اللغات** (en/ar/zh) بلا أي استدعاء موديل — أفعال التنفيذ + كائن العمل (ملف/مشروع/صفحة/كود…) + ذكر الأدوات + الأكواد/المسارات + الروابط، مقابل إشارات الشرح/التعريف. النتيجة: مجموع أوزان، والوكيل عند ≥ 3.
- `resolveEngineForTurn` (نقطة القرار الوحيدة في `stream.ts`) صار: override صريح (`@agent` / مدخل 3D / بحث عميق) ← جلسة مثبّتة `agent` ← تصنيف النص. الجلسات القديمة `chat` لم تعد مثبّتة — تتبع الطلب مثل الجلسات الجديدة (`auto`).
- الجلسات الجديدة تُخزَّن `mode: 'auto'`؛ لا شيء في الواجهة يكتب الوضع بعد اليوم.
- عرض الرد: النمط الكامل (خط زمني) يتبع الجولة نفسها (`view.steps`) لا وسم الجلسة — جولة الوكيل داخل جلسة `auto` تُعرض كاملة.
- الاختبارات: 3 اختبارات وحدة جديدة (13/13) تغطي السؤال/الطلب بالعربية والإنجليزية والروابط والمسارات، وأولوية التثبيت والـ override.

## 2) توحيد الموافقات (Tool approval)
- طابور واحد للموافقات المعلّقة: `pendingApprovals()` في `notifications/store.ts` هو القراءة الوحيدة.
- منتقي الموافقات في صندوق الإرسال يعرض الآن **«قيد الموافقة»** بنفس عناصر جرس الإشعارات (اسم الأداة + التفصيل + Approve/Deny) ويقرّر عبر `resolveApproval` نفسها، مع شارة عدد على الزر — لا سطحان منفصلان ولا قراران.
- عنوان واضح لسياسة الصلاحية (`Permission level`) تحت قائمة الانتظار.

## 3) الذاكرة (بند 19) — إعادة تصميم «ما يتذكره عنك»
- شريط حالة حقيقي (مثبَّت / فعّال) + **بحث فوري** + شرائح تصنيف بعدّادات.
- كل بطاقة تحمل سطر منشأ صريحًا: من كتبها (أنت/تعلّمت) · الطبقة المعرفية · كم مرة استُخدمت، وزر **تثبيت** (كان التثبيت في المخزن بلا واجهة).
- نفس الضوابط: Markdown مبسّط بلا HTML، حذف/تفريغ بتأكيد.

## 4) البحث العميق (بند 18) — تحقّق مرئي
- تحت سطر البحث تظهر شارات من بيانات الجولة الحقيقية: عدد المصادر، ما تم印证ه، حالات التعارض، والثغرات — لا أرقام مُختلقة.

## 5) الملف كحيّ (بند 26) — ترقية
- `fileTracker` يحتفظ بآخر 20 كتابة لكل ملف (وقت + حجم) بدل حالة واحدة.
- لوحة الملفات تعرض «N writes» لكل ملف متغيّر وشارة **Living doc** عندما يوجد مستند يتطور بين الجولات.

## التحقق
- `npm run type` نظيف · `npm run lint` · `npm run test:unit` 13/13 · `npm run test:e2e` · `npm run build` ناجح — ثم push ونشر إنتاج.

---

# 1.52.1 — نشر Freebuff Sites: Workers AI اختياري، أصول الـ SPA، تهيئة D1 ذاتية

**التاريخ:** 2026-12-06
**الأساس:** v1.52.0 — لا تغيير في سلوك Cloudflare Workers، فقط قدرة على النشر في بيئات لا توفّر Workers AI ولا توجّه الأصول تلقائيًا.

## Workers AI صار اختياريًا (سبب رفض النشر)
- كان `wrangler.jsonc` يعلن `"ai": { "binding": "AI" }` وكود الـ Worker يفترض وجوده — وFreebuff Sites يرفض نشر أي Worker يعلن Workers AI.
- الآن `Env.AI` اختياري، والربط معلّق في `wrangler.jsonc` بتعليق يوضح كيف يعاد تفعيله. كل مسار يعتمد عليه (Gemo Lite، توليد الصور المدمج) يفحص الربط أولاً ويرد **503 صادقًا** (`model_unavailable`) بدل أن ينفجر على `undefined` — والباقي يعمل كما هو.

## الـ Worker يخدم الأصول (سبب ظهور 404)
- في Workers توجّه `run_worker_first` مسارات `/v1/*` فقط إلى الـ Worker، وكتبقي الأصول للمنصة. المنصات التي تمرّر كل طلب إلى الـ Worker (Freebuff Sites) كانت تحصل على `Not found` لكل صفحة.
- الآن: أي مسار غير `/v1/` يمرّ إلى `env.ASSETS` عند وجود الربط، ومسار عميل غير موجود (SPA route) يُخدَم بهيكل `index.html` — مطابق لـ `not_found_handling: single-page-application` الذي أضفناه أيضًا إلى `wrangler.jsonc`.

## D1 يهيّئ نفسه
- `quota.ts` ينشئ `users` و`usage_daily` بـ`CREATE TABLE IF NOT EXISTS` عند أول استخدام (نفس أعمدة `migrations/0001_init.sql`) — قاعدة بيانات جديدة لم تعد تفشل عند أول فحص حصة. وأي مسار يحتاج قاعدة بيانات بدون ربط `DB` يرد **503 صادقًا** بدل رمي خطأ داخلي.

## سلسلة الأدوات
- `.nvmrc` و`engines.node` إلى **22**: خط نشر المشروع يشغّل `npx wrangler` الذي يرفض Node < 22.12.
- CSP: سماح `https://static.cloudflareinsights.com` لأن منصة الاستضافة تحقن سكربت التحليلات في صفحة الـ SPA (كان يُحجب ويطبع خطأ في الـ console).

## نشر الإنتاج على حساب المالك (workers.dev)
- `npm run deploy` يبني الـ SPA ثم `scripts/deploy-prod.mjs` يشتق إعدادًا مؤقتًا يضيف `"ai": { "binding": "AI" }` (لأن `wrangler.jsonc` يبقى بلا AI كي يقبله Freebuff Sites)، يطبّق migration ثم ينشر. يمرّر `GEMO_VERSION` من `package.json` فـ`/version` يعرض النسخة الحقيقية لا `dev`.
- **إصلاح بعد أول نشر:** `/healthz` و`/version` كانا يرجعان هيكل الـ SPA (200 HTML) لأن Workers يخدم الأصول قبل الـ Worker و`run_worker_first` كان محدودًا بـ`/v1/*` — أضفناهما إلى `run_worker_first`.

## النشر المتحقق منه
- نشر **preview** لمشروع مستقل (لم نلمس موقع محادثة أخرى): `https://gemo-chat-w0nps2-preview.freebuff.site` — مفاتيح Firebase العامة، وMIMO_BASE_URL، وDAILY_TOKEN_LIMIT كمتغيرات، وقاعدة D1 باسم `DB`.
- تم التحقق: الصفحة 200، الأصول المهشّرة 200 بـ`immutable`، `sw.js` و`manifest` 200، مسار عميل عميق 200، `/healthz` و`/version` 200، `/v1/models` 401 بدون توكن، preflight لأصل أجنبي 403، والـ CSP في الـ console نظيفة بعد السماح بسكربت التحليلات.

---

# 1.52.0 — تقسيم سجل الأدوات + اختبارات أمان وتدفّق كامل

**التاريخ:** 2026-12-06
**الأساس:** v1.51.0 — بلا تغيير في أي سلوك مرئي ولا في أي عقد من عقود الأدوات.

## تقسيم الأدوات (بند 4)
- الـ `TOOL_SPECS` كان حرفًا واحدًا بطول ~1,200 سطر داخل `tools.ts`؛ صار ست وحدات مستقلة بحسب النطاق تحت `src/services/agent/tools/specs/`: `web` (4) · `files` (12) · `code` (8) · `media` (13) · `workspace` (10) · `agent` (10) — أي 57 أداة مدمجة.
- نقل ميكانيكي حرفي: لا تعبير تغيّر ولا وصف أداة، و`tools.ts` يركّبها بالانتشار (`spread`).
- **حماية اكتمال وقت البناء**: كل وحدة مكتوبة `Partial<Record<BuiltinToolName, ToolSpec>>` ومعها حارس نوع يسمّي أي أداة تُحذف أو تُنسى — التقسيم لا يمكنه إسقاط أداة بصمت.
- `ToolSpec` انتقل إلى `tools/specTypes.ts` و`DELEGATE_TASK_SPEC` إلى `tools/specs/delegateSpec.ts`، ويُعاد تصديرهما من `tools.js` — كل مستورد قديم يعمل بلا تعديل.
- النتيجة: `tools.ts` من 2,462 إلى ~1,244 سطرًا.

## اختبار التدفّق الكامل (E2E)
- `tests/e2e.pipeline.mjs` يشغّل الوحدات الإنتاجية نفسها على مقبس HTTP حقيقي: عميل OpenAI (`api/openai.ts`) → محلل SSE → محوّل الأحداث → **منفِّذ الأداة الحقيقي** (`write_file`) → إرجاع نتيجة الأداة إلى المزوّد → مجمِّع الرد (`chat/reply.ts`) → العرض (`view.ts`).
- يتحقق أيضًا من: هيدر `Authorization` المُرسل، تجميع `tool_calls` عبر الأجزاء، حجب نصف البث عند الإلغاء (زر Stop)، وتركيب مشروع معاينة حقيقي (`index.html` + وحدة + CSS) بلا مراجع مفقودة.
- `npm run test:e2e`، ومضاف إلى CI.

## اختبارات الأمان (بدل الاختبار اليدوي)
- `tests/security.test.mjs`: يقرأ `public/_headers` ويشتق التحقق من **الكود نفسه** — كل أصل سكربت بعيد مذكور في `src/` يجب أن يكون مسموحًا في `script-src` (إضافة CDN جديد بلا تعديل السياسة تفشل هنا لا في الإنتاج)، مع تأكيد أن wasm/blob workers/إطارات المعاينة و`connect-src https:` ما زالت ممكنة (أي أن CSP لا يعطّل Pyodide أو المعاينة أو مزوّدي المستخدم).
- سجل الوصول: سطر JSON واحد بالحقول المتوقعة فقط، و**لا** توكن/مفتاح/محتوى — يُختبر فعليًا بالتقاط `console.log`.
- CORS: أصل أجنبي مرفوض، ولا `*` كبديل. تحديد المعدل: دور محادثة طبيعي (10 نداءات) لا يُحجب، والرشق يُحجب مع `Retry-After` صادق.

## ما لم يُنفَّذ في هذه النسخة (وسببه)
- **تفكيك `stream.ts`**: الملف كله دالة واحدة `streamReply` بطول ~4,200 سطر تغلق على عشرات المتغيرات الحيّة؛ التقسيم يعني تحويل آلاف الأسطر إلى تمرير حالة صريح — تغيير سلوكي واسع يحتاج فرعًا مستقلًا وسجل انحدار في المتصفح، لا يُنجز بأمان في تمريرة واحدة.
- **تشفير مفاتيح المزوّدين في قاعدة بيانات**: لا توجد مفاتيح على الخادم أصلًا؛ مفاتيح المستخدم تُحفظ في `localStorage` في متصفحه فقط وتُرسل إلى المزوّد مباشرة. التشفير بمفتاح محلي لا يضيف حماية حقيقية (أي XSS يقرأ المفتاح)، والأصل هو طبقة تخزين غير متزامنة موحّدة — مؤجّل مع بند 5.

---

# 1.51.0 — تقوية الأمان والجودة دون أي تغيير في السلوك المرئي (حزمة الأسابيع 1 و4 من خطة المراجعة)

**التاريخ:** 2026-12-06
**الأساس:** v1.50.0 — نفس مسار التطوير، بلا أي نسخة موازية، وبلا حذف أي ميزة مستخدم.

## الأمان (الـ Worker)
- **CORS متسق** (بند 38/98): كان الـ preflight يرد `Access-Control-Allow-Origin: *` لكل نطاق بينما الاستجابات الفعلية بلا CORS إطلاقًا — أي نداء cross-origin يمرّ ثم يفشل بغموض. الآن قائمة سماح صريحة (`ALLOWED_ORIGINS`) والافتراضي same-origin فقط، و`Vary: Origin` على كل استجابة، و`403` لأي preflight غير مسموح — لا `*` في أي مسار.
- **تحديد معدل نطاقي** (`worker/src/rateLimit.ts`، بند 39): نافذة منزلقة لكل هوية — IP قبل أي عمل (حماية الحافة) ثم uid بعد المصادقة (حماية المستخدم من نفسه ومن NAT مشترك)، مع `Retry-After` صادق. القابل للضبط عبر `RATE_LIMIT_PER_MINUTE`.
- **هيدرات تقوية** (بند 40): `nosniff` · `X-Frame-Options` · `Referrer-Policy` · `Permissions-Policy` · `Cross-Origin-Resource-Policy` على كل استجابة API، و`Cache-Control: no-store` على `/v1/*`.
- **CSP للـ SPA** عبر `dist/_headers` (يقرأه Workers Static Assets): سياسة تسمح بما يحتاجه التطبيق فعلًا (blob workers لخادم المعاينة، wasm لمفكّكات three وPyodide، https لمزوّدي المستخدم) وتمنع الحقن (`object-src 'none'`, `base-uri 'self'`, `frame-ancestors`)، مع `immutable` للأصول المهشّرة و`no-cache` لـ `index.html` و`sw.js`.
- **KaTeX**: `trust: false` و`maxExpand` صريحان (بند 41) — المدخلات لا تستطيع استدعاء أوامر HTML؛ mermaid كان `securityLevel: 'strict'` أصلًا.

## الموثوقية والتشغيل
- **`/healthz` و`/version`** (بند 96) بلا مصادقة: أسرع طريقة لتأكيد أن النشر حيّ وبأي نسخة.
- **طلب واحد = سطر سجل واحد** (بند 97): `requestId` من `cf-ray` أو مُولَّد، يُعاد للعميل في `X-Request-Id`، ويُسجَّل `{route, method, status, ms}` كـJSON — بلا أي محتوى محادثة أو توكن.
- **مسارات D1** (بند 22): `migrations/0001_init.sql` ينشئ `users` و`usage_daily` و`feature_flags`؛ قبلها كانت بيئة D1 جديدة تفشل في أول فحص حصة. `npm run db:migrate` محليًا و`db:migrate:remote` للإنتاج.

## الجودة والتنظيف
- **حذف الكود الميت** (بندان 15/16): `AnimatedIcons` و`BotAvatar` و`ui/dropdown-menu` و`config.ts` و`modelSnapshot.ts` و`MyGemo` و`Analyzing` (+ CSS) — صفر مستهلك في التطبيق، وصفحة My Gemo أُزيلت في v1.40.0.
- **إصلاح كل تحذيرات oxlint** (بند 28): هروب غير ضروري في `engine.ts`، فئة أحرف مضللة في `imagePrompt.ts`، `new Array` في `VoiceRecorder.tsx`، سبريد `?? {}` في `anchored.ts`، وهروبان في `jsonRepair.ts` و`moduleBundler.ts` — الآن **0 تحذير و0 خطأ**.
- **CI حقيقي** (بند 59/68): `.github/workflows/ci.yml` يشغّل type → lint → test:unit → build على كل push وPR مع Node مثبّت من `.nvmrc`.
- **اختبارات وحدات** (بند 60/61): `tests/` على `node --test` يترجم الوحدات الحقيقية عبر `tests/unit-build.mjs` — CORS، محدّد المعدل، `jsonRepair`، `tokenEstimator` (10/10 ناجحة، بلا شبكة ولا مفاتيح).
- **`_headers` وmanifest**: أيقونات PWA صارت قابلة للتثبيت (بند 19)، و`lang` الافتراضي في `index.html` صار `en` بدل `zh-CN` الثابت (البند 20 مُطبَّق أصلًا في `App.tsx` عند تغيير اللغة).

## المستندات وتجربة المطوّر
- **README قصير ومنظّم** (بند 69): 88 KB من ملاحظات الإصدارات انتقلت إلى `docs/releases/README-v1.50.0.md`، والجذر الآن: ما هو المشروع، التشغيل، التحقق، البنية، الإعداد، النشر.
- **`package.json`** (بندان 70/71/72): الاسم `gemo-chat` بدل `chat-demo`، الوصف سطر واحد، `engines.node >= 20` و`.nvmrc`، وسكربتات `ci` و`test:unit` و`db:migrate`.
- **`CONTRIBUTING.md`** (بند 74) و`SECURITY.md` (بند 75) و`.env.example` (بند 21) و`.editorconfig` (بند 73).

## الحزمة
- **تقسيم الـ chunks غير المتزامنة** (بند 50): مجموعات `three` و`mermaid` و`katex` و`vendor` بحد أدنى 40 KB — الـ entry الرئيسي يبقى كاملًا (تقسيمه كان سيُسقط React من HTML لأن `HtmlRspackPlugin` يحقن `main` فقط).

## ما لم يُنفَّذ في هذه الحزمة (متعمَّد)
- تفكيك `stream.ts` / `tools.ts` / العشرات من الـ stores (البنود 1، 2، 3، 5، 6، 7، 8، 9، 10، 11، 13): إعادة هيكلة واسعة تحتاج فرعًا مستقلًا واختبارات e2e حيّة، وتنفيذها هنا كان سيخاطر بسلوك موجود.
- تشفير مفاتيح المزوّدين في IndexedDB (بند 37): يحتاج طبقة حفظ غير متزامنة أولًا (بند 5).
- نقل أصول three إلى CDN (بند 49): يكسر العارض ثلاثي الأبعاد دون قياس استهلاكه.

# 1.50.0 — وحدة حالة حية واحدة + إصلاح ربط الحسابات من الجذور + خلفية بلا ضباب ولا خطوط + بطاقات السؤال بنمط Claude + أصوات ألطف + عقد الصور الصادق (Root Rebuild Pass على 1.49.0)

**التاريخ:** 2026-12-06
**الأساس:** v1.49.0 — نفس مسار التطوير، بلا أي نسخة موازية.

## «Generating response…» و«Thinking» صارا سطرًا واحدًا بانتقال تبادل احترافي (لقطة المستخدم: صفا حالة مكدسان)
- **الجذر**: `deriveActivityTimeline` يستثني التفكير من الحقل النشط → الرأس يسقط دائمًا على التسمية العامة «Generating response…» بينما سطر تفكير حيّ يجلس تحته — حالة واحدة معروضة مرتين.
- **الدمج**: التسمية العامة تُبتلع نهائيًا حين يوجد سطر تفكير؛ وسطر التفكير نفسه يحمل الطور بعنوان يتبادل (Thinking ↔ Generating response…) بانتقال مفتاحي ناعم 260ms، وشارة مربعات دوّارة أثناء التوليد، والسطر **قابل للنقر في الطورين** — فتح محتوى التفكير سلوك متسق لا ينقطع (كان النقر متاحًا في Thinking ومقطوعًا في Generating).

## ربط الحسابات من الجذور — رسالة «ربطت» الكاذبة مقتولة (أمر «لما في حساب اخر اجي اعمل ربط بي قيت هوب يقلي انت ربطت»)
- **الجذر**: بعد نجاح `linkWithPopup` كانت الحالة تُحدَّث من لقطة User قديمة ملتقطة قبل العملية — providerData فيها لا يشمل GitHub المربوط حديثًا؛ إن لم يُعَد `onAuthStateChanged` فورًا بقي الزر «غير مربوط» → نقرة ثانية → Firebase يرمي `provider-already-linked` → تُعرض كخطأ «ربطت سابقًا».
- **الإصلاح الثلاثي**: ① التحديث من `UserCredential.user` المُرجَعة + `auth.currentUser` الحية (مسار النجاح، إعادة المحاولة، الاستيلاء، إلغاء الربط — قاعدة واحدة `syncUserFrom`)؛ ② `provider-already-linked` يعالَج كنجاح مع تحديث الحالة (السطر يعرض «مربوط» فعلًا بدل toast خطأ)؛ ③ `account-exists-with-different-credential` يدخل مسار الاستيلاء الرسمي.

## الخلفية: لا شريط داكن ولا ضباب ولا خطوط — والألوان تكمل مع الصفحة كلها (لقطتا المستخدم)
- **الشريط السفلي**: ستارة الإدخال كانت تنتهي بـ bg-base صلب 100% فوق الغسلة الملونة — قطع صارخ. الآن 56px بخمس توقفات والنهاية ممزوجة بـ6% من لون التمييز — الستارة من نفس العائلة اللونية.
- **الضباب العلوي**: ستارة علوية blur 14px + غطاء 78% كانت تُطفئ الغسلة (موجة ضباب). الآن blur 9px بخمس توقفات وغطاء 44%→0% مع tint accent.
- **الاكتمال والخطوط**: أشرطة الغسلة امتدت (42/30% → 58/42%)، ف冒 الـglow كُبِّرت بفوالِق 78–80% (تلاشي أسرع = خطوط تدرّج 8bit)، وhue-rotate نزل 30°→16° (بلا حواف ملوّنة) — الغسلة تغطي الصفحة وتتصل بأركانها.

## بطاقات السؤال بنمط المرجع — وبروح تصميمنا (أمر «نفس إطار و تصميم و لكن طبع بي نفس نمط تميمنا»)
- خيارات بصفوف كاملة مفصولة بخط شعري، كل صف يفتتحه **دائرة مرقّمة** (الرقم هو تلميح لوحة المفاتيح نفسه)، المختارة = دائرة ممتلئة بلون التمييز (✓ للتعدد)، صف «Something else» بالقلم، وتذييل واحد نظيف (Skip + زر أساسي) — صفّا «Or reply directly…» وتلميح المفاتيح المستقلان تقاعدا (النسخة المباشرة عبر Something else).
- بطاقة الاستبيان صارت **تعرض سؤالًا واحدًا** مع ترقيم ‹ n / N › وأسهم RTL-aware، والإجابات باقية لكل سؤال، وEnter ينتقل ثم يرسل.

## أصوات ألطف وأغنى — مفعّلة افتراضيًا بزر واحد (أوامر «sounds حسن و ضيف ادق اخرين مريحيحني» + «خليه sounds في إفتراضي شغال زيله من settings»)
- محرك WebAudio أعيد ضبطه: هجوم خطي 12ms + تحرر أسي (بلا «طقطقة») + طبقة توافقية أوكتاف خفيفة؛ reply = أربيجيو C الكبير الهادئ، sent = صعود G5→D6 ناعم، error = هبوط جيبي مخملي. الافتراضي ON، وزر السماعة الوحيد في شريط الإدخال (Volume2/VolumeX) — لوحة Sounds في الإعدادات تقاعدت مع CSS والمفاتيح الميتة.

## عقد الصور الصادق — «مفيش موديل صور» الكاذبة مقتولة والإرشاد صار حقيقيًا (أمر «لما فعل تبع image … صلح و حدث قويد»)
- **الجذور الثلاثة**: ① كتالوج يصرّح text-only عن موديلات تُطابق بصمة الصور (worker 代理 يسمّي flux/dall-e بنص) لم يعد يسمّم السجل — سجلات metadata-unsupported القديمة تُمسح عند الالتقام، وserver-receipt يظل المرجع الأعلى؛ ② الاكتشاف التلقائي يفحص **كل** المزودين المعدّين (النشط أولًا) لا النشط وحده؛ ③ الاستثناء metadata-only لم يعد يمنع بصمة id (جرّب → أثبّت → استثني إذا فشل فعليًا = حلقة ذاتية الشفاء).
- **قسم Image Model عاد حقيقيًا**: مزود/موديل بالاختيار + زر **Test** يولّد صورة اختبار فعلية ويكتب الإيصالات (نجاح = confirmed يختارها الطبق التلقائي أولًا؛ فشل = استبعاد مُقاس) — الرسالة الإرشادية صارت قابلة للتنفيذ حرفيًا.

## Provider أنظف وأقل كلام + Custom Instructions أرقى
- نصوص المسارات والتلميحات اختُصرت (Custom/Catalog/Auth chip/URL/Model hint — عربي وإنجليزي و中文)؛ Custom Instructions: أيقونة قسم موحّدة، شبكة الشخصيات تصفو (الوصف للبطاقة المختارة فقط)، حلقة تمييز.brand للمختار، حلقات تركيز أنعم، وبطاقة معاينة بإطار شعري.

## بوابة الجودة
TypeCheck صفر أخطاء، oxlint صفر أخطاء، build نظيف؛ golden 22/22، chat-intel 17/17، prompts 69/0، security 23/23، governance 70/70، rootfix 36/36، preview 43/43، media 40/40، reliability 51/51، autonomy 53/53. النشر الحي: gemo-ai.imanticresearch.workers.dev.

# 1.49.0 — عقد التنفيذ الصادق + اقتصاد التوكن بنظام Claude + توحيد الصلاحيات من الجذور + بناء المعاينة والتفكير و Add Provider من الجذور (Root Rebuild Pass على 1.48.7)

**التاريخ:** 2026-12-06
**الأساس:** v1.48.7 — نفس مسار التطوير، بلا أي نسخة موازية.

## «يقول سينفذ ولا ينفذ» مُقتول من جذريين — عقد حزام الأدوات + مصنف نية بحث حقيقي (لقطتان حيتان من المستخدم)
- **الجذر الأول (النموذج لا يرى قدراته)**: كل جولة تحمل الآن **RUNTIME TOOL BELT** — قائمة قدرة مولّدة من الأدوات المُعلَنة فعلًا لهذه الجولة (`runtimeCapabilityNote` في engine.ts، تُحقن كذيل system ديناميكي): ما في القائمة ينفَّذ فورًا بأداة (لا سرد قبل التنفيذ)، وما خارجها **يُمنع وَعدُه أو سرده أو محاكاته** صراحةً، ومع صفر أدوات يُقال للنموذج مجازًا: «لا بحث ولا تنفيذ ولا كتابة ملفات هذه الجولة — اطلب @deepresearch أو المرفقات». لقطة «I'll search for information…» ثم الصمت بلا أدوات صارت مستحيلة بنيويًا.
- **الجذر الثاني (المصنّف يفوّت البحث الشائع)**: طبقة أفعال بحث عارية جديدة في `intentClassifier` — «ابحث/أبحث عن X» و«Search about X / google X / look up X» وأسئلة أحدث الموديلات/الإصدارات ونتائج المباريات — جولة «Search about chat pgt. New model 2026» تُعلن `web_search` الآن وتُنفَّذ فعلًا. المجموعة الذهبية كما هي: **17/17 إيجابيات وصفر إعلان زائف** في السلبيات.

## اقتصاد التوكن بنظام Claude الحديث — «هلا» تعود إلى مئات التوكنات لا آلافها (أمر «إستهلاك توكن ليش في كل إرسال تستهلك input 5000 token»)
- **جذر 5000-tokens مُقتول**: `memoryContext` لم تعد تقلب الجولات البسيطة إلى النظام الكامل (كانت أي ذاكرة مطابقة تُشعل FULL ~5K+ حتى لـ«هلا»). الجولة الخفيفة الآن: **685 توكن إجمالًا** (قياس الأداة الرسمية للسلسلة العربية النموذجية؛ الهدف < 1200) والنظام الكامل 4324 (كان ~5300).
- **بادئة ثابتة قابلة للتخزين المؤقت (prefix caching)**: RESPONSE SHAPE انتقل من النظام الثابت إلى الذيل الديناميكي — البادئة الثابتة لا تتغير بايتًا بين الجولات فتضرب كاش المزوّد، والشرائح المتغيرة تُحقن بعده؛ عقد Slide Deck (~440 توكن) لم يعد يُدفع إلا في جولات نية العرض التقديمي.

## الصلاحيات موحّدة من الجذور — صفر أدوات يتيمة وصفر تخطٍّ للأرضية الصلبة (أمر «توحدي مسار صلاحيات و عمل حدثه فيها مشكاكل قديمه تأثر في تبع tool approval»)
- **تسع أدوات يتيمة دخلت السجل**: project_analyze / task_context / change_impact / verify_edit / browser_verify / start_app / process_list / process_kill / **remote_execute** — كانت بلا إدخال سياسة فترجع `getToolPolicy` على المجهول **allow من فشل-مفتوح** (process_kill وremote_execute ينفذان بصمت في Standard وبلا سطر إعدادات!). الآن: التحليلي القرائي = allow، وstart_app/process_kill/remote_execute = **ask**؛ وremote_execute أُضيف إلى `ToolKey` نفسه.
- **الأرضية الصلبة مستقلة عن الوضع**: حماية delete_file/process_kill/api_request/remote_*/git_command (وMCP وhardAsk) انتقلت من فرع Full فقط إلى مسار القرار الواحد — Standard لم يعد يتخطاها بصمت، وإعفاء GET/HEAD لـapi_request يبقى عند المستدعي.
- **افتراض واحد لا اثنان**: سقوط `migratePermissionMode` يعود إلى `DEFAULT_MODE` بدل نصّ 'full' ثانٍ (كان من حفظ إعدادات المحرك يومًا يحصل صمتًا على Full والتثبيت النظيف على Standard).
- **توقيع واحد في كل المواقع**: كل استدعاءات `resolvePermission` (بوابة التنفيذ، إعادة التحقق بعد الموافقة، تصنيف الدفعات، طبقات الإعلان، الباحثون، MCP، الوكلاء الفرعيون) تمرر `toolOrigin` صراحة؛ وطبقة المنفّذين تعامل `approve` كرفض (لا مسار ثانٍ يتخطى الموافقة) مع بوابة kind صحيحة (terminal لا تُقيَّم بسياسة run_js).

## المعاينة من الجذور — لا أبيض ولا سكيلتون عالق ولا اهتزاز (أوامر «preview شوف كيف مخرب و مايضهر انميشين و سكيلتون و كيف يضهر ابيض … رندر قليتش»)
- **الجذر الأبيض أثناء البث**: السكيلتون يُمسِك حتى ظهور **جسم قابل للعرض** في المستند (`docHasRenderableBody`) — كان أول onLoad لهيكل `<head>` فارغ يُسقطه فيبقى المستخدم على مستطيل أبيض طول البث؛ وبعد الجاهزية 260ms تلاشٍ أنيق مع بدء الإطار تحته.
- **قناة إيقاع واحدة للتحريف**: تدفّق مراجعة الـAI (Canvas Edit) يمر الآن عبر قناة liveStreaming نفسها (450ms) — كان كل delta يُعيد تحميل الـiframe بالكامل (وميض أبيض + تصفير تمرير + إعادة تشغيل سكربتات).
- **Live Project بلا تذبذب**: بناء الملفات لا يفكّ الـiframe بعد الآن — آخر صفحة جيدة تبقى مرئية تحت السكيلتون حتى التجميع الجديد؛ كشف blur 7px/480ms أصبح 2.5px/360ms ويُعرض مرة واحدة عند أول جاهزية؛ blobs كل تجميع تُحرَّر (`releaseProjectBlobs` — كان تسريبًا تراكميًا)؛ والمشروع بلا HTML يُظهر حالة «لا شيء للمعاينة» صادقة بدل سكيلتون إلى الأبد.
- **Runtime الشرائح لا يخفي صفحات البريء**: مطابقة class tokens بدقة (slide / swiper-slide، لا slideshow ولا slide-in) + إخفاء `.slide` معلَّق على `html.gemo-deck-on` الذي يضيفه السكربت بعد تأكد الـdeck — فشل السكربت = محتوى ظاهر طبيعيًا لا صفحة سوداء.

## Add Provider: مسارَان فقط — Custom provider و Catalog (أمر «عيده تصميم كامل من جذور في واجه و نضام اعمل فيه فقط custom provider and catalog … نفس نمط مشروعنا تصميم»)
- **مسار Custom provider**: الاسم + العنوان + المفتاح + **حقل Model ID اختياري** يُثبَّت فور الحفظ كافتراضي محادثة (بلا انتظار /models)؛ **مسار Catalog**: دليل 100+ بالبحث والفئات، والاختيار يملأ الحقول ويحمل لقطة الموديلات ووصلة «Get API key» من keyUrl الخاص بالمزوّد.
- المسارات الخمسة القديمة (OpenRouter/Claude/Intern/…) حُذفت من الجذور — الدليل نفسه يغطيها؛ شريحة نمط المصادقة التلقائي (x-api-key ↔ Bearer) و«Change path» الذي لا يفقد مدخلاتك بقيتا كما هما؛ شبكة البطاقات عمودان على الشاشات الكبيرة وعمود واحد على الهاتف.

## صندوق التفكير أرقى وأنقى (أمر «ترقيه و تحديث تصميم اكثر رقي لي صندوق تفكير Thinking خليه نقي و مافيه مره تشويش»)
- مؤقّت حي «Thinking · Ns» أثناء التفكير نفسه (كان يظهر بعد انتهائه فقط)؛ فتح/طي بانتقال شبكي ناعم 240ms (grid 0fr↔1fr، يتوقف مع motion-off)؛ جسم المحتوى على ريل شعري رفيع يربطه بالسطر (منطقي الاتجاه — RTL يتبع تلقائيًا) مع تلاشٍ خفيف عند حافة التمرير؛ سطر الشرح inline بعد العنوان فلا يقفز التخطيط عند اختفائه؛ و`thinking.markdown.css` الميت حُذف.

## بوابة الجودة
TypeCheck صفر أخطاء، oxlint صفر أخطاء، build نظيف؛ golden traces **22/22**، chat-intel **17/17**، security-permissions **23/23**، governance **70/70**، rootfix **36/36**، reliability **51/0**، media-quality **40/0**، preview **43/0**، autonomy **53/0**، policy **25/0**، tools2 **71/0**. النشر الحي: `gemo-ai.imanticresearch.workers.dev`.

# 1.48.7 — OpenRouter المزوّد الحي لـ Gemo Free و Super Gemo + إحياء لون الخلفية والـ Accent وتموّج الشات + إعادة بناء Add Provider من الجذور + وحّد نتائج البحث (Root Rebuild Pass على 1.48.6)

**التاريخ:** 2026-12-06
**الأساس:** v1.48.6 — نفس مسار التطوير، بلا أي نسخة موازية.

## OpenRouter هو المزوّد الفعلي الآن — Gemo Free و Super Gemo على سلاسل نماذج مجانية مُختبَرة حيًا (أمر المستخدم «رح نغير دعم gemo Claude لي هذه موقت لي تبع OpenRouter … ادعم فقط و شغل في gemo flash and gemo Max غير تسميه Gemo Max = Super Gemo and Gemo flash to Gemo Free و هوا Gemo Free رح نستخدم فيه تبع OpenRouter free model و اختبر قبل ماتضيف»)
- **الاختبار قبل الربط (2026-12-06، القاعدة الذهبية «اختبر قبل ماتضيف»)**: مفتاح المستخدم نفسه — `GET /api/v1/models` → **200** بـ 432 نموذجًا (12 مجانيًا)؛ `GET /api/v1/key` → `is_free_tier: true` (حصة اليوم المجانية 50 طلبًا)؛ `POST /chat/completions` على كل عضو سلسلة → **200** + رد حقيقي + `cost: 0`؛ البث `stream:true` → SSE سليم؛ مهيّئ CORS `OPTIONS` → **204** + `access-control-allow-origin: *` (يعمل حتى مباشرة من المتصفح). `scaledown/toolcall:free` مرفوض من السلاسل (يرفض طلبًا بلا `tools`)، ونماذج Claude المدفوعة ترجع 402/403 (لا رصيد/منطقة) — فالسلاسل كلها مجانية مُثبتة.
- **التسمية الجديدة من الأمر المباشر**: `gemo-flash` → **Gemo Free** (سلسلة سريعة: nemotron-3.5-lightning / ernie-5.5-flash-preview / particle-1 / flint-v1.1 / gemma-4-31b / lfm-3-1.7b)؛ `gemo-max` → **Super Gemo** (سلسلة الأقوى: nemotron-3-ultra-550b-a55b / nemotron-3.5-super-vl / ernie / particle). المعرفات القديمة (gemo-flash / gemo-max / mimo-*) تبقى مقبولة وتُوجَّه لنفس السلاسل — الجلسات القديمة لا تنكسر، ومحدّد الموديل يُظهر الاسم الجديد فورًا.
- **المفتاح في سرّ الـ Worker حصراً**: `OPENROUTER_API_KEY` سر جديد — لا في الكود ولا في الواجهة ولا في أي log؛ MiMo يبقى مسار تدهور رشيقًا عند غياب السر (ولحظة تجديد مفتاح Token Plan تعود بنقرة `wrangler secret put` بلا تغيير كود).
- **السلوك من الجذريين**: السلسلة تُدَبَّر على أخطاء المزوّد القابلة لإعادة المحاولة (403/404/408/429/5xx + أجسام 200 الحاملة خطأً) حتى أن يجيب عضو؛ **آخر خطأ حقيقي يُعرض بصده** عبر مُصنِّف `provider_*` الموجود — لا تبديل صامت ولا «خطأ شبكة» كاذب، و401 يوقف فورًا (مفتاح مشترك لا يصلحه تجريب موديل آخر).
- **ترجمة السلك (الواجهة تتكلم لهجة DeepSeek/OpenAI)**: `delta.reasoning` من OpenRouter → `reasoning_content` — كتل **التفكير (Thinking) تُبَث** في واجهة Gemo كما هي دون أي تغيير في العميل؛ `model` في كل إطار يُعاد كتابته للمعرف العام (المعرفات الداخلية لا تصل للمستخدم أبدًا)؛ `usage:{include:true}` في البث لتبقى الحصة اليومية محسوبة على الاستهلاك الفعلي لا تقديري.
- **سقف ذكي للتفكير في Gemo Free (كفاءة التوكن، أمر «حسن كمان طريقه و كفائه إستهلاك توكن اكثر ذكاء»)**: كل أعضاء السلاسل نماذج مُفكِّرة — عند غياب اختيار المستخدم يُحقن `reasoning:{max_tokens:400}` لمسار Gemo Free فقط (مُثبَت حيًا: الطلب ينتهي `finish:stop` **مع المحتوى** — بينما `effort:'low'` يتجاهله Nvidia و`exclude:true` يحرق الميزانية كاملة في تفكير مخفي). Super Gemo يبقي التفكير العميق كاملًا، واختيار المستخدم الصريح (زر Thinking / `reasoning_effort`) يُحترم كما هو.

## لون الشات عاد حيًا — خلفية أوضح + تموّج فعلي + قتل «تباهّت» السايد بار مع تغيير Accent من الجذر (أوامر المستخدم «تبع Background و Accent color صار خافت في شات … وضح اكثر لون ليش خافت هيك … مافي انميشين تموج … صلح تباهت موجود في سايد بار لما اغير Accent color»)
- **الشدّة رُفعت درجة كاملة**: متغيّرا `--gemo-bg-accent-wash/glow` من 10/12% (فاتح) و16/18% (داكن) إلى **22/26%** و**30/34%** — التدرّج والهالات تُقرأ فعلًا في الشات، وتبقى تحت طبقة النص.
- **طبقتا تموّج جديدتان** (`bgLayerWaveA/B` في App.module.css): قمتان ضخمتان تتحركان **بالتضاد** (A يمين-أسفل، B يسار-أعلى) مع `hue-rotate(30deg)` للثانية — لون مجاور من نفس الـ Accent = إحساس لوني مزدوج حيّ؛ كله transform على GPU (صفر إعادة رسم)، يتوقف مع Motion Off وReduce Motion، ويظهر في وضعَي gradient وglow.
- **جذر «تباهّت» السايد بار مُقتول**: نص صف الجلسة النشطة كان يقرأ `--dsw-alias-brand-primary-invert` — تحت Accent الأزرق هو blue-600 (مقروء)، لكن تحت البنفسجي/الأخضر/الأحمر صار **#ffffff**: نص أبيض على غسلة accent بـ16% شفافية في الثيم الفاتح = سطر شبه مخفي (لقطة المستخدم). الجديد: متغيّر مخصص `--dsw-specific-sidebar-nav-item-active-text` (فاتح = نص الـ Accent الداكن، داكن = أبيض) + رفع شفافية الخلفية النشطة (فاتح 0.16→0.2، داكن 0.2→0.26) — أي Accent يبقى واضحًا.
- **بطاقة الأسئلة السريعة صارت متمازجة مع الشات** (الصورة الملحقة بالدائرة الحمراء): القالب الأبيض/الداكن المعتِم حل محله **غسلة Accent شبه شفافة** (تدرّج 8%→4% من لون الـ Accent فوق خلفية الشات نفسها) بحدّ accent خفيف وظل لوني هادئ — موجات الخلفية تمرّ خلفها فعلًا، والحقول والخيارات بحدود accent شفافة بنفس اللغة.

## Add Provider مُعاد من الجذور — خمس مسارات دقيقة وحقول حرّة دائمًا (أمر المستخدم «صلح تصميم عيده من جذور رقي و صلح بي دقه مسارات … تراه فيي اختار فقط ممن موجود او اعمل تبع custom»)
- **مسار OpenRouter أولًا** (التنفيذ المؤقت لأمر استبدال كلاود): اسمه ورابطه `https://openrouter.ai/api/v1` ووصلة «Get API key» إلى كونسول OpenRouter — مُختبَر حيًا بالكامل (أنظر أعلاه).
- **ثلاث خطوات بلا التباس**: (1) «Choose a path» = خمس بطاقات (OpenRouter / Claude / Intern AI / **Catalog 100+** / Custom)؛ (2) «Fill the details» = Name / Base URL / API Key — **الحقول الثلاثة قابلة للتعديل في كل المسارات** (الاختيار المسبق يعبّئ فقط ولا يقفل شيئًا)؛ (3) Catalog مسار مستقل — البحث الفوري والفئات الخمس، والنقر على مزوّد يعبّئ ويسقط في خطوة الحقول مباشرة.
- **شريحة نمط المصادقة الذاتية**: قراءة المضيف من الـ Base URL — `api.anthropic.com` → شريحة «x-api-key + anthropic-version» بلون Anthropic البرتقالي، غيره → «Bearer token» بلون الـ Accent — المسار الصادق المعروض لا المُخمَّن.
- **«Change path» في كل لحظة**: العودة لاختيار المسار لا تمسح ما كتبته؛ زر الحفظ معطّل حتى تُختار مسارًا في وضع الإضافة؛ لقطة نماذج الكتالوج تُحمَّل بأي مسار إذا طابق الـ Base URL أحد المزوّدين المعروفين (كانت حكرًا على مسار custom فقط).

## نتائج البحث لوحة واحدة — أسلوب Qwen فقط، وأبحاث Deep Research تُبثّ فيها حيًّا (أمر المستخدم «تبع search results ليش في زوز صلح خلي فقط تبع اللي نفس تصميم Qwen ai search ui خليها اما اخر زيلها»)
- **الازدواج مُقتول من الجذر**: مكوّن ResearchPanel بحالته وCSS له **حُذف بالكامل** — لم يعد يظهر لوح مصادر ثانٍ أثناء Deep Research؛ اللوح الوحيد هو SearchPanel بمنزلقة Qwen (بطاقات favicon + عنوان + مقطع) وقائمة المصادر تحتها.
- **الإبثّ الحي داخل لوح Qwen**: عند بدء Deep Research يُفتح اللوح تلقائيًا (`research:<id>`)، وكل `web_search` من الباحثين المتوازيين يدفع مصادره (مُنقّاة من التكرار بـ URL، مرقّمة) إلى نفس اللوح لحظيًا؛ صف الحالة المضغوط في الشات (GemoActivityTimeline ResearchRow) نقرته يفتح اللوح نفسه — لا لوح ثانٍ بأي شكل.

## البحث بلا تفعيل Deep Research — أدق وأسرع، بنظام Claude/ChatGPT (أوامر المستخدم «استعمل نفس نظام لي مستعمل عند كلاود و شات جيبتي جيب اوراق بحثيه و هل تولز … لما قله من غير مافعل deepResearch هل يشتغل صلح يقدرويبحث من غير تفعيلها لكن بي دطريقه تصير ادق و اسرع … حدث hook and guide and prompt»)
- **مُصنِّف النية كسب ثلاث إشارات جديدة** (بدون أي استدعاء نموذج — صفر تكلفة إضافية): ① **بيانات لحظية**: تقاطع «أخبار/عاجل/الطقس/درجة الحرارة/نتائج المباراة/أسعار/سعر/سوق الأسهم/العملات/البيتكوين/الذهب» مع «اليوم/الآن/حالي/هذا الأسبوع/محدث» (وأخواتها الإنجليزية والصينية) → نية web بثقة 0.75؛ ② **أوراق بحثية**: «ورقة بحثية/بحث علمي/دراسة علمية» و«research paper/arxiv/journal» → 0.7؛ ③ الطرق الصريحة القديمة باقية بأعلى ثقة 0.85. **المجموعة الذهبية كاملة 17/17** — صفر إنذار زائف على الأسئلة المعرفية المحايدة (test-chat-intel.mjs).
- **ماذا يعني عمليًا**: سؤال عادي «ما سعر البيتكوين اليوم؟» أو «ابحث لي عن أوراق بحثية عن التحول الرقمي» يفتح تلقائيًا الأدوات الخفيفة (web_search + read_link ضمن CHAT_CORE_TOOLS) — نموذج يبحث من تلقاء نفسه في جولة واحدة خفيفة **أسرع** من استطلاع كامل **وأدق** لأن السياق كله سؤالك مباشرة؛ وDeep Research يبقى كما هو عند التفعيل الصريح.
- **قناة الأوراق الثانية OpenAlex**: 250+ مليون عمل علمي، CORS مفتوح بالكامل، بجانب Crossref (11 محركًا متوازيًا الآن)؛ رقم الاقتباسات في المقطع يساعد الباحثين على اختيار الأوراق عالية التأثير؛ عند الضغط يفشل بصمت (Crossref يغطي) — لا أوراق مُفبركة أبدًا.
- **كفاءة التوكن من الجذريين (أمر «حسن كمان طريقه و كفائه إستهلاك توكن اكثر ذكاء»)**: ميزانية المخطِّط 4000 → **2500** (خرجه مصفوفة ≤8 استعلامات ≈200 توكن — الفائض كان يُحرق في تفكير طويل بلا ناتج)، المُتحقِّق 3000 → **2200**، وحزمة المصادر في سياق الكتابة مقصوصة إلى **Top 14** (الأكبر: 30+ مصدر × 300 حرف كان يُحقن بلا داعٍ — البقايا تظهر كاملة في لوح البحث ولا تدخل النموذج).
- **تحديث الـ prompt/hook/guide**: المخطِّط يوجَّه لإضافة استعلام واحد باتجاه الأوراق للأسئلة العلمية؛ METHOD الباحثين توجَّه لتفضيل `.edu/.gov` والمجلات العلمية على المدونات المجمِّعة في الادعاءات العلمية والطبية.

## البث لكل الموديلات + أنميشن أدق للنماذج السريعة (أوامر المستخدم «دعم stream to all Model output احترافي و انميشين دقيق لي نماذج تبع فلاش … حسن تصميم ضهور نص»)
- **البث فعّال لكل مخرجات الموديلات**: OpenRouter (جديد — مع ترجمة التفكير)، Workers AI (Gemo Lite)، والمسار المباشر — كلها SSE موحّدة بلغة OpenAI؛ والنماذج المُفكِّرة تُظهر Thinking ثم النص من غير أي سطر كود في العميل.
- **إيقاع الإفراج الحرفي مضبوط للسريع**: الأساس 2–8 → **3–10 حرف/إطار** (≈90–300 حرف/ثانية) وعتبة اللحاق 480→360 (÷14) — Gemo Free يبثّ فوريًا بلا تأخّر محسوس، والبطيء يبقى مصفوفًا بلا قفزات.
- **ظهور النص أنقى**: بداية كتلة جديدة blur 1px→**0.7px** وopacity 0.12→**0.18** (أقل شبحًا، أوضح قراءة)، وضباب ذيل البث 3.5px→**2.6px** — التدرّج الجميل باقٍ والكلمات الأخيرة قابلة للقراءة.

## الاختبار (كل شيء فعلي على الكود والنشر — لا يكفي نجاح البناء)
- TypeCheck صفر أخطاء · oxlint صفر أخطاء (بعد تنظيف التحذير الوحيد في الكود المعدّل) · Build production سليم · **المجموعة الذهبية لمصنّف النية 17/17** بعد إضافة القواعد الجديدة (صفر إنذار زائف) · gold traces 22/22 · prompts 69/69 · core 51/51 · policy 25/25 · tools 103/103 — **287 تأكيدًا، نسبة النجاح 100% (فوق عتبة 90% المطلوبة)**.
- 12 اختبارًا حيًا مباشرًا على OpenRouter بمفتاح المستخدم (نتائج منقّاة من أي مفاتيح): كتالوج 200 · معلومات المفتاح 200 (free tier، حصة 50 طلب/يوم مجانية) · رد حقيقي على **كل عضو** في السلسلتين (cost=0) · بث SSE · مهيّئ CORS 204 · سلوك 402/403 للمدفوع موثّق (سبب بقاء السلاسل مجانية).
- **النشر والتحقق الحي على gemo-ai.imanticresearch.workers.dev (Version `eff2c00f`) بحساب Firebase تشخيصي أُنشئ ثم حُذف**:
  1. `GET /v1/models` → الكتالوج الجديد: **gemo-free | Gemo Free · super-gemo | Super Gemo · gemo-lite · gemo-image · gemo-image-pro**.
  2. `POST /v1/chat/completions` gemo-free → **200** رد حقيقي `GEMO_FREE_OK` + استخدام مُسجَّل؛ بالعربية «ما عاصمة تونس؟» → «عاصمة تونس هي تونس.».
  3. super-gemo → **200** `SUPER_GEMO_OK`؛ سؤال 17×23 → تفكير 128 حرفًا + محتوى «391» (التفكير الكامل محفوظ للمستوى الأعلى).
  4. **المعرّف القديم `gemo-max` → يعمل ويُعاد كتابته للمعرف العام `super-gemo`** (الأسماء الداخلية للسلسلة لا تصل للعميل).
  5. **بث gemo-free**: إطارات تفكير مُترجمة إلى `reasoning_content` + محتوى نصي + `finish:stop` + إطار usage + `[DONE]` — **صفر مفاتيح `reasoning` خام** بعد الترجمة.
  6. **سقف التفكير لـ Gemo Free مثبت حيًا**: `reasoning:{max_tokens:400}` عند غياب اختيار المستخدم — الطلب ينتهي `finish:stop` **مع محتوى** (بينما `effort:'low'` يتجاهله Nvidia و`exclude:true` يحرق الميزانية كاملة في تفكير مخفي — كلاهما مستبعد بالتجربة).
  7. gemo-lite (Workers AI) → رد حقيقي؛ توكن تالف → **401 `auth_session`** (فصل الجلسة عن المزوّد سليم)؛ `GET /v1/quota` → الاستهلاك الفعلي مُسجَّل (1116 توكن عبر 6 طلبات).
  8. SPA المنشور يحمل علامات 1.48.7 (`bgLayerWave` / `Super Gemo` / `Gemo Free` / `pcOpenRouterPreset` — 4/4) و`dist/index.html` يحمل `1.48.7`.
  9. حساب التشخيص حُذف بعد الاختبار (دورة نظيفة).

---

# 1.48.6 — قتل «Network Error. Please check your network status» في Add Provider من الجذر + إعادة تحقق كاملة من دمج MiMo بالتوثيق الرسمي (Root Cause Fix على 1.48.5)

**التاريخ:** 2026-12-06
**الأساس:** v1.48.5 — نفس مسار التطوير، بلا أي نسخة موازية.

## جذر «Network Error» في زر Test: CORS ليس عطلاً شبكة — أثبتّه اختبار حي وأُصلح من الجذريين (أمر المستخدم «تصميم add provider في مشاكل Network Error. Please check your network status … اصلح مشكله بي دقه»)
- **الدليل الحي (2026-12-06)**: `api.anthropic.com` يرد **403 على كل OPTIONS preflight** بلا أي هيدر CORS — طلب المتصفح المباشر لا يخرج من الصفحة أصلاً، فيُقرأ خطأً كـ«انطة شبكة» رغم أن الخدمة متاحة والمفتاح سليم. المقابل: `discovery-api.intern-ai.org.cn` يرجع 200 مع `access-control-allow-origin` (يعمل مباشرة)، و`token-plan-sgp.xiaomimimo.com` يرجع `access-control-allow-origin: *`.
- **Worker جديد** `POST /v1/provider-test` (محمي بمصادقة Firebase): ينفّذ الاختبار **من جهة السيرفر** — `GET {base}/models` بأسلوب المصادقة الصحيح لكل مضيف (`x-api-key + anthropic-version` لمضيفات Anthropic، و`Authorization: Bearer` لبقية OpenAI المتوافقة)، وعند 404/405 ينتقل إلى مسبار `chat/completions` يقرر المصادقة وحدها، ووضع `models` يعيد قائمة الموديلات لتحديث الاكتشاف بلا CORS أيضاً.
- **حراسة صارمة**: https فقط، مضيف عام فقط (يُرفض IP literal وlocalhost و.local و.internal وبيانات الدخول المضمّنة)، جسم استجابة المزوّد يُنقّى من أي شبهة مفاتيح (`tp-*/sk-*/Bearer *`)، مفتاح المتصل يُستخدم في طلب واحد واحد ولا يُخزّن ولا يُسجّل ولا يُعاد.
- **الواجهة**: `verifyProvider` و`refreshProviderModels` صارا **الوكيل أولاً** عند تسجيل الدخول (Gemo Cloud يظل مباشراً لأنه هو الـWorker نفسه)، والاتصال المباشر يبقى حلّة لغير المسجلين. وعند كشف CORS من جهة المتصفح يظهر نص صادق جديد `providerTestCorsBlocked` («المزوّد حجب الطلب قبل خروجه من المتصفح (CORS) — قد يكون المزوّد متاحاً تماماً ومفتاحك صالحاً. سجّل الدخول إلى Gemo Cloud ثم اختبر ثانية…») بدل «Network Error» الكاذبة.

## إعادة تحقق كاملة من دمج MiMo حسب التوثيق الرسمي (أمر المستخدم «لا تستنتج أن المفتاح ملغى من 401 وحده»)
- **التوثيق الرسمي** (mimo.mi.com): كلا الهيديرين صالحان رسمياً — `api-key: $MIMO_API_KEY` أو `Authorization: Bearer $MIMO_API_KEY`؛ مضيفات Token Plan هي `token-plan-{cn,sgp,ams}.xiaomimimo.com/v1`؛ صيغة مفتاح خطة التوكن `tp-…`؛ ومفتاح Token Plan «متاح فقط ضمن فترة صلاحية الباقة» ويمكن «إعادة ضبطه من صفحة Token Plan» (إعادة الضبط تُبطِل القديم).
- **المفتاح المرفق سليم بنيوياً**: بادئة `tp-` + 48 حرفاً أبجدياً رقمياً بلا أي فراغات أو نقص.
- **8 اختبارات حية مباشرة على المزوّد** (حُذفت أي بيانات سرية من النتائج): `POST /v1/chat/completions` بالهيديرين منفصلَين على `token-plan-sgp` بالموديل الموثق `mimo-v2.6-flash` → **401** `{message:"Invalid API Key", param:"Please provide valid API Key", code:"401", type:"invalid_key"}` في المرات كلها؛ و`GET /v1/models` بالهيديرين → **401** نفسه؛ و`token-plan-cn` و`token-plan-ams` والمضيف `api.xiaomimimo.com` (الدفع حسب الاستهلاك) → **401** نفس الشكل حرفياً. **النتيجة المثبتة**: ليست مشكلة هيدير، ولا مسار، ولا منطقة، ولا خلط `sk-` — النظام المصادق في Xiaomi لا يتعرف على قيمة هذا المفتاح في أي منطقة من أي المضيفين؛ وبموجب التوثيق (الصلاحية ضمن فترة الباقة / إعادة الضبط تُبطل القديم) فالتفسيران الوحيدان هما انتهاء فترة الباقة أو أن المفتاح أُعيد ضبطه ووُلد مفتاح جديد (أو نُسخ ناقصاً لحظة الإنشاء). فحص الاشتراك/الحصة نفسها لا يوجد له endpoint عام بمفتاح `tp-` — يُتحقق منه من صفحة Token Plan في الكونسول فقط.
- **الأسلاك على الـWorker سليمة ومؤكدة**: سر `MIMO_API_KEY` موجود بالاسم الصحيح، ومتغير `MIMO_BASE_URL = https://token-plan-sgp.xiaomimimo.com/v1` بالضبط، وكود 1.48.5 هو المنشور فعلاً.
- **اختبارات حية شاملة عبر الـWorker المنشور بحساب Firebase تشخيصي حقيقي**: `GET /v1/models` → كتالوج كامل؛ `GET /v1/quota` → حد 1,000,000 سليم؛ `POST /v1/chat/completions` بـ`gemo-flash` → **502** `provider_auth` + `upstream_status: 401` مع نص المزوّد الأصلي منقّى (التوجيه gemo-flash→mimo-v2.6-flash يعمل، والفصل بين خطأ المزوّد والجلسة يعمل)؛ بـ`gemo-max` → نفس التغليف الصادق؛ بـ`stream:true` → `provider_auth` نظيف قبل أول بايت SSE؛ `GET /v1/flags` → `token_limit_tier` على kill_switch بنسبة 0% (نظام الأعلام حي)؛ `POST /v1/browser-run` → مسار حي (`url is required` عند الجسم الفارغ)؛ توكن تالف → **401** `auth_session` (فصل الجلسة عن المزوّد سليم). **عند تجديد المفتاح من صفحة Token Plan: `npx wrangler secret put MIMO_API_KEY` ثم تعود الموديلات كلها فوراً بلا أي تغيير كود.**

---

# 1.48.5 — إصلاح الجذر الحقيقي: فصل أخطاء المزود عن الجلسة + عودة Add Provider الكاملة + Flags بنمط Flagship + Browser Run (Root Cause Fix)

**التاريخ:** 2026-12-06
**الأساس:** v1.48.4 (Precision Pass 2) — نفس مسار التطوير، بلا أي نسخة موازية.

## «كل الموديلات متوقفة + session could not be verified» — السبب الحقيقي اكتُشف بالميدان وأُصلح من الجذور (الصورة المرفقة)
- **التحقق الحي (2026-12-06)**: Firebase سليم تماماً — `identitytoolkit accounts:lookup` يستجيب بشكل صحيح، ومفتاح الويب صالح، والنطاق `gemo-ai.imanticresearch.workers.dev` ضمن Authorized domains. المشكلة ليست في Firebase أبداً.
- **الجذر الحقيقي**: مفتاح MiMo Token Plan المخزّن سرّاً في الـ Worker (`MIMO_API_KEY`) **ميت فعلياً** — اختبرناه حية على المضيفين `token-plan-sgp` و`token-plan-cn` وبكل صيغ المصادقة (`Authorization: Bearer` و `api-key:`) وكلها أرجعت `401 Invalid API Key`. مفتاح Token Plan (`tp-…`) يسقط بانتهاء صلاحية الباقة أو بإعادة الضبط من صفحة Token Plan.
- **حلقة الخطأ الكاذبة**: الـ Worker كان يمرّر 401 المزوّد كما هو، والواجهة (v1.48.4 سطر استعادة الجلسة) تُفسّر **أي** 401 على Gemo Cloud بأنها «انتهاء جلسة» → تحديث توكن → إعادة إرسال → نفس 401 → «Your Gemo session could not be verified» في لقطة المستخدم، مع «Recovering from an error — identity refreshed, resending». هذا بالضبط ما ظهر في الصورة المرفقة.
- **الفصل من الجذرين معاً**:
  - **Worker** (`worker/src/errors.ts` جديد): مصنّف أخطاء الـ upstream — كل فشل مزوّد يُغلَّف بنوع آلي `provider_auth` / `provider_forbidden` / `provider_rate_limited` / `provider_insufficient_balance` / `provider_error` مع رسالة صادقة تقول حرفياً «مشكلة مفتاح المزوّد — جلستك سليمة» + نص المزوّد الأصلي مُنقّى من أي مفتاح. حالة الشبكة بين Gemo والمزوّد نوعها خاص أيضاً. مفتاح Mimo لا يظهر في أي رسالة أو log أبداً.
  - **الواجهة** (`stream.ts` + `describe.ts`): مسار استعادة الجلسة صار يُشتغل **فقط** مع `serverType === 'auth_session'` (رفض Worker لهوية Firebase) — وليس مع أي 401 على Gemo Cloud. أخطاء `provider_*` تُعرض بنص صادق «The model provider rejected its API key … NOT your Gemo session — your login is fine» مع نص المزوّد الأصلي قابل للنسخ، ولا تُطلب إعادة تسجيل دخول أبداً بسبب المزوّد.
  - **لا بديل تلقائي**: عند فشل Mimo لا نتحول صامتاً إلى Gemo Lite أو غيره — الخطأ الحقيقي يُعرض كما هو (أمر المستخدم الصريح).
- **حالة المفتاح الحالية**: المفتاح المرفق (`tp-sj8l…`) أُضيف إلى سر الـ Worker كما هو، لكنه يرفضه المزوّد فعلياً. عند تجديد الباقة/إعادة إنشاء المفتاح من صفحة Token Plan: `npx wrangler secret put MIMO_API_KEY` ثم كل الموديلات تعود مباشرة (لا حاجة لتغيير كود).

## Add Provider: عودة التصميم الكامل المنظم + دعم Intern AI بدقة عالية (أمر المستخدم «وين راحت دعم provider و تصميم قديم تبع Add provider رجعه و كمان نضامه» + «ادعم https://discovery-api.intern-ai.org.cn/v1 بي دقه عاليه»)
- **ثلاث بطاقات مُنتقاة**: Anthropic Claude (كما كانت) + **Intern AI** (جديدة) + Custom.
- **Intern AI Discovery للجذر**: `https://discovery-api.intern-ai.org.cn/v1` بلا أي تعديل — تحقق حي 2026-12-06: `GET /v1/models` و `POST /v1/chat/completions` متوافقتان OpenAI، المصادقة `Authorization: Bearer`، وشكل الخطأ `{error:{type:"invalid_request_error",code:"invalid_api_key"}}` مقروء بتصنيفنا الحالي (401 = «مفتاح المزوّد» نص صادق، لا «جلسة»). رابط «Get API key» يشير إلى صفحة مفاتيح InternLM الرسمية.
- **متصفّح الكتالوج عاد (التصميم القديم بتنظيم أدق)**: 100+ مزوّد حقيقي من `catalog.ts` داخل نفس نافذة الإضافة — بحث فوري (الاسم أو المضيف) + خمس فلاتر (Labs / Aggregators / Cloud / Regional / Local) + شبكة مُرتبة (الاسم / المضيف / المنطقة) والبنود القالبية `{…}` في الأخير دائماً. نقرة على البند تملأ الحقول، ومع القوالب تظهر تلميحة «استبدل {…} باسم موردك قبل الحفظ».
- **القوالب باللمحة الكاملة**: إضافة مزوّد من الكتالوج تحمل **لقطة نماذجه الجاهزة** (نفس عقد v1.10.0) — قائمة النماذج تظهر بلا مفتاح، و«تحديث النماذج» يستبدلها ببيانات `/models` الحية.

## الخروج: تنظيف كامل لبيانات المتصفح — تبديل الحسابات من الجذور (أمر المستخدم «لما اخرج من حساب اول يحذف اي بينات بقات في متصفح» + «اعمل حساب جيمايل اخر و اسجل بيه يقلي خطا»)
- **الجذر**: `firebaseSignOut` كان يمسح جلسة Firebase فقط — لكن مرايا الجلسة المحلية (`chat-demo:*`) وقاعدة IndexedDB (`chat-demo` + `firebaseLocalStorageDb`) وكاشات المعاينة كانت تبقى بأعيانها، فالحساب الجديد يقرأ حالة حساب قديم فيخطئ.
- **الآن** (`wipeLocalAccountData`): عند الخروج تُمسح كل بيانات هذا التطبيق — مفاتيح `chat-demo:*` و`gemocode:*` و`firebase:*`، sessionStorage، قواعد IndexedDB (`chat-demo`, `gemo-preview-server`, `firebaseLocalStorageDb` + lock)، وكل Cache Storage — ثم إعادة تحميل الصفحة كاملة: المتصفح يرجع وضع المصنع، والدخول بأي حساب تالٍ يبدأ من صفحة نظيفة. نفس العقد عند **حذف الحساب**.
- كل خطوة مستقلة بـ try/catch — فشل مخزن واحد لا يوقف بقية التنظيف، والوضع الصارم (حجب localStorage) لا يكسر الخروج.

## Feature Flags بنمط Flagship على D1 — نفس القدرات التي طلبتها، تعمل اليوم (أمر المستخدم «نضام دفع جديد … تشغّل Feature لمستخدمين محددين، تجرّب 10%، توسّع 50% ثم 100%، توقف فوراً، تعرض حسب البلد»)
- **Flagship الرسمي مغلق (beta)**: تحقق حي — واجهة Flagship REST ترجع «Route not found» على حسابك اليوم. بنينا **نفس الدلالات** فوق D1 داخل مشروعك مباشرة، بلا اعتماد على بيتا.
- **جدول `feature_flags`** في `gemo-db` + محرك تقييم كامل (`worker/src/flags.ts`): مفتاح قتل فوري (enabled=false يرجع الجميع للقيمة الافتراضية في نفس الطلب)، إطلاق متدرج بنسبة 0–100% بهشتنج ثابت `sha/FNV(flagId:uid)` (المستخدم لا يتنقل بين المجموعات يومياً)، استهداف دقيق بالـ uid أو الإيميل أو قائمة الدول (`request.cf.country`)، وقيم متعددة الأنواع (JSON/نص/رقم).
- **عقد الاستهداف**: uid/email المستهدف يفوز دائماً → ثم الدولة → ثم نسبة الإطلاق → ثم الافتراضي. `kill_switch` مسيطر على كل شيء.
- **API جاهزة**: `GET /v1/flags` (تقييم لكل مستخدم، محمي بالتوكن) + `GET/POST/DELETE /v1/admin/flags` (إدارة، محمي بسر `ADMIN_TOKEN`، مقارنة زمن-ثابت ضد تسريب التوقيت).
- **طبقة الدفع الجديدة موصولة فعلياً**: عَلَم `token_limit_tier` يرفع سقف الاستهلاك اليومي لصاحبه — القاعدة `1,000,000` والمتغير `20,000,000` (من أمر المستخدم «تكثير من 1M ممكن 20M»). مُختبَر حياً: استهداف مستخدم محدد → `/v1/me` أعاد 20,000,000؛ قتل العَلَم → عاد فوراً إلى 1,000,000؛ إطلاق 100% → الجميع 20M؛ إطلاق 10% → عضوية المجموعة ثابتة بالهشتنج.
- **الحالة الحالية**: العَلَم مُنشأ ومُطفأ (kill switch) — لا يغيّر شيئاً حتى تفتحه أنت من `/v1/admin/flags` (10% → 50% → 100% أو استهداف مباشر).

## Browser Run: دعم رسمي داخل المشروع (أمر المستخدم «في كلاود فلار مع مشروع ممكن تدعم Browser Run»)
- **تحقق حي 2026-12-06**: REST API للـ Browser Run يعمل على حسابك فعلاً (`POST /accounts/{id}/browser-run/{action}`) — اختبرنا `markdown` و`screenshot` بنجاح حقيقي.
- **مسار Worker جديد** `POST /v1/browser-run` `{action: screenshot|markdown|content, url}`: نفس مصادقة Firebase لبقية `/v1`، التوكن السحري `BROWSER_RUN_API_TOKEN` في الأسرار (لا يلمس المتصفح أبداً)، الرابط http(s) فقط، وكل استدعاء يُحتسب على حصة المستخدم اليومية (1,500 توكن/استدعاء). `CF_ACCOUNT_ID` متغير معلن، والفشل العلوي يُصنَّف خطأ مزوّد صادق.
- **مُختبَر حياً عبر الـ Worker المنشور**: markdown لأمثِلة.com أعاد محتوى الموقع، screenshot أعاد PNG base64 حقيقي.

## الاختبار (كل شيء فعلي على النسخة المنشورة — لا يكفي نجاح البناء)
- **بناء نظيف**: TypeCheck صفر أخطاء · oxlint صفر أخطاء · Build production ناجح · `wrangler deploy` ناجح (Version `69c32fbb-4c35-4642-a946-6bddd2d69921`).
- **اختبارات حية بحساب Firebase حقيقي** (حساب تجريبي أُنشئ ثم حُذف بعد الاختبار):
  1. `GET /v1/models` → 200: gemo-flash, gemo-max, gemo-lite, gemo-image, gemo-image-pro.
  2. `POST /v1/me` → 200: حد يومي 1,000,000 + مزامنة هوية.
  3. `POST /v1/chat/completions` (gemo-max) → **`type: "provider_auth"`** + رسالة صادقة + `upstream_status: 401` + نص المزوّد الأصلي «Invalid API Key» — **وليس** `auth_session`: هذا هو الإصلاح الجذري للصورة المرفقة.
  4. نفس النتيجة على مسار **streaming** — التصنيف لا يتأثر بـ stream.
  5. `gemo-lite` (Workers AI الداخلي) → **200 OK** برد حقيقي «OK» + usage 10 توكن — يعمل الآن لأنه لا يعتمد على مفتاح MiMo.
  6. `GET /v1/quota` و `GET /v1/flags` → 200 بقيم صحيحة.
  7. `POST /v1/browser-run` markdown → 200 بمحتوى حقيقي؛ screenshot → 200 بصورة PNG base64.
  8. `/v1/admin/flags` بدون توكن → 403 (الحارس يعمل).
  9. دورة العَلَم الكاملة حية: استهداف → 20M، قتل → 1M فوراً، إطلاق 100% → 20M للجميع، إطلاق 10% → هشتنج ثابت.
  10. الـ SPA المنشور يحمل بناء 1.48.5 فعلياً (يتضمن بطاقة Intern AI والكتالوج والرسائل الصادقة).
- **الأمان**: مفتاح MiMo في سر الـ Worker حصراً (ليس في Git ولا في أي ملف واجهة)؛ توكن Browser Run سرّ؛ `ADMIN_TOKEN` سرّ عشوائي 48-hex؛ سجلات ورسائل الأخطاء مُنقّاة من أي مفتاح (`tp-…`/`sk-…`/Bearer تُخفى دائماً).

