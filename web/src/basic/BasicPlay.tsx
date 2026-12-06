import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as api from '../api/client'
import { ThemeToggle } from '../components/ThemeToggle'

interface BasicPlayProps {
  sessionId: string
  onExit: () => void
  onOpenPro: () => void
}

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '世界暂时没有回应，请再试一次'
}

/**
 * 把一段文字逐字亮出来。
 *
 * 只在需要「这一回合刚刚发生」时启用；读档回来时所有历史直接显示，
 * 不让用户坐着看一整局重播。
 */
function useTypewriter(text: string, animate: boolean) {
  const [count, setCount] = useState(animate ? 0 : text.length)

  useEffect(() => {
    if (!animate) {
      setCount(text.length)
      return
    }
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      setCount(text.length)
      return
    }
    setCount(0)
    // 长段落按比例加快：150 帧左右读完，手感比固定 20ms/字稳定。
    const step = Math.max(1, Math.ceil(text.length / 150))
    const timer = window.setInterval(() => {
      setCount((prev) => {
        const next = Math.min(text.length, prev + step)
        if (next >= text.length) window.clearInterval(timer)
        return next
      })
    }, 22)
    return () => window.clearInterval(timer)
  }, [text, animate])

  return { shown: text.slice(0, count), done: count >= text.length }
}

function NarrationBlock(props: {
  text: string
  animate: boolean
  dialogue: api.SessionDialogue[]
  action?: string
  turn?: number
  scrollRef?: React.RefObject<HTMLDivElement | null>
}) {
  const { shown, done } = useTypewriter(props.text, props.animate)
  // 打字机没读完时先不显示对话：让它像真的有人在等你听完。
  const showDialogue = !props.animate || done

  // 逐字渲染时内容高度持续变化，直接在每次 shown 更新后贴底，
  // 不依赖 ResizeObserver 的异步时机——这是最稳的跟随。
  useLayoutEffect(() => {
    if (!props.animate) return
    const el = props.scrollRef?.current
    if (el) el.scrollTop = el.scrollHeight
  }, [shown, props.animate, props.scrollRef])

  return (
    <div className={props.animate ? 'bp-turn fresh' : 'bp-turn'}>
      {typeof props.turn === 'number' && (
        <div className="bp-turn-mark">
          <span>第 {props.turn} 回合</span>
        </div>
      )}
      {props.action && (
        <div className="bp-you">
          <span className="bp-you-label">你</span>
          <span>{props.action}</span>
        </div>
      )}
      <p className="bp-narration">{shown}</p>
      {showDialogue &&
        props.dialogue.map((line, index) => (
          <p key={index} className="bp-dialogue">
            <span className="bp-speaker">{line.speaker}</span>
            <span>{line.text}</span>
          </p>
        ))}
    </div>
  )
}

