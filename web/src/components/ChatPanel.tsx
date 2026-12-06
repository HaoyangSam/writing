import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  ApiError,
  extractCardFields,
  streamChat,
  type CardInput,
  type CardRecord,
  type ChatContextKind,
  type ChatContextMeta,
  type ChatMessage,
} from '../api/client'
import { captureNotice, draftFromFragment, draftFromReply, isMethodCapture } from '../cardCapture'
import { readStorage, writeStorage } from '../lib/storage'
import { isHintDone, markHintDone, shouldHintChatCapture } from '../onboarding/hints'
import { CardForm, type CardDraft } from './CardForm'

interface ChatPanelProps {
  hasApiKey: boolean | null
  file: string | null
  /** 编辑器内存里的当前章全文，用于「附带全章」 */
  docText: string
  /** 编辑器当前选区，用于「附带选区」 */
  selectionText: string
  /** 左栏勾选的卡片：和生成注入同一批，进讨论的提示词 */
  cards: CardRecord[]
  /** 从卡片「和它聊聊」递进来的一次性开场白 */
  seed: { id: number; text: string } | null
  /** 存为卡片：由 App 调接口、刷新卡片流，成功后把新卡回传给探讨区做标记 */
  onCreateCard: (input: CardInput) => Promise<CardRecord>
  /** 关联章节的候选：只有大纲里真实存在的正文 */
  chapterOptions: Array<{ file: string; title: string }>
}

interface ChatItem extends ChatMessage {
  id: number
  /** 流被中断时为 true，界面上要说明这段话没写完 */
  incomplete?: boolean
  /** 这条回答用到多少上下文 */
  context?: ChatContextMeta
  /** 后端确认收到的卡片张数：让"设定到底有没有送进去"可见 */
  cardCount?: number
  /**
   * 思考过程。与 content 物理分离：不参与存卡、不参与下一轮上下文、
   * 不参与任何会被写进正文的路径，只在这条气泡里折叠显示。
   */
  reasoning?: string
  /** 这条回答实际用的模型与是否思考：换模型出问题时要能一眼看出 */
  model?: string
  thinking?: boolean
}

/** 与后端 MAX_CONTEXT_CHARS 对齐，仅用于提前告知截断，不参与真实裁剪。 */
const CONTEXT_NOTICE_CHARS = 20000
/** delta 到 UI 的合流间隔。每个 token 都重渲染一次 Markdown 会把主线程打满。 */
const FLUSH_INTERVAL_MS = 110
const STICK_THRESHOLD_PX = 48
/** 深度思考是显式开关，默认关：开一次要多等十几秒，不该在背后偷偷发生 */
const THINKING_KEY = 'writing.chatThinking'

const STARTERS = ['这段节奏是不是拖了？', '这个人物的动机站得住吗？', '帮我想三个结尾方向']

/** 划词浮标的位置：贴着选区的尾巴，别飞出屏幕 */
interface FragmentChip {
  messageId: number
  text: string
  top: number
  left: number
}

/** 正在沉淀的那张卡：来自哪条消息、预填什么、为什么这么预填 */
interface CaptureState {
  messageId: number
  draft: CardDraft
  notice: string | null
}

