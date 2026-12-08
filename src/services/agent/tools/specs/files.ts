import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'

export const filesSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  write_file: {
    name: 'write_file',
    spec: {
      type: 'function',
      function: {
        name: 'write_file',
        description:
          'Save a NEW file to the chat project (downloadable individually or as ZIP; HTML/SVG previewable). To MODIFY an existing file always use edit_file/apply_patch with the smallest diff — write_file on an existing path is rejected by the anti-rewrite guard unless genuinely new, or overwrite: true for an intentional rewrite. Never repeat the content as a code block afterwards.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File name with extension, e.g. index.html' },
            content: { type: 'string', description: 'Full file content' },
            overwrite: {
              type: 'boolean',
              description:
                'Set true ONLY for an intentional full rewrite of an existing file (refactor / regenerate). Targeted changes must use edit_file or apply_patch instead.',
            },
          },
          required: ['path', 'content'],
        },
      },
    },
  },
  read_project_file: {
    name: 'read_project_file',
    spec: {
      type: 'function',
      function: {
        name: 'read_project_file',
        description:
          'Read a workspace file by real path (saved files or ZIP-extracted, e.g. "my-project/package.json"). Read before updating an existing file. Large files: pass offset/limit for chunked reading instead of re-reading everything.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path to read, e.g. index.html or my-project/src/app.ts' },
            offset: { type: 'integer', description: '1-based line number to start from (chunked reading). Default: 1.' },
            limit: { type: 'integer', description: 'Max lines to return in this chunk. Default: the whole file.' },
          },
          required: ['path'],
        },
      },
    },
  },
  list_project_files: {
    name: 'list_project_files',
    spec: {
      type: 'function',
      function: {
        name: 'list_project_files',
        description:
          'List real workspace files (saved via write_file/edit_file + ZIP-extracted, nested paths). Call before writing/updating files and before answering questions about an attached archive. Large trees: use the prefix filter instead of the full listing.',
        parameters: {
          type: 'object',
          properties: {
            prefix: {
              type: 'string',
              description:
                'Optional path prefix filter, e.g. "my-project/src" lists only files under that folder. Use it when the workspace is large (imported archives can hold hundreds of files).',
            },
          },
          required: [],
        },
      },
    },
  },
  edit_file: {
    name: 'edit_file',
    spec: {
      type: 'function',
      function: {
        name: 'edit_file',
        description:
          'Exact search-and-replace in a workspace file — cheapest targeted change. old_text must match exactly (whitespace/indentation included).',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path in the workspace, e.g. src/app.tsx' },
            old_text: { type: 'string', description: 'Exact text to find (must be unique, or set replace_all)' },
            new_text: { type: 'string', description: 'Replacement text ("" to delete the fragment)' },
            replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
          },
          required: ['path', 'old_text', 'new_text'],
        },
      },
    },
  },
  apply_patch: {
    name: 'apply_patch',
    spec: {
      type: 'function',
      function: {
        name: 'apply_patch',
        description:
          'Apply multiple search-and-replace hunks to one workspace file atomically: every old_text must match exactly once, otherwise nothing is written. Use for multi-part edits in one call.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path to patch' },
            patches: {
              type: 'array',
              description: 'Ordered list of hunks',
              items: {
                type: 'object',
                properties: {
                  old_text: { type: 'string', description: 'Exact text to find (must be unique)' },
                  new_text: { type: 'string', description: 'Replacement text' },
                },
                required: ['old_text', 'new_text'],
              },
            },
          },
          required: ['path', 'patches'],
        },
      },
    },
  },
  delete_file: {
    name: 'delete_file',
    spec: {
      type: 'function',
      function: {
        name: 'delete_file',
        description:
          'Delete a workspace file (or directory, recursively). Destructive — only call when the user asked to remove something.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: 'File or directory path to delete' } },
          required: ['path'],
        },
      },
    },
  },
  move_file: {
    name: 'move_file',
    spec: {
      type: 'function',
      function: {
        name: 'move_file',
        description: 'Move or rename a workspace file/directory. Fails if the source does not exist.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Current path' },
            to: { type: 'string', description: 'New path (rename by changing the name)' },
          },
          required: ['from', 'to'],
        },
      },
    },
  },
  copy_file: {
    name: 'copy_file',
    spec: {
      type: 'function',
      function: {
        name: 'copy_file',
        description: 'Copy a workspace file/directory to a new path (directories are copied recursively).',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Existing path' },
            to: { type: 'string', description: 'Destination path' },
          },
          required: ['from', 'to'],
        },
      },
    },
  },
  create_directory: {
    name: 'create_directory',
    spec: {
      type: 'function',
      function: {
        name: 'create_directory',
        description:
          'Create a real directory in the workspace (nested paths create parents). A .gitkeep marker is added so the directory is visible in file listings.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Directory path, e.g. src/components' } },
          required: ['path'],
        },
      },
    },
  },
  file_metadata: {
    name: 'file_metadata',
    spec: {
      type: 'function',
      function: {
        name: 'file_metadata',
        description:
          'Get metadata of a workspace file or directory: kind, size, modified time, line count (text files), child count (directories).',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Path to inspect' } },
          required: ['path'],
        },
      },
    },
  },
  search_files: {
    name: 'search_files',
    spec: {
      type: 'function',
      function: {
        name: 'search_files',
        description:
          'Grep-style content search across all workspace text files. Returns path:line matches with the matched line text. Supports literal or regex, optional case sensitivity and glob filter (e.g. "*.ts").',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: 'Text or regex pattern to find' },
            is_regex: { type: 'boolean', description: 'Treat pattern as a regular expression (default false)' },
            case_sensitive: { type: 'boolean', description: 'Case-sensitive match (default false)' },
            glob: { type: 'string', description: 'Optional filename filter with * wildcard, e.g. "*.tsx"' },
            max_hits: { type: 'integer', description: 'Max matches to return (default 60)' },
          },
          required: ['pattern'],
        },
      },
    },
  },
  zip_inspect: {
    name: 'zip_inspect',
    spec: {
      type: 'function',
      function: {
        name: 'zip_inspect',
        description:
          'Inventory an unpacked archive in the session workspace: entry count, total size, top-level structure, file-type histogram, largest files, project manifests, and flagged executables (never executed). Read-only.',
        parameters: {
          type: 'object',
          properties: {
            path: {
              type: 'string',
              description: 'Archive root folder in the workspace (optional - omit for the whole workspace)',
            },
          },
          required: [],
        },
      },
    },
  },
}
