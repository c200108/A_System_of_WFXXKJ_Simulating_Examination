/**
 * 勇者斗魔王（第 4 步重构：Q 版勇者 + 独立血条 + 打击感）。
 *
 * 画面：圆形石砌竞技场、古典石柱、火盆、漂浮水晶；魔王是「半透明果冻外壳 + 内层渐变 + 发光内核」，
 * 有威严的杏眼竖瞳、立体眉骨、立体宝石金冠，脚下转着暗影魔法阵。
 * 四个阶段（FORMS，bossKit.js）：翡翠史莱姆领主 → 烈焰岩魔（岩甲、绕身熔岩块）→ 暗影魔龙王（龙翼、弯角、背刺）
 *   → 终极紫晶魔王（紫晶簇、星光暗红披风、金色符文环、大金冠）。
 * 素材表 boss_stage_1~4 配了透明底立绘就直接用立绘（受击照样闪白、挤压回弹）；dungeon_brick_tile 配了图就换地砖、拱门。
 *
 * 勇者：bossHero3d.js（骑士 / 魔法少女 / 星际小探险家），双手握武器，待机剑尖斜指魔王。
 * 头顶血条：bossKit.js 的 DOM 叠层（阶段名、剩余百分比、白色缓降残血条），始终在画面里、不被裁切。
 * 过关横幅：固定在画面顶部正中的安全区（bossKit.js 的样式），和勇者头顶的姓名牌上下分开。
 *
 * 和打字的对应关系（模型 bossModel，3D / 2D 共用）：
 *   每打对一个字 → 按连击节奏出招：慢打 = 前冲半步斩，快打（两字间隔 < 0.2 秒）= 三连斩，每 4 下一次星光法球，
 *     连击每满 12、或暴击（20 连起每 5 下）= 跃空重劈；招式没打完又敲对的字变成一道追加剑气，手速多快都跟得上。
 *   命中：约 40 毫秒顿帧（暴击 70）、魔王纯白闪一下、挤压回弹、皇冠弹跳、镜头轻震、亮色火花、黑描边金 / 青伤害大字
 *   打错 → 勇者举盾格挡，迸出蓝白火花，不掉进度
 *   进度每满 25% → 这一阶段血条清空，魔王变身；打完 → 魔王炸成满屏星光，勇者举剑欢呼
 */
import { clamp, rnd, approach, spring, TAU, canvas } from './util'
import { baseScene, applyAtmos, paletteAt, toScreen, starGeometry, setSkyPano } from './common3d'
import { bindTexture, assetTexture, assetImage } from './assets'
import { blobShadow, canvasTex, createNameplate } from './stage'
import { lathe, extrude, tube, displace, bakeAO, trailRibbon, createKit, merge } from './sculpt'
import { FORMS, ACTS, heroPose, stageBanner, paintDamage, bossHud } from './bossKit'
import { makeBossHero } from './bossHero3d'
import { createKit3d, mergeParts, withOutline } from './kit3d'

export { FORMS }

/* ================= 状态模型（3D、2D 共用） ================= */
export function bossModel(ctx) {
  const m = {
    winTitle: '魔王被打败了！',
    reset() {
      Object.assign(m, {
        t: 0, disp: 0, form: 0, act: null, block: 0,
        jelly: { x: 0, v: 0 }, crown: { x: 0, v: 0 }, hop: { x: 0, v: 0 }, swell: { x: 0, v: 0 },
        flash: 0, white: 0, dead: 0, tier: 0, hits: 0, stop: 0, shake: 0,
        hp: 1, lag: 1, lagWait: 0, seg: 0, lastHit: -9, rage: false, ev: []
      })
    },
    update(dt, s) {
      m.t += dt
      m.disp = approach(m.disp, s.prog, 6, dt)
      m.form = Math.min(3, ctx.S.seg)
      // 顿帧：命中后 m.stop 秒内勇者动作冻结（粒子、飘字照常）
      const dA = m.stop > 0 ? 0 : dt
      m.stop = Math.max(0, m.stop - dt)
      if (m.act) {
        const A = ACTS[m.act.k]
        m.act.t += dA / (A.dur * m.act.sp)
        while (m.act.fired < A.hits.length && m.act.t >= A.hits[m.act.fired]) {
          const n = A.hits.length
          const i = m.act.fired++
          m.ev.push({ k: 'strike', move: m.act.k, dmg: Math.max(1, Math.round(m.act.dmg / n)), crit: m.act.crit && i === n - 1, tier: m.act.tier, i, n })
        }
        if (m.act.t >= 1) m.act = null
      }
      m.block = Math.max(0, m.block - dt / 0.45)
      m.flash = Math.max(0, m.flash - dt * 5)
      m.white = Math.max(0, m.white - dt * 9)
      m.shake = Math.max(0, m.shake - dt * 0.8)
      spring(m.jelly, 0, dt, 170, 7)
      spring(m.crown, 0, dt, 130, 8)
      spring(m.hop, 0, dt, 90, 6)
      spring(m.swell, 0, dt, 70, 7)
      if (m.dead) m.dead += dt
      m.tier = ctx.tierOf(s.combo)
      // 血条：这一阶段的血（每 25% 进度一条）；白色残血条停 0.35 秒再缓缓降下来
      const seg = Math.min(3, Math.floor(s.prog * 4 + 1e-9))
      if (seg !== m.seg) m.lag = 1
      m.seg = seg
      m.hp = m.dead || s.prog >= 1 ? 0 : 1 - (s.prog * 4 - seg)
      if (m.hp >= m.lag) {
        m.lag = m.hp
        m.lagWait = 0.35
      } else if ((m.lagWait -= dt) <= 0) m.lag = Math.max(m.hp, approach(m.lag, m.hp, 3.2, dt))
      m.rage = !!(s.running && s.leftFrac < 0.25)
      ctx.setBar(`魔王 · ${FORMS[m.form].name}`, m.hp, m.rage ? '#ff4d5e' : FORMS[m.form].bar[1], `第 ${Math.min(4, seg + 1)} / 4 阶段`)
    },
    onHit(c) {
      const gap = m.t - m.lastHit
      m.lastHit = m.t
      m.hits++
      const s = ctx.stats()
      const crit = c >= 20 && c % 5 === 0
      const tier = ctx.tierOf(c)
      const mult = (1 + Math.min(c, 50) / 25) * (s.speed >= s.target ? 2 : 1) * (crit ? 2 : 1)
      const dmg = Math.round(10 * mult)
      if (m.act && m.act.fired < ACTS[m.act.k].hits.length) {
        // 上一招还没打完：这个字变成一道追加剑气，伤害照算，节奏不丢
        m.ev.push({ k: 'strike', move: 'flick', dmg, crit, tier, i: 0, n: 1 })
      } else {
        const girl = ctx.player().gender === 'girl'
        let k
        if (crit || (c > 0 && c % 12 === 0)) k = 'leap'
        else if (gap < 0.2) k = 'triple'
        else if (m.hits % (girl ? 3 : 4) === 0) k = 'orb'
        else k = 'dash'
        // 打得越快招式越快（最快 0.55 倍时长），重劈保持分量
        let sp = clamp(gap / 0.3, 0.55, 1)
        if (k === 'leap') sp = Math.max(sp, 0.8)
        m.act = { k, t: 0, fired: 0, sp, dmg, crit, tier }
      }
      if (tier >= 3 && c % 5 === 0) m.ev.push({ k: 'meteor', dmg: dmg * 2 })
    },
    /** 渲染层在剑气 / 法球打到魔王时调用：顿帧、闪白、挤压、皇冠弹跳、震屏 */
    impact(crit, heavy) {
      m.jelly.v -= crit || heavy ? 10 : 5.5
      m.crown.v += crit ? 8 : 4
      m.hop.v += crit || heavy ? 6 : 3.5
      m.white = 1
      m.flash = crit ? 1 : 0.6
      m.stop = crit || heavy ? 0.07 : 0.04
      m.shake = Math.max(m.shake, crit || heavy ? 0.14 : 0.05)
    },
    onMiss() {
      m.block = 1
      m.act = null
      m.ev.push({ k: 'block' })
    },
    onStage(i, st) {
      ctx.banner(stageBanner(i))
      if (i < 4) {
        m.swell.v += 6
        m.flash = 1
        m.lag = 1
        m.ev.push({ k: 'form', i })
      }
    },
    onEnd(win) {
      if (win) {
        m.dead = 0.001
        m.act = null
        m.ev.push({ k: 'win' })
      }
    }
  }
  m.reset()
  return m
}

