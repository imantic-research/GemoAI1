/**
 * delegate_task declaration (moved verbatim out of tools.ts).
 *
 * It is a plain spec constant consumed by TOOL_SPECS (delegate_task) and by the
 * agent_delegate alias, which renames the function copy.
 */
import type { OpenAIToolSpec } from '../../../api/openai.js'

export const DELEGATE_TASK_SPEC: OpenAIToolSpec = {
  type: 'function' as const,
  function: {
    name: 'delegate_task',
    description:
      'Delegate a self-contained subtask to an independent specialist subagent that runs with its own context and tool budget (alias: agent_delegate — same tool). Use to parallelize work (e.g. one subagent researches while another codes, a third reviews or tests) or to isolate a focused effort. The subagent cannot spawn further subagents. Issue multiple delegate_task calls in the SAME round to run them in parallel. Returns a structured result: status, steps used, tools used, files delivered and the final report.',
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
            'Optional restriction of the tool set, e.g. ["web_search", "read_link"]. Default: web_search, read_link, python_run, run_js, write_file, web_download, list_project_files, read_project_file, plus the v9.7 expansion set (edit_file, search_files, code_analysis, run_tests, image_*, gif_*, memory_search, api_request).',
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
