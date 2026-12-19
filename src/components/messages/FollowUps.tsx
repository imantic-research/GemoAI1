import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { sendMessage } from '../../services/chat/store/index.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import styles from './FollowUps.module.css'

const hashSeed = (text: string): number => {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash)
}

/* v2.23 (أمر «تأكد أنه مافيه تعارض تصميم بل واحد») — الرقائق نص فقط:
   رسمات SVG اليدوية حُذفت من الجذور. كانت تكرر الرسمة نفسها لمعنيين
   مختلفين (قائمة «خطوة بخطوة» = قائمة «الخطوات التالية») ومثلث تحذير
   لمعنى ليس تحذيراً، وتكسر لغة «نص هادئ بلا أيقونات» التي بُنيت عليها
   الإعدادات وبطاقة السؤال في v2.22. الآن لغة واحدة: نص في حبة هادئة. */

const CODE_POOL: { key: TranslationKey; langs?: string[] }[] = [
  { key: 'followUpCode1' }, // Explain this code step by step
  { key: 'followUpCode2' }, // Add error handling
  { key: 'followUpCode3' }, // Write a unit test
  { key: 'followUpCodeOptimize' },
  { key: 'followUpCodeEdge' },
  {
    key: 'followUpCodeDoc',
    langs: ['js', 'ts', 'tsx', 'jsx', 'python', 'py', 'java', 'go', 'rust'],
  },
  {
    key: 'followUpCodeRefactor',
    langs: ['js', 'ts', 'tsx', 'jsx', 'java', 'python', 'py'],
  },
  {
    key: 'followUpCodeConvert',
    langs: ['html', 'css', 'scss', 'vue', 'json'],
  },
]

const SEARCH_POOL: {
  key: TranslationKey
  feature?: 'table' | 'url' | 'headings' | 'counter'
}[] = [
  { key: 'followUpSearch1' }, // Summarize the key findings
  { key: 'followUpSearch2' }, // Go deeper on the first source
  { key: 'followUpSearch3' }, // Compare different viewpoints
  { key: 'followUpSearchEvidence', feature: 'url' },
  { key: 'followUpSearchTable', feature: 'table' },
  { key: 'followUpSearchRecent' },
  { key: 'followUpSearchCounter', feature: 'counter' },
]

const GENERAL_POOL: {
  key: TranslationKey
  feature?: 'headings' | 'list' | 'math' | 'long' | 'arabic' | 'question'
}[] = [
  { key: 'followUpGeneral1' }, // Explain in more detail
  { key: 'followUpGeneral2' }, // Give me a concrete example
  { key: 'followUpGeneral3' }, // Summarize the key points
  { key: 'followUpGeneralSteps', feature: 'list' },
  { key: 'followUpGeneralWhy' },
  { key: 'followUpGeneralRisks', feature: 'headings' },
  { key: 'followUpGeneralNext', feature: 'headings' },
  { key: 'followUpGeneralSimplify', feature: 'long' },
  { key: 'followUpGeneralExpand', feature: 'question' },
]

export type FollowUpKind = 'code' | 'search' | 'general'

const detectFeatures = (markdown: string) => {
  const fences = [...markdown.matchAll(/```([\w-]*)/g)].map((match) => match[1].toLowerCase())
  const langs = [...new Set(fences.filter(Boolean))]
  return {
    langs,
    table: /\n\s*\|.*\|\s*\n/.test(markdown),
    headings: /^#{1,4}\s+\S/m.test(markdown),
    list: /^\s*(?:\d+[.)]|[-*•])\s+\S/m.test(markdown),
    url: /https?:\/\//.test(markdown),
    math: /\$\$[\s\S]*?\$\$|\\\([\s\S]*?\\\)/.test(markdown),
    long: markdown.length > 2200,
    arabic: /[\u0600-\u06FF]/.test(markdown),
    question: markdown.trim().endsWith('?') || markdown.trim().endsWith('؟'),
  }
}

const pick = (
  pool: { key: TranslationKey; feature?: string; langs?: string[] }[],
  n: number,
  seed: number,
  active: Set<string>,
  langSet?: Set<string>
): TranslationKey[] => {
  const byFeature = (item: { feature?: string }) => !item.feature || active.has(item.feature)
  const byLang = (item: { langs?: string[] }) =>
    !item.langs || !langSet || langSet.size === 0 || item.langs.some((lang) => langSet.has(lang))
  const eligible = pool.filter(byFeature).filter(byLang)
  const usable = eligible.length >= Math.min(n, pool.filter(byFeature).length)
    ? eligible
    : pool.filter(byFeature)
  if (usable.length === 0) {
    return []
  }
  const start = seed % usable.length
  const rotated = [...usable.slice(start), ...usable.slice(0, start)]
  return rotated.slice(0, Math.min(n, rotated.length)).map((item) => item.key)
}

export const buildFollowUps = (
  kind: FollowUpKind,
  markdown: string,
  seedText: string
): TranslationKey[] => {
  const features = detectFeatures(markdown)
  const seed = hashSeed(seedText) + (features.langs.length > 0 ? features.langs.length * 7 : 0)
  const active = new Set(
    [
      features.table && 'table',
      features.url && 'url',
      features.headings && 'headings',
      features.list && 'list',
      features.math && 'math',
      features.long && 'long',
      features.arabic && 'arabic',
      features.question && 'question',
      features.headings && 'counter',
    ].filter(Boolean) as string[]
  )
  if (kind === 'code') {
    const langSet = new Set(features.langs)
    return pick(CODE_POOL, 3, seed, active, langSet)
  }
  if (kind === 'search') {
    return pick(SEARCH_POOL, 3, seed, active)
  }
  return pick(GENERAL_POOL, 3, seed, active)
}

export const FollowUps = ({
  sessionId,
  kind,
  markdown,
}: {
  sessionId: string
  kind: FollowUpKind
  markdown: string
}) => {
  const t = useTranslate()
  useIntegrations((state) => state.plugins)
  if (!isPluginEnabled('plugin-follow-ups')) {
    return null
  }
  const suggestions = buildFollowUps(
    kind,
    markdown,
    `${sessionId}:${markdown.length}:${markdown.slice(0, 64)}`
  )
  return (
    <div className={styles.followUps} role="list" aria-label={t('followUpsLabel')}>
      {suggestions.map((suggestion, index) => (
        <button
          key={suggestion}
          type="button"
          role="listitem"
          className={styles.chip}
          style={{ animationDelay: `${index * 70}ms` }}
          onClick={() => {
            const text = t(suggestion)
            setDraftText(sessionId, text)
            if (sendMessage(sessionId)) {
              return
            }
            const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
            requestAnimationFrame(() => {
              textarea?.focus({ preventScroll: true })
            })
          }}
        >
          <span className={styles.chipLabel}>{t(suggestion)}</span>
        </button>
      ))}
    </div>
  )
}
