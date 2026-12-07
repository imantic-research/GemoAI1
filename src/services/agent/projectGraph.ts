/**
 * Project Graph（v1.19.0 · P0 — Project Intelligence Layer）:
 * طبقة فهم المشروع على مستوى مساحة العمل — لا فهرسة ملفات فحسب، بل فهم العلاقات:
 *
 * 1. كشف جذور المشاريع (manifests) والمشاريع المتداخلة؛
 * 2. تحديد الأطر/اللغات/مديري الحزم/نقاط الدخول/أنظمة البناء؛
 * 3. تحليل imports/exports/references وحلّها إلى مسارات حقيقية داخل مساحة العمل؛
 * 4. بناء رسم اعتماديات (dependencies + reverse dependents)؛
 * 5. تتبع الاعتماديات المباشرة وغير المباشرة؛
 * 6. كشف المكونات/الحالة المشتركة (مستوردة من ≥2 وحدة)؛
 * 7. فهم علاقات frontend/backend/API/DB/config (تصنيف الوحدات لدى التجميع)؛
 * 8. ربط الاختبارات بالوحدات التي تلمسها؛
 * 9. تتبع تغيّر الملفات وإبطال بيانات الرسم/السياق التالفة (mtime+bytes cache key)؛
 * 10. تدريجية: الملف غير المتغيّر لا يُعاد تحليله أبدًا، والمستودع الكبير يفهرس
 *     على شكل دفعات دون تحميل كل شيء في سياق النموذج (الفهرس عناصر/حواف فقط).
 *
 * نقاء تام: دوال نقية فوق {path, content}[] — قابل للاختبار في Node بلا OPFS؛
 * المحوّل الحي (projectGraphService) يسحب من workspaceFsTools ويغذي هذه الطبقة.
 */

export type ProjectFile = {
  path: string
  content: string
  bytes?: number
  modifiedAt?: number
}

export type PackageManagerKind =
  | 'npm' | 'pnpm' | 'yarn' | 'bun' | 'pip' | 'poetry' | 'go' | 'cargo' | 'maven' | 'gradle' | 'unknown'

export type ProjectRoot = {
  /** جذر المشروع داخل مساحة العمل ('' = جذر مساحة العمل نفسه) */
  path: string
  manifest: string
  packageManager: PackageManagerKind
  languages: string[]
  frameworks: string[]
  entryPoints: string[]
  buildSystem: string[]
  /** جذر أم (أعمق جذر يحتوي هذا الجذر) */
  parentRoot: string | null
  nested: string[]
}

export type ModuleLanguage =
  | 'ts' | 'tsx' | 'js' | 'jsx' | 'mjs' | 'cjs' | 'vue' | 'svelte'
  | 'py' | 'go' | 'rs' | 'java' | 'kt' | 'rb' | 'php'
  | 'css' | 'scss' | 'html' | 'json' | 'yaml' | 'toml' | 'md' | 'sql' | 'other'

export type ModuleNode = {
  path: string
  language: ModuleLanguage
  /** المحددات الخام كما وردت في الكود */
  importSpecifiers: string[]
  /** المسارات المحلولة داخل مساحة العمل (الاعتماديات الداخلية) */
  resolvedImports: string[]
  /** أسماء الرموز المصدّرة (العقود) */
  exports: string[]
  isTest: boolean
  /** للملفات الاختبارية: الوحدات المصدرية التي تلمسها */
  testTargets: string[]
  /** جذر المشروع المالك */
  root: string
  /** مفتاح الكاش: bytes + modifiedAt (الإبطال عند التغيّر) */
  cacheKey: string
  /** تصنيف الطبقة: frontend / backend / api / config / database / test / docs */
  layer: ModuleLayer
  bytes: number
  modifiedAt: number
}

export type ModuleLayer =
  | 'frontend' | 'backend' | 'api' | 'config' | 'database' | 'test' | 'docs' | 'style' | 'unknown'

