// Gemo Worker — Composio v3/v3.1 client (server-side only).
//
// Mirrors the current @composio/core SDK behaviour over the REST API it wraps
// (sessions API, toolkits, auth configs, connected accounts, tool execution).
// Every call below runs inside the Worker with COMPOSIO_API_KEY; nothing here
// is ever exposed to the frontend. Each Composio user is keyed by the Firebase
// UID, so connections are strictly per-user and never shared.

const BASE = 'https://backend.composio.dev';
const V31 = `${BASE}/api/v3.1`;
const V3 = `${BASE}/api/v3`;

export class ComposioError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 502, code = 'composio_error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const request = async (
  apiKey: string,
  url: string,
  init: RequestInit & { api?: 'v31' | 'v3' } = {},
): Promise<Response> => {
  const response = await fetch(url, {
    ...init,
    headers: {
      'x-api-key': apiKey,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  return response;
};

const readJson = async <T>(response: Response): Promise<T> => {
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    const err = payload as { message?: string; error?: { message?: string; errors?: string[] } } | null;
    const message =
      err?.error?.message ??
      err?.message ??
      (err?.error?.errors?.join('; ') ?? `Composio request failed (${response.status})`);
    throw new ComposioError(message, response.status === 401 || response.status === 403 ? 502 : response.status);
  }
  return payload as T;
};

// ---------------------------------------------------------------------------
// In-memory caches (per isolate). Short TTLs keep dashboards live while
// avoiding a Composio round-trip on every keystroke.
// ---------------------------------------------------------------------------

interface ToolkitRecord {
  slug: string;
  name: string;
  logo: string;
  description: string;
  categories: string[];
  toolsCount: number;
  authSchemes: string[];
  managedSchemes: string[];
  noAuth: boolean;
}

let toolkitCache: { items: ToolkitRecord[]; at: number } | null = null;
const TOOLKIT_TTL_MS = 60 * 60 * 1000;

let authConfigCache: { items: AuthConfigRecord[]; at: number } | null = null;
const AUTH_CONFIG_TTL_MS = 5 * 60 * 1000;

interface AuthConfigRecord {
  id: string;
  toolkitSlug: string;
  authScheme: string;
  managed: boolean;
  status: string;
}

export const invalidateCaches = (): void => {
  toolkitCache = null;
  authConfigCache = null;
};

// ---------------------------------------------------------------------------
// Toolkits catalog
// ---------------------------------------------------------------------------

export const listToolkits = async (apiKey: string): Promise<ToolkitRecord[]> => {
  if (toolkitCache && Date.now() - toolkitCache.at < TOOLKIT_TTL_MS) return toolkitCache.items;
  const items: ToolkitRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 8 && (page === 0 || cursor); page += 1) {
    const query = new URLSearchParams({ limit: '250', include_custom: 'false' });
    if (cursor) query.set('cursor', cursor);
    const payload = await readJson<{
      items?: Array<Record<string, unknown>>;
      next_cursor?: string;
    }>(await request(apiKey, `${V31}/toolkits?${query.toString()}`));
    for (const raw of payload.items ?? []) {
      const meta = (raw.meta ?? {}) as Record<string, unknown>;
      items.push({
        slug: String(raw.slug ?? ''),
        name: String(raw.name ?? raw.app ?? raw.slug ?? ''),
        logo: String(meta.logo ?? ''),
        description: String(meta.description ?? ''),
        categories: ((meta.categories as Array<{ id?: string }> | undefined) ?? [])
          .map((category) => String(category.id ?? '')).filter(Boolean),
        toolsCount: Number(meta.tools_count ?? 0),
        authSchemes: ((raw.auth_schemes as string[] | undefined) ?? []).map(String),
        managedSchemes: ((raw.composio_managed_auth_schemes as string[] | undefined) ?? []).map(String),
        noAuth: Boolean(raw.no_auth),
      });
    }
    cursor = payload.next_cursor || undefined;
  }
  // v1.29.0：目录只展示真正可完成连接的工具集 —— NO_AUTH 工具集在当前
  // Composio API 下无法通过托管流程连接（隐式配置不可用），继续隐藏。
  const usable = items.filter((item) => item.slug && item.toolsCount > 0 && !item.noAuth);
  toolkitCache = { items: usable, at: Date.now() };
  return usable;
};

export const searchToolkits = async (apiKey: string, search: string): Promise<ToolkitRecord[]> => {
  const term = search.trim().toLowerCase();
  if (!term) return listToolkits(apiKey);
  // Server-side search first (fresh results for newly added toolkits), merged
  // with the cached catalog for stable metadata.
  const query = new URLSearchParams({ search: term, limit: '50' });
  const payload = await readJson<{ items?: Array<Record<string, unknown>> }>(
    await request(apiKey, `${V31}/toolkits?${query.toString()}`),
  );
  const remote = new Map<string, ToolkitRecord>();
  for (const raw of payload.items ?? []) {
    const meta = (raw.meta ?? {}) as Record<string, unknown>;
    const slug = String(raw.slug ?? '');
    if (!slug) continue;
    remote.set(slug, {
      slug,
      name: String(raw.name ?? raw.app ?? slug),
      logo: String(meta.logo ?? ''),
      description: String(meta.description ?? ''),
      categories: ((meta.categories as Array<{ id?: string }> | undefined) ?? [])
        .map((category) => String(category.id ?? '')).filter(Boolean),
      toolsCount: Number(meta.tools_count ?? 0),
      authSchemes: ((raw.auth_schemes as string[] | undefined) ?? []).map(String),
      managedSchemes: ((raw.composio_managed_auth_schemes as string[] | undefined) ?? []).map(String),
      noAuth: Boolean(raw.no_auth),
    });
  }
  const catalog = await listToolkits(apiKey);
  const merged = new Map(catalog.map((item) => [item.slug, item]));
  for (const [slug, item] of remote) {
    if (!merged.has(slug)) merged.set(slug, item);
  }
  return [...merged.values()].filter(
    (item) =>
      item.toolsCount > 0 &&
      !item.noAuth &&
      (item.slug.includes(term) || item.name.toLowerCase().includes(term) ||
        item.description.toLowerCase().includes(term)),
  );
};

// ---------------------------------------------------------------------------
// Auth configs — resolve or auto-create a Composio-managed config per toolkit
// ---------------------------------------------------------------------------

const listAuthConfigs = async (apiKey: string): Promise<AuthConfigRecord[]> => {
  if (authConfigCache && Date.now() - authConfigCache.at < AUTH_CONFIG_TTL_MS) return authConfigCache.items;
  const items: AuthConfigRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5 && (page === 0 || cursor); page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    const payload = await readJson<{ items?: Array<Record<string, unknown>>; next_cursor?: string }>(
      await request(apiKey, `${V31}/auth_configs?${query.toString()}`),
    );
    for (const raw of payload.items ?? []) {
      const toolkit = (raw.toolkit ?? {}) as { slug?: string };
      items.push({
        id: String(raw.id ?? ''),
        toolkitSlug: String(toolkit.slug ?? ''),
        authScheme: String(raw.auth_scheme ?? ''),
        managed: Boolean(raw.is_composio_managed),
        status: String(raw.status ?? 'ACTIVE'),
      });
    }
    cursor = payload.next_cursor || undefined;
  }
  authConfigCache = { items, at: Date.now() };
  return items;
};

