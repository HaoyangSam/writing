import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { minimalSetup } from 'codemirror'
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { tags } from '@lezer/highlight'

export interface SelectionInfo {
  from: number
  to: number
  text: string
}

export interface EditorHandle {
  replaceRangeSilently: (from: number, to: number, insert: string) => string | null
  replaceAll: (content: string) => void
  /** 把第 line 行（1 基）滚到视口顶部并落光标，供大纲跳转使用。 */
  revealLine: (line: number) => void
  /** 程序化选中一段并滚到视野中央，供演示沙盒「少点一下」。 */
  selectRange: (from: number, to: number) => void
}

interface EditorProps {
  value: string
  documentKey: string
  readOnly: boolean
  onChange: (value: string) => void
  onSelection: (selection: SelectionInfo | null) => void
  onSave: () => void
}

// 编辑器跟界面共用一套陈纸墨字：颜色全部走 CSS 变量，深浅主题切换时不用重建视图。
const editorTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: 'var(--ef-paper)',
      color: 'var(--ef-ink)',
      fontSize: '16px',
    },
    '.cm-content': {
      fontFamily: 'var(--font-editor)',
      lineHeight: '1.9',
      padding: '22px 0',
      caretColor: 'var(--ef-ink)',
    },
    '.cm-line': { padding: '0 28px' },
    '.cm-gutters': {
      backgroundColor: 'var(--ef-paper)',
      color: 'var(--ef-ink-2)',
      border: 'none',
      borderRight: '1px solid var(--ef-rule)',
      fontFamily: 'var(--ef-font-ui)',
      fontStretch: '112%',
      fontSize: '11px',
    },
    '.cm-activeLineGutter': { backgroundColor: 'var(--ef-chip)', color: 'var(--ef-ink)' },
    '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--ef-chip) 55%, transparent)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--ef-signal) 55%, transparent) !important',
      color: 'var(--ef-ink) !important',
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--ef-ink)' },
    '.cm-scroller': { overflow: 'auto' },
  },
  { dark: false },
)

// 不用彩虹配色：标题粗、强调粗、引用与代码退成次要色，正文保持墨色。
const editorHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--ef-ink)', fontWeight: '800' },
  { tag: [tags.heading2, tags.heading3, tags.heading4], color: 'var(--ef-ink)', fontWeight: '700' },
  { tag: tags.strong, color: 'var(--ef-ink)', fontWeight: '800' },
  { tag: tags.emphasis, color: 'var(--ef-ink)', fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--ef-ink)', textDecoration: 'underline' },
  { tag: [tags.url, tags.quote, tags.monospace], color: 'var(--ef-ink-2)' },
  { tag: [tags.meta, tags.comment], color: 'var(--ef-ink-2)' },
  { tag: tags.strikethrough, color: 'var(--ef-ink-2)', textDecoration: 'line-through' },
])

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
        // 写作编辑器不需要代码补全、自动补括号与 lint：它们占体积，也占视线。
        // 其余基础能力保留，用 minimalSetup 打底后按需补回。
        minimalSetup,
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        foldGutter(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        markdown({ base: markdownLanguage }),
        syntaxHighlighting(editorHighlight),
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
          ...searchKeymap,
          ...foldKeymap,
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
