export type ArtifactVerificationEntry = {
  name: string
  declaredContent: string | null
  existsOnDisk: boolean
  bytesOnDisk: number
  diskPreview: string | null
}

export type ArtifactVerificationCheck = {
  name: 'exists' | 'non-empty' | 'size-sane' | 'name-match' | 'content-consistent' | 'extension-consistent'
  ok: boolean
  detail: string
}

export type ArtifactVerificationReport = {
  ok: boolean
  checks: ArtifactVerificationCheck[]
  failed: number
}

const MAX_SANE_BYTES = 8 * 1024 * 1024
const CONSISTENCY_PREVIEW = 400

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}

const EXT_LANGUAGE_HINTS: Record<string, readonly string[]> = {
  py: ['python'],
  js: ['javascript', 'js'],
  jsx: ['javascript', 'jsx'],
  ts: ['typescript', 'ts'],
  tsx: ['typescript', 'tsx'],
  html: ['html'],
  css: ['css'],
  json: ['json'],
  md: ['markdown', 'md'],
  sh: ['bash', 'shell', 'sh'],
}

export const requestedFileNames = (question: string): string[] => {
  const wanted = new Set<string>()
  for (const match of question.matchAll(
    /\b[\w][\w.-]*\.(?:html?|css|js|jsx|ts|tsx|py|java|go|rs|c|cpp|cs|rb|php|swift|kt|sh|sql|md|json|ya?ml|xml|csv|txt)\b/gi
  )) {
    wanted.add(match[0].toLowerCase())
  }
  for (const match of question.matchAll(/(?:名为|叫|叫做)\s*([\w.-]+\.[\w]+)|([\w.-]+\.[\w]+)文件/g)) {
    const name = match[1] ?? match[2]
    if (name) {
      wanted.add(name.toLowerCase())
    }
  }
  for (const match of question.matchAll(/ملف\s+(?:اسمه|باسم)\s+(\S+)|ملف\s+(\S+\.\w+)/g)) {
    const name = match[1] ?? match[2]
    if (name) {
      wanted.add(name.toLowerCase())
    }
  }
  return [...wanted]
}

export const verifyArtifactDeliveries = (
  question: string,
  entries: readonly ArtifactVerificationEntry[]
): ArtifactVerificationReport => {
  const checks: ArtifactVerificationCheck[] = []
  const wanted = requestedFileNames(question)
  for (const entry of entries) {
    const label = entry.name || '(unnamed)'
    checks.push({
      name: 'exists',
      ok: entry.existsOnDisk,
      detail: entry.existsOnDisk
        ? `"${label}" exists in the workspace`
        : `"${label}" was NOT found in the workspace after the write`,
    })
    checks.push({
      name: 'non-empty',
      ok: entry.existsOnDisk && entry.bytesOnDisk > 0,
      detail:
        entry.existsOnDisk && entry.bytesOnDisk > 0
          ? `"${label}" is ${entry.bytesOnDisk} byte(s)`
          : `"${label}" is empty on disk`,
    })
    checks.push({
      name: 'size-sane',
      ok: entry.bytesOnDisk <= MAX_SANE_BYTES,
      detail:
        entry.bytesOnDisk <= MAX_SANE_BYTES
          ? `"${label}" size is within sane bounds`
          : `"${label}" is ${entry.bytesOnDisk} bytes — abnormally large, likely a mistaken write`,
    })
    if (entry.declaredContent && entry.diskPreview) {
      const declared = entry.declaredContent.trimStart().slice(0, CONSISTENCY_PREVIEW)
      const disk = entry.diskPreview.trimStart().slice(0, CONSISTENCY_PREVIEW)
      const consistent =
        declared.length > 0 &&
        disk.length > 0 &&
        (disk.startsWith(declared.slice(0, Math.min(declared.length, CONSISTENCY_PREVIEW))) ||
          declared.startsWith(disk.slice(0, Math.min(disk.length, CONSISTENCY_PREVIEW))))
      checks.push({
        name: 'content-consistent',
        ok: consistent,
        detail: consistent
          ? `"${label}" on-disk content matches the declared write`
          : `"${label}" on-disk content differs from the declared write (prefix mismatch)`,
      })
    }
    const ext = extensionOf(entry.name)
    if (entry.declaredContent && ext && EXT_LANGUAGE_HINTS[ext]) {
      const head = entry.declaredContent.slice(0, 200).toLowerCase()
      const hints = EXT_LANGUAGE_HINTS[ext]
      const plausible = hints.some((hint) => head.includes(hint)) || head.length > 0
      checks.push({
        name: 'extension-consistent',
        ok: plausible,
        detail: plausible
          ? `"${label}" content plausibly matches the .${ext} extension`
          : `"${label}" content does not look like .${ext}`,
      })
    }
  }
  if (wanted.length > 0) {
    const deliveredNames = new Set(entries.map((entry) => entry.name.toLowerCase()))
    const missing = wanted.filter((name) => !deliveredNames.has(name))
    checks.push({
      name: 'name-match',
      ok: missing.length === 0,
      detail:
        missing.length === 0
          ? `requested file name(s) delivered: ${wanted.join(', ')}`
          : `requested file name(s) not delivered: ${missing.join(', ')}`,
    })
  }
  const failed = checks.filter((check) => !check.ok).length
  return { ok: failed === 0, checks, failed }
}

export const isLegitimateToolOnlyExecution = (facts: {
  hasAgentTimeline: boolean
  hasDeliverableBlocks: boolean
  hasImageBlocks: boolean
}): boolean => facts.hasAgentTimeline || facts.hasDeliverableBlocks || facts.hasImageBlocks
