# 写作工作台 V3

本地优先的全品类 AI 写作工作台。正文是 `workspace/` 下的纯 Markdown 文件，AI 只产出候选内容，必须人工点「接受并写入」才会落盘。

当前已跑通选文件 → 编辑 → 选中文字 → 流式生成 → 接受写回，并接入风格提取/注入、版本历史、并发写盘保护、人物故事板与开局运行时；长局滚动摘要、主持人不泄底自检、会话软删与「提取设定卡」已补上，防抄袭检测还没有做。

产品方向见 `docs/roadmap.md`：一条轨是让深度用户把工作台定制成自己的故事生产系统；另一条轨是让普通用户通过几轮对话，直接得到一局可参与、能实时影响走向的剧本杀或互动叙事。

界面按用户分成两套，共用同一份本地数据：

- **基础版（默认）**：全屏故事首页。两个内置故事点开即玩，或回答三个问题现场生成一局；只有大字号叙述、选择卡与自由输入，不出现文件、卡片、剧本等概念。角色名可以在开局前改，故事结束后可一键带进专业版。
- **专业版**：顶部四个工作区——**写故事 / 人物 / 关系 / 试玩**。写故事保留正文、候选与 AI 探讨；人物页集中管理卡片并以整页展示档案；关系页是故事板；试玩页可以生成剧本、打开剧本库或继续上一局。P3 的「提取设定卡」MVP 也已接入故事桌。

两套界面通过 `writing.uiMode` 记住上次选择，默认进入基础版。文档地图与下一步见 `docs/README.md`。

## 一键启动（Windows）

双击根目录的 `start.bat`，或在 PowerShell 里：

```powershell
.\start.ps1               # 开发模式：安装依赖、启动前后端、打开浏览器
.\start.ps1 -Prod         # 构建后以生产模式启动（http://127.0.0.1:8787）
.\start.ps1 -NoBrowser    # 不自动打开浏览器
```

首次运行会生成 `server/.env` 并打开记事本；填好 `DEEPSEEK_API_KEY` 后重新运行即可。需要 Node.js 20 或更高版本。

## 快速上手（5 分钟）

> 第一次打开会进基础版：直接点故事卡上的「开始这一局」就能玩。想写自己的小说，点右上角「专业版 →」；专业版左上角的「← 基础版」随时切回来。

1. **先有正文**：在专业版空书架时点「一键载入演示沙盒」，或在左栏「文件」里新建一章。
2. **改一段**：在中间正文里选中一段，右栏写一句要求（例如「更克制一点」），点「生成」。结果先出现在候选区，点「接受并写入」才会落盘。顶栏「文风」可以随时换一套（默认 / 冷硬悬疑 / 轻快日常），下一次生成立即生效。
3. **建一张卡**（三条路，任选）：
   - 在正文里选中一段人物描写，点正文顶部的「存为卡片」——名称、一句话设定、当前章节会自动预填；
   - 在右栏「AI 探讨」里划选 AI 的回答，点浮出的「存为卡片」；
   - 在顶栏「人物」页点「＋新建」，只填「名称 + 一句话设定」也能保存。
4. **让卡生效**：保存后会自动勾选（最多 3 张）；只有勾选的卡会进下一次生成，而且只带「一句话设定」。正传只存档，不进提示词。
5. **画人物关系**：点顶栏「关系」→ 选一个人物 → 拖动节点摆位置、在右侧加关系（旧友 / 债主 / 杀父之仇）→ 点「保存关系」。关系只有点保存才落盘。
6. **把想法写成剧情**：在故事板右侧写一句「这段要发生什么」，点「生成剧情」，草稿可当场修改，再选择章节「追加到章末」。AI 不会自己写正文。
7. **检查本章**：左栏「待审」→「检查本章」，后台拿本章正文对本章关联卡片找硬伤，报告只进待审区，不改正文。
8. **直接玩一局**：点顶栏「试玩」→「打开剧本库」→「用对话生成一局」，回答题材/氛围/人数/时长/想扮演谁（可加禁忌），预览后点「接受并保存」，再选一个角色进入故事桌。

记住三句话：**正文是唯一真相；AI 只出候选；卡片只送一句话设定。**

## 技术栈

- 后端：Node.js 20+ / Express 4 / TypeScript，用 `tsx` 直接运行，不产生编译产物
- 前端：Vite 6 / React 18 / TypeScript
- 编辑器：CodeMirror 6，Markdown 语法高亮与自动折行
- 流式：SSE（`text/event-stream`），前端用 `fetch` + `ReadableStream` 手工解析帧
- 模型：DeepSeek（OpenAI 兼容协议），默认 `deepseek-chat`
- 依赖管理：npm workspaces，根目录一条 `npm install` 装齐前后端

全部依赖为纯 JS。安装过程不需要 Rust、MSVC、Python、Android SDK 或任何系统级编译工具；`node_modules` 中出现 `node-gyp` 编译即视为方案失败，应更换依赖而不是补装工具链。

## 目录结构

```text
writing/
├─ workspace/                 # 正文目录，唯一数据源，初始为空
├─ studio/                    # 策划资产与机器产物
│  ├─ cards/                  # 卡片（+.history 快照 / .trash 回收站）
│  ├─ playbooks/              # 剧本：<id>/playbook.json（运行时真相）+ playbook.md（可读导出）
│  ├─ sessions/               # 会话：session.json + events.jsonl + transcript.md（+ guard.jsonl / .trash）
│  ├─ jobs/                   # 推演任务记录，一个任务一个 JSON
│  ├─ .inbox/                 # 待审报告（机器产物，只进这里）
│  └─ reports/                # 已读归档：从 .inbox 移过来，不删除
├─ docs/                      # 路线图、架构、引导设计与历史归档
├─ samples/                   # 本地语料（默认不进 Git）
├─ style/                     # 当前生效的文风副本（生成时注入）
├─ style-profiles/            # 多套文风源文件，按题材切换（默认不进 Git）
├─ scripts/                   # 风格提取与分析脚本
├─ start.bat / start.ps1      # 一键启动（Windows）
├─ server/
│  ├─ .env                    # API Key、端口、workspace 路径（不入库）
│  └─ src/
│     ├─ config.ts            # 环境变量解析、路径推导、回环绑定
│     ├─ index.ts             # Express 启动、静态托管、启动时纠正中断任务
│     ├─ routes/files.ts      # 文件列表/读取/新建/写回，唯一正文落盘入口
│     ├─ routes/outline.ts    # 只读大纲：扫正文标题，按章节序号排序
│     ├─ routes/ai.ts         # SSE 生成流，不含任何 fs 写能力
│     ├─ routes/chat.ts       # SSE 多轮探讨，同样不碰文件系统
│     ├─ services/chat.ts     # 探讨人格、上下文裁剪与留头留尾策略
│     ├─ services/sse.ts      # 心跳、断开检测、收尾，两条流共用
│     ├─ services/prompts.ts  # 统一的改写/扩写提示词与人物设定注入
│     ├─ services/storyboard.ts # 故事板读写：节点位置、带标签的关系、死链清理
│     ├─ routes/storyboard.ts # 故事板 GET / PUT（只有点保存才落盘）
│     ├─ services/cards.ts    # 卡片 front-matter 解析、序列化与排序
│     ├─ routes/cards.ts      # 卡片读取/新建/编辑/软删（用户点击触发，非 AI 写盘）
│     ├─ services/cardStore.ts # 卡片原子写、改前快照（5 份）、删除进回收站（50 个）
│     ├─ services/demo.ts     # 演示沙盒：内容清单 + 哈希校验，只删没被改过的示例
│     ├─ routes/demo.ts       # 演示状态 / 载入 / 清除
│     ├─ services/limit.ts    # 全局并发闸门（2）：交互优先，批处理最多占 1 槽
│     ├─ services/jobs.ts     # 推演任务状态机：落盘、串行队列、取消、重启恢复
│     ├─ services/deduction.ts # 一致性检查的 Prompt 与单次补全调度
│     ├─ services/inbox.ts    # 报告写盘（.inbox）、列表、读取、归档（reports）
│     ├─ routes/jobs.ts       # 建任务 / 列表 / 取消
│     ├─ routes/inbox.ts      # 待审列表 / 读报告 / 归档
│     ├─ services/history.ts  # 覆盖前自动快照、历史列表/读取/清理
│     ├─ services/playbooks.ts # 剧本净化、原子写、列表/读取/软删、Markdown 导出
│     ├─ services/storyPrompts.ts # 开局草稿、主持人回合与提取设定卡的 JSON 提示词
│     ├─ services/sessions.ts # 会话状态、补丁白名单、事件流、回滚、逐字稿、提取设定卡
│     ├─ routes/playbooks.ts  # 草稿生成（不写盘）/ 接受落盘 / 列表 / 软删
│     ├─ routes/sessions.ts   # 开局 / 行动 / 回滚 / 逐字稿 / 提取设定卡
│     └─ services/deepseek.ts # SDK 封装、流式收帧、一次性补全、错误归一化
├─ web/
│  ├─ vite.config.ts          # dev 代理，生产由后端同源托管
│  └─ src/
│     ├─ App.tsx              # 弹性三栏、生成/接受状态机、历史恢复、推演轮询、专注模式
│     ├─ api/client.ts        # 唯一 API 出口与 SSE 解析
│     └─ components/          # Sidebar / FileList / OutlineTree / Editor / CopilotPanel / ChatPanel / CardStream / CardForm / HistoryPanel / InboxPanel / InboxReader / play/
├─ .env.example               # 配置模板
└─ package.json               # workspaces 根
```

