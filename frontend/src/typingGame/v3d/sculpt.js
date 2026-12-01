/**
 * 程序化雕塑建模工具层（v3）：不用任何外部模型和图片，用四类技术把模型「雕」出来。
 *
 *  1. lathe()      旋转曲面：轮廓点经 CatmullRom 平滑后绕 Y 轴旋转（躯干、头盔、四肢、车头、排气管、石柱、火盆、魔王）
 *  2. extrude()    贝塞尔倒角挤出：Shape 画轮廓 + bevel 倒角（侧翼、尾翼、胸甲、肩甲、宽剑、拱门、刘海）
 *  3. tube() / dynTube()  三维样条管道，半径可沿路径变化；dynTube 每帧改顶点，做会甩动的马尾、飘带、刀光
 *  4. displace() + 复合贴图：值噪声顶点微雕（岩石、石板、崖壁、魔王表皮）+ Canvas 绘制颜色贴图与凹凸贴图
 *
 * 另有 bakeAO()：按高度和朝向写顶点色，模拟环境光遮蔽（底部、缝隙偏暗），省掉实时 AO。
 * 全部是 three r128~r150 的核心 API，WebGL 1 可用，ES2020 以内。
 */
import { clamp, TAU } from './util'

/* ---------------- 值噪声（3D，确定性，可做种子） ---------------- */
function hash3(x, y, z, s) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + s * 1442695041) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}
const fade = t => t * t * (3 - 2 * t)
export function noise3(x, y, z, s = 0) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const zi = Math.floor(z)
  const xf = fade(x - xi)
  const yf = fade(y - yi)
  const zf = fade(z - zi)
  const L = (a, b, t) => a + (b - a) * t
  const c = (i, j, k) => hash3(xi + i, yi + j, zi + k, s)
  return L(
    L(L(c(0, 0, 0), c(1, 0, 0), xf), L(c(0, 1, 0), c(1, 1, 0), xf), yf),
    L(L(c(0, 0, 1), c(1, 0, 1), xf), L(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf
  )
}
/** 分形噪声，返回约 -1~1 */
export function fbm(x, y, z, s = 0, oct = 3) {
  let a = 0
  let amp = 1
  let f = 1
  let n = 0
  for (let i = 0; i < oct; i++) {
    a += (noise3(x * f, y * f, z * f, s + i * 17) * 2 - 1) * amp
    n += amp
    amp *= 0.5
    f *= 2.03
  }
  return a / n
}
/** 简单可复现随机数 */
export function rng(seed) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

/* ---------------- 1. 旋转曲面 ---------------- */
/**
 * pts：[[半径, 高度], ...] 从下往上；o.div 插值段数、o.segs 圆周段数、o.sx/o.sz 横向压扁（椭圆截面）
 * 首尾半径给 0 就是封口的圆润体（头、史莱姆）
 */
export function lathe(T, pts, o = {}) {
  const curve = new T.CatmullRomCurve3(
    pts.map(p => new T.Vector3(p[0], p[1], 0)),
    false,
    'centripetal'
  )
  const sp = curve.getPoints(o.div || Math.max(5, Math.round(pts.length * 1.8)))
  const v2 = sp.map(p => new T.Vector2(Math.max(0.0005, p.x), p.y))
  const g = new T.LatheGeometry(v2, o.segs || 14, o.phiStart || 0, o.phiLength || TAU)
  if (o.sx || o.sz) g.scale(o.sx || 1, 1, o.sz || 1)
  return g
}

/* ---------------- 2. 倒角挤出 ---------------- */
/**
 * draw(sh)：在 THREE.Shape 上 moveTo / lineTo / quadraticCurveTo / bezierCurveTo 画轮廓
 * o.depth 厚度，o.bevel 倒角大小，o.center 是否居中，o.holes 可选
 */
export function extrude(T, draw, o = {}) {
  const sh = new T.Shape()
  draw(sh)
  if (o.holes) for (const hd of o.holes) {
    const h = new T.Path()
    hd(h)
    sh.holes.push(h)
  }
  const bevel = o.bevel == null ? 0.02 : o.bevel
  const g = new T.ExtrudeGeometry(sh, {
    depth: o.depth || 0.05,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel * 0.9,
    bevelSegments: o.bevelSegments || 2,
    curveSegments: o.curveSegments || 8
  })
  if (o.center !== false) {
    g.computeBoundingBox()
    const b = g.boundingBox
    g.translate(-(b.min.x + b.max.x) / 2, o.keepY ? 0 : -(b.min.y + b.max.y) / 2, -(b.min.z + b.max.z) / 2)
  }
  return g
}

/* ---------------- 3. 管道 ---------------- */
function frames(T, pts, closed) {
  // 简单平行移动标架：避免 Frenet 在直线段翻转
  const n = pts.length
  const tan = []
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)]
    const b = pts[Math.min(n - 1, i + 1)]
    tan.push(new T.Vector3().subVectors(b, a).normalize())
  }
  const nor = []
  const bin = []
  let up = Math.abs(tan[0].y) > 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 1, 0)
  let N = new T.Vector3().crossVectors(tan[0], up).normalize()
  for (let i = 0; i < n; i++) {
    if (i) {
      const B0 = new T.Vector3().crossVectors(tan[i - 1], tan[i])
      if (B0.lengthSq() > 1e-8) {
        B0.normalize()
        const th = Math.acos(clamp(tan[i - 1].dot(tan[i]), -1, 1))
        N = N.clone().applyAxisAngle(B0, th)
      }
    }
    nor.push(N.clone())
    bin.push(new T.Vector3().crossVectors(tan[i], N).normalize())
  }
  return { tan, nor, bin }
}
/** 半径可变的管道：pts 控制点（Vector3 或 [x,y,z]），radius 数字或 f(t 0~1) */
export function tube(T, pts, radius, o = {}) {
  const P = pts.map(p => (p.isVector3 ? p : new T.Vector3(p[0], p[1], p[2])))
  const curve = new T.CatmullRomCurve3(P, !!o.closed, 'centripetal')
  const n = o.seg || 16
  const sp = curve.getSpacedPoints(n)
  const r = typeof radius === 'function' ? radius : () => radius
  const geo = buildTube(T, sp, r, o.radial || 6, !!o.cap)
  return geo
}
function buildTube(T, sp, r, radial, cap) {
  const n = sp.length - 1
  const { nor, bin } = frames(T, sp, false)
  const pos = []
  const uv = []
  const idx = []
  for (let i = 0; i <= n; i++) {
    const rr = r(i / n)
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU
      const c = Math.cos(a)
      const s = Math.sin(a)
      pos.push(sp[i].x + rr * (c * nor[i].x + s * bin[i].x), sp[i].y + rr * (c * nor[i].y + s * bin[i].y), sp[i].z + rr * (c * nor[i].z + s * bin[i].z))
      uv.push(i / n, j / radial)
    }
  }
  for (let i = 0; i < n; i++)
    for (let j = 0; j < radial; j++) {
      const a = i * (radial + 1) + j
      const b = a + radial + 1
      idx.push(a, b, a + 1, b, b + 1, a + 1)
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}
/**
 * 会动的管道（马尾、飘带）：n 个节点、radial 圈，每帧 update(points[]) 只改顶点，不新建几何体
 */
