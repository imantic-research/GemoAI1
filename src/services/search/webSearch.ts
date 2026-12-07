/**
 * 客户端联网搜索（静态站点、无密钥、CORS 友好）：
 * - DuckDuckGo Instant Answer API（access-control-allow-origin: *，免密钥）
 * - Wikipedia 全文搜索 API（origin=* 显式开 CORS，按查询语言自动选 ar/en 站点）
 * 两路并行、合并去重、按相关度截断；任一路失败静默降级到另一路。
 * 用于 OpenAI 兼容服务商的「联网搜索」：搜索结果注入请求上下文，来源展示在消息时间线。
 */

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

/** 去掉 HTML 标签与实体（Wikipedia 摘要带 <span class="searchmatch">） */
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
  // v1.1.0：调用方信号已中止时立即联动（旧实现只挂监听 —— 已触发的事件不会
  // 再来，请求照样跑满 12s 超时，取消形同虚设）。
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

/** DuckDuckGo Instant Answer：Abstract + RelatedTopics 取有链接的结果 */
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

/** DuckDuckGo Lite（HTML 版）：Instant Answer 只有摘要级结果时的主结果列表补充。
 *  lite.duckduckgo.com 返回极简 HTML（CORS 由 r.jina.ai 阅读器代理兜底），
 *  解析 <a class='result-link'> 拿到真实搜索结果序列 —— 覆盖 IA API 覆盖不到的长尾查询。 */
const searchDuckDuckGoLite = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const { signal: timed, done } = withTimeout(signal)
  try {
    const lite = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`
    let html: string | null = null
    // v1.1.0 根因修复：CORS 拦截的 fetch 是「拒绝」而非「非 2xx」—— 旧实现的
    // else 分支（r.jina.ai 代理）只在直连返回 4xx/5xx 时才走，浏览器里直连
    // lite.duckduckgo.com 恒拒绝 → 外层 catch 直接空手而归，代理代码从未活过。
    // 现在直连失败（拒绝或非 2xx）都回落代理。
    try {
      const direct = await fetch(lite, { signal: timed })
      if (direct?.ok) {
        html = await direct.text()
      }
    } catch {
      /* CORS 拒绝 / 网络失败 → 走阅读器代理 */
    }
    if (html === null) {
      // CORS 被拦时走阅读器代理（返回 Markdown，含链接与标题）
      try {
        const reader = await fetch(`https://r.jina.ai/${lite}`, { signal: timed })
        if (reader?.ok) {
          html = await reader.text()
        }
      } catch {
        /* 代理也不可达：如实空手而归 */
      }
    }
    if (!html) {
      return []
    }
    const hits: WebHit[] = []
    // HTML 版：<a rel="nofollow" href="URL" class='result-link'>TITLE</a>
    // v1.1.0 修复：属性序无关匹配 —— 旧正则硬性要求 class 在 href 之前，而真实
    // DDG Lite 标记（与本行注释记录的形态一致）是 href 在前 → HTML 路径 0 命中，
    // 直接抓取成功时引擎形同虚设。先匹配整个 <a …> 开标签再独立提取两个属性。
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
    // Markdown 阅读器版：[TITLE](URL) 行序列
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

/** Wikipedia 全文搜索：阿拉伯语查询走 ar 站点，其余走 en 站点 */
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

/** Hacker News（Algolia API，无需密钥）：技术 / 产品 / 讨论类查询的高质量补充 */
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

/** Stack Exchange（官方 API，无需密钥）：编程 / 技术问答 */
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

/** Reddit（公开 .json 搜索）：真实讨论 / 经验 / 评测 */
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

/** GitHub（公开仓库搜索）：代码 / 库 / 项目类查询 */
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

/** 合并多引擎结果（Wikipedia / DDG / HN / StackOverflow / Reddit / GitHub + Wikidata / Openlibrary）：
 *  轮转交错 + 单域名限额，保证来源多样性（不被单一站点刷屏） */

/** Wikidata（开放知识图谱：实体与事实，CORS 开放）—— 补足百科之外的结构化事实 */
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

/** Open Library（开放书籍目录，CORS 开放）—— 书籍 / 作者 / 出版信息 */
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

/** Crossref（学术文献元数据，官方 API，CORS 开放已验证）：论文 / 研究 / 引文类查询 */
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

