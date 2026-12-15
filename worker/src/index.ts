/**
 * Gemo Cloud Worker — v2.9.1 (إصلاح جذري لدورة حياة الطلب على المزوّد الوحيد).
 *
 * v2.9.1 — request-lifecycle roots (أوامر المستخدم: «حلل الجذور الجذور
 * الجذور … ما تغشنيش … ماكس توكن أنا عاد مش عامل max token … ماتعمل حدود»):
 *  - القناة العلوية ترجع 429 عابرة عند تتابع الطلبات؛ كان يصل العميل
 *    فورًا فتنفجر عنده آلة recovery/switch-provider من أول رسالة، بينما
 *    تطبيق آخر بنفس المفتاح «لا يرى شيئًا» لأنه يعيد المحاولة بصمت.
 *    الآن (worker/src/upstream.ts): إعادة محاولة 429 في الـWorker نفسه
 *    بbackoff أُسّي قصير + احترام Retry-After — أسلوب DeepSeek/OpenAI.
 *  - أُزيل عدّاد الـrate limit الداخلي للـWorker كليًا (كان مزدوجًا:
 *    حارس الحافة + فحص داخل المسار، أي طلبين لكل مكالمة). لا نُنزل
 *    على مستخدمنا أي حد من عندنا — المزوّد هو السلطة الوحيدة.
 *  - كل حقول سقف المخرجات (max_tokens وعائلتها) تُجرد من جسم الطلب
 *    قبل التمرير، وحد 32768 المختلق أُزيل من /v1/models: المزوّد نفسه
 *    لا يعلن أي سقف مخرجات — «بلا حدود» حرفيًا.
 *  - إصلاحات البث v2.9.1 السابقة (إطار واحد لكل حدث + [DONE] الصادقة)
 *    باقية كما هي في sseReframe.ts / proxyGemoStream.
 *
 * نظام v2.9 (أوامر المستخدم):
 *  - نموذج حي واحد: Gemo-2.7 ← deepseek-v4.1-flash-1017 عبر
 *    https://discovery-api.intern-ai.org.cn/v1 (سرّ GEMO_API_KEY حصراً).
 *  - لا OpenRouter ولا MiMo ولا Workers AI ولا سلاسل ولا توليد صور — كل
 *    المسارات القديمة أُزيلت من الجذور؛ أخطاء المزوّد تبقى صادقة مصنّفة.
 *  - لا حدود استعمال: حصة الصور وسقف التوكنات أُزيلتا؛ نظام العرض الوحيد
 *    هو نافذة 5 ساعات يومية (usage_windows) — عدّاد يمشي وينزل ويتجدد.
 *  - /v1/firebase-config: مفتاح Firebase يُجلب من السر وقت التشغيل — لا
 *    مفتاح في أي ملف (إصلاح تحذير GitHub من الجذر).
 */

import { extractBearerToken, verifyFirebaseIdToken, AuthError } from './auth';
import {
  classifyUpstreamFailure,
  providerErrorResponse,
} from './errors';
import {
  deleteFlag,
  evaluateAllFlags,
  listFlagRows,
  upsertFlag,
  ensureFlagsTable,
  type FlagEvaluation,
  type FlagEvaluationContext,
  type FlagUpsert,
} from './flags';
import {
  BROWSER_RUN_COST_TOKENS,
  browserRunConfigured,
  parseBrowserRunRequest,
  runBrowserAction,
} from './browserRun';
import {
  getQuota,
  getWindow,
  recordUsage,
  recordWindowSeconds,
  touchUser,
  estimatePromptTokens,
  secondsUntilUtcMidnight,
  utcDayFor,
} from './quota';
import {
  resolveUpstreamModel,
  modelsResponse,
  GEMO_MODEL_ID,
} from './models';
import { SSEReframer, translateModelFrame } from './sseReframe';
import { corsHeaders, parseAllowedOrigins, preflightResponse, resolveCorsOrigin } from './cors';
import { fetchUpstreamWithRetry, stripOutputCaps } from './upstream';
// v2.6.0 fix — مسار اختبار المزوّد كان يستدعي handleProviderTest بلا استيراد.
import { handleProviderTest } from './providerTest';
import {
  REQUEST_ID_HEADER,
  WORKER_NAME,
  apiSecurityHeaders,
  logRequest,
  requestIdFor,
} from './observability';

