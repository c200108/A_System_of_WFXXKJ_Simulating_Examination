/**
 * 勇者斗魔王的 Canvas 2D 兜底画面（没有 WebGL 的电脑用），和 3D 版读同一个模型（boss.js 的 bossModel）。
 *
 *   勇者：矢量 Q 版角色（3/4 侧身面向右边的魔王）——
 *         男生骑士：弧形渐变金属头盔 + 金额带 + 冠脊 + 飘动羽饰、胸甲肩甲高光、飘动披风、双手握发光符文大剑
 *         女生魔法少女：双层双马尾 + 星光发冠、渐变魔法裙甲、双手握发光水晶星杖
 *         默认星际小探险家：圆润透明头盔 + 天线星星、白色宇航服 + 背包、双手握星光剑
 *     手臂是带粗细变化的圆润肢体（不是火柴棍），用两段式 IK 把双手固定在剑柄上；待机剑尖斜指魔王。
 *   魔王：半透明果冻渐变层 + 发光内核 + 高光、杏眼竖瞳 + 粗眉、立体宝石金冠；四个阶段各有岩甲 / 龙翼 / 紫晶披风。
 *     素材表 boss_stage_1~4 配了立绘就画立绘。整只魔王先画到离屏画布，再整体挤压回弹、叠一层纯白剪影做受击闪白。
 *   背景：dungeon_brick_tile 石砖墙（没配图用程序化砖纹）+ 透视地砖 + 拱窗远景 + 火把。
 *   血条：bossKit.js 的 DOM 血条；伤害字：黑色粗描边金 / 青大字；横幅在顶部安全区。
 */
import { clamp, rnd, TAU, roundRect, starPath, flamePath, mixColor, rgbHex } from './util'
import { assetCanvas, assetImage } from './assets'
import { FORMS, heroPose, paintDamage, bossHud } from './bossKit'
import { paintBossFace } from './boss'
import { normGender } from './avatar3d'

const css = c => rgbHex(c)
const lighten = (c, k) => mixColor(c, [1, 1, 1], k)
const darken = (c, k) => c.map(v => v * (1 - k))
function makeCanvas(w, h) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w))
  c.height = Math.max(1, Math.ceil(h))
  return c
}

/** 粗细渐变的圆润肢体：a 到 b，半径 ra → rb，两头圆角 */
function limb(x, a, b, ra, rb, fill) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const L = Math.hypot(dx, dy) || 1e-4
  const nx = -dy / L
  const ny = dx / L
  const ang = Math.atan2(dy, dx)
  x.fillStyle = fill
  x.beginPath()
  x.moveTo(a[0] + nx * ra, a[1] + ny * ra)
  x.lineTo(b[0] + nx * rb, b[1] + ny * rb)
  x.arc(b[0], b[1], rb, ang + Math.PI / 2, ang - Math.PI / 2, true)
  x.lineTo(a[0] - nx * ra, a[1] - ny * ra)
  x.arc(a[0], a[1], ra, ang - Math.PI / 2, ang + Math.PI / 2, true)
  x.closePath()
  x.fill()
}
/** 两段式手臂 IK：肩 S、手 H，肘往下弯 */
function ik(S, H, L1, L2) {
  let dx = H[0] - S[0]
  let dy = H[1] - S[1]
  let d = Math.hypot(dx, dy) || 1e-4
  dx /= d
  dy /= d
  d = Math.min(d, L1 + L2 - 0.002)
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a))
  // 垂直方向取朝下的那一侧
  let px = -dy
  let py = dx
  if (py > 0) {
    px = -px
    py = -py
  }
  return [S[0] + dx * a + px * h, S[1] + dy * a + py * h]
}
/** 金属渐变（y 向上的局部坐标里用） */
function metal(x, x0, y0, x1, y1, stops) {
  const g = x.createLinearGradient(x0, y0, x1, y1)
  stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c))
  return g
}
const STEEL = ['#ffffff', '#d8e0ec', '#9aa6bc', '#5c6780', '#39415a']
const GOLD = ['#fff7c8', '#ffd54a', '#e0a020', '#9a6408']

function drawPlate(x, cx, by, name, pal, tier) {
  x.save()
  x.font = 'bold 14px "Microsoft YaHei","PingFang SC",sans-serif'
  const tw = Math.min(110, x.measureText(name).width)
  const w = tw + 32 + (tier > 0 ? 18 : 0)
  x.fillStyle = 'rgba(18,20,34,.78)'
  roundRect(x, cx - w / 2, by - 24, w, 24, 12)
  x.fill()
  x.strokeStyle = pal.mainHex
  x.lineWidth = 2
  x.stroke()
  x.fillStyle = pal.mainHex
  x.beginPath()
  x.arc(cx - w / 2 + 12, by - 12, 4.5, 0, TAU)
  x.fill()
  x.fillStyle = '#fff'
  x.textBaseline = 'middle'
  x.fillText(name, cx - w / 2 + 22, by - 11, 110)
  if (tier > 0) {
    x.fillStyle = tier >= 3 ? '#ffd23f' : '#ff8a2e'
    if (tier >= 3) starPath(x, cx + w / 2 - 13, by - 12, 7, 3)
    else flamePath(x, cx + w / 2 - 13, by - 11, 7)
    x.fill()
  }
  x.restore()
}

