import { en } from './en.js'

export type TranslationKey = keyof typeof en
export type TranslationParams = Record<string, string | number>
export type TranslationMessage = { key: TranslationKey; params?: TranslationParams }
export type LinkedMessage = TranslationMessage & {
  type?: 'error'
  link?: { key: TranslationKey; href: string }
}

export const isTranslationKey = (key: unknown): key is TranslationKey =>
  typeof key === 'string' && Object.hasOwn(en, key)

const createTranslator =
  (messages: Record<TranslationKey, string>) =>
  (key: TranslationKey, params?: TranslationParams): string => {
    const template = messages[key]
    if (typeof template !== 'string') {
      return String(key)
    }
    return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = params?.[name]
      return typeof value === 'string' || typeof value === 'number' ? String(value) : placeholder
    })
  }

/** English-only product copy. All locales resolve to English. */
const english = createTranslator(en)

export const useTranslate = () => english

export const translate = (key: TranslationKey, params?: TranslationParams): string =>
  english(key, params)
