const API_BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '')

export class ApiError extends Error {
  readonly code: string
  readonly status: number | undefined

  constructor(message: string, code = 'UNKNOWN', status?: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

export interface FileMeta {
  name: string
  size: number
  mtime: string
}

export interface FileContent {
  name: string
  content: string
  mtime: string
}

export interface HistoryEntry {
  snapshot: string
  size: number
  mtime: string
}

export interface HistoryList {
  name: string
  snapshots: HistoryEntry[]
}

export interface HistoryContent extends HistoryEntry {
  name: string
  content: string
}

export interface OutlineHeading {
  level: number
  text: string
  /** 1 基行号，直接喂给编辑器的 revealLine */
  line: number
}

export interface OutlineChapter {
  file: string
  title: string
  words: number
  mtime: string
  order: number | null
  headings: OutlineHeading[]
}

/** 与后端 services/prompts.ts 的 WORK_MODES 保持 id 一致；label/hint 属于界面文案，只存在于前端。 */
export type WorkMode = 'literary' | 'polish' | 'outline' | 'academic'

/** 卡片：人物与设定的最小单元，存在 studio/cards/*.md 的 front-matter 里。 */
export interface CardRecord {
  file: string
  name: string
  role: string
  summary: string
  status: string
  /** 关联章节：正文文件名，空数组＝没挂 */
  chapters: string[]
  body: string
  bodyChars: number
  mtime: string
}

export interface CardInput {
  name: string
  role: string
  summary: string
  status: string
  body?: string
  chapters?: string[]
}

export const CARD_ROLE_PRESETS = ['主角', '配角', '设定'] as const
export const CARD_ROLE_FALLBACK = '其他'
/** 单次生成最多注入 3 张，和后端 MAX_PROMPT_CARDS 对齐 */
export const MAX_PROMPT_CARDS = 3

export function displayRole(role: string): string {
  return (CARD_ROLE_PRESETS as readonly string[]).includes(role) ? role : CARD_ROLE_FALLBACK
}

export interface WorkModeOption {
  id: WorkMode
  label: string
  hint: string
}

export const WORK_MODES: readonly WorkModeOption[] = [
  {
    id: 'literary',
    label: '文学重构',
    hint: '套用四维重构法则与个人文风，按目标视角重写。',
  },
  {
    id: 'polish',
    label: '通用润色',
    hint: '只修语病与冗余，不改语气、不换文风。',
  },
  {
    id: 'outline',
    label: '提纲续写',
    hint: '把提纲或半成品扩写成连贯正文，沿用上文设定。',
  },
  {
    id: 'academic',
    label: '学术改写',
    hint: '改为客观书面语，数字与引用原样保留。',
  },
]

export const DEFAULT_WORK_MODE: WorkMode = 'literary'

export function isWorkMode(value: unknown): value is WorkMode {
  return typeof value === 'string' && WORK_MODES.some((item) => item.id === value)
}

export interface HealthInfo {
  ok: boolean
  model: string
  /** 思考模型（没配就等于普通模型）；前端据此决定深度思考开关是否可点 */
  thinkingModel?: string
  jobThinking?: boolean
  hasApiKey: boolean
}

export interface GenerateInput {
  mode: WorkMode
  selection: string
  before: string
  after: string
  instruction: string
  file: string
  /** 勾选的卡片，前端把内容带上，后端不按 id 读文件 */
  cards?: Array<{ name: string; role: string; summary: string }>
}

/** 每次生成末尾的用量帧，用来验证缓存命中率——没有它，任何缓存指标都不可证伪。 */
export interface UsageInfo {
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  /** 出力里有多少花在思考上；普通生成永远是 0 */
  reasoningTokens?: number
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  /** 思考增量：只许进折叠区，**绝不能**拼进候选文本 */
  | { type: 'reasoning'; text: string }
  | { type: 'truncated' }
  | ({ type: 'usage' } & UsageInfo)
  | { type: 'done' }
  | { type: 'error'; code?: string; message?: string }

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/** 这轮对话带了什么上下文：什么都没带 / 当前选区 / 当前章全文。 */
export type ChatContextKind = 'none' | 'selection' | 'file'

export interface ChatInput {
  messages: ChatMessage[]
  contextKind: ChatContextKind
  contextText: string
  file: string
  /** 左栏勾选的卡片：和生成注入的是同一批，内容由前端带上 */
  cards?: Array<{ name: string; role: string; summary: string }>
  /** 显式开关：不传就走普通模型，传了才用思考模型并把过程单独下发 */
  thinking?: boolean
  effort?: 'low' | 'high' | 'max'
}

export interface ChatContextMeta {
  kind: ChatContextKind
  /** 前端实际交出的字符数 */
  chars: number
  /** 后端是否做了截断 */
  truncated: boolean
  /** 真正送进模型上下文的字符数 */
  sentChars: number
}

export type ChatEvent =
  | { type: 'meta'; context: ChatContextMeta; cards?: number; model?: string; thinking?: boolean }
  | { type: 'delta'; text: string }
  /** 思考增量：独立帧，客户端必须与正文分开存 */
  | { type: 'reasoning'; text: string }
  | { type: 'truncated' }
  | ({ type: 'usage' } & UsageInfo)
  | { type: 'done' }
  | { type: 'error'; code?: string; message?: string }

async function toApiError(response: Response): Promise<ApiError> {
  let code = `HTTP_${response.status}`
  let message = `请求失败（${response.status}）`
  try {
    const payload = (await response.json()) as { error?: { code?: string; message?: string } }
    if (payload?.error) {
      code = payload.error.code ?? code
      message = payload.error.message ?? message
    }
  } catch {
    // 响应不是 JSON，沿用状态码信息
  }
  return new ApiError(message, code, response.status)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, init)
  if (!response.ok) throw await toApiError(response)
  return (await response.json()) as T
}

export function getHealth(): Promise<HealthInfo> {
  return request<HealthInfo>('/api/health')
}

export function listFiles(): Promise<{ files: FileMeta[] }> {
  return request<{ files: FileMeta[] }>('/api/files')
}

/** 全书大纲：按章节序号排序，含每章的标题结构（只读）。 */
export function fetchOutline(): Promise<{ chapters: OutlineChapter[] }> {
  return request<{ chapters: OutlineChapter[] }>('/api/outline')
}

/** 卡片流：人物与设定。卡片少、单张短，故意不做缓存。 */
export function fetchCards(): Promise<{ cards: CardRecord[]; roles: string[] }> {
  return request<{ cards: CardRecord[]; roles: string[] }>('/api/cards')
}

export function createCard(input: CardInput): Promise<{ ok: boolean; card: CardRecord }> {
  return request<{ ok: boolean; card: CardRecord }>('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(input),
  })
}

/**
 * 编辑卡片：expectedMtime 必填，和正文同一套乐观锁。
 * 卡片在磁盘上是 `<file>`，name 只是显示用的皮囊——改名请另存一张。
 */
export function updateCard(
  file: string,
  input: CardInput & { expectedMtime: string; force?: boolean },
): Promise<{ ok: boolean; card: CardRecord; snapshot: string | null }> {
  return request<{ ok: boolean; card: CardRecord; snapshot: string | null }>(
    `/api/cards/${encodeURIComponent(file)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(input),
    },
  )
}

/** 删除卡片＝移进 studio/cards/.trash/，返回移到了哪里。 */
export function deleteCard(file: string): Promise<{ ok: boolean; trashedTo: string }> {
  return request<{ ok: boolean; trashedTo: string }>(
    `/api/cards/${encodeURIComponent(file)}`,
    { method: 'DELETE' },
  )
}

/** 演示沙盒：空书架时的入口，产物带「示例·」前缀，随时可清。 */
export interface DemoStatus {
  /** workspace 里一篇正文都没有 */
  workspaceEmpty: boolean
  /** 磁盘上还留着演示产物 */
  loaded: boolean
}

export interface DemoLoadResult {
  ok: boolean
  created: string[]
  skipped: string[]
  /** 载入后应打开的示例正文 */
  file: string
}

export interface DemoClearResult {
  ok: boolean
  removed: string[]
  /** 被用户改过、因此保留的文件 */
  kept: string[]
}

export function fetchDemoStatus(): Promise<DemoStatus> {
  return request<DemoStatus>('/api/demo')
}

export function loadDemo(): Promise<DemoLoadResult> {
  return request<DemoLoadResult>('/api/demo/load', { method: 'POST' })
}

export function clearDemo(): Promise<DemoClearResult> {
  return request<DemoClearResult>('/api/demo/clear', { method: 'POST' })
}

export function readFile(name: string): Promise<FileContent> {
  return request<FileContent>(`/api/files/${encodeURIComponent(name)}`)
}

export function writeFile(
  name: string,
  content: string,
  expectedMtime: string,
  force = false,
): Promise<{ ok: boolean; name: string; mtime: string; snapshot?: string }> {
  return request<{ ok: boolean; name: string; mtime: string; snapshot?: string }>(
    `/api/files/${encodeURIComponent(name)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ content, expectedMtime, force }),
    },
  )
}

