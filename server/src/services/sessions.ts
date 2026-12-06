import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { config } from '../config'
import { completeOnce, type ChatTurn, type CompletionUsage } from './deepseek'
import {
  SESSION_ID_RE,
  extractJsonObject,
  readPlaybook,
  type Playbook,
  type PlaybookCast,
  type PlaybookClue,
  type PlaybookEnding,
} from './playbooks'
import {
  buildCardExtractionMessages,
  buildDmMessages,
  buildSessionSummaryMessages,
  type ProgressInfo,
} from './storyPrompts'
import { detectLeaks } from './leakGuard'

/**
 * 运行时（会话）存储。
 *
 * 与 playbook 的边界：
 * - `studio/sessions/` 是机器产物，可以自动写；
 * - playbook、卡片与正文永远只在用户点「接受」后落盘。
 *
 * 每次行动都同时写三份东西：session.json（当前状态）、events.jsonl（追加事件流）、
 * transcript.md（人可读逐字稿）。events 里保留 stateBefore，回滚才有依据——
 * 只靠「把 turn 减一」回滚不了状态，那是自欺欺人。
 */

export class SessionError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 500) {
    super(message)
    this.name = 'SessionError'
    this.code = code
    this.status = status
  }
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

/** 长局的滚动摘要：只覆盖最近窗口之前的回合，给主持人续上记忆。 */
export interface SessionMemory {
  summary: string
  /** 摘要已经覆盖到第几回合；更新的回合仍以原文喂给主持人 */
  throughTurn: number
  updatedAt: string
}

export interface SessionRecord {
  id: string
  playbookId: string
  playbookTitle: string
  player: SessionPlayer
  /** 基础版允许玩家给自己取一个名字；有值时覆盖剧本里的角色名，仅影响显示 */
  playerName?: string
  initial: {
    player: SessionPlayer
    state: SessionState
  }
  state: SessionState
  /** 老会话没有这个字段，按「没有摘要」处理即可 */
  memory?: SessionMemory
  createdAt: string
  updatedAt: string
}

export interface DialogueLine {
  speaker: string
  text: string
}

export interface SessionEvent {
  turn: number
  at: string
  action: string
  narration: string
  dialogue: DialogueLine[]
  suggestedActions: string[]
  stateBefore: SessionState
  stateAfter: SessionState
  /** 这一回合触发了不泄底自检：retried 表示自动重写过一次 */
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
  /** 剧本被删或移走时为 false：会话文件还在，但不能继续跑 */
  playbookExists: boolean
  updatedAt: string
}

const MAX_ACTION = 2000
const MAX_NARRATION = 4000
const MAX_DIALOGUE = 8
const MAX_SUGGESTED = 5
const MAX_KNOWN_CLUES = 40
const MAX_INVENTORY = 20
const MAX_FLAGS = 30
/** 最近几回合保留原文；更早的回合压成摘要。 */
const RECENT_RAW_TURNS = 6
/** 攒够几回合未摘要的旧回合才调用一次摘要模型，避免每回合多一次请求。 */
const SUMMARY_BATCH = 3
const MAX_SUMMARY = 1200

/** 提炼设定卡：一次最多回 4 张，字段长度与卡片接口保持同一量级。 */
const MAX_EXTRACT_CARDS = 4
const MAX_EXTRACT_NAME = 40
const MAX_EXTRACT_SUMMARY = 200
const MAX_EXTRACT_BODY = 4000

