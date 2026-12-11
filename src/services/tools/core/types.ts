/**
 * Gemo Tools v2 — Core types.
 *
 * معمارية مستوحاة من النهج الموثق في MiniMax AI (chatcompletion_v2):
 *  - كل أداة تُعرَّف بـ name + description + parameters (JSON Schema) — نفس صيغة
 *    حقل `tools` الموثقة لدى MiniMax.
 *  - الاستدعاءات تعود من النموذج كـ tool_calls (id + name + arguments JSON string).
 *  - النتائج تعود إلى النموذج كرسائل role:"tool" مرتبطة بـ tool_call_id.
 *  - استدعاءات متعددة في نفس الدورة مدعومة (parallel invokes) وتُنفَّذ تزامنيًا
 *    عندما تكون الأداة آمنة للتزامن.
 */

import type { AgentReason } from '../types.js'
import type { ProviderContext } from '../../providers/types.js'
import type { WebHit } from '../../search/webSearch.js'

/** فئات الأدوات الموحدة في النظام الجديد */
export type GemoToolCategory =
  | 'web'
  | 'services'
  | 'image'
  | 'memory'
  | 'skills'
  | 'context'

/** تصنيف خطورة الأداة — يقرأه منفّذ التنفيذ وسياسة التأكيد */
export type GemoToolRisk =
  | 'readonly' // قراءة محلية/شبكية آمنة — تُنفَّذ مباشرة وبالتوازي
  | 'generate' // توليد محلي (صور) — يُنفَّذ مباشرة عند طلب المستخدم
  | 'external-read' // قراءة من خدمة متصلة خارجية
  | 'external-write' // كتابة خارجية (إرسال/إنشاء/تحديث) — تحتاج تأكيد المستخدم
  | 'external-sensitive' // حذف خارجي غير قابل للاسترجاع — تأكيد صارم دائمًا

/** مصدر اتصال الخدمات — كل أداة خدمات موحدة تحدد المصادر الداعمة لها فعليًا */
export type ServiceSource =
  | 'gmail'
  | 'gdrive'
  | 'github'
  | 'notion'
  | 'onedrive'
  | 'slack'

/** عقد نتيجة موحّد لكل الأدوات — يعود للنموذج داخل رسالة role:"tool" */
export type ToolExecuteResult = {
  ok: boolean
  summary: string
  output: string
  reason?: AgentReason
  fileBlock?: { name: string; language: string; content: string }
  imageBlocks?: { url: string; prompt?: string }[]
  authRequest?: { app: string; tool: string }
}

/** سياق التنفيذ الموحد الذي يمر لكل أداة */
export type ToolContext = {
  provider: ProviderContext
  signal: AbortSignal
  model?: string
  workspaceSessionId?: string
  projectFiles?: () => { name: string; content: string }[]
  compactTrail?: () => { compacted: boolean; summary: string }
  onToolEvent?: (event: {
    tool: string
    input: Record<string, unknown>
    hits?: WebHit[]
  }) => void
}

/**
 * التوفّر اللحظي للأدوات — لا تُعلن أداة غير متاحة فعليًا للنموذج
 * (مثل أدوات الخدمات عندما لا يوجد أي حساب متصل، أو توليد الصور
 * عندما لا يوجد موديل صور مهيأ).
 */
export type ToolAvailability = {
  /** موديل صور مُهيأ ومتوافق فعليًا (image_generate) */
  imageReady: boolean
  /** الحسابات المتصلة فعليًا الآن (أدوات الخدمات الموحدة) */
  connectedSources: ReadonlySet<ServiceSource>
}

/** تعريف أداة Gemo — المدخل الوحيد لسجل الأدوات المركزي */
export type GemoToolDefinition = {
  /** الاسم القانوني كما يُعلن للنموذج — snake_case قصير */
  name: string
  category: GemoToolCategory
  description: string
  /** JSON Schema للمعاملات — بصيغة MiniMax/OpenAI الموثقة */
  parameters: Record<string, unknown>
  /** دالة التنفيذ الفعلية — كل أداة مسجلة تملك تنفيذًا حقيقيًا */
  execute: (input: Record<string, unknown>, context: ToolContext) => Promise<ToolExecuteResult>
  risk: GemoToolRisk
  /** مهلة التنفيذ الصلبة (ms) */
  timeoutMs: number
  /** هل الأداة آمنة للتنفيذ المتوازي ضمن دفعة واحدة */
  parallelSafe: boolean
  /** إعادة محاولة آلية عند فشل شبكي عابر */
  retryOnTransient: boolean
  /** بوابة التوفّر — تُقيَّم عند الإعلان للنموذج وقبل التنفيذ */
  isAvailable?: (availability: ToolAvailability) => boolean
  /** مفتاح تفعيل/تعطيل المستخدم في الإعدادات (Integrations → Tools) */
  settingsKey?: string
  /** أقصى عدد استدعاءات لهذه الأداة داخل الدورة الواحدة (حدود استخدام) */
  maxCallsPerTurn: number
}
