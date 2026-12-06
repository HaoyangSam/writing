import type { TourEventName } from './tourEvents'

/**
 * 三步巡游的数据。
 *
 * 只教「选中 → 生成 → 接受」这条闭环。存卡和推演要等用户先有卡片、先有第二章，
 * 塞进首屏等于在人家还没问题的时候先卖药。
 */
export type TourStepId = 'demo' | 'select' | 'accept'

export interface TourStep {
  id: TourStepId
  /** 高亮锚点的 data-tour 值；找不到锚点时由 Tour 自动跳过 */
  target: string
  title: string
  body: string
  /** 前进方式：event = 用户真的做成了；manual = 自己点下一步/完成 */
  advance: { kind: 'event'; name: TourEventName } | { kind: 'manual' }
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'demo',
    target: 'demo-load',
    title: '先载入一篇示例',
    body: '改坏了也不心疼，随时可以在「人物」里清除示例。',
    advance: { kind: 'event', name: 'demo-loaded' },
  },
  {
    id: 'select',
    target: 'editor',
    title: '选中一段，右边点生成',
    body: '先在正文里选中一句话或一段，再到右栏写一句要求，点「生成」。',
    advance: { kind: 'event', name: 'generated' },
  },
  {
    id: 'accept',
    target: 'accept-write',
    title: '觉得行就写入',
    body: '不满意就丢弃，原稿不会被自动改动。写入前后端会先备份当前版本。',
    advance: { kind: 'manual' },
  },
]

export const TOUR_STORAGE_KEY = 'writing.tour.v1'
