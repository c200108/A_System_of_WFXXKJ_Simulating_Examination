/**
 * 极速赛道（v3：程序化雕塑 3D 追尾竞速 F1）。
 *
 * 画面：F1 赛车（旋转曲面车鼻 + 单体壳、侧箱进气口、车顶进气口、鲨鱼鳍、halo 护环、挡风片、后视镜、
 * 碳纤维前后翼、轮辋 + 刹车盘、中置排气管 + 尾焰、雨灯）；涂装按性别选色系、按名字哈希选配色和拉花样式。
 * 全车 MatCap 材质 + 同次绘制描边壳，静态零件合批，两辆车的 8 个轮子实例化。
 * 赛道有起伏和弯道倾斜，512 程序化沥青路面、W 形护栏、红白立体路肩、草坡、层叠树林、两座看台。
 * 路边的看台、广告牌、路灯按占位表互相错开，横向留安全距离（路灯不会再穿过广告牌、不会戳进拱门）。
 * 目标车在相邻车道，跑出画面时在边缘显示「领先 / 落后 X 米」。
 *
 * 和打字的对应关系：
 *   实时打字速度（最近 4 秒）→ 车速：轮子转速、路边景物后退速度、视野拉宽、车身微震、尾焰、速度风线
 *   停下不打 → 车慢慢滑停；打错字 → 车尾冒白烟、减速、车身晃一下
 *   连击攒满 15 → 氮气冲刺（金色尾焰 + 车尾残影 + 镜头推近）；连击越高看台观众跳得越欢，连击每满 10 个掀起一次人浪
 *   进度到 25% / 50% / 75% / 100% → 正好穿过 1、2、3、终点拱门，撒彩带、弹出这一关的星级
 *   旁边那辆灰车按「目标速度」跑：你比目标快就把它甩在后面
 *   第 1、2 关晴空，第 3 关落日，第 4 关霓虹夜赛
 * 赛道是一条首尾相接的环线（不再是贴图拼接，没有接缝）；拱门总是摆在「打到那一关时车正好开到」的位置。
 */
import { clamp, lerp, rnd, approach, spring, TAU } from './util'
import { baseScene, applyAtmos, paletteAt, toScreen, setSkyPano } from './common3d'
import { bindTexture, assetTexture } from './assets'
import { blobShadow, canvasTex, createNameplate } from './stage'
import { namePalette, nameHash, roundRect } from './util'
import { lathe, extrude, tube, displace, bakeAO, merge, createKit, star } from './sculpt'
import { createKit3d, mergeParts, withOutline } from './kit3d'

const BASE_V = 11 // 目标速度时每秒开多远（世界单位）

/* ================= 状态模型 ================= */
export function raceModel(ctx) {
  const m = {
    get winTitle() {
      return m.lead >= 0 ? '冲线！赢了目标车' : '冲线！'
    },
    reset() {
      Object.assign(m, { t: 0, dist: 0, v: 0, speedK: 0, hitsAt: [], c10: 0, nitro: 0, boost: 0, wob: { x: 0, v: 0 }, susp: { x: 0, v: 0 }, crowd: 0, tier: 0, passed: 0, win: false, lead: 0, cheer: 0, ev: [], prog: 0, ghost: 0 })
    },
    update(dt, s) {
      m.t += dt
      const now = m.t
      while (m.hitsAt.length && now - m.hitsAt[0] > 4) m.hitsAt.shift()
      // 实时速度：最近 4 秒打对几个字，折成每分钟；刚开始不满 4 秒按实际时长算
      const win = Math.min(4, Math.max(1, s.elapsed || 0))
      const inst = s.running ? (m.hitsAt.length / win) * 60 : 0
      const k = s.target ? inst / s.target : 0
      m.speedK = approach(m.speedK, s.running ? clamp(k, 0, 2.2) : m.win ? 0.6 : 0, 2.2, dt)
      m.boost = Math.max(0, m.boost - dt)
      const want = BASE_V * m.speedK * (m.boost > 0 ? 1.5 : 1)
      m.v = approach(m.v, want, m.boost > 0 ? 4 : 2, dt)
      m.dist += m.v * dt
      m.prog = approach(m.prog, s.prog, 5, dt)
      m.ghost = s.running || s.ended ? Math.min(1, (s.elapsed / 60) * (s.target / s.len)) : 0
      m.lead = s.prog - m.ghost
      m.tier = ctx.tierOf(s.combo)
      // 连击每满 10 个：看台掀一次人浪
      const c10 = Math.floor((s.combo || 0) / 10)
      if (c10 > m.c10) m.ev.push({ k: 'wave' })
      m.c10 = c10
      m.crowd = Math.max(m.tier / 3, m.crowd - dt * 0.4)
      m.cheer = m.win ? 1 : Math.max(0, m.cheer - dt)
      spring(m.wob, 0, dt, 90, 6)
      spring(m.susp, 0, dt, 300, 10)
      ctx.setBar('氮气', m.boost > 0 ? m.boost / 2.4 : m.nitro / 15, m.boost > 0 ? '#ffcf3a' : '#56c8ff', m.boost > 0 ? '冲刺中！' : `${m.nitro}/15`)
    },
    onHit() {
      m.hitsAt.push(m.t)
      m.nitro = Math.min(15, m.nitro + 1)
      if (m.nitro >= 15) {
        m.nitro = 0
        m.boost = 2.4
        ctx.banner('氮气加速！')
        m.ev.push({ k: 'boost' })
      }
    },
    onMiss() {
      m.nitro = Math.max(0, m.nitro - 5)
      m.v *= 0.6
      m.wob.v += 2.6
      m.ev.push({ k: 'miss' })
    },
    onStage(i, st) {
      m.crowd = 1
      m.passed = i
      m.ev.push({ k: 'arch', i, st })
    },
    onEnd(win) {
      if (win) {
        m.win = true
        m.cheer = 1
        m.ev.push({ k: 'win' })
      }
    }
  }
  m.reset()
  return m
}

/* ================= F1 赛车（程序化雕塑 + MatCap + 同次绘制描边） ================= */
/**
 * 车头朝 +Z，长约 2.9、宽约 1.4。车鼻和车身是旋转曲面，前后翼是机翼截面倒角挤出，
 * 侧箱带进气口、车顶有进气口、halo 护环、挡风片、后视镜；轮子（胎体 + 轮辋 + 刹车盘）两辆车一起实例化。
 * 涂装：按性别选色系、按名字哈希选配色和拉花样式（同一个名字永远是同一套涂装）。
 */
