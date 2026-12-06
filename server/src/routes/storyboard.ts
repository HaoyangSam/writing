import { Router } from 'express'
import { StoryboardError, readStoryboard, saveStoryboard } from '../services/storyboard'

export const storyboardRouter = Router()

/** 故事板：人物来自卡片，关系与位置存在 studio/storyboard.json。 */
storyboardRouter.get('/', async (_req, res, next) => {
  try {
    const result = await readStoryboard()
    // 与前端 StoryboardResponse 对齐：关系与位置平铺，missing/warning 作为附加提示。
    res.json({ ...result.data, missing: result.missing, warning: result.warning })
  } catch (error) {
    next(error)
  }
})

storyboardRouter.put('/', async (req, res, next) => {
  try {
    const result = await saveStoryboard(req.body)
    res.json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof StoryboardError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    next(error)
  }
})
