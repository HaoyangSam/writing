import { useCallback, useEffect, useState } from 'react'
import * as api from '../../api/client'

interface PlayHubProps {
  active: boolean
  hasApiKey: boolean | null
  onOpenWorkbench: (sessionId?: string) => void
}

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '读取记录失败'
}

/**
 * 专业版的「试玩」入口。
 *
 * 把原来藏在顶栏按钮里的开局能力抬成一个平级工作区：
 * 可以生成新剧本、打开剧本库，也可以直接续上一局。
 */
export function PlayHub(props: PlayHubProps) {
  const [sessions, setSessions] = useState<api.SessionSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await api.listSessions()
      setSessions(result.sessions)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!props.active) return
    void refresh()
  }, [props.active, refresh])

  return (
    <section className="play-hub" hidden={!props.active} aria-label="试玩">
      <div className="play-hub-hero">
        <span className="play-hub-kicker">试玩</span>
        <h1>先玩一局，再决定怎么写。</h1>
        <p>
          用几轮对话生成一局单人剧本杀，或者打开剧本库继续上次的故事。
          玩完可以把设定提炼成人物卡，回到「写故事」继续写。
        </p>
        <div className="play-hub-actions">
          <button
            type="button"
            className="btn primary"
            onClick={() => props.onOpenWorkbench()}
            disabled={props.hasApiKey === false}
            title={props.hasApiKey === false ? '需要先配置 API Key' : '打开剧本库与生成向导'}
          >
            打开剧本库
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={() => props.onOpenWorkbench()}
            disabled={props.hasApiKey === false}
          >
            生成新剧本
          </button>
        </div>
        {props.hasApiKey === false && (
          <p className="play-hub-hint">还没有配置 API Key：可以继续已保存的局，但无法生成新剧本或裁决新回合。</p>
        )}
      </div>

      <div className="play-hub-list">
        <header>
          <h2>最近的局</h2>
          <button type="button" className="btn tiny ghost" onClick={() => void refresh()} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </header>

        {error && <div className="alert error compact">{error}</div>}

        {!loading && sessions.length === 0 && (
          <div className="play-hub-empty">
            <p>还没有开局记录。点「打开剧本库」生成第一局，或从基础版带一局过来。</p>
          </div>
        )}

        <div className="play-hub-sessions">
          {sessions.map((item) => (
            <button
              key={item.id}
              type="button"
              className="play-hub-session"
              onClick={() => props.onOpenWorkbench(item.id)}
            >
              <div>
                <strong>{item.playbookTitle}</strong>
                <span>
                  {item.playerName || '未记录角色'}
                  {item.playerRole ? ` · ${item.playerRole}` : ''} · 第 {item.turn} 回合
                  {item.ended ? ' · 已完结' : ''}
                </span>
              </div>
              <span className="play-hub-go">{item.ended ? '回看' : '继续'} →</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
