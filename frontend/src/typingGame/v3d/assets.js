/**
 * 统一素材配置表 ASSET_MANIFEST（第 1 步：素材挂载层）。
 *
 * 三个 3D 小游戏（古迹奔跑、极速赛道、勇者斗魔王）和它们的 2D 兜底画面要用的图都从这里取：
 *   - 每个键填一个图片路径或网址。相对路径从 public/typing-game/ 算起，例如 'art/temple_stone_tile.webp'；
 *     也可以填完整网址（别的网站的图要对方允许跨域，否则当作加载失败）。
 *   - 留空、下载失败、超时、图被浏览器判为「跨域污染」：一律无缝改用内存里 Canvas 2D 现画的程序化纹理，
 *     画面不会黑、不会卡，也不会报错。
 *   - 不管原图多大，都先缩放进 2 的幂次方画布（边长 256 或 512），Win7 上的 WebGL 1.0 才能平铺（Repeat）贴图。
 *
 * 打字拼图不走这里，它的插画仍然是 public/typing-game/assets/pic-*.webp（拼图模块不动）。
 *
 * 只用 ES2020 以内的语法，不依赖 three.js（three 的贴图由 bindTexture / assetTexture 包一层）。
 */
import { clamp } from './util'

/** 素材键 → 图片路径或网址。空字符串 = 用程序化纹理 */
export const ASSET_MANIFEST = {
  temple_stone_tile: '', // 古迹奔跑：石板路面、路肩石（无缝平铺）
  temple_sky_pano: '', // 古迹奔跑：天空远景（2:1 环绕，下沿是远山和遗迹）
  track_asphalt_tile: '', // 极速赛道：沥青路面（无缝平铺，不要画车道线，车道线由程序叠加）
  track_sky_pano: '', // 极速赛道：天空远景（2:1 环绕，下沿是远处城市和山）
  dungeon_brick_tile: '', // 勇者斗魔王：城堡石砖（无缝平铺，3D 地面 / 拱门、2D 背景墙）
  boss_stage_1: '', // 勇者斗魔王：第 1 阶段魔王立绘「翡翠史莱姆领主」（透明底 PNG，正面、居中、全身不裁切）
  boss_stage_2: '', // 第 2 阶段立绘「烈焰岩魔」（透明底）
  boss_stage_3: '', // 第 3 阶段立绘「暗影魔龙王」（透明底）
  boss_stage_4: '', // 第 4 阶段立绘「终极紫晶魔王」（透明底）；四张都空 = 用程序化果冻魔王
  hero_boy_avatar: '', // 男生头像（透明底，姓名牌和 2D 画面用）
  hero_girl_avatar: '', // 女生头像（透明底）
  kart_sprite: '' // 赛车车尾视图（透明底，车尾朝镜头、底边贴地，2D 追尾画面里学生自己的车用）
}

/**
 * 每个键的用途和目标尺寸：
 *   tile   无缝平铺贴图，缩成正方形 256 / 512
 *   pano   环绕全景，缩成 512 × 256（宽是高的 2 倍，两边都是 2 的幂）
 *   sprite 透明底的单张图，按比例放进 2 的幂画布，四周留透明
 */
export const ASSET_SPEC = {
  temple_stone_tile: { kind: 'tile', max: 512 },
  temple_sky_pano: { kind: 'pano' },
  track_asphalt_tile: { kind: 'tile', max: 256 },
  track_sky_pano: { kind: 'pano' },
  dungeon_brick_tile: { kind: 'tile', max: 512 },
  boss_stage_1: { kind: 'sprite', w: 512, h: 512 },
  boss_stage_2: { kind: 'sprite', w: 512, h: 512 },
  boss_stage_3: { kind: 'sprite', w: 512, h: 512 },
  boss_stage_4: { kind: 'sprite', w: 512, h: 512 },
  // 下面四个不是素材表的键（不能配图），只是魔王四个阶段的程序化远景
  boss_bg_1: { kind: 'pano' },
  boss_bg_2: { kind: 'pano' },
  boss_bg_3: { kind: 'pano' },
  boss_bg_4: { kind: 'pano' },
  hero_boy_avatar: { kind: 'sprite', w: 256, h: 256 },
  hero_girl_avatar: { kind: 'sprite', w: 256, h: 256 },
  kart_sprite: { kind: 'sprite', w: 512, h: 384 }
}

