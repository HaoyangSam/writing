import type { CardRecord, FileMeta, InboxItem, JobRecord, OutlineChapter } from '../api/client'
import { CardStream } from './CardStream'
import { FileList } from './FileList'
import { InboxPanel } from './InboxPanel'
import { OutlineTree } from './OutlineTree'

export type SidebarTab = 'files' | 'outline' | 'cards' | 'inbox'

interface SidebarProps {
  tab: SidebarTab
  onTabChange: (tab: SidebarTab) => void

  files: FileMeta[]
  activeFile: string | null
  filesLoading: boolean
  onSelect: (name: string) => void
  onCreate: () => void
  /** 正文改名：父级会顺带迁移所有卡片的章节关联 */
  onRenameFile: (from: string, to: string) => Promise<boolean>

  outline: OutlineChapter[]
  outlineLoading: boolean
  outlineError: string | null
  onRefreshOutline: () => void
  onOpenChapter: (file: string) => void
  onJumpHeading: (file: string, line: number) => void
  /** 每章挂了多少张卡；大纲行右侧的小计数 */
  cardCountByChapter: Map<string, number>
  /** 点大纲上的关联计数：把卡片流切成只看这一章；null = 取消过滤 */
  onFilterCardsByChapter: (file: string | null) => void
  filteredChapter: string | null

  cards: CardRecord[]
  cardsLoading: boolean
  cardsError: string | null
  selectedCards: Set<string>
  onToggleCard: (card: CardRecord) => void
  onRefreshCards: () => void
  onCreateCard: () => void
  onEditCard: (card: CardRecord) => void
  onDeleteCard: (card: CardRecord) => void
  onTalkCard: (card: CardRecord) => void
  /** 卡片上「出现在」用的章节标题 */
  chapterTitles: Map<string, string>
  onToggleChapter: (card: CardRecord) => void
  demoLoaded: boolean
  demoBusy: boolean
  onClearDemo: () => void

  /** 推演舱：后台任务与待审报告 */
  jobs: JobRecord[]
  inbox: InboxItem[]
  inboxLoading: boolean
  inboxError: string | null
  jobSubmitting: boolean
  /** 当前这一章挂了几张卡：0 就没法推演 */
  linkedCards: number
  onRunCheck: () => void
  onCancelJob: (id: string) => void
  onRetryJob: (job: JobRecord) => void
  onOpenReport: (item: InboxItem) => void
  onRefreshInbox: () => void
}

const TABS: Array<{ id: SidebarTab; label: string; hint: string }> = [
  { id: 'files', label: '文件', hint: 'workspace/ 下的正文' },
  { id: 'outline', label: '大纲', hint: '按章节序号排的标题结构' },
  { id: 'cards', label: '卡片流', hint: '人物与设定卡片' },
  { id: 'inbox', label: '待审', hint: '推演舱产出的报告：看过再决定改不改' },
]

/**
 * 左栏物理位置固定，只换"看什么"。
 * 三块内容共用一个位置，比另开一栏更省横向空间，写作时视线也不用左右横跳。
 */
export function Sidebar(props: SidebarProps) {
  const { tab, onTabChange } = props
  const activeJobs = props.jobs.filter(
    (job) => job.status === 'queued' || job.status === 'running',
  ).length
  const inboxBadge = props.inbox.length + activeJobs

  return (
    <aside className="pane pane-left">
      <div className="side-tabs" role="tablist" aria-label="左栏视图">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? 'side-tab active' : 'side-tab'}
            title={item.hint}
            onClick={() => onTabChange(item.id)}
          >
            {item.label}
            {item.id === 'inbox' && inboxBadge > 0 && (
              <span className="tab-badge">{inboxBadge > 99 ? '99+' : inboxBadge}</span>
            )}
          </button>
        ))}
      </div>

      {/*
        三个视图全部常驻，用 hidden 切换。
        卸载会让大纲丢掉展开状态与滚动位置——那是最容易被忽略的"切个 Tab 就回到原点"。
      */}
      <div className="side-body">
        <div className="side-view" hidden={tab !== 'files'}>
          <FileList
            files={props.files}
            activeFile={props.activeFile}
            loading={props.filesLoading}
            onSelect={props.onSelect}
            onCreate={props.onCreate}
            onRename={props.onRenameFile}
          />
        </div>

        <div className="side-view" hidden={tab !== 'outline'}>
          <OutlineTree
            chapters={props.outline}
            activeFile={props.activeFile}
            loading={props.outlineLoading}
            error={props.outlineError}
            visible={tab === 'outline'}
            onRefresh={props.onRefreshOutline}
            onOpenChapter={props.onOpenChapter}
            onJump={props.onJumpHeading}
            cardCounts={props.cardCountByChapter}
            filteredChapter={props.filteredChapter}
            onFilterCards={props.onFilterCardsByChapter}
          />
        </div>

        <div className="side-view" hidden={tab !== 'cards'}>
          <CardStream
            cards={props.cards}
            loading={props.cardsLoading}
            error={props.cardsError}
            selected={props.selectedCards}
            onToggle={props.onToggleCard}
            onRefresh={props.onRefreshCards}
            onCreate={props.onCreateCard}
            onEdit={props.onEditCard}
            onDelete={props.onDeleteCard}
            onTalk={props.onTalkCard}
            chapterTitles={props.chapterTitles}
            activeFile={props.activeFile}
            onToggleChapter={props.onToggleChapter}
            filterChapter={props.filteredChapter}
            onClearFilter={() => props.onFilterCardsByChapter(null)}
            demoLoaded={props.demoLoaded}
            demoBusy={props.demoBusy}
            onClearDemo={props.onClearDemo}
          />
        </div>

        <div className="side-view" hidden={tab !== 'inbox'}>
          <InboxPanel
            activeFile={props.activeFile}
            linkedCards={props.linkedCards}
            jobs={props.jobs}
            inbox={props.inbox}
            loading={props.inboxLoading}
            error={props.inboxError}
            submitting={props.jobSubmitting}
            onCreate={props.onRunCheck}
            onCancel={props.onCancelJob}
            onRetry={props.onRetryJob}
            onOpen={props.onOpenReport}
            onRefresh={props.onRefreshInbox}
          />
        </div>
      </div>
    </aside>
  )
}
