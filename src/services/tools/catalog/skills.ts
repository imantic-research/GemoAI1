/**
 * Gemo Tools v2 — كتالوج أدوات مهارات البنك (skill_save / skill_list).
 * ميزة تطبيق قائمة (Skill Bank) — أُبقيت لأنها موصولة فعليًا بالواجهة.
 */

import { saveSkill, listSkills } from '../skills.js'
import { useEngineSettings } from '../engineSettings.js'
import type { GemoToolDefinition, ToolExecuteResult } from '../core/types.js'

const asText = (value: unknown): string => (typeof value === 'string' ? value : '')

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []

const fail = (summary: string, output: string): ToolExecuteResult => ({
  ok: false,
  summary,
  output,
  reason: 'aborted',
})

const skillSaveTool: GemoToolDefinition = {
  name: 'skill_save',
  category: 'skills',
  description:
    'Distill a reusable playbook into the Skill Bank after a non-trivial task or a hard-won fix. The engine diffs it against existing skills: similar ones are UPDATED in place (version +1, steps merged) — never duplicated. Only genuinely repeatable methods; trivial tasks need no skill.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Short skill name, 3-60 chars', minLength: 3, maxLength: 60 },
      description: { type: 'string', description: 'What problem this skill solves, 10-300 chars', minLength: 10, maxLength: 300 },
      triggers: { type: 'array', items: { type: 'string' }, description: 'Lowercase keywords that should activate this skill (max 12)' },
      steps: { type: 'array', items: { type: 'string' }, description: '2-10 concrete imperative steps of the proven method', minItems: 2, maxItems: 10 },
      tools: { type: 'array', items: { type: 'string' }, description: 'Tool names the recipe relies on, e.g. ["image_generate"]' },
    },
    required: ['name', 'description', 'steps'],
  },
  execute: async (input) => {
    if (!useEngineSettings.getState().skillEvolution) {
      return fail(
        'Auto-learn from chats disabled',
        'The user turned Auto-learn from chats off in settings. Do not call skill_save; finish the task without persisting skills.'
      )
    }
    const result = saveSkill({
      name: asText(input.name),
      description: asText(input.description),
      triggers: asStringArray(input.triggers),
      steps: asStringArray(input.steps),
      tools: asStringArray(input.tools),
    })
    if (!result.ok) {
      return fail('Skill rejected', `skill_save failed: ${result.error}. ${result.issues.join('; ')}`)
    }
    if (result.action === 'created') {
      return {
        ok: true,
        summary: `Skill created: ${result.skill.name}`,
        output: `Skill "${result.skill.name}" created (v1) with ${result.skill.steps.length} steps. It will be auto-injected when a future task matches its triggers.`,
      }
    }
    const { skill, diff } = result
    return {
      ok: true,
      summary: `Skill updated: ${skill.name} → v${skill.version}`,
      output: [
        `Similar skill "${skill.name}" already existed — updated it in place (diff, no duplicate): v${skill.version - 1} → v${skill.version}.`,
        `Kept ${diff.keptSteps} existing step(s); added ${diff.addedSteps.length} new step(s).`,
        diff.addedTools.length > 0 ? `New tools folded in: ${diff.addedTools.join(', ')}.` : null,
      ]
        .filter((line) => line !== null)
        .join('\n'),
    }
  },
  risk: 'readonly',
  timeoutMs: 3_000,
  parallelSafe: true,
  retryOnTransient: false,
  settingsKey: 'skill_save',
  maxCallsPerTurn: 3,
}

const skillListTool: GemoToolDefinition = {
  name: 'skill_list',
  category: 'skills',
  description:
    'List the skills currently distilled in the Skill Bank (name, version, uses, description). Use it to check what is already known before creating a similar skill — update an existing one with skill_save instead of duplicating.',
  parameters: { type: 'object', properties: {}, required: [] },
  execute: async () => {
    const skills = listSkills()
    if (skills.length === 0) {
      return {
        ok: true,
        summary: 'Skill bank empty',
        output: 'No skills distilled yet. After a non-trivial success or a hard-won fix, call skill_save to capture the method.',
      }
    }
    return {
      ok: true,
      summary: `${skills.length} skill(s)`,
      output: [
        `Skill Bank (${skills.length}):`,
        ...skills.map(
          (skill, index) => `[${index + 1}] ${skill.name} (v${skill.version}, used ${skill.uses}×) — ${skill.description}`
        ),
      ].join('\n'),
    }
  },
  risk: 'readonly',
  timeoutMs: 3_000,
  parallelSafe: true,
  retryOnTransient: false,
  settingsKey: 'skill_list',
  maxCallsPerTurn: 2,
}

export const toolFacts: readonly GemoToolDefinition[] = [skillSaveTool, skillListTool]
