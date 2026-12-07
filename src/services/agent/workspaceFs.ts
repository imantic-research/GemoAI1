/**
 * Real Workspace FS（v9.6 真实工作区文件系统）—— v1.1.0 收敛为限额单一真源：
 *
 * 历史沿革：v9.6 引入 OPFS 扁平层（所有路径拍平成单个文件名）；v9.7.0 的
 * workspaceFsTools.ts 升级为嵌套真实路径层（目录 / 编辑 / 移动 / 检索 /
 * 遍历），写路径自 v1.0.x 起全部走嵌套层并主动清理旧扁平残留。v1.1.0 修复把
 * 全部读取方（tools.ts / toolExecutors.ts / semanticIndex.ts / projectRules.ts /
 * FilesPanel / ProjectFiles）统一迁移到嵌套层之后，本模块的扁平读写 API
 * （writeWorkspaceFile / readWorkspaceFile / listWorkspaceFiles / deleteWorkspaceFile /
 * clearWorkspace / isWorkspaceAvailable / workspaceUsage）成为零调用方的旧实现，
 * 按单一权威实现原则移除 —— 工作区文件系统唯一权威入口是 workspaceFsTools.ts
 * （读取自带旧扁平名回落，既有会话数据不丢）。
 *
 * 本文件保留的唯一职责：工作区限额常量（WORKSPACE_LIMITS，workspaceFsTools.ts
 * 消费 —— 单文件上限与预算口径的单一真源）。
 *
 * v1.14.0（用户命令：真实项目ZIP要整体进工作区）：旧限额 2MB/文件、20MB/总量
 * 是按「模型手写的源码文件」定的 —— 用户直接拖进来一个真实项目压缩包
 * （如 16MB 的 gemo 源码 ZIP，几百个文件）时连 package.json 都装不下。
 * 新口径按「真实项目工作区」定：单文件 8MB（源码/资源都够），总预算 256MB
 * （OPFS 配额通常是 GB 级，这里留足余量且仍是明确声明的真限额，不是假装无界）。
 */

const MAX_FILE_BYTES = 8_000_000
const MAX_TOTAL_BYTES = 256_000_000

export const WORKSPACE_LIMITS = { maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES } as const
