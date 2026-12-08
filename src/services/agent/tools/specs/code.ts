import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'

export const codeSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  python_run: {
    name: 'python_run',
    pluginGate: 'plugin-python-agent',
    spec: {
      type: 'function',
      function: {
        name: 'python_run',
        description:
          'Run Python 3 in the browser (Pyodide/WASM); returns stdout + last value. numpy/pandas/matplotlib/scipy/sympy/PIL auto-load on import (heavy first import may take seconds). No network or pip. Use print() to inspect.',
        parameters: {
          type: 'object',
          properties: { code: { type: 'string', description: 'Python source code to execute' } },
          required: ['code'],
        },
      },
    },
  },
  run_js: {
    name: 'run_js',
    spec: {
      type: 'function',
      function: {
        name: 'run_js',
        description:
          'Run JS in a sandboxed Web Worker (no DOM): returns console output + result. document/window/localStorage are unavailable — never render UI here; deliver HTML/SVG via write_file and plot with python_run (matplotlib). console.* captured; async awaited (5s limit).',
        parameters: {
          type: 'object',
          properties: { code: { type: 'string', description: 'JavaScript source code to execute' } },
          required: ['code'],
        },
      },
    },
  },
  code_analysis: {
    name: 'code_analysis',
    spec: {
      type: 'function',
      function: {
        name: 'code_analysis',
        description:
          'Analyze the workspace project: per-file line counts and sizes, language breakdown, TODO/FIXME markers, console.log calls, import counts. Read-only overview before refactors or reviews.',
        parameters: {
          type: 'object',
          properties: {
            glob: { type: 'string', description: 'Optional path filter with * wildcard, e.g. "src/*"' },
          },
          required: [],
        },
      },
    },
  },
  run_tests: {
    name: 'run_tests',
    spec: {
      type: 'function',
      function: {
        name: 'run_tests',
        description:
          'Run JavaScript unit tests in a real sandboxed runtime. Define tests with test("name", () => { expect(x).toBe(y) ... }) — jest-like matchers: toBe/toEqual/toBeTruthy/toBeFalsy/toContain/toBeCloseTo/toThrow. Returns a pass/fail report with failure messages.',
        parameters: {
          type: 'object',
          properties: {
            code: { type: 'string', description: 'Test source code (may include helper functions under test)' },
          },
          required: ['code'],
        },
      },
    },
  },
  remote_terminal: {
    name: 'remote_terminal',
    spec: {
      type: 'function',
      function: {
        name: 'remote_terminal',
        description:
          'Execute a shell command in the real cloud Linux workspace (bash, CPython 3.10 + pip, Node 24 + npm, git). Files persist per chat. Needs Gemo Cloud or a sandbox provider — the result says so honestly when absent; refused in Read Only mode. Destructive commands are bounded by the permission mode.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'The shell command to execute (single command line)' },
            working_dir: { type: 'string', description: 'Working directory inside the sandbox (relative to workspace root). Default ".".' },
            timeout_ms: { type: 'integer', description: 'Optional timeout in milliseconds (default 120000).' },
          },
          required: ['command'],
        },
      },
    },
  },
  remote_python: {
    name: 'remote_python',
    spec: {
      type: 'function',
      function: {
        name: 'remote_python',
        description:
          'Run real CPython 3.10 in the cloud workspace with pip and file access (unlike browser-based python_run). Needs Gemo Cloud/sandbox provider; the result is honest when absent.',
        parameters: {
          type: 'object',
          properties: {
            code: { type: 'string', description: 'Python source code to execute' },
            install: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional pip packages to install before running (e.g. ["numpy"]). Installs are isolated to the sandbox workspace.',
            },
            timeout_ms: { type: 'integer', description: 'Optional timeout in milliseconds (default 120000).' },
          },
          required: ['code'],
        },
      },
    },
  },
  remote_node: {
    name: 'remote_node',
    spec: {
      type: 'function',
      function: {
        name: 'remote_node',
        description:
          'Run real Node.js 24 (inline code or npm script) in the cloud workspace (unlike browser-based run_js). Needs Gemo Cloud/sandbox provider; the result is honest when absent.',
        parameters: {
          type: 'object',
          properties: {
            code: { type: 'string', description: 'JavaScript/Node source to execute' },
            script: { type: 'string', description: 'Optional npm script to run instead of inline code (e.g. "test")' },
            install: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional npm packages to install first (e.g. ["lodash"]) within the sandbox workspace policy.',
            },
            timeout_ms: { type: 'integer', description: 'Optional timeout in milliseconds (default 120000).' },
          },
          required: [],
        },
      },
    },
  },
  git_command: {
    name: 'git_command',
    spec: {
      type: 'function',
      function: {
        name: 'git_command',
        description:
          'Run a Git operation (status/diff/log/branch/add/commit/checkout/apply) in the remote sandbox. Read-only ops are safe; mutating ops affect the sandbox only. Never pushes — push/pull to remotes is refused unless the user explicitly asked.',
        parameters: {
          type: 'object',
          properties: {
            operation: {
              type: 'string',
              description: 'Git subcommand: "status" | "diff" | "log" | "branch" | "add" | "commit" | "checkout" | "apply"',
            },
            args: { type: 'object', description: 'Arguments for the operation (files, message, branch name, patch content).' },
          },
          required: ['operation'],
        },
      },
    },
  },
}
