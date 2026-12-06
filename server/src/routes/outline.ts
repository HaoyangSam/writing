import { Router } from 'express'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { config } from '../config'
import { IO_CONCURRENCY, mapLimit } from '../services/async'

/**
 * 只读的大纲接口。
 *
 * 数据来源是 workspace/ 里已有正文的标题结构，不引入第二份大纲文件：
 * 现在还没有策划台的数据，任何"大纲数据库"都会立刻和正文不一致。
 * 等策划台落地后，这个接口换数据源即可，前端契约不变。
 */
export const outlineRouter = Router()

const MAX_CHAPTERS = 400
const MAX_READ_BYTES = 2 * 1024 * 1024

export interface OutlineHeading {
  level: number
  /** 标题文本，已去掉结尾的 # 与首尾空白 */
  text: string
  /** 1 基行号，直接对应 CodeMirror 的 doc.line(n) */
  line: number
}

export interface OutlineChapter {
  file: string
  title: string
  /** 非空白字符数，和界面上"字数"的口径一致 */
  words: number
  mtime: string
  /** 从文件名解析出的章节序号，解析不到为 null */
  order: number | null
  headings: OutlineHeading[]
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

/** 「二十三」→ 23，「一百零三」→ 103。只处理日常章节编号范围。 */
export function parseChineseNumber(text: string): number | null {
  if (!text || !/^[零一二两三四五六七八九十百]+$/.test(text)) return null
  let total = 0
  let current = 0
  for (const char of text) {
    if (char === '百') {
      total += (current || 1) * 100
      current = 0
    } else if (char === '十') {
      total += (current || 1) * 10
      current = 0
    } else {
      current = CN_DIGITS[char] ?? 0
    }
  }
  return total + current
}

/**
 * 从文件名里取章节序号：「第三章 雨停之后」→ 3，「第12章」→ 12，「01-开篇」→ 1。
 *
 * 为什么需要它：中文数字按码点排序是乱的（一 < 三 < 二 < 五 < 四），
 * 按拼音排也错（十 < 四）。所以先把序号解析成数字，再排序。
 */
export function leadingOrder(name: string): number | null {
  const stem = name.replace(/\.md$/i, '')
  const matched = stem.match(/^\s*(?:第\s*)?([0-9]+|[零一二两三四五六七八九十百]+)/)
  if (!matched) return null
  const raw = matched[1]
  if (/^[0-9]+$/.test(raw)) return Number(raw)
  return parseChineseNumber(raw)
}

/**
 * 抽 ATX 标题。跳过 front-matter 与围栏代码块，
 * 否则代码注释里的 `# 说明` 会被误当成章节标题。
 */
export function extractHeadings(text: string): OutlineHeading[] {
  const lines = text.split(/\r?\n/)
  const headings: OutlineHeading[] = []
  let inFence = false
  let fenceChar = ''
  let inFrontMatter = false
  let started = false

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]

    // 文件首行的 --- 视为 front-matter 开始，直到下一个 ---
    if (!started) {
      if (line.trim() === '') continue
      started = true
      if (line.trim() === '---') {
        inFrontMatter = true
        continue
      }
    }
    if (inFrontMatter) {
      if (line.trim() === '---') inFrontMatter = false
      continue
    }

    const fence = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence) {
      const char = fence[1][0]
      if (!inFence) {
        inFence = true
        fenceChar = char
      } else if (char === fenceChar) {
        inFence = false
      }
      continue
    }
    if (inFence) continue

    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      headings.push({ level: heading[1].length, text: heading[2].trim(), line: index + 1 })
    }
  }

  return headings
}

function stripFrontMatter(text: string): string {
  if (!text.startsWith('---')) return text
  const end = text.indexOf('\n---', 3)
  return end === -1 ? text : text.slice(end + 4)
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function compareChapters(a: OutlineChapter, b: OutlineChapter): number {
  if (a.order !== null && b.order !== null && a.order !== b.order) return a.order - b.order
  if (a.order !== null && b.order === null) return -1
  if (a.order === null && b.order !== null) return 1
  return collator.compare(a.file, b.file)
}

/**
 * 按 mtime + size 缓存每章的解析结果。
 *
 * 为什么必须有：前端每次保存都会重拉一次大纲（文件列表变了），
 * 没有缓存时一次保存要把全书重新读一遍并重新算字数。
 * 五十章、每章 20 万字符的长篇，这就是每存一次盘读十几 MB。
 *
 * 缓存是纯优化：命中条件不成立就重新解析，删掉整个 Map 也不影响正确性。
 * 每次请求重建 map，天然清掉已删除文件，不会无限增长。
 */
interface ChapterCache {
  mtimeMs: number
  size: number
  chapter: OutlineChapter
}

const chapterCache = new Map<string, ChapterCache>()

outlineRouter.get('/', async (_req, res, next) => {
  try {
    const entries = await readdir(config.workspaceDir, { withFileTypes: true })
    const names = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.md$/i.test(entry.name))
      .map((entry) => entry.name)
      .slice(0, MAX_CHAPTERS)

    const nextCache = new Map<string, ChapterCache>()

    // 限流并发：几百章全并发读会把正文同时压进内存，串行又太慢。
    const results = await mapLimit(
      names,
      IO_CONCURRENCY,
      async (name): Promise<OutlineChapter | null> => {
        const absolute = resolve(config.workspaceDir, name)
        try {
          const info = await stat(absolute)
          const mtimeMs = Math.trunc(info.mtimeMs)

          const cached = chapterCache.get(name)
          if (cached && cached.mtimeMs === mtimeMs && cached.size === info.size) {
            nextCache.set(name, cached)
            return cached.chapter
          }

          // 超大文件不读正文，只占位，避免一个 50MB 的日志把接口拖死
          if (info.size > MAX_READ_BYTES) {
            const chapter: OutlineChapter = {
              file: name,
              title: basename(name, '.md'),
              words: 0,
              mtime: info.mtime.toISOString(),
              order: leadingOrder(name),
              headings: [],
            }
            nextCache.set(name, { mtimeMs, size: info.size, chapter })
            return chapter
          }

          const text = await readFile(absolute, 'utf8')
          const headings = extractHeadings(text)
          const h1 = headings.find((item) => item.level === 1)

          const chapter: OutlineChapter = {
            file: name,
            title: h1?.text ?? basename(name, '.md'),
            words: stripFrontMatter(text).replace(/\s/g, '').length,
            mtime: info.mtime.toISOString(),
            order: leadingOrder(name),
            headings,
          }
          nextCache.set(name, { mtimeMs, size: info.size, chapter })
          return chapter
        } catch {
          // 文件刚被删除或不可读，跳过，不影响整份大纲
          return null
        }
      },
    )

    const chapters = results.filter((chapter): chapter is OutlineChapter => chapter !== null)
    chapterCache.clear()
    for (const [key, value] of nextCache) chapterCache.set(key, value)

    chapters.sort(compareChapters)
    res.json({ chapters })
  } catch (error) {
    next(error)
  }
})
