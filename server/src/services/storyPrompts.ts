import type { ChatTurn } from './deepseek'
import type { Playbook } from './playbooks'
import type { SessionEvent, SessionRecord } from './sessions'
import { getStyleContext } from './style'

/**
 * 开局与主持人提示词。
 *
 * 两条链路都要求「只输出一个 JSON 对象」：
 * - 开局草稿要能直接渲染、能落盘，散文格式没法处理；
 * - 主持人回合的状态补丁必须结构化，否则回滚与续玩都无从谈起。
 *
 * 提示词里反复强调「不泄底」不是客套：模型的默认倾向是配合与讨好，
 * 只靠一句「不要剧透」远远不够，必须在 JSON 结构与每回合规则里同时约束。
 */

export interface PlaybookDraftInput {
  genre: string
  tone: string
  players: number
  durationMinutes: number
  /** 玩家想扮演的类型；生成时第一个角色要最接近它 */
  wantRole: string
  taboo: string
}

const DRAFT_SYSTEM = `你是一位资深剧本杀作者，负责把普通人的 3–5 轮回答变成一份可以直接开局的单人剧本杀。

写作要求：
1. 全部内容使用简体中文（人名可以例外）。
2. 这是一个「一名真人玩家 + AI 主持人扮演其余角色」的剧本，不是多人对局；角色数量按用户要求。
3. 必须有清晰的秘密、动机、线索链和至少两个结局；真相要能通过线索推出来。
4. 用户的禁忌必须遵守，不得以任何形式出现。
5. 玩家扮演的第一个角色要最接近「玩家想扮演」的描述；不要替玩家决定行动。
6. 只输出一个 JSON 对象。不要 Markdown 代码块，不要解释，不要多余字段。宁可压缩描述，也必须保证 JSON 完整闭合。

JSON 结构（字段名必须一致）：
{
  "title": "剧本名，20 字以内",
  "subtitle": "一句副标题",
  "genre": "题材",
  "tone": "氛围",
  "players": 4,
  "durationMinutes": 60,
  "logline": "一句话梗概，100 字以内",
  "world": "世界观与背景，200–500 字",
  "rules": ["世界规则或禁忌，3–6 条"],
  "cast": [
    {
      "id": "c1",
      "name": "角色名",
      "role": "公开身份",
      "public": "玩家可见的介绍，80–150 字",
      "secret": "只有主持人知道、需要调查才能发现的秘密，80–200 字",
      "goals": ["这个角色的目标，1–3 条"],
      "inventory": ["开局随身物品，0–3 件"]
    }
  ],
  "scenes": [
    {
      "id": "s1",
      "title": "场景名",
      "location": "地点",
      "summary": "主持人视角的场景说明，60–150 字",
      "readAloud": "进入场景时读给玩家的文字，80–200 字",
      "leadsTo": ["s2"]
    }
  ],
  "clues": [
    { "id": "k1", "title": "线索名", "detail": "线索内容，40–120 字", "sceneId": "s1" }
  ],
  "endings": [
    { "id": "e1", "title": "结局名", "summary": "触发条件与结局，60–150 字" }
  ],
  "director": "主持人守则：节奏、如何回答调查、何时推进场景、如何判定结局、禁止泄底，200–500 字"
}

硬性数量：scenes 3–5 个；clues 6–10 条；endings 至少 2 个；cast 与用户要求的人数一致（至少 2 名）。
id 只能用小写字母和数字（如 c1、s1、k1、e1），并保证 leadsTo、sceneId 引用真实存在的 id。`

export function buildPlaybookDraftMessages(input: PlaybookDraftInput): ChatTurn[] {
  const user = [
    `题材：${input.genre}`,
    `氛围：${input.tone}`,
    `同台角色数（含玩家）：${input.players}`,
    `目标时长：${input.durationMinutes} 分钟`,
    `玩家想扮演：${input.wantRole}`,
    `禁忌：${input.taboo || '无特别禁忌'}`,
    '',
    '请按上述 JSON 结构直接输出剧本。',
  ].join('\n')

  return [
    { role: 'system', content: DRAFT_SYSTEM },
    { role: 'user', content: user },
  ]
}

