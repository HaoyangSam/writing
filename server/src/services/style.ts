import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, relative, resolve } from 'node:path'
import { config } from '../config'

/**
 * 文风来源有三层，优先级从高到低：
 * 1. 当前激活的 profile（style-profiles/<id>/style.md + examples.md）
 * 2. workspace/style.md（人工覆盖）
 * 3. style/style.md + style/examples.md（旧的自动提取结果）
 *
 * 「默认文风」是一个特殊 profile：它走 2/3 两层，保持老项目零配置可用。
 * 一旦选了具体 profile，就以 profile 为准；profile 文件被删空时回落到默认，
 * 并把 profileFallback 标记出来，界面可以提示「这套文风文件没了」。
 */

export type StyleSource = 'manual' | 'auto' | 'manual+auto'

export interface StyleContext {
  text: string
  chars: number
  truncated: boolean
  source: StyleSource
  files: string[]
  /** 实际生效的文风 id；回落到默认时也会写 'default' */
  profile: string
  /** 选了 profile 但文件不存在，已回落到默认 */
  profileFallback: boolean
}

const HEADER = [
  '【风格参考】以下内容只用于模仿语言特征（叙事视角、句式节奏、对话方式、修辞习惯、情绪基调）。',
  '绝对禁止复用其中的人名、专有名词、地名、情节与完整原句；不得把示例段落直接写入输出。',
].join('\n')

export const DEFAULT_PROFILE = 'default'

export class StyleError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'StyleError'
    this.code = code
    this.status = status
  }
}

interface StyleMeta {
  path: string
  mtimeMs: number
  size: number
}

interface StyleSnapshot extends StyleMeta {
  text: string
}

/** 只做 stat，不读正文；缓存命中时正文完全不会被读取。 */
function statStyle(file: string): StyleMeta | null {
  try {
    const st = statSync(file)
    if (!st.isFile() || st.size === 0) return null
    return { path: file, mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return null
  }
}

/** 缓存未命中时才读取正文；不存在、为空、不可读都返回 null，不抛错。 */
function readStyle(meta: StyleMeta): StyleSnapshot | null {
  try {
    const text = readFileSync(meta.path, 'utf8').replace(/^\uFEFF/, '').trim()
    if (!text) return null
    return { ...meta, text }
  } catch {
    return null
  }
}

/** 列出目录时也要读正文算字数，这里用同步读；文风文件都很小。 */
function readText(file: string): string {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim()
  } catch {
    return ''
  }
}

function label(file: string): string {
  return relative(config.projectRoot, file).replace(/\\/g, '/')
}

/** 超预算时按段落边界截断，避免把示例切成半句。 */
function cutAtBoundary(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  const limit = Math.max(1, max)
  const slice = text.slice(0, limit)
  const cut = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('\n'))
  const body = cut >= Math.floor(limit * 0.6) ? slice.slice(0, cut) : slice
  return { text: `${body.trimEnd()}\n……（风格参考已按预算截断）`, truncated: true }
}

