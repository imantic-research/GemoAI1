import { create } from 'zustand'

/**
 * Agent Engine 设置（v9.7.1 重构）：恢复 / 预算 / 检查点的用户策略。
 * 与视觉设置分离存放（localStorage 'gemocode:agent-engine'）——
 * 这些是引擎行为的真实开关，UI（Settings → Agent Engine）只做展示与写入。
 *
 * v9.7.1：权限部分（原 agentMode 执行模式 + permissionLevel 权限级别）
 * 已合并为单一「统一权限系统」—— 见 permissions.ts（唯一决策点）。
 * 本文件保留引擎其余策略，并向下兼容再导出权限 API。
 */

export type EngineSettingsState = {
  /** 429 / 服务繁忙时自动等待重试（关闭则立即报错） */
  autoRetryRateLimit: boolean
  /** 限流重试的最大次数 */
  rateLimitMaxRetries: number
  /** v9.7.5 断网重连：Network Error / 流中断时自动重连重发（指数退避 + 在线感知） */
  networkAutoRetry: boolean
  /** v9.7.5：断网自动重连的最大次数（0-6） */
  networkMaxRetries: number
  /** 单次退避等待上限（毫秒） */
  backoffMaxMs: number
  /** 退避基数（毫秒），实际等待 = base * 2^n ± 抖动 */
  backoffBaseMs: number
  /** 限流时允许自动切换到备用 provider（默认关闭 —— 绝不静默切换） */
  allowProviderFallback: boolean
  /** 任务检查点：停止 / 出错时保存现场，可从最近检查点恢复 */
  taskCheckpoints: boolean
  /** 长任务上下文压缩（接近窗口上限时摘要收敛工具轨迹） */
  contextCompaction: boolean
  /** 动态步数预算（按任务复杂度 16–128；关闭则固定 32） */
  dynamicStepBudget: boolean
  /** v1.0.7：长任务墙钟上限（分钟，5–240；默认 30 —— 不再人为限死长任务） */
  loopDeadlineMinutes: number
  // ---------- v1.25.0 استقلالية حقيقية: ميزانية ديناميكية بلا سقف خطوات ثابت ----------
  /** v1.25.0: امتداد الميزانية عند التقدم الحقيقي (عصور امتداد بلا حد؛ جدار الزمن هو الحد الموردي الوحيد) */
  progressBudgetExtension: boolean
  /** v1.25.0: سقف مخرجات الأدوات بالحروف (8000–131072؛ 0 = تعطيل القص — الضغط التكيفي هو الحارس) */
  toolOutputBudget: number
  /** v1.25.0: ميزانية برومبت المهارات بالحروف (8000–65536؛ كانت 8000 ثابتة) */
  skillPromptBudget: number
  /** 记忆系统总开关（提取 + 检索个性化；不改变模型权重） */
  memoryEnabled: boolean
  /** v9.7.3 Quality Gate：最终回答前的 Judge 独立评审（fail → 自动整改后重审） */
  qualityGate: boolean
  /** v9.7.3：Judge 自动整改的最大轮数（0 = 只评审不整改；上限 10，无硬性人为限制） */
  maxAutoFixRounds: number
  /** v9.7.3 Skill Evolution：任务后自动沉淀可复用做法（skill_save 工具 + 注入） */
  skillEvolution: boolean
  /** v1.16.0 时间线显示模式（用户规格的两个模式）：
   *  - 'full'   الشغل الكامل：完整工作轨迹（每一步 / 工具 / 日志）；
   *  - 'speech' كلام فقط：只显示自然语言摘要（2-4 行，来自真实步骤数据，绝不编造），
   *    工具明细行折叠隐藏（完成元信息 Done · N steps · M tools 保留）。 */
  traceDisplay: 'speech' | 'full'
  // ---------- v1.18.0 الذكاء الفائق: أربعة إعدادات جديدة (إضافية — الـ16 القائمة لا تُلمس) ----------
  /** سياسة توجيه النماذج (modelRouter): 'quality' | 'balanced' | 'cheap' — وضع المراقبة يبقى القرار الفعلي */
  routingPolicy: 'quality' | 'balanced' | 'cheap'
  /** أدوات الشات التكيفية: النية الواثقة (≥0.6) تفتح نواة الأدوات الخفيفة (الغياب يبقى الافتراضي كما في v1.17) */
  adaptiveChatTools: boolean
  // v1.24.0：autonomyLevel 字段已删 —— 从创建起零消费者（引擎契约由
  // stream.ts 的 AGENT EXECUTION CONTRACT 按 isAgentSession 决定，从不读它），
  // 设置面板也未暴露。死设置按 PHASE 12/13 规则移除；旧存档里残留的键无害
  // （Partial 读取 + 显式护栏只认列出的字段）。
  /** المهام الخلفية: طابور موظف مستقل (سقف تزامن 2 + جدار زمني مستقل) */
  backgroundTasks: boolean
  // ---------- v1.19.0 (P7): إعدادات حقيقية مُستهلكة — لا ديكورية ----------
  /** P0: فهرسة فهم المشروع (project_analyze/task_context/change_impact/verify_edit تعمل عند التشغيل) */
  projectIndexing: boolean
  /** P1/P2: تحليل الاعتماديات (سياق المهمة + أثر التغيير) */
  dependencyAnalysis: boolean
  /** P1: سقف توكنات حزمة سياق المهمة (2000-24000؛ الافتراضي 8000) */
  contextRetrievalLimit: number
  /** P4/P5: تحقق المتصفح الحقيقي بعد التحرير (browser_verify) */
  browserVerification: boolean
  // v1.1.0：stale 镜像 permissionMode 已删 —— 权限唯一真源是 permissions.ts 的
  // usePermissionMode（本字段从创建起就没有写入方同步、没有读取方，纯误导）。
}

