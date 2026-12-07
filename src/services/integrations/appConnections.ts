/**
 * 应用连接（Connections）：Gmail、Google Drive、GitHub 等第三方服务的真实连接层。
 * - 令牌仅存本机 localStorage，永不上传；
 * - 「测试连接」发起真实 API 请求（这些服务的 API 均支持浏览器 CORS），
 *   成功时带回账号信息（邮箱 / 用户名 / 空间用量），失败时给出明确原因；
 * - 不伪造结果：服务端拒绝或网络阻断时如实展示错误。
 */

export type ConnectionApp =
  | 'gmail'
  | 'gdrive'
  | 'gcal'
  | 'github'
  | 'slack'
  | 'discord'
  | 'notion'
  | 'linear'
  | 'dropbox'
  | 'jira'
  | 'claude'
  | 'gitlab'
  | 'figma'
  | 'huggingface'
  | 'openai'
  | 'openrouter'
  | 'onedrive'

export type AppConnection = {
  /** 记录 ID（当前用 app 名作 ID，每应用一条连接） */
  id: string
  app: ConnectionApp
  /** 访问令牌（本机保存；via === 'server' 时令牌只在本地插件服务器，此处为空） */
  token: string
  /** 连接成功后取到的账号标识（邮箱 / 用户名） */
  account: string | null
  status: 'unknown' | 'ok' | 'error'
  detail: string | null
  lastTestedAt: number | null
  createdAt: number
  /** 连接方式：local = 本机令牌 / server = OAuth（令牌在本地插件服务器） */
  via?: 'local' | 'server'
}

/**
 * v1.1.1 Authentication Truth：每个集成如实声明其认证方式（用户规格：OAuth
 * 只用于真正支持 OAuth 的服务，绝不伪造兼容性）：
 * - oauth   ：服务官方支持 OAuth 授权流（本地授权服务 backend/plugin_server.py
 *             承接官方授权 + 令牌交换，前端绝不接触密钥）；
 * - apikey  ：服务只支持 API Key / 个人访问令牌（Claude 控制台、OpenAI 平台、
 *             OpenRouter 均为令牌制）—— 保留既有令牌连接方式，并在 UI 上
 *             与 OAuth 集成清晰区分。
 */
export type AppAuthType = 'oauth' | 'apikey'

export type AppDefinition = {
  app: ConnectionApp
  /** 名称 key（i18n） */
  nameKey: ConnectionAppNameKey
  /** 简介 key（i18n） */
  descKey: ConnectionAppDescKey
  /** 认证方式（v1.1.1）：oauth = 官方授权流 / apikey = API 令牌 */
  authType: AppAuthType
  /** 令牌获取指引链接（同时也是撤销令牌的管理页面） */
  tokenHelpUrl: string
  /** 真实权限范围（连接前在 Plugin Center 的权限说明窗口展示；插件只能使用这些 scope） */
  scopes: string[]
  /** 真实测试：携带令牌调用该服务的公开 API */
  test: (token: string) => Promise<{ ok: boolean; account: string | null; detail: string | null }>
}

/** OAuth 应用集合（官方授权流可用）；其余为 API Key 集成 */
export const OAUTH_APPS: readonly ConnectionApp[] = [
  'gmail',
  'gdrive',
  'gcal',
  'github',
  'slack',
  'discord',
  'notion',
  'linear',
  'dropbox',
  'jira',
  'gitlab',
  'figma',
  'huggingface',
  'onedrive',
]

export type ConnectionAppNameKey =
  | 'connAppNameGmail'
  | 'connAppNameGdrive'
  | 'connAppNameGcal'
  | 'connAppNameGithub'
  | 'connAppNameSlack'
  | 'connAppNameDiscord'
  | 'connAppNameNotion'
  | 'connAppNameLinear'
  | 'connAppNameDropbox'
  | 'connAppNameJira'
  | 'connAppNameClaude'
  | 'connAppNameGitlab'
  | 'connAppNameFigma'
  | 'connAppNameHuggingface'
  | 'connAppNameOpenai'
  | 'connAppNameOpenrouter'
  | 'connAppNameOnedrive'

