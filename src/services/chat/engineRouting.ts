export type EngineChoice = 'chat'

/**
 * Chat-only Gemo: every turn runs the chat engine.
 * Kept as a module so the stream pipeline keeps a single source of truth for
 * the engine decision, and legacy sessions stored with mode 'agent'/'auto'
 * resolve to the chat pipeline.
 */
export type EngineMode = 'auto' | 'chat' | 'agent'

export const resolveEngineForTurn = (
  _sessionMode: 'chat' | 'agent' | 'auto' | undefined,
  _override: EngineMode,
  _text: string
): EngineChoice => 'chat'
