/**
 * 勇者斗魔王：3D（boss.js）和 2D 兜底（boss2d.js）共用的部分，不依赖 three.js。
 *
 *   FORMS        四个阶段的名字、配色、体型
 *   ACTS         勇者四种招式的关键帧（剑角、握剑点、身体位移、前倾），heroPose() 按模型状态插值
 *   bossHud()    魔王头顶的独立血条（DOM 叠层：阶段名、剩余百分比、白色缓降残血条、四颗阶段宝石），
 *                同时给画面挂上「顶部安全区」样式：过关横幅固定在画面顶部正中，不再压住勇者头顶的姓名牌
 *   paintDamage  伤害飘字：黑色粗描边 + 亮金 / 亮青渐变大号数字（暴击更大），灰砖墙上也看得清
 */
import { clamp } from './util'

/* ================= 四个阶段 ================= */
export const FORMS = [
  { name: '翡翠史莱姆领主', body: [0.26, 0.8, 0.46], body2: [0.7, 1, 0.62], core: [0.82, 1, 0.62], aura: [0.45, 1, 0.55], iris: '#ffe24a', size: 1.0, bar: ['#b6ff8a', '#2fbf55'] },
  { name: '烈焰岩魔', body: [1, 0.42, 0.16], body2: [1, 0.82, 0.38], core: [1, 0.92, 0.5], aura: [1, 0.58, 0.22], iris: '#fff36b', size: 1.12, bar: ['#ffd36b', '#ff5a1a'] },
  { name: '暗影魔龙王', body: [0.3, 0.17, 0.52], body2: [0.62, 0.42, 0.95], core: [0.98, 0.45, 1], aura: [0.72, 0.38, 1], iris: '#ff5ad8', size: 1.24, bar: ['#d8a2ff', '#7b36ff'] },
  { name: '终极紫晶魔王', body: [0.66, 0.32, 0.95], body2: [1, 0.74, 1], core: [1, 0.94, 0.62], aura: [1, 0.8, 0.4], iris: '#ffd23f', size: 1.36, bar: ['#ff9ad0', '#d0207a'] }
]

/* ================= 招式关键帧 =================
 * 坐标系：x 朝魔王、y 向上，单位 = 勇者身高的约 2/3（3D 里乘角色缩放，2D 里乘像素尺寸）。
 * 每个关键帧 [进度, 剑角(度，0 = 水平指向魔王、90 = 竖直向上), 握剑点 x, 握剑点 y, 身体前移, 身体上抬, 前倾(弧度，负 = 往魔王方向压)]
 * hits：这一招在哪些进度打出剑气（三连斩打三下）；cuts：哪几段是真正的「出刀」（只在这几段拖刀光，举剑蓄力时不拖）
 */
const IDLE = [36, 0.24, 0.6, 0, 0, -0.05]
export const ACTS = {
  dash: { name: '前冲斩', dur: 0.34, hits: [0.44], cuts: [[0.26, 0.62]], keys: [[0, ...IDLE], [0.24, 118, 0.04, 0.98, 0.22, 0, 0.12], [0.48, -38, 0.46, 0.5, 0.72, 0, -0.28], [0.72, -24, 0.4, 0.53, 0.6, 0, -0.2], [1, ...IDLE]] },
  leap: { name: '跃空重劈', dur: 0.56, hits: [0.72], cuts: [[0.52, 0.84]], keys: [[0, ...IDLE], [0.28, 132, 0.0, 1.0, 0.35, 0.72, 0.15], [0.5, 150, -0.02, 1.06, 0.75, 0.92, 0.1], [0.72, -52, 0.46, 0.42, 1.05, 0, -0.36], [0.86, -42, 0.44, 0.45, 0.95, 0, -0.3], [1, ...IDLE]] },
  triple: { name: '三连斩', dur: 0.5, hits: [0.26, 0.46, 0.76], cuts: [[0.13, 0.32], [0.3, 0.48], [0.62, 0.82]], keys: [[0, ...IDLE], [0.12, 112, 0.08, 0.92, 0.18, 0, 0.08], [0.28, -32, 0.44, 0.5, 0.42, 0, -0.25], [0.46, 98, 0.36, 0.88, 0.5, 0, -0.05], [0.6, 124, 0.1, 0.96, 0.5, 0, 0.08], [0.78, -42, 0.46, 0.5, 0.68, 0, -0.3], [1, ...IDLE]] },
  orb: { name: '星光法球', dur: 0.38, hits: [0.5], cuts: [[0.32, 0.6]], keys: [[0, ...IDLE], [0.3, 24, 0.02, 0.74, -0.1, 0, 0.1], [0.52, 6, 0.54, 0.7, 0.22, 0, -0.15], [0.72, 8, 0.48, 0.7, 0.18, 0, -0.12], [1, ...IDLE]] }
}
const BLOCK = [72, 0.3, 0.8, -0.16, 0, 0.14]
const CHEER = [96, 0.08, 1.12, 0, 0, 0.05]
const ease = t => t * t * (3 - 2 * t)

