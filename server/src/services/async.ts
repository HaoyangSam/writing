/**
 * 固定并发的异步映射。
 *
 * 为什么不用 Promise.all 一把梭：大纲一次最多扫 400 章，全部并发读会把
 * 几十 MB 正文同时压进内存，也会把文件句柄打满。并发数设小一点，
 * 既能让 I/O 重叠起来，又能把峰值内存钉在可控范围内。
 *
 * 结果按输入顺序返回，调用方不需要自己排序。
 */
export const IO_CONCURRENCY = 8

export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  if (items.length === 0) return results

  let cursor = 0
  const workerCount = Math.min(Math.max(1, limit), items.length)

  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await task(items[index], index)
    }
  })

  await Promise.all(workers)
  return results
}
