import { create } from 'zustand'
import { streamOpenAIMessage } from '../../services/api/openai.js'
import { getActiveModelId, getProviderContext } from '../../services/providers/store.js'

/**
 * Canvas 2.0（Artifacts 升级为可编辑画布，Claude Canvas 风格）：
 * - 版本链 v1 / v2 / v3…：手动保存或 AI 修订都会追加新版本，可随时切回；
 * - 直接编辑：Edit 标签页内修改内容（标记未保存），保存即成新版本；
 * - AI 修订：输入指令 → 当前版本 + 指令发给模型 → 流式回写为新版本；
 * - 预览：HTML / SVG 沙盒实时渲染（保留 Fit / Desktop / Tablet / Mobile 视口）。
 */

// v1.47.0（用户命令 «اي ملف يعمله داما لازم يضهر في preview»）：code 加入统一画布 ——
// 模型交付的带文件名文本文件（.json/.csv/.ts/.py/.yaml…）全部自动进入 Preview：
// Preview 标签 = 高亮代码视图，Edit / Code / 下载 / AI 修订与其它 kind 同一路径。

export type ArtifactKind = 'html' | 'svg' | 'markdown' | 'code'

/** v1.46.0：markdown 加入统一画布 —— ```md 代码块也能进预览（应用内 Markdown
 *  渲染器，同一画布同一路径，不另开新系统） */

export type ArtifactVersion = {
  id: string
  label: string
  code: string
  createdAt: number
}

export type Artifact = {
  /** 打开面板的入口，用于判断再次点击是否收起 */
  entry: string
  kind: ArtifactKind
  language: string
  versions: ArtifactVersion[]
  /** 当前激活版本下标 */
  activeVersion: number
  /** 手动编辑未保存的草稿；null 表示与激活版本一致 */
  draft: string | null
}

type ArtifactsPanelState = {
  artifact: Artifact | null
  /** AI 修订进行中 */
  aiBusy: boolean
  /** v1.6.0：实时画布仍在流式写入 —— 面板只出 skeleton，绝不渲染半截文档 */
  liveStreaming: boolean
}

export const useArtifactsPanel = create<ArtifactsPanelState>(() => ({
  artifact: null,
  aiBusy: false,
  liveStreaming: false,
}))

const createVersionId = () => `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`

/** 打开画布（同一入口再次点击收起）；旧入口换新内容时重置版本链 */
export const openArtifact = (
  entry: string,
  artifact: { kind: ArtifactKind; language: string; code: string }
) =>
  useArtifactsPanel.setState((state) => {
    if (state.artifact?.entry === entry) {
      return { artifact: null }
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: 'v1',
      code: artifact.code,
      createdAt: Date.now(),
    }
    return {
      artifact: { ...artifact, entry, versions: [version], activeVersion: 0, draft: null },
      aiBusy: false,
    }
  })

export const closeArtifacts = () => {
  // v1.6.0：AI 修订流可取消 —— 关闭面板即中止（旧实现流式继续写已关面板的 store）
  abortEditStream()
  useArtifactsPanel.setState({ artifact: null, aiBusy: false, liveStreaming: false })
}

// ---------- Live Canvas（v9.4：模型写代码时自动打开画布，边写边看） ----------

/**
 * 实时画布（ChatGPT Canvas 参照）：模型在流式输出中产出可预览代码块时，
 * 自动打开画布并把流式增量写入当前版本 —— 用户看着代码在画布里生长。
 * - 只有 html / svg（可预览语言）才自动打开，普通代码不打扰；
 * - 用户手动关闭后，本轮流式不再重新打开（尊重用户操作）；
 * - entry 稳定（会话+消息+序号），同一消息的后续增量只更新内容。
 */
const liveDismissed = new Set<string>()

export const openLiveArtifact = (
  entry: string,
  artifact: { kind: ArtifactKind; language: string; code: string }
) => {
  // v1.40.0：每个增量都重置收敛计时（增量防抖）—— 组件卸载 / 用户中止 /
  // 工具打断后增量停止，计时器自然到期，liveStreaming 必然回落 false，
  // 预览面板从骨架切到当前内容的完整渲染，绝不永久卡在骨架屏。
  settleLiveArtifact(entry)
  if (liveDismissed.has(entry)) {
    // 用户关闭过这个实时画布：继续静默更新（若还开着）但不重新弹出
    const state = useArtifactsPanel.getState()
    if (state.artifact?.entry === entry) {
      editArtifactCode(artifact.code)
    }
    return
  }
  const state = useArtifactsPanel.getState()
  if (state.artifact?.entry === entry) {
    editArtifactCode(artifact.code)
    // 仍在流式写入：面板按防抖节奏渲染增长内容（settleLiveArtifact 收尾时提交最终文档）
    useArtifactsPanel.setState({ liveStreaming: true })
    return
  }
  useArtifactsPanel.setState((current) => {
    if (current.artifact && current.artifact.entry !== entry && current.artifact.entry.startsWith('live-')) {
      // 另一个实时画布开着：让位给新的（新一轮生成）
    } else if (current.artifact && !current.artifact.entry.startsWith('live-')) {
      // 用户打开的是手动画布：不打扰，静默更新不适用，直接返回
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: 'v1',
      code: artifact.code,
      createdAt: Date.now(),
    }
    return {
      artifact: { ...artifact, entry, versions: [version], activeVersion: 0, draft: null },
      aiBusy: false,
      liveStreaming: true,
    }
  })
}

