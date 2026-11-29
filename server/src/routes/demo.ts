import { Router } from 'express'
import { clearDemo, loadDemo, readDemoStatus } from '../services/demo'

export const demoRouter = Router()

demoRouter.get('/', async (_req, res, next) => {
  try {
    res.json(await readDemoStatus())
  } catch (error) {
    next(error)
  }
})

demoRouter.post('/load', async (_req, res, next) => {
  try {
    // 服务端也守一道：前端把按钮藏了不算数，空书架才是示例的唯一入口
    const status = await readDemoStatus()
    if (!status.workspaceEmpty) {
      res.status(409).json({
        error: { code: 'DEMO_NOT_EMPTY', message: 'workspace 里已经有正文了，示例只在空书架时提供' },
      })
      return
    }
    res.status(201).json({ ok: true, ...(await loadDemo()) })
  } catch (error) {
    next(error)
  }
})

demoRouter.post('/clear', async (_req, res, next) => {
  try {
    res.json({ ok: true, ...(await clearDemo()) })
  } catch (error) {
    next(error)
  }
})
