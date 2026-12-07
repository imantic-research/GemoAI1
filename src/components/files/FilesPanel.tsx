import { memo, useEffect, useMemo } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16, IconDownloadOutline16, IconEyeOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { PanelResizeHandle } from '../base/PanelResizeHandle.js'
import { usePanelResize } from '../base/panelResize.js'
import { useIsMobile } from '../../app/viewport.js'
import { closeFilesPanel, useFilesPanel } from './filesPanelState.js'
import { revisionCount, useFileTracker, type TrackedFile } from '../../services/agent/fileTracker.js'
import { mergeWorkspaceListing } from '../../services/agent/fileTracker.js'
// v1.1.0 修复：改用嵌套层（与 write_file / edit_file / read_project_file 同一真源）。
// 旧扁平 list 不递归且 read 只认扁平名：嵌套路径写入的文件在 Files 面板要么
// 从列表里缺席，要么点击/下载读回 null（磁盘上明明存在）。
import { listWorkspaceTree, readWorkspaceEntry } from '../../services/agent/workspaceFsTools.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { openFileView } from './filePreviewState.js'
import { FileIcon } from './FileIcon.js'
import { downloadFile } from '../../services/chat/fileDelivery.js'
import styles from './FilesPanel.module.css'

/**
 * Files 面板（v1.0.3 · 用户规格）：
 * 「一个 Files 特性 —— 我能看到文件；点击文件能看代码；在 preview 里能和兄弟文件
 *  一起看；甚至思考 / 执行期间就能看到文件实时出现。」
 * - 数据源：fileTracker 实时事件（工具执行器在落盘的瞬间写入）+ OPFS 真实列表合并；
 * - 每行：类型图标 + 文件名 + 状态徽标（New / Edited / Renamed / Deleted）+ 大小 + 时间；
 * - 点击行 / 眼睛 → File Preview（真实落盘内容 · 代码高亮 / Markdown / HTML 沙盒 / SVG）；
 * - 下载按钮逐文件可用；Web 项目（HTML 入口）提供「打开实时项目」（兄弟文件同预览）；
 * - 智能体执行期间（streaming）头行 Live 徽标呼吸 + 新文件行入场动画 —— 思考追踪。
 */

/** 二进制扩展名：不走文本预览（聊天里已有真实图片卡） */
const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'woff', 'woff2', 'ttf', 'otf',
  'eot', 'mp3', 'mp4', 'wav', 'ogg', 'webm', 'zip', 'gz', 'bin', 'wasm', 'pdf', 'exe',
])

const isBinaryName = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot >= 0 && BINARY_EXT.has(name.slice(dot + 1).toLowerCase())
}

