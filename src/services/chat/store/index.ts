/**
 * Gemo chat store —— v1.2.3 结构重组（用户指令：store 拆分为 6 个文件）。
 * 原 store.ts（4,031 行单文件）按职责拆分，代码逐行原样迁移（零逻辑改动）：
 * - core.ts     状态底座：Zustand store / 会话缓存 / 持久化 / 回复工具
 * - sessions.ts 会话生命周期：初始化 / 载入 / 重命名 / 删除 / 引擎与计划开关
 * - send.ts     用户动作入口：发送 / 计划执行 / 恢复任务 / 重发 / 编辑 / 续写
 * - engine.ts   请求组装：系统提示词 / 上下文预算 / 附件补传 / 通知 / 工具加固
 * - stream.ts   流式引擎：streamReply 主循环（研究 / 计划 / 图像 / 工具循环 / 恢复）
 * 本文件只做聚合导出 —— 消费方统一入口：`chat/store/index.js`。
 */
export {
  applyCodeBlockEdit,
  bindChatPersistence,
  initChat,
  patchReplyBlock,
  retrySaveSessions,
  toolCallHash,
  useChatStore,
  waitForReply,
} from './core.js'
export {
  newChat,
  removeSession,
  removeSessions,
  renameSession,
  replaceHistory,
  selectMessageVersion,
  selectSession,
  setMessageFeedback,
  setSessionEngineMode,
  setSessionPlanMode,
  stopReply,
} from './sessions.js'
export {
  continueReply,
  editMessage,
  hasResumableTask,
  regenerateReply,
  resumeAgentTask,
  retryUpload,
  sendMessage,
  sendPlainMessage,
  sendPlainMessageToNewSession,
} from './send.js'
export { isAutoResumeCandidate, maybeAutoResume } from './autoResume.js'
export { regenerateImage, useImageRegen } from './imageRegen.js'