const KEY = 'gemocode:agent-engine'

const DEFAULTS: EngineSettingsState = {
  autoRetryRateLimit: true,
  rateLimitMaxRetries: 3,
  networkAutoRetry: true,
  networkMaxRetries: 3,
  backoffMaxMs: 60_000,
  backoffBaseMs: 1_200,
  // v1.44.0（用户命令 «كله علي اعلي إعداد كلهم مفعلين مخفيه»）：默认全启用 ——
  //  引擎 UI 已从设置移除，所有能力以最高可用配置静默常开。
  allowProviderFallback: true,
  taskCheckpoints: true,
  contextCompaction: true,
  dynamicStepBudget: true,
  // v1.25.0: الاستقلالية — امتداد الميزانية عند التقدم مفعّل، مخرجات الأدوات
  // بميزانية سخية (كانت 16000)، والمهارات بميزانية موسعة (كانت 8000 ثابتة)
  progressBudgetExtension: true,
  toolOutputBudget: 32_000,
  skillPromptBudget: 24_000,
  loopDeadlineMinutes: 30,
  memoryEnabled: true,
  qualityGate: true,
  maxAutoFixRounds: 2,
  skillEvolution: true,
  traceDisplay: 'full',
  // v1.18.0: الافتراضات المحافظة — مراقبة التوجيه بلا تبديل، الشات كما v1.17،
  // الاستقلالية بقيادة المالك، المهام الخلفية معطلة حتى جاهزية mركز المهام
  routingPolicy: 'quality',
  // v1.18.0（用户命令）：默认开 —— 普通聊天静默用工具（ChatGPT/Claude 风格），
  // 活动行直播过程，模型契约禁止播报机制
  adaptiveChatTools: true,
  backgroundTasks: false,
  // v1.19.0 (P7): الافتراضات — الفهم والتحقق مفعّلان (القدرة الجوهرية)،
  // والحدود محافظة
  projectIndexing: true,
  dependencyAnalysis: true,
  contextRetrievalLimit: 8_000,
  browserVerification: true,
}

