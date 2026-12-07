import { create } from 'zustand'
import { repairModelJson } from '../agent/jsonRepair.js'

/**
 * Interactive Response Engine（v1.0.8）
 *
 * Gemo 不只「说」，还让用户用原生 UI 做决策：模型在需要用户选择时输出一个
 * ```gemo-interactive 围栏 JSON，聊天流按本模块校验后交给
 * InteractiveCards 组件渲染成可点选卡片（选择 / 对比 / 特性勾选 / 方向 /
 * 技术路线 / 文件格式 / 模型推荐 / 权限确认 / 计划批准 / 视觉预览）。
 *
 * 设计约束（用户拍板）：
 * - 不把每个回答变成问卷：请求明确就直接执行；只在真有分叉时出卡；
 * - Inline Interactive UI：卡片长在对话里，不是弹窗；
 * - Persistent Selection：会话内导航不丢选择（按消息 id 持久）；
 * - One-Tap Send / Edit Before Send：选择 + 备注一次性发出，发送前可改；
 * - Natural Language Override：自由文本备注可随选择一起发；
 * - Smart Card Dismissal：已作答 / 已被后续消息超越 → 折叠为一行摘要。
 *
 * 传输格式（任何聊天模型都能产生，零 schema 依赖）：
 * ```gemo-interactive
 * {"kind":"choice","question":"…","options":[{"id":"a","title":"…"}]}
 * ```
 */

/** 卡片种类（渲染统一，语义供标题徽标与辅助文案使用） */
export type InteractiveKind =
  | 'choice' // Choice Cards：一般选择
  | 'comparison' // Comparison Cards：方案对比
  | 'feature' // Feature Selection：特性勾选（multi 默认 true）
  | 'design' // Design Direction Cards：设计方向
  | 'technical' // Technical Approach Cards：技术路线
  | 'format' // File Format Selector：文件格式
  | 'model' // Model Recommendation Cards：模型推荐
  | 'permission' // Permission Approval Cards：权限确认
  | 'plan' // Plan Approval：计划批准
  | 'preview' // Visual Preview Choices：视觉预览选择
  | 'clarify' // v1.48.0 Clarification Form：问卷卡（无选项，questions 数组）——
    // 需要用户提供多项上下文时的唯一合法出口，彻底替代纯文本提问列表

export const INTERACTIVE_FENCE = 'gemo-interactive'

export type InteractiveOption = {
  id: string
  title: string
  /** 一句话说明该项（Contextual Explanation：解释选项差异） */
  description?: string
  /** 造型标（字母 / 表情 / 短词），缺省按序号生成 */
  icon?: string
  /** 模型推荐的选项（Recommended Choice：至多一个） */
  recommended?: boolean
}

export type InteractiveSpec = {
  kind: InteractiveKind
  /** 问题本身（跟随用户语言） */
  question: string
  /** 可选的补充说明 */
  description?: string
  options: InteractiveOption[]
  /** v1.48.0 问卷模式（Clarification Form）：2–6 个开放式问题，每题一个输入框、
   *  一次发送 —— 模型需要多项上下文（如做 deck 前问主题/页数/受众/风格）时，
   *  用它替代纯文本提问列表。有 questions 时 options 必须为空。 */
  questions?: string[]
  /** 允许多选（Feature Selection / 文件格式等）；默认单选 */
  multi?: boolean
  /** 允许自由文本备注（默认 true —— Natural Language Override） */
  allowCustom?: boolean
  /** 展示「交给 Gemo 决定」（Skip Clarification；敏感操作卡片恒为 false） */
  skippable?: boolean
  /** 发送按钮文案的提示动词（如 Execute / Approve / Send）；缺省用通用文案 */
  actionLabel?: string
}

/** 问卷卡判定（渲染层据此切换渲染模式） */
export const isQuestionnaireSpec = (spec: InteractiveSpec): boolean =>
  Array.isArray(spec.questions) && spec.questions.length > 0

const KINDS: readonly InteractiveKind[] = [
  'choice', 'comparison', 'feature', 'design', 'technical', 'format', 'model', 'permission', 'plan', 'preview', 'clarify',
]