## 弹性三栏

界面是单页的弹性三栏，没有页面路由，地址栏不承载状态。

**左栏**物理位置固定，顶部四个视图轮换：

| 视图 | 内容 |
| --- | --- |
| 文件 | `workspace/` 下的 `.md`，按修改时间倒序；悬停行尾的 ✎ 可以就地改名（会顺带迁移卡片里的章节关联与历史目录） |
| 大纲 | `GET /api/outline` 返回的章节树，按章节序号排序，点击标题跳到对应行；章节右侧的数字是「这一章挂了几张卡片」 |
| 卡片流 | `studio/cards/` 下的人物与设定，按 role 分组，勾选后注入生成；可「只看本章」，也可一键把当前章挂到某张卡上 |
| 待审 | 推演舱的报告。`检查本章` 让后台跑「单章 × 卡片一致性」，产物先进 `studio/.inbox/`，看完归档到 `studio/reports/` |

大纲不是第二份文件，而是**从正文标题实时解析**出来的（`server/src/routes/outline.ts`）：跳过 YAML front-matter 与围栏代码块，只认 ATX 标题；章节序号支持「第三章」「第 12 章」「01-开篇」这类写法，中文数字会先转成数字再排序。

**右栏**宽度固定，顶部两个 Tab：

| Tab | 内容 |
| --- | --- |
| 候选区 | AI 改写结果，默认显示「差异」标出改了哪里，也可切到「编辑」直接微调，再手动接受写盘 |
| AI 探讨 | 多轮对话，可选附带当前选区或本章全文；只出文本，不写盘 |

卡片是 `studio/cards/` 下的 `.md`，front-matter 四字段：`name / role / summary / status`，外加一个可选的 `chapters`（关联章节），正文体可选。`workspace/` 只放正文，策划资产不进正文目录。

`chapters` 是**块列表**，存的是正文文件名——不是标题、不是章序号：

```text
chapters:
  - 第一章 起风.md
  - 第三章 修表.md
```

为什么是文件名：大纲是从标题实时解析出来的，标题会改、行号会变、章序号会重排，只有文件名稳定。为什么不用 `[a, b]`：中文文件名里逗号、顿号都会出现，`第一章，起风了.md` 用逗号分隔必然解析错。读的时候宽容（手写的行内逗号也认，指向已删文件的死链也照读，界面上标「已失效」），写的时候严格（只收合法的单层 `.md` 名）。

挂载之后：大纲对应章节右侧出现关联数，点它把卡片流切成「只看本章」；写这一章时，候选区会出现一条 `本章关联 2 张：… · 勾选`，点一下就把这几张设定勾上（仍然受 3 张上限约束，仍然是你手动点的）。不想看见就点 × 忽略，忽略记录只存在浏览器 localStorage 里，不写盘。

生成时**只有你勾选的卡片**会进提示词（最多 3 张，合计 1200 字），并在提示词里声明"若本次改写未涉及该人物，不要主动让它出场"——不加这句，模型会把设定当素材硬塞，正文里会突然多出没出场的人。

设定块放在**用户消息里、紧贴正文**，不进系统提示。两个原因：系统提示因此变成纯静态，缓存前缀永远满格；而设定离要改的字越近，冲突裁决越管用——实测放在系统末尾时，稿子写"用左手拧后盖"、卡里写左手断指，模型会照抄左手，挪到用户消息并明写"设定说这只手不能用，就不能出现这只手在干活的句子"之后，三次全部改成右手。

注入只送 `summary`，卡片正文不进提示词。卡片展开时那句话下面会标出来——把关键约束写在"一句话设定"里，写在正文里模型看不见。

卡片展开是「小传版式」：身份标签、姓名、状态胶囊、一句话设定、正传。232px 放不下游戏角色面板，信息密度本身就是沉浸感。

卡片的增删改查都在左栏卡片流里：`＋新建` 与展开后的 `编辑 / 和它聊聊 / 删除`。编辑器是**覆盖层**，不是内联——232px 装不下一份能写正传的表单；覆盖层用 `fixed` 定位，专注模式下同样可用，`Esc` 关闭。

表单按「先能用、再补全」组织：**名称 + 一句话设定**是唯一的必填项；状态、正传、关联章节收在「补充档案（可选）」里，新建时默认收起。新建卡的默认角色是「设定」，并**默认关联当前打开的这一章**——从正文或探讨里摘下来的卡，八成就是给这一章用的，不需要再去章节列表里找一遍。保存后如果还没带满 3 张，卡片会**自动勾选**，状态栏会说明它已经进入下一次生成；带满时则明确提示「这次没有自动勾选」。表单有未保存改动时，点遮罩、按 `Esc` 或点取消都会先确认，不会静默丢掉草稿。

「另存为新卡」是换文件名的唯一路径：名字没改时自动加「·副本」，避免点一次必然撞一次重名；改过名字则用你改的名字。改名只影响显示名，文件名仍是实体 ID，表单里会直接写出当前文件名。

正文顶部还有一个「存为卡片」：在正文里选中一段人物描写或设定，点它就会打开同一张表单，按纯规则预填名称与一句话设定，并默认挂到当前章。它和探讨区划词存卡共用同一套 `cardCapture` 规则。

编辑走和正文同一套乐观锁：`PUT` 必填 `expectedMtime`，别人改过就 409，前端问一句才 `force` 覆盖。写盘前自动快照，每张卡留最近 **5** 份（`studio/cards/.history/<卡名>/`）；快照失败即中止写入——宁可这次改不成，也不能在没有退路时覆盖。

删除是**软删**：移进 `studio/cards/.trash/`，保留最近 50 个，不物理删除。删成功后勾选状态当场摘掉，不会出现"卡已经没了、生成时还在注入幽灵设定"。改 `name` 只改显示名，**文件名不动**（文件名是实体 ID）；真要换文件名走「另存为新卡」。

空书架时会提供**一键载入演示沙盒**：1 篇示例正文 + 2 张「示例·」卡片，载入后自动选中第一段并切到卡片流。示例只在 `workspace` 为空时提供，写入用 `wx` 逐个跳过同名文件，清除按内容哈希比对——你改过一个字的示例会被保留，不会被"清理"掉。

探讨的上下文由前端从编辑器内存取，后端不读文件；超过 20000 字符时留头 70%、留尾 30%，并在 `meta` 帧里如实回报送了多少字。对话不落盘、不建会话表，关掉页面即消失。

**存卡是从回答里"摘"，不是把回答整段吞进去**：在任一条 AI 回答里划词，松手后选区右下浮出「存为卡片 · N 字」，只把选中的那句带进表单；不划词就把鼠标移到某条回答上，气泡底下才露头一个「整段存卡」。两条路都打开同一张覆盖层表单（就是卡片流里那张，能顺手挂章节），并按纯规则预填：`标签：` 取名字、`「」`里的短名词按配角、你原话里的「一名 XX」补名字。

一条红线：**一旦识别出方法论，绝不自动填「一句话设定」**（三条以上编号、两条以上【】小节、两个以上「写法/示例/关键」标签、带一个标签的【】小节、「第一，第二，」「方法一/方法二」这几种写法都算），全文只进正传留档，表单顶上写明为什么空着；空着的那一行，placeholder 会换成「请用一句话精炼提炼其核心设定（禁止写入方法或示例）」——**用引导代替预填**。因为一句话设定是唯一会被注入提示词的字段，把「口癖简化判断」塞进去等于每次生成都多带一条没用的指令。规则全在 `web/src/cardCapture.ts`，不调模型。