const read = (): EngineSettingsState => {
  let saved: Partial<EngineSettingsState> & Record<string, unknown> = {}
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      saved = JSON.parse(raw) as Partial<EngineSettingsState> & Record<string, unknown>
    }
  } catch {
    saved = {}
  }
  // v9.7.1：权限统一迁移（agentMode + permissionLevel → permissionMode）。
  // v1.1.0：布尔字段逐个类型护栏（旧 `...saved` 直接展开 —— 损坏的 "false" 字符串
  // / 0 会静默带病存活，开关语义随机翻转）；数值范围护栏不变。
  const bool = (key: keyof EngineSettingsState, fallback: boolean): boolean =>
    typeof saved[key] === 'boolean' ? (saved[key] as boolean) : fallback
  return {
    ...DEFAULTS,
    ...saved,
    autoRetryRateLimit: bool('autoRetryRateLimit', DEFAULTS.autoRetryRateLimit),
    networkAutoRetry: bool('networkAutoRetry', DEFAULTS.networkAutoRetry),
    allowProviderFallback: bool('allowProviderFallback', DEFAULTS.allowProviderFallback),
    taskCheckpoints: bool('taskCheckpoints', DEFAULTS.taskCheckpoints),
    contextCompaction: bool('contextCompaction', DEFAULTS.contextCompaction),
    dynamicStepBudget: bool('dynamicStepBudget', DEFAULTS.dynamicStepBudget),
    // ---------- v1.25.0: حرّاس الاستقلالية ----------
    progressBudgetExtension: bool('progressBudgetExtension', DEFAULTS.progressBudgetExtension),
    // 0 = تعطيل القص كليًا (الضغط التكيفي هو الحارس)؛ غير ذلك 8000–131072
    toolOutputBudget:
      Number(saved.toolOutputBudget) === 0
        ? 0
        : Math.max(8_000, Math.min(131_072, Number(saved.toolOutputBudget ?? 32_000))),
    skillPromptBudget: Math.max(8_000, Math.min(65_536, Number(saved.skillPromptBudget ?? 24_000))),
    memoryEnabled: bool('memoryEnabled', DEFAULTS.memoryEnabled),
    qualityGate: bool('qualityGate', DEFAULTS.qualityGate),
    skillEvolution: bool('skillEvolution', DEFAULTS.skillEvolution),
    // v1.16.0：显示模式护栏（旧值 / 损坏值回落 'full' 完整模式）
    traceDisplay: saved.traceDisplay === 'speech' ? 'speech' : 'full',
    // ---------- v1.18.0：新设置护栏（损坏值一律回落保守默认） ----------
    routingPolicy:
      saved.routingPolicy === 'balanced' || saved.routingPolicy === 'cheap' || saved.routingPolicy === 'quality'
        ? saved.routingPolicy
        : DEFAULTS.routingPolicy,
    adaptiveChatTools: bool('adaptiveChatTools', DEFAULTS.adaptiveChatTools),
    backgroundTasks: bool('backgroundTasks', DEFAULTS.backgroundTasks),
    // ---------- v1.19.0 (P7): حرّاس الإعدادات الجديدة ----------
    projectIndexing: bool('projectIndexing', DEFAULTS.projectIndexing),
    dependencyAnalysis: bool('dependencyAnalysis', DEFAULTS.dependencyAnalysis),
    browserVerification: bool('browserVerification', DEFAULTS.browserVerification),
    contextRetrievalLimit: Math.max(2_000, Math.min(24_000, Number(saved.contextRetrievalLimit ?? 8_000))),
    // 数值范围护栏：v9.6.1 限流重试不再设上限（动态策略由退避窗口控制），下限 1
    rateLimitMaxRetries: Math.max(1, Number(saved.rateLimitMaxRetries ?? 3)),
    // v9.7.5：断网重连 0-6（0 = 关闭自动重连；默认 3）
    networkMaxRetries: Math.max(0, Math.min(6, Number(saved.networkMaxRetries ?? 3))),
    backoffMaxMs: Math.max(10_000, Math.min(300_000, Number(saved.backoffMaxMs ?? 60_000))),
    backoffBaseMs: Math.max(400, Math.min(10_000, Number(saved.backoffBaseMs ?? 1_200))),
    // v9.7.3：Judge 整改轮数 0-10（0 = 只评审；默认 2）
    maxAutoFixRounds: Math.max(0, Math.min(10, Number(saved.maxAutoFixRounds ?? 2))),
    // v1.0.7：墙钟上限 5-240 分钟（默认 30）
    loopDeadlineMinutes: Math.max(5, Math.min(240, Number(saved.loopDeadlineMinutes ?? 30))),
  }
}

const write = (state: EngineSettingsState) => {
  try {
    // v1.1.0 修复：同键共存字段的保留性写入 —— permissions.ts 的 permissionMode
    // 与本模块共用 'gemocode:agent-engine' 这一把钥匙（它写时做 merge，读时做迁移）。
    // 旧 write 直接整串覆盖：用户先设权限模式（readonly / ask_all），再改任何引擎
    // 设置（重试 / 压缩 / 记忆…）就会把 permissionMode 从盘上抹掉，重载后静默回到
    // 默认 standard（比用户选择更宽的权限）。现在读-改-写：引擎字段全量覆盖、
    // 外来字段（permissionMode）原样保留 —— 与 setPermissionMode 同一口径。
    let existing: Record<string, unknown> = {}
    try {
      const raw = localStorage.getItem(KEY)
      if (raw) {
        existing = JSON.parse(raw) as Record<string, unknown>
      }
    } catch {
      existing = {}
    }
    localStorage.setItem(KEY, JSON.stringify({ ...existing, ...state }))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

export const useEngineSettings = create<EngineSettingsState>(() => read())

/** v1.19.0: قارئ واحد للمستهلكين غير التفاعليين (أدوات/محوّلات) — نفس الحالة */
export const getEngineSettings = (): EngineSettingsState => useEngineSettings.getState()

export const setEngineSetting = <K extends keyof EngineSettingsState>(
  key: K,
  value: EngineSettingsState[K]
) => {
  const next = { ...useEngineSettings.getState(), [key]: value }
  useEngineSettings.setState({ [key]: value })
  write(next)
}

export const resetEngineSettings = () => {
  useEngineSettings.setState(DEFAULTS)
  write(DEFAULTS)
}

// ---------- v9.7.1 权限统一：兼容再导出（旧导入处不改也能编译） ----------

export {
  READONLY_TOOLS,
  PERMISSION_MODES,
  usePermissionMode,
  setPermissionMode,
  getPermissionMode,
  resolvePermission,
  migratePermissionMode,
} from './permissions.js'
export type { PermissionMode, PermissionDecision, ToolPolicy } from './permissions.js'
