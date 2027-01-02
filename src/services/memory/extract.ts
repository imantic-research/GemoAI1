import { completeTextPatient } from '../api/patientComplete.js'
import { offReasoningWire } from '../reasoning/planner.js'
import type { ProviderContext } from '../providers/types.js'
import { addMemory, isSensitiveContent, type MemoryCategory } from './store.js'

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'preference',
  'project',
  'decision',
  'workflow',
  'instruction',
])

export const EXTRACTION_PROMPT = [
  'You are the memory-curation component of Gemo, developed by Imantic Research.',
  'Review the supplied conversation excerpt and identify zero to three durable facts that would materially improve future assistance to this user.',
  'RETENTION CRITERIA - a candidate memory must be:',
  '- Explicitly supported by the conversation, not inferred from stereotypes or weak signals.',
  '- Likely to remain useful across multiple future sessions.',
  '- Specific, concise, and understandable without the original conversation.',
  '- Relevant to preferences, ongoing projects, durable decisions, recurring workflows, or standing instructions.',
  'DO NOT RETAIN:',
  '- Passwords, API keys, tokens, private credentials, or secret values.',
  '- Sensitive personal data or high-risk personal details.',
  '- One-off questions, temporary states, casual remarks, transient plans, or facts likely to expire soon.',
  '- Claims about the assistant, model, or provider that do not describe a durable user preference or project requirement.',
  '- Information the user asked not to remember or to forget.',
  '- Duplicates or minor rewordings of a fact already likely known.',
  'QUALITY CONTROL',
  'Prefer a directly stated durable fact over a speculative interpretation. Do not convert a single request into a permanent preference unless the user clearly frames it as a standing instruction. Preserve the user\'s intended meaning and language - write each fact in the language the user writes in.',
  'OUTPUT CONTRACT',
  'Return ONLY the exact JSON structure required by the caller - no commentary, no markdown fences, no extra fields:',
  '[{"content": "one self-contained sentence, 8-200 characters", "category": "preference|project|decision|workflow|instruction"}]',
  'Return an empty array [] if nothing qualifies. Never fabricate a memory to fill the quota.',
].join('\n')

type RawFact = { content?: unknown; category?: unknown }

export const parseFactsJson = (raw: string): RawFact[] => {
  const text = raw.trim()
  if (!text) {
    return []
  }
  const candidates: string[] = []
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim())
  }
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')
  if (start >= 0 && end > start) {
    candidates.push(text.slice(start, end + 1))
  }
  candidates.push(text)
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (Array.isArray(parsed)) {
        return parsed as RawFact[]
      }
    } catch {
    }
  }
  return []
}


/**
 * الجولة 8 — سجل نشاط الاستخراج الحي (طلب المستخدم: «توريني شنو بالضبط الآج ماخذ»):
 * كل تشغيل استخراج يُسجل هنا (قيد التشغيل/النتيجة/المحفوظ فعلاً) ليظهر في MemoryStudio
 * بدل التشغيل الصامت. آخر 14 تشغيلاً، محفوظة في localStorage.
 */
import { create } from 'zustand'

export type MemoryActivityStatus = 'running' | 'done' | 'error'

export type MemoryActivityEntry = {
  id: string
  at: number
  status: MemoryActivityStatus
  preview: string
  candidates: number
  saved: number
  savedContents: string[]
}

const ACTIVITY_KEY = 'gemo.memory.activity.v1'
const ACTIVITY_LIMIT = 14

const readActivity = (): MemoryActivityEntry[] => {
  try {
    const raw = localStorage.getItem(ACTIVITY_KEY)
    const parsed = raw ? (JSON.parse(raw) as MemoryActivityEntry[]) : []
    return Array.isArray(parsed) ? parsed.slice(0, ACTIVITY_LIMIT) : []
  } catch {
    return []
  }
}

const persistActivity = (entries: MemoryActivityEntry[]) => {
  try {
    localStorage.setItem(ACTIVITY_KEY, JSON.stringify(entries.slice(0, ACTIVITY_LIMIT)))
  } catch {
  }
}

export const useMemoryActivity = create<{ entries: MemoryActivityEntry[] }>(() => ({
  entries: readActivity(),
}))

const setActivity = (entries: MemoryActivityEntry[]) => {
  useMemoryActivity.setState({ entries })
  persistActivity(entries)
}

const startActivity = (preview: string): string => {
  const entry: MemoryActivityEntry = {
    id: `ma_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    status: 'running',
    preview,
    candidates: 0,
    saved: 0,
    savedContents: [],
  }
  setActivity([entry, ...useMemoryActivity.getState().entries].slice(0, ACTIVITY_LIMIT))
  return entry.id
}

const finishActivity = (id: string, patch: Partial<MemoryActivityEntry>) => {
  setActivity(
    useMemoryActivity.getState().entries.map((entry) =>
      entry.id === id ? { ...entry, ...patch, status: (patch.status ?? 'done') as MemoryActivityStatus } : entry
    )
  )
}

export const extractAndStoreMemories = async (
  context: ProviderContext,
  model: string,
  userText: string,
  assistantText: string,
  parentSignal?: AbortSignal
): Promise<number> => {
  const user = userText.trim().slice(0, 1200)
  const assistant = assistantText.trim().slice(0, 1200)
  if (!user || !model) {
    return 0
  }
  const activityId = startActivity(userText.trim().slice(0, 160))
  const reasoning = offReasoningWire(context, model)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 45_000)
  // A new user message cancels leftover background work so it cannot compete
  // with the next reply on the shared provider channel.
  const onParentAbort = () => controller.abort()
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  try {
    // v2.9.1 (request-lifecycle) — استخراج الذاكرة طلب خلفي غير مرئي؛
    // صبر خاص (إعادات 4s/8s) بدل ضياعها بصمت عند ذروة ازدحام القناة.
    // المهمة الخلفية أطول مهلة (45s) لتتسع للإعادات الهادئة.
    const raw = await completeTextPatient(
      context,
      {
        model,
        messages: [
          { role: 'system', content: EXTRACTION_PROMPT },
          {
            role: 'user',
            content: `USER MESSAGE:\n${user}\n\nASSISTANT REPLY (excerpt):\n${assistant || '(no textual reply — tools ran)'}`,
          },
        ],
        max_tokens: 3000,
        temperature: 0,
        ...(Object.keys(reasoning).length > 0 ? { reasoning } : {}),
      },
      controller.signal
    )
    const facts = parseFactsJson(raw)
    let stored = 0
    const savedContents: string[] = []
    for (const fact of facts.slice(0, 3)) {
      const content = typeof fact.content === 'string' ? fact.content.trim() : ''
      const category =
        typeof fact.category === 'string' && VALID_CATEGORIES.has(fact.category as MemoryCategory)
          ? (fact.category as MemoryCategory)
          : 'preference'
      if (content.length < 8 || content.length > 300 || isSensitiveContent(content)) {
        continue
      }
      const result = addMemory(content, category, { source: 'auto', baseScore: 0.75 })
      if (
        result === 'added' ||
        result === 'merged' ||
        result === 'duplicate-refreshed' ||
        result === 'conflict-replaced'
      ) {
        stored += 1
        savedContents.push(content)
      }
    }
    finishActivity(activityId, { status: 'done', candidates: facts.length, saved: stored, savedContents })
    return stored
  } catch {
    finishActivity(activityId, {
      status: parentSignal?.aborted ? 'done' : 'error',
      candidates: 0,
      saved: 0,
    })
    return 0
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}
