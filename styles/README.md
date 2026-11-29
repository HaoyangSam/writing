# styles（多套文风源文件）

每个子目录是一套文风：

```text
styles/
  suspense/
    style.md
    examples.md
  scifi/
    style.md
    examples.md
```

## 切换

在项目根执行（把 `scifi` 换成目标目录名）：

```powershell
Copy-Item styles\scifi\style.md style\style.md -Force
Copy-Item styles\scifi\examples.md style\examples.md -Force
```

切换后不需要重启后端，`style/` 的 mtime 变化会自动触发重载。可访问 `http://127.0.0.1:8787/api/style` 确认内容已换。

## 生成新 profile

```powershell
# 分析正文（把 samples\scifi-source.txt 换成你的样本）
node scripts/call-ai-extract.cjs --source samples\scifi-source.txt --out styles\scifi\style.md

# 只重挑示例（每篇各一段）
node scripts/call-ai-extract.cjs --examples-only --per-piece --source samples\scifi-source.txt --out styles\scifi\examples.md
```

本目录含原文摘录，默认不进入 Git；只保留本 README。需要备份时请单独加密保存。
