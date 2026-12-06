import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CARD_ROLE_FALLBACK, CARD_ROLE_PRESETS, type CardRecord } from '../api/client'

export interface CardDraft {
  name: string
  role: string
  summary: string
  status: string
  body: string
  chapters: string[]
}

interface CardFormProps {
  /** null = 关闭；'create' = 新建；CardRecord = 编辑这一张 */
  target: 'create' | CardRecord | null
  /**
   * 预填初值。target === 'create' 时全量生效；编辑已有卡时，seed 里非空的字段
   * 会覆盖卡片原值（用于状态更新建议等场景）。父层用 key 重挂载灌初值，不用
   * effect 回写——那会把正在敲的字冲掉。
   */
  seed?: CardDraft | null
  /** 预填的理由：告诉作者哪一行会被带进生成，为什么有些字段是空的 */
  notice?: string | null
  /** 新建时默认挂上的章节：通常就是当前打开的这一章 */
  defaultChapter?: string | null
  /** 大纲里的章节，按章节顺序；关联章节只能从这里选 */
  chapterOptions: Array<{ file: string; title: string }>
  busy: boolean
  error: string | null
  onSubmit: (draft: CardDraft) => void
  /** 另存为新卡：前端唯一的「改名」路径——文件名是实体 ID，不跟着名字跑 */
  onDuplicate: (draft: CardDraft) => void
  onClose: () => void
}

const EMPTY: CardDraft = {
  name: '',
  // 新建默认「设定」而不是「主角」：绝大多数卡先是一句设定，
  // 默认主角会让卡片流里堆满没被确认过的主角。
  role: '设定',
  summary: '',
  status: '',
  body: '',
  chapters: [],
}

const MAX_NAME = 40
const MAX_SUMMARY = 600

