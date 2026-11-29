import { Router } from 'express'
import { getStyleBudget, getStyleContext } from '../services/style'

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
    text: ctx?.text ?? '',
  })
})
