import type { StyleContext } from './style'
import { getStyleContext } from './style'

/**
 * 正文生成只有一条路：把用户选中的文字改好，或按用户要求把它扩成一段完整剧情。
 *
 * 历史上这里曾有四种「工作模式」（文学重构 / 润色 / 提纲续写 / 学术改写）。
 * 它们要求用户在任何一次生成前先做一个抽象选择，而这个选择与「这几个人物之间
 * 发生了什么」没有关系。2026-12 的重构把它们全部去掉：
 * 生成策略改由「选中了什么 + 写了什么指令」决定，人物与关系交给故事板。
 */

/** 所有生成共用的底座：只约束输出形态与事实边界，不预设文风。 */
const BASE = [
  '你是一个中文小说写作引擎，不是同义词替换器。',
  '你的输出会被整段替换用户选中的文字，或作为新剧情追加到正文；因此只输出正文：不要解释、不要列出步骤、不要客套、不要用 Markdown 代码块包裹整段内容。',
  '不要添加原文与人物设定之外的人物、事件、地点、数据或因果关系；不要删除原文的关键事实。',
  '句与句之间保持逻辑连贯，该加连接词（如果、于是、不过、比方说、不得不说）就加，不能省的过渡别省；省略与详细交替，长短句交替，不要整段一个节奏。',
].join('\n')

/**
 * 改写方法：保留原先「四维重构」里真正有用的部分，但不再作为一种可选模式。
 * 注意其中不列举具体生理反应，避免模型把所有情绪都写成同一套陈词滥调。
 */
const REWRITE_METHOD = [
  '【改写方法｜当用户要求改写、润色或重写时使用】',
  '1. 先剥离事实：把选区拆成事件单元，提取「谁—做了什么—在哪里—结果/因果—心理结果」，得到一份不含原文措辞的事实骨架。',
  '2. 再按目标视角重写：从目标文风中提取叙述人称、叙事距离、观察位置与价值判断，用这个视角重新观察事实骨架，而不是给原句换形容词。',
  '3. 情绪降维，不是情绪删除：把直白的情绪断言换成可被观察的具体反应（生理、动作、视线或环境），由人物性格与当下场景决定形态，不得套用固定句式。核心情绪事件不得删除。',
  '4. 冲突裁决：当原文措辞与目标文风冲突时，无条件服从目标文风；允许改变词性、拆句并句，但不得丢失原意中的事件与人物心理结果。',
  '内部执行顺序（不要输出）：剥离事实（含心理结果）→ 提取目标视角 → 按目标节奏重排事件 → 检查是否残留原文措辞与情绪词。',
].join('\n')

/**
 * 扩写方法：故事板探讨之后「把想法写成一段剧情」走这里。
 * 它和改写最大的区别是允许新增细节与过渡，但绝不允许擅自新增设定。
 */
const EXPAND_METHOD = [
  '【扩写方法｜当用户要求扩写、续写或把讨论写成剧情时使用】',
  '1. 以选区或给定上下文为起点，补足动作、对话、场景细节与因果衔接，写到一两个完整的场景单元。',
  '2. 人物必须沿用【人物设定】：姓名、身份、称谓、关系与已发生的事实都不能变；不得新增设定之外的主要人物。',
  '3. 只允许补充过渡与氛围，不堆砌形容词，不写与主线无关的支线。',
  '4. 不写总结句：结尾停在具体动作、对话或画面上，不要用议论或抒情收束。',
  '5. 若提供了讨论记录，只提取其中确定下来的走向，不要照抄讨论里的分析口吻。',
].join('\n')

/** 风格边界：注入文风时通用。 */
const STYLE_LOCK = [
  '【风格边界】',
  '下文是风格参考，不是待改写素材。只允许模仿其语言特征：叙事视角、句式节奏、叙事距离、对话方式、修辞习惯、情绪处理。',
  '严禁复用其中的人名、专有名词、地名、情节与完整原句；严禁把示例段落直接写入输出。',
  '当原文措辞与风格文本冲突时，以风格文本为准。',
].join('\n')

const STYLE_MISSING =
  '【目标文风】当前未加载风格文件。请使用克制、具体、少形容词的中性叙述。'

/**
 * 【人物设定｜硬事实】的拼装。这一块放在**用户消息**里，不放系统提示：
 *
 * - 系统提示只留静态内容，缓存分子永远满格；
 * - 设定必须贴着要改的字。实测放在系统末尾时，模型会「忠于原文」，
 *   稿子写「伸出左手」、卡里写左手断指，它照抄左手；挪到用户消息后才会改成右手。
 *
 * 最后那句话是关键：不加它，模型会把卡片当「素材」硬塞，
 * 改写结果里会突然多出一个没出场的人——等于从另一个入口重新引入设定污染。
 */
export interface CardPromptInput {
  name: string
  role?: string
  summary: string
}

export const MAX_PROMPT_CARDS = 3
const MAX_CARD_SUMMARY_IN_PROMPT = 300

/**
 * 前端传来的卡片：只收名称与一句话设定。
 *
 * 返回 null 表示结构不合法，由路由回 400——不做静默丢弃。
 * 「勾了但没生效」是最难查的一类 bug，宁可让请求当场失败。
 */