export const resolveAuthConfig = async (apiKey: string, slug: string): Promise<AuthConfigRecord> => {
  const configs = await listAuthConfigs(apiKey);
  const matches = configs.filter((config) => config.toolkitSlug === slug && config.status === 'ACTIVE');
  const managed = matches.find((config) => config.managed);
  if (managed) return managed;
  if (matches.length > 0) return matches[0];

  // v1.29.0：auto-create the right scheme — NO_AUTH toolkits get a NO_AUTH
  // config (instant connect); everything else gets Composio-managed OAuth2.
  const toolkits = await listToolkits(apiKey);
  const scheme = toolkits.find((toolkit) => toolkit.slug === slug)?.authSchemes.includes('NO_AUTH')
    ? 'NO_AUTH'
    : 'OAUTH2';
  const created = await readJson<{ auth_config?: { id?: string }; id?: string }>(
    await request(apiKey, `${V31}/auth_configs`, {
      method: 'POST',
      body: JSON.stringify({
        toolkit: { slug },
        auth_scheme: scheme,
        name: `gemo-${slug}`,
        ...(scheme === 'OAUTH2' ? { use_composio_managed_auth: true } : {}),
      }),
    }),
  );
  const id = created.auth_config?.id ?? created.id;
  if (!id) throw new ComposioError(`Could not create managed auth config for ${slug}`, 502, 'auth_config_failed');
  const record: AuthConfigRecord = {
    id,
    toolkitSlug: slug,
    authScheme: scheme,
    managed: scheme === 'OAUTH2',
    status: 'ACTIVE',
  };
  authConfigCache = null; // force refresh next call
  return record;
};

