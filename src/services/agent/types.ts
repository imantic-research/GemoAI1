import type { TranslationKey } from '../../i18n/index.js'

/**
 * Agent Runtime — 三层状态架构（Three-Layer State Architecture）
 *
 * Layer 1（Phase 运行阶段）：少量正交的主阶段，驱动 Bot 化身动画与整体节奏。
 * Layer 2（Reason 结束原因）：细分原因，只作为 (phase → 结束) 时的注解，不独立管理。
 * Layer 3（Presentation 呈现层）：phase/reason → 多语言文案（含阿拉伯语）+ 图标 + 色调。
 *
 * 不在 Runtime 里创建 100 个独立状态：主阶段 + 原因注解即可覆盖全部场景，
 * 事件管理保持简单（单个 zustand store，按会话跟踪）。
 */

// ---------- Layer 1: Phase ----------

export type AgentPhase =
  | 'idle' // 空闲
  | 'planning' // 规划中（Deep Research / Plan Mode 的计划阶段）
  | 'working' // 工具执行中（Agent 步骤）
  | 'streaming' // 文本流式输出
  | 'waiting' // 等待用户（工具审批 / 计划确认）
  | 'done' // 完成
  | 'blocked' // 出错 / 被阻断

export const AGENT_PHASES: readonly AgentPhase[] = [
  'idle',
  'planning',
  'working',
  'streaming',
  'waiting',
  'done',
  'blocked',
]

// ---------- Layer 2: Reason ----------

/** 结束 / 失败原因。completed 只在 phase === 'done' 时有意义。 */
export type AgentReason =
  | 'completed'
  // 用户主动
  | 'user_cancelled' // Cancelled أُلغي التنفيذ
  | 'interrupted' // Interrupted انقطع التنفيذ
  | 'aborted' // Aborted تم إيقاف التنفيذ
  // 环境 / 服务
  | 'timed_out' // Timed Out انتهت مهلة التنفيذ
  | 'provider_error' // Provider Error حدث خطأ في مزود النموذج
  | 'network_error' // Network Error حدث خطأ في الاتصال
  | 'context_limit' // Context Limit Reached تم بلوغ حد السياق
  | 'resource_exhausted' // Resource Exhausted نفاد الموارد
  | 'recovery_failed' // Recovery Failed فشلت الاستعادة
  // v1.18.2：存储不可用（OPFS 拿不到根句柄）—— 与「文件缺失」分开的诚实归因
  | 'unavailable' // Storage Unavailable التخزين غير متاح

export const AGENT_REASONS: readonly AgentReason[] = [
  'completed',
  'user_cancelled',
  'interrupted',
  'aborted',
  'timed_out',
  'provider_error',
  'network_error',
  'context_limit',
  'resource_exhausted',
  'recovery_failed',
  'unavailable',
]

// ---------- Layer 3: Presentation ----------

export type AgentTone = 'neutral' | 'progress' | 'success' | 'warning' | 'danger' | 'waiting'

export type AgentReasonPresentation = {
  /** 英文（状态名） */
  en: string
  /** 阿拉伯语（用户指定的显示文案） */
  ar: string
  /** 中文 */
  zh: string
  tone: AgentTone
  /** Animated Icon Library 中的图标名 */
  icon: StatusIconName
}

export type StatusIconName =
  | 'cancelled'
  | 'interrupted'
  | 'timeout'
  | 'provider'
  | 'network'
  | 'context'
  | 'resource'
  | 'aborted'
  | 'recovery'
  | 'check'

