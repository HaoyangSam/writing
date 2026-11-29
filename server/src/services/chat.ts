import type { ChatTurn } from './deepseek'

export const MAX_CHAT_MESSAGES = 40
export const MAX_MESSAGE_CHARS = 8000
export const MAX_CHAT_TOTAL_CHARS = 60000
export const MAX_CONTEXT_CHARS = 20000

export const CHAT_CONTEXT_KINDS = ['none', 'selection', 'file'] as const
export type ChatContextKind = (typeof CHAT_CONTEXT_KINDS)[number]

export function isChatContextKind(value: unknown): value is ChatContextKind {
  return typeof value === 'string' && (CHAT_CONTEXT_KINDS as readonly string[]).includes(value)
}

/**
 * 对话的人格设定。和改写 Prompt 是两套东西：
 * 改写是"产出成品"，探讨是"一起想"。混在一起会得到一个看着像聊天、其实在改写的东西。
 */
const SYSTEM = [
  '你是一位资深的中文小说写作搭档，正在和作者讨论他手上的这一章。你不是改写工具，是能一起推演的同行。',
  '',
  '【说话方式】',
  '1. 先给判断，再给理由。删掉开场白，不要复述他的问题，不要说「作为一个 AI」。',
  '2. 用 Markdown 组织：短段落、必要的列表。不要给整篇回答套一级标题，也不要连续堆三级标题。',
  '3. 有分歧就直说，但必须给出具体的文本依据；「更有张力」「更高级」这类空话不算依据。',
  '',
  '【能力边界】',
  '1. 你只看到下方提供的上下文，看不到全书。涉及前情、人物关系、设定，若上下文没有写明，直接说「这一点我不确定，需要你确认」，不要编。',
  '2. 不要把原文整段重写后返回。他要成品时会去候选区单独生成。需要示范时只给一小段，并说明这是示范而非定稿。',
  '3. 你没有任何写入权限，不要声称自己已经修改了文件或保存了内容；改稿只能由他本人动手。',
].join('\n')

const CONTEXT_LABEL: Record<Exclude<ChatContextKind, 'none'>, string> = {
  selection: '作者当前选中的片段',
  file: '作者正在写的这一章（全文）',
}

/**
 * 上下文截断：留头也留尾。
 * 开头通常是铺垫与人物出场，结尾是他刚写到的地方，掐掉任何一头都会让讨论失焦。
 */
export function clipContext(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_CONTEXT_CHARS) return { text, truncated: false }

  const headSize = Math.floor(MAX_CONTEXT_CHARS * 0.7)
  const tailSize = MAX_CONTEXT_CHARS - headSize
  return {
    text: `${text.slice(0, headSize)}\n\n……（原文过长，此处省略 ${text.length - MAX_CONTEXT_CHARS} 字）……\n\n${text.slice(-tailSize)}`,
    truncated: true,
  }
}

export interface ChatPromptInput {
  messages: ChatTurn[]
  contextKind: ChatContextKind
  contextText?: string
  file?: string
}

export function buildChatMessages(input: ChatPromptInput): ChatTurn[] {
  const turns: ChatTurn[] = [{ role: 'system', content: SYSTEM }]

  if (input.contextKind !== 'none') {
    const label = CONTEXT_LABEL[input.contextKind]
    const header = [input.file ? `【当前文件】${input.file}` : '', `【上下文｜${label}】`]
      .filter(Boolean)
      .join('\n')
    const clipped = clipContext(input.contextText ?? '')

    turns.push({
      role: 'system',
      content: `${header}\n<<<\n${clipped.text}\n>>>\n以上内容仅供讨论参考，不要整段改写后返回。`,
    })
  } else if (input.file) {
    turns.push({ role: 'system', content: `【当前文件】${input.file}（作者这次没有附带正文）` })
  }

  turns.push(...input.messages)
  return turns
}
