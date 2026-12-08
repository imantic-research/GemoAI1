import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'

export const workspaceSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  project_analyze: {
    name: 'project_analyze',
    spec: {
      type: 'function',
      function: {
        name: 'project_analyze',
        description:
          'Project Intelligence: analyze the workspace as ONE project — roots/nested projects, frameworks, languages, package managers, entry points, the real import graph, shared modules (2+ importers) and per-module deps. Pass "focus" for a path\'s dependency closures. Run BEFORE editing multi-file projects.',
        parameters: {
          type: 'object',
          properties: {
            focus: { type: 'string', description: 'Optional workspace path to focus (direct dependencies + dependents closures)' },
            refresh: { type: 'string', description: 'Set "true" to force a full re-index (stale graph)' },
          },
          required: [],
        },
      },
    },
  },
  task_context: {
    name: 'task_context',
    spec: {
      type: 'function',
      function: {
        name: 'task_context',
        description:
          'Task-aware context: given the goal (and optional target paths), walks the dependency graph to collect relevant modules, their exported contracts, related tests and shared-component warnings — within a token budget. Read interfaces instead of guessing.',
        parameters: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: 'The task description (what you are about to do)' },
            paths: { type: 'array', items: { type: 'string' }, description: 'Optional target workspace paths' },
          },
          required: ['goal'],
        },
      },
    },
  },
  change_impact: {
    name: 'change_impact',
    spec: {
      type: 'function',
      function: {
        name: 'change_impact',
        description:
          'Change-impact analysis BEFORE an edit: pass the path and planned new content — get removed/added exports, direct/indirect dependents, breaking risks, related tests and a verification checklist. No syntax errors ≠ fixed project.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Workspace-relative file path being changed' },
            after_content: { type: 'string', description: 'The planned new content of the file' },
          },
          required: ['path', 'after_content'],
        },
      },
    },
  },
  verify_edit: {
    name: 'verify_edit',
    spec: {
      type: 'function',
      function: {
        name: 'verify_edit',
        description:
          'Post-edit structural verification against the whole workspace graph: syntax balance, unresolved relative imports, dependents referencing missing modules, related tests to run. Run after every edit to multi-file projects; never claim success while it reports broken.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Workspace-relative path of the edited file' },
          },
          required: ['path'],
        },
      },
    },
  },
  browser_verify: {
    name: 'browser_verify',
    spec: {
      type: 'function',
      function: {
        name: 'browser_verify',
        description:
          'REAL browser verification: runs the project files in a sandboxed iframe with interaction steps (click/type/wait/expect), capturing real console errors, network failures and a screenshot per page. Multiple pages verified sequentially. Report is factual only.',
        parameters: {
          type: 'object',
          properties: {
            entries: { type: 'array', items: { type: 'string' }, description: 'Optional list of HTML entry files to verify (default: all, up to 5)' },
            steps: {
              type: 'array',
              description: 'Interaction steps in order',
              items: {
                type: 'object',
                properties: {
                  action: { type: 'string', description: 'One of: click, type, wait, expect' },
                  selector: { type: 'string', description: 'CSS selector for click/type/expect' },
                  text: { type: 'string', description: 'Text to type (action=type)' },
                  ms: { type: 'number', description: 'Wait milliseconds (action=wait)' },
                  contains: { type: 'string', description: 'Expected text content (action=expect)' },
                  min_count: { type: 'number', description: 'Minimum element count (action=expect)' },
                  visible: { type: 'boolean', description: 'Visibility requirement (action=expect)' },
                },
              },
            },
          },
          required: [],
        },
      },
    },
  },
  start_app: {
    name: 'start_app',
    spec: {
      type: 'function',
      function: {
        name: 'start_app',
        description:
          'Start the app with a REAL local process (backend required, no simulation): spawns the dev-server command, discovers a free port, records the process, probes readiness. Refuses honestly when the local backend is not paired; prevents duplicate dev servers.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Dev-server command (default "npm run dev"); use the project manifest scripts' },
            port: { type: 'number', description: 'Optional fixed port; otherwise a free port is discovered' },
          },
          required: [],
        },
      },
    },
  },
  process_list: {
    name: 'process_list',
    spec: {
      type: 'function',
      function: {
        name: 'process_list',
        description: 'List the REAL processes started through the local process backend (argv, state, exit codes, event counts). Read-only.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
  },
  process_kill: {
    name: 'process_kill',
    spec: {
      type: 'function',
      function: {
        name: 'process_kill',
        description: 'Stop a REAL process by its process id (from start_app / process_list) via a real kill signal through the local process backend.',
        parameters: {
          type: 'object',
          properties: {
            process_id: { type: 'string', description: 'Process id from start_app / process_list' },
          },
          required: ['process_id'],
        },
      },
    },
  },
  preview_run: {
    name: 'preview_run',
    spec: {
      type: 'function',
      function: {
        name: 'preview_run',
        description:
          'Run the delivered web project (HTML entry + inlined CSS/JS) in a real sandboxed browser: console logs, JS errors with locations, rendered stats (elements, blank detection) and a screenshot (vision-assessed when available). VERIFY your web build before claiming completion; fix what it reports and re-run.',
        parameters: {
          type: 'object',
          properties: {
            entry: { type: 'string', description: 'Entry HTML file (default: index.html or the first .html file)' },
            capture_screenshot: { type: 'boolean', description: 'Capture a screenshot (default true)' },
          },
          required: [],
        },
      },
    },
  },
  semantic_search: {
    name: 'semantic_search',
    spec: {
      type: 'function',
      function: {
        name: 'semantic_search',
        description:
          'Semantic search across workspace files (meaning-based, not keywords): returns relevant code/document chunks with file, line range and snippet. Locate code by intent before reading or editing.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'What to find, in natural language' },
            limit: { type: 'integer', description: 'Max chunks to return (1-10, default 5)' },
          },
          required: ['query'],
        },
      },
    },
  },
}
