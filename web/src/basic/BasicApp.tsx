import { useCallback, useEffect, useState } from 'react'
import * as api from '../api/client'
import { BasicGenerate } from './BasicGenerate'
import { BasicHome } from './BasicHome'
import { BasicPlay } from './BasicPlay'
import './basic.css'

interface BasicAppProps {
  /** 带着当前局进专业版；不传就从首页开始 */
  onOpenPro: (sessionId?: string) => void
}

type View =
  | { kind: 'home' }
  | { kind: 'play'; sessionId: string }
  | { kind: 'generate' }

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '出了点问题，请稍后再试'
}

/**
 * 基础版：只有「选一个故事」和「进入故事」。
 *
 * 首页不出现文件、卡片、剧本、任务这些词；所有能力都藏在故事后面。
 * 数据仍然落在同一份 studio/ 里，切到专业版可以接着改成小说。
 */
export function BasicApp({ onOpenPro }: BasicAppProps) {
  const [view, setView] = useState<View>({ kind: 'home' })
  const [demos, setDemos] = useState<api.BasicDemo[]>([])
  const [sessions, setSessions] = useState<api.SessionSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null)
  const [startingDemoId, setStartingDemoId] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [demoResult, sessionResult] = await Promise.all([
        api.listBasicDemos(),
        api.listSessions(),
      ])
      setDemos(demoResult.demos)
      setSessions(sessionResult.sessions)
    } catch (error) {
      setLoadError(messageOf(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    api
      .getHealth()
      .then((health) => setHasApiKey(health.hasApiKey))
      .catch(() => setHasApiKey(null))
  }, [refresh])

  const startDemo = async (demo: api.BasicDemo, castId: string, playerName: string) => {
    if (startingDemoId) return
    setStartingDemoId(demo.id)
    setStartError(null)
    try {
      const result = await api.startBasicDemo(demo.id, castId, playerName)
      setView({ kind: 'play', sessionId: result.session.id })
      void refresh()
    } catch (error) {
      setStartError(messageOf(error))
    } finally {
      setStartingDemoId(null)
    }
  }

  if (view.kind === 'play') {
    return (
      <BasicPlay
        sessionId={view.sessionId}
        onExit={() => {
          setView({ kind: 'home' })
          void refresh()
        }}
        onOpenPro={() => onOpenPro(view.sessionId)}
      />
    )
  }

  if (view.kind === 'generate') {
    return (
      <BasicGenerate
        onBack={() => setView({ kind: 'home' })}
        onStarted={(sessionId) => {
          setView({ kind: 'play', sessionId })
          void refresh()
        }}
      />
    )
  }

  if (loading && demos.length === 0 && !loadError) {
    return (
      <div className="basic-shell">
        <div className="basic-bg" aria-hidden />
        <div className="basic-loading">
          <span className="basic-loading-mark" />
          <p>正在点灯……</p>
        </div>
      </div>
    )
  }

  return (
    <BasicHome
      demos={demos}
      sessions={sessions}
      hasApiKey={hasApiKey}
      loadError={loadError}
      startError={startError}
      startingDemoId={startingDemoId}
      onRetry={refresh}
      onStartDemo={(demo, castId, playerName) => void startDemo(demo, castId, playerName)}
      onResume={(sessionId) => setView({ kind: 'play', sessionId })}
      onGenerate={() => {
        setStartError(null)
        setView({ kind: 'generate' })
      }}
      onOpenPro={() => onOpenPro()}
    />
  )
}
