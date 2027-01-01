import { create } from 'zustand'
import type { TranslationMessage } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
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

/* v2.14 — حقل tool (شريحة Deep Research القديمة في الصندوق) أُزيل من
   الجذور مع اللوحة نفسها: لا حالة أداة في المسودة بعد اليوم — تبقى
   النص والمرفقات والمهارة فقط. */
export type Draft = {
  text: string
  attachments: DraftAttachment[]
  skill: DraftSkill | null
  links?: string[]
}

export const EMPTY_DRAFT: Draft = {
  text: '',
  attachments: [],
  skill: null,
  links: [],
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





export const getDraft = (sessionId: string | null): Draft =>
  useDrafts.getState().drafts.get(sessionId) ?? EMPTY_DRAFT

const updateDraft = (sessionId: string | null, update: (draft: Draft) => Draft) =>
  useDrafts.setState((state) => {
    const draft = update(state.drafts.get(sessionId) ?? EMPTY_DRAFT)
    const drafts = new Map(state.drafts)
    if (
      draft.text ||
      draft.attachments.length > 0 ||
      /* v0.6.1 second pass（«تشتغل صح مش وهمي»）：skill 也算“活草稿”——
         Try skill 只挂 skill 时草稿不再被这里误删，chip 才能真正出现在发送框 */
      draft.skill !== null ||
      (draft.links?.length ?? 0) > 0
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

export const addDraftLinks = (sessionId: string | null, urls: string[]) => {
  if (urls.length === 0) {
    return
  }
  updateDraft(sessionId, (draft) => {
    const existing = draft.links ?? []
    const seen = new Set(existing)
    const next = [...existing]
    for (const url of urls) {
      if (url && !seen.has(url)) {
        seen.add(url)
        next.push(url)
      }
    }
    return next.length === existing.length ? draft : { ...draft, links: next }
  })
}

export const removeDraftLink = (sessionId: string | null, url: string) =>
  updateDraft(sessionId, (draft) => ({
    ...draft,
    links: (draft.links ?? []).filter((item) => item !== url),
  }))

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
    let previewUrl: string | null = null
    if (image) {
      try {
        previewUrl = URL.createObjectURL(file)
      } catch {
        previewUrl = null
      }
    }
    return {
      id: createId(),
      file,
      isImage: image,
      previewUrl,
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
  const linkList = draft.links ?? []
  const body = draft.text.trim()
  const text = linkList.length > 0 ? [...linkList, ...(body ? [body] : [])].join('\n') : body
  if (!text && draft.attachments.length === 0) {
    return null
  }
  const files: (FileAttachment & { serverId: string | null; blob: Blob })[] = []
  for (const attachment of draft.attachments) {
    const task = tasks[attachment.id]
    if (task?.status !== 'done') {
      return null
    }
    /* Local mode is explicit: serverId stays null and `local` is true.
       A `local:<id>` string is never passed off as a server file id. */
    const local = task.local === true || !task.serverId
    files.push({
      id: attachment.id,
      serverId: local ? null : task.serverId,
      ...(local ? { local: true as const } : {}),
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
    skill: draft.skill,
  }))
}

export const clearDraft = (sessionId: string | null) => {
  dropStoredDraftText(sessionId)
  getDraft(sessionId).attachments.forEach((attachment) => releaseAttachment(attachment, true))
  updateDraft(sessionId, () => EMPTY_DRAFT)
}

/**
 * Snapshot the live draft for the send queue and clear the textarea immediately
 * so the queued message does not duplicate inside the composer. Uploads and
 * preview URLs remain alive until the queued message is sent or discarded.
 */
export const takeDraftForQueue = (sessionId: string | null): Draft => {
  const current = getDraft(sessionId)
  const snapshot: Draft = {
    text: current.text,
    attachments: [...current.attachments],
    skill: current.skill,
    links: [...(current.links ?? [])],
  }
  dropStoredDraftText(sessionId)
  updateDraft(sessionId, (draft) => ({
    ...EMPTY_DRAFT,
    skill: draft.skill,
  }))
  return snapshot
}

export const restoreDraftSnapshot = (sessionId: string | null, snapshot: Draft): void => {
  if (!snapshot.text && snapshot.attachments.length === 0 && (snapshot.links?.length ?? 0) === 0) {
    return
  }
  updateDraft(sessionId, (draft) => {
    const mergedText = draft.text
      ? snapshot.text
        ? `${snapshot.text}\n${draft.text}`
        : draft.text
      : snapshot.text
    const seen = new Set(draft.attachments.map((item) => item.id))
    const mergedAttachments = [
      ...snapshot.attachments.filter((item) => !seen.has(item.id)),
      ...draft.attachments,
    ]
    const seenLinks = new Set(draft.links ?? [])
    const mergedLinks = [
      ...(snapshot.links ?? []).filter((url) => !seenLinks.has(url)),
      ...(draft.links ?? []),
    ]
    persistDraftText(sessionId, mergedText)
    return {
      text: mergedText,
      attachments: mergedAttachments,
      skill: draft.skill ?? snapshot.skill,
      links: mergedLinks,
    }
  })
}

export const releaseDraftSnapshot = (snapshot: Draft, cancel = false): void => {
  snapshot.attachments.forEach((attachment) => releaseAttachment(attachment, cancel))
}

export const carryDraftFlags = (from: string | null, to: string | null) => {
  if (from === to) {
    return
  }
  const source = getDraft(from)
  if (!source.skill) {
    return
  }
  updateDraft(to, (draft) => ({
    ...draft,
    skill: source.skill,
  }))
}

export const clearAllDrafts = () => {
  for (const draft of useDrafts.getState().drafts.values()) {
    draft.attachments.forEach((attachment) => releaseAttachment(attachment, true))
  }
  useDrafts.setState({ drafts: new Map() })
}
