import type { Source } from '../../services/chat/view.js'
import { Source as SourceRoot, SourceContent, SourceTrigger } from './Source.js'

/**
 * اقتباس المصدر داخل نص الرد — prompt-kit Source (latest) من الجذور:
 * قرص مضغوط (فافيكون + رقم المصدر) وبطاقة تعويم w-80 عند الوقوف عليه.
 * https://www.prompt-kit.com/docs/source
 */
export const CitationLink = ({ source }: { source: Source }) => (
  <SourceRoot source={source}>
    <SourceTrigger label={source.index} showFavicon />
    <SourceContent title={source.title} description={source.snippet} />
  </SourceRoot>
)