let BASE = ''
try {
  BASE = (import.meta.env && import.meta.env.BASE_URL ? import.meta.env.BASE_URL : '/') + 'typing-game/'
} catch (e) {
  BASE = '/typing-game/'
}

/** 运行时改配置（以后可以从后台设置读）：base = 相对路径的根，manifest = 要覆盖的键 */
export function configureAssets(o = {}) {
  if (o.base) BASE = o.base
  if (o.manifest) {
    for (const k of Object.keys(o.manifest)) {
      if (!(k in ASSET_MANIFEST)) continue
      const v = String(o.manifest[k] || '')
      if (v !== ASSET_MANIFEST[k]) {
        ASSET_MANIFEST[k] = v
        delete loaded[k]
      }
    }
  }
}

/** 最接近的 2 的幂，限制在 256 ~ 512 */
export function potSize(n) {
  const p = Math.pow(2, Math.round(Math.log2(Math.max(1, n))))
  return clamp(p, 256, 512)
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/* ======================= 加载真实图片 ======================= */
const loaded = {} // key -> { p: Promise<canvas|null>, c: canvas|null }
const TIMEOUT = 15000

function resolveUrl(src) {
  if (/^(https?:|data:|blob:)/i.test(src) || src.charAt(0) === '/') return src
  return BASE + src
}
function crossOriginOf(url) {
  try {
    const u = new URL(url, location.href)
    return u.origin !== location.origin && u.protocol !== 'data:' && u.protocol !== 'blob:'
  } catch (e) {
    return false
  }
}

/** 原图按用途缩进 2 的幂画布；画完试读 1 个像素，读不了（跨域污染）就当失败 */
function toPot(key, img) {
  const sp = ASSET_SPEC[key] || { kind: 'tile', max: 512 }
  const iw = img.naturalWidth || img.width
  const ih = img.naturalHeight || img.height
  if (!iw || !ih) return null
  let c
  if (sp.kind === 'tile') {
    const s = Math.min(sp.max || 512, potSize(Math.max(iw, ih)))
    c = makeCanvas(s, s)
    c.getContext('2d').drawImage(img, 0, 0, s, s)
  } else if (sp.kind === 'pano') {
    c = makeCanvas(512, 256)
    c.getContext('2d').drawImage(img, 0, 0, 512, 256)
  } else {
    c = makeCanvas(sp.w || potSize(iw), sp.h || potSize(ih))
    const k = Math.min(c.width / iw, c.height / ih)
    const w = iw * k
    const h = ih * k
    c.getContext('2d').drawImage(img, (c.width - w) / 2, (c.height - h) / 2, w, h)
  }
  try {
    c.getContext('2d').getImageData(0, 0, 1, 1)
  } catch (e) {
    return null
  }
  return c
}

/** 下载一张素材，成功给 2 的幂画布，失败 / 没配置给 null（只下一次，结果缓存） */
export function loadAsset(key) {
  if (loaded[key]) return loaded[key].p
  const src = ASSET_MANIFEST[key]
  const rec = { p: null, c: null }
  loaded[key] = rec
  if (!src) {
    rec.p = Promise.resolve(null)
    return rec.p
  }
  rec.p = new Promise(res => {
    const url = resolveUrl(src)
    let done = false
    const finish = c => {
      if (done) return
      done = true
      clearTimeout(timer)
      rec.c = c
      res(c)
    }
    const im = new Image()
    if (crossOriginOf(url)) im.crossOrigin = 'anonymous'
    im.onload = () => {
      let c = null
      try {
        c = toPot(key, im)
      } catch (e) {
        c = null
      }
      finish(c)
    }
    im.onerror = () => finish(null)
    const timer = setTimeout(() => finish(null), TIMEOUT)
    im.src = url
  })
  return rec.p
}

/** 已下好的真图（画布），没有就 null —— 2D 画面每帧用它判断画图片还是画矢量 */
export function assetImage(key) {
  const r = loaded[key]
  if (!r) loadAsset(key)
  return r ? r.c : null
}

/** 真图有就给真图，没有就给程序化纹理（同步，永远不空） */
export function assetCanvas(key) {
  return assetImage(key) || proceduralCanvas(key)
}

/**
 * 给一张已经在用的 three 贴图挂上素材：真图下好后把贴图的 image 换成 2 的幂画布并重新上传，
 * 没配置 / 失败就什么都不做（继续用原来的程序化贴图）。compose(ctx, w, h) 可在真图上再叠画（例如车道线），
 * onSwap(tex) 换图后回调（例如关掉和原图对不上的凹凸贴图）。
 */
export function bindTexture(T, tex, key, compose, onSwap) {
  if (!tex || !ASSET_MANIFEST[key]) return tex
  loadAsset(key).then(c => {
    if (!c) return
    let out = c
    if (compose) {
      out = makeCanvas(c.width, c.height)
      const x = out.getContext('2d')
      x.drawImage(c, 0, 0)
      compose(x, out.width, out.height)
    }
    tex.image = out
    tex.needsUpdate = true
    if (onSwap) onSwap(tex)
  })
  return tex
}

/** 新建一张 three 贴图：先用程序化画布，真图到了自动换上 */
export function assetTexture(T, key, o = {}) {
  const t = new T.CanvasTexture(proceduralCanvas(key, o.variant))
  if (o.repeat) {
    t.wrapS = t.wrapT = T.RepeatWrapping
    t.repeat.set(o.repeat[0], o.repeat[1])
  }
  if (o.clampV) t.wrapT = T.ClampToEdgeWrapping
  t.minFilter = T.LinearFilter
  t.generateMipmaps = false
  t.anisotropy = 2
  return bindTexture(T, t, key, o.compose)
}

/* ======================= 程序化兜底纹理 ======================= */
// 每次调用结果一样（固定种子），这样同一个场景重建时画面不跳
function seeded(seed) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}
const procCache = {}