export function dynTube(T, n, radius, radial = 5) {
  const r = typeof radius === 'function' ? radius : () => radius
  const init = []
  for (let i = 0; i < n; i++) init.push(new T.Vector3(0, -i * 0.05, 0))
  const geo = buildTube(T, init, r, radial)
  const pos = geo.attributes.position
  const tmp = []
  for (let i = 0; i < n; i++) tmp.push(new T.Vector3())
  let k = 0
  return {
    geo,
    update(pts) {
      for (let i = 0; i < n; i++) tmp[i].copy(pts[i])
      const { nor, bin } = frames(T, tmp, false)
      let p = 0
      for (let i = 0; i < n; i++) {
        const rr = r(i / (n - 1))
        for (let j = 0; j <= radial; j++) {
          const a = (j / radial) * TAU
          const c = Math.cos(a)
          const s = Math.sin(a)
          pos.setXYZ(p++, tmp[i].x + rr * (c * nor[i].x + s * bin[i].x), tmp[i].y + rr * (c * nor[i].y + s * bin[i].y), tmp[i].z + rr * (c * nor[i].z + s * bin[i].z))
        }
      }
      pos.needsUpdate = true
      // 法线不必每帧算：隔几帧算一次就够平滑
      if ((k++ & 3) === 0) geo.computeVertexNormals()
    }
  }
}

