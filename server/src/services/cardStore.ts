import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'

/**
 * 卡片的写盘基础设施：原子写、改前快照、删除进回收站。
 *
 * 和正文的 services/history.ts 是同一套思路，但目录与容量独立：
 * 卡片是短文本资产，5 份快照够用；正文那套 30 份的预算不该套在卡片上。
 * 两边不共用代码是故意的——正文历史已经跑通并被验收，不为复用去动它。
 */

export const MAX_CARD_SNAPSHOTS = 5
export const MAX_CARD_TRASH = 50

const historyDir = resolve(config.cardsDir, '.history')
const trashDir = resolve(config.cardsDir, '.trash')
const MAX_NAME_LENGTH = 140

export class CardFileError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'CardFileError'
    this.code = code
    this.status = status
  }
}

/**
 * 只接受 cards/ 下的单层 .md 文件名。
 * 以点开头的一律拒绝：.history、.trash、.demo-manifest.json 都在同一层。
 */
function assertCardName(file: string): void {
  const invalid = () => new CardFileError('INVALID_NAME', '卡片文件名不合法', 400)
  if (!file || file.length > MAX_NAME_LENGTH) throw invalid()
  if (file !== basename(file)) throw invalid()
  if (!/\.md$/i.test(file)) throw invalid()
  if (file.startsWith('.')) throw invalid()
  if (file.includes('\0')) throw invalid()
  if (/[<>:"|?*]/.test(file)) throw invalid()
  // Windows 会静默 trim 结尾的点与空格：stem 尾部带着它们时，读写会指向不同路径。
  const stem = file.slice(0, -3)
  if (/^ /.test(stem) || /[. ]$/.test(stem)) throw invalid()
}

export function resolveCardPath(file: string): string {
  assertCardName(file)
  const absolute = resolve(config.cardsDir, file)
  const rel = relative(config.cardsDir, absolute)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new CardFileError('INVALID_NAME', '卡片文件名不合法', 400)
  }
  return absolute
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function stamp(date = new Date()): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/** 先写同目录临时文件再 rename：写到一半中断也不会留下半截卡片。 */
export async function writeCardAtomic(absolute: string, content: string): Promise<void> {
  const tmpPath = `${absolute}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, content, 'utf8')
    await rename(tmpPath, absolute)
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined)
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new CardFileError('CARD_LOCKED', '卡片文件正被其他程序占用，请关闭后重试', 423)
    }
    throw error
  }
}

/**
 * 清理目录里超量的文件。文件名里的时间戳按字典序即时间序，直接排序即可。
 * 清理失败只记日志，绝不影响主流程——丢一个旧快照不是错误，丢一张卡才是。
 */
async function pruneDir(dir: string, limit: number): Promise<void> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort()

    let excess = files.length - limit
    for (const name of files) {
      if (excess <= 0) break
      if (name === 'README.md') continue
      await unlink(resolve(dir, name)).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[cards] 清理旧文件失败：${name}`, error)
        }
      })
      excess -= 1
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[cards] 清理目录失败，已忽略：', error)
    }
  }
}

/**
 * 改前快照。失败必须抛错，由调用方中止写入——
 * 宁可这次改不成，也不能在没有退路的情况下覆盖用户的卡。
 */
export async function snapshotCard(file: string): Promise<string> {
  const source = resolveCardPath(file)

  try {
    const info = await stat(source)
    if (!info.isFile()) throw new CardFileError('CARD_NOT_FOUND', '卡片不存在', 404)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CardFileError('CARD_NOT_FOUND', '卡片不存在', 404)
    }
    if (error instanceof CardFileError) throw error
    throw new CardFileError('CARD_SNAPSHOT_FAILED', '无法创建卡片快照，已中止写入')
  }

  const stem = basename(file, '.md')
  const dir = resolve(historyDir, stem)

  try {
    await mkdir(dir, { recursive: true })
  } catch {
    throw new CardFileError('CARD_SNAPSHOT_FAILED', '无法创建卡片快照，已中止写入')
  }

  const prefix = `${stem}_${stamp()}`
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const snapshot = `${prefix}${attempt === 0 ? '' : `_${pad(attempt)}`}.md`
    try {
      // COPYFILE_EXCL：同一秒内并发保存不会互相覆盖快照
      await copyFile(source, resolve(dir, snapshot), constants.COPYFILE_EXCL)
      await pruneDir(dir, MAX_CARD_SNAPSHOTS)
      return snapshot
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw new CardFileError('CARD_SNAPSHOT_FAILED', '无法创建卡片快照，已中止写入')
    }
  }

  throw new CardFileError('CARD_SNAPSHOT_FAILED', '同一秒内快照过多，无法创建卡片快照')
}

/**
 * 软删：移到 cards/.trash/，保留最近 50 个。
 * 卡片是手写资产，误删是唯一不可逆的操作——回收站不值几 KB，但能救命。
 */
export async function trashCard(file: string): Promise<string> {
  const source = resolveCardPath(file)
  const stem = basename(file, '.md')

  try {
    await mkdir(trashDir, { recursive: true })
  } catch {
    throw new CardFileError('CARD_TRASH_FAILED', '无法创建回收站目录')
  }

  const prefix = `${stem}_${stamp()}`
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const target = resolve(trashDir, `${prefix}${attempt === 0 ? '' : `_${pad(attempt)}`}.md`)
    try {
      await rename(source, target)
      await pruneDir(trashDir, MAX_CARD_TRASH)
      return `.trash/${basename(target)}`
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        throw new CardFileError('CARD_NOT_FOUND', '卡片不存在', 404)
      }
      if (code === 'EEXIST') continue
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        throw new CardFileError('CARD_LOCKED', '卡片文件正被其他程序占用，请关闭后重试', 423)
      }
      throw new CardFileError('CARD_TRASH_FAILED', '无法移入回收站')
    }
  }

  throw new CardFileError('CARD_TRASH_FAILED', '回收站里同名文件过多，无法移入')
}
