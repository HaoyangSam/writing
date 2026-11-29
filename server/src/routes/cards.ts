import { Router, type Response } from 'express'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from '../config'
import {
  CARD_ROLE_PRESETS,
  MAX_CARD_BODY,
  MAX_CARD_FILE_BYTES,
  MAX_CARD_NAME,
  MAX_CARD_ROLE,
  MAX_CARD_STATUS,
  MAX_CARD_SUMMARY,
  MAX_CARDS,
  compareCards,
  sanitizeCardFile,
  serializeCard,
  toCardRecord,
  type CardFields,
  type CardRecord,
} from '../services/cards'

export const cardsRouter = Router()

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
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

    const cards: CardRecord[] = []
    for (const name of names) {
      const absolute = resolve(config.cardsDir, name)
      try {
        const info = await stat(absolute)
        if (info.size > MAX_CARD_FILE_BYTES) {
          cards.push({
            file: name,
            name: name.replace(/\.md$/i, ''),
            role: '',
            summary: '（文件超过 256KB，未解析）',
            status: '',
            body: '',
            bodyChars: 0,
            mtime: info.mtime.toISOString(),
          })
          continue
        }
        const raw = await readFile(absolute, 'utf8')
        cards.push(toCardRecord(name, raw, info.mtime.toISOString()))
      } catch {
        // 单个卡片读失败不影响整栏
      }
    }

    cards.sort(compareCards)
    res.json({ cards, roles: CARD_ROLE_PRESETS })
  } catch (error) {
    next(error)
  }
})

cardsRouter.post('/', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

  const name = str(body.name)
  if (!name) {
    fail(res, 400, 'INVALID_CARD', '卡片名称不能为空')
    return
  }
  if (name.length > MAX_CARD_NAME) {
    fail(res, 400, 'INVALID_CARD', `卡片名称超过 ${MAX_CARD_NAME} 字`)
    return
  }

  const summary = str(body.summary)
  if (!summary) {
    fail(res, 400, 'INVALID_CARD', '一句话设定不能为空')
    return
  }

  const role = str(body.role).slice(0, MAX_CARD_ROLE)
  const status = str(body.status).slice(0, MAX_CARD_STATUS)
  const rawBody = typeof body.body === 'string' ? body.body : ''
  if (rawBody.length > MAX_CARD_BODY) {
    fail(res, 413, 'CARD_TOO_LARGE', `卡片正文超过 ${MAX_CARD_BODY} 字符`)
    return
  }

  const fields: CardFields = {
    name,
    role,
    summary: summary.slice(0, MAX_CARD_SUMMARY),
    status,
  }

  const fileName = `${sanitizeCardFile(name)}.md`
  const absolute = resolve(config.cardsDir, fileName)

  try {
    // wx：存在就报错，绝不覆盖别人的卡片
    await writeFile(absolute, serializeCard(fields, rawBody), { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      fail(res, 409, 'CARD_EXISTS', `已有同名卡片「${name}」，请换个名字`)
      return
    }
    next(error)
    return
  }

  const info = await stat(absolute)
  res.status(201).json({
    ok: true,
    card: toCardRecord(fileName, serializeCard(fields, rawBody), info.mtime.toISOString()),
  })
})
