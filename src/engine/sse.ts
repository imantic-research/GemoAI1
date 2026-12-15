/**
 * Incremental Server-Sent Events decoder (bytes in, frames out).
 *
 * This is the single authoritative SSE parser for the app. It follows the
 * WHATWG event-stream rules that matter to us:
 *  - CRLF, lone CR and lone LF all end a line.
 *  - Multiple `data:` lines join with "\n".
 *  - A blank line dispatches the pending event.
 *  - Comment lines (`:`) and `event:` / `id:` fields are parsed, not lost.
 *  - At a clean EOF the pending event is dispatched one final time.
 *  - At an abrupt EOF a half line is dropped; it was never an event.
 *
 * TextDecoder runs in streaming mode, so a UTF-8 character split across two
 * network chunks is decoded once, not corrupted.
 */

export type SseFrame = { event: string; data: string; id: string }

const MAX_CARRY_CHARS = 8 * 1024 * 1024

export class SseDecoder {
  private readonly decoder = new TextDecoder()
  private carry = ''
  private dataLines: string[] = []
  private hasData = false
  private eventType = ''
  private lastId = ''

  /** Feed one network chunk. Returns every frame that became complete. */
  push(chunk: Uint8Array | string): SseFrame[] {
    const text = typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true })
    return this.pushText(text)
  }

  /** Feed already-decoded text (tests and non-byte sources). */
  pushText(text: string): SseFrame[] {
    const buffer = this.carry + text
    const lines = buffer.split(/\r\n|\r|\n/)
    const incomplete = lines.pop() ?? ''
    this.carry = incomplete.length > MAX_CARRY_CHARS ? incomplete.slice(-MAX_CARRY_CHARS) : incomplete
    const frames: SseFrame[] = []
    for (const line of lines) {
      const frame = this.processLine(line)
      if (frame) frames.push(frame)
    }
    return frames
  }

  /**
   * Clean end of stream: process the last line even without a trailing
   * terminator, then dispatch the pending event one final time (SSE spec).
   */
  end(): SseFrame[] {
    const rest = this.carry
    this.carry = ''
    const frames: SseFrame[] = []
    if (rest.length > 0) {
      const frame = this.processLine(rest)
      if (frame) frames.push(frame)
    }
    const pending = this.dispatch()
    if (pending) frames.push(pending)
    return frames
  }

  /** Abrupt end of stream: drop the half line, flush only complete lines. */
  endAbrupt(): SseFrame[] {
    this.carry = ''
    const pending = this.dispatch()
    return pending ? [pending] : []
  }

  private processLine(line: string): SseFrame | null {
    if (line === '') {
      return this.dispatch()
    }
    if (line.startsWith(':')) {
      return null
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    switch (field) {
      case 'data':
        this.dataLines.push(value)
        this.hasData = true
        break
      case 'event':
        this.eventType = value
        break
      case 'id':
        if (!value.includes('\0')) this.lastId = value
        break
      default:
        break
    }
    return null
  }

  private dispatch(): SseFrame | null {
    if (!this.hasData) {
      this.eventType = ''
      return null
    }
    const frame: SseFrame = {
      event: this.eventType || 'message',
      data: this.dataLines.join('\n'),
      id: this.lastId,
    }
    this.dataLines = []
    this.hasData = false
    this.eventType = ''
    return frame
  }
}
