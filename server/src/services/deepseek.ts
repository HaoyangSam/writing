import OpenAI from 'openai'
import { config, hasApiKey } from '../config'
import { buildExpandMessages, buildPromptMessages, type CardPromptInput } from './prompts'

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
  selection: string
  before?: string
  after?: string
  instruction?: string
  file?: string
  /** 用户在卡片流里勾选的人物设定，前端传内容，后端不读文件 */
  cards?: CardPromptInput[]
}

/**
 * 流式产出：delta 为增量文本；reasoning 是思考过程（**只能进折叠区，绝不进候选正文**）；
 * truncated 表示模型因 finish_reason=length 被截断；
 * usage 是最后一个 chunk 才会带的用量（含缓存命中与思考 token），没有它就无法验证任何缓存指标。
 * 本模块不接触任何文件系统写操作。
 */
export type StreamChunk =
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'truncated' }
  | {
      type: 'usage'
      promptTokens: number
      completionTokens: number
      cacheHitTokens: number
      cacheMissTokens: number
      reasoningTokens: number
    }

/**
 * 思考模式开关。`thinking` 传 undefined 表示**走老路径**：不传 thinking 字段、不用思考模型，
 * 请求体与升级前完全一致——缓存命中率那套指标才不会被一次无关改动打乱。
 */
export interface ThinkingOptions {
  thinking?: boolean
  /** 思考强度；不传按 high。none 等于关闭，所以关掉时干脆不传这个字段 */
  effort?: 'low' | 'high' | 'max'
}