export function parseCardPromptInput(raw: unknown): CardPromptInput[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) return null
  if (raw.length > MAX_PROMPT_CARDS) return null

  const cards: CardPromptInput[] = []
  for (const item of raw) {
    const card = (item ?? {}) as Record<string, unknown>
    const name = typeof card.name === 'string' ? card.name.trim() : ''
    const summary = typeof card.summary === 'string' ? card.summary.trim() : ''
    const role = typeof card.role === 'string' ? card.role.trim() : ''
    if (!name || !summary) return null
    cards.push({ name, role, summary })
  }
  return cards
}

function buildCardBlock(cards: CardPromptInput[] | undefined): string {
  if (!cards || cards.length === 0) return ''

  const lines = cards.slice(0, MAX_PROMPT_CARDS).map((card) => {
    const label = card.role?.trim() ? `（${card.role.trim()}）` : ''
    return `- ${card.name}${label}：${card.summary.slice(0, MAX_CARD_SUMMARY_IN_PROMPT)}`
  })

  return [
    '【人物设定｜硬事实，优先级高于任何风格与句式要求】',
    ...lines,
    '',
    '以上设定不得改动：姓名、身份、关系与已发生的事实都不能变。',
    // 没有这一条，模型会为了「忠于原文」保留稿子里写错的肢体、称谓与身份。
    '原文与设定矛盾时必须改掉矛盾的细节，以设定为准：设定说这只手不能用，就不能出现这只手在干活的句子。',
    '本次改写若未涉及该人物或设定，不要主动让它出场，也不要借它补写原文没有的情节。',
  ].join('\n')
}

/**
 * 拼装系统提示：基础约束 → 改写 / 扩写两种方法 → 风格边界与风格文本。
 *
 * 这里只有静态内容，一个字都不许随请求变化。DeepSeek 的缓存是前缀匹配，
 * 动态内容一旦插进来，它后面的方法与整段风格文本每次都会失效——这不是风格问题，是钱。
 */
export function buildSystemPrompt(style: StyleContext | null): string {
  return [
    BASE,
    REWRITE_METHOD,
    EXPAND_METHOD,
    STYLE_LOCK,
    style ? style.text : STYLE_MISSING,
  ].join('\n\n')
}

export interface PromptParams {
  selection: string
  before?: string
  after?: string
  instruction?: string
  file?: string
  cards?: CardPromptInput[]
}

function buildMessages(params: PromptParams) {
  // 这里的上下文截断只是接口长度保护，不是「长上下文记忆」功能。
  const before = (params.before ?? '').slice(-2000)
  const after = (params.after ?? '').slice(0, 1000)
  const extra = params.instruction?.trim()

  const user = [
    params.file ? `当前文件：${params.file}` : '',
    // 设定贴着正文放：实测放在系统提示末尾时，模型会「忠于原文」保留稿子里的
    // 错误设定。挪到用户消息里，离要改的字最近，冲突裁决才真的生效。
    buildCardBlock(params.cards),
    before ? `【上文】\n${before}` : '',
    `【待处理选区】\n${params.selection}`,
    after ? `【下文】\n${after}` : '',
    `【执行方式】${
      extra
        ? `优先满足用户的额外要求；如果它是在要求扩写或续写，按【扩写方法】处理，否则按【改写方法】处理。`
        : '按【改写方法】处理。'
    }`,
    extra ? `【额外要求】\n${extra}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  return [
    {
      role: 'system' as const,
      content: buildSystemPrompt(getStyleContext()),
    },
    { role: 'user' as const, content: user },
  ]
}

export function buildPromptMessages(params: PromptParams) {
  return buildMessages(params)
}

/* ------------------------------------------------------------------ *
 * 故事板：把人物与关系的讨论扩成一段剧情。
 * 这条链路只产出草稿，由前端放进可编辑的文本框；AI 不碰任何文件。
 * ------------------------------------------------------------------ */

export interface ExpandParams {
  instruction: string
  /** 讨论记录或前文；可以为空 */
  context?: string
  cards?: CardPromptInput[]
}

const MAX_EXPAND_CONTEXT = 6000
const MAX_EXPAND_INSTRUCTION = 2000

export function buildExpandMessages(params: ExpandParams) {
  const instruction = params.instruction.trim().slice(0, MAX_EXPAND_INSTRUCTION)
  const context = (params.context ?? '').trim().slice(-MAX_EXPAND_CONTEXT)

  const user = [
    buildCardBlock(params.cards),
    context ? `【已有讨论 / 前文｜只作参考，不要照抄分析口吻】\n${context}` : '',
    `【这次要写的剧情】\n${instruction}`,
    '【输出要求】只写剧情正文，300–800 字；停在具体动作、对话或画面上，不要标题、不要总结、不要解释。',
  ]
    .filter(Boolean)
    .join('\n\n')

  return [
    {
      role: 'system' as const,
      content: [BASE, EXPAND_METHOD, STYLE_LOCK, getStyleContext()?.text ?? STYLE_MISSING].join(
        '\n\n',
      ),
    },
    { role: 'user' as const, content: user },
  ]
}
