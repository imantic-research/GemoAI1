/**
 * v1.46.0 · Text Normalization（用户实测 «لما اكتب رمز او كلمه عربي مع انجليزي او
 * حركه هيك يصير رد نموذج يتخرب» — 根修）：
 *
 * 用户消息在「发送给模型」的出站路径上做一次保守清洗 —— 只处理会被复制粘贴
 * 带进来的隐形控制字符与方向隔离符（U+200B/U+FEFF/U+00AD/U+202A-202E/
 * U+2066-2069/U+FFF9-FFFB），这些字符正是「模型读错语义 → 回答看起来乱码/
 * 顺序错乱」的最常见来源；正文语义零改动（不折叠空白、不改大小写、不动
 * harakat/tatweel/emoji、不碰 ZWJ U+200D —— 它是 emoji 组合符）。
 *
 * 铁律：只改出站（模型输入），不改用户气泡显示（显示层永远呈现用户原文）。
 * 纯函数，Node 可测。
 */

/** 需要删除的隐形字符（不含 ZWJ U+200D —— emoji 组合序列的合法成员） */
const INVISIBLE_CHARS =
  /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uFEFF\u00AD\uFFF9-\uFFFB\u180E]/g

/** NBSP/窄 NBSP/阿拉伯数字分隔符 → 普通空格（排版字符，进模型只会添噪） */
const SPACE_LIKE = /[\u00A0\u202F\u2060\u061C]/g

/** NFC：组合符号统一为规范形（harakat + 字母的分解形式 → 组合形式） */
export const normalizeOutgoingText = (text: string): string => {
  if (!text) {
    return text
  }
  let normalized = text.normalize('NFC')
  normalized = normalized.replace(SPACE_LIKE, ' ')
  normalized = normalized.replace(INVISIBLE_CHARS, '')
  return normalized
}

/**
 * 混合文字方向检查：请求里同时含 RTL（阿拉伯/希伯来）与 LTR（拉丁）文字时，
 * 供请求层注入一行渲染提示（模型对双向文本更小心）。纯检测，无副作用。
 */
export const isMixedScript = (text: string): boolean => {
  const rtl = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)
  const ltr = /[A-Za-z\u00C0-\u024F]/.test(text)
  return rtl && ltr
}