export interface Env {
  DB: D1Database;
  FIREBASE_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
  /** قاعدة المزوّد الوحيد (معلَم عام، ليس سراً). */
  GEMO_BASE_URL: string;
  /** مفتاح المزوّد — سرّ Worker حصراً، لا يظهر في أي ملف أو log. */
  GEMO_API_KEY: string;
  CF_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  ADMIN_TOKEN?: string;
  /** Comma-separated extra origins allowed to call /v1 (unset = same-origin). */
  ALLOWED_ORIGINS?: string;
  /** Reported by /version so a deploy can be identified without guesswork. */
  GEMO_VERSION?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

const errorPayload = (message: string, code: string, status: number): Response =>
  json(
    {
      error: { message, type: code, code: status },
    },
    status,
  );

const requireAuth = async (request: Request, env: Env) =>
  verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearerToken(request));

const adminTokenMatches = (provided: string | null, expected: string | undefined): boolean => {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
};

const extractUsageFromLine = (line: string): { prompt: number; completion: number } | null => {
  const marker = '"usage"';
  const index = line.lastIndexOf(marker);
  if (index === -1) return null;
  let depth = 0;
  let start = -1;
  let end = -1;
  for (let i = index + marker.length; i < line.length; i += 1) {
    const char = line[i];
    if (char === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        end = i + 1;
        break;
      }
    }
  }
  if (start === -1 || end === -1) return null;
  try {
    const usage = JSON.parse(line.slice(start, end)) as {
      prompt_tokens?: number;
      completion_tokens?: number;
    };
    if (typeof usage.prompt_tokens === 'number' || typeof usage.completion_tokens === 'number') {
      return {
        prompt: usage.prompt_tokens ?? 0,
        completion: usage.completion_tokens ?? 0,
      };
    }
  } catch {
    /* partial JSON — ignore, next line may carry the full object */
  }
  return null;
};

/** v2.9.1 — جسم JSON بحالة 200 من البوابة: استخرج الحالة الدلالية من
 *  error.type/error.code إن حملها (مثل rate_limit_exceeded) — وإلا الحالة
 *  الأصلية تُصنَّف كما هي. */
const effectiveErrorStatus = (status: number, body: string | null): number => {
  if (!body || status !== 200) return status;
  const match = /"(?:type|code)"\s*:\s*"([^"]+)"/.exec(body);
  if (!match) return status;
  if (/rate.?limit/i.test(match[1])) return 429;
  if (/insufficient|balance/i.test(match[1])) return 402;
  if (/content.?filter/i.test(match[1])) return 421;
  return status;
};

/**
 * v3.2 — إسقاط إطارات التفكير عند الحافة حين يكون Thinking مغلقاً في التطبيق.
 * الإطار يُسقَط فقط إذا لم يحمل أي نص مرئي أو استدعاء أداة؛ إطارات الاستخدام
 * والإنهاء تمر كما هي. البايتات لا تصل المتصفح إطلاقاً، فلا تشغل نطاقاً ولا
 * تؤخر أول حرف مرئي عند فك التشفير.
 */
const isReasoningOnlyFrame = (data: string): boolean => {
  if (!data.includes('reasoning')) {
    return false
  }
  try {
    const frame = JSON.parse(data) as {
      choices?: { delta?: { content?: string | null; tool_calls?: unknown[] } }[]
    }
    const delta = frame.choices?.[0]?.delta
    if (!delta) {
      return false
    }
    const hasVisibleText = typeof delta.content === 'string' && delta.content.length > 0
    const hasToolCalls = Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0
    return !hasVisibleText && !hasToolCalls
  } catch {
    return false
  }
}

