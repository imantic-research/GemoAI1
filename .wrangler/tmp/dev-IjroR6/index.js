var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker/src/abort.ts
var timeoutSignal = /* @__PURE__ */ __name((parent, timeoutMs) => {
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;
  const onAbort = /* @__PURE__ */ __name(() => controller.abort(parent?.reason), "onAbort");
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onAbort, { once: true });
  }
  timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`timeout after ${timeoutMs}ms`));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: /* @__PURE__ */ __name(() => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      parent?.removeEventListener("abort", onAbort);
    }, "cleanup"),
    timedOut: /* @__PURE__ */ __name(() => timedOut, "timedOut")
  };
}, "timeoutSignal");

// worker/src/limits.ts
var UPSTREAM_CONNECT_TIMEOUT_MS = 9e4;
var UPSTREAM_IDLE_TIMEOUT_MS = 9e4;
var FIREBASE_LOOKUP_TIMEOUT_MS = 1e4;
var PROVIDER_TEST_TIMEOUT_MS = 2e4;
var MAX_RECORDABLE_REQUEST_SECONDS = 24 * 60 * 60;
var AUTH_CACHE_TTL_MS = 50 * 60 * 1e3;
var AUTH_CACHE_MAX_ENTRIES = 2048;

// worker/src/auth.ts
var cache = /* @__PURE__ */ new Map();
var AuthError = class extends Error {
  static {
    __name(this, "AuthError");
  }
  constructor(message, status = 401) {
    super(message);
    this.status = status;
  }
};
var guestUserFor = /* @__PURE__ */ __name(async (request) => {
  const cf = request.headers.get("CF-Connecting-IP")?.trim() ?? request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
  const agent = request.headers.get("User-Agent")?.slice(0, 128) ?? "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`gemo-guest:${cf}:${agent}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    uid: `guest:${hex.slice(0, 24)}`,
    email: null,
    displayName: "Guest",
    photoUrl: null
  };
}, "guestUserFor");
var extractBearerToken = /* @__PURE__ */ __name((request) => {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) throw new AuthError("Missing bearer token");
  return match[1].trim();
}, "extractBearerToken");
var verifyFirebaseIdToken = /* @__PURE__ */ __name(async (apiKey, idToken) => {
  const hit = cache.get(idToken);
  const now = Date.now();
  if (hit && hit.expiresAt > now) return hit.user;
  if (hit) cache.delete(idToken);
  const scope = timeoutSignal(void 0, FIREBASE_LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
        signal: scope.signal
      }
    );
    const payload = await response.json().catch(() => null);
    const record = payload?.users?.[0];
    if (!response.ok || !record?.localId) {
      const reason = payload?.error?.message ?? `lookup_failed_${response.status}`;
      throw new AuthError(`Invalid Firebase ID token: ${reason}`);
    }
    const user = {
      uid: record.localId,
      email: record.email ?? null,
      displayName: record.displayName ?? null,
      photoUrl: record.photoUrl ?? null
    };
    cache.set(idToken, { user, expiresAt: now + AUTH_CACHE_TTL_MS });
    if (cache.size > AUTH_CACHE_MAX_ENTRIES) {
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= now) cache.delete(key);
      }
      while (cache.size > AUTH_CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest === void 0) break;
        cache.delete(oldest);
      }
    }
    return user;
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError("Could not verify the session with Firebase (network failure or timeout)", 503);
  } finally {
    scope.cleanup();
  }
}, "verifyFirebaseIdToken");

// worker/src/errors.ts
var providerErrorType = /* @__PURE__ */ __name((kind) => kind, "providerErrorType");
var kindMessage = /* @__PURE__ */ __name((kind) => {
  switch (kind) {
    case "provider_unconfigured":
      return "The model provider is not configured on the server (missing upstream API key). Gemo Cloud cannot reach the model pool until an upstream key is set.";
    case "provider_auth":
      return "The model provider rejected its API key (upstream 401). This is a provider-key problem, not your Gemo session \u2014 your login is fine.";
    case "provider_forbidden":
      return "The model provider refused access (upstream 403): key restricted or region not served. This is a provider problem, not your Gemo session.";
    case "provider_insufficient_balance":
      return "The model provider reports insufficient balance/credits (upstream 402). Top up the provider account or renew the token plan.";
    case "provider_rate_limited":
      return "The model provider is rate-limiting requests (upstream 429): quota or plan limit reached. Retry later or upgrade the plan.";
    case "provider_content_filter":
      return "The model provider blocked this request (content filter). No retry will change the outcome.";
    case "provider_error":
      return "The model provider failed to answer (upstream server error). This is a provider outage, not your Gemo session.";
  }
}, "kindMessage");
var classifyUpstreamFailure = /* @__PURE__ */ __name((upstreamStatus, upstreamBody, options = {}) => {
  let kind;
  let clientStatus;
  switch (upstreamStatus) {
    case 401:
    case 403:
      kind = upstreamStatus === 401 ? "provider_auth" : "provider_forbidden";
      clientStatus = 502;
      break;
    case 402:
      kind = "provider_insufficient_balance";
      clientStatus = 402;
      break;
    case 421:
      kind = "provider_content_filter";
      clientStatus = 422;
      break;
    case 429:
      kind = "provider_rate_limited";
      clientStatus = 429;
      break;
    default:
      kind = "provider_error";
      clientStatus = 502;
      break;
  }
  const detail = sanitizeUpstreamDetail(upstreamBody);
  const base = kindMessage(kind);
  const retryAfterSeconds = typeof options.retryAfterSeconds === "number" && Number.isFinite(options.retryAfterSeconds) && options.retryAfterSeconds > 0 ? options.retryAfterSeconds : void 0;
  return {
    kind,
    message: detail ? `${base} Provider said: ${detail}` : base,
    status: clientStatus,
    upstreamStatus,
    ...retryAfterSeconds !== void 0 ? { retryAfterSeconds } : {}
  };
}, "classifyUpstreamFailure");
var sanitizeUpstreamDetail = /* @__PURE__ */ __name((body) => {
  if (!body) return null;
  const scrubbed = body.replace(/tp-[A-Za-z0-9]+/g, "tp-***").replace(/sk-[A-Za-z0-9]+/g, "sk-***").replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
  const clipped = scrubbed.trim().slice(0, 300);
  return clipped.length > 0 ? clipped : null;
}, "sanitizeUpstreamDetail");
var providerErrorResponse = /* @__PURE__ */ __name((failure2) => {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  const retryAfterSeconds = typeof failure2.retryAfterSeconds === "number" && Number.isFinite(failure2.retryAfterSeconds) ? Math.max(1, Math.ceil(failure2.retryAfterSeconds)) : void 0;
  if (retryAfterSeconds !== void 0 && failure2.status === 429) {
    headers["Retry-After"] = String(retryAfterSeconds);
  }
  return new Response(
    JSON.stringify({
      error: {
        message: failure2.message,
        type: providerErrorType(failure2.kind),
        code: failure2.status,
        upstream_status: failure2.upstreamStatus,
        ...retryAfterSeconds !== void 0 ? { retry_after: retryAfterSeconds } : {}
      }
    }),
    {
      status: failure2.status,
      headers
    }
  );
}, "providerErrorResponse");

// worker/src/http.ts
var json = /* @__PURE__ */ __name((data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", ...headers }
}), "json");
var errorPayload = /* @__PURE__ */ __name((message, code, status) => json(
  {
    error: { message, type: code, code: status }
  },
  status
), "errorPayload");
var requireAuth = /* @__PURE__ */ __name(async (request, env) => {
  const apiKey = env.FIREBASE_API_KEY?.trim();
  if (!apiKey) {
    return guestUserFor(request);
  }
  return verifyFirebaseIdToken(apiKey, extractBearerToken(request));
}, "requireAuth");

// worker/src/rateLimit.ts
var RULES = {
  "web-search": { windowSeconds: 60, anonymousLimit: 30, userLimit: 60 },
  "web-open": { windowSeconds: 60, anonymousLimit: 20, userLimit: 40 },
  "provider-test": { windowSeconds: 60, anonymousLimit: 20, userLimit: 40 },
  "http-request": { windowSeconds: 60, anonymousLimit: 20, userLimit: 60 },
  // v3.0 — وضع الضيف: سقف لكل IP كريم لمحادثة بشرية ويوقف الاستنزاف الآلي
  // للمفتاح العام عندما لا توجد مصادقة Firebase مُعدّة.
  "chat-guest": { windowSeconds: 60, anonymousLimit: 30, userLimit: 30 }
};
var MEMORY_MAX_KEYS = 2e3;
var memory = /* @__PURE__ */ new Map();
var clientIp = /* @__PURE__ */ __name((request) => {
  const cf = request.headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}, "clientIp");
var schemaReady = /* @__PURE__ */ new WeakSet();
var ensureRateLimitSchema = /* @__PURE__ */ __name(async (db) => {
  if (schemaReady.has(db)) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS rate_limits (
       key TEXT PRIMARY KEY,
       window_start INTEGER NOT NULL,
       count INTEGER NOT NULL
     )`
  ).run();
  schemaReady.add(db);
}, "ensureRateLimitSchema");
var memoryCheck = /* @__PURE__ */ __name((key, limit, windowSeconds, now) => {
  const windowMs = windowSeconds * 1e3;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  if (memory.size >= MEMORY_MAX_KEYS && !memory.has(key)) {
    let remove = Math.max(1, Math.floor(MEMORY_MAX_KEYS / 4));
    for (const [entryKey, entry] of memory) {
      if (entry.windowStart + windowMs <= now || remove > 0) {
        memory.delete(entryKey);
        remove -= 1;
      }
      if (remove <= 0) break;
    }
  }
  const current = memory.get(key);
  const count = current && current.windowStart === windowStart ? current.count + 1 : 1;
  memory.set(key, { windowStart, count });
  const resetSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1e3));
  if (count > limit) {
    return { allowed: false, retryAfterSeconds: resetSeconds };
  }
  return { allowed: true, remaining: Math.max(0, limit - count), resetSeconds };
}, "memoryCheck");
var d1Check = /* @__PURE__ */ __name(async (db, key, limit, windowSeconds, now) => {
  await ensureRateLimitSchema(db);
  const windowMs = windowSeconds * 1e3;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  await db.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
           THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start`
  ).bind(key, windowStart).run();
  const row = await db.prepare("SELECT window_start, count FROM rate_limits WHERE key = ?").bind(key).first();
  const count = row?.count ?? 1;
  const start = row?.window_start ?? windowStart;
  const resetSeconds = Math.max(1, Math.ceil((start + windowMs - now) / 1e3));
  if (count > limit) {
    return { allowed: false, retryAfterSeconds: resetSeconds };
  }
  return { allowed: true, remaining: Math.max(0, limit - count), resetSeconds };
}, "d1Check");
var checkRateLimit = /* @__PURE__ */ __name(async (env, request, scope, userId, now = Date.now()) => {
  const rule = RULES[scope];
  const authenticated = typeof userId === "string" && userId.length > 0;
  const identity = authenticated ? `user:${userId}` : `ip:${clientIp(request)}`;
  const environment = env.ENVIRONMENT?.trim() || "production";
  const key = `${environment}:${scope}:${identity}`;
  const limit = authenticated ? rule.userLimit : rule.anonymousLimit;
  if (env.DB) {
    try {
      return await d1Check(env.DB, key, limit, rule.windowSeconds, now);
    } catch {
    }
  }
  return memoryCheck(key, limit, rule.windowSeconds, now);
}, "checkRateLimit");

// worker/src/models.ts
var DEFAULT_MODEL_ID = "DeepSeek-V4.1-Flash-1017";
var GEMO_MODELS = [
  {
    id: "DeepSeek-V4.1-Flash-1017",
    object: "model",
    created: 1797334361,
    // go-live v3.0 — يطابق ظهور النموذج في كتالوج المزوّد
    owned_by: "gemo",
    display_name: "DeepSeek-V4.1-Flash-1017",
    upstream_id: "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    context_window: 1048576,
    input_modalities: ["text", "image"],
    description: "Fast flagship engine with a 1M-token context, built-in deep thinking and image understanding \u2014 the default Gemo model."
  },
  {
    id: "Qwen3.8-27B",
    object: "model",
    created: 1797238246,
    owned_by: "gemo",
    display_name: "Qwen3.8-27B",
    upstream_id: "Qwen/Qwen3.8-27B",
    context_window: 1048576,
    input_modalities: ["text", "image"],
    description: "Qwen3.8-27B \u2014 1M hosted context, native image and video understanding, thinking on by default and tunable with reasoning_effort."
  },
  {
    id: "Qwen4-35B-A3B",
    object: "model",
    created: 1797238247,
    owned_by: "gemo",
    display_name: "Qwen4-35B-A3B",
    upstream_id: "Qwen/Qwen4-35B-A3B",
    context_window: 1048576,
    input_modalities: ["text", "image"],
    description: "Qwen4-35B-A3B \u2014 efficient hybrid-attention architecture with a 1M native context, Vision Encoder and multi-token prediction for agile long-horizon work."
  }
];
var byId = new Map(GEMO_MODELS.map((model) => [model.id.toLowerCase(), model]));
var byUpstream = new Map(GEMO_MODELS.map((model) => [model.upstream_id.toLowerCase(), model]));
var MODEL_RENAMES = {
  // v2.9 — المعرف العام الموحّد السابق وكل تسمياته المتقاعدة.
  "gemo-2.7": DEFAULT_MODEL_ID,
  "gemo-free": DEFAULT_MODEL_ID,
  "super-gemo": DEFAULT_MODEL_ID,
  "gemo-lite": DEFAULT_MODEL_ID,
  "gemo-flash": DEFAULT_MODEL_ID,
  "gemo-max": DEFAULT_MODEL_ID,
  "mimo-v2.6-flash": DEFAULT_MODEL_ID,
  "mimo-v2.6-pro": DEFAULT_MODEL_ID,
  "mimo-v2.6-pro-ultraspeed": DEFAULT_MODEL_ID,
  // موديلات الصور المتقاعدة — الطلبات القديمة تُوجَّه للمحادثة النصية.
  "gemo-image": DEFAULT_MODEL_ID,
  "gemo-image-pro": DEFAULT_MODEL_ID,
  // أسماء upstream العارية (بلا مالك) تقبل كما هي.
  "deepseek-v4.1-flash-1017": "DeepSeek-V4.1-Flash-1017",
  "qwen3.8-27b": "Qwen3.8-27B",
  "qwen4-35b-a3b": "Qwen4-35B-A3B"
};
var publicIdForModel = /* @__PURE__ */ __name((requested) => {
  const key = (requested ?? "").trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  if (renamed) return renamed;
  return byUpstream.get(key)?.id ?? byId.get(key)?.id ?? DEFAULT_MODEL_ID;
}, "publicIdForModel");
var resolveUpstreamModel = /* @__PURE__ */ __name((requested) => {
  const key = (requested ?? "").trim().toLowerCase();
  const renamed = MODEL_RENAMES[key];
  const publicId = renamed ?? (byUpstream.get(key)?.id ?? byId.get(key)?.id ?? DEFAULT_MODEL_ID);
  const model = byId.get(publicId.toLowerCase());
  return model?.upstream_id ?? byId.get(DEFAULT_MODEL_ID.toLowerCase()).upstream_id;
}, "resolveUpstreamModel");
var modelsResponse = /* @__PURE__ */ __name(() => ({
  object: "list",
  data: GEMO_MODELS.map((model) => ({
    id: model.id,
    object: model.object,
    created: model.created,
    owned_by: model.owned_by,
    // `name` هي ما يعرضه منتقي النموذج عند الاكتشاف — نحتفظ بالاثنين.
    name: model.display_name,
    display_name: model.display_name,
    description: model.description,
    context_window: model.context_window,
    context_length: model.context_window,
    // موثّق من بطاقات النماذج: إدخال نص + صور، إخراج نص.
    input_modalities: [...model.input_modalities],
    output_modalities: ["text"]
  }))
}), "modelsResponse");

