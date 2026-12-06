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

export interface HealthInfo {
  ok: boolean
  model: string
  /** 思考模型（没配就等于普通模型）；前端据此决定深度思考开关是否可点 */
  thinkingModel?: string
  jobThinking?: boolean
  hasApiKey: boolean
}

/** 文风列表：默认文风 + style-profiles 下的每个可用目录。 */
export interface StyleProfileInfo {
  id: string
  chars: number
  hasSummary: boolean
  hasExamples: boolean
  active: boolean
}

export interface StyleCatalog {
  active: string
  budget: number
  default: {
    chars: number
    source: 'manual' | 'auto' | 'manual+auto' | null
    files: string[]
  }
  profiles: StyleProfileInfo[]
}

export function fetchStyleProfiles(): Promise<StyleCatalog> {
  return request<StyleCatalog>('/api/style/profiles')
}

/** 切换文风：只改 studio/style.json，下一次生成立即生效。 */
export function setActiveStyle(id: string): Promise<{ ok: boolean } & StyleCatalog> {
  return request<{ ok: boolean } & StyleCatalog>('/api/style/active', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ id }),
  })
}

export interface GenerateInput {
  selection: string
  before: string
  after: string
  instruction: string
  file: string
  /** 勾选的卡片，前端把内容带上，后端不按 id 读文件 */
  cards?: Array<{ name: string; role: string; summary: string }>
}

