/**
 * historyDigest — v2.9.1 (R3-context): الهضم المحلي للجولات المُقصّة من
 * السياق عندما لا تتوفر خلاصة النموذج (auto-compact).
 *
 * الجذر (دقة السياق): النسخة السابقة كانت تأخذ أول 8 جولات مُقصّة فقط
 * (الأقدم)، فتضيع الجولات الملاصقة للنافذة الحيّة — وهي التي تحمل الحالة
 * الجارية للعمل — ويبقى بدلاً منها كلام قديم لا صلة له بالمهمة. وكانت
 * الجولة الافتتاحية مكررة أحياناً لأن المخطط يُبقيها غالباً بنصها الكامل.
 *
 * الآن: تُهضم أحدث الجولات المُقصّة (الأقرب إلى ما يُرسل حرفياً)، بالترتيب
 * الزمني، مع سطر صريح بعدد ما سقط. دالة صرفة بلا I/O، قابلة للاختبار.
 */

/** أقصى عدد جولات في الهضم — يبقى الحقن صغيراً مهما طالت الجلسة. */
export const EARLIER_DIGEST_MAX_ROUNDS = 8
/** أقصى طول لسطر النية أو سطر الرد داخل الهضم. */
const EXCERPT_CHARS = 110
/** أقصى عدد وسوم كود تُذكر للرد الواحد. */
const MAX_FENCE_TAGS = 3

export type DigestRound = {
  userText: string
  replyText: string
}

const condense = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat
}

const replyNote = (replyText: string): string => {
  const fenceTags = [...replyText.matchAll(/```\s*([^`\n]{0,48})/g)]
    .map((match) => (match[1] ?? '').trim())
    .filter(Boolean)
  if (fenceTags.length > 0) {
    const unique = [...new Set(fenceTags)].slice(0, MAX_FENCE_TAGS).join(', ')
    return `[${fenceTags.length} code block(s): ${unique}]`
  }
  return condense(replyText)
}

/**
 * يبني هضم الجولات المُقصّة: أحدث `EARLIER_DIGEST_MAX_ROUNDS` جولة بالترتيب
 * الزمني، ثم سطر بعدد الجولات الأقدم التي لم تُدرج. يُرجع undefined إن لم
 * يكن هناك نص صالح — فلا يُحقن شيء فارغ.
 */
export const digestEarlierRounds = (rounds: DigestRound[]): string | undefined => {
  const usable = rounds.filter((round) => (round.userText ?? '').trim().length > 0)
  if (usable.length === 0) {
    return undefined
  }
  const window = usable.slice(-EARLIER_DIGEST_MAX_ROUNDS)
  const omitted = usable.length - window.length
  const lines = window.map((round) => {
    const intent = condense(round.userText)
    const note = replyNote(round.replyText ?? '')
    return note ? `- ${intent} → ${note}` : `- ${intent}`
  })
  const head =
    omitted > 0
      ? `[Earlier conversation, condensed — ${omitted} older turn(s) before these were dropped]:`
      : '[Earlier conversation, condensed]:'
  return [head, ...lines].join('\n')
}
