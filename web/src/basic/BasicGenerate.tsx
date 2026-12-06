import { useEffect, useState } from 'react'
import * as api from '../api/client'
import { ThemeToggle } from '../components/ThemeToggle'

interface BasicGenerateProps {
  onBack: () => void
  onStarted: (sessionId: string) => void
}

const GENRES = [
  { value: '悬疑', blurb: '一桩旧案，一条没说完的线索' },
  { value: '奇幻', blurb: '现实之外，还有一套规矩' },
  { value: '情感', blurb: '两个人之间，差一句没说出口的话' },
  { value: '惊悚', blurb: '今晚别回头' },
  { value: '治愈', blurb: '一个可以慢下来的地方' },
]

const SETTINGS = [
  { value: '雨夜港城', blurb: '雾、码头与末班船' },
  { value: '山中旧宅', blurb: '老屋、雨声与不请自来的客' },
  { value: '未来都市', blurb: '霓虹、义体与无人值守的夜' },
  { value: '雪原列车', blurb: '封闭车厢与窗外没有尽头的白' },
  { value: '古城客栈', blurb: '灯笼、过客与一封迟到十年的信' },
]

const STATUS_LINES = [
  '正在找一个值得讲的人',
  '正在铺开一条街',
  '正在藏起一个秘密',
  '正在把灯调暗',
]

function messageOf(error: unknown): string {
  if (error instanceof api.ApiError) return error.message
  if (error instanceof Error) return error.message
  return '生成失败了，请再试一次'
}

/**
 * 三个问题换一局故事。
 *
 * 生成只进内存；只有用户在封面上点「开始这一局」，
 * 才会把剧本写进 studio/playbooks/ 并开会话。
 */
