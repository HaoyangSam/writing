import { useEffect } from 'react'
import type { HistoryEntry } from '../api/client'

export interface HistoryPreview {
  entry: HistoryEntry
  content: string
}

interface HistoryPanelProps {
  fileName: string
  snapshots: HistoryEntry[]
  loading: boolean
  error: string | null
  preview: HistoryPreview | null
  previewLoading: boolean
  restoring: boolean
  saving: boolean
  dirty: boolean
  onClose: () => void
  onSelect: (entry: HistoryEntry) => void
  onClosePreview: () => void
  onRestore: () => void
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function HistoryPanel(props: HistoryPanelProps) {
  const {
    fileName,
    snapshots,
    loading,
    error,
    preview,
    previewLoading,
    restoring,
    saving,
    dirty,
    onClose,
    onSelect,
    onClosePreview,
    onRestore,
  } = props

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (preview) onClosePreview()
      else onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [preview, onClose, onClosePreview])

  return (
    <>
      <div className="history-backdrop" onClick={onClose} aria-hidden="true" />

      <aside className="history-drawer" role="dialog" aria-modal="true" aria-label="历史版本">
        <header className="history-head">
          <div className="history-head-text">
            <div className="history-title">历史版本</div>
            <div className="history-file" title={fileName}>
              {fileName}
            </div>
          </div>
          <button className="history-close" onClick={onClose} aria-label="关闭历史版本">
            ×
          </button>
        </header>

        {loading && <div className="history-state">正在读取历史版本…</div>}
        {!loading && error && <div className="alert error">{error}</div>}
        {previewLoading && <div className="history-state">正在读取快照预览…</div>}

        {!loading && !error && snapshots.length === 0 && (
          <div className="empty">
            还没有历史版本。
            <br />
            每次保存或接受写入前，后端会自动备份当前内容。
          </div>
        )}

        <div className="history-list">
          {snapshots.map((entry) => (
            <button
              key={entry.snapshot}
              type="button"
              className={`history-item${preview?.entry.snapshot === entry.snapshot ? ' active' : ''}`}
              onClick={() => onSelect(entry)}
              disabled={restoring || previewLoading}
            >
              <span className="history-time">{formatTime(entry.mtime)}</span>
              <span className="history-size">{formatSize(entry.size)}</span>
            </button>
          ))}
        </div>

        <footer className="history-foot">
          每次保存或接受写入前自动快照；每个文件保留最近 30 个版本。
        </footer>
      </aside>

      {preview && (
        <div className="history-modal-backdrop" onClick={onClosePreview}>
          <div
            className="history-modal"
            role="dialog"
            aria-modal="true"
            aria-label="历史版本预览"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="history-modal-head">
              <div className="history-head-text">
                <div className="history-title">历史版本预览</div>
                <div className="history-modal-meta">
                  {formatTime(preview.entry.mtime)} · {formatSize(preview.entry.size)}
                </div>
              </div>
              <button className="history-close" onClick={onClosePreview} aria-label="关闭预览">
                ×
              </button>
            </header>

            {error && <div className="alert error history-modal-alert">{error}</div>}
            {dirty && (
              <div className="alert warn history-modal-alert">
                当前编辑器有未保存修改。请先按 Ctrl+S 保存，恢复按钮才会启用。
              </div>
            )}
            {!dirty && (
              <div className="history-note">
                恢复前，后端会先把当前磁盘版本再备份一次；未保存的编辑器内容不在备份范围内。
              </div>
            )}

            <pre className="history-preview-text">{preview.content || '（空内容）'}</pre>

            <footer className="history-modal-foot">
              <button className="btn ghost" onClick={onClosePreview} disabled={restoring}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={onRestore}
                disabled={dirty || restoring || previewLoading || saving}
                title={
                  saving
                    ? '正在保存当前文件，请稍候'
                    : dirty
                      ? '请先 Ctrl+S 保存当前修改'
                      : undefined
                }
              >
                {restoring ? '恢复中…' : '恢复到此版本'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  )
}
