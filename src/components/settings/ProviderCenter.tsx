import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  IconCheckOutline16,
  IconCloseOutline16,
  IconEditOutline16,
  IconPlusOutline16,
  IconRefreshOutline16,
  IconRightUpOutline14,
  IconTrashOutline16,
} from '../base/icons.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { classifyApiError } from '../../services/api/errors.js'
import { ApiError } from '../../services/api/client.js'
import {
  setImageGenTarget,
  useSettings,
} from '../../services/settings.js'
import {
  GEMO_CLOUD_PROVIDER_ID,
  addProvider,
  getProviderContext,
  normalizeBaseUrl,
  refreshProviderModels,
  removeProvider,
  setActiveProvider,
  setProviderDefaultModel,
  updateProviderInput,
  useProviders,
  verifyProvider,
} from '../../services/providers/store.js'
import { isChatCapableModel } from '../../services/providers/modelModality.js'
// v1.50.0：Image Model 区块（诚实告知里的路径第一次真正可操作）
import { isImageModel } from '../../services/api/imageGen.js'
import { resolveImageGen, testImageGeneration } from '../../services/providers/store.js'
import type { SelectOption } from '../base/Select.js'
// v1.48.5（用户命令 «وين راحت دعم provider و تصميم قديم تبع Add provider رجعه و كمان نضامه»）：
// 旧目录浏览器回归 —— 100+ 真实服务商目录（v1.42 曾被精简掉）以整齐的搜索 + 分类
// 网格回来；同时 Intern AI 官方发现服务（discovery-api.intern-ai.org.cn/v1）成为
// 一等预设卡（用户命令 «في Add provider ادعم discovery-api بي دقه عاليه»）。
import { PROVIDER_CATALOG, catalogModel, type ProviderCatalogEntry } from '../../services/providers/catalog.js'
import type { Provider } from '../../services/providers/types.js'
import { notifyTestResult } from '../../services/notifications/store.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import settingsStyles from './Settings.module.css'
import styles from './ProviderCenter.module.css'

/**
 * Provider Center（极简版）：一行一卡的服务商列表（激活圆点 / 名称 / 端点 host /
 * 状态徽标 / 测试·编辑·删除），激活项的默认模型选择，添加弹窗只有
 * 「Anthropic Claude」「Custom」两张预设卡加三个字段。
 * 测试结果在行下以一行浅色文字展示并自动消失；完整结果照旧走通知中心。
 */

type EditState = { mode: 'closed' } | { mode: 'add' } | { mode: 'edit'; provider: Provider }

/**
 * v1.49.0 — مسارَان فقط (أمر المستخدم «عيده تصميم كامل من جذور في واجه و نضام
 * اعمل فيه فقط custom provider and catalog»):
 * - custom  : أي端 OpenAI متوافق — الاسم + العنوان + المفتاح + (اختياري) معرّف
 *   موديل يُثبَّت كافتراضي فور الحفظ؛
 * - catalog : دليل 100+ مزوّد حقيقي — اختيار سريع يملأ الحقول ويحمل لقطة الموديلات.
 * كل الحقول في المسارَين قابلة للتعديل بالكامل، والتبديل بين المسارين لا يفقِد
 * ما كتبه المستخدم. بُنيت المسارات القديمة الخمسة (OpenRouter/Claude/Intern/…)
 * وأُزيلت من الجذور — الدليل نفسه يغطيها.
 */
type PresetId = 'catalog' | 'custom'

/** 测试失败的友好原因（按 HTTP 状态分类，与回答错误同一套文案） */
const friendlyTestError = (
  error: unknown
): { key: TranslationKey; params?: Record<string, string | number> } => {
  const condition = classifyApiError(error)
  switch (condition) {
    case 'unauthorized':
      return { key: 'replyInvalidApiKey' }
    case 'insufficientBalance':
      return { key: 'replyInsufficientBalance' }
    case 'rateLimited':
      return { key: 'replyRateLimited' }
    case 'serverBusy':
      return { key: 'completionServerBusyToast' }
    case 'network':
      // v1.48.6（«Network Error. Please check your network status» 根修的另一半）：
      // 浏览器折叠一切 CORS 拦截为 TypeError——实测 api.anthropic.com 预检 403。
      // 命中 CORS 信号时不再谎报「网络异常」，改说跨域真相与可执行的动作。
      if (error instanceof ApiError && /CORS|cross-origin/i.test(error.message)) {
        return { key: 'providerTestCorsBlocked' }
      }
      return { key: 'commonNetworkErrorToast' }
    case 'tooLarge':
      return { key: 'providerErrorTooLarge' }
    default:
      return {
        key: 'notificationProviderErrorBody',
        params: { message: error instanceof Error ? error.message : 'unknown error' },
      }
  }
}

