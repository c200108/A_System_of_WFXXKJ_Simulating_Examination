/**
 * 勇者斗魔王专用的 Q 版勇者（3D，只给 boss.js 用；古迹奔跑、极速赛道仍用 avatar3d.js，互不影响）。
 *
 * 三种造型（按学生性别）：
 *   男生   Q 版骑士：弧形金属渐变头盔 + 金色额带 + 冠脊 + 飘动羽饰；胸甲、肩甲带高光；身后动态披风；双手握发光符文大剑
 *   女生   魔法少女：齐刘海 + 双层管状双马尾 + 星光发冠；从专属色渐变到配色的魔法长袍；双手握旋转的水晶星杖
 *   默认   小剑士：短发 + 专属色头巾（飘带）、专属色短上衣 + 皮腰带 + 皮护肩；双手握发光短剑
 *
 * 骨架：root（不转向）→ lean（前倾 / 位移）→ body（侧身 3/4 面向魔王，脸对着镜头）
 *       武器、双臂挂在 root 上：每帧先摆武器，再用两段式手臂 IK 把两只手「焊」在剑柄上，所以手永远握着武器、不会穿帮。
 * 待机时剑尖斜指右前方的魔王（剑角约 36°），绝不会背对怪物。
 * 材质全部是 kit3d 的 5 种 MatCap（金属 / 陶瓷 / 果冻 / 石头 / 橡胶），不吃灯光，Win7 的 WebGL1 也一样亮；
 * 静态零件按材质合批并带同次绘制的描边壳，两只手臂（上臂、前臂、肘、手）实例化，整个勇者十几次绘制。
 */
import { clamp, TAU, canvas } from './util'
import { lathe, extrude, tube, dynTube, merge } from './sculpt'
import { starGeometry } from './common3d'
import { normGender } from './avatar3d'
import { createKit3d } from './kit3d'

const hex = c => '#' + c.map(v => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, '0')).join('')
const shade = (c, k) => hex(c.map(v => (k >= 0 ? v + (1 - v) * k : v * (1 + k))))

