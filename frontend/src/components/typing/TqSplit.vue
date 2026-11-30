<template>
  <!-- 专注模式关掉后的左右分栏：左边打字，右边小游戏，中间可拖的圆角按钮。只管布局，不碰打字逻辑 -->
  <div ref="stage" class="tq-split" :class="{ on }">
    <div ref="left" class="tq-left"><slot /></div>
    <div
      v-if="on"
      ref="gut"
      class="tq-gutter"
      role="separator"
      aria-orientation="vertical"
      tabindex="0"
      aria-label="拖动调整左右宽度"
      title="拖动调整左右宽度，双击复原，方向键微调"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
      @dblclick="reset"
      @keydown="key"
    >
      <div ref="knob" class="tq-knob" @animationend="animEnd">
        <svg viewBox="0 0 26 26" aria-hidden="true" @animationend.stop="spinEnd">
          <g class="al"><path d="M7.5 8.5 3 13l4.5 4.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" /></g>
          <g class="ar"><path d="M18.5 8.5 23 13l-4.5 4.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" /></g>
          <g class="eye"><ellipse cx="10.6" cy="12.2" rx="1.5" ry="2.1" fill="#fff" /><ellipse cx="15.4" cy="12.2" rx="1.5" ry="2.1" fill="#fff" /></g>
          <path d="M10.8 16q2.2 1.7 4.4 0" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" />
        </svg>
      </div>
      <div class="tq-ratiotip">{{ tip }}</div>
    </div>
    <div v-if="on" class="tq-right"><slot name="side" /></div>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({ on: Boolean })
const emit = defineEmits(['resize', 'done'])

const KEY = 'typingSplitRatio'
const DEF = 0.56
const stage = ref(null)
const left = ref(null)
const gut = ref(null)
const knob = ref(null)
const tip = ref('')
let ratio = DEF
try {
  const v = parseFloat(localStorage.getItem(KEY))
  if (v >= 0.2 && v <= 0.85) ratio = v
} catch (e) {
  /* 本机存储不可用就用默认比例 */
}
const save = () => {
  try {
    localStorage.setItem(KEY, String(ratio))
  } catch (e) {
    /* 忽略 */
  }
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

function apply() {
  const l = left.value
  if (!l) return
  if (!props.on || window.innerWidth <= 900 || !stage.value) {
    l.style.width = ''
    l.classList.remove('narrow', 'tiny')
    return
  }
  const Wd = stage.value.clientWidth - 18
  const w = clamp(Math.round(Wd * ratio), 380, Wd - 300)
  l.style.width = w + 'px'
  // 左边窄了：< 760px 把开始/结束按钮挪到数据块下面，< 520px 四个数据块排成两行，免得数字被截断
  l.classList.toggle('narrow', w < 760)
  l.classList.toggle('tiny', w < 520)
  const p = Math.round((w / Wd) * 100)
  tip.value = p + ' : ' + (100 - p)
  emit('resize')
}

let drag = false
let lastX = 0
let vx = 0
let moved = 0
let atEdge = false
let raf = 0

function knobY(cy) {
  const g = gut.value
  if (!g) return
  const r = g.getBoundingClientRect()
  g.style.setProperty('--ky', clamp(cy - r.top, 34, r.height - 56) + 'px')
}
function kanim(c) {
  const k = knob.value
  if (!k) return
  k.classList.remove(c)
  void k.offsetWidth
  k.classList.add(c)
}
function animEnd(e) {
  if (e.target === knob.value) knob.value.classList.remove('pop', 'bump')
}
function spinEnd() {
  knob.value && knob.value.classList.remove('spin')
}
function sparks(n) {
  const g = gut.value
  if (!g) return
  const ky = parseFloat(getComputedStyle(g).getPropertyValue('--ky')) || 150
  for (let i = 0; i < n; i++) {
    const d = document.createElement('i')
    d.className = 'tq-kspark'
    const a = Math.random() * 6.283
    const r = 18 + Math.random() * 22
    d.style.top = ky + 'px'
    d.style.setProperty('--dx', Math.cos(a) * r + 'px')
    d.style.setProperty('--dy', Math.sin(a) * r + 'px')
    g.appendChild(d)
    setTimeout(() => d.remove(), 650)
  }
}
function loop() {
  vx *= 0.82
  if (Math.abs(vx) < 0.01) vx = 0
  const g = gut.value
  if (g) {
    g.style.setProperty('--vx', vx.toFixed(3))
    if (!drag) g.classList.remove('toL', 'toR')
  }
  raf = requestAnimationFrame(loop)
}
function down(e) {
  drag = true
  moved = 0
  lastX = e.clientX
  try {
    gut.value.setPointerCapture(e.pointerId)
  } catch (err) {
    /* 老浏览器没有也能拖 */
  }
  gut.value.classList.add('drag')
  knobY(e.clientY)
  e.preventDefault()
}
function move(e) {
  if (!drag) {
    if (e.target.closest && e.target.closest('.tq-knob')) return
    knobY(e.clientY)
    return
  }
  const dx = e.clientX - lastX
  lastX = e.clientX
  moved += Math.abs(dx)
  vx = clamp(vx + dx / 14, -1, 1)
  if (dx) {
    gut.value.classList.toggle('toL', dx < 0)
    gut.value.classList.toggle('toR', dx > 0)
  }
  knobY(e.clientY)
  const r = stage.value.getBoundingClientRect()
  ratio = clamp((e.clientX - r.left - 9) / (r.width - 18), 0.2, 0.85)
  const w0 = left.value.style.width
  apply()
  const edge = left.value.style.width === w0 && Math.abs(dx) > 0
  if (edge && !atEdge) kanim('bump')
  atEdge = edge
}
function up() {
  if (!drag) return
  drag = false
  gut.value && gut.value.classList.remove('drag')
  save()
  if (moved < 4) {
    kanim('pop')
    sparks(8)
  } else sparks(5)
  emit('done')
}
function reset() {
  ratio = DEF
  save()
  apply()
  kanim('spin')
  sparks(12)
}
function key(e) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const d = e.key === 'ArrowLeft' ? -1 : 1
  ratio = clamp(ratio + d * 0.03, 0.2, 0.85)
  save()
  apply()
  vx = d * 0.8
  e.preventDefault()
}

watch(
  () => props.on,
  () => nextTick(apply)
)
onMounted(() => {
  window.addEventListener('resize', apply)
  raf = requestAnimationFrame(loop)
  nextTick(apply)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', apply)
  cancelAnimationFrame(raf)
})
</script>
