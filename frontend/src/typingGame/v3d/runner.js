/**
 * 古迹奔跑（第 5 版：完整文本无缝分片 + 打字驱动启停；模板 id 仍是 climb，后台配置不用改）
 *
 * 玩法核心：
 *   1. 文本切片：textFlow.sliceText 把整篇文章按原文顺序一字不漏地切成首尾相接的小片段
 *      （英文 2~4 个整词、中文 3~5 个字，在空格 / 标点 / 短语边界断开），每个片段绑定一段赛道；
 *   2. 赛道按片段生成：片段类型 = 直跑 / 跳跃（断崖缺口或跨栏）/ 滑铲（低矮石门）/ 90° 左右转角平台，
 *      片段长度按字数算（英文每字 0.62 米、中文每字 1.75 米，限制在 5.5~14 米），
 *      每敲对一个字前进一步（片段长 ÷ 字数），敲完最后一个字正好到触发点，完美起跳 / 滑铲 / 甩尾转弯，
 *      落地就是下一个片段的起点（无缝衔接）；最后一个片段跑完登上黄金祭坛；
 *   3. 打字驱动启停：只有「正确前缀」变长才会往前跑，0.35 秒没有新的正确输入就平滑停下、进入戒备呼吸，
 *      场景跟着静止；绝不会自己往前挪、更不会自己撞上障碍；
 *   4. 敲错：原地踉跄、屏幕边缘红闪、指令条提示「需退格改对」，改对前一步都不走；身后的守护兽逼近咆哮，但练习不会被结束；
 *   5. 每 10 连击进入冲刺：步幅变大、视野变宽、速度线、金色风场光环、脚底火花、金币磁吸，顶部徽章「10 连击加速」；
 *      敲错一次连击清零，回到普通跑。
 *
 * 渲染（Win7 + Chrome 109 + WebGL 1 优先）：
 *   全场 MeshMatcapMaterial（kit3d 的 5 张代码画 MatCap），主角和守护兽合批后带同次绘制的描边壳；
 *   石板、路肩、桥墩、树、图腾、火盆、石柱、雕像、拱门、崖壁、金币、速度线全部 InstancedMesh（不支持实例化时自动退回普通网格）；
 *   不开阴影贴图，脚底圆片影子；目标每帧 ≤80 次绘制、≤1.5 万个三角形。
 *
 * runnerModel 只管状态（2D 兜底 runner2d.js 也读它），runnerView 只管 3D 画面。
 */
import { clamp, rnd, approach, spring, TAU } from './util'
import { baseScene, applyAtmos, paletteAt, toScreen, setSkyPano } from './common3d'
import { assetTexture } from './assets'
import { makeAvatar } from './avatar3d'
import { blobShadow } from './stage'
import { lathe, extrude, tube, displace, bakeAO, createKit, rng } from './sculpt'
import { createKit3d, roundedBox, dropBottom } from './kit3d'
import { sliceText } from './textFlow'

export const LANE = 1.15
export const RND = 1.4
export const STAGE_NAME = ['丛林古道', '断桥深渊', '烈焰神殿', '黄金祭坛']
const DEMO = 'The quick brown fox jumps over the lazy dog, while we practice typing every day and keep going to the golden temple at the end of the road.'

/* ======================= 赛道：按片段生成 ======================= */
/**
 * 由文章生成整条赛道：
 *   chunks[k] = { i0, i1, n, text, kind, v, st, s, e, step, ob, next, dir }
 *     s~e 是这个片段的跑道（每敲对一个字前进 step 米），e 是触发点；
 *     ob 是障碍中心（跳 / 滑）或转角中心（转弯），next 是下一个片段的起点（落地点）
 *   legs：直路段（转弯处断开，左右交替 90°，走成阶梯形不会绕回来）
 *   corners：转角平台（含终点黄金祭坛）；gaps：断崖缺口；tiles：桥面石板；coinList：金币
 */
export function buildTrack(text) {
  let src = text || DEMO
  let sl = sliceText(src)
  if (!sl.length) {
    src = DEMO
    sl = sliceText(DEMO)
  }
  const N = Array.from(src).length
  const zh = sl[0].zh
  const kc = zh ? 1.75 : 0.62
  const r = rng(N * 131 + 7)
  // 一轮 6 片：跳、直跑、滑、跳、滑、转弯；开头两片热身直跑；最后两片不转弯，最后一片直跑上祭坛
  const CYCLE = ['jump', 'run', 'slide', 'turn', 'jump', 'slide', 'run', 'turn']
  const JUMPV = [['roots', 'gap'], ['gap', 'roots'], ['firewall', 'gap'], ['gap', 'firewall']]
  const chunks = []
  let s = 0
  let nTurn = 0
  const nJ = [0, 0, 0, 0]
  sl.forEach((c, k) => {
    const st = clamp(Math.floor((c.i0 / N) * 4), 0, 3)
    let kind = k < 2 ? 'run' : CYCLE[(k - 2) % CYCLE.length]
    if (k >= sl.length - 2 && kind === 'turn') kind = 'run'
    if (k === sl.length - 1) kind = 'run'
    const L = clamp(c.n * kc, 5.5, 14)
    const ch = { k, i0: c.i0, i1: c.i1, n: c.n, text: c.text, kind, st, s, e: s + L, step: L / c.n, v: '', dir: 0, ob: 0, next: 0, done: false }
    if (kind === 'jump') {
      ch.v = JUMPV[st][nJ[st]++ % 2]
      ch.ob = ch.e + 1.4
      s = ch.e + 2.8
    } else if (kind === 'slide') {
      ch.v = 'gate'
      ch.ob = ch.e + 1.15
      s = ch.e + 2.4
    } else if (kind === 'turn') {
      ch.dir = nTurn++ % 2 ? -1 : 1
      ch.ob = ch.e + 1.8
      s = ch.e + 3.6
    } else {
      ch.ob = ch.e
      s = ch.e
    }
    ch.next = s
    chunks.push(ch)
  })
  const last = chunks[chunks.length - 1]
  const F = last.e + 1.2
  // 直路段
  const legs = [{ d0: 0, x: 0, z: 0, th: 0, turn: 0, len: 1e9 }]
  for (const ch of chunks) {
    if (ch.kind !== 'turn') continue
    const L = legs[legs.length - 1]
    L.turn = ch.dir
    const a = ch.ob - L.d0
    L.len = a
    legs.push({ d0: ch.ob, x: L.x + Math.sin(L.th) * a, z: L.z + Math.cos(L.th) * a, th: L.th + (ch.dir * Math.PI) / 2, turn: 0, len: 1e9 })
  }
  const tp = {}
  const corners = []
  let li = 1
  for (const ch of chunks) {
    if (ch.kind !== 'turn') continue
    const A = legs[li - 1]
    const B = legs[li]
    corners.push({ d: ch.ob, x: B.x, z: B.z, th: A.th, dir: ch.dir, node: false, final: false, st: ch.st, chunk: ch })
    li++
  }
  pathAt(legs, F + 2.6, tp)
  corners.push({ d: F + 2.6, x: tp.x, z: tp.z, th: tp.th, dir: 0, node: true, final: true, st: 3, chunk: null })
  const gaps = chunks.filter(c => c.v === 'gap').map(c => c.ob)
  // 桥面：连续段（被缺口、转角平台、终点祭坛打断），每段平均铺约 2.2 米一块的石板
  const cuts = []
  for (const g of gaps) cuts.push([g - 1.25, g + 1.25])
  for (const c of corners) cuts.push(c.final ? [F + 0.2, 1e9] : [c.d - 2.3, c.d + 2.3])
  cuts.sort((a, b) => a[0] - b[0])
  const spans = []
  let a0 = -10
  for (const [c0, c1] of cuts) {
    if (c0 > a0 + 0.3) spans.push([a0, c0])
    a0 = Math.max(a0, c1)
  }
  const stageOf = d => {
    for (let i = chunks.length - 1; i >= 0; i--) if (d >= chunks[i].s - 0.5) return chunks[i].st
    return 0
  }
  const tiles = []
  for (const [b0, b1] of spans) {
    const n = Math.max(1, Math.round((b1 - b0) / 2.2))
    const len = (b1 - b0) / n
    for (let i = 0; i < n; i++) {
      const d = b0 + len * (i + 0.5)
      pathAt(legs, d, tp)
      tiles.push({ d, len, x: tp.x, z: tp.z, th: tp.th, st: stageOf(d), k: 0.86 + r() * 0.2, y: (r() - 0.5) * 0.04, rz: (r() - 0.5) * 0.03, curb: true })
    }
  }
  // 金币：直跑片段沿中线一串；跳跃片段在缺口 / 跨栏上方排成弧线；滑铲片段压低从石门下穿过；
  // 偶尔一侧再挂一串（只有冲刺磁吸才吸得到）
  const coins = []
  for (const c of chunks) {
    if (c.kind === 'run' || c.kind === 'turn') {
      for (let d = c.s + 1; d < c.e - 0.5; d += 1.3) coins.push({ d, x: 0, h: 0.6, side: false })
    } else if (c.kind === 'jump') {
      for (let j = 0; j <= 4; j++) coins.push({ d: c.e - 0.2 + j * 0.8, x: 0, h: 0.62 + Math.sin((j / 4) * Math.PI) * 1.25, side: false })
    } else if (c.kind === 'slide') {
      for (let j = -1; j <= 1; j++) coins.push({ d: c.ob + j * 0.6, x: 0, h: 0.32, side: false })
    }
    if (c.kind !== 'turn' && r() < 0.45) {
      const sx = r() < 0.5 ? -1.25 : 1.25
      for (let j = 0; j < 3; j++) coins.push({ d: c.s + 1.4 + j * 1.1, x: sx, h: 0.6, side: true })
    }
  }
  coins.sort((a, b) => a.d - b.d)
  for (const c of coins) {
    c.taken = false
    c.gone = false
  }
  const obs = chunks.filter(c => c.kind === 'jump' || c.kind === 'slide').map(c => ({ d: c.ob, kind: c.kind, v: c.v, st: c.st, chunk: c }))
  return { chunks, legs, corners, gaps, tiles, coinList: coins, obs, F, zh, N, text: src }
}

/** 直路段二分查找 */
function legIndex(legs, d) {
  let lo = 0
  let hi = legs.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (legs[mid].d0 <= d) lo = mid
    else hi = mid - 1
  }
  return lo
}
/** 距离 d 处的位置和朝向；拐角处用二次贝塞尔圆过去 */
export function pathAt(legs, d, out) {
  const o = out || {}
  const i = legIndex(legs, d)
  const L = legs[i]
  const a = d - L.d0
  o.x = L.x + Math.sin(L.th) * a
  o.z = L.z + Math.cos(L.th) * a
  o.th = L.th
  o.leg = i
  let c = -1
  if (i < legs.length - 1 && a > L.len - RND) c = i
  else if (i > 0 && a < RND) c = i - 1
  if (c >= 0) {
    const A = legs[c]
    const B = legs[c + 1]
    const Cx = B.x
    const Cz = B.z
    const P0x = Cx - Math.sin(A.th) * RND
    const P0z = Cz - Math.cos(A.th) * RND
    const P2x = Cx + Math.sin(B.th) * RND
    const P2z = Cz + Math.cos(B.th) * RND
    const t = clamp((d - (B.d0 - RND)) / (2 * RND), 0, 1)
    const u = 1 - t
    o.x = u * u * P0x + 2 * u * t * Cx + t * t * P2x
    o.z = u * u * P0z + 2 * u * t * Cz + t * t * P2z
    const tx = 2 * u * (Cx - P0x) + 2 * t * (P2x - Cx)
    const tz = 2 * u * (Cz - P0z) + 2 * t * (P2z - Cz)
    o.th = Math.atan2(tx, tz)
  }
  return o
}

