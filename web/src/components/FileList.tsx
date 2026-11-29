import type { FileMeta } from '../api/client'

interface FileListProps {
  files: FileMeta[]
  activeFile: string | null
  loading: boolean
  onSelect: (name: string) => void
  onCreate: () => void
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

export function FileList({ files, activeFile, loading, onSelect, onCreate }: FileListProps) {
  return (
    <div className="file-pane">
      <div className="subbar">
        <span className="subbar-label">{files.length} 个文件</span>
        <button className="btn tiny" onClick={onCreate} disabled={loading}>
          新建
        </button>
      </div>
      <div className="file-list">
        {files.map((file) => (
          <button
            key={file.name}
            className={`file-item${file.name === activeFile ? ' active' : ''}`}
            onClick={() => onSelect(file.name)}
            title={file.name}
          >
            <span className="file-name">{file.name}</span>
            <span className="file-meta">
              {formatSize(file.size)} · {formatTime(file.mtime)}
            </span>
          </button>
        ))}
        {files.length === 0 && <div className="empty">workspace/ 里还没有 .md 文件</div>}
      </div>
    </div>
  )
}
