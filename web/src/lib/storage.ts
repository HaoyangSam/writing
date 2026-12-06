/**
 * localStorage 的唯一出口。
 *
 * 隐私模式、禁用存储、SSR 渲染都会让直接访问抛错；这些场景不该让页面挂掉。
 * 统一在这里吞掉异常：读不到就当作没存过，写不进就只影响本次会话。
 */
function store(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readStorage(key: string): string | null {
  try {
    return store()?.getItem(key) ?? null
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    store()?.setItem(key, value)
  } catch {
    // 配额满或隐私模式：静默失败，不打断当前操作
  }
}

export function removeStorage(key: string): void {
  try {
    store()?.removeItem(key)
  } catch {
    // 同上
  }
}
