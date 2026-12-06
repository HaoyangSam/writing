import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import * as api from '../../api/client'

// 探讨区带着完整的 Markdown 渲染链，不打开就不加载。
const ChatPanel = lazy(() =>
  import('../ChatPanel').then((module) => ({ default: module.ChatPanel })),
)

interface StoryboardProps {
  active: boolean
  cards: api.CardRecord[]
  cardsLoading: boolean
  hasApiKey: boolean | null
  chapterOptions: Array<{ file: string; title: string }>
  /** 写作区当前打开的文件：追加剧情时用于提示与自动刷新 */
  activeFile: string | null
  activeDirty: boolean
  /** 探讨区「存为卡片」走 App 的同一条链路 */
  onCreateCardApi: (input: api.CardInput) => Promise<api.CardRecord>
  onCreateCard: () => void
  onEditCard: (card: api.CardRecord) => void
  /** 删除人物卡：返回 true 表示真的删了，故事板据此清掉选中与连线 */
  onDeleteCard: (card: api.CardRecord) => Promise<boolean>
  /** 在写作区打开某一章：人物档案里的章节可以直接点进去 */
  onOpenChapter: (file: string) => void
  onRefreshCards: () => void
  onContentWritten: (file: string) => void
}

const MIN_POS = 0.06
const MAX_POS = 0.94

function clampPos(value: number): number {
  return Math.min(MAX_POS, Math.max(MIN_POS, Math.round(value * 10000) / 10000))
}

