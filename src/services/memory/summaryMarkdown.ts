import type { MemoryEntry } from './store.js'
import type { SessionRecap } from './sessionMemory.js'

export type MemorySummaryOptions = {
  enabled?: boolean
  now?: number
}

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/

const isExpired = (entry: MemoryEntry, now: number): boolean =>
  entry.expiresAt !== undefined && entry.expiresAt <= now

const stripTrailingPunct = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。!！؛;]+$/u, '')
    .trim()

const ensureSentence = (text: string, arabic: boolean): string => {
  const clean = text.replace(/\s+/g, ' ').replace(/\s+([.!?؟。،,])/gu, '$1').trim()
  if (!clean) {
    return ''
  }
  if (/[.!?؟。]$/u.test(clean)) {
    return clean
  }
  return arabic ? `${clean}.` : `${clean}.`
}

const isMostlyArabic = (texts: readonly string[]): boolean => {
  let arCount = 0
  let latinCount = 0
  for (const text of texts) {
    for (const ch of text) {
      if (ARABIC_CHAR_RE.test(ch)) {
        arCount += 1
      } else if (/[A-Za-z]/.test(ch)) {
        latinCount += 1
      }
    }
  }
  return arCount > latinCount && arCount > 0
}

const joinParagraph = (items: readonly string[], arabic: boolean): string => {
  const sentences = items
    .map((item) => ensureSentence(item, arabic))
    .filter((item) => item.length > 0)
  return sentences.join(' ')
}

const activeSortedEntries = (entries: readonly MemoryEntry[], now: number): MemoryEntry[] => {
  const byId = new Set(entries.map((entry) => entry.id))
  const seenContent = new Set<string>()
  const filtered = entries.filter((entry) => {
    if (!entry.content || !entry.content.trim()) {
      return false
    }
    if (isExpired(entry, now)) {
      return false
    }
    if (entry.supersededBy !== undefined && byId.has(entry.supersededBy)) {
      return false
    }
    return true
  })

  filtered.sort((a, b) => {
    const pinDiff = Number(b.pinned === true) - Number(a.pinned === true)
    if (pinDiff !== 0) {
      return pinDiff
    }
    const scoreDiff = (b.baseScore ?? 0) - (a.baseScore ?? 0)
    if (Math.abs(scoreDiff) > 0.15) {
      return scoreDiff
    }
    return (b.lastUsedAt ?? b.createdAt ?? 0) - (a.lastUsedAt ?? a.createdAt ?? 0)
  })

  const unique: MemoryEntry[] = []
  for (const entry of filtered) {
    const key = stripTrailingPunct(entry.content).toLowerCase()
    if (!key || seenContent.has(key)) {
      continue
    }
    seenContent.add(key)
    unique.push(entry)
  }
  return unique
}

const recentTopicTitles = (recaps: readonly SessionRecap[]): string[] => {
  const seen = new Set<string>()
  const titles: string[] = []
  const sorted = [...recaps].sort((a, b) => b.updatedAt - a.updatedAt)
  for (const recap of sorted) {
    const title = stripTrailingPunct(recap.title ?? '')
    if (!title || title.toLowerCase() === 'conversation' || title.toLowerCase() === 'new chat') {
      continue
    }
    const key = title.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    titles.push(title)
    if (titles.length >= 3) {
      break
    }
  }
  return titles
}

/**
 * Builds a clean, ChatGPT-style Markdown paragraph summary describing everything
 * the model currently remembers about the user. Pure and deterministic.
 */
export const buildMemorySummaryMarkdown = (
  entries: readonly MemoryEntry[],
  recaps: readonly SessionRecap[] = [],
  options: MemorySummaryOptions = {}
): string => {
  const now = options.now ?? Date.now()
  const enabled = options.enabled !== false
  const active = activeSortedEntries(entries, now)
  const topics = recentTopicTitles(recaps)

  if (active.length === 0 && topics.length === 0) {
    if (!enabled) {
      return [
        '## What I know about you',
        '',
        'Memory is currently paused, so nothing new is being saved from your conversations. Turn Memory back on whenever you want future chats to stay personalized.',
      ].join('\n')
    }
    return [
      '## What I know about you',
      '',
      'Nothing has been saved yet. As you chat, share preferences, or work on projects, a clear summary of what Gemo remembers about you will appear here as a single readable overview.',
    ].join('\n')
  }

  const arabic = isMostlyArabic([
    ...active.map((entry) => entry.content),
    ...topics,
  ])

  const preferences = active
    .filter((entry) => entry.category === 'preference' || entry.category === 'instruction')
    .map((entry) => entry.content)
  const projectsAndWork = active
    .filter(
      (entry) =>
        entry.category === 'project' ||
        entry.category === 'decision' ||
        entry.category === 'workflow'
    )
    .map((entry) => entry.content)
  const summaries = active
    .filter((entry) => entry.category === 'summary')
    .map((entry) => entry.content)

  const paragraphs: string[] = []
  paragraphs.push(arabic ? '## ما أعرفه عنك' : '## What I know about you')

  if (preferences.length > 0) {
    const label = arabic ? '**الأسلوب والتفضيلات:** ' : '**Preferences & style:** '
    paragraphs.push(`${label}${joinParagraph(preferences, arabic)}`)
  }

  if (projectsAndWork.length > 0) {
    const label = arabic ? '**المشاريع وطريقة العمل:** ' : '**Projects & workflow:** '
    paragraphs.push(`${label}${joinParagraph(projectsAndWork, arabic)}`)
  }

  if (summaries.length > 0) {
    const label = arabic ? '**ملخصات إضافية:** ' : '**Additional context:** '
    paragraphs.push(`${label}${joinParagraph(summaries, arabic)}`)
  }

  if (topics.length > 0) {
    if (arabic) {
      const list = topics.join('، ')
      paragraphs.push(`**محادثاتك الأخيرة:** دارت أحدث الجلسات حول ${list}.`)
    } else {
      const list =
        topics.length === 1
          ? topics[0]
          : topics.length === 2
            ? `${topics[0]} and ${topics[1]}`
            : `${topics.slice(0, -1).join(', ')}, and ${topics[topics.length - 1]}`
      paragraphs.push(`**Recent focus:** Recent conversations have touched on ${list}.`)
    }
  }

  if (!enabled) {
    paragraphs.push(
      arabic
        ? '*ملاحظة: الذاكرة متوقفة حالياً، لذا لن تُضاف معلومات جديدة حتى تعيد تفعيلها.*'
        : '*Note: Memory is currently paused, so no new details will be added until you turn it back on.*'
    )
  }

  return paragraphs.join('\n\n')
}
