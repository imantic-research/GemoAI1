import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import styles from './FollowUps.module.css'

/**
 * 回答结束后的跟进建议（v1.22.2 重设计 · 用户命令「أيقونات مش إيموجي + اختيار أسهل」）：
 * - 根据回答的真实内容特征（代码语言 / 表格 / 标题结构 / 数学式 / 长度 / 链接）
 *   动态挑选建议，并以消息 id 为种子轮换 —— 不同回答给出不同的组合，不再千篇一律；
 * - 每条建议一个 16 网格细线图标（与 ToolGlyph 同一语言）+ 按类别着色的图标底 ——
 *   纯图标，绝无 emoji；点击整条填充输入框并聚焦（触点 ≥ 34px，移动端好按）。
 */

/** 稳定字符串哈希：同一消息的种子固定，不同消息天然散列开 */
const hashSeed = (text: string): number => {
  let hash = 0
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0
  }
  return Math.abs(hash)
}

/** 16 网格细线图标（1.3 stroke —— 与 Composer 工具图标同一语言） */
const GLYPH_STEPS = 'M2.5 4h11M2.5 8h11M2.5 12h7'
const GLYPH_CODE = 'M5.8 4.5L2.3 8l3.5 3.5M10.2 4.5L13.7 8l-3.5 3.5'
const GLYPH_SEARCH =
  'M7.3 2.6a4.7 4.7 0 1 1 0 9.4 4.7 4.7 0 0 1 0-9.4zM10.8 10.8l2.8 2.8'
const GLYPH_EXAMPLE =
  'M3 5.4h6.6M3 8h6.6M3 10.6h3.8M11.6 6.2l2.2 2.2-3.4 3.4-2.4.4.4-2.4z'
const GLYPH_SUMMARY = 'M3.4 3h9.2v7.4H6.6L3.4 13zM5.8 5.8h4.4M5.8 7.8h3'
const GLYPH_DEEPEN = 'M8 13.4V2.8M4.6 6.2L8 2.8l3.4 3.4'
const GLYPH_RISK =
  'M8 2.2l5.4 10.4H2.6zM8 6v3M8 10.9v.1'
const GLYPH_WHY = 'M8 2.6a4.4 4.4 0 0 1 1.6 8.5v1.3a1.4 1.4 0 0 1-2.8 0v-1.3A4.4 4.4 0 0 1 8 2.6zM6.8 12.4h2.4'
const GLYPH_SIMPLIFY = 'M3 4h10M3 7.2h8M3 10.4h6M3 13.6h4'
const GLYPH_TEST = 'M3.4 3.4h9.2v9.2H3.4zM5.6 8l1.8 1.8 3-3.4'

type FollowUpGlyph = string

/** 图标底色按建议类别（与 Composer 工具色板同一克制语言 —— 只给图标上色） */
const KIND_TINT: Record<'code' | 'search' | 'general' | 'reflect', string> = {
  code: '#6558D9',
  search: '#2789D5',
  general: '#5b6472',
  reflect: '#0d9488',
}

/** 代码类候选池（按检测到的语言加权） */
const CODE_POOL: { key: TranslationKey; glyph: FollowUpGlyph; langs?: string[] }[] = [
  { key: 'followUpCode1', glyph: GLYPH_STEPS }, // Explain this code step by step
  { key: 'followUpCode2', glyph: GLYPH_RISK }, // Add error handling
  { key: 'followUpCode3', glyph: GLYPH_TEST }, // Write a unit test
  { key: 'followUpCodeOptimize', glyph: GLYPH_SIMPLIFY },
  { key: 'followUpCodeEdge', glyph: GLYPH_RISK },
  {
    key: 'followUpCodeDoc',
    glyph: GLYPH_SUMMARY,
    langs: ['js', 'ts', 'tsx', 'jsx', 'python', 'py', 'java', 'go', 'rust'],
  },
  {
    key: 'followUpCodeRefactor',
    glyph: GLYPH_CODE,
    langs: ['js', 'ts', 'tsx', 'jsx', 'java', 'python', 'py'],
  },
  {
    key: 'followUpCodeConvert',
    glyph: GLYPH_CODE,
    langs: ['html', 'css', 'scss', 'vue', 'json'],
  },
]

/** 搜索 / 研究类候选池 */
const SEARCH_POOL: {
  key: TranslationKey
  glyph: FollowUpGlyph
  feature?: 'table' | 'url' | 'headings' | 'counter'
}[] = [
  { key: 'followUpSearch1', glyph: GLYPH_SUMMARY }, // Summarize the key findings
  { key: 'followUpSearch2', glyph: GLYPH_DEEPEN }, // Go deeper on the first source
  { key: 'followUpSearch3', glyph: GLYPH_WHY }, // Compare different viewpoints
  { key: 'followUpSearchEvidence', glyph: GLYPH_SEARCH, feature: 'url' },
  { key: 'followUpSearchTable', glyph: GLYPH_SUMMARY, feature: 'table' },
  { key: 'followUpSearchRecent', glyph: GLYPH_SEARCH },
  { key: 'followUpSearchCounter', glyph: GLYPH_WHY, feature: 'counter' },
]