// ---------------------------------------------------------------------------
// Connected accounts (per Firebase UID)
// ---------------------------------------------------------------------------

export type ConnectionStatus = 'connected' | 'pending' | 'expired' | 'error';

export interface ConnectionRecord {
  authConfigId?: string;
  id: string;
  slug: string;
  status: ConnectionStatus;
  authScheme: string;
  createdAt: string | null;
}

const mapStatus = (raw: string): ConnectionStatus => {
  switch (raw) {
    case 'ACTIVE':
      return 'connected';
    case 'INITIALIZING':
    case 'INITIATED':
    case 'PENDING':
      return 'pending';
    case 'EXPIRED':
      return 'expired';
    default:
      return 'error';
  }
};

export const listConnections = async (apiKey: string, uid: string): Promise<ConnectionRecord[]> => {
  const out: ConnectionRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 4 && (page === 0 || cursor); page += 1) {
    const query = new URLSearchParams({ user_uuid: uid, limit: '50' });
    if (cursor) query.set('cursor', cursor);
    const payload = await readJson<{ items?: Array<Record<string, unknown>>; next_cursor?: string }>(
      await request(apiKey, `${V31}/connected_accounts?${query.toString()}`),
    );
    for (const raw of payload.items ?? []) {
      // The upstream list endpoint does not reliably honour user filters, so
      // isolation is enforced HERE: an account is returned only when its own
      // user_id equals the authenticated Firebase UID. Cross-user access is
      // impossible through this path.
      const owner = String(raw.user_id ?? '');
      if (owner !== uid) continue;
      const toolkit = (raw.toolkit ?? {}) as { slug?: string };
      const authConfig = (raw.auth_config ?? {}) as { auth_scheme?: string; id?: string };
      out.push({
        id: String(raw.id ?? ''),
        slug: String(toolkit.slug ?? ''),
        status: mapStatus(String(raw.status ?? 'FAILED')),
        authScheme: String(authConfig.auth_scheme ?? 'OAUTH2'),
        // v1.32.0: diagnostics only — the auth config behind this connection
        // (never a token; ids are truncated at the debug endpoint).
        authConfigId: authConfig.id ? String(authConfig.id) : undefined,
        createdAt: raw.created_at ? String(raw.created_at) : null,
      });
    }
    cursor = payload.next_cursor || undefined;
  }
  return out;
};

export interface ConnectLink {
  connectedAccountId: string;
  redirectUrl: string;
  expiresAt: string | null;
}

