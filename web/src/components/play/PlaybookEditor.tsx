import { useState } from 'react'
import type { Playbook } from '../../api/client'

interface PlaybookEditorProps {
  playbook: Playbook
  busy: boolean
  error: string | null
  onSave: (draft: Playbook) => void
  onBack: () => void
}

function clone(book: Playbook): Playbook {
  return JSON.parse(JSON.stringify(book)) as Playbook
}

function patch(book: Playbook, changes: Partial<Playbook>): Playbook {
  return { ...book, ...changes }
}

function updateItem<T>(list: T[], index: number, changes: Partial<T>): T[] {
  return list.map((item, current) => (current === index ? { ...item, ...changes } : item))
}

/**
 * 已保存剧本的结构化编辑。
 *
 * v1 只改内容、不改数量：角色 / 场景 / 线索 / 结局的 id 由后端按位置沿用，
 * 正在玩的会话不会因为改了一句文案而读不到场景。
 */
export function PlaybookEditor(props: PlaybookEditorProps) {
  const [form, setForm] = useState<Playbook>(() => clone(props.playbook))

  return (
    <div className="play-editor">
      <div className="play-editor-note">
        改动会直接写回 <code>studio/playbooks/{form.id}/playbook.json</code>，旧版本进
        <code> .history/</code>。正在进行的会话会沿用原来的场景与线索编号，不会被改断。
      </div>

      {props.error && <div className="play-error">{props.error}</div>}

      <section className="play-block">
        <h4>基本信息</h4>
        <div className="play-form-grid">
          <label className="play-field wide">
            <span>标题</span>
            <input
              className="play-input"
              value={form.title}
              maxLength={60}
              onChange={(event) => setForm((prev) => patch(prev, { title: event.target.value }))}
            />
          </label>
          <label className="play-field wide">
            <span>副标题</span>
            <input
              className="play-input"
              value={form.subtitle}
              maxLength={120}
              onChange={(event) => setForm((prev) => patch(prev, { subtitle: event.target.value }))}
            />
          </label>
          <label className="play-field">
            <span>题材</span>
            <input
              className="play-input"
              value={form.genre}
              maxLength={40}
              onChange={(event) => setForm((prev) => patch(prev, { genre: event.target.value }))}
            />
          </label>
          <label className="play-field">
            <span>氛围</span>
            <input
              className="play-input"
              value={form.tone}
              maxLength={60}
              onChange={(event) => setForm((prev) => patch(prev, { tone: event.target.value }))}
            />
          </label>
          <label className="play-field">
            <span>同台角色数</span>
            <input
              className="play-input"
              type="number"
              min={2}
              max={8}
              value={form.players}
              onChange={(event) =>
                setForm((prev) => patch(prev, { players: Number(event.target.value) || 2 }))
              }
            />
          </label>
          <label className="play-field">
            <span>目标时长（分钟）</span>
            <input
              className="play-input"
              type="number"
              min={15}
              max={300}
              value={form.durationMinutes}
              onChange={(event) =>
                setForm((prev) =>
                  patch(prev, { durationMinutes: Number(event.target.value) || 60 }),
                )
              }
            />
          </label>
          <label className="play-field wide">
            <span>一句话梗概</span>
            <textarea
              className="play-textarea"
              rows={2}
              maxLength={240}
              value={form.logline}
              onChange={(event) => setForm((prev) => patch(prev, { logline: event.target.value }))}
            />
          </label>
        </div>
      </section>

      <section className="play-block">
        <h4>世界与规则</h4>
        <label className="play-field">
          <span>世界</span>
          <textarea
            className="play-textarea"
            rows={5}
            value={form.world}
            onChange={(event) => setForm((prev) => patch(prev, { world: event.target.value }))}
          />
        </label>
        <label className="play-field">
          <span>规则与禁忌（一行一条）</span>
          <textarea
            className="play-textarea"
            rows={4}
            value={form.rules.join('\n')}
            onChange={(event) =>
              setForm((prev) => patch(prev, { rules: event.target.value.split('\n') }))
            }
          />
        </label>
        <label className="play-field">
          <span>主持人守则</span>
          <textarea
            className="play-textarea"
            rows={5}
            value={form.director}
            onChange={(event) => setForm((prev) => patch(prev, { director: event.target.value }))}
          />
        </label>
      </section>

      <details className="play-edit-group" open>
        <summary>角色（{form.cast.length}）</summary>
        <div className="play-edit-cast">
          {form.cast.map((role, index) => (
            <div key={role.id} className="play-edit-card">
              <div className="play-edit-card-head">
                <strong>{role.name || `角色 ${index + 1}`}</strong>
                <span>{role.id}</span>
              </div>
              <div className="play-form-grid">
                <label className="play-field">
                  <span>名字</span>
                  <input
                    className="play-input"
                    value={role.name}
                    maxLength={40}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          cast: updateItem(prev.cast, index, { name: event.target.value }),
                        }),
                      )
                    }
                  />
                </label>
                <label className="play-field">
                  <span>公开身份</span>
                  <input
                    className="play-input"
                    value={role.role}
                    maxLength={40}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          cast: updateItem(prev.cast, index, { role: event.target.value }),
                        }),
                      )
                    }
                  />
                </label>
              </div>
              <label className="play-field">
                <span>玩家可见的介绍</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={role.public}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        cast: updateItem(prev.cast, index, { public: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
              <label className="play-field">
                <span>秘密（仅主持人可见）</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={role.secret}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        cast: updateItem(prev.cast, index, { secret: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
              <label className="play-field">
                <span>目标（一行一条）</span>
                <textarea
                  className="play-textarea"
                  rows={2}
                  value={role.goals.join('\n')}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        cast: updateItem(prev.cast, index, {
                          goals: event.target.value.split('\n'),
                        }),
                      }),
                    )
                  }
                />
              </label>
              <label className="play-field">
                <span>随身物品（一行一件）</span>
                <textarea
                  className="play-textarea"
                  rows={2}
                  value={role.inventory.join('\n')}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        cast: updateItem(prev.cast, index, {
                          inventory: event.target.value.split('\n'),
                        }),
                      }),
                    )
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </details>

      <details className="play-edit-group">
        <summary>场景（{form.scenes.length}）</summary>
        <div className="play-edit-cast">
          {form.scenes.map((scene, index) => (
            <div key={scene.id} className="play-edit-card">
              <div className="play-edit-card-head">
                <strong>{scene.title || `场景 ${index + 1}`}</strong>
                <span>{scene.id}</span>
              </div>
              <div className="play-form-grid">
                <label className="play-field">
                  <span>场景名</span>
                  <input
                    className="play-input"
                    value={scene.title}
                    maxLength={60}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          scenes: updateItem(prev.scenes, index, { title: event.target.value }),
                        }),
                      )
                    }
                  />
                </label>
                <label className="play-field">
                  <span>地点</span>
                  <input
                    className="play-input"
                    value={scene.location}
                    maxLength={60}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          scenes: updateItem(prev.scenes, index, { location: event.target.value }),
                        }),
                      )
                    }
                  />
                </label>
              </div>
              <label className="play-field">
                <span>场景说明</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={scene.summary}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        scenes: updateItem(prev.scenes, index, { summary: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
              <label className="play-field">
                <span>进入时朗读</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={scene.readAloud}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        scenes: updateItem(prev.scenes, index, { readAloud: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </details>

      <details className="play-edit-group">
        <summary>线索（{form.clues.length}）</summary>
        <div className="play-edit-cast">
          {form.clues.map((clue, index) => (
            <div key={clue.id} className="play-edit-card">
              <div className="play-edit-card-head">
                <strong>{clue.title || `线索 ${index + 1}`}</strong>
                <span>{clue.id}</span>
              </div>
              <div className="play-form-grid">
                <label className="play-field">
                  <span>线索名</span>
                  <input
                    className="play-input"
                    value={clue.title}
                    maxLength={60}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          clues: updateItem(prev.clues, index, { title: event.target.value }),
                        }),
                      )
                    }
                  />
                </label>
                <label className="play-field">
                  <span>所属场景</span>
                  <select
                    className="play-input"
                    value={clue.sceneId}
                    onChange={(event) =>
                      setForm((prev) =>
                        patch(prev, {
                          clues: updateItem(prev.clues, index, { sceneId: event.target.value }),
                        }),
                      )
                    }
                  >
                    <option value="">（不关联）</option>
                    {form.scenes.map((scene) => (
                      <option key={scene.id} value={scene.id}>
                        {scene.title}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="play-field">
                <span>线索内容</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={clue.detail}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        clues: updateItem(prev.clues, index, { detail: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </details>

      <details className="play-edit-group">
        <summary>结局（{form.endings.length}）</summary>
        <div className="play-edit-cast">
          {form.endings.map((ending, index) => (
            <div key={ending.id} className="play-edit-card">
              <div className="play-edit-card-head">
                <strong>{ending.title || `结局 ${index + 1}`}</strong>
                <span>{ending.id}</span>
              </div>
              <label className="play-field">
                <span>结局名</span>
                <input
                  className="play-input"
                  value={ending.title}
                  maxLength={60}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        endings: updateItem(prev.endings, index, { title: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
              <label className="play-field">
                <span>触发条件与结局</span>
                <textarea
                  className="play-textarea"
                  rows={3}
                  value={ending.summary}
                  onChange={(event) =>
                    setForm((prev) =>
                      patch(prev, {
                        endings: updateItem(prev.endings, index, { summary: event.target.value }),
                      }),
                    )
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </details>

      <div className="play-notice">
        v1 只改内容，不增删角色 / 场景 / 线索 / 结局。需要结构性改动时，直接编辑
        <code> playbook.json</code> 或重新生成一版。
      </div>

      <div className="play-preview-foot">
        <button type="button" className="btn ghost" onClick={props.onBack} disabled={props.busy}>
          返回剧本库
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => props.onSave(form)}
          disabled={props.busy || !form.title.trim()}
        >
          {props.busy ? '保存中…' : '保存修改'}
        </button>
      </div>
    </div>
  )
}