export type ProjectGraph = {
  roots: ProjectRoot[]
  nodes: Map<string, ModuleNode>
  /** path → مسارات تعتمد عليها (imports محلولة) */
  edges: Map<string, string[]>
  /** path → مسارات تعتمد عليه (reverse) */
  reverse: Map<string, string[]>
  /** وحدات مستوردة من ≥2 وحدة مختلفة (مكونات/حالة مشتركة) */
  sharedModules: string[]
  /** محددات خارجية (node_modules / pip) — أسماء فقط، لا محتوى */
  externalDependencies: string[]
  builtAt: number
  /** عدد الملفات التي أعيد تحليلها في آخر بناء (تدريجية) */
  reparsed: number
  cacheHits: number
}

// ---------- 1) كشف جذور المشاريع ----------

const MANIFESTS: { file: string; pm: PackageManagerKind }[] = [
  { file: 'package.json', pm: 'npm' },
  { file: 'pyproject.toml', pm: 'poetry' },
  { file: 'requirements.txt', pm: 'pip' },
  { file: 'setup.py', pm: 'pip' },
  { file: 'go.mod', pm: 'go' },
  { file: 'Cargo.toml', pm: 'cargo' },
  { file: 'pom.xml', pm: 'maven' },
  { file: 'build.gradle', pm: 'gradle' },
  { file: 'build.gradle.kts', pm: 'gradle' },
  { file: 'Gemfile', pm: 'unknown' },
  { file: 'composer.json', pm: 'unknown' },
]

/** كشف ملفات lock لأجل مدير الحزم الدقيق (متعدد مديري الحزم في مستودع واحد) */
const detectPackageManager = (
  manifestFile: string,
  manifestDir: string,
  filePaths: ReadonlySet<string>,
  manifestJson?: Record<string, unknown>,
): PackageManagerKind => {
  const has = (name: string) => filePaths.has(joinPath(manifestDir, name))
  if (manifestFile === 'package.json') {
    if (has('pnpm-lock.yaml')) return 'pnpm'
    if (has('yarn.lock')) return 'yarn'
    if (has('bun.lockb') || has('bun.lock')) return 'bun'
    if (has('package-lock.json')) return 'npm'
    const pm = typeof manifestJson?.packageManager === 'string'
      ? (manifestJson.packageManager.split('@')[0] as PackageManagerKind)
      : null
    return pm ?? 'npm'
  }
  if (manifestFile === 'pyproject.toml') {
    if (has('poetry.lock')) return 'poetry'
    if (has('uv.lock')) return 'pip'
    return 'poetry'
  }
  return MANIFESTS.find((m) => m.file === manifestFile)?.pm ?? 'unknown'
}

const FRAMEWORK_HINTS: Record<string, string[]> = {
  react: ['react'],
  'react-native': ['react-native'],
  vue: ['vue'],
  svelte: ['svelte'],
  next: ['next'],
  nuxt: ['nuxt'],
  astro: ['astro'],
  vite: ['vite'],
  rspack: ['@rspack/core', '@rspack/cli'],
  webpack: ['webpack'],
  tailwind: ['tailwindcss'],
  express: ['express'],
  fastify: ['fastify'],
  nestjs: ['@nestjs/core'],
  koa: ['koa'],
  fastapi: ['fastapi'],
  flask: ['flask'],
  django: ['django'],
  pytest: ['pytest'],
  jest: ['jest'],
  vitest: ['vitest'],
  playwright: ['@playwright/test', 'playwright'],
  sqlalchemy: ['sqlalchemy'],
  prisma: ['prisma', '@prisma/client'],
  typeorm: ['typeorm'],
}

const parsePackageJsonManifest = (content: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(content) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* manifest تالف — نكمل بأمان */
  }
  return null
}

const collectDependencyNames = (manifest: Record<string, unknown> | null): string[] => {
  if (!manifest) return []
  const names: string[] = []
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const deps = manifest[key]
    if (typeof deps === 'object' && deps !== null && !Array.isArray(deps)) {
      names.push(...Object.keys(deps as Record<string, unknown>))
    }
  }
  return names
}

