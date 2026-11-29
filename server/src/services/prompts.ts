import type { StyleContext } from './style'
import { getStyleContext } from './style'

/**
 * 工作模式：把原先写死在代码里的“四维重构法则”降级为其中一种策略。
 * 每种模式自己决定是否注入四维法则、是否注入个人文风，互不牵连。
 */
export const WORK_MODES = ['literary', 'polish', 'outline', 'academic'] as const
export type WorkMode = (typeof WORK_MODES)[number]

export const DEFAULT_WORK_MODE: WorkMode = 'literary'

export function isWorkMode(value: unknown): value is WorkMode {
  return typeof value === 'string' && (WORK_MODES as readonly string[]).includes(value)
}

/**
 * 模式语义与文案的归属约定：后端只负责“怎么生成”，
 * 前端的模式名称与说明属于界面文案，两侧通过 id 约定对齐。
 */
interface ModeSpec {
  /** 是否注入四维重构法则。只有文学重构需要。 */
  useFourDimensions: boolean
  /** 是否注入 style/ 下的个人文风。字面润色与学术改写不注入，避免覆盖作者原声。 */
  useStyle: boolean
  /** 任务定义，接在通用约束之后。 */
  task: string
  /** 该模式的硬边界，写在系统提示的中段。 */
  method: string
  /** user 消息里的执行说明，针对单次请求再强调一遍。 */
  instruction: string
}

/** 所有模式共用的底座：只约束输出形态与事实边界，不预设文风。 */
const BASE = [
  '你是一个中文写作改写引擎，不是同义词替换器。',
  '你的输出会被整段替换用户选中的文字，因此只输出改写后的正文：不要解释、不要列出步骤、不要客套、不要用 Markdown 代码块包裹整段内容。',
  '不要添加原文没有的人物、事件、地点、数据或因果关系；不要删除原文的关键事实。',
].join('\n')

/**
 * 四维重构法则：文学重构专属，不再作为全局硬编码。
 * 注意其中不列举具体生理反应，避免模型把所有情绪都写成同一套陈词滥调。
 */
const FOUR_DIMENSIONS = [
  '【四维重构法则｜本模式最高优先级】',
  '以下四条覆盖后文所有风格说明、示例与原文措辞。违反任意一条，视为本次改写失败。',
  '',
  '1. 原文剥离',
  '禁止逐句“改写”。先把选区拆成事件单元，提取“谁—做了什么—在哪里—结果/因果—心理结果”，得到一份不含原文措辞的事实骨架。',
  '',
  '2. 视角代入',
  '从目标文风中提取作家视角：叙述人称、叙事距离、观察位置、价值判断。用这个视角重新观察事实骨架，再决定写什么、略去什么；不是给原句换形容词。',
  '',
  '3. 情绪降维，不是情绪删除',
  '遇到感叹词、辱骂、直白情绪或强烈对话，禁止用近义词替换情绪词，也绝对禁止把核心情绪事件整段删掉。降维 = 换载体，不是消失：把情绪断言转化为可被观察的具体反应，载体可以是生理、动作、视线或环境，具体形态由人物性格与当下场景决定，不得套用固定句式或通用反应模板。原文的情绪越强烈，转化后的描写越要能让读者自行得出那个结论。',
  '',
  '4. 冲突裁决',
  '当原文词汇、句式、语气与目标文风严重冲突时，无条件服从目标文风。允许改变词性、拆句并句、删除冲突的原词，但绝对不允许丢失原意中的事件与人物心理结果。以“诶呀妈呀。真漂亮。”为例：可以删掉“诶呀妈呀”这个口语词，但必须保留“她被对方的美貌惊艳”这一心理事实，并让读者从她的反应中得出“真漂亮”的结论；不能只写“她抬起头”就结束。',
  '',
  '内部执行顺序（不要输出）：剥离事实（含心理结果）→ 提取目标视角 → 按目标节奏重排事件 → 检查是否残留原文措辞/情绪词/句式，并确认核心情绪事件没有丢失。',
].join('\n')

