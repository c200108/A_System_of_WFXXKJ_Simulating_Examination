/**
 * 连续文本流切片器：把整篇练习文章按原文顺序一字不漏地切成首尾相接的小片段（古迹奔跑每段赛道绑一个片段）。
 *
 * 规则：
 * - 片段之间严格连续：上一片的最后一个字的下一个字就是下一片的第一个字，空格、标点、换行都留在原处，不跳、不删；
 * - 先按句读（，。；！？等）切成小句，太短的小句并进后一句；
 * - 每个小句再用动态规划切成长度均匀的片段：英文一片 2~4 个完整单词（只在空格处断开，绝不切断单词），
 *   优先在 and / but / to / of 这类短语边界词前断开，片段超过 26 个字符会尽量少放词；
 *   中文一片 3~5 个字（标点跟着前一个字），尽量不劈开「早上、方便、屏幕」这类常见词，优先在「的了和在把」这类虚词后断开；
 *   短句整句不拆（英文 5 个词、中文 6 个字以内）；中文里夹的英文单词、数字整体算 1 个字，不拆开；
 * - 片尾的空格、标点都归在这一片里（下一片总是从一个「实字」开始），屏幕上看到的就是整句话的自然断句。
 *
 * 返回 [{ i0, i1, n, text, zh }]，i0~i1 是在 Array.from(text) 里的下标（含两端），n = i1 - i0 + 1。
 */

