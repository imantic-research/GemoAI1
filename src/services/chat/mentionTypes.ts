/** v9.6.4 Composer 工具标识（服务层共享类型 —— 避免 services 反向依赖组件）。
 *  v1.6.0（用户规格）：3D Work 页面并入 Composer —— 工具四件套：
 *  Image / GIF / Deep Research / 3D。
 *  v1.41.0（用户命令）：'plugins' 从类型与工具面板整体移除 ——
 *  Apps & Plugins 系统从设计退役，残留的 @plugins 令牌由 store 忽略。
 *  v1.58.0（用户命令 «ضيف في تبع @ لي تفعل تبع plan ليش اختفت»）：'plan' 回归
 *  @ 面板 —— 计划模式（session.plan → agentPipeline + 计划审批卡）的用户入口。 */
export type ComposerToolId = 'image' | 'gif' | 'deepresearch' | '3d' | 'plan'
