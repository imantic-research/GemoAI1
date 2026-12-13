export type WebHit = {
  title: string
  url: string
  snippet: string
  siteName: string
}

const MAX_HITS = 18
const FETCH_TIMEOUT = 12_000
const MAX_PER_DOMAIN = 3

const isArabic = (text: string) => /[\u0600-\u06FF]/.test(text)

const stripHtml = (text: string) =>
  text
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .trim()

const hostname = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const withTimeout = (signal?: AbortSignal): { signal: AbortSignal; done: () => void } => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) {
    controller.abort()
  }
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

const searchDuckDuckGo = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      Heading?: string
      AbstractText?: string
      AbstractURL?: string
      AbstractSource?: string
      RelatedTopics?: { FirstURL?: string; Text?: string; Topics?: { FirstURL?: string; Text?: string }[] }[]
    }
    const hits: WebHit[] = []
    if (body.AbstractText && body.AbstractURL) {
      hits.push({
        title: body.Heading || body.AbstractSource || body.AbstractURL,
        url: body.AbstractURL,
        snippet: stripHtml(body.AbstractText),
        siteName: body.AbstractSource || hostname(body.AbstractURL),
      })
    }
    const walkTopics = (topics: typeof body.RelatedTopics) => {
      for (const topic of topics ?? []) {
        if (topic.Topics) {
          walkTopics(topic.Topics)
          continue
        }
        if (topic.FirstURL && topic.Text) {
          const text = stripHtml(topic.Text)
          const dash = text.indexOf(' - ')
          hits.push({
            title: dash > 0 ? text.slice(0, dash) : text.slice(0, 80),
            url: topic.FirstURL,
            snippet: text,
            siteName: hostname(topic.FirstURL),
          })
        }
      }
    }
    walkTopics(body.RelatedTopics)
    return hits
  } catch {
    return []
  } finally {
    done()
  }
}

const searchDuckDuckGoLite = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const lite = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`
    let html: string | null = null
    try {
      const direct = await fetch(lite, { signal: timed })
      if (direct?.ok) {
        html = await direct.text()
      }
    } catch {
    }
    if (html === null) {
      try {
        const reader = await fetch(`https://r.jina.ai/${lite}`, { signal: timed })
        if (reader?.ok) {
          html = await reader.text()
        }
      } catch {
      }
    }
    if (!html) {
      return []
    }
    const hits: WebHit[] = []
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
    let match: RegExpExecArray | null
    while ((match = anchorRe.exec(html)) !== null && hits.length < 8) {
      const attrs = match[1] ?? ''
      if (!/class\s*=\s*["']result-link["']/i.test(attrs)) {
        continue
      }
      const url = attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? ''
      const title = stripHtml(match[2] ?? '')
      if (!url.startsWith('http') || !title) {
        continue
      }
      hits.push({ title, url, snippet: title, siteName: hostname(url) })
    }
    if (hits.length > 0) {
      return hits
    }
    const mdRe = /\[([^\]\n]{3,120})\]\((https?:\/\/[^)\s]+)\)/g // eslint-disable-next-line no-useless-escape
    const seen = new Set<string>()
    while ((match = mdRe.exec(html)) !== null && hits.length < 8) {
      const title = match[1].trim()
      const url = match[2]
      if (!title || seen.has(url) || url.includes('duckduckgo.com')) {
        continue
      }
      seen.add(url)
      hits.push({ title, url, snippet: title, siteName: hostname(url) })
    }
    return hits
  } catch {
    return []
  } finally {
    done()
  }
}

