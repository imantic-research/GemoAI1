import { useEffect, useState } from 'react'
import styles from './AlphaWelcome.module.css'

const ESTATE_IMAGE = new URL('../../assets/brand/welcome-estate.png', import.meta.url).href
const APP_ICON = new URL('../../assets/appicon-192.png', import.meta.url).href

const STORAGE_KEY = 'chat-demo:alpha-welcome-2'

const hasSeenCard = (): boolean => {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'seen'
  } catch {
    return false
  }
}

const markSeen = () => {
  try {
    localStorage.setItem(STORAGE_KEY, 'seen')
  } catch {
  }
}

export const AlphaWelcome = () => {
  const [open, setOpen] = useState(!hasSeenCard())

  useEffect(() => {
    if (!open) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const dismiss = () => {
    markSeen()
    setOpen(false)
  }

  if (!open) {
    return null
  }

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="Welcome to Gemo AI"
      onClick={dismiss}
    >
      <div className={styles.card} onClick={(event) => event.stopPropagation()}>
        <div className={styles.hero} aria-hidden>
          <img className={styles.heroImage} src={ESTATE_IMAGE} alt="" draggable={false} />
          <div className={styles.heroFade} />
        </div>
        <div className={styles.body}>
          <div className={styles.titleRow}>
            <img className={styles.logo} src={APP_ICON} alt="" draggable={false} />
            <h2 className={styles.title}>Welcome to Gemo AI</h2>
            <span className={styles.alphaBadge}>Beta</span>
          </div>
          <p className={styles.text}>
            Your intelligent AI assistant, built to make everything easier.
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={dismiss}>
              Get started
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
