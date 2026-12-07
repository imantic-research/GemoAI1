/**
 * Intent Classifier（v1.18.0 · مصنف نية الشات التكيفي）:
 * حتمي أولًا (إشارات لغوية ثلاثية عربي/إنجليزي/صيني) — لا استدعاء نموذج هنا إطلاقًا؛
 * قرية الأدوات في الشات: الغياب هو الافتراضي (شات مباشر كما في v1.17 تمامًا)،
 * والنية الواثقة (≥ 0.6) فقط تفتح نواة الأدوات الخفيفة عبر المنسق.
 *
 * البوابة الصارمة (اختبار test-chat-intel): مجموعة ذهبية 60 حالة — صفر إعلان
 * نية زائف في السلبيات (أسئلة معرفية عادية تبقى شاتًا مباشرًا).
 */

export type ChatIntentDomain = 'code' | 'web' | 'files' | 'data' | 'time'

export type ChatIntent = {
  needTools: boolean
  domain: ChatIntentDomain | null
  /** 0–1: أقوى إشارة مطابقة (المنسق يقبل ≥ 0.6) */
  confidence: number
}

type DomainRule = {
  domain: ChatIntentDomain
  /** إشارات قوية (عربية/إنجليزية/صينية) — كلها نواة أدوات موجودة فعلًا */
  patterns: RegExp[]
  confidence: number
}

/**
 * الأنماط تتطلب فعلًا + موضوعًا قابلًا للتنفيذ — لا مجرد ذكر كلمة (سؤال "ما هو
 * بايثون؟" معرفي وليس نية تنفيذ). لذلك الأنماط تدمج الفعل والكائن في صيغة واحدة.
 *
 * v1.48.7（用户命令 «لما قله من غير مافعل deepResearch هل يشتغل صلح يقدرويبحث
 * من غيرر تفعيلها لكن بي دطريقه تصير ادق و اسرع»）：三层新信号 —— 让普通聊天
 * 「不用开 Deep Research 也能联网」，而且更准更快：
 * ① 时效数据（新闻/天气/比分/价格/汇率…× 今天/现在/最新…）双词共现 → web 0.75；
 * ② 学术论文（ورقة بحثية / paper / arxiv / 研究…）→ web 0.7（OpenAlex +
 *    Crossref 双论文通道因此被点亮）；
 * ③ 中文时效问句。所有新规则都锚定「实时数据词」而非泛主题词 —— 金标集的
 *    零误报负样本（纯知识问答）一条不破。
 */
