#!/usr/bin/env node
/**
 * v2.9.1 — اختبارات انحدار جذر البث (worker).
 *
 * تقرير المستخدم: نص متكرر متداخل («هلا فيهلا فيك! كيفك! كيف أق أقدر
 * أساعدك اليومدر أساعدك اليوم؟؟»)، كتل كود مشوهة، وانقطاع «connection
 * interrupted mid-stream». الجذران المُختبران هنا:
 *
 *  1. الكتابة المزدوجة: proxyGemoStream كان يكتب كل إطار مرتين (خام +
 *    معاد صياغته). تُختبر الوحدة الصرفة worker/src/sseReframe.ts تحت
 *    تجزيئات شنكات عدائية (حدود منتصف الإطار، CRLF مشطور، أسطر \r
 *    متفردة، أسطر data متعددة لحدث واحد) — كل حدث يخرج مرة واحدة
 *    فقط، والنص المُجمَّع من الحدود يساوي الأصل حرفياً.
 *  2. [DONE] المصنَّع: كان يُكتب في finally دائماً حتى بعد انقطاع
 *    المزوّد — فيسوّى الرد المبتور «مكتمل» عند العميل. تُثبت الاختبارات
 *    القرائية أن مصدر الـWorker لم يعد يصنعه ولا يكتب بايتات خام.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadUnit } from './unit-build.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(resolve(root, rel), 'utf8')

const { SSEReframer, translateModelFrame } = await loadUnit('worker/src/sseReframe')

/** تغذية سلسلة نصية عبر شنكات بحجم ثابت — محاكاة reader.read() الحقيقي. */
const feed = (reframer, text, chunkSize) => {
  const out = []
  for (let i = 0; i < text.length; i += chunkSize) {
    out.push(...reframer.push(text.slice(i, i + chunkSize)))
  }
  return out
}

const frame = (payload) => `data: ${payload}\n\n`

test('P0/1: كل إطار يخرج مرة واحدة — لا تكرار مهما قسّمت الشنكات', () => {
  const deltas = ['هلا فيك! كيفك!', ' كيف أقدر أساعدك اليوم؟؟']
  const stream = deltas.map((d) => frame(JSON.stringify({ choices: [{ delta: { content: d } }] }))).join('')
  for (const chunkSize of [1, 2, 3, 5, 7, 13, 40, 1000]) {
    const reframer = new SSEReframer()
    const events = feed(reframer, stream, chunkSize)
    const contents = events.map((data) => JSON.parse(data).choices[0].delta.content)
    assert.deepEqual(
      contents,
      deltas,
      `chunkSize=${chunkSize}: كل دلتا مرة واحدة بالترتيب — لا تكرار متداخل`
    )
  }
})

test('P0/1: الحدود المشطورة داخل JSON تُرمَّم بلا فقد ولا ازدواج', () => {
  const reframer = new SSEReframer()
  const stream = [
    frame('{"choices":[{"delta":{"content":"أنا Gemo"}}]}'),
    frame('{"choices":[{"delta":{"content":"، مساعد ذكي"}}]}'),
    ': keep-alive comment from upstream\n\n',
    frame('{"choices":[{"delta":{"content":" ومساحة عمل"}}]}'),
    'data: [DONE]\n\n',
  ].join('')
  const events = feed(reframer, stream, 3)
  const text = events
    .map((data) => (data === '[DONE]' ? '' : JSON.parse(data).choices[0].delta.content))
    .join('')
  assert.equal(text, 'أنا Gemo، مساعد ذكي ومساحة عمل')
  assert.equal(events.at(-1), '[DONE]')
})

test('مواصفة SSE: أسطر data: متعددة لحدث واحد تُجمع بـ\\n', () => {
  const reframer = new SSEReframer()
  const events = reframer.push('data: {"a":\ndata: 1}\n\n')
  assert.deepEqual(events, ['{"a":\n1}'])
})

test('مواصفة SSE: فاصلات \\r\\n و \\r المتفردة عبر حدود شنكات', () => {
  const body = 'data: a\r\n\r\ndata: b\r\rdata: [DONE]\r\r'
  for (const chunkSize of [1, 2, 4, 9]) {
    const reframer = new SSEReframer()
    const events = feed(reframer, body, chunkSize)
    assert.deepEqual(events, ['a', 'b', '[DONE]'], `chunkSize=${chunkSize}`)
  }
})

test('CRLF مشطور بين شنكتين: لا حدث وهمي ولا فقد', () => {
  const reframer = new SSEReframer()
  const first = reframer.push('data: hello\r')
  assert.deepEqual(first, [], 'السطر لم يكتمل بعد — لا إرسال مبكر')
  const second = reframer.push('\n\r\ndata: [DONE]\r\n\r\n')
  assert.deepEqual(second, ['hello', '[DONE]'])
})

test('EOF نظيف: الحدث المكتمل الأسطر بلا فاصل يُرسل مرة أخيرة (مواصفة SSE)', () => {
  const reframer = new SSEReframer()
  assert.deepEqual(reframer.push(frame('x')), ['x'], 'إطار كامل بفاصله = إرسال فوري')
  // سطر data كامل لكن فاصل الحدث لم يصل بعد EOF:
  const r2 = new SSEReframer()
  assert.deepEqual(r2.push('data: y'), [], 'لا إرسال قبل فاصل الحدث')
  assert.deepEqual(r2.end(), ['y'], 'EOF يُرسل الحدث المعلق مرة أخيرة')
  assert.deepEqual(r2.end(), [], 'الوحدة فارغة بعد النهاية')
})

