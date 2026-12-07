import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useEffect, useState } from 'react'
import { IconDownloadOutline16, IconEyeOutline16, IconPlayMediaOutline16 } from '../base/icons.js'
// v1.54.0（参考图 «Open»）：文件卡右侧主动作
import { ChevronRight } from 'lucide-react'
import { Tooltip } from '../base/Tooltip.js'
import type { DeliveryFile } from '../../services/chat/fileDelivery.js'
import { downloadFile, formatBytes } from '../../services/chat/fileDelivery.js'
import { openFileView } from '../files/filePreviewState.js'
import { openFilesPanel } from '../files/filesPanelState.js'
import { FileIcon } from '../files/FileIcon.js'
import { isWebProject } from '../../services/preview/webPreview.js'
import { openLiveProject } from '../../services/preview/webProjectState.js'
import { listWorkspaceTree, readWorkspaceEntry } from '../../services/agent/workspaceFsTools.js'
import styles from './ProjectFiles.module.css'

/**
 * 项目文件卡（v9.7.0 · 用户规格）：
 * - v9.7.0：组标题不再显示计数（「1 file / 2 files」已删除，用户指定），
 *   只保留整组一个 ZIP 图标按钮（Hover 显底，右对齐）；
 * - 每文件一行：42px 图标盒 + 文件名（中等字重）+「类型 · 大小」小字灰色；
 * - 每行 Preview / Download 两个图标按钮，Hover 显底 —— Preview 打开真实内容
 *   预览（代码高亮 / Markdown / HTML sandbox 渲染 / SVG 图片渲染），不再只限 HTML/SVG；
 * - 删除：Sent you / Checked (structure) / 逐文件 ZIP 文案 / 彩色扩展名徽章 /
 *   大号文件名 / 验证与状态信息 —— 交付卡不抢正文。
 * Self-Check 仍在发送侧静默运行（store.ts），结果不再占用交付卡空间。
 */

const FileRow = ({ file, index, sessionId }: { file: DeliveryFile; index: number; sessionId?: string }) => {
  const t = useTranslate()
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? (file.name.slice(dot + 1) || '?') : '?'
  const slash = file.name.lastIndexOf('/')
  const dir = slash >= 0 ? (file.name.slice(0, slash + 1)) : ''
  const base = slash >= 0 ? (file.name.slice(slash + 1)) : file.name
  return (
    <div
      className={styles.fileRow}
      style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
      title={file.name}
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
          {ext.toUpperCase()} · {formatBytes(file.bytes)}
        </span>
      </span>
      {/* v9.7.4 · 用户指令「恢复原版打开方式」：HTML/SVG 的眼睛回到原版 Canvas 画布
          （allow-scripts 沙盒 —— 页面真正运行，Preview/Edit/Code + 版本链 + Diff + AI 修订）；
          其余类型走 File Preview 弹窗（真实内容查看）。
          v1.22.0 根修（用户投诉 #2/#6）：打开前先读工作区的当前内容 —— 若该文件
          在本会话工作区里被后续编辑过（apply_patch / edit_file / write_file），
          画布/预览显示磁盘上的最新版，而不是这条历史消息交付时刻的旧快照
          （「点开预览还是旧内容」的直接来源）。工作区读不到时回落交付内容。 */}
      {/* v1.54.0（参考图）：Open 是卡片的主动作 —— 常显、文字按钮；
          打开逻辑逐字保留（先读工作区最新内容，再回落交付快照）。 */}
      <button
        type="button"
        className={styles.openButton}
        aria-label={t('deliveryPreview')}
        title={t('deliveryPreview')}
        onClick={() => {
          void (async () => {
            let text = file.code
            try {
              if (sessionId) {
                const live = await readWorkspaceEntry(sessionId, file.name)
                if (typeof live === 'string' && live.length > 0) {
                  text = live
                }
              }
            } catch {
              /* 工作区不可用 —— 用交付内容 */
            }
            void openFileView({
              name: file.name,
              size: file.bytes,
              text,
              language: file.language || ext,
              entry: sessionId
                ? `tracker-${sessionId}/${file.name}`
                : `delivery-${file.name}-${file.code.length}`,
            })
          })()
        }}
      >
        Open
        <ChevronRight size={13} strokeWidth={2} aria-hidden />
      </button>
      <button
        type="button"
        className={styles.fileAction}
        aria-label={t('deliveryDownloadFile')}
        title={t('deliveryDownloadFile')}
        onClick={() => downloadFile(file)}
      >
        <IconDownloadOutline16 />
      </button>
    </div>
  )
}

