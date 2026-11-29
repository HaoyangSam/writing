import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { basename, resolve, sep } from 'node:path'
import { config } from '../config'
import { serializeCard } from './cards'

/**
 * 演示沙盒：空书架时的第一口饭。
 *
 * 三条铁律（产品侧拍板）：
 * 1. 只在 workspace 为空时提供载入——已经有稿子还弹「载入示例」是骚扰；
 * 2. 逐个用 wx 写入，同名一律跳过，绝不覆盖任何既有文件；
 * 3. 清除时按内容哈希比对，只删「还是我们写进去的那一份」——用户改过的示例就是他的创作。
 */

export const DEMO_BODY_NAME = '示例·修表匠.md'
export const DEMO_CARD_NAMES = ['示例·老钟', '示例·永昌钟表行'] as const

const MANIFEST_FILE = resolve(config.studioDir, '.demo-manifest.json')

interface ManifestEntry {
  path: string
  hash: string
}

interface Manifest {
  version: 1
  entries: ManifestEntry[]
}

export interface DemoStatus {
  /** workspace 里一篇正文都没有（只看单层 .md，不看 .history） */
  workspaceEmpty: boolean
  /** 清单里至少还有一个文件躺在磁盘上 */
  loaded: boolean
}

export interface DemoLoadResult {
  created: string[]
  skipped: string[]
  /** 载入后应该打开的示例正文 */
  file: string
}

export interface DemoClearResult {
  removed: string[]
  kept: string[]
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 只认 workspace 与 studio/cards 下的文件：清单被人改过也删不到别处去。 */
function isAllowedPath(absolute: string): boolean {
  return (
    absolute.startsWith(`${config.workspaceDir}${sep}`) || absolute.startsWith(`${config.cardsDir}${sep}`)
  )
}

async function readManifest(): Promise<ManifestEntry[]> {
  try {
    const raw = await readFile(MANIFEST_FILE, 'utf8')
    const parsed = JSON.parse(raw) as Partial<Manifest>
    if (!Array.isArray(parsed.entries)) return []
    return parsed.entries.filter(
      (entry): entry is ManifestEntry =>
        Boolean(entry) &&
        typeof entry.path === 'string' &&
        typeof entry.hash === 'string' &&
        isAllowedPath(entry.path),
    )
  } catch {
    // 清单丢了就等于「没有演示内容」：宁可少一个清除入口，也不猜着删文件
    return []
  }
}

async function writeManifest(entries: ManifestEntry[]): Promise<void> {
  if (entries.length === 0) {
    await unlink(MANIFEST_FILE).catch(() => undefined)
    return
  }
  await mkdir(config.studioDir, { recursive: true })
  const manifest: Manifest = { version: 1, entries }
  await writeFile(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/**
 * 示例正文。第一段刻意写成「用左手拧后盖」——卡里是左手断指、只用右手。
 * 选中这段点生成，设定与稿子冲突时以谁为准，一眼就能看出来。
 */
const DEMO_BODY = `# 第一章 断指

老钟用左手拧开后盖，凑到灯下看了一眼。

「哪年停的？」

「去年冬天。」

年轻人穿着不合身的西装，袖口短了一截，手一直搭在柜台边缘，像随时准备把表收回去。

永昌钟表行开在城南老街的二楼。楼梯窄，木板被几十年的鞋底磨得发亮。柜台玻璃下压着七张取件单，最早的一张是 1994 年的，字迹已经淡了。

老钟六十岁，背有点驼。左手搭在台面上，拇指和食指之间空着一截——三十年前被冲床吃掉的两根手指，断面早就圆了，像两枚旧纽扣。

「游丝乱了。」他说，「三天后来取。」

年轻人走后，他把放大镜卡在右眼上，一点一点把游丝拨回原位。窗外天黑了，他没开灯。
`

const DEMO_CARD_PERSON = serializeCard(
  {
    name: DEMO_CARD_NAMES[0],
    role: '主角',
    // 注入只送 summary，不送正文：「只用右手」必须写在这一行里，否则模型看不到
    summary: '修表匠，左手断指，所有的活都只用右手；四十年只做一件事：让停摆的东西重新走起来。',
    status: '在店',
    // 挂到示例正文上：新功能（本章关联）第一次载入就能被看见
    chapters: [DEMO_BODY_NAME],
  },
  `六十岁，背有点驼，话少。左手断了两根手指，断面早就圆了，像两枚旧纽扣。

欠账记在脑子里，不记账本。报价只说一次，说完不改。
`,
)

const DEMO_CARD_PLACE = serializeCard(
  {
    name: DEMO_CARD_NAMES[1],
    role: '设定',
    summary: '城南老街二楼的修表铺，柜台玻璃下压着七张没人来取的取件单。',
    status: '常驻',
    chapters: [DEMO_BODY_NAME],
  },
  `楼梯窄，木板被几十年的鞋底磨得发亮，扶手上一层包浆。

门口没有招牌，熟客自己上来。后间堆着没人取的钟，最旧的一台停在 1987 年 4 月 12 日。
`,
)

function demoAssets(): Array<{ path: string; content: string }> {
  return [
    { path: resolve(config.workspaceDir, DEMO_BODY_NAME), content: DEMO_BODY },
    { path: resolve(config.cardsDir, `${DEMO_CARD_NAMES[0]}.md`), content: DEMO_CARD_PERSON },
    { path: resolve(config.cardsDir, `${DEMO_CARD_NAMES[1]}.md`), content: DEMO_CARD_PLACE },
  ]
}

export async function readDemoStatus(): Promise<DemoStatus> {
  let workspaceEmpty = true
  try {
    const entries = await readdir(config.workspaceDir, { withFileTypes: true })
    workspaceEmpty = !entries.some(
      (entry) => entry.isFile() && /\.md$/i.test(entry.name) && !entry.name.startsWith('.'),
    )
  } catch {
    // 目录还没建：等同于空
    workspaceEmpty = true
  }

  const entries = await readManifest()
  return { workspaceEmpty, loaded: entries.some((entry) => existsSync(entry.path)) }
}

export async function loadDemo(): Promise<DemoLoadResult> {
  await mkdir(config.cardsDir, { recursive: true })

  const byPath = new Map((await readManifest()).map((entry) => [entry.path, entry.hash]))
  const created: string[] = []
  const skipped: string[] = []

  for (const asset of demoAssets()) {
    try {
      // wx：存在就报错。示例永远不能覆盖任何人的文件，包括上一次没清干净的示例。
      await writeFile(asset.path, asset.content, { encoding: 'utf8', flag: 'wx' })
      byPath.set(asset.path, sha256(asset.content))
      created.push(basename(asset.path))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        skipped.push(basename(asset.path))
        continue
      }
      throw error
    }
  }

  await writeManifest([...byPath.entries()].map(([path, hash]) => ({ path, hash })))
  return { created, skipped, file: DEMO_BODY_NAME }
}

export async function clearDemo(): Promise<DemoClearResult> {
  const removed: string[] = []
  const kept: string[] = []

  for (const entry of await readManifest()) {
    let content: string
    try {
      content = await readFile(entry.path, 'utf8')
    } catch {
      // 已经不在了，清单里顺手清掉即可
      continue
    }

    if (sha256(content) !== entry.hash) {
      // 改过一个字就是用户的稿子，只报告不删除
      kept.push(basename(entry.path))
      continue
    }

    try {
      await unlink(entry.path)
      removed.push(basename(entry.path))
    } catch {
      kept.push(basename(entry.path))
    }
  }

  await writeManifest([])
  return { removed, kept }
}
