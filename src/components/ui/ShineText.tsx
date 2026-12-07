import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import styles from './ShineText.module.css'

export function ShineText({
  children,
  className,
  duration = 1800,
}: {
  children: ReactNode
  className?: string
  duration?: number
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const style =
    duration !== 1800 ? ({ '--shine-duration': `${duration}ms` } as CSSProperties) : undefined

  useEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const apply = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0) {
        el.style.setProperty('--shine-travel', `${Math.ceil(width)}px`)
      }
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) {
      return
    }
    const revive = () => {
      if (
        !el
          .getAnimations()
          .some(
            (animation) =>
              animation instanceof CSSAnimation &&
              /shine/.test(animation.animationName) &&
              animation.playState === 'running'
          )
      ) {
        el.style.animation = 'none'
        void el.offsetWidth
        el.style.animation = ''
      }
    }
    revive()
    const watchdog = window.setInterval(revive, 3000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        revive()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(watchdog)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  return (
    <span ref={ref} className={clsx(styles.shine, className)} style={style}>
      {children}
    </span>
  )
}
