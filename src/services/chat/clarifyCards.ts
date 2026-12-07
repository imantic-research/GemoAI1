import { INTERACTIVE_FENCE } from './interactive.js'

/**
 * v1.48.0 · Clarify Interceptor（من جذور — أمر المستخدم «لما مايعرف شي لازم يسئل
 * بي نضام لي عملنه له تبع Question مش هيك نص حر»）:
 *
 * عقد الجذور: الأسئلة للمستخدم تُسأل عبر بطاقة gemo-interactive — لا قوائم نصية.
 * النموذج قد يخالف العقد (خصوصًا في مقدمات الـ deck: «Quick questions: 1) … 2) …»).
 * هذا المعترض شبكة أمان حتمية بلا طلب شبكي ولا لفة نموذج إضافية:
 *
 * 1. يكشف نهاية الردّ بأسلوب استفسار (قائمة مرقّمة من ≥2 أسئلة، أو ≥3 جمل سؤال
 *    بلا أي كود) عندما لا توجد أي بطاقة تفاعلية في الرد.
 * 2. يستخرج الأسئلة كما هي، ويحتفظ بالمقدمة النصية قبلها.
 * 3. يعيد بناء الردّ: مقدمة موجزة + ONE fence `gemo-interactive` بنمط
 *    questionnaire (kind clarify + questions[]) — يرتد فورًا كاستمارة أسئلة
 *    أصلية بإدخال لكل سؤال وزر إرسال واحد.
 *
 * ذكاء الحدود (Precision — لا يلمس الردود الطبيعية):
 * - أي رد يحتوي fence (تفاعلي أو كود) أو جدول Markdown لا يُلمس — الردود
 *   المنظمة ليست استفسارات.
 * - سؤال واحد في النثر («هل أكمل؟») ردّ طبيعي مشروع — لا تحويل.
 */

/** سؤال مرقّم: «1. …؟» / «2) …؟» / «1) …؟» — يعمل بالإنجليزية والعربية
 *  (بما فيها الأرقام العربية-الهندية ١٢٣). علامة الاستفهام يجب أن تظهر داخل
 *  السطر، ويسمح بذيل قصير بعدها (قوس توضيحي مثل «(technical / casual?)») —
 *  المثال الحقيقي المكسور عند المستخدم كان بهذا الشكل بالضبط. */
const NUMBERED_QUESTION = /^\s*[0-9٠-٩]{1,2}[.)\-、]\s*(.{4,240}?[?؟][^\n]{0,120}?)\s*$/u
/** جملة سؤال مستقلة تنتهي بعلامة استفهام */
const QUESTION_END = /[?؟]\s*$/u

type ClarifyScan = {
  intro: string
  questions: string[]
}

/** هل الرد يحتوي أي fence / هيكلة ثقيلة؟ (لا يُلمس إطلاقًا) */
const hasStructure = (text: string): boolean => /```|~~~|^\s*\|.*\|/m.test(text)

/** استخراج أسئلة الاستفسار من قائمة مرقّمة (≥2 سؤال متتالٍ بنمط ترقيم) */
const extractNumberedQuestions = (text: string): ClarifyScan | null => {
  const lines = text.split(/\r?\n/)
  const questions: string[] = []
  let firstListLine = -1
  lines.forEach((line, index) => {
    const match = NUMBERED_QUESTION.exec(line)
    if (match) {
      if (firstListLine === -1) firstListLine = index
      questions.push(match[1].trim())
    }
  })
  if (questions.length < 2 || firstListLine === -1) {
    return null
  }
  const intro = lines
    .slice(0, firstListLine)
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/[:：]\s*$/, '')
    .trim()
  return { intro, questions }
}

/**
 * استخراج أسئلة النثر الحر: ≥3 جمل سؤال كاملة في الرد بلا أي كود —
 * النمط الملاحظ في الردود المخالفة التي تسرد أسئلة متتالية دون ترقيم ناجح.
 */
const extractProseQuestions = (text: string): ClarifyScan | null => {
  const sentences = text
    .split(/(?<=[?؟.!。])\s+/u)
    .map((item) => item.trim())
    .filter(Boolean)
  const questions = sentences.filter(
    (item) => QUESTION_END.test(item) && item.length >= 8 && item.length <= 260
  )
  if (questions.length < 3) {
    return null
  }
  const intro = sentences
    .filter((item) => !questions.includes(item))
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/[:：]\s*$/, '')
    .trim()
  return { intro, questions }
}

/** تنظيف المقدمة قبل التضمين داخل البطاقة (سطر واحد موجز ≤ 200 حرف) */
const cleanIntro = (intro: string): string => {
  const compact = intro.trim()
  if (!compact) {
    return ''
  }
  return compact.length > 200 ? `${compact.slice(0, 197)}…` : compact
}

/**
 * تحويل ردّ «أسئلة نصية» إلى ردّ بطاقة استمارة واحدة (kind: clarify).
 * يعيد النص الجديد أو null إذا لم يكن هناك ما يحوّل.
 */
export const convertProseQuestionsToCard = (text: string): string | null => {
  if (!text || hasStructure(text)) {
    return null
  }
  if (text.includes(INTERACTIVE_FENCE)) {
    return null
  }
  const found = extractNumberedQuestions(text) ?? extractProseQuestions(text)
  if (!found || found.questions.length < 2) {
    return null
  }
  const questions = found.questions.slice(0, 6)
  // question إلزامي في عقد البطاقة — المقدمة هي العنوان الطبيعي؛ بلا مقدمة
  // يتصدّر السؤال الأول البطاقة (الاستمارة تعرض كل الأسئلة كمدخلات مرقّمة).
  const intro = cleanIntro(found.intro)
  const spec = {
    kind: 'clarify',
    question: intro || questions[0].slice(0, 200),
    questions,
    allowCustom: false,
    skippable: false,
  }
  const fence = `\`\`\`${INTERACTIVE_FENCE}\n${JSON.stringify(spec)}\n\`\`\``
  return intro ? `${intro}\n\n${fence}` : fence
}
