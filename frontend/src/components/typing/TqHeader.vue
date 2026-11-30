<script setup>
/** 打字页顶栏：标题 + 四个模块切换 + 右边身份插槽（/dazi 是可改的胶囊，学生平台是只读的胶囊） */
defineProps({
  modes: { type: Array, required: true },
  mode: { type: String, required: true },
  subtitle: { type: String, default: '' }
})
import { nextTick } from 'vue'
import { withTransition } from '../../typingThemes/tier'
const emit = defineEmits(['switch'])
// 新浏览器切模块时有平滑过渡（选中块滑过去），老浏览器直接切，结果一样
function pick(k) {
  withTransition(() => {
    emit('switch', k)
    return nextTick()
  })
}
</script>

<template>
  <header class="tq-top">
    <div class="tq-brand">
      <span class="tq-logo" aria-hidden="true">
        <svg viewBox="0 0 24 24"><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" /></svg>
      </span>
      <div class="tq-title">
        <b>打字训练</b>
        <small v-if="subtitle">{{ subtitle }}</small>
      </div>
    </div>
    <nav class="tq-seg tq-modes" aria-label="练习模块">
      <button
        v-for="m in modes"
        :key="m.k"
        type="button"
        :class="{ on: mode === m.k }"
        :aria-pressed="mode === m.k"
        @click="pick(m.k)"
      >{{ m.t }}</button>
    </nav>
    <div class="tq-who"><slot name="who" /></div>
  </header>
</template>
