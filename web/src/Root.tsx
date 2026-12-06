import { useEffect, useState } from 'react'
import App from './App'
import { BasicApp } from './basic/BasicApp'
import { readStorage, writeStorage } from './lib/storage'

type Mode = 'basic' | 'pro'

const MODE_KEY = 'writing.uiMode'

/**
 * 两套界面共用一个入口。
 *
 * 默认进基础版：第一次打开的人不需要理解文件、卡片、剧本这些词。
 * 专业版是另一套完整工作台，切换不会丢数据——两边读的是同一份本地文件。
 */
export default function Root() {
  const [mode, setMode] = useState<Mode>(() =>
    readStorage(MODE_KEY) === 'pro' ? 'pro' : 'basic',
  )
  /** 基础版点「写成小说」时带过来的会话；专业版直接开在故事桌 */
  const [entrySessionId, setEntrySessionId] = useState<string | null>(null)

  useEffect(() => {
    writeStorage(MODE_KEY, mode)
  }, [mode])

  if (mode === 'basic') {
    return (
      <BasicApp
        onOpenPro={(sessionId) => {
          setEntrySessionId(sessionId ?? null)
          setMode('pro')
        }}
      />
    )
  }

  return (
    <App
      entrySessionId={entrySessionId}
      onOpenBasic={() => {
        setEntrySessionId(null)
        setMode('basic')
      }}
    />
  )
}