探讨也会带上**你勾选的卡片**（和生成注入的是同一批，同样只送一句话设定），拼在当次用户消息开头，历史轮次不重复贴。`meta` 帧回报卡片张数，界面显示"带 N 张人物设定"——设定有没有真送进去，看得见。卡片展开后的「和它聊聊」会切到探讨页、顺手勾上这张卡（已达 3 张会明说没勾），并预填一句开场白，但不替你发送。

**深度思考**（V4.1）是输入框上方的一个开关，默认关、选择记在本地。开着时模型先推理再回答，思考过程走独立的 `reasoning` 帧，落在气泡上方一行可折叠的灰字里（`思考过程 · N 字`），**不进正文、不进存卡、不进下一轮上下文**——三个"不进"都是代码层面的物理隔离，不是靠自觉。

同一个开关**不开放给正文生成**：`/api/ai/generate` 收到 `thinking: true` 直接 400 `THINKING_NOT_ALLOWED`。候选区是要被接受进正文的地方，混进一段推理链就是脏稿；与其"过滤掉"，不如根本不给它进来的门。

思考与回答共用一个 `max_tokens`。真机实测过最坏情况：额度 64 时模型把 64 全花在思考上，`finish_reason=length`、正文 0 字——这时报 `THINKING_EXHAUSTED`（"思考把额度用完了，正文一个字没出"），而不是当成"截断"让人去接受一个空候选。

**专注模式**：顶栏按钮或 `Ctrl+\` 收起左右两栏，正文居中限宽 780px；`Esc` 退出。切换只改 CSS，编辑器不重建，撤销栈与未保存标记都不受影响。

## 推演舱（后台自查）

「待审」页签是推演舱的唯一入口：点 `检查本章`，后端拿**这一章正文**去对**本章关联卡片**，只找直接打架的硬伤——卡片写左手断指、正文里那人用左手拧螺丝，这种。它不改正文、不改卡片、不写任何设定，只产出一份报告。

三个约束是它成立的前提：

1. **v1 只做单章 × 卡片一致性。** 全书时间线、战力对比要跨章摘要，是另一个量级的数据结构，留到 v2。先跑通最小闭环，比先画大饼有用。
2. **任务状态任何时候都明确。** 任务记在 `studio/jobs/<jobId>.json`，状态 `queued → running → done | failed | cancelled`。本地 Node 没有守护进程，合盖、重启、改一行源码触发 `tsx` 热重载，任务都可能当场断掉——所以服务一启动就把上一个进程留下的 `running` 全部纠正成 `interrupted`（带错误码与 finishedAt），绝不允许界面上挂着一个"运行中"的幽灵任务。排队中的任务会在重启后自动继续。
3. **批处理让位交互。** 信号量仍是 2，但批处理最多占 1 个槽，且只在"占完之后还剩一个空位"时才开跑。你正在改写时，推演舱拿不到槽，两秒后再试——它永远排在你后面。

产物走待审：报告写到 `studio/.inbox/`，文件名 `YYYYMMDD_HHMMSS_consistency·<章名>.md`，front-matter 带 `kind / status / file / title / generatedAt / model / job / cards / summary`，正文第一行固定是 `结论：……`（≤40 字，直接当列表摘要）。看完点 `移入 reports/ 归档`，文件搬进 `studio/reports/`——**是移走留档，不是删除**。留着它，下次推演能对照"上次我为什么否了这条"。

审校时卡片送 `summary` + 正传（最多 800 字/张，合计 4000 字）；生成时才只送 `summary`。不矛盾：查错要把设定看全，拿半份设定去查错等于没查。

§ 审校与导出暂时没有入口，后续以覆盖层形式叠在中间栏上，不新增页面。

完整规划见 `docs/writing-studio.md`；产品方向与「可玩的故事」路线见 `docs/roadmap.md`。

## 开局与故事桌（单局可玩）

顶栏「开局」打开覆盖层，不新增页面路由。整条链路是「生成草稿 → 人工接受 → 落盘 → 选角开局」。

### 第一次：五步生成一份剧本

1. 点「用对话生成一局」，依次回答题材、氛围、同台人数、目标时长、你想扮演谁与禁忌。每一步只问一件事，也可以自己写。
2. 后端一次性生成草稿：世界、3–5 个场景、角色（公开信息 / 秘密 / 目标 / 随身）、6–10 条线索、至少两个结局、主持人守则。
3. 草稿只存在于内存与预览层，**不写盘**。预览默认只显示玩家可见信息，秘密与结局收在「主持人信息」折叠里，避免开局前剧透。
4. 点「接受并保存」才写入 `studio/playbooks/<id>/`：
   - `playbook.json`：运行时唯一真相；
   - `playbook.md`：人类可读导出（含秘密与结局，玩家勿读）。
5. 删除剧本＝移进 `studio/playbooks/.trash/`，不物理删除。已经开过的局记录仍在，但缺少剧本后无法继续。

### 每一局：故事桌

- 选一个角色进入；其余角色由 AI 主持人扮演。你是故事里的人，不是旁观者。
- 每回合：你写行动 → 主持人按「当前场景 + 已知线索 + 你可见的信息」裁决 → 返回叙述、NPC 对话、2–4 条建议行动，以及一个**结构化状态补丁**。
- 补丁在服务端过白名单后才合并：场景、地点、新线索、关系值、标记、随身物品、是否结束。模型不认识的字段一律丢弃，`turn` 只由服务端递增。
- 每回合自动写 `studio/sessions/<id>/`：
  - `session.json`：当前状态 + 开局快照；
  - `events.jsonl`：追加式事件流，每行带 `stateBefore / stateAfter`；
  - `transcript.md`：人可读逐字稿。
- 支持「回滚上一回合」（恢复 `stateBefore` 并删掉最后一行事件）、「导出逐字稿」（下载 Markdown）、刷新页面续玩。已结束的局不能再行动，但仍可导出。
- 会话列表可以「删除」单局记录：整个目录移进 `studio/sessions/.trash/`，剧本与卡片不受影响。
- **提取设定卡（P3 MVP）**：故事桌点「提取设定卡」，主持人读本局逐字稿，提炼最多 4 张人物 / 设定草稿。草稿只在弹层里，可勾选、可改名称 / 角色 / 一句话设定 / 档案；点「保存选中卡片」才逐张走 `POST /api/cards` 写入 `studio/cards/`。取消或关闭不会留下任何文件。

### 长局与不泄底

- **上下文裁剪**：主持人只看「当前场景 + 它的可达场景」的完整说明；线索只有已发现或就在当前场景时给全文，其余只留标题。稳定内容排在提示词前面，便于复用 DeepSeek 的前缀缓存。
- **滚动摘要**：原文窗口为最近 6 回合；更早的回合攒够 3 个就调用一次摘要模型，压成不超过 400 字的 `memory.summary` 存进 `session.json`，同时记下 `throughTurn`。摘要失败会沿用旧摘要，不会让行动失败。
- **不泄底自检**：每轮输出后，用其他角色的秘密、尚未发现的线索、未触发的结局原文短句逐字比对叙述与台词。命中会先让模型带着「哪些内容不能说」重写一次；仍命中则返回 502 `DM_LEAK_BLOCKED`，这一回合不落盘。命中记录写到 `studio/sessions/<id>/guard.jsonl`，重写后通过的事件带 `guard: { retried, blockedHits }`。
- 自检只做逐字匹配，抓不到改写与暗示；它挡的是「把提示词里的秘密整句复述出来」这种最常见泄露，不是语义审查。

### 边界与已知取舍

- **AI 不直接写 `workspace/`、`studio/cards/`、`studio/playbooks/`。** 剧本必须由人点「接受」落盘；运行时只自动写 `studio/sessions/`。
- 单机单人；没有数据库、云同步与多人。本地文件仍是唯一真相。
- 本切片用非流式 JSON 调用（`response_format: json_object`）保证可解析；未配 Key 返回 503，已有两个任务在跑时返回 429。
- 游玩产物回写只做了「提取设定卡」MVP：草稿回到卡片流，仍需人工勾选保存；回写正文、playbook 与故事板关系尚未做。

## 环境要求

- Node.js ≥ 20（`node -v` 确认；22 亦可）
- npm ≥ 9（随 Node 安装）
- Windows、macOS、Linux 均可，所有路径在运行时解析，不写死盘符

## 首次配置

### 1. 安装依赖

```powershell
cd C:\Users\admin\Documents\writing
npm install
```

### 2. 填写 API Key

```powershell
Copy-Item .env.example server\.env
notepad server\.env
```

把 `DEEPSEEK_API_KEY=` 补成真实值后保存。该文件已被 `.gitignore` 忽略，不会进入版本库，也不会下发到前端。

### 3. 环境变量一览

`server/.env`：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 空 | 必填。缺失时生成接口返回 503 `NO_API_KEY` |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | OpenAI 兼容端点 |
| `DEEPSEEK_MODEL` | `deepseek-chat` | 模型名 |
| `SERVER_PORT` | `8787` | 后端监听端口 |
| `WORKSPACE_DIR` | `<项目根>/workspace` | 正文目录，可指向别处 |
| `STYLE_MAX_CHARS` | `2500` | 风格注入预算（字符），超出按段落边界截断 |

`web/.env`（可选，不存在时用默认值）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SERVER_PORT` | `8787` | dev 代理目标，必须与 `server/.env` 一致 |
| `VITE_DEV_PORT` | `5173` | Vite 开发服务器端口 |

