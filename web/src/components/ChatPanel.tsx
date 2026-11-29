import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import {
  ApiError,
  CARD_ROLE_FALLBACK,
  CARD_ROLE_PRESETS,
  streamChat,
  type CardInput,
  type CardRecord,
  type ChatContextKind,
  type ChatContextMeta,
  type ChatMessage,
} from '../api/client'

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
  /** 存为卡片：由 App 调接口并刷新卡片流 */
  onCreateCard: (input: CardInput) => Promise<void>
}

interface ChatItem extends ChatMessage {
  id: number
  /** 流被中断时为 true，界面上要说明这段话没写完 */
  incomplete?: boolean
  /** 这条回答用到多少上下文 */
  context?: ChatContextMeta
  /** 后端确认收到的卡片张数：让"设定到底有没有送进去"可见 */
  cardCount?: number
}

/** 与后端 MAX_CONTEXT_CHARS 对齐，仅用于提前告知截断，不参与真实裁剪。 */
const CONTEXT_NOTICE_CHARS = 20000
/** delta 到 UI 的合流间隔。每个 token 都重渲染一次 Markdown 会把主线程打满。 */
const FLUSH_INTERVAL_MS = 110
const STICK_THRESHOLD_PX = 48

const STARTERS = ['这段节奏是不是拖了？', '这个人物的动机站得住吗？', '帮我想三个结尾方向']

interface CardDraft {
  messageId: number
  name: string
  role: string
  summary: string
  status: string
}

