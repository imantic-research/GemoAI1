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
  id: string
  file: File
  isImage: boolean
  previewUrl: string | null
}

/** سكيل مثبّت في صندوق الإرسال بعد «Try skill» — شريحة باسم السكيل مع وميض برقي. */
export type DraftSkill = { id: string; name: string }

type Draft = {
  text: string
  attachments: DraftAttachment[]
  tool: ComposerToolId | null
  plan: boolean
  agent: boolean
  skill: DraftSkill | null
}

export const EMPTY_DRAFT: Draft = {
  text: '',
  attachments: [],
  tool: null,
  plan: false,
  agent: false,
  skill: null,
}

export const useDrafts = create<{ drafts: Map<string | null, Draft> }>(() => ({
  drafts: new Map(),
}))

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
  }
}

let draftSaveTimer = 0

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

const dropStoredDraftText = (sessionId: string | null) => {
  const texts = readStoredDraftTexts()
  if (texts[String(sessionId)] !== undefined) {
    delete texts[String(sessionId)]
    writeStoredDraftTexts(texts)
  }
}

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

const NEW_CHAT_AGENT_KEY = 'chat-demo:new-chat-agent'

const readStoredNewChatAgent = (): boolean => {
  try {
    return localStorage.getItem(NEW_CHAT_AGENT_KEY) === 'agent'
  } catch {
    return false
  }
}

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
  }
}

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
      draft.agent ||
      /* v0.6.1 second pass（«تشتغل صح مش وهمي»）：skill 也算“活草稿”——
         Try skill 只挂 skill 时草稿不再被这里误删，chip 才能真正出现在发送框 */
      draft.skill !== null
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

export const setDraftTool = (sessionId: string | null, tool: ComposerToolId | null) =>
  updateDraft(sessionId, (draft) => ({ ...draft, tool }))

export const setDraftPlan = (sessionId: string | null, plan: boolean) =>
  updateDraft(sessionId, (draft) => ({ ...draft, plan }))

export const setDraftAgent = (sessionId: string | null, agent: boolean) => {
  if (sessionId === null) {
    storeNewChatAgent(agent)
  }
  updateDraft(sessionId, (draft) => ({ ...draft, agent }))
}

/** تثبيت/إزالة شريحة السكيل في صندوق الإرسال (بعد «Try skill» أو إزالة يدوية). */
export const setDraftSkill = (sessionId: string | null, skill: DraftSkill | null) =>
  updateDraft(sessionId, (draft) => ({ ...draft, skill }))

const upload = (attachment: DraftAttachment, apiKey: string) => {
  void uploadAttachment(
    apiKey,
    attachment.id,
    attachment.file,
    attachment.file.name,
    attachment.isImage
  ).catch(() => {})
}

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

export const clearSentDraft = (sessionId: string | null) => {
  dropStoredDraftText(sessionId)
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, false))
  updateDraft(sessionId, (draft) => ({
    ...EMPTY_DRAFT,
    plan: draft.plan,
    agent: draft.agent,
    skill: draft.skill,
  }))
}

export const clearDraft = (sessionId: string | null) => {
  dropStoredDraftText(sessionId)
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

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