const searchWikipedia = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  const lang = isArabic(query) ? 'ar' : 'en'
  try {
    const url =
      `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*` +
      `&srlimit=6&srsearch=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      query?: { search?: { title?: string; snippet?: string }[] }
    }
    return (body.query?.search ?? []).flatMap((item) => {
      if (!item.title) {
        return []
      }
      const pageUrl = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`
      return [
        {
          title: item.title,
          url: pageUrl,
          snippet: stripHtml(item.snippet ?? ''),
          siteName: `${lang}.wikipedia.org`,
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchHackerNews = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url = `https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=4&query=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      hits?: { title?: string; url?: string; objectID?: string; points?: number; story_text?: string | null }[]
    }
    return (body.hits ?? []).flatMap((hit) => {
      if (!hit.title) {
        return []
      }
      const link = hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID ?? ''}`
      return [
        {
          title: hit.title,
          url: link,
          snippet: stripHtml(hit.story_text ?? '').slice(0, 240) || `Hacker News discussion (${hit.points ?? 0} points)`,
          siteName: hostname(link),
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchStackExchange = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url =
      `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&pagesize=4&site=stackoverflow` +
      `&q=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as { items?: { title?: string; link?: string; score?: number; is_answered?: boolean; tags?: string[] }[] }
    return (body.items ?? []).flatMap((item) => {
      if (!item.title || !item.link) {
        return []
      }
      const tags = (item.tags ?? []).slice(0, 4).join(', ')
      return [
        {
          title: stripHtml(item.title),
          url: item.link,
          snippet: `Stack Overflow · score ${item.score ?? 0}${item.is_answered ? ' · answered' : ''}${tags ? ` · ${tags}` : ''}`,
          siteName: 'stackoverflow.com',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchReddit = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url = `https://www.reddit.com/search.json?limit=4&sort=relevance&q=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed, headers: { accept: 'application/json' } })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      data?: { children?: { data?: { title?: string; permalink?: string; selftext?: string; subreddit?: string; score?: number } }[] }
    }
    return (body.data?.children ?? []).flatMap((child) => {
      const post = child.data
      if (!post?.title || !post.permalink) {
        return []
      }
      return [
        {
          title: post.title,
          url: `https://www.reddit.com${post.permalink}`,
          snippet: stripHtml(post.selftext ?? '').slice(0, 240) || `r/${post.subreddit ?? 'reddit'} · ${post.score ?? 0} points`,
          siteName: `r/${post.subreddit ?? 'reddit'}`,
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchGitHub = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url = `https://api.github.com/search/repositories?per_page=3&sort=stars&q=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed, headers: { accept: 'application/vnd.github+json' } })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as { items?: { full_name?: string; html_url?: string; description?: string; stargazers_count?: number; language?: string }[] }
    return (body.items ?? []).flatMap((repo) => {
      if (!repo.full_name || !repo.html_url) {
        return []
      }
      return [
        {
          title: repo.full_name,
          url: repo.html_url,
          snippet: repo.description ?? `${repo.stargazers_count ?? 0} stars${repo.language ? ` · ${repo.language}` : ''}`,
          siteName: 'github.com',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchWikidata = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url =
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&origin=*` +
      `&language=${isArabic(query) ? 'ar' : 'en'}&limit=3&search=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      search?: { id?: string; label?: string; description?: string; concepturi?: string }[]
    }
    return (body.search ?? []).flatMap((item) => {
      if (!item.label || !item.concepturi) {
        return []
      }
      return [
        {
          title: item.label,
          url: item.concepturi,
          snippet: `Wikidata entity ${item.id ?? ''}${item.description ? ` — ${item.description}` : ''}`,
          siteName: 'wikidata.org',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchOpenLibrary = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url = `https://openlibrary.org/search.json?limit=3&fields=title,author_name,first_publish_year,key&q=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      docs?: { title?: string; author_name?: string[]; first_publish_year?: number; key?: string }[]
    }
    return (body.docs ?? []).flatMap((doc) => {
      if (!doc.title || !doc.key) {
        return []
      }
      const authors = (doc.author_name ?? []).slice(0, 2).join(', ')
      return [
        {
          title: doc.title,
          url: `https://openlibrary.org${doc.key}`,
          snippet: `Open Library${authors ? ` — ${authors}` : ''}${doc.first_publish_year ? ` (${doc.first_publish_year})` : ''}`,
          siteName: 'openlibrary.org',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchCrossref = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url =
      `https://api.crossref.org/works?rows=3&select=title,URL,container-title,issued,DOI&query=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed, headers: { accept: 'application/json' } })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      message?: { items?: { title?: string[]; URL?: string; 'container-title'?: string[]; issued?: { 'date-parts'?: number[][] } }[] }
    }
    return (body.message?.items ?? []).flatMap((item) => {
      const title = item.title?.[0]
      if (!title || !item.URL) {
        return []
      }
      const venue = item['container-title']?.[0]
      const year = item.issued?.['date-parts']?.[0]?.[0]
      return [
        {
          title: stripHtml(title).slice(0, 160),
          url: item.URL,
          snippet: `Crossref${venue ? ` — ${venue}` : ''}${year ? ` (${year})` : ''} · doi.org/${item.URL.split('/').pop() ?? ''}`,
          siteName: 'crossref.org',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const searchOpenAlex = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const url =
      `https://api.openalex.org/works?per-page=3&sort=relevance_score:desc&mailto=gemo-app@users.noreply.github.com` +
      `&select=title,doi,publication_year,cited_by_count,primary_location&search=${encodeURIComponent(query)}`
    const response = await fetch(url, { signal: timed })
    if (!response.ok) {
      return []
    }
    const body = (await response.json()) as {
      results?: {
        title?: string
        doi?: string
        publication_year?: number
        cited_by_count?: number
        primary_location?: { landing_page_url?: string; source?: { display_name?: string } | null }
      }[]
    }
    return (body.results ?? []).flatMap((work) => {
      const title = work.title
      const landing = work.primary_location?.landing_page_url ?? work.doi
      if (!title || !landing) {
        return []
      }
      const venue = work.primary_location?.source?.display_name
      return [
        {
          title: stripHtml(title).slice(0, 160),
          url: landing,
          snippet: `OpenAlex${venue ? ` — ${venue}` : ''}${work.publication_year ? ` (${work.publication_year})` : ''}${work.cited_by_count ? ` · cited ${work.cited_by_count}×` : ''}`,
          siteName: 'openalex.org',
        },
      ]
    })
  } catch {
    return []
  } finally {
    done()
  }
}

const QUERY_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'to', 'is', 'are', 'what', 'which', 'who', 'how', 'why',
  'when', 'where', 'does', 'do', 'did', 'can', 'could', 'should', 'would', 'and', 'or', 'best', 'about',
  'ماهو', 'ماهي', 'ما', 'هو', 'هي', 'في', 'من', 'على', 'عن', 'هل', 'كيف', 'ليش', 'لماذا', 'وين', 'شلون',
  'افضل', 'أفضل', 'احسن', 'ما', 'هو', 'شو', 'ايش', 'اكون', 'يعني', 'لكن', 'مع',
  'الى', 'إلى', 'التي', 'الذي', 'الذين', 'هذه', 'هذا', 'ذلك', 'تلك', 'كان', 'كانت', 'يكون', 'تحت',
  'بين', 'كل', 'بعض', 'غير', 'حول', 'اثناء', 'أثناء', 'لم', 'لن', 'لا', 'أن', 'ان', 'إن', 'اذا', 'إذا',
  'عند', 'عندما', 'قد', 'هناك', 'اليوم', 'بشكل', 'جدا', 'أو', 'او', 'ثم', 'بحث', 'ابحث',
])

const normalizeArabicForMatch = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[\u0623\u0625\u0622]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0649/g, '\u064A')

const significantTerms = (query: string): string[] =>
  normalizeArabicForMatch(
    query
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
  )
    .split(/\s+/)
    .filter((term) => term.length > 1 && !QUERY_STOPWORDS.has(term))

const relevanceScore = (hit: WebHit, terms: string[]): number => {
  if (terms.length === 0) {
    return 0
  }
  const title = normalizeArabicForMatch(hit.title)
  const snippet = normalizeArabicForMatch(hit.snippet)
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) {
      score += 2
    } else if (snippet.includes(term)) {
      score += 1
    }
  }
  return score / (terms.length * 2)
}

const simplifyQuery = (query: string): string =>
  significantTerms(query).slice(0, 6).join(' ').trim()

export const searchWeb = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const trimmed = query.trim()
  if (!trimmed) {
    return []
  }
  const key = trimmed.toLowerCase()
  if (signal?.aborted) {
    return []
  }
  // v2.7 (أمر «طور البحث») — طبقة ذكاء فوق البحث نفسه:
  //  1) ذاكرة قصيرة العمر (90 ثانية): تدفق البحث الواحد يستدعي searchWeb
  //     بنفس الاستعلام من أكثر من مسار (أداة + بحث تدفق + مهارة بحث عميق)
  //     — الآن رحلة شبكة واحدة فعلية لكل استعلام، لا 11×N طلباً متكرراً.
  //  2) دمج الطلبات المتزامنة: نداءان لنفس الاستعلام في نفس اللحظة يشاركان
  //     الوعد نفسه (in-flight coalescing) فلا تتحرك الشبكة مرتين.
  const cached = searchCache.get(key)
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
    return cached.hits
  }
  const running = searchInflight.get(key)
  if (running) {
    return running
  }
  const task = (async () => {
    const runAll = async (searchQuery: string) => {
      const [wiki, ddg, ddgLite, hn, so, reddit, gh, wd, ol, cr, oa] = await Promise.all([
        searchWikipedia(searchQuery, signal),
        searchDuckDuckGo(searchQuery, signal),
        searchDuckDuckGoLite(searchQuery, signal),
        searchHackerNews(searchQuery, signal),
        searchStackExchange(searchQuery, signal),
        searchReddit(searchQuery, signal),
        searchGitHub(searchQuery, signal),
        searchWikidata(searchQuery, signal),
        searchOpenLibrary(searchQuery, signal),
        searchCrossref(searchQuery, signal),
        searchOpenAlex(searchQuery, signal),
      ])
      return [wiki, ddg, ddgLite, hn, so, reddit, gh, wd, ol, cr, oa] as WebHit[][]
    }
    let pools = await runAll(trimmed)
    let merged = mergePools(pools, trimmed)
    if (merged.length < 4) {
      const simplified = simplifyQuery(trimmed)
      if (simplified && simplified !== trimmed.toLowerCase()) {
        const retryPools = await runAll(simplified)
        merged = mergePools([...pools, ...retryPools], trimmed)
      }
    }
    if (merged.length > 0) {
      searchCache.set(key, { at: Date.now(), hits: merged })
      if (searchCache.size > SEARCH_CACHE_MAX_ENTRIES) {
        const oldest = searchCache.keys().next().value
        if (oldest !== undefined) {
          searchCache.delete(oldest)
        }
      }
    }
    return merged
  })()
  searchInflight.set(key, task)
  try {
    return await task
  } finally {
    searchInflight.delete(key)
  }
}

/* v2.7 — ذاكرة نتائج البحث: قصيرة العمر (مثل انتهاء صلاحية خبار SERP
 * الطازجة) بسقف 40 استعلاماً؛ تُخزن النتائج المدمجة النهائية فقط. */
const SEARCH_CACHE_TTL_MS = 90_000
const SEARCH_CACHE_MAX_ENTRIES = 40
const searchCache = new Map<string, { at: number; hits: WebHit[] }>()
const searchInflight = new Map<string, Promise<WebHit[]>>()

const mergePools = (pools: WebHit[][], query: string): WebHit[] => {
  const byUrl = new Map<string, WebHit>()
  for (const pool of pools) {
    for (const hit of pool) {
      if (!hit.snippet || !hit.url.startsWith('http')) {
        continue
      }
      if (!byUrl.has(hit.url)) {
        byUrl.set(hit.url, hit)
      }
    }
  }
  const terms = significantTerms(query)
  const ordered = pools.map((pool) =>
    pool
      .filter((hit) => byUrl.has(hit.url))
      .slice()
      .sort((a, b) => relevanceScore(b, terms) - relevanceScore(a, terms))
  )
  const seen = new Set<string>()
  const perDomain = new Map<string, number>()
  const merged: WebHit[] = []
  let added = true
  while (merged.length < MAX_HITS && added) {
    added = false
    for (const pool of ordered) {
      if (merged.length >= MAX_HITS) {
        break
      }
      const hit = pool.shift()
      if (!hit || seen.has(hit.url)) {
        continue
      }
      const domain = hostname(hit.url)
      const count = perDomain.get(domain) ?? 0
      if (count >= MAX_PER_DOMAIN) {
        continue
      }
      seen.add(hit.url)
      perDomain.set(domain, count + 1)
      merged.push(hit)
      added = true
    }
  }
  return merged
}

export const buildSearchContext = (query: string, hits: WebHit[]): string => {
  if (hits.length === 0) {
    return ''
  }
  const now = new Date()
  const today = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`
  const lines = hits.map(
    (hit, index) => `[${index + 1}] ${hit.title} (${hit.url})\n${hit.snippet.slice(0, 480)}`
  )
  return [
    `Web search results for "${query}" (live search, fetched just now on ${today} UTC):`,
    ...lines,
    `Today is ${today}. Prefer the most recent information in these results; if a result is clearly outdated, note it and rely on newer ones.`,
    'Use these results to answer. Cite sources inline as [1], [2] where used. If the results are insufficient, say so.',
    'GROUNDING RULES: every specific fact, number, name, version, date, API, or code line you state must come from these results, from files actually attached or present in the workspace, or from reliable prior knowledge - never from guesses. If none of these contains the answer, say plainly that you do not know and (when useful) suggest how to find out. Never fabricate citations: cite a [n] number only after actually using that source.',
  ].join('\n')
}

const IMAGE_INTENT_RE =
  /\b(?:draw|paint|generat|creat|mak|render|sketch|design)\w*\b[^.?!]{0,24}\b(?:an?\s+|some\s+|the\s+|this\s+|that\s+)?(?:image|picture|photo|photograph|illustration|artwork|logo|icon|wallpaper|poster|drawing|painting|portrait|avatar|sticker|banner|thumbnail|pfp)s?\b|\b(?:image|picture|photo|photograph|pics?|pfp)s?\s+(?:of|for|showing|featuring|with|about)\b|\b(?:a|an|the)?\s*(?:image|picture|photo|pics?)s?\s+(?:gen(?:erate|eration)?|making)\b|(?:أنشئ|انشئ|اعمل|سوي|صمم|ارسم)\s+(?:لي\s+)?(?:صور[هة]|صورة)|صور[هة]\s+(?:فقط|من|لـ|لى)|صمم\s+(?:لوجو|لوغو|شعار|صورة)|(?:صور[هة]|صورة|ارسم|رسم|رسمة|لوحة)/i

const NON_IMAGE_CONTEXT_RE =
  /\b(website|webpage|web\s?app|landing\s?page|component|gallery|slider|carousel|hero\s?section|html|css|javascript|react|vue|svelte|site|page|dashboard|ui|layout|browser|iframe|canvas\s+animation|svg)\b|موقع|صفحة|واجهة|مكون|تطبيق/i

export const hasImageIntent = (text: string): boolean =>
  text.trim().length > 2 && !NON_IMAGE_CONTEXT_RE.test(text) && IMAGE_INTENT_RE.test(text)

export const extractSearchQuery = (text: string): string => {
  let query = text.trim()
  query = query.replace(
    /^(?:please\s+)?(?:help\s+me\s+)?(?:can\s+you\s+)?(?:search(?:\s+the\s+web)?\s+(?:for|about)|google|look\s?up|find\s+(?:out\s+)?(?:about|info(?:rmation)?\s+on)?|بحث\s+(?:لي\s+)?(?:عن|حول)?|ابحث\s+(?:لي\s+)?(?:عن|حول)?|سيرش\s+(?:لي\s+)?(?:عن)?|دور\s+(?:لي\s+)?(?:على|عن)?|گبد\s+لي\s+عن|اكتب\s+لي\s+عن)\s*/i,
    ''
  )
  query = query.replace(/["“”«»]/g, ' ').replace(/\s+/g, ' ').trim()
  return query.slice(0, 120) || text.trim().slice(0, 120)
}
