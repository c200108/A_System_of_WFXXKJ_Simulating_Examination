/**
 * 学生角色工厂（v3 雕塑版）：不再用球、方块、圆柱硬拼，所有部件都用 sculpt.js 雕出来。
 *
 *   躯干、四肢（带收腰关节）、头、头盔、帽子：旋转曲面 lathe
 *   刘海、胸甲、肩甲、宽剑、护手、星星：倒角挤出 extrude
 *   马尾、长发、围巾飘带、羽饰：管道 tube / 每帧更新的 dynTube
 *   披风：细分面片，每帧按风和速度做顶点飘动
 *   材质：三阶卡通渐变（MeshToonMaterial + 4 级 gradientMap），背侧轮廓光由场景三点布光提供
 *
 *   root（站位、朝向）
 *    └ body（起伏、挤压回弹、翻滚、侧倾）
 *       ├ hips ─ legL ─ kneeL ─ 靴   / legR ─ kneeR ─ 靴
 *       └ torso
 *          ├ 背包 / 披风 / 围巾
 *          ├ neck ─ head（表情贴图、头发、刘海、马尾、帽子 / 头盔）
 *          ├ armL ─ foreL ─ 手
 *          └ armR ─ foreR ─ 手 ─ 武器（tool，tip 是刃尖，用来画刀光）
 *
 * role：runner 古迹奔跑、racer 赛车、hero 勇者；gender：boy / girl / bear（不选 = 默认探险家）
 * 旧接口全部保留：root / body / torso / head / handR / tool / plate / materials / setFace / flash / apply
 */
import { computePose } from './pose'
import { createNameplate } from './stage'
import { lathe as latheFull, extrude, tube, dynTube } from './sculpt'

// 细节档：o.lod < 1 时（赛车手缩小坐在车里）旋转曲面的圆周段数、轮廓段数按比例减少
let LOD = 1
function lathe(T, pts, op = {}) {
  if (LOD >= 1) return latheFull(T, pts, op)
  return latheFull(T, pts, Object.assign({}, op, {
    segs: Math.max(5, Math.round((op.segs || 14) * LOD)),
    div: Math.max(3, Math.round((op.div || Math.max(5, Math.round(pts.length * 1.8))) * LOD))
  }))
}

const SKIN = 0xffdcc2
const HAIR_BOY = 0x3b2a22
const HAIR_GIRL = 0x6a3a26

export function normGender(g) {
  if (g === '男' || g === 'boy' || g === 'm') return 'boy'
  if (g === '女' || g === 'girl' || g === 'f') return 'girl'
  return 'bear'
}

// 4 级卡通明暗（RGBA DataTexture，WebGL 1 也能用）
function toonRamp(T) {
  const d = new Uint8Array([70, 70, 70, 255, 150, 150, 150, 255, 215, 215, 215, 255, 255, 255, 255, 255])
  const t = new T.DataTexture(d, 4, 1, T.RGBAFormat)
  t.minFilter = t.magFilter = T.NearestFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}