const MAX_OPTIONS = 6
const MAX_TEXT = 240
/** v1.48.0 问卷卡上限：最多 6 个开放式问题 */
const MAX_QUESTIONS = 6

const asText = (value: unknown, max = MAX_TEXT): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const parseOption = (value: unknown, index: number): InteractiveOption | null => {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const title = asText(record.title, 120)
  if (!title) {
    return null
  }
  const rawId = asText(record.id, 40)
  const option: InteractiveOption = {
    id: rawId || title.toLowerCase().replace(/\s+/g, '-').slice(0, 40) || `option-${index + 1}`,
    title,
    ...(asText(record.description, 200) ? { description: asText(record.description, 200) } : {}),
    ...(asText(record.icon, 4) ? { icon: asText(record.icon, 4) } : {}),
    ...(record.recommended === true ? { recommended: true } : {}),
  }
  return option
}

/**
 * 严格校验并归一化一个交互块：
 * - kind 必须已知；question 非空；options 2–6 个且去重 id；
 * - recommended 至多保留第一个；permission / plan 恒为单选、不可跳过；
 * - feature 默认 multi；其余默认单选。
 * 任何结构问题 → null（渲染层回退为普通代码块，绝不渲染坏卡）。
 */
/**
 * v1.58.0（لقطة الإنتاج «مايخرجش Question UI بل مخرجات JSON» — جذر التسامح）:
 * النموذج يُخرج JSON البطاقة معطوبًا أحيانًا (فواصل زائدة / اقتباسات غير مرقأة
 * داخل النصوص العربية) — parse الفوري كان يفشل → الرد يرتد كود-بلوك خامًا.
 * الآن: JSON.parse → repairModelJson (نفس تسامح المحلّل النصي) قبل الحكم.
 * أيضًا أنواع شائعة مقبولة: kind غير معروف يُطبَّع (question/clarify→clarify،
 * options→choice، multi-select→feature) حتى لا تموت بطاقة سليمة البنية.
 */
export const parseInteractiveSpec = (raw: string): InteractiveSpec | null => {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    // v1.58.0: JSON بنمط النموذج (اقتباسات داخلية غير مرقأة / فواصل زائدة) — إصلاح متسامح
    const repaired = repairModelJson(raw)
    if (repaired === undefined) {
      return null
    }
    value = repaired
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  // v1.58.0: kind غير معروف يُطبَّع بدل موت البطاقة — questions[]→clarify،
  // multi→feature، options→choice (البنية السليمة تعرض دائمًا كأقرب بطاقة معروفة).
  let kind = KINDS.find((item) => item === record.kind)
  if (!kind) {
    const hasQuestions = Array.isArray(record.questions) && record.questions.length > 0
    if (hasQuestions) {
      kind = 'clarify'
    } else if (record.multi === true) {
      kind = 'feature'
    } else if (Array.isArray(record.options)) {
      kind = 'choice'
    } else {
      return null
    }
  }
  const question = asText(record.question, 200)
  if (!question) {
    return null
  }
  // v1.48.0 问卷模式：questions 数组（2–6 个非空问题）存在且合法 → 选项模式关闭。
  // 问卷卡只需要问题列表 —— 不再要求 options >= 2（旧校验会把问卷卡整张判死）。
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 200))
        .filter((item) => item.length > 0)
        .slice(0, MAX_QUESTIONS)
    : []
  const questionnaire = questions.length >= 2
  if (!questionnaire && !Array.isArray(record.options)) {
    return null
  }
  const seen = new Set<string>()
  const options: InteractiveOption[] = []
  let recommendedSeen = false
  // v1.48.0：问卷卡没有 options 字段 —— 统一归一为空数组再走同一循环
  const rawOptions = Array.isArray(record.options) ? record.options : []
  for (const item of rawOptions.slice(0, MAX_OPTIONS)) {
    const option = parseOption(item, options.length)
    if (!option || seen.has(option.id)) {
      continue
    }
    seen.add(option.id)
    if (option.recommended && recommendedSeen) {
      delete option.recommended
    }
    if (option.recommended) {
      recommendedSeen = true
    }
    options.push(option)
  }
  if (!questionnaire && options.length < 2) {
    return null
  }
  const sensitive = kind === 'permission' || kind === 'plan'
  const multi = sensitive ? false : record.multi === true || (kind === 'feature' && record.multi !== false)
  return {
    kind,
    question,
    ...(asText(record.description, 300) ? { description: asText(record.description, 300) } : {}),
    // v1.48.0 问卷卡：options 恒为数组（问卷模式下为 []），questions 携带开放式问题 ——
    // options 字段保持必填类型不变，所有既有消费者（cardKey / 回复组装）零改动。
    options: questionnaire ? [] : options,
    ...(questionnaire ? { questions } : {}),
    multi,
    allowCustom: sensitive ? false : record.allowCustom !== false,
    skippable: sensitive ? false : record.skippable === true,
    ...(asText(record.actionLabel, 24) ? { actionLabel: asText(record.actionLabel, 24) } : {}),
  }
}

