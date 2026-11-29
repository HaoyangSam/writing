/**
 * 词级差异（纯 JS，不引依赖）。
 *
 * 为什么自己写：
 * - 中文没有空格，按「词」切要先分词；按「字」切反而最准——改一个字就亮一个字。
 * - 西文按词切，避免 hello → hello! 被拆成一堆单字符块。
 * - 这里只需要「显示改了什么」，不需要 patch / apply / 三方合并，通用 diff 库的功能是负担。
 *
 * 算法：Myers O(ND)，动手前先剥掉公共前后缀（局部改写能省掉大部分计算）。
 * 遇到病态输入（改得面目全非、编辑距离爆炸）依次退回：按字 → 按行 → 整段替换。
 * 宁可粗一点，也不能让界面卡住——差异视图是给人看的，不是给机器打补丁的。
 */

export type DiffKind = 'equal' | 'insert' | 'delete'

export interface DiffSegment {
  kind: DiffKind
  text: string
}

/** word=按字词，line=改动过大退回按行，replace=整段替换 */
export type DiffGranularity = 'word' | 'line' | 'replace'

export interface DiffResult {
  segments: DiffSegment[]
  /** 新增字数，不计空白 */
  added: number
  /** 删除字数，不计空白 */
  removed: number
  /** 改动块数：连续的一段改动算一块 */
  chunks: number
  granularity: DiffGranularity
  identical: boolean
}

interface TokenOp {
  kind: DiffKind
  text: string
}

