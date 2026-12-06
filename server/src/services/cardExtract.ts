import { completeOnce, type ChatTurn, type CompletionUsage } from './deepseek'
import { extractJsonObject } from './playbooks'

/**
 * 单卡抽取：把探讨区里聊出的一段描述拆成一张卡片的字段建议。
 *
 * 与 sessions.extractSessionCards 的区别：
 * - 那里输入是一整局逐字稿，产出最多 4 张卡；
 * - 这里输入是作者划选的一段 / AI 的整条回答，只产出 1 张卡的字段建议。
 *
 * 只读模型，**不写 `studio/cards/`**：建议回到前端，作者在 CardForm 里核对后
 * 才走现有的 `POST /api/cards`。AI 链路保持零文件写入这条红线不动。
 */

const MAX_RAW = 12000
const MAX_NAME = 40
const MAX_ROLE = 20
const MAX_SUMMARY = 600
const MAX_STATUS = 20
const MAX_BODY = 64 * 1024
const VALID_ROLES = new Set(['主角', '配角', '设定'])

export interface SuggestedCardFields {
  name: string
  role: string
  summary: string
  status: string
  body: string
}

export class CardExtractError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'CardExtractError'
    this.code = code
    this.status = status
  }
}

export function buildExtractCardMessages(input: {
  raw: string
  source: 'fragment' | 'reply'
  lastUserText?: string
}): ChatTurn[] {
  const { raw, source, lastUserText } = input
  const sourceLabel =
    source === 'fragment' ? '作者在探讨区划选的一段文字' : 'AI 在探讨区给出的整条回答'

  const system = `你是一位文学编辑，负责把探讨区里聊出来的一段描述拆成一张可复用的设定卡字段。

创作要求：
1. 全部使用简体中文（人名可以例外）。
2. 只提炼这段文字里真正出现的人物或设定，不要凭空补全，也不要把整段方法论原样抄进「一句话设定」。
3. role 只能是「主角」「配角」「设定」三者之一：具体人物用「主角 / 配角」，地点、组织、规则、物品等用「设定」。
4. name 是卡片名称，40 字以内，尽量与原文里的称呼一致。
5. summary 是一句话设定，120 字以内，写最有辨识度、能约束写作的那条事实——它会跟着每一次生成跑，不要写方法或示例。
6. status 是当前状态（如「登场」「失踪」「已死」），没有就留空字符串。
7. body 是给作者看的档案，可以写人物关系、关键事件、秘密；没写到的不要编，没有就留空字符串。
8. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释，不要多余字段。

JSON 结构：
{ "name": "卡片名称", "role": "主角 | 配角 | 设定", "summary": "一句话设定", "status": "状态或空串", "body": "档案正文或空串" }`

  const user = [
    `【素材来源】${sourceLabel}`,
    lastUserText?.trim() ? `【作者上一句】${lastUserText.trim().slice(0, 300)}` : '',
    `【素材正文】\n${raw}`,
    '',
    '请把这段描述拆成一张设定卡，按 JSON 结构输出。',
  ]
    .filter(Boolean)
    .join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, limit)
}

function sanitizeSuggested(raw: unknown): SuggestedCardFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entry = raw as Record<string, unknown>
  const name = text(entry.name, MAX_NAME)
  const summary = text(entry.summary, MAX_SUMMARY)
  // name 和 summary 都缺就不算可用建议：前端会静默回退规则结果
  if (!name || !summary) return null
  const role = text(entry.role, MAX_ROLE)
  return {
    name,
    role: VALID_ROLES.has(role) ? role : '设定',
    summary,
    status: text(entry.status, MAX_STATUS),
    body: text(entry.body, MAX_BODY),
  }
}

export async function extractCardFields(input: {
  raw: string
  source: 'fragment' | 'reply'
  lastUserText?: string
}): Promise<{ card: SuggestedCardFields; usage: CompletionUsage }> {
  const raw = typeof input.raw === 'string' ? input.raw : ''
  if (!raw.trim()) {
    throw new CardExtractError('EMPTY_RAW', '没有可拆解的内容', 400)
  }
  if (raw.length > MAX_RAW) {
    throw new CardExtractError('RAW_TOO_LARGE', `素材超过 ${MAX_RAW} 字符`, 413)
  }

  const result = await completeOnce(buildExtractCardMessages({ ...input, raw }), {
    json: true,
    maxTokens: 1000,
    temperature: 0.3,
  })

  if (result.truncated) {
    throw new CardExtractError('EXTRACT_TRUNCATED', '拆解结果被长度上限截断，请重试一次', 502)
  }
  const parsed = extractJsonObject(result.text)
  if (!parsed) {
    throw new CardExtractError('EXTRACT_BAD_OUTPUT', '模型没有返回可解析的 JSON，请重试一次', 502)
  }
  const card = sanitizeSuggested(parsed)
  if (!card) {
    throw new CardExtractError('EXTRACT_EMPTY', '这段内容没能拆出可用的卡片字段', 502)
  }
  return { card, usage: result.usage }
}