/* ======================= 状态模型 ======================= */
// 停手多久算「停下」（秒）
export const STOP_AFTER = 0.35

export function runnerModel(ctx) {
  const m = {
    winTitle: '抵达黄金祭坛！',
    reset() {
      const text = (ctx.S && ctx.S.target) || DEMO
      Object.assign(m, buildTrack(text), {
        t: 0, D: 0, vel: 0, speedK: 0, hitsAt: [], phase: 0, walk: 0, fast: 0, lean: 0, laneX: 0, side: 0,
        jump: 0, slide: 0, slip: 0, stagger: 0, cheer: 0, win: false, tier: 0, gap: 0.5, roar: 0, coins: 0,
        land: { x: 0, v: 0 }, ev: [], sinceOk: 9, guard: 1, drift: 0, driftDir: 0, sprint: 0,
        doneK: 0, actK: 0, p: 0, bad: false, K: 0, _pty: null, _ty: null, _tg: null
      })
    },
    typedArr() {
      const ty = (ctx.S && ctx.S.typed) || ''
      if (ty !== m._ty) {
        m._ty = ty
        m._ta = Array.from(ty)
      }
      return m._ta
    },
    targetArr() {
      const tg = (ctx.S && ctx.S.target) || ''
      if (tg !== m._tg) {
        m._tg = tg
        m._ga = Array.from(tg)
      }
      return m._ga
    },
    /** 正确前缀长度 p、后面有没有错字、p 落在第几个片段 */
    progress() {
      const ty = m.typedArr()
      if (ty === m._pty) return
      m._pty = ty
      const tg = m.targetArr()
      const n = Math.min(ty.length, tg.length)
      let p = 0
      while (p < n && ty[p] === tg[p]) p++
      m.p = p
      m.bad = ty.length > p
      m.K = m.chunkAt(p)
    },
    chunkAt(p) {
      const cs = m.chunks
      if (p >= m.N) return cs.length
      let lo = 0
      let hi = cs.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (cs[mid].i0 <= p) lo = mid
        else hi = mid - 1
      }
      return lo
    },
    /** 当前片段（显示用：敲完全文时停在最后一片） */
    cur() {
      return m.chunks[Math.min(m.K, m.chunks.length - 1)]
    },
    nearCorner(d, w) {
      for (const c of m.corners) if (Math.abs(c.d - d) < w) return true
      return false
    },
    stageAt(d) {
      for (let i = m.chunks.length - 1; i >= 0; i--) if (d >= m.chunks[i].s - 0.5) return m.chunks[i].st
      return 0
    },
    // 跑到触发点：完美执行这个片段的动作
    perform(c) {
      let bonus = 0
      if (c.kind === 'jump') m.jump = 0.001
      else if (c.kind === 'slide') m.slide = 0.001
      else if (c.kind === 'turn') {
        m.drift = 1
        m.driftDir = c.dir
        bonus = 5
        m.coins += 5
      }
      m.ev.push({ k: c.kind, c, dir: c.dir, bonus, v: c.v })
    },
    update(dt, s) {
      m.t += dt
      while (m.hitsAt.length && m.t - m.hitsAt[0] > 3) m.hitsAt.shift()
      const win3 = Math.min(3, Math.max(1, s.elapsed || 0))
      const inst = s.running ? (m.hitsAt.length / win3) * 60 : 0
      m.speedK = approach(m.speedK, s.running ? clamp(s.target ? inst / s.target : 0, 0, 2.2) : m.win ? 0.7 : 0, 2.5, dt)
      const p0 = m.p
      m.progress()
      if (m.p > p0) m.sinceOk = 0
      else m.sinceOk += dt
      const cs = m.chunks
      const K = m.K
      while (m.doneK < Math.min(K, cs.length)) cs[m.doneK++].done = true
      // 冲刺：每 10 连击升一级，敲错连击清零回到普通跑
      const lv = s.running ? Math.floor((s.combo || 0) / 10) : 0
      if (lv > m.sprint) m.ev.push({ k: 'sprint', lv })
      else if (lv === 0 && m.sprint > 0 && s.running) m.ev.push({ k: 'sprintEnd' })
      m.sprint = lv
      // 目标位置：当前片段起点 + 已敲对的字数 × 每步长度；敲完全文就停在最后一片的终点
      let tgt
      if (m.win) tgt = m.F + 2.4
      else if (K >= cs.length) tgt = cs[cs.length - 1].e
      else {
        const c = cs[K]
        tgt = c.s + (m.p - c.i0) * c.step
      }
      if (!s.running && !m.win && !s.ended) tgt = m.D
      // 跑到已敲完片段的触发点：起跳 / 滑铲 / 甩尾
      while (m.actK < m.doneK) {
        const c = cs[m.actK]
        if (m.D < c.e - 0.25) break
        m.actK++
        m.perform(c)
      }
      // 只往前、不超过目标：没有新的正确输入就不会动，更不会自己撞上障碍
      const prev = m.D
      const inAct = m.jump > 0 || m.slide > 0 || m.drift > 0.4
      const vmax = (6.5 + m.speedK * 3.5) * (lv ? 1.3 + Math.min(lv, 3) * 0.08 : 1) * (m.stagger > 0.2 ? 0.3 : 1)
      const need = tgt - m.D
      if (need > 0.0005) {
        let v = Math.max(need * 8, 1.5)
        if (inAct) v = Math.max(v, 4.6)
        v = Math.min(v, Math.max(vmax, inAct ? 5 : 0))
        m.D = Math.min(tgt, m.D + v * dt)
      }
      m.vel = (m.D - prev) / Math.max(dt, 1e-3)
      // 每敲对一个字迈一步：相位按「走过的距离 ÷ 步长」推进，停下就停在原地
      const stepLen = K < cs.length ? cs[K].step : 1
      m.phase += Math.min(dt * 22, ((m.D - prev) / Math.max(0.45, stepLen)) * Math.PI)
      const moving = m.vel > 0.25
      m.walk = approach(m.walk, moving ? 1 : 0, moving ? 10 : 5, dt)
      m.guard = approach(m.guard, !m.win && !moving && m.sinceOk > STOP_AFTER ? 1 : 0, 5, dt)
      m.fast = lv ? clamp(0.55 + lv * 0.15, 0, 1) : clamp((m.speedK - 0.9) * 1.2, 0, 0.5)
      m.lean = approach(m.lean, moving ? 0.06 + m.speedK * 0.07 + (lv ? 0.08 : 0) : 0.02, 4, dt)
      if (m.jump > 0) {
        m.jump += dt / 0.6
        if (m.jump >= 1) {
          m.jump = 0
          m.land.v += 2.4
          m.ev.push({ k: 'land' })
        }
      }
      if (m.slide > 0) {
        m.slide += dt / 0.7
        if (m.slide >= 1) m.slide = 0
      }
      m.drift = Math.max(0, m.drift - dt * 1.6)
      m.stagger = Math.max(0, m.stagger - dt * 1.5)
      m.slip = m.stagger
      m.cheer = m.win ? 1 : Math.max(0, m.cheer - dt)
      spring(m.land, 0, dt, 260, 12)
      m.side = clamp(m.drift * m.driftDir * 0.7, -1, 1)
      // 金币：中线的跑过就拿；两侧的只有冲刺磁吸才拿得到
      m.tier = ctx.tierOf(s.combo)
      const magnet = lv > 0
      for (const c of m.coinList) {
        if (c.taken || c.gone) continue
        if (c.d > m.D + (magnet ? 4.5 : 0.15)) break
        if (!c.side || magnet) {
          c.taken = true
          m.coins++
          m.ev.push({ k: 'coin', c, magnet: magnet && (c.side || c.d > m.D + 0.6) })
        } else if (c.d < m.D - 0.6) c.gone = true
      }
      // 守护兽：跑起来慢慢甩开（冲刺甩得更快）；停太久它会悄悄跟上来；敲错扑近一大步
      if (s.running) {
        if (moving) m.gap += dt * (0.02 + 0.025 * Math.min(3, lv))
        else if (m.sinceOk > 1.5) m.gap -= dt * 0.015
      } else if (m.win) m.gap += dt * 0.5
      m.gap = clamp(m.gap, 0.04, 1)
      m.roar = Math.max(0, m.roar - dt * 1.2)
      ctx.setBar('甩开守护兽', m.gap, m.gap < 0.25 ? '#ff4d5e' : m.gap < 0.55 ? '#ffb347' : '#6be38f', `金币 ${m.coins}`)
    },
    onHit(c) {
      m.hitsAt.push(m.t)
      const t = ctx.tierOf(c)
      if (t > m.tier && t > 0) m.ev.push({ k: 'tier', t })
    },
    // 敲错：原地踉跄、红边、守护兽扑近咆哮；改对之前一步都不走（正确前缀不变长）
    onMiss() {
      m.stagger = 1
      m.gap = Math.max(0.04, m.gap - 0.18)
      m.roar = 1
      m.ev.push({ k: 'miss' })
    },
    onStage(i, st) {
      m.cheer = 0.6
      m.ev.push({ k: 'stage', i, st })
    },
    onEnd(win) {
      if (win) {
        m.win = true
        m.ev.push({ k: 'win' })
      }
    },
    pose() {
      return {
        t: m.t, walk: m.walk, phase: m.phase, fast: m.fast, lean: m.lean, look: 0,
        jump: m.jump, jumpH: 0.85, flip: 0, slide: m.slide, side: m.side,
        slip: m.slip * 0.75, cheer: m.win ? 1 : 0, squash: m.land.x, slash: -1, guard: m.guard
      }
    }
  }
  return m
}

/** 拐角石墙上的指示牌：箭头（dir>0 指向画面左）；终点写「黄金祭坛」。3D 贴图和 2D 兜底共用 */
export function signCanvas(dir, node, st, final) {
  const cv = document.createElement('canvas')
  cv.width = 256
  cv.height = 128
  const x = cv.getContext('2d')
  const gold = final || node
  x.fillStyle = gold ? 'rgba(70,46,8,.92)' : 'rgba(40,36,30,.9)'
  x.strokeStyle = gold ? '#ffd23f' : '#cbb98f'
  x.lineWidth = 6
  x.beginPath()
  x.moveTo(14, 6); x.lineTo(242, 6); x.quadraticCurveTo(250, 6, 250, 14); x.lineTo(250, 114); x.quadraticCurveTo(250, 122, 242, 122)
  x.lineTo(14, 122); x.quadraticCurveTo(6, 122, 6, 114); x.lineTo(6, 14); x.quadraticCurveTo(6, 6, 14, 6)
  x.fill()
  x.stroke()
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.fillStyle = gold ? '#ffe27a' : '#f4ead2'
  if (final) {
    x.font = '900 40px "Microsoft YaHei",sans-serif'
    x.fillText('黄金祭坛', 128, 54)
    x.font = '700 22px "Microsoft YaHei",sans-serif'
    x.fillText('终点', 128, 98)
  } else {
    x.save()
    x.translate(128, 64)
    if (dir < 0) x.scale(-1, 1)
    x.beginPath()
    x.moveTo(-44, 0); x.lineTo(-8, -36); x.lineTo(-8, -17); x.lineTo(44, -17); x.lineTo(44, 17); x.lineTo(-8, 17); x.lineTo(-8, 36); x.closePath()
    x.fill()
    x.restore()
  }
  return cv
}

