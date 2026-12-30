import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { toSessionSummary, type AssistantMessage, type Session, type SessionSummary } from './types.js'
import type { IdbLike } from '../memory/adapters/storageAdapter.js'

const DB_VERSION = 14

export type StoredFile = {
  id: string
  blob: Blob
}

type StoredSessionSummary = SessionSummary & { fileIds: string[] }

interface ChatDB extends DBSchema {
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  files: { key: string; value: StoredFile }
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
  memoryEntries: { key: string; value: string }
  sessionMemory: { key: string; value: string }
  /** Live streaming reply only — one record per session, O(reply) writes. */
  streamSnapshots: { key: string; value: StoredStreamSnapshot }
}

export type StoredStreamSnapshot = {
  id: string
  message: AssistantMessage
  savedAt: number
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null
let liveDb: IDBPDatabase<ChatDB> | null = null

/** Upper bound for opening the local database. A tab stuck behind a blocked
 *  delete/upgrade must never stay on "Loading chats..." forever; after this
 *  the store reports the error and offers Retry. */
const DB_OPEN_TIMEOUT_MS = 8000

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
  }
}

const resetDbConnection = () => {
  const db = liveDb
  liveDb = null
  dbPromise = null
  if (db) {
    try {
      db.close()
    } catch {
      // Already closed
    }
  }
}

const openChatDb = (): Promise<IDBPDatabase<ChatDB>> => {
  let settled = false
  return new Promise<IDBPDatabase<ChatDB>>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      dbPromise = null
      reject(new Error('Local chat storage did not open in time'))
    }, DB_OPEN_TIMEOUT_MS)
    openDB<ChatDB>('chat-demo', DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging', 'streamSnapshots'] as const) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: 'id' })
          }
        }
        const summaries = db.objectStoreNames.contains('sessionSummaries')
          ? tx.objectStore('sessionSummaries')
          : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
        if (!summaries.indexNames.contains('fileIds')) {
          summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
        }
        if (!db.objectStoreNames.contains('memoryEntries')) {
          db.createObjectStore('memoryEntries')
        }
        if (!db.objectStoreNames.contains('sessionMemory')) {
          db.createObjectStore('sessionMemory')
        }
      },
      // Another tab asked to delete or upgrade this database: close our
      // connection so its request completes and new tabs are not queued
      // behind a pending delete.
      blocking() {
        resetDbConnection()
      },
      terminated() {
        liveDb = null
        dbPromise = null
      },
    }).then(
      (db) => {
        if (settled) {
          try {
            db.close()
          } catch {
            // Already closed
          }
          return
        }
        settled = true
        clearTimeout(timer)
        liveDb = db
        resolve(db)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        dbPromise = null
        reject(error)
      }
    )
  })
}

const getDB = (): Promise<IDBPDatabase<ChatDB>> => (dbPromise ??= openChatDb())

/** Close the open database so a delete/upgrade in this tab is not blocked. */
export const closeChatDB = async (): Promise<void> => {
  const pending = dbPromise
  resetDbConnection()
  if (!pending) {
    return
  }
  try {
    await pending
  } catch {
    // Nothing to close
  }
}

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

export const getMemoryIdb = async (): Promise<IdbLike> => {
  const db = await getDB()
  return {
    get: (store, key) => db.get(store as 'memoryEntries', key),
    put: (store, value, key) => db.put(store as 'memoryEntries', value as string, key),
  }
}

/** ذاكرة الجلسات السابقة — مخزن sessionMemory (المفتاح = معرّف الجلسة، القيمة JSON للسجل). */
export const loadSessionMemoryRows = async (): Promise<string[]> =>
  (await getDB()).getAll('sessionMemory')

export const saveSessionMemoryRows = async (
  recaps: readonly { sessionId: string }[]
): Promise<void> => {
  const tx = (await getDB()).transaction('sessionMemory', 'readwrite')
  await Promise.all([
    ...recaps.map((recap) =>
      tx.store.put(JSON.stringify(recap), recap.sessionId)
    ),
    tx.done,
  ])
}

export const deleteSessionMemoryRow = async (sessionId: string): Promise<void> => {
  await (await getDB()).delete('sessionMemory', sessionId)
}

export const clearSessionMemoryRows = async (): Promise<void> => {
  await (await getDB()).clear('sessionMemory')
}

export const saveStreamSnapshot = async (
  sessionId: string,
  message: AssistantMessage,
  savedAt: number
): Promise<void> => {
  await (await getDB()).put('streamSnapshots', { id: sessionId, message, savedAt })
}

export const loadStreamSnapshot = async (
  sessionId: string
): Promise<StoredStreamSnapshot | undefined> =>
  (await getDB()).get('streamSnapshots', sessionId)

export const deleteStreamSnapshot = async (sessionId: string): Promise<void> => {
  await (await getDB()).delete('streamSnapshots', sessionId)
}

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'files', 'streamSnapshots'],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        await tx.objectStore('streamSnapshots').delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            await tx.objectStore('files').delete(id)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

const putFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  const tx = (await getDB()).transaction(store, 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('files', id))?.blob

export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(['sessionsStaging', 'filesStaging'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.done,
  ])
}

export const addStagingSession = async (session: Session): Promise<void> => {
  await (await getDB()).add('sessionsStaging', session)
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

export const updateStagingFileTypes = async (types: ReadonlyMap<string, string>): Promise<void> => {
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      for (let cursor = await tx.store.openCursor(); cursor; cursor = await cursor.continue()) {
        const session = cursor.value
        let changed = false
        for (const message of session.messages) {
          if (message.role !== 'user') {
            continue
          }
          for (const file of message.files) {
            const type = types.get(file.id) ?? ''
            if (file.mimeType !== type) {
              file.mimeType = type
              changed = true
            }
          }
        }
        if (changed) {
          await cursor.update(session)
        }
      }
    })(),
    tx.done,
  ])
}

export const commitStaging = async (): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging', 'streamSnapshots'],
    'readwrite'
  )
  await tx.objectStore('streamSnapshots').clear()
  const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        await target.put(cursor.value)
        if (to === 'sessions') {
          const summary = storedSummary(cursor.value as Session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      abortTransaction(tx)
      throw error
    }
  }
  await Promise.all([move('sessionsStaging', 'sessions'), move('filesStaging', 'files'), tx.done])
  return summaries
}

export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
