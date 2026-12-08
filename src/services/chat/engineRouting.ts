export type EngineChoice = 'chat' | 'agent'

/** وضع الجلسة المخزّن: 'auto' = القرار لكل طلب (الافتراضي)؛ chat/agent للأوامر الصريحة */
export type EngineMode = 'auto' | EngineChoice

/**
 * عقد المود (Mode Contract) — v0.6.3
 *
 * مصدر المود واحد ولا يتغير داخل دورة الطلب:
 *   الواجهة (ModeSegment: Chat | Work) → session.mode ('chat' | 'agent')
 *   Work في الواجهة = 'agent' في نموذج البيانات (الوكيل هو محرك Work).
 *
 * القواعد:
 *   1) لا مصنف نصي ولا استنتاج داخلي يغيّر المود — الكلمات لا تقرر المود.
 *   2) Chat لا يتحول إلى Agent تلقائياً (حتى لو نص الطلب فيه أفعال بناء)،
 *      وAgent لا يتراجع إلى Chat.
 *   3) أمر المستخدم الصريح @agent/@tools/@3d يفرض الوكيل لهذه الجولة فقط —
 *      هذا اختيار مستخدم معلَن، ليس استنتاجاً داخلياً.
 *   4) من لم يختر شيئاً (جلسة قديمة/'auto') → Chat افتراضياً.
 *   القرار يُتخذ مرة واحدة في stream/context.ts ويُحمل في TurnState.
 */

/** الأمر الصريح بكتابة المستخدم: يفرض الوكيل لهذه الجولة فقط */
const EXPLICIT_AGENT_COMMAND = /@(?:agent|tools?|3d)\b/i

export const resolveEngineForTurn = (
  sessionMode: 'chat' | 'agent' | 'auto' | undefined,
  override: EngineMode,
  text: string,
  _hints?: unknown
): EngineChoice => {
  if (override === 'agent') {
    return 'agent'
  }
  if (override === 'chat') {
    return 'chat'
  }
  if (EXPLICIT_AGENT_COMMAND.test(text.trim())) {
    return 'agent'
  }
  if (sessionMode === 'agent') {
    return 'agent'
  }
  if (sessionMode === 'chat') {
    return 'chat'
  }
  // لا جلسة محددة/'auto': Chat افتراضياً — لا مصنف نصي يقرر المود (عقد المود)
  return 'chat'
}
