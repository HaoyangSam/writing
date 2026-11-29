import { useEffect, useRef } from 'react'

interface CandidatePanelProps {
  hasSelection: boolean
  selectionLength: number
  instruction: string
  onInstructionChange: (value: string) => void
  candidate: string
  generating: boolean
  error: string | null
  truncated: boolean
  hasApiKey: boolean | null
  busy: boolean
  canAccept: boolean
  onGenerate: () => void
  onStop: () => void
  onAccept: () => void
  onDiscard: () => void
}

export function CandidatePanel({
  hasSelection,
  selectionLength,
  instruction,
  onInstructionChange,
  candidate,
  generating,
  error,
  truncated,
  hasApiKey,
  busy,
  canAccept,
  onGenerate,
  onStop,
  onAccept,
  onDiscard,
}: CandidatePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null)

  // delta 是任意粒度分块，这里只做纯文本追加，并保持贴底
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [candidate])

  return (
    <aside className="pane pane-right">
      <div className="panel-head">
        <span className="panel-title">AI 候选区</span>
        <span className="badge">{hasSelection ? `已选中 ${selectionLength} 字` : '未选中'}</span>
      </div>

      <div className="instr-box">
        <textarea
          className="instr-input"
          rows={2}
          value={instruction}
          onChange={(event) => onInstructionChange(event.target.value)}
          placeholder="指令（可选）：例如「改得更克制，保留原意」"
          spellCheck={false}
        />
      </div>

      <div className="candidate-actions">
        {generating ? (
          <button className="btn danger" onClick={onStop}>
            停止生成
          </button>
        ) : (
          <button
            className="btn primary"
            onClick={onGenerate}
            disabled={!hasSelection || hasApiKey === false || busy}
          >
            生成
          </button>
        )}
      </div>

      {hasApiKey === false && (
        <div className="alert warn">后端未检测到 API Key，请在 server/.env 填写后重启。</div>
      )}
      {error && <div className="alert error">{error}</div>}
      {truncated && (
        <div className="alert error">
          生成中断：模型达到长度上限，候选内容可能不完整。可检查后接受，或重新生成。
        </div>
      )}

      <div className="candidate-body" ref={scrollRef}>
        {candidate ? (
          <div className="candidate-text">{candidate}</div>
        ) : (
          <div className="empty">
            生成的内容只会出现在这里。
            <br />
            点「接受并写入」才会保存到 md 文件。
          </div>
        )}
      </div>

      <div className="candidate-foot">
        <button className="btn ghost" onClick={onDiscard} disabled={!candidate || generating}>
          丢弃
        </button>
        <button className="btn primary" onClick={onAccept} disabled={!canAccept}>
          接受并写入
        </button>
      </div>
    </aside>
  )
}
