import { Router, type Response } from 'express'
import { listBasicDemos, startBasicDemo } from '../services/basicDemos'
import { PlaybookError } from '../services/playbooks'
import { SessionError } from '../services/sessions'

/**
 * 基础版专用接口。
 *
 * 只做两件事：列出内置故事；用户点「开始这一局」后把剧本落盘并开会话。
 * 不提供生成、编辑与删除——那些属于专业版。
 */
export const basicRouter = Router()

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
}

basicRouter.get('/demos', (_req, res, next) => {
  try {
    res.json({ demos: listBasicDemos() })
  } catch (error) {
    next(error)
  }
})

basicRouter.post('/demos/:id/start', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const castId = typeof body.castId === 'string' ? body.castId.trim() : undefined
  const playerName = typeof body.playerName === 'string' ? body.playerName.trim() : undefined

  try {
    const result = await startBasicDemo(req.params.id, castId, playerName)
    res.status(201).json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof SessionError || error instanceof PlaybookError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    if (error instanceof Error && error.message === '这个内置故事不存在') {
      fail(res, 404, 'DEMO_NOT_FOUND', error.message)
      return
    }
    next(error)
  }
})