export const ProjectFiles = memo(function ProjectFiles({
  files,
  projectName,
  sessionId,
}: {
  files: DeliveryFile[]
  projectName: string
  /** v9.7.2：实时项目从真实工作区（OPFS）聚合全会话文件 —— 消息组只是展示单位 */
  sessionId?: string
}) {
  const t = useTranslate()
  const [zipping, setZipping] = useState(false)
  const [openingLive, setOpeningLive] = useState(false)
  useEffect(() => {
    if (!zipping) {
      return
    }
    const timer = setTimeout(() => setZipping(false), 1200)
    return () => clearTimeout(timer)
  }, [zipping])
  if (files.length === 0) {
    return null
  }
  // v9.7.2 多文件 Web 项目（HTML 入口 + CSS/JS）→ 「打开实时项目」入口；
  // 文件源：真实工作区优先（与会话内全部交付并集 —— 后写覆盖先写），
  // OPFS 不可用时回落本消息组快照（如实降级）。
  const webProject = isWebProject(files)
  const openLive = async () => {
    setOpeningLive(true)
    try {
      const byName = new Map<string, { name: string; language: string; content: string }>()
      const webExt = /\.(html?|css|mjs|js|json|svg)$/i
      // 本消息组快照打底（含语言信息）
      for (const file of files) {
        if (webExt.test(file.name)) {
          byName.set(file.name, { name: file.name, language: file.language, content: file.code })
        }
      }
      // 真实工作区覆盖 + 补全（会话全量交付 —— 最新状态）
      // v1.1.0 修复：嵌套层（与 write_file / read_project_file 同一真源）—— 旧扁平
      // list 不递归、read 只认扁平名，src/… 下的 web 文件对实时项目预览不可见。
      if (sessionId) {
        try {
          const listed = (await listWorkspaceTree(sessionId)).filter((file) => webExt.test(file.path))
          for (const file of listed) {
            const content = await readWorkspaceEntry(sessionId, file.path)
            if (content !== null && content.trim().length > 0) {
              byName.set(file.path, { name: file.path, language: '', content })
            }
          }
        } catch {
          // OPFS 不可用：快照已打底，如实继续
        }
      }
      const liveFiles = [...byName.values()]
      const totalBytes = liveFiles.reduce((sum, file) => sum + file.content.length, 0)
      const entry = `proj-${liveFiles.map((file) => file.name).sort().join('|')}-${totalBytes}`
      // v1.23.0（根修）：真实预览服务器优先 —— 项目发布到 Service-Worker HTTP
      // 服务器，面板以真实 URL 加载（相对路径/ES modules/图片/字体全原生）。
      // 服务器不可用（file:// / 老浏览器）→ serverBase=null，回落 srcdoc 组装。
      let server: { base: string; entry: string } | undefined
      if (sessionId) {
        try {
          const { isPreviewServerReady, publishPreviewProject, previewServerUrl, normalizePreviewPath } =
            await import('../../services/preview/previewServer.js')
          if (await isPreviewServerReady()) {
            const htmlEntry =
              liveFiles.find((file) => /^index\.html?$/i.test(file.name))?.name ??
              liveFiles.find((file) => /\.html?$/i.test(file.name))?.name
            const published = await publishPreviewProject(
              sessionId,
              liveFiles.map((file) => ({ name: file.name, content: file.content })),
              htmlEntry
            )
            if (published.ok) {
              const publishedEntry = normalizePreviewPath(htmlEntry ?? '') ?? 'index.html'
              server = { base: previewServerUrl(sessionId, publishedEntry), entry: publishedEntry }
            }
          }
        } catch {
          server = undefined
        }
      }
      openLiveProject(entry, projectName || 'Live project', liveFiles, sessionId ?? undefined, server)
    } finally {
      setOpeningLive(false)
    }
  }
  return (
    <div className={styles.card}>
      <div className={styles.head}>
        {/* v1.0.3：会话级 Files 面板入口（全部文件的实时追踪 —— 含后续修改/删除） */}
        {sessionId ? (
          <Tooltip content={t('filesPanelViewAll')}>
            <button
              type="button"
              className={styles.zipButton}
              aria-label={t('filesPanelViewAll')}
              onClick={() => openFilesPanel(sessionId)}
            >
              <IconEyeOutline16 />
            </button>
          </Tooltip>
        ) : null}
        {webProject ? (
          <Tooltip content={t('liveProjectOpen')}>
            <button
              type="button"
              className={clsx(styles.zipButton, styles.liveButton)}
              aria-label={t('liveProjectOpen')}
              disabled={openingLive}
              onClick={() => {
                void openLive()
              }}
            >
              <IconPlayMediaOutline16 />
              <span className={styles.liveLabel}>{t('liveProjectOpen')}</span>
            </button>
          </Tooltip>
        ) : null}
        {/* v9.7.0：计数文案（1 file / N files）已按用户要求移除 —— 只留整组 ZIP 一个动作 */}
        <Tooltip content={t('deliveryDownloadZip')}>
          <button
            type="button"
            className={clsx(styles.zipButton, zipping && styles.zipButtonDone)}
            aria-label={t('deliveryDownloadZip')}
            onClick={() => {
              setZipping(true)
              void import('../../services/chat/fileDelivery.js').then((module) => {
                module.downloadProjectZip(files, projectName)
              })
            }}
          >
            <IconDownloadOutline16 />
          </button>
        </Tooltip>
      </div>
      <div className={styles.list}>
        {files.map((file, index) => (
          <FileRow key={file.name} file={file} index={index} sessionId={sessionId} />
        ))}
      </div>
    </div>
  )
})
