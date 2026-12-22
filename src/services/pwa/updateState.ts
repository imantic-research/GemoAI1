import { create } from 'zustand'
import { reloadForVersion } from '../versionCheck.js'

/**
 * Safe PWA update state.
 *
 * - A new service worker waits (no automatic skipWaiting in sw.ts).
 * - A new deployed version from /version is reported instead of reloading.
 * - The user sees one update notice / notification with "Update now" and can dismiss the toast.
 * - If a reply is streaming, the update is deferred until it ends.
 * - Clicking Update ALWAYS responds cleanly: clears stale shell caches/guards, activates any
 *   waiting service worker with a fast guaranteed fallback, and reloads the page.
 */
type UpdateReason = 'version' | 'sw' | null

type UpdateState = {
  available: boolean
  reason: UpdateReason
  deferred: boolean
  updating: boolean
  remoteVersion: string | null
  bannerDismissed: boolean
}

export const usePwaUpdate = create<UpdateState>(() => ({
  available: false,
  reason: null,
  deferred: false,
  updating: false,
  remoteVersion: null,
  bannerDismissed: false,
}))

type StreamProbe = () => boolean

let streamProbe: StreamProbe = () => false
let waitingRegistration: ServiceWorkerRegistration | null = null
let controllerReloadArmed = false
let controllerListenerBound = false
const SW_RELOAD_KEY = 'gemo-sw-reloaded'
const DISMISS_KEY = 'gemo-update-dismissed'

const readDismissed = (): string => {
  try {
    return sessionStorage.getItem(DISMISS_KEY) ?? ''
  } catch {
    return ''
  }
}

const writeDismissed = (value: string): void => {
  try {
    sessionStorage.setItem(DISMISS_KEY, value)
  } catch {
    // Storage unavailable: dismissal only lives in memory for this page.
  }
}

export const setPwaStreamProbe = (probe: StreamProbe): void => {
  streamProbe = probe
}

const clearShellCachesQuick = async (): Promise<void> => {
  if (typeof caches === 'undefined') {
    return
  }
  try {
    const names = await caches.keys()
    await Promise.all(
      names
        .filter((name) => name.startsWith('gemo-shell-'))
        .map((name) => caches.delete(name)),
    )
  } catch {
    // Ignore CacheStorage restrictions.
  }
}

const forceReloadFresh = (): void => {
  const remote = usePwaUpdate.getState().remoteVersion
  const trigger = () => {
    try {
      sessionStorage.setItem(SW_RELOAD_KEY, '1')
    } catch {
    }
    if (remote) {
      reloadForVersion(remote, true)
      return
    }
    window.location.reload()
  }
  const timer = window.setTimeout(trigger, 180)
  void clearShellCachesQuick().finally(() => {
    window.clearTimeout(timer)
    trigger()
  })
}

const bindControllerReload = (): void => {
  if (controllerListenerBound || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return
  }
  controllerListenerBound = true
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controllerReloadArmed) {
      return
    }
    controllerReloadArmed = false
    try {
      sessionStorage.setItem(SW_RELOAD_KEY, '1')
    } catch {
    }
    window.location.reload()
  })
}

const markAvailable = (reason: Exclude<UpdateReason, null>): void => {
  const current = usePwaUpdate.getState()
  const dismissed = readDismissed() === reason
  if (current.available && current.reason === reason && current.bannerDismissed === dismissed) {
    return
  }
  usePwaUpdate.setState((state) => ({
    ...state,
    available: true,
    reason,
    bannerDismissed: dismissed,
  }))
}

/** Called by the version radar when /version differs from this build. */
export const notifyVersionMismatch = (remote: string): void => {
  void waitingRegistration?.update().catch(() => {})
  const dismissed = readDismissed() === remote
  usePwaUpdate.setState((state) => ({
    ...state,
    available: true,
    reason: 'version',
    remoteVersion: remote,
    bannerDismissed: dismissed,
  }))
}

/** Called by previewServer when a new worker reaches the waiting state. */
export const watchServiceWorkerRegistration = (
  registration: ServiceWorkerRegistration
): void => {
  waitingRegistration = registration
  bindControllerReload()
  const checkWaiting = () => {
    if (registration.waiting) {
      markAvailable('sw')
    }
  }
  checkWaiting()
  registration.addEventListener('updatefound', () => {
    const installing = registration.installing
    if (!installing) {
      return
    }
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        markAvailable('sw')
      }
    })
  })
}

const activateWaitingAndReload = (waiting: ServiceWorker): void => {
  controllerReloadArmed = true
  waiting.postMessage({ type: 'gemo-skip-waiting' })
  // Guaranteed fallback if controllerchange does not fire promptly.
  window.setTimeout(() => {
    controllerReloadArmed = false
    forceReloadFresh()
  }, 650)
}

const performUpdate = (): void => {
  usePwaUpdate.setState((state) => ({ ...state, deferred: false, updating: true }))
  writeDismissed('')
  try {
    sessionStorage.removeItem(SW_RELOAD_KEY)
  } catch {
  }

  const waiting = waitingRegistration?.waiting
  if (waiting) {
    activateWaitingAndReload(waiting)
    return
  }

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistration === 'function') {
    void navigator.serviceWorker
      .getRegistration()
      .then((registration) => {
        if (registration?.waiting) {
          waitingRegistration = registration
          bindControllerReload()
          activateWaitingAndReload(registration.waiting)
          return
        }
        forceReloadFresh()
      })
      .catch(() => {
        forceReloadFresh()
      })
    return
  }

  forceReloadFresh()
}

/** User action from the update banner or Notifications center. */
export const applyPwaUpdate = (): void => {
  const state = usePwaUpdate.getState()
  if (!state.available || state.updating) {
    return
  }
  if (streamProbe()) {
    usePwaUpdate.setState({ ...state, deferred: true })
    return
  }
  performUpdate()
}

/** User closed the floating banner; it remains available inside Notifications until applied. */
export const dismissPwaUpdate = (): void => {
  const state = usePwaUpdate.getState()
  if (!state.available) {
    return
  }
  writeDismissed(state.reason === 'version' && state.remoteVersion ? state.remoteVersion : 'sw')
  usePwaUpdate.setState({ ...state, bannerDismissed: true })
}

/** Called when streaming ends: finish an update the user already accepted. */
export const flushDeferredUpdate = (): void => {
  const state = usePwaUpdate.getState()
  if (!state.available || !state.deferred || state.updating || streamProbe()) {
    return
  }
  performUpdate()
}

/** Test/helper reset. */
export const resetPwaUpdate = (): void => {
  waitingRegistration = null
  controllerReloadArmed = false
  writeDismissed('')
  usePwaUpdate.setState({
    available: false,
    reason: null,
    deferred: false,
    updating: false,
    remoteVersion: null,
    bannerDismissed: false,
  })
}