/** 程序化纹理（2 的幂画布，缓存） */
export function proceduralCanvas(key, variant) {
  const ck = key + (variant || '')
  if (procCache[ck]) return procCache[ck]
  const painter = PAINT[key] || (/^boss_stage_/.test(key) ? PAINT.boss_stage_1 : PAINT.temple_stone_tile)
  const sp = ASSET_SPEC[key] || { kind: 'tile', max: 256 }
  const w = sp.kind === 'pano' ? 512 : sp.kind === 'sprite' ? sp.w : sp.max || 256
  const h = sp.kind === 'pano' ? 256 : sp.kind === 'sprite' ? sp.h : sp.max || 256
  const c = makeCanvas(w, h)
  painter(c.getContext('2d'), w, h, variant)
  procCache[ck] = c
  return c
}

/* 平铺用：在 (x,y) 画一个东西，同时在四个边界的另一侧补画，保证无缝 */
function wrapDraw(w, h, x, y, r, fn) {
  for (const dx of [-w, 0, w]) for (const dy of [-h, 0, h]) {
    if (x + dx + r < 0 || x + dx - r > w || y + dy + r < 0 || y + dy - r > h) continue
    fn(x + dx, y + dy)
  }
}

function grain(x, w, h, r, n, base, amp, alpha, size) {
  for (let i = 0; i < n; i++) {
    const v = (r() - 0.5) * amp
    x.fillStyle = `rgba(${(base[0] + v) | 0},${(base[1] + v) | 0},${(base[2] + v) | 0},${alpha})`
    x.fillRect(r() * w, r() * h, size, size)
  }
}

function crack(x, r, px, py, len, col, lw) {
  x.strokeStyle = col
  x.lineWidth = lw
  x.beginPath()
  x.moveTo(px, py)
  for (let s = 0; s < len; s++) {
    px += (r() - 0.5) * 30
    py += (r() - 0.5) * 30
    x.lineTo(px, py)
  }
  x.stroke()
}

/* 远景剪影：沿宽度方向首尾相接（u=0 和 u=1 对齐），所以环绕一圈不会有接缝 */
function ridge(x, w, h, r, y0, amp, col, steps, jag) {
  const pts = []
  const ph = r() * 10
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const v = Math.sin(t * Math.PI * 2 * 2 + ph) * 0.5 + Math.sin(t * Math.PI * 2 * 5 + ph * 2) * 0.3 + Math.sin(t * Math.PI * 2 * 11) * 0.12 * jag
    pts.push([t * w, y0 - (v * 0.5 + 0.5) * amp])
  }
  x.fillStyle = col
  x.beginPath()
  x.moveTo(0, h)
  for (const p of pts) x.lineTo(p[0], p[1])
  x.lineTo(w, h)
  x.fill()
}