export function ChatPanel({
  hasApiKey,
  file,
  docText,
  selectionText,
  cards,
  seed,
  onCreateCard,
  chapterOptions,
}: ChatPanelProps) {
  const [items, setItems] = useState<ChatItem[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attach, setAttach] = useState<ChatContextKind>('none')
  const [thinking, setThinking] = useState(() => readStorage(THINKING_KEY) === '1')

  const toggleThinking = () => {
    setThinking((prev) => {
      const next = !prev
      writeStorage(THINKING_KEY, next ? '1' : '0')
      return next
    })
  }

  /** 划词浮标：只在回答里有了一段有效选区时出现 */
  const [fragment, setFragment] = useState<FragmentChip | null>(null)
  const [capture, setCapture] = useState<CaptureState | null>(null)
  const [captureSaving, setCaptureSaving] = useState(false)
  const [captureError, setCaptureError] = useState<string | null>(null)
  /** 每次打开表单换一个 key：CardForm 靠重挂载灌初值，不靠 effect 回写 */
  const [captureSeq, setCaptureSeq] = useState(0)
  /** AI 正在拆解这段文字的卡片字段：拆完才开表单，避免边敲边被回写冲掉 */
  const [captureExtracting, setCaptureExtracting] = useState(false)
  const [savedCards, setSavedCards] = useState<Record<number, string>>({})

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stickRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const bufferRef = useRef('')
  /** 思考过程的累积缓冲区：单独一条，永远不并进 bufferRef */
  const reasoningRef = useRef('')
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idRef = useRef(0)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      abortRef.current?.abort()
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current)
    }
  }, [])

  // 从卡片「和它聊聊」递进来的开场白：只预填，不自动发送——发出去的话得是作者自己的
  useEffect(() => {
    if (!seed) return
    setDraft(seed.text)
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      const length = inputRef.current?.value.length ?? 0
      inputRef.current?.setSelectionRange(length, length)
    }, 40)
    return () => window.clearTimeout(timer)
  }, [seed])

  // 把累积的文本一次性写进最后一条回答，避免每个 delta 都过一遍 Markdown 解析
  const flush = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const text = bufferRef.current
    const reasoning = reasoningRef.current
    setItems((prev) => {
      if (prev.length === 0) return prev
      const last = prev[prev.length - 1]
      if (last.role !== 'assistant') return prev
      if (last.content === text && last.reasoning === reasoning) return prev
      return [...prev.slice(0, -1), { ...last, content: text, reasoning }]
    })
  }, [])

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current) return
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null
      flush()
    }, FLUSH_INTERVAL_MS)
  }, [flush])

  // 只有用户还停在底部时才自动跟随，上翻阅读时不能把人拽回来
  const handleScroll = () => {
    const element = listRef.current
    if (!element) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    stickRef.current = distance <= STICK_THRESHOLD_PX
    // 浮标是 fixed 定位，列表一滚就跟内容分家了
    setFragment(null)
  }

  useEffect(() => {
    const element = listRef.current
    if (!element || !stickRef.current) return
    element.scrollTop = element.scrollHeight
  }, [items])

  const contextText =
    attach === 'selection' ? selectionText : attach === 'file' ? docText : ''

  const canSend =
    !sending && hasApiKey !== false && Boolean(file) && draft.trim().length > 0

  const send = async () => {
    if (!canSend) return

    const question = draft.trim()
    const history: ChatMessage[] = items
      .filter((item) => item.content.trim().length > 0)
      .map((item) => ({ role: item.role, content: item.content }))

    const userItem: ChatItem = { id: ++idRef.current, role: 'user', content: question }
    const pendingId = ++idRef.current

    setItems((prev) => [...prev, userItem, { id: pendingId, role: 'assistant', content: '' }])
    setDraft('')
    setError(null)
    setSending(true)
    bufferRef.current = ''
    reasoningRef.current = ''
    stickRef.current = true

    const controller = new AbortController()
    abortRef.current = controller
    let failed = false

    try {
      await streamChat(
        {
          messages: [...history, { role: 'user', content: question }],
          contextKind: attach,
          contextText,
          file: file ?? '',
          cards: cards.map((card) => ({
            name: card.name,
            role: card.role,
            summary: card.summary,
          })),
          // 显式开关：关着就传 false 而不是省略，否则后端会按默认走，
          // 用户以为自己关了、其实还在思考，是最难查的一类问题
          thinking,
          effort: 'high',
        },
        (event) => {
          if (event.type === 'meta') {
            const meta = event.context
            setItems((prev) =>
              prev.map((item) =>
                item.id === pendingId
                  ? {
                      ...item,
                      context: meta,
                      cardCount: event.cards ?? 0,
                      model: event.model,
                      thinking: event.thinking,
                    }
                  : item,
              ),
            )
          } else if (event.type === 'delta') {
            bufferRef.current += event.text
            scheduleFlush()
          } else if (event.type === 'reasoning') {
            // 只进 reasoningRef：它永远不会被拼进 content，也不会被存卡或回传
            reasoningRef.current += event.text
            scheduleFlush()
          } else if (event.type === 'truncated') {
            setError('回答达到长度上限被截断，可以让它接着说。')
          } else if (event.type === 'error') {
            failed = true
            setError(event.message ?? '对话失败')
          }
        },
        controller.signal,
      )
    } catch (err) {
      failed = true
      if (err instanceof ApiError) setError(err.message)
      else if ((err as Error)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : '对话失败')
      }
    } finally {
      flush()
      if (!aliveRef.current) return
      setSending(false)
      abortRef.current = null
      // 空回答且失败时留一条空气泡没有意义，直接删掉
      setItems((prev) => {
        const last = prev[prev.length - 1]
        if (!last || last.role !== 'assistant') return prev
        if (!last.content.trim() && failed) return prev.slice(0, -1)
        if (controller.signal.aborted && last.content.trim()) {
          return [...prev.slice(0, -1), { ...last, incomplete: true }]
        }
        return prev
      })
    }
  }

  const stop = () => abortRef.current?.abort()

  const reset = () => {
    abortRef.current?.abort()
    bufferRef.current = ''
    reasoningRef.current = ''
    setItems([])
    setError(null)
    setDraft('')
  }

  const toggleAttach = (kind: Exclude<ChatContextKind, 'none'>) => {
    setAttach((prev) => (prev === kind ? 'none' : kind))
  }

  /** 用户自己说过的话：预填名称时优先从这里取核心词，而不是从 AI 的小标题里抠。 */
  const lastUserText = () => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index].role === 'user') return items[index].content
    }
    return ''
  }

  const openCapture = async (messageId: number, raw: string, source: 'fragment' | 'reply') => {
    if (captureExtracting) return
    const userText = lastUserText()
    const ruleDraft =
      source === 'fragment' ? draftFromFragment(raw, userText) : draftFromReply(raw, userText)
    // 方法论判断和规则层共用一套：AI 给了 summary 也不让它进——它会跟着每一次生成跑
    const method = isMethodCapture(raw)
    const baseNotice = captureNotice(source, ruleDraft, raw)
    setCaptureError(null)

    // 没配 Key 就别让用户干等：直接用规则预填，行为和改之前完全一致
    if (hasApiKey === false) {
      setCaptureSeq((prev) => prev + 1)
      setCapture({ messageId, draft: ruleDraft, notice: baseNotice })
      return
    }

    setCaptureExtracting(true)
    let draft = ruleDraft
    let notice = baseNotice
    let failed = false
    try {
      const res = await extractCardFields({ raw, source, lastUserText: userText })
      const s = res.card
      // 规则保底，AI 覆盖非空字段；方法论时 summary 仍留空
      draft = {
        ...ruleDraft,
        name: s.name.trim() || ruleDraft.name,
        role: ['主角', '配角', '设定'].includes(s.role.trim()) ? s.role.trim() : ruleDraft.role,
        summary: method ? '' : s.summary.trim() || ruleDraft.summary,
        status: s.status.trim() || ruleDraft.status,
        // AI 给了档案就用 AI 的，否则保留规则留档的原文
        body: s.body.trim() || ruleDraft.body,
      }
      notice = '字段由 AI 从这段文字拆解，请核对后保存；「一句话设定」会跟着每一次生成跑。'
    } catch {
      // 任意失败（无 Key、并发满、模型抽风）都静默回退规则结果，不让存卡这条链路断
      failed = true
    } finally {
      if (!aliveRef.current) return
      setCaptureExtracting(false)
    }
    if (failed) {
      notice = baseNotice
        ? `${baseNotice}（AI 拆解不可用，已用规则预填）`
        : 'AI 拆解不可用，已用规则预填，请核对。'
    }
    setCaptureSeq((prev) => prev + 1)
    setCapture({ messageId, draft, notice })
  }

  const closeCapture = () => {
    if (captureSaving) return
    setCapture(null)
    setCaptureError(null)
  }

  const submitCapture = async (next: CardDraft) => {
    if (!capture || captureSaving) return
    if (!next.name.trim() || !next.summary.trim()) {
      setCaptureError('名称和一句话设定都要填')
      return
    }

    setCaptureSaving(true)
    setCaptureError(null)
    const messageId = capture.messageId

    try {
      const card = await onCreateCard({
        name: next.name.trim(),
        role: next.role.trim(),
        summary: next.summary.trim(),
        status: next.status.trim(),
        body: next.body,
        chapters: next.chapters,
      })
      setSavedCards((prev) => ({ ...prev, [messageId]: card.name }))
      // 他真的存成功一次了：这条教学任务完成，之后永远不再出现
      markHintDone('chatCapture')
      setCapture(null)
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setCaptureSaving(false)
    }
  }

  /**
   * 划词存卡：选区必须落在**同一条 AI 回答**里。
   * 跨消息、跨到用户自己的气泡都不认——那不是"从这条回答里摘一句"。
   */
  const handleSelection = useCallback(() => {
    // 生成中不提供划词存卡：内容在长，选区锚点会漂
    if (sending) return
    // mouseup 时浏览器有时还没把选区落定，等一拍再读
    window.setTimeout(() => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        setFragment(null)
        return
      }

      const text = selection.toString().trim()
      if (text.length < 2) {
        setFragment(null)
        return
      }

      const range = selection.getRangeAt(0)
      const elementOf = (node: Node): Element | null =>
        node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)

      const startMessage = elementOf(range.startContainer)?.closest('[data-chat-id]')
      const endMessage = elementOf(range.endContainer)?.closest('[data-chat-id]')
      if (!startMessage || startMessage !== endMessage) {
        setFragment(null)
        return
      }
      if (startMessage.getAttribute('data-chat-role') !== 'assistant') {
        setFragment(null)
        return
      }

      const id = Number(startMessage.getAttribute('data-chat-id'))
      if (!Number.isFinite(id)) {
        setFragment(null)
        return
      }

      const rect = range.getBoundingClientRect()
      setFragment({
        messageId: id,
        text,
        top: Math.min(rect.bottom + 8, window.innerHeight - 46),
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 168)),
      })
    }, 0)
  }, [sending])

  // 点别处、滚一下、按 Esc 都收起浮标：它只是划选后的一个临时动作
  useEffect(() => {
    if (!fragment) return

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null
      if (target?.closest('.chat-capture-chip')) return
      setFragment(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFragment(null)
    }

    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [fragment])

  // 生成过程中选区别扭：内容在长，锚点会漂，干脆不提供划词存卡
  useEffect(() => {
    if (sending) setFragment(null)
  }, [sending])

  const selectionCount = selectionText.length
  const docCount = docText.length

  /**
   * T1 首现提示：只在"第一条回答刚落定"这一秒出现。
   * 三个条件缺一不可：没教过（localStorage）、确实是第一条回答、不在生成中。
   * 生成中不弹，是因为那时气泡还在长，灰字会被挤来挤去。
   */
  const answerIds = items
    .filter((item) => item.role === 'assistant' && item.content.trim().length > 0)
    .map((item) => item.id)
  const showCaptureHint = shouldHintChatCapture(
    answerIds.length,
    sending,
    isHintDone('chatCapture'),
  )

  return (
    <div className="chat-panel">
      <div className="chat-list" ref={listRef} onScroll={handleScroll} onMouseUp={handleSelection}>
        {items.length === 0 && (
          <div className="chat-empty">
            <div className="side-empty-title">跟它讨论，不让它代笔</div>
            <p>
              它只看得到你勾选的上下文，看不到全书。要给成品，去「候选区」生成，
              再点接受——那边才有写盘权限。
            </p>
            <div className="chat-starters">
              {STARTERS.map((text) => (
                <button
                  key={text}
                  type="button"
                  className="chat-starter"
                  onClick={() => setDraft(text)}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}

        {items.map((item) => (
          <div
            key={item.id}
            className={`chat-msg ${item.role}`}
            data-chat-id={item.id}
            data-chat-role={item.role}
          >
            {/*
              思考过程只在气泡里折叠显示：折叠态是灰字，展开也只是灰字。
              它不进 content、不进存卡、不进下一轮上下文——三条都是硬约束。
            */}
            {item.role === 'assistant' && item.reasoning && (
              <details className="chat-think">
                <summary>
                  思考过程 · {item.reasoning.length} 字
                  {sending && !item.content ? ' · 进行中' : ''}
                </summary>
                <div className="chat-think-body">{item.reasoning}</div>
              </details>
            )}
            <div className={`chat-bubble ${item.role}`}>
              {item.role === 'user' ? (
                <span className="chat-plain">{item.content}</span>
              ) : item.content ? (
                <div className="markdown-body">
                  <ReactMarkdown>{item.content}</ReactMarkdown>
                </div>
              ) : (
                <span className="chat-typing">{item.reasoning ? '推理中…' : '思考中…'}</span>
              )}
            </div>

            {item.incomplete && <div className="chat-note">已中断，这段没写完</div>}
            {item.context && item.context.kind !== 'none' && (
              <div className="chat-note">
                附带{item.context.kind === 'selection' ? '选区' : '全章'} {item.context.chars} 字
                {item.context.truncated ? `，超出上限只送了 ${item.context.sentChars} 字` : ''}
              </div>
            )}
            {Boolean(item.cardCount) && (
              <div className="chat-note">带 {item.cardCount} 张人物设定</div>
            )}
            {item.thinking && item.model && (
              <div className="chat-note">深度思考 · {item.model}</div>
            )}

            {Boolean(savedCards[item.id]) && (
              <div className="chat-note">已存入卡片库：{savedCards[item.id]}</div>
            )}

            {/* 教一次就够：他学会划词之后，这行灰字永远不再出现 */}
            {showCaptureHint && answerIds[0] === item.id && (
              <div className="onboard-hint">选中其中一句 → 存为卡片</div>
            )}

            {/*
              整段存卡只在悬停时露头。每个气泡下面常年挂一个按钮太吵，
              但「整条回答」这个动作仍然要留在它自己那条消息上——挪到输入框上方，
              就说不清到底存的是哪一条了。划词存卡才是主路径。
            */}
            {item.role === 'assistant' &&
              item.content.trim().length > 0 &&
              !sending &&
              !savedCards[item.id] && (
                <div className="chat-msg-actions">
                  <button
                    type="button"
                    className="chat-capture-btn"
                    onClick={() => void openCapture(item.id, item.content, 'reply')}
                    disabled={captureExtracting}
                    title="把这条回答整体存进卡片（AI 先拆字段，方法论会进正传留档）"
                  >
                    {captureExtracting ? '拆解中…' : '整段存卡'}
                  </button>
                </div>
              )}
          </div>
        ))}
      </div>

      {hasApiKey === false && (
        <div className="alert warn">后端未检测到 API Key，请在 server/.env 填写后重启。</div>
      )}
      {error && <div className="alert error">{error}</div>}
      {captureExtracting && (
        <div className="alert info capture-extracting">AI 正在拆解卡片字段…</div>
      )}

      <div className="chat-compose">
        {cards.length > 0 && (
          <div className="chat-cards">
            <span className="chat-cards-label">带入设定</span>
            {cards.map((card) => (
              <span key={card.file} className="card-chip">
                {card.name}
              </span>
            ))}
          </div>
        )}

        <div className="chat-attach">
          <label className={selectionCount === 0 ? 'chip disabled' : 'chip'}>
            <input
              type="checkbox"
              checked={attach === 'selection'}
              disabled={selectionCount === 0}
              onChange={() => toggleAttach('selection')}
            />
            附带选区
            <span className="chip-meta">{selectionCount > 0 ? `${selectionCount} 字` : '未选中'}</span>
          </label>
          <label className={docCount === 0 ? 'chip disabled' : 'chip'}>
            <input
              type="checkbox"
              checked={attach === 'file'}
              disabled={docCount === 0}
              onChange={() => toggleAttach('file')}
            />
            附带全章
            <span className="chip-meta">
              {docCount > CONTEXT_NOTICE_CHARS ? `${docCount} 字·将截断` : `${docCount} 字`}
            </span>
          </label>
          <label className="chip" title="先推理再回答：更慢，但更适合查逻辑、想结构">
            <input
              type="checkbox"
              checked={thinking}
              disabled={sending}
              onChange={toggleThinking}
            />
            深度思考
            <span className="chip-meta">{thinking ? '开' : '关'}</span>
          </label>
        </div>

        <textarea
          ref={inputRef}
          className="chat-input"
          rows={3}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // 中文输入法组合期间按 Enter 是在选词，绝不能当成发送
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            void send()
          }}
          placeholder={
            file
              ? '说说你的想法，Enter 发送，Shift+Enter 换行'
              : '先从左侧打开一章，再开始讨论'
          }
          disabled={!file || sending}
          spellCheck={false}
        />

        <div className="chat-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={reset}
            disabled={items.length === 0 && !draft}
          >
            新对话
          </button>
          {sending ? (
            <button type="button" className="btn danger" onClick={stop}>
              停止
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => void send()} disabled={!canSend}>
              发送
            </button>
          )}
        </div>
      </div>

      {fragment && (
        <button
          type="button"
          className="chat-capture-chip"
          style={{ top: fragment.top, left: fragment.left }}
          // 按下时别让浏览器把选区收掉，否则点完才发现选中已经没了
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (captureExtracting) return
            void openCapture(fragment.messageId, fragment.text, 'fragment')
            setFragment(null)
            window.getSelection()?.removeAllRanges()
          }}
          title="只把选中的这一句存成卡片（AI 先拆字段）"
        >
          {captureExtracting ? '拆解中…' : '存为卡片'}
          <span>{fragment.text.length} 字</span>
        </button>
      )}

      {/*
        存卡表单用和卡片流同一个覆盖层组件：字段、校验、乐观锁、快照全是一套。
        这里曾经有个精简版内联表单，但它装不下正传与章节关联——从探讨里摘一张卡，
        八成是要挂到当前这一章的，存完再回去补一刀才是最烦的。
      */}
      <CardForm
        key={capture ? `capture-${captureSeq}` : 'closed'}
        target={capture ? 'create' : null}
        seed={capture?.draft ?? null}
        notice={capture?.notice ?? null}
        defaultChapter={file}
        chapterOptions={chapterOptions}
        busy={captureSaving}
        error={captureError}
        onSubmit={(next) => void submitCapture(next)}
        onDuplicate={(next) => void submitCapture(next)}
        onClose={closeCapture}
      />
    </div>
  )
}
