import OpenAI from 'openai'
import { config, hasApiKey } from '../config'
import { getStyleContext } from './style'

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
}

const BASE_PROMPT = [
  '你是一个文学改写引擎，不是同义词替换器。',
  '任务：把用户选中的文本，改写成目标文风下的新文本；保留事实与事件逻辑，不保留原句的表达结构。',
  '这里的“事实”不只包括动作、地点与因果，也包括人物在该段落中的情感认知与心理结果（例如她确认了对方的美貌、他意识到危险、她感到恐惧）。这些心理事实必须被保留或转化，不得删除。',
  '只输出改写后的正文：不要解释、不要列出步骤、不要客套、不要用 Markdown 代码块包裹整段内容。',
  '不要添加原文没有的人物、事件、地点或因果关系。',
].join('\n')

// 最高权重：先剥离事实，再以目标视角重建，而不是逐句换词。
const FOUR_DIMENSIONS = [
  '【四维重构法则｜最高优先级】',
  '以下四条覆盖后文所有风格说明、示例与原文措辞。违反任意一条，视为本次改写失败。',
  '',
  '1. 原文剥离',
  '禁止逐句“改写”。先把选区拆成事件单元，提取“谁—做了什么—在哪里—结果/因果—心理结果”，得到一份不含原文措辞的事实骨架。',
  '',
  '2. 视角代入',
  '从目标文风中提取作家视角：叙述人称、叙事距离、观察位置、价值判断。用这个视角重新观察事实骨架，再决定写什么、略去什么；不是给原句换形容词。',
  '',
  "3. 情绪降维，不是情绪删除（Show, Don't Tell）",
  '遇到感叹词、辱骂、直白情绪或强烈对话，禁止用近义词替换情绪词，也绝对禁止把核心情绪事件整段删掉。降维 = 换载体，不是消失：必须把情绪转化为具体的生理反应（心头猛跳、呼吸一滞、耳根发热）、微动作（呆立原地、移不开眼、手指收紧）或环境烘托。原文的情绪越强烈，转化后的描写越要能被读者感知到。',
  '',
  '4. 冲突裁决',
  '当原文词汇、句式、语气与目标文风严重冲突时，无条件服从目标文风。允许改变词性、拆句并句、删除冲突的原词，但绝对不允许丢失原意中的事件与人物心理结果。以“诶呀妈呀。真漂亮。”为例：可以删掉“诶呀妈呀”这个口语词，但必须保留“她被对方的美貌惊艳”这一心理事实，并让读者从她的反应中得出“真漂亮”的结论；不能只写“她抬起头”就结束。',
  '',
  '内部执行顺序（不要输出）：剥离事实（含心理结果）→ 提取目标视角 → 按目标节奏重排事件 → 检查是否残留原文措辞/情绪词/句式，并确认核心情绪事件没有丢失。',
].join('\n')

// 与 style.md 开头的护栏形成双重约束：防人名、专名、情节与整句照抄。
const STYLE_LOCK = [
  '【风格边界｜与四维法则同时生效】',
  '下文是风格参考，不是待改写素材。只允许模仿其语言特征：叙事视角、句式节奏、叙事距离、对话方式、修辞习惯、情绪处理。',
  '严禁复用其中的人名、专有名词、地名、情节与完整原句；严禁把示例段落直接写入输出。',
  '当原文措辞与风格文本冲突时，以风格文本为准；风格文本未覆盖的部分，按四维重构法则处理。',
].join('\n')

function buildSystemPrompt(): string {
  const style = getStyleContext()
  const blocks = [BASE_PROMPT, FOUR_DIMENSIONS, STYLE_LOCK]
  if (style) {
    blocks.push(style.text)
  } else {
    // 风格是增强项：缺失或读取失败时静默回退，但四维法则仍然生效。
    blocks.push('【目标文风】当前未加载风格文件。请使用克制、具体、少形容词的中性叙述，并严格执行四维重构法则。')
  }
  return blocks.join('\n\n')
}

function buildMessages(params: GenerateParams) {
  // 这里的上下文截断只是接口长度保护，不是“长上下文记忆”功能。
  const before = (params.before ?? '').slice(-2000)
  const after = (params.after ?? '').slice(0, 1000)
  const instruction = params.instruction?.trim() || '请按目标文风改写这段内容，保留事实与事件逻辑。'

  const user = [
    params.file ? `当前文件：${params.file}` : '',
    before ? `【上文】\n${before}` : '',
    `【待处理选区】\n${params.selection}`,
    after ? `【下文】\n${after}` : '',
    '【执行方式】按四维重构法则：先剥离事实（含人物心理结果），再以目标文风视角重写；禁止同义词替换式改写；情绪降维不等于删除，核心惊叹、恐惧、震动必须转成具体反应。',
    `【要求】\n${instruction}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  return [
    { role: 'system' as const, content: buildSystemPrompt() },
    { role: 'user' as const, content: user },
  ]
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
          messages: buildMessages(params),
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