function sample(keys, t) {
  let i = 0
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++
  const a = keys[i]
  const b = keys[i + 1]
  const f = ease(clamp((t - a[0]) / Math.max(1e-6, b[0] - a[0]), 0, 1))
  const out = []
  for (let k = 1; k < a.length; k++) out.push(a[k] + (b[k] - a[k]) * f)
  return out
}
function mix(a, b, f) {
  return a.map((v, i) => v + (b[i] - v) * f)
}

/** 勇者此刻的姿势：{ phi 剑角(弧度), gx, gy 握剑点, dx, dy 身体位移, lean 前倾, swing 是否在挥剑, breathe } */
export function heroPose(m) {
  const t = m.t
  let p = IDLE.slice()
  p[0] += Math.sin(t * 2.2) * 4
  p[2] += Math.sin(t * 2.2) * 0.012
  let swing = false
  if (m.act) {
    const A = ACTS[m.act.k]
    p = sample(A.keys, m.act.t)
    swing = A.cuts.some(c => m.act.t >= c[0] && m.act.t <= c[1])
  }
  if (m.block > 0) p = mix(p, BLOCK, Math.min(1, m.block * 2.2))
  if (m.dead) {
    const hop = Math.abs(Math.sin(m.t * 5)) * 0.18
    p = mix(p, CHEER, Math.min(1, m.dead * 3))
    p[4] += hop
  }
  return { phi: (p[0] * Math.PI) / 180, gx: p[1], gy: p[2], dx: p[3], dy: p[4], lean: p[5], swing, breathe: Math.sin(t * 2.2) }
}

/* ================= 横幅文字 ================= */
// 和 v1 一样：「第 N 关 ★★☆ 速度…」由引擎的过关提示条显示，横幅只说魔王怎么了（一行）
export function stageBanner(i) {
  if (i >= 4) return '魔王被打败了！'
  return `魔王变身：${FORMS[i].name}！`
}

/* ================= 伤害飘字 ================= */
/**
 * 在一块画布上画伤害数字。kind：'gold' 普通、'cyan' 法球 / 连斩小伤害、'crit' 暴击（更大、带光晕）。
 * 返回实际用到的宽高（像素），方便 3D 里按比例缩放精灵。
 */
export function paintDamage(x, W, H, text, kind) {
  x.clearRect(0, 0, W, H)
  const crit = kind === 'crit'
  const fs = Math.round(H * (crit ? 0.62 : 0.52))
  x.font = `900 ${fs}px "Arial Black","Microsoft YaHei","PingFang SC",Arial,sans-serif`
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.lineJoin = 'round'
  x.miterLimit = 2
  const cx = W / 2
  const cy = H * 0.54
  // 外层黑色粗描边（两层：先一圈半透明的宽边当阴影，再一圈实心黑边）
  x.lineWidth = fs * 0.36
  x.strokeStyle = 'rgba(0,0,0,.45)'
  x.strokeText(text, cx + fs * 0.04, cy + fs * 0.07)
  x.lineWidth = fs * 0.26
  x.strokeStyle = '#0b0710'
  x.strokeText(text, cx, cy)
  const g = x.createLinearGradient(0, cy - fs * 0.5, 0, cy + fs * 0.5)
  if (kind === 'cyan') {
    g.addColorStop(0, '#f2ffff')
    g.addColorStop(0.45, '#6ff4ff')
    g.addColorStop(1, '#16a8ff')
  } else if (crit) {
    g.addColorStop(0, '#ffffff')
    g.addColorStop(0.3, '#fff27a')
    g.addColorStop(0.7, '#ffb21a')
    g.addColorStop(1, '#ff6a00')
  } else {
    g.addColorStop(0, '#fffbd0')
    g.addColorStop(0.45, '#ffe03a')
    g.addColorStop(1, '#ffa400')
  }
  if (crit) {
    x.shadowColor = 'rgba(255,170,40,.9)'
    x.shadowBlur = fs * 0.35
  }
  x.fillStyle = g
  x.fillText(text, cx, cy)
  x.shadowBlur = 0
  // 上半截一道高光
  x.save()
  x.beginPath()
  x.rect(0, cy - fs * 0.55, W, fs * 0.38)
  x.clip()
  x.fillStyle = 'rgba(255,255,255,.35)'
  x.fillText(text, cx, cy)
  x.restore()
  return { w: Math.min(W, x.measureText(text).width + fs * 0.4), h: fs * 1.3 }
}