const proxyGemoStream = (
  upstream: Response,
  ctx: ExecutionContext,
  onComplete: (usage: { prompt: number; completion: number } | null) => Promise<void>,
  options: { dropReasoning?: boolean } = {},
): Response => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const scanner = (async (): Promise<void> => {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const reframer = new SSEReframer();
    let usage: { prompt: number; completion: number } | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    // v2.9.1 — كل حدث يُكتب للعميل مرة واحدة فقط. الكتابة الخام
    // (writer.write(value)) بالإضافة إلى إعادة الصياغة كانت تكتب كل إطار
    // مرتين — جذر تكرار النص المتداخل في الردود المنشورة.
    const writeEvent = async (data: string): Promise<void> => {
      if (data === '[DONE]') {
        await writer.write(encoder.encode('data: [DONE]\n\n'));
        return;
      }
      if (options.dropReasoning === true && isReasoningOnlyFrame(data)) {
        // Thinking OFF: لا يُكتب أي تفكير للعميل — النص المرئي فقط.
        return;
      }
      const found = extractUsageFromLine(data);
      if (found) usage = found;
      // v3.2 — كل دفعة تُمرَّر فوراً كتابةً واحدة؛ لا تجميع ولا انتظار اكتمال.
      await writer.write(encoder.encode(`data: ${translateModelFrame(data, GEMO_MODEL_ID)}\n\n`));
    };
    try {
      const reader = upstream.body!.getReader();
      pingTimer = setInterval(() => {
        // نبضة تعليق تحفظ اتصال العميل عبر الوسائط؛ لا تُفسد إطاراً: كل
        // حدث يُكتب كتابة واحدة ذرّية، والنبضات تعيش بين الأحداث فقط.
        writer.write(encoder.encode(': ping\n\n')).catch(() => undefined);
      }, 12_000);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const data of reframer.push(decoder.decode(value, { stream: true }))) {
          await writeEvent(data);
        }
      }
      // EOF نظيف: آخر سطر بلا فاصل + الحدث المعلق يُرسلان مرة أخيرة
      // (مواصفة SSE). [DONE] لا تُصنَّع هنا أبداً — تُمرر فقط إن أرسلها
      // المزوّد فعلاً؛ نهايته بلا علامات تمر كما هي وسياسة S6 عند
      // العميل (EOF بلا finish_reason و بلا [DONE] = interrupted) تحكم
      // بصدق، فلا يُعلَن اكتمال رد مبتور.
      for (const data of reframer.end()) {
        await writeEvent(data);
      }
    } catch {
      // انقطع الاتصال العلوي فعلاً: ما اكتمل من أسطره يُسلَّم (النص
      // الجزئي عند العميل محفوظ)، ونصف السطر المبتور يُهمَل — ولا
      // [DONE] ولا إغلاق بعلامة اكتمال مهما حدث.
      for (const data of reframer.endAbrupt()) {
        await writeEvent(data).catch(() => undefined);
      }
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer);
      }
      try {
        await writer.close();
      } catch {
        /* client aborted — لا شيء يُكتب بعد الآن */
      }
      await onComplete(usage).catch(() => undefined);
    }
  })();
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform + X-Accel-Buffering: no — لا وسيط يعيد تجميع البث.
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
};

/** Usage scan for a non-streaming completion body. */
const extractUsageFromBody = (text: string): { prompt: number; completion: number } | null => {
  try {
    const parsed = JSON.parse(text) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
    if (parsed.usage) {
      return {
        prompt: parsed.usage.prompt_tokens ?? 0,
        completion: parsed.usage.completion_tokens ?? 0,
      };
    }
  } catch {
    /* non-JSON upstream body — fall back to the estimate */
  }
  return null;
};

