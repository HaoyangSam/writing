import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from '../config'
import { parseChapterRefs } from './cards'
import { writeCardAtomic } from './cardStore'

/**
 * 正文改名后的关联迁移。
 *
 * 只做一件事：把卡片 front-matter 里指向旧文件名的那些行换成新文件名。
 * 故意不走 serializeCard 整篇重写——那会顺手把未知字段（作者自己加的 aliases 之类）
 * 抹掉，也会改掉行尾与缩进。改名不该有这种副作用。
 */

export interface ChapterMigration {
  updated: string[]
  skipped: Array<{ file: string; reason: string }>
}

function stripQuotes(value: string): string {
  if (value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) return value.slice(1, -1)
  return value
}

/**
 * 逐行改 front-matter 里的 chapters。
 * 返回 null 表示没有命中，调用方就不该写盘。
 * dropOld＝这张卡本来就挂着新名字，此时删掉旧的那一行，而不是制造一条重复。
 */
function rewriteChapterRefs(
  raw: string,
  oldName: string,
  newName: string,
  dropOld: boolean,
): string | null {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(eol)
  if (lines.length === 0 || lines[0].trim() !== '---') return null

  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i
      break
    }
  }
  if (end === -1) return null

  let changed = false
  const out: string[] = [lines[0]]
  let index = 1

  while (index < end) {
    const line = lines[index]
    const keyMatch = /^(\s*)([A-Za-z_][\w-]*)\s*:(.*)$/.exec(line)
    if (!keyMatch || keyMatch[2] !== 'chapters') {
      out.push(line)
      index += 1
      continue
    }

    const indent = keyMatch[1]
    const inline = keyMatch[3].trim()
    index += 1

    // 行内写法（手改时图省事写的）：整行重建，格式统一但内容不丢
    if (inline) {
      const tokens = inline
        .split(/[,，、]/)
        .map((item) => stripQuotes(item.trim()))
        .filter(Boolean)
      const next: string[] = []
      for (const token of tokens) {
        if (token !== oldName) {
          next.push(token)
          continue
        }
        changed = true
        if (!dropOld) next.push(newName)
      }
      if (next.length > 0) out.push(`${indent}chapters: ${next.join(', ')}`)
      continue
    }

    // 块列表：把紧随其后的 `- 项` 整段收进来，逐行判断
    const items: string[] = []
    while (index < end && /^\s*[-*]\s+/.test(lines[index])) {
      items.push(lines[index])
      index += 1
    }

    if (items.length === 0) {
      out.push(line)
      continue
    }

    const nextItems: string[] = []
    for (const item of items) {
      const itemMatch = /^(\s*[-*]\s+)(.*)$/.exec(item)
      const token = itemMatch ? stripQuotes(itemMatch[2].trim()) : ''
      if (!itemMatch || token !== oldName) {
        nextItems.push(item)
        continue
      }
      changed = true
      if (!dropOld) nextItems.push(`${itemMatch[1]}${newName}`)
    }

    // 全删光了，`chapters:` 这个空壳也没有留的必要
    if (nextItems.length === 0) continue
    out.push(`${indent}chapters:`)
    out.push(...nextItems)
  }

  if (!changed) return null
  out.push(...lines.slice(end))
  return out.join(eol)
}

/**
 * 扫描所有卡片，把 chapters 里的 oldName 换成 newName（dropOld=true 时直接删掉）。
 *
 * 单张失败不抛错：正文已经改名/删除成功，这时让整次操作回滚才是灾难。
 * 失败的卡片记进 skipped，界面提示作者自己去改——死链在卡片上也看得见。
 */
async function rewriteAllCards(
  oldName: string,
  newName: string,
  dropOld: boolean,
): Promise<ChapterMigration> {
  const result: ChapterMigration = { updated: [], skipped: [] }

  let entries
  try {
    entries = await readdir(config.cardsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
    throw error
  }

  for (const entry of entries) {
    const file = entry.name
    if (!entry.isFile() || !/\.md$/i.test(file) || file.startsWith('.')) continue

    const absolute = resolve(config.cardsDir, file)
    try {
      const before = await stat(absolute)
      const raw = await readFile(absolute, 'utf8')
      const refs = parseChapterRefs(raw)
      if (!refs.includes(oldName)) continue

      const next = rewriteChapterRefs(raw, oldName, newName, dropOld)
      if (next === null) continue

      // 写前再核一次 mtime：读取与写入之间卡片被人改过，就跳过，不覆盖别人的修改
      const current = await stat(absolute)
      if (Math.abs(current.mtimeMs - before.mtimeMs) >= 1) {
        result.skipped.push({ file, reason: 'concurrent' })
        continue
      }

      await writeCardAtomic(absolute, next)
      result.updated.push(file)
    } catch (error) {
      result.skipped.push({
        file,
        reason: error instanceof Error ? error.message : 'unknown',
      })
    }
  }

  return result
}

/** 正文改名后同步卡片里的章节引用。 */
export function migrateChapterRefs(
  oldName: string,
  newName: string,
): Promise<ChapterMigration> {
  return rewriteAllCards(oldName, newName, false)
}

/**
 * 正文删除后，把所有卡片上的这个章节引用摘掉。
 * 只摘引用，不碰卡片其他字段；这样删一章不会留下「指向不存在文件」的死链。
 */
export function removeChapterRefs(oldName: string): Promise<ChapterMigration> {
  return rewriteAllCards(oldName, '', true)
}
