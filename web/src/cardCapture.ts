import type { CardDraft } from './components/CardForm'

/**
 * 从探讨区「摘」一张卡：把选区变成可以存进卡片库的字段。
 *
 * 背景：AI 的回复大多是方法论（「口癖简化判断 / 不耐烦断句 / 口癖加信息」），
 * 整段存成角色卡，名字只能从【一、口癖简化判断】里抠，summary 变成一小段方法说明。
 * 卡片库该放的是设定，不是思考过程。
 *
 * 所以这里守两条：
 * 1. 只把**用户划出来的那一段**当素材，不猜整条回答。
 * 2. **识别出方法论就绝不自动填 `summary`**。`summary` 是唯一会被塞进每次生成的字段，
 *    空着让人自己写一句，比自动填一段方法论再污染提示词强得多。
 *
 * 全部是纯规则，不调模型：猜错一眼看得出，改两个字就行。
 */

const SUMMARY_LIMIT = 120
const LONG_FRAGMENT = 260

/** 「一个角色」里的「角色」不是名字。 */
const NAME_STOPLIST = new Set([
  '角色',
  '人物',
  '主角',
  '配角',
  '故事',
  '小说',
  '场景',
  '世界',
  '章节',
  '开头',
  '结尾',
  '情节',
  '问题',
  '读者',
  '时候',
  '东西',
  '家伙',
  '桥段',
  '设定',
  '灵感',
  '细节',
])

/** 方法论常见的字段名：「写法：」「示例：」是标签，不是实体。 */
const METHOD_LABELS = new Set([
  '写法',
  '示例',
  '关键',
  '做法',
  '要点',
  '说明',
  '原因',
  '例子',
  '例',
  '方法',
  '技巧',
  '判断',
  '原则',
])

export function stripMarkdown(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*```[^\n]*$/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*(\d+|[一二三四五六七八九十]+)[.、)．]\s*/gm, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 首句，太短就带上第二句；超长截断加省略号。 */
function firstSentence(text: string, limit = SUMMARY_LIMIT): string {
  const flat = text.replace(/\s*\n+\s*/g, ' ').trim()
  if (!flat) return ''

  const head = /^.*?[。！？!?；;]/.exec(flat)
  let sentence = head ? head[0] : flat

  if (sentence.length < 6) {
    const rest = flat.slice(sentence.length)
    const next = /^.*?[。！？!?；;]/.exec(rest)
    if (next) sentence += next[0]
  }

  return sentence.length > limit ? `${sentence.slice(0, limit).trim()}…` : sentence.trim()
}

/** 方法论里高频出现的字段标签：「写法：」「示例：」「关键：」 */
const METHOD_LABEL_PATTERN = /(?:写法|示例|关键|做法|要点|说明|原因|例子|原则|技巧|判断)[：:]/g
const METHOD_LABEL_HEAD = /^(?:写法|示例|关键|做法|要点|说明|原因|例子|原则|技巧|判断)[：:]/

/**
 * 只去掉会干扰行首判断的 Markdown 包裹，**保留列表编号**。
 *
 * `stripMarkdown` 会把「1. 先写动作」洗成「先写动作」，于是「三条编号步骤」
 * 在方法论判断里全部消失。判断用这份文本，落字段仍用 `stripMarkdown`。
 */
function methodText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*```[^\n]*$/gm, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
}

/**
 * 像不像方法论。
 *
 * 划词时最常见的是**单条方法论**（一个【】里套三个标签），只数括号会漏，
 * 所以标签计数才是主信号；再补上「第一，…第二，…」「方法一/方法二」这类没有
 * 括号也没有标签的中文序数写法——它们同样是步骤，不是设定。
 */
export function looksLikeMethod(text: string): boolean {
  const brackets = (text.match(/【/g) ?? []).length
  const numbered = (text.match(/^\s*(?:\d+|[一二三四五六七八九十]+)\s*[.、)．]/gm) ?? []).length
  const labels = (text.match(METHOD_LABEL_PATTERN) ?? []).length
  const head = METHOD_LABEL_HEAD.test(text.trim())
  const ordinals = (text.match(/第[一二三四五六七八九十][，、,.．]/g) ?? []).length
  const named = (text.match(/方法[一二三四五六七八九十]/g) ?? []).length
  return (
    brackets >= 2 ||
    numbered >= 3 ||
    labels >= 2 ||
    head ||
    (brackets >= 1 && labels >= 1) ||
    ordinals >= 2 ||
    named >= 2
  )
}

/**
 * 与 draftFromFragment / draftFromReply 同一套方法论判断：
 * AI 抽取层据此决定 summary 是否留空——它会跟着每一次生成跑，方法论不能进去。
 */
export function isMethodCapture(raw: string): boolean {
  return looksLikeMethod(methodText(raw))
}

