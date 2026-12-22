/**
 * Unified web search + page reader proxy (v2.13 — «نظام بحث مثل كلاود»).
 *
 * Two routes, both auth-optional (the same contract as /v1/provider-test: a
 * missing Authorization header proceeds anonymously, a present but invalid
 * token stays a hard auth failure):
 *
 *   GET /v1/web-search?q=<query>&lang=<ar|en>
 *     Server-side DuckDuckGo SERP (html + lite endpoints). The Worker fetch
 *     has no browser CORS limits, so this returns real general-web results —
 *     the primary engine the SPA merges with its public API engines.
 *
 *   GET /v1/web-open?url=<public page>
 *     Guarded readable-text extraction for one public http(s) page: the
 *     middle fallback between the SPA's direct fetch and the r.jina.ai
 *     reader (which is rate-limited), used by web_open and deep research.
 *
 * Both routes are DB-free (no quota accounting) and hard-capped: 9s upstream
 * timeout, bounded result counts and bounded read sizes, so a slow or huge
 * upstream can never pin a Worker invocation.
 */

import { timeoutSignal } from '../abort';
import { errorPayload, json } from '../http';
import {
  SsrfBlockedError,
  fetchPublicUrl,
  parsePublicUrl,
  type HostLookup,
} from '../ssrf';

export type WebOpenOptions = { lookupHost?: HostLookup };

const UPSTREAM_TIMEOUT_MS = 9_000;
const MAX_QUERY_CHARS = 200;
const MAX_HITS = 12;
const MAX_PAGE_CHARS = 24_000;
const MAX_PAGE_BYTES = 2_000_000;

// A desktop browser UA: DDG serves the full HTML layout only to real UAs.
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type SearchHit = {
  title: string;
  url: string;
  snippet: string;
  siteName: string;
};

const decodeEntities = (text: string): string =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

const stripTags = (html: string): string =>
  decodeEntities(
    html
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** DDG hrefs arrive as `//duckduckgo.com/l/?uddg=<encoded real url>&amp;rut=…` — unwrap. */
const unwrapDdgHref = (href: string): string => {
  const absolute = /^https?:\/\//i.test(href);
  const protocolRelative = href.startsWith('//');
  let raw = href;
  if (protocolRelative) {
    raw = `https:${href}`;
  } else if (!absolute) {
    // Relative hrefs only make sense as /l/?uddg=… redirects; anything else
    // resolves against duckduckgo.com and is a junk anchor → reject.
    if (!href.startsWith('/')) {
      return '';
    }
    raw = `https://duckduckgo.com${href}`;
  }
  try {
    const parsed = new URL(raw);
    const uddg = parsed.searchParams.get('uddg');
    if (uddg) {
      return uddg;
    }
    return absolute || protocolRelative ? parsed.toString() : '';
  } catch {
    return '';
  }
};

const isHttpHit = (url: string): boolean => /^https?:\/\//i.test(url);

/**
 * Parse the classic DDG HTML layout:
 *   <a rel="nofollow" class="result__a" href="…">Title</a>
 *   <a class="result__snippet" href="…">snippet html…</a>
 * Titles and snippets appear in the same order, so they are zipped.
 */
export const parseDdgHtml = (html: string): SearchHit[] => {
  const links: { url: string; title: string }[] = [];
  const linkRe = /<a[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null && links.length < MAX_HITS) {
    const url = unwrapDdgHref(decodeEntities(match[1] ?? ''));
    const title = stripTags(match[2] ?? '');
    if (isHttpHit(url) && title.length > 1) {
      links.push({ url, title });
    }
  }
  const snippets: string[] = [];
  const snippetRe = /<(?:a|div|td|span)[^>]*class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/gi;
  while ((match = snippetRe.exec(html)) !== null && snippets.length < MAX_HITS) {
    snippets.push(stripTags(match[1] ?? ''));
  }
  const seen = new Set<string>();
  const hits: SearchHit[] = [];
  links.forEach((link, index) => {
    if (seen.has(link.url)) {
      return;
    }
    seen.add(link.url);
    const snippet = snippets[index] && snippets[index].length > 2 ? snippets[index] : link.title;
    hits.push({
      title: link.title.slice(0, 200),
      url: link.url,
      snippet: snippet.slice(0, 480),
      siteName: hostOf(link.url),
    });
  });
  return hits;
};

/** Parse the DDG lite layout: `<a class="result-link" href="…">Title</a>` —
 * href and class may appear in either attribute order. */
export const parseDdgLite = (html: string): SearchHit[] => {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b([\s\S]*?)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const attrs = match[1] ?? '';
    if (!/class\s*=\s*["'][^"']*result-link/i.test(attrs)) {
      continue;
    }
    const url = unwrapDdgHref(decodeEntities(attrs.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? ''));
    const title = stripTags(match[2] ?? '');
    if (!isHttpHit(url) || title.length < 2 || seen.has(url)) {
      continue;
    }
    seen.add(url);
    hits.push({
      title: title.slice(0, 200),
      url,
      snippet: title,
      siteName: hostOf(url),
    });
  }
  if (hits.length > 0) {
    return hits;
  }
  // r.jina.ai-style markdown fallback when the lite layout changes.
  const mdRe = /\[([^\]\n]{3,120})\]\((https?:\/\/[^)\s]+)\)/g;
  while ((match = mdRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const url = match[2];
    const title = stripTags(match[1]);
    if (!isHttpHit(url) || seen.has(url) || url.includes('duckduckgo.com')) {
      continue;
    }
    seen.add(url);
    hits.push({ title: title.slice(0, 200), url, snippet: title, siteName: hostOf(url) });
  }
  return hits;
};

