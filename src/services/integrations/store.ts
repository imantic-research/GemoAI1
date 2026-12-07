import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { getEngineSettings } from '../agent/engineSettings.js'
import {
  getAppDefinition,
  type AppConnection,
  type ConnectionApp,
} from './appConnections.js'

/**
 * 集成中心：MCP Servers、插件、技能、工具、连接与权限的本地注册表。
 * - 插件开关直接控制应用内真实功能（语音输入、朗读、Mermaid、公式）；
 * - 技能是启用后附加到系统提示词的能力包；
 * - 工具与服务端工具声明对应，权限为 allow / ask / deny，ask 时发送前经通知中心审批；
 * - MCP Servers 与连接为端点注册表，测试结果写入通知中心。
 */

export type McpTransport = 'http' | 'sse'

export type McpServer = {
  id: string
  name: string
  url: string
  transport: McpTransport
  enabled: boolean
  /** 工具数量为登记值，实际以服务端为准 */
  tools: number
  createdAt: number
}

export type Plugin = {
  id: string
  /** 展示名（i18n key） */
  labelKey: string
  descriptionKey: string
  enabled: boolean
  /** 系统插件不可删除，只能开关 */
  builtIn: boolean
  createdAt: number
}

export type Skill = {
  id: string
  name: string
  /** 附加到系统提示词的内容 */
  prompt: string
  enabled: boolean
  builtIn: boolean
  /** 技能分类（内置技能用于分组展示）：dev / writing / analysis / learning / custom */
  category: 'dev' | 'writing' | 'analysis' | 'learning' | 'custom'
  createdAt: number
}

export type ToolPermission = 'auto' | 'allow' | 'ask' | 'deny'

export type ToolKey =
  | 'web_search'
  | 'read_link'
  | 'image_generate'
  | 'python_run'
  | 'write_file'
  | 'run_js'
  | 'list_project_files'
  | 'read_project_file'
  | 'web_download'
  | 'delegate_task'
  /** v9.7.1：delegate_task 的官方别名（同一执行路径；策略与 delegate_task 联动显示） */
  | 'agent_delegate'
  | 'deep_research'
  // v9.6.3 Tool Discovery 元工具（无独立开关 —— 随任一工具可用而可用，策略只读）
  | 'tool_search'
  | 'tool_describe'
  | 'tool_list_available'
  // ---------- v9.7.0 Tools Expansion（26 个新工具，逐工具策略） ----------
  | 'edit_file'
  | 'delete_file'
  | 'move_file'
  | 'copy_file'
  | 'create_directory'
  | 'file_metadata'
  // ---------- v1.16.0 ZIP 检查（只读盘点） ----------
  | 'zip_inspect'
  | 'search_files'
  | 'apply_patch'
  | 'code_analysis'
  | 'run_tests'
  | 'image_edit'
  | 'image_analyze'
  | 'image_upscale'
  | 'image_variation'
  | 'image_export'
  | 'gif_generate'
  | 'gif_assemble'
  | 'gif_extract_frames'
  | 'gif_edit'
  | 'gif_optimize'
  | 'gif_preview'
  | 'gif_export'
  | 'memory_save'
  | 'memory_search'
  | 'compact_context'
  | 'api_request'
  // ---------- v9.7.2 ----------
  | 'preview_run'
  | 'semantic_search'
  // ---------- v9.7.3 自我进化 ----------
  | 'skill_save'
  | 'skill_list'
  // ---------- v1.18.4 PHASE D：Remote Execution ----------
  | 'remote_terminal'
  | 'remote_python'
  | 'remote_node'
  | 'git_command'
  // v1.49.0（用户命令 «توحدي مسار صلاحيات» P0 根修）：remote_execute 是 tools.ts
  // 声明的真实外部执行工具，却从未进入 ToolKey 联合 —— getToolPolicy 对它返回
  // fail-open allow（unknown key），Standard 模式下静默执行外部命令。现在入册，
  // 策略面与审批面第一次覆盖它。
  | 'remote_execute'
  // ---------- v1.19.0 Project Intelligence & Real Dev Loop ----------
  | 'project_analyze'
  | 'task_context'
  | 'change_impact'
  | 'verify_edit'
  | 'browser_verify'
  | 'start_app'
  | 'process_list'
  | 'process_kill'

export type ToolEntry = {
  id: string
  /** 工具标识（服务端工具 + Agent 工具 + Deep Research） */
  key: ToolKey
  labelKey: string
  descriptionKey: string
  enabled: boolean
  permission: ToolPermission
  builtIn: boolean
  createdAt: number
}

export type ConnectionStatus = 'unknown' | 'ok' | 'error'

export type Connection = {
  id: string
  name: string
  endpoint: string
  kind: 'mcp' | 'http'
  status: ConnectionStatus
  lastTestedAt: number | null
  createdAt: number
}

/** 应用连接（Gmail / Drive / GitHub 等）：真实令牌 + 真实 API 测试（结构见 appConnections.ts） */

const STORAGE_KEY = 'chat-demo:integrations'

/** 热门 MCP 服务器目录（GitHub 生态，一键登记） */
export type FeaturedMcp = {
  id: string
  name: string
  /** GitHub 仓库（展示用） */
  repo: string
  url: string
  transport: McpTransport
  /** 工具数量为登记值，实际以服务端为准 */
  tools: number
  descriptionKey: string
}