/** 同一会话同时只允许一个行动，避免两次写盘互相覆盖。 */
const busySessions = new Set<string>()

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/** 自检命中记录到会话目录：事后能复盘「是哪句话被拦了」。写不进去也不影响这一回合。 */
async function logGuard(id: string, entry: Record<string, unknown>): Promise<void> {
  try {
    await appendFile(resolve(sessionDir(id), 'guard.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8')
  } catch {
    // 日志失败不是游戏失败
  }
}

function summaryLine(playbook: Playbook, event: SessionEvent): string {
  const added = event.stateAfter.knownClues
    .filter((clueId) => !event.stateBefore.knownClues.includes(clueId))
    .map((clueId) => playbook.clues.find((clue) => clue.id === clueId)?.title ?? clueId)
  return `第 ${event.turn} 回合：玩家「${clip(event.action, 90)}」→ ${clip(
    event.narration,
    220,
  )}${added.length ? `（新线索：${added.join('、')}）` : ''}`
}

/**
 * 更新滚动摘要。只在「已滑出原文窗口、且攒够一批」时调用模型；
 * 失败就继续用旧摘要——宁可少压缩一截，也不能因为省钱把这一回合弄失败。
 */
async function refreshMemory(
  playbook: Playbook,
  session: SessionRecord,
  events: SessionEvent[],
): Promise<SessionRecord> {
  const cutoff = events.length - RECENT_RAW_TURNS
  if (cutoff <= 0) return session

  const through = session.memory?.throughTurn ?? 0
  const pending = events.slice(0, cutoff).filter((event) => event.turn > through)
  if (pending.length < SUMMARY_BATCH) return session

  try {
    const result = await completeOnce(
      buildSessionSummaryMessages({
        playbookTitle: playbook.title,
        previous: session.memory?.summary ?? '',
        lines: pending.map((event) => summaryLine(playbook, event)),
      }),
      { maxTokens: 600, temperature: 0.3 },
    )
    const summary = result.text.trim().slice(0, MAX_SUMMARY)
    if (!summary) return session
    return {
      ...session,
      memory: {
        summary,
        throughTurn: pending[pending.length - 1].turn,
        updatedAt: new Date().toISOString(),
      },
    }
  } catch {
    return session
  }
}

function sessionDir(id: string): string {
  if (!SESSION_ID_RE.test(id)) {
    throw new SessionError('INVALID_SESSION_ID', '会话编号不合法', 400)
  }
  const dir = resolve(config.sessionsDir, id)
  const rel = relative(config.sessionsDir, dir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SessionError('INVALID_SESSION_ID', '会话编号不合法', 400)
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
      throw new SessionError('SESSION_LOCKED', '会话文件被其他程序占用，请关闭后重试', 423)
    }
    throw error
  }
}

