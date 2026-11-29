#!/usr/bin/env node
/**
 * 真实风格统计脚本（零依赖，纯 Node 内置能力）
 *
 * 输入：samples/source.txt（及可选的 samples/held-out.txt）
 * 输出：style/baseline.json、style/examples.md、style/validation.json、style/meta.json
 *
 * 所有数值均由本脚本对原文实时计算，脚本内不存在任何统计结果常量。
 * 唯一预置的是中文功能词表与标点集合，属于语言常识，不是样本数据。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const ROOT = path.resolve(__dirname, '..')
const ALGORITHM_VERSION = 'style-analyzer/0.1.0'

// 句子边界：中文与英文句末标点，连续标点（如“……”）合并为一个边界
const SENTENCE_BOUNDARY = /[。！？!?…]+/
/**
 * 对白引号：直双引号 "..."、中文弯双引号 “...” 与直角引号 「...」。
 * 三种都要认。只认其中一种时，换一种引号风格的文本对白比例会直接归零。
 */
const DIALOGUE_STYLES = [
  { name: 'straight-double-quote', open: '"', close: '"', pattern: /"([^"]*)"/g },
  { name: 'curly-double-quote', open: '\u201C', close: '\u201D', pattern: /\u201C([^\u201D]*)\u201D/g },
  { name: 'corner-bracket', open: '\u300C', close: '\u300D', pattern: /\u300C([^\u300D]*)\u300D/g },
]

// 常见功能词，仅用于额外输出一版“实词”榜单，原始榜单仍完整保留
const STOPWORDS = new Set([
  '的', '了', '是', '在', '和', '也', '就', '都', '而', '及', '与', '着', '或',
  '一个', '没有', '我们', '你们', '他们', '她们', '这', '那', '不', '有', '我',
  '你', '他', '她', '它', '被', '把', '对', '从', '到', '为', '上', '下', '里',
  '中', '很', '又', '还', '只', '但', '却', '因为', '所以', '如果', '虽然',
  '于是', '已经', '可以', '就是', '这个', '那个', '什么', '怎么', '这样', '那样',
  '起来', '出来', '过去', '现在', '时候', '自己', '知道', '觉得', '似乎', '一样',
  // 结构助词、语气词与单字虚词：不参与“实词”榜，原始榜单不受影响
  '地', '得', '过', '一', '吗', '呢', '吧', '啊', '呀', '嘛', '哦', '嗯', '之',
  '其', '此', '该', '各', '每', '某', '凡', '等', '般', '么', '所', '以', '于',
  '给', '让', '往', '向', '跟', '比', '才', '再', '太', '更', '最', '没', '别',
])

const PUNCTUATION = {
  period: '。',
  comma: '，',
  question: '？',
  exclamation: '！',
  ellipsis: '…',
  dash: '—',
  colon: '：',
  semicolon: '；',
  enumeration: '、',
}

const SENTENCE_BUCKETS = [
  { label: '1-5', min: 1, max: 5 },
  { label: '6-10', min: 6, max: 10 },
  { label: '11-15', min: 11, max: 15 },
  { label: '16-20', min: 16, max: 20 },
  { label: '21-30', min: 21, max: 30 },
  { label: '31-40', min: 31, max: 40 },
  { label: '41-60', min: 41, max: 60 },
  { label: '61+', min: 61, max: Infinity },
]

function arg(name, fallback) {
  const flag = `--${name}`
  const index = process.argv.indexOf(flag)
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1]
  return fallback
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function cleanLength(text) {
  return text.replace(/\s/g, '').length
}

function readText(filePath) {
  const bytes = fs.readFileSync(filePath)
  const text = bytes
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
  return { bytes, text }
}

