import { useEffect, useState } from 'react'
import { readStorage, writeStorage } from './storage'

export type Theme = 'light' | 'dark'

const THEME_KEY = 'writing.theme'

/** 没存过就跟随系统。 */
export function getTheme(): Theme {
  const saved = readStorage(THEME_KEY)
  if (saved === 'light' || saved === 'dark') return saved
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme
}

/** 深浅主题：两套界面共用一个开关，存在 localStorage。 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => getTheme())

  useEffect(() => {
    applyTheme(theme)
    writeStorage(THEME_KEY, theme)
  }, [theme])

  const toggle = () => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
  return { theme, toggle }
}
