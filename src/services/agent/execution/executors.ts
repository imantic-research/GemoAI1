import { resolvePermission, type ToolPolicy } from '../../agent/permissions.js'

/**
 * Unified Execution Interface（v1.18.4 · PHASE D · Cloud Execution Foundation）:
 * طبقة واحدة للتنفيذ يشترك فيها المحرك الحالي (Agent Runtime الواحد) —
 * لا Agent Engine ثانٍ ولا Cloud Agent منفصل:
 *
 *                Gemo Chat / Agent
 *                       |
 *                Unified Agent Runtime (الموجود — stream.ts)
 *                       |
 *              Tool Registry / Policies (الموجود)
 *                       |
 *              Execution Interface (هذا الملف)
 *                       |
 *          ┌────────────┴────────────┐
 *      Local Executor            Remote Executor
 *      (Pyodide/JS Worker)       (HTTP Sandbox Adapter)
 *      (الموجود — محفوظ)         (جديد — يتطلب مزوّد Sandbox)
 *
 * المبادئ:
 * - المحلية المحفوظة (Pyodide / run_js / workspace FS) لا تُحذف ولا تُستبدل؛
 * - Remote Executor طبقة تنفيذ يستخدمها المحرك الموجود عبر نفس أداة النظام؛
 * - دون بيانات مزوّد Sandbox خارجية: القدرة معطّلة بأمان (isConfigured=false)
 *   وكل استدعاء يردّ خطأً صريحًا "not configured" — لا أدوات وهمية ولا Dummy؛
 * - كل عملية: typed، صلاحيات (Unified Permission System)، حدود وقت/حجم،
 *   معالجة خطأ واضحة، ودعم AbortSignal.
 */

// ---------- العقد الموحّد ----------

export type ExecutionKind = 'terminal' | 'python' | 'node' | 'git' | 'file'

export type ExecutionRequest = {
  kind: ExecutionKind
  /** الأمر/الكود/عملية git المطلوبة */
  command: string
  /** دليل العمل داخل الـ Sandbox (نسبي للجذر دائمًا — لا مسارات مطلقة) */
  workingDir?: string
  /** متغيرات بيئة مسموح بها صريحة (لا مفتاحات مزوّد/أسرار المشروع) */
  env?: Record<string, string>
  /** مهلة التنفيذ (ms) — حد صعب */
  timeoutMs?: number
  /** إشارة الإلغاء */
  signal?: AbortSignal
  /** مفتاح Idempotency للعمليات البعيدة (إعادة المحاولة الآمنة) */
  idempotencyKey?: string
}

export type ExecutionResult = {
  ok: boolean
  stdout: string
  stderr: string
  exitCode: number | null
  /** هل نُفّذ فعليًا (false = رفض صلاحيات/غير مهيأ) */
  executed: boolean
  durationMs: number
  executor: 'local' | 'remote'
  /** سبب الرفض إن لم يُنفّذ */
  refusal?: string
}

export type ExecutionEnvironment = {
  id: string
  kind: 'local' | 'remote'
  /** الأدوات المتاحة فعليًا في هذه البيئة */
  capabilities: ExecutionKind[]
  python?: { version: string | null; pip: boolean }
  node?: { version: string | null; packageManager: string | null }
  git?: { version: string | null }
}

// ---------- الواجهة (العقد الذي ينفذه كل Executor) ----------

export type Executor = {
  readonly kind: 'local' | 'remote'
  /** هل البيئة مهيأة فعلًا للتنفيذ */
  isConfigured(): boolean
  /** بيئة التنفيذ الفعلية (أدوات/نسخ — تشخيص حقيقي لا ادّعاء) */
  describe(): ExecutionEnvironment
  /** تنفيذ أمر/كود — العقد الكامل أعلاه */
  execute(request: ExecutionRequest): Promise<ExecutionResult>
  /** قراءة ملف داخل مساحة العمل */
  readFile(path: string, signal?: AbortSignal): Promise<{ ok: boolean; content: string; error?: string }>
  /** كتابة ملف داخل مساحة العمل */
  writeFile(path: string, content: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }>
  /** قائمة ملفات مساحة العمل */
  listFiles(prefix?: string, signal?: AbortSignal): Promise<{ ok: boolean; files: { path: string; size: number }[]; error?: string }>
  /** إلغاء كل عمليات هذه البيئة */
  cancelAll(reason: string): void
}

// ---------- حدود الأمان الموحّدة ----------

export const EXECUTION_LIMITS = {
  /** حد stdout+stderr مجتمعة (حرف) — الفائض يُقرّ بصراحة في المخرجات */
  outputChars: 60_000,
  /** حد المهلة الافتراضي (ms) */
  timeoutMs: 120_000,
  /** حد محتوى كتابة الملف (حرف) */
  writeChars: 2_000_000,
  /** حد عدد الملفات في listFiles */
  listFilesMax: 500,
} as const

