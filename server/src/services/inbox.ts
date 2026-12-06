import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'
import { IO_CONCURRENCY, mapLimit } from './async'
import { splitFrontMatter } from './cards'

export type InboxErrorCode = 'INVALID_NAME' | 'TOO_LARGE' | 'NOT_FOUND'

/** 待审区的可预期失败：由路由按 code 映射状态码，不靠文案匹配。 */
export class InboxError extends Error {
  readonly code: InboxErrorCode

  constructor(code: InboxErrorCode, message: string) {
    super(message)
    this.name = 'InboxError'
    this.code = code
  }
}

/**
 * 待审区：机器产物的唯一落脚点。
 *
 * 人工存的卡直接进正式库（studio/cards/），机器跑出来的东西一律先进这里等人过目——
 * 所有东西都走待审，待审区就死了；只有机器产物走待审，它才是一道真正的闸门。
 */

export interface InboxItem {
  name: string
  kind: string
  status: string
  file: string
  title: string
  cards: string[]
  generatedAt: string
  model: string
  job: string
  summary: string
  size: number
  mtime: string
}

/** 单份报告不该超过这个体积；超了就是上游跑飞了，不解析、不上列表。 */
const MAX_ITEM_BYTES = 256 * 1024

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function stamp(date = new Date()): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** 报告文件名只做展示用，任何路径语义一律剔除。 */
function sanitizePart(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
}

function escapeScalar(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

export function isValidInboxName(name: string): boolean {
  if (!name || name.length > 160) return false
  if (name !== basename(name)) return false
  if (!name.toLowerCase().endsWith('.md')) return false
  if (name.startsWith('.')) return false
  if (/[<>:"|?*]/.test(name)) return false
  return true
}

function inboxPath(name: string): string {
  if (!isValidInboxName(name)) throw new InboxError('INVALID_NAME', '待审文件名不合法')
  const absolute = resolve(config.inboxDir, name)
  const rel = relative(config.inboxDir, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new InboxError('INVALID_NAME', '待审文件名不合法')
  }
  return absolute
}

function serialize(item: {
  kind: string
  file: string
  title: string
  cards: string[]
  job: string
  model: string
  /** 这份结论是深度思考模型给的吗：出问题时要能查「谁下的判断」 */
  thinking?: boolean
  summary: string
}, body: string): string {
  const lines = [
    '---',
    `kind: ${escapeScalar(item.kind)}`,
    'status: pending',
    `file: ${escapeScalar(item.file)}`,
    `title: ${escapeScalar(item.title)}`,
    `generatedAt: ${new Date().toISOString()}`,
    `model: ${escapeScalar(item.model)}`,
    ...(item.thinking === undefined ? [] : [`thinking: ${item.thinking ? 'true' : 'false'}`]),
    `job: ${escapeScalar(item.job)}`,
    `summary: ${escapeScalar(item.summary)}`,
  ]

  if (item.cards.length > 0) {
    lines.push('cards:')
    for (const card of item.cards) lines.push(`  - ${escapeScalar(card)}`)
  }

  lines.push('---', '')
  return `${lines.join('\n')}${body.trim()}\n`
}

export async function writeInboxReport(input: {
  kind: string
  file: string
  title: string
  cards: string[]
  job: string
  model: string
  thinking?: boolean
  summary: string
  body: string
}): Promise<string> {
  await mkdir(config.inboxDir, { recursive: true })

  const base = `${stamp()}_${sanitizePart(input.kind)}·${sanitizePart(input.title) || '未命名'}`
  const content = serialize(input, input.body)

  for (let attempt = 0; attempt < 100; attempt += 1) {
    const name = `${base}${attempt === 0 ? '' : `_${attempt + 1}`}.md`
    try {
      await writeFile(resolve(config.inboxDir, name), content, { encoding: 'utf8', flag: 'wx' })
      return name
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
  }

  throw new Error('同一秒内的同名报告过多，无法写入待审区')
}

function toItem(name: string, raw: string, size: number, mtime: string): InboxItem {
  const { data, lists } = splitFrontMatter(raw)
  return {
    name,
    kind: (data.kind ?? '').trim() || 'consistency',
    status: (data.status ?? '').trim() || 'pending',
    file: (data.file ?? '').trim(),
    title: (data.title ?? '').trim() || name.replace(/^\d{8}_\d{6}_/, '').replace(/\.md$/i, ''),
    cards: (lists.cards ?? []).map((card) => card.trim()).filter(Boolean),
    generatedAt: (data.generatedAt ?? '').trim(),
    model: (data.model ?? '').trim(),
    job: (data.job ?? '').trim(),
    summary: (data.summary ?? '').trim(),
    size,
    mtime,
  }
}

/** 待审列表：最新在前。读不动或超大的文件跳过，一台坏报告不该让整栏空掉。 */
export async function listInbox(limit = 100): Promise<InboxItem[]> {
  let entries
  try {
    entries = await readdir(config.inboxDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const names = entries
    .filter((entry) => entry.isFile() && isValidInboxName(entry.name))
    .map((entry) => entry.name)

  const records = await mapLimit(names, IO_CONCURRENCY, async (name): Promise<InboxItem | null> => {
    const absolute = resolve(config.inboxDir, name)
    try {
      const info = await stat(absolute)
      if (info.size > MAX_ITEM_BYTES) return null
      const raw = await readFile(absolute, 'utf8')
      return toItem(name, raw, info.size, info.mtime.toISOString())
    } catch {
      // 单个文件读失败不影响整栏
      return null
    }
  })

  const items = records.filter((item): item is InboxItem => item !== null)
  items.sort((a, b) => (a.name < b.name ? 1 : -1))
  return items.slice(0, limit)
}

export async function readInbox(name: string): Promise<{ item: InboxItem; content: string }> {
  const absolute = inboxPath(name)
  const info = await stat(absolute)
  if (!info.isFile()) throw new InboxError('NOT_FOUND', '待审文件不存在')
  if (info.size > MAX_ITEM_BYTES) throw new InboxError('TOO_LARGE', '报告超过 256KB 上限，不予预览')
  const raw = await readFile(absolute, 'utf8')
  const { body } = splitFrontMatter(raw)
  return { item: toItem(name, raw, info.size, info.mtime.toISOString()), content: body }
}

/** 已读＝移走留档，不是删除。下次推演要能对照「上次我为什么否了这条」。 */
export async function archiveInbox(name: string): Promise<{ archivedTo: string }> {
  const absolute = inboxPath(name)
  await mkdir(config.reportsDir, { recursive: true })

  const stem = name.replace(/\.md$/i, '')
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const target = resolve(config.reportsDir, `${stem}${attempt === 0 ? '' : `_${attempt + 1}`}.md`)
    try {
      const info = await stat(target)
      if (info.isFile()) continue
    } catch {
      // 不存在才搬
    }

    try {
      await rename(absolute, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') throw new InboxError('NOT_FOUND', '待审文件不存在')
      if (code === 'EEXIST') continue
      throw error
    }
    return { archivedTo: `reports/${basename(target)}` }
  }

  throw new Error('归档目录里同名文件过多，无法归档')
}
