/**
 * Response-shape detection: decides how deep this turn's answer should be.
 * Pure and deterministic so it can be unit-tested and reused by the composer.
 */
import type { ResponseShape } from './modules.js'

const TECHNICAL_RE = new RegExp(
  [
    '```',
    '\\b(?:error|bug|fix|debug|stack ?trace|exception|code|function|api|refactor|compile|typescript|javascript|python|sql|html|css|regex|npm|deploy)\\b',
    '(?:كود|برمج|برمجة|خطأ|أخطاء|اصلاح|إصلاح|صلح|صحح|دالة|سكربت|سكريبت|مكتبة|تثبيت|ديبلوي|نشر|رفع|كمبايل)',
    '(代码|报错|修复|函数|脚本|部署|编译)',
  ].join('|'),
  'i'
)

const DETAILED_RE = new RegExp(
  [
    '\\b(?:explain|how|why|implement|build|create|compare|design|plan|analy[sz]e|summar|write|draft|review)\\b',
    '(اشرح|أشرح|كيف|لماذا|ليش|قارن|حلل|حلّل|صمم|صمّم|خطط|خطة|اكتب|لخص|تلخيص|راجع|حسّن|حسن)',
    '(解释|为什么|如何|比较|设计|计划|总结|编写)',
  ].join('|'),
  'i'
)

const SIMPLE_RE = new RegExp(
  [
    '^(?:hi|hey|hello|thanks|thank you|ok|okay|salam|salaam|good morning|good night)\\b',
    '^(?:هلا|هلا بك|مرحبا|مرحباً|السلام عليكم|سلام|صباح الخير|مساء الخير|شكرا|شكراً|مشكور|يعطيك العافية|تمام|اوكي|أوكي|طيب)\\b',
    '^(?:你好|谢谢|在吗)',
  ].join('|'),
  'i'
)

/**
 * Shape of the answer for this turn.
 * Technical wins over detailed; a genuinely short social message stays simple.
 * Length alone never promotes a message to detailed - the ask does.
 */
export const detectResponseShape = (content: string): ResponseShape => {
  const text = (content ?? '').trim()
  if (text.length === 0) {
    return 'simple'
  }
  if (TECHNICAL_RE.test(text)) {
    return 'technical'
  }
  if (DETAILED_RE.test(text)) {
    return 'detailed'
  }
  if (SIMPLE_RE.test(text) || text.length < 50) {
    return 'simple'
  }
  return 'detailed'
}