## 启动

### 开发模式（推荐）

先停掉单独运行的 `npm run dev:server`，然后在项目根：

```powershell
npm run dev
```

`concurrently` 会同时拉起两个进程：

- 后端 `http://127.0.0.1:8787`
- 前端 `http://localhost:5173`（浏览器打开这个地址）

前端只写相对路径 `/api/...`，由 Vite 代理转发到后端，浏览器看到的是同源请求，因此不需要 CORS。

只启动其中一个：

```powershell
npm run dev:server
npm run dev:web
```

### 生产模式（本地单进程）

```powershell
npm run build
npm run start
```

构建产物写入 `web/dist`，后端启动时检测到 `index.html` 就会直接托管，访问 `http://127.0.0.1:8787` 即可。这条路径也是未来套壳的基础：Electron/Tauri 只需加载这个地址或内嵌该目录，前端代码无需改动。

生产模式与开发模式不要同时占用 8787；启动前先停掉 dev 后端。

## 改端口

后端监听端口由 `server/.env` 的 `SERVER_PORT` 决定。开发模式下 Vite 的代理目标来自 `web/.env`，两边必须同步修改，否则前端会连到旧端口。

1. 编辑 `server/.env`：

```text
SERVER_PORT=8790
```

1. 新建 `web/.env`（与 `package.json` 同级目录下的 `web/`）：

```text
SERVER_PORT=8790
```

1. 重启 `npm run dev`，浏览器仍访问 `http://localhost:5173`。

生产模式没有代理，只改 `server/.env` 一处，重启 `npm run start` 即可。

## 风格注入

风格数据来自对真实原文的提取，不是手写模板。

```powershell
# 精读原文，生成 style/style.md（五项特征分析 + 2–3 段示例）
npm run extract:style

# 只重挑示例，整体挑 2–3 段，输出 style/examples.md
npm run extract:style:examples

# 只重挑示例，并让模型先判定篇目、再逐篇各挑一段
node scripts/call-ai-extract.cjs --examples-only --per-piece

# 不调 API，只把已有文件里的引用块回填为原文精确切片
node scripts/call-ai-extract.cjs --examples-only --align-only
```

`--per-piece` 是独立开关：不加时按整份文本整体挑段，不预设文章由几篇构成；加上后模型先判定篇目数量，再逐篇各挑一段。脚本内不写死任何篇名，换一份原文不需要改代码。

注入读取顺序：

1. 当前选中的文风（`style-profiles/<id>/style.md` + `examples.md`）
2. `workspace/style.md`：人工强制覆盖说明；该文件会出现在左栏文件列表里
3. `style/style.md` + `style/examples.md`：自动提取结果

顶栏「文风」下拉框直接切换；选择写进 `studio/style.json`，下一次生成立即生效。「默认」= 第 2、3 层；选中具体 profile 后不再读 `workspace/style.md`，避免误以为切换没生效。目录与新增方式见 `style-profiles/README.md`。

后端先用 `stat` 取 mtime 与 size 构造缓存 key，命中就直接返回，不会重复读正文；编辑上述文件后无需重启。`GET /api/style` 可预览实际注入的完整文本、字符数与来源，`GET /api/style/profiles` 返回可用文风列表。注入预算由 `STYLE_MAX_CHARS` 控制（默认 2500 字符），超出按段落边界截断。`style/` 目录缺失、文件为空或读取失败时静默回退到基础提示词，生成接口不会报错；选中的 profile 被删空时回落到默认，并在 `/api/style` 里标记 `profileFallback`。

`style/baseline.json` 只保留平均句长与对白比例两个锚点，用于未来的防漂移测试，不参与写作指导。`scripts/analyze-style.cjs` 的对白统计同时识别直双引号 `"..."`、中文弯引号 `“...”` 与直角引号 `「...」`，换引号风格不会让对白比例归零。

## 生成：不再有模式选择

2026-12 的重构去掉了「文学重构 / 通用润色 / 提纲续写 / 学术改写」四种工作模式。原因不是它们没用，而是它们要求用户每次生成前先做一次与「人物之间发生了什么」无关的抽象选择，主工作区因此变得难以理解。

现在只有一条生成链路，行为由你写下的指令决定：

- 指令留空或写「更克制」「收紧一点」→ 按**改写**处理：剥离事实骨架，按目标文风重写，不做同义词替换。
- 指令写「扩写」「接着写」「把刚才的讨论写成一场戏」→ 按**扩写**处理：沿用人物设定补足场景与因果，不新增设定之外的主要人物。
- 个人文风始终注入（`workspace/style.md` > `style/style.md` + `style/examples.md`），不再有「哪些模式不读文风」的分支。

故事板的「写一段」走单独的 `POST /api/ai/expand`：它不替换选区，产物只回到可编辑文本框，由人决定改不改、追加到哪一章。人物档案里的「关联章节」可以直接点回写作区；扩写时还能选一章作为上文参考，只取结尾 1500 字。

## 候选区

- **智能贴底**：生成过程中，只有当前视图距底部不足 36px 时才自动跟随；用户向上翻看时保持原位，不把人拽回底部。
- **差异优先**：生成结束后默认显示差异视图——插入绿底、删除红底加删除线，顶部一行「改动 N 处 · +X / −Y 字」。点生成就是为了看改了哪里，不需要再点一下才亮。差异是**只读**的，右侧「编辑」按钮随时切回可改的文本域。
- **可编辑**：切到编辑态后直接改写、补写被截断的结尾，改完再点「接受并写入」。写入的永远是屏幕上这一版文本——差异视图不参与写盘，只是预览。
- **来源可辨**：候选区只是内存里的草稿，刷新或丢弃就消失；只有点「接受并写入」才落盘。生成行为由指令决定，不再有模式标签。
- **算得动**：中文按字、西文按词切分，Myers O(ND)，先剥公共前后缀。改得面目全非时依次退回按行、整段替换，并在统计行标注「按行 / 整段替换」——宁可粗一点，不卡界面。

## 版本历史与并发防护

每次 `PUT /api/files/:name` 覆盖正文前，后端先把旧文件复制到：

```text
workspace/.history/<完整文件名>/
  文件名_YYYYMMDD_HHmmss.md
```

- 每个文件保留最近 30 个快照，超出后按时间清理最旧的。
- 同一秒内连续保存发生重名时，追加 `_01`、`_02`，不会互相覆盖。
- 快照创建失败会中止本次覆盖并返回 `SNAPSHOT_FAILED`，绝不无备份写盘。
- 恢复历史版本时，先把当前磁盘文件再快照一次，再用快照内容原子覆盖；恢复失败不会破坏当前正文。
- 恢复接口不会直接返回正文，预览走独立读取接口；快照名和路径都做白名单与逃逸校验。
- `.history/` 已被 `.gitignore` 忽略；`GET /api/files` 只返回顶层 `.md` 文件，所以历史目录不会出现在左栏。
- 前端中间编辑器顶部有「历史版本」按钮。抽屉列出时间与大小，点条目打开只读预览；当前编辑器有未保存修改时，「恢复到此版本」会禁用并提示先 `Ctrl+S`。保存本身也会先产生快照，因此不会丢失手头最新内容。