/* ================= 血条（DOM 叠层）；过关提示条挪到画面最上面，不压血条 ================= */
const CSS = `
.gstage .gview.tq-boss .toast{top:12px}
.gstage .gview.tq-boss .banner{top:70px;font-size:var(--tqb-fs,24px)}
.gstage.narrow .gview.tq-boss .toast{left:12px;transform:none}
.tq-bhud{position:absolute;left:0;top:0;transform:translate(-50%,-100%);pointer-events:none;z-index:3;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;opacity:0;transition:opacity .3s}
.tq-bhud.on{opacity:1}
.tq-bhud .hd{display:flex;align-items:flex-end;justify-content:space-between;gap:6px;margin:0 4px 3px}
.tq-bhud .nm{flex:none;padding:2px 9px 3px 4px;border-radius:9px;background:rgba(18,10,24,.78);box-shadow:0 0 0 1.5px rgba(255,255,255,.28);color:#fff;font-weight:900;font-size:var(--tqh-fs,15px);letter-spacing:.5px;white-space:nowrap;text-shadow:-2px 0 0 #120a18,2px 0 0 #120a18,0 -2px 0 #120a18,0 2px 0 #120a18,-1.5px -1.5px 0 #120a18,1.5px 1.5px 0 #120a18,-1.5px 1.5px 0 #120a18,1.5px -1.5px 0 #120a18,0 3px 4px rgba(0,0,0,.5)}
.tq-bhud .ph{display:inline-block;margin-right:5px;padding:1px 6px;border-radius:7px;font-size:.72em;vertical-align:2px;color:#2a1600;background:linear-gradient(#fff3b0,#ffc63a);box-shadow:0 0 0 1.5px #120a18;text-shadow:none}
.tq-bhud .pc{position:absolute;right:9px;top:50%;transform:translateY(-50%);line-height:1;z-index:1;color:#fff;font-weight:900;font-size:calc(var(--tqh-bh,16px) - 2px);font-family:"Arial Black",Arial,sans-serif;text-shadow:-2px 0 0 #120a18,2px 0 0 #120a18,0 -2px 0 #120a18,0 2px 0 #120a18,0 3px 4px rgba(0,0,0,.5)}
.tq-bhud .bar{position:relative;height:var(--tqh-bh,16px);border-radius:999px;background:linear-gradient(#1c0f24,#3a2440);box-shadow:0 0 0 2px #120a18,0 0 0 4px #e9c25a,0 0 0 5.5px #120a18,0 5px 10px rgba(0,0,0,.45),inset 0 3px 5px rgba(0,0,0,.6);overflow:hidden}
.tq-bhud .bar i{position:absolute;left:0;top:0;bottom:0;border-radius:999px}
.tq-bhud .lag{background:linear-gradient(#ffffff,#ffe9e9);opacity:.95}
.tq-bhud .fill{background:linear-gradient(180deg,var(--c1),var(--c2));box-shadow:inset 0 -3px 0 rgba(0,0,0,.25),inset 0 2px 0 rgba(255,255,255,.55)}
.tq-bhud .gl{position:absolute;left:5px;right:5px;top:2px;height:32%;border-radius:999px;background:rgba(255,255,255,.38)}
.tq-bhud .tk{position:absolute;top:0;bottom:0;width:2px;background:rgba(18,10,24,.55)}
.tq-bhud .pips{display:flex;flex:none;gap:5px;margin:0 6px 5px auto}
.tq-bhud .pips b{width:8px;height:8px;transform:rotate(45deg);border-radius:2px;background:linear-gradient(135deg,#fff7c0,#ffc63a 60%,#b07800);box-shadow:0 0 0 1.5px #120a18}
.tq-bhud .pips b.off{background:#4a3a52;opacity:.7}
.tq-bhud.narrow .pips{display:none}
.tq-bhud.narrow .ph{margin-right:3px;padding:1px 4px}
.tq-bhud.narrow .ph .full{display:none}
.tq-bhud.rage .bar{animation:tqb-rage .5s ease-in-out infinite alternate}
.tq-bhud.hit .bar{transform:translateY(-1px)}
@keyframes tqb-rage{from{box-shadow:0 0 0 2px #120a18,0 0 0 4px #ff4d5e,0 0 0 5.5px #120a18,0 0 14px rgba(255,60,80,.6)}to{box-shadow:0 0 0 2px #120a18,0 0 0 4px #ffd23f,0 0 0 5.5px #120a18,0 0 4px rgba(255,60,80,.2)}}
`
let cssDone = false
function injectCss() {
  if (cssDone || typeof document === 'undefined') return
  cssDone = true
  const s = document.createElement('style')
  s.setAttribute('data-tq', 'boss')
  s.textContent = CSS
  document.head.appendChild(s)
}

