import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { selectSession } from '../../services/chat/store/index.js'
import { loadSession } from '../../services/chat/db.js'
import type { Session } from '../../services/chat/types.js'
import { closeSettings } from './settingsDialogState.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { findNormalizedAll, fuzzyMatch } from '../../services/search/fuzzyMatch.js'
import styles from './ChatSearch.module.css'

/**
 * v0.7.1 (user: «Help/Terms/Privacy — زيلهم من تبع الشات وغيّره لي بحث في
 * صفحة Data») — بحث حقيقي في بيانات المحادثات، داخل صفحة Data في الإعدادات:
 *
 * • العناوين تُبحث فوراً من ملخصات الجلسات في المتجر (بلا انتظار).
 * • نصوص الرسائل تُبحث بالتحميل الكسول من IndexedDB (جلسةً جلسة) مع debounce —
 *   لا تُحمّل كل الجلسات دفعة واحدة أبداً.
 * • النتيجة: عنوان الجلسة + مقتطف حول أول تطابق مع تمييز الكلمة، والتاريخ.
 *   الضغط على نتيجة يغلق الإعدادات ويفتح تلك المحادثة مباشرة (/chat/:id).
 *
 * v3.8.0 — النواة الموحدة fuzzyMatch: العناوين تُطابق غامضاً بترتيب بالنتيجة
 * (بادئة > بداية كلمة > تضمين > تسلسل) مع تطبيع عربي/لاتيني (أ/إ/آ، ة/ه،
 * ى/ي، التشكيل)، ونصوص الرسائل تُطابق على العبارة كاملة بعد التطبيع،
 * ومواضع التمييز تُحسب من خريطة الأحرف الأصلية فتقع على الكلمة الصحيحة.
 */

type SearchHit = {
  id: string
  title: string
  updatedAt: number
  snippet: string
  matchStart: number
  matchLength: number
}

const SNIPPET_RADIUS = 42
const MAX_RESULTS = 30

const textOfSession = (session: Session): string[] => {
  const parts: string[] = []
  for (const message of session.messages) {
    if (message.role === 'user') {
      if (message.content.trim()) {
        parts.push(message.content)
      }
    } else {
      for (const block of message.blocks) {
        if (block.type === 'text' && block.text.trim()) {
          parts.push(block.text)
        }
      }
    }
  }
  return parts
}

/** Excerpt around a match; the returned range points at the same characters inside it. */
const snippetAround = (source: string, start: number, end: number) => {
  let from = Math.max(0, start - SNIPPET_RADIUS)
  const to = Math.min(source.length, end + SNIPPET_RADIUS)
  // Never open the excerpt on a cut word or on leftover whitespace.
  if (from > 0) {
    const space = source.indexOf(' ', from)
    if (space !== -1 && space < start) from = space + 1
  }
  while (from < start && /\s/.test(source[from] ?? '')) from += 1
  const lead = from > 0 ? '…' : ''
  const tail = to < source.length ? '…' : ''
  return {
    text: `${lead}${source.slice(from, to)}${tail}`,
    matchStart: start - from + lead.length,
    matchLength: end - start,
  }
}

