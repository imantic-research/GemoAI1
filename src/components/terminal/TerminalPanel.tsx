// Interactive cloud terminal panel: a real bash shell running inside the
// deployment's persistent Archil sandbox, streamed over /v1/terminal/ws.
// Output renders as plain text (ANSI escapes stripped); input, Ctrl+C and
// resize map 1:1 onto the sandbox PTY.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { PanelResizeHandle } from '../base/PanelResizeHandle.js'
import { usePanelResize } from '../base/panelResize.js'
import { useIsMobile } from '../../app/viewport.js'
import { API_ORIGIN } from '../../services/api/client.js'
import { currentToken, ensureFreshToken } from '../../services/auth/store.js'
import {
  cloudRequest,
  refreshCloudWorkspaceStatus,
  useCloudWorkspace,
} from '../../services/agent/cloudWorkspace.js'
import { closeTerminalPanel, useTerminalPanel } from './terminalPanelState.js'
import styles from './TerminalPanel.module.css'

type TerminalMessage =
  | { type: 'started'; cwd?: string }
  | { type: 'output'; data: string }
  | { type: 'exit'; status?: string; exitCode?: number; exitReason?: string }
  | { type: 'error'; message: string }

type ConnState = 'idle' | 'connecting' | 'open' | 'closed' | 'error'

/**
 * pty      — live shell inside the persistent sandbox (WebSocket bridge)
 * oneshot  — sandbox unavailable (paused / allowance exhausted): commands run
 *            through serverless execution on the disk instead, still real.
 */
type TerminalMode = 'pty' | 'oneshot'

const TERMINAL_PROMPT = '❯'

/** Strip ANSI escape sequences (CSI, OSC, simple two-char escapes). */
const stripAnsi = (text: string): string =>
  text
    // OSC sequences (window title etc.) — terminated by BEL or ST
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    // CSI sequences (colors, cursor movement, bracketed paste)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Other escapes (charset selection, single-char)
    .replace(/\x1b[@-Z\\-_]/g, '')

/** Render carriage-return redraws (progress bars) as plain lines. */
const normalizeCarriageReturns = (text: string): string => {
  const lines: string[] = []
  for (const line of text.split('\n')) {
    const parts = line.split('\r')
    // The last segment after \r wins, mirroring an overwriting terminal.
    lines.push(parts[parts.length - 1] ?? '')
  }
  return lines.join('\n')
}

const decodeBase64 = (data: string): string => {
  try {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return ''
  }
}

const outputLines = (text: string): string[] => {
  const merged = normalizeCarriageReturns(stripAnsi(text))
  return merged.split('\n')
}

