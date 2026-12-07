import type { MouseEvent } from 'react'
import type { Source } from '../../services/chat/view.js'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card.js'
import { SourceCard } from './SourceCard.js'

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
