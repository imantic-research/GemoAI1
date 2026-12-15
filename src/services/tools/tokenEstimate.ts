/**
 * Compatibility re-export. The single token estimator lives in the engine
 * (`src/engine/context/tokenEstimate.ts`) and is shared by the SPA and the
 * Worker. Do not add a second estimator.
 */
export {
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateToolSpecsTokens,
} from '../../engine/context/tokenEstimate.js'
