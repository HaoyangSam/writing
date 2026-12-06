import { useState } from 'react'
import type { PlaybookDraftInput } from '../../api/client'

interface PlaybookWizardProps {
  initial: PlaybookDraftInput
  busy: boolean
  error: string | null
  onSubmit: (input: PlaybookDraftInput) => void
  onCancel: () => void
}

const GENRE_CHIPS = ['悬疑凶案', '民国秘闻', '校园怪谈', '科幻空间站', '古宅惊魂', '都市怪谈']
const TONE_CHIPS = ['冷硬推理', '黑色幽默', '温情治愈', '惊悚压迫', '荒诞离奇', '江湖恩怨']
const PLAYER_CHOICES = [2, 3, 4, 5, 6]
const DURATION_CHOICES = [30, 45, 60, 90, 120]

const STEP_TITLES = ['题材', '氛围', '人数', '时长', '扮演谁']

/**
 * 对话式开局向导：五步、每步只问一件事。
 *
 * 刻意不做自由聊天：普通用户面对空白输入框会不知道说什么。
 * 给选项 + 一个可自由补充的输入框，既保留表达空间，也把「下一步」变得明确。
 */
export function PlaybookWizard(props: PlaybookWizardProps) {
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<PlaybookDraftInput>(props.initial)

  const canNext =
    step === 0
      ? form.genre.trim().length > 0
      : step === 1
        ? form.tone.trim().length > 0
        : step === 4
          ? form.wantRole.trim().length > 0
          : true

  const next = () => {
    if (!canNext || props.busy) return
    if (step === STEP_TITLES.length - 1) {
      props.onSubmit({
        ...form,
        genre: form.genre.trim(),
        tone: form.tone.trim(),
        wantRole: form.wantRole.trim(),
        taboo: form.taboo.trim(),
      })
      return
    }
    setStep((prev) => prev + 1)
  }

  if (props.busy) {
    return (
      <div className="play-wizard">
        <div className="play-loading-panel">
          <div className="play-loading-title">正在生成剧本骨架…</div>
          <p>
            会一次性写出世界、角色、场景、线索和两个结局。通常需要 30–60 秒，请保持页面打开。
          </p>
          <div className="play-loading-bar" />
        </div>
      </div>
    )
  }

  return (
    <div className="play-wizard">
      <div className="play-steps">
        {STEP_TITLES.map((title, index) => (
          <div
            key={title}
            className={`play-step${index === step ? ' active' : ''}${index < step ? ' done' : ''}`}
          >
            <span className="play-step-index">{index + 1}</span>
            <span>{title}</span>
          </div>
        ))}
      </div>

      {props.error && <div className="play-error">{props.error}</div>}

      <div className="play-question">
        {step === 0 && (
          <>
            <h3 className="play-prompt">想玩一个什么味道的故事？</h3>
            <p className="play-hint">
              这是一个单人局：你扮演一名角色，其余角色由 AI 主持人扮演。先定题材，其他交给它。
            </p>
            <div className="play-chips">
              {GENRE_CHIPS.map((genre) => (
                <button
                  key={genre}
                  type="button"
                  className={form.genre === genre ? 'play-chip active' : 'play-chip'}
                  onClick={() => setForm((prev) => ({ ...prev, genre }))}
                >
                  {genre}
                </button>
              ))}
            </div>
            <input
              className="play-input"
              value={form.genre}
              autoFocus
              maxLength={60}
              placeholder="也可以自己写，例如：暴雨夜的港口仓库"
              onChange={(event) => setForm((prev) => ({ ...prev, genre: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) next()
              }}
            />
          </>
        )}

        {step === 1 && (
          <>
            <h3 className="play-prompt">你希望它更偏哪种氛围？</h3>
            <p className="play-hint">氛围决定主持人的叙述腔调，不影响规则。</p>
            <div className="play-chips">
              {TONE_CHIPS.map((tone) => (
                <button
                  key={tone}
                  type="button"
                  className={form.tone === tone ? 'play-chip active' : 'play-chip'}
                  onClick={() => setForm((prev) => ({ ...prev, tone }))}
                >
                  {tone}
                </button>
              ))}
            </div>
            <input
              className="play-input"
              value={form.tone}
              autoFocus
              maxLength={60}
              placeholder="也可以自己写，例如：克制的悲伤"
              onChange={(event) => setForm((prev) => ({ ...prev, tone: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) next()
              }}
            />
          </>
        )}

        {step === 2 && (
          <>
            <h3 className="play-prompt">台上一共有几个角色？</h3>
            <p className="play-hint">包含你扮演的那一位。角色越多，关系网越复杂，单局也越长。</p>
            <div className="play-choices">
              {PLAYER_CHOICES.map((count) => (
                <button
                  key={count}
                  type="button"
                  className={form.players === count ? 'play-choice active' : 'play-choice'}
                  onClick={() => setForm((prev) => ({ ...prev, players: count }))}
                >
                  <strong>{count}</strong>
                  <span>人</span>
                </button>
              ))}
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <h3 className="play-prompt">想玩多久？</h3>
            <p className="play-hint">时长决定线索密度与场景数量；随时可以暂停，进度会留在本地。</p>
            <div className="play-choices">
              {DURATION_CHOICES.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  className={
                    form.durationMinutes === minutes ? 'play-choice active' : 'play-choice'
                  }
                  onClick={() => setForm((prev) => ({ ...prev, durationMinutes: minutes }))}
                >
                  <strong>{minutes}</strong>
                  <span>分钟</span>
                </button>
              ))}
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <h3 className="play-prompt">你想在故事里扮演一个什么样的人？</h3>
            <p className="play-hint">
              写下身份、性格或处境都可以，例如「嘴硬心软的老刑警」「被家族排挤的继承人」。
            </p>
            <textarea
              className="play-textarea"
              value={form.wantRole}
              autoFocus
              rows={3}
              maxLength={200}
              placeholder="例如：一个不想再查案、却被旧案找上门的老刑警"
              onChange={(event) =>
                setForm((prev) => ({ ...prev, wantRole: event.target.value }))
              }
            />
            <h3 className="play-prompt small">有什么不能出现的吗？</h3>
            <p className="play-hint">可留空。写下的禁忌不会以任何形式出现在剧本里。</p>
            <input
              className="play-input"
              value={form.taboo}
              maxLength={400}
              placeholder="例如：不要出现未成年人受害、不要血腥描写"
              onChange={(event) => setForm((prev) => ({ ...prev, taboo: event.target.value }))}
            />
          </>
        )}
      </div>

      <div className="play-wizard-foot">
        <button
          type="button"
          className="btn ghost"
          onClick={step === 0 ? props.onCancel : () => setStep((prev) => prev - 1)}
        >
          {step === 0 ? '返回剧本库' : '上一步'}
        </button>
        <span className="play-step-count">
          {step + 1} / {STEP_TITLES.length}
        </span>
        <button type="button" className="btn" disabled={!canNext} onClick={next}>
          {step === STEP_TITLES.length - 1 ? '生成剧本骨架' : '下一步'}
        </button>
      </div>
    </div>
  )
}
