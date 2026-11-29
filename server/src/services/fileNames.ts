import { basename } from 'node:path'

/**
 * 正文文件名的唯一判定。
 *
 * 抽出来是因为现在有两个地方要用它：正文路由（读写改名）与推演舱（任务指向哪一章）。
 * 两处规则一旦漂移，就会出现「接口能建、任务说非法」这种最难查的不一致。
 */
export const MAX_NAME_LENGTH = 120

const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

/**
 * 只接受 workspace 下的单层 .md 文件名。
 * 任何路径分隔符、盘符、上级目录写法都会在此被拒绝。
 */
export function isValidMdName(name: string): boolean {
  if (!name || name.length > MAX_NAME_LENGTH) return false
  // basename 检查：含 "/"、"\"、盘符的名字都会与原串不等
  if (name !== basename(name)) return false
  if (name === '.' || name === '..') return false
  if (!name.toLowerCase().endsWith('.md')) return false
  if (name.includes('\0')) return false
  // Windows 设备保留名：CON.md、COM1.md、CON.foo.md 都不能作为普通文件名。
  const stem = name.slice(0, -3).split('.')[0]?.trim() ?? ''
  if (WINDOWS_RESERVED_NAME.test(stem)) return false
  // Windows 文件名保留字符
  if (/[<>:"|?*]/.test(name)) return false
  // Windows 不允许以点或空格开头/结尾
  if (/^[. ]/.test(name) || /[. ]$/.test(name)) return false
  return true
}