const TerminalPanelImpl = ({ sessionId }: { sessionId: string }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth } = usePanelResize(
    'gemocode:panel-width-terminal',
    420,
  )
  const cloudStatus = useCloudWorkspace((state) => state.status)
  const cloudInfo = useCloudWorkspace((state) => state.info)

  const [connState, setConnState] = useState<ConnState>('idle')
  const [mode, setMode] = useState<TerminalMode>('pty')
  const [errorText, setErrorText] = useState('')
  const [lines, setLines] = useState<string[]>([])
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [busy, setBusy] = useState(false)

  const socketRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef(0)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pendingInputRef = useRef<string[]>([])
  const startedRef = useRef(false)
  const atBottomRef = useRef(true)

  const appendOutput = useCallback((chunk: string) => {
    setLines((prev) => {
      const next = [...prev, ...outputLines(chunk)]
      return next.length > 8_000 ? next.slice(next.length - 8_000) : next
    })
  }, [])

  const sendRaw = useCallback((payload: Record<string, unknown>) => {
    const socket = socketRef.current
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload))
    }
  }, [])

  const sendInput = useCallback((data: string) => {
    if (startedRef.current) {
      sendRaw({ type: 'input', data })
    } else {
      pendingInputRef.current.push(data)
    }
  }, [sendRaw])

  // Keep a ref mirror of connState for use inside socket callbacks without
  // re-binding them.
  const connRef = useRef<ConnState>('idle')
  useEffect(() => {
    connRef.current = connState
  }, [connState])

  const connect = useCallback(() => {
    const token = currentToken()
    if (!token) {
      setConnState('error')
      setErrorText(t('terminalNeedsSignIn'))
      return
    }
    socketRef.current?.close()
    setConnState('connecting')
    setErrorText('')
    setLines([])

    const buildUrl = async (): Promise<string> => {
      const fresh = (await ensureFreshToken()) || token
      const wsOrigin = API_ORIGIN ? API_ORIGIN.replace(/^http/, 'ws') : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`
      const params = new URLSearchParams({
        token: fresh,
        session: sessionId,
        cols: '100',
        rows: '30',
      })
      return `${wsOrigin}/v1/terminal/ws?${params.toString()}`
    }

    void (async () => {
      try {
        const socket = new WebSocket(await buildUrl())
        socketRef.current = socket
        startedRef.current = false
        socket.onopen = () => {
          setConnState('open')
          // Anything typed while connecting flushes once the shell is up.
          if (pendingInputRef.current.length) {
            const queued = pendingInputRef.current.splice(0)
            for (const data of queued) socket.send(JSON.stringify({ type: 'input', data }))
          }
        }
        socket.onmessage = (event) => {
          let message: TerminalMessage
          try {
            message = JSON.parse(String(event.data)) as TerminalMessage
          } catch {
            return
          }
          if (message.type === 'started') {
            startedRef.current = true
            setMode('pty')
            if (pendingInputRef.current.length) {
              const queued = pendingInputRef.current.splice(0)
              for (const data of queued) socket.send(JSON.stringify({ type: 'input', data }))
            }
          } else if (message.type === 'output') {
            appendOutput(decodeBase64(message.data))
          } else if (message.type === 'exit') {
            startedRef.current = false
            const reason = message.exitReason ? ` — ${message.exitReason}` : ''
            appendOutput(`\n[${t('terminalExited')}${reason}]\n`)
            setConnState('closed')
          } else if (message.type === 'error') {
            startedRef.current = false
            setConnState('error')
            setErrorText(message.message || t('terminalErrorGeneric'))
            // The sandbox PTY is unavailable (paused, allowance exhausted,
            // stopping). Fall back to one-shot execution on the disk so the
            // terminal stays usable instead of dead-ending.
            setMode('oneshot')
          }
        }
        socket.onclose = () => {
          if (socketRef.current === socket) {
            socketRef.current = null
            if (startedRef.current === false && connRef.current !== 'error') {
              setConnState((state) => (state === 'error' ? state : 'closed'))
            }
            startedRef.current = false
          }
        }
      } catch (error) {
        setConnState('error')
        setErrorText(error instanceof Error ? error.message : String(error))
      }
    })()
  }, [appendOutput, sessionId, t])

  useEffect(() => {
    if (cloudStatus === 'unknown') {
      void refreshCloudWorkspaceStatus()
    }
  }, [cloudStatus])

  useEffect(() => {
    if (cloudStatus === 'available') {
      connect()
    }
    return () => {
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current)
      socketRef.current?.close()
      socketRef.current = null
    }
  }, [sessionId, cloudStatus, connect])

  useEffect(() => {
    if (atBottomRef.current && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    }
  }, [lines])

  const submit = useCallback(() => {
    const command = input
    if (!command.trim()) {
      return
    }
    if (command.trim()) {
      setHistory((prev) => [command, ...prev].slice(0, 100))
    }
    setHistoryIndex(-1)
    setInput('')
    // Echo the command locally so history reads naturally while output streams.
    appendOutput(`${TERMINAL_PROMPT} ${command}\n`)
    if (mode === 'oneshot') {
      // Serverless fallback: one fresh microVM per command, workspace root cwd.
      setBusy(true)
      void cloudRequest<{ stdout: string; stderr: string; exitCode: number | null }>(
        '/v1/exec/executions',
        { kind: 'terminal', command, workspaceId: sessionId, timeoutMs: 120_000 },
      )
        .then((result) => {
          const out = [result.stdout, result.stderr].filter(Boolean).join('\n')
          appendOutput(out || '')
          appendOutput(`[${t('terminalExitCode', { code: result.exitCode ?? '—' })}]\n`)
          setBusy(false)
        })
        .catch((error: unknown) => {
          appendOutput(`${error instanceof Error ? error.message : String(error)}\n`)
          setBusy(false)
        })
      return
    }
    sendInput(`${command}\r`)
    inputRef.current?.focus()
  }, [appendOutput, input, mode, sendInput, sessionId, t])

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        submit()
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        const next = Math.min(historyIndex + 1, history.length - 1)
        if (next >= 0) {
          setHistoryIndex(next)
          setInput(history[next])
        }
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        const next = historyIndex - 1
        setHistoryIndex(next)
        setInput(next >= 0 ? history[next] : '')
      } else if (event.key === 'c' && event.ctrlKey) {
        event.preventDefault()
        appendOutput('^C\n')
        sendInput('\x03')
        setInput('')
      } else if (event.key === 'l' && event.ctrlKey) {
        event.preventDefault()
        setLines([])
      }
    },
    [appendOutput, history, historyIndex, sendInput, setInput, submit],
  )

  const onScroll = useCallback(() => {
    const body = bodyRef.current
    if (!body) return
    atBottomRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 40
  }, [])

  const statusLabel = useMemo(() => {
    switch (connState) {
      case 'open':
        return t('terminalStatusRunning')
      case 'connecting':
        return t('terminalStatusConnecting')
      case 'closed':
        return t('terminalStatusClosed')
      case 'error':
        return t('terminalStatusError')
      default:
        return t('terminalStatusIdle')
    }
  }, [connState, t])

  const modeLabel = useMemo(
    () => (mode === 'oneshot' ? t('terminalOneShotChip') : t('terminalPtyChip')),
    [mode, t],
  )

  if (!sessionId) {
    return null
  }

  return (
    <aside
      className={clsx(styles.panel, dragging && styles.panelResizing)}
      style={isMobile ? undefined : { width, maxWidth: 'none' }}
      aria-label={t('terminalTitle')}
    >
      {!isMobile ? (
        <PanelResizeHandle
          dragging={dragging}
          onPointerDown={onHandlePointerDown}
          onReset={resetWidth}
          onNudge={nudgeWidth}
        />
      ) : null}
      <div className={styles.header}>
        <div className={styles.headerMain}>
          <span className={clsx(styles.headerIcon, connState === 'open' && styles.headerIconLive)} aria-hidden>
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
              <path
                d="M2 3.5h12v9H2z"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinejoin="round"
              />
              <path d="M4.4 6.2l2.4 2.3-2.4 2.3M7.8 11h3.8" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className={styles.headerTitle}>{t('terminalTitle')}</span>
          <span className={clsx(styles.statusChip, `conn_${connState}`)}>{statusLabel}</span>
          <span className={clsx(styles.statusChip, mode === 'oneshot' && styles.modeChip)}>{modeLabel}</span>
        </div>
        <div className={styles.headerActions}>
          {connState !== 'open' && connState !== 'connecting' && cloudStatus === 'available' ? (
            <button type="button" className={styles.linkButton} onClick={connect}>
              {t('terminalReconnect')}
            </button>
          ) : null}
          <IconButton
            icon={
              <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden>
                <path d="M3 4.6h10M6.4 4.6V3.2h3.2v1.4M4.6 4.6l.7 8h5.4l.7-8" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            }
            tooltip={t('terminalClear')}
            aria-label={t('terminalClear')}
            onClick={() => setLines([])}
          />
          <IconButton icon={<IconCloseOutline16 />} tooltip={t('close')} aria-label={t('close')} onClick={() => closeTerminalPanel()} />
        </div>
      </div>

      <div
        className={styles.body}
        ref={bodyRef}
        onScroll={onScroll}
        onClick={() => inputRef.current?.focus()}
      >
        {cloudStatus !== 'available' && connState !== 'open' ? (
          <div className={styles.notice}>
            {cloudStatus === 'checking'
              ? t('terminalChecking')
              : t('terminalUnavailable')}
            <button type="button" className={styles.linkButton} onClick={() => void refreshCloudWorkspaceStatus(true)}>
              {t('terminalRetryProbe')}
            </button>
          </div>
        ) : null}
        {errorText ? <div className={styles.noticeError}>{errorText}</div> : null}
        {mode === 'oneshot' ? <div className={styles.notice}>{t('terminalOneShotHint')}</div> : null}
        {cloudInfo?.sandboxStatus && cloudInfo.sandboxStatus !== 'running' && connState !== 'open' ? (
          <div className={styles.notice}>{t('terminalSandboxState', { state: cloudInfo.sandboxStatus })}</div>
        ) : null}
        {lines.map((line, index) => (
          <div key={index} className={styles.line}>
            {line || '\u00a0'}
          </div>
        ))}
      </div>

      <div className={styles.inputRow}>
        <span className={styles.prompt} aria-hidden>
          {TERMINAL_PROMPT}
        </span>
        <input
          ref={inputRef}
          className={styles.input}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={connState === 'open' ? t('terminalInputPlaceholder') : t('terminalInputWaiting')}
          disabled={connState !== 'open'}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
        />
        <button
          type="button"
          className={styles.ctrlButton}
          onClick={() => {
            appendOutput('^C\n')
            sendInput('\x03')
          }}
          disabled={connState !== 'open' || mode === 'oneshot' || busy}
          title="Ctrl+C"
        >
          ^C
        </button>
      </div>
    </aside>
  )
}

export const TerminalPanel = memo(function TerminalPanel() {
  const sessionId = useTerminalPanel((state) => state.sessionId)
  if (!sessionId) {
    return null
  }
  return <TerminalPanelImpl key={sessionId} sessionId={sessionId} />
})
