#!/usr/bin/env node
import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
  clear() {
    this.store.clear()
  },
}
globalThis.__API_ORIGIN__ ??= 'http://127.0.0.1:1'

class FakeFileReader {
  readAsDataURL(blob) {
    queueMicrotask(() => {
      this.result = `data:blob;size=${blob.size}`
      this.onload?.()
    })
  }
}
globalThis.FileReader = FakeFileReader

const { imageCompress, openaiRequest, contextPlan } = await (
  await import('../scripts/unit-build.mjs')
).buildAndGet()

const { planDimensions, needsCompression, chooseMime, estimateImageTokens, TARGET_BYTES, MAX_SIDE, SMALL_BYPASS_BYTES } =
  imageCompress
const { toUserMessage, estimateContentTokens, toOpenAIMessages, planContextRounds } = openaiRequest

const imageFile = (id, name, width, height, extra = {}) => ({
  id,
  serverId: null,
  name,
  size: 1000,
  isImage: true,
  mimeType: 'image/png',
  width,
  height,
  ...extra,
})
const user = (id, content, files = []) => ({ id, role: 'user', content, files, createdAt: 0 })
const assistant = (id, text) => ({
  id,
  role: 'assistant',
  status: 'done',
  blocks: [{ type: 'text', text }],
  createdAt: 0,
})

test('vision/compress: planDimensions scales 5000×3000 to 2048×1229 and never upscales', () => {
  assert.equal(MAX_SIDE, 2048)
  assert.equal(SMALL_BYPASS_BYTES, 256 * 1024)
  assert.equal(TARGET_BYTES, 600 * 1024)
  assert.deepEqual(planDimensions(5000, 3000), { width: 2048, height: 1229 })
  assert.deepEqual(planDimensions(1000, 800), { width: 1000, height: 800 })
  const small = planDimensions(400, 300)
  assert.deepEqual(small, { width: 400, height: 300 })
})

test('vision/compress: small images bypass compression without quality loss', () => {
  assert.equal(needsCompression(1900, 1200, 100 * 1024, 'image/jpeg'), false)
  assert.equal(needsCompression(5000, 3000, 100 * 1024, 'image/jpeg'), true)
  assert.equal(needsCompression(1900, 1200, 400 * 1024, 'image/png'), true)
})

test('vision/compress: chooseMime keeps alpha, small PNG and falls back to JPEG', () => {
  assert.equal(chooseMime(true, true, 100 * 1024), 'image/webp')
  assert.equal(chooseMime(true, false, 900 * 1024), 'image/webp')
  assert.equal(chooseMime(false, true, 100 * 1024), 'image/png')
  assert.equal(chooseMime(false, false, 900 * 1024), 'image/jpeg')
  assert.equal(chooseMime(false, true, 900 * 1024), 'image/jpeg')
})

test('vision/compress: estimateImageTokens matches live measurements with a floor of 184', () => {
  assert.equal(estimateImageTokens(1600, 2000), 1017)
  assert.equal(estimateImageTokens(64, 64), 184)
})

test('vision/context: old-round image without URL becomes a text placeholder, current image stays image_url', () => {
  const oldImage = imageFile('old-img', 'beach.jpg', 1600, 2000)
  const history = [user('u1', 'look at this', [oldImage]), assistant('a1', 'nice')]
  const currentImage = imageFile('new-img', 'chart.png', 1200, 900)
  const question = user('u2', 'and this one', [currentImage])
  const images = new Map([['new-img', 'data:image/png;base64,AAAA']])
  const texts = new Map()

  const oldMessage = toUserMessage(history[0], images, texts)
  assert.ok(Array.isArray(oldMessage.content))
  const placeholder = oldMessage.content.find((part) => part.type === 'text')
  assert.ok(placeholder)
  assert.equal(placeholder.text.includes('beach.jpg'), true)
  assert.equal(placeholder.text.includes('1600×2000'), true)
  assert.equal(oldMessage.content.some((part) => part.type === 'image_url'), false)

  const currentMessage = toUserMessage(question, images, texts)
  assert.ok(Array.isArray(currentMessage.content))
  assert.ok(currentMessage.content.some((part) => part.type === 'image_url'))

  const messages = toOpenAIMessages('system', history, question, images)
  const sentText = JSON.stringify(messages)
  assert.equal(sentText.includes('beach.jpg'), true)
  assert.equal(sentText.includes('data:image/png;base64,AAAA'), true)
})

test('vision/context: estimateContentTokens reads real dimensions instead of the constant 1100', () => {
  const content = [{ type: 'image_url', image_url: { url: 'fake://image' } }]
  const dims = new Map([['fake://image', { width: 1600, height: 2000 }]])
  assert.equal(estimateContentTokens(content, dims), 1017)
  assert.equal(estimateContentTokens(content), 1100)
})

test('vision/plan: two image rounds and a tight budget drop the older round first', () => {
  const older = imageFile('plan-old', 'old.png', 2048, 2048)
  const newer = imageFile('plan-new', 'new.png', 2048, 2048)
  const history = [
    user('u1', 'q1', [older]),
    assistant('a1', 'a1'),
    user('u2', 'q2', [newer]),
    assistant('a2', 'a2'),
  ]
  const question = user('q', 'now')
  const plan = planContextRounds(history, question, 3700, {})
  const keptIds = plan.rounds.map((round) => round.user.id)
  assert.equal(plan.omitted, 1)
  assert.deepEqual(keptIds, ['u2'])
  assert.equal(contextPlan.roundCostTokens(history[0]) >= estimateImageTokens(2048, 2048), true)
})
