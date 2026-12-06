import type { Playbook } from '../../api/client'

interface PlaybookPreviewProps {
  draft: Playbook
  busy: boolean
  regenerating: boolean
  error: string | null
  onAccept: () => void
  onRegenerate: () => void
  onBack: () => void
}

/**
 * 草稿预览层。
 *
 * 默认只显示玩家可见信息；秘密、结局与主持人守则折叠在「剧透」里。
 * 这不是装饰：单人局里作者与玩家是同一个人，默认展开等于开局前先把底牌看光。
 */
export function PlaybookPreview(props: PlaybookPreviewProps) {
  const { draft } = props

  return (
    <div className="play-preview">
      <div className="play-preview-head">
        <div>
          <h2 className="play-preview-title">{draft.title || '未命名剧本'}</h2>
          {draft.subtitle && <p className="play-preview-sub">{draft.subtitle}</p>}
        </div>
        <div className="play-meta-row">
          {draft.genre && <span className="play-tag">{draft.genre}</span>}
          {draft.tone && <span className="play-tag">{draft.tone}</span>}
          <span className="play-tag">{draft.players} 人</span>
          <span className="play-tag">{draft.durationMinutes} 分钟</span>
        </div>
      </div>

      {props.error && <div className="play-error">{props.error}</div>}

      {draft.logline && <p className="play-preview-logline">{draft.logline}</p>}

      {draft.world && (
        <section className="play-block">
          <h4>世界</h4>
          <p className="play-prose">{draft.world}</p>
        </section>
      )}

      {draft.rules.length > 0 && (
        <section className="play-block">
          <h4>规则与禁忌</h4>
          <ol className="play-rules">
            {draft.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ol>
        </section>
      )}

      <section className="play-block">
        <h4>角色（{draft.cast.length}）</h4>
        <div className="play-cast-grid readonly">
          {draft.cast.map((role) => (
            <div key={role.id} className="play-cast-card">
              <div className="play-cast-name">
                {role.name}
                {role.role && <span className="play-cast-role">{role.role}</span>}
              </div>
              <p className="play-cast-text">{role.public}</p>
              {role.goals.length > 0 && (
                <p className="play-cast-goals">目标：{role.goals.join('；')}</p>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="play-block">
        <h4>场景（{draft.scenes.length}）</h4>
        <ul className="play-scene-list">
          {draft.scenes.map((scene) => (
            <li key={scene.id}>
              <span className="play-scene-title">{scene.title}</span>
              {scene.location && <span className="play-scene-location">{scene.location}</span>}
            </li>
          ))}
        </ul>
      </section>

      <section className="play-block">
        <h4>线索（{draft.clues.length}）</h4>
        <div className="play-chip-row">
          {draft.clues.map((clue) => (
            <span key={clue.id} className="play-tag subtle">
              {clue.title}
            </span>
          ))}
        </div>
      </section>

      <section className="play-block">
        <h4>结局（{draft.endings.length}）</h4>
        <div className="play-chip-row">
          {draft.endings.map((ending) => (
            <span key={ending.id} className="play-tag subtle">
              {ending.title}
            </span>
          ))}
        </div>
      </section>

      <details className="play-spoiler">
        <summary>主持人信息（含秘密与结局，点开会剧透）</summary>
        <div className="play-spoiler-body">
          {draft.cast.some((role) => role.secret) && (
            <>
              <h4>秘密</h4>
              <ul className="play-secret-list">
                {draft.cast.map((role) => (
                  <li key={role.id}>
                    <strong>{role.name}</strong>：{role.secret || '（无）'}
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4>场景细节</h4>
          <ul className="play-secret-list">
            {draft.scenes.map((scene) => (
              <li key={scene.id}>
                <strong>{scene.title}</strong>：{scene.summary}
                {scene.readAloud && <div className="play-readaloud">朗读：{scene.readAloud}</div>}
              </li>
            ))}
          </ul>
          <h4>线索内容</h4>
          <ul className="play-secret-list">
            {draft.clues.map((clue) => (
              <li key={clue.id}>
                <strong>{clue.title}</strong>：{clue.detail}
              </li>
            ))}
          </ul>
          <h4>结局条件</h4>
          <ul className="play-secret-list">
            {draft.endings.map((ending) => (
              <li key={ending.id}>
                <strong>{ending.title}</strong>：{ending.summary}
              </li>
            ))}
          </ul>
          {draft.director && (
            <>
              <h4>主持人守则</h4>
              <p className="play-prose">{draft.director}</p>
            </>
          )}
        </div>
      </details>

      <div className="play-notice">
        现在还没有写入任何文件。点「接受并保存」后才会生成
        <code> studio/playbooks/&lt;id&gt;/playbook.json</code>；关掉窗口什么都不会留下。
      </div>

      <div className="play-preview-foot">
        <button type="button" className="btn ghost" onClick={props.onBack} disabled={props.busy}>
          返回修改
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={props.onRegenerate}
          disabled={props.busy || props.regenerating}
        >
          {props.regenerating ? '重新生成中…' : '换一版'}
        </button>
        <button type="button" className="btn" onClick={props.onAccept} disabled={props.busy}>
          {props.busy ? '保存中…' : '接受并保存'}
        </button>
      </div>
    </div>
  )
}
