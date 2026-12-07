const OPEN_TAG = '<think>'
const CLOSE_TAG = '</think>'

type FeedResult = {
  visible: string
  thinking: string
}

const splitAtPartialTag = (chunk: string, tag: string): { emit: string; hold: string } => {
  const maxHold = Math.min(chunk.length, tag.length - 1)
  for (let hold = maxHold; hold > 0; hold -= 1) {
    if (tag.startsWith(chunk.slice(chunk.length - hold))) {
      return { emit: chunk.slice(0, chunk.length - hold), hold: chunk.slice(chunk.length - hold) }
    }
  }
  return { emit: chunk, hold: '' }
}

export class ThinkTagFilter {
  private mode: 'normal' | 'think' = 'normal'
  private pending = ''

  feed(text: string): FeedResult {
    this.pending += text
    let visible = ''
    let thinking = ''
    for (;;) {
      if (this.mode === 'normal') {
        const start = this.pending.indexOf(OPEN_TAG)
        if (start === -1) {
          const { emit, hold } = splitAtPartialTag(this.pending, OPEN_TAG)
          visible += emit
          this.pending = hold
          return { visible, thinking }
        }
        visible += this.pending.slice(0, start)
        this.pending = this.pending.slice(start + OPEN_TAG.length)
        this.mode = 'think'
        continue
      }
      const end = this.pending.indexOf(CLOSE_TAG)
      if (end === -1) {
        const { emit, hold } = splitAtPartialTag(this.pending, CLOSE_TAG)
        thinking += emit
        this.pending = hold
        return { visible, thinking }
      }
      thinking += this.pending.slice(0, end)
      this.pending = this.pending.slice(end + CLOSE_TAG.length)
      this.mode = 'normal'
    }
  }

  end(): FeedResult {
    const rest = this.pending
    this.pending = ''
    if (this.mode === 'think') {
      return { visible: '', thinking: rest }
    }
    return { visible: rest, thinking: '' }
  }
}
