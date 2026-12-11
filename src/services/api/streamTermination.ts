/**
 * Gemo v2.1 — سياسة نهاية تدفق الاستجابة (طبقة البروتوكول، صرفة وقابلة للاختبار).
 *
 * S6 — المشكلة الجذرية: EOF دون finish_reason أو [DONE] كان يُفسَّر
 * "end_turn" فيتحول رد مبتور إلى رد مكتمل. هذه الوحدة تفصل الحالات النهائية:
 *
 *   stream_ended              ← انتهى النقل (بايت فقط — لا دلالة اكتمال)
 *   assistant_turn_completed   ← انتهى دور المساعد بصورة صحيحة (stop)
 *   tool_call_round_completed  ← انتهت جولة استدعاء الأدوات (tool_calls)
 *   output_truncated          ← بلغ الرد حد التوكنات (length) — ليس اكتمالًا
 *   content_filtered          ← فلترة محتوى (content_filter) — دلالة مستقلة
 *   interrupted               ← انقطع التدفق قبل أي علامة نهاية دلالية
 *
 * سياسة المزوّد (OpenAI-compatible):
 *   • finish_reason هو العلامة الدلالية الموثوقة: إذا وصلت فهي الحكم،
 *     حتى لو أُغلق الاتصال بعدها دون [DONE] (بعض المزوددين يفعلون).
 *   • [DONE] علامة نهاية نقل صريحة من المزوّد: بدون finish_reason تُعامل
 *     كنهاية نظيفة (نهاية الدور أو نهاية جولة أدوات إن وصلت استدعاءات
 *     مجمَّعة صالحة) — لا تُرفض إذا سمح بها بروتوكول المزوّد.
 *   • EOF بدون [DONE] وبدون finish_reason = انقطاع (interrupted):
 *     النص الجزئي يبقى، ولا يُعلَن اكتمال، ولا تُنفَّذ أدوات من معاملات
 *     قد تكون مبتورة.
 *   • قيم finish_reason غير المعروفة لا تُفسَّر end_turn؛ مع [DONE]
 *     تُعامل كنهاية نظيفة، وبدونه كانقطاع.
 */

export type StreamTermination =
  | 'assistant_turn_completed'
  | 'tool_call_round_completed'
  | 'output_truncated'
  | 'content_filtered'
  | 'interrupted'

export type FinishReasonOutcome =
  | 'assistant_turn_completed'
  | 'tool_call_round_completed'
  | 'output_truncated'
  | 'content_filtered'
  | 'unknown'

/** تفسير finish_reason بحسب معناه الفعلي — لا قيمة افتراضية مخفية. */
export const mapFinishReason = (finish: string | null | undefined): FinishReasonOutcome => {
  switch (typeof finish === 'string' ? finish.trim() : '') {
    case 'stop':
      return 'assistant_turn_completed'
    case 'tool_calls':
    case 'function_call':
      return 'tool_call_round_completed'
    case 'length':
      return 'output_truncated'
    case 'content_filter':
      return 'content_filtered'
    default:
      return 'unknown'
  }
}

export type StreamTerminationInput = {
  /** وصلت بايت أحداث فعلية (بدأ التدفق) */
  sawStreamEvents: boolean
  /** وصلت علامة [DONE] الصريحة من المزوّد */
  sawDoneMarker: boolean
  /** آخر finish_reason خام كما ورد على السلك */
  finishReason: string | null | undefined
  /** هل جُمِّعت استدعاء أدوات أثناء التدفق؟ */
  hasToolCalls: boolean
}

/**
 * القرار النهائي لتصرف التدفق — من مدخلات خالصة، قابل للفحص لكل مزوّد.
 */
export const deriveStreamTermination = (input: StreamTerminationInput): StreamTermination => {
  if (!input.sawStreamEvents) {
    // لم يصل أي حدث: تدفق فارغ — انقطاع، لا اكتمال.
    return 'interrupted'
  }
  const semantic = mapFinishReason(input.finishReason)
  if (semantic !== 'unknown') {
    // finish_reason هو العلامة الدلالية الموثوقة (حتى بلا [DONE]).
    return semantic
  }
  if (input.sawDoneMarker) {
    // [DONE] بلا finish_reason: علامة نهاية صريحة من المزوّد — نهاية نظيفة.
    // استدعاءات مجمَّعة مع [DONE]: جولة أدوات مكتملة (التحقق من JSON
    // يبقى بوابة التنفيذ، فالمعاملات المبتورة تُرفض هناك).
    return input.hasToolCalls ? 'tool_call_round_completed' : 'assistant_turn_completed'
  }
  // EOF عادي: لا [DONE] ولا finish_reason — رد مبتور.
  return 'interrupted'
}

/** ربط الحالة النهائية بـ stop_reason المتعارف عليه في طبقة المحادثة. */
export const STOP_REASON_OF_TERMINATION: Record<
  StreamTermination,
  'end_turn' | 'tool_use' | 'max_tokens' | 'content_filter' | 'interrupted'
> = {
  assistant_turn_completed: 'end_turn',
  tool_call_round_completed: 'tool_use',
  output_truncated: 'max_tokens',
  content_filtered: 'content_filter',
  interrupted: 'interrupted',
}

/** هل هذه الحالة النهائية تسمح بتنفيذ الأدوات المجمَّعة؟ */
export const terminationAllowsToolExecution = (termination: StreamTermination): boolean =>
  termination === 'tool_call_round_completed'

/** هل هذه الحالة النهائية اكتمال دور مساعد حقيقي (للصوت والإشعارات)؟ */
export const terminationCompletesTurn = (termination: StreamTermination): boolean =>
  termination === 'assistant_turn_completed' || termination === 'output_truncated' || termination === 'content_filtered'