export type ConnectionAppDescKey =
  | 'connAppDescGmail'
  | 'connAppDescGdrive'
  | 'connAppDescGcal'
  | 'connAppDescGithub'
  | 'connAppDescSlack'
  | 'connAppDescDiscord'
  | 'connAppDescNotion'
  | 'connAppDescLinear'
  | 'connAppDescDropbox'
  | 'connAppDescJira'
  | 'connAppDescClaude'
  | 'connAppDescGitlab'
  | 'connAppDescFigma'
  | 'connAppDescHuggingface'
  | 'connAppDescOpenai'
  | 'connAppDescOpenrouter'
  | 'connAppDescOnedrive'

/** 统一的请求封装：带超时，返回 { httpStatus, json } 或抛错 */
const requestJson = async (
  url: string,
  init: RequestInit,
  timeout = 10000
): Promise<{ status: number; json: unknown | null }> => {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, mode: 'cors' })
    const json = await response.json().catch(() => null)
    return { status: response.status, json }
  } finally {
    window.clearTimeout(timer)
  }
}

const googleStyleTest = (
  url: string,
  pickAccount: (json: Record<string, unknown>) => string | null,
  /** 令牌专用鉴权头（如 GitLab 的 PRIVATE-TOKEN）；默认只发 Authorization: Bearer */
  tokenHeader?: string
): AppDefinition['test'] => async (token: string) => {
  try {
    const { status, json } = await requestJson(url, {
      headers: {
        authorization: `Bearer ${token}`,
        ...(tokenHeader ? { [tokenHeader]: token } : {}),
      },
    })
    if (status === 401 || status === 403) {
      return { ok: false, account: null, detail: 'invalid token or scope' }
    }
    if (status >= 400) {
      return { ok: false, account: null, detail: `HTTP ${status}` }
    }
    if (!json || typeof json !== 'object') {
      return { ok: false, account: null, detail: 'unexpected response' }
    }
    return { ok: true, account: pickAccount(json as Record<string, unknown>), detail: null }
  } catch (error) {
    return {
      ok: false,
      account: null,
      detail:
        error instanceof DOMException && error.name === 'AbortError'
          ? 'timeout'
          : 'network blocked',
    }
  }
}

