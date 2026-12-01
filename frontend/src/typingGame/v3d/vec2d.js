/**
 * Canvas 2D 兜底版（2.5D 伪透视）：只在一个 WebGL 上下文都建不起来、或 WebGL 上下文丢了还没恢复时用。
 * 三个游戏的 2D 画面各在自己的文件里：古迹奔跑 runner2d.js、极速赛道 race2d.js、勇者斗魔王 boss2d.js，
 * 这里只放共用的绘制管线、粒子池和全景条。
 *
 * 统一绘制管线 zQueue：远景（天空、全景图、远山）直接先画；之后每个物体（石板、障碍、金币、角色、车、魔王、剑气……）
 * 按「离镜头的深度 z」入队，一帧结束时从远到近（z 大的先画）严格排序再画，同深度按入队先后。
 * 所以不管物体以什么顺序产生，前后遮挡都不会反、不会穿模。
 *
 * 背景图从 ASSET_MANIFEST 取（assets.js）：配了图用图，没配就用同一套程序化纹理。
 * 三个游戏的打字联动和 3D 版完全一样（读同一个模型）。
 */
import { rnd, TAU, starPath, rgbHex } from './util'
import { runner2D } from './runner2d'
import { race2D } from './race2d'
import { boss2D } from './boss2d'

/**
 * 2.5D 统一绘制管线：push(z, 画法)；flush() 按 z 从大到小（远 → 近）排序后依次画，同 z 保持入队顺序。
 * z 用「离镜头的距离」，同一个游戏里所有物体用同一把尺子。
 */
export function zQueue() {
  const items = []
  let seq = 0
  return {
    push(z, fn) {
      items.push({ z, s: seq++, fn })
    },
    flush() {
      items.sort((a, b) => b.z - a.z || a.s - b.s)
      for (let i = 0; i < items.length; i++) items[i].fn()
      items.length = 0
      seq = 0
    },
    get size() {
      return items.length
    }
  }
}

/** 环绕全景图横向平铺画一条（off = 横向滚动的像素），alpha 透明处露出底下的渐变天空 */
function panoBand(x, img, W, y, h, off, alpha) {
  const w = (img.width / img.height) * h
  let sx = -((off % w) + w) % w
  x.globalAlpha = alpha == null ? 1 : alpha
  for (; sx < W; sx += w) x.drawImage(img, sx, y, w + 1, h)
  x.globalAlpha = 1
}

/* ---------- 小粒子池 ---------- */
function particles(N) {
  const P = []
  for (let i = 0; i < N; i++) P.push({ t: 1, life: 0 })
  let next = 0
  return {
    emit(o) {
      const p = P[next]
      next = (next + 1) % N
      Object.assign(p, { t: 0, life: o.life || 0.8, x: o.x, y: o.y, vx: o.vx || 0, vy: o.vy || 0, g: o.g || 0, s: o.s || 4, c: o.c || '#fff', add: !!o.add, star: !!o.star })
    },
    burst(x, y, c, n, sp, s, life) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * TAU
        const v = sp * (0.3 + Math.random())
        this.emit({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - sp * 0.3, g: 300, s: s * (0.6 + Math.random() * 0.8), c, life: life * (0.6 + Math.random() * 0.6), add: true })
      }
    },
    draw(x, dt) {
      for (const p of P) {
        if (p.t >= p.life) continue
        p.t += dt
        p.vy += p.g * dt
        p.x += p.vx * dt
        p.y += p.vy * dt
        const k = 1 - p.t / p.life
        x.globalAlpha = Math.max(0, k)
        x.globalCompositeOperation = p.add ? 'lighter' : 'source-over'
        x.fillStyle = p.c
        if (p.star) {
          starPath(x, p.x, p.y, p.s, p.s * 0.45)
          x.fill()
        } else {
          x.beginPath()
          x.arc(p.x, p.y, p.s * (p.add ? 1 : 1 + (1 - k)), 0, TAU)
          x.fill()
        }
      }
      x.globalAlpha = 1
      x.globalCompositeOperation = 'source-over'
    }
  }
}

function sky(x, W, H, top, bot) {
  const g = x.createLinearGradient(0, 0, 0, H)
  g.addColorStop(0, rgbHex(top))
  g.addColorStop(1, rgbHex(bot))
  x.fillStyle = g
  x.fillRect(0, 0, W, H)
}

/* ================= 三个游戏的 2D 画面 ================= */
export function vecView(kind, cv, model, ctx) {
  const x = cv.getContext('2d')
  const P = particles(220)
  const Q = zQueue()
  let W = 1
  let H = 1
  let shake = 0
  const fl = (t, px, py, c) => ctx.floatText(t, px, py, c)

  /* ---------- 古迹奔跑 / 极速赛道：各自独立的 2.5D 文件（runner2d.js、race2d.js） ---------- */
  const H2 = { P, Q, panoBand, sky, fl, shake: v => (shake = Math.max(shake, v)) }
  const run2d = kind === 'climb' ? runner2D(x, cv, model, ctx, H2) : null
  const race2d = kind === 'race' ? race2D(x, cv, model, ctx, H2) : null
  const boss2d = kind === 'boss' ? boss2D(x, cv, model, ctx, H2) : null

  return {
    resize(w, h) {
      W = Math.max(1, w)
      H = Math.max(1, h)
      cv.width = Math.round(W)
      cv.height = Math.round(H)
    },
    update(dt, s) {
      x.setTransform(1, 0, 0, 1, 0, 0)
      shake = Math.max(0, shake - dt * 30)
      if (shake) x.translate(rnd(-shake, shake), rnd(-shake, shake))
      if (kind === 'climb') run2d.draw(dt, s, W, H)
      else if (kind === 'race') race2d.draw(dt, s, W, H)
      else boss2d.draw(dt, s, W, H)
      P.draw(x, dt)
    },
    dispose() {
      run2d?.dispose()
      race2d?.dispose()
      boss2d?.dispose()
    }
  }
}