async function allocateSessionId(): Promise<string> {
  await mkdir(config.sessionsDir, { recursive: true })
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `s-${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
    if (!SESSION_ID_RE.test(id)) continue
    try {
      await mkdir(sessionDir(id))
      return id
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
  }
  throw new SessionError('SESSION_ID_FAILED', '无法分配会话编号，请稍后重试')
}

function toPlayer(role: PlaybookCast): SessionPlayer {
  return {
    castId: role.id,
    name: role.name,
    role: role.role,
    public: role.public,
    secret: role.secret,
    goals: [...role.goals],
  }
}

/**
 * 会话里的玩家信息是开局快照；剧本被编辑后，按 castId 对齐到最新角色卡。
 * 这样改名字、改公开信息会立刻反映到故事桌，而开局快照仍留在 initial 里。
 */
function alignPlayer(session: SessionRecord, playbook: Playbook): SessionRecord {
  const cast = playbook.cast.find((role) => role.id === session.player.castId)
  const player = cast ? toPlayer(cast) : { ...session.player }
  if (session.playerName) player.name = session.playerName
  return {
    ...session,
    playbookTitle: playbook.title || session.playbookTitle,
    player,
  }
}

/** 玩家自取的名字只做显示，长度与卡片人名保持同一量级。 */
function sanitizePlayerName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 20) : ''
}

function initialState(playbook: Playbook, player: PlaybookCast): SessionState {
  const scene = playbook.scenes[0]
  return {
    turn: 0,
    sceneId: scene?.id ?? '',
    location: scene?.location ?? '',
    knownClues: [],
    relationships: {},
    flags: {},
    inventory: [...player.inventory],
    ended: false,
    endingId: '',
  }
}

function isSessionRecord(value: unknown): value is SessionRecord {
  const session = record(value)
  const state = record(session.state)
  const initial = record(session.initial)
  return (
    typeof session.id === 'string' &&
    typeof session.playbookId === 'string' &&
    typeof session.playbookTitle === 'string' &&
    typeof session.createdAt === 'string' &&
    typeof session.updatedAt === 'string' &&
    typeof state.turn === 'number' &&
    typeof state.sceneId === 'string' &&
    Array.isArray(state.knownClues) &&
    Array.isArray(state.inventory) &&
    record(session.player).name !== undefined &&
    record(initial.state).sceneId !== undefined
  )
}

async function readSessionRecord(id: string): Promise<SessionRecord> {
  const file = resolve(sessionDir(id), 'session.json')
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SessionError('SESSION_NOT_FOUND', '这局游戏不存在', 404)
    }
    throw error
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    throw new SessionError('SESSION_CORRUPT', '会话文件不是合法 JSON，无法继续这局', 422)
  }
  if (!isSessionRecord(parsed)) {
    throw new SessionError('SESSION_CORRUPT', '会话文件缺少必要字段，无法继续这局', 422)
  }
  return { ...parsed, id }
}

async function readEvents(id: string): Promise<SessionEvent[]> {
  const file = resolve(sessionDir(id), 'events.jsonl')
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const events: SessionEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as SessionEvent
      if (
        parsed &&
        typeof parsed.turn === 'number' &&
        typeof parsed.narration === 'string' &&
        parsed.stateBefore &&
        parsed.stateAfter
      ) {
        events.push(parsed)
      }
    } catch {
      // 单行坏了就跳过：宁可少一回合，也不要整局打不开
    }
  }
  return events
}

export async function createSession(
  playbookId: string,
  castId?: string,
  playerName?: string,
): Promise<{ session: SessionRecord; playbook: Playbook; events: SessionEvent[] }> {
  const playbook = await readPlaybook(playbookId)
  if (playbook.scenes.length === 0) {
    throw new SessionError('PLAYBOOK_EMPTY', '这个剧本还没有场景，无法开局', 409)
  }

  const cast = castId
    ? playbook.cast.find((role) => role.id === castId)
    : playbook.cast[0]
  if (!cast) {
    throw new SessionError('CAST_NOT_FOUND', '剧本里没有这个角色', 404)
  }

  const id = await allocateSessionId()
  const now = new Date().toISOString()
  const player = toPlayer(cast)
  const override = sanitizePlayerName(playerName)
  if (override) player.name = override
  const state = initialState(playbook, cast)
  const session: SessionRecord = {
    id,
    playbookId: playbook.id,
    playbookTitle: playbook.title,
    player,
    ...(override ? { playerName: override } : {}),
    initial: { player: clone(player), state: clone(state) },
    state,
    createdAt: now,
    updatedAt: now,
  }

  const dir = sessionDir(id)
  await writeAtomic(resolve(dir, 'session.json'), `${JSON.stringify(session, null, 2)}\n`)
  await writeAtomic(resolve(dir, 'events.jsonl'), '')
  await writeAtomic(resolve(dir, 'transcript.md'), renderTranscript(playbook, session, []))
  return { session, playbook, events: [] }
}

export async function listSessions(): Promise<SessionSummary[]> {
  let entries
  try {
    entries = await readdir(config.sessionsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  const summaries: SessionSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    if (!SESSION_ID_RE.test(entry.name)) continue
    try {
      const raw = await readFile(resolve(config.sessionsDir, entry.name, 'session.json'), 'utf8')
      const parsed = record(JSON.parse(raw) as unknown)
      const state = record(parsed.state)
      const player = record(parsed.player)
      const playbookId = text(parsed.playbookId, 60)
      const playbookExists = Boolean(playbookId) && existsSync(resolve(config.playbooksDir, playbookId, 'playbook.json'))
      let playbookTitle = text(parsed.playbookTitle, 80) || '未命名剧本'
      if (playbookExists) {
        try {
          const bookRaw = await readFile(resolve(config.playbooksDir, playbookId, 'playbook.json'), 'utf8')
          playbookTitle = text(record(JSON.parse(bookRaw) as unknown).title, 80) || playbookTitle
        } catch {
          // 剧本标题读不到就退回会话里的快照
        }
      }
      summaries.push({
        id: entry.name,
        playbookId,
        playbookTitle,
        playerName: text(parsed.playerName, 40) || text(player.name, 40),
        playerRole: text(player.role, 40),
        turn: typeof state.turn === 'number' ? state.turn : 0,
        ended: state.ended === true,
        playbookExists,
        updatedAt: text(parsed.updatedAt, 40),
      })
    } catch {
      // 坏掉的会话不阻塞列表
    }
  }

  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return summaries
}

export async function getSession(id: string): Promise<{
  session: SessionRecord
  playbook: Playbook
  events: SessionEvent[]
}> {
  const session = await readSessionRecord(id)
  const playbook = await readPlaybook(session.playbookId)
  const events = await readEvents(id)
  return { session: alignPlayer(session, playbook), playbook, events }
}

function findCast(playbook: Playbook, key: string): PlaybookCast | undefined {
  return (
    playbook.cast.find((role) => role.id === key) ??
    playbook.cast.find((role) => role.name === key.trim())
  )
}

function findClue(playbook: Playbook, key: string): PlaybookClue | undefined {
  const value = key.trim()
  return (
    playbook.clues.find((clue) => clue.id === value) ??
    playbook.clues.find((clue) => clue.title === value)
  )
}

function findEnding(playbook: Playbook, key: string): PlaybookEnding | undefined {
  const value = key.trim()
  return (
    playbook.endings.find((ending) => ending.id === value) ??
    playbook.endings.find((ending) => ending.title === value)
  )
}

/**
 * 状态补丁白名单。
 *
 * 只接受运行时认识的字段，未知键一律丢弃；场景、线索、结局必须能在 playbook 里找到。
 * `turn` 永远由服务端递增，模型说了不算——否则一次幻觉就能把回滚索引打乱。
 */
export function applyStatePatch(
  playbook: Playbook,
  before: SessionState,
  rawPatch: unknown,
): SessionState {
  const patch = record(rawPatch)
  const next: SessionState = {
    ...before,
    turn: before.turn + 1,
    knownClues: [...before.knownClues],
    relationships: { ...before.relationships },
    flags: { ...before.flags },
    inventory: [...before.inventory],
  }

  const sceneId = text(patch.sceneId, 60)
  if (sceneId) {
    const scene = playbook.scenes.find((item) => item.id === sceneId)
    if (scene) {
      next.sceneId = scene.id
      next.location = scene.location
    }
  }

  const location = text(patch.location, 80)
  if (location) next.location = location

  if (Array.isArray(patch.knownClues)) {
    for (const item of patch.knownClues) {
      if (typeof item !== 'string') continue
      const clue = findClue(playbook, item)
      if (!clue) continue
      if (!next.knownClues.includes(clue.id)) next.knownClues.push(clue.id)
      if (next.knownClues.length >= MAX_KNOWN_CLUES) break
    }
  }

  const relationships = record(patch.relationships)
  for (const [key, value] of Object.entries(relationships)) {
    const cast = findCast(playbook, key)
    if (!cast) continue
    const numeric = typeof value === 'number' ? value : Number(value)
    if (!Number.isFinite(numeric)) continue
    next.relationships[cast.id] = Math.max(-10, Math.min(10, Math.round(numeric)))
  }

  const flags = record(patch.flags)
  for (const [key, value] of Object.entries(flags)) {
    if (Object.keys(next.flags).length >= MAX_FLAGS && !(key in next.flags)) break
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(key)) continue
    if (typeof value === 'string') {
      next.flags[key] = value.slice(0, 60)
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      next.flags[key] = value
    }
  }

  if (Array.isArray(patch.inventory)) {
    for (const item of patch.inventory) {
      if (typeof item !== 'string') continue
      const line = item.trim().slice(0, 60)
      if (!line || next.inventory.includes(line)) continue
      next.inventory.push(line)
      if (next.inventory.length >= MAX_INVENTORY) break
    }
  }

  if (patch.ended === true) {
    const ending = findEnding(playbook, text(patch.endingId, 60))
    // 找不到结局就不结束：宁可继续跑，也不要停在一个不存在的结局上
    if (ending) {
      next.ended = true
      next.endingId = ending.id
    }
  }

  return next
}

function parseDialogue(raw: unknown): DialogueLine[] {
  if (!Array.isArray(raw)) return []
  const lines: DialogueLine[] = []
  for (const item of raw) {
    const entry = record(item)
    const speaker = text(entry.speaker, 40)
    const line = text(entry.text, 800)
    if (!speaker || !line) continue
    lines.push({ speaker, text: line })
    if (lines.length >= MAX_DIALOGUE) break
  }
  return lines
}

function parseSuggested(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const line = text(item, 120)
    if (!line) continue
    out.push(line)
    if (out.length >= MAX_SUGGESTED) break
  }
  return out
}

/**
 * 算这一回合开打前的进度信号。
 *
 * 「实质推进」＝换了场景 / 拿到新线索 / 人物关系变了。连续几回合都没这些，
 * 就是在原地打转——把这个数字喂给主持人，它才知道该推一把了。
 * 收束阶段：到了没有退路的终场、或线索过半、或回合数够多，就该往结局走了。
 */
function computeProgress(
  playbook: Playbook,
  session: SessionRecord,
  events: SessionEvent[],
): ProgressInfo {
  let turnsSinceAdvance = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    const advanced =
      ev.stateAfter.sceneId !== ev.stateBefore.sceneId ||
      ev.stateAfter.knownClues.length !== ev.stateBefore.knownClues.length ||
      JSON.stringify(ev.stateAfter.relationships) !==
        JSON.stringify(ev.stateBefore.relationships)
    if (advanced) break
    turnsSinceAdvance += 1
  }

  const totalClues = playbook.clues.length
  const knownClues = session.state.knownClues.length
  const clueProgress = totalClues > 0 ? knownClues / totalClues : 0
  const currentScene = playbook.scenes.find((scene) => scene.id === session.state.sceneId)
  const isFinalScene = currentScene ? currentScene.leadsTo.length === 0 : false
  const climax =
    (isFinalScene && knownClues >= 2) || clueProgress >= 0.6 || session.state.turn >= 12

  return { turn: session.state.turn, knownClues, totalClues, turnsSinceAdvance, climax }
}

export async function actOnSession(
  id: string,
  actionRaw: string,
): Promise<{ session: SessionRecord; playbook: Playbook; event: SessionEvent }> {
  const action = actionRaw.trim()
  if (!action) throw new SessionError('EMPTY_ACTION', '行动不能为空', 400)
  if (action.length > MAX_ACTION) {
    throw new SessionError('ACTION_TOO_LONG', `行动超过 ${MAX_ACTION} 字`, 413)
  }

  const session = await readSessionRecord(id)
  if (session.state.ended) {
    throw new SessionError('SESSION_ENDED', '这局已经结束，不能再行动', 409)
  }
  if (busySessions.has(id)) {
    throw new SessionError('SESSION_BUSY', '主持人正在处理上一回合，请稍候', 409)
  }

  const playbook = await readPlaybook(session.playbookId)
  const events = await readEvents(id)
  const current = alignPlayer(session, playbook)
  busySessions.add(id)

  try {
    // 摘要覆盖不到的空档，用原文补上：最近窗口 + 尚未摘要的一批，
    // 这样不会出现「第 4 回合既不在摘要里、也不在最近回合里」的记忆断层。
    const recent = events
      .filter((event) => event.turn > (session.memory?.throughTurn ?? 0))
      .slice(-(RECENT_RAW_TURNS + SUMMARY_BATCH - 1))
    const messages = buildDmMessages({
      playbook,
      session: current,
      action,
      recent,
      summary: session.memory?.summary ?? '',
      progress: computeProgress(playbook, current, events),
    })

    /** 跑一次主持人模型并解析；重试与首次共用同一套校验。 */
    const runTurn = async (turns: ChatTurn[]) => {
      const result = await completeOnce(turns, {
        json: true,
        // 叙述 + 对话 + 建议行动 + 状态补丁；额度低于 2k 时容易被截断成半截 JSON
        maxTokens: 2600,
        temperature: 0.7,
      })

      if (result.truncated) {
        throw new SessionError(
          'DM_TRUNCATED',
          '主持人这轮的输出被长度上限截断，请把行动写短一点后再试，或回滚上一回合。',
          502,
        )
      }

      const parsed = extractJsonObject(result.text)
      if (!parsed) {
        throw new SessionError('DM_BAD_OUTPUT', '主持人这轮的输出不是合法 JSON，请重试本轮', 502)
      }

      const narration = text(parsed.narration, MAX_NARRATION)
      if (!narration) {
        throw new SessionError('DM_BAD_OUTPUT', '主持人这轮没有给出叙述，请重试本轮', 502)
      }

      const dialogue = parseDialogue(parsed.dialogue)
      const stateAfter = applyStatePatch(playbook, current.state, parsed.statePatch)
      return {
        text: result.text,
        narration,
        dialogue,
        suggested: parseSuggested(parsed.suggestedActions),
        stateAfter,
      }
    }

    let shot = await runTurn(messages)
    let hits = detectLeaks(playbook, current, shot.stateAfter, shot.narration, shot.dialogue)
    const firstHitCount = hits.length
    let guard: SessionEvent['guard']

    if (hits.length > 0) {
      const turn = current.state.turn + 1
      await logGuard(id, {
        at: new Date().toISOString(),
        turn,
        action: clip(action, 120),
        hits: hits.map((hit) => ({ kind: hit.kind, label: hit.label })),
        retried: true,
        blocked: false,
      })

      // 先让模型自己改一次。把上一版原样放回对话里，比重新拼一遍提示词更能让它明白
      // 「哪些话不能说」；前缀不变，也还能吃到缓存。
      const retryMessages: ChatTurn[] = [
        ...messages,
        { role: 'assistant', content: shot.text },
        {
          role: 'user',
          content: `上一版在玩家还没发现之前说破了：${hits
            .map((hit) => `${hit.kind}「${hit.label}」`)
            .join('、')}。请重写这一回合，用暗示、异常细节或角色反应代替，绝不直接复述这些内容；仍按原 JSON 结构输出。`,
        },
      ]
      shot = await runTurn(retryMessages)
      hits = detectLeaks(playbook, current, shot.stateAfter, shot.narration, shot.dialogue)
      guard = { retried: true, blockedHits: firstHitCount }

      if (hits.length > 0) {
        await logGuard(id, {
          at: new Date().toISOString(),
          turn,
          action: clip(action, 120),
          hits: hits.map((hit) => ({ kind: hit.kind, label: hit.label })),
          retried: true,
          blocked: true,
        })
        // 宁可这一轮没发生，也不要让玩家看见被剧透的故事
        throw new SessionError(
          'DM_LEAK_BLOCKED',
          `主持人这轮可能说破了玩家不该知道的内容（${hits
            .map((hit) => hit.kind)
            .join('、')}），已自动重试一次仍失败。请换个行动，或回滚上一回合再试。`,
          502,
        )
      }
    }

    const stateAfter = shot.stateAfter
    const event: SessionEvent = {
      turn: stateAfter.turn,
      at: new Date().toISOString(),
      action,
      narration: shot.narration,
      dialogue: shot.dialogue,
      suggestedActions: shot.suggested,
      stateBefore: clone(current.state),
      stateAfter: clone(stateAfter),
      ...(guard ? { guard } : {}),
    }

    const next: SessionRecord = { ...current, state: stateAfter, updatedAt: event.at }
    const dir = sessionDir(id)
    const allEvents = [...events, event]

    await writeAtomic(resolve(dir, 'session.json'), `${JSON.stringify(next, null, 2)}\n`)
    await appendFile(resolve(dir, 'events.jsonl'), `${JSON.stringify(event)}\n`, 'utf8')
    await writeAtomic(resolve(dir, 'transcript.md'), renderTranscript(playbook, next, allEvents))

    // 摘要按批次更新，失败不阻塞：长局最多多带一截原文，但不能因此让行动失败
    const withMemory = await refreshMemory(playbook, next, allEvents)
    if (withMemory.memory !== next.memory) {
      await writeAtomic(resolve(dir, 'session.json'), `${JSON.stringify(withMemory, null, 2)}\n`)
    }

    return { session: withMemory, playbook, event }
  } finally {
    busySessions.delete(id)
  }
}

export interface ExtractedCardDraft {
  name: string
  role: string
  summary: string
  body: string
}

function sanitizeExtractedCards(raw: unknown): ExtractedCardDraft[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const cards: ExtractedCardDraft[] = []

  for (const item of raw) {
    if (cards.length >= MAX_EXTRACT_CARDS) break
    const entry = record(item)
    const name = text(entry.name, MAX_EXTRACT_NAME)
    const summary = text(entry.summary, MAX_EXTRACT_SUMMARY)
    if (!name || !summary || seen.has(name)) continue
    seen.add(name)

    const role = text(entry.role, 20)
    cards.push({
      name,
      // 角色只收预设三类；模型自创的分类落到「设定」，不阻塞保存
      role: role === '主角' || role === '配角' || role === '设定' ? role : '设定',
      summary,
      body: typeof entry.body === 'string' ? entry.body.trim().slice(0, MAX_EXTRACT_BODY) : '',
    })
  }
  return cards
}

/**
 * 从本局逐字稿提炼设定卡草稿。
 *
 * 只读会话与事件流，**不写 `studio/cards/`**：草稿回到前端，
 * 玩家勾选并经 `POST /api/cards` 才真正入库。
 */
export async function extractSessionCards(
  id: string,
): Promise<{ cards: ExtractedCardDraft[]; usage: CompletionUsage }> {
  const session = await readSessionRecord(id)
  const playbook = await readPlaybook(session.playbookId)
  const events = await readEvents(id)
  if (events.length === 0) {
    throw new SessionError('SESSION_EMPTY', '这局还没有发生任何回合，没有可提炼的内容', 409)
  }

  const result = await completeOnce(
    buildCardExtractionMessages({
      playbook,
      session: alignPlayer(session, playbook),
      events,
    }),
    {
      json: true,
      // 4 张卡 + 多段档案，2k tokens 足够；截断时单独报错，避免只给一句“解析失败”
      maxTokens: 2000,
      temperature: 0.4,
    },
  )

  if (result.truncated) {
    throw new SessionError(
      'EXTRACT_TRUNCATED',
      '提炼结果被长度上限截断，请至少再玩一回合后重试',
      502,
    )
  }

  const parsed = extractJsonObject(result.text)
  if (!parsed) {
    throw new SessionError('EXTRACT_BAD_OUTPUT', '模型没有返回可解析的 JSON，请重试一次', 502)
  }

  const cards = sanitizeExtractedCards(parsed.cards)
  if (cards.length === 0) {
    throw new SessionError('EXTRACT_EMPTY', '这一局还没有足够的新人物或设定可以成卡', 502)
  }

  return { cards, usage: result.usage }
}

export async function rollbackSession(
  id: string,
): Promise<{ session: SessionRecord; playbook: Playbook; removedTurn: number }> {
  const session = await readSessionRecord(id)
  if (busySessions.has(id)) {
    throw new SessionError('SESSION_BUSY', '主持人正在处理上一回合，请稍候', 409)
  }

  const events = await readEvents(id)
  if (events.length === 0) {
    throw new SessionError('NOTHING_TO_ROLLBACK', '还没有可回滚的回合', 409)
  }

  const last = events[events.length - 1]
  const remaining = events.slice(0, -1)
  const playbook = await readPlaybook(session.playbookId)
  const aligned = alignPlayer(session, playbook)
  const next: SessionRecord = {
    ...aligned,
    state: clone(last.stateBefore),
    updatedAt: new Date().toISOString(),
  }

  const dir = sessionDir(id)
  await writeAtomic(resolve(dir, 'session.json'), `${JSON.stringify(next, null, 2)}\n`)
  await writeAtomic(
    resolve(dir, 'events.jsonl'),
    remaining.map((event) => `${JSON.stringify(event)}\n`).join(''),
  )
  await writeAtomic(resolve(dir, 'transcript.md'), renderTranscript(playbook, next, remaining))

  return { session: next, playbook, removedTurn: last.turn }
}

/**
 * 删除一局记录＝把整个会话目录移进 studio/sessions/.trash/。
 * 只动会话，不碰剧本与卡片：删一局不该连带删掉能反复开局的剧本。
 */
export async function deleteSession(id: string): Promise<string> {
  const dir = sessionDir(id)
  if (busySessions.has(id)) {
    throw new SessionError('SESSION_BUSY', '主持人正在处理上一回合，请稍候', 409)
  }

  const trashDir = resolve(config.sessionsDir, '.trash')
  await mkdir(trashDir, { recursive: true })

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15)
  const name = `${id}_${stamp}`
  try {
    await rename(dir, resolve(trashDir, name))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new SessionError('SESSION_NOT_FOUND', '这局游戏不存在', 404)
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new SessionError('SESSION_LOCKED', '会话目录被占用，请关闭后重试', 423)
    }
    throw error
  }
  return `.trash/${name}`
}

function renderTranscript(
  playbook: Playbook,
  session: SessionRecord,
  events: SessionEvent[],
): string {
  const lines: string[] = [
    `# ${playbook.title || '未命名剧本'} · 逐字稿`,
    '',
    `玩家角色：${session.player.name}${session.player.role ? `（${session.player.role}）` : ''}`,
    `记录时间：${session.updatedAt || session.createdAt}`,
    '',
  ]

  const opening = playbook.scenes.find((scene) => scene.id === session.initial.state.sceneId)
  if (opening?.readAloud) {
    lines.push('## 开场', '', opening.readAloud, '')
  }

  for (const event of events) {
    const scene =
      playbook.scenes.find((item) => item.id === event.stateAfter.sceneId) ??
      playbook.scenes.find((item) => item.id === event.stateBefore.sceneId)
    lines.push(`## 第 ${event.turn} 回合${scene ? ` · ${scene.title}` : ''}`, '')
    lines.push(`**你**：${event.action}`, '', event.narration, '')
    for (const line of event.dialogue) {
      lines.push(`> ${line.speaker}：${line.text}`, '')
    }
    if (event.suggestedActions.length > 0) {
      lines.push(`可选行动：${event.suggestedActions.join(' / ')}`, '')
    }
    if (event.stateAfter.ended) {
      const ending = playbook.endings.find((item) => item.id === event.stateAfter.endingId)
      lines.push(`**结局：${ending?.title ?? event.stateAfter.endingId}**`, '')
      if (ending?.summary) lines.push(ending.summary, '')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export async function readSessionTranscript(id: string): Promise<string> {
  const file = resolve(sessionDir(id), 'transcript.md')
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  const { session, playbook, events } = await getSession(id)
  return renderTranscript(playbook, session, events)
}