/** 刀光 / 尾迹带：保存最近 n 个「根-尖」点对，形成一条渐隐的面带（顶点色控制透明渐隐） */
export function trailRibbon(T, n, color) {
  const pos = new Float32Array(n * 2 * 3)
  const col = new Float32Array(n * 2 * 3)
  const idx = []
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(pos, 3))
  g.setAttribute('color', new T.BufferAttribute(col, 3))
  g.setIndex(idx)
  const m = new T.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
  const mesh = new T.Mesh(g, m)
  mesh.frustumCulled = false
  const roots = []
  const tips = []
  for (let i = 0; i < n; i++) {
    roots.push(new T.Vector3())
    tips.push(new T.Vector3())
  }
  const c = new T.Color(color)
  let alive = 0
  return {
    mesh,
    color: c,
    /** 每帧推一对新点；on=false 时让尾巴慢慢收掉 */
    push(root, tip, on) {
      for (let i = n - 1; i > 0; i--) {
        roots[i].copy(roots[i - 1])
        tips[i].copy(tips[i - 1])
      }
      roots[0].copy(root)
      tips[0].copy(tip)
      alive = on ? n : Math.max(0, alive - 1)
      for (let i = 0; i < n; i++) {
        pos[i * 6] = roots[i].x
        pos[i * 6 + 1] = roots[i].y
        pos[i * 6 + 2] = roots[i].z
        pos[i * 6 + 3] = tips[i].x
        pos[i * 6 + 4] = tips[i].y
        pos[i * 6 + 5] = tips[i].z
        const k = i < alive ? Math.pow(1 - i / n, 1.6) : 0
        col[i * 6] = c.r * k * 0.4
        col[i * 6 + 1] = c.g * k * 0.4
        col[i * 6 + 2] = c.b * k * 0.4
        col[i * 6 + 3] = c.r * k
        col[i * 6 + 4] = c.g * k
        col[i * 6 + 5] = c.b * k
      }
      g.attributes.position.needsUpdate = true
      g.attributes.color.needsUpdate = true
      mesh.visible = alive > 0
    }
  }
}

/* ---------------- 4. 顶点微雕 + 假 AO ---------------- */
/** 沿法线方向按噪声推拉顶点（岩石、石板、魔王表皮），完了重算平滑法线 */
export function displace(T, g, amp, freq, seed = 1, dir) {
  g.computeVertexNormals()
  const p = g.attributes.position
  const nrm = g.attributes.normal
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i)
    const y = p.getY(i)
    const z = p.getZ(i)
    const d = fbm(x * freq, y * freq, z * freq, seed, 3) * amp
    if (dir) p.setXYZ(i, x + dir[0] * d, y + dir[1] * d, z + dir[2] * d)
    else p.setXYZ(i, x + nrm.getX(i) * d, y + nrm.getY(i) * d, z + nrm.getZ(i) * d)
  }
  p.needsUpdate = true
  g.computeVertexNormals()
  return g
}
/**
 * 烘焙顶点色：base 颜色 × 环境光遮蔽（底部、朝下的面更暗）× 少量噪声色斑
 * o.y0/o.y1 高度范围，o.min 最暗系数，o.tint 色斑颜色，o.tintAmt 色斑强度
 */
export function bakeAO(T, g, base, o = {}) {
  g.computeBoundingBox()
  const b = g.boundingBox
  const y0 = o.y0 == null ? b.min.y : o.y0
  const y1 = o.y1 == null ? b.max.y : o.y1
  const p = g.attributes.position
  if (!g.attributes.normal) g.computeVertexNormals()
  const nrm = g.attributes.normal
  const c = new T.Color(base)
  const tint = o.tint != null ? new T.Color(o.tint) : null
  const arr = new Float32Array(p.count * 3)
  const mn = o.min == null ? 0.55 : o.min
  for (let i = 0; i < p.count; i++) {
    const h = clamp((p.getY(i) - y0) / Math.max(1e-4, y1 - y0), 0, 1)
    const down = clamp(-nrm.getY(i), 0, 1)
    let k = mn + (1 - mn) * Math.pow(h, o.pow || 0.6)
    k *= 1 - down * 0.35
    let r = c.r * k
    let gg = c.g * k
    let bb = c.b * k
    if (tint) {
      const n = clamp(fbm(p.getX(i) * 3, p.getY(i) * 3, p.getZ(i) * 3, 7, 2) * 0.5 + 0.5, 0, 1)
      const t = Math.max(0, n - 0.45) * 2 * (o.tintAmt || 0.6)
      r += (tint.r * k - r) * t
      gg += (tint.g * k - gg) * t
      bb += (tint.b * k - bb) * t
    }
    arr[i * 3] = r
    arr[i * 3 + 1] = gg
    arr[i * 3 + 2] = bb
  }
  g.setAttribute('color', new T.BufferAttribute(arr, 3))
  return g
}