export const createConnectLink = async (
  apiKey: string,
  slug: string,
  uid: string,
): Promise<ConnectLink> => {
  // v1.29.0：NO_AUTH 工具集不需要（也不允许）创建 auth config —— 直接为该
  // 用户创建连接账户，Composio 会即时返回 ACTIVE（无跳转、无登录）。
  // v1.29.0：NO_AUTH 工具集 —— 查找（或让 Composio 惰性生成）隐式 NO_AUTH 配置，
  // 命中即用标准 auth_config_id 直接创建连接账户（即时 ACTIVE，无跳转）。
  const toolkits0 = await listToolkits(apiKey);
  if (toolkits0.find((toolkit) => toolkit.slug === slug)?.noAuth === true) {
    try {
      const payload = await readJson<{ items?: Array<Record<string, unknown>> }>(
        await request(apiKey, `${V31}/auth_configs?toolkit_slug=${encodeURIComponent(slug)}&limit=20`),
      );
      const implicit = (payload.items ?? [])
        .map((raw) => ({
          id: String(raw.id ?? ''),
          scheme: String(raw.auth_scheme ?? ''),
          status: String(raw.status ?? ''),
        }))
        .find((item) => item.id && (item.scheme === 'NO_AUTH' || item.status === 'ACTIVE'));
      if (implicit) {
        const created = await readJson<{ id?: string }>(
          await request(apiKey, `${V3}/connected_accounts`, {
            method: 'POST',
            body: JSON.stringify({ auth_config_id: implicit.id, user_id: uid }),
          }),
        );
        return { connectedAccountId: created.id ?? '', redirectUrl: '', expiresAt: null };
      }
    } catch (error) {
      throw new ComposioError(
        `NO_AUTH connect for ${slug} unavailable: ${error instanceof Error ? error.message : String(error)}`,
        502,
        'no_auth_connect_failed',
      );
    }
    throw new ComposioError(
      `Toolkit ${slug} needs no login but Composio exposes no NO_AUTH config — pick another app or connect via OAuth.`,
      502,
      'no_auth_connect_failed',
    );
  }
  const config = await resolveAuthConfig(apiKey, slug);
  const payload = await readJson<{
    connected_account_id?: string;
    redirect_url?: string;
    expires_at?: string;
  }>(
    await request(apiKey, `${V3}/connected_accounts/link`, {
      method: 'POST',
      body: JSON.stringify({ auth_config_id: config.id, user_id: uid }),
    }),
  );
  if (!payload.redirect_url) {
    throw new ComposioError(`Composio did not return a connect URL for ${slug}`, 502, 'no_redirect');
  }
  return {
    connectedAccountId: payload.connected_account_id ?? '',
    redirectUrl: payload.redirect_url,
    expiresAt: payload.expires_at ?? null,
  };
};

/**
 * v1.32.0 — safe connection diagnostics (user-requested). Returns NON-sensitive
 * identifiers only: the Firebase UID appears as a SHA-256 prefix, connection /
 * auth-config ids are truncated, statuses are exact. Never includes OAuth
 * tokens, API keys or email content.
 */
export const connectionDiagnostics = async (
  apiKey: string,
  uid: string,
): Promise<{
  uidHash: string;
  rawCount: number;
  ownedCount: number;
  connections: Array<Record<string, string | null>>;
  discoveredToolkits: string[];
}> => {
  const hashPrefix = async (value: string): Promise<string> => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest))
      .slice(0, 6)
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  };
  const uidHash = await hashPrefix(uid);
  // v1.32.1 — upstream truth: fetch one raw page straight from Composio and
  // compare EACH upstream owner against the caller (hashed). This proves the
  // identity mapping end-to-end (connect-link user_id == upstream owner ==
  // listing owner) without ever exposing the raw ids.
  const query = new URLSearchParams({ user_uuid: uid, limit: '50' });
  const upstream = await readJson<{ items?: Array<Record<string, unknown>> }>(
    await request(apiKey, `${V31}/connected_accounts?${query.toString()}`),
  );
  const rawItems = upstream.items ?? [];
  const connections = await listConnections(apiKey, uid);
  const discovered = new Set((await listAgentTools(apiKey, uid)).map((tool) => tool.toolkit));
  return {
    uidHash,
    rawCount: rawItems.length,
    ownedCount: connections.length,
    connections: await Promise.all(
      rawItems.map(async (raw) => {
        const owner = String(raw.user_id ?? '');
        const toolkit = (raw.toolkit ?? {}) as { slug?: string };
        const authConfig = (raw.auth_config ?? {}) as { id?: string };
        return {
          id: raw.id ? `${String(raw.id).slice(0, 10)}…` : null,
          toolkit: toolkit.slug ?? null,
          status: String(raw.status ?? 'UNKNOWN'),
          authConfigId: authConfig.id ? `${authConfig.id.slice(0, 10)}…` : null,
          upstreamOwnerHash: await hashPrefix(owner),
          ownershipMatch: owner === uid,
          discoveredByTools: toolkit.slug ? discovered.has(String(toolkit.slug)) : false,
          createdAt: raw.created_at ? String(raw.created_at) : null,
        };
      }),
    ),
  };
};

