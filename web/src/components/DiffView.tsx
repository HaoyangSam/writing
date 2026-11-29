import { memo } from 'react'
import type { DiffResult } from '../diff'

interface DiffViewProps {
  result: DiffResult
}

/**
 * 差异只读视图。
 *
 * 用 <pre> + span 而不是 CodeMirror：这里不需要编辑、不需要行号、不需要语法高亮，
 * 只需要「按原文换行排出来」，用最轻的方式渲染，生成完切换时不会有编辑器初始化的顿挫。
 */
export const DiffView = memo(function DiffView({ result }: DiffViewProps) {
  return (
    <pre className="diff-view">
      {result.segments.map((segment, index) =>
        segment.kind === 'equal' ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <span key={index} className={segment.kind === 'insert' ? 'diff-ins' : 'diff-del'}>
            {segment.text}
          </span>
        ),
      )}
    </pre>
  )
})
