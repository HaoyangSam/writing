import { Router } from 'express'
import {
  DeepseekError,
  assertConfigured,
  streamExpand,
  streamRewrite,
} from '../services/deepseek'
import { CardExtractError, extractCardFields } from '../services/cardExtract'
import { CardDetectError, detectNewEntities } from '../services/cardDetect'
import { CardStatusSuggestError, suggestStatusUpdates } from '../services/cardStatusSuggest'
import { extractSummary, runConsistencyCheck, type CheckCard } from '../services/deduction'
import { MAX_PROMPT_CARDS, parseCardPromptInput } from '../services/prompts'
import { openSse } from '../services/sse'
import { MAX_CONCURRENT, tryAcquireSlot } from '../services/limit'

export const aiRouter = Router()

const MAX_SELECTION = 20000
const MAX_INSTRUCTION = 2000
const MAX_FILE_LABEL = 120
const MAX_EXPAND_CONTEXT = 6000

/**
 * 卡片由前端传内容，不由后端按 id 读文件：AI 链路保持零文件读取，
 * 而且生成时用的设定必须与界面上看到的那几张完全一致。
 * 校验逻辑在 services/prompts.ts，探讨链路共用同一份。
 */

/** 正文生成不开放深度思考：思考内容一旦混进候选区，就是「脏稿」的源头。 */
function rejectThinking(raw: unknown): { code: string; message: string } | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'boolean') return { code: 'INVALID_THINKING', message: 'thinking 只能是布尔值' }
  if (raw === true) {
    return {
      code: 'THINKING_NOT_ALLOWED',
      message: '正文生成不开放深度思考：要推理去探讨区或推演舱，候选区只收最终正文。',
    }
  }
  return null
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

  const thinkingError = rejectThinking(body.thinking)
  if (thinkingError) {
    res.status(400).json({ error: thinkingError })
    return
  }

  const cards = parseCardPromptInput(body.cards)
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
      { selection, before, after, instruction, file, cards },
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
          reasoningTokens: chunk.reasoningTokens,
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

/**
 * 故事板「写一段」：把人物、关系与讨论扩成剧情草稿。
 * 与 /generate 的区别：不替换选区，也不要求选区存在；产物只回到前端文本框，
 * 由用户自己决定改不改、追加到哪一章。AI 仍然不写任何文件。
 */
aiRouter.post('/expand', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>

  const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : ''
  if (!instruction) {
    res.status(400).json({ error: { code: 'EMPTY_INSTRUCTION', message: '请先写下这段剧情要发生什么' } })
    return
  }
  if (instruction.length > MAX_INSTRUCTION) {
    res.status(413).json({ error: { code: 'INSTRUCTION_TOO_LARGE', message: '剧情说明超过 2000 字符' } })
    return
  }

  const context = typeof body.context === 'string' ? body.context.slice(-MAX_EXPAND_CONTEXT) : ''

  const thinkingError = rejectThinking(body.thinking)
  if (thinkingError) {
    res.status(400).json({ error: thinkingError })
    return
  }

  const cards = parseCardPromptInput(body.cards)
  if (cards === null) {
    res.status(400).json({
      error: {
        code: 'INVALID_CARDS',
        message: `卡片最多 ${MAX_PROMPT_CARDS} 张，且每张都要有名称与一句话设定`,
      },
    })
    return
  }

  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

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
    for await (const chunk of streamExpand({ instruction, context, cards }, channel.signal)) {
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
          reasoningTokens: chunk.reasoningTokens,
        })
      }
    }
    channel.send({ type: 'done' })
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('生成失败，请稍后重试')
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

/**
 * 把探讨区聊出的一段描述拆成卡片字段建议：只返回建议，**不写 studio/cards/**。
 * 真正入库仍由作者在 CardForm 里核对后走 POST /api/cards；失败时前端静默回退规则预填。
 */
aiRouter.post('/extract-card', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const raw = typeof body.raw === 'string' ? body.raw : ''
  if (!raw.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_RAW', message: '没有可拆解的内容' } })
    return
  }
  const source = body.source === 'fragment' || body.source === 'reply' ? body.source : 'fragment'
  const lastUserText = typeof body.lastUserText === 'string' ? body.lastUserText : ''

  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    res.status(429).json({
      error: {
        code: 'BUSY',
        message: `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`,
      },
    })
    return
  }

  try {
    const result = await extractCardFields({ raw, source, lastUserText })
    res.json({ ok: true, card: result.card, usage: result.usage })
  } catch (error) {
    if (error instanceof CardExtractError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    const err = error instanceof DeepseekError ? error : new DeepseekError('拆解失败，请稍后重试')
    res.status(502).json({ error: { code: err.code, message: err.message } })
  } finally {
    release()
  }
})

/**
 * 生成候选的即时一致性核对：把刚生成的这段文字，和这次带进生成的设定卡对一遍，
 * 找出正文与卡片设定直接打架的地方。复用推演舱同一套审校 prompt，只是粒度从
 * 「整章＋本章全部卡」缩小到「候选段＋本次带入的卡」，从后台任务改成即时同步。
 * 不写正文、不写卡片，只返回一份给人看的报告；失败由前端静默跳过，不阻塞接受。
 */