/** 行副标题只显示端点 host（相对地址原样展示，如 Gemo Cloud 的 /v1） */
const hostOf = (baseUrl: string): string => {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)) {
    return baseUrl
  }
  try {
    return new URL(baseUrl).host || baseUrl
  } catch {
    return baseUrl
  }
}

/** v1.48.7 — 认证风格自动识别（与 Worker providerTest 同一判定）：
 *  Anthropic 官方端点用 x-api-key + anthropic-version，其余 OpenAI 兼容端点
 *  用 Authorization: Bearer。芯片在表单里明示，路径永远诚实可读。 */
const authStyleOf = (baseUrl: string): 'anthropic' | 'bearer' => {
  try {
    const host = new URL(baseUrl).hostname
    return /(^|\.)anthropic\.com$/i.test(host) ? 'anthropic' : 'bearer'
  } catch {
    return 'bearer'
  }
}

export const ProviderCenter = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const [edit, setEdit] = useState<EditState>({ mode: 'closed' })

  return (
    <>
      <div className={clsx(settingsStyles.cell, styles.header)}>
        <div className={styles.title}>{t('pcTitle')}</div>
        <Button
          variant="primary"
          size="m"
          className={settingsStyles.cellButton}
          onClick={() => setEdit({ mode: 'add' })}
        >
          <IconPlusOutline16 />
          {t('providerAdd')}
        </Button>
      </div>
      <div
        role="radiogroup"
        aria-label={t('pcTitle')}
        className={clsx(styles.list, providers.length > 4 && styles.listScroll)}
      >
        {providers.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            active={provider.id === activeId}
            onActivate={() => setActiveProvider(provider.id)}
            onEdit={() => setEdit({ mode: 'edit', provider })}
          />
        ))}
      </div>
      <DefaultModelSection />
      <ImageModelSection />
      {edit.mode !== 'closed' ? (
        <ProviderEditDialog edit={edit} onClose={() => setEdit({ mode: 'closed' })} />
      ) : null}
    </>
  )
}

