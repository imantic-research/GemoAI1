import { memo, useMemo } from 'react'
import type { Source } from '../../services/chat/view.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { useScrollToBottom } from '../messages/scrollContext.js'
import { MarkdownAstRenderer } from './MarkdownAstRenderer.js'
import { usePacedText } from './usePacedText.js'
import './markdown.css'
import './highlight.css'

/**
 * Markdown — v2.2: إعادة تحليل Markdown تُقاد الآن بآلية الكشف المُوقَّت
 * (usePacedText، منقول OpenCode paced-text-machine) بدل خانق الوقت القديم:
 * الدفعات الصغيرة تُعرض في نفس الإطار بلا تأخير مصطنع، والتراكم الكبير
 * (تكملة بعد أداة/استئناف بعد Refresh) يُكشف بشرائح مقيّدة 24ms عند حدود
 * الكلمات فلا تسقط كلفة التحليل والتصميم دفعة واحدة.
 */
export const Markdown = memo(function Markdown({
  content,
  loading,
  cacheKey,
  className,
  disableLink,
  sources,
}: {
  content: string
  loading: boolean
  cacheKey: string
  className?: string
  disableLink: boolean
  sources?: Source[]
}) {
  const scrollToBottom = useScrollToBottom()
  const paced = usePacedText(content, loading)
  const ast = useMemo(
    () => (paced.display ? toMdAst(paced.display, { sources, disableLink }) : null),
    [paced.display, sources, disableLink]
  )
  return ast ? (
    <MarkdownAstRenderer
      key={cacheKey}
      className={className}
      ast={ast}
      loading={loading || paced.catching}
      onUpdate={scrollToBottom}
    />
  ) : null
})