// ---------- 状态（Persistent Selection + Smart Card Dismissal） ----------

export type InteractiveCardState = {
  /** 已选选项 id（multi 时可多个） */
  selected: string[]
  /** 自由文本备注 */
  custom: string
  /** v1.48.0 问卷卡各题答案（与 questions 等长对齐；未答为空字符串） */
  answers: string[]
  /** 已发送：卡片折叠为一行摘要，不再可交互 */
  done: boolean
}

type InteractiveStateStore = {
  cards: Record<string, InteractiveCardState>
}

const INTERACTIVE_STATE_KEY = 'chat-demo:interactive-state'

const readPersisted = (): Record<string, InteractiveCardState> => {
  try {
    const raw = localStorage.getItem(INTERACTIVE_STATE_KEY)
    if (!raw) {
      return {}
    }
    const value = JSON.parse(raw) as Record<string, InteractiveCardState>
    if (typeof value !== 'object' || value === null) {
      return {}
    }
    const clean: Record<string, InteractiveCardState> = {}
    for (const [id, state] of Object.entries(value)) {
      if (
        typeof state === 'object' &&
        state !== null &&
        Array.isArray(state.selected) &&
        state.selected.every((item): item is string => typeof item === 'string')
      ) {
        clean[id] = {
          selected: state.selected,
          custom: typeof state.custom === 'string' ? state.custom : '',
          // v1.48.0：旧记录无 answers —— 归一为空数组（防 TypeError）
          answers: Array.isArray(state.answers)
            ? (state.answers as unknown[]).filter((item): item is string => typeof item === 'string')
            : [],
          done: state.done === true,
        }
      }
    }
    return clean
  } catch {
    return {}
  }
}

export const useInteractiveState = create<InteractiveStateStore>(() => ({
  cards: readPersisted(),
}))

const persist = (cards: Record<string, InteractiveCardState>) => {
  try {
    localStorage.setItem(INTERACTIVE_STATE_KEY, JSON.stringify(cards))
  } catch {
    // 存储不可用时仅内存生效
  }
}

// v1.1.0 持久化限流：旧实现在 setState 更新器里同步 stringify+写盘 ——
// 每次键入 / 每次点选都会同步重写全部卡片状态（主线程微卡顿源），
// 且没有任何 LRU —— 已作答的卡片永久堆积。现在：微任务合并写入 + LRU 上限。
const MAX_PERSISTED_CARDS = 200
let persistScheduled = false
const schedulePersist = (cards: Record<string, InteractiveCardState>) => {
  if (persistScheduled) {
    return
  }
  persistScheduled = true
  queueMicrotask(() => {
    persistScheduled = false
    const entries = Object.entries(cards)
    if (entries.length <= MAX_PERSISTED_CARDS) {
      persist(cards)
      return
    }
    // LRU：保留最近写入的 MAX_PERSISTED_CARDS 张（对象插入序 = 最近写入序）
    const pruned: Record<string, InteractiveCardState> = {}
    for (const [key, state] of entries.slice(-MAX_PERSISTED_CARDS)) {
      pruned[key] = state
    }
    useInteractiveState.setState({ cards: pruned })
    persist(pruned)
  })
}