test('EOF مبتور: نصف السطر يُهمَل — لم يكن حدثاً يوماً؛ المكتمل يُسلَّم', () => {
  const reframer = new SSEReframer()
  reframer.push('data: A\n') // سطر مكتمل — فاصل الحدث لم يصل بعد
  reframer.push('data: {"truncat') // نصف إطار انقطع في منتصفه
  assert.deepEqual(reframer.endAbrupt(), ['A'], 'المكتمل يُسلَّم والمبتور يُهمَل')
})

test('تعليقات keep-alive من المزوّد لا تُمرر — الـWorker يملك نبضاته', () => {
  const reframer = new SSEReframer()
  const events = reframer.push(': ping\n\n: another\n\ndata: k\n\n')
  assert.deepEqual(events, ['k'])
})

test('سقف النقل لا يعلّق الذاكرة عند بث بلا فواصل', () => {
  const reframer = new SSEReframer()
  const huge = 'data: ' + 'x'.repeat(9 * 1024 * 1024)
  const events = reframer.push(huge) // بلا أي فاصل — كله نصف سطر واحد
  assert.deepEqual(events, [], 'لا أحداث قبل اكتمال سطر')
  // اكتمل بفاصل: يخرج حدث واحد على الأكثر (الرأس المقصوص قد يُسقطه — مقصود)
  // ولا استثناء ولا تعليق — الذاكرة محدودة دائماً.
  const after = reframer.push('\n\n')
  assert.ok(Array.isArray(after) && after.length <= 1, 'الصمام يعمل — لا فريز ولا نمو')
})

// ---------------------------------------------------------------------------
// قراءة المصدر: العلتان الجذريتان في worker/src/index.ts أُزيلتا فعلاً
// ---------------------------------------------------------------------------

const workerIndex = () => read('worker/src/index.ts')
const proxyRegion = () => {
  const src = workerIndex()
  const start = src.indexOf('const proxyGemoStream')
  const end = src.indexOf("Usage scan for a non-streaming completion body", start)
  assert.ok(start > 0 && end > start, 'proxyGemoStream موجودة في المصدر')
  return src.slice(start, end)
}

test('الجذر P0/1 أُزيل: لا كتابة خام للبايتات داخل proxyGemoStream', () => {
  const proxy = proxyRegion()
  assert.ok(
    !proxy.includes('await writer.write(value)'),
    'يجب ألا توجد كتابة خام (writer.write(value)) — كانت تكتب كل إطار مرتين'
  )
  assert.ok(
    proxy.includes('reframer.push('),
    'كل بايتات المزوّد تمر عبر معيد التأطير (إطار واحد لكل حدث)'
  )
})

test('الجذر P0/2 أُزيل: [DONE] لا تُصنَّع في finally — تُمرر فقط من المزوّد', () => {
  const proxy = proxyRegion()
  const finallyStart = proxy.indexOf('} finally {')
  assert.ok(finallyStart > 0, 'الكتلة فيها finally')
  const finallyBlock = proxy.slice(finallyStart)
  assert.ok(
    !finallyBlock.includes('[DONE]'),
    'finally لا يصنع data: [DONE] بعد انقطاع المزوّد — سياسة S6 عند العميل تحكم بصدق'
  )
  assert.ok(
    proxy.includes("data === '[DONE]'"),
    "[DONE] الحقيقية من المزوّد تُمرر كما هي حرفياً"
  )
})

test('بوابة نوع المحتوى: 200 بلا text/event-stream يُصنَّف خطأً صادقاً', () => {
  const src = workerIndex()
  assert.ok(
    src.includes("contentType.includes('text/event-stream')"),
    'البث يُمرَّر فقط إذا كان المحتوى فعلاً text/event-stream'
  )
  assert.ok(
    src.includes('effectiveErrorStatus(upstreamResponse.status, text)'),
    'جسم JSON بحالة 200 يُصنَّف بحالته الدلالية (مثل rate_limit_exceeded → 429)'
  )
})

test('الإطار المُعاد يحمل اسم العلامة الموحدة Gemo-2.7', () => {
  const src = workerIndex()
  assert.ok(
    src.includes('translateModelFrame(data, GEMO_MODEL_ID)'),
    'الترجمة تبقى: اسم النموذج المعروض للعميل دائماً gemo-2.7 عبر الدالة الصرفة'
  )
})

test('ترجمة الإطار: دلتا بلا model تُمرَّر حرفياً بلا تحليل ولا إعادة بناء', () => {
  const delta = '{"choices":[{"delta":{"content":"هلا"}}]}'
  assert.equal(translateModelFrame(delta, 'Gemo-2.7'), delta, 'لا تغيير في بايتات دلتا بلا model')
  assert.equal(translateModelFrame('[DONE]', 'Gemo-2.7'), '[DONE]')
  assert.equal(translateModelFrame('not json at all', 'Gemo-2.7'), 'not json at all')
  const named = JSON.stringify({ model: 'deepseek-v4.1-flash-1017', choices: [{ delta: { content: 'x' } }] })
  assert.deepEqual(JSON.parse(translateModelFrame(named, 'Gemo-2.7')), {
    model: 'Gemo-2.7',
    choices: [{ delta: { content: 'x' } }],
  })
  assert.equal(
    translateModelFrame(named, 'Gemo-2.7').includes('deepseek'),
    false,
    'معرّف المزوّد العلوي لا يظهر للعميل'
  )
  const already = '{"model":"Gemo-2.7","choices":[]}'
  assert.equal(translateModelFrame(already, 'Gemo-2.7'), already, 'الاسم الصحيح لا يُعاد بناؤه')
})
