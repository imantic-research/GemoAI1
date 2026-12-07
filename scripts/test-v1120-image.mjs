#!/usr/bin/env node
import { buildAndGet } from './unit-build.mjs'

globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

let failures = 0
const ok = (cond, label) => {
  if (cond) {
    console.log(`PASS  ${label}`)
  } else {
    console.log(`FAIL  ${label}`)
    failures += 1
  }
}

const { imageGen } = await buildAndGet()
const { geminiNativeRoot, imageEndpointCandidates, isImageModel, classifyImageError } = imageGen
const { ApiError: ApiErrorClass } = await import('file:///tmp/gemo-unit/services/api/client.js')

// ---------- G1 geminiNativeRoot ----------
{
  const compat = geminiNativeRoot('https://generativelanguage.googleapis.com/v1beta/openai')
  ok(!!compat && compat.origin === 'https://generativelanguage.googleapis.com' && compat.version === 'v1beta',
    `G1a compat-layer base resolves the native root (origin+${compat?.version})`)

  const bare = geminiNativeRoot('https://generativelanguage.googleapis.com/v1beta')
  ok(!!bare && bare.version === 'v1beta', 'G1b bare versioned base resolves v1beta')

  const v1 = geminiNativeRoot('https://generativelanguage.googleapis.com/v1/openai')
  ok(!!v1 && v1.version === 'v1', 'G1c v1 (non-beta) base resolves v1')

  const none = geminiNativeRoot('https://generativelanguage.googleapis.com')
  ok(!!none && none.version === 'v1beta', 'G1d version-less base defaults to v1beta')

  ok(geminiNativeRoot('https://api.openai.com/v1') === null, 'G1e non-Gemini host returns null')
  ok(geminiNativeRoot('not a url') === null, 'G1f invalid URL returns null')
}

// ---------- G2 Gemini native candidates ----------
{
  const base = 'https://generativelanguage.googleapis.com/v1beta/openai'
  const geminiImage = imageEndpointCandidates(base, 'gemini-2.5-flash-image')
  ok(
    geminiImage.length === 2 &&
      geminiImage[0] === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent' &&
      geminiImage[1] === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:predict',
    `G2a Gemini image model → native candidates (${geminiImage.length})`
  )
  ok(!geminiImage.some((url) => url.includes('/images/generations')), 'G2b NO doomed OpenAI-shaped probe for Gemini (the compat layer has no image API)')

  const imagen = imageEndpointCandidates(base, 'imagen-4.0-generate-001')
  ok(
    imagen[0] === 'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict',
    'G2c Imagen model → :predict first'
  )

  const geminiText = imageEndpointCandidates(base, 'gemini-2.5-flash')
  ok(geminiText[0]?.endsWith('gemini-2.5-flash:generateContent'), 'G2d text Gemini model still derives native candidates (model-level error surfaces honestly when it cannot image)')
}

// ---------- G3 non-Gemini candidates unchanged ----------
{
  const openai = imageEndpointCandidates('https://api.openai.com/v1', 'dall-e-3')
  ok(openai.length === 1 && openai[0] === 'https://api.openai.com/v1/images/generations', 'G3a OpenAI v1 base → standard path')

  const bare = imageEndpointCandidates('https://api.example.com', 'flux-1')
  ok(bare.includes('https://api.example.com/images/generations') && bare.includes('https://api.example.com/v1/images/generations'), 'G3b version-less base gains the /v1 fallback')

  const zai = imageEndpointCandidates('https://api.z.ai/api/coding/paas/v4', 'cogview-4')
  ok(zai.some((url) => url.includes('/api/paas/v4/images/generations')), 'G3c z.ai coding base → universal PAAS image path')
}

// ---------- G4 isImageModel ----------
{
  ok(isImageModel({ id: 'gemini-2.5-flash-image' }) === true, 'G4a gemini-2.5-flash-image IS an image model (the reported miss)')
  ok(isImageModel({ id: 'gemini-2.0-flash-preview-image-generation' }) === true, 'G4b gemini 2.0 preview image-generation IS an image model')
  ok(isImageModel({ id: 'nano-banana-pro' }) === true, 'G4c nano-banana family IS an image model')
  ok(isImageModel({ id: 'imagen-4.0-generate-001' }) === true, 'G4d imagen family IS an image model')
  ok(isImageModel({ id: 'gemini-2.5-flash' }) === false, 'G4e text Gemini models are NOT misrouted into the image pipeline')
  ok(isImageModel({ id: 'gemini-2.5-pro' }) === false, 'G4f gemini-2.5-pro NOT misrouted')
}

// ---------- G5 classifyImageError ----------
{
  const noEndpoint = classifyImageError(new ApiErrorClass('http', '404 page not found', 404))
  ok(noEndpoint.kind === 'no-endpoint', `G5a endpoint-missing 404 → no-endpoint (${noEndpoint.kind})`)

  const model = classifyImageError(new ApiErrorClass('http', 'Model gemini-2.5-flash does not support image output', 400))
  ok(model.kind === 'model', `G5b model-level rejection → model (${model.kind})`)

  const auth = classifyImageError(new ApiErrorClass('http', 'API key not valid', 401))
  ok(auth.kind === 'auth', `G5c bad key → auth (${auth.kind})`)
}

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
