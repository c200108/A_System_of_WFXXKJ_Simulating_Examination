/**
 * 3D 小游戏的小工具：姓名哈希配色、数学、Canvas 画布纹理。
 * 只用 ES2020 以内的语法（Win7 + Chrome 109 能跑），不依赖 three.js。
 */

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const lerp = (a, b, t) => a + (b - a) * t
export const rnd = (a, b) => a + Math.random() * (b - a)
export const smooth = t => t * t * (3 - 2 * t)
export const TAU = Math.PI * 2

/** 弹簧：o = { x, v }，往 target 靠，带回弹（受击压扁、落地缓冲都用它） */
export function spring(o, target, dt, k = 220, d = 14) {
  o.v += (target - o.x) * k * dt
  o.v *= Math.exp(-d * dt)
  o.x += o.v * dt
}

/** 指数趋近：不管帧率多少，追的快慢都一样 */
export const approach = (cur, to, rate, dt) => cur + (to - cur) * (1 - Math.exp(-rate * dt))

/** 姓名 → 确定性哈希（同一个名字每次都一样） */
export function nameHash(name) {
  let h = 5381
  const s = String(name || '')
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return h
}

function hsl2rgb(h, s, l) {
  const k = n => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [f(0), f(8), f(4)]
}
const hex = c => '#' + c.map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('')

/**
 * 按姓名给每个学生一套专属配色：主色（围巾、披风、车身条纹）、副色、赛车号码。
 * 色相避开难看的黄绿段，饱和度、亮度固定，保证在各场景里都好看。
 */
export function namePalette(name) {
  const h = nameHash(name)
  const HUES = [0, 12, 24, 38, 160, 175, 190, 205, 220, 235, 250, 265, 280, 300, 320, 340]
  const hue = HUES[h % HUES.length] + ((h >>> 8) % 9) - 4
  const main = hsl2rgb((hue + 360) % 360, 0.72, 0.55)
  const dark = hsl2rgb((hue + 360) % 360, 0.6, 0.32)
  const alt = hsl2rgb((hue + 150) % 360, 0.65, 0.6)
  return { main, dark, alt, mainHex: hex(main), darkHex: hex(dark), altHex: hex(alt), number: (h % 98) + 2 }
}

/** 建一块内存画布，fn(ctx, w, h) 画好内容 */
export function canvas(w, h, fn) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const x = c.getContext('2d')
  if (fn) fn(x, w, h)
  return c
}

export function roundRect(x, X, Y, w, h, r) {
  x.beginPath()
  x.moveTo(X + r, Y)
  x.arcTo(X + w, Y, X + w, Y + h, r)
  x.arcTo(X + w, Y + h, X, Y + h, r)
  x.arcTo(X, Y + h, X, Y, r)
  x.arcTo(X, Y, X + w, Y, r)
  x.closePath()
}

/** 五角星路径（中心 cx,cy，外半径 R，内半径 r） */
export function starPath(x, cx, cy, R, r) {
  x.beginPath()
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const rr = i % 2 ? r : R
    if (i) x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
    else x.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
  }
  x.closePath()
}

/** 小火苗路径 */
export function flamePath(x, cx, cy, s) {
  x.beginPath()
  x.moveTo(cx, cy - s)
  x.bezierCurveTo(cx + s * 0.75, cy - s * 0.35, cx + s * 0.65, cy + s * 0.55, cx, cy + s * 0.6)
  x.bezierCurveTo(cx - s * 0.65, cy + s * 0.55, cx - s * 0.75, cy - s * 0.35, cx, cy - s)
  x.closePath()
}

/** 关卡氛围：0~3 四段 + 4 = 通关。返回两组颜色之间按进度插值的结果 */
export function mixColor(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
}
export const rgbHex = c => hex(c)
