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

/**
 * 消息附件。id 是本地标识（IndexedDB files 表的主键，原件按它存储，所有引用同一 id 的消息共用一份），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * serverId 是 Files API 返回的 file_id，导入的数据或尚未上传成功的文件为 null，发送前补传。
 */
export type FileAttachment = {
  id: string
  serverId: string | null
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  createdAt: number
  /** v1.45.0 Text Chips：本轮显式选用的 Composer 工具（@image / @gif / + 菜单 /
   *  @deepresearch / @3d）—— 发送时快照；气泡以半透明彩色徽章复现（用户一眼认出
   *  已发送），API 正文不含这些令牌（发送前已剥离） */
  tools?: import('./mentionTypes.js').ComposerToolId[]
}

/** 思考块：thinking_delta 累积，签名随 signature_delta 到达；历史轮次的思考服务端会丢弃，不回传 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** content_block_start 的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** content_block_stop（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 文本块：text_delta 累积，citations_delta 追加引用 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
  /** 文件交付块（write_file / web_download 的产物）：不进入聊天正文，只进交付面板。 */
  isDelivery?: boolean
}

/** 图片块：图像模型生成；生成中 url 为空，结束后写入结果地址 */
export type ImagePart = {
  type: 'image'
  image: {
    url: string
    prompt: string
  }
  startedAt?: number
  endedAt?: number
  /** 生成失败（展示错误态，不重试自动） */
  failed?: boolean
  /** v1.49.0：agent 工具（image_generate）预置占位画布的回填键 —— 完成后按它
   *  原位回填，不追加新卡；并行批里每张画布有自己的键，绝不串位 */
  toolRef?: string
}

/** 服务端工具调用与结果块按协议原样保存；历史请求只回传 read_link 调用与结果 */
export type ReplyBlock =
  | ThinkingPart
  | TextPart
  | ImagePart
  | ServerToolBlock
  | import('../agent/types.js').AgentStepPart
  | import('../agent/types.js').ResearchStepPart
  | import('../agent/types.js').PlanStepPart
  | import('../agent/types.js').PluginAuthPart
  | import('../agent/types.js').AgentStagePart

/**
 * pending：已发出请求，还没收到事件；streaming：正在接收；
 * done：收到 message_stop；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

/** v1.6.0 本轮意图快照（随回答持久化）：regenerate / retry 沿用，不再静默降级为普通对话 */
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
  /** 未记录模型时为 null，续写使用当前默认模型。 */
  model: ChatModel | null
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否声明 deepseek_web_search；关闭时仍声明 deepseek_read_url */
  search?: boolean
  /** v1.6.0：本轮显式意图（@plan/@tools/@image/@gif/@3d），regenerate / retry 沿用 */
  intent?: ReplyIntent
  /**
   * v1.18.4 Request & Thinking Integrity：عقد الطلب الموحّد لحظة الإرسال —
   * مزوّد/موديل/تفكير/جهد الرسالة نفسها (لا الإعدادات الحية أثناء البث)。
   * الرسائل القديمة (v1.18.3-) بلا snapshot تُشتق لها لققة توافق عبر
   * deriveSnapshotFromMessage (سياسة صريحة في requestSnapshot.ts) — لا تُهاجر قسرًا.
   */
  requestSnapshot?: import('./requestSnapshot.js').RequestSnapshot
  /** 本轮请求的系统信息快照；各回答版本独立保存，续写沿用。历史消息中缺省的快照保持为空。 */
  latestReminder?: string
  /** 是否允许作为续写前缀；仍需满足回复状态与内容限制。 */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /** 最近一次请求的用量，续写后更新 */
  usage?: MessageUsage
  /** 本地对回答的评价（👍/👎）；仅本机保存，不随归档导出 */
  feedback?: 'up' | 'down'
  error?: {
    /** upload：发送前补传附件失败，请求没有发出 */
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    /** 仅 upload：重新上传是否可能成功（网络、限流、服务端繁忙）；过大、格式不支持为 false */
    retryable?: boolean
    /** v1.48.5（服务商错误与 Firebase 会话错误分离）：Worker 错误分类器的机器
     *  类型（error.type）—— auth_session = Gemo 自身鉴权；provider_* = 上游
     *  服务商（MiMo 等）错误。describe 层据此如实呈现，绝不再互相冒充。 */
    serverType?: string
  }
  /**
   * v1.9.0：回复在页面关闭/导航离开时被打断（仅 settleInterrupted 在会话加载时
   * 对 pending/streaming 状态打标 —— 用户主动 Stop 的回复先于落盘就已 stopped，
   * 不会命中）。返回该会话时引擎自动续跑：智能体任务走检查点恢复，普通回答
   * 从已落盘的前缀续写 ——「回来时它在继续工作」，而不是一张 Network Error 死牌。
   */
  autoResume?: true
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 会话模式（v1.0.2 按钮锁定）：chat / agent 由模式按钮唯一决定（旧数据 auto 按 chat 处理）；
   *  chat / agent 为历史会话的固定模式（agent 会话始终走智能体管线）。 */
  mode?: 'chat' | 'agent' | 'auto'
  /** v1.0.2：Plan 开关随会话持久化（按钮状态的真实源 —— 刷新后不再熄灭） */
  plan?: boolean
  /** agent 会话使用的专家（services/agent/personas.ts） */
  agentId?: string
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
}

/** 会话列表元数据；消息只在打开会话时加载。 */
export type SessionSummary = Pick<
  Session,
  'id' | 'title' | 'createdAt' | 'updatedAt' | 'mode' | 'plan' | 'agentId'
>

/** 显式提取字段，避免将完整会话的消息带进列表。 */
export const toSessionSummary = (session: SessionSummary): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  mode: session.mode,
  plan: session.plan,
  agentId: session.agentId,
})
