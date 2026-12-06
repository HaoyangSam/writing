import express, { type NextFunction, type Request, type Response } from 'express'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { config, ensureStudioDir, ensureWorkspaceDir, hasApiKey } from './config'
import { aiRouter } from './routes/ai'
import { basicRouter } from './routes/basic'
import { cardsRouter } from './routes/cards'
import { chatRouter } from './routes/chat'
import { demoRouter } from './routes/demo'
import { filesRouter } from './routes/files'
import { inboxRouter } from './routes/inbox'
import { jobsRouter } from './routes/jobs'
import { outlineRouter } from './routes/outline'
import { playbooksRouter } from './routes/playbooks'
import { sessionsRouter } from './routes/sessions'
import { storyboardRouter } from './routes/storyboard'
import { styleRouter } from './routes/style'
import { getStyleContext } from './services/style'
import { kickRunner, recoverJobs } from './services/jobs'

try {
  ensureWorkspaceDir()
  ensureStudioDir()
} catch (error) {
  console.error(`[server] 无法创建正文目录：${config.workspaceDir}`)
  console.error(error)
  process.exit(1)
}

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '8mb' }))

// 注意：这里不启用 CORS。dev 阶段前端经 Vite proxy 同源访问；
// 生产阶段由本服务托管 web/dist，同样同源。未来套壳时再按白名单定向放开，
// 而不是现在就把本地 API 暴露给任意网页。
app.get('/api/health', (_req, res) => {
  const style = getStyleContext()
  res.json({
    ok: true,
    model: config.deepseek.model,
    // 前端靠它决定「深度思考」开关是否可点：没配思考模型就别给一个按了会报错的按钮
    thinkingModel: config.deepseek.thinkingModel,
    jobThinking: config.deepseek.jobThinking,
    hasApiKey: hasApiKey(),
    style: style
      ? { chars: style.chars, source: style.source, truncated: style.truncated }
      : null,
  })
})

app.use('/api/basic', basicRouter)
app.use('/api/files', filesRouter)
app.use('/api/outline', outlineRouter)
app.use('/api/cards', cardsRouter)
app.use('/api/demo', demoRouter)
app.use('/api/jobs', jobsRouter)
app.use('/api/inbox', inboxRouter)
app.use('/api/playbooks', playbooksRouter)
app.use('/api/sessions', sessionsRouter)
app.use('/api/storyboard', storyboardRouter)
app.use('/api/ai/chat', chatRouter)
app.use('/api/ai', aiRouter)
app.use('/api/style', styleRouter)

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } })
})

// 只有构建产物存在时才托管静态页面，开发阶段交给 Vite。
const indexHtml = join(config.webDistDir, 'index.html')
if (existsSync(indexHtml)) {
  app.use(express.static(config.webDistDir))
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) {
      next()
      return
    }
    res.sendFile(indexHtml, (error) => {
      if (error) next(error)
    })
  })
}

app.use((_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: '资源不存在' } })
})

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return

  const errType = (error as { type?: string } | null)?.type
  if (errType === 'entity.too.large') {
    res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' } })
    return
  }

  const isBadJson = errType === 'entity.parse.failed'
  console.error('[server] 未处理异常:', error)
  res.status(isBadJson ? 400 : 500).json({
    error: {
      code: isBadJson ? 'INVALID_JSON' : 'INTERNAL_ERROR',
      message: isBadJson ? '请求体不是合法的 JSON' : error instanceof Error ? error.message : '服务器内部错误',
    },
  })
})

const server = app.listen(config.port, config.host, () => {
  console.log('')
  console.log('[server] writing-workbench V3 后端已启动')
  console.log(`  地址  http://${config.host}:${config.port}`)
  console.log(`  模型  ${config.deepseek.model}`)
  console.log(`  正文  ${config.workspaceDir}`)
  const style = getStyleContext()
  console.log(
    `  风格  ${
      style
        ? `${style.chars} 字符（${style.source}${style.truncated ? '，已截断' : ''}）`
        : '未加载（使用基础提示词）'
    }`,
  )
  console.log(`  Key   ${hasApiKey() ? '已配置' : '未配置（生成接口将返回 503）'}`)
  console.log('')

  // 先纠正上一个进程留下的「运行中」，再放行队列：
  // 顺序反了会出现「旧任务还是 running，新任务已经开跑」的叠加态。
  void recoverJobs()
    .then((result) => {
      if (result.interrupted > 0) {
        console.log(`[jobs] ${result.interrupted} 个上次中断的任务已标记为「已中断」`)
      }
      if (result.queued > 0) {
        console.log(`[jobs] 继续排队中的任务 ${result.queued} 个`)
      }
      kickRunner()
    })
    .catch((error) => {
      console.error('[jobs] 启动恢复失败:', error)
      kickRunner()
    })
})

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[server] 端口 ${config.port} 已被占用。请关闭占用进程，或在 server/.env 中修改 SERVER_PORT。`)
  } else {
    console.error('[server] 启动失败:', error)
  }
  process.exit(1)
})

const shutdown = (signal: string) => {
  console.log(`[server] 收到 ${signal}，正在关闭……`)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
