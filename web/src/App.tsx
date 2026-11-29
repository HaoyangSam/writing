import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as api from './api/client'
import { CardForm, type CardDraft } from './components/CardForm'
import { CopilotPanel, type ChatSeed } from './components/CopilotPanel'
import { Editor, type EditorHandle, type SelectionInfo } from './components/Editor'
import { HistoryPanel, type HistoryPreview } from './components/HistoryPanel'
import { InboxReader } from './components/InboxReader'
import { Sidebar, type SidebarTab } from './components/Sidebar'
import { ShortcutsDialog } from './onboarding/ShortcutsDialog'
import { markHintDone } from './onboarding/hints'

interface Snapshot {
  from: number
  to: number
  doc: string
}

type Banner = { type: 'error' | 'warn'; text: string } | null

const MODE_STORAGE_KEY = 'writing.workMode'
const CHAPTER_HINTS_KEY = 'writing.chapterHints'

/**
 * 每章被「忽略」的卡片文件名。
 * 只存在浏览器里：这是界面的记性，不是写作数据——换台机器重新提示一次，不丢东西。
 */
function readChapterHints(): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(CHAPTER_HINTS_KEY)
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

/** 记住上次选择的工作模式；localStorage 不可用时静默回落到默认模式。 */
function readStoredMode(): api.WorkMode {
  try {
    const raw = window.localStorage.getItem(MODE_STORAGE_KEY)
    if (api.isWorkMode(raw)) return raw
  } catch {
    // 隐私模式或禁用存储时忽略
  }
  return api.DEFAULT_WORK_MODE
}

