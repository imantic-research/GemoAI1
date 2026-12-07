import clsx from 'clsx'
// v1.43.0（用户命令 «جيب ايقونات من مواقع او ايقونات مكتبات ما تعمل انت او ترسمها»）：
// 技能图标一律来自 lucide-react 图标库 —— 手绘 24 网格路径（SKILL_STYLE 旧表）
// 从根移除。同一图标语义映射（code-review→Code2 等），瓦片视觉语言不变。
import {
  Code2,
  Layers,
  GitBranch,
  Regex,
  SquareTerminal,
  Database,
  Languages,
  GraduationCap,
  ScrollText,
  WandSparkles,
  ChartColumnBig,
  AlignLeft,
  Terminal,
  Plane,
  MessageCircleQuestion,
  Lightbulb,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'
import type { ConnectionApp } from '../../services/integrations/appConnections.js'
import { APP_ICON_TONE, ConnectionAppIcon, type IconTone } from '../settings/connectionIcons.js'
import styles from './IconTile.module.css'

/**
 * 集成图标瓦片（v11 —— 全站统一「柔彩底 + 品牌色细线」图标语言，
 * 与输入框 @ 工具面板的 COMPOSER_TOOLS 瓦片同一家族）。
 * - App / MCP：品牌色细线徽记（见 settings/connectionIcons.tsx）；
 * - Skill：每技能一枚彩色徽记瓦片（24 网格精绘，几何对齐、语义明确）；
 * - 浅色主题 = 品牌色 13% 柔彩底 + 品牌色描线；深色主题 = 半透明色玻璃 + 提亮描线；
 * - 1px 内侧高光 + 极轻接触阴影（IconTile.module.css）；
 * - 尺寸统一（24 / 34 / 38 / 44 / 52），徽标随容器档位缩放。
 * 用于 Plugin Center、输入框插件芯片 —— 一个图标家族，绝不混搭。
 */

export type TileSize = 24 | 34 | 38 | 44 | 52

const DEFAULT_TONE: IconTone = { color: '#3964fe', inverted: '#94a7ff' }

/** 瓦片内联样式：注入浅 / 深两个主题的品牌色调 */
const tileVars = (tone: IconTone): React.CSSProperties =>
  ({
    '--tile-color': tone.color,
    '--tile-color-inverted': tone.inverted,
  }) as React.CSSProperties

/** 应用瓦片：官方服务徽记（Gmail / GitHub / Notion …） */
export const AppIconTile = ({ app, size = 38 }: { app: ConnectionApp; size?: TileSize }) => (
  <span
    className={clsx(styles.tile, styles[`tile_${size}`])}
    style={tileVars(APP_ICON_TONE[app] ?? DEFAULT_TONE)}
    aria-hidden
  >
    <ConnectionAppIcon app={app} />
  </span>
)

// ---------- MCP 服务器品牌瓦片（目录 + 自定义） ----------

/** MCP 服务品牌简绘（官方形状的细线重绘，保留品牌色） */
const McpGlyph = ({ id, name }: { id?: string; name: string }) => {
  const key = (id ?? name).toLowerCase()
  if (key.includes('github')) {
    return <ConnectionAppIcon app="github" />
  }
  if (key.includes('context7')) {
    // Context7 官方标识：粗「7」+ 青色短划（渐变描边简化为单色 + 辅色，保持识别度）
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
        <path
          d="M7.5 6.8h9.1c-.2 4.6-1.9 7.9-4.9 9.8"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M13.5 11.4h2.8" stroke="#2dd4bf" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    )
  }
  if (key.includes('deepwiki')) {
    // DeepWiki：摊开的书页（Wiki 气质的清晰线译）
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
        <path
          d="M12 6.5C10 5.1 7.2 4.7 4.2 5.5v11.8c3-.8 5.8-.4 7.8 1.1 2-1.5 4.8-1.9 7.8-1.1V5.5c-3-.8-5.8-.4-7.8 1zM12 6.5v11.9"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (key.includes('microsoft') || key.includes('learn')) {
    // Microsoft Learn：官方四格改为描线（与细线家族统一，四色保留）
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
        <rect x="3.5" y="3.5" width="7.6" height="7.6" rx="1.7" stroke="#F25022" strokeWidth="1.5" />
        <rect x="12.9" y="3.5" width="7.6" height="7.6" rx="1.7" stroke="#7FBA00" strokeWidth="1.5" />
        <rect x="3.5" y="12.9" width="7.6" height="7.6" rx="1.7" stroke="#00A4EF" strokeWidth="1.5" />
        <rect x="12.9" y="12.9" width="7.6" height="7.6" rx="1.7" stroke="#FFB900" strokeWidth="1.5" />
      </svg>
    )
  }
  if (key.includes('cloudflare')) {
    // Cloudflare：官方橙色云 + 双横划（简化保真）
    return (
      <svg viewBox="0 0 24 24" width={19} height={19} fill="none" aria-hidden>
        <path
          d="M17.6 19H9.1a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path d="M8.4 13.2h3.3M8.4 16.4h7.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (key.includes('zapier')) {
    // Zapier：官方八角星芒（asterisk 的线译）
    return (
      <svg viewBox="0 0 24 24" width={19} height={19} fill="none" aria-hidden>
        <path
          d="M12 3.3v17.4M3.3 12h17.4M6 6l12 12M18 6 6 18"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (key.includes('hugging')) {
    return <ConnectionAppIcon app="huggingface" />
  }
  if (key.includes('firecrawl')) {
    // Firecrawl：火苗 + 内焰（克制的单色线译）
    return (
      <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
        <path
          d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  // 未识别的自定义 MCP 服务器：中性的「服务器栈」徽记（品牌蓝）
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" aria-hidden>
      <rect x="3.4" y="4.3" width="17.2" height="6.3" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <rect x="3.4" y="13.4" width="17.2" height="6.3" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M6.7 7.45h.01M6.7 16.55h.01"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** MCP 品牌色调（与 McpGlyph 的分支一一对应） */
const MCP_TONE = (id?: string, name?: string): IconTone => {
  const key = (id ?? name ?? '').toLowerCase()
  if (key.includes('github')) {
    return APP_ICON_TONE.github
  }
  if (key.includes('context7')) {
    return { color: '#17181D', inverted: '#E7E9EE' }
  }
  if (key.includes('deepwiki')) {
    return { color: '#2563EB', inverted: '#7CA9F8' }
  }
  if (key.includes('microsoft') || key.includes('learn')) {
    return { color: '#0078D4', inverted: '#7CB9F2' }
  }
  if (key.includes('cloudflare')) {
    return { color: '#F6821F', inverted: '#FFA85C' }
  }
  if (key.includes('zapier')) {
    return { color: '#FF4F00', inverted: '#FF8A5C' }
  }
  if (key.includes('hugging')) {
    return APP_ICON_TONE.huggingface
  }
  if (key.includes('firecrawl')) {
    return { color: '#F59E0B', inverted: '#FBBF24' }
  }
  return DEFAULT_TONE
}

/** MCP 服务器瓦片：按名称匹配品牌简绘 */
export const McpIconTile = ({
  id,
  name,
  size = 38,
}: {
  id?: string
  name: string
  size?: TileSize
}) => (
  <span
    className={clsx(styles.tile, styles[`tile_${size}`])}
    style={tileVars(MCP_TONE(id, name))}
    aria-hidden
  >
    <McpGlyph id={id} name={name} />
  </span>
)

// ---------- 技能瓦片（v1.43.0：图标全部来自 lucide-react，不再手绘） ----------

export type SkillGlyphId =
  | 'code-review'
  | 'fullstack'
  | 'git'
  | 'regex'
  | 'console'
  | 'sql'
  | 'translate'
  | 'english'
  | 'story'
  | 'prompt'
  | 'data'
  | 'concise'
  | 'linux'
  | 'travel'
  | 'socratic'
  | 'eli5'
  | 'generic'

/** 技能徽记规格：lucide 图标组件 + 技能品牌色（瓦片柔彩底逻辑不变） */
type SkillSpec = {
  color: string
  Icon: LucideIcon
}

const SKILL_STYLE: Record<SkillGlyphId, SkillSpec> = {
  'code-review': { color: '#22c55e', Icon: Code2 },
  fullstack: { color: '#3b82f6', Icon: Layers },
  git: { color: '#f97316', Icon: GitBranch },
  regex: { color: '#a855f7', Icon: Regex },
  console: { color: '#eab308', Icon: SquareTerminal },
  sql: { color: '#6366f1', Icon: Database },
  translate: { color: '#14b8a6', Icon: Languages },
  english: { color: '#0ea5e9', Icon: GraduationCap },
  story: { color: '#f43f5e', Icon: ScrollText },
  prompt: { color: '#f59e0b', Icon: WandSparkles },
  data: { color: '#06b6d4', Icon: ChartColumnBig },
  concise: { color: '#64748b', Icon: AlignLeft },
  linux: { color: '#facc15', Icon: Terminal },
  travel: { color: '#38bdf8', Icon: Plane },
  socratic: { color: '#8b5cf6', Icon: MessageCircleQuestion },
  eli5: { color: '#4ade80', Icon: Lightbulb },
  generic: { color: '#94a3b8', Icon: Sparkles },
}

/** 技能瓦片：柔彩底 + lucide 图标（主题自适应；品牌色描线由 currentColor 承担） */
export const SkillIconTile = ({ glyph, size = 38 }: { glyph: SkillGlyphId; size?: TileSize }) => {
  const spec = SKILL_STYLE[glyph] ?? SKILL_STYLE.generic
  const { Icon } = spec
  return (
    <span
      className={clsx(styles.tile, styles[`tile_${size}`])}
      style={tileVars({ color: spec.color, inverted: `color-mix(in srgb, ${spec.color} 55%, #fff)` })}
      aria-hidden
    >
      <Icon size={20} strokeWidth={1.6} aria-hidden />
    </span>
  )
}

/** 技能 id → 徽记（新技能缺省走 generic） */
export const skillGlyphOf = (skillId: string): SkillGlyphId => {
  const map: Record<string, SkillGlyphId> = {
    'skill-code-review': 'code-review',
    'skill-fullstack-engineer': 'fullstack',
    'skill-git-commit': 'git',
    'skill-regex-wizard': 'regex',
    'skill-js-console': 'console',
    'skill-sql-expert': 'sql',
    'skill-translator': 'translate',
    'skill-english-improver': 'english',
    'skill-storyteller': 'story',
    'skill-prompt-enhancer': 'prompt',
    'skill-data-analyst': 'data',
    'skill-concise-mode': 'concise',
    'skill-linux-terminal': 'linux',
    'skill-travel-guide': 'travel',
    'skill-socratic-tutor': 'socratic',
    'skill-eli5-explainer': 'eli5',
  }
  return map[skillId] ?? 'generic'
}
