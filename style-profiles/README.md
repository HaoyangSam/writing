# style-profiles（多套文风源文件）

每个子目录是一套文风：

```text
style-profiles/
  冷硬悬疑/
    style.md      # 语言特征说明
    examples.md   # 原文示例，只用于模仿语感
  轻快日常/
    style.md
    examples.md
```

两个文件至少要有一个非空；两个都空或目录不存在时，这套文风不会出现在下拉框里。

## 切换

顶栏的「文风」下拉框直接切换。后端把选择写进 `studio/style.json`，**下一次生成立刻生效**，不需要重启。

也可以用接口：

```powershell
# 查看可用文风
Invoke-RestMethod http://127.0.0.1:8787/api/style/profiles

# 切换（把 冷硬悬疑 换成目标目录名）
Invoke-RestMethod -Method Put http://127.0.0.1:8787/api/style/active `
  -ContentType 'application/json; charset=utf-8' `
  -Body '{"id":"冷硬悬疑"}'
```

## 优先级

1. 当前选中的 profile（`style-profiles/<id>/style.md` + `examples.md`）
2. `workspace/style.md`（人工覆盖）
3. `style/style.md` + `style/examples.md`（旧的自动提取结果）

下拉框里的「默认」使用第 2、3 层，保持老项目零配置可用。选中 profile 后不再读 `workspace/style.md`，避免「切换了却没生效」。

## 新建一套文风

复制任意一个目录，替换 `style.md` 与 `examples.md` 即可。也可以用脚本从自己的正文里提取：

```powershell
# 分析正文（把 samples\scifi-source.txt 换成你的样本）
node scripts/call-ai-extract.cjs --source samples\scifi-source.txt --out style-profiles\scifi\style.md

# 只重挑示例（每篇各一段）
node scripts/call-ai-extract.cjs --examples-only --per-piece --source samples\scifi-source.txt --out style-profiles\scifi\examples.md
```

本目录含原文摘录，默认不进入 Git；只保留本 README。需要备份时请单独加密保存。
