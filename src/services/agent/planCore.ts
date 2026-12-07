
/**
 * Plan Mode 纯函数层（无 store 依赖，chat/store 与 agent/plan 共用，避免循环导入）。
 * v9.7.0 升级：结构化规划（目标 + 每步建议工具）—— JSON 优先，编号清单兜底。
 */

/** 解析编号计划：支持「1. xxx / 1) xxx / - xxx / * xxx」，过滤空行与前后寒暄 */
export const parsePlanSteps = (text: string): string[] => {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const steps: string[] = []
  for (const line of lines) {
    const match = line.match(/^\d+[.)]\s+(.{3,200})$/)
    if (match) {
      const step = match[1].trim()
      if (!steps.includes(step)) {
        steps.push(step)
      }
      continue
    }
    // 纯列表项也接受（部分模型不编号）
    if (/^[-*•]\s+.{3,200}$/.test(line) && steps.length > 0) {
      const step = line.replace(/^[-*•]\s+/, '').trim()
      if (!steps.includes(step)) {
        steps.push(step)
      }
    }
  }
  return steps.slice(0, 10)
}

export type StructuredPlanStep = {
  title: string
  tools?: string[]
}

export type StructuredPlan = {
  goal: string
  steps: StructuredPlanStep[]
}

/** 已知工具白名单（过滤模型幻觉出的工具名 —— 展示层只出现真实存在的工具） */
const KNOWN_TOOLS = new Set<string>([
  'web_search', 'read_link', 'web_download', 'image_generate', 'python_run', 'write_file',
  'run_js', 'list_project_files', 'read_project_file', 'delegate_task', 'tool_search',
  'tool_describe', 'tool_list_available', 'edit_file', 'delete_file', 'move_file', 'copy_file',
  'create_directory', 'file_metadata', 'search_files', 'apply_patch', 'code_analysis',
  'run_tests', 'image_edit', 'image_analyze', 'image_upscale', 'image_variation', 'image_export',
  'gif_generate', 'gif_assemble', 'gif_extract_frames', 'gif_edit', 'gif_optimize',
  'gif_preview', 'gif_export', 'memory_save', 'memory_search', 'compact_context', 'api_request',
  // v9.7.3 补齐：v9.7.2 起新增的工具此前被误过滤（计划步骤的 preview_run 芯片不显示）
  'preview_run', 'semantic_search', 'skill_save', 'skill_list', 'agent_delegate',
])

/**
 * 解析结构化计划（v9.7.0）：{"goal": "...", "steps": [{"title": "...", "tools": [...]}]}。
 * 模型输出可能裹在 ```json 围栏里 —— 先剥围栏再解析；不合法返回 null（调用方回落编号清单）。
 */
export const parseStructuredPlan = (text: string): StructuredPlan | null => {
  const raw = (text ?? '').trim()
  if (!raw) {
    return null
  }
  // 剥 ```json 围栏 / 前后杂文字（取第一个 { 到最后一个 }）
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const record = parsed as Record<string, unknown>
  const stepsRaw = Array.isArray(record.steps) ? record.steps : []
  const steps: StructuredPlanStep[] = []
  for (const item of stepsRaw.slice(0, 10)) {
    if (typeof item === 'string') {
      const title = item.trim().slice(0, 200)
      if (title.length >= 3 && !steps.some((step) => step.title === title)) {
        steps.push({ title })
      }
      continue
    }
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const itemRecord = item as Record<string, unknown>
    const title =
      typeof itemRecord.title === 'string'
        ? itemRecord.title.trim().slice(0, 200)
        : typeof itemRecord.action === 'string'
          ? itemRecord.action.trim().slice(0, 200)
          : ''
    if (title.length < 3 || steps.some((step) => step.title === title)) {
      continue
    }
    const tools = Array.isArray(itemRecord.tools)
      ? itemRecord.tools
          .map((tool) => String(tool).trim())
          .filter((tool) => KNOWN_TOOLS.has(tool))
          .slice(0, 5)
      : []
    steps.push(tools.length > 0 ? { title, tools } : { title })
  }
  if (steps.length < 2) {
    return null
  }
  const goal = typeof record.goal === 'string' ? record.goal.trim().slice(0, 120) : ''
  return { goal, steps }
}

// ---------- v1.18.0：إعادة التخطيط الجزئي（Dynamic Replanning — الوكيل المستقل）----------

/**
 * مراجعة خطة عند فشل خطوة بعد استنفاد محاولاتها (MAX_STEP_RETRIES = 1 القائم):
 * الخطوات المنجزة والفاشلة تبقى في الأثر (شفافية كاملة)، والخطوات المتبقية
 * (بعد الفاشلة) تُستبدل بخطوات مراجعة جديدة — حد 5 عقد كما في taskGraph،
 * والدمج مع taskGraph.revise عند التوصيل (parseStructuredPlan يبقى مدخل الرسم).
 * تعديل إضافي خالص: التواقيع القائمة لا تُلمس.
 */
export const revisePlanSteps = (
  plan: StructuredPlan,
  failedStepIndex: number,
  newSteps: readonly string[]
): { ok: true; steps: StructuredPlanStep[]; dropped: StructuredPlanStep[] } | { ok: false; error: 'bad_index' | 'no_new_steps' } => {
  if (failedStepIndex < 0 || failedStepIndex >= plan.steps.length) {
    return { ok: false, error: 'bad_index' }
  }
  const clean = newSteps
    .map((s) => String(s).trim().slice(0, 200))
    .filter((s) => s.length >= 3)
    .slice(0, 5)
  if (clean.length === 0) {
    return { ok: false, error: 'no_new_steps' }
  }
  const dropped = plan.steps.slice(failedStepIndex + 1)
  const kept = plan.steps.slice(0, failedStepIndex + 1)
  const revised = clean
    .filter((title) => !kept.some((step) => step.title === title))
    .map((title) => ({ title }))
  return { ok: true, steps: [...kept, ...revised], dropped }
}