/** كشف الجذور: كل manifest يعرّف جذرًا؛ الأعمق يربط بجذر أب ويُدرج تحت nested */
export const detectProjectRoots = (files: readonly { path: string; content: string }[]): ProjectRoot[] => {
  const manifestHits: { dir: string; file: string; content: string }[] = []
  for (const file of files) {
    const base = basename(file.path)
    const hit = MANIFESTS.find((m) => m.file === base)
    if (hit) {
      manifestHits.push({ dir: dirname(file.path), file: base, content: file.content })
    }
  }
  // جذر مساحة العمل نفسه يُحسب دائمًا (ملفات بلا manifest تبقى له)
  const dirs = new Set<string>([''])
  for (const hit of manifestHits) {
    dirs.add(hit.dir)
  }
  const filePaths = new Set(files.map((f) => f.path))
  const roots: ProjectRoot[] = []
  for (const dir of [...dirs].sort((a, b) => depth(a) - depth(b))) {
    const manifestHit =
      dir === ''
        ? manifestHits.find((h) => h.dir === '')
        : manifestHits.find((h) => h.dir === dir)
    const manifestFile = manifestHit?.file ?? '(workspace)'
    const manifestJson = manifestHit && manifestHit.file === 'package.json'
      ? parsePackageJsonManifest(manifestHit.content)
      : null
    const depNames = collectDependencyNames(manifestJson)
    const packageManager = manifestHit
      ? detectPackageManager(manifestHit.file, dir, filePaths, manifestJson ?? undefined)
      : 'unknown'
    // اللغات: من امتدادات الملفات تحت هذا الجذر (لا من الجذر الأب)
    const inRoot = files.filter((f) => isUnderRoot(f.path, dir, dirs))
    const languages = [...new Set(inRoot.map((f) => detectLanguage(f.path)))].filter(
      (l) => l !== 'other' && l !== 'json' && l !== 'md',
    )
    const frameworks = Object.entries(FRAMEWORK_HINTS)
      .filter(([, pkgs]) => pkgs.some((p) => depNames.includes(p)))
      .map(([fw]) => fw)
    // مديرو حزم متعددون في نفس الجذر (mixed) — يُذكر بأمانة
    const entryPoints: string[] = []
    if (manifestJson) {
      if (typeof manifestJson.main === 'string') entryPoints.push(joinPath(dir, manifestJson.main))
      if (typeof manifestJson.module === 'string') entryPoints.push(joinPath(dir, manifestJson.module))
      const scripts = manifestJson.scripts
      if (typeof scripts === 'object' && scripts !== null) {
        for (const scriptName of ['start', 'dev', 'build', 'test']) {
          const script = (scripts as Record<string, unknown>)[scriptName]
          if (typeof script === 'string') {
            entryPoints.push(`${joinPath(dir, manifestHit?.file ?? '')}#${scriptName}`)
          }
        }
      }
    }
    if (manifestFile === 'go.mod' || manifestFile === 'Cargo.toml' || manifestFile === 'pom.xml') {
      entryPoints.push(joinPath(dir, 'main.go'), joinPath(dir, 'src/main.rs'), joinPath(dir, 'src/main/java'))
    }
    for (const candidate of ['index.html', 'src/main.tsx', 'src/main.ts', 'src/index.ts', 'src/App.tsx', 'app.py', 'main.py', 'src/app.py']) {
      const full = joinPath(dir, candidate)
      if (filePaths.has(full)) {
        entryPoints.push(full)
      }
    }
    const buildSystem = frameworks.filter((f) =>
      ['vite', 'rspack', 'webpack', 'next', 'nuxt', 'astro'].includes(f),
    )
    roots.push({
      path: dir,
      manifest: manifestFile,
      packageManager,
      languages,
      frameworks,
      entryPoints: [...new Set(entryPoints)].slice(0, 12),
      buildSystem,
      parentRoot: null,
      nested: [],
    })
  }
  // ربط الأب/الابن (المتراكم من الأضيق للأوسع — كل جذر يتبع أعمق جذر يحويه)
  for (const root of roots) {
    const parent = roots
      .filter((other) => other !== root && other.path !== root.path && isUnder(root.path, other.path))
      .sort((a, b) => depth(b.path) - depth(a.path))[0]
    root.parentRoot = parent ? parent.path : null
    if (parent) {
      parent.nested.push(root.path)
    }
  }
  return roots
}

// ---------- 2) اللغة/الاختبار/الطبقة ----------

