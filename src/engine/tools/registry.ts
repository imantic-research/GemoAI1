import { EngineError } from '../errors.js'
import type { ToolDefinition } from './types.js'
import { toToolSpec } from './types.js'
import type { ToolSpec } from '../provider/types.js'

/**
 * The single authoritative tool registry. Duplicate ids or names are a
 * programming error and fail at registration, not at execution time.
 */
export class ToolRegistry {
  private readonly byName = new Map<string, ToolDefinition>()
  private readonly byId = new Map<string, ToolDefinition>()

  register(tool: ToolDefinition): this {
    if (!tool.id || !tool.name) {
      throw new EngineError('internal', 'A tool needs a non-empty id and name.')
    }
    if (this.byId.has(tool.id)) {
      throw new EngineError('internal', `Duplicate tool id: ${tool.id}`)
    }
    if (this.byName.has(tool.name)) {
      throw new EngineError('internal', `Duplicate tool name: ${tool.name}`)
    }
    this.byId.set(tool.id, tool)
    this.byName.set(tool.name, tool)
    return this
  }

  get(name: string): ToolDefinition | undefined {
    return this.byName.get(name)
  }

  has(name: string): boolean {
    return this.byName.has(name)
  }

  list(): ToolDefinition[] {
    return [...this.byId.values()]
  }

  /** Provider-facing specs, in registration order. */
  specs(): ToolSpec[] {
    return this.list().map(toToolSpec)
  }
}
