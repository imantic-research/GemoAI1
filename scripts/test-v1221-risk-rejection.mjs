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
    this.store.removeItem(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
globalThis.window ??= { addEventListener() {}, removeEventListener() {}, setTimeout: (fn) => fn(), clearTimeout() {} }
globalThis.navigator ??= { language: 'en' }

let passed = 0
let failed = 0
const ok = (condition, name) => {
  if (condition) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}`)
  }
}

const u = await buildAndGet()
const { riskRejection, client, describe, i18n } = u

const makeApiError = (kind, message, status) => {
  const error = new client.ApiError(kind, message, status)
  return error
}

{
  const MIMO = '请求因被视为高风险而被拒绝，您的请求未处理，如需请重新发送'
  ok(
    riskRejection.classifyRiskMessage(400, MIMO) === 'content-risk',
    'R1: MiMo live message (高风险) classified as content-risk at HTTP 400'
  )
  ok(
    riskRejection.classifyRiskMessage(undefined, MIMO) === 'content-risk',
    'R1: same message classified inside a stream error frame (no status)'
  )
  ok(
    riskRejection.classifyRiskMessage(403, 'Your request was flagged as high risk by our safety system') === 'content-risk',
    'R1: English high-risk message classified'
  )
  ok(
    riskRejection.classifyRiskMessage(400, 'Content filter: the prompt was rejected by moderation policy') === 'content-risk',
    'R1: content filter / moderation message classified'
  )
  ok(
    riskRejection.classifyRiskMessage(422, '此请求包含敏感内容，已被安全审核拒绝') === 'content-risk',
    'R1: sensitive-content Chinese message classified'
  )
  ok(
    riskRejection.isProviderRiskRejection(makeApiError('http', MIMO, 400)) === true,
    'R1: isProviderRiskRejection(ApiError) true for the live payload'
  )
  ok(
    riskRejection.isProviderRiskRejection(new Error('plain error')) === false,
    'R1: non-ApiError never classified'
  )
}

{
  const negatives = [
    ['model rejection', 400, 'Unsupported model mimo-v2.6-pro-ultraspeed'],
    ['model not found', 400, 'model not found: gpt-x'],
    ['rate limit', 429, 'Too many requests, please retry with backoff'],
    ['auth', 401, 'Invalid API key provided'],
    ['balance', 402, 'Insufficient balance in account'],
    ['quota', 400, 'quota_exceeded for this API key'],
    ['server busy', 503, 'Internal server error, please retry'],
    ['network', undefined, 'Failed to fetch — request did not reach the server'],
    ['timeout', undefined, 'Connection to the provider did not establish within 90s'],
    ['harmless 400', 400, 'max_tokens must be at least 1'],
  ]
  for (const [name, status, message] of negatives) {
    ok(
      riskRejection.classifyRiskMessage(status, message) === null,
      `R2: ${name} never classified as content-risk`
    )
  }
}

{
  const MIMO = '请求因被视为高风险而被拒绝，您的请求未处理，如需请重新发送'
  const reply = {
    id: 'm1',
    role: 'assistant',
    status: 'error',
    blocks: [],
    error: { kind: 'http', message: MIMO, status: 400 },
  }
  const notice = describe.describeReply(reply)
  ok(notice !== null, 'R3: risk reply produces a notice')
  ok(
    notice.text === i18n.translate('replyRiskRejected'),
    'R3: notice text is the honest localized guidance (replyRiskRejected)'
  )
  ok(notice.action === 'switchModel', 'R3: notice carries the switchModel action')
  ok(notice.detail === MIMO, 'R3: raw provider message preserved verbatim as detail')

  const archived = describe.describeReply({
    id: 'm2',
    role: 'assistant',
    status: 'error',
    blocks: [],
    error: { kind: 'http', message: 'Content filter rejected the request (unsafe content)', status: 400 },
  })
  ok(
    archived !== null && archived.action === 'switchModel' && !!archived.detail,
    'R3: archived risk reply (no localMessage) still gets honest guidance + detail'
  )

  const keyError = describe.describeReply({
    id: 'm3',
    role: 'assistant',
    status: 'error',
    blocks: [],
    error: { kind: 'http', message: 'Invalid API key', status: 401 },
  })
  ok(
    keyError.action === 'apiKey' && keyError.detail === undefined,
    'R3: non-risk errors keep their existing presentation (no detail pollution)'
  )
}

{
  const MIMO = '请求因被视为高风险而被拒绝，您的请求未处理，如需请重新发送'
  ok(
    u.operationRegistry.classifyChatErrorKind(MIMO) === 'other',
    'R4: risk message is NOT chat-model capability evidence (other, not model)'
  )
  const { operationRegistry } = u
  const before = Object.keys(operationRegistry.useOperationCapabilities.getState().records).length
  operationRegistry.recordChatCompletionOutcome('prov-risk-test', 'mimo-v2.6-flash', {
    ok: false,
    status: 400,
    message: MIMO,
  })
  const after = Object.keys(operationRegistry.useOperationCapabilities.getState().records).length
  ok(after === before, 'R4: recordChatCompletionOutcome stores nothing for a risk rejection')
  ok(
    operationRegistry.isChatModelProviderRejected('prov-risk-test', 'mimo-v2.6-flash') === false,
    'R4: the model is NOT marked provider-rejected after a risk wall'
  )
}

{
  const zhKeys = Object.hasOwn(u.i18n, 'x') // noop guard for shape
  void zhKeys
  for (const key of ['replyRiskRejected', 'riskNoticeSwitchModel', 'plusToolsLabel', 'plusToolUploadDesc', 'chatInputPlaceholderUnified']) {
    ok(typeof i18n.translate(key) === 'string' && i18n.translate(key).length > 0, `R5: key "${key}" translates non-empty in current locale`)
  }
  ok(i18n.translate('chatInputPlaceholderUnified') === 'Ask anything', 'R5: composer placeholder is the minimal "Ask anything"')
  ok(!i18n.translate('replyRiskRejected').includes('{'), 'R5: risk guidance needs no interpolation params')
}

{
  ok(
    typeof riskRejection.RISK_STAGE_NOTE === 'string' &&
      /content-risk/.test(riskRejection.RISK_STAGE_NOTE) &&
      /not a Gemo or network fault/.test(riskRejection.RISK_STAGE_NOTE),
    'R6: stage note states the provider fault honestly (content-risk, not Gemo/network)'
  )
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
