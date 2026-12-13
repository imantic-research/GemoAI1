/**
 * PolitenessGuard — R8.
 *
 * The assistant does not take insults. This module is the product rule:
 *  - a message that insults the assistant is NOT sent to the model,
 *  - the user gets a firm boundary reply instead of an answer,
 *  - after MAX_STRIKES insults inside STRIKE_WINDOW_MS, sending is paused for
 *    INSULT_COOLDOWN_MS (5 minutes). The pause is per user and stored locally.
 *
 * The reply is firm, not abusive: no insult is returned, and the reason is
 * stated in plain words. Ordinary complaints ("this is wrong", "you did not
 * understand") are not insults and pass through untouched.
 *
 * Pure module: localStorage is optional, so tests run in Node.
 */

import { translate, type TranslationKey } from '../../i18n/index.js'

export const INSULT_COOLDOWN_MS = 5 * 60_000
export const MAX_STRIKES = 3
export const STRIKE_WINDOW_MS = 10 * 60_000

const STORAGE_KEY = 'gemo:politeness'

type UserRecord = { strikes: number[]; until: number }
type Store = Record<string, UserRecord>

export type PolitenessDecision =
  | { action: 'allow' }
  | {
      action: 'warn'
      strikes: number
      message: string
      toast: string
      toastKey: TranslationKey
    }
  | {
      action: 'cooldown'
      strikes: number
      until: number
      message: string
      toast: string
      toastKey: TranslationKey
    }

const readStored = (): Store => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const store: Store = {}
      for (const [key, value] of Object.entries(parsed as Store)) {
        if (!value || typeof value !== 'object') {
          continue
        }
        const strikes = Array.isArray(value.strikes)
          ? value.strikes.filter((at): at is number => typeof at === 'number' && Number.isFinite(at))
          : []
        store[key] = {
          strikes,
          until: typeof value.until === 'number' && Number.isFinite(value.until) ? value.until : 0,
        }
      }
      return store
    }
  } catch {
  }
  return {}
}

let cache: Store | null = null

const readStore = (): Store => {
  if (cache === null) {
    cache = readStored()
  }
  return cache
}

const writeStore = (store: Store): void => {
  cache = store
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
  }
}

const ARABIC_MARKS = /[\u064B-\u0652\u0670\u0640]/g

/** Folds alef/ya/ta-marbuta and drops diacritics so spelling variants match. */
export const normalizeForInsultCheck = (text: string): string =>
  text
    .toLowerCase()
    .replace(ARABIC_MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()

/** Insult addressed to the assistant, Arabic/Darija. Needs a second person. */
const DIRECTED_AR =
  /(?:انت|انتي|راك|راكي|نتي|انتم)\s*(?:يا\s+)?(?:غبي|غبيه|حمار|حماره|فاشل|فاشله|حقير|حقيره|تافه|تافهه|كلب|قذر|قذره|معفن|معفنه|خنزير|متخلف|متخلفه|بليد|بليده|مقرف|مقرفه|زبل|حيوان)/

/** Same words placed before the pronoun: "يا غبي انت". */
const REVERSED_AR =
  /(?:يا\s+)?(?:غبي|حمار|فاشل|حقير|متخلف|خنزير|حيوان)\s*(?:انت|راك)/

/** Clear profanity: an insult on its own, no pronoun needed. */
const PROFANITY_AR =
  /(?:شرموط|قحبه|كس امك|طز فيك|خرا عليك|زبي فيك|تبا لك|لعنة عليك|يلعن دينك|نيك امك)/

/** Insult addressed to the assistant, English. Needs a second person. */
const DIRECTED_EN =
  /\b(?:you|u|ur|youre|you're)\s*(?:are\s*)?(?:just\s+|so\s+|really\s+|such\s+an?\s+)?(?:stupid|dumb|idiot|moron|retarded|useless|worthless|pathetic|trash|garbage|clown|joke|imbecile)\b/

const PROFANITY_EN =
  /\b(?:f+u+c+k+|f\*ck|screw you|shut up|go to hell|piece of (?:shit|crap)|dumbass|asshole)\b/

export const detectInsult = (text: string): boolean => {
  if (typeof text !== 'string' || text.trim() === '') {
    return false
  }
  const normalized = normalizeForInsultCheck(text).replace(/[!?.,،؛:*_"'`]/g, ' ')
  return (
    DIRECTED_AR.test(normalized) ||
    REVERSED_AR.test(normalized) ||
    PROFANITY_AR.test(normalized) ||
    DIRECTED_EN.test(normalized.replace(/\s+/g, ' ')) ||
    PROFANITY_EN.test(normalized)
  )
}

const cooldownMessage = (minutes: number): string =>
  translate('politenessCooldownMessage', { minutes })

export const evaluatePoliteness = (
  userId: string,
  text: string,
  now: number = Date.now()
): PolitenessDecision => {
  const key = userId && userId.trim() !== '' ? userId : 'local'
  const store: Store = { ...readStore() }
  const record = store[key] ?? { strikes: [], until: 0 }

  if (record.until > now) {
    const minutes = Math.max(1, Math.ceil((record.until - now) / 60_000))
    return {
      action: 'cooldown',
      strikes: record.strikes.length,
      until: record.until,
      message: cooldownMessage(minutes),
      toast: translate('politenessCooldownToast', { minutes }),
      toastKey: 'politenessCooldownToast',
    }
  }

  if (!detectInsult(text)) {
    return { action: 'allow' }
  }

  const strikes = [...record.strikes.filter((at) => now - at < STRIKE_WINDOW_MS), now]

  if (strikes.length >= MAX_STRIKES) {
    const until = now + INSULT_COOLDOWN_MS
    store[key] = { strikes: [], until }
    writeStore(store)
    const minutes = Math.ceil(INSULT_COOLDOWN_MS / 60_000)
    return {
      action: 'cooldown',
      strikes: strikes.length,
      until,
      message: cooldownMessage(minutes),
      toast: translate('politenessCooldownToast', { minutes }),
      toastKey: 'politenessCooldownToast',
    }
  }

  store[key] = { strikes, until: 0 }
  writeStore(store)
  return {
    action: 'warn',
    strikes: strikes.length,
    message: translate('politenessStrikeMessage', { strikes: strikes.length, max: MAX_STRIKES }),
    toast: translate('politenessStrikeToast', { strikes: strikes.length, max: MAX_STRIKES }),
    toastKey: 'politenessStrikeToast',
  }
}

export const politenessStatus = (
  userId: string,
  now: number = Date.now()
): { strikes: number; until: number; blocked: boolean } => {
  const key = userId && userId.trim() !== '' ? userId : 'local'
  const record = readStore()[key]
  if (!record) {
    return { strikes: 0, until: 0, blocked: false }
  }
  return {
    strikes: record.strikes.filter((at) => now - at < STRIKE_WINDOW_MS).length,
    until: record.until,
    blocked: record.until > now,
  }
}

export const resetPoliteness = (userId?: string): void => {
  if (userId === undefined) {
    writeStore({})
    return
  }
  const store = { ...readStore() }
  delete store[userId]
  writeStore(store)
}
