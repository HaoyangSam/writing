# 写作工作台 V3

本地优先的全品类 AI 写作工作台。正文是 `workspace/` 下的纯 Markdown 文件，AI 只产出候选内容，必须人工点「接受并写入」才会落盘。

当前是 V3.0 的第一个可运行切片（First Slice），只跑通一条最小链路：选文件 → 编辑 → 选中文字 → 流式生成 → 接受写回。风格 Skill、长上下文记忆、防抄袭检测都还没有做。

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
├─ server/
│  ├─ .env                    # API Key、端口、workspace 路径（不入库）
│  └─ src/
│     ├─ config.ts            # 环境变量解析、路径推导、回环绑定
│     ├─ index.ts             # Express 启动、静态托管、全局错误处理
│     ├─ routes/files.ts      # 文件列表/读取/新建/写回，唯一落盘入口
│     ├─ routes/ai.ts         # SSE 生成流，不含任何 fs 写能力
│     └─ services/deepseek.ts # SDK 封装、提示词拼装、错误归一化
├─ web/
│  ├─ vite.config.ts          # dev 代理，生产由后端同源托管
│  └─ src/
│     ├─ App.tsx              # 三栏布局、生成/接受状态机
│     ├─ api/client.ts        # 唯一 API 出口与 SSE 解析
│     └─ components/          # FileList / Editor / CandidatePanel
├─ .env.example               # 配置模板
└─ package.json               # workspaces 根
```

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
# 精读原文，生成 style/style.md（五项特征分析 + 2 段示例）
npm run extract:style

# 只重挑示例，每篇各一段，输出 style/examples.md
npm run extract:style:examples
```

注入读取顺序：

1. `workspace/style.md`：人工强制覆盖说明，优先级最高；该文件会出现在左栏文件列表里。
2. `style/style.md` + `style/examples.md`：自动提取结果。

多套文风（悬疑、科幻等）的目录规划与切换流程见 `styles/README.md`。

后端按文件 mtime 缓存，编辑上述文件后无需重启；`GET /api/style` 可预览实际注入的完整文本、字符数与来源。注入预算由 `STYLE_MAX_CHARS` 控制（默认 2500 字符），超出按段落边界截断。`style/` 目录缺失、文件为空或读取失败时静默回退到基础提示词，生成接口不会报错。

System Prompt 分四层，权重从高到低：基础约束 → 四维重构法则（原文剥离、视角代入、情绪降维、冲突裁决）→ 风格边界 → 风格文本。四维法则要求先提取事实骨架、再按目标视角重建，禁止同义词替换式改写；原文措辞与目标文风冲突时，无条件服从目标文风。情绪降维不等于删除：核心惊叹、恐惧、震动必须转成具体反应，人物的心理结果不得丢失。

`style/baseline.json` 只保留平均句长与对白比例两个锚点，用于未来的防漂移测试，不参与写作指导。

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
- [ ] 生成结果带有参考文风（短句节奏、具体动作、克制反讽），且不出现示例里的人名或整句照抄
- [ ] 临时把 `style` 目录改名后，`/api/style` 返回 `enabled: false`，生成仍能正常流式完成
- [ ] 浏览器 DevTools 的 Network 面板中，生成请求体不含 `sk-`，只有选区、上下文与指令
- [ ] `Get-NetTCPConnection -LocalPort 8787 -State Listen` 的 `LocalAddress` 为 `127.0.0.1`

## 接口约定

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康状态、模型名、是否已配置 Key、当前风格注入摘要 |
| GET | `/api/style` | 预览实际注入的风格文本、字符数、来源与预算 |
| GET | `/api/files` | 列出 `workspace/` 下的 `.md`，按 mtime 倒序 |
| POST | `/api/files` | 新建空白文档，body `{ "name": "标题.md" }` |
| GET | `/api/files/:name` | 读取，返回 `{ name, content, mtime }` |
| PUT | `/api/files/:name` | 整体覆盖写，body `{ "content": "..." }`，唯一落盘入口 |
| POST | `/api/ai/generate` | SSE 流式生成，body `{ selection, before, after, instruction, file }` |