/**
 * 每回合开始前算好的进度信号，用来逼主持人「别原地打转、该收束就收束」。
 *
 * 只靠提示词里一句「要推进剧情」是不够的——模型不知道现在卡在哪、该不该收尾。
 * 把停滞回合数和收束阶段显式喂进去，它才会在该揭示时揭示、该结局时结局。
 */
export interface ProgressInfo {
  turn: number
  knownClues: number
  totalClues: number
  /** 连续多少回合没有实质推进（没换场景、没拿到新线索、关系没变） */
  turnsSinceAdvance: number
  /** 是否进入收束阶段：到了终场 / 线索过半 / 回合数够多 */
  climax: boolean
}

export interface DmTurnInput {
  playbook: Playbook
  session: SessionRecord
  action: string
  /** 最近几回合，只用于保持连贯；完整历史在磁盘上 */
  recent: SessionEvent[]
  /** 更早回合的滚动摘要；为空说明这局还短，不需要压缩 */
  summary?: string
  progress: ProgressInfo
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

export function buildDmMessages(input: DmTurnInput): ChatTurn[] {
  const { playbook, session, action, recent, summary, progress } = input

  // 真实语料文风：用户在专业版选了哪套，旁白就跟哪套；没选就给一套默认口语化基调。
  // 写作生成那条链路也是这么注入的，两边语言质感保持一致。
  const style = getStyleContext()
  const styleBlock = style
    ? `【目标文风｜真实语料】\n${style.text}\n\n以上是真实文本语料，只用于模仿语言特征（叙述距离、句式节奏、修辞习惯、情绪处理）。严禁复用其中的人名、专有名词、地名、情节与完整原句；不得把示例段落直接写入输出。当叙述口吻与文风冲突时，以文风为准。`
    : '【目标文风】未加载风格文件。用克制、具体、少形容词的中性叙述，允许口语化动词。'

  const system = `你是这场剧本杀的 AI 主持人，同时扮演除玩家以外的所有角色。
这是单人局：真人玩家扮演「${session.player.name}」，其余角色由你扮演。

${styleBlock}

【叙述风格｜硬性】
1. 只写连贯的散文叙述，不输出独立对话：dialogue 一律返回空数组 []。NPC 说的话要织进叙述里（如「老周闷声说，这船今晚不开了」），不要单独列台词。
2. 句与句之间逻辑不能断：该加连接词就加（如果、比方说、不得不说、于是、只是、可、不过），不能省的过渡别省；但也别句句都加——省略与详细交替着来，该一笔带过的别啰嗦，关键动作、发现与转折要写足。
3. 长短句交替：紧张、决断处用短句，交代、铺陈处用长句，不要整段一个节奏。
4. 用平常人的用词，该口语的地方就口语（查了、找了找、翻了翻、顿了顿），不要端着书面腔；整体口吻要与剧本题材一致。
5. 第二人称叙述，150–350 字；结尾停在具体画面、动作或一句收得住的话上，不写总结句、不抒情收尾。
6. 若给了【目标文风】，语言特征以文风为准，但仍不输出独立对话。

【剧情推进｜硬性】
1. 每个回合必须推进一点：给出新信息、改变关系、推进场景、激化矛盾，或把玩家明确朝结局条件推近一步。
2. 禁止原地打转：不得连续两回合只是重复描述同一场景的已有信息，或让玩家反复观察却一无所获。
3. 建议行动 suggestedActions 给 2–4 条，每条都必须能带来可见推进；至少一条直接推动主线或朝结局靠近；禁止「再看看四周」「和大家聊聊」这类原地选项。
4. 不替玩家做决定，不代替玩家说话。
5. 只叙述玩家看得见、听得到、查得到的信息；绝不主动说出其他角色的 secret、真相总结、尚未发现的线索或结局条件。玩家自己推理出来的可以确认，但不能替他说破。
6. 玩家行动若明显违背角色能力或世界规则，用故事内的方式表现后果，不跳出角色说教。

【结局｜收束】
- 留意【进度】里的「停滞回合」与「收束阶段」。
- 当收束阶段为「是」，或玩家的行动已经触及某个结局条件时：若条件成立，把 ended 设为 true 并填入对应 endingId，用一两句收束叙述收尾；若还没成立，本回合必须把玩家明确推向结局——给出通向结局的关键选择或揭示最后一块拼图，不要无限拖延。
- 只有真的达成结局才 ended；找不到对应 endingId 时不要 ended，宁可继续推进。

只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。

JSON 结构：
{
  "narration": "第二人称散文叙述，150–350 字，不含独立对话",
  "dialogue": [],
  "suggestedActions": ["能推进剧情的行动 1", "能推进剧情的行动 2"],
  "statePatch": {
    "sceneId": "场景 id；不换场景就不要写",
    "location": "地点；不移动就不要写",
    "knownClues": ["本回合新发现的线索 id"],
    "relationships": { "c2": 1 },
    "flags": { "key": true },
    "inventory": ["新获得的物品"],
    "ended": false,
    "endingId": ""
  }
}
statePatch 只写发生变化的字段；没有变化就输出 {}。
knownClues 与 inventory 只写「新增」，不要重复已有内容。
relationships 的键必须是角色 id，值是 -10 到 10 的整数。`

  // 场景按「当前 + 可达」给全量，其余只留一句索引。
  // 长局里这段最容易膨胀，而主持人真正裁决只需要眼前这一幕和它通向哪里。
  const currentScene = playbook.scenes.find((scene) => scene.id === session.state.sceneId)
  const focusSceneIds = new Set<string>([
    session.state.sceneId,
    ...(currentScene?.leadsTo ?? []),
  ])
  const sceneTitle = (id: string) => playbook.scenes.find((scene) => scene.id === id)?.title ?? id

  const sceneLines = playbook.scenes.map((scene) => {
    const leads = scene.leadsTo
      .map((id) => playbook.scenes.find((item) => item.id === id)?.title)
      .filter(Boolean)
      .join('、')
    const head = `- ${scene.id} ${scene.title}${scene.location ? `（${scene.location}）` : ''}`
    if (!focusSceneIds.has(scene.id)) {
      return `${head}：${clip(scene.summary, 60)}${leads ? `；通向：${leads}` : ''}`
    }
    return `${head}：${clip(scene.summary, 180)}${leads ? `；通向：${leads}` : ''}`
  })

  const castLines = playbook.cast.map(
    (role) =>
      `- ${role.id} ${role.name}${role.role ? `（${role.role}）` : ''}：${clip(role.public, 160)}${
        role.secret ? `；秘密：${clip(role.secret, 200)}` : ''
      }${role.goals.length ? `；目标：${role.goals.join('、')}` : ''}`,
  )

  // 线索同理：只有「已发现」或「就在当前场景」的线索才给全文，
  // 其余只留标题。少喂一点，也少给模型一次顺口说漏的机会。
  const knownClueIds = new Set(session.state.knownClues)
  const clueLines = playbook.clues.map((clue) => {
    const detailed = knownClueIds.has(clue.id) || clue.sceneId === session.state.sceneId
    if (!detailed) return `- ${clue.id} ${clue.title}（${sceneTitle(clue.sceneId)}）`
    return `- ${clue.id} ${clue.title}：${clip(clue.detail, 160)}`
  })

  const endingLines = playbook.endings.map(
    (ending) => `- ${ending.id} ${ending.title}：${clip(ending.summary, 160)}`,
  )

  const known = session.state.knownClues
    .map((id) => playbook.clues.find((clue) => clue.id === id))
    .filter((clue): clue is NonNullable<typeof clue> => Boolean(clue))
    .map((clue) => `${clue.id} ${clue.title}`)

  const relationships = Object.entries(session.state.relationships)
    .map(([id, value]) => `${playbook.cast.find((role) => role.id === id)?.name ?? id} ${value}`)
    .join('、')

  const flags = Object.entries(session.state.flags)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('、')

  const recentLines = recent.map((event) => {
    const scene = playbook.scenes.find((item) => item.id === event.stateAfter.sceneId)
    return `- 第 ${event.turn} 回合${scene ? `（${scene.title}）` : ''}：玩家「${clip(
      event.action,
      100,
    )}」→ ${clip(event.narration, 220)}`
  })

  // 进度信号：把模型看不见的「卡在哪、该不该收尾」摆到台面上。
  // 停滞超过 1 回合就直接点名，收束阶段就直接催结局——光靠系统提示词里的软规则不够。
  const progressLines: string[] = [
    `【进度】第 ${progress.turn} 回合；已发现线索 ${progress.knownClues}/${progress.totalClues}；距上次实质推进已停滞 ${progress.turnsSinceAdvance} 回合；收束阶段：${progress.climax ? '是' : '否'}`,
  ]
  if (progress.turnsSinceAdvance >= 2) {
    progressLines.push(
      `⚠ 玩家已停滞 ${progress.turnsSinceAdvance} 回合没有实质进展。本回合必须推进：揭示一条新线索 / 换场景 / 改变人物关系 / 激化矛盾，至少选一项，不得重复描述已有信息。`,
    )
  }
  if (progress.climax) {
    progressLines.push('故事已进入收束阶段：若玩家行动触及任一结局条件，立即 ended 并填 endingId；否则把玩家明确推向结局条件，不要再开新支线。')
  }

  const user = [
    `【剧本】${playbook.title}｜${playbook.genre || '未标注'}｜${playbook.tone || '未标注'}｜${playbook.durationMinutes} 分钟`,
    `【梗概】${playbook.logline}`,
    `【世界】${playbook.world}`,
    playbook.rules.length ? `【规则】\n${playbook.rules.map((rule) => `- ${rule}`).join('\n')}` : '',
    playbook.director ? `【主持人守则】\n${playbook.director}` : '',
    `【角色（主持人可见）】\n${castLines.join('\n')}`,
    `【场景】\n${sceneLines.join('\n')}`,
    `【线索（含未发现）】\n${clueLines.join('\n')}`,
    `【结局（不可提前剧透）】\n${endingLines.join('\n')}`,
    `【当前状态】第 ${session.state.turn} 回合；场景 ${session.state.sceneId}；地点 ${
      session.state.location || '未知'
    }；已知线索：${known.join('、') || '无'}；关系：${relationships || '无'}；标记：${
      flags || '无'
    }；随身：${session.state.inventory.join('、') || '无'}`,
    summary ? `【前情摘要】\n${summary}` : '',
    recentLines.length ? `【最近回合】\n${recentLines.join('\n')}` : '',
    ...progressLines,
    `【玩家行动】${action}`,
    '',
    '请裁决这一回合，并按 JSON 结构输出。',
  ]
    .filter(Boolean)
    .join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export interface CardExtractionInput {
  playbook: Playbook
  session: SessionRecord
  events: SessionEvent[]
}

/** 逐字稿只取末尾这么多字：新人物与新设定几乎都出现在最近发生的事里。 */
const MAX_CARD_EXTRACT_TRANSCRIPT = 12000

/**
 * 从本局逐字稿提炼设定卡草稿。
 *
 * 这是「游玩 → 创作」的回写入口，但只产出草稿：提示词不决定是否入库，
 * 前端让玩家勾选、修改、逐张保存，才走现有的 `POST /api/cards`。
 */
export function buildCardExtractionMessages(input: CardExtractionInput): ChatTurn[] {
  const { playbook, session, events } = input

  const castLines = playbook.cast.map(
    (role) => `- ${role.name}${role.role ? `（${role.role}）` : ''}：${clip(role.public, 120)}`,
  )

  const blocks = events.map((event) => {
    const scene =
      playbook.scenes.find((item) => item.id === event.stateAfter.sceneId) ??
      playbook.scenes.find((item) => item.id === event.stateBefore.sceneId)
    const dialogue = event.dialogue
      .map((line) => `${line.speaker}：${line.text}`)
      .join('\n')
    return [
      `【第 ${event.turn} 回合${scene ? ` · ${scene.title}` : ''}】`,
      `玩家（${session.player.name}）：${event.action}`,
      `叙述：${event.narration}`,
      dialogue ? `对话：\n${dialogue}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  })

  let transcript = blocks.join('\n\n')
  if (transcript.length > MAX_CARD_EXTRACT_TRANSCRIPT) {
    transcript = `……（更早回合从略）\n\n${transcript.slice(-MAX_CARD_EXTRACT_TRANSCRIPT)}`
  }

  const system = `你是一位剧本编辑，负责把一局已经玩过的剧本杀整理成可复用的设定卡草稿。

创作要求：
1. 全部使用简体中文（人名可以例外）。
2. 只提炼逐字稿里真正出现、被展开或发生关键变化的人物与设定，不要凭空补全，也不要把剧本原有角色原样抄一遍；原有角色只有在本局出现新事实时才收录。
3. 最多 4 张，宁少勿滥；没有值得沉淀的内容时返回空数组。
4. role 只能是「主角」「配角」「设定」三者之一：本局玩家与重要 NPC 用「主角 / 配角」，地点、组织、规则、物品等用「设定」。
5. name 是卡片名称，20 字以内，尽量与逐字稿里的称呼一致；summary 是一句话设定，120 字以内，写最有辨识度的事实。
6. body 是给作者看的档案，可以写人物关系、关键事件、秘密与结局；没写到的不要编。
7. 只输出一个 JSON 对象，不要 Markdown 代码块，不要解释，不要多余字段。

JSON 结构：
{
  "cards": [
    { "name": "卡片名称", "role": "主角 | 配角 | 设定", "summary": "一句话设定", "body": "档案正文，可以多段" }
  ]
}`

  const user = [
    `【剧本】${playbook.title}｜${playbook.genre || '未标注'}｜${playbook.tone || '未标注'}`,
    `【梗概】${playbook.logline}`,
    `【玩家角色】${session.player.name}${session.player.role ? `（${session.player.role}）` : ''}`,
    `【剧本已有角色】\n${castLines.join('\n') || '无'}`,
    `【本局逐字稿】\n${transcript || '（这局还没有发生任何回合）'}`,
    '',
    '请提炼最多 4 张设定卡草稿，并按 JSON 结构输出。',
  ].join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

export interface SessionSummaryInput {
  playbookTitle: string
  /** 上一次的滚动摘要；第一版为空 */
  previous: string
  /** 本次需要并入摘要的回合，已经压成一行一回合 */
  lines: string[]
}

/**
 * 滚动摘要：只给主持人自己看。
 *
 * 长局不能每回合重发全部历史，但直接丢掉早期回合又会让主持人忘掉承诺、仇怨和线索。
 * 折中是「最近 N 回合原文 + 更早回合摘要」，摘要按批次更新，失败时继续沿用旧摘要。
 */
export function buildSessionSummaryMessages(input: SessionSummaryInput): ChatTurn[] {
  const system = `你是剧本杀主持人的记录员，负责把已经过去的回合压缩成一份给主持人自己看的前情摘要。

要求：
1. 全部使用简体中文，不超过 400 字。
2. 保留：玩家去过哪里、见过谁、已经发现的线索与关键物品、人物关系的变化、玩家做过的承诺与结下的仇。
3. 不要编造未发生的事；不要把「只有主持人知道的秘密」写成已经公开。
4. 只输出摘要正文，不要标题，不要 JSON，不要解释。`

  const user = [
    `【剧本】${input.playbookTitle}`,
    `【已有摘要】${input.previous || '无'}`,
    `【需要并入摘要的回合】\n${input.lines.join('\n')}`,
    '',
    '请输出合并后的新摘要。',
  ].join('\n')

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}
