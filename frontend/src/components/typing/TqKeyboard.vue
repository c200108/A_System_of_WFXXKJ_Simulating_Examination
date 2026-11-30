<script setup>
/**
 * 键盘图：按手指上色。next = 下一个该按的键（英文打字提示用），lit = 刚按下的键（自由打字用）。
 * idleDim 为真时没按的键都暗着（自由打字原来的样子）。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { FINGERS, fingerOf } from '../../typingFx'

defineProps({
  next: { type: String, default: '' },
  lit: { type: String, default: '' },
  idleDim: { type: Boolean, default: false },
  legend: { type: Boolean, default: true }
})

const ROWS = [
  ['`', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '[', ']', '\\'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'"],
  ['z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '/'],
  [' ']
]
// 按可用宽度算键宽：一行最多 13 个键 + 12 个间隙；宽够就 44px，不够就等比缩小（最小 22px）
const kb = ref(null)
const ku = ref(44)
let ro = null
function fit() {
  const el = kb.value && kb.value.parentElement
  if (!el) return
  const cs = getComputedStyle(el)
  const w = el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0) - 4
  ku.value = Math.max(22, Math.min(44, Math.floor(w / (13 + 12 * 0.16))))
}
onMounted(() => {
  fit()
  if (window.ResizeObserver && kb.value) {
    ro = new ResizeObserver(fit)
    ro.observe(kb.value.parentElement)
  } else window.addEventListener('resize', fit)
})
onBeforeUnmount(() => {
  if (ro) ro.disconnect()
  window.removeEventListener('resize', fit)
})
const label = k => (k === ' ' ? '空格' : k.toUpperCase())
</script>

<template>
  <div ref="kb" class="tq-kb" :class="{ dim: idleDim, sm: ku < 36 }" :style="{ '--tq-ku': ku + 'px', '--tq-kg': Math.round(ku * 0.16) + 'px' }" aria-hidden="true">
    <div v-for="(row, i) in ROWS" :key="i" class="tq-krow" :class="`r${i}`">
      <span
        v-for="k in row"
        :key="k"
        class="tq-key"
        :class="[`f-${fingerOf(k) || 'lp'}`, { space: k === ' ', next: next === k, lit: lit === k, home: k === 'f' || k === 'j' }]"
      >{{ label(k) }}</span>
    </div>
    <div v-if="legend" class="tq-legend">
      <span v-for="f in FINGERS" :key="f.k"><i :class="`f-${f.k}`" />{{ f.name }}</span>
    </div>
  </div>
</template>
