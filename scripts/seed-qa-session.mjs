#!/usr/bin/env node
// seed-qa-session.mjs — seeds realistic conversations into the local dev app's
// IndexedDB (no network needed) so the chat layout can be audited on phones.
// Usage: node scripts/seed-qa-session.mjs <baseURL>
import { execFileSync } from 'node:child_process'
const [baseURL] = process.argv.slice(2)
const ab = (...args) => execFileSync('agent-browser', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

const REPLY = `Here is a compact overview you can act on.

## What changed

The **composer** now keeps one column on phones, so the mic and send buttons stay inside the screen even at 320px wide. Long words like \`internationalization\` wrap instead of pushing the box outward.

| Area | Before | After |
|---|---|---|
| Welcome page | fixed 640px | follows the screen |
| Composer | clipped on the right | fits with 16px margins |
| Tables | overflowed | scroll inside their card |

### Steps to verify

1. Open the app on a phone.
2. Send a message with a long word and a code block.
3. Rotate the device and check the composer again.

\`\`\`ts
export const fit = (width: number) => Math.min(width, window.innerWidth - 32)
console.log(fit(390), fit(320))
\`\`\`

- First bullet with a reasonably long sentence to see how wrapping behaves on a narrow screen.
- Stress line: \`aVeryLongIdentifierNameThatDoesNotBreakAnywhere__us_east_1_primary_storage_cluster_a_2027\` and https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/end
- Second bullet with \`inline code\` and a [link](https://example.com/a/very/long/path/that/should/wrap/instead/of/overflowing/the/screen).

> Tables scroll horizontally inside their own card, so a wide table never widens the page.`

const WIDE_TABLE = `## عرض تجريبي: جدول عريض يتجاوز الشاشة

| الخدمة | المعرّف الفريد للمزوّد | الحالة التشغيلية | المنطقة | ملاحظات |
|---|---|---|---|---|
| التخزين الموزّع | \`us-east-1.primary.storage.cluster-a\` | يعمل بشكل طبيعي | أمريكا الشمالية | لا شيء |
| البثّ المباشر | \`eu-west-2.streaming.edge.cluster-b\` | يحتاج مراجعة | أوروبا | تأخير 120ms |

\`\`\`json
{ "service": "gemo-chat", "region": "auto", "limits": { "contextTokens": 262144, "outputTokens": 65536 } }
\`\`\``

const SEED = `(async () => {
  const db = await import('/src/services/chat/db.js')
  const now = Date.now()
  const user = (id, content, at) => ({ id, role: 'user', content, files: [], createdAt: at })
  const assistant = (id, at, blocks) => ({ id, role: 'assistant', createdAt: at, model: 'gpt-6-luna', thinking: true, prefix: false, status: 'done', stopReason: 'end_turn', blocks })
  const messages = [
    user('qa-u1', 'Summarize the phone layout fixes with a table and a code sample.', now - 120000),
    assistant('qa-a1', now - 119000, [
      { type: 'thinking', thinking: 'The user wants a summary with a table and code. Keep it compact and concrete.\\n\\nI should show the before/after as a three-column table, add a short numbered checklist, and keep the TypeScript snippet under five lines so it stays readable on a phone.', done: true, startedAt: now - 119000, endedAt: now - 118200, elapsedSeconds: 0.8 },
      { type: 'text', text: ${JSON.stringify(REPLY)} },
    ]),
    user('qa-u2', 'وأعطني جدولاً عريضاً بالعربي مع JSON', now - 60000),
    assistant('qa-a2', now - 59000, [
      { type: 'thinking', thinking: 'المستخدم يريد جدولاً عريضاً بالعربية مع مثال JSON لاختبار العرض من اليمين إلى اليسار.', done: true, startedAt: now - 59000, endedAt: now - 58500, elapsedSeconds: 0.5 },
      { type: 'text', text: ${JSON.stringify(WIDE_TABLE)} },
    ]),
  ]
  await db.saveSession({ id: 'qa-mobile', title: 'QA mobile layout', createdAt: now - 121000, updatedAt: now, messages }, [])
  return 'seeded ' + messages.length
})()`

ab('open', baseURL + '/')
ab('wait', '--load', 'networkidle')
await new Promise((r) => setTimeout(r, 800))
console.log(ab('eval', SEED))
