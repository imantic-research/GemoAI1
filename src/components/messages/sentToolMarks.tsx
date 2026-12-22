import { Telescope, type LucideIcon } from '../base/lucideMood.js'
import type { TranslationKey } from '../../i18n/index.js'
import type { ComposerToolId } from '../../services/chat/mentionTypes.js'

/**
 * v2.14 — علامات الأدوات المُرسلة على رسالة المستخدم (نمط كلود 2026):
 * حين يجري الرد بحثاً عميقاً تظهر حبة صغيرة «Deep Research» على فقاعة
 * رسالة المستخدم نفسها — علامة تاريخية صادقة لما جرى فعلاً، بعد إزالة
 * لوحة أوسمة الصندوق من الجذور (Mentions.tsx) صار هذا هو المكان الوحيد
 * الذي يعرف شكل العلامة.
 */
type SentToolDef = {
  nameKey: TranslationKey
  Icon: LucideIcon
}

const SENT_TOOLS: Record<ComposerToolId, SentToolDef> = {
  deepresearch: {
    nameKey: 'toolNameDeepResearch',
    Icon: Telescope,
  },
}

export const sentToolDef = (tool: ComposerToolId): SentToolDef | null =>
  SENT_TOOLS[tool] ?? null

export const SentToolMark = ({ tool, size = 12 }: { tool: ComposerToolId; size?: number }) => {
  const def = sentToolDef(tool)
  if (!def) {
    return null
  }
  const { Icon } = def
  return <Icon size={size} strokeWidth={1.8} aria-hidden />
}