写盘并发保护：

- `PUT` 必须携带读取时拿到的 `expectedMtime`。磁盘 mtime 不匹配时返回 `409 FILE_CONFLICT`，前端弹窗确认后才用同一接口的 `force: true` 重试。
- 读写响应统一返回 `toISOString()` 的毫秒级 mtime；服务端比较时允许小于 1ms 的误差，兼容 Windows 文件系统的亚毫秒截断，避免正常保存误报冲突。
- 前端 `editVersion` 每次输入自增。保存请求返回后只有版本号未变才清除「未保存」；保存期间继续输入会保持 dirty。
- 「接受并写入」严格先写盘、成功后再更新编辑器；写盘失败时编辑器和候选区保持原样，可直接重试。
- 生成中切换文件或新建会中止 SSE 请求并清空候选区；生成期间禁止恢复历史；有未保存修改时关闭页面会被浏览器拦截。

流式生成边界：

- 后端检查 DeepSeek `finish_reason`。若为 `length`，在流末追加 `{ "type": "truncated" }`，前端右栏标红提示「生成中断」，仍允许检查后接受。
- 连续 60 秒没有收到任何文本增量时，后端主动断开并发送 `TIMEOUT` 错误帧，避免请求无限悬挂。

## 核心验收清单

- [ ] `node -v` 输出 ≥ 20；`npm install` 无 `gyp ERR`，退出码 0
- [ ] `Invoke-RestMethod http://127.0.0.1:8787/api/health` 返回 `ok: true`、`hasApiKey: true`
- [ ] 左栏「新建」能创建 `.md`，并立即出现在列表中
- [ ] 点击文件能在中间加载内容；编辑后标题栏出现「未保存」
- [ ] `Ctrl+S` 后「未保存」消失，切走再切回内容仍在
- [ ] 未选中文字时「生成」按钮不可点，选区徽标显示「未选中」
- [ ] 选中后生成，右栏逐字出现、自动贴底、中文无乱码、无多余空格
- [ ] 生成期间中间编辑器无法输入（只读锁定）
- [ ] 点「接受并写入」后，`workspace/` 中对应文件内容被替换
- [ ] 生成后点「丢弃」，文件内容完全不变
- [ ] `curl.exe -i "http://127.0.0.1:8787/api/files/..%2F..%2Fpackage.json"` 返回 400 `INVALID_NAME`
- [ ] 临时清空 `DEEPSEEK_API_KEY` 并重启，生成返回 503 `NO_API_KEY`，右栏有黄色提示
- [ ] `Invoke-RestMethod http://127.0.0.1:8787/api/style` 返回 `enabled: true`，`files` 含 `style/style.md` 与 `style/examples.md`
- [ ] 顶栏「文风」列出「默认 / 冷硬悬疑 / 轻快日常」；切换后 `studio/style.json` 更新，下一次生成的 `/api/style` 指向 `style-profiles/<id>/`
- [ ] 切到「冷硬悬疑」后生成一段，句式明显变短；切回「默认」恢复原训练文风
- [ ] 选中的文风目录被删空后，`/api/style` 标记 `profileFallback: true` 并回落到默认，生成不报错
- [ ] 生成结果带有参考文风（短句节奏、具体动作、克制反讽），且不出现示例里的人名或整句照抄
- [ ] 临时把 `style` 目录改名后，`/api/style` 返回 `enabled: false`，生成仍能正常流式完成
- [ ] 浏览器 DevTools 的 Network 面板中，生成请求体不含 `sk-`，只有选区、上下文与指令
- [ ] `Get-NetTCPConnection -LocalPort 8787 -State Listen` 的 `LocalAddress` 为 `127.0.0.1`
- [ ] 连续保存 3 次后，`workspace/.history/<文件名>/` 出现 3 个快照，且内容依次对应上一次的磁盘版本
- [ ] 连续保存 31 次后只剩最近 30 个快照，最旧的被清理
- [ ] 点「恢复到此版本」后正文变成快照内容，同时历史目录新增一份恢复前备份
- [ ] 编辑器有未保存修改时，「恢复到此版本」按钮禁用并提示先 `Ctrl+S`
- [ ] 在另一个编辑器/脚本改动同一文件后，网页端保存弹出「文件已在别处修改，是否强行覆盖」；取消则正文不变，确认后落盘
- [ ] `PUT` 不带 `expectedMtime` 返回 400 `EXPECTED_MTIME_REQUIRED`；带过期 mtime 返回 409 `FILE_CONFLICT`
- [ ] 快速连续输入并在保存请求未返回时继续打字，保存完成后仍显示「未保存」
- [ ] 生成中切换到另一文件或新建，SSE 被中止且右栏候选清空，不串到新文件
- [ ] 有未保存修改时刷新/关闭页面，浏览器出现离开确认
- [ ] 新建 `CON.md`、`COM1.md`、`CON.foo.md` 均返回 400 `INVALID_NAME`；`CONSOLE.md` 正常
- [ ] 生成结果被模型截断时，右栏出现「生成中断」红色提示，候选仍可接受
- [ ] 后端连续 60 秒无增量时，生成以 `TIMEOUT` 错误结束，而不是无限等待
- [ ] `GET /api/files` 与左栏都不出现 `.history` 里的文件
- [ ] 左栏文件行悬停出现「✎ / 删」两个按钮；点「删」确认后，文件移进 `workspace/.trash/`，历史目录一起搬走
- [ ] 删除正文后，原来勾着这一章的卡片上不再有这条章节引用；删的若是当前打开文件，编辑器自动打开下一份或清空
- [ ] 请求 `/api/files/..%2F..%2Fpackage.json/history` 返回 400，伪造快照名返回 400
- [ ] 顶栏只有「写作 / 故事板 / 开局」，没有「工作模式」下拉框
- [ ] 故事板的节点来自卡片；拖动节点后右上角出现「保存关系」，保存后刷新页面位置仍在
- [ ] 关系写进 `studio/storyboard.json`；删掉一张卡后重载，页面提示「指向已删除角色」，保存时这些关系被清理并报出数量
- [ ] 故事板右侧选中人物后同时有「编辑卡」与「删除」；删除确认后节点与该人物的连线一起从图上消失
- [ ] 故事板选人物 →「和 AI 探讨」：输入框预填人物与直接关系，只预填、不自动发送
- [ ] 「写一段剧情」生成后可当场修改；只有点「追加到章末」才写入正文，且追加到写作区当前打开的那一章时会提示未保存修改
- [ ] 故事板人物档案里的「关联章节」可点击，点了会切回写作区并打开该章
- [ ] 人物档案有正文时，「写一段剧情」会带上档案摘录；选择「参考上文」后会额外带上该章结尾 1500 字
- [ ] 旧客户端多传 `mode` 时被忽略，生成行为只由选区与指令决定
- [ ] 生成时向上翻看候选区不被拉回底部；停在底部时继续自动跟随
- [ ] 生成结束后可直接在右栏改字，再点「接受并写入」，磁盘内容与屏幕一致
- [ ] 生成结束后候选区**默认**就是差异视图：改一个字只亮那一个字，删掉的句子带删除线，顶部有「改动 N 处 · +X / −Y 字」
- [ ] 点「编辑」能立刻改字，改完切回「差异」时差异相对的是**原文**（不是上一次的候选）
- [ ] 候选与原文一字不差时显示「与原文一致」；只改空格/换行时显示「只动了空白」
- [ ] 差异视图是只读的：拖选能复制，但打不进字；「接受并写入」写的是候选文本，与看不看差异无关
- [ ] 生成过程中不显示差异（显示「生成中，结束后显示差异」），结束后一次性算完，不在流式过程中卡顿
- [ ] 左栏出现第 4 个页签「待审」；本章没挂卡片时 `检查本章` 置灰，并写清要去卡片流挂哪一章
- [ ] 挂一张卡后点 `检查本章`：切到待审页，任务条显示「检查中 / 排队中」，跑完自动变成列表里的一份报告，无需手动刷新
- [ ] 报告第一行的结论原样出现在列表摘要里；点开是覆盖层，`## 发现` 正常渲染，`Esc` 关闭且不会顺手退出专注模式
- [ ] 报告只指出矛盾：正文与卡片在磁盘上的内容一个字都没变（对比 mtime）
- [ ] 点 `移入 reports/ 归档`：`studio/.inbox/` 少一份、`studio/reports/` 多一份，待审角标跟着减
- [ ] 任务跑着时把 `server/src/index.ts` 存一下（触发 `tsx` 热重载），重开页面该任务显示「上次被中断」而不是「检查中」，带错误原因与 `重试`
- [ ] 在 AI 回答里划一句「口癖：常用否定短语，只在不耐烦时用」，松手后选区右下出现「存为卡片 · N 字」，点开表单：名称 `口癖`、角色 `设定`、一句话设定是原句、正传为空
- [ ] 在你自己（用户）的气泡里划词、跨两条回答一起划、生成过程中划词，都不出浮标
- [ ] 划选方法论（带【一、二、】、`1. / 2. / 3.` 编号或「写法/示例/关键」）后存卡：一句话设定**是空的**，表单顶部说明为什么，全文落在正传里
- [ ] 鼠标离开气泡后「整段存卡」消失，移回来才出现；点它打开的是同一张覆盖层表单，能选章节
- [ ] 存完左栏卡片流立刻出现这张卡，`studio/cards/<名字>.md` 的 front-matter 四字段齐全
- [ ] 在正文里选中一段，点顶部「存为卡片」：名称与一句话设定已预填，并默认关联当前章
- [ ] 新建卡只填「名称 + 一句话设定」即可保存；角色默认「设定」，「补充档案」默认收起
- [ ] 保存后自动勾选新卡；已带满 3 张时状态栏明确说明这次没有自动勾选
- [ ] 卡片表单有未保存改动时，点遮罩、按 `Esc` 或点取消都会先确认
- [ ] 编辑卡不改名直接点「另存为新卡」，会自动加「·副本」而不是必然撞重名
- [ ] 卡片流里已有卡但一张未勾时，顶部出现一行「勾一张卡，下一次生成会带上它」的提示
- [ ] 探讨输入框上方有「深度思考」开关，默认关；打开后刷新页面仍是开（localStorage `writing.chatThinking`）
- [ ] 开着深度思考发一句：气泡上方出现「思考过程 · N 字」灰字，默认折叠；展开只有灰字，正文一个字不多不少
- [ ] 开着思考时对这条回答划词/整段存卡：进表单的仍然只有正文，思考内容一个字都带不进去
- [ ] 思考那轮之后再追问一句：DevTools 的请求体里没有 `reasoning_content`（历史只回传 content）
- [ ] `POST /api/ai/generate` 带 `"thinking": true` 返回 400 `THINKING_NOT_ALLOWED`，候选区全程为空
- [ ] 排队/运行中点 `取消`，任务在 2 秒内变成 `cancelled`，且不产生报告
- [ ] 正在生成改写时提交推演：任务停在「排队中」，改写结束后才开始跑（批处理让位交互）
- [ ] `studio/jobs/`、`studio/.inbox/`、`studio/reports/` 均不在 `git status` 里
- [ ] 顶栏「开局」打开覆盖层；空库时显示引导；`Esc` 关闭不会顺手退出专注模式
- [ ] 走完五步生成草稿，预览期间 `studio/playbooks/` 不新增任何文件；点「接受并保存」后才出现 `<id>/playbook.json` 与 `playbook.md`
- [ ] 草稿少于 3 个场景或少于 2 个结局时返回 502 `AI_INCOMPLETE`，不会把半成品存下来
- [ ] 接受后选角开局：`studio/sessions/<id>/` 出现 `session.json`、`events.jsonl`、`transcript.md`
- [ ] 行动成功一轮后 `turn` +1、逐字稿追加，刷新页面仍能续上
- [ ] 回滚上一回合后状态回到行动前，`events.jsonl` 最后一行被移除，逐字稿同步
- [ ] 模型输出不是 JSON 时返回 502 `DM_BAD_OUTPUT`，会话状态与事件流都不变
- [ ] 长局超过 9 回合后 `session.json` 出现 `memory.summary` 与 `throughTurn`；后续回合仍能引用早期线索与关系
- [ ] 主持人的叙述整句复述他角色秘密 / 未发现线索时，先自动重写一次；仍命中返回 502 `DM_LEAK_BLOCKED`，`guard.jsonl` 有记录，状态与事件流不变
- [ ] 故事桌点「提取设定卡」：弹层出现 1–4 张可编辑草稿，此时 `studio/cards/` 不新增文件；勾选保存后对应卡片才出现，未勾选的随关闭丢弃
- [ ] 会话列表「删除」把目录移进 `studio/sessions/.trash/`，列表不再显示，剧本与卡片不受影响
- [ ] 未配 Key 时生成草稿与行动返回 503 `NO_API_KEY`；已有两个任务在跑时返回 429 `BUSY`
- [ ] 删除剧本只移进 `studio/playbooks/.trash/`；已有对局记录保留，但打开会明确提示剧本不存在
- [ ] 编辑已保存剧本后 id 不变，`.history/` 出现旧版本；正在玩的会话仍指向同一场景 / 角色，角色改名会反映到故事桌
- [ ] 剧本被删除后，会话列表标记「剧本已删除」、继续按钮禁用，逐字稿仍可导出
- [ ] 双击 `start.bat` 或在 PowerShell 运行 `.\start.ps1` 能完成依赖检查并启动前后端；`-Prod` 能构建后以 8787 单端口启动

