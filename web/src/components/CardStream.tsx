export function CardStream() {
  return (
    <div className="side-empty">
      <div className="side-empty-title">卡片流还没有数据源</div>
      <p>
        它要读 <code>studio/cards/</code> 下的 front-matter（人物、场景、设定）。
        该目录与解析都还没落地，现在放任何假数据都会让这一栏变成装饰品。
      </p>
      <p>下一步先定卡片格式，再决定它在这里平铺还是分组。</p>
    </div>
  )
}