function nameFromLabel(flat: string): string | null {
  // 「【一、口癖取短】写法：…」不是「标签：内容」，别把整段标题当名字
  if (flat.startsWith('【')) return null
  const match = /^([^：:\n【】]{2,12})[：:]\s*/.exec(flat)
  if (!match) return null
  const label = match[1].trim()
  if (METHOD_LABELS.has(label)) return null
  if (/[，。！？；、]/.test(label)) return null
  return label
}

function nameFromBracket(flat: string): string | null {
  const match = /^【([^】\n]{2,16})】/.exec(flat)
  if (!match) return null
  const raw = match[1].trim()
  // 【一、口癖简化判断】是编号小标题，不是名字
  if (/^(?:\d+|[一二三四五六七八九十]+)\s*[、.．]/.test(raw)) return null
  if (METHOD_LABELS.has(raw)) return null
  return raw.slice(0, 20)
}

function nameFromQuote(flat: string): string | null {
  const match = /[「“"]([^」”"\n]{2,8})[」”"]/.exec(flat)
  if (!match) return null
  const value = match[1].trim()
  // 「不是他，行吧。」是台词，不是人名：带标点的一律不认
  if (/[，。！？；、：:,.!?]/.test(value)) return null
  return value
}

/** 从用户自己的话里找核心词：「一名侦探」「这个修表匠」。 */
function nameFromUser(text: string): string | null {
  if (!text) return null
  const flat = text.replace(/\s+/g, '')
  const pattern = /(?:一名|一个|一位|这个|这位)([\u4e00-\u9fa5]{2,6})/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(flat)) !== null) {
    if (!NAME_STOPLIST.has(match[1])) return match[1]
  }
  return null
}

function baseDraft(): CardDraft {
  return { name: '', role: '设定', summary: '', status: '', body: '', chapters: [] }
}

/** 划选的一段 → 卡片字段。 */
export function draftFromFragment(fragment: string, lastUserText = ''): CardDraft {
  const cleaned = stripMarkdown(fragment)
  const flat = cleaned.replace(/\s*\n+\s*/g, ' ').trim()
  if (!flat) return baseDraft()

  const method = looksLikeMethod(methodText(fragment))
  const summary = method ? '' : flat.length <= SUMMARY_LIMIT ? flat : firstSentence(flat)
  // 正传是「全文留档」，保留原始 Markdown 的编号与段落；洗过的 cleaned 只用来判断和取首句。
  const body = cleaned.length > SUMMARY_LIMIT || method ? fragment.trim() : ''

  // 方法论的小标题（【口癖】、【一、…】）和里面的台词都不是名字，只从用户原话里找主体
  const label = method ? null : nameFromLabel(flat)
  const bracket = label || method ? null : nameFromBracket(flat)
  const quote = label || bracket || method ? null : nameFromQuote(flat)
  const user = label || bracket || quote ? null : nameFromUser(lastUserText)

  const name = label ?? bracket ?? quote ?? user ?? ''
  const role = label || bracket ? '设定' : quote || user ? '配角' : '设定'

  return { ...baseDraft(), name, role, summary, body }
}

/** 整条回答 → 卡片字段。方法论只进 body 留档，summary 留空。 */
export function draftFromReply(reply: string, lastUserText = ''): CardDraft {
  const cleaned = stripMarkdown(reply)
  const flat = cleaned.replace(/\s*\n+\s*/g, ' ').trim()
  if (!flat) return baseDraft()

  const method = looksLikeMethod(methodText(reply))
  const summary = method ? '' : firstSentence(flat, 200)
  const name = method ? '' : nameFromBracket(flat) ?? nameFromQuote(flat) ?? nameFromUser(lastUserText) ?? ''

  return {
    ...baseDraft(),
    name,
    role: name ? '配角' : '设定',
    summary,
    // 整条回答同样原样留档，方便以后回看结构与编号。
    body: reply.trim(),
  }
}

/** 表单顶部的一句话：为什么这么预填，以及哪一行才真的有用。 */
export function captureNotice(
  source: 'fragment' | 'reply',
  draft: CardDraft,
  raw: string,
): string | null {
  // 必须和 draftFromFragment / draftFromReply 用同一套判断文本，
  // 否则原始 Markdown 的编号列表会让「提示说是方法论」和「summary 却被填上」互相打架。
  const method = looksLikeMethod(methodText(raw))

  if (method) {
    return source === 'reply'
      ? '这条回答是方法论，不像设定。已把全文放进「正传」留档；「一句话设定」故意留空——它会跟着每一次生成跑，别让方法论进去。'
      : '这段读起来像方法论。全文已放进「正传」，「一句话设定」故意留空：它会被带进每一次生成，请只写一句真正能约束写作的话。'
  }

  if (source === 'reply') {
    return '整条回答已放进「正传」留档；真正影响生成的是「一句话设定」，这里只取了首句，可以再删。'
  }

  if (draft.body) {
    return '这段较长：全文已放进「正传」，「一句话设定」只取了首句。'
  }

  if (raw.length > LONG_FRAGMENT) {
    return '这段不短，确认一下「一句话设定」是不是你真正想让它记住的那句。'
  }

  return null
}