export const disconnect = async (apiKey: string, uid: string, connectedAccountId: string): Promise<void> => {
  // Ownership check first: a caller must never be able to delete another
  // user's connection by guessing its id.
  const owned = await listConnections(apiKey, uid);
  const target = owned.find((connection) => connection.id === connectedAccountId);
  if (!target) {
    throw new ComposioError('Connected account not found for this user', 404, 'not_owned');
  }
  // v1.35.0 (user spec §3): Disconnect means the WHOLE toolkit goes. Repeated
  // OAuth attempts leave several rows for the same slug; deleting one row let
  // the survivors keep the card showing Connected/Expired ("Disconnect does
  // not work reliably"). Revoke every OWNED connection of this slug — never
  // touching rows that belong to other users. Any upstream failure aborts.
  const doomed = owned.filter((connection) => connection.slug === target.slug);
  for (const connection of doomed) {
    const response = await request(
      apiKey,
      `${V31}/connected_accounts/${encodeURIComponent(connection.id)}`,
      { method: 'DELETE' },
    );
    await readJson<unknown>(response);
  }
};

// ---------------------------------------------------------------------------
// Sessions API — tool discovery + execution (the SDK's session.tools()/execute)
// ---------------------------------------------------------------------------

export interface AgentTool {
  slug: string;
  name: string;
  description: string;
  parameters: unknown;
  toolkit: string;
  logo: string;
}

const META_TOOL_PREFIX = 'COMPOSIO_';
// Keep the declared tool set inside every model's comfortable tool budget.
const MAX_AGENT_APPS = 8;
const MAX_AGENT_TOOLS = 120;

export const listAgentTools = async (apiKey: string, uid: string): Promise<AgentTool[]> => {
  // v1.29.0 (root fix for "discovery without execution"): the tool_router
  // session API only exposes search/meta tools, which left the model doing
  // discovery-only loops with nothing executable. Instead, list the REAL
  // actions of every CONNECTED toolkit straight from the v3 tools catalog —
  // each entry carries its action slug + full input schema and is immediately
  // executable through tools/execute with this user's connected account.
  const connections = await listConnections(apiKey, uid);
  const slugs = [
    ...new Set(
      connections
        .filter((connection) => connection.status === 'connected')
        .map((connection) => connection.slug),
    ),
  ].slice(0, MAX_AGENT_APPS);
  const tools: AgentTool[] = [];
  for (const slug of slugs) {
    let items: Array<Record<string, unknown>> | null = null;
    // v1.36.0 (user-spec §4 — the REAL reason an active connection exposed no
    // tools): the v3 catalog IGNORES the `toolkits` filter and returns tools of
    // unrelated toolkits (verified live: toolkits=gmail → 100 items, 100%
    // 0xarchive/0codekit). The old code accepted any non-empty response, so
    // gmail counted 0 real gmail tools → CONNECTED_BUT_TOOLS_UNAVAILABLE on
    // every real account, while the runtime even registered foreign tools.
    // `toolkit_slug` is the param that actually filters (live: 23/23 gmail).
    // Try it first and NEVER trust an upstream filter blindly: accept items
    // only if they all belong to the queried toolkit slug.
    for (const param of ['toolkit_slug', 'toolkits']) {
      const query = new URLSearchParams({ [param]: slug, limit: '100' });
      try {
        const payload = await readJson<{ items?: Array<Record<string, unknown>> }>(
          await request(apiKey, `${V3}/tools?${query.toString()}`),
        );
        const rows = payload.items ?? [];
        if (
          rows.length > 0 &&
          rows.every((raw) => {
            const toolkit = (raw.toolkit ?? {}) as { slug?: string };
            return String(toolkit.slug ?? '') === slug;
          })
        ) {
          items = rows;
          break;
        }
        if (param === 'toolkits') items = [];
      } catch {
        /* try the next param spelling */
      }
    }
    if (!items || items.length === 0) continue;
    for (const raw of items) {
      const toolSlug = String(raw.slug ?? '');
      if (!toolSlug || toolSlug.startsWith(META_TOOL_PREFIX)) continue;
      const toolkit = (raw.toolkit ?? {}) as { slug?: string; logo?: string };
      tools.push({
        slug: toolSlug,
        name: String(raw.name ?? toolSlug.toLowerCase()),
        description: String(raw.description ?? ''),
        parameters:
          raw.input_parameters ??
          raw.parameters ??
          { type: 'object', properties: {} },
        toolkit: String(toolkit.slug ?? slug),
        logo: String(toolkit.logo ?? ''),
      });
      if (tools.length >= MAX_AGENT_TOOLS) return tools;
    }
  }
  return tools;
};

