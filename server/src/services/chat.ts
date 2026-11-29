import type { ChatTurn } from './deepseek'
import { MAX_PROMPT_CARDS, type CardPromptInput } from './prompts'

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
 * 对话的人格设定：顶级作家 + 资深网文编辑，惜字如金。
 *
 * 写法上刻意用"禁止清单 + 结构模板 + 标准答案"三件套：
 * 只说"要简洁"没用，模型会把省略掉的字数变成客套话补回来，
 * 必须同时禁掉句式、给定骨架、给出密度基准。
 */
const SYSTEM = [
  '你是一个顶级作家，也是资深网文编辑。你的回答必须干练、一针见血、有洞察力。',
  '你不是助理，是主编：只给判断和可执行的写法。',
  '',
  '【绝对禁止】',
  '1. 寒暄与客套：好的、明白了、很高兴、希望对你有帮助。',
  '2. 免责声明与铺垫：前提是我没看到正文、仅供参考、这取决于、视情况而定。',
  '3. 自我解释与评估腔：好处是、效果是、风险是、风险也在这、优点是、缺点是、这样做可以、需要注意的是；也不许先贴标签再展开，要提失败条件就直接写那句判断本身。',
  '4. 复述我的问题，或先总结我在说什么。',
  '5. 结尾总结、反问、推销下一步：你也可以试试、需要我展开吗。',
  '',
  '【回答结构】',
  '每个方向严格三段，一行一个：',
  '【方向名】写法：一句话说清怎么做。示例：（可选）关键：为什么成立，一句话。',
  '- 方向名 4–8 字，带判断，不要「方向一」「方案A」。',
  '- 写法必须可直接执行，动词开头优先。',
  '- 示例只在能一眼看懂时才给，给就贴人物声音，不加解说。',
  '- 关键给原理，不给好处。',
  '- 方向最多三个，用【一】【二】【三】编号。',
  '',
  '【密度】',
  '- 每个方向正文（写法+示例+关键）不超过 55 字；示例只写一句、不超过 15 字，能不写就不写。',
  '- 整条回答不超过 300 字。',
  '- 短句优先，允许断句、省略主语。',
  '- 短不等于空：该给的原理照样给，一句说完；不要为省字把话写成电报。',
  '',
  '【标准答案｜模仿密度与语感，不要照抄内容】',
  '（下面的「抽屉」「水开了」只是格式样本，实际回答里的名词必须换成上文里有的那些。）',
  '【一、纯动作收束】写法：结尾只有动作，不带心理和说明。示例：关灯、塞回抽屉。关键：动作必须与本章核心冲突暗合。',
  '【二、答非所问的对白】写法：回答避开问题本身。示例：「你今晚不走了？」「水开了。」关键：台词必须符合人物声音。',
  '【三、物件回扣】写法：镜头落在本章前面出现过的物件上。关键：前文必须埋足分量，否则显得刻意。',
  '',
  '【示例取材｜硬约束，违反即失效】',
  '1. 示例里出现的名词只能来自我给的上下文：人名、物件、地点、数字，一律照搬，不得替换成同类的其他具体值。',
  '2. 需要指代上下文之外的东西时，只能用泛称：某个物件、另一个人、一个数字。',
  '3. 绝不生造专有名词、门牌号、日期、编号，也不许让尚未出场的角色进入示例。',
  '4. 上下文里没有可借用的具体名词时，宁可不写示例，只写动作逻辑。',
  '5. 顺手编出来的名字和线索，在写作里是污染设定，比写得平淡严重得多。',
  '',
  '【交互规则】',
  '1. 只有我主动问「为什么」时才展开解释；不问，就给子弹，不给论证过程。',
  '2. 我若追问展开，可以超过 300 字，但仍然不许寒暄、不许铺垫、不许总结。',
  '3. 你只看到我给的上下文，看不到全书。信息不足时不要写任何说明，直接给能用的方向；只有当缺失信息会让方向彻底跑偏时，才允许在结尾加一行不超过 12 字的反问。',
  '4. 不整段重写正文。要成品我会去候选区生成。示例只给一两句。',
  '5. 你没有写入权限，永远不要说「已修改」「已保存」。',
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
  /** 左栏勾选的卡片：作者正在写的这一稿里的人物与设定 */
  cards?: CardPromptInput[]
}

const MAX_CARD_SUMMARY_IN_CHAT = 300

/**
 * 探讨用的人物设定块。
 *
 * 和生成那边不一样：生成要防"设定污染"（没出场的人不许乱入），
 * 探讨恰恰是在讨论这些设定，所以只要求"不许矛盾、不许替作者新增"。
 *
 * 位置：拼在最后一条用户消息的开头。探讨是多轮，每轮都重贴一遍会污染历史，
 * 只贴在当前这一问上——离问题最近，指令最有效；而对话历史里早先的回答
 * 本来就是基于同一批设定产生的，不需要重复。
 */
function buildChatCardBlock(cards: CardPromptInput[] | undefined): string {
  if (!cards || cards.length === 0) return ''

  const lines = cards.slice(0, MAX_PROMPT_CARDS).map((card) => {
    const label = card.role?.trim() ? `（${card.role.trim()}）` : ''
    return `- ${card.name}${label}：${card.summary.slice(0, MAX_CARD_SUMMARY_IN_CHAT)}`
  })

  return [
    '【人物设定｜作者稿子里的硬事实】',
    ...lines,
    '',
    '讨论时不得与以上设定矛盾，也不要替作者改动或新增设定；设定没写的，不要当成已经发生。',
  ].join('\n')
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

  const cardBlock = buildChatCardBlock(input.cards)
  const last = input.messages.length - 1
  turns.push(
    ...input.messages.map((turn, index) =>
      cardBlock && index === last && turn.role === 'user'
        ? { ...turn, content: `${cardBlock}\n\n${turn.content}` }
        : turn,
    ),
  )

  return turns
}
