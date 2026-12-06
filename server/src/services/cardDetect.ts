import { completeOnce, type ChatTurn, type CompletionUsage } from './deepseek'
import { extractJsonObject } from './playbooks'

/**
 * 新实体检测：扫一段刚生成的正文，找出「值得建卡、但还没建卡」的人物或设定，
 * 给出每张卡的建议字段（name / role / summary）。
 *
 * 与 cardExtract 的区别：
 * - cardExtract 输入是一段明确在描述某个实体的文字，只产出 1 张卡的字段；
 * - 这里输入是生成好的一段正文，要从中扫描出 N 个尚未建卡的新实体。
 *
 * 只读模型，**不写 `studio/cards/`**：建议回到前端，作者点「存为卡片」后在
 * CardForm 里核对，才走现有的 `POST /api/cards`。AI 链路零文件写入这条红线不动。
 */

const MAX_CONTENT = 6000
const MAX_EXISTING = 200
const MAX_NAME = 40
const MAX_ROLE = 20
const MAX_SUMMARY = 600
const MAX_ENTITIES = 8
const VALID_ROLES = new Set(['主角', '配角', '设定'])

export interface DetectedEntity {
  name: string
  role: string
  summary: string
}

export class CardDetectError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'CardDetectError'
    this.code = code
    this.status = status
  }
}

export function buildDetectMessages(input: {
  content: string
  existingNames: string[]
}): ChatTurn[] {
  const existing = input.existingNames
    .map((name) => (typeof name === 'string' ? name.trim() : ''))
    .filter(Boolean)
    .slice(0, MAX_EXISTING)
  const clipped = input.content.slice(0, MAX_CONTENT)

  const system = `你是一位文学编辑，负责从一段刚生成的正文里，找出「值得建一张设定卡、但目前还没有建卡」的人物或设定。

规则：
1. 只找这段正文里真正出现、且有辨识度的人物或设定（人物、地点、组织、规则、关键物品等）。路人甲、一笔带过的泛指不算。
2. 必须排除「已有卡片」列表里已经存在的名字——那些已经建过卡了，不要重复报。
3. 全部使用简体中文（人名可以例外）。
4. role 只能是「主角」「配角」「设定」三者之一：具体人物用「主角 / 配角」，地点、组织、规则、物品等用「设定」。
5. name 是卡片名称，40 字以内，与正文里的称呼一致。
6. summary 是一句话设定，120 字以内，写最有辨识度、能约束写作的那条事实——它会跟着每一次生成跑。
7. 没有值得建卡的新人物/设定时，entities 返回空数组 []，不要硬凑。
8. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释，不要多余字段。

JSON 结构：
{ "entities": [ { "name": "名称", "role": "主角 | 配角 | 设定", "summary": "一句话设定" } ] }`

  const user = [
    `【已有卡片（这些不要重复报）】`,
    existing.length > 0 ? existing.join('、') : '（暂无）',
    '',
    `【刚生成的正文】`,
    clipped,
    '',
    '请找出这段正文里值得建卡、且不在「已有卡片」里的人物或设定，按 JSON 结构输出。没有就返回空数组。',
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

function sanitizeEntity(raw: unknown): DetectedEntity | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entry = raw as Record<string, unknown>
  const name = text(entry.name, MAX_NAME)
  const summary = text(entry.summary, MAX_SUMMARY)
  if (!name || !summary) return null
  const role = text(entry.role, MAX_ROLE)
  return { name, role: VALID_ROLES.has(role) ? role : '设定', summary }
}

/** 兼容模型返回对象 {entities:[...]} 或直接返回数组 [...]。 */
function extractEntities(raw: string): DetectedEntity[] {
  const obj = extractJsonObject(raw)
  let list: unknown
  if (obj && Array.isArray(obj.entities)) {
    list = obj.entities
  } else {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim()
    const start = cleaned.indexOf('[')
    const end = cleaned.lastIndexOf(']')
    if (start !== -1 && end > start) {
      try {
        const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1))
        if (Array.isArray(parsed)) list = parsed
      } catch {
        // 解析失败就当没有
      }
    }
  }
  if (!Array.isArray(list)) return []

  const seen = new Set<string>()
  const out: DetectedEntity[] = []
  for (const item of list) {
    const entity = sanitizeEntity(item)
    if (!entity) continue
    const key = entity.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entity)
    if (out.length >= MAX_ENTITIES) break
  }
  return out
}

export async function detectNewEntities(input: {
  content: string
  existingNames: string[]
}): Promise<{ entities: DetectedEntity[]; usage: CompletionUsage }> {
  const content = typeof input.content === 'string' ? input.content : ''
  if (!content.trim()) {
    throw new CardDetectError('EMPTY_CONTENT', '没有可扫描的内容', 400)
  }

  const result = await completeOnce(buildDetectMessages(input), {
    json: true,
    maxTokens: 1200,
    temperature: 0.2,
  })

  return { entities: extractEntities(result.text), usage: result.usage }
}
