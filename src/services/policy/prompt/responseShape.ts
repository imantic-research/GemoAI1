/**
 * Unified Response Intelligence: classifies both response shape and
 * conversational intent for every turn (casual chat, quick facts, explanations,
 * writing/translation, advice/decisions, analysis, or technical engineering).
 *
 * Pure and deterministic so it can be unit-tested and shared across prompt
 * composition and request planning without I/O.
 */
import type { ResponseIntent, ResponseShape } from './modules.js'

export type ResponseLanguageHint = 'ar' | 'en' | 'mixed' | 'other'
export type ResponseRegisterHint =
  | 'warm_casual'
  | 'natural_helpful'
  | 'editorial_craft'
  | 'analytical'
  | 'direct_technical'

export type ResponseIntelligenceProfile = {
  shape: ResponseShape
  intent: ResponseIntent
  languageHint: ResponseLanguageHint
  registerHint: ResponseRegisterHint
  /** True when the user explicitly invites clarifying questions (e.g. "ask me", "اسألني"). */
  askRequested?: boolean
}

const ASK_ME_RE = new RegExp(
  [
    '\\b(?:ask(?:e|ing)?\\s+(?:me|us)|ask\\s+(?:any|some|a\\s+few|clarifying)?\\s*questions?|clarify\\s+(?:with\\s+me|first)|interview\\s+me|grill\\s+me|prompt\\s+me\\s+with\\s+questions?|what\\s+do\\s+you\\s+need\\s+to\\s+know)\\b',
    '(?:اس[أاإ]ل(?:ني|نى|يني|ونا)|[أا]س[أا]ل(?:ني|نى|يني)|وجه\\s+لي\\s+[أا]س[ئء]لة|اس[ئء]لني|استجوبني|خذ\\s+مني\\s+تفاصيل|اطرح\\s+علي\\s+[أا]س[ئء]لة|خل[ّي]?نا?\\s+نس[أا]ل|اسال\\s+عشان)',
    '(问我|提问我|先问我几个问题)',
  ].join('|'),
  'i'
)

export const isAskRequested = (content: string): boolean => ASK_ME_RE.test((content ?? '').trim())

const TECHNICAL_RE = new RegExp(
  [
    '```',
    '\\b(?:error|bug|fix|debug|stack ?trace|exception|code|function|api|refactor|compile|typescript|javascript|python|sql|html|css|regex|npm|deploy|endpoint|schema|query|docker|git)\\b',
    '(?:كود|برمج|برمجة|خطأ|أخطاء|اصلاح|إصلاح|صلح|صحح|دالة|سكربت|سكريبت|مكتبة|تثبيت|ديبلوي|نشر|رفع|كمبايل|سيرفر|قاعدة\\s+بيانات|واجهة\\s+برمج)',
    '(代码|报错|修复|函数|脚本|部署|编译)',
  ].join('|'),
  'i'
)

const WRITING_TRANSLATION_RE = new RegExp(
  [
    '\\b(?:translat|rewrit|rephras|proofread|paraphras|polish|summariz|draft|write\\s+(?:an?|the|me)|email|letter|message|essay|article|caption|story|poem|bio)\\b',
    '(?:ترجم|ترجمة|تعديل\\s+صياغة|صغ|صياغة|أعد\\s+كتابة|صحح\\s+لغوياً|لخص|تلخيص|اكتب\\s+(?:لي|لنا)?\\s*(?:رسالة|ايميل|إيميل|بريد|مقال|قصة|بوست|منشور|سيرة|تقرير|نص|اعتذار|تهنئة))',
    '(翻译|润色|改写|总结|起草)',
  ].join('|'),
  'i'
)

const ADVISORY_RE = new RegExp(
  [
    '\\b(?:should\\s+i|what\\s+do\\s+you\\s+think|advice|recommend|suggest|help\\s+me\\s+(?:choose|decide|plan)|which\\s+(?:is|one\\s+is)\\s+better|pros\\s+and\\s+cons|plan\\s+for|tips\\s+for|how\\s+can\\s+i\\s+(?:improve|deal|handle|start|manage))\\b',
    '(?:شنو\\s+رأيك|وش\\s+رايك|ما\\s+رأيك|تنصحني|نصيحة|انصحني|اقترح|اقتراح|كيف\\s+أختار|أيهما\\s+أفضل|وش\\s+الأفضل|ساعدني\\s+أقرر|خطة\\s+ل|نصائح\\s+ل|كيف\\s+أبدأ|كيف\\s+أتعامل|إيش\\s+أسوي|وش\\s+أسوي)',
    '(建议|推荐|怎么选|哪个更好)',
  ].join('|'),
  'i'
)

const ANALYSIS_RE = new RegExp(
  [
    '\\b(?:analy[sz]e|compar|evaluat|trade[- ]?offs?|critique|deep\\s+dive|pros\\s+and\\s+cons|review)\\b',
    '(?:حلل|حلّل|تحليل|قارن|مقارنة|قيّم|تقييم|راجع|مراجعة|نقد|إيجابيات\\s+وسلبيات|مميزات\\s+وعيوب)',
    '(分析|比较|评估)',
  ].join('|'),
  'i'
)

