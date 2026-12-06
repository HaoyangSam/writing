import { Router, type Response } from 'express'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from '../config'
import { IO_CONCURRENCY, mapLimit } from '../services/async'
import {
  CARD_ROLE_PRESETS,
  MAX_CARD_BODY,
  MAX_CARD_CHAPTERS,
  MAX_CARD_FILE_BYTES,
  MAX_CARD_NAME,
  MAX_CARD_ROLE,
  MAX_CARD_STATUS,
  MAX_CARD_SUMMARY,
  MAX_CARDS,
  compareCards,
  dedupeChapters,
  isValidChapterFile,
  sanitizeCardFile,
  serializeCard,
  splitFrontMatter,
  toCardRecord,
  type CardFields,
  type CardRecord,
} from '../services/cards'
import {
  CardFileError,
  resolveCardPath,
  snapshotCard,
  trashCard,
  writeCardAtomic,
} from '../services/cardStore'

export const cardsRouter = Router()

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
}

function sendCardError(res: Response, error: unknown): boolean {
  if (!(error instanceof CardFileError)) return false
  res.status(error.status).json({ error: { code: error.code, message: error.message } })
  return true
}

type ParsedFields =
  | { ok: true; fields: CardFields; body: string }
  | { ok: false; status: number; code: string; message: string }

/** 新建与编辑共用同一套字段校验，避免两条路径的规则漂移。 */
function parseFields(raw: unknown): ParsedFields {
  const body = (raw ?? {}) as Record<string, unknown>
  const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

  const name = str(body.name)
  if (!name) return { ok: false, status: 400, code: 'INVALID_CARD', message: '卡片名称不能为空' }
  if (name.length > MAX_CARD_NAME) {
    return { ok: false, status: 400, code: 'INVALID_CARD', message: `卡片名称超过 ${MAX_CARD_NAME} 字` }
  }

  const summary = str(body.summary)
  if (!summary) {
    return { ok: false, status: 400, code: 'INVALID_CARD', message: '一句话设定不能为空' }
  }

  const text = typeof body.body === 'string' ? body.body : ''
  if (text.length > MAX_CARD_BODY) {
    return {
      ok: false,
      status: 413,
      code: 'CARD_TOO_LARGE',
      message: `卡片正文超过 ${MAX_CARD_BODY} 字符`,
    }
  }

  const rawChapters = body.chapters
  let chapters: string[] = []
  if (rawChapters !== undefined && rawChapters !== null) {
    if (!Array.isArray(rawChapters)) {
      return { ok: false, status: 400, code: 'INVALID_CARD_CHAPTERS', message: 'chapters 必须是数组' }
    }
    if (rawChapters.length > MAX_CARD_CHAPTERS) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_CARD_CHAPTERS',
        message: `一张卡最多关联 ${MAX_CARD_CHAPTERS} 个章节`,
      }
    }
    const picked: string[] = []
    for (const item of rawChapters) {
      if (typeof item !== 'string') {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_CARD_CHAPTERS',
          message: 'chapters 的每一项都必须是文件名',
        }
      }
      const name = item.trim()
      if (!name) continue
      // 写严：只收合法的单层 .md 名。读宽，是为了容得下外面手改过的文件。
      if (!isValidChapterFile(name)) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_CARD_CHAPTERS',
          message: `不是合法的正文章节名：${name}`,
        }
      }
      picked.push(name)
    }
    chapters = dedupeChapters(picked)
  }

  return {
    ok: true,
    fields: {
      name,
      role: str(body.role).slice(0, MAX_CARD_ROLE),
      summary: summary.slice(0, MAX_CARD_SUMMARY),
      status: str(body.status).slice(0, MAX_CARD_STATUS),
      chapters,
    },
    body: text,
  }
}

async function countCards(): Promise<number> {
  const entries = await readdir(config.cardsDir, { withFileTypes: true }).catch(() => [])
  return entries.filter(
    (entry) => entry.isFile() && !entry.name.startsWith('.') && /\.md$/i.test(entry.name),
  ).length
}

cardsRouter.get('/', async (_req, res, next) => {
  try {
    const entries = await readdir(config.cardsDir, { withFileTypes: true }).catch((error) => {
      // 目录还没建：这不是错误，就是还没建过卡片
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })
    const names = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && /\.md$/i.test(entry.name))
      // 待审区（未来推演舱用）不参与正式列表
      .filter((entry) => !entry.name.startsWith('_'))
      .map((entry) => entry.name)
      .slice(0, MAX_CARDS)

    const records = await mapLimit(names, IO_CONCURRENCY, async (name): Promise<CardRecord | null> => {
      const absolute = resolve(config.cardsDir, name)
      try {
        const info = await stat(absolute)
        if (info.size > MAX_CARD_FILE_BYTES) {
          return {
            file: name,
            name: name.replace(/\.md$/i, ''),
            role: '',
            summary: '（文件超过 256KB，未解析）',
            status: '',
            chapters: [],
            body: '',
            bodyChars: 0,
            mtime: info.mtime.toISOString(),
          }
        }
        const raw = await readFile(absolute, 'utf8')
        return toCardRecord(name, raw, info.mtime.toISOString())
      } catch {
        // 单个卡片读失败不影响整栏
        return null
      }
    })

    const cards = records.filter((card): card is CardRecord => card !== null)
    cards.sort(compareCards)
    res.json({ cards, roles: CARD_ROLE_PRESETS })
  } catch (error) {
    next(error)
  }
})

