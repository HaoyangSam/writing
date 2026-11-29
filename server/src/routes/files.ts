import { Router, type Response } from 'express'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import type { Stats } from 'node:fs'
import { config } from '../config'
import { migrateChapterRefs } from '../services/chapterRefs'
import {
  HistoryError,
  createSnapshot,
  deleteSnapshot,
  listSnapshots,
  readSnapshot,
  relocateHistory,
} from '../services/history'

export const filesRouter = Router()

const MAX_NAME_LENGTH = 120
const MAX_CONTENT_BYTES = 5 * 1024 * 1024
const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

interface FileMeta {
  name: string
  size: number
  mtime: string
}

/**
 * 只接受 workspace 下的单层 .md 文件名。
 * 任何路径分隔符、盘符、上级目录写法都会在此被拒绝。
 */
function isValidMdName(name: string): boolean {
  if (!name || name.length > MAX_NAME_LENGTH) return false
  // basename 检查：含 "/"、"\"、盘符的名字都会与原串不等
  if (name !== basename(name)) return false
  if (name === '.' || name === '..') return false
  if (!name.toLowerCase().endsWith('.md')) return false
  if (name.includes('\0')) return false
  // Windows 设备保留名：CON.md、COM1.md、CON.foo.md 都不能作为普通文件名。
  const stem = name.slice(0, -3).split('.')[0]?.trim() ?? ''
  if (WINDOWS_RESERVED_NAME.test(stem)) return false
  // Windows 文件名保留字符
  if (/[<>:"|?*]/.test(name)) return false
  // Windows 不允许以点或空格开头/结尾
  if (/^[. ]/.test(name) || /[. ]$/.test(name)) return false
  return true
}

/** 统一 mtime 序列化入口，读写响应都使用毫秒精度的 ISO 字符串。 */
function mtimeIso(info: Stats): string {
  return info.mtime.toISOString()
}

/**
 * 兼容 Windows 文件系统的亚毫秒精度：前端拿到的是 toISOString() 的毫秒值，
 * 后端 stat 的 mtimeMs 可能带小数，用 1ms 容差比较，避免正常保存误报冲突。
 */
function mtimeMatches(info: Stats, expectedMs: number): boolean {
  return Number.isFinite(expectedMs) && Math.abs(info.mtimeMs - expectedMs) < 1
}

/** 校验后再做一次相对路径逃逸检查，双保险。 */
function resolveSafePath(name: string): string | null {
  if (!isValidMdName(name)) return null
  const absolute = resolve(config.workspaceDir, name)
  const rel = relative(config.workspaceDir, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return absolute
}

/** 把历史层抛出的错误转成统一的 JSON 响应。 */
function sendHistoryError(res: Response, error: unknown): boolean {
  if (!(error instanceof HistoryError)) return false
  res.status(error.status).json({ error: { code: error.code, message: error.message } })
  return true
}

/** 把原子写入过程中的文件占用错误转成 423。 */
function sendWriteError(res: Response, error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    res.status(423).json({ error: { code: 'FILE_LOCKED', message: '文件正被其他程序占用，请关闭后重试' } })
    return true
  }
  return false
}

/**
 * 先写同目录临时文件再 rename，尽量避免写到一半中断导致正文损坏。
 * 调用方负责把锁错误翻译成 HTTP 响应。
 */
async function writeTextAtomic(absolute: string, content: string): Promise<void> {
  const tmpPath = `${absolute}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, absolute)
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined)
    throw error
  }
}

// 列表：只返回合法单层 .md 文件，按修改时间倒序
filesRouter.get('/', async (_req, res, next) => {
  try {
    const entries = await readdir(config.workspaceDir, { withFileTypes: true })
    const files: FileMeta[] = []

    for (const entry of entries) {
      if (!entry.isFile() || !isValidMdName(entry.name)) continue
      try {
        const info = await stat(resolve(config.workspaceDir, entry.name))
        files.push({ name: entry.name, size: info.size, mtime: mtimeIso(info) })
      } catch {
        // 文件刚被删除或不可读，跳过即可
      }
    }

    files.sort((a, b) => (a.mtime < b.mtime ? 1 : -1))
    res.json({ files })
  } catch (error) {
    next(error)
  }
})

// 新建空白文档：用 wx 标志原子创建，已存在则拒绝，不覆盖任何既有正文
filesRouter.post('/', async (req, res, next) => {
  const body = req.body as { name?: unknown } | undefined
  const rawName = typeof body?.name === 'string' ? body.name.trim() : ''
  const absolute = resolveSafePath(rawName)

  if (!absolute) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法，只允许单层 .md 文件名' } })
    return
  }

  try {
    await writeFile(absolute, '', { encoding: 'utf8', flag: 'wx' })
    res.status(201).json({ name: rawName })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      res.status(409).json({ error: { code: 'FILE_EXISTS', message: '同名文件已存在' } })
      return
    }
    next(error)
  }
})

// 历史快照列表：只读，不参与正文写入
filesRouter.get('/:name/history', async (req, res, next) => {
  const name = req.params.name
  if (!resolveSafePath(name)) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  try {
    const snapshots = await listSnapshots(name)
    res.json({ name, snapshots })
  } catch (error) {
    if (sendHistoryError(res, error)) return
    next(error)
  }
})

// 读取单个历史快照，供前端预览；不会返回 workspace 根目录下的正文
filesRouter.get('/:name/history/:snapshot', async (req, res, next) => {
  const name = req.params.name
  const snapshot = req.params.snapshot

  if (!resolveSafePath(name)) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  try {
    const data = await readSnapshot(name, snapshot)
    res.json({ name, ...data })
  } catch (error) {
    if (sendHistoryError(res, error)) return
    next(error)
  }
})

// 恢复历史版本：先备份当前磁盘文件，再用快照内容原子覆盖当前正文。
filesRouter.post('/:name/restore', async (req, res, next) => {
  const name = req.params.name
  const absolute = resolveSafePath(name)

  if (!absolute) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  const body = req.body as { snapshot?: unknown } | undefined
  const snapshot = typeof body?.snapshot === 'string' ? body.snapshot.trim() : ''
  if (!snapshot) {
    res.status(400).json({ error: { code: 'INVALID_SNAPSHOT', message: '请指定要恢复的历史快照' } })
    return
  }

  try {
    // 先读进内存：即使随后清理旧快照时删到了这一份，恢复内容也不会丢。
    const data = await readSnapshot(name, snapshot)
    const backup = await createSnapshot(name, snapshot)

    if (backup === null) {
      res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '当前文件不存在，无法恢复' } })
      return
    }

    await writeTextAtomic(absolute, data.content)
    const info = await stat(absolute)
    res.json({
      ok: true,
      name,
      restoredFrom: snapshot,
      backup,
      size: info.size,
      mtime: mtimeIso(info),
    })
  } catch (error) {
    if (sendHistoryError(res, error)) return
    if (sendWriteError(res, error)) return
    next(error)
  }
})

/**
 * 重命名正文：只搬文件，绝不重写内容。
 *
 * 为什么值得一个专门接口：卡片、大纲、历史目录、编辑器里打开的那个文件，
 * 全都按「文件名」认人。改个名如果只 rename 了磁盘上的文件，别的全成死链——
 * 而且是在用户看不见的地方慢慢腐烂。所以改名必须是一个原子的语义动作：
 *   搬正文 → 搬历史（连同快照前缀）→ 扫描所有卡片，把 chapters 里的旧名换成新名。
 * 卡片迁移失败不回滚正文：正文已经改好了，回滚才是更大的伤害，失败的卡记进 skipped 给作者看。
 */
filesRouter.post('/:name/rename', async (req, res, next) => {
  const name = req.params.name
  const from = resolveSafePath(name)

  if (!from) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  const body = req.body as { newName?: unknown; expectedMtime?: unknown; force?: unknown } | undefined
  const newName = typeof body?.newName === 'string' ? body.newName.trim() : ''
  const to = resolveSafePath(newName)

  if (!to) {
    res.status(400).json({
      error: { code: 'INVALID_NAME', message: '新文件名不合法，只允许单层 .md 文件名' },
    })
    return
  }

  const expectedRaw = body?.expectedMtime
  if (typeof expectedRaw !== 'string' || !expectedRaw.trim()) {
    res.status(400).json({ error: { code: 'EXPECTED_MTIME_REQUIRED', message: '缺少 expectedMtime，无法安全改名' } })
    return
  }
  const expectedMs = Date.parse(expectedRaw.trim())
  if (!Number.isFinite(expectedMs)) {
    res.status(400).json({ error: { code: 'INVALID_EXPECTED_MTIME', message: 'expectedMtime 不是合法时间' } })
    return
  }
  const force = body?.force === true

  let before: Stats
  try {
    before = await stat(from)
  } catch {
    res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在，无法改名' } })
    return
  }

  if (!force && !mtimeMatches(before, expectedMs)) {
    res.status(409).json({
      error: { code: 'FILE_CONFLICT', message: '文件已在别处修改，请确认是否继续改名' },
      currentMtime: mtimeIso(before),
    })
    return
  }

  // 改成同一个名字＝什么也不做，不报错
  if (newName === name) {
    res.json({
      ok: true,
      name,
      previousName: name,
      unchanged: true,
      mtime: mtimeIso(before),
      history: 'absent',
      cards: { updated: [], skipped: [] },
    })
    return
  }

  try {
    await stat(to)
    res.status(409).json({ error: { code: 'FILE_EXISTS', message: '同名文件已存在，换一个名字' } })
    return
  } catch {
    // 目标不存在才继续
  }

  try {
    await rename(from, to)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在，无法改名' } })
      return
    }
    if (sendWriteError(res, error)) return
    next(error)
    return
  }

  // 从这里往下都发生在 rename 之后：任何一步失败都不该把改名结果抹掉
  const history = await relocateHistory(name, newName).catch((error) => {
    console.warn('[history] 改名后搬迁历史目录失败，已忽略：', error)
    return 'conflict' as const
  })

  const cards = await migrateChapterRefs(name, newName).catch((error) => {
    console.warn('[cards] 改名后迁移章节关联失败：', error)
    return { updated: [], skipped: [{ file: '*', reason: 'migration-failed' }] }
  })

  let mtime = mtimeIso(before)
  try {
    mtime = mtimeIso(await stat(to))
  } catch {
    // 文件刚被搬走，用改名前的 mtime 兜底
  }

  res.json({
    ok: true,
    name: newName,
    previousName: name,
    unchanged: false,
    mtime,
    history,
    cards,
  })
})

// 读取单个文件
filesRouter.get('/:name', async (req, res, next) => {
  const name = req.params.name
  const absolute = resolveSafePath(name)

  if (!absolute) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  try {
    const [content, info] = await Promise.all([readFile(absolute, 'utf8'), stat(absolute)])
    res.json({ name, content, mtime: mtimeIso(info) })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在' } })
      return
    }
    next(error)
  }
})

// 整体覆盖写回：唯一的正文落盘入口，只被前端“接受”动作或手动保存调用。
// 写入前必须校验 expectedMtime 并成功创建旧文件快照；任一失败都中止写入。
filesRouter.put('/:name', async (req, res, next) => {
  const name = req.params.name
  const absolute = resolveSafePath(name)

  if (!absolute) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  const body = req.body as { content?: unknown; expectedMtime?: unknown; force?: unknown } | undefined
  const content = body?.content
  if (typeof content !== 'string') {
    res.status(400).json({ error: { code: 'INVALID_BODY', message: 'content 必须是字符串' } })
    return
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    res.status(413).json({ error: { code: 'CONTENT_TOO_LARGE', message: '正文超过 5MB 上限' } })
    return
  }

  const expectedRaw = body?.expectedMtime
  if (typeof expectedRaw !== 'string' || !expectedRaw.trim()) {
    res.status(400).json({ error: { code: 'EXPECTED_MTIME_REQUIRED', message: '缺少 expectedMtime，无法安全覆盖' } })
    return
  }
  const expectedMtime = expectedRaw.trim()
  const expectedMs = Date.parse(expectedMtime)
  if (!Number.isFinite(expectedMs)) {
    res.status(400).json({ error: { code: 'INVALID_EXPECTED_MTIME', message: 'expectedMtime 不是合法时间' } })
    return
  }
  const force = body?.force === true

  let beforeWrite: Stats
  try {
    beforeWrite = await stat(absolute)
  } catch {
    res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在，不能写入' } })
    return
  }

  if (!force && !mtimeMatches(beforeWrite, expectedMs)) {
    res.status(409).json({
      error: { code: 'FILE_CONFLICT', message: '文件已在别处修改，请确认是否覆盖' },
      currentMtime: mtimeIso(beforeWrite),
    })
    return
  }

  try {
    const snapshot = await createSnapshot(name)
    if (snapshot === null) {
      res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在，不能写入' } })
      return
    }

    // 快照创建后再校验一次，缩小“校验通过后、rename 之前文件被外部修改”的窗口。
    const current = await stat(absolute)
    if (!force && !mtimeMatches(current, expectedMs)) {
      await deleteSnapshot(name, snapshot).catch((error) => {
        console.warn('[history] 并发冲突后清理临时快照失败，已忽略：', error)
      })
      res.status(409).json({
        error: { code: 'FILE_CONFLICT', message: '文件已在别处修改，请确认是否覆盖' },
        currentMtime: mtimeIso(current),
      })
      return
    }

    await writeTextAtomic(absolute, content)
    const info = await stat(absolute)
    res.json({
      ok: true,
      name,
      size: info.size,
      mtime: mtimeIso(info),
      snapshot,
    })
  } catch (error) {
    if (sendHistoryError(res, error)) return
    if (sendWriteError(res, error)) return
    next(error)
  }
})
