export type ServerSentEvent = {
  event: string
  data: string
  lastEventId: string
}

const LINE_BREAK = /\r\n|\r|\n/g

export class ServerSentEventDecoder {
  private buffer = ''
  private data = ''
  private hasData = false
  private eventType = ''
  private lastEventId = ''

  push(text: string): ServerSentEvent[] {
    this.buffer += text
    const events: ServerSentEvent[] = []
    let lineStart = 0
    LINE_BREAK.lastIndex = 0
    for (let match = LINE_BREAK.exec(this.buffer); match; match = LINE_BREAK.exec(this.buffer)) {
      if (match[0] === '\r' && LINE_BREAK.lastIndex === this.buffer.length) {
        break
      }
      const event = this.processLine(this.buffer.slice(lineStart, match.index))
      if (event) {
        events.push(event)
      }
      lineStart = LINE_BREAK.lastIndex
    }
    this.buffer = this.buffer.slice(lineStart)
    return events
  }

  /**
   * نهاية الملف (EOF) — وفق مواصفة SSE (§event-stream-interpretation):
   * "Once the end of the file is reached, the user agent must dispatch the
   * event one final time". الحدث المعلَّق الذي اكتملت أسطره (data/ event)
   * دون سطر فارغ يُرسَل مرة أخيرة؛ السطر المبتور في منتصفه يُهمَل —
   * لا يُصدر الحدث المخالف للمواصفة أبدًا.
   */
  end(): ServerSentEvent[] {
    const events: ServerSentEvent[] = []
    if (this.buffer.endsWith('\r')) {
      // سطر انتهى بـ CR عند EOF: CR وحده فاصل سطر معتبر — عالجه ثم أرسل.
      const event = this.processLine(this.buffer.slice(0, -1))
      if (event) {
        events.push(event)
      }
    }
    // الشحنة النهائية للحدث المعلَّق (data مكتملة الأسطر بلا سطر فارغ).
    const final = this.dispatch()
    if (final) {
      events.push(final)
    }
    this.buffer = ''
    return events
  }

  private processLine(line: string): ServerSentEvent | null {
    if (line === '') {
      return this.dispatch()
    }
    if (line.startsWith(':')) {
      return null
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }
    switch (field) {
      case 'data':
        this.data = this.hasData ? `${this.data}\n${value}` : value
        this.hasData = true
        break
      case 'event':
        this.eventType = value
        break
      case 'id':
        if (!value.includes('\0')) {
          this.lastEventId = value
        }
        break
      default:
        break
    }
    return null
  }

  private dispatch(): ServerSentEvent | null {
    const event: ServerSentEvent | null = this.hasData
      ? { event: this.eventType || 'message', data: this.data, lastEventId: this.lastEventId }
      : null
    this.data = ''
    this.hasData = false
    this.eventType = ''
    return event
  }
}

export const DEFAULT_SSE_IDLE_TIMEOUT_MS = 45_000
export const DEFAULT_SSE_FIRST_BYTE_TIMEOUT_MS = 25_000
export const DEFAULT_SSE_EVENT_IDLE_TIMEOUT_MS = 45_000
export const DEFAULT_SSE_FIRST_EVENT_TIMEOUT_MS = 120_000

export async function* readServerSentEvents(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  idleTimeoutMs: number = DEFAULT_SSE_IDLE_TIMEOUT_MS,
  onBeat?: () => void,
  eventIdleTimeoutMs: number = DEFAULT_SSE_EVENT_IDLE_TIMEOUT_MS,
  firstEventTimeoutMs: number = DEFAULT_SSE_FIRST_EVENT_TIMEOUT_MS
): AsyncGenerator<ServerSentEvent> {
  const reader = stream.getReader()
  let sawFirstByte = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let eventTimer: ReturnType<typeof setTimeout> | null = null
  let sawFirstEvent = false
  const onAbort = () => {
    reader.cancel(signal?.reason).catch(() => {})
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (eventTimer) {
      clearTimeout(eventTimer)
      eventTimer = null
    }
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  const textDecoder = new TextDecoder()
  const decoder = new ServerSentEventDecoder()
  let finished = false
  const idleReject = (message: string) =>
    new Promise<never>((_, reject) => {
      idleTimer = setTimeout(() => {
        idleTimer = null
        reject(new Error(message))
        reader.cancel().catch(() => {})
      }, idleTimeoutMs)
    })
  const eventReject = (window: number) =>
    new Promise<never>((_, reject) => {
      eventTimer = setTimeout(() => {
        eventTimer = null
        reject(
          new Error(
            sawFirstEvent
              ? `SSE stream event-stall: no real event for ${Math.round(window / 1000)}s (keep-alive bytes only) — the upstream appears hung.`
              : `SSE stream event-stall before first event: nothing actionable for ${Math.round(window / 1000)}s.`
          )
        )
        reader.cancel().catch(() => {})
      }, window)
    })
  let eventRacePromise: Promise<never> | null = null
  const armEventWindow = (window: number): Promise<never> => {
    if (eventTimer) {
      clearTimeout(eventTimer)
      eventTimer = null
    }
    const deadline = eventReject(window)
    deadline.catch(() => {})
    return deadline
  }
  try {
    for (;;) {
      const window = sawFirstByte ? idleTimeoutMs : Math.min(idleTimeoutMs, DEFAULT_SSE_FIRST_BYTE_TIMEOUT_MS)
      if (eventRacePromise === null) {
        eventRacePromise = armEventWindow(
          sawFirstEvent ? eventIdleTimeoutMs : firstEventTimeoutMs
        )
      }
      const { done, value } = await Promise.race([
        reader.read(),
        idleReject(
          sawFirstByte
            ? `SSE stream idle: no data received for ${Math.round(window / 1000)}s — the connection appears stalled.`
            : `SSE stream stalled before first byte: nothing received for ${Math.round(window / 1000)}s.`
        ),
        eventRacePromise,
      ])
      if (idleTimer) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
      if (done) {
        finished = true
        const finalEvents = [...decoder.push(textDecoder.decode()), ...decoder.end()]
        if (eventTimer) {
          clearTimeout(eventTimer)
          eventTimer = null
        }
        eventRacePromise = null
        yield* finalEvents
        return
      }
      sawFirstByte = true
      onBeat?.()
      const events = decoder.push(textDecoder.decode(value, { stream: true }))
      if (events.length > 0) {
        sawFirstEvent = true
        if (eventTimer) {
          clearTimeout(eventTimer)
          eventTimer = null
          eventRacePromise = null
        }
      }
      yield* events
    }
  } finally {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
    if (eventTimer) {
      clearTimeout(eventTimer)
      eventTimer = null
    }
    signal?.removeEventListener('abort', onAbort)
    if (!finished) {
      reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }
}