/** 风格边界：对注入文风的模式通用，不再绑定四维法则。 */
const STYLE_LOCK = [
  '【风格边界】',
  '下文是风格参考，不是待改写素材。只允许模仿其语言特征：叙事视角、句式节奏、叙事距离、对话方式、修辞习惯、情绪处理。',
  '严禁复用其中的人名、专有名词、地名、情节与完整原句；严禁把示例段落直接写入输出。',
  '当原文措辞与风格文本冲突时，以风格文本为准；风格文本未覆盖的部分，按本模式的规则处理。',
].join('\n')

const STYLE_MISSING =
  '【目标文风】当前未加载风格文件。请使用克制、具体、少形容词的中性叙述，并严格遵守本模式的规则。'

const MODE_SPECS: Record<WorkMode, ModeSpec> = {
  literary: {
    useFourDimensions: true,
    useStyle: true,
    task: [
      '任务：把用户选中的文本，改写成目标文风下的新文本；保留事实与事件逻辑，不保留原句的表达结构。',
      '这里的“事实”不只包括动作、地点与因果，也包括人物在该段落中的情感认知与心理结果（例如她确认了对方的美貌、他意识到危险、她感到恐惧）。这些心理事实必须被保留或转化，不得删除。',
    ].join('\n'),
    method: '',
    instruction:
      '按四维重构法则：先剥离事实（含人物心理结果），再以目标文风视角重写；禁止同义词替换式改写；情绪降维不等于删除，核心惊叹、恐惧、震动必须转成可观察的具体反应。',
  },

  polish: {
    useFourDimensions: false,
    useStyle: false,
    task: '任务：对用户选中的文本做字面润色。保持原意、原结构、原叙述视角与作者语气，只修复语病、冗余、搭配不当、标点误用与明显的重复。',
    method: [
      '【润色边界｜本模式最高优先级】',
      '1. 不做文风改造：不改变叙述人称、叙事距离与语体，不把口语改成书面语，也不把书面语改成口语。',
      '2. 不做情绪改写：原文的情绪强度与表达方式保持不变，不新增比喻、不新增心理描写、不做“情绪降维”。',
      '3. 最小改动：改一个词能解决的，不要重写整句；原句内能解决的，不要拆句并句。',
      '4. 事实不动：数字、时间、人名、地名、专有名词与引文一律保持原样。',
      '5. 不确定就不改：含义不明、或疑似作者有意为之的用法，保持原样。',
    ].join('\n'),
    instruction: '只做字面润色：保持原意、原结构、原语气，修复语病与冗余，不改变叙述方式与情绪强度。',
  },

  outline: {
    useFourDimensions: false,
    useStyle: true,
    task: '任务：把用户选中的提纲、要点或半成品段落，扩写为连贯的正文。如果选区本身已经是叙事片段，则顺着它的语气、人称与节奏接着写下去，补足到一个完整的段落或场景。',
    method: [
      '【续写边界｜本模式最高优先级】',
      '1. 结构来自提纲：提纲中的每一条都要落到正文里，不遗漏、不合并、不擅自增加提纲之外的新事件。',
      '2. 人物与设定沿用上文：姓名、身份、称谓、时空、已发生的事件必须与【上文】一致，不得改名，不得新增主要人物。',
      '3. 只补必要的连接：允许补充过渡动作、场景细节与因果衔接，但不堆砌形容词，不写与主线无关的支线。',
      '4. 不写总结句：结尾停在具体动作、对话或画面上，不要用议论或抒情收束。',
      '5. 输出只有正文：不要保留提纲符号（如 -、*、1.），也不要把提纲本身抄进输出。',
    ].join('\n'),
    instruction:
      '按提纲展开：覆盖每一条要点，沿用上文的人物与设定，补足过渡与场景细节，不新增提纲之外的事件，不写总结句。',
  },

  academic: {
    useFourDimensions: false,
    useStyle: false,
    task: '任务：把用户选中的文本改写为规范的学术书面语。保持原有论点、论据、数据与引用不变，只调整表述方式。',
    method: [
      '【学术改写边界｜本模式最高优先级】',
      '1. 客观化：删除主观情绪、感叹、口语与修辞性夸张，改用可核查的陈述。',
      '2. 限定得当：对未经证实的判断使用“可能”“在一定程度上”“就目前证据而言”等限定语，但不得滥用导致语义空转。',
      '3. 术语一致：同一概念在全文中使用同一术语；优先沿用原文已有术语，不擅自替换为同义新词。',
      '4. 数据与引用不动：数字、单位、年份、文献标识、引文原样保留；数字的书写形式也保持一致（原文写“百分之三十”就不要改成“30%”），不新增任何参考文献或数据。',
      '5. 不扩写：不做内容层面的补充论证，只做表述层面的规范化；原文没有的结论不得写入。',
    ].join('\n'),
    instruction:
      '改写为学术书面语：客观陈述、术语一致、限定得当；数字、引用与结论原样保留，不新增论据。',
  },
}

