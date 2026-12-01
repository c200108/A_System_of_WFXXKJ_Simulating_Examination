/**
 * 古迹奔跑 2D 兜底版（2.5D 伪 3D，Canvas 2D）：只在 WebGL 一个上下文都建不起来时用，玩法和 3D 版读同一个 runnerModel。
 *
 * 和第 1 步之前的「透视收拢」画法不同，这里是一台真的「偏航相机」：
 *   每块石板、障碍、金币、拐角石墙都按 3D 版同一条路线（pathAt）算出世界坐标，再投影到屏幕。
 *   所以直角拐弯时，消失点会横向扫过去、路面跟着弯，远景全景图按镜头朝向平移，和 3D 版一样是 90° 转身。
 * 石板贴素材表 temple_stone_tile（每块拆成两个三角形做仿射贴图），远景贴 temple_sky_pano，没配图都用程序化纹理。
 * 所有物体按「离镜头的深度」进 zQueue，从远到近画，前后遮挡不会反。
 * 主角是背影分节角色：大腿 / 小腿 / 鞋底、摆臂、渐变上衣 + 高光层 + 轮廓光、衣摆波动、背包、
 *   女生马尾（弹簧摆动）、男生短发、默认探险家帽 + 围巾飘带；头顶浮着带头像的姓名牌。
 */
import { pathAt, bandInfo, runnerHud, signCanvas } from './runner'
import { clamp, rnd, TAU, approach, spring, roundRect, flamePath, starPath, mixColor, rgbHex } from './util'
import { assetCanvas } from './assets'

// 四关 + 通关：天空顶、天空底、深渊、石板色调
const RUN = [
  [[0.36, 0.62, 0.9], [0.72, 0.86, 0.82], [0.2, 0.3, 0.22], [0.78, 0.8, 0.72]],
  [[0.3, 0.4, 0.58], [0.62, 0.68, 0.76], [0.12, 0.14, 0.2], [0.66, 0.7, 0.76]],
  [[0.22, 0.06, 0.08], [0.72, 0.3, 0.16], [0.45, 0.1, 0.04], [0.62, 0.42, 0.36]],
  [[0.34, 0.44, 0.84], [1, 0.84, 0.56], [0.4, 0.3, 0.15], [1, 0.86, 0.56]],
  [[0.45, 0.55, 0.95], [1, 0.9, 0.62], [0.45, 0.35, 0.18], [1, 0.88, 0.6]]
]
const BACK = 4.8 // 镜头在主角身后多远
const CAMH = 2.6 // 镜头高度
const NEAR = 0.5
const FAR = 50
const RND = 1.4
const OK_TXT = { jump: '完美起跳', slide: '完美滑铲' }
const css = (c, a) => `rgba(${(c[0] * 255) | 0},${(c[1] * 255) | 0},${(c[2] * 255) | 0},${a})`

