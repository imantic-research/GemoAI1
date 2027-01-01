/* v3.8.1 — النص كان يوجّه النموذج إلى أدوات غير موجودة في هذا التطبيق
   (read_project_file / preview_run / list_project_files / read_link) فيُصدر
   استدعاء أداة مجهولة وتُضيّع جولة. الأدوات الحقيقية: web_open وweb_download. */
export const NON_WEB_URL_GUIDE =
  'This runtime has no local web server: workspace files are NOT served on localhost, 127.0.0.1 or file://. ' +
  'web_open and web_download only accept absolute public http(s) URLs; a file the user attached is already available to you as an attachment.'

export type WebUrlVerdict = { ok: true } | { ok: false; why: string }

export const validateWebUrl = (raw: string): WebUrlVerdict => {
  const url = raw.trim()
  if (!url) {
    return {
      ok: false,
      why: 'the URL is empty. Pass an absolute public http(s) URL; attached files are already available to you as attachments.',
    }
  }
  if (/^(file|ftp|ws|wss|blob|data|chrome|about):/i.test(url)) {
    const scheme = url.split(':')[0]?.toUpperCase() ?? 'FILE'
    return {
      ok: false,
      why: `"${url}" is a ${scheme} address, not a web page. ${NON_WEB_URL_GUIDE}`,
    }
  }
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      why: `"${url}" is not an absolute http(s) URL (it looks like a relative path or a bare filename). ${NON_WEB_URL_GUIDE}`,
    }
  }
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) {
      return { ok: false, why: `"${url}" points to localhost — there is no web server on this machine. ${NON_WEB_URL_GUIDE}` }
    }
    if (/^(127\.|0\.0\.0\.0|10\.|192\.168\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return { ok: false, why: `"${url}" points to a private network address that is unreachable from the browser sandbox. ${NON_WEB_URL_GUIDE}` }
    }
    return { ok: true }
  } catch {
    return { ok: false, why: `"${url}" is not a valid URL. ${NON_WEB_URL_GUIDE}` }
  }
}

//
//   file://index.html/../../index.html/../index.html?x=1#top

export type NonWebUrlPathHint = {
  path: string
  dropped: { scheme?: string; host?: string; query?: string; fragment?: string }
}

const isFileLikeSegment = (segment: string): boolean =>
  /\.(html?|css|js|mjs|cjs|jsx|tsx?|json|jsonc|md|markdown|txt|csv|tsv|ya?ml|toml|ini|cfg|py|rb|rs|go|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|sql|lua|dart|vue|svelte|r|svg|png|jpe?g|gif|webp|ico|pdf|zip|env)$/i.test(segment)

export const workspacePathHintFromNonWebUrl = (raw: string): NonWebUrlPathHint | null => {
  const url = (raw ?? '').trim()
  if (!url || url.length > 512) {
    return null
  }
  const dropped: NonWebUrlPathHint['dropped'] = {}
  let rest = url
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest)
  if (schemeMatch) {
    dropped.scheme = schemeMatch[1]?.toLowerCase()
    rest = rest.slice(schemeMatch[0].length)
  } else if (/^(file|blob):/i.test(rest)) {
    dropped.scheme = rest.split(':')[0]?.toLowerCase()
    rest = rest.replace(/^[a-z][a-z0-9+.-]*:/i, '')
  }
  if (rest.startsWith('//')) {
    rest = rest.slice(2)
  }
  const hostMatch = /^([a-z0-9_.-]+|\[[0-9a-f:]+\])(?::\d+)?(?:\/|$)/i.exec(rest)
  if (hostMatch && (dropped.scheme || /^[a-z0-9_.-]+$/i.test(hostMatch[1] ?? ''))) {
    dropped.host = hostMatch[1]
    rest = rest.slice(hostMatch[0].length)
  }
  const hashIndex = rest.indexOf('#')
  if (hashIndex >= 0) {
    dropped.fragment = rest.slice(hashIndex + 1)
    rest = rest.slice(0, hashIndex)
  }
  const queryIndex = rest.indexOf('?')
  if (queryIndex >= 0) {
    dropped.query = rest.slice(queryIndex + 1)
    rest = rest.slice(0, queryIndex)
  }
  const segments: string[] = []
  for (const part of rest.split(/[\\/]+/)) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      segments.pop()
      continue
    }
    const hasControl = Array.from(part).some((ch) => {
      const code = ch.charCodeAt(0)
      return code < 0x20 || code === 0x7f
    })
    if (hasControl || part.length > 120) {
      return null
    }
    segments.push(part)
  }
  if (segments.length === 0 || segments.length > 24) {
    return null
  }
  const path = segments.join('/')
  if (!isFileLikeSegment(segments[segments.length - 1] ?? '')) {
    return null
  }
  return { path, dropped }
}

export const matchWorkspacePath = (wanted: string, tree: readonly { path: string }[]): string[] => {
  const clean = wanted.replace(/^\.\//, '').replace(/^\/+/, '').trim()
  if (!clean) {
    return []
  }
  const base = clean.split('/').slice(-1)[0] ?? ''
  const exact = tree.filter((file) => file.path === clean).map((file) => file.path)
  if (exact.length > 0) {
    return exact
  }
  const suffix = tree.filter((file) => file.path.endsWith(`/${clean}`)).map((file) => file.path)
  if (suffix.length > 0) {
    return suffix.slice(0, 5)
  }
  if (base) {
    return tree.filter((file) => file.path.split('/').slice(-1)[0] === base).map((file) => file.path).slice(0, 5)
  }
  return []
}

export const buildNonWebUrlCorrection = (
  hint: NonWebUrlPathHint,
  matches: readonly string[],
  intent: 'read' | 'download'
): { ok: false; summary: string; output: string; reason: 'aborted' } => {
  if (matches.length > 0) {
    const target = matches[0] as string
    const extras = matches.slice(1, 4)
    const action =
      intent === 'read'
        ? `The address pointed at the attached file "${target}" — its content is already available to you as an attachment; do not fetch it.`
        : `The address pointed at the attached file "${target}" — use the attachment content you already have; web_download only fetches public http(s) URLs.`
    return {
      ok: false,
      summary: `Workspace file: ${target}`,
      output: [
        `CORRECTED ACTION (do this instead — do NOT retry any file://, localhost or relative URL): ${action}`,
        /\.html?$/i.test(target)
          ? `The attached HTML file "${target}" is already available to you as an attachment.`
          : '',
        extras.length > 0 ? `Other matching workspace paths: ${extras.join(', ')}.` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      reason: 'aborted',
    }
  }
  return {
    ok: false,
    summary: `Not in workspace: ${hint.path}`,
    output: [
      `The address normalizes to workspace path "${hint.path}", but no attached file matches it.`,
      'Do NOT retry with another file://, localhost, 127.0.0.1 or relative URL — none of them can ever work. Ask the user to attach the file if you need it.',
    ].join('\n'),
    reason: 'aborted',
  }
}
