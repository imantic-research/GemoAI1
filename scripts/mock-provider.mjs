/**
 * Mock OpenAI-compatible SSE server for END-TO-END agent engine testing.
 * Routing by REQUEST SHAPE (not global round counter — plan/title requests don't declare tools):
 *  - body has "tools" → tool loop: 1st tools-request returns write_file tool_calls;
 *    every later tools-request returns the final answer (agent loop ends).
 *  - body has no tools (plan generation / title) → plain final-answer text.
 *  - MOCK_RATE_LIMIT=1: the FIRST tools-request returns 429 + Retry-After: 1 (tests recovery).
 *  - MOCK_STOP_HANG=1: the 2nd tools-request streams the tool round then hangs (tests stop+resume).
 *  - MOCK_REASONING=1: stream reasoning_content before every tool round and the final
 *    answer (v1.0.6 Thinking 根治 e2e —— 预览/内容互斥、分段、活跃判定).
 *  - GET /v1/models: mock model list.
 */
import http from 'node:http'
import { writeFileSync } from 'node:fs'

// v1.23.0: كل طلب يُسجَّل للتأكيدات (سلسلة الأدوات الحية — تنسيق/تحقق/تعارض)
import { appendFileSync, readFileSync, existsSync } from 'node:fs'
const logRequest = (body) => {
  try {
    writeFileSync('/tmp/mock-last-request.json', JSON.stringify(body, null, 1))
    const logPath = '/tmp/mock-requests.jsonl'
    const isDepth2 = (body.messages ?? []).some((m) => String(m.content ?? '').includes('NO delegate_task'))
    const isSub = (body.messages ?? []).some((m) => String(m.content ?? '').includes('specialist subagent'))
    const tools = (body.tools ?? []).map((tool) => tool.function?.name)
    appendFileSync(logPath, JSON.stringify({ depth2: isDepth2, subagent: isSub, toolCount: tools.length, hasDelegate: tools.includes('delegate_task') }) + '\n')
  } catch {}
}

let toolsRound = 0
let subagentRound = 0
// v1.57.3: slow-first-token simulation flag (consumed once)
let slowFirstUsed = false
// v1.23.0: عدّادات السيناريوهات الجديدة (لكل دور على حدة)
const subagentRounds = new Map()
let depth1Round = 0
let depth2Round = 0
let rateLimitOnce = process.env.MOCK_RATE_LIMIT === '1'
let rateLimitUsed = false

const sse = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw))
      } catch {
        resolve({})
      }
    })
  })

const MARKDOWN_SHOWCASE = `## Overview

This report demonstrates the refreshed rendering: quotes, tables, diffs and navigation.

> Design is a language. The new quote style uses a brand-tinted rail, a soft surface and quiet corners — the same visual family as code blocks.

### Rendering upgrades

- Headings now carry anchor-friendly scroll margins for the new outline strip
- Tables gained a header surface and a row hover affordance
- Lists keep their rhythm with tuned markers

### Compatibility table

| Feature | Before | After |
| --- | --- | --- |
| Quote | plain left rail | tinted card |
| Table | flat lines | header + hover |
| Diff | colored text | gutter + row backgrounds |

### Diff example

\`\`\`diff
@@ src/app.tsx @@
-const old = compute(value)
+const next = compute(value, options)
+cache.set(value, next)
 return next
\`\`\`

### Live canvas

\`\`\`html
<div class="hero"><h1>Gemo</h1><p>Resizable artifacts panel demo</p></div>
\`\`\`

### Summary

Every block now follows one visual language — quiet surfaces, brand-tinted accents, and motion you can feel but never notice.`

const finalAnswer =
  'Task complete. I built and delivered `landing.html` (a small landing page) via the write_file tool. The file is verified locally and available in the delivery panel.'

/** v1.0.6 MOCK_REASONING=1：逐段慢速的 reasoning_content（真实 Sage 风格：
 *  每轮工具前一段思考，末尾省略号由 UI 清理，不再粘成串） */
const reasoningRound1 =
  'The user wants a small landing page. I will create a single self-contained HTML file with a gradient hero, a live clock and a clickable counter so the preview clearly works...'
const reasoningRound2 =
  'The file is written. Before finalizing I should verify the structure reads correctly and then summarize the delivery for the user.'

