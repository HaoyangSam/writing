import OpenAI from 'openai'
import { config, hasApiKey } from '../config'
import { buildPromptMessages, type WorkMode } from './prompts'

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
}

/**
 * 流式产出：delta 为增量文本；truncated 表示模型因 finish_reason=length 被截断。
 * 本模块不接触任何文件系统写操作。
 */
export type StreamChunk = { type: 'delta'; text: string } | { type: 'truncated' }

const STREAM_IDLE_TIMEOUT_MS = 60_000
const STREAM_TIMEOUT_MESSAGE = '60 秒内未收到任何增量数据，生成已中断'

export async function* streamRewrite(
  params: GenerateParams,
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
          messages: buildPromptMessages(params),
          stream: true,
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