function toDraft(
  card: CardRecord | null,
  seed?: CardDraft | null,
  defaultChapter?: string | null,
): CardDraft {
  if (card) {
    const base: CardDraft = {
      name: card.name,
      role: card.role,
      summary: card.summary,
      status: card.status,
      body: card.body,
      chapters: [...card.chapters],
    }
    // 编辑模式下，seed 里非空的字段会覆盖——用于 B3 状态更新建议等预填场景。
    // 只覆盖非空字段，避免 seed 的空值把卡片已有内容冲掉。
    if (seed) {
      if (seed.name) base.name = seed.name
      if (seed.role) base.role = seed.role
      if (seed.summary) base.summary = seed.summary
      if (seed.status) base.status = seed.status
      if (seed.body) base.body = seed.body
      if (seed.chapters.length) base.chapters = [...seed.chapters]
    }
    return base
  }

  const draft = seed
    ? { ...EMPTY, ...seed, chapters: [...seed.chapters] }
    : { ...EMPTY, chapters: [] }

  // 新建时默认挂到当前章：从正文/探讨里摘下来的卡，八成就是给这一章用的。
  if (defaultChapter && draft.chapters.length === 0) {
    draft.chapters = [defaultChapter]
  }
  return draft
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
export function CardForm({
  target,
  seed,
  notice,
  defaultChapter,
  chapterOptions,
  busy,
  error,
  onSubmit,
  onDuplicate,
  onClose,
}: CardFormProps) {
  const card = target !== null && target !== 'create' ? target : null
  const [draft, setDraft] = useState<CardDraft>(() => toDraft(card, seed, defaultChapter))
  const [chapterQuery, setChapterQuery] = useState('')
  // 新建时把「状态 / 正传 / 章节」收起来；编辑已有卡或摘录带了正传时展开。
  const [showMore, setShowMore] = useState(
    () =>
      Boolean(card) ||
      Boolean(seed && (seed.status.trim() || seed.body.trim() || seed.chapters.length > 0)),
  )
  const initialRef = useRef(draft)
  const nameRef = useRef<HTMLInputElement>(null)

  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(initialRef.current),
    [draft],
  )

  const requestClose = useCallback(() => {
    if (busy) return
    if (dirty && !window.confirm('卡片内容还没保存，确定放弃？')) return
    onClose()
  }, [busy, dirty, onClose])

  useEffect(() => {
    if (!target) return
    const timer = window.setTimeout(() => nameRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [target])

  const titleByFile = useMemo(
    () => new Map(chapterOptions.map((item) => [item.file, item.title])),
    [chapterOptions],
  )

  // 手改文件或删掉正文后留下的引用：照样列出来，让作者知道该清哪一条
  const orphanChapters = draft.chapters.filter((file) => !titleByFile.has(file))

  const visibleChapters = useMemo(() => {
    const query = chapterQuery.trim().toLowerCase()
    if (!query) return chapterOptions
    return chapterOptions.filter(
      (item) => item.title.toLowerCase().includes(query) || item.file.toLowerCase().includes(query),
    )
  }, [chapterOptions, chapterQuery])

  const toggleChapter = (file: string) => {
    setDraft((current) => {
      const has = current.chapters.includes(file)
      return {
        ...current,
        chapters: has
          ? current.chapters.filter((item) => item !== file)
          : [...current.chapters, file],
      }
    })
  }

  // Esc 必须能关，而且要在捕获阶段抢在 CodeMirror 和专注模式前面
  useEffect(() => {
    if (!target) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      requestClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [target, requestClose])

  if (!target) return null

  const set = <K extends keyof CardDraft>(key: K, value: CardDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }))

  const canSubmit = draft.name.trim().length > 0 && draft.summary.trim().length > 0 && !busy

  return (
    <div className="card-editor-backdrop" onClick={requestClose}>
      <div
        className="card-editor"
        role="dialog"
        aria-modal="true"
        aria-label={card ? '编辑卡片' : '新建卡片'}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="card-editor-head">
          <div>
            <div className="card-editor-title">
              {card ? '编辑卡片' : seed ? '沉淀为卡片' : '新建卡片'}
            </div>
            {card && (
              <div className="card-editor-sub">
                <code className="card-file">{card.file}</code>
              </div>
            )}
          </div>
          <button className="history-close" onClick={requestClose} disabled={busy} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="card-editor-body">
          {notice && <div className="card-editor-notice">{notice}</div>}

          <div className="card-editor-grid">
            <label className="field">
              <span className="field-label">
                名称
                <span className="field-count">必填</span>
              </span>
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
                placeholder="设定 / 主角 / 配角"
                onChange={(event) => set('role', event.target.value)}
              />
              <datalist id="card-role-presets">
                {CARD_ROLE_PRESETS.map((role) => (
                  <option key={role} value={role} />
                ))}
                <option value={CARD_ROLE_FALLBACK} />
              </datalist>
            </label>
          </div>

          <label className="field">
            <span className="field-label">
              一句话设定
              <span className="field-count">
                必填 · {draft.summary.length}/{MAX_SUMMARY}
              </span>
            </span>
            <textarea
              className="field-textarea"
              rows={3}
              value={draft.summary}
              maxLength={MAX_SUMMARY}
              disabled={busy}
              placeholder={
                seed ? '一句话提炼核心设定' : '六十七岁，右手三根手指没了，修表只用右手。'
              }
              onChange={(event) => set('summary', event.target.value)}
            />
            <span className="field-hint">生成与探讨只带这一行，要生效的事必须写在这里。</span>
          </label>

          <button
            type="button"
            className="card-editor-more"
            onClick={() => setShowMore((value) => !value)}
          >
            {showMore ? '收起补充档案' : '补充档案（可选）：状态 / 正传 / 章节'}
          </button>

          {showMore && (
            <>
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
                <span className="field-hint">只存档，不进提示词。</span>
              </label>

              <div className="field">
                <span className="field-label">
                  关联章节
                  <span className="field-count">
                    {draft.chapters.length > 0 ? `已挂 ${draft.chapters.length} 章` : '未挂任何章节'}
                  </span>
                </span>

                {(draft.chapters.length > 0 || orphanChapters.length > 0) && (
                  <div className="chapter-chips">
                    {draft.chapters.map((file) => {
                      const title = titleByFile.get(file)
                      return (
                        <span
                          key={file}
                          className={title ? 'chapter-chip' : 'chapter-chip orphan'}
                          title={title ? file : `正文里已经没有这个文件：${file}`}
                        >
                          {title ?? `已失效 · ${file}`}
                          <button
                            type="button"
                            onClick={() => toggleChapter(file)}
                            disabled={busy}
                            aria-label={`移除 ${title ?? file}`}
                          >
                            ×
                          </button>
                        </span>
                      )
                    })}
                  </div>
                )}

                {chapterOptions.length === 0 && (
                  <span className="field-hint">还没有章节：先在 workspace/ 写一个带 # 标题的 .md。</span>
                )}
                {chapterOptions.length > 0 && (
                  <>
                    <input
                      className="field-input chapter-picker-search"
                      value={chapterQuery}
                      onChange={(event) => setChapterQuery(event.target.value)}
                      placeholder="搜索章节名…"
                      spellCheck={false}
                      disabled={busy}
                    />
                    <div className="chapter-picker">
                      {visibleChapters.map((item) => {
                        const checked = draft.chapters.includes(item.file)
                        return (
                          <label
                            key={item.file}
                            className={checked ? 'chapter-option checked' : 'chapter-option'}
                            title={item.file}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={() => toggleChapter(item.file)}
                            />
                            <span className="chapter-option-title">{item.title}</span>
                          </label>
                        )
                      })}
                      {visibleChapters.length === 0 && (
                        <div className="chapter-option empty">没有匹配的章节</div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {error && <div className="alert error compact">{error}</div>}
        </div>

        <footer className="card-editor-foot">
          {card && (
            <button
              className="btn ghost card-editor-dup"
              onClick={() => {
                // 名字没改就自动加「·副本」：否则这个按钮点下去必然撞重名。
                const original = card.name.trim()
                const current = draft.name.trim()
                onDuplicate({
                  ...draft,
                  name: current === original ? `${current}·副本` : current,
                })
              }}
              disabled={busy || !canSubmit}
              title="用当前内容另建一张卡；名字没改会自动加「·副本」"
            >
              另存为新卡
            </button>
          )}
          <button className="btn ghost" onClick={requestClose} disabled={busy}>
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