/** h = { P 粒子, Q 深度队列, panoBand, sky, fl 飘字, shake(v) 震屏 } */
export function runner2D(x, cv, model, ctx, h) {
  const hud = runnerHud(cv.parentElement)
  const P = h.P
  const Q = h.Q
  let W = 1
  let H = 1
  let hor = 0
  let F = 1
  // 相机
  const cam = { x: 0, z: 0, th: 0, fx: 0, fz: 1, rx: -1, rz: 0, init: false }
  const tp = {}
  const o3 = [0, 0, 0]
  // 世界坐标：路线上距离 d、横向 lat 米
  function world(d, lat, out) {
    pathAt(model.legs, d, tp)
    out.x = tp.x - Math.cos(tp.th) * lat
    out.z = tp.z + Math.sin(tp.th) * lat
    out.th = tp.th
    return out
  }
  /** 投影：返回 [屏幕 x, 屏幕 y, 深度] */
  function prj(wx, hh, wz, out) {
    const o = out || [0, 0, 0]
    const dx = wx - cam.x
    const dz = wz - cam.z
    const zr = dx * cam.fx + dz * cam.fz
    const xr = dx * cam.rx + dz * cam.rz
    const z = Math.max(zr, 0.05)
    o[0] = W / 2 + (xr / z) * F
    o[1] = hor + ((CAMH - hh) / z) * F
    o[2] = zr
    return o
  }
  const wp = {}

  /* ---------- 静态布局：石板、拐角（按模型的路线和断桥位置预先算好，重新开始时重算） ---------- */
  let tilesFor = null
  let tiles = []
  let corners = []
  function layout() {
    tilesFor = model.obs
    // 石板、转角都由模型按文本片段算好（和 3D 版同一条路线）
    tiles = model.tiles
    corners = model.corners.map((c, i) => Object.assign({}, c, { i, sign: signCanvas(c.dir, false, 0, c.final) }))
  }
  // 拐角局部坐标 → 世界：lx 往画面左（拐过去的那边）为正，lz 沿来路方向
  function cornerPt(c, lx, lz, hh, out) {
    const fx = Math.sin(c.th)
    const fz = Math.cos(c.th)
    // 组内 +x = (cos th, -sin th)
    return prj(c.x + Math.cos(c.th) * lx + fx * lz, hh, c.z - Math.sin(c.th) * lx + fz * lz, out)
  }

  /* ---------- 石砖贴图：CanvasPattern + setTransform 做仿射映射（不支持的老浏览器退回纯色） ---------- */
  let pat = null
  let patImg = null
  let patOK = true
  function stonePat() {
    const img = assetCanvas('temple_stone_tile')
    if (img !== patImg) {
      patImg = img
      pat = null
      try {
        pat = x.createPattern(img, 'repeat')
        patOK = !!(pat && typeof pat.setTransform === 'function' && typeof DOMMatrix === 'function')
      } catch (e) {
        patOK = false
      }
    }
    return patOK ? pat : null
  }
  const mtx = typeof DOMMatrix === 'function' ? new DOMMatrix() : null
  /** 把贴图 (0,0)-(iw,0)-(0,ih) 三个角对到屏幕上 a、b、c 三点，填 path 当前路径 */
  function fillTex(a, b, c, iw, ih) {
    const p = stonePat()
    if (!p) return false
    mtx.a = (b[0] - a[0]) / iw
    mtx.b = (b[1] - a[1]) / iw
    mtx.c = (c[0] - a[0]) / ih
    mtx.d = (c[1] - a[1]) / ih
    mtx.e = a[0]
    mtx.f = a[1]
    p.setTransform(mtx)
    x.fillStyle = p
    x.fill()
    return true
  }

  /* ---------- 一块石板：底面（厚度）→ 顶面贴图（两个三角形）→ 色调 + 雾 → 路肩 ---------- */
  const q = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
  function tileCorners(t, hh, i0) {
    const fx = Math.sin(t.th)
    const fz = Math.cos(t.th)
    const rx = -Math.cos(t.th)
    const rz = Math.sin(t.th)
    // 0 左近 1 右近 2 右远 3 左远（左右是相对前进方向，lat 为负 = 左）
    const hl = (t.len || 2) / 2
    const L = [[-1.9, -hl], [1.9, -hl], [1.9, hl], [-1.9, hl]]
    for (let k = 0; k < 4; k++) prj(t.x + rx * L[k][0] + fx * L[k][1], hh, t.z + rz * L[k][0] + fz * L[k][1], q[i0 + k])
  }
  function quad(a, b, c, d) {
    x.beginPath()
    x.moveTo(a[0], a[1])
    x.lineTo(b[0], b[1])
    x.lineTo(c[0], c[1])
    x.lineTo(d[0], d[1])
    x.closePath()
  }
  function drawTile(t, zc, col) {
    tileCorners(t, -0.42, 4)
    tileCorners(t, 0, 0)
    for (let k = 0; k < 8; k++) if (q[k][2] < NEAR) return
    const fog = clamp(zc / FAR, 0, 1)
    const base = col.tile
    // 底面：露出来的部分就是石板的厚度
    x.fillStyle = rgbHex(mixColor(base.map(v => v * 0.42), col.fogc, fog * 0.85))
    quad(q[4], q[5], q[6], q[7])
    x.fill()
    // 顶面
    const img = patImg || assetCanvas('temple_stone_tile')
    const iw = img.width
    const ih = img.height
    let ok
    if (zc < 14) {
      // 近处拆两个三角形，透视下贴图不歪
      x.beginPath()
      x.moveTo(q[0][0], q[0][1]); x.lineTo(q[1][0], q[1][1]); x.lineTo(q[3][0], q[3][1]); x.closePath()
      ok = fillTex(q[0], q[1], q[3], iw, ih)
      x.beginPath()
      x.moveTo(q[2][0], q[2][1]); x.lineTo(q[3][0], q[3][1]); x.lineTo(q[1][0], q[1][1]); x.closePath()
      // 第二个三角形：贴图 (iw,ih) 角对 q2，(0,ih) 对 q3，(iw,0) 对 q1 → 以 q2 为原点、反向轴
      if (ok) {
        const p = stonePat()
        mtx.a = (q[2][0] - q[3][0]) / iw
        mtx.b = (q[2][1] - q[3][1]) / iw
        mtx.c = (q[2][0] - q[1][0]) / ih
        mtx.d = (q[2][1] - q[1][1]) / ih
        mtx.e = q[2][0] - mtx.a * iw - mtx.c * ih
        mtx.f = q[2][1] - mtx.b * iw - mtx.d * ih
        p.setTransform(mtx)
        x.fillStyle = p
        x.fill()
      }
    } else {
      quad(q[0], q[1], q[2], q[3])
      ok = fillTex(q[0], q[1], q[3], iw, ih)
    }
    quad(q[0], q[1], q[2], q[3])
    if (!ok) {
      x.fillStyle = rgbHex(mixColor(base.map(v => v * t.k), col.fogc, fog * 0.8))
      x.fill()
    } else {
      // 关卡色调 + 远处的雾，一次填完
      const tint = mixColor(base.map(v => v * t.k), col.fogc, fog)
      x.fillStyle = css(tint, 0.32 + fog * 0.6)
      x.fill()
    }
    // 路肩：两侧矮石沿
    if (t.curb && zc < 34) {
      const fx = Math.sin(t.th)
      const fz = Math.cos(t.th)
      const rx = -Math.cos(t.th)
      const rz = Math.sin(t.th)
      x.fillStyle = rgbHex(mixColor(base.map(v => v * 0.62), col.fogc, fog * 0.85))
      for (const s of [-1, 1]) {
        const ex = t.x + rx * s * 1.95
        const ez = t.z + rz * s * 1.95
        const a = prj(ex - fx * 0.95, 0, ez - fz * 0.95, q[4])
        const b = prj(ex + fx * 0.95, 0, ez + fz * 0.95, q[5])
        const c = prj(ex + fx * 0.95, 0.3, ez + fz * 0.95, q[6])
        const d = prj(ex - fx * 0.95, 0.3, ez - fz * 0.95, q[7])
        if (a[2] < NEAR || b[2] < NEAR) continue
        quad(a, b, c, d)
        x.fill()
      }
    }
  }

  /* ---------- T 形石台拐角：平台、断头路、正面石墙（贴石砖）+ 指示牌 + 火盆光 ---------- */
  function drawPlatform(c, col, zc) {
    const fog = clamp(zc / FAR, 0, 1)
    const pts = [[2.3, -2.3], [-2.3, -2.3], [-2.3, 2.3], [2.3, 2.3]]
    const stub = c.final ? null : [[-c.dir * 2.2, -1.9], [-c.dir * 5.4, -1.9], [-c.dir * 5.4, 1.9], [-c.dir * 2.2, 1.9]]
    for (const [poly, hh, k] of [[stub, -0.32, 0.55], [pts, -0.04, 0.8]]) {
      if (!poly) continue
      const tp4 = poly.map((p, i) => cornerPt(c, p[0], p[1], hh, q[i]))
      if (tp4.some(p => p[2] < NEAR)) continue
      const bt = poly.map((p, i) => cornerPt(c, p[0], p[1], hh - 0.4, q[4 + i]))
      x.fillStyle = rgbHex(mixColor(col.tile.map(v => v * 0.4), col.fogc, fog * 0.85))
      quad(bt[0], bt[1], bt[2], bt[3])
      x.fill()
      quad(tp4[0], tp4[1], tp4[2], tp4[3])
      const img = patImg || assetCanvas('temple_stone_tile')
      const ok = fillTex(tp4[1], tp4[0], tp4[2], img.width * 1.2, img.height * 1.2)
      quad(tp4[0], tp4[1], tp4[2], tp4[3])
      x.fillStyle = c.final ? css([1, 0.8, 0.3], 0.45) : css(mixColor(col.tile.map(v => v * k), col.fogc, fog), ok ? 0.4 + fog * 0.5 : 1)
      x.fill()
    }
  }
  function drawWall(c, col, zc, t) {
    const fog = clamp(zc / FAR, 0, 1)
    // 正面 z=2.6，宽 5.4、高 -0.2~2.5；顶面一条
    const a = cornerPt(c, 2.7, 2.6, 2.5, q[0])
    const b = cornerPt(c, -2.7, 2.6, 2.5, q[1])
    const cc = cornerPt(c, -2.7, 2.6, -0.2, q[2])
    const d = cornerPt(c, 2.7, 2.6, -0.2, q[3])
    if (a[2] < NEAR || b[2] < NEAR) return
    // 墙看过去在镜头背面（拐过去以后）就不画正面
    const nx = -Math.sin(c.th)
    const nz = -Math.cos(c.th)
    const fwd = (cam.x - (c.x + Math.sin(c.th) * 2.6)) * nx + (cam.z - (c.z + Math.cos(c.th) * 2.6)) * nz > 0
    const top0 = cornerPt(c, 2.7, 3.3, 2.5, q[4])
    const top1 = cornerPt(c, -2.7, 3.3, 2.5, q[5])
    x.fillStyle = rgbHex(mixColor(c.final ? [1, 0.86, 0.45] : col.tile.map(v => v * 0.95), col.fogc, fog * 0.8))
    quad(a, b, top1, top0)
    x.fill()
    if (!fwd) return
    quad(a, b, cc, d)
    const img = patImg || assetCanvas('temple_stone_tile')
    const ok = fillTex(a, b, d, img.width * 1.4, img.height * 1.1)
    quad(a, b, cc, d)
    x.fillStyle = c.final ? css([1, 0.78, 0.25], 0.5) : css(mixColor(col.tile.map(v => v * 0.7), col.fogc, fog), ok ? 0.42 + fog * 0.5 : 1)
    x.fill()
    // 指示牌：画布 (0,0) 对牌子左上（画面左 = 组内 +x）
    const s0 = cornerPt(c, 1.3, 2.58, 2.0, q[6])
    const s1 = cornerPt(c, -1.3, 2.58, 2.0, q[7])
    const s2 = cornerPt(c, 1.3, 2.58, 0.7, o3)
    const sg = c.sign
    x.save()
    x.globalAlpha = 1 - fog * 0.6
    x.transform((s1[0] - s0[0]) / sg.width, (s1[1] - s0[1]) / sg.width, (s2[0] - s0[0]) / sg.height, (s2[1] - s0[1]) / sg.height, s0[0], s0[1])
    x.drawImage(sg, 0, 0)
    x.restore()
    // 墙两头的火盆光，节点处是金光
    x.save()
    x.globalCompositeOperation = 'lighter'
    for (const sx of [2.4, -2.4]) {
      const g = cornerPt(c, sx, 2.55, 2.75, o3)
      const r = (F / Math.max(1, g[2])) * (c.node || c.final ? 1.1 : 0.75) * (1 + Math.sin(t * 9 + sx) * 0.08)
      const gr = x.createRadialGradient(g[0], g[1], 0, g[0], g[1], r)
      gr.addColorStop(0, c.node || c.final ? 'rgba(255,220,90,.75)' : 'rgba(255,160,70,.7)')
      gr.addColorStop(1, 'rgba(255,140,40,0)')
      x.fillStyle = gr
      x.fillRect(g[0] - r, g[1] - r, r * 2, r * 2)
    }
    x.restore()
  }
  function drawStatue(px, py, u) {
    const g = x.createLinearGradient(px - u * 0.4, 0, px + u * 0.4, 0)
    g.addColorStop(0, '#fff0a8')
    g.addColorStop(0.45, '#ffc93c')
    g.addColorStop(1, '#a8741a')
    x.fillStyle = g
    roundRect(x, px - u * 0.5, py - u * 0.3, u, u * 0.3, u * 0.06)
    x.fill()
    roundRect(x, px - u * 0.3, py - u * 1.6, u * 0.6, u * 1.32, u * 0.2)
    x.fill()
    x.beginPath()
    x.arc(px, py - u * 1.85, u * 0.24, 0, TAU)
    x.fill()
  }

  /* ---------- 障碍物（按世界坐标投影后的大小画） ---------- */
  function obstacle(o, px, py, u, fog) {
    x.globalAlpha = 1 - fog * 0.7
    if (o.v === 'roots') {
      x.lineCap = 'round'
      for (let r = 0; r < 3; r++) {
        x.strokeStyle = r === 1 ? '#7d5a3e' : '#5d3f2a'
        x.lineWidth = u * 0.2
        x.beginPath()
        x.moveTo(px - u * 1.9, py - u * (0.08 + r * 0.06))
        x.quadraticCurveTo(px, py - u * (0.5 + r * 0.08), px + u * 1.9, py - u * 0.12)
        x.stroke()
      }
      x.strokeStyle = 'rgba(255,230,190,.25)'
      x.lineWidth = u * 0.05
      x.beginPath()
      x.moveTo(px - u * 1.6, py - u * 0.2)
      x.quadraticCurveTo(px, py - u * 0.62, px + u * 1.6, py - u * 0.22)
      x.stroke()
    } else if (o.v === 'vines' || o.v === 'beam' || o.v === 'lowarch' || o.v === 'gate') {
      const top = py - u * 1.75
      const g = x.createLinearGradient(0, top - u * 0.2, 0, top + u * 0.2)
      g.addColorStop(0, o.v === 'vines' ? '#8a6444' : '#b0a68c')
      g.addColorStop(1, o.v === 'vines' ? '#5a3c26' : '#6f6858')
      x.fillStyle = g
      roundRect(x, px - u * 2.2, top - u * 0.2, u * 4.4, u * 0.4, u * 0.1)
      x.fill()
      if (o.v === 'vines') {
        x.strokeStyle = '#3f7a32'
        x.lineWidth = u * 0.06
        for (let v = 0; v < 8; v++) {
          const sw = Math.sin(model.t * 2 + v) * u * 0.06
          x.beginPath()
          x.moveTo(px - u * 2 + v * u * 0.56, top)
          x.quadraticCurveTo(px - u * 1.9 + v * u * 0.56 + sw, top + u * 0.5, px - u * 2 + v * u * 0.56 + sw * 2, top + u * 0.9)
          x.stroke()
          // 尖刺
          x.fillStyle = '#c9c2a8'
          x.beginPath()
          x.moveTo(px - u * 2.05 + v * u * 0.56 + sw * 2, top + u * 0.86)
          x.lineTo(px - u * 2 + v * u * 0.56 + sw * 2, top + u * 1.02)
          x.lineTo(px - u * 1.95 + v * u * 0.56 + sw * 2, top + u * 0.86)
          x.fill()
        }
      } else {
        x.fillStyle = '#7d7562'
        x.fillRect(px - u * 2.3, top, u * 0.36, py - top)
        x.fillRect(px + u * 1.94, top, u * 0.36, py - top)
        x.fillStyle = 'rgba(255,255,255,.15)'
        x.fillRect(px - u * 2.3, top, u * 0.1, py - top)
      }
    } else if (o.v === 'firewall' || o.v === 'firetrap') {
      const n = o.v === 'firewall' ? 6 : 1
      for (let fI = 0; fI < n; fI++) {
        const fx = o.v === 'firewall' ? px - u * 1.6 + fI * u * 0.64 : px
        const hh = u * (o.v === 'firewall' ? 0.7 : 1.3) * (1 + Math.sin(model.t * 13 + fI) * 0.12)
        const g = x.createLinearGradient(0, py - hh, 0, py)
        g.addColorStop(0, 'rgba(255,240,160,0)')
        g.addColorStop(0.4, 'rgba(255,170,60,.9)')
        g.addColorStop(1, 'rgba(255,90,30,.95)')
        x.fillStyle = g
        flamePath(x, fx, py - hh * 0.55, hh * 0.9)
        x.fill()
      }
    } else if (o.v === 'statue') {
      drawStatue(px, py, u)
    } else {
      // 巨石：径向渐变 + 裂纹 + 苔藓
      const g = x.createRadialGradient(px - u * 0.18, py - u * 0.62, u * 0.08, px, py - u * 0.42, u * 0.62)
      g.addColorStop(0, '#d6cdb6')
      g.addColorStop(1, '#5f5848')
      x.fillStyle = g
      x.beginPath()
      x.ellipse(px, py - u * 0.42, u * 0.56, u * 0.46, 0, 0, TAU)
      x.fill()
      x.strokeStyle = 'rgba(40,30,20,.45)'
      x.lineWidth = Math.max(1, u * 0.025)
      x.beginPath()
      x.moveTo(px - u * 0.1, py - u * 0.85)
      x.lineTo(px + u * 0.05, py - u * 0.55)
      x.lineTo(px - u * 0.08, py - u * 0.3)
      x.stroke()
      x.fillStyle = 'rgba(90,140,60,.55)'
      x.beginPath()
      x.ellipse(px - u * 0.12, py - u * 0.8, u * 0.26, u * 0.09, -0.2, 0, TAU)
      x.fill()
    }
    x.globalAlpha = 1
  }

  /* ---------- 主角：背影分节角色 ---------- */
  const dyn = { pony: { x: 0, v: 0 }, lift: { x: 0, v: 0 }, scarf: 0 }
  const lighten = (c, k) => [c[0] + (1 - c[0]) * k, c[1] + (1 - c[1]) * k, c[2] + (1 - c[2]) * k]
  function limb(ax, ay, bx, by, w0, w1, color) {
    // 两端不同粗细的胶囊（关节处圆头）
    const dx = bx - ax
    const dy = by - ay
    const L = Math.hypot(dx, dy) || 1
    const nx = -dy / L
    const ny = dx / L
    x.fillStyle = color
    x.beginPath()
    x.moveTo(ax + nx * w0, ay + ny * w0)
    x.lineTo(bx + nx * w1, by + ny * w1)
    x.arc(bx, by, w1, Math.atan2(ny, nx), Math.atan2(ny, nx) + Math.PI, true)
    x.lineTo(ax - nx * w0, ay - ny * w0)
    x.arc(ax, ay, w0, Math.atan2(-ny, -nx), Math.atan2(-ny, -nx) + Math.PI, true)
    x.closePath()
    x.fill()
  }
  function drawHero(cx, by, S, dt) {
    const m = model
    const pal = ctx.palette()
    const g = ctx.player().gender
    const look = g === 'girl' ? 'girl' : g === 'boy' ? 'boy' : 'bear'
    const t = m.t
    const walk = m.walk
    const ph = m.phase
    const jump = m.jump > 0 ? Math.sin(m.jump * Math.PI) : 0
    const slide = m.slide > 0 ? Math.min(1, Math.sin(m.slide * Math.PI) * 1.6) : 0
    const slip = m.slip
    const side = clamp(m.side + m.drift * m.driftDir * 0.8, -1, 1)
    const cheer = m.win ? 1 : m.cheer
    x.save()
    x.translate(cx, by)
    // 侧倾（变道 / 甩尾转弯往弯心倒）、绊倒时乱晃
    const roll = -side * 0.2 + (slip > 0 ? Math.sin(t * 28) * 0.1 * slip + 0.16 * slip : 0)
    x.rotate(roll)
    const sq = m.land.x * 0.05
    x.scale(S * (1 + sq), S * (1 - sq))
    // 以下单位 = 身高（脚底 y=0，头顶约 -1）
    const crouch = slide * 0.42 + jump * 0.08
    const hipY = -0.47 * (1 - crouch)
    const shY = hipY - 0.31 * (1 - slide * 0.25)
    const headY = shY - 0.12
    const top = pal.main
    const shirtHi = rgbHex(lighten(top, 0.35))
    const pants = look === 'girl' ? '#3a3350' : '#33405a'
    const skin = look === 'bear' ? '#e0b48a' : '#ffdcc2'
    // ---- 腿：大腿 → 小腿 → 鞋（抬起的那只露出鞋底）----
    for (const s of [-1, 1]) {
      const lift = jump > 0 ? 0.75 * jump : slide > 0 ? 0 : walk * Math.max(0, Math.sin(ph + (s > 0 ? 0 : Math.PI)))
      const hx = s * 0.062
      const kx = s * (0.075 + slide * 0.08)
      const ky = hipY + 0.24 * (1 - crouch * 0.4) - lift * 0.11
      const fx = s * (0.07 + slide * 0.16)
      const fy = -lift * 0.2 - slide * 0.02
      limb(hx, hipY, kx, ky, 0.052, 0.042, pants)
      limb(kx, ky, fx, fy - 0.03, 0.04, 0.032, pants)
      // 小腿高光
      x.strokeStyle = 'rgba(255,255,255,.12)'
      x.lineWidth = 0.012
      x.beginPath()
      x.moveTo(kx - s * 0.02, ky)
      x.lineTo(fx - s * 0.02, fy - 0.04)
      x.stroke()
      x.fillStyle = '#2a2a33'
      x.beginPath()
      x.ellipse(fx, fy - 0.012, 0.048, 0.03 + lift * 0.012, 0, 0, TAU)
      x.fill()
      if (lift > 0.25) {
        x.fillStyle = '#d8d2c4'
        x.beginPath()
        x.ellipse(fx, fy - 0.008, 0.036, 0.02 + lift * 0.01, 0, 0, TAU)
        x.fill()
      }
    }
    // ---- 女生裙摆 / 男生短裤，衣摆随跑动波动 ----
    const wave = (i, a) => Math.sin(t * 11 + i * 1.4) * a
    const hemA = 0.006 + walk * 0.012 + slide * 0.01
    if (look === 'girl') {
      const sk = x.createLinearGradient(-0.14, 0, 0.14, 0)
      sk.addColorStop(0, rgbHex(lighten(pal.alt, 0.25)))
      sk.addColorStop(1, rgbHex(pal.alt.map(v => v * 0.7)))
      x.fillStyle = sk
      x.beginPath()
      x.moveTo(-0.1, hipY - 0.03)
      x.lineTo(0.1, hipY - 0.03)
      for (let i = 6; i >= 0; i--) x.lineTo(-0.15 + (i / 6) * 0.3, hipY + 0.11 + wave(i, hemA * 1.6) + (i % 2) * 0.012)
      x.closePath()
      x.fill()
    } else {
      x.fillStyle = pants
      roundRect(x, -0.1, hipY - 0.04, 0.2, 0.1, 0.03)
      x.fill()
    }
    // ---- 上衣：渐变 + 左上高光层 + 右侧轮廓光，衣摆波浪 ----
    const tg = x.createLinearGradient(-0.17, 0, 0.17, 0)
    tg.addColorStop(0, shirtHi)
    tg.addColorStop(0.45, pal.mainHex)
    tg.addColorStop(1, pal.darkHex)
    x.fillStyle = tg
    x.beginPath()
    x.moveTo(-0.07, shY - 0.02)
    x.quadraticCurveTo(-0.17, shY - 0.01, -0.165, shY + 0.06)
    x.lineTo(-0.125, hipY + 0.01)
    for (let i = 0; i <= 6; i++) x.lineTo(-0.13 + (i / 6) * 0.26, hipY + 0.035 + wave(i, hemA))
    x.lineTo(0.125, hipY + 0.01)
    x.lineTo(0.165, shY + 0.06)
    x.quadraticCurveTo(0.17, shY - 0.01, 0.07, shY - 0.02)
    x.closePath()
    x.fill()
    x.fillStyle = 'rgba(255,255,255,.16)'
    x.beginPath()
    x.moveTo(-0.07, shY - 0.015)
    x.quadraticCurveTo(-0.15, shY, -0.15, shY + 0.07)
    x.lineTo(-0.115, hipY - 0.02)
    x.lineTo(-0.085, hipY - 0.02)
    x.lineTo(-0.11, shY + 0.06)
    x.closePath()
    x.fill()
    x.strokeStyle = m.tier ? 'rgba(255,214,90,.85)' : css(pal.alt, 0.55)
    x.lineWidth = 0.012
    x.beginPath()
    x.moveTo(0.165, shY + 0.06)
    x.lineTo(0.125, hipY + 0.01)
    x.stroke()
    // ---- 背包（女生小一号）+ 肩带 ----
    const bw = look === 'girl' ? 0.15 : 0.2
    const bh = look === 'girl' ? 0.15 : 0.2
    const byy = shY + 0.04
    x.strokeStyle = '#5a3a1e'
    x.lineWidth = 0.018
    x.beginPath()
    x.moveTo(-0.09, shY - 0.01); x.lineTo(-bw / 2 + 0.01, byy + 0.02)
    x.moveTo(0.09, shY - 0.01); x.lineTo(bw / 2 - 0.01, byy + 0.02)
    x.stroke()
    const bg = x.createLinearGradient(-bw / 2, 0, bw / 2, 0)
    bg.addColorStop(0, '#b07a42')
    bg.addColorStop(1, '#6a4422')
    x.fillStyle = bg
    roundRect(x, -bw / 2, byy, bw, bh, 0.035)
    x.fill()
    x.fillStyle = '#7d5230'
    roundRect(x, -bw / 2, byy, bw, bh * 0.38, 0.035)
    x.fill()
    x.fillStyle = pal.altHex
    x.fillRect(-0.015, byy + bh * 0.32, 0.03, 0.035)
    x.fillStyle = 'rgba(255,240,210,.22)'
    x.fillRect(-bw / 2 + 0.015, byy + 0.012, 0.02, bh - 0.03)
    // ---- 手臂：和腿反向摆；跳起抬手、滑铲张开、绊倒乱挥、欢呼举起 ----
    for (const s of [-1, 1]) {
      const sw = walk * Math.sin(ph + (s > 0 ? Math.PI : 0))
      const sx = s * 0.155
      const sy = shY + 0.02
      let ex = s * 0.2
      let ey = sy + 0.14 - sw * 0.03
      let hx2 = s * (0.19 + Math.max(0, -sw) * 0.03)
      let hy2 = sy + 0.27 - Math.abs(sw) * 0.05 - Math.max(0, sw) * 0.06
      const up = Math.max(cheer, jump * 0.6)
      if (up > 0) {
        ex = ex + (s * 0.23 - ex) * up
        ey = ey + (sy - 0.1 - ey) * up
        hx2 = hx2 + (s * 0.2 - hx2) * up
        hy2 = hy2 + (sy - 0.26 + Math.sin(t * 10 + s) * 0.02 * cheer - hy2) * up
      }
      if (slide > 0) {
        ex = ex + (s * 0.29 - ex) * slide
        ey = ey + (sy + 0.02 - ey) * slide
        hx2 = hx2 + (s * 0.4 - hx2) * slide
        hy2 = hy2 + (sy - 0.02 - hy2) * slide
      }
      if (slip > 0.2) {
        const fl = Math.sin(t * 24 + s * 2) * 0.06
        ex += s * 0.05 * slip
        ey -= 0.08 * slip
        hx2 += s * 0.1 * slip + fl
        hy2 -= 0.2 * slip
      }
      limb(sx, sy, ex, ey, 0.04, 0.034, pal.mainHex)
      limb(ex, ey, hx2, hy2, 0.031, 0.026, skin)
      x.fillStyle = skin
      x.beginPath()
      x.arc(hx2, hy2, 0.032, 0, TAU)
      x.fill()
    }
    // ---- 脖子 + 头（背面主要看到头发）----
    x.fillStyle = skin
    x.fillRect(-0.03, headY + 0.05, 0.06, 0.06)
    const R = 0.105
    x.beginPath()
    x.arc(0, headY, R, 0, TAU)
    x.fill()
    // 耳朵
    for (const s of [-1, 1]) {
      x.beginPath()
      x.ellipse(s * R * 0.98, headY + 0.01, 0.022, 0.032, 0, 0, TAU)
      x.fill()
    }
    const hair = look === 'girl' ? '#3a2418' : look === 'boy' ? '#2a1e16' : '#6b4a2e'
    const hairHi = 'rgba(255,230,200,.28)'
    x.fillStyle = hair
    x.beginPath()
    x.arc(0, headY - 0.005, R * 1.04, Math.PI * 0.92, Math.PI * 2.08)
    if (look === 'boy') {
      // 短发：后脑勺下沿一排小尖
      for (let i = 0; i <= 6; i++) x.lineTo(R * 1.0 - (i / 6) * R * 2.0, headY + 0.06 + (i % 2 ? 0.02 : 0))
    } else x.quadraticCurveTo(0, headY + 0.1, -R * 1.04, headY + 0.02)
    x.closePath()
    x.fill()
    x.strokeStyle = hairHi
    x.lineWidth = 0.014
    x.beginPath()
    x.arc(-0.01, headY - 0.01, R * 0.78, Math.PI * 1.15, Math.PI * 1.55)
    x.stroke()
    if (look === 'girl') {
      // 马尾：从后脑扎起，弹簧摆动；跳起甩上去，变道往外甩
      spring(dyn.pony, -side * 0.6 + Math.sin(ph) * 0.18 * walk + (slip > 0 ? Math.sin(t * 20) * 0.4 : 0), dt, 90, 7)
      spring(dyn.lift, jump * 0.9 + slide * 0.5, dt, 70, 8)
      let px = 0
      let py = headY - 0.03
      const segs = 6
      let a = dyn.pony.x * 0.5
      const pts = [[px, py]]
      for (let i = 0; i < segs; i++) {
        a += dyn.pony.x * 0.12 + Math.sin(t * 8 - i * 0.9) * 0.05 * (0.4 + walk)
        const L = 0.05
        const ang = Math.PI / 2 - a - dyn.lift.x * 0.7 * (1 - i / segs)
        px += Math.cos(ang) * L
        py += Math.sin(ang) * L
        pts.push([px, py])
      }
      for (let i = 0; i < segs; i++) limb(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 0.042 - i * 0.005, 0.037 - i * 0.005, hair)
      x.strokeStyle = hairHi
      x.lineWidth = 0.01
      x.beginPath()
      x.moveTo(pts[0][0] - 0.012, pts[0][1])
      for (let i = 1; i < 4; i++) x.lineTo(pts[i][0] - 0.012, pts[i][1])
      x.stroke()
      x.fillStyle = pal.altHex
      x.beginPath()
      x.ellipse(0, headY - 0.03, 0.032, 0.022, 0, 0, TAU)
      x.fill()
    } else if (look === 'bear') {
      // 探险家：围巾飘带 + 宽檐帽
      dyn.scarf += dt * (3 + walk * 6)
      x.fillStyle = pal.altHex
      x.fillRect(-0.075, headY + 0.07, 0.15, 0.035)
      for (const s of [1, 0.6]) {
        x.beginPath()
        x.moveTo(0.03, headY + 0.085)
        let tx = 0.03
        let ty = headY + 0.085
        for (let i = 1; i <= 4; i++) {
          tx += 0.035 + side * 0.01
          ty += 0.02 + Math.sin(dyn.scarf * s - i) * 0.018 - jump * 0.015
          x.lineTo(tx, ty)
        }
        x.lineTo(tx, ty + 0.025)
        x.lineTo(0.03, headY + 0.115)
        x.closePath()
        x.fill()
      }
      const hy = headY - 0.06
      const hg = x.createLinearGradient(-0.18, 0, 0.18, 0)
      hg.addColorStop(0, '#e8cf94')
      hg.addColorStop(1, '#9c7a40')
      x.fillStyle = hg
      x.beginPath()
      x.ellipse(0, hy + 0.02, 0.18, 0.045, 0, 0, TAU)
      x.fill()
      x.beginPath()
      x.moveTo(-0.11, hy + 0.02)
      x.quadraticCurveTo(-0.11, hy - 0.11, 0, hy - 0.115)
      x.quadraticCurveTo(0.11, hy - 0.11, 0.11, hy + 0.02)
      x.closePath()
      x.fill()
      x.fillStyle = pal.darkHex
      x.fillRect(-0.108, hy - 0.025, 0.216, 0.03)
      x.fillStyle = 'rgba(255,255,255,.25)'
      x.beginPath()
      x.ellipse(-0.05, hy - 0.07, 0.03, 0.018, -0.4, 0, TAU)
      x.fill()
    }
    x.restore()
    // 头顶最高点（屏幕坐标），给姓名牌用
    return by - S * (1 - crouch * 0.85) * (look === 'bear' ? 1.12 : 1.04)
  }

  /** 漂亮的浮动姓名牌：圆形头像 + 名字 + 连击火苗 / 星 */
  function namePlate(cx, y, name, pal, tier, t) {
    const g = ctx.player().gender
    const key = g === 'girl' ? 'hero_girl_avatar' : g === 'boy' ? 'hero_boy_avatar' : ''
    x.save()
    x.font = 'bold 14px "Microsoft YaHei",sans-serif'
    const tw = Math.min(120, x.measureText(name).width)
    const av = 26
    const w = tw + av + 22 + (tier > 0 ? 18 : 0)
    const hgt = 30
    const yy = y - hgt - 8 + Math.sin(t * 2.4) * 2.5
    const left = cx - w / 2
    const gr = x.createLinearGradient(0, yy, 0, yy + hgt)
    gr.addColorStop(0, 'rgba(36,40,64,.92)')
    gr.addColorStop(1, 'rgba(14,16,30,.88)')
    x.fillStyle = gr
    roundRect(x, left, yy, w, hgt, hgt / 2)
    x.fill()
    x.strokeStyle = pal.mainHex
    x.lineWidth = 2
    x.stroke()
    x.fillStyle = 'rgba(255,255,255,.12)'
    roundRect(x, left + 4, yy + 3, w - 8, hgt * 0.38, hgt * 0.2)
    x.fill()
    // 小尾巴指向头顶
    x.fillStyle = pal.mainHex
    x.beginPath()
    x.moveTo(cx - 6, yy + hgt)
    x.lineTo(cx + 6, yy + hgt)
    x.lineTo(cx, yy + hgt + 7)
    x.closePath()
    x.fill()
    // 头像
    const ax = left + 3 + av / 2
    const ay = yy + hgt / 2
    x.save()
    x.beginPath()
    x.arc(ax, ay, av / 2, 0, TAU)
    x.clip()
    if (key) x.drawImage(assetCanvas(key), ax - av / 2, ay - av / 2, av, av)
    else {
      x.fillStyle = pal.mainHex
      x.fillRect(ax - av / 2, ay - av / 2, av, av)
      x.fillStyle = '#fff'
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.font = 'bold 14px "Microsoft YaHei",sans-serif'
      x.fillText(Array.from(name)[0] || '', ax, ay + 1)
    }
    x.restore()
    x.strokeStyle = '#fff'
    x.lineWidth = 1.5
    x.beginPath()
    x.arc(ax, ay, av / 2, 0, TAU)
    x.stroke()
    x.fillStyle = '#fff'
    x.textAlign = 'left'
    x.textBaseline = 'middle'
    x.font = 'bold 14px "Microsoft YaHei",sans-serif'
    x.fillText(name, left + av + 10, ay + 1, 120)
    if (tier > 0) {
      x.fillStyle = tier >= 3 ? '#ffd23f' : '#ff8a2e'
      if (tier >= 3) starPath(x, left + w - 14, ay, 7, 3)
      else flamePath(x, left + w - 14, ay + 1, 7)
      x.fill()
    }
    x.restore()
  }

  /* ---------- 守护兽：离得近时按世界坐标画在主角身后（镜头和主角之间），再远就从画面底部探头 ---------- */
  function beastProj(bx, by, u, roar, t) {
    const gal = Math.sin(t * (9 + model.speedK * 4))
    const g = x.createRadialGradient(bx, by - u * 1.0, u * 0.2, bx, by - u * 1.0, u * 1.6)
    g.addColorStop(0, 'rgba(255,40,64,.4)')
    g.addColorStop(1, 'rgba(255,40,64,0)')
    x.fillStyle = g
    x.fillRect(bx - u * 1.7, by - u * 2.6, u * 3.4, u * 3.2)
    x.fillStyle = '#17131c'
    // 腿
    for (const [lx, ph] of [[-0.3, 0], [0.3, Math.PI]]) {
      const lift = Math.max(0, Math.sin(t * 9 + ph)) * 0.2
      roundRect(x, bx + lx * u - u * 0.08, by - u * (0.95 - lift), u * 0.16, u * (0.95 - lift), u * 0.06)
      x.fill()
    }
    // 弓起的背
    x.beginPath()
    x.ellipse(bx, by - u * (1.05 + gal * 0.04 + roar * 0.2), u * 0.56, u * 0.42, 0, 0, TAU)
    x.fill()
    // 头 + 弯角（往前伸）
    const hy = by - u * (1.45 + roar * 0.3)
    x.beginPath()
    x.ellipse(bx, hy, u * 0.26, u * 0.2, 0, 0, TAU)
    x.fill()
    x.fillStyle = '#5a4030'
    for (const s of [-1, 1]) {
      x.beginPath()
      x.moveTo(bx + s * u * 0.14, hy - u * 0.08)
      x.quadraticCurveTo(bx + s * u * 0.42, hy - u * 0.3, bx + s * u * 0.34, hy - u * 0.56)
      x.lineTo(bx + s * u * 0.2, hy - u * 0.16)
      x.closePath()
      x.fill()
    }
    // 两侧露出的红光眼
    x.fillStyle = '#ff2a2a'
    x.shadowColor = '#ff2a2a'
    x.shadowBlur = u * 0.2
    for (const s of [-1, 1]) {
      x.beginPath()
      x.ellipse(bx + s * u * 0.22, hy + u * 0.02, u * 0.05, u * 0.03, s * 0.4, 0, TAU)
      x.fill()
    }
    x.shadowBlur = 0
    // 背上的红色轮廓光
    x.strokeStyle = `rgba(255,60,80,${0.45 + roar * 0.4})`
    x.lineWidth = Math.max(1, u * 0.04)
    x.beginPath()
    x.ellipse(bx, by - u * (1.05 + gal * 0.04 + roar * 0.2), u * 0.56, u * 0.42, 0, Math.PI * 1.1, Math.PI * 1.9)
    x.stroke()
  }
  function beastPeek(hx, k2) {
    const bx = hx - W * 0.18
    const byy = H + H * 0.12 - k2 * H * 0.28
    const r = H * (0.12 + k2 * 0.1)
    const g = x.createRadialGradient(bx, byy, r * 0.2, bx, byy, r * 1.3)
    g.addColorStop(0, 'rgba(255,40,64,.35)')
    g.addColorStop(1, 'rgba(255,40,64,0)')
    x.fillStyle = g
    x.fillRect(bx - r * 1.4, byy - r * 1.4, r * 2.8, r * 2.8)
    x.fillStyle = '#17131c'
    x.beginPath()
    x.ellipse(bx, byy, r, r * 0.8, 0, 0, TAU)
    x.fill()
    x.beginPath()
    x.moveTo(bx - r * 0.5, byy - r * 0.5); x.lineTo(bx - r * 0.75, byy - r * 1.25); x.lineTo(bx - r * 0.2, byy - r * 0.7)
    x.moveTo(bx + r * 0.5, byy - r * 0.5); x.lineTo(bx + r * 0.75, byy - r * 1.25); x.lineTo(bx + r * 0.2, byy - r * 0.7)
    x.fill()
    x.fillStyle = '#ff2a2a'
    for (const s2 of [-1, 1]) {
      x.beginPath()
      x.ellipse(bx + s2 * r * 0.28, byy - r * 0.25, r * 0.12, r * 0.07, s2 * 0.3, 0, TAU)
      x.fill()
    }
  }

  /* ---------- 事件（和 3D 版一样的反馈，换成 2D 粒子、飘字） ---------- */
  function events(hx, hy) {
    for (const e of model.ev) {
      if (e.k === 'coin') P.emit({ x: hx + rnd(-10, 10), y: hy - 10, vx: rnd(-40, 40), vy: rnd(-90, -40), g: 200, s: 3, c: '#ffd23f', life: 0.4, add: true })
      else if (e.k === 'miss') {
        // 敲错：踉跄、红边、守护兽扑近咆哮；改对前不再前进
        hud.miss()
        h.shake(6)
        h.fl('需退格改对', hx, hy - 70, 'bad')
        for (let i = 0; i < 8; i++) P.emit({ x: hx + rnd(-10, 10), y: hy + 30, vx: rnd(-60, 60), vy: rnd(-60, -10), g: 300, s: rnd(3, 6), c: 'rgba(170,150,120,.9)', life: 0.6 })
      } else if (e.k === 'jump' || e.k === 'slide' || e.k === 'turn') {
        const t = e.k === 'turn' ? (e.dir > 0 ? '完美左转' : '完美右转') + '  +' + e.bonus : OK_TXT[e.k]
        h.fl(t, hx, hy - 64, e.k === 'turn' ? 'big' : 'good')
        P.burst(hx, hy - 10, '#ffd23f', 18, 220, 4, 0.6)
        if (e.k === 'turn') {
          for (let i = 0; i < 14; i++) P.emit({ x: hx + rnd(-16, 16), y: hy + 40, vx: rnd(-120, 120), vy: rnd(-40, -5), g: 60, s: rnd(5, 9), c: 'rgba(200,185,150,.6)', life: 0.6 })
          for (let i = 0; i < 40; i++) P.emit({ x: hx + rnd(-60, 60), y: hy - 60, vx: rnd(-90, 90), vy: rnd(-180, -40), g: 260, s: rnd(3, 5), c: ['#ffd23f', '#ff6b8b', '#56c8ff', '#7bff6e'][i % 4], life: rnd(0.9, 1.4) })
        }
      } else if (e.k === 'sprint') {
        h.fl(e.lv * 10 + ' 连击加速！', hx, hy - 80, 'big')
        P.burst(hx, hy, '#ffd23f', 26, 200, 4, 0.7)
      } else if (e.k === 'sprintEnd') h.fl('连击中断，回到普通跑', hx, hy - 76, 'bad')
      else if (e.k === 'land') for (let i = 0; i < 6; i++) P.emit({ x: hx + rnd(-12, 12), y: hy + 36, vx: rnd(-50, 50), vy: rnd(-30, -5), g: 80, s: rnd(4, 7), c: 'rgba(200,185,150,.6)', life: 0.5 })
      else if (e.k === 'stage' || e.k === 'win') {
        for (let i = 0; i < 60; i++) P.emit({ x: W / 2 + rnd(-W * 0.3, W * 0.3), y: H * 0.2, vx: rnd(-80, 80), vy: rnd(-200, -40), g: 260, s: rnd(3, 5), c: ['#ffd23f', '#ff6b8b', '#56c8ff', '#7bff6e'][i % 4], life: rnd(1.2, 2) })
      }
    }
    model.ev.length = 0
  }

  /* ================= 每帧 ================= */
  const hw = {}
  function draw(dt, s, w, hh) {
    W = w
    H = hh
    hor = H * 0.36
    F = H * 0.95
    if (tilesFor !== model.obs) layout()
    const m = model
    const D = m.D
    const t = m.t
    // 关卡配色
    const k = m.win ? 4 : clamp(D / Math.max(1, m.F / 4) - 0.35, 0, 3)
    const i0 = clamp(Math.floor(k), 0, 4)
    const i1 = Math.min(4, i0 + 1)
    const f0 = clamp(k - i0, 0, 1)
    const col = j => mixColor(RUN[i0][j], RUN[i1][j], f0)
    const C = { top: col(0), bot: col(1), abyss: col(2), tile: col(3), fogc: col(1) }
    // ---- 相机：挂在主角身后，朝向平滑跟随路线（直角拐弯 = 90° 转身）----
    world(D, 0, hw)
    const th = hw.th + (m.win ? (Math.PI / 2) * 0.85 : 0)
    if (!cam.init) {
      cam.th = th
      cam.init = true
    }
    let dth = th - cam.th
    while (dth > Math.PI) dth -= TAU
    while (dth < -Math.PI) dth += TAU
    cam.th += dth * (1 - Math.exp(-dt * 4.5))
    cam.fx = Math.sin(cam.th)
    cam.fz = Math.cos(cam.th)
    cam.rx = -Math.cos(cam.th)
    cam.rz = Math.sin(cam.th)
    const back = BACK - (m.sprint ? 0.4 : 0) + (m.win ? 1.2 : 0)
    // 镜头横向只跟 35% 的车道偏移：主角换道时在画面里左右移
    world(D, 0, wp)
    cam.x = wp.x - cam.fx * back
    cam.z = wp.z - cam.fz * back
    // ---- 天空、深渊、全景远景（按镜头朝向横向平移）----
    h.sky(x, W, hor + 2, C.top, C.bot)
    const ab = x.createLinearGradient(0, hor, 0, H)
    ab.addColorStop(0, rgbHex(C.bot))
    ab.addColorStop(1, rgbHex(C.abyss))
    x.fillStyle = ab
    x.fillRect(0, hor, W, H - hor)
    const pano = assetCanvas('temple_sky_pano')
    const ph = H * 0.34
    const pw = (pano.width / pano.height) * ph
    // 全景图绕一圈重复 2 次（和 3D 天空一样）：转 180° 滚过一整张
    h.panoBand(x, pano, W, hor - H * 0.3, ph, (-cam.th / Math.PI) * pw, 0.9)
    x.fillStyle = 'rgba(0,0,0,.16)'
    const span = W + 200
    for (let i = 0; i < 7; i++) {
      const px = ((((i * 173 - (cam.th / Math.PI) * pw * 1.6) % span) + span) % span) - 100
      x.fillRect(px, hor - 40 - (i % 3) * 18, 18 + (i % 2) * 10, H)
    }
    // 转弯时的色调变化：朝拐的方向扫过一道暖光
    const turnAmt = clamp(Math.abs(dth) / (Math.PI / 2), 0, 1)
    if (turnAmt > 0.05) {
      const sx = W / 2 - Math.sign(dth) * W * (0.5 - turnAmt * 0.5)
      const g = x.createRadialGradient(sx, hor, 0, sx, hor, W * 0.6)
      g.addColorStop(0, `rgba(255,214,120,${0.35 * turnAmt})`)
      g.addColorStop(1, 'rgba(255,214,120,0)')
      x.fillStyle = g
      x.fillRect(0, 0, W, H)
    }
    // ---- 以下全部进深度队列 ----
    const lo = D - 8
    const hi = D + FAR
    stonePat()
    for (const tl of tiles) {
      if (tl.d < lo || tl.d > hi) continue
      const z = (tl.x - cam.x) * cam.fx + (tl.z - cam.z) * cam.fz
      if (z < 1 || z > FAR + 4) continue
      Q.push(z, () => drawTile(tl, z, C))
    }
    for (const c of corners) {
      if (c.d < lo - 6 || c.d > hi + 8) continue
      const z = (c.x - cam.x) * cam.fx + (c.z - cam.z) * cam.fz
      if (z < -3) continue
      // 平台比压在上面的石板先画
      Q.push(z + 3.2, () => drawPlatform(c, C, z))
      const wx = c.x + Math.sin(c.th) * 2.95
      const wz = c.z + Math.cos(c.th) * 2.95
      const zw = (wx - cam.x) * cam.fx + (wz - cam.z) * cam.fz
      if (zw > NEAR) Q.push(zw, () => drawWall(c, C, zw, t))
      if (c.final) {
        const sp = cornerPt(c, 0, 2.0, 0.05, [0, 0, 0])
        if (sp[2] > NEAR) Q.push(sp[2], () => drawStatue(sp[0], sp[1], (F / sp[2]) * 1.3))
      }
    }
    // 断桥缺口：深渊里冒上来的雾光
    for (const o of m.obs) {
      if (o.d < lo || o.d > hi) continue
      if (o.v === 'gap') {
        const g = prj(world(o.d, 0, wp).x, -2.5, wp.z, [0, 0, 0])
        if (g[2] < NEAR) continue
        Q.push(g[2] + 2, () => {
          const r = (F / g[2]) * 2.4
          const gr = x.createRadialGradient(g[0], g[1], 0, g[0], g[1], r)
          gr.addColorStop(0, 'rgba(160,210,255,.35)')
          gr.addColorStop(1, 'rgba(160,210,255,0)')
          x.fillStyle = gr
          x.fillRect(g[0] - r, g[1] - r, r * 2, r * 2)
        })
        continue
      }
      world(o.d, 0, wp)
      const p = prj(wp.x, 0, wp.z, [0, 0, 0])
      if (p[2] < NEAR) continue
      Q.push(p[2], () => obstacle(o, p[0], p[1], F / p[2], clamp(p[2] / (FAR + 4), 0, 1)))
    }
    // 金币
    for (const c of m.coinList) {
      if (c.taken || c.gone || c.d < D - 2) continue
      if (c.d > D + 30) break
      world(c.d, c.x, wp)
      const p = prj(wp.x, c.h + Math.sin(t * 3 + c.d) * 0.06, wp.z, [0, 0, 0])
      if (p[2] < NEAR) continue
      Q.push(p[2], () => {
        const sc = F / p[2]
        const w2 = Math.abs(Math.cos(t * 4 + c.d)) * sc * 0.2 + sc * 0.03
        const g = x.createLinearGradient(p[0] - w2, 0, p[0] + w2, 0)
        g.addColorStop(0, '#fff0a0')
        g.addColorStop(1, '#d99a18')
        x.fillStyle = g
        x.strokeStyle = '#a06c0c'
        x.lineWidth = Math.max(1, sc * 0.03)
        x.beginPath()
        x.ellipse(p[0], p[1], w2, sc * 0.22, 0, 0, TAU)
        x.fill()
        x.stroke()
      })
    }
    // 主角
    const hp = prj(hw.x, 0, hw.z, [0, 0, 0])
    const hs = F / Math.max(1, hp[2])
    const jumpH = m.jump > 0 ? Math.sin(m.jump * Math.PI) * 0.9 : 0
    events(hp[0], hp[1] - hs * 0.8)
    Q.push(hp[2], () => {
      x.fillStyle = 'rgba(0,0,0,.3)'
      x.beginPath()
      x.ellipse(hp[0], hp[1], hs * 0.3 * (1 - jumpH * 0.4), hs * 0.07, 0, 0, TAU)
      x.fill()
      // 冲刺：脚下金色风场光环
      if (m.sprint) {
        x.strokeStyle = `rgba(255,214,90,${0.55 + Math.sin(t * 10) * 0.2})`
        x.lineWidth = Math.max(2, hs * 0.06)
        x.setLineDash([hs * 0.12, hs * 0.08])
        x.lineDashOffset = -t * hs * 2
        x.beginPath()
        x.ellipse(hp[0], hp[1] - jumpH * hs * 0.3, hs * 0.55, hs * 0.14, 0, 0, TAU)
        x.stroke()
        x.setLineDash([])
      }
      if (m.tier) {
        const g = x.createRadialGradient(hp[0], hp[1] - hs * 0.6, 0, hp[0], hp[1] - hs * 0.6, hs * 0.9)
        g.addColorStop(0, `rgba(255,210,63,${0.18 + m.tier * 0.06})`)
        g.addColorStop(1, 'rgba(255,210,63,0)')
        x.fillStyle = g
        x.fillRect(hp[0] - hs, hp[1] - hs * 1.6, hs * 2, hs * 2)
      }
      const topY = drawHero(hp[0], hp[1] - jumpH * hs, hs * 1.5, dt)
      namePlate(hp[0], topY, ctx.player().name, ctx.palette(), m.tier, t)
    })
    // 守护兽
    const roarT = m.roar
    if (m.gap < 0.34 && !m.win) {
      const bd = D - (1.2 + m.gap * 7)
      const off = -0.7 - m.gap * 1.6
      world(Math.max(-8, bd), off, wp)
      const bp = prj(wp.x, 0, wp.z, [0, 0, 0])
      if (bp[2] > 1.2) Q.push(bp[2], () => beastProj(bp[0], bp[1] - roarT * 6, (F / bp[2]) * 0.85, roarT, t))
      else Q.push(0.5, () => beastPeek(hp[0], 1 - m.gap / 0.34))
    }
    Q.flush()
    // 速度风线
    if (m.sprint || m.fast > 0.4) {
      x.strokeStyle = m.sprint ? 'rgba(255,226,122,.65)' : 'rgba(255,255,255,.5)'
      x.lineWidth = 2
      for (let i = 0; i < 5; i++) {
        const a = rnd(0, TAU)
        const r1 = rnd(W * 0.25, W * 0.4)
        x.beginPath()
        x.moveTo(W / 2 + Math.cos(a) * r1, hor + Math.sin(a) * r1 * 0.7)
        x.lineTo(W / 2 + Math.cos(a) * (r1 + 60), hor + Math.sin(a) * (r1 + 60) * 0.7)
        x.stroke()
      }
    }
    // 顶部指令条 + 前方触发点上空的铭牌
    const info = s.running ? bandInfo(m, s) : null
    hud.band(info, W)
    if (info && !info.done) {
      const c = info.c
      const d = c.kind === 'run' ? c.e : c.ob
      world(d, 0, wp)
      const p = prj(wp.x, c.kind === 'slide' ? 2.35 : c.kind === 'turn' ? 3.0 : 2.1, wp.z, [0, 0, 0])
      if (p[2] > NEAR && d - D < 30) hud.plate(info, p[0], p[1], 1.15 - (d - D) / 40, W, H)
      else hud.plate(null)
    } else hud.plate(null)
  }

  return {
    draw,
    dispose() {
      hud.dispose()
    }
  }
}
