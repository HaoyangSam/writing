import { Router, type Response } from 'express'
import { archiveInbox, InboxError, listInbox, readInbox } from '../services/inbox'

export const inboxRouter = Router()

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

/**
 * 把待审区的可预期失败映射成 HTTP 状态码。
 * 走 code 而不是 message.includes(...)：改一句文案不该让 400 变成 500。
 */
function failFromInbox(res: Response, error: unknown): boolean {
  if (!(error instanceof InboxError)) return false
  if (error.code === 'INVALID_NAME') fail(res, 400, 'INVALID_NAME', error.message)
  else if (error.code === 'TOO_LARGE') fail(res, 413, 'INBOX_TOO_LARGE', error.message)
  else fail(res, 404, 'INBOX_NOT_FOUND', '这份报告已经不在了')
  return true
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
    if (failFromInbox(res, error)) return
    const message = error instanceof Error ? error.message : '报告读取失败'
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      fail(res, 404, 'INBOX_NOT_FOUND', '这份报告已经不在了')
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
    if (failFromInbox(res, error)) return
    const message = error instanceof Error ? error.message : '归档失败'
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      fail(res, 404, 'INBOX_NOT_FOUND', '这份报告已经不在了')
      return
    }
    fail(res, 500, 'INBOX_ARCHIVE_FAILED', message)
  }
})
