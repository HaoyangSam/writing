import type { Response } from 'express'

const HEARTBEAT_MS = 15_000

export interface SseChannel {
  /** 发送一帧 data。流已关闭时静默丢弃，不抛错。 */
  send: (payload: Record<string, unknown>) => void
  /** 客户端断开或服务端收尾后触发，供上游 abort。 */
  signal: AbortSignal
  closed: () => boolean
  /** 清掉心跳并结束响应；重复调用安全。 */
  end: () => void
}

/**
 * 建立一条 SSE 通道。心跳、客户端断开检测、收尾清理只此一份：
 * 这些细节在改写和对话两条流里必须完全一致，复制两份迟早会分叉。
 */
export function openSse(res: Response): SseChannel {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()

  const controller = new AbortController()
  let closed = false

  // 用 close 判断客户端提前断开；writableEnded 为 true 时是我们自己正常收尾。
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true
      controller.abort()
    }
  })

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n')
  }, HEARTBEAT_MS)

  return {
    send: (payload) => {
      if (!closed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
    },
    signal: controller.signal,
    closed: () => closed,
    end: () => {
      clearInterval(heartbeat)
      if (!closed) res.end()
    },
  }
}
