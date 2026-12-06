/**
 * 巡游前进事件。
 *
 * 单独一个模块、用闭包里的 Set 而不是 window 事件：这几件事只有 App 和引导关心，
 * 挂到 window 上会被别人误听，也让「谁在推进引导」变得难查。
 */
export type TourEventName = 'demo-loaded' | 'generated' | 'accepted' | 'card-saved'

type Listener = (name: TourEventName) => void

const listeners = new Set<Listener>()

export function emitTourEvent(name: TourEventName): void {
  for (const listener of listeners) listener(name)
}

export function onTourEvent(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
