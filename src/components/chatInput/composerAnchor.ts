/**
 * v1.57.0 — Composer 锚点注册表（命令面板贴齐发送框的真源）：
 *
 * 用户规格（«تفتح على صندوق نفس مقاس صندوق ارسال»）：Ctrl/⌘+K 命令面板打开时
 * 必须像 @ 工具面板一样 —— 贴在发送框正上方、与发送框同宽同缘，而不是屏幕
 * 居中的孤立浮层。发送框（Composer）只在聊天视图里存在，而命令面板挂在
 * App 根部 —— 通过这个注册表解耦：ChatInput 挂载时登记真实 DOM，卸载时注销；
 * 命令面板打开时读取其当前矩形。没有 Composer 的界面（欢迎页之外的设置层等）
 * 自动回退到旧的居中样式 —— 行为无破坏。
 */

let composerElement: HTMLElement | null = null

/** ChatInput 挂载时登记 Composer 元素；卸载时传 null 注销 */
export const registerComposer = (element: HTMLElement | null): void => {
  composerElement = element
}

/** 当前 Composer 的视口矩形（未挂载 / 已注销 → null） */
export const getComposerRect = (): DOMRect | null => {
  if (!composerElement || !composerElement.isConnected) {
    return null
  }
  return composerElement.getBoundingClientRect()
}