function clouds(x, w, h, r, n, y0, y1, col) {
  for (let i = 0; i < n; i++) {
    const cx = r() * w
    const cy = y0 + r() * (y1 - y0)
    const s = 18 + r() * 40
    wrapDraw(w, h, cx, cy, s * 3, (px, py) => {
      for (let k = 0; k < 5; k++) {
        const g = x.createRadialGradient(px + (k - 2) * s * 0.55, py + Math.sin(k) * s * 0.15, 0, px + (k - 2) * s * 0.55, py, s * (0.6 + (k % 2) * 0.25))
        g.addColorStop(0, col)
        g.addColorStop(1, 'rgba(255,255,255,0)')
        x.fillStyle = g
        x.fillRect(px - s * 2.5, py - s, s * 5, s * 2)
      }
    })
  }
}

const PAINT = {
  /* 古迹石板：砂岩大方砖 + 青苔 + 裂纹 */
  temple_stone_tile(x, w, h) {
    const r = seeded(3)
    x.fillStyle = '#968e7c'
    x.fillRect(0, 0, w, h)
    grain(x, w, h, r, 9000, [150, 142, 124], 46, 0.55, 2)
    const n = 2
    const s = w / n
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const g = x.createLinearGradient(j * s, i * s, j * s + s, i * s + s)
      g.addColorStop(0, 'rgba(255,240,210,.10)')
      g.addColorStop(1, 'rgba(40,30,20,.12)')
      x.fillStyle = g
      x.fillRect(j * s + 3, i * s + 3, s - 6, s - 6)
    }
    x.strokeStyle = 'rgba(42,34,26,.8)'
    x.lineWidth = 6
    for (let i = 0; i <= n; i++) {
      x.beginPath(); x.moveTo(0, i * s); x.lineTo(w, i * s); x.stroke()
      x.beginPath(); x.moveTo(i * s, 0); x.lineTo(i * s, h); x.stroke()
    }
    for (let k = 0; k < 9; k++) crack(x, r, r() * w, r() * h, 6, 'rgba(30,26,22,.6)', 1.6)
    for (let k = 0; k < 26; k++) {
      const px = r() * w
      const py = r() * h
      const rr = 6 + r() * 22
      wrapDraw(w, h, px, py, rr, (qx, qy) => {
        const g = x.createRadialGradient(qx, qy, 0, qx, qy, rr)
        g.addColorStop(0, 'rgba(84,122,52,.55)')
        g.addColorStop(1, 'rgba(84,122,52,0)')
        x.fillStyle = g
        x.fillRect(qx - rr, qy - rr, rr * 2, rr * 2)
      })
    }
  },
  /* 古迹天空：云 + 远处丛林山脊 + 遗迹塔剪影（透明底，叠在渐变天空上） */
  temple_sky_pano(x, w, h) {
    const r = seeded(21)
    clouds(x, w, h, r, 16, h * 0.12, h * 0.5, 'rgba(255,255,255,.55)')
    ridge(x, w, h, r, h * 0.78, h * 0.3, 'rgba(92,118,112,.55)', 64, 1)
    // 遗迹塔
    x.fillStyle = 'rgba(70,84,78,.75)'
    for (let i = 0; i < 6; i++) {
      const cx = ((i + r() * 0.6) / 6) * w
      const tw = 10 + r() * 14
      const th = h * (0.18 + r() * 0.16)
      const by = h * 0.86
      x.fillRect(cx - tw / 2, by - th, tw, th)
      x.beginPath()
      x.moveTo(cx - tw * 0.8, by - th)
      x.lineTo(cx, by - th - tw * 1.4)
      x.lineTo(cx + tw * 0.8, by - th)
      x.fill()
    }
    ridge(x, w, h, r, h * 0.95, h * 0.2, 'rgba(48,72,54,.85)', 80, 1.4)
  },
  /* 沥青：深灰 + 细碎石子 + 轻微补丁（不画车道线） */
  track_asphalt_tile(x, w, h) {
    const r = seeded(9)
    x.fillStyle = '#3b3f4a'
    x.fillRect(0, 0, w, h)
    grain(x, w, h, r, 5200, [62, 66, 76], 34, 0.6, 1.5)
    for (let i = 0; i < 600; i++) {
      x.fillStyle = `rgba(255,255,255,${0.03 + r() * 0.07})`
      x.fillRect(r() * w, r() * h, 1.5, 1.5)
    }
    for (let k = 0; k < 4; k++) {
      const px = r() * w
      const py = r() * h
      const rr = 20 + r() * 30
      wrapDraw(w, h, px, py, rr, (qx, qy) => {
        x.fillStyle = 'rgba(0,0,0,.08)'
        x.beginPath()
        x.ellipse(qx, qy, rr, rr * 0.6, r() * 3, 0, Math.PI * 2)
        x.fill()
      })
    }
  },
  /* 赛道天空：云 + 远山 + 城市天际线（透明底） */
  track_sky_pano(x, w, h) {
    const r = seeded(33)
    clouds(x, w, h, r, 18, h * 0.1, h * 0.55, 'rgba(255,255,255,.6)')
    ridge(x, w, h, r, h * 0.8, h * 0.28, 'rgba(110,140,170,.5)', 64, 0.6)
    x.fillStyle = 'rgba(70,86,120,.7)'
    let cx = 0
    while (cx < w) {
      const bw = 6 + r() * 14
      const bh = h * (0.05 + r() * 0.16)
      x.fillRect(cx, h * 0.9 - bh, bw, bh + h * 0.1)
      cx += bw + r() * 4
    }
    ridge(x, w, h, r, h * 0.97, h * 0.1, 'rgba(60,110,70,.85)', 80, 0.8)
  },
  /* 地牢石砖：错缝砖墙 + 深色缝 + 少量苔藓 */
  dungeon_brick_tile(x, w, h) {
    const r = seeded(11)
    x.fillStyle = '#2c2834'
    x.fillRect(0, 0, w, h)
    const rows = 8
    const cols = 4
    const bh = h / rows
    const bw = w / cols
    for (let i = 0; i < rows; i++) for (let j = -1; j < cols; j++) {
      const ox = (i % 2) * bw * 0.5
      const g = 92 + r() * 30
      x.fillStyle = `rgb(${g | 0},${(g - 8) | 0},${(g + 14) | 0})`
      x.fillRect(j * bw + ox + 3, i * bh + 3, bw - 6, bh - 6)
      const hl = x.createLinearGradient(0, i * bh, 0, i * bh + bh)
      hl.addColorStop(0, 'rgba(255,255,255,.10)')
      hl.addColorStop(1, 'rgba(0,0,0,.18)')
      x.fillStyle = hl
      x.fillRect(j * bw + ox + 3, i * bh + 3, bw - 6, bh - 6)
    }
    grain(x, w, h, r, 6000, [110, 104, 124], 40, 0.35, 2)
    for (let k = 0; k < 7; k++) crack(x, r, r() * w, r() * h, 5, 'rgba(20,16,26,.6)', 1.4)
    for (let k = 0; k < 10; k++) {
      const px = r() * w
      const py = r() * h
      const rr = 8 + r() * 16
      wrapDraw(w, h, px, py, rr, (qx, qy) => {
        const g = x.createRadialGradient(qx, qy, 0, qx, qy, rr)
        g.addColorStop(0, 'rgba(70,110,80,.45)')
        g.addColorStop(1, 'rgba(70,110,80,0)')
        x.fillStyle = g
        x.fillRect(qx - rr, qy - rr, rr * 2, rr * 2)
      })
    }
  },
  boss_bg_1(x, w, h) {
    bossStage(x, w, h, 1)
  },
  boss_bg_2(x, w, h) {
    bossStage(x, w, h, 2)
  },
  boss_bg_3(x, w, h) {
    bossStage(x, w, h, 3)
  },
  boss_bg_4(x, w, h) {
    bossStage(x, w, h, 4)
  },
  boss_stage_1(x, w, h) {
    x.clearRect(0, 0, w, h) // 没配立绘时魔王由代码现画，这里留空（透明）
  },
  hero_boy_avatar(x, w, h) {
    avatar(x, w, h, false)
  },
  hero_girl_avatar(x, w, h) {
    avatar(x, w, h, true)
  },
  kart_sprite(x, w, h) {
    // 车尾视角的示意卡丁车（真图请按同样构图画：车尾朝镜头、两侧后轮着地、底边贴画布底）
    const cx = w / 2
    const by = h * 0.96
    const u = w * 0.9
    x.fillStyle = 'rgba(0,0,0,.28)'
    x.beginPath()
    x.ellipse(cx, by, u * 0.5, u * 0.05, 0, 0, Math.PI * 2)
    x.fill()
    const g = x.createLinearGradient(0, by - u * 0.46, 0, by - u * 0.06)
    g.addColorStop(0, '#ff9a8a')
    g.addColorStop(0.45, '#e8343a')
    g.addColorStop(1, '#8a1a24')
    x.fillStyle = g
    x.beginPath()
    x.moveTo(cx - u * 0.34, by - u * 0.08)
    x.bezierCurveTo(cx - u * 0.4, by - u * 0.18, cx - u * 0.36, by - u * 0.3, cx - u * 0.2, by - u * 0.33)
    x.quadraticCurveTo(cx, by - u * 0.46, cx + u * 0.2, by - u * 0.33)
    x.bezierCurveTo(cx + u * 0.36, by - u * 0.3, cx + u * 0.4, by - u * 0.18, cx + u * 0.34, by - u * 0.08)
    x.closePath()
    x.fill()
    x.fillStyle = '#f5f7ff'
    x.beginPath()
    x.arc(cx, by - u * 0.58, u * 0.1, 0, Math.PI * 2)
    x.fill()
    x.fillStyle = '#22273a'
    x.fillRect(cx - u * 0.36, by - u * 0.37, u * 0.72, u * 0.07)
    for (const sd of [-1, 1]) {
      x.fillStyle = '#15161c'
      x.fillRect(cx + sd * u * 0.39 - u * 0.11, by - u * 0.3, u * 0.22, u * 0.3)
      x.fillStyle = '#c9ced8'
      x.beginPath()
      x.arc(cx + sd * u * 0.1, by - u * 0.1, u * 0.04, 0, Math.PI * 2)
      x.fill()
    }
  },
}

