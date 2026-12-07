#!/usr/bin/env node
/**
 * mock-mcp.mjs（v1.18.0 · خادم MCP وهمي للاختبارات — بنمط mock-provider.mjs القائم）:
 * JSON-RPC 2.0 فوق HTTP: initialize → notifications/initialized → tools/list
 * → tools/call. خادمان نمطيان: أدوات عامة (public) وأدوات بصلاحية صريحة (ask).
 * يُشغل كخادم حقيقي: node scripts/mock-mcp.mjs [port] — والمعالج createMcpHandler
 * مُصدَّر للاختبار داخل العملية بلا شبكة (نفس المنطق بالضبط).
 */

import { createServer } from 'node:http'

const PROTOCOL_VERSION = '2025-06-18'

/** كتالوج الأدوات الوهمية — خادم «demo» بأداتين عامتين وأداة صلاحية */
export const MOCK_TOOLS = [
  {
    name: 'echo_text',
    description: 'Echoes the provided text back (public demo tool)',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'add_numbers',
    description: 'Adds two numbers (public demo tool)',
    inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
  },
  {
    name: 'secret_reader',
    description: 'Reads a secret (requires explicit ask approval in Gemo)',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  },
]

/**
 * معالج JSON-RPC الحتمي — نفس المسار الذي يخدمه HTTP في التشغيل الحقيقي،
 * ومستهلك مباشرة في test-tools2 بلا شبكة.
 */
export const createMcpHandler = (opts = {}) => {
  const initialized = new Set()
  const calls = []
  const failOnSecret = opts.failOnSecret !== false
  return async function handle(request) {
    if (!request || request.jsonrpc !== '2.0' || typeof request.id !== 'number' && !String(request.method).startsWith('notifications/')) {
      return { jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: 'invalid request' } }
    }
    // الإشعارات بلا معرف: تُقبل بلا رد (بروتوكول JSON-RPC)
    if (request.id === undefined || request.id === null) {
      if (request.method === 'notifications/initialized') {
        initialized.add(true)
      }
      return null
    }
    switch (request.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'mock-mcp-demo', version: '1.0.0' },
          },
        }
      case 'tools/list': {
        if (!initialized.has(true)) {
          return { jsonrpc: '2.0', id: request.id, error: { code: -32002, message: 'not initialized' } }
        }
        return { jsonrpc: '2.0', id: request.id, result: { tools: MOCK_TOOLS } }
      }
      case 'tools/call': {
        calls.push({ name: request.params?.name, args: request.params?.arguments })
        const name = request.params?.name
        const args = request.params?.arguments ?? {}
        if (name === 'echo_text') {
          return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: String(args.text ?? '') }], isError: false } }
        }
        if (name === 'add_numbers') {
          const sum = Number(args.a ?? 0) + Number(args.b ?? 0)
          return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: `sum=${sum}` }], isError: false } }
        }
        if (name === 'secret_reader') {
          // أداة الصلاحية: الخادم يرفض كي لا يمر شيء عبر العميل إلا بموافقة المالك
          if (failOnSecret) {
            return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: 'secret access requires owner approval' }], isError: true } }
          }
          return { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: 'secret-value' }], isError: false } }
        }
        return { jsonrpc: '2.0', id: request.id, error: { code: -32602, message: `unknown tool: ${name}` } }
      }
      default:
        return { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `method not found: ${request.method}` } }
    }
  }
}

/** تشغيل HTTP حقيقي (للاختبار الشامل في المتصفح لاحقًا) */
export const startMockMcpServer = (port = 7331) => {
  const handler = createMcpHandler()
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) {
      body += chunk
    }
    let request
    try {
      request = JSON.parse(body)
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }))
      return
    }
    const response = await handler(request)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(response ?? {}))
  })
  server.listen(port)
  return server
}

// تشغيل مباشر: node scripts/mock-mcp.mjs [port]
if (process.argv[1] && process.argv[1].endsWith('mock-mcp.mjs')) {
  const port = Number(process.argv[2] ?? 7331)
  const server = startMockMcpServer(port)
  console.log(`mock-mcp listening on http://127.0.0.1:${port}/mcp`)
  process.on('SIGINT', () => server.close())
}
