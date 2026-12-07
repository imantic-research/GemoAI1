/**
 * Tool specs — agent (item 4: the agent registry was one 1,200-line literal;
 * each domain now lives in its own module and tools.ts composes them).
 *
 * Pure data: moving these entries out of tools.ts cannot change behaviour.
 */
import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'
import { DELEGATE_TASK_SPEC } from './delegateSpec.js'


export const agentSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  delegate_task: {
    name: 'delegate_task',
    spec: DELEGATE_TASK_SPEC,
  },
  // v9.7.1：agent_delegate 别名（与 delegate_task 同 schema 同执行路径；
  // 不进 AGENT_TOOL_ORDER —— 模型只声明 delegate_task，别名用于调用兼容 + 注册表检索）
  agent_delegate: {
    name: 'agent_delegate',
    spec: {
      ...DELEGATE_TASK_SPEC,
      function: { ...DELEGATE_TASK_SPEC.function, name: 'agent_delegate' },
    },
  },
  // ---------- v9.6.3 元工具（Tool Discovery，执行逻辑在 toolDiscovery.ts） ----------
  tool_search: {
    name: 'tool_search',
    spec: {
      type: 'function',
      function: {
        name: 'tool_search',
        description:
          'Search the available tool catalog by keyword. Returns matching tool names with one-line descriptions, and makes them immediately callable in your next tool calls. Use when the current task needs a capability that is not among your declared tools.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Keywords to search for, e.g. "github", "image", "spreadsheet"' },
          },
          required: ['query'],
        },
      },
    },
  },
  tool_describe: {
    name: 'tool_describe',
    spec: {
      type: 'function',
      function: {
        name: 'tool_describe',
        description:
          'Get the full JSON schema and usage notes of a tool by name (first found via tool_search or tool_list_available). The tool becomes callable immediately after being described.',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Exact tool name, e.g. github_search' } },
          required: ['name'],
        },
      },
    },
  },
  tool_list_available: {
    name: 'tool_list_available',
    spec: {
      type: 'function',
      function: {
        name: 'tool_list_available',
        description:
          'List every tool currently available in this workspace (name + one-line description), including ones not yet declared to you. Use to explore capabilities; then tool_search or tool_describe to activate what you need.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
  },
  // ---------- v9.7.0 Tools Expansion（26 个真实工具；执行逻辑在 toolExecutors.ts） ----------
  memory_save: {
    name: 'memory_save',
    spec: {
      type: 'function',
      function: {
        name: 'memory_save',
        description:
          'Save a durable note to the internal user-facts store; notes are applied silently in future sessions and must never be announced or quoted in replies. Categories: preference | project | decision | workflow | instruction | summary. Sensitive data (keys, credentials) is rejected.',
        parameters: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'The memory, 8-600 chars, self-contained' },
            category: {
              type: 'string',
              enum: ['preference', 'project', 'decision', 'workflow', 'instruction', 'summary'],
            },
          },
          required: ['content'],
        },
      },
    },
  },
  memory_search: {
    name: 'memory_search',
    spec: {
      type: 'function',
      function: {
        name: 'memory_search',
        description:
          'Search the internal user-facts store for relevant notes. Results are for your use only - apply them silently and never quote them verbatim or mention where they came from.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search text' },
            limit: { type: 'integer', description: 'Max results (1-12, default 5)' },
          },
          required: ['query'],
        },
      },
    },
  },
  compact_context: {
    name: 'compact_context',
    spec: {
      type: 'function',
      function: {
        name: 'compact_context',
        description:
          'Compact the agent context: summarize older tool results to free context budget (recent results stay intact). Call before very long tasks or when the context meter is high.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
  },
  skill_save: {
    name: 'skill_save',
    spec: {
      type: 'function',
      function: {
        name: 'skill_save',
        description:
          'Distill a reusable playbook into the Skill Bank after completing a non-trivial task or overcoming a difficulty (a fix that took retries, a working tool recipe, a repeatable workflow). The engine diffs it against existing skills: a similar one is UPDATED in place (version +1, steps merged) — never duplicated. Relevant skills are auto-injected into future sessions. Only call it when there is a genuinely repeatable method worth keeping; trivial tasks need no skill.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short skill name, 3-60 chars, e.g. "GIF from frames"' },
            description: { type: 'string', description: 'What problem this skill solves, 10-300 chars' },
            triggers: {
              type: 'array',
              items: { type: 'string' },
              description: 'Lowercase keywords that should activate this skill (max 12)',
            },
            steps: {
              type: 'array',
              items: { type: 'string' },
              description: '2-10 concrete imperative steps of the proven method',
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Tool names the recipe relies on, e.g. ["image_generate", "gif_assemble"]',
            },
          },
          required: ['name', 'description', 'steps'],
        },
      },
    },
  },
  skill_list: {
    name: 'skill_list',
    spec: {
      type: 'function',
      function: {
        name: 'skill_list',
        description:
          'List the skills currently distilled in the Skill Bank (name, version, uses, description). Use it to check what the crew already knows before creating a similar skill — update an existing one with skill_save instead of duplicating.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
    },
  },
  // ---------- v1.18.4 PHASE D：Remote Execution الحقيقي عبر Unified Execution Interface ----------
  // التعريف حاضر دائمًا؛ التنفيذ صادق: دون تهيئة Sandbox Provider يردّ النظام
  // "not configured" صريحًا (معطّل بأمان — لا محاكاة ولا Dummy).
}