/** 故事板「写一段」：不替换选区，产物只回到前端的可编辑文本框。 */
export interface ExpandInput {
  instruction: string
  context?: string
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

/** 删除正文：后端移到 workspace/.trash/，并摘掉卡片上的章节引用。 */
export interface FileDeleteResult {
  ok: boolean
  name: string
  /** 相对项目根目录的回收站路径，用于状态栏提示 */
  trashedTo: string
  previousMtime: string
  history: 'moved' | 'absent' | 'failed'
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

/** 删除正文：软删到回收站，可手动找回。 */
export function deleteFile(name: string): Promise<FileDeleteResult> {
  return request<FileDeleteResult>(`/api/files/${encodeURIComponent(name)}`, {
    method: 'DELETE',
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

/** 故事板「写一段」：把人物、关系与讨论扩成剧情草稿。 */
export async function streamExpand(
  input: ExpandInput,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${API_BASE}/api/ai/expand`, {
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

/* ------------------------------------------------------------------ *
 * 开局与故事桌：剧本（playbook）是创作产物，只有人点「接受」才落盘；
 * 会话（session）是机器产物，可以自动写入 studio/sessions/。
 * ------------------------------------------------------------------ */

export interface PlaybookCast {
  id: string
  name: string
  role: string
  /** 玩家可见的介绍 */
  public: string
  /** 只有主持人知道，预览里默认折叠 */
  secret: string
  goals: string[]
  inventory: string[]
}

export interface PlaybookScene {
  id: string
  title: string
  location: string
  summary: string
  readAloud: string
  leadsTo: string[]
}

export interface PlaybookClue {
  id: string
  title: string
  detail: string
  sceneId: string
}

export interface PlaybookEnding {
  id: string
  title: string
  summary: string
}

export interface Playbook {
  id: string
  title: string
  subtitle: string
  genre: string
  tone: string
  players: number
  durationMinutes: number
  logline: string
  world: string
  rules: string[]
  /** 基础版开场可点的行动；可能为空 */
  openingChoices: string[]
  cast: PlaybookCast[]
  scenes: PlaybookScene[]
  clues: PlaybookClue[]
  endings: PlaybookEnding[]
  director: string
  createdAt: string
  updatedAt: string
}

export interface PlaybookSummary {
  id: string
  title: string
  subtitle: string
  genre: string
  tone: string
  players: number
  durationMinutes: number
  castCount: number
  sceneCount: number
  clueCount: number
  endingCount: number
  updatedAt: string
}

export interface PlaybookDraftInput {
  genre: string
  tone: string
  players: number
  durationMinutes: number
  wantRole: string
  taboo: string
}

export interface SessionState {
  turn: number
  sceneId: string
  location: string
  knownClues: string[]
  relationships: Record<string, number>
  flags: Record<string, string | number | boolean>
  inventory: string[]
  ended: boolean
  endingId: string
}

export interface SessionPlayer {
  castId: string
  name: string
  role: string
  public: string
  secret: string
  goals: string[]
}

export interface SessionMemory {
  summary: string
  throughTurn: number
  updatedAt: string
}

export interface SessionRecord {
  id: string
  playbookId: string
  playbookTitle: string
  player: SessionPlayer
  initial: { player: SessionPlayer; state: SessionState }
  state: SessionState
  /** 长局的滚动摘要；老会话可能没有 */
  memory?: SessionMemory
  createdAt: string
  updatedAt: string
}

export interface SessionDialogue {
  speaker: string
  text: string
}

export interface SessionEvent {
  turn: number
  at: string
  action: string
  narration: string
  dialogue: SessionDialogue[]
  suggestedActions: string[]
  stateBefore: SessionState
  stateAfter: SessionState
  /** 这一回合触发了不泄底自检并自动重写过 */
  guard?: { retried: boolean; blockedHits: number }
}

export interface SessionSummary {
  id: string
  playbookId: string
  playbookTitle: string
  playerName: string
  playerRole: string
  turn: number
  ended: boolean
  playbookExists: boolean
  updatedAt: string
}

export function listPlaybooks(): Promise<{ playbooks: PlaybookSummary[] }> {
  return request<{ playbooks: PlaybookSummary[] }>('/api/playbooks')
}

export function fetchPlaybook(id: string): Promise<{ ok: boolean; playbook: Playbook }> {
  return request<{ ok: boolean; playbook: Playbook }>(
    `/api/playbooks/${encodeURIComponent(id)}`,
  )
}

/** 生成草稿：只进内存预览，不写 studio/playbooks/。 */
export function draftPlaybook(
  input: PlaybookDraftInput,
): Promise<{ ok: boolean; draft: Playbook; usage: UsageInfo }> {
  return request<{ ok: boolean; draft: Playbook; usage: UsageInfo }>('/api/playbooks/draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(input),
  })
}

/** 用户点「接受」后才调用；服务端会分配 id 并写 playbook.json / playbook.md。 */
export function savePlaybook(draft: Playbook): Promise<{ ok: boolean; playbook: Playbook }> {
  return request<{ ok: boolean; playbook: Playbook }>('/api/playbooks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ playbook: draft }),
  })
}

export function deletePlaybook(id: string): Promise<{ ok: boolean; trashedTo: string }> {
  return request<{ ok: boolean; trashedTo: string }>(
    `/api/playbooks/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

/** 编辑已保存剧本：id 不变，旧版本进 .history/，正在玩的会话不会被改断。 */
export function updatePlaybook(
  id: string,
  playbook: Playbook,
): Promise<{ ok: boolean; playbook: Playbook; snapshot: string }> {
  return request<{ ok: boolean; playbook: Playbook; snapshot: string }>(
    `/api/playbooks/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ playbook }),
    },
  )
}

export function listSessions(): Promise<{ sessions: SessionSummary[] }> {
  return request<{ sessions: SessionSummary[] }>('/api/sessions')
}

export function createSession(
  playbookId: string,
  castId: string,
  playerName?: string,
): Promise<{ ok: boolean; session: SessionRecord; playbook: Playbook; events: SessionEvent[] }> {
  return request<{ ok: boolean; session: SessionRecord; playbook: Playbook; events: SessionEvent[] }>(
    '/api/sessions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ playbookId, castId, playerName }),
    },
  )
}

/* ------------------------------------------------------------------ *
 * 基础版：内置故事与一键开局。不暴露剧本、卡片等概念。
 * ------------------------------------------------------------------ */

export interface BasicDemoCast {
  id: string
  name: string
  role: string
  public: string
}

export interface BasicDemo {
  id: string
  cover: 'harbor' | 'post'
  hook: string
  title: string
  subtitle: string
  genre: string
  tone: string
  durationMinutes: number
  players: number
  logline: string
  cast: BasicDemoCast[]
}

export function listBasicDemos(): Promise<{ demos: BasicDemo[] }> {
  return request<{ demos: BasicDemo[] }>('/api/basic/demos')
}

export function startBasicDemo(
  demoId: string,
  castId?: string,
  playerName?: string,
): Promise<{ ok: boolean; session: SessionRecord; playbook: Playbook; events: SessionEvent[] }> {
  return request<{ ok: boolean; session: SessionRecord; playbook: Playbook; events: SessionEvent[] }>(
    `/api/basic/demos/${encodeURIComponent(demoId)}/start`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ castId, playerName }),
    },
  )
}

export function readSession(id: string): Promise<{
  ok: boolean
  session: SessionRecord
  playbook: Playbook
  events: SessionEvent[]
}> {
  return request<{
    ok: boolean
    session: SessionRecord
    playbook: Playbook
    events: SessionEvent[]
  }>(`/api/sessions/${encodeURIComponent(id)}`)
}

export function actOnSession(
  id: string,
  action: string,
): Promise<{ ok: boolean; session: SessionRecord; playbook: Playbook; event: SessionEvent }> {
  return request<{ ok: boolean; session: SessionRecord; playbook: Playbook; event: SessionEvent }>(
    `/api/sessions/${encodeURIComponent(id)}/act`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action }),
    },
  )
}

export function rollbackSession(id: string): Promise<{
  ok: boolean
  session: SessionRecord
  playbook: Playbook
  removedTurn: number
}> {
  return request<{
    ok: boolean
    session: SessionRecord
    playbook: Playbook
    removedTurn: number
  }>(`/api/sessions/${encodeURIComponent(id)}/rollback`, { method: 'POST' })
}

export function fetchSessionTranscript(id: string): Promise<{ ok: boolean; content: string }> {
  return request<{ ok: boolean; content: string }>(
    `/api/sessions/${encodeURIComponent(id)}/transcript`,
  )
}

/** 删除一局记录：软删到 studio/sessions/.trash/，剧本与卡片不受影响。 */
export function deleteSession(id: string): Promise<{ ok: boolean; trashedTo: string }> {
  return request<{ ok: boolean; trashedTo: string }>(
    `/api/sessions/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
}

/** 从本局逐字稿提炼出来的设定卡草稿：还没入库，需要玩家勾选后逐张保存。 */
export interface ExtractedCardDraft {
  name: string
  role: string
  summary: string
  body: string
}

/** 提取设定卡：只返回草稿，不写 studio/cards/；入库仍走 createCard。 */
export function extractSessionCards(
  id: string,
): Promise<{ ok: boolean; cards: ExtractedCardDraft[]; usage: UsageInfo }> {
  return request<{ ok: boolean; cards: ExtractedCardDraft[]; usage: UsageInfo }>(
    `/api/sessions/${encodeURIComponent(id)}/extract`,
    { method: 'POST' },
  )
}

/** 探讨区片段/回复 → 单张卡片字段建议：只给建议，不写库；入库仍走 createCard。 */
export interface ExtractedCardFields {
  name: string
  role: string
  summary: string
  status: string
  body: string
}

export function extractCardFields(input: {
  raw: string
  source: 'fragment' | 'reply'
  lastUserText?: string
}): Promise<{ ok: boolean; card: ExtractedCardFields; usage: UsageInfo }> {
  return request<{ ok: boolean; card: ExtractedCardFields; usage: UsageInfo }>(
    '/api/ai/extract-card',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(input),
    },
  )
}

/** 生成候选的即时设定核对：只返回报告，不写任何文件；失败由调用方静默跳过。 */
export interface CandidateCheckResult {
  ok: boolean
  text: string
  summary: string
  usage: UsageInfo
}

export function checkCandidate(input: {
  content: string
  file?: string
  cards: Array<{ name: string; role: string; summary: string }>
}): Promise<CandidateCheckResult> {
  return request<CandidateCheckResult>('/api/ai/check-candidate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(input),
  })
}

/** 生成候选的新实体检测：只返回建议，不写卡；失败由调用方静默跳过。 */
export interface DetectedEntity {
  name: string
  role: string
  summary: string
}

export function detectNewEntities(input: {
  content: string
  existingNames: string[]
}): Promise<{ ok: boolean; entities: DetectedEntity[]; usage: UsageInfo }> {
  return request<{ ok: boolean; entities: DetectedEntity[]; usage: UsageInfo }>(
    '/api/ai/detect-new-entities',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(input),
    },
  )
}

/** 生成候选的状态更新建议：只返回建议，不写卡；失败由调用方静默跳过。 */
export interface StatusSuggestion {
  cardName: string
  currentStatus: string
  suggestedStatus: string
  reason: string
}

export function suggestStatusUpdates(input: {
  content: string
  cards: Array<{ name: string; role: string; summary: string; status: string }>
}): Promise<{ ok: boolean; updates: StatusSuggestion[]; usage: UsageInfo }> {
  return request<{ ok: boolean; updates: StatusSuggestion[]; usage: UsageInfo }>(
    '/api/ai/suggest-status',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(input),
    },
  )
}

/* ------------------------------------------------------------------ *
 * 故事板：人物来自卡片，关系与位置存在 studio/storyboard.json。
 * 图上的修改只有点「保存」才落盘。
 * ------------------------------------------------------------------ */

export interface StoryboardNode {
  /** 归一化坐标 0–1 */
  x: number
  y: number
}

export interface StoryboardEdge {
  id: string
  /** 卡片文件名 */
  from: string
  to: string
  label: string
  intensity: number
  note: string
}

export interface StoryboardData {
  version: 1
  updatedAt: string
  nodes: Record<string, StoryboardNode>
  edges: StoryboardEdge[]
}

export interface StoryboardResponse extends StoryboardData {
  /** 关系里指向已删除卡片的文件名；保存时这些关系会被丢弃 */
  missing: string[]
  warning: string | null
}

export function fetchStoryboard(): Promise<StoryboardResponse> {
  return request<StoryboardResponse>('/api/storyboard')
}

export function saveStoryboard(
  data: Pick<StoryboardData, 'nodes' | 'edges'>,
): Promise<{ ok: boolean; data: StoryboardData; dropped: number }> {
  return request<{ ok: boolean; data: StoryboardData; dropped: number }>('/api/storyboard', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(data),
  })
}
