/**
 * Compatibility re-export. The single token estimator lives in the engine
 * (`src/engine/context/tokenEstimate.ts`) and is shared by the SPA and the
 * Worker. Do not add a second estimator.
 */
export {
  estimateTextTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateContentTokens,
  estimateToolSpecsTokens,
  estimateImageTokens,
  asTokenEstimate,
  DEFAULT_IMAGE_TOKENS,
  type TokenEstimate,
} from '../../engine/context/tokenEstimate.js'
