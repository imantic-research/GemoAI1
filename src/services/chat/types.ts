import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import type {
  ChatModel,
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

export type FileAttachment = {
  id: string
  /** Real provider file id, or null when the file is local-only (not uploaded). */
  serverId: string | null
  /** True when the file stays on this device and is never uploaded. */
  local?: true
  name: string
  size: number
  isImage: boolean
  mimeType: string
  width?: number
  height?: number
}

type MessageBranch = {
  parentId?: string | null
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  createdAt: number
  tools?: import('./mentionTypes.js').ComposerToolId[]
  /** v0.7.4 — مهارة مثبّتة من لوحة «/» أو «Try skill» عند الإرسال. */
  skill?: { id: string; name: string }
}

export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  startedAt?: number
  endedAt?: number
  elapsedSeconds?: number
}

export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  isTemplate?: boolean
  isDelivery?: boolean
}

export type ImagePart = {
  type: 'image'
  image: {
    url: string
    prompt: string
  }
  startedAt?: number
  endedAt?: number
  failed?: boolean
  toolRef?: string
}

export type ReplyBlock =
  | ThinkingPart
  | TextPart
  | ImagePart
  | ServerToolBlock
  | import('../tools/types.js').ToolStepPart
  | import('../tools/types.js').ResearchProgressPart
  | import('../tools/types.js').ProcessStagePart

export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type ReplyIntent = {
  plan?: boolean
  tools?: boolean
}

/** Search mode chosen for this turn: quick single search vs full deep research. */
export type SearchMode = import('./mentions.js').SearchMode

/** Compact persisted record of the tool work done in one assistant turn. */
export type ToolTraceEntry = {
  tool: string
  status: 'done' | 'failed' | 'cancelled'
  summary: string
  startedAt: number
  durationMs?: number
}

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  model: ChatModel | null
  thinking?: boolean
  search?: boolean
  searchMode?: SearchMode
  intent?: ReplyIntent
  /** Compact tool work of this turn, kept for history and later model context. */
  toolTrace?: ToolTraceEntry[]
  requestSnapshot?: import('./requestSnapshot.js').RequestSnapshot
  latestReminder?: string
  prefix: boolean
  status: ReplyStatus
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  usage?: MessageUsage
  feedback?: 'up' | 'down'
  /** P2 — تحذيرات كاشف الادعاءات (ملفات/روابط/أفعال غير مثبتة) للعرض فقط */
  claimFlags?: { key: string; detail?: string }[]
  error?: {
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    retryable?: boolean
    serverType?: string
  }
  /** v2.1 (S2) — جولة استمرار جارية (finish_reason: length): الدور لم يكتمل بعد */
  continuing?: true
  /** v2.1 (C2) — هذا الرد استُكمل تلقائيًا بعد انقطاع التدفق عند إعادة الفتح */
  autoResume?: true
  /** Persisted visual chat separator emitted when session auto-compacts after every 10 exchanges */
  compacted?: {
    rounds: number
    summary?: string
    at: number
  }
  /** Persisted visual chat separator emitted when facts from this turn are saved to memory */
  memorySaved?: {
    count: number
    at: number
  }
  /** Optional persisted checkpoint divider allowing the user to restore the chat to this point */
  checkpoint?: {
    at: number
    label?: string
  }
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: Message[]
  rootMessageId?: string | null
}

export type SessionSummary = Pick<
  Session,
  'id' | 'title' | 'createdAt' | 'updatedAt'
>

export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
})