// worker/src/frames.ts
var translateModelFrame = /* @__PURE__ */ __name((data, modelId) => {
  if (!data || data === "[DONE]" || !data.includes('"model"')) {
    return data;
  }
  try {
    const frame = JSON.parse(data);
    if (typeof frame.model !== "string" || frame.model === modelId) {
      return data;
    }
    frame.model = modelId;
    return JSON.stringify(frame);
  } catch {
    return data;
  }
}, "translateModelFrame");

// src/services/providers/core/protocol.ts
var LOCAL_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[^/]+\.local)(?::\d+)?(?:[/?#]|$)/i;
var ENDPOINT_SUFFIX_RE = /(?:\/(?:chat\/completions|responses|messages|completions|models|api\/tags)|:(?:streamGenerateContent|generateContent))$/i;
var AUTO_V1_HOSTS_RE = /^https?:\/\/(?:api\.openai\.com|api\.anthropic\.com|api\.deepseek\.com|api\.groq\.com|api\.x\.ai|api\.together\.(?:xyz|ai)|api\.fireworks\.ai|api\.mistral\.ai|api\.moonshot\.(?:ai|cn)|api\.siliconflow\.(?:cn|com)|api\.perplexity\.ai|api\.cerebras\.ai)(?::\d+)?$/i;
var splitUrlParts = /* @__PURE__ */ __name((raw) => {
  const hashIdx = raw.indexOf("#");
  const hash = hashIdx >= 0 ? raw.slice(hashIdx) : "";
  const withoutHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const queryIdx = withoutHash.indexOf("?");
  const search = queryIdx >= 0 ? withoutHash.slice(queryIdx) : "";
  const path = (queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash).replace(/\/+$/, "");
  return { path, search, hash };
}, "splitUrlParts");
var normalizeProviderBaseUrl = /* @__PURE__ */ __name((url) => {
  const trimmed = (url ?? "").trim();
  if (!trimmed) {
    return "";
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const isRelative = trimmed.startsWith("/") && !trimmed.startsWith("//");
  const withScheme = isRelative ? trimmed : hasScheme ? trimmed : trimmed.startsWith("//") ? `https:${trimmed}` : LOCAL_HOST_RE.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
  const { path, search } = splitUrlParts(withScheme);
  let cleaned = path.replace(/\/+$/, "");
  if (ENDPOINT_SUFFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(ENDPOINT_SUFFIX_RE, "").replace(/\/+$/, "");
  }
  if (/^https?:\/\/openrouter\.ai$/i.test(cleaned)) {
    cleaned = `${cleaned}/api/v1`;
  } else if (/^https?:\/\/openrouter\.ai\/api$/i.test(cleaned)) {
    cleaned = `${cleaned}/v1`;
  }
  return search ? `${cleaned}${search}` : cleaned;
}, "normalizeProviderBaseUrl");
var isAnthropicHost = /* @__PURE__ */ __name((baseUrl) => Boolean(baseUrl && /api\.anthropic\.com|\/anthropic(\/|\?|$)|\/messages(\/|\?|$)/i.test(baseUrl)), "isAnthropicHost");
var isGeminiHost = /* @__PURE__ */ __name((baseUrl) => Boolean(
  baseUrl && /generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|:streamGenerateContent|:generateContent/i.test(
    baseUrl
  ) && !/\/openai(\/|\?|$)/i.test(baseUrl)
), "isGeminiHost");
var isResponsesEndpoint = /* @__PURE__ */ __name((baseUrl) => Boolean(baseUrl && /\/responses(\/|\?|$)/i.test(baseUrl)), "isResponsesEndpoint");
var isAzureOpenAIHost = /* @__PURE__ */ __name((baseUrl) => Boolean(baseUrl && /\.openai\.azure\.com(\/|\?|$|:)/i.test(baseUrl)), "isAzureOpenAIHost");
var resolveProviderProtocol = /* @__PURE__ */ __name((provider) => {
  const hint = (provider.kind ?? "").toLowerCase();
  const rawUrl = provider.baseUrl ?? "";
  if (hint === "anthropic" || isAnthropicHost(rawUrl)) {
    return "anthropic-messages";
  }
  if (hint === "gemini" || isGeminiHost(rawUrl)) {
    return "gemini-native";
  }
  if (hint === "openai-responses" || hint === "responses" || isResponsesEndpoint(rawUrl)) {
    return "openai-responses";
  }
  return "openai-chat";
}, "resolveProviderProtocol");
var providerAuthHeaders = /* @__PURE__ */ __name((protocol, apiKey, baseUrl) => {
  const key = apiKey?.trim();
  if (!key) {
    return {};
  }
  if (protocol === "anthropic-messages") {
    return { "x-api-key": key, "anthropic-version": "2023-06-01" };
  }
  if (protocol === "gemini-native") {
    return { "x-goog-api-key": key };
  }
  if (isAzureOpenAIHost(baseUrl)) {
    return { "api-key": key };
  }
  return { Authorization: `Bearer ${key}` };
}, "providerAuthHeaders");
var providerEndpoint = /* @__PURE__ */ __name((baseUrl, protocol, resource, options) => {
  const normalized = normalizeProviderBaseUrl(baseUrl);
  if (!normalized) {
    return "";
  }
  const { path, search } = splitUrlParts(normalized);
  let base = path;
  if (protocol === "gemini-native") {
    base = base.replace(/\/models$/i, "").replace(/\/+$/, "");
    const hasVersion = /\/v\d+(?:alpha|beta)?$/i.test(base);
    const root = hasVersion ? base : `${base}/v1beta`;
    if (resource === "models") {
      return `${root}/models${search}`;
    }
    const rawModel = (options?.model ?? "gemini-2.5-flash").trim().replace(/^models\//i, "");
    const encodedModel = encodeURIComponent(rawModel).replace(/%2F/gi, "/");
    const action = options?.stream === false ? "generateContent" : "streamGenerateContent";
    const baseQuery = search ? search.slice(1) : "";
    const query = action === "streamGenerateContent" ? baseQuery ? baseQuery.includes("alt=sse") ? `?${baseQuery}` : `?${baseQuery}&alt=sse` : "?alt=sse" : baseQuery ? `?${baseQuery}` : "";
    return `${root}/models/${encodedModel}:${action}${query}`;
  }
  if (AUTO_V1_HOSTS_RE.test(base)) {
    base = `${base}/v1`;
  }
  if (protocol === "anthropic-messages") {
    return `${base}/${resource === "models" ? "models" : "messages"}${search}`;
  }
  if (protocol === "openai-responses") {
    return `${base}/${resource === "models" ? "models" : "responses"}${search}`;
  }
  return `${base}/${resource === "models" ? "models" : "chat/completions"}${search}`;
}, "providerEndpoint");
var parseModelListPayload = /* @__PURE__ */ __name((body) => {
  if (Array.isArray(body)) {
    return body;
  }
  if (!body || typeof body !== "object") {
    return [];
  }
  const record = body;
  if (Array.isArray(record.data)) {
    return record.data;
  }
  if (Array.isArray(record.models)) {
    return record.models;
  }
  return [];
}, "parseModelListPayload");

// src/engine/sse.ts
var MAX_CARRY_CHARS = 8 * 1024 * 1024;
var SseDecoder = class {
  constructor() {
    this.decoder = new TextDecoder();
    this.carry = "";
    this.dataLines = [];
    this.hasData = false;
    this.eventType = "";
    this.lastId = "";
  }
  static {
    __name(this, "SseDecoder");
  }
  /** Feed one network chunk. Returns every frame that became complete. */
  push(chunk) {
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    return this.pushText(text);
  }
  /** Feed already-decoded text (tests and non-byte sources). */
  pushText(text) {
    const buffer = this.carry + text;
    const lines = buffer.split(/\r\n|\r|\n/);
    const incomplete = lines.pop() ?? "";
    this.carry = incomplete.length > MAX_CARRY_CHARS ? incomplete.slice(-MAX_CARRY_CHARS) : incomplete;
    const frames = [];
    for (const line of lines) {
      const frame = this.processLine(line);
      if (frame) frames.push(frame);
    }
    return frames;
  }
  /**
   * Clean end of stream: process the last line even without a trailing
   * terminator, then dispatch the pending event one final time (SSE spec).
   */
  end() {
    const rest = this.carry;
    this.carry = "";
    const frames = [];
    if (rest.length > 0) {
      const frame = this.processLine(rest);
      if (frame) frames.push(frame);
    }
    const pending = this.dispatch();
    if (pending) frames.push(pending);
    return frames;
  }
  /** Abrupt end of stream: drop the half line, flush only complete lines. */
  endAbrupt() {
    this.carry = "";
    const pending = this.dispatch();
    return pending ? [pending] : [];
  }
  processLine(line) {
    if (line === "") {
      return this.dispatch();
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        this.dataLines.push(value);
        this.hasData = true;
        break;
      case "event":
        this.eventType = value;
        break;
      case "id":
        if (!value.includes("\0")) this.lastId = value;
        break;
      default:
        break;
    }
    return null;
  }
  dispatch() {
    if (!this.hasData) {
      this.eventType = "";
      return null;
    }
    const frame = {
      event: this.eventType || "message",
      data: this.dataLines.join("\n"),
      id: this.lastId
    };
    this.dataLines = [];
    this.hasData = false;
    this.eventType = "";
    return frame;
  }
};

// src/engine/continuationSeam.ts
var MAX_SEAM_OVERLAP_CHARS = 240;
var MIN_SEAM_OVERLAP_CHARS = 3;
var stripContinuationOverlap = /* @__PURE__ */ __name((prefixText, newText) => {
  if (newText.length < MIN_SEAM_OVERLAP_CHARS) {
    return { text: newText, overlap: 0 };
  }
  const tail = prefixText.slice(-MAX_SEAM_OVERLAP_CHARS);
  const maxCandidate = Math.min(tail.length, newText.length, MAX_SEAM_OVERLAP_CHARS);
  for (let length = maxCandidate; length >= MIN_SEAM_OVERLAP_CHARS; length -= 1) {
    const candidate = tail.slice(tail.length - length);
    if (newText.startsWith(candidate)) {
      return { text: newText.slice(length), overlap: length };
    }
  }
  return { text: newText, overlap: 0 };
}, "stripContinuationOverlap");
var createContinuationSeam = /* @__PURE__ */ __name((prefixText) => ({
  prefixTail: prefixText.slice(-(MAX_SEAM_OVERLAP_CHARS + 64)),
  raw: ""
}), "createContinuationSeam");
var isPendingOverlap = /* @__PURE__ */ __name((tail, raw) => {
  if (raw.length === 0) {
    return false;
  }
  for (let start = 0; start + MIN_SEAM_OVERLAP_CHARS <= tail.length; start += 1) {
    if (tail.startsWith(raw, start)) {
      return true;
    }
  }
  return false;
}, "isPendingOverlap");
var continuationSeamDisplay = /* @__PURE__ */ __name((seam, delta) => {
  seam.raw += delta;
  const strip = stripContinuationOverlap(seam.prefixTail, seam.raw);
  if (strip.overlap > 0) {
    return strip.text;
  }
  if (isPendingOverlap(seam.prefixTail, seam.raw)) {
    return "";
  }
  return seam.raw;
}, "continuationSeamDisplay");
var CONTINUATION_USER_INSTRUCTION = "Continue your previous answer EXACTLY from the point where it stopped. Do not repeat any part you already wrote, do not restart, do not add commentary. Output ONLY the continuation.";

// worker/src/upstream.ts
var UPSTREAM_MAX_ATTEMPTS = 4;
var UPSTREAM_RETRY_AFTER_CAP_S = 8;
var UPSTREAM_RETRY_BUDGET_MS = 16e3;
var BASE_DELAYS_MS = [1e3, 3e3, 6e3];
var retryDelayMs = /* @__PURE__ */ __name((attempt, retryAfterSeconds) => {
  const base = BASE_DELAYS_MS[Math.min(Math.max(attempt, 1), BASE_DELAYS_MS.length) - 1] ?? 6e3;
  const jitter = base * (Math.random() * 0.4 - 0.2);
  const ours = Math.max(250, Math.round(base + jitter));
  const headerHint = typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(Math.ceil(retryAfterSeconds * 1e3), UPSTREAM_RETRY_AFTER_CAP_S * 1e3) : 0;
  return Math.max(ours, headerHint);
}, "retryDelayMs");
var isRetryableUpstreamStatus = /* @__PURE__ */ __name((status) => status === 429 || status === 502 || status === 503 || status === 504, "isRetryableUpstreamStatus");
var readRetryAfterSeconds = /* @__PURE__ */ __name((response) => {
  const raw = response.headers.get("retry-after");
  if (!raw) {
    return null;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return seconds;
  }
  const asDate = Date.parse(raw);
  if (Number.isFinite(asDate)) {
    return Math.max(1, (asDate - Date.now()) / 1e3);
  }
  return null;
}, "readRetryAfterSeconds");
var providerCooldownUntil = 0;
var noteProviderCooldown = /* @__PURE__ */ __name((untilMs) => {
  if (Number.isFinite(untilMs) && untilMs > providerCooldownUntil) {
    providerCooldownUntil = untilMs;
  }
}, "noteProviderCooldown");
var providerCooldownRemainingMs = /* @__PURE__ */ __name((now = Date.now()) => Math.max(0, providerCooldownUntil - now), "providerCooldownRemainingMs");
var syntheticCooldownResponse = /* @__PURE__ */ __name((remainingMs) => new Response(
  JSON.stringify({
    error: {
      message: "Channel cooldown active after an upstream 429; request deferred."
    }
  }),
  {
    status: 429,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": String(Math.max(1, Math.ceil(remainingMs / 1e3)))
    }
  }
), "syntheticCooldownResponse");
var abortableSleep = /* @__PURE__ */ __name((ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(signal.reason ?? new Error("aborted"));
    return;
  }
  let timer = null;
  const onAbort = /* @__PURE__ */ __name(() => {
    if (timer) clearTimeout(timer);
    reject(signal?.reason ?? new Error("aborted"));
  }, "onAbort");
  timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  signal?.addEventListener("abort", onAbort, { once: true });
}), "abortableSleep");
var fetchUpstreamWithRetry = /* @__PURE__ */ __name(async (url, init, options = {}) => {
  const doFetch = options.fetcher ?? fetch;
  const signal = init.signal ?? void 0;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => abortableSleep(ms, signal));
  const maxAttempts = Math.max(
    1,
    Math.min(options.maxAttempts ?? UPSTREAM_MAX_ATTEMPTS, UPSTREAM_MAX_ATTEMPTS)
  );
  let waitedMs = 0;
  let attempts = 0;
  let last = null;
  let lastError = null;
  const waitCooldown = /* @__PURE__ */ __name(async () => {
    if (!options.coordinateCooldown && !options.skipDuringCooldown) {
      return null;
    }
    const remaining = providerCooldownRemainingMs(now());
    if (remaining <= 0) {
      return null;
    }
    if (options.skipDuringCooldown) {
      return syntheticCooldownResponse(remaining);
    }
    const budgetLeft = Math.max(0, UPSTREAM_RETRY_BUDGET_MS - waitedMs);
    const wait = Math.min(remaining, budgetLeft);
    if (wait > 0) {
      waitedMs += wait;
      await sleep(wait);
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    }
    return null;
  }, "waitCooldown");
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
    const cooldownResponse = await waitCooldown();
    if (cooldownResponse) {
      return { response: cooldownResponse, attempts, waitedMs };
    }
    attempts = attempt;
    let response;
    try {
      response = await doFetch(url, init);
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw signal.reason ?? error;
      if (attempt === maxAttempts || waitedMs >= UPSTREAM_RETRY_BUDGET_MS) throw error;
      const delay2 = retryDelayMs(attempt);
      waitedMs += delay2;
      await sleep(delay2);
      continue;
    }
    if (!isRetryableUpstreamStatus(response.status)) {
      return { response, attempts, waitedMs };
    }
    try {
      await response.arrayBuffer();
    } catch {
    }
    last = response;
    lastError = null;
    const retryAfterSeconds = response.status === 429 ? readRetryAfterSeconds(response) : null;
    const delay = retryDelayMs(attempt, retryAfterSeconds);
    if (options.coordinateCooldown && response.status === 429) {
      const cooldownMs = retryAfterSeconds ? Math.min(
        Math.max(Math.ceil(retryAfterSeconds * 1e3), 1e3),
        UPSTREAM_RETRY_AFTER_CAP_S * 1e3
      ) : delay;
      noteProviderCooldown(now() + cooldownMs);
    }
    if (attempt === maxAttempts || waitedMs >= UPSTREAM_RETRY_BUDGET_MS) {
      break;
    }
    waitedMs += delay;
    await sleep(delay);
    if (signal?.aborted) throw signal.reason ?? new Error("aborted");
  }
  if (last) {
    return { response: last, attempts, waitedMs };
  }
  throw lastError ?? new Error("The upstream request failed.");
}, "fetchUpstreamWithRetry");
var stripOutputCaps = /* @__PURE__ */ __name((body) => {
  const next = { ...body };
  delete next.max_tokens;
  delete next.max_completion_tokens;
  delete next.max_output_tokens;
  return next;
}, "stripOutputCaps");

