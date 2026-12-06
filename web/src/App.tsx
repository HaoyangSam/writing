import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as api from './api/client'
import { captureNotice, draftFromFragment, isMethodCapture } from './cardCapture'
import { CardForm, type CardDraft } from './components/CardForm'
import { CastWorkspace } from './components/CastWorkspace'
import { readStorage, writeStorage } from './lib/storage'
import { CopilotPanel, type ChatSeed } from './components/CopilotPanel'
import { Editor, type EditorHandle, type SelectionInfo } from './components/Editor'
import { HistoryPanel, type HistoryPreview } from './components/HistoryPanel'
import { Sidebar, type SidebarTab } from './components/Sidebar'
import { ThemeToggle } from './components/ThemeToggle'

// 报告阅读层也带 Markdown 渲染链；不打开报告就不加载。
const InboxReader = lazy(() =>
  import('./components/InboxReader').then((module) => ({ default: module.InboxReader })),
)

// 开局与故事桌整层懒加载：不玩的时候不该为它付首屏体积。
const PlayWorkbench = lazy(() =>
  import('./components/play/PlayWorkbench').then((module) => ({ default: module.PlayWorkbench })),
)

// 故事板同样懒加载：不打开关系网就不加载图形与探讨链。
const Storyboard = lazy(() =>
  import('./components/storyboard/Storyboard').then((module) => ({ default: module.Storyboard })),
)
import { PlayHub } from './components/play/PlayHub'
import { ShortcutsDialog } from './onboarding/ShortcutsDialog'
import { Tour } from './onboarding/Tour'
import { markHintDone, resetHints } from './onboarding/hints'
import { emitTourEvent } from './onboarding/tourEvents'
import { useTour } from './onboarding/useTour'

interface Snapshot {
  from: number
  to: number
  doc: string
}

type Banner = { type: 'error' | 'warn'; text: string } | null

const CHAPTER_HINTS_KEY = 'writing.chapterHints'

/**
 * 每章被「忽略」的卡片文件名。
 * 只存在浏览器里：这是界面的记性，不是写作数据——换台机器重新提示一次，不丢东西。
 */
function readChapterHints(): Record<string, string[]> {
  try {
    const raw = readStorage(CHAPTER_HINTS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Record<string, string[]> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        result[key] = value.filter((item): item is string => typeof item === 'string')
      }
    }
    return result
  } catch {
    return {}
  }
}

/** 状态栏上的缓存命中率：把不可见的成本变成一眼能看到的数字。 */
function formatUsage(usage: api.UsageInfo): string {
  const total = usage.cacheHitTokens + usage.cacheMissTokens
  const reasoning = usage.reasoningTokens ?? 0
  const tail = reasoning > 0 ? `（思考 ${reasoning}）` : ''
  if (total <= 0) return `输入 ${usage.promptTokens} tok${tail}`
  const percent = Math.round((usage.cacheHitTokens / total) * 100)
  return `缓存 ${percent}% · 入 ${usage.promptTokens} / 出 ${usage.completionTokens}${tail}`
}

/** 新建文件时给一个不撞名的默认名，省得用户每次手改序号。 */
function nextUntitledName(files: Array<{ name: string }>): string {
  const used = new Set(files.map((file) => file.name.toLowerCase()))
  for (let index = 1; index < 1000; index += 1) {
    const name = index === 1 ? '未命名.md' : `未命名-${index}.md`
    if (!used.has(name)) return name
  }
  return `未命名-${Date.now()}.md`
}

interface AppProps {
  /** 回到基础版；切走会卸载专业版界面，未保存修改必须先确认 */
  onOpenBasic: () => void
  /** 基础版点「写成小说」带过来的会话：直接打开故事桌 */
  entrySessionId?: string | null
}

