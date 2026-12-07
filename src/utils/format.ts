const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

const toDate = (value: string | number | Date): Date | null => {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export const formatDate = (
  value: string | number | Date,
  separator: '/' | '-' = '-'
): string | null => {
  const date = toDate(value)
  if (!date) {
    return null
  }
  return [pad(date.getFullYear(), 4), pad(date.getMonth() + 1), pad(date.getDate())].join(separator)
}

export const monthKey = (value: string | number | Date): string | null => {
  const date = toDate(value)
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}` : null
}

// ---------- 行级 LCS diff（单一权威实现） ----------

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }

/**
 * 行级 LCS diff（AI 编辑预览 / Canvas 版本对比共用）：返回每行状态。
 * v1.1.0 修复：同一份实现此前在 CodeBlock.tsx 与 ArtifactsPanel.tsx 里逐字复制了
 * 两份（同名同体，仅非空断言写法不同）—— 两个真相源已经开始漂移。收敛到 utils
 * 层的唯一权威实现（两处 UI 均为纯展示消费方，无状态、无副作用）。
 * 超大输入（a×b > 400k 单元）防御性退化为「全删 + 全增」展示。
 */
export const diffLines = (before: string, after: string): DiffLine[] => {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length * b.length > 400_000) {
    return [
      ...a.map((text) => ({ kind: 'del' as const, text })),
      ...b.map((text) => ({ kind: 'add' as const, text })),
    ]
  }
  // LCS 表（尺寸已封顶）
  const table: number[][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  // 回溯出操作序列：'=' 公共 / '-' 删除 / '+' 插入
  const result: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i]! })
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      result.push({ kind: 'del', text: a[i]! })
      i += 1
    } else {
      result.push({ kind: 'add', text: b[j]! })
      j += 1
    }
  }
  while (i < a.length) {
    result.push({ kind: 'del', text: a[i]! })
    i += 1
  }
  while (j < b.length) {
    result.push({ kind: 'add', text: b[j]! })
    j += 1
  }
  return result
}
