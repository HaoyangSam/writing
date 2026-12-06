import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from '../config'
import { IO_CONCURRENCY, mapLimit } from './async'
import { toCardRecord } from './cards'
import { resolveCardPath } from './cardStore'
import { runConsistencyCheck, extractSummary, toCheckCard, type CheckCard } from './deduction'
import { DeepseekError } from './deepseek'
import { writeInboxReport } from './inbox'
import { tryAcquireBatchSlot } from './limit'

/**
 * 推演舱的任务状态机。
 *
 * 本地 Node 没有守护进程：合盖、重启、改一行源码触发 tsx 热重载，任务都可能当场断掉。
 * 所以这里的第一原则不是「跑得快」，而是**任何时候打开应用，任务状态都是明确的**：
 *   queued → running → done | failed | cancelled
 *                       └─ 重启后由 recoverJobs() 从 running 纠正为 interrupted
 * 绝不允许出现「显示运行中、其实早就没了」的幽灵任务。
 */

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled'

export interface JobError {
  code: string
  message: string
}

export interface JobUsage {
  promptTokens: number
  completionTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  reasoningTokens?: number
}

export interface JobRecord {
  id: string
  kind: 'consistency'
  status: JobStatus
  file: string
  fileTitle: string
  /** 发起时本章关联的卡片文件名，用来在报告里交代「拿什么查的」 */
  cards: string[]
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  error?: JobError
  usage?: JobUsage
  /** 产物在 .inbox 下的文件名 */
  report?: string
  summary?: string
  sentChars?: number
}

/** 超过这个数就清理最老的终态任务；任务记录是日志，不是数据库。 */
const MAX_JOBS_KEPT = 200
/** 交互在跑时批处理多久探一次。 */
const RETRY_DELAY_MS = 2_000
/** 未完成任务的硬上限，防手抖连点把队列堆成一屏。 */
export const MAX_PENDING_JOBS = 10

const JOB_ID_PATTERN = /^job_\d{8}_\d{6}_[a-z0-9]{4}$/

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function stamp(date = new Date()): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function now(): string {
  return new Date().toISOString()
}

function jobPath(id: string): string {
  if (!JOB_ID_PATTERN.test(id)) throw new Error('任务编号不合法')
  return resolve(config.jobsDir, `${id}.json`)
}

/** 先写临时文件再改名：进程在写盘中途被拔电，也不会留下半截 JSON。 */
async function persist(record: JobRecord): Promise<void> {
  await mkdir(config.jobsDir, { recursive: true })
  const target = jobPath(record.id)
  const tmp = `${target}.tmp`
  await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  await rename(tmp, target)
}

function isJobRecord(value: unknown): value is JobRecord {
  if (!value || typeof value !== 'object') return false
  const job = value as Partial<JobRecord>
  return (
    typeof job.id === 'string' &&
    JOB_ID_PATTERN.test(job.id) &&
    typeof job.file === 'string' &&
    typeof job.status === 'string' &&
    typeof job.createdAt === 'string'
  )
}

