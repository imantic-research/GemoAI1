import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import {
  IconCloseOutline16,
  IconCodeOutline16,
  IconCopyOutline16,
  IconDownloadOutline16,
  IconEllipsisOutline16,
  IconRefreshOutline16,
  IconRightUpOutline14,
} from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { PanelResizeHandle } from '../base/PanelResizeHandle.js'
import { usePanelResize } from '../base/panelResize.js'
import { useIsMobile } from '../../app/viewport.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import { diffLines, type DiffLine } from '../../utils/format.js'
import { Markdown } from '../markdown/Markdown.js'
import { injectDeckRuntime } from '../../services/preview/deckRuntime.js'
import { Eye, Printer } from '../base/lucideMood.js'
import { PreviewSurface } from './PreviewSurface.js'
import {
  closeArtifacts,
  currentArtifactCode,
  discardArtifactDraft,
  dismissLiveArtifact,
  editArtifactCode,
  LIVE_PREVIEW_SETTLE_MS,
  requestArtifactEdit,
  saveArtifactVersion,
  useArtifactsPanel,
} from './artifactsPanelState.js'
import styles from './ArtifactsPanel.module.css'

type Tab = 'preview' | 'edit' | 'code'

const docHasRenderableBody = (doc: string): boolean => {
  if (!doc) {
    return false
  }
  const bodyMatch = /<body[^>]*>/i.exec(doc)
  const tail = bodyMatch
    ? doc.slice((bodyMatch.index ?? 0) + bodyMatch[0].length)
    : (doc.split(/<\/head>/i)[1] ?? doc)
  const visible = tail
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  return visible.trim().length > 0
}

