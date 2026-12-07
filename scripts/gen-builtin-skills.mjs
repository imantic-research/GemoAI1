/**
 * gen-builtin-skills.mjs — v1.59.0
 * يولّد مكتبة المهارات الحقيقية (builtinSkillLibrary.ts) من مستودعات SKILL.md
 * الحقيقية على GitHub:
 *   - anthropics/skills (المهارات الرسمية لـ Anthropic)
 *   - obra/superpowers (مهارات هندسة البرمجيات المجتمعية)
 *
 * لكل مهارة:
 *   id   = skill-<folder>
 *   name = اسم مقروء من اسم المجلد
 *   description = وصف الـ frontmatter الحقيقي
 *   prompt = وصف + جسم SKILL.md كاملًا (سقف 12000 حرف مع إشارة مصدر صادقة)
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SOURCES = [
  { root: '/tmp/skills-src/skills', label: 'anthropics/skills', urlBase: 'https://github.com/anthropics/skills/tree/main/skills/' },
  { root: '/tmp/superpowers/skills', label: 'obra/superpowers', urlBase: 'https://github.com/obra/superpowers/tree/main/skills/' },
]

const PROMPT_CAP = 12_000

const CATEGORY_OF = {
  'academy-guide': 'learning',
  'algorithmic-art': 'dev',
  'brand-guidelines': 'custom',
  'canvas-design': 'custom',
  'claude-api': 'dev',
  'discernment-nudge': 'analysis',
  'doc-coauthoring': 'writing',
  docx: 'writing',
  'frontend-design': 'dev',
  'internal-comms': 'writing',
  'mcp-builder': 'dev',
  pdf: 'writing',
  pptx: 'writing',
  'skill-creator': 'dev',
  'slack-gif-creator': 'dev',
  'theme-factory': 'dev',
  'web-artifacts-builder': 'dev',
  'webapp-testing': 'dev',
  xlsx: 'writing',
  brainstorming: 'dev',
  'systematic-debugging': 'dev',
  'test-driven-development': 'dev',
  'writing-plans': 'dev',
  'verification-before-completion': 'dev',
  'requesting-code-review': 'dev',
  'executing-plans': 'dev',
  'using-git-worktrees': 'dev',
  'dispatching-parallel-agents': 'dev',
  'writing-skills': 'dev',
}

const titleCase = (slug) =>
  slug
    .split('-')
    .map((word) => {
      const keep = { api: 'API', mcp: 'MCP', pdf: 'PDF', docx: 'DOCX', pptx: 'PPTX', xlsx: 'XLSX', ui: 'UI' }
      if (keep[word]) {
        return keep[word]
      }
      if (/^\d/.test(word)) {
        return word
      }
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')

/** إزالة تعليقات HTML الكبيرة وترينينق-الفراغات (تنظيف خفيف لا يغيّر المعنى) */
const tidyBody = (body) =>
  body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** description：支持单行 / 折叠多行 / 块标量（| 与 >，含 +- chomping），剥掉所有 YAML 标记 */
const parseDescription = (fm) => {
  const lines = fm.split(/\r?\n/)
  const start = lines.findIndex((line) => /^description:\s*(#.*)?$/.test(line.trimEnd()) || /^description:\s+\S/.test(line))
  if (start === -1) {
    return ''
  }
  const inline = lines[start].replace(/^description:\s*/, '').trim()
  const isMarker = (value) => /^[|>][+-]?$/.test(value)
  const collected = []
  if (inline && !isMarker(inline)) {
    collected.push(inline)
    // 单行（或未闭合的折叠标量）：继续吃比首行缩进更深的行，直到下一个 key
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (/^[a-zA-Z_-]+:\s/.test(line) || /^[a-zA-Z_-]+:$/.test(line.trim())) {
        break
      }
      const trimmed = line.trim()
      if (trimmed.length > 0) {
        collected.push(trimmed)
      }
    }
  } else {
    // 块标量（| / > / |- / >- 或 inline 只有引号起始的多行）：吃所有缩进行
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (line.trim().length === 0) {
        continue
      }
      if (!/^\s/.test(line)) {
        break
      }
      collected.push(line.trim())
    }
  }
  return collected.join(' ').replace(/^["']|["']$/g, '').trim()
}

const parseFrontmatter = (raw) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw)
  if (!match) {
    return { description: '', body: raw }
  }
  const [, fm, body] = match
  const description = parseDescription(fm)
  return { description, body }
}

const skills = []
for (const source of SOURCES) {
  let folders = []
  try {
    folders = readdirSync(source.root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    continue
  }
  for (const folder of folders) {
    if (!(folder in CATEGORY_OF)) {
      continue
    }
    const path = join(source.root, folder, 'SKILL.md')
    let raw
    try {
      raw = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const { description, body } = parseFrontmatter(raw)
    if (!description) {
      continue
    }
    let promptBody = tidyBody(body)
    let truncated = false
    if (promptBody.length > PROMPT_CAP) {
      promptBody = `${promptBody.slice(0, PROMPT_CAP)}\n\n[Full SKILL.md truncated at ${PROMPT_CAP} chars — read the complete skill at ${source.urlBase}${folder}]`
      truncated = true
    }
    const prompt = `${description}\n\n${promptBody}`.trim()
    skills.push({
      id: `skill-${folder}`,
      name: titleCase(folder),
      description,
      category: CATEGORY_OF[folder],
      prompt,
      truncated,
      chars: prompt.length,
      source: source.label,
    })
  }
}

const asJsString = (value) => JSON.stringify(value)

const blocks = skills.map((skill) => {
  const header = `  {\n    id: ${asJsString(skill.id)},\n    name: ${asJsString(skill.name)},\n    category: ${asJsString(skill.category)},`
  const prompt = skill.prompt
    .split('\n')
    .map((line) => `      ${JSON.stringify(line)},`)
    .join('\n')
  return `${header}\n    prompt: [\n${prompt}\n    ].join('\\n'),\n    enabled: false,\n    builtIn: true,\n    createdAt: 0,\n  },`
})

const file = `import type { Skill } from './store.js'

/**
 * مكتبة المهارات المدمجة الحقيقية (v1.59.0 — أمر المستخدم «جيب سكيلز صح من مواقع»):
 * كل مهارة هنا هي SKILL.md حقيقية بنصها الكامل من مستودعات GitHub عامة:
 *   - anthropics/skills — المهارات الرسمية من Anthropic (${skills.filter((s) => s.source === 'anthropics/skills').length} مهارة)
 *   - obra/superpowers — مهارات هندسة البرمجيات المجتمعية (${skills.filter((s) => s.source === 'obra/superpowers').length} مهارات)
 * الملف مولَّد آليًّا (scripts/gen-builtin-skills.mjs) — لا تحرّره يدويًّا.
 * حقول Skill متوافقة مع services/integrations/store.ts (Skill type)؛
 * الحقن في system prompt يبقى مع سقف الميزانية نفسه (getSkillPrompt).
 */

export type BuiltinSkillSeed = Pick<Skill, 'id' | 'name' | 'category' | 'prompt' | 'enabled' | 'builtIn' | 'createdAt'>

export const BUILTIN_SKILL_LIBRARY: BuiltinSkillSeed[] = [
${blocks.join('\n')}
]
`

writeFileSync('/home/z/my-project/gemo-chat/src/services/integrations/builtinSkillLibrary.ts', file)
console.log(`generated ${skills.length} skills:`)
for (const skill of skills) {
  console.log(`  ${skill.id.padEnd(38)} ${String(skill.chars).padStart(6)} chars  ${skill.truncated ? '(truncated)' : ''}`)
}
