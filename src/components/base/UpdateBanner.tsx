import { useTranslate } from '../../i18n/index.js'
import { useNotifications } from '../../services/notifications/store.js'
import {
  applyPwaUpdate,
  dismissPwaUpdate,
  usePwaUpdate,
} from '../../services/pwa/updateState.js'
import { IconCloseFill14 } from './icons.js'
import styles from './UpdateBanner.module.css'

/**
 * Minimal Google-style update snackbar: clean copy, text action, and dismiss.
 * Anchored inside the workspace main frame so it centers cleanly with the active
 * canvas and stays clear of both mobile headers and the bottom composer.
 */
export const UpdateBanner = () => {
  const t = useTranslate()
  const notificationsOpen = useNotifications((state) => state.open)
  const available = usePwaUpdate((state) => state.available)
  const bannerDismissed = usePwaUpdate((state) => state.bannerDismissed)
  const deferred = usePwaUpdate((state) => state.deferred)
  const updating = usePwaUpdate((state) => state.updating)
  if (!available || bannerDismissed || notificationsOpen) {
    return null
  }

  return (
    <div className={styles.notice} role="status" aria-live="polite">
      <span className={styles.text} dir="auto">
        {deferred ? t('updateDeferredLabel') : t('updateAvailableLabel')}
      </span>
      {deferred ? null : (
        <button
          type="button"
          className={styles.action}
          disabled={updating}
          onClick={applyPwaUpdate}
        >
          {updating ? t('updateUpdatingAction') : t('updateNowAction')}
        </button>
      )}
      <button
        type="button"
        className={styles.dismiss}
        aria-label={t('updateDismissLabel')}
        onClick={dismissPwaUpdate}
      >
        <IconCloseFill14 />
      </button>
    </div>
  )
}
