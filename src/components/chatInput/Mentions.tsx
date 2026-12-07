/**
 * @ 工具系统（v9.6.4 · Tools Palette —— v1.22.3 起纯色快显面板）：
 * - 输入 @ 即弹出工具面板（Image / GIF / Deep Research / 3D 四件套）；
 * - v1.22.3（用户命令「زيل ضبابيه」）：Cloud Blur Reveal 整体退役 —— 玻璃底、
 *   backdrop-blur、模糊关键帧全部移除；开启 160ms 淡入 + 升 6px，关闭 120ms 反向；
 * - 选中后：@ 与筛选文字从输入框删除，不把工具名写进正文 ——
 *   由 Composer 在模型名旁渲染彩色 Chip（见 ChatInput 的 ActiveToolChip）；
 * - 发送时 store 从草稿读取工具并注入对应管线令牌（用户不可见，见 store.ts）；
 * - v1.41.0（用户命令）：Apps & Plugins 工具与其浮层整体移除 —— 工具面板不再有
 *   @plugin 项，应用连接系统从设计里退役（Skills Center 已是纯技能视图）。
 * - 模式选择已迁往侧栏（v1.22.3 · mبدل الوضع المحذوف في v1.53.0，ChatGPT 同款）。
 * 手动输入 @image / @deepresearch 等旧令牌仍被 store 识别（高级用户路径，镜像层照样着色）。
 * 技术路线：textarea 原生编辑（光标 / 选区 / 撤销 / 粘贴全部保真）+
 * 同版式镜像层做着色 —— 不引入 contenteditable，不丢任何原生能力。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
// v1.44.0（用户命令 «جيب نفس ايقونات لي موجود في صفحه welcom in chat تبع Manus»）：
// + 菜单 / @ 面板 / 工具 Chip 的图标一律改用 lucide-react 图标库 ——
// 与欢迎页能力卡同一家族（Telescope 研究卡同款），绝不自绘 SVG。
import { Box, ImagePlay, ImagePlus, ListChecks, Telescope, Upload, type LucideIcon } from 'lucide-react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { anchoredFloatingStyle, useAnchoredPosition, useDismiss } from '../base/anchored.js'
import type { ComposerToolId } from '../../services/chat/mentionTypes.js'
import styles from './Mentions.module.css'

// ---------- Composer 工具（四件套：用户 2026 规格） ----------

export type { ComposerToolId }

export type ComposerTool = {
  id: ComposerToolId
  /** 匹配用 token（@ 后的筛选词） */
  token: string
  nameKey: TranslationKey
  descKey: TranslationKey
  /** 工具品牌色（Chip 文字 / 图标 / 镜像标记同源） */
  color: string
  /** 图标盒底色（浅色主题，类内 ti_* 再配深色主题） */
  iconBg: string
  /** 发送时注入的管线令牌（plugins 只开浮层，不注入） */
  sendToken: string | null
  /** v1.44.0：图标一律来自 lucide-react（欢迎页同一家族） */
  Icon: LucideIcon
}

/** 图标 = lucide-react（与欢迎页同一图标库；每工具固定品牌色 + 浅色图标底）。 */
export const COMPOSER_TOOLS: Record<ComposerToolId, ComposerTool> = {
  image: {
    id: 'image',
    token: 'image',
    nameKey: 'toolNameImage',
    descKey: 'toolDescImage',
    color: '#6558D9',
    iconBg: '#E9E7FF',
    sendToken: '@image',
    Icon: ImagePlus,
  },
  gif: {
    id: 'gif',
    token: 'gif',
    nameKey: 'toolNameGif',
    descKey: 'toolDescGif',
    color: '#D64D91',
    iconBg: '#FCE8F2',
    sendToken: '@gif',
    Icon: ImagePlay,
  },
  deepresearch: {
    id: 'deepresearch',
    token: 'deepresearch',
    nameKey: 'toolNameDeepResearch',
    descKey: 'toolDescDeepResearch',
    color: '#2789D5',
    iconBg: '#E2F2FF',
    sendToken: '@deepresearch',
    Icon: Telescope,
  },
  '3d': {
    id: '3d',
    token: '3d',
    nameKey: 'toolName3D',
    descKey: 'toolDesc3D',
    color: '#0d9488',
    iconBg: '#D8F5EF',
    sendToken: '@3d',
    Icon: Box,
  },
  // v1.58.0（用户命令 «لي تفعل تبع plan ليش اختفت»）：Plan 回归 @ 面板 ——
  // 与 legacy mentionColorOf('@plan') 同色系（绿），发送时注入 @plan 令牌，
  // store 的 planRequested → request.plan → agentPipeline + 计划审批卡全链路接通。
  plan: {
    id: 'plan',
    token: 'plan',
    nameKey: 'toolNamePlan',
    descKey: 'toolDescPlan',
    color: '#16a34a',
    iconBg: '#DCFCE7',
    sendToken: '@plan',
    Icon: ListChecks,
  },
}

