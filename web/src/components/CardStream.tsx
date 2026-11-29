import { useMemo, useState } from 'react'
import {
  CARD_ROLE_FALLBACK,
  CARD_ROLE_PRESETS,
  MAX_PROMPT_CARDS,
  displayRole,
  type CardRecord,
} from '../api/client'

interface CardStreamProps {
  cards: CardRecord[]
  loading: boolean
  error: string | null
  /** 已勾选、将注入下一次生成的文件名集合 */
  selected: Set<string>
  /** 达到上限时禁止继续勾选，由父层判断后提示 */
  onToggle: (card: CardRecord) => void
  onRefresh: () => void
  onCreate: () => void
  onEdit: (card: CardRecord) => void
  onDelete: (card: CardRecord) => void
  /** 带着这张卡切到「AI 探讨」 */
  onTalk: (card: CardRecord) => void
  /** 演示沙盒是否还在磁盘上 */
  demoLoaded: boolean
  demoBusy: boolean
  onClearDemo: () => void
}

const ROLE_ORDER = [...CARD_ROLE_PRESETS, CARD_ROLE_FALLBACK]

/**
 * 卡片流：列表 + 勾选注入 + 新建/编辑/删除。
 * 展开态按「小传」排版：姓名、身份、状态、一句话设定、正传。
 * 232px 放不下游戏角色面板，但足够放一份干净的档案——信息密度才是沉浸感。
 * 编辑器走覆盖层，不在这条 232px 的栏里展开。
 */
export function CardStream({
  cards,
  loading,
  error,
  selected,
  onToggle,
  onRefresh,
  onCreate,
  onEdit,
  onDelete,
  onTalk,
  demoLoaded,
  demoBusy,
  onClearDemo,
}: CardStreamProps) {
  const [expanded, setExpanded] = useState<string | null>(null)

  const groups = useMemo(() => {
    const buckets = new Map<string, CardRecord[]>()
    for (const role of ROLE_ORDER) buckets.set(role, [])
    for (const card of cards) {
      const key = displayRole(card.role)
      const bucket = buckets.get(key)
      if (bucket) bucket.push(card)
      else buckets.set(key, [card])
    }
    return [...buckets.entries()].filter(([, list]) => list.length > 0)
  }, [cards])

  return (
    <div className="card-pane">
      <div className="subbar">
        <span className="subbar-label">
          {loading ? '读取中…' : `${cards.length} 张卡片`}
          {selected.size > 0 && <span className="subbar-sub"> · 已选 {selected.size}</span>}
        </span>
        <div className="subbar-actions">
          <button className="btn tiny ghost" onClick={onRefresh} disabled={loading}>
            刷新
          </button>
          <button
            className="btn tiny ghost"
            onClick={onCreate}
            disabled={loading}
            title="新建一张卡片"
          >
            ＋新建
          </button>
        </div>
      </div>

      {demoLoaded && (
        <div className="demo-strip">
          <span>演示沙盒</span>
          <button className="demo-strip-btn" onClick={onClearDemo} disabled={demoBusy}>
            {demoBusy ? '处理中…' : '清除示例'}
          </button>
        </div>
      )}

      {error && <div className="alert error compact">{error}</div>}

      <div className="card-list">
        {!loading && cards.length === 0 && (
          <div className="side-empty">
            <div className="side-empty-title">还没有卡片</div>
            <p>
              三条路：点上面的「＋新建」手写一张；在右栏「AI 探讨」里聊出一条设定，点「存为卡片」；
              或者直接往 <code>studio/cards/</code> 放一个带 front-matter 的 <code>.md</code>。
            </p>
            <p>勾选卡片后，下一次生成会把设定一起送进提示词——只有你勾的会进去。</p>
          </div>
        )}

        {groups.map(([role, list]) => (
          <div key={role} className="card-group">
            <div className="card-group-head">
              <span>{role}</span>
              <span className="card-group-count">{list.length}</span>
            </div>

            {list.map((card) => {
              const isOpen = expanded === card.file
              const isSelected = selected.has(card.file)
              const blocked = !isSelected && selected.size >= MAX_PROMPT_CARDS

              return (
                <div key={card.file} className={isSelected ? 'card-item selected' : 'card-item'}>
                  <div className="card-row">
                    <button
                      type="button"
                      className="card-main"
                      onClick={() => setExpanded(isOpen ? null : card.file)}
                      title={isOpen ? '收起' : '展开'}
                    >
                      <span className="card-name">{card.name}</span>
                      {card.status && <span className="card-status">{card.status}</span>}
                      {/* 展开后正文由小传块承担，行内不再重复一句话设定 */}
                      {!isOpen && (
                        <span className="card-summary">{card.summary || '（没有一句话设定）'}</span>
                      )}
                    </button>

                    <label
                      className={blocked ? 'card-pick disabled' : 'card-pick'}
                      title={
                        blocked
                          ? `一次最多注入 ${MAX_PROMPT_CARDS} 张，先取消一张`
                          : isSelected
                            ? '取消注入'
                            : '注入到下一次生成'
                      }
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={blocked}
                        onChange={() => onToggle(card)}
                      />
                    </label>
                  </div>

                  {isOpen && (
                    <div className="card-dossier">
                      <div className="card-dossier-head">
                        <span className="card-dossier-role">{card.role || '未分类'}</span>
                        <span className="card-dossier-name">{card.name}</span>
                        {card.status && <span className="card-status">{card.status}</span>}
                      </div>

                      <p className="card-dossier-summary">
                        {card.summary || '（没有一句话设定）'}
                      </p>
                      <div className="card-dossier-hint">↑ 生成时只注入这一行，正文不进提示词</div>

                      {card.body.trim() && <div className="card-dossier-body">{card.body.trim()}</div>}

                      <div className="card-dossier-foot">
                        <code className="card-file">{card.file}</code>
                        <span>{card.bodyChars > 0 ? `${card.bodyChars} 字` : '无正传'}</span>
                      </div>

                      <div className="card-dossier-actions">
                        <button
                          className="btn tiny ghost"
                          onClick={() => onEdit(card)}
                          title="打开覆盖层编辑这张卡"
                        >
                          编辑
                        </button>
                        <button
                          className="btn tiny ghost"
                          onClick={() => onTalk(card)}
                          title="带着这张卡切到 AI 探讨"
                        >
                          和它聊聊
                        </button>
                        <button
                          className="btn tiny ghost danger"
                          onClick={() => onDelete(card)}
                          title="移进 .trash 回收站，可手动找回"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
