import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { config } from '../config'
import {
  playbookDir,
  renderPlaybookMarkdown,
  sanitizePlaybook,
  validatePlaybook,
  type Playbook,
} from './playbooks'
import { createSession } from './sessions'

/**
 * 基础版的内置故事。
 *
 * 这些不是 AI 现场生成的产物，而是随应用发布的固定剧本：
 * 用户点「开始这一局」之前，磁盘上什么都不会多；点了才把剧本写进
 * `studio/playbooks/` 并开会话——这一步就是人工确认。
 */
export interface BasicDemo {
  id: string
  /** 封面主题：只影响前端配色与纹理，不参与运行时 */
  cover: 'harbor' | 'post'
  /** 卡片上的一句钩子 */
  hook: string
  playbook: Omit<Playbook, 'id' | 'createdAt' | 'updatedAt'>
}

const FOG_HARBOR: BasicDemo = {
  id: 'demo-fog-harbor',
  cover: 'harbor',
  hook: '末班船停航前，灯塔熄了三分钟。',
  playbook: {
    title: '雾港末班船',
    subtitle: '有些潮水，会把名字送回来',
    genre: '悬疑',
    tone: '冷雨、旧港、慢热',
    players: 4,
    durationMinutes: 40,
    logline:
      '末班船停航前，港口灯塔熄灭了三分钟；一个失踪七年的名字，随潮水回到了岸上。',
    world:
      '雾港是一座正在退潮的港口小城。货轮改道后，码头只剩下候船厅、修船棚和一座没人愿意靠近的灯塔。' +
      '七年前的秋夜，"海雀号"载着十一个人出港，只有一只空救生艇漂了回来。官方结论是遭遇风暴，' +
      '但港里的人都知道，那晚灯塔亮着，海面平静得反常。今晚，最后一班客船因雾停航，' +
      '四个被困在候船厅的人，各自带着与那艘船有关的理由。',
    rules: [
      '所有信息只能通过观察、询问与调查获得，不能凭空知道过去。',
      '灯塔、潮汐与船期是硬约束：退潮时才能走上沉船残骸。',
      '角色会隐瞒，但不会无理由说谎；逼问要有筹码。',
      '本故事没有超自然力量，所有"闹鬼"都有现实解释。',
    ],
    openingChoices: [
      '拿起杯底那张湿船票，问老周这是谁的',
      '走到窗边，看看雾里的三号码头',
      '装作随口一问：海雀号今晚还开吗',
    ],
    cast: [
      {
        id: 'c1',
        name: '林晚',
        role: '外地记者',
        public:
          '你为写一篇关于"海雀号"的旧案报道来到雾港。今晚本打算坐末班船离开，' +
          '却在候船厅听见有人叫出了七年前的名字。你的笔记本里，夹着一张没有寄出的船票。',
        secret:
          '七年前那晚，你其实在"海雀号"上。你落水后被渔民救起，醒来后选择把那段记忆封了起来。' +
          '你这次回来，一半是采访，一半是想确认自己到底忘掉了什么。',
        goals: ['查清海雀号那晚真正发生了什么', '在别人认出你之前，决定要不要说出自己也在船上'],
        inventory: ['一本卷边的采访本', '一张日期被雨水晕开的旧船票', '一支快没墨的钢笔'],
      },
      {
        id: 'c2',
        name: '老周',
        role: '船老大',
        public:
          '老周在雾港开了三十年船，如今只跑末班客运。他嗓门大、酒不离手，' +
          '却坚持每晚把候船厅的灯全部打开。有人说他在等一个不会回来的人。',
        secret:
          '七年前，是老周把"海雀号"偷偷放出了港。他收了钱，也知道船上载的不只是乘客。' +
          '他每年都在候船厅留一盏灯，是留给那个替他保守秘密、却再没回来的人。',
        goals: ['阻止任何人重新翻出那晚的出港记录', '确认林晚到底知道多少'],
        inventory: ['一串磨得发亮的钥匙', '半瓶劣质白酒', '出港登记簿的备用钥匙'],
      },
      {
        id: 'c3',
        name: '阿茴',
        role: '灯塔看守人的女儿',
        public:
          '阿茴替病重的父亲看守灯塔。她很少说话，手指上总有煤油味。' +
          '今晚她抱着一盏坏掉的信号灯坐在角落，像在等谁先开口。',
        secret:
          '那三分钟不是故障。阿茴的父亲按了熄灯开关，为的是让一艘不该出港的船"看不见路"。' +
          '阿茴手里有父亲留下的值班记录，但她不确定该不该把它交给一个记者。',
        goals: ['弄清父亲当年为什么熄灯', '保护父亲最后的名声'],
        inventory: ['一盏坏掉的信号灯', '父亲的值班记录本', '一把生锈的灯塔钥匙'],
      },
      {
        id: 'c4',
        name: '程屿',
        role: '港务处职员',
        public:
          '程屿是港务处最年轻的职员，说话客气，衬衫永远扣到最上面一颗。' +
          '他今晚来候船厅，说是例行检查消防设施，却一直没走。',
        secret:
          '七年前，是程屿的父亲签发了"海雀号"的出港许可。父亲去年去世后，' +
          '程屿在遗物里发现了一份被涂改的乘客名单。他今晚来，是想在别人之前把名单毁掉。',
        goals: ['找到并销毁被涂改的乘客名单', '不要让父亲的旧事牵连到自己'],
        inventory: ['一枚港务处徽章', '一份折成四折的乘客名单复印件', '打火机'],
      },
    ],
    scenes: [
      {
        id: 's1',
        title: '候船厅',
        location: '雾港客运码头',
        summary:
          '停航广播刚刚响过。候船厅里只剩四个人，墙上的挂钟停在十一点四十。' +
          '老周在擦吧台，阿茴抱着信号灯，程屿在检查灭火器，林晚的船票被雨水打湿。',
        readAloud:
          '雾从海面爬上来，把候船厅的玻璃糊成一层毛玻璃。广播里，女声第三次重复：' +
          '"因海雾，末班船停航，请旅客在候船厅等候。"挂钟停在十一点四十，' +
          '可你记得自己进门时，它也是十一点四十。老周把一只杯子推到你面前，' +
          '杯底压着一张被水泡过的旧船票。',
        leadsTo: ['s2'],
      },
      {
        id: 's2',
        title: '三号码头',
        location: '雾港三号泊位',
        summary:
          '码头尽头系着一只空救生艇，船身刷着"海雀号"三个字。退潮后，' +
          '通往沉船残骸的滩涂露了出来。老周把钥匙攥得很紧。',
        readAloud:
          '你推开候船厅的门，雨声一下子灌满耳朵。三号码头空着，只有一只救生艇在浪里轻轻撞岸。' +
          '船身侧面的漆已经剥落，但"海雀号"三个字还认得出来。' +
          '再往前，退潮露出的滩涂上，一段黑色的船骸像脊椎一样埋在泥里。',
        leadsTo: ['s3'],
      },
      {
        id: 's3',
        title: '灯塔',
        location: '雾港旧灯塔',
        summary:
          '灯塔的门锁着，但锁孔里有新鲜的划痕。顶层值班室留着七年前的值班记录，' +
          '最后一页被人撕掉。阿茴站在楼梯口，没有阻拦。',
        readAloud:
          '灯塔比你想的要冷。铁梯每一级都在响，海风从窗缝里挤进来，带着煤油和铁锈的味道。' +
          '顶层值班室桌上摊着一本值班记录，最后一页被整齐地撕走，' +
          '只剩下边缘一小截纸毛。阿茴站在楼梯口，手里的信号灯忽然亮了一下。',
        leadsTo: ['s4'],
      },
      {
        id: 's4',
        title: '沉船残骸',
        location: '退潮后的滩涂',
        summary:
          '潮水退到最低，可以走上"海雀号"的残骸。船舱里有一只上锁的铁箱，' +
          '箱盖上刻着十一个名字，其中第七个被人用刀刮花了。',
        readAloud:
          '滩涂在脚下发出吮吸般的声音。你踩着船骨走进残骸，海水从破洞里滴下来。' +
          '驾驶舱后面的小隔间里，有一只上锁的铁箱。箱盖内侧刻着十一个名字，' +
          '第七个名字被人用刀反复刮过，只剩一个"晚"字还看得清。',
        leadsTo: [],
      },
    ],
    clues: [
      {
        id: 'k1',
        title: '停摆的挂钟',
        detail: '候船厅的挂钟停在十一点四十，背面有被人用手拨动过的痕迹。',
        sceneId: 's1',
      },
      {
        id: 'k2',
        title: '湿透的旧船票',
        detail: '船票日期是七年前"海雀号"出港那晚，座位号 7，乘客姓名被水晕开，只余一个"晚"字。',
        sceneId: 's1',
      },
      {
        id: 'k3',
        title: '出港登记簿',
        detail: '七年前"海雀号"的出港时间被人从 23:40 改成了 23:55，改动处盖着老周的私章。',
        sceneId: 's1',
      },
      {
        id: 'k4',
        title: '空救生艇',
        detail: '救生艇内壁有指甲抓出的划痕，艇底却整齐地叠着一件叠好的救生衣——有人平静地离开过。',
        sceneId: 's2',
      },
      {
        id: 'k5',
        title: '滩涂上的拖痕',
        detail: '退潮后，一串拖痕从救生艇位置延伸到沉船，拖的是一只有棱角的箱子。',
        sceneId: 's2',
      },
      {
        id: 'k6',
        title: '值班记录残页',
        detail: '灯塔值班记录显示，七年前那晚 23:37–23:40 被人为熄灯三分钟；值班人签名是阿茴的父亲。',
        sceneId: 's3',
      },
      {
        id: 'k7',
        title: '被涂改的乘客名单',
        detail: '程屿手里的复印件上，第七名乘客的名字被涂黑，旁边留有港务处签发人的指纹。',
        sceneId: 's3',
      },
      {
        id: 'k8',
        title: '刻名的铁箱',
        detail: '铁箱盖上刻着十一个名字，第七个是"林晚"；箱内是十一件叠好的救生衣，只有一件是湿的。',
        sceneId: 's4',
      },
    ],
    endings: [
      {
        id: 'e1',
        title: '真相靠岸',
        summary:
          '玩家把值班记录、涂改名单与铁箱刻名串成完整证据，并在老周或程屿当众承认后选择公开。' +
          '海雀号不是遇难，而是一次被安排好的偷渡；十一个人里，只有林晚选择留下作证。雾港的灯重新亮起。',
      },
      {
        id: 'e2',
        title: '雾中离港',
        summary:
          '玩家拿到证据却选择沉默，在天亮前搭上老周私下准备的船离开。真相被留在雾里，' +
          '但每个人都知道，下一次潮水还会把它送回来。',
      },
      {
        id: 'e3',
        title: '第七个名字',
        summary:
          '玩家承认自己就是名单上的第七个人，并说出被封锁的记忆。故事以林晚的报道收尾：' +
          '她没有写凶手，而是写下了十一个曾经被抹掉的名字。',
      },
    ],
    director:
      '这是一局慢热悬疑，节奏靠"发现"推动，不靠惊吓。' +
      '前两回合把候船厅的异常铺足：停摆的钟、湿船票、老周的钥匙、阿茴的信号灯。' +
      '玩家调查时先给可观察的细节，再给线索；不要一次把线索全倒出来。' +
      '老周会用酒和嗓门遮掩，被问到出港记录时先否认，除非玩家拿出登记簿或船票。' +
      '阿茴沉默但不撒谎，被温和对待时愿意交出值班记录。' +
      '程屿礼貌而紧绷，只在玩家点破名单时失态。' +
      '场景推进：候船厅 → 三号码头 → 灯塔 → 沉船残骸，每次推进都要给玩家一个明确的理由。' +
      '结局判定：集齐 k3/k6/k7 并公开＝真相靠岸；拿齐证据却选择离开＝雾中离港；' +
      '玩家主动承认自己是第七人并说出记忆＝第七个名字。' +
      '绝不主动说出任何角色的 secret，也不提前说出"海雀号是被放走的"。',
  },
}