/* ================= 魔王的脸：杏眼竖瞳 + 粗眼线，按阶段换虹膜颜色 ================= */
const FACE_KEYS = ['calm', 'angry', 'rage', 'hurt', 'down']
export function paintBossFace(x, w, h, k, iris) {
  x.clearRect(0, 0, w, h)
  const S = w / 256
  x.save()
  x.scale(S, S)
  x.lineCap = 'round'
  x.lineJoin = 'round'
  const ink = '#1b1025'
  for (const ex of [84, 172]) {
    const ey = 58
    const d = ex < 128 ? 1 : -1 // 指向脸中间
    if (k === 'hurt' || k === 'down') {
      x.strokeStyle = ink
      x.lineWidth = 10
      x.beginPath()
      if (k === 'hurt') {
        x.moveTo(ex - d * 16, ey - 14)
        x.lineTo(ex + d * 12, ey)
        x.lineTo(ex - d * 16, ey + 14)
      } else {
        x.moveTo(ex - 15, ey - 13)
        x.lineTo(ex + 15, ey + 13)
        x.moveTo(ex + 15, ey - 13)
        x.lineTo(ex - 15, ey + 13)
      }
      x.stroke()
      continue
    }
    const inner = k === 'calm' ? 2 : 9 // 内眼角往下压 = 凶
    const eye = () => {
      x.beginPath()
      x.moveTo(ex - d * 27, ey - 6)
      x.quadraticCurveTo(ex - d * 4, ey - (k === 'calm' ? 26 : 20), ex + d * 25, ey + inner)
      x.quadraticCurveTo(ex, ey + 18, ex - d * 27, ey - 6)
      x.closePath()
    }
    if (k === 'rage') {
      x.save()
      x.shadowColor = 'rgba(255,40,60,.9)'
      x.shadowBlur = 16
      eye()
      x.fillStyle = '#fff2e0'
      x.fill()
      x.restore()
    }
    eye()
    x.fillStyle = '#fffbea'
    x.fill()
    x.save()
    eye()
    x.clip()
    const ix = ex + d * 3
    const iy = ey - 1
    const g = x.createRadialGradient(ix - 3, iy - 4, 1, ix, iy, 15)
    g.addColorStop(0, '#ffffff')
    g.addColorStop(0.35, iris)
    g.addColorStop(1, '#2a0f1a')
    x.fillStyle = g
    x.beginPath()
    x.arc(ix, iy, 14.5, 0, TAU)
    x.fill()
    x.fillStyle = '#120818'
    x.beginPath()
    x.ellipse(ix, iy, 3.6, 11.5, 0, 0, TAU)
    x.fill()
    x.fillStyle = '#fff'
    x.beginPath()
    x.arc(ix - 5, iy - 7, 4, 0, TAU)
    x.fill()
    x.restore()
    // 粗上眼线
    x.strokeStyle = ink
    x.lineWidth = 7
    x.beginPath()
    x.moveTo(ex - d * 29, ey - 5)
    x.quadraticCurveTo(ex - d * 4, ey - (k === 'calm' ? 27 : 21), ex + d * 27, ey + inner)
    x.stroke()
  }
  // 嘴
  x.fillStyle = '#5a1230'
  x.strokeStyle = ink
  x.lineWidth = 6
  x.beginPath()
  if (k === 'calm') {
    x.moveTo(100, 96)
    x.quadraticCurveTo(128, 112, 160, 92)
    x.stroke()
    x.fillStyle = '#fff'
    x.beginPath()
    x.moveTo(146, 99)
    x.lineTo(150, 110)
    x.lineTo(155, 97)
    x.fill()
  } else if (k === 'down' || k === 'hurt') {
    x.ellipse(128, 102, 13, 10, 0, 0, TAU)
    x.fill()
    x.stroke()
  } else {
    x.moveTo(86, 96)
    x.quadraticCurveTo(128, k === 'rage' ? 76 : 82, 170, 96)
    x.quadraticCurveTo(128, 124, 86, 96)
    x.fill()
    x.stroke()
    x.fillStyle = '#fff'
    for (const tx of [104, 152]) {
      x.beginPath()
      x.moveTo(tx - 7, 92)
      x.lineTo(tx, 106)
      x.lineTo(tx + 7, 91)
      x.fill()
    }
  }
  x.restore()
}
function bossFaces(T, iris) {
  const out = {}
  for (const k of FACE_KEYS) {
    const t = new T.CanvasTexture(canvas(256, 128, (x, w, h) => paintBossFace(x, w, h, k, iris)))
    t.minFilter = T.LinearFilter
    t.generateMipmaps = false
    out[k] = t
  }
  return out
}

/* ================= 3D 画面 ================= */
const PAL = [
  { top: [0.08, 0.12, 0.26], mid: [0.22, 0.3, 0.42], bot: [0.1, 0.14, 0.18], fog: [0.14, 0.2, 0.26], hs: [0.75, 0.85, 1], hg: [0.25, 0.22, 0.2], hi: 0.8, sc: [1, 0.85, 0.65], si: 0.85, rc: [0.5, 1, 0.7], ri: 0.7, fd: 0.045, pt: [1, 0.66, 0.35] },
  { top: [0.16, 0.06, 0.08], mid: [0.42, 0.16, 0.1], bot: [0.16, 0.06, 0.05], fog: [0.26, 0.1, 0.07], hs: [1, 0.72, 0.6], hg: [0.32, 0.14, 0.1], hi: 0.75, sc: [1, 0.66, 0.42], si: 0.9, rc: [1, 0.5, 0.25], ri: 0.8, fd: 0.05, pt: [1, 0.55, 0.25] },
  { top: [0.06, 0.03, 0.14], mid: [0.18, 0.08, 0.3], bot: [0.07, 0.04, 0.12], fog: [0.11, 0.05, 0.18], hs: [0.75, 0.6, 1], hg: [0.2, 0.1, 0.25], hi: 0.72, sc: [0.85, 0.7, 1], si: 0.75, rc: [0.8, 0.45, 1], ri: 0.9, fd: 0.055, pt: [0.8, 0.45, 1] },
  { top: [0.18, 0.06, 0.16], mid: [0.48, 0.18, 0.26], bot: [0.16, 0.06, 0.1], fog: [0.26, 0.09, 0.14], hs: [1, 0.8, 0.7], hg: [0.3, 0.14, 0.12], hi: 0.78, sc: [1, 0.82, 0.5], si: 0.95, rc: [1, 0.8, 0.4], ri: 0.9, fd: 0.05, pt: [1, 0.75, 0.4] },
  { top: [0.3, 0.42, 0.75], mid: [0.75, 0.62, 0.62], bot: [0.35, 0.3, 0.32], fog: [0.5, 0.44, 0.5], hs: [1, 0.95, 0.85], hg: [0.4, 0.32, 0.3], hi: 1.0, sc: [1, 0.92, 0.72], si: 1.05, rc: [1, 0.9, 0.6], ri: 0.7, fd: 0.03, pt: [1, 0.85, 0.5] }
]