/** 从一条回答里抽出可直接当"一句话设定"的文本：第一段、剥掉 Markdown 标记。 */
function toSummary(content: string): string {
  const line = content
    .split('\n')
    .map((raw) => raw.trim())
    .find((raw) => raw.length > 0 && !/^[-*_]{3,}$/.test(raw))
  if (!line) return ''
  return line
    .replace(/^[#>\-*+\d.、\s]+/, '')
    .replace(/[*_`]/g, '')
    .slice(0, 200)
}

/**
 * 一键填表：只用规则猜，不调模型。
 *
 * 编辑体的回答以「【一、纯动作收束】」开头，这本身就是一张「设定」卡的名字；
 * 没有方括号时退到引号里的短名词（多半是人名），按「配角」处理。
 * 猜错一眼看得出来、改两个字就行，比等模型编一个无法解释的名字快。
 */
function suggestFields(content: string): { name: string; role: string } {
  const head = content.trim().slice(0, 400)

  const bracket = /^【([^】\n]{2,24})】/.exec(head)
  if (bracket) {
    const cleaned = bracket[1]
      .replace(/^[一二三四五六七八九十\d]+\s*[、.．:：]\s*/, '')
      .trim()
    if (cleaned) return { name: cleaned.slice(0, 20), role: '设定' }
  }

  const quoted = /[「“]([^」”\n]{2,8})[」”]/.exec(head)
  if (quoted) return { name: quoted[1].trim(), role: '配角' }

  return { name: '', role: '配角' }
}

export function ChatPanel({
  hasApiKey,
  file,
  docText,
  selectionText,
  cards,
  seed,
  onCreateCard,
}: ChatPanelProps) {
  const [items, setItems] = useState<ChatItem[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attach, setAttach] = useState<ChatContextKind>('none')

  const [cardDraft, setCardDraft] = useState<CardDraft | null>(null)
  const [cardSaving, setCardSaving] = useState(false)
  const [cardError, setCardError] = useState<string | null>(null)
  const [savedCards, setSavedCards] = useState<Record<number, string>>({})

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stickRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const bufferRef = useRef('')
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
    setItems((prev) => {
      if (prev.length === 0) return prev
      const last = prev[prev.length - 1]
      if (last.role !== 'assistant' || last.content === text) return prev
      return [...prev.slice(0, -1), { ...last, content: text }]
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
        },
        (event) => {
          if (event.type === 'meta') {
            const meta = event.context
            setItems((prev) =>
              prev.map((item) =>
                item.id === pendingId
                  ? { ...item, context: meta, cardCount: event.cards ?? 0 }
                  : item,
              ),
            )
          } else if (event.type === 'delta') {
            bufferRef.current += event.text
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
    setItems([])
    setError(null)
    setDraft('')
  }

  const toggleAttach = (kind: Exclude<ChatContextKind, 'none'>) => {
    setAttach((prev) => (prev === kind ? 'none' : kind))
  }

  const openCardForm = (item: ChatItem) => {
    setCardError(null)
    const suggestion = suggestFields(item.content)
    setCardDraft({
      messageId: item.id,
      name: suggestion.name,
      role: suggestion.role,
      summary: toSummary(item.content),
      status: '',
    })
  }

  const submitCard = async () => {
    if (!cardDraft || cardSaving) return
    if (!cardDraft.name.trim() || !cardDraft.summary.trim()) {
      setCardError('名称和一句话设定都要填')
      return
    }

    setCardSaving(true)
    setCardError(null)
    const messageId = cardDraft.messageId
    const name = cardDraft.name.trim()

    try {
      await onCreateCard({
        name,
        role: cardDraft.role === CARD_ROLE_FALLBACK ? '' : cardDraft.role,
        summary: cardDraft.summary.trim(),
        status: cardDraft.status.trim(),
      })
      setSavedCards((prev) => ({ ...prev, [messageId]: name }))
      setCardDraft(null)
    } catch (err) {
      setCardError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setCardSaving(false)
    }
  }

  const selectionCount = selectionText.length
  const docCount = docText.length

  return (
    <div className="chat-panel">
      <div className="chat-list" ref={listRef} onScroll={handleScroll}>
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
          <div key={item.id} className={`chat-msg ${item.role}`}>
            <div className={`chat-bubble ${item.role}`}>
              {item.role === 'user' ? (
                <span className="chat-plain">{item.content}</span>
              ) : item.content ? (
                <div className="markdown-body">
                  <ReactMarkdown>{item.content}</ReactMarkdown>
                </div>
              ) : (
                <span className="chat-typing">思考中…</span>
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

            {item.role === 'assistant' &&
              item.content.trim().length > 0 &&
              !sending &&
              (savedCards[item.id] ? (
                <div className="chat-note">已存入卡片库：{savedCards[item.id]}</div>
              ) : (
                <button type="button" className="chat-card-btn" onClick={() => openCardForm(item)}>
                  存为卡片
                </button>
              ))}

            {cardDraft?.messageId === item.id && (
              <div className="card-form">
                <div className="card-form-hint">已按这条回答预填，改完直接保存</div>
                <div className="card-form-row">
                  <input
                    className="card-form-input"
                    value={cardDraft.name}
                    onChange={(event) =>
                      setCardDraft({ ...cardDraft, name: event.target.value })
                    }
                    placeholder="名称，如「沈砚」"
                    autoFocus
                    spellCheck={false}
                  />
                  <select
                    className="card-form-select"
                    value={cardDraft.role}
                    onChange={(event) =>
                      setCardDraft({ ...cardDraft, role: event.target.value })
                    }
                  >
                    {CARD_ROLE_PRESETS.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                    <option value={CARD_ROLE_FALLBACK}>{CARD_ROLE_FALLBACK}</option>
                  </select>
                </div>

                <textarea
                  className="card-form-input"
                  rows={2}
                  value={cardDraft.summary}
                  onChange={(event) =>
                    setCardDraft({ ...cardDraft, summary: event.target.value })
                  }
                  placeholder="一句话设定：能被下次生成直接用的那种"
                  spellCheck={false}
                />

                <div className="card-form-row">
                  <input
                    className="card-form-input"
                    value={cardDraft.status}
                    onChange={(event) =>
                      setCardDraft({ ...cardDraft, status: event.target.value })
                    }
                    placeholder="状态，如「活跃」（可空）"
                    spellCheck={false}
                  />
                </div>

                {cardError && <div className="chat-note error">{cardError}</div>}

                <div className="card-form-actions">
                  <button
                    type="button"
                    className="btn tiny ghost"
                    onClick={() => {
                      setCardDraft(null)
                      setCardError(null)
                    }}
                    disabled={cardSaving}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn tiny primary"
                    onClick={() => void submitCard()}
                    disabled={cardSaving}
                  >
                    {cardSaving ? '保存中…' : '保存'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {hasApiKey === false && (
        <div className="alert warn">后端未检测到 API Key，请在 server/.env 填写后重启。</div>
      )}
      {error && <div className="alert error">{error}</div>}

      <div className="chat-compose">
        {cards.length > 0 && (
          <div className="chat-cards">
            <span className="chat-cards-label">带入设定</span>
            {cards.map((card) => (
              <span key={card.file} className="card-chip">
                {card.name}
              </span>
            ))}
            <span className="chat-cards-note">只带一句话设定，正文不进讨论</span>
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
    </div>
  )
}
