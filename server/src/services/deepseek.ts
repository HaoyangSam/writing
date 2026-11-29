import OpenAI from 'openai'
import { config, hasApiKey } from '../config'
import { buildPromptMessages, type CardPromptInput, type WorkMode } from './prompts'

export class DeepseekError extends Error {
  readonly code: string
  readonly status: number | undefined

  constructor(message: string, code = 'UPSTREAM_ERROR', status?: number) {
    super(message)
    this.name = 'DeepseekError'
    this.code = code
    this.status = status
  }
}

/** 供路由在开始流式响应前调用，保证“未配置 Key”能以正常 JSON 状态码返回。 */
export function assertConfigured(): void {
  if (!hasApiKey()) {
    throw new DeepseekError('服务端未配置 DEEPSEEK_API_KEY，请在 server/.env 中填写后重启后端。', 'NO_API_KEY')
  }
}

let client: OpenAI | null = null

function getClient(): OpenAI {
  assertConfigured()
  if (!client) {
    client = new OpenAI({
      apiKey: config.deepseek.apiKey,
      baseURL: config.deepseek.baseURL,
      // 流式请求一旦重试会出现重复内容，这里直接禁用
      maxRetries: 0,
    })
  }
  return client
}

const STATUS_TO_CODE: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'AUTH_FAILED',
  402: 'INSUFFICIENT_BALANCE',
  403: 'FORBIDDEN',
  404: 'MODEL_NOT_FOUND',
  422: 'BAD_REQUEST',
  429: 'RATE_LIMITED',
  500: 'UPSTREAM_ERROR',
  503: 'UPSTREAM_UNAVAILABLE',
}

function normalizeError(error: unknown): DeepseekError {
  if (error instanceof DeepseekError) return error

  if (error instanceof OpenAI.APIError) {
    const body = error.error as { message?: string } | undefined
    const message = body?.message || error.message || 'DeepSeek 接口返回错误'
    return new DeepseekError(message, STATUS_TO_CODE[error.status] ?? 'UPSTREAM_ERROR', error.status)
  }

  if (error instanceof Error) {
    const aborted = error.name === 'AbortError'
    return new DeepseekError(
      aborted ? '请求已取消' : `网络异常：${error.message}`,
      aborted ? 'ABORTED' : 'NETWORK_ERROR',
    )
  }

  return new DeepseekError('未知错误', 'UNKNOWN')
}

export interface GenerateParams {
  mode: WorkMode
  selection: string
  before?: string
  after?: string
  instruction?: string
  file?: string
  /** 用户在卡片流里勾选的人物设定，前端传内容，后端不读文件 */
  cards?: CardPromptInput[]
}

/**
 * 流式产出：delta 为增量文本；truncated 表示模型因 finish_reason=length 被截断；
 * usage 是最后一个 chunk 才会带的用量（含缓存命中），没有它就无法验证任何缓存指标。
 * 本模块不接触任何文件系统写操作。
 */
export type StreamChunk =
  | { type: 'delta'; text: string }
  | { type: 'truncated' }
  | {
      type: 'usage'
      promptTokens: number
      completionTokens: number
      cacheHitTokens: number
      cacheMissTokens: number
    }

/** 只收纯文本轮次：当前不接 tools，也不接受客户端伪造 system 之外的角色。 */
export interface ChatTurn {
  role: 'system' | 'user' | 'assistant'
  content: string
}

const STREAM_IDLE_TIMEOUT_MS = 60_000
const STREAM_TIMEOUT_MESSAGE = '60 秒内未收到任何增量数据，生成已中断'

/**
 * 流式补全的唯一实现。改写与对话只有消息不同，重试、空闲超时、
 * 截断判定这些容易出错的东西必须只有一份。
 */