const fetchUpstream = async (url: string, init: RequestInit, parent: AbortSignal | undefined) => {
  const timed = timeoutSignal(parent, UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: timed.signal });
  } finally {
    timed.cleanup();
  }
};

const searchDuckDuckGoHtml = async (query: string, lang: string, parent: AbortSignal | undefined) => {
  const response = await fetchUpstream(
    'https://html.duckduckgo.com/html/',
    {
      method: 'POST',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept-Language': lang === 'ar' ? 'ar,en;q=0.8' : 'en;q=0.9,ar;q=0.5',
      },
      body: new URLSearchParams({ q: query, kl: lang === 'ar' ? 'wt-wt' : 'wt-wt' }).toString(),
      redirect: 'follow',
    },
    parent,
  );
  if (!response.ok) {
    return null;
  }
  return parseDdgHtml(await response.text());
};

const searchDuckDuckGoLite = async (query: string, lang: string, parent: AbortSignal | undefined) => {
  const response = await fetchUpstream(
    `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`,
    {
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': lang === 'ar' ? 'ar,en;q=0.8' : 'en;q=0.9',
      },
      redirect: 'follow',
    },
    parent,
  );
  if (!response.ok) {
    return null;
  }
  return parseDdgLite(await response.text());
};

/** Mojeek — محرك ويب عام صديق للروبوتات: تخطيط `<a class="title" href>`. */
export const parseMojeek = (html: string): SearchHit[] => {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b([\s\S]*?)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null && hits.length < MAX_HITS) {
    const attrs = match[1] ?? '';
    if (!/class\s*=\s*"[^"]*\btitle\b/i.test(attrs)) {
      continue;
    }
    const url = attrs.match(/href\s*=\s*"([^"]+)"/i)?.[1] ?? '';
    const title = stripTags(match[2] ?? '');
    if (!isHttpHit(url) || title.length < 2 || seen.has(url)) {
      continue;
    }
    seen.add(url);
    hits.push({
      title: title.slice(0, 200),
      url,
      snippet: title,
      siteName: hostOf(url),
    });
  }
  return hits;
};