SSE 帧格式：

```text
data: {"type":"delta","text":"阳"}

data: {"type":"done"}

data: {"type":"error","code":"INSUFFICIENT_BALANCE","message":"..."}
```

`delta` 的分块粒度不固定，前端必须做纯字符串拼接，不能插入空格或换行。服务端每 15 秒发一次 `: ping` 注释帧保活，前端解析时忽略非 `data:` 行。

常见错误码：

| 错误码 | HTTP / 通道 | 含义 |
| --- | --- | --- |
| `NO_API_KEY` | 503 | 后端未读到 Key |
| `INVALID_NAME` | 400 | 文件名不合法或试图越出 `workspace/` |
| `EMPTY_SELECTION` | 400 | 选区为空 |
| `SELECTION_TOO_LARGE` | 413 | 选区超过 20000 字符 |
| `CONTENT_TOO_LARGE` | 413 | 正文超过 5MB |
| `FILE_NOT_FOUND` | 404 | 文件不存在 |
| `FILE_EXISTS` | 409 | 新建时同名文件已存在 |
| `FILE_LOCKED` | 423 | 文件被其他程序占用 |
| `AUTH_FAILED` | SSE `error` | Key 无效 |
| `INSUFFICIENT_BALANCE` | SSE `error` | 账户余额不足 |
| `RATE_LIMITED` | SSE `error` | 触发限流 |
| `NETWORK_ERROR` | SSE `error` | 上游网络异常 |

## 设计红线

这六条是架构约束，不是建议。后续改动不得破坏：

1. **AI 不碰写盘。** `routes/ai.ts` 与 `services/deepseek.ts` 不 import 任何 `fs` 写函数；全项目只有 `PUT /api/files/:name` 能落盘，且只由前端「接受」按钮触发。
2. **只绑回环。** `config.host` 写死 `127.0.0.1`，不提供环境变量覆盖入口；未启用 CORS，避免任意网页调用本地接口。
3. **不自动保存。** 除「接受并写入」和手动 `Ctrl+S` 外，没有任何隐式写盘路径；关闭页面前请自行保存。
4. **文件名白名单。** 只接受 `workspace/` 下单层 `.md`；含路径分隔符、盘符、`..` 的一律 400，且 `resolve` 后再做一次相对路径逃逸检查。
5. **不伪造风格数据。** `style/` 下的分析、示例与锚点必须由 `scripts/call-ai-extract.cjs` / `scripts/analyze-style.cjs` 从真实原文生成，不得手写、编造；示例必须经原文逐字对齐校验后才可注入。
6. **不做系统级安装。** 不装 Rust、MSVC、Android SDK 或全局 npm 包；不运行 `cargo`、`node-gyp`、`cmake`。依赖需要编译就换方案。

## 数据与备份

- 正文只存在 `workspace/` 下的 `.md`，程序不维护数据库，也没有隐藏副本。
- 备份：复制 `workspace/` 目录即可；配置另存 `server/.env`。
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

- 风格 Skill 的样本提取、存储与注入
- 长上下文记忆、分块索引与检索
- 防抄袭、相似度检测、引用溯源
- 多标签页、全文搜索、版本历史与差异对比
- 崩溃后的草稿恢复
- Tauri / Electron 打包与安装包分发

## 下一步

1. 风格层：从用户提供的真实文本提取可复用的风格描述，落到独立的 Skill 文件，生成时按需注入。
2. 记忆层：正文分块与检索，为长文提供相关上下文，而不是简单的前后 2000 字截断。
3. 校对层：查重与引用检查，先做本地相似段落提示，再考虑外部检索。
4. 壳层：在 Web 版本稳定后，用 Electron 或 Tauri 加载本地服务，保持现有 API 与路径不变。
