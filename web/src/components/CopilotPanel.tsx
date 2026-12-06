import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { type CardInput, type CardRecord, type DetectedEntity, type StatusSuggestion } from '../api/client'
import { diffText } from '../diff'
import { DiffView } from './DiffView'

// 探讨区带着完整的 Markdown 渲染链（react-markdown + micromark），
// 不打开它就不该为它付首屏体积。首次切过去后再常驻，聊到一半的话不会丢。
const ChatPanel = lazy(() =>
  import('./ChatPanel').then((module) => ({ default: module.ChatPanel })),
)

/**
 * 生成候选的设定核对报告条：摘要常驻，明细点开看。
 * 只展示，不改写、不阻塞接受——决定权在作者手里。
 */
function ConsistencyReport({ summary, text }: { summary: string; text: string }) {
  const [open, setOpen] = useState(false)
  const hasConflict = !/未发现|没有发现|无冲突|未检出/.test(summary)
  return (
    <div className={`consistency-check${hasConflict ? ' conflict' : ' clean'}`}>
      <button
        type="button"
        className="consistency-bar"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="consistency-label">{hasConflict ? '设定核对：发现冲突' : '设定核对：通过'}</span>
        <span className="consistency-summary-text">{summary}</span>
        <span className="consistency-toggle">{open ? '收起' : '看明细'}</span>
      </button>
      {open && <pre className="consistency-detail">{text}</pre>}
    </div>
  )
}

/** 从卡片「和它聊聊」递进来的一次性开场白，id 变化即视为新的一次。 */
export interface ChatSeed {
  id: number
  text: string
}

interface CopilotPanelProps {
  hasSelection: boolean
  selectionLength: number
  /** 选区原文与当前章全文，只用于「AI 探讨」的上下文勾选 */
  selectionText: string
  docText: string
  file: string | null
  instruction: string
  /** 卡片流里勾选的人物设定，会随生成一起提交 */
  selectedCards: CardRecord[]
  /** 自动带入（非手动勾选）的卡片文件：chip 上打「自动」标，移除时走会话排除 */
  autoCardFiles?: Set<string>
  /** 右栏当前看哪一页：从卡片「和它聊聊」要能从外面切过去 */
  tab: 'candidate' | 'chat'
  onTabChange: (tab: 'candidate' | 'chat') => void
  chatSeed: ChatSeed | null
  /** 本章挂了、但还没勾选的卡；只建议，不自动注入 */
  chapterHint: { chapter: string; title: string; cards: CardRecord[] } | null
  onPickChapterCards: () => void
  onDismissChapterHint: () => void
  onRemoveCard: (file: string) => void
  onCreateCard: (input: CardInput) => Promise<CardRecord>
  /** 探讨区存卡时要挂章节，候选来自大纲（只有真实存在的正文） */
  chapterOptions: Array<{ file: string; title: string }>
  onInstructionChange: (value: string) => void
  candidate: string
  /** 生成候选的即时设定核对结果：idle 不渲染，checking/done 显示在候选区，不阻塞接受 */
  candidateCheck:
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'done'; summary: string; text: string }
  /** 生成候选里扫到的新人物/设定：detecting 显示进行中，done 有实体才列出来 */
  candidateNewEntities:
    | { status: 'idle' }
    | { status: 'detecting' }
    | { status: 'done'; entities: DetectedEntity[] }
  onSaveDetectedEntity: (entity: DetectedEntity) => void
  /** 生成候选触发的卡片状态更新建议：done 有建议才列出来 */
  candidateStatusSuggest:
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'done'; updates: StatusSuggestion[] }
  onApplyStatusSuggest: (suggestion: StatusSuggestion) => void
  onCandidateChange: (value: string) => void
  /**
   * 这次生成所替换的原文（选区）。有它才能算差异；为空表示没有可对比的底稿。
   * 只用于对比显示，接受流程不读它——预览永远只是预览。
   */
  diffBase: string | null
  generating: boolean
  editable: boolean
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

/** 距底部小于该像素数时，视为“用户仍停留在底部”，才继续自动跟随。 */
const STICK_THRESHOLD_PX = 36