const updateCard = (key: string, update: (state: InteractiveCardState) => InteractiveCardState) => {
  useInteractiveState.setState((store) => {
    const current = store.cards[key] ?? { selected: [], custom: '', answers: [], done: false }
    // 重新插入以维持 LRU 写入序（命中旧 key 时移到末尾）
    const rest = { ...store.cards }
    delete rest[key]
    const next = { ...rest, [key]: update(current) }
    schedulePersist(next)
    return { cards: next }
  })
}

export const setCardSelection = (key: string, selected: string[]) =>
  updateCard(key, (state) => ({ ...state, selected, done: false }))

export const setCardCustomText = (key: string, custom: string) =>
  updateCard(key, (state) => ({ ...state, custom: custom.slice(0, 600), done: false }))

/** v1.48.0 问卷卡：按题保存答案（与 spec.questions 对齐，未答 = ''） */
export const setCardAnswers = (key: string, answers: string[]) =>
  updateCard(key, (state) => ({
    ...state,
    answers: answers.map((answer) => answer.slice(0, 600)),
    done: false,
  }))

export const markCardDone = (key: string, selected: string[], custom: string, answers: string[] = []) =>
  updateCard(key, () => ({ selected, custom: custom.slice(0, 600), answers, done: true }))

export const getCardState = (key: string): InteractiveCardState =>
  useInteractiveState.getState().cards[key] ?? { selected: [], custom: '', answers: [], done: false }

/** v1.1.0：会话删除时同步丢弃其交互卡状态（此前永久堆积在 localStorage ——
 *  卡片 key 无会话关联，删会话后成为孤儿数据）。 */
export const forgetInteractiveCardsForMessages = (messageIds: string[]) => {
  if (messageIds.length === 0) {
    return
  }
  const doomed = new Set(messageIds)
  useInteractiveState.setState((store) => {
    const entries = Object.entries(store.cards).filter(([key]) => !doomed.has(key.split(':')[0] ?? ''))
    const next = Object.fromEntries(entries)
    if (entries.length === Object.keys(store.cards).length) {
      return store
    }
    persist(next)
    return { cards: next }
  })
}

/**
 * 组织成发送给模型的自然语言回复（Answer Continuation：正常用户消息，
 * 同会话上下文延续，模型不会重复问题）。
 * 结构标记 ▸ 让模型一眼识别这是对上一张卡片的作答。
 */
export const composeInteractiveReply = (
  spec: InteractiveSpec,
  selectedIds: string[],
  custom: string,
  skipped = false
): string => {
  const chosen = spec.options.filter((option) => selectedIds.includes(option.id))
  const lines: string[] = []
  // v1.1.0：气泡里只放结构性标记（▸ + 选项标题 + 备注）—— 旧实现把整句英文脚手架
  // （"I leave this decision to you…" 等）塞进用户自己的消息气泡，中/阿语用户
  // 看到自己「说」英文。系统提示词已声明 ▸ 标记的续答语义，无需英文句子。
  if (skipped) {
    lines.push('▸ ✔') // 「交给 Gemo 决定」的最短结构标记
  } else if (chosen.length > 0) {
    const titles = chosen.map((option) => `“${option.title}”`)
    lines.push(spec.multi ? `▸ ${titles.join(' · ')}` : `▸ ${titles[0] ?? ''}`)
  } else if (custom.trim()) {
    // v1.45.0：纯直答（Claude «Or reply directly» 输入行，未选任何选项）——
    // 只发用户自己的话，不再垫 «▸ …» 空标记。
    return custom.trim()
  } else {
    lines.push('▸ …')
  }
  if (custom.trim()) {
    lines.push(custom.trim())
  }
  return lines.join('\n')
}

/**
 * v1.48.0 问卷卡回复组装（Clarification Form 回传）：
 * `▸` 结构标记 + 按题编号的答案 —— 模型在 Answer Continuation 里一眼对上
 * 自己发出的 questions 顺序，不重问、不总结。
 * 跳过的题目以 «—» 占位，保证编号对齐。
 */
export const composeQuestionnaireReply = (
  questions: string[],
  answers: string[],
  skipped = false
): string => {
  if (skipped) {
    return '▸ ✔'
  }
  const lines = questions.map(
    (question, index) => `${index + 1}) ${answers[index]?.trim() || '—'} — ${question.slice(0, 120)}`
  )
  return ['▸', ...lines].join('\n')
}
