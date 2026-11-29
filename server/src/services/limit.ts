/**
 * 全局并发闸门。
 *
 * 本机单用户，但每条 SSE 都是长连接：同时三条流在跑既容易撞上游限流，
 * 也会让「谁在等」变得不可见。满了直接 429，比无限排队诚实——
 * 排队对即时生成没有价值（用户等 30 秒比被拒绝更糟），队列留给未来的推演舱。
 */
export const MAX_CONCURRENT = 2

/** 批处理（推演舱）最多占 1 个槽，且必须给交互留出余量。 */
export const MAX_BATCH = 1

let active = 0
let batch = 0

/** 拿到槽位返回释放函数；满了返回 null。释放函数重复调用安全。 */
export function tryAcquireSlot(): (() => void) | null {
  if (active >= MAX_CONCURRENT) return null
  active += 1

  let released = false
  return () => {
    if (released) return
    released = true
    active -= 1
  }
}

/**
 * 批处理槽位：交互优先。
 *
 * 批处理只能在「占用后仍有一个空位留给交互」时才开跑，所以单用户写作时
 * AI 改写永远不会排在一条后台任务后面。拿不到不是错误，等两秒再来。
 */
export function tryAcquireBatchSlot(): (() => void) | null {
  if (batch >= MAX_BATCH) return null
  if (active >= MAX_CONCURRENT - 1) return null
  batch += 1
  active += 1

  let released = false
  return () => {
    if (released) return
    released = true
    batch -= 1
    active -= 1
  }
}

export function activeSlots(): number {
  return active
}