/** 关闭实时画布时记录（本轮流式不再自动弹出） */
export const dismissLiveArtifact = (entry: string) => {
  if (entry.startsWith('live-')) {
    liveDismissed.add(entry)
  }
}

/**
 * v1.40.0（预览实时根修 · settle 语义改为「增量防抖」）：
 * 实时画布的收敛不再依赖渲染层组件的生命周期回调。旧实现里只有 CodeBlock 在
 * loading → false 时调用 settleLiveArtifact —— 但流式中途组件可能被卸载
 * （agent 模式正文折叠进执行时间线 / 用户中止 / 工具打断），settle 永远不来，
 * liveStreaming 卡在 true，预览面板永远停在骨架屏 —— 这正是用户报告的
 * 「模型写代码时预览不显示（有时完全不显示）」的直接根源。
 * 现在：openLiveArtifact 的每一次增量都重置同一防抖计时 —— 增量停止
 * LIVE_PREVIEW_SETTLE_MS 后必然收敛（流结束 / 中止 / 卸载 / 平滑缓冲追平，
 * 全部路径覆盖）；渲染层的显式 settle 调用保持兼容（重置同一计时器）。
 */
export const LIVE_PREVIEW_SETTLE_MS = 450

/**
 * 实时画布收尾：增量停止 450ms 后从「流式写入」切到「完整渲染」。
 * 每个 delta 都会重置计时（openLiveArtifact 内部调用）—— 真正的流结束后
 * 面板立即收敛，中途的静默间隙不会反复横跳。
 */
export const settleLiveArtifact = (entry: string) => {
  const existing = liveSettleTimers.get(entry)
  if (existing) {
    clearTimeout(existing)
  }
  liveSettleTimers.set(
    entry,
    setTimeout(() => {
      liveSettleTimers.delete(entry)
      useArtifactsPanel.setState((state) =>
        state.artifact?.entry === entry ? { liveStreaming: false } : {}
      )
    }, LIVE_PREVIEW_SETTLE_MS)
  )
}

const liveSettleTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** 切换版本（放弃未保存草稿） */
export const setActiveVersion = (index: number) =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact || index < 0 || index >= state.artifact.versions.length) {
      return {}
    }
    return { artifact: { ...state.artifact, activeVersion: index, draft: null } }
  })

/** 编辑中：写入草稿 */
export const editArtifactCode = (code: string) =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact) {
      return {}
    }
    return { artifact: { ...state.artifact, draft: code } }
  })

/** 保存当前草稿为新版本 */
export const saveArtifactVersion = () =>
  useArtifactsPanel.setState((state) => {
    const artifact = state.artifact
    if (!artifact || artifact.draft === null || artifact.draft === artifact.versions[artifact.activeVersion]?.code) {
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: `v${artifact.versions.length + 1}`,
      code: artifact.draft,
      createdAt: Date.now(),
    }
    const versions = [...artifact.versions, version]
    return { artifact: { ...artifact, versions, activeVersion: versions.length - 1, draft: null } }
  })

/** 丢弃未保存的修改 */
export const discardArtifactDraft = () =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact) {
      return {}
    }
    return { artifact: { ...state.artifact, draft: null } }
  })

/**
 * v1.22.0（用户投诉 #2/#6 根修 · 画布实时同步）：智能体真实落盘写入后，
 * 把磁盘上的最新内容推给「同一文件」的打开画布 —— 追加为新版本并切过去。
 * 旧行为：画布持有打开时刻的快照，之后的每一次 apply_patch / edit_file /
 * write_file 都不进入画布 —— 用户看到的是「改了但预览/代码没变」的假象，
 * 这正是 diff 失效感知的直接来源之一。
 * 匹配规则：FilesPanel 工作区画布的稳定入口 `tracker-${sessionId}-${name}`
 * （FilesPanel 侧入口键已同步去掉每次写入都变的 file.at —— 同一文件 =
 * 同一画布实例，版本链才有连续性）。
 * 安全语义：
 * - 画布未打开 / 入口不匹配 → 无操作；
 * - 有未保存草稿 → 不覆盖（用户手上的编辑不被打断）；
 * - 内容与当前一致 → 不制造空版本；
 * - 追加版本并自动切换 —— iframe 以 activeVersion 为 key，自动重渲染。
 */
