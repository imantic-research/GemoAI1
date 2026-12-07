/**
 * Tool specs — web (item 4: the agent registry was one 1,200-line literal;
 * each domain now lives in its own module and tools.ts composes them).
 *
 * Pure data: moving these entries out of tools.ts cannot change behaviour.
 */
import type { BuiltinToolName } from '../../types.js'
import type { ToolSpec } from '../specTypes.js'


export const webSpecs: Partial<Record<BuiltinToolName, ToolSpec>> = {
  web_search: {
    name: 'web_search',
    spec: {
      type: 'function',
      function: {
        name: 'web_search',
        description:
          'Search the web for up-to-date information. Returns a list of results with title, URL and snippet. Use for facts, news, prices, or anything you are unsure about. You may call it multiple times with different queries.',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: 'The search query' } },
          required: ['query'],
        },
      },
    },
  },
  read_link: {
    name: 'read_link',
    spec: {
      type: 'function',
      function: {
        name: 'read_link',
        description:
          'Fetch a web page and return its readable text content. Use after web_search to read the full content of a promising result URL.',
        parameters: {
          type: 'object',
          properties: { url: { type: 'string', description: 'The http(s) URL to read' } },
          required: ['url'],
        },
      },
    },
  },
  web_download: {
    name: 'web_download',
    spec: {
      type: 'function',
      function: {
        name: 'web_download',
        description:
          'Download a text-based file (code, JSON, CSV, CSS, JS, SVG, Markdown, plain text) from a URL and add it to the chat project as a delivered file. Use when the user asks to fetch, import or reuse an asset from the web. Binary assets (images, archives, fonts) cannot be saved this way.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'The http(s) URL of the file to download' },
            path: {
              type: 'string',
              description: 'Optional file name to save as (defaults to the URL file name)',
            },
          },
          required: ['url'],
        },
      },
    },
  },
  api_request: {
    name: 'api_request',
    spec: {
      type: 'function',
      function: {
        name: 'api_request',
        description:
          'Fetch a URL with GET or POST and return the status, content type and body (JSON/text, capped at 8KB). For reading data APIs. Note: browser CORS applies — endpoints must allow cross-origin requests; no auth headers are supported.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'http(s) URL' },
            method: { type: 'string', enum: ['GET', 'POST'] },
            body: { type: 'string', description: 'Request body (POST, usually JSON)' },
            timeout_ms: { type: 'integer', description: 'Timeout in ms (1000-20000, default 10000)' },
          },
          required: ['url'],
        },
      },
    },
  },
  // ---------- v9.7.2 ----------
}
