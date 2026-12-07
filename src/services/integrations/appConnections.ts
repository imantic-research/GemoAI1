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
  id: string
  app: ConnectionApp
  token: string
  account: string | null
  status: 'unknown' | 'ok' | 'error'
  detail: string | null
  lastTestedAt: number | null
  createdAt: number
  via?: 'local' | 'server'
}

export type AppAuthType = 'oauth' | 'apikey'

export type AppDefinition = {
  app: ConnectionApp
  nameKey: ConnectionAppNameKey
  descKey: ConnectionAppDescKey
  authType: AppAuthType
  tokenHelpUrl: string
  scopes: string[]
  test: (token: string) => Promise<{ ok: boolean; account: string | null; detail: string | null }>
}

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
