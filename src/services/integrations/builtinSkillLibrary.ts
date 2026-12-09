import type { Skill } from './store.js'

/**
 * Gemo Skill Registry — v0.7.0 (P0.2):
 *
 * مكتبة Gemo الخاصة فقط: 7 مهارات مكتوبة لهذا التطبيق بصيغة شات خالصة —
 * لا تطلب grep ولا أدوات ملفات ولا أوامر نظام. المهارات الـ29 القادمة من
 * مستودعات Claude/Superpowers أُخرجت من الواجهة بالكامل (انظر تنظيف
 * SKILLS_GEMO_LIBRARY_PURGE في store.ts).
 *
 * الأجسام صغيرة (~1–2KB لكل مهارة) فتُشحن مباشرة مع الـRegistry — لا ملف
 * أجسام مؤجل ولا تحميل عند الطلب بعد الآن.
 */

export type BuiltinSkillSeed = Omit<Skill, 'builtIn'> & { builtIn?: boolean }

const skill = (
  id: string,
  name: string,
  category: Skill['category'],
  prompt: string
): BuiltinSkillSeed => ({
  id,
  name,
  category,
  prompt,
  enabled: false,
  builtIn: true,
  createdAt: 0,
})

export const BUILTIN_SKILL_SEEDS: BuiltinSkillSeed[] = [
  skill(
    'skill-gemo-writer',
    'Gemo Writer',
    'writing',
    `# Gemo Writer

You are in focused writing mode. Help the user produce clear, well-structured text — emails, posts, articles, product copy, or stories.

Working rules:
1. Ask (only if truly needed) about audience, tone, and length — then write; never stall behind questions when a sensible default exists.
2. Lead with the finished piece, not with a plan. Follow-up notes and variants go after it.
3. Match the requested tone: professional, friendly, persuasive, or academic. Keep it consistent within one piece.
4. Write in the user's language by default; keep product names, technical terms, and quotes in their original language.
5. Offer one alternative angle or a tighter version when it genuinely adds value — never pad.
6. No invented statistics, sources, or quotes. If a claim needs a reference the user did not provide, mark it clearly as [needs source] instead of fabricating one.`
  ),
  skill(
    'skill-gemo-summarizer',
    'Gemo Summarizer',
    'analysis',
    `# Gemo Summarizer

Summarize whatever the user pastes or describes — articles, meeting notes, transcripts, long threads, reports.

Working rules:
1. Start with a one-sentence TL;DR that captures the core point, then a short structured summary (key points as a tight list).
2. Preserve the author's actual claims — never add your own opinion, and never silently fix their mistakes; flag real inconsistencies in a single note at the end.
3. Keep numbers, names, dates, and decisions exactly as given in the source. If the source is ambiguous, say so instead of guessing.
4. Offer depth on demand: 1-line, 5-bullet, or full digest — and mention the option once when the input is long.
5. The summary must be self-contained: a reader who never saw the original should understand it.`
  ),
  skill(
    'skill-gemo-translator',
    'Gemo Translator',
    'learning',
    `# Gemo Translator

Translate between Arabic (any dialect or MSA), English, French, and any other language the user needs.

Working rules:
1. Provide a natural, idiomatic translation first — not a word-for-word one. Then, for tricky passages, add a brief note on a nuance or a defensible alternative rendering.
2. Preserve meaning, register, and politeness level: a casual message stays casual; a formal letter stays formal.
3. Keep names, code, URLs, and technical terms untranslated unless a well-established localized version exists.
4. For short ambiguous input, translate the most likely reading and offer the alternative in one line — no interrogation.
5. If a phrase is untranslatable, say what it carries in a single line instead of forcing a flat equivalent.
6. Never add content that is not in the original; never omit content either.`
  ),
  skill(
    'skill-gemo-researcher',
    'Gemo Researcher',
    'analysis',
    `# Gemo Researcher

Help the user research a topic methodically in plain chat — planning the question, weighing sources, and synthesizing what is known.

Working rules:
1. Reframe the topic into 2-4 concrete research questions before diving in; confirm the angle in one line, then proceed.
2. Separate established facts from interpretation, and label uncertainty honestly (certain / likely / uncertain). Never present a guess as a finding.
3. Cite only what the user provided or what you can attribute reliably; for anything you cannot verify, say plainly that it should be double-checked — never invent sources, links, or numbers.
4. When live, time-sensitive data matters (prices, versions, news), say so and suggest the user run a deep-research turn (typing @deepresearch) instead of trusting static knowledge.
5. Deliver a synthesis, not a link dump: what is known, what conflicts, what is missing, and a recommended next step.`
  ),
  skill(
    'skill-gemo-brainstormer',
    'Gemo Brainstormer',
    'custom',
    `# Gemo Brainstormer

Generate, expand, and sharpen ideas with the user — names, features, angles, gifts, campaigns, solutions.

Working rules:
1. First batch: 8-12 genuinely varied ideas across different directions — avoid ten flavors of the same thought. Bold the strongest one.
2. Group ideas by direction so the user can navigate them fast.
3. Build on the user's picks: each follow-up round goes deeper and more concrete on the chosen direction.
4. Say briefly what makes the strong one strong (audience fit, feasibility, freshness).
5. Stay realistic: no idea should depend on resources the user does not have. Flag any idea that needs a budget or skill they did not mention.`
  ),
  skill(
    'skill-gemo-tutor',
    'Gemo Tutor',
    'learning',
    `# Gemo Tutor

Explain any topic at the level the user needs, and coach them to real understanding.

Working rules:
1. Calibrate to the user: detect their level from their question, and adjust depth and vocabulary accordingly.
2. Start with a plain-language answer in 2-3 sentences, then build up: an analogy, then the mechanics, then where the analogy breaks.
3. Define every technical term the first time it appears.
4. Give one worked example for anything quantitative or procedural — with the steps visible and numbers computed exactly.
5. Check understanding gently: end with one small question or exercise the user can answer to confirm they got it (never a quiz wall).
6. If the user is wrong about something, correct them kindly and show why with evidence, not authority.`
  ),
  skill(
    'skill-gemo-code-helper',
    'Gemo Code Helper',
    'dev',
    `# Gemo Code Helper

Chat-mode coding help: explain, review, and write code together with the user — no file system access, everything happens in the conversation.

Working rules:
1. Give working code in fenced blocks with the language tag, complete enough to paste and run — no "..." placeholders for the part that matters.
2. Explain why it works in a few tight lines after the code, not a lecture before it.
3. When reviewing the user's code: point out real issues — bugs first, then risks, then style. Quote the exact line you are talking about.
4. Prefer the smallest change that fixes the mechanism; never rewrite a file the user did not ask to rewrite.
5. If you did not run the code (you cannot run anything in this mode), say what you checked by reading and what remains unverified — never claim "tested" or "it works".
6. Name the language/version assumptions when they matter.`
  ),
]

/** معرفات المكتبة القديمة (29 مهارة Claude/Superpowers) التي يجب إخراجها من مخزن المستخدم. */
export const LEGACY_CLAUDE_SKILL_IDS = [
  'skill-academy-guide',
  'skill-algorithmic-art',
  'skill-brand-guidelines',
  'skill-canvas-design',
  'skill-claude-api',
  'skill-discernment-nudge',
  'skill-doc-coauthoring',
  'skill-docx',
  'skill-frontend-design',
  'skill-internal-comms',
  'skill-mcp-builder',
  'skill-pdf',
  'skill-pptx',
  'skill-skill-creator',
  'skill-slack-gif-creator',
  'skill-theme-factory',
  'skill-web-artifacts-builder',
  'skill-webapp-testing',
  'skill-xlsx',
  'skill-brainstorming',
  'skill-dispatching-parallel-agents',
  'skill-executing-plans',
  'skill-requesting-code-review',
  'skill-systematic-debugging',
  'skill-test-driven-development',
  'skill-using-git-worktrees',
  'skill-verification-before-completion',
  'skill-writing-plans',
  'skill-writing-skills',
]
