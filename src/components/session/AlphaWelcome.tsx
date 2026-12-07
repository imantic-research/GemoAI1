import { useEffect, useState } from 'react'
import styles from './AlphaWelcome.module.css'

/** 首次打开的欢迎卡：
 *  - 暗色遮罩 + 居中卡片 + Logo + 标题 + Beta 徽标 + 说明 + Get started；
 *  - 卡面完全走主题变量：浅色主题白卡、深色主题深色卡（随 body[data-ds-dark-theme] 切换）；
 *  - v1.48.4（用户命令 «حسنها و حدثث صورتها و كلامها Welcome to Gemo AI — Your
 *    intelligent AI assistant, built to make everything easier»）：头图换为 Gemo
 *    专属古典庄园水彩画（沿用用户参考图的庄园意象，无内嵌文字），文案按用户
 *    原文更新；存储键升代（alpha-welcome-2）—— 老用户也能看到新卡一次。 */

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
    // 存储不可用时仅在本次会话内生效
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
