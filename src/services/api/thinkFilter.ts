/**
 * v1.6.0（根修 M5）：`<think>` 标签的增量过滤器。
 * 许多 OpenAI 兼容服务商（Qwen / DeepSeek-R1 网关等）把推理内容以
 * `<think>…</think>` 内联在 content 里，而不是 reasoning_content 字段。
 * 旧实现把这些标签原样灌进正文：聊天气泡里出现字面垃圾、且被持久化进历史。
 * 现在流式路径把 `<think>` 区间路由进 thinking 块（与 reasoning_content 同一呈现），
 * 未闭合标签在流式期间隐藏（与 UI 对未闭合 fence 的策略一致），流结束原样落定。
 * 纯函数状态机 —— 无运行时依赖，可被单元脚本直接断言。
 */

const OPEN_TAG = '<think>'
const CLOSE_TAG = '</think>'

type FeedResult = {
  /** 应作为正文输出的文本 */
  visible: string
  /** 应作为思考输出的文本 */
  thinking: string
}

/**
 * 最长后缀匹配：chunk 尾部有多少字符恰好是 tag 的前缀（最多 tag.length-1）。
 * 命中的后缀扣住不发，等下一个分片再判断 —— 跨 chunk 切开的标签（`<th` + `ink>`）
 * 才能正确识别。这修正了初版「固定扣住 min(len, tag-1) 字符」的错误逻辑：
 * 那版把整个待发串当后缀去比对（'hi <th' 显然不是 '<think>' 的前缀 → 全量误发）。
 */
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
  /** normal = 正文模式；think = 推理模式（在 <think> 区间内） */
  private mode: 'normal' | 'think' = 'normal'
  /** 尾部可能是不完整标签（如 `<thi`）—— 扣住不发，等下一分片再判断 */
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
      // think 模式：找闭标签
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

  /** 流结束：扣住的尾巴按当前模式原样落定（未闭合的 think 区间并入思考） */
  end(): FeedResult {
    const rest = this.pending
    this.pending = ''
    if (this.mode === 'think') {
      return { visible: '', thinking: rest }
    }
    return { visible: rest, thinking: '' }
  }
}
