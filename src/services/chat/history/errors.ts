import { translate, type TranslationKey } from '../../../i18n/index.js'

export class BackupError extends Error {
  constructor(readonly key: TranslationKey) {
    super(translate(key))
    this.name = 'BackupError'
  }
}

export const fail = (key: TranslationKey): never => {
  throw new BackupError(key)
}