export function BasicGenerate({ onBack, onStarted }: BasicGenerateProps) {
  const [step, setStep] = useState<0 | 1 | 2>(0)
  const [genre, setGenre] = useState('')
  const [setting, setSetting] = useState('')
  const [role, setRole] = useState('')
  const [name, setName] = useState('')
  const [draft, setDraft] = useState<api.Playbook | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusIndex, setStatusIndex] = useState(0)

  useEffect(() => {
    if (!busy) return
    setStatusIndex(0)
    const timer = window.setInterval(() => {
      setStatusIndex((prev) => (prev + 1) % STATUS_LINES.length)
    }, 2200)
    return () => window.clearInterval(timer)
  }, [busy])

  const generate = async () => {
    if (!genre || !setting || !role.trim()) return
    setBusy(true)
    setError(null)
    try {
      const chosen = SETTINGS.find((item) => item.value === setting)
      const result = await api.draftPlaybook({
        genre,
        tone: chosen ? `${chosen.value}，${chosen.blurb}` : setting,
        players: 3,
        durationMinutes: 40,
        wantRole: role.trim(),
        taboo: '',
      })
      setDraft(result.draft)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const start = async () => {
    if (!draft || busy) return
    setBusy(true)
    setError(null)
    try {
      const saved = await api.savePlaybook(draft)
      const cast = saved.playbook.cast[0]
      if (!cast) throw new Error('这局故事缺少可扮演的角色，请重新生成')
      const result = await api.createSession(saved.playbook.id, cast.id, name.trim())
      onStarted(result.session.id)
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
    }
  }

  const reset = () => {
    setDraft(null)
    setStep(0)
    setGenre('')
    setSetting('')
    setRole('')
    setName('')
    setError(null)
  }

  return (
    <div className="basic-shell">
      <div className="basic-bg" aria-hidden>
        <div className="basic-bg-glow one" />
        <div className="basic-bg-glow two" />
        <div className="basic-bg-grain" />
      </div>

      <header className="basic-top">
        <button
          type="button"
          className="basic-link"
          onClick={() => {
            if (draft) {
              reset()
              return
            }
            if (step > 0) {
              setStep((prev) => (prev - 1) as 0 | 1 | 2)
              setError(null)
              return
            }
            onBack()
          }}
        >
          ← {draft ? '重新回答' : step > 0 ? '上一步' : '返回书架'}
        </button>
        <div className="basic-top-actions">
          <button type="button" className="basic-link" onClick={onBack}>
            返回书架
          </button>
          <ThemeToggle />
        </div>
      </header>

      <main className="gen-main">
        {busy && !draft ? (
          <div className="gen-wait">
            <span className="gen-wait-orb" />
            <p>{STATUS_LINES[statusIndex]}……</p>
            <span className="gen-wait-hint">通常需要十几秒。你可以先想想要怎么开场。</span>
          </div>
        ) : draft ? (
          <section className="gen-cover">
            <span className="gen-cover-kicker">
              {draft.genre} · {draft.tone}
            </span>
            <h1>{draft.title}</h1>
            {draft.subtitle && <p className="gen-cover-sub">{draft.subtitle}</p>}
            <p className="gen-cover-logline">{draft.logline}</p>

            <div className="gen-cast">
              {draft.cast.map((cast, index) => (
                <span key={cast.id} className={index === 0 ? 'gen-cast-chip me' : 'gen-cast-chip'}>
                  {index === 0 && name.trim() ? name.trim() : cast.name}
                  <em>{cast.role}</em>
                </span>
              ))}
            </div>

            <label className="sheet-field gen-name">
              <span>你的名字</span>
              <input
                type="text"
                value={name}
                maxLength={12}
                placeholder={draft.cast[0]?.name ?? '用剧本里的名字'}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

            <p className="gen-hint">
              你将扮演第一个身份。不满意可以「重新回答」，换一个故事。
            </p>

            {error && <div className="basic-notice error">{error}</div>}

            <div className="gen-cover-actions">
              <button
                type="button"
                className="basic-btn primary"
                disabled={busy}
                onClick={() => void start()}
              >
                {busy ? '正在开场…' : '开始这一局'}
              </button>
              <button type="button" className="basic-btn ghost" onClick={reset} disabled={busy}>
                换一个故事
              </button>
            </div>
          </section>
        ) : (
          <section className="gen-step">
            <div className="gen-progress">
              {[0, 1, 2].map((index) => (
                <span key={index} className={index <= step ? 'gen-dot active' : 'gen-dot'} />
              ))}
              <em>第 {step + 1} 个问题</em>
            </div>

            {step === 0 && (
              <>
                <h1>你想要什么味道？</h1>
                <div className="gen-options">
                  {GENRES.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={genre === item.value ? 'gen-option active' : 'gen-option'}
                      onClick={() => {
                        setGenre(item.value)
                        setStep(1)
                      }}
                    >
                      <strong>{item.value}</strong>
                      <span>{item.blurb}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {step === 1 && (
              <>
                <h1>故事发生在哪？</h1>
                <div className="gen-options">
                  {SETTINGS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={setting === item.value ? 'gen-option active' : 'gen-option'}
                      onClick={() => {
                        setSetting(item.value)
                        setStep(2)
                      }}
                    >
                      <strong>{item.value}</strong>
                      <span>{item.blurb}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <h1>你是谁？</h1>
                <p className="gen-lead">
                  用一句话说说你在这个故事里的身份。它会决定开场时你站在哪里、手里有什么。
                </p>
                <textarea
                  className="gen-role"
                  rows={3}
                  maxLength={120}
                  value={role}
                  placeholder="比如：一个刚下夜班的护士，口袋里有一封没寄出的信"
                  onChange={(event) => setRole(event.target.value)}
                />
                <label className="sheet-field">
                  <span>你的名字（可不填）</span>
                  <input
                    type="text"
                    value={name}
                    maxLength={12}
                    placeholder="不填就用剧本给的名字"
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>

                {error && <div className="basic-notice error">{error}</div>}

                <button
                  type="button"
                  className="basic-btn primary gen-submit"
                  disabled={!role.trim()}
                  onClick={() => void generate()}
                >
                  生成我的故事
                </button>
              </>
            )}
          </section>
        )}
      </main>
    </div>
  )
}