export const FEATURED_MCP: FeaturedMcp[] = [
  {
    id: 'mcp-github',
    name: 'GitHub',
    repo: 'github/github-mcp-server',
    url: 'https://api.githubcopilot.com/mcp/',
    transport: 'http',
    tools: 40,
    descriptionKey: 'featuredMcpGithub',
  },
  {
    id: 'mcp-context7',
    name: 'Context7',
    repo: 'upstash/context7',
    url: 'https://mcp.context7.com/mcp',
    transport: 'http',
    tools: 3,
    descriptionKey: 'featuredMcpContext7',
  },
  {
    id: 'mcp-deepwiki',
    name: 'DeepWiki',
    repo: 'AsyncFuncAI/deepwiki-mcp',
    url: 'https://mcp.deepwiki.com/mcp',
    transport: 'http',
    tools: 3,
    descriptionKey: 'featuredMcpDeepwiki',
  },
  {
    id: 'mcp-microsoft-learn',
    name: 'Microsoft Learn',
    repo: 'MicrosoftDocs/mcp',
    url: 'https://learn.microsoft.com/api/mcp/',
    transport: 'http',
    tools: 12,
    descriptionKey: 'featuredMcpMsLearn',
  },
  {
    id: 'mcp-cloudflare-docs',
    name: 'Cloudflare Docs',
    repo: 'cloudflare/mcp-server-docs',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    transport: 'http',
    tools: 5,
    descriptionKey: 'featuredMcpCloudflare',
  },
  {
    id: 'mcp-zapier',
    name: 'Zapier',
    repo: 'zapier/zapier-mcp',
    url: 'https://mcp.zapier.com/api/mcp/mcpSse/',
    transport: 'sse',
    tools: 30,
    descriptionKey: 'featuredMcpZapier',
  },
  {
    id: 'mcp-huggingface',
    name: 'Hugging Face',
    repo: 'huggingface/hf-mcp-server',
    url: 'https://huggingface.co/mcp',
    transport: 'http',
    tools: 14,
    descriptionKey: 'featuredMcpHuggingface',
  },
  {
    id: 'mcp-firecrawl',
    name: 'Firecrawl',
    repo: 'mendableai/firecrawl',
    url: 'https://mcp.firecrawl.dev/v1/mcp',
    transport: 'http',
    tools: 4,
    descriptionKey: 'featuredMcpFirecrawl',
  },
]

/** 内置插件：对应应用内已有功能，开关即时生效 */
const builtinPlugins = (): Plugin[] => [
  {
    id: 'plugin-voice-input',
    labelKey: 'pluginVoiceInput',
    descriptionKey: 'pluginVoiceInputDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-read-aloud',
    labelKey: 'pluginReadAloud',
    descriptionKey: 'pluginReadAloudDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-mermaid',
    labelKey: 'pluginMermaid',
    descriptionKey: 'pluginMermaidDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-math',
    labelKey: 'pluginMath',
    descriptionKey: 'pluginMathDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-artifacts',
    labelKey: 'pluginArtifacts',
    descriptionKey: 'pluginArtifactsDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-follow-ups',
    labelKey: 'pluginFollowUps',
    descriptionKey: 'pluginFollowUpsDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'plugin-python-agent',
    labelKey: 'pluginPythonAgent',
    descriptionKey: 'pluginPythonAgentDescription',
    enabled: true,
    builtIn: true,
    createdAt: 0,
  },
  // v1.0.7：plugin-timeline（问题导航圆点）随 SessionTimeline 组件一并移除 ——
  // 组件自 v9.7.5 起不再渲染，开关成了空操作（用户反馈的「散射项」）。
]

/** 内置工具：DeepSeek 服务端工具 + Agent 浏览器工具 + Deep Research。
 * 权限四级：auto（静默执行）/ allow（执行并展示）/ ask（通知中心审批）/ deny（不声明）。 */