/**
 * 右栏：物理宽度固定，内部两个视图轮换。
 * 候选区是会被写进正文的东西；AI 探讨是只读的对话，两者不能混。
 */
export function CopilotPanel({
  hasSelection,
  selectionLength,
  selectionText,
  docText,
  file,
  instruction,
  selectedCards,
  autoCardFiles,
  tab,
  onTabChange,
  chatSeed,
  chapterHint,
  onPickChapterCards,
  onDismissChapterHint,
  onRemoveCard,
  onCreateCard,
  chapterOptions,
  onInstructionChange,
  candidate,
  candidateCheck,
  candidateNewEntities,
  onSaveDetectedEntity,
  candidateStatusSuggest,
  onApplyStatusSuggest,
  onCandidateChange,
  diffBase,
  generating,
  editable,
  error,
  truncated,
  hasApiKey,
  busy,
  canAccept,
  onGenerate,
  onStop,
  onAccept,
  onDiscard,
}: CopilotPanelProps) {
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const stickRef = useRef(true)
  const savedScrollRef = useRef(0)
  /** 打开过一次探讨区后就不再卸载：对话历史只存在组件内存里。 */
  const [chatMounted, setChatMounted] = useState(tab === 'chat')

  useEffect(() => {
    if (tab === 'chat') setChatMounted(true)
  }, [tab])

  const handleScroll = () => {
    const element = bodyRef.current
    if (!element) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    stickRef.current = distance <= STICK_THRESHOLD_PX
    savedScrollRef.current = element.scrollTop
  }

  // 每次新生成开始时重新贴底，否则沿用用户上次的阅读位置。
  useEffect(() => {
    if (!generating) return
    stickRef.current = true
  }, [generating])

  // delta 是任意粒度分块，这里做纯文本追加。
  // 只有用户仍停留在底部时才自动滚动；用户上翻阅读时保持原位置，不把人拽回底部。
  useEffect(() => {
    const element = bodyRef.current
    if (!element) return
    if (stickRef.current) {
      element.scrollTop = element.scrollHeight
      savedScrollRef.current = element.scrollTop
    } else {
      // 受控 textarea 重新赋值后浏览器可能把滚动位置夹到末尾，这里显式复位。
      element.scrollTop = savedScrollRef.current
    }
  }, [candidate])

  /** 默认看差异：点生成就是为了看改了哪里，还要再点一下才亮是反直觉的 */
  const [view, setView] = useState<'diff' | 'edit'>('diff')

  /** 生成后的附带报告（设定核对/新实体/状态建议）数量：默认收起，给候选正文让位置。 */
  const auxCount =
    (candidateCheck.status === 'done' ? 1 : 0) +
    (candidateNewEntities.status === 'done' ? candidateNewEntities.entities.length : 0) +
    (candidateStatusSuggest.status === 'done' ? candidateStatusSuggest.updates.length : 0)
  const hasAux = auxCount > 0

  // 换了一份底稿（新的一次生成）就回到差异视图，沿用上一次的选择没有意义
  useEffect(() => {
    setView('diff')
  }, [diffBase])

  /**
   * 生成过程中不算差异：delta 每 110ms 来一次，逐帧跑 Myers 是在浪费主线程，
   * 而这时作者的注意力在「它正在写」，不在「哪里改了」。停止后一次性算完。
   */
  const diff = useMemo(
    () => (diffBase !== null && candidate.length > 0 && !generating ? diffText(diffBase, candidate) : null),
    [diffBase, candidate, generating],
  )

  const showDiff = view === 'diff' && diff !== null

  const diffSummary = (() => {
    if (!diff) return ''
    if (diff.identical) return '与原文一致'
    if (diff.added === 0 && diff.removed === 0) return '只动了空白'
    const granularity =
      diff.granularity === 'line' ? ' · 按行' : diff.granularity === 'replace' ? ' · 整段替换' : ''
    return `改动 ${diff.chunks} 处 · +${diff.added} / −${diff.removed} 字${granularity}`
  })()

  return (
    <aside className="pane pane-right">
      <div className="side-tabs with-meta" role="tablist" aria-label="右栏视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'candidate'}
          className={tab === 'candidate' ? 'side-tab active' : 'side-tab'}
          onClick={() => onTabChange('candidate')}
        >
          候选区
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'chat'}
          className={tab === 'chat' ? 'side-tab active' : 'side-tab'}
          onClick={() => onTabChange('chat')}
        >
          AI 探讨
        </button>
        <span className="side-tabs-meta">
          {hasSelection ? `已选中 ${selectionLength} 字` : '未选中'}
        </span>
      </div>

      {/* 两个视图都常驻：切到探讨再切回来，候选区的草稿与滚动位置都还在，
          探讨那边也不能因为换个 Tab 就把聊了一半的话题清空 */}
      <div className="copilot-body" hidden={tab !== 'candidate'}>
        {selectedCards.length > 0 && (
          <div className="card-chips">
            <span className="card-chips-label">
              设定
              {autoCardFiles && autoCardFiles.size > 0 ? ` · ${autoCardFiles.size} 张自动带入` : ''}
            </span>
            {selectedCards.map((card) => {
              const auto = autoCardFiles?.has(card.file)
              return (
                <span key={card.file} className={`card-chip${auto ? ' auto' : ''}`}>
                  {card.name}
                  {auto && <em className="card-chip-tag">自动</em>}
                  <button
                    type="button"
                    onClick={() => onRemoveCard(card.file)}
                    title={auto ? '本次不再自动带入' : '不再交给 AI'}
                  >
                    ×
                  </button>
                </span>
              )
            })}
          </div>
        )}

        <div className="instr-box">
          <textarea
            className="instr-input"
            rows={2}
            value={instruction}
            onChange={(event) => onInstructionChange(event.target.value)}
            placeholder="指令（可选）：例如「改得更克制，保留原意」"
            spellCheck={false}
          />
          <div className="mode-note">
            <span className="mode-note-label">模式</span>
            <div className="mode-note-help">留空＝改写；写「扩写……」＝顺着选区接着写。</div>
          </div>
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

        {!hasSelection && !generating && (
          <div className="generate-hint">先在正文里选中一段文字，再点「生成」</div>
        )}

        {hasApiKey === false && (
          <div className="alert warn">后端未检测到 API Key，请在 server/.env 填写后重启。</div>
        )}
        {chapterHint && (
          <div className="chapter-hint">
            <span className="chapter-hint-text">
              本章 {chapterHint.cards.length} 张卡：
              {chapterHint.cards
                .slice(0, 3)
                .map((card) => card.name)
                .join('、')}
              {chapterHint.cards.length > 3 ? ` 等 ${chapterHint.cards.length} 张` : ''}
            </span>
            <button
              className="chapter-hint-pick"
              onClick={onPickChapterCards}
              title="勾选这些设定，一起交给 AI"
            >
              全部勾上
            </button>
            <button
              className="chapter-hint-close"
              onClick={onDismissChapterHint}
              title="这一章不需要它们，别再提示"
              aria-label="忽略本章提示"
            >
              ×
            </button>
          </div>
        )}
      {error && <div className="alert error">{error}</div>}
      {truncated && (
        <div className="alert error">
          生成中断：模型达到长度上限，候选内容可能不完整。可直接在下方补齐，再接受。
        </div>
      )}

      {candidateCheck.status === 'checking' && (
        <div className="consistency-check checking">正在核对这段与设定是否冲突…</div>
      )}
      {candidateNewEntities.status === 'detecting' && (
        <div className="new-entities checking">正在扫描这段里的新人物/设定…</div>
      )}

      {/* 生成后的附带报告默认收起：平时让候选正文占满，有需要再点开。 */}
      {hasAux && (
        <details className="candidate-aux">
          <summary>
            生成附带<span className="candidate-aux-count">{auxCount}</span>
          </summary>
          <div className="candidate-aux-body">
            {candidateCheck.status === 'done' && (
              <ConsistencyReport summary={candidateCheck.summary} text={candidateCheck.text} />
            )}
            {candidateNewEntities.status === 'done' && candidateNewEntities.entities.length > 0 && (
              <div className="new-entities">
                <div className="new-entities-head">
                  这段出现了 {candidateNewEntities.entities.length} 个尚未建卡的人物/设定
                </div>
                <ul className="new-entities-list">
                  {candidateNewEntities.entities.map((entity) => (
                    <li key={entity.name} className="new-entity-item">
                      <div className="new-entity-main">
                        <span className="new-entity-name">{entity.name}</span>
                        <span className="new-entity-role">{entity.role}</span>
                      </div>
                      <div className="new-entity-summary">{entity.summary}</div>
                      <button
                        type="button"
                        className="btn ghost new-entity-save"
                        onClick={() => onSaveDetectedEntity(entity)}
                      >
                        存为卡片
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {candidateStatusSuggest.status === 'done' && candidateStatusSuggest.updates.length > 0 && (
              <div className="status-suggest">
                <div className="status-suggest-head">
                  检测到 {candidateStatusSuggest.updates.length} 张卡片的状态可能需要更新
                </div>
                <ul className="status-suggest-list">
                  {candidateStatusSuggest.updates.map((update) => (
                    <li key={update.cardName} className="status-suggest-item">
                      <div className="status-suggest-main">
                        <span className="status-suggest-name">{update.cardName}</span>
                        <span className="status-suggest-change">
                          {update.currentStatus.trim()
                            ? `「${update.currentStatus}」→「${update.suggestedStatus}」`
                            : `→「${update.suggestedStatus}」`}
                        </span>
                      </div>
                      {update.reason && <div className="status-suggest-reason">{update.reason}</div>}
                      <button
                        type="button"
                        className="btn ghost status-suggest-apply"
                        onClick={() => onApplyStatusSuggest(update)}
                      >
                        更新
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}

      {diffBase !== null && (candidate.length > 0 || generating) && (
        <div className="candidate-view-bar">
          {generating ? (
            <span className="diff-summary">生成中，结束后显示差异</span>
          ) : (
            <>
              <div className="view-toggle" role="group" aria-label="候选区视图">
                <button
                  type="button"
                  className={view === 'diff' ? 'active' : ''}
                  onClick={() => setView('diff')}
                  title="只读：标出这一段被改成了什么"
                >
                  差异
                </button>
                <button
                  type="button"
                  className={view === 'edit' ? 'active' : ''}
                  onClick={() => setView('edit')}
                  title="在候选区直接微调；接受流程不变"
                >
                  编辑
                </button>
              </div>
              <span className={diff?.identical ? 'diff-summary same' : 'diff-summary'}>{diffSummary}</span>
            </>
          )}
        </div>
      )}

      <div className="candidate-body">
        {showDiff && diff ? (
          <DiffView result={diff} />
        ) : (
          <textarea
            ref={bodyRef}
            className="candidate-input"
            value={candidate}
            onChange={(event) => onCandidateChange(event.target.value)}
            onScroll={handleScroll}
            readOnly={!editable || generating}
            placeholder={
              generating
                ? '正在生成…'
                : '生成的内容会出现在这里。生成结束后可以直接在这一栏修改，再点「接受并写入」。'
            }
            spellCheck={false}
          />
        )}
      </div>

      <div className="candidate-foot">
        <button className="btn ghost" onClick={onDiscard} disabled={!candidate || generating}>
          丢弃
        </button>
        <button
          className="btn primary"
          data-tour="accept-write"
          onClick={onAccept}
          disabled={!canAccept}
        >
          接受并写入
        </button>
      </div>
      </div>

      <div className="copilot-body chat-body" hidden={tab !== 'chat'}>
        {chatMounted && (
          <Suspense fallback={<div className="chat-empty">正在准备探讨区…</div>}>
            <ChatPanel
              hasApiKey={hasApiKey}
              file={file}
              docText={docText}
              selectionText={selectionText}
              cards={selectedCards}
              seed={chatSeed}
              onCreateCard={onCreateCard}
              chapterOptions={chapterOptions}
            />
          </Suspense>
        )}
      </div>
    </aside>
  )
}
