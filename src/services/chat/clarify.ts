/**
 * Clarify（v1.18.0 · طلب توضيح واحد عند النقص الحاسم）:
 * يكتشف المرجع المجهول (ضمير/إحالة بلا سياق) ويعيد سؤال توضيح واحدًا فقط عبر
 * بطاقات interactive القائمة — والعتبة الصارمة من البرومبت: لا سؤال إذا كان
 * الجواب موجودًا في الذاكرة أو السياق (flag hasContext) أو النص ذاتي الكفاية.
 *
 * سلبيات صارمة مفحوصة: أسئلة مكتملة، أسئلة عامة، نص فيه السياق — صفر سؤال زائف.
 */

export type ClarifyVerdict = {
  /** هل يلزم سؤال توضيح؟ (الافتراضي لا — الاكتفاء أفضل من السؤال الزائد) */
  shouldClarify: boolean
  /** السؤال المقترح (عربي/إنجليزي حسب لغة الإدخال) — null عند لا حاجة */
  question: string | null
  /** ما الذي نقص بالضبط (تشخيص) */
  missing: 'target' | 'scope' | null
}

/** إحالات مجهولة ثلاثية اللغة: ضمائر إشارة بلا مرجع مباشر في النص */
const DANGLING_REFS: RegExp[] = [
  // عربي: "هذا/هذه/داك/ذلك + اسم يبدأ ب" أو في آخر الرسالة قصيرة
  /(?:عدّل|عدل|أضف|اضف|افتح|اقرأ|احذف|صحح|حسّن|حسن)\s+(?:هذا|هذه|داك|ذلك|الملف\s+السابق|النفس)\s*[.!؟?]?\s*$/u,
  /(?:حدّث|حدث)\s+(?:هذا|هذه)\s*[.!؟?]?\s*$/u,
  // إنجليزي: فعل + it/that/this في نهاية قصيرة
  /\b(?:edit|update|fix|delete|open|read|improve)\s+(?:it|that|this)\s*[.!?]?\s*$/iu,
  // صيني: 修改它 / 打开这个
  /(?:修改|打开|删除)(?:它|这个|那个)\s*[。!？?]*$/u,
]

/** هل النص ذاتي الكفاية (ذكركائنًا صريحًا بعد الفعل)؟ */
const hasExplicitTarget = (text: string): boolean =>
  /(?:عدّل|عدل|أضف|اضف|افتح|اقرأ|احذف|صحح|حدّث|حدث|edit|update|fix|delete|open|read)\s+\S+/iu.test(
    text.replace(/(?:هذا|هذه|داك|ذلك|it|that|this)\s*[.!؟?]?\s*$/iu, '').trim()
  ) || /(?:الملف|المجلد|file|folder|directory|文件)\s+[«"A-Za-z\u0600-\u06ff]/u.test(text)

const isArabic = (text: string): boolean => /[\u0600-\u06ff]/u.test(text)

/**
 * قرار التوضيح: سؤال واحد فقط عندما يوجد إحال مجهول في نهاية أمر قصير
 * (< 60 حرفًا — الأوامر الطويلة تحمل سياقها غالبًا) + لا سياق متاح يغطيه.
 */
export const decideClarify = (
  text: string,
  opts: { hasContext?: boolean; memoryHit?: boolean } = {}
): ClarifyVerdict => {
  const input = (text ?? '').trim()
  // القواعد الصارمة: سياق/ذاكرة يغطيان المرجع → لا سؤال
  if (opts.hasContext === true || opts.memoryHit === true) {
    return { shouldClarify: false, question: null, missing: null }
  }
  if (input.length === 0 || input.length > 60) {
    return { shouldClarify: false, question: null, missing: null }
  }
  if (hasExplicitTarget(input)) {
    return { shouldClarify: false, question: null, missing: null }
  }
  const dangling = DANGLING_REFS.some((re) => re.test(input))
  if (!dangling) {
    return { shouldClarify: false, question: null, missing: null }
  }
  const question = isArabic(input)
    ? 'أي ملف أو عنصر تريد بالتحديد؟ اذكر اسمه أو مساره وسأنفذ فورًا.'
    : 'Which file or item exactly? Give me its name or path and I will proceed right away.'
  return { shouldClarify: true, question, missing: 'target' }
}