export function bossView(T, stage, model, ctx) {
  const B = baseScene(T, stage, { fov: 44, fogFar: 30, skyR: 60, shadowSize: 6 })
  // 四个阶段各一张程序化远景（洞窟 / 火山 / 暗影尖塔 / 黄金王座厅），变身时切换
  const stageTex = []
  let skyForm = -1
  function setStageSky(f) {
    if (f === skyForm) return
    skyForm = f
    if (!stageTex[f]) stageTex[f] = assetTexture(T, 'boss_bg_' + (f + 1), { repeat: [1, 1] })
    setSkyPano(B.sky, stageTex[f], 1, 3)
  }
  setStageSky(0)
  const { scene, camera } = B
  const high = stage.high
  const kit = createKit(T)
  const K3 = createKit3d(T, stage)
  const point = new T.PointLight(0xffaa55, 1.0, 14, 2)
  point.position.set(0, 3.2, 1.5)
  scene.add(point)
  B.sun.position.set(-5, 9, 7)
  B.rim.position.set(3, 5, -8)

  /* ---------- 竞技场：石板地面 + 圆形石台 + 发光符文环、古典石柱、火盆、漂浮水晶、远山 ---------- */
  const stone = kit.stone({ base: [118, 112, 128], moss: 0.25, mossColor: [70, 96, 80], rows: 3, cols: 3, cracks: 10, seed: 11, rep: [7, 4] })
  const floorM = new T.MeshPhongMaterial({ map: stone.map, bumpMap: stone.bump, bumpScale: 0.05, shininess: 10 })
  // 素材表 dungeon_brick_tile 有图就换上（换图后关掉和原图对不上的凹凸贴图）
  bindTexture(T, stone.map, 'dungeon_brick_tile', null, () => {
    floorM.bumpMap = null
    floorM.needsUpdate = true
  })
  const floor = new T.Mesh(new T.PlaneGeometry(30, 18), floorM)
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = high
  scene.add(floor)
  const stone2 = kit.stone({ base: [150, 142, 156], moss: 0.15, rows: 2, cols: 4, cracks: 6, seed: 5 })
  const daisG = lathe(T, [[0.001, 0.12], [5.6, 0.12], [5.75, 0.08], [5.85, 0.0], [5.9, -0.05]], { segs: 32, div: 4 })
  const dais = new T.Mesh(daisG, new T.MeshPhongMaterial({ map: stone2.map, bumpMap: stone2.bump, bumpScale: 0.04, shininess: 12, color: 0xd8d0e0 }))
  dais.position.set(0, 0, 0.2)
  dais.scale.set(1, 1, 0.42)
  dais.receiveShadow = high
  scene.add(dais)
  const runeRing = new T.Mesh(new T.RingGeometry(5.0, 5.25, 48), new T.MeshBasicMaterial({ color: 0x7af0ff, transparent: true, opacity: 0.5, blending: T.AdditiveBlending, depthWrite: false }))
  runeRing.rotation.x = -Math.PI / 2
  runeRing.position.set(0, 0.135, 0.2)
  runeRing.scale.set(1, 0.42, 1)
  scene.add(runeRing)
  // 古典石柱：柱础 + 带收分的柱身（噪声微雕风化）+ 柱头；两根是断柱
  const colG = displace(T, lathe(T, [[0.55, 0], [0.55, 0.18], [0.45, 0.26], [0.4, 0.4], [0.36, 3.6], [0.4, 3.8], [0.52, 3.95], [0.56, 4.1]], { segs: 10, div: 10 }), 0.025, 3, 9)
  bakeAO(T, colG, 0xb8b0c4, { min: 0.45, tint: 0x6d7f70, tintAmt: 0.5 })
  const brokenG = displace(T, lathe(T, [[0.55, 0], [0.55, 0.18], [0.45, 0.26], [0.4, 0.4], [0.37, 2.1], [0.3, 2.3], [0.12, 2.45], [0.001, 2.5]], { segs: 10, div: 8 }), 0.05, 2.5, 4)
  bakeAO(T, brokenG, 0xb8b0c4, { min: 0.45, tint: 0x6d7f70, tintAmt: 0.5 })
  const colM = new T.MeshPhongMaterial({ vertexColors: true, bumpMap: stone.bump, bumpScale: 0.03, shininess: 8 })
  // 四根柱子合成一块（1 次绘制）；中间两根断柱压低，不挡勇者姓名牌和魔王皇冠
  scene.add(new T.Mesh(mergeParts(T, [[-6.6, -3.2, 0], [-3.6, -4.2, 1], [3.6, -4.2, 1], [6.6, -3.2, 0]].map(([px, pz, broken]) => ({ geo: broken ? brokenG : colG, m: new T.Matrix4().makeTranslation(px, 0, pz).multiply(new T.Matrix4().makeScale(1, broken ? 0.7 : 1, 1)), c: [1, 1, 1] }))), colM))
  // 拱门遗迹（倒角挤出）立在后方
  const archG = extrude(T, s => {
    s.moveTo(-2.4, 0); s.lineTo(-2.4, 3.6); s.quadraticCurveTo(-2.4, 5.2, 0, 5.3); s.quadraticCurveTo(2.4, 5.2, 2.4, 3.6); s.lineTo(2.4, 0)
    s.lineTo(1.7, 0); s.lineTo(1.7, 3.4); s.quadraticCurveTo(1.6, 4.5, 0, 4.6); s.quadraticCurveTo(-1.6, 4.5, -1.7, 3.4); s.lineTo(-1.7, 0); s.lineTo(-2.4, 0)
  }, { depth: 0.6, bevel: 0.08, bevelSegments: 1, curveSegments: 8, keepY: true })
  const arch = new T.Mesh(archG, new T.MeshPhongMaterial({ map: stone2.map, bumpMap: stone2.bump, bumpScale: 0.05, color: 0x9a92a8 }))
  arch.position.set(0, 0, -5.4)
  scene.add(arch)
  // 素材表 dungeon_brick_tile 配了图：拱门、石台也换成同一套石砖
  bindTexture(T, stone2.map, 'dungeon_brick_tile', null, () => {
    arch.material.bumpMap = null
    arch.material.needsUpdate = true
    dais.material.bumpMap = null
    dais.material.needsUpdate = true
  })
  const portal = new T.Mesh(new T.CircleGeometry(1.7, 24), new T.MeshBasicMaterial({ color: 0x6a3aff, transparent: true, opacity: 0.45, blending: T.AdditiveBlending, depthWrite: false }))
  portal.position.set(0, 3.0, -5.35)
  portal.scale.set(1, 1.35, 1)
  scene.add(portal)
  // 旗帜（专属色）
  const pal = ctx.palette()
  const banTex = canvasTex(T, 64, 128, (x, w, h) => {
    x.fillStyle = pal.darkHex
    x.fillRect(0, 0, w, h)
    x.fillStyle = pal.mainHex
    x.fillRect(6, 0, w - 12, h - 18)
    x.beginPath()
    x.moveTo(6, h - 18)
    x.lineTo(w / 2, h)
    x.lineTo(w - 6, h - 18)
    x.fill()
    x.fillStyle = '#ffd23f'
    x.beginPath()
    x.moveTo(w / 2, 30)
    x.lineTo(w / 2 + 14, 58)
    x.lineTo(w / 2, 86)
    x.lineTo(w / 2 - 14, 58)
    x.fill()
  })
  const banners = []
  // 旗帜挂在两侧完整的石柱上（不挡魔王身后）
  for (const bx of [-6.6, 6.6]) {
    const b = new T.Mesh(new T.PlaneGeometry(0.9, 1.9, 1, 6), new T.MeshLambertMaterial({ map: banTex, side: T.DoubleSide }))
    b.position.set(bx, 2.6, -2.62)
    scene.add(b)
    banners.push(b)
  }
  // 火盆：旋转曲面盆 + 三足 + 火焰锥 + 光晕
  const bowlG = lathe(T, [[0.001, 0.0], [0.2, 0.02], [0.42, 0.14], [0.55, 0.36], [0.5, 0.4], [0.3, 0.24], [0.001, 0.22]], { segs: 10, div: 6 })
  const bowlM = new T.MeshPhongMaterial({ color: 0x7a5a3a, shininess: 60, specular: 0x886644, emissive: 0x1a0800 })
  const standG = lathe(T, [[0.25, 0], [0.12, 0.1], [0.07, 0.6], [0.12, 0.9], [0.2, 1.0]], { segs: 6, div: 4 })
  const flameG = lathe(T, [[0.001, 0], [0.3, 0.1], [0.26, 0.38], [0.12, 0.72], [0.001, 1.0]], { segs: 7, div: 5 })
  // 外焰 + 内焰合成一块顶点色网格（加色混合，1 次绘制）
  const tint = (g, c) => {
    const n = g.attributes.position.count
    const a = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) a.set(c, i * 3)
    g.setAttribute('color', new T.BufferAttribute(a, 3))
    return g
  }
  const fireG = merge(T, [tint(flameG.clone(), [1, 0.6, 0.23]), tint(flameG.clone().scale(0.55, 0.62, 0.55), [1, 0.95, 0.66])])
  const fireM = new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: T.AdditiveBlending, depthWrite: false })
  // 两个火盆的盆 + 支架合成一块金属 MatCap（带描边），火焰和光晕各自摆动
  const torches = []
  const sb = new T.Group()
  for (const [px, pz] of [[-4.9, -1.6], [4.9, -1.6]]) {
    const g = new T.Group()
    g.position.set(px, 0, pz)
    const st = new T.Mesh(standG, bowlM)
    st.position.set(px, 0, pz)
    sb.add(st)
    const bowl = new T.Mesh(bowlG, bowlM)
    bowl.position.set(px, 1.0, pz)
    sb.add(bowl)
    const flame = new T.Mesh(fireG, fireM)
    flame.position.y = 1.25
    g.add(flame)
    const glow = kit.glowSprite(0xff9a40, 3, 0.55)
    glow.position.y = 1.7
    g.add(glow)
    scene.add(g)
    torches.push({ g, flame, glow, ph: rnd(0, 6) })
  }
  K3.convert(sb)
  K3.bake(sb, { outline: 0.02, min: 1 })
  scene.add(sb)
  // 漂浮水晶：拉长的旋转曲面宝石，绕着竞技场慢慢转（实例化 1 次绘制 + 光晕点精灵 1 次绘制）
  const gemG = lathe(T, [[0.001, -0.45], [0.16, -0.12], [0.2, 0.05], [0.12, 0.3], [0.001, 0.5]], { segs: 6, div: 5 })
  const crystals = []
  const crysIM = K3.inst(gemG, K3.mat('jelly', { color: 0x7af0ff, add: 0x1a4a60 }), 6)
  crysIM.frustumCulled = false
  scene.add(crysIM)
  const crysGlowPos = new Float32Array(18)
  const crysGlowG = new T.BufferGeometry()
  crysGlowG.setAttribute('position', new T.BufferAttribute(crysGlowPos, 3))
  const crysGlow = new T.Points(crysGlowG, new T.PointsMaterial({ map: kit.glowSprite(0xffffff, 1, 1).material.map, color: 0x7af0ff, size: 1.4, sizeAttenuation: true, transparent: true, opacity: 0.4, blending: T.AdditiveBlending, depthWrite: false }))
  crysGlow.frustumCulled = false
  scene.add(crysGlow)
  for (let i = 0; i < 6; i++) {
    const m = new T.Object3D()
    const a = (i / 6) * TAU
    m.userData = { a, r: 6.5 + (i % 2) * 1.2, y: 3 + (i % 3) * 0.7 }
    crystals.push(m)
  }
  // 远山：噪声微雕的旋转曲面山体
  const mtG = displace(T, lathe(T, [[7, 0], [5.5, 2], [3.5, 5], [1.5, 7.5], [0.001, 8.2]], { segs: 9, div: 7 }), 0.9, 0.35, 21)
  bakeAO(T, mtG, 0x4a4660, { min: 0.4, pow: 0.8 })
  scene.add(new T.Mesh(mergeParts(T, [[-14, -16, 1.1], [-3, -20, 1.4], [10, -17, 1.2], [18, -12, 0.9]].map(([x, z, sc]) => ({ geo: mtG, m: new T.Matrix4().makeScale(sc, sc, sc).setPosition(x, -0.5, z), c: [1, 1, 1] }))), new T.MeshLambertMaterial({ vertexColors: true })))

  /* ---------- 勇者（bossHero3d.js） ---------- */
  const player = ctx.player()
  const hero = makeBossHero(T, { gender: player.gender, palette: pal, faces: ctx.faces(), K3 })
  const HS = 1.3
  const HX = -2.35
  hero.root.scale.setScalar(HS)
  hero.root.position.set(HX, 0, 0.4)
  scene.add(hero.root)
  if (high) hero.root.traverse(o => { if (o.isMesh && o.material.blending !== T.AdditiveBlending && !o.material.transparent) o.castShadow = true })
  const girl = hero.girl
  const trailCol = girl ? 0xff8fd8 : hero.tool === 'saber' ? 0xa8dcff : 0x8fe9ff
  // 三层刀光：外层宽而淡、中层主色、最里一条白色刃芯
  const ribbons = [trailRibbon(T, 9, trailCol), trailRibbon(T, 9, trailCol), trailRibbon(T, 7, 0xffffff)]
  ribbons.forEach((r, i) => {
    r.mesh.renderOrder = 21 + i
    scene.add(r.mesh)
  })
  // 姓名牌：加深色描边框，往右挪开一点，不压在后面的石柱上
  const plate = createNameplate(T, player.name, pal, 0.72, girl ? 'hero_girl_avatar' : hero.gender === 'boy' ? 'hero_boy_avatar' : '', { frame: true })
  scene.add(plate.obj)
  const PLATE_Y = 2.3 // 姓名牌高度固定（勇者跳起时也不往上顶），和顶部横幅之间留出空隙
  {
    const s1 = blobShadow(T, 0.55)
    s1.position.set(HX, 0.14, 0.4)
    scene.add(s1)
    hero.shadow = s1
  }

  /* ---------- 魔王：发光内核 + 内层渐变 + 半透明果冻外壳 + 威严眉眼 + 立体宝石金冠 ---------- */
  const BX = 2.3
  const boss = new T.Group()
  boss.position.set(BX, 0, 0)
  scene.add(boss)
  const jelly = new T.Group()
  boss.add(jelly)
  const coreG = displace(T, new T.SphereGeometry(0.46, 14, 10), 0.07, 2.2, 13)
  const coreM = new T.MeshBasicMaterial({ color: 0xbfffa0 })
  const core = new T.Mesh(coreG, coreM)
  core.position.y = 0.85
  jelly.add(core)
  const coreGlow = kit.glowSprite(0xbfffa0, 2.6, 0.55)
  coreGlow.position.y = 0.85
  jelly.add(coreGlow)
  const SHELL = [[0.001, 0.0], [0.7, 0.04], [1.04, 0.32], [1.13, 0.78], [1.0, 1.28], [0.66, 1.66], [0.28, 1.86], [0.001, 1.9]]
  // 内层：底暗顶亮的叠加渐变层，让果冻看起来有厚度
  const innerG = lathe(T, SHELL, { segs: 12, div: 8, sz: 0.92 })
  innerG.scale(0.84, 0.86, 0.84)
  {
    const p = innerG.attributes.position
    const col = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) {
      const k = 0.12 + 0.88 * Math.pow(clamp(p.getY(i) / 1.63, 0, 1), 1.4)
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k
    }
    innerG.setAttribute('color', new T.BufferAttribute(col, 3))
  }
  const innerM = new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, blending: T.AdditiveBlending, depthWrite: false })
  const inner = new T.Mesh(innerG, innerM)
  inner.renderOrder = 3
  jelly.add(inner)
  const shellG = lathe(T, SHELL, { segs: 20, div: 10, sz: 0.92 })
  // 果冻外壳：MatCap 果冻（半透明，受击时靠加色闪白）
  const bodyM = K3.mat('jelly', { color: 0x4fd27a, transparent: true, opacity: 0.66, own: true })
  const shell = new T.Mesh(shellG, bodyM)
  shell.castShadow = high
  shell.renderOrder = 4
  jelly.add(shell)
  // 左上角一道果冻高光
  const gloss = new T.Mesh(new T.SphereGeometry(1.15, 12, 8, Math.PI * 0.95, 0.5, 0.55, 0.42), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, depthWrite: false }))
  gloss.scale.set(1, 1, 0.94)
  gloss.position.y = 0.6
  gloss.renderOrder = 7
  jelly.add(gloss)
  const skirtG = lathe(T, [[0.62, 0.0], [0.86, 0.02], [0.98, 0.1], [0.9, 0.2], [0.7, 0.18]], { segs: 18, div: 4, sz: 0.92 })
  const skirtM = K3.mat('jelly', { color: 0x3fae60, own: true })
  jelly.add(new T.Mesh(skirtG, skirtM))
  // 脸 + 眉骨：朝着镜头和勇者之间
  const faceSets = []
  const faceOf = f => faceSets[f] || (faceSets[f] = bossFaces(T, FORMS[f].iris))
  const faceGrp = new T.Group()
  faceGrp.rotation.y = -0.5
  jelly.add(faceGrp)
  const faceM = new T.MeshBasicMaterial({ map: faceOf(0).calm, transparent: true, depthWrite: false })
  // 五官整体抬高（眼睛在身体上部三分之一），贴着果冻外壳的曲面（同样的椭球）
  const face = new T.Mesh(new T.SphereGeometry(1.14, 16, 10, Math.PI / 2 - 0.85, 1.7, Math.PI / 2 - 0.85, 1.0), faceM)
  face.position.y = 0.82
  face.scale.set(1, 0.965, 0.93)
  face.renderOrder = 6
  faceGrp.add(face)
  // 眉骨：橡胶 MatCap + 黑描边壳；位置算在脸的椭球面上（半埋进表面），朝向跟着曲面转
  const browM = K3.mat('rubber', { vc: true, own: true })
  const brows = []
  const browG = withOutline(T, tube(T, [[-0.28, 0, 0], [-0.08, 0.07, 0.05], [0.12, 0.05, 0.04], [0.3, -0.04, -0.02]], t => 0.08 * (1 - Math.abs(t - 0.45) * 0.9), { seg: 8, radial: 5 }), 0.018, [1, 1, 1], [0.05, 0.03, 0.06])
  const BROW_Y = 1.47
  const ey = Math.sqrt(Math.max(0, 1 - Math.pow((BROW_Y - 0.82) / (1.14 * 0.965), 2)))
  const ex = 1.14 * ey
  const ez = 1.14 * 0.93 * ey
  for (const s of [-1, 1]) {
    const b = new T.Mesh(browG, browM)
    const pivot = new T.Group()
    const bx = 0.37
    const bz = ez * Math.sqrt(Math.max(0, 1 - (bx * bx) / (ex * ex)))
    pivot.position.set(s * bx, BROW_Y, bz + 0.02)
    pivot.rotation.y = s * Math.atan2(bx / (ex * ex), bz / (ez * ez))
    b.scale.x = -s
    pivot.add(b)
    faceGrp.add(pivot)
    brows.push({ pivot, s })
  }
  // 皇冠：旋转曲面冠圈 + 五个倒角挤出的雕花冠尖 + 宝石
  const crown = new T.Group()
  const goldM = K3.mat('metal', { color: 0xffe070, add: 0x7a5800 })
  crown.add(new T.Mesh(lathe(T, [[0.4, -0.02], [0.44, 0.0], [0.45, 0.06], [0.43, 0.16], [0.47, 0.22], [0.44, 0.24]], { segs: 14, div: 5 }), goldM))
  const tipG = extrude(T, s => {
    s.moveTo(-0.12, 0); s.lineTo(0.12, 0); s.quadraticCurveTo(0.13, 0.14, 0.05, 0.2); s.quadraticCurveTo(0.09, 0.27, 0, 0.36)
    s.quadraticCurveTo(-0.09, 0.27, -0.05, 0.2); s.quadraticCurveTo(-0.13, 0.14, -0.12, 0)
  }, { depth: 0.035, bevel: 0, curveSegments: 2, keepY: true })
  const gemG2 = lathe(T, [[0.001, -0.06], [0.055, -0.01], [0.05, 0.02], [0.001, 0.05]], { segs: 6, div: 4 })
  const GEMS = [0xff3f6e, 0x3fd2ff, 0x7bff6e, 0xffd23f, 0xb46bff]
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU + Math.PI / 2
    const tp = new T.Mesh(tipG, goldM)
    tp.position.set(Math.cos(a) * 0.43, 0.2, Math.sin(a) * 0.43)
    tp.rotation.y = -a + Math.PI / 2
    tp.rotation.x = -0.12
    crown.add(tp)
    const gem = new T.Mesh(gemG2, K3.mat('jelly', { color: GEMS[i], add: new T.Color(GEMS[i]).multiplyScalar(0.3) }))
    gem.position.set(Math.cos(a) * 0.465, 0.1, Math.sin(a) * 0.465)
    gem.rotation.z = Math.PI / 2
    gem.rotation.y = -a
    crown.add(gem)
  }
  // 金冠合批：金子一块（带描边）、宝石一块
  K3.bake(crown, { outline: 0.014, outlineKinds: ['metal'], tag: 'crown', min: 1 })
  const crownPivot = new T.Group()
  crownPivot.position.set(0, 1.86, 0)
  crownPivot.add(crown)
  crown.rotation.z = -0.15
  jelly.add(crownPivot)

  /* ---------- 四个阶段各自的造型件（按阶段显示） ---------- */
  const forms = [new T.Group(), new T.Group(), new T.Group(), new T.Group()]
  for (const g of forms) jelly.add(g)
  // 第 1 阶段：果冻里往上冒的小气泡
  // 气泡实例化：亮度（加色）代替透明度淡入淡出
  const bubbles = []
  const bubIM = K3.inst(new T.SphereGeometry(0.08, 6, 4), new T.MeshBasicMaterial({ color: 0xeaffd8, transparent: true, blending: T.AdditiveBlending, depthWrite: false }), 7)
  bubIM.renderOrder = 5
  bubIM.frustumCulled = false
  forms[0].add(bubIM)
  const bubDummy = new T.Object3D()
  const bubCol = new T.Color()
  for (let i = 0; i < 7; i++) bubbles.push({ s: 0.75 + (i % 3) * 0.31, x: rnd(-0.55, 0.55), z: rnd(-0.4, 0.4), ph: rnd(0, 1), sp: rnd(0.25, 0.45) })
  // 第 2 阶段：身上的岩甲（发熔岩光）+ 绕身飞的熔岩块
  const rockG = displace(T, new T.IcosahedronGeometry(0.22, 1), 0.06, 3, 31)
  const rockM = new T.MeshPhongMaterial({ color: 0x2e2420, emissive: 0x4a1000, shininess: 20 })
  for (const [a, y, s] of [[-0.6, 1.25, 1.2], [0.3, 1.45, 1.0], [1.2, 1.05, 1.1], [2.4, 1.3, 0.9], [-1.4, 0.7, 1.0], [3.2, 0.6, 1.2]]) {
    const r = new T.Mesh(rockG, rockM)
    const rad = 1.0 - Math.abs(y - 0.9) * 0.35
    r.position.set(Math.sin(a) * rad, y, Math.cos(a) * rad * 0.92)
    r.scale.set(s * 1.3, s * 0.7, s)
    r.lookAt(0, y, 0)
    forms[1].add(r)
  }
  const orbit = []
  for (let i = 0; i < 5; i++) {
    const r = new T.Mesh(rockG, rockM)
    boss.add(r)
    orbit.push(r)
  }
  // 第 3 阶段：暗影魔龙王 —— 龙翼、金尖弯角、背刺
  const wingG = extrude(T, s => {
    s.moveTo(0, 0); s.quadraticCurveTo(0.5, 0.75, 1.35, 0.95); s.lineTo(1.15, 0.55); s.quadraticCurveTo(1.05, 0.4, 1.2, 0.2)
    s.quadraticCurveTo(0.95, 0.12, 0.98, -0.12); s.quadraticCurveTo(0.7, -0.05, 0.62, -0.32); s.quadraticCurveTo(0.35, -0.12, 0, 0)
  }, { depth: 0.04, bevel: 0.015, bevelSegments: 1, curveSegments: 6, center: false })
  const wingM = new T.MeshPhongMaterial({ color: 0x3a1f5a, emissive: 0x220a3a, shininess: 40, side: T.DoubleSide })
  const wings = []
  for (const s of [-1, 1]) {
    const pv = new T.Group()
    pv.position.set(s * 0.55, 1.3, -0.55)
    const w = new T.Mesh(wingG, wingM)
    w.scale.set(s, 1, 1)
    pv.add(w)
    forms[2].add(pv)
    wings.push({ pv, s })
  }
  const hornG = tube(T, [[0, 0, 0], [0.05, 0.22, 0.12], [0.02, 0.45, 0.32], [-0.1, 0.55, 0.5]], t => 0.11 * (1 - t) + 0.012, { seg: 10, radial: 6 })
  const hornM = new T.MeshPhongMaterial({ color: 0x2a1838, shininess: 60, specular: 0xffd26b, emissive: 0x1a0a10 })
  for (const s of [-1, 1]) {
    const h = new T.Mesh(hornG, hornM)
    h.position.set(0, 1.55, s * 0.55)
    h.scale.z = s
    h.rotation.x = s * 0.2
    forms[2].add(h)
  }
  const spikeG = lathe(T, [[0.09, 0], [0.06, 0.12], [0.001, 0.26]], { segs: 6 })
  for (let i = 0; i < 4; i++) {
    const sp = new T.Mesh(spikeG, hornM)
    const a = -0.6 - i * 0.28
    sp.position.set(0, 1.78 - i * 0.28, -0.6 - i * 0.12)
    sp.rotation.x = a
    forms[2].add(sp)
  }
  // 第 4 阶段：终极紫晶魔王 —— 紫晶簇、星光暗红披风、金色符文环
  const amG = lathe(T, [[0.001, -0.05], [0.12, 0.05], [0.13, 0.35], [0.001, 0.62]], { segs: 6 })
  const amM = new T.MeshPhongMaterial({ color: 0xc07aff, emissive: 0x5a1aa0, shininess: 150, specular: 0xffffff })
  for (const [x, y, z, rz, s] of [[-0.75, 1.3, 0.1, 0.7, 0.9], [0.78, 1.25, 0.05, -0.75, 1.0], [-0.4, 1.68, -0.3, 0.35, 0.7], [0.45, 1.7, -0.25, -0.3, 0.75], [0, 1.2, -0.95, 0, 1.1]]) {
    const c = new T.Mesh(amG, amM)
    c.position.set(x, y, z)
    c.rotation.z = rz
    c.scale.setScalar(s)
    forms[3].add(c)
  }
  const capeTex = canvasTex(T, 128, 128, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, '#7a0f26')
    g.addColorStop(1, '#2a0410')
    x.fillStyle = g
    x.fillRect(0, 0, w, h)
    x.fillStyle = '#ffe9a0'
    for (let i = 0; i < 40; i++) {
      x.globalAlpha = 0.4 + Math.random() * 0.6
      x.fillRect(Math.random() * w, Math.random() * h, 1.6, 1.6)
    }
    x.globalAlpha = 1
    x.fillStyle = '#ffcf3a'
    x.fillRect(0, h - 8, w, 4)
  })
  const capeG = new T.PlaneGeometry(2.0, 1.7, 6, 6)
  capeG.translate(0, -0.85, 0)
  const capeBase = Float32Array.from(capeG.attributes.position.array)
  const bossCape = new T.Mesh(capeG, new T.MeshLambertMaterial({ map: capeTex, side: T.DoubleSide }))
  bossCape.position.set(0, 1.75, -0.85)
  forms[3].add(bossCape)
  const runeRings = []
  for (let i = 0; i < 2; i++) {
    const r = new T.Mesh(new T.TorusGeometry(1.45 + i * 0.25, 0.022, 4, 48), new T.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.75, blending: T.AdditiveBlending, depthWrite: false }))
    r.position.y = 0.95 + i * 0.3
    r.rotation.x = Math.PI / 2 + (i ? -0.35 : 0.3)
    forms[3].add(r)
    runeRings.push(r)
  }
  // 各阶段造型件换成 MatCap（岩甲 = 石头、龙角背刺 = 金属、紫晶 = 果冻），按阶段合批并加描边
  for (let i = 1; i < 4; i++) {
    K3.convert(forms[i], { tag: 'boss', kindOf: m => (m === rockM ? 'stone' : m === amM ? 'jelly' : m === hornM ? 'metal' : null) })
    K3.bake(forms[i], { outline: 0.016, outlineKinds: ['stone', 'metal', 'jelly'], tag: 'boss', min: 1 })
  }
  for (const r of orbit) K3.convert(r, { tag: 'boss', kindOf: () => 'stone' })
  // 暗影魔法阵：程序化符文圆阵贴图，两层反向旋转
  const circleTex = kit.circle('#ffffff')
  const mcM = new T.MeshBasicMaterial({ map: circleTex, color: 0x77ff88, transparent: true, opacity: 0.55, blending: T.AdditiveBlending, depthWrite: false })
  const mc = new T.Mesh(new T.PlaneGeometry(3.6, 3.6), mcM)
  mc.rotation.x = -Math.PI / 2
  mc.position.y = 0.145
  boss.add(mc)
  const mc2 = new T.Mesh(new T.PlaneGeometry(2.4, 2.4), mcM)
  mc2.rotation.x = -Math.PI / 2
  mc2.position.y = 0.15
  boss.add(mc2)
  const darkDisc = new T.Mesh(new T.CircleGeometry(1.5, 24), new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4, depthWrite: false }))
  darkDisc.rotation.x = -Math.PI / 2
  darkDisc.position.y = 0.14
  boss.add(darkDisc)

  /* ---------- 立绘贴图（素材表 boss_stage_1~4）：配了就用立绘代替程序化魔王，受击照样闪白、压扁 ---------- */
  const art = { form: -1, tex: null, wtex: null, aspect: 1 }
  const artSp = new T.Sprite(new T.SpriteMaterial({ transparent: true, depthWrite: false }))
  artSp.center.set(0.5, 0.03)
  const artWhite = new T.Sprite(new T.SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0 }))
  artWhite.center.set(0.5, 0.03)
  artSp.renderOrder = 4
  artWhite.renderOrder = 5
  boss.add(artSp, artWhite)
  artSp.visible = artWhite.visible = false
  for (let i = 1; i <= 4; i++) assetImage('boss_stage_' + i) // 先开始下载
  function syncArt(f) {
    const img = assetImage('boss_stage_' + (f + 1))
    if (!img) return false
    if (art.form !== f) {
      art.form = f
      if (art.tex) art.tex.dispose()
      if (art.wtex) art.wtex.dispose()
      art.tex = new T.CanvasTexture(img)
      const wc = canvas(img.width, img.height, x => {
        x.drawImage(img, 0, 0)
        x.globalCompositeOperation = 'source-in'
        x.fillStyle = '#fff'
        x.fillRect(0, 0, img.width, img.height)
      })
      art.wtex = new T.CanvasTexture(wc)
      artSp.material.map = art.tex
      artWhite.material.map = art.wtex
      artSp.material.needsUpdate = artWhite.material.needsUpdate = true
      art.aspect = img.height / img.width
    }
    return true
  }

  /* ---------- 魔王头顶的独立血条（DOM 叠层，始终在画面里） ---------- */
  const hud = bossHud(stage.renderer.domElement)

  /* ---------- 伤害数字：Sprite 对象池（每个一块画布，黑色粗描边 + 亮金 / 亮青） ---------- */
  const dmgPool = []
  for (let i = 0; i < 10; i++) {
    const c = canvas(512, 160)
    const t = new T.CanvasTexture(c)
    t.minFilter = T.LinearFilter
    t.generateMipmaps = false
    const sp = new T.Sprite(new T.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false }))
    sp.visible = false
    sp.renderOrder = 31
    scene.add(sp)
    dmgPool.push({ sp, c, t, life: 0, age: 0, w: 1, slot: 0, x: 0, y: 0 })
  }
  let dmgNext = 0
  // 伤害字排成一摞：新的出现在最下面，旧的每来一个就往上挪一格，所以连打再快也不会叠在一起
  function damage(text, kind, x, y) {
    for (const o of dmgPool) if (o.sp.visible) o.slot++
    const d = dmgPool[dmgNext]
    dmgNext = (dmgNext + 1) % dmgPool.length
    paintDamage(d.c.getContext('2d'), 512, 160, text, kind)
    d.t.needsUpdate = true
    d.x = x
    d.y = y
    d.slot = 0
    d.sp.position.set(x, y, 1.0)
    d.sp.visible = true
    d.age = 0
    d.life = kind === 'crit' ? 1.0 : 0.75
    d.w = kind === 'crit' ? 1.9 : kind === 'cyan' ? 1.2 : 1.5
  }

  /* ---------- 剑气、法球、陨星、命中闪光 ---------- */
  const qiPool = []
  const crescentG = new T.TorusGeometry(0.55, 0.1, 5, 18, Math.PI * 0.9)
  const coreArcG = new T.TorusGeometry(0.53, 0.035, 4, 18, Math.PI * 0.9)
  for (let i = 0; i < 14; i++) {
    const m = new T.Mesh(crescentG, new T.MeshBasicMaterial({ color: trailCol, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }))
    const c2 = new T.Mesh(coreArcG, new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }))
    m.add(c2)
    m.visible = false
    m.renderOrder = 22
    scene.add(m)
    qiPool.push({ m, c2, t: 0, life: 0, from: new T.Vector3(), to: new T.Vector3(), big: 1, hit: false, tilt: 0, data: null })
  }
  let qiNext = 0
  const orbs = []
  for (let i = 0; i < 6; i++) {
    const g = new T.Group()
    g.add(new T.Mesh(starGeometry(T, 0.2, 0.09, 0.08), new T.MeshBasicMaterial({ color: 0xffffff })))
    const gl = kit.glowSprite(girl ? 0xff8fd8 : 0x7ad8ff, 1.3, 0.95)
    g.add(gl)
    g.visible = false
    scene.add(g)
    orbs.push({ g, gl, t: -1, from: new T.Vector3(), to: new T.Vector3(), data: null })
  }
  let orbNext = 0
  const meteorM = new T.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 1, blending: T.AdditiveBlending, depthWrite: false })
  const meteor = new T.Mesh(starGeometry(T, 0.5, 0.22, 0.12), meteorM)
  meteor.visible = false
  scene.add(meteor)
  const met = { t: -1, data: null }
  const pops = []
  for (let i = 0; i < 4; i++) {
    const p = kit.glowSprite(0xffffff, 1, 1)
    p.visible = false
    p.renderOrder = 30
    scene.add(p)
    pops.push({ p, t: 1, big: 1 })
  }
  let popNext = 0
  const ringM = new T.MeshBasicMaterial({ color: 0xbff4ff, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })
  const ring = new T.Mesh(new T.RingGeometry(0.6, 0.85, 32), ringM)
  ring.rotation.x = -Math.PI / 2
  scene.add(ring)
  let ringT = -1

  const tmp = new T.Vector3()
  const tmp2 = new T.Vector3()
  const ta = new T.Vector3()
  const tb = new T.Vector3()
  let zoom = 0
  let alive = true
  let camDist = 8.6
  let lastFlick = 0

  const sizeOf = () => FORMS[model.form].size * (1 + model.swell.x * 0.05)
  function hitPoint(v) {
    const sz = sizeOf()
    return v.set(BX - 0.98 * sz, (0.95 + rnd(-0.18, 0.28)) * sz, 0.45)
  }
  function launchQi(e) {
    const q = qiPool[qiNext]
    qiNext = (qiNext + 1) % qiPool.length
    hero.tip.getWorldPosition(q.from)
    hitPoint(q.to)
    q.t = 0
    q.life = e.move === 'leap' ? 0.14 : 0.12
    q.big = (e.move === 'leap' ? 1.7 : e.move === 'flick' ? 0.75 : 1.1) * (e.crit ? 1.3 : 1)
    q.hit = false
    // 往下劈的剑气开口朝下斜，上挑的朝上斜
    q.tilt = e.move === 'leap' ? -0.7 : e.move === 'triple' ? (e.i === 1 ? 0.6 : -0.45) : rnd(-0.35, 0.2)
    q.data = e
    q.m.visible = true
    const col = e.crit ? 0xffd23f : model.tier >= 2 ? 0xffe08a : trailCol
    q.m.material.color.setHex(col)
  }
  function launchOrb(e) {
    const b = orbs[orbNext]
    orbNext = (orbNext + 1) % orbs.length
    hero.tip.getWorldPosition(b.from)
    hitPoint(b.to)
    b.t = 0
    b.data = e
    b.g.visible = true
  }
  function impact(e, at) {
    const crit = !!e.crit
    const heavy = e.move === 'leap' || e.k === 'meteor'
    model.impact(crit, heavy)
    const kc = girl ? [1, 0.55, 0.9] : [0.55, 0.92, 1]
    B.add.burst(at.x, at.y, at.z, [1, 0.92, 0.4], crit || heavy ? 26 : 12, crit ? 5.5 : 4, 0.13, 0.45, -6)
    B.add.burst(at.x, at.y, at.z, kc, crit || heavy ? 14 : 7, 3.5, 0.1, 0.35, -4)
    B.add.burst(at.x, at.y, at.z, [1, 1, 1], 6, 6, 0.07, 0.25, -2)
    const p = pops[popNext]
    popNext = (popNext + 1) % pops.length
    p.p.position.copy(at)
    p.t = 0
    p.big = crit || heavy ? 2.6 : 1.6
    p.p.visible = true
    if (heavy) {
      ring.position.set(BX - 0.4, 0.2, 0.3)
      ringT = 0
    }
    if (crit) zoom = 1
    const sz = sizeOf()
    const kind = crit ? 'crit' : e.move === 'orb' || e.move === 'flick' || e.n > 1 ? 'cyan' : 'gold'
    damage((crit ? '暴击 ' : '') + '-' + e.dmg, kind, BX - 1.55 * sz + rnd(-0.06, 0.06), 0.95 * sz)
  }

  function consume() {
    for (const e of model.ev) {
      if (e.k === 'strike') {
        if (e.move === 'orb') launchOrb(e)
        else launchQi(e)
        if (e.move === 'flick') lastFlick = model.t
      } else if (e.k === 'meteor') {
        if (met.t < 0) {
          met.t = 0
          met.data = { k: 'meteor', dmg: e.dmg, crit: true }
          meteor.visible = true
        }
      } else if (e.k === 'block') {
        tmp.set(HX + 0.8 * HS, 0.66 * HS, 0.4 + 0.3 * HS)
        for (let i = 0; i < 22; i++) B.add.emit({ x: tmp.x, y: tmp.y + rnd(-0.2, 0.2), z: tmp.z, vx: rnd(0.5, 3.5), vy: rnd(-0.5, 2.8), vz: rnd(-1.5, 1.5), color: i % 3 ? [0.65, 0.88, 1] : [1, 1, 1], s: rnd(0.06, 0.11), life: 0.4, g: -6, drag: 2 })
        model.jelly.v += 3
        const [sx, sy] = toScreen(T, camera, tmp2.set(HX + 1.15 * HS, 1.25 * HS, 0.4), stage.w, stage.h) // 盾的右上方，不压姓名牌
        ctx.floatText('格挡！', sx, sy, 'bad')
        model.shake = Math.max(model.shake, 0.06)
      } else if (e.k === 'form') {
        const f = FORMS[Math.min(3, e.i)]
        for (let i = 0; i < 60; i++) B.add.emit({ x: BX + rnd(-1, 1), y: rnd(0.3, 2), z: rnd(-1, 1), vx: rnd(-3, 3), vy: rnd(0.5, 3), vz: rnd(-3, 3), color: f.aura, s: 0.12, life: 0.9, g: -2, drag: 1.5 })
        model.shake = 0.15
        zoom = 1
      } else if (e.k === 'win') {
        zoom = 1
        for (let k = 0; k < 7; k++)
          setTimeout(() => {
            if (!alive) return
            for (let i = 0; i < 50; i++) B.add.emit({ x: BX + rnd(-1, 1), y: rnd(0.3, 2.2), z: rnd(-1, 1), vx: rnd(-3, 3), vy: rnd(1, 4), vz: rnd(-3, 3), color: [[1, 0.85, 0.3], [1, 1, 1], [1, 0.6, 0.85], [0.6, 0.9, 1]][i % 4], s: rnd(0.08, 0.16), life: rnd(1, 1.8), g: -2.5, drag: 1 })
          }, k * 160)
      }
    }
    model.ev.length = 0
  }

  return {
    scene,
    camera,
    resize(w, h) {
      camera.aspect = w / h
      // 镜头距离按画面宽高比算：勇者（含冲刺）到魔王整段都要放得下，竖屏 / 窄窗口就退远一点
      const tv = Math.tan((camera.fov * Math.PI) / 360)
      camDist = Math.max(4.35 / (tv * camera.aspect), 2.35 / tv, 6)
      camera.updateProjectionMatrix()
      const sc = h / 2 / tv
      B.add.setScale(sc)
      B.norm.setScale(sc)
    },
    update(dt0, s) {
      const frozen = model.stop > 0
      const dtA = frozen ? 0 : dt0
      consume()
      const P = heroPose(model)
      const F = FORMS[model.form]
      const sz = sizeOf()
      const melt = model.dead ? clamp((model.dead - 0.3) / 1.4, 0, 1) : 0

      /* ----- 勇者 ----- */
      const face = model.block > 0 ? 'hurt' : model.dead ? 'happy' : model.act || model.tier >= 2 ? 'focus' : 'idle'
      hero.update(P, dtA, model.t, model.block, face)
      const gcol = model.tier >= 3 ? 0xffe36b : model.tier >= 2 ? 0xffc06b : girl ? 0xff9ad8 : 0x8fe9ff
      hero.setGlow(gcol, model.tier / 3)
      if (hero.shadow) hero.shadow.position.x = HX + P.dx * HS
      plate.obj.position.set(HX + 0.75 + P.dx * HS * 0.6, PLATE_Y, 0.4)
      plate.set(player.name, model.tier)
      plate.pulse(model.tier ? Math.abs(Math.sin(model.t * 6)) : 0)
      // 三层刀光：挥剑 / 追加剑气的一瞬间拖出来，顿帧时冻住
      hero.bladeBase.getWorldPosition(ta)
      hero.tip.getWorldPosition(tb)
      const on = (P.swing || model.t - lastFlick < 0.12) && !model.dead
      if (!frozen) {
        const tc = new T.Color(model.tier >= 2 ? 0xffd86b : trailCol)
        ribbons[0].color.copy(tc).multiplyScalar(0.22)
        ribbons[1].color.copy(tc).multiplyScalar(0.6)
        ribbons[2].color.setRGB(0.7, 0.7, 0.7)
        ribbons[0].push(tmp.copy(ta).lerp(tb, 0.15), tmp2.copy(ta).lerp(tb, 1.14), on)
        ribbons[1].push(tmp.copy(ta).lerp(tb, 0.45), tmp2.copy(ta).lerp(tb, 1.05), on)
        ribbons[2].push(tmp.copy(ta).lerp(tb, 0.82), tmp2.copy(tb), on)
      }
      if (model.tier > 0 && Math.random() < 0.3 * model.tier) B.add.emit({ x: tb.x + rnd(-0.15, 0.15), y: tb.y + rnd(-0.1, 0.2), z: tb.z + rnd(-0.15, 0.15), vy: 0.6, color: girl ? [1, 0.75, 0.95] : [0.7, 0.95, 1], s: 0.09, life: 0.5 })

      /* ----- 剑气 ----- */
      for (const q of qiPool) {
        if (!q.m.visible) continue
        q.t += dtA
        const f = q.t / q.life
        q.m.position.lerpVectors(q.from, q.to, Math.min(1, f))
        q.m.rotation.set(0, 0.35, -Math.PI * 0.45 + q.tilt)
        q.m.scale.setScalar(q.big * (0.6 + Math.min(1, f) * 0.55))
        const op = f < 1 ? 0.95 : Math.max(0, 1 - (f - 1) * 6)
        q.m.material.opacity = op
        q.c2.material.opacity = op
        if (f >= 1 && !q.hit) {
          q.hit = true
          impact(q.data, q.to)
        }
        if (f > 1.2) q.m.visible = false
      }
      /* ----- 星光法球：弧线飞行、拖粒子尾巴 ----- */
      for (const b of orbs) {
        if (b.t < 0) continue
        b.t += dtA / 0.24
        const f = Math.min(1, b.t)
        b.g.position.lerpVectors(b.from, b.to, f)
        b.g.position.y += Math.sin(f * Math.PI) * 0.7
        b.g.rotation.z += dtA * 12
        b.gl.material.rotation += dtA * 6
        B.add.emit({ x: b.g.position.x, y: b.g.position.y, z: b.g.position.z, vx: rnd(-0.3, 0.3), vy: rnd(-0.3, 0.3), vz: rnd(-0.3, 0.3), color: girl ? [1, 0.6, 0.9] : [0.5, 0.85, 1], s: 0.13, life: 0.3, g: 0, drag: 3 })
        if (b.t >= 1) {
          b.t = -1
          b.g.visible = false
          impact(b.data, b.to)
        }
      }
      /* ----- 陨星剑气 ----- */
      if (met.t >= 0) {
        met.t += dtA
        const f = Math.min(1, met.t / 0.5)
        meteor.position.set(BX - 2.5 * (1 - f), 6 * (1 - f) + 1.2, 0.4)
        meteor.rotation.z += dtA * 10
        meteor.scale.setScalar(1 + f * 0.4)
        B.add.emit({ x: meteor.position.x, y: meteor.position.y, z: 0.4, vx: rnd(-0.3, 0.3), vy: rnd(0, 0.5), vz: rnd(-0.3, 0.3), color: [1, 0.75, 0.25], s: 0.25, life: 0.5, g: 0, drag: 2 })
        if (f >= 1) {
          meteor.visible = false
          met.t = -1
          impact(met.data, hitPoint(tmp))
          B.add.burst(BX, 1.2, 0.2, [1, 0.85, 0.3], 40, 6, 0.16, 0.8, -5)
        }
      }
      for (const p of pops) {
        if (!p.p.visible) continue
        p.t += dt0 / 0.18
        p.p.scale.setScalar(p.big * (0.4 + p.t))
        p.p.material.opacity = Math.max(0, 1 - p.t)
        if (p.t >= 1) p.p.visible = false
      }
      if (ringT >= 0) {
        ringT += dt0
        const f = ringT / 0.4
        ring.scale.setScalar(1 + f * 2.5)
        ringM.opacity = Math.max(0, 0.8 * (1 - f))
        if (f >= 1) ringT = -1
      }
      /* ----- 伤害数字 ----- */
      for (const d of dmgPool) {
        if (!d.sp.visible) continue
        d.age += dt0
        const f = d.age / d.life
        if (f >= 1) {
          d.sp.visible = false
          continue
        }
        if (d.slot > 3) {
          d.sp.visible = false
          continue
        }
        const pop = f < 0.12 ? 0.55 + (f / 0.12) * 0.7 : 1.25 - Math.min(0.25, (f - 0.12) * 1.2)
        const w = d.w * pop * (1 - d.slot * 0.08) * clamp(camDist / 6.2, 1, 1.6) // 窄窗口镜头退远时字也跟着放大
        d.sp.scale.set(w, w * (160 / 512), 1)
        d.sp.position.x = approach(d.sp.position.x, d.x - d.slot * 0.12, 14, dt0)
        d.sp.position.y = approach(d.sp.position.y, d.y + (d.slot * 0.5 + f * 0.25) * clamp(camDist / 6.2, 1, 1.6), 14, dt0)
        d.sp.material.opacity = (f > 0.72 ? (1 - f) / 0.28 : 1) * (1 - d.slot * 0.15)
      }

      /* ----- 魔王：呼吸、受击纯白闪 + 挤压回弹、皇冠弹跳、阶段造型 ----- */
      const useArt = syncArt(model.form)
      jelly.visible = !useArt
      artSp.visible = artWhite.visible = useArt && melt < 1
      const breath = Math.sin(model.t * 2.6) * 0.04
      const sq = clamp(-model.jelly.x * 0.035, -0.32, 0.32) + breath
      const sx = sz * (1 + sq * 0.6) * (1 - melt)
      const sy = sz * (1 - sq) * (1 - melt * 0.98)
      jelly.scale.set(sx, sy, sx)
      jelly.rotation.z = Math.sin(model.t * 1.7) * 0.04 + model.jelly.x * 0.01
      if (useArt) {
        const W0 = 2.9
        artSp.scale.set(W0 * sx, W0 * art.aspect * sy, 1)
        artWhite.scale.copy(artSp.scale)
        artSp.position.y = artWhite.position.y = Math.max(0, model.hop.x) * 0.03
        artWhite.material.opacity = model.white
      }
      boss.position.x = BX + (model.rage ? Math.sin(model.t * 40) * 0.02 : 0) + model.block * -0.3
      const wh = model.white
      const fl = Math.max(model.flash * 0.35, wh)
      bodyM.color.setRGB(F.body[0] + (1 - F.body[0]) * fl, F.body[1] + (1 - F.body[1]) * fl, F.body[2] + (1 - F.body[2]) * fl)
      bodyM.userData.uAdd.value.setRGB(F.body[0] * 0.1 + wh * 0.9, F.body[1] * 0.1 + wh * 0.9, F.body[2] * 0.1 + wh * 0.9)
      bodyM.opacity = 0.66 + wh * 0.3
      innerM.color.setRGB(F.body2[0] * (1 - wh) + wh, F.body2[1] * (1 - wh) + wh, F.body2[2] * (1 - wh) + wh)
      skirtM.color.setRGB(F.body[0] * 0.75 + wh * 0.6, F.body[1] * 0.75 + wh * 0.6, F.body[2] * 0.75 + wh * 0.6)
      browM.color.setRGB(F.body[0] * 0.35, F.body[1] * 0.35, F.body[2] * 0.35)
      const pulse = 0.85 + Math.sin(model.t * 5) * 0.15
      coreM.color.setRGB(Math.min(1, F.core[0] * pulse + wh), Math.min(1, F.core[1] * pulse + wh), Math.min(1, F.core[2] * pulse + wh))
      coreGlow.material.color.setRGB(F.core[0], F.core[1], F.core[2])
      coreGlow.material.opacity = (0.45 + fl * 0.4) * (1 - melt)
      core.rotation.y += dtA * 1.5
      core.scale.setScalar(1 + Math.sin(model.t * 5) * 0.06 + fl * 0.15)
      // 皇冠：受击往上弹、左右晃；阵亡时飞上天转圈
      crownPivot.position.y = 1.86 + Math.max(0, model.hop.x) * 0.045 + (model.dead ? Math.min(2, model.dead) * 0.8 : 0)
      crown.rotation.z = -0.15 + clamp(model.crown.x * 0.03, -0.35, 0.35)
      crown.rotation.y += dtA * (model.dead ? 6 : 0.3)
      crownPivot.scale.setScalar(model.form >= 3 ? 1.35 : 1)
      setStageSky(model.form)
      for (let i = 0; i < 4; i++) forms[i].visible = model.form === i
      // 表情
      const fk = model.dead ? 'down' : wh > 0.5 || model.flash > 0.7 ? 'hurt' : model.form >= 2 || model.rage ? 'rage' : model.form >= 1 ? 'angry' : model.t - model.lastHit < 1.2 ? 'angry' : 'calm'
      const ft = faceOf(model.form)[fk]
      if (faceM.map !== ft) {
        faceM.map = ft
        faceM.needsUpdate = true
      }
      const browTilt = fk === 'calm' ? 0.12 : fk === 'hurt' ? -0.25 : fk === 'down' ? -0.35 : 0.36
      for (const b of brows) b.pivot.rotation.z = approach(b.pivot.rotation.z, b.s * -browTilt, 10, dt0)
      // 各阶段造型件动画
      if (model.form === 0) {
        bubbles.forEach((u, i) => {
          const k = (model.t * u.sp + u.ph) % 1
          bubDummy.position.set(u.x * (1 - k * 0.5), 0.25 + k * 1.3, u.z)
          bubDummy.scale.setScalar(u.s)
          bubDummy.updateMatrix()
          bubIM.setMatrixAt(i, bubDummy.matrix)
          bubIM.setColorAt(i, bubCol.setRGB(0.92, 1, 0.85).multiplyScalar(0.6 * Math.sin(k * Math.PI)))
        })
        bubIM.instanceMatrix.needsUpdate = true
        if (bubIM.instanceColor) bubIM.instanceColor.needsUpdate = true
      }
      for (let i = 0; i < orbit.length; i++) {
        const r = orbit[i]
        r.visible = model.form === 1 && melt < 0.5 && !useArt
        const a = model.t * 0.9 + (i / orbit.length) * TAU
        r.position.set(Math.cos(a) * 1.5 * sz, 0.6 + Math.sin(model.t * 2 + i) * 0.25 + i * 0.22, Math.sin(a) * 1.0 * sz)
        r.rotation.set(model.t + i, model.t * 0.7, 0)
      }
      if (model.form === 2) for (const w of wings) {
        const fl2 = Math.sin(model.t * 5.5) * 0.35
        w.pv.rotation.set(0, w.s * (0.5 + fl2 * 0.5), w.s * (0.25 + fl2))
      }
      if (model.form === 3) {
        const pa = capeG.attributes.position
        for (let i = 0; i < pa.count; i++) {
          const x0 = capeBase[i * 3]
          const y0 = capeBase[i * 3 + 1]
          const v = -y0 / 1.7
          pa.setXYZ(i, x0 * (1 + v * 0.3), y0, -v * v * 0.35 + Math.sin(model.t * 2.6 + v * 4 + x0 * 2) * 0.06 * v)
        }
        pa.needsUpdate = true
        runeRings[0].rotation.z += dtA * 0.8
        runeRings[1].rotation.z -= dtA * 0.6
      }
      if (model.form >= 2 && Math.random() < 0.5) B.norm.emit({ x: BX + rnd(-1, 1), y: rnd(0.1, 0.5), z: rnd(-0.6, 0.8), vy: rnd(0.3, 0.8), color: [0.1, 0.04, 0.14], s: rnd(0.4, 0.7), life: 1.2, grow: 0.8, a: 0.45 })
      mcM.color.setRGB(F.aura[0], F.aura[1], F.aura[2])
      mcM.opacity = (0.5 + Math.sin(model.t * 3) * 0.12) * (1 - melt)
      mc.rotation.z += dtA * 0.4
      mc2.rotation.z -= dtA * 0.7
      mc.scale.setScalar(sz)
      mc2.scale.setScalar(sz)
      // 头顶血条：跟着魔王头顶（立绘按图高），阵亡后淡出
      const topY = useArt ? 2.9 * art.aspect * sy : 2.28 * sy
      const [hx, hy] = toScreen(T, camera, tmp.set(BX, topY + 0.15, 0), stage.w, stage.h)
      hud.place(hx, hy, stage.w, stage.h)
      hud.set(model.form, model.hp, model.lag, model.rage, melt < 0.4)
      // 解体成星光
      if (model.dead && melt < 1 && Math.random() < 0.9) {
        for (let i = 0; i < 4; i++) B.add.emit({ x: BX + rnd(-1, 1) * sz, y: rnd(0.2, 1.8) * sz, z: rnd(-1, 1), vx: rnd(-0.6, 0.6), vy: rnd(1, 3), vz: rnd(-0.6, 0.6), color: [[1, 0.85, 0.3], [1, 1, 1], F.aura][i % 3], s: rnd(0.08, 0.15), life: 1.4, g: 0.5, drag: 1 })
      }

      /* ----- 环境：漂浮微光、火盆、水晶、旗帜、传送门 ----- */
      if (Math.random() < 0.5) B.add.emit({ x: rnd(-6, 6), y: rnd(0, 0.5), z: rnd(-2, 2), vx: rnd(-0.1, 0.1), vy: rnd(0.2, 0.5), vz: 0, color: F.aura, s: rnd(0.04, 0.08), life: rnd(2, 4), g: 0, drag: 0, a: 0.7 })
      for (const t of torches) {
        const f = 1 + Math.sin(model.t * 13 + t.ph) * 0.12 + Math.sin(model.t * 29 + t.ph) * 0.06
        t.flame.scale.set(f, 1 + (f - 1) * 2, f)
        t.glow.material.opacity = 0.5 * f
        if (Math.random() < 0.15) B.add.emit({ x: t.g.position.x + rnd(-0.1, 0.1), y: 2.1, z: t.g.position.z, vx: rnd(-0.1, 0.1), vy: rnd(0.5, 1), vz: 0.05, color: [1, 0.6, 0.25], s: 0.05, life: 0.8, g: 0.3 })
      }
      crystals.forEach((c, i) => {
        const u = c.userData
        const a = u.a + model.t * 0.08
        c.position.set(Math.cos(a) * u.r, u.y + Math.sin(model.t * 1.3 + u.a) * 0.25, Math.sin(a) * u.r * 0.5 - 3)
        c.rotation.y += dt0 * 0.8
        c.updateMatrix()
        crysIM.setMatrixAt(i, c.matrix)
        crysGlowPos.set([c.position.x, c.position.y, c.position.z], i * 3)
      })
      crysIM.instanceMatrix.needsUpdate = true
      crysGlowG.attributes.position.needsUpdate = true
      for (const b of banners) {
        const p = b.geometry.attributes.position
        for (let i = 0; i < p.count; i++) {
          const y = p.getY(i)
          p.setZ(i, Math.sin(model.t * 2.4 + y * 2.5) * 0.06 * (0.95 - y / 1.9))
        }
        p.needsUpdate = true
      }
      runeRing.material.opacity = 0.35 + Math.sin(model.t * 2) * 0.12 + model.tier * 0.08
      portal.material.color.setRGB(F.aura[0] * 0.6, F.aura[1] * 0.5, F.aura[2])
      portal.material.opacity = 0.35 + Math.sin(model.t * 1.6) * 0.08
      const k = model.dead ? 4 : clamp(model.disp * 4 - 0.5, 0, 3)
      const c = paletteAt(PAL, k)
      applyAtmos(B, c)
      point.color.setRGB(c.pt[0], c.pt[1], c.pt[2])
      point.intensity = 1.0 + Math.sin(model.t * 11) * 0.1 + Math.sin(model.t * 23) * 0.05

      /* ----- 镜头：正面略俯视；暴击、变身时推近、命中轻震 ----- */
      zoom = approach(zoom, 0, 2.5, dt0)
      const cx = 0.2 + Math.sin(model.t * 0.3) * 0.15
      const d = camDist * (1 - zoom * 0.1)
      camera.position.set(cx - zoom * 0.2, 1.55 + d * 0.17, d)
      const sh = model.shake
      if (sh > 0) camera.position.add(tmp.set(rnd(-1, 1) * sh, rnd(-1, 1) * sh, 0))
      camera.lookAt(0.2, 1.5, 0)
      B.sky.position.copy(camera.position)
      B.add.update(dt0)
      B.norm.update(dt0)
    },
    dispose() {
      alive = false
      hud.dispose()
      hero.dispose()
      K3.dispose()
      for (const set of faceSets) if (set) for (const t of Object.values(set)) t.dispose()
      for (const t of stageTex) if (t) t.dispose()
      for (const d of dmgPool) d.t.dispose()
      if (art.tex) art.tex.dispose()
      if (art.wtex) art.wtex.dispose()
    }
  }
}
