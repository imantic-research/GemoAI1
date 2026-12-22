export type ChatModel = string

export type TextCitation = {
  type: 'web_search_result_location'
  url: string
  title: string | null
  cited_text: string
  encrypted_index: string
}

export type TextBlock = { type: 'text'; text: string; citations?: TextCitation[] }

export type ThinkingBlock = { type: 'thinking'; thinking: string; signature: string }

export type ServerToolKind =
  | 'search'
  | 'deep_search'
  | 'read_link'
  | 'image_search'
  | 'deep_image_search'

export type ServerToolInput =
  | { action: 'search'; query?: string; queries: string[] }
  | { action: 'open_page'; url: string }
  | { action: 'find_in_page'; url: string; pattern: string }
  | { action: 'read_link'; url: string }

export type ServerToolUseBlock = {
  type: 'server_tool_use'
  id: string
  /** v2.13 — الاسم القانوني الموحد: web_search (بحث) و web_open (قراءة صفحة).
   * أسماء deepseek_* القديمة تبقى مقبولة في القراءة لسجلات ما قبل v2.13
   * (history/view/history import)، ولا تُكتب في أي مكان جديد. */
  name: 'web_search' | 'web_open' | 'deepseek_web_search' | 'deepseek_read_url'
  input: ServerToolInput
  caller: { type: 'direct' }
  kind: ServerToolKind
}

export type WebSearchResult = {
  type: 'web_search_result'
  title: string
  url: string
  image_url?: string
  snippet: string
  site_icon: string | null
  site_name: string | null
  encrypted_content: string
  page_age: string | null
}

export type WebSearchToolResultError = {
  type: 'web_search_tool_result_error'
  error_code: 'unavailable'
}

export type WebSearchToolResultBlock = {
  type: 'web_search_tool_result'
  tool_use_id: string
  content: (WebSearchResult | WebSearchToolResultError)[]
  kind: 'search' | 'deep_search' | 'image_search' | 'deep_image_search'
}

export type WebFetchResult = {
  type: 'web_fetch_result'
  url: string
  content: {
    type: 'document'
    source: { type: 'text'; media_type: 'text/plain'; data: string }
    title: string | null
  }
  published_at: string | null
}

export type WebFetchToolResultError = {
  type: 'web_fetch_tool_result_error'
  error_code: 'url_not_accessible' | 'url_not_allowed' | 'unavailable'
}

export type WebFetchToolResultBlock = {
  type: 'web_fetch_tool_result'
  tool_use_id: string
  content: WebFetchResult | WebFetchToolResultError
  kind: 'read_link' | 'deep_search'
  signature?: string
}

export type ServerToolBlock =
  | ServerToolUseBlock
  | WebSearchToolResultBlock
  | WebFetchToolResultBlock

export type ToolUseBlock = { type: 'tool_use'; id: string; name: string; input: unknown }

export type TextBlockParam = { type: 'text'; text: string }

export type FileBlockParam = {
  type: 'image' | 'document'
  source: { type: 'file'; file_id: string }
}

export type ServerToolUseBlockParam = Pick<
  ServerToolUseBlock,
  'type' | 'id' | 'name' | 'input' | 'kind'
>

export type WebSearchToolResultBlockParam = WebSearchToolResultBlock

export type WebFetchToolResultBlockParam = WebFetchToolResultBlock

export type AssistantBlockParam =
  | TextBlockParam
  | ThinkingBlock
  | ServerToolUseBlockParam
  | WebSearchToolResultBlockParam
  | WebFetchToolResultBlockParam

export type MessageParam =
  | { role: 'latest_reminder'; content: string }
  | { role: 'user'; content: string | (FileBlockParam | TextBlockParam)[] }
  | { role: 'assistant'; content: AssistantBlockParam[] }

/* v2.13 — إرث نظيف: أنواع طلب السيرفر-أدوات القديمة تبع مزود سابق
 * (طلب الرسائل بصيغة الأدوات الأصلية القديمة) أُزيلت من الجذور — لم يكن
 * يستوردها أي ملف، والتطبيق يرسل اليوم حقل tools بصيغة OpenAI
 * function-calling الموحدة. */

/**
 * v2.1 (S6) — قيم النهاية مفصولة الدلالة:
 *   end_turn      نهاية طبيعية لدور المساعد
 *   tool_use      نهاية جولة استدعاء أدوات (ليست نهاية الدور)
 *   max_tokens    خرج محدود بحد التوكنات — لا يُعامل اكتمالًا عاديًا
 *   content_filter فلترة محتوى — حالة مستقلة لا تُختلط بـ refusal
 *   interrupted   انقطع التدفق قبل علامة نهاية دلالية — النص الجزئي يبقى
 */
export type StopReason = 'end_turn' | 'max_tokens' | 'tool_use' | 'refusal' | 'content_filter' | 'interrupted'

export type StopDetails = { type: 'refusal'; category: null; explanation: null }

export type MessageUsage = {
  input_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  output_tokens: number
  server_tool_use?: { web_search_requests: number; tool_search: number }
  reasoning_tokens?: number
}

export type OutputBlockStart = TextBlock | ThinkingBlock | ServerToolBlock | ToolUseBlock

export type ContentBlockDelta =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; thinking: string }
  | { type: 'signature_delta'; signature: string }
  | { type: 'citations_delta'; citation: TextCitation }
  | { type: 'input_json_delta'; partial_json: string }

export type ToolCall = {
  id: string
  name: string
  arguments: string
}

export type MessageStreamEvent =
  | {
      type: 'message_start'
      message: { id: string; model: string; usage?: MessageUsage }
    }
  | { type: 'content_block_start'; index: number; content_block: OutputBlockStart }
  | { type: 'content_block_delta'; index: number; delta: ContentBlockDelta }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta'
      delta: {
        stop_reason: StopReason
        stop_sequence: null
        stop_details?: StopDetails
        title?: string
      }
      usage?: MessageUsage
    }
  | { type: 'message_stop' }
  | { type: 'ping' }

export type FilePurpose = 'rich_layout_recognition' | 'user_data'

export type FileObject = {
  id: string
  type: 'file'
  size_bytes: number
  created_at: string
  filename: string
  mime_type: string
}

export type ApiErrorBody = {
  error: {
    message: string
    type?: string
    param?: string | null
    code?: string | null
  }
}
