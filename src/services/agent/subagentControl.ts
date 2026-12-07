import { create } from 'zustand'

/**
 * Subagent Run Control（v9.7.2）：
 * 正在运行的子智能体注册表 —— Timeline 里的委派步骤卡由此获得
 * 「取消」按钮与实时状态。runSubagent 开始时 register，落定时 release；
 * UI 只读订阅，绝不影响执行路径。
 */

type SubagentRun = {
  /** 委派步骤卡 id（agent_step block id） */
  stepId: string
  /** 角色名（展示） */
  role: string
  /** 取消该子智能体（不动整个会话） */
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
