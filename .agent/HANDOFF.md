# HANDOFF — 自包含恢复包

**给三天后的我：**
1. **停在哪**：S6 引导的 T1（两条首现提示）一行代码都没写，产品代码停在已推送的 `v0.9-beta`。
2. **为什么停**：本轮切换为交接封存模式，只允许产出 `.agent/` 恢复包，不允许继续改产品代码。
3. **回来第一件事**：按第 7 节新建 `web/src/onboarding/hints.ts`，再接 ChatPanel 与 CopilotPanel 两处渲染。

---

## 1. 版本与时间

- 版本：`v0.9-beta`（annotated tag，指向 `f2f0571`）
- 最后更新：2026-11-29
- 预计暂停：约 3 天

## 2. 现场快照（2026-11-29 实测）

- 分支 `main`，与 `origin/main` 同步（此前 24 个提交已成功推送，网络问题解决后完成）
- HEAD：`f2f0571 feat(onboarding): 快捷键面板 + 界面去黑话，保存按钮只在脏时出现（S6 T0/T3）`
- 未提交变更：无（本包自身会产生 1 个提交）
- 最近测试：
  - `tsc -p web/tsconfig.json --noEmit` → exit 0
  - `tsc -p server/tsconfig.json --noEmit` → exit 0
  - `tsx .tmp/s6-shortcuts-ssr.ts` → 6 通过 / 0 失败
  - `vite build`（在 `web/` 下）→ 3.43s 成功，仅 chunk >500KB 警告（已知未处理）

## 3. 目标与验收

目标：S6-T1 两条首现提示，只在"正好需要"的那一秒出现，且只出现一次。

验收：
1. 首条 AI 回答下方出现灰字「选中其中一句 → 存为卡片」；成功存卡一次后永久消失。
2. 有本章卡但一张未勾选时出现「这章写到的人，可以全部勾上」；点过一次「全部勾上」后永久消失，之后取消勾选也不再复现。
3. 刷新后两条都不再出现；界面搜不到「推演舱」「注入」。

## 4. 已完成 / 进行中 / 阻塞

- 已完成：S0 三栏、S1 卡片流、S2/2.5/2.6 卡片 CRUD 与大纲、S3 探讨、S4 推演舱 v1、S4.5 V4.1 思考、S5.1 差异审校、S5.2 划词存卡、S6 T0 文案减法 + T3 快捷键面板；`v0.9-beta` 已上云。
- 进行中：S6-T1（0 行）。
- 阻塞：无。
- 待用户反馈：S4 十条验收、S5.1 红色删除线观感、三条降噪建议（模式名两处重复 / 卡片动作收进「⋯」/ 状态栏缓存指标降级）。

## 5. 关键约束与禁止

- 纯 Web：Node/Express + Vite/React + CodeMirror 6。禁止 Rust、MSVC、Android SDK、全局 npm、原生模块。
- AI 层不碰 `fs` 写函数；落盘只能由人点「接受并写入」。
- 后端只绑 `127.0.0.1`；`.env` 不读、不打印、不提交。
- 私有数据全部 gitignore：`workspace/`、`studio/cards/*.md`、`studio/jobs|.inbox|reports`。
- 禁止 `git add -A`，只 add 明确文件。
- 卡片注入只送 `summary`；设定块紧贴正文放在用户消息开头（缓存命中 86.8%）。

## 6. 文件地图

| 路径 | 作用 | 状态 | 注意 |
|---|---|---|---|
| `docs/onboarding.md` | S6 设计稿（T0–T3、状态机、成本） | 已提交 | §2 的 T1 第二条写「红删绿增」，与本轮口径「全部勾上」不同，以本轮为准 |
| `web/src/onboarding/shortcuts.ts` | 快捷键唯一数据源 | 完成 | 不要写 Tab 缩进，`basicSetup` 未绑 |
| `web/src/onboarding/ShortcutsDialog.tsx` | `?` 唤出的弹窗 | 完成 | 纯展示，无状态 |
| `web/src/App.tsx` | 前端状态中枢 | 稳定 | `createCard` 905、`submitCardForm` 960、两条成功分支 977/1005、`CardForm` 1764 |
| `web/src/components/ChatPanel.tsx` | 探讨区 + 划词存卡 | 稳定 | `onCardSaved` 26、`chat-capture-chip` 638 |
| `web/src/components/CopilotPanel.tsx` | 章节卡提示 | 稳定 | 「全部勾上」251–269，`onPickChapterCards` |
| `web/src/styles.css` | 全部样式 | 稳定 | 末尾是 `.shortcuts-*`，新样式追加在末尾 |

## 7. TODO 第一项

新建 `web/src/onboarding/hints.ts`（约 30 行）：

- `HINT_KEYS = { chatCapture: 'writing.hint.chatCapture', pickCards: 'writing.hint.pickCards' }`
- `isHintDone(id)` / `markHintDone(id)`，读写 localStorage；必须 `typeof localStorage !== 'undefined'` 兜底，否则 SSR 崩。

接线：
1. `ChatPanel`：首条 assistant 消息且 `!isHintDone('chatCapture')` 时，在气泡下渲染一行灰字；`App.submitCardForm` 的两条成功分支后调用 `markHintDone('chatCapture')`。
2. `CopilotPanel`：`chapterHint && selectedCards.length === 0 && !isHintDone('pickCards')` 时，在按钮旁渲染灰字；点「全部勾上」后 `markHintDone('pickCards')`。

验证：`tsc -p web` exit 0；新增 `.tmp/s6-hints-ssr.ts` 断言两条文案与显隐；真机走一遍"首答 → 存卡 → 刷新"。

## 8. 恢复命令

```powershell
cd C:\Users\admin\Documents\writing
npm run dev:server    # 127.0.0.1:8787
npm run dev:web       # 必须用 localhost:5173 打开
.\node_modules\.bin\tsc.cmd -p C:\Users\admin\Documents\writing\web\tsconfig.json --noEmit
.\node_modules\.bin\tsc.cmd -p C:\Users\admin\Documents\writing\server\tsconfig.json --noEmit
.\node_modules\.bin\tsx.cmd .tmp\s6-shortcuts-ssr.ts
# 构建：先 cd web，再 ..\node_modules\.bin\vite.cmd build
```

## 9. 已知坑 / UNKNOWN

- PowerShell 发中文请求体必须用 Node `fetch`；`curl.exe --data` 会按 GBK 乱码。
- `git` 不在工具 PATH：用 `C:\Program Files\Git\cmd\git.exe`，并带 `-c core.safecrlf=false`。
- `tsx` 直跑 `.tsx` 走 classic runtime 报 `React is not defined`；组件测试须 `vite createServer({ middlewareMode:true, hmr:false })` + `ssrLoadModule`。
- `max_tokens` 是"思考 + 回答"共用额度；正文 0 字且思考 >0 时报 `THINKING_EXHAUSTED`。
- UNKNOWN：代理是否长期可用（曾报 `github.com:443` 连接失败，切网络后成功）。
- UNKNOWN：`.gitignore` 中裸 `Claude*` 是否该清（可能误伤同名文件）。

## 10. 恢复验证清单

- [ ] `git status` 干净，HEAD 含本包提交
- [ ] 两端 `tsc` 均 exit 0
- [ ] `.tmp/s6-shortcuts-ssr.ts` 6/6
- [ ] `localhost:5173` 按 `?` 弹面板，`Esc` 可关
- [ ] 界面搜不到「推演舱」「注入」
- [ ] 按第 7 节接线后，首条回答能看到灰字，存卡后消失且刷新不复现
