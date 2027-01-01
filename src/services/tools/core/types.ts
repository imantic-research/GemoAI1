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

import type { ToolRunReason } from '../types.js'
import type { ProviderContext } from '../../providers/types.js'
import type { WebHit } from '../../search/webSearch.js'

/** فئات الأدوات الموحدة في النظام الجديد */
export type GemoToolCategory =
  | 'web'
  | 'image'
  | 'memory'
  | 'skills'
  | 'context'

/** تصنيف خطورة الأداة — معلومة وصفية عن أثر الأداة، لا توقف أي تنفيذ */
export type GemoToolRisk =
  | 'readonly' // قراءة محلية/شبكية آمنة — تُنفَّذ مباشرة وبالتوازي
  | 'generate' // توليد محلي (صور) — يُنفَّذ مباشرة عند طلب المستخدم
  | 'external-read' // قراءة من خدمة متصلة خارجية
  | 'external-write' // كتابة خارجية (إرسال/إنشاء/تحديث)
  | 'external-sensitive' // حذف خارجي غير قابل للاسترجاع

/** مصدر ويب موحّد (نفس شكل مصادر البحث العميق في view.ts) */
export type ToolSource = {
  url: string
  title: string
  snippet: string
  siteName: string
}

/** عقد نتيجة موحّد لكل الأدوات — يعود للنموذج داخل رسالة role:"tool" */
export type ToolExecuteResult = {
  ok: boolean
  summary: string
  output: string
  reason?: ToolRunReason
  fileBlock?: { name: string; language: string; content: string }
  imageBlocks?: { url: string; prompt?: string }[]
  /** مصادر مرتبة تُعرض كشرائح Citations موحّدة مع البحث العميق */
  sources?: ToolSource[]
}

/** سياق التنفيذ الموحد الذي يمر لكل أداة */
export type ToolContext = {
  provider: ProviderContext
  signal: AbortSignal
  /** v2.14 — unified citation numbering: how many sources the turn already
   *  registered when this tool runs. Source-emitting tools number their
   *  results from this base so [citation:N] matches the UI registry. */
  citationBase?: number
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
 * (مثل توليد الصور عندما لا يوجد موديل صور مهيأ).
 */
export type ToolAvailability = {
  /** v2.9 — لا ميزة توليد صور بعد الآن؛ يبقى النوع لتوفر أي أدوات مستقبلية. */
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
  /**
   * v3.9 — معرّف علم الخادم الذي يحدّ هذه الأداة (services/flags/remoteFlags):
   * الأداة تُعلَن وتُنفَّذ فقط إذا سمح بها الخادم لهذا الجهاز. علم غير مُعدّ
   * على الخادم = مسموح، فتبقى الإعدادات المحلية هي الحَكَم.
   */
  remoteFlag?: string
  /** أقصى عدد استدعاءات لهذه الأداة داخل الدورة الواحدة (حدود استخدام) */
  maxCallsPerTurn: number
}
