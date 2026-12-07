import { create } from 'zustand'

type SubagentRun = {
  stepId: string
  role: string
  cancel: () => void
  startedAt: number
}

type SubagentControlState = {
  runs: Record<string, SubagentRun>
}

export const useSubagentControl = create<SubagentControlState>(() => ({ runs: {} }))

export const registerSubagentRun = (run: SubagentRun) =>
  useSubagentControl.setState((state) => ({ runs: { ...state.runs, [run.stepId]: run } }))

export const releaseSubagentRun = (stepId: string) =>
  useSubagentControl.setState((state) => {
    if (!(stepId in state.runs)) {
      return {}
    }
    const runs = { ...state.runs }
    delete runs[stepId]
    return { runs }
  })

export const cancelSubagentRun = (stepId: string): boolean => {
  const run = useSubagentControl.getState().runs[stepId]
  if (!run) {
    return false
  }
  run.cancel()
  return true
}