const formatSize = (bytes?: number): string => {
  if (bytes === undefined) {
    return ''
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const formatTime = (at: number): string => {
  const date = new Date(at)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const OP_LABEL_KEY = {
  created: 'filesPanelNew',
  modified: 'filesPanelEdited',
  renamed: 'filesPanelRenamed',
  deleted: 'filesPanelDeleted',
} as const

type FileRowProps = {
  file: TrackedFile
  sessionId: string
}

const FileRow = memo(function FileRow({ file, sessionId }: FileRowProps) {
  const t = useTranslate()
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? (file.name.slice(dot + 1) || '?') : '?'
  const slash = file.name.lastIndexOf('/')
  const dir = slash >= 0 ? file.name.slice(0, slash + 1) : ''
  const base = slash >= 0 ? file.name.slice(slash + 1) : file.name
  const deleted = file.op === 'deleted'
  const binary = isBinaryName(file.name)
  const viewable = !deleted && !binary
  const openView = async () => {
    if (!viewable) {
      return
    }
    const text = await readWorkspaceEntry(sessionId, file.name)
    if (text === null) {
      return
    }
    void openFileView({
      name: file.name,
      size: file.size ?? text.length,
      text,
      language: file.language || ext,
      // v1.22.0：稳定入口（去掉每次写入都变的 file.at）—— 同一文件 = 同一画布
      // 实例；智能体后续写入以 `tracker-${sessionId}/${name}` 实时推版本进来
      // （syncArtifactFileVersion），画布不再是打开时刻的冻结快照。
      // v1.58.0：分隔符从 `-` 改为 `/` —— 画布标题按 basename 取真实文件名，
      // 不再把 sessionId 拼进显示名。
      entry: `tracker-${sessionId}/${file.name}`,
    })
  }
  return (
    <div className={clsx(styles.fileRow, deleted && styles.fileRowDeleted)}>
      <button
        type="button"
        className={clsx(styles.fileMain, viewable && styles.fileMainClickable)}
        onClick={() => void openView()}
        title={viewable ? t('filesPanelViewCode') : file.name}
        disabled={!viewable}
      >
        <span className={styles.fileIconBox}>
          <FileIcon ext={ext.toUpperCase().slice(0, 4)} />
        </span>
        <span className={styles.fileText}>
          <span className={styles.fileName}>
            {dir ? <span className={styles.fileDir}>{dir}</span> : null}
            {base}
          </span>
          <span className={styles.fileMeta}>
            <span className={clsx(styles.opChip, styles[`op_${file.op}`])}>{t(OP_LABEL_KEY[file.op])}</span>
            {file.size !== undefined ? <span>{formatSize(file.size)}</span> : null}
            {/* v1.53.0 الملف الحيّ: عدد الكتابات الحقيقية على هذا الملف */}
            {!deleted && revisionCount(file) > 1 ? (
              <span className={styles.revChip}>{t('filesPanelRevisions', { count: revisionCount(file) })}</span>
            ) : null}
            <span>{formatTime(file.at)}</span>
          </span>
        </span>
      </button>
      <div className={styles.fileActions}>
        {viewable ? (
          <button
            type="button"
            className={styles.fileAction}
            aria-label={t('filesPanelViewCode')}
            title={t('filesPanelViewCode')}
            onClick={() => void openView()}
          >
            <IconEyeOutline16 />
          </button>
        ) : null}
        {!deleted && file.size !== undefined ? (
          <button
            type="button"
            className={styles.fileAction}
            aria-label={t('deliveryDownloadFile')}
            title={t('deliveryDownloadFile')}
            onClick={() => {
              void readWorkspaceEntry(sessionId, file.name).then((text) => {
                if (text !== null) {
                  downloadFile({
                    name: file.name,
                    language: file.language || ext,
                    code: text,
                    bytes: file.size ?? text.length,
                  })
                }
              })
            }}
          >
            <IconDownloadOutline16 />
          </button>
        ) : null}
      </div>
    </div>
  )
})

export const FilesPanel = () => {
  const t = useTranslate()
  const panelSessionId = useFilesPanel((state) => state.sessionId)
  const tracked = useFileTracker((state) => (panelSessionId ? state.bySession[panelSessionId] ?? [] : []))
  const liveTick = useFileTracker((state) => (panelSessionId ? state.liveTick[panelSessionId] ?? 0 : 0))
  const streaming = useChatStore((state) =>
    panelSessionId ? Object.hasOwn(state.streaming, panelSessionId) : false
  )
  const isMobile = useIsMobile()
  const { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth } = usePanelResize(
    'gemocode:panel-width-files',
    380
  )
  const sessionId = panelSessionId

  // 打开 / 追踪变化时与 OPFS 真实列表合并（刷新后内存事件丢失，磁盘仍在 —— 以磁盘校准）
  // v1.1.0：嵌套层递归清单（含子目录）—— 旧扁平清单非递归，嵌套文件缺席合并后
  // 被 fileTracker 误标 deleted（面板一打开就“删掉”真实存在的文件）。
  useEffect(() => {
    if (!sessionId) {
      return
    }
    // v1.6.0：过期守卫 —— 慢 OPFS 读返回时面板可能已切到另一会话，
    // 旧实现无条件合并（会话 A 的清单写进会话 B 的视图）。
    let cancelled = false
    void listWorkspaceTree(sessionId).then((entries) => {
      if (cancelled) {
        return
      }
      mergeWorkspaceListing(
        sessionId,
        entries.map(({ path, bytes, modifiedAt }) => ({ name: path, size: bytes, modifiedAt }))
      )
    })
    return () => {
      cancelled = true
    }
  }, [sessionId, liveTick])

  const active = useMemo(() => tracked.filter((file) => file.op !== 'deleted'), [tracked])
  const totalBytes = active.reduce((sum, file) => sum + (file.size ?? 0), 0)
  const isWebProject = active.some((file) => /\.html?$/i.test(file.name))
  // v1.53.0 Living document: ملف كُتب أكثر من مرة = مستند حيّ يتطور بين الجولات
  const livingDocCount = active.filter((file) => revisionCount(file) > 1).length

  if (!sessionId) {
    return null
  }

  return (
    <aside
      className={clsx(styles.panel, dragging && styles.panelResizing)}
      style={isMobile ? undefined : { width, maxWidth: 'none' }}
      aria-label={t('filesPanelTitle')}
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
        <div className={styles.headerMain}>
          <span className={clsx(styles.headerIcon, streaming && styles.headerIconLive)} aria-hidden>
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <path
                d="M3.2 3.4h5.4l3.8 3.8v5.4a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
              <path d="M5.4 8.6h4.6M5.4 11h3" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
            </svg>
          </span>
          <span className={styles.title}>{t('filesPanelTitle')}</span>
          {active.length > 0 ? (
            <span className={styles.countChip}>
              {active.length} · {formatSize(totalBytes)}
            </span>
          ) : null}
          {streaming ? (
            <span className={clsx(styles.liveChip, styles.livePulse)}>
              <span className={styles.liveDot} aria-hidden />
              {t('filesPanelLive')}
            </span>
          ) : null}
          {livingDocCount > 0 ? (
            <span className={styles.livingChip} title={t('filesPanelRevisions', { count: livingDocCount })}>
              {t('filesPanelLivingDoc')}
            </span>
          ) : null}
        </div>
        <IconButton icon={<IconCloseOutline16 />} aria-label={t('close')} onClick={closeFilesPanel} />
      </div>
      {active.length > 0 && isWebProject ? (
        <div className={styles.liveBar}>
          <span className={styles.liveBarHint}>{t('filesPanelSiblingsHint')}</span>
        </div>
      ) : null}
      <div className={styles.content}>
        {tracked.length === 0 ? (
          <div className={styles.empty}>
            <span className={styles.emptyGlyph} aria-hidden>
              <svg viewBox="0 0 32 32" width="30" height="30" fill="none">
                <path
                  d="M7 6h11l7 7v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 7 26.5v-19A1.5 1.5 0 0 1 8.5 6z"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinejoin="round"
                />
                <path d="M18 6v7h7" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
            </span>
            <p className={styles.emptyText}>{t('filesPanelEmpty')}</p>
          </div>
        ) : (
          tracked.map((file) => (
            <FileRow key={file.name} file={file} sessionId={sessionId} />
          ))
        )}
      </div>
    </aside>
  )
}
