import type { TranslationKey } from '../../../i18n/index.js'
import type {
  AgentReason,
  AgentToolName,
} from '../../../services/agent/types.js'
import { REASON_PRESENTATION } from '../../../services/agent/types.js'
import { useSettings } from '../../../services/settings.js'
import { CircleCheckIcon, CircleIcon, CircleXIcon } from 'lucide-react'

import { Diamond } from '@/components/ui/diamond.js'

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
  edit_file: 'integrationToolEditFile',
  delete_file: 'integrationToolDeleteFile',
  move_file: 'integrationToolMoveFile',
  copy_file: 'integrationToolCopyFile',
  create_directory: 'integrationToolCreateDirectory',
  file_metadata: 'integrationToolFileMetadata',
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
  preview_run: 'integrationToolPreviewRun',
  semantic_search: 'integrationToolSemanticSearch',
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

export const toolDisplayLabel = (tool: string, t: (key: TranslationKey) => string) => {
  const key = TOOL_NAME_KEY[tool as AgentToolName]
  return key ? t(key) : tool.replace(/_/g, ' ')
}

export const toReasonSafe = (status: string): AgentReason =>
  (REASON_PRESENTATION[status as AgentReason] ? (status as AgentReason) : 'aborted')

export const useReasonLabel = (): ((reason: AgentReason) => string) => {
  const locale = useSettings((state) => state.locale)
  return (reason: AgentReason) =>
    locale === 'zh-CN' ? REASON_PRESENTATION[reason].zh : REASON_PRESENTATION[reason].en
}

export const formatDuration = (startedAt: number, endedAt?: number) => {
  const seconds = Math.max(1, Math.round(((endedAt ?? Date.now()) - startedAt) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export const TraceStatusIcon = ({
  status,
  since,
}: {
  status: 'running' | 'done' | 'error' | 'pending'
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

export const FlowDoneDot = () => (
  <span
    aria-hidden
    className="inline-block size-1.5 rounded-full bg-muted-foreground/40"
  />
)

export const looksLikeDiff = (text: string): boolean => {
  const lines = text.split('\n').filter((line) => line.length > 0)
  if (lines.some((line) => /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/.test(line.trim()))) {
    return true
  }
  const marked = lines.filter((line) => /^[+-]\S/.test(line) || line.startsWith('+ ') || line.startsWith('- '))
  return marked.length >= 2
}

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
