import { memo, useEffect, useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { CodeBlock } from '../markdown/CodeBlock.js'
import { Markdown } from '../markdown/Markdown.js'
import {
  closeFilePreview,
  detectPreviewKind,
  PREVIEW_MODEL_LIMIT,
  PREVIEW_TEXT_LIMIT,
  useFilePreview,
  type FilePreviewSource,
} from './filePreviewState.js'
import { formatSize, getExtension } from '../../services/attachments.js'
import { FileIcon } from './FileIcon.js'
import { ModelViewer3D } from '../three/ModelViewer3D.js'
import styles from './FilePreview.module.css'

/**
 * File Preview Modal（v9.7.0 · 用户规格）：
 * - 图片 / SVG：真实字节渲染（SVG 以 <img> 方式渲染 —— 浏览器对 img 内的 SVG
 *   一律禁用脚本/外链，天然安全）；
 * - PDF：浏览器原生查看器（iframe + blob 地址），不引入任何执行环境；
 * - HTML：sandbox="" iframe（无 allow-scripts / 无 allow-same-origin —— 内容里的
 *   脚本绝不运行），可切换 源码 / 预览；
 * - 文本 / 代码：真实读取内容（≤2MB），代码走 Prism 语法高亮，Markdown 渲染成文；
 * - 3D 模型（v9.7.1）：.glb/.gltf（含 Draco/KTX2 压缩）/.obj/.stl 进入真 three.js
 *   查看器（旋转/缩放/平移、线框、法线、三档灯光、下载）；
 * - 不支持的类型：如实展示文件信息（名称 / 大小 / 类型），不假装能预览；
 * - 大文件保护：文本超过 2MB 只读前 2MB 并明确提示；Esc / 关闭按钮回到会话。
 */

const readAsText = (blob: Blob, limit = PREVIEW_TEXT_LIMIT): Promise<string> =>
  blob.size > limit
    ? blob.slice(0, limit).text().then((text) => `${text}\n\n… (truncated at 2 MB)`)
    : blob.text()

/** 主体内容：按类型分派真实渲染 */
const PreviewBody = memo(function PreviewBody({ source }: { source: FilePreviewSource }) {
  const t = useTranslate()
  const kind = detectPreviewKind(source.name, source.mime)
  const [text, setText] = useState<string | null>(source.text ?? null)
  const [textError, setTextError] = useState(false)
  const [htmlView, setHtmlView] = useState<'preview' | 'source'>('preview')
  const [svgUrl, setSvgUrl] = useState<string | null>(null)
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null)

  // 需要读文本的场景：本地 File（代码/文本/markdown/html 源码）
  useEffect(() => {
    let cancelled = false
    if (source.file && (kind === 'code' || kind === 'text' || kind === 'markdown' || kind === 'html')) {
      readAsText(source.file)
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
  }, [source.file, kind])

  // SVG 文本 → 对象地址（img 渲染，禁脚本）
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

  // 图片 / PDF / 3D 模型的对象地址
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
      // 只释放自己创建的地址（blobUrl 由调用方管理）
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
        /* 浏览器原生 PDF 查看器：内容不被执行，仅渲染 */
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
          /* sandbox=""：无脚本、无同源、无表单、无弹窗 —— 文件内容绝不执行 */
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

  // v9.7.1 3D 模型：真实 three.js 查看器（GLB/GLTF+Draco/KTX2 / OBJ / STL）
  if (kind === 'model3d') {
    const tooLarge =
      (source.size ?? 0) > PREVIEW_MODEL_LIMIT ||
      (source.text?.length ?? 0) > PREVIEW_MODEL_LIMIT
    if (tooLarge) {
      return (
        <div className={styles.unsupported}>
          <span className={styles.unsupportedIcon}>
            <FileIcon ext={getExtension(source.name)} />
          </span>
          <div className={styles.unsupportedTitle}>{t('viewer3dTooLargeTitle')}</div>
          <div className={styles.unsupportedDesc}>{t('viewer3dTooLargeDesc')}</div>
        </div>
      )
    }
    return <ModelViewer3D source={source} />
  }

  // unsupported：如实展示已知信息，不假装预览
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

/** 预览弹窗入口（挂在 App 根部，任何卡片都能调 openFilePreview） */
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