export const ChatSearch = () => {
  const t = useTranslate()
  const sessions = useChatStore((state) => state.sessions)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const resultsRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const normalizedQuery = query.trim()

  // نتائج العناوين فورية من ملخصات الجلسات (بلا I/O) — مرتبة بالنتيجة
  const titleHits = useMemo<SearchHit[]>(() => {
    if (normalizedQuery.length === 0) {
      return []
    }
    return sessions
      .flatMap((session) => {
        const match = fuzzyMatch(normalizedQuery, session.title)
        if (!match || match.ranges.length === 0) {
          return []
        }
        const range = match.ranges[0]!
        return [
          {
            id: session.id,
            title: session.title || t('untitledChat'),
            updatedAt: session.updatedAt,
            snippet: session.title,
            matchStart: range.start,
            matchLength: range.end - range.start,
            score: match.score,
          },
        ]
      })
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
      .slice(0, MAX_RESULTS)
      .map(({ score: _score, ...hit }) => hit)
  }, [sessions, normalizedQuery, t])

  // نتائج النصوص: تحميل كسول من IndexedDB مع debounce — بلا تحميل دفعة واحدة
  useEffect(() => {
    if (normalizedQuery.length < 2) {
      setHits([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = setTimeout(async () => {
      const found: SearchHit[] = []
      try {
        // الأحدث أولاً — والبحث يتوقف عند بلوغ الحد الأقصى
        const ordered = useChatStore.getState().sessions.slice().sort((a, b) => b.updatedAt - a.updatedAt)
        for (const summary of ordered) {
          if (cancelled) {
            return
          }
          if (found.length >= MAX_RESULTS) {
            break
          }
          const session = await loadSession(summary.id).catch(() => undefined)
          if (cancelled || !session) {
            continue
          }
          for (const text of textOfSession(session)) {
            const range = findNormalizedAll(text, normalizedQuery, 1)[0]
            if (!range) {
              continue
            }
            const { text: snippet, matchStart, matchLength } = snippetAround(text, range.start, range.end)
            found.push({
              id: summary.id,
              title: summary.title || t('untitledChat'),
              updatedAt: summary.updatedAt,
              snippet,
              matchStart,
              matchLength,
            })
            break
          }
        }
      } catch {
        // قاعدة البيانات غير متاحة — نتائج العناوين تبقى كافية
      }
      if (!cancelled) {
        setHits(found)
        setSearching(false)
      }
    }, 240)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [normalizedQuery, t])

  const empty = normalizedQuery.length > 0 && !searching && titleHits.length === 0 && hits.length === 0

  const open = (id: string) => {
    closeSettings()
    selectSession(id)
  }

  return (
    <div className={styles.cell}>
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden>
          <IconSearchOutline16 />
        </span>
        <div className={styles.text}>
          <div className={styles.label}>{t('chatSearchTitle')}</div>
          <div className={styles.description}>{t('chatSearchDescription')}</div>
        </div>
      </div>
      <div className={styles.search}>
        <input
          ref={inputRef}
          type="text"
          className={styles.input}
          placeholder={t('chatSearchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setQuery('')
              inputRef.current?.blur()
            }
          }}
        />
        {query.length > 0 ? (
          <button
            type="button"
            className={styles.clear}
            aria-label={t('chatSearchClear')}
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            ×
          </button>
        ) : null}
      </div>
      {normalizedQuery.length > 0 ? (
        <div className={styles.results} ref={resultsRef}>
          <div className={styles.resultMeta}>
            {searching ? t('chatSearching') : t('chatSearchMeta', { count: String(titleHits.length + hits.length) })}
          </div>
          {titleHits.map((hit) => (
            <HitRow key={`t:${hit.id}`} hit={hit} onOpen={open} />
          ))}
          {hits.map((hit) => (
            <HitRow key={`m:${hit.id}`} hit={hit} onOpen={open} />
          ))}
          {empty ? <div className={styles.empty}>{t('chatSearchEmpty')}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

const HitRow = ({ hit, onOpen }: { hit: SearchHit; onOpen: (id: string) => void }) => (
  <button type="button" className={clsx(styles.hit, styles.hitInteractive)} onClick={() => onOpen(hit.id)}>
    <span className={styles.hitTitle}>{hit.title}</span>
    <span className={styles.hitSnippet}>
      {hit.snippet.slice(0, hit.matchStart)}
      <mark className={styles.hitMark}>{hit.snippet.slice(hit.matchStart, hit.matchStart + hit.matchLength)}</mark>
      {hit.snippet.slice(hit.matchStart + hit.matchLength)}
    </span>
    <span className={styles.hitDate}>{new Date(hit.updatedAt).toLocaleDateString()}</span>
  </button>
)