function splitParagraphs(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function splitSentences(paragraph) {
  return paragraph
    .split(SENTENCE_BOUNDARY)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/** 按三种引号风格分别提取对白内容，并判断是否存在未闭合引号。 */
function collectDialogues(text) {
  const byStyle = {}
  let unclosed = false

  for (const style of DIALOGUE_STYLES) {
    style.pattern.lastIndex = 0
    byStyle[style.name] = [...text.matchAll(style.pattern)].map((match) => match[1])

    if (style.open === style.close) {
      if (countChar(text, style.open) % 2 !== 0) unclosed = true
    } else {
      if (countChar(text, style.open) !== countChar(text, style.close)) unclosed = true
    }
  }

  return { byStyle, unclosed }
}

function countChar(text, char) {
  return text.split(char).length - 1
}

/** 段落里是否存在任意一种引号包裹的对白。 */
function hasDialogue(text) {
  return DIALOGUE_STYLES.some((style) => {
    style.pattern.lastIndex = 0
    const found = style.pattern.test(text)
    style.pattern.lastIndex = 0
    return found
  })
}

function median(numbers) {
  if (numbers.length === 0) return 0
  const sorted = [...numbers].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle]
  return (sorted[middle - 1] + sorted[middle]) / 2
}

function percentile(numbers, p) {
  if (numbers.length === 0) return 0
  const sorted = [...numbers].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]
}

function tokenize(text) {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
  const words = []
  for (const part of segmenter.segment(text)) {
    if (!part.isWordLike) continue
    const word = part.segment.trim()
    if (!word) continue
    // 只要含汉字的词，纯数字与纯标点不计入
    if (!/[\u3400-\u9fffa-zA-Z]/.test(word)) continue
    words.push(word)
  }
  return words
}

