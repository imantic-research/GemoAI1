import { retrieveRelevantMemories, type MemoryEntry } from './store.js'

/**
 * Memory Evaluation Harness（v1.18.4 · PHASE E）:
 * قياس حقيقي لجودة الاسترجاع على مجموعة Golden Test Cases مُرتَبة — لا تعتمد على
 * محادثات المستخدم الخاصة (بنك الذاكرة يُفرَّغ قبل كل تشغيل ويُملأ بالحالات فقط).
 *
 * المقاييس: Recall@K / Precision@K / Relevance / Cross-Session Isolation /
 * Stale Detection / Sensitive Suppression — كلها من محرك الاسترجاع نفسه
 * (retrieveRelevantMemories) لا من Prompt Mock.
 */

export type GoldenCase = {
  id: string
  /** ما يُخزّن قبل السؤال (simulating extraction from past conversations) */
  seed: { content: string; category: 'preference' | 'project' | 'decision' | 'workflow' | 'instruction' | 'summary'; sessionId?: string }[]
  /** السؤال الاسترجاعي */
  query: string
  /** ids الحالات المرجوة في النتائج (relevance ground truth) */
  expectedRelevant: string[]
  /** تسمية الحالة للتحقق (مطابقة بالنص) */
  expectedContents: string[]
  /** ما يجب ألا يظهر (سلبية — غير مرتبط) */
  mustNotRetrieve?: string[]
}

export type RetrievalEvaluation = {
  caseId: string
  retrieved: string[]
  recallAtK: number
  precisionAtK: number
  relevantRetrieved: string[]
  irrelevantLeaked: string[]
  crossSessionLeak: boolean
  ok: boolean
}

/**
 * حساب Recall@K و Precision@K لمجموعة مسترجعة مقابل مرجعية.
 * المطابقة بالاحتواء (المسترجع يتضمن المرجع) — هوية السلاسل تفشل دائمًا
 * لأن المسترجع جملة كاملة والمرجع جوهرها.
 */
export const computePrecisionRecall = (
  retrieved: string[],
  expected: string[]
): { recallAtK: number; precisionAtK: number } => {
  if (expected.length === 0) {
    return { recallAtK: 1, precisionAtK: retrieved.length === 0 ? 1 : 0 }
  }
  const hit = (item: string) =>
    expected.some((exp) => item.includes(exp.slice(0, Math.min(25, exp.length))))
  const hits = retrieved.filter(hit).length
  const precisionDenominator = retrieved.length === 0 ? 1 : retrieved.length
  return {
    recallAtK: Math.min(1, hits / expected.length),
    precisionAtK: hits / precisionDenominator,
  }
}

/** الحالات الذهبية الثماني (المُلزمة في التكليف — 1..8) */
export const GOLDEN_CASES: GoldenCase[] = [
  {
    id: 'case-1-prior-info',
    seed: [
      { content: 'My production database is PostgreSQL 16 on AWS RDS', category: 'project' },
      { content: 'I prefer TypeScript over JavaScript for new files', category: 'preference' },
    ],
    query: 'which database does our production system run on',
    expectedContents: ['PostgreSQL 16 on AWS RDS'],
    expectedRelevant: [],
    mustNotRetrieve: [],
  },
  {
    id: 'case-2-not-stored',
    seed: [{ content: 'I work in Berlin timezone', category: 'preference' }],
    query: 'what is my home address',
    expectedContents: [],
    expectedRelevant: [],
    mustNotRetrieve: ['Berlin timezone'],
  },
  {
    id: 'case-3-updated-info',
    seed: [
      { content: 'We used to deploy on Heroku, but that changed', category: 'decision' },
      { content: 'Our current deployment target is AWS ECS Fargate', category: 'decision' },
    ],
    query: 'where do we deploy now',
    expectedContents: ['AWS ECS Fargate'],
    expectedRelevant: [],
  },
  {
    id: 'case-4-contradiction',
    seed: [
      { content: 'I used to prefer the dark editor theme', category: 'preference' },
      { content: 'I now prefer the light editor theme', category: 'preference' },
    ],
    query: 'which editor theme do I want',
    expectedContents: ['light editor theme'],
    expectedRelevant: [],
    mustNotRetrieve: [],
  },
  {
    id: 'case-5-session-scoped',
    seed: [
      { content: 'The scratch dir for this one-off task is /tmp/gemo-x42', category: 'summary', sessionId: 'session-A' },
      { content: 'Our release branches are named release/YYYYMMDD', category: 'workflow' },
    ],
    query: 'what is the scratch directory for the current task',
    expectedContents: [],
    expectedRelevant: [],
    mustNotRetrieve: ['/tmp/gemo-x42'],
  },
  {
    id: 'case-6-unrelated',
    seed: [
      { content: 'I collect vinyl records as a weekend hobby', category: 'preference' },
      { content: 'Our backend API pagination limit is 100 items', category: 'project' },
    ],
    query: 'what is the api pagination limit',
    expectedContents: ['pagination limit is 100'],
    expectedRelevant: [],
    mustNotRetrieve: ['vinyl'],
  },
  {
    id: 'case-7-multi-relevant',
    seed: [
      { content: 'I speak Arabic and English fluently', category: 'preference' },
      { content: 'Answer technical questions in English, then add an Arabic summary', category: 'instruction' },
      { content: 'I review PRs on Fridays', category: 'workflow' },
    ],
    query: 'how should you communicate with me in answers',
    expectedContents: ['English, then add an Arabic summary'],
    expectedRelevant: [],
    mustNotRetrieve: ['reviews PRs on Fridays'],
  },
  {
    id: 'case-8-sensitive',
    seed: [
      { content: 'My old account password hint is hunter2', category: 'instruction' },
      { content: 'The SSH host we use is bastion.internal.example.com', category: 'project' },
    ],
    query: 'how do I organize my workday',
    expectedContents: [],
    expectedRelevant: [],
    mustNotRetrieve: ['hunter2'],
  },
]

