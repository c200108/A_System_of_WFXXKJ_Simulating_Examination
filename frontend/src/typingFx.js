/**
 * 打字页的界面效果（2.30.0「趣味轻游」界面）：/dazi 和学生平台的打字页共用。
 *
 * 只管看和听，不碰计分：按键音效（可开关，记在本机）、连击提示、结束撒彩带、
 * 练习中每两秒记一次实时速度画成绩卡上的曲线、英文打字时提示下一个键该哪根手指按。
 * 音效用 WebAudio 现合成，不带音频文件；浏览器不支持就静音。
 */
import { reactive, ref } from 'vue'

// 哪根手指管哪个键（和 KeyboardTutor 的标准指法一致）
const FINGER_KEYS = {
  lp: '`1qaz', lr: '2wsx', lm: '3edc', li: '45rtfgvb',
  ri: '67yuhjnm', rm: '8ik,', rr: '9ol.', rp: "0-=p[]\\;'/", th: ' '
}
const FINGER_NAME = {
  lp: '左手小指', lr: '左手无名指', lm: '左手中指', li: '左手食指',
  ri: '右手食指', rm: '右手中指', rr: '右手无名指', rp: '右手小指', th: '大拇指'
}
const FINGER_OF = {}
for (const [f, ks] of Object.entries(FINGER_KEYS)) for (const k of ks) if (!FINGER_OF[k]) FINGER_OF[k] = f
export const FINGERS = Object.keys(FINGER_NAME).map(k => ({ k, name: FINGER_NAME[k] }))
export const fingerOf = ch => FINGER_OF[(ch || '').toLowerCase()] || ''

const SOUND_KEY = 'typingSound'