export function BasicPlay({ sessionId, onExit, onOpenPro }: BasicPlayProps) {
  const [session, setSession] = useState<api.SessionRecord | null>(null)
  const [playbook, setPlaybook] = useState<api.Playbook | null>(null)
  const [events, setEvents] = useState<api.SessionEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [acting, setActing] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [animatedTurn, setAnimatedTurn] = useState<number | null>(null)
  const [flash, setFlash] = useState<{ title: string; location: string } | null>(null)
  const [castOpen, setCastOpen] = useState(false)
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const colRef = useRef<HTMLDivElement | null>(null)
  /** 贴底＝用户没手动往上翻；贴底时新内容与打字机增长才自动跟着滚 */
  const stickBottomRef = useRef(true)
  /** 程序触发的滚动（scrollToBottom）期间置 true，避免 scroll 事件把 stick 误判成 false。
      打字机增长很快，程序滚到底的瞬间内容可能又长高了几像素，几何已不在底部——
      只有真正的用户滚动（滚轮/触摸）才应关掉 stick。 */
  const programmaticRef = useRef(false)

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
    api
      .getHealth()
      .then((health) => setHasApiKey(health.hasApiKey))
      .catch(() => setHasApiKey(null))
  }, [])

  // 直接给 scrollTop 赋值：永远即时到位，不受 CSS scroll-behavior 影响。
  // 优先滚 .bp-scroll（基础版故事页的真正滚动容器），拿不到再退回 documentElement。
  // 标记 programmaticRef，让紧随其后的 scroll 事件不改写 stick（见 updateStick）。
  const scrollToBottom = useCallback((_smooth: boolean) => {
    const el = scrollRef.current
    programmaticRef.current = true
    if (el) {
      el.scrollTop = el.scrollHeight
    } else {
      document.documentElement.scrollTop = document.documentElement.scrollHeight
    }
    // scroll 事件是同步派发的；再留 120ms 窗口，把后续 rAF/setTimeout 的跟随也罩住。
    window.setTimeout(() => {
      programmaticRef.current = false
    }, 120)
  }, [])

  // 贴底检测：内部容器 .bp-scroll 在滚就用它的几何，否则退回 window。
  // 用户手动往上翻就别抢回滚；离底部 120px 内算贴底。
  useEffect(() => {
    const updateStick = () => {
      // 程序滚动（scrollToBottom）触发的 scroll 事件：不改写 stick。
      // 否则打字机增长的瞬间会被判成"不在底部"，把贴底状态错误关掉。
      if (programmaticRef.current) return
      const el = scrollRef.current
      let atBottom: boolean
      if (el && el.scrollHeight > el.clientHeight + 2) {
        atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
      } else {
        atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120
      }
      stickBottomRef.current = atBottom
    }
    const el = scrollRef.current
    window.addEventListener('scroll', updateStick, { passive: true })
    el?.addEventListener('scroll', updateStick, { passive: true })
    return () => {
      window.removeEventListener('scroll', updateStick)
      el?.removeEventListener('scroll', updateStick)
    }
  }, [])

  // 打字机逐字增长会不断撑高内容：用 ResizeObserver 盯着内容列，贴底就即时跟随。
  // 这里用 auto 而不是 smooth——逐字渲染本身就是动画，再叠平滑滚动会打架。
  useEffect(() => {
    const col = colRef.current
    if (!col) return
    const ro = new ResizeObserver(() => {
      if (stickBottomRef.current) scrollToBottom(false)
    })
    ro.observe(col)
    return () => ro.disconnect()
  }, [scrollToBottom])

  // 新回合到来 / 世界开始回应 / 结局出现：强制贴底。
  // 用 useLayoutEffect 在绘制前同步滚（此刻 scrollHeight 已含新内容），并即时跳转（auto），
  // 不用 smooth——CSS 上的 scroll-behavior:smooth + 内容突变会让平滑动画被打断、停在半路。
  useLayoutEffect(() => {
    stickBottomRef.current = true
    scrollToBottom(false)
    const raf = requestAnimationFrame(() => scrollToBottom(false))
    return () => cancelAnimationFrame(raf)
  }, [events.length, acting, session?.state.ended, scrollToBottom])

  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(null), 2000)
    return () => window.clearTimeout(timer)
  }, [flash])

  const scene = playbook?.scenes.find((item) => item.id === session?.state.sceneId)
  const opening = playbook?.scenes.find((item) => item.id === session?.initial.state.sceneId)
  const lastEvent = events[events.length - 1]
  const ending = useMemo(
    () =>
      session?.state.ended
        ? playbook?.endings.find((item) => item.id === session.state.endingId)
        : undefined,
    [playbook, session],
  )

  const knownClues = useMemo(
    () =>
      session && playbook
        ? session.state.knownClues
            .map((id) => playbook.clues.find((clue) => clue.id === id))
            .filter((clue): clue is api.PlaybookClue => Boolean(clue))
        : [],
    [playbook, session],
  )

  const choices = useMemo(() => {
    if (!playbook || session?.state.ended) return []
    if (lastEvent && lastEvent.suggestedActions.length > 0) return lastEvent.suggestedActions
    if (events.length === 0 && playbook.openingChoices.length > 0) return playbook.openingChoices
    return ['先仔细观察四周', '和在场的人搭话', '往最不对劲的地方走']
  }, [events.length, lastEvent, playbook, session?.state.ended])

  const submit = useCallback(
    async (raw: string) => {
      const action = raw.trim()
      if (!action || acting || !session || session.state.ended) return
      const beforeScene = session.state.sceneId
      setActing(true)
      setActionError(null)
      try {
        const result = await api.actOnSession(sessionId, action)
        setSession(result.session)
        setPlaybook(result.playbook)
        setEvents((prev) => [...prev, result.event])
        setAnimatedTurn(result.event.turn)
        setInput('')
        // 新内容一进来就贴底：下一帧 + 60ms 后各补一次，兜住布局晚稳定的情况。
        stickBottomRef.current = true
        requestAnimationFrame(() => scrollToBottom(false))
        window.setTimeout(() => scrollToBottom(false), 60)
        if (result.event.stateAfter.sceneId !== beforeScene) {
          const nextScene = result.playbook.scenes.find(
            (item) => item.id === result.event.stateAfter.sceneId,
          )
          if (nextScene) setFlash({ title: nextScene.title, location: nextScene.location })
        }
      } catch (error) {
        setActionError(messageOf(error))
      } finally {
        setActing(false)
      }
    },
    [acting, session, sessionId, scrollToBottom],
  )

  if (loading) {
    return (
      <div className="basic-shell">
        <div className="basic-bg" aria-hidden />
        <div className="basic-loading">
          <span className="basic-loading-mark" />
          <p>正在翻开这一页……</p>
        </div>
      </div>
    )
  }

  if (loadError || !session || !playbook) {
    return (
      <div className="basic-shell">
        <div className="basic-bg" aria-hidden />
        <div className="bp-error-screen">
          <p>{loadError ?? '这个故事暂时打不开'}</p>
          <button type="button" className="basic-btn primary" onClick={onExit}>
            回到书架
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="basic-shell bp-shell">
      <div className={`basic-bg bp-bg cover-${playbook.id.startsWith('demo-mountain') ? 'post' : 'harbor'}`} aria-hidden>
        <div className="basic-bg-glow one" />
        <div className="basic-bg-glow two" />
        <div className="basic-bg-grain" />
      </div>

      <header className="bp-top">
        <button type="button" className="basic-link" onClick={onExit}>
          ← 离开
        </button>
        <div className="bp-title">
          <strong>{playbook.title}</strong>
          <span>{scene?.title ?? opening?.title ?? '序章'}</span>
        </div>
        <div className="bp-top-actions">
          <button type="button" className="basic-link" onClick={() => setCastOpen((prev) => !prev)}>
            人物
          </button>
          <button type="button" className="basic-link" onClick={onOpenPro} title="带着这一局去专业版写成小说">
            写成小说 →
          </button>
          <ThemeToggle />
        </div>
      </header>

      <div className="bp-scroll" ref={scrollRef}>
        <div className="bp-column" ref={colRef}>
          {opening?.readAloud && (
            <NarrationBlock
              text={opening.readAloud}
              animate={events.length === 0}
              dialogue={[]}
              scrollRef={scrollRef}
            />
          )}

          {events.map((event) => (
            <NarrationBlock
              key={event.turn}
              text={event.narration}
              animate={event.turn === animatedTurn}
              dialogue={event.dialogue}
              action={event.action}
              turn={event.turn}
              scrollRef={scrollRef}
            />
          ))}

          {acting && (
            <div className="bp-thinking">
              <span className="bp-dot" />
              <span className="bp-dot" />
              <span className="bp-dot" />
              <em>世界正在回应</em>
            </div>
          )}

          {ending && (
            <div className="bp-ending">
              <span className="bp-ending-kicker">// ENDING</span>
              <h2>{ending.title}</h2>
              <p>{ending.summary}</p>
              <div className="bp-ending-actions">
                <button type="button" className="basic-btn primary" onClick={onExit}>
                  回到书架
                </button>
                <button type="button" className="basic-btn ghost" onClick={onOpenPro}>
                  把这局写成小说
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <footer className="bp-foot">
        {actionError && <div className="basic-notice error">{actionError}</div>}
        {hasApiKey === false && !session.state.ended && (
          <div className="basic-notice warn">
            还没有配置 AI Key，当前只能看开场。去专业版配置后，故事才会继续回应你。
          </div>
        )}
        {knownClues.length > 0 && (
          <div className="bp-clues">
            <span className="bp-clues-label">已知</span>
            {knownClues.map((clue) => (
              <span key={clue.id} className="bp-clue">
                {clue.title}
              </span>
            ))}
          </div>
        )}

        {!session.state.ended && (
          <div className="bp-choices">
            <div className="bp-choice-label">
              <span className="basic-eyebrow">// CHOOSE</span>
              你会怎么做？
            </div>
            <div className="bp-choice-grid">
              {choices.map((choice, index) => (
                <button
                  key={`${index}-${choice}`}
                  type="button"
                  className="bp-choice"
                  disabled={acting}
                  onClick={() => void submit(choice)}
                >
                  <span className="bp-choice-index">{String(index + 1).padStart(2, '0')}</span>
                  <span>{choice}</span>
                </button>
              ))}
            </div>
            <div className="bp-free">
              <input
                type="text"
                value={input}
                maxLength={2000}
                disabled={acting}
                placeholder="或者，自己说一句话……"
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void submit(input)
                  }
                }}
              />
              <button
                type="button"
                className="basic-btn primary"
                disabled={acting || !input.trim()}
                onClick={() => void submit(input)}
              >
                {acting ? '……' : '行动'}
              </button>
            </div>
          </div>
        )}
      </footer>

      {flash && (
        <div className="bp-scene-flash" aria-hidden>
          <span>{flash.title}</span>
          {flash.location && <em>{flash.location}</em>}
        </div>
      )}

      {castOpen && (
        <div className="bp-cast-backdrop" onClick={() => setCastOpen(false)}>
          <aside className="bp-cast" onClick={(event) => event.stopPropagation()}>
            <header>
              <span>登场人物</span>
              <button type="button" className="sheet-close" onClick={() => setCastOpen(false)}>
                ×
              </button>
            </header>
            {playbook.cast.map((role) => (
              <article
                key={role.id}
                className={role.id === session.player.castId ? 'bp-cast-card me' : 'bp-cast-card'}
              >
                <div className="bp-cast-head">
                  <strong>{role.id === session.player.castId ? session.player.name : role.name}</strong>
                  <span>{role.role}</span>
                </div>
                <p>{role.public}</p>
                {role.id === session.player.castId && <em>你</em>}
              </article>
            ))}
          </aside>
        </div>
      )}
    </div>
  )
}
