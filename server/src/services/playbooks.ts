import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'

/**
 * 剧本（playbook）的存储与净化。
 *
 * 设计原则：
 * 1. `playbook.json` 是运行时唯一真相，`playbook.md` 只是给人看的导出。
 * 2. 模型输出一律先净化再用：字段长度、数组上限、id 引用都在这里收口，
 *    否则一次幻觉就能让运行时读到不存在的场景。
 * 3. AI 不直接写盘。这里的写函数只应由「用户点接受」触发的路由调用。
 */

export class PlaybookError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'PlaybookError'
    this.code = code
    this.status = status
  }
}

export interface PlaybookCast {
  id: string
  name: string
  role: string
  /** 玩家可见的介绍 */
  public: string
  /** 只有主持人知道；运行时绝不能主动说出 */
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
  /** 同台角色数（含玩家扮演的那位） */
  players: number
  durationMinutes: number
  logline: string
  world: string
  rules: string[]
  /** 基础版开场可点的三个行动；AI 生成的剧本通常为空，前端会退回通用开场 */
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

export interface PlaybookMeta {
  id: string
  createdAt: string
  updatedAt: string
}

export const PLAYBOOK_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
export const SESSION_ID_RE = /^[a-z0-9][a-z0-9-]{1,60}$/
export const MAX_PLAYBOOK_BYTES = 200 * 1024
/** 每次编辑前留一份旧 JSON，最多保留 10 份。 */
const MAX_HISTORY = 10

const MAX_TITLE = 60
const MAX_SUBTITLE = 120
const MAX_GENRE = 40
const MAX_TONE = 60
const MAX_LOGLINE = 240
const MAX_WORLD = 2400
const MAX_RULES = 10
const MAX_CAST = 8
const MAX_SCENES = 8
const MAX_CLUES = 40
const MAX_ENDINGS = 6
const MAX_DIRECTOR = 3000

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function textList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const line = text(item, maxLen)
    if (!line) continue
    if (out.includes(line)) continue
    out.push(line)
    if (out.length >= maxItems) break
  }
  return out
}

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/**
 * 场景/角色内部的 id 只用于互相引用，收成小写字母数字与连字符。
 * 模型爱写中文 id，这时退回 c1/s1/k1 这类稳定序号，引用映射在同一轮里完成。
 */