export default function App({ onOpenBasic, entrySessionId }: AppProps) {
  const [files, setFiles] = useState<api.FileMeta[]>([])
  const [filesLoading, setFilesLoading] = useState(false)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [doc, setDoc] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [instruction, setInstruction] = useState('')
  const [candidate, setCandidate] = useState('')
  const [generating, setGenerating] = useState(false)
  const [candidateError, setCandidateError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  /** 生成候选的即时设定核对：idle 不显示，checking 显示进行中，done 显示报告。不阻塞接受。 */
  const [candidateCheck, setCandidateCheck] = useState<
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'done'; summary: string; text: string }
  >({ status: 'idle' })
  /** 生成候选里检测到的、尚未建卡的新人物/设定：idle 不显示，done 有值才列出来 */
  const [candidateNewEntities, setCandidateNewEntities] = useState<
    | { status: 'idle' }
    | { status: 'detecting' }
    | { status: 'done'; entities: api.DetectedEntity[] }
  >({ status: 'idle' })
  /** 生成候选触发的卡片状态更新建议：idle/checking 不显示，done 有建议才列出来 */
  const [candidateStatusSuggest, setCandidateStatusSuggest] = useState<
    | { status: 'idle' }
    | { status: 'checking' }
    | { status: 'done'; updates: api.StatusSuggestion[] }
  >({ status: 'idle' })
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null)
  const [status, setStatus] = useState('就绪')
  const [banner, setBanner] = useState<Banner>(null)
  /** 当前可用文风列表；读不到就保持 null，不影响写作 */
  const [styleCatalog, setStyleCatalog] = useState<api.StyleCatalog | null>(null)
  const [styleSaving, setStyleSaving] = useState(false)
  /** 上一次生成的用量，用来在状态栏显示缓存命中率；测试缓存是否真的生效 */
  const [usage, setUsage] = useState<api.UsageInfo | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyEntries, setHistoryEntries] = useState<api.HistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyPreview, setHistoryPreview] = useState<HistoryPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [restoring, setRestoring] = useState(false)

  // 左栏与右栏的视图状态属于纯界面，不进状态机
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('files')
  const [focusMode, setFocusMode] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [playOpen, setPlayOpen] = useState(Boolean(entrySessionId))
  /** 从试玩页点「继续」时带着的局；换局要重挂载工作台 */
  const [playEntrySessionId, setPlayEntrySessionId] = useState<string | null>(entrySessionId ?? null)
  /** 主工作区：写故事 / 人物 / 关系 / 试玩。开局是覆盖层，不占这个状态。 */
  const [workspaceView, setWorkspaceView] = useState<'write' | 'cast' | 'relations' | 'play'>(
    entrySessionId ? 'play' : 'write',
  )

  const [outline, setOutline] = useState<api.OutlineChapter[]>([])
  const [outlineLoading, setOutlineLoading] = useState(false)
  const [outlineError, setOutlineError] = useState<string | null>(null)

  const [cards, setCards] = useState<api.CardRecord[]>([])
  const [cardsLoading, setCardsLoading] = useState(false)
  const [cardsError, setCardsError] = useState<string | null>(null)
  /** 勾选注入的卡片文件名。顺序即勾选顺序，用于右侧 chip 展示。 */
  const [pickedCards, setPickedCards] = useState<string[]>([])
  // 事件回调里要立刻知道当前勾了几张，不能等下一次渲染。
  const pickedCardsRef = useRef(pickedCards)
  pickedCardsRef.current = pickedCards
  // 同理：自动带入算进容量后，回调里要立刻看到「有效集合」有几张
  const selectedCardsRef = useRef<api.CardRecord[]>([])

  /** 卡片编辑器：null = 关闭；'create' = 新建；CardRecord = 编辑那一张 */
  const [cardEditor, setCardEditor] = useState<'create' | api.CardRecord | null>(null)
  const [cardSaving, setCardSaving] = useState(false)
  const [cardFormError, setCardFormError] = useState<string | null>(null)
  const [cardSeed, setCardSeed] = useState<CardDraft | null>(null)
  const [cardNotice, setCardNotice] = useState<string | null>(null)
  const [cardFormSeq, setCardFormSeq] = useState(0)
  /** 编辑器侧「存为卡片」正在让 AI 拆字段：拆完才开表单，避免边敲边被回写冲掉 */
  const [cardExtracting, setCardExtracting] = useState(false)
  /** 右栏看哪一页：卡片「和它聊聊」要能从左栏切过去 */
  const [copilotTab, setCopilotTab] = useState<'candidate' | 'chat'>('candidate')
  const [chatSeed, setChatSeed] = useState<ChatSeed | null>(null)

  /** 卡片流「只看本章」的过滤；null = 不过滤 */
  const [cardsFilter, setCardsFilter] = useState<string | null>(null)
  /** 每章被忽略的提示条卡片，localStorage 持久化 */
  const [chapterHints, setChapterHints] = useState<Record<string, string[]>>(readChapterHints)
  /** 本章被用户手动「移除自动带入」的卡：仅本次会话有效，不写 localStorage */
  const [excludedAuto, setExcludedAuto] = useState<Record<string, string[]>>({})

  /** 演示沙盒：只在空书架时给入口，产物随时可清 */
  const [demo, setDemo] = useState<api.DemoStatus | null>(null)
  const [demoBusy, setDemoBusy] = useState(false)

  /** 推演舱：后台任务与待审报告。任务状态机在服务端，这里只是它的镜子。 */
  const [jobs, setJobs] = useState<api.JobRecord[]>([])
  const [inbox, setInbox] = useState<api.InboxItem[]>([])
  const [inboxLoading, setInboxLoading] = useState(false)
  const [inboxError, setInboxError] = useState<string | null>(null)
  const [jobSubmitting, setJobSubmitting] = useState(false)
  /** 正在看的报告：null = 关闭 */
  const [inboxItem, setInboxItem] = useState<api.InboxItem | null>(null)
  const [inboxContent, setInboxContent] = useState('')
  const [inboxOpenLoading, setInboxOpenLoading] = useState(false)
  const [inboxOpenError, setInboxOpenError] = useState<string | null>(null)
  const [archiving, setArchiving] = useState(false)
  const inboxTokenRef = useRef(0)

  const editorRef = useRef<EditorHandle>(null)
  const abortRef = useRef<AbortController | null>(null)
  const savingRef = useRef(false)
  const chapterLinkRef = useRef(false)
  const bootedRef = useRef(false)

  // 同步 ref：用于防止 React 状态更新延迟导致的假保存、切文件串台与旧响应回写。
  const docRef = useRef('')
  const activeFileRef = useRef<string | null>(null)
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  const expectedMtimeRef = useRef<string | null>(null)
  const editVersionRef = useRef(0)
  const sessionRef = useRef(0)
  const generationTokenRef = useRef(0)
  /** 候选文本镜像：流式生成时同步写，done 后核对要拿到最新完整候选，不依赖 state 刷新时机 */
  const candidateRef = useRef('')
  /** 全库卡片镜像：done 后检测新实体要拿最新卡片名去重，不依赖 state 闭包 */
  const cardsRef = useRef<api.CardRecord[]>([])

  const refreshFiles = useCallback(async (): Promise<api.FileMeta[]> => {
    setFilesLoading(true)
    try {
      const data = await api.listFiles()
      setFiles(data.files)
      return data.files
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '读取文件列表失败' })
      return []
    } finally {
      setFilesLoading(false)
    }
  }, [])

  /**
   * 文风列表单独加载：读失败只影响顶栏下拉框，不挡住写作。
   * 切换后后端下一次生成就会用新文风，前端不需要清候选或重载文件。
   */
  const refreshStyles = useCallback(async (): Promise<void> => {
    try {
      setStyleCatalog(await api.fetchStyleProfiles())
    } catch {
      setStyleCatalog(null)
    }
  }, [])

  const changeStyle = useCallback(
    async (id: string): Promise<void> => {
      if (styleSaving) return
      setStyleSaving(true)
      try {
        const next = await api.setActiveStyle(id)
        setStyleCatalog(next)
        const name =
          id === 'default'
            ? next.default.source === 'manual'
              ? '默认文风（workspace/style.md 手动覆盖）'
              : '默认文风'
            : id
        setStatus(`已切换文风：${name}；下一次生成立即生效`)
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '切换文风失败' })
        void refreshStyles()
      } finally {
        setStyleSaving(false)
      }
    },
    [refreshStyles, styleSaving],
  )

  const refreshOutline = useCallback(async (): Promise<void> => {    setOutlineLoading(true)
    setOutlineError(null)
    try {
      const data = await api.fetchOutline()
      setOutline(data.chapters)
    } catch (error) {
      setOutlineError(error instanceof Error ? error.message : '读取大纲失败')
    } finally {
      setOutlineLoading(false)
    }
  }, [])

  const refreshCards = useCallback(async (): Promise<api.CardRecord[]> => {
    setCardsLoading(true)
    setCardsError(null)
    try {
      const data = await api.fetchCards()
      setCards(data.cards)
      // 卡片被外部删掉时，勾选里不能留下幽灵
      const alive = new Set(data.cards.map((card) => card.file))
      setPickedCards((prev) => prev.filter((file) => alive.has(file)))
      return data.cards
    } catch (error) {
      setCardsError(error instanceof Error ? error.message : '读取卡片失败')
      return []
    } finally {
      setCardsLoading(false)
    }
  }, [])

  const refreshDemo = useCallback(async (): Promise<api.DemoStatus | null> => {
    try {
      const data = await api.fetchDemoStatus()
      setDemo(data)
      return data
    } catch {
      // 演示状态读不到不影响正事，静默降级为「不提供入口」
      setDemo(null)
      return null
    }
  }, [])

  const refreshJobs = useCallback(async (): Promise<void> => {
    try {
      const data = await api.fetchJobs()
      setJobs(data.jobs)
    } catch {
      // 读不到任务列表不该打断写作；下一轮轮询会自愈
    }
  }, [])

  const refreshInbox = useCallback(async (): Promise<void> => {
    setInboxLoading(true)
    setInboxError(null)
    try {
      const data = await api.fetchInbox()
      setInbox(data.items)
    } catch (error) {
      setInboxError(error instanceof Error ? error.message : '读取待审区失败')
    } finally {
      setInboxLoading(false)
    }
  }, [])

  const refreshHistory = useCallback(async (name: string): Promise<api.HistoryEntry[]> => {
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      const data = await api.listHistory(name)
      if (activeFileRef.current !== name) return []
      setHistoryEntries(data.snapshots)
      return data.snapshots
    } catch (error) {
      if (activeFileRef.current === name) {
        setHistoryError(error instanceof Error ? error.message : '读取历史版本失败')
      }
      return []
    } finally {
      if (activeFileRef.current === name) setHistoryLoading(false)
    }
  }, [])

  /** 清掉候选区与生成快照：换文件、导航、丢弃、恢复历史时语义完全一致。 */
  const clearCandidate = useCallback(() => {
    setCandidate('')
    candidateRef.current = ''
    setCandidateError(null)
    setSnapshot(null)
    setTruncated(false)
    setCandidateCheck({ status: 'idle' })
    setCandidateNewEntities({ status: 'idle' })
    setCandidateStatusSuggest({ status: 'idle' })
  }, [])

  const loadFile = useCallback(async (name: string): Promise<boolean> => {
    const session = ++sessionRef.current
    try {
      const data = await api.readFile(name)
      if (session !== sessionRef.current) return false

      activeFileRef.current = name
      docRef.current = data.content
      expectedMtimeRef.current = data.mtime
      editVersionRef.current = 0

      setActiveFile(name)
      setDoc(data.content)
      // 同一文件重新加载时 documentKey 不变，Editor 不会自动 setState；
      // 这里主动整篇替换，保证“写入成功但编辑器同步失败”的兜底路径也真正刷新内容。
      editorRef.current?.replaceAll(data.content)
      setDirty(false)
      setSelection(null)
      clearCandidate()
      setHistoryOpen(false)
      setHistoryEntries([])
      setHistoryError(null)
      setHistoryPreview(null)
      setPreviewLoading(false)
      setStatus(`已打开 ${name}`)
      return true
    } catch (error) {
      if (session === sessionRef.current) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '打开文件失败' })
      }
      return false
    }
  }, [clearCandidate])

  // 首次启动：读健康状态、列文件、自动打开最近修改的一个
  useEffect(() => {
    if (bootedRef.current) return
    bootedRef.current = true

    void (async () => {
      try {
        const health = await api.getHealth()
        setHasApiKey(health.hasApiKey)
      } catch {
        setHasApiKey(null)
      }
      const list = await refreshFiles()
      if (list.length > 0) await loadFile(list[0].name)
      void refreshCards()
      void refreshStyles()
      void refreshDemo()
      void refreshJobs()
      void refreshInbox()
    })()
  }, [refreshFiles, loadFile, refreshCards, refreshStyles, refreshDemo, refreshJobs, refreshInbox])

  // 文件列表一变（保存、新建、外部改动）就重扫大纲。纯本地读，几十个文件是毫秒级。
  useEffect(() => {
    void refreshOutline()
  }, [refreshOutline, files])

  const activeJobCount = useMemo(
    () => jobs.filter((job) => job.status === 'queued' || job.status === 'running').length,
    [jobs],
  )

  /** 三步巡游：只在空书架的新用户自动出现；专注与弹层打开时暂停。 */
  const tour = useTour({
    autoStart: demo?.workspaceEmpty === true,
    paused: focusMode || Boolean(cardEditor) || Boolean(inboxItem) || historyOpen || shortcutsOpen,
  })

  // 有任务在跑就轮询任务状态。待审区只在任务全部结束后重读一次：
  // 每 1.5 秒把上百份报告重新 stat + read 一遍，纯属空转。
  useEffect(() => {
    if (activeJobCount === 0) return
    const timer = window.setInterval(() => {
      void refreshJobs()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [activeJobCount, refreshJobs])

  // 从「有任务」掉到「没任务」的那一下补一次，防最后一次轮询早于报告落盘
  const prevActiveJobsRef = useRef(0)
  useEffect(() => {
    if (prevActiveJobsRef.current > 0 && activeJobCount === 0) {
      void refreshJobs()
      void refreshInbox()
    }
    prevActiveJobsRef.current = activeJobCount
  }, [activeJobCount, refreshJobs, refreshInbox])

  // Ctrl+\ 切换专注模式；专注下按 Esc 退出
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
        event.preventDefault()
        setFocusMode((prev) => !prev)
        return
      }
      // 卡片编辑器、报告阅读层、历史上抽屉开着时，Esc 归它们自己处理：
      // 先关弹层，不能顺手把专注模式也退了
      if (
        event.key === 'Escape' &&
        focusMode &&
        !cardEditor &&
        !inboxItem &&
        !shortcutsOpen &&
        !historyOpen &&
        !playOpen
      ) {
        setFocusMode(false)
      }
    }
    // 用捕获阶段：CodeMirror 在主输入框上也监听 keydown，捕获能确保不被它的处理器吃掉
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [focusMode, cardEditor, inboxItem, shortcutsOpen, historyOpen, playOpen])

  // `?` 唤出快捷键表。输入框/编辑器里按问号不弹——那是正文里要打的字。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && shortcutsOpen) {
        event.stopPropagation()
        setShortcutsOpen(false)
        return
      }
      if (event.key !== '?') return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return
      event.preventDefault()
      setShortcutsOpen((prev) => !prev)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [shortcutsOpen])

  const invalidateGeneration = useCallback(() => {
    generationTokenRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setGenerating(false)
  }, [])

  const stopGenerating = useCallback(() => {
    invalidateGeneration()
    setStatus('已停止生成')
  }, [invalidateGeneration])

  const cancelGenerationForNavigation = useCallback(() => {
    if (!generating && !abortRef.current) return
    invalidateGeneration()
    clearCandidate()
    setStatus('已停止生成')
  }, [generating, invalidateGeneration, clearCandidate])

  const handleSelect = useCallback(
    (name: string) => {
      if (name === activeFile || savingRef.current) return
      if (dirty && !window.confirm('当前文件有未保存的修改，确定切换吗？')) return
      if (generating || abortRef.current) cancelGenerationForNavigation()
      void loadFile(name)
    },
    [activeFile, dirty, generating, cancelGenerationForNavigation, loadFile],
  )

  /**
   * 从大纲跳转到某一章的某一行。
   *
   * 换文件走和左栏一致的保护：先问未保存修改、再打断生成，最后才加载。
   * 定位放到下一帧，因为 loadFile 里 replaceAll 刚把整篇换掉，CodeMirror
   * 需要一次布局才能算出行的真实位置。
   */
  const openChapterAt = useCallback(
    (file: string, line?: number) => {
      if (savingRef.current) return

      const revealSoon = (target: number) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => editorRef.current?.revealLine(target))
        })
      }

      if (file === activeFileRef.current) {
        // 点当前章也算一次导航：回到第一行，不能点了没反应
        revealSoon(line ?? 1)
        return
      }
      if (dirty && !window.confirm('当前文件有未保存的修改，确定切换吗？')) return
      if (generating || abortRef.current) cancelGenerationForNavigation()

      void loadFile(file).then((ok) => {
        if (ok && line) revealSoon(line)
      })
    },
    [dirty, generating, cancelGenerationForNavigation, loadFile],
  )

  const writeWithConflictPrompt = useCallback(
    async (
      name: string,
      content: string,
      expectedMtime: string,
    ): Promise<{ ok: boolean; name: string; mtime: string; snapshot?: string } | null> => {
      try {
        return await api.writeFile(name, content, expectedMtime)
      } catch (error) {
        if (error instanceof api.ApiError && error.code === 'FILE_CONFLICT') {
          const confirmed = window.confirm('文件已在别处修改，是否强行覆盖？')
          if (!confirmed) return null
          return await api.writeFile(name, content, expectedMtime, true)
        }
        throw error
      }
    },
    [],
  )

  const save = useCallback(async () => {
    if (!activeFile || savingRef.current || restoring) return

    const expectedMtime = expectedMtimeRef.current
    if (!expectedMtime) {
      setBanner({ type: 'error', text: '文件尚未完整加载，无法保存' })
      return
    }

    const fileAtSave = activeFile
    const sessionAtSave = sessionRef.current
    const versionAtSave = editVersionRef.current
    const content = docRef.current

    savingRef.current = true
    setSaving(true)
    try {
      const result = await writeWithConflictPrompt(fileAtSave, content, expectedMtime)

      if (result === null) {
        if (sessionAtSave === sessionRef.current && activeFileRef.current === fileAtSave) {
          setDirty(true)
          setStatus('已取消覆盖，文件未改动')
        }
        return
      }

      if (sessionAtSave !== sessionRef.current || activeFileRef.current !== fileAtSave) return

      expectedMtimeRef.current = result.mtime

      if (editVersionRef.current === versionAtSave) {
        setDirty(false)
        setStatus('已保存到磁盘')
      } else {
        // 保存请求期间用户又输入了内容：磁盘只拿到旧文本，绝不能标记为已保存。
        setDirty(true)
        setStatus('已保存，但保存期间又有新修改')
      }

      await refreshFiles()
      if (historyOpen) await refreshHistory(fileAtSave)
    } catch (error) {
      if (sessionAtSave === sessionRef.current && activeFileRef.current === fileAtSave) {
        setDirty(true)
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '保存失败' })
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [activeFile, restoring, historyOpen, refreshFiles, refreshHistory, writeWithConflictPrompt])

  // 全局 Ctrl+S，焦点不在编辑器里时也能保存
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        if (event.defaultPrevented) return
        event.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [save])

  // 有未保存修改时拦截关闭/刷新页面，浏览器会弹出原生确认框。
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const handleChange = useCallback((value: string) => {
    docRef.current = value
    editVersionRef.current += 1
    setDoc(value)
    setDirty(true)
  }, [])

  const createFile = useCallback(async () => {
    if (savingRef.current) return

    const input = window.prompt('新建文件名（可省略 .md）', nextUntitledName(files))
    if (input === null) return
    const trimmed = input.trim()
    if (!trimmed) return
    const name = /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`

    if (files.some((file) => file.name.toLowerCase() === name.toLowerCase())) {
      setBanner({ type: 'warn', text: `已有同名文件「${name}」，换一个名字再建` })
      return
    }
    if (dirty && !window.confirm('当前文件有未保存的修改，继续新建会丢失它们。确定吗？')) return

    if (generating || abortRef.current) cancelGenerationForNavigation()

    try {
      await api.createFile(name)
      await refreshFiles()
      await loadFile(name)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '新建失败' })
    }
  }, [dirty, files, generating, cancelGenerationForNavigation, refreshFiles, loadFile])

  /**
   * 正文改名。
   *
   * 改名不是「换个显示名」——卡片、大纲、历史、编辑器里打开的那个文件全靠文件名认人。
   * 所以这里只负责把请求发出去，真正的迁移在后端一次做完：
   * 搬正文、搬历史（连快照前缀）、扫所有卡片把 chapters 里的旧名换掉。
   *
   * 本文件有未保存修改时直接拒绝：改名后 documentKey 会变，CodeMirror 会重建文档，
   * 撤销栈跟着清空。为一次改名丢掉撤销记录不划算，先保存再来。
   */
  const renameFile = useCallback(
    async (from: string, to: string): Promise<boolean> => {
      if (savingRef.current) return false
      if (from === activeFileRef.current && dirty) {
        setBanner({ type: 'warn', text: '当前文件有未保存的修改，先保存再改名' })
        return false
      }

      const meta = files.find((item) => item.name === from)
      if (!meta) {
        setBanner({ type: 'error', text: '文件列表已过期，刷新后再试' })
        return false
      }

      try {
        let result: api.RenameResult
        try {
          result = await api.renameFile(from, to, meta.mtime)
        } catch (error) {
          // 只改了名、没动内容，冲突时问一句就能继续
          if (error instanceof api.ApiError && error.code === 'FILE_CONFLICT') {
            if (!window.confirm('这个文件刚在别处改过（内容不会受影响）。仍然改名吗？')) return false
            result = await api.renameFile(from, to, meta.mtime, true)
          } else {
            throw error
          }
        }

        if (result.unchanged) return true

        if (activeFileRef.current === from) {
          await loadFile(result.name)
        }

        // 界面里所有拿文件名当键的地方一起换，不留指向旧名字的幽灵
        setCardsFilter((prev) => (prev === from ? result.name : prev))
        setChapterHints((prev) => {
          if (!(from in prev)) return prev
          const { [from]: moved, ...rest } = prev
          return { ...rest, [result.name]: moved }
        })

        const list = await refreshCards()
        // 卡片编辑器开着的那张，章节可能刚被迁移过，换个新记录给它
        setCardEditor((prev) =>
          prev && prev !== 'create' ? list.find((card) => card.file === prev.file) ?? prev : prev,
        )

        await refreshFiles()
        void refreshOutline()

        const updated = result.cards.updated.length
        const skipped = result.cards.skipped.length
        setStatus(
          `已改名：${from} → ${result.name}${updated > 0 ? `，同步 ${updated} 张卡片的关联` : ''}`,
        )

        if (skipped > 0) {
          setBanner({
            type: 'warn',
            text: `${skipped} 张卡片没迁成功（可能刚被改过），在那张卡上手动改一下章节`,
          })
        } else if (result.history === 'conflict') {
          setBanner({
            type: 'warn',
            text: '历史版本留在了旧文件名下（新名字已经有历史目录），没敢合并',
          })
        }

        return true
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '改名失败' })
        return false
      }
    },
    [dirty, files, loadFile, refreshCards, refreshFiles, refreshOutline],
  )

  /**
   * 删除正文：先确认，再软删。
   *
   * 删的是当前打开的文件时，优先打开列表里的下一份；一份都不剩就清空编辑器。
   * 卡片里的章节关联由后端一起摘掉，所以删完要重拉卡片列表，避免界面显示死链。
   */
  const deleteFile = useCallback(
    async (name: string): Promise<boolean> => {
      if (savingRef.current) {
        setBanner({ type: 'warn', text: '正在保存，稍后再删除' })
        return false
      }

      const isActive = activeFileRef.current === name
      const message =
        isActive && dirty
          ? `删除「${name}」会丢弃未保存的修改，并移进 workspace/.trash/。继续？`
          : `删除「${name}」？\n会移进 workspace/.trash/，可手动找回；卡片里的章节关联会一并摘掉。`
      if (!window.confirm(message)) return false

      try {
        const result = await api.deleteFile(name)
        const list = await refreshFiles()
        const cardList = await refreshCards()
        void refreshOutline()

        // 所有拿文件名当键的界面状态一起清掉，不留指向已删文件的幽灵
        setCardsFilter((prev) => (prev === name ? null : prev))
        setChapterHints((prev) => {
          if (!(name in prev)) return prev
          const next = { ...prev }
          delete next[name]
          return next
        })
        setCardEditor((prev) =>
          prev && prev !== 'create'
            ? cardList.find((card) => card.file === prev.file) ?? prev
            : prev,
        )

        if (isActive) {
          const next = list[0]
          if (next) {
            await loadFile(next.name)
          } else {
            abortRef.current?.abort()
            abortRef.current = null
            setGenerating(false)
            activeFileRef.current = null
            docRef.current = ''
            expectedMtimeRef.current = null
            editVersionRef.current = 0
            setActiveFile(null)
            setDoc('')
            setDirty(false)
            setSelection(null)
            clearCandidate()
            editorRef.current?.replaceAll('')
          }
        }

        setStatus(`已移入回收站：${result.trashedTo}`)
        if (result.cards.updated.length > 0) {
          setBanner({
            type: 'warn',
            text: `已从 ${result.cards.updated.length} 张卡片上摘掉「${name}」的章节关联`,
          })
        }
        return true
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '删除失败' })
        return false
      }
    },
    [clearCandidate, dirty, loadFile, refreshCards, refreshFiles, refreshOutline],
  )

  /**
   * 候选区差异视图的底稿：这次生成要替换掉的那段原文。
   * 必须 memo：每次渲染都重新 slice 会得到一个「新字符串」，候选区那边会误以为换了底稿而重置视图。
   */
  const diffBase = useMemo(
    () => (snapshot ? snapshot.doc.slice(snapshot.from, snapshot.to) : null),
    [snapshot],
  )

  /**
   * 本章自动带入的卡：已挂到当前章、没手动勾、也没被本次会话移除的。
   * 手动勾选优先，自动只补满到 3 张——容量红线不动。
   */
  const autoCards = useMemo<api.CardRecord[]>(() => {
    if (!activeFile) return []
    const room = api.MAX_PROMPT_CARDS - pickedCards.length
    if (room <= 0) return []
    const excluded = new Set(excludedAuto[activeFile] ?? [])
    return cards
      .filter(
        (card) =>
          card.chapters.includes(activeFile) &&
          !pickedCards.includes(card.file) &&
          !excluded.has(card.file),
      )
      .slice(0, room)
  }, [activeFile, cards, pickedCards, excludedAuto])

  const autoCardFiles = useMemo(() => new Set(autoCards.map((card) => card.file)), [autoCards])

  // 有效集合 = 手动勾选 + 本章自动带入。生成与探讨共用这一批。
  const selectedCards = useMemo(
    () => [
      ...pickedCards
        .map((file) => cards.find((card) => card.file === file))
        .filter((card): card is api.CardRecord => Boolean(card)),
      ...autoCards,
    ],
    [pickedCards, cards, autoCards],
  )
  selectedCardsRef.current = selectedCards
  cardsRef.current = cards

  /** 写作时常驻可见：本章挂了哪些卡、各自的一句话设定。 */
  const chapterSettingCards = useMemo(
    () => (activeFile ? cards.filter((card) => card.chapters.includes(activeFile)) : []),
    [activeFile, cards],
  )

  /** 大纲是章节的唯一来源：关联只能指向大纲里真实存在的文件。 */
  const chapterOptions = useMemo(
    () => outline.map((chapter) => ({ file: chapter.file, title: chapter.title })),
    [outline],
  )

  const chapterTitles = useMemo(
    () => new Map(outline.map((chapter) => [chapter.file, chapter.title])),
    [outline],
  )

  /** 反向索引：每章挂了多少张卡。卡片最多 500 张，前端内存里算，不打接口。 */
  const cardCountByChapter = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of cards) {
      for (const file of new Set(card.chapters)) {
        counts.set(file, (counts.get(file) ?? 0) + 1)
      }
    }
    return counts
  }, [cards])

  /** 本章挂了几张卡；0 就意味着推演舱没东西可查，按钮直接置灰。 */
  const linkedCards = activeFile ? (cardCountByChapter.get(activeFile) ?? 0) : 0

  const runCheck = useCallback(async (): Promise<void> => {
    if (!activeFile || jobSubmitting) return
    setJobSubmitting(true)
    try {
      const { job } = await api.createJob(activeFile)
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)])
      setSidebarTab('inbox')
      setStatus(`已提交推演：${job.fileTitle}`)
    } catch (error) {
      setBanner({
        type: 'error',
        text: error instanceof Error ? error.message : '提交推演任务失败',
      })
    } finally {
      setJobSubmitting(false)
    }
  }, [activeFile, jobSubmitting])

  const cancelJob = useCallback(
    async (id: string): Promise<void> => {
      try {
        await api.cancelJob(id)
        await refreshJobs()
        setStatus('已取消推演任务')
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '取消失败' })
      }
    },
    [refreshJobs],
  )

  const retryJob = useCallback(async (job: api.JobRecord): Promise<void> => {
    setJobSubmitting(true)
    try {
      const { job: next } = await api.createJob(job.file)
      setJobs((prev) => [next, ...prev.filter((item) => item.id !== next.id)])
      setStatus(`已重新提交：${next.fileTitle}`)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '重试失败' })
    } finally {
      setJobSubmitting(false)
    }
  }, [])

  const openReport = useCallback(async (item: api.InboxItem): Promise<void> => {
    const token = ++inboxTokenRef.current
    setInboxItem(item)
    setInboxContent('')
    setInboxOpenError(null)
    setInboxOpenLoading(true)
    try {
      const data = await api.readInbox(item.name)
      if (token !== inboxTokenRef.current) return
      setInboxItem(data.item)
      setInboxContent(data.content)
    } catch (error) {
      if (token !== inboxTokenRef.current) return
      setInboxOpenError(error instanceof Error ? error.message : '读取报告失败')
    } finally {
      if (token === inboxTokenRef.current) setInboxOpenLoading(false)
    }
  }, [])

  const closeReport = useCallback((): void => {
    inboxTokenRef.current += 1
    setInboxItem(null)
    setInboxContent('')
    setInboxOpenError(null)
    setInboxOpenLoading(false)
  }, [])

  const archiveReport = useCallback(async (): Promise<void> => {
    if (!inboxItem || archiving) return
    setArchiving(true)
    try {
      const { archivedTo } = await api.archiveInbox(inboxItem.name)
      const name = inboxItem.name
      setInbox((prev) => prev.filter((item) => item.name !== name))
      inboxTokenRef.current += 1
      setInboxItem(null)
      setInboxContent('')
      setStatus(`已归档到 ${archivedTo}`)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '归档失败' })
    } finally {
      setArchiving(false)
    }
  }, [inboxItem, archiving])


  /**
   * 候选区提示条的数据：本章挂了、但还没勾选、也没被忽略的卡。
   * 只建议，不自动注入——手动勾选这条红线不动。
   */
  const chapterHint = useMemo(() => {
    if (!activeFile) return null
    // 有效集合（含自动带入）已满时不再提示：一个点不动的建议就是噪音
    if (selectedCards.length >= api.MAX_PROMPT_CARDS) return null
    const dismissed = new Set(chapterHints[activeFile] ?? [])
    const effective = new Set(selectedCards.map((card) => card.file))
    const linked = cards.filter(
      (card) =>
        card.chapters.includes(activeFile) &&
        !effective.has(card.file) &&
        !dismissed.has(card.file),
    )
    if (linked.length === 0) return null
    return {
      chapter: activeFile,
      title: chapterTitles.get(activeFile) ?? activeFile,
      cards: linked,
    }
  }, [activeFile, cards, selectedCards, chapterHints, chapterTitles])

  useEffect(() => {
    writeStorage(CHAPTER_HINTS_KEY, JSON.stringify(chapterHints))
  }, [chapterHints])

  const pickChapterCards = useCallback(() => {
    if (!chapterHint) return
    const room = api.MAX_PROMPT_CARDS - selectedCards.length
    if (room <= 0) {
      setBanner({
        type: 'warn',
        text: `一次最多带 ${api.MAX_PROMPT_CARDS} 张卡片，先取消一张`,
      })
      return
    }
    const files = chapterHint.cards.slice(0, room).map((card) => card.file)
    setPickedCards((prev) => [...prev, ...files.filter((file) => !prev.includes(file))])
    setStatus(`已勾选本章 ${files.length} 张设定`)
    // 他按过这个按钮了，「可以全部勾上」这条教学到此为止
    markHintDone('pickCards')
  }, [chapterHint, selectedCards])

  const dismissChapterHint = useCallback(() => {
    if (!activeFile || !chapterHint) return
    const files = chapterHint.cards.map((card) => card.file)
    setChapterHints((prev) => {
      const merged = new Set([...(prev[activeFile] ?? []), ...files])
      return { ...prev, [activeFile]: [...merged] }
    })
  }, [activeFile, chapterHint])

  /**
   * 从「交给 AI 的设定」里移除一张：手动勾的从 pickedCards 摘掉；
   * 自动带入的记进本章的排除名单，本次会话不再自动带（不持久化）。
   */
  const removeEffectiveCard = useCallback(
    (file: string) => {
      if (pickedCardsRef.current.includes(file)) {
        setPickedCards((prev) => prev.filter((item) => item !== file))
        return
      }
      if (!activeFile) return
      setExcludedAuto((prev) => {
        const list = new Set(prev[activeFile] ?? [])
        list.add(file)
        return { ...prev, [activeFile]: [...list] }
      })
    },
    [activeFile],
  )

  const toggleCard = useCallback(
    (card: api.CardRecord) => {
      if (pickedCards.includes(card.file)) {
        setPickedCards((prev) => prev.filter((file) => file !== card.file))
        return
      }
      if (selectedCardsRef.current.length >= api.MAX_PROMPT_CARDS) {
        setBanner({
          type: 'warn',
          text: `一次最多带 ${api.MAX_PROMPT_CARDS} 张卡片，先取消一张`,
        })
        return
      }
      setPickedCards((prev) => [...prev, card.file])
      // 手动勾过一张也算学会，别再用同一句话教第二遍
      markHintDone('pickCards')
    },
    [pickedCards],
  )

  /**
   * 「＋本章」：把当前打开的这一章挂到卡片上 / 摘下来。
   * 走的是同一条 PUT，但只改 chapters，所以后端不会为它消耗快照额度。
   */
  const toggleChapterLink = useCallback(
    async (card: api.CardRecord) => {
      if (!activeFile) {
        setBanner({ type: 'warn', text: '先从左侧打开一章，再挂关联' })
        return
      }
      if (chapterLinkRef.current) return
      chapterLinkRef.current = true

      const linked = card.chapters.includes(activeFile)
      const chapters = linked
        ? card.chapters.filter((file) => file !== activeFile)
        : [...card.chapters, activeFile]

      try {
        await api.updateCard(card.file, {
          name: card.name,
          role: card.role,
          summary: card.summary,
          status: card.status,
          body: card.body,
          chapters,
          expectedMtime: card.mtime,
        })
        await refreshCards()
        setStatus(linked ? `「${card.name}」已从本章摘掉` : `「${card.name}」已挂到本章`)
      } catch (error) {
        if (error instanceof api.ApiError && error.code === 'CARD_CONFLICT') {
          await refreshCards()
          setBanner({ type: 'warn', text: '这张卡刚在别处改过，已刷新，请再点一次' })
        } else {
          setBanner({
            type: 'error',
            text: error instanceof Error ? error.message : '挂载失败',
          })
        }
      } finally {
        chapterLinkRef.current = false
      }
    },
    [activeFile, refreshCards],
  )

  const createCard = useCallback(
    async (input: api.CardInput): Promise<api.CardRecord> => {
      // 失败向上抛，由探讨区的表单就地显示原因（重名、空字段等）
      const result = await api.createCard(input)
      await refreshCards()

      // 存完就勾上：新卡立刻进入下一次生成，不用再跑回左栏找它。
      // 已经带满 3 张时不硬塞，只在状态栏说明。
      const already = pickedCardsRef.current.includes(result.card.file)
      const room = selectedCardsRef.current.length < api.MAX_PROMPT_CARDS
      if (!already && room) {
        setPickedCards((prev) =>
          prev.includes(result.card.file) || prev.length >= api.MAX_PROMPT_CARDS
            ? prev
            : [...prev, result.card.file],
        )
      }

      setStatus(
        already
          ? `已存入卡片：${result.card.name}`
          : room
            ? `已存入并勾选「${result.card.name}」，下一次生成会带上它`
            : `已存入卡片「${result.card.name}」；已带满 ${api.MAX_PROMPT_CARDS} 张，这次没有自动勾选`,
      )
      // 存成过一张卡，探讨区那条「选中一句 → 存为卡片」就不用再教了
      markHintDone('chatCapture')
      emitTourEvent('card-saved')
      return result.card
    },
    [refreshCards],
  )

  const openCreateCard = useCallback(() => {
    setCardFormError(null)
    setCardSeed(null)
    setCardNotice(null)
    setCardFormSeq((value) => value + 1)
    setCardEditor('create')
  }, [])

  const openEditCard = useCallback((card: api.CardRecord) => {
    setCardFormError(null)
    setCardSeed(null)
    setCardNotice(null)
    setCardFormSeq((value) => value + 1)
    setCardEditor(card)
  }, [])

  /**
   * 正文里选中的一段 → 先让 AI 拆字段，再预填卡片表单，默认挂到当前章。
   * 与探讨区「整段存卡」走同一套抽取：规则保底、AI 覆盖、失败静默回退、方法论不进 summary。
   */
  const captureSelectionAsCard = useCallback(async () => {
    if (!selection || !selection.text.trim() || cardExtracting) return
    const raw = selection.text
    const ruleDraft = draftFromFragment(raw)
    // 方法论判断和规则层共用一套：AI 给了 summary 也不让它进——它会跟着每一次生成跑
    const method = isMethodCapture(raw)
    const baseNotice = captureNotice('fragment', ruleDraft, raw)

    // 没配 Key 就别让用户干等：直接用规则预填，行为和改之前一致
    if (hasApiKey === false) {
      setCardFormError(null)
      setCardSeed(ruleDraft)
      setCardNotice(baseNotice)
      setCardFormSeq((value) => value + 1)
      setCardEditor('create')
      return
    }

    setCardExtracting(true)
    let draft = ruleDraft
    let notice = baseNotice
    let failed = false
    try {
      const res = await api.extractCardFields({ raw, source: 'fragment' })
      const s = res.card
      // 规则保底，AI 覆盖非空字段；方法论时 summary 仍留空
      draft = {
        ...ruleDraft,
        name: s.name.trim() || ruleDraft.name,
        role: ['主角', '配角', '设定'].includes(s.role.trim()) ? s.role.trim() : ruleDraft.role,
        summary: method ? '' : s.summary.trim() || ruleDraft.summary,
        status: s.status.trim() || ruleDraft.status,
        // AI 给了档案就用 AI 的，否则保留规则留档的原文
        body: s.body.trim() || ruleDraft.body,
      }
      notice = '字段由 AI 从这段文字拆解，请核对后保存；「一句话设定」会跟着每一次生成跑。'
    } catch {
      // 任意失败（无 Key、并发满、模型抽风）都静默回退规则结果，不让存卡这条链路断
      failed = true
    } finally {
      setCardExtracting(false)
    }
    if (failed) {
      notice = baseNotice
        ? `${baseNotice}（AI 拆解不可用，已用规则预填）`
        : 'AI 拆解不可用，已用规则预填，请核对。'
    }
    setCardFormError(null)
    setCardSeed(draft)
    setCardNotice(notice)
    setCardFormSeq((value) => value + 1)
    setCardEditor('create')
  }, [selection, hasApiKey, cardExtracting])

  /**
   * 把生成时扫到的新实体存成卡片：用模型给的建议字段预填 CardForm，默认挂上当前章。
   * 作者核对后保存才真正落盘——这里只开表单，不写文件。
   */
  const saveDetectedEntity = useCallback(
    (entity: api.DetectedEntity) => {
      const draft: CardDraft = {
        name: entity.name,
        role: entity.role,
        summary: entity.summary,
        status: '',
        body: '',
        chapters: activeFile ? [activeFile] : [],
      }
      setCardFormError(null)
      setCardSeed(draft)
      setCardNotice('字段由 AI 从刚生成的正文里拆解，请核对后保存；「一句话设定」会跟着每一次生成跑。')
      setCardFormSeq((value) => value + 1)
      setCardEditor('create')
    },
    [activeFile],
  )

  /**
   * 应用状态更新建议：用建议的新 status 预填 CardForm，作者核对后保存才真正落盘。
   * 只改 status，其余字段沿用卡片当前值；找不到对应卡就静默忽略。
   */
  const applyStatusSuggest = useCallback((suggestion: api.StatusSuggestion) => {
    const card = cardsRef.current.find((item) => item.name === suggestion.cardName)
    if (!card) return
    const draft: CardDraft = {
      name: card.name,
      role: card.role,
      summary: card.summary,
      status: suggestion.suggestedStatus,
      body: card.body,
      chapters: card.chapters,
    }
    setCardFormError(null)
    setCardSeed(draft)
    setCardNotice(
      suggestion.currentStatus.trim()
        ? `建议把「${card.name}」的状态从「${suggestion.currentStatus}」改为「${suggestion.suggestedStatus}」。请核对后保存。`
        : `建议给「${card.name}」填上状态「${suggestion.suggestedStatus}」。请核对后保存。`,
    )
    setCardFormSeq((value) => value + 1)
    setCardEditor(card)
  }, [])

  const closeCardEditor = useCallback(() => {
    if (cardSaving) return
    setCardEditor(null)
    setCardFormError(null)
    setCardSeed(null)
    setCardNotice(null)
  }, [cardSaving])

  /**
   * 卡片编辑与正文同一套乐观锁。
   * 冲突时不静默覆盖：问一句，作者点头才用 force——这一条对正文和卡片刻度一致。
   */
  const updateCard = useCallback(async (draft: CardDraft, target: api.CardRecord) => {
    const input = {
      name: draft.name.trim(),
      role: draft.role.trim(),
      summary: draft.summary.trim(),
      status: draft.status.trim(),
      body: draft.body,
      chapters: draft.chapters,
    }
    try {
      return await api.updateCard(target.file, { ...input, expectedMtime: target.mtime })
    } catch (error) {
      if (error instanceof api.ApiError && error.code === 'CARD_CONFLICT') {
        if (!window.confirm('这张卡片已在别处被修改，是否强行覆盖？')) return null
        return await api.updateCard(target.file, {
          ...input,
          expectedMtime: target.mtime,
          force: true,
        })
      }
      throw error
    }
  }, [])

  const submitCardForm = useCallback(
    async (draft: CardDraft) => {
      if (cardSaving) return
      if (!draft.name.trim() || !draft.summary.trim()) {
        setCardFormError('名称和一句话设定都要填')
        return
      }

      setCardSaving(true)
      setCardFormError(null)

      try {
        if (cardEditor && cardEditor !== 'create') {
          const result = await updateCard(draft, cardEditor)
          if (!result) return
          setStatus(`已保存卡片：${result.card.name}`)
          await refreshCards()
        } else {
          await createCard({
            name: draft.name.trim(),
            role: draft.role.trim(),
            summary: draft.summary.trim(),
            status: draft.status.trim(),
            body: draft.body,
            chapters: draft.chapters,
          })
        }
        setCardEditor(null)
        setCardSeed(null)
        setCardNotice(null)
      } catch (error) {
        setCardFormError(error instanceof Error ? error.message : '保存卡片失败')
      } finally {
        setCardSaving(false)
      }
    },
    [cardEditor, cardSaving, refreshCards, updateCard, createCard],
  )

  /** 另存为新卡：前端唯一的「改名」路径——文件名是实体 ID，不跟着显示名跑。 */
  const duplicateCard = useCallback(
    async (draft: CardDraft) => {
      if (cardSaving) return
      setCardSaving(true)
      setCardFormError(null)
      try {
        const result = await createCard({
          name: draft.name.trim(),
          role: draft.role.trim(),
          summary: draft.summary.trim(),
          status: draft.status.trim(),
          body: draft.body,
          chapters: draft.chapters,
        })
        setCardEditor(null)
        setCardSeed(null)
        setCardNotice(null)
        setStatus(`已另存为新卡：${result.name}`)
      } catch (error) {
        setCardFormError(error instanceof Error ? `${error.message}（换一个名字再试）` : '另存失败')
      } finally {
        setCardSaving(false)
      }
    },
    [cardSaving, createCard],
  )

  /**
   * 删卡＝移进回收站。
   * 勾选状态必须在这里当场摘掉：等下一次 refreshCards 兜底太晚，
   * 中间任何一次生成都会把一张已经不存在的卡当成"幽灵设定"注入。
   */
  /**
   * 删除卡片。返回 true 表示真的删了（不是点了取消或接口失败），
   * 故事板据此决定要不要清掉当前选中的人物。
   */
  const removeCard = useCallback(
    async (card: api.CardRecord): Promise<boolean> => {
      if (
        !window.confirm(
          `删除卡片「${card.name}」？\n会移进 studio/cards/.trash/，需要时可以手动找回。`,
        )
      ) {
        return false
      }

      try {
        const result = await api.deleteCard(card.file)
        setPickedCards((prev) => prev.filter((file) => file !== card.file))
        setCardEditor((prev) =>
          prev && prev !== 'create' && prev.file === card.file ? null : prev,
        )
        await refreshCards()
        setStatus(`已移入回收站：${result.trashedTo}`)
        return true
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '删除卡片失败' })
        return false
      }
    },
    [refreshCards],
  )

  /** 从卡片发起探讨：切页、带上这张卡、预填一句开场白——但不替作者发出去。 */
  const talkAboutCard = useCallback(
    (card: api.CardRecord) => {
      if (!pickedCards.includes(card.file)) {
        if (selectedCardsRef.current.length >= api.MAX_PROMPT_CARDS) {
          setBanner({
            type: 'warn',
            text: `一次最多带 ${api.MAX_PROMPT_CARDS} 张设定，这次没有替你勾选「${card.name}」`,
          })
        } else {
          setPickedCards((prev) => [...prev, card.file])
          setStatus(`已带上「${card.name}」：探讨与下一次生成都会用它`)
        }
      }

      setWorkspaceView('write')
      setCopilotTab('chat')
      setChatSeed((prev) => ({
        id: (prev?.id ?? 0) + 1,
        text: `「${card.name}」这个人物的动机站得住吗？`,
      }))
    },
    [pickedCards],
  )

  /**
   * 载入演示后选中第一段正文。
   * 少这一下点击，「勾卡 → 生成」才是第一秒能跑通的闭环。
   * 放在双 rAF 里：loadFile 刚换完文档，CodeMirror 要一次布局才算得出行的位置。
   */
  const selectFirstParagraph = useCallback(() => {
    const apply = (attempt: number) => {
      const editor = editorRef.current
      // 空书架时编辑器还没挂载：等它上来，最多重试三次，不能把选区丢在空气里
      if (!editor) {
        if (attempt < 3) window.setTimeout(() => apply(attempt + 1), 120)
        return
      }

      const lines = docRef.current.split('\n')
      let offset = 0
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('---')) {
          const start = offset + line.indexOf(trimmed)
          editor.selectRange(start, start + trimmed.length)
          return
        }
        offset += line.length + 1
      }
    }

    window.requestAnimationFrame(() => window.requestAnimationFrame(() => apply(0)))
  }, [])

  const loadDemoSandbox = useCallback(async () => {
    if (demoBusy) return
    setDemoBusy(true)
    try {
      const result = await api.loadDemo()
      await refreshFiles()
      await refreshCards()
      await refreshDemo()

      const opened = await loadFile(result.file)
      if (opened) {
        setSidebarTab('files')
        selectFirstParagraph()
      }

      setBanner({
        type: 'warn',
        text:
          result.skipped.length > 0
            ? `演示已载入；${result.skipped.length} 个同名文件已跳过（没有覆盖）`
            : '演示已载入：第一段已选中；到「人物」勾一张卡，再回来点生成',
      })
      emitTourEvent('demo-loaded')
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '载入演示失败' })
    } finally {
      setDemoBusy(false)
    }
  }, [demoBusy, refreshFiles, refreshCards, refreshDemo, loadFile, selectFirstParagraph])

  const clearDemoSandbox = useCallback(async () => {
    if (demoBusy) return
    if (!window.confirm('清除演示内容？只会删除没有被你修改过的示例文件。')) return

    setDemoBusy(true)
    try {
      const result = await api.clearDemo()
      await refreshFiles()
      await refreshCards()
      await refreshDemo()

      // 当前打开的就是被删掉的示例：退回空状态，别让编辑器留着一份磁盘上已不存在的内容
      const current = activeFileRef.current
      if (current && result.removed.includes(current)) {
        sessionRef.current += 1
        abortRef.current?.abort()
        abortRef.current = null
        setGenerating(false)
        activeFileRef.current = null
        docRef.current = ''
        expectedMtimeRef.current = null
        editVersionRef.current = 0
        setActiveFile(null)
        setDoc('')
        setDirty(false)
        setSelection(null)
        clearCandidate()
        editorRef.current?.replaceAll('')
      }

      setBanner({
        type: 'warn',
        text:
          result.kept.length > 0
            ? `已清除 ${result.removed.length} 个示例；${result.kept.join('、')} 已被你改过，保留了`
            : `已清除 ${result.removed.length} 个示例文件`,
      })
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '清除示例失败' })
    } finally {
      setDemoBusy(false)
    }
  }, [demoBusy, refreshFiles, refreshCards, refreshDemo, clearCandidate])

  /**
   * 生成完即时核对：拿候选段 × 本次带入的卡跑一次一致性检查。
   * 全用 ref 读最新值，依赖为空所以引用稳定；token 对不上（中途又生成了）就丢弃结果。
   * 任何失败都静默回 idle——核对是加分项，不能挡生成主流程。
   */
  const runCandidateCheck = useCallback(async (token: number): Promise<void> => {
    const cards = selectedCardsRef.current
    if (cards.length === 0) return
    const content = candidateRef.current
    if (!content.trim()) return

    setCandidateCheck({ status: 'checking' })
    try {
      const result = await api.checkCandidate({
        content,
        file: activeFileRef.current ?? undefined,
        cards: cards.map(({ name, role, summary }) => ({ name, role, summary })),
      })
      if (token !== generationTokenRef.current) return
      setCandidateCheck({ status: 'done', summary: result.summary, text: result.text })
    } catch {
      if (token !== generationTokenRef.current) return
      setCandidateCheck({ status: 'idle' })
    }
  }, [])

  /**
   * 生成完扫新实体：拿候选段 × 全库卡片名，找出值得建卡但还没建的人物/设定。
   * 与一致性核对并行触发，各占一个并发槽；token 对不上就丢弃；失败静默。
   */
  const runDetectNewEntities = useCallback(async (token: number): Promise<void> => {
    const content = candidateRef.current
    if (!content.trim()) return

    setCandidateNewEntities({ status: 'detecting' })
    try {
      const result = await api.detectNewEntities({
        content,
        existingNames: cardsRef.current.map((card) => card.name),
      })
      if (token !== generationTokenRef.current) return
      setCandidateNewEntities({ status: 'done', entities: result.entities })
    } catch {
      if (token !== generationTokenRef.current) return
      setCandidateNewEntities({ status: 'idle' })
    }
  }, [])

  /**
   * 生成完检查卡片状态：拿候选段 × 本次带入的卡（含当前 status），判断哪些卡的状态
   * 字段跟不上剧情了。与一致性核对串行（在 B1 完成后触发），避免 B1+B2+B3 同时占满
   * 并发槽；token 对不上就丢弃；失败静默。
   */
  const runStatusSuggest = useCallback(async (token: number): Promise<void> => {
    const cards = selectedCardsRef.current
    if (cards.length === 0) return
    const content = candidateRef.current
    if (!content.trim()) return

    setCandidateStatusSuggest({ status: 'checking' })
    try {
      const result = await api.suggestStatusUpdates({
        content,
        cards: cards.map(({ name, role, summary, status }) => ({ name, role, summary, status })),
      })
      if (token !== generationTokenRef.current) return
      setCandidateStatusSuggest({ status: 'done', updates: result.updates })
    } catch {
      if (token !== generationTokenRef.current) return
      setCandidateStatusSuggest({ status: 'idle' })
    }
  }, [])

  const generate = useCallback(async () => {
    if (!activeFile || !selection || !selection.text.trim()) {
      setCandidateError('请先在正文里选中一段文字')
      return
    }
    if (generating) return
    if (savingRef.current || accepting || restoring) {
      setCandidateError('正在写入磁盘，请等待当前写入完成后再生成')
      return
    }
    if (!expectedMtimeRef.current) {
      setCandidateError('文件尚未完整加载，请重新打开后再生成')
      return
    }

    const from = selection.from
    const to = selection.to
    const docAtGenerate = docRef.current
    const token = generationTokenRef.current + 1
    generationTokenRef.current = token

    setSnapshot({ from, to, doc: docAtGenerate })
    setCandidate('')
    candidateRef.current = ''
    setCandidateError(null)
    setTruncated(false)
    setCandidateCheck({ status: 'idle' })
    setGenerating(true)
    setStatus('正在生成…')
    emitTourEvent('generated')

    const controller = new AbortController()
    abortRef.current = controller
    let truncatedFlag = false

    const before = docAtGenerate.slice(Math.max(0, from - 2000), from)
    const after = docAtGenerate.slice(to, to + 1000)

    try {
      await api.streamGenerate(
        {
          selection: selection.text,
          before,
          after,
          instruction,
          file: activeFile,
          cards: selectedCards.map(({ name, role, summary }) => ({ name, role, summary })),
        },
        (event) => {
          if (token !== generationTokenRef.current) return

          if (event.type === 'delta') {
            // 纯字符串拼接，不插任何分隔符；同步写 ref 供生成完即时核对读取
            setCandidate((prev) => {
              const next = prev + event.text
              candidateRef.current = next
              return next
            })
          } else if (event.type === 'truncated') {
            truncatedFlag = true
            setTruncated(true)
            setStatus('生成中断，可检查后接受')
          } else if (event.type === 'usage') {
            setUsage({
              promptTokens: event.promptTokens,
              completionTokens: event.completionTokens,
              cacheHitTokens: event.cacheHitTokens,
              cacheMissTokens: event.cacheMissTokens,
            })
          } else if (event.type === 'done') {
            setGenerating(false)
            setStatus(truncatedFlag ? '生成中断，等待处理' : '生成完成，等待接受')
            // 生成完即时核对设定：本次带了卡才核对，失败静默，不阻塞接受；
            // 核对完成后串行触发状态检查（B3），避免三个调用同时占满并发槽
            if (selectedCardsRef.current.length > 0) {
              void runCandidateCheck(token).finally(() => {
                void runStatusSuggest(token)
              })
            }
            // 同时扫一遍新人物/设定：与核对并行，失败静默
            void runDetectNewEntities(token)
          } else if (event.type === 'error') {
            setCandidateError(event.message ?? '生成失败')
            setTruncated(false)
            setGenerating(false)
          }
        },
        controller.signal,
      )
    } catch (error) {
      if (token !== generationTokenRef.current) return
      if ((error as Error).name === 'AbortError') {
        setStatus('已停止生成')
      } else {
        setCandidateError(error instanceof Error ? error.message : '生成失败')
      }
    } finally {
      if (token === generationTokenRef.current) {
        abortRef.current = null
        setGenerating(false)
      }
    }
  }, [activeFile, selection, instruction, generating, accepting, restoring, selectedCards, runCandidateCheck, runDetectNewEntities, runStatusSuggest])

  // Ctrl/Cmd+Enter：选完直接生成，不用把视线从正文挪到右栏。
  // 弹层与探讨区里不接管这个组合键，那里有自己的输入语义。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== 'Enter') return
      if (!selection || !selection.text.trim()) return
      const target = event.target as HTMLElement | null
      if (
        target?.closest(
          '.chat-panel, .card-editor, .candidate-input, .shortcuts-card, .history-drawer, .history-modal',
        )
      ) {
        return
      }
      event.preventDefault()
      void generate()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [generate, selection])

  const accept = useCallback(async () => {
    if (
      !activeFile ||
      !snapshot ||
      !candidate ||
      accepting ||
      savingRef.current ||
      generating ||
      restoring
    ) {
      return
    }

    const currentDoc = docRef.current
    if (currentDoc !== snapshot.doc) {
      setCandidateError('生成期间文档已发生变化，为避免位置错位，请重新选中后生成。')
      return
    }

    const expectedMtime = expectedMtimeRef.current
    if (!expectedMtime) {
      setCandidateError('文件尚未完整加载，无法写入')
      return
    }

    if (snapshot.from < 0 || snapshot.to > currentDoc.length || snapshot.from > snapshot.to) {
      setCandidateError('候选区位置已失效，请重新选中后生成。')
      return
    }

    const next = currentDoc.slice(0, snapshot.from) + candidate + currentDoc.slice(snapshot.to)
    const editor = editorRef.current
    if (!editor) {
      setCandidateError('编辑器尚未就绪，请稍后重试。')
      return
    }

    const fileAtAccept = activeFile
    const sessionAtAccept = sessionRef.current
    const from = snapshot.from
    const to = snapshot.to
    const text = candidate

    savingRef.current = true
    setSaving(true)
    setAccepting(true)

    try {
      const result = await writeWithConflictPrompt(fileAtAccept, next, expectedMtime)

      if (result === null) {
        if (sessionAtAccept === sessionRef.current && activeFileRef.current === fileAtAccept) {
          setDirty(true)
          setCandidateError('文件已在别处修改，已取消写入；候选内容仍保留')
        }
        return
      }

      if (sessionAtAccept !== sessionRef.current || activeFileRef.current !== fileAtAccept) return

      // 关键顺序：只有写盘成功返回后，才把候选内容放进编辑器。
      expectedMtimeRef.current = result.mtime
      const applied = editor.replaceRangeSilently(from, to, text)
      if (applied === null) {
        const reloaded = await loadFile(fileAtAccept)
        setStatus(
          reloaded
            ? '写入成功，但编辑器同步失败，已重新打开文件'
            : '写入成功，但编辑器同步失败；请关闭后重新打开该文件',
        )
        return
      }

      docRef.current = applied
      setDoc(applied)
      setDirty(false)
      setSelection(null)
      clearCandidate()
      setStatus(`已写入 ${fileAtAccept}`)
      emitTourEvent('accepted')

      await refreshFiles()
      if (historyOpen) await refreshHistory(fileAtAccept)
    } catch (error) {
      if (sessionAtAccept === sessionRef.current && activeFileRef.current === fileAtAccept) {
        // 写盘失败：编辑器与候选区保持原样；即使原本没有未保存修改，也保持 dirty 以提示用户核对。
        setDirty(true)
        setCandidateError(error instanceof Error ? error.message : '写入失败')
      }
    } finally {
      savingRef.current = false
      setSaving(false)
      setAccepting(false)
    }
  }, [
    activeFile,
    snapshot,
    candidate,
    accepting,
    generating,
    restoring,
    historyOpen,
    refreshFiles,
    refreshHistory,
    loadFile,
    writeWithConflictPrompt,
    clearCandidate,
  ])

  const discard = useCallback(() => {
    clearCandidate()
    setStatus('已丢弃候选内容')
  }, [clearCandidate])

  const openHistory = useCallback(() => {
    if (!activeFile || savingRef.current) return
    setHistoryOpen(true)
    setHistoryEntries([])
    setHistoryPreview(null)
    setHistoryError(null)
    void refreshHistory(activeFile)
  }, [activeFile, refreshHistory])

  const closeHistory = useCallback(() => {
    setHistoryOpen(false)
    setHistoryPreview(null)
    setPreviewLoading(false)
  }, [])

  const closeHistoryPreview = useCallback(() => {
    setHistoryPreview(null)
  }, [])

  const selectHistory = useCallback(
    async (entry: api.HistoryEntry) => {
      if (!activeFile) return
      const sessionAtSelect = sessionRef.current
      const fileAtSelect = activeFile
      setHistoryPreview(null)
      setPreviewLoading(true)
      setHistoryError(null)
      try {
        const data = await api.readHistory(fileAtSelect, entry.snapshot)
        if (sessionAtSelect !== sessionRef.current || activeFileRef.current !== fileAtSelect) return
        setHistoryPreview({ entry, content: data.content })
      } catch (error) {
        if (sessionAtSelect === sessionRef.current && activeFileRef.current === fileAtSelect) {
          setHistoryError(error instanceof Error ? error.message : '读取历史快照失败')
        }
      } finally {
        if (sessionAtSelect === sessionRef.current) setPreviewLoading(false)
      }
    },
    [activeFile],
  )

  const restoreHistory = useCallback(async () => {
    if (
      !activeFile ||
      !historyPreview ||
      dirty ||
      restoring ||
      savingRef.current ||
      generating ||
      accepting
    ) {
      return
    }

    const sessionAtRestore = sessionRef.current
    const fileAtRestore = activeFile
    setRestoring(true)
    setHistoryError(null)
    try {
      const result = await api.restoreFile(fileAtRestore, historyPreview.entry.snapshot)

      // 恢复期间若用户已切走，不要把旧文件的内容塞进新文件的编辑器。
      if (sessionAtRestore !== sessionRef.current || activeFileRef.current !== fileAtRestore) return

      // 程序化整篇替换；Editor 内部会屏蔽 onChange，避免恢复被误判成用户编辑。
      editorRef.current?.replaceAll(historyPreview.content)
      docRef.current = historyPreview.content
      expectedMtimeRef.current = result.mtime
      editVersionRef.current += 1

      setDoc(historyPreview.content)
      setDirty(false)
      setSelection(null)
      clearCandidate()
      setStatus(`已恢复历史版本；恢复前内容已备份为 ${result.backup}`)

      await refreshFiles()
      await refreshHistory(fileAtRestore)
      setHistoryPreview(null)
    } catch (error) {
      if (sessionAtRestore === sessionRef.current && activeFileRef.current === fileAtRestore) {
        setHistoryError(error instanceof Error ? error.message : '恢复历史版本失败')
      }
    } finally {
      setRestoring(false)
    }
  }, [
    activeFile,
    historyPreview,
    dirty,
    restoring,
    generating,
    accepting,
    refreshFiles,
    refreshHistory,
    clearCandidate,
  ])

  useEffect(() => {
    if (!banner) return
    const timer = setTimeout(() => setBanner(null), 5000)
    return () => clearTimeout(timer)
  }, [banner])

  const charCount = doc.length
  const selectedLength = selection?.text.length ?? 0
  const canAccept = Boolean(candidate) && !generating && !saving && !accepting

  /** 切到基础版会卸载专业版界面：有未保存修改时先说清楚，不能悄悄丢。 */
  const switchToBasic = () => {
    if (
      dirtyRef.current &&
      !window.confirm('当前正文还有未保存的修改。切到基础版会离开这个界面，未保存的改动会丢失。继续？')
    ) {
      return
    }
    onOpenBasic()
  }

  return (
    <div className={focusMode ? 'app focus' : 'app'}>
      <div className="ef-tri" aria-hidden>
        <i />
        <i />
        <i />
      </div>
      <header className="topbar">
        <div className="brand">
          Writing Studio <span className="brand-ver">专业版</span>
        </div>
        <button
          type="button"
          className="btn ghost basic-switch"
          onClick={switchToBasic}
          title="回到基础版：不写文件，直接进入一个故事"
        >
          ← 基础版
        </button>
        <div className="topbar-spacer" />
        <label
          className="style-picker"
          title="文风只影响语言特征。默认文风读 workspace/style.md 与 style/；选中具体文风后以 style-profiles/<名字>/ 为准。切换后下一次生成立即生效。"
        >
          <span className="style-picker-label">文风</span>
          <select
            className="style-select"
            value={styleCatalog?.active ?? 'default'}
            disabled={!styleCatalog || styleSaving || generating}
            onChange={(event) => void changeStyle(event.target.value)}
          >
            {!styleCatalog && <option value="default">读取中…</option>}
            {styleCatalog && (
              <>
                <option value="default">
                  {styleCatalog.default.source === 'manual'
                    ? '默认 · 手动覆盖'
                    : `默认 · ${styleCatalog.default.chars} 字`}
                </option>
                {styleCatalog.profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.id} · {profile.chars} 字
                  </option>
                ))}
                {/* 选中的文风目录被删掉时，仍然把它显示出来，不让下拉框偷偷跳回默认 */}
                {styleCatalog.active !== 'default' &&
                  !styleCatalog.profiles.some((profile) => profile.id === styleCatalog.active) && (
                    <option value={styleCatalog.active}>{styleCatalog.active}（文件缺失）</option>
                  )}
              </>
            )}
          </select>
        </label>
        <nav className="view-switch" role="group" aria-label="工作区">
          <button
            type="button"
            aria-pressed={workspaceView === 'write'}
            className={workspaceView === 'write' ? 'view-tab active' : 'view-tab'}
            onClick={() => setWorkspaceView('write')}
            title="正文、候选与 AI 探讨"
          >
            写故事
          </button>
          <button
            type="button"
            aria-pressed={workspaceView === 'cast'}
            className={workspaceView === 'cast' ? 'view-tab active' : 'view-tab'}
            onClick={() => setWorkspaceView('cast')}
            title="人物与设定卡：查看档案、挂章节、勾选注入"
          >
            人物
          </button>
          <button
            type="button"
            aria-pressed={workspaceView === 'relations'}
            className={workspaceView === 'relations' ? 'view-tab active' : 'view-tab'}
            onClick={() => setWorkspaceView('relations')}
            title="人物关系网：看谁和谁有什么关系，讨论并扩写剧情"
          >
            关系
          </button>
          <button
            type="button"
            aria-pressed={workspaceView === 'play'}
            className={workspaceView === 'play' ? 'view-tab active' : 'view-tab'}
            onClick={() => setWorkspaceView('play')}
            title="生成一局脚本杀，或继续上次的故事"
          >
            试玩
          </button>
        </nav>
        <ThemeToggle />
        {workspaceView === 'write' && (
          <button
            className={focusMode ? 'btn ghost active' : 'btn ghost'}
            onClick={() => setFocusMode((prev) => !prev)}
            title={'收起左右两栏，只留正文（Ctrl+\\，Esc 退出）'}
          >
            {focusMode ? '退出专注' : '专注模式'}
          </button>
        )}
        {/* 不脏的时候它不是"可点的按钮"，只是一块灰——干脆不占位置 */}
        {dirty && (
          <button
            className="btn ghost"
            onClick={() => void save()}
            disabled={!activeFile || saving || restoring || accepting}
          >
            保存 Ctrl+S
          </button>
        )}
      </header>

      {banner && (
        <div className={`banner ${banner.type}`}>
          <span>{banner.text}</span>
          <button className="banner-close" onClick={() => setBanner(null)}>
            ×
          </button>
        </div>
      )}

      <main className="layout" hidden={workspaceView !== 'write'}>
        <Sidebar
          tab={sidebarTab}
          onTabChange={setSidebarTab}
          files={files}
          activeFile={activeFile}
          filesLoading={filesLoading}
          onSelect={handleSelect}
          onCreate={() => void createFile()}
          onRenameFile={renameFile}
          onDeleteFile={(name) => void deleteFile(name)}
          outline={outline}
          outlineLoading={outlineLoading}
          outlineError={outlineError}
          onRefreshOutline={() => void refreshOutline()}
          onOpenChapter={(file) => openChapterAt(file)}
          onJumpHeading={openChapterAt}
          cardCountByChapter={cardCountByChapter}
          filteredChapter={cardsFilter}
          onFilterCardsByChapter={(file) => {
            if (!file) {
              setCardsFilter(null)
              return
            }
            // 再点同一个计数＝取消过滤；切到别的章节＝直接换过去
            setCardsFilter((prev) => (prev === file ? null : file))
            setWorkspaceView('cast')
          }}
          cards={cards}
          cardsLoading={cardsLoading}
          cardsError={cardsError}
          selectedCards={new Set(pickedCards)}
          onToggleCard={toggleCard}
          onRefreshCards={() => void refreshCards()}
          onCreateCard={openCreateCard}
          onEditCard={openEditCard}
          onDeleteCard={(card) => void removeCard(card)}
          onTalkCard={talkAboutCard}
          chapterTitles={chapterTitles}
          onToggleChapter={(card) => void toggleChapterLink(card)}
          demoLoaded={Boolean(demo?.loaded)}
          demoBusy={demoBusy}
          onClearDemo={() => void clearDemoSandbox()}
          jobs={jobs}
          inbox={inbox}
          inboxLoading={inboxLoading}
          inboxError={inboxError}
          jobSubmitting={jobSubmitting}
          linkedCards={linkedCards}
          onRunCheck={() => void runCheck()}
          onCancelJob={(id) => void cancelJob(id)}
          onRetryJob={(job) => void retryJob(job)}
          onOpenReport={(item) => void openReport(item)}
          onRefreshInbox={() => void refreshInbox()}
        />

        <section className="pane pane-center">
          <div className="panel-head">
            <div className="panel-head-left">
              <span className="panel-title">{activeFile ?? '正文'}</span>
              {activeFile && (
                <>
                  <button
                    className="btn tiny ghost"
                    onClick={captureSelectionAsCard}
                    disabled={!selection || generating || accepting || restoring || cardExtracting}
                    title={
                      selection
                        ? '把正文里选中的一段摘成卡片，AI 先拆字段再预填，自动挂到当前章'
                        : '先在正文里选中一段人物描写或设定'
                    }
                  >
                    {cardExtracting ? '拆解中…' : '存为卡片'}
                  </button>
                  <button
                    className="btn tiny ghost"
                    onClick={openHistory}
                    disabled={generating || saving || accepting}
                    title="查看并恢复自动保存的历史版本"
                  >
                    历史版本
                  </button>
                </>
              )}
            </div>
            <span className="panel-meta">
              {charCount} 字符{selectedLength > 0 ? ` · 选中 ${selectedLength}` : ''}
            </span>
          </div>
          {activeFile && chapterSettingCards.length > 0 && (
            <div className="chapter-setting">
              <span className="chapter-setting-label">本章设定</span>
              <div className="chapter-setting-list">
                {chapterSettingCards.map((card) => (
                  <span key={card.file} className="chapter-setting-item" title={card.summary}>
                    <b>{card.name}</b>：{card.summary}
                  </span>
                ))}
              </div>
            </div>
          )}
          {activeFile ? (
            <div className="editor-wrap" data-tour="editor">
              <Editor
                ref={editorRef}
                value={doc}
                documentKey={activeFile}
                readOnly={generating || restoring || accepting}
                onChange={handleChange}
                onSelection={setSelection}
                onSave={() => void save()}
              />
            </div>
          ) : (
            <div className="empty center">
              <div className="welcome">
                <div className="welcome-title">空书架</div>
                <p className="welcome-text">
                  左边「文件」可以新建一章。或者先让 AI 探讨出一条设定、存成卡片，再动笔。
                </p>

                {demo?.workspaceEmpty && (
                  <>
                    <button
                      className="btn primary welcome-action"
                      data-tour="demo-load"
                      onClick={() => void loadDemoSandbox()}
                      disabled={demoBusy}
                    >
                      {demoBusy ? '正在准备…' : '一键载入演示沙盒'}
                    </button>
                    <p className="welcome-hint">
                      1 篇示例正文 + 2 张人物卡。载入后第一段已选中——到「人物」勾一张卡、
                      回到这里点生成，就能看见设定怎么进正文。
                    </p>
                  </>
                )}

                {(!demo || !demo.workspaceEmpty) && (
                  <p className="welcome-hint">从左侧选一个 .md 文件，或点「新建」。</p>
                )}
              </div>
            </div>
          )}
        </section>

        <CopilotPanel
          hasSelection={selectedLength > 0}
          selectionLength={selectedLength}
          selectionText={selection?.text ?? ''}
          docText={doc}
          file={activeFile}
          instruction={instruction}
          selectedCards={selectedCards}
          autoCardFiles={autoCardFiles}
          tab={copilotTab}
          onTabChange={setCopilotTab}
          chatSeed={chatSeed}
          chapterHint={chapterHint}
          onPickChapterCards={pickChapterCards}
          onDismissChapterHint={dismissChapterHint}
          onRemoveCard={removeEffectiveCard}
          onCreateCard={createCard}
          chapterOptions={chapterOptions}
          onInstructionChange={setInstruction}
          candidate={candidate}
          candidateCheck={candidateCheck}
          candidateNewEntities={candidateNewEntities}
          onSaveDetectedEntity={saveDetectedEntity}
          candidateStatusSuggest={candidateStatusSuggest}
          onApplyStatusSuggest={applyStatusSuggest}
          onCandidateChange={setCandidate}
          diffBase={diffBase}
          generating={generating}
          editable={Boolean(snapshot)}
          error={candidateError}
          truncated={truncated}
          hasApiKey={hasApiKey}
          busy={saving || accepting || restoring}
          canAccept={canAccept}
          onGenerate={() => void generate()}
          onStop={stopGenerating}
          onAccept={() => void accept()}
          onDiscard={discard}
        />
      </main>

      <CastWorkspace
        active={workspaceView === 'cast'}
        cards={cards}
        loading={cardsLoading}
        error={cardsError}
        selectedCards={new Set(pickedCards)}
        onToggleCard={toggleCard}
        onRefresh={() => void refreshCards()}
        onCreate={openCreateCard}
        onEdit={openEditCard}
        onDelete={(card) => void removeCard(card)}
        onTalk={talkAboutCard}
        chapterTitles={chapterTitles}
        activeFile={activeFile}
        onToggleChapter={(card) => void toggleChapterLink(card)}
        filterChapter={cardsFilter}
        onClearFilter={() => setCardsFilter(null)}
        demoLoaded={Boolean(demo?.loaded)}
        demoBusy={demoBusy}
        onClearDemo={() => void clearDemoSandbox()}
      />

      <PlayHub
        active={workspaceView === 'play'}
        hasApiKey={hasApiKey}
        onOpenWorkbench={(sessionId) => {
          setPlayEntrySessionId(sessionId ?? null)
          setPlayOpen(true)
        }}
      />

      <Suspense fallback={null}>
        <Storyboard
          active={workspaceView === 'relations'}
          cards={cards}
          cardsLoading={cardsLoading}
          hasApiKey={hasApiKey}
          chapterOptions={chapterOptions}
          activeFile={activeFile}
          activeDirty={dirty}
          onCreateCardApi={createCard}
          onCreateCard={openCreateCard}
          onEditCard={openEditCard}
          onDeleteCard={removeCard}
          onOpenChapter={(file) => {
            setWorkspaceView('write')
            void openChapterAt(file)
          }}
          onRefreshCards={() => void refreshCards()}
          onContentWritten={(file) => {
            void refreshFiles()
            void refreshOutline()
            // 只在这章没有未保存修改时自动重载；有改动就让故事板提示用户先处理，
            // 绝不为了刷新界面丢掉写作区里的手稿。
            if (file === activeFileRef.current && !dirtyRef.current) void loadFile(file)
          }}
        />
      </Suspense>

      <footer className="statusbar">
        <span className="statusbar-left">{status}</span>
        <span className="statusbar-right">
          {focusMode && <span className="statusbar-hint">专注模式 · Esc 退出</span>}
          {usage && <span className="statusbar-hint">{formatUsage(usage)}</span>}
          {hasApiKey === false && <span className="statusbar-warn">API Key 未配置</span>}
          <button
            type="button"
            className="statusbar-key"
            onClick={() => setShortcutsOpen(true)}
            title="快捷键（按 ? 也能打开）"
            aria-label="快捷键"
          >
            ?
          </button>
        </span>
      </footer>

      {historyOpen && activeFile && (
        <HistoryPanel
          fileName={activeFile}
          snapshots={historyEntries}
          loading={historyLoading}
          error={historyError}
          preview={historyPreview}
          previewLoading={previewLoading}
          restoring={restoring}
          saving={saving}
          dirty={dirty}
          onClose={closeHistory}
          onSelect={(entry) => void selectHistory(entry)}
          onClosePreview={closeHistoryPreview}
          onRestore={() => void restoreHistory()}
        />
      )}

      <CardForm
        key={cardEditor === null ? 'closed' : `card-${cardFormSeq}`}
        target={cardEditor}
        seed={cardSeed}
        notice={cardNotice}
        defaultChapter={cardEditor === 'create' ? activeFile : null}
        chapterOptions={chapterOptions}
        busy={cardSaving}
        error={cardFormError}
        onSubmit={(draft) => void submitCardForm(draft)}
        onDuplicate={(draft) => void duplicateCard(draft)}
        onClose={closeCardEditor}
      />

      {playOpen && (
        <Suspense fallback={null}>
          <PlayWorkbench
            key={playEntrySessionId ?? 'library'}
            onClose={() => {
              setPlayOpen(false)
              setPlayEntrySessionId(null)
            }}
            initialSessionId={playEntrySessionId ?? undefined}
          />
        </Suspense>
      )}

      {inboxItem && (
        <Suspense fallback={null}>
          <InboxReader
            item={inboxItem}
            content={inboxContent}
            loading={inboxOpenLoading}
            error={inboxOpenError}
            archiving={archiving}
            onArchive={() => void archiveReport()}
            onClose={closeReport}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <ShortcutsDialog
          onClose={() => setShortcutsOpen(false)}
          onRestartTour={() => {
            resetHints()
            tour.restart()
            setShortcutsOpen(false)
          }}
        />
      )}

      {tour.step && (
        <Tour
          step={tour.step}
          index={tour.index}
          total={tour.total}
          onNext={tour.next}
          onSkip={tour.skip}
        />
      )}
    </div>
  )
}