/** 结束原因 → 展示层（英文 / 阿拉伯语 / 中文 + 色调 + 动画图标） */
export const REASON_PRESENTATION: Record<AgentReason, AgentReasonPresentation> = {
  completed: { en: 'Completed', ar: 'اكتمل التنفيذ', zh: '已完成', tone: 'success', icon: 'check' },
  user_cancelled: {
    en: 'Cancelled',
    ar: 'أُلغي التنفيذ',
    zh: '已取消',
    tone: 'neutral',
    icon: 'cancelled',
  },
  interrupted: {
    en: 'Interrupted',
    ar: 'انقطع التنفيذ',
    zh: '执行中断',
    tone: 'warning',
    icon: 'interrupted',
  },
  aborted: { en: 'Aborted', ar: 'تم إيقاف التنفيذ', zh: '已中止', tone: 'warning', icon: 'aborted' },
  timed_out: {
    en: 'Timed Out',
    ar: 'انتهت مهلة التنفيذ',
    zh: '执行超时',
    tone: 'warning',
    icon: 'timeout',
  },
  provider_error: {
    en: 'Provider Error',
    ar: 'حدث خطأ في مزود النموذج',
    zh: '模型服务出错',
    tone: 'danger',
    icon: 'provider',
  },
  network_error: {
    en: 'Network Error',
    ar: 'حدث خطأ في الاتصال',
    zh: '网络连接出错',
    tone: 'danger',
    icon: 'network',
  },
  context_limit: {
    en: 'Context Limit Reached',
    ar: 'تم بلوغ حد السياق',
    zh: '已达到上下文上限',
    tone: 'danger',
    icon: 'context',
  },
  resource_exhausted: {
    en: 'Resource Exhausted',
    ar: 'نفاد الموارد',
    zh: '资源耗尽',
    tone: 'danger',
    icon: 'resource',
  },
  recovery_failed: {
    en: 'Recovery Failed',
    ar: 'فشلت الاستعادة',
    zh: '恢复失败',
    tone: 'danger',
    icon: 'recovery',
  },
  // v1.18.2：存储不可用（与文件缺失区分的诚实归因）
  unavailable: {
    en: 'Storage Unavailable',
    ar: 'التخزين غير متاح',
    zh: '存储不可用',
    tone: 'warning',
    icon: 'resource',
  },
}

/** 主阶段的展示（化身动画 + 摘要文字用 i18n key，由组件翻译） */
export type PhasePresentation = {
  /** 正在进行时的描述 i18n key */
  activeKey: TranslationKey
  tone: AgentTone
}

export const PHASE_PRESENTATION: Record<AgentPhase, PhasePresentation> = {
  idle: { activeKey: 'agentPhaseIdle', tone: 'neutral' },
  planning: { activeKey: 'agentPhasePlanning', tone: 'progress' },
  working: { activeKey: 'agentPhaseWorking', tone: 'progress' },
  streaming: { activeKey: 'agentPhaseStreaming', tone: 'progress' },
  waiting: { activeKey: 'agentPhaseWaiting', tone: 'waiting' },
  done: { activeKey: 'agentPhaseDone', tone: 'success' },
  blocked: { activeKey: 'agentPhaseBlocked', tone: 'danger' },
}

// ---------- Agent 步骤（写入回复 blocks，随会话持久化） ----------

/** 内置工具（浏览器内 Agent 工具，见 services/agent/tools.ts；delegate_task 由 subagent.ts 执行）。
 *  v9.6.3 新增三个元工具（tool_search / tool_describe / tool_list_available）：
 *  渐进式工具发现 —— 首轮只声明任务域核心工具，其余靠元工具检索后晋升（见 toolDiscovery.ts）。
 *  v9.7.0 Tools Expansion：新增 26 个真实工具（全部可真实执行，见 toolRegistry.ts）——
 *  文件系统 9（edit/delete/move/copy/mkdir/metadata/search/apply_patch/code_analysis）、
 *  代码执行 1（run_tests）、图像 5（edit/analyze/upscale/variation/export）、
 *  GIF 7（generate/assemble/extract_frames/edit/optimize/preview/export）、
 *  智能体上下文 3（memory_save/memory_search/compact_context）、网络 1（api_request）。 */
