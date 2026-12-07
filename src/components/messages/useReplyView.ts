import { useMemo, useState } from 'react'
import type { AssistantMessage } from '../../services/chat/types.js'
import { buildReplyView, type Source } from '../../services/chat/view.js'

const sameSource = (a: Source, b: Source) =>
  a.url === b.url &&
  a.title === b.title &&
  a.siteName === b.siteName &&
  a.publishedAt === b.publishedAt &&
  a.snippet === b.snippet &&
  a.siteIcon === b.siteIcon &&
  a.index === b.index

export const useReplyView = (message: AssistantMessage, streaming: boolean) => {
  const view = useMemo(() => buildReplyView(message, streaming), [message, streaming])
  const [sources, setSources] = useState(view.sources)

  if (
    sources !== view.sources &&
    (sources.length !== view.sources.length ||
      !sources.every((source, index) => sameSource(source, view.sources[index])))
  ) {
    setSources(view.sources)
  }

  return useMemo(() => ({ ...view, sources }), [view, sources])
}
