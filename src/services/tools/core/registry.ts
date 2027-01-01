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
import { toolFacts as memoryTools } from '../catalog/memory.js'
import { toolFacts as skillTools } from '../catalog/skills.js'
import { compactContextTool } from '../catalog/compact.js'
import type { GemoToolDefinition, ToolAvailability } from './types.js'

/**
 * الترتيب الذي تُعلن به الأدوات للنموذج — القراءة أولًا ثم التوليد
 * (إعلان ثابت قابل للتوقع يسهل على النموذج الاختيار منه).
 */
const ALL_TOOLS: readonly GemoToolDefinition[] = [
  ...webTools,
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
 * v2.13 — نطاق أدوات الجولة: 'all' يعني كل الأدوات المُسجّلة (طلب @tools
 * الصريح)، و'web' يعني أدوات الويب فقط (مفتاح «Web search» الموحد في
 * Settings → General — نظام مثل Claude: البحث متاح دائماً والباقي لا).
 */
export type ToolScope = 'all' | 'web'

/**
 * توليد إعلانات الأدوات التي تُرسل للنموذج (حقل tools في chatcompletion_v2)
 * من السجل فقط، مع فلترة التوفّر الفعلي وإعدادات المستخدم والنطاق.
 */
export const buildToolDeclarations = (
  availability: ToolAvailability,
  scope: ToolScope = 'all'
): OpenAIToolSpec[] => {
  const specs: OpenAIToolSpec[] = []
  for (const base of ALL_TOOLS) {
    if (scope === 'web' && base.category !== 'web') {
      continue
    }
    if (base.settingsKey && !isToolEnabled(base.settingsKey)) {
      continue
    }
    if (base.isAvailable && !base.isAvailable(availability)) {
      continue
    }
    if (!remoteAllowedFor(base)) {
      continue
    }
    specs.push({
      type: 'function',
      function: {
        name: base.name,
        description: base.description,
        parameters: base.parameters,
      },
    })
  }
  return specs
}

export type ToolRuntimeFacts = {
  /** الأسماء القانونية المسجلة — تُستخدم للتأكد من أن الاستدعاء داخل النظام */
  readonly known: ReadonlySet<string>
  /** الأدوات المتاحة فعليًا الآن (متاحة + مفعّلة) */
  readonly available: readonly GemoToolDefinition[]
}

/**
 * v3.9 — بوابة أعلام الخادم: تُحقَن من services/flags/remoteFlags عند إقلاع
 * التطبيق كي يبقى نواة الأدوات خالية من أي استيراد لمخازن الحالة. تبقى
 * null (كل شيء مسموح) حتى تُحقَن، فلا تتأثر الاختبارات ولا الاستدعاءات المبكرة.
 */
let remoteFlagGate: ((flagId: string) => boolean) | null = null

export const setRemoteFlagGate = (gate: ((flagId: string) => boolean) | null): void => {
  remoteFlagGate = gate
}

const remoteAllowedFor = (tool: GemoToolDefinition): boolean =>
  !tool.remoteFlag || !remoteFlagGate || remoteFlagGate(tool.remoteFlag)

export const runtimeFacts = (
  availability: ToolAvailability,
  scope: ToolScope = 'all'
): ToolRuntimeFacts => ({
  known: toolNames(),
  available: ALL_TOOLS.filter(
    (tool) =>
      (scope === 'all' || tool.category === 'web') &&
      (!tool.isAvailable || tool.isAvailable(availability)) &&
      (!tool.settingsKey || isToolEnabled(tool.settingsKey)) &&
      remoteAllowedFor(tool)
  ),
})

export type { GemoToolDefinition, ToolAvailability }
