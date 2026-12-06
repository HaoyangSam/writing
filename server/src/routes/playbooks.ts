import { Router, type Response } from 'express'
import { DeepseekError, assertConfigured, completeOnce } from '../services/deepseek'
import {
  PlaybookError,
  deletePlaybook,
  draftProblems,
  extractJsonObject,
  listPlaybooks,
  readPlaybook,
  sanitizePlaybook,
  savePlaybook,
  updatePlaybook,
} from '../services/playbooks'
import { buildPlaybookDraftMessages, type PlaybookDraftInput } from '../services/storyPrompts'
import { MAX_CONCURRENT, tryAcquireSlot } from '../services/limit'

export const playbooksRouter = Router()

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } })
}

function sendKnownError(res: Response, error: unknown): boolean {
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

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function parseDraftInput(raw: unknown): PlaybookDraftInput | { message: string } {
  const body = (raw ?? {}) as Record<string, unknown>
  const str = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : ''

  const genre = str(body.genre, 60)
  if (!genre) return { message: '题材不能为空' }

  const wantRole = str(body.wantRole, 200)
  if (!wantRole) return { message: '请先说说你想扮演什么样的人' }

  return {
    genre,
    tone: str(body.tone, 60) || '悬疑',
    players: clampInt(body.players, 2, 8, 4),
    durationMinutes: clampInt(body.durationMinutes, 15, 300, 60),
    wantRole,
    taboo: str(body.taboo, 400),
  }
}

playbooksRouter.get('/', async (_req, res, next) => {
  try {
    res.json({ playbooks: await listPlaybooks() })
  } catch (error) {
    next(error)
  }
})

/**
 * 生成草稿：只回给前端预览，**不写盘**。
 * 写 `studio/playbooks/` 的唯一入口是下面的 POST /（用户点「接受」之后）。
 */
playbooksRouter.post('/draft', async (req, res, next) => {
  const input = parseDraftInput(req.body)
  if ('message' in input) {
    fail(res, 400, 'INVALID_DRAFT_INPUT', input.message)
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
    const result = await completeOnce(buildPlaybookDraftMessages(input), {
      json: true,
      // 剧本是长 JSON：4–6 个角色加 3–5 幕场景很容易超过 4k tokens。
      // 额度给足，截断时单独报错，避免用户只看到一句“无法解析”。
      maxTokens: 7000,
      temperature: 0.7,
    })

    if (result.truncated) {
      fail(
        res,
        502,
        'AI_TRUNCATED',
        '剧本生成达到长度上限，JSON 被截断了。请减少人数或时长后重试，或直接再生成一版。',
      )
      return
    }

    const parsed = extractJsonObject(result.text)
    if (!parsed) {
      fail(
        res,
        502,
        'AI_BAD_OUTPUT',
        `模型没有返回可解析的 JSON（输出 ${result.text.length} 字）。请重试一次；若反复出现，把人数或时长调小。`,
      )
      return
    }

    const draft = sanitizePlaybook(parsed)
    const problems = draftProblems(draft)
    if (problems.length > 0) {
      fail(res, 502, 'AI_INCOMPLETE', `生成结果不完整（${problems.join('、')}），请重试一次`)
      return
    }

    res.json({ ok: true, draft, usage: result.usage })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  } finally {
    release()
  }
})

playbooksRouter.post('/', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const payload = body.playbook ?? body

  try {
    const saved = await savePlaybook(payload)
    res.status(201).json({ ok: true, playbook: saved })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

playbooksRouter.put('/:id', async (req, res, next) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const payload = body.playbook ?? body

  try {
    const result = await updatePlaybook(req.params.id, payload)
    res.json({ ok: true, ...result })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

playbooksRouter.get('/:id', async (req, res, next) => {
  try {
    res.json({ ok: true, playbook: await readPlaybook(req.params.id) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})

/** 删除＝移入 studio/playbooks/.trash/，不物理删除。 */
playbooksRouter.delete('/:id', async (req, res, next) => {
  try {
    res.json({ ok: true, trashedTo: await deletePlaybook(req.params.id) })
  } catch (error) {
    if (sendKnownError(res, error)) return
    next(error)
  }
})
