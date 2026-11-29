import { readFileSync, statSync } from 'node:fs'
import { relative } from 'node:path'
import { config } from '../config'

export type StyleSource = 'manual' | 'auto' | 'manual+auto'

export interface StyleContext {
  text: string
  chars: number
  truncated: boolean
  source: StyleSource
  files: string[]
}

const HEADER = [
  '【风格参考】以下内容只用于模仿语言特征（叙事视角、句式节奏、对话方式、修辞习惯、情绪基调）。',
  '绝对禁止复用其中的人名、专有名词、地名、情节与完整原句；不得把示例段落直接写入输出。',
].join('\n')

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

let cache: { key: string; value: StyleContext | null } | null = null

/**
 * 读取风格上下文。优先级：workspace/style.md（人工覆盖）> style/style.md + style/examples.md。
 * 每次调用只 stat 三个文件取得 mtime + size；key 命中直接返回缓存，不读取正文。
 * 任何异常都静默返回 null，生成接口继续使用基础提示词。
 */
export function getStyleContext(): StyleContext | null {
  try {
    const manualMeta = statStyle(config.style.manualFile)
    const summaryMeta = statStyle(config.style.summaryFile)
    const examplesMeta = statStyle(config.style.examplesFile)
    const maxChars = config.style.maxChars

    const keyOf = (meta: StyleMeta | null) => (meta ? `${meta.mtimeMs}:${meta.size}` : '-')
    const key = [keyOf(manualMeta), keyOf(summaryMeta), keyOf(examplesMeta), maxChars].join('|')

    if (cache && cache.key === key) return cache.value

    if (!manualMeta && !summaryMeta && !examplesMeta) {
      cache = { key, value: null }
      return null
    }

    const manual = manualMeta ? readStyle(manualMeta) : null
    const summary = summaryMeta ? readStyle(summaryMeta) : null
    const examples = examplesMeta ? readStyle(examplesMeta) : null

    if (!manual && !summary && !examples) {
      cache = { key, value: null }
      return null
    }

    const blocks: string[] = []
    const files: string[] = []

    if (manual) {
      blocks.push(`【人工风格说明｜最高优先】\n${manual.text}`)
      files.push(label(manual.path))
    }

    if (summary || examples) {
      const auto: string[] = []
      if (summary) {
        auto.push(`【风格特征】\n${summary.text}`)
        files.push(label(summary.path))
      }
      if (examples) {
        auto.push(`【原文示例｜逐字摘录，仅作语感参照】\n${examples.text}`)
        files.push(label(examples.path))
      }
      blocks.push(auto.join('\n\n'))
    }

    const composed = `${HEADER}\n\n${blocks.join('\n\n')}`
    const cut = cutAtBoundary(composed, maxChars)
    const source: StyleSource =
      manual && (summary || examples) ? 'manual+auto' : manual ? 'manual' : 'auto'

    const value: StyleContext = {
      text: cut.text,
      chars: cut.text.length,
      truncated: cut.truncated,
      source,
      files,
    }
    cache = { key, value }
    return value
  } catch {
    return null
  }
}

export function getStyleBudget(): number {
  return config.style.maxChars
}