/* ---------------- 程序化复合贴图（颜色 + 凹凸） ---------------- */
function cv(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
function tex(T, c, rep) {
  const t = new T.CanvasTexture(c)
  if (rep) {
    t.wrapS = t.wrapT = T.RepeatWrapping
    t.repeat.set(rep[0], rep[1])
  }
  t.anisotropy = 2
  return t
}

/**
 * 每个场景一套「材质工坊」：贴图都缓存在这里，场景销毁时随 disposeTree 一起释放
 */
export function createKit(T) {
  const cache = {}
  const once = (k, fn) => cache[k] || (cache[k] = fn())

  /** 青苔裂纹石砖 / 古道石板：返回 { map, bump } */
  function stone(o = {}) {
    const key = 'stone' + JSON.stringify(o)
    return once(key, () => {
      const W = 256
      const r = rng(o.seed || 7)
      const c = cv(W, W)
      const b = cv(W, W)
      const x = c.getContext('2d')
      const y = b.getContext('2d')
      const base = o.base || [128, 122, 108]
      x.fillStyle = `rgb(${base})`
      x.fillRect(0, 0, W, W)
      y.fillStyle = '#9a9a9a'
      y.fillRect(0, 0, W, W)
      // 颗粒
      for (let i = 0; i < 2600; i++) {
        const px = r() * W
        const py = r() * W
        const v = (r() - 0.5) * 40
        x.fillStyle = `rgba(${base[0] + v | 0},${base[1] + v | 0},${base[2] + v | 0},.6)`
        x.fillRect(px, py, 2, 2)
        y.fillStyle = `rgba(${150 + v * 2 | 0},${150 + v * 2 | 0},${150 + v * 2 | 0},.5)`
        y.fillRect(px, py, 2, 2)
      }
      // 砖缝
      const rows = o.rows || 2
      const cols = o.cols || 2
      x.strokeStyle = 'rgba(40,34,28,.75)'
      y.strokeStyle = '#2a2a2a'
      x.lineWidth = y.lineWidth = 5
      for (let i = 0; i <= rows; i++) {
        const yy = (i * W) / rows
        x.beginPath(); x.moveTo(0, yy); x.lineTo(W, yy); x.stroke()
        y.beginPath(); y.moveTo(0, yy); y.lineTo(W, yy); y.stroke()
        if (i < rows)
          for (let j = 0; j <= cols; j++) {
            const xx = ((j + (i % 2) * 0.5) * W) / cols
            x.beginPath(); x.moveTo(xx, yy); x.lineTo(xx, yy + W / rows); x.stroke()
            y.beginPath(); y.moveTo(xx, yy); y.lineTo(xx, yy + W / rows); y.stroke()
          }
      }
      // 裂纹
      x.lineWidth = 1.6
      y.lineWidth = 2
      for (let k = 0; k < (o.cracks || 6); k++) {
        let px = r() * W
        let py = r() * W
        x.beginPath(); y.beginPath()
        x.moveTo(px, py); y.moveTo(px, py)
        for (let s = 0; s < 6; s++) {
          px += (r() - 0.5) * 40
          py += (r() - 0.5) * 40
          x.lineTo(px, py); y.lineTo(px, py)
        }
        x.strokeStyle = 'rgba(30,26,22,.65)'
        y.strokeStyle = '#333'
        x.stroke(); y.stroke()
      }
      // 青苔
      const moss = o.moss == null ? 0.5 : o.moss
      if (moss > 0)
        for (let k = 0; k < 40 * moss; k++) {
          const px = r() * W
          const py = r() * W
          const rr = 6 + r() * 22
          const gr = x.createRadialGradient(px, py, 0, px, py, rr)
          const mc = o.mossColor || [86, 128, 52]
          gr.addColorStop(0, `rgba(${mc},.75)`)
          gr.addColorStop(1, `rgba(${mc},0)`)
          x.fillStyle = gr
          x.fillRect(px - rr, py - rr, rr * 2, rr * 2)
          y.fillStyle = 'rgba(200,200,200,.25)'
          y.beginPath(); y.arc(px, py, rr * 0.6, 0, TAU); y.fill()
        }
      return { map: tex(T, c, o.rep), bump: tex(T, b, o.rep) }
    })
  }

  /** 车漆：碳纤维 / 拉丝金属 + 赛车拉花 + 车号 */
  function paint(o) {
    const key = 'paint' + JSON.stringify(o)
    return once(key, () => {
      const W = 256
      const c = cv(W, W)
      const b = cv(W, W)
      const x = c.getContext('2d')
      const y = b.getContext('2d')
      x.fillStyle = o.main
      x.fillRect(0, 0, W, W)
      y.fillStyle = '#808080'
      y.fillRect(0, 0, W, W)
      // 拉丝
      for (let i = 0; i < 220; i++) {
        const yy = Math.random() * W
        x.fillStyle = `rgba(255,255,255,${Math.random() * 0.06})`
        x.fillRect(0, yy, W, 1)
        y.fillStyle = `rgba(255,255,255,${Math.random() * 0.15})`
        y.fillRect(0, yy, W, 1)
      }
      // 车身中线拉花
      x.fillStyle = o.alt
      x.fillRect(W * 0.42, 0, W * 0.16, W)
      x.fillStyle = '#ffffff'
      x.fillRect(W * 0.4, 0, W * 0.02, W)
      x.fillRect(W * 0.58, 0, W * 0.02, W)
      // 斜向闪电拉花
      x.fillStyle = o.alt
      x.beginPath()
      x.moveTo(0, W * 0.7); x.lineTo(W * 0.3, W * 0.55); x.lineTo(W * 0.22, W * 0.68); x.lineTo(W * 0.4, W * 0.6)
      x.lineTo(W * 0.4, W * 0.66); x.lineTo(0, W * 0.85); x.fill()
      x.beginPath()
      x.moveTo(W, W * 0.7); x.lineTo(W * 0.7, W * 0.55); x.lineTo(W * 0.78, W * 0.68); x.lineTo(W * 0.6, W * 0.6)
      x.lineTo(W * 0.6, W * 0.66); x.lineTo(W, W * 0.85); x.fill()
      // 车号圆牌
      x.fillStyle = '#fff'
      x.beginPath(); x.arc(W / 2, W * 0.3, W * 0.13, 0, TAU); x.fill()
      x.strokeStyle = o.dark
      x.lineWidth = 6
      x.stroke()
      x.fillStyle = '#161a2a'
      x.font = `bold ${W * 0.15}px Arial`
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.fillText(String(o.number), W / 2, W * 0.31)
      if (o.star) {
        x.fillStyle = '#ffd23f'
        star(x, W * 0.5, W * 0.86, 16, 7)
        x.fill()
      }
      return { map: tex(T, c), bump: tex(T, b) }
    })
  }
  /** 碳纤维编织（尾翼、座舱） */
  function carbon() {
    return once('carbon', () => {
      const W = 64
      const c = cv(W, W)
      const x = c.getContext('2d')
      x.fillStyle = '#1b1e25'
      x.fillRect(0, 0, W, W)
      for (let i = 0; i < 8; i++)
        for (let j = 0; j < 8; j++) {
          const g = x.createLinearGradient(i * 8, j * 8, i * 8 + 8, j * 8 + 8)
          const on = (i + j) % 2
          g.addColorStop(0, on ? '#3a404d' : '#22262f')
          g.addColorStop(1, on ? '#22262f' : '#3a404d')
          x.fillStyle = g
          x.fillRect(i * 8, j * 8, 8, 8)
        }
      const t = tex(T, c, [4, 4])
      return { map: t, bump: t }
    })
  }
  /** 轮胎：胎纹 + 侧面字样 */
  function tire() {
    return once('tire', () => {
      const W = 128
      const c = cv(W, 32)
      const x = c.getContext('2d')
      x.fillStyle = '#18191d'
      x.fillRect(0, 0, W, 32)
      x.fillStyle = '#2c2e34'
      for (let i = 0; i < 16; i++) {
        x.beginPath()
        x.moveTo(i * 8, 0); x.lineTo(i * 8 + 5, 16); x.lineTo(i * 8, 32); x.lineTo(i * 8 + 3, 32); x.lineTo(i * 8 + 8, 16); x.lineTo(i * 8 + 3, 0)
        x.fill()
      }
      const t = tex(T, c, [3, 1])
      return { map: t, bump: t }
    })
  }
  /** 石雕符文 / 剑身符文（当自发光贴图用） */
  function runes(color) {
    return once('runes' + color, () => {
      const W = 128
      const c = cv(W, W / 4)
      const x = c.getContext('2d')
      x.fillStyle = '#000'
      x.fillRect(0, 0, W, W / 4)
      x.strokeStyle = color
      x.lineWidth = 2.2
      x.lineCap = 'round'
      const r = rng(31)
      for (let i = 0; i < 7; i++) {
        const cx = 9 + i * 18
        x.beginPath()
        for (let k = 0; k < 3; k++) {
          const a = r() * TAU
          x.moveTo(cx + Math.cos(a) * 6, 16 + Math.sin(a) * 9)
          x.lineTo(cx - Math.cos(a) * 6 * r(), 16 - Math.sin(a) * 9 * r())
        }
        x.stroke()
      }
      return tex(T, c)
    })
  }
  /** 地面魔法阵 */
  function circle(color) {
    return once('circle' + color, () => {
      const W = 256
      const c = cv(W, W)
      const x = c.getContext('2d')
      x.clearRect(0, 0, W, W)
      x.translate(W / 2, W / 2)
      x.strokeStyle = color
      x.fillStyle = color
      x.lineWidth = 4
      x.beginPath(); x.arc(0, 0, 118, 0, TAU); x.stroke()
      x.lineWidth = 2
      x.beginPath(); x.arc(0, 0, 100, 0, TAU); x.stroke()
      x.beginPath(); x.arc(0, 0, 54, 0, TAU); x.stroke()
      for (let i = 0; i < 2; i++) {
        x.beginPath()
        for (let k = 0; k <= 3; k++) {
          const a = (k / 3) * TAU + i * Math.PI / 3 - Math.PI / 2
          if (k) x.lineTo(Math.cos(a) * 100, Math.sin(a) * 100)
          else x.moveTo(Math.cos(a) * 100, Math.sin(a) * 100)
        }
        x.stroke()
      }
      // 环上的小符文：自己画几笔，不依赖系统字体（Win7 没有符文字体）
      const r = rng(5)
      x.lineWidth = 2
      for (let i = 0; i < 16; i++) {
        x.save()
        x.rotate((i / 16) * TAU)
        x.translate(0, -109)
        x.beginPath()
        x.moveTo(0, -6); x.lineTo(0, 6)
        x.moveTo(0, -2); x.lineTo(r() < 0.5 ? 4 : -4, -6 + r() * 4)
        x.moveTo(0, 2); x.lineTo(r() < 0.5 ? -4 : 4, 2 + r() * 4)
        x.stroke()
        x.restore()
      }
      return tex(T, c)
    })
  }
  /** 柔和径向光晕（火把光、金币闪、尾焰、剑气） */
  function glow() {
    return once('glow', () => {
      const W = 64
      const c = cv(W, W)
      const x = c.getContext('2d')
      const g = x.createRadialGradient(W / 2, W / 2, 0, W / 2, W / 2, W / 2)
      g.addColorStop(0, 'rgba(255,255,255,1)')
      g.addColorStop(0.25, 'rgba(255,255,255,.55)')
      g.addColorStop(0.6, 'rgba(255,255,255,.12)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = g
      x.fillRect(0, 0, W, W)
      return tex(T, c)
    })
  }
  /** 加色光晕面片（Sprite，始终面向镜头） */
  function glowSprite(color, size, opacity) {
    const m = new T.SpriteMaterial({ map: glow(), color, transparent: true, opacity: opacity == null ? 0.8 : opacity, blending: T.AdditiveBlending, depthWrite: false })
    const s = new T.Sprite(m)
    s.scale.set(size, size, 1)
    return s
  }
  /** 木纹 */
  function wood() {
    return once('wood', () => {
      const c = cv(64, 128)
      const x = c.getContext('2d')
      x.fillStyle = '#7a5434'
      x.fillRect(0, 0, 64, 128)
      for (let i = 0; i < 30; i++) {
        x.strokeStyle = `rgba(${60 + Math.random() * 40 | 0},${36 + Math.random() * 20 | 0},20,.5)`
        x.beginPath()
        const xx = Math.random() * 64
        x.moveTo(xx, 0)
        x.bezierCurveTo(xx + 6, 40, xx - 6, 80, xx + 3, 128)
        x.stroke()
      }
      const t = tex(T, c, [1, 2])
      return { map: t, bump: t }
    })
  }
  /** 树叶团（带亮暗斑） */
  function leaves(col) {
    return once('leaves' + col, () => {
      const c = cv(64, 64)
      const x = c.getContext('2d')
      x.fillStyle = col
      x.fillRect(0, 0, 64, 64)
      for (let i = 0; i < 90; i++) {
        x.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,200' : '0,30,0'},${Math.random() * 0.25})`
        x.beginPath()
        x.ellipse(Math.random() * 64, Math.random() * 64, 3 + Math.random() * 4, 2 + Math.random() * 2, Math.random() * 3, 0, TAU)
        x.fill()
      }
      return tex(T, c, [2, 2])
    })
  }
  return { stone, paint, carbon, tire, runes, circle, glow, glowSprite, wood, leaves }
}

/**
 * 把几块几何体合成一块（各自先摆好位置）：顶点色 / UV 缺了就补白色 / 0，
 * 用来把树干 + 树冠这种「同一材质的组合件」压成一次绘制，配合 InstancedMesh 用
 */
export function merge(T, list) {
  const parts = list.map(g => (g.index ? g.toNonIndexed() : g))
  let n = 0
  for (const g of parts) n += g.attributes.position.count
  const pos = new Float32Array(n * 3)
  const nor = new Float32Array(n * 3)
  const col = new Float32Array(n * 3)
  const uv = new Float32Array(n * 2)
  let o = 0
  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals()
    const c = g.attributes.position.count
    pos.set(g.attributes.position.array, o * 3)
    nor.set(g.attributes.normal.array, o * 3)
    if (g.attributes.color) col.set(g.attributes.color.array, o * 3)
    else col.fill(1, o * 3, (o + c) * 3)
    if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2)
    o += c
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.BufferAttribute(nor, 3))
  out.setAttribute('color', new T.BufferAttribute(col, 3))
  out.setAttribute('uv', new T.BufferAttribute(uv, 2))
  for (const g of list) g.dispose()
  for (const g of parts) g.dispose()
  return out
}