const MOUNTAIN_POST: BasicDemo = {
  id: 'demo-mountain-post',
  cover: 'post',
  hook: '这间邮局，只投递写给已故之人的信。',
  playbook: {
    title: '山海邮局',
    subtitle: '今晚有一封信，收件人是你',
    genre: '奇幻',
    tone: '山雾、微光、温柔',
    players: 3,
    durationMinutes: 30,
    logline:
      '山海交界有一间邮局，只投递写给已故之人的信。今晚，一封没有署名的信指向了你。',
    world:
      '在山与海之间，有一条地图上不存在的邮路。邮局只在起雾的夜里开门，' +
      '替活人把信送到"那边"。规矩有三条：信必须手写；收件人必须已经离开；' +
      '送信的人不能拆信。你是今晚临时顶班的邮差，而桌上多了一封没有署名的信，' +
      '信封上写着你的名字。',
    rules: [
      '邮局的三条规矩必须遵守，违反会付出代价。',
      '已故之人只能通过信、物件与回声出现，不能直接复活。',
      '每封信都要有人真正读过，才会被"送到"。',
      '山雾会抹去来路，天亮前必须决定留下还是回去。',
    ],
    openingChoices: [
      '拆开那封写着自己名字的信',
      '问柜台后的阿婆：今晚还有谁的信没送',
      '提灯走到门口，看看雾里的白鹿',
    ],
    cast: [
      {
        id: 'c1',
        name: '你',
        role: '代班邮差',
        public:
          '你替生病的阿婆看一夜邮局。你不记得自己是怎么走进山雾的，' +
          '只记得桌上有一盏灯、一摞信，和一封写着你名字的信。',
        secret:
          '你其实在三天前的一场山难里失去了意识。今晚的邮局，是你自己写给自己的最后一封信。' +
          '如果你读完它并选择留下，你会成为下一任邮差；如果选择回去，你会忘记这一切。',
        goals: ['弄清那封没有署名的信是谁写的', '在天亮前决定留下还是回去'],
        inventory: ['一盏旧马灯', '一枚铜质邮戳', '一张没有寄出的明信片'],
      },
      {
        id: 'c2',
        name: '阿婆',
        role: '老邮差',
        public:
          '阿婆在邮局守了四十年。她眼睛不好，却能凭信封的厚度说出收件人是谁。' +
          '今晚她本该休息，却一直坐在柜台后面，像在等一个迟到的包裹。',
        secret:
          '阿婆知道你是今晚"该被投递"的人。她年轻时也收到过写着自己名字的信，' +
          '选择留下做了邮差。她不会劝你，只会在天亮前把最后一道门打开。',
        goals: ['让你自己做出选择', '把邮戳交到下一任手上'],
        inventory: ['一副断了一条腿的眼镜', '一本记满名字的投递簿', '一把黄铜钥匙'],
      },
      {
        id: 'c3',
        name: '白鹿',
        role: '山神信使',
        public:
          '白鹿总在雾最浓的时候出现。他替山神收取"送不到的信"，说话客气，' +
          '从不踏进邮局的门槛。今晚他站在门外，手里拿着一只空信封。',
        secret:
          '白鹿其实是被邮局退回过七次的人。他留在山里，是为了等一封永远不会再来的回信。' +
          '他知道你的信里写了什么，但他不能替你拆开。',
        goals: ['取走今晚所有送不到的信', '确认你是否愿意成为下一任邮差'],
        inventory: ['一只空信封', '一枚山雾凝成的铃铛'],
      },
    ],
    scenes: [
      {
        id: 's1',
        title: '邮局',
        location: '山海交界·雾中邮局',
        summary:
          '邮局只有一间屋：柜台、灯、一摞信。窗外是山雾，门楣上挂着"只寄往那边"的木牌。' +
          '桌上有一封没有署名的信，收件人写着你的名字。',
        readAloud:
          '你睁开眼时，马灯正亮着。窗外没有路，只有一层一层涌过来的山雾。' +
          '柜台上的投递簿摊开着，最后一页写着今晚的日期。' +
          '最上面压着一封信，没有署名，收件人一栏却是你的名字，墨迹还是湿的。' +
          '门外的雾里，站着一头白色的鹿。',
        leadsTo: ['s2'],
      },
      {
        id: 's2',
        title: '山道',
        location: '雾中山道',
        summary:
          '山道两侧挂着旧邮袋，每个袋子里是一封没能送到的信。白鹿走在前面，' +
          '马蹄声很轻。路的尽头有一盏不该存在的路灯。',
        readAloud:
          '你提着马灯走出邮局，山道比想象中要长。两旁的树枝上挂着旧邮袋，' +
          '被雨泡得发白。白鹿走在你前面，蹄声轻得像有人在很远的地方敲碗。' +
          '路的尽头亮着一盏路灯——可这条山道上，本来不该有路灯。',
        leadsTo: ['s3'],
      },
      {
        id: 's3',
        title: '忘川渡口',
        location: '山与海的交界',
        summary:
          '山道的尽头是一片没有浪的海。渡口立着一块无字碑，碑下堆着还没来得及投递的信。' +
          '白鹿说，天亮前，所有送不到的信都会沉进水里。',
        readAloud:
          '山道尽头没有海，只有一层安静的水。渡口立着一块无字碑，碑下压着厚厚一叠信，' +
          '被水汽浸得发软。白鹿把那只空信封放在碑前，说："天亮之前，送不到的信都会沉下去。"' +
          '他回头看你，像在等你问出那个问题。',
        leadsTo: [],
      },
    ],
    clues: [
      {
        id: 'k1',
        title: '无署名的信',
        detail: '信封上没有寄件人，收件人是你的名字；信封的纸和你的明信片是同一种。',
        sceneId: 's1',
      },
      {
        id: 'k2',
        title: '投递簿最后一页',
        detail: '最后一页写着今晚日期，收件人一栏是你的名字，备注只有两个字："回家"。',
        sceneId: 's1',
      },
      {
        id: 'k3',
        title: '门槛上的白鹿',
        detail: '白鹿从不跨过门槛；门框内侧刻着七道旧划痕，像是有人数着被退回的次数。',
        sceneId: 's1',
      },
      {
        id: 'k4',
        title: '树枝上的旧邮袋',
        detail: '每个邮袋里都有一封写给已故之人的信，落款全是同一个笔迹——阿婆年轻时的字。',
        sceneId: 's2',
      },
      {
        id: 'k5',
        title: '不该存在的路灯',
        detail: '路灯下埋着一只旧邮包，包里有一张你和阿婆的合影，背面写着"下次换你守灯"。',
        sceneId: 's2',
      },
      {
        id: 'k6',
        title: '无字碑下的信',
        detail: '碑下的信全部没有收件人；只有最上面那封写着"给三天前的我"，落款是你的名字。',
        sceneId: 's3',
      },
    ],
    endings: [
      {
        id: 'e1',
        title: '留下来守灯',
        summary:
          '玩家读完写给自己的信，选择接过邮戳，成为下一任邮差。阿婆在天亮前离开，' +
          '白鹿第一次跨过门槛。邮局重新亮起灯，山雾里又多了一条可以走的邮路。',
      },
      {
        id: 'e2',
        title: '回家',
        summary:
          '玩家把信投进渡口的水里，选择回到原来的世界。醒来时你躺在山道旁，' +
          '手里攥着一张没有寄出的明信片。你记不清邮局，却从此不再害怕写信。',
      },
      {
        id: 'e3',
        title: '第八封退信',
        summary:
          '玩家拒绝读信，也拒绝离开，把信交给白鹿。白鹿成了第八次被退回的人，' +
          '而你留在雾里，开始替别人写下他们不敢寄出的名字。',
      },
    ],
    director:
      '这是一局温柔向的奇幻故事，重点在"选择"而不是解谜。' +
      '前两回合慢慢给出邮局的规矩、阿婆的沉默与白鹿的礼貌，让玩家自己察觉异样。' +
      '阿婆不直接回答"我是不是死了"，只会说"信要有人读，才算送到"。' +
      '白鹿永远站在门外，被邀请才进来；被问到退信时，他会数门框上的划痕。' +
      '玩家读信时，用信里的句子回应他的行动，而不是解释设定。' +
      '场景推进：邮局 → 山道 → 忘川渡口；每次推进都以一盏灯或一封信为理由。' +
      '结局判定：读完写给自己那封信并接过邮戳＝留下来守灯；把信投入水中并往回走＝回家；' +
      '拒绝读信并把信交给白鹿＝第八封退信。' +
      '不要主动说出"你其实已经死了"，也不要替玩家决定去留。',
  },
}

