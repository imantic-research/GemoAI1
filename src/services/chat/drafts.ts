import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import type { ComposerToolId } from './mentionTypes.js'
import { autoSaveEnabled } from '../settings.js'
import {
  cancelUpload,
  isImage,
  resolveMimeType,
  uploadAttachment,
  validateFiles,
  type UploadTask,
} from '../attachments.js'
import type { FileAttachment } from './types.js'

export type DraftAttachment = {
  /** 本地标识，也是 IndexedDB 原件与上传任务的 key */
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
}

type Draft = {
  text: string
  attachments: DraftAttachment[]
  /** v9.6.4 Tools Palette：本条消息激活的工具（Image / GIF / Deep Research / Plugins）。
   *  只存在于草稿 —— 不写进正文，发送时由 store 注入对应管线令牌后清除。 */
  tool: ComposerToolId | null
  /** v9.6.4 Plan Mode：Composer 里模型名旁的无框图标开关（独立于工具面板）。
   *  v1.0.2：与 agent 完全独立 —— Agent+Plan 同亮 = 智能体管线先出计划待批准，
   *  再逐步执行（用户明确要求两种模式可组合，不再互斥） */
  plan: boolean
  /** v9.7.0 Agent Mode：Hammer 图标开关 —— 引擎选择（agent 管线 vs 干净聊天）。
   *  v1.0.2：与 plan 独立同亮；plan 只决定「先出计划待批准」，agent 决定执行引擎 */
  agent: boolean
}

export const EMPTY_DRAFT: Draft = {
  text: '',
  attachments: [],
  tool: null,
  plan: false,
  agent: false,
}

/** 草稿只保存在本次页面的内存中，独立于会话详情缓存；null 是新对话的草稿。 */
export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

// ---------- v1.48.1 Auto-Save：草稿文本自动保存本机（仅文本；附件不入 localStorage） ----------
// Settings → General 的 Auto-save 开关控制；关闭 = 纯内存行为（隐私模式）。
// 开启：每次输入防抖落盘（sessionId → text），刷新后原样恢复到对应会话草稿。

const DRAFTS_STORAGE_KEY = 'chat-demo:drafts-autosave'
const DRAFT_SAVE_DEBOUNCE_MS = 600

