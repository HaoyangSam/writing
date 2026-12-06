import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { config } from '../config'

/**
 * 故事板：人物来自卡片，关系与节点位置存在 studio/storyboard.json。
 *
 * 为什么关系不写进卡片 front-matter：
 * - 卡片解析器只认 `key: value` 和字符串列表，没有嵌套对象；硬塞关系会把卡片格式搞坏。
 * - 一张卡可能被删、被改名；关系放在独立文件里，读的时候可以明确告诉用户
 *   「有 N 条关系指向已删除的卡片」，而不是让卡片自身变成半截数据。
 *
 * 写盘仍然遵守同一条铁律：关系也只有用户点「保存」才落盘。
 */

export const MAX_EDGES = 2000
export const MAX_LABEL = 40
export const MAX_NOTE = 500
export const MAX_FILE_BYTES = 512 * 1024

export interface StoryboardNode {
  /** 归一化坐标 0–1，换屏幕宽度也不会散架 */
  x: number
  y: number
}

export interface StoryboardEdge {
  id: string
  /** 卡片文件名，不是卡片标题：改名后关系才找得到人 */
  from: string
  to: string
  label: string
  /** 1–5，界面用粗细或颜色表现 */
  intensity: number
  note: string
}

export interface StoryboardData {
  version: 1
  updatedAt: string
  nodes: Record<string, StoryboardNode>
  edges: StoryboardEdge[]
}

export class StoryboardError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'StoryboardError'
    this.code = code
    this.status = status
  }
}

export const EMPTY_STORYBOARD: StoryboardData = {
  version: 1,
  updatedAt: '',
  nodes: {},
  edges: [],
}

/** 正式卡片：单层 .md，排除点开头（.history/.trash）与下划线开头（待审区）。 */
export async function listCardFiles(): Promise<string[]> {
  const entries = await readdir(config.cardsDir, { withFileTypes: true }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('.') && !name.startsWith('_') && /\.md$/i.test(name))
}

function clamp01(value: unknown, fallback: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.round(Math.min(1, Math.max(0, num)) * 10000) / 10000
}

function asString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function edgeKey(edge: Pick<StoryboardEdge, 'from' | 'to' | 'label'>): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.label}`
}

/** 只保留结构合法的节点与关系；引用不存在的卡片由调用方决定「读取时提示、保存时丢弃」。 */
function sanitize(raw: unknown, cards: Set<string>): { data: StoryboardData; dropped: number } {
  if (!raw || typeof raw !== 'object') {
    throw new StoryboardError('INVALID_STORYBOARD', '故事板数据必须是对象')
  }

  const source = raw as Record<string, unknown>
  const nodes: Record<string, StoryboardNode> = {}
  if (source.nodes && typeof source.nodes === 'object') {
    for (const [file, value] of Object.entries(source.nodes as Record<string, unknown>)) {
      if (!cards.has(file)) continue
      const node = (value ?? {}) as Record<string, unknown>
      nodes[file] = { x: clamp01(node.x, 0.5), y: clamp01(node.y, 0.5) }
    }
  }

  const rawEdges = Array.isArray(source.edges) ? source.edges : []
  if (rawEdges.length > MAX_EDGES) {
    throw new StoryboardError('TOO_MANY_EDGES', `关系最多 ${MAX_EDGES} 条`, 413)
  }

  let dropped = 0
  const seen = new Set<string>()
  const edges: StoryboardEdge[] = []

  for (const item of rawEdges) {
    const edge = (item ?? {}) as Record<string, unknown>
    const from = asString(edge.from, 140)
    const to = asString(edge.to, 140)
    // 自环与未知人物不写进故事板：图上画不出来，保存了也只会变成脏数据。
    if (!from || !to || from === to || !cards.has(from) || !cards.has(to)) {
      dropped += 1
      continue
    }

    const label = asString(edge.label, MAX_LABEL)
    const note = asString(edge.note, MAX_NOTE)
    const intensityRaw = typeof edge.intensity === 'number' ? Math.round(edge.intensity) : 3
    const intensity = Math.min(5, Math.max(1, Number.isFinite(intensityRaw) ? intensityRaw : 3))
    const key = edgeKey({ from, to, label })
    if (seen.has(key)) {
      dropped += 1
      continue
    }
    seen.add(key)

    const id = typeof edge.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(edge.id)
      ? edge.id
      : `e-${randomUUID()}`

    edges.push({ id, from, to, label, intensity, note })
  }

  return {
    data: {
      version: 1,
      updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : '',
      nodes,
      edges,
    },
    dropped,
  }
}

export interface ReadResult {
  data: StoryboardData
  /** 关系里指向已删除卡片的名字 */
  missing: string[]
  /** 文件坏了或读不了时的提示；此时 data 是空故事板，原文件不动 */
  warning: string | null
}

/** 读：坏了不崩，返回空关系并提示；真正的修复交给用户。 */
export async function readStoryboard(): Promise<ReadResult> {
  const cards = new Set(await listCardFiles())
  let raw: string
  try {
    raw = await readFile(config.storyboardFile, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { data: { ...EMPTY_STORYBOARD, edges: [], nodes: {} }, missing: [], warning: null }
    }
    throw error
  }

  try {
    const rawParsed = JSON.parse(raw) as Record<string, unknown>
    const missing = new Set<string>()
    if (Array.isArray(rawParsed.edges)) {
      for (const item of rawParsed.edges) {
        const edge = (item ?? {}) as Record<string, unknown>
        if (typeof edge.from === 'string' && !cards.has(edge.from)) missing.add(edge.from)
        if (typeof edge.to === 'string' && !cards.has(edge.to)) missing.add(edge.to)
      }
    }
    // 读取时就把死链过滤掉：图上不画不存在的节点，但把名字带回去提示用户。
    const parsed = sanitize(rawParsed, cards)
    return { data: parsed.data, missing: [...missing], warning: null }
  } catch {
    return {
      data: { ...EMPTY_STORYBOARD, edges: [], nodes: {} },
      missing: [],
      warning: '故事板文件无法解析，已按空关系显示；磁盘上的原文件没有被改动。',
    }
  }
}

/** 写：未知卡片的关系直接丢弃，并把丢弃数量返回给前端，不静默。 */
export async function saveStoryboard(raw: unknown): Promise<{ data: StoryboardData; dropped: number }> {
  const cards = new Set(await listCardFiles())
  const parsed = sanitize(raw, cards)
  const data: StoryboardData = {
    ...parsed.data,
    updatedAt: new Date().toISOString(),
  }

  const text = JSON.stringify(data, null, 2)
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
    throw new StoryboardError('STORYBOARD_TOO_LARGE', '故事板数据过大', 413)
  }

  await mkdir(dirname(config.storyboardFile), { recursive: true })
  const temp = `${config.storyboardFile}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, text, 'utf8')
    await rename(temp, config.storyboardFile)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }

  return { data, dropped: parsed.dropped }
}