export default function App() {
  const [files, setFiles] = useState<api.FileMeta[]>([])
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [mode, setMode] = useState<api.WorkMode>(readStoredMode)
  const [doc, setDoc] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [accepting, setAccepting] = useState(false)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [instruction, setInstruction] = useState('')
  const [candidate, setCandidate] = useState('')
  const [candidateMode, setCandidateMode] = useState<api.WorkMode | null>(null)
  const [generating, setGenerating] = useState(false)
  const [candidateError, setCandidateError] = useState<string | null>(null)
  const [truncated, setTruncated] = useState(false)
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null)
  const [status, setStatus] = useState('就绪')
  const [banner, setBanner] = useState<Banner>(null)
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

  const [outline, setOutline] = useState<api.OutlineChapter[]>([])
  const [outlineLoading, setOutlineLoading] = useState(false)
  const [outlineError, setOutlineError] = useState<string | null>(null)

  const [cards, setCards] = useState<api.CardRecord[]>([])
  const [cardsLoading, setCardsLoading] = useState(false)
  const [cardsError, setCardsError] = useState<string | null>(null)
  /** 勾选注入的卡片文件名。顺序即勾选顺序，用于右侧 chip 展示。 */
  const [pickedCards, setPickedCards] = useState<string[]>([])

  /** 卡片编辑器：null = 关闭；'create' = 新建；CardRecord = 编辑那一张 */
  const [cardEditor, setCardEditor] = useState<'create' | api.CardRecord | null>(null)
  const [cardSaving, setCardSaving] = useState(false)
  const [cardFormError, setCardFormError] = useState<string | null>(null)
  /** 右栏看哪一页：卡片「和它聊聊」要能从左栏切过去 */
  const [copilotTab, setCopilotTab] = useState<'candidate' | 'chat'>('candidate')
  const [chatSeed, setChatSeed] = useState<ChatSeed | null>(null)

  /** 卡片流「只看本章」的过滤；null = 不过滤 */
  const [cardsFilter, setCardsFilter] = useState<string | null>(null)
  /** 每章被忽略的提示条卡片，localStorage 持久化 */
  const [chapterHints, setChapterHints] = useState<Record<string, string[]>>(readChapterHints)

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
  const modeRef = useRef<api.WorkMode>(mode)
  modeRef.current = mode

  // 同步 ref：用于防止 React 状态更新延迟导致的假保存、切文件串台与旧响应回写。
  const docRef = useRef('')
  const activeFileRef = useRef<string | null>(null)
  const expectedMtimeRef = useRef<string | null>(null)
  const editVersionRef = useRef(0)
  const sessionRef = useRef(0)
  const generationTokenRef = useRef(0)

  const refreshFiles = useCallback(async (): Promise<api.FileMeta[]> => {
    try {
      const data = await api.listFiles()
      setFiles(data.files)
      return data.files
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '读取文件列表失败' })
      return []
    }
  }, [])

  const refreshOutline = useCallback(async (): Promise<void> => {
    setOutlineLoading(true)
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
      setSnapshot(null)
      setCandidate('')
      setCandidateMode(null)
      setCandidateError(null)
      setTruncated(false)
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
  }, [])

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
      void refreshDemo()
      void refreshJobs()
      void refreshInbox()
    })()
  }, [refreshFiles, loadFile, refreshCards, refreshDemo, refreshJobs, refreshInbox])

  // 文件列表一变（保存、新建、外部改动）就重扫大纲。纯本地读，几十个文件是毫秒级。
  useEffect(() => {
    void refreshOutline()
  }, [refreshOutline, files])

  const activeJobCount = useMemo(
    () => jobs.filter((job) => job.status === 'queued' || job.status === 'running').length,
    [jobs],
  )

  // 有任务在跑就轮询：任务一结束，报告往往刚落盘，顺手把待审区也重读一次。
  useEffect(() => {
    if (activeJobCount === 0) return
    const timer = window.setInterval(() => {
      void refreshJobs()
      void refreshInbox()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [activeJobCount, refreshJobs, refreshInbox])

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
      // 卡片编辑器与报告阅读层开着时，Esc 归它们自己处理：
      // 先关弹层，不能顺手把专注模式也退了
      if (event.key === 'Escape' && focusMode && !cardEditor && !inboxItem && !shortcutsOpen) {
        setFocusMode(false)
      }
    }
    // 用捕获阶段：CodeMirror 在主输入框上也监听 keydown，捕获能确保不被它的处理器吃掉
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [focusMode, cardEditor, inboxItem, shortcutsOpen])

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
    setCandidate('')
    setCandidateError(null)
    setSnapshot(null)
    setTruncated(false)
    setStatus('已停止生成')
  }, [generating, invalidateGeneration])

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

    const input = window.prompt('新建文件名（需 .md 后缀）', '未命名.md')
    if (input === null) return
    const name = input.trim()
    if (!name) return
    if (dirty && !window.confirm('当前文件有未保存的修改，继续新建会丢失它们。确定吗？')) return

    if (generating || abortRef.current) cancelGenerationForNavigation()

    try {
      await api.createFile(name)
      await refreshFiles()
      await loadFile(name)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '新建失败' })
    }
  }, [dirty, generating, cancelGenerationForNavigation, refreshFiles, loadFile])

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
   * 候选区差异视图的底稿：这次生成要替换掉的那段原文。
   * 必须 memo：每次渲染都重新 slice 会得到一个「新字符串」，候选区那边会误以为换了底稿而重置视图。
   */
  const diffBase = useMemo(
    () => (snapshot ? snapshot.doc.slice(snapshot.from, snapshot.to) : null),
    [snapshot],
  )

  const selectedCards = useMemo(
    () =>
      pickedCards
        .map((file) => cards.find((card) => card.file === file))
        .filter((card): card is api.CardRecord => Boolean(card)),
    [pickedCards, cards],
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
    // 已经勾满 3 张时不再提示：一个点不动的建议就是噪音
    if (pickedCards.length >= api.MAX_PROMPT_CARDS) return null
    const dismissed = new Set(chapterHints[activeFile] ?? [])
    const linked = cards.filter(
      (card) =>
        card.chapters.includes(activeFile) &&
        !pickedCards.includes(card.file) &&
        !dismissed.has(card.file),
    )
    if (linked.length === 0) return null
    return {
      chapter: activeFile,
      title: chapterTitles.get(activeFile) ?? activeFile,
      cards: linked,
    }
  }, [activeFile, cards, pickedCards, chapterHints, chapterTitles])

  useEffect(() => {
    try {
      window.localStorage.setItem(CHAPTER_HINTS_KEY, JSON.stringify(chapterHints))
    } catch {
      // 隐私模式下写不进去，忽略：提示条多出现几次不是错误
    }
  }, [chapterHints])

  const pickChapterCards = useCallback(() => {
    if (!chapterHint) return
    const room = api.MAX_PROMPT_CARDS - pickedCards.length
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
  }, [chapterHint, pickedCards])

  const dismissChapterHint = useCallback(() => {
    if (!activeFile || !chapterHint) return
    const files = chapterHint.cards.map((card) => card.file)
    setChapterHints((prev) => {
      const merged = new Set([...(prev[activeFile] ?? []), ...files])
      return { ...prev, [activeFile]: [...merged] }
    })
  }, [activeFile, chapterHint])

  const toggleCard = useCallback(
    (card: api.CardRecord) => {
      if (pickedCards.includes(card.file)) {
        setPickedCards((prev) => prev.filter((file) => file !== card.file))
        return
      }
      if (pickedCards.length >= api.MAX_PROMPT_CARDS) {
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
      setStatus(`已存入卡片：${result.card.name}`)
      // 存成过一张卡，探讨区那条「选中一句 → 存为卡片」就不用再教了
      markHintDone('chatCapture')
      return result.card
    },
    [refreshCards],
  )

  const openCreateCard = useCallback(() => {
    setCardFormError(null)
    setCardEditor('create')
  }, [])

  const openEditCard = useCallback((card: api.CardRecord) => {
    setCardFormError(null)
    setCardEditor(card)
  }, [])

  const closeCardEditor = useCallback(() => {
    if (cardSaving) return
    setCardEditor(null)
    setCardFormError(null)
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
        } else {
          const result = await api.createCard({
            name: draft.name.trim(),
            role: draft.role.trim(),
            summary: draft.summary.trim(),
            status: draft.status.trim(),
            body: draft.body,
            chapters: draft.chapters,
          })
          setStatus(`已新建卡片：${result.card.name}`)
          markHintDone('chatCapture')
        }
        await refreshCards()
        setCardEditor(null)
      } catch (error) {
        setCardFormError(error instanceof Error ? error.message : '保存卡片失败')
      } finally {
        setCardSaving(false)
      }
    },
    [cardEditor, cardSaving, refreshCards, updateCard],
  )

  /** 另存为新卡：前端唯一的「改名」路径——文件名是实体 ID，不跟着显示名跑。 */
  const duplicateCard = useCallback(
    async (draft: CardDraft) => {
      if (cardSaving) return
      setCardSaving(true)
      setCardFormError(null)
      try {
        const result = await api.createCard({
          name: draft.name.trim(),
          role: draft.role.trim(),
          summary: draft.summary.trim(),
          status: draft.status.trim(),
          body: draft.body,
          chapters: draft.chapters,
        })
        await refreshCards()
        setCardEditor(null)
        setStatus(`已另存为新卡：${result.card.name}`)
        markHintDone('chatCapture')
      } catch (error) {
        setCardFormError(
          error instanceof Error ? `${error.message}（另存请先改个名字）` : '另存失败',
        )
      } finally {
        setCardSaving(false)
      }
    },
    [cardSaving, refreshCards],
  )

  /**
   * 删卡＝移进回收站。
   * 勾选状态必须在这里当场摘掉：等下一次 refreshCards 兜底太晚，
   * 中间任何一次生成都会把一张已经不存在的卡当成"幽灵设定"注入。
   */
  const removeCard = useCallback(
    async (card: api.CardRecord) => {
      if (
        !window.confirm(
          `删除卡片「${card.name}」？\n会移进 studio/cards/.trash/，需要时可以手动找回。`,
        )
      ) {
        return
      }

      try {
        const result = await api.deleteCard(card.file)
        setPickedCards((prev) => prev.filter((file) => file !== card.file))
        setCardEditor((prev) =>
          prev && prev !== 'create' && prev.file === card.file ? null : prev,
        )
        await refreshCards()
        setStatus(`已移入回收站：${result.trashedTo}`)
      } catch (error) {
        setBanner({ type: 'error', text: error instanceof Error ? error.message : '删除卡片失败' })
      }
    },
    [refreshCards],
  )

  /** 从卡片发起探讨：切页、带上这张卡、预填一句开场白——但不替作者发出去。 */
  const talkAboutCard = useCallback(
    (card: api.CardRecord) => {
      if (!pickedCards.includes(card.file)) {
        if (pickedCards.length >= api.MAX_PROMPT_CARDS) {
          setBanner({
            type: 'warn',
            text: `一次最多带 ${api.MAX_PROMPT_CARDS} 张设定，这次没有替你勾选「${card.name}」`,
          })
        } else {
          setPickedCards((prev) => [...prev, card.file])
          setStatus(`已带上「${card.name}」：探讨与下一次生成都会用它`)
        }
      }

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
        setSidebarTab('cards')
        selectFirstParagraph()
      }

      setBanner({
        type: 'warn',
        text:
          result.skipped.length > 0
            ? `演示已载入；${result.skipped.length} 个同名文件已跳过（没有覆盖）`
            : '演示已载入：第一段已选中，勾一张卡就能点生成',
      })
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
        setSnapshot(null)
        setCandidate('')
        setCandidateMode(null)
        setCandidateError(null)
        setTruncated(false)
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
  }, [demoBusy, refreshFiles, refreshCards, refreshDemo])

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
    const runMode = modeRef.current

    setSnapshot({ from, to, doc: docAtGenerate })
    setCandidate('')
    setCandidateMode(runMode)
    setCandidateError(null)
    setTruncated(false)
    setGenerating(true)
    setStatus('正在生成…')

    const controller = new AbortController()
    abortRef.current = controller
    let truncatedFlag = false

    const before = docAtGenerate.slice(Math.max(0, from - 2000), from)
    const after = docAtGenerate.slice(to, to + 1000)

    try {
      await api.streamGenerate(
        {
          mode: runMode,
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
            // 纯字符串拼接，不插任何分隔符
            setCandidate((prev) => prev + event.text)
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
  }, [activeFile, selection, instruction, generating, accepting, restoring, selectedCards])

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
      setSnapshot(null)
      setCandidate('')
      setCandidateMode(null)
      setCandidateError(null)
      setTruncated(false)
      setStatus(`已写入 ${fileAtAccept}`)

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
  ])

  const discard = useCallback(() => {
    setCandidate('')
    setCandidateMode(null)
    setCandidateError(null)
    setSnapshot(null)
    setTruncated(false)
    setStatus('已丢弃候选内容')
  }, [])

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
      setSnapshot(null)
      setCandidate('')
      setCandidateError(null)
      setTruncated(false)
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
  ])

  useEffect(() => {
    if (!banner) return
    const timer = setTimeout(() => setBanner(null), 5000)
    return () => clearTimeout(timer)
  }, [banner])

  const charCount = doc.length
  const selectedLength = selection?.text.length ?? 0
  const canAccept = Boolean(candidate) && !generating && !saving && !accepting

  return (
    <div className={focusMode ? 'app focus' : 'app'}>
      <header className="topbar">
        <div className="brand">
          Writing Studio <span className="brand-ver">V3</span>
        </div>
        <div className="topbar-file">
          {activeFile ?? '未打开文件'}
          {dirty && <span className="dirty-dot">未保存 · Ctrl+S</span>}
        </div>
        <div className="topbar-spacer" />
        <label className="mode-picker" title="切换生成策略；文学重构以外的模式不套用四维法则">
          <span className="mode-picker-label">工作模式</span>
          <select
            className="mode-select"
            value={mode}
            disabled={generating || accepting || restoring}
            onChange={(event) => {
              const next = event.target.value
              if (!api.isWorkMode(next)) return
              setMode(next)
              try {
                window.localStorage.setItem(MODE_STORAGE_KEY, next)
              } catch {
                // 存不下就只在本次会话生效
              }
            }}
          >
            {api.WORK_MODES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className={focusMode ? 'btn ghost active' : 'btn ghost'}
          onClick={() => setFocusMode((prev) => !prev)}
          title={'收起左右两栏，只留正文（Ctrl+\\，Esc 退出）'}
        >
          {focusMode ? '退出专注' : '专注模式'}
        </button>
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

      <main className="layout">
        <Sidebar
          tab={sidebarTab}
          onTabChange={setSidebarTab}
          files={files}
          activeFile={activeFile}
          filesLoading={saving}
          onSelect={handleSelect}
          onCreate={() => void createFile()}
          onRenameFile={renameFile}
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
            setSidebarTab('cards')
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
                <button
                  className="btn tiny ghost"
                  onClick={openHistory}
                  disabled={generating || saving || accepting}
                  title="查看并恢复自动保存的历史版本"
                >
                  历史版本
                </button>
              )}
            </div>
            <span className="panel-meta">
              {charCount} 字符{selectedLength > 0 ? ` · 选中 ${selectedLength}` : ''}
            </span>
          </div>
          {activeFile ? (
            <div className="editor-wrap">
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
                      onClick={() => void loadDemoSandbox()}
                      disabled={demoBusy}
                    >
                      {demoBusy ? '正在准备…' : '一键载入演示沙盒'}
                    </button>
                    <p className="welcome-hint">
                      1 篇示例正文 + 2 张人物卡。载入后第一段已选中——勾一张卡、点生成，
                      就能看见设定怎么进正文。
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
          mode={mode}
          candidateMode={candidateMode}
          hasSelection={selectedLength > 0}
          selectionLength={selectedLength}
          selectionText={selection?.text ?? ''}
          docText={doc}
          file={activeFile}
          instruction={instruction}
          selectedCards={selectedCards}
          tab={copilotTab}
          onTabChange={setCopilotTab}
          chatSeed={chatSeed}
          chapterHint={chapterHint}
          onPickChapterCards={pickChapterCards}
          onDismissChapterHint={dismissChapterHint}
          onRemoveCard={(file) => setPickedCards((prev) => prev.filter((item) => item !== file))}
          onCreateCard={createCard}
          chapterOptions={chapterOptions}
          onInstructionChange={setInstruction}
          candidate={candidate}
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
        key={
          cardEditor === null ? 'closed' : cardEditor === 'create' ? 'create' : cardEditor.file
        }
        target={cardEditor}
        chapterOptions={chapterOptions}
        busy={cardSaving}
        error={cardFormError}
        onSubmit={(draft) => void submitCardForm(draft)}
        onDuplicate={(draft) => void duplicateCard(draft)}
        onClose={closeCardEditor}
      />

      <InboxReader
        item={inboxItem}
        content={inboxContent}
        loading={inboxOpenLoading}
        error={inboxOpenError}
        archiving={archiving}
        onArchive={() => void archiveReport()}
        onClose={closeReport}
      />

      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    </div>
  )
}
