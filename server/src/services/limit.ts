/**
 * 全局并发闸门。
 *
 * 本机单用户，但每条 SSE 都是长连接：同时三条流在跑既容易撞上游限流，
 * 也会让「谁在等」变得不可见。满了直接 429，比无限排队诚实——
 * 排队对即时生成没有价值（用户等 30 秒比被拒绝更糟），队列留给未来的推演舱。
 */
export const MAX_CONCURRENT = 2

let active = 0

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

export function activeSlots(): number {
  return active
}
