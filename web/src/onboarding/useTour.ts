import { useCallback, useEffect, useRef, useState } from 'react'
import { readStorage, removeStorage, writeStorage } from '../lib/storage'
import { TOUR_STEPS, TOUR_STORAGE_KEY, type TourStep } from './steps'
import { onTourEvent } from './tourEvents'

export type TourStatus = 'idle' | 'running' | 'done' | 'skipped'

export interface UseTourOptions {
  /** 空书架且没看过引导时为 true，由 App 依据演示状态传入 */
  autoStart: boolean
  /** 专注模式或弹层打开时暂停：不渲染、不推进、不响应事件 */
  paused: boolean
}

export interface TourController {
  status: TourStatus
  step: TourStep | null
  index: number
  total: number
  next: () => void
  skip: () => void
  restart: () => void
}

/**
 * 三步巡游的状态机：idle → running → done | skipped。
 *
 * 只在「用户真的做成了那件事」时前进，所以事件由 App 在业务成功后发出；
 * 持久化只认一个键，看过就再也不弹。
 */
export function useTour({ autoStart, paused }: UseTourOptions): TourController {
  const [status, setStatus] = useState<TourStatus>('idle')
  const [index, setIndex] = useState(0)

  const statusRef = useRef(status)
  statusRef.current = status
  const indexRef = useRef(index)
  indexRef.current = index
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const finish = useCallback((value: 'done' | 'skipped') => {
    writeStorage(TOUR_STORAGE_KEY, value)
    setStatus(value)
    setIndex(0)
  }, [])

  const next = useCallback(() => {
    if (statusRef.current !== 'running') return
    const nextIndex = indexRef.current + 1
    if (nextIndex >= TOUR_STEPS.length) {
      finish('done')
      return
    }
    setIndex(nextIndex)
  }, [finish])

  useEffect(() => {
    return onTourEvent((name) => {
      if (statusRef.current !== 'running' || pausedRef.current) return
      const step = TOUR_STEPS[indexRef.current]
      if (step?.advance.kind === 'event' && step.advance.name === name) next()
    })
  }, [next])

  useEffect(() => {
    if (statusRef.current !== 'idle') return
    const stored = readStorage(TOUR_STORAGE_KEY)
    if (stored === 'done' || stored === 'skipped') {
      setStatus(stored)
      return
    }
    if (!autoStart) return
    setIndex(0)
    setStatus('running')
  }, [autoStart])

  const skip = useCallback(() => finish('skipped'), [finish])

  const restart = useCallback(() => {
    removeStorage(TOUR_STORAGE_KEY)
    setIndex(0)
    setStatus('running')
  }, [])

  const step = status === 'running' && !paused ? TOUR_STEPS[index] ?? null : null

  return { status, step, index, total: TOUR_STEPS.length, next, skip, restart }
}