/** 请求体里那两个 SDK 还没进类型定义的字段，只能自己拼。 */
export function resolveRequest(options: ThinkingOptions): {
  model: string
  thinking: boolean
  extra: Record<string, unknown>
} {
  if (options.thinking === undefined) {
    return { model: config.deepseek.model, thinking: false, extra: {} }
  }

  const extra: Record<string, unknown> = {
    thinking: { type: options.thinking ? 'enabled' : 'disabled' },
  }
  if (options.thinking) {
    extra.reasoning_effort = options.effort ?? 'high'
  }

  return { model: config.deepseek.thinkingModel, thinking: options.thinking, extra }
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
  options: ThinkingOptions = {},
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

  const request = resolveRequest(options)

  try {
    armIdleTimer()

    let truncated = false
    let contentChars = 0
    let reasoningChars = 0

    try {
      // thinking / reasoning_effort 是 2026-11 的新字段，SDK 类型里还没有，
      // 只能整体断言过去；字段本身按官方文档拼，不是猜的。
      const params = {
        model: request.model,
        messages,
        stream: true,
        // 不开这个，usage 不会返回：缓存命中率就成了不可验证的口号
        stream_options: { include_usage: true },
        // 思考和回答共用一个额度，流式没法预知比例，只能给足；否则长思考会把正文挤没
        ...(request.thinking ? { max_tokens: config.deepseek.thinkingMaxTokens } : {}),
        ...request.extra,
      } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming

      const stream = await openai.chat.completions.create(params, { signal: controller.signal })

      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        const delta = choice?.delta as
          | { content?: string | null; reasoning_content?: string | null }
          | undefined

        // 思考过程走独立帧：前端只能把它放进折叠区，拼进正文就是事故
        const reasoning = delta?.reasoning_content
        if (reasoning) {
          reasoningChars += reasoning.length
          clearIdleTimer()
          yield { type: 'reasoning', text: reasoning }
          armIdleTimer()
        }

        const text = delta?.content
        if (text) {
          contentChars += text.length
          // 挂起等待消费者期间不应继续计时，恢复后再为下一次上游等待重新计时。
          clearIdleTimer()
          yield { type: 'delta', text }
          armIdleTimer()
        }

        if (choice?.finish_reason === 'length') {
          truncated = true
        }

        // DeepSeek 在标准 usage 之外多给缓存字段与思考 token，SDK 类型里没有，取出来就行
        const usage = chunk.usage as
          | {
              prompt_tokens?: number
              completion_tokens?: number
              prompt_cache_hit_tokens?: number
              prompt_cache_miss_tokens?: number
              completion_tokens_details?: { reasoning_tokens?: number }
            }
          | undefined

        if (usage) {
          yield {
            type: 'usage',
            promptTokens: usage.prompt_tokens ?? 0,
            completionTokens: usage.completion_tokens ?? 0,
            cacheHitTokens: usage.prompt_cache_hit_tokens ?? 0,
            cacheMissTokens: usage.prompt_cache_miss_tokens ?? 0,
            reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
          }
        }
      }
    } catch (error) {
      if (timedOut) throw new DeepseekError(STREAM_TIMEOUT_MESSAGE, 'TIMEOUT')
      throw normalizeError(error)
    }

    if (truncated) {
      // 思考把额度吃干、正文一个字没出：这不是「写了一半」，是「根本没开始写」。
      // 当成截断让用户去接受一个空候选，比报错更糟。
      if (contentChars === 0 && reasoningChars > 0) {
        throw new DeepseekError(
          '思考把额度用完了，正文一个字没出。把思考强度调成 low，或关掉深度思考再试。',
          'THINKING_EXHAUSTED',
        )
      }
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
  options: ThinkingOptions = {},
): AsyncGenerator<StreamChunk, void, unknown> {
  return streamCompletion(buildPromptMessages(params), signal, options)
}

export function streamChat(
  messages: ChatTurn[],
  signal?: AbortSignal,
  options: ThinkingOptions = {},
): AsyncGenerator<StreamChunk, void, unknown> {
  return streamCompletion(messages, signal, options)
}

/** 故事板「写一段」：和改写共用同一条流式链路，只是消息模板不同。 */
export function streamExpand(
  params: Parameters<typeof buildExpandMessages>[0],
  signal?: AbortSignal,
  options: ThinkingOptions = {},
): AsyncGenerator<StreamChunk, void, unknown> {
  return streamCompletion(buildExpandMessages(params), signal, options)
}

export interface CompletionUsage {
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  /** 出力里有多少花在思考上：算钱和判断「为什么慢」都靠它 */
  reasoningTokens: number
}

export interface CompletionResult {
  text: string
  /** 思考过程。调用方可以留档，但**绝不能**当成正文写进报告 */
  reasoning: string
  usage: CompletionUsage
  /** 模型因 max_tokens 被截断：报告会缺尾巴，必须让调用方知道 */
  truncated: boolean
  /** 这一次实际用的模型与思考开关：报告要记下来，否则查不出是谁下的结论 */
  model: string
  thinking: boolean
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
  options: {
    maxTokens?: number
    temperature?: number
    signal?: AbortSignal
    /** 要求上游返回单个 JSON 对象；剧本与主持人回合都靠它保证可解析 */
    json?: boolean
  } & ThinkingOptions = {},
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

  const request = resolveRequest(options)
  const answerBudget = options.maxTokens ?? 1200

  try {
    const params = {
      model: request.model,
      messages,
      stream: false,
      // 思考模式下 temperature 会被忽略，干脆不传，免得让人以为它在起作用
      ...(request.thinking ? {} : { temperature: options.temperature ?? 0.2 }),
      // max_tokens 同时管思考和回答，所以思考时必须把预留额度加上去
      max_tokens: answerBudget + (request.thinking ? config.deepseek.thinkingReserve : 0),
      // 不要求 JSON 时不传这个字段，保持推演舱等旧调用方的请求体不变
      ...(options.json ? { response_format: { type: 'json_object' } } : {}),
      ...request.extra,
    } as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming

    const response = await openai.chat.completions.create(params, { signal: controller.signal })

    const choice = response.choices?.[0]
    const message = choice?.message as
      | { content?: string | null; reasoning_content?: string | null }
      | undefined
    const text = message?.content ?? ''
    const reasoning = message?.reasoning_content ?? ''

    const usage = response.usage as
      | {
          prompt_tokens?: number
          completion_tokens?: number
          prompt_cache_hit_tokens?: number
          prompt_cache_miss_tokens?: number
          completion_tokens_details?: { reasoning_tokens?: number }
        }
      | undefined

    const truncated = choice?.finish_reason === 'length'
    if (truncated && !text.trim() && reasoning) {
      throw new DeepseekError(
        '思考把额度用完了，结论一个字没出。把思考强度调低，或关掉深度思考再跑一次。',
        'THINKING_EXHAUSTED',
      )
    }

    return {
      text,
      reasoning,
      truncated,
      model: request.model,
      thinking: request.thinking,
      usage: {
        promptTokens: usage?.prompt_tokens ?? 0,
        completionTokens: usage?.completion_tokens ?? 0,
        cacheHitTokens: usage?.prompt_cache_hit_tokens ?? 0,
        cacheMissTokens: usage?.prompt_cache_miss_tokens ?? 0,
        reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? 0,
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
