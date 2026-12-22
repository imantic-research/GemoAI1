/**
 * Prism is loaded on demand: the main bundle carries no syntax-highlighter
 * core or language grammars. Plain text renders without Prism at all; a code
 * fence with a known language imports the core + that one grammar when it is
 * actually displayed.
 */
type PrismModule = typeof import('prismjs')

let prismPromise: Promise<PrismModule> | null = null

const loadPrism = (): Promise<PrismModule> => {
  prismPromise ??= import('prismjs')
    .then((module) => {
      const prism = (module.default ?? module) as PrismModule
      // Prism language components register themselves on globalThis.Prism.
      ;(globalThis as unknown as { Prism?: PrismModule }).Prism ??= prism
      return prism
    })
    .catch((error: unknown) => {
      prismPromise = null
      throw error
    })
  return prismPromise
}

type Loader = () => Promise<unknown>

const builtin: Loader = () => Promise.resolve()

const after =
  (deps: Loader[], load: Loader): Loader =>
  () =>
    Promise.all(deps.map((dep) => dep())).then(load)

const c: Loader = () => import('prismjs/components/prism-c.min.js')
const java: Loader = () => import('prismjs/components/prism-java.min.js')
const jsx: Loader = () => import('prismjs/components/prism-jsx.min.js')
const typescript: Loader = () => import('prismjs/components/prism-typescript.min.js')

const loaders: Record<string, Loader> = {
  markup: builtin,
  css: builtin,
  clike: builtin,
  javascript: builtin,
  bash: () => import('prismjs/components/prism-bash.min.js'),
  c,
  cpp: after([c], () => import('prismjs/components/prism-cpp.min.js')),
  csharp: () => import('prismjs/components/prism-csharp.min.js'),
  dart: () => import('prismjs/components/prism-dart.min.js'),
  diff: () => import('prismjs/components/prism-diff.min.js'),
  docker: () => import('prismjs/components/prism-docker.min.js'),
  go: () => import('prismjs/components/prism-go.min.js'),
  graphql: () => import('prismjs/components/prism-graphql.min.js'),
  haskell: () => import('prismjs/components/prism-haskell.min.js'),
  ini: () => import('prismjs/components/prism-ini.min.js'),
  java,
  json: () => import('prismjs/components/prism-json.min.js'),
  jsx,
  kotlin: () => import('prismjs/components/prism-kotlin.min.js'),
  latex: () => import('prismjs/components/prism-latex.min.js'),
  lua: () => import('prismjs/components/prism-lua.min.js'),
  makefile: () => import('prismjs/components/prism-makefile.min.js'),
  markdown: () => import('prismjs/components/prism-markdown.min.js'),
  matlab: () => import('prismjs/components/prism-matlab.min.js'),
  mermaid: () => import('prismjs/components/prism-mermaid.min.js'),
  nginx: () => import('prismjs/components/prism-nginx.min.js'),
  objectivec: after([c], () => import('prismjs/components/prism-objectivec.min.js')),
  perl: () => import('prismjs/components/prism-perl.min.js'),
  php: after(
    [() => import('prismjs/components/prism-markup-templating.min.js')],
    () => import('prismjs/components/prism-php.min.js')
  ),
  powershell: () => import('prismjs/components/prism-powershell.min.js'),
  protobuf: () => import('prismjs/components/prism-protobuf.min.js'),
  python: () => import('prismjs/components/prism-python.min.js'),
  r: () => import('prismjs/components/prism-r.min.js'),
  ruby: () => import('prismjs/components/prism-ruby.min.js'),
  rust: () => import('prismjs/components/prism-rust.min.js'),
  scala: after([java], () => import('prismjs/components/prism-scala.min.js')),
  scss: () => import('prismjs/components/prism-scss.min.js'),
  sql: () => import('prismjs/components/prism-sql.min.js'),
  swift: () => import('prismjs/components/prism-swift.min.js'),
  toml: () => import('prismjs/components/prism-toml.min.js'),
  tsx: after([jsx, typescript], () => import('prismjs/components/prism-tsx.min.js')),
  typescript,
  yaml: () => import('prismjs/components/prism-yaml.min.js'),
}

const aliases: Record<string, string> = {
  html: 'markup',
  xml: 'markup',
  vue: 'markup',
  js: 'javascript',
  ts: 'typescript',
  shell: 'bash',
  sh: 'bash',
  zsh: 'bash',
  'c++': 'cpp',
  cc: 'cpp',
  cplusplus: 'cpp',
  cs: 'csharp',
  'c#': 'csharp',
  dockerfile: 'docker',
  golang: 'go',
  hs: 'haskell',
  kt: 'kotlin',
  tex: 'latex',
  mk: 'makefile',
  md: 'markdown',
  objc: 'objectivec',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  yml: 'yaml',
}

const loadedLangs = new Set<string>(['markup', 'css', 'clike', 'javascript'])

export function getHighlightLang(infostring: string): string | null {
  /* v2.20 — only the first token is the language; fence metadata
     (```tsx app.html / ```ts title="x") must not hide the highlighter. */
  const token = infostring.trim().toLowerCase().split(/\s+/)[0] ?? ''
  if (!token) {
    return null
  }
  const lang = Object.hasOwn(aliases, token) ? aliases[token] : token
  return Object.hasOwn(loaders, lang) ? lang : null
}

export function isHighlightLoaded(lang: string): boolean {
  return loadedLangs.has(lang)
}

export function loadHighlight(lang: string): Promise<PrismModule> {
  return loadPrism().then(async (prism) => {
    if (loadedLangs.has(lang)) {
      return prism
    }
    await loaders[lang]()
    loadedLangs.add(lang)
    return prism
  })
}

/** Highlight code with Prism, importing the core grammar only when needed. */
export async function highlightCode(
  code: string,
  lang: string
): Promise<{ __html: string }> {
  const prism = await loadHighlight(lang)
  return {
    __html: prism.highlight(code, prism.languages[lang], lang),
  }
}