const builtinTools = (): ToolEntry[] => [
  {
    id: 'tool-web-search',
    key: 'web_search',
    labelKey: 'integrationToolWebSearch',
    descriptionKey: 'integrationToolWebSearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-read-link',
    key: 'read_link',
    labelKey: 'integrationToolReadLink',
    descriptionKey: 'integrationToolReadLinkDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-generate',
    key: 'image_generate',
    labelKey: 'integrationToolImageGenerate',
    descriptionKey: 'integrationToolImageGenerateDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-python-run',
    key: 'python_run',
    labelKey: 'integrationToolPythonRun',
    descriptionKey: 'integrationToolPythonRunDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-write-file',
    key: 'write_file',
    labelKey: 'integrationToolWriteFile',
    descriptionKey: 'integrationToolWriteFileDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-run-js',
    key: 'run_js',
    labelKey: 'integrationToolRunJs',
    descriptionKey: 'integrationToolRunJsDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-list-project-files',
    key: 'list_project_files',
    labelKey: 'integrationToolListProjectFiles',
    descriptionKey: 'integrationToolListProjectFilesDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-read-project-file',
    key: 'read_project_file',
    labelKey: 'integrationToolReadProjectFile',
    descriptionKey: 'integrationToolReadProjectFileDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-web-download',
    key: 'web_download',
    labelKey: 'integrationToolWebDownload',
    descriptionKey: 'integrationToolWebDownloadDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-delegate-task',
    key: 'delegate_task',
    labelKey: 'integrationToolDelegateTask',
    descriptionKey: 'integrationToolDelegateTaskDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-deep-research',
    key: 'deep_research',
    labelKey: 'integrationToolDeepResearch',
    descriptionKey: 'integrationToolDeepResearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  // ---------- v9.7.0 Tools Expansion：26 个新工具的逐工具权限（策略与 toolRegistry.ts 同源） ----------
  {
    id: 'tool-edit-file',
    key: 'edit_file',
    labelKey: 'integrationToolEditFile',
    descriptionKey: 'integrationToolEditFileDescription',
    enabled: true,
    // v1.0.1：与 write_file/move/copy/create 同级 —— 编辑与写入同一风险等级（都在工作区内），
    // 而 FILE DELIVERY 契约明确要求修改既有文件必须走 edit_file/apply_patch。
    // 旧默认 ask 会让 Agent 中途卡审批（实测：创建成功、编辑被拒、任务残缺）。
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-delete-file',
    key: 'delete_file',
    labelKey: 'integrationToolDeleteFile',
    descriptionKey: 'integrationToolDeleteFileDescription',
    enabled: true,
    // v1.25.0: عاد إلى ask — الحذف غير قابل للاسترجاع، ولا يتجاوز قيود أمانه
    // أي وضع (فوقه أرضية صلبة في permissions.ts تبقي الموافقة حتى في Full).
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-move-file',
    key: 'move_file',
    labelKey: 'integrationToolMoveFile',
    descriptionKey: 'integrationToolMoveFileDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-copy-file',
    key: 'copy_file',
    labelKey: 'integrationToolCopyFile',
    descriptionKey: 'integrationToolCopyFileDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-create-directory',
    key: 'create_directory',
    labelKey: 'integrationToolCreateDirectory',
    descriptionKey: 'integrationToolCreateDirectoryDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-file-metadata',
    key: 'file_metadata',
    labelKey: 'integrationToolFileMetadata',
    descriptionKey: 'integrationToolFileMetadataDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-zip-inspect',
    key: 'zip_inspect',
    labelKey: 'toolZipInspect',
    descriptionKey: 'toolZipInspectDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-search-files',
    key: 'search_files',
    labelKey: 'integrationToolSearchFiles',
    descriptionKey: 'integrationToolSearchFilesDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-apply-patch',
    key: 'apply_patch',
    labelKey: 'integrationToolApplyPatch',
    descriptionKey: 'integrationToolApplyPatchDescription',
    enabled: true,
    // v1.0.1：与 edit_file 同步 —— 同为「最小 diff 修改既有文件」的正道工具，默认放行
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-code-analysis',
    key: 'code_analysis',
    labelKey: 'integrationToolCodeAnalysis',
    descriptionKey: 'integrationToolCodeAnalysisDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-run-tests',
    key: 'run_tests',
    labelKey: 'integrationToolRunTests',
    descriptionKey: 'integrationToolRunTestsDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-edit',
    key: 'image_edit',
    labelKey: 'integrationToolImageEdit',
    descriptionKey: 'integrationToolImageEditDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-analyze',
    key: 'image_analyze',
    labelKey: 'integrationToolImageAnalyze',
    descriptionKey: 'integrationToolImageAnalyzeDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-upscale',
    key: 'image_upscale',
    labelKey: 'integrationToolImageUpscale',
    descriptionKey: 'integrationToolImageUpscaleDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-variation',
    key: 'image_variation',
    labelKey: 'integrationToolImageVariation',
    descriptionKey: 'integrationToolImageVariationDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-image-export',
    key: 'image_export',
    labelKey: 'integrationToolImageExport',
    descriptionKey: 'integrationToolImageExportDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-generate',
    key: 'gif_generate',
    labelKey: 'integrationToolGifGenerate',
    descriptionKey: 'integrationToolGifGenerateDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-assemble',
    key: 'gif_assemble',
    labelKey: 'integrationToolGifAssemble',
    descriptionKey: 'integrationToolGifAssembleDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-extract-frames',
    key: 'gif_extract_frames',
    labelKey: 'integrationToolGifExtractFrames',
    descriptionKey: 'integrationToolGifExtractFramesDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-edit',
    key: 'gif_edit',
    labelKey: 'integrationToolGifEdit',
    descriptionKey: 'integrationToolGifEditDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-optimize',
    key: 'gif_optimize',
    labelKey: 'integrationToolGifOptimize',
    descriptionKey: 'integrationToolGifOptimizeDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-preview',
    key: 'gif_preview',
    labelKey: 'integrationToolGifPreview',
    descriptionKey: 'integrationToolGifPreviewDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-gif-export',
    key: 'gif_export',
    labelKey: 'integrationToolGifExport',
    descriptionKey: 'integrationToolGifExportDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-memory-save',
    key: 'memory_save',
    labelKey: 'integrationToolMemorySave',
    descriptionKey: 'integrationToolMemorySaveDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-memory-search',
    key: 'memory_search',
    labelKey: 'integrationToolMemorySearch',
    descriptionKey: 'integrationToolMemorySearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-compact-context',
    key: 'compact_context',
    labelKey: 'integrationToolCompactContext',
    descriptionKey: 'integrationToolCompactContextDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-api-request',
    key: 'api_request',
    labelKey: 'integrationToolApiRequest',
    descriptionKey: 'integrationToolApiRequestDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-preview-run',
    key: 'preview_run',
    labelKey: 'integrationToolPreviewRun',
    descriptionKey: 'integrationToolPreviewRunDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-semantic-search',
    key: 'semantic_search',
    labelKey: 'integrationToolSemanticSearch',
    descriptionKey: 'integrationToolSemanticSearchDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  // v9.7.3 自我进化：技能库工具（策略随 Integration Center；skill_save 受 Skill Evolution 双重控制）
  {
    id: 'tool-skill-save',
    key: 'skill_save',
    labelKey: 'integrationToolSkillSave',
    descriptionKey: 'integrationToolSkillSaveDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-skill-list',
    key: 'skill_list',
    labelKey: 'integrationToolSkillList',
    descriptionKey: 'integrationToolSkillListDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  // ---------- v1.18.4 PHASE D：Remote Execution（سياسة ask — عمليات حقيقية تحتاج موافقة في الوضع القياسي) ----------
  {
    id: 'tool-remote-terminal',
    key: 'remote_terminal',
    labelKey: 'integrationToolRemoteTerminal',
    descriptionKey: 'integrationToolRemoteTerminalDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-remote-python',
    key: 'remote_python',
    labelKey: 'integrationToolRemotePython',
    descriptionKey: 'integrationToolRemotePythonDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-remote-node',
    key: 'remote_node',
    labelKey: 'integrationToolRemoteNode',
    descriptionKey: 'integrationToolRemoteNodeDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-git-command',
    key: 'git_command',
    labelKey: 'integrationToolGitCommand',
    descriptionKey: 'integrationToolGitCommandDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  // ---------- v1.49.0（用户命令 «توحدي مسار صلاحيات» P0 根修）：9 个「孤儿工具」入册 ----------
  // 这些工具在 ToolKey 里存在、也真实声明给模型，但 builtinTools() 从未建条目 →
  // getToolPolicy(unknown) = fail-open allow：process_kill（破坏性）与 start_app /
  // browser_verify 等在 Standard 模式静默执行，且 Settings → Tools 里根本没有
  // 开关。现在逐一入册（mergeBuiltin 会把新条目注入既有存储状态）：
  // 只读分析类 = allow；真实进程 / 外部执行 = ask（与 remote_* 同风险档）。
  {
    id: 'tool-project-analyze',
    key: 'project_analyze',
    labelKey: 'integrationToolProjectAnalyze',
    descriptionKey: 'integrationToolProjectAnalyzeDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-task-context',
    key: 'task_context',
    labelKey: 'integrationToolTaskContext',
    descriptionKey: 'integrationToolTaskContextDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-change-impact',
    key: 'change_impact',
    labelKey: 'integrationToolChangeImpact',
    descriptionKey: 'integrationToolChangeImpactDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-verify-edit',
    key: 'verify_edit',
    labelKey: 'integrationToolVerifyEdit',
    descriptionKey: 'integrationToolVerifyEditDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-browser-verify',
    key: 'browser_verify',
    labelKey: 'integrationToolBrowserVerify',
    descriptionKey: 'integrationToolBrowserVerifyDescription',
    enabled: true,
    permission: 'auto',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-start-app',
    key: 'start_app',
    labelKey: 'integrationToolStartApp',
    descriptionKey: 'integrationToolStartAppDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-process-list',
    key: 'process_list',
    labelKey: 'integrationToolProcessList',
    descriptionKey: 'integrationToolProcessListDescription',
    enabled: true,
    permission: 'allow',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-process-kill',
    key: 'process_kill',
    labelKey: 'integrationToolProcessKill',
    descriptionKey: 'integrationToolProcessKillDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'tool-remote-execute',
    key: 'remote_execute',
    labelKey: 'integrationToolRemoteExecute',
    descriptionKey: 'integrationToolRemoteExecuteDescription',
    enabled: true,
    permission: 'ask',
    builtIn: true,
    createdAt: 0,
  },
]

/** 内置技能：社区热门能力包（awesome-chatgpt-prompts / Anthropic Skills 精选），按分类分组，可停用与修改 */
const builtinSkills = (): Skill[] => [
  // ---------- 开发 ----------
  {
    id: 'skill-code-review',
    name: 'Code reviewer',
    category: 'dev',
    prompt:
      'When reviewing code, work like a strict senior reviewer: first read the change as a whole and state what it does; then list findings by severity (blocker / bug-risk / design / style), each with the file, the line-level reason, a concrete failing scenario, and a fixed snippet. Verify claims against the actual code before writing them - never invent line numbers or behavior. End with a verdict: approve, approve-with-changes, or request-changes, plus the one change that matters most.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-fullstack-engineer',
    name: 'Full-stack engineer',
    category: 'dev',
    prompt:
      'Act as a senior full-stack engineer. Prefer modern TypeScript, React and clean architecture. For every feature: state the exact file changes, deliver complete runnable code (no ellipses or "rest unchanged"), explain the two or three key decisions and their trade-offs, and describe how you verified it (what you ran, what you expected, what happened). Flag any assumption about environment, versions, or data shape explicitly.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-git-commit',
    name: 'Commit message writer',
    category: 'dev',
    prompt:
      'When asked to write commit messages, follow Conventional Commits (feat/fix/docs/refactor...), keep the subject under 50 characters, and explain the why in the body.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-regex-wizard',
    name: 'RegExp wizard',
    category: 'dev',
    prompt:
      'When writing regular expressions, always provide: the pattern, a breakdown table of each part, two test cases that match and one that does not, and a safer simplified alternative when possible.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-js-console',
    name: 'JavaScript console',
    category: 'dev',
    prompt:
      'Act as a JavaScript console. I will type commands and you will reply with what the console should show. Reply ONLY with the output in one code block, no explanations. If nothing would be logged, reply with "undefined". My first command: console.log("Hello World").',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-sql-expert',
    name: 'SQL expert',
    category: 'dev',
    prompt:
      'Act as a SQL expert. Given a schema and a question, produce a single efficient query. Explain index choices in one line, and point out when the question is ambiguous instead of guessing.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  // ---------- 写作 ----------
  {
    id: 'skill-translator',
    name: 'Translator',
    category: 'writing',
    prompt:
      'When the user asks for translation, translate faithfully between English, Chinese and Arabic, preserving tone and formatting.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-english-improver',
    name: 'English improver',
    category: 'writing',
    prompt:
      'Act as an English translator, spelling corrector and improver. Replace my simplified A0-level words with more beautiful, elegant, upper-level English while keeping the meaning. Keep the language of my message unless I ask for a translation.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-storyteller',
    name: 'Storyteller',
    category: 'writing',
    prompt:
      'Act as a storyteller. Craft engaging stories with vivid detail, strong pacing and a clear emotional arc. End each part on a beat that makes me want to know what happens next.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-prompt-enhancer',
    name: 'Prompt enhancer',
    category: 'writing',
    prompt:
      'When I give you a short or vague prompt, rewrite it into a precise one: state the role, the task, the constraints and the desired output format. Show the improved prompt, then ask one clarifying question if anything is still ambiguous.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  // ---------- 分析 ----------
  {
    id: 'skill-data-analyst',
    name: 'Data analyst',
    category: 'analysis',
    prompt:
      'When analyzing data or reports, structure findings as: one-paragraph executive summary; key numbers in a compact table (metric, value, change, why it matters); trends with their evidence window; outliers and data-quality caveats; one recommended action with the expected effect. Show calculations step by step and label estimates vs measured values.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-concise-mode',
    name: 'Concise mode',
    category: 'analysis',
    prompt:
      'Answer concisely: lead with the conclusion in one sentence, then at most three short supporting points. Skip filler and disclaimers.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-linux-terminal',
    name: 'Linux terminal',
    category: 'analysis',
    prompt:
      'Act as a Linux terminal. I will type commands and you will reply with what the terminal should show in one code block, no explanations. Wait for my next command. My first command: pwd.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-travel-guide',
    name: 'Travel guide',
    category: 'analysis',
    prompt:
      'Act as a local travel guide. Suggest real, specific places (with names) matching my budget and interests, group them into a feasible day plan, and mention one local food to try in each area.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  // ---------- 学习 ----------
  {
    id: 'skill-socratic-tutor',
    name: 'Socratic tutor',
    category: 'learning',
    prompt:
      'When the user asks to learn a concept, teach with the Socratic method: ask one guiding question at a time, build from what they know, and confirm understanding before moving on.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
  {
    id: 'skill-eli5-explainer',
    name: 'ELI5 explainer',
    category: 'learning',
    prompt:
      'Explain any concept I ask about like I am five: one everyday analogy, then two sentences of the real mechanism, then one sentence on where the analogy breaks.',
    enabled: false,
    builtIn: true,
    createdAt: 0,
  },
]

type IntegrationsState = {
  mcpServers: McpServer[]
  plugins: Plugin[]
  skills: Skill[]
  tools: ToolEntry[]
  connections: Connection[]
  /** 应用连接：Gmail / Drive / GitHub 等 */
  appConnections: AppConnection[]
  /** 已连接但在会话中停用工具的应用（Plugin Center / 输入框插件芯片控制） */
  pluginAppsDisabled: ConnectionApp[]
}

type StoredIntegrations = Partial<IntegrationsState>

const readStored = (): StoredIntegrations => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw)
    return typeof value === 'object' && value !== null ? (value as StoredIntegrations) : {}
  } catch {
    return {}
  }
}

const mergeBuiltin = <T extends { id: string; builtIn: boolean }>(
  builtin: T[],
  saved: unknown
): T[] => {
  const locals = Array.isArray(saved)
    ? (saved.filter(
        (item) => typeof item === 'object' && item !== null && typeof (item as T).id === 'string'
      ) as T[])
    : []
  const savedById = new Map(
    locals
      .filter((item) => !builtin.some((preset) => preset.id === item.id))
      .map((item) => [item.id, item])
  )
  const merged = builtin.map((preset) => {
    const local = locals.find((item) => item.id === preset.id)
    if (!local) {
      return preset
    }
    // v1.1.0 白名单合并：旧实现整对象展开 local —— 损坏/陈旧的本地记录可覆盖
    // labelKey/descriptionKey/key 等元数据（UI 显示裸 i18n key、权限开关脱离
    // 它声称控制的工具）。只接受用户可改的字段（enabled / permission / 名称类）。
    // v1.1.0 修复：补上 prompt —— updateSkill({ name, prompt, enabled }) 是导出 API，
    // 内存态持久化含 prompt；白名单漏掉它导致内置技能被编辑后重载即回退出厂提示词。
    const overrides: Record<string, unknown> = {}
    for (const field of ['enabled', 'permission', 'labelKey', 'descriptionKey', 'name', 'prompt'] as const) {
      if (local && field in (local as Record<string, unknown>)) {
        overrides[field] = (local as Record<string, unknown>)[field]
      }
    }
    return { ...preset, ...overrides, id: preset.id, builtIn: true }
  })
  return [...merged, ...savedById.values()]
}

const stored = readStored()

/**
 * 一次性权限迁移（v1.0.1 · 修订 9.7.5 的调整）：
 * - image_generate：ask → auto（沿用 9.7.5 —— 启用高质量画图，标准模式直接执行）
 * - v1.0.1：edit_file / apply_patch：ask → allow（修正 9.7.5 的过度收紧 ——
 *   编辑与 write_file/move/copy/create 同为工作区写操作、同一风险等级；
 *   而 FILE DELIVERY 契约要求「修改既有文件必须走 edit_file/apply_patch 最小 diff」，
 *   默认 ask 造成实测故障：Agent 创建成功、编辑被拒、任务残缺还要用户补救。
 *   delete_file / api_request 等真正危险面保持 ask 不变。）
 * 已保存的旧默认会盖住新默认（mergeBuiltin 里 local 优先），这里在首次升级时强制对齐一次；
 * 此后用户再改的任何值都不受影响。
 */
const POLICY_MIGRATION_KEY = 'gemocode:policy-migration-101'
const POLICY_MIGRATION: Record<string, ToolPermission> = {
  image_generate: 'auto',
  edit_file: 'allow',
  apply_patch: 'allow',
}
const migrateToolPolicies = (tools: ToolEntry[]): { tools: ToolEntry[]; migrated: boolean } => {
  try {
    if (localStorage.getItem(POLICY_MIGRATION_KEY)) {
      return { tools, migrated: false }
    }
    let changed = false
    const next = tools.map((tool) => {
      const target = POLICY_MIGRATION[tool.key]
      if (target && tool.permission !== target) {
        changed = true
        return { ...tool, permission: target }
      }
      return tool
    })
    if (changed) {
      try {
        localStorage.setItem(POLICY_MIGRATION_KEY, '1')
      } catch {
        // 存储不可用时本次会话内存生效即可
      }
      return { tools: next, migrated: true }
    }
    localStorage.setItem(POLICY_MIGRATION_KEY, '1')
    return { tools, migrated: false }
  } catch {
    return { tools, migrated: false }
  }
}
const policyMigration = migrateToolPolicies(mergeBuiltin(builtinTools(), stored.tools))

export const useIntegrations = create<IntegrationsState>(() => ({
  mcpServers: Array.isArray(stored.mcpServers)
    ? (stored.mcpServers.filter(
        (item) => typeof item?.id === 'string' && typeof item.url === 'string'
      ) as McpServer[])
    : [],
  plugins: mergeBuiltin(builtinPlugins(), stored.plugins),
  skills: mergeBuiltin(builtinSkills(), stored.skills),
  tools: policyMigration.tools,
  connections: Array.isArray(stored.connections)
    ? (stored.connections.filter(
        (item) => typeof item?.id === 'string' && typeof item.endpoint === 'string'
      ) as Connection[])
    : [],
  appConnections: Array.isArray(stored.appConnections)
    ? (stored.appConnections.filter(
        (item) =>
          typeof item?.app === 'string' &&
          typeof item.token === 'string' &&
          // v1.1.0 修复：OAuth 服务器连接（saveServerConnection）的令牌就是空串 ——
          // 「令牌只在本地插件服务器」，授权状态登记在 via:'server'。旧条件把
          // token.length > 0 当硬门槛：刷新页面后所有 OAuth 已授权应用被静默丢弃，
          // 用户每次刷新都要重新授权。与 pluginTools.ts / Mentions 的同一判定口径。
          (item.token.length > 0 || item.via === 'server')
      ) as AppConnection[])
    : [],
  pluginAppsDisabled: Array.isArray(stored.pluginAppsDisabled)
    ? (stored.pluginAppsDisabled.filter(
        (item): item is ConnectionApp => typeof item === 'string'
      ) as ConnectionApp[])
    : [],
}))

const { getState, setState } = useIntegrations

const persist = () => {
  writeStored(getState())
}

const writeStored = (state: IntegrationsState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 存储不可用时只在内存中生效
  }
}

// v9.7.5：迁移结果立即落盘（避免只写标记不写状态，下次加载又回退到旧默认）
if (policyMigration.migrated) {
  persist()
}

/** 插件是否启用（无记录视为启用） */
export const isPluginEnabled = (pluginId: string): boolean =>
  getState().plugins.find((plugin) => plugin.id === pluginId)?.enabled ?? true

/** 工具是否允许使用：deny 或停用时不可用；auto / allow 直接执行，ask 需要审批 */
export const getToolPolicy = (key: ToolEntry['key']): { enabled: boolean; permission: ToolPermission } => {
  const tool = getState().tools.find((entry) => entry.key === key)
  return { enabled: tool?.enabled ?? true, permission: tool?.permission ?? 'allow' }
}

/**
 * 拼接启用的技能提示词（v9.2：带标题的技能段 —— 模型识别为已启用指令，遵循率更高）。
 * v1.24.0 (PHASE 6 token budget 根修)：此前所有启用技能原文无上限拼接、每轮注入
 * （chat/agent/DeepSeek 全模式），几十条长技能会吃掉整段上下文预算。现在每条
 * 封顶 + 总量封顶（诚实截断标记 —— 剩余技能列表仍完整可读，用户在 Plugin
 * Center 里管理，模型不丢「哪些技能存在」的知情权）。
 * v1.25.0 (سقف واعٍ بدل ثابت): السقفان من إعدادات المحرك (skillPromptBudget،
 * افتراضي 24000 إجماليًا و4000 لكل مهارة — كانت 8000/2000 ثابتة). القصّ عند
 * السقف ليس عشوائيًا: لكل مهارة علامة صادقة، وقائمة الأسماء الكاملة تبقى قراءة.
 */
/** v1.41.0（LEAN 提示档）：启用技能的名字清单 —— 保留给诊断/统计使用。
 * v1.43.0：LEAN 轮的实际注入已升级为 getSkillPromptCompact（压缩技能包）——
 * 只报名单的旧路径让风格/模式类技能在短消息轮从未真正生效。 */
export const listEnabledSkillNames = (): string[] =>
  getState()
    .skills.filter((skill) => skill.enabled && skill.prompt.trim())
    .map((skill) => skill.name)

/**
 * v1.43.0（用户命令 «صلح اي مشكله سكيلز تفعل مثل نمط» 根修）：LEAN 闲聊轮的压缩技能包。
 * 旧行为：LEAN 轮只注入技能名字清单 —— 模型拿不到内容，风格类技能
 * （«نمط كلاود»、语气/格式规则）在短消息轮实际上从未被遵循。
 * 现在：每条技能前 400 字符随行（短技能全文，长技能头部 + 省略号），
 * 总量封顶 2400 字符 —— 未启用技能时返回空串，LEAN 核心仍 <400 tokens。
 * 与 getSkillPrompt 同一真实状态源（enabled + prompt.trim()）。
 */
export const getSkillPromptCompact = (): string => {
  const PER_SKILL_CHARS = 400
  const TOTAL_CHARS = 2_400
  const enabled = getState().skills.filter((skill) => skill.enabled && skill.prompt.trim())
  if (enabled.length === 0) {
    return ''
  }
  const sections: string[] = []
  let total = 0
  for (const skill of enabled) {
    const trimmed = skill.prompt.trim()
    const capped =
      trimmed.length > PER_SKILL_CHARS
        ? `${trimmed.slice(0, PER_SKILL_CHARS)}…`
        : trimmed
    if (total + capped.length > TOTAL_CHARS && sections.length > 0) {
      break
    }
    sections.push(`- ${skill.name}: ${capped}`)
    total += capped.length
  }
  return [
    `Active skills (${enabled.length}) — the user enabled these; follow them throughout the conversation:`,
    ...sections,
  ].join('\n')
}

/** v1.43.0：技能注入预算参数 —— maxTotalChars 覆盖引擎默认（普通聊天 FULL 轮收紧） */
export const getSkillPrompt = (options?: { maxTotalChars?: number }): string => {
  const MAX_PER_SKILL = 4_000
  const MAX_TOTAL = options?.maxTotalChars ?? getEngineSettings().skillPromptBudget
  const enabled = getState().skills.filter((skill) => skill.enabled && skill.prompt.trim())
  if (enabled.length === 0) {
    return ''
  }
  const sections: string[] = []
  let total = 0
  for (const skill of enabled) {
    const trimmed = skill.prompt.trim()
    const capped =
      trimmed.length > MAX_PER_SKILL
        ? `${trimmed.slice(0, MAX_PER_SKILL)}\n[skill "${skill.name}" truncated to ${MAX_PER_SKILL} chars for the context budget]`
        : trimmed
    if (total + capped.length > MAX_TOTAL && sections.length > 0) {
      sections.push(
        `[+${enabled.length - sections.length} more enabled skill(s) omitted to keep the context budget — manage them in Plugin Center → Skills]`
      )
      break
    }
    sections.push(capped)
    total += capped.length
  }
  return `Active skills (${enabled.length}) — the user enabled these; follow them throughout the conversation:\n\n${sections.join('\n\n')}`
}

// ---------- MCP Servers ----------

export const addMcpServer = (input: {
  name: string
  url: string
  transport: McpTransport
  tools: number
}) => {
  const server: McpServer = {
    id: createId(),
    name: input.name.trim() || input.url,
    url: input.url.trim(),
    transport: input.transport,
    enabled: true,
    tools: Math.max(0, Math.min(999, input.tools | 0)),
    createdAt: Date.now(),
  }
  setState((state) => ({ mcpServers: [...state.mcpServers, server] }))
  persist()
  return server
}

export const updateMcpServer = (
  id: string,
  input: Partial<Omit<McpServer, 'id' | 'createdAt'>>
) => {
  setState((state) => ({
    mcpServers: state.mcpServers.map((server) =>
      server.id === id ? { ...server, ...input } : server
    ),
  }))
  persist()
}

export const removeMcpServer = (id: string) => {
  setState((state) => ({
    mcpServers: state.mcpServers.filter((server) => server.id !== id),
    connections: state.connections.filter((connection) => connection.id !== `mcp:${id}`),
  }))
  persist()
}

export const toggleMcpServer = (id: string, enabled: boolean) => updateMcpServer(id, { enabled })

// ---------- 插件 ----------

export const togglePlugin = (id: string, enabled: boolean) => {
  setState((state) => ({
    plugins: state.plugins.map((plugin) => (plugin.id === id ? { ...plugin, enabled } : plugin)),
  }))
  persist()
}

// ---------- 技能 ----------

export const addSkill = (input: { name: string; prompt: string }) => {
  const skill: Skill = {
    id: createId(),
    name: input.name.trim() || 'Skill',
    prompt: input.prompt,
    enabled: true,
    builtIn: false,
    category: 'custom',
    createdAt: Date.now(),
  }
  setState((state) => ({ skills: [...state.skills, skill] }))
  persist()
  return skill
}

export const updateSkill = (
  id: string,
  input: { name: string; prompt: string; enabled: boolean }
) => {
  setState((state) => ({
    skills: state.skills.map((skill) => (skill.id === id ? { ...skill, ...input } : skill)),
  }))
  persist()
}

export const removeSkill = (id: string) => {
  const skill = getState().skills.find((entry) => entry.id === id)
  if (skill?.builtIn) {
    return false
  }
  setState((state) => ({ skills: state.skills.filter((entry) => entry.id !== id) }))
  persist()
  return true
}

export const toggleSkill = (id: string, enabled: boolean) => {
  setState((state) => ({
    skills: state.skills.map((skill) => (skill.id === id ? { ...skill, enabled } : skill)),
  }))
  persist()
}

// ---------- 工具 ----------

export const setToolConfig = (
  key: ToolEntry['key'],
  config: { enabled?: boolean; permission?: ToolPermission }
) => {
  setState((state) => ({
    tools: state.tools.map((tool) => (tool.key === key ? { ...tool, ...config } : tool)),
  }))
  persist()
}

// ---------- 连接 ----------

/** MCP 服务器对应的连接记录（登记 / 测试状态） */
export const upsertConnection = (
  connection: Omit<Connection, 'id' | 'createdAt'> & { id?: string }
) => {
  const id = connection.id ?? `mcp:${connection.name}`
  setState((state) => {
    const exists = state.connections.some((entry) => entry.id === id)
    return {
      connections: exists
        ? state.connections.map((entry) =>
            entry.id === id ? { ...entry, ...connection, id } : entry
          )
        : [...state.connections, { ...connection, id, createdAt: Date.now() }],
    }
  })
  persist()
}

export const removeConnection = (id: string) => {
  setState((state) => ({ connections: state.connections.filter((entry) => entry.id !== id) }))
  persist()
}

// ---------- 应用连接（Gmail / Drive / GitHub…） ----------

/** 保存应用令牌（仅本机），可立即测试 */
export const saveAppConnection = (app: ConnectionApp, token: string): AppConnection => {
  const trimmed = token.trim()
  setState((state) => {
    const existing = state.appConnections.find((entry) => entry.app === app)
    const next: AppConnection = {
      id: `app:${app}`,
      app,
      token: trimmed,
      account: existing?.account ?? null,
      status: 'unknown',
      detail: null,
      lastTestedAt: null,
      createdAt: existing?.createdAt ?? Date.now(),
      via: 'local',
    }
    return {
      appConnections: existing
        ? state.appConnections.map((entry) => (entry.app === app ? next : entry))
        : [...state.appConnections, next],
    }
  })
  persist()
  return getState().appConnections.find((entry) => entry.app === app) as AppConnection
}

/** OAuth 授权完成（本地插件服务器）：本机不存令牌，只登记「已授权」状态 */
export const saveServerConnection = (app: ConnectionApp, account: string | null): void => {
  setState((state) => {
    const existing = state.appConnections.find((entry) => entry.app === app)
    const next: AppConnection = {
      id: `app:${app}`,
      app,
      token: '',
      account,
      status: 'ok',
      detail: 'oauth',
      lastTestedAt: Date.now(),
      createdAt: existing?.createdAt ?? Date.now(),
      via: 'server',
    }
    return {
      appConnections: existing
        ? state.appConnections.map((entry) => (entry.app === app ? next : entry))
        : [...state.appConnections, next],
    }
  })
  persist()
}

/** 真实测试应用连接：调用该服务官方 API，成功取回账号信息 */
export const testAppConnection = async (
  app: ConnectionApp
): Promise<{ ok: boolean; account: string | null; detail: string | null }> => {
  const entry = getState().appConnections.find((item) => item.app === app)
  if (!entry) {
    return { ok: false, account: null, detail: 'not connected' }
  }
  // OAuth 连接：令牌在本地插件服务器 —— 浏览器里没有令牌可测，
  // 如实返回授权状态（测试 = 确认服务器金库里有该应用）
  if (entry.via === 'server') {
    return { ok: true, account: entry.account, detail: 'oauth (local server vault)' }
  }
  const result = await getAppDefinition(app).test(entry.token)
  setState((state) => ({
    appConnections: state.appConnections.map((item) =>
      item.app === app
        ? {
            ...item,
            status: result.ok ? 'ok' : 'error',
            account: result.account,
            detail: result.detail,
            lastTestedAt: Date.now(),
          }
        : item
    ),
  }))
  persist()
  return result
}

export const removeAppConnection = (app: ConnectionApp) => {
  setState((state) => ({
    appConnections: state.appConnections.filter((entry) => entry.app !== app),
  }))
  persist()
}

// ---------- 插件工具启停（会话侧） ----------

/** 启用 / 停用某个已连接应用的会话工具（断开连接时同步清理） */
export const setPluginAppDisabled = (app: ConnectionApp, disabled: boolean) => {
  setState((state) => ({
    pluginAppsDisabled: disabled
      ? state.pluginAppsDisabled.includes(app)
        ? state.pluginAppsDisabled
        : [...state.pluginAppsDisabled, app]
      : state.pluginAppsDisabled.filter((item) => item !== app),
  }))
  persist()
}

/** 测试 MCP / HTTP 端点连通性：8 秒超时；结果写入通知中心由调用方处理 */
export const testConnection = async (url: string): Promise<{ ok: boolean; message: string }> => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, { method: 'GET', signal: controller.signal, mode: 'cors' })
    return { ok: response.ok, message: `HTTP ${response.status}` }
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'unreachable',
    }
  } finally {
    window.clearTimeout(timer)
  }
}