// v1.41.0（用户命令）：四件套 —— Apps & Plugins 工具整体移除
// v1.58.0：+ Plan（用户命令回归）
export const COMPOSER_TOOL_LIST: ComposerTool[] = [
  COMPOSER_TOOLS.image,
  COMPOSER_TOOLS.gif,
  COMPOSER_TOOLS.deepresearch,
  COMPOSER_TOOLS['3d'],
  COMPOSER_TOOLS.plan,
]

/** 工具图标（lucide 着色描线，palette / chip 共用） */
export const ToolGlyph = ({ id, size = 20 }: { id: ComposerToolId; size?: number }) => {
  const Icon = COMPOSER_TOOLS[id].Icon
  return <Icon size={size} strokeWidth={1.6} aria-hidden />
}

// ---------- + زر القائمة المنبثقة (v1.22.1 · Plus Tools Popover) ----------

/**
 * v1.22.1（用户规格 Part 1）：+ 按钮的 Tools Popover。
 * v1.22.3 修复（用户命令「صلح مكان فتحها بي دقه」）：外部锚点 ref 直通定位钩子 ——
 * 旧实现钩子的内部 anchorRef 从未绑定到 + 按钮，position 恒为 null，浮层
 * 落在 body 静态位置（视口左下角）而不是按钮上方。现在 anchored 钩子支持
 * 外部 anchor，贴按钮上缘精确对齐；同时按用户命令移除全部模糊（纯色浮层）。
 * 动画：开启 160ms（淡入 + 升 6px，无模糊），关闭 120ms 反向；
 * 键盘 ↑↓/Enter/Esc；点击外部关闭；prefers-reduced-motion 停帧。
 */

/** Upload 的 lucide 图标（上传 —— 与工具图标同一库同一语言） */
const UPLOAD_ICON = Upload