/* 魔王四个形态的背景：洞窟水晶 / 火山熔岩 / 暗影尖塔 / 黄金王座厅（透明天空 + 不透明近景剪影） */
function bossStage(x, w, h, n) {
  const r = seeded(40 + n)
  const glow = ['', 'rgba(110,255,150,', 'rgba(255,120,40,', 'rgba(190,110,255,', 'rgba(255,210,90,'][n]
  const far = ['', 'rgba(40,70,64,.8)', 'rgba(70,30,26,.85)', 'rgba(36,24,58,.85)', 'rgba(90,64,40,.8)'][n]
  const near = ['', 'rgba(22,40,36,.95)', 'rgba(36,14,12,.95)', 'rgba(18,12,32,.95)', 'rgba(56,38,22,.95)'][n]
  // 背光
  for (let i = 0; i < 5; i++) {
    const cx = ((i + 0.5) / 5) * w
    const g = x.createRadialGradient(cx, h * 0.8, 0, cx, h * 0.8, h * 0.6)
    g.addColorStop(0, glow + '.35)')
    g.addColorStop(1, glow + '0)')
    x.fillStyle = g
    x.fillRect(cx - h * 0.6, h * 0.2, h * 1.2, h * 0.8)
  }
  if (n === 3) {
    x.fillStyle = 'rgba(235,225,255,.85)'
    x.beginPath()
    x.arc(w * 0.25, h * 0.25, 18, 0, Math.PI * 2)
    x.fill()
  }
  ridge(x, w, h, r, h * 0.8, h * 0.32, far, 48, n === 2 ? 2 : 1)
  if (n === 1) {
    // 水晶簇
    for (let i = 0; i < 14; i++) {
      const cx = r() * w
      const ch = h * (0.1 + r() * 0.22)
      const cw = 6 + r() * 10
      x.fillStyle = `rgba(120,255,170,${0.35 + r() * 0.3})`
      x.beginPath()
      x.moveTo(cx - cw, h * 0.92)
      x.lineTo(cx, h * 0.92 - ch)
      x.lineTo(cx + cw, h * 0.92)
      x.fill()
    }
  } else if (n === 2) {
    // 熔岩河的反光
    const g = x.createLinearGradient(0, h * 0.86, 0, h)
    g.addColorStop(0, 'rgba(255,140,40,.0)')
    g.addColorStop(1, 'rgba(255,90,20,.65)')
    x.fillStyle = g
    x.fillRect(0, h * 0.86, w, h * 0.14)
  } else if (n === 3) {
    // 尖塔
    x.fillStyle = 'rgba(28,18,46,.9)'
    for (let i = 0; i < 8; i++) {
      const cx = ((i + r()) / 8) * w
      const tw = 8 + r() * 10
      const th = h * (0.25 + r() * 0.3)
      x.beginPath()
      x.moveTo(cx - tw, h * 0.9)
      x.lineTo(cx - tw * 0.4, h * 0.9 - th * 0.8)
      x.lineTo(cx, h * 0.9 - th)
      x.lineTo(cx + tw * 0.4, h * 0.9 - th * 0.8)
      x.lineTo(cx + tw, h * 0.9)
      x.fill()
    }
  } else {
    // 金柱 + 挂旗
    for (let i = 0; i < 10; i++) {
      const cx = ((i + 0.5) / 10) * w
      x.fillStyle = 'rgba(150,110,60,.85)'
      x.fillRect(cx - 7, h * 0.42, 14, h * 0.5)
      x.fillStyle = 'rgba(190,40,60,.8)'
      x.beginPath()
      x.moveTo(cx - 12, h * 0.46)
      x.lineTo(cx + 12, h * 0.46)
      x.lineTo(cx + 12, h * 0.66)
      x.lineTo(cx, h * 0.62)
      x.lineTo(cx - 12, h * 0.66)
      x.fill()
    }
  }
  ridge(x, w, h, r, h * 0.97, h * 0.1, near, 64, 1)
}

