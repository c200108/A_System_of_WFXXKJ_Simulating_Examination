<script setup>
/** 连击提示：每连对 20 个字在页面下方弹一下。火苗用 SVG 画，不用表情符号（Win7 没有彩色表情字体） */
defineProps({ combo: { type: Object, required: true } })
</script>

<template>
  <div class="tq-combo" :class="{ show: combo.show }" aria-live="polite">
    <svg v-if="combo.label" class="tq-flame" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2c1 4 5 5.5 5 11a5 5 0 0 1-10 0c0-2.6 1.3-4 2.3-5 .2 1.6.9 2.6 1.9 3C10.6 7.6 11.2 4.6 12 2z" fill="#fff" />
      <path d="M12 11.5c.6 2 2.6 2.7 2.6 5a2.6 2.6 0 0 1-5.2 0c0-1.4.8-2.2 1.4-2.8.1.7.5 1.2 1 1.4-.2-1.4 0-2.6.2-3.6z" fill="#ffc533" />
    </svg>{{ combo.label }}
  </div>
</template>
