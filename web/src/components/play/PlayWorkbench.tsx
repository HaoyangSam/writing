import { useCallback, useEffect, useState } from 'react'
import * as api from '../../api/client'
import { PlaybookEditor } from './PlaybookEditor'
import { PlaybookPreview } from './PlaybookPreview'
import { PlaybookWizard } from './PlaybookWizard'
import { PlayTable } from './PlayTable'

interface PlayWorkbenchProps {
  onClose: () => void
  /** 从基础版带过来的当前局：直接开在故事桌，不让用户再找一次 */
  initialSessionId?: string
}

type View =
  | { kind: 'library' }
  | { kind: 'wizard' }
  | { kind: 'preview'; input: api.PlaybookDraftInput; draft: api.Playbook }
  | { kind: 'cast'; playbook: api.Playbook }
  | { kind: 'edit'; playbook: api.Playbook }
  | { kind: 'table'; sessionId: string }

const HEADINGS: Record<View['kind'], string> = {
  library: '开局',
  wizard: '生成剧本',
  preview: '预览草稿',
  cast: '选择角色',
  edit: '编辑剧本',
  table: '故事桌',
}

function emptyInput(): api.PlaybookDraftInput {
  return { genre: '', tone: '', players: 4, durationMinutes: 60, wantRole: '', taboo: '' }
}

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '操作失败，请稍后重试'
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${String(date.getHours()).padStart(
    2,
    '0',
  )}:${String(date.getMinutes()).padStart(2, '0')}`
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '-').trim() || '逐字稿'
}

/**
 * 开局覆盖层。
 *
 * 整条链路只有两个写盘时机：
 * 1. 用户在预览里点「接受并保存」→ 写 playbook；
 * 2. 开局后每回合自动写 session（机器产物，允许）。
 * 关掉窗口不会留下草稿，也不会替用户做任何创作决定。
 */
export function PlayWorkbench(props: PlayWorkbenchProps) {
  const [view, setView] = useState<View>(() =>
    props.initialSessionId
      ? { kind: 'table', sessionId: props.initialSessionId }
      : { kind: 'library' },
  )
  const [wizardInput, setWizardInput] = useState<api.PlaybookDraftInput>(emptyInput)
  const [playbooks, setPlaybooks] = useState<api.PlaybookSummary[]>([])
  const [sessions, setSessions] = useState<api.SessionSummary[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryError, setLibraryError] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [exportingSessionId, setExportingSessionId] = useState<string | null>(null)
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null)
  const [libraryNotice, setLibraryNotice] = useState<string | null>(null)

  const [drafting, setDrafting] = useState(false)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)

  const refreshLibrary = useCallback(async () => {
    setLibraryLoading(true)
    setLibraryError(null)
    try {
      const [playbookList, sessionList] = await Promise.all([
        api.listPlaybooks(),
        api.listSessions(),
      ])
      setPlaybooks(playbookList.playbooks)
      setSessions(sessionList.sessions)
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setLibraryLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshLibrary()
  }, [refreshLibrary])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 故事桌的提取弹层会自己处理 Esc；这里让路，别把整层开局一起关掉
      if (document.querySelector('.extract-backdrop')) return
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      // 输入中按 Esc 不关整层：那是想收起输入法或放弃这次输入，不是退出开局
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return
      event.stopPropagation()
      props.onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [props])

  const generate = async (input: api.PlaybookDraftInput) => {
    setDrafting(true)
    setDraftError(null)
    setSaveError(null)
    try {
      const result = await api.draftPlaybook(input)
      setView({ kind: 'preview', input, draft: result.draft })
    } catch (error) {
      setDraftError(messageOf(error))
    } finally {
      setDrafting(false)
    }
  }

  const acceptDraft = async (draft: api.Playbook) => {
    setSaving(true)
    setSaveError(null)
    try {
      const result = await api.savePlaybook(draft)
      setStartError(null)
      setView({ kind: 'cast', playbook: result.playbook })
      void refreshLibrary()
    } catch (error) {
      setSaveError(messageOf(error))
    } finally {
      setSaving(false)
    }
  }

  const startSession = async (playbook: api.Playbook, castId: string) => {
    setStarting(true)
    setStartError(null)
    try {
      const result = await api.createSession(playbook.id, castId)
      setView({ kind: 'table', sessionId: result.session.id })
      void refreshLibrary()
    } catch (error) {
      setStartError(messageOf(error))
    } finally {
      setStarting(false)
    }
  }

  const openPlaybook = async (id: string) => {
    setOpeningId(id)
    setLibraryError(null)
    try {
      const result = await api.fetchPlaybook(id)
      setStartError(null)
      setView({ kind: 'cast', playbook: result.playbook })
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setOpeningId(null)
    }
  }

  const removePlaybook = async (item: api.PlaybookSummary) => {
    if (deletingId) return
    const ok = window.confirm(
      `删除剧本「${item.title}」？\n会移到 studio/playbooks/.trash/，不会物理删除。已经开过的局记录还在，但缺少剧本后无法继续。`,
    )
    if (!ok) return
    setDeletingId(item.id)
    setLibraryError(null)
    try {
      await api.deletePlaybook(item.id)
      await refreshLibrary()
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setDeletingId(null)
    }
  }

  const openEditor = async (id: string) => {
    setEditingId(id)
    setLibraryError(null)
    setEditError(null)
    try {
      const result = await api.fetchPlaybook(id)
      setView({ kind: 'edit', playbook: result.playbook })
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setEditingId(null)
    }
  }

  const saveEdit = async (draft: api.Playbook) => {
    setSavingEdit(true)
    setEditError(null)
    try {
      const result = await api.updatePlaybook(draft.id, draft)
      setLibraryNotice(`已保存「${result.playbook.title}」，旧版本在 ${result.snapshot}`)
      setView({ kind: 'library' })
      void refreshLibrary()
    } catch (error) {
      setEditError(messageOf(error))
    } finally {
      setSavingEdit(false)
    }
  }

  const exportSession = async (item: api.SessionSummary) => {
    setExportingSessionId(item.id)
    setLibraryError(null)
    try {
      const result = await api.fetchSessionTranscript(item.id)
      const blob = new Blob([result.content], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeFileName(item.playbookTitle)}-逐字稿.md`
      link.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setExportingSessionId(null)
    }
  }

  const removeSession = async (item: api.SessionSummary) => {
    if (deletingSessionId) return
    const ok = window.confirm(
      `删除这局记录「${item.playbookTitle} · ${item.playerName || '未记录角色'}」？\n会话会移到 studio/sessions/.trash/，不会物理删除；剧本与卡片不受影响。`,
    )
    if (!ok) return
    setDeletingSessionId(item.id)
    setLibraryError(null)
    try {
      await api.deleteSession(item.id)
      await refreshLibrary()
    } catch (error) {
      setLibraryError(messageOf(error))
    } finally {
      setDeletingSessionId(null)
    }
  }

  return (
    <div
      className="play-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div className="play-shell" role="dialog" aria-modal="true" aria-label="开局">
        <div className="play-head">
          <div>
            <div className="play-title">{HEADINGS[view.kind]}</div>
            <div className="play-sub">
              {view.kind === 'library'
                ? '从一句想法到一局可自由演绎的剧本杀'
                : view.kind === 'table'
                  ? '你是故事里的人，行动会真正改变走向'
                  : view.kind === 'wizard'
                    ? '五步，每一步只问一件事'
                    : view.kind === 'preview'
                      ? 'AI 只出草稿；接受之后才落盘'
                      : view.kind === 'edit'
                        ? '改完直接落盘，旧版本留在 .history/'
                        : '选一个你要扮演的人'}
            </div>
          </div>
          <button type="button" className="btn tiny ghost" onClick={props.onClose} title="Esc 关闭">
            关闭
          </button>
        </div>

        <div className={view.kind === 'table' ? 'play-body table' : 'play-body'}>
          {view.kind === 'library' && (
            <div className="play-library">
              {libraryNotice && <div className="play-notice">{libraryNotice}</div>}
              <section className="play-section">
                <div className="play-section-head">
                  <h3>剧本库</h3>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setWizardInput(emptyInput())
                      setDraftError(null)
                      setView({ kind: 'wizard' })
                    }}
                  >
                    用对话生成一局
                  </button>
                </div>

                {libraryError && <div className="play-error">{libraryError}</div>}

                {libraryLoading ? (
                  <div className="play-empty">读取剧本库…</div>
                ) : playbooks.length === 0 ? (
                  <div className="play-empty">
                    还没有剧本。点「用对话生成一局」，回答五个问题，就能得到世界、角色、三幕场景与至少两个结局。
                  </div>
                ) : (
                  <div className="play-list">
                    {playbooks.map((item) => (
                      <article key={item.id} className="play-card">
                        <div className="play-card-main">
                          <div className="play-card-title">
                            {item.title}
                            {item.genre && <span className="play-tag">{item.genre}</span>}
                          </div>
                          {item.subtitle && <div className="play-card-sub">{item.subtitle}</div>}
                          <div className="play-card-meta">
                            {item.players} 人 · {item.durationMinutes} 分钟 · {item.sceneCount} 幕 ·{' '}
                            {item.endingCount} 结局
                            {item.updatedAt ? ` · ${formatWhen(item.updatedAt)}` : ''}
                          </div>
                        </div>
                        <div className="play-card-actions">
                          <button
                            type="button"
                            className="btn tiny"
                            onClick={() => void openPlaybook(item.id)}
                            disabled={openingId === item.id}
                          >
                            {openingId === item.id ? '打开中…' : '进入'}
                          </button>
                          <button
                            type="button"
                            className="btn tiny ghost"
                            onClick={() => void openEditor(item.id)}
                            disabled={editingId === item.id}
                          >
                            {editingId === item.id ? '打开中…' : '编辑'}
                          </button>
                          <button
                            type="button"
                            className="btn tiny ghost"
                            onClick={() => void removePlaybook(item)}
                            disabled={deletingId === item.id}
                          >
                            {deletingId === item.id ? '删除中…' : '删除'}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="play-section">
                <div className="play-section-head">
                  <h3>进行中的局</h3>
                </div>
                {sessions.length === 0 ? (
                  <div className="play-empty">
                    还没有开局记录。选一个剧本进入后，进度会自动保存在
                    <code> studio/sessions/</code>，刷新页面也能续上。
                  </div>
                ) : (
                  <div className="play-list">
                    {sessions.map((item) => (
                      <article key={item.id} className="play-card compact">
                        <div className="play-card-main">
                          <div className="play-card-title">
                            {item.playbookTitle}
                            {item.ended && <span className="play-tag warn">已结束</span>}
                            {!item.playbookExists && (
                              <span className="play-tag warn">剧本已删除</span>
                            )}
                          </div>
                          <div className="play-card-meta">
                            {item.playerName || '未记录角色'}
                            {item.playerRole ? `（${item.playerRole}）` : ''} · 第 {item.turn} 回合
                            {item.updatedAt ? ` · ${formatWhen(item.updatedAt)}` : ''}
                          </div>
                        </div>
                        <div className="play-card-actions">
                          <button
                            type="button"
                            className="btn tiny"
                            onClick={() => setView({ kind: 'table', sessionId: item.id })}
                            disabled={!item.playbookExists}
                            title={
                              item.playbookExists
                                ? '继续这局'
                                : '剧本文件已被删除或移走，无法继续；逐字稿仍可导出'
                            }
                          >
                            继续
                          </button>
                          <button
                            type="button"
                            className="btn tiny ghost"
                            onClick={() => void exportSession(item)}
                            disabled={exportingSessionId === item.id}
                          >
                            {exportingSessionId === item.id ? '导出中…' : '逐字稿'}
                          </button>
                          <button
                            type="button"
                            className="btn tiny ghost"
                            onClick={() => void removeSession(item)}
                            disabled={deletingSessionId === item.id}
                          >
                            {deletingSessionId === item.id ? '删除中…' : '删除'}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {view.kind === 'wizard' && (
            <PlaybookWizard
              initial={wizardInput}
              busy={drafting}
              error={draftError}
              onSubmit={(input) => {
                setWizardInput(input)
                void generate(input)
              }}
              onCancel={() => setView({ kind: 'library' })}
            />
          )}

          {view.kind === 'preview' && (
            <PlaybookPreview
              draft={view.draft}
              busy={saving}
              regenerating={drafting}
              error={saveError ?? draftError}
              onAccept={() => void acceptDraft(view.draft)}
              onRegenerate={() => void generate(view.input)}
              onBack={() => {
                setWizardInput(view.input)
                setView({ kind: 'wizard' })
              }}
            />
          )}

          {view.kind === 'edit' && (
            <PlaybookEditor
              playbook={view.playbook}
              busy={savingEdit}
              error={editError}
              onSave={(draft) => void saveEdit(draft)}
              onBack={() => setView({ kind: 'library' })}
            />
          )}

          {view.kind === 'cast' && (
            <CastPicker
              playbook={view.playbook}
              busy={starting}
              error={startError}
              onStart={(castId) => void startSession(view.playbook, castId)}
              onBack={() => setView({ kind: 'library' })}
            />
          )}

          {view.kind === 'table' && (
            <PlayTable
              sessionId={view.sessionId}
              onExit={() => {
                setView({ kind: 'library' })
                void refreshLibrary()
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

interface CastPickerProps {
  playbook: api.Playbook
  busy: boolean
  error: string | null
  onStart: (castId: string) => void
  onBack: () => void
}

function CastPicker(props: CastPickerProps) {
  const [castId, setCastId] = useState(props.playbook.cast[0]?.id ?? '')

  return (
    <div className="play-cast-picker">
      <div className="play-cast-head">
        <h3>{props.playbook.title}</h3>
        <p className="play-hint">
          选一个人进入故事。其余角色由 AI 主持人扮演；你不知道他们藏着什么。
        </p>
      </div>

      {props.error && <div className="play-error">{props.error}</div>}

      <div className="play-cast-grid">
        {props.playbook.cast.map((role) => (
          <button
            key={role.id}
            type="button"
            className={role.id === castId ? 'play-cast-card selectable selected' : 'play-cast-card selectable'}
            onClick={() => setCastId(role.id)}
          >
            <div className="play-cast-name">
              {role.name}
              {role.role && <span className="play-cast-role">{role.role}</span>}
              {role.secret && <span className="play-tag warn">有秘密</span>}
            </div>
            <p className="play-cast-text">{role.public}</p>
            {role.goals.length > 0 && (
              <p className="play-cast-goals">你的目标：{role.goals.join('；')}</p>
            )}
          </button>
        ))}
      </div>

      <div className="play-preview-foot">
        <button type="button" className="btn ghost" onClick={props.onBack}>
          返回剧本库
        </button>
        <button
          type="button"
          className="btn"
          disabled={!castId || props.busy}
          onClick={() => props.onStart(castId)}
        >
          {props.busy ? '正在开局…' : '以这个角色开局'}
        </button>
      </div>
    </div>
  )
}