function avatar(x, w, h, girl) {
  const cx = w / 2
  const cy = h / 2
  const R = w * 0.46
  const ring = x.createLinearGradient(0, 0, 0, h)
  ring.addColorStop(0, girl ? '#ff9ad0' : '#7ac8ff')
  ring.addColorStop(1, girl ? '#e0559a' : '#3a82e0')
  x.fillStyle = ring
  x.beginPath()
  x.arc(cx, cy, R, 0, Math.PI * 2)
  x.fill()
  x.fillStyle = '#fff4ea'
  x.beginPath()
  x.arc(cx, cy, R * 0.88, 0, Math.PI * 2)
  x.fill()
  // 脸
  x.fillStyle = '#ffd9b8'
  x.beginPath()
  x.ellipse(cx, cy + R * 0.12, R * 0.5, R * 0.54, 0, 0, Math.PI * 2)
  x.fill()
  // 头发
  x.fillStyle = girl ? '#4a2a22' : '#2b2030'
  x.beginPath()
  x.ellipse(cx, cy - R * 0.2, R * 0.56, R * 0.4, 0, Math.PI, Math.PI * 2)
  x.fill()
  if (girl) {
    for (const s of [-1, 1]) {
      x.beginPath()
      x.ellipse(cx + s * R * 0.58, cy + R * 0.05, R * 0.14, R * 0.36, s * 0.2, 0, Math.PI * 2)
      x.fill()
    }
    x.fillStyle = '#ff6fae'
    x.beginPath()
    x.arc(cx + R * 0.36, cy - R * 0.42, R * 0.1, 0, Math.PI * 2)
    x.fill()
  } else {
    x.beginPath()
    x.moveTo(cx - R * 0.5, cy - R * 0.2)
    x.lineTo(cx - R * 0.2, cy - R * 0.02)
    x.lineTo(cx + R * 0.1, cy - R * 0.2)
    x.lineTo(cx + R * 0.52, cy - R * 0.08)
    x.lineTo(cx + R * 0.5, cy - R * 0.3)
    x.fill()
  }
  // 眼睛和笑
  x.fillStyle = '#2a2230'
  for (const s of [-1, 1]) {
    x.beginPath()
    x.ellipse(cx + s * R * 0.2, cy + R * 0.12, R * 0.06, R * 0.09, 0, 0, Math.PI * 2)
    x.fill()
  }
  x.strokeStyle = '#b05a4a'
  x.lineWidth = R * 0.05
  x.lineCap = 'round'
  x.beginPath()
  x.arc(cx, cy + R * 0.3, R * 0.14, 0.2, Math.PI - 0.2)
  x.stroke()
  x.fillStyle = 'rgba(255,120,120,.35)'
  for (const s of [-1, 1]) {
    x.beginPath()
    x.arc(cx + s * R * 0.34, cy + R * 0.3, R * 0.08, 0, Math.PI * 2)
    x.fill()
  }
}

/** 预览页 / 调试用：每个键现在用的是真图还是程序化 */
export function assetStatus() {
  const out = {}
  for (const k of Object.keys(ASSET_MANIFEST)) out[k] = !ASSET_MANIFEST[k] ? '程序化' : loaded[k] && loaded[k].c ? '图片' : loaded[k] ? '加载中或失败→程序化' : '未加载'
  return out
}