export function createFile(name: string): Promise<{ name: string }> {
  return request<{ name: string }>('/api/files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ name }),
  })
}

export interface RenameResult {
  ok: boolean
  name: string
  previousName: string
  unchanged: boolean
  mtime: string
  history: 'moved' | 'absent' | 'conflict'
  cards: { updated: string[]; skipped: Array<{ file: string; reason: string }> }
}

/** 改名是语义动作：后端会顺带搬历史、迁移所有卡片的章节引用。 */
export function renameFile(
  name: string,
  newName: string,
  expectedMtime: string,
  force = false,
): Promise<RenameResult> {
  return request<RenameResult>(`/api/files/${encodeURIComponent(name)}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ newName, expectedMtime, force }),
  })
}

export function listHistory(name: string): Promise<HistoryList> {
  return request<HistoryList>(`/api/files/${encodeURIComponent(name)}/history`)
}

export function readHistory(name: string, snapshot: string): Promise<HistoryContent> {
  return request<HistoryContent>(
    `/api/files/${encodeURIComponent(name)}/history/${encodeURIComponent(snapshot)}`,
  )
}

export function restoreFile(
  name: string,
  snapshot: string,
): Promise<{
  ok: boolean
  name: string
  restoredFrom: string
  backup: string
  size: number
  mtime: string
}> {
  return request<{
    ok: boolean
    name: string
    restoredFrom: string
    backup: string
    size: number
    mtime: string
  }>(`/api/files/${encodeURIComponent(name)}/restore`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ snapshot }),
  })
}

/**
 * 逐帧读取 SSE。delta 的分块粒度不固定，调用方必须做纯字符串拼接，
 * 不能插入任何空格或换行。
 */
async function readSse(
  response: Response,
  onFrame: (payload: Record<string, unknown>) => void,
): Promise<void> {
  if (!response.body) throw new ApiError('当前环境不支持流式响应', 'NO_STREAM_BODY')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const flushFrame = (raw: string) => {
    const dataLines = raw.split('\n').filter((line) => line.startsWith('data:'))
    if (dataLines.length === 0) return
    const payload = dataLines.map((line) => line.slice(5).trim()).join('\n')
    if (!payload) return
    try {
      onFrame(JSON.parse(payload) as Record<string, unknown>)
    } catch {
      // 单帧解析失败不影响整条流
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        flushFrame(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) flushFrame(buffer)
  } finally {
    reader.releaseLock()
  }
}

export async function streamGenerate(
  input: GenerateInput,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/ai/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(input),
    signal,
  })

  if (!response.ok) throw await toApiError(response)
  await readSse(response, (payload) => onEvent(payload as StreamEvent))
}

/** 多轮探讨。上下文由调用方从编辑器内存取，服务端不读文件。 */
export async function streamChat(
  input: ChatInput,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/ai/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(input),
    signal,
  })

  if (!response.ok) throw await toApiError(response)
  await readSse(response, (payload) => onEvent(payload as ChatEvent))
}

/* ------------------------------------------------------------------ *
 * 推演舱：后台自查。任务与报告都不经过 AI 的流式通道，用轮询。
 * ------------------------------------------------------------------ */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled'

export interface JobRecord {
  id: string
  kind: 'consistency'
  status: JobStatus
  file: string
  fileTitle: string
  cards: string[]
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  error?: { code: string; message: string }
  usage?: UsageInfo
  /** 产物在 studio/.inbox 下的文件名 */
  report?: string
  summary?: string
  sentChars?: number
}

/** 待审报告：机器产物，已读＝移到 studio/reports/ 留档。 */
export interface InboxItem {
  name: string
  kind: string
  status: string
  file: string
  title: string
  cards: string[]
  generatedAt: string
  model: string
  job: string
  summary: string
  size: number
  mtime: string
}

export function fetchJobs(): Promise<{ jobs: JobRecord[] }> {
  return request<{ jobs: JobRecord[] }>('/api/jobs')
}

/** 对一章正文发起「单章 × 卡片一致性」检查。 */
export function createJob(file: string): Promise<{ job: JobRecord }> {
  return request<{ job: JobRecord }>('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ file }),
  })
}

export function cancelJob(id: string): Promise<{ ok: boolean; job: JobRecord | null }> {
  return request<{ ok: boolean; job: JobRecord | null }>(
    `/api/jobs/${encodeURIComponent(id)}/cancel`,
    { method: 'POST' },
  )
}

export function fetchInbox(): Promise<{ items: InboxItem[] }> {
  return request<{ items: InboxItem[] }>('/api/inbox')
}

export function readInbox(name: string): Promise<{ item: InboxItem; content: string }> {
  return request<{ item: InboxItem; content: string }>(`/api/inbox/${encodeURIComponent(name)}`)
}

/** 已读：移动到 studio/reports/，不删除。 */
export function archiveInbox(name: string): Promise<{ ok: boolean; archivedTo: string }> {
  return request<{ ok: boolean; archivedTo: string }>(
    `/api/inbox/${encodeURIComponent(name)}/archive`,
    { method: 'POST' },
  )
}
