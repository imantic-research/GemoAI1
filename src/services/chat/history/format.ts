/** 2026-11-11T02:33:23.270Z */
export type Iso8601Utc = string

export const EXPORT_FORMAT_VERSION = 3

export type Manifest = { export_format_version: typeof EXPORT_FORMAT_VERSION }

export type SessionIndexEntry = {
  id: string
  title: string | null
  pinned: boolean
  message_count: number
  inserted_at: Iso8601Utc
  updated_at: Iso8601Utc
}

/** chat_sessions/{session_id}.json */
export type SessionFile = {
  id: string
  title: string | null
  pinned: boolean
  current_message_id: number
  inserted_at: Iso8601Utc
  updated_at: Iso8601Utc
  messages: ChatMessage[]
}

export type ChatRole = 'USER' | 'ASSISTANT'

export type ChatMessageStatus =
  | 'WIP'
  | 'FINISHED'
  | 'CONTENT_FILTER'
  | 'FAILED'
  | 'INCOMPLETE'
  | 'CONTEXT_LENGTH_EXCEEDED'
  | 'TIMEOUT'

export type ChatMessage = {
  id: number
  parent_id: number | null
  role: ChatRole
  status: ChatMessageStatus
  thinking_enabled: boolean
  search_enabled: boolean
  accumulated_token_usage: number
  inserted_at: Iso8601Utc
  fragments: Fragment[]
}

export type RequestFragment = { type: 'REQUEST'; content: string }

export type ResponseFragment = { type: 'RESPONSE'; content: string }

export type ThinkFragment = {
  type: 'THINK'
  content: string
  elapsed_secs: number | null
}

export type TemplateResponseFragment = { type: 'TEMPLATE_RESPONSE'; content: string }

export type TipStyle = 'INFO' | 'WARNING' | 'CAUTION'

export type TipFragment = { type: 'TIP'; content: string; style: TipStyle }

export type ContentRiskFragment = { type: 'CONTENT_RISK'; content: string; style: TipStyle }

export type PartialFileReadFragment = {
  type: 'PARTIAL_FILE_READ'
  ratio: number
}

export type SearchResult = {
  url: string
  title: string
  snippet: string
  published_at: Iso8601Utc | null
  site_name: string | null
  site_icon?: string | null
}

export type ToolSearchFragment = {
  type: 'TOOL_SEARCH'
  queries: string[]
  results: SearchResult[]
  status?: SearchStatus
  stage_id?: number
  group_id?: number
}

export type SearchStatus = 'WIP' | 'FINISHED' | 'FAILED'

export type ToolOpenStatus = 'WIP' | 'FINISHED' | 'FAILED'

export type ToolOpenFragment = {
  type: 'TOOL_OPEN'
  status: ToolOpenStatus
  url: string | null
  title: string | null
  snippet?: string | null
  site_name?: string | null
  published_at: Iso8601Utc | null
  stage_id?: number
  group_id?: number
}

export type ToolFindStatus = 'WIP' | 'FINISHED' | 'NO_RESULT' | 'FAILED'

export type ToolFindFragment = {
  type: 'TOOL_FIND'
  status: ToolFindStatus
  pattern?: string
  stage_id?: number
  group_id?: number
}

export type ReadLinkResult = {
  url?: string
  title?: string | null
  signature: string
}

export type ReadLinkFragment = { type: 'READ_LINK'; results: ReadLinkResult[] }

export type FileEntry = {
  id: string
  file_name: string
  file_size: number
  token_usage: number | null
  inserted_at: Iso8601Utc
  export_path: string | null
  is_image: boolean
  width: number | null
  height: number | null
}

export type FileFragment = { type: 'FILE'; files: FileEntry[] }

export type ImageSearchStatus = SearchStatus

export type ImageSearchResult = {
  title: string
  source_page_url: string
  snippet: string
  site_name: string | null
  published_at: Iso8601Utc | null
}

export type ToolImageSearchFragment = {
  type: 'TOOL_IMAGE_SEARCH'
  status: ImageSearchStatus
  image_indexes?: number[]
  results: ImageSearchResult[]
  stage_id?: number
  group_id?: number
}

export type Fragment =
  | RequestFragment
  | ResponseFragment
  | ThinkFragment
  | TemplateResponseFragment
  | TipFragment
  | ContentRiskFragment
  | PartialFileReadFragment
  | ToolSearchFragment
  | ToolOpenFragment
  | ToolFindFragment
  | ReadLinkFragment
  | FileFragment
  | ToolImageSearchFragment