function analyze(text, filePath, bytes) {
  const nonSpaceChars = text.replace(/\s/g, '').length
  const paragraphs = splitParagraphs(text)

  const sentences = []
  const paragraphInfos = []

  for (let i = 0; i < paragraphs.length; i += 1) {
    const paragraph = paragraphs[i]
    const parts = splitSentences(paragraph)
    for (const part of parts) {
      sentences.push({ text: part, length: cleanLength(part), paragraph: i + 1 })
    }
    paragraphInfos.push({
      index: i + 1,
      text: paragraph,
      length: cleanLength(paragraph),
      sentenceCount: parts.length,
    })
  }

  const sentenceLengths = sentences.map((item) => item.length)
  const { text: longestSentence, length: longestSentenceLength, paragraph: longestSentenceParagraph } =
    sentences.reduce(
      (max, item) => (item.length > max.length ? item : max),
      sentences[0] || { text: '', length: 0, paragraph: 0 },
    )

  // 对白：三种引号风格分别配对后汇总
  let dialogueChars = 0
  let dialogueParagraphs = 0
  let quotePairs = 0
  let quoteChars = 0
  const oddQuoteParagraphs = []
  const stylePairs = {}
  const styleChars = {}

  for (const style of DIALOGUE_STYLES) {
    stylePairs[style.name] = 0
    styleChars[style.name] = 0
    // 引号字符数（开引号 + 闭引号）；直双引号两端同一个字符
    quoteChars +=
      style.open === style.close
        ? countChar(text, style.open)
        : countChar(text, style.open) + countChar(text, style.close)
  }

  for (const paragraph of paragraphInfos) {
    const found = collectDialogues(paragraph.text)
    if (found.unclosed) oddQuoteParagraphs.push(paragraph.index)

    let paragraphPairs = 0
    let paragraphChars = 0

    for (const style of DIALOGUE_STYLES) {
      const inner = found.byStyle[style.name]
      if (inner.length === 0) continue
      stylePairs[style.name] += inner.length
      const chars = inner.reduce((sum, item) => sum + cleanLength(item), 0)
      styleChars[style.name] += chars
      paragraphPairs += inner.length
      paragraphChars += chars
    }

    quotePairs += paragraphPairs
    dialogueChars += paragraphChars
    if (paragraphPairs > 0) dialogueParagraphs += 1
  }

  const usedQuoteStyles = DIALOGUE_STYLES.filter((style) => stylePairs[style.name] > 0).map(
    (style) => style.name,
  )
  const quoteStyle =
    usedQuoteStyles.length === 0
      ? 'none'
      : usedQuoteStyles.length === 1
        ? usedQuoteStyles[0]
        : 'mixed'

  // 标点
  const punctuationDetail = {}
  let punctuationTotal = 0
  for (const [name, char] of Object.entries(PUNCTUATION)) {
    const count = text.split(char).length - 1
    punctuationDetail[name] = count
    punctuationTotal += count
  }

  // 词
  const words = tokenize(text)
  const wordCounts = new Map()
  for (const word of words) {
    wordCounts.set(word, (wordCounts.get(word) || 0) + 1)
  }
  const totalWords = words.length
  const uniqueWords = wordCounts.size
  const typeTokenRatio = totalWords > 0 ? uniqueWords / totalWords : 0

  const sortedWords = [...wordCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'),
  )

  const topWords = sortedWords.slice(0, 30).map(([word, count]) => ({
    word,
    count,
    per1000: round((count / Math.max(totalWords, 1)) * 1000),
  }))

  const topContentWords = sortedWords
    .filter(([word]) => !STOPWORDS.has(word))
    .slice(0, 30)
    .map(([word, count]) => ({
      word,
      count,
      per1000: round((count / Math.max(totalWords, 1)) * 1000),
    }))

  // 单字频率（仅汉字）
  const charCounts = new Map()
  for (const char of text) {
    if (/[\u4e00-\u9fa5]/.test(char)) {
      charCounts.set(char, (charCounts.get(char) || 0) + 1)
    }
  }
  const topChars = [...charCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 20)
    .map(([char, count]) => ({ char, count }))

  // 句长直方图
  const histogram = SENTENCE_BUCKETS.map((bucket) => ({
    range: bucket.label,
    count: sentenceLengths.filter((length) => length >= bucket.min && length <= bucket.max).length,
  }))

  const paragraphLengths = paragraphInfos.map((item) => item.length)
  const longestParagraph = paragraphInfos.reduce(
    (max, item) => (item.length > max.length ? item : max),
    paragraphInfos[0] || { index: 0, length: 0, text: '' },
  )

  const fileRelative = path.relative(ROOT, filePath).split(path.sep).join('/')
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')

  return {
    algorithmVersion: ALGORITHM_VERSION,
    generatedAt: new Date().toISOString(),
    source: {
      file: fileRelative,
      bytes: bytes.length,
      chars: text.length,
      nonSpaceChars,
      sha256_16: sha256.slice(0, 16),
      paragraphs: paragraphs.length,
      sentences: sentences.length,
    },
    sentences: {
      count: sentences.length,
      avgLength: round(
        sentenceLengths.reduce((sum, value) => sum + value, 0) / Math.max(sentenceLengths.length, 1),
      ),
      medianLength: round(median(sentenceLengths)),
      p90Length: percentile(sentenceLengths, 0.9),
      maxLength: longestSentenceLength,
      maxSentence: {
        text: longestSentence,
        paragraph: longestSentenceParagraph,
      },
      histogram,
    },
    paragraphs: {
      count: paragraphInfos.length,
      avgLength: round(
        paragraphLengths.reduce((sum, value) => sum + value, 0) / Math.max(paragraphLengths.length, 1),
      ),
      medianLength: round(median(paragraphLengths)),
      maxLength: longestParagraph.length,
      maxParagraphIndex: longestParagraph.index,
      avgSentencesPerParagraph: round(
        sentences.length / Math.max(paragraphInfos.length, 1),
      ),
    },
    dialogue: {
      quoteStyle,
      styles: Object.fromEntries(
        DIALOGUE_STYLES.map((style) => [
          style.name,
          { pairs: stylePairs[style.name], chars: styleChars[style.name] },
        ]),
      ),
      quoteChars,
      quotePairs,
      oddQuoteParagraphs,
      chars: dialogueChars,
      charRatio: round(dialogueChars / Math.max(nonSpaceChars, 1), 4),
      paragraphCount: dialogueParagraphs,
      paragraphRatio: round(dialogueParagraphs / Math.max(paragraphInfos.length, 1), 4),
    },
    punctuation: {
      total: punctuationTotal,
      per1000Chars: round((punctuationTotal / Math.max(nonSpaceChars, 1)) * 1000),
      detail: punctuationDetail,
    },
    lexical: {
      method: 'Intl.Segmenter(zh-CN, word)',
      totalWords,
      uniqueWords,
      typeTokenRatio: round(typeTokenRatio, 4),
      topWords,
      topContentWords,
      stopwordsUsed: [...STOPWORDS],
      topChars,
    },
  }
}