/** 逐字粒度上限：超过就走按行，避免 O(ND) 在大稿子上把主线程占住 */
const MAX_WORD_TOKENS = 6000
const MAX_LINE_TOKENS = 4000
const MAX_EDIT_DISTANCE = 1200

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/
const WORD_CHAR = /[A-Za-z0-9_'-]/

/**
 * 切片规则：
 * - 汉字/假名/谚文：一字一个 token
 * - 西文与数字：连续一段算一个 token
 * - 空白：连续一段算一个 token（缩进和换行不该拆成几十个块）
 * - 其余标点：一个字符一个 token
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  let word = ''
  let space = ''

  const flushWord = () => {
    if (word) {
      tokens.push(word)
      word = ''
    }
  }
  const flushSpace = () => {
    if (space) {
      tokens.push(space)
      space = ''
    }
  }

  for (const char of text) {
    if (CJK.test(char)) {
      flushWord()
      flushSpace()
      tokens.push(char)
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      flushWord()
      space += char
      continue
    }
    if (WORD_CHAR.test(char)) {
      flushSpace()
      word += char
      continue
    }
    flushWord()
    flushSpace()
    tokens.push(char)
  }

  flushWord()
  flushSpace()
  return tokens
}

/** 按行切，换行符留在行尾，拼回去与原文逐字节一致。 */
function splitLines(text: string): string[] {
  const lines = text.split('\n')
  return lines.map((line, index) => (index === lines.length - 1 ? line : `${line}\n`))
}

function mergeOps(ops: TokenOp[]): DiffSegment[] {
  const merged: DiffSegment[] = []
  for (const op of ops) {
    if (!op.text) continue
    const last = merged[merged.length - 1]
    if (last && last.kind === op.kind) last.text += op.text
    else merged.push({ kind: op.kind, text: op.text })
  }
  return merged
}

/**
 * Myers 差分核心。返回 null 表示编辑距离超过 maxD，交给调用方降级。
 * trace[d] 记录的是「走第 d 步之前」的 V，回溯时正好用来推上一步落在哪条对角线。
 */
function myersOps(a: string[], b: string[], maxD: number): TokenOp[] | null {
  const n = a.length
  const m = b.length
  if (n === 0 && m === 0) return []
  if (n === 0) return [{ kind: 'insert', text: b.join('') }]
  if (m === 0) return [{ kind: 'delete', text: a.join('') }]

  const limit = Math.min(n + m, maxD)
  const trace: Array<Map<number, number>> = []
  const v = new Map<number, number>()
  v.set(1, 0)

  for (let d = 0; d <= limit; d += 1) {
    trace.push(new Map(v))
    for (let k = -d; k <= d; k += 2) {
      const down = v.get(k + 1)
      const right = v.get(k - 1)
      let x: number
      if (k === -d || (k !== d && (right ?? -Infinity) < (down ?? -Infinity))) {
        x = down ?? 0
      } else {
        x = (right ?? 0) + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v.set(k, x)
      if (x >= n && y >= m) {
        return backtrack(trace, a, b, d)
      }
    }
  }

  return null
}

function backtrack(
  trace: Array<Map<number, number>>,
  a: string[],
  b: string[],
  distance: number,
): TokenOp[] {
  const ops: TokenOp[] = []
  let x = a.length
  let y = b.length

  for (let d = distance; d > 0; d -= 1) {
    const v = trace[d]
    const k = x - y
    const right = v.get(k - 1)
    const down = v.get(k + 1)
    const prevK = k === -d || (k !== d && (right ?? -Infinity) < (down ?? -Infinity)) ? k + 1 : k - 1
    const prevX = v.get(prevK) ?? 0
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      ops.push({ kind: 'equal', text: a[x - 1] })
      x -= 1
      y -= 1
    }

    if (x === prevX) {
      ops.push({ kind: 'insert', text: b[y - 1] })
      y -= 1
    } else {
      ops.push({ kind: 'delete', text: a[x - 1] })
      x -= 1
    }
  }

  while (x > 0 && y > 0) {
    ops.push({ kind: 'equal', text: a[x - 1] })
    x -= 1
    y -= 1
  }
  while (x > 0) {
    ops.push({ kind: 'delete', text: a[x - 1] })
    x -= 1
  }
  while (y > 0) {
    ops.push({ kind: 'insert', text: b[y - 1] })
    y -= 1
  }

  return mergeOps(ops.reverse())
}

/** 剥掉公共前后缀再跑 Myers；返回 null 表示需要降级。 */
function diffTokens(a: string[], b: string[], maxD: number): TokenOp[] | null {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1

  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const core = myersOps(a.slice(start, endA), b.slice(start, endB), maxD)
  if (core === null) return null

  const ops: TokenOp[] = []
  if (start > 0) ops.push({ kind: 'equal', text: a.slice(0, start).join('') })
  ops.push(...core)
  if (endA < a.length) ops.push({ kind: 'equal', text: a.slice(endA).join('') })
  return ops
}

const visibleLength = (text: string) => text.replace(/\s/g, '').length

function summarize(segments: DiffSegment[], granularity: DiffGranularity): DiffResult {
  let added = 0
  let removed = 0
  let chunks = 0
  let inChunk = false

  for (const segment of segments) {
    if (segment.kind === 'equal') {
      inChunk = false
      continue
    }
    if (segment.kind === 'insert') added += visibleLength(segment.text)
    else removed += visibleLength(segment.text)
    if (!inChunk) {
      chunks += 1
      inChunk = true
    }
  }

  return { segments, added, removed, chunks, granularity, identical: chunks === 0 }
}

/** 主入口：给出原文与候选，返回可直接渲染的片段与一行统计。 */
export function diffText(before: string, after: string): DiffResult {
  if (before === after) {
    return {
      segments: before ? [{ kind: 'equal', text: before }] : [],
      added: 0,
      removed: 0,
      chunks: 0,
      granularity: 'word',
      identical: true,
    }
  }

  const beforeTokens = tokenize(before)
  const afterTokens = tokenize(after)
  if (beforeTokens.length + afterTokens.length <= MAX_WORD_TOKENS) {
    const ops = diffTokens(beforeTokens, afterTokens, MAX_EDIT_DISTANCE)
    if (ops) return summarize(mergeOps(ops), 'word')
  }

  const beforeLines = splitLines(before)
  const afterLines = splitLines(after)
  if (beforeLines.length + afterLines.length <= MAX_LINE_TOKENS) {
    const ops = diffTokens(beforeLines, afterLines, MAX_EDIT_DISTANCE)
    if (ops) return summarize(mergeOps(ops), 'line')
  }

  return summarize(
    mergeOps([
      { kind: 'delete', text: before },
      { kind: 'insert', text: after },
    ]),
    'replace',
  )
}