const EXT_LANGUAGE: Record<string, ModuleLanguage> = {
  '.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.jsx': 'jsx', '.mjs': 'mjs', '.cjs': 'cjs',
  '.vue': 'vue', '.svelte': 'svelte',
  '.py': 'py', '.go': 'go', '.rs': 'rs', '.java': 'java', '.kt': 'kt', '.rb': 'rb', '.php': 'php',
  '.css': 'css', '.scss': 'scss', '.html': 'html', '.htm': 'html',
  '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.md': 'md', '.sql': 'sql',
}

export const detectLanguage = (path: string): ModuleLanguage =>
  EXT_LANGUAGE[extOf(path)] ?? 'other'

const TEST_PATTERNS = [
  /(^|\/)(tests?|__tests__|spec)(\/|$)/i,
  /\.(test|spec)\.[a-z]+$/i,
  /(^|\/)conftest\.py$/i,
  /(^|\/)test_[a-z0-9_]+\.py$/i,
  /(^|\/)[a-z0-9_]+_test\.(go|py|rs)$/i,
]

export const isTestPath = (path: string): boolean => TEST_PATTERNS.some((re) => re.test(path))

const classifyLayer = (path: string, language: ModuleLanguage, root: string): ModuleLayer => {
  if (isTestPath(path)) return 'test'
  const rel = root === '' ? path : path.slice(root.length + 1)
  if (/^(docs?|CHANGELOG|README|LICENSE)/i.test(rel) || language === 'md') return 'docs'
  if (language === 'css' || language === 'scss') return 'style'
  if (/(^|\/)(migrations?|schemas?|models?|entities?)(\/|$)/i.test(rel) || language === 'sql') return 'database'
  if (/(^|\/)(api|routes?|controllers?|endpoints?|graphql|resolvers?)(\/|$)/i.test(rel)) return 'api'
  if (/(^|\/)(backend|server|workers?|services?|repositories?|jobs?)(\/|$)/i.test(rel)) return 'backend'
  if (/(^|\/)(frontend|web|client|ui|components?|pages?|views?|screens?|app|src)(\/|$)/i.test(rel)
    || language === 'tsx' || language === 'jsx' || language === 'vue' || language === 'svelte') return 'frontend'
  if (/(^|\/)(config|settings|env|manifest|docker|compose|makefile)/i.test(basename(path)) || language === 'yaml' || language === 'toml') return 'config'
  return 'unknown'
}

// ---------- 3) تحليل الواردات (لكل لغة) ----------

/** استخراج المحددات الخام — regex لكل عائلة لغات (سريع، بلا محاكاة كاملة للنحو) */
export const extractImportSpecifiers = (language: ModuleLanguage, content: string): string[] => {
  const specs: string[] = []
  const push = (s: string | undefined) => {
    if (s && s.length > 1 && specs.length < 200) specs.push(s)
  }
  if (language === 'ts' || language === 'tsx' || language === 'js' || language === 'jsx' || language === 'mjs' || language === 'cjs' || language === 'vue' || language === 'svelte') {
    for (const m of content.matchAll(/(?:import|export)\s+(?:type\s+)?[\s\S]{0,300}?from\s+['"]([^'"]+)['"]/g)) push(m[1])
    for (const m of content.matchAll(/(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) push(m[1])
    for (const m of content.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) push(m[1])
    for (const m of content.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) push(m[1])
  }
  if (language === 'py') {
    for (const m of content.matchAll(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\b/gm)) push(m[1].replace(/\./g, '/'))
    for (const m of content.matchAll(/^\s*import\s+([A-Za-z0-9_.,\s]+)$/gm)) {
      for (const name of m[1].split(',')) {
        const clean = name.trim().split(/\s+as\s+/)[0]?.replace(/\./g, '/')
        push(clean && /^[A-Za-z0-9_/]+$/.test(clean) ? clean : undefined)
      }
    }
  }
  if (language === 'go') {
    for (const m of content.matchAll(/^\s*import\s+(?:"([^"]+)"|\(([\s\S]*?)\))/gm)) {
      if (m[1]) push(m[1])
      if (m[2]) {
        for (const line of m[2].split('\n')) {
          const q = line.trim().match(/"([^"]+)"/)
          push(q?.[1])
        }
      }
    }
  }
  if (language === 'rs') {
    for (const m of content.matchAll(/\buse\s+(crate::|super::|self::)?([A-Za-z0-9_:]+)/g)) push(m[0].replace(/^use\s+/, ''))
    for (const m of content.matchAll(/^\s*mod\s+([A-Za-z0-9_]+)\s*;/gm)) push(`mod:${m[1]}`)
  }
  if (language === 'java' || language === 'kt') {
    for (const m of content.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)\s*;/gm)) push(m[1])
  }
  if (language === 'css' || language === 'scss') {
    for (const m of content.matchAll(/@import\s+(?:url\()?['"]?([^'")]+)['"]?\)?/g)) push(m[1])
  }
  if (language === 'html') {
    for (const m of content.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) push(m[1])
    for (const m of content.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) push(m[1])
  }
  return [...new Set(specs)]
}