export async function getJob(id: string): Promise<JobRecord | null> {
  try {
    const raw = await readFile(jobPath(id), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return isJobRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function listJobs(limit = 50): Promise<JobRecord[]> {
  let entries
  try {
    entries = await readdir(config.jobsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const ids = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name.slice(0, -5))
    .filter((id) => JOB_ID_PATTERN.test(id))

  const records = await mapLimit(ids, IO_CONCURRENCY, (id) => getJob(id))
  const jobs = records.filter((job): job is JobRecord => job !== null)

  jobs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  return jobs.slice(0, limit)
}

async function updateJob(id: string, patch: Partial<JobRecord>): Promise<JobRecord | null> {
  const current = await getJob(id)
  if (!current) return null
  const next: JobRecord = { ...current, ...patch, updatedAt: now() }
  await persist(next)
  return next
}

export async function pendingJobCount(): Promise<number> {
  const jobs = await listJobs(MAX_JOBS_KEPT)
  return jobs.filter((job) => job.status === 'queued' || job.status === 'running').length
}

export async function createJob(input: {
  file: string
  cards: string[]
}): Promise<JobRecord> {
  const createdAt = now()
  const record: JobRecord = {
    id: `job_${stamp()}_${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`,
    kind: 'consistency',
    status: 'queued',
    file: input.file,
    fileTitle: input.file.replace(/\.md$/i, ''),
    cards: [...new Set(input.cards)],
    createdAt,
    updatedAt: createdAt,
  }

  await persist(record)
  void pruneJobs()
  kickRunner()

  return record
}

/** 只清终态任务，且永远保留最近的一批：日志可以稀，不能丢正在跑的证据。 */
async function pruneJobs(): Promise<void> {
  // 必须读全量：只读最近 220 条会让更早的记录永远漏网，容量只增不减。
  const jobs = await listJobs(Number.MAX_SAFE_INTEGER)
  if (jobs.length <= MAX_JOBS_KEPT) return
  const terminal = (status: JobStatus) =>
    status === 'done' || status === 'failed' || status === 'cancelled' || status === 'interrupted'
  // 保留最新 MAX_JOBS_KEPT 个终态，只删更老的；未完成任务不在候选里。
  const removable = jobs.filter((job) => terminal(job.status)).slice(MAX_JOBS_KEPT)
  for (const job of removable) {
    try {
      await unlink(jobPath(job.id))
    } catch {
      // 已经被删就算了
    }
  }
}

export type CancelResult =
  | { outcome: 'cancelled'; job: JobRecord | null }
  | { outcome: 'not_found' }
  | { outcome: 'not_cancellable'; job: JobRecord }

export async function cancelJob(id: string): Promise<CancelResult> {
  const job = await getJob(id)
  if (!job) return { outcome: 'not_found' }

  if (job.status === 'queued') {
    const next = await updateJob(id, {
      status: 'cancelled',
      finishedAt: now(),
      error: { code: 'CANCELLED', message: '启动前被取消，没有产生任何调用' },
    })
    return { outcome: 'cancelled', job: next }
  }

  if (job.status === 'running' && running?.id === id) {
    // 真正的中断由执行者的 catch 落盘，这里只负责掐电。
    running.controller.abort()
    return { outcome: 'cancelled', job }
  }

  return { outcome: 'not_cancellable', job }
}

/* ------------------------------------------------------------------ *
 * 队列与执行
 * ------------------------------------------------------------------ */

let running: { id: string; controller: AbortController } | null = null
let ticking = false
let retryTimer: NodeJS.Timeout | null = null

/**
 * 唤醒队列。任何会让「队列可能非空」的动作之后都要叫一声：
 * 建任务、任务结束、服务启动。重复调用安全。
 */
export function kickRunner(): void {
  if (ticking || running) return
  if (retryTimer) return
  void tick()
}

async function tick(): Promise<void> {
  if (ticking || running) return
  ticking = true

  try {
    const jobs = await listJobs(MAX_JOBS_KEPT)
    const next = jobs
      .filter((job) => job.status === 'queued')
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0]

    if (!next) return

    const release = tryAcquireBatchSlot()
    if (!release) {
      // 交互优先：用户正在改写时，批处理不抢槽，两秒后再看。
      retryTimer = setTimeout(() => {
        retryTimer = null
        void tick()
      }, RETRY_DELAY_MS)
      return
    }

    const controller = new AbortController()
    running = { id: next.id, controller }
    try {
      await execute(next.id, controller.signal)
    } finally {
      running = null
      release()
    }
  } finally {
    ticking = false
  }

  // 队列里可能还有下一个，继续。
  kickRunner()
}

async function loadCards(files: string[]): Promise<CheckCard[]> {
  const records = await mapLimit(files, IO_CONCURRENCY, async (file): Promise<CheckCard | null> => {
    try {
      const absolute = resolveCardPath(file)
      const [raw, info] = await Promise.all([readFile(absolute, 'utf8'), stat(absolute)])
      return toCheckCard(toCardRecord(file, raw, info.mtime.toISOString()))
    } catch {
      // 卡片可能刚被删掉：跳过而不是让整个任务失败
      return null
    }
  })
  return records.filter((card): card is CheckCard => card !== null)
}

async function execute(id: string, signal: AbortSignal): Promise<void> {
  const job = await getJob(id)
  // 排到它之前就被取消了
  if (!job || job.status !== 'queued') return

  await updateJob(id, { status: 'running', startedAt: now() })

  try {
    let content: string
    try {
      content = await readFile(resolve(config.workspaceDir, job.file), 'utf8')
    } catch {
      throw new DeepseekError('这一章的正文已经不在 workspace 里了', 'FILE_NOT_FOUND')
    }

    const cards = await loadCards(job.cards)
    if (cards.length === 0) {
      throw new DeepseekError(
        '本章关联的卡片都不在了（可能被删除或改名）。先去卡片流重新挂一遍。',
        'NO_CARDS',
      )
    }

    const result = await runConsistencyCheck(
      { file: job.file, content, cards },
      signal,
    )

    if (!result.text) {
      throw new DeepseekError('模型返回了空报告', 'EMPTY_REPORT')
    }

    const summary = extractSummary(result.text)
    const report = await writeInboxReport({
      kind: 'consistency',
      file: job.file,
      title: job.fileTitle,
      cards: cards.map((card) => card.name),
      job: job.id,
      model: result.model,
      thinking: result.thinking,
      summary,
      body: result.text,
    })

    await updateJob(id, {
      status: 'done',
      finishedAt: now(),
      report,
      summary,
      usage: result.usage,
      sentChars: result.sentChars,
      error: undefined,
    })
  } catch (error) {
    if (signal.aborted) {
      await updateJob(id, {
        status: 'cancelled',
        finishedAt: now(),
        error: { code: 'CANCELLED', message: '被手动中断，未产生报告；正文与卡片未受影响' },
      })
      return
    }

    const code = error instanceof DeepseekError ? error.code : 'JOB_FAILED'
    const message = error instanceof Error ? error.message : '未知错误'
    await updateJob(id, {
      status: 'failed',
      finishedAt: now(),
      error: { code, message },
    })
  }
}

/**
 * 启动时调用：把上一个进程留下的 running 全部纠正成 interrupted。
 * 幂等，重复调用只会在第一次真的改到东西。
 */
export async function recoverJobs(): Promise<{ interrupted: number; queued: number }> {
  const jobs = await listJobs(MAX_JOBS_KEPT)
  let interrupted = 0
  let queued = 0

  for (const job of jobs) {
    if (job.status === 'running') {
      await updateJob(job.id, {
        status: 'interrupted',
        finishedAt: now(),
        error: {
          code: 'INTERRUPTED',
          message: '服务重启导致任务中断，没有产生报告；正文与卡片未受影响，可重试',
        },
      })
      interrupted += 1
    } else if (job.status === 'queued') {
      queued += 1
    }
  }

  return { interrupted, queued }
}
