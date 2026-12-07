import { create } from 'zustand'
import type { EngineMode } from './chat/engineRouting.js'

/**
 * 工作区（v9.0 统一空间）：
 * - 侧边栏不再有 Chat/Agent 分段切换器 —— 一个输入框、一个会话空间；
 * - mode 仅作为历史数据保留：旧会话仍带自己的模式（agent 会话固定走智能体管线）；
 * - agentId 记录智能体轮次使用的队长人设（默认 Gemo）。
 *
 * v1.0.2 模式硬锁：engineOverride 只存在于本次页面内存（单条消息的一次性强制），
 * 绝不写 localStorage —— 旧版本持久化的残留值会在启动时清除。
 * 此前的持久化是「自动切 Agent」的泄漏源：入口（3D Work 等）写入 override 后，
 * 若那条消息因任何原因没有发出（会话忙 / 草稿为空 / 启动中），残留值会在
 * 之后任意一条消息上静默生效 —— 用户按钮明明是 Chat，回复却跑了智能体管线。
 * v1.0.3：override 机制整体退役 —— 一次性强制改为 sendMessage 的显式 engine 参数
 * （调用点传入，随请求对象走，没有跨消息的隐藏状态）。这里只保留向后兼容的
 * 导出（内存态恒为 auto，不再被读写）。
 */

export type WorkspaceMode = 'chat' | 'agent'

const AGENT_KEY = 'chat-demo:workspace-agent'
const ENGINE_KEY = 'chat-demo:engine-override'

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 存储不可用时只在内存中生效
  }
}

type WorkspaceState = {
  /** 历史工作区模式（仅用于旧会话兼容，不再驱动界面） */
  mode: WorkspaceMode
  /** 下一个智能体轮次使用的专家 */
  agentId: string
  /** v1.0.3：恒为 'auto'（占位兼容）—— 一次性引擎强制已改为显式参数传递 */
  engineOverride: EngineMode
}

export const useWorkspace = create<WorkspaceState>(() => ({
  // 历史值保留（旧会话过滤/回退用），界面不再使用
  mode: read('chat-demo:workspace-mode') === 'agent' ? 'agent' : 'chat',
  agentId: read(AGENT_KEY) ?? 'gemo',
  engineOverride: 'auto',
}))

// 启动即清除旧版本持久化的引擎覆盖残留（自动切 Agent 的历史泄漏源）
try {
  if (localStorage.getItem(ENGINE_KEY) !== null) {
    localStorage.removeItem(ENGINE_KEY)
  }
} catch {
  // 存储不可用：无需处理
}

export const setWorkspaceAgent = (agentId: string) => {
  write(AGENT_KEY, agentId)
  useWorkspace.setState({ agentId })
}