export const PlusToolsPopover = ({
  anchor,
  box,
  closing = false,
  onUpload,
  onSelectTool,
  onClose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>
  /** v1.55.0（用户规格）：输入框本体 —— 菜单与它同宽、同左缘，紧贴其上缘 */
  box?: React.RefObject<HTMLElement | null>
  closing?: boolean
  onUpload: () => void
  onSelectTool: (tool: ComposerTool) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const [activeIndex, setActiveIndex] = useState(0)
  // v1.22.3：外部锚点（+ 按钮的 ref）直通钩子 —— 旧实现的内部 anchorRef 无人绑定，
  // position 恒为 null，浮层掉到 body 静态位置（用户拍下的「开错位置」根因）。
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(
    true,
    {
      anchor,
      side: 'top',
      align: 'start',
      offset: 8,
      maxHeight: 380,
      minSpace: 220,
      matchAnchorWidth: true,
      widthFrom: box,
    }
  )
  useDismiss(true, [anchor, floatingRef], onClose, { captureEscape: true })

  // 打开即接管键盘（↑↓/Enter/Esc 在容器上处理）；不夺走滚动位置。
  // floatingRef 稳定，只在挂载时聚焦一次。
  const focusOnMount = useRef<() => void>(() => {})
  focusOnMount.current = () => floatingRef.current?.focus({ preventScroll: true })
  useEffect(() => {
    focusOnMount.current()
  }, [])

  const rows = useMemo(
    () => [
      {
        id: 'upload' as const,
        name: t('uploadFile'),
        desc: t('plusToolUploadDesc'),
        color: '#C2410C',
        iconBg: '#FFE9DB',
        Icon: UPLOAD_ICON,
      },
      ...COMPOSER_TOOL_LIST.map((tool) => ({
        id: tool.id as ComposerToolId | 'upload',
        name: t(tool.nameKey),
        desc: t(tool.descKey),
        color: tool.color,
        iconBg: tool.iconBg,
        Icon: tool.Icon,
      })),
    ],
    [t]
  )
  const select = (index: number) => {
    const row = rows[index]
    if (!row) {
      return
    }
    if (row.id === 'upload') {
      onUpload()
    } else {
      onSelectTool(COMPOSER_TOOLS[row.id as ComposerToolId])
    }
    onClose()
  }
  return createPortal(
    <div
      ref={floatingRef as React.RefObject<HTMLDivElement>}
      className={clsx(styles.palette, closing && styles.paletteClosing)}
      style={anchoredFloatingStyle(position)}
      role="listbox"
      aria-label={t('plusToolsLabel')}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex((index) => (index + 1) % rows.length)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex((index) => (index - 1 + rows.length) % rows.length)
        } else if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          select(activeIndex)
        }
      }}
    >
      {rows.map((row, index) => (
        <button
          key={row.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={clsx(styles.toolRow, index === activeIndex && styles.toolRowActive)}
          style={{ animationDelay: `${40 + index * 28}ms` }}
          onMouseEnter={() => setActiveIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => select(index)}
        >
          {/* v1.44.0：图标盒与 @ 面板同一体系，图标取自 lucide（欢迎页同一家族） */}
          <span className={clsx(styles.toolIcon, styles[`ti_${row.id}`])} style={{ color: row.color }}>
            <row.Icon size={20} strokeWidth={1.6} aria-hidden />
          </span>
          <span className={styles.toolText}>
            <span className={styles.toolName}>{row.name}</span>
            <span className={styles.toolDesc}>{row.desc}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body
  )
}

// ---------- @ 触发与筛选 ----------

/** 光标前的未闭合指令：@image / @deep…（任意位置触发 —— 面板贴光标上方） */
export type MentionState = {
  query: string
  /** 指令片段（含 @）在全文中的起点 */
  start: number
  /** 指令片段结束 = 当前光标 */
  end: number
} | null

export const readMentionState = (text: string, caret: number): MentionState => {
  if (caret === 0) {
    return null
  }
  const before = text.slice(0, caret)
  const match = /@([a-zA-Z]*)$/.exec(before)
  if (!match) {
    return null
  }
  return { query: match[1].toLowerCase(), start: caret - match[1].length - 1, end: caret }
}

/** 工具过滤：前缀优先，其次包含（仅四件套 —— Browser/Agent 属于引擎自动能力，不进面板） */
export const filterTools = (query: string): ComposerTool[] => {
  if (!query) {
    return COMPOSER_TOOL_LIST
  }
  const starts = COMPOSER_TOOL_LIST.filter((tool) => tool.token.startsWith(query))
  const includes = COMPOSER_TOOL_LIST.filter(
    (tool) => !tool.token.startsWith(query) && tool.token.includes(query)
  )
  return [...starts, ...includes]
}

// ---------- 镜像层渲染（Inline 高亮） ----------
// v1.45.0：mention / url / email 统一分词迁往 utils/textChips.tsx（parseTextChips）——
// 镜像层与已发送气泡共用一套分词器；mention 色映射保留在此（Composer 工具品牌色真源）。

/** 手动 @token → 品牌色（面板五件套优先，未知令牌回退品牌蓝） */
export const mentionColorOf = (token: string): string => {
  const tool = COMPOSER_TOOL_LIST.find((item) => `@${item.token}` === token.toLowerCase())
  if (tool) {
    return tool.color
  }
  const legacy: Record<string, string> = {
    '@plan': '#22c55e',
    '@tools': '#f59e0b',
    '@agent': '#3964fe',
    '@research': '#2789D5',
    '@web': '#2789D5',
    '@img': '#6558D9',
    '@plugin': '#24965C',
  }
  return legacy[token.toLowerCase()] ?? '#3964fe'
}

// ---------- 工具面板（Tools Palette —— Cloud Blur Reveal） ----------

/**
 * 云雾揭示面板（v9.6.4 用户规格）：
 * - 320px 宽 / 17px 圆角 / 玻璃底 + backdrop-blur(18px) / 细边框 + 柔和环影；
 * - 开启 240ms：升起 8px + 模糊 10→0 + 缩放 0.98→1，行内容 28ms 阶梯浮现；
 * - 关闭 170ms：反向模糊 + 轻微下移（由父级 closing 驱动，面板本体不重排）；
 * - 行：42px 彩色图标盒 + 工具名 + 一行描述；Hover 平静过渡，Selected 清晰轻量；
 * - 键盘 ↑↓ / Enter / Tab / Esc；点击面板外关闭；无搜索条、无脚注、无快捷键提示。
 */
export const ToolsPalette = ({
  tools,
  activeIndex,
  position,
  closing = false,
  onHover,
  onSelect,
  onClose,
}: {
  tools: ComposerTool[]
  activeIndex: number
  position: { bottom: number; left: number; width?: number } | null
  closing?: boolean
  onHover: (index: number) => void
  onSelect: (tool: ComposerTool) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const paletteRef = useRef<HTMLDivElement>(null)
  useDismiss(true, [paletteRef], onClose, { captureEscape: false })
  if (position === null || tools.length === 0) {
    return null
  }
  return createPortal(
    <div
      ref={paletteRef}
      className={clsx(styles.palette, closing && styles.paletteClosing)}
      style={{ left: position.left, bottom: position.bottom, width: position.width }}
      role="listbox"
      aria-label="@"
    >
      {tools.map((tool, index) => (
        <button
          key={tool.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={clsx(styles.toolRow, index === activeIndex && styles.toolRowActive)}
          style={{ animationDelay: `${40 + index * 28}ms` }}
          onMouseEnter={() => onHover(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(tool)}
        >
          <span className={clsx(styles.toolIcon, styles[`ti_${tool.id}`])} style={{ color: tool.color }}>
            <ToolGlyph id={tool.id} />
          </span>
          <span className={styles.toolText}>
            <span className={styles.toolName}>{t(tool.nameKey)}</span>
            <span className={styles.toolDesc}>{t(tool.descKey)}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body
  )
}

// ---------- 面板键盘导航钩子 ----------

/** 面板键盘导航钩子：返回 [activeIndex, setActiveIndex]；工具变化时归零 */
export const useMentionIndex = (toolCount: number): [number, (index: number) => void] => {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    setIndex(0)
  }, [toolCount])
  const clamp = (next: number) => setIndex(Math.max(0, Math.min(toolCount - 1, next)))
  return [Math.min(index, Math.max(0, toolCount - 1)), clamp]
}
