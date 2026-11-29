import { Router, type Response } from 'express'
import { readdir, readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config, hasApiKey } from '../config'
import { parseChapterRefs } from '../services/cards'
import { isValidMdName } from '../services/fileNames'
import {
  MAX_PENDING_JOBS,
  cancelJob,
  createJob,
  listJobs,
  pendingJobCount,
} from '../services/jobs'

export const jobsRouter = Router()

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } })
}

/** 本章挂了哪些卡：读全库卡片，只留 chapters 命中这一章的。 */
async function cardsForChapter(file: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(config.cardsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const hits: string[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
    try {
      const raw = await readFile(resolve(config.cardsDir, entry.name), 'utf8')
      if (parseChapterRefs(raw).includes(file)) hits.push(entry.name)
    } catch {
      // 单张卡读坏了不该让整个入口瘫掉
    }
  }
  return hits
}

jobsRouter.get('/', async (_req, res) => {
  try {
    res.json({ jobs: await listJobs(50) })
  } catch (error) {
    fail(res, 500, 'JOBS_UNAVAILABLE', error instanceof Error ? error.message : '任务列表读取失败')
  }
})

jobsRouter.post('/', async (req, res) => {
  const body = req.body as { file?: unknown } | undefined
  const file = typeof body?.file === 'string' ? body.file : ''

  if (!isValidMdName(file)) {
    fail(res, 400, 'INVALID_NAME', '正文文件名不合法')
    return
  }

  if (!hasApiKey()) {
    fail(res, 503, 'NO_API_KEY', '服务端未配置 DEEPSEEK_API_KEY，推演舱无法工作')
    return
  }

  try {
    const info = await stat(resolve(config.workspaceDir, file)).catch(() => null)
    if (!info?.isFile()) {
      fail(res, 404, 'FILE_NOT_FOUND', '这一章的正文不存在')
      return
    }
  } catch {
    fail(res, 404, 'FILE_NOT_FOUND', '这一章的正文不存在')
    return
  }

  try {
    if ((await pendingJobCount()) >= MAX_PENDING_JOBS) {
      fail(res, 429, 'JOB_QUEUE_FULL', `已有 ${MAX_PENDING_JOBS} 个任务在排队，等它们跑完再提`)
      return
    }

    const cards = await cardsForChapter(file)
    if (cards.length === 0) {
      fail(
        res,
        400,
        'NO_CARDS',
        '这一章还没有关联卡片。先到「卡片流」把本章的人物挂到这一章，再来推演。',
      )
      return
    }

    const job = await createJob({ file, cards })
    res.status(201).json({ job })
  } catch (error) {
    fail(res, 500, 'JOB_CREATE_FAILED', error instanceof Error ? error.message : '任务创建失败')
  }
})

jobsRouter.post('/:id/cancel', async (req, res) => {
  const id = typeof req.params.id === 'string' ? req.params.id : ''
  if (!/^job_\d{8}_\d{6}_[a-z0-9]{4}$/.test(id)) {
    fail(res, 404, 'JOB_NOT_FOUND', '任务不存在')
    return
  }

  try {
    const result = await cancelJob(id)
    if (result.outcome === 'not_found') {
      fail(res, 404, 'JOB_NOT_FOUND', '任务不存在')
      return
    }
    if (result.outcome === 'not_cancellable') {
      fail(res, 409, 'JOB_NOT_CANCELLABLE', `任务已经${result.job.status === 'done' ? '完成' : '结束'}，无法取消`)
      return
    }
    res.json({ ok: true, job: result.job })
  } catch (error) {
    fail(res, 500, 'JOB_CANCEL_FAILED', error instanceof Error ? error.message : '取消失败')
  }
})
