<script setup>
/** 指标卡：小标题、大数字 + 单位、下面一行说明（可带涨跌色） */
defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], default: '—' },
  unit: { type: String, default: '' },
  sub: { type: String, default: '' },
  /** up 绿 / down 红 / link 蓝（可点） / '' 灰 */
  tone: { type: String, default: '' }
})
defineEmits(['sub-click'])
</script>

<template>
  <div class="v2-kpi">
    <div class="k-l">{{ label }}</div>
    <div class="k-v">
      <b>{{ value === null || value === undefined || value === '' ? '—' : value }}</b><i v-if="unit">{{ unit }}</i>
      <slot name="value" />
    </div>
    <div v-if="sub || $slots.sub" class="k-s" :class="tone" @click="tone === 'link' && $emit('sub-click')">
      <slot name="sub">{{ sub }}</slot>
    </div>
  </div>
</template>
