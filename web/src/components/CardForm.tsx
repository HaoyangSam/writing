import { useEffect, useRef, useState } from 'react'
import { CARD_ROLE_FALLBACK, CARD_ROLE_PRESETS, type CardRecord } from '../api/client'

export interface CardDraft {
  name: string
  role: string
  summary: string
  status: string
  body: string
}

interface CardFormProps {
  /** null = 关闭；'create' = 新建；CardRecord = 编辑这一张 */
  target: 'create' | CardRecord | null
  busy: boolean
  error: string | null
  onSubmit: (draft: CardDraft) => void
  /** 另存为新卡：前端唯一的「改名」路径——文件名是实体 ID，不跟着名字跑 */
  onDuplicate: (draft: CardDraft) => void
  onClose: () => void
}

const EMPTY: CardDraft = { name: '', role: CARD_ROLE_PRESETS[0], summary: '', status: '', body: '' }

const MAX_NAME = 40
const MAX_SUMMARY = 600

function toDraft(card: CardRecord | null): CardDraft {
  if (!card) return { ...EMPTY }
  return {
    name: card.name,
    role: card.role,
    summary: card.summary,
    status: card.status,
    body: card.body,
  }
}

/**
 * 卡片编辑器：覆盖层，不是内联。
 *
 * 232px 的左栏放不下一份能写正传的编辑器，硬塞进去只会把列表挤死。
 * 覆盖层还能顺手兼容专注模式——它是 position:fixed，和栏宽无关。
 *
 * 初值靠父层传的 key 重挂载来灌，不靠 effect 回写：
 * 列表刷新会换掉 CardRecord 的对象引用，用 effect 同步会把正在敲的字冲掉。
 */
export function CardForm({ target, busy, error, onSubmit, onDuplicate, onClose }: CardFormProps) {
  const card = target !== null && target !== 'create' ? target : null
  const [draft, setDraft] = useState<CardDraft>(() => toDraft(card))
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!target) return
    const timer = window.setTimeout(() => nameRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [target])

  // Esc 必须能关，而且要在捕获阶段抢在 CodeMirror 和专注模式前面
  useEffect(() => {
    if (!target) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (!busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [target, busy, onClose])

  if (!target) return null

  const set = <K extends keyof CardDraft>(key: K, value: CardDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))

  const canSubmit = draft.name.trim().length > 0 && draft.summary.trim().length > 0 && !busy

  return (
    <div
      className="card-editor-backdrop"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        className="card-editor"
        role="dialog"
        aria-modal="true"
        aria-label={card ? '编辑卡片' : '新建卡片'}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="card-editor-head">
          <div>
            <div className="card-editor-title">{card ? '编辑卡片' : '新建卡片'}</div>
            <div className="card-editor-sub">
              {card ? (
                <code className="card-file">{card.file}</code>
              ) : (
                '文件名由名称自动派生；重名会被拒绝，不会覆盖已有的卡'
              )}
            </div>
          </div>
          <button className="history-close" onClick={onClose} disabled={busy} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="card-editor-body">
          <div className="card-editor-grid">
            <label className="field">
              <span className="field-label">名称</span>
              <input
                ref={nameRef}
                className="field-input"
                value={draft.name}
                maxLength={MAX_NAME}
                disabled={busy}
                placeholder="老钟"
                onChange={(event) => set('name', event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && canSubmit) onSubmit(draft)
                }}
              />
            </label>

            <label className="field">
              <span className="field-label">角色</span>
              <input
                className="field-input"
                list="card-role-presets"
                value={draft.role}
                maxLength={20}
                disabled={busy}
                placeholder="主角"
                onChange={(event) => set('role', event.target.value)}
              />
              <datalist id="card-role-presets">
                {CARD_ROLE_PRESETS.map((role) => (
                  <option key={role} value={role} />
                ))}
                <option value={CARD_ROLE_FALLBACK} />
              </datalist>
            </label>

            <label className="field">
              <span className="field-label">状态</span>
              <input
                className="field-input"
                value={draft.status}
                maxLength={20}
                disabled={busy}
                placeholder="在手 / 已死 / 失联"
                onChange={(event) => set('status', event.target.value)}
              />
            </label>
          </div>

          <label className="field">
            <span className="field-label">
              一句话设定
              <span className="field-count">
                {draft.summary.length}/{MAX_SUMMARY}
              </span>
            </span>
            <textarea
              className="field-textarea"
              rows={3}
              value={draft.summary}
              maxLength={MAX_SUMMARY}
              disabled={busy}
              placeholder="六十七岁，右手三根手指没了，修表只用右手。"
              onChange={(event) => set('summary', event.target.value)}
            />
            <span className="field-hint">
              生成与探讨都只带这一行。想让它生效的事，必须写在这里。
            </span>
          </label>

          <label className="field">
            <span className="field-label">
              正传
              <span className="field-count">{draft.body.length} 字</span>
            </span>
            <textarea
              className="field-textarea card-editor-body-text"
              rows={9}
              value={draft.body}
              disabled={busy}
              placeholder="只给自己看的人物小传：来历、口癖、关系、改不掉的毛病。"
              onChange={(event) => set('body', event.target.value)}
            />
            <span className="field-hint">只存档，不进提示词。要影响 AI，把关键事实挪到上面那行。</span>
          </label>

          {error && <div className="alert error compact">{error}</div>}

          <div className="card-editor-note">
            新建与编辑都会在写盘前自动快照（每张卡留最近 5 份）；
            删除是移进 <code>studio/cards/.trash/</code>，不是物理删除。
          </div>
        </div>

        <footer className="card-editor-foot">
          {card && (
            <button
              className="btn ghost card-editor-dup"
              onClick={() => onDuplicate(draft)}
              disabled={busy || !canSubmit}
              title="用当前内容另建一张卡（改名走这条路，不动原卡）"
            >
              另存为新卡
            </button>
          )}
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => onSubmit(draft)} disabled={!canSubmit}>
            {busy ? '保存中…' : card ? '保存修改' : '创建卡片'}
          </button>
        </footer>
      </div>
    </div>
  )
}