export const syncArtifactFileVersion = (sessionId: string, name: string, content: string): void => {
  useArtifactsPanel.setState((state) => {
    const artifact = state.artifact
    if (!artifact || artifact.draft !== null) {
      return {}
    }
    if (artifact.entry !== `tracker-${sessionId}/${name}`) {
      return {}
    }
    if (currentArtifactCode(artifact) === content) {
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: `v${artifact.versions.length + 1}`,
      code: content,
      createdAt: Date.now(),
    }
    return {
      artifact: {
        ...artifact,
        versions: [...artifact.versions, version],
        activeVersion: artifact.versions.length,
        draft: null,
      },
      liveStreaming: false,
    }
  })
}

/** 当前画布内容（草稿优先） */
export const currentArtifactCode = (artifact: Artifact): string =>
  artifact.draft ?? artifact.versions[artifact.activeVersion]?.code ?? ''

/** 模型仍可能用 ```lang 包裹：剥掉围栏只留文件本体 */
const stripFences = (text: string): string => {
  const match = text.match(/^\s*```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/)
  return match ? match[1] : text
}

/**
 * AI 修订：当前内容 + 指令 → 模型返回完整更新文件 → 落为新版本。
 * 流式回写草稿，用户能实时看到改动生长。
 * v1.6.0 修复竞态：流式期间用户切到别的 artifact / 关闭面板时，增量与最终
 * 版本绝不写进别的 artifact（entry 逐 delta 复核）；控制器保存在模块引用里，
 * closeArtifacts 可真正中止流（旧实现 new AbortController().signal 即弃，无法取消）。
 */
let editStreamAbort: AbortController | null = null
export const abortEditStream = () => {
  editStreamAbort?.abort()
  editStreamAbort = null
}

export const requestArtifactEdit = async (instruction: string): Promise<boolean> => {
  const state = useArtifactsPanel.getState()
  const artifact = state.artifact
  if (!artifact || state.aiBusy || !instruction.trim()) {
    return false
  }
  const model = getActiveModelId()
  const original = currentArtifactCode(artifact)
  const entry = artifact.entry
  useArtifactsPanel.setState({ aiBusy: true })
  // v1.49.0（P2 — 修订流白闪根修）：AI 修订的流式回写走与实时画布相同的
  // 「固定节奏通道」（liveStreaming + 逐 delta 重置 450ms 防抖）—— 旧实现
  // 每 delta 直接写 draft → srcDoc 逐 delta 变化 → iframe 每 delta 整页重载
  // （白闪 + 滚动复位 + 脚本反复重启，完全没有节流）。
  useArtifactsPanel.setState({ liveStreaming: true })
  settleLiveArtifact(entry)
  const context = getProviderContext()
  const controller = new AbortController()
  editStreamAbort = controller
  try {
    const events = streamOpenAIMessage(
      context,
      {
        model,
        messages: [
          {
            role: 'system',
            content:
              'You edit files inside a canvas. Apply the user instruction to the file and return the COMPLETE updated file only — no explanations, no markdown fences.',
          },
          {
            role: 'user',
            content: `File (${artifact.kind || artifact.language}):\n\n${original}\n\nInstruction: ${instruction.trim()}`,
          },
        ],
        temperature: 0.3,
      },
      controller.signal
    )
    let acc = ''
    for await (const event of events) {
      // 逐 delta 复核：面板上的 artifact 已被换走即停写（防串画布）
      if (useArtifactsPanel.getState().artifact?.entry !== entry) {
        return false
      }
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        acc += event.delta.text
        editArtifactCode(acc)
        // 每个 delta 重置收敛计时（增量停止 450ms 后面板回到完整渲染）
        settleLiveArtifact(entry)
      }
    }
    if (useArtifactsPanel.getState().artifact?.entry !== entry) {
      return false
    }
    const cleaned = acc.trim().length > 0 ? stripFences(acc) : original
    // AI 修订直接落为新版本（仍属同一 artifact 才落）
    useArtifactsPanel.setState((s) => {
      const current = s.artifact
      if (!current || current.entry !== entry) {
        return {}
      }
      const version: ArtifactVersion = {
        id: createVersionId(),
        label: `v${current.versions.length + 1}`,
        code: cleaned,
        createdAt: Date.now(),
      }
      const versions = [...current.versions, version]
      return { artifact: { ...current, versions, activeVersion: versions.length - 1, draft: null } }
    })
    return true
  } catch {
    // 失败：回到原内容（仅当仍是同一 artifact）；防抖兜底 —— liveStreaming 必然回落
    if (useArtifactsPanel.getState().artifact?.entry === entry) {
      editArtifactCode(original)
    }
    settleLiveArtifact(entry)
    return false
  } finally {
    if (editStreamAbort === controller) {
      editStreamAbort = null
    }
    useArtifactsPanel.setState({ aiBusy: false })
    // v1.49.0：成功路径的最终收敛也挂一次兜底防抖（版本已提交，450ms 后
    // liveStreaming 回落 → displayDoc 切到最终 srcDoc，同一内容零闪烁）。
    settleLiveArtifact(entry)
  }
}