cardsRouter.post('/', async (req, res, next) => {
  const parsed = parseFields(req.body)
  if (!parsed.ok) {
    fail(res, parsed.status, parsed.code, parsed.message)
    return
  }

  try {
    if ((await countCards()) >= MAX_CARDS) {
      fail(res, 413, 'CARDS_FULL', `卡片数量已达上限 ${MAX_CARDS} 张`)
      return
    }
  } catch (error) {
    next(error)
    return
  }

  const fileName = `${sanitizeCardFile(parsed.fields.name)}.md`
  const absolute = resolve(config.cardsDir, fileName)

  try {
    // wx：存在就报错，绝不覆盖别人的卡片
    await writeFile(absolute, serializeCard(parsed.fields, parsed.body), {
      encoding: 'utf8',
      flag: 'wx',
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      fail(res, 409, 'CARD_EXISTS', `已有同名卡片「${parsed.fields.name}」，请换个名字`)
      return
    }
    next(error)
    return
  }

  const info = await stat(absolute)
  res.status(201).json({
    ok: true,
    card: toCardRecord(fileName, serializeCard(parsed.fields, parsed.body), info.mtime.toISOString()),
  })
})

/**
 * 编辑卡片。乐观锁与正文同一套规矩：expectedMtime 必填，不匹配就 409。
 * 写前先快照，快照失败即中止——没有退路的覆盖不该发生。
 */
cardsRouter.put('/:file', async (req, res, next) => {
  const file = req.params.file

  const parsed = parseFields(req.body)
  if (!parsed.ok) {
    fail(res, parsed.status, parsed.code, parsed.message)
    return
  }

  let absolute: string
  try {
    absolute = resolveCardPath(file)
  } catch (error) {
    if (sendCardError(res, error)) return
    next(error)
    return
  }

  const body = (req.body ?? {}) as Record<string, unknown>
  const expectedRaw = body.expectedMtime
  if (typeof expectedRaw !== 'string' || !expectedRaw.trim()) {
    fail(res, 400, 'EXPECTED_MTIME_REQUIRED', '缺少 expectedMtime，无法安全覆盖')
    return
  }
  const expectedMs = Date.parse(expectedRaw.trim())
  if (!Number.isFinite(expectedMs)) {
    fail(res, 400, 'INVALID_EXPECTED_MTIME', 'expectedMtime 不是合法时间')
    return
  }
  const force = body.force === true

  let before
  try {
    before = await stat(absolute)
  } catch {
    fail(res, 404, 'CARD_NOT_FOUND', '卡片不存在')
    return
  }
  if (!before.isFile()) {
    fail(res, 404, 'CARD_NOT_FOUND', '卡片不存在')
    return
  }

  // 1ms 容差：Windows 的 mtime 有亚毫秒位，序列化后会被截断
  if (!force && Math.abs(before.mtimeMs - expectedMs) >= 1) {
    res.status(409).json({
      error: { code: 'CARD_CONFLICT', message: '卡片已在别处修改，请确认是否覆盖' },
      currentMtime: before.mtime.toISOString(),
    })
    return
  }

  try {
    const beforeRaw = await readFile(absolute, 'utf8')
    const { data: beforeData, body: beforeBody } = splitFrontMatter(beforeRaw)

    /**
     * 只改章节关联时不占快照额度。
     * 关系是可重建的低价值数据，内容不是——点几下「＋本章」把 5 份正文快照挤没了，
     * 是那种一年后才会发现、发现时已经没救的损失。
     */
    const contentChanged =
      (beforeData.name ?? '').trim() !== parsed.fields.name ||
      (beforeData.role ?? '').trim() !== parsed.fields.role ||
      (beforeData.summary ?? '').trim() !== parsed.fields.summary ||
      (beforeData.status ?? '').trim() !== parsed.fields.status ||
      beforeBody.trim() !== parsed.body.trim()

    const snapshot = contentChanged ? await snapshotCard(file) : null
    const content = serializeCard(parsed.fields, parsed.body)

    // 快照后再校验一次，缩小"校验通过、rename 之前被外部改掉"的窗口
    const current = await stat(absolute)
    if (!force && Math.abs(current.mtimeMs - expectedMs) >= 1) {
      res.status(409).json({
        error: { code: 'CARD_CONFLICT', message: '卡片已在别处修改，请确认是否覆盖' },
        currentMtime: current.mtime.toISOString(),
      })
      return
    }

    await writeCardAtomic(absolute, content)
    const info = await stat(absolute)
    res.json({
      ok: true,
      card: toCardRecord(file, content, info.mtime.toISOString()),
      snapshot,
    })
  } catch (error) {
    if (sendCardError(res, error)) return
    next(error)
  }
})

/** 删除＝移入 .trash，不是物理删除。返回移到了哪里，界面上要说清楚。 */
cardsRouter.delete('/:file', async (req, res, next) => {
  const file = req.params.file
  try {
    resolveCardPath(file)
  } catch (error) {
    if (sendCardError(res, error)) return
    next(error)
    return
  }

  try {
    const trashedTo = await trashCard(file)
    res.json({ ok: true, trashedTo })
  } catch (error) {
    if (sendCardError(res, error)) return
    next(error)
  }
})
