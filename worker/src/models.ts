export interface PublicModel {
  id: string;
  object: 'model';
  created: number;
  owned_by: 'gemo';
  display_name: string;
  upstream_id: string;
  context_window: number;
  max_output_tokens: number;
  description: string;
}

export const MODEL_RENAMES: Readonly<Record<string, string>> = {
  // Canonical Gemo Cloud ids (what /v1/models advertises).
  'gemo-free': 'openrouter:free-fast',
  'super-gemo': 'openrouter:free-strong',
  'gemo-lite': '@cf/mistralai/mistral-small-3.1-24b-instruct',
  // Legacy ids — accepted for backward compatibility, same live chains.
  'gemo-flash': 'openrouter:free-fast',
  'gemo-max': 'openrouter:free-strong',
  'mimo-v2.6-flash': 'openrouter:free-fast',
  'mimo-v2.6-pro': 'openrouter:free-strong',
  'mimo-v2.6-pro-ultraspeed': 'openrouter:free-fast',
};

export const OPENROUTER_CHAINS: Readonly<Record<'free-fast' | 'free-strong', readonly string[]>> = {
  'free-fast': [
    'nvidia/nemotron-3.5-lightning:free',
    'baidu/ernie-5.5-flash-preview:free',
    'particle-ai/particle-1:free',
    'recursive/flint-v1.1:free',
    'google/gemma-4-31b-it:free',
    'liquid/lfm-3-1.7b:free',
  ],
  'free-strong': [
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'nvidia/nemotron-3.5-super-vl:free',
    'baidu/ernie-5.5-flash-preview:free',
    'particle-ai/particle-1:free',
    'nvidia/nemotron-3.5-lightning:free',
  ],
};

export const isWorkersAiModel = (upstreamModel: string): boolean =>
  upstreamModel.startsWith('@cf/');

export const isOpenRouterModel = (upstreamModel: string): boolean =>
  upstreamModel.startsWith('openrouter:');

export const openRouterChainOf = (upstreamModel: string): readonly string[] =>
  OPENROUTER_CHAINS[
    upstreamModel.slice('openrouter:'.length) as keyof typeof OPENROUTER_CHAINS
  ] ?? OPENROUTER_CHAINS['free-fast'];

/** Legacy MiMo upstream for the graceful-degradation path (OpenRouter unset). */
export const MIMO_FALLBACK: Readonly<Record<string, string>> = {
  'openrouter:free-fast': 'mimo-v2.6-flash',
  'openrouter:free-strong': 'mimo-v2.6-pro',
};

export const GEMO_MODELS: readonly PublicModel[] = [
  {
    id: 'gemo-free',
    object: 'model',
    created: 1764806400, // 2025-12-04T00:00:00Z
    owned_by: 'gemo',
    display_name: 'Gemo Free',
    upstream_id: 'openrouter:free-fast',
    context_window: 1048576,
    max_output_tokens: 16384,
    description:
      'Gemo Free — the free everyday tier. Runs on OpenRouter free models (Nemotron Lightning & friends) with an automatic fallback chain.',
  },
  {
    id: 'super-gemo',
    object: 'model',
    created: 1764806400,
    owned_by: 'gemo',
    display_name: 'Super Gemo',
    upstream_id: 'openrouter:free-strong',
    context_window: 1048576,
    max_output_tokens: 32768,
    description:
      'Super Gemo — the most capable Gemo tier. Deep reasoning on the strongest OpenRouter free models (Nemotron 3 Ultra 550B) with an automatic fallback chain.',
  },
  {
    id: 'gemo-lite',
    object: 'model',
    created: 1764806400,
    owned_by: 'gemo',
    display_name: 'Gemo Lite',
    upstream_id: '@cf/mistralai/mistral-small-3.1-24b-instruct',
    context_window: 32768,
    max_output_tokens: 8192,
    description:
      'Lightweight Gemo tier on Cloudflare Workers AI (Mistral Small 3.1 24B) — quick light answers, runs last in the chain.',
  },
  {
    id: 'gemo-image',
    object: 'model',
    created: 1764806400,
    owned_by: 'gemo',
    display_name: 'Gemo Image',
    upstream_id: 'gemo-image',
    context_window: 0,
    max_output_tokens: 0,
    description: 'Built-in image generation on Cloudflare Workers AI (FLUX-1-schnell).',
  },
  {
    id: 'gemo-image-pro',
    object: 'model',
    created: 1764806400,
    owned_by: 'gemo',
    display_name: 'Gemo Image Pro',
    upstream_id: 'gemo-image-pro',
    context_window: 0,
    max_output_tokens: 0,
    description: 'Higher quality built-in image generation (Leonardo Phoenix 1.0).',
  },
];