const searchMojeek = async (query: string, lang: string, parent: AbortSignal | undefined) => {
  const response = await fetchUpstream(
    `https://www.mojeek.com/search?q=${encodeURIComponent(query)}`,
    {
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_UA,
        'Accept-Language': lang === 'ar' ? 'ar,en;q=0.8' : 'en;q=0.9',
        Accept: 'text/html',
      },
      redirect: 'follow',
    },
    parent,
  );
  if (!response.ok) {
    return null;
  }
  return parseMojeek(await response.text());
};

const decodeEntitiesSoft = (text: string): string =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

/** Wikipedia server-side: JSON موثوق، وبديل أخير لا يحجب عادة. */
const searchWikipediaServer = async (query: string, lang: string, parent: AbortSignal | undefined) => {
  const langs: Array<'ar' | 'en'> = lang === 'ar' ? ['ar', 'en'] : ['en'];
  const results = await Promise.all(
    langs.map(async (wikiLang) => {
      const url =
        `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&format=json` +
        `&srlimit=6&srsearch=${encodeURIComponent(query)}`;
      try {
        const response = await fetchUpstream(
          url,
          {
            method: 'GET',
            headers: { 'User-Agent': `${DESKTOP_UA} (GemoSearch/2.13)`, Accept: 'application/json' },
            redirect: 'follow',
          },
          parent,
        );
        if (!response.ok) {
          return [] as SearchHit[];
        }
        const body = (await response.json()) as {
          query?: { search?: { title?: string; snippet?: string }[] };
        };
        return (body.query?.search ?? []).flatMap((item) => {
          if (!item.title) {
            return [] as SearchHit[];
          }
          return [
            {
              title: item.title,
              url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
              snippet: decodeEntitiesSoft((item.snippet ?? '').replace(/<[^>]*>/g, '')),
              siteName: `${wikiLang}.wikipedia.org`,
            },
          ] as SearchHit[];
        });
      } catch {
        return [] as SearchHit[];
      }
    }),
  );
  const hits: SearchHit[] = [];
  for (const pool of results) {
    hits.push(...pool);
  }
  return hits;
};

/** GET /v1/web-search?q=…&lang=ar|en — real general-web results, CORS-free from the Worker.
 * سلسلة بدائل حقيقية: DuckDuckGo HTML ← Lite ← Mojeek ← Wikipedia — كلها
 * تنطلق معاً (أسوأ حالة = مهلة منبع واحد 9 ثوانٍ لا مجموعها) وأول محرك
 * بترتيب الأولوية يعيد نتائج يفوز، وتقرير التشغيل يقول من أجاب فعلياً. */
export const handleWebSearchRoute = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, MAX_QUERY_CHARS);
  const lang = url.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
  if (!query) {
    return errorPayload('Missing "q" — pass a search query, e.g. /v1/web-search?q=latest+ai+news', 'bad_request', 400);
  }
  const upstreams: Array<{ name: string; run: () => Promise<SearchHit[] | null> }> = [
    { name: 'duckduckgo-html', run: () => searchDuckDuckGoHtml(query, lang, request.signal) },
    { name: 'duckduckgo-lite', run: () => searchDuckDuckGoLite(query, lang, request.signal) },
    { name: 'mojeek', run: () => searchMojeek(query, lang, request.signal) },
    { name: 'wikipedia', run: () => searchWikipediaServer(query, lang, request.signal) },
  ];
  // جميع المنابع تبدأ فوراً؛ الحسم بترتيب الأولوية فوق النتائج المستقرة.
  const settled = upstreams.map((upstream) =>
    upstream
      .run()
      .then((hits) => ({ name: upstream.name, hits }))
      .catch(() => ({ name: upstream.name, hits: null as SearchHit[] | null })),
  );
  const trace: string[] = [];
  for (const pending of settled) {
    const outcome = await pending;
    const ok = outcome.hits !== null && outcome.hits.length > 0;
    trace.push(`${outcome.name}:${ok ? 'ok' : 'empty'}`);
    if (ok) {
      return json({
        query,
        engine: outcome.name,
        count: outcome.hits!.length,
        hits: outcome.hits!.slice(0, MAX_HITS),
      });
    }
  }
  return json({ query, engine: 'none', count: 0, hits: [], trace });
};