/** Matcap 明暗球：左上亮、右下暗、边缘一圈反光 + 一个高光点 */
function matcap(T, hi, mid, lo, deep, rim, spec = 0.9) {
  const c = canvas(256, 256, x => {
    const g = x.createRadialGradient(96, 84, 6, 128, 128, 128)
    g.addColorStop(0, hi)
    g.addColorStop(0.42, mid)
    g.addColorStop(0.82, lo)
    g.addColorStop(1, deep)
    x.fillStyle = g
    x.fillRect(0, 0, 256, 256)
    const r = x.createRadialGradient(128, 128, 100, 128, 128, 128)
    r.addColorStop(0, 'rgba(0,0,0,0)')
    r.addColorStop(1, rim)
    x.fillStyle = r
    x.fillRect(0, 0, 256, 256)
    const s = x.createRadialGradient(84, 70, 0, 84, 70, 46)
    s.addColorStop(0, `rgba(255,255,255,${spec})`)
    s.addColorStop(1, 'rgba(255,255,255,0)')
    x.fillStyle = s
    x.fillRect(0, 0, 256, 256)
  })
  const t = new T.CanvasTexture(c)
  return new T.MeshMatcapMaterial({ matcap: t })
}
function glowTex(T) {
  return new T.CanvasTexture(
    canvas(64, 64, x => {
      const g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
      g.addColorStop(0, 'rgba(255,255,255,1)')
      g.addColorStop(0.35, 'rgba(255,255,255,.55)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = g
      x.fillRect(0, 0, 64, 64)
    })
  )
}
function runeTex(T) {
  const c = canvas(32, 256, x => {
    x.clearRect(0, 0, 32, 256)
    x.strokeStyle = '#fff'
    x.lineWidth = 3
    x.lineCap = 'round'
    for (let i = 0; i < 6; i++) {
      const y = 22 + i * 38
      x.beginPath()
      if (i % 3 === 0) {
        x.moveTo(8, y)
        x.lineTo(24, y + 14)
        x.moveTo(24, y)
        x.lineTo(8, y + 14)
      } else if (i % 3 === 1) {
        x.moveTo(16, y - 2)
        x.lineTo(16, y + 18)
        x.moveTo(8, y + 6)
        x.lineTo(24, y + 6)
      } else {
        x.arc(16, y + 8, 7, 0, TAU)
      }
      x.stroke()
    }
  })
  return new T.CanvasTexture(c)
}

export function makeBossHero(T, o) {
  const gender = normGender(o.gender)
  const girl = gender === 'girl'
  const boy = gender === 'boy'
  const exp = !girl && !boy
  const pal = o.palette
  const main = pal.main
  const alt = pal.alt || pal.main
  const UP = new T.Vector3(0, 1, 0)
  const disposables = []
  const K3 = o.K3 || createKit3d(T, null)
  const C = c => new T.Color(c[0], c[1], c[2])
  const M = {
    steel: K3.mat('metal', { color: 0xf0f5fc, add: 0x1c2430 }),
    gold: K3.mat('metal', { color: 0xffc94a }),
    main: K3.mat('ceramic', { color: C(main) }),
    alt: K3.mat('ceramic', { color: C(alt) }),
    cloth: K3.mat('rubber', { color: 0x4a5476 }),
    skin: K3.mat('ceramic', { color: 0xffdcc6 }),
    white: K3.mat('ceramic', { color: 0xf4f7fd }),
    hair: K3.mat('rubber', { color: girl ? 0x8a4c34 : 0x5a3e30 }),
    hair2: K3.mat('ceramic', { color: 0xe0a47c }),
    leather: K3.mat('rubber', { color: 0x9a6238 }),
    blade: K3.mat('ceramic', { color: 0xe4ecf8, add: 0x1a2232 }),
    vc: K3.mat('ceramic', { vc: true })
  }
  const gl = glowTex(T)
  disposables.push(gl)
  const mesh = (g, m) => new T.Mesh(g, m)

  const root = new T.Group()
  const lean = new T.Group()
  lean.position.y = 0.3
  root.add(lean)
  const body = new T.Group()
  body.position.y = -0.3
  body.rotation.y = 0.85 // 侧身 3/4：胸口朝魔王，脸朝镜头
  lean.add(body)

  /* ---------- 腿、靴 ---------- */
  const bootG = lathe(T, [[0.001, 0], [0.085, 0.005], [0.096, 0.05], [0.082, 0.12], [0.07, 0.15], [0.001, 0.16]], { segs: 9, div: 6, sz: 1.3 })
  const legG = lathe(T, [[0.058, 0.12], [0.064, 0.22], [0.07, 0.3]], { segs: 7, div: 2 })
  for (const s of [-1, 1]) {
    const b = mesh(bootG, boy ? M.steel : M.leather)
    b.position.set(s * 0.1, 0, 0.02)
    body.add(b)
    const l = mesh(legG, girl ? M.white : M.cloth)
    l.position.set(s * 0.1, 0, 0)
    body.add(l)
  }
  /* ---------- 腰甲 / 裙甲 ---------- */
  if (girl) {
    // 渐变魔法长袍：下摆是配色，往上渐变成专属色
    const skG = lathe(T, [[0.37, 0.02], [0.35, 0.1], [0.32, 0.22], [0.25, 0.35], [0.185, 0.46]], { segs: 14, div: 6, sz: 0.92 })
    {
      const pp = skG.attributes.position
      const col = new Float32Array(pp.count * 3)
      const ca = C(alt)
      const cm = C(main)
      const tmpC = new T.Color()
      for (let i = 0; i < pp.count; i++) {
        tmpC.copy(ca).lerp(cm, clamp((pp.getY(i) - 0.02) / 0.4, 0, 1))
        col[i * 3] = tmpC.r
        col[i * 3 + 1] = tmpC.g
        col[i * 3 + 2] = tmpC.b
      }
      skG.setAttribute('color', new T.BufferAttribute(col, 3))
    }
    body.add(mesh(skG, M.vc))
    const frill = mesh(lathe(T, [[0.39, 0.0], [0.385, 0.03], [0.36, 0.05]], { segs: 14, div: 2, sz: 0.92 }), M.white)
    body.add(frill)
    const hem = mesh(new T.TorusGeometry(0.34, 0.016, 3, 16), M.gold)
    hem.rotation.x = Math.PI / 2
    hem.scale.set(1, 0.92, 1)
    hem.position.y = 0.12
    body.add(hem)
    const over = mesh(lathe(T, [[0.27, 0.27], [0.24, 0.33], [0.2, 0.42], [0.18, 0.47]], { segs: 12, div: 4, sz: 0.92, phiStart: Math.PI * 0.15, phiLength: Math.PI * 1.7 }), M.alt)
    body.add(over)
  } else {
    body.add(mesh(lathe(T, [[0.17, 0.25], [0.228, 0.29], [0.234, 0.36], [0.2, 0.44], [0.16, 0.47]], { segs: 12, div: 6, sz: 0.9 }), boy ? M.steel : M.alt))
  }
  /* ---------- 胸甲 / 上衣 ---------- */
  body.add(mesh(lathe(T, [[0.001, 0.4], [0.17, 0.41], [0.215, 0.5], [0.235, 0.62], [0.2, 0.72], [0.12, 0.78], [0.06, 0.8], [0.001, 0.81]], { segs: 14, div: 9, sz: 0.82 }), boy ? M.steel : girl ? M.main : M.main))
  const belt = mesh(new T.TorusGeometry(0.205, 0.024, 5, 18), boy ? M.gold : girl ? M.white : M.leather)
  belt.rotation.x = Math.PI / 2
  belt.scale.set(1, 0.84, 1)
  belt.position.y = 0.44
  body.add(belt)
  if (boy) {
    // 胸口：金框 + 专属色宝石；胸甲中缝
    const gem = mesh(lathe(T, [[0.001, -0.025], [0.05, 0.0], [0.045, 0.018], [0.001, 0.03]], { segs: 8 }), M.main)
    gem.rotation.x = Math.PI / 2
    gem.position.set(0, 0.62, 0.188)
    body.add(gem)
    const fr = mesh(new T.TorusGeometry(0.055, 0.012, 5, 14), M.gold)
    fr.position.set(0, 0.62, 0.186)
    body.add(fr)
  } else if (girl) {
    const st = mesh(starGeometry(T, 0.07, 0.03, 0.025), M.gold)
    st.position.set(0, 0.64, 0.19)
    body.add(st)
    const bow = mesh(new T.TorusGeometry(0.05, 0.02, 5, 10), M.white)
    bow.position.set(0, 0.73, 0.14)
    bow.scale.set(1.6, 0.8, 0.6)
    body.add(bow)
  } else {
    // 胸前一枚金色星徽
    const badge = mesh(starGeometry(T, 0.055, 0.024, 0.02), M.gold)
    badge.position.set(0.06, 0.64, 0.18)
    body.add(badge)
  }
  /* ---------- 肩甲 ---------- */
  for (const s of [-1, 1]) {
    const pg = new T.Group()
    pg.position.set(s * 0.215, 0.735, 0)
    pg.rotation.z = -s * 0.55
    if (boy) {
      pg.add(mesh(new T.SphereGeometry(0.118, 10, 4, 0, TAU, 0, Math.PI / 2), M.steel))
      const rim = mesh(new T.TorusGeometry(0.114, 0.016, 5, 16), M.gold)
      rim.rotation.x = Math.PI / 2
      pg.add(rim)
    } else {
      const puff = mesh(girl ? new T.SphereGeometry(0.095, 10, 7) : new T.SphereGeometry(0.1, 10, 5, 0, TAU, 0, Math.PI / 2), girl ? M.main : M.leather)
      puff.scale.set(1, 0.85, 1)
      pg.add(puff)
    }
    body.add(pg)
  }
  /* ---------- 披风（男生）/ 背包（默认）：披风是 4×8 网格，每帧顶点飘动 ---------- */
  let cape = null
  if (boy) {
    const cg = new T.PlaneGeometry(0.5, 0.78, 4, 8)
    cg.translate(0, -0.39, 0)
    const base = Float32Array.from(cg.attributes.position.array)
    const cmesh = mesh(cg, K3.mat('ceramic', { color: C(main), side: T.DoubleSide }))
    cmesh.userData.live = true
    cmesh.position.set(0, 0.77, -0.16)
    body.add(cmesh)
    cape = { g: cg, base }
    const clasp = mesh(new T.TorusGeometry(0.2, 0.02, 5, 14, Math.PI), M.gold)
    clasp.position.set(0, 0.76, -0.02)
    clasp.rotation.set(-Math.PI / 2 + 0.2, 0, Math.PI)
    clasp.scale.set(1, 0.8, 1)
    body.add(clasp)
  } else if (exp) {
    // 小剑士：斜挎皮带 + 背后剑鞘
    const strap = mesh(new T.TorusGeometry(0.21, 0.02, 4, 18), M.leather)
    strap.rotation.set(Math.PI / 2, 0.75, 0)
    strap.scale.set(1, 0.82, 1)
    strap.position.y = 0.6
    body.add(strap)
    const sheath = mesh(lathe(T, [[0.04, 0], [0.045, 0.1], [0.04, 0.42], [0.001, 0.46]], { segs: 7 }), M.leather)
    sheath.position.set(0.05, 0.36, -0.2)
    sheath.rotation.z = 0.7
    body.add(sheath)
  }

  /* ---------- 头 ---------- */
  const head = new T.Group()
  head.position.set(0, 1.04, 0)
  body.add(head)
  head.add(mesh(new T.SphereGeometry(0.3, 12, 9), M.skin))
  const faces = o.faces
  const faceM = new T.MeshBasicMaterial({ map: faces.idle, transparent: true, depthWrite: false })
  const face = mesh(new T.SphereGeometry(0.303, 12, 8, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.62, 1.15), faceM)
  face.renderOrder = 3
  head.add(face)
  const swingers = [] // 会飘的管道（羽饰、马尾）
  if (boy) {
    head.add(mesh(new T.SphereGeometry(0.345, 14, 8, Math.PI / 2 + 0.9, TAU - 1.8, 0, 2.05), M.steel))
    head.add(mesh(new T.SphereGeometry(0.347, 14, 5, 0, TAU, 0, 1.22), M.steel))
    const bandG = new T.Group()
    bandG.rotation.y = 1.05 - Math.PI / 2
    bandG.position.y = 0.11
    const band = mesh(new T.TorusGeometry(0.33, 0.028, 4, 16, 2.1), M.gold)
    band.rotation.x = Math.PI / 2
    bandG.add(band)
    head.add(bandG)
    // 冠脊：从额头到后脑的一道金边鳍
    const fin = mesh(
      extrude(T, s => {
        s.moveTo(-0.3, 0)
        s.quadraticCurveTo(-0.22, 0.16, 0.02, 0.17)
        s.quadraticCurveTo(0.22, 0.15, 0.3, 0)
        s.lineTo(-0.3, 0)
      }, { depth: 0.028, bevel: 0, curveSegments: 5, keepY: true }),
      M.gold
    )
    fin.rotation.y = Math.PI / 2
    fin.position.y = 0.26
    head.add(fin)
    for (const s of [-1, 1]) {
      const ck = mesh(new T.SphereGeometry(0.1, 8, 6), M.steel)
      ck.position.set(s * 0.27, -0.08, 0.07)
      ck.scale.set(0.45, 0.95, 0.85)
      head.add(ck)
    }
    // 羽饰：动态管道，粗细从根部往尾巴收
    const pl = dynTube(T, 8, t => 0.085 * (1 - t * 0.75) + 0.014, 6)
    const pm = mesh(pl.geo, M.main)
    pm.frustumCulled = false
    pm.userData.live = true
    head.add(pm)
    swingers.push({ dt: pl, base: new T.Vector3(0, 0.4, -0.02), dir: new T.Vector3(0, 1, -0.75), len: 0.11, droop: 0.6, ph: 0 })
  } else if (girl) {
    head.add(mesh(new T.SphereGeometry(0.318, 14, 9, Math.PI / 2 + 0.78, TAU - 1.56, 0, 1.95), M.hair))
    head.add(mesh(new T.SphereGeometry(0.323, 12, 4, Math.PI / 2 - 0.98, 1.96, 0, 0.66), M.hair))
    // 星光发冠：金色额带 + 中间一颗星 + 两颗粉宝石
    const bandG = new T.Group()
    bandG.rotation.y = 1.0 - Math.PI / 2
    bandG.position.y = 0.17
    const band = mesh(new T.TorusGeometry(0.29, 0.018, 5, 20, 2.0), M.gold)
    band.rotation.x = Math.PI / 2
    bandG.add(band)
    head.add(bandG)
    const star = mesh(starGeometry(T, 0.085, 0.036, 0.03), K3.mat('metal', { color: 0xfff1a0, add: 0x403000 }))
    star.position.set(0, 0.25, 0.23)
    star.rotation.x = -0.5
    head.add(star)
    const sg = new T.Sprite(new T.SpriteMaterial({ map: gl, color: 0xffe08a, transparent: true, opacity: 0.7, blending: T.AdditiveBlending, depthWrite: false }))
    sg.scale.setScalar(0.3)
    sg.position.copy(star.position)
    head.add(sg)
    for (const s of [-1, 1]) {
      const gm = mesh(new T.SphereGeometry(0.028, 6, 4), M.alt)
      gm.position.set(s * 0.12, 0.215, 0.24)
      head.add(gm)
    }
    // 双层双马尾：每边一粗一细两条，外层发色、内层浅色挑染，飘的相位错开
    for (const s of [-1, 1]) {
      const knot = mesh(new T.SphereGeometry(0.07, 8, 6), M.hair)
      knot.position.set(s * 0.27, 0.17, -0.1)
      head.add(knot)
      const bow = mesh(new T.TorusGeometry(0.045, 0.018, 5, 10), M.alt)
      bow.position.set(s * 0.3, 0.2, -0.08)
      bow.rotation.y = s * 1.2
      bow.scale.set(1.4, 0.8, 0.7)
      head.add(bow)
      const a = dynTube(T, 7, t => 0.085 * (1 - t * 0.8) + 0.016, 6)
      const am = mesh(a.geo, M.hair)
      am.frustumCulled = false
      am.userData.live = true
      head.add(am)
      swingers.push({ dt: a, base: new T.Vector3(s * 0.3, 0.16, -0.12), dir: new T.Vector3(s * 0.55, -0.15, -0.45), len: 0.088, droop: 1.25, ph: s })
      const b = dynTube(T, 6, t => 0.05 * (1 - t * 0.8) + 0.01, 5)
      const bm = mesh(b.geo, M.hair2)
      bm.frustumCulled = false
      bm.userData.live = true
      head.add(bm)
      swingers.push({ dt: b, base: new T.Vector3(s * 0.32, 0.19, -0.08), dir: new T.Vector3(s * 0.7, 0.1, -0.2), len: 0.075, droop: 1.1, ph: s + 1.3 })
    }
  } else {
    // 小剑士：短发（后脑整片 + 前额一撮翘发）+ 专属色头巾，脑后两条飘带
    head.add(mesh(new T.SphereGeometry(0.318, 12, 8, Math.PI / 2 + 0.85, TAU - 1.7, 0, 1.75), M.hair))
    head.add(mesh(new T.SphereGeometry(0.322, 10, 3, Math.PI / 2 - 0.9, 1.8, 0, 0.55), M.hair))
    for (const [x, rz] of [[-0.08, 0.5], [0.04, -0.2], [0.14, -0.7]]) {
      const tuft = mesh(lathe(T, [[0.05, 0], [0.035, 0.06], [0.001, 0.13]], { segs: 5 }), M.hair)
      tuft.position.set(x, 0.27, 0.12)
      tuft.rotation.set(0.5, 0, rz)
      head.add(tuft)
    }
    const bandG = new T.Group()
    bandG.position.y = 0.1
    const band = mesh(new T.TorusGeometry(0.315, 0.032, 5, 20), M.main)
    band.rotation.x = Math.PI / 2 - 0.12
    bandG.add(band)
    head.add(bandG)
    for (const s of [-1, 1]) {
      const a = dynTube(T, 6, t => 0.03 * (1 - t * 0.5) + 0.01, 4)
      const am = mesh(a.geo, M.main)
      am.frustumCulled = false
      am.userData.live = true
      head.add(am)
      swingers.push({ dt: a, base: new T.Vector3(s * 0.05, 0.12, -0.3), dir: new T.Vector3(s * 0.4, -0.3, -0.8), len: 0.07, droop: 0.7, ph: s * 1.7 })
    }
  }

  /* ---------- 武器（挂在 root 上，剑身沿本地 +y，握柄在原点下方） ---------- */
  const weapon = new T.Group()
  root.add(weapon)
  const glowMats = []
  let tipY = 1.0
  let baseY = 0.06
  const tool = girl ? 'staff' : boy ? 'sword' : 'saber'
  let spinner = null
  if (boy) {
    weapon.add(mesh(new T.CylinderGeometry(0.03, 0.03, 0.26, 8).translate(0, -0.13, 0), M.leather))
    const pom = mesh(new T.SphereGeometry(0.045, 8, 6), M.gold)
    pom.position.y = -0.28
    weapon.add(pom)
    const guard = mesh(
      extrude(T, s => {
        s.moveTo(-0.2, 0.02)
        s.quadraticCurveTo(-0.12, -0.05, 0, -0.03)
        s.quadraticCurveTo(0.12, -0.05, 0.2, 0.02)
        s.quadraticCurveTo(0.12, 0.04, 0, 0.05)
        s.quadraticCurveTo(-0.12, 0.04, -0.2, 0.02)
      }, { depth: 0.05, bevel: 0.012, bevelSegments: 1, curveSegments: 4 }),
      M.gold
    )
    weapon.add(guard)
    const bladeShape = s => {
      s.moveTo(-0.072, 0.03)
      s.lineTo(-0.084, 0.34)
      s.quadraticCurveTo(-0.08, 0.78, 0, 1.02)
      s.quadraticCurveTo(0.08, 0.78, 0.084, 0.34)
      s.lineTo(0.072, 0.03)
      s.lineTo(-0.072, 0.03)
    }
    weapon.add(mesh(extrude(T, bladeShape, { depth: 0.03, bevel: 0.014, bevelSegments: 1, curveSegments: 5, center: false }).translate(0, 0, -0.015), M.blade))
    // 刃边光晕（同轮廓放大一圈，叠加发光）
    const eg = new T.ShapeGeometry((() => {
      const sh = new T.Shape()
      bladeShape(sh)
      return sh
    })(), 8)
    eg.scale(1.35, 1.04, 1)
    const edgeM = new T.MeshBasicMaterial({ color: 0x8fe9ff, transparent: true, opacity: 0.3, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
    const edge = mesh(eg, edgeM)
    edge.renderOrder = 12
    weapon.add(edge)
    glowMats.push(edgeM)
    // 发光符文（正反两面）
    const rt = runeTex(T)
    disposables.push(rt)
    const runeM = new T.MeshBasicMaterial({ map: rt, color: 0x8fe9ff, transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
    for (const z of [0.033, -0.033]) {
      const r = mesh(new T.PlaneGeometry(0.06, 0.66), runeM)
      r.position.set(0, 0.42, z)
      r.renderOrder = 13
      weapon.add(r)
    }
    glowMats.push(runeM)
    tipY = 1.02
  } else if (girl) {
    weapon.add(mesh(new T.CylinderGeometry(0.024, 0.028, 1.0, 8).translate(0, 0.16, 0), M.white))
    weapon.add(mesh(tube(T, Array.from({ length: 13 }, (_, i) => [Math.cos(i * 1.3) * 0.032, -0.3 + i * 0.07, Math.sin(i * 1.3) * 0.032]), 0.009, { seg: 16, radial: 3 }), M.gold))
    const cap = mesh(lathe(T, [[0.02, 0], [0.05, 0.03], [0.04, 0.07], [0.02, 0.09]], { segs: 10 }), M.gold)
    cap.position.y = 0.64
    weapon.add(cap)
    const ring = mesh(new T.TorusGeometry(0.17, 0.02, 4, 16, Math.PI * 1.5), M.gold)
    ring.position.y = 0.9
    ring.rotation.z = -Math.PI * 0.25 - Math.PI / 2
    weapon.add(ring)
    // 水晶星：果冻材质 + 常驻发光，一直绕杖身转
    const cry = mesh(starGeometry(T, 0.15, 0.065, 0.07), K3.mat('jelly', { color: 0xffc8ee, add: 0x5a2a48 }))
    cry.position.y = 0.9
    cry.userData.live = true
    weapon.add(cry)
    spinner = cry
    const cg = new T.Sprite(new T.SpriteMaterial({ map: gl, color: 0xff9ad8, transparent: true, opacity: 0.85, blending: T.AdditiveBlending, depthWrite: false }))
    cg.scale.setScalar(0.75)
    cg.position.y = 0.9
    cg.renderOrder = 12
    weapon.add(cg)
    glowMats.push(cg.material)
    tipY = 0.92
    baseY = 0.5
  } else {
    // 小剑士的短剑：皮握柄 + 金色十字护手 + 钢刃，刃边一圈专属色光
    weapon.add(mesh(new T.CylinderGeometry(0.028, 0.028, 0.22, 7).translate(0, -0.11, 0), M.leather))
    const pom = mesh(new T.SphereGeometry(0.04, 8, 6), M.gold)
    pom.position.y = -0.24
    weapon.add(pom)
    weapon.add(mesh(new T.BoxGeometry(0.3, 0.045, 0.06), M.gold))
    const bladeShape = s => {
      s.moveTo(-0.06, 0.03)
      s.lineTo(-0.066, 0.6)
      s.lineTo(0, 0.8)
      s.lineTo(0.066, 0.6)
      s.lineTo(0.06, 0.03)
      s.lineTo(-0.06, 0.03)
    }
    weapon.add(mesh(extrude(T, bladeShape, { depth: 0.024, bevel: 0.01, bevelSegments: 1, curveSegments: 2, center: false }).translate(0, 0, -0.012), M.blade))
    const eg = new T.ShapeGeometry((() => {
      const sh = new T.Shape()
      bladeShape(sh)
      return sh
    })(), 2)
    eg.scale(1.5, 1.05, 1)
    const sabM = new T.MeshBasicMaterial({ color: new T.Color(main[0], main[1], main[2]).lerp(new T.Color(0.5, 0.95, 1), 0.5), transparent: true, opacity: 0.4, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
    const edge = mesh(eg, sabM)
    edge.renderOrder = 12
    weapon.add(edge)
    glowMats.push(sabM)
    tipY = 0.8
  }
  const tip = new T.Object3D()
  tip.position.y = tipY
  weapon.add(tip)
  const bladeBase = new T.Object3D()
  bladeBase.position.y = baseY
  weapon.add(bladeBase)

  /* ---------- 手臂：上臂 + 前臂两段圆柱，肘、手是球；每帧按 IK 摆。肘球并进上臂、同材质时手球并进前臂（实例化，2~3 次绘制） ---------- */
  const ARM_L = 0.19 // 上臂、前臂长度（和下面 IK 的 L1、L2 一致）
  const limbG = new T.CylinderGeometry(0.052, 0.046, 1, 7, 1, true).translate(0, 0.5, 0)
  const capped = (r, ws, hs) => merge(T, [limbG.clone(), new T.SphereGeometry(r, ws, hs).scale(1, 1 / ARM_L, 1).translate(0, 1, 0)])
  const armMatU = boy ? M.cloth : girl ? M.main : M.main
  const armMatL = boy ? M.steel : girl ? M.white : M.skin
  const handMat = boy ? M.steel : girl ? M.white : M.leather
  const handIn = handMat === armMatL
  const upIM = K3.inst(capped(0.056, 7, 5), armMatU, 2)
  const loIM = K3.inst(handIn ? capped(0.07, 8, 6) : limbG, armMatL, 2)
  const hdIM = handIn ? null : K3.inst(new T.SphereGeometry(0.07, 8, 6), handMat, 2)
  const IMS = [upIM, loIM, hdIM].filter(Boolean)
  for (const im of IMS) {
    im.frustumCulled = false
    root.add(im)
  }
  const arms = []
  for (const s of [-1, 1]) {
    const dummy = () => new T.Object3D()
    arms.push({ s, i: arms.length, up: dummy(), lo: dummy(), el: dummy(), hd: dummy(), sh: new T.Vector3(s * 0.205, 0.7, 0) })
  }
  function syncArms() {
    for (const a of arms) {
      for (const [d, im] of [[a.up, upIM], [a.lo, loIM], [a.hd, hdIM]]) {
        if (!im) continue
        d.updateMatrix()
        im.setMatrixAt(a.i, d.matrix)
      }
    }
    for (const im of IMS) im.instanceMatrix.needsUpdate = true
  }

  /* ---------- 格挡用的盾（打错字时出现） ---------- */
  const shield = new T.Group()
  const sf = lathe(T, [[0.001, 0.08], [0.2, 0.065], [0.33, 0.02], [0.36, -0.01]], { segs: 12, div: 3 })
  sf.rotateX(Math.PI / 2)
  shield.add(mesh(sf, K3.mat('ceramic', { color: C(main), side: T.DoubleSide })))
  shield.add(mesh(new T.TorusGeometry(0.355, 0.032, 4, 16), M.gold))
  const sgem = mesh(starGeometry(T, 0.1, 0.045, 0.04), K3.mat('jelly', { color: 0xbff4ff, add: 0x204050 }))
  sgem.position.z = 0.08
  shield.add(sgem)
  const sgl = new T.Mesh(new T.RingGeometry(0.36, 0.56, 28), new T.MeshBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.6, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }))
  sgl.renderOrder = 12
  shield.add(sgl)
  shield.visible = false
  root.add(shield)

  /* ---------- 合批：身体、头、武器、盾的静态零件按材质合成一块，身体和头带描边壳 ---------- */
  K3.bake(body, { outline: 0.011, outlineKinds: ['ceramic', 'metal'], tag: 'hero', min: 1 })
  K3.bake(weapon, { outline: 0.008, outlineKinds: ['metal', 'rubber'], tag: 'hero', min: 1 })
  K3.bake(shield, { tag: 'hero', min: 2 })

  /* ---------- 每帧 ---------- */
  const v1 = new T.Vector3()
  const v2 = new T.Vector3()
  const v3 = new T.Vector3()
  const pole = new T.Vector3()
  const L1 = ARM_L
  const L2 = ARM_L
  function place(m, a, b) {
    v3.subVectors(b, a)
    const len = Math.max(0.001, v3.length())
    m.position.copy(a)
    m.quaternion.setFromUnitVectors(UP, v3.multiplyScalar(1 / len))
    m.scale.set(1, len, 1)
  }
  function ik(arm, H) {
    const S = v1.copy(arm.sh).applyMatrix4(body.matrix).applyMatrix4(lean.matrix)
    const d = v2.subVectors(H, S)
    let dist = d.length()
    const dir = d.multiplyScalar(1 / Math.max(1e-4, dist))
    dist = Math.min(dist, L1 + L2 - 0.002)
    const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist)
    const h = Math.sqrt(Math.max(0, L1 * L1 - a * a))
    // 肘往下、往身体外侧弯
    pole.set(-0.15, -1, arm.s * 0.45)
    pole.addScaledVector(dir, -pole.dot(dir)).normalize()
    const E = arm.el.position.copy(S).addScaledVector(dir, a).addScaledVector(pole, h)
    place(arm.up, S, E)
    arm.hd.position.copy(H)
    place(arm.lo, E, H)
  }
  const handA = new T.Vector3()
  const handB = new T.Vector3()
  let wind = 0
  let lastX = 0
  const pts = []
  for (let i = 0; i < 8; i++) pts.push(new T.Vector3())
  let blinkT = 2

  return {
    root,
    tip,
    bladeBase,
    weapon,
    tool,
    gender,
    girl,
    head,
    glowMats,
    /** 武器 / 刀光的颜色随连击档位变 */
    setGlow(hexCol, k) {
      for (const m of glowMats) {
        m.color.setHex(hexCol)
        if (m.opacity != null && m.blending === T.AdditiveBlending) m.opacity = clamp(0.3 + k * 0.5, 0, 0.95)
      }
    },
    setFace(k) {
      const t = faces[k] || faces.idle
      if (faceM.map !== t) {
        faceM.map = t
        faceM.needsUpdate = true
      }
    },
    /** P = heroPose(model)；blockK 0~1 举盾；dt 动画时间 */
    update(P, dt, t, blockK, face) {
      lean.position.set(P.dx, 0.3 + P.dy + P.breathe * 0.008, 0)
      lean.rotation.z = P.lean
      lean.updateMatrix()
      body.updateMatrix()
      weapon.position.set(P.gx + P.dx, P.gy + P.dy, 0.3)
      weapon.rotation.set(0, 0.3, P.phi - Math.PI / 2)
      weapon.updateMatrix()
      handA.set(0, -0.07, 0).applyMatrix4(weapon.matrix)
      handB.set(0, -0.19, 0).applyMatrix4(weapon.matrix)
      // 靠镜头的那只手（右手）握上面，另一只握下面
      ik(arms[0], handA)
      ik(arms[1], handB)
      syncArms()
      if (spinner) spinner.rotation.y += dt * 2.6
      // 盾
      shield.visible = blockK > 0.04
      if (shield.visible) {
        const k = Math.min(1, blockK * 2.4)
        shield.position.set(0.78 + P.dx, 0.66 + P.dy, 0.3)
        shield.rotation.set(0, Math.PI / 2 - 0.7, 0)
        shield.scale.setScalar(0.45 + k * 0.38)
        sgl.material.opacity = 0.7 * k
        sgl.scale.setScalar(1 + (1 - k) * 0.6)
      }
      // 飘动：根据身体速度算一个「风」，披风、羽饰、马尾往后甩
      const wx = root.position.x + P.dx
      const vx = dt > 0 ? (wx - lastX) / dt : 0
      lastX = wx
      wind += (clamp(vx * 0.12, -0.6, 1.2) - wind) * Math.min(1, dt * 6)
      for (const sw of swingers) {
        pts[0].copy(sw.base)
        const dir = v1.copy(sw.dir).normalize()
        for (let i = 1; i < 8; i++) {
          const f = i / 7
          dir.y -= sw.droop * 0.18
          dir.z -= wind * 0.12 + 0.02
          dir.x += Math.sin(t * 3.1 + sw.ph + f * 2.2) * 0.05 * f
          dir.normalize()
          pts[i].copy(pts[i - 1]).addScaledVector(dir, sw.len)
        }
        sw.dt.update(pts)
      }
      if (cape) {
        const pa = cape.g.attributes.position
        const b = cape.base
        for (let i = 0; i < pa.count; i++) {
          const x0 = b[i * 3]
          const y0 = b[i * 3 + 1]
          const v = -y0 / 0.78
          const z = -(0.03 + v * v * (0.16 + Math.max(0, wind) * 0.35)) + Math.sin(t * 3.3 + v * 4 + x0 * 7) * 0.035 * v
          pa.setXYZ(i, x0 * (1 + v * 0.35) + Math.sin(t * 2.3 + v * 5) * 0.025 * v, y0 + v * v * Math.max(0, wind) * 0.12, z)
        }
        pa.needsUpdate = true
        cape.g.computeVertexNormals()
      }
      // 眨眼
      blinkT -= dt
      let fk = face || 'idle'
      if (fk === 'idle' && blinkT < 0.12) fk = 'blink'
      if (blinkT < 0) blinkT = 2 + Math.random() * 2.5
      this.setFace(fk)
    },
    dispose() {
      for (const d of disposables) d.dispose()
    }
  }
}