export const BASIC_DEMOS: BasicDemo[] = [FOG_HARBOR, MOUNTAIN_POST]

function demoMeta(demo: BasicDemo): Playbook {
  return sanitizePlaybook(demo.playbook, {
    id: demo.id,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
}

async function writeAtomic(target: string, content: string): Promise<void> {
  const tmp = `${target}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, target)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw error
  }
}

/** 只有用户点「开始这一局」时才把内置剧本落到磁盘；已存在就复用。 */
async function ensureDemoPlaybook(demo: BasicDemo): Promise<Playbook> {
  const dir = playbookDir(demo.id)
  const file = resolve(dir, 'playbook.json')
  if (existsSync(file)) {
    return demoMeta(demo)
  }

  const playbook = demoMeta(demo)
  const problems = validatePlaybook(playbook)
  if (problems.length > 0) {
    throw new Error(`内置剧本不完整：${problems.join('、')}`)
  }

  await mkdir(dir, { recursive: true })
  await writeAtomic(file, `${JSON.stringify(playbook, null, 2)}\n`)
  await writeAtomic(resolve(dir, 'playbook.md'), renderPlaybookMarkdown(playbook))
  return playbook
}

/** 基础版首页用：只暴露玩家可见的封面信息，秘密不出现在响应里。 */
export function listBasicDemos() {
  return BASIC_DEMOS.map((demo) => {
    const playbook = demoMeta(demo)
    return {
      id: demo.id,
      cover: demo.cover,
      hook: demo.hook,
      title: playbook.title,
      subtitle: playbook.subtitle,
      genre: playbook.genre,
      tone: playbook.tone,
      durationMinutes: playbook.durationMinutes,
      players: playbook.players,
      logline: playbook.logline,
      cast: playbook.cast.map((role) => ({
        id: role.id,
        name: role.name,
        role: role.role,
        public: role.public,
      })),
    }
  })
}

export async function startBasicDemo(
  demoId: string,
  castId?: string,
  playerName?: string,
): Promise<Awaited<ReturnType<typeof createSession>>> {
  const demo = BASIC_DEMOS.find((item) => item.id === demoId)
  if (!demo) {
    throw new Error('这个内置故事不存在')
  }
  const playbook = await ensureDemoPlaybook(demo)
  return createSession(playbook.id, castId, playerName)
}

export const BASIC_DEMO_IDS = new Set(BASIC_DEMOS.map((demo) => demo.id))

// 保证内置剧本在模块加载时就是合法的：内容写坏了要在启动时立刻暴露，而不是等用户点开始。
for (const demo of BASIC_DEMOS) {
  const problems = validatePlaybook(demoMeta(demo))
  if (problems.length > 0) {
    throw new Error(`内置剧本「${demo.playbook.title}」不完整：${problems.join('、')}`)
  }
}
