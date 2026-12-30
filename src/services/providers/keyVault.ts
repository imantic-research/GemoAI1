/**
 * Device vault for BYO provider API keys.
 *
 * Keys are encrypted at rest with AES-GCM. The encryption key is a
 * non-extractable CryptoKey generated in the browser and kept in IndexedDB;
 * localStorage only ever receives the sanitized providers (apiKey: null).
 * The plaintext lives in memory only, after `initKeyVault()` unlocks it.
 *
 * When IndexedDB/WebCrypto is unavailable (older browser, private mode,
 * Node tests) the vault reports `ready: false` and callers keep the legacy
 * behavior instead of dropping keys.
 */

const DB_NAME = 'gemo-provider-vault'
const DB_VERSION = 1
const DEVICE_KEY_STORE = 'device'
const SECRET_STORE = 'secrets'
const DEVICE_KEY_ID = 'device-key'

type EncryptedSecret = { iv: Uint8Array; data: ArrayBuffer }

const plain = new Map<string, string>()
let vaultReady = false
let deviceKey: CryptoKey | null = null
let dbPromise: Promise<IDBDatabase> | null = null

const openDb = (): Promise<IDBDatabase> => {
  if (dbPromise) {
    return dbPromise
  }
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(DEVICE_KEY_STORE)) {
        db.createObjectStore(DEVICE_KEY_STORE)
      }
      if (!db.objectStoreNames.contains(SECRET_STORE)) {
        db.createObjectStore(SECRET_STORE)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      // Another tab asked to delete or upgrade the vault: let it proceed.
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error ?? new Error('vault open failed'))
    request.onblocked = () => reject(new Error('vault open blocked'))
  })
  // A failed open must not poison later attempts (private mode, quota, …).
  void dbPromise.catch(() => {
    dbPromise = null
  })
  return dbPromise
}

const idbGet = <T,>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(request.error)
  })

const idbGetAll = <T,>(db: IDBDatabase, store: string): Promise<[string, T][]> =>
  new Promise((resolve, reject) => {
    const objectStore = db.transaction(store, 'readonly').objectStore(store)
    const keysRequest = objectStore.getAllKeys()
    const valuesRequest = objectStore.getAll()
    let keys: IDBValidKey[] | null = null
    let values: unknown[] | null = null
    const finish = () => {
      if (keys && values) {
        resolve(keys.map((key, index) => [String(key), values![index] as T]))
      }
    }
    keysRequest.onsuccess = () => {
      keys = keysRequest.result
      finish()
    }
    valuesRequest.onsuccess = () => {
      values = valuesRequest.result
      finish()
    }
    keysRequest.onerror = () => reject(keysRequest.error)
    valuesRequest.onerror = () => reject(valuesRequest.error)
  })

const idbPut = (db: IDBDatabase, store: string, key: string, value: unknown): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readwrite').objectStore(store).put(value, key)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })

const idbDelete = (db: IDBDatabase, store: string, key: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readwrite').objectStore(store).delete(key)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })

const ensureDeviceKey = async (db: IDBDatabase): Promise<CryptoKey> => {
  if (deviceKey) {
    return deviceKey
  }
  const existing = await idbGet<CryptoKey>(db, DEVICE_KEY_STORE, DEVICE_KEY_ID)
  if (existing) {
    deviceKey = existing
    return existing
  }
  const created = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  await idbPut(db, DEVICE_KEY_STORE, DEVICE_KEY_ID, created)
  deviceKey = created
  return created
}

export const initKeyVault = async (): Promise<{ ready: boolean; keys: Map<string, string> }> => {
  try {
    if (!globalThis.crypto?.subtle || typeof indexedDB === 'undefined') {
      return { ready: false, keys: plain }
    }
    const db = await openDb()
    const key = await ensureDeviceKey(db)
    const entries = await idbGetAll<EncryptedSecret>(db, SECRET_STORE)
    for (const [id, secret] of entries) {
      try {
        const decrypted = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: secret.iv as unknown as BufferSource },
          key,
          secret.data
        )
        plain.set(id, new TextDecoder().decode(decrypted))
      } catch {
        // Corrupted entry: drop it from memory; the next save overwrites it.
      }
    }
    vaultReady = true
    return { ready: true, keys: plain }
  } catch {
    return { ready: false, keys: plain }
  }
}

export const isVaultReady = (): boolean => vaultReady

export const vaultKeyOf = (providerId: string): string | undefined => plain.get(providerId)

export const setVaultKey = async (providerId: string, apiKey: string | null): Promise<void> => {
  const value = apiKey?.trim() ?? ''
  if (value) {
    plain.set(providerId, value)
  } else {
    plain.delete(providerId)
  }
  if (!vaultReady) {
    return
  }
  try {
    const db = await openDb()
    const key = await ensureDeviceKey(db)
    if (!value) {
      await idbDelete(db, SECRET_STORE, providerId)
      return
    }
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      key,
      new TextEncoder().encode(value)
    )
    await idbPut(db, SECRET_STORE, providerId, { iv, data } satisfies EncryptedSecret)
  } catch {
    // Encryption/storage failure never blocks the session; the key stays in memory.
  }
}