/** استخراج أسماء الصادرات (العقود) — لمطابقة أثر التغيير لاحقًا (P2) */
export const extractExports = (language: ModuleLanguage, content: string): string[] => {
  const names: string[] = []
  const push = (n: string | undefined) => {
    if (n && /^[A-Za-z_$][\w$]*$/.test(n) && names.length < 120) names.push(n)
  }
  if (language === 'ts' || language === 'tsx' || language === 'js' || language === 'jsx' || language === 'mjs' || language === 'cjs') {
    for (const m of content.matchAll(/export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/g)) push(m[1])
    for (const m of content.matchAll(/export\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(',')) {
        push(part.trim().split(/\s+as\s+/).pop())
      }
    }
    if (/export\s+default/.test(content)) push('default')
    for (const m of content.matchAll(/module\.exports\s*=\s*\{([^}]*)\}/g)) {
      for (const part of m[1].split(',')) push(part.trim().split(':')[0]?.trim())
    }
  }
  if (language === 'py') {
    for (const m of content.matchAll(/^(?:def|class)\s+([A-Za-z_][\w]*)/gm)) push(m[1])
  }
  if (language === 'go') {
    for (const m of content.matchAll(/^func\s+([A-Z][\w]*)/gm)) push(m[1])
    for (const m of content.matchAll(/^type\s+([A-Z][\w]*)/gm)) push(m[1])
  }
  if (language === 'rs') {
    for (const m of content.matchAll(/^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait|mod|const|static|type)\s+([A-Za-z_][\w]*)/gm)) push(m[1])
  }
  return [...new Set(names)]
}

// ---------- 4) حلّ المحددات إلى مسارات ----------

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.json', '.css', '.scss', '.py', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.vue', '/__init__.py']

/** حلّ محدد واحد إلى مسار داخل مساحة العمل؛ يعيد null إن كان خارجيًا */
export const resolveSpecifier = (
  fromPath: string,
  spec: string,
  filePaths: ReadonlySet<string>,
  rootPath: string,
  aliasPrefixes: readonly { alias: string; target: string }[] = [],
): string | null => {
  if (spec.startsWith('mod:')) {
    // Rust mod — يُحلّ كملف/مجلد بجانب الملف الحالي
    const name = spec.slice(4)
    for (const candidate of [`${name}.rs`, `${name}/mod.rs`, `${name}/lib.rs`]) {
      const full = joinPath(dirname(fromPath), candidate)
      if (filePaths.has(full)) return full
    }
    return null
  }
  // أسماء مستعارة (tsconfig paths — مسار شائع: @/* → src/*)
  for (const { alias, target } of aliasPrefixes) {
    if (spec === alias || spec.startsWith(`${alias}/`)) {
      const rest = spec === alias ? '' : spec.slice(alias.length + 1)
      const base = joinPath(rootPath, joinPath(target, rest))
      const hit = tryExtensions(base, filePaths)
      if (hit) return hit
    }
  }
  if (spec.startsWith('.') || spec.startsWith('/')) {
    const base = normalize(joinPath(dirname(fromPath), spec))
    return tryExtensions(base, filePaths)
  }
  if (spec.startsWith('crate::') || spec.startsWith('super::') || spec.startsWith('self::')) {
    // Rust داخلي — غير قابل للحل كملف مباشرة هنا (حل mod فقط)
    return null
  }
  // Go: مسار الموديول الداخلي (module path في go.mod) — نجرّب تحت الجذر
  return null
}