const ARTIFACT_EXT: Record<string, string> = { html: 'html', svg: 'svg', markdown: 'md', code: 'txt' }
const deriveArtifactTitle = (entry: string, kind: string, language: string, code: string): string => {
  const base = entry.split('/').pop() ?? ''
  const looksLikeFile = /^[\w.@\u0600-\u06FF-]+\.[A-Za-z0-9]{1,8}$/.test(base)
  if (looksLikeFile && !base.includes('<')) {
    return base
  }
  const titleMatch = /<title[^>]*>([\s\S]{1,120}?)<\/title>/i.exec(code)
  const title = (titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
  if (title && !/[<>]/.test(title)) {
    return title
  }
  const ext = ARTIFACT_EXT[kind] ?? (language.split(/[\s./]/)[0] || 'txt')
  return `preview.${ext}`
}

export const ArtifactsPanel = () => {
  const t = useTranslate()
  const artifact = useArtifactsPanel((state) => state.artifact)
  const aiBusy = useArtifactsPanel((state) => state.aiBusy)
  const liveStreaming = useArtifactsPanel((state) => state.liveStreaming)
  const [reloadKey, setReloadKey] = useState(0)
  const [tab, setTab] = useState<Tab>('preview')
  const [showDiff, setShowDiff] = useState(false)
  const isMobile = useIsMobile()
  const { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth } = usePanelResize(
    'gemocode:panel-width-artifacts',
    440
  )
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiApplied, setAiApplied] = useState<'idle' | 'ok' | 'fail'>('idle')
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [liveDoc, setLiveDoc] = useState('')
  const srcDocRef = useRef('')

  const code = useMemo(() => (artifact ? currentArtifactCode(artifact) : ''), [artifact])
  const fileName = useMemo(
    () => (artifact ? deriveArtifactTitle(artifact.entry, artifact.kind, artifact.language, code) : t('artifactPanelTitle')),
    [artifact, code, t]
  )
  const dirty = artifact?.draft !== null && artifact !== null

  const srcDoc = useMemo(() => {
    if (!artifact) {
      return ''
    }
    if (artifact.kind === 'svg') {
      return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;display:grid;place-items:center;background:transparent}svg{max-width:100%;max-height:100vh}</style></head><body>${code}</body></html>`
    }
    if (artifact.kind === 'markdown') {
      return ''
    }
    if (artifact.kind === 'code') {
      return ''
    }
    const full = /<html[\s>]/i.test(code)
      ? code
      : `<!doctype html><html><head><meta charset="utf-8"></head><body>${code}</body></html>`
    return injectDeckRuntime(full)
  }, [artifact, code])

  useEffect(() => {
    setLiveDoc('')
  }, [artifact?.entry])

  useEffect(() => {
    srcDocRef.current = srcDoc
  })

  useEffect(() => {
    if (!liveStreaming) {
      return
    }
    setLiveDoc(srcDocRef.current)
    const interval = setInterval(() => setLiveDoc(srcDocRef.current), LIVE_PREVIEW_SETTLE_MS)
    return () => clearInterval(interval)
  }, [liveStreaming, artifact?.entry])

  const displayDoc = liveStreaming ? liveDoc : srcDoc
  const hasBody = docHasRenderableBody(displayDoc)

  const codeLines = useMemo(() => code.split('\n'), [code])

  const diff = useMemo<DiffLine[]>(() => {
    if (!artifact || !showDiff) {
      return []
    }
    const previous =
      artifact.activeVersion > 0 ? artifact.versions[artifact.activeVersion - 1]?.code ?? '' : ''
    return diffLines(previous, code)
  }, [artifact, code, showDiff])

  const openInNewTab = () => {
    if (!artifact) {
      return
    }
    const blob = new Blob([srcDoc], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    window.open(url, '_blank', 'noopener,noreferrer')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const download = () => {
    if (!artifact) {
      return
    }
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = /\.[A-Za-z0-9]{1,8}$/.test(fileName) ? fileName : `artifact.${ARTIFACT_EXT[artifact.kind] ?? 'txt'}`
    link.click()
    URL.revokeObjectURL(url)
  }

  const printFrame = () => {
    try {
      frameRef.current?.contentWindow?.focus()
      frameRef.current?.contentWindow?.print()
    } catch {
      showToast({ key: 'copyFailed', type: 'error' })
    }
  }

  if (!artifact) {
    return null
  }

  const applyAi = async () => {
    if (!aiPrompt.trim() || aiBusy) {
      return
    }
    setAiApplied('idle')
    const ok = await requestArtifactEdit(aiPrompt)
    setAiApplied(ok ? 'ok' : 'fail')
    if (ok) {
      setAiPrompt('')
    }
  }

  return (
    <aside
      className={clsx(styles.panel, dragging && styles.panelResizing)}
      style={isMobile ? undefined : { width, maxWidth: 'none' }}
    >
      {!isMobile ? (
        <PanelResizeHandle
          dragging={dragging}
          onPointerDown={onHandlePointerDown}
          onReset={resetWidth}
          onNudge={nudgeWidth}
        />
      ) : null}
      <div className={styles.header}>
        {}
        <div className={styles.titleRow}>
          <div className={styles.viewTabs} role="tablist" aria-label={t('artifactTabPreview')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab !== 'code'}
              className={clsx(styles.viewTab, tab !== 'code' && styles.viewTabActive)}
              aria-label={t('artifactTabPreview')}
              title={t('artifactTabPreview')}
              onClick={() => setTab('preview')}
            >
              {}
              <Eye size={15} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'code'}
              className={clsx(styles.viewTab, tab === 'code' && styles.viewTabActive)}
              aria-label={t('artifactTabCode')}
              title={t('artifactTabCode')}
              onClick={() => setTab(tab === 'code' ? 'preview' : 'code')}
            >
              <IconCodeOutline16 />
            </button>
          </div>
          <span className={styles.fileName} title={artifact.entry}>{fileName}</span>
          <div className={styles.actions}>
            {}
            <Menu
              options={[
                ...(artifact.kind === 'html'
                  ? [{ key: 'print', label: t('artifactPrintPdf'), icon: <Printer size={15} strokeWidth={1.8} />, onSelect: printFrame }]
                  : []),
                { key: 'open', label: t('artifactOpenNew'), icon: <IconRightUpOutline14 />, onSelect: openInNewTab },
                { key: 'refresh', label: t('artifactRefresh'), icon: <IconRefreshOutline16 />, onSelect: () => setReloadKey((key) => key + 1) },
                { key: 'download', label: t('artifactDownload'), icon: <IconDownloadOutline16 />, onSelect: download },
                {
                  key: 'copy',
                  label: t('copy'),
                  icon: <IconCopyOutline16 />,
                  onSelect: () => {
                    void copyText(code).then((ok) => showToast(ok ? { key: 'copied' } : { key: 'copyFailed' }))
                  },
                },
              ]}
            >
              {({ open, toggle }) => (
                <IconButton
                  icon={<IconEllipsisOutline16 />}
                  tooltip={t('artifactMore')}
                  tooltipPlacement="bottom"
                  aria-label={t('artifactMore')}
                  aria-expanded={open}
                  onClick={toggle}
                />
              )}
            </Menu>
            <IconButton
              icon={<IconCloseOutline16 />}
              aria-label={t('close')}
              tooltipPlacement="bottom"
              onClick={() => {
                dismissLiveArtifact(artifact.entry)
                closeArtifacts()
              }}
            />
          </div>
        </div>
        {}
        {tab === 'edit' && dirty ? (
          <div className={styles.draftBar}>
            <span className={styles.draftHint}>{t('artifactDraftHint')}</span>
            <button type="button" className={styles.draftSave} onClick={saveArtifactVersion}>
              {t('artifactVersionSave')}
            </button>
            <button type="button" className={styles.draftDiscard} onClick={discardArtifactDraft}>
              {t('artifactVersionDiscard')}
            </button>
          </div>
        ) : null}
        {tab === 'code' ? (
          <button
            type="button"
            className={clsx(styles.diffToggle, showDiff && styles.diffToggleActive)}
            aria-pressed={showDiff}
            onClick={() => setShowDiff((value) => !value)}
          >
            {t('artifactDiff')}
          </button>
        ) : null}
      </div>
      <div className={styles.content}>
        {tab === 'preview' && artifact.kind === 'markdown' ? (
          <div className={styles.canvasArea}>
            <div className={styles.markdownView}>
              <Markdown content={code} loading={false} cacheKey={`canvas-${artifact.entry}-${artifact.activeVersion}`} disableLink={false} />
            </div>
          </div>
        ) : tab === 'preview' && artifact.kind === 'code' ? (
          <div className={styles.canvasArea}>
            <div className={styles.codeView}>
              <div className={styles.codeStats}>
                {t('artifactCodeLines', { count: String(codeLines.length) })}
              </div>
              <pre className={styles.codePre}>
                <code>
                  {codeLines.map((line, index) => (
                    <span key={index} className={styles.codeLine}>
                      <span className={styles.lineNumber}>{index + 1}</span>
                      <span className={styles.lineContent}>{line || ' '}</span>
                    </span>
                  ))}
                </code>
              </pre>
            </div>
          </div>
        ) : tab === 'preview' ? (
          <div className={styles.canvasArea}>
            <div className={clsx(styles.canvas, hasBody && styles.canvasReady)}>
              {}
              <PreviewSurface
                key={`${artifact.entry}-${artifact.activeVersion}-${reloadKey}`}
                title={t('artifactTabPreview')}
                srcDoc={displayDoc}
                reveal
                frameRef={frameRef}
                onOpenExternal={openInNewTab}
              />
            </div>
          </div>
        ) : tab === 'edit' ? (
          <div className={styles.editArea}>
            <textarea
              className={styles.editTextarea}
              value={code}
              spellCheck={false}
              onChange={(event) => editArtifactCode(event.target.value)}
              placeholder={t('artifactEditPlaceholder')}
            />
            {}
            <div className={styles.aiBar}>
              <input
                className={styles.aiInput}
                value={aiPrompt}
                disabled={aiBusy}
                placeholder={t('artifactAiPromptPlaceholder')}
                onChange={(event) => setAiPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void applyAi()
                  }
                }}
              />
              <button type="button" className={clsx(styles.aiApply, aiBusy && styles.aiBusy)} disabled={aiBusy || !aiPrompt.trim()} onClick={() => void applyAi()}>
                {aiBusy ? t('artifactAiBusy') : t('artifactAiApply')}
              </button>
            </div>
            {aiApplied === 'fail' ? <div className={styles.aiNoteError}>{t('artifactAiFailed')}</div> : null}
          </div>
        ) : showDiff ? (
          <div className={styles.codeView}>
            <pre className={styles.codePre}>
              <code>
                {diff.map((line, index) => (
                  <span key={index} className={clsx(styles.codeLine, line.kind === 'add' && styles.diffAdd, line.kind === 'del' && styles.diffDel)}>
                    <span className={styles.lineNumber}>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : index + 1}</span>
                    <span className={styles.lineContent}>{line.text || ' '}</span>
                  </span>
                ))}
              </code>
            </pre>
          </div>
        ) : (
          <div className={styles.codeView}>
            <div className={styles.codeStats}>
              {t('artifactCodeLines', { count: String(codeLines.length) })}
            </div>
            <pre className={styles.codePre}>
              <code>
                {codeLines.map((line, index) => (
                  <span key={index} className={styles.codeLine}>
                    <span className={styles.lineNumber}>{index + 1}</span>
                    <span className={styles.lineContent}>{line || ' '}</span>
                  </span>
                ))}
              </code>
            </pre>
          </div>
        )}
      </div>
      {}
    </aside>
  )
}