/** أسماء بيئة ممنوعة من المرور التلقائي (أسرار المشروع/المزوّدين لا تصل للـ Sandbox) */
const FORBIDDEN_ENV_PATTERNS = [/^OPENAI_API_KEY$/i, /^API_KEY$/i, /^.*SECRET.*$/i, /^.*TOKEN$/i, /^GEMO_/i, /^ANTHROPIC/i, /^DEEPSEEK/i]

/** تصفية متغيرات البيئة: المسموح صريح غير حساس فقط */
export const sanitizeEnv = (env: Record<string, string> | undefined): Record<string, string> => {
  if (!env) return {}
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!FORBIDDEN_ENV_PATTERNS.some((re) => re.test(key))) {
      clean[key] = value
    }
  }
  return clean
}

/** اقتطاع المخرجات مع إقرار صريح (لا حذف صامت) */
export const capExecutionOutput = (stdout: string, stderr: string): { stdout: string; stderr: string; truncated: boolean } => {
  const total = stdout.length + stderr.length
  if (total <= EXECUTION_LIMITS.outputChars) {
    return { stdout, stderr, truncated: false }
  }
  const budget = EXECUTION_LIMITS.outputChars
  const stdoutPart = stdout.slice(0, Math.floor(budget * 0.6))
  const stderrPart = stderr.slice(0, Math.floor(budget * 0.4))
  return {
    stdout: `${stdoutPart}\n…[output truncated: combined ${total} chars → ${stdoutPart.length + stderrPart.length}]`,
    stderr: stderrPart,
    truncated: true,
  }
}

// ---------- قرار الصلاحية الموحّد (نفس Permission System الموجود) ----------

export type ExecutionPermission = 'allowed' | 'refused'

/**
 * صلاحية التنفيذ عبر النظام الموحّد الموجود (permissions.ts):
 * - Read Only يرفض كل عمليات التنفيذ/الملفات الكتابية (الأدوات القرائية وحدها تمر)؛
 * - Standard: سياسة الأداة التفصيلية تحكم؛
 * - Full: تحذير صريح قبل العملية الخطرة (لا إسقاط كل الحواجز).
 * القرار هنا مطبّق على الطبقة (Remote كذلك) — لا الـ UI فقط.
 */
export const checkExecutionPermission = (
  toolName: string,
  policy: ToolPolicy = { enabled: true, permission: 'ask' }
): { decision: ExecutionPermission; reason: string } => {
  // v1.49.0（«توحيد مسار صلاحيات» P2 — قبوح البوابة الثانية）：كانت تعامل
  // «approve» (= يحتاج موافقة بشرية) كأنه مسموح — إسقاط أضعف للقرار الواحد.
  // الآن: block → رفض، approve → رفض أيضاً (لا مسار تنفيذ يتخطى بوابة الموافقة
  // الرئيسية في stream.ts)، run → مسموح.
  const unified = resolvePermission(toolName, policy, 'builtin')
  if (unified.action === 'block') {
    return { decision: 'refused', reason: unified.reason }
  }
  if (unified.action === 'approve') {
    return {
      decision: 'refused',
      reason: `${unified.reason} — human approval is required; run it through the main engine approval gate, not here`,
    }
  }
  // أدوات التنفيذ كلها غير قرائية بطبيعتها (تنفيذ أوامر/كود) —
  // Read Only يمنعها من الأصل (READONLY_TOOLS لا تضم أي أداة تنفيذ).
  return { decision: 'allowed', reason: unified.reason }
}

// ---------- Local Executor (طبقة الإحاطة بالقدرات المحلية الموجودة) ----------

/**
 * المنفّذ المحلي: يغلّف القدرات الموجودة فعليًا في المتصفح (Pyodide / run_js /
 * workspace FS) بواجهة العقد الموحّد — بلا إعادة كتابة ولا حذف.
 * ما لا يوجد محليًا (terminal حقيقي/git/node) يُردّ بصدق: غير متاح محليًا.
 */