export function boss2D(x, cv, model, ctx, h) {
  const { P, panoBand } = h
  const hud = bossHud(cv)
  const pal = ctx.palette()
  const player = ctx.player()
  const gender = normGender(player.gender)
  const girl = gender === 'girl'
  const boy = gender === 'boy'
  const main = pal.main
  const alt = pal.alt || pal.main
  const trailCol = girl ? '#ff8fd8' : boy ? '#8fe9ff' : '#a8dcff'
  let W = 1
  let H = 1
  let wall = null
  let wallKey = ''
  // 离屏画布：魔王本体、白色剪影
  let bc = makeCanvas(8, 8)
  let wc = makeCanvas(8, 8)
  const faceCache = {}
  const whiteArt = {}
  const dmg = []
  for (let i = 0; i < 10; i++) dmg.push({ c: makeCanvas(256, 80), on: false, age: 0, life: 1, x: 0, y: 0, bx: 0, by: 0, slot: 0, step: 30, s: 1 })
  let dmgNext = 0
  const qi = []
  const orbs = []
  const pops = []
  let met = null
  const trail = []
  let wind = 0
  let lastHX = 0
  let lastFlick = -9
  let cheerT = 0

  /* ---------- 背景：石砖墙 + 透视地砖（按尺寸缓存）；拱窗里的远景每帧画 ---------- */
  function buildWall(floorY) {
    wall = makeCanvas(W, H)
    const w = wall.getContext('2d')
    w.fillStyle = '#3a3448'
    w.fillRect(0, 0, W, H)
    const brick = assetCanvas('dungeon_brick_tile')
    w.save()
    w.fillStyle = w.createPattern(brick, 'repeat')
    const k = clamp(H / 900, 0.35, 0.6)
    w.setTransform(k, 0, 0, k, 0, 0)
    w.fillRect(0, 0, W / k, floorY / k)
    w.restore()
    // 压暗墙面，衬出角色和飘字
    const sh = w.createLinearGradient(0, 0, 0, floorY)
    sh.addColorStop(0, 'rgba(14,10,24,.62)')
    sh.addColorStop(1, 'rgba(14,10,24,.32)')
    w.fillStyle = sh
    w.fillRect(0, 0, W, floorY)
    // 柱子
    for (const px of [0.07, 0.93]) {
      const cx = W * px
      const cw = Math.max(22, W * 0.045)
      w.fillStyle = metal(w, cx - cw / 2, 0, cx + cw / 2, 0, ['#5d566c', '#a49cb4', '#7a728c', '#4a445a'])
      w.fillRect(cx - cw / 2, 0, cw, floorY)
      w.fillStyle = '#8c8698'
      w.fillRect(cx - cw * 0.7, floorY - 12, cw * 1.4, 12)
    }
    // 透视地砖
    const fg = w.createLinearGradient(0, floorY, 0, H)
    fg.addColorStop(0, '#6c6680')
    fg.addColorStop(1, '#3a3548')
    w.fillStyle = fg
    w.fillRect(0, floorY, W, H - floorY)
    w.strokeStyle = 'rgba(20,14,30,.45)'
    w.lineWidth = 1.5
    const vx = W / 2
    const vy = floorY - H * 0.9
    for (let i = -14; i <= 14; i++) {
      const bx = W / 2 + i * W * 0.085
      w.beginPath()
      w.moveTo(vx + (bx - vx) * ((floorY - vy) / (H - vy)), floorY)
      w.lineTo(bx, H)
      w.stroke()
    }
    let yy = floorY
    let st = 6
    while (yy < H) {
      w.beginPath()
      w.moveTo(0, yy)
      w.lineTo(W, yy)
      w.stroke()
      yy += st
      st *= 1.35
    }
    w.fillStyle = 'rgba(255,255,255,.08)'
    w.fillRect(0, floorY, W, 3)
  }
  function drawWindow(floorY) {
    const wx = W * 0.5
    const ww = Math.min(W * 0.2, H * 0.3)
    const top = H * 0.16
    const bot = floorY - H * 0.06
    const path = () => {
      x.beginPath()
      x.moveTo(wx - ww, bot)
      x.lineTo(wx - ww, top + ww)
      x.arc(wx, top + ww, ww, Math.PI, 0)
      x.lineTo(wx + ww, bot)
      x.closePath()
    }
    x.save()
    path()
    const SK = [['#123a34', '#4f9a7a'], ['#3a1208', '#c85a24'], ['#120a26', '#5a3a8a'], ['#3a2410', '#e0b060']][model.form]
    const sk = x.createLinearGradient(0, top, 0, bot)
    sk.addColorStop(0, SK[0])
    sk.addColorStop(1, SK[1])
    x.fillStyle = sk
    x.fill()
    x.clip()
    panoBand(x, assetCanvas('boss_bg_' + (model.form + 1)), W, top + (bot - top) * 0.15, (bot - top) * 0.85, model.t * 6, 1)
    x.restore()
    x.strokeStyle = '#8c8698'
    x.lineWidth = Math.max(6, ww * 0.08)
    path()
    x.stroke()
  }

  /* ================= 勇者 ================= */
  function heroBody(P, t) {
    // 坐标：y 向上，单位 = 勇者尺寸 U；原点在脚底
    const bodyTop = boy ? STEEL : girl ? [css(lighten(main, 0.5)), css(main), css(darken(main, 0.35))] : ['#ffffff', '#eef2fa', '#b8c2d8']
    // ---- 披风 / 背包（在身体后面） ----
    if (boy) {
      const fl = Math.max(0, wind)
      const wv = Math.sin(t * 3.2) * 0.04
      x.fillStyle = metal(x, -0.6, 0.8, 0, 0.1, [css(darken(main, 0.45)), css(main), css(lighten(main, 0.2))])
      x.beginPath()
      x.moveTo(-0.02, 0.8)
      x.bezierCurveTo(-0.3 - fl * 0.2, 0.75, -0.42 - fl * 0.35, 0.45 + wv, -0.58 - fl * 0.45, 0.12 + wv)
      x.quadraticCurveTo(-0.45 - fl * 0.3, 0.05, -0.36 - fl * 0.2, 0.14 - wv)
      x.quadraticCurveTo(-0.25 - fl * 0.15, 0.06, -0.16, 0.16)
      x.bezierCurveTo(-0.16, 0.4, -0.1, 0.6, 0.06, 0.78)
      x.closePath()
      x.fill()
    } else if (!girl) {
      x.fillStyle = metal(x, -0.32, 0.6, -0.08, 0.6, [css(darken(main, 0.3)), css(main), css(lighten(main, 0.3))])
      roundRect(x, -0.33, 0.4, 0.2, 0.32, 0.07)
      x.fill()
      x.fillStyle = '#c9d2de'
      roundRect(x, -0.34, 0.34, 0.08, 0.08, 0.03)
      x.fill()
    }
    // ---- 远侧马尾（女生）----
    if (girl) ponytail(-1, t)
    // ---- 腿、靴 ----
    for (const [lx, dk] of [[0.0, 0.25], [0.1, 0]]) {
      x.fillStyle = girl || !boy ? css(darken([0.96, 0.97, 1], dk + 0.05)) : css(darken([0.24, 0.27, 0.38], dk))
      roundRect(x, lx - 0.055, 0.1, 0.11, 0.22, 0.05)
      x.fill()
      x.fillStyle = boy ? metal(x, 0, 0.16, 0, 0, STEEL.slice(dk ? 2 : 0)) : !girl ? '#e8eef8' : '#8a5632'
      x.beginPath()
      x.moveTo(lx - 0.07, 0)
      x.lineTo(lx - 0.07, 0.15)
      x.quadraticCurveTo(lx + 0.02, 0.18, lx + 0.07, 0.12)
      x.quadraticCurveTo(lx + 0.16, 0.08, lx + 0.15, 0)
      x.closePath()
      x.fill()
    }
    // ---- 裙甲 / 腰甲 ----
    if (girl) {
      x.fillStyle = '#ffffff'
      x.beginPath()
      x.moveTo(-0.33, 0.17)
      x.quadraticCurveTo(0.05, 0.12, 0.42, 0.17)
      x.lineTo(0.38, 0.23)
      x.lineTo(-0.3, 0.23)
      x.closePath()
      x.fill()
      x.fillStyle = metal(x, 0, 0.48, 0, 0.18, [css(lighten(main, 0.45)), css(main), css(darken(main, 0.3)), css(alt)])
      x.beginPath()
      x.moveTo(-0.14, 0.48)
      x.quadraticCurveTo(-0.32, 0.3, -0.31, 0.2)
      x.quadraticCurveTo(0.05, 0.15, 0.4, 0.2)
      x.quadraticCurveTo(0.36, 0.32, 0.22, 0.48)
      x.closePath()
      x.fill()
      x.strokeStyle = '#ffd54a'
      x.lineWidth = 0.025
      x.beginPath()
      x.moveTo(-0.3, 0.215)
      x.quadraticCurveTo(0.05, 0.17, 0.39, 0.215)
      x.stroke()
      x.fillStyle = 'rgba(255,255,255,.35)'
      x.beginPath()
      x.moveTo(-0.08, 0.46)
      x.quadraticCurveTo(-0.2, 0.32, -0.18, 0.24)
      x.lineTo(-0.1, 0.24)
      x.quadraticCurveTo(-0.12, 0.34, -0.02, 0.46)
      x.fill()
    } else {
      x.fillStyle = metal(x, -0.2, 0, 0.3, 0, boy ? STEEL : ['#ffffff', '#e6ecf6', '#aab6cc'])
      x.beginPath()
      x.moveTo(-0.15, 0.47)
      x.lineTo(-0.2, 0.28)
      x.quadraticCurveTo(0.05, 0.22, 0.3, 0.28)
      x.lineTo(0.26, 0.47)
      x.closePath()
      x.fill()
    }
    // ---- 胸甲 / 上衣 ----
    x.fillStyle = metal(x, -0.15, 0.8, 0.32, 0.4, bodyTop)
    x.beginPath()
    x.moveTo(-0.13, 0.42)
    x.bezierCurveTo(-0.2, 0.55, -0.18, 0.74, -0.06, 0.81)
    x.quadraticCurveTo(0.08, 0.86, 0.2, 0.8)
    x.bezierCurveTo(0.3, 0.72, 0.33, 0.55, 0.25, 0.42)
    x.closePath()
    x.fill()
    x.fillStyle = 'rgba(255,255,255,.55)'
    x.beginPath()
    x.moveTo(-0.08, 0.5)
    x.quadraticCurveTo(-0.12, 0.66, -0.02, 0.77)
    x.quadraticCurveTo(-0.04, 0.64, -0.02, 0.5)
    x.fill()
    if (boy) {
      x.strokeStyle = 'rgba(60,70,95,.5)'
      x.lineWidth = 0.012
      x.beginPath()
      x.moveTo(0.12, 0.45)
      x.quadraticCurveTo(0.17, 0.62, 0.13, 0.79)
      x.stroke()
      x.fillStyle = metal(x, 0, 0.67, 0, 0.57, GOLD)
      x.beginPath()
      x.arc(0.15, 0.62, 0.055, 0, TAU)
      x.fill()
      x.fillStyle = css(main)
      x.beginPath()
      x.arc(0.15, 0.62, 0.035, 0, TAU)
      x.fill()
    } else if (girl) {
      x.fillStyle = '#ffe36b'
      starPath(x, 0.15, 0.64, 0.065, 0.028)
      x.fill()
      x.fillStyle = '#ffffff'
      x.beginPath()
      x.ellipse(0.1, 0.75, 0.09, 0.035, 0, 0, TAU)
      x.fill()
    } else {
      x.fillStyle = css(lighten(main, 0.4))
      x.beginPath()
      x.arc(0.15, 0.62, 0.045, 0, TAU)
      x.fill()
      x.strokeStyle = css(main)
      x.lineWidth = 0.02
      x.stroke()
    }
    // 腰带
    x.fillStyle = boy ? metal(x, 0, 0.47, 0, 0.41, GOLD) : girl ? '#ffffff' : css(main)
    roundRect(x, -0.15, 0.41, 0.42, 0.055, 0.025)
    x.fill()
  }
  function ponytail(side, t) {
    // side -1 = 远侧（在头后面），1 = 近侧；外层发色粗、内层浅色挑染细，两层相位错开
    const bx = side < 0 ? 0.0 : -0.24
    const by = side < 0 ? 1.27 : 1.2
    const w0 = side < 0 ? 0.11 : 0.13
    for (const layer of [0, 1]) {
      const ph = t * 3 + side + layer * 1.3
      const wv = Math.sin(ph) * 0.05
      const fl = Math.max(0, wind) * 0.25
      const tx = bx - 0.34 - fl - layer * 0.04
      const ty = by - 0.5 + wv
      const wd = layer ? w0 * 0.45 : w0
      x.fillStyle = layer ? '#e4a27c' : side < 0 ? '#5a2c1c' : '#7a4430'
      x.beginPath()
      x.moveTo(bx, by + wd * 0.5)
      x.bezierCurveTo(bx - 0.2, by + 0.08 + wv, tx + 0.05, ty + 0.3, tx, ty)
      x.bezierCurveTo(tx + 0.12, ty + 0.25 - wv, bx - 0.08, by - 0.12, bx + 0.02, by - wd * 0.5)
      x.closePath()
      x.fill()
    }
  }
  function heroHead(t, face) {
    const hx = 0.04
    const hy = 1.06
    const R = 0.3
    // 女生：后脑头发
    if (girl) {
      x.fillStyle = '#6a3424'
      x.beginPath()
      x.ellipse(hx - 0.06, hy - 0.02, R * 1.08, R * 1.12, 0, 0, TAU)
      x.fill()
    }
    // 头盔（男生）在脸后面的部分
    if (boy) {
      x.fillStyle = metal(x, hx - R, hy + R, hx + R, hy - R, STEEL)
      x.beginPath()
      x.arc(hx, hy, R * 1.15, 0, TAU)
      x.fill()
      // 羽饰：从头顶后方往后飘
      const fl = Math.max(0, wind)
      const wv = Math.sin(t * 3.4) * 0.05
      x.fillStyle = metal(x, hx, hy + 0.4, hx - 0.6, hy - 0.1, [css(lighten(main, 0.4)), css(main), css(darken(main, 0.35))])
      x.beginPath()
      x.moveTo(hx - 0.06, hy + R * 1.12)
      x.bezierCurveTo(hx - 0.3, hy + 0.55 + wv, hx - 0.55 - fl * 0.2, hy + 0.3 + wv, hx - 0.62 - fl * 0.3, hy - 0.02 + wv)
      x.bezierCurveTo(hx - 0.5, hy + 0.12, hx - 0.38, hy + 0.2, hx - 0.2, hy + R * 0.95)
      x.closePath()
      x.fill()
    }
    // 脸：皮肤
    x.save()
    x.beginPath()
    if (boy) {
      // 头盔开口：只露出朝右前方的一块脸
      x.ellipse(hx + 0.08, hy - 0.05, R * 0.82, R * 0.78, 0, 0, TAU)
    } else x.arc(hx, hy, R, 0, TAU)
    x.clip()
    const sk = x.createRadialGradient(hx + 0.08, hy + 0.06, 0.02, hx, hy, R * 1.1)
    sk.addColorStop(0, '#fff3ea')
    sk.addColorStop(0.7, '#ffdcc6')
    sk.addColorStop(1, '#f0b49a')
    x.fillStyle = sk
    x.fillRect(hx - R * 1.2, hy - R * 1.2, R * 2.4, R * 2.4)
    // 眼睛（往右看魔王）
    for (const [ex, s] of [[hx + 0.06, 0.9], [hx + 0.2, 0.78]]) {
      const ey = hy - 0.03
      if (face === 'hurt' || face === 'blink') {
        x.strokeStyle = '#2a2035'
        x.lineWidth = 0.022
        x.beginPath()
        if (face === 'hurt') {
          x.moveTo(ex - 0.035 * s, ey + 0.035)
          x.lineTo(ex + 0.03 * s, ey)
          x.lineTo(ex - 0.035 * s, ey - 0.035)
        } else {
          x.moveTo(ex - 0.04 * s, ey)
          x.quadraticCurveTo(ex, ey - 0.02, ex + 0.04 * s, ey)
        }
        x.stroke()
        continue
      }
      if (face === 'happy') {
        x.strokeStyle = '#2a2035'
        x.lineWidth = 0.022
        x.beginPath()
        x.arc(ex, ey - 0.01, 0.035 * s, 0.2, Math.PI - 0.2)
        x.stroke()
        continue
      }
      x.fillStyle = '#2a2035'
      x.beginPath()
      x.ellipse(ex, ey, 0.045 * s, 0.07, 0, 0, TAU)
      x.fill()
      const ig = x.createLinearGradient(0, ey + 0.06, 0, ey - 0.06)
      ig.addColorStop(0, girl ? '#7a3aa0' : '#2a4a8a')
      ig.addColorStop(1, girl ? '#ff9ad8' : '#7ad0ff')
      x.fillStyle = ig
      x.beginPath()
      x.ellipse(ex + 0.008, ey - 0.012, 0.032 * s, 0.05, 0, 0, TAU)
      x.fill()
      x.fillStyle = '#fff'
      x.beginPath()
      x.arc(ex + 0.012, ey + 0.028, 0.016, 0, TAU)
      x.fill()
      x.beginPath()
      x.arc(ex - 0.012, ey - 0.03, 0.008, 0, TAU)
      x.fill()
      // 眉
      x.strokeStyle = '#3a2620'
      x.lineWidth = 0.018
      x.beginPath()
      const fo = face === 'focus' ? -0.015 : 0
      x.moveTo(ex - 0.04 * s, ey + 0.1 + fo)
      x.lineTo(ex + 0.04 * s, ey + 0.1 - fo)
      x.stroke()
    }
    x.fillStyle = 'rgba(255,120,140,.45)'
    x.beginPath()
    x.ellipse(hx + 0.0, hy - 0.11, 0.045, 0.025, 0, 0, TAU)
    x.fill()
    x.strokeStyle = '#a0504a'
    x.lineWidth = 0.016
    x.beginPath()
    if (face === 'hurt') x.arc(hx + 0.14, hy - 0.16, 0.02, 0, TAU)
    else x.arc(hx + 0.14, hy - 0.13, 0.03, -Math.PI * 0.85, -Math.PI * 0.15)
    x.stroke()
    x.restore()
    if (boy) {
      // 额带 + 冠脊 + 护颊
      x.strokeStyle = metal(x, 0, hy + 0.2, 0, hy + 0.1, GOLD)
      x.lineWidth = 0.05
      x.beginPath()
      x.arc(hx + 0.08, hy - 0.05, R * 0.84, Math.PI * 0.03, Math.PI * 0.72)
      x.stroke()
      x.fillStyle = metal(x, hx, hy + R * 1.4, hx, hy + R, GOLD)
      x.beginPath()
      x.moveTo(hx - R * 0.9, hy + R * 0.7)
      x.quadraticCurveTo(hx - R * 0.6, hy + R * 1.38, hx + R * 0.1, hy + R * 1.33)
      x.quadraticCurveTo(hx + R * 0.6, hy + R * 1.3, hx + R * 0.8, hy + R * 0.9)
      x.quadraticCurveTo(hx + 0.05, hy + R * 1.15, hx - R * 0.9, hy + R * 0.7)
      x.fill()
      x.fillStyle = 'rgba(255,255,255,.6)'
      x.beginPath()
      x.ellipse(hx - R * 0.45, hy + R * 0.55, R * 0.35, R * 0.16, 0.5, 0, TAU)
      x.fill()
      x.fillStyle = metal(x, hx - 0.1, 0, hx + 0.05, 0, STEEL.slice(1))
      x.beginPath()
      x.ellipse(hx - 0.1, hy - 0.16, 0.07, 0.13, 0.15, 0, TAU)
      x.fill()
    } else if (girl) {
      // 刘海
      x.fillStyle = '#7a4430'
      x.beginPath()
      x.moveTo(hx - R * 1.02, hy + 0.02)
      x.quadraticCurveTo(hx - R * 0.95, hy + R * 1.1, hx + 0.05, hy + R * 1.06)
      x.quadraticCurveTo(hx + R * 0.95, hy + R * 0.9, hx + R * 1.0, hy + 0.02)
      x.quadraticCurveTo(hx + R * 0.7, hy + 0.2, hx + R * 0.45, hy + 0.08)
      x.quadraticCurveTo(hx + R * 0.25, hy + 0.2, hx + 0.0, hy + 0.1)
      x.quadraticCurveTo(hx - R * 0.4, hy + 0.22, hx - R * 0.75, hy + 0.05)
      x.closePath()
      x.fill()
      // 星光发冠
      x.strokeStyle = metal(x, 0, hy + 0.3, 0, hy + 0.2, GOLD)
      x.lineWidth = 0.035
      x.beginPath()
      x.arc(hx, hy - 0.02, R * 0.98, Math.PI * 0.2, Math.PI * 0.8)
      x.stroke()
      x.save()
      x.globalCompositeOperation = 'lighter'
      const sg = x.createRadialGradient(hx + 0.05, hy + 0.3, 0, hx + 0.05, hy + 0.3, 0.18)
      sg.addColorStop(0, 'rgba(255,230,140,.9)')
      sg.addColorStop(1, 'rgba(255,230,140,0)')
      x.fillStyle = sg
      x.fillRect(hx - 0.15, hy + 0.1, 0.4, 0.4)
      x.restore()
      x.fillStyle = '#fff1a0'
      starPath(x, hx + 0.05, hy + 0.3, 0.085, 0.036)
      x.fill()
      for (const s of [-1, 1]) {
        x.fillStyle = css(alt)
        x.beginPath()
        x.arc(hx + 0.05 + s * 0.14, hy + 0.26, 0.025, 0, TAU)
        x.fill()
      }
      ponytail(1, t)
    } else {
      // 短发 + 透明圆头盔 + 天线星星
      x.fillStyle = '#4a3428'
      x.beginPath()
      x.arc(hx, hy, R * 1.02, Math.PI * 0.08, Math.PI * 0.95)
      x.quadraticCurveTo(hx - 0.05, hy + 0.12, hx + R * 0.98, hy + 0.06)
      x.fill()
      x.fillStyle = 'rgba(210,240,255,.18)'
      x.strokeStyle = 'rgba(255,255,255,.75)'
      x.lineWidth = 0.02
      x.beginPath()
      x.arc(hx, hy + 0.02, 0.4, 0, TAU)
      x.fill()
      x.stroke()
      x.strokeStyle = 'rgba(255,255,255,.7)'
      x.lineWidth = 0.035
      x.beginPath()
      x.arc(hx, hy + 0.02, 0.34, Math.PI * 0.6, Math.PI * 0.85)
      x.stroke()
      x.strokeStyle = '#c9d2de'
      x.lineWidth = 0.016
      x.beginPath()
      x.moveTo(hx + 0.12, hy + 0.39)
      x.quadraticCurveTo(hx + 0.14, hy + 0.5, hx + 0.2, hy + 0.58)
      x.stroke()
      x.fillStyle = '#ffe36b'
      starPath(x, hx + 0.2, hy + 0.6, 0.06, 0.026)
      x.fill()
      x.fillStyle = '#eef2fa'
      roundRect(x, hx - 0.26, hy - 0.36, 0.52, 0.08, 0.04)
      x.fill()
    }
  }
  function weapon(P, tierCol) {
    // 剑身沿局部 +x，握柄在原点左边
    x.save()
    x.translate(P.gx + P.dx, P.gy + P.dy)
    x.rotate(P.phi)
    if (boy) {
      x.fillStyle = '#7a4f2e'
      roundRect(x, -0.27, -0.03, 0.27, 0.06, 0.03)
      x.fill()
      x.fillStyle = metal(x, 0, 0.05, 0, -0.05, GOLD)
      x.beginPath()
      x.arc(-0.29, 0, 0.045, 0, TAU)
      x.fill()
      // 刃边光晕
      x.save()
      x.globalCompositeOperation = 'lighter'
      x.fillStyle = tierCol
      x.globalAlpha = 0.35
      x.beginPath()
      x.moveTo(0.02, -0.1)
      x.lineTo(0.36, -0.115)
      x.quadraticCurveTo(0.8, -0.11, 1.08, 0)
      x.quadraticCurveTo(0.8, 0.11, 0.36, 0.115)
      x.lineTo(0.02, 0.1)
      x.closePath()
      x.fill()
      x.restore()
      x.fillStyle = metal(x, 0, 0.085, 0, -0.085, ['#ffffff', '#e2e8f2', '#9aa6bc', '#ffffff', '#7a869e'])
      x.beginPath()
      x.moveTo(0.03, -0.072)
      x.lineTo(0.34, -0.084)
      x.quadraticCurveTo(0.78, -0.08, 1.02, 0)
      x.quadraticCurveTo(0.78, 0.08, 0.34, 0.084)
      x.lineTo(0.03, 0.072)
      x.closePath()
      x.fill()
      // 符文
      x.save()
      x.globalCompositeOperation = 'lighter'
      x.strokeStyle = tierCol
      x.lineWidth = 0.018
      x.lineCap = 'round'
      for (let i = 0; i < 5; i++) {
        const rx = 0.16 + i * 0.13
        x.beginPath()
        if (i % 2) {
          x.moveTo(rx - 0.03, -0.025)
          x.lineTo(rx + 0.03, 0.025)
          x.moveTo(rx + 0.03, -0.025)
          x.lineTo(rx - 0.03, 0.025)
        } else x.arc(rx, 0, 0.025, 0, TAU)
        x.stroke()
      }
      x.restore()
      x.fillStyle = metal(x, 0, 0.05, 0, -0.05, GOLD)
      x.beginPath()
      x.moveTo(0.0, -0.2)
      x.quadraticCurveTo(-0.05, -0.1, -0.03, 0)
      x.quadraticCurveTo(-0.05, 0.1, 0.0, 0.2)
      x.quadraticCurveTo(0.06, 0.1, 0.05, 0)
      x.quadraticCurveTo(0.06, -0.1, 0.0, -0.2)
      x.fill()
    } else if (girl) {
      x.fillStyle = metal(x, 0, 0.03, 0, -0.03, ['#ffffff', '#e8eef8', '#b8c2d8'])
      roundRect(x, -0.32, -0.024, 1.0, 0.048, 0.024)
      x.fill()
      x.strokeStyle = '#ffd54a'
      x.lineWidth = 0.012
      x.beginPath()
      for (let i = 0; i <= 24; i++) {
        const px = -0.3 + i * 0.04
        const py = Math.sin(i * 1.3) * 0.03
        if (i) x.lineTo(px, py)
        else x.moveTo(px, py)
      }
      x.stroke()
      x.strokeStyle = metal(x, 0.9, 0.2, 0.9, -0.2, GOLD)
      x.lineWidth = 0.035
      x.beginPath()
      x.arc(0.9, 0, 0.17, Math.PI * 0.8, Math.PI * 2.2)
      x.stroke()
      x.save()
      x.globalCompositeOperation = 'lighter'
      const g = x.createRadialGradient(0.9, 0, 0, 0.9, 0, 0.36)
      g.addColorStop(0, 'rgba(255,170,230,.95)')
      g.addColorStop(1, 'rgba(255,170,230,0)')
      x.fillStyle = g
      x.fillRect(0.54, -0.36, 0.72, 0.72)
      x.restore()
      x.fillStyle = '#ffe0f4'
      starPath(x, 0.9, 0, 0.15, 0.065)
      x.fill()
      x.fillStyle = '#ffffff'
      starPath(x, 0.9, 0, 0.08, 0.035)
      x.fill()
    } else {
      x.fillStyle = metal(x, 0, 0.04, 0, -0.04, ['#ffffff', '#dfe6f2', '#9aa6bc'])
      roundRect(x, -0.24, -0.032, 0.25, 0.064, 0.03)
      x.fill()
      x.fillStyle = css(main)
      roundRect(x, -0.18, -0.036, 0.05, 0.072, 0.015)
      x.fill()
      x.save()
      x.globalCompositeOperation = 'lighter'
      x.strokeStyle = tierCol
      x.globalAlpha = 0.55
      x.lineCap = 'round'
      x.lineWidth = 0.14
      x.beginPath()
      x.moveTo(0.05, 0)
      x.lineTo(0.88, 0)
      x.stroke()
      x.globalAlpha = 1
      x.strokeStyle = '#ffffff'
      x.lineWidth = 0.055
      x.stroke()
      x.restore()
      x.fillStyle = '#ffe36b'
      starPath(x, 0.92, 0, 0.07, 0.03)
      x.fill()
    }
    x.restore()
  }
  /** 局部点（握柄上）→ 勇者坐标 */
  function onGrip(P, d) {
    return [P.gx + P.dx + Math.cos(P.phi) * d, P.gy + P.dy + Math.sin(P.phi) * d]
  }
  function drawHero(P, fx, floor, U, t, face, tierCol) {
    x.save()
    x.translate(fx, floor)
    x.scale(U, -U)
    // 影子
    x.fillStyle = 'rgba(0,0,0,.32)'
    x.beginPath()
    x.ellipse(P.dx + 0.05, 0.0, 0.42, 0.06, 0, 0, TAU)
    x.fill()
    const hA = onGrip(P, -0.07)
    const hB = onGrip(P, -0.19)
    // 身体（含前倾）坐标系
    const lean = (fn) => {
      x.save()
      x.translate(P.dx, P.dy + 0.3)
      x.rotate(P.lean)
      x.translate(0, -0.3)
      fn()
      x.restore()
    }
    const bodyPt = (px, py) => {
      const c = Math.cos(P.lean)
      const s = Math.sin(P.lean)
      const yy = py - 0.3
      return [P.dx + px * c - yy * s, P.dy + 0.3 + px * s + yy * c]
    }
    const shN = bodyPt(-0.05, 0.71)
    const shF = bodyPt(0.15, 0.72)
    const armU = boy ? '#3e4766' : girl ? css(main) : '#eef2fa'
    const armL = boy ? metal(x, 0, 0.8, 0, 0.3, STEEL) : girl ? '#ffffff' : '#e2e8f4'
    const handC = boy ? '#c9d3e2' : girl ? '#ffffff' : css(main)
    // 远侧手臂（身体后面）
    const eF = ik(shF, hB, 0.2, 0.2)
    limb(x, shF, eF, 0.05, 0.048, css(darken(boy ? [0.24, 0.27, 0.4] : girl ? main : [0.93, 0.95, 0.98], 0.25)))
    limb(x, eF, hB, 0.048, 0.044, css(darken(boy ? [0.62, 0.67, 0.76] : [0.93, 0.95, 0.98], 0.2)))
    lean(() => {
      heroBody(P, t)
      x.save()
      heroHead(t, face)
      x.restore()
    })
    weapon(P, tierCol)
    // 近侧手臂 + 肩甲 + 两只手（压在剑柄上，看起来是双手握剑）
    const eN = ik(shN, hA, 0.2, 0.2)
    limb(x, shN, eN, 0.058, 0.052, armU)
    limb(x, eN, hA, 0.052, 0.048, armL)
    lean(() => {
      if (boy) {
        x.fillStyle = metal(x, -0.05, 0.85, -0.05, 0.62, STEEL)
        x.beginPath()
        x.ellipse(-0.05, 0.73, 0.13, 0.1, -0.25, Math.PI * 0.95, Math.PI * 2.1, true)
        x.closePath()
        x.fill()
        x.strokeStyle = '#ffd54a'
        x.lineWidth = 0.022
        x.beginPath()
        x.ellipse(-0.05, 0.73, 0.13, 0.1, -0.25, Math.PI * 0.95, Math.PI * 2.1, true)
        x.stroke()
      } else {
        x.fillStyle = girl ? metal(x, 0, 0.82, 0, 0.62, [css(lighten(main, 0.4)), css(main)]) : '#f6f8fc'
        x.beginPath()
        x.ellipse(-0.05, 0.72, 0.1, 0.085, 0, 0, TAU)
        x.fill()
      }
    })
    for (const hh of [hB, hA]) {
      x.fillStyle = handC
      x.strokeStyle = 'rgba(30,30,50,.35)'
      x.lineWidth = 0.012
      x.beginPath()
      x.arc(hh[0], hh[1], 0.066, 0, TAU)
      x.fill()
      x.stroke()
    }
    // 盾（打错字时举起）
    if (model.block > 0.04) {
      const k = Math.min(1, model.block * 2.4)
      const sx = 0.62 + P.dx
      const sy = 0.76 + P.dy
      x.save()
      x.globalCompositeOperation = 'lighter'
      const g = x.createRadialGradient(sx, sy, 0.1, sx, sy, 0.6)
      g.addColorStop(0, `rgba(170,225,255,${0.7 * k})`)
      g.addColorStop(1, 'rgba(170,225,255,0)')
      x.fillStyle = g
      x.fillRect(sx - 0.6, sy - 0.6, 1.2, 1.2)
      x.restore()
      x.fillStyle = metal(x, sx - 0.2, sy + 0.3, sx + 0.2, sy - 0.3, [css(lighten(main, 0.4)), css(main), css(darken(main, 0.4))])
      x.beginPath()
      x.ellipse(sx, sy, 0.13 * (0.6 + k * 0.4), 0.3 * (0.6 + k * 0.4), 0, 0, TAU)
      x.fill()
      x.strokeStyle = '#ffd54a'
      x.lineWidth = 0.035
      x.stroke()
      x.fillStyle = '#bff4ff'
      starPath(x, sx + 0.02, sy, 0.07, 0.03)
      x.fill()
    }
    x.restore()
    // 刀光：记下剑根、剑尖的屏幕位置
    const tipL = boy ? 1.02 : girl ? 0.92 : 0.9
    const baseL = girl ? 0.5 : 0.08
    const tp = onGrip(P, tipL)
    const bp = onGrip(P, baseL)
    return { tip: [fx + tp[0] * U, floor - tp[1] * U], base: [fx + bp[0] * U, floor - bp[1] * U], head: [fx + P.dx * U, floor - (P.dy + 1.5) * U] }
  }
  function drawTrail(col) {
    if (trail.length < 2) return
    x.save()
    x.globalCompositeOperation = 'lighter'
    const layers = [[0.05, 1.2, 0.22, col], [0.35, 1.08, 0.5, col], [0.75, 1.0, 0.8, '#ffffff']]
    for (const [a, b, al, c] of layers) {
      x.fillStyle = c
      for (let i = 0; i < trail.length - 1; i++) {
        const p = trail[i]
        const q = trail[i + 1]
        const k = 1 - i / trail.length
        x.globalAlpha = al * k * k
        const P0 = [p.b[0] + (p.t[0] - p.b[0]) * a, p.b[1] + (p.t[1] - p.b[1]) * a]
        const P1 = [p.b[0] + (p.t[0] - p.b[0]) * b, p.b[1] + (p.t[1] - p.b[1]) * b]
        const Q0 = [q.b[0] + (q.t[0] - q.b[0]) * a, q.b[1] + (q.t[1] - q.b[1]) * a]
        const Q1 = [q.b[0] + (q.t[0] - q.b[0]) * b, q.b[1] + (q.t[1] - q.b[1]) * b]
        x.beginPath()
        x.moveTo(P0[0], P0[1])
        x.lineTo(P1[0], P1[1])
        x.lineTo(Q1[0], Q1[1])
        x.lineTo(Q0[0], Q0[1])
        x.closePath()
        x.fill()
      }
    }
    x.restore()
  }

  /* ================= 魔王（画到离屏画布 bc：y 向上，单位 = B 像素） ================= */
  function faceImg(f, k) {
    const key = f + k
    if (!faceCache[key]) {
      const c = makeCanvas(256, 128)
      paintBossFace(c.getContext('2d'), 256, 128, k, FORMS[f].iris)
      faceCache[key] = c
    }
    return faceCache[key]
  }
  function paintBoss(b, Bp, F, fk) {
    const f = model.form
    const t = model.t
    const cw = Bp * 3.6
    const ch = Bp * 3.1
    if (bc.width !== Math.ceil(cw) || bc.height !== Math.ceil(ch)) {
      bc = makeCanvas(cw, ch)
      wc = makeCanvas(cw, ch)
    }
    b = bc.getContext('2d')
    b.setTransform(1, 0, 0, 1, 0, 0)
    b.clearRect(0, 0, bc.width, bc.height)
    b.translate(bc.width / 2, bc.height - Bp * 0.12)
    b.scale(Bp, -Bp)
    const body = F.body
    const wh = 0
    void wh
    // ---- 身后：披风（第 4 阶段）、龙翼（第 3 阶段）、符文环后半圈 ----
    if (f === 3) {
      const wv = Math.sin(t * 2.6) * 0.05
      const g = b.createLinearGradient(0, 1.8, 0, 0)
      g.addColorStop(0, '#7a0f26')
      g.addColorStop(1, '#2a0410')
      b.fillStyle = g
      b.beginPath()
      b.moveTo(-0.7, 1.7)
      b.quadraticCurveTo(-1.25, 0.9, -1.4 + wv, 0.05)
      b.quadraticCurveTo(0, -0.05, 1.4 - wv, 0.05)
      b.quadraticCurveTo(1.25, 0.9, 0.7, 1.7)
      b.closePath()
      b.fill()
      b.fillStyle = '#ffe9a0'
      for (let i = 0; i < 16; i++) {
        const sx = Math.sin(i * 12.9) * 1.1
        const sy = 0.15 + ((i * 0.37) % 1.4)
        b.globalAlpha = 0.5 + 0.5 * Math.sin(t * 3 + i)
        b.fillRect(sx, sy, 0.025, 0.025)
      }
      b.globalAlpha = 1
      ringHalf(b, t, false)
    }
    if (f === 2) {
      for (const s of [-1, 1]) {
        const fl = 1 + Math.sin(t * 5.5) * 0.18
        b.save()
        b.translate(s * 0.55, 1.3)
        b.scale(s * fl, 1)
        b.fillStyle = metal(b, 0, 1, 1.3, 0, ['#5a3488', '#3a1f5a', '#1e0f30'])
        b.beginPath()
        b.moveTo(0, 0)
        b.quadraticCurveTo(0.5, 0.75, 1.35, 0.95)
        b.lineTo(1.15, 0.55)
        b.quadraticCurveTo(1.05, 0.4, 1.2, 0.2)
        b.quadraticCurveTo(0.95, 0.12, 0.98, -0.12)
        b.quadraticCurveTo(0.7, -0.05, 0.62, -0.32)
        b.quadraticCurveTo(0.35, -0.12, 0, 0)
        b.fill()
        b.strokeStyle = '#1a0a28'
        b.lineWidth = 0.03
        b.stroke()
        b.restore()
      }
    }
    // ---- 果冻身体：外层渐变 ----
    const shape = () => {
      b.beginPath()
      b.moveTo(-0.95, 0.03)
      b.bezierCurveTo(-1.22, 0.28, -1.22, 1.2, -0.76, 1.6)
      b.bezierCurveTo(-0.45, 1.93, 0.45, 1.93, 0.76, 1.6)
      b.bezierCurveTo(1.22, 1.2, 1.22, 0.28, 0.95, 0.03)
      // 底边一圈「融化」的波浪
      for (let i = 0; i <= 6; i++) {
        const xx = 0.95 - (i / 6) * 1.9
        b.quadraticCurveTo(xx + 0.16, -0.06 + Math.sin(t * 3 + i) * 0.015, xx, 0.03)
      }
      b.closePath()
    }
    const g = b.createRadialGradient(-0.35, 1.35, 0.1, 0, 0.8, 1.35)
    g.addColorStop(0, css(lighten(F.body2, 0.3)))
    g.addColorStop(0.45, css(body))
    g.addColorStop(1, css(darken(body, 0.45)))
    b.globalAlpha = 0.95
    b.fillStyle = g
    shape()
    b.fill()
    b.globalAlpha = 1
    b.save()
    shape()
    b.clip()
    // 内层渐变：底部暗、上面亮的半透明层
    const ig = b.createLinearGradient(0, 0, 0, 1.9)
    ig.addColorStop(0, 'rgba(0,0,0,.28)')
    ig.addColorStop(0.55, 'rgba(255,255,255,0)')
    ig.addColorStop(1, 'rgba(255,255,255,.28)')
    b.fillStyle = ig
    b.fillRect(-1.3, 0, 2.6, 2)
    // 发光内核
    b.globalCompositeOperation = 'lighter'
    const pulse = 0.85 + Math.sin(t * 5) * 0.15
    const cg = b.createRadialGradient(0.05, 0.8, 0, 0.05, 0.8, 0.8 * pulse)
    cg.addColorStop(0, `rgba(${(F.core[0] * 255) | 0},${(F.core[1] * 255) | 0},${(F.core[2] * 255) | 0},.95)`)
    cg.addColorStop(0.35, `rgba(${(F.core[0] * 255) | 0},${(F.core[1] * 255) | 0},${(F.core[2] * 255) | 0},.45)`)
    cg.addColorStop(1, 'rgba(0,0,0,0)')
    b.fillStyle = cg
    b.fillRect(-1.2, 0, 2.4, 1.8)
    // 气泡（第 1 阶段）
    if (f === 0) {
      b.fillStyle = 'rgba(230,255,215,.55)'
      for (let i = 0; i < 7; i++) {
        const k = (t * (0.25 + (i % 3) * 0.08) + i * 0.17) % 1
        b.globalAlpha = Math.sin(k * Math.PI) * 0.8
        b.beginPath()
        b.arc(Math.sin(i * 7.3) * 0.55 * (1 - k * 0.4), 0.25 + k * 1.35, 0.05 + (i % 3) * 0.02, 0, TAU)
        b.fill()
      }
      b.globalAlpha = 1
    }
    b.globalCompositeOperation = 'source-over'
    // 岩甲 + 熔岩裂纹（第 2 阶段）
    if (f === 1) {
      for (const [px, py, s] of [[-0.75, 1.1, 1.1], [0.62, 1.32, 1], [-0.2, 1.6, 0.8], [0.85, 0.55, 1.1], [-0.95, 0.45, 0.9]]) {
        b.fillStyle = metal(b, px, py + 0.2, px, py - 0.2, ['#6a5048', '#3a2c28', '#22180f'])
        b.beginPath()
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + px
          const r = (0.2 + Math.sin(i * 3.1 + px * 5) * 0.05) * s
          b.lineTo(px + Math.cos(a) * r * 1.3, py + Math.sin(a) * r * 0.8)
        }
        b.closePath()
        b.fill()
        b.strokeStyle = `rgba(255,${(140 + Math.sin(t * 4) * 50) | 0},40,.9)`
        b.lineWidth = 0.025
        b.beginPath()
        b.moveTo(px - 0.1 * s, py + 0.05)
        b.lineTo(px, py - 0.03)
        b.lineTo(px + 0.12 * s, py + 0.04)
        b.stroke()
      }
    }
    b.restore()
    // 外轮廓 + 高光
    b.strokeStyle = css(darken(body, 0.55))
    b.lineWidth = 0.035
    shape()
    b.stroke()
    b.fillStyle = 'rgba(255,255,255,.55)'
    b.beginPath()
    b.ellipse(-0.55, 1.35, 0.26, 0.11, 0.7, 0, TAU)
    b.fill()
    b.beginPath()
    b.arc(-0.78, 1.08, 0.05, 0, TAU)
    b.fill()
    // ---- 角、背刺（第 3 阶段）----
    if (f === 2) {
      for (const s of [-1, 1]) {
        b.fillStyle = metal(b, 0, 1.6, 0, 2.3, ['#2a1838', '#4a2a5a', '#ffd26b'])
        b.beginPath()
        b.moveTo(s * 0.42, 1.68)
        b.quadraticCurveTo(s * 0.6, 2.05, s * 0.95, 2.22)
        b.quadraticCurveTo(s * 0.7, 1.95, s * 0.62, 1.58)
        b.closePath()
        b.fill()
      }
    }
    // ---- 紫晶簇（第 4 阶段）----
    if (f === 3) {
      for (const [px, py, rz, s] of [[-0.8, 1.25, 0.7, 0.9], [0.82, 1.2, -0.75, 1.0], [-0.4, 1.72, 0.35, 0.7], [0.45, 1.74, -0.3, 0.75]]) {
        b.save()
        b.translate(px, py)
        b.rotate(rz)
        b.scale(s, s)
        b.fillStyle = metal(b, -0.12, 0, 0.12, 0, ['#f0d0ff', '#c07aff', '#7a2ad0'])
        b.beginPath()
        b.moveTo(-0.12, 0)
        b.lineTo(-0.13, 0.3)
        b.lineTo(0, 0.6)
        b.lineTo(0.13, 0.3)
        b.lineTo(0.12, 0)
        b.closePath()
        b.fill()
        b.fillStyle = 'rgba(255,255,255,.5)'
        b.beginPath()
        b.moveTo(-0.07, 0.05)
        b.lineTo(-0.08, 0.3)
        b.lineTo(0, 0.55)
        b.lineTo(-0.02, 0.3)
        b.closePath()
        b.fill()
        b.restore()
      }
    }
    // ---- 脸：杏眼竖瞳（离屏画好的贴图，y 轴翻回来画）----
    const fimg = faceImg(f, fk)
    b.save()
    b.translate(-0.2, 0.9)
    b.scale(1, -1)
    b.drawImage(fimg, -0.78, -0.39, 1.56, 0.78)
    b.restore()
    // 粗眉
    const tilt = fk === 'calm' ? 0.12 : fk === 'hurt' ? -0.25 : fk === 'down' ? -0.35 : 0.38
    for (const s of [-1, 1]) {
      b.save()
      b.translate(-0.2 + s * 0.34, 1.32)
      b.rotate(s * -tilt)
      b.fillStyle = css(darken(body, 0.65))
      b.beginPath()
      b.moveTo(-0.24, -0.02)
      b.quadraticCurveTo(0, 0.1, 0.24, 0.02)
      b.quadraticCurveTo(0, 0.0, -0.24, -0.02)
      b.lineTo(-0.24, -0.05)
      b.quadraticCurveTo(0, 0.04, 0.24, -0.02)
      b.closePath()
      b.fill()
      b.restore()
    }
    // ---- 皇冠：渐变金 + 五个冠尖 + 宝石 ----
    b.save()
    b.translate(0, 1.84 + Math.max(0, model.hop.x) * 0.045 + (model.dead ? Math.min(2, model.dead) * 0.8 : 0))
    b.rotate(-0.12 - clamp(model.crown.x * 0.03, -0.35, 0.35))
    const cs = f >= 3 ? 1.35 : 1
    b.scale(cs, cs)
    const cg2 = metal(b, 0, 0.42, 0, 0, GOLD)
    b.fillStyle = cg2
    b.beginPath()
    b.moveTo(-0.46, 0)
    const tips = [[-0.46, 0.3], [-0.23, 0.38], [0, 0.46], [0.23, 0.38], [0.46, 0.3]]
    for (let i = 0; i < tips.length; i++) {
      const [tx, ty] = tips[i]
      if (i) b.lineTo(tx - 0.115, 0.16)
      b.lineTo(tx, ty)
    }
    b.lineTo(0.46, 0)
    b.closePath()
    b.fill()
    b.strokeStyle = '#8a5a08'
    b.lineWidth = 0.025
    b.stroke()
    b.fillStyle = metal(b, 0, 0.12, 0, 0, ['#fff2b0', '#e8a820'])
    b.fillRect(-0.47, 0, 0.94, 0.11)
    const GEM = ['#ff3f6e', '#3fd2ff', '#7bff6e', '#ffd23f', '#b46bff']
    for (let i = 0; i < 5; i++) {
      const gx = -0.36 + i * 0.18
      b.fillStyle = GEM[i]
      b.beginPath()
      b.arc(gx, 0.055, 0.04, 0, TAU)
      b.fill()
      b.fillStyle = 'rgba(255,255,255,.8)'
      b.beginPath()
      b.arc(gx - 0.012, 0.07, 0.013, 0, TAU)
      b.fill()
    }
    for (const [tx, ty] of tips) {
      b.fillStyle = '#ffeaa0'
      b.beginPath()
      b.arc(tx, ty, 0.035, 0, TAU)
      b.fill()
    }
    b.restore()
    if (f === 3) ringHalf(b, t, true)
  }
  function ringHalf(b, t, front) {
    b.save()
    b.globalCompositeOperation = 'lighter'
    b.strokeStyle = 'rgba(255,210,63,.75)'
    b.lineWidth = 0.035
    for (let i = 0; i < 2; i++) {
      b.beginPath()
      const a0 = front ? 0 : Math.PI
      b.ellipse(0, 0.95 + i * 0.3, 1.45 + i * 0.25, 0.32, (i ? -0.12 : 0.1) + Math.sin(t + i) * 0.03, a0 + Math.PI, a0 + TAU)
      b.stroke()
    }
    b.restore()
  }

  /* ================= 每帧 ================= */
  function consume(geo) {
    for (const e of model.ev) {
      if (e.k === 'strike') {
        if (e.move === 'orb') orbs.push({ t: 0, from: geo.tip.slice(), data: e })
        else {
          qi.push({ t: 0, life: e.move === 'leap' ? 0.14 : 0.12, from: geo.tip.slice(), data: e, tilt: e.move === 'leap' ? -0.7 : e.move === 'triple' ? (e.i === 1 ? 0.6 : -0.45) : rnd(-0.35, 0.2), big: (e.move === 'leap' ? 1.7 : e.move === 'flick' ? 0.75 : 1.1) * (e.crit ? 1.3 : 1) })
          if (e.move === 'flick') lastFlick = model.t
        }
      } else if (e.k === 'meteor') {
        if (!met) met = { t: 0, data: { k: 'meteor', dmg: e.dmg, crit: true } }
      } else if (e.k === 'block') {
        const sx = geo.U * 0.62 + geo.fx
        const sy = geo.floor - geo.U * 0.76
        for (let i = 0; i < 20; i++) P.emit({ x: sx, y: sy + rnd(-12, 12), vx: rnd(30, 260), vy: rnd(-200, 40), g: 500, s: rnd(2, 4), c: i % 3 ? '#a8e0ff' : '#ffffff', life: 0.4, add: true })
        h.fl('格挡！', geo.fx + geo.U * 1.15, geo.floor - geo.U * 1.25, 'bad') // 盾的右上方，不压姓名牌
        model.shake = Math.max(model.shake, 0.06)
      } else if (e.k === 'form') {
        const f = FORMS[Math.min(3, e.i)]
        for (let i = 0; i < 60; i++) P.emit({ x: geo.bx + rnd(-60, 60), y: geo.floor - rnd(20, 160), vx: rnd(-160, 160), vy: rnd(-260, -40), g: 220, s: rnd(3, 5), c: css(f.aura), life: rnd(0.8, 1.4), add: true })
        model.shake = 0.15
      } else if (e.k === 'win') {
        for (let i = 0; i < 90; i++) P.emit({ x: rnd(0, W), y: H * 0.15, vx: rnd(-60, 60), vy: rnd(-160, 0), g: 220, s: rnd(3, 6), c: ['#ffd23f', '#ff6b8b', '#56c8ff', '#7bff6e', '#c58bff'][i % 5], life: rnd(1.5, 2.5) })
      }
    }
    model.ev.length = 0
  }
  function hitPoint(geo) {
    return [geo.bx - geo.Bp * 0.98, geo.floor - geo.Bp * (0.95 + rnd(-0.18, 0.28))]
  }
  function impact(e, at, geo) {
    const crit = !!e.crit
    const heavy = e.move === 'leap' || e.k === 'meteor'
    model.impact(crit, heavy)
    P.burst(at[0], at[1], '#ffe066', crit || heavy ? 24 : 12, crit ? 320 : 240, 3.5, 0.45)
    P.burst(at[0], at[1], girl ? '#ff9ad8' : '#8fe9ff', crit || heavy ? 12 : 6, 200, 3, 0.35)
    P.burst(at[0], at[1], '#ffffff', 6, 360, 2, 0.25)
    pops.push({ x: at[0], y: at[1], t: 0, big: crit || heavy ? 1.6 : 1 })
    for (const o of dmg) if (o.on) o.slot++
    const d = dmg[dmgNext]
    dmgNext = (dmgNext + 1) % dmg.length
    const kind = crit ? 'crit' : e.move === 'orb' || e.move === 'flick' || e.n > 1 ? 'cyan' : 'gold'
    paintDamage(d.c.getContext('2d'), 256, 80, (crit ? '暴击 ' : '') + '-' + e.dmg, kind)
    d.on = true
    d.age = 0
    d.life = crit ? 1 : 0.8
    d.s = kind === 'crit' ? 1.15 : kind === 'cyan' ? 0.85 : 1.0
    d.slot = 0
    d.bx = geo.bx - geo.Bp * 1.55 + rnd(-4, 4)
    d.by = geo.floor - geo.Bp * 0.95
    d.x = d.bx
    d.y = d.by
    d.step = Math.max(28, geo.U * 0.4)
  }

  return {
    draw(dt, s, w, hh) {
      W = w
      H = hh
      const frozen = model.stop > 0
      const dtA = frozen ? 0 : dt
      const floor = H * 0.8
      const U = Math.min(H * 0.27, W * 0.16)
      const fx = W * 0.2
      const bx = W * 0.72
      const F = FORMS[model.form]
      const sz = F.size * (1 + model.swell.x * 0.05)
      const Bp = U * 0.78 * sz
      const geo = { U, fx, floor, bx, Bp, tip: [fx, floor] }
      // 背景
      const k = [W, H, assetImage('dungeon_brick_tile') ? 1 : 0].join('x')
      if (k !== wallKey) {
        wallKey = k
        buildWall(floor)
      }
      x.drawImage(wall, 0, 0)
      drawWindow(floor)
      for (const px of [0.07, 0.93]) {
        const f = 1 + Math.sin(model.t * 13 + px * 9) * 0.15
        const ty = H * 0.34
        const g = x.createRadialGradient(W * px, ty, 0, W * px, ty, 70 * f)
        g.addColorStop(0, 'rgba(255,180,90,.55)')
        g.addColorStop(1, 'rgba(255,140,60,0)')
        x.fillStyle = g
        x.fillRect(W * px - 80, ty - 80, 160, 160)
        x.fillStyle = '#ffb347'
        x.beginPath()
        x.ellipse(W * px, ty, 7 * f, 15 * f, 0, 0, TAU)
        x.fill()
        x.fillStyle = '#fff1a8'
        x.beginPath()
        x.ellipse(W * px, ty + 4, 3.5 * f, 8 * f, 0, 0, TAU)
        x.fill()
      }
      // 魔法阵
      x.save()
      x.translate(bx, floor)
      x.scale(1, 0.28)
      x.rotate(model.t * 0.4)
      x.globalCompositeOperation = 'lighter'
      x.strokeStyle = `rgba(${(F.aura[0] * 255) | 0},${(F.aura[1] * 255) | 0},${(F.aura[2] * 255) | 0},.55)`
      x.lineWidth = 3
      for (const r of [1.5, 1.25, 0.7]) {
        x.beginPath()
        x.arc(0, 0, Bp * r, 0, TAU)
        x.stroke()
      }
      x.beginPath()
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * TAU * 2
        x[i ? 'lineTo' : 'moveTo'](Math.cos(a) * Bp * 1.25, Math.sin(a) * Bp * 1.25)
      }
      x.stroke()
      x.restore()

      // ---- 勇者 ----
      const P0 = heroPose(model)
      const face = model.block > 0 ? 'hurt' : model.dead ? 'happy' : model.act || model.tier >= 2 ? 'focus' : 'idle'
      const tierCol = model.tier >= 3 ? '#ffe36b' : model.tier >= 2 ? '#ffc06b' : trailCol
      const hxNow = fx + P0.dx * U
      const vx = dt > 0 ? (hxNow - lastHX) / dt / U : 0
      lastHX = hxNow
      wind += (clamp(vx * 0.12, -0.6, 1.2) - wind) * Math.min(1, dt * 6)
      if (model.dead) cheerT += dt
      // ---- 魔王（先画在离屏画布上，再整体挤压、闪白） ----
      const melt = model.dead ? clamp((model.dead - 0.3) / 1.4, 0, 1) : 0
      const sq = clamp(-model.jelly.x * 0.035, -0.32, 0.32) + Math.sin(model.t * 2.6) * 0.04
      const sxk = (1 + sq * 0.6) * (1 - melt)
      const syk = (1 - sq) * (1 - melt * 0.98)
      const art = assetImage('boss_stage_' + (model.form + 1))
      const fk = model.dead ? 'down' : model.white > 0.5 || model.flash > 0.7 ? 'hurt' : model.form >= 2 || model.rage ? 'rage' : model.form >= 1 || model.t - model.lastHit < 1.2 ? 'angry' : 'calm'
      let src
      let ox
      let oy
      let sw
      let shh
      if (art) {
        src = art
        sw = 2.9 * Bp
        shh = sw * (art.height / art.width)
        ox = sw / 2
        oy = shh * 0.97
        if (!whiteArt[model.form] || whiteArt[model.form].src !== art) {
          const c = makeCanvas(art.width, art.height)
          const g = c.getContext('2d')
          g.drawImage(art, 0, 0)
          g.globalCompositeOperation = 'source-in'
          g.fillStyle = '#fff'
          g.fillRect(0, 0, c.width, c.height)
          whiteArt[model.form] = { src: art, c }
        }
      } else {
        paintBoss(null, Bp, F, fk)
        src = bc
        sw = bc.width
        shh = bc.height
        ox = sw / 2
        oy = shh - Bp * 0.12
      }
      const bxx = bx + (model.rage ? Math.sin(model.t * 40) * 2 : 0) - model.block * Bp * 0.25
      if (melt < 1) {
        // 影子
        x.fillStyle = 'rgba(0,0,0,.32)'
        x.beginPath()
        x.ellipse(bxx, floor, Bp * 1.1 * sxk, Bp * 0.16, 0, 0, TAU)
        x.fill()
        x.save()
        x.translate(bxx, floor - (art ? Math.max(0, model.hop.x) * 2 : 0))
        x.scale(sxk, syk)
        x.globalAlpha = 1 - melt
        x.drawImage(src, -ox, -oy, sw, shh)
        if (model.white > 0.01) {
          let wsrc
          if (art) wsrc = whiteArt[model.form].c
          else {
            const g = wc.getContext('2d')
            g.setTransform(1, 0, 0, 1, 0, 0)
            g.globalCompositeOperation = 'source-over'
            g.clearRect(0, 0, wc.width, wc.height)
            g.drawImage(bc, 0, 0)
            g.globalCompositeOperation = 'source-in'
            g.fillStyle = '#fff'
            g.fillRect(0, 0, wc.width, wc.height)
            wsrc = wc
          }
          x.globalAlpha = model.white * (1 - melt)
          x.drawImage(wsrc, -ox, -oy, sw, shh)
        }
        x.restore()
      }
      if (model.dead && melt < 1) P.emit({ x: bx + rnd(-Bp, Bp), y: floor - rnd(0, Bp * 1.6), vx: rnd(-30, 30), vy: -rnd(60, 160), s: rnd(3, 6), c: '#ffd23f', life: 1.2, add: true, star: true })
      if (model.form === 1 && melt < 0.5 && !art) {
        for (let i = 0; i < 5; i++) {
          const a = model.t * 0.9 + (i / 5) * TAU
          const ry = floor - Bp * (0.6 + Math.sin(model.t * 2 + i) * 0.25 + i * 0.22)
          const rx = bx + Math.cos(a) * Bp * 1.5
          x.fillStyle = Math.sin(a) > 0 ? '#3a2c28' : '#2a1e1a'
          x.beginPath()
          x.arc(rx, ry, Bp * 0.13, 0, TAU)
          x.fill()
          x.fillStyle = 'rgba(255,120,30,.8)'
          x.beginPath()
          x.arc(rx + 2, ry - 2, Bp * 0.05, 0, TAU)
          x.fill()
        }
      }
      // 勇者在魔王前面画（离镜头更近）
      const g = drawHero(P0, fx, floor, U, model.t, face, tierCol)
      geo.tip = g.tip
      // 姓名牌：固定高度（跳起时不往上顶），始终在顶部横幅下方
      const plateY = Math.max(floor - U * 1.95, 96)
      drawPlate(x, fx + P0.dx * U * 0.6, plateY, player.name, pal, model.tier)
      // 刀光
      const on = (P0.swing || model.t - lastFlick < 0.12) && !model.dead
      if (!frozen) {
        trail.unshift({ t: g.tip, b: g.base })
        if (!on) trail.splice(Math.max(1, trail.length - 2))
        if (trail.length > 9) trail.length = 9
      }
      if (on || trail.length > 1) drawTrail(tierCol)
      if (model.tier > 0 && Math.random() < 0.3 * model.tier) P.emit({ x: g.tip[0] + rnd(-6, 6), y: g.tip[1] + rnd(-6, 6), vy: -30, s: 3, c: girl ? '#ffc0ec' : '#b8f0ff', life: 0.5, add: true })
      consume(geo)
      // ---- 剑气、法球、陨星 ----
      x.save()
      x.globalCompositeOperation = 'lighter'
      for (let i = qi.length - 1; i >= 0; i--) {
        const q = qi[i]
        if (!q.to) q.to = hitPoint(geo)
        q.t += dtA
        const f = q.t / q.life
        const px = q.from[0] + (q.to[0] - q.from[0]) * Math.min(1, f)
        const py = q.from[1] + (q.to[1] - q.from[1]) * Math.min(1, f)
        const r = U * 0.5 * q.big * (0.6 + Math.min(1, f) * 0.55)
        const al = f < 1 ? 0.95 : Math.max(0, 1 - (f - 1) * 6)
        const col = q.data.crit ? '#ffd23f' : model.tier >= 2 ? '#ffe08a' : trailCol
        x.globalAlpha = al
        x.strokeStyle = col
        x.lineCap = 'round'
        x.lineWidth = Math.max(4, r * 0.22)
        x.beginPath()
        x.arc(px - r * 0.6, py, r, -1.15 + q.tilt, 1.15 + q.tilt)
        x.stroke()
        x.strokeStyle = '#ffffff'
        x.lineWidth = Math.max(2, r * 0.08)
        x.stroke()
        if (f >= 1 && !q.hit) {
          q.hit = true
          impact(q.data, q.to, geo)
        }
        if (f > 1.2) qi.splice(i, 1)
      }
      for (let i = orbs.length - 1; i >= 0; i--) {
        const o = orbs[i]
        if (!o.to) o.to = hitPoint(geo)
        o.t += dtA / 0.24
        const f = Math.min(1, o.t)
        const px = o.from[0] + (o.to[0] - o.from[0]) * f
        const py = o.from[1] + (o.to[1] - o.from[1]) * f - Math.sin(f * Math.PI) * U * 0.7
        const gg = x.createRadialGradient(px, py, 0, px, py, U * 0.35)
        gg.addColorStop(0, girl ? 'rgba(255,170,230,.95)' : 'rgba(140,220,255,.95)')
        gg.addColorStop(1, 'rgba(0,0,0,0)')
        x.globalAlpha = 1
        x.fillStyle = gg
        x.fillRect(px - U * 0.35, py - U * 0.35, U * 0.7, U * 0.7)
        x.fillStyle = '#ffffff'
        starPath(x, px, py, U * 0.12, U * 0.05)
        x.fill()
        P.emit({ x: px, y: py, vx: rnd(-30, 30), vy: rnd(-30, 30), s: 3, c: girl ? '#ffb0e4' : '#9fdcff', life: 0.3, add: true })
        if (o.t >= 1) {
          orbs.splice(i, 1)
          impact(o.data, o.to, geo)
        }
      }
      if (met) {
        met.t += dtA
        const f = Math.min(1, met.t / 0.5)
        const px = bx - U * 2.5 * (1 - f)
        const py = floor - Bp * 1.2 - U * 5 * (1 - f)
        x.globalAlpha = 1
        x.fillStyle = '#ffd23f'
        starPath(x, px, py, U * 0.4, U * 0.17)
        x.fill()
        P.emit({ x: px, y: py, vx: rnd(-20, 20), vy: rnd(-30, 0), s: 6, c: '#ffbf40', life: 0.5, add: true })
        if (f >= 1) {
          impact(met.data, hitPoint(geo), geo)
          P.burst(bx, floor - Bp, '#ffd23f', 40, 380, 4, 0.8)
          met = null
        }
      }
      for (let i = pops.length - 1; i >= 0; i--) {
        const p = pops[i]
        p.t += dt / 0.18
        const r = U * 0.55 * p.big * (0.4 + p.t)
        const gg = x.createRadialGradient(p.x, p.y, 0, p.x, p.y, r)
        gg.addColorStop(0, `rgba(255,255,255,${Math.max(0, 1 - p.t)})`)
        gg.addColorStop(1, 'rgba(255,255,255,0)')
        x.globalAlpha = 1
        x.fillStyle = gg
        x.fillRect(p.x - r, p.y - r, r * 2, r * 2)
        if (p.t >= 1) pops.splice(i, 1)
      }
      x.restore()
      // ---- 伤害数字（最上层） ----
      for (const d of dmg) {
        if (!d.on) continue
        d.age += dt
        const f = d.age / d.life
        if (f >= 1) {
          d.on = false
          continue
        }
        if (d.slot > 3) {
          d.on = false
          continue
        }
        // 一摞：新的在下面，旧的往上挪，不会叠字
        const pop = f < 0.12 ? 0.55 + (f / 0.12) * 0.7 : 1.25 - Math.min(0.25, (f - 0.12) * 1.2)
        d.x += (d.bx - d.slot * 8 - d.x) * Math.min(1, dt * 14)
        d.y += (d.by - d.slot * d.step - f * 20 - d.y) * Math.min(1, dt * 14)
        const sc = d.s * pop * clamp(U / 110, 0.6, 1.25) * (1 - d.slot * 0.08)
        x.globalAlpha = (f > 0.72 ? (1 - f) / 0.28 : 1) * (1 - d.slot * 0.15)
        x.drawImage(d.c, d.x - 128 * sc, d.y - 40 * sc, 256 * sc, 80 * sc)
        x.globalAlpha = 1
      }
      // 血条：魔王头顶
      const topY = art ? shh * 0.97 * syk : Bp * 2.3 * syk
      hud.place(bx, floor - topY - 6, W, H)
      hud.set(model.form, model.hp, model.lag, model.rage, melt < 0.4)
      h.shake(model.shake * 60)
    },
    dispose() {
      hud.dispose()
    }
  }
}
