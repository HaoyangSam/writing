import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from '../../api/client'

interface PlayTableProps {
  sessionId: string
  onExit: () => void
}

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '操作失败，请稍后重试'
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '-').trim() || '逐字稿'
}

/** 提取出来的卡片草稿：可编辑、可勾选，保存前只存在于当前页面。 */
interface DraftCard extends api.ExtractedCardDraft {
  selected: boolean
}

/**
 * 故事桌。
 *
 * 所有状态都从服务端读，组件本身不持有「真相」：
 * 刷新页面、关掉再开，只要 session 还在就能续上。
 */
export function PlayTable(props: PlayTableProps) {
  const { sessionId, onExit } = props
  const [session, setSession] = useState<api.SessionRecord | null>(null)
  const [playbook, setPlaybook] = useState<api.Playbook | null>(null)
  const [events, setEvents] = useState<api.SessionEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [acting, setActing] = useState(false)
  const [rollingBack, setRollingBack] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [extractError, setExtractError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<DraftCard[] | null>(null)
  const [savingDrafts, setSavingDrafts] = useState(false)
  const [cardNotice, setCardNotice] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError(null)
    api
      .readSession(sessionId)
      .then((result) => {
        if (!active) return
        setSession(result.session)
        setPlaybook(result.playbook)
        setEvents(result.events)
      })
      .catch((error) => {
        if (active) setLoadError(messageOf(error))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [sessionId])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [events.length, acting, session?.state.ended])

  // 草稿预览打开时独占 Esc：先关弹层，不要顺手退出整个开局覆盖层。
  useEffect(() => {
    if (!drafts) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || savingDrafts) return
      event.stopPropagation()
      setDrafts(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [drafts, savingDrafts])

  const submit = useCallback(async () => {
    const action = input.trim()
    if (!action || acting || !session || session.state.ended) return
    setActing(true)
    setActionError(null)
    try {
      const result = await api.actOnSession(sessionId, action)
      setSession(result.session)
      setPlaybook(result.playbook)
      setEvents((prev) => [...prev, result.event])
      setInput('')
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setActing(false)
    }
  }, [acting, input, session, sessionId])

  const rollback = async () => {
    if (rollingBack || acting) return
    if (!window.confirm('撤回上一回合？本回合的叙述与所有状态变更都会被丢弃。')) return
    setRollingBack(true)
    setActionError(null)
    try {
      const result = await api.rollbackSession(sessionId)
      setSession(result.session)
      setPlaybook(result.playbook)
      setEvents((prev) => prev.slice(0, -1))
      setInput('')
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setRollingBack(false)
    }
  }

  const exportTranscript = async () => {
    if (exporting) return
    setExporting(true)
    setActionError(null)
    try {
      const result = await api.fetchSessionTranscript(sessionId)
      const blob = new Blob([result.content], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeFileName(playbook?.title ?? '剧本')}-逐字稿.md`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setActionError(messageOf(error))
    } finally {
      setExporting(false)
    }
  }

  /** 让主持人从逐字稿里提炼草稿；这一步不写任何文件。 */
  const extractCards = async () => {
    if (extracting || acting) return
    setExtracting(true)
    setExtractError(null)
    setCardNotice(null)
    try {
      const result = await api.extractSessionCards(sessionId)
      setDrafts(result.cards.map((card) => ({ ...card, selected: true })))
    } catch (error) {
      setExtractError(messageOf(error))
    } finally {
      setExtracting(false)
    }
  }

  const updateDraft = (index: number, patch: Partial<DraftCard>) => {
    setDrafts((prev) =>
      prev ? prev.map((card, i) => (i === index ? { ...card, ...patch } : card)) : prev,
    )
  }

  /** 逐张走现有的创建卡片接口；失败的留在预览里，成功的移出，方便只重试剩下的。 */
  const saveDrafts = async () => {
    if (!drafts || savingDrafts) return
    const picked = drafts
      .map((card, index) => ({ card, index }))
      .filter((item) => item.card.selected)
    if (picked.length === 0) return
    if (picked.some(({ card }) => !card.name.trim() || !card.summary.trim())) {
      setExtractError('勾选的卡片需要填写名称与一句话设定')
      return
    }

    setSavingDrafts(true)
    setExtractError(null)
    const savedIndexes = new Set<number>()
    const failures: string[] = []

    for (const { card, index } of picked) {
      try {
        await api.createCard({
          name: card.name.trim(),
          role: card.role,
          summary: card.summary.trim(),
          status: '',
          body: card.body,
        })
        savedIndexes.add(index)
      } catch (error) {
        failures.push(`${card.name.trim()}：${messageOf(error)}`)
      }
    }

    setSavingDrafts(false)
    setDrafts((prev) => (prev ? prev.filter((_, index) => !savedIndexes.has(index)) : prev))

    if (failures.length > 0) {
      setExtractError(
        `有 ${failures.length} 张没有保存成功（${failures.join('；')}）。改好后可以只重试剩下的。`,
      )
      return
    }

    setDrafts(null)
    setCardNotice(`已保存 ${savedIndexes.size} 张卡片到 studio/cards/；左栏卡片流刷新后可见。`)
  }

  if (loading) {
    return <div className="play-table-state">读取这局游戏…</div>
  }

  if (loadError || !session || !playbook) {
    return (
      <div className="play-table-state">
        <div className="play-error">{loadError ?? '这局游戏读不出来'}</div>
        <button type="button" className="btn ghost" onClick={onExit}>
          返回剧本库
        </button>
      </div>
    )
  }

  const scene = playbook.scenes.find((item) => item.id === session.state.sceneId)
  const opening = playbook.scenes.find((item) => item.id === session.initial.state.sceneId)
  const knownClues = session.state.knownClues
    .map((id) => playbook.clues.find((clue) => clue.id === id))
    .filter((clue): clue is api.PlaybookClue => Boolean(clue))
  const ending = session.state.ended
    ? playbook.endings.find((item) => item.id === session.state.endingId)
    : undefined
  const selectedDrafts = (drafts ?? []).filter((card) => card.selected)
  const canSaveDrafts =
    selectedDrafts.length > 0 &&
    selectedDrafts.every((card) => card.name.trim().length > 0 && card.summary.trim().length > 0)

  return (
    <div className="play-table">
      <div className="play-scene-bar">
        <div className="play-scene-current">
          <strong>{scene?.title ?? '未知场景'}</strong>
          {scene?.location && <span>{scene.location}</span>}
        </div>
        <div className="play-status">
          <span>第 {session.state.turn} 回合</span>
          <span>线索 {knownClues.length}</span>
          <span>随身 {session.state.inventory.length}</span>
          <span>你：{session.player.name}</span>
        </div>
        <div className="play-table-actions">
          <button
            type="button"
            className="btn tiny ghost"
            onClick={() => void extractCards()}
            disabled={extracting || acting || events.length === 0}
            title="把本局出现的新人物与设定提炼成卡片草稿；勾选并保存后才写入 studio/cards/"
          >
            {extracting ? '提炼中…' : '提取设定卡'}
          </button>
          <button
            type="button"
            className="btn tiny ghost"
            onClick={() => void rollback()}
            disabled={events.length === 0 || acting || rollingBack}
            title="丢弃上一回合，恢复到行动前的状态"
          >
            {rollingBack ? '回滚中…' : '回滚上一回合'}
          </button>
          <button
            type="button"
            className="btn tiny ghost"
            onClick={() => void exportTranscript()}
            disabled={exporting}
          >
            {exporting ? '导出中…' : '导出逐字稿'}
          </button>
          <button type="button" className="btn tiny ghost" onClick={onExit}>
            返回剧本库
          </button>
        </div>
      </div>

      {knownClues.length > 0 && (
        <div className="play-clue-strip">
          <span className="play-clue-label">已知线索</span>
          {knownClues.map((clue) => (
            <span key={clue.id} className="play-tag subtle">
              {clue.title}
            </span>
          ))}
        </div>
      )}

      <div className="play-reading">
        {opening?.readAloud && (
          <div className="play-opening">
            <div className="play-opening-label">开场</div>
            <p>{opening.readAloud}</p>
          </div>
        )}

        {events.map((event) => {
          const eventScene = playbook.scenes.find((item) => item.id === event.stateAfter.sceneId)
          return (
            <div key={event.turn} className="play-turn">
              <div className="play-turn-head">
                <span>第 {event.turn} 回合</span>
                {eventScene && <span>{eventScene.title}</span>}
              </div>
              <div className="play-action-line">
                <span className="play-actor">你</span>
                <span>{event.action}</span>
              </div>
              <p className="play-narration">{event.narration}</p>
              {event.dialogue.length > 0 && (
                <div className="play-dialogue">
                  {event.dialogue.map((line, index) => (
                    <p key={`${event.turn}-${index}`} className="play-dialogue-line">
                      <span className="play-speaker">{line.speaker}</span>
                      <span>{line.text}</span>
                    </p>
                  ))}
                </div>
              )}
              {event.suggestedActions.length > 0 && (
                <div className="play-suggests">
                  <span className="play-suggest-label">可以试试</span>
                  {event.suggestedActions.map((action) => (
                    <button
                      key={action}
                      type="button"
                      className="play-suggest"
                      disabled={acting || session.state.ended}
                      onClick={() => setInput(action)}
                    >
                      {action}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}

        {ending && (
          <div className="play-ending">
            <div className="play-ending-label">结局 · {ending.title}</div>
            <p>{ending.summary}</p>
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="play-table-foot">
        {acting && <div className="play-acting">主持人正在裁决这一回合…</div>}
        {cardNotice && <div className="play-card-notice">{cardNotice}</div>}
        {actionError && <div className="play-error">{actionError}</div>}
        {extractError && !drafts && <div className="play-error">{extractError}</div>}
        <div className="play-composer">
          <textarea
            className="play-textarea"
            rows={3}
            value={input}
            maxLength={2000}
            disabled={acting || session.state.ended}
            placeholder={
              session.state.ended
                ? '这局已经结束，可以导出逐字稿留档。'
                : '你要做什么？（Enter 发送，Shift+Enter 换行）'
            }
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void submit()
              }
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => void submit()}
            disabled={acting || !input.trim() || session.state.ended}
          >
            {acting ? '裁决中…' : '行动'}
          </button>
        </div>
        <div className="play-foot-hint">
          行动会真正改变线索、关系与场景；一次坏裁决可以回滚上一回合。
        </div>
      </div>

      {drafts && (
        <div
          className="extract-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget && !savingDrafts) setDrafts(null)
          }}
        >
          <div
            className="extract-panel"
            role="dialog"
            aria-modal="true"
            aria-label="提取设定卡"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="extract-head">
              <div>
                <div className="extract-title">提取设定卡</div>
                <div className="extract-sub">
                  草稿只在本页待审，可能包含本局真相与秘密；勾选并保存后才写入
                  <code> studio/cards/</code>。
                </div>
              </div>
              <button
                type="button"
                className="history-close"
                onClick={() => setDrafts(null)}
                disabled={savingDrafts}
                aria-label="关闭"
              >
                ×
              </button>
            </header>

            <div className="extract-body">
              {extractError && <div className="play-error">{extractError}</div>}
              {drafts.length === 0 && (
                <div className="play-empty">没有待保存的卡片了。</div>
              )}
              {drafts.map((card, index) => (
                <div
                  key={index}
                  className={card.selected ? 'extract-card selected' : 'extract-card'}
                >
                  <div className="extract-card-head">
                    <label className="extract-check">
                      <input
                        type="checkbox"
                        checked={card.selected}
                        disabled={savingDrafts}
                        onChange={(event) =>
                          updateDraft(index, { selected: event.target.checked })
                        }
                      />
                      保存这张
                    </label>
                    <span className="play-tag subtle">{card.role}</span>
                  </div>

                  <div className="extract-grid">
                    <label className="field">
                      <span className="field-label">名称</span>
                      <input
                        className="field-input"
                        value={card.name}
                        maxLength={40}
                        disabled={savingDrafts}
                        onChange={(event) => updateDraft(index, { name: event.target.value })}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">角色</span>
                      <select
                        className="field-input"
                        value={card.role}
                        disabled={savingDrafts}
                        onChange={(event) => updateDraft(index, { role: event.target.value })}
                      >
                        <option value="主角">主角</option>
                        <option value="配角">配角</option>
                        <option value="设定">设定</option>
                      </select>
                    </label>
                  </div>

                  <label className="field">
                    <span className="field-label">一句话设定</span>
                    <textarea
                      className="field-textarea"
                      rows={2}
                      value={card.summary}
                      maxLength={600}
                      disabled={savingDrafts}
                      onChange={(event) => updateDraft(index, { summary: event.target.value })}
                    />
                  </label>

                  <label className="field">
                    <span className="field-label">
                      档案
                      <span className="field-count">只存档，不进提示词</span>
                    </span>
                    <textarea
                      className="field-textarea"
                      rows={4}
                      value={card.body}
                      disabled={savingDrafts}
                      onChange={(event) => updateDraft(index, { body: event.target.value })}
                    />
                  </label>
                </div>
              ))}
            </div>

            <footer className="extract-foot">
              <span className="field-hint">
                未勾选的草稿会随预览关闭丢弃；勾选 {selectedDrafts.length} 张。
              </span>
              <button
                type="button"
                className="btn ghost"
                onClick={() => setDrafts(null)}
                disabled={savingDrafts}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void saveDrafts()}
                disabled={savingDrafts || !canSaveDrafts}
              >
                {savingDrafts ? '保存中…' : '保存选中卡片'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}
