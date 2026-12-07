export type PathVerification = {
  ok: boolean
  missing: string[]
  checked: number
}

const pathExists = (candidate: string, known: ReadonlySet<string>): boolean => {
  const clean = candidate.replace(/^\.\//, '').replace(/^\/+/, '').replace(/[.,;:)\]]+$/, '').trim()
  if (known.has(clean)) {
    return true
  }
  const base = clean.split('/').slice(-2).join('/')
  if (known.has(base)) {
    return true
  }
  for (const path of known) {
    if (path.endsWith(`/${clean}`) || clean.endsWith(`/${path}`)) {
      return true
    }
  }
  return false
}

export const verifyClaimedPaths = (
  text: string,
  knownPaths: string[],
  delivered: string[]
): PathVerification => {
  const claimVerb = /\b(?:created|wrote|updated|modified|edited|deleted|removed|fixed|delivered|saved|rewrote)\b/i
  const claimVerbAr = /(?:أنشأت|انشأت|كتبت|عدّلت|حدّثت|حذفت|أزلت|أصلحت|سلّمت)/
  const pathToken = /(?:\.?\/)?[\w][\w\-.]*\/(?:[\w\-.]+\/)*[\w\-.]+\.(?:tsx?|jsonc?|jsx?|mjs|cjs|py|html?|css|scss|less|md|svg|txt|vue|svelte|go|rs|java|kt|php|rb|toml|ya?ml|sql|sh|env)/g
  const known = new Set(knownPaths)
  const deliveredSet = new Set(delivered)
  const claimed = new Set<string>()
  for (const sentence of text.split(/(?<=[.!?؟\n])/)) {
    if (!claimVerb.test(sentence) && !claimVerbAr.test(sentence)) {
      continue
    }
    for (const match of sentence.matchAll(pathToken)) {
      claimed.add(match[0].trim())
    }
  }
  const missing: string[] = []
  for (const path of claimed) {
    if (!deliveredSet.has(path) && !deliveredSet.has(path.split('/').slice(-1)[0]) && !pathExists(path, known)) {
      missing.push(path)
    }
  }
  return { ok: missing.length === 0, missing, checked: claimed.size }
}
