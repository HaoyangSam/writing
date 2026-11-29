# HANDOFF — 自包含恢复包

**给三天后的我：**
1. **停在哪**：S6-T1（两条首现提示）已写完并提交，T2（三步巡游）没动。
2. **为什么停**：等主理人真机验收 T1；本轮任务到交付为止，不擅自开新阶段。
3. **回来第一件事**：按第 10 节验收 T1；他点头后再开第 7 节的 T2。

---

## 1. 版本与时间

- 基线版本：`v0.9-beta`（指向 `f2f0571`）；T1 是其后的一个提交，**未打新 tag**
- 最后更新：2026-11-29
- 预计暂停：约 3 天

## 2. 现场快照（2026-11-29 实测）

- 分支 `main`；HEAD = 本次 T1 提交（`git log -1` 核对提交信息 `feat(onboarding): 两条首现提示…`）
- 未提交变更：无（提交后 `git status` 应为干净）
- 测试：
  - `tsx .tmp/s6-hints-ssr.ts` → **21 通过 / 0 失败**
  - `tsc -p web/tsconfig.json --noEmit` → exit 0
  - `vite build`（在 `web/` 下）→ 3.34s 成功，仅 chunk >500KB 警告

## 3. 目标与验收

- 已交付：T1 两条"首现提示"，各只教一次，`localStorage` 记 `writing.hint.<id> = 'done'`。
- 下一目标：T2 三步巡游（载入沙盒 → 选中生成 → 接受写入），**不遮罩、事件驱动**。
- T2 验收：清空 `workspace` 打开能三步内完成一次「改写并接受」；引导只出现一次；专注模式下自动暂停。

## 4. 已完成 / 进行中 / 阻塞

- 已完成：S0–S5.2、S4.5、S6 的 T0（文案减法）+ T3（`?` 快捷键面板）+ **T1（本次）**。
- 进行中：无。
- 阻塞：无。
- 待用户反馈：T1 真机观感；S4 十条验收；S5.1 红色删除线密度。

## 5. 关键约束（违反即回滚）

- 纯 Web：Node/Express + Vite/React + CodeMirror 6。禁止 Rust/MSVC/Android SDK/全局 npm/原生模块。
- AI 层不碰 `fs` 写；落盘只能由人点「接受并写入」。
- 只监听 `127.0.0.1`；`.env` 不读不打印不提交。
- 私有数据全部 gitignore：`workspace/`、`studio/cards/*.md`、`studio/jobs|.inbox|reports`。
- 禁止 `git add -A`，只 add 明确文件。
- 卡片注入只送 `summary`；设定块紧贴正文放用户消息开头（缓存命中 86.8%）。

## 6. 文件地图

| 路径 | 作用 | 状态 | 注意 |
|---|---|---|---|
| `web/src/onboarding/hints.ts` | T1 提示的唯一读写口 | 本次新增 | 两个纯函数 `shouldHintChatCapture` / `shouldHintPickCards` 是可测点；无 `localStorage` 一律按未读 |
| `web/src/components/ChatPanel.tsx` | 探讨区；首条回答下灰字 | 已改 | `submitCapture` 成功后 `markHintDone('chatCapture')` |
| `web/src/components/CopilotPanel.tsx` | 候选区；提示条内灰字 | 已改 | 只在 `selectedCards.length === 0` 时出 |
| `web/src/App.tsx` | 状态中枢 | 已改 | `createCard` / `submitCardForm` 新建分支 / `duplicateCard` 成功后 `markHintDone('chatCapture')`；`pickChapterCards` 与 `toggleCard` 加卡后 `markHintDone('pickCards')` |
| `web/src/styles.css` | 样式 | 已改 | 末尾 `.onboard-hint` 只做 opacity 淡入；`.chapter-hint` 加了 `flex-wrap` |
| `docs/onboarding.md` | S6 设计稿 | 已改 | T1 已改为「全部勾上」口径；差异图例顺延 |
| `web/src/onboarding/shortcuts.ts` / `ShortcutsDialog.tsx` | T3 快捷键 | 完成 | T2 要在面板里加「重看引导」 |

## 7. TODO 第一项（T2）

1. 新建 `web/src/onboarding/steps.ts`：三步 id / 锚点（空态「一键载入演示沙盒」按钮、`.cm-editor`、「接受并写入」按钮）/ 文案 / `when()`。
2. 新建 `useTour.ts`：`idle → running → done | skipped`，持久化 `writing.tour.v1`，模块内 emitter 收 4 个事件：`demo-loaded` / `generated` / `accepted` / `card-saved`。
3. 新建 `Tour.tsx`：绝对定位高亮环（`box-shadow: 0 0 0 9999px rgba(0,0,0,.28)`，`pointer-events:none`），**不加遮罩层**；`ResizeObserver` + `scroll` 重算矩形；专注模式下暂停。
4. `ShortcutsDialog` 增加「重看引导」（清 `writing.tour.v1` 并重启）。

验证：`tsc -p web` exit 0；新增 `.tmp/s6-tour-ssr.ts` 断言三步文案与 `when()` 跳过；真机清空 `workspace` 走一遍。

## 8. 恢复命令

```powershell
cd C:\Users\admin\Documents\writing
npm run dev:server    # 127.0.0.1:8787
npm run dev:web       # 必须用 localhost:5173 打开
.\node_modules\.bin\tsc.cmd -p C:\Users\admin\Documents\writing\web\tsconfig.json --noEmit
.\node_modules\.bin\tsc.cmd -p C:\Users\admin\Documents\writing\server\tsconfig.json --noEmit
.\node_modules\.bin\tsx.cmd .tmp\s6-hints-ssr.ts
# 构建：先 cd web，再 ..\node_modules\.bin\vite.cmd build
```

## 9. 已知坑 / UNKNOWN

- PowerShell 发中文请求体必须用 Node `fetch`；`curl.exe --data` 会按 GBK 乱码。
- `git` 不在 PATH：用 `C:\Program Files\Git\cmd\git.exe`，并带 `-c core.safecrlf=false`。
- `tsx` 直跑 `.tsx` 会报 `React is not defined`；组件测试须 `vite createServer({ middlewareMode:true, hmr:false })` + `ssrLoadModule`。
- `max_tokens` 是"思考 + 回答"共用额度；正文 0 字且思考 >0 报 `THINKING_EXHAUSTED`。
- UNKNOWN：代理是否长期可用（曾报 `github.com:443` 失败，切网络后成功）。
- `.gitignore` 的 `Claude*`：2026-11-29 核查已不存在，无需再处理。

## 10. 恢复验证清单

- [ ] `git status` 干净；`git log -1` 是 T1 提交
- [ ] `tsx .tmp/s6-hints-ssr.ts` → 21/21
- [ ] 两端 `tsc` exit 0
- [ ] 清掉 `writing.hint.*` 后：首条回答下出现灰字；存一张卡后消失，刷新不复现
- [ ] 本章有卡未勾时提示条出现「这章写到的人，可以全部勾上」；点过一次后不复现
- [ ] 界面搜不到「推演舱」「注入」
