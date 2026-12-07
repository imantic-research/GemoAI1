/**
 * Agent Trace — shared presentation helpers.
 *
 * v1.21.0（user spec Part 2 root-repair）: STAGE_LABEL_KEY removed — stage rows
 * are no longer rendered from stage ids; the timeline maps REAL operations via
 * services/chat/activity.ts. TOOL_NAME_KEY stays only as the display-name map
 * for plan-card suggestions and subagent step fallbacks (discovery tools now
 * use neutral human phrasing — never "Search Tools" / "List Tools").
 */
import type { TranslationKey } from '../../../i18n/index.js'
import type {
  AgentReason,
  AgentToolName,
} from '../../../services/agent/types.js'
import { REASON_PRESENTATION } from '../../../services/agent/types.js'
import { useSettings } from '../../../services/settings.js'
import { CircleCheckIcon, CircleIcon, CircleXIcon } from 'lucide-react'

import { Diamond } from '@/components/ui/diamond.js'

/** 工具名 → 展示文案 key（内置 + 插件工具；插件工具缺省走 agentToolPlugin；
 *  v9.7.0 扩展工具复用集成中心的 label key —— 单一翻译源，不再造重复键）
 *  （逐字自旧 AgentCards 模块迁移） */
export const TOOL_NAME_KEY: Partial<Record<AgentToolName, TranslationKey>> = {
  web_search: 'agentToolWebSearch',
  read_link: 'agentToolReadLink',
  image_generate: 'agentToolImageGenerate',
  python_run: 'agentToolPythonRun',
  write_file: 'agentToolWriteFile',
  run_js: 'agentToolRunJs',
  list_project_files: 'agentToolListProjectFiles',
  read_project_file: 'agentToolReadProjectFile',
  web_download: 'agentToolWebDownload',
  delegate_task: 'agentToolDelegateTask',
  tool_search: 'agentToolSearchTools',
  tool_describe: 'agentToolDescribeTool',
  tool_list_available: 'agentToolListTools',
  // ---------- v9.7.0 扩展工具（复用集成中心 label key） ----------
  edit_file: 'integrationToolEditFile',
  delete_file: 'integrationToolDeleteFile',
  move_file: 'integrationToolMoveFile',
  copy_file: 'integrationToolCopyFile',
  create_directory: 'integrationToolCreateDirectory',
  file_metadata: 'integrationToolFileMetadata',
  // ---------- v1.16.0 ZIP 检查 ----------
  zip_inspect: 'toolZipInspect',
  search_files: 'integrationToolSearchFiles',
  apply_patch: 'integrationToolApplyPatch',
  code_analysis: 'integrationToolCodeAnalysis',
  run_tests: 'integrationToolRunTests',
  image_edit: 'integrationToolImageEdit',
  image_analyze: 'integrationToolImageAnalyze',
  image_upscale: 'integrationToolImageUpscale',
  image_variation: 'integrationToolImageVariation',
  image_export: 'integrationToolImageExport',
  gif_generate: 'integrationToolGifGenerate',
  gif_assemble: 'integrationToolGifAssemble',
  gif_extract_frames: 'integrationToolGifExtractFrames',
  gif_edit: 'integrationToolGifEdit',
  gif_optimize: 'integrationToolGifOptimize',
  gif_preview: 'integrationToolGifPreview',
  gif_export: 'integrationToolGifExport',
  memory_save: 'integrationToolMemorySave',
  memory_search: 'integrationToolMemorySearch',
  compact_context: 'integrationToolCompactContext',
  api_request: 'integrationToolApiRequest',
  // ---------- v9.7.2 ----------
  preview_run: 'integrationToolPreviewRun',
  semantic_search: 'integrationToolSemanticSearch',
  // ---------- v9.7.3 自我进化 ----------
  skill_save: 'agentToolSkillSave',
  skill_list: 'agentToolSkillList',
  github_search: 'agentToolGithubSearch',
  github_read_file: 'agentToolGithubReadFile',
  gdrive_search: 'agentToolGdriveSearch',
  gdrive_read_file: 'agentToolGdriveReadFile',
  gmail_search: 'agentToolGmailSearch',
  gmail_read: 'agentToolGmailRead',
  notion_search: 'agentToolNotionSearch',
  onedrive_search: 'agentToolOnedriveSearch',
  onedrive_read: 'agentToolOnedriveRead',
  slack_search: 'agentToolSlackSearch',
}

export const toolNameKey = (tool: AgentToolName) => TOOL_NAME_KEY[tool] ?? 'agentToolPlugin'

