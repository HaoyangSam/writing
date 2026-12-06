import type { Playbook } from './playbooks'
import type { DialogueLine, SessionRecord, SessionState } from './sessions'

/**
 * 主持人不泄底自检。
 *
 * 提示词只能降低泄露概率，不能保证。这里在输出后做一层逐字比对：
 * 拿其他角色的秘密、尚未发现的线索、未触发的结局原文短句，去比对主持人这一轮说的话。
 *
 * 局限要说清楚：它抓不到改写与暗示，只能挡住「把提示词里的秘密整句复述出来」。
 * 但这正是模型最容易犯的错；误报的代价是多重写一次，漏报的代价是整局被剧透。
 */

export interface LeakHit {
  kind: '秘密' | '线索' | '结局'
  label: string
  phrase: string
}

/** 比对前把标点、空白和引号都抹掉，否则「「秘密」」和「秘密」会被当成两句话。 */
export function normalizeForLeak(value: string): string {
  return value.replace(/[\s「」『』“”"'‘’()（）【】\[\]]/g, '')
}

/** 把原文拆成足够长的短句；像「他笑了」这种太短的句子不适合当泄底指纹。 */
function leakPhrases(value: string, min: number): string[] {
  return value
    .split(/[。；;！？!?\n]/)
    .flatMap((part) => part.split(/[，,、：:]/))
    .map((part) => normalizeForLeak(part))
    .filter((part) => part.length >= min)
}

export function detectLeaks(
  playbook: Playbook,
  session: SessionRecord,
  stateAfter: SessionState,
  narration: string,
  dialogue: DialogueLine[],
): LeakHit[] {
  const spoken = normalizeForLeak([narration, ...dialogue.map((line) => line.text)].join('\n'))
  if (!spoken) return []

  const hits: LeakHit[] = []
  const seen = new Set<string>()
  const push = (kind: LeakHit['kind'], label: string, phrase: string, min = 8) => {
    const normalized = normalizeForLeak(phrase)
    if (normalized.length < min || seen.has(normalized)) return
    if (!spoken.includes(normalized)) return
    seen.add(normalized)
    hits.push({ kind, label, phrase })
  }

  // 玩家自己的秘密不算泄露：他本来就知道
  for (const role of playbook.cast) {
    if (role.id === session.player.castId) continue
    for (const phrase of leakPhrases(role.secret, 10)) {
      push('秘密', role.name || role.id, phrase, 10)
    }
  }

  // 本回合刚发现的线索可以正常描述；还没发现的才需要拦
  const known = new Set(stateAfter.knownClues)
  for (const clue of playbook.clues) {
    if (known.has(clue.id)) continue
    for (const phrase of leakPhrases(clue.detail, 12)) {
      push('线索', clue.title || clue.id, phrase, 12)
    }
  }

  // 触发中的结局允许被说出来；其他结局名与结局条件都算剧透
  const achieved = stateAfter.ended ? stateAfter.endingId : ''
  for (const ending of playbook.endings) {
    if (ending.id === achieved) continue
    // 结局名太短时容易撞上日常表达（「真相大白」），只收长标题
    if (ending.title.trim().length >= 8) push('结局', ending.title, ending.title)
    for (const phrase of leakPhrases(ending.summary, 12)) {
      push('结局', ending.title || ending.id, phrase, 12)
    }
  }

  return hits.slice(0, 12)
}
