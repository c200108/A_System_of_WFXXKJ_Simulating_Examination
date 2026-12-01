/**
 * 极速赛道 2D 兜底版（WebGL 一个上下文都建不起来时用）：经典 OutRun 式「分段投影」伪 3D 追尾赛道。
 *
 * 赛道是一圈 640 段（每段 1 米），每段带弯道曲率和高度：
 *   从镜头所在的段往前逐段累加横向偏移（x += dx; dx += 曲率）→ 左右真实弯道；
 *   每段的高度按两组正弦叠加 → 上下起伏坡道；再按「离镜头深度 z」做透视投影。
 * 画面元素：红白立体路肩（带侧面厚度）、白边线、中心虚线、草地明暗条、远景全景（track_sky_pano）、
 *   远山、路边分层树林、广告牌、看台（观众随连击跳）、路灯（夜赛亮）、关卡拱门、目标车、学生的车、氮气、速度线。
 *
 * 铁律：
 *   1. 所有东西（每一段路面、树、看台、广告牌、拱门、两辆车）都按深度 z 进 zQueue，从远到近画，不会前后反转穿模。
 *   2. 两辆车的横向位置锁死在路肩内侧安全宽度里（车半宽 + 余量），怎么晃都压不出路肩。
 *   3. 目标车在左边相邻车道前后跑；车顶标签跟车体在同一深度层一起画。
 *      目标车到了镜头后面、跑出视野、或者车身 / 标签有任何一点会被画面边缘裁到，就整车隐藏，
 *      改在画面边缘显示完整的浮标徽章「领先目标车 +18m」「落后目标车 -6m」（徽章自己也限制在画面内）。
 * 和打字的对应、关卡、氮气、拱门位置都读 raceModel，和 3D 版完全一致。
 */
import { clamp, lerp, rnd, TAU, approach, spring, roundRect, flamePath, starPath, mixColor, rgbHex } from './util'
import { assetCanvas, assetImage } from './assets'

const SEGL = 1 // 每段长度（米，和 3D 世界单位一致）
const N = 640 // 一圈多少段
const HALF = 2.3 // 路面半宽（和 3D 一样）
const LANE = 0.95 // 车道中心离路中线
const KART_HALF = 0.66 // 卡丁车半宽（含轮胎、尾翼）
const SAFE = HALF - KART_HALF - 0.12 // 车中心横向最远能到哪（路肩内侧再留 0.12 米）
const BACK = 4.6 // 镜头在学生的车身后多远
const CAMH = 1.75 // 镜头离路面高度
const DRAW = 120 // 往前画多少段
const BASE_V = 11 // 和 race.js 一致：目标速度时每秒开多远

// 四关 + 通关：天空顶、天空底、亮草、暗草、路面、远山
const PALS = [
  { top: [0.3, 0.6, 1], bot: [0.85, 0.94, 1], gl: [0.42, 0.72, 0.36], gd: [0.36, 0.64, 0.31], road: [0.36, 0.38, 0.44], hill: [0.45, 0.62, 0.5], neon: 0 },
  { top: [0.25, 0.55, 1], bot: [0.9, 0.96, 1], gl: [0.44, 0.74, 0.37], gd: [0.38, 0.66, 0.32], road: [0.36, 0.38, 0.44], hill: [0.42, 0.6, 0.52], neon: 0 },
  { top: [0.36, 0.28, 0.58], bot: [1, 0.7, 0.45], gl: [0.46, 0.54, 0.32], gd: [0.4, 0.47, 0.28], road: [0.38, 0.34, 0.38], hill: [0.5, 0.32, 0.42], neon: 0.35 },
  { top: [0.03, 0.03, 0.12], bot: [0.25, 0.1, 0.35], gl: [0.12, 0.2, 0.17], gd: [0.09, 0.16, 0.14], road: [0.17, 0.17, 0.24], hill: [0.12, 0.08, 0.25], neon: 1 },
  { top: [0.05, 0.05, 0.18], bot: [0.45, 0.2, 0.45], gl: [0.14, 0.22, 0.19], gd: [0.11, 0.18, 0.16], road: [0.2, 0.18, 0.26], hill: [0.2, 0.1, 0.3], neon: 1 }
]
const ADS = ['打字冠军赛', '手指别离开键位', '保持节奏', '加油！', '目标速度 60', '连击冲刺']

/* ---------- 赛道：弯道分段（缓入 → 保持 → 缓出）+ 正弦起伏 ---------- */
function buildTrack() {
  const segs = []
  const ease = (a, b, t) => a + (b - a) * (t * t * (3 - 2 * t))
  const add = (enter, hold, leave, curve) => {
    for (let i = 0; i < enter; i++) segs.push({ curve: ease(0, curve, i / enter) })
    for (let i = 0; i < hold; i++) segs.push({ curve })
    for (let i = 0; i < leave; i++) segs.push({ curve: ease(curve, 0, i / leave) })
  }
  add(0, 40, 0, 0)
  add(20, 50, 20, 0.011)
  add(0, 24, 0, 0)
  add(25, 45, 25, -0.014)
  add(15, 22, 15, 0.009)
  add(15, 22, 15, -0.009)
  add(0, 34, 0, 0)
  add(20, 70, 20, -0.01)
  add(0, 26, 0, 0)
  add(25, 40, 25, 0.015)
  while (segs.length < N) segs.push({ curve: 0 })
  segs.length = N
  for (let i = 0; i < N; i++) {
    const u = i / N
    segs[i].y = 1.4 * Math.sin(TAU * 3 * u) + 0.7 * Math.sin(TAU * 5 * u + 1.1)
    segs[i].i = i
    segs[i].sprites = []
  }
  // 路边布景（确定性随机，每次都一样）
  let sd = 12345
  const R = () => ((sd = (sd * 16807) % 2147483647) / 2147483647)
  const stands = [12, 222, 430]
  const nearStand = i => stands.some(s => Math.abs(i - s) < 14)
  for (const s of stands) segs[s].sprites.push({ k: 'stand', x: s === 222 ? -(HALF + 5.2) : HALF + 5.2, seed: s })
  for (let i = 0; i < N; i++) {
    const sp = segs[i].sprites
    if (i % 56 === 30 && !nearStand(i)) sp.push({ k: 'ad', x: (i / 56) % 2 ? HALF + 2.4 : -(HALF + 2.4), text: ADS[((i / 56) | 0) % ADS.length] })
    else if (i % 24 === 6 && !nearStand(i)) sp.push({ k: 'lamp', x: (i / 24) % 2 ? HALF + 1.3 : -(HALF + 1.3) })
    if (i % 3 === 0 && R() < 0.8) {
      const side = R() < 0.5 ? -1 : 1
      if (nearStand(i) && side * (i === 222 ? -1 : 1) > 0) continue
      const far = R() < 0.4
      sp.push({ k: R() < 0.5 ? 'pine' : 'tree', x: side * (HALF + (far ? 6 + R() * 8 : 2.3 + R() * 3)), s: 0.8 + R() * 0.6, c: R() })
    }
  }
  return segs
}