/* ======================= 指令条 + 动作铭牌（DOM，3D 和 2D 共用） ======================= */
// 动作图标（SVG，Win7 上 emoji 显示不全，所以自己画）
const ICON = {
  run: '<circle cx="15" cy="4.2" r="2.4" fill="currentColor" stroke="none"/><path d="M6 21l3.5-6.2 3.2 2.4V22M9.5 14.8l2.6-6.3-4.3 1.2-2.2 3M12.1 8.5l3 3.3 3.6-.9"/>',
  jump: '<circle cx="12" cy="3.6" r="2.4" fill="currentColor" stroke="none"/><path d="M12 7.2v5.6M6.5 8.8l5.5 2 5.5-2M8.5 18.5l3.5-5.7 3.5 5.7M3.5 22h17"/>',
  slide: '<circle cx="18.6" cy="8.2" r="2.4" fill="currentColor" stroke="none"/><path d="M3.5 17.5h9.5l4.2-6.2M7 17.5l3.2-4.2M2.5 21h19M4 5h11"/>',
  turnL: '<path d="M19 21v-8.5a4.5 4.5 0 0 0-4.5-4.5H5.5M10 3.5L5 8l5 4.5"/>',
  turnR: '<path d="M5 21v-8.5A4.5 4.5 0 0 1 9.5 8h9M14 3.5L19 8l-5 4.5"/>'
}
const ACT_NAME = { run: '跑', jump: '跳', slide: '滑', turnL: '左转', turnR: '右转' }
const ACT_COL = { run: '#59c8ff', jump: '#ff9a3d', slide: '#c48bff', turnL: '#ffd23f', turnR: '#ffd23f' }
export const actKey = c => (c.kind === 'turn' ? (c.dir > 0 ? 'turnL' : 'turnR') : c.kind)
export const actIcon = (k, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" style="display:block">${ICON[k]}</svg>`

/** 当前片段每个字的状态：ok 已敲对、bad 敲错（还没退格改对）、cur 光标、'' 还没敲 */
export function bandInfo(m, s) {
  if (!m.chunks || !m.chunks.length) return null
  const c = m.cur()
  const tg = m.targetArr()
  const ty = m.typedArr()
  const src = tg.length ? tg : Array.from(m.text)
  const chars = []
  for (let i = c.i0; i <= c.i1; i++) {
    let st = ''
    if (i < m.p) st = 'ok'
    else if (i < ty.length) st = 'bad'
    else if (i === ty.length) st = 'cur'
    chars.push({ ch: src[i] || '', st })
  }
  const nx = m.chunks[c.k + 1]
  const k = actKey(c)
  return {
    c, k, label: ACT_NAME[k], color: ACT_COL[k], icon: actIcon(k), chars, next: nx ? nx.text : '',
    nextK: nx ? actKey(nx) : '', bad: m.bad, sprint: m.sprint, running: !!s.running, done: m.K >= m.chunks.length,
    prog: (m.p - c.i0) / Math.max(1, c.n),
    key: c.k + '|' + m.p + '|' + ty.length + '|' + (m.bad ? 1 : 0) + '|' + m.sprint + '|' + (s.running ? 1 : 0)
  }
}

const esc = t => String(t).replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch])
const shownCh = ch => (ch === ' ' || ch === '　' ? '·' : ch === '\n' ? '↵' : ch)

/**
 * runnerHud(host)：
 *   band(info, W)              顶部中央指令条（当前片段 + 下一片预览 + 状态：需退格改对 / 10 连击加速）
 *   plate(info, x, y, sc, W, H) 浮在前方触发点上空的铭牌（片段原文 + 动作图标）
 *   miss()                      屏幕边缘红闪
 */
export function runnerHud(host) {
  const style = document.createElement('style')
  style.textContent =
    '@keyframes rqBlink{0%,49%{border-bottom-color:currentColor}50%,100%{border-bottom-color:transparent}}' +
    '@keyframes rqPop{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.12);opacity:1}100%{transform:scale(1)}}' +
    '@keyframes rqShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-5px)}75%{transform:translateX(5px)}}' +
    '.rq-band{position:absolute;top:10px;left:12px;right:104px;z-index:4;display:flex;flex-direction:column;align-items:center;gap:5px;pointer-events:none}' +
    '.rq-box{display:flex;align-items:center;gap:10px;max-width:100%;padding:6px 12px 6px 7px;border-radius:13px;background:rgba(8,10,22,.8);border:2px solid #59c8ff;box-shadow:0 6px 18px rgba(0,0,0,.35);color:#fff;font:800 13px/1.2 system-ui,"Microsoft YaHei",sans-serif}' +
    '.rq-box.bad{border-color:#ff5a6a;animation:rqShake .25s}' +
    '.rq-act{display:flex;align-items:center;gap:4px;flex:none;padding:4px 8px 4px 6px;border-radius:9px;color:#16121e;font-size:13px;font-weight:900}' +
    '.rq-txt{font:800 22px/1.15 Consolas,"Microsoft YaHei",monospace;letter-spacing:.02em;white-space:pre;overflow:hidden;min-width:0}' +
    '.rq-txt span{display:inline-block;min-width:.55em;text-align:center;border-bottom:3px solid transparent}' +
    '.rq-txt .ok{color:#5dff8a;text-shadow:0 0 10px rgba(93,255,138,.55)}' +
    '.rq-txt .bad{color:#ff5a6a;background:rgba(255,90,106,.18);border-radius:3px}' +
    '.rq-txt .cur{color:#fff;animation:rqBlink .9s steps(1) infinite}' +
    '.rq-txt .no{color:rgba(255,255,255,.88)}' +
    '.rq-nx{display:flex;align-items:center;gap:4px;flex:0 1 auto;min-width:0;max-width:34%;color:rgba(255,255,255,.5);font:700 12.5px/1.2 Consolas,"Microsoft YaHei",monospace;white-space:pre;overflow:hidden;text-overflow:ellipsis;border-left:1px solid rgba(255,255,255,.18);padding-left:9px}' +
    '.rq-tags{display:flex;gap:6px;justify-content:center;flex-wrap:wrap}' +
    '.rq-tag{padding:3px 10px;border-radius:999px;font:800 12px/1.3 system-ui,"Microsoft YaHei",sans-serif;white-space:nowrap;animation:rqPop .3s ease-out}' +
    '.rq-tag.bad{background:#ff4d5e;color:#fff;box-shadow:0 0 14px rgba(255,77,94,.6)}' +
    '.rq-tag.sp{background:linear-gradient(90deg,#ffe27a,#ffb347);color:#3a2300;box-shadow:0 0 16px rgba(255,200,60,.7)}' +
    '.rq-band.narrow .rq-txt{font-size:17px}.rq-band.narrow .rq-nx{display:none}.rq-band.narrow{right:92px}' +
    '.rq-plate{position:absolute;left:0;top:0;z-index:3;pointer-events:none;display:none;transform-origin:50% 100%;will-change:transform}' +
    '.rq-pl{display:flex;align-items:center;gap:6px;padding:4px 9px 4px 5px;border-radius:11px;background:rgba(10,12,26,.82);border:2px solid #59c8ff;color:#fff;font:800 15px/1.15 Consolas,"Microsoft YaHei",monospace;white-space:pre;box-shadow:0 5px 14px rgba(0,0,0,.35)}' +
    '.rq-pl i{display:flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:7px;color:#16121e;flex:none}' +
    '.rq-tip{width:0;height:0;margin:0 auto;border:7px solid transparent}'
  const band = document.createElement('div')
  band.className = 'rq-band'
  band.style.display = 'none'
  const plate = document.createElement('div')
  plate.className = 'rq-plate'
  const flash = document.createElement('div')
  flash.style.cssText = 'position:absolute;top:0;right:0;bottom:0;left:0;z-index:3;pointer-events:none;opacity:0;box-shadow:inset 0 0 90px 28px rgba(255,40,60,.78)'
  if (host) {
    host.appendChild(style)
    host.appendChild(flash)
    host.appendChild(plate)
    host.appendChild(band)
  }
  let bKey = ''
  let pKey = ''
  let pShown = false
  let narrow = false
  return {
    band(info, W) {
      if (!info) {
        if (bKey) {
          band.style.display = 'none'
          bKey = ''
        }
        return
      }
      const nw = (W || 999) < 560
      if (nw !== narrow) {
        narrow = nw
        band.classList.toggle('narrow', nw)
      }
      if (info.key === bKey) return
      bKey = info.key
      band.style.display = 'flex'
      const cs = info.chars.map(c => `<span class="${c.st || 'no'}">${esc(shownCh(c.ch))}</span>`).join('')
      const nx = info.next ? `<span style="opacity:.8;flex:none">${actIcon(info.nextK, 13)}</span><span style="overflow:hidden;text-overflow:ellipsis">${esc(info.next.replace(/\n/g, ' '))}</span>` : '<span>终点：黄金祭坛</span>'
      const tags = []
      if (info.bad) tags.push('<span class="rq-tag bad">有错字：需退格改对，改对才能继续跑</span>')
      if (info.sprint && !info.bad) tags.push(`<span class="rq-tag sp">${info.sprint * 10} 连击加速${info.sprint > 1 ? ' ×' + info.sprint : ''}</span>`)
      band.innerHTML =
        `<div class="rq-box${info.bad ? ' bad' : ''}" style="border-color:${info.bad ? '#ff5a6a' : info.color}">` +
        `<span class="rq-act" style="background:${info.color}">${info.icon}${info.label}</span>` +
        `<span class="rq-txt">${cs}</span><span class="rq-nx">${nx}</span></div>` +
        (tags.length ? `<div class="rq-tags">${tags.join('')}</div>` : '')
    },
    plate(info, x, y, sc, W, H) {
      if (!info || x == null) {
        if (pShown) {
          plate.style.display = 'none'
          pShown = false
        }
        return
      }
      const key = info.c.k + '|' + info.color
      if (key !== pKey) {
        pKey = key
        plate.innerHTML =
          `<div class="rq-pl" style="border-color:${info.color}"><i style="background:${info.color}">${actIcon(info.k, 16)}</i>${esc(info.c.text.replace(/\n/g, ' ').trim())}</div>` +
          `<div class="rq-tip" style="border-top-color:${info.color}"></div>`
      }
      if (!pShown) {
        plate.style.display = 'block'
        pShown = true
      }
      const w = plate.offsetWidth || 120
      const h = plate.offsetHeight || 40
      const k = clamp(sc, 0.62, 1.1)
      const px = clamp(x - w / 2, 8, (W || 9999) - w - 8)
      // 不压到顶部指令条（约 70 像素高）和底部仪表
      const py = clamp(y - h, 78, (H || 9999) - h - 96)
      plate.style.transform = `translate(${px | 0}px,${py | 0}px) scale(${k.toFixed(3)})`
    },
    miss() {
      flash.style.transition = 'none'
      flash.style.opacity = '1'
      void flash.offsetWidth
      flash.style.transition = 'opacity .6s ease-out'
      flash.style.opacity = '0'
    },
    dispose() {
      band.remove()
      plate.remove()
      flash.remove()
      style.remove()
    }
  }
}

