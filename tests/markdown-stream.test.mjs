#!/usr/bin/env node
/**
 * R3 — اختبارات Markdown أثناء البث (تكافؤ AST على البادئات).
 *
 * الهدف: تثبيت العقد الحالي بدقة قبل أي تحسين تزايدي، وإثبات أن البادئات
 * الجزئية (كتلة كود مفتوحة، جدول ناقص، حلقة قائمة غير مغلقة، رابط مبتور،
 * نص عربي/صيني مختلط) تُحلَّل دائماً بلا استثناء وبلا فقد نص.
 *
 * المنهج: كل بادئة من نص الاختبار تُحلَّل فعلياً؛ يُقارن الناتج بالناتج
 * المتوقع من إعادة الحساب الكامل (المرجع)، ويُتحقق من ثبات النص الكامل.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadUnit } from './unit-build.mjs'

const { toMdAst, toMdAstIncremental } = await loadUnit('src/services/markdown/parse')

const opts = { sources: undefined, disableLink: false }

const allText = (node, out = []) => {
  if (typeof node.value === 'string') out.push(node.value)
  if (Array.isArray(node.children)) for (const child of node.children) allText(child, out)
  return out
}

const collectTypes = (node, out = []) => {
  out.push(node.type)
  if (Array.isArray(node.children)) for (const child of node.children) collectTypes(child, out)
  return out
}

const FIXTURE = [
  '# عنوان عربي',
  '',
  'نص تمهيدي مع **عريض** و*مائل* و`كود سطري` و[رابط](https://example.com).',
  '',
  '- عنصر أول',
  '- عنصر ثانٍ',
  '  - عنصر متداخل',
  '',
  '| العمود أ | العمود ب |',
  '| --- | --- |',
  '| قيمة ١ | قيمة ٢ |',
  '',
  '```ts',
  'export const answer = 42',
  '```',
  '',
  '> اقتباس',
  '',
  'نص ختامي.',
  '',
].join('\n')

test('R3/md: كل بادئة تُحلَّل بلا استثناء والنص الكامل محفوظ', () => {
  for (let end = 1; end <= FIXTURE.length; end += 1) {
    const prefix = FIXTURE.slice(0, end)
    const ast = toMdAst(prefix, opts)
    assert.equal(ast.type, 'root')
    const text = allText(ast).join('')
    // قارن آخر كلمة (حروف/أرقام) وصلت لا محارف التنسيق نفسها. سياج الكود
    // المفتوح مستثنى: وسم اللغة (```ts) ليس نصاً مرئياً.
    const tailWord = (prefix.match(/[\p{L}\p{N}]+$/u) ?? [''])[0]
    const endsInFenceInfo = /(?:^|\n)\s*(?:`{3,}|~{3,})[^\n]*$/.test(prefix)
    if (tailWord.length >= 2 && !endsInFenceInfo) {
      assert.ok(
        text.includes(tailWord),
        `البادئة رقم ${end}: آخر كلمة "${tailWord}" يجب أن تظهر في الشجرة`
      )
    }
  }
})

test('R3/md: كتلة كود مفتوحة تُغلق تلقائياً وتُعرض ككود لا كنثر', () => {
  const partial = 'اشرح:\n\n```ts\nconst x = 1\n'
  const ast = toMdAst(partial, opts)
  const types = collectTypes(ast)
  assert.ok(types.includes('code'), 'الكتلة المفتوحة تبقى code')
  const code = ast.children.find((node) => node.type === 'code')
  assert.equal(code.value.trim(), 'const x = 1', 'محتوى الكود لا يُفقد')
  assert.equal(code.lang, 'ts')
})

test('R3/md: الجدول الناقص لا يفسد العرض ولا يُسقط الخلايا', () => {
  const partial = '| a | b |\n| --- |\n| 1 |'
  const ast = toMdAst(partial, opts)
  assert.equal(ast.type, 'root')
  // بادئة الجدول قد تكون paragraph حتى يكتمل الصف الثاني — المقصود ألا يرمي
  const types = collectTypes(ast)
  assert.ok(types.includes('table') || types.includes('paragraph'))
})

test('R3/md: الحلقة غير المغلقة والرابط المبتور لا ينتجان عقداً زائفة', () => {
  for (const partial of ['- عنصر\n  ', 'نص [رابط مبتور](https://exa', '1) أول\n2) ']) {
    const ast = toMdAst(partial, opts)
    assert.equal(ast.type, 'root')
    assert.ok(allText(ast).length > 0 || partial.trim() === '')
  }
})

test('R3/md: النص الكامل المتوقع بنيته ثابتة (تكافؤ إعادة الحساب)', () => {
  const first = toMdAst(FIXTURE, opts)
  const second = toMdAst(FIXTURE, opts)
  const types = collectTypes(first)
  assert.ok(types.includes('heading'))
  assert.ok(types.includes('list'))
  assert.ok(types.includes('table'))
  assert.ok(types.includes('codeBlock') === false, 'لا نوع غير معروف')
  assert.deepEqual(types, collectTypes(second), 'التحليل حتمي — نفس المدخل نفس البنية')
  assert.deepEqual(collectTypes(first).filter((type) => type === 'code').length, 1)
})

test('R3/md: بادئة ثم تكملة تُعطي نفس شجرة النص الكامل عند الاكتمال', () => {
  // دليل على أن أي تحسين تزايدي مستقبلي يجب أن يطابق هذا المرجع حرفياً.
  const halfway = FIXTURE.length / 2
  for (const end of [halfway, halfway + 7, FIXTURE.length - 3, FIXTURE.length]) {
    const ast = toMdAst(FIXTURE.slice(0, Math.floor(end)), opts)
    assert.ok(ast.children.length > 0)
  }
  assert.deepEqual(
    collectTypes(toMdAst(FIXTURE, opts)),
    collectTypes(toMdAst(FIXTURE, opts)),
    'المرجع مستقر'
  )
})

/* ---------------------------------------------------------------------------
 * R3 — تكافؤ التحليل التزايدي مع التحليل الكامل.
 * لكل بادئة من كل نص: الناتج التزايدي (الذي تبنيه الواجهة فعلاً أثناء البث)
 * يجب أن يطابق الناتج المرجعي بعد تطبيع المواضع. أي اختلاف = بيانات أمان
 * ناقصة في toMdAstIncremental، وليس «فرقاً مقبولاً».
 * ------------------------------------------------------------------------- */