export type BuiltinToolName =
  | 'web_search'
  | 'read_link'
  | 'image_generate'
  | 'python_run'
  | 'write_file'
  | 'run_js'
  | 'list_project_files'
  | 'read_project_file'
  | 'web_download'
  | 'delegate_task'
  /** v9.7.1：delegate_task 的官方别名（同一执行路径；供模型/注册表检索双命名兼容） */
  | 'agent_delegate'
  | 'tool_search'
  | 'tool_describe'
  | 'tool_list_available'
  // ---------- v9.7.0 文件系统与代码 ----------
  | 'edit_file'
  | 'delete_file'
  | 'move_file'
  | 'copy_file'
  | 'create_directory'
  | 'file_metadata'
  // ---------- v1.16.0 压缩包检查（真实工作区条目的只读盘点） ----------
  | 'zip_inspect'
  | 'search_files'
  | 'apply_patch'
  | 'code_analysis'
  | 'run_tests'
  // ---------- v9.7.0 图像 ----------
  | 'image_edit'
  | 'image_analyze'
  | 'image_upscale'
  | 'image_variation'
  | 'image_export'
  // ---------- v9.7.0 GIF ----------
  | 'gif_generate'
  | 'gif_assemble'
  | 'gif_extract_frames'
  | 'gif_edit'
  | 'gif_optimize'
  | 'gif_preview'
  | 'gif_export'
  // ---------- v9.7.0 智能体上下文与网络 ----------
  | 'memory_save'
  | 'memory_search'
  | 'compact_context'
  | 'api_request'
  // ---------- v9.7.2 ----------
  /** Build→Run→Fix：沙盒运行交付的 Web 项目，回收 console 错误 + 页面统计 + 截图 */
  | 'preview_run'
  /** 项目文件语义检索（256 维哈希向量 + IDF + 余弦 —— 按意思找代码） */
  | 'semantic_search'
  // ---------- v9.7.3 自我进化 ----------
  /** 沉淀可复用做法为技能（相似即差分更新，绝不并排重复） */
  | 'skill_save'
  /** 列出已沉淀的技能库（名字 / 描述 / 版本 / 使用次数） */
  | 'skill_list'
  // ---------- v1.18.4 PHASE D：Remote Execution الحقيقي (Unified Execution Interface) ----------
  /** تنفيذ أمر Terminal حقيقي داخل Sandbox بعيد (يتطلب تهيئة Sandbox Provider) */
  | 'remote_terminal'
  /** تنفيذ Python حقيقي مع pip داخل Sandbox بعيد (Pyodide المحلي محفوظ) */
  | 'remote_python'
  /** تنفيذ Node.js حقيقي مع npm داخل Sandbox بعيد (run_js المحلي محفوظ) */
  | 'remote_node'
  /** عمليات Git حقيقية داخل Sandbox بعيد (status/diff/log/branch/add/commit/checkout) */
  | 'git_command'
  // ---------- v1.19.0 Project Intelligence & Real Dev Loop (P0-P6) ----------
  /** P0: فهم المشروع كوحدة — جذور/أطر/رسم اعتماديات/مكونات مشتركة (قراءة فقط) */
  | 'project_analyze'
  /** P1: حزمة سياق المهمة — وحدات/عقود/اختبارات ذات صلة بميزانية (قراءة فقط) */
  | 'task_context'
  /** P2: تحليل أثر التغيير قبل التطبيق — متأثرون/كسور محتملة/اختبارات (قراءة فقط) */
  | 'change_impact'
  /** P2/P5: تحقق بعد التحرير — إعادة تحليل حقيقية وواردات ومعتمدون (قراءة فقط) */
  | 'verify_edit'
  /** P4: تحقق متصفح حقيقي على ملفات المشروع — تفاعل/أخطاء/شبكة/لقطة */
  | 'browser_verify'
  /** P3/P5: بدء التطبيق الفعلي — خادم dev حقيقي عبر الباكند المحلي */
  | 'start_app'
  /** P6: قائمة العمليات الحقيقية الجارية (قراءة فقط) */
  | 'process_list'
  /** P6: إيقاف عملية حقيقية (تأثير جانبي — ليس قراءة فقط) */
  | 'process_kill'

/** 插件工具（Plugin Center 连接的服务，见 services/agent/pluginTools.ts） */
export type PluginToolName =
  | 'github_search'
  | 'github_read_file'
  /** v1.18.4.1 (GitHub root-cause repair): الكتابة المُوثّقة عبر نفس الاتصال —
   *  الكتابة كانت تمر عبر api_request بلا Authorization → GitHub 401 */
  | 'github_write_file'
  | 'gdrive_search'
  | 'gdrive_read_file'
  | 'gmail_search'
  | 'gmail_read'
  | 'notion_search'
  | 'onedrive_search'
  | 'onedrive_read'
  | 'slack_search'

export type AgentToolName = BuiltinToolName | PluginToolName

/** 单个工具调用步骤；status 由工具执行结果写入 */
export type AgentStepPart = {
  type: 'agent_step'
  id: string
  tool: AgentToolName
  /** 模型给的输入参数（原样保存） */
  input: Record<string, unknown>
  /** 展示用主文案（如查询词 / 文件名），由工具执行器填充 */
  label: string
  status: 'running' | 'done' | 'failed' | AgentReason
  /** v1.0.7 Rounds：引擎轮号（与所属 tool_execution 阶段同轮；时间线分组的真源） */
  round?: number
  /** 开始 / 结束时间（进行中骨架屏） */
  startedAt: number
  endedAt?: number
  /** 结果摘要（成功时的简短说明 + 数据，如来源数 / stdout） */
  result?: {
    summary: string
    detail?: string
    /** v1.14.0（用户命令：工作时间线里要有「全部代码」）：write_file / web_download
     *  交付文件的真实内容预览（截断到 4000 字符并如实标注 truncated）——
     *  完整内容仍在交付卡与 Files 面板，时间线里也看得见代码本身 */
    file?: { name: string; language: string; content: string; truncated: boolean }
  }
  /** v9.7.2 子智能体实时进度（delegate_task 运行中直播；随消息持久化） */
  subSteps?: { tool: string; label: string; status: 'running' | 'done' | 'failed' }[]
}

