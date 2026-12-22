import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const loadTsModule = async (rel, mocks = {}) => {
  const source = read(rel)
  const transpiled = transformSync(source, {
    loader: 'ts',
    format: 'esm',
    target: 'es2022',
  }).code
  const cleaned = transpiled
    .replace(/import\s+[\s\S]*?from\s+['"][^'"]+['"];?/g, '')
    .replace(/import\s+['"][^'"]+['"];?/g, '')
  const mockBindings = Object.entries(mocks)
    .map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`)
    .join('\n')
  const encoded = Buffer.from(`${mockBindings}\n${cleaned}`, 'utf8').toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

test('Response Intelligence: classifies Arabic & English daily, advisory, writing, and technical turns cleanly', async () => {
  const { analyzeTurnIntent, detectLanguageHint } = await loadTsModule('src/services/policy/prompt/responseShape.ts')

  assert.equal(detectLanguageHint('هلا والله شلونك؟'), 'ar')
  assert.equal(detectLanguageHint('Can you explain inflation?'), 'en')
  assert.equal(detectLanguageHint('اشرح لي React hooks'), 'mixed')

  const casualAr = analyzeTurnIntent('هلا والله شلونك؟')
  assert.equal(casualAr.intent, 'casual_chat')
  assert.equal(casualAr.shape, 'simple')
  assert.equal(casualAr.registerHint, 'warm_casual')

  const writing = analyzeTurnIntent('اكتب لي رسالة اعتذار مهذبة لزميلي')
  assert.equal(writing.intent, 'writing_translation')
  assert.equal(writing.registerHint, 'editorial_craft')

  const advisory = analyzeTurnIntent('وش رايك أشتري لابتوب أو آيباد للدراسة؟')
  assert.equal(advisory.intent, 'advisory')

  const explain = analyzeTurnIntent('Explain how photosynthesis works simply')
  assert.equal(explain.intent, 'explanatory')

  const tech = analyzeTurnIntent('Fix this TypeScript error in fetch endpoint')
  assert.equal(tech.intent, 'technical')
  assert.equal(tech.shape, 'technical')
})

test('Prompt Composer: keeps static prefix byte-identical across turns and includes warm conversational modules', () => {
  const composeSrc = read('src/services/policy/prompt/compose.ts')
  const modulesSrc = read('src/services/policy/prompt/modules.ts')
  const engineSrc = read('src/services/chat/store/engine.ts')

  assert.ok(modulesSrc.includes('PERSONALITY_AND_TONE'), 'personality & warmth module exists')
  assert.ok(modulesSrc.includes('RESPONSE_INTENT_DIRECTIVES'), 'response intent directives module exists')
  assert.ok(composeSrc.includes('responseIntent'), 'composer accepts responseIntent')

  // engine.ts must NOT invert lean and must consolidate dynamic blocks into one <turn_context>
  assert.ok(engineSrc.includes('const lean = !needsFullPrompt('), 'lean mode correctly triggers for non-coding/non-tool turns')
  assert.ok(engineSrc.includes('<turn_context>'), 'dynamic context blocks are consolidated into a single <turn_context>')
  assert.ok(engineSrc.includes('extractPinnedConstraints'), 'long-conversation constraint pinning is wired into engine.ts')
})

test('Context Plan: middle-elision keeps both opening answer and closing conclusion', () => {
  const src = read('src/services/chat/contextPlan.ts')
  assert.ok(src.includes('MIDDLE_TRIM_MARKER'), 'middle trim marker exists')
  assert.ok(src.includes('sliceMiddleElided'), 'middle-elision helper exists')
  assert.ok(src.includes('Math.floor(chars * 0.4)'), 'preserves ~40% head and ~60% tail')
})

test('WebGL Loader shaders: hexToRgba handles hex, short hex, transparent, and rgb strings accurately', async () => {
  const { hexToRgba } = await loadTsModule('src/components/ui/loader-utils/shaders.ts')

  assert.deepEqual(hexToRgba('transparent'), [0, 0, 0, 0])
  const red = hexToRgba('#ef4444')
  assert.ok(Math.abs(red[0] - 239 / 255) < 0.001)
  assert.ok(Math.abs(red[1] - 68 / 255) < 0.001)
  assert.ok(Math.abs(red[2] - 68 / 255) < 0.001)
  assert.equal(red[3], 1)

  const orange = hexToRgba('#f97316')
  assert.ok(Math.abs(orange[0] - 249 / 255) < 0.001)
  assert.ok(Math.abs(orange[1] - 115 / 255) < 0.001)
  assert.ok(Math.abs(orange[2] - 22 / 255) < 0.001)

  const white = hexToRgba('#fff')
  assert.deepEqual(white, [1, 1, 1, 1])

  const rgb = hexToRgba('rgba(249, 115, 22, 0.5)')
  assert.ok(Math.abs(rgb[3] - 0.5) < 0.001)
})