/**
 * 选出 2-3 段代表性原文。
 * 评分项：段长接近均值、句数 2-6、对白覆盖、实词命中；不改变原文一个字。
 */
function pickExamples(paragraphInfos, baseline, limit) {
  const avgParagraphLength = baseline.paragraphs.avgLength
  const wordSet = new Set(baseline.lexical.topContentWords.map((item) => item.word))
  const dialogueHeavy = baseline.dialogue.charRatio > 0.1

  const candidates = paragraphInfos.map((paragraph) => {
    const lengthScore =
      1 - Math.min(1, Math.abs(paragraph.length - avgParagraphLength) / Math.max(avgParagraphLength, 1))

    const sentenceScore =
      paragraph.sentenceCount >= 2 && paragraph.sentenceCount <= 6
        ? 1
        : 1 / (1 + Math.abs(paragraph.sentenceCount - 4))

    const hasDialogueParagraph = hasDialogue(paragraph.text)
    const dialogueScore = dialogueHeavy ? (hasDialogueParagraph ? 1 : 0.4) : 0.7

    const hits = new Set()
    for (const word of tokenize(paragraph.text)) {
      if (wordSet.has(word)) hits.add(word)
    }
    const vocabScore = Math.min(1, hits.size / 10)

    let score =
      lengthScore * 0.4 + sentenceScore * 0.2 + dialogueScore * 0.2 + vocabScore * 0.2
    if (paragraph.length > 480) score -= 0.12
    if (paragraph.length < 40) score -= 0.3

    return {
      ...paragraph,
      score: round(score, 4),
      signals: {
        lengthScore: round(lengthScore, 3),
        sentenceScore: round(sentenceScore, 3),
        dialogueScore: round(dialogueScore, 3),
        vocabScore: round(vocabScore, 3),
      },
    }
  })

  const sorted = [...candidates].sort((a, b) => b.score - a.score)
  const picked = []

  for (const candidate of sorted) {
    if (picked.length >= limit) break
    // 段落间至少隔 5 段，避免三段来自同一处
    if (!picked.every((item) => Math.abs(item.index - candidate.index) >= 5)) continue
    const totalChars = picked.reduce((sum, item) => sum + item.length, 0)
    if (picked.length >= 2 && totalChars + candidate.length > 1600) continue
    picked.push(candidate)
  }

  // 段落太少时放宽间隔，保证至少 2 段
  if (picked.length < 2) {
    picked.length = 0
    for (const candidate of sorted) {
      if (picked.length >= 2) break
      if (Math.abs((picked[0]?.index ?? -99) - candidate.index) < 2) continue
      picked.push(candidate)
    }
  }

  return picked.sort((a, b) => a.index - b.index)
}

function renderExamples(baseline, picked, sourceLabel) {
  const lines = []
  lines.push('# 风格示例（自动摘录）')
  lines.push('')
  lines.push(`- 来源：\`${sourceLabel}\``)
  lines.push(
    `- 源文本：${baseline.source.chars} 字符 / ${baseline.paragraphs.count} 段 / ${baseline.sentences.count} 句`,
  )
  lines.push(`- 生成时间：${baseline.generatedAt}`)
  lines.push(`- 算法：\`${ALGORITHM_VERSION}\`，段长接近均值、句数 2–6、对白覆盖、实词命中四项加权`)
  lines.push('- 说明：以下为原文逐字摘录，未做任何改写；仅供模仿语感，不要照抄内容。')
  lines.push('')

  picked.forEach((item, index) => {
    lines.push(`## 示例 ${index + 1} · 第 ${item.index} 段 · ${item.length} 字 · 得分 ${item.score.toFixed(3)}`)
    lines.push('')
    lines.push(`> ${item.text}`)
    lines.push('')
  })

  return `${lines.join('\n')}\n`
}