const LIVERY = {
  boy: [['#1f5fd6', '#ff8a1f', '#0d1b3d'], ['#d62b2b', '#f4f4f4', '#3a0b0b'], ['#0e8a5f', '#ffd23f', '#06301f'], ['#262a35', '#36c3ff', '#0a0c12'], ['#ff6a00', '#1b2d5c', '#3a1800'], ['#1aa0c8', '#ffffff', '#08324a']],
  girl: [['#ff5fa2', '#ffffff', '#5a1032'], ['#9b5cff', '#ffd1f0', '#2c1257'], ['#14c2b5', '#ff8fc8', '#06403c'], ['#ff8a5c', '#ffe6a8', '#5a2410'], ['#f0eefa', '#ff4f9a', '#5a3d6a'], ['#ffb3d1', '#7a4dff', '#5a1a3a']],
  any: [['#ffd23f', '#1f2a44', '#5a4300'], ['#3ad29f', '#1b2d5c', '#0b3d2c'], ['#4f8cff', '#ffffff', '#10204a'], ['#ff7043', '#263238', '#4a1a0c']]
}
export function liveryOf(name, gender, grey) {
  if (grey) return { main: '#8c94a8', alt: '#5b6170', dark: '#3a3f4c', style: 0 }
  const h = nameHash(name || '同学')
  const set = LIVERY[gender === 'boy' ? 'boy' : gender === 'girl' ? 'girl' : 'any']
  const c = set[h % set.length]
  return { main: c[0], alt: c[1], dark: c[2], style: (h >>> 5) % 4 }
}
/** 车身涂装贴图：u 绕车身一圈（0.5 = 车顶），v 沿车长（画布顶部 = 车鼻） */
function liveryCanvas(lv, number, girl) {
  const W = 256
  const c = document.createElement('canvas')
  c.width = c.height = W
  const x = c.getContext('2d')
  x.fillStyle = lv.main
  x.fillRect(0, 0, W, W)
  // 高光拉丝
  for (let i = 0; i < 120; i++) {
    x.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`
    x.fillRect(0, Math.random() * W, W, 1)
  }
  // 车底碳纤维色
  x.fillStyle = '#1b1e25'
  x.fillRect(0, 0, W * 0.1, W)
  x.fillRect(W * 0.9, 0, W * 0.1, W)
  x.fillStyle = lv.alt
  if (lv.style === 0) {
    // 双条纹
    x.fillRect(W * 0.43, 0, W * 0.04, W)
    x.fillRect(W * 0.53, 0, W * 0.04, W)
  } else if (lv.style === 1) {
    // 箭头人字纹（指向车头）
    for (let k = 0; k < 4; k++) {
      const y = W * (0.12 + k * 0.2)
      x.beginPath()
      x.moveTo(W * 0.5, y); x.lineTo(W * 0.72, y + W * 0.1); x.lineTo(W * 0.72, y + W * 0.15); x.lineTo(W * 0.5, y + W * 0.05)
      x.lineTo(W * 0.28, y + W * 0.15); x.lineTo(W * 0.28, y + W * 0.1); x.closePath()
      x.fill()
    }
  } else if (lv.style === 2) {
    // 车头换色 + 斜切白线
    x.beginPath()
    x.moveTo(0, 0); x.lineTo(W, 0); x.lineTo(W, W * 0.3); x.lineTo(0, W * 0.42); x.closePath()
    x.fill()
    x.fillStyle = '#fff'
    x.beginPath()
    x.moveTo(0, W * 0.42); x.lineTo(W, W * 0.3); x.lineTo(W, W * 0.33); x.lineTo(0, W * 0.45); x.closePath()
    x.fill()
  } else {
    // 两侧闪电
    for (const s of [0.25, 0.75]) {
      x.beginPath()
      x.moveTo(W * s - 14, W * 0.15); x.lineTo(W * s + 10, W * 0.42); x.lineTo(W * s - 4, W * 0.45); x.lineTo(W * s + 14, W * 0.8)
      x.lineTo(W * s - 10, W * 0.5); x.lineTo(W * s + 4, W * 0.47); x.closePath()
      x.fill()
    }
  }
  // 细白边
  x.fillStyle = 'rgba(255,255,255,.85)'
  x.fillRect(W * 0.1, 0, 2, W)
  x.fillRect(W * 0.9 - 2, 0, 2, W)
  // 车号圆牌（车鼻上方）
  x.fillStyle = '#fff'
  x.beginPath(); x.arc(W / 2, W * 0.3, W * 0.085, 0, TAU); x.fill()
  x.strokeStyle = lv.dark
  x.lineWidth = 5
  x.stroke()
  x.fillStyle = '#161a2a'
  x.font = `bold ${W * 0.1}px Arial`
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.fillText(String(number), W / 2, W * 0.305)
  if (girl) {
    x.fillStyle = '#ffd23f'
    star(x, W * 0.5, W * 0.55, 11, 5)
    x.fill()
  }
  return c
}
/** 轮子几何（两辆车共用，实例化）：胎体（带胎纹明暗 + 胎侧色环），轮辋 + 刹车盘 + 中心锁 */
function wheelGeos(T) {
  const P = [[0.14, -0.1], [0.165, -0.1], [0.19, -0.1], [0.222, -0.06], [0.222, 0.06], [0.19, 0.1], [0.165, 0.1], [0.14, 0.1]]
  const SEGS = 10
  const tire = new T.LatheGeometry(P.map(p => new T.Vector2(p[0], p[1])), SEGS)
  tire.rotateZ(Math.PI / 2)
  {
    const p = tire.attributes.position
    const col = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) {
      const X = p.getX(i)
      const Y = p.getY(i)
      const Z = p.getZ(i)
      const r = Math.hypot(Y, Z)
      let c = 0.16
      // 胎面：一明一暗的块状胎纹，轮子转起来看得出转速
      if (r > 0.215) c = ((Math.floor(((Math.atan2(Z, Y) + Math.PI) / TAU) * SEGS) % 2) ? 0.2 : 0.12)
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = c
      // 胎侧黄色色环
      if (Math.abs(X) > 0.09 && r > 0.16 && r < 0.2) {
        col[i * 3] = 1
        col[i * 3 + 1] = 0.82
        col[i * 3 + 2] = 0.25
      }
    }
    tire.setAttribute('color', new T.BufferAttribute(col, 3))
  }
  // 轮辋：外圈旋转曲面 + 五辐星盘 + 刹车盘 + 中心锁
  const hoop = lathe(T, [[0.128, -0.09], [0.142, -0.085], [0.142, 0.085], [0.128, 0.09]], { segs: 10, div: 2 })
  hoop.rotateZ(Math.PI / 2)
  const spoke = extrude(T, sh => {
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU - Math.PI / 2
      const r = i % 2 ? 0.045 : 0.13
      const w = i % 2 ? 0.32 : 0.15
      if (i === 0) sh.moveTo(Math.cos(a - w) * r, Math.sin(a - w) * r)
      else sh.lineTo(Math.cos(a - w) * r, Math.sin(a - w) * r)
      sh.lineTo(Math.cos(a + w) * r, Math.sin(a + w) * r)
    }
  }, { depth: 0.025, bevel: 0, curveSegments: 1 })
  spoke.rotateY(Math.PI / 2)
  spoke.translate(0.07, 0, 0)
  const disc = new T.CylinderGeometry(0.112, 0.112, 0.022, 10, 1, true)
  disc.rotateZ(Math.PI / 2)
  disc.translate(-0.03, 0, 0)
  const nut = lathe(T, [[0.04, 0], [0.02, 0.035], [0.001, 0.042]], { segs: 5, div: 1 })
  nut.rotateZ(-Math.PI / 2)
  nut.translate(0.085, 0, 0)
  const rim = mergeParts(T, [
    { geo: hoop, m: new T.Matrix4(), c: [0.82, 0.84, 0.9] },
    { geo: spoke, m: new T.Matrix4(), c: [0.72, 0.75, 0.82] },
    { geo: disc, m: new T.Matrix4(), c: [0.36, 0.34, 0.33] },
    { geo: nut, m: new T.Matrix4(), c: [1, 0.78, 0.3] }
  ])
  return { tire, rim }
}

/**
 * 车手（追尾镜头只看得到头盔和肩膀）：赛车服肩膀 + 头盔（涂装色 + 中线配色条 + 深色面罩）+ 两只手臂握方向盘。
 * 女生头盔后面多一颗金星。比完赛举手挥动。接口和 makeAvatar 一样（root / setFace / apply），但面数只有它的 1/5。
 */
function makeDriver(T, K3, o) {
  const MC = (k, p) => K3.mat(k, p)
  const lv = o.livery
  const suit = MC('ceramic', { color: new T.Color(o.suit || lv.dark) })
  const helmet = MC('ceramic', { color: new T.Color(lv.main) })
  const stripe = MC('ceramic', { color: new T.Color(lv.alt) })
  const glove = MC('rubber', { color: 0x22252e })
  const root = new T.Group()
  const torso = new T.Group()
  root.add(torso)
  const sh = lathe(T, [[0.001, 0], [0.19, 0.02], [0.21, 0.1], [0.15, 0.2], [0.07, 0.24], [0.001, 0.25]], { segs: 8, div: 5, sz: 0.72 })
  const shM = new T.Mesh(sh, suit)
  shM.position.set(0, 0.42, -0.24)
  torso.add(shM)
  const collar = new T.Mesh(new T.CylinderGeometry(0.07, 0.085, 0.07, 8, 1, true), glove)
  collar.position.set(0, 0.68, -0.23)
  collar.userData.noOutline = true
  torso.add(collar)
  const head = new T.Group()
  head.position.set(0, 0.77, -0.23)
  torso.add(head)
  head.add(new T.Mesh(new T.SphereGeometry(0.12, 10, 7), helmet))
  // 头盔中线配色条：从面罩上沿翻过头顶到后脑
  for (const c of [Math.PI / 2, Math.PI * 1.5]) {
    const st = new T.Mesh(new T.SphereGeometry(0.123, 3, 6, c - 0.18, 0.36, 0, Math.PI * 0.62), stripe)
    st.userData.noOutline = true
    head.add(st)
  }
  const visor = new T.Mesh(new T.SphereGeometry(0.125, 8, 3, Math.PI / 2 - 0.9 + Math.PI / 2, 1.8, Math.PI / 2 - 0.35, 0.55), MC('jelly', { color: 0x1c2a44 }))
  visor.rotation.y = -Math.PI / 2
  visor.userData.noOutline = true
  head.add(visor)
  if (o.girl) {
    const sg = extrude(T, x => star(x, 0, 0, 0.045, 0.02), { depth: 0.01, bevel: 0, curveSegments: 1 })
    const sm = new T.Mesh(sg, MC('metal', { color: 0xffd23f, add: 0x332200 }))
    sm.position.set(0, 0.03, -0.122)
    sm.rotation.y = Math.PI
    sm.userData.noOutline = true
    head.add(sm)
  }
  // 手臂：肩膀 → 方向盘
  const armG = tube(T, [[0, 0, 0], [-0.03, -0.06, 0.14], [-0.07, -0.06, 0.27]], 0.032, { seg: 3, radial: 5 })
  const arms = []
  for (const s of [1, -1]) {
    const a = new T.Group()
    a.position.set(s * 0.16, 0.6, -0.24)
    const m = new T.Mesh(armG, suit)
    m.scale.x = s
    a.add(m)
    const hand = new T.Mesh(new T.IcosahedronGeometry(0.04, 0), glove)
    hand.position.set(-0.07 * s, -0.06, 0.28)
    a.add(hand)
    torso.add(a)
    arms.push(a)
  }
  K3.bake(root, { outline: o.lite ? 0 : 0.008, outlineKinds: ['ceramic'], tag: o.tag, min: 1 })
  return {
    root,
    plate: { obj: new T.Object3D() },
    setFace() {},
    apply(p) {
      const steer = p.steer || 0
      head.rotation.z = -steer * 0.22
      head.rotation.x = (p.lean || 0) * 0.5
      const cheer = p.cheer || 0
      // 冲线后右手举起挥动
      arms[0].rotation.x = cheer > 0 ? -2.2 + Math.sin((p.t || 0) * 9) * 0.35 : 0
      arms[0].rotation.y = steer * 0.12
      arms[1].rotation.y = steer * 0.12
      torso.rotation.y = steer * 0.05
    }
  }
}

function makeCar(T, o) {
  const K3 = o.K3
  const MC = (k, p) => K3.mat(k, p)
  const lv = o.livery
  const car = new T.Group()
  car.rotation.order = 'YXZ'
  const body = new T.Group()
  car.add(body)
  const AO = (g, min = 0.55) => bakeAO(T, g, 0xffffff, { min, pow: 0.8 })
  const main = new T.Color(lv.main)
  const alt = new T.Color(lv.alt)
  const darkC = new T.Color(lv.dark)
  const add = (geo, m, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const me = new T.Mesh(geo, m)
    me.position.set(x, y, z)
    me.rotation.set(rx, ry, rz)
    body.add(me)
    return me
  }
  const rubber = MC('rubber', { color: 0x1a1c22 })
  const intakeM = MC('rubber', { color: 0x07080b })
  const metal = MC('metal', { color: 0xc9ced8 })
  const darkMetal = MC('metal', { color: 0x3a3e48 })
  const mainM = MC('ceramic', { color: main })
  const altM = MC('ceramic', { color: alt })
  const darkM = MC('ceramic', { color: darkC })

  // 车鼻 + 单体壳：带涂装贴图的旋转曲面（压扁成椭圆截面），连同描边壳一次绘制
  const liv = new T.CanvasTexture(liveryCanvas(lv, o.number, o.girl))
  liv.anisotropy = 2
  const noseG = lathe(T, [[0.001, -1.0], [0.17, -0.97], [0.25, -0.7], [0.28, -0.3], [0.27, 0.1], [0.2, 0.55], [0.12, 1.05], [0.075, 1.38], [0.001, 1.46]], { segs: 9, div: 8, sx: 1.05, sz: 0.62 })
  noseG.rotateX(Math.PI / 2)
  AO(noseG, 0.62)
  const nm = new T.Matrix4().makeRotationX(0.07).setPosition(0, 0.3, 0)
  // 目标车（灰色陪跑车）省掉描边壳，面数少一半
  const OL = o.lite ? 0 : 1
  const nose = new T.Mesh(mergeParts(T, [{ geo: noseG, m: nm, c: [1, 1, 1] }], 0.012 * OL, [0.04, 0.04, 0.06]), MC('ceramic', { map: liv, vc: true, own: true }))
  car.add(nose)
  // 座舱：碳纤维镶边 + 黑色舱内
  const tub = add(new T.TorusGeometry(0.19, 0.035, 4, 12), darkM, 0, 0.47, -0.18, Math.PI / 2)
  tub.userData.noOutline = true
  tub.scale.set(1, 1.5, 1)
  const tubIn = add(new T.CircleGeometry(0.19, 14), intakeM, 0, 0.455, -0.18, -Math.PI / 2)
  tubIn.scale.set(1, 1.5, 1)
  tubIn.userData.noOutline = true
  // 引擎盖 + 车顶进气口（侧面轮廓倒角挤出）
  const coverG = extrude(T, s => {
    s.moveTo(-1.02, 0.3); s.lineTo(-1.02, 0.4); s.quadraticCurveTo(-0.62, 0.46, -0.46, 0.66); s.lineTo(-0.34, 0.68)
    s.quadraticCurveTo(-0.27, 0.67, -0.28, 0.56); s.lineTo(-0.36, 0.3); s.lineTo(-1.02, 0.3)
  }, { depth: 0.3, bevel: 0.04, bevelSegments: 1, curveSegments: 3, center: false })
  coverG.rotateY(-Math.PI / 2)
  coverG.translate(0.15, 0, 0)
  AO(coverG, 0.6)
  add(coverG, mainM)
  const airIn = add(new T.CircleGeometry(0.06, 8), intakeM, 0, 0.6, -0.25)
  airIn.scale.set(1.1, 0.85, 1)
  airIn.userData.noOutline = true
  // 鲨鱼鳍
  const finG = extrude(T, s => {
    s.moveTo(-1.0, 0.4); s.lineTo(-0.52, 0.65); s.lineTo(-0.48, 0.69); s.lineTo(-1.0, 0.56); s.lineTo(-1.0, 0.4)
  }, { depth: 0.016, bevel: 0.004, bevelSegments: 1, curveSegments: 2, center: false })
  finG.rotateY(-Math.PI / 2)
  finG.translate(0.008, 0, 0)
  add(finG, altM)
  // 侧箱 + 进气口
  const podG = lathe(T, [[0.001, -0.55], [0.1, -0.5], [0.165, -0.15], [0.165, 0.22], [0.13, 0.4], [0.11, 0.44]], { segs: 7, div: 5, sx: 0.95, sz: 0.8 })
  podG.rotateX(Math.PI / 2)
  AO(podG, 0.5)
  for (const s of [1, -1]) {
    add(podG, mainM, s * 0.37, 0.26, -0.2)
    const pin = add(new T.CircleGeometry(0.105, 8), intakeM, s * 0.37, 0.26, 0.245)
    pin.scale.set(0.95, 0.8, 1)
    pin.userData.noOutline = true
    // 侧箱上的配色条
    add(new T.BoxGeometry(0.04, 0.025, 0.62), altM, s * 0.37, 0.39, -0.18).userData.noOutline = true
  }
  // 底板（碳纤维色）+ 扩散器
  const floorG = extrude(T, s => {
    s.moveTo(-0.55, -1.0); s.lineTo(0.55, -1.0); s.lineTo(0.58, 0.35); s.quadraticCurveTo(0.4, 0.62, 0.16, 0.75); s.lineTo(-0.16, 0.75)
    s.quadraticCurveTo(-0.4, 0.62, -0.58, 0.35); s.lineTo(-0.55, -1.0)
  }, { depth: 0.04, bevel: 0, curveSegments: 2, center: false })
  floorG.rotateX(Math.PI / 2)
  add(floorG, MC('rubber', { color: 0x262931 }), 0, 0.12, 0).userData.noOutline = true
  // halo 护环 + 中柱
  const haloG = tube(T, [[-0.19, 0.48, -0.46], [-0.21, 0.6, -0.26], [-0.12, 0.64, -0.02], [0, 0.635, 0.04], [0.12, 0.64, -0.02], [0.21, 0.6, -0.26], [0.19, 0.48, -0.46]], 0.022, { seg: 10, radial: 4 })
  add(haloG, darkMetal)
  add(tube(T, [[0, 0.635, 0.04], [0, 0.57, 0.13], [0, 0.48, 0.2]], 0.02, { seg: 3, radial: 4 }), darkMetal).userData.noOutline = true
  // 后视镜
  for (const s of [1, -1]) {
    add(new T.BoxGeometry(0.11, 0.05, 0.03), altM, s * 0.33, 0.55, 0.06).userData.noOutline = true
    add(new T.CylinderGeometry(0.008, 0.008, 0.12, 3, 1, true), darkMetal, s * 0.29, 0.5, 0.07, 0, 0, s * 0.9).userData.noOutline = true
  }
  // 前翼：主翼（碳纤维）+ 襟翼（配色）+ 端板
  const foil = (c, t, w) =>
    extrude(T, s => {
      s.moveTo(0, 0); s.quadraticCurveTo(c * 0.35, t * 1.4, c, t * 0.2); s.lineTo(c, 0); s.quadraticCurveTo(c * 0.4, t * 0.3, 0, 0)
    }, { depth: w, bevel: 0.006, bevelSegments: 1, curveSegments: 2 })
  const carbonParts = []
  const fw1 = foil(0.3, 0.05, 1.3)
  fw1.rotateY(Math.PI / 2)
  carbonParts.push({ geo: fw1, m: new T.Matrix4().makeRotationX(0.05).setPosition(0, 0.08, 1.38), c: [1, 1, 1] })
  const fw2 = foil(0.16, 0.04, 1.22)
  fw2.rotateY(Math.PI / 2)
  add(fw2, altM, 0, 0.14, 1.27, 0.45).userData.noOutline = true
  const epG = extrude(T, s => {
    s.moveTo(0, 0); s.lineTo(0.44, 0); s.quadraticCurveTo(0.46, 0.2, 0.2, 0.22); s.lineTo(0, 0.16); s.lineTo(0, 0)
  }, { depth: 0.02, bevel: 0.006, bevelSegments: 1, curveSegments: 3 })
  epG.rotateY(-Math.PI / 2)
  for (const s of [1, -1]) add(epG, mainM, s * 0.67, 0.12, 1.3)
  // 后翼：碳纤维主翼 + 襟翼 + 端板 + 中央立柱（合成一块，连同描边壳一次绘制）
  const rw1 = foil(0.3, 0.06, 0.92)
  rw1.rotateY(Math.PI / 2)
  carbonParts.push({ geo: rw1, m: new T.Matrix4().makeRotationX(0.12).setPosition(0, 0.76, -1.02), c: [1, 1, 1] })
  const rw2 = foil(0.17, 0.045, 0.92)
  rw2.rotateY(Math.PI / 2)
  carbonParts.push({ geo: rw2, m: new T.Matrix4().makeRotationX(0.45).setPosition(0, 0.87, -1.12), c: [1, 1, 1] })
  const repG = extrude(T, s => {
    s.moveTo(0, 0); s.lineTo(0.42, 0); s.lineTo(0.42, 0.27); s.quadraticCurveTo(0.2, 0.32, 0, 0.24); s.lineTo(0, 0)
  }, { depth: 0.02, bevel: 0.006, bevelSegments: 1, curveSegments: 3 })
  repG.rotateY(-Math.PI / 2)
  for (const s of [1, -1]) carbonParts.push({ geo: repG, m: new T.Matrix4().setPosition(s * 0.47, 0.64, -0.98), c: [1, 1, 1] })
  const pylon = new T.BoxGeometry(0.04, 0.4, 0.14)
  carbonParts.push({ geo: pylon, m: new T.Matrix4().setPosition(0, 0.56, -1.0), c: [1, 1, 1] })
  // 碳纤维编织贴图需要 uv：没有 uv 的零件（圆角方块有）补一个
  for (const q of carbonParts) if (!q.geo.attributes.uv) q.geo.setAttribute('uv', new T.BufferAttribute(new Float32Array(q.geo.attributes.position.count * 2), 2))
  const carbonTex = o.kit.carbon()
  const carbon = new T.Mesh(mergeParts(T, carbonParts, 0.01 * OL, [0.03, 0.03, 0.04]), MC('rubber', { map: carbonTex.map, vc: true, color: 0xb8c0d0 }))
  car.add(carbon)
  // 尾部：防撞块 + 雨灯 + 中置排气管 + 尾焰
  add(new T.BoxGeometry(0.16, 0.12, 0.12), darkM, 0, 0.3, -1.06).userData.noOutline = true
  const tlM = new T.MeshBasicMaterial({ color: 0xff3048 })
  const tl = new T.Mesh(new T.PlaneGeometry(0.1, 0.05), tlM)
  tl.position.set(0, 0.3, -1.125)
  tl.rotation.y = Math.PI
  tl.userData.live = true
  body.add(tl)
  const tails = []
  const glow = o.kit.glowSprite(0xff3048, 0.5, 0.55)
  glow.position.set(0, 0.3, -1.16)
  body.add(glow)
  tails.push(glow)
  const pipeG = lathe(T, [[0.045, 0], [0.05, 0.04], [0.046, 0.14], [0.062, 0.18], [0.045, 0.19]], { segs: 7, div: 3 })
  pipeG.rotateX(-Math.PI / 2)
  const pipe = add(pipeG, metal, 0, 0.44, -0.96)
  pipe.userData.noOutline = true
  const flameG = lathe(T, [[0.001, 0], [0.065, 0.04], [0.055, 0.22], [0.001, 0.5]], { segs: 7, div: 5 })
  flameG.rotateX(-Math.PI / 2)
  const fo = new T.Mesh(flameG, new T.MeshBasicMaterial({ color: 0x4aa8ff, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }))
  fo.position.set(0, 0.44, -1.16)
  const fi = new T.Mesh(flameG, new T.MeshBasicMaterial({ color: 0xe8f6ff, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }))
  fi.position.copy(fo.position)
  fi.scale.setScalar(0.55)
  body.add(fo, fi)
  // 挡风片（透明果冻）
  const ws = new T.Mesh(new T.SphereGeometry(0.2, 10, 4, 0, TAU, 0, Math.PI * 0.3), MC('jelly', { color: 0xbfe8ff, transparent: true, opacity: 0.45, side: T.DoubleSide, depthWrite: false }))
  ws.scale.set(1, 0.7, 0.6)
  ws.rotation.x = 0.7
  ws.position.set(0, 0.47, 0.08)
  ws.renderOrder = 5
  body.add(ws)
  // 方向盘藏在座舱里看不见：只留个节点给动画用
  const sw = new T.Group()
  body.add(sw)
  // 悬挂叉臂（细管）
  for (const [x, z] of [[0.6, 0.98], [-0.6, 0.98], [0.6, -0.78], [-0.6, -0.78]]) {
    const zz = z > 0 ? 0.62 : -0.62
    add(tube(T, [[x * 0.95, 0.24, z], [x * 0.35, 0.3, zz]], 0.012, { seg: 1, radial: 3 }), darkMetal).userData.noOutline = true
  }
  // 轮子：只放节点（真正的网格在场景里实例化，每帧按节点位置摆）
  const wheels = []
  const steers = []
  for (const [x, z, front] of [[0.62, 0.98, 1], [-0.62, 0.98, 1], [0.62, -0.78, 0], [-0.62, -0.78, 0]]) {
    const holder = new T.Group()
    holder.position.set(x, front ? 0.224 : 0.26, z)
    holder.userData.base = x < 0 ? Math.PI : 0
    holder.rotation.y = holder.userData.base
    const spin = new T.Group()
    if (!front) spin.scale.set(1.3, 1.16, 1.16)
    spin.userData.left = x < 0
    holder.add(spin)
    car.add(holder)
    wheels.push(spin)
    if (front) steers.push(holder)
  }
  // 车身静态零件：按材质合批 + 同次绘制描边（透明 / 发光 / 会动的不合）
  K3.bake(body, { outline: 0.011 * OL, outlineKinds: ['ceramic', 'metal', 'rubber'], tag: o.tag, min: 1 })
  // 车手：只露出头盔和肩膀，不描边、降细节
  // 车手：轻量版（只露头盔和肩膀）
  const driver = makeDriver(T, K3, { livery: lv, suit: o.grey ? '#4d5260' : lv.dark, girl: o.girl, tag: o.tag, lite: o.lite })
  body.add(driver.root)
  const plate = createNameplate(T, o.name, o.palette, o.plateScale || 0.75, o.grey ? '' : o.girl ? 'hero_girl_avatar' : o.gender === 'boy' ? 'hero_boy_avatar' : '')
  plate.obj.position.set(0, 1.25, -0.2)
  plate.set(o.name, 0)
  car.add(plate.obj)
  return { kart: car, body, wheels, steers, sw, pipes: [pipe], flames: [{ fo, fi }], tails, driver, plate, livery: liv }
}

/* ================= 3D 画面 ================= */
const TRACK_PTS = [[0, -21], [17, -19], [27, -6], [24, 9], [13, 15], [4, 9], [-7, 16], [-21, 13], [-27, -1], [-18, -16]]
const GROUND_Y = -0.7
const PAL = [
  { top: [0.3, 0.6, 1], mid: [0.68, 0.86, 1], bot: [0.9, 0.96, 1], fog: [0.75, 0.88, 1], hs: [1, 1, 1], hg: [0.35, 0.5, 0.3], hi: 0.85, sc: [1, 0.95, 0.84], si: 1.05, rc: [0.7, 0.85, 1], ri: 0.5, fd: 0.024, ground: [0.38, 0.66, 0.32], neon: 0, lamp: 0 },
  { top: [0.25, 0.55, 1], mid: [0.62, 0.84, 1], bot: [0.92, 0.97, 1], fog: [0.78, 0.9, 1], hs: [1, 1, 1], hg: [0.38, 0.52, 0.3], hi: 0.9, sc: [1, 0.97, 0.9], si: 1.1, rc: [0.7, 0.85, 1], ri: 0.5, fd: 0.022, ground: [0.4, 0.68, 0.33], neon: 0, lamp: 0 },
  { top: [0.36, 0.28, 0.58], mid: [1, 0.5, 0.36], bot: [1, 0.78, 0.5], fog: [0.95, 0.6, 0.48], hs: [1, 0.78, 0.6], hg: [0.4, 0.3, 0.32], hi: 0.8, sc: [1, 0.62, 0.38], si: 1.0, rc: [1, 0.55, 0.4], ri: 0.7, fd: 0.026, ground: [0.42, 0.5, 0.3], neon: 0.35, lamp: 0.5 },
  { top: [0.03, 0.03, 0.12], mid: [0.12, 0.08, 0.3], bot: [0.25, 0.1, 0.35], fog: [0.1, 0.06, 0.22], hs: [0.5, 0.5, 0.9], hg: [0.12, 0.1, 0.22], hi: 0.7, sc: [0.6, 0.55, 1], si: 0.5, rc: [0.4, 0.8, 1], ri: 0.9, fd: 0.03, ground: [0.1, 0.16, 0.14], neon: 1, lamp: 1 },
  { top: [0.05, 0.05, 0.18], mid: [0.25, 0.1, 0.4], bot: [0.45, 0.2, 0.45], fog: [0.18, 0.08, 0.3], hs: [0.7, 0.6, 1], hg: [0.2, 0.12, 0.25], hi: 0.85, sc: [0.9, 0.7, 1], si: 0.65, rc: [1, 0.6, 0.9], ri: 0.9, fd: 0.026, ground: [0.12, 0.18, 0.16], neon: 1, lamp: 1 }
]

export function raceView(T, stage, model, ctx) {
  const B = baseScene(T, stage, { fov: 56, fogFar: 62, skyR: 120, shadowSize: 5 })
  const { scene, camera } = B
  // 天空远景：素材表 track_sky_pano，没配图就是程序化的云、远山和城市天际线
  setSkyPano(B.sky, assetTexture(T, 'track_sky_pano', { repeat: [1, 1] }), 0.85)
  const kit = createKit(T)
  const K3 = createKit3d(T, stage)
  const MC = (k, o) => K3.mat(k, o)
  const maxAniso = stage.renderer && stage.renderer.capabilities.getMaxAnisotropy ? stage.renderer.capabilities.getMaxAnisotropy() : 1
  const curve = new T.CatmullRomCurve3(TRACK_PTS.map(p => new T.Vector3(p[0], 0, p[1])), true, 'centripetal')
  curve.arcLengthDivisions = 400
  const LEN = curve.getLength()
  const HALF = 2.3
  const SEG = 140

  /* ---------- 赛道起伏 + 弯道倾斜：先采样一圈，之后按 u 插值 ---------- */
  // 高度：两组正弦叠加的缓坡（起点看台附近为 0）；倾斜：按曲率往弯心压低，最多约 9°
  // 最低点（再算上弯道倾斜压低的路边）也要比地面 GROUND_Y = -0.7 高，不然下坡处地面会盖住路面
  const height = u => 0.6 + 0.55 * Math.sin(TAU * 2 * (u - 0.03)) + 0.25 * Math.sin(TAU * 3 * (u - 0.03))
  const NS = 400
  const SP = []
  {
    const a = new T.Vector3()
    const t0 = new T.Vector3()
    const t1 = new T.Vector3()
    for (let i = 0; i <= NS; i++) {
      const u = (i / NS) % 1
      curve.getPointAt(u, a)
      curve.getTangentAt(u, t0)
      curve.getTangentAt((u + 0.01) % 1, t1)
      const turn = Math.atan2(t0.x * t1.z - t0.z * t1.x, t0.x * t1.x + t0.z * t1.z)
      SP.push({ x: a.x, z: a.z, tx: t0.x, tz: t0.z, y: height(u), turn, bank: clamp(turn * 1.6, -0.16, 0.16) })
    }
    // 倾斜角做一次平滑，避免弯道入口突然一歪
    for (let k = 0; k < 3; k++) for (let i = 0; i < NS; i++) SP[i].bank = (SP[(i + NS - 1) % NS].bank + SP[i].bank * 2 + SP[(i + 1) % NS].bank) / 4
    SP[NS].bank = SP[0].bank
  }
  const fr = { x: 0, z: 0, tx: 0, tz: 1, nx: 1, nz: 0, y: 0, bank: 0, slope: 0 }
  /** u 处的赛道框架：中心点、切线、右手法线、高度、倾斜、坡度 */
  function frame(u) {
    u = ((u % 1) + 1) % 1
    const f = u * NS
    const i = Math.floor(f)
    const k = f - i
    const a = SP[i]
    const b = SP[i + 1]
    fr.x = lerp(a.x, b.x, k)
    fr.z = lerp(a.z, b.z, k)
    fr.tx = lerp(a.tx, b.tx, k)
    fr.tz = lerp(a.tz, b.tz, k)
    fr.nx = fr.tz
    fr.nz = -fr.tx
    fr.y = lerp(a.y, b.y, k)
    fr.bank = lerp(a.bank, b.bank, k)
    fr.slope = ((b.y - a.y) * NS) / LEN
    return fr
  }
  /** 赛道横截面上一点的高度：中心高度 + 横向偏移 × 倾斜 */
  const yAt = (f, off) => f.y + off * Math.tan(f.bank)

  /* ---------- 路面：512 程序化沥青贴图（颗粒、修补块、跑出来的深色行车线）+ 车道线，各向异性 ≤ 4 ---------- */
  // 车道线（程序化路面和素材表 track_asphalt_tile 的真图共用：真图只当沥青底，线由这里叠上去）
  const roadMarks = (x, w, h) => {
    x.fillStyle = 'rgba(0,0,0,.16)'
    x.fillRect(w * 0.17, 0, w * 0.14, h)
    x.fillRect(w * 0.69, 0, w * 0.14, h)
    x.fillStyle = '#f2f2f2'
    const lw = Math.max(2, w / 36)
    x.fillRect(w / 2 - lw / 2, 0, lw, h * 0.5)
    x.fillRect(w / 64, 0, lw * 0.75, h)
    x.fillRect(w - w / 64 - lw * 0.75, 0, lw * 0.75, h)
  }
  const roadTex = canvasTex(T, 512, 512, (x, w, h) => {
    x.fillStyle = '#3b3f4a'
    x.fillRect(0, 0, w, h)
    for (let i = 0; i < 9000; i++) {
      x.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${rnd(0.03, 0.09)})` : `rgba(0,0,0,${rnd(0.05, 0.14)})`
      const s = rnd(1, 2.6)
      x.fillRect(Math.random() * w, Math.random() * h, s, s)
    }
    // 修补块：上下各画一次，贴图首尾接得上
    for (let i = 0; i < 6; i++) {
      const cx = rnd(0.25, 0.75) * w
      const cy = rnd(0, h)
      const rx = rnd(16, 40)
      const ry = rnd(30, 70)
      const a = rnd(0, 3)
      x.fillStyle = `rgba(22,24,30,${rnd(0.12, 0.22)})`
      for (const dy of [-h, 0, h]) {
        x.beginPath()
        x.ellipse(cx, cy + dy, rx, ry, a, 0, TAU)
        x.fill()
      }
    }
    roadMarks(x, w, h)
  }, [1, 1])
  bindTexture(T, roadTex, 'track_asphalt_tile', roadMarks)
  roadTex.wrapS = T.ClampToEdgeWrapping
  roadTex.anisotropy = Math.max(1, Math.min(4, maxAniso))
  const curbTex = canvasTex(T, 16, 64, (x, w, h) => {
    x.fillStyle = '#e8343a'
    x.fillRect(0, 0, w, h / 2)
    x.fillStyle = '#ffffff'
    x.fillRect(0, h / 2, w, h / 2)
    x.fillStyle = 'rgba(0,0,0,.15)'
    x.fillRect(0, h / 2 - 2, w, 4)
    x.fillRect(0, h - 2, w, 2)
  }, [1, 1])
  // 护栏：W 形波纹钢板（渐变画出凹凸）
  const railTex = canvasTex(T, 8, 64, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, '#f2f4f8')
    g.addColorStop(0.2, '#8c93a3')
    g.addColorStop(0.35, '#e8ebf2')
    g.addColorStop(0.5, '#7d8494')
    g.addColorStop(0.65, '#e8ebf2')
    g.addColorStop(0.8, '#8c93a3')
    g.addColorStop(1, '#d0d4dd')
    x.fillStyle = g
    x.fillRect(0, 0, w, h)
  }, [1, 1])
  /**
   * 沿赛道的带子：左右两侧的同类带子合在同一个网格里（一次绘制），整圈切成 4 段，镜头看不见的段被裁掉。
   * 每条 strip = { a, b 横向偏移, ya, yb 相对高度, absA / absB 用绝对高度, skirt 外侧垂边, col 顶点色 }
   */
  function ribbon(strips, vScale, mat, o = {}) {
    const CH = 4
    const per = SEG / CH
    const meshes = []
    for (let c = 0; c < CH; c++) {
      const pos = []
      const uv = []
      const col = []
      const idx = []
      for (const s of strips) {
        const st = s.skirt ? 3 : 2
        const base = pos.length / 3
        for (let j = 0; j <= per; j++) {
          const u = (c * per + j) / SEG
          const f = frame(u)
          const y0 = s.absA ? s.ya : yAt(f, s.a) + s.ya
          const y1 = s.absB ? s.yb : yAt(f, s.b) + s.yb
          pos.push(f.x + f.nx * s.a, y0, f.z + f.nz * s.a, f.x + f.nx * s.b, y1, f.z + f.nz * s.b)
          const v = (u * LEN) / vScale
          if (o.vert) uv.push(v, 0, v, 1)
          else uv.push(0, v, 1, v)
          if (s.skirt) {
            pos.push(f.x + f.nx * s.b, yAt(f, s.b) - 0.25, f.z + f.nz * s.b)
            uv.push(1, v)
          }
          const cc = s.col || [1, 1, 1]
          for (let q = 0; q < st; q++) col.push(cc[0], cc[1], cc[2])
          if (j < per) {
            const a = base + j * st
            const b = a + st
            idx.push(a, b, a + 1, a + 1, b, b + 1)
            if (s.skirt) idx.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2)
          }
        }
      }
      const g = new T.BufferGeometry()
      g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
      g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
      if (o.vc) g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
      g.setIndex(idx)
      g.computeVertexNormals()
      g.computeBoundingSphere()
      const m = new T.Mesh(g, mat)
      scene.add(m)
      meshes.push(m)
    }
    return meshes
  }
  ribbon([{ a: -HALF, b: HALF, ya: 0.02, yb: 0.02 }], 4, new T.MeshLambertMaterial({ map: roadTex }))
  ribbon([{ a: HALF, b: HALF + 0.45, ya: 0.02, yb: 0.1, skirt: true }, { a: -HALF - 0.45, b: -HALF, ya: 0.1, yb: 0.02, skirt: true }], 1.2, new T.MeshLambertMaterial({ map: curbTex }))
  const groundM = new T.MeshLambertMaterial({ color: 0x5fa852 })
  ribbon([{ a: HALF + 0.45, b: HALF + 3.6, ya: -0.15, yb: GROUND_Y + 0.02, absB: true }, { a: -HALF - 3.6, b: -HALF - 0.45, ya: GROUND_Y + 0.02, yb: -0.15, absA: true }], 4, groundM)
  ribbon([{ a: HALF + 1.05, b: HALF + 1.05, ya: 0.28, yb: 0.62 }, { a: -HALF - 1.05, b: -HALF - 1.05, ya: 0.62, yb: 0.28 }], 3, MC('metal', { map: railTex, side: T.DoubleSide }), { vert: true })
  const neonM = new T.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
  const neonMeshes = ribbon([{ a: HALF + 1.0, b: HALF + 1.0, ya: 0.66, yb: 0.72, col: [0.13, 0.9, 1] }, { a: -HALF - 1.0, b: -HALF - 1.0, ya: 0.72, yb: 0.66, col: [1, 0.25, 0.82] }], 2, neonM, { vert: true, vc: true })
  // 护栏立柱（实例化）
  {
    const postG = lathe(T, [[0.05, 0], [0.045, 0.5], [0.06, 0.55], [0.001, 0.62]], { segs: 4, div: 2 })
    const N = 32
    const posts = K3.inst(postG, MC('metal', { color: 0x9aa1b0 }), N)
    const mtx = new T.Matrix4()
    let n = 0
    for (let i = 0; i < N / 2; i++) {
      const f = frame(i / (N / 2))
      for (const s of [1, -1]) {
        const off = s * (HALF + 1.12)
        mtx.makeTranslation(f.x + f.nx * off, yAt(f, off), f.z + f.nz * off)
        posts.setMatrixAt(n++, mtx)
      }
    }
    posts.frustumCulled = false
    scene.add(posts)
  }
  const ground = new T.Mesh(new T.PlaneGeometry(160, 160), groundM)
  ground.rotation.x = -Math.PI / 2
  ground.position.y = GROUND_Y
  scene.add(ground)

  /* ---------- 路边占位表：看台、广告牌、路灯各占一段路边，互相错开（路灯杆不会再穿过广告牌） ---------- */
  const samples = curve.getSpacedPoints(200)
  const nearTrack = (x, z, d) => samples.some(p => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < d * d)
  const slots = []
  const arcDist = (a, b) => {
    const d = Math.abs(a - b) % 1
    return Math.min(d, 1 - d) * LEN
  }
  const isFree = (u, side, half) => slots.every(o => o.side !== side || arcDist(o.u, u) > o.half + half)
  const reserve = (u, side, half) => slots.push({ u, side, half })
  // 圆形避让区（种树时用）：世界坐标 + 半径
  const keepOut = []
  const blocked = (x, z) => keepOut.some(k => (k.x - x) * (k.x - x) + (k.z - z) * (k.z - z) < k.r * k.r)

  /* ---------- 看台 × 2 + 实例化观众（连击每满 10 个从左到右掀起一次人浪） ---------- */
  const stands = []
  {
    const stepM = MC('stone', { color: 0xbfc6d4 })
    const stepG = extrude(T, s => {
      s.moveTo(0, 0); s.lineTo(1.05, 0); s.lineTo(1.05, 0.5); s.lineTo(0, 0.5); s.lineTo(0, 0)
    }, { depth: 9, bevel: 0.04, bevelSegments: 1, curveSegments: 2, keepY: true })
    stepG.rotateY(Math.PI / 2)
    const roofG = extrude(T, s => {
      s.moveTo(-4.9, 0); s.lineTo(4.9, 0); s.quadraticCurveTo(5.1, 0.25, 4.9, 0.3); s.lineTo(-4.9, 0.3); s.quadraticCurveTo(-5.1, 0.25, -4.9, 0)
    }, { depth: 3.6, bevel: 0.05, bevelSegments: 1, curveSegments: 3 })
    const sPostG = lathe(T, [[0.1, 0], [0.07, 0.2], [0.07, 3.4], [0.1, 3.55]], { segs: 6, div: 5 })
    const bodyG = lathe(T, [[0.001, 0], [0.19, 0.02], [0.17, 0.3], [0.11, 0.45], [0.001, 0.47]], { segs: 5, div: 2 })
    const headG = new T.IcosahedronGeometry(0.14, 0)
    const armG = new T.CylinderGeometry(0.035, 0.04, 0.42, 3, 1, true)
    armG.translate(0, 0.21, 0)
    const armsG = mergeParts(T, [
      { geo: armG, m: new T.Matrix4().makeRotationZ(-0.35).setPosition(0.14, 0.4, 0), c: [1, 1, 1] },
      { geo: armG, m: new T.Matrix4().makeRotationZ(0.35).setPosition(-0.14, 0.4, 0), c: [1, 1, 1] }
    ])
    const COLS = [0xff5d5d, 0x4f8cff, 0xffd23f, 0x3ad29f, 0xa26bff, 0xff8a3d, 0xffffff]
    const roofCols = [0xe8343a, 0x2f6bff]
    // 找两段够直的路边：第一座在起点，第二座在半圈外最直的地方（外侧），四角离赛道都够远
    const want = [0.03]
    for (let si = 0; si < want.length; si++) {
      let pick = null
      for (let k = 0; k < 40 && !pick; k++) {
        const u = want[si] + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.006
        const f0 = frame(u)
        const turn = SP[Math.floor((((u % 1) + 1) % 1) * NS)].turn
        const side = si === 0 ? 1 : turn > 0 ? 1 : -1
        const cx = f0.x + f0.nx * side * 6.2
        const cz = f0.z + f0.nz * side * 6.2
        const ang = Math.atan2(f0.tx, f0.tz) + (side > 0 ? Math.PI / 2 : -Math.PI / 2)
        // 看台四角（本地 x ±4.6 顺着路，z 0~4 背离赛道）
        const ca = Math.cos(ang)
        const sa = Math.sin(ang)
        const ok = [[-4.8, 0], [4.8, 0], [-4.8, 4], [4.8, 4]].every(([lx, lz]) => !nearTrack(cx + lx * ca + lz * sa, cz - lx * sa + lz * ca, HALF + 3.2))
        if (ok) pick = { u, side, cx, cz, ang, y: GROUND_Y }
      }
      if (!pick) continue
      const stand = new T.Group()
      stand.position.set(pick.cx, pick.y, pick.cz)
      stand.rotation.y = pick.ang
      for (let i = 0; i < 3; i++) {
        const st = new T.Mesh(stepG, stepM)
        st.scale.y = 1 + i
        st.position.set(0, 0, i * 1.0 + 1.05)
        stand.add(st)
      }
      const roof = new T.Mesh(roofG, MC('ceramic', { color: roofCols[si] }))
      roof.position.set(0, 3.6, 1.2)
      roof.rotation.x = 0.12
      stand.add(roof)
      for (const sx of [-4.6, 4.6]) {
        const post = new T.Mesh(sPostG, stepM)
        post.position.set(sx, 0, 2.7)
        stand.add(post)
      }
      K3.bake(stand, { min: 2 })
      const N = 36
      const bodies = K3.inst(bodyG, MC('ceramic', { color: 0xffffff }), N)
      const heads = K3.inst(headG, MC('ceramic', { color: 0xffdcc2 }), N)
      const arms = K3.inst(armsG, MC('ceramic', { color: 0xffffff, vc: true }), N)
      const people = []
      const col = new T.Color()
      for (let i = 0; i < N; i++) {
        const row = i % 3
        const x = -4.2 + Math.floor(i / 3) * 0.76 + rnd(-0.08, 0.08)
        people.push({ x, y: 0.5 * (1 + row), z: row * 1.0 + 1.0, ph: rnd(0, TAU), sp: rnd(7, 11) })
        col.setHex(COLS[(i + si * 3) % COLS.length])
        bodies.setColorAt(i, col)
        arms.setColorAt(i, col)
      }
      // 观众实例都在看台范围内：给几何体一个盖住整座看台的包围球，看台不在画面里时整批跳过
      for (const im of [bodies, heads, arms]) {
        if (im.isInstancedMesh) im.geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 1.2, 1.5), 6.5)
        stand.add(im)
      }
      scene.add(stand)
      stands.push({ stand, bodies, heads, arms, people })
      reserve(pick.u, pick.side, 6)
      keepOut.push({ x: pick.cx, z: pick.cz, r: 8 })
    }
    // 实例化几何被多个看台共用，包围球按看台本地坐标给一次就够（上面已设）
  }

  /* ---------- 广告牌：6 块牌面画在一张图集上（1 次绘制），框和立柱合成 1 次绘制 ---------- */
  const adSpots = []
  const ADS = ['打字冠军赛', '手指别离开键位', '保持节奏', '加油！', '目标速度 60', '连击冲刺']
  {
    const atlas = canvasTex(T, 512, 512, (x, w) => {
      for (let i = 0; i < 6; i++) {
        const X = (i % 2) * 256
        const Y = (i >> 1) * 128
        const g = x.createLinearGradient(0, Y, 0, Y + 128)
        g.addColorStop(0, '#ff8a3d')
        g.addColorStop(1, '#ff3f6e')
        x.fillStyle = g
        x.fillRect(X, Y, 256, 128)
        x.fillStyle = 'rgba(255,255,255,.18)'
        x.fillRect(X, Y, 256, 38)
        x.fillStyle = '#fff'
        x.font = '900 44px "Microsoft YaHei",sans-serif'
        x.textAlign = 'center'
        x.textBaseline = 'middle'
        x.fillText(ADS[i], X + 128, Y + 70, 236)
      }
    })
    atlas.anisotropy = Math.max(1, Math.min(4, maxAniso))
    const boardParts = []
    const frameParts = []
    const frameG = new T.BoxGeometry(3.4, 1.7, 0.14)
    const postG = lathe(T, [[0.09, 0], [0.075, 0.2], [0.07, 2.0], [0.08, 2.1]], { segs: 5, div: 2 })
    const capG = new T.BoxGeometry(3.5, 0.12, 0.26)
    const g = new T.Object3D()
    const mx = new T.Matrix4()
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? 1 : -1
      let u = (i + 0.3) / 6
      for (let k = 0; k < 20 && !isFree(u, side, 2.2); k++) u += 1.5 / LEN
      reserve(u, side, 2.2)
      const f = frame(u)
      const off = side * (HALF + 3.0)
      g.position.set(f.x + f.nx * off, yAt(f, off) - 0.15, f.z + f.nz * off)
      // 牌面朝向迎面开来的车
      g.rotation.set(0, Math.atan2(-f.tx, -f.tz) + side * 0.35, 0)
      g.updateMatrix()
      keepOut.push({ x: g.position.x, z: g.position.z, r: 3.2 })
      adSpots.push([g.position.x, g.position.z])
      const bg = new T.PlaneGeometry(3.2, 1.5)
      const uv = bg.attributes.uv
      const u0 = (i % 2) * 0.5
      const v1 = 1 - (i >> 1) * 0.25
      for (let q = 0; q < uv.count; q++) uv.setXY(q, u0 + uv.getX(q) * 0.5, v1 - 0.25 + uv.getY(q) * 0.25)
      boardParts.push({ geo: bg, m: mx.clone().multiplyMatrices(g.matrix, new T.Matrix4().makeTranslation(0, 2.75, 0.075)), c: [1, 1, 1] })
      frameParts.push({ geo: frameG, m: mx.clone().multiplyMatrices(g.matrix, new T.Matrix4().makeTranslation(0, 2.75, 0)), c: [0.16, 0.18, 0.27] })
      frameParts.push({ geo: capG, m: mx.clone().multiplyMatrices(g.matrix, new T.Matrix4().makeTranslation(0, 3.66, 0)), c: [0.92, 0.93, 0.96] })
      for (const sx of [-1.1, 1.1]) frameParts.push({ geo: postG, m: mx.clone().multiplyMatrices(g.matrix, new T.Matrix4().makeTranslation(sx, 0, -0.02)), c: [0.55, 0.58, 0.65], outline: false })
    }
    scene.add(new T.Mesh(mergeParts(T, boardParts), new T.MeshBasicMaterial({ map: atlas })))
    scene.add(new T.Mesh(mergeParts(T, frameParts, 0.025), MC('ceramic', { vc: true })))
  }

  /* ---------- 路灯（实例化；夜赛亮起，光晕是一组加色点精灵 = 1 次绘制）：只种在空着的路边 ---------- */
  const lampM = new T.MeshBasicMaterial({ color: 0x555555 })
  let lampGlow = null
  {
    const poleG = lathe(T, [[0.12, 0], [0.08, 0.15], [0.06, 3.1], [0.04, 3.3]], { segs: 5, div: 3 })
    const headG = lathe(T, [[0.001, -0.1], [0.2, -0.06], [0.22, 0.02], [0.001, 0.12]], { segs: 6, div: 2 })
    const list = []
    for (let i = 0; i < 12; i++) {
      const side = i % 2 ? 1 : -1
      const base = (i + 0.5) / 12
      let u = -1
      for (const dm of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
        const c = base + dm / LEN
        const fc = frame(c)
        const offc = side * (HALF + 2.0)
        // 除了沿路错开，还要在世界坐标里离广告牌 9 米以上：不然从追尾镜头看过去，灯杆会像是从牌面中间穿出来
        const lx = fc.x + fc.nx * offc
        const lz = fc.z + fc.nz * offc
        if (isFree(c, side, 0.8) && !blocked(lx, lz) && adSpots.every(([ax, az]) => (ax - lx) * (ax - lx) + (az - lz) * (az - lz) > 81)) {
          u = c
          break
        }
      }
      if (u < 0) continue
      reserve(u, side, 0.8)
      const f = frame(u)
      // 横向安全距离：在拱门立柱（路中心 3.9 米）外面，离广告牌也有 2 米以上
      const off = side * (HALF + 2.0)
      list.push([f.x + f.nx * off, yAt(f, off) - 0.1, f.z + f.nz * off])
      keepOut.push({ x: f.x + f.nx * off, z: f.z + f.nz * off, r: 1.6 })
    }
    const poles = K3.inst(poleG, MC('metal', { color: 0x60646e }), list.length)
    const heads = K3.inst(headG, lampM, list.length)
    const mx = new T.Matrix4()
    const gp = new Float32Array(list.length * 3)
    list.forEach((p, i) => {
      mx.makeTranslation(p[0], p[1], p[2])
      poles.setMatrixAt(i, mx)
      mx.makeTranslation(p[0], p[1] + 3.35, p[2])
      heads.setMatrixAt(i, mx)
      gp.set([p[0], p[1] + 3.3, p[2]], i * 3)
    })
    poles.frustumCulled = heads.frustumCulled = false
    scene.add(poles, heads)
    const gg = new T.BufferGeometry()
    gg.setAttribute('position', new T.BufferAttribute(gp, 3))
    lampGlow = new T.Points(gg, new T.PointsMaterial({ map: kit.glowSprite(0xffffff, 1, 1).material.map, color: 0xffe2a0, size: 2.6, sizeAttenuation: true, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }))
    lampGlow.frustumCulled = false
    scene.add(lampGlow)
  }

  /* ---------- 层叠树：阔叶树（噪声树冠 + 树干）、塔松（三层旋转曲面），都避开看台、广告牌、路灯 ---------- */
  {
    const trunk = lathe(T, [[0.16, 0], [0.12, 0.4], [0.1, 0.9]], { segs: 5, div: 3 })
    bakeAO(T, trunk, 0x6b4a30, { min: 0.6 })
    const c1 = displace(T, new T.SphereGeometry(0.85, 6, 4), 0.16, 1.4, 3)
    c1.translate(0, 1.55, 0)
    bakeAO(T, c1, 0xffffff, { min: 0.55, tint: 0xd8ffb0, tintAmt: 0.5 })
    const broadG = merge(T, [trunk, c1])
    const pineG = lathe(T, [[0.001, 0.3], [0.85, 0.45], [0.35, 1.0], [0.72, 1.05], [0.25, 1.6], [0.52, 1.62], [0.001, 2.35]], { segs: 6, div: 6 })
    bakeAO(T, pineG, 0xffffff, { min: 0.5 })
    const ptrunk = lathe(T, [[0.12, 0], [0.1, 0.5]], { segs: 5, div: 2 })
    bakeAO(T, ptrunk, 0x6b4a30, { min: 0.7 })
    const pine = merge(T, [ptrunk, pineG])
    const N = 11
    const broad = K3.inst(broadG, MC('jelly', { vc: true }), N)
    const pines = K3.inst(pine, MC('jelly', { vc: true }), N)
    const mtx = new T.Matrix4()
    const col = new T.Color()
    let a = 0
    let b = 0
    let guard = 0
    while ((a < N || b < N) && guard++ < 4000) {
      // 大部分种在离赛道 5~16 米的地方（镜头看得到），少数散在远处
      const near = Math.random() < 0.75
      const x = rnd(-46, 46)
      const z = rnd(-38, 38)
      if (nearTrack(x, z, 5.6) || blocked(x, z)) continue
      if (near && !nearTrack(x, z, 16)) continue
      const s = rnd(0.9, 1.6)
      mtx.makeScale(s, s * rnd(0.9, 1.3), s)
      mtx.setPosition(x, GROUND_Y, z)
      if (Math.random() < 0.5 && a < N) {
        broad.setMatrixAt(a, mtx)
        col.setRGB(rnd(0.3, 0.45), rnd(0.6, 0.78), rnd(0.25, 0.36))
        broad.setColorAt(a++, col)
      } else if (b < N) {
        pines.setMatrixAt(b, mtx)
        col.setRGB(rnd(0.16, 0.24), rnd(0.46, 0.58), rnd(0.28, 0.36))
        pines.setColorAt(b++, col)
      }
    }
    broad.count = a
    pines.count = b
    broad.frustumCulled = pines.frustumCulled = false
    scene.add(broad, pines)
  }

  /* ---------- 拱门：1、2、3、终点（倒角挤出的拱形门框） ---------- */
  function archTex(label, finish) {
    return canvasTex(T, 256, 64, (x, w, h) => {
      if (finish) {
        for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) {
          x.fillStyle = (i + j) % 2 ? '#111' : '#fff'
          x.fillRect(i * 16, j * 16, 16, 16)
        }
        x.fillStyle = 'rgba(0,0,0,.55)'
        roundRect(x, 80, 10, 96, 44, 10)
        x.fill()
      } else {
        const g = x.createLinearGradient(0, 0, w, 0)
        g.addColorStop(0, '#ff8a3d')
        g.addColorStop(1, '#ff3f6e')
        x.fillStyle = g
        x.fillRect(0, 0, w, h)
      }
      x.fillStyle = '#fff'
      x.font = 'bold 40px "Microsoft YaHei",sans-serif'
      x.textAlign = 'center'
      x.textBaseline = 'middle'
      x.fillText(label, w / 2, h / 2 + 2)
    })
  }
  const arches = []
  {
    const W = HALF + 1.3
    const frameG = extrude(T, s => {
      s.moveTo(-W - 0.3, 0); s.lineTo(-W - 0.3, 3.3); s.quadraticCurveTo(-W - 0.3, 4.1, -W + 0.5, 4.1); s.lineTo(W - 0.5, 4.1)
      s.quadraticCurveTo(W + 0.3, 4.1, W + 0.3, 3.3); s.lineTo(W + 0.3, 0); s.lineTo(W, 0); s.lineTo(W, 3.2)
      s.quadraticCurveTo(W, 3.75, W - 0.5, 3.75); s.lineTo(-W + 0.5, 3.75); s.quadraticCurveTo(-W, 3.75, -W, 3.2); s.lineTo(-W, 0); s.lineTo(-W - 0.3, 0)
    }, { depth: 0.35, bevel: 0.05, bevelSegments: 1, curveSegments: 3, keepY: true })
    const archG = withOutline(T, frameG, 0.03, [0.95, 0.95, 0.97])
    const frameM = MC('ceramic', { vc: true })
    for (let i = 0; i < 4; i++) {
      const g = new T.Group()
      g.add(new T.Mesh(archG, frameM))
      const beam = new T.Mesh(new T.PlaneGeometry(W * 1.4, 0.62), new T.MeshBasicMaterial({ map: archTex(i < 3 ? `第 ${i + 1} 关` : '终 点', i === 3), side: T.DoubleSide }))
      beam.position.set(0, 3.45, 0.2)
      g.add(beam)
      const glow = new T.Mesh(new T.TorusGeometry(W + 0.1, 0.08, 6, 24, Math.PI), new T.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }))
      glow.position.y = 0.2
      g.add(glow)
      g.visible = false
      scene.add(g)
      arches.push({ g, glow, flash: 0 })
    }
  }

  /* ---------- 两辆 F1：学生的车、目标车（相邻车道）；8 个轮子实例化成 2 次绘制 ---------- */
  const faces = ctx.faces()
  const P0 = ctx.player()
  const pal = ctx.palette()
  const meLv = liveryOf(P0.name, P0.gender, false)
  const me = makeCar(T, { K3, kit, palette: pal, livery: meLv, gender: P0.gender, girl: P0.gender === 'girl', name: P0.name, number: pal.number, faces, tag: 'me' })
  scene.add(me.kart)
  const rivalPal = namePalette('目标速度')
  rivalPal.main = [0.55, 0.58, 0.66]
  rivalPal.dark = [0.3, 0.32, 0.38]
  rivalPal.mainHex = '#8c94a8'
  rivalPal.darkHex = '#4d5260'
  const rival = makeCar(T, { K3, kit, palette: rivalPal, livery: liveryOf('', '', true), gender: '', name: '目标车', number: 60, faces, plateScale: 0.6, grey: true, lite: true, tag: 'rival' })
  scene.add(rival.kart)
  const WG = wheelGeos(T)
  const tireIM = K3.inst(WG.tire, MC('rubber', { vc: true }), 8)
  const rimIM = K3.inst(WG.rim, MC('metal', { vc: true }), 8)
  tireIM.frustumCulled = rimIM.frustumCulled = false
  scene.add(tireIM, rimIM)
  const zero = new T.Matrix4().makeScale(0, 0, 0)
  function syncWheels() {
    // 目标车不在画面里时只画自己车的 4 个轮子
    const n = rival.kart.visible ? 8 : 4
    tireIM.count = rimIM.count = n
    let i = 0
    for (const c of [me, rival]) {
      const vis = c.kart.visible
      for (const w of c.wheels) {
        if (vis) {
          w.updateWorldMatrix(true, false)
          tireIM.setMatrixAt(i, w.matrixWorld)
          rimIM.setMatrixAt(i, w.matrixWorld)
        } else {
          tireIM.setMatrixAt(i, zero)
          rimIM.setMatrixAt(i, zero)
        }
        i++
      }
    }
    tireIM.instanceMatrix.needsUpdate = true
    rimIM.instanceMatrix.needsUpdate = true
  }
  const shadows = []
  for (let i = 0; i < 2; i++) {
    const s = blobShadow(T, 1.05)
    s.scale.set(1, 1.5, 1)
    scene.add(s)
    shadows.push(s)
  }
  // 氮气残影：车身轮廓的半透明加色旋转曲面（实例化，靠实例颜色淡入淡出 = 1 次绘制）
  const ghostG = lathe(T, [[0.001, -1.1], [0.4, -1.0], [0.55, 0], [0.4, 1.0], [0.001, 1.3]], { segs: 10, div: 6, sx: 1.1, sz: 0.4 })
  ghostG.rotateX(Math.PI / 2)
  const ghostIM = K3.inst(ghostG, new T.MeshBasicMaterial({ color: 0x66ccff, transparent: true, blending: T.AdditiveBlending, depthWrite: false }), 4)
  ghostIM.frustumCulled = false
  scene.add(ghostIM)
  const ghostA = [0, 0, 0, 0]
  const history = []
  const streaks = K3.streaks(30, 0.025, 1.4)
  scene.add(streaks.obj)

  /* ---------- 目标车不在画面里时，在画面边缘提示「领先 / 落后 X 米」（DOM 标签，自动避开左右边缘） ---------- */
  const host = stage.renderer.domElement.parentElement
  const tag = document.createElement('div')
  tag.style.cssText =
    'position:absolute;z-index:6;pointer-events:none;padding:4px 12px;border-radius:999px;font:700 13px/1.4 system-ui,"Microsoft YaHei",sans-serif;color:#fff;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.25);display:none;left:0;top:0'
  if (host) host.appendChild(tag)
  let tagText = ''

  const tmp = new T.Vector3()
  const pos = new T.Vector3()
  const camPos = new T.Vector3()
  const lookTmp = new T.Vector3()
  const camLook = new T.Vector3()
  let camInit = false
  let camYaw = 0
  let fovKick = 0
  let shake = 0
  let wheelA = 0
  let steer = 0
  let sweep = 0
  // 车道中心：锁在路肩内侧安全宽度里（车半宽 0.72 + 余量 0.1），车身、前翼、车号都压不出路肩
  const SAFE = HALF - 0.72 - 0.1
  const lane = clamp(0.95, -SAFE, SAFE)
  function place(k, d, side, out) {
    const u = (((d / LEN) % 1) + 1) % 1
    const f = frame(u)
    pos.set(f.x + f.nx * side, yAt(f, side), f.z + f.nz * side)
    k.kart.position.copy(pos)
    k.kart.rotation.set(-Math.atan(f.slope), Math.atan2(f.tx, f.tz), -f.bank)
    if (out) out.copy(pos)
    return u
  }
  // 拱门放在「打到那一关时车正好开到」的地方
  function archDist(i, s) {
    const need = (i + 1) / 4 - model.prog
    const perProg = (BASE_V * 60 * (s.len || 1)) / (s.target || 60)
    return Math.min(70, Math.max(0, need * perProg))
  }
  const scr = (v, h) => toScreen(T, camera, tmp.copy(v).setY(v.y + h), stage.w, stage.h)

  function consume() {
    for (const e of model.ev) {
      if (e.k === 'boost') {
        fovKick = 9
        shake = 0.1
        for (let i = 0; i < 30; i++) B.add.emit({ x: me.kart.position.x, y: me.kart.position.y + 0.5, z: me.kart.position.z, vx: rnd(-3, 3), vy: rnd(0.5, 3), vz: rnd(-3, 3), color: [1, 0.8, 0.3], s: 0.1, life: 0.6, g: -4, drag: 2 })
      } else if (e.k === 'miss') {
        const yaw = me.kart.rotation.y
        const bx = -Math.sin(yaw)
        const bz = -Math.cos(yaw)
        const p = me.kart.position
        for (let i = 0; i < 12; i++) B.norm.emit({ x: p.x + bx * 0.9 + rnd(-0.25, 0.25), y: p.y + 0.3, z: p.z + bz * 0.9 + rnd(-0.25, 0.25), vx: bx * rnd(0.5, 1.5) + rnd(-0.4, 0.4), vy: rnd(0.4, 1.2), vz: bz * rnd(0.5, 1.5) + rnd(-0.4, 0.4), color: [0.94, 0.94, 0.97], s: rnd(0.3, 0.55), life: rnd(0.8, 1.2), g: 0.3, drag: 1.5, grow: 2, a: 0.8 })
        const [sx, sy] = scr(p, 1.7)
        ctx.floatText('打滑', sx, sy, 'bad')
        shake = Math.max(shake, 0.08)
      } else if (e.k === 'arch') {
        const a = arches[e.i - 1]
        if (a) a.flash = 1
        const p = me.kart.position
        for (let i = 0; i < 80; i++) {
          const col = [[1, 0.82, 0.3], [1, 0.45, 0.62], [0.45, 0.8, 1], [0.5, 1, 0.6], [0.8, 0.55, 1]][i % 5]
          B.add.emit({ x: p.x + rnd(-2.5, 2.5), y: p.y + 3.6, z: p.z + rnd(-2.5, 2.5), vx: rnd(-2, 2), vy: rnd(0, 2.5), vz: rnd(-2, 2), color: col, s: rnd(0.08, 0.13), life: rnd(1.4, 2.2), g: -3.5, drag: 1 })
        }
        const [sx, sy] = scr(p, 2.4)
        ctx.floatText('★'.repeat(e.st || 1), sx, sy, 'big')
        fovKick = 6
      } else if (e.k === 'wave') {
        waveT = model.t
      } else if (e.k === 'win') {
        for (let k = 0; k < 6; k++)
          setTimeout(() => {
            if (!alive) return
            const p = me.kart.position
            for (let i = 0; i < 60; i++) {
              const col = [[1, 0.82, 0.3], [1, 0.45, 0.62], [0.45, 0.8, 1], [0.5, 1, 0.6], [0.8, 0.55, 1]][i % 5]
              B.add.emit({ x: p.x + rnd(-4, 4), y: p.y + rnd(3, 5), z: p.z + rnd(-4, 4), vx: rnd(-2, 2), vy: rnd(0, 3), vz: rnd(-2, 2), color: col, s: rnd(0.1, 0.15), life: rnd(1.4, 2.4), g: -3, drag: 1 })
            }
          }, k * 200)
      }
    }
    model.ev.length = 0
  }

  function updateTag(realGap, show) {
    if (!host || !show) {
      if (tag.style.display !== 'none') tag.style.display = 'none'
      return
    }
    const m = Math.max(1, Math.round(Math.abs(realGap)))
    const ahead = realGap > 0 // 目标车在前 = 你落后
    const text = ahead ? `▲ 落后目标车 -${m}m` : `▼ 领先目标车 +${m}m`
    if (text !== tagText) {
      tag.textContent = text
      tag.style.background = ahead ? 'rgba(232,52,72,.88)' : 'rgba(34,170,110,.9)'
      tagText = text
    }
    tag.style.display = 'block'
    const w = tag.offsetWidth || 140
    const p = toScreen(T, camera, tmp.copy(rival.kart.position).setY(rival.kart.position.y + 0.6), stage.w, stage.h)
    // 在镜头后面时投影是反的：横向按目标车在哪一侧决定
    let x = p[2] ? p[0] : stage.w / 2 + (lane > 0 ? -1 : 1) * stage.w * 0.2
    x = clamp(x - w / 2, 10, stage.w - w - 10)
    // 目标车在前：浮在远处地平线附近；在后：贴画面底边（不压在自己的车上）
    const y = ahead ? Math.max(54, Math.min(stage.h * 0.3, p[1] - 30)) : stage.h - 40
    tag.style.transform = `translate(${x | 0}px,${y | 0}px)`
  }

  let alive = true
  const mtx = new T.Matrix4()
  const ghostObj = new T.Object3D()
  ghostObj.rotation.order = 'YXZ'
  const ghostCol = new T.Color()
  // 目标车包围盒的检查点（车身坐标）：四角、尾翼两端、车顶标签左右上角
  const RIVAL_BOX = [[0.75, 0.05, 1.5], [-0.75, 0.05, 1.5], [0.75, 0.05, -1.2], [-0.75, 0.05, -1.2], [0.5, 0.95, -1.1], [-0.5, 0.95, -1.1], [0.75, 1.8, -0.2], [-0.75, 1.8, -0.2]]
  let waveT = -9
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
      consume()
      const P = ctx.player()
      // 学生的车
      const u = place(me, model.dist, lane)
      const fA = frame(u)
      const tx0 = fA.tx
      const tz0 = fA.tz
      const fB = frame(u + 0.012)
      const turn = Math.atan2(tx0 * fB.tz - tz0 * fB.tx, tx0 * fB.tx + tz0 * fB.tz)
      place(me, model.dist, lane)
      steer = approach(steer, clamp(-turn * 6, -1, 1), 6, dt)
      const v = model.v
      wheelA += (v / 0.22) * dt
      for (const w of me.wheels) w.rotation.x = w.userData.left ? -wheelA : wheelA
      for (const st of me.steers) st.rotation.y = st.userData.base + steer * 0.45
      me.sw.rotation.z = -steer * 1.4
      const sk = model.speedK
      const vib = sk > 0.9 ? Math.sin(model.t * 60) * 0.012 * sk : 0
      me.body.position.y = model.susp.x * 0.02 + vib
      // 弯道里车身向外侧一点点侧倾，打滑时晃一下
      me.body.rotation.z = steer * 0.07 + Math.sin(model.wob.x * 3) * 0.06 * Math.min(1, Math.abs(model.wob.x))
      me.body.rotation.x = -(model.boost > 0 ? 0.04 : 0)
      me.kart.rotation.y += model.wob.x * 0.12
      me.driver.setFace(model.cheer > 0 ? 'happy' : model.wob.x > 0.3 ? 'hurt' : sk > 1 ? 'focus' : 'idle')
      me.driver.apply({ t: model.t, sit: 1, steer, lean: sk * 0.12 + (model.boost > 0 ? 0.15 : 0), cheer: model.cheer, slash: -1 }, dt)
      // 车手身体跟着弯道往内侧压
      me.driver.root.rotation.z = -steer * 0.06
      me.plate.set(P.name, model.tier)
      me.plate.pulse(model.tier ? Math.abs(Math.sin(model.t * 6)) : 0)
      // 尾焰锥：平时蓝色，连击高 / 冲刺变金色并拉长
      const gold = model.boost > 0 || model.tier >= 2
      const flick = 0.85 + Math.sin(model.t * 47) * 0.1 + Math.sin(model.t * 31) * 0.08
      const len = v > 0.3 ? (0.45 + sk * 0.5 + (model.boost > 0 ? 1.1 : 0) + (model.tier >= 2 ? 0.4 : 0)) * flick : 0
      for (const f of me.flames) {
        f.fo.material.color.setHex(gold ? 0xffa526 : 0x4aa8ff)
        f.fi.material.color.setHex(gold ? 0xfff2b0 : 0xe8f6ff)
        f.fo.material.opacity = approach(f.fo.material.opacity, len > 0 ? 0.85 : 0, 10, dt)
        f.fi.material.opacity = f.fo.material.opacity
        f.fo.scale.set(1 + len * 0.3, 1 + len * 0.3, Math.max(0.01, len))
        f.fi.scale.set(0.55, 0.55, Math.max(0.01, len * 0.6))
      }
      for (const tl of me.tails) tl.material.opacity = 0.45 + (model.wob.x > 0.2 ? 0.4 : 0)
      if (v > 0.5 && Math.random() < sk * 0.5 + (model.boost > 0 ? 1 : 0)) {
        for (const p of me.pipes) {
          p.getWorldPosition(tmp)
          const yaw = me.kart.rotation.y
          const bx = -Math.sin(yaw)
          const bz = -Math.cos(yaw)
          B.add.emit({ x: tmp.x + bx * 0.5, y: tmp.y, z: tmp.z + bz * 0.5, vx: bx * rnd(1.5, 3) + rnd(-0.2, 0.2), vy: rnd(0, 0.4), vz: bz * rnd(1.5, 3) + rnd(-0.2, 0.2), color: gold ? [1, 0.7, 0.2] : [0.35, 0.65, 1], s: gold ? 0.18 : 0.12, life: 0.3, g: 0, drag: 3 })
        }
      }
      // 速度风线
      if (sk > 1.05 || model.boost > 0) {
        const yaw = me.kart.rotation.y
        const fx = Math.sin(yaw)
        const fz = Math.cos(yaw)
        for (let i = 0; i < 2; i++) {
          const side = Math.random() < 0.5 ? -1 : 1
          const lat = side * rnd(1.4, 3)
          streaks.emit(me.kart.position.x + fz * lat + fx * rnd(2, 6), me.kart.position.y + rnd(0.3, 2), me.kart.position.z - fx * lat + fz * rnd(2, 6), yaw, rnd(1, 2.2), 0.25)
        }
      }
      streaks.update(dt, -Math.sin(me.kart.rotation.y) * v * 2.2, -Math.cos(me.kart.rotation.y) * v * 2.2)
      // 残影
      history.unshift({ x: me.kart.position.x, y: me.kart.position.y, z: me.kart.position.z, r: me.kart.rotation.y, p: me.kart.rotation.x, b: me.kart.rotation.z })
      if (history.length > 16) history.pop()
      for (let i = 0; i < 4; i++) {
        const h = history[(i + 1) * 3]
        if (!h || model.boost <= 0) ghostA[i] = approach(ghostA[i], 0, 10, dt)
        else ghostA[i] = 0.26 * (1 - i / 4)
        if (h && ghostA[i] > 0.005) {
          ghostObj.position.set(h.x, h.y + 0.4, h.z)
          ghostObj.rotation.set(h.p, h.r, h.b, 'YXZ')
          ghostObj.updateMatrix()
          ghostIM.setMatrixAt(i, ghostObj.matrix)
        } else ghostIM.setMatrixAt(i, zero)
        ghostIM.setColorAt(i, ghostCol.setRGB(0.4 * ghostA[i] * 3.8, 0.8 * ghostA[i] * 3.8, ghostA[i] * 3.8))
      }
      ghostIM.count = ghostA.some(a => a > 0.005) ? 4 : 0
      ghostIM.instanceMatrix.needsUpdate = true
      if (ghostIM.instanceColor) ghostIM.instanceColor.needsUpdate = true
      // 目标车：相邻车道，前后位置 = 你的进度和目标进度之差折成的路程
      const perProg = (BASE_V * 60 * (s.len || 1)) / (s.target || 60)
      const realGap = -model.lead * perProg
      const gap = clamp(realGap, -24, 40)
      place(rival, model.dist + gap, -lane)
      for (const w of rival.wheels) w.rotation.x = (w.userData.left ? -wheelA : wheelA) * 0.95
      for (const st of rival.steers) st.rotation.y = st.userData.base + steer * 0.36
      rival.driver.apply({ t: model.t + 1, sit: 1, steer: steer * 0.8, lean: 0.1, slash: -1 }, dt)
      rival.sw.rotation.z = -steer * 1.1
      rival.plate.set('目标车', 0)
      const racing = s.running || s.ended
      rival.kart.visible = racing
      for (const f of rival.flames) {
        f.fo.material.opacity = racing ? 0.7 : 0
        f.fo.scale.set(1.1, 1.1, 0.6 * (0.85 + Math.sin(model.t * 40) * 0.1))
      }
      {
        shadows[0].position.set(me.kart.position.x, me.kart.position.y + 0.04, me.kart.position.z)
        shadows[0].rotation.z = -me.kart.rotation.y
        shadows[1].position.set(rival.kart.position.x, rival.kart.position.y + 0.04, rival.kart.position.z)
        shadows[1].rotation.z = -rival.kart.rotation.y
        shadows[1].visible = rival.kart.visible
      }
      // 超车 / 被超时镜头往目标车那边甩一下
      const close = racing && Math.abs(realGap) < 4 ? 1 - Math.abs(realGap) / 4 : 0
      sweep = approach(sweep, close, 3, dt)
      // 拱门
      for (let i = 0; i < 4; i++) {
        const a = arches[i]
        a.flash = Math.max(0, a.flash - dt * 0.8)
        const passed = model.passed > i
        let d
        if (passed) d = a.at
        else d = model.dist + archDist(i, s)
        if (!passed) a.at = d
        a.g.visible = racing && (passed ? model.dist - a.at < 40 : archDist(i, s) < 69)
        if (a.g.visible) {
          const f = frame(d / LEN)
          a.g.position.set(f.x, f.y - 0.2, f.z)
          a.g.rotation.y = Math.atan2(f.tx, f.tz)
          a.glow.material.opacity = (passed ? 0.35 : 0) + a.flash * 0.6
        }
      }
      // 观众：平时随连击档位蹦；连击每满 10 个从左到右掀起一次人浪（跳起 + 举手）
      const cheer = model.crowd
      const wx = -5.5 + (model.t - waveT) * 9
      for (const S of stands) {
        // 雾里看不清的远处看台整座不画（省三角形）
        S.stand.visible = S.stand.position.distanceToSquared(camera.position) < 52 * 52
        if (!S.stand.visible) continue
        const { people, bodies, heads, arms } = S
        for (let i = 0; i < people.length; i++) {
          const c = people[i]
          const dx = Math.abs(c.x - wx)
          const w = dx < 1.4 ? 1 - dx / 1.4 : 0
          let hop = cheer > 0.05 ? Math.max(0, Math.sin(model.t * c.sp + c.ph)) * 0.4 * cheer : Math.sin(model.t * 2 + c.ph) * 0.02
          hop = Math.max(hop, w * 0.55)
          const arm = Math.max(w, cheer > 0.6 ? 0.6 + Math.sin(model.t * c.sp + c.ph) * 0.4 : 0)
          mtx.makeTranslation(c.x, c.y + hop, c.z)
          bodies.setMatrixAt(i, mtx)
          if (arm > 0.02) {
            mtx.makeScale(1, arm, 1).setPosition(c.x, c.y + hop, c.z)
            arms.setMatrixAt(i, mtx)
          } else arms.setMatrixAt(i, zero)
          mtx.makeTranslation(c.x, c.y + 0.58 + hop, c.z)
          heads.setMatrixAt(i, mtx)
        }
        bodies.instanceMatrix.needsUpdate = true
        heads.instanceMatrix.needsUpdate = true
        arms.instanceMatrix.needsUpdate = true
        // 没人举手时手臂整批不画
        arms.count = cheer > 0.6 || Math.abs(model.t - waveT) < 1.6 ? people.length : 0
        if (cheer > 0.5 && Math.random() < 0.15) {
          S.stand.localToWorld(tmp.set(rnd(-4, 4), 2.6, rnd(1, 3)))
          B.add.emit({ x: tmp.x, y: tmp.y, z: tmp.z, vx: rnd(-1, 1), vy: rnd(1.5, 3), vz: rnd(-1, 1), color: [[1, 0.82, 0.3], [1, 0.45, 0.62], [0.45, 0.8, 1]][(Math.random() * 3) | 0], s: 0.1, life: 1.2, g: -4, drag: 1 })
        }
      }
      // 氛围：晴空 → 晴空 → 落日 → 霓虹夜赛
      const k = model.win ? 4 : clamp(model.prog * 4 - 0.6, 0, 3)
      const c = paletteAt(PAL, k)
      applyAtmos(B, c)
      groundM.color.setRGB(c.ground[0], c.ground[1], c.ground[2])
      neonM.opacity = c.neon * (0.75 + Math.sin(model.t * 3) * 0.1)
      for (const m of neonMeshes) m.visible = c.neon > 0.02
      lampM.color.setRGB(lerp(0.35, 1, c.lamp), lerp(0.35, 0.9, c.lamp), lerp(0.35, 0.6, c.lamp))
      lampGlow.material.opacity = c.lamp * 0.6
      lampGlow.visible = c.lamp > 0.02
      // MatCap 不吃灯光：按这一关的阳光颜色 / 强度整体染色（落日偏橙、夜赛压暗）
      K3.setTint(0.35 + c.sc[0] * c.si * 0.6, 0.35 + c.sc[1] * c.si * 0.6, 0.35 + c.sc[2] * c.si * 0.6)
      const kp = me.kart.position
      const yaw = me.kart.rotation.y
      const fx = Math.sin(yaw)
      const fz = Math.cos(yaw)
      B.sun.position.set(kp.x - fx * 8 + fz * 6, kp.y + 16, kp.z - fz * 8 - fx * 6)
      B.sun.target.position.copy(kp)
      B.rim.position.set(kp.x + fx * 10, kp.y + 5, kp.z + fz * 10)
      B.rim.target.position.copy(kp)

      // 镜头：车后上方追尾；跟的是「相对车的偏移」，车再快也不会被甩开
      const back = 5.2 - sk * 0.4 - (model.boost > 0 ? 0.5 : 0)
      const lat = steer * 0.4 - sweep * 1.4 // 超车时往目标车一侧（左边车道）甩
      // 镜头朝向单独平滑跟随车头：车越快跟得越紧，急弯高速时也不会甩到车侧面去
      if (!camInit) camYaw = yaw
      let dy = yaw - camYaw
      while (dy > Math.PI) dy -= TAU
      while (dy < -Math.PI) dy += TAU
      camYaw += dy * (1 - Math.exp(-dt * (6 + v * 0.45)))
      const cx = Math.sin(camYaw)
      const cz = Math.cos(camYaw)
      const want = tmp.set(-cx * back + cz * lat, 2.1 - sk * 0.15 + sweep * 0.25, -cz * back - cx * lat)
      if (!camInit) {
        camPos.copy(want)
        camInit = true
      }
      camPos.lerp(want, 1 - Math.exp(-dt * 10))
      const look = lookTmp.set(cx * 3.5 - cz * sweep * 0.6, 0.75 + me.kart.rotation.x * -2, cz * 3.5 + cx * sweep * 0.6)
      camLook.lerp(look, 1 - Math.exp(-dt * 8))
      shake = Math.max(0, shake - dt * 0.5)
      camera.position.copy(camPos).add(kp)
      const shk = shake + (sk > 1.2 ? 0.01 * sk : 0)
      if (shk > 0) camera.position.add(tmp.set(rnd(-1, 1) * shk, rnd(-1, 1) * shk, rnd(-1, 1) * shk))
      camera.lookAt(lookTmp.copy(camLook).add(kp))
      fovKick = approach(fovKick, 0, 2.5, dt)
      const fov = 54 + sk * 5 + fovKick
      if (Math.abs(camera.fov - fov) > 0.01) {
        camera.fov = fov
        camera.updateProjectionMatrix()
      }
      B.sky.position.copy(camera.position)
      // 目标车：车身四角、轮子、车顶标签有任何一点会被画面边缘裁到（或在镜头后面 / 远在雾里），就整车连标签一起藏起来，
      // 改在画面边缘显示完整的「领先 / 落后目标车 Xm」浮标
      camera.updateMatrixWorld()
      rival.kart.updateMatrixWorld()
      let off = realGap > 30
      for (const c of RIVAL_BOX) {
        if (off) break
        tmp.set(c[0], c[1], c[2]).applyMatrix4(rival.kart.matrixWorld).project(camera)
        const sx = ((tmp.x + 1) / 2) * stage.w
        const sy = ((1 - tmp.y) / 2) * stage.h
        if (tmp.z >= 1 || tmp.z <= -1 || sx < 6 || sx > stage.w - 6 || sy < 4 || sy > stage.h - 4) off = true
      }
      rival.kart.visible = racing && !off
      shadows[1].visible = rival.kart.visible
      syncWheels()
      updateTag(realGap, racing && off && !model.win && Math.abs(realGap) >= 1)
      B.add.update(dt)
      B.norm.update(dt)
    },
    dispose() {
      alive = false
      tag.remove()
      K3.dispose()
      me.livery.dispose()
      rival.livery.dispose()
    }
  }
}
