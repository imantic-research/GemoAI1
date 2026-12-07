#!/usr/bin/env node
/**
 * Gemo v1.18.0 — chat intelligence（ذكاء الشات）单元测试：
 * intentClassifier（مصنف النية الحتمي: مجموعة ذهبية عربي/إنجليزي/صيني — صفر
 * إعلان زائف في السلبيات）· clarify（سؤال توضيح واحد عند المرجع المجهول فقط —
 * سلبيات صارمة: سياق/ذاكرة/هدف صريح = لا سؤال）· reflect（تغطية أجزاء السؤال
 * المركب + أرقام بلا تحقق）.
 * 运行：node scripts/test-chat-intel.mjs
 */
import { buildAndGet } from './unit-build.mjs'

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
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const { intentClassifier: ic, clarify: cl, reflect: rf } = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ============ 1. مصنف النية — الإيجابيات (نية حقيقية) ============
{
  const positives = [
    // عربي — code
    ['اكتب لي كود بايثون يحسب المتوسط', 'code'],
    ['أنشئ دالة جافاسكربت ترتب قائمة', 'code'],
    ['صحح سكربت البايثون هذا', 'code'],
    ['نفذ برنامج يحول العملة', 'code'],
    // عربي — web
    ['ابحث عن أحدث أسعار الذهب في الإنترنت', 'web'],
    ['دوّر على آخر نسخة من React في الويب', 'web'],
    ['ما هي أحدث أخبار الذكاء الاصطناعي اليوم', 'web'],
    // عربي — files
    ['افتح ملف المشروع الرئيسي', 'files'],
    ['عدّل الملفات في مساحة العمل', 'files'],
    ['اقرأ المجلد وارتب ملفاته', 'files'],
    // عربي — data
    ['احسب متوسط هذه الأرقام', 'data'],
    ['حلل بيانات الجدول المرفق', 'data'],
    ['ارسم رسمًا بيانيًا للمبيعات', 'data'],
    // عربي — time
    ['كم الساعة الآن', 'time'],
    ['ما هو التاريخ اليوم', 'time'],
    // إنجليزي
    ['write a python script to sort files', 'code'],
    ['fix the function that parses dates', 'code'],
    ['search the web for latest AI news', 'web'],
    ['look up current bitcoin price online', 'web'],
    ['read the file in the workspace', 'files'],
    ['open the folder and organize files', 'files'],
    ['calculate the average of these numbers', 'data'],
    ['analyze the data table', 'data'],
    ["what's the time now", 'time'],
    // صيني
    ['写一段代码计算总和', 'code'],
    ['在网上搜索最新新闻', 'web'],
    ['打开文件夹读取文件', 'files'],
    ['计算这些数据的平均值', 'data'],
    ['现在几点', 'time'],
  ]
  let correct = 0
  const misses = []
  for (const [text, domain] of positives) {
    const r = ic.classifyChatIntent(text)
    if (r.needTools && r.domain === domain && r.confidence >= 0.6) {
      correct += 1
    } else {
      misses.push(`${text} → ${JSON.stringify(r)}`)
    }
  }
  check(`الإيجابيات: ${correct}/${positives.length} حالة نية صحيحة`, correct === positives.length, misses[0] ?? '')

  const first = ic.classifyChatIntent('اكتب لي كود بايثون يحسب المتوسط')
  check('الإيجابيات: الثقة ≥ 0.6 دائمًا في المضبوطة', first.confidence >= 0.6 && first.needTools === true)
}

// ============ 2. مصنف النية — السلبيات (صفر إعلان زائف) ============
{
  const negatives = [
    'ما هو بايثون ولماذا يشتهر',
    'اشرح لي الفرق بين React وVue نظريًا',
    'من كتب روميو وجولييت',
    'ما رأيك في الذكاء الاصطناعي',
    'قصيدة قصيرة عن البحر',
    'ما تعريف الاقتصاد الكلي',
    'خمس نصائح لتعلم اللغات بسرعة',
    'ما الفرق بين HTTP وHTTPS',
    'لخص لي نظرية النسبية',
    'ما هي عاصمة اليابان القديمة',
    'هل تعتبر الشمس نجمًا أم كوكبًا',
    'ترجم لي عبارة good morning',
    'قل لي نكتة عن المبرمجين',
    'ما هي مكونات الذرة',
    'ما معنى كلمة file في القاموس العام',
    'كيف أتعلم البرمجة من الصفر (نصائح فقط)',
    'What is Python good for conceptually',
    'Explain quantum computing in simple terms',
    'Who invented the telephone',
    '什么是人工智能的意思',
    '差异是什么 React 和 Vue',
    '',
    'hi',
  ]
  let falsePositives = 0
  const leaks = []
  for (const text of negatives) {
    const r = ic.classifyChatIntent(text)
    if (r.needTools) {
      falsePositives += 1
      leaks.push(`${text} → ${JSON.stringify(r)}`)
    }
  }
  check(`السلبيات: صفر إعلان نية زائف (${negatives.length} حالة)`, falsePositives === 0, leaks[0] ?? '')

  check('السلبيات: نص قصير جدًا → لا نية', ic.classifyChatIntent('hi').needTools === false)
  check('السلبيات: نص فارغ → لا نية', ic.classifyChatIntent('').needTools === false && ic.classifyChatIntent('').domain === null)
}