aiRouter.post('/check-candidate', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const content = typeof body.content === 'string' ? body.content : ''
  if (!content.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_CONTENT', message: '没有可核对的内容' } })
    return
  }

  const rawCards = Array.isArray(body.cards) ? body.cards : []
  const cards: CheckCard[] = []
  for (const item of rawCards) {
    if (cards.length >= MAX_PROMPT_CARDS) break
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    const summary = typeof item?.summary === 'string' ? item.summary.trim() : ''
    if (!name || !summary) continue
    cards.push({
      file: typeof item?.file === 'string' ? item.file : '',
      name,
      role: typeof item?.role === 'string' ? item.role : '',
      summary,
      body: '',
    })
  }
  if (cards.length === 0) {
    res.status(400).json({ error: { code: 'NO_CARDS', message: '没有可核对的设定卡片' } })
    return
  }

  const file = typeof body.file === 'string' ? body.file : ''

  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    res.status(429).json({
      error: {
        code: 'BUSY',
        message: `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`,
      },
    })
    return
  }

  try {
    const result = await runConsistencyCheck({ file, content, cards })
    res.json({ ok: true, text: result.text, summary: extractSummary(result.text), usage: result.usage })
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('核对失败，请稍后重试')
    res.status(502).json({ error: { code: err.code, message: err.message } })
  } finally {
    release()
  }
})

/**
 * 生成候选的新实体检测：扫这段刚生成的正文，找出值得建卡、但还没建卡的人物/设定，
 * 返回每张卡的建议字段。只给建议，不写卡——作者点「存为卡片」后才走 POST /api/cards。
 * 与一致性核对（check-candidate）并行触发，各占一个并发槽；失败由前端静默跳过。
 */
aiRouter.post('/detect-new-entities', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const content = typeof body.content === 'string' ? body.content : ''
  if (!content.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_CONTENT', message: '没有可扫描的内容' } })
    return
  }

  const rawNames = Array.isArray(body.existingNames) ? body.existingNames : []
  const existingNames: string[] = []
  for (const item of rawNames) {
    if (typeof item === 'string' && item.trim()) existingNames.push(item.trim())
  }

  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    res.status(429).json({
      error: {
        code: 'BUSY',
        message: `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`,
      },
    })
    return
  }

  try {
    const result = await detectNewEntities({ content, existingNames })
    res.json({ ok: true, entities: result.entities, usage: result.usage })
  } catch (error) {
    if (error instanceof CardDetectError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    const err = error instanceof DeepseekError ? error : new DeepseekError('扫描失败，请稍后重试')
    res.status(502).json({ error: { code: err.code, message: err.message } })
  } finally {
    release()
  }
})

/**
 * 生成候选的状态更新建议：拿这段正文 × 本次带入的卡（含当前 status），判断哪些卡的
 * 状态字段跟不上剧情了，给出更新建议。只给建议，不写卡——作者点「更新」后在 CardForm
 * 核对，才走 PUT /api/cards/:file。与一致性核对串行（共用一个并发槽窗口），避免 B1+B2+B3
 * 同时占满 MAX_CONCURRENT=2；失败由前端静默跳过。
 */
aiRouter.post('/suggest-status', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>
  const content = typeof body.content === 'string' ? body.content : ''
  if (!content.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_CONTENT', message: '没有可检查的内容' } })
    return
  }

  const rawCards = Array.isArray(body.cards) ? body.cards : []
  const cards = rawCards
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const entry = item as Record<string, unknown>
      const name = typeof entry.name === 'string' ? entry.name.trim() : ''
      if (!name) return null
      return {
        name,
        role: typeof entry.role === 'string' ? entry.role : '',
        summary: typeof entry.summary === 'string' ? entry.summary : '',
        status: typeof entry.status === 'string' ? entry.status : '',
      }
    })
    .filter((card): card is { name: string; role: string; summary: string; status: string } => card !== null)
    .slice(0, 3)

  if (cards.length === 0) {
    res.status(400).json({ error: { code: 'NO_CARDS', message: '没有可检查的卡片' } })
    return
  }

  try {
    assertConfigured()
  } catch (error) {
    const err = error instanceof DeepseekError ? error : new DeepseekError('服务暂不可用')
    res.status(503).json({ error: { code: err.code, message: err.message } })
    return
  }

  const release = tryAcquireSlot()
  if (!release) {
    res.setHeader('Retry-After', '3')
    res.status(429).json({
      error: {
        code: 'BUSY',
        message: `当前已有 ${MAX_CONCURRENT} 个任务在跑，请等几秒再试`,
      },
    })
    return
  }

  try {
    const result = await suggestStatusUpdates({ content, cards })
    res.json({ ok: true, updates: result.updates, usage: result.usage })
  } catch (error) {
    if (error instanceof CardStatusSuggestError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } })
      return
    }
    const err = error instanceof DeepseekError ? error : new DeepseekError('检查失败，请稍后重试')
    res.status(502).json({ error: { code: err.code, message: err.message } })
  } finally {
    release()
  }
})
