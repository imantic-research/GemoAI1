export type EngineChoice = 'chat' | 'agent'

/** وضع الجلسة المخزّن: 'auto' = القرار لكل طلب (الافتراضي)؛ chat/agent للأوامر الصريحة */
export type EngineMode = 'auto' | EngineChoice

/** الأمر الصريح بكتابة المستخدم: يفرض الوكيل لهذه الجولة فقط */
const EXPLICIT_AGENT_COMMAND = /@(?:agent|tools?|3d)\b/i

const ACTION_VERB =
  /\b(?:create|build|make|write|edit|modify|update|refactor|fix|implement|add|remove|delete|rename|move|convert|extract|generate|download|upload|install|run|execute|deploy|debug|analy[sz]e|summari[sz]e|translate|scrape|browse|open|fetch|inspect|review|scan|monitor|schedule|automate|publish|export|import|zip|unzip|parse|compile|optimi[sz]e|compare|find|search)\b/i

const ACTION_VERB_AR =
  /(?:^|[\s،,.!؟?])(?:اعمل|أعمل|انشئ|أنشئ|انشي|سوي|سوّي|عدّل|عدل|أصلح|اصلح|صلح|برمج|نفّذ|نفذ|شغّل|شغل|حمّل|حمل|نزّل|نزل|ثبّت|ثبت|أضف|اضف|احذف|امسح|انقل|حوّل|حول|استخرج|صدّر|صدر|ارفع|انشر|اختبر|افحص|حلّل|حلل|لخّص|لخص|ابحث|افتح|اقرأ|اقرا|اجلب|راجع|رتّب|رتب|قارن|خطّط|خطط|أنشئ|اكتب|احسب|دمج|قسّم|قسّم)/

const ACTION_VERB_ZH =
  /(?:帮我|请|给我)?(?:创建|新建|生成|修改|修复|重构|实现|添加|删除|重命名|移动|转换|提取|下载|上传|安装|运行|执行|部署|调试|分析|总结|翻译|抓取|打开|获取|检查|审查|扫描|监控|安排|自动化|发布|导出|导入|压缩|解压|解析|编译|优化|比较|查找|搜索)/

const ACTION_OBJECT =
  /\b(?:file|files|folder|directory|project|app|application|website|site|page|code|repo|repository|script|component|function|api|database|pdf|docx?|pptx?|xlsx?|csv|json|image|photo|video|zip|link|url|table|chart|report|deck|slides?)\b/i

const ACTION_OBJECT_AR =
  /(?:ملف|ملفات|مجلد|مشروع|تطبيق|موقع|صفحة|كود|ريبو|سكربت|مكوّن|دالة|واجهة|قاعدة\s*بيانات|جدول|تقرير|عرض|شرائح|صورة|فيديو|رابط|زيب|أكسل|وورد|بي\s*دي\s*إف)/

const ACTION_OBJECT_ZH = /(?:文件|文件夹|项目|应用|网站|页面|代码|仓库|脚本|组件|函数|接口|数据库|表格|图表|报告|幻灯片|图片|视频|链接|压缩包)/

/** الأدوات نفسها: ذكرها يعني أن الجولة تحتاج تنفيذًا لا شرحًا */
const TOOL_INTENT =
  /\b(?:deep\s*research|web\s*search|cite|citations?|sources?|references?|scrape|screenshot|browser|terminal|shell|git|commit|push|deploy|npm|pip|curl|api\s*call)\b/i

const TOOL_INTENT_AR = /(?:بحث\s*عميق|مصادر|مراجع|اقتباس|سكرين\s*شوت|متصفح|تيرمنال|جيت|كوميت|ديبلوي|كورل)/

/** شرح/تعريف: يرجّح المحادثة إلا إذا وُجدت إشارة تنفيذ */
const EXPLAIN_INTENT =
  /^(?:\s*(?:what|who|why|when|where|which|how|explain|define|describe|tell me about|ما|ماذا|لماذا|ليش|كيف|من هو|من هي|متى|أين|اين|هل|اشرح|فسّر|فسر|عرّف|وضّح)\b)/i

/** لغة برمجية أو امتداد ملف داخل النص: طلب بناء/تعديل لا سؤال */
const CODE_OR_PATH = /```|(?:^|\s)[\w./-]+\.(?:tsx?|jsx?|mjs|cjs|py|rs|go|java|kt|swift|php|rb|html?|css|scss|json|ya?ml|toml|sql|sh|md|txt|csv)\b/i

const URL_IN_TEXT = /https?:\/\/[^\s]+/i

const MAX_SCAN_CHARS = 4000

export type EngineIntent = {
  mode: EngineChoice
  /** مجموع الأوزان (سالب = محادثة) */
  score: number
  /** أسباب القرار — تُبَثّ للتشخيص، لا تُعرض كأنها تفكير الموديل */
  reasons: string[]
}

export const classifyEngineIntent = (text: string): EngineIntent => {
  const raw = typeof text === 'string' ? text.slice(0, MAX_SCAN_CHARS) : ''
  const trimmed = raw.trim()
  const reasons: string[] = []
  if (!trimmed) {
    return { mode: 'chat', score: 0, reasons: ['empty'] }
  }

  let score = 0
  const add = (weight: number, reason: string) => {
    score += weight
    reasons.push(`${reason}${weight > 0 ? '+' : ''}${weight}`)
  }

  if (CODE_OR_PATH.test(trimmed)) {
    add(3, 'code-or-path')
  }
  if (ACTION_VERB.test(trimmed) || ACTION_VERB_AR.test(trimmed) || ACTION_VERB_ZH.test(trimmed)) {
    add(2, 'action-verb')
  }
  if (
    ACTION_OBJECT.test(trimmed) ||
    ACTION_OBJECT_AR.test(trimmed) ||
    ACTION_OBJECT_ZH.test(trimmed)
  ) {
    add(2, 'action-object')
  }
  if (TOOL_INTENT.test(trimmed) || TOOL_INTENT_AR.test(trimmed)) {
    add(2, 'tool-intent')
  }
  if (URL_IN_TEXT.test(trimmed)) {
    add(1, 'has-url')
  }
  if (EXPLAIN_INTENT.test(trimmed)) {
    add(-2, 'explain-intent')
  }
  if (trimmed.length <= 12 && score < 3) {
    return { mode: 'chat', score, reasons: [...reasons, 'too-short'] }
  }
  if (/[?？]\s*$/.test(trimmed) && score <= 0) {
    return { mode: 'chat', score, reasons: [...reasons, 'question'] }
  }

  const mode: EngineChoice = score >= 3 ? 'agent' : 'chat'
  return { mode, score, reasons }
}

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
  return classifyEngineIntent(text).mode
}
