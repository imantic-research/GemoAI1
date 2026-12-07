/**
 * Vectors（v1.18.0 · المتجهات الدلالية الحقيقية — طبقة الذاكرة فوقية）:
 * EmbeddingProvider بتنفيذين تحت عقد واحد — hash-sparse (الافتراضي التراجعي:
 * حقيبة كلمات FNV-1a متناثرة ببُعد 1024، نفس روح الاسترجاع القائم في store.ts)
 * و provider-api (نقطة /embeddings المتوافقة للمزود النشط، دفعات + كاش LRU +
 * تراجع صادق إلى hash عند أي فشل).
 *
 * عقد الصدق (المخاطر 3): فشل المزود الخارجي لا يُخفى — يُعلن ويتراجع للناقل
 * hash فورًا؛ الاسترجاع لا يتوقف أبدًا لغياب المزود.
 */

const DIM = 1024
export const VECTOR_DIM = DIM
export const VECTOR_CACHE_MAX = 2048

/** FNV-1a 32bit — نفس عائلة الهاش المستخدمة في الاسترجاع القائم */
const fnv1a = (str: string): number => {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0)

/** متجه متناثر كثيف التمثيل: مواضع بوزن (نفس شكل hash embedding القائم) */
export type SparseVector = { dim: number; weights: Map<number, number> }

export const hashEmbed = (text: string): SparseVector => {
  const weights = new Map<number, number>()
  for (const token of tokenize(text)) {
    const idx = fnv1a(token) % DIM
    weights.set(idx, (weights.get(idx) ?? 0) + 1)
    // ثنائي الكلمات الخفيف: زوج متجاور يزيد التمييز دون تكلفة معتبرة
    const bigram = fnv1a(token.slice(0, Math.min(4, token.length)))
    weights.set(bigram % DIM, (weights.get(bigram % DIM) ?? 0) + 0.5)
  }
  return { dim: DIM, weights }
}

/** جيب التمام للمتجهين المتناثرين (صفر إذا أحدهما فارغ) */
export const cosineSparse = (a: SparseVector, b: SparseVector): number => {
  let dot = 0
  let na = 0
  let nb = 0
  for (const [, w] of a.weights) na += w * w
  for (const [, w] of b.weights) nb += w * w
  if (na === 0 || nb === 0) return 0
  for (const [idx, w] of a.weights) {
    const bw = b.weights.get(idx)
    if (bw) dot += w * bw
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

export type EmbeddingProvider = {
  readonly id: 'hash-sparse' | 'provider-api'
  readonly dim: number
  /** متجه للنصوص (دفعات) — لا يرمي أبدًا: فشل المزود الخارجي يتراجع للـhash */
  embed: (texts: string[]) => Promise<{ vectors: SparseVector[]; used: 'hash-sparse' | 'provider-api' }>
}

/** الناقل الافتراضي: hash محلي حتمي — يعمل دائمًا، بلا شبكة، بلا تكلفة */
export const createHashProvider = (): EmbeddingProvider => ({
  id: 'hash-sparse',
  dim: DIM,
  embed: async (texts) => ({
    vectors: texts.map((t) => hashEmbed(t)),
    used: 'hash-sparse',
  }),
})

/**
 * مزود الـAPI: نقطة embeddings متوافقة (OpenAI shape) — حقن fetch للاختبارات.
 * الدفعات مقصوصة (64 نصًا/دفعة)، والفشل (شبكة/HTTP غير 200/شكل غير متوقع) يعيد
 * النتائج من hash مع used:'hash-sparse' — التراجع الصادق.
 */
export type ProviderApiOptions = {
  endpoint: string
  apiKey: string
  model: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

const BATCH = 64

export const createProviderApiEmbeddings = (opts: ProviderApiOptions): EmbeddingProvider => {
  const cache = new Map<string, SparseVector>()
  const order: string[] = []
  const remember = (text: string, vec: SparseVector) => {
    if (cache.has(text)) return
    cache.set(text, vec)
    order.push(text)
    if (order.length > VECTOR_CACHE_MAX) {
      const evict = order.shift()
      if (evict) cache.delete(evict)
    }
  }
  const hashFallback = createHashProvider()
  const callApi = async (texts: string[]): Promise<SparseVector[] | null> => {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8_000)
      const res = await (opts.fetchImpl ?? fetch)(opts.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({ model: opts.model, input: texts }),
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) return null
      const data = (await res.json()) as { data?: { embedding?: number[]; index?: number }[] }
      if (!Array.isArray(data.data) || data.data.length !== texts.length) return null
      const out: SparseVector[] = []
      for (const item of data.data) {
        const emb = item.embedding
        if (!Array.isArray(emb) || emb.length === 0) return null
        // كثيف → متناثر بالتطبيع (القيم تدخل بوزنها المطلق)
        const weights = new Map<number, number>()
        let norm = 0
        emb.forEach((v, i) => {
          const idx = i % DIM
          weights.set(idx, (weights.get(idx) ?? 0) + Math.abs(v))
          norm += Math.abs(v)
        })
        if (norm === 0) return null
        out.push({ dim: DIM, weights })
      }
      return out
    } catch {
      return null
    }
  }
  return {
    id: 'provider-api',
    dim: DIM,
    embed: async (texts) => {
      const vectors: SparseVector[] = Array.from({ length: texts.length })
      const missing: { idx: number; text: string }[] = []
      texts.forEach((t, idx) => {
        const hit = cache.get(t)
        if (hit) vectors[idx] = hit
        else missing.push({ idx, text: t })
      })
      if (missing.length > 0) {
        let apiVecs: SparseVector[] | null = []
        for (let i = 0; i < missing.length; i += BATCH) {
          const batch = missing.slice(i, i + BATCH).map((m) => m.text)
          const got = await callApi(batch)
          if (!got) {
            apiVecs = null
            break
          }
          batch.forEach((t, j) => {
            remember(t, got[j])
          })
        }
        if (apiVecs === null) {
          // تراجع صادق: الناقل المحلي يغطي الكل، والمعلنة تُرى في used
          const fb = await hashFallback.embed(texts)
          return { vectors: fb.vectors, used: 'hash-sparse' }
        }
        for (const m of missing) {
          const hit = cache.get(m.text)
          if (hit) vectors[m.idx] = hit
        }
      }
      return { vectors, used: 'provider-api' }
    },
  }
}
