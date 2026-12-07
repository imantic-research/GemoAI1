#!/usr/bin/env node
/**
 * Gemo v1.19.0 — Local Process Backend LIVE Gate (P3/P8/P9):
 * يبدأ الخادم الحقيقي (backend/process_server.py) على منفذ عشوائي ثم يتحقق
 * من كل عقد التنفيذ الفعلي بعمليات حقيقية (لا محاكاة):
 *   - exec حقيقي (node/python/shell/git) بمخرجات وexit code حقيقية؛
 *   - spawn + تدفق stdout/stderr جزئي (sinceSeq) + wait + exit code؛
 *   - kill حقيقي (إشارة قاتلة فعلًا)؛
 *   - مهلة صارمة (sleep 10 بمهلة 1s → قتل + رسالة)؛
 *   - حدود مساحة العمل (cwd خارج الجذر يُرفض — symlink-safe realpath)؛
 *   - فلترة أسرار البيئة (GEMO_/SECRET/TOKEN لا تصل للعملية)؛
 *   - اكتشاف منفذ حر حقيقي؛
 *   - زوج الاقتران: بلا Authorization → 401 (حماية CSRF/غير المصرح به).
 * تنظيف: يقتل الخادم وكل أبنائه في النهاية (cleanup عند الإطفاء).
 * Run: node scripts/test-local-backend-live.mjs
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = String(8700 + Math.floor(Math.random() * 200))
const TOKEN = 'test_' + Math.random().toString(36).slice(2)
const ROOT = process.cwd()

const server = spawn('python3', ['backend/process_server.py'], {
  cwd: ROOT,
  env: {
    ...process.env,
    GEMO_PROCESS_PORT: PORT,
    GEMO_PROCESS_TOKEN: TOKEN,
    GEMO_PROCESS_WORKSPACE: ROOT,
    GEMO_SECRET_KEY: 'must-not-leak',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
server.stdout.on('data', () => {})
server.stderr.on('data', () => {})

const B = `http://127.0.0.1:${PORT}`
const H = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`) }
}

const post = async (path, body) => {
  const response = await fetch(`${B}${path}`, {
    method: 'POST',
    headers: H,
    body: JSON.stringify(body ?? {}),
  })
  return response.json()
}
const get = async (path, headers) => {
  const response = await fetch(`${B}${path}`, { headers: headers ?? H })
  return { status: response.status, json: await response.json().catch(() => null) }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  // انتظار جاهزية الخادم (حقيقي — ping متكرر)
  let up = false
  for (let i = 0; i < 40; i += 1) {
    try {
      const response = await fetch(`${B}/health`, { headers: H })
      if (response.ok) { up = true; break }
    } catch { /* not yet */ }
    await sleep(150)
  }
  check('LIVE server starts and answers /health with pairing token', up)

  // 1) بلا توكن → 401 (P8)
  const noAuth = await get('/health', { 'Content-Type': 'application/json' })
  check('LIVE unauthorized request rejected (401)', noAuth.status === 401)

  // 2) exec حقيقي — node
  const nodeExec = await post('/exec', { command: 'node -e "console.log(6*7)"', cwd: '.' })
  check('LIVE real node execution', nodeExec.ok === true && nodeExec.stdout.trim() === '42' && nodeExec.exitCode === 0, `stdout="${nodeExec.stdout.trim()}"`)

  // 3) exec حقيقي — python
  const pyExec = await post('/exec', { command: 'python3 -c "print(7*6)"', cwd: '.' })
  check('LIVE real python execution', pyExec.ok === true && pyExec.stdout.trim() === '42', `stdout="${pyExec.stdout.trim()}"`)

  // 4) exec حقيقي — shell pipe
  const shExec = await post('/exec', { command: 'echo gemo | tr a-z A-Z && ls package.json', cwd: '.' })
  check('LIVE real shell execution', shExec.ok === true && shExec.stdout.includes('GEMO') && shExec.stdout.includes('package.json'))

  // 5) exec حقيقي — git (من مستودع العمل الحقيقي)
  const gitExec = await post('/exec', { command: 'git --version', cwd: '.' })
  check('LIVE real git execution', gitExec.ok === true && /git version \d/.test(gitExec.stdout), gitExec.stdout.trim())

  // 6) exit code خطأ حقيقي
  const failExec = await post('/exec', { command: 'node -e "process.exit(3)"', cwd: '.' })
  check('LIVE real exit code propagation', failExec.ok === false && failExec.exitCode === 3)

  // 7) spawn + تدفق جزئي + wait
  const spawned = await post('/process/spawn', { command: 'for i in 1 2 3 4; do echo line-$i; sleep 0.35; done', cwd: '.', timeoutMs: 30_000 })
  check('LIVE spawn returns real pid', spawned.ok === true && typeof spawned.pid === 'number' && spawned.pid > 0, `pid=${spawned.pid}`)
  await sleep(800)
  const partial = await post('/process/read', { processId: spawned.processId, sinceSeq: 1 })
  check('LIVE streamed output with sinceSeq', Array.isArray(partial.events) && partial.events.length >= 1 && partial.events.every((e) => e.seq > 1), `events=${partial.events?.length}`)
  const waited = await post('/process/wait', { processId: spawned.processId, timeoutMs: 10_000 })
  check('LIVE wait collects real exit code 0', waited.finished === true && waited.exitCode === 0)

  // 8) kill حقيقي
  const longRunning = await post('/process/spawn', { command: 'sleep 60', cwd: '.' })
  const killed = await post('/process/kill', { processId: longRunning.processId })
  const afterKill = await post('/process/wait', { processId: longRunning.processId, timeoutMs: 3000 })
  check('LIVE real kill signal', killed.ok === true && afterKill.finished === true && afterKill.exitCode === -9, `exit=${afterKill.exitCode}`)

  // 9) مهلة صارمة
  const timeoutExec = await post('/exec', { command: 'sleep 10', cwd: '.', timeoutMs: 1000 })
  check('LIVE hard timeout kills process', timeoutExec.ok === false && /timeout/.test(timeoutExec.stderr), timeoutExec.stderr)

  // 10) حدود مساحة العمل (P8 — realpath)
  const escape = await post('/exec', { command: 'ls', cwd: '../../..' })
  check('LIVE workspace boundary enforced', escape.ok === false && /escapes workspace/.test(escape.error ?? ''), escape.error)

  // 11) فلترة أسرار البيئة (P8)
  const envLeak = await post('/exec', { command: 'sh -c "env | grep -E \'GEMO_SECRET|SECRET\' | wc -l"', cwd: '.', env: { GEMO_SECRET_KEY: 'leak', MY_SECRET: 'leak', SAFE_FLAG: 'ok' } })
  check('LIVE env secrets filtered from children', envLeak.stdout.trim() === '0', `matches=${envLeak.stdout.trim()}`)

  // 12) اكتشاف منفذ حر حقيقي
  const port = await post('/ports/free', { from: 9000, to: 9500 })
  check('LIVE free port discovery', port.ok === true && typeof port.port === 'number' && port.port >= 9000, `port=${port.port}`)

  // 13) قائمة العمليات + التنظيف الكامل
  const list = await post('/process/list', {})
  check('LIVE process list real', list.ok === true && Array.isArray(list.processes) && list.processes.length >= 2)
  const cleanup = await post('/process/cleanup', {})
  const listAfter = await post('/process/list', {})
  check('LIVE cleanup kills all children', cleanup.ok === true && listAfter.processes.every((p) => p.finished === true))

  // 14) ملفات داخل الحدود
  const files = await post('/files/list', { prefix: 'backend' })
  check('LIVE workspace file listing', files.ok === true && files.files.some((f) => f.path.includes('process_server.py')))
} catch (error) {
  check('LIVE gate ran without harness crash', false, String(error))
} finally {
  server.kill('SIGKILL')
}

console.log(`\n=== Local Process Backend LIVE Gate: ${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
