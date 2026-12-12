import { create } from 'zustand'

export type EngineSettingsState = {
  autoRetryRateLimit: boolean
  rateLimitMaxRetries: number
  networkAutoRetry: boolean
  networkMaxRetries: number
  backoffMaxMs: number
  backoffBaseMs: number
  allowProviderFallback: boolean
  taskCheckpoints: boolean
  contextCompaction: boolean
  /** T2-#17 — Auto-compact: خلاصة حقيقية بالـنموذج للجولات المقصوصة عند الاقتراب من نافذة السياق */
  autoCompact: boolean
  dynamicStepBudget: boolean
  loopDeadlineMinutes: number
  progressBudgetExtension: boolean
  toolOutputBudget: number
  skillPromptBudget: number
  memoryEnabled: boolean
  /** جسر تصحيح الادعاءات: جولة إعادة صياغة صامتة قبل العرض عند رصد ادعاء غير منفّذ (الافتراضي مفعّل) */
  claimCorrection: boolean
  qualityGate: boolean
  maxAutoFixRounds: number
  skillEvolution: boolean
  traceDisplay: 'speech' | 'full'
  /** سياسة توجيه النماذج (modelRouter): 'quality' | 'balanced' | 'cheap' — وضع المراقبة يبقى القرار الفعلي */
  routingPolicy: 'quality' | 'balanced' | 'cheap'
  /** المهام الخلفية: طابور موظف مستقل (سقف تزامن 2 + جدار زمني مستقل) */
  backgroundTasks: boolean
  /** P0: فهرسة فهم المشروع (project_analyze/task_context/change_impact/verify_edit تعمل عند التشغيل) */
  projectIndexing: boolean
  /** P1/P2: تحليل الاعتماديات (سياق المهمة + أثر التغيير) */
  dependencyAnalysis: boolean
  /** P1: سقف توكنات حزمة سياق المهمة (2000-24000؛ الافتراضي 8000) */
  contextRetrievalLimit: number
  /** P4/P5: تحقق المتصفح الحقيقي بعد التحرير (browser_verify) */
  browserVerification: boolean
}

const KEY = 'gemocode:agent-engine'

const DEFAULTS: EngineSettingsState = {
  autoRetryRateLimit: true,
  rateLimitMaxRetries: 5,
  networkAutoRetry: true,
  networkMaxRetries: 3,
  backoffMaxMs: 60_000,
  backoffBaseMs: 1_200,
  allowProviderFallback: true,
  taskCheckpoints: true,
  contextCompaction: true,
  autoCompact: true,
  dynamicStepBudget: true,
  progressBudgetExtension: true,
  toolOutputBudget: 32_000,
  skillPromptBudget: 24_000,
  loopDeadlineMinutes: 30,
  memoryEnabled: true,
  claimCorrection: true,
  qualityGate: true,
  maxAutoFixRounds: 2,
  skillEvolution: true,
  traceDisplay: 'full',
  routingPolicy: 'quality',
  backgroundTasks: false,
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
    autoCompact: bool('autoCompact', DEFAULTS.autoCompact),
    dynamicStepBudget: bool('dynamicStepBudget', DEFAULTS.dynamicStepBudget),
    progressBudgetExtension: bool('progressBudgetExtension', DEFAULTS.progressBudgetExtension),
    toolOutputBudget:
      Number(saved.toolOutputBudget) === 0
        ? 0
        : Math.max(8_000, Math.min(131_072, Number(saved.toolOutputBudget ?? 32_000))),
    skillPromptBudget: Math.max(8_000, Math.min(65_536, Number(saved.skillPromptBudget ?? 24_000))),
    memoryEnabled: bool('memoryEnabled', DEFAULTS.memoryEnabled),
    claimCorrection: bool('claimCorrection', DEFAULTS.claimCorrection),
    qualityGate: bool('qualityGate', DEFAULTS.qualityGate),
    skillEvolution: bool('skillEvolution', DEFAULTS.skillEvolution),
    traceDisplay: saved.traceDisplay === 'speech' ? 'speech' : 'full',
    routingPolicy:
      saved.routingPolicy === 'balanced' || saved.routingPolicy === 'cheap' || saved.routingPolicy === 'quality'
        ? saved.routingPolicy
        : DEFAULTS.routingPolicy,
    backgroundTasks: bool('backgroundTasks', DEFAULTS.backgroundTasks),
    projectIndexing: bool('projectIndexing', DEFAULTS.projectIndexing),
    dependencyAnalysis: bool('dependencyAnalysis', DEFAULTS.dependencyAnalysis),
    browserVerification: bool('browserVerification', DEFAULTS.browserVerification),
    contextRetrievalLimit: Math.max(2_000, Math.min(24_000, Number(saved.contextRetrievalLimit ?? 8_000))),
    rateLimitMaxRetries: Math.max(1, Math.min(8, Number(saved.rateLimitMaxRetries ?? 5))),
    networkMaxRetries: Math.max(0, Math.min(6, Number(saved.networkMaxRetries ?? 3))),
    backoffMaxMs: Math.max(10_000, Math.min(300_000, Number(saved.backoffMaxMs ?? 60_000))),
    backoffBaseMs: Math.max(400, Math.min(10_000, Number(saved.backoffBaseMs ?? 1_200))),
    maxAutoFixRounds: Math.max(0, Math.min(10, Number(saved.maxAutoFixRounds ?? 2))),
    loopDeadlineMinutes: Math.max(5, Math.min(240, Number(saved.loopDeadlineMinutes ?? 30))),
  }
}

const write = (state: EngineSettingsState) => {
  try {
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
  }
}

export const useEngineSettings = create<EngineSettingsState>(() => read())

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

