import { Router, type Response } from 'express'
import { DeepseekError, assertConfigured } from '../services/deepseek'
import { PlaybookError } from '../services/playbooks'
import {
  SessionError,
  actOnSession,
  createSession,
  deleteSession,
  extractSessionCards,
  getSession,
  listSessions,
  readSessionTranscript,
  rollbackSession,
} from '../services/sessions'
import { MAX_CONCURRENT, tryAcquireSlot } from '../services/limit'

export const sessionsRouter = Router()

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
}

function sendKnownError(res: Response, error: unknown): boolean {
  if (error instanceof SessionError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } })
    return true
  }
  if (error instanceof PlaybookError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } })
    return true
  }
  if (error instanceof DeepseekError) {
    const status = error.code === 'NO_API_KEY' ? 503 : error.code === 'RATE_LIMITED' ? 429 : 502
    res.status(status).json({ error: { code: error.code, message: error.message } })
    return true
  }
  return false
}

sessionsRouter.get('/', async (_req, res, next) => {
  try {
    res.json({ sessions: await listSessions() })
  } catch (error) {
    next(error)
  }
})

/** 开局：选定 playbook 与玩家角色，状态从第一个场景开始。 */
sessionsRouter.post('/', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const playbookId = typeof body.playbookId === 'string' ? body.playbookId.trim() : ''
  if (!playbookId) {
    fail(res, 400, 'MISSING_PLAYBOOK', '缺少 playbookId')
    return
  }
  const castId = typeof body.castId === 'string' ? body.castId.trim() : undefined
  const playerName = typeof body.playerName === 'string' ? body.playerName.trim() : undefined

  try {
    const result = await createSession(playbookId, castId, playerName)
    res.status(201).json({ ok: true, ...result })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

sessionsRouter.get('/:id', async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await getSession(req.params.id)) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

/** 一回合：主持人裁决 + 状态补丁。补丁在服务端白名单校验后才合并。 */
sessionsRouter.post('/:id/act', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const action = typeof body.action === 'string' ? body.action : ''
  if (!action.trim()) {
    fail(res, 400, 'EMPTY_ACTION', '行动不能为空')
    return
  }

  try {
    assertConfigured()
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    fail(res, 429, 'BUSY', `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`)
    return
  }

  try {
    const result = await actOnSession(req.params.id, action)
    res.json({ ok: true, session: result.session, playbook: result.playbook, event: result.event })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  } finally {
    release()
  }
})

/**
 * 从本局逐字稿提炼设定卡草稿：只返回草稿，**不写 studio/cards/**。
 * 真正入库仍由前端逐张调用 POST /api/cards，玩家勾选与编辑不可绕过。
 */
sessionsRouter.post('/:id/extract', async (req, res, next) => {
  try {
    assertConfigured()
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    fail(res, 429, 'BUSY', `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`)
    return
  }

  try {
    const result = await extractSessionCards(req.params.id)
    res.json({ ok: true, ...result })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  } finally {
    release()
  }
})

/** 回滚上一回合：恢复 stateBefore，并删掉 events.jsonl 的最后一行。 */
sessionsRouter.post('/:id/rollback', async (req, res, next) => {
  try {
    res.json({ ok: true, ...(await rollbackSession(req.params.id)) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

sessionsRouter.get('/:id/transcript', async (req, res, next) => {
  try {
    res.json({ ok: true, content: await readSessionTranscript(req.params.id) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

/** 删除一局记录＝移入 studio/sessions/.trash/，剧本与卡片不受影响。 */
sessionsRouter.delete('/:id', async (req, res, next) => {
  try {
    res.json({ ok: true, trashedTo: await deleteSession(req.params.id) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})
