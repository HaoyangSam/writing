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
/** 一张卡最多挂多少个章节。百万字长篇按 300 章算，200 已经够宽。 */
export const MAX_CARD_CHAPTERS = 200

export interface CardFields {
  name: string
  role: string
  summary: string
  status: string
  /** 关联章节：正文文件名（不是标题、不是序号）。空数组＝没挂。 */
  chapters: string[]
}

export interface CardRecord extends CardFields {
  file: string
  body: string
  bodyChars: number
  mtime: string
}

const frontMatterFence = /^---\s*$/
const listItem = /^[-*]\s+(.*)$/

/**
 * 手写 front-matter 解析：只认 `key: value` 与 `key:` 后面的 `- 列表项`，不引 YAML 依赖。
 * 故意宽容——解析失败不能让整个列表挂掉，宁可字段空着显出一张烂卡。
 *
 * 列表为什么不用 `[a, b]`：中文文件名里逗号、顿号、括号都会出现，
 * 「第一章，起风了.md」用逗号分隔必然解析错，除非自己发明一套转义。
 */
export function splitFrontMatter(raw: string): {
  data: Record<string, string>
  lists: Record<string, string[]>
  body: string
} {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  if (lines.length === 0 || !frontMatterFence.test(lines[0])) {
    return { data: {}, lists: {}, body: text }
  }

  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (frontMatterFence.test(lines[i])) {
      end = i
      break
    }
  }
  if (end === -1) return { data: {}, lists: {}, body: text }

  const data: Record<string, string> = {}
  const lists: Record<string, string[]> = {}
  let listKey: string | null = null

  for (const line of lines.slice(1, end)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const item = listItem.exec(trimmed)
    if (item && listKey) {
      const value = unquote(item[1].trim())
      if (value) lists[listKey].push(value)
      continue
    }

    const sep = trimmed.indexOf(':')
    if (sep <= 0) {
      listKey = null
      continue
    }
    const key = trimmed.slice(0, sep).trim()
    const value = unquote(trimmed.slice(sep + 1).trim())
    if (!key) continue

    data[key] = value
    // `chapters:` 后面没有值 → 接下来的 `- xxx` 都归它
    if (value === '') {
      listKey = key
      lists[key] = []
    } else {
      listKey = null
    }
  }

  return { data, lists, body: lines.slice(end + 1).join('\n').replace(/^\n+/, '') }
}

function unquote(value: string): string {
  if (value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return value.slice(1, -1)
  }
  return value
}

/** 章节引用只认正文的单层文件名：路径、盘符、`..`、点开头一律不合法。 */
export function isValidChapterFile(name: string): boolean {
  if (!name || name.length > 140) return false
  if (name !== basename(name)) return false
  if (!/\.md$/i.test(name)) return false
  if (name.startsWith('.')) return false
  // eslint-disable-next-line no-control-regex
  return !/[\\/:*?"<>|\u0000-\u001f]/.test(name)
}

/** 去重且保序：同一个章节挂两次没有意义，顺序按作者点选的顺序走。 */
export function dedupeChapters(list: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of list) {
    if (seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result.slice(0, MAX_CARD_CHAPTERS)
}

/**
 * 读章节引用。两种写法都认：块列表（我们写的），和行内逗号（手改时图省事写的）。
 * 读宽写严——文件被人拿文本编辑器改过，也不能因此整张卡失效。
 */
function readChapters(inline: string | undefined, block: string[] | undefined): string[] {
  const fromBlock = block ?? []
  const fromInline = inline ? inline.split(/[,，、]/).map((item) => item.trim()) : []
  const merged = [...fromBlock, ...fromInline].filter((item) => item.length > 0)
  return dedupeChapters(merged)
}

/** 从原始文本里只取章节引用，给迁移用：不关心其他字段，也不重写它们。 */
export function parseChapterRefs(raw: string): string[] {
  const { data, lists } = splitFrontMatter(raw)
  return readChapters(data.chapters, lists.chapters)
}

function firstMeaningfulLine(body: string): string {  for (const line of body.split('\n')) {
    const trimmed = line.replace(/^#+\s*/, '').trim()
    if (trimmed) return trimmed
  }
  return ''
}

export function toCardRecord(file: string, raw: string, mtime: string): CardRecord {
  const { data, lists, body } = splitFrontMatter(raw)
  const fallbackName = basename(file, '.md')

  return {
    file,
    name: (data.name?.trim() || fallbackName).slice(0, MAX_CARD_NAME),
    role: (data.role?.trim() || '').slice(0, MAX_CARD_ROLE),
    summary: (data.summary?.trim() || firstMeaningfulLine(body)).slice(0, MAX_CARD_SUMMARY),
    status: (data.status?.trim() || '').slice(0, MAX_CARD_STATUS),
    chapters: readChapters(data.chapters, lists.chapters),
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
  ]

  const chapters = dedupeChapters(fields.chapters.map((item) => item.trim()).filter(Boolean))
  if (chapters.length > 0) {
    lines.push('chapters:')
    for (const chapter of chapters) {
      // 文件名只去掉换行，不做空白折叠：双空格也是文件名的一部分
      lines.push(`  - ${chapter.replace(/\s*[\r\n]+\s*/g, ' ')}`)
    }
  }

  lines.push('---', '')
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
    // 截断后可能又落到点上：Windows 不接受以点或空格结尾的文件名
    .replace(/[. ]+$/, '')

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
