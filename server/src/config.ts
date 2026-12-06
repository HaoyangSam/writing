import { existsSync, mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

// 本文件位于 server/src/config.ts，向上两级即项目根。
const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const projectRoot = resolve(serverDir, '..')

// 显式指定 .env 路径，不依赖 process.cwd()。
dotenv.config({ path: resolve(serverDir, '.env') })

function readPort(raw: string | undefined, fallback: number): number {
  const port = Number(raw ?? fallback)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`无效的端口配置: ${String(raw)}`)
  }
  return port
}

function resolveWorkspaceDir(raw: string | undefined): string {
  const value = raw?.trim()
  if (!value) return resolve(projectRoot, 'workspace')
  return isAbsolute(value) ? value : resolve(projectRoot, value)
}

function readPositiveInt(raw: string | undefined, fallback: number, label: string): number {
  const value = Number(raw ?? fallback)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`无效的 ${label} 配置: ${String(raw)}`)
  }
  return value
}

const workspaceDir = resolveWorkspaceDir(process.env.WORKSPACE_DIR)

export const config = {
  // 故意写死回环地址，不提供 env 覆盖入口：本地写作库不应暴露到局域网。
  host: '127.0.0.1',
  port: readPort(process.env.SERVER_PORT, 8787),
  projectRoot,
  workspaceDir,
  // 正文历史快照目录，跟随 workspace 配置；默认 <projectRoot>/workspace/.history。
  historyDir: resolve(workspaceDir, '.history'),
  // 策划资产（卡片等）。与 workspace 平级：正文目录只放正文，别把卡片混进去。
  studioDir: resolve(projectRoot, 'studio'),
  cardsDir: resolve(projectRoot, 'studio', 'cards'),
  /** 推演舱的任务记录，一个任务一个 JSON；重启后靠它把「运行中」纠正成「已中断」。 */
  jobsDir: resolve(projectRoot, 'studio', 'jobs'),
  /** 待审区：只收机器产物，人工资产不进这里。 */
  inboxDir: resolve(projectRoot, 'studio', '.inbox'),
  /** 已读归档：报告移到这里留档，不删除——下次推演要能对照「上次为什么否了这条」。 */
  reportsDir: resolve(projectRoot, 'studio', 'reports'),
  /** 剧本（playbook）：运行时真相是 playbook.json，playbook.md 只是人类可读导出。 */
  playbooksDir: resolve(projectRoot, 'studio', 'playbooks'),
  /** 故事板：人物来自卡片，关系与节点位置存在这里。 */
  storyboardFile: resolve(projectRoot, 'studio', 'storyboard.json'),
  /** 会话：机器产物，可以自动写入；续玩、回滚、逐字稿都靠这里。 */
  sessionsDir: resolve(projectRoot, 'studio', 'sessions'),
  webDistDir: resolve(projectRoot, 'web', 'dist'),
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY?.trim() ?? '',
    baseURL: process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com',
    model: process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-chat',
    /**
     * 思考模式用的模型。模型名不写死在代码里：同一个端点可能叫 v4-pro / v4-1-flash，
     * 换渠道只改 env。实测该模型同时支持 thinking enabled / disabled。
     */
    thinkingModel: process.env.DEEPSEEK_THINKING_MODEL?.trim() || 'deepseek-v4-pro',
    /** 思考时给整轮（思考 + 回答）的总额度；不思考时不传，保持旧行为不变。 */
    thinkingMaxTokens: readPositiveInt(
      process.env.DEEPSEEK_THINKING_MAX_TOKENS,
      8192,
      'DEEPSEEK_THINKING_MAX_TOKENS',
    ),
    /**
     * 一次性补全（推演舱）额外给思考预留的额度：max_tokens 同时管思考和回答，
     * 不留这一截就会出现「想完了但答案被截断」。
     */
    thinkingReserve: readPositiveInt(
      process.env.DEEPSEEK_THINKING_RESERVE,
      4096,
      'DEEPSEEK_THINKING_RESERVE',
    ),
    /**
     * 推演舱是否默认开思考。验收期故意默认关：换模型会混进验收变量，
     * 想开就在 server/.env 里写 DEEPSEEK_JOB_THINKING=1。
     */
    jobThinking: process.env.DEEPSEEK_JOB_THINKING?.trim() === '1',
  },
  style: {
    dir: resolve(projectRoot, 'style'),
    summaryFile: resolve(projectRoot, 'style', 'style.md'),
    examplesFile: resolve(projectRoot, 'style', 'examples.md'),
    // 人工强制覆盖说明，优先级高于自动提取结果。
    manualFile: resolve(workspaceDir, 'style.md'),
    /** 多套文风：每个子目录是一套，内含 style.md 与 examples.md。 */
    profilesDir: resolve(projectRoot, 'style-profiles'),
    /** 当前激活的是哪一套；写 studio 而不是 style-profiles，避免把应用状态混进内容目录。 */
    settingsFile: resolve(projectRoot, 'studio', 'style.json'),
    maxChars: readPositiveInt(process.env.STYLE_MAX_CHARS, 2500, 'STYLE_MAX_CHARS'),
  },
}

export function hasApiKey(): boolean {
  return config.deepseek.apiKey.length > 0
}

export function ensureWorkspaceDir(): void {
  if (!existsSync(config.workspaceDir)) {
    mkdirSync(config.workspaceDir, { recursive: true })
  }
}

/** 卡片目录按需创建：老项目升级上来时 studio/ 可能还不存在。 */
export function ensureStudioDir(): void {
  for (const dir of [
    config.cardsDir,
    config.jobsDir,
    config.inboxDir,
    config.reportsDir,
    config.playbooksDir,
    config.sessionsDir,
  ]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true })
    }
  }
}