/** v1.48.7 OpenAlex（2.5 亿篇学术文献，CORS 完全开放 *——用户命令 «استعمل نفس
 *  نظام لي مستعمل عند كلاود و شات جيبتي جيب اوراق بحثيه»）：论文通道第二路 ——
 *  与 Crossref 并行，被引数入摘要帮研究员挑选高影响力论文；无 Key 的共享
 *  预算可能在高峰限流 —— 失败静默降级（Crossref 兜底），绝不伪造论文。 */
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

/** 查询词 → 有效词集合（评分用；去停用词/问句词） */
const QUERY_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'for', 'to', 'is', 'are', 'what', 'which', 'who', 'how', 'why',
  'when', 'where', 'does', 'do', 'did', 'can', 'could', 'should', 'would', 'and', 'or', 'best', 'about',
  'ماهو', 'ماهي', 'ما', 'هو', 'هي', 'في', 'من', 'على', 'عن', 'هل', 'كيف', 'ليش', 'لماذا', 'وين', 'شلون',
  'افضل', 'أفضل', 'احسن', 'ما', 'هو', 'شو', 'ايش', 'اكون', 'يعني', 'لكن', 'مع',
  // v1.46.0（用户命令 «صلح مشكلة دقة بححث»）：阿语停用词补全（冠词/代词/系词/泛称）
  'الى', 'إلى', 'التي', 'الذي', 'الذين', 'هذه', 'هذا', 'ذلك', 'تلك', 'كان', 'كانت', 'يكون', 'تحت',
  'بين', 'كل', 'بعض', 'غير', 'حول', 'اثناء', 'أثناء', 'لم', 'لن', 'لا', 'أن', 'ان', 'إن', 'اذا', 'إذا',
  'عند', 'عندما', 'قد', 'هناك', 'اليوم', 'بشكل', 'جدا', 'أو', 'او', 'ثم', 'بحث', 'ابحث',
])

/**
 * v1.46.0（用户命令 «صلح مشكلة دقة بححث علي مصادر»）：阿语匹配归一化 ——
 * 只用于相关性匹配，不改写查询原文：
 * - 删 harakat/tatweel（\u064B-\u0652、\u0670、\u0640）；
 * - 统一 alef 变体（أ إ آ → ا）、ة → ه、ى → ي、ئ/ء 保留。
 * 「أسعار」与 «اسعار»、同名带/不带 تشكيل 的命中从此等价。
 */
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

/** 相关度评分（0–1）：标题命中加权高于摘要命中 —— 轮转前先在池内排序。
 *  v1.46.0：阿语归一化后匹配（تشكيل / alef 变体不再漏配）。 */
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

/** 精简重试查询：首战结果太少时去掉问句修饰、只留核心词（≤6 个） */
const simplifyQuery = (query: string): string =>
  significantTerms(query).slice(0, 6).join(' ').trim()

export const searchWeb = async (query: string, signal?: AbortSignal): Promise<WebHit[]> => {
  const trimmed = query.trim()
  if (!trimmed) {
    return []
  }
  const runAll = async (searchQuery: string) => {
    // 十一路并发（各自带超时与静默失败，慢引擎不拖整体）—— v9.7.1 加入 Crossref
    // 学术通道；v1.48.7 加入 OpenAlex 论文通道（Claude/ChatGPT 式「带论文」）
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
  // v9.7.1 结果过少时的精简重试：去问句修饰再战一轮（只补齐，不覆盖已有）
  let merged = mergePools(pools, trimmed)
  if (merged.length < 4) {
    const simplified = simplifyQuery(trimmed)
    if (simplified && simplified !== trimmed.toLowerCase()) {
      const retryPools = await runAll(simplified)
      merged = mergePools([...pools, ...retryPools], trimmed)
    }
  }
  return merged
}

/** 合并多引擎结果（轮转交错 + 单域名限额 + v9.7.1 池内相关度预排序） */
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
  // v9.7.1：每池先按相关度排序（标题命中优先）—— 轮转出场的是各池最优，不再只是引擎默认序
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

/** 把搜索结果拼成注入上下文的文本块（模型可引用 [n] 标号） */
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
    // v1.17.0 反幻觉纪律（用户铁律）：只写来源里真实存在的事实；检索不到就说不知道
    'GROUNDING RULES: every specific fact, number, name, version, date, API, or code line you state must come from these results, from files actually attached or present in the workspace, or from reliable prior knowledge - never from guesses. If none of these contains the answer, say plainly that you do not know and (when useful) suggest how to find out. Never fabricate citations: cite a [n] number only after actually using that source.',
  ].join('\n')
}