export function makeAvatar(T, o) {
  LOD = o.lod || 1
  const role = o.role === 'hiker' ? 'runner' : o.role || 'runner'
  const gender = normGender(o.gender)
  const girl = gender === 'girl'
  const boy = gender === 'boy'
  const explorer = gender === 'bear'
  const pal = o.palette
  const high = !!o.high
  const ramp = toonRamp(T)
  const geos = []
  const G = g => {
    geos.push(g)
    return g
  }
  const toon = (c, extra) => new T.MeshToonMaterial(Object.assign({ color: c, gradientMap: ramp }, extra || {}))
  const col = a => new T.Color(a[0], a[1], a[2])
  const M = {
    skin: toon(SKIN),
    main: toon(col(pal.main)),
    dark: toon(col(pal.dark)),
    alt: toon(col(pal.alt)),
    pants: toon(role === 'hero' ? 0x2c3346 : explorer ? 0x6b5a3e : 0x34405a),
    boot: toon(0x4a3428),
    hair: toon(girl ? HAIR_GIRL : HAIR_BOY),
    // 白衣、卡其帽压低一档亮度（MatCap 下不再发白过曝）
    white: toon(0xe2dccf),
    khaki: toon(0xb89a63),
    metal: new T.MeshPhongMaterial({ color: 0xd4dbe6, shininess: 90, specular: 0xbbbbbb }),
    gold: new T.MeshPhongMaterial({ color: 0xffc83d, shininess: 80, specular: 0xffe7a0, emissive: 0x3a2400 }),
    glow: new T.MeshBasicMaterial({ color: role === 'hero' && girl ? 0xff9ad8 : 0x8fe9ff }),
    visor: new T.MeshPhongMaterial({ color: 0x1d2a44, shininess: 120, specular: 0xffffff, transparent: true, opacity: 0.6 })
  }
  const mesh = (geo, mat) => {
    const m = new T.Mesh(geo, mat)
    if (high) m.castShadow = true
    return m
  }
  const grp = (x, y, z) => {
    const g = new T.Group()
    g.position.set(x || 0, y || 0, z || 0)
    return g
  }

  const root = new T.Group()
  const body = grp()
  root.add(body)
  const hips = grp(0, 0.36, 0)
  body.add(hips)

  // ---------- 腿：圆润大腿 → 收腰膝盖 → 小腿 → 翘头靴 ----------
  const thighG = G(lathe(T, [[0.03, -0.19], [0.048, -0.17], [0.058, -0.12], [0.066, -0.05], [0.062, -0.005], [0.02, 0.03]], { segs: 10 }))
  const shinG = G(lathe(T, [[0.044, -0.17], [0.05, -0.13], [0.057, -0.07], [0.05, -0.015], [0.036, 0.012]], { segs: 10 }))
  const bootG = G(lathe(T, [[0.001, -0.065], [0.06, -0.06], [0.068, -0.03], [0.06, 0.0], [0.045, 0.02], [0.001, 0.03]], { segs: 10, sz: 1.55 }))
  bootG.translate(0, 0, 0.03)
  function leg(side) {
    const l = grp(side * 0.075, 0, 0)
    l.add(mesh(thighG, role === 'racer' ? M.main : M.pants))
    const k = grp(0, -0.18, 0)
    l.add(k)
    k.add(mesh(shinG, role === 'racer' ? M.main : M.pants))
    const f = mesh(bootG, role === 'hero' && boy ? M.metal : M.boot)
    f.position.y = -0.17
    k.add(f)
    hips.add(l)
    return [l, k]
  }
  const [legL, kneeL] = leg(1)
  const [legR, kneeR] = leg(-1)

  // ---------- 躯干：上宽下收的椭圆截面 ----------
  const torso = grp(0, 0.0, 0)
  hips.add(torso)
  const topMat = role === 'hero' && boy ? M.dark : role === 'hero' && girl ? M.main : explorer && role !== 'racer' ? M.khaki : M.main
  const torsoG = G(lathe(T, [[0.001, -0.04], [0.12, -0.02], [0.148, 0.05], [0.16, 0.16], [0.15, 0.26], [0.115, 0.32], [0.05, 0.345], [0.001, 0.35]], { segs: 14, sz: 0.82 }))
  torso.add(mesh(torsoG, topMat))
  // 腰带
  const belt = mesh(G(lathe(T, [[0.152, 0.0], [0.158, 0.02], [0.158, 0.045], [0.15, 0.06]], { segs: 14, sz: 0.84 })), explorer ? M.boot : M.dark)
  torso.add(belt)
  const buckle = mesh(G(extrude(T, sh => {
    sh.moveTo(-0.035, -0.025); sh.lineTo(0.035, -0.025); sh.lineTo(0.035, 0.025); sh.lineTo(-0.035, 0.025); sh.lineTo(-0.035, -0.025)
  }, { depth: 0.01, bevel: 0.006 })), M.gold)
  buckle.position.set(0, 0.03, 0.13)
  torso.add(buckle)

  // 赛车服胸前拉链条、跑者背心、探险家马甲
  if (role === 'racer') {
    const stripe = mesh(G(extrude(T, sh => {
      sh.moveTo(-0.03, 0); sh.lineTo(0.03, 0); sh.lineTo(0.05, 0.28); sh.lineTo(-0.05, 0.28); sh.lineTo(-0.03, 0)
    }, { depth: 0.01, bevel: 0.004 })), M.white)
    stripe.position.set(0, 0.17, 0.125)
    stripe.rotation.x = -0.08
    torso.add(stripe)
  }
  if (role === 'runner' || (role === 'hero' && explorer)) {
    // 马甲：前开襟的旋转曲面壳（phi 留出前胸）
    const vest = mesh(G(lathe(T, [[0.155, 0.03], [0.168, 0.12], [0.162, 0.24], [0.125, 0.31]], { segs: 14, sz: 0.86, phiStart: 0.55, phiLength: Math.PI * 2 - 1.1 })), explorer ? M.alt : girl ? M.alt : M.dark)
    vest.material = vest.material.clone()
    vest.material.side = T.DoubleSide
    torso.add(vest)
  }

  // ---------- 骑士胸甲 / 法师战袍 ----------
  let pauldrons = []
  if (role === 'hero' && boy) {
    // 胸甲：前半圈更大的旋转曲面壳 + 中线倒角挤出的护心棱
    const plate = mesh(G(lathe(T, [[0.15, 0.02], [0.17, 0.1], [0.178, 0.2], [0.16, 0.29], [0.12, 0.33]], { segs: 12, sz: 0.88, phiStart: -1.3, phiLength: 2.6 })), M.metal)
    plate.material = plate.material.clone()
    plate.material.side = T.DoubleSide
    torso.add(plate)
    const ridge = mesh(G(extrude(T, sh => {
      sh.moveTo(0, -0.12); sh.quadraticCurveTo(0.035, 0, 0.022, 0.12); sh.lineTo(-0.022, 0.12); sh.quadraticCurveTo(-0.035, 0, 0, -0.12)
    }, { depth: 0.012, bevel: 0.008 })), M.gold)
    ridge.position.set(0, 0.18, 0.15)
    ridge.rotation.x = -0.12
    torso.add(ridge)
    // 层叠肩甲：两层弧形壳
    for (const s of [1, -1]) {
      const pg = grp(s * 0.17, 0.3, 0)
      for (let k = 0; k < 2; k++) {
        const sh = mesh(G(lathe(T, [[0.001, 0.07], [0.06, 0.06], [0.095, 0.03], [0.105, -0.01]], { segs: 12, sz: 0.9 })), k ? M.main : M.metal)
        sh.position.y = -k * 0.04
        sh.scale.setScalar(1 - k * 0.12)
        pg.add(sh)
      }
      pg.rotation.z = -s * 0.35
      torso.add(pg)
      pauldrons.push(pg)
    }
  } else if (role === 'hero' && girl) {
    // 修身战袍：从腰向下张开的裙摆（旋转曲面）+ 金边
    const skirt = mesh(G(lathe(T, [[0.27, -0.27], [0.25, -0.2], [0.2, -0.1], [0.16, 0.0], [0.152, 0.04]], { segs: 16, sz: 0.9 })), M.main)
    skirt.material = skirt.material.clone()
    skirt.material.side = T.DoubleSide
    torso.add(skirt)
    const hem = mesh(G(lathe(T, [[0.272, -0.285], [0.278, -0.27], [0.27, -0.255]], { segs: 16, sz: 0.9 })), M.gold)
    torso.add(hem)
    const collar = mesh(G(lathe(T, [[0.1, 0.3], [0.13, 0.33], [0.1, 0.355]], { segs: 12, sz: 0.9 })), M.gold)
    torso.add(collar)
  }

  // ---------- 背后：背包 / 披风 / 围巾飘带 ----------
  let cape = null
  let capeBase = null
  let pack = null
  let scarf = null
  if (role === 'hero' && !explorer) {
    // 披风：细分面片，每帧顶点飘动
    const cg = G(new T.PlaneGeometry(0.36, 0.56, 4, 8))
    cg.translate(0, -0.28, 0)
    capeBase = Float32Array.from(cg.attributes.position.array)
    const cm = toon(col(girl ? pal.alt : pal.main), { side: T.DoubleSide })
    cape = mesh(cg, cm)
    cape.userData.live = true
    cape.position.set(0, 0.31, -0.135)
    torso.add(cape)
  }
  if (role === 'runner' || (role === 'hero' && explorer)) {
    pack = grp(0, 0.17, -0.14)
    const bag = mesh(G(lathe(T, [[0.001, -0.11], [0.08, -0.1], [0.1, -0.03], [0.095, 0.07], [0.06, 0.11], [0.001, 0.12]], { segs: 10, sz: 0.55 })), explorer ? M.boot : M.dark)
    pack.add(bag)
    const flap = mesh(G(lathe(T, [[0.001, 0.05], [0.08, 0.06], [0.1, 0.1], [0.07, 0.125], [0.001, 0.13]], { segs: 10, sz: 0.6 })), explorer ? M.khaki : M.alt)
    pack.add(flap)
    torso.add(pack)
  }
  if (role === 'runner' && boy) {
    scarf = dynTube(T, 7, t => 0.03 * (1 - t * 0.6), 5)
    geos.push(scarf.geo)
    const sm = mesh(scarf.geo, toon(col(pal.alt), { side: T.DoubleSide }))
    sm.userData.live = true
    sm.position.set(0, 0.32, -0.1)
    torso.add(sm)
    const ring = mesh(G(lathe(T, [[0.1, 0.3], [0.125, 0.32], [0.12, 0.35], [0.095, 0.36]], { segs: 12 })), M.alt)
    torso.add(ring)
  }

  // ---------- 手臂：圆肩 → 收腰手肘 → 前臂 → 拳套 ----------
  const upG = G(lathe(T, [[0.036, -0.16], [0.044, -0.12], [0.05, -0.05], [0.05, 0.0], [0.03, 0.035], [0.001, 0.045]], { segs: 10 }))
  const loG = G(lathe(T, [[0.034, -0.15], [0.042, -0.1], [0.046, -0.04], [0.04, 0.0], [0.03, 0.015]], { segs: 10 }))
  const handG = G(lathe(T, [[0.001, -0.055], [0.038, -0.045], [0.05, -0.015], [0.046, 0.02], [0.001, 0.035]], { segs: 10, sx: 1.05, sz: 0.8 }))
  const gloveMat = role === 'racer' ? M.dark : role === 'hero' && boy ? M.metal : M.skin
  function arm(side) {
    const a = grp(side * 0.175, 0.29, 0)
    a.add(mesh(upG, role === 'hero' && boy ? M.dark : role === 'runner' && !explorer ? M.skin : topMat))
    const f = grp(0, -0.15, 0)
    a.add(f)
    f.add(mesh(loG, role === 'hero' && boy ? M.metal : role === 'runner' && !explorer ? M.skin : topMat))
    const h = mesh(handG, gloveMat)
    h.position.y = -0.16
    f.add(h)
    const hand = grp(0, -0.165, 0)
    f.add(hand)
    torso.add(a)
    return [a, f, hand]
  }
  const [armL, foreL] = arm(1)
  const [armR, foreR, handR] = arm(-1)

  // ---------- 武器 ----------
  let tool = null
  let tip = null
  let crystal = null
  if (role === 'hero') {
    tool = grp()
    tool.rotation.x = -Math.PI / 2 + 0.2
    tip = grp(0, girl ? 0.7 : 0.72, 0)
    tool.add(tip)
    if (boy || explorer) {
      // 倒角宽剑：剑身微弧、剑尖收窄，刃面贴发光符文
      const L = explorer ? 0.5 : 0.62
      const W = explorer ? 0.045 : 0.06
      const bladeG = G(extrude(T, sh => {
        sh.moveTo(-W, 0)
        sh.lineTo(-W * 1.05, L * 0.7)
        sh.quadraticCurveTo(-W * 0.9, L * 0.9, 0, L)
        sh.quadraticCurveTo(W * 0.9, L * 0.9, W * 1.05, L * 0.7)
        sh.lineTo(W, 0)
        sh.lineTo(-W, 0)
      }, { depth: 0.012, bevel: 0.01, keepY: true }))
      const bladeM = new T.MeshPhongMaterial({ color: 0xe8f2ff, shininess: 120, specular: 0xffffff, emissive: 0x1a3a4a })
      const blade = mesh(bladeG, bladeM)
      blade.position.y = 0.08
      tool.add(blade)
      const rune = new T.Mesh(G(new T.PlaneGeometry(W * 0.9, L * 0.6)), M.glow)
      rune.position.set(0, 0.08 + L * 0.42, 0.02)
      tool.add(rune)
      const rune2 = rune.clone()
      rune2.position.z = -0.02
      rune2.rotation.y = Math.PI
      tool.add(rune2)
      const guard = mesh(G(extrude(T, sh => {
        sh.moveTo(-0.13, 0); sh.quadraticCurveTo(-0.15, 0.04, -0.1, 0.035); sh.lineTo(0.1, 0.035)
        sh.quadraticCurveTo(0.15, 0.04, 0.13, 0); sh.quadraticCurveTo(0, -0.03, -0.13, 0)
      }, { depth: 0.03, bevel: 0.008 })), M.gold)
      guard.position.y = 0.07
      tool.add(guard)
      tool.add(mesh(G(lathe(T, [[0.018, -0.07], [0.022, -0.03], [0.02, 0.03], [0.018, 0.06]], { segs: 8 })), M.dark))
      const pom = mesh(G(lathe(T, [[0.001, -0.11], [0.03, -0.095], [0.03, -0.075], [0.001, -0.06]], { segs: 8 })), M.gold)
      tool.add(pom)
    } else {
      // 星光法杖剑：螺旋管道杖身 + 倒角星 + 悬浮自转水晶
      const shaft = mesh(G(tube(T, [[0, -0.1, 0], [0.01, 0.15, 0], [-0.01, 0.35, 0], [0, 0.55, 0]], t => 0.02 - t * 0.006, { seg: 10, radial: 6 })), M.white)
      tool.add(shaft)
      const spiral = []
      for (let i = 0; i <= 14; i++) spiral.push([Math.cos(i * 1.2) * 0.026, -0.05 + i * 0.04, Math.sin(i * 1.2) * 0.026])
      tool.add(mesh(G(tube(T, spiral, 0.007, { seg: 30, radial: 4 })), M.gold))
      const starG = G(extrude(T, sh => {
        for (let i = 0; i < 10; i++) {
          const a = Math.PI / 2 + (i * Math.PI) / 5
          const r = i % 2 ? 0.045 : 0.11
          if (i) sh.lineTo(Math.cos(a) * r, Math.sin(a) * r)
          else sh.moveTo(Math.cos(a) * r, Math.sin(a) * r)
        }
      }, { depth: 0.025, bevel: 0.012 }))
      const st = mesh(starG, M.gold)
      st.position.y = 0.6
      tool.add(st)
      crystal = mesh(G(new T.OctahedronGeometry(0.05, 0)), M.glow)
      crystal.userData.live = true
      crystal.scale.set(0.8, 1.4, 0.8)
      crystal.position.y = 0.76
      tool.add(crystal)
    }
    handR.add(tool)
  }

  // ---------- 头 ----------
  const neck = grp(0, 0.33, 0)
  torso.add(neck)
  neck.add(mesh(G(lathe(T, [[0.045, -0.01], [0.05, 0.03], [0.045, 0.07]], { segs: 8 })), M.skin))
  const head = grp(0, 0.19, 0)
  neck.add(head)
  // 头型：下巴微收的蛋形
  head.add(mesh(G(lathe(T, [[0.001, -0.19], [0.1, -0.175], [0.18, -0.11], [0.212, -0.02], [0.212, 0.06], [0.18, 0.15], [0.1, 0.205], [0.001, 0.215]], { segs: 18 })), M.skin))
  const faceMat = new T.MeshBasicMaterial({ map: o.faces.idle, transparent: true, depthWrite: false })
  const faceG = G(new T.SphereGeometry(0.216, 16, 10, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.6, 1.2))
  const face = new T.Mesh(faceG, faceMat)
  face.renderOrder = 6
  head.add(face)
  // 耳朵
  const earG = G(lathe(T, [[0.001, -0.04], [0.035, -0.03], [0.04, 0.0], [0.03, 0.03], [0.001, 0.04]], { segs: 8, sz: 0.5 }))
  for (const s of [1, -1]) {
    const e = mesh(earG, M.skin)
    e.position.set(s * 0.205, -0.01, -0.01)
    e.rotation.y = s * 0.3
    head.add(e)
  }

  const hasHelmet = role === 'racer' || (role === 'hero' && boy)
  // 头发：后脑勺发壳（前方留出脸）+ 倒角挤出的层次刘海
  if (!hasHelmet || girl) {
    const capG = G(lathe(T, [[0.17, -0.16], [0.215, -0.06], [0.228, 0.05], [0.2, 0.16], [0.12, 0.225], [0.001, 0.238]], { segs: 18, phiStart: 0.75, phiLength: Math.PI * 2 - 1.5 }))
    const capM = M.hair.clone()
    capM.side = T.DoubleSide
    const cap = mesh(capG, capM)
    if (!(role === 'runner' && explorer)) head.add(cap)
    // 刘海：3~5 片叶形倒角挤出，沿额头排开
    const tuftG = G(extrude(T, sh => {
      sh.moveTo(-0.05, 0.06)
      sh.quadraticCurveTo(0.0, 0.08, 0.05, 0.06)
      sh.quadraticCurveTo(0.03, -0.03, 0.0, -0.08)
      sh.quadraticCurveTo(-0.025, -0.02, -0.05, 0.06)
    }, { depth: 0.02, bevel: 0.012 }))
    const n = girl ? 5 : boy ? 4 : 3
    if (!(role === 'runner' && explorer) && !(role === 'hero' && explorer))
      for (let i = 0; i < n; i++) {
        const a = (i - (n - 1) / 2) * (girl ? 0.34 : 0.4)
        const t2 = mesh(tuftG, M.hair)
        t2.position.set(Math.sin(a) * 0.2, 0.12 - Math.abs(a) * 0.06, Math.cos(a) * 0.2)
        t2.rotation.set(-0.35, a, (i - (n - 1) / 2) * -0.18)
        t2.scale.setScalar(boy ? 1.1 : 1)
        head.add(t2)
      }
    if (boy && role === 'runner') {
      // 男生跑者：顶上几撮翘起的短发
      for (let i = 0; i < 4; i++) {
        const sp = mesh(tuftG, M.hair)
        sp.position.set((i - 1.5) * 0.07, 0.21, -0.04 - (i % 2) * 0.05)
        sp.rotation.set(0.9, 0, (i - 1.5) * 0.3)
        head.add(sp)
      }
    }
  }
  // 马尾 / 长发：多股管道，每帧按速度和身体摆动更新
  const strands = []
  if (girl) {
    const nS = role === 'hero' ? 3 : 2
    for (let k = 0; k < nS; k++) {
      const len = role === 'hero' ? 0.62 : 0.42
      const dt2 = dynTube(T, 8, t => (0.045 - k * 0.006) * (1 - t * 0.75) + 0.006, 6)
      geos.push(dt2.geo)
      const m = mesh(dt2.geo, M.hair)
      m.userData.live = true
      m.position.set(0, role === 'racer' ? -0.02 : 0.1, -0.2)
      head.add(m)
      strands.push({ t: dt2, len, side: (k - (nS - 1) / 2) * 0.06, ph: k * 0.9, pts: [] })
      for (let i = 0; i < 8; i++) strands[k].pts.push(new T.Vector3())
    }
    // 发圈
    const tie = mesh(G(lathe(T, [[0.035, -0.02], [0.045, 0.0], [0.035, 0.02]], { segs: 10 })), M.alt)
    tie.rotation.x = Math.PI / 2
    tie.position.set(0, role === 'racer' ? -0.02 : 0.1, -0.205)
    head.add(tie)
  }

  // 帽子 / 头盔 / 发冠
  let plume = null
  if (role === 'racer') {
    // 赛车头盔：旋转曲面壳 + 透明面罩 + 中线条纹
    const helm = mesh(G(lathe(T, [[0.2, -0.17], [0.245, -0.08], [0.255, 0.04], [0.22, 0.16], [0.12, 0.24], [0.001, 0.255]], { segs: 18 })), explorer ? M.khaki : M.main)
    head.add(helm)
    const visor = new T.Mesh(G(new T.SphereGeometry(0.262, 16, 8, Math.PI / 2 - 0.85, 1.7, Math.PI / 2 - 0.45, 0.75)), M.visor)
    visor.renderOrder = 8
    head.add(visor)
    const stripeG = G(lathe(T, [[0.256, -0.05], [0.262, 0.05], [0.228, 0.16], [0.13, 0.245]], { segs: 4, phiStart: -0.12, phiLength: 0.24 }))
    head.add(mesh(stripeG, M.white))
    if (explorer) {
      // 默认：头盔上的圆形护目镜
      for (const s of [1, -1]) {
        const g = mesh(G(lathe(T, [[0.04, -0.02], [0.05, 0.0], [0.04, 0.02]], { segs: 10 })), M.gold)
        g.rotation.x = Math.PI / 2 - 0.5
        g.position.set(s * 0.07, 0.21, 0.13)
        head.add(g)
      }
    }
    face.visible = true
  } else if (role === 'hero' && boy) {
    // 流线骑士头盔 + 羽饰
    const helm = mesh(G(lathe(T, [[0.215, -0.12], [0.235, -0.02], [0.24, 0.08], [0.2, 0.18], [0.11, 0.245], [0.001, 0.26]], { segs: 18, phiStart: 0.9, phiLength: Math.PI * 2 - 1.8 })), M.metal)
    helm.material = M.metal.clone()
    helm.material.side = T.DoubleSide
    head.add(helm)
    const brow = mesh(G(lathe(T, [[0.235, 0.08], [0.25, 0.11], [0.235, 0.14]], { segs: 16 })), M.gold)
    head.add(brow)
    const crest = mesh(G(extrude(T, sh => {
      sh.moveTo(0, 0); sh.quadraticCurveTo(0.08, 0.12, 0.02, 0.26); sh.lineTo(-0.02, 0.26); sh.quadraticCurveTo(-0.06, 0.1, 0, 0)
    }, { depth: 0.02, bevel: 0.008 })), M.gold)
    crest.rotation.y = Math.PI / 2
    crest.position.set(0, 0.24, 0)
    head.add(crest)
    plume = grp(0, 0.3, -0.05)
    for (let i = 0; i < 3; i++) {
      const f = mesh(G(tube(T, [[0, 0, 0], [0, 0.06, -0.08], [0, 0.04, -0.2], [0, -0.04, -0.3]], t => 0.03 * Math.sin(Math.PI * Math.min(1, t * 1.2 + 0.1)) + 0.004, { seg: 10, radial: 5 })), M.main)
      f.rotation.z = (i - 1) * 0.25
      plume.add(f)
    }
    head.add(plume)
  } else if (role === 'hero' && girl) {
    // 发冠：倒角挤出的弧形冠 + 宝石
    const tiara = mesh(G(extrude(T, sh => {
      sh.moveTo(-0.16, 0); sh.quadraticCurveTo(0, 0.04, 0.16, 0); sh.lineTo(0.12, 0.05); sh.lineTo(0.06, 0.035); sh.lineTo(0, 0.1)
      sh.lineTo(-0.06, 0.035); sh.lineTo(-0.12, 0.05); sh.lineTo(-0.16, 0)
    }, { depth: 0.014, bevel: 0.006 })), M.gold)
    tiara.position.set(0, 0.16, 0.12)
    tiara.rotation.x = -0.45
    head.add(tiara)
    const gem = mesh(G(new T.OctahedronGeometry(0.03, 0)), M.glow)
    gem.position.set(0, 0.215, 0.16)
    head.add(gem)
  } else if (explorer) {
    // 探险家遮阳盔：旋转曲面帽身 + 宽帽檐 + 帽带
    const hat = mesh(G(lathe(T, [[0.33, 0.06], [0.34, 0.075], [0.25, 0.1], [0.23, 0.18], [0.17, 0.27], [0.06, 0.31], [0.001, 0.315]], { segs: 20 })), M.khaki)
    hat.material = M.khaki.clone()
    hat.material.side = T.DoubleSide
    head.add(hat)
    head.add(mesh(G(lathe(T, [[0.236, 0.1], [0.24, 0.12], [0.236, 0.145]], { segs: 18 })), M.boot))
    const badge = mesh(G(extrude(T, sh => {
      for (let i = 0; i < 10; i++) {
        const a = Math.PI / 2 + (i * Math.PI) / 5
        const r = i % 2 ? 0.014 : 0.032
        if (i) sh.lineTo(Math.cos(a) * r, Math.sin(a) * r)
        else sh.moveTo(Math.cos(a) * r, Math.sin(a) * r)
      }
    }, { depth: 0.008, bevel: 0.004 })), M.main)
    badge.position.set(0, 0.125, 0.24)
    head.add(badge)
  } else if (role === 'runner' && girl) {
    // 女生跑者：发带
    head.add(mesh(G(lathe(T, [[0.222, 0.1], [0.232, 0.12], [0.222, 0.14]], { segs: 18 })), M.alt))
  }

  // 姓名牌
  const plate = createNameplate(T, o.name, pal, o.plateScale || 0.55, girl ? 'hero_girl_avatar' : boy ? 'hero_boy_avatar' : '')
  plate.obj.position.set(0, role === 'runner' && explorer ? 1.42 : 1.36, 0)
  root.add(plate.obj)
  plate.set(o.name, 0)

  // 受击闪白
  const flashMats = [M.skin, M.main, M.dark, M.alt, M.pants, M.white, M.khaki]
  let face0 = 'idle'
  let blinkT = 2
  let time = 0
  const st = {}
  const capeP = cape ? cape.geometry.attributes.position : null
  return {
    root,
    body,
    torso,
    head,
    handR,
    tool,
    tip,
    plate,
    gender,
    materials: M,
    setFace(k) {
      face0 = k
    },
    flash(k) {
      for (const m of flashMats) m.emissive.setRGB(k, k, k)
    },
    /** p：见 pose.js；dt 用来眨眼、甩头发、飘披风 */
    apply(p, dt) {
      time += dt
      const q = computePose(p)
      body.position.y = q.bodyY
      body.rotation.x = q.spin
      body.rotation.y = q.spinY
      body.rotation.z = q.roll
      const sq = q.sq
      body.scale.set(1 + sq * 0.6, 1 - sq, 1 + sq * 0.6)
      torso.rotation.set(q.torso.x, q.torso.y, q.torso.z)
      head.rotation.set(q.head.x, q.head.y, q.head.z)
      armL.rotation.set(q.armL.x, 0, q.armL.z)
      armR.rotation.set(q.armR.x, 0, q.armR.z)
      foreL.rotation.x = q.foreL.x
      foreR.rotation.x = q.foreR.x
      legL.rotation.x = q.legL.x
      legR.rotation.x = q.legR.x
      kneeL.rotation.x = q.kneeL.x
      kneeR.rotation.x = q.kneeR.x
      const wave = q.hair
      const fast = p.fast || 0
      const t = p.t || time
      // 马尾：每股是一串节点，越往末端甩得越厉害，速度越快越往后飘
      for (const s of strands) {
        for (let i = 0; i < 8; i++) {
          const k = i / 7
          const back = 0.35 + fast * 0.9 + Math.abs(wave) * 0.2
          const a = k * back
          const sw = Math.sin(t * 6 - i * 0.7 + s.ph) * 0.05 * k + wave * 0.05 * k
          s.pts[i].set(s.side * (1 + k) + sw, -Math.cos(a) * s.len * k, -Math.sin(a) * s.len * k)
        }
        s.t.update(s.pts)
      }
      if (scarf) {
        const pts = []
        for (let i = 0; i < 7; i++) {
          const k = i / 6
          pts.push(new T.Vector3(0.06 + Math.sin(t * 9 - i) * 0.04 * k, -k * 0.12 + fast * 0.05 * k, -k * (0.18 + fast * 0.25)))
        }
        scarf.update(pts)
      }
      if (cape) {
        // 披风：越往下摆动越大，速度越快越往后扬
        const a = capeP.array
        for (let i = 0; i < capeP.count; i++) {
          const x0 = capeBase[i * 3]
          const y0 = capeBase[i * 3 + 1]
          const k = -y0 / 0.56
          const lift = (0.12 + fast * 0.55 + Math.abs(wave) * 0.15) * k
          a[i * 3] = x0 * (1 + k * 0.35)
          a[i * 3 + 1] = y0 * Math.cos(lift)
          a[i * 3 + 2] = -Math.sin(lift) * -y0 + Math.sin(t * 5 + x0 * 9 - k * 3) * 0.025 * k
        }
        capeP.needsUpdate = true
        if (((time * 30) | 0) % 3 === 0) cape.geometry.computeVertexNormals()
      }
      if (plume) plume.rotation.x = -wave * 0.25 + Math.sin(t * 7) * 0.08 - fast * 0.3
      if (pack) pack.position.y = 0.17 + Math.abs(Math.sin(p.phase || 0)) * 0.015 * (p.walk || 0)
      if (crystal) {
        crystal.rotation.y += dt * 3
        crystal.position.y = 0.78 + Math.sin(t * 3) * 0.02
      }
      for (const pg of pauldrons) pg.rotation.x = q.torso.x * -0.2
      // 眨眼
      blinkT -= dt
      let fk = face0
      if (fk === 'idle' && blinkT < 0.12) fk = 'blink'
      if (blinkT < 0) blinkT = 2 + Math.random() * 2
      if (st.face !== fk) {
        st.face = fk
        faceMat.map = o.faces[fk] || o.faces.idle
        faceMat.needsUpdate = true
      }
      return q
    },
    geos
  }
}