function internalId(raw: unknown, fallback: string, used: Set<string>): string {
  const cleaned = (typeof raw === 'string' ? raw.trim().toLowerCase() : '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const base = cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : fallback
  let id = base
  let suffix = 2
  while (used.has(id)) {
    id = `${base}-${suffix}`
    suffix += 1
  }
  used.add(id)
  return id
}

/**
 * 把模型草稿或手改过的 JSON 收成运行时能安全消费的形状。
 * 不做「完整性」判断：缺角色、缺场景由 validatePlaybook 单独报出来，
 * 这样路由能区分「结构坏了」和「内容不够一局」。
 */
export function sanitizePlaybook(raw: unknown, meta: PlaybookMeta = { id: '', createdAt: '', updatedAt: '' }): Playbook {
  const source = record(raw)

  const castUsed = new Set<string>()
  const castNames = new Map<string, string>()
  const castRaw = Array.isArray(source.cast) ? source.cast.slice(0, MAX_CAST) : []
  const cast: PlaybookCast[] = castRaw.map((item, index) => {
    const entry = record(item)
    const id = internalId(entry.id, `c${index + 1}`, castUsed)
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (rawId) castNames.set(rawId, id)
    const name = text(entry.name, 40) || `角色 ${index + 1}`
    castNames.set(name, id)
    return {
      id,
      name,
      role: text(entry.role, 40),
      public: text(entry.public, 500),
      secret: text(entry.secret, 800),
      goals: textList(entry.goals, 5, 120),
      inventory: textList(entry.inventory, 10, 60),
    }
  })

  const sceneUsed = new Set<string>()
  const sceneIds = new Map<string, string>()
  const sceneRaw = Array.isArray(source.scenes) ? source.scenes.slice(0, MAX_SCENES) : []
  const scenes: PlaybookScene[] = sceneRaw.map((item, index) => {
    const entry = record(item)
    const id = internalId(entry.id, `s${index + 1}`, sceneUsed)
    const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (rawId) sceneIds.set(rawId, id)
    const title = text(entry.title, 60) || `场景 ${index + 1}`
    sceneIds.set(title, id)
    return {
      id,
      title,
      location: text(entry.location, 60),
      summary: text(entry.summary, 600),
      readAloud: text(entry.readAloud, 900),
      leadsTo: [],
    }
  })
  // 第二遍再解析 leadsTo：第一遍结束时所有场景 id 才齐
  scenes.forEach((scene, index) => {
    const entry = record(sceneRaw[index])
    scene.leadsTo = textList(entry.leadsTo, 8, 60)
      .map((ref) => sceneIds.get(ref) ?? sceneIds.get(ref.trim()) ?? '')
      .filter((id): id is string => Boolean(id) && id !== scene.id)
  })

  const clueUsed = new Set<string>()
  const clueRaw = Array.isArray(source.clues) ? source.clues.slice(0, MAX_CLUES) : []
  const clues: PlaybookClue[] = clueRaw.map((item, index) => {
    const entry = record(item)
    const sceneRef = text(entry.sceneId, 60)
    return {
      id: internalId(entry.id, `k${index + 1}`, clueUsed),
      title: text(entry.title, 60) || `线索 ${index + 1}`,
      detail: text(entry.detail, 500),
      sceneId: sceneIds.get(sceneRef) ?? '',
    }
  })

  const endingUsed = new Set<string>()
  const endingRaw = Array.isArray(source.endings) ? source.endings.slice(0, MAX_ENDINGS) : []
  const endings: PlaybookEnding[] = endingRaw.map((item, index) => {
    const entry = record(item)
    return {
      id: internalId(entry.id, `e${index + 1}`, endingUsed),
      title: text(entry.title, 60) || `结局 ${index + 1}`,
      summary: text(entry.summary, 600),
    }
  })

  return {
    id: meta.id,
    title: text(source.title, MAX_TITLE),
    subtitle: text(source.subtitle, MAX_SUBTITLE),
    genre: text(source.genre, MAX_GENRE),
    tone: text(source.tone, MAX_TONE),
    players: intIn(source.players, 2, 8, Math.max(2, cast.length)),
    durationMinutes: intIn(source.durationMinutes, 15, 300, 60),
    logline: text(source.logline, MAX_LOGLINE),
    world: text(source.world, MAX_WORLD),
    rules: textList(source.rules, MAX_RULES, 240),
    openingChoices: textList(source.openingChoices, 4, 120),
    cast,
    scenes,
    clues,
    endings,
    director: text(source.director, MAX_DIRECTOR),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  }
}

export function validatePlaybook(playbook: Playbook): string[] {
  const problems: string[] = []
  if (!playbook.title) problems.push('缺少标题')
  if (playbook.cast.length < 2) problems.push('角色少于 2 名')
  if (playbook.scenes.length < 2) problems.push('场景少于 2 个')
  if (playbook.endings.length < 1) problems.push('没有结局')
  return problems
}

/** P1 验收线：至少 3 个场景、2 个结局。达不到就让用户重生成，而不是接受半成品。 */
export function draftProblems(playbook: Playbook): string[] {
  const problems = validatePlaybook(playbook)
  if (playbook.scenes.length < 3) problems.push('场景少于 3 个')
  if (playbook.endings.length < 2) problems.push('结局少于 2 个')
  return problems
}

/** 模型经常在 JSON 前后加解释或代码围栏，只截取最外层对象。 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function playbookDir(id: string): string {
  if (!PLAYBOOK_ID_RE.test(id)) {
    throw new PlaybookError('INVALID_PLAYBOOK_ID', '剧本编号不合法', 400)
  }
  const dir = resolve(config.playbooksDir, id)
  const rel = relative(config.playbooksDir, dir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new PlaybookError('INVALID_PLAYBOOK_ID', '剧本编号不合法', 400)
  }
  return dir
}

async function writeAtomic(target: string, content: string): Promise<void> {
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, target)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new PlaybookError('PLAYBOOK_LOCKED', '剧本文件被其他程序占用，请关闭后重试', 423)
    }
    throw error
  }
}

function asciiSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20)
}

async function allocatePlaybookId(title: string): Promise<string> {
  const base = asciiSlug(title) || 'story'
  await mkdir(config.playbooksDir, { recursive: true })
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `${base}-${Date.now().toString(36)}${randomBytes(2).toString('hex')}`
    if (!PLAYBOOK_ID_RE.test(id)) continue
    try {
      // 不带 recursive：同一毫秒撞号会 EEXIST，换一个再试
      await mkdir(playbookDir(id))
      return id
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
  }
  throw new PlaybookError('PLAYBOOK_ID_FAILED', '无法分配剧本编号，请稍后重试')
}

export function renderPlaybookMarkdown(playbook: Playbook): string {
  const lines: string[] = []
  lines.push(`# ${playbook.title || '未命名剧本'}`)
  if (playbook.subtitle) lines.push('', `> ${playbook.subtitle}`)
  lines.push('', '> 这份文件含主持人秘密与结局，供主持人/作者阅读；玩家请只看游戏内可见信息。', '')

  const facts = [
    playbook.genre && `类型：${playbook.genre}`,
    playbook.tone && `氛围：${playbook.tone}`,
    `同台角色：${playbook.players} 人`,
    `目标时长：${playbook.durationMinutes} 分钟`,
  ].filter(Boolean)
  if (facts.length) lines.push(facts.join(' · '), '')

  if (playbook.logline) lines.push('## 一句话', '', playbook.logline, '')
  if (playbook.world) lines.push('## 世界', '', playbook.world, '')
  if (playbook.rules.length) {
    lines.push('## 规则与禁忌', '')
    playbook.rules.forEach((rule, index) => lines.push(`${index + 1}. ${rule}`))
    lines.push('')
  }

  if (playbook.cast.length) {
    lines.push('## 角色', '')
    for (const role of playbook.cast) {
      lines.push(`### ${role.name}${role.role ? ` · ${role.role}` : ''}`, '')
      if (role.public) lines.push(`- 公开信息：${role.public}`)
      if (role.goals.length) lines.push(`- 目标：${role.goals.join('；')}`)
      if (role.inventory.length) lines.push(`- 随身：${role.inventory.join('、')}`)
      if (role.secret) lines.push(`- **秘密**：${role.secret}`)
      lines.push('')
    }
  }

  if (playbook.scenes.length) {
    lines.push('## 场景', '')
    for (const scene of playbook.scenes) {
      lines.push(`### ${scene.title}${scene.location ? `（${scene.location}）` : ''}`, '', scene.summary)
      if (scene.readAloud) lines.push('', `> 朗读：${scene.readAloud}`)
      if (scene.leadsTo.length) lines.push('', `通向：${scene.leadsTo.join('、')}`)
      lines.push('')
    }
  }

  if (playbook.clues.length) {
    lines.push('## 线索', '')
    for (const clue of playbook.clues) {
      const scene = playbook.scenes.find((item) => item.id === clue.sceneId)
      lines.push(`- **${clue.title}**${scene ? `（${scene.title}）` : ''}：${clue.detail}`)
    }
    lines.push('')
  }

  if (playbook.endings.length) {
    lines.push('## 结局', '')
    for (const ending of playbook.endings) {
      lines.push(`### ${ending.title}`, '', ending.summary, '')
    }
  }

  if (playbook.director) lines.push('## 主持人守则', '', playbook.director, '')

  return `${lines.join('\n').trimEnd()}\n`
}

export async function savePlaybook(raw: unknown): Promise<Playbook> {
  const playbook = sanitizePlaybook(raw)
  const problems = validatePlaybook(playbook)
  if (problems.length > 0) {
    throw new PlaybookError('INVALID_PLAYBOOK', `剧本不完整：${problems.join('、')}`, 400)
  }

  const estimated = Buffer.byteLength(JSON.stringify(playbook), 'utf8')
  if (estimated > MAX_PLAYBOOK_BYTES) {
    throw new PlaybookError('PLAYBOOK_TOO_LARGE', `剧本超过 ${MAX_PLAYBOOK_BYTES / 1024}KB，请精简后再保存`, 413)
  }

  const id = await allocatePlaybookId(playbook.title)
  const now = new Date().toISOString()
  playbook.id = id
  playbook.createdAt = now
  playbook.updatedAt = now

  const dir = playbookDir(id)
  await writeAtomic(resolve(dir, 'playbook.json'), `${JSON.stringify(playbook, null, 2)}\n`)
  await writeAtomic(resolve(dir, 'playbook.md'), renderPlaybookMarkdown(playbook))
  return playbook
}

async function pruneHistory(historyDir: string): Promise<void> {
  try {
    const files = (await readdir(historyDir))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .reverse()
    for (const name of files.slice(MAX_HISTORY)) {
      await unlink(resolve(historyDir, name)).catch(() => undefined)
    }
  } catch {
    // 历史目录清理失败不影响本次保存
  }
}

/**
 * 编辑已保存的剧本。
 *
 * 两个关键点：
 * 1. 角色/场景/线索/结局的 id 按位置沿用旧值——会话里的 sceneId、knownClues、
 *    relationships 都靠这些 id，编辑文案不能把正在玩的局打断。
 * 2. 覆盖前把旧 JSON 写进 `.history/`，最多留 10 份；改坏了还能从磁盘找回。
 */
export async function updatePlaybook(
  id: string,
  raw: unknown,
): Promise<{ playbook: Playbook; snapshot: string }> {
  const dir = playbookDir(id)
  const existing = await readPlaybook(id)
  const next = sanitizePlaybook(raw, {
    id,
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: '',
  })

  const problems = validatePlaybook(next)
  if (problems.length > 0) {
    throw new PlaybookError('INVALID_PLAYBOOK', `剧本不完整：${problems.join('、')}`, 400)
  }

  const sceneIdMap = new Map<string, string>()
  next.scenes.forEach((scene, index) => {
    const old = existing.scenes[index]
    if (!old) return
    sceneIdMap.set(scene.id, old.id)
    scene.id = old.id
  })
  next.scenes.forEach((scene) => {
    scene.leadsTo = scene.leadsTo
      .map((ref) => sceneIdMap.get(ref) ?? ref)
      .filter((ref) => ref !== scene.id && next.scenes.some((item) => item.id === ref))
  })
  next.cast.forEach((role, index) => {
    const old = existing.cast[index]
    if (old) role.id = old.id
  })
  next.clues.forEach((clue, index) => {
    const old = existing.clues[index]
    if (old) clue.id = old.id
    if (clue.sceneId) clue.sceneId = sceneIdMap.get(clue.sceneId) ?? clue.sceneId
    if (!next.scenes.some((scene) => scene.id === clue.sceneId)) clue.sceneId = ''
  })
  next.endings.forEach((ending, index) => {
    const old = existing.endings[index]
    if (old) ending.id = old.id
  })

  const now = new Date().toISOString()
  next.updatedAt = now

  if (Buffer.byteLength(JSON.stringify(next), 'utf8') > MAX_PLAYBOOK_BYTES) {
    throw new PlaybookError('PLAYBOOK_TOO_LARGE', `剧本超过 ${MAX_PLAYBOOK_BYTES / 1024}KB，请精简后再保存`, 413)
  }

  const historyDir = resolve(dir, '.history')
  await mkdir(historyDir, { recursive: true })
  const stamp = `${now.replace(/[-:]/g, '').replace('T', '_').replace(/\..+$/, '')}-${randomBytes(
    2,
  ).toString('hex')}`
  const snapshotName = `${stamp}.json`
  await writeFile(resolve(historyDir, snapshotName), `${JSON.stringify(existing, null, 2)}\n`, 'utf8')
  await pruneHistory(historyDir)

  await writeAtomic(resolve(dir, 'playbook.json'), `${JSON.stringify(next, null, 2)}\n`)
  await writeAtomic(resolve(dir, 'playbook.md'), renderPlaybookMarkdown(next))

  return { playbook: next, snapshot: `.history/${snapshotName}` }
}

export async function listPlaybooks(): Promise<PlaybookSummary[]> {
  let entries
  try {
    entries = await readdir(config.playbooksDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const summaries: PlaybookSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    if (!PLAYBOOK_ID_RE.test(entry.name)) continue
    try {
      const raw = await readFile(resolve(config.playbooksDir, entry.name, 'playbook.json'), 'utf8')
      const parsed = record(JSON.parse(raw) as unknown)
      summaries.push({
        id: entry.name,
        title: text(parsed.title, MAX_TITLE) || entry.name,
        subtitle: text(parsed.subtitle, MAX_SUBTITLE),
        genre: text(parsed.genre, MAX_GENRE),
        tone: text(parsed.tone, MAX_TONE),
        players: intIn(parsed.players, 2, 8, 3),
        durationMinutes: intIn(parsed.durationMinutes, 15, 300, 60),
        castCount: Array.isArray(parsed.cast) ? parsed.cast.length : 0,
        sceneCount: Array.isArray(parsed.scenes) ? parsed.scenes.length : 0,
        clueCount: Array.isArray(parsed.clues) ? parsed.clues.length : 0,
        endingCount: Array.isArray(parsed.endings) ? parsed.endings.length : 0,
        updatedAt: text(parsed.updatedAt, 40),
      })
    } catch {
      // 单个剧本坏了不拖垮整个列表
    }
  }

  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return summaries
}

export async function readPlaybook(id: string): Promise<Playbook> {
  const dir = playbookDir(id)
  let raw: string
  try {
    raw = await readFile(resolve(dir, 'playbook.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new PlaybookError('PLAYBOOK_NOT_FOUND', '剧本不存在', 404)
    }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    throw new PlaybookError('PLAYBOOK_CORRUPT', '剧本文件不是合法 JSON，请检查 playbook.json', 422)
  }

  const source = record(parsed)
  const playbook = sanitizePlaybook(parsed, {
    id,
    createdAt: text(source.createdAt, 40),
    updatedAt: text(source.updatedAt, 40),
  })
  return playbook
}

export async function deletePlaybook(id: string): Promise<string> {
  const dir = playbookDir(id)
  const trashDir = resolve(config.playbooksDir, '.trash')
  await mkdir(trashDir, { recursive: true })

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
  const name = `${id}_${stamp}`
  try {
    await rename(dir, resolve(trashDir, name))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new PlaybookError('PLAYBOOK_NOT_FOUND', '剧本不存在', 404)
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new PlaybookError('PLAYBOOK_LOCKED', '剧本目录被占用，请关闭后重试', 423)
    }
    throw error
  }
  return `.trash/${name}`
}
