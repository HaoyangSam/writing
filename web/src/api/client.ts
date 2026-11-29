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

export interface HealthInfo {
  ok: boolean
  model: string
  hasApiKey: boolean
}

export interface GenerateInput {
  selection: string
  before: string
  after: string
  instruction: string
  file: string
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'truncated' }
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
 * 逐帧解析 SSE。delta 的分块粒度不固定，调用方必须做纯字符串拼接，
 * 不能插入任何空格或换行。
 */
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
      onEvent(JSON.parse(payload) as StreamEvent)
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
