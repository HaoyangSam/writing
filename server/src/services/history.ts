import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'
import { IO_CONCURRENCY, mapLimit } from './async'

/**
 * 版本历史只保存正文的旧副本，不维护数据库。
 * 每个正文文件在 workspace/.history/<完整文件名>/ 下最多保留 30 个快照。
 */
export const MAX_HISTORY_SNAPSHOTS = 30
const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024

export interface HistoryEntry {
  snapshot: string
  size: number
  mtime: string
}

interface StoredSnapshot extends HistoryEntry {
  mtimeMs: number
}

export class HistoryError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'HistoryError'
    this.code = code
    this.status = status
  }
}

function invalidName(): HistoryError {
  return new HistoryError('INVALID_NAME', '文件名不合法', 400)
}

function assertSnapshotOwner(name: string): void {
  if (!name || name.length > 120) throw invalidName()
  if (name !== basename(name)) throw invalidName()
  if (!name.toLowerCase().endsWith('.md')) throw invalidName()
  if (name.startsWith('.')) throw invalidName()
  if (name.includes('\0')) throw invalidName()
}

function assertSnapshotName(name: string, snapshot: string): void {
  assertSnapshotOwner(name)

  if (!snapshot || snapshot.length > 180) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照名不合法', 400)
  }
  if (snapshot !== basename(snapshot) || snapshot.startsWith('.')) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照名不合法', 400)
  }

  const prefix = `${name.slice(0, -3)}_`
  if (!snapshot.startsWith(prefix)) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照不属于当前文件', 400)
  }

  const rest = snapshot.slice(prefix.length)
  const match = /^(\d{8})_(\d{6})(?:_\d+)?\.md$/.exec(rest)
  if (!match) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照名不合法', 400)
  }
  if (!isValidTimestamp(match[1], match[2])) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照时间不合法', 400)
  }
}

function isValidTimestamp(datePart: string, timePart: string): boolean {
  const year = Number(datePart.slice(0, 4))
  const month = Number(datePart.slice(4, 6))
  const day = Number(datePart.slice(6, 8))
  const hour = Number(timePart.slice(0, 2))
  const minute = Number(timePart.slice(2, 4))
  const second = Number(timePart.slice(4, 6))

  const date = new Date(year, month - 1, day, hour, minute, second)
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hour &&
    date.getMinutes() === minute &&
    date.getSeconds() === second
  )
}

function formatTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function historyDirFor(name: string): string {
  assertSnapshotOwner(name)
  const dir = resolve(config.historyDir, name)
  const rel = relative(config.workspaceDir, dir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw invalidName()
  return dir
}

function snapshotPathFor(name: string, snapshot: string): string {
  assertSnapshotName(name, snapshot)
  const dir = historyDirFor(name)
  const absolute = resolve(dir, snapshot)
  const rel = relative(dir, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new HistoryError('INVALID_SNAPSHOT', '历史快照路径不合法', 400)
  }
  return absolute
}

function isSnapshotFor(name: string, snapshot: string): boolean {
  try {
    assertSnapshotName(name, snapshot)
    return true
  } catch {
    return false
  }
}

function normalizeFsError(error: unknown, fallbackCode: string, fallbackMessage: string): HistoryError {
  if (error instanceof HistoryError) return error
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return new HistoryError('FILE_LOCKED', '文件正被其他程序占用，请关闭后重试', 423)
  }
  if (code === 'ENOENT') {
    return new HistoryError('SNAPSHOT_NOT_FOUND', '历史快照不存在', 404)
  }
  return new HistoryError(fallbackCode, fallbackMessage, 500)
}

async function collectSnapshots(name: string): Promise<StoredSnapshot[]> {
  const dir = historyDirFor(name)

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw normalizeFsError(error, 'HISTORY_UNAVAILABLE', '无法读取历史目录')
  }

  const names = entries
    .filter((entry) => entry.isFile() && isSnapshotFor(name, entry.name))
    .map((entry) => entry.name)

  const records = await mapLimit(names, IO_CONCURRENCY, async (snapshot): Promise<StoredSnapshot | null> => {
    try {
      const info = await stat(resolve(dir, snapshot))
      if (!info.isFile()) return null
      return {
        snapshot,
        size: info.size,
        mtime: info.mtime.toISOString(),
        mtimeMs: info.mtimeMs,
      }
    } catch {
      // 文件刚被清理或不可读，跳过即可
      return null
    }
  })

  const snapshots = records.filter((item): item is StoredSnapshot => item !== null)
  snapshots.sort((a, b) => b.mtimeMs - a.mtimeMs || b.snapshot.localeCompare(a.snapshot))
  return snapshots
}

/**
 * 清理超过上限的旧快照。清理失败不影响正文保存，只记录日志。
 * protectSnapshot 用于恢复流程：当前正在恢复的快照不能被本次清理删掉。
 */