const streamReasoning = async (res, text) => {
  for (const chunk of text.match(/.{1,14}/g) ?? []) {
    sse(res, { choices: [{ index: 0, delta: { reasoning_content: chunk } }] })
    await new Promise((resolve) => setTimeout(resolve, 90))
  }
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  res.setHeader('Access-Control-Allow-Methods', '*')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return
  }

  if (req.url.includes('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        data: [{ id: 'mock-agent-x', name: 'Mock Agent X', owned_by: 'mock', is_ready: true }],
      })
    )
    return
  }

  if (req.url.includes('/chat/completions')) {
    const body = await readBody(req)
    logRequest(body)
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0

    // Non-streaming requests (stream: false, e.g. plan generation via completeText):
    // return a standard JSON completion (mock previously only spoke SSE — the plan
    // pipeline always failed against it with "plan parsing failed").
    if (body.stream === false) {
      const planShape = (body.messages ?? []).some(
        (m) => typeof m.content === 'string' && /produce an execution plan|制定执行计划/.test(m.content)
      )
      const text =
        planShape && process.env.MOCK_PLAN_JSON === '1'
          ? JSON.stringify({
              goal: 'Deliver a polished hero landing page',
              steps: [
                { title: 'Design hero section structure', tools: ['write_file'] },
                { title: 'Generate a hero illustration', tools: ['image_generate'] },
                { title: 'Review existing project files', tools: ['read_project_file', 'list_project_files'] },
                { title: 'Verify the delivered page', tools: ['preview_run'] },
              ],
            })
          : 'Mock'
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'mock-nonstream',
          object: 'chat.completion',
          model: body.model ?? 'mock-agent-x',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 40, completion_tokens: Math.ceil(text.length / 4) },
        })
      )
      return
    }

    // Non-agent requests (plan generation / titles): plain short text
    if (!hasTools) {
      const lastUser = (body.messages ?? []).filter((m) => m.role === 'user').at(-1)
      const content = typeof lastUser?.content === 'string' ? lastUser.content : ''
      // MOCK_SLOW_PLAN_MS: delay planner-style requests (research planning skeleton test)
      const isPlanner = (body.messages ?? []).some(
        (m) => typeof m.content === 'string' && /Break the research question|把下面的研究问题/.test(m.content)
      )
      if (isPlanner && process.env.MOCK_SLOW_PLAN_MS) {
        await new Promise((resolve) => setTimeout(resolve, Number(process.env.MOCK_SLOW_PLAN_MS) || 4000))
      }
      // MOCK_PLAN_JSON=1: structured-plan requests (agent Plan Mode) return valid plan JSON
      // (tests Plan Card rendering + human-readable tool chips + approve pipeline)
      if (process.env.MOCK_PLAN_JSON === '1') {
        const isAgentPlanner = (body.messages ?? []).some(
          (m) => typeof m.content === 'string' && /produce an execution plan|制定执行计划/.test(m.content)
        )
        if (isAgentPlanner) {
          const planJson = JSON.stringify({
            goal: 'Deliver a polished hero landing page',
            steps: [
              { title: 'Design hero section structure', tools: ['write_file'] },
              { title: 'Generate a hero illustration', tools: ['image_generate'] },
              { title: 'Review existing project files', tools: ['read_project_file', 'list_project_files'] },
              { title: 'Verify the delivered page', tools: ['preview_run'] },
            ],
          })
          res.writeHead(200, { 'Content-Type': 'text/event-stream' })
          sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: planJson } }] })
          sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 90 } })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
      }
      // v9.6.1 screenshot tour: rich markdown showcase (headings + TOC + table + quote + diff)
      const text = content.includes('MARKDOWN_SHOWCASE') ? MARKDOWN_SHOWCASE : 'Mock'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      // E2E: stream long showcase in small chunks with a delay so the smooth-reveal
      // layer and the breathing caret are visible mid-stream (screenshots/tests).
      if (text.length > 200) {
        for (const chunk of text.match(/.{1,24}/g) ?? []) {
          sse(res, { choices: [{ index: 0, delta: { content: chunk } }] })
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: Math.ceil(text.length / 4) } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: text } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: Math.ceil(text.length / 4) } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    // Rate limit injection (once)
    if (rateLimitOnce && !rateLimitUsed) {
      rateLimitUsed = true
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' })
      res.end(JSON.stringify({ error: { message: 'Too many requests (mock)', code: 'rate_limited' } }))
      return
    }

    toolsRound += 1
    // v1.23.0: سجل شامل لكل طلب أدوات (القائد + الوكلاء بكل الأعماق)
    {
      const allC = (body.messages ?? []).map((m) => String(m.content ?? '')).join('\n')
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)
      appendFileSync('/tmp/mock-requests.jsonl', JSON.stringify({
        at: toolsRound,
        leader: !allC.includes('specialist subagent named'),
        depth2: allC.includes('NO delegate_task'),
        tools: toolNames.length,
        hasDelegate: toolNames.includes('delegate_task'),
        hasWrite: toolNames.includes('write_file'),
        trailDelegateResults: (allC.match(/status:completed/g) || []).length,
        hasCoordinationNote: allC.includes('COORDINATION NOTE'),
        hasVerificationNote: allC.includes('VERIFICATION NOTE'),
      }) + '\n')
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    // E2E: optional tool-round delay so mid-execution UI states (Executing shimmer,
    // running step highlight) are long enough to screenshot.
    if (process.env.MOCK_TOOL_DELAY_MS) {
      await new Promise((resolve) => setTimeout(resolve, Number(process.env.MOCK_TOOL_DELAY_MS) || 3000))
    }

    // ---------- v1.23.0 E2E: MOCK_WEBPROJECT=1 ----------
    // الوكيل يكتب مشروع ويب كامل متعدد الملفات (CSS متداخل + ES modules + SVG)
    // في جولة واحدة — ثم المستخدم يفتح اللوحة الحية ويتحقق من العرض الحقيقي.
    if (process.env.MOCK_WEBPROJECT === '1' && hasTools) {
      const allC = (body.messages ?? []).map((m) => String(m.content ?? '')).join('\n')
      const isSub = allC.includes('specialist subagent named')
      if (!isSub && toolsRound === 1) {
        const calls = [
          ['index.html', '<!doctype html>\n<html><head><meta charset="utf-8"><title>Gemo Site</title><link rel="stylesheet" href="src/css/style.css"></head>\n<body><header><img src="assets/images/logo.svg" alt="logo" width="48" id="logo"><h1 id="t">Gemo Multi-File Site</h1></header><main><div id="mod">loading…</div></main><script type="module" src="src/js/main.js"></script></body></html>\n'],
          ['src/css/style.css', '#t { color: rgb(57, 100, 254); font-size: 28px; }\nbody { margin: 0; font-family: system-ui, sans-serif; background: #eef2ff; }\nheader { padding: 24px; display: flex; gap: 14px; align-items: center; }\nmain { padding: 0 24px; }\n'],
          ['src/js/main.js', "import { greet } from './modules/utils.js';\nimport { version } from './modules/config.js';\ndocument.getElementById('mod').textContent = greet('Gemo') + ' — app ' + version;\n"],
          ['src/js/modules/utils.js', "import { prefix } from '../config.js';\nexport const greet = (name) => prefix + ', ' + name + '!';\n"],
          ['src/js/modules/config.js', "export const prefix = 'Hello';\nexport const version = '1.23.0';\n"],
          ['assets/images/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><circle cx="24" cy="24" r="22" fill="#3964fe"/><circle cx="24" cy="24" r="10" fill="#14b8a6"/></svg>\n'],
        ].map(([path, content], index) => ({
          index,
          id: `call_wp_${index}`,
          type: 'function',
          function: { name: 'write_file', arguments: JSON.stringify({ path, content }) },
        }))
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: calls } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (!isSub && toolsRound === 2) {
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Project delivered: index.html + nested CSS + ES modules + SVG asset — 6 files written to the workspace. Open the live project to verify.' } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 180, completion_tokens: 36 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
    }

    // ---------- v1.23.0 E2E: MOCK_MULTI_AGENT=1 ----------
    // القائد يصرف وكيلين متوازيين في دور واحد يكتبان نفس الملف (تعارض حقيقي)،
    // ثم يجمع النتائج ويحقن ملاحظات التنسيق/التحقق — تأكيدات على الطلب المُسجل.
    if (process.env.MOCK_MULTI_AGENT === '1' && hasTools) {
      const allContent = (body.messages ?? []).map((m) => String(m.content ?? '')).join('\n')
      const isSubagent = allContent.includes('specialist subagent')
      const isCoder = allContent.includes('Build the shared landing file as CODER-A')
      const isPlanner = allContent.includes('Build the shared landing file as PLANNER-B')
      if (!isSubagent && toolsRound === 1) {
        // دور القائد 1: وكيلان في نفس الجولة — التوازي الحقيقي + تعارض الملف المشترك
        const calls = [
          {
            index: 0,
            id: 'call_par_coder',
            type: 'function',
            function: {
              name: 'delegate_task',
              arguments: JSON.stringify({
                role: 'coder',
                goal: 'Build the shared landing file as CODER-A: write shared-file.html (version A hero).',
              }),
            },
          },
          {
            index: 1,
            id: 'call_par_planner',
            type: 'function',
            function: {
              name: 'delegate_task',
              arguments: JSON.stringify({
                role: 'planner',
                goal: 'Build the shared landing file as PLANNER-B: write shared-file.html (version B hero).',
              }),
            },
          },
        ]
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: calls } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (isSubagent && (isCoder || isPlanner)) {
        const roleTag = isCoder ? 'CODER-A' : 'PLANNER-B'
        if (subagentRounds.get(roleTag) === undefined) {
          subagentRounds.set(roleTag, 0)
        }
        const round = subagentRounds.get(roleTag)
        subagentRounds.set(roleTag, round + 1)
        if (round === 0) {
          const call = {
            index: 0,
            id: `call_sub_${roleTag}`,
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({
                path: 'shared-file.html',
                content: `<!doctype html>\n<html><body><h1>${roleTag} version</h1><p>Parallel subagent deliverable.</p></body></html>\n`,
              }),
            },
          }
          sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
          sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: `${roleTag} report: wrote shared-file.html with my version. status:completed.` } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 20 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (toolsRound === 2) {
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Delegation complete. Both subagents delivered; the coordination and verification notes were applied before this answer.' } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 200, completion_tokens: 40 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
    }

    // ---------- v1.23.0 E2E: MOCK_DEPTH2=1 ----------
    // القائد → coder (عمق 1) → scout (عمق 2 — أدوات قراءة/تنفيذ فقط، بلا تفويض)
    // — يختبر مسار التفويض الحقيقي داخل حلقة الوكيل (beginDelegation سياسة واحدة).
    if (process.env.MOCK_DEPTH2 === '1' && hasTools) {
      // التمييز عبر كامل الرسائل الموحدة (العلامة في system، والمعلومة في goal — رسالتان)
      const allContent = (body.messages ?? []).map((m) => String(m.content ?? '')).join('\n')
      const isDepth2 = allContent.includes('NO delegate_task')
      const isDepth1Coder = allContent.includes('DEEP2-CODER') && allContent.includes('specialist subagent')
      if (!isDepth2 && !isDepth1Coder && toolsRound === 1) {
        const call = {
          index: 0,
          id: 'call_depth2_leader',
          type: 'function',
          function: {
            name: 'delegate_task',
            arguments: JSON.stringify({
              role: 'coder',
              goal: 'DEEP2-CODER: inspect the workspace project files (read-only first), delegate a depth-2 scout if inspection helps, then report findings.',
            }),
          },
        }
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (isDepth2) {
        depth2Round += 1
        if (depth2Round === 1) {
          const call = {
            index: 0,
            id: 'call_depth2_scout',
            type: 'function',
            function: {
              name: 'list_project_files',
              arguments: JSON.stringify({}),
            },
          }
          sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
          sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Depth-2 scout report: listed the workspace read-only; findings recorded. status:completed.' } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 60, completion_tokens: 18 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (isDepth1Coder) {
        depth1Round += 1
        if (depth1Round === 1) {
          const call = {
            index: 0,
            id: 'call_depth1_delegate',
            type: 'function',
            function: {
              name: 'delegate_task',
              arguments: JSON.stringify({
                role: 'scout',
                goal: 'Inspect the workspace with read-only tools and report what files exist.',
              }),
            },
          }
          sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
          sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'DEEP2-CODER report: delegated a depth-2 scout (read-only), its findings are included. status:completed.' } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 90, completion_tokens: 22 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (toolsRound === 2) {
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Hierarchy run complete: leader → depth-1 coder → depth-2 scout executed with consistent policy.' } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 150, completion_tokens: 30 } })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
    }

    // MOCK_DELEGATE=1: leader round 1 → delegate_task; subagent rounds (system prompt
    // contains "specialist subagent") → write_file then a short report.
    if (process.env.MOCK_DELEGATE === '1' && (body.messages ?? []).map((m) => String(m.content ?? '')).join('\n').includes('specialist subagent named')) {
      subagentRound += 1
      if (subagentRound === 1) {
        const call = {
          index: 0,
          id: `call_sub_${toolsRound}`,
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({
              path: 'subagent-report.html',
              content: '<!doctype html>\n<html><body><h1>Subagent Deliverable</h1><p>Built by an independent subagent.</p></body></html>\n',
            }),
          },
        }
        sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
        sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Subagent report: researched and built subagent-report.html. One file delivered.' } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 20 } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    if (process.env.MOCK_DELEGATE === '1' && toolsRound === 1) {
      const call = {
        index: 0,
        id: 'call_delegate_1',
        type: 'function',
        function: {
          name: 'delegate_task',
          arguments: JSON.stringify({
            role: 'coder',
            goal: 'Build a small HTML page about the project and deliver it as subagent-report.html.',
          }),
        },
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    if (process.env.MOCK_DELEGATE === '1' && toolsRound === 2) {
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: 'Delegation complete. The subagent delivered its file and reported success; everything is in the delivery panel.' } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 200, completion_tokens: 40 } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    // MOCK_MULTI_ROUND=1: two full write_file rounds before the final answer
    // (tests Execution Timeline round grouping / collapse with nested tool details).
    if (process.env.MOCK_MULTI_ROUND === '1' && (toolsRound === 1 || toolsRound === 2)) {
      const call = {
        index: 0,
        id: `call_multi_${toolsRound}`,
        type: 'function',
        function: {
          name: 'write_file',
          arguments: JSON.stringify({
            path: `round-${toolsRound}.html`,
            content: `<!doctype html>\n<html><body><h1>Round ${toolsRound} deliverable</h1></body></html>\n`,
          }),
        },
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    if (toolsRound === 1) {
      // v1.57.3 (user screenshot «Stream hung … nothing actionable for 25s»):
      // MOCK_SLOW_FIRST=1 — the first tools-request keeps sending keep-alive
      // pings (bytes alive) but NO real event for MOCK_SLOW_FIRST_MS (default
      // 28s). Under the old pre-first-event window (min(45s,25s)=25s) this was
      // cut with the event-stall card; under the new layered windows (first
      // event 120s) it must complete normally.
      if (process.env.MOCK_SLOW_FIRST === '1' && !slowFirstUsed) {
        slowFirstUsed = true
        const total = Number(process.env.MOCK_SLOW_FIRST_MS ?? 28_000)
        const until = Date.now() + total
        while (Date.now() < until) {
          res.write(': ping keep-alive\n\n')
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
      }
      if (process.env.MOCK_REASONING === '1') {
        await streamReasoning(res, reasoningRound1)
      }
      const call = {
        index: 0,
        id: 'call_mock_1',
        type: 'function',
        function: {
          name: 'write_file',
          arguments: JSON.stringify({
            path: 'landing.html',
            content:
              '<!doctype html>\n<html><head><meta charset="utf-8"><title>Mock Landing</title>\n<style>body{font-family:system-ui;margin:0;display:grid;place-items:center;height:100vh;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff}main{text-align:center}h1{font-size:42px;margin:0 0 8px}p{opacity:.85;margin:0 0 24px}#clock{font-size:30px;font-variant-numeric:tabular-nums;background:rgba(255,255,255,.14);padding:10px 22px;border-radius:999px}button{margin-top:20px;font-size:16px;padding:10px 24px;border:0;border-radius:999px;cursor:pointer}#clicks{margin-top:14px;opacity:.85}</style></head>\n<body><main><h1>Mock Landing Page</h1><p>Built by the real agent engine.</p><div id="clock">--:--:--</div><button onclick="bump()">I am alive — click me</button><div id="clicks">0 clicks</div>\n<script>const tick=()=>{document.getElementById("clock").textContent=new Date().toLocaleTimeString()};tick();setInterval(tick,1000);let n=0;const bump=()=>{n++;document.getElementById("clicks").textContent=n+(n===1?" click":" clicks")}</script></main>\n</body>\n</html>\n',
          }),
        },
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30 } })
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }

    if (toolsRound === 2 && process.env.MOCK_STOP_HANG === '1') {
      // Stream the tool round, then hang — user presses Stop → checkpoint saved
      const call = {
        index: 0,
        id: 'call_hang_1',
        type: 'function',
        function: {
          name: 'write_file',
          arguments: JSON.stringify({ path: 'part2.html', content: '<html><body>part2</body></html>' }),
        },
      }
      sse(res, { choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] })
      sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      return // keep the stream open
    }

    // Final answer round
    if (process.env.MOCK_REASONING === '1') {
      await streamReasoning(res, reasoningRound2)
    }
    sse(res, { choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
    for (const chunk of finalAnswer.match(/.{1,18}/g) ?? []) {
      sse(res, { choices: [{ index: 0, delta: { content: chunk } }] })
    }
    sse(res, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 220, completion_tokens: 45 } })
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }

  res.writeHead(404)
  res.end('not found')
})

const MOCK_PORT = Number(process.env.MOCK_PORT ?? 8788)
server.listen(MOCK_PORT, '127.0.0.1', () => console.log(`mock provider on http://127.0.0.1:${MOCK_PORT}/v1`))
