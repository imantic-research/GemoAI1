/**
 * Tool specs — code (item 4: the agent registry was one 1,200-line literal;
 * each domain now lives in its own module and tools.ts composes them).
 *
 * Pure data: moving these entries out of tools.ts cannot change behaviour.
 */
import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'


export const codeSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  python_run: {
    name: 'python_run',
    // v1.1.0：接通插件门 —— Integrations 关闭 Python Agent 插件后不再声明
    // （旧实现永远声明，调用才报「disabled」，白烧智能体步数）。
    pluginGate: 'plugin-python-agent',
    spec: {
      type: 'function',
      function: {
        name: 'python_run',
        description:
          'Run Python code in the browser (Pyodide/WASM) and return stdout and the last expression value. Use for math, data processing, algorithms, verification, or any precise computation. Print results with print() to see them. Common packages from the Pyodide distribution (numpy, pandas, matplotlib, scipy, sympy, PIL/Pillow, scikit-learn, requests-free modules and more) ARE available and load automatically when you import them - just import and use; the first import of a heavy package (matplotlib/pandas) may take a few seconds to load. No network access and no pip install beyond these prebuilt packages.',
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
          'Run JavaScript code in a sandboxed Web Worker (pure logic, no DOM) and return captured console output plus the result value. Use to verify logic, test algorithms, format data, or compute values. document, window, localStorage and all DOM/UI APIs are UNAVAILABLE in this worker - never create elements, canvases or render graphics here; to build UI deliver an HTML/SVG file with write_file instead, and use python_run for plotting data (matplotlib). console.log/warn/error are captured. Async code is awaited (5s limit).',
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
          'Execute a shell command in the REAL remote sandbox (when configured): a persistent isolated workspace with a genuine terminal (bash), Python, Node.js and Git. Returns stdout, stderr and the exit code. Requires the sandbox provider to be configured in Settings — when it is not, the result says so honestly. In Read Only mode execution is refused. Destructive commands are reported verbatim and bounded by the permission mode.',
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
          'Run Python code in the REAL remote sandbox with a genuine CPython runtime, pip installs and file access — NOT the browser Pyodide (python_run stays available for local, network-less execution). Requires the sandbox provider to be configured; when it is not, the result says so honestly. Stdout, stderr, exit code and pip availability are all real.',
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
          'Run Node.js code (or npm scripts) in the REAL remote sandbox with a genuine Node runtime and npm installs — NOT the browser JS worker (run_js stays available for local pure-logic execution). Requires the sandbox provider to be configured; when it is not, the result says so honestly. Stdout, stderr and exit code are real.',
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
          'Run a Git operation in the REAL remote sandbox workspace (status, diff, log, branch, add, commit, checkout, apply). Read-only operations (status/diff/log/branch) are safe to run freely. Mutating operations (add/commit/checkout) operate on the sandbox workspace only. NEVER pushes to a remote repository — pushing always requires an explicit user request and approval; the tool refuses push/pull to remotes unless the user asked for it.',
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