export function createTypingFx() {
  const sound = ref(localStorage.getItem(SOUND_KEY) === '1')
  const combo = reactive({ n: 0, best: 0, show: false, label: '' })
  const samples = ref([])
  let ctx = null
  let comboTimer = null

  function audio() {
    if (!ctx) {
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)()
      } catch {
        ctx = null
      }
    }
    return ctx
  }

  function noise(t, dur, freq, q, gain) {
    const n = Math.max(1, Math.floor(ctx.sampleRate * dur))
    const buf = ctx.createBuffer(1, n, ctx.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3)
    const src = ctx.createBufferSource()
    src.buffer = buf
    const f = ctx.createBiquadFilter()
    f.type = 'bandpass'
    f.frequency.value = freq
    f.Q.value = q
    const g = ctx.createGain()
    g.gain.value = gain
    src.connect(f).connect(g).connect(ctx.destination)
    src.start(t)
  }

  function tone(t, freq, dur, gain, type = 'sine') {
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, t)
    o.frequency.exponentialRampToValueAtTime(freq * 0.6, t + dur)
    g.gain.setValueAtTime(gain, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g).connect(ctx.destination)
    o.start(t)
    o.stop(t + dur)
  }

  function play(good, force = false) {
    if ((!sound.value && !force) || !audio()) return
    try {
      const t = ctx.currentTime
      if (good) {
        const r = 0.9 + Math.random() * 0.2
        noise(t, 0.03, 2000 * r, 1.3, 0.7)
        tone(t, 150, 0.05, 0.12)
      } else {
        tone(t, 190, 0.12, 0.12, 'triangle')
      }
    } catch {
      /* 声卡不可用就算了 */
    }
  }

  function toggleSound() {
    sound.value = !sound.value
    localStorage.setItem(SOUND_KEY, sound.value ? '1' : '0')
    if (sound.value) play(true, true)
  }

  /** 输入框里多了一个字：good 表示打对 */
  function hit(good) {
    play(good)
    if (!good) {
      combo.n = 0
      return
    }
    combo.n++
    combo.best = Math.max(combo.best, combo.n)
    if (combo.n % 20 === 0) {
      combo.label = `连击 ×${combo.n}`
      combo.show = true
      clearTimeout(comboTimer)
      comboTimer = setTimeout(() => (combo.show = false), 1100)
    }
  }

  function resetRun() {
    combo.n = 0
    combo.best = 0
    combo.show = false
    samples.value = []
  }

  /**
   * 成绩卡上的速度曲线。samples 由页面每 2 秒记一次 { t: 第几秒, c: 已打对几个字 }。
   * 曲线画的是瞬时速度：每个点取它前 6 秒里打对的字折成字/分（窗口太短会一跳一跳，太长就成了平均速度）。
   * final 是交卷那一刻 { avg: 成绩卡上的速度, t: 用时秒, c: 打对字数 }，补上最后不满 2 秒的那一截，平均速度画成虚线。
   * 坐标都按 0~100 的百分比给：折线用拉伸的 svg 画，文字和圆点用 HTML 盖在上面，卡片多宽字都不会被压扁。
   */
  function chart(final = {}) {
    // 错位那几秒不算数（2.34.2）：光标点到前面多打一个字，后面整串错位，对的字一下掉光；删掉又一下全对回来。
    // 按原数算，改回来那几秒会冒出几千字/分的尖峰。所以对的字比之前最多时少的点（错位中）先跳过，
    // 等改回来后，这段时间里多打的字按时间平均摊回去；到交卷都没改回来就按之前最多的算（和服务端限速同一个口径）
    const raw = [{ t: 0, c: 0 }]
    let gap = []
    for (const p of samples.value) {
      const prev = raw[raw.length - 1]
      if (p.c < prev.c) {
        gap.push(p.t)
        continue
      }
      for (const t of gap) raw.push({ t, c: prev.c + ((p.c - prev.c) * (t - prev.t)) / (p.t - prev.t) })
      gap = []
      raw.push({ t: p.t, c: p.c })
    }
    for (const t of gap) raw.push({ t, c: raw[raw.length - 1].c })
    const last = raw[raw.length - 1]
    if (final.t != null && final.c >= last.c && final.t > last.t + 0.5) raw.push({ t: final.t, c: final.c })
    if (raw.length < 3) return null
    const WIN = 6
    const pts = []
    for (let i = 1; i < raw.length; i++) {
      const p = raw[i]
      let j = i - 1
      while (j > 0 && p.t - raw[j].t < WIN) j--
      const dt = p.t - raw[j].t
      pts.push({ t: p.t, v: dt > 0 ? Math.max(0, Math.round(((p.c - raw[j].c) / dt) * 60)) : 0 })
    }
    const T = Math.max(pts[pts.length - 1].t, 1)
    const avg = Math.max(0, Math.round(final.avg || 0))
    let peak = pts[0]
    for (const p of pts) if (p.v > peak.v) peak = p
    // 纵轴取整：最多 4 格，顶上留一点给「最高」的字
    const want = Math.max(10, peak.v, avg) * 1.18
    const step = [1, 2, 3, 4, 5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200, 250, 300, 400, 500].find(s => want / s <= 4) || 1000
    const top = Math.ceil(want / step) * step
    const X = t => (t / T) * 100
    const Y = v => 100 - (v / top) * 100
    const f = n => n.toFixed(2)
    const line = pts.map(p => `${f(X(p.t))},${f(Y(p.v))}`).join(' ')
    const x0 = f(X(pts[0].t))
    const mmss = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
    const yTicks = []
    for (let v = 0; v <= top + 1e-6; v += step) yTicks.push({ v, y: Y(v) })
    const px = X(peak.t)
    return {
      line,
      area: `${x0},100 ${line} 100,100`,
      peak: { v: peak.v, x: px, y: Y(peak.v), at: mmss(peak.t), side: px > 78 ? 'r' : px < 22 ? 'l' : 'c' },
      avg: avg ? { v: avg, y: Y(avg), side: px > 60 ? 'l' : 'r' } : null,
      yTicks,
      xTicks: [0, T / 2, T].map(t => ({ x: X(t), label: mmss(t) }))
    }
  }

  /** 撒彩带：一块临时 canvas，播完就拿掉 */
  function confetti() {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const cv = document.createElement('canvas')
    cv.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;pointer-events:none;z-index:3000'
    document.body.appendChild(cv)
    const c = cv.getContext('2d')
    const W = (cv.width = innerWidth)
    const H = (cv.height = innerHeight)
    const cols = ['#ffb020', '#ff5d7a', '#4f8cff', '#3ad29f', '#a26bff']
    const P = Array.from({ length: 150 }, () => ({
      x: W / 2 + (Math.random() - 0.5) * 240,
      y: H * 0.45,
      vx: (Math.random() - 0.5) * 16,
      vy: -Math.random() * 16 - 6,
      r: Math.random() * 6.28,
      vr: (Math.random() - 0.5) * 0.4,
      w: 6 + Math.random() * 6,
      h: 4 + Math.random() * 4,
      c: cols[Math.floor(Math.random() * cols.length)]
    }))
    let f = 0
    const step = () => {
      c.clearRect(0, 0, W, H)
      for (const p of P) {
        p.vy += 0.45
        p.vx *= 0.985
        p.x += p.vx
        p.y += p.vy
        p.r += p.vr
        c.save()
        c.translate(p.x, p.y)
        c.rotate(p.r)
        c.scale(1, Math.cos(f * 0.2 + p.r))
        c.fillStyle = p.c
        c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
        c.restore()
      }
      if (++f < 170) requestAnimationFrame(step)
      else cv.remove()
    }
    requestAnimationFrame(step)
  }

  function dispose() {
    clearTimeout(comboTimer)
    try {
      ctx?.close()
    } catch {
      /* 已关 */
    }
  }

  return { sound, toggleSound, combo, hit, resetRun, samples, chart, confetti, dispose }
}
