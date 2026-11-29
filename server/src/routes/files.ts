import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'

export const filesRouter = Router()

const MAX_NAME_LENGTH = 120
const MAX_CONTENT_BYTES = 5 * 1024 * 1024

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
  // Windows 文件名保留字符
  if (/[<>:"|?*]/.test(name)) return false
  // Windows 不允许以点或空格开头/结尾
  if (/^[. ]/.test(name) || /[. ]$/.test(name)) return false
  return true
}

/** 校验后再做一次相对路径逃逸检查，双保险。 */
function resolveSafePath(name: string): string | null {
  if (!isValidMdName(name)) return null
  const absolute = resolve(config.workspaceDir, name)
  const rel = relative(config.workspaceDir, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return absolute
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
        files.push({ name: entry.name, size: info.size, mtime: info.mtime.toISOString() })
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
    res.json({ name, content, mtime: info.mtime.toISOString() })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在' } })
      return
    }
    next(error)
  }
})

// 整体覆盖写回：唯一的落盘入口，只被前端“接受”动作调用。
// 先写同目录临时文件再 rename，尽量避免写到一半中断导致正文损坏。
filesRouter.put('/:name', async (req, res, next) => {
  const name = req.params.name
  const absolute = resolveSafePath(name)

  if (!absolute) {
    res.status(400).json({ error: { code: 'INVALID_NAME', message: '文件名不合法' } })
    return
  }

  const body = req.body as { content?: unknown } | undefined
  const content = body?.content
  if (typeof content !== 'string') {
    res.status(400).json({ error: { code: 'INVALID_BODY', message: 'content 必须是字符串' } })
    return
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    res.status(413).json({ error: { code: 'CONTENT_TOO_LARGE', message: '正文超过 5MB 上限' } })
    return
  }

  try {
    await stat(absolute)
  } catch {
    res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: '文件不存在，不能写入' } })
    return
  }

  const tmpPath = `${absolute}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, absolute)
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined)
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      res.status(423).json({ error: { code: 'FILE_LOCKED', message: '文件正被其他程序占用，请关闭后重试' } })
      return
    }
    next(error)
    return
  }

  try {
    const info = await stat(absolute)
    res.json({ ok: true, name, size: info.size, mtime: info.mtime.toISOString() })
  } catch (error) {
    next(error)
  }
})
