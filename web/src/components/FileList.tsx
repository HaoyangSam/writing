import { useRef, useState } from 'react'
import type { FileMeta } from '../api/client'

interface FileListProps {
  files: FileMeta[]
  activeFile: string | null
  loading: boolean
  onSelect: (name: string) => void
  onCreate: () => void
  /** 改名是语义动作：父级负责调接口、迁移卡片关联；失败返回 false，这里保留输入框 */
  onRename: (from: string, to: string) => Promise<boolean>
  /** 删除同样是语义动作：父级负责确认、软删与清空当前编辑器 */
  onDelete: (name: string) => void
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export function FileList({ files, activeFile, loading, onSelect, onCreate, onRename, onDelete }: FileListProps) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  /** 回车提交时 blur 会跟着触发，用这个标记把「提交」和「点别处放弃」分开 */
  const settlingRef = useRef(false)

  const start = (name: string) => {
    setRenaming(name)
    setDraft(name.replace(/\.md$/i, ''))
  }

  const cancel = () => {
    if (settlingRef.current) return
    setRenaming(null)
    setDraft('')
  }

  const commit = async (from: string) => {
    const next = draft.trim()
    const fromStem = from.replace(/\.md$/i, '')
    if (!next || next === fromStem) {
      setRenaming(null)
      return
    }

    settlingRef.current = true
    try {
      const ok = await onRename(from, /\.md$/i.test(next) ? next : `${next}.md`)
      if (ok) {
        setRenaming(null)
        setDraft('')
      }
    } finally {
      settlingRef.current = false
    }
  }

  return (
    <div className="file-pane">
      <div className="subbar">
        <span className="subbar-label">{loading ? '读取中…' : `${files.length} 个文件`}</span>
        <button className="btn tiny" onClick={onCreate} disabled={loading}>
          新建
        </button>
      </div>
      <div className="file-list">
        {files.map((file) => (
          <div key={file.name} className="file-row">
            {renaming === file.name ? (
              <input
                className="file-rename-input"
                value={draft}
                autoFocus
                spellCheck={false}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={cancel}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void commit(file.name)
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    settlingRef.current = false
                    setRenaming(null)
                  }
                }}
              />
            ) : (
              <>
                <button
                  className={`file-item${file.name === activeFile ? ' active' : ''}`}
                  onClick={() => onSelect(file.name)}
                  title={file.name}
                >
                  <span className="file-name">{file.name}</span>
                  <span className="file-meta">
                    {formatSize(file.size)} · {formatTime(file.mtime)}
                  </span>
                </button>
                <button
                  className="file-rename"
                  title="改名（卡片里的章节关联会一起迁移）"
                  disabled={loading}
                  onClick={(event) => {
                    event.stopPropagation()
                    start(file.name)
                  }}
                >
                  ✎
                </button>
                <button
                  className="file-delete"
                  title="删除（移进 workspace/.trash/，卡片里的章节关联会一并摘掉）"
                  disabled={loading}
                  onClick={(event) => {
                    event.stopPropagation()
                    onDelete(file.name)
                  }}
                >
                  删
                </button>
              </>
            )}
          </div>
        ))}
        {files.length === 0 && <div className="empty">workspace/ 里还没有 .md 文件</div>}
      </div>
    </div>
  )
}
