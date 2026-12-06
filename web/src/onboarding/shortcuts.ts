/**
 * 快捷键的唯一数据源。
 *
 * 只列**我们真的绑了**的键：CodeMirror 的 basicSetup 自带撤销/重做/查找，
 * 应用层另绑了 Ctrl+S、Ctrl+\、Esc。Tab 不是缩进键（basicSetup 不含 indentWithTab），
 * 所以这里不能写它——教一个按下去不生效的键，比不教更伤。
 */
export interface ShortcutItem {
  keys: string[]
  label: string
}

export interface ShortcutGroup {
  title: string
  items: ShortcutItem[]
}

export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: '文件',
    items: [{ keys: ['Ctrl', 'S'], label: '保存当前章' }],
  },
  {
    title: '视图',
    items: [
      { keys: ['Ctrl', '\\'], label: '专注模式：收起左右两栏' },
      { keys: ['Esc'], label: '关闭弹层；专注模式下退出' },
      { keys: ['?'], label: '这张快捷键表' },
    ],
  },
  {
    title: '编辑',
    items: [
      { keys: ['Ctrl', 'Z'], label: '撤销' },
      { keys: ['Ctrl', 'Y'], label: '重做' },
      { keys: ['Ctrl', 'F'], label: '在本章里查找' },
    ],
  },
  {
    title: '生成',
    items: [{ keys: ['Ctrl', 'Enter'], label: '用选中的正文生成候选' }],
  },
  {
    title: '探讨',
    items: [
      { keys: ['Enter'], label: '发送' },
      { keys: ['Shift', 'Enter'], label: '换行' },
    ],
  },
]
