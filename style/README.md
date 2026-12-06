# style（当前激活副本）

- `style.md`：当前生效的风格分析（含硬护栏）
- `examples.md`：当前生效的逐字示例
- `baseline.json`：防漂移锚点（平均句长、对白比例），可提交

不要长期直接编辑本目录。把各套文风放在 `style-profiles/<profile>/`，切换时覆盖这里。生成命令：

```powershell
npm run extract:style
npm run extract:style:examples
```

本目录下的 `style.md`、`examples.md` 含原文摘录，默认不进入 Git；`baseline.json` 已单独放行。
