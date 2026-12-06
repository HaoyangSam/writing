import { completeOnce, type ChatTurn, type CompletionUsage } from './deepseek'
import { extractJsonObject } from './playbooks'

/**
 * 状态更新建议：拿一段刚生成的正文，和本次带进生成的卡片（含当前 status）对一遍，
 * 找出卡片 status 已经跟不上剧情的情况，给出更新建议。
 *
 * 与一致性核对（deduction）的区别：
 * - deduction 找的是「正文与设定打架」的硬伤（设定说右手残，正文写右手干活）；
 * - 这里找的是「剧情推进了，卡片 status 该跟着变」——比如卡片写「未登场」，
 *   这段正文里人物已经出场了，建议改成「已登场」。这不是矛盾，是设定该更新了。
 *
 * 只读模型，**不写卡片**：建议回到前端，作者点「更新」后在 CardForm 里核对，
 * 才走现有的 `PUT /api/cards/:file`。AI 链路零文件写入这条红线不动。
 */

const MAX_CONTENT = 6000
const MAX_STATUS = 20
const MAX_REASON = 200
const MAX_CARDS = 3

export interface StatusSuggestion {
  cardName: string
  currentStatus: string
  suggestedStatus: string
  reason: string
}

export interface CardWithStatus {
  name: string
  role: string
  summary: string
  status: string
}

export class CardStatusSuggestError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'CardStatusSuggestError'
    this.code = code
    this.status = status
  }
}

export function buildStatusSuggestMessages(input: {
  content: string
  cards: CardWithStatus[]
}): ChatTurn[] {
  const cards = input.cards.slice(0, MAX_CARDS)
  const cardLines = cards.map((card, index) => {
    const statusText = card.status.trim() ? card.status.trim() : '（空）'
    return `${index + 1}. ${card.name}（${card.role}）｜当前状态：${statusText}｜设定：${card.summary}`
  })
  const clipped = input.content.slice(0, MAX_CONTENT)

  const system = `你是一位文学编辑，负责检查「刚生成的这段正文」有没有让某些卡片的「状态」字段过时。

规则：
1. 只看下面列出的卡片，每张卡都有一个「当前状态」字段（可能为空）。
2. 通读正文，判断这张卡对应的人物/设定在这段正文里的实际状态。
3. 只有当正文显示的状态，和卡片「当前状态」**明确不一致**时，才建议更新。
   - 例：卡片当前状态「未登场」，正文里该人物已经出场说话了 → 建议「已登场」。
   - 例：卡片当前状态「健康」，正文里该人物受伤了 → 建议「受伤」。
4. 卡片当前状态为空时，只有正文明确显示了该人物的状态才建议填写；正文没提就不要硬填。
5. 正文里没有出现这张卡的人物/设定时，不要建议更新。
6. suggestedStatus 是给「状态」字段的新值，20 字以内，简体中文，简洁。
7. reason 一句话说明为什么建议改，60 字以内。
8. 没有任何卡片需要更新时，updates 返回空数组 []，不要硬凑。
9. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释，不要多余字段。

JSON 结构：
{ "updates": [ { "cardName": "卡片名", "currentStatus": "当前状态", "suggestedStatus": "建议的新状态", "reason": "理由" } ] }`

  const user = [
    `【本次带入的卡片】`,
    cardLines.length > 0 ? cardLines.join('\n') : '（无）',
    '',
    `【刚生成的正文】`,
    clipped,
    '',
    '请检查这些卡片的状态字段是否需要更新。没有就返回空数组。',
  ].join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, limit)
}

function sanitizeSuggestion(raw: unknown): StatusSuggestion | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entry = raw as Record<string, unknown>
  const cardName = text(entry.cardName, 40)
  const suggestedStatus = text(entry.suggestedStatus, MAX_STATUS)
  if (!cardName || !suggestedStatus) return null
  return {
    cardName,
    currentStatus: text(entry.currentStatus, MAX_STATUS),
    suggestedStatus,
    reason: text(entry.reason, MAX_REASON),
  }
}

function extractUpdates(raw: string): StatusSuggestion[] {
  const obj = extractJsonObject(raw)
  const list = obj && Array.isArray(obj.updates) ? obj.updates : null
  if (!Array.isArray(list)) return []

  const seen = new Set<string>()
  const out: StatusSuggestion[] = []
  for (const item of list) {
    const suggestion = sanitizeSuggestion(item)
    if (!suggestion) continue
    // 建议值和当前值一样的，过滤掉（模型偶尔会返回无意义的"更新"）
    if (suggestion.suggestedStatus === suggestion.currentStatus) continue
    const key = suggestion.cardName.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(suggestion)
  }
  return out
}

export async function suggestStatusUpdates(input: {
  content: string
  cards: CardWithStatus[]
}): Promise<{ updates: StatusSuggestion[]; usage: CompletionUsage }> {
  const content = typeof input.content === 'string' ? input.content : ''
  if (!content.trim()) {
    throw new CardStatusSuggestError('EMPTY_CONTENT', '没有可检查的内容', 400)
  }
  if (!Array.isArray(input.cards) || input.cards.length === 0) {
    throw new CardStatusSuggestError('NO_CARDS', '没有可检查的卡片', 400)
  }

  const result = await completeOnce(buildStatusSuggestMessages(input), {
    json: true,
    maxTokens: 800,
    temperature: 0.2,
  })

  return { updates: extractUpdates(result.text), usage: result.usage }
}