/** 通用类候选池 */
const GENERAL_POOL: {
  key: TranslationKey
  glyph: FollowUpGlyph
  feature?: 'headings' | 'list' | 'math' | 'long' | 'arabic' | 'question'
}[] = [
  { key: 'followUpGeneral1', glyph: GLYPH_DEEPEN }, // Explain in more detail
  { key: 'followUpGeneral2', glyph: GLYPH_EXAMPLE }, // Give me a concrete example
  { key: 'followUpGeneral3', glyph: GLYPH_SUMMARY }, // Summarize the key points
  { key: 'followUpGeneralSteps', glyph: GLYPH_STEPS, feature: 'list' },
  { key: 'followUpGeneralWhy', glyph: GLYPH_WHY },
  { key: 'followUpGeneralRisks', glyph: GLYPH_RISK, feature: 'headings' },
  { key: 'followUpGeneralNext', glyph: GLYPH_STEPS, feature: 'headings' },
  { key: 'followUpGeneralSimplify', glyph: GLYPH_SIMPLIFY, feature: 'long' },
  { key: 'followUpGeneralExpand', glyph: GLYPH_DEEPEN, feature: 'question' },
]

export type FollowUpKind = 'code' | 'search' | 'general'

/** 内容检测：从回答 markdown 提取结构特征 */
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

/** 从候选池按内容特征加权挑选 n 条（不重复），seed 决定起点（同消息稳定、跨消息轮换） */
const pick = (
  pool: { key: TranslationKey; glyph: FollowUpGlyph; feature?: string; langs?: string[] }[],
  n: number,
  seed: number,
  active: Set<string>,
  langSet?: Set<string>
): { key: TranslationKey; glyph: FollowUpGlyph }[] => {
  const byFeature = (item: { feature?: string }) => !item.feature || active.has(item.feature)
  const byLang = (item: { langs?: string[] }) =>
    !item.langs || !langSet || langSet.size === 0 || item.langs.some((lang) => langSet.has(lang))
  // 先按特征 + 语言双重过滤；不足 n 条时放宽语言过滤（宁可给通用建议也不重复）
  const eligible = pool.filter(byFeature).filter(byLang)
  const usable = eligible.length >= Math.min(n, pool.filter(byFeature).length)
    ? eligible
    : pool.filter(byFeature)
  if (usable.length === 0) {
    return []
  }
  // 以 seed 为起点旋转候选池再取前 n 条：同一消息结果稳定，不同消息组合不同，且绝不重复
  const start = seed % usable.length
  const rotated = [...usable.slice(start), ...usable.slice(0, start)]
  return rotated
    .slice(0, Math.min(n, rotated.length))
    .map((item) => ({ key: item.key, glyph: item.glyph }))
}

export const buildFollowUps = (
  kind: FollowUpKind,
  markdown: string,
  seedText: string
): { key: TranslationKey; glyph: FollowUpGlyph; tint: string }[] => {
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
    return pick(CODE_POOL, 3, seed, active, langSet).map((item) => ({
      ...item,
      tint: KIND_TINT.code,
    }))
  }
  if (kind === 'search') {
    return pick(SEARCH_POOL, 3, seed, active).map((item) => ({
      ...item,
      tint: KIND_TINT.search,
    }))
  }
  return pick(GENERAL_POOL, 3, seed, active).map((item) => ({
    ...item,
    tint: KIND_TINT.general,
  }))
}

export const FollowUps = ({
  sessionId,
  kind,
  markdown,
}: {
  sessionId: string
  kind: FollowUpKind
  /** 回答正文（用于内容感知的建议挑选） */
  markdown: string
}) => {
  const t = useTranslate()
  // 插件开关控制跟进建议的显示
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
          key={suggestion.key}
          type="button"
          role="listitem"
          className={styles.chip}
          style={{ animationDelay: `${index * 70}ms` }}
          onClick={() => {
            setDraftText(sessionId, t(suggestion.key))
            const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')
            requestAnimationFrame(() => {
              textarea?.focus({ preventScroll: true })
            })
          }}
        >
          {/* v1.22.2：细线图标 + 类别着色图标底（用户命令：أيقونات مش إيموجي） */}
          <span className={styles.chipIcon} style={{ color: suggestion.tint }} aria-hidden>
            <svg viewBox="0 0 16 16" width={14} height={14} fill="none">
              <path
                d={suggestion.glyph}
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className={styles.chipLabel}>{t(suggestion.key)}</span>
        </button>
      ))}
    </div>
  )
}