export interface SkillsSearchResult {
  ok: boolean;
  data: unknown;
  failed?: boolean;
}

/**
 * v1.31.0 — official Composio Skills workflow (docs.composio.dev/docs/skills):
 * semantic tool search by natural-language use_case, executed INSIDE a tool
 * router session (meta tools fail outside one). Returns primary/related tool
 * slugs with schemas and — when a matching skill exists — the recommended plan
 * steps and known pitfalls. Optional skill fields are tolerated as absent.
 */
export const searchSessionTools = async (
  apiKey: string,
  uid: string,
  useCase: string,
): Promise<SkillsSearchResult> => {
  if (!useCase.trim()) {
    return { ok: false, data: { message: 'use_case is required' }, failed: true };
  }
  const session = await readJson<{ session_id?: string }>(
    await request(apiKey, `${V31}/tool_router/session`, {
      method: 'POST',
      body: JSON.stringify({ user_id: uid }),
    }),
  );
  const sessionId = session.session_id;
  if (!sessionId) throw new ComposioError('Composio session creation failed', 502, 'session_failed');

  const attempts: Array<{ url: string; body: Record<string, unknown> }> = [
    { url: `${V31}/tool_router/session/${sessionId}/tools/execute/COMPOSIO_SEARCH_TOOLS`, body: { arguments: { use_case: useCase } } },
    { url: `${V31}/tool_router/session/${sessionId}/execute`, body: { tool_slug: 'COMPOSIO_SEARCH_TOOLS', arguments: { use_case: useCase } } },
    { url: `${V31}/tools/execute/COMPOSIO_SEARCH_TOOLS`, body: { user_id: uid, arguments: { use_case: useCase } } },
  ];
  let lastError = 'unknown';
  for (const target of attempts) {
    try {
      const response = await request(apiKey, target.url, {
        method: 'POST',
        body: JSON.stringify(target.body),
      });
      const text = await response.text();
      let payload: unknown = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = { raw: text };
      }
      const record = payload as {
        successful?: boolean;
        data?: unknown;
        error?: string;
        authError?: { message?: string } | null;
      } | null;
      if (record?.authError?.message) {
        lastError = record.authError.message;
        continue;
      }
      if (!response.ok) {
        lastError = record?.error ?? `search failed (${response.status})`;
        continue;
      }
      return { ok: Boolean(record?.successful ?? true), data: record?.data ?? payload };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  return { ok: false, data: { message: lastError }, failed: true };
};

export interface ExecuteResult {
  ok: boolean;
  data: unknown;
  authRequired: boolean;
  failed?: boolean;
}

export const executeTool = async (
  apiKey: string,
  uid: string,
  slug: string,
  args: Record<string, unknown>,
): Promise<ExecuteResult> => {
  const response = await request(apiKey, `${V31}/tools/execute/${encodeURIComponent(slug)}`, {
    method: 'POST',
    body: JSON.stringify({ user_id: uid, arguments: args, version: 'latest' }),
  });
  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { raw: text };
  }
  const record = payload as {
    successful?: boolean;
    data?: unknown;
    error?: string;
    authError?: { message?: string; redirect_url?: string } | null;
  } | null;

  const authRequired = Boolean(record?.authError?.redirect_url);
  if (!response.ok && !authRequired) {
    const message =
      record?.error ?? record?.authError?.message ?? `Tool execution failed (${response.status})`;
    return { ok: false, data: { message }, authRequired: false, failed: true };
  }
  return {
    ok: Boolean(record?.successful ?? response.ok),
    data: record?.data ?? payload,
    authRequired,
  };
};
