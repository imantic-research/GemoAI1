import { create } from 'zustand'
import { openArtifact } from '../artifacts/artifactsPanelState.js'
import { isPluginEnabled } from '../../services/integrations/store.js'
import { getExtension } from '../../services/attachments.js'

/**
 * File Preview（v9.7.0 · 用户规格）：
 * 输入框附件卡 / 消息附件卡 / 交付文件卡的「眼睛」预览 —— 展示文件真实内容，
 * 绝不执行其中任何代码（HTML 在 sandbox iframe 无脚本渲染，SVG 以图片方式渲染）。
 *
 * 来源三型：
 * - file：本地 File（输入框附件）—— 图片 / PDF / 文本按真实字节读取；
 * - blobUrl：消息附件从 IndexedDB 读出的对象地址；
 * - text：交付文件（write_file 产物）的文本内容 + 语言。
 *
 * v9.7.4 · 用户指令「恢复原版打开方式」：眼睛统一入口见 openFileView ——
 * HTML / SVG 回到原版 Canvas 画布（allow-scripts 沙盒，页面真正运行），
 * 其余类型走 File Preview 弹窗。
 */

export type FilePreviewSource = {
  /** 展示名（含扩展名） */
  name: string
  size?: number
  mime?: string
  /** 本地文件对象（输入框附件） */
  file?: File
  /** 已生成的对象地址（消息附件 / 临时 blob） */
  blobUrl?: string
  /** 文本内容（交付文件） */
  text?: string
  /** 代码语言（交付文件 / 已知类型） */
  language?: string
}

type FilePreviewState = {
  source: FilePreviewSource | null
}

export const useFilePreview = create<FilePreviewState>(() => ({ source: null }))

/** 打开预览（同一来源重复打开幂等） */
export const openFilePreview = (source: FilePreviewSource) =>
  useFilePreview.setState({ source })

/** 关闭预览并回到会话 */
export const closeFilePreview = () => useFilePreview.setState({ source: null })

// ---------- 类型判定（真实内容行为依据，不用假数据） ----------

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i
const SVG_EXT = /\.svg$/i
const PDF_EXT = /\.pdf$/i
// v9.7.1：真实 3D 模型格式（GLB/GLTF + Draco/KTX2 压缩、OBJ、STL —— ModelViewer3D 渲染）
const MODEL3D_EXT = /\.(glb|gltf|obj|stl)$/i

const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|ecmascript|x-yaml|x-sh|toml\+json))/i
const TEXT_EXT =
 /\.(txt|md|markdown|json|jsonc|csv|tsv|log|yml|yaml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rb|rs|go|java|kt|kts|swift|c|h|cpp|hpp|cs|php|sh|bash|zsh|sql|lua|dart|vue|svelte|r|m|gradle|properties|gitignore|dockerfile)$/i

export type PreviewKind = 'image' | 'svg' | 'pdf' | 'html' | 'markdown' | 'code' | 'text' | 'model3d' | 'unsupported'

/** 由名字 + MIME 判定预览类型（与真实读取行为一致） */
export const detectPreviewKind = (name: string, mime?: string): PreviewKind => {
  const lower = name.toLowerCase()
  // v9.7.1：3D 模型优先于通用二进制判定 —— 打开即进真查看器（非假装支持）
  if (MODEL3D_EXT.test(lower)) {
    return 'model3d'
  }
  if (SVG_EXT.test(lower)) {
    return 'svg'
  }
  if (PDF_EXT.test(lower) || mime === 'application/pdf') {
    return 'pdf'
  }
  if (/\.(html?|htm)$/.test(lower)) {
    return 'html'
  }
  if (/\.(md|markdown)$/.test(lower)) {
    return 'markdown'
  }
  if (IMAGE_EXT.test(lower) || (mime ?? '').startsWith('image/')) {
    return 'image'
  }
  if ((mime && TEXT_MIME.test(mime)) || TEXT_EXT.test(lower)) {
    // 文本里再细分：已知代码扩展 → code（Prism 高亮）；纯 txt/log → text
    if (/\.(txt|log|ini|cfg|conf|env|properties)$/i.test(lower)) {
      return 'text'
    }
    return 'code'
  }
  if (mime?.startsWith('text/')) {
    return 'text'
  }
  return 'unsupported'
}

/** 文本预览的安全上限（2MB；超出只提示，不卡界面） */
export const PREVIEW_TEXT_LIMIT = 2_000_000

/** v9.7.1：3D 模型的字节上限（64MB —— 超大模型直接如实提示，不卡死渲染） */
export const PREVIEW_MODEL_LIMIT = 64 * 1024 * 1024

// ---------- v9.7.4：眼睛统一入口（恢复原版打开方式） ----------

/**
 * v9.7.4 · 用户指令：按下「眼睛」不再进新做的弹窗预览系统，恢复原版打开方式 ——
 * - HTML / SVG → 原版 Canvas 画布（ArtifactsPanel，v9.5.1 起的原版查看器）：
 *   allow-scripts 沙盒让页面真正运行（交互 / 动效 / 脚本全部活着），
 *   且带原版全套能力 —— Preview / Edit / Code 三标签、版本链、行级 Diff、AI 修订；
 * - 其余类型（图片 / PDF / 代码 / Markdown / 3D 模型）→ File Preview 弹窗
 *   （这些类型从未有过旧打开路径，弹窗即真实内容查看）；
 * - Artifacts 插件停用或内容读取失败时如实回落弹窗，绝不留死按钮。
 *
 * entry：面板入口标识（同一 entry 再次点击 = 原版收起行为，与代码块 Preview 按钮一致）。
 */
export const openFileView = async (source: FilePreviewSource & { entry?: string }): Promise<void> => {
  const kind = detectPreviewKind(source.name, source.mime)
  const bytes = source.size ?? source.file?.size ?? source.text?.length ?? 0
  if (
    (kind === 'html' || kind === 'svg') &&
    isPluginEnabled('plugin-artifacts') &&
    bytes <= PREVIEW_TEXT_LIMIT
  ) {
    // 解析真实文本：text 直取；本地 File 按字节读取；blobUrl 拉取原件
    let code: string | null = source.text ?? null
    if (code === null && source.file) {
      code = await source.file.slice(0, PREVIEW_TEXT_LIMIT).text().catch(() => null)
    } else if (code === null && source.blobUrl) {
      code = await fetch(source.blobUrl)
        .then((response) => response.text())
        .catch(() => null)
    }
    if (code !== null && code.trim().length > 0) {
      openArtifact(source.entry ?? `file-${source.name}-${code.length}`, {
        kind,
        language: source.language || getExtension(source.name) || kind,
        code,
      })
      return
    }
  }
  openFilePreview(source)
}
