import { useEffect, useState } from 'react'
import * as api from '../api/client'
import { ThemeToggle } from '../components/ThemeToggle'

interface BasicHomeProps {
  demos: api.BasicDemo[]
  sessions: api.SessionSummary[]
  hasApiKey: boolean | null
  loadError: string | null
  startError: string | null
  startingDemoId: string | null
  onRetry: () => void
  onStartDemo: (demo: api.BasicDemo, castId: string, playerName: string) => void
  onResume: (sessionId: string) => void
  onGenerate: () => void
  onOpenPro: () => void
}

interface SheetState {
  demo: api.BasicDemo
  castId: string
  name: string
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

/**
 * 基础版首页。
 *
 * 首屏只有三件事：两个能立刻玩的故事、一个现场生成入口、以及上次没走完的局。
 * 不出现任何文件或编辑概念——那些属于专业版。
 */
export function BasicHome(props: BasicHomeProps) {
  const [sheet, setSheet] = useState<SheetState | null>(null)

  useEffect(() => {
    if (!sheet) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSheet(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [sheet])

  const recording = props.sessions.slice(0, 3)
  const generatingReady = props.hasApiKey !== false

  return (
    <div className="basic-shell">
      <div className="ef-tri" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      <div className="basic-bg" aria-hidden>
        <div className="basic-bg-glow one" />
        <div className="basic-bg-glow two" />
        <div className="basic-bg-grain" />
      </div>

      <header className="basic-top">
        <div className="basic-brand">
          <span className="basic-brand-mark" />
          写作工作室
          <span className="basic-brand-tag">基础版</span>
        </div>
        <div className="basic-top-actions">
          <button type="button" className="basic-link" onClick={props.onOpenPro}>
            专业版 →
          </button>
          <ThemeToggle />
        </div>
      </header>

      <main className="basic-home">
        <section className="basic-hero">
          <p className="basic-kicker">// INTERACTIVE NARRATIVE</p>
          <h1>
            走进一个
            <br />
            <em>会回应你</em>的故事
          </h1>
          <p className="basic-lead">
            你是故事里的那个人。点一个选择，或者自己说一句话，世界就会记住。
          </p>
          <ul className="basic-facts">
            <li>剧本 {props.demos.length}</li>
            <li>存档 {props.sessions.length}</li>
            <li>单人 · 本地</li>
          </ul>
        </section>

        {props.loadError && (
          <div className="basic-notice error">
            <span>{props.loadError}</span>
            <button type="button" className="basic-link" onClick={props.onRetry}>
              重试
            </button>
          </div>
        )}

        {props.startError && <div className="basic-notice error">{props.startError}</div>}

        <section className="basic-shelf" aria-label="故事">
          {props.demos.map((demo, index) => {
            const busy = props.startingDemoId === demo.id
            return (
              <article key={demo.id} className={`story-card cover-${demo.cover}`}>
                <span className="story-index">No.{String(index + 1).padStart(3, '0')}</span>
                <div className="story-cover">
                  <span className="story-genre">
                    {demo.genre} · {demo.durationMinutes} 分钟
                  </span>
                  <h3>{demo.title}</h3>
                  <p className="story-hook">{demo.hook}</p>
                  <button
                    type="button"
                    className="story-cover-cta"
                    onClick={() => props.onStartDemo(demo, demo.cast[0]?.id ?? '', '')}
                    disabled={busy || Boolean(props.startingDemoId)}
                  >
                    {busy ? '正在点灯…' : '开始这一局 →'}
                  </button>
                </div>
                <div className="story-foot">
                  <div className="story-meta">
                    <strong>{demo.cast.length} 个身份</strong>
                    <span>{demo.tone}</span>
                  </div>
                  <div className="story-actions">
                    <button
                      type="button"
                      className="basic-btn ghost"
                      onClick={() =>
                        setSheet({ demo, castId: demo.cast[0]?.id ?? '', name: '' })
                      }
                      disabled={busy}
                    >
                      换个身份
                    </button>
                    <button
                      type="button"
                      className="basic-btn primary"
                      onClick={() =>
                        props.onStartDemo(demo, demo.cast[0]?.id ?? '', '')
                      }
                      disabled={busy || Boolean(props.startingDemoId)}
                    >
                      {busy ? '正在点灯…' : '开始'}
                    </button>
                  </div>
                </div>
              </article>
            )
          })}

          <button
            type="button"
            className="story-card generate"
            onClick={props.onGenerate}
            disabled={!generatingReady}
            title={generatingReady ? '回答三个问题，现场生成一局' : '需要先在专业版里配置 API Key'}
          >
            <span className="gen-orb" aria-hidden />
            <span className="story-index">No.{String(props.demos.length + 1).padStart(3, '0')}</span>
            <span className="story-genre">AI 现场生成</span>
            <h3>生成我的故事</h3>
            <p className="story-hook">
              回答三个问题，得到一局只属于你的剧本。立刻可玩，也能带进专业版写成小说。
            </p>
            <span className="gen-cta">
              {generatingReady ? '开始三个问题 →' : '需要配置 API Key'}
            </span>
          </button>
        </section>

        {recording.length > 0 && (
          <section className="basic-resume" aria-label="继续上次">
            <div className="basic-section-head">
              <span className="basic-eyebrow">// SESSIONS</span>
              <h2>上次的故事</h2>
            </div>
            <div className="resume-list">
              {recording.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="resume-card"
                  onClick={() => props.onResume(item.id)}
                >
                  <div>
                    <strong>{item.playbookTitle}</strong>
                    <span>
                      {item.playerName || '未命名角色'} · 第 {item.turn} 回合
                      {item.ended ? ' · 已完结' : ''}
                    </span>
                  </div>
                  <span className="resume-go">{item.ended ? '回看' : '继续'} →</span>
                  <span className="resume-when">{formatWhen(item.updatedAt)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </main>

      <footer className="basic-foot">
        <span>不需要注册。故事与草稿只存在这台电脑上。</span>
        <button type="button" className="basic-link" onClick={props.onOpenPro}>
          我要写自己的小说 →
        </button>
      </footer>

      {sheet && (
        <div
          className="basic-sheet-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setSheet(null)
          }}
        >
          <div className="basic-sheet" role="dialog" aria-modal="true" aria-label="选择身份">
            <header className="sheet-head">
              <div>
                <span className="sheet-kicker">{sheet.demo.genre}</span>
                <h3>{sheet.demo.title}</h3>
              </div>
              <button
                type="button"
                className="sheet-close"
                onClick={() => setSheet(null)}
                aria-label="关闭"
              >
                ×
              </button>
            </header>
            <p className="sheet-logline">{sheet.demo.logline}</p>

            <div className="sheet-label">今晚，你是谁？</div>
            <div className="cast-list">
              {sheet.demo.cast.map((cast) => (
                <button
                  key={cast.id}
                  type="button"
                  className={sheet.castId === cast.id ? 'cast-pick active' : 'cast-pick'}
                  onClick={() => setSheet({ ...sheet, castId: cast.id })}
                >
                  <strong>{cast.name}</strong>
                  <span>{cast.role}</span>
                  <p>{cast.public}</p>
                </button>
              ))}
            </div>

            <label className="sheet-field">
              <span>换个名字（可不填）</span>
              <input
                type="text"
                value={sheet.name}
                maxLength={12}
                placeholder={
                  sheet.demo.cast.find((cast) => cast.id === sheet.castId)?.name ?? '用剧本里的名字'
                }
                onChange={(event) => setSheet({ ...sheet, name: event.target.value })}
              />
            </label>

            <button
              type="button"
              className="basic-btn primary sheet-start"
              disabled={Boolean(props.startingDemoId)}
              onClick={() =>
                props.onStartDemo(sheet.demo, sheet.castId, sheet.name.trim())
              }
            >
              {props.startingDemoId === sheet.demo.id ? '正在点灯…' : '走进这个故事'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
