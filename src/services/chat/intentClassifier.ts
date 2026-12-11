export type ChatIntentDomain = 'code' | 'web' | 'files' | 'data' | 'time'

export type ChatIntent = {
  needTools: boolean
  domain: ChatIntentDomain | null
  confidence: number
}

type DomainRule = {
  domain: ChatIntentDomain
  /** إشارات قوية (عربية/إنجليزية/صينية) — كلها نواة أدوات موجودة فعلًا */
  patterns: RegExp[]
  confidence: number
}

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
    domain: 'web',
    confidence: 0.7,
    patterns: [
      /[اأإ]بحث(?:ي|وا|واي)?\s+(?:عن|على|في|مع|فيها|عنه)?\s*\S/u,
      /دور\s+ع(?:ن|لى)\s+\S/u,
      // English: bare search verb + any object
      /\b(?:search|google|look\s?up|find\s+out)\b\s+(?:about|for|on|up)?\s*\S/iu,
      /\b(?:new|newest|latest|current)\b[^.\n]{0,40}\b(?:models?|versions?|releases?|updates?|chatbots?|phones?|gpt|gemini|claude|llm)\b/iu,
      /أحدث\s+(?:موديل|موديلات|نسخة|إصدار|تحديث)|آخر\s+(?:تحديث|إصدار)/u,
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

// ---------------------------------------------------------------------------
// مصنّف نية تسليم ملف/منتج (انتقل من tools/toolContract القديم — الجولة v1.0):
// يحدد إن كان الطلب يطلب صناعة عنصر قابل للتسليم، لتفعيل أدوات الكتابة في الشات.
// ---------------------------------------------------------------------------
export type ArtifactIntentSignals = {
  verb: boolean
  noun: boolean
  fileExtension: boolean
  explicitDelivery: boolean
  negated: boolean
  interrogative: boolean
}

export type ArtifactIntentResult = {
  intent: boolean
  confidence: number
  signals: ArtifactIntentSignals
  matched?: string[]
}

const ARTIFACT_VERBS: readonly string[] = [
  'create', 'build', 'make', 'write', 'generate', 'design', 'produce',
  'implement', 'develop', 'save', 'export', 'prepare', 'draft',
  'code', 'ship', 'scaffold', 'set up', 'add',
  'edit', 'modify', 'change', 'update', 'fix', 'refactor', 'improve', 'extend',
  'complete', 'continue', 'patch', 'revise', 'rename', 'replace', 'remove',
  'delete', 'optimize', 'adjust', 'correct', 'enhance', 'amend', 'finish',
  'أنشئ', 'انشئ', 'اصنع', 'صمم', 'اكتب', 'اعمل', 'احفظ', 'بني', 'أنشِي', 'ابنِ', 'ابن', 'طلّع', 'طلع لي', 'جهّز', 'جهز',
  'عدّل', 'عدل ', 'عدّلي', 'غيّر', 'غير ', 'غيّري', 'بدّل', 'بدل ', 'حدّث', 'حدث ', 'أصلح', 'اصلح', 'صلح ',
  'صحّح', 'صحح ', 'كمّل', 'كمل ', 'أكمل', 'اكمل', 'استمر', 'تابع', 'حسّن', 'حسن ', 'وسّع', 'وسع ',
  'أضف', 'اضف', 'ضيف', 'احذف', 'شيل', 'أعد ', 'اعد ', 'خلّص', 'نمّي', 'ظبّط', 'ظبط',
  '创建', '建立', '生成', '制作', '製作', '编写', '編寫', '写一', '做一', '新建', '帮我做', '帮我写', '写个', '做个', '搭一个', '开发', '開發',
  '修改', '编辑', '更改', '更新', '修复', '修补', '继续', '接着做', '接着改', '完善', '优化', '重构', '删除', '移除', '添加', '改进', '补全', '调整', '改正',
]

const ARTIFACT_NOUNS: readonly string[] = [
  'html', 'web page', 'webpage', 'website', 'landing page', 'site', 'page',
  'app', 'application', 'dashboard', 'widget', 'game', 'component',
  'file', 'document', 'report', 'presentation', 'slides', 'slide deck', 'resume', 'cv',
  'spreadsheet', 'csv', 'json file', 'script', 'program', 'project', 'form',
  'tool', 'cli', 'api', 'library', 'package', 'template', 'workflow',
  'code', 'function', 'component', 'style', 'layout', 'theme', 'config',
  'title', 'heading', 'color', 'text', 'label', 'background', 'icon', 'logo',
  'button', 'section', 'navbar', 'footer', 'menu', 'banner', 'hero',
  'scene', '3d', 'animation', 'visualization',
  'مشهد', 'أنيميشن', '场景', '动画',
  'صفحة', 'موقع', 'تطبيق', 'ملف', 'تقرير', 'عرض تقديمي', 'سيرة', 'لعبة', 'نموذج', 'أداة', 'اداة', 'سكربت', 'برنامج', 'مشروع', 'واجهة', 'قالب',
  'كود', 'نسخه', 'نسخة', 'دالة', 'تنسيق', 'سمة', 'ثيم', 'تصميم',
  'عنوان', 'نص', 'لون', 'خلفية', 'زر', 'قسم', 'شعار', 'أيقونة', 'ايقونة', 'تذييل', 'قائمة',
  '网页', '页面', '网站', '应用', '文件', '报告', '简历', '幻灯片', '表格', '游戏', '表单', '工具', '脚本', '程序', '项目', '模板', '组件', '主页', '个人主页', '落地页', '控制台',
  '代码', '样式', '标题', '函数', '配置', '颜色', '文字', '按钮', '背景', '图标', '布局',
]

const FILE_EXTENSION_RE = /\.(?:html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cpp|cs|rb|php|swift|kt|sh|sql|md|json|ya?ml|xml|csv|txt|ipynb|vue|svelte)\b/i

const EXPLICIT_DELIVERY: readonly string[] = [
  'save it as', 'save as', 'as a file', 'as an html', 'in a file', 'into a file', 'write it to', 'write to file',
  'deliver the file', 'create the file', 'in one file', 'single file', 'one html file',
  'في ملف', 'احفظه في', 'اكتبه في ملف', 'أنشئ ملف', 'سلمني ملف',
  '保存为文件', '写入文件', '输出为文件', '存成文件', '保存为', '输出成',
]

const NON_ARTIFACT_LEADS: readonly string[] = [
  'what is', 'what are', 'what does', 'how does', 'how do', 'how to', 'how can i',
  'explain', 'difference between', 'tell me about', 'why is', 'why does', 'who is',
  'when did', 'where is', 'can you explain', 'is there', 'are there',
  'ما هو', 'ما هي', 'ما معنى', 'شرح', 'لماذا', 'كيف يعمل', 'كيف أتعلم', 'اشرح', ' ما الفرق',
  '什么是', '是什么', '解释', '为什么', '怎么用', '如何使用', '介绍一下', '区别',
]

const NEGATION_MARKERS: readonly string[] = [
  "don't", 'do not', "doesn't", 'does not', 'no need', 'without', 'instead of', 'rather than',
  "isn't", 'is not', 'never', 'stop',
  'لا ', 'بدون', 'بدل', 'بدلاً من', 'ليس', 'لا داعي',
  '不要', '不用', '别', '无需', '而不是', '不必',
]

export const ARTIFACT_INTENT_THRESHOLD = 0.5

export const classifyArtifactIntentDetailed = (question: string): ArtifactIntentResult => {
  const raw = question.toLowerCase()
  const haystack = raw.replace(/\s+/g, ' ')
  const signals: ArtifactIntentSignals = {
    verb: false,
    noun: false,
    fileExtension: false,
    explicitDelivery: false,
    negated: false,
    interrogative: false,
  }
  const matched: string[] = []
  let verbAt = -1
  let verbText = ''
  for (const verb of ARTIFACT_VERBS) {
    const found = haystack.indexOf(verb)
    if (found >= 0 && (verbAt < 0 || found < verbAt)) {
      verbAt = found
      verbText = verb
    }
  }
  if (verbAt >= 0) {
    signals.verb = true
    matched.push(`verb:${verbText}`)
    const window = haystack.slice(Math.max(0, verbAt - 30), verbAt + verbText.length)
    signals.negated = NEGATION_MARKERS.some((marker) => window.includes(marker))
  }
  let nounAt = -1
  let nounText = ''
  for (const noun of ARTIFACT_NOUNS) {
    const found = haystack.indexOf(noun)
    if (found >= 0 && (nounAt < 0 || found < nounAt)) {
      nounAt = found
      nounText = noun
    }
  }
  if (nounAt >= 0) {
    signals.noun = true
    matched.push(`noun:${nounText}`)
  }
  const extensionMatch = FILE_EXTENSION_RE.exec(haystack)
  if (extensionMatch) {
    signals.fileExtension = true
    matched.push(`ext:${extensionMatch[0]}`)
  }
  for (const phrase of EXPLICIT_DELIVERY) {
    if (haystack.includes(phrase)) {
      signals.explicitDelivery = true
      matched.push(`delivery:${phrase}`)
      break
    }
  }
  const lead = haystack.slice(0, 40)
  signals.interrogative = NON_ARTIFACT_LEADS.some((leadSignal) => lead.includes(leadSignal))

  let confidence = 0
  if (signals.fileExtension) confidence += 0.45
  if (signals.explicitDelivery) confidence += 0.45
  if (signals.verb) confidence += 0.2
  if (signals.noun) confidence += 0.2
  if (signals.verb && signals.noun && verbAt >= 0 && nounAt >= 0 && Math.abs(nounAt - verbAt) <= 80) {
    confidence += 0.15
  }
  if (signals.negated) confidence -= 0.5
  if (signals.interrogative) confidence -= 0.3
  confidence = Math.max(0, Math.min(1, confidence))
  const intent = confidence >= ARTIFACT_INTENT_THRESHOLD && !signals.negated
  return {
    intent,
    confidence: Math.round(confidence * 100) / 100,
    signals,
    ...(matched.length > 0 ? { matched } : {}),
  }
}

export const classifyArtifactIntent = (question: string): boolean =>
  classifyArtifactIntentDetailed(question).intent
