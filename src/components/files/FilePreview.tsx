import { memo, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { CodeBlock } from '../markdown/CodeBlock.js'
import { Markdown } from '../markdown/Markdown.js'
import {
  closeFilePreview,
  detectPreviewKind,
  PREVIEW_TEXT_LIMIT,
  useFilePreview,
  type FilePreviewSource,
} from './filePreviewState.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import { FileIcon } from './FileIcon.js'
import styles from './FilePreview.module.css'

const readAsText = (blob: Blob, limit = PREVIEW_TEXT_LIMIT): Promise<string> =>
  blob.size > limit
    ? blob.slice(0, limit).text().then((text) => `${text}\n\n… (truncated at 2 MB)`)
    : blob.text()

/**
 * v3.8.1 (مراجعة «منطقة مخربة»): الملفات النصية في الرسائل لم تُعاين أبداً —
 * MessageFile يمرر blobUrl فقط (لا File)، فكان شرط القراءة `source.file` لا
 * يتحقق أبداً وتبقى المعاينة على «Loading file content…». الآن يُقرأ النص من
 * كائن Blob خلف الرابط عندما لا يوجد File.
 */
const loadPreviewText = async (source: FilePreviewSource): Promise<string> => {
  if (source.file) {
    return readAsText(source.file)
  }
  if (source.blobUrl) {
    const response = await fetch(source.blobUrl)
    if (!response.ok) {
      throw new Error(`preview fetch failed: ${response.status}`)
    }
    return readAsText(await response.blob())
  }
  throw new Error('preview has no readable source')
}

const PreviewBody = memo(function PreviewBody({ source }: { source: FilePreviewSource }) {
  const t = useTranslate()
  const kind = detectPreviewKind(source.name, source.mime)
  const [text, setText] = useState<string | null>(source.text ?? null)
  const [textError, setTextError] = useState(false)
  const [htmlView, setHtmlView] = useState<'preview' | 'source'>('preview')
  const [svgUrl, setSvgUrl] = useState<string | null>(null)
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    const textKind = kind === 'code' || kind === 'text' || kind === 'markdown' || kind === 'html'
    if (textKind && (source.file || source.blobUrl)) {
      loadPreviewText(source)
        .then((value) => {
          if (!cancelled) {
            setText(value)
          }
        })
        .catch(() => {
          if (!cancelled) {
            setTextError(true)
          }
        })
    }
    return () => {
      cancelled = true
    }
  }, [source.file, source.blobUrl, kind])

  useEffect(() => {
    let url: string | null = null
    if (kind === 'svg') {
      if (source.blobUrl) {
        setSvgUrl(source.blobUrl)
      } else if (source.file) {
        url = URL.createObjectURL(source.file)
        setSvgUrl(url)
      } else if (source.text) {
        url = URL.createObjectURL(new Blob([source.text], { type: 'image/svg+xml' }))
        setSvgUrl(url)
      }
    }
    return () => {
      if (url) {
        URL.revokeObjectURL(url)
      }
    }
  }, [kind, source.blobUrl, source.file, source.text])

  const objectUrl = useMemo(() => {
    if (source.blobUrl) {
      return source.blobUrl
    }
    if (source.file && (kind === 'image' || kind === 'pdf')) {
      return URL.createObjectURL(source.file)
    }
    return null
  }, [source.blobUrl, source.file, kind])
  useEffect(() => {
    return () => {
      if (objectUrl && !source.blobUrl && objectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [objectUrl, source.blobUrl])

  if (kind === 'image' || kind === 'svg') {
    const url = kind === 'svg' ? svgUrl : objectUrl
    if (!url) {
      return <div className={styles.notice}>{t('filePreviewLoading')}</div>
    }
    return (
      <div className={styles.imageWrap}>
        <img
          src={url}
          alt={source.name}
          className={styles.image}
          onLoad={(event) => {
            const img = event.currentTarget
            if (img.naturalWidth) {
              setDimensions({ w: img.naturalWidth, h: img.naturalHeight })
            }
          }}
        />
        {dimensions ? (
          <div className={styles.imageMeta}>
            {dimensions.w} × {dimensions.h} px
          </div>
        ) : null}
      </div>
    )
  }

  if (kind === 'pdf') {
    if (!objectUrl) {
      return <div className={styles.notice}>{t('filePreviewPdfUnavailable')}</div>
    }
    return (
      <iframe
        className={styles.pdfFrame}
        src={objectUrl}
        title={source.name}
      />
    )
  }

  if (kind === 'html') {
    const html = text ?? source.text ?? ''
    if (html === null) {
      return <div className={styles.notice}>{t('filePreviewLoading')}</div>
    }
    return (
      <div className={styles.htmlPane}>
        <div className={styles.htmlTabs} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={htmlView === 'preview'}
            className={styles.htmlTab + (htmlView === 'preview' ? ` ${styles.htmlTabActive}` : '')}
            onClick={() => setHtmlView('preview')}
          >
            {t('filePreviewTabRendered')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={htmlView === 'source'}
            className={styles.htmlTab + (htmlView === 'source' ? ` ${styles.htmlTabActive}` : '')}
            onClick={() => setHtmlView('source')}
          >
            {t('filePreviewTabSource')}
          </button>
        </div>
        {htmlView === 'preview' ? (
          <iframe className={styles.htmlFrame} sandbox="" srcDoc={html} title={source.name} />
        ) : (
          <div className={styles.codeWrap}>
            <CodeBlock code={html} infostring="html" />
          </div>
        )}
      </div>
    )
  }

  if (kind === 'markdown') {
    if (text === null && !source.text) {
      return <div className={styles.notice}>{textError ? t('filePreviewReadError') : t('filePreviewLoading')}</div>
    }
    return (
      <div className={styles.markdownWrap}>
        <Markdown content={text ?? source.text ?? ''} loading={false} cacheKey={`file-preview-${source.name}`} disableLink={false} />
      </div>
    )
  }

  if (kind === 'code' || kind === 'text') {
    if (text === null && source.text === undefined) {
      return <div className={styles.notice}>{textError ? t('filePreviewReadError') : t('filePreviewLoading')}</div>
    }
    const content = text ?? source.text ?? ''
    if (!content) {
      return <div className={styles.notice}>{t('filePreviewEmpty')}</div>
    }
    const infostring =
      source.language && source.language !== 'text'
        ? source.language
        : kind === 'text'
          ? 'text'
          : getExtension(source.name) || 'text'
    return (
      <div className={styles.codeWrap}>
        <CodeBlock code={content} infostring={infostring} />
      </div>
    )
  }

  return (
    <div className={styles.unsupported}>
      <span className={styles.unsupportedIcon}>
        <FileIcon ext={getExtension(source.name)} />
      </span>
      <div className={styles.unsupportedTitle}>{t('filePreviewUnsupportedTitle')}</div>
      <div className={styles.unsupportedDesc}>{t('filePreviewUnsupportedDesc')}</div>
      <dl className={styles.unsupportedMeta}>
        <div>
          <dt>{t('filePreviewMetaName')}</dt>
          <dd>{source.name}</dd>
        </div>
        {source.size !== undefined ? (
          <div>
            <dt>{t('filePreviewMetaSize')}</dt>
            <dd>{formatSize(source.size)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('filePreviewMetaType')}</dt>
          <dd>{source.mime || getExtension(source.name) || '—'}</dd>
        </div>
      </dl>
    </div>
  )
})

export const FilePreviewModal = memo(function FilePreviewModal() {
  const t = useTranslate()
  const source = useFilePreview((state) => state.source)
  if (!source) {
    return null
  }
  return (
    <Modal
      title={source.name}
      closable
      className={styles.modal}
      mainClassName={styles.modalMain}
      onClose={closeFilePreview}
    >
      <div className={styles.metaRow}>
        {source.size !== undefined ? <span>{formatSize(source.size)}</span> : null}
        {source.mime ? <span>{source.mime}</span> : null}
        <span>{t('filePreviewSafeNote')}</span>
      </div>
      <PreviewBody source={source} />
    </Modal>
  )
})
