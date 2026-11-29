import { Router, type Response } from 'express'
import { archiveInbox, listInbox, readInbox } from '../services/inbox'

export const inboxRouter = Router()

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

inboxRouter.get('/', async (_req, res) => {
  try {
    res.json({ items: await listInbox(100) })
  } catch (error) {
    fail(res, 500, 'INBOX_UNAVAILABLE', error instanceof Error ? error.message : '待审区读取失败')
  }
})

inboxRouter.get('/:name', async (req, res) => {
  const name = typeof req.params.name === 'string' ? req.params.name : ''
  try {
    const { item, content } = await readInbox(name)
    res.json({ item, content })
  } catch (error) {
    const message = error instanceof Error ? error.message : '报告读取失败'
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      fail(res, 404, 'INBOX_NOT_FOUND', '这份报告已经不在了')
      return
    }
    if (message.includes('不合法')) {
      fail(res, 400, 'INVALID_NAME', message)
      return
    }
    if (message.includes('256KB')) {
      fail(res, 413, 'INBOX_TOO_LARGE', message)
      return
    }
    fail(res, 500, 'INBOX_UNAVAILABLE', message)
  }
})

inboxRouter.post('/:name/archive', async (req, res) => {
  const name = typeof req.params.name === 'string' ? req.params.name : ''
  try {
    const { archivedTo } = await archiveInbox(name)
    res.json({ ok: true, archivedTo })
  } catch (error) {
    const message = error instanceof Error ? error.message : '归档失败'
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || message.includes('不存在')) {
      fail(res, 404, 'INBOX_NOT_FOUND', '这份报告已经不在了')
      return
    }
    if (message.includes('不合法')) {
      fail(res, 400, 'INVALID_NAME', message)
      return
    }
    fail(res, 500, 'INBOX_ARCHIVE_FAILED', message)
  }
})
