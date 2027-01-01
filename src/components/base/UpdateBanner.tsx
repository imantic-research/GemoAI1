import { useTranslate } from '../../i18n/index.js'
import { useNotifications } from '../../services/notifications/store.js'
import {
  applyPwaUpdate,
  dismissPwaUpdate,
  usePwaUpdate,
} from '../../services/pwa/updateState.js'
import { AnnouncementBanner } from './AnnouncementBanner.js'

/**
 * Full-width top update announcement bar aligned inside the workspace main frame
 * so it sits crisply above content and never floats over headers or messages.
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
    <AnnouncementBanner
      variant={deferred ? 'info' : 'success'}
      title={deferred ? t('updateDeferredLabel') : t('updateAvailableLabel')}
      actionLabel={deferred ? undefined : updating ? t('updateUpdatingAction') : t('updateNowAction')}
      onAction={deferred ? undefined : applyPwaUpdate}
      actionDisabled={updating}
      onDismiss={dismissPwaUpdate}
      dismissLabel={t('updateDismissLabel')}
    />
  )
}