async function pruneSnapshots(name: string, protectSnapshot?: string): Promise<void> {
  const snapshots = await collectSnapshots(name)
  if (snapshots.length <= MAX_HISTORY_SNAPSHOTS) return

  const oldestFirst = [...snapshots].sort(
    (a, b) => a.mtimeMs - b.mtimeMs || a.snapshot.localeCompare(b.snapshot),
  )
  let excess = snapshots.length - MAX_HISTORY_SNAPSHOTS

  for (const item of oldestFirst) {
    if (excess <= 0) break
    if (protectSnapshot && item.snapshot === protectSnapshot) continue
    try {
      await unlink(resolve(historyDirFor(name), item.snapshot))
      excess -= 1
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        console.warn(`[history] 清理旧快照失败：${item.snapshot}`, error)
      }
    }
  }
}

/**
 * 在覆盖正文前复制旧文件。复制失败会抛出 HistoryError，调用方必须中止写入。
 * 文件不存在时返回 null，由调用方决定是否允许继续。
 */
export async function createSnapshot(name: string, protectSnapshot?: string): Promise<string | null> {
  assertSnapshotOwner(name)
  const source = resolve(config.workspaceDir, name)

  try {
    const info = await stat(source)
    if (!info.isFile()) {
      throw new HistoryError('FILE_NOT_FOUND', '文件不存在，不能写入', 404)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw normalizeFsError(error, 'SNAPSHOT_FAILED', '无法创建历史快照，已中止写入')
  }

  const dir = historyDirFor(name)
  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    throw normalizeFsError(error, 'SNAPSHOT_FAILED', '无法创建历史快照，已中止写入')
  }

  const stamp = formatTimestamp(new Date())
  const base = name.slice(0, -3)

  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const suffix = attempt === 0 ? '' : `_${String(attempt).padStart(2, '0')}`
    const snapshot = `${base}_${stamp}${suffix}.md`
    const target = resolve(dir, snapshot)

    try {
      // COPYFILE_EXCL 保证并发保存时不会互相覆盖同一秒内的快照。
      await copyFile(source, target, constants.COPYFILE_EXCL)
      await pruneSnapshots(name, protectSnapshot).catch((error) => {
        console.warn('[history] 创建快照后的清理失败，已忽略：', error)
      })
      return snapshot
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw normalizeFsError(error, 'SNAPSHOT_FAILED', '无法创建历史快照，已中止写入')
    }
  }

  throw new HistoryError('SNAPSHOT_FAILED', '同一秒内快照过多，无法创建历史快照', 500)
}

/** 删除一个刚创建但最终没有用于覆盖的快照（例如写入前检测到并发冲突）。 */
export async function deleteSnapshot(name: string, snapshot: string): Promise<void> {
  const absolute = snapshotPathFor(name, snapshot)
  try {
    await unlink(absolute)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw normalizeFsError(error, 'HISTORY_UNAVAILABLE', '无法清理历史快照')
  }
}

/**
 * 正文改名的附属动作：历史目录跟着搬。
 *
 * 快照文件名里带的是旧文件名（`旧名_时间戳.md`），所以目录搬过去还不够，
 * 目录里每个快照的前缀也得一起换，否则校验会认定它们不属于新文件、一份都列不出来。
 * 目标目录已存在时不动——两段历史搅在一起比留一段孤儿历史更糟。
 */
export async function relocateHistory(
  from: string,
  to: string,
): Promise<'moved' | 'absent' | 'conflict'> {
  const fromDir = historyDirFor(from)
  const toDir = historyDirFor(to)

  try {
    const info = await stat(fromDir)
    if (!info.isDirectory()) return 'absent'
  } catch {
    return 'absent'
  }

  try {
    await stat(toDir)
    return 'conflict'
  } catch {
    // 目标不存在才继续
  }

  try {
    await rename(fromDir, toDir)
  } catch {
    return 'conflict'
  }

  const oldStem = from.slice(0, -3)
  const newStem = to.slice(0, -3)
  const entries = await readdir(toDir).catch(() => [] as string[])

  for (const entry of entries) {
    if (!entry.startsWith(`${oldStem}_`) || !entry.toLowerCase().endsWith('.md')) continue
    const target = `${newStem}_${entry.slice(oldStem.length + 1)}`
    await rename(resolve(toDir, entry), resolve(toDir, target)).catch((error) => {
      console.warn(`[history] 重命名快照失败：${entry}`, error)
    })
  }

  return 'moved'
}

/** 列出某个文件的历史快照，最新的在前。 */
export async function listSnapshots(name: string): Promise<HistoryEntry[]> {
  const snapshots = await collectSnapshots(name)
  return snapshots.map(({ snapshot, size, mtime }) => ({ snapshot, size, mtime }))
}

/** 读取一个历史快照的完整正文，用于前端预览。 */
export async function readSnapshot(
  name: string,
  snapshot: string,
): Promise<{ snapshot: string; content: string; size: number; mtime: string }> {
  const absolute = snapshotPathFor(name, snapshot)

  try {
    const info = await stat(absolute)
    if (!info.isFile()) {
      throw new HistoryError('SNAPSHOT_NOT_FOUND', '历史快照不存在', 404)
    }
    if (info.size > MAX_SNAPSHOT_BYTES) {
      throw new HistoryError('CONTENT_TOO_LARGE', '历史快照超过 5MB 上限', 413)
    }
    const content = await readFile(absolute, 'utf8')
    return { snapshot, content, size: info.size, mtime: info.mtime.toISOString() }
  } catch (error) {
    throw normalizeFsError(error, 'HISTORY_UNAVAILABLE', '无法读取历史快照')
  }
}
