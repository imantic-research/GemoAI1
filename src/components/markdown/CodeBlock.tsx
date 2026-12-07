import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import {
  CodeBlock as CodeBlockShell,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block.js'
import { Button } from '@/components/ui/button.js'
import { PlayIcon } from 'lucide-react'
import { MermaidDiagram } from './MermaidDiagram.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { openArtifact, openLiveArtifact, settleLiveArtifact, type ArtifactKind } from '../artifacts/artifactsPanelState.js'
import styles from './CodeBlock.module.css'

/** 可在 Artifacts 面板实时预览的语言 */
const previewKind = (infostring: string): ArtifactKind | null => {
  const lang = infostring.trim().toLowerCase()
  if (lang === 'html' || lang === 'htm') {
    return 'html'
  }
  if (lang === 'svg') {
    return 'svg'
  }
  if (lang === 'md' || lang === 'markdown' || lang === 'mdown' || lang === 'mkd') {
    return 'markdown'
  }
  const infoParts = lang.split(/\s+/)
  const nameToken = infoParts.find(
    (token) =>
      token !== infoParts[0] &&
      /^[\w.@/-]+\.[a-z0-9]{1,8}$/i.test(token) &&
      !token.includes('=')
  )
  if (nameToken) {
    const ext = nameToken.split('.').pop()?.toLowerCase() ?? ''
    if (ext === 'html' || ext === 'htm') {
      return 'html'
    }
    if (ext === 'svg') {
      return 'svg'
    }
    if (ext === 'md' || ext === 'markdown' || ext === 'txt' || ext === 'text' || ext === 'rst' || ext === 'adoc') {
      return 'markdown'
    }
    const CODE_EXTS = new Set([
      'json', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'toml', 'ini', 'env', 'sql', 'sh', 'bash',
      'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'css', 'scss', 'less', 'py', 'rb', 'go', 'rs',
      'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cs', 'php', 'lua', 'r', 'vue', 'svelte', 'dart', 'log',
    ])
    if (CODE_EXTS.has(ext)) {
      return 'code'
    }
  }
  return null
}

/** ```diff 专属渲染：不再走 Prism 着色 —— 逐行符号解析（+ 新增 / − 删除 / @@ 变更域） */
const isDiffBlock = (infostring: string) => /^diff\b/i.test(infostring.trim())

type DiffLineKind = 'add' | 'del' | 'meta' | 'ctx'

const diffLineKind = (line: string): DiffLineKind => {
  if (line.startsWith('@@')) {
    return 'meta'
  }
  if (line.startsWith('+++') || line.startsWith('---')) {
    return 'meta'
  }
  if (line.startsWith('+')) {
    return 'add'
  }
  if (line.startsWith('-')) {
    return 'del'
  }
  return 'ctx'
}

const diffStats = (code: string): { added: number; removed: number } => {
  let added = 0
  let removed = 0
  for (const line of code.split('\n')) {
    const kind = diffLineKind(line)
    if (kind === 'add') {
      added += 1
    } else if (kind === 'del') {
      removed += 1
    }
  }
  return { added, removed }
}

/** Diff 视图：符号槽（+/−）+ 行背景（与 Artifacts 面板的 diff 同语言） */
const DiffView = ({ code }: { code: string }) => {
  const lines = useMemo(() => code.split('\n'), [code])
  return (
    <pre className="md-diff-pre">
      {lines.map((line, index) => {
        const kind = diffLineKind(line)
        return (
          <div key={index} className={`md-diff-line md-diff-${kind}`}>
            <span className="md-diff-gutter" aria-hidden>
              {kind === 'add' ? '+' : kind === 'del' ? '−' : ''}
            </span>
            <span className="md-diff-text">
              {kind === 'ctx' || kind === 'meta' ? line : line.slice(1)}
            </span>
          </div>
        )
      })}
    </pre>
  )
}




/**
 * 代码块（v1.58.0 ChatGPT-2026 语义）：圆角 muted 面 + 头部（文件名/语言 +
 * **Run + Copy** 两枚动作）+ Prism 着色正文，长行横向滚动（LTR 盒 —— RTL 页面
 * 也不得从右端截断）；语言包按需加载；Mermaid 插件关闭时按普通代码展示。
 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const t = useTranslate()
  const isMermaid = infostring.toLowerCase() === 'mermaid'
  const isDiff = isDiffBlock(infostring)
  const [showDiagram, setShowDiagram] = useState(true)
  const kind = previewKind(infostring)
  const diffSummary = useMemo(
    () => (isDiff ? diffStats(code) : null),
    [isDiff, code]
  )
  useIntegrations((state) => state.plugins)
  const mermaidEnabled = isPluginEnabled('plugin-mermaid')
  const mermaidActive = isMermaid && mermaidEnabled
  const artifactsEnabled = isPluginEnabled('plugin-artifacts')
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])

  const liveEntry = useMemo(
    () => (kind ? `live-${kind}-${code.slice(0, 24).replace(/\s+/g, ' ')}` : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, code.length < 24 ? '' : code.slice(0, 24)]
  )
  useEffect(() => {
    if (!loading || !kind || !liveEntry || !artifactsEnabled || code.length < 24) {
      return
    }
    openLiveArtifact(liveEntry, {
      kind,
      language: infostring.trim().toLowerCase(),
      code,
    })
  }, [loading, liveEntry, kind, artifactsEnabled, code, infostring])
  useEffect(() => {
    if (loading || !liveEntry) {
      return
    }
    settleLiveArtifact(liveEntry)
  }, [loading, liveEntry, code])

  const headerTitle = useMemo(() => {
    const raw = infostring.trim()
    if (!raw) {
      return 'text'
    }
    const titleMatch = raw.match(/title=["']([^"']+)["']/i)
    if (titleMatch) {
      return titleMatch[1]
    }
    const tokens = raw.split(/\s+/)
    const maybe = tokens[1]
    if (maybe && /[.\\/]/.test(maybe) && !maybe.includes('=')) {
      return maybe.replace(/^\.?\//, '')
    }
    return tokens[0] || 'text'
  }, [infostring])

  return (
    <CodeBlockShell className="md-code-block">
      <CodeBlockHeader>
        {mermaidActive ? (
          <div className="md-code-block-switch" aria-label={t('mermaidSwitchLabel')}>
            <button
              type="button"
              className={styles.button}
              aria-pressed={showDiagram}
              onClick={() => !showDiagram && setShowDiagram(true)}
            >
              {t('mermaidDiagram')}
            </button>
            <button
              type="button"
              className={styles.button}
              aria-pressed={!showDiagram}
              onClick={() => showDiagram && setShowDiagram(false)}
            >
              {t('mermaidCode')}
            </button>
          </div>
        ) : (
          <CodeBlockTitle>
            {headerTitle}
            {diffSummary ? (
              <span className="md-diff-stats" aria-label={`+${diffSummary.added} -${diffSummary.removed}`}>
                <span className="md-diff-statAdd">+{diffSummary.added}</span>
                <span className="md-diff-statDel">−{diffSummary.removed}</span>
              </span>
            ) : null}
          </CodeBlockTitle>
        )}
        {/* v1.58.0：Run + Copy 两枚 —— 下载/换行/AI编辑从根部移除（用户命令） */}
        <CodeBlockActions>
          {kind && artifactsEnabled ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('artifactPreviewButton')}
              title={t('artifactPreviewButton')}
              onClick={() =>
                openArtifact(`run-${kind}-${code.length}-${code.slice(0, 32)}`, {
                  kind,
                  language: infostring.trim().toLowerCase(),
                  code,
                })
              }
            >
              <PlayIcon />
            </Button>
          ) : null}
          <CodeBlockCopyButton value={code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {mermaidActive && showDiagram ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : isDiff ? (
        <DiffView code={code} />
      ) : (
        <CodeBlockContent wrap={false}>
          <span
            dangerouslySetInnerHTML={{
              __html: Prism.highlight(
                code,
                Prism.languages[lang !== null && loaded ? lang : 'plaintext'],
                lang !== null && loaded ? lang : 'plaintext'
              ),
            }}
          />
        </CodeBlockContent>
      )}
    </CodeBlockShell>
  )
})
