import { useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import type { InboxItem } from '../api/client'

interface InboxReaderProps {
  item: InboxItem | null
  content: string
  loading: boolean
  error: string | null
  archiving: boolean
  onArchive: () => void
  onClose: () => void
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`
}

/**
 * 报告阅读层。
 *
 * 刻意做成「只能看、只能归档」：不提供跳到正文改写、也不提供按报告自动改卡片。
 * 推演舱的价值是让人看见矛盾，不是替人做决定。
 */
export function InboxReader(props: InboxReaderProps) {
  const { item, onClose } = props

  useEffect(() => {
    if (!item) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 捕获阶段拦下：否则会顺手把专注模式也退了
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [item, onClose])

  if (!item) return null

  return (
    <div
      className="card-editor-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="card-editor report-reader" role="dialog" aria-modal="true" aria-label="推演报告">
        <div className="card-editor-head">
          <div>
            <div className="card-editor-title">推演报告 · {item.title || item.file}</div>
            <div className="card-editor-sub">
              {item.file || '未知章节'} · {formatWhen(item.generatedAt || item.mtime) || '时间未知'}
              {item.model ? ` · ${item.model}` : ''}
            </div>
          </div>
          <button type="button" className="btn tiny ghost" onClick={onClose} title="Esc 关闭">
            关闭
          </button>
        </div>

        <div className="card-editor-body">
          {props.loading ? (
            <div className="report-loading">读取中…</div>
          ) : props.error ? (
            <div className="inbox-error">{props.error}</div>
          ) : (
            <div className="markdown-body report-body">
              <ReactMarkdown>{props.content}</ReactMarkdown>
            </div>
          )}

          <div className="card-editor-note">
            这份报告只指出正文与卡片的矛盾，没有改动任何正文或卡片。看完可以归档留档，
            下次推演时拿来对照。
          </div>
        </div>

        <div className="card-editor-foot">
          <span className="report-cards">
            {item.cards.length > 0 ? `使用卡片：${item.cards.join('、')}` : '这张报告没有记录卡片'}
          </span>
          <button type="button" className="btn ghost" onClick={onClose} disabled={props.archiving}>
            先留着
          </button>
          <button
            type="button"
            className="btn"
            onClick={props.onArchive}
            disabled={props.archiving || props.loading || Boolean(props.error)}
            title="移入 studio/reports/ 留档；不删除"
          >
            {props.archiving ? '归档中…' : '移入 reports/ 归档'}
          </button>
        </div>
      </div>
    </div>
  )
}