/**
 * 魔王血条。host = 画布（3D 或 2D），挂到它所在的 .gview 上。
 * place(px, py, W, H)：px, py = 魔王头顶在画面里的像素坐标；血条底边放在它上方，左右、上下都夹在画面安全区里。
 */
export function bossHud(host) {
  injectCss()
  const view = host && host.closest ? host.closest('.gview') : null
  const el = document.createElement('div')
  el.className = 'tq-bhud'
  el.innerHTML = '<div class="hd"><span class="nm"><span class="ph"></span><span class="tx"></span></span><span class="pips"><b></b><b></b><b></b><b></b></span></div><div class="bar"><i class="lag"></i><i class="fill"></i><span class="gl"></span><span class="pc"></span><span class="tk" style="left:25%"></span><span class="tk" style="left:50%"></span><span class="tk" style="left:75%"></span></div>'
  if (view) {
    view.classList.add('tq-boss')
    view.appendChild(el)
  }
  const q = s => el.querySelector(s)
  const ph = q('.ph')
  const tx = q('.tx')
  const pc = q('.pc')
  const lag = q('.lag')
  const fill = q('.fill')
  const pips = el.querySelectorAll('.pips b')
  let key = ''
  let posKey = ''
  return {
    el,
    /** form 0~3，hp 本阶段剩余 0~1，lagHp 白色残血，rage 最后时刻闪红 */
    set(form, hp, lagHp, rage, show) {
      const F = FORMS[form]
      const pct = Math.max(0, Math.ceil(hp * 100 - 1e-6))
      const k = [form, Math.round(hp * 1000), Math.round(lagHp * 1000), rage ? 1 : 0, show ? 1 : 0].join('|')
      if (k === key) return
      key = k
      // 窄画面只显示「1/4」，把位置让给魔王名字（名字永远完整显示，不加省略号）
      ph.innerHTML = `<span class="full">第 </span>${form + 1}/4<span class="full"> 阶段</span>`
      tx.textContent = F.name
      pc.textContent = pct + '%'
      fill.style.setProperty('--c1', F.bar[0])
      fill.style.setProperty('--c2', F.bar[1])
      fill.style.width = clamp(hp, 0, 1) * 100 + '%'
      lag.style.width = clamp(Math.max(hp, lagHp), 0, 1) * 100 + '%'
      for (let i = 0; i < 4; i++) pips[i].className = i < 4 - form ? '' : 'off'
      el.classList.toggle('rage', !!rage)
      el.classList.toggle('on', !!show)
    },
    place(px, py, W, H) {
      const w = Math.round(clamp(W * 0.46, 190, 300))
      const fs = Math.round(clamp(W / 34, 12, 16))
      const bh = Math.round(clamp(W / 46, 13, 19))
      const half = w / 2 + 10
      const x = Math.round(clamp(px, half, W - half))
      // 顶部留给过关提示条（画面最上面）和横幅（再往下一行），血条顶端不进这块，也不压姓名牌
      const minBottom = 104 + fs + bh
      const y = Math.round(clamp(py - 14, minBottom, H - 80))
      const k = [x, y, w, fs, bh].join('|')
      if (k === posKey) return
      posKey = k
      el.style.width = w + 'px'
      el.classList.toggle('narrow', w < 250)
      el.style.left = x + 'px'
      el.style.top = y + 'px'
      el.style.setProperty('--tqh-fs', fs + 'px')
      el.style.setProperty('--tqh-bh', bh + 'px')
      if (view) view.style.setProperty('--tqb-fs', Math.round(clamp(W / 26, 16, 26)) + 'px')
    },
    dispose() {
      el.remove()
      if (view && !view.querySelector('.tq-bhud')) {
        view.classList.remove('tq-boss')
        view.style.removeProperty('--tqb-fs')
      }
    }
  }
}
