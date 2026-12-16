/**
 * Tool approval gate — side-effecting tools ask the user before they run.
 *
 * Read-only tools (search, open, memory, skills, download) run directly.
 * External writes (any tool whose risk class is external-write /
 * external-sensitive, and an http_request POST) wait for an explicit
 * "Allow once". A denial is returned to the model as a normal tool failure.
 */

import { create } from 'zustand'
import type { GemoToolDefinition } from './core/types.js'

export type ToolRiskClass = 'external-write' | 'external-sensitive'

export type ToolApprovalRequest = {
  id: string
  sessionId: string
  tool: string
  action: string
  risk: ToolRiskClass
}

type ApprovalState = {
  pending: ToolApprovalRequest | null
  decide: ((approved: boolean) => void) | null
}

export const useToolApproval = create<ApprovalState>(() => ({ pending: null, decide: null }))

let sequence = 0

/** True when the tool can require the approval dialog for some input. */
export const mayRequestApproval = (tool: Pick<GemoToolDefinition, 'name' | 'risk'>): boolean =>
  tool.risk === 'external-write' || tool.risk === 'external-sensitive' || tool.name === 'http_request'

/** The human-readable action string when approval is required, else null. */
export const approvalActionFor = (
  tool: Pick<GemoToolDefinition, 'name' | 'risk'>,
  input: Record<string, unknown>
): { action: string; risk: ToolRiskClass } | null => {
  if (tool.risk === 'external-write' || tool.risk === 'external-sensitive') {
    const target = typeof input.url === 'string' ? input.url : typeof input.path === 'string' ? input.path : ''
    return { action: target.slice(0, 140) || tool.name, risk: tool.risk }
  }
  if (tool.name === 'http_request' && String(input.method ?? 'GET').toUpperCase() === 'POST') {
    const url = typeof input.url === 'string' ? input.url.slice(0, 120) : ''
    const withBody = typeof input.body === 'string' && input.body.trim().length > 0
    return { action: `POST ${url}${withBody ? ' (with request body)' : ''}`, risk: 'external-write' }
  }
  return null
}

export const requestToolApproval = (
  request: Omit<ToolApprovalRequest, 'id'>,
  signal?: AbortSignal
): Promise<boolean> =>
  new Promise<boolean>((resolve) => {
    if (signal?.aborted) {
      resolve(false)
      return
    }
    const id = `approval_${(sequence += 1)}_${Date.now().toString(36)}`
    let settled = false
    const finish = (approved: boolean) => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (useToolApproval.getState().pending?.id === id) {
        useToolApproval.setState({ pending: null, decide: null })
      }
      resolve(approved)
    }
    const onAbort = () => finish(false)
    signal?.addEventListener('abort', onAbort, { once: true })
    useToolApproval.setState({
      pending: { ...request, id },
      decide: (approved: boolean) => finish(approved),
    })
  })