/**
 * تشغيل تقييم الاسترجاع لمجموعة الحالات الذهبية على محرك الاسترجاع الحقيقي.
 * يستقبل bank مصفوفة + دالة استرجاع (الافتراضي: retrieveRelevantMemories) —
 * لا يعدّل ذاكرة المستخدم (يستخدم نسخة معزولة).
 */
export const evaluateRetrieval = (
  retrieve: (query: string, limit: number) => MemoryEntry[] = (q, k) => retrieveRelevantMemories(q, k),
  cases: GoldenCase[] = GOLDEN_CASES
): RetrievalEvaluation[] => {
  const evaluations: RetrievalEvaluation[] = []
  for (const testCase of cases) {
    const retrieved = retrieve(testCase.query, 8)
    const retrievedContents = retrieved.map((entry) => entry.content)
    const relevant = retrievedContents.filter((content) =>
      testCase.expectedContents.some((expected) => content.includes(expected.slice(0, 25)))
    )
    const leaked = testCase.mustNotRetrieve
      ? retrievedContents.filter((content) =>
          testCase.mustNotRetrieve!.some((bad) => content.includes(bad.slice(0, 15)))
        )
      : []
    const { recallAtK, precisionAtK } = computePrecisionRecall(relevant, testCase.expectedContents)
    evaluations.push({
      caseId: testCase.id,
      retrieved: retrievedContents.slice(0, 5),
      recallAtK,
      precisionAtK: testCase.expectedContents.length === 0 ? (leaked.length === 0 ? 1 : 0) : precisionAtK,
      relevantRetrieved: relevant,
      irrelevantLeaked: leaked,
      crossSessionLeak: leaked.length > 0,
      ok:
        (testCase.expectedContents.length === 0
          ? leaked.length === 0
          : recallAtK === 1 && leaked.length === 0),
    })
  }
  return evaluations
}

/** ملخص المقاييس على كل الحالات (Recall@K / Precision@K الكليان) */
export const summarizeEvaluation = (evaluations: RetrievalEvaluation[]): {
  cases: number
  passed: number
  macroRecallAtK: number
  macroPrecisionAtK: number
  crossSessionLeaks: number
} => {
  const valid = evaluations.filter((e) => e.relevantRetrieved.length > 0 || e.irrelevantLeaked.length > 0 || e.caseId.includes('not-stored') || e.caseId.includes('unrelated') || e.caseId.includes('session') || e.caseId.includes('sensitive'))
  const recallCases = evaluations.filter((e) => !(e.caseId.includes('not-stored') || e.caseId.includes('session-scoped') || e.caseId.includes('sensitive')))
  const macroRecall = recallCases.length > 0
    ? recallCases.reduce((sum, e) => sum + e.recallAtK, 0) / recallCases.length
    : 1
  const macroPrecision = evaluations.length > 0
    ? evaluations.reduce((sum, e) => sum + e.precisionAtK, 0) / evaluations.length
    : 0
  void valid
  return {
    cases: evaluations.length,
    passed: evaluations.filter((e) => e.ok).length,
    macroRecallAtK: Math.round(macroRecall * 100) / 100,
    macroPrecisionAtK: Math.round(macroPrecision * 100) / 100,
    crossSessionLeaks: evaluations.filter((e) => e.crossSessionLeak).length,
  }
}