const tryExtensions = (base: string, filePaths: ReadonlySet<string>): string | null => {
  if (filePaths.has(base)) return base
  for (const ext of RESOLVE_EXTENSIONS) {
    const candidate = `${base}${ext}`
    if (filePaths.has(candidate)) return candidate
  }
  return null
}

const extractExternalNames = (language: ModuleLanguage, spec: string): string | null => {
  if (spec.startsWith('.') || spec.startsWith('/')) return null
  if (language === 'py') return spec.split('/')[0] ?? null
  if (language === 'go') return spec
  if (language === 'java' || language === 'kt') return spec.split('.')[0] ?? null
  if (spec.startsWith('@')) return spec.split('/', 2).join('/')
  return spec.split('/')[0] ?? null
}

// ---------- 5) بناء الرسم (تدريجي مع كاش وإبطال) ----------

const nodeCacheKey = (file: { bytes?: number; modifiedAt?: number; content?: string }): string =>
  `${file.bytes ?? file.content?.length ?? 0}:${file.modifiedAt ?? 0}`

const dirname = (path: string): string => {
  const i = path.lastIndexOf('/')
  return i <= 0 ? '' : path.slice(0, i)
}

const basename = (path: string): string => path.split('/').pop() ?? path

const extOf = (path: string): string => {
  const base = basename(path)
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i) : ''
}

const joinPath = (dir: string, rest: string): string => {
  if (dir === '') return normalize(rest)
  return normalize(`${dir}/${rest}`)
}

