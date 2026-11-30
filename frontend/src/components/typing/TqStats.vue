<script setup>
/**
 * 实时数据卡片：items = [{ label, value, unit, warn }]，最多四张。
 * timeFrac 给了就在卡片下面画一条剩余时间条（1 = 满）。右边插槽放「开始 / 结束」按钮。
 */
defineProps({
  items: { type: Array, required: true },
  timeFrac: { type: Number, default: null }
})
</script>

<template>
  <section class="tq-stats">
    <div class="tq-kpis">
      <div v-for="(it, i) in items" :key="it.label" class="tq-kpi" :class="[`tq-kpi-${i + 1}`, { warn: it.warn }]">
        <span>{{ it.label }}</span>
        <b :class="{ mono: it.mono }">{{ it.value }}<small v-if="it.unit">{{ it.unit }}</small></b>
      </div>
      <div class="tq-actions"><slot /></div>
    </div>
    <div v-if="timeFrac != null" class="tq-timebar" aria-hidden="true">
      <i :style="{ transform: `scaleX(${Math.max(0, Math.min(1, timeFrac))})` }" />
    </div>
  </section>
</template>