/** Deep Research 进度块（一个回复一个，持续更新） */
export type ResearchStepPart = {
  type: 'research_step'
  id: string
  phase: 'planning' | 'searching' | 'reading' | 'analyzing' | 'writing' | 'done' | 'failed'
  /** 子查询计划 */
  queries: string[]
  /** 已完成的查询数 / 已读页面数 */
  searched: number
  read: number
  /** 累计来源数 */
  sources: number
   startedAt: number
  endedAt?: number
  reason?: AgentReason
  /** v9.7.2 并行研究员（真实子智能体；每个研究员领一组子查询） */
  researchers?: { role: string; queries: string[]; status: 'running' | 'done' | 'failed'; steps: number }[]
  /** v9.7.2 交叉验证结果（模型比对多来源后的结论；analyzing 阶段产出） */
  verification?: {
    corroborated: string[]
    conflicts: { topic: string; detail: string }[]
    gaps: string[]
  }
  /** v9.7.2 来源地图（按被引次数排序的来源卡片数据） */
  sourceMap?: { title: string; url: string; site: string; citedBy: number }[]
}

/** 计划模式块：待确认或执行中的编号计划（v9.7.0 升级：每步可带建议工具 + 失败重试标记） */
export type PlanStepPart = {
  type: 'plan_step'
  id: string
  title: string
  items: {
    text: string
    status: 'pending' | 'active' | 'done' | 'failed'
    /** v9.7.0：该步建议使用的工具（模型规划时给出；展示 + 注入执行指令） */
    tools?: string[]
    /** v9.7.0：失败重试次数（重试后仍失败则定格 failed） */
    retries?: number
  }[]
  state: 'draft' | 'approved' | 'running' | 'done' | 'cancelled'
  startedAt: number
  endedAt?: number
}

/** 插件授权请求块：模型调用了未连接服务的工具时，如实在聊天里展示「连接 {App}」卡片，
 *  绝不假装成功（v9.0 Plugin Runtime）。 */
export type PluginAuthPart = {
  type: 'plugin_auth'
  id: string
  /** 连接服务标识（ConnectionApp） */
  app: string
  /** 触发的工具名 */
  tool: string
  createdAt: number
}

// ---------- Agent 执行阶段（v9.5.1 Execution Stages 06–13，真实引擎事件驱动） ----------

/** 执行阶段标识（v9.7.0 新增 planning / delegation / completion；01–05 属于既有阶段体系） */
export type AgentStageId =
  | 'planning' // 05 任务规划（Plan Mode / 引擎规划；真实规划事件时出现）
  | 'tool_selection' // 06 选择工具
  | 'permission_check' // 07 权限校验
  | 'tool_execution' // 08 执行工具
  | 'delegation' // 08D 子智能体委派（真实 delegate_task 时出现）
  | 'observation' // 09 读取结果
  | 'evaluation' // 10 评估结果
  | 'judgment' // 10J Judge 裁决（v9.7.5 Quality Gate 独立阶段 · Lucide Scale 天平）
  | 'error_recovery' // 11 错误恢复（仅在真实恢复时出现）
  | 'verification' // 12 最终验证（仅在真实验证时出现）
  | 'final_response' // 13 最终回答（Result）
  | 'completion' // 14 任务收尾（真实 done 落定时出现）

export const AGENT_STAGES: readonly AgentStageId[] = [
  'planning',
  'tool_selection',
  'permission_check',
  'tool_execution',
  'delegation',
  'observation',
  'evaluation',
  'judgment',
  'error_recovery',
  'verification',
  'final_response',
  'completion',
]

/** 阶段 → 展示编号（05–14，规划在最前；编号已不在 UI 显示，保留映射供规范核对） */
export const STAGE_NUMBER: Record<AgentStageId, number> = {
  planning: 5,
  tool_selection: 6,
  permission_check: 7,
  tool_execution: 8,
  delegation: 9,
  observation: 10,
  evaluation: 11,
  judgment: 12,
  error_recovery: 13,
  verification: 14,
  final_response: 15,
  completion: 16,
}

/** 单次执行阶段事件；由引擎在真实时机写入回复 blocks（顺序即时间线） */
export type AgentStagePart = {
  type: 'agent_stage'
  id: string
  stage: AgentStageId
  status: 'active' | 'done' | 'failed'
  /** v1.0.7 Rounds：引擎轮号（Round N 的唯一真源；旧数据无此字段 → UI 退回顺序推断） */
  round?: number
  /** 展示用细节（工具名 / 等待秒数 / 验证文件数…），由引擎按真实事件填充 */
  detail?: string
  startedAt: number
  endedAt?: number
}
