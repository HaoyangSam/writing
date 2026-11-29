import { useCallback, useEffect, useRef, useState } from 'react'
import * as api from './api/client'
import { CandidatePanel } from './components/CandidatePanel'
import { Editor, type EditorHandle, type SelectionInfo } from './components/Editor'
import { FileList } from './components/FileList'

interface Snapshot {
  from: number
  to: number
  doc: string
}

type Banner = { type: 'error' | 'warn'; text: string } | null

export default function App() {
  const [files, setFiles] = useState<api.FileMeta[]>([])
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [doc, setDoc] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [instruction, setInstruction] = useState('')
  const [candidate, setCandidate] = useState('')
  const [generating, setGenerating] = useState(false)
  const [candidateError, setCandidateError] = useState<string | null>(null)
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null)
  const [status, setStatus] = useState('就绪')
  const [banner, setBanner] = useState<Banner>(null)

  const editorRef = useRef<EditorHandle>(null)
  const abortRef = useRef<AbortController | null>(null)
  const savingRef = useRef(false)
  const bootedRef = useRef(false)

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

  const loadFile = useCallback(async (name: string) => {
    try {
      const data = await api.readFile(name)
      setActiveFile(name)
      setDoc(data.content)
      setDirty(false)
      setSelection(null)
      setSnapshot(null)
      setCandidate('')
      setCandidateError(null)
      setStatus(`已打开 ${name}`)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '打开文件失败' })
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
    })()
  }, [refreshFiles, loadFile])

  const handleSelect = useCallback(
    (name: string) => {
      if (name === activeFile) return
      if (dirty && !window.confirm('当前文件有未保存的修改，确定切换吗？')) return
      void loadFile(name)
    },
    [activeFile, dirty, loadFile],
  )

  const save = useCallback(async () => {
    if (!activeFile || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      await api.writeFile(activeFile, doc)
      setDirty(false)
      setStatus('已保存到磁盘')
      await refreshFiles()
    } catch (error) {
      setDirty(true)
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '保存失败' })
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [activeFile, doc, refreshFiles])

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

  const handleChange = useCallback((value: string) => {
    setDoc(value)
    setDirty(true)
  }, [])

  const createFile = useCallback(async () => {
    const input = window.prompt('新建文件名（需 .md 后缀）', '未命名.md')
    if (input === null) return
    const name = input.trim()
    if (!name) return
    if (dirty && !window.confirm('当前文件有未保存的修改，继续新建会丢失它们。确定吗？')) return

    try {
      await api.createFile(name)
      await refreshFiles()
      await loadFile(name)
    } catch (error) {
      setBanner({ type: 'error', text: error instanceof Error ? error.message : '新建失败' })
    }
  }, [dirty, refreshFiles, loadFile])

  const stopGenerating = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const generate = useCallback(async () => {
    if (!activeFile || !selection || !selection.text.trim()) {
      setCandidateError('请先在正文里选中一段文字')
      return
    }
    if (generating) return

    const from = selection.from
    const to = selection.to
    setSnapshot({ from, to, doc })
    setCandidate('')
    setCandidateError(null)
    setGenerating(true)
    setStatus('正在生成…')

    const controller = new AbortController()
    abortRef.current = controller

    const before = doc.slice(Math.max(0, from - 2000), from)
    const after = doc.slice(to, to + 1000)

    try {
      await api.streamGenerate(
        { selection: selection.text, before, after, instruction, file: activeFile },
        (event) => {
          if (event.type === 'delta') {
            // 纯字符串拼接，不插任何分隔符
            setCandidate((prev) => prev + event.text)
          } else if (event.type === 'done') {
            setGenerating(false)
            setStatus('生成完成，等待接受')
          } else if (event.type === 'error') {
            setCandidateError(event.message ?? '生成失败')
            setGenerating(false)
          }
        },
        controller.signal,
      )
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        setStatus('已停止生成')
      } else {
        setCandidateError(error instanceof Error ? error.message : '生成失败')
      }
    } finally {
      abortRef.current = null
      setGenerating(false)
    }
  }, [activeFile, selection, doc, instruction, generating])

  const accept = useCallback(async () => {
    if (!activeFile || !snapshot || !candidate) return
    if (doc !== snapshot.doc) {
      setCandidateError('生成期间文档已发生变化，为避免位置错位，请重新选中后生成。')
      return
    }

    const editor = editorRef.current
    if (!editor) return

    const next = editor.replaceRange(snapshot.from, snapshot.to, candidate)
    if (next === null) return

    setDoc(next)
    setDirty(false)
    savingRef.current = true
    setSaving(true)

    try {
      await api.writeFile(activeFile, next)
      setSelection(null)
      setSnapshot(null)
      setCandidate('')
      setCandidateError(null)
      setStatus(`已写入 ${activeFile}`)
      await refreshFiles()
    } catch (error) {
      setDirty(true)
      setCandidateError(error instanceof Error ? error.message : '写入失败')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }, [activeFile, snapshot, candidate, doc, refreshFiles])

  const discard = useCallback(() => {
    setCandidate('')
    setCandidateError(null)
    setSnapshot(null)
    setStatus('已丢弃候选内容')
  }, [])

  useEffect(() => {
    if (!banner) return
    const timer = setTimeout(() => setBanner(null), 5000)
    return () => clearTimeout(timer)
  }, [banner])

  const charCount = doc.length
  const selectedLength = selection?.text.length ?? 0
  const canAccept = Boolean(candidate) && !generating && !saving

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          写作工作台 <span className="brand-ver">V3</span>
        </div>
        <div className="topbar-file">
          {activeFile ?? '未打开文件'}
          {dirty && <span className="dirty-dot">未保存</span>}
        </div>
        <div className="topbar-spacer" />
        <button className="btn ghost" onClick={() => void save()} disabled={!activeFile || saving}>
          保存 Ctrl+S
        </button>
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
        <FileList
          files={files}
          activeFile={activeFile}
          loading={saving}
          onSelect={handleSelect}
          onCreate={() => void createFile()}
        />

        <section className="pane pane-center">
          <div className="panel-head">
            <span className="panel-title">{activeFile ?? '正文'}</span>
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
                readOnly={generating}
                onChange={handleChange}
                onSelection={setSelection}
                onSave={() => void save()}
              />
            </div>
          ) : (
            <div className="empty center">从左侧选一个 .md 文件，或点「新建」</div>
          )}
        </section>

        <CandidatePanel
          hasSelection={selectedLength > 0}
          selectionLength={selectedLength}
          instruction={instruction}
          onInstructionChange={setInstruction}
          candidate={candidate}
          generating={generating}
          error={candidateError}
          hasApiKey={hasApiKey}
          canAccept={canAccept}
          onGenerate={() => void generate()}
          onStop={stopGenerating}
          onAccept={() => void accept()}
          onDiscard={discard}
        />
      </main>

      <footer className="statusbar">
        <span>{status}</span>
        <span className="statusbar-right">
          {hasApiKey === false ? 'API Key 未配置' : hasApiKey === true ? 'API 就绪' : ''}
        </span>
      </footer>
    </div>
  )
}