/** v9.7.3：工具展示名 —— 有翻译用翻译，未知工具把下划线换空格
 * （绝不把 image_generate 这类系统内部名直接露给用户）（逐字迁移）
 * v1.21.0：仍被计划卡（AgentTracePlan）与子智能体步骤回退标签使用；
 * 时间线本体已改走 activity.ts 的真实操作映射（不再有裸工具名行）。 */
export const toolDisplayLabel = (tool: string, t: (key: TranslationKey) => string) => {
  const key = TOOL_NAME_KEY[tool as AgentToolName]
  return key ? t(key) : tool.replace(/_/g, ' ')
}

/** 未知 / 越界状态安全回退（旧 as 强转修复的逐字迁移 —— 一次脏数据
 *  不能再炸整条消息树） */
export const toReasonSafe = (status: string): AgentReason =>
  (REASON_PRESENTATION[status as AgentReason] ? (status as AgentReason) : 'aborted')

/** 失败/中止原因标签（v9.6.3）：跟随界面语言 —— 英文界面只出英文，
 *  中文界面只出中文，不再叠加阿拉伯语。（逐字迁移） */
export const useReasonLabel = (): ((reason: AgentReason) => string) => {
  const locale = useSettings((state) => state.locale)
  return (reason: AgentReason) =>
    locale === 'zh-CN' ? REASON_PRESENTATION[reason].zh : REASON_PRESENTATION[reason].en
}

export const formatDuration = (startedAt: number, endedAt?: number) => {
  const seconds = Math.max(1, Math.round(((endedAt ?? Date.now()) - startedAt) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** Trace 行状态图标：running / done / error / pending 的统一图标语言。
 *  v1.4.0（用户命令）：running = Diamond（时间线上任何开工单元的统一信号），
 *  传 `since`（真实开始时间）即启用三色时钟 —— 任务越长颜色越深（琥珀 → 玫红）。 */
export const TraceStatusIcon = ({
  status,
  since,
}: {
  status: 'running' | 'done' | 'error' | 'pending'
  /** 该单元的真实 startedAt —— 提供 → Diamond 三色进度生效 */
  since?: number
}) => (
  <>
    {status === 'running' ? (
      <Diamond since={since} />
    ) : status === 'done' ? (
      <CircleCheckIcon />
    ) : status === 'error' ? (
      <CircleXIcon />
    ) : (
      <CircleIcon />
    )}
  </>
)

/**
 * FlowDoneDot — v1.15.0（用户命令「补全时写简单的话，别再完成图标」）：
 * 折叠头完成态的安静圆点。旧实现完成后在 «Thought / Done» 旁边放一个
 * 圆圈对勾（「completion icon」）—— 用户明确不要；时间线内部每一行的
 * 功能图标（搜索 / 工具对勾 / 失败叉）保持原样不动。
 */
export const FlowDoneDot = () => (
  <span
    aria-hidden
    className="inline-block size-1.5 rounded-full bg-muted-foreground/40"
  />
)

// ---------- 彩色统一 Diff（逐字迁移自旧 DiffDetail，配色改走 Tailwind 令牌） ----------

export const looksLikeDiff = (text: string): boolean => {
  const lines = text.split('\n').filter((line) => line.length > 0)
  if (lines.some((line) => /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(line.trim()))) {
    return true
  }
  const marked = lines.filter((line) => /^[+-]\S/.test(line) || line.startsWith('+ ') || line.startsWith('- '))
  return marked.length >= 2
}

/** 彩色统一 Diff：@@ 头（品牌色）/ + 行（绿）/ − 行（红）/ 省略号（弱化）；普通文本回落 pre */
export const DiffDetail = ({ text }: { text: string }) => {
  if (!looksLikeDiff(text)) {
    return (
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-break-word font-mono text-xs leading-relaxed text-muted-foreground">
        {text}
      </pre>
    )
  }
  const lines = text.split('\n')
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap wrap-break-word font-mono text-xs leading-relaxed">
      {lines.map((line, index) => {
        const trimmed = line.trim()
        if (/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(trimmed)) {
          return (
            <span key={index} className="block text-primary/90">
              {line}
            </span>
          )
        }
        if (trimmed === '⋯' || line === '⋯') {
          return (
            <span key={index} className="block text-muted-foreground/50">
              {line}
            </span>
          )
        }
        if (line.startsWith('+')) {
          return (
            <span key={index} className="block text-green-600 dark:text-green-400">
              {line}
            </span>
          )
        }
        if (line.startsWith('-')) {
          return (
            <span key={index} className="block text-destructive/90">
              {line}
            </span>
          )
        }
        return (
          <span key={index} className="block text-muted-foreground">
            {line}
          </span>
        )
      })}
    </pre>
  )
}