// src/engine/context/tokenEstimate.ts
var DEFAULT_IMAGE_TOKENS = 1100;
var estimateTextTokens = /* @__PURE__ */ __name((text, options) => {
  if (!text) {
    return 0;
  }
  const dense = options?.dense === true;
  let ascii = 0;
  let asciiDense = 0;
  let arabic = 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 128) {
      ascii += 1;
      if (dense && (code >= 33 && code <= 47 || // ! " # $ % & ' ( ) * + , - . /
      code >= 58 && code <= 64 || // : ; < = > ? @
      code >= 91 && code <= 96 || // [ \ ] ^ _ `
      code >= 123 && code <= 126)) {
        asciiDense += 1;
      }
    } else if (code >= 19968 && code <= 40959) {
      cjk += 1;
    } else if (code >= 1536 && code <= 1791) {
      arabic += 1;
    } else if (code >= 12352 && code <= 12543 || code >= 44032 && code <= 55215 || code >= 13312 && code <= 19903 || code >= 63744 && code <= 64255) {
      cjk += 1;
    } else if (code >= 1872 && code <= 1919 || code >= 2208 && code <= 2303 || code >= 64336 && code <= 65023 || code >= 65136 && code <= 65279) {
      arabic += 1;
    } else {
      other += 1;
    }
  }
  const asciiTokens = dense ? (ascii - asciiDense) / 4 + asciiDense / 1.8 : ascii / 4;
  return Math.ceil(asciiTokens + arabic * 0.45 + cjk * 0.9 + other * 0.6);
}, "estimateTextTokens");
var estimateMessageTokens = /* @__PURE__ */ __name((message) => {
  let total = 8;
  const content = message.content;
  if (typeof content === "string") {
    total += estimateTextTokens(content);
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.type === "text" && typeof part.text === "string") {
        total += estimateTextTokens(part.text);
      } else if (part?.type === "image_url") {
        total += DEFAULT_IMAGE_TOKENS;
      }
    }
  }
  if (message.tool_calls) {
    for (const call of message.tool_calls) {
      total += estimateTextTokens(call.function?.arguments ?? "", { dense: true }) + 12;
    }
  }
  return total;
}, "estimateMessageTokens");
var estimateMessagesTokens = /* @__PURE__ */ __name((messages) => {
  let total = 0;
  for (const message of messages) {
    total += estimateMessageTokens(message);
  }
  return total;
}, "estimateMessagesTokens");

