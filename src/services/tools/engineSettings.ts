import { create } from 'zustand'

/**
 * Gemo Chat Runtime — إعدادات المحرك الحية (بديل agent-engine القديم).
 *
 * v3 (إزالة نظام الوكيل): كل إعداد هنا له مستهلك فعلي واحد على الأقل.
 * أُزيلت الإعدادات اليتيمة التالية بلا مستهلك: taskCheckpoints (نظام
 * الاستئناف القديم أُزيل كليًا)، progressBudgetExtension، backgroundTasks،
 * routingPolicy، qualityGate، projectIndexing، dependencyAnalysis،
 * contextRetrievalLimit، browserVerification.
 *
 * المفتاح القديم «gemocode:agent-engine» يُقرأ مرة واحدة للترحيل ثم يُحذف.
 */
export type EngineSettingsState = {
  autoRetryRateLimit: boolean
  rateLimitMaxRetries: number
  networkAutoRetry: boolean
  networkMaxRetries: number
  backoffMaxMs: number
  backoffBaseMs: number
  allowProviderFallback: boolean
  contextCompaction: boolean
  /** T2-#17 — Auto-compact: خلاصة حقيقية بالـنموذج للجولات المقصوصة عند الاقتراب من نافذة السياق */
  autoCompact: boolean
  dynamicStepBudget: boolean
  /** السقف الزمني للجولة الكاملة (بلا أدوات: رد واحد؛ بأدوات: كل جولات الأدوات) */
  loopDeadlineMinutes: number
  toolOutputBudget: number
  skillPromptBudget: number
  memoryEnabled: boolean
  /** جسر تصحيح الادعاءات: جولة إعادة صياغة صامتة قبل العرض عند رصد ادعاء غير منفّذ (الافتراضي مفعّل) */
  claimCorrection: boolean
  maxAutoFixRounds: number
  skillEvolution: boolean
  traceDisplay: 'speech' | 'full'
}

const KEY = 'gemocode:chat-runtime'
const LEGACY_KEY = 'gemocode:agent-engine'

const DEFAULTS: EngineSettingsState = {
  autoRetryRateLimit: true,
  rateLimitMaxRetries: 5,
  networkAutoRetry: true,
  networkMaxRetries: 3,
  backoffMaxMs: 60_000,
  backoffBaseMs: 1_200,
  allowProviderFallback: true,
  contextCompaction: true,
  autoCompact: true,
  dynamicStepBudget: true,
  toolOutputBudget: 32_000,
  skillPromptBudget: 24_000,
  loopDeadlineMinutes: 30,
  memoryEnabled: true,
  claimCorrection: true,
  maxAutoFixRounds: 2,
  skillEvolution: true,
  traceDisplay: 'full',
}

/** قراءة المفتاح الحالي، مع ترحيل المفتاح القديم مرة واحدة إن وُجد */
const readRaw = (): Partial<EngineSettingsState> & Record<string, unknown> => {
  if (typeof localStorage === 'undefined') {
    return {}
  }
  let saved: Partial<EngineSettingsState> & Record<string, unknown> = {}
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      saved = JSON.parse(raw) as Partial<EngineSettingsState> & Record<string, unknown>
    }
    if (Object.keys(saved).length === 0) {
      const legacyRaw = localStorage.getItem(LEGACY_KEY)
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as Partial<EngineSettingsState> & Record<string, unknown>
        // الإعدادات القديمة اليتيمة لا تُرحَّل — تُترك لقيمها الافتراضية الجديدة
        for (const key of Object.keys(DEFAULTS) as (keyof EngineSettingsState)[]) {
          if (legacy[key] !== undefined) {
            ;(saved as Record<string, unknown>)[key] = legacy[key]
          }
        }
        localStorage.setItem(KEY, JSON.stringify(saved))
      }
    }
  } catch {
    saved = {}
  }
  return saved
}

const read = (): EngineSettingsState => {
  const saved = readRaw()
  const bool = (key: keyof EngineSettingsState, fallback: boolean): boolean =>
    typeof saved[key] === 'boolean' ? (saved[key] as boolean) : fallback
  return {
    ...DEFAULTS,
    ...saved,
    autoRetryRateLimit: bool('autoRetryRateLimit', DEFAULTS.autoRetryRateLimit),
    networkAutoRetry: bool('networkAutoRetry', DEFAULTS.networkAutoRetry),
    allowProviderFallback: bool('allowProviderFallback', DEFAULTS.allowProviderFallback),
    contextCompaction: bool('contextCompaction', DEFAULTS.contextCompaction),
    autoCompact: bool('autoCompact', DEFAULTS.autoCompact),
    dynamicStepBudget: bool('dynamicStepBudget', DEFAULTS.dynamicStepBudget),
    memoryEnabled: bool('memoryEnabled', DEFAULTS.memoryEnabled),
    claimCorrection: bool('claimCorrection', DEFAULTS.claimCorrection),
    skillEvolution: bool('skillEvolution', DEFAULTS.skillEvolution),
    traceDisplay: saved.traceDisplay === 'speech' ? 'speech' : 'full',
    toolOutputBudget:
      Number(saved.toolOutputBudget) === 0
        ? 0
        : Math.max(8_000, Math.min(131_072, Number(saved.toolOutputBudget ?? 32_000))),
    skillPromptBudget: Math.max(8_000, Math.min(65_536, Number(saved.skillPromptBudget ?? 24_000))),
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
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
  }
}

export const useEngineSettings = create<EngineSettingsState>(() => read())

export const getEngineSettings = (): EngineSettingsState => useEngineSettings.getState()

export const setEngineSetting = <K extends keyof EngineSettingsState>(
  key: K,
  value: EngineSettingsState[K]
) => {
  useEngineSettings.setState({ [key]: value })
  write(useEngineSettings.getState())
}

export const resetEngineSettings = () => {
  useEngineSettings.setState(DEFAULTS)
  write(DEFAULTS)
}
