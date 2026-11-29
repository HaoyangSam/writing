import { Router } from 'express'
import { DeepseekError, assertConfigured, streamRewrite } from '../services/deepseek'
import { DEFAULT_WORK_MODE, isWorkMode } from '../services/prompts'

export const aiRouter = Router()

const MAX_SELECTION = 20000
const MAX_INSTRUCTION = 2000
const MAX_FILE_LABEL = 120
const HEARTBEAT_MS = 15000

aiRouter.post('/generate', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>

  const selection = typeof body.selection === 'string' ? body.selection : ''
  if (!selection.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_SELECTION', message: '请先选中要处理的文本' } })
    return
  }
  if (selection.length > MAX_SELECTION) {
    res.status(413).json({ error: { code: 'SELECTION_TOO_LARGE', message: '选区超过 20000 字符' } })
    return
  }

  const before = typeof body.before === 'string' ? body.before : ''
  const after = typeof body.after === 'string' ? body.after : ''
  const instruction = typeof body.instruction === 'string' ? body.instruction.slice(0, MAX_INSTRUCTION) : ''
  const file = typeof body.file === 'string' ? body.file.slice(0, MAX_FILE_LABEL) : ''

  // 模式是契约参数：缺省按文学重构处理，显式传了不认识的值就报错，不做静默降级。
  if (body.mode !== undefined && body.mode !== null && !isWorkMode(body.mode)) {
    res.status(400).json({ error: { code: 'INVALID_MODE', message: '未知的工作模式' } })
    return
  }
  const mode = isWorkMode(body.mode) ? body.mode : DEFAULT_WORK_MODE

  // Key 缺失属于“可预期错误”，在建立流之前用 503 JSON 返回，前端更容易处理。
  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()

  const controller = new AbortController()
  let closed = false

  // 用 res 的 close 判断客户端提前断开；writableEnded 为 true 时是正常结束。
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true
      controller.abort()
    }
  })

  const send = (payload: Record<string, unknown>) => {
    if (!closed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n')
  }, HEARTBEAT_MS)

  try {
    for await (const chunk of streamRewrite(
      { mode, selection, before, after, instruction, file },
      controller.signal,
    )) {
      if (chunk.type === 'delta') {
        send({ type: 'delta', text: chunk.text })
      } else if (chunk.type === 'truncated') {
        send({ type: 'truncated' })
      }
    }
    send({ type: 'done' })
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('生成失败，请稍后重试')
    // 流已开始，只能通过 SSE 帧把错误交给前端；后端本身不会因此崩溃。
    if (res.headersSent) {
      send({ type: 'error', code: err.code, message: err.message })
    } else {
      res.status(502).json({ error: { code: err.code, message: err.message } })
      return
    }
  } finally {
    clearInterval(heartbeat)
    if (!closed) res.end()
  }
})
