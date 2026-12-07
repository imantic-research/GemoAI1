import type { MouseEvent } from 'react'
import type { Source } from '../../services/chat/view.js'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card.js'
import { SourceCard } from './SourceCard.js'

/**
 * 正文里 [citation:N] 的数字角标（v1.2.0 重建在 shadcn/ui HoverCard 上）：
 * 悬停预览来源（官方圆角浮层动效），点击新标签打开。
 * 角标使用带 link 角色的 span，可嵌入链接文字。样式由 .ds-markdown-cite 提供。
 */
export const CitationLink = ({ source }: { source: Source }) => {
  const open = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    window.open(source.url, '_blank', 'noopener,noreferrer')
  }
  return (
    <HoverCard>
      <HoverCardTrigger
        render={<span className="ds-markdown-cite" role="link" onClick={open} />}
        delay={120}
        closeDelay={100}
      >
        {source.index}
      </HoverCardTrigger>
      <HoverCardContent>
        <SourceCard source={source} />
      </HoverCardContent>
    </HoverCard>
  )
}