// worker/src/quota.ts
var DAY_MS = 24 * 60 * 60 * 1e3;
var DAILY_TOKEN_LIMIT = 1e7;
var PLAN_LABELS = {
  free: "Gemo Free"
};
var DAILY_WINDOW_SECONDS = 5 * 60 * 60;
var utcDayFor = /* @__PURE__ */ __name((timestamp = Date.now()) => new Date(timestamp).toISOString().slice(0, 10), "utcDayFor");
var secondsUntilUtcMidnight = /* @__PURE__ */ __name((timestamp = Date.now()) => {
  const midnight = Date.UTC(
    new Date(timestamp).getUTCFullYear(),
    new Date(timestamp).getUTCMonth(),
    new Date(timestamp).getUTCDate() + 1
  );
  return Math.max(1, Math.ceil((midnight - timestamp) / 1e3));
}, "secondsUntilUtcMidnight");
var schemaReady2 = /* @__PURE__ */ new WeakSet();
var ensureQuotaSchema = /* @__PURE__ */ __name(async (db) => {
  if (schemaReady2.has(db)) return;
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS users (
         uid TEXT PRIMARY KEY,
         email TEXT,
         display_name TEXT,
         created_at INTEGER NOT NULL DEFAULT 0,
         last_seen_at INTEGER NOT NULL DEFAULT 0
       )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS usage_daily (
         uid TEXT NOT NULL,
         day TEXT NOT NULL,
         prompt_tokens INTEGER NOT NULL DEFAULT 0,
         completion_tokens INTEGER NOT NULL DEFAULT 0,
         requests INTEGER NOT NULL DEFAULT 0,
         updated_at INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (uid, day)
       )`
    ),
    // v2.9 — نافذة الـ5 ساعات اليومية: ثواني التوليد الفعلية لكل مستخدم.
    db.prepare(
      `CREATE TABLE IF NOT EXISTS usage_windows (
         uid TEXT NOT NULL,
         day TEXT NOT NULL,
         active_seconds INTEGER NOT NULL DEFAULT 0,
         updated_at INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (uid, day)
       )`
    )
  ]);
  schemaReady2.add(db);
}, "ensureQuotaSchema");
var getDailyLimit = /* @__PURE__ */ __name(async (db, uid, day = utcDayFor(), limitTokens = DAILY_TOKEN_LIMIT) => {
  const quota = await getQuota(db, uid, day);
  const remaining = Math.max(0, limitTokens - quota.used);
  const resetsInSeconds = secondsUntilUtcMidnight();
  return {
    day,
    plan: "free",
    planLabel: PLAN_LABELS.free,
    usedTokens: quota.used,
    limitTokens,
    remainingTokens: remaining,
    percentRemaining: Math.max(0, Math.min(100, Math.round(remaining / limitTokens * 100))),
    resetsInSeconds,
    resetAt: Date.now() + resetsInSeconds * 1e3,
    requests: quota.requests,
    exhausted: quota.used >= limitTokens
  };
}, "getDailyLimit");
var getQuota = /* @__PURE__ */ __name(async (db, uid, day = utcDayFor()) => {
  await ensureQuotaSchema(db);
  const row = await db.prepare(
    "SELECT prompt_tokens, completion_tokens, requests FROM usage_daily WHERE uid = ? AND day = ?"
  ).bind(uid, day).first();
  const used = (row?.prompt_tokens ?? 0) + (row?.completion_tokens ?? 0);
  return {
    day,
    used,
    requests: row?.requests ?? 0
  };
}, "getQuota");
var recordUsage = /* @__PURE__ */ __name(async (db, uid, promptTokens, completionTokens, day = utcDayFor()) => {
  await ensureQuotaSchema(db);
  await db.prepare(
    `INSERT INTO usage_daily (uid, day, prompt_tokens, completion_tokens, requests, updated_at)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (uid, day) DO UPDATE SET
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens,
         requests = requests + 1,
         updated_at = excluded.updated_at`
  ).bind(uid, day, Math.max(0, promptTokens), Math.max(0, completionTokens), Date.now()).run();
}, "recordUsage");
var touchUser = /* @__PURE__ */ __name(async (db, uid, email, displayName) => {
  await ensureQuotaSchema(db);
  await db.prepare(
    `INSERT INTO users (uid, email, display_name, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (uid) DO UPDATE SET
         email = COALESCE(excluded.email, users.email),
         display_name = COALESCE(excluded.display_name, users.display_name),
         last_seen_at = excluded.last_seen_at`
  ).bind(uid, email, displayName, Date.now(), Date.now()).run();
}, "touchUser");
var getWindow = /* @__PURE__ */ __name(async (db, uid, limitSeconds = DAILY_WINDOW_SECONDS, day = utcDayFor()) => {
  await ensureQuotaSchema(db);
  const row = await db.prepare("SELECT active_seconds FROM usage_windows WHERE uid = ? AND day = ?").bind(uid, day).first();
  const usedSeconds = Math.max(0, row?.active_seconds ?? 0);
  return {
    day,
    usedSeconds,
    limitSeconds,
    remainingSeconds: Math.max(0, limitSeconds - usedSeconds)
  };
}, "getWindow");
var recordWindowSeconds = /* @__PURE__ */ __name(async (db, uid, seconds, day = utcDayFor()) => {
  const clamped = Math.min(
    MAX_RECORDABLE_REQUEST_SECONDS,
    Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  );
  if (clamped <= 0) return;
  await ensureQuotaSchema(db);
  await db.prepare(
    `INSERT INTO usage_windows (uid, day, active_seconds, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (uid, day) DO UPDATE SET
         active_seconds = active_seconds + excluded.active_seconds,
         updated_at = excluded.updated_at`
  ).bind(uid, day, Math.round(clamped), Date.now()).run();
}, "recordWindowSeconds");
var estimatePromptTokens = /* @__PURE__ */ __name((messages) => estimateMessagesTokens(
  Array.isArray(messages) ? messages : []
), "estimatePromptTokens");

// worker/src/chat.ts
var extractUsageFromLine = /* @__PURE__ */ __name((line) => {
  const marker = '"usage"';
  const index = line.lastIndexOf(marker);
  if (index === -1) return null;
  let depth = 0;
  let start = -1;
  let end = -1;
  for (let i = index + marker.length; i < line.length; i += 1) {
    const char = line[i];
    if (char === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        end = i + 1;
        break;
      }
    }
  }
  if (start === -1 || end === -1) return null;
  try {
    const usage = JSON.parse(line.slice(start, end));
    if (typeof usage.prompt_tokens === "number" || typeof usage.completion_tokens === "number") {
      return {
        prompt: usage.prompt_tokens ?? 0,
        completion: usage.completion_tokens ?? 0
      };
    }
  } catch {
  }
  return null;
}, "extractUsageFromLine");
var effectiveErrorStatus = /* @__PURE__ */ __name((status, body) => {
  if (!body || status !== 200) return status;
  const match = /"(?:type|code)"\s*:\s*"([^"]+)"/.exec(body);
  if (!match) return status;
  if (/rate.?limit/i.test(match[1])) return 429;
  if (/insufficient|balance/i.test(match[1])) return 402;
  if (/content.?filter/i.test(match[1])) return 421;
  return status;
}, "effectiveErrorStatus");
var activeMainByUser = /* @__PURE__ */ new Map();
var acquireMainTurn = /* @__PURE__ */ __name((uid) => {
  activeMainByUser.set(uid, (activeMainByUser.get(uid) ?? 0) + 1);
}, "acquireMainTurn");
var releaseMainTurn = /* @__PURE__ */ __name((uid) => {
  const next = (activeMainByUser.get(uid) ?? 0) - 1;
  if (next > 0) activeMainByUser.set(uid, next);
  else activeMainByUser.delete(uid);
}, "releaseMainTurn");
var activeMainTurnsForUser = /* @__PURE__ */ __name((uid) => activeMainByUser.get(uid) ?? 0, "activeMainTurnsForUser");
var addUsage = /* @__PURE__ */ __name((total, next) => ({
  prompt: total.prompt + next.prompt,
  completion: total.completion + next.completion
}), "addUsage");
var streamRound = /* @__PURE__ */ __name(async (upstream, options, write) => {
  const { idleTimeoutMs, signal, activeReader, clientCancelledRef, seamRef, emittedRef, publicModelId, state } = options;
  const decoder = new SseDecoder();
  const encoder = new TextEncoder();
  let reader = null;
  let clientGone = false;
  let reachedEof = false;
  let sawDone = false;
  let pendingOut = "";
  const queueOut = /* @__PURE__ */ __name((line) => {
    pendingOut += line;
  }, "queueOut");
  const flushPending = /* @__PURE__ */ __name(() => {
    if (!pendingOut) return;
    const bytes = encoder.encode(pendingOut);
    pendingOut = "";
    write(bytes);
  }, "flushPending");
  const cancelUpstream = /* @__PURE__ */ __name((reason) => {
    if (!reader) return;
    void reader.cancel(reason).catch(() => void 0);
  }, "cancelUpstream");
  const waitForRead = /* @__PURE__ */ __name((target) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }
    let settled = false;
    let timer = null;
    const cleanup = /* @__PURE__ */ __name(() => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener("abort", onAbort);
    }, "cleanup");
    const finish = /* @__PURE__ */ __name((callback) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    }, "finish");
    const onAbort = /* @__PURE__ */ __name(() => finish(() => {
      cancelUpstream(signal?.reason);
      resolve(null);
    }), "onAbort");
    timer = setTimeout(() => {
      finish(() => {
        cancelUpstream(new Error("upstream idle timeout"));
        resolve(null);
      });
    }, idleTimeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    target.read().then(
      (result) => finish(() => resolve(result)),
      (error) => finish(() => reject(error))
    );
  }), "waitForRead");
  const handleFrame = /* @__PURE__ */ __name((data) => {
    if (data === "[DONE]") {
      sawDone = true;
      if (state.sawFinish) {
        queueOut("data: [DONE]\n\n");
      } else {
        state.heldDone = true;
      }
      return;
    }
    if (data.charCodeAt(0) !== 123) {
      const found = extractUsageFromLine(data);
      if (found) {
        state.usageTotal = addUsage(state.usageTotal, found);
        state.sawUsage = true;
      }
      queueOut(`data: ${translateModelFrame(data, publicModelId)}

`);
      return;
    }
    let out = data;
    {
      const modelMatch = /"model"\s*:\s*"([^"]*)"/.exec(data);
      if (modelMatch && modelMatch[1] !== publicModelId) {
        out = data.replace(modelMatch[0], `"model":"${publicModelId}"`);
      }
      const finishMatch = /"finish_reason"\s*:\s*"([^"]*)"/.exec(data);
      if (finishMatch && finishMatch[1]) {
        state.sawFinish = true;
      }
      if (!state.sawToolActivity && data.includes('"tool_calls"')) {
        state.sawToolActivity = true;
      }
      const usageFound = extractUsageFromLine(data);
      if (usageFound) {
        state.usageTotal = addUsage(state.usageTotal, usageFound);
        state.sawUsage = true;
      }
      let content = "";
      const contentMatch = /"content"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(data);
      if (contentMatch) {
        try {
          content = JSON.parse('"' + contentMatch[1] + '"');
        } catch {
          content = "";
        }
        if (content && seamRef.seam) {
          const seam = seamRef.seam;
          const displayed = continuationSeamDisplay(seam, content);
          const emit = displayed.length > emittedRef.length ? displayed.slice(emittedRef.length) : "";
          if (emit !== content) {
            out = out.replace(contentMatch[0], `"content":${JSON.stringify(emit)}`);
          }
          if (emit) {
            emittedRef.length = displayed.length;
            state.contentText += emit;
          }
        } else if (content) {
          state.contentText += content;
        }
      }
      const reasoningMatch = /"(?:reasoning_content|reasoning_text|reasoning|thinking)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(data);
      if (reasoningMatch) {
        try {
          state.reasoningText += JSON.parse('"' + reasoningMatch[1] + '"');
        } catch {
        }
      }
    }
    queueOut(`data: ${out}

`);
  }, "handleFrame");
  try {
    if (!upstream.body) {
      throw new Error("The upstream response has no body.");
    }
    reader = upstream.body.getReader();
    activeReader.current = reader;
    for (; ; ) {
      const read = await waitForRead(reader);
      if (read === null) break;
      if (read.done) {
        reachedEof = true;
        break;
      }
      for (const frameData of decoder.push(read.value)) {
        handleFrame(frameData.data);
      }
      flushPending();
      if (sawDone) break;
    }
    if (reachedEof || sawDone) {
      for (const frameData of decoder.end()) {
        handleFrame(frameData.data);
      }
      flushPending();
    } else {
      for (const frameData of decoder.endAbrupt()) {
        handleFrame(frameData.data);
      }
      flushPending();
    }
  } catch {
    for (const frameData of decoder.endAbrupt()) {
      try {
        handleFrame(frameData.data);
      } catch {
      }
    }
    try {
      flushPending();
    } catch {
    }
    clientGone = clientCancelledRef.value || signal?.aborted === true;
  } finally {
    if (!reachedEof) {
      cancelUpstream(signal?.reason);
    }
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
      }
    }
    activeReader.current = null;
  }
  return {
    completed: state.sawFinish,
    clientGone
  };
}, "streamRound");
var proxyGemoStream = /* @__PURE__ */ __name((upstream, ctx, onComplete, options = {}) => {
  const signal = options.signal;
  const idleTimeoutMs = options.idleTimeoutMs ?? UPSTREAM_IDLE_TIMEOUT_MS;
  const maxRounds = options.maxRounds ?? 4;
  const activeReader = {
    current: null
  };
  let clientCancelled = false;
  let streamController = null;
  const currentController = /* @__PURE__ */ __name(() => streamController, "currentController");
  const cancelUpstream = /* @__PURE__ */ __name((reason) => {
    const reader = activeReader.current;
    if (!reader) return;
    void reader.cancel(reason).catch(() => void 0);
  }, "cancelUpstream");
  const onClientAbort = /* @__PURE__ */ __name(() => {
    cancelUpstream(signal?.reason);
  }, "onClientAbort");
  const readable = new ReadableStream({
    start(controller) {
      streamController = controller;
    },
    cancel(reason) {
      clientCancelled = true;
      cancelUpstream(reason);
    }
  });
  if (signal) {
    if (signal.aborted) onClientAbort();
    else signal.addEventListener("abort", onClientAbort, { once: true });
  }
  const scanner = (async () => {
    const encoder = new TextEncoder();
    const state = {
      contentText: "",
      reasoningText: "",
      sawToolActivity: false,
      sawFinish: false,
      heldDone: false,
      usageTotal: { prompt: 0, completion: 0 },
      sawUsage: false
    };
    let pingTimer = null;
    let reachedCompletion = false;
    const writeChunk = /* @__PURE__ */ __name((bytes) => {
      if (clientCancelled || signal?.aborted) {
        throw new Error("stream cancelled");
      }
      currentController()?.enqueue(bytes);
    }, "writeChunk");
    let round = 0;
    let closeReason = "rounds-exhausted";
    try {
      pingTimer = setInterval(() => {
        if (signal?.aborted || clientCancelled) return;
        try {
          writeChunk(encoder.encode(": ping\n\n"));
        } catch {
        }
      }, 12e3);
      let roundResponse = upstream;
      let zeroProgressRetries = 0;
      while (roundResponse && round < maxRounds && !reachedCompletion && !clientCancelled && !signal?.aborted) {
        round += 1;
        const seamRef = {
          seam: round > 1 && state.contentText ? createContinuationSeam(state.contentText) : null
        };
        const emittedRef = { length: 0 };
        const outcome = await streamRound(
          roundResponse,
          {
            idleTimeoutMs,
            signal,
            activeReader,
            clientCancelledRef: { get value() {
              return clientCancelled;
            } },
            seamRef,
            emittedRef,
            publicModelId: options.publicModelId ?? DEFAULT_MODEL_ID,
            state
          },
          writeChunk
        );
        if (outcome.completed) {
          reachedCompletion = true;
          break;
        }
        if (outcome.clientGone || clientCancelled || signal?.aborted) {
          closeReason = "client-gone";
          break;
        }
        if (state.sawToolActivity) {
          closeReason = "tool-activity";
          break;
        }
        if (!options.reopen || !Array.isArray(options.originalMessages)) {
          closeReason = "no-reopen";
          break;
        }
        if (round >= maxRounds) {
          closeReason = "rounds-exhausted";
          break;
        }
        let nextMessages = null;
        if (state.contentText.trim().length > 0) {
          nextMessages = [
            ...options.originalMessages,
            { role: "assistant", content: state.contentText },
            { role: "user", content: CONTINUATION_USER_INSTRUCTION }
          ];
        } else if (state.reasoningText.trim().length > 0) {
          nextMessages = [
            ...options.originalMessages,
            { role: "assistant", content: "", reasoning_content: state.reasoningText },
            { role: "user", content: CONTINUATION_USER_INSTRUCTION }
          ];
        } else if (zeroProgressRetries < 1) {
          zeroProgressRetries += 1;
          nextMessages = [...options.originalMessages];
        }
        if (!nextMessages) {
          closeReason = "no-continuable-context";
          break;
        }
        writeChunk(encoder.encode(`: gemo-continuity round=${round + 1}

`));
        const reopened = await options.reopen(nextMessages).catch(() => null);
        if (!reopened || !reopened.ok || !reopened.body) {
          closeReason = "reopen-failed";
          break;
        }
        closeReason = "rounds-exhausted";
        roundResponse = reopened;
      }
    } catch {
    } finally {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      signal?.removeEventListener("abort", onClientAbort);
      if (!reachedCompletion) {
        cancelUpstream(signal?.reason);
      }
      if (!reachedCompletion && !clientCancelled && !signal?.aborted) {
        try {
          currentController()?.enqueue(
            encoder.encode(`: gemo-close reason=${closeReason} rounds=${round}

`)
          );
        } catch {
        }
      }
      if (state.heldDone && !reachedCompletion && !clientCancelled && !signal?.aborted) {
        try {
          currentController()?.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch {
        }
      }
      try {
        currentController()?.close();
      } catch {
      }
      await onComplete(state.sawUsage ? state.usageTotal : null).catch(() => void 0);
    }
  })();
  ctx.waitUntil(scanner);
  return new Response(readable, {
    status: upstream.status,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no"
    }
  });
}, "proxyGemoStream");
var extractUsageFromBody = /* @__PURE__ */ __name((text) => {
  try {
    const parsed = JSON.parse(text);
    if (parsed.usage) {
      return {
        prompt: parsed.usage.prompt_tokens ?? 0,
        completion: parsed.usage.completion_tokens ?? 0
      };
    }
  } catch {
  }
  return null;
}, "extractUsageFromBody");
var handleChatCompletions = /* @__PURE__ */ __name(async (request, env, ctx) => {
  let user;
  try {
    user = await requireAuth(request, env);
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, "auth_session", 401);
    throw error;
  }
  if (user.uid.startsWith("guest:")) {
    const guestLimit = await checkRateLimit(env, request, "chat-guest", user.uid);
    if (!guestLimit.allowed) {
      return json(
        {
          error: {
            message: "Too many requests from this network in a minute. Please slow down and retry shortly.",
            type: "rate_limited",
            code: 429
          }
        },
        429,
        { "Retry-After": String(Math.max(1, guestLimit.retryAfterSeconds)) }
      );
    }
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return errorPayload("Invalid JSON body", "bad_request", 400);
  }
  if (!Array.isArray(payload.messages)) {
    return errorPayload("messages array is required", "bad_request", 400);
  }
  const estimated = estimatePromptTokens(payload.messages);
  const publicModelId = publicIdForModel(payload.model);
  const upstreamModel = resolveUpstreamModel(payload.model);
  if (!env.GEMO_API_KEY) {
    return providerErrorResponse({
      kind: "provider_unconfigured",
      message: "The model provider is not configured on the server (missing GEMO_API_KEY). Set the Worker secret with `wrangler secret put GEMO_API_KEY` and retry.",
      status: 502,
      upstreamStatus: 0
    });
  }
  try {
    const daily = await getDailyLimit(env.DB, user.uid);
    if (daily.exhausted) {
      const hours = Math.floor(daily.resetsInSeconds / 3600);
      const minutes = Math.floor(daily.resetsInSeconds % 3600 / 60);
      return json(
        {
          error: {
            message: `You have reached your daily limit of ${daily.limitTokens.toLocaleString("en-US")} tokens on the ${daily.planLabel} plan. Your limit refreshes in ${hours}h ${minutes}m (00:00 UTC). Open Settings \u2192 Usage to watch the reset countdown.`,
            type: "daily_limit_reached",
            code: 429,
            resetsInSeconds: daily.resetsInSeconds,
            plan: daily.plan,
            limitTokens: daily.limitTokens,
            usedTokens: daily.usedTokens
          }
        },
        429,
        { "Retry-After": String(daily.resetsInSeconds) }
      );
    }
  } catch {
  }
  const startedAt = Date.now();
  const record = /* @__PURE__ */ __name((usage2) => {
    const tokens = recordUsage(
      env.DB,
      user.uid,
      usage2 ? usage2.prompt : estimated,
      usage2 ? usage2.completion : 0
    ).catch(() => void 0);
    const seconds = recordWindowSeconds(env.DB, user.uid, (Date.now() - startedAt) / 1e3).catch(
      () => void 0
    );
    return Promise.all([tokens, seconds]).then(() => void 0);
  }, "record");
  const upstreamBody = { ...stripOutputCaps(payload), model: upstreamModel };
  const upstreamProtocol = resolveProviderProtocol({ baseUrl: env.GEMO_BASE_URL });
  const upstreamUrl = providerEndpoint(env.GEMO_BASE_URL, upstreamProtocol, "chat", {
    model: upstreamModel,
    stream: true
  });
  const upstreamHeaders = /* @__PURE__ */ __name((stream) => ({
    Authorization: `Bearer ${env.GEMO_API_KEY}`,
    "Content-Type": "application/json",
    ...stream ? { Accept: "text/event-stream" } : {}
  }), "upstreamHeaders");
  const isBackground = request.headers.get("x-gemo-background") === "1";
  if (isBackground && activeMainTurnsForUser(user.uid) > 0) {
    return providerErrorResponse({
      kind: "provider_rate_limited",
      message: "A main chat turn is active for this user; background work is deferred so it cannot use the provider quota needed by the main reply.",
      status: 429,
      upstreamStatus: 429,
      retryAfterSeconds: 2
    });
  }
  const retryOptions = isBackground ? { maxAttempts: 1, skipDuringCooldown: true } : { coordinateCooldown: true };
  if (!isBackground) acquireMainTurn(user.uid);
  let mainReleased = false;
  const releaseMain = /* @__PURE__ */ __name(() => {
    if (mainReleased) return;
    mainReleased = true;
    releaseMainTurn(user.uid);
  }, "releaseMain");
  const connect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
  let upstreamResponse;
  try {
    const outcome = await fetchUpstreamWithRetry(
      upstreamUrl,
      {
        method: "POST",
        headers: upstreamHeaders(payload.stream === true),
        body: JSON.stringify(upstreamBody),
        signal: connect.signal
      },
      retryOptions
    );
    upstreamResponse = outcome.response;
  } catch {
    connect.cleanup();
    releaseMain();
    if (request.signal.aborted) {
      return errorPayload("Request cancelled", "cancelled", 499);
    }
    if (connect.timedOut()) {
      return providerErrorResponse({
        kind: "provider_error",
        message: "The model provider did not answer in time (no response headers from the upstream). This is a provider-connectivity problem, not your Gemo session.",
        status: 502,
        upstreamStatus: 0
      });
    }
    return providerErrorResponse({
      kind: "provider_error",
      message: "The model provider could not be reached from the server (network failure between Gemo Cloud and the upstream). This is a provider-connectivity problem, not your Gemo session.",
      status: 502,
      upstreamStatus: 0
    });
  }
  if (!upstreamResponse.ok) {
    const text2 = await upstreamResponse.text().catch(() => null);
    connect.cleanup();
    releaseMain();
    return providerErrorResponse(
      classifyUpstreamFailure(upstreamResponse.status, text2, {
        retryAfterSeconds: readRetryAfterSeconds(upstreamResponse)
      })
    );
  }
  if (payload.stream === true) {
    const contentType = (upstreamResponse.headers.get("Content-Type") ?? "").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
      const text2 = await upstreamResponse.text().catch(() => null);
      const effectiveStatus = effectiveErrorStatus(upstreamResponse.status, text2);
      connect.cleanup();
      releaseMain();
      return providerErrorResponse(
        classifyUpstreamFailure(effectiveStatus, text2, {
          retryAfterSeconds: readRetryAfterSeconds(upstreamResponse)
        })
      );
    }
    connect.cleanup();
    const reopen = /* @__PURE__ */ __name((messages) => {
      const retryConnect = timeoutSignal(request.signal, UPSTREAM_CONNECT_TIMEOUT_MS);
      return fetchUpstreamWithRetry(
        upstreamUrl,
        {
          method: "POST",
          headers: upstreamHeaders(true),
          body: JSON.stringify({ ...upstreamBody, messages }),
          signal: retryConnect.signal
        },
        retryOptions
      ).then((outcome) => {
        const response = outcome.response;
        if (!response.ok) return null;
        const type = (response.headers.get("Content-Type") ?? "").toLowerCase();
        if (!type.includes("text/event-stream")) return null;
        return response;
      }).catch(() => null).finally(() => retryConnect.cleanup());
    }, "reopen");
    try {
      return proxyGemoStream(
        upstreamResponse,
        ctx,
        (usage2) => {
          releaseMain();
          return record(usage2);
        },
        {
          signal: request.signal,
          reopen,
          originalMessages: payload.messages,
          publicModelId
        }
      );
    } catch (error) {
      releaseMain();
      throw error;
    }
  }
  let text;
  try {
    text = await upstreamResponse.text();
  } catch {
    connect.cleanup();
    releaseMain();
    if (request.signal.aborted) return errorPayload("Request cancelled", "cancelled", 499);
    if (connect.timedOut()) {
      return providerErrorResponse({
        kind: "provider_error",
        message: "The model provider stopped answering before the response completed (body timeout). This is a provider-connectivity problem, not your Gemo session.",
        status: 502,
        upstreamStatus: 0
      });
    }
    return providerErrorResponse({
      kind: "provider_error",
      message: "The model provider stopped answering before the response completed. This is a provider-connectivity problem, not your Gemo session.",
      status: 502,
      upstreamStatus: 0
    });
  }
  connect.cleanup();
  releaseMain();
  const usage = extractUsageFromBody(text);
  await record(usage);
  try {
    const parsed = JSON.parse(text);
    parsed.model = publicModelId;
    return json(parsed, upstreamResponse.status);
  } catch {
    return new Response(text, {
      status: upstreamResponse.status,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }
}, "handleChatCompletions");

// worker/src/cors.ts
var parseAllowedOrigins = /* @__PURE__ */ __name((raw) => (raw ?? "").split(",").map((item) => item.trim().replace(/\/+$/, "")).filter(Boolean), "parseAllowedOrigins");
var normalizedOrigin = /* @__PURE__ */ __name((value) => {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}, "normalizedOrigin");
var resolveCorsOrigin = /* @__PURE__ */ __name((request, allowedOrigins) => {
  const requested = normalizedOrigin(request.headers.get("Origin"));
  if (!requested) return null;
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(requested) ? requested : null;
  }
  const self = normalizedOrigin(request.url);
  return self && self === requested ? requested : null;
}, "resolveCorsOrigin");
var corsHeaders = /* @__PURE__ */ __name((origin) => origin ? {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Request-Id",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin"
} : { Vary: "Origin" }, "corsHeaders");
var preflightResponse = /* @__PURE__ */ __name((origin) => origin ? new Response(null, { status: 204, headers: corsHeaders(origin) }) : new Response(null, { status: 403, headers: { Vary: "Origin" } }), "preflightResponse");

// worker/src/observability.ts
var REQUEST_ID_HEADER = "X-Request-Id";
var WORKER_NAME = "gemo-chat";
var requestIdFor = /* @__PURE__ */ __name((request) => {
  const incoming = request.headers.get("x-request-id");
  if (incoming && /^[A-Za-z0-9._-]{8,128}$/.test(incoming)) return incoming;
  return request.headers.get("cf-ray") ?? crypto.randomUUID();
}, "requestIdFor");
var apiSecurityHeaders = /* @__PURE__ */ __name(() => ({
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cross-Origin-Resource-Policy": "same-origin"
}), "apiSecurityHeaders");
var logRequest = /* @__PURE__ */ __name((entry) => {
  const line = {
    event: "http_request",
    requestId: entry.requestId,
    route: entry.route,
    method: entry.method,
    status: entry.status,
    ms: entry.ms,
    uid: entry.uid ?? null
  };
  console.log(JSON.stringify(line));
}, "logRequest");

// worker/src/ssrf.ts
var SsrfBlockedError = class extends Error {
  static {
    __name(this, "SsrfBlockedError");
  }
  constructor(message) {
    super(message);
    this.name = "SsrfBlockedError";
  }
};
var DEFAULT_PROTOCOLS = ["http:", "https:"];
var BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"];
var MAX_REDIRECTS = 5;
var DNS_TIMEOUT_MS = 4e3;
var normalizeHostname = /* @__PURE__ */ __name((hostname) => hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, ""), "normalizeHostname");
var ipv4Parts = /* @__PURE__ */ __name((host) => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts;
}, "ipv4Parts");
var isBlockedIpv4 = /* @__PURE__ */ __name((a, b, c, d) => {
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}, "isBlockedIpv4");
var ipv6Groups = /* @__PURE__ */ __name((host) => {
  const zoneIndex = host.indexOf("%");
  const clean = (zoneIndex >= 0 ? host.slice(0, zoneIndex) : host).toLowerCase();
  if (!clean.includes(":")) return null;
  let value = clean;
  const tailMatch = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(value);
  if (tailMatch) {
    const v4 = ipv4Parts(tailMatch[1]);
    if (!v4) return null;
    const hi = (v4[0] << 8 | v4[1]).toString(16);
    const lo = (v4[2] << 8 | v4[3]).toString(16);
    value = `${value.slice(0, value.length - tailMatch[1].length)}${hi}:${lo}`;
  }
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const parse = /* @__PURE__ */ __name((part) => {
    if (!part) return [];
    const groups = part.split(":");
    const out = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  }, "parse");
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  return [...head, ...Array.from({ length: Math.max(0, missing) }, () => 0), ...tail];
}, "ipv6Groups");
var isBlockedIpv6 = /* @__PURE__ */ __name((groups) => {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstFiveZero && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
  if (firstFiveZero && g5 === 65535) {
    return isBlockedIpv4(g6 >> 8, g6 & 255, g7 >> 8, g7 & 255);
  }
  if (firstFiveZero && g5 === 0) {
    return true;
  }
  if (g0 === 100 && g1 === 65435 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;
  if (g0 === 256 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 8193 && (g1 === 0 || (g1 & 65520) === 16)) return true;
  if (g0 === 8193 && g1 === 3512) return true;
  if (g0 === 8194) return true;
  if ((g0 & 65024) === 64512) return true;
  if ((g0 & 65472) === 65152) return true;
  if ((g0 & 65280) === 65280) return true;
  return (g0 & 57344) !== 8192;
}, "isBlockedIpv6");
var isPrivateAddress = /* @__PURE__ */ __name((raw) => {
  const address = normalizeHostname(raw.trim());
  const v4 = ipv4Parts(address);
  if (v4) return isBlockedIpv4(v4[0], v4[1], v4[2], v4[3]);
  const v6 = ipv6Groups(address);
  if (v6) return isBlockedIpv6(v6);
  return false;
}, "isPrivateAddress");
var isIpLiteral = /* @__PURE__ */ __name((hostname) => {
  const host = normalizeHostname(hostname);
  return ipv4Parts(host) !== null || ipv6Groups(host) !== null;
}, "isIpLiteral");
var isLocalHostname = /* @__PURE__ */ __name((host) => {
  if (host === "localhost" || host === "metadata.google.internal") return true;
  return BLOCKED_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}, "isLocalHostname");
var parsePublicUrl = /* @__PURE__ */ __name((raw, options = {}) => {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocols = options.protocols ?? DEFAULT_PROTOCOLS;
  if (!protocols.includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;
  const host = normalizeHostname(parsed.hostname);
  if (!host) return null;
  if (isLocalHostname(host)) return null;
  if (isIpLiteral(host)) {
    if (options.blockIpLiterals) return null;
    if (isPrivateAddress(host)) return null;
  }
  return parsed;
}, "parsePublicUrl");
var dnsOverHttpsLookup = /* @__PURE__ */ __name(async (hostname) => {
  const addresses = [];
  for (const type of ["A", "AAAA"]) {
    const response = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      {
        headers: { Accept: "application/dns-json" },
        signal: AbortSignal.timeout(DNS_TIMEOUT_MS)
      }
    );
    if (!response.ok) continue;
    const payload = await response.json().catch(() => null);
    for (const answer of payload?.Answer ?? []) {
      const expected = type === "A" ? 1 : 28;
      if (answer.type === expected && typeof answer.data === "string" && answer.data.trim()) {
        addresses.push(answer.data.trim());
      }
    }
  }
  return addresses;
}, "dnsOverHttpsLookup");
var validatePublicUrl = /* @__PURE__ */ __name(async (raw, options = {}) => {
  const parsed = parsePublicUrl(raw, options);
  if (!parsed) {
    throw new SsrfBlockedError("URL refused: not a public http(s) address");
  }
  const host = normalizeHostname(parsed.hostname);
  if (isIpLiteral(host)) {
    return parsed;
  }
  const lookup = options.lookupHost ?? dnsOverHttpsLookup;
  let addresses;
  try {
    addresses = await lookup(host);
  } catch {
    throw new SsrfBlockedError("URL refused: DNS lookup failed");
  }
  if (addresses.length === 0) {
    throw new SsrfBlockedError("URL refused: host did not resolve to a public address");
  }
  for (const address of addresses) {
    if (isPrivateAddress(address)) {
      throw new SsrfBlockedError("URL refused: host resolves to a private or reserved address");
    }
  }
  return parsed;
}, "validatePublicUrl");
var REDIRECT_STATUSES = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
var fetchPublicUrl = /* @__PURE__ */ __name(async (rawUrl, options = {}) => {
  const protocols = options.protocols ?? DEFAULT_PROTOCOLS;
  const origin = new URL(rawUrl).origin;
  let currentUrl = rawUrl;
  let method = (options.method ?? "GET").toUpperCase();
  let body = options.body ?? void 0;
  let headers = new Headers(options.headers ?? void 0);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = await validatePublicUrl(currentUrl, {
      protocols,
      blockIpLiterals: options.blockIpLiterals,
      lookupHost: options.lookupHost
    });
    const response = await fetch(parsed.toString(), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? void 0 : body,
      redirect: "manual",
      signal: options.signal
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, url: parsed.toString() };
    }
    const location = response.headers.get("Location");
    if (!location) {
      return { response, url: parsed.toString() };
    }
    if (hop === MAX_REDIRECTS) {
      throw new SsrfBlockedError("URL refused: too many redirects");
    }
    let next;
    try {
      next = new URL(location, parsed);
    } catch {
      throw new SsrfBlockedError("URL refused: invalid redirect target");
    }
    if (!protocols.includes(next.protocol)) {
      throw new SsrfBlockedError("URL refused: redirect to a non-http(s) scheme");
    }
    if (options.rejectCrossOriginRedirects && next.origin !== origin) {
      throw new SsrfBlockedError("URL refused: cross-origin redirect");
    }
    response.body?.cancel().catch(() => {
    });
    if (response.status === 303 || (response.status === 301 || response.status === 302) && method === "POST") {
      method = "GET";
      body = void 0;
    }
    if (next.origin !== parsed.origin) {
      headers = new Headers(headers);
      headers.delete("authorization");
      headers.delete("x-api-key");
      headers.delete("cookie");
    }
    currentUrl = next.toString();
  }
  throw new SsrfBlockedError("URL refused: too many redirects");
}, "fetchPublicUrl");

// worker/src/providerTest.ts
var parseProviderBaseUrl = /* @__PURE__ */ __name((raw) => parsePublicUrl((raw ?? "").trim().replace(/\/+$/, ""), {
  protocols: ["https:"],
  blockIpLiterals: true
}), "parseProviderBaseUrl");
var failure = /* @__PURE__ */ __name((mode, status, message) => ({
  ok: false,
  mode,
  status,
  message
}), "failure");
var networkFailureMessage = /* @__PURE__ */ __name((error) => {
  if (error instanceof SsrfBlockedError) {
    return "the provider URL was refused by the SSRF guard (private/reserved address or unsafe redirect)";
  }
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") {
    return "the provider did not answer in time from the server (timeout between Gemo Cloud and the upstream)";
  }
  return "the provider could not be reached from the server (network failure between Gemo Cloud and the upstream)";
}, "networkFailureMessage");
var fetchModels = /* @__PURE__ */ __name(async (base, apiKey, kind, options = {}) => {
  const baseStr = base.toString();
  const protocol = resolveProviderProtocol({ kind, baseUrl: baseStr });
  const { response } = await fetchPublicUrl(providerEndpoint(baseStr, protocol, "models"), {
    method: "GET",
    headers: providerAuthHeaders(protocol, apiKey, baseStr),
    protocols: ["https:"],
    blockIpLiterals: true,
    // The API key must never follow a redirect to another origin.
    rejectCrossOriginRedirects: true,
    lookupHost: options.lookupHost,
    // AbortSignal.timeout stays armed while the response body is read too.
    signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS)
  });
  return response;
}, "fetchModels");
var probeChatAuth = /* @__PURE__ */ __name(async (base, apiKey, kind, options = {}) => {
  const baseStr = base.toString();
  const protocol = resolveProviderProtocol({ kind, baseUrl: baseStr });
  const body = protocol === "gemini-native" ? {
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
    generationConfig: { maxOutputTokens: 1 }
  } : protocol === "openai-responses" ? {
    model: "__verify_probe__",
    input: [{ role: "user", content: "hi" }],
    max_output_tokens: 1,
    stream: false
  } : {
    // Anthropic Messages requires a real max_tokens; OpenAI-compatible takes the probe model id.
    model: protocol === "anthropic-messages" ? "claude-3-5-haiku-latest" : "__verify_probe__",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 1,
    stream: false
  };
  const { response } = await fetchPublicUrl(
    providerEndpoint(baseStr, protocol, "chat", {
      model: protocol === "gemini-native" ? "gemini-2.5-flash" : void 0,
      stream: false
    }),
    {
      method: "POST",
      headers: { ...providerAuthHeaders(protocol, apiKey, baseStr), "Content-Type": "application/json" },
      body: JSON.stringify(body),
      protocols: ["https:"],
      blockIpLiterals: true,
      rejectCrossOriginRedirects: true,
      lookupHost: options.lookupHost,
      signal: AbortSignal.timeout(PROVIDER_TEST_TIMEOUT_MS)
    }
  );
  return response;
}, "probeChatAuth");
var handleProviderTest = /* @__PURE__ */ __name(async (request, options = {}) => {
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload.base_url !== "string" || typeof payload.api_key !== "string") {
    return new Response(
      JSON.stringify({ ok: false, error: "base_url and api_key are required" }),
      { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  }
  const base = parseProviderBaseUrl(payload.base_url);
  if (!base) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "base_url must be a public https:// OpenAI-compatible endpoint (IP literals, localhost, .local/.internal and embedded credentials are refused)"
      }),
      { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  }
  const apiKey = payload.api_key.trim();
  if (!apiKey) {
    return new Response(
      JSON.stringify({ ok: false, error: "api_key is required" }),
      { status: 400, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );
  }
  const mode = payload.mode === "models" ? "models" : "verify";
  const respond = /* @__PURE__ */ __name((result) => new Response(JSON.stringify(result), {
    // The PROXY call succeeded; the upstream verdict rides in the body.
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  }), "respond");
  if (mode === "models") {
    try {
      const upstream = await fetchModels(base, apiKey, payload.kind, options);
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => null);
        return respond(failure("models", upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
      }
      const body = await upstream.json().catch(() => null);
      const models = parseModelListPayload(body);
      return respond({ ok: true, mode, status: upstream.status, models });
    } catch (error) {
      return respond(failure("models", 0, networkFailureMessage(error)));
    }
  }
  try {
    const upstream = await fetchModels(base, apiKey, payload.kind, options);
    if (upstream.ok) {
      return respond({ ok: true, mode, status: upstream.status });
    }
    if (upstream.status !== 404 && upstream.status !== 405) {
      const text = await upstream.text().catch(() => null);
      return respond(failure("verify", upstream.status, sanitizeUpstreamDetail(text) ?? `upstream ${upstream.status}`));
    }
    const probe = await probeChatAuth(base, apiKey, payload.kind, options);
    if (probe.status === 401 || probe.status === 403) {
      const text = await probe.text().catch(() => null);
      return respond(failure("verify", probe.status, sanitizeUpstreamDetail(text) ?? `upstream ${probe.status}`));
    }
    return respond({ ok: true, mode, status: probe.status });
  } catch (error) {
    return respond(failure("verify", 0, networkFailureMessage(error)));
  }
}, "handleProviderTest");

// worker/src/flags.ts
var parseJsonSafe = /* @__PURE__ */ __name((text) => {
  if (text === null || text === void 0 || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}, "parseJsonSafe");
var parseStringArray = /* @__PURE__ */ __name((text) => {
  const parsed = parseJsonSafe(text);
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
}, "parseStringArray");
var stableBucket = /* @__PURE__ */ __name((flagId, uid) => {
  const input = `${flagId}:${uid}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 1e4 / 100;
}, "stableBucket");
var evaluateFlag = /* @__PURE__ */ __name((row, ctx) => {
  const enabled = row.enabled === 1;
  if (!enabled) {
    return {
      id: row.id,
      value: parseJsonSafe(row.value_default),
      variant: false,
      reason: "kill_switch",
      rolloutPercent: row.rollout_percent,
      enabled: false
    };
  }
  const variantValue = row.value === null ? void 0 : parseJsonSafe(row.value);
  const targeted = parseStringArray(row.target_uids).includes(ctx.uid) || ctx.email !== null && parseStringArray(row.target_emails).some(
    (email) => email.toLowerCase() === ctx.email.toLowerCase()
  );
  if (targeted) {
    return {
      id: row.id,
      value: variantValue ?? parseJsonSafe(row.value_default),
      variant: variantValue !== void 0,
      reason: "targeted",
      rolloutPercent: row.rollout_percent,
      enabled: true
    };
  }
  const userType = (row.target_user_type ?? "").trim().toLowerCase();
  const countryList = parseStringArray(row.target_countries);
  const countryTargeted = countryList.length === 0 || ctx.country !== null && countryList.includes(ctx.country.toUpperCase());
  if (countryTargeted && userType === "" && row.rollout_percent >= 100) {
    return {
      id: row.id,
      value: variantValue ?? parseJsonSafe(row.value_default),
      variant: variantValue !== void 0,
      reason: "rollout",
      rolloutPercent: row.rollout_percent,
      enabled: true
    };
  }
  if (countryTargeted && row.rollout_percent > 0) {
    const bucket = stableBucket(row.id, ctx.uid);
    if (bucket < row.rollout_percent) {
      return {
        id: row.id,
        value: variantValue ?? parseJsonSafe(row.value_default),
        variant: variantValue !== void 0,
        reason: "rollout",
        rolloutPercent: row.rollout_percent,
        enabled: true
      };
    }
  }
  return {
    id: row.id,
    value: parseJsonSafe(row.value_default),
    variant: false,
    reason: "default",
    rolloutPercent: row.rollout_percent,
    enabled: true
  };
}, "evaluateFlag");
var evaluateAllFlags = /* @__PURE__ */ __name(async (db, ctx) => {
  await ensureFlagsTable(db);
  const { results } = await db.prepare("SELECT * FROM feature_flags").all();
  return (results ?? []).map((row) => evaluateFlag(row, ctx));
}, "evaluateAllFlags");
var getFlagRow = /* @__PURE__ */ __name(async (db, id) => {
  await ensureFlagsTable(db);
  return await db.prepare("SELECT * FROM feature_flags WHERE id = ?").bind(id).first();
}, "getFlagRow");
var jsonOrNull = /* @__PURE__ */ __name((list) => Array.isArray(list) ? JSON.stringify(list) : list === void 0 ? void 0 : null, "jsonOrNull");
var upsertFlag = /* @__PURE__ */ __name(async (db, input) => {
  await ensureFlagsTable(db);
  const existing = await getFlagRow(db, input.id);
  const next = {
    id: input.id,
    enabled: input.enabled === void 0 ? existing?.enabled ?? 0 : input.enabled ? 1 : 0,
    value_default: input.value_default ?? existing?.value_default ?? "null",
    rollout_percent: Math.max(0, Math.min(100, Math.floor(
      input.rollout_percent ?? existing?.rollout_percent ?? 0
    ))),
    value: input.value === void 0 ? existing?.value ?? null : input.value,
    target_uids: jsonOrNull(input.target_uids) ?? existing?.target_uids ?? null,
    target_emails: jsonOrNull(input.target_emails) ?? existing?.target_emails ?? null,
    target_countries: jsonOrNull(input.target_countries) ?? existing?.target_countries ?? null,
    target_user_type: input.target_user_type === void 0 ? existing?.target_user_type ?? null : input.target_user_type
  };
  await db.prepare(
    `INSERT INTO feature_flags
         (id, enabled, value_default, rollout_percent, value, target_uids, target_emails, target_countries, target_user_type, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         enabled = excluded.enabled,
         value_default = excluded.value_default,
         rollout_percent = excluded.rollout_percent,
         value = excluded.value,
         target_uids = excluded.target_uids,
         target_emails = excluded.target_emails,
         target_countries = excluded.target_countries,
         target_user_type = excluded.target_user_type,
         updated_at = excluded.updated_at`
  ).bind(
    next.id,
    next.enabled,
    next.value_default,
    next.rollout_percent,
    next.value,
    next.target_uids,
    next.target_emails,
    next.target_countries,
    next.target_user_type,
    Date.now()
  ).run();
  return next;
}, "upsertFlag");
var deleteFlag = /* @__PURE__ */ __name(async (db, id) => {
  await ensureFlagsTable(db);
  const result = await db.prepare("DELETE FROM feature_flags WHERE id = ?").bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}, "deleteFlag");
var listFlagRows = /* @__PURE__ */ __name(async (db) => {
  await ensureFlagsTable(db);
  const { results } = await db.prepare("SELECT * FROM feature_flags ORDER BY id").all();
  return results ?? [];
}, "listFlagRows");
var tableReady = /* @__PURE__ */ new WeakSet();
var ensureFlagsTable = /* @__PURE__ */ __name(async (db) => {
  if (tableReady.has(db)) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS feature_flags (
         id TEXT PRIMARY KEY,
         enabled INTEGER NOT NULL DEFAULT 0,
         value_default TEXT NOT NULL DEFAULT 'null',
         rollout_percent INTEGER NOT NULL DEFAULT 0,
         value TEXT,
         target_uids TEXT,
         target_emails TEXT,
         target_countries TEXT,
         target_user_type TEXT,
         updated_at INTEGER NOT NULL
       )`
  ).run();
  tableReady.add(db);
}, "ensureFlagsTable");

// worker/src/routes/adminFlags.ts
var adminTokenMatches = /* @__PURE__ */ __name((provided, expected) => {
  if (!expected || !provided) return false;
  if (provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}, "adminTokenMatches");
var handleAdminFlags = /* @__PURE__ */ __name(async (request, env, url) => {
  if (!adminTokenMatches(url.searchParams.get("token") ?? request.headers.get("x-admin-token"), env.ADMIN_TOKEN)) {
    return errorPayload("admin token required", "forbidden", 403);
  }
  await ensureFlagsTable(env.DB);
  if (request.method === "GET") {
    return json({ flags: await listFlagRows(env.DB) });
  }
  if (request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body?.id || typeof body.id !== "string") {
      return errorPayload("flag id is required", "bad_request", 400);
    }
    const row = await upsertFlag(env.DB, body);
    return json({ flag: row });
  }
  if (request.method === "DELETE") {
    const id = url.searchParams.get("id");
    if (!id) return errorPayload("id query param is required", "bad_request", 400);
    const removed = await deleteFlag(env.DB, id);
    return json({ removed });
  }
  return errorPayload("method not allowed", "bad_request", 405);
}, "handleAdminFlags");

// worker/src/routes/account.ts
var evaluateAllFlagsSafe = /* @__PURE__ */ __name(async (env, ctx) => {
  try {
    return await evaluateAllFlags(env.DB, ctx);
  } catch {
    return [];
  }
}, "evaluateAllFlagsSafe");
var handleMe = /* @__PURE__ */ __name(async (request, env) => {
  const user = await requireAuth(request, env);
  await touchUser(env.DB, user.uid, user.email, user.displayName);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  const daily = await getDailyLimit(env.DB, user.uid);
  return json({
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
    quota,
    daily,
    window,
    resetsInSeconds: secondsUntilUtcMidnight()
  });
}, "handleMe");
var handleQuota = /* @__PURE__ */ __name(async (request, env) => {
  const user = await requireAuth(request, env);
  const quota = await getQuota(env.DB, user.uid);
  const window = await getWindow(env.DB, user.uid);
  const daily = await getDailyLimit(env.DB, user.uid);
  return json({
    /** v3.0 — الحد اليومي المعروض بنمط Antigravity/AI Studio. */
    daily: {
      plan: daily.plan,
      planLabel: daily.planLabel,
      usedTokens: daily.usedTokens,
      limitTokens: daily.limitTokens,
      remainingTokens: daily.remainingTokens,
      percentRemaining: daily.percentRemaining,
      resetsInSeconds: daily.resetsInSeconds,
      resetAt: daily.resetAt,
      exhausted: daily.exhausted
    },
    /** Legacy counters (kept so old clients keep rendering). */
    quota,
    window,
    resetsInSeconds: secondsUntilUtcMidnight(),
    day: utcDayFor()
  });
}, "handleQuota");
var handleFlags = /* @__PURE__ */ __name(async (request, env) => {
  const user = await requireAuth(request, env);
  const evaluations = await evaluateAllFlagsSafe(env, {
    uid: user.uid,
    email: user.email,
    country: request.cf?.country ?? null
  });
  return json({ flags: evaluations });
}, "handleFlags");

// worker/src/routes/httpRequest.ts
var DEFAULT_TIMEOUT_MS = 1e4;
var MAX_TIMEOUT_MS = 15e3;
var MAX_REQUEST_BODY_CHARS = 1e5;
var MAX_RESPONSE_CHARS = 8e3;
var readCapped = /* @__PURE__ */ __name(async (response, cap) => {
  const reader = response.body?.getReader();
  if (!reader) {
    const raw = await response.text();
    return { text: raw.slice(0, cap), truncated: raw.length > cap };
  }
  const decoder = new TextDecoder();
  let text = "";
  let truncated = false;
  try {
    for (; ; ) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      text += decoder.decode(value, { stream: true });
      if (text.length > cap) {
        truncated = true;
        text = text.slice(0, cap);
        break;
      }
    }
  } finally {
    if (truncated) {
      await reader.cancel().catch(() => {
      });
    }
    reader.releaseLock();
  }
  return { text, truncated };
}, "readCapped");
var handleHttpRequestRoute = /* @__PURE__ */ __name(async (request, options = {}) => {
  const payload = await request.json().catch(() => null);
  if (!payload || typeof payload !== "object") {
    return errorPayload("Body must be JSON: {url, method?, body?, timeout_ms?}.", "bad_request", 400);
  }
  const target = typeof payload.url === "string" ? payload.url.trim() : "";
  if (!target) {
    return errorPayload('Missing "url" \u2014 pass an absolute public http(s) URL.', "bad_request", 400);
  }
  const method = (typeof payload.method === "string" ? payload.method : "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") {
    return errorPayload("Only GET and POST are supported.", "bad_request", 400);
  }
  const body = typeof payload.body === "string" ? payload.body : "";
  if (body.length > MAX_REQUEST_BODY_CHARS) {
    return errorPayload(
      `Request body is too large (limit ${MAX_REQUEST_BODY_CHARS / 1e3}KB).`,
      "resource_exhausted",
      413
    );
  }
  const requestedTimeout = typeof payload.timeout_ms === "number" && Number.isFinite(payload.timeout_ms) ? payload.timeout_ms : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.max(1e3, Math.min(MAX_TIMEOUT_MS, Math.round(requestedTimeout)));
  const parsed = parsePublicUrl(target, { protocols: ["http:", "https:"] });
  if (!parsed) {
    return errorPayload(
      "Only absolute public http(s) URLs are accepted (no localhost, private networks, credentials or non-http schemes).",
      "url_not_allowed",
      400
    );
  }
  const timed = timeoutSignal(request.signal, timeoutMs);
  try {
    const headers = { Accept: "application/json, text/*;q=0.8" };
    if (method === "POST" && body.trim()) {
      headers["Content-Type"] = "application/json";
    }
    const { response, url: finalUrl } = await fetchPublicUrl(parsed.toString(), {
      method,
      headers,
      body: method === "POST" && body.trim() ? body : void 0,
      protocols: ["http:", "https:"],
      lookupHost: options.lookupHost,
      signal: timed.signal
    });
    const contentType = response.headers.get("Content-Type") ?? "";
    const { text, truncated } = await readCapped(response, MAX_RESPONSE_CHARS);
    return json({
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      contentType,
      url: finalUrl,
      body: text,
      truncated
    });
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return errorPayload(`The URL was refused by the SSRF guard: ${error.message}`, "url_not_allowed", 400);
    }
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError" || timed.signal.aborted) {
      return errorPayload(`The request to ${parsed.hostname} timed out after ${timeoutMs}ms.`, "url_timeout", 504);
    }
    return errorPayload(`Could not reach ${parsed.hostname} from the server (network error).`, "url_not_accessible", 502);
  } finally {
    timed.cleanup();
  }
}, "handleHttpRequestRoute");

// worker/src/routes/search.ts
var UPSTREAM_TIMEOUT_MS = 9e3;
var MAX_QUERY_CHARS = 200;
var MAX_HITS = 12;
var MAX_PAGE_CHARS = 24e3;
var MAX_PAGE_BYTES = 2e6;
var DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var decodeEntities = /* @__PURE__ */ __name((text) => text.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&"), "decodeEntities");
var stripTags = /* @__PURE__ */ __name((html) => decodeEntities(
  html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim()
), "stripTags");
var hostOf = /* @__PURE__ */ __name((url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}, "hostOf");
var unwrapDdgHref = /* @__PURE__ */ __name((href) => {
  const absolute = /^https?:\/\//i.test(href);
  const protocolRelative = href.startsWith("//");
  let raw = href;
  if (protocolRelative) {
    raw = `https:${href}`;
  } else if (!absolute) {
    if (!href.startsWith("/")) {
      return "";
    }
    raw = `https://duckduckgo.com${href}`;
  }
  try {
    const parsed = new URL(raw);
    const uddg = parsed.searchParams.get("uddg");
    if (uddg) {
      return uddg;
    }
    return absolute || protocolRelative ? parsed.toString() : "";
  } catch {
    return "";
  }
}, "unwrapDdgHref");
var isHttpHit = /* @__PURE__ */ __name((url) => /^https?:\/\//i.test(url), "isHttpHit");
var parseDdgHtml = /* @__PURE__ */ __name((html) => {
  const links = [];
  const linkRe = /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRe.exec(html)) !== null && links.length < MAX_HITS) {
    const url = unwrapDdgHref(decodeEntities(match[1] ?? ""));
    const title = stripTags(match[2] ?? "");
    if (isHttpHit(url) && title.length > 1) {
      links.push({ url, title });
    }
  }
  const snippets = [];
  const snippetRe = /<(?:a|div|td|span)[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/gi;
  while ((match = snippetRe.exec(html)) !== null && snippets.length < MAX_HITS) {
    snippets.push(stripTags(match[1] ?? ""));
  }
  const seen = /* @__PURE__ */ new Set();
  const hits = [];
  links.forEach((link, index) => {
    if (seen.has(link.url)) {
      return;
    }
    seen.add(link.url);
    const snippet = snippets[index] && snippets[index].length > 2 ? snippets[index] : link.title;
    hits.push({
      title: link.title.slice(0, 200),
      url: link.url,
      snippet: snippet.slice(0, 480),
      siteName: hostOf(link.url)
    });
  });
  return hits;
}, "parseDdgHtml");
var parseDdgLite = /* @__PURE__ */ __name((html) => {
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  const anchorRe = /<a\b([\s\S]*?)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const attrs = match[1] ?? "";
    if (!/class\s*=\s*["'][^"']*result-link/i.test(attrs)) {
      continue;
    }
    const url = unwrapDdgHref(decodeEntities(attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? ""));
    const title = stripTags(match[2] ?? "");
    if (!isHttpHit(url) || title.length < 2 || seen.has(url)) {
      continue;
    }
    seen.add(url);
    hits.push({
      title: title.slice(0, 200),
      url,
      snippet: title,
      siteName: hostOf(url)
    });
  }
  if (hits.length > 0) {
    return hits;
  }
  const mdRe = /\[([^\]\n]{3,120})\]\((https?:\/\/[^)\s]+)\)/g;
  while ((match = mdRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const url = match[2];
    const title = stripTags(match[1]);
    if (!isHttpHit(url) || seen.has(url) || url.includes("duckduckgo.com")) {
      continue;
    }
    seen.add(url);
    hits.push({ title: title.slice(0, 200), url, snippet: title, siteName: hostOf(url) });
  }
  return hits;
}, "parseDdgLite");
var fetchUpstream = /* @__PURE__ */ __name(async (url, init, parent) => {
  const timed = timeoutSignal(parent, UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: timed.signal });
  } finally {
    timed.cleanup();
  }
}, "fetchUpstream");
var searchDuckDuckGoHtml = /* @__PURE__ */ __name(async (query, lang, parent) => {
  const response = await fetchUpstream(
    "https://html.duckduckgo.com/html/",
    {
      method: "POST",
      headers: {
        "User-Agent": DESKTOP_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept-Language": lang === "ar" ? "ar,en;q=0.8" : "en;q=0.9,ar;q=0.5"
      },
      body: new URLSearchParams({ q: query, kl: lang === "ar" ? "wt-wt" : "wt-wt" }).toString(),
      redirect: "follow"
    },
    parent
  );
  if (!response.ok) {
    return null;
  }
  return parseDdgHtml(await response.text());
}, "searchDuckDuckGoHtml");
var searchDuckDuckGoLite = /* @__PURE__ */ __name(async (query, lang, parent) => {
  const response = await fetchUpstream(
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
    {
      method: "GET",
      headers: {
        "User-Agent": DESKTOP_UA,
        "Accept-Language": lang === "ar" ? "ar,en;q=0.8" : "en;q=0.9"
      },
      redirect: "follow"
    },
    parent
  );
  if (!response.ok) {
    return null;
  }
  return parseDdgLite(await response.text());
}, "searchDuckDuckGoLite");
var parseMojeek = /* @__PURE__ */ __name((html) => {
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  const anchorRe = /<a\b([\s\S]*?)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const attrs = match[1] ?? "";
    if (!/class\s*=\s*"[^"]*\btitle\b/i.test(attrs)) {
      continue;
    }
    const url = attrs.match(/href\s*=\s*"([^"]+)"/i)?.[1] ?? "";
    const title = stripTags(match[2] ?? "");
    if (!isHttpHit(url) || title.length < 2 || seen.has(url)) {
      continue;
    }
    seen.add(url);
    hits.push({
      title: title.slice(0, 200),
      url,
      snippet: title,
      siteName: hostOf(url)
    });
  }
  return hits;
}, "parseMojeek");
var searchMojeek = /* @__PURE__ */ __name(async (query, lang, parent) => {
  const response = await fetchUpstream(
    `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`,
    {
      method: "GET",
      headers: {
        "User-Agent": DESKTOP_UA,
        "Accept-Language": lang === "ar" ? "ar,en;q=0.8" : "en;q=0.9",
        Accept: "text/html"
      },
      redirect: "follow"
    },
    parent
  );
  if (!response.ok) {
    return null;
  }
  return parseMojeek(await response.text());
}, "searchMojeek");
var decodeEntitiesSoft = /* @__PURE__ */ __name((text) => text.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&"), "decodeEntitiesSoft");
var searchWikipediaServer = /* @__PURE__ */ __name(async (query, lang, parent) => {
  const langs = lang === "ar" ? ["ar", "en"] : ["en"];
  const results = await Promise.all(
    langs.map(async (wikiLang) => {
      const url = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(query)}`;
      try {
        const response = await fetchUpstream(
          url,
          {
            method: "GET",
            headers: { "User-Agent": `${DESKTOP_UA} (GemoSearch/2.13)`, Accept: "application/json" },
            redirect: "follow"
          },
          parent
        );
        if (!response.ok) {
          return [];
        }
        const body = await response.json();
        return (body.query?.search ?? []).flatMap((item) => {
          if (!item.title) {
            return [];
          }
          return [
            {
              title: item.title,
              url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
              snippet: decodeEntitiesSoft((item.snippet ?? "").replace(/<[^>]*>/g, "")),
              siteName: `${wikiLang}.wikipedia.org`
            }
          ];
        });
      } catch {
        return [];
      }
    })
  );
  const hits = [];
  for (const pool of results) {
    hits.push(...pool);
  }
  return hits;
}, "searchWikipediaServer");
var handleWebSearchRoute = /* @__PURE__ */ __name(async (request) => {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, MAX_QUERY_CHARS);
  const lang = url.searchParams.get("lang") === "ar" ? "ar" : "en";
  if (!query) {
    return errorPayload('Missing "q" \u2014 pass a search query, e.g. /v1/web-search?q=latest+ai+news', "bad_request", 400);
  }
  const upstreams = [
    { name: "duckduckgo-html", run: /* @__PURE__ */ __name(() => searchDuckDuckGoHtml(query, lang, request.signal), "run") },
    { name: "duckduckgo-lite", run: /* @__PURE__ */ __name(() => searchDuckDuckGoLite(query, lang, request.signal), "run") },
    { name: "mojeek", run: /* @__PURE__ */ __name(() => searchMojeek(query, lang, request.signal), "run") },
    { name: "wikipedia", run: /* @__PURE__ */ __name(() => searchWikipediaServer(query, lang, request.signal), "run") }
  ];
  const settled = upstreams.map(
    (upstream) => upstream.run().then((hits) => ({ name: upstream.name, hits })).catch(() => ({ name: upstream.name, hits: null }))
  );
  const trace = [];
  for (const pending of settled) {
    const outcome = await pending;
    const ok = outcome.hits !== null && outcome.hits.length > 0;
    trace.push(`${outcome.name}:${ok ? "ok" : "empty"}`);
    if (ok) {
      return json({
        query,
        engine: outcome.name,
        count: outcome.hits.length,
        hits: outcome.hits.slice(0, MAX_HITS)
      });
    }
  }
  return json({ query, engine: "none", count: 0, hits: [], trace });
}, "handleWebSearchRoute");
var isPublicHttpUrl = /* @__PURE__ */ __name((candidate) => parsePublicUrl(candidate, { protocols: ["http:", "https:"] }) !== null, "isPublicHttpUrl");
var htmlToReadableText = /* @__PURE__ */ __name((html) => {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1] ?? "").slice(0, 200) : "";
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<svg[\s\S]*?<\/svg>/gi, " ").replace(/<(?:nav|footer|header|aside|form|iframe)[\s\S]*?<\/(?:nav|footer|header|aside|form|iframe)>/gi, " ").replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  const text = decodeEntities(body.replace(/<[^>]*>/g, "")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return { title, text: text.slice(0, MAX_PAGE_CHARS) };
}, "htmlToReadableText");
var handleWebOpenRoute = /* @__PURE__ */ __name(async (request, options = {}) => {
  const url = new URL(request.url);
  const target = (url.searchParams.get("url") ?? "").trim();
  if (!target) {
    return errorPayload('Missing "url" \u2014 pass a public http(s) page URL.', "bad_request", 400);
  }
  if (!isPublicHttpUrl(target)) {
    return errorPayload(
      "Only absolute public http(s) URLs are accepted (no localhost, private networks, credentials or non-http schemes).",
      "url_not_allowed",
      400
    );
  }
  let response;
  const timed = timeoutSignal(request.signal, UPSTREAM_TIMEOUT_MS);
  try {
    const result = await fetchPublicUrl(target, {
      method: "GET",
      headers: {
        "User-Agent": DESKTOP_UA,
        Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
        "Accept-Language": "ar;q=0.8,en;q=0.9"
      },
      protocols: ["http:", "https:"],
      lookupHost: options.lookupHost,
      signal: timed.signal
    });
    response = result.response;
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return errorPayload(
        `The URL was refused by the SSRF guard: ${error.message}`,
        "url_not_allowed",
        400
      );
    }
    return errorPayload(`Could not reach ${target} (network error or timeout).`, "url_not_accessible", 502);
  } finally {
    timed.cleanup();
  }
  if (!response.ok) {
    return errorPayload(`Upstream answered HTTP ${response.status} for ${target}.`, "url_not_accessible", 502);
  }
  const contentType = (response.headers.get("Content-Type") ?? "").toLowerCase();
  const declaredLength = Number(response.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PAGE_BYTES) {
    return errorPayload(
      `The page is too large (${Math.round(declaredLength / 1e3)}KB, limit ${MAX_PAGE_BYTES / 1e3}KB).`,
      "resource_exhausted",
      413
    );
  }
  const raw = (await response.text()).slice(0, MAX_PAGE_BYTES * 2);
  if (raw.length > MAX_PAGE_BYTES) {
    return errorPayload(
      `The page is too large (over ${MAX_PAGE_BYTES / 1e3}KB readable).`,
      "resource_exhausted",
      413
    );
  }
  if (contentType.includes("html")) {
    const { title, text } = htmlToReadableText(raw);
    if (text.length < 80) {
      return errorPayload("The page rendered no readable text.", "url_not_accessible", 502);
    }
    return json({ url: target, title: title || target, text, contentType: contentType || "text/html" });
  }
  if (contentType.includes("text/") || contentType.includes("json") || contentType === "") {
    const text = raw.slice(0, MAX_PAGE_CHARS);
    if (!text.trim()) {
      return errorPayload("The URL returned an empty body.", "url_not_accessible", 502);
    }
    return json({ url: target, title: target, text, contentType: contentType || "text/plain" });
  }
  return errorPayload(
    `Unsupported content type "${contentType}" \u2014 only HTML, text and JSON can be read.`,
    "bad_request",
    415
  );
}, "handleWebOpenRoute");

// worker/src/index.ts
var DB_BACKED_PATHS = /* @__PURE__ */ new Set([
  "/v1/chat/completions",
  "/v1/me",
  "/v1/quota",
  "/v1/flags",
  "/v1/browser-run",
  "/v1/admin/flags"
]);
var rateLimitedResponse = /* @__PURE__ */ __name((retryAfterSeconds) => json(
  {
    error: {
      message: "Too many requests on this public route. Wait a moment and retry.",
      type: "rate_limited",
      code: 429
    }
  },
  429,
  { "Retry-After": String(Math.max(1, retryAfterSeconds)) }
), "rateLimitedResponse");
var handleRequest = /* @__PURE__ */ __name(async (request, env, ctx) => {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!env.DB && DB_BACKED_PATHS.has(path)) {
    return errorPayload(
      "This deployment has no D1 database bound (DB), so quota, identity sync, flags and browser runs are unavailable. Bind a D1 database named DB and redeploy.",
      "storage_unavailable",
      503
    );
  }
  try {
    if (path === "/v1/firebase-config" && request.method === "GET") {
      const apiKey = env.FIREBASE_API_KEY ?? "";
      return json({
        apiKey,
        projectId: env.FIREBASE_PROJECT_ID,
        // v3.0 — وضع الضيف الكامل: عندما لا يكون مفتاح Firebase مُعدّاً
        // يعلن السيرفر ذلك صراحة، فتدخل الواجهة «الوضع المحلي» (بلا حائط
        // تسجيل دخول) ويتولى requireAuth تعريف الضيف من الـIP. بمجرد
        // تعيين المفتاح يعود تسجيل الدخول الحقيقي تلقائياً.
        localGuestMode: !apiKey.trim()
      });
    }
    if (path === "/v1/models" && request.method === "GET") {
      await requireAuth(request, env);
      return json(modelsResponse());
    }
    if (path === "/v1/chat/completions" && request.method === "POST") {
      return await handleChatCompletions(request, env, ctx);
    }
    if (path === "/v1/me" && request.method === "POST") {
      return await handleMe(request, env);
    }
    if (path === "/v1/quota" && request.method === "GET") {
      return await handleQuota(request, env);
    }
    if (path === "/v1/flags" && request.method === "GET") {
      return await handleFlags(request, env);
    }
    if (path === "/v1/web-search" && request.method === "GET") {
      const authHeader = request.headers.get("Authorization");
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, "web-search", user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleWebSearchRoute(request);
    }
    if (path === "/v1/web-open" && request.method === "GET") {
      const authHeader = request.headers.get("Authorization");
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, "web-open", user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleWebOpenRoute(request);
    }
    if (path === "/v1/provider-test" && request.method === "POST") {
      const authHeader = request.headers.get("Authorization");
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, "provider-test", user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleProviderTest(request);
    }
    if (path === "/v1/http-request" && request.method === "POST") {
      const authHeader = request.headers.get("Authorization");
      const user = authHeader ? await requireAuth(request, env) : null;
      const limit = await checkRateLimit(env, request, "http-request", user?.uid);
      if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);
      return await handleHttpRequestRoute(request);
    }
    if (path === "/v1/admin/flags") {
      return await handleAdminFlags(request, env, url);
    }
    if (path.startsWith("/v1/")) {
      return errorPayload("Unknown API route", "not_found", 404);
    }
  } catch (error) {
    if (error instanceof AuthError) return errorPayload(error.message, "auth_session", error.status);
    const message = error instanceof Error ? error.message : "Internal error";
    return errorPayload(message, "internal_error", 500);
  }
  return new Response("Not found", { status: 404 });
}, "handleRequest");
var resolveBuildVersion = /* @__PURE__ */ __name(async (request, env) => {
  if (env.ASSETS) {
    try {
      const versionUrl = new URL(request.url);
      versionUrl.pathname = "/version.json";
      versionUrl.search = "";
      const asset = await env.ASSETS.fetch(new Request(versionUrl.toString(), { method: "GET" }));
      if (asset.ok) {
        const data = await asset.json();
        if (typeof data.version === "string" && data.version.length > 0) {
          return data.version;
        }
      }
    } catch {
    }
  }
  return env.GEMO_VERSION ?? "dev";
}, "resolveBuildVersion");
var finalizeResponse = /* @__PURE__ */ __name((response, origin, requestId, startedAt, path, method) => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(apiSecurityHeaders())) headers.set(key, value);
  for (const [key, value] of Object.entries(corsHeaders(origin))) headers.set(key, value);
  headers.set(REQUEST_ID_HEADER, requestId);
  if (path.startsWith("/v1/")) {
    const streamNoTransform = (response.headers.get("Cache-Control") ?? "").includes("no-transform");
    headers.set("Cache-Control", streamNoTransform ? "no-store, no-transform" : "no-store");
    if ((response.headers.get("Content-Type") ?? "").includes("text/event-stream")) {
      headers.set("X-Accel-Buffering", "no");
    }
  }
  logRequest({
    requestId,
    route: path,
    method,
    status: response.status,
    ms: Date.now() - startedAt
  });
  return new Response(response.body, { status: response.status, headers });
}, "finalizeResponse");
var src_default = {
  async fetch(request, env, ctx) {
    const startedAt = Date.now();
    const requestId = requestIdFor(request);
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = resolveCorsOrigin(request, parseAllowedOrigins(env.ALLOWED_ORIGINS));
    if (request.method === "OPTIONS") {
      return preflightResponse(origin);
    }
    if (path === "/healthz" || path === "/version") {
      const body = path === "/healthz" ? { ok: true } : {
        name: WORKER_NAME,
        version: await resolveBuildVersion(request, env),
        runtime: "workers",
        environment: env.ENVIRONMENT ?? "production"
      };
      const response2 = json(body, 200, { "Cache-Control": "no-store" });
      return finalizeResponse(response2, origin, requestId, startedAt, path, request.method);
    }
    let response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Internal error";
      response = errorPayload(message, "internal_error", 500);
    }
    if (response.status === 404 && !path.startsWith("/v1/") && env.ASSETS) {
      if (path.startsWith("/static/")) {
        const asset2 = await env.ASSETS.fetch(request);
        const assetType2 = (asset2.headers.get("Content-Type") ?? "").toLowerCase();
        if (asset2.status !== 404 && !assetType2.includes("text/html")) {
          return asset2;
        }
        return new Response("Not found", {
          status: 404,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store"
          }
        });
      }
      const asset = await env.ASSETS.fetch(request);
      const assetType = (asset.headers.get("Content-Type") ?? "").toLowerCase();
      if (asset.status !== 404 && !assetType.includes("text/html")) return asset;
      const shellUrl = new URL(request.url);
      shellUrl.pathname = "/index.html";
      shellUrl.search = "";
      const shell = await env.ASSETS.fetch(new Request(shellUrl.toString(), request));
      if (shell.status === 404) return asset;
      const shellHeaders = new Headers(shell.headers);
      shellHeaders.set("Cache-Control", "no-cache");
      return new Response(shell.body, { status: shell.status, headers: shellHeaders });
    }
    if (response.status === 101) {
      return response;
    }
    return finalizeResponse(response, origin, requestId, startedAt, path, request.method);
  }
};

// ../../.npm/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../.npm/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-D5b2f5/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// ../../.npm/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-D5b2f5/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
