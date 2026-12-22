/**
 * SSRF guard shared by /v1/provider-test and /v1/web-open.
 *
 * Hostname text alone is not enough: a public-looking name can resolve to a
 * private IP, and a public URL can redirect to metadata/localhost. This module
 * therefore:
 *   1. validates the URL lexically (scheme, credentials, hostname suffix, IP literal),
 *   2. resolves the hostname (DNS-over-HTTPS on Cloudflare, injectable for tests)
 *      and refuses if ANY returned address is private/reserved,
 *   3. follows redirects manually (max 5 hops), re-validating every target and
 *      refusing cross-origin redirects when credentials are attached.
 */

export type HostLookup = (hostname: string) => Promise<string[]>

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

export type PublicUrlOptions = {
  protocols?: readonly string[]
  /** Provider endpoints refuse IP literals completely (as before). */
  blockIpLiterals?: boolean
}

const DEFAULT_PROTOCOLS: readonly string[] = ['http:', 'https:']
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet', '.corp']
const MAX_REDIRECTS = 5
const DNS_TIMEOUT_MS = 4_000

export const normalizeHostname = (hostname: string): string =>
  hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '')

const ipv4Parts = (host: string): [number, number, number, number] | null => {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const parts = match.slice(1).map(Number)
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  return parts as [number, number, number, number]
}

const isBlockedIpv4 = (a: number, b: number, c: number, d: number): boolean => {
  if (a === 0) return true // 0.0.0.0/8 "this network"
  if (a === 10) return true // private
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // private
  if (a === 192 && b === 0 && c === 0) return true // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true // documentation
  if (a === 192 && b === 168) return true // private
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking
  if (a === 198 && b === 51 && c === 100) return true // documentation
  if (a === 203 && b === 0 && c === 113) return true // documentation
  if (a >= 224) return true // multicast + reserved + broadcast
  return false
}

const ipv6Groups = (host: string): number[] | null => {
  const zoneIndex = host.indexOf('%')
  const clean = (zoneIndex >= 0 ? host.slice(0, zoneIndex) : host).toLowerCase()
  if (!clean.includes(':')) return null
  // Embedded IPv4 tail (e.g. ::ffff:127.0.0.1) → two hex groups.
  let value = clean
  const tailMatch = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(value)
  if (tailMatch) {
    const v4 = ipv4Parts(tailMatch[1])
    if (!v4) return null
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    value = `${value.slice(0, value.length - tailMatch[1].length)}${hi}:${lo}`
  }
  const halves = value.split('::')
  if (halves.length > 2) return null
  const parse = (part: string): number[] | null => {
    if (!part) return []
    const groups = part.split(':')
    const out: number[] = []
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null
      out.push(parseInt(group, 16))
    }
    return out
  }
  const head = parse(halves[0] ?? '')
  const tail = halves.length === 2 ? parse(halves[1] ?? '') : []
  if (!head || !tail) return null
  const missing = 8 - (head.length + tail.length)
  if (halves.length === 1 && missing !== 0) return null
  if (halves.length === 2 && missing < 0) return null
  return [...head, ...Array.from({ length: Math.max(0, missing) }, () => 0), ...tail]
}

const isBlockedIpv6 = (groups: number[]): boolean => {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0
  // :: and ::1
  if (firstFiveZero && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true
  // IPv4-mapped ::ffff:a.b.c.d
  if (firstFiveZero && g5 === 0xffff) {
    return isBlockedIpv4(g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff)
  }
  // IPv4-compatible (deprecated) ::a.b.c.d
  if (firstFiveZero && g5 === 0) {
    return true
  }
  // IPv4-translated / NAT64 64:ff9b::/96
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true
  // Discard-only 100::/64
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true
  // Teredo 2001::/32 and ORCHID 2001:10::/28
  if (g0 === 0x2001 && (g1 === 0 || (g1 & 0xfff0) === 0x10)) return true
  // Documentation 2001:db8::/32
  if (g0 === 0x2001 && g1 === 0xdb8) return true
  // 6to4 2002::/16 can tunnel to arbitrary IPv4
  if (g0 === 0x2002) return true
  // Unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return true
  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true
  // Only global unicast 2000::/3 is allowed.
  return (g0 & 0xe000) !== 0x2000
}

/** True when the textual IP is private, loopback, link-local or reserved. */
export const isPrivateAddress = (raw: string): boolean => {
  const address = normalizeHostname(raw.trim())
  const v4 = ipv4Parts(address)
  if (v4) return isBlockedIpv4(v4[0], v4[1], v4[2], v4[3])
  const v6 = ipv6Groups(address)
  if (v6) return isBlockedIpv6(v6)
  return false
}

export const isIpLiteral = (hostname: string): boolean => {
  const host = normalizeHostname(hostname)
  return ipv4Parts(host) !== null || ipv6Groups(host) !== null
}

const isLocalHostname = (host: string): boolean => {
  if (host === 'localhost' || host === 'metadata.google.internal') return true
  return BLOCKED_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))
}