const ProviderRow = ({
  provider,
  active,
  onActivate,
  onEdit,
}: {
  provider: Provider
  active: boolean
  onActivate: () => void
  onEdit: () => void
}) => {
  const t = useTranslate()
  const [testing, setTesting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const resultTimer = useRef<number>(0)

  useEffect(() => () => window.clearTimeout(resultTimer.current), [])

  const clearResult = () => {
    window.clearTimeout(resultTimer.current)
    setResult(null)
  }

  const showResult = (ok: boolean, text: string) => {
    window.clearTimeout(resultTimer.current)
    setResult({ ok, text })
    resultTimer.current = window.setTimeout(() => setResult(null), 8000)
  }

  const failureText = (error: unknown): string => {
    const failure = friendlyTestError(error)
    return t(failure.key, failure.params)
  }

  const test = async () => {
    if (testing) {
      return
    }
    setTesting(true)
    clearResult()
    try {
      const error = await verifyProvider(getProviderContext(provider))
      if (error) {
        showResult(false, failureText(error))
        notifyTestResult(
          'error',
          { key: 'notificationTestFailed', params: { name: provider.name } },
          friendlyTestError(error)
        )
        return
      }
      const refreshed = await refreshProviderModels(provider.id)
      showResult(!refreshed.error, refreshed.error ? failureText(refreshed.error) : t('pcTestOk'))
      notifyTestResult(
        refreshed.error ? 'error' : 'success',
        {
          key: refreshed.error ? 'notificationTestFailed' : 'notificationTestPassed',
          params: { name: provider.name },
        },
        refreshed.error
          ? friendlyTestError(refreshed.error)
          : refreshed.models.length > 0
            ? { key: 'notificationModelsDiscovered', params: { count: refreshed.models.length } }
            : null
      )
    } finally {
      setTesting(false)
    }
  }

  const remove = () => {
    setConfirming(false)
    if (removeProvider(provider.id)) {
      notifyTestResult(
        'success',
        { key: 'notificationProviderRemoved', params: { name: provider.name } },
        null
      )
    }
  }

  return (
    <div className={clsx(styles.item, active && styles.itemActive)}>
      <div className={styles.row}>
        <button
          type="button"
          role="radio"
          aria-checked={active}
          className={styles.activate}
          aria-label={t('providerActivate', { name: provider.name })}
          onClick={onActivate}
        >
          <span className={clsx(styles.radio, active && styles.radioActive)}>
            {active ? <IconCheckOutline16 /> : null}
          </span>
        </button>
        <span className={styles.name}>{provider.name}</span>
        {provider.builtIn ? <span className={styles.pill}>{t('providerBuiltIn')}</span> : null}
        {active ? (
          <span className={clsx(styles.pill, styles.pillActive)}>{t('providerActiveTag')}</span>
        ) : null}
        {provider.builtIn ? null : (
          <span className={styles.host} title={provider.baseUrl}>
            {hostOf(provider.baseUrl)}
          </span>
        )}
        {provider.builtIn ? (
          // v1.47.0（用户命令 «فقط ضهر انه Claude Gemo IA — ما تضهر تبع يغير فيه»）：
          // 内置通道行极简化 —— 只有激活开关 + 名称 + 受管提示；
          // 测试/编辑/删除属于「添加服务商」加入的自定义通道。
          <span className={styles.builtinNote}>{t('providerBuiltInManaged')}</span>
        ) : confirming ? (
          <>
            <span className={styles.confirmText}>{t('pcDeleteAsk')}</span>
            <IconButton
              className={styles.danger}
              icon={<IconTrashOutline16 />}
              tooltip={t('delete')}
              onClick={remove}
            />
            <IconButton
              icon={<IconCloseOutline16 />}
              tooltip={t('cancel')}
              onClick={() => setConfirming(false)}
            />
          </>
        ) : (
          <div className={styles.actions}>
            <IconButton
              icon={testing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
              tooltip={t('providerTest')}
              disabled={testing}
              onClick={() => void test()}
            />
            <IconButton
              icon={<IconEditOutline16 />}
              tooltip={t('providerEdit')}
              onClick={onEdit}
            />
            <IconButton
              icon={<IconTrashOutline16 />}
              tooltip={t('providerDelete')}
              onClick={() => setConfirming(true)}
            />
          </div>
        )}
      </div>
      {result ? (
        <div className={clsx(styles.result, result.ok ? styles.resultOk : styles.resultFail)}>
          {result.ok ? <IconCheckOutline16 /> : <IconCloseOutline16 />}
          <span className={styles.resultText} title={result.text}>
            {result.text}
          </span>
          <button
            type="button"
            className={styles.resultClose}
            aria-label={t('close')}
            onClick={clearResult}
          >
            <IconCloseOutline16 />
          </button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * v1.50.0（用户实测 «مفيش موديل لتوليد الصور شغال حالياً» 根修 · 指南要真实存在）：
 * Settings → Providers → Image Model 区块回归 —— 诚实告知里的路径（选 provider
 * + 模型 + Test 按钮）第一次真正可操作：
 * - Provider 下拉：跟随聊天服务商 / 指定任意已配置 provider（v1.50.0 自动发现
 *   已扫描全部 provider，但显式钉选仍然最稳）；
 * - Model 下拉：所选 provider 里 id 签名 / 模态声明为图像输出的模型（Auto =
 *   第一个候选）；
 * - Test：真实生成一张 1px 测试图 —— 成功写入 server-receipt confirmed（之后
 *   自动层优先选它），失败写入实测拒绝记录（自动层排除）。
 */
const ImageModelSection = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const imageProviderId = useSettings((state) => state.imageProviderId)
  const imageModelId = useSettings((state) => state.imageModelId)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<'ok' | 'failed' | null>(null)

  const providerOptions: SelectOption<string>[] = [
    { value: '', label: t('imageModelProviderAuto') },
    ...providers.map((item) => ({ value: item.id, label: item.name })),
  ]
  const selectedProvider = imageProviderId
    ? (providers.find((item) => item.id === imageProviderId) ?? null)
    : null
  const imageModels = (selectedProvider?.models ?? []).filter((model) => isImageModel(model))
  const modelOptions: SelectOption<string>[] = [
    { value: '', label: t('imageModelAutoModel') },
    ...imageModels.map((model) => ({ value: model.id, label: model.name })),
  ]

  const resolution = resolveImageGen()
  const resolvedLabel =
    resolution.target && resolution.layer !== 'none'
      ? t('imageModelResolved', { model: resolution.target.modelId, provider: resolution.target.provider.name })
      : t('imageModelNone')

  const runTest = async () => {
    if (testing || resolution.target === null) {
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testImageGeneration(resolution.target)
      setTestResult(result.ok ? 'ok' : 'failed')
    } catch {
      setTestResult('failed')
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className={clsx(settingsStyles.cell, styles.imageModelSection)}>
      <div className={settingsStyles.row}>
        <div className={settingsStyles.text}>
          <div className={settingsStyles.label}>{t('imageModelTitle')}</div>
          <div className={settingsStyles.description}>{resolvedLabel}</div>
        </div>
        <div className={styles.modelActions}>
          {resolution.target && resolution.layer !== 'none' ? (
            <Button variant="outlined" size="s" disabled={testing} onClick={() => void runTest()}>
              {testing ? <span className={styles.spinner} /> : null}
              {testing ? t('imageModelTesting') : t('imageModelTest')}
            </Button>
          ) : null}
        </div>
      </div>
      <div className={styles.imageModelRows}>
        <label className={styles.imageModelField}>
          <span className={styles.imageModelLabel}>{t('imageModelProviderLabel')}</span>
          <Select
            ariaLabel={t('imageModelProviderLabel')}
            className={styles.modelSelect}
            value={imageProviderId ?? ''}
            options={providerOptions}
            onChange={(value) => {
              setTestResult(null)
              setImageGenTarget(value === '' ? null : value, null)
            }}
          />
        </label>
        {selectedProvider ? (
          <label className={styles.imageModelField}>
            <span className={styles.imageModelLabel}>{t('imageModelLabel')}</span>
            <Select
              ariaLabel={t('imageModelLabel')}
              className={styles.modelSelect}
              value={imageModelId ?? ''}
              placeholder={t('imageModelNone')}
              options={modelOptions}
              onChange={(value) => {
                setTestResult(null)
                setImageGenTarget(imageProviderId, value === '' ? null : value)
              }}
            />
          </label>
        ) : null}
        {testResult === 'ok' ? (
          <span className={clsx(styles.imageModelStatus, styles.imageModelStatusOk)}>{t('imageModelTestOk')}</span>
        ) : null}
        {testResult === 'failed' ? (
          <span className={clsx(styles.imageModelStatus, styles.imageModelStatusFail)}>{t('imageModelTestFailed')}</span>
        ) : null}
      </div>
    </div>
  )
}

/** 激活服务商的默认模型：紧凑下拉（只含可对话模型）+ 模型刷新 */
const DefaultModelSection = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const provider = providers.find((item) => item.id === activeId) ?? providers[0]
  const [refreshing, setRefreshing] = useState(false)
  if (!provider) {
    return null
  }
  // 默认模型下拉只列可对话模型（ASR/TTS/embedding 家族绝不进入）；回退取第一个可对话模型
  const modelOptions = provider.models
    .filter((model) => isChatCapableModel(model))
    .map((model) => ({
      value: model.id,
      label: model.name,
    }))
  const chatFallback = provider.models.find((model) => isChatCapableModel(model))?.id ?? ''
  const persistedChat =
    provider.defaultModel &&
    provider.models.some((m) => m.id === provider.defaultModel && isChatCapableModel(m))
  const current = (persistedChat ? provider.defaultModel : chatFallback) ?? ''

  const refresh = async () => {
    if (refreshing) {
      return
    }
    setRefreshing(true)
    try {
      const result = await refreshProviderModels(provider.id)
      notifyTestResult(
        result.error ? 'error' : 'success',
        {
          key: result.error ? 'notificationTestFailed' : 'notificationModelsDiscovered',
          params: result.error ? { name: provider.name } : { count: result.models.length },
        },
        result.error
          ? { key: 'notificationProviderErrorBody', params: { message: result.error.message } }
          : null
      )
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className={clsx(settingsStyles.cell, settingsStyles.row)}>
      <div className={settingsStyles.text}>
        <div className={settingsStyles.label}>{t('providerDefaultModel')}</div>
      </div>
      <div className={styles.modelActions}>
        <Select
          ariaLabel={t('providerDefaultModel')}
          className={styles.modelSelect}
          value={current}
          placeholder={t('providerModelsNone')}
          options={modelOptions}
          disabled={modelOptions.length === 0}
          onChange={(value) => setProviderDefaultModel(provider.id, value)}
        />
        <IconButton
          icon={refreshing ? <span className={styles.spinner} /> : <IconRefreshOutline16 />}
          tooltip={t('providerRefreshModels')}
          disabled={refreshing}
          onClick={() => void refresh()}
        />
      </div>
    </div>
  )
}

/**
 * 新增 / 编辑服务商弹窗 —— v1.49.0 从根重设（用户命令 «عيده تصميم كامل من جذور
 * في واجه و نضام اعمل فيه فقط custom provider and catalog»）：
 * - 双步精确路径流：第一步「选择路径」= 两张路径卡（Custom provider / Catalog）；
 *   第二步「填写信息」= Name / Base URL / API Key（/ Custom 路径多一个可选的
 *   Model ID 字段，保存即固定为默认对话模型）—— 字段在任何路径下都完全可编辑；
 * - 目录路径：可搜索的 100+ 服务商列表 —— 点条目即预填并落到字段步；
 * - 认证风格芯片：按端点自动识别（Anthropic → x-api-key，其余 → Bearer），
 *   明示而非让用户猜；「Get API key」链接跟随所选路径（目录条目自带 keyUrl）；
 * - 「更换路径」随时回到第一步 —— 路径切换不丢已输入的字段。
 * 编辑既有服务商 = 直接落在字段步同一组字段。Key 只存本地，保存即激活。 */
const ProviderEditDialog = ({
  edit,
  onClose,
}: {
  edit: Exclude<EditState, { mode: 'closed' }>
  onClose: () => void
}) => {
  const t = useTranslate()
  const provider = edit.mode === 'edit' ? edit.provider : null
  const [preset, setPreset] = useState<PresetId | null>(null)
  const [name, setName] = useState(provider?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState(
    provider
      ? (provider.apiKey ?? '')
      : ''
  )
  // v1.49.0：Custom 路径的可选 Model ID —— 手动钉一个默认对话模型
  //（不依赖 /models 发现；留空则走刷新发现，行为与旧版一致）
  const [manualModel, setManualModel] = useState('')
  const [error, setError] = useState<string | null>(null)
  // v1.48.5 — 目录浏览器状态：搜索词 + 分类过滤（老设计回归的整理版）
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogCategory, setCatalogCategory] = useState<'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local'>('all')
  // v1.49.0：目录路径已选条目（保存时携带它的模型快照 + keyUrl 链接）
  const [pickedEntry, setPickedEntry] = useState<ProviderCatalogEntry | null>(null)

  const applyPreset = (id: PresetId) => {
    setPreset(id)
    setError(null)
    if (id === 'custom') {
      // 保持已输入内容（路径切换永不丢字段）；新路径空表单自然为空
    }
    // 'catalog'：先看列表，点条目再预填
  }

  /** 目录条目点击 → 精确填充表单（名称 + 端点 + keyUrl + 模型快照随保存写入） */
  const applyCatalogEntry = (entry: ProviderCatalogEntry) => {
    setError(null)
    setPickedEntry(entry)
    setName(entry.name)
    setBaseUrl(entry.baseUrl)
  }

  const save = () => {
    const normalized = normalizeBaseUrl(baseUrl)
    if (!name.trim()) {
      setError(t('providerErrorName'))
      return
    }
    // 未改动的 Base URL 不再校验（内置服务商的相对地址如 /v1 天然过不了 http 校验）
    const unchangedUrl = provider !== null && normalized === normalizeBaseUrl(provider.baseUrl)
    if (!unchangedUrl && !/^https?:\/\/.+\..+/.test(normalized)) {
      setError(t('providerErrorUrl'))
      return
    }
    const key = apiKey.trim() || null
    if (edit.mode === 'add') {
      // 模型快照来源：目录路径用所选条目（精确）；其它情况按端点匹配目录兜底 ——
      // 无 Key 也能看到模型列表，保存 Key 后「刷新模型」用 /models 实时替换。
      const catalogEntry =
        pickedEntry ?? PROVIDER_CATALOG.find((item) => item.baseUrl === normalized) ?? null
      // v1.49.0：Custom 路径手钉的 Model ID → 单条快照（defaultModel 即它）
      const manual = manualModel.trim()
      const created = addProvider({
        name,
        baseUrl: normalized,
        kind: 'openai',
        apiKey: key,
        ...(manual
          ? {
              models: [catalogModel({ id: manual, name: manual })],
              defaultModel: manual,
            }
          : catalogEntry
            ? { models: catalogEntry.models.map(catalogModel), defaultModel: catalogEntry.models[0]?.id ?? null }
            : {}),
      })
      setActiveProvider(created.id)
    } else if (provider) {
      try {
        updateProviderInput(provider.id, { name, baseUrl: normalized, apiKey: key })
      } catch (updateError) {
        setError(updateError instanceof Error ? updateError.message : String(updateError))
        return
      }
    }
    onClose()
  }

  // 目录过滤：搜索词匹配名称 / 端点 host；分类过滤；占位符条目（含 {…}）放最后
  const query = catalogQuery.trim().toLowerCase()
  const catalogItems = PROVIDER_CATALOG.filter((entry) => {
    if (catalogCategory !== 'all' && entry.category !== catalogCategory) return false
    if (!query) return true
    return (
      entry.name.toLowerCase().includes(query) ||
      entry.baseUrl.toLowerCase().includes(query)
    )
  })
  const catalogSorted = [...catalogItems].sort((a, b) =>
    Number(Boolean(a.placeholder)) - Number(Boolean(b.placeholder)) ||
    a.name.localeCompare(b.name)
  )

  const keyLink = pickedEntry?.keyUrl ? { href: pickedEntry.keyUrl } : null
  const authStyle = authStyleOf(baseUrl)
  const showFields = edit.mode === 'edit' || preset === 'custom' || (preset === 'catalog' && pickedEntry !== null)
  const showCatalog = edit.mode === 'add' && preset === 'catalog' && pickedEntry === null
  const showModelField =
    edit.mode === 'add' && preset === 'custom' && provider?.id !== GEMO_CLOUD_PROVIDER_ID

  const pathCards: Array<{
    id: PresetId
    label: string
    hint: string
    icon: React.ReactNode
  }> = [
    {
      id: 'custom',
      label: t('pcCustomPreset'),
      hint: t('pcCustomPresetHint'),
      icon: <IconPlusOutline16 />,
    },
    {
      id: 'catalog',
      label: t('pcCatalogPreset'),
      hint: t('pcCatalogPresetHint'),
      icon: <IconRightUpOutline14 />,
    },
  ]

  return (
    <Modal
      title={t(edit.mode === 'add' ? 'providerAddTitle' : 'providerEditTitle')}
      className={styles.editDialog}
      closable
      onClose={onClose}
      footer={
        <>
          <span className={styles.footerSpacer} />
          <Button variant="outlined" size="m" autoFocus onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" size="m" onClick={save} disabled={edit.mode === 'add' && preset === null}>
            {t('confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.form}>
        {edit.mode === 'add' ? (
          <div className={styles.pathSection}>
            <div className={styles.stepLabel}>{t('pcStepPaths')}</div>
            <div className={styles.pathGrid}>
              {pathCards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  className={clsx(
                    styles.pathCard,
                    preset === card.id && styles.pathCardSelected
                  )}
                  onClick={() => applyPreset(card.id)}
                >
                  <span className={styles.pathIcon}>{card.icon}</span>
                  <span className={styles.pathName}>{card.label}</span>
                  <span className={styles.pathHint}>{card.hint}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {showFields ? (
          <>
            {edit.mode === 'add' ? (
              <div className={styles.stepLabelRow}>
                <span className={styles.stepLabel}>{t('pcStepFields')}</span>
                <button
                  type="button"
                  className={styles.changePath}
                  onClick={() => {
                    setPreset(null)
                    setPickedEntry(null)
                  }}
                >
                  {t('pcPathsBack')}
                </button>
              </div>
            ) : null}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('providerFieldName')}</span>
              <input
                className={styles.input}
                value={name}
                placeholder={t('providerFieldNamePlaceholder')}
                onChange={(event) => {
                  setName(event.target.value)
                  setError(null)
                }}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabelRow}>
                <span className={styles.fieldLabel}>{t('providerFieldUrl')}</span>
                <span
                  className={clsx(styles.authChip, authStyle === 'anthropic' && styles.authChipAnthropic)}
                  title={t('pcAuthChipHint')}
                >
                  {authStyle === 'anthropic' ? t('pcAuthChipAnthropic') : t('pcAuthChipBearer')}
                </span>
              </span>
              <input
                className={styles.input}
                value={baseUrl}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                disabled={provider?.builtIn ?? false}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setError(null)
                }}
              />
              <span className={styles.fieldHint}>{t('pcUrlHint')}</span>
            </label>
            {provider?.id === GEMO_CLOUD_PROVIDER_ID ? null : (
              <>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t('providerFieldKey')}</span>
                  <input
                    className={styles.input}
                    type="password"
                    value={apiKey}
                    placeholder={t('apiKeyPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                  {keyLink ? (
                    <a className={styles.keyLink} href={keyLink.href} target="_blank" rel="noreferrer">
                      {t('pcGetApiKey')}
                      <IconRightUpOutline14 />
                    </a>
                  ) : null}
                </label>
                {showModelField ? (
                  <label className={styles.field}>
                    <span className={styles.fieldLabel}>{t('pcModelFieldLabel')}</span>
                    <input
                      className={styles.input}
                      value={manualModel}
                      placeholder="gpt-4.1 / claude-sonnet-4 / deepseek-chat …"
                      spellCheck={false}
                      onChange={(event) => setManualModel(event.target.value)}
                    />
                    <span className={styles.fieldHint}>{t('pcModelFieldHint')}</span>
                  </label>
                ) : null}
              </>
            )}
          </>
        ) : null}
        {showCatalog ? (
          <CatalogBrowser
            items={catalogSorted}
            query={catalogQuery}
            onQueryChange={(value) => setCatalogQuery(value)}
            category={catalogCategory}
            onCategoryChange={(value) => setCatalogCategory(value)}
            onPick={applyCatalogEntry}
          />
        ) : null}
        {error ? <div className={settingsStyles.error}>{error}</div> : null}
      </div>
    </Modal>
  )
}

/** v1.48.5 — 目录浏览器（老设计回归 · 整理版）：搜索 + 五个分类片 +
 *  紧凑网格（名称 / host / 区域）；点击条目即填充表单。零依赖新组件，
 *  全部复用 ProviderCenter 的样式 token —— 与现有对话框同一视觉语言。 */
const CatalogBrowser = ({
  items,
  query,
  onQueryChange,
  category,
  onCategoryChange,
  onPick,
}: {
  items: ProviderCatalogEntry[]
  query: string
  onQueryChange: (value: string) => void
  category: 'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local'
  onCategoryChange: (value: 'all' | 'labs' | 'aggregator' | 'cloud' | 'regional' | 'local') => void
  onPick: (entry: ProviderCatalogEntry) => void
}) => {
  const t = useTranslate()
  const categories: Array<{ id: typeof category; label: string }> = [
    { id: 'all', label: t('pcCatalogAll') },
    { id: 'labs', label: t('pcCatalogLabs') },
    { id: 'aggregator', label: t('pcCatalogAggregators') },
    { id: 'cloud', label: t('pcCatalogCloud') },
    { id: 'regional', label: t('pcCatalogRegional') },
    { id: 'local', label: t('pcCatalogLocal') },
  ]
  return (
    <div className={styles.catalog}>
      <div className={styles.catalogHeader}>
        <span className={styles.catalogTitle}>{t('pcCatalogTitle')}</span>
        <input
          className={styles.catalogSearch}
          value={query}
          placeholder={t('pcCatalogSearch')}
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      <div className={styles.catalogChips}>
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            className={clsx(styles.catalogChip, category === item.id && styles.catalogChipActive)}
            onClick={() => onCategoryChange(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.catalogList} role="listbox" aria-label={t('pcCatalogTitle')}>
        {items.length === 0 ? (
          <div className={styles.catalogEmpty}>{t('pcCatalogEmpty')}</div>
        ) : (
          items.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={false}
              className={styles.catalogItem}
              title={entry.placeholder ? t('pcCatalogPlaceholder') : entry.baseUrl}
              onClick={() => onPick(entry)}
            >
              <span className={styles.catalogItemName}>{entry.name}</span>
              <span className={styles.catalogItemHost}>{hostOf(entry.baseUrl)}</span>
              <span className={styles.catalogItemRegion}>{entry.region}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
