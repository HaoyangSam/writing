import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { oneDark } from '@codemirror/theme-one-dark'

export interface SelectionInfo {
  from: number
  to: number
  text: string
}

export interface EditorHandle {
  replaceRange: (from: number, to: number, insert: string) => string | null
  replaceRangeSilently: (from: number, to: number, insert: string) => string | null
  replaceAll: (content: string) => void
  /** 把第 line 行（1 基）滚到视口顶部并落光标，供大纲跳转使用。 */
  revealLine: (line: number) => void
  /** 程序化选中一段并滚到视野中央，供演示沙盒「少点一下」。 */
  selectRange: (from: number, to: number) => void
  focus: () => void
}

interface EditorProps {
  value: string
  documentKey: string
  readOnly: boolean
  onChange: (value: string) => void
  onSelection: (selection: SelectionInfo | null) => void
  onSave: () => void
}

const editorTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#1b1f26',
      color: '#d7dce5',
      fontSize: '15px',
    },
    '.cm-content': {
      fontFamily: 'var(--font-editor)',
      lineHeight: '1.8',
      padding: '18px 0',
      caretColor: '#6ea8fe',
    },
    '.cm-line': { padding: '0 24px' },
    '.cm-gutters': {
      backgroundColor: '#1b1f26',
      color: '#5c6472',
      border: 'none',
      borderRight: '1px solid #262c36',
    },
    '.cm-activeLineGutter': { backgroundColor: '#232833', color: '#9aa4b2' },
    '.cm-activeLine': { backgroundColor: '#20252e' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: '#2f4a75 !important',
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#6ea8fe' },
    '.cm-scroller': { overflow: 'auto' },
  },
  { dark: true },
)

function editableExtension(editable: boolean) {
  return [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)]
}

export const Editor = forwardRef<EditorHandle, EditorProps>(function Editor(props, ref) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastKeyRef = useRef(props.documentKey)
  const applyingRef = useRef(false)
  const editableCompartment = useRef(new Compartment()).current

  const callbacksRef = useRef({
    onChange: props.onChange,
    onSelection: props.onSelection,
    onSave: props.onSave,
  })
  callbacksRef.current = {
    onChange: props.onChange,
    onSelection: props.onSelection,
    onSave: props.onSave,
  }

  const readOnlyRef = useRef(props.readOnly)
  readOnlyRef.current = props.readOnly

  const buildState = (doc: string, editable: boolean) =>
    EditorState.create({
      doc,
      extensions: [
        basicSetup,
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        oneDark,
        editorTheme,
        EditorView.lineWrapping,
        editableCompartment.of(editableExtension(editable)),
        EditorView.updateListener.of((update) => {
          // setState 换文档时不要回传，否则会把“切换文件”误判成用户编辑
          if (applyingRef.current) return
          if (update.docChanged) {
            callbacksRef.current.onChange(update.state.doc.toString())
          }
          if (update.docChanged || update.selectionSet) {
            const range = update.state.selection.main
            const text = update.state.sliceDoc(range.from, range.to)
            callbacksRef.current.onSelection(range.empty ? null : { from: range.from, to: range.to, text })
          }
        }),
        keymap.of([
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              callbacksRef.current.onSave()
              return true
            },
          },
        ]),
      ],
    })

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const view = new EditorView({
      state: buildState(props.value, !props.readOnly),
      parent: host,
    })
    viewRef.current = view

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // 视图只创建一次；文档与只读状态由下面两个 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (lastKeyRef.current === props.documentKey) return

    lastKeyRef.current = props.documentKey
    applyingRef.current = true
    view.setState(buildState(props.value, !readOnlyRef.current))
    applyingRef.current = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.documentKey])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ effects: editableCompartment.reconfigure(editableExtension(!props.readOnly)) })
  }, [props.readOnly, editableCompartment])


  useImperativeHandle(
    ref,
    () => ({
      replaceRange(from, to, insert) {
        const view = viewRef.current
        if (!view) return null
        const length = view.state.doc.length
        const safeFrom = Math.max(0, Math.min(from, length))
        const safeTo = Math.max(safeFrom, Math.min(to, length))
        view.dispatch({
          changes: { from: safeFrom, to: safeTo, insert },
          selection: { anchor: safeFrom + insert.length },
        })
        return view.state.doc.toString()
      },
      replaceRangeSilently(from, to, insert) {
        const view = viewRef.current
        if (!view) return null
        const length = view.state.doc.length
        const safeFrom = Math.max(0, Math.min(from, length))
        const safeTo = Math.max(safeFrom, Math.min(to, length))

        // 接受写入成功后由程序替换，不应触发 onChange 被误判成用户编辑。
        applyingRef.current = true
        try {
          view.dispatch({
            changes: { from: safeFrom, to: safeTo, insert },
            selection: { anchor: safeFrom + insert.length },
          })
        } finally {
          applyingRef.current = false
        }
        return view.state.doc.toString()
      },
      replaceAll(content) {
        const view = viewRef.current
        if (!view) return
        // 历史恢复是程序化替换，不能让它触发 onChange 被误判成用户编辑。
        applyingRef.current = true
        try {
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: content },
            selection: { anchor: 0 },
          })
        } finally {
          applyingRef.current = false
        }
      },
      focus() {
        viewRef.current?.focus()
      },
      selectRange(from, to) {
        const view = viewRef.current
        if (!view) return
        const length = view.state.doc.length
        const safeFrom = Math.max(0, Math.min(from, length))
        const safeTo = Math.max(safeFrom, Math.min(to, length))
        // 选区变化会走 updateListener → onSelection，父层拿到的就是真实选区
        view.dispatch({
          selection: { anchor: safeFrom, head: safeTo },
          effects: EditorView.scrollIntoView(safeFrom, { y: 'center' }),
        })
        view.focus()
      },
      revealLine(line: number) {
        const view = viewRef.current
        if (!view) return
        const total = view.state.doc.lines
        const target = Math.min(Math.max(1, Math.trunc(line)), total)
        const pos = view.state.doc.line(target).from
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: 'start' }),
        })
        view.focus()
      },
    }),
    [],
  )

  return <div className="editor-host" ref={hostRef} />
})