const EXPLANATORY_RE = new RegExp(
  [
    '\\b(?:explain|how\\s+(?:does|do|did|is|are|to)|why\\s+(?:does|do|did|is|are)|what\\s+is\\s+the\\s+difference|teach\\s+me|walk\\s+me\\s+through|meaning\\s+of)\\b',
    '(?:اشرح|أشرح|شرح|وضح|وضّح|كيف\\s+(?:يعمل|تعمل|يشتغل|أفهم)|لماذا|ليش|ليه|ما\\s+الفرق|شنو\\s+الفرق|وش\\s+الفرق|ما\\s+معنى|وش\\s+معنى|علمني)',
    '(解释|为什么|如何|什么是)',
  ].join('|'),
  'i'
)

const CASUAL_RE = new RegExp(
  [
    '^(?:(?:hi|hey|hello|yo|sup|good\\s+(?:morning|afternoon|evening|night)|how\\s+are\\s+you|how\'s\\s+it\\s+going|what\'s\\s+up|thanks|thank\\s+you|ty|ok|okay|cool|nice|got\\s+it|bye|goodbye|salam|salaam)[\\s,!?.،]*){1,3}$',
    '^(?:(?:هلا|هلا\\s+بك|هلا\\s+والله|أهلا|اهلا|أهلاً|مرحبا|مرحباً|السلام\\s+عليكم|وعليكم\\s+السلام|سلام|صباح\\s+الخير|مساء\\s+الخير|شلونك|شخبارك|أخبارك|كيفك|كيف\\s+الحال|كيف\\s+حالك|عامل\\s+إيه|ازيك|إزيك|شكرا|شكراً|مشكور|يعطيك\\s+العافية|تسلم|تمام|اوكي|أوكي|طيب|حسنا|حسناً|ماشي|زين|مع\\s+السلامة)[\\s!?.،؟]*){1,3}$',
    '^(?:你好|谢谢|在吗|早上好|晚安)[\\s!?.。]*$',
  ].join('|'),
  'i'
)

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/
const LATIN_CHAR_RE = /[A-Za-z]/

export const detectLanguageHint = (content: string): ResponseLanguageHint => {
  const hasAr = ARABIC_CHAR_RE.test(content)
  const hasLat = LATIN_CHAR_RE.test(content)
  if (hasAr && hasLat) return 'mixed'
  if (hasAr) return 'ar'
  if (hasLat) return 'en'
  return 'other'
}

/**
 * Classifies the current user message into both a concise ResponseShape and
 * a finer ResponseIntent + register for unified Response Intelligence.
 */
export const analyzeTurnIntent = (content: string): ResponseIntelligenceProfile => {
  const text = (content ?? '').trim()
  const languageHint = detectLanguageHint(text)
  const askRequested = isAskRequested(text)

  if (askRequested) {
    return {
      shape: 'detailed',
      intent: 'advisory',
      languageHint,
      registerHint: 'natural_helpful',
      askRequested: true,
    }
  }

  if (text.length === 0 || CASUAL_RE.test(text)) {
    return {
      shape: 'simple',
      intent: 'casual_chat',
      languageHint,
      registerHint: 'warm_casual',
    }
  }

  if (TECHNICAL_RE.test(text)) {
    return {
      shape: 'technical',
      intent: 'technical',
      languageHint,
      registerHint: 'direct_technical',
    }
  }

  if (WRITING_TRANSLATION_RE.test(text)) {
    return {
      shape: 'detailed',
      intent: 'writing_translation',
      languageHint,
      registerHint: 'editorial_craft',
    }
  }

  if (ADVISORY_RE.test(text)) {
    return {
      shape: 'detailed',
      intent: 'advisory',
      languageHint,
      registerHint: 'natural_helpful',
    }
  }

  if (ANALYSIS_RE.test(text)) {
    return {
      shape: 'detailed',
      intent: 'analysis',
      languageHint,
      registerHint: 'analytical',
    }
  }

  if (EXPLANATORY_RE.test(text)) {
    return {
      shape: 'detailed',
      intent: 'explanatory',
      languageHint,
      registerHint: 'natural_helpful',
    }
  }

  if (text.length < 55) {
    return {
      shape: 'simple',
      intent: 'quick_fact',
      languageHint,
      registerHint: 'natural_helpful',
    }
  }

  return {
    shape: 'detailed',
    intent: 'explanatory',
    languageHint,
    registerHint: 'natural_helpful',
  }
}

/**
 * Backward-compatible shape selector.
 * Technical wins over detailed; genuinely short/casual messages stay simple.
 */
export const detectResponseShape = (content: string): ResponseShape =>
  analyzeTurnIntent(content).shape