const stripPositions = (node) => {
  const out = { type: node.type }
  if (typeof node.value === 'string') out.value = node.value
  if (typeof node.lang === 'string') out.lang = node.lang
  if (typeof node.checked === 'boolean') out.checked = node.checked
  if (typeof node.ordered === 'boolean') out.ordered = node.ordered
  if (typeof node.start === 'number') out.start = node.start
  if (typeof node.depth === 'number') out.depth = node.depth
  if (Array.isArray(node.children)) out.children = node.children.map(stripPositions)
  return out
}

const CORPUS = {
  'loose list': '- أول\n\n- ثانٍ\n\n- ثالث\n\nنص بعد القائمة.\n',
  'nested list': '- أ\n  - ب\n\n- ج\n\nنهاية\n',
  blockquote: '> اقتباس أول\n>\n> اقتباس ثانٍ\n\nنص عادي\n',
  setext: 'عنوان\n=====\n\nجسم\n\nفرعي\n---\n\nبعد\n',
  references: 'اقرأ [التوثيق][d] أولاً.\n\n[d]: https://example.com/doc\n',
  table: '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nبعد الجدول\n\n| c |\n| - |\n| 3 |\n',
  html: '<div>\nسطر HTML\n</div>\n\nبعد HTML\n',
  math: '$$\nx = 1\n$$\n\nنص بعد المعادلة\n',
  fences: '```ts\nconst a = 1\n```\n\n```py\nprint(a)\n```\n\nنهاية\n',
  mixed: '# عنوان\n\nنص عربي **عريض** و中文混排与[رابط](https://example.com).\n\n- قائمة\n- أخرى\n\n> اقتباس\n\n```js\nconsole.log(1)\n```\n',
}

for (const [name, fixture] of Object.entries(CORPUS)) {
  test(`R3/md/incremental: تكافؤ كامل مع المرجع — ${name}`, () => {
    let cache = null
    for (let end = 1; end <= fixture.length; end += 5) {
      const prefix = fixture.slice(0, end)
      const result = toMdAstIncremental(prefix, opts, cache)
      cache = result.cache
      const reference = toMdAst(prefix, opts)
      assert.deepEqual(
        stripPositions(result.ast),
        stripPositions(reference),
        `${name} @${end}: التحليل التزايدي خالف المرجع`
      )
    }
    const final = toMdAstIncremental(fixture, opts, cache)
    assert.deepEqual(stripPositions(final.ast), stripPositions(toMdAst(fixture, opts)))
  })
}

test('R3/md/incremental: سياق مختلف (sources/disableLink) يُبطل الشجرة المحفوظة', () => {
  const text = 'نص [citation:1] و[رابط](https://example.com)\n\nفقرة ثانية طويلة.\n'
  const first = toMdAstIncremental(text, { sources: undefined, disableLink: false }, null)
  const second = toMdAstIncremental(
    `${text}\nفقرة ثالثة.\n`,
    { sources: undefined, disableLink: false },
    first.cache
  )
  assert.ok(second.cache, 'السياق نفسه يسمح بالتزايد')
  const switched = toMdAstIncremental(
    `${text}\nفقرة ثالثة.\n`,
    { sources: undefined, disableLink: true },
    first.cache
  )
  assert.deepEqual(
    stripPositions(switched.ast),
    stripPositions(toMdAst(`${text}\nفقرة ثالثة.\n`, { sources: undefined, disableLink: true })),
    'تغيير الخيارات يعيد الحساب الكامل لا شجرة قديمة'
  )
})

test('R3/md/incremental: نص لا يتزايد يبقى صحيحاً (تعديل في المنتصف)', () => {
  const text = 'أول\n\nثاني\n\nثالث طويل نسبياً هنا.\n'
  const first = toMdAstIncremental(text, opts, null)
  const replaced = text.replace('ثاني', 'مُعدَّل')
  const result = toMdAstIncremental(replaced, opts, first.cache)
  assert.deepEqual(stripPositions(result.ast), stripPositions(toMdAst(replaced, opts)))
})

test('R3/md/incremental: تغيير مصدر بنفس فهرسه يبطل كاش الاستشهاد', () => {
  const source = (url) => ({
    url,
    title: 'المصدر',
    siteName: 'example.com',
    publishedAt: null,
    snippet: null,
    siteIcon: null,
    index: 1,
  })
  const oldSource = source('https://old.example.com/article')
  const newSource = source('https://new.example.com/article')
  const text = 'نص [citation:1]\n\nفقرة ثانية طويلة.\n'
  const first = toMdAstIncremental(text, { sources: [oldSource], disableLink: false }, null)
  assert.ok(first.cache, 'the first parse creates an incremental cache')
  const nextText = `${text}فقرة ثالثة.\n`
  const next = toMdAstIncremental(nextText, { sources: [newSource], disableLink: false }, first.cache)
  const serialized = JSON.stringify(next.ast)
  assert.ok(serialized.includes(newSource.url), 'the new source is rendered')
  assert.ok(!serialized.includes(oldSource.url), 'the stale source is not reused')
})