export const APP_DEFINITIONS: AppDefinition[] = [
  {
    app: 'gmail',
    authType: 'oauth',
    nameKey: 'connAppNameGmail',
    descKey: 'connAppDescGmail',
    tokenHelpUrl: 'https://developers.google.com/oauthplayground/',
    scopes: ['gmail.readonly — read messages and labels'],
    test: googleStyleTest('https://gmail.googleapis.com/gmail/v1/users/me/profile', (json) => {
      const address = json.emailAddress
      const total = json.messagesTotal
      return typeof address === 'string'
        ? `${address}${typeof total === 'number' ? ` · ${total} messages` : ''}`
        : null
    }),
  },
  {
    app: 'gdrive',
    authType: 'oauth',
    nameKey: 'connAppNameGdrive',
    descKey: 'connAppDescGdrive',
    tokenHelpUrl: 'https://developers.google.com/oauthplayground/',
    scopes: ['drive.readonly — see and download your files'],
    test: googleStyleTest(
      'https://www.googleapis.com/drive/v3/about?fields=user,storageQuota',
      (json) => {
        const user = json.user as { emailAddress?: string } | undefined
        const quota = json.storageQuota as { limit?: string; usage?: string } | undefined
        const usageGb =
          quota?.usage && quota.limit
            ? ` · ${(
                Number(quota.usage) / 1024 / 1024 / 1024
              ).toFixed(1)}/${(Number(quota.limit) / 1024 / 1024 / 1024).toFixed(0)} GB`
            : ''
        return user?.emailAddress ? `${user.emailAddress}${usageGb}` : null
      }
    ),
  },
  {
    app: 'gcal',
    authType: 'oauth',
    nameKey: 'connAppNameGcal',
    descKey: 'connAppDescGcal',
    tokenHelpUrl: 'https://developers.google.com/oauthplayground/',
    scopes: ['calendar.readonly — see your calendars and events'],
    test: googleStyleTest('https://www.googleapis.com/calendar/v3/calendars/primary', (json) => {
      const summary = json.summary
      return typeof summary === 'string' ? summary : null
    }),
  },
  {
    app: 'github',
    authType: 'oauth',
    nameKey: 'connAppNameGithub',
    descKey: 'connAppDescGithub',
    tokenHelpUrl: 'https://github.com/settings/tokens',
    scopes: ['repo — read repositories, issues and code', 'read:user — read your profile'],
    test: googleStyleTest('https://api.github.com/user', (json) => {
      const login = json.login
      return typeof login === 'string' ? `@${login}` : null
    }),
  },
  {
    app: 'slack',
    authType: 'oauth',
    nameKey: 'connAppNameSlack',
    descKey: 'connAppDescSlack',
    tokenHelpUrl: 'https://api.slack.com/tutorials/tracks/getting-a-token',
    scopes: ['search:read — search messages', 'channels:read — read channel info'],
    test: googleStyleTest(
      'https://slack.com/api/auth.test',
      (json) => (typeof json.user === 'string' ? String(json.user) : null)
    ),
  },
  {
    app: 'discord',
    authType: 'oauth',
    nameKey: 'connAppNameDiscord',
    descKey: 'connAppDescDiscord',
    tokenHelpUrl: 'https://discord.com/developers/applications',
    scopes: ['identify — read your profile', 'guilds — list your servers'],
    test: googleStyleTest(
      'https://discord.com/api/v10/users/@me',
      (json) => (typeof json.username === 'string' ? String(json.username) : null)
    ),
  },
  {
    app: 'notion',
    authType: 'oauth',
    nameKey: 'connAppNameNotion',
    descKey: 'connAppDescNotion',
    tokenHelpUrl: 'https://www.notion.so/profile/integrations',
    scopes: ['read content — read pages and databases shared with the integration'],
    test: async (token: string) => {
      try {
        const { status, json } = await requestJson('https://api.notion.com/v1/users/me', {
          headers: {
            authorization: `Bearer ${token}`,
            'notion-version': '2022-06-28',
          },
        })
        if (status >= 400) {
          return { ok: false, account: null, detail: `HTTP ${status}` }
        }
        const name = (json as { name?: string } | null)?.name ?? null
        return { ok: true, account: name, detail: null }
      } catch {
        return { ok: false, account: null, detail: 'network blocked' }
      }
    },
  },
  {
    app: 'linear',
    authType: 'oauth',
    nameKey: 'connAppNameLinear',
    descKey: 'connAppDescLinear',
    tokenHelpUrl: 'https://linear.app/settings/api',
    scopes: ['read — read issues, projects and teams'],
    test: async (token: string) => {
      try {
        const { status, json } = await requestJson('https://api.linear.app/graphql', {
          method: 'POST',
          headers: { authorization: token, 'content-type': 'application/json' },
          body: JSON.stringify({ query: '{ viewer { name email } }' }),
        })
        if (status >= 400) {
          return { ok: false, account: null, detail: `HTTP ${status}` }
        }
        const viewer = (json as { data?: { viewer?: { name?: string; email?: string } } } | null)
          ?.data?.viewer
        return { ok: true, account: viewer?.email ?? viewer?.name ?? null, detail: null }
      } catch {
        return { ok: false, account: null, detail: 'network blocked' }
      }
    },
  },
  {
    app: 'dropbox',
    authType: 'oauth',
    nameKey: 'connAppNameDropbox',
    descKey: 'connAppDescDropbox',
    tokenHelpUrl: 'https://www.dropbox.com/developers/apps',
    scopes: ['files.metadata.read — list and search files', 'files.content.read — download files'],
    test: async (token: string) => {
      try {
        const { status, json } = await requestJson('https://api.dropboxapi.com/2/users/get_current_account', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: '{}',
        })
        if (status >= 400) {
          return { ok: false, account: null, detail: `HTTP ${status}` }
        }
        const email = (json as { email?: string } | null)?.email ?? null
        return { ok: true, account: email, detail: null }
      } catch {
        return { ok: false, account: null, detail: 'network blocked' }
      }
    },
  },
  {
    app: 'jira',
    authType: 'oauth',
    nameKey: 'connAppNameJira',
    descKey: 'connAppDescJira',
    tokenHelpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    scopes: ['read:jira-user — read your profile', 'read:jira-work — read issues'],
    test: googleStyleTest('https://api.atlassian.com/me', (json) => {
      const name = json.name ?? json.account_id
      return typeof name === 'string' ? name : null
    }),
  },
  {
    app: 'claude',
    authType: 'apikey',
    nameKey: 'connAppNameClaude',
    descKey: 'connAppDescClaude',
    tokenHelpUrl: 'https://console.anthropic.com/settings/keys',
    scopes: ['api key — full account access'],
    test: async (token: string) => {
      try {
        const { status, json } = await requestJson('https://api.anthropic.com/v1/models?limit=100', {
          headers: {
            'x-api-key': token,
            'anthropic-version': '2023-06-01',
            // Anthropic 官方允许的浏览器直连标记
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        })
        if (status === 401 || status === 403) {
          return { ok: false, account: null, detail: 'invalid api key' }
        }
        if (status >= 400) {
          return { ok: false, account: null, detail: `HTTP ${status}` }
        }
        const data = (json as { data?: unknown[] } | null)?.data
        return {
          ok: true,
          account: Array.isArray(data) ? `${data.length} models available` : null,
          detail: null,
        }
      } catch (error) {
        return {
          ok: false,
          account: null,
          detail:
            error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'network blocked',
        }
      }
    },
  },
  {
    app: 'gitlab',
    authType: 'oauth',
    nameKey: 'connAppNameGitlab',
    descKey: 'connAppDescGitlab',
    tokenHelpUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens',
    scopes: ['read_api — read the API', 'read_repository — read repository files'],
    test: googleStyleTest(
      'https://gitlab.com/api/v4/user',
      (json) => {
        const login = json.username
        return typeof login === 'string' ? `@${login}` : null
      },
      // GitLab 个人访问令牌专用头
      'PRIVATE-TOKEN'
    ),
  },
  {
    app: 'figma',
    authType: 'oauth',
    nameKey: 'connAppNameFigma',
    descKey: 'connAppDescFigma',
    tokenHelpUrl: 'https://www.figma.com/developers/api#access-tokens',
    scopes: ['file_data:read — read files shared with the token'],
    test: googleStyleTest(
      'https://api.figma.com/v1/me',
      (json) => {
        const handle = json.handle ?? json.email
        return typeof handle === 'string' ? handle : null
      },
      // Figma 令牌专用头；同时保留 Bearer 以兼容 OAuth 访问令牌
      'X-Figma-Token'
    ),
  },
  {
    app: 'huggingface',
    authType: 'oauth',
    nameKey: 'connAppNameHuggingface',
    descKey: 'connAppDescHuggingface',
    tokenHelpUrl: 'https://huggingface.co/settings/tokens',
    scopes: ['read — read your profile and activity'],
    test: googleStyleTest('https://huggingface.co/api/whoami-v2', (json) => {
      const name = json.name
      return typeof name === 'string' ? name : null
    }),
  },
  {
    app: 'openai',
    authType: 'apikey',
    nameKey: 'connAppNameOpenai',
    descKey: 'connAppDescOpenai',
    tokenHelpUrl: 'https://platform.openai.com/api-keys',
    scopes: ['api key — full project access'],
    test: googleStyleTest('https://api.openai.com/v1/models', (json) => {
      const data = json.data
      return Array.isArray(data) ? `${data.length} models available` : null
    }),
  },
  {
    app: 'openrouter',
    authType: 'apikey',
    nameKey: 'connAppNameOpenrouter',
    descKey: 'connAppDescOpenrouter',
    tokenHelpUrl: 'https://openrouter.ai/settings/keys',
    scopes: ['api key — full account access'],
    test: googleStyleTest('https://openrouter.ai/api/v1/key', (json) => {
      const data = json.data as { label?: string; usage?: number; limit?: number | null } | undefined
      if (!data) {
        return null
      }
      const usage =
        typeof data.usage === 'number'
          ? ` · $${data.usage.toFixed(2)} used${typeof data.limit === 'number' ? ` / $${data.limit}` : ''}`
          : ''
      return `${data.label ?? 'key'}${usage}`
    }),
  },
  {
    app: 'onedrive',
    authType: 'oauth',
    nameKey: 'connAppNameOnedrive',
    descKey: 'connAppDescOnedrive',
    tokenHelpUrl: 'https://account.live.com/consent/Manage',
    scopes: ['Files.Read — read your files', 'User.Read — read your profile'],
    test: googleStyleTest('https://graph.microsoft.com/v1.0/me', (json) => {
      const account = json.userPrincipalName ?? json.displayName
      return typeof account === 'string' ? account : null
    }),
  },
]

export const getAppDefinition = (app: ConnectionApp): AppDefinition =>
  APP_DEFINITIONS.find((entry) => entry.app === app) ?? APP_DEFINITIONS[0]
