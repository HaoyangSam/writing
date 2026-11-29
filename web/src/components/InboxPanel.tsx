import type { InboxItem, JobRecord } from '../api/client'

interface InboxPanelProps {
  activeFile: string | null
  /** 本章挂了几张卡；0 就没得查 */
  linkedCards: number
  jobs: JobRecord[]
  inbox: InboxItem[]
  loading: boolean
  error: string | null
  submitting: boolean
  onCreate: () => void
  onCancel: (id: string) => void
  onRetry: (job: JobRecord) => void
  onOpen: (item: InboxItem) => void
  onRefresh: () => void
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = Date.now()
  const diff = now - date.getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`
}

function elapsedLabel(job: JobRecord): string {
  const from = job.startedAt ?? job.createdAt
  const ms = Date.now() - new Date(from).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} 秒`
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

/** 只关心「正在跑」和「最近出过事」的任务；成功的任务由报告列表代表，不重复占位。 */
function splitJobs(jobs: JobRecord[]) {
  const active: JobRecord[] = []
  const problems: JobRecord[] = []
  const cutoff = Date.now() - 24 * 3600_000

  for (const job of jobs) {
    if (job.status === 'queued' || job.status === 'running') {
      active.push(job)
      continue
    }
    if (job.status !== 'failed' && job.status !== 'interrupted') continue
    const when = new Date(job.finishedAt ?? job.updatedAt ?? job.createdAt).getTime()
    if (Number.isFinite(when) && when < cutoff) continue
    problems.push(job)
  }

  return { active, problems: problems.slice(0, 2) }
}

/**
 * 待审区。
 *
 * 它是推演舱唯一的出口：任务给进度，报告给人看。这一栏不提供「一键修好」，
 * 因为机器只负责指出矛盾，改不改、怎么改，永远是作者的事。
 */
export function InboxPanel(props: InboxPanelProps) {
  const { active, problems } = splitJobs(props.jobs)
  const runningThisChapter = props.activeFile
    ? active.some((job) => job.file === props.activeFile)
    : false

  const disabled =
    !props.activeFile || props.linkedCards === 0 || props.submitting || runningThisChapter

  let hint: string | null = null
  if (!props.activeFile) {
    hint = '先打开一章正文，才知道要查哪一章。'
  } else if (props.linkedCards === 0) {
    hint = `「${props.activeFile}」还没挂卡片。到「卡片流」把本章的人物挂到这一章，再来查。`
  } else if (runningThisChapter) {
    hint = '本章正在检查，跑完会出现在下面的待审列表里。'
  }

  return (
    <div className="inbox-pane">
      <div className="subbar">
        <span className="subbar-label">
          {props.inbox.length} 份待审
          {active.length > 0 && <span className="subbar-sub"> · {active.length} 个任务</span>}
        </span>
        <span className="subbar-actions">
          <button
            type="button"
            className="btn tiny ghost"
            onClick={props.onRefresh}
            disabled={props.loading}
            title="重新读一遍待审区（任务状态会自动刷新）"
          >
            {props.loading ? '读取中' : '刷新'}
          </button>
          <button
            type="button"
            className="btn tiny"
            onClick={props.onCreate}
            disabled={disabled}
            title={
              props.linkedCards > 0
                ? `用本章关联的 ${props.linkedCards} 张卡片检查一致性`
                : '本章还没有关联卡片'
            }
          >
            {props.submitting ? '提交中' : '检查本章'}
          </button>
        </span>
      </div>

      {hint && <div className="inbox-hint">{hint}</div>}

      {active.map((job) => (
        <div className="job-row" key={job.id}>
          <span className="job-dot" aria-hidden="true" />
          <div className="job-text">
            <div className="job-title">
              {job.status === 'queued' ? '排队中' : '检查中'} · {job.fileTitle}
            </div>
            <div className="job-meta">
              {job.status === 'queued' ? '交互优先，让位给正在进行的生成' : `已跑 ${elapsedLabel(job)}`}
            </div>
          </div>
          <button
            type="button"
            className="btn tiny ghost"
            onClick={() => props.onCancel(job.id)}
            title="中断这个任务；正文与卡片不会被改动"
          >
            取消
          </button>
        </div>
      ))}

      {problems.map((job) => (
        <div className="job-row broke" key={job.id}>
          <span className="job-bang" aria-hidden="true">
            !
          </span>
          <div className="job-text">
            <div className="job-title">
              {job.status === 'interrupted' ? '上次被中断' : '检查失败'} · {job.fileTitle}
            </div>
            <div className="job-meta">{job.error?.message ?? '没有留下原因'}</div>
          </div>
          <button
            type="button"
            className="btn tiny ghost"
            onClick={() => props.onRetry(job)}
            title="按当下的卡片关联重跑一次"
          >
            重试
          </button>
        </div>
      ))}

      {props.error && <div className="inbox-error">{props.error}</div>}

      {props.inbox.length === 0 ? (
        <div className="inbox-empty">
          <div className="inbox-empty-title">还没有报告</div>
          <p>
            点「检查本章」，推演舱会拿本章关联的卡片逐条对正文，只找硬伤。
            报告不会自动改任何东西——它先进这里，等你过目。
          </p>
        </div>
      ) : (
        <div className="inbox-list">
          {props.inbox.map((item) => (
            <button
              type="button"
              className="inbox-item"
              key={item.name}
              onClick={() => props.onOpen(item)}
              title={item.name}
            >
              <div className="inbox-line">
                <span className="inbox-title">{item.title || item.file || '未命名报告'}</span>
                <span className="inbox-time">{formatWhen(item.generatedAt || item.mtime)}</span>
              </div>
              <div className="inbox-summary">{item.summary || '（无摘要）'}</div>
              <div className="inbox-meta">
                <span className="inbox-tag">一致性</span>
                {item.cards.length > 0 ? ` ${item.cards.length} 张卡` : ' 无卡片记录'}
                {item.status === 'pending' ? ' · 待审' : ''}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
