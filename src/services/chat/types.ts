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
  serverId: string | null
  name: string
  size: number
  isImage: boolean
  mimeType: string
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
  | import('../tools/types.js').AgentStepPart
  | import('../tools/types.js').ResearchStepPart
  | import('../tools/types.js').PlanStepPart
  | import('../tools/types.js').PluginAuthPart
  | import('../tools/types.js').AgentStagePart

export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

export type ReplyIntent = {
  plan?: boolean
  tools?: boolean
  image?: boolean
  gif?: boolean
  threeD?: boolean
}

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  model: ChatModel | null
  thinking?: boolean
  search?: boolean
  intent?: ReplyIntent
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
  /** v2.1 (C2) — هذا الرد نتج عن استئناف مهمة مقاطعة (checkpoint resume) */
  resumedAfterInterruption?: true
  autoResume?: true
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  mode?: 'chat' | 'agent' | 'auto'
  plan?: boolean
  agentId?: string
  messages: Message[]
  rootMessageId?: string | null
}

export type SessionSummary = Pick<
  Session,
  'id' | 'title' | 'createdAt' | 'updatedAt' | 'mode' | 'plan' | 'agentId'
>

export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  mode: session.mode,
  plan: session.plan,
  agentId: session.agentId,
})