## 接口约定

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康状态、模型名、是否已配置 Key、当前风格注入摘要 |
| GET | `/api/style` | 预览实际注入的风格文本、字符数、来源、当前 profile 与预算 |
| GET | `/api/style/profiles` | 可用文风列表：默认文风、各 profile 的字数与文件是否存在、当前激活项 |
| PUT | `/api/style/active` | body `{ "id": "冷硬悬疑" }`；只写 `studio/style.json`，下一次生成立即生效；不存在的目录返回 400 `PROFILE_NOT_FOUND` |
| GET | `/api/files` | 列出 `workspace/` 下的 `.md`，按 mtime 倒序 |
| GET | `/api/outline` | 只读大纲：各章标题结构与字数，按章节序号排序；不写盘、不缓存 |
| GET | `/api/cards` | 卡片列表，按 主角→配角→设定→其他 分组排序 |
| POST | `/api/cards` | 新建卡片 `{ name, role, summary, status, body?, chapters? }`；同名返回 409 `CARD_EXISTS`，总数上限 500 |
| PUT | `/api/cards/:file` | 编辑卡片，body 同新建 + `expectedMtime`（必填）；mtime 不匹配 409 `CARD_CONFLICT` 并回 `currentMtime`，`force: true` 才覆盖；**只有内容字段变了才快照**，只改 `chapters` 不占额度；响应含 `snapshot`（未快照时为 `null`） |
| DELETE | `/api/cards/:file` | 软删：移进 `studio/cards/.trash/`（保留 50 个），返回 `trashedTo`；文件不存在 404 `CARD_NOT_FOUND` |
| GET | `/api/demo` | 演示沙盒状态 `{ workspaceEmpty, loaded }` |
| POST | `/api/demo/load` | 空 `workspace` 时写入 1 篇示例正文 + 2 张「示例·」卡片；非空返回 409 `DEMO_NOT_EMPTY`，同名逐个跳过 |
| POST | `/api/demo/clear` | 按内容哈希清除示例：没改过的删除，改过的保留并在 `kept` 里报出 |
| POST | `/api/files` | 新建空白文档，body `{ "name": "标题.md" }` |
| GET | `/api/files/:name` | 读取，返回 `{ name, content, mtime }` |
| PUT | `/api/files/:name` | 整体覆盖写，body `{ "content": "...", "expectedMtime": "...", "force": false }`；`expectedMtime` 必填，mtime 不匹配返回 409 `FILE_CONFLICT`，`force: true` 才强制覆盖；覆盖前自动快照，成功响应含本次 `snapshot`，唯一正文写入口 |
| GET | `/api/files/:name/history` | 列出该文件的历史快照，按时间倒序 |
| GET | `/api/files/:name/history/:snapshot` | 读取单个快照，供预览，返回 `{ name, snapshot, content, size, mtime }` |
| POST | `/api/files/:name/restore` | body `{ "snapshot": "..." }`；先备份当前正文，再恢复到指定快照，返回 `restoredFrom` 与 `backup` |
| POST | `/api/files/:name/rename` | 改名，body `{ "newName": "新名字.md", "expectedMtime": "...", "force": false }`；只搬文件不动内容，顺带搬历史目录（连快照前缀一起改）、迁移所有卡片里的 `chapters`；返回 `{ name, mtime, history, cards: { updated, skipped } }`；目标已存在 409 `FILE_EXISTS`，mtime 不匹配 409 `FILE_CONFLICT` |
| DELETE | `/api/files/:name` | 删除正文：移进 `workspace/.trash/`，历史目录一起搬走，并摘掉所有卡片里的该章节引用；返回 `{ trashedTo, history, cards: { updated, skipped } }`，不物理删除 |
| POST | `/api/ai/generate` | SSE 流式改写 / 扩写，body `{ selection, before, after, instruction, file, cards? }`；`cards` 是前端带上来的卡片内容（最多 3 张）；是否扩写由 `instruction` 决定；**`thinking: true` 一律 400 `THINKING_NOT_ALLOWED`**，候选区只收最终正文 |
| POST | `/api/ai/expand` | SSE 故事板扩写，body `{ instruction, context?, cards? }`；产物只回到前端文本框，不替换选区、不写盘；`instruction` 必填（≤2000 字） |
| GET | `/api/storyboard` | 故事板：`{ version, updatedAt, nodes, edges, missing, warning }`；`nodes` 是卡片文件名到归一化坐标，`edges` 是带标签、强度与备注的关系 |
| PUT | `/api/storyboard` | 保存故事板 `{ nodes, edges }`；只接受当前存在的卡片，未知人物与自环关系会被丢弃并在 `dropped` 中报数 |
| POST | `/api/ai/chat` | SSE 多轮探讨，body `{ messages, contextKind, contextText, file, cards?, thinking?, effort? }`；`cards` 与生成注入同一批（最多 3 张）；`thinking` 不传走普通模型、传布尔值走思考模型；帧序 `meta → (reasoning* \| delta*)* → (truncated) → done`，`meta` 带卡片张数与 `model`/`thinking` |
| GET | `/api/jobs` | 推演任务列表（最新 50 个），按 `createdAt` 倒序；任务记录在 `studio/jobs/<jobId>.json` |
| POST | `/api/jobs` | 对一章正文发起检查，body `{ "file": "第一章 起风.md" }`；只查 `chapters` 命中这一章的卡片，一张都没有返回 400 `NO_CARDS`；未完成任务的硬上限 10，超了 429 `JOB_QUEUE_FULL` |
| POST | `/api/jobs/:id/cancel` | 取消：排队中直接标 `cancelled`；运行中 `abort` 上游请求，由执行者落盘 `cancelled`；已结束返回 409 `JOB_NOT_CANCELLABLE` |
| GET | `/api/inbox` | 待审报告列表（最新 100 份），读 front-matter 得到 `kind / title / summary / cards / generatedAt` |
| GET | `/api/inbox/:name` | 读取单份报告，返回 `{ item, content }`（`content` 已剥掉 front-matter） |
| POST | `/api/inbox/:name/archive` | 已读归档：把文件从 `studio/.inbox/` 移到 `studio/reports/`，返回 `archivedTo`；**不删除** |
| GET | `/api/playbooks` | 剧本列表（id / 标题 / 题材 / 人数 / 时长 / 场景数 / 结局数），按更新时间倒序 |
| POST | `/api/playbooks/draft` | 生成开局草稿 `{ genre, tone, players, durationMinutes, wantRole, taboo }`；只回草稿，不写盘；不足 3 场景或 2 结局返回 502 `AI_INCOMPLETE` |
| POST | `/api/playbooks` | 接受草稿并落盘，body `{ playbook }`；服务端分配 id，写 `playbook.json` + `playbook.md` |
| PUT | `/api/playbooks/:id` | 编辑已保存剧本；id 与角色/场景/线索编号保持不变，旧 JSON 进 `.history/`，返回 `playbook` 与 `snapshot` |
| GET | `/api/playbooks/:id` | 读取完整剧本（含角色秘密、线索、结局与主持人守则） |
| DELETE | `/api/playbooks/:id` | 软删：移进 `studio/playbooks/.trash/`，返回 `trashedTo` |
| GET | `/api/sessions` | 对局列表（剧本 / 玩家角色 / 回合数 / 是否结束 / 剧本是否还在），按更新时间倒序 |
| POST | `/api/sessions` | 开局 `{ playbookId, castId }`，返回 `{ session, playbook, events: [] }` |
| GET | `/api/sessions/:id` | 读取当前状态、剧本与完整事件流；刷新续玩靠它 |
| POST | `/api/sessions/:id/act` | 一回合 `{ action }`（≤2000 字）；主持人 JSON 输出经白名单合并后原子写盘，返回 `{ session, playbook, event }`；命中泄底自检时自动重写一次，仍失败返回 502 `DM_LEAK_BLOCKED` 且不落盘 |
| POST | `/api/sessions/:id/rollback` | 回滚上一回合：恢复 `stateBefore`、删掉最后一行事件、重写逐字稿 |
| GET | `/api/sessions/:id/transcript` | 读取逐字稿 Markdown；文件缺失时按事件流重建 |
| POST | `/api/sessions/:id/extract` | 从本局逐字稿提炼设定卡草稿（最多 4 张），返回 `{ cards: [{ name, role, summary, body }], usage }`；**不写盘**，入库仍由前端逐张调用 `POST /api/cards`；没有回合返回 409 `SESSION_EMPTY`，截断 / 非 JSON 返回 502 |
| DELETE | `/api/sessions/:id` | 软删：整个会话目录移进 `studio/sessions/.trash/`，返回 `trashedTo`；不删除剧本与卡片 |

