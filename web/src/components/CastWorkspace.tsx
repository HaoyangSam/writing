import type { CardRecord } from '../api/client'
import { CardStream } from './CardStream'

interface CastWorkspaceProps {
  active: boolean
  cards: CardRecord[]
  loading: boolean
  error: string | null
  selectedCards: Set<string>
  onToggleCard: (card: CardRecord) => void
  onRefresh: () => void
  onCreate: () => void
  onEdit: (card: CardRecord) => void
  onDelete: (card: CardRecord) => void
  onTalk: (card: CardRecord) => void
  chapterTitles: Map<string, string>
  activeFile: string | null
  onToggleChapter: (card: CardRecord) => void
  filterChapter: string | null
  onClearFilter: () => void
  demoLoaded: boolean
  demoBusy: boolean
  onClearDemo: () => void
}

/**
 * 专业版的「人物」工作区。
 *
 * 卡片本来挤在 232px 的左栏里，写正文时既占地方又看不全。
 * 现在给它一整页：勾选注入、查看档案、编辑、挂章节都在这里做，
 * 写故事那边就不再出现卡片概念。
 */
export function CastWorkspace(props: CastWorkspaceProps) {
  const castCount = props.cards.filter((card) => card.role === '主角' || card.role === '配角').length
  const settingCount = props.cards.length - castCount

  return (
    <section className="cast-page" hidden={!props.active} aria-label="人物">
      <header className="cast-page-head">
        <div>
          <h1>人物与设定</h1>
          <p>
            每张卡只带「一句话设定」进下一次生成。正文与秘密留在档案里，不会自动注入。
          </p>
        </div>
        <div className="cast-page-stats">
          <span>
            <strong>{castCount}</strong> 个人物
          </span>
          <span>
            <strong>{settingCount}</strong> 条设定
          </span>
          <span>
            <strong>{props.selectedCards.size}</strong> 张将带入
          </span>
        </div>
      </header>

      <div className="cast-page-body">
        <CardStream
          cards={props.cards}
          loading={props.loading}
          error={props.error}
          selected={props.selectedCards}
          onToggle={props.onToggleCard}
          onRefresh={props.onRefresh}
          onCreate={props.onCreate}
          onEdit={props.onEdit}
          onDelete={props.onDelete}
          onTalk={props.onTalk}
          chapterTitles={props.chapterTitles}
          activeFile={props.activeFile}
          onToggleChapter={props.onToggleChapter}
          filterChapter={props.filterChapter}
          onClearFilter={props.onClearFilter}
          demoLoaded={props.demoLoaded}
          demoBusy={props.demoBusy}
          onClearDemo={props.onClearDemo}
        />
      </div>
    </section>
  )
}