const CJK = /[㐀-鿿豈-﫿぀-ヿ]/
const PUNCT = /[，。、；：！？,.;:!?…—「」『』“”‘’"'()（）《》〈〉【】\-]/
const STRONG = /[，。、；：！？,.;:!?…]/
const SPACE = /\s|　/
const EN_BREAK = new Set(['and', 'but', 'or', 'so', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'that', 'which', 'when', 'while', 'because', 'if', 'then', 'the', 'a', 'an'])
const ZH_BREAK = '的了着过和与及并而在把被向从'
// 常见双字词：强制收片时不从中间劈开（字典很小，只防最常见的情况）
const ZH_WORDS = new Set(
  ('早上 晚上 函数 很多 许多 时候 我们 你们 他们 她们 同学 老师 学校 学习 今天 明天 昨天 现在 因为 所以 但是 如果 可以 没有 什么 这个 那个 一个 ' +
    '自己 已经 还是 就是 不是 喜欢 知道 觉得 时间 地方 东西 朋友 妈妈 爸爸 中国 世界 生活 工作 问题 发展 电脑 打字 练习 文章 键盘 手指 计算 数据 ' +
    '信息 技术 网络 程序 编程 操场 教室 作业 考试 认真 努力 快乐 美丽 漂亮 春天 夏天 秋天 冬天 太阳 月亮 天空 大家 一起 开始 结束 然后 最后 非常 ' +
    '特别 一定 应该 需要 起来 出来 下来 上来 看见 听见 树木 花朵 小鸟 高大 同时 为了 通过 进行 这样 那样 怎么 为什么 可能 能够 必须 还有 只有 ' +
    '虽然 而且 或者 以后 以前 之后 之前 里面 外面 上面 下面 前面 后面 身体 健康 安全 环境 社会 国家 人民 科学 文化 历史 音乐 运动 比赛 成绩 ' +
    '更加 方便 屏幕 眼睛 手指 基准 端正 准确 速度 自然 提高 每天 一点 点点 坐落 美丽 校园 同学 操场 早操 五颜 六色 颜色 花园 小草 树叶 ' +
    '城市 农村 家乡 祖国 春风 秋风 雨水 河流 山川 大海 天气 温暖 寒冷 美好 希望 梦想 未来 成长 进步 坚持 认识 了解 发现 研究 观察 实验 ' +
    '电子 邮件 文件 软件 硬件 鼠标 输入 输出 保存 打开 关闭 复制 粘贴 删除 窗口 网页 浏览 搜索 下载 上传 密码 账号 人工 智能 机器 学会 颜六 的时').split(' ')
)

export const isCJK = ch => CJK.test(ch)

/** 把字符数组分成「单位」：英文单词 / 一个汉字 / 一串数字，后面跟着的标点和空格都归它 */
function units(chars) {
  const out = []
  let i = 0
  const N = chars.length
  while (i < N) {
    const s = i
    const ch = chars[i]
    let kind
    if (CJK.test(ch)) {
      kind = 'zh'
      i++
    } else if (SPACE.test(ch) || PUNCT.test(ch)) {
      // 开头就是空格 / 标点（文章以标点开头，或连续标点）：自成一个单位
      kind = 'p'
      i++
    } else {
      kind = 'en'
      while (i < N && !CJK.test(chars[i]) && !SPACE.test(chars[i]) && !PUNCT.test(chars[i])) i++
      // 单词里的撇号、连字符：it's、well-known 不拆
      while (i < N - 1 && /['’\-]/.test(chars[i]) && /[A-Za-z0-9]/.test(chars[i + 1])) {
        i++
        while (i < N && !CJK.test(chars[i]) && !SPACE.test(chars[i]) && !PUNCT.test(chars[i])) i++
      }
    }
    const core = i
    let strong = false
    while (i < N && (SPACE.test(chars[i]) || PUNCT.test(chars[i]))) {
      if (STRONG.test(chars[i])) strong = true
      i++
    }
    out.push({ s, e: i - 1, kind, strong, word: chars.slice(s, core).join('').toLowerCase() })
  }
  // 开头的孤立标点单位并进下一个
  if (out.length > 1 && out[0].kind === 'p') {
    out[1].s = out[0].s
    out.shift()
  }
  return out
}

export function sliceText(text) {
  const chars = Array.from(text || '')
  const N = chars.length
  if (!N) return []
  const U = units(chars)
  let zhN = 0
  let enN = 0
  for (const u of U) {
    if (u.kind === 'zh') zhN++
    else if (u.kind === 'en') enN++
  }
  const zh = zhN >= enN
  const MIN = zh ? 3 : 2
  const MAX = zh ? 5 : 4
  // 1. 先按句读（，。；！？等）切成小句
  const clauses = []
  let cur = []
  for (const u of U) {
    cur.push(u)
    if (u.strong) {
      clauses.push(cur)
      cur = []
    }
  }
  if (cur.length) clauses.push(cur)
  // 2. 太短的小句（中文不到 3 个字、英文只有 1 个词）并进后一句；最后一句太短就并进前一句
  for (let i = 0; i < clauses.length; i++) {
    if (clauses[i].length >= MIN || clauses.length === 1) continue
    if (i < clauses.length - 1) {
      clauses[i + 1] = clauses[i].concat(clauses[i + 1])
      clauses.splice(i, 1)
      i--
    } else {
      clauses[i - 1] = clauses[i - 1].concat(clauses[i])
      clauses.splice(i, 1)
    }
  }
  // 3. 每个小句用动态规划切成 MIN~MAX 个单位的片段：尽量均匀、不劈开常见词、优先在虚词 / 短语边界断开
  const cutCost = (cl, i) => {
    // 在 cl[i-1] 和 cl[i] 之间断开的代价
    const a = cl[i - 1]
    const b = cl[i]
    if (zh) {
      let c = 0
      if (a.kind === 'zh' && b.kind === 'zh' && ZH_WORDS.has(chars[a.e] + chars[b.s])) c += 6
      if (ZH_BREAK.indexOf(chars[a.s]) >= 0) c -= 0.8
      // 「的了着过地得们」要跟着前面的字，别把它们甩到下一片开头
      if (b.kind === 'zh' && '的了着过地得们'.indexOf(chars[b.s]) >= 0) c += 2.5
      if (a.strong || /[，、,]/.test(chars[a.e])) c -= 1
      return c
    }
    let c = 0
    if (EN_BREAK.has(b.word)) c -= 0.7
    if (a.strong) c -= 1
    return c
  }
  const out = []
  for (const cl of clauses) {
    const n = cl.length
    if (n <= MAX || n < MIN * 2) {
      // 一句就是一片（英文 5 个词以内、中文 6 个字以内的短句不拆）
      if (n <= MAX + 1 || n < MIN * 2) {
        out.push({ s: cl[0].s, e: cl[n - 1].e, cnt: n })
        continue
      }
    }
    const dp = new Array(n + 1).fill(Infinity)
    const from = new Array(n + 1).fill(-1)
    dp[0] = 0
    for (let i = MIN; i <= n; i++)
      for (let sz = MIN; sz <= MAX; sz++) {
        const j = i - sz
        if (j < 0 || dp[j] === Infinity) continue
        const part = cl.slice(j, i)
        const len = part[part.length - 1].e - part[0].s + 1
        let c = dp[j] + Math.pow(sz - (MIN + MAX) / 2, 2) * 0.35 + (j > 0 ? cutCost(cl, j) : 0)
        if (!zh && len > 26) c += 3
        if (c < dp[i]) {
          dp[i] = c
          from[i] = j
        }
      }
    if (dp[n] === Infinity) {
      out.push({ s: cl[0].s, e: cl[n - 1].e, cnt: n })
      continue
    }
    const cuts = []
    for (let i = n; i > 0; i = from[i]) cuts.push([from[i], i])
    cuts.reverse()
    for (const [j, i] of cuts) out.push({ s: cl[j].s, e: cl[i - 1].e, cnt: i - j })
  }
  return out.map(c => ({ i0: c.s, i1: c.e, n: c.e - c.s + 1, words: c.cnt, text: chars.slice(c.s, c.e + 1).join(''), zh }))
}

/** 自检：切片首尾相接、覆盖全文（开发时用） */
export function checkSlices(text, sl) {
  const chars = Array.from(text || '')
  let p = 0
  for (const c of sl) {
    if (c.i0 !== p) return false
    p = c.i1 + 1
  }
  return p === chars.length && sl.map(c => c.text).join('') === chars.join('')
}