export const createLocalExecutor = (options?: {
  runPython?: (code: string, signal?: AbortSignal) => Promise<{ ok: boolean; output: string; error?: string }>
  runJs?: (code: string, signal?: AbortSignal) => Promise<{ ok: boolean; output: string; error?: string }>
}): Executor => {
  const runPython = options?.runPython
  const runJs = options?.runJs
  const activeRuns = new Set<{ cancel: (reason: string) => void }>()
  return {
    kind: 'local',
    isConfigured: () => true,
    describe: () => ({
      id: 'local-browser',
      kind: 'local',
      capabilities: [
        ...(runPython ? (['python'] as ExecutionKind[]) : []),
        ...(runJs ? (['node'] as ExecutionKind[]) : []),
        'file',
      ],
      python: runPython ? { version: 'Pyodide (browser WASM)', pip: false } : undefined,
      node: runJs ? { version: 'browser JS Worker (NOT Node.js)', packageManager: null } : undefined,
      git: undefined,
    }),
    execute: async (request) => {
      // v1.49.0：权限门只对真正的执行类（python/node）生效 —— terminal/git 在
      // 本地执行器里本来就会被「诚实拒绝」（无真实运行时），不该先被 run_js 的
      // 逐工具策略盖一层误导性的拒绝理由（category error：terminal ≠ run_js）。
      const permission =
        request.kind === 'python'
          ? checkExecutionPermission('python_run')
          : request.kind === 'node'
            ? checkExecutionPermission('run_js')
            : { decision: 'allowed' as const, reason: 'kind is honestly refused below (no local runtime)' }
      if (permission.decision === 'refused') {
        return {
          ok: false, stdout: '', stderr: permission.reason, exitCode: null,
          executed: false, durationMs: 0, executor: 'local', refusal: permission.reason,
        }
      }
      const startedAt = Date.now()
      if (request.kind === 'python' && runPython) {
        const result = await runPython(request.command, request.signal)
        return {
          ok: result.ok, stdout: result.output, stderr: result.error ?? '',
          exitCode: result.ok ? 0 : 1, executed: true,
          durationMs: Date.now() - startedAt, executor: 'local',
        }
      }
      if (request.kind === 'node' && runJs) {
        const result = await runJs(request.command, request.signal)
        return {
          ok: result.ok, stdout: result.output, stderr: result.error ?? '',
          exitCode: result.ok ? 0 : 1, executed: true,
          durationMs: Date.now() - startedAt, executor: 'local',
        }
      }
      return {
        ok: false, stdout: '', stderr: 'not available in the local browser executor (use the remote sandbox when configured)',
        exitCode: null, executed: false, durationMs: 0, executor: 'local',
        refusal: 'local executor has no real terminal/git/node runtime — honest refusal, no emulation',
      }
    },
    readFile: async () => ({ ok: false, content: '', error: 'local executor file IO is handled by the existing workspace tools' }),
    writeFile: async (_path, content) => {
      if (content.length > EXECUTION_LIMITS.writeChars) {
        return { ok: false, error: `content exceeds limit (${content.length} > ${EXECUTION_LIMITS.writeChars})` }
      }
      return { ok: false, error: 'local executor file IO is handled by the existing workspace tools' }
    },
    listFiles: async () => ({ ok: false, files: [], error: 'local executor listing is handled by the existing workspace tools' }),
    cancelAll: (reason) => {
      for (const run of activeRuns) run.cancel(reason)
      activeRuns.clear()
    },
  }
}

// ---------- Remote Sandbox Executor (HTTP Adapter) ----------

export type RemoteSandboxConfig = {
  /** عنوان API المزوّد (Server) — يُقرأ من إعدادات المستخدم، لا من الكود */
  baseUrl: string
  /** رمز مزوّد Sandbox (Bearer) — لا يخزّن في Frontend ثابتًا؛ يُحقن وقت التشغيل */
  apiKey: string
  /** هوية مساحة العمل المعزولة لدى المزوّد */
  workspaceId: string
}

/**
 * منفّذ Remote Sandbox عبر HTTP — Adapter حقيقي قابل للتبديل دون أي تعديل
 * على Agent Engine. الاتفاق RESTful مباشر لكل عمليات العقد.
 *
 * الحالة الافتراضية: غير مهيأ (لا baseUrl/apiKey/workspaceId) → كل استدعاء
 * يردّ "not configured" صريحًا — الميزة Disabled بأمان حتى يجهّزها المستخدم.
 */
