import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TourStep } from './steps'

interface Rect {
  top: number
  left: number
  width: number
  height: number
}

interface TourProps {
  step: TourStep
  index: number
  total: number
  onNext: () => void
  onSkip: () => void
}

/** 高亮洞比锚点外扩几像素，让边框不贴着按钮。 */
const HOLE_PAD = 6
/** 气泡与锚点的间距。 */
const GAP = 12
/** 气泡离视口边缘的最小留白。 */
const EDGE = 12

function measure(target: string): Rect | null {
  const element = document.querySelector<HTMLElement>(`[data-tour="${target}"]`)
  if (!element) return null
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return {
    top: rect.top - HOLE_PAD,
    left: rect.left - HOLE_PAD,
    width: rect.width + HOLE_PAD * 2,
    height: rect.height + HOLE_PAD * 2,
  }
}

/**
 * 巡游的视觉层：一个用超大 box-shadow 挖洞的高亮环 + 一个气泡。
 *
 * 刻意不做全屏遮罩：被教的那个按钮必须能点，用户也要能随时绕过引导自己操作。
 * 滚动、窗口变化、锚点自身尺寸变化（编辑器布局）都会重算位置。
 */
export function Tour({ step, index, total, onNext, onSkip }: TourProps) {
  const [rect, setRect] = useState<Rect | null>(null)
  const [bubble, setBubble] = useState({ width: 0, height: 0 })
  const bubbleRef = useRef<HTMLDivElement>(null)

  const update = useCallback(() => {
    const next = measure(step.target)
    // 位置没变就返回旧对象：否则 400ms 的兜底重算会让引导层持续重渲染。
    setRect((prev) => {
      if (!next) return prev === null ? prev : null
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.height === next.height
      ) {
        return prev
      }
      return next
    })
  }, [step.target])

  useLayoutEffect(() => {
    update()

    const onViewportChange = () => update()
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)

    const anchor = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`)
    let observer: ResizeObserver | null = null
    if (anchor && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onViewportChange)
      observer.observe(anchor)
    }

    // 编辑器接管布局的时机不总在下一帧，给一个低频兜底，避免高亮环停在旧位置
    const timer = window.setInterval(update, 400)

    return () => {
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
      observer?.disconnect()
      window.clearInterval(timer)
    }
  }, [step.target, update])

  // 锚点不在 DOM 里（例如这一步教的东西当前还不存在）：等一会儿仍找不到就跳过
  useEffect(() => {
    if (rect) return
    const timer = window.setTimeout(() => {
      if (!document.querySelector(`[data-tour="${step.target}"]`)) onNext()
    }, 700)
    return () => window.clearTimeout(timer)
  }, [rect, step.target, onNext])

  // 气泡尺寸要量过一次才能算翻转，首帧先按 0 处理，下一帧再定位
  useLayoutEffect(() => {
    const element = bubbleRef.current
    if (!element) return
    const box = element.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) {
      setBubble({ width: box.width, height: box.height })
    }
  }, [step, rect, index])

  const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight

  let top = viewportHeight / 2 - bubble.height / 2
  let left = viewportWidth / 2 - bubble.width / 2
  let placement: 'above' | 'below' | 'center' = 'center'

  if (rect) {
    const below = rect.top + rect.height + GAP
    const above = rect.top - GAP - bubble.height
    if (below + bubble.height <= viewportHeight - EDGE) {
      top = below
      placement = 'below'
    } else if (above >= EDGE) {
      top = above
      placement = 'above'
    } else {
      top = Math.max(EDGE, viewportHeight - bubble.height - EDGE)
      placement = 'below'
    }
    const maxLeft = Math.max(EDGE, viewportWidth - bubble.width - EDGE)
    left = Math.min(Math.max(rect.left, EDGE), maxLeft)
  }

  const isLast = index + 1 >= total

  return (
    <>
      {rect && (
        <div
          className="tour-hole"
          aria-hidden="true"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
        />
      )}

      <div
        ref={bubbleRef}
        className={`tour-bubble ${placement}`}
        style={{ top, left }}
        role="dialog"
        aria-label={step.title}
      >
        <div className="tour-progress">
          {index + 1} / {total}
        </div>
        <div className="tour-title">{step.title}</div>
        <p className="tour-body">{step.body}</p>
        <div className="tour-actions">
          <button type="button" className="btn tiny ghost" onClick={onSkip}>
            跳过引导
          </button>
          <button type="button" className="btn tiny primary" onClick={onNext}>
            {isLast ? '完成' : '下一步'}
          </button>
        </div>
      </div>
    </>
  )
}
