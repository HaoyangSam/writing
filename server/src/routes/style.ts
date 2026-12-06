import { Router } from 'express'
import {
  StyleError,
  getStyleBudget,
  getStyleContext,
  listStyleProfiles,
  setActiveProfile,
} from '../services/style'

export const styleRouter = Router()

/** 预览后端实际会注入的文本，便于排查“为什么风格没生效”。 */
styleRouter.get('/', (_req, res) => {
  const ctx = getStyleContext()
  res.json({
    enabled: Boolean(ctx),
    maxChars: getStyleBudget(),
    chars: ctx?.chars ?? 0,
    truncated: ctx?.truncated ?? false,
    source: ctx?.source ?? null,
    files: ctx?.files ?? [],
    profile: ctx?.profile ?? 'default',
    profileFallback: ctx?.profileFallback ?? false,
    text: ctx?.text ?? '',
  })
})

/** 文风列表：默认文风 + style-profiles 下每个可用目录。 */
styleRouter.get('/profiles', (_req, res) => {
  res.json(listStyleProfiles())
})

/** 切换文风：只写 studio/style.json，下一次生成立即生效。 */
styleRouter.put('/active', (req, res, next) => {
  const id = typeof req.body?.id === 'string' ? req.body.id : ''
  try {
    setActiveProfile(id)
    res.json({ ok: true, ...listStyleProfiles() })
  } catch (error) {
    if (error instanceof StyleError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    next(error)
  }
})
