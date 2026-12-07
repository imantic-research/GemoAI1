/**
 * Tool specs — workspace (item 4: the agent registry was one 1,200-line literal;
 * each domain now lives in its own module and tools.ts composes them).
 *
 * Pure data: moving these entries out of tools.ts cannot change behaviour.
 */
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
          'Project Intelligence: analyze the workspace as ONE project — detect project roots and nested projects (manifests), frameworks, languages, package managers, entry points, build the real import/dependency graph, list shared modules (imported by 2+ modules), and per-module dependencies/dependents. Pass "focus" (a workspace path) to get its dependency closures. Run this BEFORE editing multi-file projects.',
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
          'Task-aware context package: given the task goal (and optional target paths), walk the dependency graph to collect the relevant modules, their exported contracts (interfaces/functions), related tests, and shared-component warnings — within a token budget. Use it before editing so you read interfaces and caller context instead of guessing.',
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
          'Change Impact Analysis BEFORE applying an edit: pass the file path and the PLANNED new content — get removed/added exports, direct and indirect dependents, breaking risks (removed exports consumed by importers), related tests, and a mandatory verification checklist. A file without syntax errors is NOT a fixed project.',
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
          'Post-edit structural verification: re-analyze the edited file against the whole workspace graph — syntax balance, unresolved relative imports, dependents that now reference missing modules, and related tests to run. Run this after every edit_file/apply_patch to multi-file projects; never claim success while it reports broken.',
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
          'REAL browser verification of the workspace web project: runs the actual project files in a real sandboxed iframe, applies interaction steps (click/type/wait), evaluates expectations (selector/contains/count/visible), captures real console errors, real network failures (fetch/XHR hooks), and a real screenshot per page. Multiple pages = multiple HTML entries verified sequentially. Report is factual only.',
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
          'Start the application with a REAL local process (local process backend required — no simulation): spawns the actual dev-server command, discovers a free port, records the process, and probes real port readiness. Refuses honestly when the local backend is not paired. Prevents duplicate dev servers per session.',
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
          'Run the delivered web project (HTML entry + inlined CSS/JS) in a real sandboxed browser and report what actually happens: console logs, JavaScript errors with locations, rendered-page stats (elements, text length, blank detection) and a screenshot (shown in chat; visual assessment by the vision model when available). Use it to VERIFY your web build before claiming completion, then fix whatever it reports and re-run. Works on files in the project workspace.',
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
          'Semantic search across project workspace files (meaning-based, 256-dim vector match — not just keywords). Returns the most relevant code/document chunks with file name, line range and snippet. Use it to locate code by intent (e.g. "where do we validate user input") before reading or editing the full file.',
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
  // ---------- v9.7.3 自我进化：技能沉淀 ----------
}