/** The public id shown back to the client for each chain (upstream ids stay hidden). */
export const publicIdForUpstream = (upstreamModel: string): string => {
  if (upstreamModel === 'openrouter:free-fast') return 'gemo-free';
  if (upstreamModel === 'openrouter:free-strong') return 'super-gemo';
  if (upstreamModel.startsWith('@cf/')) return 'gemo-lite';
  return upstreamModel;
};

export const resolveUpstreamModel = (requested: string | undefined): string => {
  const key = (requested ?? '').trim().toLowerCase();
  return MODEL_RENAMES[key] ?? 'openrouter:free-fast';
};

export const modelsResponse = (): unknown => ({
  object: 'list',
  data: GEMO_MODELS.map((model) => ({
    id: model.id,
    object: model.object,
    created: model.created,
    owned_by: model.owned_by,
    // `name` is what Gemo's model discovery renders in the picker; keep both.
    name: model.display_name,
    display_name: model.display_name,
    description: model.description,
    context_window: model.context_window,
    context_length: model.context_window,
    max_output_tokens: model.max_output_tokens,
    input_modalities: model.id.startsWith('gemo-image')
      ? ['text']
      : model.id === 'gemo-lite'
        ? ['text']
        : ['text', 'image'],
    output_modalities: model.id.startsWith('gemo-image') ? ['image'] : ['text'],
  })),
});

/* ---------------------------------------------------------------------------
 * R11 (user order: «شوف مشكله تبع provider is busy..... تضخر صلح من عروق
 * مشكله») — chain-model cooldown memory.
 *
 * Root cause: free-tier OpenRouter models 429 often, and the chain walked the
 * SAME order for every request, so the same busy model was tried first again
 * and again — the client kept seeing "Provider is busy" for every turn.
 *
 * Fix at the root: a model that just answered 429 goes on an in-memory
 * cooldown (per isolate) and is demoted to the tail of its chain for
 * subsequent requests in the same isolate; fresh models are tried first.
 * When everything is cooling, the model whose cooldown expires soonest
 * leads, so the chain never dead-ends. Cooldown honors the upstream
 * Retry-After header when present.
 * ------------------------------------------------------------------------ */

const chainCooldowns = new Map<string, number>();

/** Seconds clamped to a sane window (0..10 min). */
const clampCooldownSeconds = (seconds: number): number =>
  Number.isFinite(seconds) && seconds > 0 ? Math.min(600, Math.ceil(seconds)) : 90;

export const markChainModelLimited = (
  upstreamModel: string,
  retryAfterSeconds: number | null,
  now: number = Date.now(),
): void => {
  const seconds = clampCooldownSeconds(retryAfterSeconds ?? Number.NaN);
  const until = now + seconds * 1000;
  const previous = chainCooldowns.get(upstreamModel) ?? 0;
  chainCooldowns.set(upstreamModel, Math.max(until, previous));
};

const cooldownRemainingMs = (upstreamModel: string, now: number): number => {
  const until = chainCooldowns.get(upstreamModel) ?? 0;
  return Math.max(0, until - now);
};

/** True while the model's cooldown window is still open. */
export const isChainModelCooling = (upstreamModel: string, now: number = Date.now()): boolean =>
  cooldownRemainingMs(upstreamModel, now) > 0;

/**
 * Chain order for THIS request: cooling models demoted to the tail (keeping
 * relative order), fresh models first (keeping relative order). When every
 * model is cooling, the one expiring soonest leads so the wait is minimal.
 */
export const chainOrderFor = (chain: readonly string[], now: number = Date.now()): readonly string[] => {
  if (chain.length <= 1) {
    return chain;
  }
  const scored = chain.map((model) => ({ model, cooldown: cooldownRemainingMs(model, now) }));
  if (scored.every((entry) => entry.cooldown === 0)) {
    return chain;
  }
  if (scored.every((entry) => entry.cooldown > 0)) {
    // All busy: soonest-expiring first (shortest total wait).
    return [...scored]
      .sort((a, b) => a.cooldown - b.cooldown)
      .map((entry) => entry.model);
  }
  return [
    ...scored.filter((entry) => entry.cooldown === 0).map((entry) => entry.model),
    ...scored.filter((entry) => entry.cooldown > 0).map((entry) => entry.model),
  ];
};

/** Test/ops helper. */
export const resetChainCooldowns = (): void => {
  chainCooldowns.clear();
};