/** Lexical SSRF guard shared with /v1/provider-test (DNS + redirects checked at fetch). */
const isPublicHttpUrl = (candidate: string): boolean =>
  parsePublicUrl(candidate, { protocols: ['http:', 'https:'] }) !== null;

const htmlToReadableText = (html: string): { title: string; text: string } => {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1] ?? '').slice(0, 200) : '';
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:nav|footer|header|aside|form|iframe)[\s\S]*?<\/(?:nav|footer|header|aside|form|iframe)>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const text = decodeEntities(body.replace(/<[^>]*>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { title, text: text.slice(0, MAX_PAGE_CHARS) };
};

/** GET /v1/web-open?url=… — readable text of one public page (DNS+redirect guarded, capped). */
export const handleWebOpenRoute = async (
  request: Request,
  options: WebOpenOptions = {},
): Promise<Response> => {
  const url = new URL(request.url);
  const target = (url.searchParams.get('url') ?? '').trim();
  if (!target) {
    return errorPayload('Missing "url" — pass a public http(s) page URL.', 'bad_request', 400);
  }
  if (!isPublicHttpUrl(target)) {
    return errorPayload(
      'Only absolute public http(s) URLs are accepted (no localhost, private networks, credentials or non-http schemes).',
      'url_not_allowed',
      400,
    );
  }
  let response: Response;
  const timed = timeoutSignal(request.signal, UPSTREAM_TIMEOUT_MS);
  try {
    const result = await fetchPublicUrl(target, {
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_UA,
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5',
        'Accept-Language': 'ar;q=0.8,en;q=0.9',
      },
      protocols: ['http:', 'https:'],
      lookupHost: options.lookupHost,
      signal: timed.signal,
    });
    // Every redirect hop was validated inside fetchPublicUrl before it was requested.
    response = result.response;
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return errorPayload(
        `The URL was refused by the SSRF guard: ${error.message}`,
        'url_not_allowed',
        400,
      );
    }
    return errorPayload(`Could not reach ${target} (network error or timeout).`, 'url_not_accessible', 502);
  } finally {
    timed.cleanup();
  }
  if (!response.ok) {
    return errorPayload(`Upstream answered HTTP ${response.status} for ${target}.`, 'url_not_accessible', 502);
  }
  const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
  const declaredLength = Number(response.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PAGE_BYTES) {
    return errorPayload(
      `The page is too large (${Math.round(declaredLength / 1000)}KB, limit ${MAX_PAGE_BYTES / 1000}KB).`,
      'resource_exhausted',
      413,
    );
  }
  const raw = (await response.text()).slice(0, MAX_PAGE_BYTES * 2);
  if (raw.length > MAX_PAGE_BYTES) {
    return errorPayload(
      `The page is too large (over ${MAX_PAGE_BYTES / 1000}KB readable).`,
      'resource_exhausted',
      413,
    );
  }
  if (contentType.includes('html')) {
    const { title, text } = htmlToReadableText(raw);
    if (text.length < 80) {
      return errorPayload('The page rendered no readable text.', 'url_not_accessible', 502);
    }
    return json({ url: target, title: title || target, text, contentType: contentType || 'text/html' });
  }
  if (contentType.includes('text/') || contentType.includes('json') || contentType === '') {
    const text = raw.slice(0, MAX_PAGE_CHARS);
    if (!text.trim()) {
      return errorPayload('The URL returned an empty body.', 'url_not_accessible', 502);
    }
    return json({ url: target, title: target, text, contentType: contentType || 'text/plain' });
  }
  return errorPayload(
    `Unsupported content type "${contentType}" — only HTML, text and JSON can be read.`,
    'bad_request',
    415,
  );
};
