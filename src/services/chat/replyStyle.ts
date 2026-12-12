/**
 * T2-#16 — أنماط الرد الشخصية (concise / detailed / code) تُحقن عبر التعليمات.
 *
 * نمط واحد صريح لكل مستخدم يُطبَّق على كل الأدوار (الشات، الوكيل، البحث):
 * الدالة نقية بلا اعتماديات كي تُختبر وحدها وتُحقن من مصدر واحد
 * (buildOpenAIRequest) — لا نسخ متفرقة في مسارات مختلفة.
 *
 * «balanced» (الافتراضي) لا يُحقن شيئًا: لا تعليمات زائدة عن صيغة الرد
 * الأصلية؛ الأنماط الأخرى توجيه واحد قصير حاسم، لا قائمة رغبات.
 */

export type ReplyStyle = 'balanced' | 'concise' | 'detailed' | 'code'

export const REPLY_STYLE_VALUES: readonly ReplyStyle[] = ['balanced', 'concise', 'detailed', 'code'] as const

const isPlainGreeting = (text: string): boolean =>
  text.trim().length > 0 && text.trim().length <= 40 && !/[?؟]|```|http/i.test(text)

/** توجيه النمط لرسالة بعينها — null يعني: لا حقن (النمط المتوازن الافتراضي) */
export const replyStyleDirective = (style: ReplyStyle, questionText: string): string | null => {
  switch (style) {
    case 'balanced':
      return null
    case 'concise':
      return [
        'RESPONSE STYLE (user preference): concise.',
        'Answer directly and briefly: lead with the answer itself, no preamble, no restating the question, no summary of what you are about to say.',
        isPlainGreeting(questionText)
          ? 'For a plain greeting or small talk, reply in ONE short friendly sentence.'
          : 'Short conversational answers stay 1-3 sentences. Substantive questions get the minimal complete answer: at most a few short paragraphs or a compact list, and code only when the user asked for code.',
        'Never pad. If one sentence fully answers, send one sentence.',
      ].join(' ')
    case 'detailed':
      return [
        'RESPONSE STYLE (user preference): detailed.',
        'Give a thorough, well-structured answer: open with the key point, then develop it with clear sections or steps, concrete examples, edge cases, and — where it helps — a short table or analogy.',
        'Depth over breadth padding: every paragraph must add real information; do not repeat the same idea in different words and do not pad with disclaimers.',
      ].join(' ')
    case 'code':
      return [
        'RESPONSE STYLE (user preference): code-first.',
        'Lead with working, runnable code before any prose — a complete example the user can copy and run, with real (non-placeholder) names and values.',
        'After the code: a tight explanation of how it works and how to run it; call out edge cases the code handles inline as short comments.',
        'Keep prose minimal around the code. If the question is not a coding question at all, answer it normally in the user\'s language without forcing code.',
      ].join(' ')
  }
}