/**
 * 【人物设定｜硬事实】的拼装。这一块放在**用户消息**里，不放系统提示：
 *
 * - 系统提示只留静态内容，缓存分子永远满格；
 * - 设定必须贴着要改的字。实测放在系统末尾时，模型会"忠于原文"，
 *   稿子写"伸出左手"、卡里写左手断指，它照抄左手；挪到用户消息后才会改成右手。
 *
 * 最后那句话是关键：不加它，模型会把卡片当"素材"硬塞，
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
 * "勾了但没生效"是最难查的一类 bug，宁可让请求当场失败。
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
    // 没有这一条，模型会为了"忠于原文"保留稿子里写错的肢体、称谓与身份。
    // 实测：卡里写左手断指，原文写"用左手拧后盖"，三条里只有两条会改。
    '原文与设定矛盾时必须改掉矛盾的细节，以设定为准：设定说这只手不能用，就不能出现这只手在干活的句子。',
    '本次改写若未涉及该人物或设定，不要主动让它出场，也不要借它补写原文没有的情节。',
  ].join('\n')
}

/**
 * 拼装系统提示：基础约束 → 任务定义 → （四维法则）→ 模式边界 → （风格边界与风格文本）。
 *
 * 这里只有静态内容，一个字都不许随请求变化。DeepSeek 的缓存是前缀匹配，
 * 动态内容一旦插进来，它后面的四维法则与整段风格文本每次都会失效——这不是风格问题，是钱。
 * 人物设定曾经排在这里的末尾，后来被移到用户消息里，原因见 buildCardBlock。
 */
export function buildSystemPrompt(mode: WorkMode, style: StyleContext | null): string {
  const spec = MODE_SPECS[mode]
  const blocks = [BASE, spec.task]

  if (spec.useFourDimensions) blocks.push(FOUR_DIMENSIONS)
  if (spec.method) blocks.push(spec.method)

  if (spec.useStyle) {
    blocks.push(STYLE_LOCK)
    blocks.push(style ? style.text : STYLE_MISSING)
  }

  return blocks.join('\n\n')
}

export interface PromptParams {
  mode: WorkMode
  selection: string
  before?: string
  after?: string
  instruction?: string
  file?: string
  cards?: CardPromptInput[]
}

function buildMessages(params: PromptParams) {
  // 这里的上下文截断只是接口长度保护，不是“长上下文记忆”功能。
  const before = (params.before ?? '').slice(-2000)
  const after = (params.after ?? '').slice(0, 1000)
  const extra = params.instruction?.trim()
  const spec = MODE_SPECS[params.mode]

  const user = [
    params.file ? `当前文件：${params.file}` : '',
    // 设定贴着正文放：实测放在系统提示末尾时，模型会"忠于原文"保留稿子里的
    // 错误设定（稿子写"伸出左手"，卡里写左手断指，它照抄左手）。
    // 挪到用户消息里，离要改的字最近，冲突裁决才真的生效；系统提示顺带变成纯静态。
    buildCardBlock(params.cards),
    before ? `【上文】\n${before}` : '',
    `【待处理选区】\n${params.selection}`,
    after ? `【下文】\n${after}` : '',
    `【执行方式】${spec.instruction}`,
    extra ? `【额外要求】\n${extra}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  return [
    {
      role: 'system' as const,
      content: buildSystemPrompt(params.mode, spec.useStyle ? getStyleContext() : null),
    },
    { role: 'user' as const, content: user },
  ]
}

export function buildPromptMessages(params: PromptParams) {
  return buildMessages(params)
}

/** 供健康检查与调试使用：当前模式下是否会带文风与四维法则。 */
export function describeWorkMode(mode: WorkMode) {
  const spec = MODE_SPECS[mode]
  return {
    mode,
    useStyle: spec.useStyle,
    useFourDimensions: spec.useFourDimensions,
  }
}