SSE 帧格式：

```text
data: {"type":"delta","text":"阳"}

data: {"type":"truncated"}

data: {"type":"done"}

data: {"type":"error","code":"INSUFFICIENT_BALANCE","message":"..."}
```

`delta` 的分块粒度不固定，前端必须做纯字符串拼接，不能插入空格或换行。服务端每 15 秒发一次 `: ping` 注释帧保活，前端解析时忽略非 `data:` 行。`truncated` 表示模型达到长度上限，候选内容可能不完整；它通常出现在 `done` 之前。

常见错误码：

| 错误码 | HTTP / 通道 | 含义 |
| --- | --- | --- |
| `NO_API_KEY` | 503 | 后端未读到 Key |
| `INVALID_NAME` | 400 | 文件名不合法、Windows 保留名或试图越出 `workspace/` |
| `EXPECTED_MTIME_REQUIRED` | 400 | PUT 缺少 `expectedMtime` |
| `INVALID_EXPECTED_MTIME` | 400 | `expectedMtime` 不是合法时间 |
| `EMPTY_SELECTION` | 400 | 选区为空 |
| `SELECTION_TOO_LARGE` | 413 | 选区超过 20000 字符 |
| `CONTENT_TOO_LARGE` | 413 | 正文超过 5MB |
| `FILE_NOT_FOUND` | 404 | 文件不存在 |
| `FILE_EXISTS` | 409 | 新建时同名文件已存在 |
| `FILE_CONFLICT` | 409 | PUT 的 `expectedMtime` 与磁盘当前 mtime 不一致，确认后才允许 `force: true` |
| `EMPTY_INSTRUCTION` | 400 | 故事板扩写缺少剧情说明 |
| `INSTRUCTION_TOO_LARGE` | 413 | 剧情说明超过 2000 字符 |
| `INVALID_STORYBOARD` | 400 | 故事板请求体不是对象 |
| `TOO_MANY_EDGES` | 413 | 关系超过 2000 条 |
| `STORYBOARD_TOO_LARGE` | 413 | 故事板序列化后超过 512KB |
| `BUSY` | 429 | 已有 2 条生成/探讨流在跑；带 `Retry-After: 3`，不排队 |
| `THINKING_NOT_ALLOWED` | 400 | 正文生成不接受 `thinking: true`。要推理去探讨区或推演舱，候选区只收最终正文 |
| `THINKING_EXHAUSTED` | 502 | 思考把 `max_tokens` 吃完、正文 0 字。不是"截断"，是"没开始写"——调低思考强度或关掉再试 |
| `INVALID_THINKING` / `INVALID_EFFORT` | 400 | `thinking` 不是布尔值，或 `effort` 不在 `low / high / max` 里 |
| `FILE_LOCKED` | 423 | 文件被其他程序占用 |
| `INVALID_SNAPSHOT` | 400 | 历史快照名不合法、不属于当前文件或试图越出历史目录 |
| `SNAPSHOT_NOT_FOUND` | 404 | 指定的历史快照不存在 |
| `SNAPSHOT_FAILED` | 500 | 覆盖前无法创建历史快照，本次写入已中止 |
| `HISTORY_UNAVAILABLE` | 500 | 历史目录不可读 |
| `CARD_EXISTS` | 409 | 新建卡片时同名已存在（文件名由名称派生） |
| `CARD_NOT_FOUND` | 404 | 编辑或删除的卡片不存在 |
| `CARD_CONFLICT` | 409 | 卡片的 `expectedMtime` 与磁盘不一致，回 `currentMtime`，确认后才允许 `force: true` |
| `CARD_SNAPSHOT_FAILED` | 500 | 覆盖前无法创建卡片快照，本次写入已中止 |
| `CARD_TRASH_FAILED` | 500 | 无法把卡片移进 `.trash/` |
| `CARD_LOCKED` | 423 | 卡片文件被其他程序占用 |
| `CARDS_FULL` | 413 | 卡片已达 500 张上限 |
| `INVALID_CARD` | 400 | 卡片名称或一句话设定为空、超长 |
| `INVALID_CARD_CHAPTERS` | 400 | 关联章节不是数组、超过 200 条，或某项不是合法的单层 `.md` 文件名 |
| `CARD_TOO_LARGE` | 413 | 卡片正文超过 64KB |
| `INVALID_CARDS` | 400 | 注入的卡片超过 3 张，或缺 `name` / `summary` |
| `NO_CARDS` | 400 | 这一章还没关联任何卡片，推演舱无设定可查 |
| `JOB_QUEUE_FULL` | 429 | 已有 10 个未完成的推演任务在排队 |
| `JOB_NOT_FOUND` | 404 | 任务编号不存在 |
| `JOB_NOT_CANCELLABLE` | 409 | 任务已经结束（完成/失败/中断/取消），无法再取消 |
| `JOB_FAILED` | 任务 JSON | 任务执行中的未知异常；具体原因看 `error.code` / `error.message` |
| `INTERRUPTED` | 任务 JSON | 服务重启把上一个进程的 `running` 纠正为中断；没有产生报告，可直接重试 |
| `INBOX_NOT_FOUND` | 404 | 待审报告不存在（可能已被归档） |
| `INBOX_TOO_LARGE` | 413 | 报告超过 256KB 上限，不予预览 |
| `AUTH_FAILED` | SSE `error` | Key 无效 |
| `INSUFFICIENT_BALANCE` | SSE `error` | 账户余额不足 |
| `RATE_LIMITED` | SSE `error` | 触发限流 |
| `NETWORK_ERROR` | SSE `error` | 上游网络异常 |
| `TIMEOUT` | SSE `error` | 连续 60 秒没有收到任何文本增量，后端主动断开 |