const handleChatCompletions = async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
  let user;
  try {
    user = await requireAuth(request, env);
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', 401);
    throw error;
  }

  // v2.9.1 (request-lifecycle) — لا عدّاد داخلي إطلاقًا: كان الحارس على
  // الحافة يَعُدّ الطلب ثم يعُدّه الفحص داخل هذا المسار مرة ثانية (طلبان
  // لكل مكالمة)، فكنّا نُنزل حدًّا من عندنا على مستخدمنا بينما المزوّد
  // نفسه هو السلطة الوحيدة (أمر المستخدم: «ماتعمل حدود»). حماية الإساءة
  // بقيت في التحقق + الحصص الصادقة عند المزوّد العلوي.

  let payload: {
    model?: string;
    stream?: boolean;
    messages?: unknown;
    [key: string]: unknown;
  };
  try {
    payload = await request.json();
  } catch {
    return errorPayload('Invalid JSON body', 'bad_request', 400);
  }
  if (!Array.isArray(payload.messages)) {
    return errorPayload('messages array is required', 'bad_request', 400);
  }

  const estimated = estimatePromptTokens(payload.messages);
  const upstreamModel = resolveUpstreamModel(payload.model);

  // v2.9 — لا مزوّد بديل ولا سلسلة: مفتاح واحد، خطأ واحد صادق إن غاب.
  if (!env.GEMO_API_KEY) {
    return providerErrorResponse({
      kind: 'provider_unconfigured',
      message:
        'The model provider is not configured on the server (missing GEMO_API_KEY). Set the Worker secret with `wrangler secret put GEMO_API_KEY` and retry.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  const startedAt = Date.now();
  const record = (usage: { prompt: number; completion: number } | null) => {
    // إحصاء فقط — لا يوجد أي حد يُفرض.
    const tokens = recordUsage(
      env.DB,
      user.uid,
      usage ? usage.prompt : estimated,
      usage ? usage.completion : 0,
    ).catch(() => undefined);
    // نافذة الـ5 ساعات: زمن التوليد الفعلي لهذا الطلب (مُسقَّف بـ10 دقائق).
    const seconds = recordWindowSeconds(
      env.DB,
      user.uid,
      (Date.now() - startedAt) / 1000,
    ).catch(() => undefined);
    return Promise.all([tokens, seconds]).then(() => undefined);
  };

  // v2.9.1 (request-lifecycle) — «بلا حدود» من الجذر: كل حقول سقف
  // المخرجات تُجرد قبل التمرير. المزوّد نفسه لا يعلن سقفًا في /models
  // (تحقق مباشر)، فحد 32768 الذي أعلنّاه سابقًا كان مختلقًا من عندنا
  // يقطع الردود الطويلة. حدود المزوّد الفعلية هي التي تحكم؛ وإن قصّ هو
  // الرد فيُعيد finish_reason=length الصادق فيكمله الاستئناف التلقائي
  // عند العميل — بلا أي رقم نخترعه نحن.
  const body = JSON.stringify({ ...stripOutputCaps(payload), model: upstreamModel });

  let upstreamResponse: Response;
  try {
    // v2.9.1 (request-lifecycle) — 429 العابرة من القناة تُعاد محاولتها
    // هنا بصمت (3 محاولات، backoff أُسّي قصير + Retry-After العلوي)
    // فلا تصل العميل أصلًا — نفس سلوك تطبيق آخر سليم بنفس المفتاح.
    const outcome = await fetchUpstreamWithRetry(
      `${env.GEMO_BASE_URL.replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.GEMO_API_KEY}`,
          'Content-Type': 'application/json',
          // v3.3 — البث يُطلب صراحةً من البوابة كي لا تجمّع الأحداث.
          ...(payload.stream === true ? { Accept: 'text/event-stream' } : {}),
        },
        body,
      },
    );
    upstreamResponse = outcome.response;
  } catch {
    return providerErrorResponse({
      kind: 'provider_error',
      message:
        'The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream). This is a provider-connectivity problem, not your Gemo session.',
      status: 502,
      upstreamStatus: 0,
    });
  }

  if (!upstreamResponse.ok) {
    const text = await upstreamResponse.text().catch(() => null);
    return providerErrorResponse(classifyUpstreamFailure(upstreamResponse.status, text));
  }

  if (payload.stream === true) {
    // v2.9.1 — بوابة نوع المحتوى: بعض أخطاء البوابة (مثل «Channel rate
    // limit reached for model») تُعاد بحالة 200 وبجسم JSON لا بثّ SSE.
    // تمريرها كبث كان يجوّع العميل من الأحداث فينتهي بـ«connection
    // interrupted» بلا سبب مفهوم — الآن تُصنَّف خطأً صادقاً بسردها الحقيقي.
    const contentType = (upstreamResponse.headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      const text = await upstreamResponse.text().catch(() => null);
      const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text);
      return providerErrorResponse(classifyUpstreamFailure(effectiveStatus, text));
    }
    const dropReasoning =
      (request.headers.get('x-gemo-reasoning') ?? '').toLowerCase() === 'off';
    return proxyGemoStream(upstreamResponse, ctx, record, { dropReasoning });
  }

  const text = await upstreamResponse.text();
  const usage = extractUsageFromBody(text);
  await record(usage);
  // العلامة الموحدة: اسم النموذج المعروض دائماً Gemo-2.7.
  let translated = text;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    parsed.model = GEMO_MODEL_ID;
    translated = JSON.stringify(parsed);
  } catch {
    /* keep the upstream body untouched when it is not JSON */
  }
  return new Response(translated, {
    status: upstreamResponse.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};

/** Flag evaluation degrades to an empty list on store failure — never blocks. */
const evaluateAllFlagsSafe = async (
  env: Env,
  ctx: FlagEvaluationContext,
): Promise<FlagEvaluation[]> => {
  try {
    return await evaluateAllFlags(env.DB, ctx);
  } catch {
    return [];
  }
};

const handleBrowserRun = async (request: Request, env: Env): Promise<Response> => {
  const user = await requireAuth(request, env);

  const options = { accountId: env.CF_ACCOUNT_ID, apiToken: env.BROWSER_RUN_API_TOKEN };
  if (!browserRunConfigured(options)) {
    return errorPayload(
      'Browser Run is not configured on the Worker yet: set the CF_ACCOUNT_ID variable and the BROWSER_RUN_API_TOKEN secret (a Cloudflare API token with "Browser Run - Edit" permission), then retry.',
      'browser_run_unconfigured',
      501,
    );
  }

  let parsed: { action: 'screenshot' | 'markdown' | 'content'; url: string };
  try {
    parsed = await parseBrowserRunRequest(request);
  } catch (error) {
    return errorPayload(
      error instanceof Error ? error.message : 'Invalid Browser Run request',
      'bad_request',
      400,
    );
  }

  try {
    const result = await runBrowserAction(options, parsed.action, parsed.url);
    // v2.9 — إحصاء تكلفة فقط؛ لا يوجد سقف يومي يُفرض على أحد.
    await recordUsage(env.DB, user.uid, BROWSER_RUN_COST_TOKENS, 0).catch(() => undefined);
    return json({
      action: parsed.action,
      url: parsed.url,
      data: result.data,
      binary: result.binary,
      content_type: result.contentType,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Browser Run failed';
    return errorPayload(message, 'browser_run_error', 502);
  }
};

/** Routes that read or write D1 (`users`, `usage_daily`, `usage_windows`, `feature_flags`). */
const DB_BACKED_PATHS = new Set([
  '/v1/chat/completions',
  '/v1/me',
  '/v1/quota',
  '/v1/flags',
  '/v1/browser-run',
  '/v1/admin/flags',
]);

const handleRequest = async (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> => {
  const url = new URL(request.url);
  const path = url.pathname;

  if (!env.DB && DB_BACKED_PATHS.has(path)) {
    return errorPayload(
      'This deployment has no D1 database bound (DB), so quota, identity sync, flags and browser runs are unavailable. Bind a D1 database named DB and redeploy.',
      'storage_unavailable',
      503,
    );
  }

  try {
    // ---- Public Firebase bootstrap (v2.9): the web API key lives in a Worker
    //      secret and is served at runtime — it is never committed to git. ----
    if (path === '/v1/firebase-config' && request.method === 'GET') {
      return json({
        apiKey: env.FIREBASE_API_KEY,
        projectId: env.FIREBASE_PROJECT_ID,
      });
    }

    // ---- Public models list (auth required: no metadata leaks) ----
    if (path === '/v1/models' && request.method === 'GET') {
      await requireAuth(request, env);
      return json(modelsResponse());
    }

    // ---- Chat proxy (single live model: Gemo-2.7) ----
    if (path === '/v1/chat/completions' && request.method === 'POST') {
      return await handleChatCompletions(request, env, ctx);
    }

    if (path === '/v1/me' && request.method === 'POST') {
      const user = await requireAuth(request, env);
      await touchUser(env.DB, user.uid, user.email, user.displayName);
      const quota = await getQuota(env.DB, user.uid);
      const window = await getWindow(env.DB, user.uid);
      return json({
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        quota,
        window,
        resetsInSeconds: secondsUntilUtcMidnight(),
      });
    }

    if (path === '/v1/quota' && request.method === 'GET') {
      const user = await requireAuth(request, env);
      const quota = await getQuota(env.DB, user.uid);
      const window = await getWindow(env.DB, user.uid);
      return json({
        quota,
        window,
        resetsInSeconds: secondsUntilUtcMidnight(),
        day: utcDayFor(),
      });
    }

    if (path === '/v1/flags' && request.method === 'GET') {
      const user = await requireAuth(request, env);
      const evaluations = await evaluateAllFlagsSafe(env, {
        uid: user.uid,
        email: user.email,
        country: request.cf?.country ?? null,
      });
      return json({ flags: evaluations });
    }

    if (path === '/v1/browser-run' && request.method === 'POST') {
      return await handleBrowserRun(request, env);
    }

    if (path === '/v1/provider-test' && request.method === 'POST') {
      // v2.6.0 fix — provider tests no longer require a signed-in session;
      // the proxy call is the only reliable verdict (CORS never applies
      // server-side). A *present-but-invalid* token stays a hard auth failure.
      const authHeader = request.headers.get('Authorization');
      if (authHeader) {
        await requireAuth(request, env);
      }
      return await handleProviderTest(request);
    }

    if (path === '/v1/admin/flags') {
      if (!adminTokenMatches(url.searchParams.get('token') ?? request.headers.get('x-admin-token'), env.ADMIN_TOKEN)) {
        return errorPayload('admin token required', 'forbidden', 403);
      }
      await ensureFlagsTable(env.DB);
      if (request.method === 'GET') {
        return json({ flags: await listFlagRows(env.DB) });
      }
      if (request.method === 'POST') {
        const body = await request.json().catch(() => null) as FlagUpsert | null;
        if (!body?.id || typeof body.id !== 'string') {
          return errorPayload('flag id is required', 'bad_request', 400);
        }
        const row = await upsertFlag(env.DB, body);
        return json({ flag: row });
      }
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) return errorPayload('id query param is required', 'bad_request', 400);
        const removed = await deleteFlag(env.DB, id);
        return json({ removed });
      }
      return errorPayload('method not allowed', 'bad_request', 405);
    }

    if (path.startsWith('/v1/')) {
      return errorPayload('Unknown API route', 'not_found', 404);
    }

    // Non-/v1 paths fall through to the SPA assets (run_worker_first covers /v1/*).
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, 'auth_session', error.status);
    const message = error instanceof Error ? error.message : 'Internal error';
    return errorPayload(message, 'internal_error', 500);
  }

  return new Response('Not found', { status: 404 });
};

const finalizeResponse = (
  response: Response,
  origin: string | null,
  requestId: string,
  startedAt: number,
  path: string,
  method: string,
): Response => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(apiSecurityHeaders())) headers.set(key, value);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  headers.set(REQUEST_ID_HEADER, requestId);
  if (path.startsWith('/v1/')) {
    // v3.3 — لا تمسح no-transform التي وضعها مسار البث (كانت تُستبدل بـno-store
    // وحدها)؛ البث يبقى بلا أي تحويل أو تجميع من أي وسيط.
    const streamNoTransform = (response.headers.get('Cache-Control') ?? '').includes('no-transform');
    headers.set('Cache-Control', streamNoTransform ? 'no-store, no-transform' : 'no-store');
    if ((response.headers.get('Content-Type') ?? '').includes('text/event-stream')) {
      headers.set('X-Accel-Buffering', 'no');
    }
  }
  logRequest({
    requestId,
    route: path,
    method,
    status: response.status,
    ms: Date.now() - startedAt,
  });
  return new Response(response.body, { status: response.status, headers });
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startedAt = Date.now();
    const requestId = requestIdFor(request);
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = resolveCorsOrigin(request, parseAllowedOrigins(env.ALLOWED_ORIGINS));

    if (request.method === 'OPTIONS') {
      return preflightResponse(origin);
    }

    // ---- Unauthenticated liveness + build identity (item 96) ----
    if (path === '/healthz' || path === '/version') {
      const body =
        path === '/healthz'
          ? { ok: true }
          : { name: WORKER_NAME, version: env.GEMO_VERSION ?? 'dev', runtime: 'workers' };
      return finalizeResponse(
        json(body, 200),
        origin,
        requestId,
        startedAt,
        path,
        request.method,
      );
    }

    // v2.9.1 (request-lifecycle) — حارس البurst القديم أُزيل من الجذر:
    // كان يَعُدّ كل POST مرتين (هنا + داخل handleChatCompletions) في
    // نافذة ذاكرة معزولة، أي حدًّا وهميًّا من عندنا فوق حد المزوّد
    // الحقيقي — وأمر المستخدم صريح: «ماتعمل حدود».

    let response: Response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      // handleRequest already maps known errors; this is the last-resort net.
      const message = error instanceof Error ? error.message : 'Internal error';
      response = errorPayload(message, 'internal_error', 500);
    }
    if (response.status === 404 && !path.startsWith('/v1/') && env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.status !== 404) return asset;
      // Client-side route (e.g. /settings/providers): serve the shell so the SPA
      // router can resolve it, exactly like not_found_handling on Workers.
      const shellUrl = new URL(request.url);
      shellUrl.pathname = '/index.html';
      shellUrl.search = '';
      const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), request));
      return shell.status === 404 ? asset : shell;
    }
    // A 101 Switching Protocols response cannot be re-wrapped: the binding to
    // the upgraded socket lives on the Response object itself, so pass it
    // through without touching headers or body.
    if (response.status === 101) {
      return response;
    }
    return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
  },
};
