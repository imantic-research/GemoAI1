/**
 * v1.18.1（根修 · 用户实测截图）：幻觉 URL 守卫 —— workspace 不是 web 服务器。
 *
 * 实测事故：模型创建 HTML 页面后想「读回自己的页面」，幻觉出 file://、localhost、
 * 127.0.0.1、相对路径等十几种变体，read_link 每次都报「blocked or offline」——
 * 模型不知道原因就换个 URL 继续试，一次任务连烧 10+ 次调用（用户截图元凶）。
 *
 * 根修：在 fetch 之前就诚实拦截，给出精确原因 + 可执行的替代动作
 * （read_project_file 检查文件 / preview_run 渲染页面）。纯函数 —— 无依赖，
 * 单元测试直接断言（scripts/test-tools2.mjs 的 v1.18.1 段）。
 */

/** read_link / web_download 的可执行纠正指引（同一个真源，绝不给误导性文案） */
export const NON_WEB_URL_GUIDE =
  'This runtime has no local web server: workspace files are NOT served on localhost, 127.0.0.1 or file://. ' +
  'To inspect a workspace file use read_project_file; to render an HTML page use preview_run; ' +
  'read_link / web_download only accept absolute public http(s) URLs.'

export type WebUrlVerdict = { ok: true } | { ok: false; why: string }

/** 幻觉 URL 分类拦截：非 http(s) 方案 / 相对路径 / 本机与内网地址 → 精确原因 */
export const validateWebUrl = (raw: string): WebUrlVerdict => {
  const url = raw.trim()
  if (!url) {
    return {
      ok: false,
      why: 'the URL is empty. Pass an absolute public http(s) URL, or use read_project_file / preview_run for workspace files.',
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

// ---------- v1.18.2：幻觉 URL → 工作区路径归一（根修的第二半） ----------
//
// 实测事故形态：模型想读回自己建的 index.html，幻觉出
//   file://index.html/../../index.html/../index.html?x=1#top
// 拦截它只是止血；根修是把这条 URL「翻译」回模型真正想做的事 ——
// 去掉方案头 / 查询串 / 锚点，解析 . / .. 段，得到工作区相对路径 index.html，
// 然后由 tools.ts 对照真实工作区清单给出精确的 read_project_file 调用。
// 纯函数（无 IO）—— 工作区对照在执行器层做，这里只做确定性归一。

export type NonWebUrlPathHint = {
  /** 从幻觉 URL 归一出的工作区相对路径（无方案头 / 无查询 / 无锚点 / 已解析 .. 与 .） */
  path: string
  /** 归一过程中丢弃的部分（方案、主机、查询、锚点）—— 溯源用 */
  dropped: { scheme?: string; host?: string; query?: string; fragment?: string }
}

const isFileLikeSegment = (segment: string): boolean =>
  /\.(html?|css|js|mjs|cjs|jsx|tsx?|json|jsonc|md|markdown|txt|csv|tsv|ya?ml|toml|ini|cfg|py|rb|rs|go|java|kt|swift|c|h|cpp|hpp|cs|php|sh|bash|sql|lua|dart|vue|svelte|r|svg|png|jpe?g|gif|webp|ico|pdf|zip|env)$/i.test(segment)

/**
 * 把幻觉的非 web URL 归一成工作区相对路径提示。
 * 只对「看起来在指工作区文件」的 URL 产出（file://、localhost/127.0.0.1、
 * 或裸相对路径 + 文件名后缀）；纯乱码或空输入返回 null。
 * 例：file://index.html/../../index.html/../index.html?x=1#top → index.html
 *     http://localhost:3000/foo/bar.html?x=1 → foo/bar.html
 */
export const workspacePathHintFromNonWebUrl = (raw: string): NonWebUrlPathHint | null => {
  const url = (raw ?? '').trim()
  if (!url || url.length > 512) {
    return null
  }
  const dropped: NonWebUrlPathHint['dropped'] = {}
  let rest = url
  // 1) 方案头
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest)
  if (schemeMatch) {
    dropped.scheme = schemeMatch[1]?.toLowerCase()
    rest = rest.slice(schemeMatch[0].length)
  } else if (/^(file|blob):/i.test(rest)) {
    dropped.scheme = rest.split(':')[0]?.toLowerCase()
    rest = rest.replace(/^[a-z][a-z0-9+.-]*:/i, '')
  }
  // 2) 主机（file://host/ 或 http://host[:port]/）
  if (rest.startsWith('//')) {
    rest = rest.slice(2)
  }
  const hostMatch = /^([a-z0-9_.-]+|\[[0-9a-f:]+\])(?::\d+)?(?:\/|$)/i.exec(rest)
  if (hostMatch && (dropped.scheme || /^[a-z0-9_.-]+$/i.test(hostMatch[1] ?? ''))) {
    dropped.host = hostMatch[1]
    rest = rest.slice(hostMatch[0].length)
  }
  // 3) 查询串与锚点 —— 绝不成为本地文件名的一部分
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
  // 4) 解析段（解析 . 与 ..；.. 在根处夹断 —— 提示用途，不越界）
  const segments: string[] = []
  for (const part of rest.split(/[\\/]+/)) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      segments.pop()
      continue
    }
    // 控制字符检查走 charCodeAt（与 workspaceFsTools.sanitizeWorkspacePath 同一手法 ——
    // 避免正则字符类里的控制字符字面量触发 no-control-regex）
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
  // 必须像一条真实的工作区文件路径（末段带文件后缀；纯目录 → 不猜）
  if (!isFileLikeSegment(segments[segments.length - 1] ?? '')) {
    return null
  }
  return { path, dropped }
}

// ---------- v1.18.2：工作区最近匹配 + 纠正性回执（纯函数，Node 直测） ----------

/** 工作区清单内对目标路径的最近命中（精确 → 后缀 → 末段同名；≤5 条候选）。
 *  覆盖 ZIP 导入的根目录前缀差异（模型猜 src/app.tsx，真路径 project/src/app.tsx）。 */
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

/** read_link / web_download 拒绝非 web URL 时的纠正性回执（纯文本组装 —— 单测直测）。 */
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
        ? `Call read_project_file with {"path": "${target}"} — that is the real workspace file this address was pointing at.`
        : `Call read_project_file with {"path": "${target}"} to inspect it (web_download only fetches public http(s) URLs and cannot save a local workspace file).`
    return {
      ok: false,
      summary: `Workspace file: ${target}`,
      output: [
        `CORRECTED ACTION (do this instead — do NOT retry any file://, localhost or relative URL): ${action}`,
        /\.html?$/i.test(target)
          ? `To render and visually verify this HTML page, call preview_run with {"entry": "${target}"}.`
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
      `The address normalizes to workspace path "${hint.path}", but no such file exists in this workspace (call list_project_files to see the real paths).`,
      'Do NOT retry with another file://, localhost, 127.0.0.1 or relative URL — none of them can ever work. Use list_project_files to find the real path, then read_project_file (or preview_run for HTML).',
    ].join('\n'),
    reason: 'aborted',
  }
}
