import { SHORTCUTS } from './shortcuts'

/**
 * 快捷键面板：纯前端、无依赖、无状态。
 * 只负责"列出来"，不认识任何业务——按键监听在 App 里，避免这个组件碰全局事件。
 */
interface ShortcutsDialogProps {
  onClose: () => void
  /** 重置引导与首现提示；不传则不显示入口 */
  onRestartTour?: () => void
}

export function ShortcutsDialog({ onClose, onRestartTour }: ShortcutsDialogProps) {
  return (
    <div
      className="shortcuts-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="shortcuts-card" role="dialog" aria-modal="true" aria-label="快捷键">
        <div className="shortcuts-head">
          <span>快捷键</span>
          <button type="button" className="shortcuts-close" onClick={onClose}>
            Esc
          </button>
        </div>

        <div className="shortcuts-grid">
          {SHORTCUTS.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <h4>{group.title}</h4>
              {group.items.map((item) => (
                <div key={item.label} className="shortcut-row">
                  <span className="shortcut-keys">
                    {item.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </span>
                  <span className="shortcut-label">{item.label}</span>
                </div>
              ))}
            </section>
          ))}
        </div>

        <div className="shortcuts-foot">
          <span>
            输入框或正文里按 <kbd>?</kbd> 不会弹出这张表——那是你正在写的问号。
          </span>
          {onRestartTour && (
            <button type="button" className="shortcuts-restart" onClick={onRestartTour}>
              重看新手引导
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