function newEdgeId(): string {
  return `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 故事板：人物来自卡片，关系在这里绘制。
 *
 * - 节点位置与关系只存在内存里，点「保存」才写 studio/storyboard.json；
 * - 关系指向的卡片被删掉时，读取会提示、保存会清理，不留下半截数据；
 * - 「探讨」只聊天，「写一段」才产出剧情草稿，草稿由人改完再决定追加到哪一章。
 */
export function Storyboard(props: StoryboardProps) {
  const { active, cards } = props

  const [nodes, setNodes] = useState<Record<string, api.StoryboardNode>>({})
  const [edges, setEdges] = useState<api.StoryboardEdge[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [dirty, setDirty] = useState(false)

  const [selectedFile, setSelectedFile] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)

  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  const [linkTarget, setLinkTarget] = useState('')
  const [linkLabel, setLinkLabel] = useState('')
  const [linkIntensity, setLinkIntensity] = useState(3)
  const [linkNote, setLinkNote] = useState('')

  const [chatMounted, setChatMounted] = useState(false)
  const [discussOpen, setDiscussOpen] = useState(false)
  const [seed, setSeed] = useState<{ id: number; text: string } | null>(null)

  const [expandInstruction, setExpandInstruction] = useState('')
  const [expandSource, setExpandSource] = useState('')
  const [expandText, setExpandText] = useState('')
  const [expanding, setExpanding] = useState(false)
  const [expandError, setExpandError] = useState<string | null>(null)
  const [expandTruncated, setExpandTruncated] = useState(false)
  const [appendTarget, setAppendTarget] = useState('')
  const [appending, setAppending] = useState(false)
  const [appendNotice, setAppendNotice] = useState<string | null>(null)

  const canvasRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<string | null>(null)
  const expandAbortRef = useRef<AbortController | null>(null)
  const loadedRef = useRef(false)

  const cardByFile = useMemo(() => {
    const map = new Map<string, api.CardRecord>()
    for (const card of cards) map.set(card.file, card)
    return map
  }, [cards])

  const nameOf = useCallback(
    (file: string) => cardByFile.get(file)?.name ?? file.replace(/\.md$/i, ''),
    [cardByFile],
  )

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await api.fetchStoryboard()
      setNodes(data.nodes ?? {})
      setEdges(data.edges ?? [])
      setWarning(data.warning)
      setMissing(data.missing)
      setDirty(false)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '读取故事板失败')
    } finally {
      setLoading(false)
    }
  }, [])

  // 首次切到故事板才拉数据；之后保留内存里的未保存修改。
  useEffect(() => {
    if (!active || loadedRef.current) return
    loadedRef.current = true
    void load()
  }, [active, load])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!appendNotice) return
    const timer = window.setTimeout(() => setAppendNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [appendNotice])

  /** 没有保存过位置的卡片按圆周排开；拖动后才写进 nodes。 */
  const positions = useMemo(() => {
    const map: Record<string, api.StoryboardNode> = {}
    const total = Math.max(cards.length, 1)
    const radius = cards.length <= 3 ? 0.26 : 0.34
    cards.forEach((card, index) => {
      const saved = nodes[card.file]
      if (saved) {
        map[card.file] = saved
        return
      }
      const angle = (Math.PI * 2 * index) / total - Math.PI / 2
      map[card.file] = {
        x: clampPos(0.5 + Math.cos(angle) * radius),
        y: clampPos(0.5 + Math.sin(angle) * radius),
      }
    })
    return map
  }, [cards, nodes])

  const edgeViews = useMemo(
    () =>
      edges
        .map((edge) => {
          const from = positions[edge.from]
          const to = positions[edge.to]
          if (!from || !to) return null
          return {
            edge,
            from,
            to,
            midX: (from.x + to.x) / 2,
            midY: (from.y + to.y) / 2,
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    [edges, positions],
  )

  const selectedCard = selectedFile ? cardByFile.get(selectedFile) ?? null : null
  const selectedRelations = selectedFile
    ? edges.filter((edge) => edge.from === selectedFile || edge.to === selectedFile)
    : []

  /** 选中人物 + 直接相连的人，最多 3 个：既够 AI 理解关系，又不超过注入上限。 */
  const focusGroup = useMemo(() => {
    if (!selectedFile) return []
    const files = [selectedFile]
    for (const edge of edges) {
      if (edge.from === selectedFile && !files.includes(edge.to)) files.push(edge.to)
      if (edge.to === selectedFile && !files.includes(edge.from)) files.push(edge.from)
    }
    return files
      .map((file) => cardByFile.get(file))
      .filter((card): card is api.CardRecord => Boolean(card))
      .slice(0, api.MAX_PROMPT_CARDS)
  }, [selectedFile, edges, cardByFile])

  const relationContext = useMemo(() => {
    if (focusGroup.length === 0) return ''
    const files = new Set(focusGroup.map((card) => card.file))
    const lines = focusGroup.map(
      (card) => `- ${card.name}${card.role ? `（${card.role}）` : ''}：${card.summary}`,
    )
    const relations = edges
      .filter((edge) => files.has(edge.from) && files.has(edge.to))
      .map(
        (edge) =>
          `- ${nameOf(edge.from)} → ${nameOf(edge.to)}：${edge.label || '未命名关系'}${
            edge.note ? `；${edge.note}` : ''
          }（强度 ${edge.intensity}/5）`,
      )
    return [
      '【人物】',
      ...lines,
      relations.length > 0 ? '【关系】' : '',
      ...relations,
    ]
      .filter(Boolean)
      .join('\n')
  }, [focusGroup, edges, nameOf])

  /**
   * 扩写用的人物上下文：关系图之外，再带一段人物卡正文。
   * 只带摘要时模型容易把人物写成「标签」；摘录能让语气、习惯和旧事一起进提示词。
   */
  const characterContext = useMemo(() => {
    if (!selectedCard) return relationContext
    const body = selectedCard.body.replace(/\s+/g, ' ').trim().slice(0, 800)
    if (!body) return relationContext
    return `${relationContext}\n\n【${selectedCard.name} 的档案摘录】\n${body}`
  }, [relationContext, selectedCard])

  const selectNode = (file: string) => {
    setSelectedFile(file)
    setSelectedEdgeId(null)
    setLinkTarget('')
    setAppendNotice(null)
  }

  const startDrag = (event: ReactPointerEvent<HTMLButtonElement>, file: string) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = file
    selectNode(file)
  }

  const moveDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const file = dragRef.current
    const canvas = canvasRef.current
    if (!file || !canvas) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const x = clampPos((event.clientX - rect.left) / rect.width)
    const y = clampPos((event.clientY - rect.top) / rect.height)
    setNodes((prev) => {
      const current = prev[file]
      if (current && current.x === x && current.y === y) return prev
      return { ...prev, [file]: { x, y } }
    })
    setDirty(true)
  }

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const addRelation = () => {
    if (!selectedFile || !linkTarget || linkTarget === selectedFile) return
    const label = linkLabel.trim()
    const duplicate = edges.some(
      (edge) => edge.from === selectedFile && edge.to === linkTarget && edge.label === label,
    )
    if (duplicate) {
      setSaveError('这条关系已经有了；方向不同可以各建一条。')
      return
    }
    const edge: api.StoryboardEdge = {
      id: newEdgeId(),
      from: selectedFile,
      to: linkTarget,
      label,
      intensity: linkIntensity,
      note: linkNote.trim(),
    }
    setEdges((prev) => [...prev, edge])
    setSelectedEdgeId(edge.id)
    setLinkLabel('')
    setLinkNote('')
    setDirty(true)
    setSaveError(null)
  }

  const removeRelation = (id: string) => {
    setEdges((prev) => prev.filter((edge) => edge.id !== id))
    if (selectedEdgeId === id) setSelectedEdgeId(null)
    setDirty(true)
  }

  /**
   * 删人物卡：确认与接口都在 App 的 removeCard 里，这里只处理删除成功后的本地清理。
   * 关系必须一起从图上摘掉——卡片都没了，留一条线指向空气只会让人困惑。
   */
  const deleteSelectedCard = async () => {
    if (!selectedCard) return
    const removed = await props.onDeleteCard(selectedCard)
    if (!removed) return
    const file = selectedCard.file
    setEdges((prev) => prev.filter((edge) => edge.from !== file && edge.to !== file))
    setNodes((prev) => {
      if (!(file in prev)) return prev
      const next = { ...prev }
      delete next[file]
      return next
    })
    setSelectedFile(null)
    setSelectedEdgeId(null)
    setExpandInstruction('')
    setExpandText('')
    setAppendNotice(null)
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    setSaveError(null)
    try {
      const result = await api.saveStoryboard({ nodes, edges })
      setNodes(result.data.nodes)
      setEdges(result.data.edges)
      setDirty(false)
      setMissing([])
      setWarning(null)
      setNotice(
        result.dropped > 0
          ? `已保存；${result.dropped} 条关系因指向已删除的角色被丢弃`
          : '关系已保存到 studio/storyboard.json',
      )
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '保存故事板失败')
    } finally {
      setSaving(false)
    }
  }

  const openDiscuss = () => {
    if (!selectedFile) return
    const intro = [
      '我们在故事板上讨论这几个人，不要复述设定，直接给可用的走向。',
      relationContext,
      '',
      '我想推演：',
    ]
      .filter((line) => line !== '')
      .join('\n')
    setSeed({ id: Date.now(), text: intro })
    setChatMounted(true)
    setDiscussOpen(true)
  }

  const runExpand = async () => {
    if (expanding) return
    const instruction = expandInstruction.trim()
    if (!instruction) {
      setExpandError('先写下这段剧情要发生什么')
      return
    }
    setExpanding(true)
    setExpandError(null)
    setExpandTruncated(false)
    setExpandText('')
    const controller = new AbortController()
    expandAbortRef.current = controller
    let truncated = false
    try {
      // 可选参考章节：只取结尾 1500 字，让模型顺着已有语气与现场续，而不是凭空开新场景。
      let tail = ''
      if (expandSource) {
        const source = await api.readFile(expandSource)
        tail = source.content.trim().slice(-1500)
      }

      const context = [
        characterContext,
        tail ? `【参考上文｜${expandSource}，只续语气与现场，不要照抄】\n${tail}` : '',
      ]
        .filter(Boolean)
        .join('\n\n')

      await api.streamExpand(
        {
          instruction,
          context,
          cards: focusGroup.map(({ name, role, summary }) => ({ name, role, summary })),
        },
        (event) => {
          if (event.type === 'delta') {
            setExpandText((prev) => prev + event.text)
          } else if (event.type === 'truncated') {
            truncated = true
            setExpandTruncated(true)
          } else if (event.type === 'error') {
            setExpandError(event.message ?? '生成失败')
          }
        },
        controller.signal,
      )
    } catch (error) {
      if ((error as Error).name !== 'AbortError') {
        setExpandError(error instanceof Error ? error.message : '生成失败')
      }
    } finally {
      if (expandAbortRef.current === controller) expandAbortRef.current = null
      setExpanding(false)
      if (truncated) setExpandTruncated(true)
    }
  }

  const appendToChapter = async () => {
    if (!appendTarget || !expandText.trim() || appending) return
    setAppending(true)
    setAppendNotice(null)
    setExpandError(null)
    try {
      const file = await api.readFile(appendTarget)
      const body = `${file.content.trimEnd()}\n\n${expandText.trim()}\n`
      await api.writeFile(appendTarget, body, file.mtime)
      const sameAsOpen = props.activeFile === appendTarget
      setAppendNotice(
        sameAsOpen && props.activeDirty
          ? `已追加到「${appendTarget}」。该章在写作区有未保存修改，回去后先重新打开它，避免覆盖这次追加。`
          : `已追加到「${appendTarget}」的末尾。`,
      )
      props.onContentWritten(appendTarget)
    } catch (error) {
      setExpandError(error instanceof Error ? error.message : '追加失败')
    } finally {
      setAppending(false)
    }
  }

  return (
    <main className="storyboard-main" hidden={!active}>
      <div className="sb-head">
        <div>
          <div className="sb-title">故事板</div>
          <div className="sb-sub">
            人物来自卡片。拖节点摆位置，连关系写「谁和谁怎样」，再让 AI 把它扩成剧情。
          </div>
        </div>
        <div className="sb-head-actions">
          <button type="button" className="btn ghost" onClick={props.onCreateCard}>
            新建人物
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setNotice(null)
              props.onRefreshCards()
              void load()
            }}
            disabled={loading || saving}
            title="重新读取卡片与已保存的关系；未保存的改动会丢失"
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void save()}
            disabled={!dirty || saving}
          >
            {saving ? '保存中…' : dirty ? '保存关系' : '已保存'}
          </button>
        </div>
      </div>

      {(notice || warning || loadError || saveError || missing.length > 0) && (
        <div className="sb-notices">
          {notice && <div className="sb-notice">{notice}</div>}
          {warning && <div className="sb-notice warn">{warning}</div>}
          {loadError && <div className="sb-notice error">{loadError}</div>}
          {saveError && <div className="sb-notice error">{saveError}</div>}
          {missing.length > 0 && (
            <div className="sb-notice warn">
              有 {missing.length} 个角色已不在卡片里：{missing.join('、')}。相关关系保存时会被清理。
            </div>
          )}
        </div>
      )}

      <div className="sb-body">
        <aside className="sb-cast">
          <div className="sb-panel-title">人物</div>
          {props.cardsLoading && cards.length === 0 ? (
            <div className="sb-empty">读取卡片…</div>
          ) : cards.length === 0 ? (
            <div className="sb-empty">
              还没有人物卡片。
              <button type="button" className="btn tiny" onClick={props.onCreateCard}>
                建第一个人物
              </button>
            </div>
          ) : (
            <ul className="sb-cast-list">
              {cards.map((card) => (
                <li key={card.file}>
                  <button
                    type="button"
                    className={selectedFile === card.file ? 'sb-cast-item active' : 'sb-cast-item'}
                    onClick={() => selectNode(card.file)}
                  >
                    <span className="sb-cast-name">{card.name}</span>
                    <span className="sb-cast-role">{api.displayRole(card.role)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <div className="sb-canvas-wrap">
          <div className="sb-canvas" ref={canvasRef}>
            <svg
              className="sb-edges"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {edgeViews.map(({ edge, from, to }) => (
                <line
                  key={edge.id}
                  x1={from.x * 1000}
                  y1={from.y * 1000}
                  x2={to.x * 1000}
                  y2={to.y * 1000}
                  className={
                    selectedEdgeId === edge.id
                      ? 'sb-edge active'
                      : edge.from === selectedFile || edge.to === selectedFile
                        ? 'sb-edge near'
                        : 'sb-edge'
                  }
                  strokeWidth={1 + edge.intensity * 0.8}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>

            {edgeViews
              .filter(({ edge }) => edge.label)
              .map(({ edge, midX, midY }) => (
                <button
                  key={`label-${edge.id}`}
                  type="button"
                  className={selectedEdgeId === edge.id ? 'sb-edge-label active' : 'sb-edge-label'}
                  style={{ left: `${midX * 100}%`, top: `${midY * 100}%` }}
                  onClick={() => {
                    setSelectedEdgeId(edge.id)
                    setSelectedFile(null)
                  }}
                  title={`${nameOf(edge.from)} → ${nameOf(edge.to)}${
                    edge.note ? `：${edge.note}` : ''
                  }`}
                >
                  {edge.label}
                </button>
              ))}

            {cards.map((card) => {
              const pos = positions[card.file]
              if (!pos) return null
              return (
                <button
                  key={card.file}
                  type="button"
                  className={
                    selectedFile === card.file ? 'sb-node active' : 'sb-node'
                  }
                  style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
                  onPointerDown={(event) => startDrag(event, card.file)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onDoubleClick={() => props.onEditCard(card)}
                  title="拖动摆位置；双击编辑人物卡"
                >
                  <span className="sb-node-name">{card.name}</span>
                  <span className="sb-node-role">{api.displayRole(card.role)}</span>
                </button>
              )
            })}

            {cards.length === 0 && (
              <div className="sb-canvas-empty">
                人物卡会出现在这里。先建 2–3 个角色，再画他们之间的关系。
              </div>
            )}

            <div className="sb-canvas-hint">拖动节点摆位置 · 双击节点改人物 · 下方连线写关系</div>
          </div>
        </div>

        <aside className="sb-detail">
          {selectedCard ? (
            <>
              <div className="sb-detail-head">
                <div>
                  <div className="sb-detail-name">{selectedCard.name}</div>
                  <div className="sb-detail-meta">
                    {api.displayRole(selectedCard.role)}
                    {selectedCard.status ? ` · ${selectedCard.status}` : ''}
                  </div>
                </div>
                <div className="sb-detail-head-actions">
                  <button
                    type="button"
                    className="btn tiny ghost"
                    onClick={() => props.onEditCard(selectedCard)}
                  >
                    编辑卡
                  </button>
                  <button
                    type="button"
                    className="btn tiny danger"
                    onClick={() => void deleteSelectedCard()}
                    title="移进 studio/cards/.trash/；图上的连线会一起消失"
                  >
                    删除
                  </button>
                </div>
              </div>

              <p className="sb-summary">{selectedCard.summary || '这张卡还没有一句话设定。'}</p>

              {/* 关联章节直接可点：从人物档案一步跳到写作区，不用记住文件名 */}
              <div className="sb-chapter-line">
                {selectedCard.chapters.length > 0 ? (
                  <>
                    <span className="sb-chapter-label">关联章节</span>
                    <div className="sb-chapter-list">
                      {selectedCard.chapters.map((file) => (
                        <button
                          key={file}
                          type="button"
                          className="sb-chapter-chip"
                          onClick={() => props.onOpenChapter(file)}
                          title={`在写作区打开 ${file}`}
                        >
                          {props.chapterOptions.find((item) => item.file === file)?.title ??
                            file.replace(/\.md$/i, '')}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <span className="sb-detail-hint">
                    这张卡还没关联章节，可在「编辑卡」里关联。
                  </span>
                )}
              </div>
              <div className="sb-detail-actions">
                <button type="button" className="btn" onClick={openDiscuss}>
                  和 AI 探讨
                </button>
                <span className="sb-detail-hint">带上选中人物与直接相连的关系</span>
              </div>

              <div className="sb-block">
                <div className="sb-block-title">关系（{selectedRelations.length}）</div>
                {selectedRelations.length === 0 ? (
                  <div className="sb-empty small">还没有关系。在下面选一个人连起来。</div>
                ) : (
                  <ul className="sb-rel-list">
                    {selectedRelations.map((edge) => {
                      const outgoing = edge.from === selectedFile
                      const other = outgoing ? edge.to : edge.from
                      return (
                        <li key={edge.id} className="sb-rel-item">
                          <div className="sb-rel-main">
                            <span className="sb-rel-dir">{outgoing ? '→' : '←'}</span>
                            <span className="sb-rel-name">{nameOf(other)}</span>
                            <span className="sb-rel-label">{edge.label || '未命名关系'}</span>
                            <span className="sb-rel-intensity">{'●'.repeat(edge.intensity)}</span>
                          </div>
                          {edge.note && <div className="sb-rel-note">{edge.note}</div>}
                          <button
                            type="button"
                            className="sb-rel-remove"
                            onClick={() => removeRelation(edge.id)}
                          >
                            删除
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>

              <div className="sb-block">
                <div className="sb-block-title">加一条关系</div>
                <div className="sb-link-form">
                  <select
                    className="sb-input"
                    value={linkTarget}
                    onChange={(event) => setLinkTarget(event.target.value)}
                  >
                    <option value="">连到谁…</option>
                    {cards
                      .filter((card) => card.file !== selectedFile)
                      .map((card) => (
                        <option key={card.file} value={card.file}>
                          {card.name}
                        </option>
                      ))}
                  </select>
                  <input
                    className="sb-input"
                    value={linkLabel}
                    maxLength={40}
                    placeholder="关系词：旧友 / 债主 / 杀父之仇"
                    onChange={(event) => setLinkLabel(event.target.value)}
                  />
                  <label className="sb-link-row">
                    <span>强度</span>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      value={linkIntensity}
                      onChange={(event) => setLinkIntensity(Number(event.target.value))}
                    />
                    <span>{linkIntensity}/5</span>
                  </label>
                  <input
                    className="sb-input"
                    value={linkNote}
                    maxLength={500}
                    placeholder="备注（可选）：这条关系的由来或现状"
                    onChange={(event) => setLinkNote(event.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={addRelation}
                    disabled={!linkTarget || linkTarget === selectedFile}
                  >
                    添加关系
                  </button>
                </div>
              </div>

              <div className="sb-block grow">
                <div className="sb-block-title">写一段剧情</div>
                <div className="sb-append-row">
                  <select
                    className="sb-input"
                    value={expandSource}
                    onChange={(event) => setExpandSource(event.target.value)}
                    title="选一章作为上文参考，只取结尾 1500 字"
                  >
                    <option value="">参考上文：不参考</option>
                    {props.chapterOptions.map((item) => (
                      <option key={item.file} value={item.file}>
                        {item.title}
                        {item.file === props.activeFile ? '（当前打开）' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <textarea
                  className="sb-textarea"
                  rows={3}
                  value={expandInstruction}
                  maxLength={2000}
                  placeholder="例如：林在雨夜发现周的账本，逼他承认这笔钱去了哪里"
                  onChange={(event) => setExpandInstruction(event.target.value)}
                  spellCheck={false}
                />
                <div className="sb-link-row">
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void runExpand()}
                    disabled={expanding || !expandInstruction.trim()}
                  >
                    {expanding ? '生成中…' : '生成剧情'}
                  </button>
                  {expanding && (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => expandAbortRef.current?.abort()}
                    >
                      停止
                    </button>
                  )}
                  <span className="sb-detail-hint">
                    {focusGroup.length > 0
                      ? `会带上 ${focusGroup.map((card) => card.name).join('、')}`
                      : '先选中一个人物'}
                  </span>
                </div>
                {expandError && <div className="sb-inline-error">{expandError}</div>}
                {expandTruncated && (
                  <div className="sb-inline-error">生成达到长度上限，草稿可能不完整，可手动补齐。</div>
                )}
                {(expandText || expanding) && (
                  <>
                    <textarea
                      className="sb-textarea result"
                      rows={8}
                      value={expandText}
                      onChange={(event) => setExpandText(event.target.value)}
                      readOnly={expanding}
                      spellCheck={false}
                    />
                    <div className="sb-append-row">
                      <select
                        className="sb-input"
                        value={appendTarget}
                        onChange={(event) => setAppendTarget(event.target.value)}
                      >
                        <option value="">追加到哪一章…</option>
                        {props.chapterOptions.map((item) => (
                          <option key={item.file} value={item.file}>
                            {item.title}
                            {item.file === props.activeFile ? '（当前打开）' : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void appendToChapter()}
                        disabled={!appendTarget || !expandText.trim() || appending}
                      >
                        {appending ? '追加中…' : '追加到章末'}
                      </button>
                    </div>
                    <div className="sb-detail-hint">
                      草稿只在你点「追加」时才写进正文；写之前可以在这里直接改。
                    </div>
                  </>
                )}
                {appendNotice && <div className="sb-notice">{appendNotice}</div>}
              </div>
            </>
          ) : (
            <div className="sb-empty">
              <div>选一个人物，查看关系、开探讨，或把想法写成剧情。</div>
              {cards.length > 0 && (
                <div className="sb-detail-hint">
                  图上拖动节点不会改卡片；关系只有点右上角「保存关系」才落盘。
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* 探讨抽屉：首次打开后常驻，切走再回来对话还在 */}
      {chatMounted && (
        <div className="sb-drawer" hidden={!discussOpen}>
          <div className="sb-drawer-head">
            <div>
              <div className="sb-drawer-title">和 AI 探讨</div>
              <div className="sb-drawer-sub">
                {focusGroup.length > 0
                  ? `人物：${focusGroup.map((card) => card.name).join('、')}`
                  : '从故事板选一个人物'}
              </div>
            </div>
            <button
              type="button"
              className="btn tiny ghost"
              onClick={() => setDiscussOpen(false)}
            >
              收起
            </button>
          </div>
          <div className="sb-drawer-body">
            <Suspense fallback={<div className="sb-empty">正在准备探讨区…</div>}>
              <ChatPanel
                hasApiKey={props.hasApiKey}
                file={null}
                docText=""
                selectionText=""
                cards={focusGroup}
                seed={seed}
                onCreateCard={props.onCreateCardApi}
                chapterOptions={props.chapterOptions}
              />
            </Suspense>
          </div>
        </div>
      )}
    </main>
  )
}