// ============ 3. التوضيح — سؤال واحد عند المرجع المجهول فقط ============
{
  const should = [
    'عدّل هذا',
    'احذف داك',
    'update it',
    'fix that',
    '修改它',
    'open this',
  ]
  let asked = 0
  const misses = []
  for (const text of should) {
    const v = cl.decideClarify(text)
    if (v.shouldClarify && v.question && v.missing === 'target') {
      asked += 1
    } else {
      misses.push(`${text} → ${JSON.stringify(v)}`)
    }
  }
  check(`توضيح: المرجع المجهول يطلب سؤالًا واحدًا (${asked}/${should.length})`, asked === should.length, misses[0] ?? '')

  // السلبيات الصارمة: لا سؤال زائف أبدًا
  const noAsk = [
    ['عدّل ملف settings.tsx في مساحة العمل', {}],           // هدف صريح
    ['احذف الملف القديم draft.txt', {}],                     // هدف صريح
    ['عدّل هذا', { hasContext: true }],                      // السياق يغطي
    ['update it', { memoryHit: true }],                      // الذاكرة تغطي
    ['اشرح لي الفرق بين الوحدتين بالتفصيل الممل مع الأمثلة والبدائل المقترحة للحالة العامة جدًا هنا', {}], // طويل (>60)
    ['ما رأيك بالخطة', {}],                                  // بلا فعل تنفيذ مجهول
  ]
  let falseAsk = 0
  const askLeaks = []
  for (const [text, opts] of noAsk) {
    const v = cl.decideClarify(text, opts)
    if (v.shouldClarify) {
      falseAsk += 1
      askLeaks.push(`${text} → ${JSON.stringify(v)}`)
    }
  }
  check('توضيح: صفر سؤال زائف (هدف صريح/سياق/ذاكرة/طويل/بلا إحالة)', falseAsk === 0, askLeaks[0] ?? '')

  check('توضيح: السؤال بلغة المُدخل (عربي→عربي)', cl.decideClarify('عدّل هذا').question.includes('أي ملف'))
  check('توضيح: السؤال بلغة المُدخل (إنجليزي→إنجليزي)', cl.decideClarify('update it').question.startsWith('Which file'))
  check('توضيح: نص فارغ → لا سؤال', cl.decideClarify('').shouldClarify === false)
}

// ============ 4. المراجعة السابقة للعرض ============
{
  check('مراجعة: سؤال بسيط لا يستحق مراجعة', rf.reviewDraft('ما عاصمة فرنسا', 'عاصمة فرنسا هي باريس').multipart === false)

  const multipart = 'ما هو React ثم كيف يقارن بVue ثم أيهما أفضل لمشروع صغير'
  const good = 'React مكتبة UI من Meta. مقارنة بVue: React أكبر مجتمعًا وأدوات أوسع. لمشروع صغير: Vue أبسط بداية، وReact أفضل توظيفًا. الحساب تقريبي حوالي 60/40 للمجتمع.'
  const vGood = rf.reviewDraft(multipart, good)
  check('مراجعة: السؤال المركب يُفكك إلى ثلاثة أجزاء', vGood.multipart && vGood.parts.length === 3, `parts=${vGood.parts.length}`)
  check('مراجعة: إجابة شاملة تمر نظيفة', vGood.pass === true, JSON.stringify(vGood.issues))

  const partial = 'React مكتبة واجهات شهيرة جدًا ومحبوبة من المطورين في كل مكان.'
  const vPartial = rf.reviewDraft(multipart, partial)
  check('مراجعة: إجابة جزئية تكشف الجزء المغطى فقط', vPartial.pass === false && vPartial.issues.some((i) => i.kind === 'uncovered_part'))

  const numbers = 'النتائج 42 و 78 و 102 في التقرير النهائي المرفق للجميع.'
  const vNumbers = rf.reviewDraft('ما الأرقام المهمة ثم ما دلالتها في التقرير', numbers)
  check('مراجعة: أرقام بلا إشارة تحقق تُعلَّم', vNumbers.issues.some((i) => i.kind === 'unverified_number'))

  const sourced = 'الحساب تقريبي: 42 و78 وحوالي 102 وفق التقرير.'
  const vSourced = rf.reviewDraft('ما الأرقام المهمة ثم ما دلالتها في التقرير', sourced)
  check('مراجعة: الأرقام المصدَّرة تمر', !vSourced.issues.some((i) => i.kind === 'unverified_number'))

  check('مراجعة: سؤال فارغ → بسيط', rf.reviewDraft('', 'رد').multipart === false)
}

console.log(`\n=== ذكاء الشات v1.18.0：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed > 0 ? 1 : 0)
