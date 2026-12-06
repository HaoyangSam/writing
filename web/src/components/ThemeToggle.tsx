import { useTheme } from '../lib/theme'

/**
 * 深浅主题开关。
 *
 * 浅色是这套界面的主色，深色是另一套完整主题，不是反色。
 * 放在顶栏右侧，用文字而不是图标——没读过设计文档的人也看得懂。
 */
export function ThemeToggle() {
  const { theme, toggle } = useTheme()
  return (
    <button
      type="button"
      className="ef-theme-toggle"
      onClick={toggle}
      title={theme === 'dark' ? '切到浅色' : '切到深色'}
      aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
    >
      {theme === 'dark' ? '浅色' : '深色'}
    </button>
  )
}