/* ======================= 关卡氛围 ======================= */
const PAL = [
  { top: [0.36, 0.62, 0.9], mid: [0.72, 0.86, 0.82], bot: [0.6, 0.76, 0.66], fog: [0.6, 0.76, 0.66], hs: [0.86, 0.96, 1], hg: [0.32, 0.38, 0.22], hi: 0.8, sc: [1, 0.95, 0.84], si: 1.05, rc: [0.6, 0.85, 1], ri: 0.5, fd: 0.024 },
  { top: [0.3, 0.4, 0.58], mid: [0.62, 0.68, 0.76], bot: [0.46, 0.52, 0.6], fog: [0.46, 0.52, 0.6], hs: [0.8, 0.86, 1], hg: [0.25, 0.28, 0.32], hi: 0.75, sc: [0.9, 0.94, 1], si: 0.9, rc: [0.7, 0.85, 1], ri: 0.6, fd: 0.03 },
  { top: [0.22, 0.06, 0.08], mid: [0.72, 0.3, 0.16], bot: [0.42, 0.13, 0.08], fog: [0.42, 0.13, 0.08], hs: [1, 0.62, 0.42], hg: [0.42, 0.1, 0.04], hi: 0.75, sc: [1, 0.74, 0.58], si: 1.1, rc: [1, 0.42, 0.2], ri: 0.7, fd: 0.026 },
  { top: [0.34, 0.44, 0.84], mid: [1, 0.84, 0.56], bot: [0.92, 0.74, 0.48], fog: [0.92, 0.74, 0.48], hs: [1, 0.95, 0.8], hg: [0.5, 0.38, 0.2], hi: 0.85, sc: [1, 0.92, 0.74], si: 1.15, rc: [1, 0.85, 0.5], ri: 0.6, fd: 0.019 },
  { top: [0.45, 0.55, 0.95], mid: [1, 0.9, 0.62], bot: [1, 0.84, 0.56], fog: [1, 0.84, 0.56], hs: [1, 1, 0.9], hg: [0.6, 0.45, 0.22], hi: 1, sc: [1, 0.95, 0.8], si: 1.2, rc: [1, 0.9, 0.6], ri: 0.7, fd: 0.015 }
]
const SLAB_COL = [[0.86, 0.86, 0.78], [0.74, 0.78, 0.84], [0.74, 0.54, 0.48], [1, 0.88, 0.62]]

/** 桥面砖：三行错缝条石，每块带倒角浮雕（凹凸图按高度画：边缘低、中间高）、凿痕、青苔、裂纹 */
function brickTex(T) {
  const W = 256
  const r = rng(17)
  const mk = () => {
    const c = document.createElement('canvas')
    c.width = c.height = W
    return c
  }
  const c = mk()
  const b = mk()
  const x = c.getContext('2d')
  const y = b.getContext('2d')
  x.fillStyle = '#5e574c'
  x.fillRect(0, 0, W, W)
  y.fillStyle = '#000'
  y.fillRect(0, 0, W, W)
  const rows = 3
  const rh = W / rows
  for (let i = 0; i < rows; i++) {
    const cols = 2 + (i % 2)
    const off = (i % 2) * 0.33 * (W / cols)
    for (let j = -1; j <= cols; j++) {
      const bx = j * (W / cols) + off + 3
      const bw = W / cols - 6
      const by = i * rh + 3
      const bh = rh - 6
      const v = 150 + r() * 50
      x.fillStyle = `rgb(${v + 8 | 0},${v | 0},${v - 14 | 0})`
      x.fillRect(bx, by, bw, bh)
      // 高度：一圈圈往里提亮 = 倒角
      for (let k = 0; k < 7; k++) {
        const g = 50 + k * 26
        y.fillStyle = `rgb(${g},${g},${g})`
        y.fillRect(bx + k * 1.6, by + k * 1.6, bw - k * 3.2, bh - k * 3.2)
      }
      // 受光边 / 背光边
      x.fillStyle = 'rgba(255,248,225,.2)'
      x.fillRect(bx, by, bw, 3)
      x.fillRect(bx, by, 3, bh)
      x.fillStyle = 'rgba(30,24,18,.3)'
      x.fillRect(bx, by + bh - 3, bw, 3)
      x.fillRect(bx + bw - 3, by, 3, bh)
      // 凿痕
      for (let k = 0; k < 9; k++) {
        const px = bx + 8 + r() * Math.max(1, bw - 16)
        const py = by + 8 + r() * Math.max(1, bh - 16)
        const l = 4 + r() * 8
        const dy = (r() - 0.5) * 3
        x.strokeStyle = 'rgba(40,34,26,.32)'
        y.strokeStyle = 'rgba(0,0,0,.55)'
        x.lineWidth = y.lineWidth = 1.4
        x.beginPath(); x.moveTo(px, py); x.lineTo(px + l, py + dy); x.stroke()
        y.beginPath(); y.moveTo(px, py); y.lineTo(px + l, py + dy); y.stroke()
      }
    }
  }
  // 裂纹
  for (let k = 0; k < 5; k++) {
    let px = r() * W
    let py = r() * W
    x.beginPath(); y.beginPath()
    x.moveTo(px, py); y.moveTo(px, py)
    for (let s = 0; s < 5; s++) {
      px += (r() - 0.5) * 36
      py += (r() - 0.5) * 36
      x.lineTo(px, py); y.lineTo(px, py)
    }
    x.strokeStyle = 'rgba(28,24,20,.55)'
    y.strokeStyle = '#000'
    x.lineWidth = 1.5
    y.lineWidth = 2
    x.stroke(); y.stroke()
  }
  // 青苔：长在砖缝边上
  for (let k = 0; k < 26; k++) {
    const px = r() * W
    const py = Math.round(r() * rows) * rh + (r() - 0.5) * 10
    const rr = 6 + r() * 16
    const gr = x.createRadialGradient(px, py, 0, px, py, rr)
    gr.addColorStop(0, 'rgba(92,138,56,.75)')
    gr.addColorStop(1, 'rgba(92,138,56,0)')
    x.fillStyle = gr
    x.fillRect(px - rr, py - rr, rr * 2, rr * 2)
  }
  const tx = t => {
    const tt = new T.CanvasTexture(t)
    tt.anisotropy = 2
    return tt
  }
  return { map: tx(c), bump: tx(b) }
}

/** 把几块同材质几何体（已摆好位置）合成一块：只保留 position / normal */
function mergeGeos(T, list) {
  let nv = 0
  let ni = 0
  for (const g of list) {
    nv += g.attributes.position.count
    ni += g.index ? g.index.count : g.attributes.position.count
  }
  const pos = new Float32Array(nv * 3)
  const nor = new Float32Array(nv * 3)
  const idx = new Uint16Array(ni)
  let vo = 0
  let io = 0
  for (const g of list) {
    pos.set(g.attributes.position.array, vo * 3)
    nor.set(g.attributes.normal.array, vo * 3)
    const I = g.index
    const n = I ? I.count : g.attributes.position.count
    for (let i = 0; i < n; i++) idx[io++] = vo + (I ? I.getX(i) : i)
    vo += g.attributes.position.count
    g.dispose()
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.BufferAttribute(nor, 3))
  out.setIndex(new T.BufferAttribute(idx, 1))
  return out
}

