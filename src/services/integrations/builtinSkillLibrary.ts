import type { Skill } from './store.js'

/**
 * سجل المهارات المدمجة (Skill Registry) — الجولة 5:
 *   Metadata فقط هنا (خفيفة، تدخل الحزمة الابتدائية كي يظل سلوك القوائم/الترتيب فورياً)،
 *   أما أجسام الـprompt (الثقيلة ~300KB) ففي builtinSkillPromptBodies.ts وتُحمَّل
 *   على الطلب الأول فقط (فتح لوحة المهارات أو استعمالها) عبر loadBuiltinSkillPrompts:
 *     كاش بذاكرة + إعادة محاولة عند الفشل (الفشل يصفّر الكاش فيسمح بمحاولة لاحقة).
 *   لا يُحمل شيء مسبقاً عند فتح Chat — القياس أثبت أن 317.5KB كانت في الحزمة الابتدائية.
 *   سلوك الاختيار/الترتيب/النتائج كما هو: mergeBuiltin يتجاوز البذور بقيم المستخدم،
 *   وapplyBuiltinSkillPrompts لا يملأ إلا المهارات المدمجة الفارغة (لا يمس تعديلات المستخدم).
 */
export type BuiltinSkillSeed = Omit<Skill, 'prompt' | 'builtIn'> & { builtIn?: boolean }

export const BUILTIN_SKILL_SEEDS: BuiltinSkillSeed[] = [{"id":"skill-academy-guide","name":"Academy Guide","category":"learning","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-algorithmic-art","name":"Algorithmic Art","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-brand-guidelines","name":"Brand Guidelines","category":"custom","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-canvas-design","name":"Canvas Design","category":"custom","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-claude-api","name":"Claude API","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-discernment-nudge","name":"Discernment Nudge","category":"analysis","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-doc-coauthoring","name":"Doc Coauthoring","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-docx","name":"DOCX","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-frontend-design","name":"Frontend Design","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-internal-comms","name":"Internal Comms","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-mcp-builder","name":"MCP Builder","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-pdf","name":"PDF","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-pptx","name":"PPTX","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-skill-creator","name":"Skill Creator","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-slack-gif-creator","name":"Slack Gif Creator","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-theme-factory","name":"Theme Factory","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-web-artifacts-builder","name":"Web Artifacts Builder","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-webapp-testing","name":"Webapp Testing","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-xlsx","name":"XLSX","category":"writing","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-brainstorming","name":"Brainstorming","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-dispatching-parallel-agents","name":"Dispatching Parallel Agents","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-executing-plans","name":"Executing Plans","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-requesting-code-review","name":"Requesting Code Review","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-systematic-debugging","name":"Systematic Debugging","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-test-driven-development","name":"Test Driven Development","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-using-git-worktrees","name":"Using Git Worktrees","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-verification-before-completion","name":"Verification Before Completion","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-writing-plans","name":"Writing Plans","category":"dev","enabled":false,"builtIn":true,"createdAt":0},{"id":"skill-writing-skills","name":"Writing Skills","category":"dev","enabled":false,"builtIn":true,"createdAt":0}]

let promptsPromise: Promise<Record<string, string>> | null = null

export const loadBuiltinSkillPrompts = (): Promise<Record<string, string>> => {
  if (!promptsPromise) {
    promptsPromise = import('./builtinSkillPromptBodies.js')
      .then((module) => module.BUILTIN_SKILL_PROMPTS)
      .catch((error: unknown) => {
        // إعادة المحاولة: الفشل يصفّر الكاش فيُسمح بمحاولة عند الطلب القادم
        promptsPromise = null
        throw error
      })
  }
  return promptsPromise
}

/** تطابق نقية: تملأ prompt المدمجات الفارغة فقط — بلا لمس تعديلات المستخدم أو المهارات الخاصة */
export const applyBuiltinSkillPrompts = (
  skills: Skill[],
  prompts: Record<string, string>
): Skill[] =>
  skills.map((skill) =>
    skill.builtIn && !skill.prompt && typeof prompts[skill.id] === 'string' && prompts[skill.id].length > 0
      ? { ...skill, prompt: prompts[skill.id] }
      : skill
  )