/** h = { P 粒子, Q 深度队列, panoBand, sky, fl 飘字, shake(v) } */
export function race2D(x, cv, model, ctx, h) {
  const P = h.P
  const Q = h.Q
  const segs = buildTrack()
  const seg = i => segs[((i % N) + N) % N]
  let W = 1
  let H = 1
  let hor = 0
  let K = 1
  let skyX = 0
  let wheelA = 0
  let steer = 0
  const pony = { x: 0, v: 0 }
  // 每帧：镜头前每一段的近边 / 远边（横向偏移、高度、深度）
  const rec = []
  for (let n = 0; n <= DRAW + 1; n++) rec.push({ i: 0, z1: 0, z2: 0, x1: 0, x2: 0, y1: 0, y2: 0 })
  const cam = { x: 0, y: 0, z: 0, pct: 0 }
  const scr = [0, 0, 0]
  /** 投影：世界 (x 横向, y 高度, zc 离镜头深度) → [屏幕 x, 屏幕 y, 比例] */
  function proj(wx, wy, zc, o) {
    const s = K / zc
    o[0] = W / 2 + (wx - cam.x) * s
    o[1] = hor + (cam.y - wy) * s
    o[2] = s
    return o
  }
  /** 深度 zc 处赛道中线的横向偏移和高度（在相邻两段之间插值） */
  const at = { x: 0, y: 0 }
  function trackAt(zc) {
    const f = (zc + cam.pct * SEGL) / SEGL
    const n = clamp(Math.floor(f), 0, DRAW)
    const k = clamp(f - n, 0, 1)
    const r = rec[n]
    at.x = lerp(r.x1, r.x2, k)
    at.y = lerp(r.y1, r.y2, k)
    return at
  }

  /* ---------- 路面一段：草地条 → 立体路肩（顶面 + 侧面厚度）→ 沥青（素材表贴图）→ 白边线 → 中心虚线 ---------- */
  let pat = null
  let patImg = null
  const mtx = typeof DOMMatrix === 'function' ? new DOMMatrix() : null
  function asphalt() {
    const img = assetCanvas('track_asphalt_tile')
    if (img !== patImg) {
      patImg = img
      try {
        pat = x.createPattern(img, 'repeat')
        if (!(pat && typeof pat.setTransform === 'function' && mtx)) pat = null
      } catch (e) {
        pat = null
      }
    }
    return pat
  }
  function poly(a, b, c, d, e, f, g, hh) {
    x.beginPath()
    x.moveTo(a, b)
    x.lineTo(c, d)
    x.lineTo(e, f)
    x.lineTo(g, hh)
    x.closePath()
    x.fill()
  }
  function drawSeg(r, C, A, B) {
    const [X1, Y1, s1] = A
    const [X2, Y2, s2] = B
    if (Y1 <= Y2 - 0.5) return // 背对镜头（下坡被坡顶挡住的那面）
    const fog = clamp(r.z1 / (DRAW * SEGL), 0, 1)
    const fogC = C.bot
    const i = r.i
    const W1 = HALF * s1
    const W2 = HALF * s2
    // 草地：整条横带，明暗交替
    x.fillStyle = rgbHex(mixColor((i >> 2) & 1 ? C.gl : C.gd, fogC, fog * 0.85))
    x.fillRect(0, Y2, W, Y1 - Y2 + 1)
    // 路肩：红白相间，往外 0.45 米；外沿往下有一道侧面（立体厚度）
    const R1 = 0.45 * s1
    const R2 = 0.45 * s2
    const lip1 = 0.1 * s1
    const lip2 = 0.1 * s2
    const red = (i >> 1) & 1
    x.fillStyle = rgbHex(mixColor(red ? [0.58, 0.12, 0.14] : [0.62, 0.62, 0.66], fogC, fog * 0.85))
    poly(X1 - W1 - R1, Y1, X1 - W1 - R1, Y1 + lip1, X2 - W2 - R2, Y2 + lip2, X2 - W2 - R2, Y2)
    poly(X1 + W1 + R1, Y1, X1 + W1 + R1, Y1 + lip1, X2 + W2 + R2, Y2 + lip2, X2 + W2 + R2, Y2)
    x.fillStyle = rgbHex(mixColor(red ? [0.91, 0.2, 0.23] : [0.97, 0.97, 0.98], fogC, fog * 0.85))
    poly(X1 - W1 - R1, Y1, X1 - W1, Y1, X2 - W2, Y2, X2 - W2 - R2, Y2)
    poly(X1 + W1, Y1, X1 + W1 + R1, Y1, X2 + W2 + R2, Y2, X2 + W2, Y2)
    // 沥青：近处贴 track_asphalt_tile（每 4 段一张），远处纯色
    x.beginPath()
    x.moveTo(X1 - W1, Y1)
    x.lineTo(X1 + W1, Y1)
    x.lineTo(X2 + W2, Y2)
    x.lineTo(X2 - W2, Y2)
    x.closePath()
    const p = r.z1 < 40 ? asphalt() : null
    if (p) {
      const iw = patImg.width
      const ih = patImg.height / 4
      const v0 = (i % 4) * ih
      mtx.a = (2 * W1) / iw
      mtx.b = 0
      mtx.c = (X2 - W2 - (X1 - W1)) / ih
      mtx.d = (Y2 - Y1) / ih
      mtx.e = X1 - W1 - mtx.c * v0
      mtx.f = Y1 - mtx.d * v0
      p.setTransform(mtx)
      x.fillStyle = p
      x.fill()
      x.fillStyle = `rgba(${(C.road[0] * 255) | 0},${(C.road[1] * 255) | 0},${(C.road[2] * 255) | 0},${0.25 + fog * 0.3})`
      x.fill()
      if (fog > 0.05) {
        x.fillStyle = `rgba(${(fogC[0] * 255) | 0},${(fogC[1] * 255) | 0},${(fogC[2] * 255) | 0},${fog * 0.85})`
        x.fill()
      }
    } else {
      x.fillStyle = rgbHex(mixColor(C.road.map(v => v * ((i >> 2) & 1 ? 1 : 0.94)), fogC, fog * 0.85))
      x.fill()
    }
    // 白边线
    x.fillStyle = rgbHex(mixColor([0.95, 0.95, 0.95], fogC, fog * 0.85))
    const e1 = 0.08 * s1
    const e2 = 0.08 * s2
    poly(X1 - W1 + e1 * 0.5, Y1, X1 - W1 + e1 * 1.5, Y1, X2 - W2 + e2 * 1.5, Y2, X2 - W2 + e2 * 0.5, Y2)
    poly(X1 + W1 - e1 * 1.5, Y1, X1 + W1 - e1 * 0.5, Y1, X2 + W2 - e2 * 0.5, Y2, X2 + W2 - e2 * 1.5, Y2)
    // 中心虚线（两车道分界）
    if ((i >> 1) & 1) {
      const c1 = 0.06 * s1
      const c2 = 0.06 * s2
      poly(X1 - c1, Y1, X1 + c1, Y1, X2 + c2, Y2, X2 - c2, Y2)
    }
    // 夜赛：路肩内沿霓虹
    if (C.neon > 0.02 && r.z1 < 70) {
      x.save()
      x.globalCompositeOperation = 'lighter'
      x.globalAlpha = C.neon * 0.7 * (1 - fog)
      x.fillStyle = '#22e5ff'
      poly(X1 - W1 - R1 * 0.2, Y1, X1 - W1, Y1, X2 - W2, Y2, X2 - W2 - R2 * 0.2, Y2)
      x.fillStyle = '#ff3fd2'
      poly(X1 + W1, Y1, X1 + W1 + R1 * 0.2, Y1, X2 + W2 + R2 * 0.2, Y2, X2 + W2, Y2)
      x.restore()
    }
  }

  /* ---------- 路边布景（都是立着的板，朝向镜头） ---------- */
  function fogA(zc) {
    return 1 - clamp((zc / (DRAW * SEGL) - 0.55) / 0.45, 0, 1)
  }
  function drawTree(sp, X, Y, s, zc) {
    x.globalAlpha = fogA(zc)
    const u = s * sp.s
    if (sp.k === 'pine') {
      x.fillStyle = '#5a3d27'
      x.fillRect(X - u * 0.12, Y - u * 0.7, u * 0.24, u * 0.7)
      const tones = ['#1f6b45', '#27804f', '#2f915a']
      for (let k = 0; k < 3; k++) {
        const by = Y - u * (0.5 + k * 0.9)
        const w = u * (1.0 - k * 0.22)
        x.fillStyle = tones[k]
        x.beginPath()
        x.moveTo(X - w, by)
        x.lineTo(X, by - u * 1.5)
        x.lineTo(X + w, by)
        x.closePath()
        x.fill()
        x.fillStyle = 'rgba(255,255,255,.12)'
        x.beginPath()
        x.moveTo(X - w * 0.6, by - u * 0.1)
        x.lineTo(X, by - u * 1.45)
        x.lineTo(X - w * 0.1, by - u * 0.1)
        x.closePath()
        x.fill()
      }
    } else {
      x.fillStyle = '#6b4a30'
      x.fillRect(X - u * 0.14, Y - u * 1.2, u * 0.28, u * 1.2)
      const g = x.createRadialGradient(X - u * 0.4, Y - u * 2.5, u * 0.2, X, Y - u * 2.1, u * 1.4)
      g.addColorStop(0, sp.c > 0.5 ? '#8fd46a' : '#7cc95e')
      g.addColorStop(1, sp.c > 0.5 ? '#2f7a3e' : '#3b8a3a')
      x.fillStyle = g
      x.beginPath()
      x.arc(X, Y - u * 2.1, u * 1.05, 0, TAU)
      x.arc(X - u * 0.7, Y - u * 1.6, u * 0.7, 0, TAU)
      x.arc(X + u * 0.7, Y - u * 1.65, u * 0.75, 0, TAU)
      x.fill()
    }
    x.globalAlpha = 1
  }
  function drawAd(sp, X, Y, s, zc) {
    x.globalAlpha = fogA(zc)
    const bw = 3.2 * s
    const bh = 1.5 * s
    const top = Y - 2.9 * s
    x.fillStyle = '#7d8494'
    x.fillRect(X - bw * 0.36, top + bh, s * 0.14, Y - top - bh)
    x.fillRect(X + bw * 0.36 - s * 0.14, top + bh, s * 0.14, Y - top - bh)
    const g = x.createLinearGradient(0, top, 0, top + bh)
    g.addColorStop(0, '#ff8a3d')
    g.addColorStop(1, '#ff3f6e')
    x.fillStyle = '#22273a'
    roundRect(x, X - bw / 2 - s * 0.08, top - s * 0.08, bw + s * 0.16, bh + s * 0.16, s * 0.12)
    x.fill()
    x.fillStyle = g
    x.fillRect(X - bw / 2, top, bw, bh)
    x.fillStyle = 'rgba(255,255,255,.18)'
    x.fillRect(X - bw / 2, top, bw, bh * 0.3)
    const fs = Math.round(bh * 0.42)
    if (fs >= 7) {
      x.fillStyle = '#fff'
      x.font = `900 ${fs}px "Microsoft YaHei",sans-serif`
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.fillText(sp.text, X, top + bh * 0.54, bw * 0.92)
    }
    x.globalAlpha = 1
  }
  function drawLamp(sp, X, Y, s, zc, night) {
    x.globalAlpha = fogA(zc)
    x.fillStyle = '#60646e'
    x.fillRect(X - s * 0.06, Y - s * 3.4, s * 0.12, s * 3.4)
    const dir = sp.x > 0 ? -1 : 1
    x.fillRect(X, Y - s * 3.4, dir * s * 0.7, s * 0.1)
    x.fillStyle = night > 0.3 ? '#fff3c4' : '#9aa1b0'
    x.beginPath()
    x.ellipse(X + dir * s * 0.7, Y - s * 3.3, s * 0.22, s * 0.09, 0, 0, TAU)
    x.fill()
    x.globalAlpha = 1
    if (night > 0.3) {
      x.save()
      x.globalCompositeOperation = 'lighter'
      const r = s * 2
      const g = x.createRadialGradient(X + dir * s * 0.7, Y - s * 3.2, 0, X + dir * s * 0.7, Y - s * 3.2, r)
      g.addColorStop(0, `rgba(255,226,160,${0.5 * night})`)
      g.addColorStop(1, 'rgba(255,226,160,0)')
      x.fillStyle = g
      x.fillRect(X + dir * s * 0.7 - r, Y - s * 3.2 - r, r * 2, r * 2)
      x.restore()
    }
  }
  const CROWD = ['#ff5d5d', '#4f8cff', '#ffd23f', '#3ad29f', '#a26bff', '#ff8a3d', '#ffffff']
  function drawStand(sp, X, Y, s, zc) {
    x.globalAlpha = fogA(zc)
    const w = 9 * s
    // 三层台阶
    for (let k = 0; k < 3; k++) {
      x.fillStyle = k % 2 ? '#aeb6c6' : '#c4cbd8'
      x.fillRect(X - w / 2, Y - s * (0.6 + k * 0.6), w, s * 0.6)
    }
    // 观众：连击越高跳得越欢
    const cheer = model.crowd
    for (let k = 0; k < 3; k++) {
      const rowY = Y - s * (0.6 + k * 0.6)
      for (let j = 0; j < 14; j++) {
        const ph = (sp.seed + j * 7 + k * 13) % 10
        const hop = cheer > 0.05 ? Math.max(0, Math.sin(model.t * (8 + (ph % 3)) + ph)) * 0.35 * cheer : Math.sin(model.t * 2 + ph) * 0.02
        const cx = X - w / 2 + (j + 0.5 + (k % 2) * 0.3) * (w / 14.4)
        const cy = rowY - hop * s
        x.fillStyle = CROWD[(j + k * 3 + sp.seed) % CROWD.length]
        roundRect(x, cx - s * 0.17, cy - s * 0.45, s * 0.34, s * 0.42, s * 0.12)
        x.fill()
        x.fillStyle = '#ffdcc2'
        x.beginPath()
        x.arc(cx, cy - s * 0.58, s * 0.13, 0, TAU)
        x.fill()
        if (cheer > 0.4 && (j + k) % 3 === 0) {
          x.strokeStyle = '#ffdcc2'
          x.lineWidth = Math.max(1, s * 0.07)
          x.beginPath()
          x.moveTo(cx - s * 0.15, cy - s * 0.4)
          x.lineTo(cx - s * 0.25, cy - s * 0.8)
          x.moveTo(cx + s * 0.15, cy - s * 0.4)
          x.lineTo(cx + s * 0.25, cy - s * 0.8)
          x.stroke()
        }
      }
    }
    // 立柱 + 红顶棚
    x.fillStyle = '#c4cbd8'
    x.fillRect(X - w / 2 + s * 0.1, Y - s * 3.9, s * 0.16, s * 3.9)
    x.fillRect(X + w / 2 - s * 0.26, Y - s * 3.9, s * 0.16, s * 3.9)
    x.fillStyle = '#e8343a'
    x.beginPath()
    x.moveTo(X - w / 2 - s * 0.3, Y - s * 3.8)
    x.lineTo(X + w / 2 + s * 0.3, Y - s * 3.8)
    x.lineTo(X + w / 2, Y - s * 4.3)
    x.lineTo(X - w / 2, Y - s * 4.3)
    x.closePath()
    x.fill()
    x.fillStyle = 'rgba(255,255,255,.25)'
    x.fillRect(X - w / 2, Y - s * 4.3, w, s * 0.12)
    x.globalAlpha = 1
  }
  function drawArch(i, Xc, Y, s, passed) {
    const L = Xc - (HALF + 0.7) * s
    const Rr = Xc + (HALF + 0.7) * s
    const top = Y - 4 * s
    x.fillStyle = '#f2f2f2'
    x.fillRect(L - s * 0.18, top, s * 0.36, Y - top)
    x.fillRect(Rr - s * 0.18, top, s * 0.36, Y - top)
    const bh = s * 0.75
    if (i === 3) {
      const n = 16
      const cw = (Rr - L) / n
      for (let k = 0; k < n; k++)
        for (let j = 0; j < 2; j++) {
          x.fillStyle = (k + j) % 2 ? '#111' : '#fff'
          x.fillRect(L + k * cw, top + (j * bh) / 2, cw + 0.5, bh / 2 + 0.5)
        }
    } else {
      const g = x.createLinearGradient(L, 0, Rr, 0)
      g.addColorStop(0, '#ff8a3d')
      g.addColorStop(1, '#ff3f6e')
      x.fillStyle = g
      x.fillRect(L, top, Rr - L, bh)
    }
    if (passed) {
      x.fillStyle = 'rgba(255,210,63,.35)'
      x.fillRect(L, top, Rr - L, bh)
    }
    const fs = Math.round(bh * 0.62)
    if (fs >= 7) {
      x.fillStyle = '#fff'
      x.strokeStyle = 'rgba(0,0,0,.55)'
      x.lineWidth = Math.max(2, fs * 0.16)
      x.font = `900 ${fs}px "Microsoft YaHei",sans-serif`
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      const t = i < 3 ? `第 ${i + 1} 关` : '终 点'
      x.strokeText(t, Xc, top + bh / 2 + 1)
      x.fillText(t, Xc, top + bh / 2 + 1)
    }
  }

  /* ---------- 卡丁车（车尾视角）：贝塞尔车身 + 金属高光、挡风罩反光、胎纹宽胎、双层尾翼、双排气 + 氮气 ---------- */
  const lighten = (c, k) => [c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k]
  function tire(cx, cy, w, hgt, ang, lit) {
    const g = x.createLinearGradient(cx - w / 2, 0, cx + w / 2, 0)
    g.addColorStop(0, '#0c0d11')
    g.addColorStop(0.35, '#2a2c34')
    g.addColorStop(0.7, '#1a1b21')
    g.addColorStop(1, '#0c0d11')
    x.fillStyle = g
    roundRect(x, cx - w / 2, cy - hgt, w, hgt, w * 0.22)
    x.fill()
    // 胎纹：横向花纹随轮子转动往下滚
    x.save()
    x.beginPath()
    roundRect(x, cx - w / 2, cy - hgt, w, hgt, w * 0.22)
    x.clip()
    x.strokeStyle = 'rgba(0,0,0,.55)'
    x.lineWidth = Math.max(1, hgt * 0.06)
    const step = hgt / 5
    const off = (((ang * hgt) / 2.2) % step + step) % step
    for (let yy = cy - hgt + off; yy < cy; yy += step) {
      x.beginPath()
      x.moveTo(cx - w / 2, yy)
      x.lineTo(cx, yy + step * 0.35)
      x.lineTo(cx + w / 2, yy)
      x.stroke()
    }
    x.restore()
    x.fillStyle = `rgba(255,255,255,${lit})`
    x.fillRect(cx - w * 0.3, cy - hgt * 0.92, w * 0.12, hgt * 0.84)
  }
  function drawKart(cx, by, S, o) {
    const pal = o.pal
    const u = S // 车宽像素（含轮胎）
    const spr = !o.rival && assetImage('kart_sprite')
    // 影子
    x.fillStyle = 'rgba(0,0,0,.32)'
    x.beginPath()
    x.ellipse(cx, by + u * 0.01, u * 0.56, u * 0.08, 0, 0, TAU)
    x.fill()
    x.save()
    x.translate(cx, by - Math.abs(o.wob) * u * 0.03 + o.vib)
    x.rotate(o.wob * 0.06 + o.steer * 0.025)
    if (spr) {
      // 素材表 kart_sprite：车尾朝镜头的透明底图，宽度对齐车宽，底边贴地
      const w = u * 1.05
      const hh = (w * spr.height) / spr.width
      x.drawImage(spr, -w / 2, -hh, w, hh)
    } else {
      const main = pal.main
      const top = rgbHex(lighten(main, 0.45))
      // 前轮（远、被车身挡住大半），随方向盘左右偏
      for (const sd of [-1, 1]) tire(sd * u * 0.36 + o.steer * u * 0.02, -u * 0.2, u * 0.15, u * 0.17, o.wheelA, 0.06)
      // 底板 / 扩散器
      x.fillStyle = '#1b1d26'
      x.beginPath()
      x.moveTo(-u * 0.4, -u * 0.04)
      x.bezierCurveTo(-u * 0.42, -u * 0.12, -u * 0.3, -u * 0.15, 0, -u * 0.15)
      x.bezierCurveTo(u * 0.3, -u * 0.15, u * 0.42, -u * 0.12, u * 0.4, -u * 0.04)
      x.closePath()
      x.fill()
      // 车身：多段贝塞尔（侧箱鼓起 → 座舱收窄 → 背部驼峰），竖向金属渐变
      const g = x.createLinearGradient(0, -u * 0.46, 0, -u * 0.06)
      g.addColorStop(0, top)
      g.addColorStop(0.45, pal.mainHex)
      g.addColorStop(1, pal.darkHex)
      x.fillStyle = g
      x.beginPath()
      x.moveTo(-u * 0.34, -u * 0.08)
      x.bezierCurveTo(-u * 0.4, -u * 0.16, -u * 0.38, -u * 0.27, -u * 0.27, -u * 0.3)
      x.bezierCurveTo(-u * 0.2, -u * 0.33, -u * 0.17, -u * 0.42, -u * 0.08, -u * 0.44)
      x.quadraticCurveTo(0, -u * 0.46, u * 0.08, -u * 0.44)
      x.bezierCurveTo(u * 0.17, -u * 0.42, u * 0.2, -u * 0.33, u * 0.27, -u * 0.3)
      x.bezierCurveTo(u * 0.38, -u * 0.27, u * 0.4, -u * 0.16, u * 0.34, -u * 0.08)
      x.closePath()
      x.fill()
      // 金属高光：左上一道亮弧 + 右侧轮廓光
      x.fillStyle = 'rgba(255,255,255,.35)'
      x.beginPath()
      x.moveTo(-u * 0.3, -u * 0.27)
      x.bezierCurveTo(-u * 0.22, -u * 0.31, -u * 0.18, -u * 0.38, -u * 0.08, -u * 0.41)
      x.lineTo(-u * 0.06, -u * 0.38)
      x.bezierCurveTo(-u * 0.15, -u * 0.35, -u * 0.2, -u * 0.29, -u * 0.28, -u * 0.25)
      x.closePath()
      x.fill()
      x.strokeStyle = o.tier ? 'rgba(255,214,90,.9)' : rgbHex(lighten(pal.alt, 0.2))
      x.lineWidth = Math.max(1, u * 0.012)
      x.beginPath()
      x.moveTo(u * 0.27, -u * 0.3)
      x.bezierCurveTo(u * 0.38, -u * 0.27, u * 0.4, -u * 0.16, u * 0.34, -u * 0.08)
      x.stroke()
      // 侧箱拉花条
      x.fillStyle = pal.altHex
      x.fillRect(-u * 0.37, -u * 0.2, u * 0.08, u * 0.03)
      x.fillRect(u * 0.29, -u * 0.2, u * 0.08, u * 0.03)
      // 挡风罩：车手前方一圈透明弧面 + 白色反光
      x.fillStyle = 'rgba(190,232,255,.35)'
      x.beginPath()
      x.ellipse(0, -u * 0.5, u * 0.17, u * 0.07, 0, Math.PI, TAU)
      x.fill()
      x.strokeStyle = 'rgba(255,255,255,.85)'
      x.lineWidth = Math.max(1, u * 0.01)
      x.beginPath()
      x.ellipse(0, -u * 0.5, u * 0.14, u * 0.055, 0, Math.PI * 1.15, Math.PI * 1.45)
      x.stroke()
      drawDriver(u, o)
      // 发动机罩驼峰
      x.fillStyle = pal.darkHex
      x.beginPath()
      x.ellipse(0, -u * 0.2, u * 0.13, u * 0.07, 0, 0, TAU)
      x.fill()
      // 尾灯
      for (const sd of [-1, 1]) {
        x.fillStyle = '#ff3048'
        roundRect(x, sd * u * 0.27 - u * 0.04, -u * 0.14, u * 0.08, u * 0.03, u * 0.01)
        x.fill()
      }
      // 双排气管：镀铬管口
      for (const sd of [-1, 1]) {
        const ex = sd * u * 0.1
        const ey = -u * 0.1
        const gg = x.createRadialGradient(ex - u * 0.01, ey - u * 0.01, 0, ex, ey, u * 0.045)
        gg.addColorStop(0, '#ffffff')
        gg.addColorStop(0.5, '#c9ced8')
        gg.addColorStop(1, '#6c7280')
        x.fillStyle = gg
        x.beginPath()
        x.arc(ex, ey, u * 0.042, 0, TAU)
        x.fill()
        x.fillStyle = '#16181e'
        x.beginPath()
        x.arc(ex, ey, u * 0.022, 0, TAU)
        x.fill()
      }
      // 后轮：宽胎（离镜头最近）
      for (const sd of [-1, 1]) tire(sd * u * 0.39, 0, u * 0.22, u * 0.3, o.wheelA, 0.1)
      // 双层尾翼：两根立柱 + 主翼 + 上层小翼 + 端板；车号印在主翼中间
      x.fillStyle = '#2a2e3a'
      x.fillRect(-u * 0.2, -u * 0.36, u * 0.03, u * 0.2)
      x.fillRect(u * 0.17, -u * 0.36, u * 0.03, u * 0.2)
      const wg = x.createLinearGradient(0, -u * 0.39, 0, -u * 0.31)
      wg.addColorStop(0, top)
      wg.addColorStop(1, pal.darkHex)
      x.fillStyle = wg
      roundRect(x, -u * 0.36, -u * 0.37, u * 0.72, u * 0.07, u * 0.02)
      x.fill()
      x.fillStyle = pal.altHex
      roundRect(x, -u * 0.3, -u * 0.425, u * 0.6, u * 0.035, u * 0.015)
      x.fill()
      x.fillStyle = '#22273a'
      x.fillRect(-u * 0.38, -u * 0.44, u * 0.03, u * 0.14)
      x.fillRect(u * 0.35, -u * 0.44, u * 0.03, u * 0.14)
      x.fillStyle = '#fff'
      roundRect(x, -u * 0.085, -u * 0.365, u * 0.17, u * 0.06, u * 0.015)
      x.fill()
      x.fillStyle = '#16192a'
      x.font = `900 ${Math.max(7, Math.round(u * 0.055))}px Arial,sans-serif`
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.fillText(String(o.number), 0, -u * 0.333)
    }
    // 氮气尾焰：平时蓝，连击高 / 冲刺变金；从排气管朝镜头喷出
    if (o.flame > 0.02) {
      x.save()
      x.globalCompositeOperation = 'lighter'
      for (const sd of [-1, 1]) {
        const ex = sd * u * 0.1
        const ey = -u * 0.1
        const L = u * (0.04 + o.flame * 0.09) * (0.85 + Math.sin(model.t * 47 + sd) * 0.15)
        const fg = x.createRadialGradient(ex, ey + L * 0.3, 0, ex, ey + L * 0.3, L)
        fg.addColorStop(0, o.gold ? 'rgba(255,248,200,.95)' : 'rgba(232,246,255,.95)')
        fg.addColorStop(0.4, o.gold ? 'rgba(255,170,40,.8)' : 'rgba(74,168,255,.8)')
        fg.addColorStop(1, 'rgba(0,0,0,0)')
        x.fillStyle = fg
        x.beginPath()
        x.ellipse(ex, ey + L * 0.3, L * 0.45, L * 0.75, 0, 0, TAU)
        x.fill()
      }
      x.restore()
    }
    x.restore()
  }
  /** 车手（背影）：赛车服 + 头盔（男生车漆色 + 白条、女生亮色 + 星、默认卡其色 + 护目镜带），女生发尾从头盔下飘出 */
  function drawDriver(u, o) {
    const pal = o.pal
    const g = o.gender
    x.save()
    x.translate(0, -u * 0.36)
    // 身体往弯心倒
    x.rotate(o.steer * 0.22 + o.wob * 0.08)
    // 躯干
    const sg = x.createLinearGradient(-u * 0.13, 0, u * 0.13, 0)
    sg.addColorStop(0, rgbHex(lighten(o.rival ? [0.55, 0.58, 0.66] : pal.alt, 0.3)))
    sg.addColorStop(1, rgbHex((o.rival ? [0.55, 0.58, 0.66] : pal.alt).map(v => v * 0.7)))
    x.fillStyle = sg
    x.beginPath()
    x.moveTo(-u * 0.1, 0)
    x.bezierCurveTo(-u * 0.14, -u * 0.06, -u * 0.14, -u * 0.14, -u * 0.08, -u * 0.17)
    x.lineTo(u * 0.08, -u * 0.17)
    x.bezierCurveTo(u * 0.14, -u * 0.14, u * 0.14, -u * 0.06, u * 0.1, 0)
    x.closePath()
    x.fill()
    x.fillStyle = 'rgba(255,255,255,.7)'
    x.fillRect(-u * 0.012, -u * 0.17, u * 0.024, u * 0.17)
    // 欢呼时举手
    if (o.cheer > 0.2) {
      x.strokeStyle = pal.altHex
      x.lineWidth = u * 0.035
      x.lineCap = 'round'
      for (const sd of [-1, 1]) {
        x.beginPath()
        x.moveTo(sd * u * 0.09, -u * 0.15)
        x.lineTo(sd * u * 0.15, -u * 0.3 - Math.sin(model.t * 10 + sd) * u * 0.02)
        x.stroke()
      }
    }
    const hy = -u * 0.24
    // 女生发尾：从头盔下沿伸出，随速度和弯道飘
    if (g === 'girl' && !o.rival) {
      // 发尾从头盔后下沿往外侧飘：车越快、弯越急飘得越平
      const side = pony.x < -0.05 ? -1 : 1
      const sp = Math.min(1, model.v / 12)
      x.strokeStyle = '#3a2418'
      x.lineCap = 'round'
      let px = side * u * 0.05
      let py = hy + u * 0.05
      for (let k = 0; k < 5; k++) {
        const ang = 0.9 - sp * 0.55 + k * 0.12 + Math.sin(model.t * 14 + k * 0.9) * 0.22 * (0.3 + sp)
        const L = u * 0.045
        const nx = px + side * Math.cos(ang) * L * (0.6 + Math.min(1, Math.abs(pony.x)) * 0.6)
        const ny = py + Math.sin(ang) * L
        x.lineWidth = u * (0.05 - k * 0.008)
        x.beginPath()
        x.moveTo(px, py)
        x.lineTo(nx, ny)
        x.stroke()
        px = nx
        py = ny
      }
    }
    // 头盔
    const hc = o.rival ? [0.6, 0.63, 0.7] : g === 'girl' ? lighten(pal.alt, 0.15) : g === 'boy' ? pal.main : [0.82, 0.7, 0.45]
    const hg = x.createRadialGradient(-u * 0.04, hy - u * 0.05, u * 0.01, 0, hy, u * 0.11)
    hg.addColorStop(0, rgbHex(lighten(hc, 0.6)))
    hg.addColorStop(0.5, rgbHex(hc))
    hg.addColorStop(1, rgbHex(hc.map(v => v * 0.6)))
    x.fillStyle = hg
    x.beginPath()
    x.arc(0, hy, u * 0.1, 0, TAU)
    x.fill()
    if (g === 'girl' && !o.rival) {
      x.fillStyle = '#fff'
      starPath(x, 0, hy - u * 0.01, u * 0.035, u * 0.015)
      x.fill()
    } else if (g === 'boy' || o.rival) {
      x.fillStyle = 'rgba(255,255,255,.9)'
      x.fillRect(-u * 0.015, hy - u * 0.1, u * 0.03, u * 0.2)
    } else {
      // 默认：护目镜带
      x.fillStyle = '#5a3a1e'
      x.fillRect(-u * 0.1, hy - u * 0.015, u * 0.2, u * 0.03)
      x.fillStyle = '#ffcf5a'
      x.beginPath()
      x.arc(-u * 0.095, hy, u * 0.02, 0, TAU)
      x.arc(u * 0.095, hy, u * 0.02, 0, TAU)
      x.fill()
    }
    // 头盔两侧面罩反光
    x.strokeStyle = 'rgba(255,255,255,.55)'
    x.lineWidth = Math.max(1, u * 0.01)
    x.beginPath()
    x.arc(0, hy, u * 0.085, Math.PI * 1.1, Math.PI * 1.35)
    x.stroke()
    x.restore()
  }
  /** 车顶标签：画在车体同一深度层；返回占用的矩形 */
  function plateRect(cx, topY, name, extra) {
    x.font = 'bold 13px "Microsoft YaHei",sans-serif'
    const tw = Math.min(110, x.measureText(name).width)
    const w = tw + 26 + (extra ? 22 : 0)
    return { x: cx - w / 2, y: topY - 26, w, h: 22, tw }
  }
  function drawLabel(r, name, color, numTxt, tier) {
    x.save()
    x.fillStyle = 'rgba(16,18,32,.82)'
    roundRect(x, r.x, r.y, r.w, r.h, 11)
    x.fill()
    x.strokeStyle = color
    x.lineWidth = 1.5
    x.stroke()
    x.fillStyle = color
    x.beginPath()
    x.arc(r.x + 11, r.y + 11, 4, 0, TAU)
    x.fill()
    x.fillStyle = '#fff'
    x.font = 'bold 13px "Microsoft YaHei",sans-serif'
    x.textAlign = 'left'
    x.textBaseline = 'middle'
    x.fillText(name, r.x + 19, r.y + 12, 110)
    if (numTxt) {
      x.fillStyle = color
      x.font = '900 12px Arial,sans-serif'
      x.textAlign = 'right'
      x.fillText(numTxt, r.x + r.w - 8, r.y + 12)
    }
    if (tier > 0) {
      x.fillStyle = tier >= 3 ? '#ffd23f' : '#ff8a2e'
      if (tier >= 3) starPath(x, r.x + r.w + 9, r.y + 11, 7, 3)
      else flamePath(x, r.x + r.w + 9, r.y + 12, 7)
      x.fill()
    }
    x.restore()
  }
  /** 画面边缘的目标车浮标（自己也限制在画面里，不会被裁） */
  function badge(gapM, rivalScreenX) {
    const ahead = gapM > 0 // 目标车在前 = 你落后
    const m = Math.max(1, Math.round(Math.abs(gapM)))
    const text = ahead ? `▲ 落后目标车 -${m}m` : `▼ 领先目标车 +${m}m`
    x.save()
    x.font = 'bold 13px "Microsoft YaHei",sans-serif'
    const w = x.measureText(text).width + 24
    const bh = 26
    const bx = clamp(rivalScreenX - w / 2, 10, W - w - 10)
    const byy = ahead ? clamp(hor - 60, 50, H - bh - 60) : H - bh - 14
    x.fillStyle = ahead ? 'rgba(232,52,72,.9)' : 'rgba(34,170,110,.92)'
    roundRect(x, bx, byy, w, bh, bh / 2)
    x.fill()
    x.fillStyle = '#fff'
    x.textAlign = 'center'
    x.textBaseline = 'middle'
    x.fillText(text, bx + w / 2, byy + bh / 2 + 1)
    x.restore()
  }

  /* ---------- 事件 ---------- */
  function events(px, py, u) {
    for (const e of model.ev) {
      if (e.k === 'boost') {
        P.burst(px, py - u * 0.12, '#ffcf3a', 26, 260, 4, 0.6)
        h.shake(6)
      } else if (e.k === 'miss') {
        // 错字：后轮冒白烟 + 车身顿一下
        for (let i = 0; i < 14; i++) P.emit({ x: px + (i % 2 ? 1 : -1) * u * 0.39 + rnd(-8, 8), y: py - rnd(0, u * 0.1), vx: rnd(-40, 40), vy: rnd(-70, -20), s: rnd(6, 12), c: 'rgba(240,240,245,.75)', life: rnd(0.8, 1.2) })
        h.fl('打滑', px, py - u * 0.85, 'bad')
        h.shake(4)
      } else if (e.k === 'arch' || e.k === 'win') {
        for (let i = 0; i < 60; i++) P.emit({ x: W / 2 + rnd(-W * 0.3, W * 0.3), y: H * 0.2, vx: rnd(-80, 80), vy: rnd(-200, -40), g: 260, s: rnd(3, 5), c: ['#ffd23f', '#ff6b8b', '#56c8ff', '#7bff6e', '#c58bff'][i % 5], life: rnd(1.2, 2) })
        if (e.k === 'arch') h.fl('★'.repeat(e.st || 1), W / 2, H * 0.3, 'big')
        else h.shake(8)
      }
    }
    model.ev.length = 0
  }

  /* ================= 每帧 ================= */
  const A = [0, 0, 0]
  const Bp = [0, 0, 0]
  const arches = [0, 1, 2, 3].map(() => ({ at: 0 }))
  function draw(dt, s, w, hh) {
    W = w
    H = hh
    hor = H * 0.4
    K = H * 0.92
    const m = model
    const t = m.t
    const kSt = m.win ? 4 : clamp(m.prog * 4 - 0.6, 0, 3)
    const i0 = clamp(Math.floor(kSt), 0, 4)
    const i1 = Math.min(4, i0 + 1)
    const f0 = clamp(kSt - i0, 0, 1)
    const C = {}
    for (const key of ['top', 'bot', 'gl', 'gd', 'road', 'hill']) C[key] = mixColor(PALS[i0][key], PALS[i1][key], f0)
    C.neon = lerp(PALS[i0].neon, PALS[i1].neon, f0)
    // ---- 位置：学生的车在 dist，镜头在身后 BACK 米 ----
    const pos = m.dist
    const camZ = pos - BACK
    const baseI = Math.floor(camZ / SEGL)
    cam.pct = camZ / SEGL - baseI
    // 逐段累加弯道偏移、取高度
    let xo = 0
    let dx = -seg(baseI).curve * cam.pct
    for (let n = 0; n <= DRAW + 1; n++) {
      const sg = seg(baseI + n)
      const r = rec[n]
      r.i = sg.i
      r.z1 = n * SEGL - cam.pct * SEGL
      r.z2 = r.z1 + SEGL
      r.x1 = xo
      r.y1 = sg.y
      xo += dx
      dx += sg.curve
      r.x2 = xo
      r.y2 = seg(baseI + n + 1).y
    }
    // 镜头：高度跟着车所在的坡；横向跟一半车道偏移
    const pa = trackAt(BACK)
    const myX = clamp(LANE + m.wob.x * 0.12, -SAFE, SAFE)
    cam.x = pa.x + myX * 0.5
    cam.y = pa.y + CAMH
    // 方向盘：看前方 6 米的弯
    const ahead = seg(Math.floor(pos / SEGL) + 6).curve
    steer = approach(steer, clamp(ahead * 70, -1, 1), 5, dt)
    wheelA += (m.v / 0.22) * dt
    skyX += seg(Math.floor(pos / SEGL)).curve * m.v * dt * 900
    spring(pony, -steer * 0.8 + Math.sin(t * 9) * 0.15 * Math.min(1, m.v / 8), dt, 80, 7)
    // ---- 天空、全景、远山 ----
    h.sky(x, W, hor + 2, C.top, C.bot)
    const pano = assetCanvas('track_sky_pano')
    h.panoBand(x, pano, W, hor - H * 0.34, H * 0.36, skyX * 0.6, 0.9)
    x.fillStyle = rgbHex(mixColor(C.hill, C.bot, 0.35))
    x.beginPath()
    x.moveTo(0, hor + 1)
    for (let k = 0; k <= 16; k++) {
      const sx = (k / 16) * W
      x.lineTo(sx, hor - 14 - Math.abs(Math.sin(k * 1.7 + skyX * 0.004)) * H * 0.08 - Math.sin(k * 0.6 + skyX * 0.002) * H * 0.03)
    }
    x.lineTo(W, hor + 1)
    x.fill()
    x.fillStyle = rgbHex(mixColor(C.gd, C.bot, 0.5))
    x.fillRect(0, hor, W, H - hor)
    // ---- 入深度队列：路面每一段 + 段上的布景 ----
    const night = C.neon
    for (let n = 1; n <= DRAW; n++) {
      const r = rec[n]
      if (r.z1 < 0.6) continue
      const a = proj(r.x1, r.y1, r.z1, [0, 0, 0])
      const b = proj(r.x2, r.y2, r.z2, [0, 0, 0])
      Q.push(r.z2, () => drawSeg(r, C, a, b))
      const sg = segs[r.i]
      for (const sp of sg.sprites) {
        const zc = r.z1 + SEGL * 0.5
        const sx = W / 2 + (lerp(r.x1, r.x2, 0.5) + sp.x - cam.x) * (K / zc)
        const sy = hor + (cam.y - lerp(r.y1, r.y2, 0.5)) * (K / zc)
        const sc = K / zc
        // 板子完全在画面外就不画（不会出现被边缘切掉一半还硬画的布景）
        const half = sp.k === 'stand' ? 4.8 * sc : sp.k === 'ad' ? 1.8 * sc : 2 * sc
        if (sx + half < 0 || sx - half > W) continue
        if (sp.k === 'tree' || sp.k === 'pine') Q.push(zc, () => drawTree(sp, sx, sy, sc, zc))
        else if (sp.k === 'ad') Q.push(zc, () => drawAd(sp, sx, sy, sc, zc))
        else if (sp.k === 'lamp') Q.push(zc, () => drawLamp(sp, sx, sy, sc, zc, night))
        else if (sp.k === 'stand') Q.push(zc, () => drawStand(sp, sx, sy, sc, zc))
      }
    }
    // ---- 关卡拱门（打到那一关时车正好开到）----
    const racing = s.running || s.ended
    const perProg = (BASE_V * 60 * (s.len || 1)) / (s.target || 60)
    for (let i = 0; i < 4; i++) {
      const passed = m.passed > i
      if (!passed) arches[i].at = pos + Math.min(70, Math.max(0, ((i + 1) / 4 - m.prog) * perProg))
      const zc = arches[i].at - camZ
      if (!racing || zc < 1.2 || zc > DRAW * SEGL * 0.6) continue
      const ta = trackAt(zc)
      const p = proj(ta.x, ta.y, zc, [0, 0, 0])
      Q.push(zc, () => drawArch(i, p[0], p[1], p[2], passed))
    }
    // ---- 学生的车 ----
    const pp = proj(pa.x + myX, pa.y, BACK, [0, 0, 0])
    const u = 2 * KART_HALF * pp[2]
    const vib = m.speedK > 0.9 ? Math.sin(t * 60) * 1.2 : 0
    const gold = m.boost > 0 || m.tier >= 2
    const flame = m.v > 0.3 ? 0.35 + m.speedK * 0.35 + (m.boost > 0 ? 0.6 : 0) + (m.tier >= 2 ? 0.2 : 0) : 0
    const P0 = ctx.player()
    const pal = ctx.palette()
    const myPlate = plateRect(pp[0], pp[1] - u * 0.72, P0.name, true)
    events(pp[0], pp[1], u)
    Q.push(BACK, () => {
      drawKart(pp[0], pp[1], u, { pal, number: pal.number, gender: P0.gender, steer, wob: m.wob.x, vib, wheelA, flame, gold, cheer: m.cheer, tier: m.tier, rival: false })
      drawLabel(myPlate, P0.name, pal.mainHex, '#' + pal.number, m.tier)
    })
    // 尾焰粒子、速度
    if (m.v > 0.5 && Math.random() < m.speedK * 0.5 + (m.boost > 0 ? 1 : 0))
      for (const sd of [-1, 1]) P.emit({ x: pp[0] + sd * u * 0.1, y: pp[1] - u * 0.08, vx: rnd(-20, 20) + sd * 10, vy: rnd(30, 80), s: gold ? 4 : 3, c: gold ? '#ffb347' : '#5aa8ff', life: 0.3, add: true })
    // ---- 目标车：左边相邻车道，前后位置 = 两边进度差折成的路程 ----
    const realGap = -m.lead * perProg
    let badgeX = -1
    if (racing && !m.win) {
      const zc = BACK + realGap
      let shown = false
      let sx = W * 0.3
      if (zc > 1.6 && zc < DRAW * SEGL * 0.8) {
        const ta = trackAt(zc)
        const rx = clamp(-LANE, -SAFE, SAFE)
        const rp = proj(ta.x + rx, ta.y, zc, [0, 0, 0])
        const ru = 2 * KART_HALF * rp[2]
        sx = rp[0]
        let lr = plateRect(rp[0], rp[1] - ru * 0.72, '目标车', true)
        // 两块标签挤在一起时，远的那块往上让开
        if (lr.x < myPlate.x + myPlate.w && lr.x + lr.w > myPlate.x && lr.y < myPlate.y + myPlate.h && lr.y + lr.h > myPlate.y) lr = Object.assign({}, lr, { y: myPlate.y - lr.h - 6 })
        // 车体 + 标签整块都在画面安全区里才画，否则整车藏起来、改显示浮标
        const L = Math.min(rp[0] - ru * 0.6, lr.x)
        const Rr = Math.max(rp[0] + ru * 0.6, lr.x + lr.w)
        const T0 = Math.min(rp[1] - ru * 0.55, lr.y)
        const B0 = rp[1] + ru * 0.05
        if (L >= 6 && Rr <= W - 6 && T0 >= 4 && B0 <= H - 4) {
          shown = true
          const rpal = { main: [0.55, 0.58, 0.66], mainHex: '#8c94a8', dark: [0.3, 0.32, 0.38], darkHex: '#4d5260', alt: [0.75, 0.78, 0.84], altHex: '#c0c6d2' }
          Q.push(zc, () => {
            drawKart(rp[0], rp[1], ru, { pal: rpal, number: 60, gender: '', steer: steer * 0.8, wob: 0, vib: 0, wheelA: wheelA * 0.95, flame: 0.35, gold: false, cheer: 0, tier: 0, rival: true })
            drawLabel(lr, '目标车', '#c0c6d2', '60', 0)
          })
        }
      }
      if (!shown && Math.abs(realGap) >= 1) badgeX = sx
    }
    Q.flush()
    // ---- 速度线（从消失点往外放射）、浮标 ----
    if (m.speedK > 1.05 || m.boost > 0) {
      x.strokeStyle = m.boost > 0 ? 'rgba(255,220,120,.6)' : 'rgba(255,255,255,.5)'
      x.lineWidth = 2
      for (let i = 0; i < (m.boost > 0 ? 9 : 5); i++) {
        const a = rnd(0, TAU)
        const r1 = rnd(W * 0.28, W * 0.45)
        const vx = W / 2
        const vy = hor
        x.beginPath()
        x.moveTo(vx + Math.cos(a) * r1, vy + Math.sin(a) * r1 * 0.75)
        x.lineTo(vx + Math.cos(a) * (r1 + 70), vy + Math.sin(a) * (r1 + 70) * 0.75)
        x.stroke()
      }
    }
    if (badgeX >= 0) badge(realGap, badgeX)
  }

  return { draw, dispose() {} }
}