// ---------- 意图识别：生成图片路由 ----------
// v1.2.2（根因修复·用户拍板）：搜索意图检测（hasSearchIntent / SEARCH_INTENT_RE /
// GREETING_ONLY_RE）已整体删除 —— 它是「Deep Research 自己跑起来」的根因
// （Agent 会话里命中 search / news / أخبار / اليوم 等词就自动点燃整场研究，
// 用户没要求也被跑）。联网研究的唯一合法入口：显式 @ 面板芯片 / 手打
// @deepresearch / @research / @web（见 chat/store.ts searchRequested）。

/**
 * 生成图片意图关键词（中英阿）：命中且当前模型非图像模型时自动路由到图像模型。
 * v1.6.0（根修 M8）：负向护栏 —— 旧正则 24 字符窗口把「create an image gallery
 * website / generate an image carousel component」这类网页/组件请求整个劫到
 * 生图管线（正文模型根本收不到）。现在：请求含网页 / 应用 / 组件 / 代码上下文
 * 词时绝不路由生图；画图动词必须紧邻图片名词。
 * v1.45.0（用户实测 «Creat photo cat 🐈 得到 I'm a text-only AI» 而同类阿语请求
 * 却成功 —— 从根上修死三处漏检）：
 *  ① 动词词形放宽：creat\\w*（create/creates/creating/created/creat 拼写容错）、
 *     generat\\w*、mak\\w* 等词干匹配，不再死磕 \bcreate\b 全词；
 *  ② 动词→名词窗口 12 → 24 字符（"creat photo cat" 中间隔了空格+定语也不脱靶）；
 *  ③ 新增「名词 + of/for/with/showing」之外的裸名词变体（photos/pics/pfp…）
 *     与阿语 صمم / صورة فقط 等口语形态；emoji 不影响命中。
 */
const IMAGE_INTENT_RE =
  /\b(?:draw|paint|generat|creat|mak|render|sketch|design)\w*\b[^.?!]{0,24}\b(?:an?\s+|some\s+|the\s+|this\s+|that\s+)?(?:image|picture|photo|photograph|illustration|artwork|logo|icon|wallpaper|poster|drawing|painting|portrait|avatar|sticker|banner|thumbnail|pfp)s?\b|\b(?:image|picture|photo|photograph|pics?|pfp)s?\s+(?:of|for|showing|featuring|with|about)\b|\b(?:a|an|the)?\s*(?:image|picture|photo|pics?)s?\s+(?:gen(?:erate|eration)?|making)\b|(?:أنشئ|انشئ|اعمل|سوي|صمم|ارسم)\s+(?:لي\s+)?(?:صور[هة]|صورة)|صور[هة]\s+(?:فقط|من|لـ|لى)|صمم\s+(?:لوجو|لوغو|شعار|صورة)|(?:صور[هة]|صورة|ارسم|رسم|رسمة|لوحة)/i

/** v1.6.0：网页 / 应用 / 代码交付上下文 —— 这类请求要的是工程产物，不是位图 */
const NON_IMAGE_CONTEXT_RE =
  /\b(website|webpage|web\s?app|landing\s?page|component|gallery|slider|carousel|hero\s?section|html|css|javascript|react|vue|svelte|site|page|dashboard|ui|layout|browser|iframe|canvas\s+animation|svg)\b|موقع|صفحة|واجهة|مكون|تطبيق/i

/** 消息是否明确要求生成图片（工程上下文请求绝不路由生图） */
export const hasImageIntent = (text: string): boolean =>
  text.trim().length > 2 && !NON_IMAGE_CONTEXT_RE.test(text) && IMAGE_INTENT_RE.test(text)

/** 从消息提炼搜索词：去掉祈使前缀（"帮我搜索/搜一下…"），截断到 120 字符（v9.7.1：90 → 120） */
export const extractSearchQuery = (text: string): string => {
  let query = text.trim()
  query = query.replace(
    /^(?:please\s+)?(?:help\s+me\s+)?(?:can\s+you\s+)?(?:search(?:\s+the\s+web)?\s+(?:for|about)|google|look\s?up|find\s+(?:out\s+)?(?:about|info(?:rmation)?\s+on)?|بحث\s+(?:لي\s+)?(?:عن|حول)?|ابحث\s+(?:لي\s+)?(?:عن|حول)?|سيرش\s+(?:لي\s+)?(?:عن)?|دور\s+(?:لي\s+)?(?:على|عن)?|گبد\s+لي\s+عن|اكتب\s+لي\s+عن)\s*/i,
    ''
  )
  query = query.replace(/["“”«»]/g, ' ').replace(/\s+/g, ' ').trim()
  return query.slice(0, 120) || text.trim().slice(0, 120)
}
