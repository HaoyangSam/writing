import { useEffect, useMemo, useRef, useState } from 'react'
import type { OutlineChapter } from '../api/client'

interface OutlineTreeProps {
  chapters: OutlineChapter[]
  activeFile: string | null
  loading: boolean
  error: string | null
  /** 当前这一栏是否可见。隐藏时滚动无效，切回来要补一次定位。 */
  visible: boolean
  onRefresh: () => void
  onOpenChapter: (file: string) => void
  onJump: (file: string, line: number) => void
  /** 每章关联的卡片数；0 或缺失就不显示徽标 */
  cardCounts: Map<string, number>
  /** 卡片流当前过滤到哪一章 */
  filteredChapter: string | null
  /** 点关联计数：在卡片流里只看这一章 */
  onFilterCards: (file: string) => void
}

function formatWords(words: number): string {
  if (words >= 10000) return `${(words / 10000).toFixed(1)} 万`
  return String(words)
}

/**
 * 大纲树：读的是 workspace/ 里已有正文的标题结构，不是第二份大纲文件。
 *
 * 语义分三层：
 *   箭头 —— 只展开/折叠，不动编辑器；
 *   章节名 —— 打开这一章；
 *   标题项 —— 跳到该行。
 * 鼠标点击只有一种结果，避免“点一下到底跳不跳”的歧义。
 */
export function OutlineTree({
  chapters,
  activeFile,
  loading,
  error,
  visible,
  onRefresh,
  onOpenChapter,
  onJump,
  cardCounts,
  filteredChapter,
  onFilterCards,
}: OutlineTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const rowRefs = useRef(new Map<string, HTMLDivElement>())

  // 打开新文件时自动展开它所在的章节，省一次点击
  useEffect(() => {
    if (!activeFile) return
    setExpanded((prev) => {
      if (prev.has(activeFile)) return prev
      const next = new Set(prev)
      next.add(activeFile)
      return next
    })
  }, [activeFile])

  // 章节一多（几十上百章），当前章很可能在视口外。
  // 依赖里带 visible：栏隐藏时 scrollIntoView 不生效，切回来要再定位一次。
  useEffect(() => {
    if (!visible || !activeFile) return
    rowRefs.current.get(activeFile)?.scrollIntoView({ block: 'nearest' })
  }, [visible, activeFile, chapters])

  const totalWords = useMemo(() => chapters.reduce((sum, item) => sum + item.words, 0), [chapters])

  const toggle = (file: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(file)) next.delete(file)
      else next.add(file)
      return next
    })
  }

  return (
    <div className="outline-pane">
      <div className="subbar">
        <span className="subbar-label">
          {chapters.length} 章 · {formatWords(totalWords)} 字
        </span>
        <button className="btn tiny ghost" onClick={onRefresh} disabled={loading} title="重新扫描正文标题">
          {loading ? '刷新中' : '刷新'}
        </button>
      </div>

      {error && <div className="alert error compact">{error}</div>}

      <div className="outline-list">
        {chapters.map((chapter) => {
          const open = expanded.has(chapter.file)
          const active = chapter.file === activeFile
          const hasChildren = chapter.headings.length > 0
          return (
            <div
              key={chapter.file}
              className={active ? 'outline-chapter active' : 'outline-chapter'}
              ref={(node) => {
                if (node) rowRefs.current.set(chapter.file, node)
                else rowRefs.current.delete(chapter.file)
              }}
            >
              <div className="outline-row">
                <button
                  className="outline-toggle"
                  onClick={() => toggle(chapter.file)}
                  disabled={!hasChildren}
                  aria-label={open ? '折叠' : '展开'}
                  aria-expanded={open}
                >
                  {hasChildren ? (open ? '▾' : '▸') : '·'}
                </button>
                <button className="outline-open" onClick={() => onOpenChapter(chapter.file)} title={chapter.file}>
                  <span className="outline-name">{chapter.title}</span>
                  <span className="outline-words">{formatWords(chapter.words)}</span>
                </button>

                {/* 关联计数：只是个入口，点它不打开章节，而是把卡片流切到这一章 */}
                {(cardCounts.get(chapter.file) ?? 0) > 0 && (
                  <button
                    className={
                      filteredChapter === chapter.file
                        ? 'outline-card-count active'
                        : 'outline-card-count'
                    }
                    onClick={() => onFilterCards(chapter.file)}
                    title={`本章关联 ${cardCounts.get(chapter.file)} 张卡片 · 点开在卡片流里只看它们`}
                  >
                    {cardCounts.get(chapter.file)}
                  </button>
                )}
              </div>

              {open && hasChildren && (
                <div className="outline-children">
                  {chapter.headings.map((heading) => (
                    <button
                      key={`${heading.line}-${heading.level}`}
                      className="outline-item"
                      style={{ paddingLeft: 10 + (heading.level - 1) * 9 }}
                      onClick={() => onJump(chapter.file, heading.line)}
                      title={`第 ${heading.line} 行 · ${heading.text}`}
                    >
                      <span className="outline-level">H{heading.level}</span>
                      <span className="outline-item-text">{heading.text}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}

        {chapters.length === 0 && !loading && (
          <div className="side-empty">
            <div className="side-empty-title">还没有可列的大纲</div>
            <p>大纲直接从正文的标题生成。在 workspace/ 里写一个带 # 标题的 .md，这里就会出现章节。</p>
          </div>
        )}
      </div>
    </div>
  )
}
