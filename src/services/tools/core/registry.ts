/**
 * Gemo Tools v2 — السجل المركزي للأدوات (Tool Registry).
 *
 * المصدر الوحيد للحقيقة لكل تعريفات الأدوات: الاسم، الوصف، مخطط JSON،
 * دالة التنفيذ، التوفّر، والمصادر المدعومة. كل أداة تُعلن للنموذج
 * (MiniMax) تُولَّد من هنا حصرًا — لا يُعرض أي أداة غير مسجلة أو غير
 * متاحة أو بلا تنفيذ فعلي.
 */

import type { OpenAIToolSpec } from '../../api/openai.js'
import { isToolEnabled } from '../../integrations/store.js'
import { toolFacts as webTools } from '../catalog/web.js'
import { toolFacts as imageTools } from '../catalog/image.js'
import { toolFacts as memoryTools } from '../catalog/memory.js'
import { toolFacts as skillTools } from '../catalog/skills.js'
import { toolFacts as serviceTools, serviceToolSpec, serviceToolFacts } from '../catalog/services.js'
import { compactContextTool } from '../catalog/compact.js'
import type { GemoToolDefinition, ToolAvailability } from './types.js'

/**
 * الترتيب الذي تُعلن به الأدوات للنموذج — القراءة أولًا ثم التوليد
 * ثم الخدمات المتصلة (نفس ترتيب تصنيف الفئات في وثائق أدوات MiniMax:
 * إعلان ثابت قابل للتوقع يسهل على النموذج الاختيار منه).
 */
const ALL_TOOLS: readonly GemoToolDefinition[] = [
  ...webTools,
  ...imageTools,
  ...serviceTools,
  ...memoryTools,
  ...skillTools,
  compactContextTool,
]

/** سجل مركزي واحد — يُبنى مرة واحدة عند التحميل */
const registry = new Map<string, GemoToolDefinition>(ALL_TOOLS.map((tool) => [tool.name, tool]))

export const getTool = (name: string): GemoToolDefinition | undefined => registry.get(name)

export const isKnownTool = (name: string): boolean => registry.has(name)

export const listTools = (): readonly GemoToolDefinition[] => ALL_TOOLS

export const toolNames = (): ReadonlySet<string> => new Set(registry.keys())

export const toolsByCategory = (category: GemoToolDefinition['category']): GemoToolDefinition[] =>
  ALL_TOOLS.filter((tool) => tool.category === category)

/**
 * توليد إعلانات الأدوات التي تُرسل للنموذج (حقل tools في chatcompletion_v2)
 * من السجل فقط، مع فلترة التوفّر الفعلي وإعدادات المستخدم.
 */
export const buildToolDeclarations = (availability: ToolAvailability): OpenAIToolSpec[] => {
  const specs: OpenAIToolSpec[] = []
  for (const base of ALL_TOOLS) {
    if (base.settingsKey && !isToolEnabled(base.settingsKey)) {
      continue
    }
    if (base.isAvailable && !base.isAvailable(availability)) {
      continue
    }
    // أدوات الخدمات الموحدة: تُبنى مواصفتها لحظة الإعلان بحيث يحمل معامل
    // source المصادر المتصلة فعليًا الآن فقط (قائمة الأدوات تُبنى لكل طلب).
    const tool = base.category === 'services' ? serviceToolSpec(base, availability) : base
    specs.push({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    })
  }
  return specs
}

/** وصف موحد لمصدر أداة الخدمات المتصلة — يُلحق بوصف الأداة عند الإعلان */
export const describeServiceSources = (verb: keyof typeof serviceToolFacts): string => {
  const fact = serviceToolFacts[verb]
  return fact ? fact.sources.join(', ') : ''
}

export type ToolRuntimeFacts = {
  /** الأسماء القانونية المسجلة — تُستخدم للتأكد من أن الاستدعاء داخل النظام */
  readonly known: ReadonlySet<string>
  /** الأدوات المتاحة فعليًا الآن (متاحة + مفعّلة) */
  readonly available: readonly GemoToolDefinition[]
}

export const runtimeFacts = (availability: ToolAvailability): ToolRuntimeFacts => ({
  known: toolNames(),
  available: ALL_TOOLS.filter(
    (tool) =>
      (!tool.isAvailable || tool.isAvailable(availability)) &&
      (!tool.settingsKey || isToolEnabled(tool.settingsKey))
  ),
})

export type { GemoToolDefinition, ToolAvailability }