const readStoredDraftTexts = (): Record<string, string> => {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

const writeStoredDraftTexts = (texts: Record<string, string>) => {
  try {
    const entries = Object.entries(texts).filter(([, text]) => text.trim().length > 0)
    if (entries.length === 0) {
      localStorage.removeItem(DRAFTS_STORAGE_KEY)
    } else {
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

let draftSaveTimer = 0

/** 防抖写盘：只写文本字段，从不阻塞输入。null 键（新对话草稿）同样保存 ——
 *  「在欢迎页打了一半去查资料」回来不丢（最常见场景）。 */
const persistDraftText = (sessionId: string | null, text: string) => {
  if (!autoSaveEnabled()) {
    return
  }
  const key = String(sessionId)
  window.clearTimeout(draftSaveTimer)
  draftSaveTimer = window.setTimeout(() => {
    const texts = readStoredDraftTexts()
    if (text.trim().length > 0) {
      texts[key] = text
    } else {
      delete texts[key]
    }
    writeStoredDraftTexts(texts)
  }, DRAFT_SAVE_DEBOUNCE_MS)
}

/** 删除会话草稿时同步清盘（null 键 = 新对话草稿，同样清理） */
const dropStoredDraftText = (sessionId: string | null) => {
  const texts = readStoredDraftTexts()
  if (texts[String(sessionId)] !== undefined) {
    delete texts[String(sessionId)]
    writeStoredDraftTexts(texts)
  }
}

// 启动回放：上次未发送的草稿文本回到对应会话（Auto-Save 开启时才恢复）
if (autoSaveEnabled()) {
  const stored = readStoredDraftTexts()
  const restored = new Map<string | null, Draft>(useDrafts.getState().drafts)
  for (const [key, text] of Object.entries(stored)) {
    if (typeof text === 'string' && text.trim()) {
      const sessionId = key === 'null' ? null : key
      const existing = restored.get(sessionId)
      if (!existing?.text) {
        restored.set(sessionId, { ...(existing ?? EMPTY_DRAFT), text })
      }
    }
  }
  if (restored.size > 0) {
    useDrafts.setState({ drafts: restored })
  }
}

/**
 * v1.22.3：新对话引擎模式（Chat / Work）持久化 —— 模式选择器迁居侧栏后成为全局
 * 控件（ChatGPT 同款），用户选了 Work 就该跨刷新存活，不能因为「新对话草稿只在内存」
 * 而被重置回 Chat。真实源不变：仍是 null 草稿的 agent 旗标（carryDraftFlags 把它
 * 移植进新会话的语义原样保留），这里只是给这枚旗标补一层 localStorage 同步：
 * 启动时回放进 null 草稿，setDraftAgent(null, …) 时写入。
 */
const NEW_CHAT_AGENT_KEY = 'chat-demo:new-chat-agent'

const readStoredNewChatAgent = (): boolean => {
  try {
    return localStorage.getItem(NEW_CHAT_AGENT_KEY) === 'agent'
  } catch {
    return false
  }
}

/**
 * v1.57.3（جذر المشكلة الأولى · الجزء الثاني — «بالرغم أني اخترت وضع الشات…»）：
 * قراءة الاختيار الصريح المخزَّن لمحرك «المحادثة الجديدة» كما هو —
 * 'agent' | 'chat' | null (null = لم يلمس المستخدم المبدّل إطلاقًا).
 * readStoredNewChatAgent كان يطوي 'chat' إلى false — فكان send.ts ينشئ الجلسة
 * بوضع 'auto' ويترك المصنّف الحتمي يعيد فتح خطّ الوكيل لطلبات فيها فعل، رغم
 * أن الكبسولة تقول Chat. الآن الاختيار الصريح ينتقل بكامل قيمته إلى الجلسة
 * الجديدة عند أول إرسال (chat = chat، agent = agent)، والمصنّف يعمل فقط
 * لمن لم يختر (null → 'auto').
 */
export const readStoredNewChatEngine = (): 'agent' | 'chat' | null => {
  try {
    const stored = localStorage.getItem(NEW_CHAT_AGENT_KEY)
    return stored === 'agent' || stored === 'chat' ? stored : null
  } catch {
    return null
  }
}

const storeNewChatAgent = (agent: boolean) => {
  try {
    localStorage.setItem(NEW_CHAT_AGENT_KEY, agent ? 'agent' : 'chat')
  } catch {
    /* 隐私模式等不可写场景：旗标退回单页内存行为 */
  }
}

// 启动回放：上次新对话停在 Work → 重开后胶囊与发送框仍是 Work
if (readStoredNewChatAgent()) {
  useDrafts.setState((state) => {
    if (state.drafts.has(null)) {
      return state
    }
    const drafts = new Map(state.drafts)
    drafts.set(null, { ...EMPTY_DRAFT, agent: true })
    return { drafts }
  })
}

export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (
      draft.text ||
      draft.attachments.length > 0 ||
      draft.tool !== null ||
      draft.plan ||
      draft.agent
    ) {
      drafts.set(sessionId, draft)
    } else {
      drafts.delete(sessionId)
    }
    return { drafts }
  })

export const setDraftText = (sessionId: string | null, text: string) => {
  persistDraftText(sessionId, text)
  updateDraft(sessionId, (draft) => ({ ...draft, text }))
}

/** v9.6.4：设置 / 清除本条消息的激活工具（Tools Palette 选中即设置，× 即清除） */
export const setDraftTool = (sessionId: string | null, tool: ComposerToolId | null) =>
  updateDraft(sessionId, (draft) => ({ ...draft, tool }))

/** v9.6.4：Plan Mode 开关（Composer 模型名旁的无框图标）。
 *  v1.0.2：非互斥版 —— 开启 plan 不再清除 agent（Agent+Plan 组合态被用户明确要求） */
export const setDraftPlan = (sessionId: string | null, plan: boolean) =>
  updateDraft(sessionId, (draft) => ({ ...draft, plan }))

/** v9.7.0：Agent Mode 开关（Hammer 图标，Plan 图标旁）。
 *  v1.0.2：不再互斥 —— agent 只切换引擎，plan 保留（两者同亮 = 智能体 + 先出计划）
 *  v1.22.3：null 键（新对话）同步 localStorage —— 侧栏模式胶囊跨刷新存活 */
export const setDraftAgent = (sessionId: string | null, agent: boolean) => {
  if (sessionId === null) {
    storeNewChatAgent(agent)
  }
  updateDraft(sessionId, (draft) => ({ ...draft, agent }))
}

/** v1.13.0 Project Row：挂载 / 卸载既有项目档案（仅新对话草稿使用）。 */

const upload = (attachment: DraftAttachment, apiKey: string) => {
  // 上传任务负责记录错误，输入框的附件卡片展示失败及重试入口。
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

/** 整批校验通过后才创建预览和开始上传。 */
export const addDraftFiles = (
  sessionId: string | null,
  files: File[],
  apiKey: string
): TranslationMessage | null => {
  if (files.length === 0) {
    return null
  }
  const error = validateFiles(files, getDraft(sessionId).attachments.length)
  if (error) {
    return error
  }
  const added = files.map((file): DraftAttachment => {
    const image = isImage(resolveMimeType(file))
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl: image ? URL.createObjectURL(file) : null,
    }
  })
  updateDraft(sessionId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...added] }))
  added.forEach((attachment) => upload(attachment, apiKey))
  return null
}