## 设计红线

这七条是架构约束，不是建议。后续改动不得破坏：

1. **AI 不碰写盘。** `routes/ai.ts` 与 `services/deepseek.ts` 不 import 任何 `fs` 写函数；正文写盘只集中在 `routes/files.ts`，`PUT` 与 `restore` 覆盖前都必须先成功创建快照，AI 侧没有任何落盘能力。推演舱的产物由 `services/inbox.ts` 写入 `studio/.inbox/`，服务层只认这个目录，**永远不写 `workspace/`**——后台自查可以产出报告，但不能碰正文。
2. **只绑回环。** `config.host` 写死 `127.0.0.1`，不提供环境变量覆盖入口；未启用 CORS，避免任意网页调用本地接口。
3. **不自动保存。** 除「接受并写入」和手动 `Ctrl+S` 外，没有任何隐式写盘路径；关闭页面前请自行保存。
4. **文件名白名单。** 只接受 `workspace/` 下单层 `.md`；含路径分隔符、盘符、`..`、Windows 保留名（`CON`、`PRN`、`AUX`、`NUL`、`COM1-9`、`LPT1-9`）的一律 400，且 `resolve` 后再做一次相对路径逃逸检查。
5. **不伪造风格数据。** `style/` 下的分析、示例与锚点必须由 `scripts/call-ai-extract.cjs` / `scripts/analyze-style.cjs` 从真实原文生成，不得手写、编造；示例必须经原文逐字对齐校验后才可注入。
6. **不做系统级安装。** 不装 Rust、MSVC、Android SDK 或全局 npm 包；不运行 `cargo`、`node-gyp`、`cmake`。依赖需要编译就换方案。
7. **一条生成链路，关系只有人点保存才落盘。** 不为任何单一次生成重新引入模式分支；改写与扩写由指令决定，个人文风始终注入。故事板只能写 `studio/storyboard.json`，`PUT` 必须过滤掉不存在的卡片、自环与重复关系；它不得写正文、不得写卡片。

## 数据与备份

- 正文只存在 `workspace/` 下的 `.md`，程序不维护数据库。
- 版本历史在 `workspace/.history/`，每个文件最近 30 个快照；它被 Git 忽略，但复制 `workspace/` 时会一并带走。
- 卡片的编辑快照在 `studio/cards/.history/<卡名>/`（每张 5 份），删掉的卡在 `studio/cards/.trash/`（最近 50 个）。两者同样被 Git 忽略；备份 `studio/` 即可带走，误删的卡直接从 `.trash/` 挪回去。
- 卡片与章节的关联写在卡片自己的 front-matter 里，不是一份单独的索引——拷贝一张 `.md` 出去，关联跟着走。所以**在本工作台里给正文改名**（文件视图悬停 → ✎）会自动把 `chapters` 里的旧文件名换成新的，历史目录也跟着搬；但**在资源管理器里直接改名**，系统不会知道，卡片上的引用就会变成死链（界面上显示「已失效」，可以手动删）。
- 推演舱的任务记录在 `studio/jobs/`（最多保留 200 条，只清终态），报告在 `studio/.inbox/`，归档后在 `studio/reports/`。三者都已 Git 忽略：报告里会摘录正文句子，和正文同性质。**归档不删除**——它是"上次为什么否了这条"的日志。
- 备份：复制整个 `workspace/` 与 `studio/` 目录即可；配置另存 `server/.env`。
- `node_modules/` 与 `web/dist/` 不需要备份，可由 `npm install` 和 `npm run build` 重建。

## 故障排查

**端口被占用（`EADDRINUSE`）**

```powershell
Get-NetTCPConnection -LocalPort 8787 -State Listen | Select-Object LocalAddress, OwningProcess
Stop-Process -Id <PID> -Force
```

或者按上文改端口。

**`hasApiKey: false`**

确认 `server/.env` 位于 `server/` 目录、`DEEPSEEK_API_KEY=` 后面确实有值、文件不带 BOM，保存后重启后端。修改 `.env` 不会热更新。

**生成返回 401 / 402**

Key 无效或账户余额不足，分别对应 `AUTH_FAILED` / `INSUFFICIENT_BALANCE`。

**写入返回 423 `FILE_LOCKED`**

文件被其他编辑器、同步盘或杀毒软件占用，关闭后重试。

**页面空白**

确认 `npm run dev` 的两个进程都在；浏览器访问 `http://localhost:5173`。如果访问 8787 看到空白，说明还没执行 `npm run build`。

## 本切片未包含

- **可玩的故事**：对话式开局、AI 主持人、会话状态、用户角色与实时影响（方向与分期见 `docs/roadmap.md`）
- 多用户联机、语音房与云端同步
- 长上下文记忆、分块索引与检索
- 防抄袭、相似度检测、引用溯源
- 多标签页、全文搜索、历史版本差异对比
- 崩溃后的草稿恢复
- Tauri / Electron 打包与安装包分发

## 下一步

1. **卡片闭环继续减步骤**：角色/状态语义、卡片合并与重命名、从正文批量抽卡；先把「建卡 → 用卡」变成一条不需要教程的路。
2. **对话式开局**：3–5 轮问答生成 playbook 草稿（世界 / 角色 / 场景 / 线索 / 结局），每个产物先预览再接受落盘。
3. **单局可玩**：AI 主持人 + 会话状态 + 用户角色 + 回滚，先跑通一局 20–30 分钟的剧本杀。
4. **定制层**：`studio/packs/`、Prompt 模板、卡片字段扩展；换题材只换文件，不改代码。
5. 记忆层：正文分块与检索，为长文提供相关上下文，而不是简单的前后 2000 字截断。
6. 校对层：查重与引用检查，先做本地相似段落提示，再考虑外部检索。
7. 壳层：在 Web 版本稳定后，用 Electron 或 Tauri 加载本地服务，保持现有 API 与路径不变。