export function star(x, cx, cy, R, r) {
  x.beginPath()
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const rr = i % 2 ? r : R
    if (i) x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
    else x.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
  }
  x.closePath()
}

/* ---------------- 风格化三点布光 + 指数雾 ---------------- */
/**
 * 暖色主光（可投影）+ 天地双色半球光 + 背侧冷色轮廓补光；雾用 FogExp2 并与天空底色一致
 */
export function threePoint(T, scene, high, o = {}) {
  const hemi = new T.HemisphereLight(o.sky || 0xcfe6ff, o.ground || 0x6a5a40, o.hi || 0.75)
  scene.add(hemi)
  const key = new T.DirectionalLight(o.key || 0xffe2b8, o.ki || 1.0)
  key.position.set(6, 12, 7)
  scene.add(key)
  scene.add(key.target)
  if (high) {
    key.castShadow = true
    key.shadow.mapSize.set(1024, 1024)
    const c = key.shadow.camera
    const s = o.shadowSize || 8
    c.left = -s
    c.right = s
    c.top = s
    c.bottom = -s
    c.near = 1
    c.far = 50
    key.shadow.bias = -0.0015
  }
  const rim = new T.DirectionalLight(o.rim || 0x9fc8ff, o.ri || 0.55)
  rim.position.set(-5, 6, -9)
  scene.add(rim)
  scene.add(rim.target)
  scene.fog = new T.FogExp2(o.fog || 0xcfe6ff, o.density || 0.02)
  return { hemi, key, rim, fog: scene.fog }
}
