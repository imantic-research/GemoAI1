import type { OpenAIToolSpec } from '../../../api/openai.js'

export const DELEGATE_TASK_SPEC: OpenAIToolSpec = {
  type: 'function' as const,
  function: {
    name: 'delegate_task',
    description:
      'Delegate a self-contained subtask to an independent specialist subagent with its own context and tool budget (alias: agent_delegate). Use to parallelize (research while coding, review after) or isolate focused work. Subagents cannot spawn further subagents. Issue multiple calls in the SAME round to run them in parallel. Returns status, steps/tools used, files delivered and the final report.',
    parameters: {
      type: 'object',
      properties: {
        role: {
          type: 'string',
          description:
            'Specialist role for the subagent: "coder", "researcher", "reviewer", "tester", "writer", "analyst", "artist", "planner", or a short custom role title.',
        },
        goal: {
          type: 'string',
          description:
            'Complete, self-contained task description. Include everything the subagent needs (it does NOT see this conversation). State what to research/build and what the final report must contain.',
        },
        allowed_tools: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional tool restriction, e.g. ["web_search", "read_link"]. Default: the standard web/code/file set plus the v9.7 expansion (edit_file, search_files, code_analysis, run_tests, image_*, gif_*, memory_search, api_request).',
        },
        max_steps: {
          type: 'integer',
          description: 'Optional tool-call budget for the subagent (1-32, default 8).',
        },
      },
      required: ['role', 'goal'],
    },
  },
}