export async function* streamCompletion(
  messages: ChatTurn[],
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk, void, unknown> {
  const openai = getClient()
  const controller = new AbortController()
  let timedOut = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  // 每收到一次增量就重新计时；空 chunk 不算增量，避免上游 keep-alive 拖延超时。
  const armIdleTimer = () => {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, STREAM_IDLE_TIMEOUT_MS)
  }

  const onOuterAbort = () => controller.abort()
  if (signal?.aborted) controller.abort()
  else signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    armIdleTimer()

    let truncated = false
    try {
      const stream = await openai.chat.completions.create(
        {
          model: config.deepseek.model,
          messages,
          stream: true,
          // 不开这个，usage 不会返回：缓存命中率就成了不可验证的口号
          stream_options: { include_usage: true },
        },
        { signal: controller.signal },
      )

      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        const text = choice?.delta?.content

        if (text) {
          // 挂起等待消费者期间不应继续计时，恢复后再为下一次上游等待重新计时。
          clearIdleTimer()
          yield { type: 'delta', text }
          armIdleTimer()
        }

        if (choice?.finish_reason === 'length') {
          truncated = true
        }

        // DeepSeek 在标准 usage 之外多给两个缓存字段，SDK 类型里没有，取出来就行
        const usage = chunk.usage as
          | {
              prompt_tokens?: number
              completion_tokens?: number
              prompt_cache_hit_tokens?: number
              prompt_cache_miss_tokens?: number
            }
          | undefined

        if (usage) {
          yield {
            type: 'usage',
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            cacheHitTokens: usage.prompt_cache_hit_tokens ?? 0,
            cacheMissTokens: usage.prompt_cache_miss_tokens ?? 0,
          }
        }
      }
    } catch (error) {
      if (timedOut) throw new DeepseekError(STREAM_TIMEOUT_MESSAGE, 'TIMEOUT')
      throw normalizeError(error)
    }

    if (truncated) {
      yield { type: 'truncated' }
    }
  } finally {
    clearIdleTimer()
    signal?.removeEventListener('abort', onOuterAbort)
    if (!controller.signal.aborted) controller.abort()
  }
}

export function streamRewrite(
  params: GenerateParams,
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk, void, unknown> {
  return streamCompletion(buildPromptMessages(params), signal)
}

export function streamChat(
  messages: ChatTurn[],
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk, void, unknown> {
  return streamCompletion(messages, signal)
}

export interface CompletionUsage {
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
}

export interface CompletionResult {
  text: string
  usage: CompletionUsage
  /** 模型因 max_tokens 被截断：报告会缺尾巴，必须让调用方知道 */
  truncated: boolean
}

/** 后台任务没有 SSE 心跳，只能靠总超时兜底。 */
const COMPLETION_TIMEOUT_MS = 180_000

/**
 * 一次性补全：推演舱用。
 *
 * 走非流式，是因为后台任务没有人盯着屏幕看字一个个蹦出来，
 * 而「一次拿到完整文本再落盘」在中断语义上更干净——要么整份报告，要么什么都没有。
 * 仍然只碰模型，不碰文件系统。
 */
export async function completeOnce(
  messages: ChatTurn[],
  options: { maxTokens?: number; temperature?: number; signal?: AbortSignal } = {},
): Promise<CompletionResult> {
  const openai = getClient()
  const controller = new AbortController()
  let timedOut = false

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, COMPLETION_TIMEOUT_MS)

  const onOuterAbort = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  else options.signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const response = await openai.chat.completions.create(
      {
        model: config.deepseek.model,
        messages,
        stream: false,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 1200,
      },
      { signal: controller.signal },
    )

    const choice = response.choices?.[0]
    const usage = response.usage as
      | {
          prompt_tokens?: number
          completion_tokens?: number
          prompt_cache_hit_tokens?: number
          prompt_cache_miss_tokens?: number
        }
      | undefined

    return {
      text: choice?.message?.content ?? '',
      truncated: choice?.finish_reason === 'length',
      usage: {
        promptTokens: usage?.prompt_tokens ?? 0,
        completionTokens: usage?.completion_tokens ?? 0,
        cacheHitTokens: usage?.prompt_cache_hit_tokens ?? 0,
        cacheMissTokens: usage?.prompt_cache_miss_tokens ?? 0,
      },
    }
  } catch (error) {
    if (timedOut) {
      throw new DeepseekError('三分钟内没有返回，任务已中断（可稍后重试）', 'TIMEOUT')
    }
    throw normalizeError(error)
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onOuterAbort)
  }
}