const RULES: DomainRule[] = [
  {
    domain: 'code',
    confidence: 0.8,
    patterns: [
      /(?:اكتب|أنشئ|أنشئي|صحح|أصلح|نفذ|شغل)\s+(?:لي\s+)?(?:كود|برنامج|دالة|سكربت|فانكشن|سكريبت)/u,
      /\b(?:write|fix|run|debug)\s+(?:a\s+|the\s+)?(?:code|function|script|program)\b/iu,
      /(?:写|修复|运行|编写)\s*(?:一段|个)?\s*(?:代码|函数|脚本)/u,
      /(?:كود|برنامج)\s+(?:بي\s)?بايثون|python\s+(?:code|script)/iu,
    ],
  },
  {
    domain: 'web',
    confidence: 0.85,
    patterns: [
      /(?:ابحث(?:\s+عن)?|دوّر)\s+(?:على\s+)?(?:في\s+)?(?:الإنترنت|النت|الويب)/u,
      /\b(?:search|google|look\s*up)\b[^.\n]{0,40}\b(?:web|internet|online)\b/iu,
      /(?:在)?(?:网上|互联网)搜索/u,
      /أحدث\s+(?:أخبار|أسعار|إصدار)|آخر\s+(?:نسخة|إصدار)/u,
      /\b(?:latest|current)\s+(?:news|price|version|release)\b/iu,
      /(?:ورقة|أوراق)\s+بحثي(?:ة|ه)?|بحث\s+علمي|دراسة\s+علمي(?:ة|ه)?|أبحاث\s+حديث/u,
      /\b(?:research|academic|journal|preprint|arxiv)\s+(?:paper|papers|article|articles)\b/iu,
      /\b(?:find|get|show)\s+(?:me\s+)?(?:recent|latest)\s+(?:studies|papers|research)\b/iu,
    ],
  },
  {
    // v1.48.7 — 时效数据双词共现（实时数据词 × 时间词）：普通聊天不开研究也
    // 能自己联网 —— 一次轻搜索（快）注入来源（准），远比整场研究轻。
    domain: 'web',
    confidence: 0.75,
    patterns: [
      /(?:أخبار|عاجل|الطقس|درجة\s+الحرارة|نتائج\s+المبارا|نتيجة\s+المبارا|أسعار|سعر|سوق\s+الأسهم|العملات|البيتكوين|الذهب|مباراة|ترتيب\s+الفريق|صرف\s+العملات)[\s\S]{0,120}?(?:اليوم|الآن|الأن|حالي|هذا\s+الأسبوع|أمس|محدث)/u,
      /(?:اليوم|الآن|الأن|حالي|هذا\s+الأسبوع|محدث)[\s\S]{0,120}?(?:أخبار|عاجل|الطقس|درجة\s+الحرارة|أسعار|سعر|نتائج\s+المبارا|البيتكوين|الذهب)/u,
      /\b(?:news|weather|temperature|forecast|score|scores|fixture|stock|price|prices|exchange\s+rate|bitcoin|gold\s+price|market)\b[\s\S]{0,120}?\b(?:today|now|current(?:ly)?|latest|this\s+week|yesterday|updated)\b/iu,
      /\b(?:today|now|current(?:ly)?|latest|this\s+week|updated)\b[\s\S]{0,120}?\b(?:news|weather|temperature|forecast|score|scores|stock|price|prices|exchange\s+rate|bitcoin)\b/iu,
      /(?:今天|现在|最新|实时)[\u4e00-\u9fa5]{0,12}(?:新闻|天气|气温|价格|汇率|比分|金价|股价)/u,
      /(?:新闻|天气|价格|汇率|比分)[\u4e00-\u9fa5]{0,12}(?:今天|现在|最新|实时)/u,
    ],
  },
  {
    // v1.49.0（用户截图实锤 «Search about chat pgt. New model 2026» → 模型回答
    // «I'll search…» 后毫无动作 根修）：裸搜索动词层。旧 web 规则要求
    // «ابحث + الإنترنت» 或 «search + web/online» 共现 —— 用户最常见的说法
    // （«ابحث عن X» / «Search about X» / «google X»）一条都不命中 → 普通聊天
    // 不声明 web_search → 模型叙述搜索却无法执行。本层只锚定「明确的搜索动词
    // + 宾语」，金标集 23 条负样本（纯知识问答，无搜索动词）零命中。
    domain: 'web',
    confidence: 0.7,
    patterns: [
      // عربي: ابحث/أبحث/ابحثي/دوّر + أي مفعول (بدون شرط كلمة «الإنترنت»)
      /[اأإ]بحث(?:ي|وا|واي)?\s+(?:عن|على|في|مع|فيها|عنه)?\s*\S/u,
      /دور\s+ع(?:ن|لى)\s+\S/u,
      // English: bare search verb + any object
      /\b(?:search|google|look\s?up|find\s+out)\b\s+(?:about|for|on|up)?\s*\S/iu,
      // 时效产品/版本问句（新模型/新版本/最新发布）
      /\b(?:new|newest|latest|current)\b[^.\n]{0,40}\b(?:models?|versions?|releases?|updates?|chatbots?|phones?|gpt|gemini|claude|llm)\b/iu,
      /أحدث\s+(?:موديل|موديلات|نسخة|إصدار|تحديث)|آخر\s+(?:تحديث|إصدار)/u,
      // 结果类问句（谁赢了/比分/选举结果）
      /\bwho\s+won\b|\bwhat\s+was\s+the\s+score\b|\bresult\s+of\s+(?:the\s+)?(?:match|game|election|fight)/iu,
      /من\s+فاز|فائز\s+ب|نتيجة\s+(?:المباراة|الانتخابات|التصويت)/u,
    ],
  },
  {
    domain: 'files',
    confidence: 0.8,
    patterns: [
      /(?:افتح|اقرأ|أضف|عدّل|حرر|احذف|ارتب|نظّم)\s+(?:ال)?(?:ملف|ملفات|مجلد)/u,
      /\b(?:open|read|edit|delete|organize)\s+(?:the\s+)?(?:file|files|folder|directory)\b/iu,
      /(?:打开|读取|编辑|删除)\s*(?:文件|文件夹)/u,
      /في\s+مساحة\s+العمل|\b(?:in\s+)?(?:the\s+)?workspace\b/iu,
    ],
  },
  {
    domain: 'data',
    confidence: 0.75,
    patterns: [
      /(?:احسب|حسب|حسبها|إحصاء|حلل|حلّل|تحليل)\s+(?:هذا|هذه|لي)?\s*(?:ال)?(?:بيانات|جدول|أرقام|متوسط|مجموع|نسبة)/u,
      /\b(?:calculate|compute|analyze)\s+(?:the\s+)?(?:data|numbers|average|sum|percentage|table)\b/iu,
      /(?:计算|分析|统计)\s*\S{0,6}?(?:数据|数字|平均值|总和)/u,
      /(?:ارسم|رسم)\s+(?:\S+\s+)?(?:بياني|مخطط)/u,
      /\b(?:plot|chart|graph)\b/iu,
    ],
  },
  {
    domain: 'time',
    confidence: 0.7,
    patterns: [
      /(?:كم\s+الساعة|ما\s+هو\s+التاريخ|التاريخ\s+اليوم|الوقت\s+الآن)/u,
      /\bwhat(?:'s|\s+is)\s+the\s+(?:time|date)\s+(?:now|today)\b/iu,
      /(?:现在几点|今天几号)/u,
    ],
  },
]

/** تصنيف نية الشات: أقوى قاعدة مطابقة تفوز (حتمي بالترتيب) */
export const classifyChatIntent = (text: string): ChatIntent => {
  const input = (text ?? '').trim()
  if (input.length < 4) {
    return { needTools: false, domain: null, confidence: 0 }
  }
  let best: { domain: ChatIntentDomain; confidence: number } | null = null
  for (const rule of RULES) {
    for (const re of rule.patterns) {
      if (re.test(input)) {
        if (!best || rule.confidence > best.confidence) {
          best = { domain: rule.domain, confidence: rule.confidence }
        }
        break
      }
    }
  }
  if (!best) {
    return { needTools: false, domain: null, confidence: 0 }
  }
  return { needTools: true, domain: best.domain, confidence: best.confidence }
}
