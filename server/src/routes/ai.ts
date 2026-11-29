import { Router } from 'express'
import { DeepseekError, assertConfigured, streamRewrite } from '../services/deepseek'
import {
  DEFAULT_WORK_MODE,
  MAX_PROMPT_CARDS,
  isWorkMode,
  type CardPromptInput,
} from '../services/prompts'
import { openSse } from '../services/sse'
import { MAX_CONCURRENT, tryAcquireSlot } from '../services/limit'

export const aiRouter = Router()

const MAX_SELECTION = 20000
const MAX_INSTRUCTION = 2000
const MAX_FILE_LABEL = 120

/**
 * 卡片由前端传内容，不由后端按 id 读文件：AI 链路保持零文件读取，
 * 而且生成时用的设定必须与界面上看到的那几张完全一致。
 */
function parseCards(raw: unknown): CardPromptInput[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) return null
  if (raw.length > MAX_PROMPT_CARDS) return null

  const cards: CardPromptInput[] = []
  for (const item of raw) {
    const card = (item ?? {}) as Record<string, unknown>
    const name = typeof card.name === 'string' ? card.name.trim() : ''
    const summary = typeof card.summary === 'string' ? card.summary.trim() : ''
    const role = typeof card.role === 'string' ? card.role.trim() : ''
    if (!name || !summary) return null
    cards.push({ name, role, summary })
  }
  return cards
}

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

  const cards = parseCards(body.cards)
  if (cards === null) {
    res.status(400).json({
      error: {
        code: 'INVALID_CARDS',
        message: `卡片最多 ${MAX_PROMPT_CARDS} 张，且每张都要有名称与一句话设定`,
      },
    })
    return
  }

  // Key 缺失属于“可预期错误”，在建立流之前用 503 JSON 返回，前端更容易处理。
  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  // 闸门放在全部校验之后：参数错了不该占并发名额。
  // 满了直接拒绝，不排队——SSE 挂在队列里空转比说「稍等」更糟。
  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    res.status(429).json({
      error: {
        code: 'BUSY',
        message: `当前已有 ${MAX_CONCURRENT} 个生成任务在跑，请等几秒再试`,
      },
    })
    return
  }

  const channel = openSse(res)

  try {
    for await (const chunk of streamRewrite(
      { mode, selection, before, after, instruction, file, cards },
      channel.signal,
    )) {
      if (chunk.type === 'delta') {
        channel.send({ type: 'delta', text: chunk.text })
      } else if (chunk.type === 'truncated') {
        channel.send({ type: 'truncated' })
      } else if (chunk.type === 'usage') {
        channel.send({
          type: 'usage',
          promptTokens: chunk.promptTokens,
          completionTokens: chunk.completionTokens,
          cacheHitTokens: chunk.cacheHitTokens,
          cacheMissTokens: chunk.cacheMissTokens,
        })
      }
    }
    channel.send({ type: 'done' })
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('生成失败，请稍后重试')
    // 流已开始，只能通过 SSE 帧把错误交给前端；后端本身不会因此崩溃。
    if (res.headersSent) {
      channel.send({ type: 'error', code: err.code, message: err.message })
    } else {
      res.status(502).json({ error: { code: err.code, message: err.message } })
      return
    }
  } finally {
    channel.end()
    release()
  }
})