export const retryDraftAttachment = (
  sessionId: string | null,
  attachmentId: string,
  apiKey: string
) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (attachment) {
    upload(attachment, apiKey)
  }
}

/** 发送按钮和实际提交共用规则：有内容，且全部附件已上传成功。 */
export const prepareDraftMessage = (draft: Draft, tasks: Record<string, UploadTask>) => {
  const text = draft.text.trim()
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { serverId: string; blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (task?.status !== 'done' || !task.serverId) {
      return null
    }
    files.push({
      id: attachment.id,
      serverId: task.serverId,
      name: attachment.file.name,
      size: attachment.file.size,
      isImage: attachment.isImage,
      mimeType: resolveMimeType(attachment.file),
      blob: attachment.file,
    })
  }
  return { text, files }
}

const releaseAttachment = (attachment: DraftAttachment, cancel: boolean) => {
  if (cancel) {
    cancelUpload(attachment.id)
  }
  if (attachment.previewUrl) {
    URL.revokeObjectURL(attachment.previewUrl)
  }
}

export const removeDraftAttachment = (sessionId: string | null, attachmentId: string) => {
  const attachment = getDraft(sessionId).attachments.find((item) => item.id === attachmentId)
  if (!attachment) {
    return
  }
  releaseAttachment(attachment, true)
  updateDraft(sessionId, (draft) => ({
    ...draft,
    attachments: draft.attachments.filter((item) => item.id !== attachmentId),
  }))
}

/** 发送成功后原件与 serverId 已交给会话，释放预览但保留上传完成态。
 * v9.7.3：Plan / Agent 是「模式」而非单条消息的修饰 —— 发送后保持点亮
 * （用户反馈：点亮后发一条消息就自动熄灭）。tool 芯片仍是单条消息的激活，照旧清除。 */
export const clearSentDraft = (sessionId: string | null) => {
  // v1.48.1：发送成功 = 草稿已消费 —— 同步清掉自动保存的文本（下次刷新不复活旧草稿）
  dropStoredDraftText(sessionId)
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, false))
  // v1.13.0：project 档案随首条消息移植到会话（send.ts），草稿侧清除挂载
  updateDraft(sessionId, (draft) => ({
    ...EMPTY_DRAFT,
    plan: draft.plan,
    agent: draft.agent,
  }))
}

/** 删除会话或替换历史成功后，释放尚未发送的草稿及上传任务。 */
export const clearDraft = (sessionId: string | null) => {
  dropStoredDraftText(sessionId)
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/** v1.0.2：把 Plan / Agent 模式开关移植到另一个草稿键。
 * 新对话在欢迎页点亮模式 → 首条消息创建会话后，草稿键从 null 变成 sessionId ——
 * 不移植的话按钮会读到空草稿而熄灭。plan 与 agent 独立，可同时为 true。 */
export const carryDraftFlags = (from: string | null, to: string | null) => {
  if (from === to) {
    return
  }
  const source = getDraft(from)
  if (!source.plan && !source.agent) {
    return
  }
  updateDraft(to, (draft) => ({
    ...draft,
    plan: source.plan || draft.plan,
    agent: source.agent || draft.agent,
  }))
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
  }
  useDrafts.setState({ drafts: new Map() })
}
