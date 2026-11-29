import { basename } from 'node:path'

/**
 * 卡片：人物与设定的最小结构化单元。
 * 存成 Markdown + front-matter，是为了它还能被人直接打开读、直接改、直接进 git。
 */

/** 预设分类。不在这三个里的值也接受，统一落到「其他」组。 */
export const CARD_ROLE_PRESETS = ['主角', '配角', '设定'] as const
export const CARD_ROLE_FALLBACK = '其他'

export const MAX_CARD_NAME = 40
export const MAX_CARD_ROLE = 20
export const MAX_CARD_STATUS = 20
export const MAX_CARD_SUMMARY = 600
export const MAX_CARD_BODY = 64 * 1024
export const MAX_CARD_FILE_BYTES = 256 * 1024
export const MAX_CARDS = 500

export interface CardFields {
  name: string
  role: string
  summary: string
  status: string
}

export interface CardRecord extends CardFields {
  file: string
  body: string
  bodyChars: number
  mtime: string
}

const frontMatterFence = /^---\s*$/

/**
 * 手写 front-matter 解析：只认 `key: value`，不引 YAML 依赖。
 * 故意宽容——解析失败不能让整个列表挂掉，宁可字段空着显出一张烂卡。
 */
export function splitFrontMatter(raw: string): { data: Record<string, string>; body: string } {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  if (lines.length === 0 || !frontMatterFence.test(lines[0])) {
    return { data: {}, body: text }
  }

  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (frontMatterFence.test(lines[i])) {
      end = i
      break
    }
  }
  if (end === -1) return { data: {}, body: text }

  const data: Record<string, string> = {}
  for (const line of lines.slice(1, end)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sep = trimmed.indexOf(':')
    if (sep <= 0) continue
    const key = trimmed.slice(0, sep).trim()
    let value = trimmed.slice(sep + 1).trim()
    if (value.length >= 2) {
      const first = value[0]
      const last = value[value.length - 1]
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1)
      }
    }
    if (key) data[key] = value
  }

  return { data, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '') }
}

function firstMeaningfulLine(body: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.replace(/^#+\s*/, '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

export function toCardRecord(file: string, raw: string, mtime: string): CardRecord {
  const { data, body } = splitFrontMatter(raw)
  const fallbackName = basename(file, '.md')

  return {
    file,
    name: (data.name?.trim() || fallbackName).slice(0, MAX_CARD_NAME),
    role: (data.role?.trim() || '').slice(0, MAX_CARD_ROLE),
    summary: (data.summary?.trim() || firstMeaningfulLine(body)).slice(0, MAX_CARD_SUMMARY),
    status: (data.status?.trim() || '').slice(0, MAX_CARD_STATUS),
    body,
    bodyChars: body.replace(/\s/g, '').length,
    mtime,
  }
}

/** 把字段写回文件。换行会破坏 `key: value`，一律压成空格。 */
export function serializeCard(fields: CardFields, body = ''): string {
  const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim()
  const lines = [
    '---',
    `name: ${oneLine(fields.name)}`,
    `role: ${oneLine(fields.role)}`,
    `summary: ${oneLine(fields.summary)}`,
    `status: ${oneLine(fields.status)}`,
    '---',
    '',
  ]
  return `${lines.join('\n')}${body.trim() ? `${body.trim()}\n` : ''}`
}

/**
 * 文件名直接由名字派生：用户能去文件夹里找到它、改它。
 * 重名不自动加序号——自动改名会让人找不到自己的卡，宁可报错让他改。
 */
export function sanitizeCardFile(name: string): string {
  let cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, MAX_CARD_NAME)
    .trim()

  if (!cleaned) cleaned = `card-${Date.now()}`
  // Windows 保留名，前面加个前缀就绕开了
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) cleaned = `card-${cleaned}`
  return cleaned
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function roleRank(role: string): number {
  const index = (CARD_ROLE_PRESETS as readonly string[]).indexOf(role)
  return index === -1 ? CARD_ROLE_PRESETS.length : index
}

export function compareCards(a: CardRecord, b: CardRecord): number {
  const byRole = roleRank(a.role) - roleRank(b.role)
  if (byRole !== 0) return byRole
  return collator.compare(a.name, b.name)
}

/** 界面上的分组名：空 role 与未知 role 都并到「其他」。 */
export function displayRole(role: string): string {
  return roleRank(role) === CARD_ROLE_PRESETS.length ? CARD_ROLE_FALLBACK : role
}
