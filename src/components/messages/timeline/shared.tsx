import type { TranslationKey } from '../../../i18n/index.js'
import type { ToolRunReason, ToolName } from '../../../services/tools/types.js'
import { REASON_PRESENTATION } from '../../../services/tools/types.js'
import { formatDurationMs } from '../../../services/chat/activity.js'
import { useSettings } from '../../../services/settings.js'
import { CircleCheckIcon, CircleIcon, CircleXIcon } from '../../base/lucideMood.js'

import { Diamond } from '@/components/ui/diamond.js'

export const TOOL_NAME_KEY: Partial<Record<ToolName, TranslationKey>> = {
  web_search: 'toolNameWebSearch',
  web_open: 'toolNameWebOpen',
  // v2.13 — أسماء السجلات القديمة قبل التوحيد تبقى معروضة بملصقها الصحيح
  deepseek_web_search: 'toolNameWebSearch',
  deepseek_read_url: 'toolNameReadLink',
  read_link: 'toolNameReadLink',
  image_generate: 'toolNameImageGenerate',
  web_download: 'toolNameWebDownload',
  tool_search: 'toolNameSearchTools',
  tool_describe: 'toolNameDescribeTool',
  tool_list_available: 'toolNameListTools',
  skill_save: 'toolNameSkillSave',
  skill_list: 'toolNameSkillList',
}

export const toolNameKey = (tool: ToolName) => TOOL_NAME_KEY[tool] ?? 'toolNamePlugin'

export const toolDisplayLabel = (tool: string, t: (key: TranslationKey) => string) => {
  const key = TOOL_NAME_KEY[tool as ToolName]
  return key ? t(key) : tool.replace(/_/g, ' ')
}

export const toReasonSafe = (status: string): ToolRunReason =>
  (REASON_PRESENTATION[status as ToolRunReason] ? (status as ToolRunReason) : 'aborted')

export const useReasonLabel = (): ((reason: ToolRunReason) => string) => {
  const locale = useSettings((state) => state.locale)
  return (reason: ToolRunReason) =>
    locale === ('zh-CN' as string) ? REASON_PRESENTATION[reason].zh : REASON_PRESENTATION[reason].en
}

/** v0.8.0 — صياغة واحدة للمدد: تُمرَّر إلى formatDurationMs (activity.ts) بدل
 *  نسخة ثانية من نفس الحساب. الحد الأدنى ثانية واحدة كما كان. */
export const formatDuration = (startedAt: number, endedAt?: number) =>
  formatDurationMs(Math.max(1000, (endedAt ?? Date.now()) - startedAt))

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