function compareMetrics(sourceBaseline, heldOutBaseline) {
  const percent = (value, reference) =>
    reference === 0 ? 0 : round(((value - reference) / reference) * 100, 2)

  const sourceTop = new Set(sourceBaseline.lexical.topWords.map((item) => item.word))
  const heldTop = new Set(heldOutBaseline.lexical.topWords.map((item) => item.word))
  const intersection = [...sourceTop].filter((word) => heldTop.has(word))
  const union = new Set([...sourceTop, ...heldTop])
  const jaccard = union.size > 0 ? round(intersection.length / union.size, 4) : 0

  const avgSentenceDelta = percent(
    heldOutBaseline.sentences.avgLength,
    sourceBaseline.sentences.avgLength,
  )
  const dialogueDelta = percent(
    heldOutBaseline.dialogue.charRatio,
    sourceBaseline.dialogue.charRatio,
  )
  const punctuationDelta = percent(
    heldOutBaseline.punctuation.per1000Chars,
    sourceBaseline.punctuation.per1000Chars,
  )

  const criteria = {
    avgSentenceLengthPct: 15,
    dialogueCharRatioPct: 25,
    punctuationPer1000Pct: 15,
    topWordsOverlapMin: 12,
  }

  const checks = {
    avgSentenceLength: Math.abs(avgSentenceDelta) <= criteria.avgSentenceLengthPct,
    dialogueCharRatio: Math.abs(dialogueDelta) <= criteria.dialogueCharRatioPct,
    punctuationPer1000: Math.abs(punctuationDelta) <= criteria.punctuationPer1000Pct,
    topWordsOverlap: intersection.length >= criteria.topWordsOverlapMin,
  }

  const verdict = Object.values(checks).every(Boolean) ? 'stable' : 'review-needed'

  return {
    source: {
      file: sourceBaseline.source.file,
      chars: sourceBaseline.source.chars,
      sentences: sourceBaseline.sentences.count,
    },
    heldOut: {
      file: heldOutBaseline.source.file,
      chars: heldOutBaseline.source.chars,
      sentences: heldOutBaseline.sentences.count,
    },
    comparison: {
      avgSentenceLength: {
        source: sourceBaseline.sentences.avgLength,
        heldOut: heldOutBaseline.sentences.avgLength,
        deltaPct: avgSentenceDelta,
        pass: checks.avgSentenceLength,
      },
      dialogueCharRatio: {
        source: sourceBaseline.dialogue.charRatio,
        heldOut: heldOutBaseline.dialogue.charRatio,
        deltaPct: dialogueDelta,
        pass: checks.dialogueCharRatio,
      },
      punctuationPer1000: {
        source: sourceBaseline.punctuation.per1000Chars,
        heldOut: heldOutBaseline.punctuation.per1000Chars,
        deltaPct: punctuationDelta,
        pass: checks.punctuationPer1000,
      },
      topWordsOverlap: {
        topN: 30,
        overlap: intersection.length,
        jaccard,
        pass: checks.topWordsOverlap,
      },
    },
    criteria,
    verdict,
  }
}