/** Lexical guard. Returns the parsed URL, or null when refused. */
export const parsePublicUrl = (
  raw: string,
  options: PublicUrlOptions = {}
): URL | null => {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  const protocols = options.protocols ?? DEFAULT_PROTOCOLS
  if (!protocols.includes(parsed.protocol)) return null
  if (parsed.username || parsed.password) return null
  const host = normalizeHostname(parsed.hostname)
  if (!host) return null
  if (isLocalHostname(host)) return null
  if (isIpLiteral(host)) {
    if (options.blockIpLiterals) return null
    if (isPrivateAddress(host)) return null
  }
  return parsed
}

/** DNS-over-HTTPS lookup (Cloudflare). Fails closed when no answer arrives. */
export const dnsOverHttpsLookup: HostLookup = async (hostname) => {
  const addresses: string[] = []
  for (const type of ['A', 'AAAA'] as const) {
    const response = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`,
      {
        headers: { Accept: 'application/dns-json' },
        signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
      }
    )
    if (!response.ok) continue
    const payload = (await response.json().catch(() => null)) as {
      Answer?: Array<{ type?: number; data?: string }>
    } | null
    for (const answer of payload?.Answer ?? []) {
      const expected = type === 'A' ? 1 : 28
      if (answer.type === expected && typeof answer.data === 'string' && answer.data.trim()) {
        addresses.push(answer.data.trim())
      }
    }
  }
  return addresses
}

/**
 * Full check: lexical guard + DNS resolution (all A/AAAA records must be public).
 * Throws SsrfBlockedError when refused. Returns the validated URL.
 */
export const validatePublicUrl = async (
  raw: string,
  options: PublicUrlOptions & { lookupHost?: HostLookup } = {}
): Promise<URL> => {
  const parsed = parsePublicUrl(raw, options)
  if (!parsed) {
    throw new SsrfBlockedError('URL refused: not a public http(s) address')
  }
  const host = normalizeHostname(parsed.hostname)
  if (isIpLiteral(host)) {
    return parsed
  }
  const lookup = options.lookupHost ?? dnsOverHttpsLookup
  let addresses: string[]
  try {
    addresses = await lookup(host)
  } catch {
    throw new SsrfBlockedError('URL refused: DNS lookup failed')
  }
  if (addresses.length === 0) {
    throw new SsrfBlockedError('URL refused: host did not resolve to a public address')
  }
  for (const address of addresses) {
    if (isPrivateAddress(address)) {
      throw new SsrfBlockedError('URL refused: host resolves to a private or reserved address')
    }
  }
  return parsed
}

export type SafeFetchOptions = {
  method?: string
  headers?: HeadersInit
  body?: BodyInit | null
  signal?: AbortSignal
  lookupHost?: HostLookup
  protocols?: readonly string[]
  blockIpLiterals?: boolean
  /** When true (provider probes), any cross-origin redirect is refused so the API key never leaves the provider origin. */
  rejectCrossOriginRedirects?: boolean
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Fetch a public URL with per-hop SSRF validation and manual redirect following. */
export const fetchPublicUrl = async (
  rawUrl: string,
  options: SafeFetchOptions = {}
): Promise<{ response: Response; url: string }> => {
  const protocols = options.protocols ?? DEFAULT_PROTOCOLS
  const origin = new URL(rawUrl).origin
  let currentUrl = rawUrl
  let method = (options.method ?? 'GET').toUpperCase()
  let body = options.body ?? undefined
  let headers = new Headers(options.headers ?? undefined)

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = await validatePublicUrl(currentUrl, {
      protocols,
      blockIpLiterals: options.blockIpLiterals,
      lookupHost: options.lookupHost,
    })
    const response = await fetch(parsed.toString(), {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      redirect: 'manual',
      signal: options.signal,
    })
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, url: parsed.toString() }
    }
    const location = response.headers.get('Location')
    if (!location) {
      return { response, url: parsed.toString() }
    }
    if (hop === MAX_REDIRECTS) {
      throw new SsrfBlockedError('URL refused: too many redirects')
    }
    let next: URL
    try {
      next = new URL(location, parsed)
    } catch {
      throw new SsrfBlockedError('URL refused: invalid redirect target')
    }
    if (!protocols.includes(next.protocol)) {
      throw new SsrfBlockedError('URL refused: redirect to a non-http(s) scheme')
    }
    if (options.rejectCrossOriginRedirects && next.origin !== origin) {
      throw new SsrfBlockedError('URL refused: cross-origin redirect')
    }
    // Release the redirect body before the next hop.
    response.body?.cancel().catch(() => {})
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
      method = 'GET'
      body = undefined
    }
    // Never forward credentials on a redirect to a different origin (defense in depth).
    if (next.origin !== parsed.origin) {
      headers = new Headers(headers)
      headers.delete('authorization')
      headers.delete('x-api-key')
      headers.delete('cookie')
    }
    currentUrl = next.toString()
  }
  throw new SsrfBlockedError('URL refused: too many redirects')
}
