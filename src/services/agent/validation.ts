import type { AgentToolName } from './types.js'

/**
 * Tool Result Validation（v9.5.1 Agent Execution Intelligence）：
 * 工具返回「有响应」≠「成功」。在每个工具结果进入 agent trail 之前做真实校验 ——
 * 执行状态、预期产物、错误信息、资源存在性（write_file 的文件块）、结果完整性。
 * 校验失败会作为问题回传给模型（自我纠正），而不是被当成成功吞掉。
 */

export type ToolValidation = {
  ok: boolean
  /** 发现的问题（空 = 通过）；回传给模型做自我纠正 */
  issues: string[]
}

type ToolResultLike = {
  ok: boolean
  summary: string
  output: string
  reason?: string
  fileBlock?: { name: string; content: string; language: string } | null
  /** v9.7.0：image_* / gif_* 工具的内联图片结果 */
  imageBlocks?: { url: string; prompt?: string }[] | null
  authRequest?: unknown
}

const isEmptyOutput = (output: string) => output.trim().length === 0

export const validateToolResult = (
  tool: AgentToolName | string,
  input: Record<string, unknown>,
  result: ToolResultLike
): ToolValidation => {
  const issues: string[] = []

  // 0) 授权请求：不是执行结果，交给授权卡片流程，不算失败
  if (result.authRequest) {
    return { ok: true, issues }
  }
  // 1) 执行器自报失败
  if (!result.ok) {
    return { ok: false, issues: [result.reason ? `tool failed: ${result.reason}` : 'tool reported failure'] }
  }

  switch (tool) {
    case 'write_file': {
      const name = typeof input.path === 'string' ? input.path : typeof input.name === 'string' ? input.name : ''
      if (!result.fileBlock) {
        issues.push('write_file reported success but no file block was produced')
      } else if (!result.fileBlock.content.trim()) {
        issues.push(`file "${result.fileBlock.name}" was written with empty content`)
      } else if (name && result.fileBlock.name && !name.includes(result.fileBlock.name) && !result.fileBlock.name.includes(name.split('/').pop() ?? '')) {
        // 路径与落盘文件名完全对不上（防「写了个别的文件」）
        issues.push(`written file name "${result.fileBlock.name}" does not match requested path "${name}"`)
      }
      break
    }
    case 'web_download': {
      if (!result.fileBlock) {
        issues.push('web_download reported success but nothing was downloaded')
      }
      break
    }
    case 'web_search':
    case 'github_search':
    case 'gdrive_search':
    case 'gmail_search':
    case 'notion_search':
    case 'onedrive_search':
    case 'slack_search':
    case 'search_files': {
      if (isEmptyOutput(result.output) || /no results|not found|0 results|no matches/i.test(result.output)) {
        issues.push('search returned no usable results — try a different query or tool')
      }
      break
    }
    case 'read_link':
    case 'github_read_file':
    case 'gdrive_read_file':
    case 'gmail_read':
    case 'onedrive_read':
    case 'read_project_file':
    case 'file_metadata':
    case 'memory_search': {
      if (isEmptyOutput(result.output)) {
        issues.push('read returned empty content — the resource may be missing or unreadable')
      }
      break
    }
    case 'run_js':
    case 'python_run':
    case 'run_tests': {
      if (isEmptyOutput(result.output) && isEmptyOutput(result.summary)) {
        issues.push('execution produced no output (no stdout/stderr/result)')
      } else if (
        // v1.1.0：错误标记只在「行首 traceback 结构 / 行首 Error 名」时判失败 ——
        // 旧宽松子串匹配把「打印了一条 Uncaught ... 的演示输出」的正常运行也判失败。
        /^traceback \(most recent call last\)$/m.test(result.output) ||
        /^(?:\w*error|uncaught \w+):/im.test(result.output) ||
        /^exception in thread /m.test(result.output)
      ) {
        issues.push('execution output contains an unhandled error')
      }
      break
    }
    case 'image_generate':
    case 'image_edit':
    case 'image_upscale':
    case 'image_variation':
    case 'image_export':
    case 'gif_generate':
    case 'gif_assemble':
    case 'gif_edit':
    case 'gif_optimize':
    case 'gif_preview':
    case 'gif_export':
    case 'gif_extract_frames': {
      // v9.7.0：图像/GIF 工具必须产出真实内联图片（imageBlocks），否则不算成功
      if (isEmptyOutput(result.output) && isEmptyOutput(result.summary)) {
        issues.push('the tool returned nothing')
      } else if (!result.imageBlocks || result.imageBlocks.length === 0) {
        issues.push('the tool reported success but produced no inline image to show the user')
      }
      break
    }
    case 'edit_file':
    case 'apply_patch': {
      if (!result.fileBlock) {
        issues.push('the edit reported success but no updated file block was produced')
      }
      break
    }
    case 'list_project_files': {
      // 空项目列表是合法结果，但提示模型这是空工作区
      break
    }
    default:
      break
  }

  return { ok: issues.length === 0, issues }
}
