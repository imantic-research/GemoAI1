import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * 应用级 ErrorBoundary（2026 稳定性兜底）：
 * 任何渲染崩溃都不再让整页变黑/变红 —— 显示可恢复的错误卡：
 * - 「重试」：强制重新挂载应用（本地数据不受影响）；
 * - 「重置并刷新」：仅在重试无效时使用，清除运行时缓存（localStorage 的缓存类键）后刷新。
 */

type ErrorBoundaryState = {
  error: Error | null
  attempt: number
}

const RECOVERABLE_CACHE_KEYS = [
  // v1.10.0：任务队列已整体移除（用户命令）—— 旧版本遗留的队列缓存键仍在此清理
  'chat-demo:task-queue',
  'gemocode:task-queue',
  'gemocode:project-context',
]

export class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, attempt: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // 控制台保留完整堆栈便于排查；不向任何外部服务上报
    console.error('[AppErrorBoundary]', error, info.componentStack)
  }

  private readonly retry = () => {
    this.setState((state) => ({ error: null, attempt: state.attempt + 1 }))
  }

  private readonly resetAndReload = () => {
    for (const key of RECOVERABLE_CACHE_KEYS) {
      try {
        localStorage.removeItem(key)
      } catch {
        // 忽略
      }
    }
    window.location.reload()
  }

  override render() {
    const { error } = this.state
    if (!error) {
      return this.props.children
    }
    const styles = {
      wrap: {
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        backgroundColor: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-primary, #1f2329)',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      } as const,
      card: {
        maxWidth: 460,
        display: 'flex',
        flexDirection: 'column' as const,
        gap: 14,
        padding: 28,
        borderRadius: 16,
        border: '1px solid rgba(0,0,0,0.1)',
        backgroundColor: 'rgba(127,127,127,0.06)',
        textAlign: 'center' as const,
      },
      title: { margin: 0, fontSize: 17, fontWeight: 600 },
      body: { margin: 0, fontSize: 13.5, lineHeight: 1.6, opacity: 0.75 },
      detail: {
        margin: 0,
        padding: '10px 12px',
        borderRadius: 10,
        fontFamily: 'ui-monospace, monospace',
        fontSize: 11.5,
        textAlign: 'left' as const,
        opacity: 0.6,
        wordBreak: 'break-word' as const,
        maxHeight: 120,
        overflow: 'auto',
        border: '1px solid rgba(0,0,0,0.08)',
      },
      row: { display: 'flex', gap: 10, justifyContent: 'center' },
      btn: {
        padding: '9px 18px',
        borderRadius: 10,
        border: 'none',
        fontSize: 13.5,
        fontWeight: 500,
        cursor: 'pointer',
      },
    }
    return (
      <div style={styles.wrap}>
        <div style={styles.card}>
          <h2 style={styles.title}>Something went wrong</h2>
          <p style={styles.body}>
            The app hit an unexpected error. Your chats and settings are safe — try again, or reset
            cached state and reload.
          </p>
          <pre style={styles.detail}>{String(error.message ?? error)}</pre>
          <div style={styles.row}>
            <button
              type="button"
              style={{ ...styles.btn, backgroundColor: '#3964fe', color: '#fff' }}
              onClick={this.retry}
            >
              Try again
            </button>
            <button
              type="button"
              style={{
                ...styles.btn,
                backgroundColor: 'transparent',
                border: '1px solid rgba(0,0,0,0.18)',
              }}
              onClick={this.resetAndReload}
            >
              Reset cache &amp; reload
            </button>
          </div>
        </div>
      </div>
    )
  }
}