/** profile 目录名就是 id：单层、不以点开头、不含路径字符。 */
export function isProfileId(value: string): boolean {
  if (!value || value.length > 40 || value === DEFAULT_PROFILE) return false
  if (value !== basename(value) || value.startsWith('.')) return false
  // eslint-disable-next-line no-control-regex
  return !/[\\/:*?"<>|\u0000-\u001f]/.test(value)
}

/** 读 studio/style.json；文件缺失或写坏都安静回落到默认文风。 */
function readActiveProfile(): string {
  try {
    const raw = JSON.parse(readFileSync(config.style.settingsFile, 'utf8')) as {
      activeProfile?: unknown
    }
    const id = typeof raw.activeProfile === 'string' ? raw.activeProfile.trim() : ''
    return id || DEFAULT_PROFILE
  } catch {
    return DEFAULT_PROFILE
  }
}

interface StyleFiles {
  manual: StyleMeta | null
  summary: StyleMeta | null
  examples: StyleMeta | null
  fallback: boolean
}

/**
 * 解析某个 profile 实际要用哪些文件。
 * profile 里两个文件都没有时回落到默认，并标记 fallback——不能让一次误删把文风直接清空。
 */
function resolveFiles(active: string): StyleFiles {
  const defaults = (): StyleFiles => ({
    manual: statStyle(config.style.manualFile),
    summary: statStyle(config.style.summaryFile),
    examples: statStyle(config.style.examplesFile),
    fallback: false,
  })

  if (active === DEFAULT_PROFILE) return defaults()
  if (!isProfileId(active)) return { ...defaults(), fallback: true }

  const dir = resolve(config.style.profilesDir, active)
  const summary = statStyle(resolve(dir, 'style.md'))
  const examples = statStyle(resolve(dir, 'examples.md'))
  if (!summary && !examples) return { ...defaults(), fallback: true }
  // 选了 profile 就不再读 workspace/style.md：否则用户会以为切换没生效
  return { manual: null, summary, examples, fallback: false }
}

let cache: { key: string; value: StyleContext | null } | null = null

/** 按指定的文风 id 构建上下文；getStyleContext 与文风列表共用这一份逻辑。 */
function buildContext(active: string, useCache = true): StyleContext | null {
  const files = resolveFiles(active)

  const keyOf = (meta: StyleMeta | null) => (meta ? `${meta.mtimeMs}:${meta.size}` : '-')
  const key = [
    active,
    files.fallback ? 'fallback' : 'profile',
    keyOf(files.manual),
    keyOf(files.summary),
    keyOf(files.examples),
    config.style.maxChars,
  ].join('|')

  if (useCache && cache && cache.key === key) return cache.value

  if (!files.manual && !files.summary && !files.examples) {
    if (useCache) cache = { key, value: null }
    return null
  }

  const manual = files.manual ? readStyle(files.manual) : null
  const summary = files.summary ? readStyle(files.summary) : null
  const examples = files.examples ? readStyle(files.examples) : null

  if (!manual && !summary && !examples) {
    if (useCache) cache = { key, value: null }
    return null
  }

  const blocks: string[] = []
  const used: string[] = []

  if (manual) {
    blocks.push(`【人工风格说明｜最高优先】\n${manual.text}`)
    used.push(label(manual.path))
  }

  if (summary || examples) {
    const auto: string[] = []
    if (summary) {
      auto.push(`【风格特征】\n${summary.text}`)
      used.push(label(summary.path))
    }
    if (examples) {
      auto.push(`【原文示例｜逐字摘录，仅作语感参照】\n${examples.text}`)
      used.push(label(examples.path))
    }
    blocks.push(auto.join('\n\n'))
  }

  const composed = `${HEADER}\n\n${blocks.join('\n\n')}`
  const cut = cutAtBoundary(composed, config.style.maxChars)
  const source: StyleSource =
    manual && (summary || examples) ? 'manual+auto' : manual ? 'manual' : 'auto'

  const value: StyleContext = {
    text: cut.text,
    chars: cut.text.length,
    truncated: cut.truncated,
    source,
    files: used,
    profile: files.fallback || active === DEFAULT_PROFILE ? DEFAULT_PROFILE : active,
    profileFallback: files.fallback,
  }
  cache = useCache ? { key, value } : cache
  return value
}

/**
 * 读取风格上下文。优先级见文件头；每次只 stat 三个文件，命中缓存不读正文。
 * 任何异常都静默返回 null，生成接口继续使用基础提示词。
 */
export function getStyleContext(): StyleContext | null {
  try {
    return buildContext(readActiveProfile())
  } catch {
    return null
  }
}

export function getStyleBudget(): number {
  return config.style.maxChars
}

/* ------------------------------------------------------------------ *
 * 多文风列表与切换
 * ------------------------------------------------------------------ */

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
  /** 默认文风（workspace/style.md > style/）的当前情况 */
  default: {
    chars: number
    source: StyleSource | null
    files: string[]
  }
  profiles: StyleProfileInfo[]
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

/** 列出所有可用文风；没有 style.md 也没有 examples.md 的空目录不显示。 */
export function listStyleProfiles(): StyleCatalog {
  const active = readActiveProfile()

  let entries: string[] = []
  try {
    entries = readdirSync(config.style.profilesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter(isProfileId)
  } catch {
    // 目录不存在＝只有默认文风，不报错
  }

  const profiles = entries
    .map((id) => {
      const dir = resolve(config.style.profilesDir, id)
      const summary = readText(resolve(dir, 'style.md'))
      const examples = readText(resolve(dir, 'examples.md'))
      return {
        id,
        // 和 /api/style 用同一套注入后的字数（含头部与截断），避免下拉框与预览对不上
        chars: buildContext(id, false)?.chars ?? summary.length + examples.length,
        hasSummary: summary.length > 0,
        hasExamples: examples.length > 0,
        active: id === active,
      }
    })
    .filter((item) => item.hasSummary || item.hasExamples)
    .sort((a, b) => collator.compare(a.id, b.id))

  // 默认文风单独算：它读的是 style/ 与 workspace/style.md，和 profile 目录无关。
  // 不走缓存，避免列一次文风就把当前 profile 的缓存挤掉。
  const fallback = buildContext(DEFAULT_PROFILE, false)

  return {
    active,
    budget: config.style.maxChars,
    default: {
      chars: fallback?.chars ?? 0,
      source: fallback?.source ?? null,
      files: fallback?.files ?? [],
    },
    profiles,
  }
}

/**
 * 切换文风。只写 studio/style.json，不动任何文风内容。
 * 选中的 profile 必须有至少一个非空文件，否则 400——避免切到一个空文风让生成悄悄退化。
 */
export function setActiveProfile(id: string): void {
  const next = id.trim()
  if (next !== DEFAULT_PROFILE) {
    if (!isProfileId(next)) {
      throw new StyleError('INVALID_PROFILE', '文风 id 不合法，只接受 style-profiles 下的单层目录名')
    }
    const dir = resolve(config.style.profilesDir, next)
    const summary = readText(resolve(dir, 'style.md'))
    const examples = readText(resolve(dir, 'examples.md'))
    if (!summary && !examples) {
      throw new StyleError('PROFILE_NOT_FOUND', `文风「${next}」不存在或内容为空`)
    }
  }

  mkdirSync(dirname(config.style.settingsFile), { recursive: true })
  const payload = JSON.stringify({ activeProfile: next }, null, 2)
  const temp = `${config.style.settingsFile}.${process.pid}.tmp`
  writeFileSync(temp, payload, 'utf8')
  renameSync(temp, config.style.settingsFile)
  // 立即失效：下一次生成必须用新文件，不能等 mtime 自己变
  cache = null
}