const normalize = (p: string): string => {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

const depth = (p: string): number => (p === '' ? 0 : p.split('/').length)

const isUnder = (path: string, root: string): boolean =>
  root === '' ? true : path === root || path.startsWith(`${root}/`)

const isUnderRoot = (path: string, root: string, allRoots: ReadonlySet<string>): boolean => {
  // الملف يتبع أعمق جذر يحويه
  let owner = ''
  for (const r of allRoots) {
    if (isUnder(path, r) && depth(r) > depth(owner)) {
      owner = r
    }
  }
  return owner === root
}

const aliasPrefixesFor = (root: string, filePaths: ReadonlySet<string>): { alias: string; target: string }[] => {
  const prefixes: { alias: string; target: string }[] = []
  // الاصطلاح الشائع: '@/' → src/ — نتحقق من وجود src فعليًا قبل اقتراحه (لا تخمين)
  if (filePaths.has(joinPath(root, 'src'))) {
    prefixes.push({ alias: '@', target: 'src' })
  }
  if (filePaths.has(joinPath(joinPath(root, 'src'), 'app'))) {
    prefixes.push({ alias: '~', target: 'src/app' })
  }
  return prefixes
}

/** بناء/تحديث الرسم — تدريجي: previous موجود → الملفات غير المتغيّرة من الكاش */
export const buildProjectGraph = (
  files: readonly ProjectFile[],
  previous?: ProjectGraph,
): ProjectGraph => {
  const filePaths = new Set(files.map((f) => f.path))
  const roots = detectProjectRoots(files)
  const rootPaths = new Set(roots.map((r) => r.path))
  const aliasPrefixes = new Map(roots.map((r) => [r.path, aliasPrefixesFor(r.path, filePaths)]))
  const nodes = new Map<string, ModuleNode>()
  const external = new Set<string>()
  let reparsed = 0
  let cacheHits = 0

  for (const file of files) {
    const language = detectLanguage(file.path)
    const cacheKey = nodeCacheKey(file)
    const cached = previous?.nodes.get(file.path)
    if (
      cached &&
      cached.cacheKey === cacheKey &&
      cached.language === language &&
      // إبطال تالف: تغيّر أي ملف لا يُبطل الملفات الأخرى (العزلة)، لكن حذف ملف
      // كان المحلول محلولًا إليه يُبطل resolvedImports — نعيد الحساب دائمًا للحل فقط
      true
    ) {
      cacheHits += 1
      nodes.set(file.path, { ...cached, root: owningRoot(file.path, rootPaths) })
      for (const spec of cached.importSpecifiers) {
        const ext = extractExternalNames(cached.language, spec)
        if (ext) external.add(ext)
      }
      continue
    }
    reparsed += 1
    const root = owningRoot(file.path, rootPaths)
    const importSpecifiers = extractImportSpecifiers(language, file.content)
    const exports = extractExports(language, file.content)
    nodes.set(file.path, {
      path: file.path,
      language,
      importSpecifiers,
      resolvedImports: [],
      exports,
      isTest: isTestPath(file.path),
      testTargets: [],
      root,
      cacheKey,
      layer: classifyLayer(file.path, language, root),
      bytes: file.bytes ?? file.content.length,
      modifiedAt: file.modifiedAt ?? 0,
    })
    for (const spec of importSpecifiers) {
      const ext = extractExternalNames(language, spec)
      if (ext) external.add(ext)
    }
  }

  // حلّ الواردات (دائمًا — رخيص، ويلتقط حذف/إضافة الملفات المجاورة)
  const edges = new Map<string, string[]>()
  for (const node of nodes.values()) {
    const resolved: string[] = []
    const seen = new Set<string>()
    for (const spec of node.importSpecifiers) {
      const hit = resolveSpecifier(node.path, spec, filePaths, node.root, aliasPrefixes.get(node.root))
      if (hit && hit !== node.path && !seen.has(hit)) {
        resolved.push(hit)
        seen.add(hit)
      }
    }
    node.resolvedImports = resolved
    edges.set(node.path, resolved)
  }

  // الرسم العكسي + أهداف الاختبارات
  const reverse = new Map<string, string[]>()
  for (const [path, deps] of edges) {
    for (const dep of deps) {
      const list = reverse.get(dep) ?? []
      if (!list.includes(path)) list.push(path)
      reverse.set(dep, list)
    }
  }
  for (const node of nodes.values()) {
    if (node.isTest) {
      // أهداف الاختبار: وحدات مصدرية يلمسها (واردات محلولة) + وحدات يطابق اسمها اسم الاختبار
      node.testTargets = node.resolvedImports.filter((d) => !isTestPath(d))
      const twin = twinSourcePath(node.path, nodes)
      if (twin && !node.testTargets.includes(twin)) {
        node.testTargets.push(twin)
      }
    }
  }

  // المكونات/الحالة المشتركة: مستوردة من ≥2 وحدة مختلفة
  const sharedModules: string[] = []
  for (const [path, dependents] of reverse) {
    // المورد المشترك = مستوردون إنتاجيون (ملفات الاختبارات لا تجعل الوحدة «مشتركة»)
    const importers = dependents.filter((d) => d !== path && !isTestPath(d))
    if (importers.length >= 2) {
      const node = nodes.get(path)
      if (node && (node.layer === 'frontend' || node.layer === 'backend' || node.layer === 'api')) {
        sharedModules.push(path)
      }
    }
  }
  sharedModules.sort((a, b) => (reverse.get(b)?.length ?? 0) - (reverse.get(a)?.length ?? 0))

  return {
    roots,
    nodes,
    edges,
    reverse,
    sharedModules: sharedModules.slice(0, 400),
    externalDependencies: [...external].sort().slice(0, 400),
    builtAt: Date.now(),
    reparsed,
    cacheHits,
  }
}

const owningRoot = (path: string, roots: ReadonlySet<string>): string => {
  let owner = ''
  for (const r of roots) {
    if (isUnder(path, r) && depth(r) >= depth(owner) && r !== '') owner = r
  }
  // الجذر '' يملك ما ليس تحت جذر أعمق — يُعاد ضمنيًا بالقيمة الافتراضية
  if (owner === '' && roots.has('')) {
    return ''
  }
  return owner
}

const twinSourcePath = (testPath: string, nodes: Map<string, ModuleNode>): string | null => {
  const base = basename(testPath)
  const sourceName = base
    .replace(/\.(test|spec)\./i, '.')
    .replace(/^test_/, '')
    .replace(/_test\./, '.')
  if (sourceName === base) return null
  const dir = dirname(testPath)
  for (const candidate of [joinPath(dir, sourceName), joinPath(dirname(dir), sourceName), joinPath(joinPath(dir, 'src'), sourceName)]) {
    const node = nodes.get(candidate)
    if (node && !node.isTest) return candidate
  }
  return null
}

// ---------- 6) الاستعلامات ----------

export type ClosureResult = {
  direct: string[]
  indirect: string[]
  all: string[]
}

/** المتأثرون (من يعتمدون على المسار — مباشرة وغير مباشرة) — P2 */
export const dependentsClosure = (graph: ProjectGraph, paths: readonly string[]): ClosureResult => {
  const direct: string[] = []
  const indirect: string[] = []
  const visited = new Set<string>(paths)
  // BFS بالمستوى: المستوى 1 = متأثرون مباشرة، المستوى ≥2 = غير مباشرة
  let frontier = paths.map((p) => ({ path: p, level: 0 }))
  while (frontier.length > 0) {
    const next: { path: string; level: number }[] = []
    for (const { path, level } of frontier) {
      for (const dep of graph.reverse.get(path) ?? []) {
        if (visited.has(dep)) continue
        visited.add(dep)
        if (level === 0) direct.push(dep)
        else indirect.push(dep)
        next.push({ path: dep, level: level + 1 })
      }
    }
    frontier = next
    if (visited.size > 2000) break // حد أمان للمستودعات الضخمة
  }
  return { direct, indirect, all: [...direct, ...indirect] }
}

/** الاعتماديات (ما يعتمد عليه المسار) — P1 */
export const dependenciesClosure = (graph: ProjectGraph, paths: readonly string[], maxDepth = 3): ClosureResult => {
  const direct: string[] = []
  const indirect: string[] = []
  const visited = new Set<string>(paths)
  let frontier: { path: string; depth: number }[] = paths.map((p) => ({ path: p, depth: 0 }))
  while (frontier.length > 0) {
    const next: { path: string; depth: number }[] = []
    for (const { path, depth } of frontier) {
      if (depth >= maxDepth) continue
      for (const dep of graph.edges.get(path) ?? []) {
        if (visited.has(dep)) continue
        visited.add(dep)
        if (depth === 0) direct.push(dep)
        else indirect.push(dep)
        next.push({ path: dep, depth: depth + 1 })
      }
    }
    frontier = next
    if (visited.size > 2000) break
  }
  return { direct, indirect: indirect.filter((d) => !direct.includes(d)), all: [...direct, ...indirect] }
}

/** الاختبارات المرتبطة بوحدات معدّلة (تلامسها مباشرة أو عبر مورد مشترك) — P2 */
export const relatedTests = (graph: ProjectGraph, paths: readonly string[]): string[] => {
  const targets = new Set<string>(paths)
  const tests = new Set<string>()
  for (const node of graph.nodes.values()) {
    if (!node.isTest) continue
    if (node.testTargets.some((t) => targets.has(t))) {
      tests.add(node.path)
    } else if (node.resolvedImports.some((t) => targets.has(t))) {
      tests.add(node.path)
    }
  }
  return [...tests].sort()
}

/** ملخص مضغوط يُحقن للنموذج (P0/P1) — بلا محتوى ملفات */
export const describeProject = (graph: ProjectGraph): string => {
  const lines: string[] = ['PROJECT INTELLIGENCE (workspace dependency graph — facts only)']
  for (const root of graph.roots) {
    const rel = root.path === '' ? '(workspace root)' : root.path
    lines.push(
      `- Root "${rel}": manifest=${root.manifest}, pm=${root.packageManager}, ` +
      `langs=${root.languages.join('/') || 'unknown'}, frameworks=${root.frameworks.join('/') || 'none'}` +
      (root.nested.length > 0 ? `, nested=[${root.nested.join(', ')}]` : ''),
    )
  }
  const byLayer = new Map<string, number>()
  for (const node of graph.nodes.values()) {
    byLayer.set(node.layer, (byLayer.get(node.layer) ?? 0) + 1)
  }
  lines.push(`- Modules: ${graph.nodes.size} (${[...byLayer.entries()].map(([l, n]) => `${l}:${n}`).join(' ')})`)
  lines.push(`- Import edges: ${[...graph.edges.values()].reduce((s, e) => s + e.length, 0)}, shared modules (≥2 importers): ${graph.sharedModules.length}`)
  if (graph.sharedModules.length > 0) {
    lines.push(`- Top shared: ${graph.sharedModules.slice(0, 12).join(', ')}`)
  }
  lines.push('Use graph facts to reason about multi-file changes; verify against actual files before edits.')
  return lines.join('\n')
}
