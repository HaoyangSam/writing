import { config } from '../config'
import type { CardRecord } from './cards'
import { completeOnce, type ChatTurn, type CompletionUsage } from './deepseek'

/**
 * 推演舱 v1 的唯一检查项：**单章正文 × 本章关联卡片**的一致性。
 *
 * 刻意不做全书时间线、战力对比——那要跨章摘要，是另一个量级的数据结构。
 * 这里只回答一个具体问题：这一章里有没有和卡片设定直接打架的句子。
 * 它不写正文、不写卡片，只产出一份报告，进 `.inbox` 等人看。
 */

/** 单章上限：与探讨区同一口径，超出留头 70% 留尾 30%。 */
export const MAX_CHECK_CHARS = 20_000
/** 卡片设定总计上限。 */
export const MAX_CARD_CHARS = 4_000
/** 单张卡正文截断长度：卡片正文是「断指」这类硬设定常住的地方。 */
export const CARD_BODY_CHARS = 800

export interface CheckCard {
  file: string
  name: string
  role: string
  summary: string
  body: string
}

export interface ConsistencyInput {
  file: string
  content: string
  cards: CheckCard[]
}

export interface ConsistencyOutput {
  text: string
  usage: CompletionUsage
  truncated: boolean
  /** 实际送进去的正文长度（截断后） */
  sentChars: number
  cardCount: number
  /** 这次报告是谁判的：模型名与思考开关要落进 front-matter */
  model: string
  thinking: boolean
}

const SYSTEM_PROMPT = [
  '你是一位极其挑剔的审校员。你的工作不是欣赏，是找茬：找出这一章正文与人物／设定卡片**直接矛盾**的地方。',
  '',
  '规则：',
  '1. 只报「正文与卡片设定直接打架」的硬伤。例：卡片写这个人左手断指、所有活只用右手，正文里他却用左手拧开后盖。',
  '2. 不报风格、节奏、错别字、用词好坏。你不是编辑，是质检。',
  '3. 绝不臆造卡片里没有的设定。卡片没写的，正文怎么写都不算冲突。',
  '4. 每条必须写清三件事：正文里的原句（截 10–30 字）、冲突的是哪张卡的哪一条设定、为什么矛盾。',
  '5. 最多 8 条，按严重程度排序；宁少勿凑，没找到就明说。',
  '6. 只指出问题，不改写正文，不给替代段落。你的输出不会自动改动任何文件，是给人看的。',
  '',
  '输出格式（严格遵守，第一行会被程序截取当作摘要）：',
  '第一行必须是「结论：……」一句，不超过 40 字，例如「结论：发现 2 处与卡片设定冲突」或「结论：未发现与卡片冲突之处」。',
  '空一行。',
  '然后写「## 发现」一节。每条用数字编号，格式：',
  '1. 「正文原句」——与「卡片名」的「设定」冲突：说明。',
  '没有发现时，这一节只写一句「未发现与已挂卡片冲突的地方」。',
  '如确有必要，最后可加一节「## 说明」，写你在本章无法判断的边界情况；没有就省略。',
].join('\n')

/** 留头 70% 留尾 30%：开头交代人物场景，结尾常是冲突爆发的落点。 */
function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  const head = Math.floor(max * 0.7)
  const tail = max - head
  const omitted = text.length - max
  return {
    text: `${text.slice(0, head)}\n……（中间省略 ${omitted} 字）……\n${text.slice(-tail)}`,
    truncated: true,
  }
}

function renderCards(cards: CheckCard[]): string {
  const blocks: string[] = []
  let budget = MAX_CARD_CHARS

  for (const card of cards) {
    if (budget <= 0) break
    const body = clip(card.body.trim(), Math.min(CARD_BODY_CHARS, budget))
    const lines = [
      `◆ ${card.name}${card.role ? `（${card.role}）` : ''}`,
      `一句话设定：${card.summary}`,
    ]
    if (body.text) lines.push(`设定正文：${body.text}${body.truncated ? '（已截断）' : ''}`)
    const block = lines.join('\n')
    if (block.length > budget) break
    blocks.push(block)
    budget -= block.length
  }

  return blocks.join('\n\n')
}

export function buildConsistencyMessages(input: ConsistencyInput): {
  messages: ChatTurn[]
  sentChars: number
  cardCount: number
  truncated: boolean
} {
  const chapter = clip(input.content, MAX_CHECK_CHARS)
  const cardText = renderCards(input.cards)

  const user = [
    `【本章】${input.file}`,
    chapter.text,
    '',
    `【卡片设定（本章关联，共 ${input.cards.length} 张）】`,
    cardText || '（无）',
    '',
    '请按规则审校，第一行给结论。',
  ].join('\n')

  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: user },
    ],
    sentChars: chapter.text.length,
    cardCount: input.cards.length,
    truncated: chapter.truncated,
  }
}

/** 取第一行当摘要：去掉「结论：」前缀，超长截断。 */
export function extractSummary(text: string): string {
  const firstLine =
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''

  const stripped = firstLine.replace(/^结论\s*[:：]\s*/, '').replace(/^[#\s]+/, '')
  return (stripped || '（报告为空）').slice(0, 80)
}

export async function runConsistencyCheck(
  input: ConsistencyInput,
  signal?: AbortSignal,
): Promise<ConsistencyOutput> {
  const { messages } = buildConsistencyMessages(input)
  const result = await completeOnce(messages, {
    maxTokens: 1200,
    temperature: 0.2,
    // 审校是思考模型最该上的地方；验收期由 env 决定，默认关
    thinking: config.deepseek.jobThinking,
    effort: 'high',
    signal,
  })

  return {
    text: result.text.trim(),
    usage: result.usage,
    truncated: result.truncated,
    sentChars: Math.min(input.content.length, MAX_CHECK_CHARS),
    cardCount: input.cards.length,
    model: result.model,
    thinking: result.thinking,
  }
}

/** 卡片记录 → 送入审校的形态。生成只读一句话，审校要读全文：查的就是正文里那些硬设定。 */
export function toCheckCard(card: CardRecord): CheckCard {
  return {
    file: card.file,
    name: card.name,
    role: card.role,
    summary: card.summary,
    body: card.body,
  }
}