/* ======================= 3D 画面 ======================= */
export function runnerView(T, stage, model, ctx) {
  const kit = createKit(T)
  const K3 = createKit3d(T, stage)
  const B = baseScene(T, stage, { fov: 60, fogFar: 70, skyR: 140, shadowSize: 7, far: 160 })
  const { scene, camera } = B
  B.sky.material.depthTest = false
  setSkyPano(B.sky, assetTexture(T, 'temple_sky_pano', { repeat: [1, 1] }), 0.85)
  const legs = model.legs
  const tmpP = {}
  const mtx = new T.Matrix4()
  const q = new T.Quaternion()
  const v3 = new T.Vector3()
  const v4 = new T.Vector3()
  const sc3 = new T.Vector3(1, 1, 1)
  const eY = new T.Euler()
  const colr = new T.Color()
  const R = rng(99)
  /** 路线上距离 d、横向偏移 x（米，正 = 画面左）、高度 h 处的世界坐标 */
  const P = (d, x, h, out) => {
    pathAt(legs, d, tmpP)
    const o = out || new T.Vector3()
    return o.set(tmpP.x - Math.cos(tmpP.th) * (x || 0), h || 0, tmpP.z + Math.sin(tmpP.th) * (x || 0))
  }
  const place = (im, i, x, y, z, ry, sx, sy, sz, rz) => {
    eY.set(0, ry, rz || 0)
    q.setFromEuler(eY)
    v3.set(x, y, z)
    sc3.set(sx, sy == null ? sx : sy, sz == null ? sx : sz)
    mtx.compose(v3, q, sc3)
    im.setMatrixAt(i, mtx)
  }
  const done = im => {
    im.instanceMatrix.needsUpdate = true
    if (im.instanceColor) im.instanceColor.needsUpdate = true
  }
  const MC = (kind, o) => K3.mat(kind, o)
  const WIN_LO = 7
  const WIN_HI = 40

  /* ---------- 桥面石板（实例化）：错缝条石浮雕贴图 + 凹凸 ---------- */
  const brick = brickTex(T)
  const slabG = dropBottom(T, roundedBox(T, 3.8, 0.36, 1, 0.07, 1))
  slabG.translate(0, -0.2, 0)
  {
    const p = slabG.attributes.position
    const uv = slabG.attributes.uv
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 3.8 + 0.5, p.getZ(i) + 0.5 + p.getY(i) * 0.3)
  }
  const slabM = MC('stone', { map: brick.map, bump: brick.bump, bumpScale: 0.9 })
  const NS = 30
  const slabs = K3.inst(slabG, slabM, NS)
  slabs.frustumCulled = false
  scene.add(slabs)
  /* ---------- 路肩石（低面数棱柱，实例化） ---------- */
  const curbG = extrude(T, sh => {
    sh.moveTo(-0.2, 0); sh.lineTo(0.2, 0); sh.lineTo(0.17, 0.3); sh.lineTo(0.08, 0.38); sh.lineTo(-0.08, 0.38); sh.lineTo(-0.17, 0.3); sh.lineTo(-0.2, 0)
  }, { depth: 1, bevel: 0, curveSegments: 1, keepY: true })
  const curbM = MC('stone', { color: 0xc9c0ab, map: brick.map })
  const NC = 56
  const curbs = K3.inst(curbG, curbM, NC)
  curbs.frustumCulled = false
  scene.add(curbs)
  /* ---------- 桥墩：伸进深渊的石柱 ---------- */
  const pierG = lathe(T, [[1.4, -18], [1.05, -12], [0.95, -4], [1.15, -1.2], [1.6, -0.45]], { segs: 8, div: 5 })
  bakeAO(T, pierG, 0x9a927e, { min: 0.25, pow: 1.4, tint: 0x5d7a3a, tintAmt: 0.8 })
  const piers = K3.inst(pierG, MC('stone', { vc: true }), 9)
  piers.frustumCulled = false
  scene.add(piers)

  /* ---------- 装饰（全部实例化）：古树、图腾、石柱、火盆、金像，底下垫外挑石台 ---------- */
  const trunkG = lathe(T, [[0.9, -14], [0.55, -9], [0.4, -3], [0.33, 1], [0.2, 3.6]], { segs: 6, div: 5 })
  bakeAO(T, trunkG, 0x6b4a32, { min: 0.3, pow: 1.2, tint: 0x4f6b2a, tintAmt: 0.7 })
  const crownG = displace(T, new T.SphereGeometry(1.5, 8, 6), 0.45, 0.9, 11)
  crownG.scale(1, 0.72, 1)
  crownG.translate(0, 4.2, 0)
  bakeAO(T, crownG, 0x4e9a3e, { min: 0.55, tint: 0x9bd35a, tintAmt: 0.9 })
  const totemG = lathe(T, [[0.42, 0], [0.45, 0.25], [0.36, 0.5], [0.42, 0.75], [0.44, 1.2], [0.36, 1.5], [0.4, 1.75], [0.3, 2.05], [0.001, 2.15]], { segs: 8, div: 9 })
  bakeAO(T, totemG, 0xa39880, { min: 0.45, tint: 0x6d8f45, tintAmt: 0.7 })
  const colG = displace(T, lathe(T, [[0.5, 0], [0.42, 0.2], [0.36, 0.3], [0.36, 2.2], [0.3, 2.5], [0.2, 2.8], [0.001, 2.85]], { segs: 8, div: 8 }), 0.06, 2.2, 21)
  bakeAO(T, colG, 0xb0a68c, { min: 0.4, tint: 0x6d8f45, tintAmt: 0.8 })
  const bowlG = lathe(T, [[0.06, 0], [0.34, 0.3], [0.2, 0.5], [0.4, 0.62], [0.52, 0.82], [0.48, 0.86], [0.3, 0.72], [0.001, 0.7]], { segs: 10, div: 7 })
  const flameG = lathe(T, [[0.001, 0], [0.26, 0.08], [0.24, 0.3], [0.12, 0.6], [0.001, 0.85]], { segs: 7, div: 5 })
  const statueG = lathe(T, [[0.5, 0], [0.5, 0.3], [0.34, 0.4], [0.3, 0.9], [0.38, 1.4], [0.22, 1.65], [0.13, 1.75], [0.2, 1.95], [0.18, 2.15], [0.001, 2.25]], { segs: 10, div: 10 })
  const padG = roundedBox(T, 1.5, 0.5, 1.5, 0.1, 1)
  padG.translate(0, -0.3, 0)
  const flameM = new T.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.85, blending: T.AdditiveBlending, depthWrite: false })
  const CAP = { trunk: 6, crown: 6, totem: 5, column: 5, bowl: 5, flame: 5, statue: 5, pad: 14 }
  const DEC = {
    trunk: K3.inst(trunkG, MC('stone', { vc: true }), CAP.trunk),
    crown: K3.inst(crownG, MC('jelly', { vc: true, color: 0xd8e8c8 }), CAP.crown),
    totem: K3.inst(totemG, MC('stone', { vc: true }), CAP.totem),
    column: K3.inst(colG, MC('stone', { vc: true }), CAP.column),
    bowl: K3.inst(bowlG, MC('metal', { color: 0x9a6a38 }), CAP.bowl),
    flame: K3.inst(flameG, flameM, CAP.flame),
    statue: K3.inst(statueG, MC('metal', { color: 0xffc93c, add: 0x2a1800 }), CAP.statue),
    pad: K3.inst(padG, MC('stone', { color: 0xa8a090, map: brick.map }), CAP.pad)
  }
  for (const k in DEC) {
    DEC[k].frustumCulled = false
    DEC[k].count = 0
    scene.add(DEC[k])
  }
  const STAGE_DECOR = [['tree', 'tree', 'totem', 'brazier'], ['column', 'totem', 'tree', 'brazier'], ['brazier', 'column', 'brazier', 'totem'], ['statue', 'brazier', 'column', 'statue']]
  const decorList = []
  for (let d = 4; d < model.F + 4; d += 4.5 + R() * 3) {
    if (model.nearCorner(d, 3.2)) continue
    const st = model.stageAt(d)
    const type = STAGE_DECOR[st][(R() * 4) | 0]
    const side = R() < 0.5 ? -1 : 1
    // 横向安全距离：路面半宽 1.9 + 路肩，装饰一律在 2.75 米以外，绝不挡跑道
    const off = type === 'tree' ? 3.8 + R() * 1.4 : 2.75
    decorList.push({ d, type, side, off, rot: R() * TAU, s: type === 'tree' ? 0.8 + R() * 0.45 : 0.9 + R() * 0.2 })
  }

  /* ---------- 峡谷三层景深：近处崖壁（沿路固定）、中景石峰、远景剪影（跟镜头转）+ 两层深渊雾 ---------- */
  const cliffG = displace(T, lathe(T, [[6, -30], [5, -10], [4.2, 0], [3.6, 6], [2.6, 10], [0.8, 12], [0.001, 12.4]], { segs: 8, div: 6 }), 1.1, 0.25, 5)
  bakeAO(T, cliffG, 0x8c8470, { min: 0.3, pow: 0.9, tint: 0x4f7a38, tintAmt: 0.9 })
  // 中景 / 远景用更省的同形状（雾里看不出段数）
  const cliffLo = displace(T, lathe(T, [[6, -30], [5, -10], [4.2, 0], [3.6, 6], [2.6, 10], [0.8, 12], [0.001, 12.4]], { segs: 6, div: 5 }), 1.1, 0.25, 5)
  bakeAO(T, cliffLo, 0x8c8470, { min: 0.3, pow: 0.9, tint: 0x4f7a38, tintAmt: 0.9 })
  const cliffM = MC('stone', { vc: true })
  const nearCl = K3.inst(cliffG, cliffM, 8)
  const midCl = K3.inst(cliffLo, cliffM, 6)
  const farCl = K3.inst(cliffLo, MC('stone', { vc: true, color: 0xb8c4cc }), 6)
  for (const c of [nearCl, midCl, farCl]) {
    c.frustumCulled = false
    scene.add(c)
  }
  const nearList = []
  for (let d = -12; d < model.F + 30; d += 8 + R() * 4) nearList.push({ d, side: R() < 0.5 ? -1 : 1, off: 10 + R() * 5, s: 0.7 + R() * 0.5, h: -14 + R() * 5, rot: R() * TAU })
  const ring = n => Array.from({ length: n }, (_, i) => ({ ang: (i / n) * TAU + rnd(-0.3, 0.3), s: 0.8 + R() * 0.7 }))
  const midList = ring(6).map(o => Object.assign(o, { r: 28 + R() * 14 }))
  const farList = ring(6).map(o => Object.assign(o, { r: 62 + R() * 18, s: o.s * 1.8 }))
  const mistTex = (() => {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const x = c.getContext('2d')
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
    g.addColorStop(0, 'rgba(255,255,255,.85)')
    g.addColorStop(0.6, 'rgba(255,255,255,.35)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
    return new T.CanvasTexture(c)
  })()
  const mists = []
  for (const [y, sz, o] of [[-5, 70, 0.32], [-13, 110, 0.55]]) {
    const mm = new T.Mesh(new T.PlaneGeometry(sz, sz), new T.MeshBasicMaterial({ map: mistTex, color: 0xdfeaf2, transparent: true, opacity: o, depthWrite: false, fog: false }))
    mm.rotation.x = -Math.PI / 2
    mm.position.y = y
    mm.renderOrder = 2
    scene.add(mm)
    mists.push(mm)
  }
  const lava = new T.Mesh(new T.PlaneGeometry(160, 160), new T.MeshBasicMaterial({ color: 0xff5a1e, transparent: true, opacity: 0, depthWrite: false }))
  lava.rotation.x = -Math.PI / 2
  lava.position.y = -16
  scene.add(lava)

  /* ---------- 每段直路起点的石拱门（实例化） ---------- */
  const archG = extrude(T, sh => {
    sh.moveTo(-2.9, 0); sh.lineTo(-2.9, 3.4); sh.quadraticCurveTo(-2.9, 4.6, 0, 4.7); sh.quadraticCurveTo(2.9, 4.6, 2.9, 3.4); sh.lineTo(2.9, 0)
    sh.lineTo(2.25, 0); sh.lineTo(2.25, 3.1); sh.quadraticCurveTo(2.1, 3.9, 0, 4.0); sh.quadraticCurveTo(-2.1, 3.9, -2.25, 3.1); sh.lineTo(-2.25, 0); sh.lineTo(-2.9, 0)
  }, { depth: 0.7, bevel: 0.06, bevelSegments: 1, curveSegments: 4, keepY: true })
  {
    const p = archG.attributes.position
    const uv = archG.attributes.uv
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 2 + p.getZ(i) / 2, p.getY(i) / 2)
  }
  const arches = K3.inst(archG, MC('stone', { color: 0xbdb39c, map: brick.map, bump: brick.bump, bumpScale: 0.6 }), 3)
  arches.frustumCulled = false
  scene.add(arches)
  const archList = legs.map(L => L.d0 + 4.6)

  /* ---------- 转角平台：平台 + 正面石墙（指示牌）+ 塌掉的断头路；终点黄金祭坛 ---------- */
  function signTex(dir, final) {
    const t = new T.CanvasTexture(signCanvas(dir, false, 0, final))
    t.minFilter = T.LinearFilter
    t.generateMipmaps = false
    return t
  }
  const platG = roundedBox(T, 4.6, 0.42, 4.6, 0.12, 1)
  const wallG = roundedBox(T, 5.4, 2.7, 0.7, 0.14, 1)
  const stubG = roundedBox(T, 3.2, 0.36, 3.8, 0.1, 1)
  const signG = new T.PlaneGeometry(2.6, 1.3)
  const cornerObjs = []
  for (const cn of model.corners) {
    const g = new T.Group()
    g.position.set(cn.x, 0, cn.z)
    g.rotation.y = cn.th
    const tone = cn.final ? 0xffd36a : [0xd8d0bc, 0xc6ccd6, 0xc79a86, 0xf2dca0][cn.st]
    const plat = new T.Mesh(platG, MC('stone', { color: tone }))
    plat.position.y = -0.2
    g.add(plat)
    const wall = new T.Mesh(wallG, MC(cn.final ? 'metal' : 'stone', { color: cn.final ? 0xffcf5a : tone }))
    wall.position.set(0, 1.1, 2.95)
    g.add(wall)
    if (!cn.final) {
      const stub = new T.Mesh(stubG, MC('stone', { color: tone }))
      stub.position.set(-cn.dir * 3.75, -0.45, 0)
      stub.rotation.z = cn.dir * 0.12
      g.add(stub)
    } else {
      // 祭坛：三级台阶 + 金像
      for (let i = 0; i < 3; i++) {
        const stp = new T.Mesh(platG, MC('metal', { color: 0xffd36a }))
        stp.scale.set(1 - i * 0.22, 1, 0.5 - i * 0.12)
        stp.position.set(0, 0.2 + i * 0.4, 1.4 + i * 0.35)
        g.add(stp)
      }
      const stt = new T.Mesh(statueG, MC('metal', { color: 0xffc93c, add: 0x2a1800 }))
      stt.position.set(0, 1.25, 2.1)
      stt.scale.setScalar(1.05)
      g.add(stt)
    }
    K3.bake(g)
    const sign = new T.Mesh(signG, new T.MeshBasicMaterial({ map: signTex(cn.dir, cn.final), transparent: true }))
    // 终点牌挂在金像头顶上方，不被金像挡住
    sign.position.set(0, cn.final ? 4.45 : 1.35, 2.58)
    sign.rotation.y = Math.PI
    g.add(sign)
    for (const sx of [-1, 1]) {
      const gl = kit.glowSprite(cn.final ? 0xffd23f : 0xff9a40, cn.final ? 2.6 : 1.6, 0.6)
      gl.position.set(sx * 2.4, 2.75, 2.6)
      g.add(gl)
    }
    g.visible = false
    scene.add(g)
    cornerObjs.push({ g, d: cn.d })
  }

  /* ---------- 障碍物对象池（每个池子先合批成 1~3 次绘制） ---------- */
  const rootM = MC('rubber', { vc: true })
  function makeRoots() {
    const g = new T.Group()
    // 跨栏：横木 + 两根石桩 + 盘绕的树根
    const log = new T.Mesh(lathe(T, [[0.001, -2.1], [0.18, -2.05], [0.2, -1], [0.19, 1], [0.18, 2.05], [0.001, 2.1]], { segs: 8, div: 6 }), MC('rubber', { color: 0x8a6040 }))
    log.rotation.z = Math.PI / 2
    log.position.y = 0.5
    g.add(log)
    for (const s of [1, -1]) {
      const p = new T.Mesh(roundedBox(T, 0.34, 0.72, 0.34, 0.06, 1), MC('stone', { color: 0xb0a68c }))
      p.position.set(s * 1.95, 0.36, 0)
      g.add(p)
    }
    for (let i = 0; i < 2; i++) {
      const pts = []
      for (let k = 0; k <= 5; k++) pts.push([-1.9 + k * 0.76, 0.12 + Math.sin(k * 1.3 + i) * 0.1, (i - 0.5) * 0.36 + Math.sin(k + i) * 0.08])
      const tg = tube(T, pts, t => 0.11 * (1 - Math.abs(t - 0.5) * 0.8), { seg: 12, radial: 5 })
      bakeAO(T, tg, 0x6b4a32, { min: 0.5, tint: 0x4f7a38 })
      g.add(new T.Mesh(tg, rootM))
    }
    return g
  }
  function makeFirewall() {
    const g = new T.Group()
    const grate = new T.Mesh(roundedBox(T, 3.8, 0.16, 0.6, 0.05, 1), MC('metal', { color: 0x4a3a34, add: 0x401000 }))
    grate.position.y = 0.08
    g.add(grate)
    // 6 簇火焰合成一个网格，一次绘制
    const parts = []
    for (let i = 0; i < 6; i++) {
      const f = flameG.clone()
      f.scale(0.9, 0.62, 0.9)
      f.translate(-1.6 + i * 0.64, 0.12, 0)
      parts.push(f)
    }
    const fl = new T.Mesh(mergeGeos(T, parts), flameM)
    fl.userData.flame = true
    g.add(fl)
    const gl = kit.glowSprite(0xff7a30, 4.5, 0.5)
    gl.position.y = 0.5
    g.add(gl)
    return g
  }
  // 低矮石门：两根方柱 + 厚门楣（下沿离地 0.95 米，只能滑铲钻过去）；四关各有装饰
  function makeGate(st) {
    const g = new T.Group()
    const tone = [0xb7ae96, 0xa8b0bc, 0xa46e5c, 0xf2d488][st]
    const kind = st === 3 ? 'metal' : 'stone'
    for (const s of [1, -1]) {
      const p = new T.Mesh(roundedBox(T, 0.55, 1.6, 0.6, 0.08, 1), MC(kind, { color: tone }))
      p.position.set(s * 2.05, 0.8, 0)
      g.add(p)
    }
    const lintel = new T.Mesh(roundedBox(T, 4.7, 0.62, 0.7, 0.12, 1), MC(kind, { color: tone }))
    lintel.position.y = 1.27
    g.add(lintel)
    const cap = new T.Mesh(roundedBox(T, 5.0, 0.18, 0.82, 0.06, 1), MC(kind, { color: st === 3 ? 0xffcf5a : 0x8f8672 }))
    cap.position.y = 1.65
    g.add(cap)
    if (st === 0) {
      // 垂藤
      for (let i = 0; i < 5; i++) {
        const v = new T.Mesh(tube(T, [[0, 0, 0], [0.08, -0.12, 0.05], [-0.05, -0.24, 0], [0.02, -0.34, 0.04]], t => 0.04 - t * 0.02, { seg: 5, radial: 4 }), MC('jelly', { color: 0x4f8f3a }))
        v.position.set(-1.6 + i * 0.8, 0.97, 0.36)
        g.add(v)
      }
    }
    if (st === 2 || st === 3) {
      const rune = new T.Mesh(new T.PlaneGeometry(3.6, 0.24), new T.MeshBasicMaterial({ map: kit.runes(st === 2 ? '#ff8a3d' : '#fff2a0'), color: st === 2 ? 0xff8a3d : 0xfff2a0, transparent: true, blending: T.AdditiveBlending, depthWrite: false }))
      rune.position.set(0, 1.27, -0.36)
      rune.rotation.y = Math.PI
      g.add(rune)
    }
    return g
  }
  // 断崖缺口：两侧崩落的碎石边 + 深渊里冒上来的雾光
  const rubbleG = displace(T, new T.SphereGeometry(0.3, 6, 4), 0.1, 2.2, 31)
  bakeAO(T, rubbleG, 0x8c8470, { min: 0.4 })
  function makeGap() {
    const g = new T.Group()
    for (const z of [-1.3, 1.3])
      for (let i = 0; i < 3; i++) {
        const rb = new T.Mesh(rubbleG, MC('stone', { vc: true }))
        rb.position.set(-1.3 + i * 1.3 + rnd(-0.2, 0.2), -0.32 - R() * 0.25, z + (z > 0 ? 0.15 : -0.15))
        rb.scale.set(1.2, 0.7, 1)
        g.add(rb)
      }
    const gl = kit.glowSprite(0x9fd0ff, 5, 0.28)
    gl.position.y = -3
    g.add(gl)
    return g
  }
  const obsPools = { roots: [], firewall: [], gap: [], gate0: [], gate1: [], gate2: [], gate3: [] }
  const mkObs = k => (k === 'roots' ? makeRoots() : k === 'firewall' ? makeFirewall() : k === 'gap' ? makeGap() : makeGate(+k.slice(4)))
  const flameObjs = []
  for (const k in obsPools)
    for (let i = 0; i < 2; i++) {
      const o = mkObs(k)
      K3.convert(o)
      K3.bake(o)
      o.traverse(c => c.userData.flame && flameObjs.push(c))
      o.visible = false
      scene.add(o)
      obsPools[k].push(o)
    }

  /* ---------- 金币（实例化）+ 飞向主角的金币（实例化） ---------- */
  const coinG = new T.CylinderGeometry(0.22, 0.22, 0.07, 10, 1)
  coinG.rotateX(Math.PI / 2)
  const coinM = MC('metal', { color: 0xffcf40, add: 0x3a2400 })
  const NCOIN = 24
  const coins = K3.inst(coinG, coinM, NCOIN)
  coins.frustumCulled = false
  scene.add(coins)
  const NFLY = 10
  const coinFlyIM = K3.inst(coinG, coinM, NFLY)
  coinFlyIM.frustumCulled = false
  scene.add(coinFlyIM)
  const coinFly = []
  for (let i = 0; i < NFLY; i++) coinFly.push({ t: 1, from: new T.Vector3(), p: new T.Vector3() })
  let flyNext = 0

  /* ---------- 暗影守护兽：合批后几次绘制，暗红描边 ---------- */
  const beast = new T.Group()
  const shadowM = new T.MeshLambertMaterial({ color: 0x2a2232 })
  shadowM.userData.mc = 'rubber'
  const bodyG = lathe(T, [[0.001, -0.7], [0.32, -0.6], [0.46, -0.2], [0.5, 0.25], [0.4, 0.6], [0.001, 0.75]], { segs: 10, div: 8 })
  bodyG.rotateX(Math.PI / 2)
  bodyG.scale(1, 0.8, 1)
  const torsoB = new T.Group()
  torsoB.position.y = 1.0
  torsoB.add(new T.Mesh(bodyG, shadowM))
  // 背脊骨刺
  const spikeM = new T.MeshPhongMaterial({ color: 0x6a4a3a, shininess: 40 })
  for (let i = 0; i < 4; i++) {
    const sp = new T.Mesh(new T.ConeGeometry(0.07, 0.26, 5), spikeM)
    sp.position.set(0, 0.36, -0.35 + i * 0.22)
    sp.rotation.x = -0.4
    torsoB.add(sp)
  }
  beast.add(torsoB)
  const headB = new T.Group()
  headB.position.set(0, 1.35, 0.75)
  const skullG = lathe(T, [[0.001, -0.3], [0.2, -0.25], [0.28, 0.0], [0.2, 0.25], [0.1, 0.4], [0.001, 0.45]], { segs: 8, div: 6 })
  skullG.rotateX(Math.PI / 2)
  headB.add(new T.Mesh(skullG, shadowM))
  const hornG = tube(T, [[0, 0, 0], [0.1, 0.25, -0.1], [0.05, 0.45, -0.35], [-0.08, 0.5, -0.55]], t => 0.07 * (1 - t) + 0.008, { seg: 6, radial: 5 })
  const hornM = new T.MeshPhongMaterial({ color: 0x7a5a40, shininess: 40 })
  for (const s of [1, -1]) {
    const h = new T.Mesh(hornG, hornM)
    h.position.set(s * 0.16, 0.15, -0.05)
    h.scale.x = s
    headB.add(h)
  }
  // 两只红眼合成一个网格（发光的 Basic 材质）
  const eyes = new T.Mesh(mergeGeos(T, [0.12, -0.12].map(x => new T.SphereGeometry(0.055, 6, 4).translate(x, 0.07, 0.25))), new T.MeshBasicMaterial({ color: 0xff3030 }))
  eyes.userData.live = true
  headB.add(eyes)
  const jaw = new T.Group()
  jaw.position.set(0, -0.12, 0.12)
  const jawG = lathe(T, [[0.001, -0.2], [0.14, -0.15], [0.16, 0.05], [0.001, 0.15]], { segs: 7, div: 5 })
  jawG.rotateX(Math.PI / 2)
  jaw.add(new T.Mesh(jawG, shadowM))
  headB.add(jaw)
  beast.add(headB)
  const legGB = lathe(T, [[0.06, -0.95], [0.1, -0.7], [0.12, -0.3], [0.16, 0], [0.001, 0.1]], { segs: 6, div: 5 })
  const bLegs = []
  for (const [x, z] of [[0.3, 0.45], [-0.3, 0.45], [0.3, -0.45], [-0.3, -0.45]]) {
    const l = new T.Group()
    l.position.set(x, 0.95, z)
    l.add(new T.Mesh(legGB, shadowM))
    beast.add(l)
    bLegs.push(l)
  }
  const tail = new T.Group()
  tail.position.set(0, 1.05, -0.65)
  tail.add(new T.Mesh(tube(T, [[0, 0, 0], [0, 0.2, -0.4], [0, 0.5, -0.7], [0, 0.4, -1.0]], t => 0.09 * (1 - t) + 0.01, { seg: 6, radial: 5 }), shadowM))
  beast.add(tail)
  K3.convert(beast, { tag: 'beast' })
  K3.bake(beast, { outline: 0.022, outlineCol: [0.32, 0.02, 0.06], tag: 'beast', min: 1 })
  const beastGlow = kit.glowSprite(0xff2040, 3.6, 0.5)
  beastGlow.position.y = 1.1
  beast.add(beastGlow)
  beast.scale.setScalar(0.85)
  scene.add(beast)

  /* ---------- 主角：MatCap + 同次绘制描边；帽子衣服已压暗 ---------- */
  const faces = ctx.faces()
  const hero = makeAvatar(T, { role: 'runner', gender: ctx.player().gender, name: ctx.player().name, palette: ctx.palette(), faces, high: false, plateScale: 0.78, lod: 0.42 })
  const HM = hero.materials
  K3.convert(hero.root, {
    tag: 'hero',
    kindOf: mt => (mt === HM.metal || mt === HM.gold ? 'metal' : mt === HM.boot || mt === HM.pants ? 'rubber' : mt === HM.visor ? 'jelly' : 'ceramic')
  })
  K3.bake(hero.root, { outline: 0.011, tag: 'hero', min: 1 })
  scene.add(hero.root)
  const shadow = blobShadow(T, 0.42)
  scene.add(shadow)
  // 冲刺：脚下金色风场光环（加色旋转圆环，一次绘制）
  const ringG = new T.RingGeometry(0.45, 0.85, 28, 1)
  ringG.rotateX(-Math.PI / 2)
  const auraTex = (() => {
    const c = document.createElement('canvas')
    c.width = 128
    c.height = 8
    const x = c.getContext('2d')
    const g = x.createLinearGradient(0, 0, 128, 0)
    for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, i % 2 ? 'rgba(255,220,90,.95)' : 'rgba(255,170,40,.1)')
    x.fillStyle = g
    x.fillRect(0, 0, 128, 8)
    const t = new T.CanvasTexture(c)
    t.wrapS = T.RepeatWrapping
    return t
  })()
  const aura = new T.Mesh(ringG, new T.MeshBasicMaterial({ map: auraTex, color: 0xffd24a, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }))
  aura.renderOrder = 22
  aura.visible = false
  scene.add(aura)
  const streaks = K3.streaks(24)
  scene.add(streaks.obj)

  /* ---------- 每帧摆放 ---------- */
  function placeWorld(D, t) {
    const lo = D - WIN_LO
    const hi = D + WIN_HI
    // 石板 + 路肩
    let n = 0
    let nc = 0
    for (const tl of model.tiles) {
      if (tl.d < lo - 2 || tl.d > hi) continue
      if (n < NS) {
        eY.set(0, tl.th, tl.rz)
        q.setFromEuler(eY)
        v3.set(tl.x, tl.y, tl.z)
        sc3.set(1, 1, tl.len)
        mtx.compose(v3, q, sc3)
        slabs.setMatrixAt(n, mtx)
        const c = SLAB_COL[tl.st]
        slabs.setColorAt(n, colr.setRGB(c[0] * tl.k, c[1] * tl.k, c[2] * tl.k))
        n++
      }
      for (const s of [1, -1]) {
        if (nc >= NC) break
        v4.set(tl.x - Math.cos(tl.th) * s * 1.98, -0.12, tl.z + Math.sin(tl.th) * s * 1.98)
        place(curbs, nc, v4.x, v4.y, v4.z, tl.th, 1, 0.9 + ((tl.d * 7.3 + s * 0.37) % 1) * 0.35, tl.len * 0.92)
        const c = SLAB_COL[tl.st]
        curbs.setColorAt(nc++, colr.setRGB(c[0] * 0.9, c[1] * 0.9, c[2] * 0.9))
      }
    }
    slabs.count = n
    curbs.count = nc
    done(slabs)
    done(curbs)
    // 桥墩：每 7 米一根（缺口、转角处不放）
    let k = 0
    for (let d = Math.ceil(lo / 7) * 7; d < hi && k < 9; d += 7) {
      if (model.nearCorner(d, 2.4) || model.gaps.some(g => Math.abs(g - d) < 2.5) || d > model.F) continue
      P(d, 0, 0, v4)
      place(piers, k++, v4.x, 0, v4.z, 0, 1)
    }
    piers.count = k
    done(piers)
    // 装饰
    const cnt = { trunk: 0, crown: 0, totem: 0, column: 0, bowl: 0, flame: 0, statue: 0, pad: 0 }
    const put = (key, x, y, z, ry, s, sy) => {
      if (cnt[key] >= CAP[key]) return false
      place(DEC[key], cnt[key]++, x, y, z, ry, s, sy)
      return true
    }
    for (const dc of decorList) {
      if (dc.d < lo || dc.d > hi) continue
      P(dc.d, dc.side * dc.off, 0, v4)
      const face = tmpP.th + (dc.side > 0 ? -Math.PI / 2 : Math.PI / 2)
      if (dc.type === 'tree') {
        if (put('trunk', v4.x, 0, v4.z, dc.rot, dc.s)) put('crown', v4.x, 0, v4.z, dc.rot, dc.s)
        continue
      }
      const free = dc.type === 'brazier' ? cnt.bowl < CAP.bowl : cnt[dc.type] < CAP[dc.type]
      if (!free || !put('pad', v4.x, 0.05, v4.z, tmpP.th, 1)) continue
      if (dc.type === 'brazier') {
        put('bowl', v4.x, 0.05, v4.z, 0, dc.s)
        const fk = 1 + Math.sin(t * 13 + dc.d) * 0.12 + Math.sin(t * 29 + dc.d) * 0.06
        put('flame', v4.x, 0.05 + 0.74 * dc.s, v4.z, t * 0.5, dc.s, dc.s * fk)
      } else put(dc.type, v4.x, 0.05, v4.z, dc.type === 'column' ? dc.rot : face, dc.s)
    }
    for (const key in DEC) {
      DEC[key].count = cnt[key]
      done(DEC[key])
    }
    // 拱门
    k = 0
    for (const ad of archList) {
      if (ad < lo || ad > hi || k >= 3) continue
      P(ad, 0, -0.1, v4)
      place(arches, k++, v4.x, -0.1, v4.z, tmpP.th, 1)
    }
    arches.count = k
    done(arches)
    for (const c of cornerObjs) c.g.visible = c.d > lo - 6 && c.d < hi + 8
    // 障碍
    const ou = {}
    for (const kk in obsPools) ou[kk] = 0
    for (const o of model.obs) {
      if (o.d < lo || o.d > hi) continue
      const key = o.v === 'gate' ? 'gate' + o.st : o.v
      const pool = obsPools[key]
      if (!pool || ou[key] >= pool.length) continue
      const ob = pool[ou[key]++]
      P(o.d, 0, 0, ob.position)
      ob.rotation.y = tmpP.th
      ob.visible = true
    }
    for (const kk in obsPools) for (let i = ou[kk]; i < obsPools[kk].length; i++) obsPools[kk][i].visible = false
    for (const f of flameObjs) f.scale.y = 1 + Math.sin(t * 13 + f.id) * 0.12 + Math.sin(t * 29 + f.id) * 0.06
    // 金币
    n = 0
    for (const c of model.coinList) {
      if (c.taken || c.gone || c.d < D - 2) continue
      if (c.d > D + 30 || n >= NCOIN) break
      P(c.d, c.x, c.h + Math.sin(t * 3 + c.d) * 0.06, v4)
      place(coins, n++, v4.x, v4.y, v4.z, t * 3 + c.d * 0.7, 1)
    }
    coins.count = n
    done(coins)
    // 近处崖壁：沿路固定
    k = 0
    for (const c of nearList) {
      if (c.d < lo - 6 || c.d > hi + 10 || k >= 8) continue
      P(c.d, c.side * c.off, 0, v4)
      place(nearCl, k++, v4.x, c.h, v4.z, c.rot, c.s)
    }
    nearCl.count = k
    done(nearCl)
  }

  /* ---------- 镜头 ---------- */
  const heroPos = new T.Vector3()
  let camTh = 0
  const camPos = new T.Vector3()
  const camLook = new T.Vector3()
  let camInit = false
  let shake = 0
  let fovKick = 0
  let turnFx = 0
  let sprintK = 0
  let hitFlash = 0

  const OK_TXT = { jump: '完美起跳', slide: '完美滑铲' }
  const hud = runnerHud(stage.renderer ? stage.renderer.domElement.parentElement : null)
  const CONF = [[1, 0.82, 0.3], [1, 0.45, 0.62], [0.45, 0.8, 1], [0.5, 1, 0.6]]
  function consume() {
    for (const e of model.ev) {
      if (e.k === 'coin') {
        const f = coinFly[flyNext]
        flyNext = (flyNext + 1) % NFLY
        P(e.c.d, e.c.x, e.c.h, f.from)
        f.t = 0
        B.add.burst(f.from.x, f.from.y, f.from.z, [1, 0.85, 0.3], e.magnet ? 5 : 3, 1.4, 0.07, 0.3, 0)
      } else if (e.k === 'miss') {
        // 敲错：踉跄、红边、守护兽扑近咆哮
        shake = 0.12
        hitFlash = 1
        hud.miss()
        ctx.floatText('需退格改对', ...scr(1.75), 'bad')
        B.norm.burst(heroPos.x, heroPos.y + 0.1, heroPos.z, [0.6, 0.55, 0.5], 10, 1.6, 0.12, 0.6, -6)
      } else if (e.k === 'jump' || e.k === 'slide' || e.k === 'turn' || e.k === 'run') {
        if (e.k === 'jump') B.norm.burst(heroPos.x, heroPos.y + 0.05, heroPos.z, [0.75, 0.68, 0.55], 8, 1.4, 0.16, 0.6, -2)
        else if (e.k === 'slide') for (let i = 0; i < 14; i++) B.add.emit({ x: heroPos.x + rnd(-0.2, 0.2), y: heroPos.y + 0.05, z: heroPos.z + rnd(-0.2, 0.2), vx: rnd(-1.5, 1.5), vy: rnd(0.5, 1.8), vz: rnd(-1.5, 1.5), color: [1, 0.7, 0.3], s: 0.06, life: 0.4, g: -6 })
        else if (e.k === 'turn') {
          // 90° 甩尾：扬尘 + 金币喷泉 + 彩带
          turnFx = 1
          fovKick = 4
          for (let i = 0; i < 16; i++) B.norm.emit({ x: heroPos.x + rnd(-0.3, 0.3), y: 0.05, z: heroPos.z + rnd(-0.3, 0.3), vx: rnd(-2, 2), vy: rnd(0.3, 1.2), vz: rnd(-2, 2), color: [0.8, 0.72, 0.58], s: 0.2, life: 0.6, grow: 0.5, a: 0.7 })
          for (let i = 0; i < 46; i++) B.add.emit({ x: heroPos.x + rnd(-1.2, 1.2), y: heroPos.y + 2 + rnd(0, 1), z: heroPos.z + rnd(-1.2, 1.2), vx: rnd(-1.6, 1.6), vy: rnd(0.5, 2.5), vz: rnd(-1.6, 1.6), color: CONF[i % 4], s: 0.09, life: 1.4, g: -3.5, drag: 1 })
          for (let i = 0; i < 5; i++) {
            const f = coinFly[flyNext]
            flyNext = (flyNext + 1) % NFLY
            f.from.set(heroPos.x + rnd(-1, 1), 2.2 + rnd(0, 0.6), heroPos.z + rnd(-1, 1))
            f.t = -i * 0.08
          }
        }
        if (e.k !== 'run') {
          B.add.burst(heroPos.x, heroPos.y + 0.9, heroPos.z, [1, 0.84, 0.3], 14, 2.2, 0.09, 0.55, -2)
          const txt = e.k === 'turn' ? (e.dir > 0 ? '完美左转' : '完美右转') + '  +' + e.bonus : OK_TXT[e.k]
          ctx.floatText(txt, ...scr(1.9), e.k === 'turn' ? 'big' : 'good')
        }
      } else if (e.k === 'land') {
        B.norm.burst(heroPos.x, heroPos.y + 0.03, heroPos.z, [0.8, 0.72, 0.58], 10, 1.2, 0.18, 0.7, -1)
      } else if (e.k === 'sprint') {
        fovKick = 7
        B.add.burst(heroPos.x, heroPos.y + 0.8, heroPos.z, [1, 0.82, 0.3], 30, 3, 0.11, 0.7, -2)
        ctx.floatText(e.lv * 10 + ' 连击加速！', ...scr(2.1), 'big')
      } else if (e.k === 'sprintEnd') {
        ctx.floatText('连击中断，回到普通跑', ...scr(2.0), 'bad')
      } else if (e.k === 'stage') {
        for (let i = 0; i < 60; i++) B.add.emit({ x: heroPos.x + rnd(-2, 2), y: heroPos.y + 2.5 + rnd(0, 1), z: heroPos.z + rnd(-2, 2), vx: rnd(-1.5, 1.5), vy: rnd(0, 2), vz: rnd(-1.5, 1.5), color: CONF[i % 4], s: 0.1, life: 1.8, g: -3, drag: 1 })
      } else if (e.k === 'win') {
        for (let i = 0; i < 120; i++) B.add.emit({ x: heroPos.x + rnd(-3, 3), y: heroPos.y + 3 + rnd(0, 2), z: heroPos.z + rnd(-3, 3), vx: rnd(-2, 2), vy: rnd(0, 3), vz: rnd(-2, 2), color: CONF[i % 3], s: 0.12, life: 2.4, g: -3, drag: 1 })
      }
    }
    model.ev.length = 0
  }
  function scr(h) {
    const v = toScreen(T, camera, v3.copy(heroPos).setY(heroPos.y + h), stage.w, stage.h)
    return [v[0], v[1]]
  }

  return {
    scene,
    camera,
    resize(w, h) {
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      const sc = h / 2 / Math.tan((camera.fov * Math.PI) / 360)
      B.add.setScale(sc)
      B.norm.setScale(sc)
    },
    update(dt, s) {
      const t = model.t
      const D = model.D
      pathAt(legs, D, tmpP)
      const th = tmpP.th
      const jumpH = model.jump > 0 ? Math.sin(model.jump * Math.PI) * 0.9 : 0
      heroPos.set(tmpP.x, 0, tmpP.z)
      const overGap = model.gaps.some(g => Math.abs(g - D) < 1.25)
      consume()
      placeWorld(D, t)
      // 主角
      hero.root.position.copy(heroPos)
      hero.root.rotation.y = th + model.drift * model.driftDir * 0.55
      hero.setFace(model.stagger > 0.3 ? 'hurt' : model.win ? 'happy' : model.sprint ? 'focus' : 'idle')
      hero.apply(model.pose(), dt)
      hero.plate.set(ctx.player().name, model.tier)
      hero.plate.pulse(model.tier ? Math.abs(Math.sin(t * 6)) : 0)
      hitFlash = Math.max(0, hitFlash - dt * 4)
      K3.flash('hero', hitFlash * 0.45, [1, 0.25, 0.25])
      shadow.position.set(heroPos.x, overGap ? -6 : 0.02, heroPos.z)
      shadow.scale.setScalar((1 - jumpH * 0.45) * (overGap ? 0.6 : 1))
      shadow.material.opacity = overGap ? 0.25 : 1
      // 落脚扬尘（只在真的在跑时）
      if (model.walk > 0.5 && model.jump === 0 && Math.random() < 0.22 + model.speedK * 0.15)
        B.norm.emit({ x: heroPos.x + rnd(-0.15, 0.15), y: 0.05, z: heroPos.z + rnd(-0.15, 0.15), vx: -Math.sin(th) * 1.2 + rnd(-0.3, 0.3), vy: rnd(0.2, 0.6), vz: -Math.cos(th) * 1.2 + rnd(-0.3, 0.3), color: [0.78, 0.72, 0.6], s: 0.14, life: 0.5, grow: 0.3, a: 0.6 })
      if (model.slide > 0.1 && model.slide < 0.9)
        B.add.emit({ x: heroPos.x + rnd(-0.2, 0.2), y: 0.06, z: heroPos.z + rnd(-0.2, 0.2), vx: -Math.sin(th) * 3 + rnd(-1, 1), vy: rnd(0.4, 1.6), vz: -Math.cos(th) * 3 + rnd(-1, 1), color: [1, 0.72, 0.3], s: 0.05, life: 0.35, g: -6 })
      // 冲刺：光环、螺旋金风、脚底火花、速度线
      const lv = model.sprint
      sprintK = approach(sprintK, lv ? 1 : 0, lv ? 4 : 2.5, dt)
      aura.position.set(heroPos.x, 0.06 + jumpH * 0.6, heroPos.z)
      aura.rotation.y = t * 4
      aura.material.opacity = sprintK * (0.55 + Math.sin(t * 10) * 0.15)
      aura.visible = sprintK > 0.02
      aura.scale.setScalar(1 + Math.sin(t * 6) * 0.06 + lv * 0.08)
      if (lv && model.walk > 0.3) {
        for (let i = 0; i < 2; i++) {
          const a = t * 9 + i * Math.PI
          B.add.emit({ x: heroPos.x + Math.cos(a) * 0.6, y: 0.2 + ((t * 2.2 + i * 0.5) % 1.4), z: heroPos.z + Math.sin(a) * 0.6, vx: -Math.sin(th) * 2, vy: 0.6, vz: -Math.cos(th) * 2, color: [1, 0.86, 0.35], s: 0.07, life: 0.45 })
        }
        if (model.jump === 0) B.add.emit({ x: heroPos.x + rnd(-0.12, 0.12), y: 0.05, z: heroPos.z + rnd(-0.12, 0.12), vx: -Math.sin(th) * 3 + rnd(-1.2, 1.2), vy: rnd(0.8, 2.2), vz: -Math.cos(th) * 3 + rnd(-1.2, 1.2), color: [1, 0.62, 0.22], s: 0.045, life: 0.3, g: -7 })
      }
      // 飞向主角的金币
      let nf = 0
      for (const f of coinFly) {
        if (f.t >= 1) continue
        f.t += dt / 0.3
        if (f.t < 0 || f.t >= 1) continue
        f.p.lerpVectors(f.from, v3.copy(heroPos).setY(0.8 + jumpH), f.t * f.t)
        place(coinFlyIM, nf++, f.p.x, f.p.y, f.p.z, t * 20, 1 - f.t * 0.7)
      }
      coinFlyIM.count = nf
      done(coinFlyIM)
      // 守护兽：在主角身后，距离 = gap；敲错扑近咆哮
      const gap = model.gap
      const roar = model.roar
      // 离得越近越贴着主角；远了就从画面左下角探出半个身子（不会糊满镜头）
      const bd = D - (1.2 + gap * 7)
      P(Math.max(-8, bd), -0.7 - gap * 1.6, 0, beast.position)
      beast.rotation.y = tmpP.th
      const run = model.walk > 0.3 || model.win
      const gallop = t * (run ? 9 + model.speedK * 4 : 3)
      for (let i = 0; i < 4; i++) bLegs[i].rotation.x = Math.sin(gallop + (i < 2 ? 0 : Math.PI) + (i % 2) * 0.4) * (run ? 0.7 : 0.15)
      torsoB.rotation.x = Math.sin(gallop) * 0.06 - roar * 0.25
      beast.position.y += (run ? Math.abs(Math.sin(gallop)) * 0.12 : 0) + roar * 0.3
      headB.rotation.x = -roar * 0.55 + Math.sin(gallop) * 0.05
      jaw.rotation.x = roar * 0.65
      tail.rotation.x = Math.sin(gallop * 0.5) * 0.3
      const vis = gap < 0.34
      beast.visible = vis && !model.win
      beastGlow.material.opacity = 0.3 + roar * 0.5
      K3.flash('beast', roar * 0.35, [1, 0.1, 0.15])
      if (vis && Math.random() < 0.3) B.norm.emit({ x: beast.position.x + rnd(-0.6, 0.6), y: rnd(0.4, 1.6), z: beast.position.z + rnd(-0.6, 0.6), vy: 0.5, color: [0.15, 0.05, 0.2], s: 0.35, life: 0.9, grow: 0.5, a: 0.5 })
      if (gap < 0.15 && s.running) shake = Math.max(shake, 0.03)
      // 关卡氛围（MatCap 不吃灯光：整体染色跟着天色走）
      const kk = model.win ? 4 : clamp(D / Math.max(1, model.F / 4) - 0.35, 0, 3)
      const c = paletteAt(PAL, kk)
      applyAtmos(B, c)
      K3.setTint(0.55 + c.sc[0] * 0.45, 0.55 + c.sc[1] * 0.45, 0.55 + c.sc[2] * 0.45)
      lava.position.set(heroPos.x, -16, heroPos.z)
      lava.material.opacity = clamp(1 - Math.abs(kk - 2), 0, 1) * 0.55
      lava.visible = lava.material.opacity > 0.01
      for (const mm of mists) {
        mm.position.x = heroPos.x
        mm.position.z = heroPos.z
        mm.material.color.setRGB(Math.min(1, c.fog[0] * 1.1), Math.min(1, c.fog[1] * 1.1), Math.min(1, c.fog[2] * 1.1))
      }
      const ringPlace = (im, list, y) => {
        for (let i = 0; i < list.length; i++) {
          const o = list[i]
          const a = o.ang + th * 0.15
          place(im, i, heroPos.x + Math.cos(a) * o.r, y, heroPos.z + Math.sin(a) * o.r, o.ang, o.s)
        }
        im.count = list.length
        done(im)
      }
      ringPlace(midCl, midList, -6)
      ringPlace(farCl, farList, -10)
      // 镜头：越肩追尾；直角转弯时镜头跟着绕过去 90°；通关后转到侧面看祭坛
      let dth = th + (model.win ? (Math.PI / 2) * 0.85 : 0) - camTh
      while (dth > Math.PI) dth -= TAU
      while (dth < -Math.PI) dth += TAU
      camTh += dth * (1 - Math.exp(-dt * 4.5))
      const fx = Math.sin(camTh)
      const fz = Math.cos(camTh)
      const back = 4.4 - sprintK * 0.35 + (model.win ? 1.2 : 0)
      const camY = 2.75 + (model.win ? 0.6 : 0) + jumpH * 0.35
      if (!camInit) {
        camPos.set(0, camY, 0)
        camInit = true
      }
      camPos.y = approach(camPos.y, camY, 5, dt)
      camPos.x = heroPos.x - fx * back
      camPos.z = heroPos.z - fz * back
      camLook.set(heroPos.x + fx * 3.4, 0.9 + jumpH * 0.5, heroPos.z + fz * 3.4)
      shake = Math.max(0, shake - dt * 0.4)
      camera.position.copy(camPos)
      if (shake > 0) camera.position.add(v3.set(rnd(-1, 1) * shake, rnd(-1, 1) * shake, rnd(-1, 1) * shake))
      camera.lookAt(camLook)
      turnFx = Math.max(0, turnFx - dt * 1.5)
      fovKick = approach(fovKick, 0, 2.5, dt)
      // 冲刺视野加宽 6°
      const fov = 60 + model.speedK * 3 + sprintK * 6 + fovKick + turnFx * 4
      if (Math.abs(camera.fov - fov) > 0.01) {
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
      B.sky.position.copy(camera.position)
      // 指令条 + 前方触发点上空的铭牌
      const info = s.running ? bandInfo(model, s) : null
      hud.band(info, stage.w)
      if (info && !info.done) {
        const ch = info.c
        const d = ch.kind === 'run' ? ch.e : ch.ob
        const h = ch.kind === 'slide' ? 2.35 : ch.kind === 'turn' ? 3.0 : 2.1
        P(d, 0, h, v3)
        camera.updateMatrixWorld()
        const sp = v3.project(camera)
        if (sp.z < 1 && sp.z > -1 && d - D < 30) hud.plate(info, ((sp.x + 1) / 2) * stage.w, ((1 - sp.y) / 2) * stage.h, 1.15 - (d - D) / 40, stage.w, stage.h)
        else hud.plate(null)
      } else hud.plate(null)
      // 速度线：冲刺时满屏，普通快跑时零星
      const rate = lv ? 0.9 : model.speedK > 1 && model.walk > 0.5 ? 0.25 : 0
      if (Math.random() < rate)
        streaks.emit(heroPos.x + rnd(-2.4, 2.4) + fx * 3, rnd(0.3, 2.4), heroPos.z + rnd(-2.4, 2.4) + fz * 3, camTh, rnd(0.7, 1.4), 0.3, lv ? [1, 0.9, 0.55] : [1, 1, 1])
      streaks.update(dt, -fx * 16, -fz * 16)
      B.add.update(dt)
      B.norm.update(dt)
    },
    dispose() {
      hud.dispose()
      K3.dispose()
      mistTex.dispose()
      auraTex.dispose()
      brick.map.dispose()
      brick.bump.dispose()
    }
  }
}