export const createRemoteExecutor = (config: RemoteSandboxConfig | null): Executor => {
  const isConfigured = !!config && !!config.baseUrl && !!config.apiKey
  const notConfigured = (op: string) => ({
    ok: false, stdout: '', stderr:
      `remote sandbox is not configured — set the sandbox provider endpoint and credentials in settings to enable ${op}`,
    exitCode: null, executed: false, durationMs: 0, executor: 'remote' as const,
    refusal: 'remote sandbox not configured (disabled safely — no fake execution)',
  })
  const activeControllers = new Set<AbortController>()
  const request = async (path: string, body: unknown, signal?: AbortSignal) => {
    if (!isConfigured || !config) {
      throw new Error('remote sandbox not configured')
    }
    const controller = new AbortController()
    activeControllers.add(controller)
    const onOuterAbort = () => controller.abort(signal?.reason ?? 'aborted')
    signal?.addEventListener('abort', onOuterAbort, { once: true })
    try {
      const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
          ...(body && typeof (body as { idempotencyKey?: string }).idempotencyKey === 'string'
            ? { 'Idempotency-Key': (body as { idempotencyKey: string }).idempotencyKey }
            : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`sandbox API ${response.status}: ${text.slice(0, 300)}`)
      }
      return (await response.json()) as Record<string, unknown>
    } finally {
      signal?.removeEventListener('abort', onOuterAbort)
      activeControllers.delete(controller)
    }
  }
  return {
    kind: 'remote',
    isConfigured: () => isConfigured,
    describe: () => ({
      id: config ? `remote:${config.workspaceId}` : 'remote:unconfigured',
      kind: 'remote',
      capabilities: isConfigured ? ['terminal', 'python', 'node', 'git', 'file'] : [],
    }),
    execute: async (execRequest) => {
      if (!isConfigured) return notConfigured(execRequest.kind)
      const permission = checkExecutionPermission('remote_execute')
      if (permission.decision === 'refused') {
        return {
          ok: false, stdout: '', stderr: permission.reason, exitCode: null,
          executed: false, durationMs: 0, executor: 'remote', refusal: permission.reason,
        }
      }
      const startedAt = Date.now()
      try {
        const result = await request('/executions', {
          kind: execRequest.kind,
          command: execRequest.command,
          workingDir: execRequest.workingDir ?? '.',
          env: sanitizeEnv(execRequest.env),
          timeoutMs: execRequest.timeoutMs ?? EXECUTION_LIMITS.timeoutMs,
          ...(execRequest.idempotencyKey ? { idempotencyKey: execRequest.idempotencyKey } : {}),
        }, execRequest.signal)
        const capped = capExecutionOutput(String(result.stdout ?? ''), String(result.stderr ?? ''))
        return {
          ok: result.exitCode === 0,
          stdout: capped.stdout,
          stderr: capped.stderr,
          exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
          executed: true,
          durationMs: Date.now() - startedAt,
          executor: 'remote',
        }
      } catch (error) {
        return {
          ok: false, stdout: '', stderr: error instanceof Error ? error.message : String(error),
          exitCode: null, executed: false, durationMs: Date.now() - startedAt,
          executor: 'remote', refusal: 'sandbox API call failed',
        }
      }
    },
    readFile: async (path, signal) => {
      if (!isConfigured) return { ok: false, content: '', error: 'remote sandbox not configured' }
      try {
        const result = await request('/files/read', { workspaceId: config!.workspaceId, path }, signal)
        return { ok: true, content: String(result.content ?? '') }
      } catch (error) {
        return { ok: false, content: '', error: error instanceof Error ? error.message : String(error) }
      }
    },
    writeFile: async (path, content, signal) => {
      if (!isConfigured) return { ok: false, error: 'remote sandbox not configured' }
      if (content.length > EXECUTION_LIMITS.writeChars) {
        return { ok: false, error: `content exceeds limit (${content.length} > ${EXECUTION_LIMITS.writeChars})` }
      }
      try {
        await request('/files/write', { workspaceId: config!.workspaceId, path, content }, signal)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    listFiles: async (prefix, signal) => {
      if (!isConfigured) return { ok: false, files: [], error: 'remote sandbox not configured' }
      try {
        const result = await request('/files/list', { workspaceId: config!.workspaceId, prefix: prefix ?? '' }, signal)
        const files = Array.isArray(result.files)
          ? (result.files as { path: string; size: number }[]).slice(0, EXECUTION_LIMITS.listFilesMax)
          : []
        return { ok: true, files }
      } catch (error) {
        return { ok: false, files: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
    cancelAll: (reason) => {
      for (const controller of activeControllers) controller.abort(reason)
      activeControllers.clear()
    },
  }
}

// ---------- توجيه الاختيار (Local vs Remote) ----------

export type ExecutorChoice = {
  executor: Executor
  reason: string
}

/**
 * اختيار المنفّذ وفق: نوع المهمة / توفر البيئة / إعداد المستخدم / الصلاحيات.
 * القاعدة الأساسية: المحلي هو الافتراضي؛ Remote فقط عندما المهمة تتجاوز
 * قدرات المحلية (terminal/git/حزم pip/npm) وهو مهيأ فعلًا.
 */
export const chooseExecutor = (
  local: Executor,
  remote: Executor,
  request: ExecutionRequest,
): ExecutorChoice => {
  const localCaps = local.describe().capabilities
  if (localCaps.includes(request.kind)) {
    return { executor: local, reason: 'local executor supports this capability (in-browser)' }
  }
  if (remote.isConfigured()) {
    return { executor: remote, reason: 'capability not available locally — routed to the configured remote sandbox' }
  }
  return { executor: local, reason: 'not available locally and no remote sandbox configured — honest local refusal' }
}
