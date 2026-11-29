/**
 * 首现提示（T1）的唯一读写口。
 *
 * 规矩：一个功能只教一次。教过一次就把 key 写成 'done'，之后任何会话都不再出现。
 * 不放进 UserSettings、不上报——它只是"这台机器上的人已经学过"，没有账号概念。
 *
 * 注意：读写都做了 SSR 兜底，ChatPanel / CopilotPanel 会在渲染期直接读，
 * Node 里没有 localStorage，不能让它把整页渲染打挂。
 */

export type HintId = 'chatCapture' | 'pickCards'

export const HINT_KEYS: Record<HintId, string> = {
  /** 探讨区：首条回答下方「选中其中一句 → 存为卡片」 */
  chatCapture: 'writing.hint.chatCapture',
  /** 候选区：有本章卡但一张没勾时「这章写到的人，可以全部勾上」 */
  pickCards: 'writing.hint.pickCards',
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    // 隐私模式下访问 localStorage 会抛，按"没存过"处理
    return null
  }
}

export function isHintDone(id: HintId): boolean {
  const store = storage()
  if (!store) return false
  try {
    return store.getItem(HINT_KEYS[id]) === 'done'
  } catch {
    return false
  }
}

/**
 * 标记一条提示已经教过。
 * 写失败只影响这一次会话（下次还会提示），绝不向上抛：它不该打断保存卡片。
 */
export function markHintDone(id: HintId): void {
  const store = storage()
  if (!store) return
  try {
    store.setItem(HINT_KEYS[id], 'done')
  } catch {
    // 配额满 / 隐私模式：忽略
  }
}

/** 调试与「重看引导」用：把两条首现提示都恢复成未读 */
export function resetHints(): void {
  const store = storage()
  if (!store) return
  for (const key of Object.values(HINT_KEYS)) {
    try {
      store.removeItem(key)
    } catch {
      // 忽略
    }
  }
}

/**
 * 探讨区提示的判定，抽成纯函数是为了能直接测真值表：
 * 只在"这轮只有一条回答、且它已经写完、且没教过"时为真。
 * 生成中不弹——气泡还在长，灰字会被挤来挤去。
 */
export function shouldHintChatCapture(
  answerCount: number,
  sending: boolean,
  done: boolean,
): boolean {
  return !done && !sending && answerCount === 1
}

/**
 * 候选区提示的判定：
 * 本章有可勾的卡、但一张都没勾、且没教过。勾过一张之后永远为假。
 */
export function shouldHintPickCards(
  hasSuggestion: boolean,
  selectedCount: number,
  done: boolean,
): boolean {
  return !done && hasSuggestion && selectedCount === 0
}