function main() {
  const sourceArg = arg('source', 'samples/source.txt')
  const heldOutArg = arg('held-out', 'samples/held-out.txt')
  const outArg = arg('out', 'style')
  const examplesLimit = Math.max(2, Math.min(3, Number(arg('examples-count', '3')) || 3))

  const sourcePath = path.resolve(ROOT, sourceArg)
  const heldOutPath = path.resolve(ROOT, heldOutArg)
  const outDir = path.resolve(ROOT, outArg)

  if (!fs.existsSync(sourcePath)) {
    console.error(`[analyze-style] 找不到源文件：${sourcePath}`)
    process.exit(1)
  }

  fs.mkdirSync(outDir, { recursive: true })

  const source = readText(sourcePath)
  const baseline = analyze(source.text, sourcePath, source.bytes)
  const picked = pickExamples(
    splitParagraphs(source.text).map((text, index) => ({
      index: index + 1,
      text,
      length: cleanLength(text),
      sentenceCount: splitSentences(text).length,
    })),
    baseline,
    examplesLimit,
  )

  fs.writeFileSync(
    path.join(outDir, 'baseline.json'),
    `${JSON.stringify(baseline, null, 2)}\n`,
    'utf8',
  )
  fs.writeFileSync(
    path.join(outDir, 'examples.md'),
    renderExamples(baseline, picked, baseline.source.file),
    'utf8',
  )

  let validation = null
  if (fs.existsSync(heldOutPath)) {
    const heldOut = readText(heldOutPath)
    const heldOutBaseline = analyze(heldOut.text, heldOutPath, heldOut.bytes)
    validation = {
      algorithmVersion: ALGORITHM_VERSION,
      generatedAt: new Date().toISOString(),
      ...compareMetrics(baseline, heldOutBaseline),
    }
    fs.writeFileSync(
      path.join(outDir, 'validation.json'),
      `${JSON.stringify(validation, null, 2)}\n`,
      'utf8',
    )
  }

  const meta = {
    algorithmVersion: ALGORITHM_VERSION,
    generatedAt: baseline.generatedAt,
    source: baseline.source,
    heldOut: validation ? validation.heldOut : null,
    outputs: [
      'style/baseline.json',
      'style/examples.md',
      validation ? 'style/validation.json' : null,
      'style/meta.json',
    ].filter(Boolean),
    methods: {
      paragraph: '按非空行切分，trim 后为空的行丢弃',
      sentence: '以 。！？!?… 为界，连续标点合并；句长去除空白，不含句末标点，含句内标点',
      dialogue: '段落内配对识别直双引号 "..."、中文弯引号 “...” 与直角引号 「...」，统计引号内非空白字符',
      word: 'Intl.Segmenter(zh-CN, word)，过滤纯数字与标点',
      example: '段长接近均值 40%、句数 2-6 20%、对白覆盖 20%、实词命中 20%，段间隔 >= 5',
    },
    notes: [
      '所有数值由脚本实时计算，无硬编码统计结果',
      'held-out 仅用于同口径对比，不参与 baseline 生成',
      '示例段落逐字摘录，未做改写',
    ],
  }
  fs.writeFileSync(path.join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')

  console.log('')
  console.log('[analyze-style] 完成')
  console.log(`  源文件    ${baseline.source.file}（${baseline.source.bytes} bytes / ${baseline.source.chars} 字符）`)
  console.log(`  段落句数  ${baseline.paragraphs.count} 段 / ${baseline.sentences.count} 句`)
  console.log(
    `  句长      平均 ${baseline.sentences.avgLength} 字｜中位 ${baseline.sentences.medianLength}｜P90 ${baseline.sentences.p90Length}｜最长 ${baseline.sentences.maxLength}`,
  )
  console.log(
    `  对白      ${baseline.dialogue.quotePairs} 对 / ${baseline.dialogue.quoteChars} 个引号｜字符占比 ${(baseline.dialogue.charRatio * 100).toFixed(2)}%｜段占比 ${(baseline.dialogue.paragraphRatio * 100).toFixed(2)}%`,
  )
  console.log(
    `  标点      每千字 ${baseline.punctuation.per1000Chars} 个（句号 ${baseline.punctuation.detail.period}｜逗号 ${baseline.punctuation.detail.comma}｜问号 ${baseline.punctuation.detail.question}｜叹号 ${baseline.punctuation.detail.exclamation}）`,
  )
  console.log(
    `  词汇      ${baseline.lexical.totalWords} 词次 / ${baseline.lexical.uniqueWords} 唯一｜TTR ${baseline.lexical.typeTokenRatio}`,
  )
  console.log(
    `  实词 Top  ${baseline.lexical.topContentWords.slice(0, 8).map((item) => `${item.word}(${item.count})`).join('、')}`,
  )
  console.log(`  摘录段落  ${picked.map((item) => `第${item.index}段(${item.length}字)`).join('、')}`)
  if (validation) {
    console.log(
      `  验证      ${validation.verdict}｜句长 ${validation.comparison.avgSentenceLength.deltaPct}%｜对白 ${validation.comparison.dialogueCharRatio.deltaPct}%｜标点 ${validation.comparison.punctuationPer1000.deltaPct}%｜Top30 重合 ${validation.comparison.topWordsOverlap.overlap}`,
    )
  }
  console.log(`  输出      ${outDir}`)
  console.log('')
}

try {
  main()
} catch (error) {
  console.error('[analyze-style] 失败:', error)
  process.exit(1)
}
