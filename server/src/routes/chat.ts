import { Router } from 'express'
import { DeepseekError, assertConfigured, resolveRequest, streamChat } from '../services/deepseek'
import {
  MAX_CHAT_MESSAGES,
  MAX_CHAT_TOTAL_CHARS,
  MAX_CONTEXT_CHARS,
  MAX_MESSAGE_CHARS,
  buildChatMessages,
  clipContext,
  isChatContextKind,
  type ChatContextKind,
} from '../services/chat'
import { openSse } from '../services/sse'
import { MAX_CONCURRENT, tryAcquireSlot } from '../services/limit'
import { MAX_PROMPT_CARDS, parseCardPromptInput } from '../services/prompts'

export const chatRouter = Router()

const MAX_FILE_LABEL = 120

interface ParsedTurn {
  role: 'user' | 'assistant'
  content: string
}

function parseMessages(raw: unknown): ParsedTurn[] | { code: string; message: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { code: 'INVALID_MESSAGES', message: 'messages 必须是非空数组' }
  }
  if (raw.length > MAX_CHAT_MESSAGES) {
    return { code: 'MESSAGES_TOO_MANY', message: `对话轮次超过 ${MAX_CHAT_MESSAGES} 条` }
  }

  const turns: ParsedTurn[] = []
  let total = 0

  for (const item of raw) {
    const turn = (item ?? {}) as Record<string, unknown>
    // 不接受客户端传 system：人格与边界只能由服务端决定，否则一次请求就能把它变成任意工具。
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      return { code: 'INVALID_MESSAGES', message: '角色只能是 user 或 assistant' }
    }
    const content = typeof turn.content === 'string' ? turn.content : ''
    if (!content.trim()) {
      return { code: 'INVALID_MESSAGES', message: '消息内容不能为空' }
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { code: 'MESSAGE_TOO_LONG', message: `单条消息超过 ${MAX_MESSAGE_CHARS} 字符` }
    }
    total += content.length
    turns.push({ role: turn.role, content })
  }

  if (total > MAX_CHAT_TOTAL_CHARS) {
    return { code: 'CHAT_TOO_LARGE', message: `对话总长度超过 ${MAX_CHAT_TOTAL_CHARS} 字符` }
  }
  if (turns[turns.length - 1].role !== 'user') {
    return { code: 'INVALID_MESSAGES', message: '最后一条消息必须来自用户' }
  }

  return turns
}

chatRouter.post('/', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>

  const parsed = parseMessages(body.messages)
  if ('code' in parsed) {
    res.status(400).json({ error: parsed })
    return
  }

  const kindRaw = body.contextKind
  if (kindRaw !== undefined && kindRaw !== null && !isChatContextKind(kindRaw)) {
    res.status(400).json({ error: { code: 'INVALID_CONTEXT_KIND', message: '未知的上下文类型' } })
    return
  }
  const contextKind: ChatContextKind = isChatContextKind(kindRaw) ? kindRaw : 'none'

  // 上下文由前端从编辑器内存里取，服务端不读文件：对话链路同样不碰文件系统。
  const contextText = typeof body.contextText === 'string' ? body.contextText : ''
  if (contextKind !== 'none' && !contextText.trim()) {
    res.status(400).json({ error: { code: 'EMPTY_CONTEXT', message: '勾选了附带原文，但内容为空' } })
    return
  }
  if (contextText.length > MAX_CONTEXT_CHARS * 10) {
    res.status(413).json({ error: { code: 'CONTEXT_TOO_LARGE', message: '附带的上下文过长' } })
    return
  }

  const file = typeof body.file === 'string' ? body.file.slice(0, MAX_FILE_LABEL) : ''

  // 卡片同样由前端传内容，服务端不按文件名读盘：探讨链路保持零文件读取。
  const cards = parseCardPromptInput(body.cards)
  if (cards === null) {
    res.status(400).json({
      error: {
        code: 'INVALID_CARDS',
        message: `卡片最多 ${MAX_PROMPT_CARDS} 张，且每张都要有 name 与 summary`,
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

  // 深度思考是显式开关：不传就走老路径（不传 thinking、不用思考模型），
  // 传了就必须是布尔值——静默降级会让人以为自己在用思考模型。
  if (body.thinking !== undefined && body.thinking !== null && typeof body.thinking !== 'boolean') {
    res.status(400).json({ error: { code: 'INVALID_THINKING', message: 'thinking 只能是布尔值' } })
    return
  }
  const thinking = typeof body.thinking === 'boolean' ? body.thinking : undefined
  const effortRaw = body.effort
  if (
    effortRaw !== undefined &&
    effortRaw !== null &&
    effortRaw !== 'low' &&
    effortRaw !== 'high' &&
    effortRaw !== 'max'
  ) {
    res.status(400).json({ error: { code: 'INVALID_EFFORT', message: '未知的思考强度' } })
    return
  }
  const effort = effortRaw === 'low' || effortRaw === 'high' || effortRaw === 'max' ? effortRaw : undefined

  const messages = buildChatMessages({ messages: parsed, contextKind, contextText, file, cards })
  const clipped = clipContext(contextText)
  const request = resolveRequest({ thinking, effort })

  // 探讨与生成共用同一池子：撞的都是同一个上游 Key，没必要分成两个上限。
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

  const channel = openSse(res)

  try {
    channel.send({
      type: 'meta',
      context: {
        kind: contextKind,
        chars: contextText.length,
        truncated: clipped.truncated,
        sentChars: contextKind === 'none' ? 0 : clipped.text.length,
      },
      cards: cards.length,
      model: request.model,
      thinking: request.thinking,
    })

    for await (const chunk of streamChat(messages, channel.signal, { thinking, effort })) {
      if (chunk.type === 'delta') {
        channel.send({ type: 'delta', text: chunk.text })
      } else if (chunk.type === 'reasoning') {
        // 思考过程独立帧：前端只许折叠显示，拼进正文就是事故
        channel.send({ type: 'reasoning', text: chunk.text })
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
    const err = error instanceof DeepseekError ? error : new DeepseekError('对话失败，请稍后重试')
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
